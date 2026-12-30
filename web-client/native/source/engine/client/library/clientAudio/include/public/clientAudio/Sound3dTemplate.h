#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Sound3dTemplate.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Sound3dTemplate.h"
#else
#error unsupported platform
#endif
