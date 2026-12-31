// Exercise production GPU code on a small synthetic scene. No game files,
// server connection or extensions needed. Also builds as a WebGL 2 fixture.
#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#include <emscripten/html5.h>
#else
#include <EGL/egl.h>
#define EMSCRIPTEN_KEEPALIVE
#endif
#include <GLES3/gl3.h>
#include <cstring>
#include "../draw/SharedGlCommands.h"
#include "WebLightingTest.h"

static bool isTexture(GLuint id){
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 bool live=false;
 SwgSharedCommands::sync([&]{live=glIsTexture(id);});
 return live;
#else
 return glIsTexture(id);
#endif
}

// Read actual GL state here, outside the renderer's cache.
static GLint get(GLenum key){GLint n;glGetIntegerv(key,&n);return n;}
static void checkState(GLuint vao,GLuint buf,GLuint scene,GLuint texture,GLuint sampler){
 assert(get(GL_CURRENT_PROGRAM)==0);
 assert(GLuint(get(GL_DRAW_FRAMEBUFFER_BINDING))==scene&&GLuint(get(GL_READ_FRAMEBUFFER_BINDING))==scene);
 assert(GLuint(get(GL_VERTEX_ARRAY_BINDING))==vao&&GLuint(get(GL_ARRAY_BUFFER_BINDING))==buf);
 assert(get(GL_ACTIVE_TEXTURE)==GL_TEXTURE1);
 assert(GLuint(get(GL_TEXTURE_BINDING_2D))==texture&&GLuint(get(GL_SAMPLER_BINDING))==sampler);
 assert(!glIsEnabled(GL_BLEND)&&glIsEnabled(GL_DEPTH_TEST)&&glIsEnabled(GL_STENCIL_TEST));
 assert(glIsEnabled(GL_CULL_FACE)&&glIsEnabled(GL_SCISSOR_TEST)&&glIsEnabled(GL_POLYGON_OFFSET_FILL));
 assert(get(GL_BLEND_EQUATION_RGB)==GL_FUNC_SUBTRACT&&get(GL_BLEND_DST_ALPHA)==GL_ZERO);
 assert(get(GL_BLEND_SRC_RGB)==GL_DST_ALPHA&&get(GL_BLEND_DST_RGB)==GL_ONE_MINUS_DST_ALPHA);
 assert(get(GL_DEPTH_FUNC)==GL_GREATER);
 GLfloat depthRange[2],clear=0;
 glGetFloatv(GL_DEPTH_RANGE,depthRange);glGetFloatv(GL_DEPTH_CLEAR_VALUE,&clear);
 assert(std::fabs(clear-.8f)<.0001f&&std::fabs(depthRange[0]-.2f)<.0001f&&std::fabs(depthRange[1]-.8f)<.0001f);
 GLint vp[4];glGetIntegerv(GL_VIEWPORT,vp);
 assert(vp[0]==3&&vp[1]==4&&vp[2]==52&&vp[3]==46);
 GLboolean mask[4],depthMask;
 glGetBooleanv(GL_COLOR_WRITEMASK,mask);glGetBooleanv(GL_DEPTH_WRITEMASK,&depthMask);
 assert(!mask[0]&&mask[1]&&!mask[2]&&mask[3]&&!depthMask);
 assert(glGetError()==GL_NO_ERROR);
}
extern "C" void swg_program_use(GLuint id){glUseProgram(id);}
extern "C" void swg_program_deleted(GLuint){}
extern "C" bool swg_program_current(GLuint*){return false;}
extern "C" void swg_program_unknown(){}
#include "../draw/GlState.h"
namespace Web {
static GLuint scene=0;
static GLuint attached(){return scene;}
static void toggle(GLenum k,bool on){if(on)glEnable(k);else glDisable(k);}
}
#include "../draw/WebLighting.inc"
#include "../draw/WebShadowAtlas.inc"
#include "../draw/WebLightingPass.inc"

