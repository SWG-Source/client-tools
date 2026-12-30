// (input and window shell) checks for Win32User.cpp + library_swg_win32.js
//. Runs under node (run-wasm64.sh, PROXY_TO_PTHREAD): the fake
// DOM (win32input_dom.js, next to this file) lives on the browser main
// thread, main() is the window thread. Exit 0 = pass. Native references are
// in the comments (upstream file:line or the Windows behaviour checked).
//
// test:win32input_test covers
// the clipboard round trip as ui UIClipboard.cpp drives it, UIMessage's
// GetAsyncKeyState / SM_SWAPBUTTON inputs, and IME composition plus
// candidate selection as IMEManager.cpp drives it.
#include <windows.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" {
void swg_win32_clipboard_pending(int pending);
DWORD swg_win32_tick_at(double monotonicMs);
HIMC swg_win32_imm_get_context(HWND hwnd);
HIMC swg_win32_imm_associate_context(HWND hwnd, HIMC himc);
LONG swg_win32_imm_get_composition_string(HIMC himc, DWORD index, void *buffer, DWORD bytes);
DWORD swg_win32_imm_get_candidate_list(HIMC himc, DWORD index, void *buffer, DWORD bytes);
BOOL swg_win32_imm_notify(HIMC himc, DWORD action, DWORD index, DWORD value);
BOOL swg_win32_imm_get_open_status(HIMC himc);
BOOL swg_win32_imm_set_open_status(HIMC himc, BOOL open);
}

// stands in for clientUserInterface WasmImm32.cpp (LoadLibrary("imm32") needs it)
extern "C" FARPROC swg_imm32_get_proc(const char *) { return 0; }

// evaluate JS on the browser main thread, in the module scope (SWGWIN32, swgT)
static int js(char const *code)
{
	return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code);
}

static void waitJs(char const *expr, int ms)
{
	for (int i = 0; i < ms && !js(expr); ++i)
		emscripten_thread_sleep(1);
}

// ---------------------------------------------------------------- messages
struct Rec { UINT m; WPARAM w; LPARAM l; };
static Rec s_rec[512];
static int s_count;
static unsigned short s_imeSeen[64];
static int s_imeSeenLength;
static unsigned short s_imeResultSeen[64];
static int s_imeResultLength;
// IMEManager.cpp HandleChangeCandidateList, as it reads the list
static unsigned short s_cands[16][16];
static int s_candCount, s_candSelected = -1, s_candPageTop = -1;

static void readCandidates(HWND h)
{
	HIMC const c = swg_win32_imm_get_context(h);
	s_candCount = 0;
	DWORD const need = swg_win32_imm_get_candidate_list(c, 0, 0, 0);
	if (!need)
		return;
	static char buffer[4096];
	if (need > sizeof(buffer) || swg_win32_imm_get_candidate_list(c, 0, buffer, need) != need)
		return;
	CANDIDATELIST const *const list = reinterpret_cast<CANDIDATELIST const *>(buffer);
	CHECK(list->dwSize == need && list->dwStyle == IME_CAND_READ);
	s_candSelected = static_cast<int>(list->dwSelection);
	s_candPageTop = static_cast<int>(list->dwPageStart);
	for (DWORD i = 0; i < list->dwCount && i < 16; ++i)
	{
		unsigned short const *const s = reinterpret_cast<unsigned short const *>(buffer + list->dwOffset[i]);
		int n = 0;
		while (s[n] && n < 15) { s_cands[i][n] = s[n]; ++n; }
		s_cands[i][n] = 0;
		++s_candCount;
	}
}

static int s_setCursorSeen;
static LPARAM s_setCursorLParam;

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l)
{
	if (m == WM_SETCURSOR)
	{
		++s_setCursorSeen;
		s_setCursorLParam = l;
	}
	if (s_count < 512 && m != WM_SETCURSOR && m != WM_NCHITTEST && m != WM_PAINT && m != WM_ERASEBKGND)
	{
		s_rec[s_count].m = m; s_rec[s_count].w = w; s_rec[s_count].l = l; ++s_count;
	}
	if (m == WM_SYSCOMMAND && (w & 0xFFF0) == SC_CLOSE)
		return 0;   // keep the window for the rest of the test
	// the IMEManager hook (IMEManager.cpp:360-415) consumes the IME messages
	if (m == WM_IME_COMPOSITION)
	{
		HIMC const c = swg_win32_imm_get_context(h);
		if (l & GCS_COMPSTR)
			s_imeSeenLength = static_cast<int>(swg_win32_imm_get_composition_string(c, GCS_COMPSTR, s_imeSeen, sizeof(s_imeSeen)) / 2);
		if (l & GCS_RESULTSTR)
			s_imeResultLength = static_cast<int>(swg_win32_imm_get_composition_string(c, GCS_RESULTSTR, s_imeResultSeen, sizeof(s_imeResultSeen)) / 2);
		return 0;
	}
	if (m == WM_IME_NOTIFY && (w == IMN_OPENCANDIDATE || w == IMN_CHANGECANDIDATE))
	{
		readCandidates(h);
		return 0;
	}
	if (m == WM_IME_NOTIFY && w == IMN_CLOSECANDIDATE)
	{
		s_candCount = 0;
		return 0;
	}
	if (m == WM_IME_STARTCOMPOSITION || m == WM_IME_ENDCOMPOSITION || m == WM_IME_NOTIFY)
		return 0;
	return DefWindowProcA(h, m, w, l);
}

static void pump()
{
	MSG msg;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE))
	{
		TranslateMessage(&msg);
		DispatchMessageA(&msg);
	}
}

static void reset() { pump(); s_count = 0; }

static int find(UINT m, WPARAM w, int from = 0)
{
	for (int i = from; i < s_count; ++i)
		if (s_rec[i].m == m && s_rec[i].w == w)
			return i;
	return -1;
}

static int countOf(UINT m)
{
	int n = 0;
	for (int i = 0; i < s_count; ++i)
		n += s_rec[i].m == m;
	return n;
}

