#ifndef SWG_PERF_BLOCK_INC
#define SWG_PERF_BLOCK_INC
// PERF-REC engine half (GFX-PRESENT): the counter block swg_perf_block that the page recorder
// (fork public/native/perf.mjs, ?perf=1) reads once a second. Layout v1 per the fork's
// NATIVE-MODULES.md plus backward compatible additions agreed with FORK-HOST:
//   off 20  f32 clockRatio: game clock / real time over the last ~1 s (0 = not yet, -1 = no Clock)
//   after the gameMs ring: a third ring presentMs (time inside present(), including any frame yield)
//   after presentMs: f32 speedMps, the player's ground speed (x/z distance over real time, ~1 s window;
//                    -1 = unknown). Position itself is never stored.
//   after speedMps (offset 48+12*cap+40): the frame's parts, see sharedDebug/src/shared/SwgPerfParts.h. The engine fills
//                    it, and only while the page keeps its 'request' word at 1; this file adds the renderer's counts.
//   flags: 1 LOADING, 2 MOVING, 4 TOWN, 8 DIRECT, 16 VALID (the game state writer has run at least
//          once; without it the page says "unknown"), 32 AREA (TOWN is meaningful; not written yet).
// Writer cost: two clock reads and a few stores per present, plus swg_perf_state() once per game
// frame (a few stores; the planet name is copied only when it changes).
#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define SWG_PERF_KEEP EMSCRIPTEN_KEEPALIVE
#else
#define SWG_PERF_KEEP
#endif
#include <stdint.h>
#include <cstddef>
#include <cstring>
#ifndef SWG_PERF_NOW
#define SWG_PERF_NOW() emscripten_get_now()
#endif
// Clock::frameTime() (sharedFoundation, real == float). Weak: the graphics archive still links alone.
extern "C++" float swgPerfClockFrameTime() __asm__("_ZN5Clock9frameTimeEv") __attribute__((weak));
extern "C" void swg_perf_parts_begin(void*,double,unsigned,unsigned,unsigned,double) __attribute__((weak));
extern "C" int swg_perf_parts_present(double) __attribute__((weak));
extern "C" void swg_perf_parts_end(int,double) __attribute__((weak));
extern "C" void swg_perf_made(void const*,unsigned) __attribute__((weak));
namespace PerfBlock {
enum:uint32_t{PartsMagic=0x50505753u,PartsVersion=1u,PartsBytes=123736u};
enum:uint32_t{Magic=0x46505753u,Version=1u,Cap=1024u};
enum:uint32_t{Loading=1u,Moving=2u,Town=4u,Direct=8u,Valid=16u,Area=32u};
struct alignas(16) Block{
 uint32_t magic,version,cap,count,flags;float clockRatio;char planet[24];
 float frameMs[Cap],gameMs[Cap],presentMs[Cap];
 float speedMps;
 alignas(8) uint32_t parts[PartsBytes/4];   // SwgPerf::Area: magic, version, slots, counters, hitchCap, request, ...
};
static_assert(offsetof(Block,planet)==24&&offsetof(Block,frameMs)==48&&offsetof(Block,speedMps)==48+Cap*12&&offsetof(Block,parts)==56+Cap*12,"perf block layout");
static Block block={Magic,Version,Cap,0,0,0.f,{},{},{},{},-1.f,{PartsMagic,PartsVersion,32u,16u,64u}};
static uint32_t draws=0,links=0,uploads=0;static double uploadBytes=0;static int part=-1;
static double lastStart=0,lastEnd=0,start=0,windowReal=0,windowGame=0;
inline void begin(){
 start=SWG_PERF_NOW();
 if(&swg_perf_parts_begin){
  swg_perf_parts_begin(block.parts,start,draws,links,uploads,uploadBytes);part=swg_perf_parts_present(start);
  draws=links=uploads=0;uploadBytes=0;
 }
}
// Vertices and indices the game has finished: compared with the last frame, only while a test driver asks (bit 5).
inline void made(void const*p,unsigned bytes){if(__builtin_expect(block.parts[5]&32u,0)&&&swg_perf_made)swg_perf_made(p,bytes);}
inline void upload(double bytes){++uploads;uploadBytes+=bytes;}
// Textures.inc is compiled with these in place of the plain calls (WebGL.cpp), so that file stays as it is.
inline void texCompressed(GLenum t,GLint m,GLint x,GLint y,GLsizei w,GLsizei h,GLenum f,GLsizei n,void const*p){upload(n);glCompressedTexSubImage2D(t,m,x,y,w,h,f,n,p);}
inline void texCompressed3(GLenum t,GLint m,GLint x,GLint y,GLint z,GLsizei w,GLsizei h,GLsizei d,GLenum f,GLsizei n,void const*p){upload(n);glCompressedTexSubImage3D(t,m,x,y,z,w,h,d,f,n,p);}
inline void tex(GLenum t,GLint m,GLint x,GLint y,GLsizei w,GLsizei h,GLenum f,GLenum c,void const*p){upload(4.0*w*h);glTexSubImage2D(t,m,x,y,w,h,f,c,p);}
inline void tex3(GLenum t,GLint m,GLint x,GLint y,GLint z,GLsizei w,GLsizei h,GLsizei d,GLenum f,GLenum c,void const*p){upload(4.0*w*h*d);glTexSubImage3D(t,m,x,y,z,w,h,d,f,c,p);}
inline void end(){
 double now=SWG_PERF_NOW();
 if(&swg_perf_parts_end)swg_perf_parts_end(part,now);
 if(lastStart>0){
  uint32_t n=block.count,i=n&(Cap-1);
  block.frameMs[i]=float(start-lastStart);
  block.gameMs[i]=float(start-lastEnd);
  block.presentMs[i]=float(now-start);
  __atomic_store_n(&block.count,n+1,__ATOMIC_RELEASE);
  if(&swgPerfClockFrameTime){
   double game=swgPerfClockFrameTime();
#ifdef SWG_PERF_TEST_FAKECLOCK
   game*=2.0;   // red test only: the page must see clockRatio near 2
#endif
   windowGame+=game;windowReal+=(start-lastStart)/1000.0;
   if(windowReal>=1.0){block.clockRatio=float(windowGame/windowReal);windowGame=windowReal=0;}
  }else block.clockRatio=-1.f;
 }
 lastStart=start;lastEnd=now;
}
// Which picture path this frame used (present()).
inline void direct(bool on){if(on)__atomic_fetch_or(&block.flags,uint32_t(Direct),__ATOMIC_RELAXED);else __atomic_fetch_and(&block.flags,~uint32_t(Direct),__ATOMIC_RELAXED);}
// Game state (swg_perf_state): speed window and planet cache.
static double sT0=0,sDist=0,sX=0,sZ=0;static bool sHave=false;static char sPlanet[24]={};
const double MovingMps=0.3,WindowMs=1000.0,TeleportM=100.0;
inline void state(bool loading,bool hasPos,double x,double z,char const*planet){
 double now=SWG_PERF_NOW();
 uint32_t f=__atomic_load_n(&block.flags,__ATOMIC_RELAXED)&(Direct|Town|Area);
 if(loading||!hasPos){sHave=false;block.speedMps=-1.f;f|=Loading;}
 else if(!sHave){sHave=true;sX=x;sZ=z;sT0=now;sDist=0;}
 else{
  double dx=x-sX,dz=z-sZ,d=__builtin_sqrt(dx*dx+dz*dz);sX=x;sZ=z;
  if(d>TeleportM){sT0=now;sDist=0;block.speedMps=-1.f;}   // warp or snap: restart the window
  else{sDist+=d;if(now-sT0>=WindowMs){block.speedMps=float(sDist*1000.0/(now-sT0));sT0=now;sDist=0;}}
 }
 if(!(f&Loading)&&block.speedMps>MovingMps)f|=Moving;
 if(planet&&strncmp(planet,sPlanet,sizeof(sPlanet)-1)){
  char p[24]={};size_t k=0;
  for(;planet[k]&&k<23;k++){char c=planet[k];if(!((c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='_')){k=0;break;}p[k]=c;}
  if(planet[k])k=0;   // longer than 23 or bad character: leave the name out
  memcpy(sPlanet,planet,strnlen(planet,23));sPlanet[strnlen(planet,23)]=0;
  memset(block.planet,0,sizeof(block.planet));if(k)memcpy(block.planet,p,k);
 }
 __atomic_store_n(&block.flags,f|Valid,__ATOMIC_RELEASE);
}
}
extern "C" SWG_PERF_KEEP void *swg_perf_block(){return &PerfBlock::block;}
// Called once per game frame by the client (Game::runGameLoopOnce, weak reference there).
extern "C" void swg_perf_state(int loading,int hasPos,double x,double z,char const*planet){PerfBlock::state(loading,hasPos,x,z,planet);}
#endif
