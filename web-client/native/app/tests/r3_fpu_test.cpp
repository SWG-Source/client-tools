// r3_fpu_test: floating-point state and SSE math parity with the native x64 client.
//  1. FloatingPointUnit is the native win32 TU, x64 branch (platform forwarder): after install the control word is the
//     MXCSR control state native selects (0x1F80: round to nearest, all exceptions masked, FTZ/DAZ off), precision
//     is P_fixedByType, update() keeps it.
//  2. wasm float arithmetic equals x64 SSE under that MXCSR: denormal results kept (no FTZ), denormal inputs used (no
//     DAZ), round-to-nearest-even, inf/NaN without traps, scalar and SIMD alike.
//  3. Transform::multiply runs the native x64 SSE matrix path (Transform.cpp TRY_FOR_SSE on wasm): every element
//     equals ((l1*r1 + l0*r0) + l2*r2) + lane, the native grouping, bit for bit, including +0 where the scalar
//     path would give -0, over 20000 random matrices.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedFoundation/FloatingPointUnit.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedMath/SetupSharedMath.h"
#include "sharedMath/Transform.h"
#include <xmmintrin.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <stdint.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static uint32_t bits(float f) { uint32_t b; memcpy(&b, &f, 4); return b; }
static float vol(float f) { volatile float v = f; return v; }
static uint32_t s_rng = 12345;
static float rnd()
{
	s_rng = s_rng * 1664525u + 1013904223u;
	int e = static_cast<int>((s_rng >> 8) % 40) - 20;
	float m = static_cast<float>(s_rng >> 9) / 8388608.0f - 1.0f;
	return ldexpf(m, e);
}

int main()
{
	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
	SetupSharedFoundation::install(data);
	SetupSharedMath::install();

	// 1
	CHECK(FloatingPointUnit::getControlWord() == 0x1F80);
	CHECK(FloatingPointUnit::getPrecision() == FloatingPointUnit::P_fixedByType);
	CHECK(FloatingPointUnit::getRounding() == FloatingPointUnit::R_roundToNearestOrEven);
	for (int e = 0; e < FloatingPointUnit::E_max; ++e)
		CHECK(!FloatingPointUnit::getExceptionEnabled(static_cast<FloatingPointUnit::Exception>(e)));
	FloatingPointUnit::update();
	CHECK(FloatingPointUnit::getControlWord() == 0x1F80);

	// 2
	float const half = vol(FLT_MIN) * vol(0.5f);
	CHECK(half != 0.0f && bits(half) == 0x00400000u);                     // no FTZ
	CHECK(vol(half) * vol(2.0f) == FLT_MIN);                               // no DAZ
	__m128 const v = _mm_mul_ps(_mm_set1_ps(FLT_MIN), _mm_set1_ps(0.5f));
	CHECK(bits(_mm_cvtss_f32(v)) == 0x00400000u);
	CHECK(vol(1.0f) + vol(ldexpf(1.0f, -24)) == 1.0f);                     // ties to even
	CHECK(vol(1.0f) + vol(3.0f * ldexpf(1.0f, -25)) == 1.0f + ldexpf(1.0f, -23));
	CHECK(isinf(vol(1.0f) / vol(0.0f)) && isnan(vol(0.0f) / vol(0.0f)));
	CHECK(bits(_mm_cvtss_f32(_mm_sqrt_ss(_mm_set_ss(2.0f)))) == bits(sqrtf(vol(2.0f))));

	// 3
	static_assert(sizeof(Transform) == 48, "Transform is float[3][4]");
	int mism = 0;
	for (int n = 0; n < 20001; ++n)
	{
		float l[12], r[12], o[12];
		for (int i = 0; i < 12; ++i) { l[i] = rnd(); r[i] = rnd(); }
		if (n == 20000)
		{
			// all products -0: native SSE adds a +0 lane -> +0; scalar grouping would keep -0
			for (int i = 0; i < 12; ++i) { l[i] = -1.0f; r[i] = 0.0f; }
		}
		Transform a, b, c;
		memcpy(&a, l, 48); memcpy(&b, r, 48);
		c.multiply(a, b);
		memcpy(o, &c, 48);
		for (int row = 0; row < 3; ++row)
			for (int j = 0; j < 4; ++j)
			{
				float const p0 = vol(r[j] * l[row * 4 + 0]);
				float const p1 = vol(r[4 + j] * l[row * 4 + 1]);
				float const p2 = vol(r[8 + j] * l[row * 4 + 2]);
				float const want = vol(vol(vol(p1 + p0) + p2) + (j == 3 ? l[row * 4 + 3] : 0.0f));
				if (bits(o[row * 4 + j]) != bits(want))
					++mism;
			}
		if (n == 20000)
			CHECK(bits(o[0]) == 0u);
	}
	CHECK(mism == 0);
	// aliasing (out == lhs) must read all inputs first, as native does
	{
		float l[12], r[12];
		for (int i = 0; i < 12; ++i) { l[i] = rnd(); r[i] = rnd(); }
		Transform a, b, ref;
		memcpy(&a, l, 48); memcpy(&b, r, 48);
		ref.multiply(a, b);
		a.multiply(a, b);
		CHECK(memcmp(&a, &ref, 48) == 0);
	}
	fprintf(stderr, "transform mismatches: %d\n", mism);

	SetupSharedFoundation::remove();
	fprintf(stderr, "r3_fpu_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
