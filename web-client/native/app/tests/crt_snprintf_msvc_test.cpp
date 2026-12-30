// crt_snprintf_msvc_test. Exit 0 = pass.
// SWG code's snprintf/vsnprintf must behave as native's: PlatformGlue snprintf = msvcr120 _vsnprintf, and msvcr120
// vsnprintf = _vsnprintf. MSDN (_vsnprintf): len < count -> stored + terminator, len; len == count -> stored, no
// terminator, len; len > count -> count chars, no terminator, negative (-1). Built against the staged
// win32api/WasmCrtSnprintf.h + WasmCrtSnprintf.cpp (include them as PlatformGlue.h will). The second TU
// (crt_snprintf_msvc_test.c99.cpp) opts out with SWG_CRT_C99_SNPRINTF and must keep musl's C99 results.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "win32api/WasmCrtSnprintf.h"     // what PlatformGlue.h includes after the staged patch
#include <cstdio>
#include <stdio.h>
#include <string.h>
#include <stdarg.h>
#include <errno.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

int c99_snprintf_probe(char *b, size_t n, const char *s);   // c99 TU

static int viaV(char *b, size_t n, const char *fmt, ...)
{
	va_list a; va_start(a, fmt); int r = vsnprintf(b, n, fmt, a); va_end(a); return r;
}
static int viaStdV(char *b, size_t n, const char *fmt, ...)
{
	va_list a; va_start(a, fmt); int r = std::vsnprintf(b, n, fmt, a); va_end(a); return r;
}

int main()
{
	char b[16];
	// fits: length, terminated
	memset(b, 'x', sizeof b); CHECK(snprintf(b, 8, "%s", "abc") == 3); CHECK(strcmp(b, "abc") == 0);
	// exactly fits: count returned, no terminator
	memset(b, 'x', sizeof b); CHECK(snprintf(b, 4, "%d", 1234) == 4); CHECK(memcmp(b, "1234x", 5) == 0);
	// overflow: -1, count chars, no terminator (C99 would return 7 and write "abc\0")
	memset(b, 'x', sizeof b); CHECK(snprintf(b, 4, "%s", "abcdefg") == -1); CHECK(memcmp(b, "abcdx", 5) == 0);
	// count 0: nothing written; -1 for non-empty output, 0 for empty
	memset(b, 'x', sizeof b); CHECK(snprintf(b, 0, "%s", "a") == -1); CHECK(b[0] == 'x');
	CHECK(snprintf(b, 0, "%s", "") == 0); CHECK(b[0] == 'x');
	// NULL buffer, count 0: msvcr120 writes nothing and reports overflow (-1); _scprintf/_vscprintf measure
	CHECK(snprintf(0, 0, "%s", "abc") == -1);
	CHECK(snprintf(0, 0, "%s", "") == 0);
	// invalid parameter (native: handler -> terminate): -1, EINVAL, no write through NULL
	errno = 0; CHECK(snprintf(0, 5, "%s", "abc") == -1); CHECK(errno == EINVAL);
	// vsnprintf has the same rules (Report.cpp calls it), also through std:: (STLport _STL)
	memset(b, 'x', sizeof b); CHECK(viaV(b, 4, "%s", "abcdefg") == -1); CHECK(memcmp(b, "abcdx", 5) == 0);
	memset(b, 'x', sizeof b); CHECK(viaStdV(b, 4, "%d", 1234) == 4); CHECK(memcmp(b, "1234x", 5) == 0);
	memset(b, 'x', sizeof b); CHECK(std::snprintf(b, 4, "%s", "abcdefg") == -1); CHECK(b[4] == 'x');
	// MSVC length modifiers still go through the wasm64 format wrapper
	memset(b, 'x', sizeof b); CHECK(snprintf(b, sizeof b, "%I64d", 5000000000LL) == 10); CHECK(strcmp(b, "5000000000") == 0);
	// the Report.cpp pattern: vsnprintf(buffer, sizeof(buffer)-1, ...) after a terminated buffer keeps the last byte
	char r[8]; memset(r, 0, sizeof r); viaV(r, sizeof(r) - 1, "%s", "0123456789"); CHECK(memcmp(r, "0123456", 7) == 0 && r[7] == 0);
	// opt-out TU keeps C99 (platform emulation code)
	memset(b, 'x', sizeof b); CHECK(c99_snprintf_probe(b, 4, "abcdefg") == 7); CHECK(strcmp(b, "abc") == 0);
	CHECK(&snprintf != 0 && (void *)&swg_crt_snprintf == (void *)&snprintf);
	printf("crt_snprintf_msvc_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
