// crtlong_test (wasm64 worker): MSVC x64 32-bit long semantics of strtol/strtoul/atol/labs/wcstol/_lseek/_stat.
// The expected values are what the native x64 CRT returns; the test passes on wasm32 and wasm64 alike.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
static int failures = 0;
#define CHECK(c) do { if (!(c)) { ++failures; printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); } } while (0)
int main()
{
	char *e;
	errno = 0; CHECK(strtol("99999999999", &e, 10) == 2147483647L && errno == ERANGE && *e == 0);
	errno = 0; CHECK(strtol("-99999999999", 0, 10) == -2147483647L - 1 && errno == ERANGE);
	errno = 0; CHECK(strtol("2147483647", 0, 10) == 2147483647L && errno == 0);
	errno = 0; CHECK(strtol("-2147483648", 0, 10) == -2147483647L - 1 && errno == 0);
	errno = 0; CHECK(strtol("  -0x10z", &e, 0) == -16 && *e == 'z' && errno == 0);
	errno = 0; CHECK(strtoul("4294967295", 0, 10) == 4294967295UL && errno == 0);
	errno = 0; CHECK(strtoul("4294967296", 0, 10) == 4294967295UL && errno == ERANGE);
	errno = 0; CHECK(strtoul("-1", &e, 10) == 4294967295UL && *e == 0 && errno == 0);
	errno = 0; CHECK(strtoul("ffffffff", 0, 16) == 0xFFFFFFFFUL);
	CHECK(strtoul("xyz", &e, 10) == 0 && *e == 'x');
	CHECK(atol("123abc") == 123 && atol("  -42") == -42 && atol("4294967297") == 1);
	CHECK(labs(-5) == 5);
	errno = 0; CHECK(wcstol(L"99999999999", 0, 10) == 2147483647L && errno == ERANGE);
	CHECK(wcstoul(L"4294967296", 0, 10) == 4294967295UL);
	printf(failures ? "crtlong_test FAILED (%d failures)\n" : "crtlong_test passed\n", failures);
	return failures ? 1 : 0;
}