// mods: 1 ctrl, 2 shift, 4 alt, 8 meta; returns 1 when the browser default was prevented
static int key(bool down, char const *k, char const *code, int keyCode, int mods = 0, int repeat = 0)
{
	char buffer[256];
	snprintf(buffer, sizeof(buffer), "swgT.k(%d, '%s', '%s', %d, %d, %d)", down ? 1 : 0, k, code, keyCode, mods, repeat);
	return js(buffer);
}

// ---------------------------------------------------------------- checks
static void globalMemory()
{
	// GMEM_FIXED: the handle is the data (GlobalLock returns it); GMEM_MOVEABLE: not
	HGLOBAL const f = GlobalAlloc(GMEM_FIXED, 3);
	CHECK(f && GlobalLock(f) == f && GlobalSize(f) == 3);
	CHECK(GlobalUnlock(f) == TRUE);   // fixed memory: TRUE on NT (Wine heap.c test_GlobalAlloc: res == 1, win9x 0)
	HGLOBAL const m = GlobalAlloc(GMEM_MOVEABLE, 10);
	void *const p = GlobalLock(m);
	CHECK(m && p && p != m && GlobalSize(m) == 10 && GlobalUnlock(m) == FALSE);
	HGLOBAL const z = GlobalAlloc(GPTR, 64);
	CHECK(z && GlobalLock(z) == z && static_cast<unsigned char *>(z)[63] == 0);
	CHECK(GlobalFree(f) == 0 && GlobalFree(m) == 0 && GlobalFree(z) == 0);
	// a fixed block in a freed moveable block's memory is still a fixed block (its data holds the old header)
	int wrong = 0, reused = 0;
	// the header itself planted where a new fixed block's data will start
	for (int i = 0; i < 64; ++i)
	{
		void *const probe = malloc(64);
		void *const data = static_cast<char *>(probe) + 32;
		HGLOBAL const like = GlobalAlloc(GMEM_MOVEABLE, 4);
		memcpy(data, like, 32);
		*reinterpret_cast<void **>(static_cast<char *>(data) + 16) = data;   // GlobalBlock::self
		__asm__ volatile("" : : "r"(data) : "memory");   // keep the planted writes: free() follows
		GlobalFree(like);
		free(probe);
		HGLOBAL const fixed = GlobalAlloc(GMEM_FIXED, 12);
		reused += fixed == data;
		wrong += GlobalLock(fixed) != fixed || GlobalSize(fixed) != 12;
		GlobalFree(fixed);
	}
	CHECK(reused > 0);
	CHECK(wrong == 0);
}

static void clipboard(HWND hwnd)
{
	// ui UIClipboard::SetText (UIClipboard.cpp:22-70): Open(0), moveable CF_UNICODETEXT, Empty, Set, Close
	unsigned short const text[] = { 'c', 'a', 'f', 0xE9, ' ', 0x20AC, 0x4E2D, 0 };
	CHECK(OpenClipboard(0));
	HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE | GMEM_DDESHARE, sizeof(text));
	memcpy(GlobalLock(h), text, sizeof(text));
	GlobalUnlock(h);
	EmptyClipboard();
	CHECK(SetClipboardData(CF_UNICODETEXT, h) == h);
	CHECK(CloseClipboard());
	waitJs("swgT.written !== null", 500);
	CHECK(js("swgT.written === swgT.s.cafe"));

	// ui UIClipboard::GetText (UIClipboard.cpp:74-110): the handle read as the text
	CHECK(OpenClipboard(0));
	CHECK(IsClipboardFormatAvailable(CF_UNICODETEXT) && IsClipboardFormatAvailable(CF_TEXT));
	HANDLE const u = GetClipboardData(CF_UNICODETEXT);
	CHECK(u && memcmp(u, text, sizeof(text)) == 0);
	char const *const a = static_cast<char const *>(GetClipboardData(CF_TEXT));
	CHECK(a && strcmp(a, "caf\xE9 \x80?") == 0);     // synthesized CF_TEXT in cp1252
	CHECK(GetClipboardData(CF_BITMAP) == 0);
	CloseClipboard();
	CHECK(GetClipboardData(CF_TEXT) == 0 && GetLastError() == ERROR_CLIPBOARD_NOT_OPEN);

	// Os::copyTextToClipboard (Os.cpp:1461-1505): CF_TEXT, CRLF, no terminator
	HGLOBAL t = GlobalAlloc(GMEM_MOVEABLE, 4);
	memcpy(GlobalLock(t), "a\r\nb", 4);
	GlobalUnlock(t);
	CHECK(OpenClipboard(hwnd) && EmptyClipboard() && SetClipboardData(CF_TEXT, t) == t);
	unsigned short const *const w = static_cast<unsigned short const *>(GetClipboardData(CF_UNICODETEXT));
	CHECK(w && w[0] == 'a' && w[1] == '\r' && w[2] == '\n' && w[3] == 'b' && w[4] == 0);
	CHECK(GetClipboardOwner() == hwnd);
	CloseClipboard();

	// a page paste after the Ctrl+V keydown: LF becomes CRLF, owner none
	js("swgT.k(1, 'v', 'KeyV', 86, 1); swgT.paste(swgT.s.paste)");
	CHECK(OpenClipboard(0));
	unsigned short const *const pw = static_cast<unsigned short const *>(GetClipboardData(CF_UNICODETEXT));
	CHECK(pw && pw[0] == 'x' && pw[1] == '\r' && pw[2] == '\n' && pw[3] == 'y' && pw[4] == 0xFC && pw[5] == 0);
	CHECK(GetClipboardOwner() == 0);
	CloseClipboard();
	key(false, "v", "KeyV", 86, 1);

	// pending paste: OpenClipboard waits for the page's paste event (after
	// the Ctrl+V keydown's own end-of-task timer above has run)
	emscripten_thread_sleep(30);
	swg_win32_clipboard_pending(1);
	MAIN_THREAD_ASYNC_EM_ASM({ setTimeout(function() { swgT.paste('later'); }, 40); });
	double const t0 = emscripten_get_now();
	CHECK(OpenClipboard(0));
	double const waited = emscripten_get_now() - t0;
	char const *const later = static_cast<char const *>(GetClipboardData(CF_TEXT));
	if (!later || strcmp(later, "later") != 0 || waited < 30.0 || waited >= 250.0)
		fprintf(stderr, "  pending paste: waited %.1f ms, got '%s'\n", waited, later ? later : "(null)");
	CHECK(later && strcmp(later, "later") == 0);
	CHECK(waited >= 30.0 && waited < 250.0);
	CloseClipboard();
	// no paste event: the wait ends after 250 ms with the old text
	swg_win32_clipboard_pending(1);
	double const t1 = emscripten_get_now();
	CHECK(OpenClipboard(0));
	double const gaveUp = emscripten_get_now() - t1;
	char const *const still = static_cast<char const *>(GetClipboardData(CF_TEXT));
	CHECK(still && strcmp(still, "later") == 0 && gaveUp >= 240.0 && gaveUp < 1000.0);
	CloseClipboard();
	reset();
}

