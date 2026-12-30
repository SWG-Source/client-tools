// sysparity_test.cpp (worker): kernel32/winmm/advapi32 values the native x64 client sees.
// Exit 0 = pass. Runs under node (run-wasm64.sh). Covers:
//  1. Clocks count from boot (not the Unix epoch): QPF 10 MHz; QPC, GetTickCount and timeGetTime
//     agree on the same boot; uptime is about one hour at process start.
//  2. Clock::timeMs (sharedFoundation, as Game.cpp:568-579 uses it) fits the native 32-bit unsigned
//     long and measures 1500 ms as 1500 ms, on the main pthread and on a worker thread.
//  3. Timer resolution: timeGetTime steps 15.625 ms by default and 10 ms after timeBeginPeriod(10)
//     (ui UISystemDependancies.cpp:19); Sleep(1) ends at the next interrupt; timeEndPeriod without
//     a matching begin fails with TIMERR_NOCANDO.
//  4. GlobalMemoryStatusEx: total = heap maximum (node has no navigator.deviceMemory), available =
//     heap headroom, load 0..100; the WinMain x64 budget from it.
//  5. GetSystemInfo: x64 values on wasm64. 6. Environment names case-insensitive.
//  7. Registry: HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid read the way SwgCuiLoginScreen.cpp:251 does.
//  8. GetComputerNameA short buffer: ERROR_BUFFER_OVERFLOW.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedDebug/Profiler.h"
#include "sharedFoundation/ExitChain.h"

#include <emscripten/heap.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef MEM_COMMIT   // until WasmWin32Api.h declares memoryapi (wasm64 worker's header)
#define MEM_COMMIT   0x00001000
#define MEM_RESERVE  0x00002000
#define MEM_DECOMMIT 0x00004000
#define MEM_RELEASE  0x00008000
extern "C" LPVOID VirtualAlloc(LPVOID address, SIZE_T size, DWORD allocationType, DWORD protect);
extern "C" BOOL VirtualFree(LPVOID address, SIZE_T size, DWORD freeType);
#endif

// 15. crypto misc.h rotates: native MSVC takes INTEL_INTRINSICS (_lrotl/_lrotr on 32-bit unsigned long, y == 0 returns x;
// Mod forms rotate by y mod 32); wasm takes the generic shift templates. Reached through the archive include root.
#include "../../crypto/src/shared/original/misc.h"

namespace FatalNamespace { extern char ms_buffer[32 * 1024]; }

// 13. Profiler.h: the native release client (no _DEBUG, no PLATFORM_LINUX) compiles profiler blocks out
#define P13_STR2(x) #x
#define P13_STR(x) P13_STR2(x)
static_assert(sizeof(P13_STR(PROFILER_BLOCK_DEFINE(a, "b"))) == 1, "PROFILER_BLOCK_DEFINE is empty in the native release client");
#ifdef SWGPERF_XPASTE
// Since the part timers (PERF-REC) the browser build sends the automatic blocks to its own recorder, and only there.
constexpr bool p13Starts(char const *a, char const *b) { return !*b || (*a == *b && p13Starts(a + 1, b + 1)); }
static_assert(p13Starts(P13_STR(PROFILER_AUTO_BLOCK_DEFINE("b")), "SwgPerf::Auto<"), "PROFILER_AUTO_BLOCK_DEFINE is the recorder's block");
#else
static_assert(sizeof(P13_STR(PROFILER_AUTO_BLOCK_DEFINE("b"))) == sizeof(P13_STR(NOP)), "PROFILER_AUTO_BLOCK_DEFINE is NOP in the native release client");
#endif

// 14. Fatal(): native x64 __debugbreak()s after reporting; with no debugger that is EXCEPTION_BREAKPOINT to the
// unhandled-exception filter, and the ExitChain/dialog lines after it never run. The test filter escapes by throwing.
static DWORD s_fatalCode;
static bool s_exitChainRan;
static LONG WINAPI fatalFilter(EXCEPTION_POINTERS *p)
{
	s_fatalCode = p->ExceptionRecord->ExceptionCode;
	throw 14;
}
static void fatalExitChainProbe() { s_exitChainRan = true; }

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static double qpcMs()
{
	LARGE_INTEGER c, f;
	QueryPerformanceCounter(&c);
	QueryPerformanceFrequency(&f);
	return static_cast<double>(c.QuadPart) * 1000.0 / static_cast<double>(f.QuadPart);
}