static void exercise(){
 using namespace Web;
 using namespace WebLighting;
 GLuint color=0,depth=0,vao=0,sampler=0,tex=0,resolve=0;
 glGenRenderbuffers(1,&depth);glGenRenderbuffers(1,&color);
 glGenFramebuffers(1,&scene);
 glBindFramebuffer(GL_FRAMEBUFFER,scene);
 glBindRenderbuffer(GL_RENDERBUFFER,color);
 glRenderbufferStorage(GL_RENDERBUFFER,GL_RGBA8,64,64);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,color);
 glBindRenderbuffer(GL_RENDERBUFFER,depth);
 glRenderbufferStorage(GL_RENDERBUFFER,GL_DEPTH24_STENCIL8,64,64);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_DEPTH_STENCIL_ATTACHMENT,GL_RENDERBUFFER,depth);
 assert(glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE);
 glGenTextures(1,&tex);glGenSamplers(1,&sampler);
 glGenVertexArrays(1,&vao);glBindVertexArray(vao);
 Buffer v,i;
 StaticVertexBuffer vb{&v};StaticIndexBuffer ib{&i};
 float const points[][4]={{0,-.8f,-.8f,.25f},{0,.8f,-.8f,.25f},{0,0,.8f,.25f}};
 Index indices[]={0,1,2};
 i.bytes=reinterpret_cast<unsigned char*>(indices);
 glGenBuffers(1,&v.id);glBindBuffer(GL_ARRAY_BUFFER,v.id);
 glBufferData(GL_ARRAY_BUFFER,sizeof points,points,GL_STATIC_DRAW);
 glGenBuffers(1,&i.id);glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,i.id);
 glBufferData(GL_ELEMENT_ARRAY_BUFFER,sizeof indices,indices,GL_STATIC_DRAW);
 Caster caster{&vb,&ib,{{1,0,0,0},{0,1,0,0},{0,0,1,0}},15};
 Frame frame{};
 frame.atlasSize=128;
 frame.projection[0]=frame.projection[1]=1.f;
 frame.projection[2]=1.001f;frame.projection[3]=-.1f;
 for(int c=0;c<4;++c){
  frame.splits[c]=5.f*(c+1);
  for(int j=0;j<4;++j)frame.cascade[c][j][j]=j==2?.2f:1.f;
 }
 for(int j=0;j<3;++j)frame.camera[j][j]=1.f;
 frame.sun[1]=frame.sun[3]=1.f;
 frame.ao[0][0]=1.2f;frame.ao[0][1]=1.15f;frame.ao[0][2]=1.45f;frame.ao[0][3]=.025f;
 frame.ao[1][0]=5.f;frame.ao[1][1]=10.f;
 for(auto &pair:frame.samples){pair[0]=-.4f;pair[2]=.4f;}
 frame.fog[0][2]=1.f;frame.fog[0][3]=.4f;
 frame.fog[1][0]=.04f;frame.fog[1][3]=.7f;
 frame.fog[2][2]=1.f;
 auto render=[&](unsigned options,bool occluder=false,bool sky=false){
  glColorMask(true,true,true,true);glDepthMask(true);glDisable(GL_SCISSOR_TEST);
  glClearColor(200.f/255.f,120.f/255.f,60.f/255.f,176.f/255.f);
  glClearDepthf(sky?1.f:1.001f-.1f/2.f);glClear(GL_COLOR_BUFFER_BIT|GL_DEPTH_BUFFER_BIT);
  glEnable(GL_SCISSOR_TEST);
  if(occluder){
   glScissor(0,0,30,64);glClearDepthf(1.001f-.1f/1.7f);glClear(GL_DEPTH_BUFFER_BIT);
  }
  glScissor(0,0,1,1);glViewport(3,4,52,46);
  glDisable(GL_BLEND);glBlendEquationSeparate(GL_FUNC_SUBTRACT,GL_FUNC_ADD);
  glBlendFuncSeparate(GL_DST_ALPHA,GL_ONE_MINUS_DST_ALPHA,GL_ONE,GL_ZERO);
  glEnable(GL_STENCIL_TEST);glEnable(GL_DEPTH_TEST);glEnable(GL_CULL_FACE);glEnable(GL_POLYGON_OFFSET_FILL);
  glColorMask(false,true,false,true);glDepthMask(false);glDepthFunc(GL_GREATER);glDepthRangef(.2f,.8f);glClearDepthf(.8f);
  glActiveTexture(GL_TEXTURE1);glBindTexture(GL_TEXTURE_2D,tex);glBindSampler(1,sampler);
  frame.features=All;
  swg_web_lighting(options);
  if(swgWebLightingBegin(&frame,&caster,1)){
   checkState(vao,v.id,scene,tex,sampler);
   assert(Lighting::activeFrame()->features==options);
   float box[12]={1,2,3,1,5,6,7,1,3,4,5,1};
   swgWebLightingProbe(box);box[0]=9;
   if(options&Probes)assert(Lighting::probe()&&Lighting::probe()[0]==1);
   else assert(!Lighting::probe());
   SetRiverDrawV1(true);assert(Lighting::waterDraw());
   swgWebLightingEnd();
   checkState(vao,v.id,scene,tex,sampler);
  }
  assert(!Lighting::activeFrame()&&!Lighting::waterDraw()&&!Lighting::probe());
  unsigned char pixel[4]={};
  if(resolve){
   glDisable(GL_SCISSOR_TEST);
   glBindFramebuffer(GL_DRAW_FRAMEBUFFER,resolve);
   glBlitFramebuffer(0,0,64,64,0,0,64,64,GL_COLOR_BUFFER_BIT,GL_NEAREST);
   glBindFramebuffer(GL_READ_FRAMEBUFFER,resolve);
  }
  glReadPixels(32,31,1,1,GL_RGBA,GL_UNSIGNED_BYTE,pixel);
  if(resolve)glBindFramebuffer(GL_FRAMEBUFFER,scene);
  assert(glGetError()==GL_NO_ERROR&&pixel[3]==176);
  std::printf("mask=%u step=%d sky=%d rgba=%u,%u,%u,%u\n",options,occluder,sky,pixel[0],pixel[1],pixel[2],pixel[3]);
  return int(pixel[0]);
 };
 assert(!swgWebLightingOptions());
 assert(render(0)==200&&render(32)==200&&!draws);
 assert(render(Probes|Water)==200&&!draws&&!Lighting::pass.depth&&!ShadowAtlas::s.depth);
 assert(!swg_web_lighting_seen());
 int const shade=render(SunShadows);
 assert(swg_web_lighting_seen()==SunShadows);
 assert(shade>=110&&shade<=114&&draws==5);
 assert(render(Occlusion)==200);
 assert(render(Occlusion,true)<185);
 assert(render(Atmosphere)<175);
 assert(render(All,true)<shade);
 assert(render(All,true,true)==200);
 assert(swg_web_lighting_seen()==(SunShadows|Occlusion|Atmosphere));
 // All three production targets can be selected at one resolution.
 GLuint const single=scene;
 Tex post;
 g.target=&post;
 assert(render(All,true)<shade);
 g.target=nullptr;
 scene=0;
 glBindFramebuffer(GL_FRAMEBUFFER,scene);
 assert(render(Atmosphere)<175);
 GLuint msColor=0,msDepth=0;
 glGenFramebuffers(1,&scene);glBindFramebuffer(GL_FRAMEBUFFER,scene);
 glGenRenderbuffers(1,&msColor);glGenRenderbuffers(1,&msDepth);
 glBindRenderbuffer(GL_RENDERBUFFER,msColor);
 glRenderbufferStorageMultisample(GL_RENDERBUFFER,4,GL_RGBA8,64,64);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,msColor);
 glBindRenderbuffer(GL_RENDERBUFFER,msDepth);
 glRenderbufferStorageMultisample(GL_RENDERBUFFER,4,GL_DEPTH24_STENCIL8,64,64);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_DEPTH_STENCIL_ATTACHMENT,GL_RENDERBUFFER,msDepth);
 assert(glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE);
 resolve=single;
 assert(render(SunShadows)==shade);
 assert(render(Atmosphere)<175);
 resolve=0;
 GLuint const multi=scene;
 // An unsupported depth target must not reuse the last frame's depth.
 glGenFramebuffers(1,&scene);glBindFramebuffer(GL_FRAMEBUFFER,scene);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,color);
 assert(glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE);
 assert(render(Atmosphere)==200&&Lighting::pass.depthFailed);
 swg_web_lighting(All);
 assert(swgWebLightingOptions()==(Probes|Water));
 glDeleteFramebuffers(1,&scene);
 glDeleteFramebuffers(1,&multi);
 glDeleteRenderbuffers(1,&msColor);glDeleteRenderbuffers(1,&msDepth);
 scene=single;glBindFramebuffer(GL_FRAMEBUFFER,scene);
 assert(render(Atmosphere)<175&&!Lighting::pass.depthFailed);
 ShadowAtlas::s.failed=true;
 swg_web_lighting(All);
 assert(swgWebLightingOptions()==(All&~SunShadows));
 ShadowAtlas::s.failed=false;
 GLuint const old=Lighting::pass.depth;
 g.w=56;assert(render(Atmosphere)<175&&Lighting::pass.w==56);
 assert(Lighting::pass.depth==old||!isTexture(old)); // GLES can recycle deleted names.
 g.lost=true;assert(!swgWebLightingOptions());g.lost=false;
 g.scene=false;assert(!swgWebLightingOptions());g.scene=true;
 // A mismatched target at the end must skip the composite.
 Tex other;
 frame.features=Atmosphere;
 unsigned const before=draws;
 assert(swgWebLightingBegin(&frame,nullptr,0));
 g.target=&other;swgWebLightingEnd();g.target=nullptr;
 assert(draws==before);
 GLuint const lastDepth=Lighting::pass.depth;
 Lighting::release(false);
 assert(!isTexture(lastDepth)&&!Lighting::pass.vao&&!ShadowAtlas::s.depth);
 glDeleteFramebuffers(1,&scene);glDeleteTextures(1,&tex);glDeleteSamplers(1,&sampler);
 glDeleteVertexArrays(1,&vao);glDeleteBuffers(1,&v.id);glDeleteBuffers(1,&i.id);
 glDeleteRenderbuffers(1,&color);glDeleteRenderbuffers(1,&depth);
 assert(glGetError()==GL_NO_ERROR);
}

