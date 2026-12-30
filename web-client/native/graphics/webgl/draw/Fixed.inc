// WebGL2 program for genuine fixed-function SWG passes only. Never used
// if an unavailable programmable pass was requested.
namespace Web {
static GLuint ff=0;
static const char ffVertex[]=R"GLSL(#version 300 es
precision highp float;
layout(location=0) in vec4 pos;
layout(location=2) in vec4 primaryColor;
layout(location=3) in vec4 secondaryColor;
layout(location=4) in vec2 uv0;
layout(location=5) in vec2 uv1;
layout(location=6) in vec2 uv2;
layout(location=7) in vec2 uv3;
out vec4 diffuse;
out vec4 specular;
out vec2 coords[4];
out float fogFactor;
uniform vec4 lines[11];
uniform float targetSign;
uniform float spriteSize;
// GFX-022: D3DRS_POINTSCALEENABLE. x,y,z = D3DRS_POINTSCALE_A/B/C, w = viewport height (0 = disabled);
// pointRange = D3DRS_POINTSIZE_MIN/MAX. Ss = Vh*Si*sqrt(1/(A+B*De+C*De^2)), De = eye distance.
uniform vec4 pointScale;
uniform vec2 pointRange;
uniform bool screen;
void main(){
 vec4 p=vec4(pos.xyz,1.);
 vec3 world=vec3(dot(lines[4],p),dot(lines[5],p),dot(lines[6],p));
 vec3 delta=world-lines[8].xyz;
 fogFactor=screen?1.:exp(-dot(delta,delta)*lines[10].w);
 vec4 clip=screen?vec4(pos.xy*lines[9].xy+lines[9].zw,pos.z,1.)/pos.w:
  vec4(dot(lines[0],p),dot(lines[1],p),dot(lines[2],p),dot(lines[3],p));
 clip.xy+=.5*lines[9].xy*clip.w;
 gl_Position=vec4(clip.x,clip.y*targetSign,clip.z*2.-clip.w,clip.w);
 gl_PointSize=spriteSize;
 if(pointScale.w>0.&&!screen){
  float de=length(delta);
  float k=pointScale.x+pointScale.y*de+pointScale.z*de*de;
  gl_PointSize=clamp(k>0.?pointScale.w*spriteSize*inversesqrt(k):pointRange.y,pointRange.x,pointRange.y);
 }
 diffuse=primaryColor.bgra;
 specular=secondaryColor.bgra;
 coords[0]=uv0;coords[1]=uv1;coords[2]=uv2;coords[3]=uv3;
})GLSL";
static const char ffFragment[]=R"GLSL(#version 300 es
precision highp float;
precision highp int;
in vec4 diffuse;
in vec4 specular;
in vec2 coords[4];
in float fogFactor;
out vec4 pixel;
uniform int pointUV;
vec2 stageUV(vec2 value){
 if(pointUV==0)return value;
 return vec2(gl_PointCoord.x,pointUV>0?gl_PointCoord.y:1.-gl_PointCoord.y);
}
uniform vec4 fogColor;
uniform vec4 factor;
uniform sampler2D map0,map1,map2,map3;
uniform vec4 offsets[4];
uniform ivec4 colors[4],alphas[4];
uniform int stages,compare,reference;
vec4 arg(int mask, vec4 t,vec4 v){
 int i=mask&7;
 vec4 a=i==0?v:i==1?diffuse:i==2?specular:i==4?t:factor;
 if((mask&16)!=0)a=a.aaaa;
 return (mask&8)!=0?1.-a:a;
}
vec4 op(ivec4 k,vec4 t,vec4 v){
 int o=k.x;vec4 a=arg(k.y,t,v),b=arg(k.z,t,v),c=arg(k.w,t,v);
 if(o==0)return v;
 if(o==1)return a;
 if(o==2)return b;
 if(o==3)return a*b;
 if(o==4)return 2.*a*b;
 if(o==5)return 4.*a*b;
 if(o==6)return a+b;
 if(o==7)return a+b-.5;
 if(o==8)return 2.*(a+b-.5);
 if(o==9)return a-b;
 if(o==10)return a+(1.-a)*b;
 if(o==11)return mix(b,a,diffuse.a);
 if(o==12)return mix(b,a,t.a);
 if(o==13)return mix(b,a,factor.a);
 if(o==14)return a+(1.-t.a)*b;
 if(o==15)return mix(b,a,v.a);
 if(o==17)return a+b*a.a;
 if(o==18)return a*b+a.a;
 if(o==19)return a+(1.-a.a)*b;
 if(o==20)return (1.-a)*b+a.a;
 if(o==23)return vec4(dot(a.rgb*2.-1.,b.rgb*2.-1.));
 if(o==24)return a*b+c;
 return mix(b,a,c);
}
vec4 stage(int i,vec4 t,vec4 v){
 return clamp(vec4(op(colors[i],t,v).rgb,op(alphas[i],t,v).a),0.,1.);
}
void main(){
 vec4 v=diffuse;
 if(stages>0)v=stage(0,texture(map0,stageUV(coords[0])+offsets[0].xy),v);
 if(stages>1)v=stage(1,texture(map1,stageUV(coords[1])+offsets[1].xy),v);
 if(stages>2)v=stage(2,texture(map2,stageUV(coords[2])+offsets[2].xy),v);
 if(stages>3)v=stage(3,texture(map3,stageUV(coords[3])+offsets[3].xy),v);
 int a=int(floor(v.a*255.+.5)),r=reference;
 if(compare==1||(compare==2&&a>=r)||(compare==3&&a!=r)||(compare==4&&a>r)||
   (compare==5&&a<=r)||(compare==6&&a<r)||(compare==7&&a==r))discard;
 pixel=vec4(mix(v.rgb,fogColor.rgb,fogColor.a*(1.-fogFactor)),v.a);
})GLSL";
GLuint buildFF(){
 GLuint pr=glCreateProgram();
 const char *sources[]={ffVertex,ffFragment};
 for(int i=0;i<2;i++){
  GLuint sh=glCreateShader(i?GL_FRAGMENT_SHADER:GL_VERTEX_SHADER);
  glShaderSource(sh,1,&sources[i],nullptr);glCompileShader(sh);
  GLint ok=0;glGetShaderiv(sh,GL_COMPILE_STATUS,&ok);
  if(!ok){
    char reason[160]={};glGetShaderInfoLog(sh,sizeof(reason),nullptr,reason);fail("fixed shader",reason);
    glDeleteShader(sh);glDeleteProgram(pr);return 0;
  }
  glAttachShader(pr,sh);glDeleteShader(sh);
 }
 glLinkProgram(pr);GLint ok=0;glGetProgramiv(pr,GL_LINK_STATUS,&ok);
 if(!ok){char why[160]={};glGetProgramInfoLog(pr,sizeof(why),nullptr,why);fail("fixed link",why);glDeleteProgram(pr);return 0;}
 return pr;
}
namespace Ahead { void restart(); }
void forgetResources(){
 if(g.handle&&!g.lost)swg_ahead_dispose();
 Ahead::restart();
 for(auto&name:nullStage)name=0;
 swg_program_forget_all();ff=0;for(auto &s:samples)s={};
 emitters.clear();memset(ambient,0,sizeof(ambient));
}
void disposeShaders(){
 for(auto&name:nullStage)if(name){glDeleteTextures(1,&name);name=0;}
 for(auto &sam:samples)if(sam.slot){glDeleteSamplers(1,&sam.slot);sam={};}
 if(ff)glDeleteProgram(ff);ff=0;
}
void ffUniforms(bool transformed,int n,int cmp,int ref,unsigned fog,int const*colors,int const*alpha,float const*scroll){
 auto u=[](char const*name){return glGetUniformLocation(ff,name);};
 glUseProgram(ff);
 glUniform1i(u("screen"),transformed);
 glUniform1i(u("stages"),n);
 glUniform1i(u("compare"),cmp);glUniform1i(u("reference"),ref);
 glUniform1f(u("targetSign"),g.target?-1.f:1.f);
 glUniform1f(u("spriteSize"),g.pointScale?g.pointSize:float(fmin(g.pointMax,fmax(g.pointMin,g.pointSize))));
 glUniform4f(u("pointScale"),g.pointA,g.pointB,g.pointC,g.pointScale?float(g.viewportH):0.f);
 glUniform2f(u("pointRange"),g.pointMin,g.pointMax);
 glUniform4fv(u("lines[0]"),11,g.vs[0]);
 glUniform4fv(u("factor"),1,g.vs[44]);
 float f[4];argb(f,fog);f[3]=float(g.fogEnabled);
 glUniform4fv(u("fogColor"),1,f);
 glUniform4iv(u("colors[0]"),4,colors);glUniform4iv(u("alphas[0]"),4,alpha);
 glUniform4fv(u("offsets[0]"),4,scroll);
 glUniform1i(u("map0"),0);glUniform1i(u("map1"),1);glUniform1i(u("map2"),2);glUniform1i(u("map3"),3);
}
bool fixedPipeline(StaticShader const&s,Pass const&p,bool transformed,int*map,int cmp,int ref,unsigned fog,bool points){
 if(!p.m_fixedFunctionPipeline||p.m_fixedFunctionPipeline->m_lighting)
   return fail("fixed","lighting requires FFP light support");
 if(!ff)ff=buildFF();
 if(!ff)return false;
 GLint colors[16]={},alpha[16]={};float scroll[16]={};
 int n=0;
 if(p.m_stage)for(auto const*t:*p.m_stage){
  if(!t||t->m_colorOperation==Stage::TO_disable)break;
  auto valid=[](int k){return k>=0&&k<=25&&k!=16&&k!=21&&k!=22;};
  if(n>=4||!valid(t->m_colorOperation)||!valid(t->m_alphaOperation)||t->m_resultArgument!=Stage::TA_current||
   g.uv[n].enabled)return fail("fixed","unsupported stage or transform");
  uint8 uv=0;s.getTextureCoordinateSet(t->m_textureCoordinateSetTag,uv);map[n]=uv<8?uv:0;
  auto cg=t->m_textureCoordinateGeneration;
  if(cg==Stage::CG_scroll1||cg==Stage::CG_scroll2)
    memcpy(scroll+n*4,g.vs[47]+(cg==Stage::CG_scroll1?0:2),8);
  else if(cg!=Stage::CG_passThru)return fail("fixed","coordinate generation");
  if(t->m_textureTag){
   Tex* tex=nullptr;int const own[8]={map[0],map[1],map[2],map[3],-1,-1,-1,-1};Demand::Reading const reading(0xffffffffffff3210ull,own,8); // stage n reads coordinate n, shifted at most
   if(!bindUnit(n,s,*t,&tex)||tex->type!=GL_TEXTURE_2D)return fail("fixed","missing 2D texture");
  }
  const int k=4*n;
  colors[k]=t->m_colorOperation;alpha[k]=t->m_alphaOperation;
#define ARG(j,i) colors[k+j]=int(t->m_colorArgument##i)+8*int(t->m_colorArgument##i##Complement)+16*int(t->m_colorArgument##i##AlphaReplicate);alpha[k+j]=int(t->m_alphaArgument##i)+8*int(t->m_alphaArgument##i##Complement)
  ARG(1,1);ARG(2,2);ARG(3,0);
#undef ARG
  for(int j=1;j<=3;j++)if((colors[k+j]&7)==3||(alpha[k+j]&7)==3)return fail("fixed","temp register");
  ++n;
 }
 ffUniforms(transformed,n,cmp,ref,fog,colors,alpha,scroll);
 glUniform1i(glGetUniformLocation(ff,"pointUV"),points&&g.pointSprite?(g.target?-1:1):0);
 return true;
}
}
