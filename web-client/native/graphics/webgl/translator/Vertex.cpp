#include "Translator.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include "VertexSource.inc"
namespace{
struct TerrainProgram { uint64_t id; int size,uv,dot,spec,eye; };
constexpr TerrainProgram entries[]={
#include "Terrain.inc"
};
const char* prelude=R"(#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec4 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 diffuse;
layout(location=3) in vec4 secondary;
uniform vec4 vc[68];
uniform highp vec4 uRaster;
out vec4 v0,v1;
out float vf;
float rcpNative(float d){return d==0.?3.40282e38:1./d;}
vec4 litAsm(vec4 x){return vec4(1.,max(x.x,0.),x.x>0.?pow(max(x.y,0.),clamp(x.w,-128.,128.)):0.,1.);}
vec3 unit(vec3 v){
 float d=dot(v,v);
 return d>0.?v*inversesqrt(d):vec3(0.);
}
vec3 tangent(vec3 l,vec3 n){
 vec3 b=cross(n,vec3(1.,0.,0.));
 return vec3(dot(cross(b,n),l),dot(b,l),dot(n,l));
}
vec3 axis(vec3 v){return vec3(dot(vc[4].xyz,v),dot(vc[5].xyz,v),dot(vc[6].xyz,v));}
vec4 pt(vec3 p,vec3 n,vec3 lightPos,vec4 lightDiffuse,vec4 attenuation,bool specular){
 vec3 d=lightPos-p;
 float d2=dot(d,d);
 if(d2<=0.)return vec4(0.);
 float invD=inversesqrt(d2);
 float amount=dot(attenuation,vec4(1.,d2*invD,d2,specular?1.:invD));
 return amount>0.?max(0.,dot(n,d*invD))/amount*lightDiffuse:vec4(0.);
}
vec4 hemisphere(vec3 n){
 float sun=dot(n,vc[17].xyz);
 return vec4(vc[61].rgb-max(0.,sun)*vc[63].rgb+min(0.,sun)*vc[62].rgb,0.);
}
vec4 lighting(vec3 p,vec3 n,bool skipPrimary,bool terrainSpec){
 vec4 total=terrainSpec?vec4(0.):vc[14];
 if(!skipPrimary)total+=hemisphere(n);
 total+=max(dot(n,vc[20].xyz),0.)*vc[21];
 total+=max(dot(n,vc[22].xyz),0.)*vc[23];
 total+=pt(p,n,vc[24].xyz,vc[25],vc[26],terrainSpec);
 total+=pt(p,n,vc[28].xyz,vc[29],vc[30],false);
 total+=pt(p,n,vc[31].xyz,vc[32],vc[33],false);
 total+=pt(p,n,vc[34].xyz,vc[35],vc[36],false);
 total+=pt(p,n,vc[37].xyz,vc[38],vc[39],false);
 return total;
}
vec3 toLocal(vec3 l,vec4 t,vec3 n){
 return vec3(dot(t.xyz,l),dot(cross(n,t.xyz)*t.w,l),dot(n,l));
}
float litTerm(vec3 n,vec3 v,vec3 l){
 return dot(n,l)>0.?pow(max(0.,dot(unit(v+l),n)),clamp(vc[15].x,-128.,128.)):0.;
}
vec4 gloss(vec3 p,vec3 n,bool skipPrimary){
 vec3 v=unit(vc[8].xyz-p);
 vec4 result=vec4(0.);
 if(!skipPrimary)result=litTerm(n,v,vc[17].xyz)*vc[19];
 vec3 d=vc[24].xyz-p;
 float d2=dot(d,d),a=dot(vc[26],vec4(1.,sqrt(d2),d2,1.));
 if(d2>0.&&a>0.)result+=litTerm(n,v,unit(d))*vc[27]/a;
 return result;
}
)";
void begin(SwgGLSL& r){
 r.emit("%s",prelude);
 r.emit("layout(location=4) in vec4 uv0; out vec4 swgTex0;\n");
 for(int i=1;i<8;i++)r.emit("layout(location=%d) in vec4 uv%d; out vec4 t%d;\n",4+i,i,i);
 r.emit(R"(
void main(){
 vec4 clip=vec4(dot(vc[0],position),dot(vc[1],position),dot(vc[2],position),dot(vc[3],position));
 vec3 world=vec3(dot(vc[4],position),dot(vc[5],position),dot(vc[6],position));
 vec3 eye=vc[8].xyz-world;
 vec3 N=unit(axis(normal));
 vf=exp(-dot(eye,eye)*vc[10].w);
 vec4 col=diffuse.bgra;vec4 t0;
 v0=vec4(1.);v1=vec4(0.);
)");
 for(int i=0;i<8;i++)r.emit("t%d=vec4(0.);",i);
 r.emit("\n");
}
bool end(SwgGLSL& r){
 return r.emit(R"(
 v0=clamp(v0,0.,1.);v1=clamp(v1,0.,1.);
 clip.xy+=uRaster.xy*clip.w;
 clip.y*=uRaster.z;
 clip.z=2.*clip.z-clip.w;
 swgTex0=t0;gl_PointSize=abs(uRaster.w);gl_Position=clip;
}
)");
}
bool terrain(SwgGLSL& out,const TerrainProgram& e){
 begin(out);out.writes=256;
 out.emit("v0=min(vc[16]+lighting(world,N,%s,%s),1.)*col;\n",e.dot?"true":"false",e.spec?"true":"false");
 int k=0;
 if(e.dot){
  out.writes|=512;
  out.emit("v1=col;t%d.xyz=unit(tangent(vc[41].xyz,normal));\n",k++);
 }
 for(int i=0;i<e.uv;i++)out.emit("t%d.xy=uv%d.xy;\n",k++,i);
 if(e.eye)out.emit("vec3 look=unit(vc[40].xyz-position.xyz);\n");
 if(e.spec)out.emit("t%d.xyz=tangent(vc[41].xyz+look,normal);\n",k++);
 if(e.dot)out.emit("t%d.xyz=vec3(dot(vc[14].rgb,vec3(.3,.59,.11)));\n",k++);
 if(e.eye)out.emit("t%d.xyz=tangent(look,normal);\n",k++);
 out.writes|=(1u<<k)-1;
 return end(out);
}
}
static VertexSource::Include own=nullptr;
void swg_vertex_source_use(bool (*include)(char const*,char const**,size_t*)){own=include;}
// Each text is asked for several times: the first answer is kept, also a refusal, which is said once.
static VertexSource::Result const*source(const unsigned char*p,size_t n,uint64_t id){
 static pthread_mutex_t lock=PTHREAD_MUTEX_INITIALIZER;static std::map<uint64_t,VertexSource::Result> known;
 pthread_mutex_lock(&lock);
 std::map<uint64_t,VertexSource::Result>::iterator f=known.find(id);
 if(f==known.end()){
  f=known.insert(std::make_pair(id,VertexSource::Result())).first;
  if(!VertexSource::translate(f->second,p,n,own))
   fprintf(stderr,"VERTEX PROGRAM NOT UNDERSTOOD %016llx, %u bytes: %s.\n",(unsigned long long)id,unsigned(n),f->second.error);
 }
 pthread_mutex_unlock(&lock);
 return f->second.body?&f->second:nullptr;
}
bool swg_convert_vs(SwgGLSL& out,const unsigned char*p,size_t n){
 if(!p||n==0||n>65536)return out.reject("vertex data length");
 if(p[n-1]==0)--n;
 uint64_t id=14695981039346656037ULL;
 for(size_t i=0;i<n;i++)id=(id^p[i])*1099511628211ULL;
 for(auto& e:entries)if(size_t(e.size)==n&&e.id==id)return terrain(out,e);
 if(own)if(VertexSource::Result const*const r=source(p,n,id)){
  begin(out);out.writes=r->writes;out.emit("vf=1.;\n%s",r->body);
  return end(out);
 }
 return out.reject("unmapped vertex program");
}
