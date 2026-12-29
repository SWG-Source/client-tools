// ======================================================================
// WasmCrtFormat.cpp - MSVC x64 length modifiers for the narrow printf/scanf family.
// The client's own formats use MSVC syntax the musl CRT rejects: %I64d/%I64u/%I64X (64-bit), %I32d (32-bit),
// %Id/%Iu (pointer size: 64-bit on x64), %wc/%ws (wide), %hs/%hc (narrow). musl stops at the first one, so e.g.
// AutoDeltaPackedMap, Fatal/CallStack, WorldSnapshot and UIOutputStream text came out truncated. The link wraps
// musl's printf and scanf cores (app/build-app.sh, app/tests/run-wasm64.sh: $SWG_CRT_WRAP from flags.sh), and
// these wrappers rewrite those modifiers to the C99 ones with the same width on wasm64 (I64 -> ll, I32 -> none,
// I -> z, w -> l, h before s/c -> none) before calling musl. Everything else is passed through unchanged.
// The wide family has its own MSVC implementation (WasmWide.cpp); its numbers come through here as well.
// R2-W32-02: %e %f %g give the digits of the native VS2013 CRT, not C99's. That CRT makes 17 significant digits
// first (an exact tie there goes down) and then rounds those half up, so 0.25 is "0.3" at %.1f, and so is 1.45 "1.5";
// it writes 3-digit exponents and 1.#INF / 1.#QNAN / -1.#IND. Measured against Microsoft's msvcr120.dll 12.0.21005.1:
// app/tests/crt_float_msvc_test. A format whose %f values cannot be affected still goes to musl unchanged.
// ======================================================================

