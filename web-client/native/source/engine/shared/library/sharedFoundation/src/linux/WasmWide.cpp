#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
// WasmWide.cpp - MSVC (msvcr120, x64) wide-character CRT on 16-bit wchar_t
// (win32 worker). See platform/wasm/win32/include/win32api/WasmWide.h for
// the semantics. Compiles to nothing while wchar_t is 32-bit.
// ======================================================================

#include <wchar.h>
#include <wctype.h>
// explicit: STLport's <wchar.h> goes to the native header directly, past the shim
#include "../../../../../../wasm/win32/include/win32api/WasmWide.h"

#if defined(__SIZEOF_WCHAR_T__) && __SIZEOF_WCHAR_T__ == 2

#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "WasmWctype.inc"

typedef unsigned short U;

// ---------------------------------------------------------------- strings

extern "C" size_t wcslen(const wchar_t *s) { const wchar_t *p = s; while (*p) ++p; return static_cast<size_t>(p - s); }
extern "C" size_t wcsnlen(const wchar_t *s, size_t n) { size_t i = 0; while (i < n && s[i]) ++i; return i; }
extern "C" wchar_t *wcscpy(wchar_t *d, const wchar_t *s) { wchar_t *r = d; while ((*d++ = *s++) != 0) {} return r; }
extern "C" wchar_t *wcsncpy(wchar_t *d, const wchar_t *s, size_t n)
{
	size_t i = 0;
	for (; i < n && s[i]; ++i) d[i] = s[i];
	for (; i < n; ++i) d[i] = 0;
	return d;
}
extern "C" wchar_t *wcscat(wchar_t *d, const wchar_t *s) { wcscpy(d + wcslen(d), s); return d; }
extern "C" wchar_t *wcsncat(wchar_t *d, const wchar_t *s, size_t n)
{
	wchar_t *p = d + wcslen(d);
	while (n-- && *s) *p++ = *s++;
	*p = 0;
	return d;
}
extern "C" int wcscmp(const wchar_t *a, const wchar_t *b)
{
	while (*a && *a == *b) { ++a; ++b; }
	return static_cast<U>(*a) < static_cast<U>(*b) ? -1 : (static_cast<U>(*a) > static_cast<U>(*b) ? 1 : 0);
}
extern "C" int wcsncmp(const wchar_t *a, const wchar_t *b, size_t n)
{
	if (!n) return 0;
	while (--n && *a && *a == *b) { ++a; ++b; }
	return static_cast<U>(*a) < static_cast<U>(*b) ? -1 : (static_cast<U>(*a) > static_cast<U>(*b) ? 1 : 0);
}
// "C" locale collation is code-unit order
extern "C" int wcscoll(const wchar_t *a, const wchar_t *b) { return wcscmp(a, b); }
extern "C" size_t wcsxfrm(wchar_t *d, const wchar_t *s, size_t n)
{
	size_t const len = wcslen(s);
	if (d && len < n) wcscpy(d, s);
	return len;
}
extern "C" wchar_t *wcschr(const wchar_t *s, wchar_t c)
{
	for (;; ++s) { if (*s == c) return const_cast<wchar_t *>(s); if (!*s) return 0; }
}
extern "C" wchar_t *wcsrchr(const wchar_t *s, wchar_t c)
{
	const wchar_t *r = 0;
	for (;; ++s) { if (*s == c) r = s; if (!*s) return const_cast<wchar_t *>(r); }
}
extern "C" wchar_t *wcsstr(const wchar_t *s, const wchar_t *f)
{
	if (!*f) return const_cast<wchar_t *>(s);
	size_t const n = wcslen(f);
	for (; *s; ++s) if (*s == *f && !wcsncmp(s, f, n)) return const_cast<wchar_t *>(s);
	return 0;
}
extern "C" size_t wcsspn(const wchar_t *s, const wchar_t *set)
{
	size_t i = 0;
	while (s[i] && wcschr(set, s[i])) ++i;
	return i;
}
extern "C" size_t wcscspn(const wchar_t *s, const wchar_t *set)
{
	size_t i = 0;
	while (s[i] && !wcschr(set, s[i])) ++i;
	return i;
}
extern "C" wchar_t *wcspbrk(const wchar_t *s, const wchar_t *set)
{
	s += wcscspn(s, set);
	return *s ? const_cast<wchar_t *>(s) : 0;
}
extern "C" wchar_t *wcstok_s(wchar_t *s, const wchar_t *delim, wchar_t **context)
{
	if (!context || !delim || (!s && !*context)) { errno = EINVAL; return 0; }
	if (!s) s = *context;
	s += wcsspn(s, delim);
	if (!*s) { *context = s; return 0; }
	wchar_t *e = s + wcscspn(s, delim);
	if (*e) *e++ = 0;
	*context = e;
	return s;
}
extern "C" wchar_t *wcstok(wchar_t *s, const wchar_t *delim, wchar_t **context)
{
	static __thread wchar_t *own;
	return wcstok_s(s, delim, context ? context : &own);
}
// msvcr120 wcstok(s, delim): per-thread context
static __thread wchar_t *s_wcstokContext;
wchar_t *wcstok(wchar_t *s, const wchar_t *delim)
{
	if (!s && !s_wcstokContext) return 0;
	return wcstok_s(s, delim, &s_wcstokContext);
}
extern "C" wchar_t *_wcsdup(const wchar_t *s)
{
	if (!s) return 0;
	size_t const n = wcslen(s) + 1;
	wchar_t *d = static_cast<wchar_t *>(malloc(n * sizeof(wchar_t)));
	if (d) memcpy(d, s, n * sizeof(wchar_t));
	return d;
}
extern "C" wchar_t *wcsdup(const wchar_t *s) { return _wcsdup(s); }

