// R5-MATS-10: starts the links of the shader pairs early. [ClientGraphics] shaderLinkAhead: 0 off, 1 (default) on where the
// browser reports a finished link without waiting (Chrome, Edge), 2 also elsewhere (Firefox: only in light frames).
//  - An effect the engine creates has its programs started at once; its first draw comes at least a little later.
//  - After each presented frame, from the login screen on, a short step works through the list of shipped pairs and gives
//    finished programs their first draw. Light frames (login, character list, loading) get more time than the world.
#include "sharedFoundation/ConfigFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedThread/RunThread.h"
#include <pthread.h>
#include <string.h>
#include <set>
#include <string>
namespace Web { namespace Ahead {
struct Item{char const*v,*f;unsigned cubes;}; // cubes: only read for ps_1_x, which does not declare its samplers
static Item const items[]={
#include "AheadPairs.inc"
};
enum{Count=sizeof(items)/sizeof(items[0])};
enum State{Unknown,Off,Running};
static State state=Unknown;static bool asks=false;
static int next=0;static double pauseUntil=0;
static pthread_t owner;static bool owned=false;
static bool ready(){
 if(state!=Unknown)return state==Running;
 if(!g.handle||g.lost)return false;
 int const wish=ConfigFile::getKeyInt("ClientGraphics","shaderLinkAhead",1);
 asks=wish>0&&emscripten_webgl_enable_extension(g.handle,"KHR_parallel_shader_compile");
 state=wish>0&&(asks||wish>1)?Running:Off;
 if(state==Off)return false;
#ifdef SWG_INPUT_BUFFER
 // Reading absent inputs from a buffer avoids a second compile that was measured on NVIDIA's OpenGL. Other drivers keep the
 // ordinary constants unless shaderInputBuffer=1 asks for it; 0 turns it off everywhere.
 int const ask=ConfigFile::getKeyInt("ClientGraphics","shaderInputBuffer",-1);
 bool buffer=ask==1;
 if(ask<0&&emscripten_webgl_enable_extension(g.handle,"WEBGL_debug_renderer_info")){
  auto const*n=reinterpret_cast<char const*>(glGetString(0x9246));buffer=n&&strstr(n,"NVIDIA")&&strstr(n,"OpenGL");
 }
 swg_ahead_inputs(buffer);
#endif
 swg_ahead_enable(1);
 owner=pthread_self();owned=true;
 return true;
}
// Request the same program used by a normal draw.
static void startLinks(ShaderImplementationPassVertexShader const&v,ShaderImplementationPassPixelShaderProgram const&f,unsigned cubes,bool testEnabled){
 auto const*vs=static_cast<VS const*>(v.m_graphicsData);auto const*ps=static_cast<PS const*>(f.m_graphicsData);
 if(!vs||!ps||!vs->decoded||!ps->decoded||!v.m_text||!ps->data)return;
 unsigned volumes=0;
 if(ps->data[0]==0xffff0200u){cubes=0;for(int i=0;i<16;i++){if(ps->dimension[i]==3)cubes|=1u<<i;if(ps->dimension[i]==4)volumes|=1u<<i;}}
 bool cloud=false;
 swg_ahead_begin();
 {Untested const untested(testEnabled);linkPair(v,f,*vs,*ps,cubes,volumes,cloud);}
 swg_ahead_end();
}
void created(Pass const*p){
 if(!p||!p->m_vertexShader||!p->m_pixelShader||!p->m_pixelShader->m_program||!ready()||!owned||!pthread_equal(owner,pthread_self()))return;
 if(!asks&&g.lastDraws>=400)return;
 unsigned cubes=0;
 if(p->m_pixelShader->m_textureSamplers)for(auto const*s:*p->m_pixelShader->m_textureSamplers)
  if(s&&unsigned(s->m_textureIndex)<16&&s->m_textureTag==TAG(E,N,V,M))cubes|=1u<<s->m_textureIndex;
 startLinks(*p->m_vertexShader,*p->m_pixelShader->m_program,cubes,p->m_alphaTestEnable);
}
static void startItem(Item const&q){
 if(!TreeFile::exists(q.v)||!TreeFile::exists(q.f))return;
 auto const*v=ShaderImplementationPassVertexShader::fetch(q.v);
 auto const*f=ShaderImplementationPassPixelShaderProgram::fetch(q.f);
 if(v&&f)startLinks(*v,*f,q.cubes,false); // the list does not know the pass: most passes do not test. The others are started by created()
 if(v)v->release();
 if(f)f->release();
}
void step(){
 if(!g.handle||g.lost||!ready()||(next>=Count&&!swg_ahead_waiting()))return;
 double const t=emscripten_get_now();
 if(t<pauseUntil)return;
 bool const light=g.lastDraws<400;
 if(!asks&&!light)return;
 // Finished ones first. In flight at most 24 (world 4): the browser's graphics process also translates each text, and
 // every question to it waits behind what was handed over before.
 double const budget=light?6.:1.;int const room=!asks?1:light?24:4;
 bool more=true;
 do{
  more=false;
  if(swg_ahead_finish_one(asks))more=light;
  if(next<Count&&swg_ahead_waiting()<room){startItem(items[next++]);more=true;}
 }while(more&&emscripten_get_now()-t<budget);
 float const spent=float(emscripten_get_now()-t);
 // A question can wait for the whole frame before it. In the world such a step is followed by a pause of 30 times its length.
 if(!light&&spent>1.f)pauseUntil=t+31.*spent;
 swg_ahead_step(spent);
}
// The context is gone or going: every program has to be linked again.
void restart(){if(state==Running)state=Unknown;owned=false;next=0;pauseUntil=0;}
}
// A worker translates the vertex programs while the client
// starts, most used first; it ends with the list. The game's thread finds them done, or waits for the one in work.
static void translateList(){
 std::set<std::string> seen;
 for(int i=0;i<Ahead::Count;++i){
  char const*const name=Ahead::items[i].v;
  if(!seen.insert(name).second||!TreeFile::exists(name))continue;
  AbstractFile*const a=TreeFile::open(name,AbstractFile::PriorityData,true);if(!a)continue;
  int const n=a->length();unsigned char*const p=a->readEntireFileAndClose();delete a;
  if(p){SwgGLSL out;swg_convert_vs(out,p,size_t(n));delete[]p;}
 }
}
static void translateAhead(){runNamedThread("VertexText",translateList)->setPriority(Thread::kLow);}
}
