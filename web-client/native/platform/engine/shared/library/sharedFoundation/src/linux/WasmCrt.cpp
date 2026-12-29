#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
// WasmCrt.cpp - MSVC CRT functions with MSVC x64 semantics (win32 worker).
// ======================================================================

#include "sharedFoundation/FirstSharedFoundation.h"
#include "../../../../../../wasm/win32/include/win32api/WasmCrt.h"
#include "../../../../../../wasm/win32/include/win32api/WasmWin32Api.h"   // TIME_ZONE_INFORMATION (GetTimeZoneInformation)
#include "../../../../../../wasm/win32/include/sys/timeb.h"
#include <time.h>
#include <stdio.h>
#include <stdlib.h>

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <stdarg.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>
#include <emscripten.h>   // EM_JS

extern "C" int swg_win32_path_to_unix(const char *win32Path, char *unixPath, int unixPathSize);

// The MSVC long is 32-bit on Win32 and x64 (LLP64); on wasm64 (LP64) LONG_MAX is 2^63-1, so the MSVC 2 GB
// limits below use this native value on both wasm32 (where it equals LONG_MAX) and wasm64.
#define SWG_CRT_LONG_MAX 2147483647L

namespace
{
	bool mapPath(const char *path, char *out, size_t size)
	{
		if (!path) { errno = EINVAL; return false; }
		if (!*path) { errno = ENOENT; return false; }
		if (!swg_win32_path_to_unix(path, out, static_cast<int>(size))) { errno = ENOENT; return false; }
		return true;
	}

	bool hasExecExtension(const char *path)
	{
		const char *dot = strrchr(path, '.');
		const char *sep = strpbrk(path, "\\/") ? strrchr(path, '/') : 0;
		const char *bs = strrchr(path, '\\');
		if (bs > sep) sep = bs;
		if (!dot || (sep && dot < sep)) return false;
		return !strcasecmp(dot, ".exe") || !strcasecmp(dot, ".com") || !strcasecmp(dot, ".bat") || !strcasecmp(dot, ".cmd");
	}

	// Fill an MSVC _stat from POSIX stat (MSVC: drive number in st_dev/st_rdev,
	// st_ino/uid/gid 0, read bit always, write bit unless read-only, exec bit
	// for directories and .exe/.com/.bat/.cmd; files over 2 GB -> EOVERFLOW).
	int fill(struct stat const &st, const char *nameForExec, unsigned int drive, struct _stat *b)
	{
		if (S_ISREG(st.st_mode) && st.st_size > SWG_CRT_LONG_MAX) { errno = EOVERFLOW; return -1; }
		memset(b, 0, sizeof(*b));
		unsigned short mode = 0;
		if (S_ISDIR(st.st_mode)) mode = _S_IFDIR | _S_IEXEC;
		else if (S_ISREG(st.st_mode)) mode = _S_IFREG;
		else if (S_ISFIFO(st.st_mode)) mode = _S_IFIFO;
		else mode = _S_IFCHR;
		mode |= _S_IREAD;
		if (st.st_mode & 0200) mode |= _S_IWRITE;
		if (nameForExec && S_ISREG(st.st_mode) && hasExecExtension(nameForExec)) mode |= _S_IEXEC;
		mode |= static_cast<unsigned short>((mode & 0700) >> 3);
		mode |= static_cast<unsigned short>((mode & 0700) >> 6);
		b->st_mode = mode;
		b->st_dev = b->st_rdev = drive;
		b->st_nlink = 1;
		b->st_size = S_ISREG(st.st_mode) ? static_cast<long>(st.st_size) : 0;
		b->st_atim.tv_sec = st.st_atim.tv_sec;
		b->st_mtim.tv_sec = st.st_mtim.tv_sec;
		b->st_ctim.tv_sec = st.st_ctim.tv_sec;
		return 0;
	}
}

extern "C" int _stat(const char *path, struct _stat *buffer)
{
	if (!buffer) { errno = EINVAL; return -1; }
	char p[PATH_MAX];
	if (!mapPath(path, p, sizeof(p))) return -1;
	// MSVC: a trailing separator is accepted only for a directory root ("Z:\")
	size_t const n = strlen(path);
	if (n > 1 && (path[n - 1] == '\\' || path[n - 1] == '/') && !(n == 3 && path[1] == ':')) { errno = ENOENT; return -1; }
	struct stat st;
	if (stat(p, &st) != 0) { errno = ENOENT; return -1; }
	return fill(st, path, 25 /* Z: */, buffer);
}