static inline U foldLower(U c) { return (c >= 'A' && c <= 'Z') ? static_cast<U>(c + 32) : c; }
static inline U foldUpper(U c) { return (c >= 'a' && c <= 'z') ? static_cast<U>(c - 32) : c; }

extern "C" int _wcsicmp(const wchar_t *a, const wchar_t *b)
{
	if (!a || !b) { errno = EINVAL; return INT_MAX; }   // _NLSCMPERROR
	U x, y;
	do { x = foldLower(*a++); y = foldLower(*b++); } while (x && x == y);
	return static_cast<int>(x) - static_cast<int>(y);
}
extern "C" int _wcsnicmp(const wchar_t *a, const wchar_t *b, size_t n)
{
	if (!n) return 0;
	if (!a || !b) { errno = EINVAL; return INT_MAX; }
	U x, y;
	do { x = foldLower(*a++); y = foldLower(*b++); } while (--n && x && x == y);
	return static_cast<int>(x) - static_cast<int>(y);
}
extern "C" int _wcsicoll(const wchar_t *a, const wchar_t *b) { return _wcsicmp(a, b); }
extern "C" wchar_t *_wcslwr(wchar_t *s) { for (wchar_t *p = s; *p; ++p) *p = foldLower(*p); return s; }
extern "C" wchar_t *_wcsupr(wchar_t *s) { for (wchar_t *p = s; *p; ++p) *p = foldUpper(*p); return s; }
extern "C" wchar_t *_wcsrev(wchar_t *s)
{
	size_t n = wcslen(s);
	for (size_t i = 0; i < n / 2; ++i) { wchar_t t = s[i]; s[i] = s[n - 1 - i]; s[n - 1 - i] = t; }
	return s;
}
extern "C" wchar_t *_wcsset(wchar_t *s, wchar_t c) { for (wchar_t *p = s; *p; ++p) *p = c; return s; }
extern "C" wchar_t *_wcsnset(wchar_t *s, wchar_t c, size_t n) { for (wchar_t *p = s; n-- && *p; ++p) *p = c; return s; }

extern "C" wchar_t *wmemcpy(wchar_t *d, const wchar_t *s, size_t n) { return static_cast<wchar_t *>(memcpy(d, s, n * sizeof(wchar_t))); }
extern "C" wchar_t *wmemmove(wchar_t *d, const wchar_t *s, size_t n) { return static_cast<wchar_t *>(memmove(d, s, n * sizeof(wchar_t))); }
extern "C" wchar_t *wmemset(wchar_t *d, wchar_t c, size_t n) { for (size_t i = 0; i < n; ++i) d[i] = c; return d; }
extern "C" int wmemcmp(const wchar_t *a, const wchar_t *b, size_t n)
{
	for (size_t i = 0; i < n; ++i) if (a[i] != b[i]) return static_cast<U>(a[i]) < static_cast<U>(b[i]) ? -1 : 1;
	return 0;
}
extern "C" wchar_t *wmemchr(const wchar_t *s, wchar_t c, size_t n)
{
	for (size_t i = 0; i < n; ++i) if (s[i] == c) return const_cast<wchar_t *>(s + i);
	return 0;
}

