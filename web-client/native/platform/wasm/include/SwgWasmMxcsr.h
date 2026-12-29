// ======================================================================
// SwgWasmMxcsr.h 
//
// wasm has no MXCSR: wasm SIMD always rounds to nearest and keeps denormal results. Native x64
// SoftwareBlendSkeletalShaderPrimitive::fillHardX64 sets MXCSR.FTZ (flush-to-zero, underflow masked) around its SSE
// skinning loop, so there a tiny _mm_mul_ps/_mm_add_ps result becomes +-0. This header emulates exactly that bit, per
// thread, for the intrinsics that loop uses. It does not touch Emscripten's xmmintrin.h: a TU opts in by mapping its
// own calls (see the patch of SoftwareBlendSkeletalShaderPrimitive.cpp), so no other SSE code changes.
//
// x86 SSE semantics emulated (verified bit-exact against real x86 MXCSR by app/tests/mxcsr_ftz_test):
//  - FTZ=1 with UM=1: a result that is tiny is replaced by zero with the result's sign. x86 detects tininess AFTER
//    rounding with an unbounded exponent: a product whose exact value lies in [FLT_MIN - 2^-151, FLT_MIN) rounds to
//    FLT_MIN and is not tiny; below that it is tiny even though IEEE gradual underflow (wasm) would round it up to
//    FLT_MIN. A float product is exact in double (24+24 bits), so the test is exact.
//  - Sums: a nonzero float sum below FLT_MIN is a multiple of 2^-149 and therefore exact, so |r| < FLT_MIN decides.
//  - DAZ (bit 6) is not set by the native code and is not emulated: denormal inputs are used as is, as on x64.
//  - Rounding control other than nearest is not emulated; native never changes it (setcsr keeps the bits, getcsr
//    returns them).
// ======================================================================
#ifndef SWG_WASM_MXCSR_H
#define SWG_WASM_MXCSR_H

#include <xmmintrin.h>
#include <wasm_simd128.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

#define SWG_WASM_MXCSR_DEFAULT 0x1F80u   // x64 power-on value; what Emscripten's _mm_getcsr reports
#define SWG_WASM_MXCSR_FTZ     0x8000u

inline unsigned int &swg_wasm_mxcsr()
{
	static thread_local unsigned int csr = SWG_WASM_MXCSR_DEFAULT;   // MXCSR is per thread natively
	return csr;
}

inline unsigned int swg_wasm_mm_getcsr() { return swg_wasm_mxcsr(); }
inline void swg_wasm_mm_setcsr(unsigned int i) { swg_wasm_mxcsr() = i; }

// lanes whose result may be tiny: |r| <= FLT_MIN (zero included; flushing a zero keeps it)
inline bool swg_wasm_ftz_candidate(__m128 r)
{
	v128_t const a = wasm_f32x4_abs((v128_t)r);
	return wasm_v128_any_true(wasm_f32x4_le(a, wasm_f32x4_splat(FLT_MIN)));
}

inline float swg_wasm_signed_zero(float v)
{
	uint32_t bits;
	memcpy(&bits, &v, 4);
	bits &= 0x80000000u;
	memcpy(&v, &bits, 4);
	return v;
}

inline __m128 swg_wasm_mm_mul_ps(__m128 a, __m128 b)
{
	__m128 const r = _mm_mul_ps(a, b);
	if (!(swg_wasm_mxcsr() & SWG_WASM_MXCSR_FTZ) || !swg_wasm_ftz_candidate(r))
		return r;
	float ra[4], aa[4], ba[4];
	_mm_storeu_ps(ra, r); _mm_storeu_ps(aa, a); _mm_storeu_ps(ba, b);
	double const tinyBelow = ldexp(1.0, -126) - ldexp(1.0, -151);   // unbounded-exponent rounding reaches FLT_MIN
	for (int i = 0; i < 4; ++i)
	{
		float const m = fabsf(ra[i]);
		if (m < FLT_MIN || (m == FLT_MIN && fabs(static_cast<double>(aa[i]) * static_cast<double>(ba[i])) < tinyBelow))
			ra[i] = swg_wasm_signed_zero(ra[i]);
	}
	return _mm_loadu_ps(ra);
}

inline __m128 swg_wasm_mm_add_ps(__m128 a, __m128 b)
{
	__m128 const r = _mm_add_ps(a, b);
	if (!(swg_wasm_mxcsr() & SWG_WASM_MXCSR_FTZ) || !swg_wasm_ftz_candidate(r))
		return r;
	float ra[4];
	_mm_storeu_ps(ra, r);
	for (int i = 0; i < 4; ++i)
		if (fabsf(ra[i]) < FLT_MIN)
			ra[i] = swg_wasm_signed_zero(ra[i]);
	return _mm_loadu_ps(ra);
}

#endif