extern "C" int _fstat(int fd, struct _stat *buffer)
{
	if (!buffer) { errno = EINVAL; return -1; }
	struct stat st;
	if (fstat(fd, &st) != 0) { errno = EBADF; return -1; }
	// MSVC _fstat: st_dev/st_rdev hold the descriptor, no exec bit from a name
	return fill(st, 0, static_cast<unsigned int>(fd), buffer);
}

extern "C" int _access(const char *path, int mode)
{
	if (mode & ~6) { errno = EINVAL; return -1; }   // MSVC: 0, 2, 4, 6 only
	char p[PATH_MAX];
	if (!mapPath(path, p, sizeof(p))) return -1;
	struct stat st;
	if (stat(p, &st) != 0) { errno = ENOENT; return -1; }
	// Windows: everything is readable; write only if not read-only (directories always pass)
	if ((mode & 2) && !S_ISDIR(st.st_mode) && !(st.st_mode & 0200)) { errno = EACCES; return -1; }
	return 0;
}

extern "C" int _chmod(const char *path, int pmode)
{
	char p[PATH_MAX];
	if (!mapPath(path, p, sizeof(p))) return -1;
	struct stat st;
	if (stat(p, &st) != 0) { errno = ENOENT; return -1; }
	// MSVC: only _S_IWRITE matters (read-only attribute)
	mode_t const m = (pmode & _S_IWRITE) ? (st.st_mode | 0200) : (st.st_mode & ~0222);
	return chmod(p, m & 07777) == 0 ? 0 : (errno = ENOENT, -1);
}

extern "C" int _unlink(const char *path)
{
	char p[PATH_MAX];
	if (!mapPath(path, p, sizeof(p))) return -1;
	struct stat st;
	if (stat(p, &st) != 0) { errno = ENOENT; return -1; }
	if (S_ISDIR(st.st_mode) || !(st.st_mode & 0200)) { errno = EACCES; return -1; }  // directory or read-only
	return unlink(p) == 0 ? 0 : (errno = EACCES, -1);
}

// A text-mode fopen stream (WasmCrtPath.cpp, FILES-20) is a musl cookie stream with no descriptor of its own: answer
// the real stream's. Weak, so a link without WasmCrtPath.cpp keeps plain fileno.
extern "C" int swg_crt_text_fileno(FILE *stream) __attribute__((weak));
extern "C" int _fileno(FILE *stream)
{
	if (!stream) { errno = EINVAL; return -1; }
	int const fd = fileno(stream);
	if (fd < 0 && swg_crt_text_fileno) { int const real = swg_crt_text_fileno(stream); if (real >= 0) return real; }
	return fd;
}

extern "C" long _filelength(int fd)
{
	struct stat st;
	if (fd < 0 || fstat(fd, &st) != 0) { errno = EBADF; return -1L; }
	if (st.st_size > SWG_CRT_LONG_MAX) { errno = EINVAL; return -1L; }   // MSVC: over 2 GB is an error for the long result
	return static_cast<long>(st.st_size);
}

// Low-level I/O. Divergence: _O_TEXT (CRLF/Ctrl-Z translation) is not
// performed; every descriptor behaves as _O_BINARY. The client opens no file
// with _open (it uses fopen/CreateFile), see NOTES-win32.md.
extern "C" int _open(const char *path, int oflag, ...)
{
	int pmode = _S_IREAD | _S_IWRITE;
	if (oflag & _O_CREAT) { va_list a; va_start(a, oflag); pmode = va_arg(a, int); va_end(a); }
	char p[PATH_MAX];
	if (!mapPath(path, p, sizeof(p))) return -1;
	if ((oflag & (_O_TEXT | _O_BINARY)) == (_O_TEXT | _O_BINARY) || (oflag & O_ACCMODE) == O_ACCMODE) { errno = EINVAL; return -1; }
	int const f = (oflag & (O_ACCMODE | O_APPEND | O_CREAT | O_TRUNC | O_EXCL | O_CLOEXEC));
	if (oflag & _O_TEMPORARY) { errno = EINVAL; return -1; }   // delete-on-close: not provided (unused)
	// MSVC: pmode only decides the read-only attribute of a new file
	mode_t const m = (pmode & _S_IWRITE) ? 0666 : 0444;
	return open(p, f, m);
}

