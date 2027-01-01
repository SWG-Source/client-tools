// sys2_lane_test.cpp: code-deficiency rows of the Win32 shim, red/green.
// Built by sys2_lane_test.sh against the tree's own Win32User.cpp, Win32Kernel.cpp, Win32Registry.cpp and
// library_swg_win32.js, with the fake DOM win32input_dom.js. Exit 0 = pass.
//  W32-05  a timed wait ends on the first clock interrupt at or after its due time (as Sleep), not mid-period
//  W32-10  a drive letter the page mounted at /drive_x resolves (D:\ -> /drive_d); an unmounted letter still fails
//  W32-11  an exact-case path costs one lstat, not one per component
//  W32-21  MachineGuid is the origin's one value (localStorage "swg.machineGuid"), not a per-profile random
//  W32-23  GetKeyboardLayoutName is read once per layout change (WM_INPUTLANGCHANGE), not proxied every call
//  W32-34  a browser-window resize burst arrives as one WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE pair
//  W32-35  the pointer leaving the canvas posts WM_NCMOUSEMOVE and a WM_SETCURSOR outside the client area
//  W32-36  MessageBox offers every native button set: YESNOCANCEL / ABORTRETRYIGNORE third buttons, icon, dialog
//  W32-38  a game thread that finds the user32 lock held sleeps on it (futex) instead of spinning
#include <windows.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" {
// absent before the SYS2 fix: weak, so the red build links and reports the missing behaviour as a failure
__attribute__((weak)) unsigned swg_win32_user_lock_sleeps();
__attribute__((weak)) void swg_win32_user_lock_hold(unsigned milliseconds);
int __real_lstat(const char *path, struct stat *st);
}

static volatile int s_lstats;
extern "C" int __wrap_lstat(const char *path, struct stat *st)
{
	__atomic_fetch_add(&s_lstats, 1, __ATOMIC_SEQ_CST);
	return __real_lstat(path, st);
}

// flags.sh wraps fflush since 23:20 (FILES lane); a set built before that has no __wrap_fflush: weak pass-through
extern "C" int __real_fflush(FILE *);
extern "C" __attribute__((weak)) int __wrap_fflush(FILE *f) { return __real_fflush(f); }

extern "C" FARPROC swg_imm32_get_proc(const char *) { return 0; }

static int js(char const *code)
{
	return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code);
}

static HWND s_hwnd;
static int s_enterSize, s_exitSize, s_ncMove, s_setCursorOutside;
static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l)
{
	if (m == WM_ENTERSIZEMOVE) ++s_enterSize;
	if (m == WM_EXITSIZEMOVE) ++s_exitSize;
	if (m == WM_NCMOUSEMOVE) ++s_ncMove;
	if (m == WM_SETCURSOR && LOWORD(l) != HTCLIENT && HIWORD(l) == WM_NCMOUSEMOVE) ++s_setCursorOutside;
	return DefWindowProcA(h, m, w, l);
}