// ---------------------------------------------------------------- ctype

static inline unsigned short ctype1(wint_t c)
{
	U const u = static_cast<U>(c);
	return s_wctypeBlocks[s_wctypeIndex[u >> 8]][u & 0xff];
}
extern "C" int iswctype(wint_t c, wctype_t type)
{
	if (static_cast<U>(c) == 0xFFFF) return 0;   // WEOF
	return ctype1(c) & static_cast<unsigned short>(type);
}
extern "C" int is_wctype(wint_t c, wctype_t type) { return iswctype(c, type); }
extern "C" int iswalpha(wint_t c)  { return iswctype(c, _ALPHA); }
extern "C" int iswupper(wint_t c)  { return iswctype(c, _UPPER); }
extern "C" int iswlower(wint_t c)  { return iswctype(c, _LOWER); }
extern "C" int iswdigit(wint_t c)  { return iswctype(c, _DIGIT); }
extern "C" int iswxdigit(wint_t c) { return iswctype(c, _HEX); }
extern "C" int iswspace(wint_t c)  { return iswctype(c, _SPACE); }
extern "C" int iswpunct(wint_t c)  { return iswctype(c, _PUNCT); }
extern "C" int iswalnum(wint_t c)  { return iswctype(c, _ALPHA | _DIGIT); }
extern "C" int iswprint(wint_t c)  { return iswctype(c, _ALPHA | _BLANK | _DIGIT | _PUNCT); }
extern "C" int iswgraph(wint_t c)  { return iswctype(c, _ALPHA | _DIGIT | _PUNCT); }
extern "C" int iswcntrl(wint_t c)  { return iswctype(c, _CONTROL); }
extern "C" int iswblank(wint_t c)  { return (static_cast<U>(c) == '\t') ? _BLANK : iswctype(c, _BLANK); }
extern "C" int iswascii(wint_t c)  { return static_cast<U>(c) < 0x80; }
extern "C" wctype_t wctype(const char *name)
{
	static const struct { const char *n; unsigned short m; } t[] = {
		{"alnum", _ALPHA | _DIGIT}, {"alpha", _ALPHA}, {"cntrl", _CONTROL}, {"digit", _DIGIT},
		{"graph", _ALPHA | _DIGIT | _PUNCT}, {"lower", _LOWER}, {"print", _ALPHA | _BLANK | _DIGIT | _PUNCT},
		{"punct", _PUNCT}, {"blank", _BLANK}, {"space", _SPACE}, {"upper", _UPPER}, {"xdigit", _HEX}};
	for (size_t i = 0; name && i < sizeof(t) / sizeof(t[0]); ++i) if (!strcmp(name, t[i].n)) return t[i].m;
	return 0;
}
extern "C" wint_t towlower(wint_t c) { return foldLower(static_cast<U>(c)); }
extern "C" wint_t towupper(wint_t c) { return foldUpper(static_cast<U>(c)); }

// ---------------------------------------------------------------- C-locale multibyte (bytes are units 0-255)

