// PERF-REC engine half (GFX-PRESENT): the counter block swg_perf_block that the page recorder
// (fork public/native/perf.mjs, ?perf=1) reads once a second. Layout v1 per the fork's
// NATIVE-MODULES.md plus backward compatible additions agreed with FORK-HOST:
//   off 20  f32 clockRatio: game clock / real time over the last ~1 s (0 = not yet, -1 = no Clock)
//   after the gameMs ring: a third ring presentMs (time inside present(), including any frame yield)
//   after presentMs: f32 speedMps, the player's ground speed (x/z distance over real time, ~1 s window;
//                    -1 = unknown). Position itself is never stored.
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
namespace PerfBlock {
enum:uint32_t{Magic=0x46505753u,Version=1u,Cap=1024u};
enum:uint32_t{Loading=1u,Moving=2u,Town=4u,Direct=8u,Valid=16u,Area=32u};
struct alignas(16) Block{
 uint32_t magic,version,cap,count,flags;float clockRatio;char planet[24];
 float frameMs[Cap],gameMs[Cap],presentMs[Cap];
 float speedMps;
};
static_assert(offsetof(Block,planet)==24&&offsetof(Block,frameMs)==48&&offsetof(Block,speedMps)==48+Cap*12,"perf block layout");
static Block block={Magic,Version,Cap,0,0,0.f,{},{},{},{},-1.f};
static double lastStart=0,lastEnd=0,start=0,windowReal=0,windowGame=0;
inline void begin(){start=SWG_PERF_NOW();}
inline void end(){
 double now=SWG_PERF_NOW();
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
