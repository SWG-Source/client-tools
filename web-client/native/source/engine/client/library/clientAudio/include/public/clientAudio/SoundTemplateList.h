#if defined(PLATFORM_WIN32)
#include "../../../src/win32/SoundTemplateList.h"
#elif defined(PLATFORM_LINUX)
#include "../../../src/linux/SoundTemplateList.h"
#else
#error unsupported platform
#endif