extern "C" int mbtowc(wchar_t *wc, const char *s, size_t n)
{
	if (!s) return 0;
	if (!n) return -1;
	if (wc) *wc = static_cast<unsigned char>(*s);
	return *s ? 1 : 0;
}
extern "C" int wctomb(char *s, wchar_t wc)
{
	if (!s) return 0;
	if (static_cast<U>(wc) > 0xff) { errno = EILSEQ; return -1; }
	*s = static_cast<char>(wc);
	return 1;
}
extern "C" size_t mbstowcs(wchar_t *d, const char *s, size_t n)
{
	size_t const len = strlen(s);
	if (!d) return len;
	size_t i = 0;
	for (; i < n && s[i]; ++i) d[i] = static_cast<unsigned char>(s[i]);
	if (i < n) d[i] = 0;
	return i;
}
extern "C" size_t wcstombs(char *d, const wchar_t *s, size_t n)
{
	size_t i = 0;
	for (; s[i]; ++i) if (static_cast<U>(s[i]) > 0xff) { errno = EILSEQ; return static_cast<size_t>(-1); }
	if (!d) return i;
	size_t k = 0;
	for (; k < n && s[k]; ++k) d[k] = static_cast<char>(s[k]);
	if (k < n) d[k] = 0;
	return k;
}
extern "C" wint_t btowc(int c) { return (c == EOF) ? WEOF : static_cast<wint_t>(static_cast<unsigned char>(c)); }
extern "C" int wctob(wint_t c) { return (static_cast<U>(c) <= 0xff) ? static_cast<int>(static_cast<U>(c)) : EOF; }
extern "C" int mbsinit(const mbstate_t *) { return 1; }
extern "C" size_t mbrtowc(wchar_t *wc, const char *s, size_t n, mbstate_t *)
{
	if (!s) return 0;
	if (!n) return static_cast<size_t>(-2);
	if (wc) *wc = static_cast<unsigned char>(*s);
	return *s ? 1 : 0;
}
extern "C" size_t mbrlen(const char *s, size_t n, mbstate_t *st) { return mbrtowc(0, s, n, st); }
extern "C" size_t wcrtomb(char *s, wchar_t wc, mbstate_t *)
{
	if (!s) return 1;
	int const r = wctomb(s, wc);
	return r < 0 ? static_cast<size_t>(-1) : static_cast<size_t>(r);
}
extern "C" size_t mbsrtowcs(wchar_t *d, const char **s, size_t n, mbstate_t *)
{
	const char *p = *s;
	if (!d) return strlen(p);
	size_t i = 0;
	for (; i < n; ++i) { d[i] = static_cast<unsigned char>(p[i]); if (!p[i]) { *s = 0; return i; } }
	*s = p + i;
	return i;
}
extern "C" size_t wcsrtombs(char *d, const wchar_t **s, size_t n, mbstate_t *)
{
	const wchar_t *p = *s;
	size_t i = 0;
	for (;; ++i)
	{
		if (d && i >= n) { *s = p + i; return i; }
		if (static_cast<U>(p[i]) > 0xff) { errno = EILSEQ; if (d) *s = p + i; return static_cast<size_t>(-1); }
		if (d) d[i] = static_cast<char>(p[i]);
		if (!p[i]) { if (d) *s = 0; return i; }
	}
}

// ---------------------------------------------------------------- numbers

// Narrow the parseable prefix: ASCII as is, Unicode decimal digits (Nd,
// as MSVC _wchartodigit) to their ASCII value, other units stop parsing.
static size_t narrowNumber(const wchar_t *s, char *out, size_t size, bool decimalDigits)
{
	size_t i = 0;
	for (; s[i] && i + 1 < size; ++i)
	{
		U const c = static_cast<U>(s[i]);
		if (c < 0x80) { out[i] = static_cast<char>(c); continue; }
		int digit = -1;
		if (decimalDigits)
			for (size_t z = 0; z < sizeof(s_digitZeros) / sizeof(s_digitZeros[0]); ++z)
				if (c >= s_digitZeros[z] && c <= s_digitZeros[z] + 9) { digit = c - s_digitZeros[z]; break; }
		if (digit < 0)
		{
			if (iswspace(c) && i == 0) { out[i] = ' '; continue; }
			break;
		}
		out[i] = static_cast<char>('0' + digit);
	}
	out[i] = 0;
	return i;
}
// Leading white space is any iswspace unit (MSVC), not just ASCII
static const wchar_t *skipSpace(const wchar_t *s) { while (iswspace(*s)) ++s; return s; }

