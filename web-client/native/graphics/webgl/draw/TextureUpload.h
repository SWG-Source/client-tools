// RT-01-02 (Claude GFX-RENDER): texture storage is immutable RGBA8, RGBA16F or RGBA32F, chosen at creation, but a
// lock may name a different format than the storage (TF_Native resolves to it; explicit formats need not). WebGL2
// accepts only RGBA/UNSIGNED_BYTE for RGBA8, RGBA/{HALF_FLOAT,FLOAT} for RGBA16F and RGBA/FLOAT for RGBA32F, so the
// upload type must follow the storage, not the lock. D3D9 converts on UnlockRect; this converts the same way.
#ifndef SWG_WEB_TEXTURE_UPLOAD_H
#define SWG_WEB_TEXTURE_UPLOAD_H
#include <cmath>
#include <cstring>
#include <vector>
namespace Web { namespace Upload {
enum Source { U8, Half, Float };   // decoded RGBA8, raw ABGR_16F, raw ABGR_32F (component order R,G,B,A in memory)
inline float halfToFloat(unsigned short h){
 unsigned const s=(h>>15)&1,e=(h>>10)&31,m=h&1023;
 float v=e==0?std::ldexp(float(m),-24):e==31?(m?NAN:INFINITY):std::ldexp(float(m|1024),int(e)-25);
 return s?-v:v;
}
inline float component(Source s,unsigned char const*d,size_t i){
 if(s==U8)return d[i]/255.f;
 if(s==Half){unsigned short h;memcpy(&h,d+2*i,2);return halfToFloat(h);}
 float f;memcpy(&f,d+4*i,4);return f;
}
// Picks the upload type for STORAGE and converts DATA (COUNT values = 4 per texel) into OUT when needed.
// Returns the pointer to upload from (DATA itself when no conversion is required).
inline void const*prepare(Source s,GLenum storage,void const*data,size_t count,std::vector<unsigned char>&out,GLenum&type){
 auto const*d=static_cast<unsigned char const*>(data);
 if(storage==GL_RGBA8){
  type=GL_UNSIGNED_BYTE;
  if(s==U8)return data;
  if(count>size_t(256)*1024*1024)return nullptr;
  out.resize(count);
  for(size_t i=0;i<count;i++){float v=component(s,d,i);v=v==v?(v<0.f?0.f:v>1.f?1.f:v):0.f;out[i]=static_cast<unsigned char>(v*255.f+.5f);}
  return &out[0];
 }
 if(storage==GL_RGBA16F&&s==Half){type=GL_HALF_FLOAT;return data;}
 type=GL_FLOAT;
 if(s==Float)return data;
 if(count>size_t(64)*1024*1024)return nullptr;
 out.resize(4*count);
 for(size_t i=0;i<count;i++){float v=component(s,d,i);memcpy(&out[4*i],&v,4);}
 return &out[0];
}
}}
#endif
