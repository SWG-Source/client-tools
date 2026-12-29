#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SampleCacheEntry.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SampleCacheEntry.h"
#else
#error unsupported platform
#endif