static void keyboard()
{
	// plain key: WM_KEYDOWN (scan 0x1E), WM_CHAR, WM_KEYUP; default prevented
	reset();
	CHECK(key(true, "a", "KeyA", 65) == 1);
	key(false, "a", "KeyA", 65);
	pump();
	int const d = find(WM_KEYDOWN, 'A');
	CHECK(d >= 0 && ((s_rec[d].l >> 16) & 0xFF) == 0x1E && (s_rec[d].l & 0xFFFF) == 1);
	CHECK(find(WM_CHAR, 'a') > d && find(WM_KEYUP, 'A') > d);
	// MSG.time is on the GetTickCount clock, including the initial 3600000 ms tick.
	DWORD const before = GetTickCount();
	MSG msg;
	key(true, "b", "KeyB", 66);
	CHECK(PeekMessageA(&msg, 0, WM_KEYDOWN, WM_KEYDOWN, PM_REMOVE) && msg.time <= GetTickCount() && msg.time + 16 >= before && msg.time >= 3600000);
	key(false, "b", "KeyB", 66);
	reset();

	// Ctrl characters (kbdus Ctrl / Shift+Ctrl columns, win32k control letters)
	struct { char const *k; char const *code; int kc; int mods; int ch; } const ctrl[] = {
		{ "Backspace", "Backspace", 8, 1, 0x7F }, { "Enter", "Enter", 13, 1, 0x0A }, { "A", "KeyA", 65, 3, 0x01 },
		{ "@", "Digit2", 50, 3, 0x00 }, { "[", "BracketLeft", 219, 1, 0x1B }, { "^", "Digit6", 54, 3, 0x1E },
		{ "Tab", "Tab", 9, 1, -1 }, { "2", "Digit2", 50, 1, -1 }, { "Backspace", "Backspace", 8, 3, -1 },
	};
	for (size_t i = 0; i < sizeof(ctrl) / sizeof(ctrl[0]); ++i)
	{
		reset();
		key(true, "Control", "ControlLeft", 17, 1);
		key(true, ctrl[i].k, ctrl[i].code, ctrl[i].kc, ctrl[i].mods);
		key(false, ctrl[i].k, ctrl[i].code, ctrl[i].kc, ctrl[i].mods);
		key(false, "Control", "ControlLeft", 17, 0);
		pump();
		bool const ok = ctrl[i].ch < 0 ? countOf(WM_CHAR) == 0 : (countOf(WM_CHAR) == 1 && find(WM_CHAR, static_cast<WPARAM>(ctrl[i].ch)) >= 0);
		if (!ok)
			fprintf(stderr, "  ctrl case %d (%s mods %d): %d WM_CHAR\n", static_cast<int>(i), ctrl[i].code, ctrl[i].mods, countOf(WM_CHAR));
		CHECK(ok);
	}

	// AltGr as X11 Chromium reports it (keyCode 225): VK_CONTROL + VK_MENU(ext), then WM_KEYDOWN + WM_CHAR '@'
	reset();
	key(true, "AltGraph", "AltRight", 225);
	key(true, "@", "KeyQ", 81);
	CHECK(GetAsyncKeyState(VK_LCONTROL) < 0 && GetAsyncKeyState(VK_RMENU) < 0);
	key(false, "@", "KeyQ", 81);
	key(false, "AltGraph", "AltRight", 225);
	pump();
	int const c = find(WM_KEYDOWN, VK_CONTROL), m = find(WM_KEYDOWN, VK_MENU);
	if (c < 0 || m <= c || find(WM_CHAR, '@') < 0)
		for (int i = 0; i < s_count; ++i)
			fprintf(stderr, "  altgr msg %04x w %lx l %08lx\n", s_rec[i].m, static_cast<unsigned long>(s_rec[i].w), static_cast<unsigned long>(s_rec[i].l));
	CHECK(c >= 0 && m > c && !(s_rec[c].l & (1 << 24)) && ((s_rec[c].l >> 16) & 0xFF) == 0x1D && (s_rec[m].l & (1 << 24)));
	CHECK(find(WM_KEYDOWN, 'Q') > m && find(WM_CHAR, '@') > m && countOf(WM_SYSKEYDOWN) == 0 && countOf(WM_SYSCHAR) == 0);
	// release: the fake LCtrl first (Alt still down: WM_SYSKEYUP), then RAlt (WM_SYSKEYUP)
	int const cu = find(WM_SYSKEYUP, VK_CONTROL), mu = find(WM_SYSKEYUP, VK_MENU);
	CHECK(cu >= 0 && mu > cu && (s_rec[mu].l & (1 << 24)));
	CHECK(GetAsyncKeyState(VK_RMENU) >= 0 && GetAsyncKeyState(VK_CONTROL) >= 0);

	// Windows-style AltGr (Ctrl+Alt flags): '@' from KeyQ is a character; US Ctrl+Alt+A ('a') is none
	reset();
	key(true, "Control", "ControlLeft", 17, 1);
	key(true, "Alt", "AltLeft", 18, 5);
	key(true, "@", "KeyQ", 81, 5);
	key(false, "@", "KeyQ", 81, 5);
	key(true, "a", "KeyA", 65, 5);
	key(false, "a", "KeyA", 65, 5);
	key(false, "Alt", "AltLeft", 18, 1);
	key(false, "Control", "ControlLeft", 17, 0);
	pump();
	CHECK(countOf(WM_CHAR) == 1 && find(WM_CHAR, '@') >= 0 && countOf(WM_SYSCHAR) == 0);

	// Alt+F: WM_SYSKEYDOWN with the context bit, WM_SYSCHAR
	reset();
	key(true, "Alt", "AltLeft", 18, 4);
	key(true, "f", "KeyF", 70, 4);
	key(false, "f", "KeyF", 70, 4);
	key(false, "Alt", "AltLeft", 18, 0);
	pump();
	int const sf = find(WM_SYSKEYDOWN, 'F');
	CHECK(find(WM_SYSKEYDOWN, VK_MENU) >= 0 && sf >= 0 && (s_rec[sf].l & (1 << 29)) && find(WM_SYSCHAR, 'f') > sf);
	int const au = find(WM_KEYUP, VK_MENU) >= 0 ? find(WM_KEYUP, VK_MENU) : find(WM_SYSKEYUP, VK_MENU);
	CHECK(au >= 0 && (static_cast<DWORD>(s_rec[au].l) & 0xC0FF0000u) == 0xC0380000u);   // released, was down, scan 0x38

	// Print Screen: only WM_KEYUP (no WM_KEYDOWN), extended scan 0x37
	reset();
	key(true, "PrintScreen", "PrintScreen", 44);
	key(false, "PrintScreen", "PrintScreen", 44);
	pump();
	int const ps = find(WM_KEYUP, VK_SNAPSHOT);
	CHECK(find(WM_KEYDOWN, VK_SNAPSHOT) < 0 && ps >= 0 && ((s_rec[ps].l >> 16) & 0x1FF) == 0x137);

	// default actions: browser clipboard shortcuts keep theirs; F5, Ctrl+S, Tab are the game's
	CHECK(key(true, "v", "KeyV", 86, 1) == 0);
	key(false, "v", "KeyV", 86, 1);
	CHECK(key(true, "Insert", "Insert", 45, 2) == 0);
	key(false, "Insert", "Insert", 45, 2);
	CHECK(key(true, "F5", "F5", 116) == 1);
	key(false, "F5", "F5", 116);
	CHECK(key(true, "s", "KeyS", 83, 1) == 1);
	key(false, "s", "KeyS", 83, 1);
	CHECK(key(true, "Tab", "Tab", 9) == 1);
	key(false, "Tab", "Tab", 9);
	reset();

	// ui UIMessage::CreateFromWindowsMessage (UIMessage.cpp:110-127): per-side modifiers, no button swap
	key(true, "Shift", "ShiftRight", 16, 2);
	CHECK(GetAsyncKeyState(VK_RSHIFT) < 0 && GetAsyncKeyState(VK_LSHIFT) >= 0 && GetAsyncKeyState(VK_SHIFT) < 0);
	key(false, "Shift", "ShiftRight", 16, 0);
	CHECK(GetAsyncKeyState(VK_RSHIFT) >= 0 && GetAsyncKeyState(VK_SHIFT) >= 0);
	CHECK(GetSystemMetrics(SM_SWAPBUTTON) == 0);
	reset();
}

