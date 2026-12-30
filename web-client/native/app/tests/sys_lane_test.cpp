// sys_lane_test.cpp: code-deficiency rows of the Win32 shim, red/green.
// Exit 0 = pass. Runs under node (run-wasm64.sh) with the fake DOM win32input_dom.js plus a window.screen.
//  W32-01  EnumDisplaySettingsA lists the monitor's modes (every Graphics.cpp resolutionSupported tier the monitor
//          can show: 1280x720 .. 3840x2160 on a 4K screen), not only the canvas size; ChangeDisplaySettingsA accepts
//          a listed mode and refuses an unlisted one (DISP_CHANGE_BADMODE).
//  W32-02  SM_CXSCREEN/SM_CYSCREEN are the monitor (window.screen x devicePixelRatio), not the canvas box; a page
//          without window.screen falls back to the canvas box (win32input_test keeps that path).
//  W32-32  SPI_GETMOUSE answers MouseSpeed 0 while the page delivers OS-adjusted pointer deltas (the OS already
//          applied the player's own "Enhance pointer precision"), so MouseCursor does not accelerate a second time;
//          swg_win32_set_mouse_raw(1) (raw unadjustedMovement delivery) restores the Windows default {6,10,1}.
//  W32-06  WaitForSingleObject(GetCurrentThread()/GetCurrentProcess(), 0) is WAIT_TIMEOUT (a never-signalled
//          pseudo handle, as on Windows), not WAIT_FAILED.
//  W32-04  SetEvent on one event wakes only that event's waiters: seven threads blocked on seven other events
//          see zero wakeups across 200 unrelated signals (swg_win32_wait_wakeups counts waiter wakeups).
//  W32-09  WriteFile data is visible to a second handle and to GetFileSize before CloseHandle (no stdio buffer).
//  W32-08  CreateFileA honours dwShareMode (ERROR_SHARING_VIOLATION) and FILE_FLAG_DELETE_ON_CLOSE.
#include <windows.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#ifndef ERROR_SHARING_VIOLATION
#define ERROR_SHARING_VIOLATION 32L
#endif
#ifndef FILE_FLAG_DELETE_ON_CLOSE
#define FILE_FLAG_DELETE_ON_CLOSE 0x04000000
#endif

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" {
// absent before the SYS-lane fix: weak so the red build links and reports the missing behaviour as a failure
__attribute__((weak)) void swg_win32_set_mouse_raw(int raw);
__attribute__((weak)) unsigned swg_win32_wait_wakeups();
}

extern "C" FARPROC swg_imm32_get_proc(const char *) { return 0; }

static int js(char const *code)
{
	return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code);
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcA(h, m, w, l); }

static void pump()
{
	for (int i = 0; i < 20; ++i)
	{
		MSG msg;
		while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE))
		{
			TranslateMessage(&msg);
			DispatchMessageA(&msg);
		}
		emscripten_thread_sleep(2);
	}
}

static bool listed(int w, int h)
{
	DEVMODEA dm; memset(&dm, 0, sizeof(dm)); dm.dmSize = sizeof(dm);
	for (DWORD i = 0; EnumDisplaySettingsA(NULL, i, &dm); ++i)   // Graphics.cpp resolutionSupported loop
		if (dm.dmPelsWidth == DWORD(w) && dm.dmPelsHeight == DWORD(h) && dm.dmBitsPerPel >= 24)
			return true;
	return false;
}

