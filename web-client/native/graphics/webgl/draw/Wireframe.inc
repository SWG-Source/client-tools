// WebGL2 has no polygon line mode. Expand triangles to edge pairs using
// the active vertex layout and shader. Lines retain depth testing, but
// have no triangle facing, so this is an edge view including back faces.
namespace Wireframe {
static bool enabled(GLenum mode){
 if(!g.wire||(mode!=GL_TRIANGLES&&mode!=GL_TRIANGLE_STRIP&&mode!=GL_TRIANGLE_FAN))return false;
 // Keep pretransformed text and UI readable over the wire view.
 for(auto *b:g.streams)if(b&&b->d.offsetPosition>=0)return b->d.offsetOoz<0;
 return false;
}

using Issue=int (*)(GLenum,int,void const*);
// The ushort path also supports the renderer's instanced draw callback.
// Use uint for sequential vertices and rebased draws (including index
// 65535, which would otherwise restart an unsigned short primitive).
template<class Word>
static int edges(GLenum mode,Index const*src,int n,int start,bool quads,Issue run){
 // Bounded staging on the render thread. Never allocate per triangle or
 // split one across uploads. g.remap already follows the context lifetime.
 enum {Capacity=4096*6};
 static Word batch[Capacity];
 if(!g.remap)glGenBuffers(1,&g.remap);
 if(!g.remap){fail("wireframe","no index buffer");return 1;}
 glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,g.remap);
 int used=0,copies=1;
 auto flush=[&](){
  if(!used)return;
  glBufferData(GL_ELEMENT_ARRAY_BUFFER,used*sizeof(Word),batch,GL_STREAM_DRAW);
  if(run)copies=run(GL_LINES,used,nullptr);
  else glDrawElements(GL_LINES,used,sizeof(Word)==2?GL_UNSIGNED_SHORT:GL_UNSIGNED_INT,nullptr);
  record(GL_LINES,used,copies);
  used=0;
 };
 auto triangle=[&](Word a,Word b,Word c){
  // Degenerate strip connectors would otherwise draw long spurious lines.
  if(a==b||b==c||c==a)return;
  if(used+6>Capacity)flush();
  batch[used++]=a;batch[used++]=b;
  batch[used++]=b;batch[used++]=c;
  batch[used++]=c;batch[used++]=a;
 };
 auto index=[&](int j){return Word((src?int(src[j]):j)+start);};
 if(quads){
  for(int j=0;j<=n-4;j+=4){
   triangle(index(j),index(j+1),index(j+2));
   triangle(index(j),index(j+2),index(j+3));
  }
 }else if(mode==GL_TRIANGLES){
  for(int j=0;j<=n-3;j+=3)triangle(index(j),index(j+1),index(j+2));
 }else{
  for(int j=2;j<n;++j)triangle(index(mode==GL_TRIANGLE_FAN?0:j-2),index(j-1),index(j));
 }
 flush();
 return copies;
}
}
