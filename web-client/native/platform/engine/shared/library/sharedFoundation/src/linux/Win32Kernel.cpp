#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
//
// Win32Kernel.cpp  (Win32 emulation layer for the WASM port; owner: win32 worker)
//
// kernel32 (and the CRT thread/string entry points the client uses) on
// Emscripten pthreads and the Emscripten FS. Each function follows the
// Win32 contract (return values, GetLastError codes); where the browser
// has no equivalent the absent case is reported the way Windows reports
// it (e.g. CreateProcess -> ERROR_FILE_NOT_FOUND). Reference for edge
// semantics: the Windows documentation, then Wine (the native reference
// client runs under Proton). Divergences: NOTES-win32.md.
//
// This file is in sharedFoundation (as PlatformGlue was) so any link of
// sharedFoundation.a gets the whole kernel32 subset.
//
// ======================================================================

#include "PlatformGlue.h"
#include "../../../../../../wasm/win32/include/win32api/WasmWin32Internal.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <malloc.h>
#include <pthread.h>
#include <sched.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#include <emscripten.h>
#include <emscripten/console.h>
#include <emscripten/heap.h>
#include <emscripten/threading.h>

using namespace WasmWin32;

// ======================================================================
// Thread-local last error

namespace
{
	__thread DWORD t_lastError;
}

void WasmWin32::setError(DWORD error)
{
	t_lastError = error;
}

DWORD WasmWin32::errorFromErrno(int error)
{
	switch (error)
	{
		case 0:            return ERROR_SUCCESS;
		case ENOENT:       return ERROR_FILE_NOT_FOUND;
		case ENOTDIR:      return ERROR_PATH_NOT_FOUND;
		case EACCES:
		case EPERM:
		case EROFS:        return ERROR_ACCESS_DENIED;
		case EEXIST:       return ERROR_ALREADY_EXISTS;
		case EBADF:        return ERROR_INVALID_HANDLE;
		case ENOMEM:       return ERROR_NOT_ENOUGH_MEMORY;
		case EINVAL:       return ERROR_INVALID_PARAMETER;
		case ENOTEMPTY:    return ERROR_DIR_NOT_EMPTY;
		case ENAMETOOLONG: return ERROR_INVALID_NAME;
		case EPIPE:        return ERROR_BROKEN_PIPE;
		case ENOSYS:       return ERROR_CALL_NOT_IMPLEMENTED;
		default:           return ERROR_INVALID_FUNCTION;
	}
}

extern "C" DWORD GetLastError()
{
	return t_lastError;
}

extern "C" void SetLastError(DWORD errorCode)
{
	t_lastError = errorCode;
}

#ifndef TIMERR_NOCANDO
#define TIMERR_NOCANDO 97   // TIMERR_BASE + 1 (mmsystem.h)
#endif

// ======================================================================
// Time. Windows counts QueryPerformanceCounter, GetTickCount, timeGetTime and
// message times from system boot. The port's boot is one hour before the
// first clock read (process start): see NOTES.md "system, memory and timing
// parity (P13)". Before P13 the base was the Unix epoch (Emscripten's
// CLOCK_MONOTONIC is performance.timeOrigin + performance.now()), a machine
// 56 years up: Clock::timeMs (32-bit unsigned long natively, Clock.cpp:436)
// saturated on wasm32 ("Preloading took [0.00] seconds", Game.cpp:579), and
// on wasm64 static_cast<int>(Clock::timeMs()) is negative half the time
// (SwgCuiHudAction.cpp:457 debounce never passes against 0). An hour of
// uptime keeps every native assumption: the client's 32-bit millisecond
// values stay positive for 24 days, and zero-initialised stamps read as long
// ago (udplibrary "resync the clock pronto", UdpLibrary.cpp:1591/2235, needs
// more than 45 s of uptime).

namespace
{
	unsigned long long const cs_bootLeadNanoseconds = 3600ULL * 1000000000ULL;
	unsigned long long s_bootNanoseconds;   // CLOCK_MONOTONIC at boot; 0 until the first read

	unsigned long long rawMonotonicNanoseconds()
	{
		struct timespec ts;
		clock_gettime(CLOCK_MONOTONIC, &ts);
		return static_cast<unsigned long long>(ts.tv_sec) * 1000000000ULL + static_cast<unsigned long long>(ts.tv_nsec);
	}

	unsigned long long nanosecondsSinceBoot()
	{
		unsigned long long const now = rawMonotonicNanoseconds();
		unsigned long long boot = __atomic_load_n(&s_bootNanoseconds, __ATOMIC_ACQUIRE);
		if (!boot)
		{
			unsigned long long expected = 0;
			unsigned long long const candidate = now - cs_bootLeadNanoseconds;
			boot = __atomic_compare_exchange_n(&s_bootNanoseconds, &expected, candidate, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE) ? candidate : expected;
		}
		return now - boot;
	}

	// Fix the boot moment before any static constructor of the client runs
	// (constructors run on the main browser thread, before main()).
	__attribute__((constructor(101))) void captureBoot()
	{
		nanosecondsSinceBoot();
	}
}

unsigned long long WasmWin32::monotonicMicroseconds()
{
	return nanosecondsSinceBoot() / 1000ULL;
}

// QueryPerformanceFrequency is 10 MHz on Windows 10 1607 and later (and under
// Wine): QPC counts 100 ns units since boot.
extern "C" BOOL QueryPerformanceCounter(LARGE_INTEGER *performanceCount)
{
	if (!performanceCount)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	performanceCount->QuadPart = static_cast<LONGLONG>(nanosecondsSinceBoot() / 100ULL);
	return TRUE;
}

extern "C" BOOL QueryPerformanceFrequency(LARGE_INTEGER *frequency)
{
	if (!frequency)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	frequency->QuadPart = 10000000LL;
	return TRUE;
}

// GetTickCount/GetTickCount64 advance only at the system clock interrupt, as on
// Windows: the tick count is the interrupt count times 15.625 ms (the default
// 64 Hz timer; timeBeginPeriod does not change GetTickCount's granularity), so
// consecutive values differ by 15 or 16 ms. Wine models the same 15.6 ms steps.
// Code that measures intervals with it (udplibrary's UdpMisc::Clock: ping,
// resend and acceleration decisions) depends on that granularity; a 1 ms tick
// count changed its retransmission behaviour (parity/net, 2026-12-21).
static unsigned long long const cs_clockInterruptMicroseconds = 15625ULL;

static unsigned long long interruptMilliseconds(unsigned long long microseconds)
{
	unsigned long long const interrupts = microseconds / cs_clockInterruptMicroseconds;
	return interrupts * cs_clockInterruptMicroseconds / 1000ULL;
}

extern "C" ULONGLONG GetTickCount64()
{
	return interruptMilliseconds(monotonicMicroseconds());
}

DWORD WasmWin32::eventTickCount(double monotonicMs)
{
	// Both the page event and CLOCK_MONOTONIC use performance.timeOrigin + performance.now().
	// Reuse captureBoot's immutable origin. A pause between two separate readings must never
	// move every subsequent event stamp into the future.
	unsigned long long boot = __atomic_load_n(&s_bootNanoseconds, __ATOMIC_ACQUIRE);
	if (!boot)
	{
		nanosecondsSinceBoot();
		boot = __atomic_load_n(&s_bootNanoseconds, __ATOMIC_ACQUIRE);
	}
	// Subtract in nanoseconds as in Emscripten's clock_time_get. The origin may
	// precede zero if the host supplies a process-relative clock.
	double const elapsedNs = monotonicMs * 1000000.0 - static_cast<double>(static_cast<long long>(boot));
	if (!(elapsedNs > 0.0 && elapsedNs < static_cast<double>(~0ULL)))
		return 0;
	return static_cast<DWORD>(interruptMilliseconds(static_cast<unsigned long long>(elapsedNs) / 1000ULL));
}

extern "C" DWORD GetTickCount()
{
	return static_cast<DWORD>(GetTickCount64());   // wraps at 2^32 ms, as on Windows
}

// The system timer resolution (winmm timeBeginPeriod/timeEndPeriod). Windows
// runs the clock interrupt at the finest period any active request asks for
// (per process since Windows 10 2004), else at 15.625 ms. The native client
// requests 10 ms for its whole life (ui UISystemDependancies.cpp:19, a static
// object). The interrupt period sets the granularity of timeGetTime (it reads
// the interrupt time) and of Sleep (a wait ends at the first interrupt at or
// after its due time); GetTickCount keeps its 15.625 ms steps.
namespace
{
	UINT const cs_timerPeriodMax = 1000000;   // TIMECAPS wPeriodMax on Windows 10/11
	enum { cs_trackedPeriods = 1001 };        // periods 1..1000 ms counted one by one
	unsigned s_periodRequests[cs_trackedPeriods];
	unsigned s_longPeriodRequests;            // requests above 1000 ms (never finer than the default)

	unsigned long long currentTimerPeriodMicroseconds()
	{
		for (UINT period = 1; period < cs_trackedPeriods; ++period)
			if (__atomic_load_n(&s_periodRequests[period], __ATOMIC_ACQUIRE))
				return period * 1000ULL < cs_clockInterruptMicroseconds ? period * 1000ULL : cs_clockInterruptMicroseconds;
		return cs_clockInterruptMicroseconds;
	}
}

extern "C" DWORD timeGetTime()
{
	unsigned long long const period = currentTimerPeriodMicroseconds();
	return static_cast<DWORD>(monotonicMicroseconds() / period * period / 1000ULL);
}

extern "C" UINT timeBeginPeriod(UINT period)
{
	if (period < 1 || period > cs_timerPeriodMax)
		return TIMERR_NOCANDO;
	if (period < cs_trackedPeriods)
		__atomic_add_fetch(&s_periodRequests[period], 1, __ATOMIC_ACQ_REL);
	else
		__atomic_add_fetch(&s_longPeriodRequests, 1, __ATOMIC_ACQ_REL);
	return TIMERR_NOERROR;
}

extern "C" UINT timeEndPeriod(UINT period)
{
	if (period < 1 || period > cs_timerPeriodMax)
		return TIMERR_NOCANDO;
	unsigned *const counter = period < cs_trackedPeriods ? &s_periodRequests[period] : &s_longPeriodRequests;
	unsigned current = __atomic_load_n(counter, __ATOMIC_ACQUIRE);
	do
	{
		if (!current)
			return TIMERR_NOCANDO;   // no matching timeBeginPeriod
	}
	while (!__atomic_compare_exchange_n(counter, &current, current - 1, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE));
	return TIMERR_NOERROR;
}

extern "C" void Sleep(DWORD milliseconds)
{
	if (milliseconds == 0)
	{
		// Sleep(0): give up the rest of the time slice to a ready thread of
		// equal priority, else return at once. Every pthread is its own Web
		// Worker (its own OS thread), so nothing waits for this one's slice.
		sched_yield();
		return;
	}
	if (milliseconds == INFINITE)
	{
		for (;;)
			pause();
	}
	// Wake at the first clock interrupt at or after the due time.
	unsigned long long const period = currentTimerPeriodMicroseconds();
	unsigned long long const due = monotonicMicroseconds() + static_cast<unsigned long long>(milliseconds) * 1000ULL;
	unsigned long long const wake = (due + period - 1) / period * period;
	for (;;)
	{
		unsigned long long const now = monotonicMicroseconds();
		if (now >= wake)
			return;
		unsigned long long const remaining = wake - now;
		struct timespec ts;
		ts.tv_sec  = static_cast<time_t>(remaining / 1000000ULL);
		ts.tv_nsec = static_cast<long>(remaining % 1000000ULL) * 1000L;
		nanosleep(&ts, 0);
	}
}

extern "C" DWORD SleepEx(DWORD milliseconds, BOOL)
{
	Sleep(milliseconds);   // no APCs exist, so an alertable sleep is never interrupted
	return 0;
}

// FILETIME: 100 ns ticks since 1601-01-01 UTC.
static const unsigned long long cs_epochDifference100ns = 116444736000000000ULL;

static void unixToFileTime(struct timeval const &tv, FILETIME *ft)
{
	unsigned long long const t = static_cast<unsigned long long>(tv.tv_sec) * 10000000ULL + static_cast<unsigned long long>(tv.tv_usec) * 10ULL + cs_epochDifference100ns;
	ft->dwLowDateTime  = static_cast<DWORD>(t & 0xffffffffULL);
	ft->dwHighDateTime = static_cast<DWORD>(t >> 32);
}

static void tmToSystemTime(struct tm const &t, int milliseconds, LPSYSTEMTIME st)
{
	st->wYear         = static_cast<WORD>(t.tm_year + 1900);
	st->wMonth        = static_cast<WORD>(t.tm_mon + 1);
	st->wDayOfWeek    = static_cast<WORD>(t.tm_wday);
	st->wDay          = static_cast<WORD>(t.tm_mday);
	st->wHour         = static_cast<WORD>(t.tm_hour);
	st->wMinute       = static_cast<WORD>(t.tm_min);
	st->wSecond       = static_cast<WORD>(t.tm_sec);
	st->wMilliseconds = static_cast<WORD>(milliseconds);
}

extern "C" void GetSystemTime(LPSYSTEMTIME systemTime)
{
	struct timeval tv;
	gettimeofday(&tv, 0);
	time_t const s = tv.tv_sec;
	struct tm t;
	gmtime_r(&s, &t);
	tmToSystemTime(t, static_cast<int>(tv.tv_usec / 1000), systemTime);
}

extern "C" void GetLocalTime(LPSYSTEMTIME systemTime)
{
	struct timeval tv;
	gettimeofday(&tv, 0);
	time_t const s = tv.tv_sec;
	struct tm t;
	localtime_r(&s, &t);
	tmToSystemTime(t, static_cast<int>(tv.tv_usec / 1000), systemTime);
}

extern "C" void GetSystemTimeAsFileTime(LPFILETIME fileTime)
{
	struct timeval tv;
	gettimeofday(&tv, 0);
	unixToFileTime(tv, fileTime);
}

extern "C" BOOL SystemTimeToFileTime(const SYSTEMTIME *st, LPFILETIME ft)
{
	if (!st || !ft || st->wMonth < 1 || st->wMonth > 12 || st->wDay < 1 || st->wDay > 31 || st->wHour > 23 || st->wMinute > 59 || st->wSecond > 59 || st->wMilliseconds > 999 || st->wYear < 1601)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	struct tm t;
	memset(&t, 0, sizeof(t));
	t.tm_year = st->wYear - 1900;
	t.tm_mon  = st->wMonth - 1;
	t.tm_mday = st->wDay;
	t.tm_hour = st->wHour;
	t.tm_min  = st->wMinute;
	t.tm_sec  = st->wSecond;
	long long const seconds = static_cast<long long>(timegm(&t));
	unsigned long long const v = static_cast<unsigned long long>(seconds * 10000000LL) + static_cast<unsigned long long>(st->wMilliseconds) * 10000ULL + cs_epochDifference100ns;
	ft->dwLowDateTime  = static_cast<DWORD>(v & 0xffffffffULL);
	ft->dwHighDateTime = static_cast<DWORD>(v >> 32);
	return TRUE;
}

extern "C" BOOL FileTimeToSystemTime(const FILETIME *ft, LPSYSTEMTIME st)
{
	if (!ft || !st)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	unsigned long long const v = (static_cast<unsigned long long>(ft->dwHighDateTime) << 32) | ft->dwLowDateTime;
	if (v < cs_epochDifference100ns)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	unsigned long long const unix100 = v - cs_epochDifference100ns;
	time_t const s = static_cast<time_t>(unix100 / 10000000ULL);
	struct tm t;
	gmtime_r(&s, &t);
	tmToSystemTime(t, static_cast<int>((unix100 % 10000000ULL) / 10000ULL), st);
	return TRUE;
}

// ======================================================================
// Kernel object table

namespace
{
	pthread_mutex_t s_tableMutex = PTHREAD_MUTEX_INITIALIZER;
	Object        **s_table;
	int             s_tableSize;

	// Every wait and every state change of a waitable object happens under
	// s_waitMutex; s_waitCondition is broadcast on any change.
	pthread_mutex_t s_waitMutex;
	pthread_cond_t  s_waitCondition;
	pthread_once_t  s_waitOnce = PTHREAD_ONCE_INIT;
	void initWaitMutex()
	{
		pthread_mutexattr_t a;
		pthread_mutexattr_init(&a);
		pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE);
		pthread_mutex_init(&s_waitMutex, &a);
		pthread_mutexattr_destroy(&a);
		// Windows wait timeouts count elapsed time and ignore wall-clock changes:
		// time out against CLOCK_MONOTONIC. Every user of s_waitCondition takes
		// waitLock() (and so this once) first.
		pthread_condattr_t c;
		pthread_condattr_init(&c);
		pthread_condattr_setclock(&c, CLOCK_MONOTONIC);
		pthread_cond_init(&s_waitCondition, &c);
		pthread_condattr_destroy(&c);
	}

	inline int handleToIndex(HANDLE h)
	{
		uintptr_t const v = reinterpret_cast<uintptr_t>(h);
		if (v == 0 || (v & 3) != 0)
			return -1;
		return static_cast<int>(v / 4) - 1;
	}

	HANDLE const cs_currentProcess = reinterpret_cast<HANDLE>(static_cast<intptr_t>(-1));
	HANDLE const cs_currentThread  = reinterpret_cast<HANDLE>(static_cast<intptr_t>(-2));
}

void WasmWin32::waitLock()   { pthread_once(&s_waitOnce, initWaitMutex); pthread_mutex_lock(&s_waitMutex); }
void WasmWin32::waitUnlock() { pthread_mutex_unlock(&s_waitMutex); }
void WasmWin32::signalChanged() { pthread_cond_broadcast(&s_waitCondition); }

// W32-04: WaitForSingle/MultipleObjects waiters sleep on their own condition variable and are registered with the
// objects they wait for, so SetEvent/ReleaseSemaphore/ReleaseMutex/thread exit wake only that object's waiters
// (native wakes only the object's wait list). s_waitMutex still makes multi-object checks atomic.
// s_waitCondition stays for the internal waits (thread start/suspend, pipes) and signalChanged().
namespace
{
	struct Waiter
	{
		pthread_cond_t  cond;
		Object *const  *objects;
		DWORD           count;
		Waiter         *next;
	};
	Waiter         *s_waiters;             // guarded by s_waitMutex
	unsigned        s_waitWakeups;         // waiter wakeups (diagnostic, swg_win32_wait_wakeups)
	__thread Waiter t_waiter;
	__thread bool   t_waiterReady;

	Waiter *threadWaiter()
	{
		if (!t_waiterReady)
		{
			pthread_condattr_t c;
			pthread_condattr_init(&c);
			pthread_condattr_setclock(&c, CLOCK_MONOTONIC);   // timeouts count elapsed time, as on Windows
			pthread_cond_init(&t_waiter.cond, &c);
			pthread_condattr_destroy(&c);
			t_waiterReady = true;
		}
		return &t_waiter;
	}

	// wake the waiters whose wait set contains an object matching o (caller holds waitLock())
	void wakeWaitersOf(Object const *o)
	{
		for (Waiter *w = s_waiters; w; w = w->next)
			for (DWORD i = 0; i < w->count; ++i)
			{
				Object const *const x = w->objects[i];
				if (x == o || (o->kind == OK_thread && x->kind == OK_thread && x->thread == o->thread))
				{
					pthread_cond_signal(&w->cond);
					break;
				}
			}
	}

	// thread exit: every waiter on a thread object that refers to record r
	void wakeThreadWaiters(WasmWin32::ThreadRecord const *r)
	{
		for (Waiter *w = s_waiters; w; w = w->next)
			for (DWORD i = 0; i < w->count; ++i)
				if (w->objects[i]->kind == OK_thread && w->objects[i]->thread == r)
				{
					pthread_cond_signal(&w->cond);
					break;
				}
	}

	// W32-06: GetCurrentThread()/GetCurrentProcess() are waitable pseudo handles that are never signalled while
	// the caller runs (a thread or process cannot outlive its own wait)
	Object s_pseudoObject = { OK_process };
}

extern "C" EMSCRIPTEN_KEEPALIVE unsigned swg_win32_wait_wakeups()
{
	return __atomic_load_n(&s_waitWakeups, __ATOMIC_RELAXED);
}

static Object *newObject(ObjectKind kind)
{
	Object *const o = static_cast<Object *>(calloc(1, sizeof(Object)));
	o->kind = kind;
	o->references = 1;
	return o;
}

HANDLE WasmWin32::insertObject(Object *object)
{
	pthread_mutex_lock(&s_tableMutex);
	int index = -1;
	for (int i = 0; i < s_tableSize; ++i)
		if (!s_table[i])
		{
			index = i;
			break;
		}
	if (index < 0)
	{
		int const newSize = s_tableSize ? s_tableSize * 2 : 256;
		Object **const t = static_cast<Object **>(realloc(s_table, sizeof(Object *) * static_cast<size_t>(newSize)));
		if (!t)
		{
			pthread_mutex_unlock(&s_tableMutex);
			setError(ERROR_NOT_ENOUGH_MEMORY);
			return 0;
		}
		memset(t + s_tableSize, 0, sizeof(Object *) * static_cast<size_t>(newSize - s_tableSize));
		index = s_tableSize;
		s_table = t;
		s_tableSize = newSize;
	}
	s_table[index] = object;
	pthread_mutex_unlock(&s_tableMutex);
	return reinterpret_cast<HANDLE>(static_cast<uintptr_t>((index + 1) * 4));
}

Object *WasmWin32::lookupAny(HANDLE handle)
{
	int const index = handleToIndex(handle);
	Object *o = 0;
	pthread_mutex_lock(&s_tableMutex);
	if (index >= 0 && index < s_tableSize)
		o = s_table[index];
	pthread_mutex_unlock(&s_tableMutex);
	if (!o)
		setError(ERROR_INVALID_HANDLE);
	return o;
}

Object *WasmWin32::lookup(HANDLE handle, ObjectKind kind)
{
	Object *const o = lookupAny(handle);
	if (o && o->kind != kind)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	return o;
}