static void display()
{
	// a 1920x1080 CSS screen at devicePixelRatio 2 (a 4K monitor at 200 %), canvas box 400x300 CSS
	js("window.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040 }; window.devicePixelRatio = 2; window.dispatchEvent(new Event('resize'))");
	pump();
	// W32-02: the monitor, as SetupClientGraphics.cpp screenWidth default and the windowed tier check read it
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 3840 && GetSystemMetrics(SM_CYSCREEN) == 2160);
	MONITORINFO mi; memset(&mi, 0, sizeof(mi)); mi.cbSize = sizeof(mi);
	CHECK(GetMonitorInfoA(MonitorFromWindow(0, 0), &mi) && mi.rcMonitor.right == 3840 && mi.rcMonitor.bottom == 2160);
	// W32-01: every fullscreen tier the 4K monitor can show is listed; the current mode is the monitor's
	CHECK(listed(1280, 720) && listed(1920, 1080) && listed(2560, 1440) && listed(3840, 2160));
	CHECK(!listed(5120, 2880));
	DEVMODEA cur; memset(&cur, 0, sizeof(cur)); cur.dmSize = sizeof(cur);
	CHECK(EnumDisplaySettingsA(NULL, ENUM_CURRENT_SETTINGS, &cur) && cur.dmPelsWidth == 3840 && cur.dmPelsHeight == 2160 && cur.dmBitsPerPel == 32);
	DEVMODEA want; memset(&want, 0, sizeof(want)); want.dmSize = sizeof(want);
	want.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL; want.dmPelsWidth = 1920; want.dmPelsHeight = 1080; want.dmBitsPerPel = 32;
	CHECK(ChangeDisplaySettingsA(&want, CDS_TEST) == DISP_CHANGE_SUCCESSFUL);
	want.dmPelsWidth = 1234; want.dmPelsHeight = 567;
	CHECK(ChangeDisplaySettingsA(&want, CDS_TEST) == DISP_CHANGE_BADMODE);
	// mode indices are dense and end with FALSE (the enumeration terminates)
	DEVMODEA dm; memset(&dm, 0, sizeof(dm)); dm.dmSize = sizeof(dm);
	DWORD n = 0; while (n < 1000 && EnumDisplaySettingsA(NULL, n, &dm)) ++n;
	CHECK(n >= 4 && n < 1000);
	// a 1080p monitor does not list 1440p/2160p
	js("window.screen = { width: 1920, height: 1080 }; window.devicePixelRatio = 1; window.dispatchEvent(new Event('resize'))");
	pump();
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	CHECK(listed(1280, 720) && listed(1920, 1080) && !listed(2560, 1440) && !listed(3840, 2160));
	// no window.screen (old page / fake DOM): the canvas box x dpr, as before
	js("delete window.screen; window.devicePixelRatio = 2; window.dispatchEvent(new Event('resize'))");
	pump();
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 800 && GetSystemMetrics(SM_CYSCREEN) == 600);
}

static void mouseAcceleration()
{
	// SetupClientObject.cpp reads SPI_GETMOUSE into MouseCursor::setAcceleration(speed, t1, t2)
	DWORD m[3] = { 99, 99, 99 };
	CHECK(SystemParametersInfoA(SPI_GETMOUSE, 0, m, 0));
	CHECK(m[2] == 0);   // OS-adjusted deltas: no second acceleration
	CHECK(swg_win32_set_mouse_raw != 0);
	if (swg_win32_set_mouse_raw)
	{
		swg_win32_set_mouse_raw(1);
		CHECK(SystemParametersInfoA(SPI_GETMOUSE, 0, m, 0) && m[0] == 6 && m[1] == 10 && m[2] == 1);
		swg_win32_set_mouse_raw(0);
		CHECK(SystemParametersInfoA(SPI_GETMOUSE, 0, m, 0) && m[2] == 0);
	}
}

static void pseudoHandles()
{
	SetLastError(0);
	CHECK(WaitForSingleObject(GetCurrentThread(), 0) == WAIT_TIMEOUT);
	CHECK(WaitForSingleObject(GetCurrentProcess(), 0) == WAIT_TIMEOUT);
	CHECK(WaitForSingleObject(GetCurrentThread(), 5) == WAIT_TIMEOUT);
	HANDLE const e = CreateEventA(0, TRUE, TRUE, 0);
	HANDLE both[2] = { GetCurrentThread(), e };
	CHECK(WaitForMultipleObjects(2, both, FALSE, 0) == WAIT_OBJECT_0 + 1);
	CloseHandle(e);
}

namespace
{
	HANDLE s_events[8];
	HANDLE s_ready;
	DWORD WINAPI waiter(LPVOID p)
	{
		int const i = static_cast<int>(reinterpret_cast<intptr_t>(p));
		ReleaseSemaphore(s_ready, 1, 0);
		return WaitForSingleObject(s_events[i], INFINITE);
	}
}

static void targetedWake()
{
	for (int i = 0; i < 8; ++i)
		s_events[i] = CreateEventA(0, FALSE, FALSE, 0);
	s_ready = CreateSemaphoreA(0, 0, 16, 0);
	HANDLE threads[7];
	for (int i = 1; i < 8; ++i)
		threads[i - 1] = CreateThread(0, 0, waiter, reinterpret_cast<LPVOID>(static_cast<intptr_t>(i)), 0, 0);
	for (int i = 0; i < 7; ++i)
		CHECK(WaitForSingleObject(s_ready, 5000) == WAIT_OBJECT_0);
	Sleep(50);   // all seven are blocked in WaitForSingleObject
	CHECK(swg_win32_wait_wakeups != 0);
	unsigned const before = swg_win32_wait_wakeups ? swg_win32_wait_wakeups() : 0;
	for (int k = 0; k < 200; ++k)
	{
		SetEvent(s_events[0]);   // nobody waits on event 0
		ResetEvent(s_events[0]);
	}
	Sleep(20);
	unsigned const after = swg_win32_wait_wakeups ? swg_win32_wait_wakeups() : 0;
	CHECK(swg_win32_wait_wakeups && after - before == 0);
	for (int i = 1; i < 8; ++i)
		SetEvent(s_events[i]);
	CHECK(WaitForMultipleObjects(7, threads, TRUE, 5000) == WAIT_OBJECT_0);
	unsigned const released = swg_win32_wait_wakeups ? swg_win32_wait_wakeups() : 0;
	CHECK(swg_win32_wait_wakeups && released - after >= 7 && released - after <= 14);
	for (int i = 0; i < 7; ++i)
	{
		DWORD code = 99; GetExitCodeThread(threads[i], &code);
		CHECK(code == WAIT_OBJECT_0);
		CloseHandle(threads[i]);
	}
	for (int i = 0; i < 8; ++i)
		CloseHandle(s_events[i]);
	CloseHandle(s_ready);
}

