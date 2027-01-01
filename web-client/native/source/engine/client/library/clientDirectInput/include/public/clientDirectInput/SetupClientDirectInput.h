// Emscripten platform layer: the upstream forwarding header accepts only
// PLATFORM_WIN32. The wasm client uses the win32 implementation unchanged
// (DirectInput 8 is provided by the platform dinput.h / dinput_web.cpp).
#if defined(PLATFORM_WIN32) || defined(PLATFORM_WASM)
#include "../../src/win32/SetupClientDirectInput.h"
#else
#error unsupported platform
#endif