namespace
{
	// A handle's object for the duration of one call (E5-645/E5-624): looked up and referenced under waitLock
	// (CloseHandle releases under it), released when the call ends. Natively the kernel holds such a reference
	// while a call runs, so another thread's CloseHandle of the same handle cannot free the object under it.
	struct Held
	{
		Object *o;
		explicit Held(Object *adopted) : o(adopted) {}
		Held(HANDLE h, ObjectKind kind) : o(0)
		{
			waitLock();
			o = lookup(h, kind);
			if (o)
				++o->references;
			waitUnlock();
		}
		~Held()
		{
			if (!o)
				return;
			waitLock();
			releaseObject(o);
			waitUnlock();
		}
	private:
		Held(Held const &);
		Held &operator=(Held const &);
	};
	// RT-05-01: the sync and thread calls hold their object the same way (SetEvent ... GetExitCodeThread).
}

// ----------------------------------------------------------------------
// Named objects (namespace per module; see NOTES-win32.md)

namespace
{
	struct NamedEntry { char *name; Object *object; NamedEntry *next; };
	NamedEntry *s_named;   // guarded by s_waitMutex

	Object *findNamed(char const *name)
	{
		for (NamedEntry *e = s_named; e; e = e->next)
			if (strcmp(e->name, name) == 0)
				return e->object;
		return 0;
	}

	void addNamed(char const *name, Object *object)
	{
		NamedEntry *const e = static_cast<NamedEntry *>(malloc(sizeof(NamedEntry)));
		e->name = strdup(name);
		e->object = object;
		e->next = s_named;
		s_named = e;
		object->name = e->name;
	}

	void removeNamed(Object *object)
	{
		for (NamedEntry **p = &s_named; *p; p = &(*p)->next)
			if ((*p)->object == object)
			{
				NamedEntry *const e = *p;
				*p = e->next;
				free(e->name);
				free(e);
				object->name = 0;
				return;
			}
	}
}

// Forward declarations of per-kind teardown.
static void destroyPipeEnd(Object *o);
static void destroyThread(Object *o);
static void destroyFind(Object *o);

void WasmWin32::releaseObject(Object *o)
{
	if (--o->references > 0)
		return;
	if (o->name)
		removeNamed(o);
	switch (o->kind)
	{
		case OK_file:
			if (o->file) fclose(o->file);
			if (o->deleteOnClose) { unlink(o->deleteOnClose); free(o->deleteOnClose); }   // W32-08
			break;
		case OK_pipeRead:
		case OK_pipeWrite: destroyPipeEnd(o); break;
		case OK_thread:    destroyThread(o); break;
		case OK_find:      destroyFind(o); break;
		case OK_mapping:   if (o->mapFd >= 0) close(o->mapFd); break;
		default: break;
	}
	free(o);
}

extern "C" BOOL CloseHandle(HANDLE object)
{
	if (object == cs_currentProcess || object == cs_currentThread)
		return TRUE;   // pseudo handles: closing them is a no-op that succeeds
	int const index = handleToIndex(object);
	Object *o = 0;
	pthread_mutex_lock(&s_tableMutex);
	if (index >= 0 && index < s_tableSize)
	{
		o = s_table[index];
		s_table[index] = 0;
	}
	pthread_mutex_unlock(&s_tableMutex);
	if (!o)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	waitLock();
	if (o->kind == OK_pipeRead || o->kind == OK_pipeWrite)
		signalChanged();
	releaseObject(o);
	waitUnlock();
	return TRUE;
}

// ======================================================================
// Threads

struct WasmWin32::ThreadRecord
{
	pthread_t              pthread;
	DWORD                  id;
	bool                   finished;
	DWORD                  exitCode;
	int                    priority;
	LPTHREAD_START_ROUTINE start;
	unsigned (*crtStart)(void *);
	LPVOID                 parameter;
	int                    suspendCount;      // CREATE_SUSPENDED gate (only state a wasm thread can have)
	int                    references;        // thread objects referring to this record + the running thread
};

namespace
{
	DWORD           s_nextThreadId = 0x100;
	__thread DWORD  t_threadId;
	__thread ThreadRecord *t_threadRecord;

	ThreadRecord *currentRecord()
	{
		if (!t_threadRecord)
		{
			// a thread not created through CreateThread/_beginthreadex (the main thread, Emscripten's own)
			ThreadRecord *const r = static_cast<ThreadRecord *>(calloc(1, sizeof(ThreadRecord)));
			r->pthread = pthread_self();
			r->id = GetCurrentThreadId();
			r->exitCode = STILL_ACTIVE;
			r->references = 1;
			t_threadRecord = r;
		}
		return t_threadRecord;
	}

	void dropRecord(ThreadRecord *r)
	{
		// caller holds waitLock()
		if (--r->references == 0)
			free(r);
	}
}

static void destroyThread(Object *o)
{
	if (o->thread)
		dropRecord(o->thread);
}

extern "C" DWORD GetCurrentThreadId()
{
	if (!t_threadId)
		t_threadId = __atomic_fetch_add(&s_nextThreadId, 4, __ATOMIC_SEQ_CST);   // Windows thread ids are multiples of 4
	return t_threadId;
}

extern "C" HANDLE GetCurrentThread()
{
	return cs_currentThread;
}

extern "C" HANDLE GetCurrentProcess()
{
	return cs_currentProcess;
}

extern "C" DWORD GetCurrentProcessId()
{
	return static_cast<DWORD>(getpid());
}

static void finishThread(DWORD exitCode)
{
	ThreadRecord *const r = currentRecord();
	waitLock();
	r->finished = true;
	r->exitCode = exitCode;
	signalChanged();
	wakeThreadWaiters(r);
	dropRecord(r);
	t_threadRecord = 0;
	waitUnlock();
}

static void *threadEntry(void *argument)
{
	ThreadRecord *const r = static_cast<ThreadRecord *>(argument);
	t_threadRecord = r;
	r->id = GetCurrentThreadId();
	waitLock();
	signalChanged();                     // creator waits for the id
	while (r->suspendCount > 0)
		pthread_cond_wait(&s_waitCondition, &s_waitMutex);
	waitUnlock();
	DWORD const code = r->crtStart ? static_cast<DWORD>(r->crtStart(r->parameter)) : r->start(r->parameter);
	finishThread(code);
	return 0;
}

static HANDLE createThreadCommon(LPTHREAD_START_ROUTINE start, unsigned (*crtStart)(void *), LPVOID parameter, SIZE_T stackSize, DWORD flags, DWORD *threadId)
{
	ThreadRecord *const r = static_cast<ThreadRecord *>(calloc(1, sizeof(ThreadRecord)));
	r->start = start;
	r->crtStart = crtStart;
	r->parameter = parameter;
	r->exitCode = STILL_ACTIVE;
	r->suspendCount = (flags & CREATE_SUSPENDED) ? 1 : 0;
	r->references = 2;   // the handle and the running thread

	Object *const o = newObject(OK_thread);
	o->thread = r;
	HANDLE const h = insertObject(o);

	pthread_attr_t attributes;
	pthread_attr_init(&attributes);
	pthread_attr_setdetachstate(&attributes, PTHREAD_CREATE_DETACHED);
	if (stackSize)
		pthread_attr_setstacksize(&attributes, stackSize < 65536 ? 65536 : stackSize);
	waitLock();
	int const result = pthread_create(&r->pthread, &attributes, threadEntry, r);
	pthread_attr_destroy(&attributes);
	if (result != 0)
	{
		r->references = 1;
		waitUnlock();
		CloseHandle(h);
		setError(ERROR_NOT_ENOUGH_MEMORY);   // Windows: thread creation failure for lack of resources
		return 0;
	}
	while (r->id == 0)
		pthread_cond_wait(&s_waitCondition, &s_waitMutex);
	if (threadId)
		*threadId = r->id;
	waitUnlock();
	return h;
}

extern "C" HANDLE CreateThread(LPSECURITY_ATTRIBUTES, SIZE_T stackSize, LPTHREAD_START_ROUTINE start, LPVOID parameter, DWORD creationFlags, LPDWORD threadId)
{
	return createThreadCommon(start, 0, parameter, stackSize, creationFlags, threadId);
}

extern "C" uintptr_t _beginthreadex(void *, unsigned stackSize, unsigned (__stdcall *start)(void *), void *argument, unsigned initFlag, unsigned *threadId)
{
	DWORD id = 0;
	HANDLE const h = createThreadCommon(0, start, argument, stackSize, initFlag, &id);
	if (threadId)
		*threadId = id;
	return reinterpret_cast<uintptr_t>(h);   // 0 on failure, as the CRT returns
}

extern "C" void _endthreadex(unsigned exitCode)
{
	finishThread(exitCode);
	pthread_exit(0);
}

extern "C" void ExitThread(DWORD exitCode)
{
	finishThread(exitCode);
	pthread_exit(0);
}

extern "C" DWORD ResumeThread(HANDLE thread)
{
	Held const held(thread, OK_thread);
	Object *const o = held.o;
	if (!o)
		return static_cast<DWORD>(-1);
	waitLock();
	DWORD const previous = static_cast<DWORD>(o->thread->suspendCount);
	if (o->thread->suspendCount > 0 && --o->thread->suspendCount == 0)
		signalChanged();
	waitUnlock();
	return previous;
}

// A running wasm thread cannot be stopped from another thread. Neither call
// is reached in release play (AsynchronousLoader suspend/resume is _DEBUG
// only; Thread::kill from another thread is used only by sharedStatusWindow
// LogWindow). They fail with ERROR_NOT_SUPPORTED; see NOTES-win32.md.
extern "C" DWORD SuspendThread(HANDLE thread)
{
	Held const held(thread, OK_thread);
	if (!held.o)
		return static_cast<DWORD>(-1);
	setError(ERROR_NOT_SUPPORTED);
	return static_cast<DWORD>(-1);
}

extern "C" BOOL TerminateThread(HANDLE thread, DWORD)
{
	Held const held(thread, OK_thread);
	if (!held.o)
		return FALSE;
	setError(ERROR_NOT_SUPPORTED);
	return FALSE;
}

extern "C" BOOL GetExitCodeThread(HANDLE thread, LPDWORD exitCode)
{
	ThreadRecord *r = 0;
	Held held(0);
	if (thread == cs_currentThread)
		r = currentRecord();
	else
	{
		Held h(thread, OK_thread);
		if (!h.o)
			return FALSE;
		held.o = h.o;   // ownership moves to the outer holder
		h.o = 0;
		r = held.o->thread;
	}
	if (exitCode)
	{
		waitLock();
		*exitCode = r->finished ? r->exitCode : STILL_ACTIVE;
		waitUnlock();
	}
	return TRUE;
}

// Browsers have no thread or process priorities: the value is recorded and
// returned by the getters, and the call succeeds, as Windows' does.
extern "C" BOOL SetThreadPriority(HANDLE thread, int priority)
{
	ThreadRecord *r = 0;
	Held held(0);
	if (thread == cs_currentThread)
		r = currentRecord();
	else
	{
		Held h(thread, OK_thread);
		if (!h.o)
			return FALSE;
		held.o = h.o;   // ownership moves to the outer holder
		h.o = 0;
		r = held.o->thread;
	}
	r->priority = priority;
	return TRUE;
}

extern "C" int GetThreadPriority(HANDLE thread)
{
	if (thread == cs_currentThread)
		return currentRecord()->priority;
	Held const held(thread, OK_thread);
	return held.o ? held.o->thread->priority : 0x7fffffff;   // THREAD_PRIORITY_ERROR_RETURN
}

namespace { DWORD s_priorityClass = NORMAL_PRIORITY_CLASS; }

extern "C" BOOL SetPriorityClass(HANDLE process, DWORD priorityClass)
{
	if (process != cs_currentProcess)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	switch (priorityClass)
	{
		case IDLE_PRIORITY_CLASS: case BELOW_NORMAL_PRIORITY_CLASS: case NORMAL_PRIORITY_CLASS:
		case ABOVE_NORMAL_PRIORITY_CLASS: case HIGH_PRIORITY_CLASS: case REALTIME_PRIORITY_CLASS:
			s_priorityClass = priorityClass;
			return TRUE;
		default:
			setError(ERROR_INVALID_PARAMETER);
			return FALSE;
	}
}

extern "C" DWORD GetPriorityClass(HANDLE process)
{
	if (process != cs_currentProcess)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	return s_priorityClass;
}

extern "C" BOOL DuplicateHandle(HANDLE sourceProcess, HANDLE source, HANDLE targetProcess, LPHANDLE target, DWORD, BOOL, DWORD options)
{
	if (sourceProcess != cs_currentProcess || targetProcess != cs_currentProcess || !target)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	Object *o = 0;
	waitLock();
	if (source == cs_currentThread)
	{
		// a real handle to the calling thread (Thread::attach for the main thread)
		ThreadRecord *const r = currentRecord();
		++r->references;
		o = newObject(OK_thread);
		o->thread = r;
	}
	else if (source == cs_currentProcess)
	{
		o = newObject(OK_process);
	}
	else
	{
		o = lookupAny(source);
		if (!o)
		{
			waitUnlock();
			return FALSE;
		}
		++o->references;
	}
	waitUnlock();
	*target = insertObject(o);
	if (options & DUPLICATE_CLOSE_SOURCE)
		CloseHandle(source);
	return TRUE;
}

// ----------------------------------------------------------------------
// Thread-local storage: TLS_MINIMUM_AVAILABLE + expansion = 1088 slots on Windows

namespace
{
	enum { cs_tlsSlots = 1088 };
	unsigned char s_tlsUsed[cs_tlsSlots];
	pthread_mutex_t s_tlsMutex = PTHREAD_MUTEX_INITIALIZER;
	// Windows TlsFree zeroes the slot in every thread (ThreadZeroTlsCell), so a
	// later TlsAlloc of the same index reads NULL everywhere. Each free bumps the
	// slot's generation; a thread's value counts only if it was stored in the
	// slot's current generation.
	unsigned        s_tlsGeneration[cs_tlsSlots];   // guarded by s_tlsMutex for writes
	__thread void    *t_tls[cs_tlsSlots];
	__thread unsigned t_tlsGeneration[cs_tlsSlots];
}

extern "C" DWORD TlsAlloc()
{
	pthread_mutex_lock(&s_tlsMutex);
	for (int i = 0; i < cs_tlsSlots; ++i)
		if (!s_tlsUsed[i])
		{
			s_tlsUsed[i] = 1;
			pthread_mutex_unlock(&s_tlsMutex);
			return static_cast<DWORD>(i);   // the slot reads as NULL in every thread (cleared by TlsFree)
		}
	pthread_mutex_unlock(&s_tlsMutex);
	setError(ERROR_NO_MORE_ITEMS);
	return TLS_OUT_OF_INDEXES;
}

extern "C" BOOL TlsFree(DWORD index)
{
	if (index >= static_cast<DWORD>(cs_tlsSlots) || !s_tlsUsed[index])
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	pthread_mutex_lock(&s_tlsMutex);
	if (!s_tlsUsed[index])
	{
		pthread_mutex_unlock(&s_tlsMutex);
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	t_tls[index] = 0;
	__atomic_add_fetch(&s_tlsGeneration[index], 1, __ATOMIC_RELEASE);   // every other thread's value is now stale
	s_tlsUsed[index] = 0;
	pthread_mutex_unlock(&s_tlsMutex);
	return TRUE;
}

extern "C" LPVOID TlsGetValue(DWORD index)
{
	if (index >= static_cast<DWORD>(cs_tlsSlots))
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	setError(ERROR_SUCCESS);   // documented: TlsGetValue clears the last error on success
	return (t_tlsGeneration[index] == __atomic_load_n(&s_tlsGeneration[index], __ATOMIC_ACQUIRE)) ? t_tls[index] : 0;
}

extern "C" BOOL TlsSetValue(DWORD index, LPVOID value)
{
	if (index >= static_cast<DWORD>(cs_tlsSlots))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	t_tls[index] = value;
	t_tlsGeneration[index] = __atomic_load_n(&s_tlsGeneration[index], __ATOMIC_ACQUIRE);
	return TRUE;
}

// ======================================================================
// Synchronization objects

extern "C" void InitializeCriticalSection(LPCRITICAL_SECTION section)
{
	memset(section, 0, sizeof(*section));
	pthread_mutex_t *const m = static_cast<pthread_mutex_t *>(malloc(sizeof(pthread_mutex_t)));
	pthread_mutexattr_t a;
	pthread_mutexattr_init(&a);
	pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE);   // critical sections are recursive
	pthread_mutex_init(m, &a);
	pthread_mutexattr_destroy(&a);
	section->DebugInfo = m;
	section->LockCount = -1;
}

extern "C" BOOL InitializeCriticalSectionAndSpinCount(LPCRITICAL_SECTION section, DWORD spinCount)
{
	InitializeCriticalSection(section);
	section->SpinCount = spinCount;
	return TRUE;
}

extern "C" void EnterCriticalSection(LPCRITICAL_SECTION section)
{
	pthread_mutex_lock(static_cast<pthread_mutex_t *>(section->DebugInfo));
	++section->RecursionCount;
	section->OwningThread = reinterpret_cast<HANDLE>(static_cast<uintptr_t>(GetCurrentThreadId()));
}

extern "C" BOOL TryEnterCriticalSection(LPCRITICAL_SECTION section)
{
	if (pthread_mutex_trylock(static_cast<pthread_mutex_t *>(section->DebugInfo)) != 0)
		return FALSE;
	++section->RecursionCount;
	section->OwningThread = reinterpret_cast<HANDLE>(static_cast<uintptr_t>(GetCurrentThreadId()));
	return TRUE;
}

extern "C" void LeaveCriticalSection(LPCRITICAL_SECTION section)
{
	if (--section->RecursionCount == 0)
		section->OwningThread = 0;
	pthread_mutex_unlock(static_cast<pthread_mutex_t *>(section->DebugInfo));
}

extern "C" void DeleteCriticalSection(LPCRITICAL_SECTION section)
{
	pthread_mutex_t *const m = static_cast<pthread_mutex_t *>(section->DebugInfo);
	if (m)
	{
		pthread_mutex_destroy(m);
		free(m);
	}
	memset(section, 0, sizeof(*section));
}

// Creates or opens a named sync object; Win32 rules: same name and kind ->
// a new handle to the existing object with ERROR_ALREADY_EXISTS; same name,
// other kind -> NULL with ERROR_INVALID_HANDLE.
static HANDLE createSync(ObjectKind kind, LPCSTR name, Object *(*make)(void *), void *context)
{
	waitLock();
	if (name && *name)
	{
		Object *const existing = findNamed(name);
		if (existing)
		{
			if (existing->kind != kind)
			{
				waitUnlock();
				setError(ERROR_INVALID_HANDLE);
				return 0;
			}
			++existing->references;
			waitUnlock();
			HANDLE const h = insertObject(existing);
			setError(ERROR_ALREADY_EXISTS);
			return h;
		}
	}
	Object *const o = make(context);
	if (name && *name)
		addNamed(name, o);
	waitUnlock();
	HANDLE const h = insertObject(o);
	setError(ERROR_SUCCESS);
	return h;
}

namespace
{
	struct SemaphoreInit { LONG initial; LONG maximum; };
	Object *makeSemaphore(void *c)
	{
		SemaphoreInit const *const s = static_cast<SemaphoreInit *>(c);
		Object *const o = newObject(OK_semaphore);
		o->count = s->initial;
		o->maximum = s->maximum;
		return o;
	}
	struct EventInit { bool manual; bool initial; };
	Object *makeEvent(void *c)
	{
		EventInit const *const e = static_cast<EventInit *>(c);
		Object *const o = newObject(OK_event);
		o->manualReset = e->manual;
		o->signaled = e->initial;
		return o;
	}
	Object *makeMutex(void *c)
	{
		Object *const o = newObject(OK_mutex);
		if (*static_cast<bool *>(c))
		{
			o->ownerThread = GetCurrentThreadId();
			o->recursion = 1;
		}
		return o;
	}
}

extern "C" HANDLE CreateSemaphoreA(LPSECURITY_ATTRIBUTES, LONG initialCount, LONG maximumCount, LPCSTR name)
{
	if (maximumCount <= 0 || initialCount < 0 || initialCount > maximumCount)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	SemaphoreInit init = { initialCount, maximumCount };
	return createSync(OK_semaphore, name, makeSemaphore, &init);
}

extern "C" BOOL ReleaseSemaphore(HANDLE semaphore, LONG releaseCount, LPLONG previousCount)
{
	Held const held(semaphore, OK_semaphore);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	waitLock();
	if (releaseCount <= 0 || releaseCount > o->maximum - o->count)   // no signed overflow: 0 <= count <= maximum
	{
		waitUnlock();
		setError(releaseCount <= 0 ? ERROR_INVALID_PARAMETER : ERROR_TOO_MANY_POSTS);
		return FALSE;
	}
	if (previousCount)
		*previousCount = o->count;
	o->count += releaseCount;
	wakeWaitersOf(o);
	waitUnlock();
	return TRUE;
}

extern "C" HANDLE CreateEventA(LPSECURITY_ATTRIBUTES, BOOL manualReset, BOOL initialState, LPCSTR name)
{
	EventInit init = { manualReset != FALSE, initialState != FALSE };
	return createSync(OK_event, name, makeEvent, &init);
}

extern "C" BOOL SetEvent(HANDLE event)
{
	Held const held(event, OK_event);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	waitLock();
	o->signaled = true;
	wakeWaitersOf(o);
	waitUnlock();
	return TRUE;
}

extern "C" BOOL ResetEvent(HANDLE event)
{
	Held const held(event, OK_event);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	waitLock();
	o->signaled = false;
	waitUnlock();
	return TRUE;
}

extern "C" BOOL PulseEvent(HANDLE event)
{
	// Approximation documented by Microsoft as unreliable even on Windows:
	// release current waiters by signalling, then reset.
	Held const held(event, OK_event);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	waitLock();
	o->signaled = true;
	wakeWaitersOf(o);
	waitUnlock();
	sched_yield();
	waitLock();
	o->signaled = false;
	waitUnlock();
	return TRUE;
}

extern "C" HANDLE CreateMutexA(LPSECURITY_ATTRIBUTES, BOOL initialOwner, LPCSTR name)
{
	bool owner = initialOwner != FALSE;
	return createSync(OK_mutex, name, makeMutex, &owner);
}

extern "C" BOOL ReleaseMutex(HANDLE mutex)
{
	Held const held(mutex, OK_mutex);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	waitLock();
	if (o->ownerThread != GetCurrentThreadId())
	{
		waitUnlock();
		setError(ERROR_NOT_OWNER);
		return FALSE;
	}
	if (--o->recursion == 0)
	{
		o->ownerThread = 0;
		wakeWaitersOf(o);
	}
	waitUnlock();
	return TRUE;
}

// ----------------------------------------------------------------------
// Waits (caller holds waitLock())

