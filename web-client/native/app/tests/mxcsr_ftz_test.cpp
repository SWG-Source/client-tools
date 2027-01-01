// mxcsr_ftz_test: SwgWasmMxcsr.h against real x86-64 MXCSR results.
// Row: clientSkeletalAnimation SoftwareBlendSkeletalShaderPrimitive.cpp. Native fillHardX64 sets MXCSR FTZ|PM|UM|OM|DM
// around its _mm_mul_ps/_mm_add_ps skinning loop; the wasm patch maps those calls (and _mm_getcsr/_mm_setcsr) to the
// emulation in SwgWasmMxcsr.h. mxcsr_ftz_test.vectors.h holds 7,0xx input pairs with the MULPS/ADDPS bits a real
// x86-64 CPU produced under that MXCSR and under the default 0x1F80 (generator: mxcsr_ftz_test.gen.c).
// Checks: every lane bit-exact in both modes (incl. the after-rounding tininess sliver just below FLT_MIN),
// getcsr/setcsr round trip, and MXCSR state is per thread.
#include "SwgWasmMxcsr.h"
#include "mxcsr_ftz_test.vectors.h"
#include <pthread.h>
#include <stdio.h>
#include <string.h>

static int checks, failures;
static void check(bool ok, char const *what, int i, unsigned got, unsigned want)
{
	++checks;
	if (!ok && ++failures <= 20)
		printf("FAIL %s vector %d: got 0x%08X want 0x%08X\n", what, i, got, want);
}

static unsigned bitsOf(float f) { unsigned u; memcpy(&u, &f, 4); return u; }
static float floatOf(unsigned u) { float f; memcpy(&f, &u, 4); return f; }

static void runVectors(bool ftz)
{
	for (int i = 0; i < kVectors; i += 4)
	{
		float a[4], b[4], m[4], s[4];
		for (int k = 0; k < 4; ++k) { a[k] = floatOf(kVec[i + k][0]); b[k] = floatOf(kVec[i + k][1]); }
		__m128 const va = _mm_loadu_ps(a), vb = _mm_loadu_ps(b);
		_mm_storeu_ps(m, swg_wasm_mm_mul_ps(va, vb));
		_mm_storeu_ps(s, swg_wasm_mm_add_ps(va, vb));
		for (int k = 0; k < 4; ++k)
		{
			unsigned const wm = kVec[i + k][ftz ? 2 : 4], ws = kVec[i + k][ftz ? 3 : 5];
			check(bitsOf(m[k]) == wm, ftz ? "mul FTZ" : "mul default", i + k, bitsOf(m[k]), wm);
			check(bitsOf(s[k]) == ws, ftz ? "add FTZ" : "add default", i + k, bitsOf(s[k]), ws);
		}
	}
}

static void *otherThread(void *out)
{
	*static_cast<unsigned *>(out) = swg_wasm_mm_getcsr();
	return 0;
}

int main()
{
	check(swg_wasm_mm_getcsr() == 0x1F80u, "initial csr", 0, swg_wasm_mm_getcsr(), 0x1F80u);
	runVectors(false);

	unsigned const saved = swg_wasm_mm_getcsr();
	swg_wasm_mm_setcsr(kFtzCsr);   // the value fillHardX64 computes from the saved default
	check(swg_wasm_mm_getcsr() == kFtzCsr, "setcsr/getcsr", 0, swg_wasm_mm_getcsr(), kFtzCsr);

	unsigned seen = 0;
	pthread_t t;
	pthread_create(&t, 0, otherThread, &seen);
	pthread_join(t, 0);
	check(seen == 0x1F80u, "csr is per thread", 0, seen, 0x1F80u);

	runVectors(true);
	swg_wasm_mm_setcsr(saved);
	check(swg_wasm_mm_getcsr() == 0x1F80u, "restore", 0, swg_wasm_mm_getcsr(), 0x1F80u);
	runVectors(false);

	int flushed = 0, sliver = 0;
	for (int i = 0; i < kVectors; ++i)
	{
		flushed += kVec[i][2] != kVec[i][4];
		sliver += (kVec[i][4] & 0x7FFFFFFFu) == 0x00800000u && (kVec[i][2] & 0x7FFFFFFFu) == 0;
	}
	printf("vectors %d: %d products flushed by x86 FTZ, %d of them in the after-rounding sliver\n", kVectors, flushed, sliver);
	check(flushed > 1000 && sliver > 50, "vector coverage", 0, static_cast<unsigned>(sliver), 50);
	printf("mxcsr_ftz_test: %d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
