#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SoundTemplate.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SoundTemplate.h"
#else
#error unsupported platform
#endif