extern "C" int _read(int fd, void *buffer, unsigned int count)
{
	if (count > INT_MAX) { errno = EINVAL; return -1; }
	ssize_t const r = read(fd, buffer, count);
	return static_cast<int>(r);
}

extern "C" int _write(int fd, const void *buffer, unsigned int count)
{
	if (count > INT_MAX) { errno = EINVAL; return -1; }
	ssize_t const r = write(fd, buffer, count);
	return static_cast<int>(r);
}

extern "C" int _close(int fd) { return close(fd); }

extern "C" int _creat(const char *path, int pmode) { return _open(path, _O_CREAT | _O_TRUNC | _O_WRONLY, pmode); }

extern "C" long _lseek(int fd, long offset, int origin)
{
	if (origin < 0 || origin > 2) { errno = EINVAL; return -1L; }
#if defined(__wasm64__)
	offset = static_cast<int>(offset);   // the native offset parameter is a 32-bit long
#endif
	off_t const r = lseek(fd, offset, origin);
	if (r < 0) return -1L;
	if (r > SWG_CRT_LONG_MAX) { errno = EINVAL; return -1L; }
	return static_cast<long>(r);
}

extern "C" long _tell(int fd) { return _lseek(fd, 0, SEEK_CUR); }

extern "C" int _eof(int fd)
{
	struct stat st;
	if (fstat(fd, &st) != 0) { errno = EBADF; return -1; }
	off_t const pos = lseek(fd, 0, SEEK_CUR);
	if (pos < 0) return -1;
	return pos >= st.st_size ? 1 : 0;
}

extern "C" int _isnan(double x) { return isnan(x) ? 1 : 0; }

extern "C" double _hypot(double x, double y) { return hypot(x, y); }

// MSVC C locale: only 'A'-'Z' / 'a'-'z' change; in place, returns str
extern "C" char *_strlwr(char *str)
{
	if (!str) { errno = EINVAL; return 0; }
	for (char *p = str; *p; ++p) if (*p >= 'A' && *p <= 'Z') *p = static_cast<char>(*p + ('a' - 'A'));
	return str;
}

extern "C" char *_strupr(char *str)
{
	if (!str) { errno = EINVAL; return 0; }
	for (char *p = str; *p; ++p) if (*p >= 'a' && *p <= 'z') *p = static_cast<char>(*p - ('a' - 'A'));
	return str;
}

// ======================================================================
// MSVC string/stdio/stdlib names (C linkage; moved from PlatformGlue.cpp)

// MSVC _stricmp: compares characters after tolower() (C locale). Folding to
// lower rather than upper matters for '[', '\\', ']', '^', '_', '`'.
extern "C" int _stricmp(const char *a, const char *b)
{
	int x, y;
	do
	{
		x = tolower(static_cast<unsigned char>(*a++));
		y = tolower(static_cast<unsigned char>(*b++));
	} while (x && x == y);
	return x - y;
}

extern "C" int _strnicmp(const char *a, const char *b, size_t count)
{
	if (!count)
		return 0;
	int x, y;
	do
	{
		x = tolower(static_cast<unsigned char>(*a++));
		y = tolower(static_cast<unsigned char>(*b++));
	} while (--count && x && x == y);
	return x - y;
}

extern "C" int _strcmpi(const char *a, const char *b) { return _stricmp(a, b); }
extern "C" int _stricoll(const char *a, const char *b) { return _stricmp(a, b); }   // "C" locale

extern "C" int _memicmp(const void *a, const void *b, size_t count)
{
	unsigned char const *p = static_cast<unsigned char const *>(a);
	unsigned char const *q = static_cast<unsigned char const *>(b);
	for (size_t i = 0; i < count; ++i)
	{
		int const x = tolower(p[i]), y = tolower(q[i]);
		if (x != y)
			return x - y;
	}
	return 0;
}

