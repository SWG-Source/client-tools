// ======================================================================
// WasmCrtSnprintf.h: snprintf/vsnprintf with the native client's semantics, for SWG
// C++ TUs only. Native x64 is built with VS2013 (v120, msvcr120), which has no C99 snprintf: PlatformGlue.h declares
// `int snprintf(char*, size_t, const char*, ...)` and PlatformGlue.cpp implements it as _vsnprintf, and msvcr120's
// vsnprintf is identical to _vsnprintf (the C99 change came with the UCRT in VS2015). MSVC _vsnprintf:
//   len < count  -> len chars + terminator, returns len
//   len == count -> count chars, NO terminator, returns count
//   len > count  -> count chars, NO terminator, returns -1   (count 0: nothing written, -1 unless len is 0)
// musl's C99 versions return the needed length and always terminate. Included by PlatformGlue.h, the header native
// SWG code gets snprintf from, so third-party libraries (zlib, pcre, libxml2, dpvs, ...) keep the C library's.
// Platform emulation TUs written for C99 results (Win32*.cpp, WasmWide.cpp, WasmCrt.cpp, linux OsFile.cpp) define
// SWG_CRT_C99_SNPRINTF before their first include. Definitions: sharedFoundation/src/linux/WasmCrtSnprintf.cpp.
// ======================================================================
#if defined(__cplusplus) && !defined(SWG_CRT_C99_SNPRINTF) && !defined(INCLUDED_WasmCrtSnprintf_H)
#define INCLUDED_WasmCrtSnprintf_H
#include <stdio.h>     // the C library declares snprintf/vsnprintf under their own names first
#include <stdarg.h>
#include <stddef.h>
extern "C" {
int swg_crt_snprintf(char *buffer, size_t count, const char *format, ...) __attribute__((format(printf, 3, 4)));
int swg_crt_vsnprintf(char *buffer, size_t count, const char *format, va_list args);
}
#define snprintf  swg_crt_snprintf
#define vsnprintf swg_crt_vsnprintf
// std::snprintf / std::vsnprintf (std is STLport's _STL) must reach the same functions, whether or not <cstdio>
// already imported the C library's.
namespace std { using ::swg_crt_snprintf; using ::swg_crt_vsnprintf; }
#endif
