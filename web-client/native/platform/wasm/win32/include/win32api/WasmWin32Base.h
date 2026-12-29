// ======================================================================
//
// WasmWin32Base.h  (Win32 emulation layer for the WASM port; owner: win32 worker)
//
// The Win32 SDK types, handle types and calling-convention macros that
// engine *headers* need (e.g. sharedFoundation win32/Os.h, which names
// HWND, RECT, WPARAM, LPARAM, LRESULT, CALLBACK). No functions, so it is
// cheap to include from a header. The base integer types come from the
// shared definition, sharedFoundation/WasmWin32Types.h (shared-libs
// worker); this file only adds to it.
//
// Layouts are the Win32 (ILP32) ones; wasm32 is ILP32 too.
//
// ======================================================================

#ifndef INCLUDED_WasmWin32Base_H
#define INCLUDED_WasmWin32Base_H

#include "sharedFoundation/WasmWin32Types.h"
#include "sharedFoundation/WasmCom.h"   // GUID, IUnknown, CALLBACK/WINAPI (shared-libs)

// ----------------------------------------------------------------------
// Calling conventions and storage-class macros (no meaning on wasm32)

#ifndef WINAPI
#define WINAPI
#endif
#ifndef CALLBACK
#define CALLBACK
#endif
#ifndef APIENTRY
#define APIENTRY
#endif
#ifndef WINBASEAPI
#define WINBASEAPI
#endif
#ifndef WINUSERAPI
#define WINUSERAPI
#endif
#ifndef WINADVAPI
#define WINADVAPI
#endif
#ifndef WINGDIAPI
#define WINGDIAPI
#endif
#ifndef SHSTDAPI
#define SHSTDAPI
#endif
#ifndef __stdcall
#define __stdcall
#endif
#ifndef __cdecl
#define __cdecl
#endif
#ifndef _cdecl
#define _cdecl
#endif
#ifndef PASCAL
#define PASCAL
#endif
#ifndef CONST
#define CONST const
#endif
#ifndef VOID
#define VOID void
#endif
#ifndef IN
#define IN
#endif
#ifndef OUT
#define OUT
#endif
#ifndef OPTIONAL
#define OPTIONAL
#endif

// ----------------------------------------------------------------------
// More integer and pointer types (<windef.h>, <winnt.h>)

typedef unsigned short     ATOM;
typedef DWORD              COLORREF;
typedef WORD               LANGID;
typedef DWORD              LCID;
typedef UINT               CLIPFORMAT;
typedef long long          INT64;
typedef unsigned long long UINT64;
typedef int                INT32;
typedef unsigned int       UINT32;
typedef short              INT16;
typedef unsigned short     UINT16;
typedef signed char        INT8;
typedef unsigned char      UINT8;
typedef int                LONG32;
typedef unsigned int       ULONG32;
typedef unsigned int       DWORD32;
typedef long long          LONG64;
typedef unsigned long long ULONG64;
typedef BYTE               BOOLEAN;
typedef char               TCHAR;
typedef TCHAR             *LPTSTR;
typedef const TCHAR       *LPCTSTR;
typedef BOOL              *LPBOOL;
typedef BOOL              *PBOOL;
typedef int               *LPINT;
typedef int               *PINT;
typedef WORD              *LPWORD;
typedef WORD              *PWORD;
typedef DWORD             *PDWORD;
typedef LONG              *PLONG;
typedef BYTE              *PBYTE;
typedef CHAR              *PCHAR;
typedef CHAR              *PSTR;
typedef const CHAR        *PCSTR;
typedef WCHAR             *PWSTR;
typedef const WCHAR       *PCWSTR;
typedef UINT              *PUINT;
typedef ULONG             *PULONG;
typedef HANDLE            *PHANDLE;
typedef HANDLE            *LPHANDLE;
typedef ULONG_PTR         *PULONG_PTR;
typedef SIZE_T            *PSIZE_T;
typedef LONG               NTSTATUS;

// ----------------------------------------------------------------------
// Handles (STRICT: distinct pointer types)

#define WASM_DECLARE_HANDLE(name) struct name##__; typedef struct name##__ *name
WASM_DECLARE_HANDLE(HICON);
typedef HICON HCURSOR;
WASM_DECLARE_HANDLE(HMENU);
WASM_DECLARE_HANDLE(HBRUSH);
WASM_DECLARE_HANDLE(HDC);
WASM_DECLARE_HANDLE(HGLRC);
WASM_DECLARE_HANDLE(HBITMAP);
WASM_DECLARE_HANDLE(HFONT);
WASM_DECLARE_HANDLE(HPEN);
WASM_DECLARE_HANDLE(HRGN);
WASM_DECLARE_HANDLE(HPALETTE);
WASM_DECLARE_HANDLE(HKEY);
WASM_DECLARE_HANDLE(HKL);
WASM_DECLARE_HANDLE(HMONITOR);
WASM_DECLARE_HANDLE(HHOOK);
WASM_DECLARE_HANDLE(HACCEL);
WASM_DECLARE_HANDLE(HRSRC);
WASM_DECLARE_HANDLE(HIMC);
WASM_DECLARE_HANDLE(HIMCC);
WASM_DECLARE_HANDLE(HDROP);
WASM_DECLARE_HANDLE(HWINEVENTHOOK);
#undef WASM_DECLARE_HANDLE
typedef HANDLE  HGDIOBJ;
typedef HANDLE  HGLOBAL;
typedef HANDLE  HLOCAL;
typedef HKEY   *PHKEY;
typedef int     HFILE;