static void pump(int rounds = 20)
{
	for (int i = 0; i < rounds; ++i)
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

static unsigned long long usNow()
{
	LARGE_INTEGER c;
	QueryPerformanceCounter(&c);
	return static_cast<unsigned long long>(c.QuadPart) / 10ULL;   // QPC is 100 ns since boot, the interrupt clock's base
}

static void timedWaits()
{
	HANDLE const e = CreateEventA(0, TRUE, FALSE, 0);
	int early = 0;
	for (int i = 0; i < 6; ++i)
	{
		unsigned long long const start = usNow();
		CHECK(WaitForSingleObject(e, 1) == WAIT_TIMEOUT);
		unsigned long long const end = usNow();
		unsigned long long const wake = (start + 1000ULL + 15624ULL) / 15625ULL * 15625ULL;   // default 64 Hz period
		if (end + 200ULL < wake)
			++early;
	}
	CHECK(early == 0);
	// a finer period (timeBeginPeriod 1) gives 1 ms granularity again
	timeBeginPeriod(1);
	unsigned long long const start = usNow();
	CHECK(WaitForSingleObject(e, 3) == WAIT_TIMEOUT);
	CHECK(usNow() - start < 12000ULL);
	timeEndPeriod(1);
	CloseHandle(e);
}

static void drives()
{
	mkdir("/drive_d", 0777);
	HANDLE h = CreateFileA("D:\\sys2.txt", GENERIC_WRITE, 0, 0, CREATE_ALWAYS, 0, 0);
	CHECK(h != INVALID_HANDLE_VALUE);
	DWORD n = 0;
	if (h != INVALID_HANDLE_VALUE)
	{
		WriteFile(h, "dd", 2, &n, 0);
		CloseHandle(h);
	}
	struct stat st;
	CHECK(stat("/drive_d/sys2.txt", &st) == 0 && st.st_size == 2);
	CHECK(GetFileAttributesA("d:\\SYS2.TXT") != INVALID_FILE_ATTRIBUTES);
	CHECK(GetFileAttributesA("Q:\\sys2.txt") == INVALID_FILE_ATTRIBUTES);   // no /drive_q: not a drive
	char cwd[MAX_PATH];
	GetCurrentDirectoryA(sizeof(cwd), cwd);
	CHECK(SetCurrentDirectoryA("D:\\"));
	char now[MAX_PATH] = "";
	GetCurrentDirectoryA(sizeof(now), now);
	CHECK(now[0] == 'D' && now[1] == ':');
	SetCurrentDirectoryA(cwd);
	DeleteFileA("D:\\sys2.txt");
}

static void pathCost()
{
	mkdir("/sys2", 0777); mkdir("/sys2/a", 0777); mkdir("/sys2/a/b", 0777); mkdir("/sys2/a/b/c", 0777); mkdir("/sys2/a/b/c/d", 0777);
	FILE *f = fopen("/sys2/a/b/c/d/e.txt", "w");
	if (f) fclose(f);
	int const before = __atomic_load_n(&s_lstats, __ATOMIC_SEQ_CST);
	CHECK(GetFileAttributesA("Z:\\sys2\\a\\b\\c\\d\\e.txt") != INVALID_FILE_ATTRIBUTES);
	int const cost = __atomic_load_n(&s_lstats, __ATOMIC_SEQ_CST) - before;
	CHECK(cost <= 1);
	// a case miss still resolves (component walk)
	CHECK(GetFileAttributesA("Z:\\SYS2\\A\\b\\C\\d\\E.TXT") != INVALID_FILE_ATTRIBUTES);
}

static void machineGuid()
{
	HKEY k = 0;
	char value[64] = "";
	DWORD type = 0, size = sizeof(value);
	CHECK(RegOpenKeyExA(HKEY_LOCAL_MACHINE, "SOFTWARE\\Microsoft\\Cryptography", 0, KEY_READ, &k) == ERROR_SUCCESS);
	if (k)
	{
		CHECK(RegQueryValueExA(k, "MachineGuid", 0, &type, reinterpret_cast<BYTE *>(value), &size) == ERROR_SUCCESS && type == REG_SZ);
		RegCloseKey(k);
	}
	CHECK(js("globalThis.localStorage.getItem('swg.machineGuid') === '0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d'"));
	CHECK(strcmp(value, "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d") == 0);
}

static void layoutName()
{
	char name[KL_NAMELENGTH] = "";
	js("globalThis.SWG_KEYBOARD_LAYOUT = '00000407', 1");
	js("wasmExports['swg_win32_input_lang_change'] && wasmExports['swg_win32_input_lang_change'](), 1");
	pump(5);
	CHECK(GetKeyboardLayoutNameA(name) && strcmp(name, "00000407") == 0);
	// the page changes its setting without reporting a layout change: the active layout stays (no proxied read)
	js("globalThis.SWG_KEYBOARD_LAYOUT = '0000040C', 1");
	CHECK(GetKeyboardLayoutNameA(name) && strcmp(name, "00000407") == 0);
	js("wasmExports['swg_win32_input_lang_change'] && wasmExports['swg_win32_input_lang_change'](), 1");
	pump(5);
	CHECK(GetKeyboardLayoutNameA(name) && strcmp(name, "0000040C") == 0);
	js("globalThis.SWG_KEYBOARD_LAYOUT = '00000409', 1");
	js("wasmExports['swg_win32_input_lang_change'] && wasmExports['swg_win32_input_lang_change'](), 1");
	pump(5);
}

static void sizeMove()
{
	s_enterSize = s_exitSize = 0;
	for (int i = 0; i < 4; ++i)
	{
		js("window.dispatchEvent(new Event('resize')), 1");
		pump(5);
	}
	CHECK(s_enterSize == 1 && s_exitSize == 0);
	for (int i = 0; i < 40 && !s_exitSize; ++i)
		pump(5);
	CHECK(s_enterSize == 1 && s_exitSize == 1);
}

static void mouseLeave()
{
	s_ncMove = s_setCursorOutside = 0;
	js("swgT.at(50, 50), 1");
	pump(5);
	js("swgT.canvas.dispatchEvent(new Event('mouseleave')), 1");
	pump(10);
	CHECK(s_ncMove == 1);
	CHECK(s_setCursorOutside == 1);
}

namespace
{
	struct Box { UINT type; int result; };
	DWORD WINAPI boxThread(LPVOID p)
	{
		Box *const b = static_cast<Box *>(p);
		b->result = MessageBoxA(0, "Save before exit?", "SWG", b->type);
		return 0;
	}
	int dialog(UINT type, int choose)
	{
		Box b = { type, -1 };
		HANDLE const t = CreateThread(0, 0, boxThread, &b, 0, 0);
		char code[256];
		snprintf(code, sizeof(code), "(typeof SWGWIN32 != 'undefined' && SWGWIN32.messageBoxOpen) ? (SWGWIN32.messageBoxOpen.labels.length * 10 + (SWGWIN32.messageBoxOpen.icon ? 1 : 0)) : 0");
		int shown = 0;
		for (int i = 0; i < 200 && !shown; ++i)
		{
			shown = js(code);
			if (!shown)
				emscripten_thread_sleep(5);
		}
		if (shown)
		{
			snprintf(code, sizeof(code), "SWGWIN32.messageBoxOpen.choose(%d), 1", choose);
			js(code);
		}
		WaitForSingleObject(t, 3000);
		CloseHandle(t);
		return shown * 1000 + b.result;
	}
}

static void messageBoxes()
{
	// page hook: answers the third button
	js("globalThis.swgBoxes = []; globalThis.SWG_MESSAGEBOX = function(t, c, labels, icon) { swgBoxes.push(labels.join('/') + ':' + icon); return Promise.resolve(2); }, 1");
	CHECK(MessageBoxA(0, "Quit?", "SWG", MB_YESNOCANCEL | MB_ICONQUESTION) == IDCANCEL);
	CHECK(MessageBoxA(0, "Disk", "SWG", MB_ABORTRETRYIGNORE | MB_ICONERROR) == 5 /* IDIGNORE */);
	CHECK(js("swgBoxes.join('|') === 'Yes/No/Cancel:question|Abort/Retry/Ignore:error'"));
	js("delete globalThis.SWG_MESSAGEBOX, 1");
	// the in-page dialog: three buttons with the icon, the player's choice returned
	js("document.body.removeChild = function() {}; var mk = document.createElement; document.createElement = function(t) { var e = mk(t); e.appendChild = function() {}; e.textContent = ''; return e; }, 1");
	CHECK(dialog(MB_YESNOCANCEL | MB_ICONWARNING, 1) == 31000 + 7 /* IDNO */);
	CHECK(dialog(MB_OK, 0) == 10000 + IDOK);
}

namespace
{
	DWORD WINAPI holder(LPVOID)
	{
		swg_win32_user_lock_hold(150);
		return 0;
	}
}

// R2-W32-01: the monitor size is the screen in device pixels whatever the page zoom. Chromium reports window.screen
// and outerWidth in zoom-free DIPs and devicePixelRatio = OS scale x zoom; Firefox reports window.screen in zoomed
// CSS pixels. A page can also state the scale (SWG_DISPLAY_SCALE).
static void screenAt(int sw, int sh, double dpr, int outer, int inner)
{
	char code[512];
	snprintf(code, sizeof(code), "window.screen = { width: %d, height: %d }; window.devicePixelRatio = %g; "
	         "window.outerWidth = %d; window.innerWidth = %d; window.dispatchEvent(new Event('resize')), 1", sw, sh, dpr, outer, inner);
	js(code);
	pump();
}

static void pageZoom()
{
	screenAt(1920, 1080, 1.0, 1920, 1920);                 // 100%
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	screenAt(1920, 1080, 0.9, 1920, 2133);                 // Chromium 90%: was 1728x972
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	screenAt(1920, 1080, 1.25, 1936, 1536);                // Chromium 125%, 16 px of window frame: was 2400x1350
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	screenAt(1536, 864, 1.25 * 1.1, 1536, 1396);           // Chromium: a 1920x1080 panel at 125% OS scale, 110% zoom
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	screenAt(2133, 1200, 0.9, 2133, 2133);                 // Firefox 90%: screen in zoomed CSS px
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	js("Module.SWG_DISPLAY_SCALE = 1.5, 1");               // the page knows the OS scale
	screenAt(1280, 720, 1.5 * 0.67, 1280, 1910);
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 1920 && GetSystemMetrics(SM_CYSCREEN) == 1080);
	js("delete Module.SWG_DISPLAY_SCALE, 1");
	screenAt(1920, 1080, 1.0, 1920, 1920);
}

