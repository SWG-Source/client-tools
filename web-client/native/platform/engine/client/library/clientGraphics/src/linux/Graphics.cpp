#if !defined(__wasm64__)
#error This target requires wasm64.
#endif
static_assert(sizeof(void*)==8, "64-bit client required");
#if !defined(PLATFORM_WASM)
#error This adapter is for the Emscripten build only
#endif
#include "../win32/Graphics.cpp"
