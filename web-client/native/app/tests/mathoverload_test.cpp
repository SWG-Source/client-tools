// mathoverload_test: MSVC <math.h> C++ overloads in the global namespace. Native x64 (UCRT)
// gives abs/fabs/floor/... a float overload, so abs(0.87f) is 0.87f, not 0 (Codex 11:42: integer abs on floats turned
// the sun off). FirstPlatform.h (wasm64) brings the STLport std:: overloads into the global namespace.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <math.h>
#include <stdlib.h>
#include <stdio.h>
#include <stddef.h>
#include <stdint.h>
template<class A, class B> struct same { enum { v = 0 }; };
template<class A> struct same<A, A> { enum { v = 1 }; };
static float f = -0.869411826f; static float g; static int ie;
#define F(e) static_assert(same<decltype(e), float>::v, #e " is float on MSVC");
F(abs(f)) F(fabs(f)) F(floor(f)) F(ceil(f)) F(exp(f)) F(log(f)) F(fmod(f, f)) F(atan(f)) F(log10(f)) F(sinh(f)) F(cosh(f))
F(tanh(f)) F(modf(f, &g)) F(ldexp(f, 1)) F(frexp(f, &ie)) F(sqrt(f)) F(pow(f, f)) F(sin(f)) F(cos(f)) F(tan(f)) F(asin(f))
F(acos(f)) F(atan2(f, f))
static_assert(same<decltype(abs(1.0)), double>::v, "abs(double)");
static_assert(same<decltype(abs(1)), int>::v, "abs(int)");
static_assert(same<decltype(abs(1L)), long>::v, "abs(long)");
static_assert(same<decltype(abs(1LL)), long long>::v, "abs(long long) unambiguous (MSVC stdlib.h overload)");
static_assert(same<decltype(abs(int64_t(1))), int64_t>::v, "abs(int64_t)");
static_assert(same<decltype(abs(ptrdiff_t(1))), ptrdiff_t>::v, "abs(ptrdiff_t)");
int main()
{
	int failures = 0;
	if (abs(f) != 0.869411826f) { ++failures; printf("FAIL abs(float) = %f\n", static_cast<double>(abs(f))); }
	if (abs(-0.3) != 0.3) { ++failures; printf("FAIL abs(double)\n"); }
	if (abs(-7) != 7) { ++failures; printf("FAIL abs(int)\n"); }
	// MSVC x64: ptrdiff_t/intptr_t/__int64 are 64-bit, so their abs is 64-bit (Codex 11:49: was 705032704 via labs32)
	if (abs(ptrdiff_t(-5000000000LL)) != ptrdiff_t(5000000000LL)) { ++failures; printf("FAIL abs(ptrdiff_t)\n"); }
	if (abs(-5000000000LL) != 5000000000LL) { ++failures; printf("FAIL abs(long long)\n"); }
	if (abs(int64_t(-5000000000LL)) != int64_t(5000000000LL)) { ++failures; printf("FAIL abs(int64_t)\n"); }
	// the explicit C labs() keeps the 32-bit Windows long semantics (WasmCrtNames.h)
	volatile long big = 5000000000L;
	if (labs(big) != labs(static_cast<long>(static_cast<int>(big)))) { ++failures; printf("FAIL labs is not 32-bit\n"); }
	printf(failures ? "mathoverload_test FAILED (%d failures)\n" : "mathoverload_test passed\n", failures);
	return failures ? 1 : 0;
}
