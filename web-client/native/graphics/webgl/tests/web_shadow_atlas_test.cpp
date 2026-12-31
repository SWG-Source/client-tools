// Small, headless GLES3 test for the real atlas shaders and draw loop.
// Run web_shadow_atlas_test.sh with Mesa, EGL and GLES3 development files.
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include "WebLightingTest.h"

namespace Web {
namespace Lighting {
static bool reject=false;
static GLuint link(char const*v,char const*f,char const*){
 if(reject)return 0;
 GLuint program=glCreateProgram();
 for(char const*source:{v,f}){
  GLuint shader=glCreateShader(source==v?GL_VERTEX_SHADER:GL_FRAGMENT_SHADER);
  glShaderSource(shader,1,&source,nullptr);
  glCompileShader(shader);
  GLint ok=0;
  glGetShaderiv(shader,GL_COMPILE_STATUS,&ok);
  if(!ok){
   char log[1024]={};
   glGetShaderInfoLog(shader,sizeof log,nullptr,log);
   std::fprintf(stderr,"%s\n",log);
  }
  assert(ok);
  glAttachShader(program,shader);
  glDeleteShader(shader);
 }
 glLinkProgram(program);
 GLint ok=0;
 glGetProgramiv(program,GL_LINK_STATUS,&ok);
 assert(ok);
 return program;
}
}
}
#include "../draw/WebShadowAtlas.inc"

// Read through a regular sampler, as the receiver does. No direct depth
// readback extension is needed.
static void sample(GLuint texture,float const (&expected)[4]){
 // A depth-only target can still render on some backends if these calls
 // never reach the GL thread. Check the framebuffer state explicitly.
 GLint read=0,draw=0;
 glGetIntegerv(GL_DRAW_BUFFER0,&draw);
 glGetIntegerv(GL_READ_BUFFER,&read);
 assert(draw==GL_NONE&&read==GL_NONE);
 static GLuint const program=Web::Lighting::link(R"(#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.0-1.0,0.0,1.0);
})",R"(#version 300 es
precision highp float;
uniform highp sampler2D atlas;
out vec4 color;
void main(){color=vec4(texture(atlas,gl_FragCoord.xy/64.0).r);}
)","receiver");
 glBindFramebuffer(GL_FRAMEBUFFER,0);
 glBindVertexArray(0);
 glUseProgram(program);
 glBindTexture(GL_TEXTURE_2D,texture);
 glDisable(GL_DEPTH_TEST);
 glColorMask(GL_TRUE,GL_TRUE,GL_TRUE,GL_TRUE);
 glViewport(0,0,64,64);
 glDrawArrays(GL_TRIANGLES,0,3);
 for(int c=0;c<4;++c){
  unsigned char p[4]={};
  int const x=(c&1)*32+12,y=(c>>1)*32;
  glReadPixels(x,y+24,1,1,GL_RGBA,GL_UNSIGNED_BYTE,p);
  assert(std::fabs(float(p[0])/255.f-expected[c])<.006f);
  glReadPixels(x,y+8,1,1,GL_RGBA,GL_UNSIGNED_BYTE,p);
  assert(p[0]==255);
 }
 glBindTexture(GL_TEXTURE_2D,0);
 Web::glCheck("sample");
}

