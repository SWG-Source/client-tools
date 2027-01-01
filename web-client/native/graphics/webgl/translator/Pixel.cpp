#include "Translator.h"
#include <stdlib.h>
#include <stdio.h>
#include <stdarg.h>
#include <math.h>
#include <string.h>

SwgGLSL::SwgGLSL():bytes((char*)malloc(65536)),used(0),cap(bytes?65536:0){error[0]=0;if(bytes)*bytes=0;else reject("out of memory");}
SwgGLSL::~SwgGLSL(){free(bytes);}
bool SwgGLSL::reject(const char* fmt,...){
 if(!*error){va_list args;va_start(args,fmt);vsnprintf(error,sizeof(error),fmt,args);va_end(args);}
 return false;
}
bool SwgGLSL::emit(const char* fmt,...){
 if(*error)return false;
 va_list args;va_start(args,fmt);int n=vsnprintf(bytes+used,cap-used,fmt,args);va_end(args);
 if(n<0||size_t(n)>=cap-used)return reject("shader exceeds 64 KiB");
 used+=size_t(n);return true;
}
namespace{
using U=uint32_t;
U little(const unsigned char*p){return U(p[0])|(U(p[1])<<8)|(U(p[2])<<16)|(U(p[3])<<24);}
U be(const unsigned char*p){return U(p[3])|(U(p[2])<<8)|(U(p[1])<<16)|(U(p[0])<<24);}
int type(U a){return (a>>28&7)|(a>>8&24);}
int reg(U a){return a&2047;}
struct Pixel {
 SwgGLSL& out;
 bool defined[32]={};
 bool emitted=false,output=false;
 unsigned input=0,assigned=0;
 bool legacyMode=false;int issue=0;char assign[40]={};
 bool src(U a,char* r){
  if(!(a>>31)||(a&0xe000u)||(!legacyMode&&((a>>24)&15)>1))return out.reject("source flags %08x",a);
  char n[22],sw[5]={};
  const int index=reg(a);
  for(int i=0;i<4;i++)sw[i]="xyzw"[a>>(16+i*2)&3];
  switch(type(a)){
   case 0: if(index>31)return out.reject("temp >31");snprintf(n,sizeof n,"r%d",index);break;
   case 1: if(index>1)return out.reject("color >1");snprintf(n,sizeof n,"v%d",index);out.reads|=1u<<(index+8);break;
   case 2: if(index>31)return out.reject("const >31");// ps_1_x constant registers hold -1..1; DXVK 3.1 clamps every read (ps_1_1 and ps_1_4 read back).
    snprintf(n,sizeof n,defined[index]?"d%d":legacyMode?"clamp(pc[%d],-1.,1.)":"pc[%d]",index);break;
   case 3: if(index>7)return out.reject("coord >7");snprintf(n,sizeof n,legacyMode?"a%d":"t%d",index);if(!legacyMode||!(assigned&(1u<<index)))out.reads|=1u<<index;break;
   default:return out.reject("unexpected reg %08x",a);
  }
  const char* mod=nullptr;
  switch(a>>24&15){
   case 0:mod="(%s.%s)";break;
   case 1:mod="(-%s.%s)";break;
   case 2:mod="(%s.%s-.5)";break;
   case 4:mod="(2.*%s.%s-1.)";break;
   case 6:mod="(1.-%s.%s)";break;
   case 7:mod="(2.*%s.%s)";break;
   case 8:mod="(-2.*%s.%s)";break;
   default:return out.reject("source modifier");
  }
  snprintf(r,40,mod,n,sw);return true;
 }
 void init(){
  if(emitted)return;
  emitted=true;out.emit("void main(){\nvec4 r0=vec4(0.0),o=vec4(0.0);\nvec4 t0=swgTex0; if(uRaster.w>0.)t0=vec4(gl_PointCoord.x,uRaster.z<0.?1.-gl_PointCoord.y:gl_PointCoord.y,0.,1.);\n");
  for(int i=1;i<32;i++)out.emit("vec4 r%d=vec4(0.0);",i);
  out.emit("\n");
 }
 bool step(U tok,U *a,int n){
  U op=tok&65535;
  if(tok&0xf0000000)return out.reject("unsupported controls %08x",tok);
  if(op==31){
   if(n!=2||emitted)return out.reject("bad DCL");
   int i=reg(a[1]);
   if(type(a[1])==10){
    int dim=a[0]>>27&15;
    if(i>15||dim<2||dim>4||out.samplers[i])return out.reject("invalid sampler %d",i);
    out.samplers[i]=dim;
    out.emit("uniform highp sampler%s s%d;\n",dim==2?"2D":dim==3?"Cube":"3D",i);
   }else if(type(a[1])==3&&i<8)input|=1u<<i;
   else if(type(a[1])==1&&i<2)input|=1u<<(8+i);
   else return out.reject("unsupported DCL %08x",a[1]);
   return true;
  }
  if(op==81){
   if(n!=5||type(a[0])!=2||reg(a[0])>31||emitted||defined[reg(a[0])])return out.reject("bad DEF");
   defined[reg(a[0])]=true;
   float c[4];memcpy(c,a+1,sizeof c);for(const float v:c)if(!isfinite(v))return out.reject("bad DEF value");
   return out.emit("const vec4 d%d=vec4(%.9e,%.9e,%.9e,%.9e);\n",reg(a[0]),c[0],c[1],c[2],c[3]);
  }
  init();
  if(n<1||n>4)return out.reject("count %d",n);
  const U d=a[0],mask=d>>16&15,sat=d>>20&15,shift=d>>24&15;
  if(shift&&(!legacyMode||(shift!=1&&shift!=15)))return out.reject("shift");
  if(!mask||!(d>>31)||(d&0xe000)||sat>1)return out.reject("destination flags %08x",d);
  char sw[5]={};for(int i=0,k=0;i<4;i++)if(mask&(1<<i))sw[k++]="xyzw"[i];
  char dst[12];
  if(type(d)==0&&reg(d)<32)snprintf(dst,sizeof(dst),"r%d",reg(d));
  else if(legacyMode&&type(d)==3&&reg(d)<4)snprintf(dst,sizeof(dst),"a%d",reg(d));
  else if(type(d)==8&&reg(d)==0){strcpy(dst,"o");output=true;}
  else if(type(d)==3&&reg(d)<8&&op==65){snprintf(dst,sizeof(dst),"t%d",reg(d));out.reads|=1u<<reg(d);}
  else return out.reject("destination %08x",d);
  if(op==65)return n==1 && out.emit("if(any(lessThan(%s.xyz,vec3(0.0))))discard;\n",dst);
  const int size=op==1||op==6||op==7||op==19||op==35||op==36?2:op==4||op==18||op==37||op==88||op==80||op==90?4:3;
  if(n!=size)return out.reject("opcode %d count %d",op,n);
  char x[40],y[40],z[40];
  if(!src(a[1],x)||(n>2&&op!=66&&!src(a[2],y))||(n>3&&op!=37&&!src(a[3],z)))return false;
  snprintf(assign,sizeof assign,"%s.%s",dst,sw);
  out.emit("%s.%s=(%s%s",issue==1?"pairA":issue==2?"pairB":dst,sw,sat?"clamp(":"",shift==1?"2.*(":shift==15?".5*(":"");
  switch(op){
   case 1:out.emit("%s",x);break;
   case 2:out.emit("%s+%s",x,y);break;
   case 3:out.emit("%s-%s",x,y);break;
   case 4:out.emit("%s*%s+%s",x,y,z);break;
   case 5:out.emit("%s*%s",x,y);break;
   case 6:out.emit("vec4(1.0/%s.x)",x);break;
   case 7:out.emit("vec4(inversesqrt(abs(%s.x)))",x);break;
   case 8:out.emit("vec4(dot(%s.xyz,%s.xyz))",x,y);break;
   case 9:out.emit("vec4(dot(%s,%s))",x,y);break;
   case 11:out.emit("max(%s,%s)",x,y);break;
   case 18:out.emit("mix(%s,%s,%s)",z,y,x);break;
   case 19:out.emit("fract(%s)",x);break;
   case 32:out.emit("vec4(pow(abs(%s.x),%s.x))",x,y);break;
   case 35:out.emit("abs(%s)",x);break;
   case 36:out.emit("(%s*(dot(%s.xyz,%s.xyz)>0.?inversesqrt(dot(%s.xyz,%s.xyz)):0.))",x,x,x,x,x);break; // D3D9 nrm of zero is zero
   case 37:out.emit("vec4(cos(%s.x),sin(%s.x),0.,0.)",x,x);break;
   case 66:{
    int i=reg(a[2]);
    if(type(a[2])!=10||i>=16||!out.samplers[i]||(a[2]>>16&255)!=228)return out.reject("texld sampler %08x",a[2]);
    const unsigned opt=tok>>16&255;if(opt>2)return out.reject("texld options");
    out.emit("texture(s%d,%s.%s",i,x,out.samplers[i]==2?"xy":"xyz");
    if(opt==1)out.emit("/%s.w",x);else if(opt==2)out.emit(",%s.w",x);
    out.emit(")");break;
   }
   case 80:out.emit("mix(%s,%s,greaterThan(%s,vec4(.5)))",z,y,x);break;
   case 88:out.emit("mix(%s,%s,greaterThanEqual(%s,vec4(0.0)))",z,y,x);break;
   case 90:out.emit("vec4(dot(%s.xy,%s.xy)+%s.x)",x,y,z);break;
   default:return out.reject("opcode %d",op);
  }
  if(shift)out.emit(")");
  return out.emit("%s).%s;\n",sat?",0.0,1.0)":"",sw);
 }
 void header(){
  out.emit("#version 300 es\nprecision highp float;\nprecision highp int;\nuniform vec4 pc[32];uniform float uOpacity;uniform vec4 uFog;uniform ivec2 uAlpha;in float vf;in vec4 v0,v1;layout(location=0) out vec4 color;\n");
  out.emit("uniform highp vec4 uRaster;in vec4 swgTex0;\n");
  for(int i=1;i<8;++i)out.emit("in vec4 t%d;\n",i);
 }
 bool finish(){
    return out.emit(R"(
 o.a*=uOpacity;
 int cmp=uAlpha.x, a=int(floor(clamp(o.w,0.,1.)*255.+.5)), ref=uAlpha.y;
 if(cmp==1||(cmp==2&&a>=ref)||(cmp==3&&a!=ref)||(cmp==4&&a>ref)||(cmp==5&&a<=ref)||(cmp==6&&a==ref)||(cmp==7&&a<ref))discard;
 color=vec4(mix(o.rgb,uFog.rgb,uFog.w*(1.-clamp(vf,0.,1.))),o.a);
})");
 }
#include "Legacy.inc"
 bool run(const unsigned char* p,size_t n){
  if(n>=8&&!(n%4)&&(little(p)==0xffff0101||little(p)==0xffff0104))return legacy(p,n,little(p));
  if(n<8||n%4||little(p)!=0xffff0200)return out.reject("expected ps_2_0");
  header();
  for(size_t pos=4;pos<n;){
   U token=little(p+pos),op=token&65535;pos+=4;
   if(token==65535){
    if(pos!=n||!output||(out.reads&~input))return out.reject("invalid output/input/length %x/%x %u",input,out.reads,unsigned(n-pos));
    return finish();
   }
   unsigned len=(op==65534?token>>16&32767:token>>24&15);
   if(len>(n-pos)/4)return out.reject("short instruction");
   if(op!=65534){
    U a[16]={}; for(unsigned i=0;i<len;i++)a[i]=little(p+pos+i*4);
    if(!step(token,a,len))return false;
   }
   pos+=4*len;
  }
  return out.reject("no end token");
 }
};
}
bool swg_convert_ps(SwgGLSL& out,const unsigned char*p,size_t n){
 if(!p||n<8||n>(1u<<20))return out.reject("PS data length");
 if(n>=40&&!memcmp(p,"FORM",4)&&!memcmp(p+8,"PSHPFORM",8)&&!memcmp(p+20,"0000PSRC",8)){
  if(be(p+4)!=n-8||be(p+16)!=n-20||be(p+28)>n-40)return out.reject("PSHP length");
  size_t off=32+be(p+28);
  if(memcmp(p+off,"PEXE",4)||be(p+off+4)!=n-off-8)return out.reject("PEXE length");
  n-=off+8; p+=off+8;
 }
 return Pixel{out}.run(p,n);
}