static void mouseRelative(HWND hwnd)
{
	// canvas 400x300 CSS shows an 800x600 client: a locked move of 10 CSS px is 20 client px
	RECT c; GetClientRect(hwnd, &c);
	CHECK(c.right == 800 && c.bottom == 600);
	js("swgT.lock(true)");
	SetCursorPos(100, 100);
	POINT a; GetCursorPos(&a);
	js("swgT.move(10, -5)");
	POINT b; GetCursorPos(&b);
	CHECK(b.x == a.x + 20 && b.y == a.y - 10);
	// fractions carry: four moves of 0.3 CSS px = 2.4 client px -> 2
	js("swgT.move(0.3, 0); swgT.move(0.3, 0); swgT.move(0.3, 0); swgT.move(0.3, 0)");
	POINT d; GetCursorPos(&d);
	CHECK(d.x == b.x + 2);
	if (d.x != b.x + 2 || b.x != a.x + 20)
		fprintf(stderr, "  relative: a %ld,%ld b %ld,%ld d %ld,%ld\n", a.x, a.y, b.x, b.y, d.x, d.y);
	js("swgT.lock(false)");
	reset();

	// SetCursorPos queues WM_MOUSEMOVE at the new client position (none when it does not move)
	SetCursorPos(150, 120);
	SetCursorPos(150, 120);
	pump();
	int const mm = find(WM_MOUSEMOVE, 0);
	CHECK(countOf(WM_MOUSEMOVE) == 1 && mm >= 0 && LOWORD(s_rec[mm].l) == 150 && HIWORD(s_rec[mm].l) == 120);
	reset();
}

