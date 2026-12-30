// Exercise the renderer's page callback and C++ code without a browser or GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { source, needsCompiler, run } from './native-cpp-unit.mjs';

const drawSource = name => source('graphics/webgl/draw/' + name);

function bridge() {
  const block = drawSource('PresentBridge.inc').split('int generation=MAIN_THREAD_EM_ASM_INT({')[1]
    .split('}, reinterpret_cast<uintptr_t>')[0];
  const stage = { width: 1600, height: 720 };
  const changes = [], observed = new Set(), css = {};
  let notify, message;
  const input = {
    parentNode: stage, isConnected: true, width: 1280, height: 720,
    get offsetWidth() { changes.push('r'); return Math.min(stage.width, stage.height * this.width / this.height); },
    get offsetHeight() { changes.push('r'); return Math.min(stage.height, stage.width * this.height / this.width); },
    get offsetLeft() { return (stage.width - this.offsetWidth) / 2; },
    get offsetTop() { return (stage.height - this.offsetHeight) / 2; },
    getContext: () => ({ putImageData() {} }),
  };
  const draw = {
    parentNode: stage, isConnected: true, hidden: true,
    style: { setProperty(k, v, priority) { assert.equal(priority, 'important'); css[k] = v; changes.push('w'); } },
  };
  const worker = {
    addEventListener(type, fn) { message = fn; },
    removeEventListener(type, fn) { assert.equal(fn, message); message = null; },
  };
  const Module = { canvas: draw };
  const result = vm.runInNewContext('(function($0,$1,$2){' + block + '})(1,1,1)', {
    Module, document: { querySelector: () => input }, PThread: { pthreads: { 1: worker } },
    crossOriginIsolated: true, getComputedStyle: () => css,
    ResizeObserver: class {
      constructor(fn) { notify = fn; }
      observe(element) { observed.add(element); }
      disconnect() { observed.clear(); }
    },
    setInterval: () => 1, clearInterval() {},
  });
  assert.equal(result & 1, 1);
  return {
    screen: Module.swgScreen, draw, observed, changes,
    send(data) { message({ data: { swgDirect: result >> 1, ...data } }); },
    rect() { return [css.left, css.top, css.width, css.height].map(parseFloat); },
    resize(width, height) {
      const w = input.offsetWidth, h = input.offsetHeight;
      const moved = stage.width !== width || stage.height !== height;
      Object.assign(stage, { width, height });
      const resized = w !== input.offsetWidth || h !== input.offsetHeight;
      changes.length = 0;
      if ((moved && observed.has(stage)) || (resized && observed.has(input))) notify();
    },
    notify,
  };
}

test('direct presentation follows a moving letterbox even at a constant drawing size', () => {
  const b = bridge();
  assert.deepEqual(b.rect(), [160, 0, 1280, 720]);
  b.resize(1800, 720);
  assert.deepEqual(b.rect(), [260, 0, 1280, 720]);
  b.resize(1280, 810);
  assert.deepEqual(b.rect(), [0, 45, 1280, 720]);
  b.resize(1280, 900);
  assert.deepEqual(b.rect(), [0, 90, 1280, 720]);
  b.resize(1024, 800);
  assert.deepEqual(b.rect(), [0, 112, 1024, 576]);
  assert.doesNotMatch(b.changes.join(''), /wr/, 'read all dimensions before writing styles');
  b.send({ width: 1024, height: 768 });
  assert.deepEqual(b.rect(), [0, 16, 1024, 768]);
  b.changes.length = 0;
  b.notify();
  assert.ok(!b.changes.includes('w'), 'unchanged geometry must not rewrite styles');
  b.screen.detach();
  assert.equal(b.observed.size, 0);
  assert.equal(b.draw.hidden, true);
});

test('switching from direct presentation to copy disconnects layout tracking', () => {
  const b = bridge();
  b.send({ stop: 'no refresh' });
  assert.equal(b.screen.mode, 'copy');
  assert.equal(b.observed.size, 0);
  b.resize(1920, 1080);
  b.notify(); // A callback queued before fallback must not reveal the old canvas.
  assert.equal(b.draw.hidden, true);
  assert.ok(!b.changes.includes('w'));
  b.screen.detach();
});

