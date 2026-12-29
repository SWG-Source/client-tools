// MSVC CRT names through the standard headers only (no PlatformGlue, no
// windows.h), as ui/blat/lcdui TUs see them. Exit 0 = pass. (win32 worker)
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <ctype.h>
#include <float.h>
#include <math.h>
#include <sys/timeb.h>
#include <errno.h>

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" int crtnames_c_check();   // the same names from a C translation unit

int main()
{
	CHECK(_stricmp("Hello", "hELLO") == 0 && _stricmp("a", "B") < 0 && _stricmp("_", "A") < 0);   // folds to lower: '_' (0x5F) sorts before 'a' (0x61)
	CHECK(_strnicmp("ABCx", "abcy", 3) == 0 && _strnicmp("ABCx", "abcy", 4) < 0 && _strnicmp("a", "b", 0) == 0);
	char s[32] = "MiXeD";
	CHECK(_strlwr(s) == s && !strcmp(s, "mixed") && !strcmp(_strupr(s), "MIXED"));
	char b[16];
	memset(b, '#', sizeof(b));
	CHECK(_snprintf(b, 4, "%s", "abcdef") == -1 && b[3] == 'd' && b[4] == '#');
	memset(b, '#', sizeof(b));
	CHECK(_snprintf(b, 3, "abc") == 3 && b[2] == 'c' && b[3] == '#');
	CHECK(_snprintf(b, 16, "%d-%s", 42, "x") == 4 && !strcmp(b, "42-x"));
	CHECK(_scprintf("%05d", 7) == 5);
	CHECK(!strcmp(_itoa(-255, b, 10), "-255") && !strcmp(_itoa(-1, b, 16), "ffffffff") && !strcmp(_i64toa(-5LL, b, 10), "-5") && !strcmp(_ultoa(255, b, 2), "11111111"));
	CHECK(!strcmp(_gcvt(-3.1415e5, 7, b), "-314150."));       // MSDN example
	CHECK(!strcmp(_gcvt(1.0, 5, b), "1."));
	CHECK(!strcmp(_gcvt(12345678.0, 3, b), "1.23e+007"));
	CHECK(!strcmp(_gcvt(0.25, 4, b), "0.25"));
	CHECK(_isnan(NAN) && !_finite(INFINITY) && _finite(1.0) && _hypot(3, 4) == 5);
	CHECK(_MAX_PATH == 260);
	CHECK(__isascii('a') && !__isascii(0xE9) && _tolower('Q') == 'q');
	char *d = _strdup("dup"); CHECK(d && !strcmp(d, "dup")); free(d);
	CHECK(_memicmp("AbC", "aBc", 3) == 0);
	int arr[7]; CHECK(_countof(arr) == 7);
	struct _timeb tb;
	_ftime(&tb);
	CHECK(tb.time > 1700000000 && tb.millitm < 1000 && (tb.dstflag == 0 || tb.dstflag == 1));
	CHECK(_ftime_s(0) == EINVAL);
	// wide names visible from <string.h>/<stdio.h>/<ctype.h>, C linkage
	wchar_t w[16];
	CHECK(_snwprintf(w, 16, L"%s=%d", L"k", 5) == 3 && w[0] == 'k');
	CHECK(_wcsicmp(L"AbC", L"aBc") == 0 && _wcsnicmp(L"ABx", L"aby", 2) == 0);
	CHECK(iswprint(L'a') && !iswprint(0x0007) && towupper(L'q') == L'Q' && iswdigit(L'5') && wcscpy(w, L"hi") == w && wcslen(w) == 2);
	CHECK(crtnames_c_check() == 0);
	fprintf(stderr, "crtnames_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