#define WIDE_STRTO(name, type, narrowfn) \
extern "C" type name(const wchar_t *s, wchar_t **end, int base) \
{ \
	const wchar_t *p = skipSpace(s); \
	char buf[256]; \
	narrowNumber(p, buf, sizeof(buf), true); \
	char *e = buf; \
	type const r = narrowfn(buf, &e, base); \
	if (end) *end = const_cast<wchar_t *>(e == buf ? s : p + (e - buf)); \
	return r; \
}
#if defined(__wasm64__)
// wasm64 (LP64): 32-bit long range as MSVC x64 (LLP64); see WasmCrtNames.h / WasmCrt.cpp.
extern "C" long          swg_crt_strtol32(const char *str, char **end, int base);
extern "C" unsigned long swg_crt_strtoul32(const char *str, char **end, int base);
WIDE_STRTO(wcstol, long, swg_crt_strtol32)
WIDE_STRTO(wcstoul, unsigned long, swg_crt_strtoul32)
#else
WIDE_STRTO(wcstol, long, strtol)
WIDE_STRTO(wcstoul, unsigned long, strtoul)
#endif
WIDE_STRTO(wcstoll, long long, strtoll)
WIDE_STRTO(wcstoull, unsigned long long, strtoull)
WIDE_STRTO(_wcstoi64, long long, strtoll)
WIDE_STRTO(_wcstoui64, unsigned long long, strtoull)

extern "C" double wcstod(const wchar_t *s, wchar_t **end)
{
	const wchar_t *p = skipSpace(s);
	char buf[512];
	narrowNumber(p, buf, sizeof(buf), false);
	char *e = buf;
	double const r = strtod(buf, &e);
	if (end) *end = const_cast<wchar_t *>(e == buf ? s : p + (e - buf));
	return r;
}
extern "C" float wcstof(const wchar_t *s, wchar_t **end)
{
	const wchar_t *p = skipSpace(s);
	char buf[512];
	narrowNumber(p, buf, sizeof(buf), false);
	char *e = buf;
	float const r = strtof(buf, &e);
	if (end) *end = const_cast<wchar_t *>(e == buf ? s : p + (e - buf));
	return r;
}
// wcstold completes the set musl's wcstod.o defines (wcstof/wcstod/wcstold), so
// that object is never pulled in beside these. MSVC long double is double; the
// wasm32 ABI type is wider, filled from the same parse.
extern "C" long double wcstold(const wchar_t *s, wchar_t **end)
{
	const wchar_t *p = skipSpace(s);
	char buf[512];
	narrowNumber(p, buf, sizeof(buf), false);
	char *e = buf;
	long double const r = strtold(buf, &e);
	if (end) *end = const_cast<wchar_t *>(e == buf ? s : p + (e - buf));
	return r;
}
// _wtoi/_wtol: wcstol without errno-visible differences (MSVC: same overflow clamp)
extern "C" int _wtoi(const wchar_t *s) { return static_cast<int>(wcstol(s, 0, 10)); }
extern "C" long _wtol(const wchar_t *s) { return wcstol(s, 0, 10); }
extern "C" long long _wtoi64(const wchar_t *s) { return _wcstoi64(s, 0, 10); }
extern "C" double _wtof(const wchar_t *s) { return wcstod(s, 0); }

static wchar_t *toWide(unsigned long long v, bool negative, wchar_t *buf, int radix)
{
	if (!buf) { errno = EINVAL; return 0; }
	if (radix < 2 || radix > 36) { errno = EINVAL; buf[0] = 0; return buf; }
	wchar_t tmp[72];
	int n = 0;
	do { int const d = static_cast<int>(v % static_cast<unsigned>(radix)); tmp[n++] = static_cast<wchar_t>(d < 10 ? '0' + d : 'a' + d - 10); v /= static_cast<unsigned>(radix); } while (v);
	wchar_t *p = buf;
	if (negative) *p++ = '-';
	while (n) *p++ = tmp[--n];
	*p = 0;
	return buf;
}
// MSVC: the sign is written only in radix 10; otherwise the bits are unsigned
extern "C" wchar_t *_itow(int v, wchar_t *buf, int radix)
{ return (radix == 10 && v < 0) ? toWide(0ull - static_cast<unsigned long long>(static_cast<long long>(v)), true, buf, radix) : toWide(static_cast<unsigned int>(v), false, buf, radix); }
extern "C" wchar_t *_ltow(long v, wchar_t *buf, int radix) { return _itow(static_cast<int>(v), buf, radix); }
extern "C" wchar_t *_ultow(unsigned long v, wchar_t *buf, int radix) { return toWide(v, false, buf, radix); }
extern "C" wchar_t *_i64tow(long long v, wchar_t *buf, int radix)
{ return (radix == 10 && v < 0) ? toWide(0ull - static_cast<unsigned long long>(v), true, buf, radix) : toWide(static_cast<unsigned long long>(v), false, buf, radix); }
extern "C" wchar_t *_ui64tow(unsigned long long v, wchar_t *buf, int radix) { return toWide(v, false, buf, radix); }