int main(){
 EGLDisplay display=eglGetDisplay(EGL_DEFAULT_DISPLAY);
 assert(eglInitialize(display,nullptr,nullptr));
 EGLint const options[]={EGL_RENDERABLE_TYPE,EGL_OPENGL_ES3_BIT,EGL_SURFACE_TYPE,EGL_PBUFFER_BIT,
                         EGL_RED_SIZE,8,EGL_GREEN_SIZE,8,EGL_BLUE_SIZE,8,EGL_NONE};
 EGLConfig config;
 EGLint count=0;
 assert(eglChooseConfig(display,options,&config,1,&count)&&count);
 EGLint const surfaceAttrs[]={EGL_WIDTH,64,EGL_HEIGHT,64,EGL_NONE};
 EGLSurface surface=eglCreatePbufferSurface(display,config,surfaceAttrs);
 EGLint const contextAttrs[]={EGL_CONTEXT_CLIENT_VERSION,3,EGL_NONE};
 EGLContext context=eglCreateContext(display,config,EGL_NO_CONTEXT,contextAttrs);
 assert(eglMakeCurrent(display,surface,surface,context));
 std::printf("GLES renderer %s\n",glGetString(GL_RENDERER));

 Web::Buffer v,i;
 StaticVertexBuffer vb{&v};
 StaticIndexBuffer ib{&i};
 float const vertex[][4]={{99,-.25f,-.25f,0},{99,0,.25f,0},{99,.25f,-.25f,0}};
 Index index[]={0,1,2};
 i.bytes=reinterpret_cast<unsigned char*>(index);
 glGenBuffers(1,&v.id);
 glBindBuffer(GL_ARRAY_BUFFER,v.id);
 glBufferData(GL_ARRAY_BUFFER,sizeof vertex,vertex,GL_STATIC_DRAW);
 glGenBuffers(1,&i.id);
 glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,i.id);
 glBufferData(GL_ELEMENT_ARRAY_BUFFER,sizeof index,index,GL_STATIC_DRAW);
 WebLighting::Frame frame{};
 frame.atlasSize=2048;
 for(int c=0;c<4;++c){
  auto &m=frame.cascade[c];
  for(int r=0;r<4;++r)m[r][r]=1.f;
  m[3][0]=-.5f;m[3][1]=.375f;m[3][2]=.125f*c;
 }
 // Distinct row-vector and model translations produce NDC (-.25,+.5).
 // The nearer caster is submitted first in the overlapping tile.
 WebLighting::Caster casters[]={
  {&vb,&ib,{{1,0,0,.25f},{0,1,0,.125f},{0,0,1,.125f}},5},
  {&vb,&ib,{{1,0,0,.25f},{0,1,0,.125f},{0,0,1,.5f}},14},
  {nullptr,&ib,{},15}
 };
 using Web::ShadowAtlas::draw;
 using Web::ShadowAtlas::release;
 assert(!draw(frame,nullptr,0));
 frame.atlasSize=127;
 assert(!draw(frame,casters,3));
 frame.atlasSize=2048;
 std::fputs("Testing a forced shader link failure. One unavailable-atlas message is expected.\n",stderr);
 Web::Lighting::reject=true;
 assert(!draw(frame,casters,3));
 Web::Lighting::reject=false;
 assert(!draw(frame,casters,3)); // Do not retry a broken program on each frame.
 release(false);
 glEnable(GL_CULL_FACE);
 glEnable(GL_SCISSOR_TEST);
 glScissor(0,0,0,0);
 glDepthRangef(.2f,.3f);
 glDepthMask(GL_FALSE);
 glClearDepthf(0.f);
 GLuint atlas=draw(frame,casters,3);
 assert(atlas&&Web::draws==5&&i.rangeKnown);
 sample(atlas,{.125f,.625f,.375f,.875f});
 casters[0].mask=1;
 assert(draw(frame,casters,1)==atlas&&Web::draws==6);
 sample(atlas,{.125f,1.f,1.f,1.f});
 casters[0].mask=0;
 assert(!draw(frame,casters,1));
 casters[0].mask=1;
 Web::g.lost=true;
 assert(!draw(frame,casters,1));
 Web::g.lost=false;
 v.locked=true;
 assert(!draw(frame,casters,1));
 v.locked=false;
 v.d.offsetOoz=0;
 assert(!draw(frame,casters,1));
 v.d.offsetOoz=-1;
 i.highest=3;
 assert(!draw(frame,casters,1));
 i.highest=65535;
 assert(!draw(frame,casters,1)&&Web::draws==6);
 i.highest=2;
 frame.atlasSize=128;
 GLuint const resized=draw(frame,casters,1);
 assert(resized&&Web::draws==7);
 sample(resized,{.125f,1.f,1.f,1.f});
 release(false);
 assert(!glIsTexture(resized));
 // An actual loss makes all GL names unusable. Simulate the event with
 // a live test context so that any accidental delete is observable.
 GLuint const old=draw(frame,casters,1);
 assert(old);
 release(true);
 assert(glIsTexture(old));
 Web::glCheck("release");
 glDeleteBuffers(1,&v.id);
 glDeleteBuffers(1,&i.id);
 eglMakeCurrent(display,EGL_NO_SURFACE,EGL_NO_SURFACE,EGL_NO_CONTEXT);
 eglDestroySurface(display,surface);
 eglDestroyContext(display,context);
 eglTerminate(display);
 std::puts("Shadow atlas GLES test passed");
}
