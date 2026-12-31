// Linked to one client, including when several clients share a page context.
// The selector for legacy shader binaries remains 2.0. These programs use the
// WebGL 2 context directly and never claim extra D3D constant registers.
namespace Web { namespace Lighting {
static unsigned requested=0,observed=0,used=0;
static void mark(unsigned features){
 if((used&features)==features)return;
 used|=features;
 __atomic_store_n(&observed,used,__ATOMIC_RELEASE);
}
static bool active=false,river=false,hasBox=false;
static float box[12];
static WebLighting::Frame current{};
static Tex *target=nullptr;
static GLuint targetFbo=0,atlas=0;
static int width=0,height=0;

static WebLighting::Frame const* activeFrame(){
 return active&&g.target==target&&g.w==width&&g.h==height&&!g.lost?&current:nullptr;
}
static float const* probe(){return hasBox?box:nullptr;}
static bool waterDraw(){return river;}
static void finish(){
 active=river=hasBox=false;
 target=nullptr;targetFbo=atlas=0;
}

static GLuint link(char const*vertex,char const*fragment,char const*name){
 GLuint const program=glCreateProgram();
 if(!program)return 0;
 for(int i=0;i<2;++i){
  GLuint const shader=glCreateShader(i?GL_FRAGMENT_SHADER:GL_VERTEX_SHADER);
  if(!shader){glDeleteProgram(program);return 0;}
  char const*source=i?fragment:vertex;
  glShaderSource(shader,1,&source,nullptr);
  glCompileShader(shader);
  GLint ok=0;glGetShaderiv(shader,GL_COMPILE_STATUS,&ok);
  if(!ok){
   char why[512]={};glGetShaderInfoLog(shader,sizeof why,nullptr,why);
   std::fprintf(stderr,"SWG WebGL: %s %s shader: %s\n",name,i?"fragment":"vertex",why);
   glDeleteShader(shader);glDeleteProgram(program);return 0;
  }
  glAttachShader(program,shader);glDeleteShader(shader);
 }
 glLinkProgram(program);
 GLint ok=0;glGetProgramiv(program,GL_LINK_STATUS,&ok);
 if(!ok){
  char why[512]={};glGetProgramInfoLog(program,sizeof why,nullptr,why);
  std::fprintf(stderr,"SWG WebGL: %s program: %s\n",name,why);
  glDeleteProgram(program);return 0;
 }
 return program;
}

// The atlas changes depth state and buffer bindings. The receiver instead
// changes blending. Both use private VAOs, so no engine element bindings or
// vertex layouts need rebuilding after the pass. All calls use GlState.
struct Guard {
 GLint program,unit,tex[2],sampler[2],draw,read,viewport[4],vao;
 GLint buffer=0,func=0,blendMode[6]={};
 GLfloat depthRange[2]={},clearDepth=0;
 GLboolean mask[4],depthMask;
 bool blend,depth,stencil,scissor,cull,offset,shadow;
 explicit Guard(bool writingShadow):shadow(writingShadow){
  glGetIntegerv(GL_CURRENT_PROGRAM,&program);
  glGetIntegerv(GL_ACTIVE_TEXTURE,&unit);
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING,&draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING,&read);
  glGetIntegerv(GL_VIEWPORT,viewport);
  glGetIntegerv(GL_VERTEX_ARRAY_BINDING,&vao);
  glGetBooleanv(GL_COLOR_WRITEMASK,mask);glGetBooleanv(GL_DEPTH_WRITEMASK,&depthMask);
  blend=glIsEnabled(GL_BLEND);depth=glIsEnabled(GL_DEPTH_TEST);stencil=glIsEnabled(GL_STENCIL_TEST);
  scissor=glIsEnabled(GL_SCISSOR_TEST);cull=glIsEnabled(GL_CULL_FACE);offset=glIsEnabled(GL_POLYGON_OFFSET_FILL);
  if(shadow){
   glGetIntegerv(GL_ARRAY_BUFFER_BINDING,&buffer);
   glGetIntegerv(GL_DEPTH_FUNC,&func);
   glGetFloatv(GL_DEPTH_RANGE,depthRange);
   glGetFloatv(GL_DEPTH_CLEAR_VALUE,&clearDepth);
  }else{
   glGetIntegerv(GL_BLEND_SRC_RGB,blendMode);glGetIntegerv(GL_BLEND_DST_RGB,blendMode+1);
   glGetIntegerv(GL_BLEND_SRC_ALPHA,blendMode+2);glGetIntegerv(GL_BLEND_DST_ALPHA,blendMode+3);
   glGetIntegerv(GL_BLEND_EQUATION_RGB,blendMode+4);glGetIntegerv(GL_BLEND_EQUATION_ALPHA,blendMode+5);
  }
  for(int i=shadow?0:1;i>=0;--i){
   glActiveTexture(GL_TEXTURE0+i);
   glGetIntegerv(GL_TEXTURE_BINDING_2D,tex+i);glGetIntegerv(GL_SAMPLER_BINDING,sampler+i);
   glBindSampler(i,0);
  }
  glDisable(GL_SCISSOR_TEST);
 }
 ~Guard(){
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER,GLuint(draw));glBindFramebuffer(GL_READ_FRAMEBUFFER,GLuint(read));
  glBindVertexArray(GLuint(vao));glUseProgram(GLuint(program));
  if(shadow){
   glBindBuffer(GL_ARRAY_BUFFER,GLuint(buffer));glDepthFunc(func);
   glDepthRangef(depthRange[0],depthRange[1]);glClearDepthf(clearDepth);
  }else{
   glBlendFuncSeparate(blendMode[0],blendMode[1],blendMode[2],blendMode[3]);
   glBlendEquationSeparate(blendMode[4],blendMode[5]);
  }
  for(int i=shadow?0:1;i>=0;--i){
   glActiveTexture(GL_TEXTURE0+i);glBindTexture(GL_TEXTURE_2D,GLuint(tex[i]));glBindSampler(i,GLuint(sampler[i]));
  }
  glActiveTexture(GLenum(unit));
  glViewport(viewport[0],viewport[1],viewport[2],viewport[3]);
  glColorMask(mask[0],mask[1],mask[2],mask[3]);glDepthMask(depthMask);
  toggle(GL_BLEND,blend);toggle(GL_DEPTH_TEST,depth);toggle(GL_STENCIL_TEST,stencil);
  toggle(GL_CULL_FACE,cull);toggle(GL_SCISSOR_TEST,scissor);toggle(GL_POLYGON_OFFSET_FILL,offset);
 }
};
}}

// The page supplies a bit mask before callMain. No preference means stock
// rendering. Publish only this scalar across the page/game thread boundary.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_web_lighting(unsigned mask){
 __atomic_store_n(&Web::Lighting::requested,(mask&~unsigned(WebLighting::All))?0u:mask,__ATOMIC_RELEASE);
}
// This reports successful program use since launch, not the visible effect
// on any particular pixel. It never reads a frame back from the GPU.
extern "C" EMSCRIPTEN_KEEPALIVE unsigned swg_web_lighting_seen(){
 return __atomic_load_n(&Web::Lighting::observed,__ATOMIC_ACQUIRE);
}
extern "C" void SetRiverDrawV1(bool enabled){Web::Lighting::river=enabled;}
extern "C" bool swgWebLightingNeedsProbe(){
 auto const*frame=Web::Lighting::activeFrame();
 return frame&&(frame->features&WebLighting::Probes);
}
extern "C" void swgWebLightingProbe(float const*values){
 using namespace Web::Lighting;
 hasBox=values&&swgWebLightingNeedsProbe();
 if(hasBox)memcpy(box,values,sizeof box);
}