static bool isSignaled(Object const *o, DWORD thread)
{
	switch (o->kind)
	{
		case OK_semaphore: return o->count > 0;
		case OK_event:     return o->signaled;
		case OK_mutex:     return o->ownerThread == 0 || o->ownerThread == thread;
		case OK_thread:    return o->thread->finished;
		case OK_process:   return false;
		default:           return false;
	}
}

static void acquire(Object *o, DWORD thread)
{
	switch (o->kind)
	{
		case OK_semaphore: --o->count; break;
		case OK_event:     if (!o->manualReset) o->signaled = false; break;
		case OK_mutex:     o->ownerThread = thread; ++o->recursion; break;
		default: break;
	}
}

static DWORD waitObjects(DWORD count, Object *const *objects, bool waitAll, DWORD milliseconds)
{
	DWORD const thread = GetCurrentThreadId();
	struct timespec deadline;
	if (milliseconds != INFINITE && milliseconds != 0)
	{
		// W32-05: a timed wait ends at the first clock interrupt at or after its due time, as Sleep does
		// (the kernel checks wait timeouts on the interrupt): the due time is rounded up to the current
		// timer period (timeBeginPeriod) on the same since-boot clock, then expressed on CLOCK_MONOTONIC,
		// which the waiter's condition variable times out on.
		unsigned long long const period = currentTimerPeriodMicroseconds();
		unsigned long long const now = monotonicMicroseconds();
		unsigned long long const due = now + static_cast<unsigned long long>(milliseconds) * 1000ULL;
		unsigned long long const wake = (due + period - 1) / period * period;
		unsigned long long const delta = wake - now;
		clock_gettime(CLOCK_MONOTONIC, &deadline);   // s_waitCondition times out on CLOCK_MONOTONIC
		deadline.tv_sec += static_cast<time_t>(delta / 1000000ULL);
		deadline.tv_nsec += static_cast<long>(delta % 1000000ULL) * 1000L;
		if (deadline.tv_nsec >= 1000000000L)
		{
			deadline.tv_nsec -= 1000000000L;
			++deadline.tv_sec;
		}
	}
	waitLock();
	Waiter *const self = threadWaiter();
	self->objects = objects;
	self->count = count;
	self->next = s_waiters;
	s_waiters = self;
	struct Unlist
	{
		Waiter *w;
		~Unlist()
		{
			for (Waiter **p = &s_waiters; *p; p = &(*p)->next)
				if (*p == w)
				{
					*p = w->next;
					break;
				}
		}
	};
	for (;;)
	{
		if (waitAll)
		{
			bool all = true;
			for (DWORD i = 0; i < count; ++i)
				all = all && isSignaled(objects[i], thread);
			if (all)
			{
				for (DWORD i = 0; i < count; ++i)
					acquire(objects[i], thread);
				{ Unlist u = { self }; }
				waitUnlock();
				return WAIT_OBJECT_0;
			}
		}
		else
		{
			for (DWORD i = 0; i < count; ++i)
				if (isSignaled(objects[i], thread))
				{
					acquire(objects[i], thread);
					{ Unlist u = { self }; }
					waitUnlock();
					return WAIT_OBJECT_0 + i;
				}
		}
		if (milliseconds == 0)
			break;
		int const r = (milliseconds == INFINITE)
			? pthread_cond_wait(&self->cond, &s_waitMutex)
			: pthread_cond_timedwait(&self->cond, &s_waitMutex, &deadline);
		if (r == ETIMEDOUT)
			break;
		__atomic_fetch_add(&s_waitWakeups, 1u, __ATOMIC_RELAXED);
	}
	{ Unlist u = { self }; }
	waitUnlock();
	return WAIT_TIMEOUT;
}

extern "C" DWORD WaitForMultipleObjects(DWORD count, const HANDLE *handles, BOOL waitAll, DWORD milliseconds)
{
	if (count == 0 || count > 64 || !handles)
	{
		setError(ERROR_INVALID_PARAMETER);
		return WAIT_FAILED;
	}
	// RT-05-01: the wait holds a reference to each object (looked up under waitLock, which CloseHandle releases
	// under), as the native kernel does: a CloseHandle during the wait closes the handle, not the object.
	Object *objects[64];
	struct Release
	{
		Object **objects;
		DWORD    count;
		~Release()
		{
			if (!count)
				return;
			waitLock();
			for (DWORD i = 0; i < count; ++i)
				if (objects[i] != &s_pseudoObject)
					releaseObject(objects[i]);
			waitUnlock();
		}
	} release = { objects, 0 };
	waitLock();
	for (DWORD i = 0; i < count; ++i)
	{
		if (handles[i] == cs_currentThread || handles[i] == cs_currentProcess)
		{
			objects[i] = &s_pseudoObject;   // W32-06: never signalled (was a dead store, then WAIT_FAILED)
			release.count = i + 1;
			continue;
		}
		objects[i] = lookupAny(handles[i]);
		bool ok = objects[i] != 0;
		if (ok)
			switch (objects[i]->kind)
			{
				case OK_semaphore: case OK_event: case OK_mutex: case OK_thread: case OK_process: break;
				default: setError(ERROR_INVALID_HANDLE); ok = false; break;
			}
		if (!ok)
		{
			waitUnlock();
			return WAIT_FAILED;   // release drops the references taken so far
		}
		++objects[i]->references;
		release.count = i + 1;
	}
	waitUnlock();
	return waitObjects(count, objects, waitAll != FALSE, milliseconds);
}

extern "C" DWORD WaitForSingleObject(HANDLE handle, DWORD milliseconds)
{
	return WaitForMultipleObjects(1, &handle, FALSE, milliseconds);
}

// ======================================================================
// Paths. The game directory is mounted in the Emscripten FS (default
// /swg) and is the current directory at startup. Win32 names map the way
// Wine maps them: Z:\ is the FS root, C: is Wine's drive_c at /drive_c, and
// any other letter X: is the drive the page mounted at /drive_x (W32-10, as
// Wine's dosdevices map every configured drive); a letter with no such
// directory is not a drive (ERROR_PATH_NOT_FOUND / ERROR_INVALID_NAME, as for
// an unmapped drive on Windows). '\' and '/' are separators, and a component
// that does not exist with the given case is looked up case-insensitively
// (Wine's behaviour on case-sensitive Unix FSs).

static bool componentLookup(char *path, size_t prefixLength)
{
	// path[0..prefixLength) is an existing directory (or empty for cwd);
	// path + prefixLength.. is one component; fix its case if a
	// case-insensitive match exists.
	char const *const component = path + prefixLength;
	struct stat st;
	if (lstat(path, &st) == 0)
		return true;
	char directory[1024];
	if (prefixLength == 0)
		strcpy(directory, ".");
	else
	{
		size_t n = prefixLength;
		if (n > 1 && path[n - 1] == '/')
			--n;
		if (n >= sizeof(directory))
			return false;
		memcpy(directory, path, n);
		directory[n] = '\0';
	}
	DIR *const d = opendir(directory);
	if (!d)
		return false;
	bool found = false;
	while (struct dirent *e = readdir(d))
		if (strcasecmp(e->d_name, component) == 0 && strlen(e->d_name) == strlen(component))
		{
			memcpy(path + prefixLength, e->d_name, strlen(e->d_name));
			found = true;
			break;
		}
	closedir(d);
	return found;
}

bool WasmWin32::toUnixPath(const char *win32Path, char *out, size_t outSize)
{
	if (!win32Path || !out || outSize < 2)
		return false;
	char const *p = win32Path;
	size_t o = 0;
	if (isalpha(static_cast<unsigned char>(p[0])) && p[1] == ':')
	{
		char const drive = static_cast<char>(toupper(static_cast<unsigned char>(p[0])));
		p += 2;
		if (drive != 'Z')
		{
			if (outSize < sizeof("/drive_c/"))   // E5-587: room for the prefix, a separator and the terminator
				return false;
			strcpy(out, "/drive_c");
			out[7] = static_cast<char>(tolower(static_cast<unsigned char>(drive)));
			o = strlen(out);
			struct stat st;
			if (drive != 'C' && (stat(out, &st) != 0 || !S_ISDIR(st.st_mode)))
				return false;   // W32-10: no drive mounted at that letter
		}
		if (*p != '\\' && *p != '/')
			out[o++] = '/';   // "Z:foo" (drive-relative) treated as Z:\foo (o + 1 < outSize: checked above / outSize >= 2)
	}
	for (; *p && o + 1 < outSize; ++p)
	{
		char const c = (*p == '\\') ? '/' : *p;
		if (c == '/' && o > 0 && out[o - 1] == '/')
			continue;
		out[o++] = c;
	}
	if (*p)
		return false;
	out[o] = '\0';
	if (o == 0)
		return true;

	// W32-11: a path that exists exactly as given needs no case resolution: one lstat instead of one per component
	// (each a filesystem call proxied to the browser main thread). Only a miss walks the components.
	{
		struct stat st;
		if (lstat(out, &st) == 0)
			return true;
	}
	// case-insensitive resolution, component by component
	size_t start = (out[0] == '/') ? 1 : 0;
	while (start < o)
	{
		size_t end = start;
		while (end < o && out[end] != '/')
			++end;
		char const saved = out[end];
		out[end] = '\0';
		bool const ok = componentLookup(out, start);
		out[end] = saved;
		if (!ok)
			break;   // the rest does not exist; leave as given (creation, or a miss reported by the caller)
		start = end + 1;
	}
	return true;
}

void WasmWin32::toWin32Path(const char *unixPath, char *out, size_t outSize)
{
	size_t o = 0;
	if (unixPath[0] == '/')
	{
		if (strncmp(unixPath, "/drive_", 7) == 0 && unixPath[7] >= 'a' && unixPath[7] <= 'y' && (unixPath[8] == '/' || unixPath[8] == '\0'))
		{
			out[o++] = static_cast<char>(unixPath[7] - 'a' + 'A');   // W32-10: /drive_x is X:
			unixPath += 8;
		}
		else
			out[o++] = 'Z';
		out[o++] = ':';
		if (!*unixPath)
			out[o++] = '\\';
	}
	for (; *unixPath && o + 1 < outSize; ++unixPath)
		out[o++] = (*unixPath == '/') ? '\\' : *unixPath;
	out[o] = '\0';
}

extern "C" int swg_win32_path_to_unix(const char *win32Path, char *unixPath, int unixPathSize)
{
	return (unixPathSize > 0 && toUnixPath(win32Path, unixPath, static_cast<size_t>(unixPathSize))) ? 1 : 0;
}

#define WASM_PATH(var, name, failValue) \
	char var[1024]; \
	if (!(name) || !toUnixPath((name), var, sizeof(var))) { setError((name) ? ERROR_INVALID_NAME : ERROR_INVALID_PARAMETER); return failValue; }

// ======================================================================
// Files

namespace
{
	DWORD missingPathError(char const *unixPath)
	{
		// ENOENT: file missing (2) or a parent directory missing (3)
		char parent[1024];
		strncpy(parent, unixPath, sizeof(parent) - 1);
		parent[sizeof(parent) - 1] = '\0';
		char *const slash = strrchr(parent, '/');
		if (!slash || slash == parent)
			return ERROR_FILE_NOT_FOUND;
		*slash = '\0';
		struct stat st;
		return (stat(parent, &st) == 0 && S_ISDIR(st.st_mode)) ? ERROR_FILE_NOT_FOUND : ERROR_PATH_NOT_FOUND;
	}
}

// W32-08: share modes. Every CreateFile open records its access and share mode with the file's identity; a new
// open that the existing opens do not share (or that does not share what they hold) fails ERROR_SHARING_VIOLATION
// before the file is created or truncated, as on Windows. Opens made outside CreateFile (stdio, OsFile) are not
// tracked, as they are not Win32 handles.
#ifndef ERROR_SHARING_VIOLATION
#define ERROR_SHARING_VIOLATION 32L
#endif
namespace
{
	pthread_mutex_t s_shareMutex = PTHREAD_MUTEX_INITIALIZER;   // check + insert of one CreateFile are atomic

	DWORD const cs_accessRead   = 0x0001;    // FILE_READ_DATA
	DWORD const cs_accessWrite  = 0x0002;    // FILE_WRITE_DATA
	DWORD const cs_accessDelete = 0x10000;   // DELETE

	DWORD heldAccess(DWORD desiredAccess, DWORD flagsAndAttributes)
	{
		DWORD a = 0;
		if (desiredAccess & (GENERIC_READ | GENERIC_ALL | 0x0001 /*FILE_READ_DATA*/ | 0x0020 /*FILE_EXECUTE*/))
			a |= cs_accessRead;
		if (desiredAccess & (GENERIC_WRITE | GENERIC_ALL | 0x0002 /*FILE_WRITE_DATA*/ | 0x0004 /*FILE_APPEND_DATA*/))
			a |= cs_accessWrite;
		if ((desiredAccess & (0x10000 /*DELETE*/ | GENERIC_ALL)) || (flagsAndAttributes & 0x04000000 /*FILE_FLAG_DELETE_ON_CLOSE*/))
			a |= cs_accessDelete;
		return a;
	}

	bool shareConflict(DWORD aAccess, DWORD aShare, DWORD bAccess, DWORD bShare)
	{
		return ((aAccess & cs_accessRead)   && !(bShare & FILE_SHARE_READ))
		    || ((aAccess & cs_accessWrite)  && !(bShare & FILE_SHARE_WRITE))
		    || ((aAccess & cs_accessDelete) && !(bShare & 0x00000004 /*FILE_SHARE_DELETE*/))
		    || ((bAccess & cs_accessRead)   && !(aShare & FILE_SHARE_READ))
		    || ((bAccess & cs_accessWrite)  && !(aShare & FILE_SHARE_WRITE))
		    || ((bAccess & cs_accessDelete) && !(aShare & 0x00000004 /*FILE_SHARE_DELETE*/));
	}

	// caller holds s_shareMutex
	bool sharingViolation(struct stat const &st, DWORD access, DWORD share)
	{
		bool conflict = false;
		pthread_mutex_lock(&s_tableMutex);
		for (int i = 0; i < s_tableSize && !conflict; ++i)
		{
			Object const *const o = s_table[i];
			if (o && o->kind == OK_file && o->fileDev == static_cast<unsigned long long>(st.st_dev) && o->fileIno == static_cast<unsigned long long>(st.st_ino))
				conflict = shareConflict(access, share, o->fileAccess, o->fileShare);
		}
		pthread_mutex_unlock(&s_tableMutex);
		return conflict;
	}

	struct ShareLock
	{
		ShareLock()  { pthread_mutex_lock(&s_shareMutex); }
		~ShareLock() { pthread_mutex_unlock(&s_shareMutex); }
	};
}

extern "C" HANDLE CreateFileA(LPCSTR fileName, DWORD desiredAccess, DWORD shareMode, LPSECURITY_ATTRIBUTES, DWORD creationDisposition, DWORD flagsAndAttributes, HANDLE)
{
	WASM_PATH(path, fileName, INVALID_HANDLE_VALUE);

	bool const canRead  = (desiredAccess & (GENERIC_READ | GENERIC_ALL)) != 0;
	bool const canWrite = (desiredAccess & (GENERIC_WRITE | GENERIC_ALL)) != 0;

	ShareLock const shareLock;
	DWORD const access = heldAccess(desiredAccess, flagsAndAttributes);
	struct stat st;
	bool const existed = stat(path, &st) == 0;
	if (existed && S_ISDIR(st.st_mode))
	{
		setError(ERROR_ACCESS_DENIED);   // a directory needs FILE_FLAG_BACKUP_SEMANTICS (not used by the client)
		return INVALID_HANDLE_VALUE;
	}
	if (existed && creationDisposition != CREATE_NEW && sharingViolation(st, access, shareMode))
	{
		setError(ERROR_SHARING_VIOLATION);
		return INVALID_HANDLE_VALUE;
	}

	int flags = (canRead && canWrite) ? O_RDWR : (canWrite ? O_WRONLY : O_RDONLY);
	switch (creationDisposition)
	{
		case CREATE_NEW:        flags |= O_CREAT | O_EXCL;  break;
		case CREATE_ALWAYS:     flags |= O_CREAT | O_TRUNC; break;
		case OPEN_EXISTING:                                 break;
		case OPEN_ALWAYS:       flags |= O_CREAT;           break;
		case TRUNCATE_EXISTING:
			if (!canWrite)
			{
				setError(ERROR_INVALID_PARAMETER);
				return INVALID_HANDLE_VALUE;
			}
			flags |= O_TRUNC;
			break;
		default:
			setError(ERROR_INVALID_PARAMETER);
			return INVALID_HANDLE_VALUE;
	}

	int const fd = open(path, flags, 0666);
	if (fd < 0)
	{
		setError(errno == EEXIST ? ERROR_FILE_EXISTS : (errno == ENOENT ? missingPathError(path) : errorFromErrno(errno)));
		return INVALID_HANDLE_VALUE;
	}
	FILE *const file = fdopen(fd, canWrite ? (canRead ? "r+b" : "r+b") : "rb");
	if (!file)
	{
		close(fd);
		setError(errorFromErrno(errno));
		return INVALID_HANDLE_VALUE;
	}
	Object *const o = newObject(OK_file);
	o->file = file;
	o->fileAccess = access;
	o->fileShare = shareMode;
	struct stat opened;
	if (fstat(fd, &opened) == 0)
	{
		o->fileDev = static_cast<unsigned long long>(opened.st_dev);
		o->fileIno = static_cast<unsigned long long>(opened.st_ino);
	}
	if (flagsAndAttributes & 0x04000000 /*FILE_FLAG_DELETE_ON_CLOSE*/)
		o->deleteOnClose = strdup(path);
	HANDLE const h = insertObject(o);
	// CREATE_ALWAYS / OPEN_ALWAYS on an existing file succeed with ERROR_ALREADY_EXISTS
	setError((existed && (creationDisposition == CREATE_ALWAYS || creationDisposition == OPEN_ALWAYS)) ? ERROR_ALREADY_EXISTS : ERROR_SUCCESS);
	return h;
}

struct WasmWin32::Pipe
{
	unsigned char *data;
	DWORD          size;
	DWORD          capacity;
	bool           readerOpen;
	bool           writerOpen;
};

static void destroyPipeEnd(Object *o)
{
	Pipe *const p = o->pipe;
	if (o->kind == OK_pipeRead)
		p->readerOpen = false;
	else
		p->writerOpen = false;
	if (!p->readerOpen && !p->writerOpen)
	{
		free(p->data);
		free(p);
	}
}

