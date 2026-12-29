// windows.h  (Win32 emulation layer for the WASM port; owner: win32 worker)
// Every Win32 SDK header the client names maps to the one emulation header;
// see win32api/WasmWin32Api.h and NOTES-win32.md.
#ifndef INCLUDED_WasmWin32_windows_h
#define INCLUDED_WasmWin32_windows_h
#include "win32api/WasmWin32Api.h"
// windef.h: min/max unless NOMINMAX (native engine TUs define NOMINMAX in
// WindowsWrapper.h; the wasm equivalent, PlatformGlue.h, does the same)
#ifndef NOMINMAX
#include "minmax.h"
#endif
#endif
