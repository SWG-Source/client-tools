// Execute the actual hidden-frame gate. Only the application-facing state,
// event delivery and texture service are supplied by the fixture.
#include "FrameGate.h"
namespace Web {
struct {
 bool handle=true, lost=false, scene=false, target=false, lock=false;
 int sinceCheck=0;
} g;
namespace Primary { struct { GLuint fbo=0; } m; }
static int events, services, errors;
static void contextEvents(){++events;}
static void glReportFrame(char const *,GLenum error){if(error)++errors;}
#include "probe-gate.inc"

static int roundIndex;
static void service() {
 ++services;
 // One immediate upload on an unshared buffer, then one queued-only change.
 // Neither should cost a checkpoint on an unrelated round.
 if(roundIndex==4) {
  GLfloat const value=0.5f;
  glBufferSubData(GL_ARRAY_BUFFER,0,sizeof(value),&value);
 }
 if(roundIndex==8)glClearColor(0.25f,0.5f,0.75f,1);
}

static bool sampleIdle(GLuint scratch,int allowed) {
 if(!swg_frame_hidden() || !swg_frame_can_wait())return false;
 const bool original=SwgScreen::direct;
 GLint savedBuffer=0;
 glGetIntegerv(GL_ARRAY_BUFFER_BINDING,&savedBuffer);
 glBindBuffer(GL_ARRAY_BUFFER,scratch);
 // An actual non-default read target makes a missing restore observable.
 glGenFramebuffers(1,&Primary::m.fbo);
 glBindFramebuffer(GL_READ_FRAMEBUFFER,Primary::m.fbo);
 if(!Primary::m.fbo || glGetError()!=GL_NO_ERROR)return false;
 // The selected worker in the pair waits for every marker. The selected
 // worker in the larger group uses the normal one-frame limit.
 gate.allowed=allowed;
 for(int phase=0;phase<4;++phase) {
  SwgScreen::direct=(phase%2)==0;
  sharedIdleGpu=phase>=2;
  events=services=errors=0;
  unsigned const abandoned=gate.givenUp;
  if(hiddenRest(true,service))return false;
  // The worker alone updates this word. Sampling it on the GL thread
  // avoids instrumenting every round with a proxy (itself GPU activity).
  alignas(4) int round=-1;
  SwgSharedCommands::sync([&]{
   EM_ASM({ Module['proofIdleStart']($0,Number($1),$2); },phase,&round,gate.allowed);
  });
  double const start=emscripten_get_now();
  for(roundIndex=0;roundIndex<12;++roundIndex) {
   __atomic_store_n(&round,roundIndex,__ATOMIC_RELEASE);
   if(!hiddenRest(false,service))return false;
  }
  double const elapsed=emscripten_get_now()-start;
  __atomic_store_n(&round,-1,__ATOMIC_RELEASE);
  // The unoptimized direct path may still own its final marker. Finish
  // it outside the measurement. The quiet path must have settled already.
  if(!sharedIdleGpu && gate.last)gate.settle(true);
  GLint framebuffer=0;
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING,&framebuffer);
  bool const restored=GLuint(framebuffer)==Primary::m.fbo;
  if(!restored || events!=12 || services!=12 || errors || gate.givenUp!=abandoned ||
     gate.last || gate.older || !swg_frame_hidden() ||
     glGetError()!=GL_NO_ERROR)return false;
  SwgSharedCommands::sync([&]{
   EM_ASM({ Module['proofIdleEnd']($0,$1,$2,$3,!!$4); },phase,events,services,elapsed,int(restored));
  });
 }
 glBindFramebuffer(GL_READ_FRAMEBUFFER,0);
 glDeleteFramebuffers(1,&Primary::m.fbo);
 Primary::m.fbo=0;
 glBindBuffer(GL_ARRAY_BUFFER,GLuint(savedBuffer));
 gate.allowed=1;
 sharedIdleGpu=idleConfirmed=false;
 SwgScreen::direct=original;
 return glGetError()==GL_NO_ERROR;
}
} // namespace Web
