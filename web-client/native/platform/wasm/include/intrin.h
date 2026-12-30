// ======================================================================
// intrin.h  (Emscripten platform layer for the WASM port)
//
// MSVC <intrin.h> subset, added only as uses are found. On the -I path
// ahead of clang's own intrin.h (which is MSVC-target only).
// Users: sharedMath win32/SseMath.cpp x64 branch (__cpuid).
// ======================================================================

#ifndef INCLUDED_WasmIntrin_H
#define INCLUDED_WasmIntrin_H

#include <xmmintrin.h>

// __cpuid(info, 1): the only leaf the engine asks for is 1, to test EDX
// bit 25 (SSE) and bit 24 (FXSR). Built with -msimd128, the SSE
// intrinsics are always available (Emscripten maps them to wasm SIMD),
// which is also true on every CPU the native x64 client runs on, so
// leaf 1 reports both bits. Other leaves report zeros.
static inline void __cpuid(int cpuInfo[4], int function_id)
{
	cpuInfo[0] = cpuInfo[1] = cpuInfo[2] = cpuInfo[3] = 0;
	if (function_id == 1)
		cpuInfo[3] = (1 << 25) | (1 << 24);
}

#endif