// ---------------------------------------------------------------- printf

namespace
{
	struct Sink
	{
		wchar_t *buf;
		size_t cap;     // units available in buf
		size_t total;   // units produced
		void put(wchar_t c) { if (total < cap) buf[total] = c; ++total; }
		void put(const wchar_t *s, size_t n) { for (size_t i = 0; i < n; ++i) put(s[i]); }
		void pad(wchar_t c, int n)
		{
			if (n <= 0) return;
			if (total < cap)
			{
				size_t const room = cap - total;
				size_t const write = static_cast<size_t>(n) < room ? static_cast<size_t>(n) : room;
				for (size_t i = 0; i < write; ++i) buf[total + i] = c;
			}
			total += static_cast<size_t>(n);
		}
		void putAscii(const char *s, size_t n) { for (size_t i = 0; i < n; ++i) put(static_cast<wchar_t>(static_cast<unsigned char>(s[i]))); }
	};

	// msvcr120 prints at least three exponent digits ("1.5e+000")
	size_t widenExponent(char *s, size_t n, size_t size)
	{
		char *e = 0;
		for (size_t i = 0; i < n; ++i) if (s[i] == 'e' || s[i] == 'E') e = s + i;
		if (!e || !(e[1] == '+' || e[1] == '-')) return n;
		char *digits = e + 2;
		size_t const have = n - static_cast<size_t>(digits - s);
		if (have >= 3 || n + (3 - have) + 1 > size) return n;
		size_t const add = 3 - have;
		memmove(digits + add, digits, have + 1);
		for (size_t i = 0; i < add; ++i) digits[i] = '0';
		return n + add;
	}

	// Emit a numeric field already formatted without width; apply width with
	// '-' / '0' like the CRT (zeros after sign and 0x prefix).
	void emitPadded(Sink &out, const char *s, size_t n, int width, bool left, bool zero)
	{
		int const padding = width - static_cast<int>(n);
		if (padding <= 0) { out.putAscii(s, n); return; }
		if (left) { out.putAscii(s, n); out.pad(' ', padding); return; }
		if (!zero) { out.pad(' ', padding); out.putAscii(s, n); return; }
		size_t prefix = 0;
		if (prefix < n && (s[prefix] == '-' || s[prefix] == '+' || s[prefix] == ' ')) ++prefix;
		if (prefix + 1 < n && s[prefix] == '0' && (s[prefix + 1] == 'x' || s[prefix + 1] == 'X')) prefix += 2;
		out.putAscii(s, prefix);
		out.pad('0', padding);
		out.putAscii(s + prefix, n - prefix);
	}
}