extern "C" char *_strdup(const char *s)
{
	if (!s) return 0;
	size_t const n = strlen(s) + 1;
	char *d = static_cast<char *>(malloc(n));
	if (d) memcpy(d, s, n);
	return d;
}

extern "C" char *_strrev(char *s)
{
	size_t const n = strlen(s);
	for (size_t i = 0; i < n / 2; ++i) { char t = s[i]; s[i] = s[n - 1 - i]; s[n - 1 - i] = t; }
	return s;
}

// MSVC _vsnprintf: writes at most count characters. If the output needs
// more than count characters it returns -1 and does not terminate; if it
// needs exactly count it returns count without a terminator.
extern "C" int _vsnprintf(char *buffer, size_t count, const char *format, va_list args)
{
	va_list measure;
	va_copy(measure, args);
	int const needed = vsnprintf(0, 0, format, measure);
	va_end(measure);
	if (needed < 0)
		return -1;
	if (static_cast<size_t>(needed) < count)
		return vsnprintf(buffer, count, format, args);
	char *const temp = static_cast<char *>(malloc(static_cast<size_t>(needed) + 1));
	if (!temp)
		return -1;
	int const written = vsnprintf(temp, static_cast<size_t>(needed) + 1, format, args);
	if (written >= 0 && count)
		memcpy(buffer, temp, count);
	free(temp);
	if (written < 0)
		return -1;
	return static_cast<size_t>(needed) == count ? needed : -1;
}

extern "C" int _snprintf(char *buffer, size_t count, const char *format, ...)
{
	va_list a; va_start(a, format); int const r = _vsnprintf(buffer, count, format, a); va_end(a); return r;
}

extern "C" int _vscprintf(const char *format, va_list args)
{
	if (!format) { errno = EINVAL; return -1; }
	return vsnprintf(0, 0, format, args);
}

extern "C" int _scprintf(const char *format, ...)
{
	va_list a; va_start(a, format); int const r = _vscprintf(format, a); va_end(a); return r;
}

// MSVC _itoa family: radix 2..36, lower-case digits; a '-' sign only in
// radix 10 for the signed forms, otherwise the bits are taken as unsigned.
static char *toNarrow(unsigned long long v, bool negative, char *buf, int radix)
{
	if (!buf) { errno = EINVAL; return 0; }
	if (radix < 2 || radix > 36) { errno = EINVAL; buf[0] = 0; return buf; }
	char tmp[72];
	int n = 0;
	do { int const d = static_cast<int>(v % static_cast<unsigned>(radix)); tmp[n++] = static_cast<char>(d < 10 ? '0' + d : 'a' + d - 10); v /= static_cast<unsigned>(radix); } while (v);
	char *p = buf;
	if (negative) *p++ = '-';
	while (n) *p++ = tmp[--n];
	*p = 0;
	return buf;
}
extern "C" char *_itoa(int v, char *buf, int radix)
{ return (radix == 10 && v < 0) ? toNarrow(0ull - static_cast<unsigned long long>(static_cast<long long>(v)), true, buf, radix) : toNarrow(static_cast<unsigned int>(v), false, buf, radix); }
extern "C" char *_ltoa(long v, char *buf, int radix) { return _itoa(static_cast<int>(v), buf, radix); }   // long is 32-bit on Win64
extern "C" char *_ultoa(unsigned long v, char *buf, int radix) { return toNarrow(v, false, buf, radix); }
extern "C" char *_i64toa(long long v, char *buf, int radix)
{ return (radix == 10 && v < 0) ? toNarrow(0ull - static_cast<unsigned long long>(v), true, buf, radix) : toNarrow(static_cast<unsigned long long>(v), false, buf, radix); }
extern "C" char *_ui64toa(unsigned long long v, char *buf, int radix) { return toNarrow(v, false, buf, radix); }
extern "C" long long _atoi64(const char *s) { return strtoll(s, 0, 10); }

