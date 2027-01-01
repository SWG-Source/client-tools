// Upstream platform forwarder plus a PLATFORM_WASM branch (owner: win32 worker):
// <windows.h> is the Win32 emulation layer (platform/wasm/win32).
#if defined(PLATFORM_WIN32)
#include "../../../src/win32/WindowsWrapper.h"
#elif defined(PLATFORM_WASM)
#include "win32api/WasmWin32Api.h"
#else
#error unsupported platform
#endif