static int formatWide(Sink &out, const wchar_t *fmt, va_list args)
{
	va_list ap;
	va_copy(ap, args);
	for (const wchar_t *f = fmt; *f; ++f)
	{
		if (*f != '%') { out.put(*f); continue; }
		const wchar_t *const start = f++;
		if (*f == '%') { out.put('%'); continue; }

		bool left = false, plus = false, space = false, alt = false, zero = false;
		for (;; ++f)
		{
			if (*f == '-') left = true; else if (*f == '+') plus = true; else if (*f == ' ') space = true;
			else if (*f == '#') alt = true; else if (*f == '0') zero = true; else break;
		}
		int width = -1, precision = -1;
		if (*f == '*') { width = va_arg(ap, int); if (width < 0) { left = true; width = (width == INT_MIN) ? INT_MAX : -width; } ++f; }
		else if (*f >= '0' && *f <= '9') { width = 0; while (*f >= '0' && *f <= '9') { int const d = *f++ - '0'; width = width <= (INT_MAX - d) / 10 ? width * 10 + d : INT_MAX; } }
		if (*f == '.')
		{
			++f; precision = 0;
			if (*f == '*') { precision = va_arg(ap, int); if (precision < 0) precision = -1; ++f; }
			else while (*f >= '0' && *f <= '9') { int const d = *f++ - '0'; precision = precision <= (INT_MAX - d) / 10 ? precision * 10 + d : INT_MAX; }
		}
		// size: 0 int, 'h' short, 'H' char, 'l' long, 'q' 64-bit, 'z' size_t, 'L' long double, 'w' wide
		char size = 0;
		bool narrowText = false, wideText = false;
		if (*f == 'h') { ++f; if (*f == 'h') { ++f; size = 'H'; } else size = 'h'; narrowText = true; }
		else if (*f == 'l') { ++f; if (*f == 'l') { ++f; size = 'q'; } else { size = 'l'; wideText = true; } }
		else if (*f == 'w') { ++f; wideText = true; }
		else if (*f == 'L') { ++f; size = 'L'; }
		else if (*f == 'j') { ++f; size = 'q'; }
		else if (*f == 'z' || *f == 't') { ++f; size = 'z'; }
		else if (*f == 'I')
		{
			if (f[1] == '6' && f[2] == '4') { f += 3; size = 'q'; }
			else if (f[1] == '3' && f[2] == '2') { f += 3; size = 0; }
			else { ++f; size = 'z'; }
		}
		wchar_t const conv = *f;
		if (!conv) { f = start + wcslen(start) - 1; break; }

		char spec[32];
		int sp = 0;
		spec[sp++] = '%';
		if (left) spec[sp++] = '-';
		if (plus) spec[sp++] = '+';
		if (space) spec[sp++] = ' ';
		if (alt) spec[sp++] = '#';
		char tmp[512];
		int n = 0;

		switch (conv)
		{
			case 'd': case 'i': case 'o': case 'u': case 'x': case 'X':
			{
				if (precision >= 0) sp += snprintf(spec + sp, sizeof(spec) - sp, ".%d", precision);
				spec[sp++] = 'l'; spec[sp++] = 'l'; spec[sp++] = static_cast<char>(conv); spec[sp] = 0;
				bool const isSigned = (conv == 'd' || conv == 'i');
				long long v;
				switch (size)
				{
					case 'q': v = va_arg(ap, long long); break;
					case 'l': v = isSigned ? static_cast<long long>(va_arg(ap, long)) : static_cast<long long>(va_arg(ap, unsigned long)); break;
					case 'z': v = isSigned ? static_cast<long long>(va_arg(ap, ptrdiff_t)) : static_cast<long long>(va_arg(ap, size_t)); break;
					case 'h': v = isSigned ? static_cast<short>(va_arg(ap, int)) : static_cast<unsigned short>(va_arg(ap, int)); break;
					case 'H': v = isSigned ? static_cast<signed char>(va_arg(ap, int)) : static_cast<unsigned char>(va_arg(ap, int)); break;
					default:  v = isSigned ? static_cast<long long>(va_arg(ap, int)) : static_cast<long long>(va_arg(ap, unsigned int)); break;
				}
				n = snprintf(tmp, sizeof(tmp), spec, v);
				if (n < 0) n = 0;
				if (n >= static_cast<int>(sizeof(tmp))) n = sizeof(tmp) - 1;
				emitPadded(out, tmp, static_cast<size_t>(n), width, left, zero && precision < 0);
				break;
			}
			case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': case 'a': case 'A':
			{
				if (precision >= 0) sp += snprintf(spec + sp, sizeof(spec) - sp, ".%d", precision);
				spec[sp++] = static_cast<char>(conv); spec[sp] = 0;
				double const v = (size == 'L') ? static_cast<double>(va_arg(ap, long double)) : va_arg(ap, double);
				n = snprintf(tmp, sizeof(tmp), spec, v);
				if (n < 0) n = 0;
				if (n >= static_cast<int>(sizeof(tmp))) n = sizeof(tmp) - 1;
				if (conv != 'a' && conv != 'A' && isfinite(v)) n = static_cast<int>(widenExponent(tmp, static_cast<size_t>(n), sizeof(tmp)));
				emitPadded(out, tmp, static_cast<size_t>(n), width, left, zero);   // also 1.#INF, as native
				break;
			}
			case 'p':
			{
				// MSVC x64: 16 upper-case hex digits, no prefix
				n = snprintf(tmp, sizeof(tmp), "%016llX", static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(va_arg(ap, void *))));
				emitPadded(out, tmp, static_cast<size_t>(n), width, left, false);
				break;
			}
			case 'c': case 'C':
			{
				bool const narrow = narrowText || (conv == 'C' && !wideText);
				wchar_t const c = narrow ? static_cast<wchar_t>(static_cast<unsigned char>(va_arg(ap, int))) : static_cast<wchar_t>(va_arg(ap, int));
				if (!left) out.pad(zero ? '0' : ' ', width - 1);
				out.put(c);
				if (left) out.pad(' ', width - 1);
				break;
			}
			case 's': case 'S':
			{
				bool const narrow = narrowText || (conv == 'S' && !wideText);
				void const *p = va_arg(ap, void const *);
				static const wchar_t nullText[] = {'(', 'n', 'u', 'l', 'l', ')', 0};
				size_t len;
				if (!p) { narrowText = false; len = 6; }
				else if (narrow) len = strlen(static_cast<const char *>(p));
				else len = wcslen(static_cast<const wchar_t *>(p));
				if (precision >= 0 && static_cast<size_t>(precision) < len) len = static_cast<size_t>(precision);
				int const padding = width - static_cast<int>(len);
				if (!left) out.pad(zero ? '0' : ' ', padding);
				if (!p) out.put(nullText, len);
				else if (narrow) out.putAscii(static_cast<const char *>(p), len);   // C locale: byte = unit
				else out.put(static_cast<const wchar_t *>(p), len);
				if (left) out.pad(' ', padding);
				break;
			}
			case 'n':
				// MSVC: %n is disabled; the invalid-parameter path returns -1 / EINVAL
				fprintf(stderr, "[crt] wide printf: %%n is not supported (MSVC invalid parameter)\n");
				va_end(ap);
				errno = EINVAL;
				return -1;
			default:
				fprintf(stderr, "[crt] wide printf: invalid conversion %%%lc (MSVC invalid parameter)\n", static_cast<wint_t>(conv) & 0x7f);
				va_end(ap);
				errno = EINVAL;
				return -1;
		}
	}
	va_end(ap);
	return 0;
}