// MSVC _gcvt: ndigit significant digits, %g style with msvcr120's
// three-digit exponent; the result always carries a decimal point
// (MSDN: _gcvt(-3.1415e5, 7) -> "-314150.").
extern "C" char *_gcvt(double value, int digits, char *buffer)
{
	if (!buffer) { errno = EINVAL; return 0; }
	if (digits < 0) { errno = ERANGE; return 0; }
	char tmp[400];
	int n = snprintf(tmp, sizeof(tmp), "%.*g", digits, value);
	if (n < 0 || n >= static_cast<int>(sizeof(tmp)) - 4) { buffer[0] = 0; return buffer; }
	if (isfinite(value))
	{
		char *e = strchr(tmp, 'e');
		if (e && (e[1] == '+' || e[1] == '-'))
		{
			size_t const have = strlen(e + 2);
			if (have < 3) { memmove(e + 2 + (3 - have), e + 2, have + 1); memset(e + 2, '0', 3 - have); }
		}
		if (!strchr(tmp, '.'))
		{
			e = strchr(tmp, 'e');
			size_t const at = e ? static_cast<size_t>(e - tmp) : strlen(tmp);
			memmove(tmp + at + 1, tmp + at, strlen(tmp + at) + 1);
			tmp[at] = '.';
		}
	}
	strcpy(buffer, tmp);
	return buffer;
}

extern "C" int _finite(double x) { return isfinite(x) ? 1 : 0; }

// ======================================================================
// R2-W32-04: local dates as msvcr120 shows them.

// The names Emscripten gives tzname are "UTC-0500"; the MSVC CRT's are the Windows zone names ("Eastern Standard
// Time"). A page can only ask Intl, which gives the CLDR long names in the browser's language: the same text for the
// mainland US zones, other wording for many others (Windows "W. Europe Standard Time", CLDR "Central European Standard Time"). The
// client widens these bytes as Latin-1, so a name outside Latin-1 (Russian, Japanese) is asked for in English
// instead. January and July of this year and the smaller offset = standard time are _tzset_js's own rule, which
// tm_isdst (_localtime_js) follows as well. Returns 0, and the names stay, if Intl cannot tell.
EM_JS(int, swg_crt_zone_names, (char *standard, char *daylight, int size), {
	try {
		var year = new Date().getFullYear();
		var winter = new Date(year, 0, 1), summer = new Date(year, 6, 1);
		if (winter.getTimezoneOffset() < summer.getTimezoneOffset()) { var t = winter; winter = summer; summer = t; }
		var name = function(date, locale) {
			var parts = new Intl.DateTimeFormat(locale, { timeZoneName: 'long' }).formatToParts(date);
			for (var i = 0; i < parts.length; ++i)
				if (parts[i].type === 'timeZoneName')
					return parts[i].value;
			return "";
		};
		var bytes = function(text) {   // Latin-1 codes, null if the text has none or does not fit
			var codes = [];
			for (var i = 0; i < text.length; ++i) {
				var c = text.charCodeAt(i);
				if (c === 0x2018 || c === 0x2019) c = 0x27;        // typographic apostrophe (French)
				else if (c === 0xA0 || c === 0x202F) c = 0x20;     // no-break spaces
				if (c < 0x20 || (c > 0x7E && c < 0xA1) || c > 0xFF) return null;
				codes.push(c);
			}
			return codes.length ? codes : null;
		};
		var names = [bytes(name(winter)), bytes(name(summer))];
		if (!names[0] || !names[1]) names = [bytes(name(winter, 'en-US')), bytes(name(summer, 'en-US'))];
		if (!names[0] || !names[1]) return 0;
		var out = [Number(standard), Number(daylight)];   // Number(): pointers may arrive as BigInt on wasm64
		for (var n = 0; n < 2; ++n) {
			var length = Math.min(names[n].length, size - 1);
			for (var c = 0; c < length; ++c) HEAPU8[out[n] + c] = names[n][c];
			HEAPU8[out[n] + length] = 0;
		}
		return 1;
	} catch (e) { return 0; }
});

// Once, before main: tzset() fills tzname only while it is empty, so these pointers stay. localtime (tm_zone),
// strftime %Z and GetTimeZoneInformation all read tzname.
__attribute__((constructor)) static void swg_crt_set_zone_names()
{
	static char names[2][64];   // the MSVC CRT's _tzname size
	tzset();
	if (!swg_crt_zone_names(names[0], names[1], static_cast<int>(sizeof(names[0])))) return;
	tzname[0] = names[0];
	tzname[1] = names[1];
}

