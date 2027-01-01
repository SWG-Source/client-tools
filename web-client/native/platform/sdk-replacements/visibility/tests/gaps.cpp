// gaps.cpp: what the occlusion grid calls hidden, checked with exact rays. Named cases (archway, slit narrower than a cell, corner,
// doorway) and random ones. A bound may be called hidden only if every ray to points on it is blocked by an occluder.
#include <map>
#include <cmath>
#include <cfloat>
#include <vector>
#include <random>
#include <cstdio>
#include "SwgVisibility.h"
#include "DepthTiles.h"
using namespace DPVS; using namespace std;
typedef array<double,3> P;
struct Mesh { vector<Vector3> v; vector<Vector3i> t; };
static mt19937 rng(7); static double U(double a,double b){return uniform_real_distribution<double>(a,b)(rng);}
static Vector3 V3(double x,double y,double z){Vector3 v;v.v[0]=x;v.v[1]=y;v.v[2]=z;return v;}
static void quad(Mesh &m,Vector3 a,Vector3 b,Vector3 c,Vector3 d){int n=m.v.size();m.v.insert(m.v.end(),{a,b,c,d});Vector3i t;t.v[0]=n;t.v[1]=n+1;t.v[2]=n+2;m.t.push_back(t);t.v[1]=n+2;t.v[2]=n+3;m.t.push_back(t);}
static void box(Mesh &m,double x0,double x1,double y0,double y1,double z0,double z1,int sides=6){
 Vector3 v[8];for(int i=0;i<8;++i)v[i]=V3(i&1?x1:x0,i&2?y1:y0,i&4?z1:z0);
 int q[6][4]={{0,2,3,1},{1,3,7,5},{5,7,6,4},{4,6,2,0},{2,6,7,3},{0,1,5,4}};for(int i=0;i<sides;++i)quad(m,v[q[i][0]],v[q[i][1]],v[q[i][2]],v[q[i][3]]);}
// wall in one sheet with an opening
static void arch(Mesh &m,double z,double w,double h,double x0,double x1,double top){
 quad(m,V3(-w,-2,z),V3(-w,h,z),V3(x0,h,z),V3(x0,-2,z));quad(m,V3(x1,-2,z),V3(x1,h,z),V3(w,h,z),V3(w,-2,z));quad(m,V3(x0,top,z),V3(x0,h,z),V3(x1,h,z),V3(x1,top,z));}
static Mesh flipped(Mesh m){for(auto &t:m.t)swap(t.v[1],t.v[2]);return m;}
static bool blocked(vector<Mesh> const &w,double yaw,P const &q){   // open segment from the eye (origin) to q
 for(auto &m:w)for(auto &t:m.t){auto &A=m.v[t.v[0]],&B=m.v[t.v[1]],&C=m.v[t.v[2]];
  P e,f,s;for(int i=0;i<3;++i){e[i]=double(B.v[i])-A.v[i];f[i]=double(C.v[i])-A.v[i];s[i]=-double(A.v[i]);}
  P h={q[1]*f[2]-q[2]*f[1],q[2]*f[0]-q[0]*f[2],q[0]*f[1]-q[1]*f[0]};double a=e[0]*h[0]+e[1]*h[1]+e[2]*h[2];if(a<1e-12)continue;   // only a face seen from its front blocks (clockwise = true below)
 
  double u=(s[0]*h[0]+s[1]*h[1]+s[2]*h[2])/a;if(u<-1e-7||u>1+1e-7)continue;P k={s[1]*e[2]-s[2]*e[1],s[2]*e[0]-s[0]*e[2],s[0]*e[1]-s[1]*e[0]};
  double v=(q[0]*k[0]+q[1]*k[1]+q[2]*k[2])/a;if(v<-1e-7||u+v>1+1e-7)continue;double d=(f[0]*k[0]+f[1]*k[1]+f[2]*k[2])/a;if(d>0&&d<1)return true;}
 return false;}
static SwgVisibility::DepthTiles grid; static const double L=.2,T=.1125,N=.25;
static bool hidden(vector<Mesh> const &w,double yaw,double const *b){ // world: eye at origin, turned by yaw
 Frustum f;f.zNear=N;f.zFar=8000;f.left=-L;f.right=L;f.bottom=-T;f.top=T;grid.reset(f,3840,2160);double c=cos(yaw),s=sin(yaw);
 auto cam=[&](Vector3 const&p){return V3(c*p.v[0]-s*p.v[2],p.v[1],s*p.v[0]+c*p.v[2]);};
 for(auto &m:w){MeshModel *k=MeshModel::create(m.v.data(),m.t.data(),m.v.size(),m.t.size(),true);grid.add(*k,cam);k->release();}
 grid.finish();Vector3 v[8];for(int i=0;i<8;++i)v[i]=cam(V3(b[i&1],b[2+(i>>1&1)],b[4+(i>>2&1)]));return grid.hidden(v,8);}
static bool seen(vector<Mesh> const &w,double yaw,double const *b,int n){
 double c=cos(yaw),s=sin(yaw);for(int i=0;i<n;++i){P q={U(b[0],b[1]),U(b[2],b[3]),U(b[4],b[5])};if(i<8)q={b[i&1],b[2+(i>>1&1)],b[4+(i>>2&1)]};
  double x=c*q[0]-s*q[2],z=s*q[0]+c*q[2];if(z<N||fabs(x/z)>L/N||fabs(q[1]/z)>T/N)continue;if(!blocked(w,yaw,q))return true;}return false;}
