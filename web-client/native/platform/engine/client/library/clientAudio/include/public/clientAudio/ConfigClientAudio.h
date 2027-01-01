#if defined(PLATFORM_WIN32)
#include "../../../src/win32/ConfigClientAudio.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/ConfigClientAudio.h"
#else
#error unsupported platform
#endif
