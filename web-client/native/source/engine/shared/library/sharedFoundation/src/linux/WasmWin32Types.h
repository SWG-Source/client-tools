// ======================================================================
//
// WasmWin32Types.h  (Emscripten platform layer for the WASM port)
//
// The one shared definition of the Win32 SDK base types for the wasm32
// build, used by every team instead of private copies. Sizes and
// signedness are the Win32 (ILP32) ones from <windef.h>/<winnt.h>/
// <basetsd.h>; wasm32 is also ILP32, so long/pointers are 32-bit and the
// typedefs below are layout-identical to the native Win32 client. The
// static_asserts at the end enforce that.
//
// Include as "sharedFoundation/WasmWin32Types.h". Add types only when a
// use is found; note the user in the comment.
//
// ======================================================================

#ifndef INCLUDED_WasmWin32Types_H
#define INCLUDED_WasmWin32Types_H

#include <stddef.h>
#include <stdint.h>

// ----------------------------------------------------------------------
// Integer types (<windef.h>, <winnt.h>, <basetsd.h>)

typedef int                BOOL;       // Win32 BOOL is int, not bool
typedef unsigned char      BYTE;
typedef unsigned short     WORD;
#if defined(__wasm64__)
// wasm64 is LP64 (long = 64 bits); native x64 Windows is LLP64 (long = 32 bits). The Win32 "long" types keep
// their native 32-bit width here, so they are spelled with int (same size, signedness and wrap as native x64).
typedef unsigned int       DWORD;      // 32-bit (native x64: unsigned long, 32-bit)
typedef unsigned int       UINT;
typedef int                INT;
typedef int                LONG;       // 32-bit (native x64: long, 32-bit)
typedef unsigned int       ULONG;
#else
typedef unsigned long      DWORD;      // 32-bit (ILP32)
typedef unsigned int       UINT;
typedef int                INT;
typedef long               LONG;       // 32-bit (ILP32)
typedef unsigned long      ULONG;
#endif
typedef short              SHORT;
typedef unsigned short     USHORT;
typedef char               CHAR;
typedef unsigned char      UCHAR;
typedef float              FLOAT;
typedef unsigned char      boolean;    // <rpcndr.h>; used by clientGame ClientObject.h:161
typedef long long          LONGLONG;
typedef unsigned long long ULONGLONG;
typedef unsigned long long DWORD64;
#if defined(__wasm64__)
typedef int                HRESULT;    // 32-bit (native: long)
#else
typedef long               HRESULT;
#endif
typedef unsigned short     WCHAR;      // Win32 wchar_t is 16-bit; wasm wchar_t is 32-bit, so WCHAR is not wchar_t here
#if defined(__wasm64__)
// <basetsd.h> _WIN64: the pointer-sized types are __int64 / unsigned __int64 (= long long in MSVC).
typedef long long          INT_PTR;
typedef unsigned long long UINT_PTR;
typedef long long          LONG_PTR;
typedef unsigned long long ULONG_PTR;
#else
typedef int                INT_PTR;
typedef unsigned int       UINT_PTR;
typedef long               LONG_PTR;
typedef unsigned long      ULONG_PTR;
#endif
typedef ULONG_PTR          DWORD_PTR;
typedef ULONG_PTR          SIZE_T;
typedef UINT_PTR           WPARAM;
typedef LONG_PTR           LPARAM;
typedef LONG_PTR           LRESULT;

typedef void              *PVOID;
typedef void              *LPVOID;
typedef const void        *LPCVOID;
typedef char              *LPSTR;
typedef const char        *LPCSTR;
typedef WCHAR             *LPWSTR;
typedef const WCHAR       *LPCWSTR;
typedef DWORD             *LPDWORD;
typedef BYTE              *LPBYTE;
typedef LONG              *LPLONG;

// ----------------------------------------------------------------------
// LARGE_INTEGER (<winnt.h>), the QueryPerformanceCounter type

typedef union _LARGE_INTEGER
{
	struct
	{
		DWORD LowPart;
		LONG  HighPart;
	};
	struct
	{
		DWORD LowPart;
		LONG  HighPart;
	} u;
	LONGLONG QuadPart;
} LARGE_INTEGER;

// ----------------------------------------------------------------------
// Handles: opaque pointers, as with STRICT

typedef void *HANDLE;
#define INVALID_HANDLE_VALUE (reinterpret_cast<HANDLE>(static_cast<LONG_PTR>(-1)))

struct HWND__;      typedef struct HWND__      *HWND;
struct HINSTANCE__; typedef struct HINSTANCE__ *HINSTANCE;
typedef HINSTANCE HMODULE;

// ----------------------------------------------------------------------
// Geometry (<windef.h>)

typedef struct tagPOINT { LONG x; LONG y; } POINT;
typedef struct tagRECT  { LONG left; LONG top; LONG right; LONG bottom; } RECT;

// ----------------------------------------------------------------------
// Constants

#ifndef FALSE
#define FALSE 0
#endif
#ifndef TRUE
#define TRUE 1
#endif

#ifndef MAX_PATH
#define MAX_PATH 260
#endif

#define S_OK    (static_cast<HRESULT>(0L))
#define S_FALSE (static_cast<HRESULT>(1L))
#define SUCCEEDED(hr) (static_cast<HRESULT>(hr) >= 0)
#define FAILED(hr)    (static_cast<HRESULT>(hr) < 0)

// ----------------------------------------------------------------------
// Layout checks against Win32 (ILP32), or native x64 (LLP64) under wasm64

static_assert(sizeof(BOOL) == 4 && sizeof(DWORD) == 4 && sizeof(LONG) == 4 && sizeof(WORD) == 2 && sizeof(BYTE) == 1, "Win32 integer sizes");
static_assert(sizeof(WCHAR) == 2 && sizeof(HRESULT) == 4 && sizeof(LARGE_INTEGER) == 8, "Win32 sizes");
#if defined(__wasm64__)
// Native x64 Windows (LLP64) sizes.
static_assert(sizeof(void *) == 8 && sizeof(HANDLE) == 8 && sizeof(WPARAM) == 8 && sizeof(LPARAM) == 8 && sizeof(LRESULT) == 8, "Win64 pointer-sized types");
static_assert(sizeof(INT_PTR) == 8 && sizeof(UINT_PTR) == 8 && sizeof(LONG_PTR) == 8 && sizeof(ULONG_PTR) == 8 && sizeof(SIZE_T) == 8 && sizeof(DWORD_PTR) == 8, "Win64 _PTR types");
static_assert(sizeof(ULONG) == 4 && sizeof(UINT) == 4 && sizeof(INT) == 4 && sizeof(LONGLONG) == 8 && sizeof(DWORD64) == 8, "Win64 LLP64 integer sizes");
static_assert(static_cast<LONG_PTR>(-1) < 0 && static_cast<ULONG_PTR>(-1) > 0 && static_cast<HRESULT>(-1) < 0, "Win64 signedness");
#else
static_assert(sizeof(HANDLE) == 4 && sizeof(WPARAM) == 4 && sizeof(LPARAM) == 4, "Win32 pointer-sized types");
#endif
static_assert(sizeof(boolean) == 1 && static_cast<boolean>(-1) > 0, "Win32 rpcndr boolean is unsigned 8-bit");
static_assert(sizeof(RECT) == 16 && sizeof(POINT) == 8, "Win32 geometry");
static_assert(static_cast<DWORD>(-1) > 0 && static_cast<LONG>(-1) < 0, "Win32 signedness");

// ======================================================================

#endif
