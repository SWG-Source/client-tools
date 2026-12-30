#if defined(PLATFORM_WIN32)
#include "../../../src/win32/AudioSampleInformation.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/AudioSampleInformation.h"
#else
#error unsupported platform
#endif