// The native Graphics.cpp cursor code (upstream clientGraphics/src/win32/Graphics.cpp, verbatim bodies) over this
// layer: what Graphics-cursor.patch (logs/p11/patches) makes the wasm build run. Rows div-branch-alter-2d8b778d8b60
// (warp), -32d328bb2e87 (confine), -8aa53e3d8940 (ClientToScreen), div-branch-skip-584087951e2a (Os focus and
// hardware-cursor hooks: Os.cpp WM_ACTIVATE / WM_SETCURSOR), -2bdde0a4a924 (window-position hook: GetWindowRect).
static RECT s_constrainedRect;
static void nativeTranslatePointFromGameToScreen(HWND window, int &x, int &y)   // defaultTranslatePointFromGameToScreen
{
	POINT p = { x, y };
	ClientToScreen(window, &p);
	x = p.x;
	y = p.y;
}
static void nativeConstrainMouseCursor(HWND window, bool allow)                  // GraphicsNamespace::constrainMouseCursor
{
	if (allow)
	{
		int x = 0;
		int y = 0;
		nativeTranslatePointFromGameToScreen(window, x, y);
		RECT r = s_constrainedRect;
		r.left    += x;
		r.top     += y;
		r.right   += x;
		r.bottom  += y;
		ClipCursor(&r);
	}
	else
		ClipCursor(NULL);
}
static void nativeSetSystemMouseCursorPosition(HWND window, bool focused, int x, int y)   // Graphics::setSystemMouseCursorPosition
{
	if (focused)
	{
		nativeTranslatePointFromGameToScreen(window, x, y);
		SetCursorPos(x, y);
	}
}

static void graphicsCursor(HWND hwnd)
{
	reset();
	// Os.cpp WM_ACTIVATE keeps ms_focused and calls the acquiredFocus hook; the layer sends it on page focus changes
	js("swgT.fg(0)");
	pump();
	int const off = find(WM_ACTIVATE, MAKEWPARAM(WA_INACTIVE, 0));
	CHECK(off >= 0 && GetActiveWindow() == 0);
	reset();
	js("swgT.fg(1)");
	pump();
	int const on = find(WM_ACTIVATE, MAKEWPARAM(WA_ACTIVE, 0));
	CHECK(on >= 0 && GetActiveWindow() == hwnd && GetFocus() == hwnd);
	reset();

	// the page reports a 400x300 CSS canvas at devicePixelRatio 2: an 800x600 "screen" the size of the client, as
	// SetupClientGraphics sizes the framebuffer from GetSystemMetrics natively. A screen change is WM_DISPLAYCHANGE
	// (Os.cpp -> the displayModeChanged hook).
	js("window.devicePixelRatio = 2; window.dispatchEvent(new Event('resize'))");
	pump();
	int const dc = find(WM_DISPLAYCHANGE, 32);
	CHECK(dc >= 0 && LOWORD(s_rec[dc].l) == 800 && HIWORD(s_rec[dc].l) == 600);
	CHECK(GetSystemMetrics(SM_CXSCREEN) == 800 && GetSystemMetrics(SM_CYSCREEN) == 600);
	reset();

	// unconstrainMouseCursor rect (0,0)-(fb-1) with an 800x600 framebuffer, then acquiredFocus -> constrainMouseCursor
	RECT client; GetClientRect(hwnd, &client);
	CHECK(client.right == 800 && client.bottom == 600);
	s_constrainedRect.left = 0; s_constrainedRect.top = 0; s_constrainedRect.right = 799; s_constrainedRect.bottom = 599;
	POINT origin = { 0, 0 };
	CHECK(ClientToScreen(hwnd, &origin));
	nativeConstrainMouseCursor(hwnd, true);
	RECT clip; CHECK(GetClipCursor(&clip));
	CHECK(clip.left == origin.x && clip.top == origin.y && clip.right == origin.x + 799 && clip.bottom == origin.y + 599);
	// the page pointer leaves the canvas (400x300 CSS shows the 800x600 client): the cursor stays inside the clip
	js("swgT.at(1000, -50)");
	POINT c; GetCursorPos(&c);
	CHECK(c.x >= clip.left && c.x <= clip.right && c.y >= clip.top && c.y <= clip.bottom);
	CHECK(c.x == clip.right - 1 && c.y == clip.top);   // Windows: the rect's right/bottom are exclusive
	js("swgT.at(200, 150)");
	GetCursorPos(&c);
	CHECK(c.x == origin.x + 400 && c.y == origin.y + 300);
	reset();

	// warp (mouse-look recentring): game point -> ClientToScreen -> SetCursorPos; WM_MOUSEMOVE at the game point
	nativeSetSystemMouseCursorPosition(hwnd, GetActiveWindow() == hwnd, 400, 300);   // unchanged position: no message
	nativeSetSystemMouseCursorPosition(hwnd, GetActiveWindow() == hwnd, 123, 456);
	GetCursorPos(&c);
	CHECK(c.x == origin.x + 123 && c.y == origin.y + 456);
	POINT back = c; CHECK(ScreenToClient(hwnd, &back) && back.x == 123 && back.y == 456);
	pump();
	int const mm = find(WM_MOUSEMOVE, 0);
	CHECK(countOf(WM_MOUSEMOVE) == 1 && mm >= 0 && LOWORD(s_rec[mm].l) == 123 && HIWORD(s_rec[mm].l) == 456);
	// a warp outside the clip lands on its edge, as ClipCursor does on Windows
	nativeSetSystemMouseCursorPosition(hwnd, true, 900, 700);
	GetCursorPos(&c);
	CHECK(c.x == clip.right - 1 && c.y == clip.bottom - 1);
	reset();

	// Os.cpp WM_SETCURSOR (hardware-cursor hook) is sent before each mouse message reaches the window
	s_setCursorSeen = 0;
	js("swgT.at(10, 10)");
	pump();
	CHECK(s_setCursorSeen >= 1 && LOWORD(s_setCursorLParam) == HTCLIENT && HIWORD(s_setCursorLParam) == WM_MOUSEMOVE);
	reset();

	// GraphicsNamespace::windowPositionChanged
	RECT wr; CHECK(GetWindowRect(hwnd, &wr));
	CHECK(wr.right - wr.left >= 800 && wr.bottom - wr.top >= 600);

	// GraphicsNamespace::remove / unfocused: ClipCursor(NULL) releases the clip; an unfocused warp does nothing
	nativeConstrainMouseCursor(hwnd, false);
	CHECK(GetClipCursor(&clip) && clip.left == 0 && clip.top == 0 && clip.right == 800 && clip.bottom == 600);
	js("swgT.at(1000, -50)");
	GetCursorPos(&c);
	CHECK(c.x == 799 && c.y == 0);   // only the screen bounds remain
	POINT before = c;
	nativeSetSystemMouseCursorPosition(hwnd, false, 5, 5);
	GetCursorPos(&c);
	CHECK(c.x == before.x && c.y == before.y);
	js("swgT.at(200, 150)");
	js("window.devicePixelRatio = 1; window.dispatchEvent(new Event('resize'))");
	reset();
}

