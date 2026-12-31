#pragma once
// Minimal engine data for the real GLES producer and receiver tests.
#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstddef>
#include "clientGraphics/WebLighting.h"

using Index=unsigned short;
namespace Web {
struct Buffer {
 struct { int offsetPosition=4,offsetOoz=-1; } d;
 int count=3,sz=16;
 bool dynamic=false,ready=true,locked=false,empty=false,rangeKnown=false;
 unsigned char *bytes=nullptr;
 Index lowest=0,highest=0;
 GLuint id=0;
 GLuint name()const{return id;}
 int offset()const{return 0;}
 static void sendChanges(){}
};
struct Tex {};
struct {
 bool handle=true,lost=false,scene=true,reset=false;
 int w=64,h=64;
 Tex *target=nullptr;
} g;
static unsigned draws=0;
static void record(GLenum mode,int count){assert(mode==GL_TRIANGLES&&count==3);++draws;}
static void indexRange(Index const*p,int n,Index&low,Index&high){
 low=*std::min_element(p,p+n);high=*std::max_element(p,p+n);
}
static bool glCheck(char const*){assert(glGetError()==GL_NO_ERROR);return true;}
static bool glCheckAlways(char const*why){return glCheck(why);}
static void glDrain(char const*why){glCheck(why);}
}
class StaticVertexBuffer{ public: Web::Buffer *b; };
class StaticIndexBuffer{ public: Web::Buffer *b; };
struct Direct3d9 {
 static Web::Buffer*vertex(StaticVertexBuffer const&v){return v.b;}
 static Web::Buffer*index(StaticIndexBuffer const&i){return i.b;}
};
