// Draws a run of identical objects (same mesh, material and pass, one opacity) with one GL call. Off unless
// [ClientGraphics] mergeObjects is set; ShaderPrimitiveSorter finds the runs among neighbours of its sorted list.
//
// - What depends on the object's place (vertex c0..c6, c40, c41 and pixel c0, a copy of c41) is computed by the functions
//   that compute it for a single object, and read per copy from a uniform block.
// - The lamps an object takes, and their order, also depend on its place. A run is cut where the lamp registers change,
//   so every copy has exactly the lamps it would have alone.
// - Copies are drawn in the order given, which GL keeps within one call, so depth ties resolve as before.
// - Objects are drawn one by one, as without this file, when the program has no variant or indices need rebasing.
// - Afterwards the registers hold what the last object of the run would have left there.
extern "C" bool swgWebDrawInstances(Transform const*const*transforms,Vector const*const*scales,int count);
namespace Web { namespace Instances {
enum{Registers=SWG_INSTANCE_REGISTERS,Max=SWG_INSTANCE_MAX,BlockBytes=Registers*Max*16,Align=256}; // 256: the largest alignment WebGL2 allows
enum{RingBytes=1<<20};
static GLuint ring=0;static int ringAt=RingBytes;
void forgetBuffer(){if(ring&&!g.lost&&g.handle)glDeleteBuffers(1,&ring);ring=0;ringAt=RingBytes;}
static float block[Max*Registers][4];
static int count=0;
static unsigned long statRuns=0,statObjects=0,statDraws=0;
static void object(Transform const&t,Vector const&v){
 setTransform(g.model,t,v.x,v.y,v.z);setTransform(g.rigidModel,t);updateMatrices();
}
// The registers lightData() writes, without the two that are read per copy.
struct Lamps {
 float a[24][4],b[2][4],c[4][4];
 void take(){memcpy(a,g.vs+16,sizeof a);memcpy(b,g.vs+42,sizeof b);memcpy(c,g.vs+60,sizeof c);}
 bool same(Lamps const&o)const{return !memcmp(this,&o,sizeof o);}
};
static void keep(int i){
 float(*out)[4]=block+i*Registers;
 memcpy(out,g.vs,7*16);memcpy(out+7,g.vs+40,2*16);
}
static int issueRun(GLenum mode,int n,void const*at){
 if(!ready){glDrawElements(mode,n,GL_UNSIGNED_SHORT,at);return 1;}
 int const bytes=count*Registers*16;
 if(!ring)glGenBuffers(1,&ring);
 glBindBuffer(GL_UNIFORM_BUFFER,ring);
 if(!streamRing()){ // see Buffers.inc: writing into a buffer in use is dear here, so every run replaces the content
  glBufferData(GL_UNIFORM_BUFFER,BlockBytes,block,GL_STREAM_DRAW);
  glBindBufferRange(GL_UNIFORM_BUFFER,0,ring,0,BlockBytes);
 }else{
  // The block is always bound whole; only the used part is written.
  if(ringAt+BlockBytes>RingBytes){glBufferData(GL_UNIFORM_BUFFER,RingBytes,nullptr,GL_STREAM_DRAW);ringAt=0;}
  glBufferSubData(GL_UNIFORM_BUFFER,ringAt,bytes,block);
  glBindBufferRange(GL_UNIFORM_BUFFER,0,ring,ringAt,BlockBytes);
  ringAt+=(bytes+Align-1)/Align*Align;
 }
 glDrawElementsInstanced(mode,n,GL_UNSIGNED_SHORT,at,count);
 return count;
}
static void run(Transform const*const*t,Vector const*const*s,int n){
 bool const scale=g.shader&&g.shader->s&&g.shader->s->obeysLightScale(),baked=g.shader&&g.shader->s&&g.shader->s->containsPrecalculatedVertexLighting();
 int limit=Max; // 1 once the program turns out to have no variant
 statObjects+=n;
 while(n>0){
  Lamps first,next;
  count=0;
  while(count<n&&count<limit){
   object(*t[count],*s[count]);lightData(scale,baked);
   if(!count)first.take();else{next.take();if(!first.same(next))break;}
   keep(count++);
  }
  object(*t[0],*s[0]);
  drawn=0;ready=false;if(count>1)issue=issueRun;
  indexed(GL_TRIANGLES);
  issue=nullptr;
  int const done=count>1&&drawn>1?drawn:1;
  if(count>1&&done==1)limit=1;
  ++statDraws;
  t+=done;s+=done;n-=done;
 }
 object(*t[-1],*s[-1]);lightData(scale,baked);
 ++statRuns;
}
}}
// Lights, opacity, shader pass, vertex and index buffer are already set, as for one object.
extern "C" bool swgWebDrawInstances(Transform const*const*transforms,Vector const*const*scales,int count){
 if(count<1||!transforms||!scales)return false;
 Web::Instances::run(transforms,scales,count);
 return true;
}
// For the frame recorder: runs found, objects in them, draws they became.
extern "C" void swgWebInstanceCounts(unsigned long*runs,unsigned long*objects,unsigned long*draws){
 *runs=Web::Instances::statRuns;*objects=Web::Instances::statObjects;*draws=Web::Instances::statDraws;
 Web::Instances::statRuns=Web::Instances::statObjects=Web::Instances::statDraws=0;
}