#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace
{
	// Returns fmt itself when nothing needs rewriting (the common case), else the rewritten copy in buf/heap.
	const char *translate(const char *fmt, char *buf, size_t size, char **heap, bool scan)
	{
		*heap = 0;
		if (!fmt) return fmt;
		bool any = false;
		for (const char *p = strchr(fmt, '%'); p; p = strchr(p + 1, '%'))
			if (strpbrk(p + 1, "Iwh")) { any = true; break; }
		if (!any) return fmt;
		size_t const need = strlen(fmt) * 2 + 1;
		char *out = buf;
		if (need > size) { out = *heap = static_cast<char *>(malloc(need)); if (!out) return fmt; }
		char *o = out;
		const char *p = fmt;
		while (*p)
		{
			if (*p != '%') { *o++ = *p++; continue; }
			*o++ = *p++;
			if (*p == '%') { *o++ = *p++; continue; }
			if (scan && *p == '*') *o++ = *p++;
			while (*p >= '0' && *p <= '9') *o++ = *p++;                // width or n$
			if (*p == '$') *o++ = *p++;
			if (!scan) while (*p && strchr("-+ #0'", *p)) *o++ = *p++;
			if (*p == '*') { *o++ = *p++; while (*p >= '0' && *p <= '9') *o++ = *p++; if (*p == '$') *o++ = *p++; }
			while (*p >= '0' && *p <= '9') *o++ = *p++;
			if (*p == '.') { *o++ = *p++; if (*p == '*') { *o++ = *p++; while (*p >= '0' && *p <= '9') *o++ = *p++; if (*p == '$') *o++ = *p++; } while (*p >= '0' && *p <= '9') *o++ = *p++; }
			if (p[0] == 'I' && p[1] == '6' && p[2] == '4') { *o++ = 'l'; *o++ = 'l'; p += 3; }
			else if (p[0] == 'I' && p[1] == '3' && p[2] == '2') { p += 3; }
			else if (p[0] == 'I') { *o++ = 'z'; p += 1; }
			else if (p[0] == 'w' && (p[1] == 's' || p[1] == 'c')) { *o++ = 'l'; p += 1; }
			else if (p[0] == 'h' && (p[1] == 's' || p[1] == 'c' || p[1] == 'S' || p[1] == 'C')) { p += 1; if (*p == 'S') { *o++ = 's'; ++p; } else if (*p == 'C') { *o++ = 'c'; ++p; } }
			if (scan && *p == '[')                                    // copy a scan set verbatim
			{
				*o++ = *p++;
				if (*p == '^') *o++ = *p++;
				if (*p == ']') *o++ = *p++;
				while (*p && *p != ']') *o++ = *p++;
			}
		}
		*o = 0;
		return out;
	}

	struct Text                                                       // growing output buffer
	{
		char fixed[512]; char *p; size_t n, cap; bool ok;
		Text() : p(fixed), n(0), cap(sizeof(fixed)), ok(true) {}
		~Text() { if (p != fixed) free(p); }
		bool room(size_t add)
		{
			if (n + add < cap) return true;
			size_t const c = (n + add) * 2 + 1;
			char *const q = static_cast<char *>(malloc(c));
			if (!q) return ok = false;
			memcpy(q, p, n);
			if (p != fixed) free(p);
			p = q; cap = c;
			return true;
		}
		void put(char c, int count = 1) { if (count > 0 && room(static_cast<size_t>(count))) { memset(p + n, c, static_cast<size_t>(count)); n += static_cast<size_t>(count); } }
		void put(const char *s, int count) { if (count > 0 && room(static_cast<size_t>(count))) { memcpy(p + n, s, static_cast<size_t>(count)); n += static_cast<size_t>(count); } }
	};

	// Recognised by address in the wrapper below: musl's own digits, for digits17.
	extern const char rawDigits[] = "%.*e";

	// 17 significant digits as the native CRT makes them; the value is d[0].d[1]... * 10^exponent.
	void digits17(double x, char *d, int &exponent)
	{
		exponent = 0;
		memset(d, '0', 17);
		if (x == 0) return;
		if (!isfinite(x))
		{
			uint64_t bits; memcpy(&bits, &x, sizeof(bits));
			const char *const t = isinf(x) ? "1#INF" : !(bits & 0x0008000000000000ull) ? "1#SNAN" : bits == 0xfff8000000000000ull ? "1#IND" : "1#QNAN";
			memcpy(d, t, strlen(t));
			return;
		}
		char raw[48];                                                  // "d." 28 digits "e+ddd"
		snprintf(raw, sizeof(raw), rawDigits, 28, fabs(x));
		raw[1] = raw[0];
		const char *const r = raw + 1;                                 // 29 digits
		exponent = atoi(r + 30);
		memcpy(d, r, 17);
		bool up = r[17] >= '5';
		if (r[17] == '5') { up = false; for (int i = 18; i < 29; ++i) if (r[i] != '0') { up = true; break; } }
		if (!up) return;
		int i = 16;
		while (i >= 0 && d[i] == '9') d[i--] = '0';
		if (i >= 0) ++d[i]; else { d[0] = '1'; ++exponent; }
	}

	// Round to the first n digits, half up on the digit text (also on "1#INF", as natively: %.2f gives "1.#J").
	void roundTo(char *d, int &exponent, int n)
	{
		if (n >= 17) return;
		bool const up = n >= 0 && d[n] >= '5';
		memset(d + (n > 0 ? n : 0), '0', static_cast<size_t>(17 - (n > 0 ? n : 0)));
		if (!up) return;
		int i = n - 1;
		while (i >= 0 && d[i] == '9') d[i--] = '0';
		if (i >= 0) ++d[i]; else { d[0] = '1'; ++exponent; }
	}

	void putFixed(Text &o, const char *d, int exponent, int precision, bool alt)
	{
		if (exponent < 0) o.put('0');
		for (int i = 0; i <= exponent; ++i) o.put(i < 17 ? d[i] : '0');
		if (precision > 0 || alt) o.put('.');
		for (int i = exponent + 1; i <= exponent + precision; ++i) o.put(i >= 0 && i < 17 ? d[i] : '0');
	}

	void putExponent(Text &o, const char *d, int exponent, int precision, bool alt, char letter)
	{
		o.put(d[0]);
		if (precision > 0 || alt) o.put('.');
		for (int i = 1; i <= precision; ++i) o.put(i < 17 ? d[i] : '0');
		o.put(letter);
		o.put(exponent < 0 ? '-' : '+');
		int const a = exponent < 0 ? -exponent : exponent;
		o.put(static_cast<char>('0' + a / 100)); o.put(static_cast<char>('0' + a / 10 % 10)); o.put(static_cast<char>('0' + a % 10));
	}

	struct Spec { bool left, plus, space, alt, zero; int width, precision; char conv; };

	void putFloat(Text &o, Spec const &s, double x)
	{
		char d[17]; int e;
		digits17(x, d, e);
		int p = s.precision < 0 ? 6 : s.precision;
		bool const upper = s.conv == 'E' || s.conv == 'G';
		Text t;
		if (s.conv == 'f' || s.conv == 'F')
		{
			if (x != 0) roundTo(d, e, e + 1 + p);
			else e = 0;
			putFixed(t, d, e, p, s.alt);
		}
		else if (s.conv == 'e' || s.conv == 'E')
		{
			roundTo(d, e, p + 1);
			putExponent(t, d, e, p, s.alt, upper ? 'E' : 'e');
		}
		else
		{
			if (p == 0) p = 1;
			roundTo(d, e, p);
			bool const fixed = e >= -4 && e < p;
			int q = fixed ? p - 1 - e : p - 1;                        // fraction digits; %g drops the trailing zeros
			if (!s.alt) while (q > 0) { int const i = fixed ? e + q : q; if (i >= 0 && i < 17 && d[i] != '0') break; --q; }
			if (fixed) putFixed(t, d, e, q, s.alt); else putExponent(t, d, e, q, s.alt, upper ? 'E' : 'e');
		}
		char const sign = signbit(x) ? '-' : s.plus ? '+' : s.space ? ' ' : 0;
		int const pad = s.width - static_cast<int>(t.n) - (sign ? 1 : 0);
		if (!s.left && !s.zero) o.put(' ', pad);
		if (sign) o.put(sign);
		if (!s.left && s.zero) o.put('0', pad);
		o.put(t.p, static_cast<int>(t.n));
		if (s.left) o.put(' ', pad);
		if (!t.ok) o.ok = false;
	}

	// True when C99 and the native CRT must agree on %.<p>f: x is not within rounding error of a tie.
	bool sameAsC99(char conv, int precision, double x)
	{
		static double const pow10[] = {1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9};
		int const p = precision < 0 ? 6 : precision;
		if (conv != 'f' || p > 9) return false;
		double const t = fabs(x) * pow10[p];
		return t < 1e14 && fabs(t - floor(t) - 0.5) > t * 1e-15;      // false for inf and nan
	}

	// Text of one run of a format without float conversions.
	void flush(Text &o, const char *seg, size_t len, va_list args)
	{
		char small[256];
		char *const f = len < sizeof(small) ? small : static_cast<char *>(malloc(len + 1));
		if (!f) { o.ok = false; return; }
		memcpy(f, seg, len); f[len] = 0;
		if (!strchr(f, '%')) o.put(f, static_cast<int>(len));
		else
		{
			va_list a;
			va_copy(a, args); int const n = vsnprintf(0, 0, f, a); va_end(a);
			if (n < 0) o.ok = false;
			else if (o.room(static_cast<size_t>(n) + 1)) { va_copy(a, args); vsnprintf(o.p + o.n, static_cast<size_t>(n) + 1, f, a); va_end(a); o.n += static_cast<size_t>(n); }
		}
		if (f != small) free(f);
	}

	enum Scan { S_musl, S_native, S_unknown };

	// Walks a C99 format (after translate). out == 0: only asks whether a float conversion needs the native text.
	// Otherwise writes the whole text. S_unknown: %n, positional or unknown conversions are left to musl.
	Scan walk(const char *fmt, va_list args, Text *out)
	{
		Scan result = S_musl;
		va_list ap, start;
		va_copy(ap, args); va_copy(start, args);
		const char *seg = fmt, *p = fmt;
		#define SWG_FLUSH(end) do { if (out && (end) > seg) flush(*out, seg, static_cast<size_t>((end) - seg), start); } while (0)
		for (;;)
		{
			p = strchr(p, '%');
			if (!p) break;
			const char *const at = p++;
			if (*p == '%') { ++p; continue; }
			Spec s = {false, false, false, false, false, 0, -1, 0};
			for (;; ++p)
			{
				if (*p == '-') s.left = true; else if (*p == '+') s.plus = true; else if (*p == ' ') s.space = true;
				else if (*p == '#') s.alt = true; else if (*p == '0') s.zero = true; else break;
			}
			if (*p == '*') { s.width = va_arg(ap, int); ++p; if (s.width < 0) { s.left = true; s.width = -s.width; } }
			else while (*p >= '0' && *p <= '9') s.width = s.width * 10 + (*p++ - '0');
			if (*p == '.')
			{
				++p; s.precision = 0;
				if (*p == '*') { s.precision = va_arg(ap, int); ++p; } else while (*p >= '0' && *p <= '9') s.precision = s.precision * 10 + (*p++ - '0');
			}
			int size = 4;                                              // integer argument bytes
			bool longDouble = false;
			for (;; ++p)
			{
				if (*p == 'l' || *p == 'j' || *p == 'z' || *p == 't') size = (*p == 'l' && p[1] != 'l' && p[-1] != 'l') ? static_cast<int>(sizeof(long)) : *p == 'z' || *p == 't' ? static_cast<int>(sizeof(size_t)) : 8;
				else if (*p == 'L') longDouble = true;
				else if (*p != 'h') break;
			}
			s.conv = *p;
			switch (*p)
			{
				case 'd': case 'i': case 'o': case 'u': case 'x': case 'X':
					if (size == 8) (void)va_arg(ap, long long); else (void)va_arg(ap, int);
					break;
				case 'c': case 'C': (void)va_arg(ap, int); break;
				case 's': case 'S': case 'p': (void)va_arg(ap, void *); break;
				case 'a': case 'A': if (longDouble) (void)va_arg(ap, long double); else (void)va_arg(ap, double); break;
				case 'e': case 'E': case 'f': case 'F': case 'g': case 'G':
				{
					double const x = longDouble ? static_cast<double>(va_arg(ap, long double)) : va_arg(ap, double);
					if (longDouble || !sameAsC99(s.conv, s.precision, x)) result = S_native;
					if (out)
					{
						SWG_FLUSH(at);
						putFloat(*out, s, x);
						seg = p + 1;
						va_end(start); va_copy(start, ap);
					}
					break;
				}
				default: va_end(ap); va_end(start); return S_unknown;
			}
			++p;
		}
		SWG_FLUSH(seg + strlen(seg));
		#undef SWG_FLUSH
		va_end(ap); va_end(start);
		return result;
	}
}

