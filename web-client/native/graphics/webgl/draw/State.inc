#include "sharedFoundation/ConfigFile.h"
#ifdef SWG_TRANSFER_PRESENT
#include "PresentBridge.inc"
#endif
#ifndef SWG_CANVAS
#define SWG_CANVAS "#canvas"
#endif
#include "PerfBlock.inc"
#include "FrameGate.h"
#include "sharedFoundation/ConfigFile.h"
namespace Web {
namespace Lighting { static void release(bool); }
void clear(bool,uint32,bool,real,bool,uint32);
void bindTarget(Tex*,CubeFace,int);
}
#include "Multisample.inc"
namespace Web {
#ifdef SWG_TRANSFER_PRESENT
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
static bool sharedIdleGpu=false,idleConfirmed=false,idleDirect=false,validProbe=false;
#endif
struct GateOps {
 typedef GLsync Mark;
 static Mark mark(){return glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE,0);}
 // Answered by the browser from what it noted in the event loop; no trip to the graphics process.
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 static bool done(Mark m){
  SwgSharedCommands::Maintenance probe;
  GLint v=0;glGetSynciv(m,GL_SYNC_STATUS,1,nullptr,&v);
  // Keep normal gate semantics on a missing answer, but never grant idle.
  if(v!=GL_SIGNALED&&v!=GL_UNSIGNALED)validProbe=false;
  return v!=GL_UNSIGNALED;
 }
 static void drop(Mark m){if(m){SwgSharedCommands::Maintenance probe;glDeleteSync(m);}}
 static bool nap(){
  if(swg_frame_nap())return true;
  validProbe=false;
  return false;
 }
#else
 static bool done(Mark m){GLint v=GL_SIGNALED;glGetSynciv(m,GL_SYNC_STATUS,1,nullptr,&v);return v!=GL_UNSIGNALED;}
 static void drop(Mark m){if(m)glDeleteSync(m);}
 static bool nap(){return swg_frame_nap()!=0;}
#endif
 static double now(){return emscripten_get_now();}
};
static FrameGate<GateOps> gate;
#include "HiddenPause.inc"
#endif
void callbacks(Gl_api::CallbackFunction *p){
 Gl_api::CallbackFunction list[64];memcpy(list,p,sizeof(list));
 for(auto f:list)if(f)f();
}
void registration(Gl_api::CallbackFunction *p,Gl_api::CallbackFunction f,bool add){
 if(!f){fail("device callback","null");return;}
 int empty=-1;
 for(int i=0;i<64;i++){
  if(p[i]==f){if(!add)p[i]=nullptr;return;}
  if(!p[i]&&empty<0)empty=i;
 }
 if(add&&empty>=0)p[empty]=f;
 else fail("device callback","full or unmatched");
}
static bool pendingLost=false,pendingRestored=false;
static void contextLost(){
#if defined(SWG_TRANSFER_PRESENT) && defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 resetHiddenCheckpoint();
#endif
 g.lost=true;g.scene=false;g.shader=nullptr;clearBuffers();g.target=nullptr;
 Lighting::release(true);Primary::release(true);Gamma::release(true);forgetResources();GlState::forget();Layouts::forget();dropPoses(true);callbacks(g.lostList);
#ifdef SWG_TRANSFER_PRESENT
 gate.forget();
#endif
}
static void contextRestored(){
 // Old object IDs do not survive WebGL context loss. Do not resume
 // submission until scene owners rebuild all resources on a new backend.
 g.reset=true;fail("context restored","requires scene reload");
 callbacks(g.restoreList);
}
// Event handlers only note the event: they may run while the game is suspended in the middle of present().
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
// The page handles context loss synchronously. The game drains the two
// notifications at its usual frame boundary, outside the GL proxy.
bool lostCallback(int,void const*,void*){__atomic_store_n(&pendingLost,true,__ATOMIC_RELEASE);return true;}
bool restoredCallback(int,void const*,void*){__atomic_store_n(&pendingRestored,true,__ATOMIC_RELEASE);return true;}
static void contextEvents(){
 if(__atomic_exchange_n(&pendingLost,false,__ATOMIC_ACQ_REL))contextLost();
 if(__atomic_exchange_n(&pendingRestored,false,__ATOMIC_ACQ_REL))contextRestored();
}
#else
bool lostCallback(int,void const*,void*){pendingLost=true;return true;}
bool restoredCallback(int,void const*,void*){pendingRestored=true;return true;}
static void contextEvents(){
 if(pendingLost){pendingLost=false;contextLost();}
 if(pendingRestored){pendingRestored=false;contextRestored();}
}
#endif
void identity(GlMatrix4x4&m){
 m={};for(int i=0;i<4;i++)m.matrix[i][i]=1;
}
void inverseCoordinates(float*out,float const*x,float const*y,bool point){
 for(int j=0;j<3;j++){
  out[j]=0;for(int i=0;i<3;i++)out[j]+=x[4*i+j]*(y[i]-(point?x[4*i+3]:0));
 }
}
void product(GlMatrix4x4 &out,GlMatrix4x4 const&a,GlMatrix4x4 const&b){
 for(int i=0;i<4;i++)for(int j=0;j<4;j++){
  float t=0;for(int k=0;k<4;k++)t+=a.matrix[i][k]*b.matrix[k][j];
  out.matrix[i][j]=t;
 }
}
void setTransform(GlMatrix4x4&m,Transform const&t,float x=1,float y=1,float z=1){
 identity(m);
 for(int i=0;i<3;i++)for(int j=0;j<4;j++)m.matrix[i][j]=t.getMatrix()[i][j]*(j==0?x:j==1?y:j==2?z:1);
}
// Object to screen. Places lie up to 8 km from the planet's centre; turning them and the camera separately and then
// taking the difference leaves an error of up to 3 pixels at 1 m in 2160 lines. exactCameraSums takes the difference
// first. Every pass of an object comes through here, so passes that must meet at equal depth still do.
bool exactCameraSums=true;
struct CameraSums {
 GlMatrix4x4 projection={},view={},all={},turned={};
 float eye[4]={};
 bool known=false,relative=false;
 void refresh(){
  if(known&&!memcmp(&projection,&g.projection,sizeof projection)&&!memcmp(&view,&g.view,sizeof view)&&!memcmp(eye,g.vs[8],sizeof eye))return;
  known=true;projection=g.projection;view=g.view;memcpy(eye,g.vs[8],sizeof eye);
  product(all,projection,view);
  // The camera position is given beside the view. Use it only when the view agrees with it.
  relative=eye[0]!=0||eye[1]!=0||eye[2]!=0;
  for(int i=0;i<3;i++){
   double t=view.matrix[i][3];for(int k=0;k<3;k++)t+=double(view.matrix[i][k])*eye[k];
   relative=relative&&fabs(t)<.01;
  }
  GlMatrix4x4 turn=view;for(int i=0;i<3;i++)turn.matrix[i][3]=0;
  product(turned,projection,turn);
 }
};
static CameraSums cameraSums;
void updateMatrices(){
 GlMatrix4x4 b;
 cameraSums.refresh();
 if(exactCameraSums&&cameraSums.relative){
  GlMatrix4x4 relative=g.model;
  for(int i=0;i<3;i++)relative.matrix[i][3]=float(double(g.model.matrix[i][3])-cameraSums.eye[i]);
  product(b,cameraSums.turned,relative);
 }else product(b,cameraSums.all,g.model);
 memcpy(g.vs,b.matrix,64);memcpy(g.vs+4,g.model.matrix,64);
}
void vec(float*v,float x,float y,float z,float w){v[0]=x;v[1]=y;v[2]=z;v[3]=w;}
void argb(float*v,uint32 k){vec(v,(k>>16&255)/255.f,(k>>8&255)/255.f,(k&255)/255.f,(k>>24)/255.f);}
void sceneViewport(int x,int y,int w,int h,real nearZ,real farZ){
 if(!inRange(x,w,g.w)||!inRange(y,h,g.h)||!(nearZ>=0&&nearZ<=farZ&&farZ<=1)){
  fail("viewport","bad range");return;
 }
 glViewport(x,g.target?y:g.h-y-h,w,h);glDepthRangef(nearZ,farZ);
 g.viewportW=w;g.viewportH=h;
 vec(g.vs[9],2.f/w,-2.f/h,-1.f-2.f*x/w,1.f+2.f*y/h);
}
namespace ParticleForm {static void begin();static void configure();}
void clip(bool enable,int x,int y,int w,int h){
 if(enable&&(w<0||h<0)){fail("scissor","negative size");return;}
 if(enable)glScissor(x,g.target?y:g.h-y-h,w,h);
 g.scissor=enable;toggle(GL_SCISSOR_TEST,enable);
}
void setCull(GlCullMode mode){
 glFrontFace(g.target?GL_CW:GL_CCW);
 toggle(GL_CULL_FACE,mode!=GCM_none);
 if(mode!=GCM_none)glCullFace(mode==GCM_clockwise?GL_BACK:GL_FRONT);
 g.cull=mode;
}
void clear(bool c,uint32 color,bool depth,real z,bool st,uint32 stencil){
 if(g.lost||!g.handle){fail("clear","no current context");return;}
 float v[4];argb(v,color);
 glClearColor(v[0],v[1],v[2],v[3]);glClearDepthf(z);glClearStencil(stencil);
 if(c)glColorMask(1,1,1,1);if(depth)glDepthMask(1);if(st)glStencilMask(~0u);
 // D3D Clear is viewport restricted, independent of prior write masks.
 GLint rect[4],before[4];glGetIntegerv(GL_VIEWPORT,rect);
 if(g.scissor)glGetIntegerv(GL_SCISSOR_BOX,before);
 glEnable(GL_SCISSOR_TEST);glScissor(rect[0],rect[1],rect[2],rect[3]);
 glClear((c?GL_COLOR_BUFFER_BIT:0)|(depth?GL_DEPTH_BUFFER_BIT:0)|(st?GL_STENCIL_BUFFER_BIT:0));
 if(g.scissor)glScissor(before[0],before[1],before[2],before[3]);else glDisable(GL_SCISSOR_TEST);
}
void resetViewport(int w,int h){
 g.w=w;g.h=h;clip(false,0,0,0,0);sceneViewport(0,0,w,h,0,1);setCull(g.cull);
}
void detachTarget(){
 g.target=nullptr;
 if(g.handle&&!g.lost){
  glBindFramebuffer(GL_FRAMEBUFFER,Primary::id());
  resetViewport(g.width,g.height);
 }
}
void bindTarget(Tex *t,CubeFace face,int level){
 if(t&&t->later){Demand::settle(*t);if(t->later)return;}
 if(!t){detachTarget();return;}
 if(t->missing){Room::retry(*t);if(t->missing)Room::notComposed(*t);}if(t->cut){Room::need(*t);if(t->cut)return;}
 if(!t->valid||t->active||t->compressed||t->type==GL_TEXTURE_3D||level<0||level>=t->levels||
   (t->type==GL_TEXTURE_CUBE_MAP&&unsigned(face)>=6)){fail("bind target","invalid target");return;}
 int w=mipDim(t->w,level),h=mipDim(t->h,level);
 if(!t->fbo)glGenFramebuffers(1,&t->fbo);
 glBindFramebuffer(GL_FRAMEBUFFER,t->fbo);
 // The texture's own framebuffer keeps what is attached. Attach again only for another face, level or size.
 int const key=int(face)*64+level;
 if(g.strictGL||t->fboKey!=key||t->dw!=w||t->dh!=h){
  t->fboKey=-1;
  glFramebufferTexture2D(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,t->face(face),t->id,level);
  if(!t->depthBuffer)glGenRenderbuffers(1,&t->depthBuffer);
  glBindRenderbuffer(GL_RENDERBUFFER,t->depthBuffer);
  if(t->dw!=w||t->dh!=h){
   glRenderbufferStorage(GL_RENDERBUFFER,GL_DEPTH24_STENCIL8,w,h);t->dw=w;t->dh=h;
  }
  glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_DEPTH_STENCIL_ATTACHMENT,GL_RENDERBUFFER,t->depthBuffer);
  // RGBA8 with depth and stencil of the same size is always complete (GLES 3.0, 4.4.4): nothing to ask.
  if((g.strictGL||t->internal!=GL_RGBA8)&&glCheckFramebufferStatus(GL_FRAMEBUFFER)!=GL_FRAMEBUFFER_COMPLETE||!glCheck("bind target")){
   detachTarget();fail("bind target","incomplete framebuffer");return;
  }
  t->fboKey=key;
 }
 if((Demand::now&255)>0&&t->filed<0)Room::composing(*t,level);
 g.target=t;g.targetFace=int(face);g.targetMip=level;
 resetViewport(w,h);
}
bool copyFromTarget(){
 // WebGL2 directly renders to ordinary color textures as well. The
 // non-render-target copy in Direct3d9_RenderTarget.cpp is already complete.
 if(!g.target||!g.target->valid)return fail("copy target","no current texture");
 return glCheck("copy target");
}
void resize(int w,int h){
#if defined(SWG_TRANSFER_PRESENT) && defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 resetHiddenCheckpoint();
#endif
 if(g.target||g.lock||w<=0||h<=0||w>16384||h>16384){fail("resize","busy or invalid size");return;}
 int actualW=0,actualH=0;
 emscripten_webgl_get_drawing_buffer_size(g.handle,&actualW,&actualH);
 if(w!=actualW||h!=actualH){
  if(emscripten_set_canvas_element_size(SWG_CANVAS,w,h)!=EMSCRIPTEN_RESULT_SUCCESS){fail("resize","canvas rejected");return;}
  emscripten_webgl_get_drawing_buffer_size(g.handle,&actualW,&actualH);
 }
 if(actualW!=w||actualH!=h){fail("resize","size mismatch");return;}
 g.width=w;g.height=h;Primary::sync();resetViewport(w,h);
}
// Direct3d9.cpp updateWindowSettings (windowed branch; this renderer is always windowed) and its remove(): the
// engine-owned window gets the windowed style, a client area of the render size centred on the monitor, and is
// shown with SetWindowPos(SWP_SHOWWINDOW), which activates it and gives it the keyboard focus as on Windows;
// remove() hides it again. Without this the window is never visible, so never active, and no WM_CHAR reaches it.
static HWND s_window=0;static bool s_engineOwnsWindow=false;
static void updateWindowSettings(Gl_install const*p){
 s_window=p->window;s_engineOwnsWindow=p->engineOwnsWindow;
 if(!s_engineOwnsWindow||!s_window)return;
 DWORD const windowed=WS_CAPTION|WS_SYSMENU|WS_MINIMIZEBOX|WS_BORDER|WS_CLIPCHILDREN|WS_CLIPSIBLINGS;
 DWORD const borderless=WS_POPUP|WS_CLIPCHILDREN|WS_CLIPSIBLINGS;
 DWORD const style=p->borderlessWindow?borderless:windowed;
 RECT rect={0,0,p->width,p->height};
 SetWindowLong(s_window,GWL_STYLE,static_cast<LONG>(style));
 AdjustWindowRect(&rect,style,FALSE);
 MONITORINFO mi;memset(&mi,0,sizeof(mi));mi.cbSize=sizeof(mi);
 GetMonitorInfo(MonitorFromWindow(s_window,MONITOR_DEFAULTTOPRIMARY),&mi);
 int x=p->windowX,y=p->windowY;
 if(p->borderlessWindow){x=mi.rcMonitor.left;y=mi.rcMonitor.top;}
 else if(x==INT_MAX||y==INT_MAX){x=mi.rcMonitor.left+((mi.rcMonitor.right-mi.rcMonitor.left)-p->width)/2;y=mi.rcMonitor.top+((mi.rcMonitor.bottom-mi.rcMonitor.top)-p->height)/2;}
 if(!SetWindowPos(s_window,HWND_NOTOPMOST,x,y,rect.right-rect.left,rect.bottom-rect.top,SWP_NOCOPYBITS|SWP_SHOWWINDOW))fail("install","SetWindowPos failed");
}
void remove(){
 Lighting::release(g.lost||!g.handle);
 Gamma::release(g.lost||!g.handle);
 Primary::release(g.lost||!g.handle);
 clearBuffers();
 if(s_engineOwnsWindow&&s_window)SetWindowPos(s_window,HWND_BOTTOM,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOCOPYBITS|SWP_HIDEWINDOW);
 s_window=0;s_engineOwnsWindow=false;
 if(!g.handle)return;
#ifdef SWG_TRANSFER_PRESENT
 if(g.handle&&!g.lost)gate.clear();else gate.forget();
 SwgScreen::detach();
#endif
 emscripten_set_webglcontextlost_callback(SWG_CANVAS,nullptr,false,nullptr);
 emscripten_set_webglcontextrestored_callback(SWG_CANVAS,nullptr,false,nullptr);
 free(g.lock);g.lock=nullptr;
 if(!g.lost){
  disposeShaders();
  Layouts::drop();dropPoses(false);
  if(g.vao)glDeleteVertexArrays(1,&g.vao);
  if(g.remap)glDeleteBuffers(1,&g.remap);
  if(g.quad)glDeleteBuffers(1,&g.quad);
 }
 forgetResources();
 if(g.owns)emscripten_webgl_destroy_context(g.handle);
 GlState::forget();Layouts::forget();dropPoses(true);g=Context{};
}
bool install(Gl_install*p){
 if(!p||g.handle||p->width<=0||p->height<=0)return fail("install","invalid parameters");
 g.handle=emscripten_webgl_get_current_context();g.owns=!g.handle;
 if(!g.handle){
  EmscriptenWebGLContextAttributes cfg;emscripten_webgl_init_context_attributes(&cfg);
  cfg.majorVersion=2;cfg.minorVersion=0;cfg.alpha=false;cfg.antialias=false;cfg.depth=true;cfg.stencil=true;
  cfg.premultipliedAlpha=false;
  // Native's windowed swap (D3DSWAPEFFECT_COPY) keeps the picture; screenshots and films read it after present.
  // Without this the browser clears it as soon as the game thread pauses.
  cfg.preserveDrawingBuffer=true;
  g.handle=emscripten_webgl_create_context(SWG_CANVAS,&cfg);
 }
 if(!g.handle||emscripten_webgl_make_context_current(g.handle)!=EMSCRIPTEN_RESULT_SUCCESS){
  remove();return fail("install","WebGL2 canvas unavailable");
 }
 GlState::forget();
 GLint lights=0,count=0;
 glGetIntegerv(GL_MAX_TEXTURE_IMAGE_UNITS,&lights);glGetIntegerv(GL_MAX_VERTEX_ATTRIBS,&count);
 if(lights<16||count<13){remove();return fail("install","device below WebGL2 minimum");}
 updateWindowSettings(p);
 swg_program_keep_sources(ConfigFile::getKeyBool("ClientGraphics","mergeObjects",false));
 exactCameraSums=ConfigFile::getKeyBool("ClientGraphics","exactCameraSums",true);
 SwgLive::at("exactCameraSums", exactCameraSums);
 emscripten_set_webglcontextlost_callback(SWG_CANVAS,nullptr,false,lostCallback);
 emscripten_set_webglcontextrestored_callback(SWG_CANVAS,nullptr,false,restoredCallback);
 g.floatRT=emscripten_webgl_enable_extension(g.handle,"EXT_color_buffer_float");
 // Found in testing: WebGL2 treats a LINEAR-filtered RGBA32F texture as incomplete (samples
 // black) unless OES_texture_float_linear is enabled. D3D9 filters 32F on the hardware SWG targets.
 g.floatLinear=emscripten_webgl_enable_extension(g.handle,"OES_texture_float_linear");
 g.s3tc=emscripten_webgl_enable_extension(g.handle,"WEBGL_compressed_texture_s3tc");
 g.rgtc=emscripten_webgl_enable_extension(g.handle,"EXT_texture_compression_rgtc");
 g.anisotropy=emscripten_webgl_enable_extension(g.handle,"EXT_texture_filter_anisotropic");
 if(g.anisotropy)glGetFloatv(0x84ff,&g.maxAnisotropy);
 fromBuffer=0;glGenVertexArrays(1,&g.vao);glBindVertexArray(g.vao);GlState::mainVertexArray(g.vao);
 glPixelStorei(GL_PACK_ALIGNMENT,1);glPixelStorei(GL_UNPACK_ALIGNMENT,1);
 p->windowed=true;p->colorBufferBitDepth=24;
 glGetIntegerv(GL_ALPHA_BITS,&p->alphaBufferBitDepth);
 glGetIntegerv(GL_DEPTH_BITS,&p->zBufferBitDepth);
 glGetIntegerv(GL_STENCIL_BITS,&p->stencilBufferBitDepth);
 identity(g.rigidModel);identity(g.view);identity(g.projection);identity(g.model);
 updateMatrices();
 for(int i=0;i<3;i++)g.vs[49+i][i]=1;
 resize(p->width,p->height);
 if(!g.width||!glCheckAlways("install")){remove();return fail("install","GL initialization");}
 g.lazyGL=ConfigFile::getKeyBool("Direct3d9","lazyGlChecks",true);g.strictGL=!g.lazyGL;
 SwgLive::at("lazyGlChecks", g.lazyGL);
 Layouts::kept.on=ConfigFile::getKeyBool("Direct3d9","keepVertexLayouts",false);
 SwgLive::at("keepVertexLayouts", Layouts::kept.on);
#ifdef SWG_TRANSFER_PRESENT
 if(!SwgScreen::attach(ConfigFile::getKeyBool("Direct3d9","directPresent",true))){remove();return fail("install","screen transfer unavailable");}
#endif
#ifdef SWG_TRANSFER_PRESENT
 gate.allowed=ConfigFile::getKeyInt("Direct3d9","directUnfinishedFrames",1)>0?1:0;
 SwgLive::at("directUnfinishedFrames", gate.allowed);
 SwgScreen::quiet=ConfigFile::getKeyBool("Direct3d9","quietFrameWait",false);
 SwgLive::at("quietFrameWait", SwgScreen::quiet);
 hiddenPause=ConfigFile::getKeyBool("Direct3d9","hiddenPause",true);
 SwgLive::at("hiddenPause", hiddenPause);
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 resetHiddenCheckpoint();
 sharedIdleGpu=ConfigFile::getKeyBool("Direct3d9","sharedIdleGpu",true);
 SwgLive::at("sharedIdleGpu",sharedIdleGpu);
#endif
#endif
 if(!p->skipInitialClearViewport)clear(true,0xff000000,true,1,true,0);
 return true;
}
void begin(){
#if defined(SWG_TRANSFER_PRESENT) && defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
 resetHiddenCheckpoint();
#endif
 contextEvents();
 if(!g.handle||g.scene||g.lost){fail("begin scene","invalid state");return;}
 Primary::begin();
 Demand::begin();
 g.scene=true;g.draws=g.triangles=0;g.reset=false;g.frameError=false;

}
void end(){
 if(!g.scene){fail("end scene","no scene active");return;}
 g.scene=false;g.lastDraws=g.draws;glCheck("end scene");
}
bool present(){
 contextEvents();
 GlState::newFrame(g.vao);
 if(!g.handle||g.scene||g.target||g.lost||g.lock)return fail("present","invalid state");
 PerfBlock::begin();
 Primary::Canvas const canvas;
 Gamma::apply(g.width,g.height);
#ifdef SWG_TRANSFER_PRESENT
 if(SwgScreen::direct)gate.submitted();
#endif
 glFlush();
 // GFX-001 (GFX-PRESENT patch 02, 2aa46f6c, merged by hand around R2-GFX-06): a non-fatal fault earlier in the
 // frame (g.frameError, a GL error) is recorded in g.errors/g.error but no longer withholds the whole frame.
 // Native Direct3d9 present() shows the frame regardless and only returns false for a lost device.
 // Straight to the screen: asked after the pause (glCheckShown). With the copy: asked here, as the copy waits anyway.
#ifdef SWG_TRANSFER_PRESENT
 if(!SwgScreen::direct)
#endif
 glCheckFrame("present");
#ifdef SWG_TRANSFER_PRESENT
 if(!SwgScreen::send(g.width,g.height)){Gamma::restore();PerfBlock::end();return fail("present","screen transfer failed");}
#endif
#ifdef SWG_TRANSFER_PRESENT
 Gamma::restore();   // R2-GFX-06: the transferred frame is corrected, the kept backbuffer is not
 guardLow();
 if(SwgScreen::direct)glCheckShown(gate.settle());else gate.clear();
 PerfBlock::direct(SwgScreen::direct);
#endif
 PerfBlock::end();
 return true;
}
#ifdef SWG_TRANSFER_PRESENT
// HIDDEN-04: one pixel of the canvas read back: returns when the card has done what was sent (as the copy of a picture does).
static void hiddenSync(){
 unsigned char p[4];
 glBindFramebuffer(GL_READ_FRAMEBUFFER,0);
 glReadPixels(0,0,1,1,GL_RGBA,GL_UNSIGNED_BYTE,p);
 glBindFramebuffer(GL_READ_FRAMEBUFFER,Primary::m.fbo);
}
// HIDDEN-02: 1 = the page is hidden, leave this picture out (the wait is done). Weak reference in Game::runGameLoopOnce.
// Pictures already asked for still go to the card, so that they don't wait in memory and are sharp when the page is shown.
static void hiddenWork(){if(Demand::on)swg_texture_source_frame(0,Demand::grow(false));}
extern "C" int swg_hidden_rest(int must){return g.handle&&!g.scene&&!g.target&&!g.lost&&!g.lock&&hiddenRest(must!=0,hiddenWork);}
#endif
bool lockBack(Gl_pixelRect&r,RECT const*rect){
 if(g.lock||g.target||!g.handle)return fail("backbuffer","not readable");
 int x=rect?rect->left:0,y=rect?rect->top:0;
 int w=rect?rect->right-x:g.width,h=rect?rect->bottom-y:g.height;
 if(!inRange(x,w,g.width)||!inRange(y,h,g.height)||size_t(w)*h>64000000)return fail("backbuffer","bad range");
 auto *p=static_cast<unsigned char*>(malloc(size_t(w)*h*4));
 if(!p)return fail("backbuffer","allocation");
 glDrain("backbuffer (earlier)");
 {Primary::Canvas const canvas;glReadPixels(x,g.height-y-h,w,h,GL_RGBA,GL_UNSIGNED_BYTE,p);}
 if(!glCheckAlways("backbuffer")){free(p);return false;}
 for(int i=0;i<h;i++)for(int j=0;j<w;j++){
  int a=(i*w+j)*4;Byte b=p[a];p[a]=p[a+2];p[a+2]=b;
 }
 for(int i=0;i<h/2;i++)for(int j=0;j<w*4;j++){
  int a=i*w*4+j,b=(h-1-i)*w*4+j;Byte c=p[a];p[a]=p[b];p[b]=c;
 }
 g.lock=p;r.pixels=p;r.pitch=w*4;r.colorBits=24;r.alphaBits=8;return true;
}
bool unlockBack(){
 if(!g.lock)return fail("backbuffer","unlock without lock");
 free(g.lock);g.lock=nullptr;return true;
}
}