// msvcr120 pads the day with a zero ("Jun 04"; VS2015 changed it to a space), refuses a bad tm, and has one buffer
// per thread. Replaces libc's; libc's ctime calls this one.
extern "C" char *asctime(const struct tm *t)
{
	static const char days[] = "SunMonTueWedThuFriSat", months[] = "JanFebMarAprMayJunJulAugSepOctNovDec";
	static __thread char buffer[26];
	if (!t || t->tm_wday < 0 || t->tm_wday > 6 || t->tm_mon < 0 || t->tm_mon > 11 || t->tm_mday < 1 || t->tm_mday > 31 ||
		t->tm_hour < 0 || t->tm_hour > 23 || t->tm_min < 0 || t->tm_min > 59 || t->tm_sec < 0 || t->tm_sec > 59 ||
		t->tm_year < 0 || t->tm_year > 8099)
	{
		errno = EINVAL;
		return 0;
	}
	snprintf(buffer, sizeof(buffer), "%.3s %.3s %02d %02d:%02d:%02d %d\n", days + 3 * t->tm_wday, months + 3 * t->tm_mon,
		t->tm_mday, t->tm_hour, t->tm_min, t->tm_sec, 1900 + t->tm_year);
	return buffer;
}

// ======================================================================
// sys/timeb.h

extern "C" DWORD GetTimeZoneInformation(LPTIME_ZONE_INFORMATION info);

extern "C" void _ftime64(struct _timeb *t)
{
	struct timespec ts;
	clock_gettime(CLOCK_REALTIME, &ts);
	TIME_ZONE_INFORMATION tz;
	DWORD const id = GetTimeZoneInformation(&tz);
	t->time = ts.tv_sec;
	t->millitm = static_cast<unsigned short>(ts.tv_nsec / 1000000);
	t->timezone = static_cast<short>(tz.Bias + tz.StandardBias);
	t->dstflag = static_cast<short>(id == TIME_ZONE_ID_DAYLIGHT);
}
extern "C" void _ftime(struct _timeb *t) { _ftime64(t); }
extern "C" int _ftime_s(struct _timeb *t)
{
	if (!t) { errno = EINVAL; return EINVAL; }
	_ftime64(t);
	return 0;
}

// ----------------------------------------------------------------------
#ifndef STRUNCATE
#define STRUNCATE 80
#endif
// Secure CRT string copies (msvcr120). Divergence: MSVC calls the invalid
// parameter handler (which terminates by default) after clearing dest; here
// the error code is returned with dest cleared, and the event is logged.

namespace
{
	errno_t secureFail(char *dest, size_t size, errno_t code, const char *what)
	{
		if (dest && size && size != static_cast<size_t>(-1))
			dest[0] = '\0';
		fprintf(stderr, "[crt] %s: invalid parameter (%s)\n", what, code == ERANGE ? "buffer too small" : "null or zero size");
		errno = code;
		return code;
	}
}

extern "C" errno_t strcpy_s(char *dest, size_t size, const char *src)
{
	if (!dest || !size) return secureFail(0, 0, EINVAL, "strcpy_s");
	if (!src) return secureFail(dest, size, EINVAL, "strcpy_s");
	size_t const n = strlen(src);
	if (n >= size) return secureFail(dest, size, ERANGE, "strcpy_s");
	memcpy(dest, src, n + 1);
	return 0;
}

extern "C" errno_t strncpy_s(char *dest, size_t size, const char *src, size_t count)
{
	if (!dest && !size && !count) return 0;
	if (!dest || !size) return secureFail(0, 0, EINVAL, "strncpy_s");
	if (!count) { dest[0] = '\0'; return 0; }
	if (!src) return secureFail(dest, size, EINVAL, "strncpy_s");
	size_t n = 0;
	while (n < count && src[n] && (count != _TRUNCATE || n < size - 1)) ++n;
	if (count == _TRUNCATE && src[n] && n == size - 1)
	{
		memcpy(dest, src, n); dest[n] = '\0';
		return STRUNCATE;
	}
	if (n >= size) return secureFail(dest, size, ERANGE, "strncpy_s");
	memcpy(dest, src, n); dest[n] = '\0';
	return 0;
}

