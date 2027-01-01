#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sample3d.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sample3d.h"
#else
#error unsupported platform
#endif