static void checkClock(char const *where)
{
	unsigned long const t0 = Clock::timeMs();
	Sleep(1500);
	unsigned long const t1 = Clock::timeMs();
	fprintf(stderr, "%s: Clock::timeMs %lu -> %lu (%lu ms over Sleep(1500))\n", where, t0, t1, t1 - t0);
	CHECK(t1 <= 0xFFFFFFFFUL);                 // native unsigned long is 32-bit
	CHECK(t1 - t0 >= 1500 && t1 - t0 <= 1530);
	CHECK(static_cast<int>(t1) > 0);           // SwgCuiHudAction.cpp:457 compares against 0
}

static DWORD WINAPI worker(LPVOID)
{
	checkClock("worker");
	return 0;
}

static unsigned stepOf(DWORD (*f)())
{
	DWORD last = f(), t;
	while ((t = f()) == last) {}
	last = t;
	while ((t = f()) == last) {}
	return t - last;
}

// 11. win32 ConditionVariable is Semaphore(max 1) + a waiter count; broadcast with two waiters calls
// ReleaseSemaphore(h, 2) on a max-1 semaphore. Native: FALSE / ERROR_TOO_MANY_POSTS, nobody wakes.
static HANDLE s_cvSemaphore;
static volatile int s_cvWoken;
static DWORD WINAPI cvWaiter(LPVOID)
{
	WaitForSingleObject(s_cvSemaphore, INFINITE);
	__atomic_add_fetch(&s_cvWoken, 1, __ATOMIC_SEQ_CST);
	return 0;
}

// 12. TlsFree zeroes the slot in every thread: a reallocated index reads NULL in a thread that set it before
static DWORD s_tlsIndex;
static HANDLE s_tlsSet, s_tlsGo;
static void *volatile s_tlsSeen = reinterpret_cast<void *>(1);
static DWORD WINAPI tlsWorker(LPVOID)
{
	TlsSetValue(s_tlsIndex, reinterpret_cast<void *>(0x1234));
	SetEvent(s_tlsSet);
	WaitForSingleObject(s_tlsGo, INFINITE);
	s_tlsSeen = TlsGetValue(s_tlsIndex);
	return 0;
}

