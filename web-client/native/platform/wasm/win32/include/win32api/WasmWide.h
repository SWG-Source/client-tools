// ======================================================================
// WasmWide.h - MSVC (msvcr120, x64) wide-character CRT on 16-bit wchar_t
//. Active only when wchar_t is 16-bit
// (-fshort-wchar, the native /Zc:wchar_t- layout). Implemented in
// sharedFoundation/src/linux/WasmWide.cpp; musl's 32-bit wide functions must
// never be linked (app/check-wide-link.sh checks the link map).
//
// Semantics are the MSVC "C" locale:
//  - isw*: c < 256 per the CRT _wctype table, else GetStringTypeW(CT_CTYPE1)
//    (generated table, Wine make_unicode rules); return the masked flags.
//  - towlower/towupper, _wcsicmp/_wcsnicmp/_wcslwr/_wcsupr: only A-Z/a-z.
//  - mbtowc/wctomb family: bytes are code units 0-255 (identity).
//  - printf family: %s/%c in a wide format are wide, %S/%C narrow, %hs/%ls,
//    %hc/%lc explicit; I64/I32/I size prefixes; %n refused (returns -1).
//  - _snwprintf/_vsnwprintf: -1 on truncation, no terminator when the
//    output does not fit; swprintf(buf, count, ...) is _snwprintf (msvcr120).
//  - WEOF is 0xFFFF, wint_t values are taken modulo 0x10000.
//  - UTF-16 surrogate pairs are two code units and pass through unchanged.
// ======================================================================
#ifndef INCLUDED_WasmWide_H
#define INCLUDED_WasmWide_H

#if defined(__SIZEOF_WCHAR_T__) && __SIZEOF_WCHAR_T__ == 2

#include <stddef.h>
#include <stdarg.h>

#include <wchar.h>
#include <wctype.h>

#undef WEOF
#define WEOF ((wint_t)0xFFFF)

#ifndef _WCTYPE_T_DEFINED
#define _WCTYPE_T_DEFINED
#endif

// MSVC ctype masks (iswctype / wctype)
#ifndef _UPPER
#define _UPPER   0x0001
#define _LOWER   0x0002
#define _DIGIT   0x0004
#define _SPACE   0x0008
#define _PUNCT   0x0010
#define _CONTROL 0x0020
#define _BLANK   0x0040
#define _HEX     0x0080
#define _LEADBYTE 0x8000
#define _ALPHA   (0x0100 | _UPPER | _LOWER)
#endif

/* musl defines some of these as C macros (iswdigit); MSVC semantics come from the functions */
#undef iswdigit
#undef iswalpha
#undef iswspace
#undef towlower
#undef towupper