static void lockSleeps()
{
	CHECK(swg_win32_user_lock_hold != 0 && swg_win32_user_lock_sleeps != 0);
	if (!swg_win32_user_lock_hold || !swg_win32_user_lock_sleeps)
		return;
	unsigned const before = swg_win32_user_lock_sleeps();
	HANDLE const t = CreateThread(0, 0, holder, 0, 0, 0);
	emscripten_thread_sleep(30);
	unsigned long long const start = usNow();
	WINDOWINFO wi; memset(&wi, 0, sizeof(wi)); wi.cbSize = sizeof(wi);
	GetWindowInfo(s_hwnd, &wi);   // takes the user32 lock: waits for the holder
	CHECK(usNow() - start >= 50000ULL);
	CHECK(swg_win32_user_lock_sleeps() > before);
	WaitForSingleObject(t, 3000);
	CloseHandle(t);
}

int main()
{
	char load[1024];
	char const *const file = __FILE__;
	char const *const slash = strrchr(file, '/');
	snprintf(load, sizeof(load), "(0, eval)(require('fs').readFileSync('%.*s/win32input_dom.js', 'utf8')), 1",
	         static_cast<int>(slash ? slash - file : 1), slash ? file : ".");
	js(load);
	// the origin's storage, holding the machine's GUID from an earlier visit
	js("globalThis.localStorage = (function() { var m = new Map([['swg.machineGuid', '0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d']]); "
	   "return { getItem: function(k) { return m.has(k) ? m.get(k) : null; }, setItem: function(k, v) { m.set(k, String(v)); } }; })(), 1");

	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "Sys2Lane";
	CHECK(RegisterClassExA(&wc) != 0);
	HWND const hwnd = CreateWindowExA(0, "Sys2Lane", "sys2", WS_POPUP, 0, 0, 800, 600, 0, 0, 0, 0);
	CHECK(hwnd != 0);
	s_hwnd = hwnd;
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	pump();

	timedWaits();
	drives();
	pathCost();
	machineGuid();
	layoutName();
	sizeMove();
	mouseLeave();
	messageBoxes();
	pageZoom();
	lockSleeps();

	printf("sys2_lane_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