extern "C" errno_t strcat_s(char *dest, size_t size, const char *src)
{
	if (!dest || !size) return secureFail(0, 0, EINVAL, "strcat_s");
	if (!src) return secureFail(dest, size, EINVAL, "strcat_s");
	size_t const have = strnlen(dest, size);
	if (have == size) return secureFail(dest, size, EINVAL, "strcat_s");   // dest unterminated
	size_t const n = strlen(src);
	if (have + n >= size) return secureFail(dest, size, ERANGE, "strcat_s");
	memcpy(dest + have, src, n + 1);
	return 0;
}

// fopen_s (msvcr120): 0 and the stream on success; on failure *file is NULL and the errno value is returned.
// Null arguments return EINVAL (MSVC first calls the invalid parameter handler; logged here, as secureFail does).
// MSVC opens without sharing; the browser file layer has no concurrent opener, so plain fopen is equivalent.
extern "C" errno_t fopen_s(FILE **file, const char *name, const char *mode)
{
	if (!file) { fprintf(stderr, "[crt] fopen_s: invalid parameter (null or zero size)\n"); errno = EINVAL; return EINVAL; }
	*file = 0;
	if (!name || !mode) { fprintf(stderr, "[crt] fopen_s: invalid parameter (null or zero size)\n"); errno = EINVAL; return EINVAL; }
	*file = fopen(name, mode);
	return *file ? 0 : errno;
}

#if defined(__wasm64__)
// ----------------------------------------------------------------------
// wasm64 (LP64): MSVC x64 (LLP64) 32-bit long semantics for the CRT conversions bound by WasmCrtNames.h.
// strtoll/strtoull do the parsing (strtol/strtoul themselves are the bound names in this TU too).

extern "C" long swg_crt_strtol32(const char *str, char **end, int base)
{
	int const savedErrno = errno;
	errno = 0;
	char *e = 0;
	long long const v = strtoll(str, &e, base);
	int const parseErrno = errno;
	errno = savedErrno;
	if (end) *end = e;
	if (parseErrno == ERANGE || v > 2147483647LL) { errno = ERANGE; return v < 0 ? -2147483647L - 1 : 2147483647L; }
	if (v < -2147483647LL - 1) { errno = ERANGE; return -2147483647L - 1; }
	if (parseErrno) errno = parseErrno;
	return static_cast<long>(v);
}

extern "C" unsigned long swg_crt_strtoul32(const char *str, char **end, int base)
{
	const char *p = str;
	while (isspace(static_cast<unsigned char>(*p))) ++p;
	bool const negative = (*p == '-');
	if (*p == '-' || *p == '+') ++p;
	if (*p == '-' || *p == '+' || isspace(static_cast<unsigned char>(*p)))   // one sign, digits follow at once (MSVC)
	{
		if (end) *end = const_cast<char *>(str);
		return 0;
	}
	int const savedErrno = errno;
	errno = 0;
	char *e = 0;
	unsigned long long const v = strtoull(p, &e, base);
	int const parseErrno = errno;
	errno = savedErrno;
	if (e == p) { if (end) *end = const_cast<char *>(str); if (parseErrno) errno = parseErrno; return 0; }
	if (end) *end = e;
	if (parseErrno == ERANGE || v > 0xFFFFFFFFull) { errno = ERANGE; return 0xFFFFFFFFul; }
	unsigned int const r = static_cast<unsigned int>(v);
	return negative ? static_cast<unsigned int>(0u - r) : r;
}

// msvcr120 atol/atoi are strtol(str, 0, 10): out of range gives 2147483647 / -2147483648 with ERANGE, never a wrap.
extern "C" long swg_crt_atol32(const char *str) { return swg_crt_strtol32(str, 0, 10); }
extern "C" int swg_crt_atoi32(const char *str) { return static_cast<int>(swg_crt_strtol32(str, 0, 10)); }

extern "C" long swg_crt_labs32(long value)
{
	unsigned int const v = static_cast<unsigned int>(value);   // the native 32-bit long
	int const i = static_cast<int>(v);
	return static_cast<long>(i < 0 ? static_cast<int>(0u - v) : i);
}
#endif
