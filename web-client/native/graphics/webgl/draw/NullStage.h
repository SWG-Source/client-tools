#pragma once
// D3D9 Stage::apply (Direct3d9_StaticShaderData.cpp:632-651) clears a placeholder flag and binds NULL whenever
// the stage has no texture, for every pixel shader version it draws with, and the draw goes ahead.
// R2-GFX-01: ps_1_1..1_4 included (previously ps_2_0 only). ps_1_x declares no sampler type; with nothing bound
//            the stage is sampled as 2D (dimension 0 -> 2).
// R2-GFX-02: a local record that is only a placeholder (texture NULL) is treated as absent.
// The bound backing is opaque black (0,0,0,1), D3D9's documented result for a NULL stage. Read back from
// the reference DXVK 3.1 for ps_1_1, ps_1_4 and ps_2_0 (2D, cube, volume): perf-fanout/shaders/oracle.
// Unknown declarations, globals, ENVM and invalid/active resources keep the renderer's normal validation path.
namespace SwgNullStage {
inline bool psVersionDrawn(unsigned version){
 return version==0xffff0200u || (version>=0xffff0101u && version<=0xffff0104u);
}
inline int stageDimension(unsigned version,int declared){
 return version==0xffff0200u?declared:(declared?declared:2);
}
inline bool eligible(int unit,unsigned tag,bool /*localRecord*/,bool texture,bool resolved,
                     bool decoded,unsigned version,int declared){
 constexpr unsigned envm=(unsigned('E')<<24)|(unsigned('N')<<16)|(unsigned('V')<<8)|unsigned('M');
 int const dimension=stageDimension(version,declared);
 return unsigned(unit)<16 && tag!=0 && tag!=envm && (tag>>24)!=unsigned('_')
     && !texture && !resolved && decoded && psVersionDrawn(version) && dimension>=2 && dimension<=4;
}
}
