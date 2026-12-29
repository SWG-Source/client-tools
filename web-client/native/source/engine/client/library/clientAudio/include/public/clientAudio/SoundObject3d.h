#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SoundObject3d.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SoundObject3d.h"
#else
#error unsupported platform
#endif
