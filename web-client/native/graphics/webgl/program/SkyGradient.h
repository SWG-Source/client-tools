#pragma once
#include "Translator.h"
#include <stdint.h>
#include <string.h>

namespace SkyGradient {
// Several materials use the same small pixel program. Names alone also
// match replacement shaders. Require both paths and a known executable.
inline bool matches(char const*vertex,char const*pixel,size_t length,uint64_t signature){
 return length==32&&signature==0x488d2a2be2751a6dULL&&vertex&&pixel&&
  !strcmp(vertex,"vertex_program/gradient_sky.vsh")&&
  !strcmp(pixel,"pixel_program/gradient_sky.psh");
}
inline bool identify(char const*vertex,char const*pixel,void const*data,size_t length){
 if(length!=32||!data)return false;
 // Same byte fingerprint convention as the Classic cloud classifier.
 uint64_t signature=14695981039346656037ULL;
 unsigned char const*bytes=static_cast<unsigned char const*>(data);
 for(size_t i=0;i<length;++i)signature=(signature^bytes[i])*1099511628211ULL;
 return matches(vertex,pixel,length,signature);
}

// A stable half-step before the 8-bit output conversion. Keep alpha,
// discard and fog intact. Decline an unrecognised pixel translator tail.
inline bool apply(SwgGLSL&ps){
 static char const finish[]=" color=vec4(mix(o.rgb,uFog.rgb,uFog.w*(1.-clamp(vf,0.,1.))),o.a);\n}";
 size_t const n=sizeof(finish)-1;
 if(!ps.bytes||ps.used<n||memcmp(ps.bytes+ps.used-n,finish,n))return false;
 --ps.used;
 return ps.emit(" vec2 pixel=floor(gl_FragCoord.xy);\n"
                " color.rgb+=(fract(52.9829189*fract(dot(pixel,vec2(.06711056,.00583715))))-.5)/255.;\n}\n");
}
}
