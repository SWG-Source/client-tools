#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sample2d.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sample2d.h"
#else
#error unsupported platform
#endif
