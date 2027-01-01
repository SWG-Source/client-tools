// GFX-004 (Claude GFX-RENDER): Direct3d9.cpp setBrightnessContrastGamma builds a 256-entry ramp,
//   result = pow(0.5 + contrast*((f*brightness)-0.5), 1/gamma), f = i/256,
// and hands it to SetGammaRamp, so the whole displayed image (scene and UI) goes through it.
// A browser cannot set the monitor ramp; the same table is applied to the default backbuffer
// just before present. An identity request (1,1,1) costs nothing.
namespace Web { namespace Gamma {
struct State {
 bool active=false,dirty=true;
 unsigned char table[256]={};
 GLuint program=0,lut=0,copy=0,vao=0,fbo=0;
 bool applied=false;   // R2-GFX-06: the backbuffer currently holds the corrected image
 GLint lutAt=-1,imageAt=-1;
 int w=0,h=0;
 bool broken=false;
 bool restoreReady=false;
};
static State s;
// Exact native arithmetic (float, accumulated step). NaN (negative base) clamps to 0 as on x86.
static void build(float brightness,float contrast,float gamma,unsigned char out[256]){
 float f=0.0f;
 float const step=1.0f/256.0f;
 float const oneOverGamma=1.0f/gamma;
 for(int i=0;i<256;++i,f+=step){
  float const result=powf(0.5f+contrast*((f*brightness)-0.5f),oneOverGamma);
  float const scaled=result*255.0f;
  int const v=(scaled==scaled&&scaled<2147483520.f&&scaled>-2147483520.f)?int(scaled):0;
  out[i]=static_cast<unsigned char>(v<0?0:v>255?255:v);
 }
}
static bool identity(float b,float c,float y){return b==1.f&&c==1.f&&y==1.f;}
static void set(float b,float c,float y){
 s.active=!identity(b,c,y)&&y>0.f;
 if(s.active){build(b,c,y,s.table);s.dirty=true;}
}
static void release(bool lost){
 if(!lost){
  if(s.program)glDeleteProgram(s.program);
  if(s.lut)glDeleteTextures(1,&s.lut);
  if(s.copy)glDeleteTextures(1,&s.copy);
  if(s.vao)glDeleteVertexArrays(1,&s.vao);
  if(s.fbo)glDeleteFramebuffers(1,&s.fbo);
 }
 bool const a=s.active;unsigned char t[256];memcpy(t,s.table,256);
 s=State{};s.active=a;memcpy(s.table,t,256);s.dirty=true;
}
static const char vs[]=R"GLSL(#version 300 es
void main(){
 vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
 gl_Position=vec4(2.*p-1.,0.,1.);
})GLSL";
static const char fs[]=R"GLSL(#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D image;
uniform highp sampler2D ramp;
out vec4 color;
float map(float v){return texelFetch(ramp,ivec2(int(clamp(v,0.,1.)*255.+.5),0),0).r;}
void main(){
 vec3 c=texelFetch(image,ivec2(gl_FragCoord.xy),0).rgb;
 color=vec4(map(c.r),map(c.g),map(c.b),1.);
})GLSL";
static GLuint stage(GLenum type,char const*text){
 GLuint o=glCreateShader(type);if(!o)return 0;
 glShaderSource(o,1,&text,nullptr);glCompileShader(o);
 GLint ok=0;glGetShaderiv(o,GL_COMPILE_STATUS,&ok);
 if(!ok){glDeleteShader(o);return 0;}
 return o;
}
static bool prepare(int w,int h){
 if(s.broken)return false;
 if(!s.program){
  GLuint const v=stage(GL_VERTEX_SHADER,vs),f=stage(GL_FRAGMENT_SHADER,fs);
  GLuint const p=(v&&f)?glCreateProgram():0;
  if(p){glAttachShader(p,v);glAttachShader(p,f);glLinkProgram(p);}
  if(v)glDeleteShader(v);
  if(f)glDeleteShader(f);
  GLint ok=0;if(p)glGetProgramiv(p,GL_LINK_STATUS,&ok);
  if(!ok){if(p)glDeleteProgram(p);s.broken=true;return fail("gamma","program");}
  s.program=p;s.imageAt=glGetUniformLocation(p,"image");s.lutAt=glGetUniformLocation(p,"ramp");
 }
 // RT-01-01: an attribute-less draw still fails in WebGL2 when the bound VAO has an enabled array with no
 // buffer, so the pass draws from its own empty VAO and restores the caller's.
 if(!s.vao)glGenVertexArrays(1,&s.vao);
 if(!s.lut){
  glGenTextures(1,&s.lut);
  glBindTexture(GL_TEXTURE_2D,s.lut);
  glTexStorage2D(GL_TEXTURE_2D,1,GL_R8,256,1);
  s.dirty=true;
 }
 if(s.dirty){
  glBindTexture(GL_TEXTURE_2D,s.lut);
  glTexSubImage2D(GL_TEXTURE_2D,0,0,0,256,1,GL_RED,GL_UNSIGNED_BYTE,s.table);
  s.dirty=false;
 }
 if(!s.copy||s.w!=w||s.h!=h){
  s.restoreReady=false;
  if(s.copy)glDeleteTextures(1,&s.copy);
  if(s.fbo){glDeleteFramebuffers(1,&s.fbo);s.fbo=0;}
  glGenTextures(1,&s.copy);
  glBindTexture(GL_TEXTURE_2D,s.copy);
  // The default backbuffer is opaque RGB8 (alpha=false).
  glTexStorage2D(GL_TEXTURE_2D,1,GL_RGB8,w,h);
  s.w=w;s.h=h;
 }
 return true;
}
// Called by present() on the default framebuffer, outside a scene, before readback.
static bool apply(int w,int h){
 if(!s.active||w<1||h<1)return true;
 GLint program=0,active=0,tex0=0,tex1=0,sam0=0,sam1=0,fbo=0,vp[4]={},rb=0,vao=0;
 GLboolean mask[4]={},depthMask=0;
 bool const blend=glIsEnabled(GL_BLEND),depth=glIsEnabled(GL_DEPTH_TEST),stencil=glIsEnabled(GL_STENCIL_TEST),
  cull=glIsEnabled(GL_CULL_FACE),scissor=glIsEnabled(GL_SCISSOR_TEST),offset=glIsEnabled(GL_POLYGON_OFFSET_FILL);
 glGetIntegerv(GL_CURRENT_PROGRAM,&program);glGetIntegerv(GL_ACTIVE_TEXTURE,&active);
 glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING,&fbo);glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING,&rb);
 glGetIntegerv(GL_VIEWPORT,vp);glGetIntegerv(GL_VERTEX_ARRAY_BINDING,&vao);glGetBooleanv(GL_COLOR_WRITEMASK,mask);glGetBooleanv(GL_DEPTH_WRITEMASK,&depthMask);
 glActiveTexture(GL_TEXTURE0);glGetIntegerv(GL_TEXTURE_BINDING_2D,&tex0);glGetIntegerv(GL_SAMPLER_BINDING,&sam0);
 glActiveTexture(GL_TEXTURE1);glGetIntegerv(GL_TEXTURE_BINDING_2D,&tex1);glGetIntegerv(GL_SAMPLER_BINDING,&sam1);
 bool ok=false;
 if(!fbo&&!rb){
  glActiveTexture(GL_TEXTURE0);
  if(prepare(w,h)){
   glBindSampler(0,0);glBindSampler(1,0);
   glBindTexture(GL_TEXTURE_2D,s.copy);
   glCopyTexSubImage2D(GL_TEXTURE_2D,0,0,0,0,0,w,h);
   glActiveTexture(GL_TEXTURE1);glBindTexture(GL_TEXTURE_2D,s.lut);
   glUseProgram(s.program);glUniform1i(s.imageAt,0);glUniform1i(s.lutAt,1);
   glDisable(GL_BLEND);glDisable(GL_DEPTH_TEST);glDisable(GL_STENCIL_TEST);glDisable(GL_CULL_FACE);
   glDisable(GL_SCISSOR_TEST);glDisable(GL_POLYGON_OFFSET_FILL);
   glColorMask(1,1,1,1);glDepthMask(GL_FALSE);glViewport(0,0,w,h);
   glBindVertexArray(s.vao);
   glDrawArrays(GL_TRIANGLES,0,3);
   ok=s.applied=true;
  }
 }
 glBindVertexArray(GLuint(vao));glUseProgram(GLuint(program));
 glActiveTexture(GL_TEXTURE1);glBindTexture(GL_TEXTURE_2D,GLuint(tex1));glBindSampler(1,GLuint(sam1));
 glActiveTexture(GL_TEXTURE0);glBindTexture(GL_TEXTURE_2D,GLuint(tex0));glBindSampler(0,GLuint(sam0));
 glActiveTexture(GLenum(active));
 toggle(GL_BLEND,blend);toggle(GL_DEPTH_TEST,depth);toggle(GL_STENCIL_TEST,stencil);toggle(GL_CULL_FACE,cull);
 toggle(GL_SCISSOR_TEST,scissor);toggle(GL_POLYGON_OFFSET_FILL,offset);
 glColorMask(mask[0],mask[1],mask[2],mask[3]);glDepthMask(depthMask);glViewport(vp[0],vp[1],vp[2],vp[3]);
 return ok;
}
// R2-GFX-06: native applies the ramp at display output and never changes the backbuffer. After the presented
// frame has been read out, put the uncorrected image (kept in s.copy) back, so a kept backbuffer is not corrected
// twice and lockBack/screenshots see the same pixels native's backbuffer holds.
static void restore(){
 if(!s.applied)return;
 s.applied=false;
 if(!s.copy)return;
 GLint draw=0,read=0;GLboolean mask[4]={};
 glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING,&draw);glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING,&read);
 glGetBooleanv(GL_COLOR_WRITEMASK,mask);
 bool const scissor=glIsEnabled(GL_SCISSOR_TEST);
 if(!s.fbo){
  glGenFramebuffers(1,&s.fbo);glBindFramebuffer(GL_READ_FRAMEBUFFER,s.fbo);
  glFramebufferTexture2D(GL_READ_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,s.copy,0);
 }else glBindFramebuffer(GL_READ_FRAMEBUFFER,s.fbo);
 glBindFramebuffer(GL_DRAW_FRAMEBUFFER,0);
 glDisable(GL_SCISSOR_TEST);glColorMask(1,1,1,1);
 // This private FBO keeps its immutable texture until resize or context reset.
 // Cache only a successful check. A failed check must be retried on the next frame.
 if(!s.restoreReady)s.restoreReady=s.fbo&&glCheckFramebufferStatus(GL_READ_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE;
 if(s.restoreReady)
  glBlitFramebuffer(0,0,s.w,s.h,0,0,s.w,s.h,GL_COLOR_BUFFER_BIT,GL_NEAREST);
 toggle(GL_SCISSOR_TEST,scissor);glColorMask(mask[0],mask[1],mask[2],mask[3]);
 glBindFramebuffer(GL_READ_FRAMEBUFFER,GLuint(read));glBindFramebuffer(GL_DRAW_FRAMEBUFFER,GLuint(draw));
}
}}
