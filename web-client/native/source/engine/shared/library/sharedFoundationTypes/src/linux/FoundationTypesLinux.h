
// PRIVATE.  Do not export this header file outside the package.
// WASM port platform copy of SWG Source FoundationTypesLinux.h. Identical except the wasm64 branch:
// native Win32/x64 (FoundationTypesWin32.h) has uint32 = unsigned long and int32 = signed long, which are 32-bit
// under MSVC (LLP64). wasm32 is ILP32, so the SWG Source typedefs are kept there unchanged. wasm64 is LP64
// (long = 64 bits), so uint32/int32 are spelled unsigned int / signed int to keep the native 32-bit width.

#ifndef INCLUDED_FoundationTypesLinux_H
#define INCLUDED_FoundationTypesLinux_H

// ======================================================================
// specify what platform we're running on.

#define PLATFORM_UNIX
#define PLATFORM_LINUX

#include <cstdio>
// ======================================================================
// basic types that we assume to be around

typedef unsigned int           uint;
typedef unsigned char          uint8;
typedef unsigned short         uint16;
#if defined(__wasm64__)
typedef unsigned int           uint32;
#else
typedef unsigned long          uint32;
#endif
typedef signed char            int8;
typedef signed short           int16;
#if defined(__wasm64__)
typedef signed int             int32;
#else
typedef signed long            int32;
#endif
typedef signed long long int   int64;
typedef unsigned long long int uint64;
typedef float                  real;
typedef FILE*                  FILE_HANDLE;

static_assert(sizeof(uint8) == 1 && sizeof(uint16) == 2 && sizeof(uint32) == 4 && sizeof(uint64) == 8, "native unsigned widths");
static_assert(sizeof(int8) == 1 && sizeof(int16) == 2 && sizeof(int32) == 4 && sizeof(int64) == 8, "native signed widths");

#endif