// A high-resolution virtual client can extend past the CSS x DPR monitor.
// Test unlocked motion, native warps and a translated half-open clip.
static void scaledCursor(HWND hwnd)
{
	reset();
	int const locks = js("swgT.locks");
	CHECK(GetCapture() == 0);
	for (int i = 0; i < 3; ++i)
	{
		js(i == 0 ? "window.devicePixelRatio=1" : i == 1 ? "window.devicePixelRatio=1.25" : "window.devicePixelRatio=2");
		js("window.dispatchEvent(new Event('resize'))");
		pump();
		CHECK(GetSystemMetrics(SM_CXSCREEN) == (i == 0 ? 400 : i == 1 ? 500 : 800));
		// Negative origins occur when centering a larger window.
		int const left = i == 1 ? -550 : 0;
		int const top = i == 1 ? -412 : 0;
		CHECK(SetWindowPos(hwnd, HWND_NOTOPMOST, left, top, 1600, 1200, SWP_NOCOPYBITS | SWP_SHOWWINDOW));
		POINT p;
		RECT r;
		CHECK(GetClipCursor(&r) && r.left == left && r.top == top && r.right == left+1600 && r.bottom == top+1200);
		js("swgT.at(0, 0)");
		CHECK(GetCursorPos(&p) && p.x == left && p.y == top);
		js("swgT.at(200, 150)");
		CHECK(GetCursorPos(&p) && ScreenToClient(hwnd, &p) && p.x == 800 && p.y == 600);
		js("swgT.at(399.99, 299.99)");
		CHECK(GetCursorPos(&p) && ScreenToClient(hwnd, &p) && p.x == 1599 && p.y == 1199);
		s_constrainedRect = RECT{ 2, 3, 1599, 1199 };
		nativeConstrainMouseCursor(hwnd, true);
		CHECK(GetClipCursor(&r) && r.left == left+2 && r.top == top+3 && r.right == left+1599 && r.bottom == top+1199);
		CHECK(GetCursorPos(&p) && p.x == r.right-1 && p.y == r.bottom-1);
		js("swgT.at(-5, -5)");
		CHECK(GetCursorPos(&p) && p.x == r.left && p.y == r.top);
		nativeSetSystemMouseCursorPosition(hwnd, true, 1250, 950);
		CHECK(GetCursorPos(&p) && ScreenToClient(hwnd, &p) && p.x == 1250 && p.y == 950);
		js("swgT.lock(true); swgT.move(3, 3); swgT.lock(false)");
		CHECK(GetCursorPos(&p) && ScreenToClient(hwnd, &p) && p.x == 1262 && p.y == 962);
		nativeSetSystemMouseCursorPosition(hwnd, true, 1700, 1400);
		CHECK(GetCursorPos(&p) && p.x == r.right-1 && p.y == r.bottom-1);
		nativeConstrainMouseCursor(hwnd, false);
		CHECK(GetCapture() == 0 && js("swgT.locks") == locks && js("swgT.fsRequests") == 0);
		reset();
	}
	js("window.devicePixelRatio=1; window.dispatchEvent(new Event('resize'))");
	CHECK(SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW));
	reset();
}

static void fullscreen(HWND hwnd)
{
	// Direct3d9.cpp updateWindowSettings fullscreen branch: WS_POPUP + HWND_TOPMOST
	SetWindowLongA(hwnd, GWL_STYLE, WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_VISIBLE);
	SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	waitJs("swgT.locks > 0", 500);
	CHECK(js("swgT.fsRequests") == 1 && js("swgT.locks") == 1);
	CHECK(GetWindowLongA(hwnd, GWL_EXSTYLE) & WS_EX_TOPMOST);
	// the windowed branch (HWND_NOTOPMOST) leaves fullscreen and unlocks the keyboard
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	waitJs("swgT.fsExits > 0", 500);
	CHECK(js("swgT.fsExits") == 1 && js("swgT.unlocks") >= 1);
	CHECK(!(GetWindowLongA(hwnd, GWL_EXSTYLE) & WS_EX_TOPMOST));
	reset();
}

