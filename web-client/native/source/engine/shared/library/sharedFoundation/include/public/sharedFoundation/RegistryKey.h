// Upstream platform forwarder plus a PLATFORM_LINUX (wasm) branch (owner: win32 worker).
#if defined(PLATFORM_WIN32)
#include "../../../src/win32/RegistryKey.h"
#elif defined(PLATFORM_WASM)
#include "../../../src/linux/RegistryKey.h"
#else
#error unsupported platform
#endif
