// Upstream forwarder plus a PLATFORM_WASM branch (owner: win32 worker).
#if defined(PLATFORM_WIN32)
#include "../../src/win32/SetupClientBugReporting.h"
#elif defined(PLATFORM_WASM)
#include "../../src/win32/SetupClientBugReporting.h"   // win32 header over the Win32 emulation layer (win32 worker)
#else
#error unsupported platform
#endif
