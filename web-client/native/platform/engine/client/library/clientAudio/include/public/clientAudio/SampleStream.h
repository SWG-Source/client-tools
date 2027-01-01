#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SampleStream.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SampleStream.h"
#else
#error unsupported platform
#endif
