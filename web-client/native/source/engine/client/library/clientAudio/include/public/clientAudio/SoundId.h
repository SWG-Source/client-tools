#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SoundId.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SoundId.h"
#else
#error unsupported platform
#endif