int main(){
#ifdef __EMSCRIPTEN__
 EmscriptenWebGLContextAttributes cfg;emscripten_webgl_init_context_attributes(&cfg);
 cfg.majorVersion=2;cfg.antialias=false;cfg.stencil=true;cfg.alpha=true;cfg.depth=true;
 auto context=emscripten_webgl_create_context("#canvas",&cfg);
 assert(context&&emscripten_webgl_make_context_current(context)==EMSCRIPTEN_RESULT_SUCCESS);
#else
 EGLDisplay display=eglGetDisplay(EGL_DEFAULT_DISPLAY);
 assert(eglInitialize(display,nullptr,nullptr));
 EGLint const options[]={EGL_RENDERABLE_TYPE,EGL_OPENGL_ES3_BIT,EGL_SURFACE_TYPE,EGL_PBUFFER_BIT,
                         EGL_RED_SIZE,8,EGL_GREEN_SIZE,8,EGL_BLUE_SIZE,8,EGL_ALPHA_SIZE,8,
                         EGL_DEPTH_SIZE,24,EGL_STENCIL_SIZE,8,EGL_NONE};
 EGLConfig config;EGLint count=0;
 assert(eglChooseConfig(display,options,&config,1,&count)&&count);
 EGLint const attrs[]={EGL_WIDTH,64,EGL_HEIGHT,64,EGL_NONE};
 EGLSurface surface=eglCreatePbufferSurface(display,config,attrs);
 EGLint const version[]={EGL_CONTEXT_CLIENT_VERSION,3,EGL_NONE};
 EGLContext context=eglCreateContext(display,config,EGL_NO_CONTEXT,version);
 assert(eglMakeCurrent(display,surface,surface,context));
#endif
 exercise();
#ifndef __EMSCRIPTEN__
 eglMakeCurrent(display,EGL_NO_SURFACE,EGL_NO_SURFACE,EGL_NO_CONTEXT);
 eglDestroySurface(display,surface);eglDestroyContext(display,context);eglTerminate(display);
#endif
 std::puts("Web lighting receiver and state tests passed");
}
