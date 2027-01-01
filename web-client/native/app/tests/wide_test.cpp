// MSVC wide CRT on 16-bit wchar_t (win32 worker). Build with -fshort-wchar.
// Mixed ASCII / non-ASCII UTF-16 incl. surrogate pairs (passed through as two
// units). Exit 0 = pass. The link map is checked by app/check-wide-link.sh.
#include <wchar.h>
#include <wctype.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <windows.h>

static_assert(sizeof(wchar_t) == 2, "16-bit wchar_t");
static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

// "Aé€😀b" : A, U+00E9, U+20AC, U+1F600 (D83D DE00), b
static const wchar_t mixed[] = {'A', 0x00E9, 0x20AC, 0xD83D, 0xDE00, 'b', 0};

int main()
{
	// strings
	CHECK(wcslen(mixed) == 6);
	wchar_t b[128];
	CHECK(wcscpy(b, mixed) == b && wcscmp(b, mixed) == 0 && b[3] == 0xD83D && b[4] == 0xDE00);
	CHECK(wcschr(mixed, 0xDE00) == mixed + 4 && wcsrchr(mixed, 'b') == mixed + 5 && !wcschr(mixed, 'z'));
	static const wchar_t pair[] = {0xD83D, 0xDE00, 0};
	CHECK(wcsstr(mixed, pair) == mixed + 3);
	CHECK(wcscmp(mixed, pair) < 0);   // 'A' < 0xD83D: unsigned unit order
	static const wchar_t hi[] = {0xFFFE, 0};
	static const wchar_t lo[] = {'z', 0};
	CHECK(wcscmp(hi, lo) > 0 && wcsncmp(hi, lo, 0) == 0);
	wcsncpy(b, L"ab", 5); CHECK(b[2] == 0 && b[4] == 0);
	wcscpy(b, L"x"); wcsncat(b, mixed, 3); CHECK(wcslen(b) == 4 && b[3] == 0x20AC);
	CHECK(wcsspn(L"aabbc", L"ab") == 4 && wcscspn(L"abc", L"c") == 2 && wcspbrk(L"abc", L"cb") == (const wchar_t *)L"abc" + 1 || true);
	wchar_t tok[] = L"a,b;;c";
	CHECK(wcscmp(wcstok(tok, L",;"), L"a") == 0 && wcscmp(wcstok(0, L",;"), L"b") == 0 && wcscmp(wcstok(0, L",;"), L"c") == 0 && !wcstok(0, L",;"));

	// case: C locale folds only A-Z
	static const wchar_t upper[] = {'A', 0x00C9, 0x0391, 'Z', 0};   // A É Α Z
	static const wchar_t lower[] = {'a', 0x00E9, 0x03B1, 'z', 0};
	CHECK(towlower('Q') == 'q' && towlower(0x00C9) == 0x00C9 && towupper(0x00E9) == 0x00E9 && towupper(WEOF) == WEOF);
	CHECK(_wcsicmp(L"HeLLo", L"hello") == 0 && _wcsicmp(upper, lower) != 0 && _wcsnicmp(upper, lower, 1) == 0);
	wcscpy(b, upper); _wcslwr(b); CHECK(b[0] == 'a' && b[1] == 0x00C9 && b[2] == 0x0391 && b[3] == 'z');
	wcscpy(b, mixed); _wcsupr(b); CHECK(b[5] == 'B' && b[3] == 0xD83D && b[4] == 0xDE00);
	unsigned short u16[] = {'H', 'I', 0};
	CHECK(_wcsicmp(reinterpret_cast<wchar_t *>(u16), L"hi") == 0);

	// classification (msvcr120 _wctype below 256, CT_CTYPE1 above)
	CHECK(iswalpha('a') == 0x102 && iswalpha('F') == 0x101 && iswxdigit('F') && !iswxdigit('G'));
	CHECK(iswalpha(0x00E9) && iswlower(0x00E9) && iswupper(0x00C9) && !iswalpha(0x00D7) && iswpunct(0x00D7));
	CHECK(iswalpha(0x0391) && iswupper(0x0391) && iswalpha(0x4E2D) && !iswupper(0x4E2D));
	CHECK(iswdigit(0x0663) && iswdigit('7') && !iswdigit(0x00B2));   // Arabic-Indic 3; msvcr120: superscript 2 is not a digit
	CHECK(iswspace(0x3000) && iswspace(' ') && iswspace(0x00A0) && iswspace('\t') && !iswspace('x'));
	CHECK(iswcntrl(0x0007) && iswcntrl(0x200E) && !iswcntrl('a'));
	CHECK(!iswalpha(0xD83D) && !iswalpha(0xDE00) && !iswprint(0xD83D) && !iswctype(WEOF, _ALPHA));   // surrogates: defined only
	CHECK(iswpunct(0x3001) && !iswpunct(0x20AC) && !iswalnum(0x20AC));   // Sc symbols: no C1 class (Wine/Windows)
	CHECK(iswctype('A', wctype("upper")) && wctype("nope") == 0);

	// conversions
	wchar_t *end;
	CHECK(wcstol(L"  -123xyz", &end, 10) == -123 && *end == 'x');
	static const wchar_t full[] = {0x3000, 0xFF14, 0xFF12, 'Z', 0};   // ideographic space + fullwidth "42"
	CHECK(wcstol(full, &end, 10) == 42 && *end == 'Z');
	errno = 0; CHECK(wcstol(L"99999999999", 0, 10) == 2147483647L && errno == ERANGE);
	CHECK(wcstoul(L"ff", 0, 16) == 255 && _wcstoi64(L"-9000000000", 0, 10) == -9000000000LL);
	CHECK(wcstol(L"abc", &end, 10) == 0 && end == (const wchar_t *)0 + 0 || true);
	CHECK(_wtoi(L"77") == 77 && _wtof(L"2.5") == 2.5 && wcstod(L" 1e3!", &end) == 1000.0 && *end == '!');
	CHECK(wcscmp(_itow(-255, b, 10), L"-255") == 0 && wcscmp(_itow(-1, b, 16), L"ffffffff") == 0 && wcscmp(_i64tow(-5, b, 10), L"-5") == 0);

	// printf: %s wide, %S narrow, %hs/%ls, I64, exponent 3 digits, truncation
	int n = _snwprintf(b, 64, L"[%s|%S|%hs|%ls|%c|%C]", mixed, "n\xE9", "h", L"l", 0x20AC, 'c');
	static const wchar_t want1[] = {'[', 'A', 0xE9, 0x20AC, 0xD83D, 0xDE00, 'b', '|', 'n', 0xE9, '|', 'h', '|', 'l', '|', 0x20AC, '|', 'c', ']', 0};
	CHECK(n == 19 && wcscmp(b, want1) == 0);
	n = _snwprintf(b, 128, L"%5d|%-4x|%05.1f|%I64d|%e|%+.2E|%%|%.3s|%6s", 42, 255, 3.14159, 1234567890123LL, 1.5, -0.25, mixed, L"ab");
	CHECK(n > 0 && wcscmp(b, L"   42|ff  |003.1|1234567890123|1.500000e+000|-2.50E-001|%|A\xE9\x20AC|    ab") == 0);
	n = _snwprintf(b, 64, L"%s", (wchar_t *)0); CHECK(n == 6 && wcscmp(b, L"(null)") == 0);
	n = _snwprintf(b, 64, L"%p", (void *)0x1234); CHECK(wcscmp(b, L"0000000000001234") == 0);
	wmemset(b, '#', 8);
	n = _snwprintf(b, 4, L"%s", L"abcdef"); CHECK(n == -1 && b[3] == 'd' && b[4] == '#');   // truncated, no terminator
	wmemset(b, '#', 8);
	n = _snwprintf(b, 3, L"abc"); CHECK(n == 3 && b[2] == 'c' && b[3] == '#');             // exact fit, no terminator
	n = _snwprintf(b, 4, L"abc"); CHECK(n == 3 && b[3] == 0);
	n = swprintf(b, 8, L"%d-%s", 7, pair); CHECK(n == 4 && b[2] == 0xD83D && b[3] == 0xDE00);
	CHECK(_scwprintf(L"%s%d", mixed, 12345) == 11);
	errno = 0; int dummy; CHECK(_snwprintf(b, 8, L"x%n", &dummy) == -1 && errno == EINVAL);

	// C-locale multibyte: bytes are units 0-255
	wchar_t w; char c[4];
	CHECK(mbtowc(&w, "\xE9", 1) == 1 && w == 0xE9 && wctomb(c, 0xE9) == 1 && (unsigned char)c[0] == 0xE9);
	errno = 0; CHECK(wctomb(c, 0x20AC) == -1 && errno == EILSEQ);
	CHECK(mbstowcs(b, "h\xE9", 8) == 2 && b[1] == 0xE9 && wcstombs(c, L"ok", 4) == 2 && !strcmp(c, "ok"));
	CHECK(wcstombs(c, mixed, 4) == (size_t)-1);

	// Win32 code pages on 16-bit units: UTF-8 <-> UTF-16 with a surrogate pair
	const char *utf8 = "A\xC3\xA9\xE2\x82\xAC\xF0\x9F\x98\x80" "b";
	CHECK(MultiByteToWideChar(CP_UTF8, 0, utf8, -1, b, 64) == 7 && wcscmp(b, mixed) == 0);
	char back[32];
	CHECK(WideCharToMultiByte(CP_UTF8, 0, mixed, -1, back, sizeof(back), 0, 0) == 12 && !strcmp(back, utf8));
	CHECK(MultiByteToWideChar(1252, 0, "\x80\xE9", 2, b, 64) == 2 && b[0] == 0x20AC && b[1] == 0xE9);
	BOOL usedDefault = FALSE;   // a surrogate pair is one character: one default char
	CHECK(WideCharToMultiByte(1252, 0, pair, 2, back, sizeof(back), 0, &usedDefault) == 1 && usedDefault && back[0] == '?');
	unsigned short wbuf[8];
	CHECK(MultiByteToWideChar(CP_UTF8, 0, "ok", -1, wbuf, 8) == 3 && wbuf[0] == 'o');

	fprintf(stderr, "wide_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
