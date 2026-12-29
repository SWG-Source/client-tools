// minmax.h  (Win32 emulation layer for the WASM port; owner: win32 worker)
// MSVC <minmax.h>: the min/max macros, exactly as the SDK defines them.
#ifndef INCLUDED_WasmWin32_minmax_h
#define INCLUDED_WasmWin32_minmax_h
#ifndef max
#define max(a,b) (((a) > (b)) ? (a) : (b))
#endif
#ifndef min
#define min(a,b) (((a) < (b)) ? (a) : (b))
#endif
#endif
