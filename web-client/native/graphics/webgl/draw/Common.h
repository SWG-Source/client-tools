#pragma once
#include "Interface.h"
#include "GlState.h"
#include "sharedFoundation/TemporaryCrcString.h"
#include "sharedFoundation/ConfigFile.h"
class Gl08TextureData;
namespace Web {
 using Pass=ShaderImplementationPass;
 using Stage=ShaderImplementationPassStage;
 using Tex=Gl08TextureData;
 struct Buffer;
 struct Shader;
 struct Target;
 struct Context {
  EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle=0;
  bool owns=false,scene=false,lost=false,reset=false,srgb=false,floatRT=false,floatLinear=false,s3tc=false,rgtc=false,frameError=false;
  // R5 PRESENT, BACKEND-07. A question for errors stops the game until the graphics process has caught up. With
  // [Direct3d9] lazyGlChecks (default on) they are asked where the card is idle anyway, at most every 120 pictures. The
  // first error brings back every single check for 600 pictures, and for good at the third time.
  bool strictGL=true,lazyGL=false;unsigned strictTrips=0,strictClean=0,sinceCheck=0;
  bool wire=false,bloom=false,scissor=false;
  int width=0,height=0,w=0,h=0,viewportW=0,viewportH=0,capability=0;
  bool anisotropy=false;float maxAnisotropy=1;GlCullMode cull=GCM_none;uint32 fogArgb=0;bool fogEnabled=false;
  GlMatrix4x4 rigidModel={};
  unsigned markers=0,pixDepth=0;
  unsigned draws=0,triangles=0,lastDraws=0,errors=0,cookie=1;
  char error[192]={};
  unsigned char *lock=nullptr;
  Gl_api::CallbackFunction lostList[64]={},restoreList[64]={};
  GLuint vao=0,quad=0,remap=0;
  int quadCount=0;
  Buffer* streams[2]={};
  Buffer* indices=nullptr;
  int indexHint=32768;
  Tex *target=nullptr;
  int targetFace=0,targetMip=0;
  struct Binding {Tag tag;Tex* tex;} globals[128]={};
  Shader *shader=nullptr;
  const StaticShader* bad=nullptr;
  int pass=0;
  bool positional=false,alphaFade=false,pointSprite=false,pointScale=false;
  float opacity=1,elapsed=0,pointSize=1,pointMin=1,pointMax=64,pointA=1,pointB=0,pointC=0;
  float brightness=1,contrast=1,gamma=1;
  float vs[256][4]={},ps[224][4]={},fog[4]={};
  float planes[6][4]={};
  uint32 planeMask=0;
  GlMatrix4x4 model={},view={},projection={},prevView={},prevProjection={},prevModel={};
  struct UV { bool enabled,projected;int dimension;float transform[16]; } uv[8]={};
  float time=0;
  Tag phase=0;
  uint64 objectId=0;
  uint32 objectFlags=0;
 } g;
 bool fail(char const *op,char const *why){
  ++g.errors;g.frameError=true;
  snprintf(g.error,sizeof(g.error),"%s: %.144s",op,why?why:"unknown");
  return false;
 }
 // Allocations made once, and set-up.
 bool glCheckAlways(char const *op){
  const GLenum error=glGetError();if(!error)return true;
  char buf[24];snprintf(buf,sizeof(buf),"GL 0x%04x",error);return fail(op,buf);
 }
 // Call sites inside a picture: a question only in strict mode.
 bool glCheck(char const *op){return !g.strictGL||glCheckAlways(op);}
 bool cardFull=false,cardNew=false; // Room.inc: storage was refused once; new storage since the last answer. Then ask more often
 void (*cardAsked)(bool full)=nullptr; // Demand.inc wants to know when storage was refused, and until when all was well
 // The question on behalf of all calls so far.
 void glReportFrame(char const *op,GLenum error){
  if(error&&cardAsked){ // refused storage isn't a mistake of a call: Demand.inc makes room. The uploads into it fail too, and may be told first.
   GLenum other=0;bool full=false;
   for(int i=0;i<8&&error;++i){if(error==GL_OUT_OF_MEMORY)full=true;else if(!other)other=error;error=glGetError();}
   if(full){cardAsked(true);return;}
   error=other;
  }
  if(!error){
   if(cardAsked)cardAsked(false);
   if(g.lazyGL&&g.strictGL&&g.strictTrips<3&&++g.strictClean>=600)g.strictGL=false;
   return;
  }
  g.strictClean=0;
  if(!g.strictGL){g.strictGL=true;++g.strictTrips;std::fprintf(stderr,"SWG WebGL: error 0x%x before %s; every call group is checked again\n",unsigned(error),op);}
  char buf[24];snprintf(buf,sizeof(buf),"GL 0x%04x",error);fail(op,buf);
  for(int i=0;i<8&&glGetError()!=GL_NO_ERROR;++i){}
 }
 void glCheckFrame(char const *op){
  g.sinceCheck=0;
  glReportFrame(op,glGetError());
 }
 // After a shown picture. idle: the card has finished everything, so the answer comes at once.
 void glCheckShown(bool idle){
  static bool was=g.lazyGL;if(was!=g.lazyGL){was=g.lazyGL;g.strictGL=!was;g.strictClean=0;}   // changed by a test
  ++g.sinceCheck;
  if(g.strictGL||(idle&&g.sinceCheck>=(cardFull?10:cardNew?60:120))||g.sinceCheck>=(cardNew?300:1200))glCheckFrame("present");
 }
 // Before calls judged by glCheckAlways: an older error must not fail this allocation.
 void glDrain(char const *op){glCheckFrame(op);}
 // Memory for whoever locked something that can't be locked: nobody asks, they write. What stands in it is forgotten.
 void *nowhere(size_t bytes){
  static unsigned char*spare=nullptr;static size_t size=0;
  if(bytes>size){free(spare);size=bytes;spare=(unsigned char*)malloc(size);if(!spare){std::fprintf(stderr,"SWG WebGL: no memory for a lock of %zu bytes\n",bytes);abort();}}
  memset(spare,0,bytes);return spare;
 }
 // Nothing of the program stands in the first 1024 bytes, but a browser lets a null pointer write there. Once a picture: one line if it happened.
 void guardLow(){
  static unsigned long long first[128];static int state=0;if(state==2)return;
  static unsigned long long const volatile*volatile at=nullptr;unsigned long long const volatile*const low=at;
  if(!state){for(int i=0;i<128;i++)first[i]=low[i];state=1;return;}
  unsigned long long changed=0;for(int i=0;i<128;i++)changed|=low[i]^first[i];
  if(!changed)return;
  state=2;std::fprintf(stderr,"SWG LOW MEMORY WRITTEN: something wrote to address 0, the program's data may be damaged. It begins with %016llx %016llx %016llx %016llx\n",low[0],low[1],low[2],low[3]);
 }
 bool inRange(int x,int len,int max){return x>=0&&len>0&&len<=max&&x<=max-len;}
 void toggle(GLenum key,bool enabled){if(enabled)glEnable(key);else glDisable(key);}
 bool setupShader(bool transformed,int uvMap[8],bool points);
 void detachTarget();
 void disposeShaders();
 void forgetResources();
}
