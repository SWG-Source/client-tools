// GFX-020 (Claude GFX-WATER): native's multisampled primary surface.
// Direct3d9.cpp setPresentParameters: MultiSampleType NONMASKABLE with quality min(levels-1,2), only when fullscreen,
// [Direct3d9] antiAlias and the [ClientGraphics/Antialias] enable option are all on. DXVK reports levels =
// 1+log2(max samples) and decodes quality q as 1<<q samples, so native renders with min(max,4) samples.
// Off unless the player turns it on (native: the option is off by default too, and works only in full screen; the page
// has no such difference, so here it works always).
// The canvas stays single-sampled: World and HUD draw into m.fbo, present() resolves it to the canvas.
namespace Web { namespace Primary {
struct State {
 GLuint fbo=0,color=0,depth=0,out=0,image=0,imageFbo=0;
 int w=0,h=0,samples=-1;
 bool enabled=false,dirty=false,broken=false;
};
static State m;
static GLuint id(){return m.fbo;}
static int available(){
 if(m.samples<0){
  GLint most=0;glGetIntegerv(GL_MAX_SAMPLES,&most);
  m.samples=most>=4?4:most>=2?2:1;
 }
 return m.samples;
}
static bool supported(){
 return ConfigFile::getKeyBool("Direct3d9","antiAlias",true)&&!m.broken&&g.handle&&!g.lost&&available()>1;
}
static void drop(bool lost){
 if(!lost){
  if(m.fbo)glDeleteFramebuffers(1,&m.fbo);
  if(m.out)glDeleteFramebuffers(1,&m.out);
  if(m.imageFbo)glDeleteFramebuffers(1,&m.imageFbo);
  if(m.color)glDeleteRenderbuffers(1,&m.color);
  if(m.depth)glDeleteRenderbuffers(1,&m.depth);
  if(m.image)glDeleteTextures(1,&m.image);
 }
 m.fbo=m.out=m.imageFbo=m.color=m.depth=m.image=0;m.w=m.h=0;
}
static void release(bool lost){drop(lost);m=State{};}
static bool create(int w,int h){
 glDrain("multisample surface (earlier)");
 GLint tex=0,rb=0;glGetIntegerv(GL_TEXTURE_BINDING_2D,&tex);glGetIntegerv(GL_RENDERBUFFER_BINDING,&rb);
 glGenFramebuffers(1,&m.fbo);glGenFramebuffers(1,&m.out);glGenFramebuffers(1,&m.imageFbo);
 glGenRenderbuffers(1,&m.color);glGenRenderbuffers(1,&m.depth);glGenTextures(1,&m.image);
 glBindRenderbuffer(GL_RENDERBUFFER,m.color);
 // The canvas is opaque RGB8 (alpha=false). A resolve needs identical formats on both sides.
 glRenderbufferStorageMultisample(GL_RENDERBUFFER,available(),GL_RGB8,w,h);
 glBindRenderbuffer(GL_RENDERBUFFER,m.depth);
 glRenderbufferStorageMultisample(GL_RENDERBUFFER,available(),GL_DEPTH24_STENCIL8,w,h);
 glBindRenderbuffer(GL_RENDERBUFFER,GLuint(rb));
 glBindTexture(GL_TEXTURE_2D,m.image);glTexStorage2D(GL_TEXTURE_2D,1,GL_RGB8,w,h);
 glBindTexture(GL_TEXTURE_2D,GLuint(tex));
 glBindFramebuffer(GL_FRAMEBUFFER,m.imageFbo);
 glFramebufferTexture2D(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,m.image,0);
 bool ok=glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE;
 glBindFramebuffer(GL_FRAMEBUFFER,m.fbo);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,m.color);
 glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_DEPTH_STENCIL_ATTACHMENT,GL_RENDERBUFFER,m.depth);
 ok=ok&&glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE&&glGetError()==GL_NO_ERROR;
 m.w=w;m.h=h;
 return ok;
}
// Match the surface to the settings and canvas size, as native's device reset does. Never inside a scene.
static void sync(){
 if(!g.handle||g.lost)return;
 if(g.scene){m.dirty=true;return;}
 m.dirty=false;
 bool const want=m.enabled&&g.width>0&&g.height>0&&supported();
 if(want?m.fbo&&m.w==g.width&&m.h==g.height:!m.fbo)return;
 bool const primary=!g.target;
 drop(false);
 if(want&&!create(g.width,g.height)){
  drop(false);m.broken=true;while(glGetError()!=GL_NO_ERROR){}
  std::fprintf(stderr,"WebGL: %dx multisample surface unavailable, using one sample\n",available());
 }
 if(primary){
  glBindFramebuffer(GL_FRAMEBUFFER,m.fbo);
  if(m.fbo)clear(true,0xff000000,true,1,true,0);
 }else bindTarget(g.target,CubeFace(g.targetFace),g.targetMip);
}
static void begin(){if(m.dirty)sync();}
static void setEnabled(bool on){if(!supported())return;m.enabled=on;sync();}
static void resolve(GLuint from,GLuint to){
 bool const clipped=glIsEnabled(GL_SCISSOR_TEST);
 if(clipped)glDisable(GL_SCISSOR_TEST);
 glBindFramebuffer(GL_READ_FRAMEBUFFER,from);glBindFramebuffer(GL_DRAW_FRAMEBUFFER,to);
 glBlitFramebuffer(0,0,m.w,m.h,0,0,m.w,m.h,GL_COLOR_BUFFER_BIT,GL_NEAREST);
 if(clipped)glEnable(GL_SCISSOR_TEST);
}
// StretchRect(primary, scene copy): the texture is bound on the current unit and matches the surface size (RGB8).
static void copyColor(GLuint texture,int w,int h){
 if(!m.fbo){glCopyTexSubImage2D(GL_TEXTURE_2D,0,0,0,0,0,w,h);return;}
 glBindFramebuffer(GL_DRAW_FRAMEBUFFER,m.out);
 glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,texture,0);
 resolve(m.fbo,m.out);
 glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,0,0);
 glBindFramebuffer(GL_FRAMEBUFFER,m.fbo);
}
// Resolve to the canvas and leave it bound for the present chain (gamma, readback). A multisampled source
// cannot change format in the blit, so it goes through an RGB8 image first.
static void toCanvas(){
 if(!m.fbo)return;
 resolve(m.fbo,m.imageFbo);resolve(m.imageFbo,0);
 glBindFramebuffer(GL_FRAMEBUFFER,0);
}
struct Canvas {
 Canvas(){toCanvas();}
 ~Canvas(){if(m.fbo&&!g.lost)glBindFramebuffer(GL_FRAMEBUFFER,m.fbo);}
 Canvas(Canvas const&)=delete;Canvas&operator=(Canvas const&)=delete;
};
}}
