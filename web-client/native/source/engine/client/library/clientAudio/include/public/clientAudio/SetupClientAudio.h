#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SetupClientAudio.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SetupClientAudio.h"
#else
#error unsupported platform
#endif
