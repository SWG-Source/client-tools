#pragma once
#include "ClipCloud.h"
namespace CEdge {
inline bool vertex(SwgGLSL&out,const unsigned char*p,size_t n){
 if(!program(p,n))return out.reject("unknown cloud VS");
 SwgGLSL body;
 if(!swg_convert_vs(body,p,n))return out.reject("cloud input rejected");
 auto const first=strstr(body.bytes,"void main(){");
 if(!first||strstr(first,"secondary")||strstr(first,"uv7"))return out.reject("unsupported cloud vertex layout");
 out.writes=body.writes;
 // No name-driven pixel shader changes. secondary.w is always >=0 for ordinary
 // normalized unsigned-byte colors or disabled slot 3 (default 1).
 if(!out.emit("%.*svoid originalCloud(vec4 posA,vec4 coordA){\n#define position posA\n#define uv0 coordA\n%s\n#undef uv0\n#undef position\n",
      int(first-body.bytes),body.bytes,first+12))return false;
 return out.emit(R"SWG(
void main(){
 originalCloud(position,uv0);
 if(secondary.w<0.){
  vec4 a=gl_Position,b0=v0,b1=v1,c0=swgTex0,c1=t1,c2=t2,c3=t3,c4=t4,c5=t5,c6=t6,c7=t7;
  float f=vf;
  originalCloud(vec4(secondary.xyz,1.),vec4(uv7.xy,0.,1.));
  // Original post-vertex values. z+w is twice D3D9 depth in clip space.
  float d0=a.z+a.w,d1=gl_Position.z+gl_Position.w;
  float q=-d0/(d1-d0);
  gl_Position=mix(a,gl_Position,q);
  gl_Position.z=-gl_Position.w;
  v0=mix(b0,v0,q);v1=mix(b1,v1,q);vf=mix(f,vf,q);
  swgTex0=mix(c0,swgTex0,q);t1=mix(c1,t1,q);t2=mix(c2,t2,q);
  t3=mix(c3,t3,q);t4=mix(c4,t4,q);t5=mix(c5,t5,q);t6=mix(c6,t6,q);t7=mix(c7,t7,q);
 }
}
)SWG");
}
}
