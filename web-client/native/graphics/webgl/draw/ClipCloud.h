#pragma once
#include <stdint.h>
#include <stddef.h>
// CPU routing of the original cloud indexed triangles. Only classify faces well
// away from the near plane, never divide by clip W. Endpoint values are evaluated
// by the unchanged vertex program on the GPU; siblings use identical A,B order.
namespace CEdge {
inline bool program(const unsigned char*p,size_t n){
 if(p&&n&&p[n-1]==0)--n;
 if(!p||n!=2375)return false;
 uint64_t h=14695981039346656037ULL;
 for(size_t i=0;i<n;i++)h=(h^p[i])*1099511628211ULL;
 return h==0xc0ab6ebb2cb5486eULL;
}
struct Endpoint {float x,y,z,u,v;};
struct Pair {Endpoint a;float bx,by,bz,flag,bu,bv;float normal[3]={0,1,0},tangent[4]={1,0,0,1};};
constexpr int Vertices=100,Input=486,Bounds=972;
struct Result {Pair vertices[Bounds];int n=0,culled=0,unchanged=0,divided=0;};
inline float dp(float const*f,Endpoint p){return f[0]*p.x+f[1]*p.y+f[2]*p.z+f[3];}
inline bool split(Result&out,Endpoint const*e,const unsigned short*ix,float const*z,float const*w){
 if(!e||!ix||!z||!w)return false;
 bool singular=false;
 int sign[Vertices]={};
 for(int i=0;i<Vertices;i++){
  auto const p=e[i];
  if(p.x!=(i%10-5)*50.f||p.y!=10.f||p.z!=(i/10-5)*50.f||!(p.u>=-1.e5f&&p.u<=1.e5f&&p.v>=-1.e5f&&p.v<=1.e5f))return false;
  float d=dp(z,p),t=dp(w,p);
  if(!(d>=-8192.f&&d<=8192.f&&t>=-8192.f&&t<=8192.f)||(d>-.01f&&d<.01f)||(d>0&&t<=0))return false;
  if(d<0&&t==0)singular=true;
  sign[i]=d<0?-1:1;
 }
 if(!singular)return false;
 out.n=out.culled=out.unchanged=out.divided=0;
 for(int i=0;i<Input;i+=3){
  int grid=i/6,base=grid%9+10*(grid/9);constexpr int pattern[6]={10,1,11,10,0,1};
  for(int j=0;j<3;j++)if(ix[i+j]!=base+pattern[i%6+j])return false;
  Pair poly[4];int n=0;
  for(int j=0;j<3;j++){
   int a=ix[i+(j+2)%3],b=ix[i+j];
   if(sign[a]!=sign[b]){
    const auto&p=e[sign[a]<0?a:b];const auto&q=e[sign[a]<0?b:a];
    poly[n++]={p,q.x,q.y,q.z,-1.f,q.u,q.v};
   }
   if(sign[b]>0)poly[n++]={e[b],0,0,0,0,0,0};
  }
  if(n==0){++out.culled;continue;}
  if(n<3||n>4)return false;
  if(n==3&&poly[0].flag==0&&poly[1].flag==0&&poly[2].flag==0)++out.unchanged;
  else ++out.divided;
  for(int j=1;j+1<n;++j){
   if(out.n+3>Bounds)return false;
   out.vertices[out.n++]=poly[0];out.vertices[out.n++]=poly[j];out.vertices[out.n++]=poly[j+1];
  }
 }
 return out.divided>0&&out.n>0;
}
}

namespace CEdge {
// D3D9 resource names have canonical case-insensitive matching.
inline bool path(char const*a,char const*b) {
 if(!a||!b)return false;
 while(*a&&*b) {
  char c=*a++;
  if(c>='A'&&c<='Z')c+=32;
  if(c!=*b++)return false;
 }
 return !*a&&!*b;
}
inline bool cloud(char const*vn,const void*v,size_t nv,char const*pn,const void*p,size_t np){
 if(!p||np!=148||!path(pn,"pixel_program/cloudlayer.psh")||
    !path(vn,"vertex_program/cloudlayer.vsh")||!program(static_cast<unsigned char const*>(v),nv))return false;
 auto const bytes=static_cast<unsigned char const*>(p);
 uint64_t h=14695981039346656037ULL;
 for(size_t i=0;i<np;i++)h=(h^bytes[i])*1099511628211ULL;
 return h==0x0e45a6ff957cbb5cULL;
}
}
extern "C" unsigned swg_cloud_link(char const*,const void*,size_t,char const*,const void*,size_t);
