// Host-only regression. Include the renderer's actual scheduling and ownership
// logic. The source and texture doubles supply no game bytes or GL context.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

#define EMSCRIPTEN_KEEPALIVE
using GLuint = unsigned;
using GLenum = unsigned;
using GLsync = void *;
enum { GL_TEXTURE_2D, GL_RGBA, GL_UNSIGNED_BYTE, GL_RGBA8, GL_TEXTURE_MIN_FILTER,
       GL_TEXTURE_MAX_LEVEL, GL_NEAREST, GL_TIMEOUT_EXPIRED, GL_SYNC_GPU_COMMANDS_COMPLETE };
void glGenTextures(...) {} void glBindTexture(...) {} void glTexStorage2D(...) {}
void glTexSubImage2D(...) {} void glTexParameteri(...) {} void glDeleteSync(...) {}
GLsync glFenceSync(...) {return nullptr;} GLenum glClientWaitSync(...) {return 0;}
double emscripten_get_now() {return 0;}
namespace ConfigFile {
 int getKeyInt(const char*, const char*, int x) {return x;}
 bool getKeyBool(const char*, const char*, bool x) {return x;}
}
namespace PerfBlock {enum { Loading=1 }; struct {int flags;} block;}
namespace SwgSharedGpu {bool gameTexture(const char*) {return true;}}
enum TextureFormat { TF_RGBA, TF_Count };
enum { CF_none };
struct TextureGraphicsData {
 struct LockData {
  bool m_readOnly=false; int m_level=0;
  LockData(...) {}
  void *getPixelData() {static unsigned char data[256*256*4];return data;}
 };
};
struct Texture {
 int getWidth() const {return 256;} int getHeight() const {return 256;}
 int getMipmapLevelCount() const {return 9;} const char *getName() const {return "texture/test.dds";}
 bool isDynamic() const {return false;} bool isRenderTarget() const {return false;}
};
static unsigned serial, deleted[32];
struct Gl08TextureData : TextureGraphicsData {
 struct Later; static Later *making; Later *later=nullptr;
 int w,h,levels,type,order=0,writes=0,changes=0;
 unsigned id=0,seen=0,card=0;TextureFormat format=TF_RGBA;
 bool valid=true,compressed=false,sharedSource=true,whole=false,suspect=false;
 int internal=0,cut=0;
 unsigned char first[6][4]={};bool representative[6]={};
 Gl08TextureData(int w,int h,int,int levels,int type,bool,const TextureFormat*,int,int=0,bool=false,bool=true)
 :w(w),h(h),levels(levels),type(type) {
  if(making){later=making;making=nullptr;}else{id=++serial;card=w*h*4;}
 }
 ~Gl08TextureData(){if(id)++deleted[id];}
 void lock(LockData&) {} void unlock(LockData&) {}
};
Gl08TextureData::Later *Gl08TextureData::making;
namespace Web {
 using Tex=Gl08TextureData;
 namespace Demand {struct Next {void *source;void const *bytes;int format;};static Next next;}
 namespace Room {static unsigned frame;static void asked(bool) {} void need(Tex&) {} void ingredient(bool,bool) {}}
 struct GlMatrix4x4 {float matrix[4][4];};
 struct Buffer {
  int id,count,sets,sz,dims[8]; unsigned char*bytes;bool dynamic,own,bend;
  struct {int offsetPosition,offsetOoz,offsetTextureCoordinateSet[8];} d;
 };
 struct {bool handle=true,lost=false;int viewportH;Buffer*streams[2];GlMatrix4x4 view,projection,model;} g;
 struct {unsigned now;} cardBytes;
 void (*cardAsked)(bool);
 void glCheckFrame(const char*) {} void fail(const char*,const char*) {}
 int mipDim(int n,int m){return std::max(1,n>>m);}
 int pitch(TextureFormat,int w){return 4*w;} int rows(TextureFormat,int h){return h;}
 bool bc(TextureFormat){return false;} int textureBytes(...){return 0;}
}
#include "../draw/Demand.inc"

static int response;
extern "C" int swg_texture_source_ask(void*,int how){return how ? response : int(response>0);}
extern "C" double swg_texture_source_time(double){return 1;}
extern "C" void swg_texture_source_copy(void*,double,int,void*){}
extern "C" void swg_texture_source_used(void*){}
extern "C" void swg_texture_source_delete(void*){}

using namespace Web::Demand;
static int failures;
static void check(bool ok,const char *message){
 if(!ok){std::fprintf(stderr,"FAIL: %s\n",message);++failures;}
}
static Web::Tex *picture(){
 static const unsigned char bytes[350000]={};
 static const TextureFormat f=TF_RGBA;
 swg_texture_demand_next(nullptr,bytes,f);
 return static_cast<Web::Tex*>(make(Texture{},&f,1));
}
static void failedRead(){
 auto *t=picture();auto &l=*t->later;
 waitFor(*t);
 slice(*t,1024); // one row, with the other rows still pending
 const auto partial=l.next->id;
 response=0;grow(false);
 check(l.listed&&l.next&&l.row==1&&l.at==1024&&!l.tries,"async wait must preserve progress");
 response=-1;grow(false);grow(false);
 check(l.listed&&l.next&&l.tries==2&&!deleted[partial],"two failed reads must remain retryable");
 grow(false);
 check(l.given&&!l.listed&&wishes.empty()&&l.again==frame,"third failure must stop scheduling");
 check(!l.next&&!l.row&&!l.at&&deleted[partial]==1,"terminal failure must release the partial texture");
 frame+=599;waitFor(*t);check(!l.listed,"retry must respect cooldown");
 ++frame;waitFor(*t);response=1;grow(false);
 check(whole(*t)&&!l.given&&!l.tries,"retry must finish the replacement");
 proven=made;grow(false);
 check(l.done&&l.full&&!l.next&&wishes.empty(),"confirmed retry must promote");
 forget(*t);delete t;
 check(deleted[partial]==1,"partial texture must be deleted exactly once");
}
static void settleWhileReducing(){
 auto *t=picture();auto &l=*t->later;
 response=1;finish(*t);proven=made;
 const auto original=t->id,tiny=l.tiny->id;
 l.nextCut=1;waitFor(*t);slice(*t,512);
 auto *replacement=l.next;const auto partial=replacement->id;
 settle(*t);
 check(!t->later&&t->id==original&&t->card&&!deleted[original],"settle must retain full-size storage");
 check(wishes.empty()&&all.empty()&&deleted[tiny]==1,"settle must retire demand state");
 check(deleted[partial]==1,"settle must release the unfinished downsize");
 if(!deleted[partial])delete replacement; // keep a failing run leak-free
 delete t;
 check(deleted[original]==1,"full-size storage must transfer exactly once");
}
int main(){
 failedRead();settleWhileReducing();
 if(failures)return 1;
 std::puts("Demand lifetime checks passed");
}