int main(int argc,char **argv){
 int bad=0,n=argc>1?atoi(argv[1]):20000,hid=0,vis=0,lost=0;
 double const far_[]={-.5,.5,-.5,.5,99,100};
 auto want=[&](char const *name,vector<Mesh> const &w,double const *b,bool h){bool g=hidden(w,0,b);bool ok=g==h;bad+=!ok;printf("%-52s %-7s %s\n",name,g?"hidden":"drawn",ok?"ok":"WRONG");};
 {Mesh m;arch(m,20,60,60,-1,1,3);want("object behind an archway",{m},far_,false);}
 {Mesh m;arch(m,20,60,60,-1e-9,1e-9,1e-9);double b[]={3,6,-.5,.5,99,100};want("same wall, object behind solid part",{m},b,true);}
 {Mesh a,b;box(a,-60,-.004,-60,60,20,30);box(b,.004,60,-60,60,20,30);want("slit 8 mm wide at 20 m, two buildings",{a,b},far_,false);}
 {Mesh m;box(m,-60,-.004,-60,60,20,30);box(m,.004,60,-60,60,20,30);want("slit 8 mm wide at 20 m, one building",{m},far_,false);}
 {Mesh m;box(m,-60,60,-60,60,20,30);want("no slit",{m},far_,true);}
 {Mesh a,b;box(a,-60,0,-60,60,20,30);box(b,0,60,-60,60,40,50);want("two buildings touching only in the picture (may be drawn)",{a,b},far_,grid.hidden(0,0)&&false);}
 {Mesh m;box(m,-60,0,-60,60,20,30);double b[]={-.6,.05,-.5,.5,99,100};want("object 5 cm past a corner",{m},b,false);}
 {Mesh m;box(m,-60,0,-60,60,20,30);double b[]={-9,-3,-.5,.5,99,100};want("object well behind that corner",{m},b,true);}
 {Mesh m;arch(m,.3,60,60,-.5,.5,1);want("camera in a doorway, 5 cm from the wall",{m},far_,false);}
 {Mesh m;arch(m,.24,60,60,-.5,.5,1);want("wall nearer than the near plane",{m},far_,false);}
 {Mesh m;quad(m,V3(-60,-60,20),V3(-60,60,20),V3(60,60,20),V3(60,-60,20));want("object behind a wall, seen from its front",{m},far_,true);want("object behind a wall, seen from its back",{flipped(m)},far_,false);}
 {Mesh m;box(m,-60,60,-60,60,-20,30);want("camera inside a closed box",{m},far_,false);}
 for(int k=0;k<n;++k){vector<Mesh> w;int c=1+rng()%5;
  for(int i=0;i<c;++i){Mesh m;switch(rng()%5){
   case 0:{double x=U(-30,30),z=U(-3,60);box(m,x,x+U(1,60),-2,U(1,40),z,z+U(.1,30),rng()%2?4:6);break;}
   case 1:{double x=U(-2,2);arch(m,U(.2,40),U(5,80),U(4,60),x,x+pow(10,U(-3.5,.6)),U(-1,4));break;}
   case 2:{double g=pow(10,U(-4,0)),z=U(1,50),x=U(-3,3);box(m,-70,x,-40,60,z,z+U(.1,20));box(m,x+g,70,-40,60,z+U(-.5,3),z+U(3.1,20));break;}
   case 3:{double z=U(2,30),d=U(1,20);Vector3 a=V3(-60,-40,z),b=V3(-60,60,z),e=V3(U(-2,2),60,z+d),h=V3(e.v[0],-40,z+d),p=V3(60,60,z-U(0,1.5)),q=V3(60,-40,p.v[2]);quad(m,a,b,e,h);quad(m,h,e,p,q);break;}
   default:{for(int j=0,o=1+rng()%6;j<o;++j){int s=m.v.size();for(int v=0;v<3;++v)m.v.push_back(V3(U(-60,60),U(-40,60),U(-5,50)));Vector3i t;t.v[0]=s;t.v[1]=s+1;t.v[2]=s+2;if(j&&rng()%2){t.v[0]=s-1;t.v[1]=s-2;}m.t.push_back(t);}}}
   w.push_back(rng()%5?m:flipped(m));}
  double yaw=rng()%2?0:U(-3.1,3.1);double z=U(5,150),x=U(-30,30),y=U(-10,20),r=pow(10,U(-1.5,1.3)),b[]={x,x+r*U(.1,1),y,y+r*U(.1,1),z,z+r*U(.1,1)};
  if(yaw){double c=cos(yaw),s=sin(yaw),X=c*x+s*z,Z=-s*x+c*z;b[1]+=X-b[0];b[0]=X;b[5]+=Z-b[4];b[4]=Z;}
  bool const h=hidden(w,yaw,b);
  if(h){++hid;if(seen(w,yaw,b,400)){++lost;if(lost<4)printf("LOST case %d\n",k);}}else if(k%8==0)vis+=!seen(w,yaw,b,60)?0:1;}
 printf("random: %d scenes, %d called hidden, %d of them visible; sampled visible ones drawn: %d\n",n,hid,lost,vis);
 puts(bad||lost?"FAILED":"PASSED");return bad||lost;}