// ----------------------------------------------------------------------
// Geometry (<windef.h>)

typedef struct tagSIZE { LONG cx; LONG cy; } SIZE, *PSIZE, *LPSIZE;
typedef POINT *PPOINT, *LPPOINT;
typedef RECT  *PRECT, *LPRECT;
typedef const RECT *LPCRECT;
typedef struct tagPOINTS { SHORT x; SHORT y; } POINTS, *PPOINTS, *LPPOINTS;

// ----------------------------------------------------------------------
// Window procedure

typedef LRESULT (CALLBACK *WNDPROC)(HWND, UINT, WPARAM, LPARAM);
typedef INT_PTR (CALLBACK *DLGPROC)(HWND, UINT, WPARAM, LPARAM);
typedef void    (CALLBACK *TIMERPROC)(HWND, UINT, UINT_PTR, DWORD);
typedef INT_PTR (WINAPI   *FARPROC)();

// ----------------------------------------------------------------------
// Word/byte helpers (<windef.h>)

#define MAKEWORD(a, b)  ((WORD)(((BYTE)(((DWORD_PTR)(a)) & 0xff)) | ((WORD)((BYTE)(((DWORD_PTR)(b)) & 0xff))) << 8))
#define MAKELONG(a, b)  ((LONG)(((WORD)(((DWORD_PTR)(a)) & 0xffff)) | ((DWORD)((WORD)(((DWORD_PTR)(b)) & 0xffff))) << 16))
#define LOWORD(l)       ((WORD)(((DWORD_PTR)(l)) & 0xffff))
#define HIWORD(l)       ((WORD)((((DWORD_PTR)(l)) >> 16) & 0xffff))
#define LOBYTE(w)       ((BYTE)(((DWORD_PTR)(w)) & 0xff))
#define HIBYTE(w)       ((BYTE)((((DWORD_PTR)(w)) >> 8) & 0xff))
#define MAKEWPARAM(l, h) ((WPARAM)(DWORD)MAKELONG(l, h))
#define MAKELPARAM(l, h) ((LPARAM)(DWORD)MAKELONG(l, h))
#define MAKELRESULT(l, h) ((LRESULT)(DWORD)MAKELONG(l, h))
#define GET_X_LPARAM(lp) ((int)(short)LOWORD(lp))
#define GET_Y_LPARAM(lp) ((int)(short)HIWORD(lp))
#define MAKEINTRESOURCEA(i) ((LPSTR)((ULONG_PTR)((WORD)(i))))
#define MAKEINTRESOURCE MAKEINTRESOURCEA
#define IS_INTRESOURCE(r) ((((ULONG_PTR)(r)) >> 16) == 0)
#define MAKELANGID(p, s) ((((WORD)(s)) << 10) | (WORD)(p))
#define PRIMARYLANGID(lgid) ((WORD)(lgid) & 0x3ff)
#define SUBLANGID(lgid)     ((WORD)(lgid) >> 10)
#define LANG_NEUTRAL    0x00
#define LANG_ENGLISH    0x09
#define SUBLANG_DEFAULT 0x01
#define SUBLANG_NEUTRAL 0x00
#define RGB(r, g, b) ((COLORREF)(((BYTE)(r) | ((WORD)((BYTE)(g)) << 8)) | (((DWORD)(BYTE)(b)) << 16)))

// ----------------------------------------------------------------------
// Large integers

typedef union _ULARGE_INTEGER
{
	struct { DWORD LowPart; DWORD HighPart; };
	struct { DWORD LowPart; DWORD HighPart; } u;
	ULONGLONG QuadPart;
} ULARGE_INTEGER, *PULARGE_INTEGER;
typedef LARGE_INTEGER *PLARGE_INTEGER;

typedef struct _FILETIME { DWORD dwLowDateTime; DWORD dwHighDateTime; } FILETIME, *PFILETIME, *LPFILETIME;

typedef struct _SYSTEMTIME
{
	WORD wYear; WORD wMonth; WORD wDayOfWeek; WORD wDay;
	WORD wHour; WORD wMinute; WORD wSecond; WORD wMilliseconds;
} SYSTEMTIME, *PSYSTEMTIME, *LPSYSTEMTIME;

static_assert(sizeof(SIZE) == 8 && sizeof(FILETIME) == 8 && sizeof(SYSTEMTIME) == 16, "Win32 layouts");

// ======================================================================

#endif
