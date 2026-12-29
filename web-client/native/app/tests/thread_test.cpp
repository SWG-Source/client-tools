// Thread handle and FileStreamerThread lifecycle over the Win32 emulation
//. Exit 0 = pass. Runs under node.
//  1. Win32 handle rules: a thread handle is waited on, then closed once; a second
//     CloseHandle fails with ERROR_INVALID_HANDLE; waits on finished threads succeed
//     immediately; GetExitCodeThread reports the exit code.
//  2. sharedThread Thread (win32 Thread.cpp): start/wait/done, handle released
//     once when the last reference goes (the thread's own kill() deref + the owner's).
//  3. FileStreamerThread started and stopped twice through the native install/remove
//     order (SetupSharedFoundation + SetupSharedFile, ExitChain on remove).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFile/SetupSharedFile.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedThread/RunThread.h"
#include "sharedThread/ThreadHandle.h"

#include <string>
#include <stdio.h>

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static volatile int s_ran;

static DWORD WINAPI worker(LPVOID p)
{
	__atomic_add_fetch(&s_ran, 1, __ATOMIC_SEQ_CST);
	Sleep(20);
	return static_cast<DWORD>(reinterpret_cast<uintptr_t>(p));
}

static void quickThread()
{
	__atomic_add_fetch(&s_ran, 1, __ATOMIC_SEQ_CST);
	Sleep(10);
}

int main()
{
	// ---------------------------------------------------------------- 1
	DWORD id = 0;
	HANDLE h = CreateThread(0, 0, worker, reinterpret_cast<LPVOID>(42), 0, &id);
	CHECK(h != 0 && id != 0);
	DWORD code = 0;
	CHECK(GetExitCodeThread(h, &code) && (code == STILL_ACTIVE || code == 42));
	CHECK(WaitForSingleObject(h, INFINITE) == WAIT_OBJECT_0);
	CHECK(WaitForSingleObject(h, 0) == WAIT_OBJECT_0);          // stays signaled
	CHECK(GetExitCodeThread(h, &code) && code == 42);
	CHECK(CloseHandle(h) == TRUE);
	SetLastError(0);
	CHECK(CloseHandle(h) == FALSE && GetLastError() == ERROR_INVALID_HANDLE);
	SetLastError(0);
	CHECK(WaitForSingleObject(h, 0) == WAIT_FAILED && GetLastError() == ERROR_INVALID_HANDLE);

	// close before the thread ends: the thread still runs to completion
	h = CreateThread(0, 0, worker, reinterpret_cast<LPVOID>(7), 0, 0);
	CHECK(CloseHandle(h) == TRUE);
	Sleep(60);
	CHECK(s_ran == 2);

	// duplicate a thread handle: both handles wait, each closes once
	h = CreateThread(0, 0, worker, reinterpret_cast<LPVOID>(9), CREATE_SUSPENDED, 0);
	HANDLE d = 0;
	CHECK(DuplicateHandle(GetCurrentProcess(), h, GetCurrentProcess(), &d, 0, FALSE, DUPLICATE_SAME_ACCESS));
	CHECK(WaitForSingleObject(d, 30) == WAIT_TIMEOUT);           // suspended
	CHECK(ResumeThread(h) == 1);
	CHECK(WaitForSingleObject(d, INFINITE) == WAIT_OBJECT_0);
	CHECK(CloseHandle(h) && CloseHandle(d));
	CHECK(!CloseHandle(d) && GetLastError() == ERROR_INVALID_HANDLE);

	// ---------------------------------------------------------------- 2 + 3
	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	for (int cycle = 0; cycle < 2; ++cycle)
	{
		SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
		SetupSharedFoundation::install(data);
		SetupSharedFile::install(true);          // FileStreamer + FileStreamerThread ("File")
		fprintf(stderr, "cycle %d: FileStreamerThread installed\n", cycle);

		int const before = s_ran;
		{
			TypedThreadHandle<FuncPtrThreadZero> t = runNamedThread(std::string("quick"), quickThread);
			t->wait();
			CHECK(t->done());
		}                                         // last reference: Thread deleted, handle closed once
		CHECK(s_ran == before + 1);

		SetupSharedFoundation::remove();          // ExitChain: FileStreamerThread::remove waits for the thread
		fprintf(stderr, "cycle %d: FileStreamerThread removed\n", cycle);
	}

	fprintf(stderr, "thread_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
