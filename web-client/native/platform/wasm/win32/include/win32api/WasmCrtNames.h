// ======================================================================
// WasmCrtNames.h - the MSVC CRT names that MSVC's own <string.h>, <stdio.h>,
// <stdlib.h>, <ctype.h>, <float.h> and <math.h> declare (win32 worker).
// C linkage, as the CRT. Included by the include_next shims of those headers
// in platform/wasm/win32/include, by the STLport-native route
// (win32/include/crt), and by PlatformGlue.h. Only <stddef.h>/<stdarg.h> are
// pulled in: no POSIX headers (blat's winsock.h bind must not meet
// sys/socket.h). Definitions: sharedFoundation/src/linux/WasmCrt.cpp,
// WasmWide.cpp (wide names, declared by WasmWide.h).
// ======================================================================
#ifndef INCLUDED_WasmCrtNames_H
#define INCLUDED_WasmCrtNames_H

#include <stddef.h>
#include <stdarg.h>

// stdlib.h
#ifndef _MAX_PATH
#define _MAX_PATH   260
#define _MAX_DRIVE  3
#define _MAX_DIR    256
#define _MAX_FNAME  256
#define _MAX_EXT    256
#endif

#ifdef __cplusplus
extern "C" {
#endif

struct _IO_FILE;

// secure CRT (string.h)
#ifndef _ERRCODE_DEFINED
#define _ERRCODE_DEFINED
typedef int errno_t;
#endif
#ifndef _TRUNCATE
#define _TRUNCATE ((size_t)-1)
#endif
errno_t strcpy_s(char *dest, size_t size, const char *src);
errno_t strncpy_s(char *dest, size_t size, const char *src, size_t count);
errno_t strcat_s(char *dest, size_t size, const char *src);
// The secure CRT declares this file-opening function in stdio.h.
errno_t fopen_s(struct _IO_FILE **file, const char *name, const char *mode);

// string.h
int    _stricmp(const char *a, const char *b);
int    _strnicmp(const char *a, const char *b, size_t count);
int    _strcmpi(const char *a, const char *b);
int    _stricoll(const char *a, const char *b);
int    _memicmp(const void *a, const void *b, size_t count);
char  *_strlwr(char *str);
char  *_strupr(char *str);
char  *_strdup(const char *str);
char  *_strrev(char *str);

// stdio.h
int    _vsnprintf(char *buffer, size_t count, const char *format, va_list args);
int    _snprintf(char *buffer, size_t count, const char *format, ...) __attribute__((format(printf, 3, 4)));
int    _vscprintf(const char *format, va_list args);
int    _scprintf(const char *format, ...) __attribute__((format(printf, 1, 2)));
int    _fileno(struct _IO_FILE *stream);

// stdlib.h
char  *_itoa(int value, char *buffer, int radix);
char  *_ltoa(long value, char *buffer, int radix);
char  *_ultoa(unsigned long value, char *buffer, int radix);
char  *_i64toa(long long value, char *buffer, int radix);
char  *_ui64toa(unsigned long long value, char *buffer, int radix);
long long _atoi64(const char *str);
char  *_gcvt(double value, int digits, char *buffer);

// float.h / math.h
int    _isnan(double x);
int    _finite(double x);
double _hypot(double x, double y);

#ifdef __cplusplus
}
#endif

#if defined(__wasm64__) && defined(__cplusplus)
// wasm64 (LP64): the MSVC CRT's long-returning conversions have 32-bit range on native x64 (LLP64). The names are
// bound to versions with exactly that range (definitions: WasmCrt.cpp): strtol saturates at -2^31 / 2^31-1 with
// ERANGE, strtoul at 0xFFFFFFFF (a '-' negates in 32 bits), atol and atoi saturate as strtol does (R2-W32-06: measured
// in msvcr120.dll; musl's atoi wraps), and labs works on the 32-bit value. The result type stays long.
// C++ only: the C third-party libraries (zlib, pcre,
// libxml2) keep musl's (their configure link tests must find the real names). See NOTES.md "wasm64".
extern "C" {
long          swg_crt_strtol32(const char *str, char **end, int base);
unsigned long swg_crt_strtoul32(const char *str, char **end, int base);
long          swg_crt_atol32(const char *str);
int           swg_crt_atoi32(const char *str);
long          swg_crt_labs32(long value);
}
#define strtol  swg_crt_strtol32
#define strtoul swg_crt_strtoul32
#define atol    swg_crt_atol32
#define atoi    swg_crt_atoi32
#define labs    swg_crt_labs32
#endif

// ctype.h (MSVC macros)
#ifndef __isascii
#define __isascii(c) ((unsigned)(c) < 0x80)
#define __toascii(c) ((c) & 0x7f)
#define __iscsymf(c) (isalpha(c) || ((c) == '_'))
#define __iscsym(c)  (isalnum(c) || ((c) == '_'))
#endif
#ifndef _tolower
#define _tolower(c) ((c) - 'A' + 'a')
#define _toupper(c) ((c) - 'a' + 'A')
#endif

#ifdef __cplusplus
// stdlib.h (C++): _countof
extern "C++" template <typename T, size_t N> char (*swg_countof_helper(T (&)[N]))[N];
#ifndef _countof
#define _countof(a) (sizeof(*swg_countof_helper(a)))
#endif
#endif

// the wide names MSVC declares in these headers
#include "WasmWide.h"

#endif