int main()
{
	// 1. boot-relative clocks
	{
		LARGE_INTEGER f;
		CHECK(QueryPerformanceFrequency(&f) && f.QuadPart == 10000000LL);
		double const q = qpcMs();
		double const tick = static_cast<double>(GetTickCount64());
		fprintf(stderr, "uptime: QPC %.3f ms, GetTickCount64 %.0f ms, timeGetTime %lu ms\n", q, tick, static_cast<unsigned long>(timeGetTime()));
		CHECK(q >= 3600000.0 && q < 3600000.0 + 60000.0);   // booted one hour before the first clock read
		CHECK(q - tick >= 0.0 && q - tick < 16.0);
		CHECK(static_cast<double>(timeGetTime()) <= q + 1.0 && q - static_cast<double>(timeGetTime()) < 16.0);
		LARGE_INTEGER a, b;
		QueryPerformanceCounter(&a);
		Sleep(200);
		QueryPerformanceCounter(&b);
		double const ms = static_cast<double>(b.QuadPart - a.QuadPart) / 10000.0;
		CHECK(ms >= 200.0 && ms < 230.0);
	}

	// 3a. default timer resolution (no timeBeginPeriod yet in this process)
	{
		unsigned const s = stepOf(timeGetTime);
		fprintf(stderr, "timeGetTime step (default): %u ms\n", s);
		CHECK(s == 15 || s == 16);
		CHECK(timeEndPeriod(10) == 97);   // TIMERR_NOCANDO
		CHECK(timeBeginPeriod(0) == 97);
	}

	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
	SetupSharedFoundation::install(data);

	// 2. Clock::timeMs on the main pthread and a worker
	checkClock("main");
	HANDLE const h = CreateThread(0, 0, worker, 0, 0, 0);
	WaitForSingleObject(h, INFINITE);
	CloseHandle(h);

	// 3b. timeBeginPeriod(10), as the client's ui library does at static construction
	{
		CHECK(timeBeginPeriod(10) == 0);
		unsigned const s = stepOf(timeGetTime);
		fprintf(stderr, "timeGetTime step after timeBeginPeriod(10): %u ms\n", s);
		CHECK(s == 10);
		double worst = 0.0, total = 0.0;
		for (int i = 0; i < 20; ++i)
		{
			double const a = qpcMs();
			Sleep(1);
			double const d = qpcMs() - a;
			total += d;
			if (d > worst) worst = d;
			CHECK(d >= 0.0);
		}
		fprintf(stderr, "Sleep(1) with a 10 ms period: mean %.2f ms, worst %.2f ms\n", total / 20.0, worst);
		CHECK(total / 20.0 > 5.0 && worst < 14.0);   // ends at the next 10 ms interrupt
		double const a = qpcMs();
		Sleep(25);
		double const d = qpcMs() - a;
		CHECK(d >= 25.0 && d < 39.0);
		CHECK(timeEndPeriod(10) == 0);
		unsigned const s2 = stepOf(timeGetTime);
		CHECK(s2 == 15 || s2 == 16);
	}

	// 4. memory status and the WinMain x64 budget computed from it
	{
		MEMORYSTATUSEX m = { sizeof m };
		CHECK(GlobalMemoryStatusEx(&m));
		unsigned long long const heapMax = emscripten_get_heap_max();
		fprintf(stderr, "memory: total %llu MB, avail %llu MB, load %u%%, heap max %llu MB\n",
			m.ullTotalPhys >> 20, m.ullAvailPhys >> 20, static_cast<unsigned>(m.dwMemoryLoad), heapMax >> 20);
		CHECK(m.ullTotalPhys == heapMax);
		CHECK(m.ullAvailPhys > 0 && m.ullAvailPhys < m.ullTotalPhys);
		CHECK(m.ullAvailPhys == m.ullAvailPageFile && m.ullTotalPageFile == heapMax);
		CHECK(m.dwMemoryLoad <= 100);
		// headroom follows the heap break: grow it past the current top
		size_t const grow = static_cast<size_t>(m.ullTotalPhys - m.ullAvailPhys) + (64u << 20);
		char *volatile big = static_cast<char *>(malloc(grow));
		CHECK(big != 0);
		if (big) big[grow - 1] = 1;
		MEMORYSTATUSEX m2 = { sizeof m2 };
		GlobalMemoryStatusEx(&m2);
		CHECK(m2.ullAvailPhys + (64ULL << 20) <= m.ullAvailPhys);
		free(big);
		MEMORYSTATUS s;
		GlobalMemoryStatus(&s);
#if defined(__wasm64__)
		CHECK(static_cast<unsigned long long>(s.dwTotalPhys) == m.ullTotalPhys);   // x64: not clamped
#endif
		m.dwLength = 0;
		CHECK(!GlobalMemoryStatusEx(&m) && GetLastError() == ERROR_INVALID_PARAMETER);
	}

	// 5. GetSystemInfo
	{
		SYSTEM_INFO si;
		GetSystemInfo(&si);
		CHECK(si.dwNumberOfProcessors >= 1);
		CHECK(si.dwActiveProcessorMask != 0);
#if defined(__wasm64__)
		CHECK(si.wProcessorArchitecture == 9 && si.dwProcessorType == 8664);
		CHECK(reinterpret_cast<uintptr_t>(si.lpMaximumApplicationAddress) == 0x00007FFFFFFEFFFFULL);
#endif
	}

	// 6. environment
	{
		CHECK(SetEnvironmentVariableA("SWGCLIENT_MEMORY_SIZE_MB", "2048"));
		char b[32];
		CHECK(GetEnvironmentVariableA("swgclient_memory_size_mb", b, sizeof(b)) == 4 && strcmp(b, "2048") == 0);
		CHECK(GetEnvironmentVariableA("SWGCLIENT_MEMORY_SIZE_M", b, sizeof(b)) == 0 && GetLastError() == ERROR_ENVVAR_NOT_FOUND);
		CHECK(GetEnvironmentVariableA("SWGCLIENT_MEMORY_SIZE_MB", b, 4) == 5);
		CHECK(SetEnvironmentVariableA("SWGCLIENT_MEMORY_SIZE_MB", 0));
	}

	// 7. MachineGuid, read as SwgCuiLoginScreen.cpp:251-258 reads it
	{
		char guid[255];
		memset(guid, 0, sizeof(guid));
		DWORD size = 255;
		HKEY key;
		LONG r = RegOpenKeyExA(HKEY_LOCAL_MACHINE, "SOFTWARE\\Microsoft\\Cryptography", 0, KEY_WOW64_64KEY + KEY_READ, &key);
		CHECK(r == ERROR_SUCCESS);
		if (r == ERROR_SUCCESS)
		{
			r = RegGetValueA(key, "", "MachineGUID", RRF_RT_ANY, 0, guid, &size);
			CHECK(r == ERROR_SUCCESS && size == 37 && strlen(guid) == 36);
			bool shape = strlen(guid) == 36;
			for (int i = 0; shape && i < 36; ++i)
				shape = (i == 8 || i == 13 || i == 18 || i == 23) ? guid[i] == '-' : (isxdigit(static_cast<unsigned char>(guid[i])) && !isupper(static_cast<unsigned char>(guid[i])));
			CHECK(shape && guid[14] == '4');
			fprintf(stderr, "MachineGuid: %s\n", guid);
			RegCloseKey(key);
		}
	}

	// 8. GetComputerNameA
	{
		char b[2];
		DWORD n = sizeof(b);
		CHECK(!GetComputerNameA(b, &n) && GetLastError() == 111 && n > 2);
	}

	// 10. VirtualAlloc/VirtualFree as OsMemory.cpp:28-43 uses them (zeroed, 64 KiB aligned, native errors)
	{
		size_t const n = 4u << 20;
		for (int round = 0; round < 3; ++round)   // reuse freed memory: still zero
		{
			unsigned char *const p = static_cast<unsigned char *>(VirtualAlloc(0, n, MEM_COMMIT, PAGE_READWRITE));
			CHECK(p && (reinterpret_cast<uintptr_t>(p) & 0xFFFF) == 0);
			bool zero = true;
			for (size_t i = 0; p && i < n; i += 997)
				zero = zero && p[i] == 0;
			CHECK(zero && p && p[n - 1] == 0);
			if (p) memset(p, 0xAB, n);
			CHECK(VirtualFree(p, 0, MEM_RELEASE));
		}
		// reserve, then commit part: committed pages zero, recommit keeps data, decommit + recommit zeroes
		unsigned char *const r = static_cast<unsigned char *>(VirtualAlloc(0, 100000, MEM_RESERVE, PAGE_READWRITE));
		CHECK(r && (reinterpret_cast<uintptr_t>(r) & 0xFFFF) == 0);
		CHECK(VirtualAlloc(r + 5000, 10, MEM_COMMIT, PAGE_READWRITE) == r + 4096);
		CHECK(r[4096] == 0 && r[8191] == 0);
		r[4096] = 7;
		CHECK(VirtualAlloc(r + 4096, 4096, MEM_COMMIT, PAGE_READWRITE) == r + 4096 && r[4096] == 7);
		CHECK(VirtualFree(r + 4096, 4096, MEM_DECOMMIT));
		CHECK(VirtualAlloc(r + 4096, 4096, MEM_COMMIT, PAGE_READWRITE) == r + 4096 && r[4096] == 0);
		CHECK(!VirtualAlloc(r + 98304, 8192, MEM_COMMIT, PAGE_READWRITE) && GetLastError() == ERROR_INVALID_ADDRESS);   // past the 102400-byte reservation
		CHECK(!VirtualFree(r + 4096, 0, MEM_RELEASE) && GetLastError() == ERROR_INVALID_ADDRESS);
		CHECK(!VirtualFree(r, 4096, MEM_RELEASE) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(!VirtualFree(r, 0, MEM_RELEASE | MEM_DECOMMIT) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(VirtualFree(r, 0, MEM_RELEASE));
		CHECK(!VirtualFree(r, 0, MEM_RELEASE) && GetLastError() == ERROR_INVALID_ADDRESS);
		int local;
		CHECK(!VirtualFree(&local, 0, MEM_RELEASE) && GetLastError() == ERROR_INVALID_ADDRESS);
		CHECK(!VirtualAlloc(0, 0, MEM_COMMIT, PAGE_READWRITE) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(!VirtualAlloc(0, 4096, 0, PAGE_READWRITE) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(!VirtualAlloc(0, 4096, MEM_COMMIT, 0) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(!VirtualAlloc(&local, 4096, MEM_RESERVE, PAGE_READWRITE) && GetLastError() == ERROR_INVALID_ADDRESS);
	}

	// 10b. allocation failure returns NULL with ERROR_NOT_ENOUGH_MEMORY (ALLOW_MEMORY_GROWTH => malloc returns 0)
	CHECK(!VirtualAlloc(0, static_cast<SIZE_T>(1) << 40, MEM_COMMIT, PAGE_READWRITE) && GetLastError() == ERROR_NOT_ENOUGH_MEMORY);

	// 11. ReleaseSemaphore limits (no overflow) and the native ConditionVariable broadcast outcome
	{
		HANDLE const big = CreateSemaphoreA(0, 1, 0x7FFFFFFF, 0);
		LONG previous = -1;
		CHECK(!ReleaseSemaphore(big, 0x7FFFFFFF, &previous) && GetLastError() == ERROR_TOO_MANY_POSTS && previous == -1);
		CHECK(ReleaseSemaphore(big, 0x7FFFFFFE, &previous) && previous == 1);
		CHECK(!ReleaseSemaphore(big, 1, 0) && GetLastError() == ERROR_TOO_MANY_POSTS);
		CHECK(!ReleaseSemaphore(big, 0, 0) && GetLastError() == ERROR_INVALID_PARAMETER);
		CloseHandle(big);

		s_cvSemaphore = CreateSemaphoreA(0, 0, 1, 0);   // ConditionVariable's sem(1)
		HANDLE const w1 = CreateThread(0, 0, cvWaiter, 0, 0, 0);
		HANDLE const w2 = CreateThread(0, 0, cvWaiter, 0, 0, 0);
		Sleep(100);
		CHECK(!ReleaseSemaphore(s_cvSemaphore, 2, 0) && GetLastError() == ERROR_TOO_MANY_POSTS);   // broadcast(): sem.signal(2)
		Sleep(200);
		CHECK(s_cvWoken == 0);
		ReleaseSemaphore(s_cvSemaphore, 1, 0);   // release them one at a time to end the test
		Sleep(50);
		ReleaseSemaphore(s_cvSemaphore, 1, 0);
		CHECK(WaitForSingleObject(w1, 2000) == WAIT_OBJECT_0 && WaitForSingleObject(w2, 2000) == WAIT_OBJECT_0 && s_cvWoken == 2);
		CloseHandle(w1); CloseHandle(w2); CloseHandle(s_cvSemaphore);

		// timed wait length (monotonic deadline)
		HANDLE const e = CreateEventA(0, TRUE, FALSE, 0);
		double const t0 = qpcMs();
		CHECK(WaitForSingleObject(e, 150) == WAIT_TIMEOUT);
		double const waited = qpcMs() - t0;
		CHECK(waited >= 149 && waited < 190);
		CloseHandle(e);
	}

	// 12. TlsFree clears every thread's value
	{
		s_tlsIndex = TlsAlloc();
		s_tlsSet = CreateEventA(0, TRUE, FALSE, 0);
		s_tlsGo = CreateEventA(0, TRUE, FALSE, 0);
		HANDLE const t = CreateThread(0, 0, tlsWorker, 0, 0, 0);
		WaitForSingleObject(s_tlsSet, INFINITE);
		DWORD const old = s_tlsIndex;
		CHECK(TlsFree(old));
		CHECK(!TlsFree(old) && GetLastError() == ERROR_INVALID_PARAMETER);
		CHECK(TlsAlloc() == old);
		CHECK(TlsGetValue(old) == 0);
		SetEvent(s_tlsGo);
		WaitForSingleObject(t, INFINITE);
		CHECK(s_tlsSeen == 0);
		CHECK(TlsSetValue(old, &fails) && TlsGetValue(old) == &fails);
		TlsFree(old);
		CloseHandle(t); CloseHandle(s_tlsSet); CloseHandle(s_tlsGo);
	}

	// 14. Fatal reaches the unhandled-exception filter with EXCEPTION_BREAKPOINT, before ExitChain::fatal
	{
		ExitChain::add(fatalExitChainProbe, "sysparity fatal probe", 0, true);
		LPTOP_LEVEL_EXCEPTION_FILTER const previous = SetUnhandledExceptionFilter(fatalFilter);
		bool escaped = false;
		try
		{
			FATAL(true, ("sysparity fatal probe %d", 14));
		}
		catch (int v)
		{
			escaped = v == 14;
		}
		SetUnhandledExceptionFilter(previous);
		CHECK(escaped && s_fatalCode == 0x80000003UL && !s_exitChainRan);
		CHECK(strstr(FatalNamespace::ms_buffer, "sysparity fatal probe 14") != 0);
		ExitChain::remove(fatalExitChainProbe);
	}

	// 15. crypto rotates equal the native intrinsic results for every count
	{
		int bad = 0;
		volatile unsigned int vx = 0x9E3779B9u;
		for (unsigned int y = 0; y < 64; ++y)
		{
			volatile unsigned int vy = y;
			unsigned int const x = vx, m = vy & 31u;
			unsigned int const l = m ? ((x << m) | (x >> (32 - m))) : x;   // _lrotl(x, y) on a 32-bit unsigned long
			unsigned int const r = m ? ((x >> m) | (x << (32 - m))) : x;   // _lrotr
			if (CryptoPP::rotlMod<CryptoPP::word32>(x, vy) != l || CryptoPP::rotrMod<CryptoPP::word32>(x, vy) != r)
				++bad;
			if (y < 32 && (CryptoPP::rotlFixed<CryptoPP::word32>(x, vy) != l || CryptoPP::rotrFixed<CryptoPP::word32>(x, vy) != r
				|| CryptoPP::rotlVariable<CryptoPP::word32>(x, vy) != l || CryptoPP::rotrVariable<CryptoPP::word32>(x, vy) != r))
				++bad;
		}
		CHECK(bad == 0);
		CHECK(CryptoPP::byteReverse(static_cast<CryptoPP::word32>(0x11223344u)) == 0x44332211u);
	}

	// 16. a DLL or file the native install does not ship (the TCG client: libEverQuestTCG Manager::init/preloadFile)
	{
		CHECK(LoadLibraryExA("C:\\SWG\\SWGTCG.dll", 0, LOAD_WITH_ALTERED_SEARCH_PATH) == 0 && GetLastError() == ERROR_MOD_NOT_FOUND);
		CHECK(LoadLibraryA("NPClient64.dll") == 0 && GetLastError() == ERROR_MOD_NOT_FOUND);
		HANDLE const f = CreateFileA("p13-sysparity-no-such-file.rcc", GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, 0);
		CHECK(f == INVALID_HANDLE_VALUE && GetLastError() == ERROR_FILE_NOT_FOUND);
	}

	// 9. OutputDebugStringA goes to the console of the calling thread (no proxied fd_write)
	OutputDebugStringA("sysparity_test: OutputDebugStringA from the main pthread\n");

	SetupSharedFoundation::remove();
	fprintf(stderr, "sysparity_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