static void ime(HWND hwnd)
{
	HIMC const ctx = swg_win32_imm_get_context(hwnd);
	CHECK(ctx != 0 && swg_win32_imm_get_open_status(ctx));
	reset();
	js("swgT.comp('compositionstart', ''); swgT.comp('compositionupdate', swgT.s.ni); swgT.comp('compositionupdate', swgT.s.nihon)");
	pump();
	int const s = find(WM_IME_STARTCOMPOSITION, 0);
	CHECK(s >= 0 && countOf(WM_IME_COMPOSITION) == 2);
	CHECK(s_imeSeenLength == 2 && s_imeSeen[0] == 0x65E5 && s_imeSeen[1] == 0x672C);
	CHECK(swg_win32_imm_get_composition_string(ctx, GCS_CURSORPOS, 0, 0) == 2);
	BYTE attr[8];
	CHECK(swg_win32_imm_get_composition_string(ctx, GCS_COMPATTR, attr, sizeof(attr)) == 2 && attr[0] == ATTR_INPUT);

	// candidate list from the page source: IMN_OPENCANDIDATE, read as IMEManager does
	CHECK(swg_win32_imm_get_candidate_list(ctx, 0, 0, 0) == 0);
	js("SWGWIN32.imeCandidates(swgT.s.cands, 0)");
	pump();
	int const open = find(WM_IME_NOTIFY, IMN_OPENCANDIDATE);
	CHECK(open >= 0 && s_rec[open].l == 1);
	CHECK(s_candCount == 3 && s_candSelected == 0 && s_candPageTop == 0 && s_cands[1][0] == 0x4E8C && s_cands[2][2] == 0x30F3 && s_cands[2][3] == 0);
	// a buffer too small: 0 (native); another list index: 0
	char small[8];
	CHECK(swg_win32_imm_get_candidate_list(ctx, 0, small, sizeof(small)) == 0 && swg_win32_imm_get_candidate_list(ctx, 1, 0, 0) == 0);
	// the client selects candidate 2: IMN_CHANGECANDIDATE, and the page source hears of it
	reset();
	CHECK(swg_win32_imm_notify(ctx, NI_SELECTCANDIDATESTR, 0, 2));
	CHECK(!swg_win32_imm_notify(ctx, NI_SELECTCANDIDATESTR, 0, 3));
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_CHANGECANDIDATE) >= 0 && s_candSelected == 2);
	waitJs("swgT.candidateActions.length > 0", 200);
	CHECK(js("swgT.candidateActions.length === 1 && swgT.candidateActions[0][0] === 0x12 && swgT.candidateActions[0][1] === 2"));
	// a new list from the page while open: IMN_CHANGECANDIDATE
	reset();
	js("SWGWIN32.imeCandidates(swgT.s.cands, 1)");
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_CHANGECANDIDATE) >= 0 && find(WM_IME_NOTIFY, IMN_OPENCANDIDATE) < 0 && s_candSelected == 1);
	// commit: IMN_CLOSECANDIDATE, then the result, then WM_IME_ENDCOMPOSITION
	reset();
	js("swgT.comp('compositionend', swgT.s.nihon)");
	pump();
	int const close = find(WM_IME_NOTIFY, IMN_CLOSECANDIDATE), result = find(WM_IME_COMPOSITION, 0x672C), end = find(WM_IME_ENDCOMPOSITION, 0);
	CHECK(close >= 0 && result > close && end > result && s_candCount == 0);
	CHECK(s_imeResultLength == 2 && s_imeResultSeen[0] == 0x65E5);
	CHECK(swg_win32_imm_get_composition_string(ctx, GCS_COMPSTR, 0, 0) == 0 && swg_win32_imm_get_candidate_list(ctx, 0, 0, 0) == 0);
	// NI_CLOSECANDIDATE without a list fails
	CHECK(!swg_win32_imm_notify(ctx, NI_CLOSECANDIDATE, 0, 0));

	// IMEManager::ResetCompositionString: ImmNotifyIME(NI_COMPOSITIONSTR, CPS_CANCEL)
	reset();
	js("swgT.comp('compositionstart', ''); swgT.comp('compositionupdate', 'ab')");
	pump();
	int const blurs = js("swgT.taBlur");
	CHECK(swg_win32_imm_notify(ctx, NI_COMPOSITIONSTR, CPS_CANCEL, 0));
	pump();
	int const z = find(WM_IME_COMPOSITION, 0);
	CHECK(z >= 0 && s_rec[z].l == 0 && find(WM_IME_ENDCOMPOSITION, 0) > z);
	waitJs("swgT.taBlur > 0", 200);
	CHECK(js("swgT.taBlur") > blurs);
	// the browser's commit after the blur is dropped
	s_imeResultLength = -1;
	js("swgT.comp('compositionend', 'ab')");
	pump();
	CHECK(s_imeResultLength == -1 && countOf(WM_IME_ENDCOMPOSITION) == 1);

	// closing the IME: IMN_SETOPENSTATUS
	reset();
	CHECK(swg_win32_imm_set_open_status(ctx, FALSE) && !swg_win32_imm_get_open_status(ctx));
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_SETOPENSTATUS) >= 0);
	swg_win32_imm_set_open_status(ctx, TRUE);

	// ImmAssociateContext: previous context back; NULL turns the IME off for the window
	reset();
	CHECK(swg_win32_imm_associate_context(hwnd, 0) == ctx && swg_win32_imm_get_context(hwnd) == 0);
	js("swgT.comp('compositionstart', ''); swgT.comp('compositionupdate', 'q'); swgT.comp('compositionend', 'q')");
	pump();
	CHECK(countOf(WM_IME_STARTCOMPOSITION) == 0 && countOf(WM_IME_COMPOSITION) == 0);
	CHECK(swg_win32_imm_associate_context(hwnd, ctx) == 0 && swg_win32_imm_get_context(hwnd) == ctx);
	reset();
}

static void closeTab()
{
	reset();
	// A cancelled navigation leaves native input and the client window alive.
	CHECK(js("swgT.unload()") == 1);
	pump();
	CHECK(countOf(WM_SYSCOMMAND) == 0);
	js("swgT.k(1,'w','KeyW',87);swgT.k(0,'w','KeyW',87)");
	pump();
	CHECK(find(WM_KEYDOWN, 'W') >= 0 && find(WM_KEYUP, 'W') >= 0);
	reset();
	CHECK(js("swgT.unload()") == 1);
	pump();
	CHECK(countOf(WM_SYSCOMMAND) == 0);
	// Backgrounding and the back/forward cache do not dispose of the instance.
	js("document.visibilityState='hidden';document.dispatchEvent(new Event('visibilitychange'))");
	js("document.visibilityState='visible';document.dispatchEvent(new Event('visibilitychange'))");
	js("window.dispatchEvent(Object.assign(new Event('pagehide'),{persisted:true}))");
	js("window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}))");
	pump();
	CHECK(countOf(WM_SYSCOMMAND) == 0);
	CHECK(js("swgT.unload()") == 1);
	pump();
	CHECK(countOf(WM_SYSCOMMAND) == 0);
	// A committed close sends exactly one SC_CLOSE, even after duplicate events.
	js("window.dispatchEvent(Object.assign(new Event('pagehide'),{persisted:false}))");
	pump();
	CHECK(find(WM_SYSCOMMAND, SC_CLOSE) >= 0);
	CHECK(countOf(WM_SYSCOMMAND) == 1);
	js("window.dispatchEvent(new Event('pagehide'))");
	pump();
	CHECK(countOf(WM_SYSCOMMAND) == 1);
	CHECK(js("swgT.unload()") == 0);
	reset();
}

