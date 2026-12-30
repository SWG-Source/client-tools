// rt_sys2_test.cpp: red/green proofs for the red-team review rows in the
// SYS2 files (logs/code-deficiency/ALL.tsv):
//  RT-05-01  a wait keeps its objects: CloseHandle of a handle another thread waits on must not free the object
//            under the wait. Red: the freed object's memory is reused by the next CreateEvent, the waiter wakes on
//            (and consumes) that unrelated event. Native: the wait holds a reference; it times out, the new event
//            stays signalled. Same for the sync/thread calls (SetEvent ... GetExitCodeThread), which now hold the
//            object for the call.
//  RT-38(1)  MessageBoxA returns when the page side throws (a page-replaced or failing SWGWIN32.messageBox)
//            instead of waiting forever for an answer that never comes. Red: the caller hangs.
//  RT-06-01  Get/SetWindowLongPtrA and Get/SetClassLongPtrA carry the full 64-bit LONG_PTR / ULONG_PTR on wasm64.
#include <windows.h>
#include <emscripten.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

// flags.sh wraps fflush since 23:20 (FILES lane); a set built before that has no __wrap_fflush: weak pass-through
extern "C" int __real_fflush(FILE *);
extern "C" __attribute__((weak)) int __wrap_fflush(FILE *f) { return __real_fflush(f); }

extern "C" FARPROC swg_imm32_get_proc(const char *) { return 0; }

static int js(char const *code)
{
	return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code);
}

static volatile int s_boxResult = -1;
static void *boxCaller(void *)
{
	s_boxResult = MessageBoxA(0, "text", "caption", MB_YESNO);
	return 0;
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcA(h, m, w, l); }

static HANDLE s_waitOn;
static volatile DWORD s_waitResult = 0xffffffff;
static void *waiter(void *)
{
	s_waitResult = WaitForSingleObject(s_waitOn, 400);
	return 0;
}

static void closeDuringWait()
{
	// RT-05-01: thread waits on the only handle of an auto-reset event; the handle is closed under the wait and a
	// new signalled event is created (the allocator hands it the freed object's memory) and set.
	int reused = 0, consumed = 0;
	for (int round = 0; round < 4; ++round)
	{
		s_waitOn = CreateEventA(0, FALSE, FALSE, 0);
		s_waitResult = 0xffffffff;
		pthread_t t;
		pthread_create(&t, 0, waiter, 0);
		usleep(60 * 1000);
		CHECK(CloseHandle(s_waitOn));
		HANDLE const other = CreateEventA(0, FALSE, FALSE, 0);
		SetEvent(other);
		pthread_join(t, 0);
		if (s_waitResult == WAIT_OBJECT_0) ++reused;
		if (WaitForSingleObject(other, 0) != WAIT_OBJECT_0) ++consumed;
		CloseHandle(other);
	}
	printf("close during wait: woke on another object %d/4, consumed its signal %d/4\n", reused, consumed);
	CHECK(reused == 0);
	CHECK(consumed == 0);
	CHECK(s_waitResult == WAIT_TIMEOUT);
}

static volatile int s_stop;
static HANDLE volatile s_churn;
static void *churner(void *)
{
	// sync calls racing CloseHandle; with the object held per call they never touch freed memory
	while (!s_stop)
	{
		HANDLE const h = s_churn;
		SetEvent(h); ResetEvent(h); PulseEvent(h);
		ReleaseSemaphore(h, 1, 0); ReleaseMutex(h);
	}
	return 0;
}

static void churn()
{
	pthread_t t;
	pthread_create(&t, 0, churner, 0);
	for (int i = 0; i < 3000; ++i)
	{
		HANDLE const h = CreateEventA(0, TRUE, FALSE, 0);
		s_churn = h;
		CloseHandle(h);
	}
	s_stop = 1;
	pthread_join(t, 0);
	CHECK(true);
}

int main()
{
	closeDuringWait();
	churn();

	// RT-38(1)
	CHECK(js("SWGWIN32.messageBox = function() { throw new Error('page side failed'); }, 1") == 1);
	pthread_t box;
	pthread_attr_t detached;
	pthread_attr_init(&detached);
	pthread_attr_setdetachstate(&detached, PTHREAD_CREATE_DETACHED);
	pthread_create(&box, &detached, boxCaller, 0);
	for (int t = 0; t < 1500 && s_boxResult < 0; t += 10)
		usleep(10 * 1000);
	printf("MessageBoxA with a throwing page side returned %d\n", s_boxResult);
	CHECK(s_boxResult == IDNO);   // no answer: the last button, as the other failure paths

	// RT-06-01
	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "RtSys2";
	CHECK(RegisterClassExA(&wc) != 0);
	HWND const hwnd = CreateWindowExA(0, "RtSys2", "rt", WS_POPUP, 0, 0, 64, 64, 0, 0, 0, 0);
	CHECK(hwnd != 0);
	LONG_PTR const big = static_cast<LONG_PTR>(0x123456789abcLL);
	LONG_PTR const big2 = static_cast<LONG_PTR>(-0x76543210fedcLL);
	SetWindowLongPtrA(hwnd, GWLP_USERDATA, big);
	CHECK(GetWindowLongPtrA(hwnd, GWLP_USERDATA) == big);
	CHECK(SetWindowLongPtrA(hwnd, GWLP_USERDATA, big2) == big);
	CHECK(GetWindowLongPtr(hwnd, GWLP_USERDATA) == big2);
	CHECK(GetWindowLongA(hwnd, GWL_USERDATA) == static_cast<LONG>(big2));   // the 32-bit call truncates, as Win64
	ULONG_PTR const cursor = static_cast<ULONG_PTR>(0xfedcba9876ULL);
	SetClassLongPtr(hwnd, GCLP_HCURSOR, static_cast<LONG_PTR>(cursor));
	CHECK(GetClassLongPtr(hwnd, GCLP_HCURSOR) == cursor);
	CHECK(SetClassLongPtr(hwnd, GCLP_HCURSOR, 0) == cursor);
	CHECK(GetClassLongPtr(hwnd, GCLP_HCURSOR) == 0);
	DestroyWindow(hwnd);

	printf("rt_sys2_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
