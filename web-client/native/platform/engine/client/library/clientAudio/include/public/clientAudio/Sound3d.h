#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sound3d.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sound3d.h"
#else
#error unsupported platform
#endif
