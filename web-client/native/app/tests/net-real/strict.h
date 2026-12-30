// diagnostic only: Windows' clock-interrupt GetTickCount (15.625 ms steps) for the native harness under Wine
#include <windows.h>
static inline DWORD StrictTick(void) { LARGE_INTEGER f, c; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&c);
	unsigned long long us = (unsigned long long)(c.QuadPart / (f.QuadPart / 1000000)); return (DWORD)((us / 15625ULL) * 15625ULL / 1000ULL); }
#define GetTickCount StrictTick
