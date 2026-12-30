#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sound2dTemplate.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sound2dTemplate.h"
#else
#error unsupported platform
#endif
