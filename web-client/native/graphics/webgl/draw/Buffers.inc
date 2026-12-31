// Matches Direct3d9_VertexBufferDescriptorMap order. All streams use byte
// offsets. Index objects must never be bound as ARRAY_BUFFER in WebGL2.
#include <algorithm>
#include "sharedFoundation/ConfigFile.h"
#include "Stream.inc"
#include "VertexLayouts.h"
#include "BodyMark.inc"
namespace Web {
// R5-EFFECTS-08: GL names of deleted streaming vertex buffers, for the next one. Every emitter, trail and small panel owns such
// a buffer for its short life; its first unlock replaces the whole content (glBufferData), so nothing of the old one is seen.
struct SpareNames {
 enum {Most=256};GLuint names[Most];int count=0;
 static bool on(){static bool const v=ConfigFile::getKeyBool("ClientGraphics","reuseStreamBuffers",true);return v;}
 bool give(GLuint id){if(count>=Most||!on())return false;names[count++]=id;return true;}
 GLuint take(){return count?names[--count]:0;}
};
static SpareNames s_spareNames;
struct Bend;static void dropBend(Bend*);
static std::vector<Buffer*> youngBuffers; // unchanging ones since the card last said that all was well (Room.inc)
namespace Room{static void forget(Buffer*);}
// Off: every dynamic buffer has storage of its own again, and SpareNames above reuses the names. With the ring on nothing
// takes spare names, so none are kept. The names of the ring itself belong to vertexStream and indexStream: they never
// become a Buffer's id, so they cannot get into the spare list or be deleted by a Buffer.
//
// Default off since J7g15. The ring writes small pieces into a large buffer that the card is still reading. The browser's
// back ends do much more than that (ANGLE source, December 2026):
//  - Metal (all Macs): every write makes a new buffer and copies all the rest, 16 MiB each time (BufferMtl.mm,
//    putDataInNewBufferAndStartUsingNewBuffer); after a write to the index ring the whole ring is searched for 0xffff.
//  - Direct3D 11 (Windows): the first draw after a write copies the whole buffer (Buffer11.cpp, updateBufferStorage).
// On NVIDIA's OpenGL it was slower as well (tests/ring-page: 1,000 writes 5.9 ms, separate buffers 2.4 ms).
static bool streamRing(){static bool const v=ConfigFile::getKeyBool("ClientGraphics","streamRing",false);return v;}
// Rule: a buffer above 64 KB does not get many small writes in a frame (tests/small-writes counts them). A browser may copy
// the whole buffer for each write while the card still reads it (Metal, see above). Moving over the ground changes a page of
// about 2 MB many times in a frame. The changed parts are now collected until the next draw, go to the card in one small
// buffer and are copied into the pages there: ANGLE copies just those bytes and makes no new page (BufferMtl.mm, copySubData).
// One write from the first to the last change was tried and is slower on NVIDIA (tests/page-writes: 18 ms instead of 4).
struct Buffer;struct Change{Buffer*to;size_t at,from,size;};
static std::vector<Change> s_changes;static std::vector<unsigned char> s_changed;static GLuint s_changeBuffer;
static bool joinWrites(){static bool const v=ConfigFile::getKeyBool("ClientGraphics","joinBufferWrites",false);return v;}
struct Buffer {
 VertexBufferDescriptor d;
 uint8 dims[8]={};
 int sets=0,sz=0,count=0,locked=0,capacity=0;
 unsigned char *bytes=nullptr;
 GLuint id=0; // own storage; dynamic data lives in slice instead, unless it is too large for the stream or a character part
 Slice slice;
 GLenum target;
 bool dynamic=false,readOnly=false,ready=false;
 bool rangeKnown=false;Index lowest=0,highest=0; // index buffers: value range of the whole upload
 // Buffers filled by upload() (character parts) keep one GL name and one format for life, so their attribute
 // pointers live in a vertex array of their own. layoutKey: uvMap it was made for; layoutIndices: its index buffer.
 bool own=false;GLuint layout=0,layoutKey=0,layoutIndices=0;int layoutChanges=0;
 Bend*bend=nullptr; // character parts, see Bend.inc
 int waiting=0; // changes in s_changes for this buffer
 GLuint sideLayout=0; // BodyShade.inc: position and normal only, for a character part without an array of its own
 Buffer(VertexBufferFormat const &v,bool dyn,int n):count(n),target(GL_ARRAY_BUFFER),dynamic(dyn){
  auto add=[this](int8 &slot,int k){slot=int8(sz);sz+=4*k;};
  if(v.hasPosition())add(d.offsetPosition,3);
  if(v.isTransformed())add(d.offsetOoz,1);
  if(v.hasNormal())add(d.offsetNormal,3);
  if(v.hasPointSize())add(d.offsetPointSize,1);
  if(v.hasColor0())add(d.offsetColor0,1);
  if(v.hasColor1())add(d.offsetColor1,1);
  sets=v.getNumberOfTextureCoordinateSets();
  if(sets>8||(v.isTransformed()&&!v.hasPosition())){fail("vertex format","invalid descriptor");sz=0;return;}
  for(int i=0;i<sets;i++){dims[i]=uint8(v.getTextureCoordinateSetDimension(i));add(d.offsetTextureCoordinateSet[i],dims[i]);}
  if(sz<4||sz>127){fail("vertex format","stride outside native int8");sz=0;return;}
  d.vertexSize=int8(sz);
 }
 // Unchanging vertices in the format of another buffer.
 Buffer(Buffer const&like,int n):d(like.d),sets(like.sets),sz(like.sz),count(n),target(GL_ARRAY_BUFFER),ready(true),own(true){memcpy(dims,like.dims,sizeof dims);}
 Buffer(bool dyn,int n):sz(2),count(n),target(GL_ELEMENT_ARRAY_BUFFER),dynamic(dyn){}
 // The sorter can destroy a stack vertex buffer between SetStreamSource
 // and DrawIndexedPrimitive. Like D3D, each bound stream owns a reference.
 int references=1;
 int young=-1;bool empty=false; // Room.inc. young: its place in youngBuffers
 void release(){if(--references==0)delete this;}
 ~Buffer(){
  forgetChanges();
  if(young>=0){youngBuffers.back()->young=young;youngBuffers[young]=youngBuffers.back();youngBuffers.pop_back();}
  if(empty)Room::forget(this);
  if(bend)dropBend(bend);
  if(id&&g.handle&&!g.lost){
   if(target==GL_ARRAY_BUFFER&&!dynamic)Layouts::bufferGone(id);
   // A spare name keeps its last content on the card until it is used again: small ones only (256 x 64 KB at most).
   bool const small=size_t(capacity>count?capacity:count)*sz<=65536;
   if(!(!streamRing()&&dynamic&&target==GL_ARRAY_BUFFER&&small&&s_spareNames.give(id)))glDeleteBuffers(1,&id);
  }
  if(layout&&g.handle&&!g.lost)glDeleteVertexArrays(1,&layout);
  if(sideLayout&&g.handle&&!g.lost)glDeleteVertexArrays(1,&sideLayout);
  free(bytes);
 }
 void* lock(int n,bool ro){
  if(locked||!sz||n<1||n>(128*1024*1024)/sz){fail("buffer lock","invalid length or nested lock");return n<1?nullptr:nowhere(size_t(n)*(sz?sz:128));}
  if(ro&&(!ready||n>count)){fail("buffer lock","read before upload");return nowhere(size_t(n)*sz);}
  if(n>capacity){
   auto *p=(unsigned char*)realloc(bytes,size_t(n)*sz);
   if(!p){fail("buffer lock","out of memory");return nowhere(size_t(n)*sz);}
   bytes=p;capacity=n;
  }
  locked=n;readOnly=ro;return bytes;
 }
 void unlock(int n){
  if(!locked||n<0||n>locked){fail("buffer unlock","out of range");return;}
  locked=0;
  if(readOnly)return;
  count=n;ready=false;rangeKnown=false;
  if(!n||!g.handle||g.lost)return;
  PerfBlock::made(bytes,unsigned(n)*sz);
  if(!stream(n))ownStorage(n);
  ready=true;
 }
 void ownStorage(int n){
  forgetChanges(); // all of it goes now
  slice=Slice();
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
  // GL_STATIC_DRAW is also used by generated terrain, characters, water
  // and UI. Only admit the first write inside a named mesh primitive read.
  bool const meshUpload = !id && !dynamic && SwgSharedGpu::readingMesh;
#endif
  if(!id&&dynamic&&target==GL_ARRAY_BUFFER)id=s_spareNames.take();
  if(!id)glGenBuffers(1,&id);
  if(target==GL_ELEMENT_ARRAY_BUFFER)glBindVertexArray(g.vao); // the binding belongs to the bound vertex array
  glBindBuffer(target,id);
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
  if(meshUpload&&id&&(target==GL_ARRAY_BUFFER||target==GL_ELEMENT_ARRAY_BUFFER))SwgSharedGpu::mark(false);
#endif
  glBufferData(target,n*sz,bytes,dynamic?GL_STREAM_DRAW:GL_STATIC_DRAW);
  if(!dynamic&&young<0){cardNew=true;young=int(youngBuffers.size());youngBuffers.push_back(this);}
 }
 Stream&shared()const{return target==GL_ARRAY_BUFFER?vertexStream:indexStream;}
 // Not for character parts: their vertex array holds one name and offset 0 for life.
 bool stream(int n){
  if(!dynamic||own||!streamRing())return false;
  if(target==GL_ELEMENT_ARRAY_BUFFER)glBindVertexArray(g.vao); // the binding belongs to the bound vertex array
  return shared().put(bytes,n*sz,target==GL_ARRAY_BUFFER?4:2,slice);
 }
 bool stale()const{return slice.serial&&!shared().cursor.live(slice);}
 // Storage discarded since the unlock (the stream wrapped before this draw): write the data again.
 void refresh(){if(stale()&&!stream(count))ownStorage(count);}
 GLuint name()const{return slice.serial?shared().storage.id:id;}
 int offset()const{return slice.offset;}
 // Change part of a buffer that owns its storage; the rest keeps its contents on the CPU and the GPU.
 bool update(int first,int n,void const*data){
  if(dynamic||target!=GL_ARRAY_BUFFER||locked||!ready||!id||!data||!inRange(first,n,count)||!g.handle||g.lost)return false;
  size_t const at=size_t(first)*sz,len=size_t(n)*sz;
  memcpy(bytes+at,data,len);
  if(!joinWrites()){glBindBuffer(target,id);glBufferSubData(target,at,len,data);return true;}
  Change const c={this,at,s_changed.size(),len};s_changes.push_back(c);++waiting;
  s_changed.insert(s_changed.end(),(unsigned char const*)data,(unsigned char const*)data+len);
  return true;
 }
 void forgetChanges(){
  if(!waiting)return;
  for(Change&c:s_changes)if(c.to==this)c.to=nullptr;
  waiting=0;
 }
 // Before anything is drawn from any buffer. In the order of the changes: a later one may cover an earlier one.
 static void sendChanges(){
  bool const alive=g.handle&&!g.lost;
  if(s_changes.empty())return;
  if(alive){
   if(!s_changeBuffer)glGenBuffers(1,&s_changeBuffer);
   glBindBuffer(GL_COPY_READ_BUFFER,s_changeBuffer);
   glBufferData(GL_COPY_READ_BUFFER,GLsizeiptr(s_changed.size()),&s_changed[0],GL_STREAM_DRAW);
  }
  for(Change const&c:s_changes)if(c.to){
   c.to->waiting=0;
   if(!alive)continue;
   glBindBuffer(GL_COPY_WRITE_BUFFER,c.to->id);
   glCopyBufferSubData(GL_COPY_READ_BUFFER,GL_COPY_WRITE_BUFFER,GLintptr(c.from),GLintptr(c.at),GLsizeiptr(c.size));
  }
  if(alive){glBindBuffer(GL_COPY_READ_BUFFER,0);glBindBuffer(GL_COPY_WRITE_BUFFER,0);}
  s_changes.clear();s_changed.clear();
 }
 // Finished vertices straight from the caller, no copy kept here. False: the caller uses lock, copy, unlock.
 bool upload(int n,void const*data){
  if(locked||!dynamic||!data||!sz||n<1||n>(128*1024*1024)/sz||!g.handle||g.lost)return false;
  PerfBlock::made(data,unsigned(n)*sz);
  slice=Slice();
  if(!id)glGenBuffers(1,&id);
  glBindBuffer(target,id);
  glBufferData(target,n*sz,data,GL_STREAM_DRAW);
  count=n;rangeKnown=false;own=layoutChanges<=16;ready=true;return true;
 }
};
#include "Bend.inc"
void bindBuffer(Buffer*&slot,Buffer*next){
 if(slot==next)return;
 if(next)++next->references;
 if(slot)slot->release();
 slot=next;
}
namespace Instances { void forgetBuffer(); }
void setCull(GlCullMode mode);
#include "BodyShade.inc"
void clearBuffers(){
 BodyShade::forget();
 Instances::forgetBuffer();
 for(auto &slot:g.streams)bindBuffer(slot,nullptr);
 bindBuffer(g.indices,nullptr);
 // Context lost or closing: the names end with it.
 Buffer::sendChanges();
 if(s_changeBuffer&&g.handle&&!g.lost)glDeleteBuffers(1,&s_changeBuffer);
 s_changeBuffer=0;
 if(s_spareNames.count&&g.handle&&!g.lost)glDeleteBuffers(s_spareNames.count,s_spareNames.names);
 s_spareNames.count=0;
 vertexStream.release(g.lost||!g.handle);indexStream.release(g.lost||!g.handle);
}
// This token is only a grouping hint, never converted back into an address.
static inline int sortToken(void const *v){
 uint64_t p=reinterpret_cast<uintptr_t>(v);
 return static_cast<int>(static_cast<uint32_t>(p^(p>>32)));
}
struct StaticVB final:StaticVertexBufferGraphicsData {
 Buffer& b;
 ~StaticVB()override{b.release();}
 StaticVB(StaticVertexBuffer const&v):b(*new Buffer(v.getFormat(),false,v.getNumberOfVertices())){}
 VertexBufferDescriptor const&getDescriptor()const override{return b.d;}
 int getSortKey()override{return b.dynamic?0:sortToken(this);}
 void*lock(bool r) override{return b.lock(b.count,r);}
 void unlock()override{b.unlock(b.locked);}
};
struct DynamicVB final:DynamicVertexBufferGraphicsData {
 Buffer& b;
 ~DynamicVB()override{b.release();}
 explicit DynamicVB(DynamicVertexBuffer const&v):b(*new Buffer(v.getFormat(),true,0)){}
 VertexBufferDescriptor const&getDescriptor()const override{return b.d;}
 int getSortKey()override{return b.dynamic?0:sortToken(this);}
 void*lock(int n,bool)override{return b.lock(n,false);}
 int getNumberOfLockableDynamicVertices(bool)override{return b.sz?((4<<20)/b.sz):0;}
 void unlock()override{b.unlock(b.locked);}
 void unlock(int n)override{b.unlock(n);}
 bool upload(int n,void const*data)override{return b.upload(n,data);}
 bool bend(DynamicVertexBufferBend const&a)override{return bendAsk(b,a);}
};
struct StaticIB final:StaticIndexBufferGraphicsData {
 Buffer& b;
 ~StaticIB()override{b.release();}
 explicit StaticIB(StaticIndexBuffer const&i):b(*new Buffer(false,i.getNumberOfIndices())){}
 Index*lock(bool r)override{return (Index*)b.lock(b.count,r);}
 void unlock()override{b.unlock(b.locked);}
};
struct DynamicIB final:DynamicIndexBufferGraphicsData {
 Buffer& b;
 ~DynamicIB()override{b.release();}
 DynamicIB():b(*new Buffer(true,0)){}
 Index*lock(int n)override{return (Index*)b.lock(n,false);}
 void unlock()override{b.unlock(b.locked);}
};
struct VectorData final:VertexBufferVectorGraphicsData {
 HardwareVertexBuffer const* streams[2]={};
};
}
// Existing clientGraphics friendship provides typed access to native objects.
class Direct3d9 {
public:
 // Loads a texture file once more and throws the object away; its data goes where Gl08TextureData::copy says.
 static void readAgain(char const*name){TemporaryCrcString const crc(name,true);delete new Texture(crc);}
 static void readAgain(char const*name,void(*take)(void*,Texture&),void*to){TemporaryCrcString const crc(name,true);Texture*const t=new Texture(crc);take(to,*t);delete t;}
 static Web::Buffer *vertex(HardwareVertexBuffer const&v){
  using namespace Web;
  return v.getType()==HardwareVertexBuffer::T_static?
    &static_cast<StaticVB*>(static_cast<StaticVertexBuffer const&>(v).m_graphicsData)->b:
    &static_cast<DynamicVB*>(static_cast<DynamicVertexBuffer const&>(v).m_graphicsData)->b;
 }
 static Web::Buffer *index(StaticIndexBuffer const&i){
  return &static_cast<Web::StaticIB*>(i.m_graphicsData)->b;
 }
 static void setIndexBuffer(HardwareIndexBuffer const&i){
  using namespace Web;
  bindBuffer(g.indices,i.getType()==HardwareIndexBuffer::T_static?
    &static_cast<StaticIB*>(static_cast<StaticIndexBuffer const&>(i).m_graphicsData)->b:
    &static_cast<DynamicIB*>(static_cast<DynamicIndexBuffer const&>(i).m_graphicsData)->b);
 }
 static VertexBufferVectorGraphicsData *makeVector(VertexBufferVector const&v){
  auto *p=new Web::VectorData;
  if(!v.m_vertexBufferList||v.m_vertexBufferList->size()>2){Web::fail("stream vector","exceeds two streams");return p;}
  int k=0;
  for(auto *i:*v.m_vertexBufferList)p->streams[k++]=i;
  return p;
 }
 static void setVector(VertexBufferVector const&v){
  auto *p=static_cast<Web::VectorData*>(v.m_graphicsData);
  for(int i=0;i<2;i++)Web::bindBuffer(Web::g.streams[i],p&&p->streams[i]?vertex(*p->streams[i]):nullptr);
 }
 static StaticShaderGraphicsData *shader(StaticShader const&s){return s.m_graphicsData;}
};
namespace Web {
struct Attr {Buffer *b=nullptr;int offset=0,n=0;bool packed=false;};
void unusedInput(int i){
 if(i==2)glVertexAttrib4f(i,1,1,1,1);
 else glVertexAttrib4f(i,0,0,0,1);
}
// R5-MATS-10: inputs of the main vertex array that read their constant from swg_ahead_constants() instead of having their
// array off (program/LinkAhead.inc says why). fromBuffer describes the shared array only: kept layouts and the arrays of
// character parts pass shared=false and get their own constant pointers when they are made.
#define SWG_INPUT_BUFFER
static unsigned fromBuffer=0;
static void constantPointer(int i,GLuint buffer){
 glEnableVertexAttribArray(i);glBindBuffer(GL_ARRAY_BUFFER,buffer);
 glVertexAttribPointer(i,4,GL_FLOAT,GL_FALSE,0,reinterpret_cast<void const*>(size_t(i==2?16:0)));
 glVertexAttribDivisor(i,SWG_CONSTANT_DIVISOR);
}
void attribute(int i,Attr a,int base,bool shared=true){
 if(shared){
  if(!a.b&&(fromBuffer>>i&1))return; // never input 0: a draw without positions is refused before this
  if(a.b&&(fromBuffer>>i&1)){glVertexAttribDivisor(i,0);fromBuffer&=~(1u<<i);}
 }else if(a.b&&swg_ahead_constants())glVertexAttribDivisor(i,0); // a part's array may have had a constant here
 if(!a.b){
  glDisableVertexAttribArray(i);
  unusedInput(i); // stays set for other vertex arrays
  if(GLuint const buffer=swg_ahead_constants()){constantPointer(i,buffer);if(shared)fromBuffer|=1u<<i;}
  return;
 }
 glEnableVertexAttribArray(i);
 size_t const at=size_t(a.b->offset()+a.offset+base*a.b->sz);
 if(GlState::pointerIs(i,{a.b->name(),a.n,GLenum(a.packed?GL_UNSIGNED_BYTE:GL_FLOAT),a.packed?1u:0u,a.b->sz,GLuint(at)}))return;
 glBindBuffer(GL_ARRAY_BUFFER,a.b->name());
 glVertexAttribPointer(i,a.n,a.packed?GL_UNSIGNED_BYTE:GL_FLOAT,a.packed?GL_TRUE:GL_FALSE,
                       a.b->sz,reinterpret_cast<void const*>(at));
}
int capacity(){
 if(!g.streams[0])return 0;
 int n=g.streams[0]->count;
 for(auto *b:g.streams)if(b){
   if(!b->ready||b->locked)return 0;
   if(b->count<n)n=b->count;
 }
 return n;
}
static bool ownLayouts(){static bool const &on=SwgLive::keep("characterLayouts", ConfigFile::getKeyBool("ClientGraphics","characterLayouts",true));return on;}
// part: set for indexed draws; receives the stream whose own vertex array is bound, or null for the shared one.
bool prepare(int base,GLenum mode,Buffer**part=nullptr){
 if(!g.scene||g.lost||!g.handle)return fail("draw","invalid scene");
 Buffer::sendChanges();
 // Two streams may share the ring, and rewriting one can discard the other.
 for(int i=0;i<2;i++)for(auto *b:g.streams)if(b)b->refresh();
 for(auto *b:g.streams)if(b&&b->stale())b->ownStorage(b->count);
 GlState::beforeDraw();
 Attr a[13]={};int k=0;
 for(auto *b:g.streams)if(b){
  auto &d=b->d;
  if(d.offsetPosition>=0)a[0]={b,d.offsetPosition,d.offsetOoz<0?3:4};
  if(d.offsetNormal>=0)a[1]={b,d.offsetNormal,3};
  if(d.offsetColor0>=0)a[2]={b,d.offsetColor0,4,true};
  if(d.offsetColor1>=0)a[3]={b,d.offsetColor1,4,true};
  if(d.offsetPointSize>=0)a[12]={b,d.offsetPointSize,1};
  for(int i=0;i<b->sets;i++){
    if(k>=8)return fail("draw","too many UVs");
    a[4+k++]={b,d.offsetTextureCoordinateSet[i],b->dims[i]};
  }
 }
 if(!a[0].b)return fail("draw","missing position");
 int map[8]={0,1,2,3,4,5,6,7};
 Buffer*b=g.streams[0];bool const bending=b&&b->bend;
 if(bending)bendBefore(*b,part&&!base&&!g.streams[1]);
 if(!setupShader(a[0].n==4,map,mode==GL_POINTS))return false;
 if(bending){
  Buffer*const from=bendAfter(*b);
  if(from!=b){for(auto&x:a)if(x.b==b)x.b=from;b=from;}
 }
 bool const bent=b!=g.streams[0];
 if(part&&b&&b->own&&!g.streams[1]&&!base&&ownLayouts()){
  GLuint key=1;for(int j:map){if(j<0||j>=8)return fail("draw","UV outside stream");key=key<<3|GLuint(j);}
  bool const fresh=b->layoutKey!=key,made=!b->layout;
  if(made)glGenVertexArrays(1,&b->layout);
  if(fresh&&++b->layoutChanges>16&&!bent)b->own=false; // passes that disagree: the shared array is cheaper
  if(b->layout&&b->own){
   glBindVertexArray(b->layout);
   if(made&&bent)bendInputs(*g.streams[0]);
   for(int i=0;i<13;i++){
    Attr const&x=a[i>=4&&i<12?4+map[i-4]:i];
    if(fresh)attribute(i,x,0,false);
    else if(!x.b)unusedInput(i); // context state, not part of the vertex array
   }
   b->layoutKey=key;*part=b;return true;
  }
 }
 bool keep=Layouts::kept.on;
 for(auto *b:g.streams)if(b&&b->dynamic)keep=false;
 Layouts::Key key;
 if(keep){
  GLuint order=0;for(int i=0;i<8;i++){if(map[i]<-4||map[i]>=9)return fail("draw","UV outside stream");order|=GLuint(map[i]+4&15)<<4*i;}
  key=Layouts::Key{g.streams[0]?g.streams[0]->id:0,g.streams[1]?g.streams[1]->id:0,base,order};
  if(auto*known=Layouts::find(key)){
   glBindVertexArray(known->vao);
   // The value of an input without data belongs to the context, not to the layout.
   for(int i=0;i<13;i++)if(known->unused>>i&1)unusedInput(i);
   return true;
  }
  GLuint vao=0;glGenVertexArrays(1,&vao);
  if(vao){
   glBindVertexArray(vao);unsigned unused=0;
   for(int i=0;i<13;i++){
    int j=i>=4&&i<12?4+map[i-4]:i;
    if(j<0||j>=13){glBindVertexArray(g.vao);glDeleteVertexArrays(1,&vao);return fail("draw","UV outside stream");}
    if(!a[j].b)unused|=1u<<i;
    attribute(i,a[j],base,false);
   }
   Layouts::add(key,vao,unused);
   return true;
  }
 }
 glBindVertexArray(g.vao);
 for(int i=0;i<13;i++){
   int j=i>=4&&i<12?4+map[i-4]:i;
   if(j<0||j>=13)return fail("draw","UV outside stream");
   attribute(i,a[j],base);
 }
 return true;
}
#include "DrawCloud.inc"
int elements(GLenum mode,int primitives){
 if(primitives<1||primitives>0x0fffffff)return 0;
 switch(mode){
  case GL_POINTS:return primitives;
  case GL_LINES:return primitives*2;
  case GL_LINE_STRIP:return primitives+1;
  case GL_TRIANGLES:return primitives*3;
  case GL_TRIANGLE_STRIP:case GL_TRIANGLE_FAN:return primitives+2;
  default:return 0;
 }
}
void record(GLenum mode,int n,int copies=1){
 ++g.draws;++PerfBlock::draws;
 if(mode==GL_TRIANGLES)g.triangles+=n/3*copies;
 else if(mode==GL_TRIANGLE_STRIP||mode==GL_TRIANGLE_FAN)g.triangles+=n-2;
}
#include "Wireframe.inc"
void draw(GLenum mode,int start=0,int p=-1){
 int cap=capacity(),n=p==-1?cap:elements(mode,p);
 if(!n&&p==0)return;
 if(!inRange(start,n,cap)||n<elements(mode,1)){fail("draw","vertex range");return;}
 if(!prepare(0,mode))return;
 if(Wireframe::enabled(mode)){
   Wireframe::edges<GLuint>(mode,nullptr,n,start,false,nullptr);
   return;
 }
 glDrawArrays(mode,start,n);record(mode,n);
}
// Set only while Instances.inc draws a run of identical objects.
namespace Instances {
static int (*issue)(GLenum mode,int n,void const*at)=nullptr; // draws the bound mesh, returns the number of copies
static bool ready=false; // setupShader() bound the instanced variant of the program
static int drawn=0;      // copies drawn by the last indexed()
}
namespace BodyShade {
// After the draw of a body's part that wrote its number. part: the stream whose own vertex array is bound, or null.
static void keep(Buffer*part,Buffer const&indices,GLenum mode,int n,size_t at){
 Buffer*b=part;
 if(!b)for(auto*s:g.streams)if(s&&s->d.offsetPosition>=0)b=s;
 if(!b||b->d.offsetNormal<0||b->d.offsetOoz>=0||!b->name())return;
 for(size_t i=parts.size();i-->0&&parts.size()-i<=8;)if(parts[i].b==b&&parts[i].at==at&&parts[i].n==n)return; // a later pass of the same part
 GLuint vao=part?part->layout:b->sideLayout;
 if(!part){
  if(!vao){glGenVertexArrays(1,&b->sideLayout);vao=b->sideLayout;}
  glBindVertexArray(vao);glBindBuffer(GL_ARRAY_BUFFER,b->name());glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,indices.name());
  int const from[2]={b->d.offsetPosition,b->d.offsetNormal};
  for(int i=0;i<2;i++){glEnableVertexAttribArray(i);glVertexAttribPointer(i,3,GL_FLOAT,GL_FALSE,b->sz,reinterpret_cast<void const*>(size_t(b->offset()+from[i])));}
 }
 ++b->references;
 Part const p={bodyOf(g.vs),g.cull,b,vao,mode,GLsizei(n),at};parts.push_back(p);
}
}
// No early exit, so the compiler can vectorise it.
void indexRange(Index const*p,int n,Index&lowest,Index&highest){
 Index a=65535,b=0;
 for(int j=0;j<n;j++){a=p[j]<a?p[j]:a;b=p[j]>b?p[j]:b;}
 lowest=a;highest=b;
}
void indexed(GLenum mode,int base=0,int low=0,int span=-1,int first=0,int p=-1){
 Buffer *i=g.indices;
 if(p==0)return;
 if(!i||!i->ready||i->locked){fail("indexed draw","index buffer not ready");return;}
 int cap=capacity(),n=p==-1?i->count:elements(mode,p);
 if(p==-1)span=cap;
 if(!inRange(first,n,i->count)||n<elements(mode,1)||low<0||low>65535||base< -low||
    base>cap-low||span<=0||span>cap-low-base){fail("indexed draw","bad range");return;}
 // WebGL2 reserves 0xffff in UNSIGNED_SHORT draws for primitive restart.
 // Rebase on the CPU for a negative base or a legitimate native 65535.
 Index *src=reinterpret_cast<Index*>(i->bytes)+first;
 bool rebase=base<0;
 // Same test as checking each drawn index. The whole-buffer range is kept until the next upload; when it does not
 // settle the question (range too wide, or a 65535 somewhere), the drawn part is measured on its own.
 if(!i->rangeKnown&&(n==i->count||!i->dynamic)){indexRange(reinterpret_cast<Index*>(i->bytes),i->count,i->lowest,i->highest);i->rangeKnown=true;}
 Index lowest=i->lowest,highest=i->highest;
 if(!i->rangeKnown||(n!=i->count&&(lowest<low||highest>=low+span||highest==65535)))indexRange(src,n,lowest,highest);
 if(lowest<low||highest>=low+span){fail("indexed draw","out-of-range index");return;}
 rebase|=highest==65535;
 if(rebase)Instances::issue=nullptr; // drawn one by one
 Buffer*part=nullptr;
 if(!rebase)i->refresh(); // before prepare: it may bind the main vertex array
 if(!prepare(rebase?0:base,mode,rebase?nullptr:&part))return;
 if(Wireframe::enabled(mode)){
   if(rebase)Wireframe::edges<GLuint>(mode,src,n,base,false,nullptr);
   else{
     int const copies=Wireframe::edges<GLushort>(mode,src,n,0,false,Instances::issue);
     if(Instances::issue)Instances::drawn=copies;
     // A retained character VAO caches its index binding. Restore the
     // original buffer for the next solid pass and the body shading pass.
     if(part){glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,i->name());part->layoutIndices=i->name();}
   }
   return;
 }
 if(!rebase&&ClipCloud::render(mode,base,src,n)){record(mode,ClipCloud::issued);return;}
 if(rebase){
   std::vector<GLuint> ix(n);
   for(int j=0;j<n;j++)ix[j]=GLuint(src[j]+base);
   if(!g.remap)glGenBuffers(1,&g.remap);
   glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,g.remap);
   glBufferData(GL_ELEMENT_ARRAY_BUFFER,n*4,&ix[0],GL_STREAM_DRAW);
   glDrawElements(mode,n,GL_UNSIGNED_INT,nullptr);
 }else{
   GLuint const indices=i->name();
   if(!part||part->layoutIndices!=indices)glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,indices);
   if(part)part->layoutIndices=indices;
   void const*const at=reinterpret_cast<void const*>(size_t(i->offset()+2*first));
   if(Instances::issue){
    int const copies=Instances::issue(mode,n,at);Instances::drawn=copies;record(mode,n,copies);
    return;
   }
   glDrawElements(mode,n,GL_UNSIGNED_SHORT,at);
   if(BodyMark::numbered)BodyShade::keep(part,*i,mode,n,size_t(at));
 }
 record(mode,n);
}
void quad(){
 int v=capacity();if(v<4||v%4){fail("quad","incomplete vertices");return;}
 if(!prepare(0,GL_TRIANGLES))return;
 if(Wireframe::enabled(GL_TRIANGLES)){
   Wireframe::edges<GLuint>(GL_TRIANGLES,nullptr,v,0,true,nullptr);
   return;
 }
 if(!g.quad)glGenBuffers(1,&g.quad);
 glBindBuffer(GL_ELEMENT_ARRAY_BUFFER,g.quad);
 if(g.quadCount<v){
  std::vector<GLuint> idx(v/4*6);
  int k=0;const int order[]={0,1,2,0,2,3};for(int i=0;i<v;i+=4)for(int j:order)idx[k++]=i+j;
  glBufferData(GL_ELEMENT_ARRAY_BUFFER,k*4,&idx[0],GL_STATIC_DRAW);
  g.quadCount=v;
 }
 glDrawElements(GL_TRIANGLES,v/4*6,GL_UNSIGNED_INT,nullptr);record(GL_TRIANGLES,v/4*6);
}
}
// Browser-only (terrain pages): write count vertices from firstVertex into a static vertex buffer that has been
// locked and unlocked once. False: nothing was written, use lock/unlock. Do not call it between a page's draws in
// the same render pass if it can be avoided: the driver must then split the pass to order the copy.
extern "C" bool swgWebUpdateVertices(StaticVertexBuffer const&vb,int firstVertex,int count,void const*data){
 return Direct3d9::vertex(vb)->update(firstVertex,count,data);
}
// After all volumes, before the darkening of the frame. dark: the share of light that this darkening takes away.
extern "C" void swg_body_shade(float dark){
 using namespace Web;
 if(g.lost||!g.handle||BodyShade::parts.empty()||!g.viewportW||!g.viewportH)return;
 Buffer::sendChanges();GlState::beforeDraw();
 float const raster[3]={1.f/g.viewportW,-1.f/g.viewportH,g.target?-1.f:1.f};
 BodyShade::draw(dark,raster);BodyShade::clear();
}
