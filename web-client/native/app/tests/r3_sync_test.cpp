// r3_sync_test: the native win32 sharedSynchronization, PerThreadData, ArchiveMutex and
// RegexServices TUs (compiled unchanged over the Win32 emulation by platform forwarders) behave as on Windows.
//  1. Mutex / RecursiveMutex / ArchiveMutex: CRITICAL_SECTION semantics: owner re-enters; another thread blocks.
//  2. Semaphore: Win32 semaphore: count bounded by the maximum; a release that would exceed it fails as a whole
//     (ReleaseSemaphore returns FALSE, count unchanged); timed wait times out.
//  3. Gate: manual-reset event: open wakes every waiter and stays open; close blocks again.
//  4. ConditionVariable (native Semaphore(max 1) + count): signal wakes one waiter; signal with no waiter is lost.
//  5. PerThreadData: TLS installed on the main thread (file-streamer gate present), not on a raw CreateThread thread.
//  6. RegexServices: PCRE memory is MemoryManager memory (allocation count +1 / -1).
//  8. OsNewDel: operator new/new[]/delete/delete[] and new(MM_notALeak) route to MemoryManager (count +1/-1), and
//     the MemoryManager object outlives every static (init_priority(101) for native #pragma init_seg(compiler)).
//  9. OsMemory (native win32 TU over VirtualAlloc/VirtualFree): blocks are 64 KiB aligned and zero-filled;
//     reserve+commit at the reserved address works; free releases; MemoryManager's system blocks come from it.
//  7. ByteOrder: ntohl/htonl/ntohs/htons byte-swap like native's bswap (no wasm TU; musl's functions).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedFoundation/PerThreadData.h"
#include "sharedFoundation/ByteOrder.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedSynchronization/Mutex.h"
#include "sharedSynchronization/RecursiveMutex.h"
#include "sharedSynchronization/Semaphore.h"
#include "sharedSynchronization/Gate.h"
#include "sharedSynchronization/ConditionVariable.h"
#include "sharedMemoryManager/MemoryManager.h"
#include "sharedRegex/RegexServices.h"
#include "Archive/ArchiveMutex.h"
#include "sharedMemoryManager/OsMemory.h"
#include <stdint.h>
#include <arpa/inet.h>
#include <stdio.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static volatile int s_flag;
static void setFlag(int v) { __atomic_store_n(&s_flag, v, __ATOMIC_SEQ_CST); }
static int flag() { return __atomic_load_n(&s_flag, __ATOMIC_SEQ_CST); }

template <class L> struct Locker { static DWORD WINAPI run(LPVOID p) { L *l = static_cast<L *>(p); l->enter(); setFlag(1); l->leave(); return 0; } };

template <class L> static void lockTest(L &l)
{
	setFlag(0);
	l.enter(); l.enter();                       // owner re-enters (recursive)
	HANDLE h = CreateThread(0, 0, Locker<L>::run, &l, 0, 0);
	Sleep(60);
	CHECK(flag() == 0);                         // other thread blocked
	l.leave();
	Sleep(30);
	CHECK(flag() == 0);                         // still held once
	l.leave();
	CHECK(WaitForSingleObject(h, 5000) == WAIT_OBJECT_0);
	CHECK(flag() == 1);
	CloseHandle(h);
}

static Gate *s_gate; static int s_woken;
static DWORD WINAPI gateWaiter(LPVOID) { s_gate->wait(); __atomic_add_fetch(&s_woken, 1, __ATOMIC_SEQ_CST); return 0; }
static Mutex *s_cvMutex; static ConditionVariable *s_cv;
static DWORD WINAPI cvWaiter(LPVOID) { s_cvMutex->enter(); setFlag(2); s_cv->wait(); setFlag(3); s_cvMutex->leave(); return 0; }
static volatile int s_tlsInstalled = -1;
static DWORD WINAPI tlsProbe(LPVOID) { s_tlsInstalled = PerThreadData::isThreadInstalled() ? 1 : 0; return 0; }

static unsigned elapsedMs(void (*f)(Semaphore &), Semaphore &s)
{
	LARGE_INTEGER a, b, q; QueryPerformanceFrequency(&q); QueryPerformanceCounter(&a); f(s); QueryPerformanceCounter(&b);
	return static_cast<unsigned>((b.QuadPart - a.QuadPart) * 1000 / q.QuadPart);
}
static void wait30(Semaphore &s) { s.wait(100); }   // 100 ms timeout

