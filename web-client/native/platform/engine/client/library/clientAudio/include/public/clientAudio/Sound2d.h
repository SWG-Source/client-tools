#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sound2d.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sound2d.h"
#else
#error unsupported platform
#endif
