// crtformat_test: MSVC x64 length modifiers in the narrow printf/scanf family
// (WasmCrtFormat.cpp + $SWG_CRT_WRAP). Expected strings are what the native x64 CRT produces.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <stdio.h>
#include <string.h>
static int failures = 0;
#define CHECK(c) do { if (!(c)) { ++failures; printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); } } while (0)
#define FMT(expect, ...) do { char b[256]; snprintf(b, sizeof(b), __VA_ARGS__); CHECK(strcmp(b, expect) == 0); if (strcmp(b, expect)) printf("  got [%s]\n", b); } while (0)
int main()
{
	unsigned long long const big = 12345678901234ULL;
	FMT("12345678901234", "%I64u", big);
	FMT("-5", "%I64d", -5LL);
	FMT("00000ABCDEF01234", "%016I64X", 0xABCDEF01234ULL);
	FMT("0x0000000B", "0x%08I64X", 11ULL);
	FMT("7", "%I32d", 7);
	FMT("4294967296", "%Iu", static_cast<size_t>(4294967296ULL));
	FMT("-3", "%Id", static_cast<ptrdiff_t>(-3));
	FMT("ab", "%hs", "ab");
	FMT("7 12345678901234", "%lu %I64u", 7UL, big);
	FMT("100%", "%d%%", 100);
	FMT("x 42 y", "x %-2I64d y", 42LL);
	char b[64]; sprintf(b, "%s-%I64d.txt", "a", 9LL); CHECK(strcmp(b, "a-9.txt") == 0);
	unsigned long k = 0; unsigned long long v = 0;
	CHECK(sscanf("12 12345678901234", "%lu %I64u", &k, &v) == 2 && k == 12 && v == big);
	int i = 0; char s[8] = {0};
	CHECK(sscanf("5 abc", "%I32d %[a-c]", &i, s) == 2 && i == 5 && strcmp(s, "abc") == 0);
	printf(failures ? "crtformat_test FAILED (%d failures)\n" : "crtformat_test passed\n", failures);
	return failures ? 1 : 0;
}
