#if defined(PLATFORM_WIN32)
#include "../../../src/win32/Audio.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/Audio.h"
#else
#error unsupported platform
#endif