extern "C" int __real_vfprintf(FILE *, const char *, va_list);
extern "C" int __real_vfiprintf(FILE *, const char *, va_list);
extern "C" int __real___small_vfprintf(FILE *, const char *, va_list);
extern "C" int __real_vfscanf(FILE *, const char *, va_list);

// The two printf cores that print floats: vfprintf, and Emscripten's __small_ one (sprintf, fprintf without long double).
#define SWG_CRT_FLOAT_WRAP(name) \
extern "C" int __wrap_##name(FILE *f, const char *fmt, va_list ap) \
{ \
	if (fmt == rawDigits) return __real_##name(f, fmt, ap); \
	char buf[512]; char *heap; \
	const char *const t = translate(fmt, buf, sizeof(buf), &heap, false); \
	int r; \
	if (t && walk(t, ap, 0) == S_native) \
	{ \
		Text o; \
		walk(t, ap, &o); \
		r = o.ok && fwrite(o.p, 1, o.n, f) == o.n ? static_cast<int>(o.n) : -1; \
	} \
	else r = __real_##name(f, t, ap); \
	free(heap); \
	return r; \
}
SWG_CRT_FLOAT_WRAP(vfprintf)
SWG_CRT_FLOAT_WRAP(__small_vfprintf)

#define SWG_CRT_FORMAT_WRAP(name, scan) \
extern "C" int __wrap_##name(FILE *f, const char *fmt, va_list ap) \
{ \
	char buf[512]; char *heap; \
	const char *const t = translate(fmt, buf, sizeof(buf), &heap, scan); \
	int const r = __real_##name(f, t, ap); \
	free(heap); \
	return r; \
}
SWG_CRT_FORMAT_WRAP(vfiprintf, false)
SWG_CRT_FORMAT_WRAP(vfscanf, true)
