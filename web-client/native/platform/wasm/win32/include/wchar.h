// <wchar.h> for the 16-bit wchar_t build (win32 worker): musl's declarations,
// then the MSVC wide CRT (win32api/WasmWide.h), whose definitions replace
// musl's 32-bit implementations. With a 32-bit wchar_t this is musl's header.
#ifndef SWG_SHIM_WCHAR_H
#define SWG_SHIM_WCHAR_H
#include_next <wchar.h>
#include "win32api/WasmWide.h"

#endif