extern "C" int _vsnwprintf(wchar_t *buf, size_t count, const wchar_t *fmt, va_list args)
{
	if (!fmt || (!buf && count)) { errno = EINVAL; return -1; }
	Sink out = {buf, count, 0};
	if (formatWide(out, fmt, args) < 0) { if (buf && count) buf[0] = 0; return -1; }
	if (out.total < count) { buf[out.total] = 0; return static_cast<int>(out.total); }
	if (out.total == count) return static_cast<int>(out.total);   // fits exactly: no terminator
	return -1;                                                  // truncated: no terminator
}
extern "C" int _snwprintf(wchar_t *buf, size_t count, const wchar_t *fmt, ...)
{
	va_list a; va_start(a, fmt); int const r = _vsnwprintf(buf, count, fmt, a); va_end(a); return r;
}
extern "C" int _vswprintf(wchar_t *buf, const wchar_t *fmt, va_list args) { return _vsnwprintf(buf, INT_MAX, fmt, args); }
extern "C" int _swprintf(wchar_t *buf, const wchar_t *fmt, ...)
{
	va_list a; va_start(a, fmt); int const r = _vswprintf(buf, fmt, a); va_end(a); return r;
}
// msvcr120: the C++ swprintf/vswprintf(buf, count, ...) are _snwprintf/_vsnwprintf
extern "C" int vswprintf(wchar_t *buf, size_t count, const wchar_t *fmt, va_list args) { return _vsnwprintf(buf, count, fmt, args); }
extern "C" int swprintf(wchar_t *buf, size_t count, const wchar_t *fmt, ...)
{
	va_list a; va_start(a, fmt); int const r = _vsnwprintf(buf, count, fmt, a); va_end(a); return r;
}
extern "C" int _vscwprintf(const wchar_t *fmt, va_list args)
{
	if (!fmt) { errno = EINVAL; return -1; }
	Sink out = {0, 0, 0};
	if (formatWide(out, fmt, args) < 0) return -1;
	return out.total > static_cast<size_t>(INT_MAX) ? -1 : static_cast<int>(out.total);
}
extern "C" int _scwprintf(const wchar_t *fmt, ...)
{
	va_list a; va_start(a, fmt); int const r = _vscwprintf(fmt, a); va_end(a); return r;
}

#endif // 16-bit wchar_t
