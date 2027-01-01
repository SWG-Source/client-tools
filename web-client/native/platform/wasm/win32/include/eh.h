// eh.h  (Win32 emulation layer for the WASM port; owner: win32 worker)
// MSVC <eh.h>: SetupSharedFoundation.cpp includes it for the SEH types,
// which come from the emulation header. set_terminate/set_unexpected are
// the standard ones (<exception>).
#ifndef INCLUDED_WasmWin32_eh_h
#define INCLUDED_WasmWin32_eh_h
#include "win32api/WasmWin32Api.h"
#include <exception>
#endif