test('the frame gate retires each completed fence once and still waits for pending work', needsCompiler, () => {
  const lines = run(`
#include <cstdio>
#include <cstdlib>
#include <initializer_list>
${drawSource('FrameGate.h')}
#define CHECK(expr) do { if(!(expr)){std::puts(#expr);std::exit(0);} } while(0)
struct Ops {
 using Mark = unsigned;
 static inline unsigned next, completed, polls, drops, ticks, signal;
 static inline bool refuse, live[160];
 static Mark mark(){ live[++next]=true; return next; }
 static void drop(Mark id){ if(id){CHECK(live[id]); live[id]=false; ++drops;} }
 static bool done(Mark id){ CHECK(live[id]); ++polls; return id<=completed; }
 static double now(){ return ticks*500.; }
 static bool nap(){ if(refuse)return false; if(++ticks==2)completed=signal; return true; }
};
int main(){
 Web::FrameGate<Ops> gate;
 for(int allowed: {1,0}){
  gate.allowed=allowed;
  Ops::polls=0;
  for(int i=0;i<64;i++){
   gate.submitted();
   Ops::completed=Ops::next;
   CHECK(gate.settle());
  }
  CHECK(Ops::polls==64);
  CHECK(Ops::drops==Ops::next && !gate.waited && !Ops::ticks);
 }
 gate.allowed=1;
 gate.submitted();
 CHECK(!gate.settle() && gate.waited==0); // One pending frame is allowed.
 Ops::signal=Ops::next;
 gate.submitted();
 CHECK(!gate.settle() && gate.waited==1 && Ops::ticks==2 && !gate.givenUp);
 CHECK(!Ops::live[Ops::signal] && Ops::live[Ops::next]);
 Ops::completed=Ops::next;
 CHECK(gate.settle());
 gate.allowed=0;
 gate.submitted();
 Ops::signal=Ops::next;
 Ops::ticks=Ops::polls=0;
 CHECK(gate.settle() && Ops::polls==3 && Ops::ticks==2);
 CHECK(Ops::drops==Ops::next);
 gate.submitted();
 CHECK(!gate.settle() && gate.givenUp==1 && Ops::live[Ops::next]);
 gate.clear();
 gate.clear();
 CHECK(Ops::drops==Ops::next);
 Ops::refuse=true;
 gate.submitted();
 CHECK(!gate.settle() && Ops::live[Ops::next]);
 gate.forget(); // Context loss invalidates fences without calling the driver.
 gate.clear();
 CHECK(Ops::drops==Ops::next-1 && gate.settle());
 std::puts("ok");
}
`);
  assert.deepEqual(lines, ['ok']);
});

