// ======================================================================
//
// PlatformGlue.h  (Emscripten platform layer for the WASM port)
//
// Replaces the SWG Source Linux PlatformGlue.h. Same role (the Win32 API
// subset the shared engine code calls), but with Win32 types and Win32
// semantics instead of the server port's approximations:
//   - types come from WasmWin32Types.h (BOOL is int, HANDLE is void *,
//     LARGE_INTEGER is the Win32 union, INVALID_HANDLE_VALUE is (HANDLE)-1);
//   - __int64 is the compiler keyword (-fms-extensions), as on MSVC;
//   - _stricmp folds to lower case and _vsnprintf has MSVC truncation
//     semantics (see PlatformGlue.cpp).
// Unused SWG Source emulations (VirtualAlloc/VirtualFree/VirtualProtect/
// IsBadReadPtr) are not carried over; nothing in the client calls them.
// 2026-12-21: ownership moved to the win32 worker. The kernel32/user32
// functions that used to be declared here (CreateFile, ReadFile, WriteFile,
// SetFilePointer, GetFileSize, CloseHandle, Sleep, GetLastError,
// OutputDebugString, MessageBox, QueryPerformance*) are now part of the
// Win32 emulation layer (platform/wasm/win32), with one handle table and a
// thread-local last error; this header keeps the MSVC CRT helpers.
//
// ======================================================================

#ifndef INCLUDED_MISC_H
#define INCLUDED_MISC_H

#include <netinet/in.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <strings.h>

#include <fcntl.h>
#include <unistd.h>
#include <pthread.h>

#include "sharedFoundation/WasmWin32Types.h"
// Native FirstPlatform.h -> WindowsWrapper.h defines NOMINMAX before <windows.h>.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "../../../../../../wasm/win32/include/win32api/WasmCrt.h"   // MSVC CRT names (_stat, _access, _MAX_PATH, ...)
// Native PlatformGlue.h declares snprintf (implemented as _vsnprintf); msvcr120 vsnprintf is _vsnprintf too.
#include "../../../../../../wasm/win32/include/win32api/WasmCrtSnprintf.h"

// ----------------------------------------------------------------------
// Strings: the MSVC CRT names (_stricmp, _strnicmp, _itoa, _vsnprintf,
// _snprintf, ...) are declared with C linkage by win32api/WasmCrtNames.h
// (included through WasmCrt.h above), as MSVC's <string.h>/<stdio.h>/<stdlib.h> do.

//Format specifier for non-portable printf
#define UINT64_FORMAT_SPECIFIER "%llu"
#define INT64_FORMAT_SPECIFIER "%lli"

//Constant definition macro for 64 bit values
#define UINT64_LITERAL(a) a ## ull
#define INT64_LITERAL(a) a ## ll

// ----------------------------------------------------------------------
// SWG helper (not Win32): true for an existing regular file.

BOOL FileExists(const char *fileName);

// ----------------------------------------------------------------------
// Command line (SWG Source helper, unchanged)

char *ConvertCommandLine(int argc, char **argv);

// ----------------------------------------------------------------------
// CRT low-level I/O names (_open/_read/_write/_close/_lseek/_tell/_creat/
// _unlink with MSVC semantics are in win32api/WasmCrt.h)

inline int _dup(int fd)                                             { return dup(fd); }
inline int _dup2(int oldfd, int newfd)                              { return dup2(oldfd, newfd); }
inline int _umask(int pmode)                                        { return umask(pmode); }

// ----------------------------------------------------------------------
// The Win32 API (kernel32, user32, ...): the native FirstPlatform.h includes
// <windows.h> in every translation unit; this is the wasm equivalent.

#include "../../../../../../wasm/win32/include/win32api/WasmWin32Api.h"

// ======================================================================

#endif //INCLUDED_MISC_H