int main()
{
	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
	SetupSharedFoundation::install(data);

	// 1
	{ Mutex m; lockTest(m); }
	{ RecursiveMutex m; lockTest(m); }
	{ Archive::ArchiveMutex m; lockTest(m); }
	// 2
	{
		Semaphore s(2, 0);
		s.signal(1); s.signal(1); s.signal(1);       // third exceeds max 2: fails, count stays 2
		CHECK(elapsedMs(wait30, s) < 50);
		CHECK(elapsedMs(wait30, s) < 50);
		CHECK(elapsedMs(wait30, s) >= 90);           // empty: times out
		s.signal(3);                                 // 3 > max: whole release fails
		CHECK(elapsedMs(wait30, s) >= 90);
		s.signal(2);
		CHECK(elapsedMs(wait30, s) < 50);
	}
	// 3
	{
		Gate g(false); s_gate = &g; s_woken = 0;
		HANDLE a = CreateThread(0, 0, gateWaiter, 0, 0, 0), b = CreateThread(0, 0, gateWaiter, 0, 0, 0);
		Sleep(60);
		CHECK(__atomic_load_n(&s_woken, __ATOMIC_SEQ_CST) == 0);
		g.open();
		CHECK(WaitForSingleObject(a, 5000) == WAIT_OBJECT_0 && WaitForSingleObject(b, 5000) == WAIT_OBJECT_0);
		CHECK(s_woken == 2);
		g.wait(); g.wait();                          // stays open (manual reset)
		g.close();
		HANDLE c = CreateThread(0, 0, gateWaiter, 0, 0, 0);
		Sleep(60);
		CHECK(s_woken == 2);
		g.open();
		CHECK(WaitForSingleObject(c, 5000) == WAIT_OBJECT_0 && s_woken == 3);
		CloseHandle(a); CloseHandle(b); CloseHandle(c);
	}
	// 4
	{
		Mutex m; ConditionVariable cv(m); s_cvMutex = &m; s_cv = &cv; setFlag(0);
		m.enter(); cv.signal(); m.leave();           // no waiter: lost
		HANDLE h = CreateThread(0, 0, cvWaiter, 0, 0, 0);
		while (flag() != 2) Sleep(1);
		Sleep(30);
		CHECK(flag() == 2);
		m.enter(); cv.signal(); m.leave();
		CHECK(WaitForSingleObject(h, 5000) == WAIT_OBJECT_0);
		CHECK(flag() == 3);
		CloseHandle(h);
	}
	// 5
	CHECK(PerThreadData::isThreadInstalled());
	CHECK(PerThreadData::getFileStreamerReadGate() != 0);
	{
		HANDLE h = CreateThread(0, 0, tlsProbe, 0, 0, 0);
		WaitForSingleObject(h, 5000); CloseHandle(h);
		CHECK(s_tlsInstalled == 0);
	}
	// 6
	{
		int const n0 = MemoryManager::getCurrentNumberOfAllocations();
		void *p = RegexServices::allocateMemory(100);
		CHECK(p != 0 && MemoryManager::getCurrentNumberOfAllocations() == n0 + 1);
		RegexServices::freeMemory(p);
		CHECK(MemoryManager::getCurrentNumberOfAllocations() == n0);
	}
	// 7
	CHECK(ntohl(0x11223344u) == 0x44332211u && htonl(0x44332211u) == 0x11223344u);
	CHECK(ntohs(static_cast<unsigned short>(0x1122)) == 0x2211 && htons(static_cast<unsigned short>(0x2211)) == 0x1122);
	CHECK(sizeof(ntohl(0u)) == 4);

	// 8
	{
		int const n0 = MemoryManager::getCurrentNumberOfAllocations();
		int *volatile a = new int(5); char *volatile b = new char[33]; void *volatile c = operator new(16, MM_notALeak);
		int const n1 = MemoryManager::getCurrentNumberOfAllocations();
		fprintf(stderr, "OsNewDel: +%d allocations\n", n1 - n0);
		CHECK(n1 == n0 + 3);
		delete a; delete [] b; operator delete(c);
		CHECK(MemoryManager::getCurrentNumberOfAllocations() == n0);
	}

	// 9
	{
		size_t const n = 3 * 65536 + 100;
		unsigned char *a = static_cast<unsigned char *>(OsMemory::commit(0, n));
		CHECK(a != 0 && (reinterpret_cast<uintptr_t>(a) & 0xffff) == 0);
		bool zero = a != 0;
		for (size_t i = 0; zero && i < n; ++i) zero = a[i] == 0;
		CHECK(zero);
		if (a) { a[0] = 1; a[n - 1] = 2; }
		CHECK(OsMemory::free(a, n));
		unsigned char *r = static_cast<unsigned char *>(OsMemory::reserve(1 << 20));
		CHECK(r != 0 && (reinterpret_cast<uintptr_t>(r) & 0xffff) == 0);
		unsigned char *c = static_cast<unsigned char *>(OsMemory::commit(r, 8192));
		CHECK(c == r && c[0] == 0 && c[8191] == 0);
		CHECK(OsMemory::free(r, 1 << 20));
		CHECK(!OsMemory::protect(r, 4096, false));   // no caller; fails cleanly, no fault
		int const mb0 = MemoryManager::getSystemMemoryAllocatedMegabytes();
		void *big = MemoryManager::allocate(48 * 1024 * 1024, 0, false, false);
		int const mb1 = MemoryManager::getSystemMemoryAllocatedMegabytes();
		fprintf(stderr, "OsMemory: system MB %d -> %d\n", mb0, mb1);
		CHECK(big != 0 && mb1 > mb0);
		MemoryManager::free(big, false);
	}

	SetupSharedFoundation::remove();
	fprintf(stderr, "r3_sync_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
