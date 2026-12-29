// ======================================================================
// xmmintrin.h  (Emscripten platform layer for the WASM port)
//
// Wraps Emscripten's SSE-to-wasm-SIMD header. Emscripten's header names a
// helper struct "__unaligned", which -fms-extensions (needed for the MSVC
// engine sources) treats as a keyword; rename it for this header only.
// No engine source uses the __unaligned keyword.
// ======================================================================
#pragma push_macro("__unaligned")
#define __unaligned __wasm_sse_unaligned
#include_next <xmmintrin.h>
#pragma pop_macro("__unaligned")

// ----------------------------------------------------------------------
// MXCSR (coordinator decision 2026-12-21). wasm has no MXCSR: float math always
// rounds to nearest and keeps denormals (no flush-to-zero, no DAZ). Emscripten's
// _mm_getcsr already returns the x64 power-on default 0x1F80 (all exceptions
// masked, round-to-nearest, FTZ off). _mm_setcsr has nothing to set, so it is a
// no-op. Known divergence: code that sets MXCSR_FLUSH_TO_ZERO (clientSkeletalAnimation
// SoftwareBlendSkeletalShaderPrimitive fillHardX64) keeps denormal results that native
// x64 would flush to zero; results can differ only at the denormal level.
#ifndef SWG_WASM_MM_SETCSR
#define SWG_WASM_MM_SETCSR
static __inline__ void __attribute__((__always_inline__, __nodebug__)) _mm_setcsr(unsigned int __i)
{
  (void)__i;
}
#endif
