#include "sharedFile/TreeFile.h"
#include <map>
#include <string>
#include <pthread.h>
#include "clientGraphics/TextureList.h"
#include <algorithm>
#include "Translator.h"
#include "SamplerModes.h"
#include "../program/WebMaterials.h"
// Native Gl_api resource wrappers. Only Direct3d9_ShaderImplementationData
// needs ShaderImplementation's existing friendship to inspect its passes.
namespace Web {
static void translateAhead(); // Ahead.inc
// An include file of the vertex programs, read once and kept.
static bool vertexInclude(char const*name,char const**text,size_t*length){
 static pthread_mutex_t lock=PTHREAD_MUTEX_INITIALIZER;static std::map<std::string,std::string> files;
 pthread_mutex_lock(&lock);
 std::map<std::string,std::string>::iterator f=files.find(name);
 if(f==files.end()&&TreeFile::exists(name)){
  if(AbstractFile*const a=TreeFile::open(name,AbstractFile::PriorityData,true)){
   int const n=a->length();unsigned char*const p=a->readEntireFileAndClose();delete a;
   if(p){f=files.insert(std::make_pair(std::string(name),std::string(reinterpret_cast<char const*>(p),size_t(n)))).first;delete[]p;}
  }
 }
 bool const found=f!=files.end();
 if(found){*text=f->second.data();*length=f->second.size();}
 pthread_mutex_unlock(&lock);return found;
}
struct VS final:ShaderImplementationPassVertexShaderGraphicsData {
 bool decoded=false;unsigned writes=0;
 Tag tags[8]={};int count=0;
 explicit VS(ShaderImplementationPassVertexShader const&v){
  auto p=v.m_text;if(!p)return;
  static bool const begun=(swg_vertex_source_use(vertexInclude),translateAhead(),true);(void)begun;
  // The parser runs once per distinct program. No GL context required.
  SwgGLSL stage;
  decoded=swg_convert_vs(stage,reinterpret_cast<unsigned char const*>(p),v.m_textLength);
  if(decoded)writes=stage.writes;
  while(*p){
   while(*p==' '||*p=='\t'||*p=='\r'||*p=='\n')p++;
   if(strncmp(p,"//",2)==0||strncmp(p,"#define",7)==0){
    if(*p=='#'){
     p+=7;while(*p==' '||*p=='\t')p++;
     if(!strncmp(p,"vTextureCoordinateSet",21)||!strncmp(p,"textureCoordinateSet",20)){
      p+=(*p=='v'?21:20);
      char k[5]={};int n=0;
      while(n<4&&*p&&*p>' ')k[n++]=*p++;
      if(n&&count<8)tags[count++]=ConvertStringToTag(k);
     }
    }
    while(*p&&*p!='\n')p++;
   }else break;
  }
 }
};
struct PS final:ShaderImplementationPassPixelShaderProgramGraphicsData {
 bool decoded=false;unsigned reads=0;
 unsigned char dimension[16]={};
 DWORD const*data=nullptr;size_t length=0;
 explicit PS(ShaderImplementationPassPixelShaderProgram const&p){
  if(!p.m_exe||!p.m_wasmExeLength||p.m_wasmExeLength>1048576){fail("PS","no bounded executable");return;}
  data=p.m_exe;length=p.m_wasmExeLength*4;
  SwgGLSL stage;
  decoded=swg_convert_ps(stage,reinterpret_cast<unsigned char const*>(data),length);
  if(decoded){reads=stage.reads;for(int i=0;i<16;++i)dimension[i]=static_cast<unsigned char>(stage.samplers[i]);}
 }
};
struct Pair { Pass const*p=nullptr;unsigned long long reads=1;/* 1: not asked, Demand.inc */GLuint id=0;bool attempted=false;
 bool cloud=false;unsigned cubes=0,volumes=0;
 unsigned materialKey=0;GLuint materialId=0;bool materialKnown=false,materialAttempted=false;
};
struct Shader final:StaticShaderGraphicsData {
 StaticShader const*s=nullptr;int key=0;
 std::vector<Known> known; // by pass, filled by draws
 explicit Shader(StaticShader const&shader){update(shader);}
 void update(StaticShader const&shader)override{
  s=&shader;key=0;
  if(!known.empty())std::vector<Known>().swap(known);
  Texture const*t=nullptr;
  if(shader.getTexture(TAG(M,A,I,N),t)&&t&&texture(*t))key=Demand::orderOf(*texture(*t));
 }
 int getTextureSortKey()const override{return key;}
 ~Shader()override{if(g.shader==this)g.shader=nullptr;}
};
}
namespace Web { namespace Ahead { void created(Web::Pass const*); } }
class Direct3d9_ShaderImplementationData final:public ShaderImplementationGraphicsData {
public:
 // A pixel input the vertex program never writes is 0 (COLOR0 is 1), as the reference DXVK reads it; native draws
 // those pairs (c_punchout.eft, membrane.sht, holonet.sht, intro_text.eft), so no implementation is declined here.
 std::vector<Web::Pair> passes;
 explicit Direct3d9_ShaderImplementationData(ShaderImplementation const&i){
  if(i.m_pass)for(auto*p:*i.m_pass){passes.push_back(Web::Pair());passes.back().p=p;} // by name: the other fields keep their start values
  for(auto const&a:passes)Web::Ahead::created(a.p); // R5-MATS-10
 }
 ~Direct3d9_ShaderImplementationData()override{
  if(Web::g.handle&&!Web::g.lost)for(auto &a:passes){
   if(a.id)swg_program_release(a.id);
   if(a.materialId)swg_program_release(a.materialId);
  }
 }
 static Web::Pair* get(StaticShader const&s,int pass){
  auto *impl=s.getStaticShaderTemplate().getShaderEffect().getActiveShaderImplementation();
  if(!impl||!impl->m_graphicsData)return nullptr;
  auto &list=static_cast<Direct3d9_ShaderImplementationData*>(impl->m_graphicsData)->passes;
  return unsigned(pass)<list.size()?&list[pass]:nullptr;
 }
};
namespace Web {
void color(float *v,VectorArgb const&c){vec(v,c.r,c.g,c.b,c.a);}
void scroll(float const*v){for(int j=0;j<4;j++)g.vs[47][j]=::fmodf(v[j]*g.time,1.f);}
void materialAnew(StaticShader const&s,Pass const&p,float*v);
void material(StaticShader const&s,Pass const&p,Known*known=nullptr){
 float v[4];
 if(!known){materialAnew(s,p,v);scroll(v);return;}
 Known&k=*known;
 if(k.coloured&&Knowing::how()!=2){
  memcpy(g.vs[11],k.colour,80);memcpy(g.vs[44],k.colour+20,32);memcpy(g.ps[5],k.colour+20,32);memcpy(g.ps[7],g.vs[13],16);
  if(k.moves)scroll(k.scroll);else vec(g.vs[47],0,0,0,0);
  return;
 }
 materialAnew(s,p,v);scroll(v);
 bool const moves=v[0]!=0||v[1]!=0||v[2]!=0||v[3]!=0;
 if(k.coloured){
  Knowing::count.colours++;
  float const none[4]={0,0,0,0};
  if(memcmp(g.vs[11],k.colour,80)||memcmp(g.vs[44],k.colour+20,32)||memcmp(g.ps[5],k.colour+20,32)||memcmp(g.ps[7],g.vs[13],16)||
     memcmp(v,k.scroll,16)||moves!=k.moves||(!moves&&memcmp(g.vs[47],none,16)))
   Knowing::differs(Knowing::count.coloursDiffer,"a colour",s.getShaderTemplate().getName().getString(),nullptr);
 }
 memcpy(k.colour,g.vs[11],80);memcpy(k.colour+20,g.vs[44],32);memcpy(k.scroll,v,16);k.moves=moves;k.coloured=true;
}
void materialAnew(StaticShader const&s,Pass const&p,float*moving){
 vec(g.vs[11],1,1,1,1);vec(g.vs[12],1,1,1,1);vec(g.vs[13],0,0,0,1);vec(g.vs[14],0,0,0,1);vec(g.vs[15],0,0,0,0);
 if(!p.m_materialTag){g.vs[13][3]=0;g.vs[14][3]=0;g.vs[15][0]=32;}
 if(p.m_materialTag){
  Material m;
  if(s.getMaterial(p.m_materialTag,m)){
   color(g.vs[11],m.getDiffuseColor());color(g.vs[12],m.getAmbientColor());
   color(g.vs[13],m.getSpecularColor());color(g.vs[14],m.getEmissiveColor());g.vs[15][0]=m.getSpecularPower();
  }
 }
 for(int i=0;i<2;i++){
  auto tag=i?p.m_textureFactorTag2:p.m_textureFactorTag;
  uint32 c=0xffffffffu;if(tag)s.getTextureFactor(tag,c);
  argb(g.vs[44+i],c);argb(g.ps[5+i],c);
 }
 memcpy(g.ps[7],g.vs[13],16);
 StaticShaderTemplate::TextureScroll scroll={};
 if(p.m_textureScrollTag)s.getTextureScroll(p.m_textureScrollTag,scroll);
 moving[0]=scroll.u1;moving[1]=scroll.v1;moving[2]=scroll.u2;moving[3]=scroll.v2;
}
#include "Lights.inc"
// RT-02-01: native Direct3d9_ShaderImplementationData.cpp Compare[] maps C_GreaterOrEqual to D3DCMP_NOTEQUAL and
// C_NotEqual to D3DCMP_GREATEREQUAL, for z, stencil and alpha test alike; authored .sht data renders against that.
constexpr GLenum comp[]={GL_NEVER,GL_LESS,GL_EQUAL,GL_LEQUAL,GL_GREATER,GL_NOTEQUAL,GL_GEQUAL,GL_ALWAYS};
constexpr GLenum blend[]={GL_ZERO,GL_ONE,GL_SRC_COLOR,GL_ONE_MINUS_SRC_COLOR,GL_SRC_ALPHA,GL_ONE_MINUS_SRC_ALPHA,GL_DST_ALPHA,GL_ONE_MINUS_DST_ALPHA,GL_DST_COLOR,GL_ONE_MINUS_DST_COLOR,GL_SRC_ALPHA_SATURATE};
constexpr GLenum op[]={GL_FUNC_ADD,GL_FUNC_SUBTRACT,GL_FUNC_REVERSE_SUBTRACT,GL_MIN,GL_MAX};
constexpr GLenum st[]={GL_KEEP,GL_ZERO,GL_REPLACE,GL_INCR,GL_DECR,GL_INVERT,GL_INCR_WRAP,GL_DECR_WRAP};
bool passState(StaticShader const&s,Pass const&p){
 if(unsigned(p.m_zCompare)>7||unsigned(p.m_alphaTestFunction)>7)return fail("pass","invalid compare");
 toggle(GL_DEPTH_TEST,p.m_zEnable);glDepthMask(p.m_zWrite);glDepthFunc(comp[p.m_zCompare]);
 // VSPS draw-time state, matching the native alpha-fade override.
 // Preserve authored Z, compare, RGB write channels, blend factors and operation.
 bool const fade=g.alphaFade;
 if(fade && !(g.opacity>=0.f && g.opacity<=1.f))return fail("pass","invalid alpha fade");
 bool const writeAlpha=(p.m_writeEnable&8)!=0 && (!fade || p.m_alphaBlendEnable);
 bool const blendEnabled=fade || p.m_alphaBlendEnable;
 glColorMask(!!(p.m_writeEnable&4),!!(p.m_writeEnable&2),!!(p.m_writeEnable&1),writeAlpha);
 toggle(GL_DITHER,p.m_ditherEnable);toggle(GL_BLEND,blendEnabled);
 if(blendEnabled){
  if(unsigned(p.m_alphaBlendSource)>10||unsigned(p.m_alphaBlendDestination)>9||unsigned(p.m_alphaBlendOperation)>4)return fail("pass","invalid blend");
  glBlendFunc(blend[p.m_alphaBlendSource],blend[p.m_alphaBlendDestination]);glBlendEquation(op[p.m_alphaBlendOperation]);
 }
 toggle(GL_STENCIL_TEST,p.m_stencilEnable||BodyMark::writes(p.m_stencilEnable,p.m_zEnable&&p.m_zWrite));
 if(p.m_stencilEnable){
  GLuint write=p.m_stencilWriteMask;uint32 ref=0;if(p.m_stencilReferenceValueTag)s.getStencilReferenceValue(p.m_stencilReferenceValueTag,ref);
  auto side=[&](GLenum face,int fn,int f,int z,int a){
   if(unsigned(fn)>7||unsigned(f)>7||unsigned(z)>7||unsigned(a)>7)return false;
   GLenum compare=comp[fn];GLuint r=ref,mask=p.m_stencilMask;BodyMark::own(compare,r,mask,write);
   glStencilFuncSeparate(face,compare,GLint(r),mask);
   glStencilOpSeparate(face,st[f],st[z],st[a]);return true;
  };
  if(!side(p.m_stencilTwoSidedMode?GL_BACK:GL_FRONT_AND_BACK,p.m_stencilCompareFunction,p.m_stencilFailOperation,p.m_stencilZFailOperation,p.m_stencilPassOperation)||
    (p.m_stencilTwoSidedMode&&!side(GL_FRONT,p.m_stencilCounterClockwiseCompareFunction,p.m_stencilCounterClockwiseFailOperation,p.m_stencilCounterClockwiseZFailOperation,p.m_stencilCounterClockwisePassOperation)))
    return fail("pass","invalid stencil");
  glStencilMask(write);
 }
 BodyMark::pass(p.m_stencilEnable,p.m_zEnable&&p.m_zWrite);
 return true;
}
struct SampleCache {GLuint slot;unsigned state;};
static SampleCache samples[16]={};
// Per-context, single-level null equivalent. Never leave the previous mesh bound.
static GLuint nullStage[6]={}; // [0..2] no texture, [3..5] texture of another dimension than the shader declares
static GLenum stageTarget(int dimension) {
 return dimension==2?GL_TEXTURE_2D:dimension==3?GL_TEXTURE_CUBE_MAP:dimension==4?GL_TEXTURE_3D:0;
}
static bool bindNullStage(int slot,int dimension,bool mismatch=false) {
 GLenum const target=stageTarget(dimension);
 if(!target||unsigned(slot)>=16)return fail("null stage","bad slot or dimension");
 GLuint &cached=nullStage[dimension-2+(mismatch?3:0)];
 glActiveTexture(GL_TEXTURE0+slot);
 glBindSampler(slot,0);
 if(!cached){
  GLuint name=0;
  glDrain("null stage allocation (earlier)");
  glGenTextures(1,&name);
  if(!name)return fail("null stage","no texture name");
  glBindTexture(target,name);
  unsigned char const color[4]={0,0,0,(unsigned char)(mismatch?0:255)};
  if(target==GL_TEXTURE_3D)
   glTexImage3D(target,0,GL_RGBA8,1,1,1,0,GL_RGBA,GL_UNSIGNED_BYTE,color);
  else if(target==GL_TEXTURE_CUBE_MAP){
   for(int face=0;face<6;++face)
    glTexImage2D(GL_TEXTURE_CUBE_MAP_POSITIVE_X+face,0,GL_RGBA8,1,1,0,GL_RGBA,GL_UNSIGNED_BYTE,color);
  }else glTexImage2D(target,0,GL_RGBA8,1,1,0,GL_RGBA,GL_UNSIGNED_BYTE,color);
  glTexParameteri(target,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
  glTexParameteri(target,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
  glTexParameteri(target,GL_TEXTURE_MAX_LEVEL,0);
  if(!glCheckAlways("null stage allocation")){glDeleteTextures(1,&name);return false;}
  cached=name;
 }else glBindTexture(target,cached);
 return true;
}

struct UnitState {
 enum Result{Bad,Missing,OtherDimension,Good};
 Tex*t=nullptr;Texture const*file=nullptr;char const*where="sampler",*why="";
 int u=0,v=0,w=0,mip=0,min=0,mag=0,af=1;unsigned key=0;
};
// What bindUnit would bind. No GL.
template<class T> UnitState::Result unitState(int unitNo,StaticShader const&s,T const&stage,bool out,PS const*pixel,UnitState&o){
 if(unitNo<0||unitNo>=16){o.why="unit out of range";return UnitState::Bad;}
 StaticShaderTemplate::TextureData td={};
 td.mipFilter=td.minificationFilter=td.magnificationFilter=StaticShaderTemplate::TF_linear;
 bool const localRecord=s.getTextureData(stage.m_textureTag,td);
 auto *t=td.texture?texture(*td.texture):nullptr;
 bool globalBound=false;
 for(auto &b:g.globals)if(b.tex&&b.tag==stage.m_textureTag){t=b.tex;globalBound=true;break;}
 if(out && pixel && !t && SwgNullStage::eligible(unitNo,unsigned(stage.m_textureTag),localRecord,
       td.texture!=nullptr,t!=nullptr,pixel->decoded,pixel->data?unsigned(pixel->data[0]):0,
       pixel->dimension[unitNo])){
  return UnitState::Missing;
 }
 if(!t||!t->valid||t==g.target||t->active){o.why="unbound texture or feedback";return UnitState::Bad;}
 if(pixel&&pixel->decoded&&pixel->data&&pixel->data[0]==0xffff0200u){
  GLenum const declared=stageTarget(pixel->dimension[unitNo]);
  // Shipped case: a_envmask_specmap_cbmp_ps20 declares s3 (ENVM, a cube map) as 2D. Native draws it, and the
  // reference DXVK reads the stage as (0,0,0,0), so draw with that instead of dropping the object.
  if(declared&&t->type!=declared){
   if(!out){o.where="shader";o.why="resource and sampler dimension mismatch";return UnitState::Bad;}
   return UnitState::OtherDimension;
  }
 }
 o.t=t;o.file=globalBound?nullptr:td.texture;
 int u=td.addressU==StaticShaderTemplate::TA_invalid?int(stage.m_textureAddressU):int(td.addressU);
 int v=td.addressV==StaticShaderTemplate::TA_invalid?int(stage.m_textureAddressV):int(td.addressV);
 int w=td.addressW==StaticShaderTemplate::TA_invalid?int(stage.m_textureAddressW):int(td.addressW);
 int mip=td.mipFilter==StaticShaderTemplate::TF_invalid?int(stage.m_textureMipFilter):int(td.mipFilter);
 int min=td.minificationFilter==StaticShaderTemplate::TF_invalid?int(stage.m_textureMinificationFilter):int(td.minificationFilter);
 int mag=td.magnificationFilter==StaticShaderTemplate::TF_invalid?int(stage.m_textureMagnificationFilter):int(td.magnificationFilter);
 if(!SamplerModes::addressOk(u)||!SamplerModes::addressOk(v)||(t->type==GL_TEXTURE_3D&&!SamplerModes::addressOk(w))||
    !SamplerModes::filterOk(mag)||!SamplerModes::filterOk(min)||!SamplerModes::filterOk(mip))
  {o.why="unsupported address or filter";return UnitState::Bad;}
 int af=g.anisotropy&&(min==3||mag==3)&&td.maxAnisotropy>1?int(fmin(td.maxAnisotropy,g.maxAnisotropy)):1;
 // RT-01-05: W is only validated for volume textures; an unvalidated W must not spill into the filter bits.
 if(t->type!=GL_TEXTURE_3D)w=0;
 unsigned key=1+(u|(v<<3)|(w<<6)|(min<<9)|(mag<<12)|(mip<<15)|(af<<18));
 o.u=u;o.v=v;o.w=w;o.mip=mip;o.min=min;o.mag=mag;o.af=af;o.key=key;return UnitState::Good;
}
void setSampler(GLuint slot,UnitState const&o){
  int const u=o.u,v=o.v,w=o.w,mip=o.mip,min=o.min,mag=o.mag,af=o.af;struct{GLuint slot;}const q={slot};
  glSamplerParameteri(q.slot,GL_TEXTURE_WRAP_S,SamplerModes::glWrap(u));glSamplerParameteri(q.slot,GL_TEXTURE_WRAP_T,SamplerModes::glWrap(v));
  glSamplerParameteri(q.slot,GL_TEXTURE_WRAP_R,SamplerModes::glWrap(w));
  glSamplerParameteri(q.slot,GL_TEXTURE_MAG_FILTER,mag<2?GL_NEAREST:GL_LINEAR);
  glSamplerParameteri(q.slot,GL_TEXTURE_MIN_FILTER,!mip?(min<2?GL_NEAREST:GL_LINEAR):mip==1?(min<2?GL_NEAREST_MIPMAP_NEAREST:GL_LINEAR_MIPMAP_NEAREST):(min<2?GL_NEAREST_MIPMAP_LINEAR:GL_LINEAR_MIPMAP_LINEAR));
  if(g.anisotropy)glSamplerParameterf(q.slot,0x84fe,af);
}
namespace Knowing {
static Known*of(Shader&s,int pass){
 if(!how()||unsigned(pass)>=16)return nullptr;
 if(has!=g.anisotropy||cap!=g.maxAnisotropy){has=g.anisotropy;cap=g.maxAnisotropy;++look;}
 if(s.known.size()<=size_t(pass))s.known.resize(size_t(pass)+1);
 return &s.known[size_t(pass)];
}
template<class T> static void note(Known&known,int unitNo,T const&stage,UnitState const&o){
 if(unsigned(unitNo)>=Known::Units)return;
 Known::Unit&k=known.unit[unitNo];
 k.stage=nullptr;
 if(!o.file||o.t->type==GL_TEXTURE_3D)return;
 k.stage=&stage;k.tag=unsigned(stage.m_textureTag);k.bit=bitOf(k.tag);k.file=o.file;k.key=o.key;k.look=look;k.regular=regular(*o.file);
}
// What unitState() would answer, if that is Good; false: ask it.
template<class T> static bool recall(Known const&known,int unitNo,T const&stage,PS const&pixel,UnitState&o){
 if(unsigned(unitNo)>=Known::Units)return false;
 Known::Unit const&k=known.unit[unitNo];
 if(k.stage!=&stage||k.tag!=unsigned(stage.m_textureTag))return false;
 if(k.look!=look)return false;
 if(globalTags>>k.bit&1){count.global++;return false;}
 Tex*const t=texture(*k.file);
 if(!t||!t->valid||t==g.target||t->active||t->type==GL_TEXTURE_3D)return false;
 if(regular(*k.file)!=k.regular)return false;
 if(pixel.decoded&&pixel.data&&pixel.data[0]==0xffff0200u){GLenum const declared=stageTarget(pixel.dimension[unitNo]);if(declared&&t->type!=declared)return false;}
 unsigned const x=k.key-1;
 o.t=t;o.file=k.file;o.key=k.key;o.u=x&7;o.v=x>>3&7;o.w=x>>6&7;o.min=x>>9&7;o.mag=x>>12&7;o.mip=x>>15&7;o.af=int(x>>18);
 return true;
}
static void compare(UnitState const&k,UnitState const&o,UnitState::Result r,StaticShader const&s){
 count.compared++;
 if(r!=UnitState::Good||k.t!=o.t||k.file!=o.file||k.key!=o.key||k.u!=o.u||k.v!=o.v||k.w!=o.w||k.mip!=o.mip||k.min!=o.min||k.mag!=o.mag||k.af!=o.af)
  differs(count.differ,"a picture",s.getShaderTemplate().getName().getString(),k.file->getName());
}
}
template<class T> bool bindUnit(int unitNo,StaticShader const&s,T const&stage,Tex**out=nullptr,PS const*pixel=nullptr,Known*known=nullptr){
 UnitState o;auto r=UnitState::Good;
 bool const again=known&&Knowing::recall(*known,unitNo,stage,*pixel,o);
 if(known)Knowing::saw(again);
 if(!again||Knowing::how()==2){
  UnitState const k=o;o=UnitState();
  r=unitState(unitNo,s,stage,out!=nullptr,pixel,o);
  if(known){
   if(Knowing::how()==2){
    Knowing::count.asked++;if(again){Knowing::count.known++;Knowing::compare(k,o,r,s);}
    if(fmod(Knowing::count.asked,1e6)==0)Knowing::tell();
   }
   if(r==UnitState::Good)Knowing::note(*known,unitNo,stage,o);
  }
 }
 if(r==UnitState::Bad){if(out&&o.t)*out=o.t;return fail(o.where,o.why);}
 if(out)*out=o.t;
 if(r==UnitState::Missing)return bindNullStage(unitNo,SwgNullStage::stageDimension(unsigned(pixel->data[0]),pixel->dimension[unitNo]));
 if(r==UnitState::OtherDimension)return bindNullStage(unitNo,pixel->dimension[unitNo],true);
 glActiveTexture(GL_TEXTURE0+unitNo);Demand::unit=unitNo;Demand::use(*o.t);glBindTexture(o.t->type,o.t->id);
 SampleCache &q=samples[unitNo];
 if(!q.slot)glGenSamplers(1,&q.slot);
 glBindSampler(unitNo,q.slot);
 if(q.state!=o.key){q.state=o.key;setSampler(q.slot,o);}
 return true;
}
bool fixedPipeline(StaticShader const&,Pass const&,bool,int*,int,int,unsigned,bool);
// untestedPrograms, off: a pass that never tests alpha gets a program without that test (SwgProgram.cpp, dropTest). The picture is
// the same. Asked once, before the first link: a pass keeps the program it was linked with.
extern "C" void swg_program_untested(bool);
extern "C" GLuint swg_gradient_sky_link(char const*,const void*,size_t,char const*,const void*,size_t);
struct Untested{
 static bool on(){static bool const v=[]{bool const b=ConfigFile::getKeyBool("ClientGraphics","untestedPrograms",false);fprintf(stderr,"SWG untestedPrograms %s\n",b?"on":"off");return b;}();return v;}
 explicit Untested(bool testEnabled){swg_program_untested(on()&&!testEnabled);}
 ~Untested(){swg_program_untested(false);}
};
#include "WebMaterials.inc"
// The program for one shader pair, exactly as a draw asks for it. Ahead.inc uses the same function to start links early.
static GLuint linkPair(ShaderImplementationPassVertexShader const&v,ShaderImplementationPassPixelShaderProgram const&f,
  VS const&vs,PS const&ps,unsigned cubes,unsigned volumes,bool&isCloud){
  GLuint id=0;
  swg_program_sampler_cubes(cubes);swg_program_sampler_volumes(volumes);
  if(!cubes&&!volumes&&vs.count==0&&
     CEdge::cloud(v.m_fileName.getString(),v.m_text,v.m_textLength,f.m_fileName.getString(),ps.data,ps.length)){
   id=swg_cloud_link(v.m_fileName.getString(),v.m_text,v.m_textLength,
           f.m_fileName.getString(),ps.data,ps.length);
   isCloud=id!=0;
  }
  if(!id){
   // Read once, before either a warm link or a demand link. A refused
   // variant always falls through to the unmodified stock program.
   static bool const skyNoise=ConfigFile::getKeyBool("ClientTerrain","skyNoise",false);
   if(skyNoise&&!cubes&&!volumes)
    id=swg_gradient_sky_link(v.m_fileName.getString(),v.m_text,v.m_textLength,
      f.m_fileName.getString(),ps.data,ps.length);
   if(!id)id=swg_program_link(v.m_fileName.getString(),v.m_text,v.m_textLength,f.m_fileName.getString(),ps.data,ps.length);
   ++PerfBlock::links;
  }
  return id;
}
extern "C" void swg_program_quick(bool);
uint8 alphaReference(StaticShader const&s,Pass const&p){
 uint8 ref=0;
 if(p.m_alphaTestEnable){
  // Built-in literal tags are pass constants, not shader table references.
  // Match native PassData even for authored tags absent from a material.
  Tag const tag=p.m_alphaTestReferenceValueTag;
  switch(tag){
   case TAG(A,2,5,5):ref=255;break;
   case TAG(A,1,2,8):ref=128;break;
   case TAG(A,0,0,1):ref=1;break;
   case TAG(A,0,0,0):ref=0;break;
   default:if(!s.getAlphaTestReferenceValue(tag,ref))ref=1;break;
  }
 }
 // D3D9 truncates the authored byte after multiplication. The VSPS shader
 // already receives opacity in c42/c43, so do not multiply color again.
 if(g.alphaFade)ref=static_cast<uint8>(float(ref)*g.opacity);
 return ref;
}
unsigned fogColor(Pass const&p){return p.m_fogMode==Pass::FM_Normal?g.fogArgb:p.m_fogMode==Pass::FM_Black?0xff000000u:0xffffffffu;}
bool setupShader(bool transformed,int uvMap[8],bool points){
 static bool const &quick=SwgLive::keep("quickProgramLookup", ConfigFile::getKeyBool("ClientGraphics","quickProgramLookup",true));
 static bool told=!quick;if(told!=quick)swg_program_quick(told=quick);
 bendReady();
 ClipCloud::enabled=false;
 if(!g.shader||!g.shader->s||g.planeMask)return fail("shader","no shader or unsupported clip plane");
 StaticShader const&s=*g.shader->s;
 Pair*pair=Direct3d9_ShaderImplementationData::get(s,g.pass);
 if(!pair||!pair->p)return fail("shader","pass not present");
 Pass const&p=*pair->p;
 if(!passState(s,p))return false;
 Known*const known=Knowing::of(*g.shader,g.pass);
 material(s,p,known);lightData(s.obeysLightScale(),s.containsPrecalculatedVertexLighting());
 uint8 const ref=alphaReference(s,p);
 int cmp=p.m_alphaTestEnable?int(p.m_alphaTestFunction)+1:0;
 unsigned fog=fogColor(p);
 if(!p.m_vertexShader&&!p.m_pixelShader)return fixedPipeline(s,p,transformed,uvMap,cmp==6?7:cmp==7?6:cmp,ref,fog,points); // RT-02-02: Fixed.inc decodes engine order; swap to native's Compare[]
 if(!p.m_vertexShader||!p.m_pixelShader||!p.m_pixelShader->m_program)return fail("program","hybrid fixed and programmable");
 auto &v=*p.m_vertexShader;
 auto &f=*p.m_pixelShader->m_program;
 auto vs=static_cast<VS*>(v.m_graphicsData);
 auto ps=static_cast<PS*>(f.m_graphicsData);
 if(!vs||!ps||!v.m_text||!ps->data)return fail("program","missing executable");
 for(int i=0;i<vs->count;i++){
  uint8 x=0;s.getTextureCoordinateSet(vs->tags[i],x);uvMap[i]=x<8?x:0;
 }
 if(pair->reads==1)pair->reads=Demand::findReads(v.m_text,v.m_textLength,ps->data,ps->length);
 Demand::Reading const reading(pair->reads,uvMap,vs->count);
 unsigned cubes=0,volumes=0;
 unsigned environment=0,waterMaps=0;
 bool const waterDraw=Lighting::waterDraw();
 if(p.m_pixelShader->m_textureSamplers)for(auto *sam:*p.m_pixelShader->m_textureSamplers){
  Tex*t=nullptr;
  if(!sam||!bindUnit(sam->m_textureIndex,s,*sam,&t,ps,known))return false;
  if(!t){
   int const slot=sam->m_textureIndex;
   GLenum const declared=stageTarget(SwgNullStage::stageDimension(unsigned(ps->data[0]),ps->dimension[slot]));
   if(declared==GL_TEXTURE_CUBE_MAP)cubes|=1u<<slot;
   else if(declared==GL_TEXTURE_3D)volumes|=1u<<slot;
   else if(declared!=GL_TEXTURE_2D)return fail("shader","missing sampler dimension");
   continue;
  }
  if(t->type==GL_TEXTURE_CUBE_MAP){
   cubes|=1u<<sam->m_textureIndex;
   if(sam->m_textureTag==TAG(E,N,V,M)&&t->id&&!t->borrowed&&!t->missing&&!t->render)
    environment|=1u<<sam->m_textureIndex;
  }
  else if(t->type==GL_TEXTURE_3D)volumes|=1u<<sam->m_textureIndex;
  else if(t->type!=GL_TEXTURE_2D)return fail("shader","unknown sampler target");
  else if(waterDraw&&unsigned(sam->m_textureIndex)<3&&t->id&&!t->borrowed&&!t->missing&&!t->render&&
          sam->m_textureTag==(sam->m_textureIndex?TAG(N,R,M,L):TAG(M,A,I,N)))
   waterMaps|=1u<<sam->m_textureIndex;
 }
 if(!pair->attempted){
  pair->attempted=true;pair->cubes=cubes;
  pair->volumes=volumes;
  {Untested const untested(p.m_alphaTestEnable);pair->id=linkPair(v,f,*vs,*ps,cubes,volumes,pair->cloud);}
 }
 if(!pair->id)return fail("program",swg_program_error());
 if(cubes!=pair->cubes||volumes!=pair->volumes)return fail("program","sampler dimension mismatch");
 ClipCloud::enabled=pair->cloud&&!transformed&&!points&&uvMap[0]==0&&uvMap[1]==1;
 swg_program_viewport(g.viewportW,g.viewportH);swg_program_target(g.target?1:0);
 swg_program_tests(g.fogEnabled,fog,cmp,ref); // RT-02: Pixel.cpp decodes D3DCMP numbering; engine index+1 already lands on native's swapped Compare[] entry
 swg_program_opacity(1.f);
 swg_program_point(points&&g.pointSprite,points?float(fmin(g.pointMax,fmax(g.pointMin,g.pointSize))):1.f);
 if(environment&&environment==cubes&&!volumes&&!transformed&&!points&&
    !(g.streams[0]&&g.streams[0]->bend)&&bindWebMaterial(*pair,s,v,f,*ps,waterMaps))return true;
 GLuint program=pair->id;
 if(Instances::issue){
  bool const eligible=!ClipCloud::enabled&&!points&&!transformed;
  GLuint const variant=eligible?swg_program_instanced(program):0;
  Instances::ready=variant!=0;if(variant)program=variant;
 }
 if(!swg_program_bind(bendProgram(program,uvMap,vs->count),g.vs[0],68,g.ps[0],32))return fail("program",swg_program_error());
 bendUniforms();return true;
}
}
