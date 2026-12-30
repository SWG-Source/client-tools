// ======================================================================
// emmintrin.h  (Emscripten platform layer for the WASM port)
//
// Wraps Emscripten's SSE-to-wasm-SIMD header. Emscripten's header names a
// helper struct "__unaligned", which -fms-extensions (needed for the MSVC
// engine sources) treats as a keyword; rename it for this header only.
// No engine source uses the __unaligned keyword.
// ======================================================================
#pragma push_macro("__unaligned")
#define __unaligned __wasm_sse_unaligned
#include_next <emmintrin.h>
#pragma pop_macro("__unaligned")
