// crt_float_msvc_test: R2-W32-02. Numbers in text must have the digits native shows.
// native.tsv: <format, ~ for space> <IEEE bits> <text>, written by Microsoft's msvcr120.dll 12.0.21005.1 (sha256
// ad32240b...) through _snprintf; crt_float_msvc_gen.py makes the cases.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <stdio.h>
#include <string.h>
#include <stdarg.h>
#include <wchar.h>
#include <sstream>
#include <iomanip>
#include <emscripten.h>
static int checks, fails;
static void eq(const char *what, const char *got, const char *want)
{
	++checks;
	if (strcmp(got, want)) { if (++fails <= 25) printf("FAIL %s: got [%s] native [%s]\n", what, got, want); }
}
// Too small a buffer, native meaning (WasmCrtSnprintf.h): -1, filled without a terminator.
static int shortBuffer(char *b, size_t n, const char *fmt, ...) { va_list a; va_start(a, fmt); int const r = vsnprintf(b, n, fmt, a); va_end(a); return r; }
int main()
{
	char line[1024], b[1024];
	FILE *const f = fopen("/native.tsv", "r");
	if (!f) { printf("FAIL no native.tsv\n"); return 1; }
	int rows = 0, wide = 0;
	while (fgets(line, sizeof(line), f))
	{
		line[strcspn(line, "\r\n")] = 0;
		char *const h = strchr(line, '\t'); if (!h) continue; *h = 0;
		char *const want = strchr(h + 1, '\t'); if (!want) continue; *want = 0;
		for (char *c = line; *c; ++c) if (*c == '~') *c = ' ';
		unsigned long long bits = strtoull(h + 1, 0, 16); double d; memcpy(&d, &bits, 8);
		snprintf(b, sizeof(b), line, d);
		char what[128]; snprintf(what, sizeof(what), "%s %s", line, h + 1);
		eq(what, b, want + 1); ++rows;
		wchar_t wf[32], wb[1024]; int i = 0; for (; line[i]; ++i) wf[i] = line[i]; wf[i] = 0;      // the wide family: the same text
		swprintf(wb, 1024, wf, d); for (i = 0; wb[i]; ++i) b[i] = static_cast<char>(wb[i]); b[i] = 0;
		snprintf(what, sizeof(what), "wide %s %s", line, h + 1); eq(what, b, want + 1); ++wide;
	}
	fclose(f);
	#define FMT(want, ...) do { snprintf(b, sizeof(b), __VA_ARGS__); eq(#__VA_ARGS__, b, want); } while (0)
	// Client text named in the row, and floats among other arguments of every size.
	FMT("183", "%.0f", 730 * 0.25 + 0.0);                       // schematic amount
	FMT("4.3", "%.1f", 17 / 4.0);                               // chronicle rating
	FMT("a 7 0.3 x 12345678901234 1.5 99%", "%s %d %.1f %c %I64u %.1f %d%%", "a", 7, 0.25, 'x', 12345678901234ULL, 1.45, 99);
	FMT("[    3|3    |00003] tail 5", "[%*.*f|%-*.0f|%05.0f] tail %hd", 5, 0, 2.5, 5, 2.5, 2.5, static_cast<short>(5));
	FMT("-9 0.13 18446744073709551615 0.13", "%ld %.2f %zu %.2f", -9L, 0.125, static_cast<size_t>(-1), 0.125);
	FMT("100% 0.5", "%d%% %.1f", 100, 0.45);
	{ std::string longText(700, 'y'); snprintf(b, sizeof(b), "%s%.1f", longText.c_str(), 0.25); eq("long text", b, (longText + "0.3").c_str()); }
	{ char s[4]; memset(s, '#', sizeof(s)); int const n = shortBuffer(s, 4, "%.2f!", 0.125); ++checks; if (n != -1 || memcmp(s, "0.13", 4)) { ++fails; printf("FAIL short buffer: %d\n", n); } }
	{ sprintf(b, "%.1f/%.1f", 0.25, 0.75); eq("sprintf", b, "0.3/0.8"); }
	{ FILE *const t = fopen("/t.txt", "w"); int const n = fprintf(t, "v=%.1f;%s\n", 0.25, "z"); fclose(t); FILE *const r = fopen("/t.txt", "r"); fgets(b, sizeof(b), r); fclose(r); eq("fprintf", b, "v=0.3;z\n"); ++checks; if (n != 8) { ++fails; printf("FAIL fprintf returned %d\n", n); } }
	{ std::ostringstream o; o << std::fixed << std::setprecision(1) << 0.25 << ' ' << 1.45 << ' ' << std::setprecision(0) << 2.5; eq("ostream", o.str().c_str(), "0.3 1.5 3"); }
	#define TIME(name, ...) do { double const t0 = emscripten_get_now(); for (int i = 0; i < 300000; ++i) snprintf(b, sizeof(b), __VA_ARGS__); printf("time %s: %.0f ns\n", name, (emscripten_get_now() - t0) / 300000 * 1e6); } while (0)
	TIME("%.1f plain", "%.1f", i * 0.37 + 0.011);
	TIME("%.1f tie", "%.1f", i + 0.25);
	TIME("%d %s", "%d %s", i, "abc");
	printf("crt_float_msvc_test: %d checks, %d failures (%d native rows, %d wide)\n", checks, fails, rows, wide);
	return fails || rows < 10000 ? 1 : 0;
}
