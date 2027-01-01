#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SampleId.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SampleId.h"
#else
#error unsupported platform
#endif
