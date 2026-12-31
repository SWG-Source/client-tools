// PERF-04 (PERF-CPU lane): client-side copy of the GL state this renderer sets. A set that would not change the
// state is not sent to the browser, and state reads are answered here instead of by a synchronous GPU-process query.
//
// Rules:
// - Every GL call of the renderer that changes shadowed state goes through these wrappers (macros below), in
//   WebGL.cpp; SwgProgram.cpp shares only the current program (swg_program_use). The JS present bridge touches
//   PIXEL_PACK_BUFFER alone, which is not shadowed.
// - Everything starts unknown (install, context loss, remove). Unknown state is always sent, and always read from GL.
// - Vertex attributes and the index-buffer binding are remembered for the renderer's main VAO only. With another VAO
//   bound those calls pass straight through.
// - Emscripten never reuses object names, so a deleted name can never match a later object.
// - -DSWG_GL_STATE=0 compiles the whole layer out. -DSWG_GL_STATE_VERIFY=N compares it with real GL before every
//   Nth draw and reports each mismatch on stderr.
#pragma once
#ifndef SWG_GL_STATE
#define SWG_GL_STATE 1
#endif
extern "C" void swg_program_use(GLuint id);
extern "C" void swg_program_deleted(GLuint id);
extern "C" bool swg_program_current(GLuint*id);
extern "C" void swg_program_unknown();
#if SWG_GL_STATE
namespace Web { namespace GlState {
enum {Units=16,Attributes=16};
template<class T> struct Known {
 T v{};bool known=false;
 // True when the caller must send the new value.
 bool set(T const&n){if(known&&!memcmp(&v,&n,sizeof(T)))return false;v=n;known=true;return true;}
};
struct Rect{GLint a[4];};
struct Four{GLfloat a[4];};
struct Mask{GLboolean a[4];};
struct Func{GLenum a[4];};   // blend src rgb, dst rgb, src alpha, dst alpha
struct Pointer{GLuint buffer;GLint size;GLenum type;GLuint normalized;GLsizei stride;GLuint offset;};
struct Cap{GLenum name;Known<int> on;};
struct Fixed{GLenum name;Known<GLint> value;};
struct State {
 Known<Rect> viewport,scissor;Known<Mask> colorMask;Known<int> depthMask;
 Known<GLenum> depthFunc,cullFace,frontFace;Known<GLuint> stencilMask;Known<GLint> clearStencil;
 Known<Func> blendFunc;Known<Rect> blendEquation;Known<Four> clearColor,depthRange,polygonOffset;Known<GLfloat> clearDepth;
 Known<GLuint> unit,arrayBuffer,unpackBuffer,vao,drawFbo,readFbo;
 Known<GLuint> texture[Units][3],sampler[Units];
 Cap caps[7]={{GL_BLEND,{}},{GL_DEPTH_TEST,{}},{GL_STENCIL_TEST,{}},{GL_SCISSOR_TEST,{}},{GL_CULL_FACE,{}},{GL_DITHER,{}},{GL_POLYGON_OFFSET_FILL,{}}};
 // Pixel-store values change only through glPixelStorei below.
 Fixed store[3]={{GL_UNPACK_ROW_LENGTH,{}},{GL_UNPACK_SKIP_ROWS,{}},{GL_UNPACK_SKIP_PIXELS,{}}};
 // Properties of the default framebuffer (fixed at context creation); valid only while it is bound.
 Fixed surface[5]={{GL_ALPHA_BITS,{}},{GL_DEPTH_BITS,{}},{GL_STENCIL_BITS,{}},{GL_SAMPLES,{}},{GL_READ_BUFFER,{}}};
 // Main VAO only:
 GLuint mainVao=0;Known<GLuint> elementBuffer;
 Known<int> enabled[Attributes];Known<Pointer> pointer[Attributes];
 Known<Four> constant[Attributes]; // context state, not VAO state
};
inline State s;
inline int target(GLenum t){return t==GL_TEXTURE_2D?0:t==GL_TEXTURE_CUBE_MAP?1:t==GL_TEXTURE_3D?2:-1;}
inline int unit(){return s.unit.known&&s.unit.v<Units?int(s.unit.v):-1;}
inline bool mainBound(){return s.mainVao&&s.vao.known&&s.vao.v==s.mainVao;}
inline Known<int>*cap(GLenum k){for(auto&c:s.caps)if(c.name==k)return &c.on;return nullptr;}
inline void forget(){s=State{};swg_program_unknown();}
inline void mainVertexArray(GLuint id){s.mainVao=id;s.elementBuffer={};for(auto&e:s.enabled)e={};for(auto&p:s.pointer)p={};}
inline bool textureBound(int u,GLenum t,GLuint id){int const k=target(t);return k>=0&&unsigned(u)<Units&&s.texture[u][k].known&&s.texture[u][k].v==id;}
inline bool pointerIs(int i,Pointer const&p){
 return mainBound()&&unsigned(i)<Attributes&&s.pointer[i].known&&!memcmp(&s.pointer[i].v,&p,sizeof p);
}

inline void toggle(GLenum k,bool on){
 auto*c=cap(k);
 if(c&&!c->set(on))return;
 if(on)::glEnable(k);else ::glDisable(k);
}
inline void enable(GLenum k){toggle(k,true);}
inline void disable(GLenum k){toggle(k,false);}
inline GLboolean isEnabled(GLenum k){
 auto*c=cap(k);if(!c)return ::glIsEnabled(k);
 if(!c->known)c->set(::glIsEnabled(k)!=0);
 return c->v?GL_TRUE:GL_FALSE;
}
inline void viewport(GLint x,GLint y,GLsizei w,GLsizei h){if(s.viewport.set({{x,y,w,h}}))::glViewport(x,y,w,h);}
inline void scissor(GLint x,GLint y,GLsizei w,GLsizei h){if(s.scissor.set({{x,y,w,h}}))::glScissor(x,y,w,h);}
inline void colorMask(GLboolean r,GLboolean g,GLboolean b,GLboolean a){
 auto n=[](GLboolean v){return GLboolean(v?1:0);};
 if(s.colorMask.set({{n(r),n(g),n(b),n(a)}}))::glColorMask(r,g,b,a);
}
inline void depthMask(GLboolean on){if(s.depthMask.set(on?1:0))::glDepthMask(on);}
inline void depthFunc(GLenum f){if(s.depthFunc.set(f))::glDepthFunc(f);}
inline void cullFace(GLenum f){if(s.cullFace.set(f))::glCullFace(f);}
inline void frontFace(GLenum f){if(s.frontFace.set(f))::glFrontFace(f);}
inline void stencilMask(GLuint m){if(s.stencilMask.set(m))::glStencilMask(m);}
inline void clearStencil(GLint v){if(s.clearStencil.set(v))::glClearStencil(v);}
inline void clearDepth(GLfloat v){if(s.clearDepth.set(v))::glClearDepthf(v);}
inline void clearColor(GLfloat r,GLfloat g,GLfloat b,GLfloat a){if(s.clearColor.set({{r,g,b,a}}))::glClearColor(r,g,b,a);}
inline void depthRange(GLfloat n,GLfloat f){if(s.depthRange.set({{n,f,0,0}}))::glDepthRangef(n,f);}
inline void polygonOffset(GLfloat a,GLfloat b){if(s.polygonOffset.set({{a,b,0,0}}))::glPolygonOffset(a,b);}
inline void blendFuncSeparate(GLenum a,GLenum b,GLenum c,GLenum d){if(s.blendFunc.set({{a,b,c,d}}))::glBlendFuncSeparate(a,b,c,d);}
inline void blendFunc(GLenum a,GLenum b){if(s.blendFunc.set({{a,b,a,b}}))::glBlendFunc(a,b);}
inline void blendEquationSeparate(GLenum a,GLenum b){if(s.blendEquation.set({{GLint(a),GLint(b),0,0}}))::glBlendEquationSeparate(a,b);}
inline void blendEquation(GLenum a){if(s.blendEquation.set({{GLint(a),GLint(a),0,0}}))::glBlendEquation(a);}

inline void activeTexture(GLenum u){if(s.unit.set(u-GL_TEXTURE0))::glActiveTexture(u);}
inline void bindTexture(GLenum t,GLuint id){
 int const k=target(t),u=unit();
 if(k>=0&&u>=0&&!s.texture[u][k].set(id))return;
 if(k>=0&&u<0)for(auto&x:s.texture)x[k]={}; // unknown or untracked unit: some binding changed
 ::glBindTexture(t,id);
}
inline void deleteTextures(GLsizei n,GLuint const*ids){
 ::glDeleteTextures(n,ids);
 for(GLsizei i=0;i<n;i++)if(ids[i])for(auto&u:s.texture)for(auto&k:u)if(k.known&&k.v==ids[i])k.v=0;
}
inline void bindSampler(GLuint u,GLuint id){if(u<Units&&!s.sampler[u].set(id))return;::glBindSampler(u,id);}
inline void deleteSamplers(GLsizei n,GLuint const*ids){
 ::glDeleteSamplers(n,ids);
 for(GLsizei i=0;i<n;i++)if(ids[i])for(auto&k:s.sampler)if(k.known&&k.v==ids[i])k.v=0;
}
inline void bindBuffer(GLenum t,GLuint id){
 if(t==GL_ARRAY_BUFFER){if(!s.arrayBuffer.set(id))return;}
 else if(t==GL_PIXEL_UNPACK_BUFFER){if(!s.unpackBuffer.set(id))return;}
 else if(t==GL_ELEMENT_ARRAY_BUFFER){
  if(mainBound()){if(!s.elementBuffer.set(id))return;}
  else if(!s.vao.known)s.elementBuffer={};
 }
 ::glBindBuffer(t,id);
}
inline void deleteBuffers(GLsizei n,GLuint const*ids){
 ::glDeleteBuffers(n,ids);
 for(GLsizei i=0;i<n;i++)if(ids[i]){
  Known<GLuint>*const bound[]={&s.arrayBuffer,&s.unpackBuffer};
  for(auto*b:bound)if(b->known&&b->v==ids[i])b->v=0;
  // Whether GL detaches it depends on which VAO is bound; resend instead of reasoning about it.
  if(s.elementBuffer.known&&s.elementBuffer.v==ids[i])s.elementBuffer={};
  for(auto&p:s.pointer)if(p.known&&p.v.buffer==ids[i])p={};
 }
}
inline void bindVertexArray(GLuint id){if(s.vao.set(id))::glBindVertexArray(id);}
inline void deleteVertexArrays(GLsizei n,GLuint const*ids){
 ::glDeleteVertexArrays(n,ids);
 for(GLsizei i=0;i<n;i++)if(ids[i]){
  if(s.vao.known&&s.vao.v==ids[i])s.vao.v=0;
  if(s.mainVao==ids[i])mainVertexArray(0);
 }
}
inline void attribEnabled(GLuint i,bool on){
 if(i<Attributes){
  if(mainBound()){if(!s.enabled[i].set(on))return;}
  else if(!s.vao.known)s.enabled[i]={};
 }
 if(on)::glEnableVertexAttribArray(i);else ::glDisableVertexAttribArray(i);
}
inline void enableAttrib(GLuint i){attribEnabled(i,true);}
inline void disableAttrib(GLuint i){attribEnabled(i,false);}
inline void attrib4f(GLuint i,GLfloat x,GLfloat y,GLfloat z,GLfloat w){
 if(i<Attributes&&!s.constant[i].set({{x,y,z,w}}))return;
 ::glVertexAttrib4f(i,x,y,z,w);
}
inline void attribPointer(GLuint i,GLint size,GLenum type,GLboolean norm,GLsizei stride,void const*offset){
 if(i<Attributes){
  size_t const at=reinterpret_cast<size_t>(offset);
  if(mainBound()&&s.arrayBuffer.known&&at==GLuint(at)){
   if(!s.pointer[i].set({s.arrayBuffer.v,size,type,GLuint(norm?1:0),stride,GLuint(at)}))return;
  }else if(mainBound()||!s.vao.known)s.pointer[i]={};
 }
 ::glVertexAttribPointer(i,size,type,norm,stride,offset);
}
inline void bindFramebuffer(GLenum t,GLuint id){
 bool const draw=t!=GL_READ_FRAMEBUFFER,read=t!=GL_DRAW_FRAMEBUFFER;
 bool const a=draw&&s.drawFbo.set(id),b=read&&s.readFbo.set(id);
 if(a||b)::glBindFramebuffer(t,id);
}
inline void deleteFramebuffers(GLsizei n,GLuint const*ids){
 ::glDeleteFramebuffers(n,ids);
 Known<GLuint>*const bound[]={&s.drawFbo,&s.readFbo};
 for(GLsizei i=0;i<n;i++)if(ids[i])for(auto*f:bound)if(f->known&&f->v==ids[i])f->v=0;
}
inline void pixelStore(GLenum k,GLint v){for(auto&f:s.store)if(f.name==k&&!f.value.set(v))return;::glPixelStorei(k,v);}
inline void readBuffer(GLenum b){
 if(!(s.readFbo.known&&s.readFbo.v))s.surface[4].value={}; // default framebuffer, or not known which
 ::glReadBuffer(b);
}

inline void getIntegerv(GLenum k,GLint*out){
 auto one=[&](Known<GLuint>&f){if(!f.known){GLint v=0;::glGetIntegerv(k,&v);f.set(GLuint(v));}*out=GLint(f.v);};
 auto rect=[&](Known<Rect>&f){if(!f.known){Rect r;::glGetIntegerv(k,r.a);f.set(r);}memcpy(out,f.v.a,sizeof(Rect));};
 int const u=unit();
 switch(k){
  case GL_DEPTH_FUNC:if(s.depthFunc.known){*out=GLint(s.depthFunc.v);return;}break;
  case GL_VIEWPORT:rect(s.viewport);return;
  case GL_SCISSOR_BOX:rect(s.scissor);return;
  case GL_CURRENT_PROGRAM:{GLuint id;if(swg_program_current(&id)){*out=GLint(id);return;}break;}
  case GL_ACTIVE_TEXTURE:if(!s.unit.known){GLint v=0;::glGetIntegerv(k,&v);s.unit.set(GLuint(v)-GL_TEXTURE0);}*out=GLint(s.unit.v+GL_TEXTURE0);return;
  case GL_VERTEX_ARRAY_BINDING:one(s.vao);return;
  case GL_ARRAY_BUFFER_BINDING:one(s.arrayBuffer);return;
  case GL_PIXEL_UNPACK_BUFFER_BINDING:one(s.unpackBuffer);return;
  case GL_DRAW_FRAMEBUFFER_BINDING:one(s.drawFbo);return;
  case GL_READ_FRAMEBUFFER_BINDING:one(s.readFbo);return;
  case GL_TEXTURE_BINDING_2D:if(u>=0){one(s.texture[u][0]);return;}break;
  case GL_TEXTURE_BINDING_CUBE_MAP:if(u>=0){one(s.texture[u][1]);return;}break;
  case GL_TEXTURE_BINDING_3D:if(u>=0){one(s.texture[u][2]);return;}break;
  case GL_SAMPLER_BINDING:if(u>=0){one(s.sampler[u]);return;}break;
  case GL_BLEND_SRC_RGB:if(s.blendFunc.known){*out=GLint(s.blendFunc.v.a[0]);return;}break;
  case GL_BLEND_DST_RGB:if(s.blendFunc.known){*out=GLint(s.blendFunc.v.a[1]);return;}break;
  case GL_BLEND_SRC_ALPHA:if(s.blendFunc.known){*out=GLint(s.blendFunc.v.a[2]);return;}break;
  case GL_BLEND_DST_ALPHA:if(s.blendFunc.known){*out=GLint(s.blendFunc.v.a[3]);return;}break;
  case GL_BLEND_EQUATION_RGB:if(s.blendEquation.known){*out=s.blendEquation.v.a[0];return;}break;
  case GL_BLEND_EQUATION_ALPHA:if(s.blendEquation.known){*out=s.blendEquation.v.a[1];return;}break;
  default:break;
 }
 for(auto&f:s.store)if(f.name==k){if(!f.value.known){GLint v=0;::glGetIntegerv(k,&v);f.value.set(v);}*out=f.value.v;return;}
 if(s.drawFbo.known&&!s.drawFbo.v&&s.readFbo.known&&!s.readFbo.v)
  for(auto&f:s.surface)if(f.name==k){if(!f.value.known){GLint v=0;::glGetIntegerv(k,&v);f.value.set(v);}*out=f.value.v;return;}
 ::glGetIntegerv(k,out);
}
inline void getFloatv(GLenum k,GLfloat*out){
 if(k==GL_DEPTH_RANGE&&s.depthRange.known){memcpy(out,s.depthRange.v.a,2*sizeof(GLfloat));return;}
 if(k==GL_DEPTH_CLEAR_VALUE&&s.clearDepth.known){*out=s.clearDepth.v;return;}
 ::glGetFloatv(k,out);
}
inline void getBooleanv(GLenum k,GLboolean*out){
 if(k==GL_COLOR_WRITEMASK){
  if(!s.colorMask.known){Mask m;::glGetBooleanv(k,m.a);for(auto&b:m.a)b=b?1:0;s.colorMask.set(m);}
  memcpy(out,s.colorMask.v.a,4);return;
 }
 if(k==GL_DEPTH_WRITEMASK){
  if(!s.depthMask.known){GLboolean b=0;::glGetBooleanv(k,&b);s.depthMask.set(b?1:0);}
  *out=GLboolean(s.depthMask.v);return;
 }
 ::glGetBooleanv(k,out);
}
#if defined(SWG_GL_STATE_VERIFY) && SWG_GL_STATE_VERIFY
struct Verify{unsigned long draws=0,checks=0,bad=0;};
inline Verify verified;
inline void expect(char const*what,int at,long long real,long long shadow){
 ++verified.checks;
 if(real!=shadow&&++verified.bad<=40)std::fprintf(stderr,"SWG WebGL state mismatch %s[%d] gl=%lld shadow=%lld draw=%lu\n",what,at,real,shadow,verified.draws);
}
// Verify builds only: every other block of 16 presented frames sends all state for every draw, as before this layer.
// With the game clock frozen, both kinds of frame must be identical.
extern "C" bool swg_program_resend;
inline unsigned frame=0;
inline void newFrame(GLuint vao){
 bool const was=swg_program_resend;swg_program_resend=(++frame>>4)&1;
 if(was!=swg_program_resend){forget();if(!swg_program_resend)mainVertexArray(vao);std::fprintf(stderr,"SWG WebGL state mode frame=%u resend=%d\n",frame,int(swg_program_resend));}
}
inline void beforeDraw(){if(swg_program_resend)forget();}
inline void verify(){
 auto get=[](GLenum k){GLint v=0;::glGetIntegerv(k,&v);return v;};
 if(++verified.draws%SWG_GL_STATE_VERIFY)return;
 GLint four[4];GLfloat f[4];GLboolean b[4];
 if(s.viewport.known){::glGetIntegerv(GL_VIEWPORT,four);for(int i=0;i<4;i++)expect("viewport",i,four[i],s.viewport.v.a[i]);}
 if(s.scissor.known){::glGetIntegerv(GL_SCISSOR_BOX,four);for(int i=0;i<4;i++)expect("scissor",i,four[i],s.scissor.v.a[i]);}
 if(s.colorMask.known){::glGetBooleanv(GL_COLOR_WRITEMASK,b);for(int i=0;i<4;i++)expect("colorMask",i,!!b[i],s.colorMask.v.a[i]);}
 if(s.depthMask.known){::glGetBooleanv(GL_DEPTH_WRITEMASK,b);expect("depthMask",0,!!b[0],s.depthMask.v);}
 if(s.depthFunc.known)expect("depthFunc",0,get(GL_DEPTH_FUNC),s.depthFunc.v);
 if(s.cullFace.known)expect("cullFace",0,get(GL_CULL_FACE_MODE),s.cullFace.v);
 if(s.frontFace.known)expect("frontFace",0,get(GL_FRONT_FACE),s.frontFace.v);
 if(s.stencilMask.known)expect("stencilMask",0,GLuint(get(GL_STENCIL_WRITEMASK)),s.stencilMask.v);
 if(s.depthRange.known){::glGetFloatv(GL_DEPTH_RANGE,f);for(int i=0;i<2;i++)expect("depthRange e6",i,(long long)(f[i]*1e6f),(long long)(s.depthRange.v.a[i]*1e6f));}
 if(s.polygonOffset.known){::glGetFloatv(GL_POLYGON_OFFSET_FACTOR,f);::glGetFloatv(GL_POLYGON_OFFSET_UNITS,f+1);for(int i=0;i<2;i++)expect("polygonOffset e3",i,(long long)(f[i]*1e3f),(long long)(s.polygonOffset.v.a[i]*1e3f));}
 if(s.blendFunc.known){GLenum const k[]={GL_BLEND_SRC_RGB,GL_BLEND_DST_RGB,GL_BLEND_SRC_ALPHA,GL_BLEND_DST_ALPHA};for(int i=0;i<4;i++)expect("blendFunc",i,get(k[i]),s.blendFunc.v.a[i]);}
 if(s.blendEquation.known){expect("blendEquation",0,get(GL_BLEND_EQUATION_RGB),s.blendEquation.v.a[0]);expect("blendEquation",1,get(GL_BLEND_EQUATION_ALPHA),s.blendEquation.v.a[1]);}
 for(auto&c:s.caps)if(c.on.known)expect("cap",int(c.name),!!::glIsEnabled(c.name),c.on.v);
 if(s.arrayBuffer.known)expect("arrayBuffer",0,get(GL_ARRAY_BUFFER_BINDING),s.arrayBuffer.v);
 if(s.unpackBuffer.known)expect("unpackBuffer",0,get(GL_PIXEL_UNPACK_BUFFER_BINDING),s.unpackBuffer.v);
 if(s.vao.known)expect("vao",0,get(GL_VERTEX_ARRAY_BINDING),s.vao.v);
 if(s.drawFbo.known)expect("drawFbo",0,get(GL_DRAW_FRAMEBUFFER_BINDING),s.drawFbo.v);
 if(s.readFbo.known)expect("readFbo",0,get(GL_READ_FRAMEBUFFER_BINDING),s.readFbo.v);
 for(auto&x:s.store)if(x.value.known)expect("pixelStore",int(x.name),get(x.name),x.value.v);
 if(s.drawFbo.known&&!s.drawFbo.v&&s.readFbo.known&&!s.readFbo.v)for(auto&x:s.surface)if(x.value.known)expect("surface",int(x.name),get(x.name),x.value.v);
 GLuint id;if(swg_program_current(&id))expect("program",0,get(GL_CURRENT_PROGRAM),id);
 GLint const active=get(GL_ACTIVE_TEXTURE);
 if(s.unit.known)expect("unit",0,active-GL_TEXTURE0,s.unit.v);
 GLenum const kinds[]={GL_TEXTURE_BINDING_2D,GL_TEXTURE_BINDING_CUBE_MAP,GL_TEXTURE_BINDING_3D};
 for(int u=0;u<Units;u++){
  ::glActiveTexture(GL_TEXTURE0+u);
  for(int k=0;k<3;k++)if(s.texture[u][k].known)expect("texture",u*10+k,get(kinds[k]),s.texture[u][k].v);
  if(s.sampler[u].known)expect("sampler",u,get(GL_SAMPLER_BINDING),s.sampler[u].v);
 }
 ::glActiveTexture(GLenum(active));
 if(mainBound()){
  if(s.elementBuffer.known)expect("elementBuffer",0,get(GL_ELEMENT_ARRAY_BUFFER_BINDING),s.elementBuffer.v);
  for(int i=0;i<Attributes;i++){
   auto a=[i](GLenum k){GLint v=0;::glGetVertexAttribiv(i,k,&v);return v;};
   if(s.enabled[i].known)expect("attrib enabled",i,!!a(GL_VERTEX_ATTRIB_ARRAY_ENABLED),s.enabled[i].v);
   if(s.pointer[i].known){
    auto const&p=s.pointer[i].v;void*at=nullptr;::glGetVertexAttribPointerv(i,GL_VERTEX_ATTRIB_ARRAY_POINTER,&at);
    expect("attrib buffer",i,a(GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING),p.buffer);expect("attrib size",i,a(GL_VERTEX_ATTRIB_ARRAY_SIZE),p.size);
    expect("attrib type",i,a(GL_VERTEX_ATTRIB_ARRAY_TYPE),p.type);expect("attrib norm",i,!!a(GL_VERTEX_ATTRIB_ARRAY_NORMALIZED),p.normalized);
    expect("attrib stride",i,a(GL_VERTEX_ATTRIB_ARRAY_STRIDE),p.stride);expect("attrib offset",i,(long long)GLuint(reinterpret_cast<size_t>(at)),p.offset);
   }
   if(s.constant[i].known){::glGetVertexAttribfv(i,GL_CURRENT_VERTEX_ATTRIB,f);for(int j=0;j<4;j++)expect("attrib constant",i*10+j,(long long)(f[j]*1e3f),(long long)(s.constant[i].v.a[j]*1e3f));}
  }
 }
 if(verified.draws/SWG_GL_STATE_VERIFY%500==0)std::fprintf(stderr,"SWG WebGL state verify draws=%lu checks=%lu mismatches=%lu\n",verified.draws,verified.checks,verified.bad);
}
#else
inline void newFrame(GLuint){}
inline void beforeDraw(){}
inline void verify(){}
#endif
inline void drawArrays(GLenum m,GLint a,GLsizei n){verify();::glDrawArrays(m,a,n);}
inline void drawElements(GLenum m,GLsizei n,GLenum t,void const*p){verify();::glDrawElements(m,n,t,p);}
inline void drawElementsInstanced(GLenum m,GLsizei n,GLenum t,void const*p,GLsizei k){verify();::glDrawElementsInstanced(m,n,t,p,k);}
inline void useProgram(GLuint id){swg_program_use(id);}
inline void clearTargets(GLbitfield m){::glClear(m);}
inline void deleteProgram(GLuint id){::glDeleteProgram(id);swg_program_deleted(id);}
}}
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
// Keep the cache in front of the page-thread wrappers used above.
#undef glEnable
#undef glDisable
#undef glIsEnabled
#undef glViewport
#undef glScissor
#undef glColorMask
#undef glDepthMask
#undef glDepthFunc
#undef glCullFace
#undef glFrontFace
#undef glStencilMask
#undef glClearStencil
#undef glClearDepthf
#undef glClearColor
#undef glDepthRangef
#undef glPolygonOffset
#undef glBlendFunc
#undef glBlendFuncSeparate
#undef glBlendEquation
#undef glBlendEquationSeparate
#undef glActiveTexture
#undef glBindTexture
#undef glDeleteTextures
#undef glBindSampler
#undef glDeleteSamplers
#undef glBindBuffer
#undef glDeleteBuffers
#undef glBindVertexArray
#undef glDeleteVertexArrays
#undef glEnableVertexAttribArray
#undef glDisableVertexAttribArray
#undef glVertexAttrib4f
#undef glVertexAttribPointer
#undef glBindFramebuffer
#undef glDeleteFramebuffers
#undef glPixelStorei
#undef glReadBuffer
#undef glGetFloatv
#undef glGetIntegerv
#undef glGetBooleanv
#undef glDrawArrays
#undef glDrawElements
#undef glUseProgram
#undef glClear
#undef glDrawElementsInstanced
#undef glDeleteProgram
#endif
#define glEnable Web::GlState::enable
#define glDisable Web::GlState::disable
#define glIsEnabled Web::GlState::isEnabled
#define glViewport Web::GlState::viewport
#define glScissor Web::GlState::scissor
#define glColorMask Web::GlState::colorMask
#define glDepthMask Web::GlState::depthMask
#define glDepthFunc Web::GlState::depthFunc
#define glCullFace Web::GlState::cullFace
#define glFrontFace Web::GlState::frontFace
#define glStencilMask Web::GlState::stencilMask
#define glClearStencil Web::GlState::clearStencil
#define glClearDepthf Web::GlState::clearDepth
#define glClearColor Web::GlState::clearColor
#define glDepthRangef Web::GlState::depthRange
#define glPolygonOffset Web::GlState::polygonOffset
#define glBlendFunc Web::GlState::blendFunc
#define glBlendFuncSeparate Web::GlState::blendFuncSeparate
#define glBlendEquation Web::GlState::blendEquation
#define glBlendEquationSeparate Web::GlState::blendEquationSeparate
#define glActiveTexture Web::GlState::activeTexture
#define glBindTexture Web::GlState::bindTexture
#define glDeleteTextures Web::GlState::deleteTextures
#define glBindSampler Web::GlState::bindSampler
#define glDeleteSamplers Web::GlState::deleteSamplers
#define glBindBuffer Web::GlState::bindBuffer
#define glDeleteBuffers Web::GlState::deleteBuffers
#define glBindVertexArray Web::GlState::bindVertexArray
#define glDeleteVertexArrays Web::GlState::deleteVertexArrays
#define glEnableVertexAttribArray Web::GlState::enableAttrib
#define glDisableVertexAttribArray Web::GlState::disableAttrib
#define glVertexAttrib4f Web::GlState::attrib4f
#define glVertexAttribPointer Web::GlState::attribPointer
#define glBindFramebuffer Web::GlState::bindFramebuffer
#define glDeleteFramebuffers Web::GlState::deleteFramebuffers
#define glPixelStorei Web::GlState::pixelStore
#define glReadBuffer Web::GlState::readBuffer
#define glGetFloatv Web::GlState::getFloatv
#define glGetIntegerv Web::GlState::getIntegerv
#define glGetBooleanv Web::GlState::getBooleanv
#define glDrawArrays Web::GlState::drawArrays
#define glDrawElements Web::GlState::drawElements
#define glUseProgram Web::GlState::useProgram
#define glClear Web::GlState::clearTargets
#define glDrawElementsInstanced Web::GlState::drawElementsInstanced
#define glDeleteProgram Web::GlState::deleteProgram
#else
namespace Web { namespace GlState {
struct Pointer{GLuint buffer;GLint size;GLenum type;GLuint normalized;GLsizei stride;GLuint offset;};
inline void forget(){}
inline void newFrame(GLuint){}
inline void beforeDraw(){}
inline void mainVertexArray(GLuint){}
inline bool textureBound(int,GLenum,GLuint){return false;}
inline bool pointerIs(int,Pointer const&){return false;}
}}
#endif