#ifdef __cplusplus
extern "C" {
#endif

size_t   wcslen(const wchar_t *s);
size_t   wcsnlen(const wchar_t *s, size_t n);
wchar_t *wcscpy(wchar_t *d, const wchar_t *s);
wchar_t *wcsncpy(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wcscat(wchar_t *d, const wchar_t *s);
wchar_t *wcsncat(wchar_t *d, const wchar_t *s, size_t n);
int      wcscmp(const wchar_t *a, const wchar_t *b);
int      wcsncmp(const wchar_t *a, const wchar_t *b, size_t n);
int      wcscoll(const wchar_t *a, const wchar_t *b);
size_t   wcsxfrm(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wcschr(const wchar_t *s, wchar_t c);
wchar_t *wcsrchr(const wchar_t *s, wchar_t c);
wchar_t *wcsstr(const wchar_t *s, const wchar_t *f);
wchar_t *wcspbrk(const wchar_t *s, const wchar_t *set);
size_t   wcsspn(const wchar_t *s, const wchar_t *set);
size_t   wcscspn(const wchar_t *s, const wchar_t *set);
wchar_t *wcstok(wchar_t *s, const wchar_t *delim, wchar_t **context);   // C standard / wcstok_s order
wchar_t *wcstok_s(wchar_t *s, const wchar_t *delim, wchar_t **context);
wchar_t *_wcsdup(const wchar_t *s);
wchar_t *wcsdup(const wchar_t *s);
int      _wcsicmp(const wchar_t *a, const wchar_t *b);
int      _wcsnicmp(const wchar_t *a, const wchar_t *b, size_t n);
int      _wcsicoll(const wchar_t *a, const wchar_t *b);
wchar_t *_wcslwr(wchar_t *s);
wchar_t *_wcsupr(wchar_t *s);
wchar_t *_wcsrev(wchar_t *s);
wchar_t *_wcsset(wchar_t *s, wchar_t c);
wchar_t *_wcsnset(wchar_t *s, wchar_t c, size_t n);

wchar_t *wmemcpy(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wmemmove(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wmemset(wchar_t *d, wchar_t c, size_t n);
int      wmemcmp(const wchar_t *a, const wchar_t *b, size_t n);
wchar_t *wmemchr(const wchar_t *s, wchar_t c, size_t n);

long          wcstol(const wchar_t *s, wchar_t **end, int base);
unsigned long wcstoul(const wchar_t *s, wchar_t **end, int base);
long long     wcstoll(const wchar_t *s, wchar_t **end, int base);
unsigned long long wcstoull(const wchar_t *s, wchar_t **end, int base);
long long     _wcstoi64(const wchar_t *s, wchar_t **end, int base);
unsigned long long _wcstoui64(const wchar_t *s, wchar_t **end, int base);
double        wcstod(const wchar_t *s, wchar_t **end);
float         wcstof(const wchar_t *s, wchar_t **end);
long double   wcstold(const wchar_t *s, wchar_t **end);
int           _wtoi(const wchar_t *s);
long          _wtol(const wchar_t *s);
long long     _wtoi64(const wchar_t *s);
double        _wtof(const wchar_t *s);
wchar_t      *_itow(int v, wchar_t *buf, int radix);
wchar_t      *_ltow(long v, wchar_t *buf, int radix);
wchar_t      *_ultow(unsigned long v, wchar_t *buf, int radix);
wchar_t      *_i64tow(long long v, wchar_t *buf, int radix);
wchar_t      *_ui64tow(unsigned long long v, wchar_t *buf, int radix);

int      iswalpha(wint_t c);
int      iswupper(wint_t c);
int      iswlower(wint_t c);
int      iswdigit(wint_t c);
int      iswxdigit(wint_t c);
int      iswspace(wint_t c);
int      iswpunct(wint_t c);
int      iswalnum(wint_t c);
int      iswprint(wint_t c);
int      iswgraph(wint_t c);
int      iswcntrl(wint_t c);
int      iswblank(wint_t c);
int      iswascii(wint_t c);
int      iswctype(wint_t c, wctype_t type);
int      is_wctype(wint_t c, wctype_t type);
wctype_t wctype(const char *name);
wint_t   towlower(wint_t c);
wint_t   towupper(wint_t c);

int      mbtowc(wchar_t *wc, const char *s, size_t n);
int      wctomb(char *s, wchar_t wc);
size_t   mbstowcs(wchar_t *d, const char *s, size_t n);
size_t   wcstombs(char *d, const wchar_t *s, size_t n);
wint_t   btowc(int c);
int      wctob(wint_t c);
size_t   mbrtowc(wchar_t *wc, const char *s, size_t n, mbstate_t *st);
size_t   wcrtomb(char *s, wchar_t wc, mbstate_t *st);
size_t   mbrlen(const char *s, size_t n, mbstate_t *st);
int      mbsinit(const mbstate_t *st);
size_t   mbsrtowcs(wchar_t *d, const char **s, size_t n, mbstate_t *st);
size_t   wcsrtombs(char *d, const wchar_t **s, size_t n, mbstate_t *st);

int      _vsnwprintf(wchar_t *buf, size_t count, const wchar_t *fmt, va_list args);
int      _snwprintf(wchar_t *buf, size_t count, const wchar_t *fmt, ...);
int      _vswprintf(wchar_t *buf, const wchar_t *fmt, va_list args);
int      _swprintf(wchar_t *buf, const wchar_t *fmt, ...);
int      vswprintf(wchar_t *buf, size_t count, const wchar_t *fmt, va_list args);
int      swprintf(wchar_t *buf, size_t count, const wchar_t *fmt, ...);
int      _vscwprintf(const wchar_t *fmt, va_list args);
int      _scwprintf(const wchar_t *fmt, ...);

#ifdef __cplusplus
}

// msvcr120 C++ overloads (C++ linkage even inside an extern "C" include)
extern "C++" {
wchar_t *wcstok(wchar_t *s, const wchar_t *delim);      // non-reentrant MSVC form (per-thread state)
inline int swprintf(wchar_t *buf, const wchar_t *fmt, ...)
{
	va_list a; va_start(a, fmt); int const r = _vswprintf(buf, fmt, a); va_end(a); return r;
}
inline int vswprintf(wchar_t *buf, const wchar_t *fmt, va_list a) { return _vswprintf(buf, fmt, a); }
} // extern "C++"
#endif

#endif // 16-bit wchar_t
#endif
