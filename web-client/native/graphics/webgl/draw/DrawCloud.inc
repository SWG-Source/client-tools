// Called after original shader and sampler setup, before the original draw.
// No new scene objects, texture samples, transforms, projection or profile keys.
namespace ClipCloud {
static bool enabled;
static int issued;
static bool render(GLenum mode,int base,Index const*ix,int n){
 if(!enabled||g.target||mode!=GL_TRIANGLES||base!=0||n!=CEdge::Input||g.streams[1])return false;
 auto*b=g.streams[0];
 if(!b||!b->bytes||b->dynamic||b->count!=CEdge::Vertices||b->sz!=52||
 b->d.offsetPosition!=0||b->d.offsetNormal!=12||b->d.offsetColor0!=24||
 b->sets!=2||b->dims[0]!=2||b->dims[1]!=4||b->d.offsetTextureCoordinateSet[0]!=28||b->d.offsetTextureCoordinateSet[1]!=36)return false;
 CEdge::Endpoint e[CEdge::Vertices];
 for(int i=0;i<CEdge::Vertices;i++){
  auto*p=b->bytes+i*b->sz;float l[3],t[4];
  memcpy(l,p+12,12);memcpy(t,p+36,16);
  if(l[0]!=0||l[1]!=1||l[2]!=0||t[0]!=1||t[1]!=0||t[2]!=0||t[3]!=1)return false;
  memcpy(&e[i],p,12);memcpy(&e[i].u,p+28,8);
 }
 static CEdge::Result clipped;
 if(!CEdge::split(clipped,e,ix,g.vs[2],g.vs[3]))return false;
 // Only the immutable input normal and tangent are retained verbatim. The
 // original shader has no use for vertex colors or UV7, validated at link.
 GLuint vao=0,vbo=0;GLint previous=0;glGetIntegerv(GL_ARRAY_BUFFER_BINDING,&previous);
 GLint layout=0;glGetIntegerv(GL_VERTEX_ARRAY_BINDING,&layout);   // the draw goes on with it when the cloud cannot be split
 glGenVertexArrays(1,&vao);glGenBuffers(1,&vbo);
 bool rendered=false;
 if(vao&&vbo){
  glBindVertexArray(vao);glBindBuffer(GL_ARRAY_BUFFER,vbo);
  glBufferData(GL_ARRAY_BUFFER,clipped.n*sizeof(CEdge::Pair),clipped.vertices,GL_STREAM_DRAW);
  auto a=[](int slot,int size,size_t position){
    glEnableVertexAttribArray(slot);glVertexAttribPointer(slot,size,GL_FLOAT,GL_FALSE,sizeof(CEdge::Pair),reinterpret_cast<void const*>(position));};
  a(0,3,0);a(3,4,20);a(4,2,12);a(11,2,36);
  a(1,3,44);a(5,4,56);
  if(glCheck("cloud near split setup")){
   glDrawArrays(GL_TRIANGLES,0,clipped.n);rendered=true;issued=clipped.n;
  }
  glBindBuffer(GL_ARRAY_BUFFER,GLuint(previous));glBindVertexArray(GLuint(layout));
 }
 if(vao)glDeleteVertexArrays(1,&vao);if(vbo)glDeleteBuffers(1,&vbo);
 return rendered;
}
}
