// One depth atlas per client. The lighting pass owns the surrounding GL state
// guard, including the draw/read framebuffers and texture unit zero.
namespace Web { namespace ShadowAtlas {
struct State {
 GLuint program=0,vao=0,fbo=0,depth=0;
 GLint model=-1,light=-1;
 int size=0;
 bool failed=false;
};
static State s;

static void release(bool lost){
 if(!lost){
  if(s.fbo)glDeleteFramebuffers(1,&s.fbo);
  if(s.depth)glDeleteTextures(1,&s.depth);
  if(s.vao)glDeleteVertexArrays(1,&s.vao);
  if(s.program)glDeleteProgram(s.program);
 }
 s=State{};
}

static bool create(int size){
 static char const vertex[]=R"GLSL(#version 300 es
precision highp float;
layout(location=0) in vec3 position;
uniform vec4 modelRows[3];
uniform vec4 lightRows[4];
void main(){
 vec4 p=vec4(position,1.0);
 vec3 world=vec3(dot(modelRows[0],p),dot(modelRows[1],p),dot(modelRows[2],p));
 // The light matrix uses row vectors. Keep Y increasing from the bottom
 // of the tile and convert the native clip depth to GLES clip depth.
 vec4 clip=world.x*lightRows[0]+world.y*lightRows[1]+world.z*lightRows[2]+lightRows[3];
 gl_Position=vec4(clip.xy,2.0*clip.z-clip.w,clip.w);
}
)GLSL";
 static char const fragment[]=R"GLSL(#version 300 es
precision highp float;
void main(){}
)GLSL";
 glDrain("shadow atlas (earlier)");
 GLint limit=0;
 glGetIntegerv(GL_MAX_TEXTURE_SIZE,&limit);
 if(size>limit)return false;
 s.program=Lighting::link(vertex,fragment,"shadow atlas");
 if(!s.program)return false;
 s.model=glGetUniformLocation(s.program,"modelRows[0]");
 s.light=glGetUniformLocation(s.program,"lightRows[0]");
 if(s.model<0||s.light<0)return false;
 glGenVertexArrays(1,&s.vao);
 glGenFramebuffers(1,&s.fbo);
 glGenTextures(1,&s.depth);
 if(!s.vao||!s.fbo||!s.depth)return false;
 glBindVertexArray(s.vao);
 glEnableVertexAttribArray(0);
 glBindTexture(GL_TEXTURE_2D,s.depth);
 glTexStorage2D(GL_TEXTURE_2D,1,GL_DEPTH_COMPONENT24,size,size);
 glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
 glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
 glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
 glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
 glBindFramebuffer(GL_FRAMEBUFFER,s.fbo);
 glFramebufferTexture2D(GL_FRAMEBUFFER,GL_DEPTH_ATTACHMENT,GL_TEXTURE_2D,s.depth,0);
 GLenum const none=GL_NONE;
 glDrawBuffers(1,&none);
 glReadBuffer(GL_NONE);
 bool const complete=glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE;
 return glCheckAlways("shadow atlas storage")&&complete;
}

static bool ready(Buffer const&v,Buffer&i){
 if(v.dynamic||i.dynamic||!v.ready||!i.ready||v.locked||i.locked||v.empty||i.empty||
    !v.name()||!i.name()||v.count<3||i.count<3||i.count%3||v.d.offsetPosition<0||
    v.d.offsetOoz>=0||int(v.d.offsetPosition)+12>v.sz)return false;
 // Use the same cached range as the material draw. WebGL reserves 0xffff
 // for primitive restart. Leave meshes requiring a remap on the normal path.
 if(!i.rangeKnown){
  if(!i.bytes)return false;
  indexRange(reinterpret_cast<Index const*>(i.bytes),i.count,i.lowest,i.highest);
  i.rangeKnown=true;
 }
 return i.highest!=0xffff && i.highest<v.count;
}

static GLuint draw(WebLighting::Frame const&frame,WebLighting::Caster const*casters,size_t count){
 int const size=frame.atlasSize;
 if(!g.handle||g.lost||!g.scene||!casters||!count||size<2||(size&1))return 0;
 if(s.size!=size){
  release(false);
  if(!create(size)){
   release(false);
   s.failed=true;
   std::fprintf(stderr,"SWG WebGL: %d pixel shadow atlas unavailable\n",size);
  }
  s.size=size;
 }
 if(s.failed)return 0;
 Buffer::sendChanges();
 glBindFramebuffer(GL_FRAMEBUFFER,s.fbo);
 glBindVertexArray(s.vao);
 glUseProgram(s.program);
 glDisable(GL_SCISSOR_TEST);
 glDisable(GL_CULL_FACE);
 glDisable(GL_POLYGON_OFFSET_FILL);
 glDisable(GL_STENCIL_TEST);
 glColorMask(GL_FALSE,GL_FALSE,GL_FALSE,GL_FALSE);
 glEnable(GL_DEPTH_TEST);
 glDepthMask(GL_TRUE);
 glDepthFunc(GL_LESS);
 glDepthRangef(0.f,1.f);
 glClearDepthf(1.f);
 glClear(GL_DEPTH_BUFFER_BIT);
 int const tile=size/2;
 GLuint vertices=0,indices=0;
 bool drawn=false;
 for(unsigned c=0;c<4;++c){
  glViewport((c&1)*tile,(c>>1)*tile,tile,tile);
  glUniform4fv(s.light,4,frame.cascade[c][0]);
  for(size_t k=0;k<count;++k){
   WebLighting::Caster const&caster=casters[k];
   if(!(caster.mask&(1u<<c))||!caster.vertices||!caster.indices)continue;
   Buffer const*v=Direct3d9::vertex(*caster.vertices);
   Buffer*i=Direct3d9::index(*caster.indices);
   if(!v||!i||!ready(*v,*i))continue;
   if(vertices!=v->name()){
    vertices=v->name();
    glBindBuffer(GL_ARRAY_BUFFER,vertices);
    glVertexAttribPointer(0,3,GL_FLOAT,GL_FALSE,v->sz,
                          reinterpret_cast<void const*>(size_t(v->offset()+v->d.offsetPosition)));
   }
   if(indices!=i->name()){
    indices=i->name();
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,indices);
   }
   glUniform4fv(s.model,3,caster.rows[0]);
   glDrawElements(GL_TRIANGLES,i->count,GL_UNSIGNED_SHORT,reinterpret_cast<void const*>(size_t(i->offset())));
   record(GL_TRIANGLES,i->count);
   drawn=true;
  }
 }
 return glCheck("shadow atlas draw")&&drawn?s.depth:0;
}
}}