test('gamma checks each new restore attachment until complete and blits every corrected frame', needsCompiler, () => {
  const gamma = drawSource('Gamma.inc');
  const constants = [...new Set(gamma.match(/\bGL_[A-Z0-9_]+\b/g))].filter(n => n !== 'GL_FALSE');
  const lines = run(`
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <cstring>
#define CHECK(expr) do { if(!(expr)){std::puts(#expr);std::exit(0);} } while(0)
using GLuint=unsigned; using GLenum=unsigned; using GLint=int; using GLboolean=unsigned char;
enum { GL_FALSE=0, ${constants.join(',')} };
unsigned generated=0, attached=0, bound=0, copied=0, readFbo=0, drawFbo=0;
int checks=0, blits=0, mask=5, copies=0, width=0, height=0;
bool scissor=true, complete=false;
bool fail(const char*,const char*){ return false; }
GLuint glCreateShader(GLenum){ return ++generated; }
GLuint glCreateProgram(){ return ++generated; }
GLint glGetUniformLocation(GLuint,const char*){ return 1; }
void glGetShaderiv(GLuint,GLenum,GLint *v){ *v=1; }
void glGetProgramiv(GLuint,GLenum,GLint *v){ *v=1; }
void glGenVertexArrays(int,GLuint *p){ *p=++generated; }
void glGenTextures(int,GLuint *p){ *p=++generated; }
void glGenFramebuffers(int,GLuint *p){ *p=++generated; }
#define UNUSED(f) void f(...) {}
UNUSED(glAttachShader) UNUSED(glLinkProgram) UNUSED(glCompileShader) UNUSED(glShaderSource)
UNUSED(glDeleteShader) UNUSED(glDeleteProgram) UNUSED(glDeleteTextures) UNUSED(glDeleteVertexArrays)
UNUSED(glDeleteFramebuffers) UNUSED(glViewport) UNUSED(glDepthMask) UNUSED(glDrawArrays)
UNUSED(glBindVertexArray) UNUSED(glUseProgram) UNUSED(glActiveTexture) UNUSED(glBindSampler)
UNUSED(glTexStorage2D) UNUSED(glTexSubImage2D) UNUSED(glUniform1i)
void glGetIntegerv(GLenum name,GLint *p){
 *p=name==GL_READ_FRAMEBUFFER_BINDING?readFbo:name==GL_DRAW_FRAMEBUFFER_BINDING?drawFbo:0;
}
void glGetBooleanv(GLenum name,GLboolean *p){
 if(name==GL_COLOR_WRITEMASK)for(int i=0;i<4;i++)p[i]=(mask>>i)&1;
 else *p=0;
}
void glColorMask(int r,int g,int b,int a){ mask=r+2*g+4*b+8*a; }
bool glIsEnabled(GLenum k){ return k==GL_SCISSOR_TEST && scissor; }
void toggle(GLenum k,bool on){ if(k==GL_SCISSOR_TEST)scissor=on; }
void glDisable(GLenum k){ toggle(k,false); }
void glBindTexture(GLenum,GLuint t){ bound=t; }
void glCopyTexSubImage2D(...){ copied=bound; ++copies; }
void glBindFramebuffer(GLenum k,GLuint f){ (k==GL_READ_FRAMEBUFFER?readFbo:drawFbo)=f; }
void glFramebufferTexture2D(GLenum,GLenum,GLenum,GLuint t,int){ CHECK(readFbo); attached=t; }
GLenum glCheckFramebufferStatus(GLenum target){
 CHECK(target==GL_READ_FRAMEBUFFER && readFbo && copied && copied==attached);
 ++checks;
 return complete?GL_FRAMEBUFFER_COMPLETE:0;
}
void glBlitFramebuffer(int,int,int w,int h,int,int,int outW,int outH,GLenum bits,GLenum filter){
 CHECK(complete && readFbo && !drawFbo && attached==copied && !scissor && mask==15);
 CHECK(w==width && h==height && outW==w && outH==h && bits==GL_COLOR_BUFFER_BIT && filter==GL_NEAREST);
 ++blits;
}
${gamma}
int main(){
 using namespace Web::Gamma;
 auto frame=[](int w,int h){
  width=w; height=h;
  CHECK(apply(w,h));
  readFbo=301; drawFbo=302;
  restore(); restore(); // A second restore without another apply must be a no-op.
  CHECK(readFbo==301 && drawFbo==302 && scissor && mask==5);
  readFbo=drawFbo=0;
 };
 set(1,1,1);
 frame(1280,720);
 CHECK(!checks && !blits && !copies);
 set(1,1,2);
 frame(1280,720);
 CHECK(checks==1 && !blits);
 complete=true;
 for(int i=0;i<60;i++)frame(1280,720);
 CHECK(checks==2 && blits==60 && copies==61);
 set(1,1,1);
 frame(1280,720);
 CHECK(checks==2 && blits==60 && copies==61);
 set(1,1,2);
 complete=false;
 frame(1920,1080);
 CHECK(checks==3 && blits==60);
 complete=true;
 frame(1920,1080);
 frame(1920,1080);
 CHECK(checks==4 && blits==62);
 release(true);
 frame(1920,1080);
 CHECK(checks==5 && blits==63);
 release(false);
 frame(1920,1080);
 CHECK(checks==6 && blits==64);
 std::puts("ok");
}
`);
  assert.deepEqual(lines, ['ok']);
});
