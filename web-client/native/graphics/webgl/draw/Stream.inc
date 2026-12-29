// GFX-041: dynamic vertex and index data goes into shared streaming storage, as native's
// Direct3d9_DynamicVertexBufferData/_DynamicIndexBufferData do (one ring, NOOVERWRITE append,
// DISCARD when it is full). Only the bytes written by the lock are uploaded.
// The two halves share no state except the Slice, so they may run on different threads:
//  - StreamCursor (thread that fills buffers) hands out slices. No GL. A discard is only a new serial.
//  - StreamStorage (thread that owns the GL context) uploads slices in the order they were handed
//    out. When it meets a serial it has not seen, it orphans the storage first (glBufferData(null)),
//    so draws already submitted keep the data they were given. Nothing is fenced or waited for.
// A slice whose serial is no longer current was discarded; its owner must write it again.
namespace Web {
#ifndef SWG_STREAM_BYTES
#define SWG_STREAM_BYTES (16<<20)
#endif
struct Slice {unsigned serial=0;int offset=0;}; // serial 0: no slice
struct StreamCursor {
 unsigned serial=0;
 int used=0;
 bool live(Slice const&s)const{return s.serial&&s.serial==serial;}
 bool take(int n,int align,Slice&out){
  if(n<=0||n>SWG_STREAM_BYTES)return false;
  int at=used+(align-used%align)%align;
  if(!serial||at>SWG_STREAM_BYTES-n){at=0;if(!++serial)++serial;}
  used=at+n;out.serial=serial;out.offset=at;
  return true;
 }
 // Every slice handed out so far is dead (device removed or lost). The next take discards.
 void retire(){used=SWG_STREAM_BYTES;if(serial&&!++serial)++serial;}
};
struct StreamStorage {
 GLenum target;
 GLuint id=0;
 unsigned serial=0;
 explicit StreamStorage(GLenum t):target(t){}
 void upload(Slice const&s,void const*p,int n){
  if(!id)glGenBuffers(1,&id);
  glBindBuffer(target,id);
  if(serial!=s.serial){glBufferData(target,SWG_STREAM_BYTES,nullptr,GL_DYNAMIC_DRAW);serial=s.serial;}
  glBufferSubData(target,s.offset,n,p);
 }
 void release(bool forget){
  if(id&&!forget)glDeleteBuffers(1,&id);
  id=0;serial=0;
 }
};
struct Stream {
 StreamCursor cursor;
 StreamStorage storage;
 explicit Stream(GLenum t):storage(t){}
 bool put(void const*p,int n,int align,Slice&out){
  if(!cursor.take(n,align,out))return false;
  storage.upload(out,p,n);
  return true;
 }
 void release(bool forget){cursor.retire();storage.release(forget);}
};
Stream vertexStream(GL_ARRAY_BUFFER),indexStream(GL_ELEMENT_ARRAY_BUFFER);
}
