#if !defined(__wasm64__)
#error This target requires wasm64.
#endif
static_assert(sizeof(void*)==8, "64-bit client required");
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
#include "Interface.h"
#include "SharedGlCommands.h"
#include "SharedScene.h"
#endif
#include "Common.h"
#include "clientGraphics/WebLighting.h"
#include "NullStage.h"
#include "ABI.inc"
#include "ClipCloud.h"
#include "PerfBlock.inc"
#include "Buffers.inc"
#include "Pixels.inc"
#include "TextureUpload.h"
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
#pragma push_macro("glCompressedTexSubImage2D")
#undef glCompressedTexSubImage2D
#pragma push_macro("glCompressedTexSubImage3D")
#undef glCompressedTexSubImage3D
#pragma push_macro("glTexSubImage2D")
#undef glTexSubImage2D
#pragma push_macro("glTexSubImage3D")
#undef glTexSubImage3D
#endif
#define glCompressedTexSubImage2D PerfBlock::texCompressed
#define glCompressedTexSubImage3D PerfBlock::texCompressed3
#define glTexSubImage2D PerfBlock::tex
#define glTexSubImage3D PerfBlock::tex3
#include "Textures.inc"
#undef glCompressedTexSubImage2D
#undef glCompressedTexSubImage3D
#undef glTexSubImage2D
#undef glTexSubImage3D
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
#pragma pop_macro("glTexSubImage3D")
#pragma pop_macro("glTexSubImage2D")
#pragma pop_macro("glCompressedTexSubImage3D")
#pragma pop_macro("glCompressedTexSubImage2D")
#endif
#include "Demand.inc"
#include "Room.inc"
#include "Gamma.inc"
#include "State.inc"
#include "Known.inc"
#include "WebLighting.inc"
#include "WebShadowAtlas.inc"
#include "WebLightingPass.inc"
#include "Shaders.inc"
#include "Fixed.inc"
#include "Instances.inc"
#include "Ahead.inc"
#include "Capture.inc"
#include "Api.inc"
