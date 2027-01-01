// VertexLayouts.h (R5 PRESENT, BACKEND-21): one vertex array object per layout that does not change.
//
// WebGL2 has no base-vertex draw, so today every draw points its inputs anew, all through one vertex array object
// (9,481 of 59,014 calls in a standing Rori picture). A layout is fixed by the two vertex buffers, the first vertex
// and the order of the texture coordinates. For buffers that are filled once it is kept here and one bind replaces the
// rest. Buffers refilled every picture keep the old way: their layouts would pile up.
// [Direct3d9] keepVertexLayouts, default off until compared on a real card.
#pragma once
#include <vector>
#include <cstring>
namespace Web { namespace Layouts {
struct Key{GLuint first,second;int base;GLuint order;};
struct Entry{Key key;GLuint vao;unsigned unused;int next;};   // unused: bit i = input i has no data
enum {Heads=2048,Most=8192};
struct Store{std::vector<Entry> list;int head[Heads];bool on=false;Store(){clear();}
 void clear(){list.clear();for(int&h:head)h=-1;}};
inline Store kept;
inline unsigned slot(Key const&k){
 GLuint h=k.first*2654435761u^(k.second*2246822519u)^(GLuint(k.base)*3266489917u)^k.order;
 return (h^h>>15)%Heads;
}
inline Entry*find(Key const&k){
 for(int i=kept.head[slot(k)];i>=0;i=kept.list[i].next)if(!memcmp(&kept.list[i].key,&k,sizeof(Key)))return &kept.list[i];
 return nullptr;
}
inline void link(int i){int&h=kept.head[slot(kept.list[i].key)];kept.list[i].next=h;h=i;}
inline void drop(){for(auto&e:kept.list)glDeleteVertexArrays(1,&e.vao);kept.clear();}
inline void forget(){kept.clear();}   // the context is gone
inline void add(Key const&k,GLuint vao,unsigned unused){
 if(kept.list.size()>=Most){
  // Too many (long travel): start over. The one just made is bound and stays.
  drop();
 }
 kept.list.push_back(Entry{k,vao,unused,-1});link(int(kept.list.size())-1);
}
// A vertex buffer goes away: its layouts must go too, they would keep its memory on the card.
inline void bufferGone(GLuint id){
 if(kept.list.empty())return;
 size_t to=0;
 for(size_t i=0;i<kept.list.size();++i){
  Entry const e=kept.list[i];
  if(e.key.first==id||e.key.second==id)glDeleteVertexArrays(1,&e.vao);else kept.list[to++]=e;
 }
 if(to==kept.list.size())return;
 kept.list.resize(to);for(int&h:kept.head)h=-1;
 for(size_t i=0;i<to;++i)link(int(i));
}
}}
