// ======================================================================
//
// SseMath.cpp  (Emscripten platform layer for the WASM port)
//
// Compiles nextgen's win32/SseMath.cpp x64 branch unchanged: the SSE
// intrinsic implementation the native x64 client runs (the 32-bit branch
// is MSVC inline asm). Built with -msimd128; Emscripten maps the
// xmmintrin calls used there (_mm_loadu_ps, _mm_setr_ps, _mm_set1_ps,
// _mm_mul_ps, _mm_store_ps) to wasm SIMD. __cpuid comes from
// platform/wasm/include/intrin.h.
//
// _M_X64 is defined only after every header this TU needs has been
// included, so it selects the x64 branch of SseMath.cpp and nothing else.
//
// ======================================================================

#include "sharedMath/FirstSharedMath.h"
#include "sharedMath/SseMath.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include <intrin.h>
#include <xmmintrin.h>

#define _M_X64 1
#include "../win32/SseMath.cpp"
