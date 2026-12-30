// GFX-017 (Claude GFX-RENDER): D3D9 address/filter modes WebGL2 lacks.
// TA_wrap/mirror/clamp map 1:1. WebGL2 has neither CLAMP_TO_BORDER nor MIRROR_CLAMP_TO_EDGE:
//  - TA_mirrorOnce (D3DTADDRESS_MIRRORONCE) is exact as MIRRORED_REPEAT for |uv|<=1, the only range
//    SWG shaders generate for it; beyond that it differs.
//  - TA_border uses native's border colour 0x00000000 (Direct3d9_StateCache.cpp:192). CLAMP_TO_EDGE is exact
//    inside [0,1] and repeats the edge texel outside, where native returns transparent black.
// TF_flatCubic/TF_gaussianCubic (D3DTEXF_PYRAMIDALQUAD/GAUSSIANQUAD) filter as linear, as on D3D9 parts without
// those caps. Before this, each of these failed the draw and poisoned the frame (GFX-001).
#pragma once
namespace Web { namespace SamplerModes {
enum { Wrap, Mirror, Clamp, Border, MirrorOnce, AddressCount };
inline bool addressOk(int a){return unsigned(a)<unsigned(AddressCount);}
inline bool filterOk(int f){return unsigned(f)<=5u;} // none, point, linear, anisotropic, flatCubic, gaussianCubic
inline unsigned glWrap(int a){
 static const unsigned map[AddressCount]={0x2901/*REPEAT*/,0x8370/*MIRRORED_REPEAT*/,0x812F/*CLAMP_TO_EDGE*/,
  0x812F/*CLAMP_TO_EDGE: border approx*/,0x8370/*MIRRORED_REPEAT: mirror once*/};
 return addressOk(a)?map[a]:0x812F;
}
}}
