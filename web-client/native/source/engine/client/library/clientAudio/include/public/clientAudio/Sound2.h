#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sound2.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sound2.h"
#else
#error unsupported platform
#endif
