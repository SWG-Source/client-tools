#if defined(PLATFORM_WIN32)
#include "../../src/win32/SseMath.h"
#elif defined(PLATFORM_LINUX)
#include "../../src/linux/SseMath.h"
#else
#error unsupported platform
#endif