extern "C" BOOL WriteFile(HANDLE file, LPCVOID buffer, DWORD numberOfBytesToWrite, LPDWORD numberOfBytesWritten, LPVOID)
{
	if (numberOfBytesWritten)
		*numberOfBytesWritten = 0;
	// Pipe ends are looked up under waitLock: CloseHandle releases under it, so the object cannot be freed between
	// the lookup and its use (natively the kernel holds a reference for the duration of the call).
	waitLock();
	Object *const o = lookupAny(file);
	if (!o)
	{
		waitUnlock();
		return FALSE;
	}
	Held held(0);
	if (o->kind != OK_pipeWrite)
	{
		++o->references;   // a file handle: referenced for the fwrite below
		held.o = o;
		waitUnlock();
	}
	else
	{
		Pipe *const p = o->pipe;
		if (!p->readerOpen)
		{
			waitUnlock();
			setError(ERROR_BROKEN_PIPE);   // Windows: ERROR_NO_DATA (232) for a closed reader; see NOTES
			return FALSE;
		}
		if (p->size + numberOfBytesToWrite > p->capacity)
		{
			DWORD const c = (p->size + numberOfBytesToWrite) * 2 + 64;
			p->data = static_cast<unsigned char *>(realloc(p->data, c));
			p->capacity = c;
		}
		memcpy(p->data + p->size, buffer, numberOfBytesToWrite);
		p->size += numberOfBytesToWrite;
		signalChanged();
		waitUnlock();
		if (numberOfBytesWritten)
			*numberOfBytesWritten = numberOfBytesToWrite;
		return TRUE;
	}
	if (o->kind != OK_file)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	size_t const written = fwrite(buffer, 1, numberOfBytesToWrite, o->file);
	if (numberOfBytesWritten)
		*numberOfBytesWritten = static_cast<DWORD>(written);
	if (written != numberOfBytesToWrite)
	{
		setError(errorFromErrno(errno));
		return FALSE;
	}
	// W32-09: native WriteFile data is in the OS cache on return (other handles, GetFileSize and a crash before
	// CloseHandle all see it); push the stdio buffer into the file system now
	if (fflush(o->file) != 0)
	{
		setError(errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL ReadFile(HANDLE file, LPVOID buffer, DWORD numberOfBytesToRead, LPDWORD numberOfBytesRead, LPVOID)
{
	if (numberOfBytesRead)
		*numberOfBytesRead = 0;
	waitLock();   // see WriteFile
	Object *const o = lookupAny(file);
	if (!o)
	{
		waitUnlock();
		return FALSE;
	}
	Held held(0);
	if (o->kind != OK_pipeRead)
	{
		++o->references;   // a file handle: referenced for the fread below
		held.o = o;
		waitUnlock();
	}
	else
	{
		// The read end stays alive while this call waits, as a pending ReadFile keeps the kernel object: a
		// CloseHandle of either end from another thread no longer frees the end or the pipe under the wait.
		++o->references;
		Pipe *const p = o->pipe;
		while (p->size == 0 && p->writerOpen)
			pthread_cond_wait(&s_waitCondition, &s_waitMutex);
		if (p->size == 0)
		{
			releaseObject(o);
			waitUnlock();
			setError(ERROR_BROKEN_PIPE);   // writer closed: ReadFile fails with ERROR_BROKEN_PIPE
			return FALSE;
		}
		DWORD const n = numberOfBytesToRead < p->size ? numberOfBytesToRead : p->size;
		memcpy(buffer, p->data, n);
		memmove(p->data, p->data + n, p->size - n);
		p->size -= n;
		releaseObject(o);
		waitUnlock();
		if (numberOfBytesRead)
			*numberOfBytesRead = n;
		return TRUE;
	}
	if (o->kind != OK_file)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	size_t const got = fread(buffer, 1, numberOfBytesToRead, o->file);
	if (numberOfBytesRead)
		*numberOfBytesRead = static_cast<DWORD>(got);
	if (ferror(o->file))
	{
		clearerr(o->file);
		setError(errorFromErrno(errno));
		return FALSE;
	}
	clearerr(o->file);   // EOF is success with 0 bytes, and must not stick
	return TRUE;
}

extern "C" DWORD SetFilePointer(HANDLE file, LONG distanceToMove, PLONG distanceToMoveHigh, DWORD moveMethod)
{
	Held const held(file, OK_file);
	FILE *const f = held.o ? held.o->file : 0;
	if (!f)
		return INVALID_SET_FILE_POINTER;
	// With a high part the two LONGs are the halves of one 64-bit distance: the low half is unsigned 32 bits. Native x64
	// (LLP64) converts it through a 32-bit unsigned long; on wasm64 (LP64) unsigned long is 64-bit and would
	// sign-extend a low half >= 2^31 over the high half (E5-587). uint32_t is the native width on both.
	long long const distance = distanceToMoveHigh
		? static_cast<long long>((static_cast<unsigned long long>(static_cast<uint32_t>(*distanceToMoveHigh)) << 32) | static_cast<uint32_t>(distanceToMove))
		: static_cast<long long>(distanceToMove);
	int const whence = (moveMethod == FILE_BEGIN) ? SEEK_SET : (moveMethod == FILE_END ? SEEK_END : SEEK_CUR);
	if (moveMethod > FILE_END)
	{
		setError(ERROR_INVALID_PARAMETER);
		return INVALID_SET_FILE_POINTER;
	}
	if (fseeko(f, static_cast<off_t>(distance), whence) != 0)
	{
		setError(ERROR_INVALID_PARAMETER);   // ERROR_NEGATIVE_SEEK (131) for negative positions; see NOTES
		return INVALID_SET_FILE_POINTER;
	}
	long long const position = static_cast<long long>(ftello(f));
	if (distanceToMoveHigh)
		*distanceToMoveHigh = static_cast<LONG>(position >> 32);
	setError(ERROR_SUCCESS);   // a valid 0xFFFFFFFF low part is distinguished by GetLastError() == NO_ERROR
	return static_cast<DWORD>(position & 0xFFFFFFFFLL);
}

extern "C" DWORD GetFileSize(HANDLE file, LPDWORD fileSizeHigh)
{
	Held const held(file, OK_file);
	FILE *const f = held.o ? held.o->file : 0;
	if (!f)
		return INVALID_FILE_SIZE;
	struct stat info;
	if (fflush(f) != 0 || fstat(fileno(f), &info) != 0)
	{
		setError(errorFromErrno(errno));
		return INVALID_FILE_SIZE;
	}
	long long const size = static_cast<long long>(info.st_size);
	if (fileSizeHigh)
		*fileSizeHigh = static_cast<DWORD>(size >> 32);
	setError(ERROR_SUCCESS);
	return static_cast<DWORD>(size & 0xFFFFFFFFLL);
}

extern "C" BOOL FlushFileBuffers(HANDLE file)
{
	Held const held(file, OK_file);
	FILE *const f = held.o ? held.o->file : 0;
	if (!f)
		return FALSE;
	return fflush(f) == 0 ? TRUE : FALSE;
}

extern "C" BOOL SetEndOfFile(HANDLE file)
{
	Held const held(file, OK_file);
	FILE *const f = held.o ? held.o->file : 0;
	if (!f)
		return FALSE;
	fflush(f);
	if (ftruncate(fileno(f), ftello(f)) != 0)
	{
		setError(errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

// ----------------------------------------------------------------------
// Directories and attributes

extern "C" DWORD GetCurrentDirectoryA(DWORD size, LPSTR buffer)
{
	char cwd[1024];
	if (!getcwd(cwd, sizeof(cwd)))
	{
		setError(errorFromErrno(errno));
		return 0;
	}
	char win[1100];
	toWin32Path(cwd, win, sizeof(win));
	DWORD const length = static_cast<DWORD>(strlen(win));
	if (!buffer || size <= length)
		return length + 1;   // required size including the terminator
	memcpy(buffer, win, length + 1);
	return length;
}

extern "C" BOOL SetCurrentDirectoryA(LPCSTR path)
{
	WASM_PATH(p, path, FALSE);
	if (chdir(p) != 0)
	{
		setError(errno == ENOENT ? ERROR_FILE_NOT_FOUND : errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL CreateDirectoryA(LPCSTR path, LPSECURITY_ATTRIBUTES)
{
	WASM_PATH(p, path, FALSE);
	if (mkdir(p, 0777) != 0)
	{
		setError(errno == ENOENT ? ERROR_PATH_NOT_FOUND : errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL RemoveDirectoryA(LPCSTR path)
{
	WASM_PATH(p, path, FALSE);
	if (rmdir(p) != 0)
	{
		setError(errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL DeleteFileA(LPCSTR path)
{
	WASM_PATH(p, path, FALSE);
	struct stat st;
	if (stat(p, &st) == 0 && S_ISDIR(st.st_mode))
	{
		setError(ERROR_ACCESS_DENIED);
		return FALSE;
	}
	if (unlink(p) != 0)
	{
		setError(errno == ENOENT ? missingPathError(p) : errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL CopyFileA(LPCSTR existing, LPCSTR newName, BOOL failIfExists)
{
	WASM_PATH(from, existing, FALSE);
	WASM_PATH(to, newName, FALSE);
	FILE *const in = fopen(from, "rb");
	if (!in)
	{
		setError(errno == ENOENT ? missingPathError(from) : errorFromErrno(errno));
		return FALSE;
	}
	struct stat st;
	if (failIfExists && stat(to, &st) == 0)
	{
		fclose(in);
		setError(ERROR_FILE_EXISTS);
		return FALSE;
	}
	FILE *const out = fopen(to, "wb");
	if (!out)
	{
		fclose(in);
		setError(errorFromErrno(errno));
		return FALSE;
	}
	char buffer[65536];
	size_t n;
	bool ok = true;
	while ((n = fread(buffer, 1, sizeof(buffer), in)) > 0)
		if (fwrite(buffer, 1, n, out) != n)
		{
			ok = false;
			break;
		}
	fclose(in);
	if (fclose(out) != 0)
		ok = false;
	if (!ok)
		setError(errorFromErrno(errno));
	return ok ? TRUE : FALSE;
}

extern "C" BOOL MoveFileExA(LPCSTR existing, LPCSTR newName, DWORD flags)
{
	WASM_PATH(from, existing, FALSE);
	WASM_PATH(to, newName, FALSE);
	struct stat st;
	if (!(flags & MOVEFILE_REPLACE_EXISTING) && stat(to, &st) == 0)
	{
		setError(ERROR_ALREADY_EXISTS);
		return FALSE;
	}
	if (rename(from, to) != 0)
	{
		setError(errno == ENOENT ? missingPathError(from) : errorFromErrno(errno));
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL MoveFileA(LPCSTR existing, LPCSTR newName)
{
	return MoveFileExA(existing, newName, 0);
}

extern "C" DWORD GetFileAttributesA(LPCSTR path)
{
	WASM_PATH(p, path, INVALID_FILE_ATTRIBUTES);
	struct stat st;
	if (stat(p, &st) != 0)
	{
		setError(errno == ENOENT ? missingPathError(p) : errorFromErrno(errno));
		return INVALID_FILE_ATTRIBUTES;
	}
	if (S_ISDIR(st.st_mode))
		return FILE_ATTRIBUTE_DIRECTORY;
	DWORD a = FILE_ATTRIBUTE_ARCHIVE;   // Wine reports ordinary files as ARCHIVE
	if (!(st.st_mode & S_IWUSR))
		a |= FILE_ATTRIBUTE_READONLY;
	return a;
}

extern "C" BOOL SetFileAttributesA(LPCSTR path, DWORD attributes)
{
	WASM_PATH(p, path, FALSE);
	struct stat st;
	if (stat(p, &st) != 0)
	{
		setError(errno == ENOENT ? missingPathError(p) : errorFromErrno(errno));
		return FALSE;
	}
	if (!S_ISDIR(st.st_mode))
		chmod(p, (attributes & FILE_ATTRIBUTE_READONLY) ? (st.st_mode & ~0222) : (st.st_mode | 0200));
	return TRUE;   // HIDDEN/SYSTEM/ARCHIVE have no Unix bits (Wine stores them only on request)
}

extern "C" DWORD GetFullPathNameA(LPCSTR path, DWORD size, LPSTR buffer, LPSTR *filePart)
{
	if (!path || !*path)
	{
		setError(ERROR_INVALID_NAME);
		return 0;
	}
	// Lexical, like Windows: no file system access, '.' and '..' resolved.
	char full[2048];
	if (isalpha(static_cast<unsigned char>(path[0])) && path[1] == ':' && (path[2] == '\\' || path[2] == '/'))
		strncpy(full, path, sizeof(full) - 1);
	else
	{
		char cwd[1100];
		GetCurrentDirectoryA(sizeof(cwd), cwd);
		if (path[0] == '\\' || path[0] == '/')
			snprintf(full, sizeof(full), "%c:%s", cwd[0], path);
		else
			snprintf(full, sizeof(full), "%s\\%s", cwd, path);
	}
	full[sizeof(full) - 1] = '\0';
	for (char *c = full; *c; ++c)
		if (*c == '/')
			*c = '\\';
	// normalise components after "X:"
	char result[2048];
	size_t r = 0;
	result[r++] = static_cast<char>(toupper(static_cast<unsigned char>(full[0])));
	result[r++] = ':';
	char const *p = full + 2;
	while (*p)
	{
		while (*p == '\\')
			++p;
		if (!*p)
			break;
		char const *end = strchr(p, '\\');
		size_t const n = end ? static_cast<size_t>(end - p) : strlen(p);
		if (n == 1 && p[0] == '.')
		{
		}
		else if (n == 2 && p[0] == '.' && p[1] == '.')
		{
			while (r > 2 && result[r - 1] != '\\')
				--r;
			if (r > 2)
				--r;
		}
		else
		{
			result[r++] = '\\';
			memcpy(result + r, p, n);
			r += n;
		}
		p += n;
	}
	if (r == 2 || (full[strlen(full) - 1] == '\\' && result[r - 1] != '\\'))
		result[r++] = '\\';
	result[r] = '\0';
	DWORD const length = static_cast<DWORD>(r);
	if (!buffer || size <= length)
		return length + 1;
	memcpy(buffer, result, length + 1);
	if (filePart)
	{
		char *const last = strrchr(buffer, '\\');
		*filePart = (last && last[1]) ? last + 1 : 0;
	}
	return length;
}

extern "C" char *_fullpath(char *absPath, const char *relPath, size_t maxLength)
{
	if (!relPath || !*relPath)
	{
		char cwd[1100];
		GetCurrentDirectoryA(sizeof(cwd), cwd);
		relPath = cwd;
		static __thread char s_cwd[1100];
		strcpy(s_cwd, cwd);
		relPath = s_cwd;
	}
	char buffer[2048];
	DWORD const n = GetFullPathNameA(relPath, sizeof(buffer), buffer, 0);
	if (n == 0 || n >= sizeof(buffer))
		return 0;
	if (!absPath)
		return strdup(buffer);   // CRT: allocates when the buffer is NULL
	if (n + 1 > maxLength)
	{
		errno = ERANGE;
		return 0;
	}
	memcpy(absPath, buffer, n + 1);
	return absPath;
}

extern "C" DWORD GetTempPathA(DWORD size, LPSTR buffer)
{
	mkdir("/tmp", 0777);
	char const *const t = "Z:\\tmp\\";
	DWORD const length = static_cast<DWORD>(strlen(t));
	if (!buffer || size <= length)
		return length + 1;
	memcpy(buffer, t, length + 1);
	return length;
}

// ----------------------------------------------------------------------
// FindFirstFile / FindNextFile: '*' and '?' wildcards, case-insensitive,
// "." and ".." reported for directories as Windows does.

// FILES-26 (Claude FILES lane proposal, 2026-12-21): NTFS returns a directory's names in its B-tree order (names
// compared after upcasing, ordinal), not insertion order; MEMFS readdir returns insertion order, so lists built from
// FindFirstFile (LFG saved files, macro/keymap pickers) came out in a different order. The directory is read once at
// FindFirstFile and sorted that way. Attributes: READONLY when the owner write bit is clear (as _unlink/_chmod model
// it), lastAccess from st_atime.
struct WasmWin32::FindState
{
	char   directory[1024];
	char   pattern[MAX_PATH];
	DIR   *dir;
	int    dots;   // 0: report ".", 1: report "..", 2: entries
	char **names;  // sorted entries (excluding "." and ".."), read at FindFirstFile
	int    count, next;
};

static void destroyFind(Object *o)
{
	if (o->find)
	{
		if (o->find->dir)
			closedir(o->find->dir);
		for (int i = 0; i < o->find->count; ++i)
			free(o->find->names[i]);
		free(o->find->names);
		free(o->find);
	}
}

// NTFS collation: ordinal comparison of the upcased names (ASCII upcase here; names are UTF-8/ANSI bytes).
static int ntfsCompare(void const *a, void const *b)
{
	unsigned char const *x = *static_cast<unsigned char const *const *>(a), *y = *static_cast<unsigned char const *const *>(b);
	for (;; ++x, ++y)
	{
		int const cx = toupper(*x), cy = toupper(*y);
		if (cx != cy || !cx)
			return cx - cy;
	}
}

static void readSorted(FindState *s)
{
	int capacity = 0;
	while (struct dirent *e = readdir(s->dir))
	{
		if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0)
			continue;
		if (s->count == capacity)
		{
			capacity = capacity ? capacity * 2 : 32;
			char **const grown = static_cast<char **>(realloc(s->names, sizeof(char *) * capacity));
			if (!grown)
				break;
			s->names = grown;
		}
		if (!(s->names[s->count] = strdup(e->d_name)))
			break;
		++s->count;
	}
	if (s->count > 1)
		qsort(s->names, s->count, sizeof(char *), ntfsCompare);
	closedir(s->dir);
	s->dir = 0;
}

static bool wildcardMatch(char const *pattern, char const *name)
{
	// Windows semantics for the common cases: '*' any run, '?' one char, case-insensitive.
	if (strcmp(pattern, "*.*") == 0 || strcmp(pattern, "*") == 0)
		return true;
	if (!*pattern)
		return !*name;
	if (*pattern == '*')
	{
		for (char const *n = name;; ++n)
		{
			if (wildcardMatch(pattern + 1, n))
				return true;
			if (!*n)
				return false;
		}
	}
	if (!*name)
		return *pattern == '.' && wildcardMatch(pattern + 1, name);   // "name." matches "name"
	if (*pattern == '?' || tolower(static_cast<unsigned char>(*pattern)) == tolower(static_cast<unsigned char>(*name)))
		return wildcardMatch(pattern + 1, name + 1);
	return false;
}

static bool fillFindData(FindState *s, char const *name, LPWIN32_FIND_DATA data)
{
	char full[2048];
	snprintf(full, sizeof(full), "%s/%s", s->directory, name);
	struct stat st;
	if (stat(full, &st) != 0)
		return false;
	memset(data, 0, sizeof(*data));
	data->dwFileAttributes = S_ISDIR(st.st_mode) ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_ARCHIVE;
	if (!(st.st_mode & 0200))
		data->dwFileAttributes |= FILE_ATTRIBUTE_READONLY;
	struct timeval tv;
	tv.tv_sec = st.st_mtime;
	tv.tv_usec = 0;
	unixToFileTime(tv, &data->ftLastWriteTime);
	data->ftCreationTime = data->ftLastWriteTime;   // MEMFS keeps no creation time
	tv.tv_sec = st.st_atime;
	unixToFileTime(tv, &data->ftLastAccessTime);
	unsigned long long const size = S_ISDIR(st.st_mode) ? 0 : static_cast<unsigned long long>(st.st_size);
	data->nFileSizeHigh = static_cast<DWORD>(size >> 32);
	data->nFileSizeLow = static_cast<DWORD>(size & 0xffffffffULL);
	strncpy(data->cFileName, name, MAX_PATH - 1);
	return true;
}

static bool findNext(FindState *s, LPWIN32_FIND_DATA data)
{
	while (s->dots < 2)
	{
		char const *const name = s->dots == 0 ? "." : "..";
		++s->dots;
		if (wildcardMatch(s->pattern, name) && fillFindData(s, name, data))
			return true;
	}
	while (s->next < s->count)
	{
		char const *const name = s->names[s->next++];
		if (wildcardMatch(s->pattern, name) && fillFindData(s, name, data))
			return true;
	}
	return false;
}

extern "C" HANDLE FindFirstFileA(LPCSTR pattern, LPWIN32_FIND_DATA data)
{
	if (!pattern || !data)
	{
		setError(ERROR_INVALID_PARAMETER);
		return INVALID_HANDLE_VALUE;
	}
	char win[1024];
	strncpy(win, pattern, sizeof(win) - 1);
	win[sizeof(win) - 1] = '\0';
	char *sep = 0;
	for (char *c = win; *c; ++c)
		if (*c == '\\' || *c == '/')
			sep = c;
	FindState *const s = static_cast<FindState *>(calloc(1, sizeof(FindState)));
	if (sep)
	{
		strncpy(s->pattern, sep + 1, MAX_PATH - 1);
		*sep = '\0';
		if (!toUnixPath(*win ? win : "\\", s->directory, sizeof(s->directory)))
		{
			free(s);
			setError(ERROR_INVALID_NAME);
			return INVALID_HANDLE_VALUE;
		}
		if (!*s->directory)
			strcpy(s->directory, "/");
	}
	else
	{
		strncpy(s->pattern, win, MAX_PATH - 1);
		strcpy(s->directory, ".");
	}
	s->dir = opendir(s->directory);
	if (!s->dir)
	{
		free(s);
		setError(ERROR_PATH_NOT_FOUND);
		return INVALID_HANDLE_VALUE;
	}
	struct stat st;
	bool const isRoot = strcmp(s->directory, "/") == 0;
	s->dots = (isRoot || (stat(s->directory, &st) != 0)) ? 2 : 0;   // drive roots have no "." / ".."
	readSorted(s);
	if (!findNext(s, data))
	{
		for (int i = 0; i < s->count; ++i)
			free(s->names[i]);
		free(s->names);
		free(s);
		setError(ERROR_FILE_NOT_FOUND);
		return INVALID_HANDLE_VALUE;
	}
	Object *const o = newObject(OK_find);
	o->find = s;
	return insertObject(o);
}

extern "C" BOOL FindNextFileA(HANDLE find, LPWIN32_FIND_DATA data)
{
	Held const held(find, OK_find);
	Object *const o = held.o;
	if (!o)
		return FALSE;
	if (!findNext(o->find, data))
	{
		setError(ERROR_NO_MORE_FILES);
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL FindClose(HANDLE find)
{
	if (!lookup(find, OK_find))
		return FALSE;
	return CloseHandle(find);
}

// ======================================================================
// Pipes and processes. There are no executables in the browser: process
// creation fails exactly as Windows does for a missing image.

extern "C" BOOL CreatePipe(PHANDLE readPipe, PHANDLE writePipe, LPSECURITY_ATTRIBUTES, DWORD)
{
	Pipe *const p = static_cast<Pipe *>(calloc(1, sizeof(Pipe)));
	p->readerOpen = true;
	p->writerOpen = true;
	Object *const r = newObject(OK_pipeRead);
	r->pipe = p;
	Object *const w = newObject(OK_pipeWrite);
	w->pipe = p;
	*readPipe = insertObject(r);
	*writePipe = insertObject(w);
	return TRUE;
}

extern "C" BOOL PeekNamedPipe(HANDLE pipe, LPVOID buffer, DWORD bufferSize, LPDWORD bytesRead, LPDWORD totalBytesAvail, LPDWORD bytesLeftThisMessage)
{
	waitLock();   // see WriteFile
	Object *const o = lookupAny(pipe);
	if (!o)
	{
		waitUnlock();
		return FALSE;
	}
	if (o->kind != OK_pipeRead && o->kind != OK_pipeWrite)
	{
		waitUnlock();
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	Pipe *const p = o->pipe;
	if (o->kind == OK_pipeRead && !p->writerOpen && p->size == 0)
	{
		waitUnlock();
		setError(ERROR_BROKEN_PIPE);
		return FALSE;
	}
	DWORD const n = (buffer && bufferSize) ? (bufferSize < p->size ? bufferSize : p->size) : 0;
	if (n)
		memcpy(buffer, p->data, n);
	if (bytesRead)
		*bytesRead = n;
	if (totalBytesAvail)
		*totalBytesAvail = p->size;
	if (bytesLeftThisMessage)
		*bytesLeftThisMessage = 0;
	waitUnlock();
	return TRUE;
}

extern "C" BOOL CreateProcessA(LPCSTR applicationName, LPSTR commandLine, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCSTR, LPSTARTUPINFO, LPPROCESS_INFORMATION processInformation)
{
	if (processInformation)
		memset(processInformation, 0, sizeof(*processInformation));
	fprintf(stderr, "[win32] CreateProcess(\"%s\", \"%s\") -> ERROR_FILE_NOT_FOUND (no executables in the browser)\n", applicationName ? applicationName : "", commandLine ? commandLine : "");
	setError(ERROR_FILE_NOT_FOUND);
	return FALSE;
}

extern "C" HANDLE OpenProcess(DWORD, BOOL, DWORD processId)
{
	if (processId == GetCurrentProcessId())
		return insertObject(newObject(OK_process));
	setError(ERROR_INVALID_PARAMETER);   // Windows: no such process
	return 0;
}

extern "C" BOOL TerminateProcess(HANDLE process, UINT exitCode)
{
	if (process == cs_currentProcess || lookup(process, OK_process))
		ExitProcess(exitCode);
	return FALSE;
}

extern "C" BOOL GetExitCodeProcess(HANDLE process, LPDWORD exitCode)
{
	if (process == cs_currentProcess || lookup(process, OK_process))
	{
		if (exitCode)
			*exitCode = STILL_ACTIVE;
		return TRUE;
	}
	return FALSE;
}

extern "C" void ExitProcess(UINT exitCode)
{
	fprintf(stderr, "[win32] ExitProcess(%u)\n", exitCode);
	exit(static_cast<int>(exitCode));
}

extern "C" UINT SetErrorMode(UINT mode)
{
	static UINT s_mode;
	UINT const previous = s_mode;
	s_mode = mode;
	return previous;
}

// ======================================================================
// Modules, command line, environment, identity. The page supplies the
// install identity before main() (Module.swgWin32: exePath, userName,
// computerName); see library_swg_win32.js. Defaults follow the native
// reference (SwgClient_r.exe in the game directory, Proton's user
// "steamuser").

namespace
{
	char s_commandLine[4096];
	char s_exePath[1024];
	char s_userName[UNLEN + 1] = "steamuser";
	char s_computerName[MAX_COMPUTERNAME_LENGTH + 1] = "SWGCLIENT";
}

extern "C" void swg_win32_set_identity(const char *exeUnixPath, const char *userName, const char *computerName)
{
	if (exeUnixPath && *exeUnixPath)
		toWin32Path(exeUnixPath, s_exePath, sizeof(s_exePath));
	if (userName && *userName)
	{
		strncpy(s_userName, userName, UNLEN);
		s_userName[UNLEN] = '\0';
	}
	if (computerName && *computerName)
	{
		strncpy(s_computerName, computerName, MAX_COMPUTERNAME_LENGTH);
		s_computerName[MAX_COMPUTERNAME_LENGTH] = '\0';
	}
}

extern "C" void swg_win32_set_command_line(const char *commandLine)
{
	strncpy(s_commandLine, commandLine ? commandLine : "", sizeof(s_commandLine) - 1);
}

static char const *exePath()
{
	if (!s_exePath[0])
	{
		char cwd[1024];
		if (!getcwd(cwd, sizeof(cwd)))
			strcpy(cwd, "/");
		char unixPath[1100];
		snprintf(unixPath, sizeof(unixPath), "%s/SwgClient_r.exe", strcmp(cwd, "/") ? cwd : "");
		toWin32Path(unixPath, s_exePath, sizeof(s_exePath));
	}
	return s_exePath;
}

extern "C" DWORD GetModuleFileNameA(HMODULE module, LPSTR fileName, DWORD size)
{
	if (module)
	{
		setError(ERROR_MOD_NOT_FOUND);
		return 0;
	}
	char const *const p = exePath();
	DWORD const length = static_cast<DWORD>(strlen(p));
	if (size == 0)
	{
		setError(ERROR_INSUFFICIENT_BUFFER);
		return 0;
	}
	if (length >= size)
	{
		memcpy(fileName, p, size - 1);
		fileName[size - 1] = '\0';
		setError(ERROR_INSUFFICIENT_BUFFER);   // XP+ behaviour: truncated, terminated, returns size
		return size;
	}
	memcpy(fileName, p, length + 1);
	setError(ERROR_SUCCESS);
	return length;
}

// Modules. No DLL can be loaded in the browser, with one exception: imm32.dll,
// present on every Windows, which IMEManager loads from the system directory
// and calls without null checks. Its exports come from swg_imm32_get_proc
// (clientUserInterface WasmImm32.cpp, an honest no-IME implementation). The
// declaration is weak so platform tests link without it; the app link must
// pull it in (-Wl,--undefined=swg_imm32_get_proc), as nothing else refers to it.
extern "C" FARPROC swg_imm32_get_proc(const char *name) __attribute__((weak));

namespace
{
	HMODULE const cs_imm32Module = reinterpret_cast<HMODULE>(0x76D00000);
	int s_imm32References;

	// The file name part of a module path, compared without case; ".dll" is
	// implied when the name has no extension (LoadLibrary rule).
	bool isModule(LPCSTR path, const char *module)
	{
		if (!path) return false;
		const char *name = path;
		for (const char *p = path; *p; ++p)
			if (*p == '\\' || *p == '/' || *p == ':') name = p + 1;
		size_t const n = strlen(module);
		if (_strnicmp(name, module, n - 4) != 0) return false;
		return name[n - 4] == '\0' || _stricmp(name + n - 4, ".dll") == 0;
	}

	// version.dll (gap audit 2026-12-21). Present on every Windows: IMEManager.cpp:465 loads
	// "<GetSystemDirectoryA>\version.dll" and resolves VerQueryValueA, GetFileVersionInfoA and
	// GetFileVersionInfoSizeA (IMEManager.cpp:467-469), which GetImeId calls without null checks
	// (IMEManager.cpp:692-700) for a Chinese IME layout. The browser holds no PE images, so no file has
	// a version resource: a missing file fails with ERROR_FILE_NOT_FOUND, an existing one with
	// ERROR_RESOURCE_TYPE_NOT_FOUND (what Windows reports for an image without a version resource;
	// a non-image file may give another code there), and VerQueryValueA finds nothing.
	HMODULE const cs_versionModule = reinterpret_cast<HMODULE>(0x73A00000);
	int s_versionReferences;

	DWORD WINAPI versionGetFileVersionInfoSizeA(LPCSTR fileName, LPDWORD handle)
	{
		if (handle) *handle = 0;
		char path[1024];
		struct stat st;
		if (!fileName || !toUnixPath(fileName, path, sizeof(path)) || stat(path, &st) != 0)
		{
			setError(ERROR_FILE_NOT_FOUND);
			return 0;
		}
		setError(1813L);   // ERROR_RESOURCE_TYPE_NOT_FOUND
		return 0;
	}

	BOOL WINAPI versionGetFileVersionInfoA(LPCSTR fileName, DWORD, DWORD, LPVOID)
	{
		DWORD h;
		versionGetFileVersionInfoSizeA(fileName, &h);   // sets the same error
		return FALSE;
	}

	BOOL WINAPI versionVerQueryValueA(const LPVOID, LPCSTR, LPVOID *buffer, PUINT length)
	{
		if (buffer) *buffer = 0;
		if (length) *length = 0;
		setError(1813L);
		return FALSE;
	}

	FARPROC versionGetProc(LPCSTR name)
	{
		if (!strcmp(name, "GetFileVersionInfoSizeA")) return reinterpret_cast<FARPROC>(versionGetFileVersionInfoSizeA);
		if (!strcmp(name, "GetFileVersionInfoA"))     return reinterpret_cast<FARPROC>(versionGetFileVersionInfoA);
		if (!strcmp(name, "VerQueryValueA"))          return reinterpret_cast<FARPROC>(versionVerQueryValueA);
		return 0;
	}
}

extern "C" HMODULE GetModuleHandleA(LPCSTR moduleName)
{
	if (!moduleName)
		return reinterpret_cast<HMODULE>(0x00400000);   // the image base of a Win32 executable
	if (isModule(moduleName, "imm32.dll") && __atomic_load_n(&s_imm32References, __ATOMIC_SEQ_CST) > 0)
		return cs_imm32Module;
	if (isModule(moduleName, "version.dll") && __atomic_load_n(&s_versionReferences, __ATOMIC_SEQ_CST) > 0)
		return cs_versionModule;
	setError(ERROR_MOD_NOT_FOUND);
	return 0;
}

extern "C" HMODULE LoadLibraryExA(LPCSTR fileName, HANDLE, DWORD)
{
	if (isModule(fileName, "imm32.dll") && swg_imm32_get_proc)
	{
		__atomic_add_fetch(&s_imm32References, 1, __ATOMIC_SEQ_CST);
		setError(ERROR_SUCCESS);
		return cs_imm32Module;
	}
	if (isModule(fileName, "version.dll"))
	{
		__atomic_add_fetch(&s_versionReferences, 1, __ATOMIC_SEQ_CST);
		setError(ERROR_SUCCESS);
		return cs_versionModule;
	}
	fprintf(stderr, "[win32] LoadLibrary(\"%s\") -> ERROR_MOD_NOT_FOUND (no DLLs in the browser)\n", fileName ? fileName : "");
	setError(ERROR_MOD_NOT_FOUND);
	return 0;
}

extern "C" HMODULE LoadLibraryA(LPCSTR fileName)
{
	return LoadLibraryExA(fileName, 0, 0);
}

extern "C" BOOL FreeLibrary(HMODULE module)
{
	if (module == cs_imm32Module && __atomic_load_n(&s_imm32References, __ATOMIC_SEQ_CST) > 0)
	{
		__atomic_sub_fetch(&s_imm32References, 1, __ATOMIC_SEQ_CST);
		return TRUE;
	}
	if (module == cs_versionModule && __atomic_load_n(&s_versionReferences, __ATOMIC_SEQ_CST) > 0)
	{
		__atomic_sub_fetch(&s_versionReferences, 1, __ATOMIC_SEQ_CST);
		return TRUE;
	}
	setError(ERROR_INVALID_HANDLE);
	return FALSE;
}

extern "C" FARPROC GetProcAddress(HMODULE module, LPCSTR procName)
{
	if (module == cs_imm32Module && __atomic_load_n(&s_imm32References, __ATOMIC_SEQ_CST) > 0 && swg_imm32_get_proc)
	{
		// By-ordinal lookups are not exported by the no-IME module. Windows tells
		// an ordinal by HIWORD 0; in wasm, static strings live from address 1024
		// (the linker's global base) up, so values below that are ordinals.
		FARPROC const p = (reinterpret_cast<uintptr_t>(procName) >= 1024) ? swg_imm32_get_proc(procName) : 0;
		if (p) { setError(ERROR_SUCCESS); return p; }
	}
	else if (module == cs_versionModule && __atomic_load_n(&s_versionReferences, __ATOMIC_SEQ_CST) > 0)
	{
		FARPROC const p = (reinterpret_cast<uintptr_t>(procName) >= 1024) ? versionGetProc(procName) : 0;
		if (p) { setError(ERROR_SUCCESS); return p; }
	}
	else if (module != cs_imm32Module && module != reinterpret_cast<HMODULE>(0x00400000))
	{
		setError(ERROR_MOD_NOT_FOUND);
		return 0;
	}
	setError(ERROR_PROC_NOT_FOUND);
	return 0;
}

extern "C" LPSTR GetCommandLineA()
{
	return s_commandLine;
}

// Windows environment names are case-insensitive ("Path" finds PATH).
static char const *findEnvironmentVariable(LPCSTR name)
{
	if (!name || !*name)
		return 0;
	size_t const n = strlen(name);
	for (char **e = environ; e && *e; ++e)
		if (strncasecmp(*e, name, n) == 0 && (*e)[n] == '=')
			return *e + n + 1;
	return 0;
}

extern "C" DWORD GetEnvironmentVariableA(LPCSTR name, LPSTR buffer, DWORD size)
{
	char const *const v = findEnvironmentVariable(name);
	if (!v)
	{
		setError(ERROR_ENVVAR_NOT_FOUND);
		return 0;
	}
	DWORD const length = static_cast<DWORD>(strlen(v));
	if (!buffer || size <= length)
		return length + 1;
	memcpy(buffer, v, length + 1);
	return length;
}

extern "C" BOOL SetEnvironmentVariableA(LPCSTR name, LPCSTR value)
{
	if (!name || !*name || strchr(name, '='))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	if (value)
		setenv(name, value, 1);
	else
		unsetenv(name);
	return TRUE;
}

extern "C" BOOL GetComputerNameA(LPSTR buffer, LPDWORD size)
{
	DWORD const length = static_cast<DWORD>(strlen(s_computerName));
	if (!size || !buffer || *size <= length)
	{
		if (size)
			*size = length + 1;
		setError(111L);   // ERROR_BUFFER_OVERFLOW, as Windows reports it here
		return FALSE;
	}
	memcpy(buffer, s_computerName, length + 1);
	*size = length;
	return TRUE;
}

extern "C" BOOL GetUserNameA(LPSTR buffer, LPDWORD size)
{
	DWORD const length = static_cast<DWORD>(strlen(s_userName));
	if (!size)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	if (!buffer || *size <= length)
	{
		*size = length + 1;
		setError(ERROR_INSUFFICIENT_BUFFER);
		return FALSE;
	}
	memcpy(buffer, s_userName, length + 1);
	*size = length + 1;   // GetUserName counts the terminator
	return TRUE;
}

// ======================================================================
// Memory status and system information (P13; NOTES.md "system, memory and
// timing parity").
//
// GlobalMemoryStatusEx. The client reads only ullTotalPhys: WinMain.cpp
// SetDefaultMemoryManagerTargetSize sets the MemoryManager budget to 75% of it
// (x64: clamped to 4096..16384 MB), and Game.cpp:445 purges the template,
// terrain and animation caches when allocations pass 90% of the budget.
// Native reports the host's RAM; the cache purge then runs long before the
// machine runs out. Here the process can never own more than the wasm heap
// maximum (Memory64 in V8: 16 GiB), so physical memory is the host's RAM as
// far as the browser tells it, capped at the heap maximum:
//  - navigator.deviceMemory below 8 GiB is the host's RAM (Chrome rounds it to
//    a power of two and reports at most 8, so 8 means "8 GiB or more");
//  - otherwise (8, or not exposed) the host has at least the heap maximum's
//    worth for all the process can use, and the heap maximum is reported.
// A 16 GiB heap gives the budget of a native x64 client on a 16 GiB machine
// (12288 MB, purge at 11059 MB), leaving about 5 GiB of heap for allocator
// overhead, stacks and non-MemoryManager memory. A native client on a 32 GiB
// or larger machine budgets 16384 MB; that purge point (14745 MB) would sit
// too close to the 16 GiB heap limit, so it is not reproduced (remaining gap).
// Available memory is the heap headroom: the maximum less the current break
// (sbrk(0)); the page file and virtual address space are the heap maximum, as
// nothing beyond it can be committed or addressed.

EM_JS(double, swg_win32_device_memory_gib, (), {
	var n = (typeof navigator !== 'undefined') ? navigator.deviceMemory : undefined;
	return (typeof n === 'number' && n > 0) ? n : 0;
});

static unsigned long long physicalMemoryBytes()
{
	unsigned long long const heapMax = static_cast<unsigned long long>(emscripten_get_heap_max());
	double const deviceGib = swg_win32_device_memory_gib();
	// Browsers used to answer 8 for "8 or more"; current ones go on to 16 and 32, so 8 is a computer with 8 GB. Counting it as
	// 16 let the pool plan for 12 GB there. The plan is a mark for cleaning up, not a wall; an old browser gets 6 GB.
	if (deviceGib > 0.0 && deviceGib <= 8.0)
	{
		unsigned long long const device = static_cast<unsigned long long>(deviceGib * 1073741824.0);
		return device < heapMax ? device : heapMax;
	}
	return heapMax;
}

extern "C" BOOL GlobalMemoryStatusEx(LPMEMORYSTATUSEX buffer)
{
	if (!buffer || buffer->dwLength != sizeof(MEMORYSTATUSEX))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	unsigned long long const heapMax = static_cast<unsigned long long>(emscripten_get_heap_max());
	unsigned long long const used = static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(sbrk(0)));
	unsigned long long const headroom = used < heapMax ? heapMax - used : 0;
	unsigned long long const total = physicalMemoryBytes();
	unsigned long long const available = headroom < total ? headroom : total;
	buffer->dwMemoryLoad = static_cast<DWORD>(total ? ((total - available) * 100ULL / total) : 0);
	buffer->ullTotalPhys = total;
	buffer->ullAvailPhys = available;
	buffer->ullTotalPageFile = heapMax;
	buffer->ullAvailPageFile = headroom;
	buffer->ullTotalVirtual = heapMax;
	buffer->ullAvailVirtual = headroom;
	buffer->ullAvailExtendedVirtual = 0;
	return TRUE;
}

extern "C" void GlobalMemoryStatus(LPMEMORYSTATUS buffer)
{
	MEMORYSTATUSEX m;
	m.dwLength = sizeof(m);
	GlobalMemoryStatusEx(&m);
	buffer->dwLength = sizeof(*buffer);
	buffer->dwMemoryLoad = m.dwMemoryLoad;
	// A 32-bit process's GlobalMemoryStatus clamps to 4 GiB - 1; SIZE_T is
	// 64-bit on x64 and the values pass unchanged.
	unsigned long long const clamp = (sizeof(SIZE_T) < 8) ? 0xFFFFFFFFULL : ~0ULL;
	buffer->dwTotalPhys = static_cast<SIZE_T>(m.ullTotalPhys > clamp ? clamp : m.ullTotalPhys);
	buffer->dwAvailPhys = static_cast<SIZE_T>(m.ullAvailPhys > clamp ? clamp : m.ullAvailPhys);
	buffer->dwTotalPageFile = static_cast<SIZE_T>(m.ullTotalPageFile > clamp ? clamp : m.ullTotalPageFile);
	buffer->dwAvailPageFile = static_cast<SIZE_T>(m.ullAvailPageFile > clamp ? clamp : m.ullAvailPageFile);
	buffer->dwTotalVirtual = static_cast<SIZE_T>(m.ullTotalVirtual > clamp ? clamp : m.ullTotalVirtual);
	buffer->dwAvailVirtual = static_cast<SIZE_T>(m.ullAvailVirtual > clamp ? clamp : m.ullAvailVirtual);
}

// GetSystemInfo (not called by SwgClient's libraries; SwgClientSetup's
// ClientMachine.cpp:223 reads it). The values of the native process: x64 on
// wasm64, x86 on wasm32. The processor count is navigator.hardwareConcurrency.
extern "C" void GetSystemInfo(LPSYSTEM_INFO info)
{
	memset(info, 0, sizeof(*info));
#if defined(__wasm64__)
	info->wProcessorArchitecture = 9;   // PROCESSOR_ARCHITECTURE_AMD64
	info->dwProcessorType = 8664;       // PROCESSOR_AMD_X8664
	info->lpMaximumApplicationAddress = reinterpret_cast<LPVOID>(0x00007FFFFFFEFFFFULL);
#else
	info->wProcessorArchitecture = 0;   // PROCESSOR_ARCHITECTURE_INTEL
	info->dwProcessorType = 586;        // PROCESSOR_INTEL_PENTIUM
	info->lpMaximumApplicationAddress = reinterpret_cast<LPVOID>(0x7FFEFFFF);
#endif
	info->dwPageSize = 4096;
	info->lpMinimumApplicationAddress = reinterpret_cast<LPVOID>(0x00010000);
	int const cores = emscripten_num_logical_cores();
	info->dwNumberOfProcessors = static_cast<DWORD>(cores > 0 ? cores : 1);
	unsigned const maskBits = static_cast<unsigned>(sizeof(DWORD_PTR) * 8);
	info->dwActiveProcessorMask = (info->dwNumberOfProcessors >= maskBits) ? ~static_cast<DWORD_PTR>(0) : ((static_cast<DWORD_PTR>(1) << info->dwNumberOfProcessors) - 1);
	info->dwAllocationGranularity = 65536;
	info->wProcessorLevel = 6;
}

// ======================================================================
// Virtual memory (memoryapi): VirtualAlloc/VirtualFree, as the native
// MemoryManager uses them (sharedMemoryManager win32 OsMemory.cpp:28-43:
// VirtualAlloc(0, n, MEM_COMMIT) for every system allocation, VirtualFree
// MEM_RELEASE at shutdown). Windows contract kept:
//  - a reservation starts on the 64 KiB allocation granularity and spans
//    whole 4 KiB pages; committed pages read as zero the first time (and again
//    after a decommit);
//  - committing pages already committed keeps their contents;
//  - MEM_RELEASE takes the reservation base and size 0; MEM_DECOMMIT a page
//    range inside one reservation (size 0 at the base: the whole region);
//  - errors: size 0 / bad type / bad protection ERROR_INVALID_PARAMETER,
//    addresses outside a reservation ERROR_INVALID_ADDRESS, no memory
//    ERROR_NOT_ENOUGH_MEMORY.
// Wasm has one flat, always-accessible heap: a reservation takes heap memory
// at once (the 64 KiB-aligned block is allocated when reserved), an address
// cannot be requested (MEM_RESERVE at a given address fails with
// ERROR_INVALID_ADDRESS, as Windows does when the range is in use), and
// PAGE_NOACCESS or an access to uncommitted pages does not fault. No client
// caller depends on any of those. VirtualQuery/VirtualProtect have no
// SwgClient caller (OsMemory::protect is never called) and are not provided.

#ifndef MEM_COMMIT
#define MEM_COMMIT     0x00001000
#define MEM_RESERVE    0x00002000
#define MEM_DECOMMIT   0x00004000
#define MEM_RELEASE    0x00008000
#define MEM_TOP_DOWN   0x00100000
#endif

namespace
{
	size_t const cs_pageSize = 4096;
	size_t const cs_allocationGranularity = 65536;

	struct VirtualRegion
	{
		uintptr_t      base;
		size_t         size;        // whole pages
		unsigned char *committed;   // one bit per page
	};

	pthread_mutex_t s_virtualMutex = PTHREAD_MUTEX_INITIALIZER;
	VirtualRegion  *s_virtualRegions;
	size_t          s_virtualRegionCount;
	size_t          s_virtualRegionCapacity;

	VirtualRegion *findVirtualRegion(uintptr_t address)
	{
		for (size_t i = 0; i < s_virtualRegionCount; ++i)
			if (address >= s_virtualRegions[i].base && address - s_virtualRegions[i].base < s_virtualRegions[i].size)
				return &s_virtualRegions[i];
		return 0;
	}

	bool validPageProtection(DWORD protect)
	{
		switch (protect & ~0x700UL)   // PAGE_GUARD, PAGE_NOCACHE, PAGE_WRITECOMBINE modifiers
		{
			case 0x01: case 0x02: case 0x04: case 0x08:   // NOACCESS, READONLY, READWRITE, WRITECOPY
			case 0x10: case 0x20: case 0x40: case 0x80:   // EXECUTE, EXECUTE_READ, EXECUTE_READWRITE, EXECUTE_WRITECOPY
				return true;
			default:
				return false;
		}
	}

	// Memory that comes fresh from sbrk is zero already: the wasm heap only grows, new pages are zero, and Emscripten's
	// dlmalloc never gives memory back (MORECORE_CANNOT_TRIM). memalign may also return memory that was used before, and only
	// the allocator knows which. So sbrk itself is watched (link flag --wrap=sbrk): what THIS thread got from it during THIS
	// memalign was never seen by anybody else, because dlmalloc grows and cuts the block without letting go of its lock.
	// dlmalloc's own notes lie before and behind the block. Growth stays dlmalloc's business; without the flag all is zeroed.
	int s_freshPages = 1;               // [SharedFoundation] trustFreshPages; 0 zeroes everything, as before
	volatile size_t s_freshBytes;       // memory that was not zeroed again (under s_virtualMutex)
	__thread bool      t_watchSbrk;
	__thread uintptr_t t_freshBegin;
	__thread uintptr_t t_freshEnd;

	// commit pages [first, first + count) of r: zero those not yet committed
	void commitPages(VirtualRegion &r, size_t first, size_t count)
	{
		for (size_t p = first; p < first + count; ++p)
			if (!(r.committed[p >> 3] & (1u << (p & 7))))
			{
				size_t run = 1;
				while (p + run < first + count && !(r.committed[(p + run) >> 3] & (1u << ((p + run) & 7))))
					++run;
				memset(reinterpret_cast<void *>(r.base + p * cs_pageSize), 0, run * cs_pageSize);
				for (size_t q = p; q < p + run; ++q)
					r.committed[q >> 3] = static_cast<unsigned char>(r.committed[q >> 3] | (1u << (q & 7)));
				p += run - 1;
			}
	}
}

extern "C" void *_sbrk64(int64_t increment);   // Emscripten's libc, what its sbrk calls
extern "C" void *__wrap_sbrk(intptr_t increment)
{
	void *const p = _sbrk64(increment);
	if (t_watchSbrk && increment > 0 && p != reinterpret_cast<void *>(-1))
	{
		uintptr_t const begin = reinterpret_cast<uintptr_t>(p);
		if (begin != t_freshEnd)   // not the continuation of the piece before
			t_freshBegin = begin;
		t_freshEnd = begin + increment;
	}
	return p;
}

// The first write to a new page costs about 1.7 ms per 4 MB, whoever does it. One helper thread does it ahead of the game: after
// each block that came fresh it touches the next 64 MB of heap that nobody has asked for yet. Adding 0 atomically changes no
// byte, also when the memory is handed out and written in the same moment. It never grows the heap.
namespace
{
	size_t const cs_pagesAhead = 64 * 1024 * 1024;
	volatile uint32_t s_helperWake;
	int s_helperStarted;

	void *touchPagesAhead(void *)
	{
		uintptr_t done = 0;
		for (;;)
		{
			uint32_t const seen = __atomic_load_n(&s_helperWake, __ATOMIC_ACQUIRE);
			for (;;)
			{
				uintptr_t const top = reinterpret_cast<uintptr_t>(_sbrk64(0));
				uintptr_t const heap = emscripten_get_heap_size();
				uintptr_t const end = heap - top > cs_pagesAhead ? top + cs_pagesAhead : heap;
				uintptr_t page = ((done > top ? done : top) + cs_pageSize - 1) & ~static_cast<uintptr_t>(cs_pageSize - 1);
				if (page >= end)
					break;
				for (int i = 0; i < 64 && page < end; ++i, page += cs_pageSize)
					__atomic_fetch_add(reinterpret_cast<unsigned char *>(page), 0, __ATOMIC_RELAXED);
				done = page;
			}
			emscripten_futex_wait(&s_helperWake, seen, 1.0e9);
		}
		return 0;
	}
}

// Call it from the game thread at start, holding no lock: creating a thread waits for the page's own thread, which may itself be
// waiting for MemoryManager's lock. VirtualAlloc, which runs under that lock, only wakes the helper and never creates it.
extern "C" void swg_memory_start_helper()
{
	if (__atomic_exchange_n(&s_helperStarted, 1, __ATOMIC_ACQ_REL))
		return;
	pthread_attr_t attributes;
	pthread_attr_init(&attributes);
	pthread_attr_setdetachstate(&attributes, PTHREAD_CREATE_DETACHED);
	pthread_attr_setstacksize(&attributes, 64 * 1024);
	pthread_t thread;
	pthread_create(&thread, &attributes, touchPagesAhead, 0);   // without the helper everything still works, only slower
	pthread_attr_destroy(&attributes);
}

extern "C" void swg_memory_trust_fresh_pages(int on) { __atomic_store_n(&s_freshPages, on, __ATOMIC_RELAXED); }
extern "C" EMSCRIPTEN_KEEPALIVE double swg_memory_fresh_bytes() { return static_cast<double>(s_freshBytes); }   // Module._swg_memory_fresh_bytes()

extern "C" LPVOID VirtualAlloc(LPVOID address, SIZE_T size, DWORD allocationType, DWORD protect)
{
	DWORD const kind = allocationType & ~static_cast<DWORD>(MEM_TOP_DOWN);
	if (size == 0 || !(kind & (MEM_COMMIT | MEM_RESERVE)) || (kind & ~static_cast<DWORD>(MEM_COMMIT | MEM_RESERVE)) || !validPageProtection(protect))
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	pthread_mutex_lock(&s_virtualMutex);
	if (address)
	{
		uintptr_t const start = reinterpret_cast<uintptr_t>(address) & ~static_cast<uintptr_t>(cs_pageSize - 1);
		uintptr_t const end = (reinterpret_cast<uintptr_t>(address) + size + cs_pageSize - 1) & ~static_cast<uintptr_t>(cs_pageSize - 1);
		VirtualRegion *const r = findVirtualRegion(start);
		if ((kind & MEM_RESERVE) || !r || end - r->base > r->size)
		{
			pthread_mutex_unlock(&s_virtualMutex);
			setError(ERROR_INVALID_ADDRESS);
			return 0;
		}
		commitPages(*r, (start - r->base) / cs_pageSize, (end - start) / cs_pageSize);
		pthread_mutex_unlock(&s_virtualMutex);
		return reinterpret_cast<LPVOID>(start);
	}
	size_t const bytes = (size + cs_pageSize - 1) & ~(cs_pageSize - 1);
	size_t const pages = bytes / cs_pageSize;
	if (s_virtualRegionCount == s_virtualRegionCapacity)
	{
		size_t const capacity = s_virtualRegionCapacity ? s_virtualRegionCapacity * 2 : 64;
		VirtualRegion *const grown = static_cast<VirtualRegion *>(realloc(s_virtualRegions, capacity * sizeof(VirtualRegion)));
		if (!grown)
		{
			pthread_mutex_unlock(&s_virtualMutex);
			setError(ERROR_NOT_ENOUGH_MEMORY);
			return 0;
		}
		s_virtualRegions = grown;
		s_virtualRegionCapacity = capacity;
	}
	t_freshBegin = t_freshEnd = 0;
	t_watchSbrk = __atomic_load_n(&s_freshPages, __ATOMIC_RELAXED) != 0;
	void *const block = (bytes < size) ? 0 : memalign(cs_allocationGranularity, bytes);
	t_watchSbrk = false;
	unsigned char *const bits = block ? static_cast<unsigned char *>(calloc(1, (pages + 7) / 8)) : 0;
	if (!block || !bits)
	{
		free(block);
		pthread_mutex_unlock(&s_virtualMutex);
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	VirtualRegion &r = s_virtualRegions[s_virtualRegionCount++];
	r.base = reinterpret_cast<uintptr_t>(block);
	r.size = bytes;
	r.committed = bits;
	bool const grew = t_freshEnd != 0;
	if (kind & MEM_COMMIT)
	{
		// whole pages of the block inside the fresh piece are marked committed without zeroing them
		uintptr_t const freshBegin = (t_freshBegin + cs_pageSize - 1) & ~static_cast<uintptr_t>(cs_pageSize - 1);
		uintptr_t const freshEnd = t_freshEnd & ~static_cast<uintptr_t>(cs_pageSize - 1);
		uintptr_t const from = freshBegin > r.base ? freshBegin : r.base;
		uintptr_t const to = freshEnd < r.base + bytes ? freshEnd : r.base + bytes;
		if (from < to)
		{
			for (size_t p = (from - r.base) / cs_pageSize; p < (to - r.base) / cs_pageSize; ++p)
				bits[p >> 3] = static_cast<unsigned char>(bits[p >> 3] | (1u << (p & 7)));
			s_freshBytes = s_freshBytes + (to - from);
		}
		commitPages(r, 0, pages);
	}
	pthread_mutex_unlock(&s_virtualMutex);
	if (grew && __atomic_load_n(&s_helperStarted, __ATOMIC_ACQUIRE))
	{
		__atomic_add_fetch(&s_helperWake, 1, __ATOMIC_RELEASE);
		emscripten_futex_wake(&s_helperWake, 1);
	}
	return block;
}

extern "C" BOOL VirtualFree(LPVOID address, SIZE_T size, DWORD freeType)
{
	if (!address || (freeType != MEM_RELEASE && freeType != MEM_DECOMMIT))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	if (freeType == MEM_RELEASE && size != 0)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	pthread_mutex_lock(&s_virtualMutex);
	uintptr_t const a = reinterpret_cast<uintptr_t>(address);
	VirtualRegion *const r = findVirtualRegion(a);
	if (!r)
	{
		pthread_mutex_unlock(&s_virtualMutex);
		setError(ERROR_INVALID_ADDRESS);
		return FALSE;
	}
	if (freeType == MEM_RELEASE)
	{
		if (a != r->base)
		{
			pthread_mutex_unlock(&s_virtualMutex);
			setError(ERROR_INVALID_ADDRESS);
			return FALSE;
		}
		free(reinterpret_cast<void *>(r->base));
		free(r->committed);
		*r = s_virtualRegions[--s_virtualRegionCount];
		pthread_mutex_unlock(&s_virtualMutex);
		return TRUE;
	}
	// MEM_DECOMMIT
	uintptr_t const start = a & ~static_cast<uintptr_t>(cs_pageSize - 1);
	uintptr_t end;
	if (size == 0)
	{
		if (a != r->base)
		{
			pthread_mutex_unlock(&s_virtualMutex);
			setError(ERROR_INVALID_ADDRESS);
			return FALSE;
		}
		end = r->base + r->size;
	}
	else
		end = (a + size + cs_pageSize - 1) & ~static_cast<uintptr_t>(cs_pageSize - 1);
	if (end - r->base > r->size)
	{
		pthread_mutex_unlock(&s_virtualMutex);
		setError(ERROR_INVALID_ADDRESS);
		return FALSE;
	}
	for (size_t p = (start - r->base) / cs_pageSize; p < (end - r->base) / cs_pageSize; ++p)
		r->committed[p >> 3] = static_cast<unsigned char>(r->committed[p >> 3] & ~(1u << (p & 7)));
	pthread_mutex_unlock(&s_virtualMutex);
	return TRUE;
}

// ======================================================================
// Global/Local memory (clipboard data, FormatMessage buffers)

// Two kinds of block, as Windows has them. GMEM_MOVEABLE: the handle is not
// the data address (it points at the header; GlobalLock returns the data).
// GMEM_FIXED: the handle is the data address (GlobalLock returns the handle),
// which callers may use directly (ui UIClipboard.cpp reads a GetClipboardData
// handle that way). Both keep a header with a self-check, so a handle of
// either kind is recognised without a table.
namespace
{
	enum { cs_globalMoveable = 0x474D4F56, cs_globalFixed = 0x47464958 };   // 'GMOV', 'GFIX'
	// 32 bytes on wasm64: data 16-byte aligned like x64 GlobalAlloc
	struct GlobalBlock { unsigned magic; int locks; SIZE_T size; void *self; void *reserved; };

	GlobalBlock *globalBlock(HGLOBAL memory)
	{
		if (!memory)
			return 0;
		GlobalBlock *const m = reinterpret_cast<GlobalBlock *>(memory);
		if (m->magic == cs_globalMoveable && m->self == memory)
			return m;
		GlobalBlock *const f = reinterpret_cast<GlobalBlock *>(memory) - 1;
		if (f->magic == cs_globalFixed && f->self == memory)
			return f;
		return 0;
	}
}

extern "C" HGLOBAL GlobalAlloc(UINT flags, SIZE_T bytes)
{
	bool const moveable = (flags & GMEM_MOVEABLE) != 0;
	// fixed data is at least a header long, so recognising a handle never reads past the block
	SIZE_T const room = (!moveable && bytes < sizeof(GlobalBlock)) ? sizeof(GlobalBlock) : bytes;
	GlobalBlock *const b = static_cast<GlobalBlock *>((flags & GMEM_ZEROINIT) ? calloc(1, sizeof(GlobalBlock) + room) : malloc(sizeof(GlobalBlock) + room));
	if (!b)
	{
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	b->magic = moveable ? cs_globalMoveable : cs_globalFixed;
	b->locks = 0;
	b->size = bytes;
	b->self = moveable ? static_cast<void *>(b) : static_cast<void *>(b + 1);
	// Reused memory can still hold a freed moveable block's header exactly where the fixed data starts: globalBlock()
	// would take the pointer for that handle and GlobalLock would return an address past this block.
	if (!moveable)
		memset(b + 1, 0, sizeof(GlobalBlock));
	return reinterpret_cast<HGLOBAL>(b->self);
}

extern "C" LPVOID GlobalLock(HGLOBAL memory)
{
	GlobalBlock *const b = globalBlock(memory);
	if (!b)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	if (b->magic == cs_globalFixed)
		return memory;
	++b->locks;
	return b + 1;
}

extern "C" BOOL GlobalUnlock(HGLOBAL memory)
{
	GlobalBlock *const b = globalBlock(memory);
	if (!b)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	// Fixed memory has no lock count; GlobalUnlock returns TRUE for it, as Windows'
	// and Wine's do (the "simple heap entry" path; ReactOS GlobalUnlock, Wine kernelbase).
	if (b->magic == cs_globalFixed)
		return TRUE;
	if (b->locks > 0)
		--b->locks;
	if (b->locks == 0)
	{
		setError(NO_ERROR);   // documented: returns 0 and GetLastError() == NO_ERROR when unlocked
		return FALSE;
	}
	return TRUE;
}

extern "C" HGLOBAL GlobalFree(HGLOBAL memory)
{
	if (!memory)
		return 0;
	GlobalBlock *const b = globalBlock(memory);
	if (!b)
	{
		setError(ERROR_INVALID_HANDLE);
		return memory;   // failure: the handle is returned
	}
	// volatile: the optimiser drops plain stores right before free(), and a stale header would still pass as a handle
	static_cast<GlobalBlock volatile *>(b)->magic = 0;
	static_cast<GlobalBlock volatile *>(b)->self = 0;
	free(b);
	return 0;
}

extern "C" SIZE_T GlobalSize(HGLOBAL memory)
{
	GlobalBlock const *const b = globalBlock(memory);
	if (!b)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	return b->size;
}

extern "C" HLOCAL LocalAlloc(UINT flags, SIZE_T bytes)
{
	// LMEM_FIXED: the handle is the pointer
	void *const p = (flags & LMEM_ZEROINIT) ? calloc(1, bytes ? bytes : 1) : malloc(bytes ? bytes : 1);
	if (!p)
		setError(ERROR_NOT_ENOUGH_MEMORY);
	return p;
}

extern "C" HLOCAL LocalFree(HLOCAL memory)
{
	free(memory);
	return 0;
}

// ======================================================================
// Code pages (W32-20). The ANSI code page is the system's, as natively: chosen once from the page's
// SWG_CODEPAGE (a number) or else the browser language (navigator.language), the way a Windows install's system
// locale picks it: Central European 1250, Cyrillic 1251, Greek 1253, Turkish 1254, Hebrew 1255, Arabic 1256,
// Baltic 1257, Vietnamese 1258, Thai 874, everything else 1252 (en-US, Wine's default). Double-byte code pages
// (932/936/949/950) are not emulated: CJK languages keep 1252 and en-US ids (their text comes through the IME as
// Unicode). cp1252ToUnicode/unicodeToCp1252 (WasmWin32Internal.h) convert with this ACP; CP_OEMCP uses the same
// table (console text only). The language ids follow the ACP language; 1252 keeps en-US 0x0409.

namespace
{
	// 0x80..0x9F of Windows-1252 (0x81 0x8D 0x8F 0x90 0x9D are undefined; Windows maps them to the same code point)
	unsigned short const cs_cp1252High[32] =
	{
		0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178
	};
	// 0x80..0xFF of the single-byte Windows ANSI code pages (W32-20; generated from Python's codecs, Windows' own
	// best-fit rule for undefined bytes: the byte maps to the same code point)
	unsigned short const cs_cp874High[128] =
	{
		0x20AC, 0x0081, 0x0082, 0x0083, 0x0084, 0x2026, 0x0086, 0x0087, 0x0088, 0x0089, 0x008A, 0x008B, 0x008C, 0x008D, 0x008E, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x0099, 0x009A, 0x009B, 0x009C, 0x009D, 0x009E, 0x009F,
		0x00A0, 0x0E01, 0x0E02, 0x0E03, 0x0E04, 0x0E05, 0x0E06, 0x0E07, 0x0E08, 0x0E09, 0x0E0A, 0x0E0B, 0x0E0C, 0x0E0D, 0x0E0E, 0x0E0F,
		0x0E10, 0x0E11, 0x0E12, 0x0E13, 0x0E14, 0x0E15, 0x0E16, 0x0E17, 0x0E18, 0x0E19, 0x0E1A, 0x0E1B, 0x0E1C, 0x0E1D, 0x0E1E, 0x0E1F,
		0x0E20, 0x0E21, 0x0E22, 0x0E23, 0x0E24, 0x0E25, 0x0E26, 0x0E27, 0x0E28, 0x0E29, 0x0E2A, 0x0E2B, 0x0E2C, 0x0E2D, 0x0E2E, 0x0E2F,
		0x0E30, 0x0E31, 0x0E32, 0x0E33, 0x0E34, 0x0E35, 0x0E36, 0x0E37, 0x0E38, 0x0E39, 0x0E3A, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x0E3F,
		0x0E40, 0x0E41, 0x0E42, 0x0E43, 0x0E44, 0x0E45, 0x0E46, 0x0E47, 0x0E48, 0x0E49, 0x0E4A, 0x0E4B, 0x0E4C, 0x0E4D, 0x0E4E, 0x0E4F,
		0x0E50, 0x0E51, 0x0E52, 0x0E53, 0x0E54, 0x0E55, 0x0E56, 0x0E57, 0x0E58, 0x0E59, 0x0E5A, 0x0E5B, 0x00FC, 0x00FD, 0x00FE, 0x00FF
	};
	unsigned short const cs_cp1250High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0083, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x0160, 0x2039, 0x015A, 0x0164, 0x017D, 0x0179,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x2122, 0x0161, 0x203A, 0x015B, 0x0165, 0x017E, 0x017A,
		0x00A0, 0x02C7, 0x02D8, 0x0141, 0x00A4, 0x0104, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x015E, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x017B,
		0x00B0, 0x00B1, 0x02DB, 0x0142, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00B8, 0x0105, 0x015F, 0x00BB, 0x013D, 0x02DD, 0x013E, 0x017C,
		0x0154, 0x00C1, 0x00C2, 0x0102, 0x00C4, 0x0139, 0x0106, 0x00C7, 0x010C, 0x00C9, 0x0118, 0x00CB, 0x011A, 0x00CD, 0x00CE, 0x010E,
		0x0110, 0x0143, 0x0147, 0x00D3, 0x00D4, 0x0150, 0x00D6, 0x00D7, 0x0158, 0x016E, 0x00DA, 0x0170, 0x00DC, 0x00DD, 0x0162, 0x00DF,
		0x0155, 0x00E1, 0x00E2, 0x0103, 0x00E4, 0x013A, 0x0107, 0x00E7, 0x010D, 0x00E9, 0x0119, 0x00EB, 0x011B, 0x00ED, 0x00EE, 0x010F,
		0x0111, 0x0144, 0x0148, 0x00F3, 0x00F4, 0x0151, 0x00F6, 0x00F7, 0x0159, 0x016F, 0x00FA, 0x0171, 0x00FC, 0x00FD, 0x0163, 0x02D9
	};
	unsigned short const cs_cp1251High[128] =
	{
		0x0402, 0x0403, 0x201A, 0x0453, 0x201E, 0x2026, 0x2020, 0x2021, 0x20AC, 0x2030, 0x0409, 0x2039, 0x040A, 0x040C, 0x040B, 0x040F,
		0x0452, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x2122, 0x0459, 0x203A, 0x045A, 0x045C, 0x045B, 0x045F,
		0x00A0, 0x040E, 0x045E, 0x0408, 0x00A4, 0x0490, 0x00A6, 0x00A7, 0x0401, 0x00A9, 0x0404, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x0407,
		0x00B0, 0x00B1, 0x0406, 0x0456, 0x0491, 0x00B5, 0x00B6, 0x00B7, 0x0451, 0x2116, 0x0454, 0x00BB, 0x0458, 0x0405, 0x0455, 0x0457,
		0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C, 0x041D, 0x041E, 0x041F,
		0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427, 0x0428, 0x0429, 0x042A, 0x042B, 0x042C, 0x042D, 0x042E, 0x042F,
		0x0430, 0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437, 0x0438, 0x0439, 0x043A, 0x043B, 0x043C, 0x043D, 0x043E, 0x043F,
		0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448, 0x0449, 0x044A, 0x044B, 0x044C, 0x044D, 0x044E, 0x044F
	};
	unsigned short const cs_cp1253High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x008A, 0x2039, 0x008C, 0x008D, 0x008E, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x2122, 0x009A, 0x203A, 0x009C, 0x009D, 0x009E, 0x009F,
		0x00A0, 0x0385, 0x0386, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x2015,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x0384, 0x00B5, 0x00B6, 0x00B7, 0x0388, 0x0389, 0x038A, 0x00BB, 0x038C, 0x00BD, 0x038E, 0x038F,
		0x0390, 0x0391, 0x0392, 0x0393, 0x0394, 0x0395, 0x0396, 0x0397, 0x0398, 0x0399, 0x039A, 0x039B, 0x039C, 0x039D, 0x039E, 0x039F,
		0x03A0, 0x03A1, 0x00D2, 0x03A3, 0x03A4, 0x03A5, 0x03A6, 0x03A7, 0x03A8, 0x03A9, 0x03AA, 0x03AB, 0x03AC, 0x03AD, 0x03AE, 0x03AF,
		0x03B0, 0x03B1, 0x03B2, 0x03B3, 0x03B4, 0x03B5, 0x03B6, 0x03B7, 0x03B8, 0x03B9, 0x03BA, 0x03BB, 0x03BC, 0x03BD, 0x03BE, 0x03BF,
		0x03C0, 0x03C1, 0x03C2, 0x03C3, 0x03C4, 0x03C5, 0x03C6, 0x03C7, 0x03C8, 0x03C9, 0x03CA, 0x03CB, 0x03CC, 0x03CD, 0x03CE, 0x00FF
	};
	unsigned short const cs_cp1254High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x008E, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x009E, 0x0178,
		0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF,
		0x00C0, 0x00C1, 0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC, 0x00CD, 0x00CE, 0x00CF,
		0x011E, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7, 0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x0130, 0x015E, 0x00DF,
		0x00E0, 0x00E1, 0x00E2, 0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED, 0x00EE, 0x00EF,
		0x011F, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, 0x00F8, 0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x0131, 0x015F, 0x00FF
	};
	unsigned short const cs_cp1255High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x008A, 0x2039, 0x008C, 0x008D, 0x008E, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x009A, 0x203A, 0x009C, 0x009D, 0x009E, 0x009F,
		0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x20AA, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00D7, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00B8, 0x00B9, 0x00F7, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF,
		0x05B0, 0x05B1, 0x05B2, 0x05B3, 0x05B4, 0x05B5, 0x05B6, 0x05B7, 0x05B8, 0x05B9, 0x00CA, 0x05BB, 0x05BC, 0x05BD, 0x05BE, 0x05BF,
		0x05C0, 0x05C1, 0x05C2, 0x05C3, 0x05F0, 0x05F1, 0x05F2, 0x05F3, 0x05F4, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF,
		0x05D0, 0x05D1, 0x05D2, 0x05D3, 0x05D4, 0x05D5, 0x05D6, 0x05D7, 0x05D8, 0x05D9, 0x05DA, 0x05DB, 0x05DC, 0x05DD, 0x05DE, 0x05DF,
		0x05E0, 0x05E1, 0x05E2, 0x05E3, 0x05E4, 0x05E5, 0x05E6, 0x05E7, 0x05E8, 0x05E9, 0x05EA, 0x00FB, 0x00FC, 0x200E, 0x200F, 0x00FF
	};
	unsigned short const cs_cp1256High[128] =
	{
		0x20AC, 0x067E, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0679, 0x2039, 0x0152, 0x0686, 0x0698, 0x0688,
		0x06AF, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x06A9, 0x2122, 0x0691, 0x203A, 0x0153, 0x200C, 0x200D, 0x06BA,
		0x00A0, 0x060C, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x06BE, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00B8, 0x00B9, 0x061B, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x061F,
		0x06C1, 0x0621, 0x0622, 0x0623, 0x0624, 0x0625, 0x0626, 0x0627, 0x0628, 0x0629, 0x062A, 0x062B, 0x062C, 0x062D, 0x062E, 0x062F,
		0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635, 0x0636, 0x00D7, 0x0637, 0x0638, 0x0639, 0x063A, 0x0640, 0x0641, 0x0642, 0x0643,
		0x00E0, 0x0644, 0x00E2, 0x0645, 0x0646, 0x0647, 0x0648, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x0649, 0x064A, 0x00EE, 0x00EF,
		0x064B, 0x064C, 0x064D, 0x064E, 0x00F4, 0x064F, 0x0650, 0x00F7, 0x0651, 0x00F9, 0x0652, 0x00FB, 0x00FC, 0x200E, 0x200F, 0x06D2
	};
	unsigned short const cs_cp1257High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0083, 0x201E, 0x2026, 0x2020, 0x2021, 0x0088, 0x2030, 0x008A, 0x2039, 0x008C, 0x00A8, 0x02C7, 0x00B8,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x2122, 0x009A, 0x203A, 0x009C, 0x00AF, 0x02DB, 0x009F,
		0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00D8, 0x00A9, 0x0156, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00C6,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00F8, 0x00B9, 0x0157, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00E6,
		0x0104, 0x012E, 0x0100, 0x0106, 0x00C4, 0x00C5, 0x0118, 0x0112, 0x010C, 0x00C9, 0x0179, 0x0116, 0x0122, 0x0136, 0x012A, 0x013B,
		0x0160, 0x0143, 0x0145, 0x00D3, 0x014C, 0x00D5, 0x00D6, 0x00D7, 0x0172, 0x0141, 0x015A, 0x016A, 0x00DC, 0x017B, 0x017D, 0x00DF,
		0x0105, 0x012F, 0x0101, 0x0107, 0x00E4, 0x00E5, 0x0119, 0x0113, 0x010D, 0x00E9, 0x017A, 0x0117, 0x0123, 0x0137, 0x012B, 0x013C,
		0x0161, 0x0144, 0x0146, 0x00F3, 0x014D, 0x00F5, 0x00F6, 0x00F7, 0x0173, 0x0142, 0x015B, 0x016B, 0x00FC, 0x017C, 0x017E, 0x02D9
	};
	unsigned short const cs_cp1258High[128] =
	{
		0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x008A, 0x2039, 0x0152, 0x008D, 0x008E, 0x008F,
		0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x009A, 0x203A, 0x0153, 0x009D, 0x009E, 0x0178,
		0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, 0x00A8, 0x00A9, 0x00AA, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF,
		0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, 0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF,
		0x00C0, 0x00C1, 0x00C2, 0x0102, 0x00C4, 0x00C5, 0x00C6, 0x00C7, 0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x0300, 0x00CD, 0x00CE, 0x00CF,
		0x0110, 0x00D1, 0x0309, 0x00D3, 0x00D4, 0x01A0, 0x00D6, 0x00D7, 0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x01AF, 0x0303, 0x00DF,
		0x00E0, 0x00E1, 0x00E2, 0x0103, 0x00E4, 0x00E5, 0x00E6, 0x00E7, 0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x0301, 0x00ED, 0x00EE, 0x00EF,
		0x0111, 0x00F1, 0x0323, 0x00F3, 0x00F4, 0x01A1, 0x00F6, 0x00F7, 0x00F8, 0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x01B0, 0x20AB, 0x00FF
	};

	struct SbcsCodePage { UINT cp; unsigned short const *high; UINT oem; };
	SbcsCodePage const cs_sbcs[] = {
		{ 874, cs_cp874High, 874 }, { 1250, cs_cp1250High, 852 }, { 1251, cs_cp1251High, 866 }, { 1253, cs_cp1253High, 737 },
		{ 1254, cs_cp1254High, 857 }, { 1255, cs_cp1255High, 862 }, { 1256, cs_cp1256High, 720 }, { 1257, cs_cp1257High, 775 },
		{ 1258, cs_cp1258High, 1258 }
	};

	SbcsCodePage const *sbcs(UINT cp)
	{
		for (size_t i = 0; i < sizeof(cs_sbcs) / sizeof(cs_sbcs[0]); ++i)
			if (cs_sbcs[i].cp == cp)
				return &cs_sbcs[i];
		return 0;
	}

	// ACP | (LANGID << 16), resolved once (0 = not yet). No lock: a racing first use computes the same value, and a
	// lock could deadlock the browser main thread against a pthread proxying the lookup to it.
	unsigned s_ansi;

	unsigned ansi()
	{
		unsigned v = __atomic_load_n(&s_ansi, __ATOMIC_ACQUIRE);
		if (v)
			return v;
		v = static_cast<unsigned>(MAIN_THREAD_EM_ASM_INT({ return (function() {   // (parenthesised: commas inside a macro argument)
			var g = typeof globalThis != 'undefined' ? globalThis : {};
			var cfg = (typeof Module != 'undefined' && Module['SWG_CODEPAGE'] !== undefined) ? Module['SWG_CODEPAGE'] : g['SWG_CODEPAGE'];
			var lang = '';
			try { lang = String((typeof navigator != 'undefined' && navigator.language) || '').toLowerCase(); } catch (e) {}
			var p = lang.split(/[-_]/), pri = p[0], cyr = lang.indexOf('cyrl') >= 0, lat = lang.indexOf('latn') >= 0;
			var t = { pl: [1250, 0x0415], cs: [1250, 0x0405], sk: [1250, 0x041B], hu: [1250, 0x040E], sl: [1250, 0x0424],
			          hr: [1250, 0x041A], ro: [1250, 0x0418], sq: [1250, 0x041C], bs: [1250, 0x141A],
			          ru: [1251, 0x0419], uk: [1251, 0x0422], be: [1251, 0x0423], bg: [1251, 0x0402], mk: [1251, 0x042F],
			          kk: [1251, 0x043F], sr: lat ? [1250, 0x081A] : [1251, 0x0C1A],
			          el: [1253, 0x0408], tr: [1254, 0x041F], az: cyr ? [1251, 0x082C] : [1254, 0x042C], he: [1255, 0x040D],
			          ar: [1256, 0x0401], fa: [1256, 0x0429], ur: [1256, 0x0420], lt: [1257, 0x0427], lv: [1257, 0x0426],
			          et: [1257, 0x0425], vi: [1258, 0x042A], th: [874, 0x041E] };
			var e = t[pri] || [1252, 0x0409];
			var cp = +cfg;
			if (cfg !== undefined && cfg !== null && [874, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258].indexOf(cp) >= 0 && cp !== e[0])
				e = [cp, cp === 1252 ? 0x0409 : 0];   // a forced code page keeps only the language that matches it
			return (e[0] | (e[1] << 16)) >>> 0;
		})(); }));
		UINT const cp = v & 0xFFFF;
		if (cp != 1252 && !sbcs(cp))
			v = 1252 | (0x0409u << 16);
		if ((v >> 16) == 0)
			v |= 0x0409u << 16;
		__atomic_store_n(&s_ansi, v, __ATOMIC_RELEASE);
		return v;
	}

	// a single-byte code page byte -> Unicode; high == 0: Windows-1252
	int sbcsToUnicode(unsigned short const *high, unsigned char c)
	{
		if (c < 0x80)
			return c;
		if (!high)
			return c < 0xA0 ? cs_cp1252High[c - 0x80] : c;
		return high[c - 0x80];
	}

	int unicodeToSbcs(unsigned short const *high, unsigned int u)
	{
		if (u < 0x80)
			return static_cast<int>(u);
		if (!high)
		{
			if (u >= 0xA0 && u < 0x100)
				return static_cast<int>(u);
			for (int i = 0; i < 32; ++i)
				if (cs_cp1252High[i] == u)
					return 0x80 + i;
			return -1;
		}
		for (int i = 0; i < 128; ++i)
			if (high[i] == u)
				return 0x80 + i;
		return -1;
	}

	unsigned short const *acpTable()
	{
		SbcsCodePage const *const p = sbcs(ansi() & 0xFFFF);
		return p ? p->high : 0;
	}

	// the conversion table of a code page: CP_ACP/CP_OEMCP/CP_THREAD_ACP and the single-byte Windows pages 874 and
	// 1250-1258 (W32-20, acp_test); false for any other page (DBCS 932/936/949/950 are not emulated)
	bool tableFor(UINT codePage, unsigned short const *&high)
	{
		if (codePage == CP_ACP || codePage == CP_OEMCP || codePage == 3 /*CP_THREAD_ACP*/)
		{
			high = acpTable();
			return true;
		}
		if (codePage == 1252)
		{
			high = 0;
			return true;
		}
		SbcsCodePage const *const p = sbcs(codePage);
		high = p ? p->high : 0;
		return p != 0;
	}
}

int WasmWin32::cp1252ToUnicode(unsigned char c)
{
	return sbcsToUnicode(acpTable(), c);
}

int WasmWin32::unicodeToCp1252(unsigned int u)
{
	return unicodeToSbcs(acpTable(), u);
}

extern "C" UINT GetACP()   { return ansi() & 0xFFFF; }
extern "C" UINT GetOEMCP()
{
	SbcsCodePage const *const p = sbcs(ansi() & 0xFFFF);
	return p ? p->oem : 437;   // en-US OEM code page (used only for console text)
}

extern "C" LANGID GetUserDefaultLangID()     { return static_cast<LANGID>(ansi() >> 16); }
extern "C" LANGID GetSystemDefaultLangID()   { return static_cast<LANGID>(ansi() >> 16); }
extern "C" LCID   GetUserDefaultLCID()       { return static_cast<LCID>(ansi() >> 16); }
extern "C" LCID   GetSystemDefaultLCID()     { return static_cast<LCID>(ansi() >> 16); }
extern "C" LANGID GetUserDefaultUILanguage() { return static_cast<LANGID>(ansi() >> 16); }

static int decodeUtf8(unsigned char const *s, int n, int &consumed)
{
	unsigned char const c = s[0];
	if (c < 0x80) { consumed = 1; return c; }
	int len = (c >= 0xF0 && c < 0xF5) ? 4 : (c >= 0xE0) ? 3 : (c >= 0xC2 && c < 0xE0) ? 2 : 0;
	if (c >= 0xF5)
		len = 0;
	if (len == 0 || len > n)
	{
		consumed = 1;
		return -1;
	}
	// Well-formed UTF-8 only (Unicode Table 3-7), as Windows' CP_UTF8 decoder: the second byte's range excludes
	// overlong forms (E0 80 AF is not '/', F0 80..8F), UTF-16 surrogates (ED A0..BF) and code points above
	// U+10FFFF (F4 90..). A bad byte ends the sequence there (maximal subpart: one U+FFFD per subpart).
	unsigned char const lo = c == 0xE0 ? 0xA0 : c == 0xF0 ? 0x90 : 0x80;
	unsigned char const hi = c == 0xED ? 0x9F : c == 0xF4 ? 0x8F : 0xBF;
	if (s[1] < lo || s[1] > hi)
	{
		consumed = 1;
		return -1;
	}
	int v = c & (0xFF >> (len + 1));
	for (int i = 1; i < len; ++i)
	{
		if ((s[i] & 0xC0) != 0x80)
		{
			consumed = i;
			return -1;
		}
		v = (v << 6) | (s[i] & 0x3F);
	}
	consumed = len;
	return v;
}

extern "C" int MultiByteToWideChar(UINT codePage, DWORD flags, LPCSTR multiByte, int multiByteCount, LPWSTR wideChar, int wideCharCount)
{
	if (!multiByte || wideCharCount < 0 || (wideCharCount && !wideChar))
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	int const n = (multiByteCount < 0) ? static_cast<int>(strlen(multiByte)) + 1 : multiByteCount;
	unsigned char const *const s = reinterpret_cast<unsigned char const *>(multiByte);
	int out = 0;
	bool const utf8 = codePage == CP_UTF8;
	unsigned short const *high = 0;
	if (!utf8 && !tableFor(codePage, high))
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	for (int i = 0; i < n;)
	{
		unsigned int u;
		if (utf8)
		{
			int consumed = 1;
			int const v = decodeUtf8(s + i, n - i, consumed);
			if (v < 0)
			{
				if (flags & MB_ERR_INVALID_CHARS)
				{
					setError(1113);   // ERROR_NO_UNICODE_TRANSLATION
					return 0;
				}
				u = 0xFFFD;
			}
			else
				u = static_cast<unsigned int>(v);
			i += consumed;
		}
		else
			u = static_cast<unsigned int>(sbcsToUnicode(high, s[i++]));
		int const units = (u >= 0x10000) ? 2 : 1;
		if (wideCharCount)
		{
			if (out + units > wideCharCount)
			{
				setError(ERROR_INSUFFICIENT_BUFFER);
				return 0;
			}
			if (units == 2)
			{
				u -= 0x10000;
				wideChar[out]     = static_cast<WCHAR>(0xD800 + (u >> 10));
				wideChar[out + 1] = static_cast<WCHAR>(0xDC00 + (u & 0x3FF));
			}
			else
				wideChar[out] = static_cast<WCHAR>(u);
		}
		out += units;
	}
	return out;
}

extern "C" int WideCharToMultiByte(UINT codePage, DWORD, LPCWSTR wideChar, int wideCharCount, LPSTR multiByte, int multiByteCount, LPCSTR defaultChar, LPBOOL usedDefaultChar)
{
	if (!wideChar || multiByteCount < 0 || (multiByteCount && !multiByte))
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	int n = wideCharCount;
	if (n < 0)
	{
		n = 0;
		while (wideChar[n])
			++n;
		++n;
	}
	bool const utf8 = codePage == CP_UTF8;
	unsigned short const *high = 0;
	if (!utf8 && !tableFor(codePage, high))
		high = acpTable();   // a code page without a table (DBCS) converts with the ACP table, as before W32-20; never fails
	if (usedDefaultChar)
		*usedDefaultChar = FALSE;
	int out = 0;
	for (int i = 0; i < n; ++i)
	{
		unsigned int u = wideChar[i];
		if (u >= 0xD800 && u < 0xDC00 && i + 1 < n && wideChar[i + 1] >= 0xDC00 && wideChar[i + 1] < 0xE000)
		{
			u = 0x10000 + ((u - 0xD800) << 10) + (wideChar[i + 1] - 0xDC00);
			++i;
		}
		unsigned char bytes[4];
		int count = 0;
		if (utf8)
		{
			if (u < 0x80) { bytes[0] = static_cast<unsigned char>(u); count = 1; }
			else if (u < 0x800) { bytes[0] = static_cast<unsigned char>(0xC0 | (u >> 6)); bytes[1] = static_cast<unsigned char>(0x80 | (u & 0x3F)); count = 2; }
			else if (u < 0x10000) { bytes[0] = static_cast<unsigned char>(0xE0 | (u >> 12)); bytes[1] = static_cast<unsigned char>(0x80 | ((u >> 6) & 0x3F)); bytes[2] = static_cast<unsigned char>(0x80 | (u & 0x3F)); count = 3; }
			else { bytes[0] = static_cast<unsigned char>(0xF0 | (u >> 18)); bytes[1] = static_cast<unsigned char>(0x80 | ((u >> 12) & 0x3F)); bytes[2] = static_cast<unsigned char>(0x80 | ((u >> 6) & 0x3F)); bytes[3] = static_cast<unsigned char>(0x80 | (u & 0x3F)); count = 4; }
		}
		else
		{
			int const c = unicodeToSbcs(high, u);
			if (c < 0)
			{
				bytes[0] = static_cast<unsigned char>(defaultChar ? *defaultChar : '?');
				if (usedDefaultChar)
					*usedDefaultChar = TRUE;
			}
			else
				bytes[0] = static_cast<unsigned char>(c);
			count = 1;
		}
		if (multiByteCount)
		{
			if (out + count > multiByteCount)
			{
				setError(ERROR_INSUFFICIENT_BUFFER);
				return 0;
			}
			memcpy(multiByte + out, bytes, static_cast<size_t>(count));
		}
		out += count;
	}
	return out;
}

#if !(defined(__SIZEOF_WCHAR_T__) && __SIZEOF_WCHAR_T__ == 2)   // 32-bit wchar_t only (16-bit: WasmWide.h)
int MultiByteToWideChar(UINT codePage, DWORD flags, LPCSTR multiByte, int multiByteCount, wchar_t *wideChar, int wideCharCount)
{
	if (wideCharCount <= 0 || !wideChar)
		return MultiByteToWideChar(codePage, flags, multiByte, multiByteCount, static_cast<LPWSTR>(0), 0);
	WCHAR stackBuffer[256];
	WCHAR *const buffer = (wideCharCount <= 256) ? stackBuffer : static_cast<WCHAR *>(malloc(sizeof(WCHAR) * static_cast<size_t>(wideCharCount)));
	int const n = MultiByteToWideChar(codePage, flags, multiByte, multiByteCount, buffer, wideCharCount);
	for (int i = 0; i < n; ++i)
		wideChar[i] = static_cast<wchar_t>(buffer[i]);
	if (buffer != stackBuffer)
		free(buffer);
	return n;
}

int WideCharToMultiByte(UINT codePage, DWORD flags, const wchar_t *wideChar, int wideCharCount, LPSTR multiByte, int multiByteCount, LPCSTR defaultChar, LPBOOL usedDefaultChar)
{
	int n = wideCharCount;
	if (n < 0)
	{
		n = 0;
		while (wideChar[n])
			++n;
		++n;
	}
	WCHAR *const buffer = static_cast<WCHAR *>(malloc(sizeof(WCHAR) * static_cast<size_t>(n ? n : 1)));
	for (int i = 0; i < n; ++i)
		buffer[i] = static_cast<WCHAR>(wideChar[i]);
	int const r = WideCharToMultiByte(codePage, flags, buffer, n, multiByte, multiByteCount, defaultChar, usedDefaultChar);
	free(buffer);
	return r;
}

#endif

extern "C" int lstrcmpi(LPCSTR a, LPCSTR b)
{
	int const r = _stricmp(a ? a : "", b ? b : "");
	return r < 0 ? -1 : (r > 0 ? 1 : 0);
}

extern "C" int lstrcmp(LPCSTR a, LPCSTR b)
{
	int const r = strcmp(a ? a : "", b ? b : "");
	return r < 0 ? -1 : (r > 0 ? 1 : 0);
}

#if !(defined(__SIZEOF_WCHAR_T__) && __SIZEOF_WCHAR_T__ == 2)   // 16-bit: WasmWide.cpp
static inline unsigned short foldAscii(unsigned short c)
{
	return (c >= 'A' && c <= 'Z') ? static_cast<unsigned short>(c + ('a' - 'A')) : c;
}

int _wcsicmp(const unsigned short *a, const unsigned short *b)
{
	unsigned short x, y;
	do
	{
		x = foldAscii(*a++);
		y = foldAscii(*b++);
	} while (x && x == y);
	return static_cast<int>(x) - static_cast<int>(y);
}

int _wcsnicmp(const unsigned short *a, const unsigned short *b, size_t count)
{
	if (!count)
		return 0;
	unsigned short x, y;
	do
	{
		x = foldAscii(*a++);
		y = foldAscii(*b++);
	} while (--count && x && x == y);
	return static_cast<int>(x) - static_cast<int>(y);
}
#endif

// ----------------------------------------------------------------------
// FormatMessage: FROM_SYSTEM uses the Windows en-US texts for the codes
// this layer produces; others fail with ERROR_MR_MID_NOT_FOUND (317), as
// Windows does for an unknown id.

namespace
{
	struct SystemMessage { DWORD id; char const *text; };
	SystemMessage const cs_systemMessages[] =
	{
		{ 0,    "The operation completed successfully.\r\n" },
		{ 1,    "Incorrect function.\r\n" },
		{ 2,    "The system cannot find the file specified.\r\n" },
		{ 3,    "The system cannot find the path specified.\r\n" },
		{ 5,    "Access is denied.\r\n" },
		{ 6,    "The handle is invalid.\r\n" },
		{ 8,    "Not enough memory resources are available to process this command.\r\n" },
		{ 18,   "There are no more files.\r\n" },
		{ 50,   "The request is not supported.\r\n" },
		{ 80,   "The file exists.\r\n" },
		{ 87,   "The parameter is incorrect.\r\n" },
		{ 109,  "The pipe has been ended.\r\n" },
		{ 120,  "This function is not supported on this system.\r\n" },
		{ 122,  "The data area passed to a system call is too small.\r\n" },
		{ 123,  "The filename, directory name, or volume label syntax is incorrect.\r\n" },
		{ 126,  "The specified module could not be found.\r\n" },
		{ 127,  "The specified procedure could not be found.\r\n" },
		{ 183,  "Cannot create a file when that file already exists.\r\n" },
		{ 203,  "The system could not find the environment option that was entered.\r\n" },
		{ 259,  "No more data is available.\r\n" },
		{ 1400, "Invalid window handle.\r\n" },
		{ 1460, "This operation returned because the timeout period expired.\r\n" }
	};
}

extern "C" DWORD FormatMessageA(DWORD flags, LPCVOID source, DWORD messageId, DWORD, LPSTR buffer, DWORD size, va_list *)
{
	char const *text = 0;
	if (flags & FORMAT_MESSAGE_FROM_STRING)
		text = static_cast<char const *>(source);
	else if (flags & FORMAT_MESSAGE_FROM_SYSTEM)
	{
		for (size_t i = 0; i < sizeof(cs_systemMessages) / sizeof(cs_systemMessages[0]); ++i)
			if (cs_systemMessages[i].id == messageId)
				text = cs_systemMessages[i].text;
	}
	if (!text)
	{
		setError(317);   // ERROR_MR_MID_NOT_FOUND
		return 0;
	}
	DWORD const length = static_cast<DWORD>(strlen(text));
	if (flags & FORMAT_MESSAGE_ALLOCATE_BUFFER)
	{
		char *const p = static_cast<char *>(LocalAlloc(LMEM_FIXED, length + 1));
		memcpy(p, text, length + 1);
		*reinterpret_cast<char **>(buffer) = p;
		return length;
	}
	if (!buffer || size <= length)
	{
		setError(ERROR_INSUFFICIENT_BUFFER);
		return 0;
	}
	memcpy(buffer, text, length + 1);
	return length;
}

// ======================================================================
// Structured exceptions. A software exception (RaiseException) with no
// __except frame goes to the unhandled-exception filter, as on Windows;
// the debugger thread-naming exception 0x406D1388 names the wasm thread
// and continues (what the client's __except(EXCEPTION_CONTINUE_EXECUTION)
// achieves natively without a debugger). Hardware faults are wasm traps
// and end the module without reaching the filter (NOTES-win32.md).

namespace
{
	LPTOP_LEVEL_EXCEPTION_FILTER s_unhandledExceptionFilter;
}

extern "C" LPTOP_LEVEL_EXCEPTION_FILTER SetUnhandledExceptionFilter(LPTOP_LEVEL_EXCEPTION_FILTER filter)
{
	return __atomic_exchange_n(&s_unhandledExceptionFilter, filter, __ATOMIC_SEQ_CST);
}

extern "C" void RaiseException(DWORD code, DWORD flags, DWORD numberOfArguments, const ULONG_PTR *arguments)
{
	// THREADNAME_INFO is { DWORD dwType; LPCSTR szName; DWORD dwThreadID; DWORD dwFlags; } passed as
	// ULONG_PTRs (Os.cpp:1340-1358). On x64 dwType shares its ULONG_PTR with 4 bytes of uninitialised
	// padding, so only the low 32 bits are the type (a debugger reads the DWORD).
	if (code == 0x406D1388 && numberOfArguments >= 3 && arguments && static_cast<DWORD>(arguments[0]) == 0x1000)
	{
		char const *const name = reinterpret_cast<char const *>(arguments[1]);
		DWORD const id = static_cast<DWORD>(arguments[2]);
		if (name && (id == static_cast<DWORD>(-1) || id == GetCurrentThreadId()))
			emscripten_set_thread_name(pthread_self(), name);
		return;
	}
	EXCEPTION_RECORD record;
	memset(&record, 0, sizeof(record));
	record.ExceptionCode = code;
	record.ExceptionFlags = flags & EXCEPTION_NONCONTINUABLE;
	record.ExceptionAddress = __builtin_return_address(0);
	record.NumberParameters = numberOfArguments > EXCEPTION_MAXIMUM_PARAMETERS ? EXCEPTION_MAXIMUM_PARAMETERS : numberOfArguments;
	for (DWORD i = 0; i < record.NumberParameters; ++i)
		record.ExceptionInformation[i] = arguments[i];
	CONTEXT context;
	memset(&context, 0, sizeof(context));
	EXCEPTION_POINTERS pointers = { &record, &context };
	LPTOP_LEVEL_EXCEPTION_FILTER const filter = __atomic_load_n(&s_unhandledExceptionFilter, __ATOMIC_SEQ_CST);
	LONG const r = filter ? filter(&pointers) : EXCEPTION_CONTINUE_SEARCH;
	if (r == EXCEPTION_CONTINUE_EXECUTION && !(flags & EXCEPTION_NONCONTINUABLE))
		return;
	fprintf(stderr, "[win32] unhandled exception 0x%08lx: process terminated\n", static_cast<unsigned long>(code));
	abort();
}

extern "C" BOOL IsDebuggerPresent()
{
	return FALSE;
}

extern "C" void DebugBreak()
{
	RaiseException(0x80000003UL, 0, 0, 0);   // EXCEPTION_BREAKPOINT
}

// ======================================================================
// Debug output: OutputDebugString goes to the browser console (stderr).

// OutputDebugString hands the text to an attached debugger and returns; it
// never waits for I/O (with none attached the text goes nowhere). The browser
// console is the attached debugger here: emscripten_errn calls console.error
// on the calling thread. stderr would not do: in a pthread every fd_write is
// proxied synchronously to the browser main thread, so each REPORT_LOG line
// would stall the game thread until the page's event loop serviced it.
extern "C" void OutputDebugStringA(LPCSTR outputString)
{
	if (!outputString)
		return;
	size_t length = strlen(outputString);
	if (length && outputString[length - 1] == '\n')
		--length;   // console.error ends the line itself
	if (length)
		emscripten_errn(outputString, length);
}

// ======================================================================
// Additions for the client libraries (2026-12-21)

// SwgClient is a GUI-subsystem program: started without a console or
// redirection it has no standard handles, and GetStdHandle returns NULL.
extern "C" HANDLE GetStdHandle(DWORD stdHandle)
{
	if (stdHandle != STD_INPUT_HANDLE && stdHandle != STD_OUTPUT_HANDLE && stdHandle != STD_ERROR_HANDLE)
	{
		setError(ERROR_INVALID_HANDLE);
		return INVALID_HANDLE_VALUE;
	}
	return 0;
}

extern "C" DWORD GetFileType(HANDLE file)
{
	waitLock();   // the kind is read before a concurrent CloseHandle can release the object
	Object *const o = lookupAny(file);
	int const kind = o ? static_cast<int>(o->kind) : -1;
	waitUnlock();
	if (!o)
		return FILE_TYPE_UNKNOWN;   // lookupAny set ERROR_INVALID_HANDLE
	setError(NO_ERROR);
	switch (kind)
	{
		case OK_file:      return FILE_TYPE_DISK;
		case OK_pipeRead:
		case OK_pipeWrite: return FILE_TYPE_PIPE;
		default:           return FILE_TYPE_UNKNOWN;
	}
}

// OpenFile (16-bit compatible API, as Wine): OF_EXIST opens and closes and
// returns TRUE; OF_DELETE deletes and returns TRUE; otherwise the opened
// file handle as an HFILE. szPathName receives the full Win32 path.
extern "C" HFILE OpenFile(LPCSTR fileName, LPOFSTRUCT ofs, UINT style)
{
	if (!fileName || !ofs)
	{
		setError(ERROR_INVALID_PARAMETER);
		return HFILE_ERROR;
	}
	ofs->cBytes = sizeof(OFSTRUCT);
	ofs->fFixedDisk = 1;
	ofs->nErrCode = 0;
	ofs->Reserved1 = ofs->Reserved2 = 0;
	char full[MAX_PATH];
	if (!GetFullPathNameA(fileName, sizeof(full), full, 0))
	{
		ofs->nErrCode = static_cast<WORD>(GetLastError());
		return HFILE_ERROR;
	}
	strncpy(ofs->szPathName, full, OFS_MAXPATHNAME - 1);
	ofs->szPathName[OFS_MAXPATHNAME - 1] = '\0';
	if (style & OF_PARSE)
		return 0;
	if (style & OF_DELETE)
	{
		if (!DeleteFileA(full)) { ofs->nErrCode = static_cast<WORD>(GetLastError()); return HFILE_ERROR; }
		return TRUE;
	}
	DWORD access = GENERIC_READ;
	if ((style & 3) == OF_WRITE) access = GENERIC_WRITE;
	else if ((style & 3) == OF_READWRITE) access = GENERIC_READ | GENERIC_WRITE;
	DWORD const disposition = (style & OF_CREATE) ? CREATE_ALWAYS : OPEN_EXISTING;
	if ((style & OF_EXIST) && !(style & OF_CREATE))
		access = 0;   // an existence probe holds no data access, so no share mode of another open refuses it (W32-08)
	HANDLE const h = CreateFileA(full, (style & OF_CREATE) ? (access | GENERIC_WRITE) : access, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, disposition, FILE_ATTRIBUTE_NORMAL, 0);
	if (h == INVALID_HANDLE_VALUE)
	{
		ofs->nErrCode = static_cast<WORD>(GetLastError());
		return HFILE_ERROR;
	}
	if (style & OF_EXIST)
	{
		CloseHandle(h);
		return TRUE;
	}
	return static_cast<HFILE>(reinterpret_cast<intptr_t>(h));
}

// ----------------------------------------------------------------------
// Time zone of the browser (Emscripten takes it from the JS Date). The
// transition rules are found by scanning the current year hour by hour and
// written in the Windows "day-in-month" form (wYear 0, wDay = week 1..5).

namespace
{
	void widenName(WCHAR *out, const char *name)
	{
		int i = 0;
		for (; name && name[i] && i < 31; ++i) out[i] = static_cast<WCHAR>(static_cast<unsigned char>(name[i]));
		out[i] = 0;
	}

	void ruleFromLocal(SYSTEMTIME &r, time_t wallSeconds)
	{
		struct tm t;
		gmtime_r(&wallSeconds, &t);
		memset(&r, 0, sizeof(r));
		r.wMonth = static_cast<WORD>(t.tm_mon + 1);
		r.wDayOfWeek = static_cast<WORD>(t.tm_wday);
		static const int days[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
		int dim = days[t.tm_mon];
		int const y = t.tm_year + 1900;
		if (t.tm_mon == 1 && ((y % 4 == 0 && y % 100 != 0) || y % 400 == 0)) dim = 29;
		int week = (t.tm_mday - 1) / 7 + 1;
		if (t.tm_mday + 7 > dim) week = 5;   // the last such weekday of the month
		r.wDay = static_cast<WORD>(week);
		r.wHour = static_cast<WORD>(t.tm_hour);
		r.wMinute = static_cast<WORD>(t.tm_min);
	}
}

extern "C" DWORD GetTimeZoneInformation(LPTIME_ZONE_INFORMATION info)
{
	if (!info)
	{
		setError(ERROR_INVALID_PARAMETER);
		return TIME_ZONE_ID_INVALID;
	}
	memset(info, 0, sizeof(*info));
	tzset();
	time_t const now = time(0);
	struct tm local;
	localtime_r(&now, &local);
	int const year = local.tm_year;

	// standard offset: the smallest gmtoff of the year (DST adds to it)
	struct tm jan = {}; jan.tm_year = year; jan.tm_mday = 1; jan.tm_hour = 12; jan.tm_isdst = -1;
	struct tm jul = jan; jul.tm_mon = 6;
	time_t const tj = mktime(&jan), tl = mktime(&jul);
	struct tm a, b;
	localtime_r(&tj, &a);
	localtime_r(&tl, &b);
	long const standardOffset = a.tm_gmtoff < b.tm_gmtoff ? a.tm_gmtoff : b.tm_gmtoff;
	long const daylightOffset = a.tm_gmtoff < b.tm_gmtoff ? b.tm_gmtoff : a.tm_gmtoff;
	info->Bias = static_cast<LONG>(-standardOffset / 60);
	info->StandardBias = 0;
	widenName(info->StandardName, tzname[0]);
	widenName(info->DaylightName, tzname[1] ? tzname[1] : tzname[0]);
	if (standardOffset == daylightOffset)
		return TIME_ZONE_ID_UNKNOWN;   // no daylight saving time

	info->DaylightBias = static_cast<LONG>(-(daylightOffset - standardOffset) / 60);
	struct tm start = {}; start.tm_year = year; start.tm_mday = 1; start.tm_isdst = -1;
	time_t t = mktime(&start);
	struct tm s;
	localtime_r(&t, &s);
	int previous = s.tm_isdst > 0;
	for (int hour = 1; hour < 24 * 367; ++hour)
	{
		time_t const u = t + static_cast<time_t>(hour) * 3600;
		localtime_r(&u, &s);
		if (s.tm_year != year) break;
		int const dst = s.tm_isdst > 0;
		if (dst == previous) continue;
		if (dst)   // standard -> daylight, as local standard time
			ruleFromLocal(info->DaylightDate, u + standardOffset);
		else       // daylight -> standard, as local daylight time
			ruleFromLocal(info->StandardDate, u + daylightOffset);
		previous = dst;
	}
	return local.tm_isdst > 0 ? TIME_ZONE_ID_DAYLIGHT : TIME_ZONE_ID_STANDARD;
}

// ----------------------------------------------------------------------
// File mappings: read-only. A mapping keeps its own descriptor (it outlives
// the file handle, as on Windows); a view is a private copy of the file
// range taken at MapViewOfFile time (divergence: later writes to the file
// are not seen through an existing view; nothing in the client writes to a
// file it has mapped).

namespace
{
	struct View { void *base; size_t size; };
	View s_views[64];
	pthread_mutex_t s_viewMutex = PTHREAD_MUTEX_INITIALIZER;
}

extern "C" HANDLE CreateFileMappingA(HANDLE file, LPSECURITY_ATTRIBUTES, DWORD protect, DWORD maximumSizeHigh, DWORD maximumSizeLow, LPCSTR name)
{
	if (name)
		fprintf(stderr, "[win32] CreateFileMapping: name \"%s\" ignored (one process)\n", name);
	DWORD const page = protect & 0xFF;
	if (page != PAGE_READONLY && page != PAGE_WRITECOPY)
	{
		fprintf(stderr, "[win32] CreateFileMapping: protection 0x%lx not supported (read-only maps only)\n", static_cast<unsigned long>(protect));
		setError(ERROR_NOT_SUPPORTED);
		return 0;
	}
	if (file == INVALID_HANDLE_VALUE)
	{
		setError(ERROR_NOT_SUPPORTED);   // page-file backed sections are not provided
		return 0;
	}
	Held const held(file, OK_file);
	Object *const f = held.o;
	if (!f || !f->file)
		return 0;
	fflush(f->file);
	struct stat st;
	int const fd = fileno(f->file);
	if (fstat(fd, &st) != 0)
	{
		setError(errorFromErrno(errno));
		return 0;
	}
	unsigned long long size = (static_cast<unsigned long long>(maximumSizeHigh) << 32) | maximumSizeLow;
	if (!size)
	{
		if (!st.st_size) { setError(ERROR_FILE_INVALID); return 0; }
		size = static_cast<unsigned long long>(st.st_size);
	}
	else if (size > static_cast<unsigned long long>(st.st_size))
	{
		setError(ERROR_ACCESS_DENIED);   // a read-only mapping cannot extend the file
		return 0;
	}
	Object *const m = newObject(OK_mapping);   // one reference: the handle (calloc left it at 0)
	m->mapFd = dup(fd);
	m->mapSize = size;
	setError(ERROR_SUCCESS);
	return insertObject(m);
}

extern "C" LPVOID MapViewOfFile(HANDLE mapping, DWORD desiredAccess, DWORD offsetHigh, DWORD offsetLow, SIZE_T bytes)
{
	Held const held(mapping, OK_mapping);
	Object *const m = held.o;
	if (!m)
		return 0;
	if (desiredAccess & FILE_MAP_WRITE)
	{
		setError(ERROR_ACCESS_DENIED);
		return 0;
	}
	unsigned long long const offset = (static_cast<unsigned long long>(offsetHigh) << 32) | offsetLow;
	if (offset % 65536)
	{
		setError(ERROR_MAPPED_ALIGNMENT);   // allocation granularity
		return 0;
	}
	if (offset > m->mapSize || (bytes && offset + bytes > m->mapSize))
	{
		setError(ERROR_ACCESS_DENIED);
		return 0;
	}
	size_t const size = bytes ? bytes : static_cast<size_t>(m->mapSize - offset);
	void *const base = malloc(size ? size : 1);
	if (!base)
	{
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	size_t done = 0;
	while (done < size)
	{
		ssize_t const r = pread(m->mapFd, static_cast<char *>(base) + done, size - done, static_cast<off_t>(offset + done));
		if (r <= 0) break;
		done += static_cast<size_t>(r);
	}
	memset(static_cast<char *>(base) + done, 0, size - done);
	pthread_mutex_lock(&s_viewMutex);
	int slot = -1;
	for (int i = 0; i < 64; ++i)
		if (!s_views[i].base) { slot = i; break; }
	if (slot >= 0)
	{
		s_views[slot].base = base;
		s_views[slot].size = size;
	}
	pthread_mutex_unlock(&s_viewMutex);
	if (slot < 0)
	{
		free(base);
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	setError(ERROR_SUCCESS);
	return base;
}

extern "C" BOOL UnmapViewOfFile(LPCVOID baseAddress)
{
	void *found = 0;
	pthread_mutex_lock(&s_viewMutex);
	for (int i = 0; i < 64; ++i)
		if (s_views[i].base && s_views[i].base == baseAddress)
		{
			found = s_views[i].base;
			s_views[i].base = 0;
			break;
		}
	pthread_mutex_unlock(&s_viewMutex);
	if (!found)
	{
		setError(ERROR_INVALID_ADDRESS);
		return FALSE;
	}
	free(found);
	return TRUE;
}

// ----------------------------------------------------------------------
// The process heap is the C heap (one allocator in the browser).

extern "C" HANDLE GetProcessHeap()
{
	return reinterpret_cast<HANDLE>(0x00500000);
}

extern "C" LPVOID HeapAlloc(HANDLE, DWORD flags, SIZE_T bytes)
{
	void *const p = (flags & HEAP_ZERO_MEMORY) ? calloc(1, bytes ? bytes : 1) : malloc(bytes ? bytes : 1);
	if (!p)
		setError(ERROR_NOT_ENOUGH_MEMORY);
	return p;
}

extern "C" LPVOID HeapReAlloc(HANDLE, DWORD flags, LPVOID memory, SIZE_T bytes)
{
	if (flags & HEAP_REALLOC_IN_PLACE_ONLY)
	{
		if (malloc_usable_size(memory) >= bytes) return memory;
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	size_t const old = malloc_usable_size(memory);
	void *const p = realloc(memory, bytes ? bytes : 1);
	if (!p) { setError(ERROR_NOT_ENOUGH_MEMORY); return 0; }
	if ((flags & HEAP_ZERO_MEMORY) && bytes > old)
		memset(static_cast<char *>(p) + old, 0, bytes - old);
	return p;
}

extern "C" BOOL HeapFree(HANDLE, DWORD, LPVOID memory)
{
	free(memory);
	return TRUE;
}

extern "C" SIZE_T HeapSize(HANDLE, DWORD, LPCVOID memory)
{
	return malloc_usable_size(const_cast<LPVOID>(memory));
}

// ----------------------------------------------------------------------

namespace
{
	UINT copyPath(const char *path, LPSTR buffer, UINT size)
	{
		UINT const n = static_cast<UINT>(strlen(path));
		if (!buffer || size <= n)
			return n + 1;   // too small: the size needed, including the terminator
		memcpy(buffer, path, n + 1);
		return n;
	}
}

extern "C" UINT GetSystemDirectoryA(LPSTR buffer, UINT size)  { return copyPath("C:\\Windows\\system32", buffer, size); }
extern "C" UINT GetWindowsDirectoryA(LPSTR buffer, UINT size) { return copyPath("C:\\Windows", buffer, size); }

// CompareStringA: the strings are converted from CP_ACP and compared by
// code point, with NORM_IGNORECASE folding through towlower-like Unicode
// lower-casing of the Latin-1 range. Divergence: Windows uses linguistic
// sort weights (punctuation and accents ordered differently); equality,
// which is what the client asks, matches for case-only differences.
extern "C" int CompareStringA(LCID, DWORD flags, LPCSTR s1, int n1, LPCSTR s2, int n2)
{
	if (!s1 || !s2)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	if (flags & ~(NORM_IGNORECASE | NORM_IGNORENONSPACE | NORM_IGNORESYMBOLS | NORM_IGNOREKANATYPE | NORM_IGNOREWIDTH | SORT_STRINGSORT))
	{
		setError(ERROR_INVALID_FLAGS);
		return 0;
	}
	if (n1 < 0) n1 = static_cast<int>(strlen(s1));
	if (n2 < 0) n2 = static_cast<int>(strlen(s2));
	int i = 0, j = 0;
	for (;;)
	{
		if (flags & NORM_IGNORESYMBOLS)
		{
			while (i < n1 && !isalnum(static_cast<unsigned char>(s1[i])) && static_cast<unsigned char>(s1[i]) < 0x80) ++i;
			while (j < n2 && !isalnum(static_cast<unsigned char>(s2[j])) && static_cast<unsigned char>(s2[j]) < 0x80) ++j;
		}
		if (i >= n1 || j >= n2) break;
		int a = cp1252ToUnicode(static_cast<unsigned char>(s1[i++]));
		int b = cp1252ToUnicode(static_cast<unsigned char>(s2[j++]));
		if (flags & NORM_IGNORECASE)
		{
			if ((a >= 'A' && a <= 'Z') || (a >= 0xC0 && a <= 0xDE && a != 0xD7)) a += 32;
			if ((b >= 'A' && b <= 'Z') || (b >= 0xC0 && b <= 0xDE && b != 0xD7)) b += 32;
		}
		if (a != b)
			return a < b ? CSTR_LESS_THAN : CSTR_GREATER_THAN;
	}
	int const left1 = n1 - i, left2 = n2 - j;
	setError(ERROR_SUCCESS);
	return left1 == left2 ? CSTR_EQUAL : (left1 < left2 ? CSTR_LESS_THAN : CSTR_GREATER_THAN);
}

// Code page 1252 is single-byte.
extern "C" LPSTR CharNextA(LPCSTR p)
{
	return const_cast<LPSTR>(*p ? p + 1 : p);
}

extern "C" LPSTR CharPrevA(LPCSTR start, LPCSTR p)
{
	return const_cast<LPSTR>(p > start ? p - 1 : start);
}
