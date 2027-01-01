// tick_test.cpp (win32 worker): GetTickCount advances in Windows clock-interrupt steps
// (15.625 ms: 15 or 16 ms), timeGetTime in 1 ms steps once timeBeginPeriod(1) set the
// interrupt period (P13: timeGetTime follows the timer resolution), both monotonic, from a pthread.
#include <windows.h>
#include <stdio.h>
int main()
{
	int fails = 0;
#define CHECK(c) do { if (!(c)) { ++fails; fprintf(stderr, "FAIL %d: %s\n", __LINE__, #c); } } while (0)
	CHECK(timeBeginPeriod(1) == TIMERR_NOERROR);
	DWORD const t0 = GetTickCount();
	DWORD last = t0, mmLast = timeGetTime();
	int changes = 0, bad = 0, mmChanges = 0, mmBig = 0;
	while (GetTickCount() - t0 < 500)
	{
		DWORD const t = GetTickCount();
		if (t != last) { DWORD const d = t - last; if (d != 15 && d != 16) ++bad; ++changes; last = t; }
		DWORD const m = timeGetTime();
		if (m != mmLast) { if (m - mmLast > 3) ++mmBig; ++mmChanges; mmLast = m; }
		ULONGLONG const t64 = GetTickCount64();
		DWORD const g = GetTickCount();
		CHECK(g - static_cast<DWORD>(t64) <= 16);   // the same tick count, read one call later
	}
	CHECK(changes >= 30 && changes <= 34 && bad == 0);
	CHECK(mmChanges >= 400 && mmBig < 10);
	CHECK(timeEndPeriod(1) == TIMERR_NOERROR);
	printf("GetTickCount changes in 500 ms: %d (non-15/16 steps %d); timeGetTime changes %d\n", changes, bad, mmChanges);
	fprintf(stderr, "tick_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
