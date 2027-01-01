#pragma once
// Bodies without their own volume shadow (engine: ShadowVolume, "bodiesFreeOfOwnShadow"). The top three stencil bits hold
// the number of the body drawn at a point (1..7, 0 = anything else), the lower five stay the shadow count. A body's own
// volume does not count where its own number stands. on: from the first numbered body to the darkening of the frame; then
// everything that writes depth writes its number, so a body behind something else leaves none behind.
namespace Web { namespace BodyMark {
static bool on=false,numbered=false;static unsigned body=0,volume=0;static float side[3]={}; // numbered: the pass set last writes a body's number
constexpr GLuint Numbers=0xE0,Count=0x1F;
constexpr int Shift=5;
static int written=-1; // the number the stencil state writes, -1 when it does something else: most draws need no call at all
inline void writeNumber(unsigned n){
 glEnable(GL_STENCIL_TEST);glStencilMask(Numbers);
 if(written==int(n))return;
 written=int(n);
 glStencilFuncSeparate(GL_FRONT_AND_BACK,GL_ALWAYS,GLint(n<<Shift),~0u);glStencilOpSeparate(GL_FRONT_AND_BACK,GL_KEEP,GL_KEEP,GL_REPLACE);
}
// After the pass's own state has been set.
inline bool writes(bool stencil,bool writesDepth){return on&&!stencil&&writesDepth;}
inline void pass(bool stencil,bool writesDepth){
 numbered=on&&!stencil&&writesDepth&&body;
 if(on&&!stencil&&writesDepth)writeNumber(body);
}
// What a pass with stencil compares and writes.
inline void own(GLenum&compare,GLuint&ref,GLuint&mask,GLuint&write){
 written=-1;
 if(!on)return;
 mask&=Count;write&=Count;
 if(volume&&compare==GL_ALWAYS){compare=GL_NOTEQUAL;ref=volume<<Shift;mask=Numbers;}
}
}}
namespace Web { namespace BodyShade { static void clear(); } }
// what 0: all off (after the darkening), 1: bodies are numbered from now on, 2: number of the body being drawn, 3: number of the volume being drawn
extern "C" void swg_body_mark(int what,int number){
 using namespace Web::BodyMark;
 if(what==0){on=false;body=volume=0;Web::BodyShade::clear();}
 else if(what==1){on=true;written=-1;Web::BodyShade::clear();}
 else if(what==2)body=unsigned(number)&7;
 else volume=unsigned(number)&7;
}
// Before a body is drawn: the direction to its light.
extern "C" void swg_body_side(float x,float y,float z){
 float const v[3]={x,y,z};memcpy(Web::BodyMark::side,v,sizeof v);
}