static void files()
{
	CreateDirectoryA("syslane", 0);
	// W32-09: written bytes are in the file on return
	HANDLE const w = CreateFileA("syslane\\a.bin", GENERIC_WRITE, FILE_SHARE_READ, 0, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(w != INVALID_HANDLE_VALUE);
	DWORD n = 0;
	CHECK(WriteFile(w, "0123456789", 10, &n, 0) && n == 10);
	struct stat st; CHECK(stat("syslane/a.bin", &st) == 0 && st.st_size == 10);
	HANDLE const r = CreateFileA("syslane\\a.bin", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(r != INVALID_HANDLE_VALUE);
	char buf[16] = { 0 };
	CHECK(ReadFile(r, buf, sizeof(buf), &n, 0) && n == 10 && memcmp(buf, "0123456789", 10) == 0);
	CHECK(GetFileSize(r, 0) == 10);
	CloseHandle(r);

	// W32-08: the writer shares read only: a second writer is refused, a reader is allowed
	SetLastError(0);
	HANDLE const w2 = CreateFileA("syslane\\a.bin", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(w2 == INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION);
	if (w2 != INVALID_HANDLE_VALUE) CloseHandle(w2);
	// a reader that does not share write cannot open while a writer exists
	HANDLE const r2 = CreateFileA("syslane\\a.bin", GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(r2 == INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION);
	if (r2 != INVALID_HANDLE_VALUE) CloseHandle(r2);
	CloseHandle(w);
	// BitStream.cpp:184: GENERIC_READ, share 0 -> exclusive; any second open fails until it is closed
	HANDLE const x = CreateFileA("syslane\\a.bin", GENERIC_READ, 0, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(x != INVALID_HANDLE_VALUE);
	HANDLE const y = CreateFileA("syslane\\a.bin", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(y == INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION);
	if (y != INVALID_HANDLE_VALUE) CloseHandle(y);
	CloseHandle(x);
	HANDLE const z = CreateFileA("syslane\\A.BIN", GENERIC_READ, 0, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);   // case-insensitive name, same file
	CHECK(z != INVALID_HANDLE_VALUE);
	HANDLE const z2 = CreateFileA("syslane\\a.bin", GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(z2 == INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION);
	CloseHandle(z);
	// after every handle is closed the file opens again
	HANDLE const again = CreateFileA("syslane\\a.bin", GENERIC_READ, 0, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(again != INVALID_HANDLE_VALUE);
	CloseHandle(again);

	// FILE_FLAG_DELETE_ON_CLOSE removes the file at the last close
	HANDLE const t = CreateFileA("syslane\\tmp.bin", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_DELETE, 0, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, 0);
	CHECK(t != INVALID_HANDLE_VALUE);
	CHECK(WriteFile(t, "x", 1, &n, 0) && n == 1);
	CHECK(GetFileAttributesA("syslane\\tmp.bin") != INVALID_FILE_ATTRIBUTES);
	CloseHandle(t);
	CHECK(GetFileAttributesA("syslane\\tmp.bin") == INVALID_FILE_ATTRIBUTES);
	DeleteFileA("syslane\\a.bin");
}

int main()
{
	char load[1024];
	char const *const file = __FILE__;
	char const *const slash = strrchr(file, '/');
	snprintf(load, sizeof(load), "(0, eval)(require('fs').readFileSync('%.*s/win32input_dom.js', 'utf8')), 1",
	         static_cast<int>(slash ? slash - file : 1), slash ? file : ".");
	js(load);

	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "SysLane";
	CHECK(RegisterClassExA(&wc) != 0);
	HWND const hwnd = CreateWindowExA(0, "SysLane", "sys", WS_POPUP, 0, 0, 800, 600, 0, 0, 0, 0);
	CHECK(hwnd != 0);
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	pump();

	display();
	mouseAcceleration();
	pseudoHandles();
	targetedWake();
	files();

	printf("sys_lane_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