static void shellAndDevices()
{
	// SetupClientObject.cpp:70-75 reads SPI_GETMOUSE { threshold1, threshold2, speed } into MouseCursor::setAcceleration.
	// W32-32 (SYS lane): page pointer deltas are already OS-adjusted, so the layer answers speed 0 (no second
	// acceleration); the Windows defaults (6, 10, 1) apply only after swg_win32_set_mouse_raw(1) (sys_lane_test)
	{
		DWORD mouseData[3] = { 9, 9, 9 };
		CHECK(SystemParametersInfo(SPI_GETMOUSE, 0, mouseData, 0) == TRUE);
		CHECK(mouseData[2] == 0);
		int set[3] = { 4, 12, 2 };
		CHECK(SystemParametersInfo(SPI_SETMOUSE, 0, set, 0) == TRUE);
		int got[3] = { 0, 0, 0 };
		CHECK(SystemParametersInfo(SPI_GETMOUSE, 0, got, 0) == TRUE && got[0] == 4 && got[1] == 12 && got[2] == 2);
		int restore[3] = { 6, 10, 1 };
		SystemParametersInfo(SPI_SETMOUSE, 0, restore, 0);
		CHECK(SystemParametersInfo(SPI_GETMOUSE, 0, NULL, 0) == FALSE);
	}
	// Os.cpp:158 LoadCursor(NULL, IDC_ARROW) (FATAL when NULL) and StatusWindow's LoadIcon(0, IDI_APPLICATION) are
	// the native system-resource loads; ClientMain.cpp:288-289 LoadIcon(hInstance, IDI_ICON1/2) feeds Os's window class
	// icon, which only the OS shell shows (no browser equivalent; NULL leaves the class without an icon)
	CHECK(LoadCursor(NULL, IDC_ARROW) != NULL);
	CHECK(LoadIcon(0, IDI_APPLICATION) != NULL);
	CHECK(GetSystemMetrics(SM_SWAPBUTTON) == 0 && SwapMouseButton(FALSE) == FALSE);
	// Os::launchBrowser (Os.cpp:1540) / WinMain.cpp:109: ShellExecute("open", url) > 32 at once;
	// a pop-up the browser blocks outside a gesture opens at the next key press
	HINSTANCE const r = ShellExecuteA(0, "open", "https://example.invalid/kb", 0, 0, SW_SHOWNORMAL);
	CHECK(reinterpret_cast<uintptr_t>(r) > 32);
	CHECK(js("swgT.opened.length") == 0 && js("SWGWIN32.pendingUrls.length") == 1);
	js("swgT.gestureKey()");
	CHECK(js("swgT.opened.length === 1 && swgT.opened[0] === 'https://example.invalid/kb'") && js("SWGWIN32.pendingUrls.length") == 0);
	CHECK(reinterpret_cast<uintptr_t>(ShellExecuteA(0, "open", "C:\\setup.exe", 0, 0, SW_SHOWNORMAL)) == 31);   // SE_ERR_NOASSOC
	// GU-30: a scheme-less "www." address opens as http:// (Windows shell scheme guessing)
	CHECK(reinterpret_cast<uintptr_t>(ShellExecuteA(0, "open", "www.example.invalid/kb", 0, 0, SW_SHOWNORMAL)) > 32);
	js("swgT.gestureKey()");
	CHECK(js("swgT.opened.length === 2 && swgT.opened[1] === 'http://www.example.invalid/kb'"));
	reset();

	// ClientHeadTracking::install (ClientHeadTracking.cpp:55-80): a machine without TrackIR has no
	// NaturalPoint key and no NPClient DLL, so head tracking stays unsupported, as here
	HKEY k = 0;
	CHECK(RegOpenKeyExA(HKEY_CURRENT_USER, "Software\\NaturalPoint\\NATURALPOINT\\NPClient Location", 0, KEY_READ, &k) != ERROR_SUCCESS);
	CHECK(LoadLibraryA("C:\\Program Files\\NaturalPoint\\TrackIR5\\NPClient64.dll") == 0);
}

static void tickClock()
{
	// Win32Kernel::captureBoot starts the synthetic clock at 3600000 ms.
	// The first 15.625 ms interrupt interval legitimately returns that exact value.
	DWORD const before = GetTickCount();
	DWORD const t = swg_win32_tick_at(emscripten_get_now());
	DWORD const after = GetTickCount();
	CHECK(t + 16 >= before && t <= after + 16 && t >= 3600000);
	CHECK(swg_win32_tick_at(emscripten_get_now() - 1000.0) + 1000 <= t + 32);
}

int main()
{
	char load[1024];
	char const *const file = __FILE__;
	char const *const slash = strrchr(file, '/');
	snprintf(load, sizeof(load), "(0, eval)(require('fs').readFileSync('%.*s/win32input_dom.js', 'utf8')), 1",
	         static_cast<int>(slash ? slash - file : 1), slash ? file : ".");
	js(load);
	globalMemory();
	tickClock();

	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "P11Test"; wc.style = CS_DBLCLKS;
	CHECK(RegisterClassExA(&wc) != 0);
	HWND const hwnd = CreateWindowExA(0, "P11Test", "p11", WS_POPUP, 0, 0, 800, 600, 0, 0, 0, 0);
	CHECK(hwnd != 0);
	// shown and activated as Direct3d9 updateWindowSettings does it
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	SetForegroundWindow(hwnd);
	SetFocus(hwnd);
	pump();
	CHECK(GetFocus() == hwnd && GetActiveWindow() == hwnd);

	clipboard(hwnd);
	keyboard();
	mouseRelative(hwnd);
	graphicsCursor(hwnd);
	scaledCursor(hwnd);
	fullscreen(hwnd);
	ime(hwnd);
	shellAndDevices();
	closeTab();

	printf("win32input_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
