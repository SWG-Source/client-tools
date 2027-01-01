#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
//
// Win32User.cpp  (Win32 emulation layer for the WASM port; owner: win32 worker)
//
// user32 / gdi32 / shell32 subset over the browser. One top-level window
// is backed by the page canvas; the browser main thread feeds DOM input in
// through the swg_win32_input_* exports (library_swg_win32.js), which turn
// it into Win32 hardware messages on the window thread's queue. Message
// retrieval follows Windows: sent > posted > input > WM_QUIT > WM_PAINT >
// WM_TIMER, with WM_SETCURSOR sent before each mouse message is returned
// and key state updated when a keyboard message is retrieved.
// Divergences are listed in NOTES-win32.md.
//
// ======================================================================

#include "PlatformGlue.h"
#include "../../../../../../wasm/win32/include/win32api/WasmWin32Internal.h"

#include <emscripten.h>
#include <emscripten/threading.h>

#include <ctype.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

using namespace WasmWin32;

// library_swg_win32.js (proxied to the browser main thread). Weak so that a
// link without the JS library (console tools, tests) still runs headless.
// Defined in library_swg_win32.js (always linked with the app). Must be a strong
// reference: emscripten does not pull a weakly referenced --js-library function.
extern "C" void swg_win32_js_attach();
// dinput_web.cpp: the number DirectInput gives its next event. Weak: test programs link this file alone.
extern "C" unsigned swg_dinput_web_order(void) __attribute__((weak));

// ======================================================================
// Lock: the browser main thread (which may not block in Atomics.wait) posts
// input, so it spins; critical sections are a few instructions. W32-38: a
// game/loader thread that still finds the lock taken after a short spin
// sleeps on it (futex, like a kernel lock) instead of burning its core, and
// the owner wakes one sleeper at unlock. State: 0 free, 1 held, 2 held with
// possible sleepers (Drepper's futex mutex).

namespace
{
	volatile int s_spin;
	unsigned     s_lockSleeps;   // atomic: futex sleeps taken (diagnostics: swg_win32_user_lock_sleeps)

	void lock()
	{
		int c = 0;
		if (__atomic_compare_exchange_n(&s_spin, &c, 1, false, __ATOMIC_ACQUIRE, __ATOMIC_RELAXED))
			return;
		for (int i = 0; i < 128; ++i)
		{
			c = 0;
			if (__atomic_load_n(&s_spin, __ATOMIC_RELAXED) == 0 &&
			    __atomic_compare_exchange_n(&s_spin, &c, 1, false, __ATOMIC_ACQUIRE, __ATOMIC_RELAXED))
				return;
		}
		bool const sleep = !emscripten_is_main_browser_thread();
		while (__atomic_exchange_n(&s_spin, 2, __ATOMIC_ACQUIRE) != 0)
		{
			if (sleep)
			{
				__atomic_fetch_add(&s_lockSleeps, 1u, __ATOMIC_RELAXED);
				emscripten_futex_wait(&s_spin, 2, INFINITY);
			}
			else
				while (__atomic_load_n(&s_spin, __ATOMIC_RELAXED) != 0)
					;
		}
	}

	void unlock()
	{
		if (__atomic_exchange_n(&s_spin, 0, __ATOMIC_RELEASE) == 2)
			emscripten_futex_wake(&s_spin, 1);
	}

	struct Guard
	{
		Guard() { lock(); }
		~Guard() { unlock(); }
	};
}

// W32-38 diagnostics (tests): futex sleeps taken on the user32 lock, and holding it from a test thread.
extern "C" unsigned swg_win32_user_lock_sleeps()
{
	return __atomic_load_n(&s_lockSleeps, __ATOMIC_RELAXED);
}

extern "C" void swg_win32_user_lock_hold(unsigned milliseconds)
{
	Guard g;
	emscripten_thread_sleep(milliseconds);
}

// ======================================================================
// Windows and classes

namespace
{
	enum { cs_maxClasses = 16, cs_maxWindows = 16 };

	struct Class
	{
		bool        used;
		char        name[128];
		ATOM        atom;
		WNDCLASSEX  data;
	};

	struct Window
	{
		bool     used;
		HWND     hwnd;
		int      cls;
		DWORD    thread;
		WNDPROC  proc;
		DWORD    style;
		DWORD    exStyle;
		RECT     rect;          // screen coordinates of the window
		bool     visible;
		bool     enabled;
		bool     invalid;       // needs WM_PAINT
		bool     destroyed;
		LONG_PTR userData;
		LONG     id;
		HWND     parent;
		char     text[256];
		bool     imcSet;        // ImmAssociateContext was called: imc replaces the default context
		HIMC     imc;
	};

	Class  s_classes[cs_maxClasses];
	Window s_windows[cs_maxWindows];
	ATOM   s_nextAtom = 0xC000;

	HWND   s_mainWindow;      // first top-level window (the canvas)
	HWND   s_activeWindow;
	HWND   s_focusWindow;
	HWND   s_captureWindow;
	bool   s_appForeground;   // the page has focus (document.hasFocus())
	bool   s_pageFocused;     // last state reported by the page

	int    s_monitorWidth  = 1920;   // canvas CSS box * devicePixelRatio, reported by the page
	int    s_monitorHeight = 1080;

	// The canvas displays the main window's client area: page CSS pixels map
	// onto it. Reported with every pointer event.
	int    s_canvasCssWidth  = 1;
	int    s_canvasCssHeight = 1;
	double s_pageZoom        = 1.0;   // CSS pixels are this many times larger than movementX/Y's unit (R2-INP-12)

	Window *windowOf(HWND hwnd)
	{
		uintptr_t const v = reinterpret_cast<uintptr_t>(hwnd);
		if (v < 0x10010 || ((v - 0x10010) % 0x10) != 0)
			return 0;
		size_t const i = (v - 0x10010) / 0x10;
		if (i >= cs_maxWindows || !s_windows[i].used || s_windows[i].hwnd != hwnd)
			return 0;
		return &s_windows[i];
	}

	Window *checkedWindow(HWND hwnd)
	{
		Window *const w = windowOf(hwnd);
		if (!w)
			setError(ERROR_INVALID_WINDOW_HANDLE);
		return w;
	}

	// Non-client insets for a style (Windows 10, 96 dpi metrics).
	void nonClientInsets(DWORD style, DWORD exStyle, RECT &insets)
	{
		insets.left = insets.top = insets.right = insets.bottom = 0;
		int frame = 0;
		if (style & WS_THICKFRAME)
			frame = 8;                       // SM_CXSIZEFRAME 4 + SM_CXPADDEDBORDER 4
		else if ((style & WS_CAPTION) == WS_CAPTION || (style & WS_DLGFRAME))
			frame = 3;                       // SM_CXFIXEDFRAME
		else if (style & WS_BORDER)
			frame = 1;                       // SM_CXBORDER
		if (exStyle & WS_EX_CLIENTEDGE)
			frame += 2;
		insets.left = insets.right = insets.bottom = insets.top = frame;
		if ((style & WS_CAPTION) == WS_CAPTION)
			insets.top += 23;                // SM_CYCAPTION
	}

	void clientRectScreen(Window const *w, RECT &r)
	{
		RECT i;
		nonClientInsets(w->style, w->exStyle, i);
		r.left = w->rect.left + i.left;
		r.top = w->rect.top + i.top;
		r.right = w->rect.right - i.right;
		r.bottom = w->rect.bottom - i.bottom;
		if (r.right < r.left)
			r.right = r.left;
		if (r.bottom < r.top)
			r.bottom = r.top;
	}
}

// ======================================================================
// Message queues (one per thread that owns a window or calls a message
// function)

namespace
{
	enum EntryKind { EK_posted, EK_input, EK_sent };

	struct Entry
	{
		MSG      msg;
		int      kind;
		// keyboard input: the character(s) the page computed for this key
		// with the active layout (what ToUnicode returns on Windows)
		unsigned short chars[2];
		int      charCount;
		bool     dead;
		unsigned order;              // keyboard input: its place among the DirectInput events (swg_win32_message_order)
		// sent messages: completion for a waiting sender (0 = notify)
		volatile int *done;
		LRESULT *result;
	};

	struct Ring
	{
		Entry   *items;
		int      capacity;
		int      head;
		int      count;

		bool ensureRoom()
		{
			if (count == capacity)
			{
				int const c = capacity ? capacity * 2 : 64;
				Entry *const n = static_cast<Entry *>(malloc(sizeof(Entry) * static_cast<size_t>(c)));
				if (!n)
					return false;
				for (int i = 0; i < count; ++i)
					n[i] = items[(head + i) % capacity];
				free(items);
				items = n;
				capacity = c;
				head = 0;
			}
			return true;
		}

		bool push(Entry const &e)
		{
			if (!ensureRoom())
				return false;
			items[(head + count) % capacity] = e;
			++count;
			return true;
		}

		bool pushFront(Entry const &e)
		{
			if (!ensureRoom())
				return false;
			head = (head + capacity - 1) % capacity;
			items[head] = e;
			++count;
			return true;
		}

		Entry &at(int i) { return items[(head + i) % capacity]; }

		void removeAt(int i)
		{
			for (int j = i; j > 0; --j)
				items[(head + j) % capacity] = items[(head + j - 1) % capacity];
			head = (head + 1) % capacity;
			--count;
		}
	};

	struct Timer
	{
		bool      used;
		HWND      hwnd;
		UINT_PTR  id;
		UINT      elapse;
		TIMERPROC proc;
		DWORD     due;
	};

	enum { cs_maxQueues = 32, cs_maxTimers = 32 };
	// INP-29 (Claude INPUT lane): composition/result strings up to 2048 UTF-16 units (was 256); a native input
	// context grows as needed, and long CJK phrase or pasted-in-IME input passed 256
	enum { cs_imeTextMax = 2048 };

	struct Queue
	{
		bool          used;
		DWORD         thread;
		Ring          sent;
		Ring          posted;
		Ring          input;
		bool          quit;
		int           quitCode;
		Timer         timers[cs_maxTimers];
		volatile int  wake;            // futex word, bumped on every change
		BYTE          keyState[256];   // synchronous key state (updated on retrieval)
		DWORD         lastMessageTime;
		unsigned      lastMessageOrder;
		DWORD         lastMessagePos;
		// last retrieved keyboard message (for TranslateMessage)
		MSG           lastKey;
		unsigned short lastKeyChars[2];
		int           lastKeyCharCount;
		bool          lastKeyDead;
		bool          lastKeyValid;
		// IME result string waiting for DefWindowProc(WM_IME_COMPOSITION)
		unsigned short imeResult[cs_imeTextMax];
		int           imeResultLength;
	};

	Queue s_queues[cs_maxQueues];

	volatile BYTE s_asyncKeyState[256];   // physical state as last reported by the page; bit 0 = pressed since last query
	POINT s_cursor;                       // screen coordinates
	bool  s_clipActive;
	RECT  s_clip;
	DWORD s_lastInputTime;

	Queue *queueFor(DWORD thread, bool create)
	{
		for (int i = 0; i < cs_maxQueues; ++i)
			if (s_queues[i].used && s_queues[i].thread == thread)
				return &s_queues[i];
		if (!create)
			return 0;
		for (int i = 0; i < cs_maxQueues; ++i)
			if (!s_queues[i].used)
			{
				memset(&s_queues[i], 0, sizeof(Queue));
				s_queues[i].used = true;
				s_queues[i].thread = thread;
				return &s_queues[i];
			}
		return 0;
	}

	void wakeQueue(Queue *q)
	{
		__atomic_add_fetch(&q->wake, 1, __ATOMIC_SEQ_CST);
		emscripten_futex_wake(&q->wake, INT_MAX);
	}

	Queue *currentQueue()
	{
		Guard g;
		return queueFor(GetCurrentThreadId(), true);
	}

	DWORD now()
	{
		return GetTickCount();
	}

	DWORD packPoint(POINT const &p)
	{
		return static_cast<DWORD>(MAKELPARAM(static_cast<WORD>(static_cast<short>(p.x)), static_cast<WORD>(static_cast<short>(p.y))));
	}
}

DWORD WasmWin32::mainWindowThread()
{
	Guard g;
	Window const *const w = windowOf(s_mainWindow);
	return w ? w->thread : 0;
}

// ----------------------------------------------------------------------
// Calling a window procedure (on the window's thread)

static LRESULT callProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
{
	WNDPROC proc = 0;
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (w && !w->destroyed)
			proc = w->proc;
	}
	if (!proc)
		return 0;
	return proc(hwnd, message, wParam, lParam);
}

// Sends a message to a window: a direct call on the owning thread;
// otherwise queued as a sent message and, if 'wait', the caller blocks
// until the owner processes it (as SendMessage does across threads).
static LRESULT sendTo(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam, bool wait)
{
	DWORD owner = 0;
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (!w)
		{
			setError(ERROR_INVALID_WINDOW_HANDLE);
			return 0;
		}
		owner = w->thread;
	}
	if (owner == GetCurrentThreadId())
		return callProc(hwnd, message, wParam, lParam);

	volatile int done = 0;
	LRESULT result = 0;
	Entry e;
	memset(&e, 0, sizeof(e));
	e.kind = EK_sent;
	e.msg.hwnd = hwnd;
	e.msg.message = message;
	e.msg.wParam = wParam;
	e.msg.lParam = lParam;
	e.done = wait ? &done : 0;
	e.result = wait ? &result : 0;
	{
		Guard g;
		Queue *const q = queueFor(owner, true);
		if (!q)
			return 0;
		q->sent.push(e);
		wakeQueue(q);
	}
	if (wait)
	{
		while (!__atomic_load_n(&done, __ATOMIC_SEQ_CST))
		{
			emscripten_current_thread_process_queued_calls();
			emscripten_futex_wait(&done, 0, 10.0);
		}
	}
	return result;
}

static void pageFocusChanged(HWND hwnd, bool focused);

// Processes all pending sent messages of the calling thread's queue.
static void saveRequested();   // R2-FILES-01, beside swg_win32_input_save below
static void processSent(Queue *q)
{
	for (;;)
	{
		Entry e;
		{
			Guard g;
			if (q->sent.count == 0)
				return;
			e = q->sent.at(0);
			q->sent.removeAt(0);
		}
		LRESULT r = 0;
		if (e.msg.message == 0x7FF0 || e.msg.message == 0x7FF1)
			pageFocusChanged(e.msg.hwnd, e.msg.message == 0x7FF0);
		else if (e.msg.message == 0x7FF2)
			saveRequested();
		else
			r = callProc(e.msg.hwnd, e.msg.message, e.msg.wParam, e.msg.lParam);
		if (e.done)
		{
			*e.result = r;
			__atomic_store_n(e.done, 1, __ATOMIC_SEQ_CST);
			emscripten_futex_wake(e.done, INT_MAX);
		}
	}
}

// ======================================================================
// Window classes

extern "C" ATOM RegisterClassExA(const WNDCLASSEX *wc)
{
	if (!wc || wc->cbSize != sizeof(WNDCLASSEX) || !wc->lpszClassName || !wc->lpfnWndProc)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	Guard g;
	for (int i = 0; i < cs_maxClasses; ++i)
		if (s_classes[i].used && _stricmp(s_classes[i].name, wc->lpszClassName) == 0)
		{
			setError(ERROR_CLASS_ALREADY_EXISTS);
			return 0;
		}
	for (int i = 0; i < cs_maxClasses; ++i)
		if (!s_classes[i].used)
		{
			Class &c = s_classes[i];
			c.used = true;
			strncpy(c.name, wc->lpszClassName, sizeof(c.name) - 1);
			c.name[sizeof(c.name) - 1] = '\0';
			c.data = *wc;
			c.data.lpszClassName = c.name;
			c.atom = s_nextAtom++;
			return c.atom;
		}
	setError(ERROR_NOT_ENOUGH_MEMORY);
	return 0;
}

extern "C" ATOM RegisterClassA(const WNDCLASS *wc)
{
	if (!wc)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	WNDCLASSEX x;
	memset(&x, 0, sizeof(x));
	x.cbSize = sizeof(x);
	x.style = wc->style;
	x.lpfnWndProc = wc->lpfnWndProc;
	x.cbClsExtra = wc->cbClsExtra;
	x.cbWndExtra = wc->cbWndExtra;
	x.hInstance = wc->hInstance;
	x.hIcon = wc->hIcon;
	x.hCursor = wc->hCursor;
	x.hbrBackground = wc->hbrBackground;
	x.lpszMenuName = wc->lpszMenuName;
	x.lpszClassName = wc->lpszClassName;
	return RegisterClassExA(&x);
}

extern "C" BOOL UnregisterClassA(LPCSTR className, HINSTANCE)
{
	Guard g;
	for (int i = 0; i < cs_maxClasses; ++i)
		if (s_classes[i].used && className && _stricmp(s_classes[i].name, className) == 0)
		{
			for (int j = 0; j < cs_maxWindows; ++j)
				if (s_windows[j].used && s_windows[j].cls == i)
				{
					setError(ERROR_CLASS_HAS_WINDOWS);
					return FALSE;
				}
			s_classes[i].used = false;
			return TRUE;
		}
	setError(ERROR_CLASS_DOES_NOT_EXIST);
	return FALSE;
}

// ======================================================================
// Window creation and geometry

static void sendSizeMove(HWND hwnd)
{
	RECT client;
	RECT windowRect;
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (!w)
			return;
		clientRectScreen(w, client);
		windowRect = w->rect;
	}
	(void)windowRect;
	sendTo(hwnd, WM_SIZE, SIZE_RESTORED, MAKELPARAM(client.right - client.left, client.bottom - client.top), true);
	sendTo(hwnd, WM_MOVE, 0, MAKELPARAM(static_cast<WORD>(static_cast<short>(client.left)), static_cast<WORD>(static_cast<short>(client.top))), true);
}

extern "C" HWND CreateWindowExA(DWORD exStyle, LPCSTR className, LPCSTR windowName, DWORD style, int x, int y, int width, int height, HWND parent, HMENU menu, HINSTANCE instance, LPVOID param)
{
	HWND hwnd = 0;
	{
		Guard g;
		int cls = -1;
		for (int i = 0; i < cs_maxClasses; ++i)
			if (s_classes[i].used && className && _stricmp(s_classes[i].name, className) == 0)
				cls = i;
		if (cls < 0)
		{
			setError(ERROR_CANNOT_FIND_WND_CLASS);
			return 0;
		}
		int slot = -1;
		for (int i = 0; i < cs_maxWindows; ++i)
			if (!s_windows[i].used)
			{
				slot = i;
				break;
			}
		if (slot < 0)
		{
			setError(ERROR_NOT_ENOUGH_MEMORY);
			return 0;
		}
		Window &w = s_windows[slot];
		memset(&w, 0, sizeof(w));
		w.used = true;
		w.hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(0x10010 + slot * 0x10));
		w.cls = cls;
		w.thread = GetCurrentThreadId();
		w.proc = s_classes[cls].data.lpfnWndProc;
		w.style = style & ~WS_VISIBLE;
		w.exStyle = exStyle;
		w.enabled = !(style & WS_DISABLED);
		w.parent = parent;
		w.id = static_cast<LONG>(reinterpret_cast<uintptr_t>(menu));
		if (x == static_cast<int>(CW_USEDEFAULT))
		{
			x = 0;
			y = 0;
		}
		if (width == static_cast<int>(CW_USEDEFAULT))
		{
			width = s_monitorWidth;
			height = s_monitorHeight;
		}
		w.rect.left = x;
		w.rect.top = y;
		w.rect.right = x + width;
		w.rect.bottom = y + height;
		if (windowName)
			strncpy(w.text, windowName, sizeof(w.text) - 1);
		hwnd = w.hwnd;
		if (!s_mainWindow && !(style & WS_CHILD))
			s_mainWindow = hwnd;
		queueFor(w.thread, true);
	}

	// WM_GETMINMAXINFO, WM_NCCREATE, WM_NCCALCSIZE, WM_CREATE, then WM_SIZE/WM_MOVE (as CreateWindowEx sends)
	MINMAXINFO mmi;
	memset(&mmi, 0, sizeof(mmi));
	mmi.ptMaxSize.x = s_monitorWidth;
	mmi.ptMaxSize.y = s_monitorHeight;
	mmi.ptMaxTrackSize.x = s_monitorWidth + 16;
	mmi.ptMaxTrackSize.y = s_monitorHeight + 16;
	mmi.ptMinTrackSize.x = 136;
	mmi.ptMinTrackSize.y = 39;
	sendTo(hwnd, WM_GETMINMAXINFO, 0, reinterpret_cast<LPARAM>(&mmi), true);

	CREATESTRUCTA cs;
	memset(&cs, 0, sizeof(cs));
	cs.lpCreateParams = param;
	cs.hInstance = instance;
	cs.hMenu = menu;
	cs.hwndParent = parent;
	cs.cx = width;
	cs.cy = height;
	cs.x = x;
	cs.y = y;
	cs.style = static_cast<LONG>(style);
	cs.lpszName = windowName;
	cs.lpszClass = className;
	cs.dwExStyle = exStyle;
	if (!sendTo(hwnd, WM_NCCREATE, 0, reinterpret_cast<LPARAM>(&cs), true))
	{
		DestroyWindow(hwnd);
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	NCCALCSIZE_PARAMS nc;
	memset(&nc, 0, sizeof(nc));
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		nc.rgrc[0] = w->rect;
	}
	sendTo(hwnd, WM_NCCALCSIZE, FALSE, reinterpret_cast<LPARAM>(&nc.rgrc[0]), true);
	if (sendTo(hwnd, WM_CREATE, 0, reinterpret_cast<LPARAM>(&cs), true) == static_cast<LRESULT>(-1))
	{
		DestroyWindow(hwnd);
		setError(ERROR_INVALID_PARAMETER);   // window creation canceled by WM_CREATE
		return 0;
	}
	sendSizeMove(hwnd);
	fprintf(stderr, "[win32] CreateWindowEx(class \"%s\", \"%s\", style 0x%08lx, %d,%d %dx%d) -> hwnd %p\n", className, windowName ? windowName : "", static_cast<unsigned long>(style), x, y, width, height, static_cast<void *>(hwnd));
	if (hwnd == s_mainWindow)
		swg_win32_js_attach();   // DOM input for the canvas window
	if (style & WS_VISIBLE)
		ShowWindow(hwnd, SW_SHOW);
	return hwnd;
}

static void deactivate(HWND hwnd, bool appSwitch);

extern "C" BOOL DestroyWindow(HWND hwnd)
{
	{
		Guard g;
		Window *const w = checkedWindow(hwnd);
		if (!w)
			return FALSE;
		if (w->thread != GetCurrentThreadId())
		{
			setError(ERROR_ACCESS_DENIED);
			return FALSE;
		}
	}
	if (IsWindowVisible(hwnd))
		ShowWindow(hwnd, SW_HIDE);
	if (s_activeWindow == hwnd)
		deactivate(hwnd, false);
	if (s_captureWindow == hwnd)
		ReleaseCapture();
	sendTo(hwnd, WM_DESTROY, 0, 0, true);
	sendTo(hwnd, WM_NCDESTROY, 0, 0, true);
	{
		Guard g;
		Window *const w = windowOf(hwnd);
		if (w)
		{
			Queue *const q = queueFor(w->thread, false);
			if (q)
				for (int i = 0; i < cs_maxTimers; ++i)
					if (q->timers[i].used && q->timers[i].hwnd == hwnd)
						q->timers[i].used = false;
			w->used = false;
		}
		if (s_mainWindow == hwnd)
			s_mainWindow = 0;
		if (s_focusWindow == hwnd)
			s_focusWindow = 0;
		if (s_activeWindow == hwnd)
			s_activeWindow = 0;
	}
	return TRUE;
}

extern "C" BOOL IsWindow(HWND hwnd)
{
	Guard g;
	return windowOf(hwnd) ? TRUE : FALSE;
}

extern "C" BOOL IsWindowVisible(HWND hwnd)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	return (w && w->visible) ? TRUE : FALSE;
}

extern "C" BOOL IsIconic(HWND hwnd)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	return (w && (w->style & WS_MINIMIZE)) ? TRUE : FALSE;
}

extern "C" BOOL IsZoomed(HWND hwnd)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	return (w && (w->style & WS_MAXIMIZE)) ? TRUE : FALSE;
}

extern "C" BOOL IsWindowEnabled(HWND hwnd)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	return (w && w->enabled) ? TRUE : FALSE;
}

// ----------------------------------------------------------------------
// Activation and focus

static void setFocusInternal(HWND hwnd)
{
	HWND const previous = s_focusWindow;
	if (previous == hwnd)
		return;
	s_focusWindow = hwnd;
	if (previous && IsWindow(previous))
		sendTo(previous, WM_KILLFOCUS, reinterpret_cast<WPARAM>(hwnd), 0, true);
	if (hwnd)
		sendTo(hwnd, WM_SETFOCUS, reinterpret_cast<WPARAM>(previous), 0, true);
}

static void activate(HWND hwnd, bool appSwitch)
{
	if (s_activeWindow == hwnd)
		return;
	HWND const previous = s_activeWindow;
	s_activeWindow = hwnd;
	if (appSwitch)
		sendTo(hwnd, WM_ACTIVATEAPP, TRUE, 0, true);
	sendTo(hwnd, WM_NCACTIVATE, TRUE, 0, true);
	sendTo(hwnd, WM_ACTIVATE, MAKEWPARAM(WA_ACTIVE, IsIconic(hwnd) ? 1 : 0), reinterpret_cast<LPARAM>(previous), true);
	// DefWindowProc(WM_ACTIVATE) sets the focus (WM_SETFOCUS)
}

static void deactivate(HWND hwnd, bool appSwitch)
{
	if (s_activeWindow != hwnd)
		return;
	s_activeWindow = 0;
	sendTo(hwnd, WM_NCACTIVATE, FALSE, 0, true);
	sendTo(hwnd, WM_ACTIVATE, MAKEWPARAM(WA_INACTIVE, IsIconic(hwnd) ? 1 : 0), 0, true);
	if (appSwitch)
		sendTo(hwnd, WM_ACTIVATEAPP, FALSE, 0, true);
	if (s_focusWindow == hwnd)
		setFocusInternal(0);
}

// Runs on the window thread (from processSent): the page gained or lost focus.
static void pageFocusChanged(HWND hwnd, bool focused)
{
	if (!IsWindow(hwnd))
		return;
	if (focused)
	{
		if (s_appForeground || !IsWindowVisible(hwnd))
			return;
		s_appForeground = true;
		// R2-INP-06: a key held when the focus left was released in another window. Windows brings the thread's key
		// state up to date when it is in the foreground again; the toggle bits stay. A key pressed since then is set
		// by its own message.
		if (Queue *const q = currentQueue())
			for (int i = 0; i < 256; ++i)
				if (!(__atomic_load_n(&s_asyncKeyState[i], __ATOMIC_SEQ_CST) & 0x80))
					q->keyState[i] &= static_cast<BYTE>(~0x80);
		activate(hwnd, true);
	}
	else
	{
		if (!s_appForeground)
			return;
		if (s_captureWindow)
			ReleaseCapture();
		deactivate(hwnd, true);
		s_appForeground = false;
	}
}

extern "C" HWND GetForegroundWindow()
{
	return s_appForeground ? s_activeWindow : 0;
}

extern "C" BOOL SetForegroundWindow(HWND hwnd)
{
	if (!IsWindow(hwnd))
		return FALSE;
	// A background tab cannot take the foreground (Windows' foreground lock:
	// the call fails and the window is not activated).
	if (!s_pageFocused)
		return FALSE;
	s_appForeground = true;
	if (IsWindowVisible(hwnd))
		activate(hwnd, s_activeWindow == 0);
	return TRUE;
}

extern "C" HWND GetActiveWindow()
{
	Window const *const w = windowOf(s_activeWindow);
	return (w && w->thread == GetCurrentThreadId()) ? s_activeWindow : 0;
}

extern "C" HWND SetActiveWindow(HWND hwnd)
{
	HWND const previous = s_activeWindow;
	if (!IsWindow(hwnd))
		return 0;
	if (s_appForeground)
		activate(hwnd, false);
	return previous;
}

extern "C" HWND GetFocus()
{
	Window const *const w = windowOf(s_focusWindow);
	return (w && w->thread == GetCurrentThreadId()) ? s_focusWindow : 0;
}

extern "C" HWND SetFocus(HWND hwnd)
{
	HWND const previous = s_focusWindow;
	if (hwnd && !IsWindow(hwnd))
	{
		setError(ERROR_INVALID_WINDOW_HANDLE);
		return 0;
	}
	if (hwnd && s_activeWindow != hwnd && s_appForeground)
		activate(hwnd, false);
	setFocusInternal(hwnd);
	return previous;
}

extern "C" HWND GetDesktopWindow()
{
	return reinterpret_cast<HWND>(static_cast<uintptr_t>(0x10000));
}

extern "C" HWND GetParent(HWND hwnd)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	return w ? w->parent : 0;
}

extern "C" HWND FindWindowA(LPCSTR className, LPCSTR windowName)
{
	Guard g;
	for (int i = 0; i < cs_maxWindows; ++i)
	{
		Window const &w = s_windows[i];
		if (!w.used)
			continue;
		if (className && !IS_INTRESOURCE(className) && _stricmp(s_classes[w.cls].name, className) != 0)
			continue;
		if (windowName && strcmp(w.text, windowName) != 0)
			continue;
		return w.hwnd;
	}
	setError(ERROR_FILE_NOT_FOUND);   // not an error code Windows sets reliably; FindWindow returns NULL
	return 0;
}

extern "C" DWORD GetWindowThreadProcessId(HWND hwnd, LPDWORD processId)
{
	Guard g;
	Window const *const w = windowOf(hwnd);
	if (!w)
	{
		setError(ERROR_INVALID_WINDOW_HANDLE);
		return 0;
	}
	if (processId)
		*processId = GetCurrentProcessId();
	return w->thread;
}

// ----------------------------------------------------------------------
// Show / position

// Fullscreen. Native exclusive fullscreen (Direct3d9.cpp updateWindowSettings,
// !windowed): the engine window becomes WS_POPUP and HWND_TOPMOST at the
// monitor origin. The page's equivalent is the canvas in browser fullscreen
// with the keyboard locked (Escape, Ctrl+W and the other browser shortcuts
// then reach the game as they reach an exclusive-fullscreen window). A
// browser refuses fullscreen without a user gesture, so the page retries on
// the next click/key while fullscreen is wanted. Windowed and borderless
// (WS_POPUP, HWND_NOTOPMOST) windows stay in the page.
namespace { bool s_fullscreenWanted; }

static void updateFullscreen(HWND hwnd)
{
	bool want = false;
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (!w || hwnd != s_mainWindow)
			return;
		want = w->visible && (w->exStyle & WS_EX_TOPMOST) && (w->style & WS_POPUP) && (w->style & WS_CAPTION) != WS_CAPTION && !(w->style & WS_MINIMIZE);
		if (want == s_fullscreenWanted)
			return;
		s_fullscreenWanted = want;
	}
	MAIN_THREAD_ASYNC_EM_ASM({
		if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.setFullscreen) SWGWIN32.setFullscreen($0 !== 0);
	}, want ? 1 : 0);
}

static void applyWindowPos(HWND hwnd, HWND insertAfter, int x, int y, int cx, int cy, UINT flags)
{
	WINDOWPOS wp;
	{
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (!w)
			return;
		wp.hwnd = hwnd;
		wp.hwndInsertAfter = insertAfter;
		wp.x = (flags & SWP_NOMOVE) ? w->rect.left : x;
		wp.y = (flags & SWP_NOMOVE) ? w->rect.top : y;
		wp.cx = (flags & SWP_NOSIZE) ? (w->rect.right - w->rect.left) : cx;
		wp.cy = (flags & SWP_NOSIZE) ? (w->rect.bottom - w->rect.top) : cy;
		wp.flags = flags;
	}
	if (!(flags & SWP_NOSENDCHANGING))
		sendTo(hwnd, WM_WINDOWPOSCHANGING, 0, reinterpret_cast<LPARAM>(&wp), true);
	bool showing = false;
	bool hiding = false;
	bool moved = false;
	bool sized = false;
	{
		Guard g;
		Window *const w = windowOf(hwnd);
		if (!w)
			return;
		if (!(wp.flags & SWP_NOMOVE) && (wp.x != w->rect.left || wp.y != w->rect.top))
			moved = true;
		if (!(wp.flags & SWP_NOSIZE) && (wp.cx != w->rect.right - w->rect.left || wp.cy != w->rect.bottom - w->rect.top))
			sized = true;
		w->rect.left = wp.x;
		w->rect.top = wp.y;
		w->rect.right = wp.x + wp.cx;
		w->rect.bottom = wp.y + wp.cy;
		if (!(wp.flags & SWP_NOZORDER))
		{
			// the topmost band (WS_EX_TOPMOST), as SetWindowPos maintains it
			if (wp.hwndInsertAfter == HWND_TOPMOST)
				w->exStyle |= WS_EX_TOPMOST;
			else if (wp.hwndInsertAfter == HWND_NOTOPMOST || wp.hwndInsertAfter == HWND_BOTTOM)
				w->exStyle &= ~static_cast<DWORD>(WS_EX_TOPMOST);
		}
		if ((wp.flags & SWP_SHOWWINDOW) && !w->visible)
		{
			w->visible = true;
			w->style |= WS_VISIBLE;
			w->invalid = true;
			showing = true;
		}
		if ((wp.flags & SWP_HIDEWINDOW) && w->visible)
		{
			w->visible = false;
			w->style &= ~WS_VISIBLE;
			hiding = true;
		}
		if (sized || (wp.flags & SWP_FRAMECHANGED))
			w->invalid = true;
	}
	if (showing && !(flags & SWP_NOACTIVATE) && s_pageFocused)
	{
		bool const appSwitch = !s_appForeground;
		s_appForeground = true;
		activate(hwnd, appSwitch);
	}
	if (hiding && s_activeWindow == hwnd)
		deactivate(hwnd, false);
	if (!(flags & SWP_NOSENDCHANGING) || moved || sized || showing || hiding)
	{
		WINDOWPOS done = wp;
		if (!moved)
			done.flags |= SWP_NOMOVE;
		if (!sized)
			done.flags |= SWP_NOSIZE;
		sendTo(hwnd, WM_WINDOWPOSCHANGED, 0, reinterpret_cast<LPARAM>(&done), true);
		// DefWindowProc(WM_WINDOWPOSCHANGED) sends WM_SIZE / WM_MOVE
	}
	updateFullscreen(hwnd);
}

extern "C" BOOL SetWindowPos(HWND hwnd, HWND insertAfter, int x, int y, int cx, int cy, UINT flags)
{
	if (!checkedWindow(hwnd))
		return FALSE;
	applyWindowPos(hwnd, insertAfter, x, y, cx, cy, flags);
	return TRUE;
}

extern "C" BOOL MoveWindow(HWND hwnd, int x, int y, int width, int height, BOOL repaint)
{
	return SetWindowPos(hwnd, 0, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE | (repaint ? 0 : SWP_NOREDRAW));
}

extern "C" BOOL ShowWindow(HWND hwnd, int command)
{
	bool wasVisible = false;
	{
		Guard g;
		Window const *const w = checkedWindow(hwnd);
		if (!w)
			return FALSE;
		wasVisible = w->visible;
	}
	switch (command)
	{
		case SW_HIDE:
			if (!wasVisible)
				return FALSE;
			sendTo(hwnd, WM_SHOWWINDOW, FALSE, 0, true);
			applyWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_HIDEWINDOW | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
			return TRUE;
		case SW_MINIMIZE:
		case SW_SHOWMINIMIZED:
		case SW_SHOWMINNOACTIVE:
			// A canvas cannot be minimized; the state is recorded (IsIconic) as on Windows.
			{
				Guard g;
				Window *const w = windowOf(hwnd);
				if (w)
					w->style |= WS_MINIMIZE;
			}
			if (!wasVisible)
				applyWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_SHOWWINDOW | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
			if (command == SW_MINIMIZE && s_activeWindow == hwnd)
				deactivate(hwnd, false);
			updateFullscreen(hwnd);
			return wasVisible ? TRUE : FALSE;
		case SW_SHOWMAXIMIZED:
			{
				Guard g;
				Window *const w = windowOf(hwnd);
				if (w)
					w->style = (w->style | WS_MAXIMIZE) & ~WS_MINIMIZE;
			}
			if (!wasVisible)
				sendTo(hwnd, WM_SHOWWINDOW, TRUE, 0, true);
			applyWindowPos(hwnd, 0, 0, 0, s_monitorWidth, s_monitorHeight, SWP_SHOWWINDOW | SWP_NOZORDER | SWP_FRAMECHANGED);
			return wasVisible ? TRUE : FALSE;
		default:
			{
				Guard g;
				Window *const w = windowOf(hwnd);
				if (w && (command == SW_RESTORE || command == SW_SHOWNORMAL))
					w->style &= ~(WS_MINIMIZE | WS_MAXIMIZE);
			}
			if (!wasVisible)
				sendTo(hwnd, WM_SHOWWINDOW, TRUE, 0, true);
			applyWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_SHOWWINDOW | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER |
				((command == SW_SHOWNA || command == SW_SHOWNOACTIVATE) ? SWP_NOACTIVATE : 0));
			return wasVisible ? TRUE : FALSE;
	}
}

extern "C" BOOL UpdateWindow(HWND hwnd)
{
	bool paint = false;
	{
		Guard g;
		Window const *const w = checkedWindow(hwnd);
		if (!w)
			return FALSE;
		paint = w->invalid && w->visible;
	}
	if (paint)
		sendTo(hwnd, WM_PAINT, 0, 0, true);
	return TRUE;
}

extern "C" BOOL GetWindowRect(HWND hwnd, LPRECT rect)
{
	if (hwnd == GetDesktopWindow())
	{
		rect->left = rect->top = 0;
		rect->right = s_monitorWidth;
		rect->bottom = s_monitorHeight;
		return TRUE;
	}
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !rect)
		return FALSE;
	*rect = w->rect;
	return TRUE;
}

extern "C" BOOL GetClientRect(HWND hwnd, LPRECT rect)
{
	if (hwnd == GetDesktopWindow())
		return GetWindowRect(hwnd, rect);
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !rect)
		return FALSE;
	RECT c;
	clientRectScreen(w, c);
	rect->left = rect->top = 0;
	rect->right = c.right - c.left;
	rect->bottom = c.bottom - c.top;
	return TRUE;
}

extern "C" BOOL ClientToScreen(HWND hwnd, LPPOINT point)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !point)
		return FALSE;
	RECT c;
	clientRectScreen(w, c);
	point->x += c.left;
	point->y += c.top;
	return TRUE;
}

extern "C" BOOL ScreenToClient(HWND hwnd, LPPOINT point)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !point)
		return FALSE;
	RECT c;
	clientRectScreen(w, c);
	point->x -= c.left;
	point->y -= c.top;
	return TRUE;
}

extern "C" int MapWindowPoints(HWND from, HWND to, LPPOINT points, UINT count)
{
	POINT origin = { 0, 0 };
	if (from)
		ClientToScreen(from, &origin);
	POINT target = { 0, 0 };
	if (to)
		ClientToScreen(to, &target);
	LONG const dx = origin.x - target.x;
	LONG const dy = origin.y - target.y;
	for (UINT i = 0; i < count; ++i)
	{
		points[i].x += dx;
		points[i].y += dy;
	}
	return static_cast<int>(MAKELONG(static_cast<WORD>(static_cast<short>(dx)), static_cast<WORD>(static_cast<short>(dy))));
}

extern "C" BOOL AdjustWindowRectEx(LPRECT rect, DWORD style, BOOL, DWORD exStyle)
{
	if (!rect)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	RECT i;
	nonClientInsets(style, exStyle, i);
	rect->left -= i.left;
	rect->top -= i.top;
	rect->right += i.right;
	rect->bottom += i.bottom;
	return TRUE;
}

extern "C" BOOL AdjustWindowRect(LPRECT rect, DWORD style, BOOL menu)
{
	return AdjustWindowRectEx(rect, style, menu, 0);
}

// RT-06-01: one pointer-sized implementation; the 32-bit calls truncate its value, as Win64's do.
extern "C" LONG_PTR GetWindowLongPtrA(HWND hwnd, int index)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w)
		return 0;
	switch (index)
	{
		case GWL_WNDPROC:    return reinterpret_cast<LONG_PTR>(w->proc);
		case GWL_HINSTANCE:  return reinterpret_cast<LONG_PTR>(s_classes[w->cls].data.hInstance);
		case GWL_HWNDPARENT: return reinterpret_cast<LONG_PTR>(w->parent);
		case GWL_STYLE:      return static_cast<LONG>(w->style | (w->visible ? WS_VISIBLE : 0));
		case GWL_EXSTYLE:    return static_cast<LONG>(w->exStyle);
		case GWL_USERDATA:   return w->userData;
		case GWL_ID:         return w->id;
		default:
			setError(ERROR_INVALID_INDEX);
			return 0;
	}
}

extern "C" LONG GetWindowLongA(HWND hwnd, int index)
{
	return static_cast<LONG>(GetWindowLongPtrA(hwnd, index));
}

extern "C" LONG_PTR SetWindowLongPtrA(HWND hwnd, int index, LONG_PTR value)
{
	Guard g;
	Window *const w = checkedWindow(hwnd);
	if (!w)
		return 0;
	LONG_PTR previous = 0;
	switch (index)
	{
		case GWL_WNDPROC:
			previous = reinterpret_cast<LONG_PTR>(w->proc);
			w->proc = reinterpret_cast<WNDPROC>(value);
			break;
		case GWL_STYLE:
			// WM_STYLECHANGING/CHANGED are sent by Windows; the client only changes style
			// before SetWindowPos(SWP_FRAMECHANGED), which applies it.
			previous = static_cast<LONG>(w->style);
			w->style = static_cast<DWORD>(value) & ~WS_VISIBLE;
			break;
		case GWL_EXSTYLE:
			previous = static_cast<LONG>(w->exStyle);
			w->exStyle = static_cast<DWORD>(value);
			break;
		case GWL_USERDATA:
			previous = w->userData;
			w->userData = value;
			break;
		case GWL_ID:
			previous = w->id;
			w->id = static_cast<LONG>(value);
			break;
		default:
			setError(ERROR_INVALID_INDEX);
			return 0;
	}
	setError(ERROR_SUCCESS);
	return previous;
}

extern "C" LONG SetWindowLongA(HWND hwnd, int index, LONG value)
{
	// a 32-bit value sign-extends into the pointer-sized slot (Win64 SetWindowLongA)
	return static_cast<LONG>(SetWindowLongPtrA(hwnd, index, value));
}

extern "C" ULONG_PTR GetClassLongPtrA(HWND hwnd, int index)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w)
		return 0;
	switch (index)
	{
		case GCL_HICON:   return reinterpret_cast<ULONG_PTR>(s_classes[w->cls].data.hIcon);
		case GCL_HCURSOR: return reinterpret_cast<ULONG_PTR>(s_classes[w->cls].data.hCursor);
		default:
			setError(ERROR_INVALID_INDEX);
			return 0;
	}
}

extern "C" DWORD GetClassLong(HWND hwnd, int index)
{
	return static_cast<DWORD>(GetClassLongPtrA(hwnd, index));
}

extern "C" ULONG_PTR SetClassLongPtrA(HWND hwnd, int index, LONG_PTR value)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w)
		return 0;
	ULONG_PTR previous = 0;
	switch (index)
	{
		case GCL_HICON:
			previous = reinterpret_cast<ULONG_PTR>(s_classes[w->cls].data.hIcon);
			s_classes[w->cls].data.hIcon = reinterpret_cast<HICON>(value);
			return previous;
		case GCL_HCURSOR:
			previous = reinterpret_cast<ULONG_PTR>(s_classes[w->cls].data.hCursor);
			s_classes[w->cls].data.hCursor = reinterpret_cast<HCURSOR>(value);
			return previous;
		default:
			setError(ERROR_INVALID_INDEX);
			return 0;
	}
}

extern "C" DWORD SetClassLong(HWND hwnd, int index, LONG value)
{
	return static_cast<DWORD>(SetClassLongPtrA(hwnd, index, value));
}

// Messages to the page with a text: the page frees the copy, so the game thread need not wait for the page.
// swg_win32_page_no_wait ([SharedFoundation] pageMessagesNoWait, default on): 0 waits until the page is done.
extern "C" { int swg_win32_page_no_wait = 1; }

static char *pageText(char const *text)
{
	size_t const size = strlen(text) + 1;
	char *const copy = static_cast<char *>(malloc(size));
	return copy ? static_cast<char *>(memcpy(copy, text, size)) : 0;
}

static void pageMessageSent()
{
	if (!swg_win32_page_no_wait)
		MAIN_THREAD_EM_ASM({ ; });   // runs after the messages before it
}

extern "C" BOOL SetWindowTextA(HWND hwnd, LPCSTR text)
{
	bool main = false;
	{
		Guard g;
		Window *const w = checkedWindow(hwnd);
		if (!w)
			return FALSE;
		strncpy(w->text, text ? text : "", sizeof(w->text) - 1);
		w->text[sizeof(w->text) - 1] = '\0';
		main = hwnd == s_mainWindow;
	}
	if (main)
	{
		// the main window's title is the document title (the taskbar text on Windows)
		char utf8[1024];
		WCHAR wide[256];
		int const n = MultiByteToWideChar(CP_ACP, 0, text ? text : "", -1, wide, 256);
		WideCharToMultiByte(CP_UTF8, 0, wide, n, utf8, sizeof(utf8), 0, 0);
		utf8[sizeof(utf8) - 1] = '\0';
		if (char *const copy = pageText(utf8))
		{
			MAIN_THREAD_ASYNC_EM_ASM({ document.title = UTF8ToString($0); _free($0); }, copy);
			pageMessageSent();
		}
	}
	return TRUE;
}

extern "C" int GetWindowTextA(HWND hwnd, LPSTR text, int maxCount)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !text || maxCount <= 0)
		return 0;
	strncpy(text, w->text, static_cast<size_t>(maxCount - 1));
	text[maxCount - 1] = '\0';
	return static_cast<int>(strlen(text));
}

extern "C" BOOL GetWindowPlacement(HWND hwnd, WINDOWPLACEMENT *placement)
{
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w || !placement)
		return FALSE;
	placement->length = sizeof(WINDOWPLACEMENT);
	placement->flags = 0;
	placement->showCmd = !w->visible ? SW_HIDE : (w->style & WS_MINIMIZE) ? SW_SHOWMINIMIZED : (w->style & WS_MAXIMIZE) ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
	placement->ptMinPosition.x = placement->ptMinPosition.y = -1;
	placement->ptMaxPosition.x = placement->ptMaxPosition.y = -1;
	placement->rcNormalPosition = w->rect;
	return TRUE;
}

extern "C" BOOL SetWindowPlacement(HWND hwnd, const WINDOWPLACEMENT *placement)
{
	if (!placement)
		return FALSE;
	RECT const r = placement->rcNormalPosition;
	SetWindowPos(hwnd, 0, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
	return ShowWindow(hwnd, static_cast<int>(placement->showCmd)) || TRUE;
}

extern "C" BOOL InvalidateRect(HWND hwnd, const RECT *, BOOL)
{
	Guard g;
	if (!hwnd)
	{
		for (int i = 0; i < cs_maxWindows; ++i)
			if (s_windows[i].used)
				s_windows[i].invalid = true;
		return TRUE;
	}
	Window *const w = checkedWindow(hwnd);
	if (!w)
		return FALSE;
	w->invalid = true;
	Queue *const q = queueFor(w->thread, false);
	if (q)
		wakeQueue(q);
	return TRUE;
}

extern "C" BOOL ValidateRect(HWND hwnd, const RECT *)
{
	Guard g;
	Window *const w = windowOf(hwnd);
	if (w)
		w->invalid = false;
	return TRUE;
}

extern "C" BOOL EnableWindow(HWND hwnd, BOOL enable)
{
	bool wasDisabled = false;
	{
		Guard g;
		Window *const w = checkedWindow(hwnd);
		if (!w)
			return FALSE;
		wasDisabled = !w->enabled;
		w->enabled = enable != FALSE;
		if (enable)
			w->style &= ~WS_DISABLED;
		else
			w->style |= WS_DISABLED;
	}
	if (wasDisabled != !enable)
		sendTo(hwnd, WM_ENABLE, enable, 0, true);
	return wasDisabled ? TRUE : FALSE;
}

extern "C" BOOL FlashWindow(HWND hwnd, BOOL)
{
	return IsWindow(hwnd) && s_activeWindow == hwnd ? TRUE : FALSE;
}

extern "C" BOOL BringWindowToTop(HWND hwnd)
{
	return SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
}

extern "C" BOOL OpenIcon(HWND hwnd)
{
	return ShowWindow(hwnd, SW_RESTORE) || TRUE;
}

extern "C" BOOL CloseWindow(HWND hwnd)
{
	ShowWindow(hwnd, SW_MINIMIZE);
	return TRUE;
}

// ======================================================================
// Messages: posting

static bool postEntry(DWORD thread, Entry const &e, bool front)
{
	Guard g;
	Queue *const q = queueFor(thread, true);
	if (!q)
		return false;
	bool const ok = (e.kind == EK_input) ? q->input.push(e) : (front ? q->posted.pushFront(e) : q->posted.push(e));
	wakeQueue(q);
	return ok;
}

extern "C" BOOL PostMessageA(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
{
	DWORD thread = GetCurrentThreadId();
	if (hwnd)
	{
		if (hwnd == HWND_BROADCAST)
			hwnd = s_mainWindow;
		Guard g;
		Window const *const w = windowOf(hwnd);
		if (!w)
		{
			setError(ERROR_INVALID_WINDOW_HANDLE);
			return FALSE;
		}
		thread = w->thread;
	}
	Entry e;
	memset(&e, 0, sizeof(e));
	e.kind = EK_posted;
	e.msg.hwnd = hwnd;
	e.msg.message = message;
	e.msg.wParam = wParam;
	e.msg.lParam = lParam;
	e.msg.time = now();
	e.msg.pt = s_cursor;
	if (!postEntry(thread, e, false))
	{
		setError(ERROR_NOT_ENOUGH_QUOTA);
		return FALSE;
	}
	return TRUE;
}

extern "C" BOOL PostThreadMessage(DWORD threadId, UINT message, WPARAM wParam, LPARAM lParam)
{
	{
		Guard g;
		if (!queueFor(threadId, false))
		{
			setError(ERROR_INVALID_THREAD_ID);
			return FALSE;
		}
	}
	Entry e;
	memset(&e, 0, sizeof(e));
	e.kind = EK_posted;
	e.msg.message = message;
	e.msg.wParam = wParam;
	e.msg.lParam = lParam;
	e.msg.time = now();
	e.msg.pt = s_cursor;
	return postEntry(threadId, e, false) ? TRUE : FALSE;
}

extern "C" LRESULT SendMessageA(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
{
	if (hwnd == HWND_BROADCAST)
		hwnd = s_mainWindow;
	return sendTo(hwnd, message, wParam, lParam, true);
}

extern "C" void PostQuitMessage(int exitCode)
{
	Guard g;
	Queue *const q = queueFor(GetCurrentThreadId(), true);
	if (!q)
		return;
	q->quit = true;
	q->quitCode = exitCode;
	wakeQueue(q);
}

// ======================================================================
// Messages: retrieval

namespace
{
	bool matches(MSG const &m, HWND hwnd, UINT minimum, UINT maximum)
	{
		if (hwnd == reinterpret_cast<HWND>(static_cast<intptr_t>(-1)))
		{
			if (m.hwnd)
				return false;
		}
		else if (hwnd && m.hwnd != hwnd)
			return false;
		if (minimum == 0 && maximum == 0)
			return true;
		return m.message >= minimum && m.message <= maximum;
	}

	bool isKeyMessage(UINT m)
	{
		return m == WM_KEYDOWN || m == WM_KEYUP || m == WM_SYSKEYDOWN || m == WM_SYSKEYUP;
	}

	bool isMouseMessage(UINT m)
	{
		return m >= WM_MOUSEFIRST && m <= WM_MOUSELAST;
	}

	// Called with the lock held, when a keyboard message is removed from the queue.
	void updateKeyState(Queue *q, Entry const &e)
	{
		UINT const vk = static_cast<UINT>(e.msg.wParam) & 0xFF;
		bool const down = e.msg.message == WM_KEYDOWN || e.msg.message == WM_SYSKEYDOWN;
		bool const extended = (e.msg.lParam & (1 << 24)) != 0;
		UINT const scan = (static_cast<UINT>(e.msg.lParam) >> 16) & 0xFF;
		UINT specific = 0;
		if (vk == VK_SHIFT)
			specific = (scan == 0x36) ? VK_RSHIFT : VK_LSHIFT;
		else if (vk == VK_CONTROL)
			specific = extended ? VK_RCONTROL : VK_LCONTROL;
		else if (vk == VK_MENU)
			specific = extended ? VK_RMENU : VK_LMENU;
		UINT const keys[2] = { vk, specific };
		for (int i = 0; i < 2; ++i)
		{
			UINT const k = keys[i];
			if (!k)
				continue;
			if (down)
			{
				if (!(q->keyState[k] & 0x80))
					q->keyState[k] ^= 0x01;   // toggle on each press
				q->keyState[k] |= 0x80;
			}
			else
				q->keyState[k] &= static_cast<BYTE>(~0x80);
		}
		if (specific)
		{
			// the generic key is down while either side is down
			UINT l = 0;
			UINT r = 0;
			if (vk == VK_SHIFT) { l = VK_LSHIFT; r = VK_RSHIFT; }
			else if (vk == VK_CONTROL) { l = VK_LCONTROL; r = VK_RCONTROL; }
			else { l = VK_LMENU; r = VK_RMENU; }
			if ((q->keyState[l] & 0x80) || (q->keyState[r] & 0x80))
				q->keyState[vk] |= 0x80;
			else
				q->keyState[vk] &= static_cast<BYTE>(~0x80);
		}
		q->lastKey = e.msg;
		q->lastKeyChars[0] = e.chars[0];
		q->lastKeyChars[1] = e.chars[1];
		q->lastKeyCharCount = e.charCount;
		q->lastKeyDead = e.dead;
		q->lastKeyValid = true;
	}

	void updateMouseButtonState(Queue *q, UINT message)
	{
		switch (message)
		{
			case WM_LBUTTONDOWN: case WM_LBUTTONDBLCLK: q->keyState[VK_LBUTTON] |= 0x80; break;
			case WM_LBUTTONUP:   q->keyState[VK_LBUTTON] &= static_cast<BYTE>(~0x80); break;
			case WM_RBUTTONDOWN: case WM_RBUTTONDBLCLK: q->keyState[VK_RBUTTON] |= 0x80; break;
			case WM_RBUTTONUP:   q->keyState[VK_RBUTTON] &= static_cast<BYTE>(~0x80); break;
			case WM_MBUTTONDOWN: case WM_MBUTTONDBLCLK: q->keyState[VK_MBUTTON] |= 0x80; break;
			case WM_MBUTTONUP:   q->keyState[VK_MBUTTON] &= static_cast<BYTE>(~0x80); break;
			default: break;
		}
	}

	DWORD nextTimerDue(Queue *q, DWORD current, bool &any)
	{
		any = false;
		DWORD best = 0xFFFFFFFF;
		for (int i = 0; i < cs_maxTimers; ++i)
			if (q->timers[i].used)
			{
				any = true;
				DWORD const wait = (static_cast<int>(q->timers[i].due - current) <= 0) ? 0 : (q->timers[i].due - current);
				if (wait < best)
					best = wait;
			}
		return best;
	}
}

// Finds the next message for (hwnd, min, max). Sent messages are processed
// first (without returning). Returns true with *msg filled; 'remove'
// removes it. 'mouseNeedsSetCursor' tells the caller to send WM_SETCURSOR.
static bool findMessage(Queue *q, MSG *msg, HWND hwnd, UINT minimum, UINT maximum, bool remove, bool &needsSetCursor, bool &needsMouseActivate)
{
	needsSetCursor = false;
	needsMouseActivate = false;
	processSent(q);
	Guard g;
	// posted
	for (int i = 0; i < q->posted.count; ++i)
		if (matches(q->posted.at(i).msg, hwnd, minimum, maximum))
		{
			*msg = q->posted.at(i).msg;
			if (remove)
			{
				if (q->posted.at(i).order)
					q->lastMessageOrder = q->posted.at(i).order;
				q->posted.removeAt(i);
			}
			return true;
		}
	// input
	for (int i = 0; i < q->input.count; ++i)
	{
		Entry &e = q->input.at(i);
		if (!matches(e.msg, hwnd, minimum, maximum))
			continue;
		*msg = e.msg;
		if (isMouseMessage(e.msg.message) || e.msg.message == WM_NCMOUSEMOVE)
		{
			needsSetCursor = true;
			needsMouseActivate = (e.msg.message == WM_LBUTTONDOWN || e.msg.message == WM_RBUTTONDOWN || e.msg.message == WM_MBUTTONDOWN) && s_activeWindow != e.msg.hwnd;
		}
		if (remove)
		{
			if (e.order)
				q->lastMessageOrder = e.order;
			if (isKeyMessage(e.msg.message))
				updateKeyState(q, e);
			else
				updateMouseButtonState(q, e.msg.message);
			q->input.removeAt(i);
		}
		return true;
	}
	// WM_QUIT
	if (q->quit && (minimum == 0 && maximum == 0 ? true : (WM_QUIT >= minimum && WM_QUIT <= maximum)))
	{
		memset(msg, 0, sizeof(*msg));
		msg->message = WM_QUIT;
		msg->wParam = static_cast<WPARAM>(q->quitCode);
		msg->time = now();
		msg->pt = s_cursor;
		if (remove)
			q->quit = false;
		return true;
	}
	// WM_PAINT
	if (minimum == 0 && maximum == 0 ? true : (WM_PAINT >= minimum && WM_PAINT <= maximum))
		for (int i = 0; i < cs_maxWindows; ++i)
		{
			Window const &w = s_windows[i];
			if (w.used && w.thread == q->thread && w.invalid && w.visible && (!hwnd || hwnd == w.hwnd))
			{
				memset(msg, 0, sizeof(*msg));
				msg->hwnd = w.hwnd;
				msg->message = WM_PAINT;
				msg->time = now();
				msg->pt = s_cursor;
				return true;   // stays until validated (BeginPaint / DefWindowProc)
			}
		}
	// WM_TIMER
	if (minimum == 0 && maximum == 0 ? true : (WM_TIMER >= minimum && WM_TIMER <= maximum))
	{
		DWORD const t = now();
		for (int i = 0; i < cs_maxTimers; ++i)
		{
			Timer &timer = q->timers[i];
			if (timer.used && static_cast<int>(timer.due - t) <= 0 && (!hwnd || hwnd == timer.hwnd))
			{
				memset(msg, 0, sizeof(*msg));
				msg->hwnd = timer.hwnd;
				msg->message = WM_TIMER;
				msg->wParam = timer.id;
				msg->lParam = reinterpret_cast<LPARAM>(timer.proc);
				msg->time = t;
				msg->pt = s_cursor;
				if (remove)
					timer.due = t + timer.elapse;
				return true;
			}
		}
	}
	return false;
}

static void afterRetrieve(Queue *q, MSG const *msg, bool needsSetCursor, bool needsMouseActivate)
{
	q->lastMessageTime = msg->time;
	q->lastMessagePos = packPoint(msg->pt);
	if (needsMouseActivate && msg->hwnd)
	{
		LRESULT const r = sendTo(msg->hwnd, WM_MOUSEACTIVATE, reinterpret_cast<WPARAM>(msg->hwnd), MAKELPARAM(HTCLIENT, msg->message), true);
		if (r == MA_ACTIVATE || r == MA_ACTIVATEANDEAT)
			SetActiveWindow(msg->hwnd);
	}
	if (needsSetCursor && msg->hwnd)
		sendTo(msg->hwnd, WM_SETCURSOR, reinterpret_cast<WPARAM>(msg->hwnd),
		       MAKELPARAM(msg->message == WM_NCMOUSEMOVE ? static_cast<WORD>(msg->wParam) : HTCLIENT, msg->message), true);
}

// Message-pump heartbeat (diagnostics): shared-memory words the page reads
// directly (no proxying): [0] PeekMessage calls, [1] GetMessage calls,
// [2] last message retrieved, [3] its hwnd, [4] stack request (page sets 1;
// the next pump call logs its C stack once and stores 2), [5] pump thread id,
// [6] time of the last PeekMessage (ms, wraps; swg_win32_pump_alive).
namespace { volatile int s_pumpDiag[8]; }
// Keyboard text trace (page config SWG_INPUT_TRACE, default off): key input,
// TranslateMessage and character dispatch, to stderr. Read on the first key.
namespace { volatile int s_inputTrace = -1; }
#define SWG_INPUT_TRACE(...) do { if (s_inputTrace > 0) fprintf(stderr, "[win32 input] " __VA_ARGS__); } while (0)

extern "C" EMSCRIPTEN_KEEPALIVE int *swg_win32_pump_diag() { return const_cast<int *>(s_pumpDiag); }
static void pumpBeat(int slot)
{
	__atomic_add_fetch(&s_pumpDiag[slot], 1, __ATOMIC_RELAXED);
	__atomic_store_n(&s_pumpDiag[6], static_cast<int>(GetTickCount()), __ATOMIC_RELAXED);
	s_pumpDiag[5] = static_cast<int>(GetCurrentThreadId());
	int expected = 1;
	if (__atomic_compare_exchange_n(&s_pumpDiag[4], &expected, 2, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST))
		emscripten_log(EM_LOG_C_STACK | EM_LOG_CONSOLE, "[win32] message pump stack (thread %d):", s_pumpDiag[5]);
}
static void pumpSeen(MSG const *msg)
{
	__atomic_store_n(&s_pumpDiag[2], static_cast<int>(msg->message), __ATOMIC_RELAXED);
	__atomic_store_n(&s_pumpDiag[3], static_cast<int>(reinterpret_cast<intptr_t>(msg->hwnd)), __ATOMIC_RELAXED);
}

extern "C" BOOL PeekMessageA(LPMSG msg, HWND hwnd, UINT minimum, UINT maximum, UINT removeFlags)
{
	emscripten_current_thread_process_queued_calls();
	pumpBeat(0);
	Queue *const q = currentQueue();
	if (!q || !msg)
		return FALSE;
	bool setCursor = false;
	bool mouseActivate = false;
	if (!findMessage(q, msg, hwnd, minimum, maximum, (removeFlags & PM_REMOVE) != 0, setCursor, mouseActivate))
		return FALSE;
	if (removeFlags & PM_REMOVE)
		afterRetrieve(q, msg, setCursor, mouseActivate);
	pumpSeen(msg);
	return TRUE;
}

extern "C" BOOL GetMessageA(LPMSG msg, HWND hwnd, UINT minimum, UINT maximum)
{
	pumpBeat(1);
	Queue *const q = currentQueue();
	if (!q || !msg)
	{
		setError(ERROR_INVALID_PARAMETER);
		return -1;
	}
	if (hwnd && hwnd != reinterpret_cast<HWND>(static_cast<intptr_t>(-1)) && !IsWindow(hwnd))
	{
		setError(ERROR_INVALID_WINDOW_HANDLE);
		return -1;
	}
	for (;;)
	{
		emscripten_current_thread_process_queued_calls();
		int const seen = __atomic_load_n(&q->wake, __ATOMIC_SEQ_CST);
		bool setCursor = false;
		bool mouseActivate = false;
		if (findMessage(q, msg, hwnd, minimum, maximum, true, setCursor, mouseActivate))
		{
			afterRetrieve(q, msg, setCursor, mouseActivate);
			pumpSeen(msg);
			return msg->message == WM_QUIT ? FALSE : TRUE;
		}
		bool anyTimer = false;
		DWORD wait;
		{
			Guard g;
			wait = nextTimerDue(q, now(), anyTimer);
		}
		double const ms = anyTimer ? (wait < 50 ? static_cast<double>(wait) : 50.0) : 50.0;
		emscripten_futex_wait(&q->wake, static_cast<uint32_t>(seen), ms);
	}
}

extern "C" BOOL WaitMessage()
{
	Queue *const q = currentQueue();
	if (!q)
	{
		setError(ERROR_NOT_ENOUGH_MEMORY);   // no message queue for this thread (cs_maxQueues in use)
		return FALSE;
	}
	int const seen = __atomic_load_n(&q->wake, __ATOMIC_SEQ_CST);
	{
		Guard g;
		if (q->posted.count || q->input.count || q->quit || q->sent.count)
			return TRUE;
	}
	while (__atomic_load_n(&q->wake, __ATOMIC_SEQ_CST) == seen)
	{
		emscripten_current_thread_process_queued_calls();
		emscripten_futex_wait(&q->wake, static_cast<uint32_t>(seen), 50.0);
	}
	return TRUE;
}

extern "C" DWORD GetQueueStatus(UINT flags)
{
	Queue *const q = currentQueue();
	if (!q)
		return 0;
	Guard g;
	DWORD s = 0;
	if (q->posted.count)
		s |= QS_POSTMESSAGE;
	if (q->sent.count)
		s |= QS_SENDMESSAGE;
	for (int i = 0; i < q->input.count; ++i)
	{
		UINT const m = q->input.at(i).msg.message;
		if (isKeyMessage(m))
			s |= QS_KEY;
		else if (m == WM_MOUSEMOVE)
			s |= QS_MOUSEMOVE;
		else
			s |= QS_MOUSEBUTTON;
	}
	if (q->quit)
		s |= QS_POSTMESSAGE;
	for (int i = 0; i < cs_maxWindows; ++i)
		if (s_windows[i].used && s_windows[i].thread == q->thread && s_windows[i].invalid && s_windows[i].visible)
			s |= QS_PAINT;
	return MAKELONG(static_cast<WORD>(s & flags), static_cast<WORD>(s & flags));
}

extern "C" DWORD MsgWaitForMultipleObjects(DWORD count, const HANDLE *handles, BOOL waitAll, DWORD milliseconds, DWORD wakeMask)
{
	DWORD const start = now();
	for (;;)
	{
		if (count)
		{
			DWORD const r = WaitForMultipleObjects(count, handles, waitAll, 0);
			if (r != WAIT_TIMEOUT)
				return r;
		}
		if (HIWORD(GetQueueStatus(wakeMask)))
			return WAIT_OBJECT_0 + count;
		if (milliseconds != INFINITE && now() - start >= milliseconds)
			return WAIT_TIMEOUT;
		Queue *const q = currentQueue();
		emscripten_current_thread_process_queued_calls();
		if (!q)
		{
			emscripten_thread_sleep(5.0);   // no queue to wake on: poll the handles
			continue;
		}
		int const seen = __atomic_load_n(&q->wake, __ATOMIC_SEQ_CST);
		emscripten_futex_wait(&q->wake, static_cast<uint32_t>(seen), 5.0);
	}
}

extern "C" DWORD GetMessageTime()
{
	Queue *const q = currentQueue();
	return q ? q->lastMessageTime : 0;
}

// Where the message being handled stands among the DirectInput events: the number of the first DirectInput event that
// came after it. A character has its own key's number (the page tells this layer of a key first). Windows has no such
// call; DirectInput.cpp puts characters, clicks and keys back into the order they were made in.
extern "C" unsigned swg_win32_message_order()
{
	Queue *const q = currentQueue();
	return q ? q->lastMessageOrder : 0;
}

extern "C" DWORD GetMessagePos()
{
	Queue *const q = currentQueue();
	return q ? q->lastMessagePos : 0;
}

// ----------------------------------------------------------------------
// TranslateMessage: WM_CHAR / WM_SYSCHAR / WM_DEADCHAR from a key-down, with
// the characters the active layout produced (ToUnicode). Characters reach
// an ANSI window in CP_ACP; unmappable ones become '?' as GetMessageA does.

extern "C" BOOL TranslateMessage(const MSG *msg)
{
	if (!msg || (msg->message != WM_KEYDOWN && msg->message != WM_SYSKEYDOWN))
		return FALSE;
	Queue *const q = currentQueue();
	if (!q)
		return TRUE;   // no queue, so no retrieved key: as for a synthesized key message below
	unsigned short chars[2];
	int count = 0;
	bool dead = false;
	unsigned order = 0;
	{
		Guard g;
		order = q->lastMessageOrder;
		if (!q->lastKeyValid || q->lastKey.message != msg->message || q->lastKey.wParam != msg->wParam || q->lastKey.lParam != msg->lParam || q->lastKey.time != msg->time)
		{
			SWG_INPUT_TRACE("TranslateMessage vk 0x%02x: not the last retrieved key (valid %d)\n", static_cast<unsigned>(msg->wParam), q->lastKeyValid ? 1 : 0);
			return TRUE;   // a synthesized key message: TranslateMessage still returns nonzero for WM_KEYDOWN
		}
		count = q->lastKeyCharCount;
		chars[0] = q->lastKeyChars[0];
		chars[1] = q->lastKeyChars[1];
		dead = q->lastKeyDead;
	}
	SWG_INPUT_TRACE("TranslateMessage vk 0x%02x lParam 0x%08lx hwnd %p: %d char(s) 0x%04x\n", static_cast<unsigned>(msg->wParam), static_cast<unsigned long>(msg->lParam), static_cast<void *>(msg->hwnd), count, count ? chars[0] : 0);
	if (count == 0)
		return TRUE;
	bool const sys = msg->message == WM_SYSKEYDOWN;
	UINT const charMessage = dead ? (sys ? WM_SYSDEADCHAR : WM_DEADCHAR) : (sys ? WM_SYSCHAR : WM_CHAR);
	// PostMessage, in order, as Wine's NtUserTranslateMessage: the characters
	// join the end of the posted queue (posted messages are retrieved before
	// the next key's input messages, so a burst reads KEYDOWN, CHAR, KEYUP)
	for (int i = 0; i < count; ++i)
	{
		WCHAR const unit = chars[i];
		int ansi = unicodeToCp1252(unit);
		if (ansi < 0)
			ansi = '?';
		Entry e;
		memset(&e, 0, sizeof(e));
		e.kind = EK_posted;
		e.msg.hwnd = msg->hwnd;
		e.msg.message = charMessage;
		e.msg.wParam = static_cast<WPARAM>(ansi);
		e.msg.lParam = msg->lParam;
		e.msg.time = msg->time;
		e.msg.pt = msg->pt;
		e.order = order;
		postEntry(q->thread, e, false);
	}
	return TRUE;
}

extern "C" LRESULT DispatchMessageA(const MSG *msg)
{
	if (!msg)
		return 0;
	if (msg->message == WM_TIMER && msg->lParam)
	{
		TIMERPROC const proc = reinterpret_cast<TIMERPROC>(msg->lParam);
		proc(msg->hwnd, WM_TIMER, msg->wParam, msg->time);
		return 0;
	}
	if (!msg->hwnd)
		return 0;
	if (!IsWindow(msg->hwnd))
	{
		setError(ERROR_INVALID_WINDOW_HANDLE);
		return 0;
	}
	if (msg->message == WM_CHAR || msg->message == WM_SYSCHAR || msg->message == WM_DEADCHAR || msg->message == WM_KEYDOWN)
		SWG_INPUT_TRACE("DispatchMessage 0x%04x wParam 0x%02x lParam 0x%08lx hwnd %p\n", msg->message, static_cast<unsigned>(msg->wParam), static_cast<unsigned long>(msg->lParam), static_cast<void *>(msg->hwnd));
	LRESULT const r = callProc(msg->hwnd, msg->message, msg->wParam, msg->lParam);
	if (msg->message == WM_PAINT)
	{
		// Windows validates a window whose WM_PAINT handler did not
		ValidateRect(msg->hwnd, 0);
	}
	return r;
}

extern "C" LRESULT CallWindowProcA(WNDPROC proc, HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
{
	return proc ? proc(hwnd, message, wParam, lParam) : 0;
}

// ----------------------------------------------------------------------
// Timers

extern "C" UINT_PTR SetTimer(HWND hwnd, UINT_PTR id, UINT elapse, TIMERPROC proc)
{
	if (elapse < 10)
		elapse = 10;   // USER_TIMER_MINIMUM
	Guard g;
	DWORD thread = GetCurrentThreadId();
	if (hwnd)
	{
		Window const *const w = windowOf(hwnd);
		if (!w)
		{
			setError(ERROR_INVALID_WINDOW_HANDLE);
			return 0;
		}
		thread = w->thread;
	}
	Queue *const q = queueFor(thread, true);
	if (!q)
	{
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}
	static UINT_PTR s_nextTimerId = 1;
	if (!hwnd)
		id = s_nextTimerId++;
	int slot = -1;
	for (int i = 0; i < cs_maxTimers; ++i)
		if (q->timers[i].used && q->timers[i].hwnd == hwnd && q->timers[i].id == id)
			slot = i;
	if (slot < 0)
		for (int i = 0; i < cs_maxTimers; ++i)
			if (!q->timers[i].used)
			{
				slot = i;
				break;
			}
	if (slot < 0)
	{
		setError(ERROR_NO_SYSTEM_RESOURCES);
		return 0;
	}
	Timer &t = q->timers[slot];
	t.used = true;
	t.hwnd = hwnd;
	t.id = id;
	t.elapse = elapse;
	t.proc = proc;
	t.due = now() + elapse;
	wakeQueue(q);
	return hwnd ? (id ? id : 1) : id;
}

extern "C" BOOL KillTimer(HWND hwnd, UINT_PTR id)
{
	Guard g;
	for (int qi = 0; qi < cs_maxQueues; ++qi)
	{
		Queue &q = s_queues[qi];
		if (!q.used)
			continue;
		for (int i = 0; i < cs_maxTimers; ++i)
			if (q.timers[i].used && q.timers[i].hwnd == hwnd && q.timers[i].id == id)
			{
				q.timers[i].used = false;
				// a WM_TIMER already generated is removed with it (Windows removes pending ones)
				return TRUE;
			}
	}
	setError(ERROR_INVALID_PARAMETER);
	return FALSE;
}

extern "C" UINT RegisterWindowMessageA(LPCSTR name)
{
	static struct { char name[64]; } s_names[64];
	static int s_count;
	Guard g;
	if (!name || !*name)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	for (int i = 0; i < s_count; ++i)
		if (_stricmp(s_names[i].name, name) == 0)
			return 0xC000 + 0x100 + static_cast<UINT>(i);
	if (s_count == 64)
		return 0;
	strncpy(s_names[s_count].name, name, 63);
	return 0xC000 + 0x100 + static_cast<UINT>(s_count++);
}

// ======================================================================
// DefWindowProc

extern "C" LRESULT DefWindowProcA(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
{
	switch (message)
	{
		case WM_NCCREATE:
			return TRUE;
		case WM_NCCALCSIZE:
			if (lParam)
			{
				Guard g;
				Window const *const w = windowOf(hwnd);
				if (w)
				{
					RECT *const r = reinterpret_cast<RECT *>(lParam);
					RECT i;
					nonClientInsets(w->style, w->exStyle, i);
					r->left += i.left;
					r->top += i.top;
					r->right -= i.right;
					r->bottom -= i.bottom;
				}
			}
			return 0;
		case WM_NCHITTEST:
			return HTCLIENT;
		case WM_NCACTIVATE:
			return TRUE;
		case WM_ACTIVATE:
			if (LOWORD(wParam) != WA_INACTIVE && !HIWORD(wParam))
				SetFocus(hwnd);
			return 0;
		case WM_MOUSEACTIVATE:
			return MA_ACTIVATE;
		case WM_SETCURSOR:
			if (LOWORD(lParam) == HTCLIENT)
			{
				HCURSOR cursor = 0;
				{
					Guard g;
					Window const *const w = windowOf(hwnd);
					if (w)
						cursor = s_classes[w->cls].data.hCursor;
				}
				if (cursor)
				{
					SetCursor(cursor);
					return TRUE;
				}
			}
			return FALSE;
		case WM_ERASEBKGND:
			return 1;   // the canvas is owned by the renderer; nothing to erase
		case WM_PAINT:
			{
				PAINTSTRUCT ps;
				BeginPaint(hwnd, &ps);
				EndPaint(hwnd, &ps);
			}
			return 0;
		case WM_CLOSE:
			DestroyWindow(hwnd);
			return 0;
		case WM_WINDOWPOSCHANGED:
			{
				WINDOWPOS const *const wp = reinterpret_cast<WINDOWPOS const *>(lParam);
				if (wp && (!(wp->flags & SWP_NOSIZE) || !(wp->flags & SWP_NOMOVE) || (wp->flags & SWP_SHOWWINDOW)))
					sendSizeMove(hwnd);
			}
			return 0;
		case WM_GETMINMAXINFO:
			return 0;
		case WM_SYSCOMMAND:
			switch (wParam & 0xFFF0)
			{
				case SC_CLOSE:
					sendTo(hwnd, WM_CLOSE, 0, 0, true);
					return 0;
				case SC_MINIMIZE:
					ShowWindow(hwnd, SW_MINIMIZE);
					return 0;
				case SC_MAXIMIZE:
					ShowWindow(hwnd, SW_MAXIMIZE);
					return 0;
				case SC_RESTORE:
					ShowWindow(hwnd, SW_RESTORE);
					return 0;
				default:
					// SC_KEYMENU, SC_MOVE, SC_SIZE: the system menu and modal move/size loops
					// do not exist for a canvas; Windows would enter them (see NOTES-win32.md)
					return 0;
			}
		case WM_SYSKEYDOWN:
			if (wParam == VK_F4 && (lParam & (1 << 29)))
				PostMessageA(hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
			return 0;
		case WM_SYSKEYUP:
			if (wParam == VK_MENU || wParam == VK_F10)
				sendTo(hwnd, WM_SYSCOMMAND, SC_KEYMENU, 0, true);
			return 0;
		case WM_SYSCHAR:
			if (wParam != VK_RETURN && wParam != VK_ESCAPE && wParam != VK_TAB && wParam != ' ')
				sendTo(hwnd, WM_SYSCOMMAND, SC_KEYMENU, static_cast<LPARAM>(wParam), true);
			else if (wParam == ' ')
				sendTo(hwnd, WM_SYSCOMMAND, SC_KEYMENU, ' ', true);
			return 0;
		case WM_IME_COMPOSITION:
			if (lParam & GCS_RESULTSTR)
			{
				// DefWindowProc sends WM_IME_CHAR for each result character (ANSI window: CP_ACP bytes)
				Queue *const q = currentQueue();
				if (!q)
					return 0;
				unsigned short result[cs_imeTextMax];
				int length = 0;
				{
					Guard g;
					length = q->imeResultLength;
					memcpy(result, q->imeResult, sizeof(unsigned short) * static_cast<size_t>(length));
					q->imeResultLength = 0;
				}
				for (int i = 0; i < length; ++i)
				{
					int const c = unicodeToCp1252(result[i]);
					sendTo(hwnd, WM_IME_CHAR, static_cast<WPARAM>(c < 0 ? '?' : c), 1, true);
				}
			}
			return 0;
		case WM_IME_CHAR:
			// DefWindowProc posts WM_CHAR (two for a DBCS lead/trail pair)
			if (wParam & 0xFF00)
				PostMessageA(hwnd, WM_CHAR, (wParam >> 8) & 0xFF, lParam);
			PostMessageA(hwnd, WM_CHAR, wParam & 0xFF, lParam);
			return 0;
		case WM_IME_SETCONTEXT:
		case WM_IME_NOTIFY:
		case WM_IME_STARTCOMPOSITION:
		case WM_IME_ENDCOMPOSITION:
			return 0;
		case WM_SHOWWINDOW:
		case WM_SETFOCUS:
		case WM_KILLFOCUS:
		case WM_CREATE:
		case WM_DESTROY:
		case WM_NCDESTROY:
		case WM_SIZE:
		case WM_MOVE:
		case WM_ACTIVATEAPP:
		case WM_CANCELMODE:
		case WM_CAPTURECHANGED:
		case WM_ENABLE:
		case WM_DISPLAYCHANGE:
		case WM_SETTINGCHANGE:
		case WM_INPUTLANGCHANGE:
		case WM_TIMER:
		case WM_HOTKEY:
		default:
			return 0;
	}
}

// ======================================================================
// Painting / GDI (the renderer owns the canvas pixels; GDI is bookkeeping)

namespace
{
	HDC const cs_screenDc = reinterpret_cast<HDC>(static_cast<uintptr_t>(0x20000));
	HGDIOBJ const cs_stockBase = reinterpret_cast<HGDIOBJ>(static_cast<uintptr_t>(0x30000));
}

extern "C" HDC GetDC(HWND)
{
	return cs_screenDc;
}

extern "C" int ReleaseDC(HWND, HDC dc)
{
	return dc == cs_screenDc ? 1 : 0;
}

extern "C" HDC BeginPaint(HWND hwnd, LPPAINTSTRUCT paint)
{
	if (!paint)
		return 0;
	memset(paint, 0, sizeof(*paint));
	paint->hdc = cs_screenDc;
	GetClientRect(hwnd, &paint->rcPaint);
	paint->fErase = sendTo(hwnd, WM_ERASEBKGND, reinterpret_cast<WPARAM>(cs_screenDc), 0, true) ? FALSE : TRUE;
	ValidateRect(hwnd, 0);
	return cs_screenDc;
}

extern "C" BOOL EndPaint(HWND, const PAINTSTRUCT *)
{
	return TRUE;
}

extern "C" HGDIOBJ GetStockObject(int object)
{
	if (object < 0 || object > 20)
		return 0;
	return reinterpret_cast<HGDIOBJ>(reinterpret_cast<uintptr_t>(cs_stockBase) + static_cast<uintptr_t>(object));
}

// DeleteObject: Win32Gdi.cpp

extern "C" int GetDeviceCaps(HDC, int index)
{
	switch (index)
	{
		case HORZRES:    return s_monitorWidth;
		case VERTRES:    return s_monitorHeight;
		case BITSPIXEL:  return 32;
		case PLANES:     return 1;
		case LOGPIXELSX:
		case LOGPIXELSY: return 96;
		case VREFRESH:   return 60;
		default:         return 0;
	}
}

// ----------------------------------------------------------------------
// Display settings (W32-01). The "monitor" is the screen the page is on (window.screen x devicePixelRatio,
// reported by the page; the canvas box when the page has no window.screen). A browser cannot change the display
// mode, but a fullscreen canvas shows any backbuffer size scaled to the screen, as a GPU-scaled mode does natively.
// So the list is what a Windows driver offers for that monitor: the common modes that fit inside it plus the
// monitor's own, each at 32 bpp / 60 Hz, ascending (Graphics.cpp resolutionSupported walks the list by index).

namespace
{
	struct ModeSize { int w, h; };
	ModeSize const cs_commonModes[] = {
		{ 640, 480 }, { 800, 600 }, { 1024, 768 }, { 1152, 864 }, { 1280, 720 }, { 1280, 768 }, { 1280, 800 },
		{ 1280, 960 }, { 1280, 1024 }, { 1360, 768 }, { 1366, 768 }, { 1440, 900 }, { 1600, 900 }, { 1600, 1200 },
		{ 1680, 1050 }, { 1920, 1080 }, { 1920, 1200 }, { 2048, 1152 }, { 2560, 1080 }, { 2560, 1440 }, { 2560, 1600 },
		{ 3440, 1440 }, { 3840, 1600 }, { 3840, 2160 }, { 5120, 1440 }, { 5120, 2160 }, { 5120, 2880 }, { 7680, 4320 }
	};
	int const cs_maxModes = static_cast<int>(sizeof(cs_commonModes) / sizeof(cs_commonModes[0])) + 1;

	// the monitor's mode list, ascending by width then height (every listed mode fits inside the monitor, so the
	// monitor's own mode, when it is not a common one, sorts last); returns the count
	int displayModes(ModeSize *out)
	{
		int const mw = s_monitorWidth, mh = s_monitorHeight;
		int n = 0;
		bool nativeListed = false;
		for (size_t i = 0; i < sizeof(cs_commonModes) / sizeof(cs_commonModes[0]); ++i)
		{
			ModeSize const m = cs_commonModes[i];
			if (m.w > mw || m.h > mh)
				continue;
			nativeListed = nativeListed || (m.w == mw && m.h == mh);
			out[n++] = m;
		}
		if (!nativeListed)
		{
			out[n].w = mw; out[n].h = mh; ++n;
		}
		return n;
	}
}

static void fillMode(LPDEVMODE mode, int width, int height)
{
	WORD const size = mode->dmSize ? mode->dmSize : static_cast<WORD>(sizeof(DEVMODEA));
	memset(mode, 0, sizeof(DEVMODEA));
	strncpy(reinterpret_cast<char *>(mode->dmDeviceName), "\\\\.\\DISPLAY1", CCHDEVICENAME - 1);
	mode->dmSize = size;
	mode->dmSpecVersion = 0x0401;
	mode->dmFields = DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
	mode->dmBitsPerPel = 32;
	mode->dmPelsWidth = static_cast<DWORD>(width);
	mode->dmPelsHeight = static_cast<DWORD>(height);
	mode->dmDisplayFrequency = 60;
}

extern "C" BOOL EnumDisplaySettingsA(LPCSTR, DWORD modeNum, LPDEVMODE mode)
{
	if (!mode)
		return FALSE;
	if (modeNum == ENUM_CURRENT_SETTINGS || modeNum == ENUM_REGISTRY_SETTINGS)
	{
		fillMode(mode, s_monitorWidth, s_monitorHeight);   // the desktop runs at the monitor's own mode
		return TRUE;
	}
	ModeSize modes[cs_maxModes];
	int const n = displayModes(modes);
	if (modeNum >= static_cast<DWORD>(n))
		return FALSE;
	fillMode(mode, modes[modeNum].w, modes[modeNum].h);
	return TRUE;
}

extern "C" LONG ChangeDisplaySettingsA(LPDEVMODE mode, DWORD)
{
	if (!mode)
		return DISP_CHANGE_SUCCESSFUL;   // restore the registry mode: already current
	if ((mode->dmFields & DM_BITSPERPEL) && mode->dmBitsPerPel != 32)
		return DISP_CHANGE_BADMODE;
	DWORD const w = (mode->dmFields & DM_PELSWIDTH) ? mode->dmPelsWidth : static_cast<DWORD>(s_monitorWidth);
	DWORD const h = (mode->dmFields & DM_PELSHEIGHT) ? mode->dmPelsHeight : static_cast<DWORD>(s_monitorHeight);
	ModeSize modes[cs_maxModes];
	int const n = displayModes(modes);
	for (int i = 0; i < n; ++i)
		if (static_cast<DWORD>(modes[i].w) == w && static_cast<DWORD>(modes[i].h) == h)
			return DISP_CHANGE_SUCCESSFUL;   // the page scales the backbuffer to the screen; the monitor keeps its mode
	return DISP_CHANGE_BADMODE;
}

// ----------------------------------------------------------------------
// Monitors (one)

namespace
{
	HMONITOR const cs_monitor = reinterpret_cast<HMONITOR>(static_cast<uintptr_t>(0x00010001));
}

extern "C" HMONITOR MonitorFromWindow(HWND, DWORD)   { return cs_monitor; }
extern "C" HMONITOR MonitorFromPoint(POINT, DWORD)   { return cs_monitor; }
extern "C" HMONITOR MonitorFromRect(LPCRECT, DWORD)  { return cs_monitor; }

extern "C" BOOL GetMonitorInfoA(HMONITOR monitor, LPMONITORINFO info)
{
	if (monitor != cs_monitor || !info || (info->cbSize != sizeof(MONITORINFO) && info->cbSize != sizeof(MONITORINFOEX)))
		return FALSE;
	info->rcMonitor.left = info->rcMonitor.top = 0;
	info->rcMonitor.right = s_monitorWidth;
	info->rcMonitor.bottom = s_monitorHeight;
	info->rcWork = info->rcMonitor;
	info->dwFlags = 1;   // MONITORINFOF_PRIMARY
	if (info->cbSize == sizeof(MONITORINFOEX))
		strncpy(reinterpret_cast<MONITORINFOEX *>(info)->szDevice, "\\\\.\\DISPLAY1", CCHDEVICENAME - 1);
	return TRUE;
}

extern "C" BOOL EnumDisplayMonitors(HDC, LPCRECT, MONITORENUMPROC proc, LPARAM data)
{
	RECT r = { 0, 0, s_monitorWidth, s_monitorHeight };
	if (proc)
		proc(cs_monitor, 0, &r, data);
	return TRUE;
}

// ======================================================================
// System metrics and parameters

extern "C" int GetSystemMetrics(int index)
{
	switch (index)
	{
		case SM_CXSCREEN: case SM_CXVIRTUALSCREEN: case SM_CXMAXIMIZED: return s_monitorWidth;
		case SM_CYSCREEN: case SM_CYVIRTUALSCREEN: case SM_CYMAXIMIZED: return s_monitorHeight;
		case SM_CXFULLSCREEN: return s_monitorWidth;
		case SM_CYFULLSCREEN: return s_monitorHeight - 23;
		case SM_XVIRTUALSCREEN: case SM_YVIRTUALSCREEN: return 0;
		case SM_CMONITORS: return 1;
		case SM_SWAPBUTTON: return FALSE;   // browsers report physical buttons; the OS swap is already applied
		case SM_MOUSEPRESENT: return TRUE;
		case SM_MOUSEWHEELPRESENT: return TRUE;
		case SM_CMOUSEBUTTONS: return 5;
		case SM_CXDOUBLECLK: case SM_CYDOUBLECLK: return 4;
		case SM_CYCAPTION: return 23;
		case SM_CXBORDER: case SM_CYBORDER: return 1;
		case SM_CXFIXEDFRAME: case SM_CYFIXEDFRAME: return 3;
		case SM_CXSIZEFRAME: case SM_CYSIZEFRAME: return 4;
		case SM_CXICON: case SM_CYICON: case SM_CXCURSOR: case SM_CYCURSOR: return 32;
		case SM_CXVSCROLL: case SM_CYHSCROLL: return 17;
		case SM_CYMENU: return 20;
		case SM_CXMIN: case SM_CXMINTRACK: return 136;
		case SM_CYMIN: case SM_CYMINTRACK: return 39;
		case SM_NETWORK: return 1;
		case SM_REMOTESESSION: return 0;
		default: return 0;   // Windows returns 0 for an unknown index
	}
}

namespace
{
	BOOL s_screenSaveActive = FALSE;   // a browser tab does not run a screen saver
	STICKYKEYS s_stickyKeys = { sizeof(STICKYKEYS), 0x00000002 /*SKF_AVAILABLE*/ };
	TOGGLEKEYS s_toggleKeys = { sizeof(TOGGLEKEYS), 0x00000002 /*TKF_AVAILABLE*/ };
	FILTERKEYS s_filterKeys = { sizeof(FILTERKEYS), 0x00000002 /*FKF_AVAILABLE*/, 0, 0, 0, 0 };
	// SPI_GETMOUSE: { MouseThreshold1, MouseThreshold2, MouseSpeed } (W32-32). SetupClientObject feeds it to
	// MouseCursor::setAcceleration, which doubles/quadruples deltas when MouseSpeed > 0. Natively those deltas are
	// raw DirectInput mickeys, so the engine applies the player's "Enhance pointer precision" once. A page's
	// pointer deltas (DOM movementX/Y, pointer lock without unadjustedMovement) are already OS-adjusted with the
	// player's own setting, so the engine must not accelerate again: MouseSpeed 0 (EPP off). When the input layer
	// delivers raw counts instead (unadjustedMovement), it calls swg_win32_set_mouse_raw(1) before the client
	// installs, and the Windows default { 6, 10, 1 } (EPP on) is answered. SPI_SETMOUSE overrides either.
	int const cs_mouseAdjusted[3] = { 0, 0, 0 };
	int const cs_mouseRaw[3] = { 6, 10, 1 };
	int s_mouseParams[3] = { 0, 0, 0 };
}

extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_set_mouse_raw(int raw)
{
	memcpy(s_mouseParams, raw ? cs_mouseRaw : cs_mouseAdjusted, sizeof(s_mouseParams));
}

extern "C" BOOL SystemParametersInfoA(UINT action, UINT param, PVOID data, UINT)
{
	switch (action)
	{
		case SPI_GETSCREENSAVEACTIVE:
			if (data) *static_cast<BOOL *>(data) = s_screenSaveActive;
			return TRUE;
		case SPI_SETSCREENSAVEACTIVE:
			s_screenSaveActive = param ? TRUE : FALSE;
			return TRUE;
		case SPI_GETLOWPOWERACTIVE:
		case SPI_GETPOWEROFFACTIVE:
			if (data) *static_cast<BOOL *>(data) = FALSE;
			return TRUE;
		case SPI_SETLOWPOWERACTIVE:
		case SPI_SETPOWEROFFACTIVE:
			return TRUE;
		case SPI_GETWORKAREA:
			if (data)
			{
				RECT *const r = static_cast<RECT *>(data);
				r->left = r->top = 0;
				r->right = s_monitorWidth;
				r->bottom = s_monitorHeight;
			}
			return TRUE;
		case SPI_GETSTICKYKEYS:
			if (!data || static_cast<STICKYKEYS *>(data)->cbSize != sizeof(STICKYKEYS)) return FALSE;
			*static_cast<STICKYKEYS *>(data) = s_stickyKeys;
			return TRUE;
		case SPI_SETSTICKYKEYS:
			if (!data) return FALSE;
			s_stickyKeys = *static_cast<STICKYKEYS *>(data);
			return TRUE;
		case SPI_GETTOGGLEKEYS:
			if (!data || static_cast<TOGGLEKEYS *>(data)->cbSize != sizeof(TOGGLEKEYS)) return FALSE;
			*static_cast<TOGGLEKEYS *>(data) = s_toggleKeys;
			return TRUE;
		case SPI_SETTOGGLEKEYS:
			if (!data) return FALSE;
			s_toggleKeys = *static_cast<TOGGLEKEYS *>(data);
			return TRUE;
		case SPI_GETFILTERKEYS:
			if (!data || static_cast<FILTERKEYS *>(data)->cbSize != sizeof(FILTERKEYS)) return FALSE;
			*static_cast<FILTERKEYS *>(data) = s_filterKeys;
			return TRUE;
		case SPI_SETFILTERKEYS:
			if (!data) return FALSE;
			s_filterKeys = *static_cast<FILTERKEYS *>(data);
			return TRUE;
		case SPI_GETWHEELSCROLLLINES:
			if (data) *static_cast<UINT *>(data) = 3;
			return TRUE;
		case SPI_GETKEYBOARDDELAY:
			if (data) *static_cast<int *>(data) = 1;
			return TRUE;
		case SPI_GETKEYBOARDSPEED:
			if (data) *static_cast<DWORD *>(data) = 31;
			return TRUE;
		case SPI_GETMOUSE:
			if (!data) return FALSE;
			memcpy(data, s_mouseParams, sizeof(s_mouseParams));
			return TRUE;
		case SPI_SETMOUSE:
			if (!data) return FALSE;
			memcpy(s_mouseParams, data, sizeof(s_mouseParams));
			return TRUE;
		case SPI_GETMOUSESPEED:
			if (data) *static_cast<int *>(data) = 10;
			return TRUE;
		default:
			setError(ERROR_INVALID_PARAMETER);
			return FALSE;
	}
}

extern "C" UINT GetDoubleClickTime()
{
	return 500;
}

extern "C" BOOL SwapMouseButton(BOOL)
{
	return FALSE;   // previous state: not swapped (the setting is the OS's, outside the page)
}

// ======================================================================
// Keyboard

namespace
{
	// US 101/102 (kbdus) virtual key <-> set-1 scan code
	struct ScanEntry { BYTE vk; BYTE scan; bool extended; };
	ScanEntry const cs_scanTable[] =
	{
		{ VK_ESCAPE, 0x01, false }, { '1', 0x02, false }, { '2', 0x03, false }, { '3', 0x04, false }, { '4', 0x05, false },
		{ '5', 0x06, false }, { '6', 0x07, false }, { '7', 0x08, false }, { '8', 0x09, false }, { '9', 0x0A, false },
		{ '0', 0x0B, false }, { VK_OEM_MINUS, 0x0C, false }, { VK_OEM_PLUS, 0x0D, false }, { VK_BACK, 0x0E, false },
		{ VK_TAB, 0x0F, false }, { 'Q', 0x10, false }, { 'W', 0x11, false }, { 'E', 0x12, false }, { 'R', 0x13, false },
		{ 'T', 0x14, false }, { 'Y', 0x15, false }, { 'U', 0x16, false }, { 'I', 0x17, false }, { 'O', 0x18, false },
		{ 'P', 0x19, false }, { VK_OEM_4, 0x1A, false }, { VK_OEM_6, 0x1B, false }, { VK_RETURN, 0x1C, false },
		{ VK_LCONTROL, 0x1D, false }, { 'A', 0x1E, false }, { 'S', 0x1F, false }, { 'D', 0x20, false }, { 'F', 0x21, false },
		{ 'G', 0x22, false }, { 'H', 0x23, false }, { 'J', 0x24, false }, { 'K', 0x25, false }, { 'L', 0x26, false },
		{ VK_OEM_1, 0x27, false }, { VK_OEM_7, 0x28, false }, { VK_OEM_3, 0x29, false }, { VK_LSHIFT, 0x2A, false },
		{ VK_OEM_5, 0x2B, false }, { 'Z', 0x2C, false }, { 'X', 0x2D, false }, { 'C', 0x2E, false }, { 'V', 0x2F, false },
		{ 'B', 0x30, false }, { 'N', 0x31, false }, { 'M', 0x32, false }, { VK_OEM_COMMA, 0x33, false },
		{ VK_OEM_PERIOD, 0x34, false }, { VK_OEM_2, 0x35, false }, { VK_RSHIFT, 0x36, false }, { VK_MULTIPLY, 0x37, false },
		{ VK_LMENU, 0x38, false }, { VK_SPACE, 0x39, false }, { VK_CAPITAL, 0x3A, false },
		{ VK_F1, 0x3B, false }, { VK_F2, 0x3C, false }, { VK_F3, 0x3D, false }, { VK_F4, 0x3E, false }, { VK_F5, 0x3F, false },
		{ VK_F6, 0x40, false }, { VK_F7, 0x41, false }, { VK_F8, 0x42, false }, { VK_F9, 0x43, false }, { VK_F10, 0x44, false },
		{ VK_NUMLOCK, 0x45, false }, { VK_SCROLL, 0x46, false },
		{ VK_HOME, 0x47, false }, { VK_UP, 0x48, false }, { VK_PRIOR, 0x49, false }, { VK_SUBTRACT, 0x4A, false },
		{ VK_LEFT, 0x4B, false }, { VK_CLEAR, 0x4C, false }, { VK_RIGHT, 0x4D, false }, { VK_ADD, 0x4E, false },
		{ VK_END, 0x4F, false }, { VK_DOWN, 0x50, false }, { VK_NEXT, 0x51, false }, { VK_INSERT, 0x52, false },
		{ VK_DELETE, 0x53, false }, { VK_OEM_102, 0x56, false }, { VK_F11, 0x57, false }, { VK_F12, 0x58, false },
		{ VK_F13, 0x64, false }, { VK_F14, 0x65, false }, { VK_F15, 0x66, false }, { VK_F16, 0x67, false },
		{ VK_F17, 0x68, false }, { VK_F18, 0x69, false }, { VK_F19, 0x6A, false }, { VK_F20, 0x6B, false },
		{ VK_F21, 0x6C, false }, { VK_F22, 0x6D, false }, { VK_F23, 0x6E, false }, { VK_F24, 0x76, false },
		{ VK_NUMPAD7, 0x47, false }, { VK_NUMPAD8, 0x48, false }, { VK_NUMPAD9, 0x49, false }, { VK_NUMPAD4, 0x4B, false },
		{ VK_NUMPAD5, 0x4C, false }, { VK_NUMPAD6, 0x4D, false }, { VK_NUMPAD1, 0x4F, false }, { VK_NUMPAD2, 0x50, false },
		{ VK_NUMPAD3, 0x51, false }, { VK_NUMPAD0, 0x52, false }, { VK_DECIMAL, 0x53, false },
		{ VK_RCONTROL, 0x1D, true }, { VK_RMENU, 0x38, true }, { VK_DIVIDE, 0x35, true }, { VK_LWIN, 0x5B, true },
		{ VK_RWIN, 0x5C, true }, { VK_APPS, 0x5D, true }, { VK_SNAPSHOT, 0x37, true }, { VK_PAUSE, 0x45, false }
	};

	int scanForVk(UINT vk)
	{
		if (vk == VK_SHIFT) vk = VK_LSHIFT;
		else if (vk == VK_CONTROL) vk = VK_LCONTROL;
		else if (vk == VK_MENU) vk = VK_LMENU;
		for (size_t i = 0; i < sizeof(cs_scanTable) / sizeof(cs_scanTable[0]); ++i)
			if (cs_scanTable[i].vk == vk)
				return cs_scanTable[i].scan | (cs_scanTable[i].extended ? 0xE000 : 0);
		return 0;
	}

	UINT vkForScan(UINT scan, bool distinguishSides)
	{
		bool const extended = (scan & 0xFF00) == 0xE000 || (scan & 0xFF00) == 0xE100;
		scan &= 0xFF;
		for (size_t i = 0; i < sizeof(cs_scanTable) / sizeof(cs_scanTable[0]); ++i)
			if (cs_scanTable[i].scan == scan && cs_scanTable[i].extended == extended)
			{
				UINT vk = cs_scanTable[i].vk;
				if (vk >= VK_NUMPAD0 && vk <= VK_DECIMAL)
					continue;   // numpad scans map to the navigation key first (kbdus base VK)
				if (!distinguishSides)
				{
					if (vk == VK_LSHIFT || vk == VK_RSHIFT) vk = VK_SHIFT;
					else if (vk == VK_LCONTROL || vk == VK_RCONTROL) vk = VK_CONTROL;
					else if (vk == VK_LMENU || vk == VK_RMENU) vk = VK_MENU;
				}
				return vk;
			}
		if (extended)
			return vkForScan(scan, distinguishSides);   // e.g. extended arrows share the base scan
		return 0;
	}

	char unshiftedChar(UINT vk)
	{
		if ((vk >= '0' && vk <= '9') || (vk >= 'A' && vk <= 'Z'))
			return static_cast<char>(vk);
		switch (vk)
		{
			case VK_OEM_1: return ';';
			case VK_OEM_PLUS: return '=';
			case VK_OEM_COMMA: return ',';
			case VK_OEM_MINUS: return '-';
			case VK_OEM_PERIOD: return '.';
			case VK_OEM_2: return '/';
			case VK_OEM_3: return '`';
			case VK_OEM_4: return '[';
			case VK_OEM_5: return '\\';
			case VK_OEM_6: return ']';
			case VK_OEM_7: return '\'';
			case VK_OEM_102: return '\\';
			case VK_SPACE: return ' ';
			case VK_RETURN: return '\r';
			case VK_BACK: return '\b';
			case VK_TAB: return '\t';
			case VK_ESCAPE: return 0x1B;
			case VK_MULTIPLY: return '*';
			case VK_ADD: return '+';
			case VK_SUBTRACT: return '-';
			case VK_DECIMAL: return '.';
			case VK_DIVIDE: return '/';
			default:
				if (vk >= VK_NUMPAD0 && vk <= VK_NUMPAD9)
					return static_cast<char>('0' + (vk - VK_NUMPAD0));
				return 0;
		}
	}

	struct HotKey { bool used; HWND hwnd; int id; UINT modifiers; UINT vk; };
	HotKey s_hotKeys[16];
}

extern "C" SHORT GetKeyState(int virtualKey)
{
	Queue *const q = currentQueue();
	BYTE const s = q ? q->keyState[virtualKey & 0xFF] : 0;
	return static_cast<SHORT>(((s & 0x80) ? 0xFF80 : 0) | (s & 0x01));
}

extern "C" SHORT GetAsyncKeyState(int virtualKey)
{
	BYTE const s = __atomic_fetch_and(&s_asyncKeyState[virtualKey & 0xFF], static_cast<BYTE>(~0x01), __ATOMIC_SEQ_CST);
	if (!s_appForeground)
		return 0;   // Windows: 0 while another desktop/app has the input (UIPI); the page is not focused
	return static_cast<SHORT>(((s & 0x80) ? 0x8000 : 0) | (s & 0x01));
}

extern "C" BOOL GetKeyboardState(PBYTE keyState)
{
	Queue *const q = currentQueue();
	if (!keyState || !q)
		return FALSE;
	Guard g;
	memcpy(keyState, q->keyState, 256);
	return TRUE;
}

extern "C" BOOL SetKeyboardState(LPBYTE keyState)
{
	Queue *const q = currentQueue();
	if (!keyState || !q)
		return FALSE;
	Guard g;
	memcpy(q->keyState, keyState, 256);
	return TRUE;
}

// The active keyboard layout identifier: the page's SWG_KEYBOARD_LAYOUT
// (Module or global), default "00000409" (US). Same source and default as
// the DirectInput layer (clientDirectInput/src/linux).
namespace
{
	// W32-23 layout-name cache (lock): valid while s_layoutCachedGeneration == s_layoutGeneration
	char     s_layoutName[KL_NAMELENGTH];
	unsigned s_layoutGeneration = 1;
	unsigned s_layoutCachedGeneration;
}

extern "C" BOOL GetKeyboardLayoutNameA(LPSTR name)
{
	if (!name)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	// W32-23: the page's layout is read once and kept until the page reports a layout change
	// (swg_win32_input_lang_change, which also sends WM_INPUTLANGCHANGE), as Windows keeps the active layout
	// until an input-language switch. Only the first call after a change waits for the browser main thread.
	char buffer[KL_NAMELENGTH];
	unsigned gen;
	{
		Guard g;
		gen = s_layoutGeneration;
		if (s_layoutCachedGeneration == gen)
		{
			strcpy(name, s_layoutName);
			return TRUE;
		}
	}
	strcpy(buffer, "00000409");
	MAIN_THREAD_EM_ASM({
		var id = (typeof Module !== 'undefined' && Module['SWG_KEYBOARD_LAYOUT']) ||
		         (typeof globalThis !== 'undefined' && globalThis['SWG_KEYBOARD_LAYOUT']) || '';
		id = String(id).toUpperCase();
		if (/^[0-9A-F]{8}$/.test(id))
			stringToUTF8(id, $0, 9);
	}, buffer);
	buffer[KL_NAMELENGTH - 1] = '\0';
	{
		Guard g;
		if (s_layoutGeneration == gen)
		{
			strcpy(s_layoutName, buffer);
			s_layoutCachedGeneration = gen;
		}
	}
	strcpy(name, buffer);
	return TRUE;
}

static HKL layoutHandle()
{
	char name[KL_NAMELENGTH];
	GetKeyboardLayoutNameA(name);
	unsigned long const id = strtoul(name, 0, 16);
	unsigned long const language = id & 0xFFFF;
	unsigned long const variant = (id >> 16) & 0xFFFF;
	unsigned long const device = variant ? (0xF000 | variant) : language;   // variants use a layout-id device handle
	return reinterpret_cast<HKL>(static_cast<uintptr_t>((device << 16) | language));
}

extern "C" HKL GetKeyboardLayout(DWORD)
{
	return layoutHandle();
}

extern "C" int GetKeyboardLayoutList(int count, HKL *list)
{
	if (count > 0 && list)
		list[0] = layoutHandle();
	return 1;
}

extern "C" HKL LoadKeyboardLayout(LPCSTR, UINT)
{
	return layoutHandle();   // only the page's layout exists
}

extern "C" HKL ActivateKeyboardLayout(HKL layout, UINT)
{
	HKL const current = layoutHandle();
	if (layout != current)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	return current;
}

extern "C" UINT MapVirtualKeyA(UINT code, UINT mapType)
{
	switch (mapType)
	{
		case MAPVK_VK_TO_VSC:
			return static_cast<UINT>(scanForVk(code) & 0xFF);
		case MAPVK_VSC_TO_VK:
			return vkForScan(code, false);
		case MAPVK_VK_TO_CHAR:
			return static_cast<UINT>(static_cast<unsigned char>(unshiftedChar(code)));
		case MAPVK_VSC_TO_VK_EX:
			return vkForScan(code, true);
		default:
			return 0;
	}
}

extern "C" UINT MapVirtualKeyEx(UINT code, UINT mapType, HKL)
{
	return MapVirtualKeyA(code, mapType);
}

extern "C" int ToUnicode(UINT virtualKey, UINT, const BYTE *keyState, LPWSTR buffer, int bufferSize, UINT)
{
	// US layout translation (the page delivers layout characters with key
	// messages; this is for callers that translate on their own)
	if (!buffer || bufferSize < 1)
		return 0;
	bool const shift = keyState && ((keyState[VK_SHIFT] & 0x80) != 0);
	bool const caps = keyState && ((keyState[VK_CAPITAL] & 0x01) != 0);
	bool const control = keyState && ((keyState[VK_CONTROL] & 0x80) != 0);
	char c = unshiftedChar(virtualKey);
	if (!c)
		return 0;
	if (c >= 'A' && c <= 'Z')
	{
		if (control)
			c = static_cast<char>(c - 'A' + 1);
		else if (shift == caps)
			c = static_cast<char>(c - 'A' + 'a');
	}
	else if (shift)
	{
		static char const from[] = "1234567890-=[]\\;',./`";
		static char const to[]   = "!@#$%^&*()_+{}|:\"<>?~";
		char const *const p = strchr(from, c);
		if (p && virtualKey < VK_NUMPAD0)
			c = to[p - from];
	}
	buffer[0] = static_cast<WCHAR>(static_cast<unsigned char>(c));
	return 1;
}

extern "C" int ToAscii(UINT virtualKey, UINT scanCode, const BYTE *keyState, LPWORD character, UINT flags)
{
	WCHAR w[2];
	int const n = ToUnicode(virtualKey, scanCode, keyState, w, 2, flags);
	if (n > 0 && character)
		character[0] = w[0];
	return n;
}

extern "C" SHORT VkKeyScanA(CHAR character)
{
	unsigned char const c = static_cast<unsigned char>(character);
	if (c >= 'a' && c <= 'z')
		return static_cast<SHORT>(c - 'a' + 'A');
	if (c >= 'A' && c <= 'Z')
		return static_cast<SHORT>(0x100 | c);
	for (UINT vk = 0; vk < 256; ++vk)
		if (static_cast<unsigned char>(unshiftedChar(vk)) == c && c && !(vk >= VK_NUMPAD0 && vk <= VK_DIVIDE))
			return static_cast<SHORT>(vk);
	static char const from[] = "1234567890-=[]\\;',./`";
	static char const to[]   = "!@#$%^&*()_+{}|:\"<>?~";
	char const *const p = strchr(to, static_cast<char>(c));
	if (p && c)
		return static_cast<SHORT>(0x100 | static_cast<UINT>(VkKeyScanA(from[p - to]) & 0xFF));
	return -1;
}

extern "C" int GetKeyNameTextA(LONG lParam, LPSTR buffer, int size)
{
	if (!buffer || size <= 0)
		return 0;
	UINT const scan = (static_cast<UINT>(lParam) >> 16) & 0xFF;
	bool const extended = (lParam & (1 << 24)) != 0;
	char const *name = 0;
	static struct { UINT scan; char const *name; } const names[] =
	{
		{ 0x01, "Esc" }, { 0x0E, "Backspace" }, { 0x0F, "Tab" }, { 0x1C, "Enter" }, { 0x1D, "Ctrl" }, { 0x2A, "Shift" },
		{ 0x36, "Right Shift" }, { 0x37, "Num *" }, { 0x38, "Alt" }, { 0x39, "Space" }, { 0x3A, "Caps Lock" },
		{ 0x3B, "F1" }, { 0x3C, "F2" }, { 0x3D, "F3" }, { 0x3E, "F4" }, { 0x3F, "F5" }, { 0x40, "F6" }, { 0x41, "F7" },
		{ 0x42, "F8" }, { 0x43, "F9" }, { 0x44, "F10" }, { 0x45, "Pause" }, { 0x46, "Scroll Lock" }, { 0x47, "Num 7" },
		{ 0x48, "Num 8" }, { 0x49, "Num 9" }, { 0x4A, "Num -" }, { 0x4B, "Num 4" }, { 0x4C, "Num 5" }, { 0x4D, "Num 6" },
		{ 0x4E, "Num +" }, { 0x4F, "Num 1" }, { 0x50, "Num 2" }, { 0x51, "Num 3" }, { 0x52, "Num 0" }, { 0x53, "Num Del" },
		{ 0x54, "Sys Req" }, { 0x57, "F11" }, { 0x58, "F12" }
	};
	static struct { UINT scan; char const *name; } const extendedNames[] =
	{
		{ 0x1C, "Num Enter" }, { 0x1D, "Right Ctrl" }, { 0x35, "Num /" }, { 0x37, "Prnt Scrn" }, { 0x38, "Right Alt" },
		{ 0x45, "Num Lock" }, { 0x46, "Break" }, { 0x47, "Home" }, { 0x48, "Up" }, { 0x49, "Page Up" }, { 0x4B, "Left" },
		{ 0x4D, "Right" }, { 0x4F, "End" }, { 0x50, "Down" }, { 0x51, "Page Down" }, { 0x52, "Insert" }, { 0x53, "Delete" },
		{ 0x5B, "Left Windows" }, { 0x5C, "Right Windows" }, { 0x5D, "Application" }
	};
	if (extended)
	{
		for (size_t i = 0; i < sizeof(extendedNames) / sizeof(extendedNames[0]); ++i)
			if (extendedNames[i].scan == scan)
				name = extendedNames[i].name;
	}
	else
		for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); ++i)
			if (names[i].scan == scan)
				name = names[i].name;
	char single[2] = { 0, 0 };
	if (!name)
	{
		UINT const vk = vkForScan(scan, false);
		char const c = unshiftedChar(vk);
		if (!c)
			return 0;
		single[0] = c;
		name = single;
	}
	strncpy(buffer, name, static_cast<size_t>(size - 1));
	buffer[size - 1] = '\0';
	return static_cast<int>(strlen(buffer));
}

extern "C" BOOL RegisterHotKey(HWND hwnd, int id, UINT modifiers, UINT vk)
{
	Guard g;
	for (int i = 0; i < 16; ++i)
		if (s_hotKeys[i].used && s_hotKeys[i].modifiers == (modifiers & 0xF) && s_hotKeys[i].vk == vk)
		{
			setError(ERROR_HOTKEY_ALREADY_REGISTERED);
			return FALSE;
		}
	for (int i = 0; i < 16; ++i)
		if (!s_hotKeys[i].used)
		{
			HotKey &h = s_hotKeys[i];
			h.used = true;
			h.hwnd = hwnd;
			h.id = id;
			h.modifiers = modifiers & 0xF;
			h.vk = vk;
			return TRUE;
		}
	setError(ERROR_NOT_ENOUGH_MEMORY);
	return FALSE;
}

extern "C" BOOL UnregisterHotKey(HWND hwnd, int id)
{
	Guard g;
	for (int i = 0; i < 16; ++i)
		if (s_hotKeys[i].used && s_hotKeys[i].hwnd == hwnd && s_hotKeys[i].id == id)
		{
			s_hotKeys[i].used = false;
			return TRUE;
		}
	setError(ERROR_HOTKEY_NOT_REGISTERED);
	return FALSE;
}

// ======================================================================
// Cursor

namespace
{
	enum CursorId { CI_none, CI_arrow, CI_ibeam, CI_wait, CI_cross, CI_uparrow, CI_sizenwse, CI_sizenesw, CI_sizewe, CI_sizens, CI_sizeall, CI_no, CI_hand, CI_appstarting, CI_custom };
	HCURSOR cursorHandle(int id) { return reinterpret_cast<HCURSOR>(static_cast<uintptr_t>(0x40000 + id)); }
	HCURSOR s_cursorShape;
	int     s_showCount;     // ShowCursor counter (>= 0: shown)
	int     s_nextCustomCursor = 0x100;

	void applyCursorCss()
	{
		int id = 0;
		if (s_cursorShape)
			id = static_cast<int>(reinterpret_cast<uintptr_t>(s_cursorShape) - 0x40000);
		if (s_showCount < 0)
			id = CI_none;
		MAIN_THREAD_ASYNC_EM_ASM({
			var names = 'none default text wait crosshair default nwse-resize nesw-resize ew-resize ns-resize move not-allowed pointer progress'.split(' ');
			var css = ($0 >= 0 && $0 < names.length) ? names[$0] : 'default';
			if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.canvas) SWGWIN32.canvas.style.cursor = css;
		}, id);
	}
}

extern "C" HCURSOR LoadCursorA(HINSTANCE instance, LPCSTR name)
{
	if (instance || !IS_INTRESOURCE(name))
	{
		setError(ERROR_RESOURCE_NAME_NOT_FOUND);   // no executable resources in the browser
		return 0;
	}
	switch (reinterpret_cast<uintptr_t>(name))
	{
		case 32512: return cursorHandle(CI_arrow);
		case 32513: return cursorHandle(CI_ibeam);
		case 32514: return cursorHandle(CI_wait);
		case 32515: return cursorHandle(CI_cross);
		case 32516: return cursorHandle(CI_uparrow);
		case 32642: return cursorHandle(CI_sizenwse);
		case 32643: return cursorHandle(CI_sizenesw);
		case 32644: return cursorHandle(CI_sizewe);
		case 32645: return cursorHandle(CI_sizens);
		case 32646: return cursorHandle(CI_sizeall);
		case 32648: return cursorHandle(CI_no);
		case 32649: return cursorHandle(CI_hand);
		case 32650: return cursorHandle(CI_appstarting);
		default:
			setError(ERROR_RESOURCE_NAME_NOT_FOUND);
			return 0;
	}
}

extern "C" HICON LoadIconA(HINSTANCE instance, LPCSTR name)
{
	// IDI_* system icons exist; application icon resources (the client's IDI_ICON1) are not in the browser
	if (!instance && IS_INTRESOURCE(name) && reinterpret_cast<uintptr_t>(name) >= 32512 && reinterpret_cast<uintptr_t>(name) <= 32518)
		return reinterpret_cast<HICON>(static_cast<uintptr_t>(0x50000 + reinterpret_cast<uintptr_t>(name)));
	setError(ERROR_RESOURCE_NAME_NOT_FOUND);
	return 0;
}

extern "C" HCURSOR SetCursor(HCURSOR cursor)
{
	HCURSOR const previous = s_cursorShape;
	if (previous != cursor)
	{
		s_cursorShape = cursor;
		applyCursorCss();
	}
	return previous;
}

extern "C" HCURSOR GetCursor()
{
	return s_cursorShape;
}

extern "C" int ShowCursor(BOOL show)
{
	int const before = s_showCount;
	s_showCount += show ? 1 : -1;
	if ((before >= 0) != (s_showCount >= 0))
		applyCursorCss();
	return s_showCount;
}

extern "C" HCURSOR CreateCursor(HINSTANCE, int, int, int, int, const void *, const void *)
{
	return cursorHandle(s_nextCustomCursor++);   // drawn as the default arrow (custom shapes are not uploaded)
}

extern "C" HICON CreateIconIndirect(PICONINFO)
{
	return reinterpret_cast<HICON>(cursorHandle(s_nextCustomCursor++));
}

extern "C" BOOL DestroyCursor(HCURSOR)
{
	return TRUE;
}

extern "C" BOOL DestroyIcon(HICON)
{
	return TRUE;
}

// The canvas presents the whole main client even when it extends past
// the CSS x DPR monitor. Use its screen coordinates for virtual pointer
// bounds without changing display metrics or requesting pointer lock.
// Call with the user lock held.
static RECT cursorBounds()
{
	RECT bounds = { 0, 0, s_monitorWidth, s_monitorHeight };
	Window const *const w = windowOf(s_mainWindow);
	if (w && w->visible && !w->destroyed && !(w->style & WS_MINIMIZE))
	{
		RECT client;
		clientRectScreen(w, client);
		if (client.right > client.left && client.bottom > client.top)
		{
			if (client.left < bounds.left) bounds.left = client.left;
			if (client.top < bounds.top) bounds.top = client.top;
			if (client.right > bounds.right) bounds.right = client.right;
			if (client.bottom > bounds.bottom) bounds.bottom = client.bottom;
		}
	}
	return bounds;
}

static void clampToClip(POINT &p)
{
	RECT const r = s_clipActive ? s_clip : cursorBounds();
	if (p.x < r.left) p.x = r.left;
	if (p.y < r.top) p.y = r.top;
	if (p.x >= r.right) p.x = r.right - 1;
	if (p.y >= r.bottom) p.y = r.bottom - 1;
}

extern "C" BOOL GetCursorPos(LPPOINT point)
{
	if (!point)
	{
		setError(ERROR_NOACCESS);
		return FALSE;
	}
	Guard g;
	*point = s_cursor;
	return TRUE;
}

static void postCursorMove();   // below the page input section

extern "C" BOOL SetCursorPos(int x, int y)
{
	// The page cannot move the user's pointer; the virtual cursor moves (and,
	// under pointer lock, is the only cursor). As on Windows, a move of the
	// cursor queues a WM_MOUSEMOVE for the window under it (the capture or
	// main window here); setting the same position queues nothing.
	bool moved;
	{
		Guard g;
		POINT p = { x, y };
		clampToClip(p);
		moved = p.x != s_cursor.x || p.y != s_cursor.y;
		s_cursor = p;
	}
	if (moved)
		postCursorMove();
	return TRUE;
}

extern "C" BOOL GetCursorInfo(PCURSORINFO info)
{
	if (!info || info->cbSize != sizeof(CURSORINFO))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	info->flags = s_showCount >= 0 ? 1 /*CURSOR_SHOWING*/ : 0;
	info->hCursor = s_cursorShape;
	GetCursorPos(&info->ptScreenPos);
	return TRUE;
}

// INP-01/02 (Claude INPUT lane, 21 Dec 2026): native ClipCursor confines the OS pointer (Graphics::constrainMouseCursor
// clips to the client area whenever constrainMouseCursorToWindow is on, the default). A page can only do that with
// pointer lock, which the DirectInput layer owns (library_swg_dinput.js); it registers this hook and hears every
// change of "a clip is active", outside the user lock.
namespace { void (*volatile s_clipChangedHook)(int active); }
extern "C" void swg_win32_set_clip_changed_hook(void (*hook)(int active))
{
	s_clipChangedHook = hook;
}

extern "C" BOOL ClipCursor(const RECT *rect)
{
	bool was, now;
	{
		Guard g;
		was = s_clipActive;
		if (!rect)
			s_clipActive = false;
		else
		{
			RECT const bounds = cursorBounds();
			s_clip = *rect;
			if (s_clip.left < bounds.left) s_clip.left = bounds.left;
			if (s_clip.top < bounds.top) s_clip.top = bounds.top;
			if (s_clip.right > bounds.right) s_clip.right = bounds.right;
			if (s_clip.bottom > bounds.bottom) s_clip.bottom = bounds.bottom;
			s_clipActive = s_clip.right > s_clip.left && s_clip.bottom > s_clip.top;
			if (s_clipActive)
				clampToClip(s_cursor);
		}
		now = s_clipActive;
	}
	void (*const hook)(int) = s_clipChangedHook;
	if (hook && was != now)
		hook(now ? 1 : 0);
	return TRUE;
}

extern "C" BOOL GetClipCursor(LPRECT rect)
{
	if (!rect)
		return FALSE;
	Guard g;
	*rect = s_clipActive ? s_clip : cursorBounds();
	return TRUE;
}

extern "C" int swg_win32_get_clip_cursor(int *left, int *top, int *right, int *bottom)
{
	Guard g;
	if (!s_clipActive)
		return 0;
	if (left) *left = s_clip.left;
	if (top) *top = s_clip.top;
	if (right) *right = s_clip.right;
	if (bottom) *bottom = s_clip.bottom;
	return 1;
}

extern "C" HWND SetCapture(HWND hwnd)
{
	HWND const previous = s_captureWindow;
	s_captureWindow = hwnd;
	if (previous && previous != hwnd)
		sendTo(previous, WM_CAPTURECHANGED, 0, reinterpret_cast<LPARAM>(hwnd), true);
	return previous;
}

extern "C" BOOL ReleaseCapture()
{
	HWND const previous = s_captureWindow;
	s_captureWindow = 0;
	if (previous)
		sendTo(previous, WM_CAPTURECHANGED, 0, 0, true);
	return TRUE;
}

extern "C" HWND GetCapture()
{
	return s_captureWindow;
}

extern "C" BOOL TrackMouseEvent(LPTRACKMOUSEEVENT track)
{
	if (!track || track->cbSize != sizeof(TRACKMOUSEEVENT))
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	return TRUE;   // WM_MOUSELEAVE/HOVER are not generated (not used by the client)
}

// ======================================================================
// Menus. Popup menus would be drawn by Windows; the page has no native
// menu, so TrackPopupMenu(Ex) returns as if the user dismissed it (0).
// Only the PRODUCTION == 0 debug menu uses them.

namespace
{
	struct MenuItem { UINT flags; UINT_PTR id; char text[64]; };
	struct Menu { MenuItem items[64]; int count; };
}

extern "C" HMENU CreatePopupMenu()
{
	return reinterpret_cast<HMENU>(calloc(1, sizeof(Menu)));
}

extern "C" HMENU CreateMenu()
{
	return CreatePopupMenu();
}

extern "C" BOOL DestroyMenu(HMENU menu)
{
	if (!menu)
	{
		setError(ERROR_INVALID_MENU_HANDLE);
		return FALSE;
	}
	Menu *const m = reinterpret_cast<Menu *>(menu);
	for (int i = 0; i < m->count; ++i)
		if (m->items[i].flags & MF_POPUP)
			DestroyMenu(reinterpret_cast<HMENU>(m->items[i].id));
	free(m);
	return TRUE;
}

extern "C" BOOL InsertMenuA(HMENU menu, UINT position, UINT flags, UINT_PTR id, LPCSTR text)
{
	Menu *const m = reinterpret_cast<Menu *>(menu);
	if (!m || m->count == 64)
	{
		setError(ERROR_INVALID_MENU_HANDLE);
		return FALSE;
	}
	int index = m->count;
	if (flags & MF_BYPOSITION)
	{
		if (position != static_cast<UINT>(-1) && position < static_cast<UINT>(m->count))
			index = static_cast<int>(position);
	}
	else
		for (int i = 0; i < m->count; ++i)
			if (m->items[i].id == position)
				index = i;
	for (int i = m->count; i > index; --i)
		m->items[i] = m->items[i - 1];
	MenuItem &item = m->items[index];
	memset(&item, 0, sizeof(item));
	item.flags = flags & ~MF_BYPOSITION;
	item.id = id;
	if (text && !(flags & MF_SEPARATOR))
		strncpy(item.text, text, sizeof(item.text) - 1);
	++m->count;
	return TRUE;
}

extern "C" BOOL AppendMenuA(HMENU menu, UINT flags, UINT_PTR id, LPCSTR text)
{
	return InsertMenuA(menu, static_cast<UINT>(-1), flags | MF_BYPOSITION, id, text);
}

extern "C" int GetMenuItemCount(HMENU menu)
{
	if (!menu)
	{
		setError(ERROR_INVALID_MENU_HANDLE);
		return -1;
	}
	return reinterpret_cast<Menu *>(menu)->count;
}

extern "C" HMENU GetSubMenu(HMENU menu, int position)
{
	Menu *const m = reinterpret_cast<Menu *>(menu);
	if (!m || position < 0 || position >= m->count || !(m->items[position].flags & MF_POPUP))
		return 0;
	return reinterpret_cast<HMENU>(m->items[position].id);
}

extern "C" DWORD CheckMenuItem(HMENU menu, UINT id, UINT check)
{
	Menu *const m = reinterpret_cast<Menu *>(menu);
	if (!m)
		return static_cast<DWORD>(-1);
	for (int i = 0; i < m->count; ++i)
		if ((check & MF_BYPOSITION) ? (i == static_cast<int>(id)) : (m->items[i].id == id))
		{
			DWORD const previous = m->items[i].flags & MF_CHECKED;
			m->items[i].flags = (m->items[i].flags & ~MF_CHECKED) | (check & MF_CHECKED);
			return previous;
		}
	return static_cast<DWORD>(-1);
}

extern "C" HMENU GetSystemMenu(HWND, BOOL)
{
	return 0;   // the canvas has no system menu
}

extern "C" int TrackPopupMenuEx(HMENU menu, UINT, int, int, HWND, LPTPMPARAMS)
{
	if (!menu)
	{
		setError(ERROR_INVALID_MENU_HANDLE);
		return 0;
	}
	return 0;   // dismissed: no selection
}

extern "C" BOOL TrackPopupMenu(HMENU menu, UINT flags, int x, int y, int, HWND hwnd, const RECT *)
{
	return TrackPopupMenuEx(menu, flags, x, y, hwnd, 0);
}

// ======================================================================
// Clipboard. One system clipboard shared with the page. Formats are kept as
// Windows keeps them: what was set (CF_TEXT, CF_OEMTEXT or CF_UNICODETEXT)
// plus the other two text formats synthesized from it. The canonical copy is
// UTF-16. SetClipboardData also writes the browser clipboard (async writeText;
// Chromium needs document focus). The page refreshes this copy from its
// paste/copy events. A paste shortcut (Ctrl+V, Shift+Insert) marks a paste
// as pending; OpenClipboard on a game thread waits up to 250 ms for the
// browser's paste event, so the client reads the new text as natively (the
// Windows clipboard is synchronous).
//
// GetClipboardData returns GMEM_FIXED memory (handle == data pointer) owned
// by the clipboard, valid until the clipboard changes. ui UIClipboard.cpp:87
// reads the handle as a pointer without GlobalLock, which works natively
// because user32 copies clipboard data out into fixed memory.

namespace
{
	HWND    s_clipboardOpenBy;
	bool    s_clipboardOpen;
	HWND    s_clipboardOwner;
	DWORD   s_clipboardOwnerThread;
	WCHAR  *s_clipboardWide;           // canonical text (UTF-16, NUL-terminated), 0 = no text
	HGLOBAL s_clipboardSetHandle;      // the owner's handle (the system owns it after SetClipboardData)
	HGLOBAL s_clipboardOut[3];         // fixed copies handed out: CF_TEXT, CF_OEMTEXT, CF_UNICODETEXT
	volatile int s_clipboardPending;   // 1 while a page paste shortcut waits for its paste event

	int outSlot(UINT format)
	{
		return format == CF_TEXT ? 0 : format == CF_OEMTEXT ? 1 : format == CF_UNICODETEXT ? 2 : -1;
	}

	// with the lock held
	void clipboardClear()
	{
		for (int i = 0; i < 3; ++i)
			if (s_clipboardOut[i])
			{
				GlobalFree(s_clipboardOut[i]);
				s_clipboardOut[i] = 0;
			}
		if (s_clipboardSetHandle)
			GlobalFree(s_clipboardSetHandle);
		s_clipboardSetHandle = 0;
		free(s_clipboardWide);
		s_clipboardWide = 0;
	}

	size_t wideLength(WCHAR const *s)
	{
		size_t n = 0;
		while (s[n])
			++n;
		return n;
	}
}

extern "C" BOOL OpenClipboard(HWND owner)
{
	// a paste shortcut is on its way from the page: wait for its paste event
	// (never on the browser main thread, which delivers it)
	if (!emscripten_is_main_browser_thread() && __atomic_load_n(&s_clipboardPending, __ATOMIC_SEQ_CST))
	{
		double const deadline = emscripten_get_now() + 250.0;
		while (__atomic_load_n(&s_clipboardPending, __ATOMIC_SEQ_CST))
		{
			double const left = deadline - emscripten_get_now();
			if (left <= 0)
			{
				__atomic_store_n(&s_clipboardPending, 0, __ATOMIC_SEQ_CST);
				break;
			}
			emscripten_futex_wait(&s_clipboardPending, 1, left < 10.0 ? left : 10.0);
		}
	}
	Guard g;
	if (s_clipboardOpen && s_clipboardOwnerThread != GetCurrentThreadId())
	{
		setError(ERROR_ACCESS_DENIED);
		return FALSE;
	}
	s_clipboardOpen = true;
	s_clipboardOpenBy = owner;
	s_clipboardOwnerThread = GetCurrentThreadId();
	return TRUE;
}

extern "C" BOOL CloseClipboard()
{
	Guard g;
	if (!s_clipboardOpen)
	{
		setError(ERROR_CLIPBOARD_NOT_OPEN);
		return FALSE;
	}
	s_clipboardOpen = false;
	return TRUE;
}

extern "C" BOOL EmptyClipboard()
{
	Guard g;
	if (!s_clipboardOpen)
	{
		setError(ERROR_CLIPBOARD_NOT_OPEN);
		return FALSE;
	}
	clipboardClear();
	s_clipboardOwner = s_clipboardOpenBy;
	return TRUE;
}

extern "C" HANDLE SetClipboardData(UINT format, HANDLE memory)
{
	if (format != CF_TEXT && format != CF_OEMTEXT && format != CF_UNICODETEXT)
	{
		setError(ERROR_INVALID_PARAMETER);   // only text formats are carried to the page
		return 0;
	}
	if (!memory)
	{
		// delayed rendering (WM_RENDERFORMAT) is not offered: no client caller uses it
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	// The text, bounded by the memory size (Os::copyTextToClipboard does not
	// write a terminator; GlobalSize bounds it as Windows' conversion does).
	SIZE_T const size = GlobalSize(memory);
	void const *const data = GlobalLock(memory);
	WCHAR *wide = 0;
	if (format == CF_UNICODETEXT)
	{
		size_t const units = size / sizeof(WCHAR);
		WCHAR const *const src = static_cast<WCHAR const *>(data);
		size_t n = 0;
		while (n < units && src[n])
			++n;
		wide = static_cast<WCHAR *>(malloc(sizeof(WCHAR) * (n + 1)));
		memcpy(wide, src, sizeof(WCHAR) * n);
		wide[n] = 0;
	}
	else
	{
		char const *const src = static_cast<char const *>(data);
		size_t n = 0;
		while (n < size && src[n])
			++n;
		wide = static_cast<WCHAR *>(malloc(sizeof(WCHAR) * (n + 1)));
		int const m = n ? MultiByteToWideChar(format == CF_OEMTEXT ? CP_OEMCP : CP_ACP, 0, src, static_cast<int>(n), wide, static_cast<int>(n)) : 0;
		wide[m > 0 ? m : 0] = 0;
	}
	GlobalUnlock(memory);
	{
		Guard g;
		if (!s_clipboardOpen)
		{
			free(wide);
			setError(ERROR_CLIPBOARD_NOT_OPEN);
			return 0;
		}
		if (s_clipboardSetHandle == memory)
			s_clipboardSetHandle = 0;    // the same handle set again: keep it
		clipboardClear();
		s_clipboardWide = wide;
		s_clipboardSetHandle = memory;   // the system owns the memory from now on
		s_clipboardOwner = s_clipboardOpenBy;
	}
	// mirror to the browser clipboard
	size_t const n = wideLength(wide);
	char *const utf8 = static_cast<char *>(malloc(n * 3 + 1));
	int const u = WideCharToMultiByte(CP_UTF8, 0, wide, static_cast<int>(n), utf8, static_cast<int>(n * 3), 0, 0);
	utf8[u > 0 ? u : 0] = '\0';
	MAIN_THREAD_ASYNC_EM_ASM({
		var s = UTF8ToString($0);
		_free($0);
		// INP-32: library_swg_win32.js retries a refused write on the next user gesture
		if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.writeClipboard) { SWGWIN32.writeClipboard(s); return; }
		if (typeof SWGWIN32 !== 'undefined') SWGWIN32.clipboardText = s;
		try { if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).catch(function() {}); } catch (e) {}
	}, utf8);
	pageMessageSent();
	return memory;
}

// Page -> system clipboard (UTF-8), from the page's copy/paste events: as
// another application setting CF_UNICODETEXT. Line ends become CRLF, as text
// on the Windows clipboard has them.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_clipboard_from_page(const char *utf8)
{
	if (utf8)
	{
		int const n = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, static_cast<LPWSTR>(0), 0);
		WCHAR *const raw = static_cast<WCHAR *>(malloc(sizeof(WCHAR) * static_cast<size_t>(n > 0 ? n : 1)));
		raw[0] = 0;
		if (n > 0)
			MultiByteToWideChar(CP_UTF8, 0, utf8, -1, raw, n);
		int lf = 0;
		for (int i = 0; i < n && raw[i]; ++i)
			if (raw[i] == '\n' && (i == 0 || raw[i - 1] != '\r'))
				++lf;
		WCHAR *const wide = static_cast<WCHAR *>(malloc(sizeof(WCHAR) * static_cast<size_t>((n > 0 ? n : 1) + lf)));
		int o = 0;
		for (int i = 0; i < n && raw[i]; ++i)
		{
			if (raw[i] == '\n' && (i == 0 || raw[i - 1] != '\r'))
				wide[o++] = '\r';
			wide[o++] = raw[i];
		}
		wide[o] = 0;
		free(raw);
		Guard g;
		clipboardClear();
		s_clipboardWide = wide;
		s_clipboardOwner = 0;
	}
	__atomic_store_n(&s_clipboardPending, 0, __ATOMIC_SEQ_CST);
	emscripten_futex_wake(&s_clipboardPending, INT_MAX);
}

// The page saw a paste shortcut (1) or gave up waiting for its paste event (0).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_clipboard_pending(int pending)
{
	__atomic_store_n(&s_clipboardPending, pending ? 1 : 0, __ATOMIC_SEQ_CST);
	if (!pending)
		emscripten_futex_wake(&s_clipboardPending, INT_MAX);
}

extern "C" HANDLE GetClipboardData(UINT format)
{
	Guard g;
	if (!s_clipboardOpen)
	{
		setError(ERROR_CLIPBOARD_NOT_OPEN);
		return 0;
	}
	int const slot = outSlot(format);
	if (slot < 0 || !s_clipboardWide)
		return 0;   // format not on the clipboard (GetLastError stays as Windows leaves it)
	if (s_clipboardOut[slot])
		return s_clipboardOut[slot];
	size_t const n = wideLength(s_clipboardWide);
	HGLOBAL out = 0;
	if (format == CF_UNICODETEXT)
	{
		out = GlobalAlloc(GMEM_FIXED, sizeof(WCHAR) * (n + 1));
		if (out)
			memcpy(GlobalLock(out), s_clipboardWide, sizeof(WCHAR) * (n + 1));
	}
	else
	{
		UINT const page = format == CF_OEMTEXT ? CP_OEMCP : CP_ACP;
		int const bytes = n ? WideCharToMultiByte(page, 0, s_clipboardWide, static_cast<int>(n), 0, 0, 0, 0) : 0;
		out = GlobalAlloc(GMEM_FIXED, static_cast<SIZE_T>(bytes + 1));
		if (out)
		{
			char *const p = static_cast<char *>(GlobalLock(out));
			int const m = n ? WideCharToMultiByte(page, 0, s_clipboardWide, static_cast<int>(n), p, bytes, 0, 0) : 0;
			p[m > 0 ? m : 0] = '\0';
		}
	}
	if (out)
		GlobalUnlock(out);
	s_clipboardOut[slot] = out;
	return out;
}

extern "C" BOOL IsClipboardFormatAvailable(UINT format)
{
	Guard g;
	return (outSlot(format) >= 0 && s_clipboardWide) ? TRUE : FALSE;
}

extern "C" HWND GetClipboardOwner()
{
	return s_clipboardOwner;
}

// ======================================================================
// shell32

extern "C" HINSTANCE ShellExecuteA(HWND, LPCSTR operation, LPCSTR file, LPCSTR, LPCSTR, INT)
{
	if (!file || !*file)
		return reinterpret_cast<HINSTANCE>(static_cast<uintptr_t>(2));   // SE_ERR_FNF
	if (operation && *operation && _stricmp(operation, "open") != 0)
		return reinterpret_cast<HINSTANCE>(static_cast<uintptr_t>(31));  // SE_ERR_NOASSOC
	// GU-30: the Windows shell guesses a scheme for a scheme-less "www." address (UrlApplyScheme
	// URL_APPLY_GUESSSCHEME), so ShellExecute("open", "www.example.com") opens http://www.example.com natively.
	char guessed[2048];
	if (strncasecmp(file, "www.", 4) == 0 && strlen(file) + 8 < sizeof(guessed))
	{
		snprintf(guessed, sizeof(guessed), "http://%s", file);
		file = guessed;
	}
	bool const url = strncasecmp(file, "http://", 7) == 0 || strncasecmp(file, "https://", 8) == 0 || strncasecmp(file, "mailto:", 7) == 0;
	if (!url)
	{
		fprintf(stderr, "[win32] ShellExecute(\"%s\") -> SE_ERR_NOASSOC (no local applications in the browser)\n", file);
		return reinterpret_cast<HINSTANCE>(static_cast<uintptr_t>(31));
	}
	// Native hands the URL to the default browser and returns at once. Here a
	// new tab opens now, or, when the browser blocks a pop-up outside a user
	// gesture, at the next click or key press on the page
	// (SWGWIN32.openUrl).
	char *const copy = pageText(file);
	if (!copy)
		return 0;   // the system is out of memory
	MAIN_THREAD_ASYNC_EM_ASM({
		var url = UTF8ToString($0);
		_free($0);
		if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.openUrl) SWGWIN32.openUrl(url);
		else { try { var w = window.open(url, '_blank'); if (w) w.opener = null; } catch (e) {} }
	}, copy);
	pageMessageSent();
	return reinterpret_cast<HINSTANCE>(static_cast<uintptr_t>(42));   // > 32: success
}

// ======================================================================
// Window seam for other owners

extern "C" HWND swg_win32_main_window()
{
	return s_mainWindow;
}

// ======================================================================
// Page input (called on the browser main thread by library_swg_win32.js).
// These never block.

namespace
{
	// Posts a hardware message to the main window's queue. Mouse moves are
	// coalesced with a pending WM_MOUSEMOVE at the tail, as Windows does.
	void postInput(Entry &e)
	{
		Guard g;
		Window const *const w = windowOf(e.msg.hwnd);
		if (!w)
			return;
		Queue *const q = queueFor(w->thread, true);
		if (!q)
			return;
		if (e.msg.message == WM_MOUSEMOVE && q->input.count > 0)
		{
			Entry &last = q->input.at(q->input.count - 1);
			if (last.msg.message == WM_MOUSEMOVE && last.msg.hwnd == e.msg.hwnd)
			{
				last = e;
				wakeQueue(q);
				return;
			}
		}
		q->input.push(e);
		wakeQueue(q);
	}

	WPARAM mouseKeys()
	{
		WPARAM k = 0;
		if (s_asyncKeyState[VK_LBUTTON] & 0x80) k |= MK_LBUTTON;
		if (s_asyncKeyState[VK_RBUTTON] & 0x80) k |= MK_RBUTTON;
		if (s_asyncKeyState[VK_MBUTTON] & 0x80) k |= MK_MBUTTON;
		if (s_asyncKeyState[VK_XBUTTON1] & 0x80) k |= MK_XBUTTON1;
		if (s_asyncKeyState[VK_XBUTTON2] & 0x80) k |= MK_XBUTTON2;
		if (s_asyncKeyState[VK_SHIFT] & 0x80) k |= MK_SHIFT;
		if (s_asyncKeyState[VK_CONTROL] & 0x80) k |= MK_CONTROL;
		return k;
	}

	// The target of a mouse message at the cursor: the capture window, or
	// the main window when the cursor is over it. Returns false otherwise
	// (the cursor is over "another application").
	bool mouseTarget(HWND &hwnd, POINT &client)
	{
		hwnd = s_captureWindow ? s_captureWindow : s_mainWindow;
		Window const *const w = windowOf(hwnd);
		if (!w || !w->visible)
			return false;
		RECT c;
		clientRectScreen(w, c);
		client.x = s_cursor.x - c.left;
		client.y = s_cursor.y - c.top;
		if (!s_captureWindow && (s_cursor.x < w->rect.left || s_cursor.x >= w->rect.right || s_cursor.y < w->rect.top || s_cursor.y >= w->rect.bottom))
			return false;
		return true;
	}

	void postMouse(UINT message, WPARAM extra)
	{
		HWND hwnd;
		POINT client;
		lock();
		bool const ok = mouseTarget(hwnd, client);
		POINT const screen = s_cursor;
		unlock();
		if (!ok)
			return;
		Entry e;
		memset(&e, 0, sizeof(e));
		e.kind = EK_input;
		e.msg.hwnd = hwnd;
		e.msg.message = message;
		e.msg.time = now();
		e.msg.pt = screen;
		if (message == WM_MOUSEWHEEL || message == WM_MOUSEHWHEEL)
		{
			// wheel: screen coordinates in lParam, delta in the high word of wParam
			e.msg.wParam = MAKEWPARAM(static_cast<WORD>(mouseKeys()), static_cast<WORD>(static_cast<short>(extra)));
			e.msg.lParam = static_cast<LPARAM>(packPoint(screen));
		}
		else
		{
			e.msg.wParam = mouseKeys() | extra;
			e.msg.lParam = MAKELPARAM(static_cast<WORD>(static_cast<short>(client.x)), static_cast<WORD>(static_cast<short>(client.y)));
		}
		postInput(e);
	}

	struct ClickState { UINT message; DWORD time; POINT pt; };
	ClickState s_lastClick;
}

static void postCursorMove()
{
	postMouse(WM_MOUSEMOVE, 0);
}

// Page geometry: the canvas CSS box and the monitor (canvas box * dpr).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_geometry(int cssWidth, int cssHeight, int monitorWidth, int monitorHeight)
{
	bool changed = false;
	HWND main;
	{
		Guard g;
		s_canvasCssWidth = cssWidth > 0 ? cssWidth : 1;
		s_canvasCssHeight = cssHeight > 0 ? cssHeight : 1;
		if (monitorWidth > 0 && monitorHeight > 0 && (monitorWidth != s_monitorWidth || monitorHeight != s_monitorHeight))
		{
			s_monitorWidth = monitorWidth;
			s_monitorHeight = monitorHeight;
			changed = true;
		}
		main = s_mainWindow;
	}
	if (changed && main)
	{
		// a display resolution change: WM_DISPLAYCHANGE is sent to top-level windows
		sendTo(main, WM_DISPLAYCHANGE, 32, MAKELPARAM(monitorWidth, monitorHeight), false);
	}
}

// W32-34: the player resizes the browser window (the page's frame). Natively a frame drag runs the modal
// size/move loop: WM_ENTERSIZEMOVE first, WM_EXITSIZEMOVE when the drag ends (Os.cpp re-reads the other
// adapters' rects, then reacquires focus and runs windowPositionChanged). The page debounces its resize events
// into one such pair. Sent to the main window without waiting, as WM_DISPLAYCHANGE.
// R2-INP-05: natively only the active window is in that loop, so Os.cpp takes WM_EXITSIZEMOVE as "focused again" and
// clips the cursor. A resize while the page is not focused (another window, the address bar, a window manager) is no
// frame drag: no messages. The end is sent only after its start, and not once the focus has left.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_sizemove(int entering)
{
	static bool s_entered = false;
	HWND main;
	bool send;
	{
		Guard g;
		main = s_mainWindow;
		send = s_pageFocused && (entering || s_entered);
		s_entered = entering && send;
	}
	if (main && send)
		sendTo(main, entering ? WM_ENTERSIZEMOVE : WM_EXITSIZEMOVE, 0, 0, false);
}

// W32-35: the pointer left the canvas without pointer lock or capture. Natively the cursor then crosses the
// window frame: WM_NCMOUSEMOVE (with its WM_SETCURSOR, hit test outside the client area) reaches the window, so
// Os.cpp clears ms_mouseMoveInClient and restores the arrow. The page has no frame; the crossing is reported
// with HTNOWHERE at the last client position.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_mouse_leave()
{
	Entry e;
	memset(&e, 0, sizeof(e));
	{
		Guard g;
		if (s_captureWindow || !s_mainWindow)
			return;
		e.msg.hwnd = s_mainWindow;
		e.msg.pt = s_cursor;
	}
	e.kind = EK_input;
	e.msg.message = WM_NCMOUSEMOVE;
	e.msg.wParam = HTNOWHERE;
	e.msg.lParam = static_cast<LPARAM>(packPoint(e.msg.pt));
	e.msg.time = now();
	postInput(e);
}

// Absolute pointer position in canvas CSS pixels (no pointer lock).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_mouse_move(double cssX, double cssY)
{
	{
		Guard g;
		Window const *const w = windowOf(s_mainWindow);
		if (!w)
			return;
		RECT c;
		clientRectScreen(w, c);
		POINT p;
		p.x = c.left + static_cast<LONG>(cssX * static_cast<double>(c.right - c.left) / static_cast<double>(s_canvasCssWidth));
		p.y = c.top + static_cast<LONG>(cssY * static_cast<double>(c.bottom - c.top) / static_cast<double>(s_canvasCssHeight));
		clampToClip(p);
		if (p.x == s_cursor.x && p.y == s_cursor.y)
			return;
		s_cursor = p;
		s_lastInputTime = now();
	}
	postMouse(WM_MOUSEMOVE, 0);
}

// Relative motion under pointer lock (the cursor is virtual), in canvas CSS
// pixels (movementX/Y). Scaled to client pixels exactly as an absolute move
// is, so the cursor moves the same on-screen distance locked and unlocked;
// fractions carry over to the next event (Windows moves whole pixels).
namespace { double s_relativeRestX, s_relativeRestY; }

// R2-INP-12: the browser's page zoom (library_swg_win32.js pageZoom), without the display scale.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_page_zoom(double zoom)
{
	Guard g;
	s_pageZoom = zoom > 0.0 ? zoom : 1.0;
}

// Client pixels per unit of movementX/Y for the shown frame (vertical != 0: the other axis). The browser counts movement
// in page pixels without the page zoom, while the CSS box includes it (R2-INP-12). R2-INP-03: the DirectInput layer
// (library_swg_dinput.js) scales its counts by the same value. Natively one mickey moves the cursor one pixel at the
// default pointer speed, so a hand movement that crosses the screen turns the camera by the same angle at any size.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_win32_input_mouse_scale(int vertical)
{
	Guard g;
	Window const *const w = windowOf(s_mainWindow);
	if (!w)
		return 1.0;
	RECT c;
	clientRectScreen(w, c);
	double const scale = vertical ? static_cast<double>(c.bottom - c.top) / static_cast<double>(s_canvasCssHeight)
	                              : static_cast<double>(c.right - c.left) / static_cast<double>(s_canvasCssWidth);
	return scale > 0.0 ? scale / s_pageZoom : 1.0;
}

extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_mouse_relative(double cssDx, double cssDy)
{
	double const sx = swg_win32_input_mouse_scale(0);
	double const sy = swg_win32_input_mouse_scale(1);
	{
		Guard g;
		double const fx = cssDx * sx + s_relativeRestX;
		double const fy = cssDy * sy + s_relativeRestY;
		LONG const dx = static_cast<LONG>(fx);   // toward zero
		LONG const dy = static_cast<LONG>(fy);
		s_relativeRestX = fx - static_cast<double>(dx);
		s_relativeRestY = fy - static_cast<double>(dy);
		POINT p = { s_cursor.x + dx, s_cursor.y + dy };
		clampToClip(p);
		if (p.x == s_cursor.x && p.y == s_cursor.y)
			return;
		s_cursor = p;
		s_lastInputTime = now();
	}
	postMouse(WM_MOUSEMOVE, 0);
}

// DOM button 0..4 (left, middle, right, back, forward), down != 0.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_mouse_button(int button, int down)
{
	static UINT const downMessages[5] = { WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_RBUTTONDOWN, WM_XBUTTONDOWN, WM_XBUTTONDOWN };
	static UINT const upMessages[5]   = { WM_LBUTTONUP, WM_MBUTTONUP, WM_RBUTTONUP, WM_XBUTTONUP, WM_XBUTTONUP };
	static int const vks[5] = { VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2 };
	if (button < 0 || button > 4)
		return;
	int const vk = vks[button];
	if (down)
		__atomic_or_fetch(&s_asyncKeyState[vk], 0x81, __ATOMIC_SEQ_CST);
	else
		__atomic_and_fetch(&s_asyncKeyState[vk], static_cast<BYTE>(~0x80), __ATOMIC_SEQ_CST);
	s_lastInputTime = now();
	UINT message = down ? downMessages[button] : upMessages[button];
	WPARAM extra = (button >= 3) ? (static_cast<WPARAM>(button == 3 ? 1 : 2) << 16) : 0;   // XBUTTON1/2 in the high word
	if (down)
	{
		// double clicks: the class must have CS_DBLCLKS; same button within the time and distance
		DWORD const t = now();
		bool dbl = false;
		{
			Guard g;
			Window const *const w = windowOf(s_mainWindow);
			if (w && (s_classes[w->cls].data.style & CS_DBLCLKS) && s_lastClick.message == message &&
			    t - s_lastClick.time <= GetDoubleClickTime() && labs(s_cursor.x - s_lastClick.pt.x) <= 2 && labs(s_cursor.y - s_lastClick.pt.y) <= 2)
				dbl = true;
			s_lastClick.message = dbl ? 0 : message;
			s_lastClick.time = t;
			s_lastClick.pt = s_cursor;
		}
		if (dbl)
			message += (WM_LBUTTONDBLCLK - WM_LBUTTONDOWN);
	}
	postMouse(message, extra);
}

extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_wheel(int delta, int horizontal)
{
	s_lastInputTime = now();
	postMouse(horizontal ? WM_MOUSEHWHEEL : WM_MOUSEWHEEL, static_cast<WPARAM>(static_cast<unsigned>(delta) & 0xFFFF));
}

// Keyboard: vk = Windows virtual key (generic VK_SHIFT/CONTROL/MENU), scan
// = set-1 scan code, extended = E0 prefix, repeat = auto-repeat, chars =
// the characters this key produces with the page's layout (0..2 UTF-16
// units), dead = dead key.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_key(int down, int vk, int scan, int extended, int repeat, int char0, int char1, int charCount, int dead)
{
	vk &= 0xFF;
	if (!vk)
		return;
	if (s_inputTrace < 0)
		s_inputTrace = EM_ASM_INT({ var g = (typeof Module != 'undefined' && Module['SWG_INPUT_TRACE'] !== undefined) ? Module['SWG_INPUT_TRACE'] : globalThis['SWG_INPUT_TRACE']; return g ? 1 : 0; });
	SWG_INPUT_TRACE("key %s vk 0x%02x scan 0x%02x ext %d chars %d 0x%04x focus %p active %p main %p\n", down ? "down" : "up", vk, scan, extended, charCount, char0, static_cast<void *>(s_focusWindow), static_cast<void *>(s_activeWindow), static_cast<void *>(s_mainWindow));
	s_lastInputTime = now();
	bool const wasDown = (s_asyncKeyState[vk] & 0x80) != 0;
	int specific = 0;
	if (vk == VK_SHIFT) specific = (scan == 0x36) ? VK_RSHIFT : VK_LSHIFT;
	else if (vk == VK_CONTROL) specific = extended ? VK_RCONTROL : VK_LCONTROL;
	else if (vk == VK_MENU) specific = extended ? VK_RMENU : VK_LMENU;
	if (down)
	{
		__atomic_or_fetch(&s_asyncKeyState[vk], 0x81, __ATOMIC_SEQ_CST);
		if (specific)
			__atomic_or_fetch(&s_asyncKeyState[specific], 0x81, __ATOMIC_SEQ_CST);
	}
	else
	{
		if (specific)
			__atomic_and_fetch(&s_asyncKeyState[specific], static_cast<BYTE>(~0x80), __ATOMIC_SEQ_CST);
		bool othersDown = false;
		if (vk == VK_SHIFT) othersDown = (s_asyncKeyState[VK_LSHIFT] | s_asyncKeyState[VK_RSHIFT]) & 0x80;
		else if (vk == VK_CONTROL) othersDown = (s_asyncKeyState[VK_LCONTROL] | s_asyncKeyState[VK_RCONTROL]) & 0x80;
		else if (vk == VK_MENU) othersDown = (s_asyncKeyState[VK_LMENU] | s_asyncKeyState[VK_RMENU]) & 0x80;
		if (!othersDown)
			__atomic_and_fetch(&s_asyncKeyState[vk], static_cast<BYTE>(~0x80), __ATOMIC_SEQ_CST);
	}

	HWND target;
	{
		Guard g;
		target = s_focusWindow ? s_focusWindow : s_activeWindow;
		if (!target)
			return;   // keyboard input goes to the focus window; none: dropped (as in another app)
		// hot keys: WM_HOTKEY instead of the key-down
		if (down && !repeat)
		{
			UINT mods = 0;
			if (s_asyncKeyState[VK_MENU] & 0x80) mods |= MOD_ALT;
			if (s_asyncKeyState[VK_CONTROL] & 0x80) mods |= MOD_CONTROL;
			if (s_asyncKeyState[VK_SHIFT] & 0x80) mods |= MOD_SHIFT;
			if ((s_asyncKeyState[VK_LWIN] | s_asyncKeyState[VK_RWIN]) & 0x80) mods |= MOD_WIN;
			for (int i = 0; i < 16; ++i)
				if (s_hotKeys[i].used && s_hotKeys[i].vk == static_cast<UINT>(vk) && s_hotKeys[i].modifiers == mods)
				{
					Entry e;
					memset(&e, 0, sizeof(e));
					e.kind = EK_posted;
					e.msg.hwnd = s_hotKeys[i].hwnd;
					e.msg.message = WM_HOTKEY;
					e.msg.wParam = static_cast<WPARAM>(s_hotKeys[i].id);
					e.msg.lParam = MAKELPARAM(mods, vk);
					e.msg.time = now();
					e.msg.pt = s_cursor;
					Window const *const w = windowOf(e.msg.hwnd);
					Queue *const q = w ? queueFor(w->thread, true) : 0;
					if (q)
					{
						q->posted.push(e);
						wakeQueue(q);
					}
					return;
				}
		}
	}

	// Print Screen: Windows posts only WM_KEYUP (the key-down is the system's
	// screen capture); the async state above still sees the press.
	if (down && vk == VK_SNAPSHOT)
		return;

	bool const alt = (s_asyncKeyState[VK_MENU] & 0x80) != 0;
	bool const control = (s_asyncKeyState[VK_CONTROL] & 0x80) != 0;
	// win32k (ReactOS keyboard.c ProcessKeyEvent): F10, or Alt (the key or
	// held) without Ctrl. Ctrl+Alt (and AltGr, a fake LCtrl + RAlt) is not a
	// system key combination: WM_KEYDOWN VK_MENU, WM_KEYDOWN/WM_CHAR after.
	bool const sys = vk == VK_F10 || ((vk == VK_MENU || alt) && !control);
	UINT const message = down ? (sys ? WM_SYSKEYDOWN : WM_KEYDOWN) : (sys ? WM_SYSKEYUP : WM_KEYUP);
	LPARAM lParam = 1;                                  // repeat count
	lParam |= static_cast<LPARAM>(scan & 0xFF) << 16;
	if (extended)
		lParam |= 1 << 24;
	if (alt && sys && vk != VK_F10)
		lParam |= 1 << 29;                              // context code: ALT held
	if (down ? (wasDown || repeat) : true)
		lParam |= 1 << 30;                              // previous key state
	if (!down)
		lParam |= static_cast<LPARAM>(1u << 31);        // transition state
	Entry e;
	memset(&e, 0, sizeof(e));
	e.kind = EK_input;
	e.msg.hwnd = target;
	e.msg.message = message;
	e.msg.wParam = static_cast<WPARAM>(vk);
	e.msg.lParam = lParam;
	e.msg.time = now();
	e.msg.pt = s_cursor;
	if (down)
	{
		e.chars[0] = static_cast<unsigned short>(char0);
		e.chars[1] = static_cast<unsigned short>(char1);
		e.charCount = charCount < 0 ? 0 : (charCount > 2 ? 2 : charCount);
		e.dead = dead != 0;
	}
	e.order = swg_dinput_web_order ? swg_dinput_web_order() : 0;
	postInput(e);
}

// ----------------------------------------------------------------------
// Event time. Windows stamps input (MSG.time, and DirectInput's
// DIDEVICEOBJECTDATA.dwTimeStamp) on the GetTickCount clock: milliseconds
// since boot in clock-interrupt steps. A DOM event's timeStamp is on the page
// clock (performance.now()); Emscripten's CLOCK_MONOTONIC, the clock
// GetTickCount counts from boot (Win32Kernel.cpp), is
// performance.timeOrigin + performance.now(). swg_win32_tick_at maps a
// CLOCK_MONOTONIC moment in milliseconds (the page passes
// performance.timeOrigin + event.timeStamp) to the tick count of that moment.
// Use the kernel's captured origin and interrupt steps for both paths.

extern "C" EMSCRIPTEN_KEEPALIVE DWORD swg_win32_tick_at(double monotonicMs)
{
	return WasmWin32::eventTickCount(monotonicMs);
}

// ----------------------------------------------------------------------
// IME. With page config SWG_IME the page routes text input through a hidden
// textarea; its composition events drive one input method context (the
// imm32.dll of clientUserInterface WasmImm32.cpp calls the swg_win32_imm_*
// functions below). Message order as a Windows IME sends them to the focus
// window: WM_IME_STARTCOMPOSITION, WM_IME_COMPOSITION(GCS_COMPSTR |
// GCS_COMPATTR | GCS_CURSORPOS) per update, WM_IME_COMPOSITION(GCS_RESULTSTR)
// on commit (lParam 0 on cancel), WM_IME_ENDCOMPOSITION. The browser exposes
// no clause boundaries or conversion attributes: every composition character
// is ATTR_INPUT.
//
// Candidate list: a Windows IME keeps one candidate list in the input
// context; WM_IME_NOTIFY IMN_OPENCANDIDATE / IMN_CHANGECANDIDATE /
// IMN_CLOSECANDIDATE (lParam = bit 0, list 0) tell the window, which reads it
// with ImmGetCandidateListW (IMEManager.cpp HandleChangeCandidateList draws
// its own candidate window from it) and selects or closes it with
// ImmNotifyIME(NI_SELECTCANDIDATESTR / NI_SETCANDIDATE_PAGESTART /
// NI_CLOSECANDIDATE). The page feeds the list through
// swg_win32_input_ime_candidates (SWGWIN32.imeCandidates); a system IME's
// candidates are not visible to a page (no DOM API reports them), so with a
// system IME the list stays empty and the browser draws the system window.
//
// The input context is the one default context of the thread's windows;
// ImmAssociateContext replaces it per window (NULL: no IME for that window).

namespace
{
	enum { cs_imeMax = cs_imeTextMax };
	HIMC const cs_imeContext = reinterpret_cast<HIMC>(static_cast<uintptr_t>(0x60001));
	bool           s_imeAvailable;        // page SWG_IME: the layout has an IME
	bool           s_imeOpen = true;      // ImmGet/SetOpenStatus
	DWORD          s_imeConversion = IME_CMODE_NATIVE | IME_CMODE_FULLSHAPE;
	DWORD          s_imeSentence;
	bool           s_imeComposing;
	unsigned short s_imeComp[cs_imeMax];
	int            s_imeCompLength;
	int            s_imeCursor;
	unsigned short s_imeResult[cs_imeMax];
	int            s_imeResultLength;

	enum { cs_candMax = 64, cs_candChars = 64 };
	bool           s_candOpen;
	int            s_candCount;
	unsigned short s_cand[cs_candMax][cs_candChars + 1];   // NUL-terminated
	DWORD          s_candSelection;
	DWORD          s_candPageStart;
	DWORD          s_candPageSize = 9;   // the Microsoft IMEs' page

	HWND imeTarget()
	{
		return s_focusWindow ? s_focusWindow : s_activeWindow;
	}

	// the context a window uses (caller holds the guard)
	HIMC contextOf(HWND hwnd)
	{
		Window const *const w = windowOf(hwnd);
		if (!w || !s_imeAvailable)
			return 0;
		return w->imcSet ? w->imc : cs_imeContext;
	}

	DWORD candidateListBytes()
	{
		DWORD bytes = static_cast<DWORD>(sizeof(CANDIDATELIST) - sizeof(DWORD) + sizeof(DWORD) * static_cast<size_t>(s_candCount));
		for (int i = 0; i < s_candCount; ++i)
		{
			DWORD n = 0;
			while (s_cand[i][n])
				++n;
			bytes += (n + 1) * static_cast<DWORD>(sizeof(unsigned short));
		}
		return bytes;
	}
}

// The page reports whether it has an IME text path (SWG_IME).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_ime_available(int available)
{
	Guard g;
	s_imeAvailable = available != 0;
}

// Page composition events: kind 0 start, 1 update (text = composition,
// cursor = caret in it), 2 commit (text = result; empty = cancelled).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_ime(int kind, const unsigned short *text, int length, int cursor)
{
	HWND target;
	bool start = false;
	{
		Guard g;
		target = imeTarget();
		if (!windowOf(target) || contextOf(target) != cs_imeContext)
			return;
		if (length < 0)
			length = 0;
		if (length > cs_imeMax)
		{
			length = cs_imeMax;
			if (text[length - 1] >= 0xD800 && text[length - 1] <= 0xDBFF)
				--length;   // do not split a UTF-16 surrogate pair at the cut
		}
		if (!s_imeComposing && (kind != 2 || length > 0))
		{
			s_imeComposing = true;
			start = true;
		}
		if (kind == 1)
		{
			memcpy(s_imeComp, text, sizeof(unsigned short) * static_cast<size_t>(length));
			s_imeCompLength = length;
			s_imeCursor = cursor < 0 ? 0 : (cursor > length ? length : cursor);
		}
		else if (kind == 2)
		{
			memcpy(s_imeResult, text, sizeof(unsigned short) * static_cast<size_t>(length));
			s_imeResultLength = length;
			s_imeCompLength = 0;
			s_imeCursor = 0;
			// DefWindowProc(WM_IME_COMPOSITION) of a window without an IME hook
			// turns the result into WM_IME_CHAR
			Window const *const w = windowOf(target);
			Queue *const q = queueFor(w->thread, true);
			if (q)
			{
				memcpy(q->imeResult, text, sizeof(unsigned short) * static_cast<size_t>(length));
				q->imeResultLength = length;
			}
		}
	}
	if (start)
		sendTo(target, WM_IME_STARTCOMPOSITION, 0, 0, false);
	if (kind == 1)
		sendTo(target, WM_IME_COMPOSITION, length ? text[length - 1] : 0, GCS_COMPSTR | GCS_COMPATTR | GCS_CURSORPOS, false);
	else if (kind == 2)
	{
		bool end = false, closeCandidates = false;
		{
			Guard g;
			end = s_imeComposing;
			s_imeComposing = false;
			closeCandidates = s_candOpen;
			s_candOpen = false;
			s_candCount = 0;
		}
		// the IME closes its candidate window before it gives the result
		if (closeCandidates)
			sendTo(target, WM_IME_NOTIFY, IMN_CLOSECANDIDATE, 1, false);
		if (!end)
			return;
		sendTo(target, WM_IME_COMPOSITION, length ? text[length - 1] : 0, length ? GCS_RESULTSTR : 0, false);
		sendTo(target, WM_IME_ENDCOMPOSITION, 0, 0, false);
	}
}

// Page candidate list: count candidates (NUL-separated UTF-16 in text),
// selection index, first index of the shown page (-1: the selection's page),
// page size. count 0 closes the list. The first list of a composition is
// IMN_OPENCANDIDATE, later ones IMN_CHANGECANDIDATE.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_ime_candidates(const unsigned short *text, int length, int count, int selection, int pageStart, int pageSize)
{
	HWND target;
	WPARAM notify;
	{
		Guard g;
		target = imeTarget();
		if (!windowOf(target) || contextOf(target) != cs_imeContext)
			return;
		if (count <= 0)
		{
			if (!s_candOpen)
				return;
			s_candOpen = false;
			s_candCount = 0;
			notify = IMN_CLOSECANDIDATE;
		}
		else
		{
			if (count > cs_candMax)
				count = cs_candMax;
			int n = 0;
			for (int i = 0; i < count; ++i)
			{
				int c = 0;
				while (n < length && text[n] && c < cs_candChars)
					s_cand[i][c++] = text[n++];
				if (c == cs_candChars && n < length && text[n] && s_cand[i][c - 1] >= 0xD800 && s_cand[i][c - 1] <= 0xDBFF)
					--c;   // longer than cs_candChars: do not split a UTF-16 surrogate pair at the cut
				while (n < length && text[n])   // longer than cs_candChars: cut
					++n;
				++n;   // the separator
				s_cand[i][c] = 0;
			}
			s_candCount = count;
			s_candSelection = static_cast<DWORD>(selection < 0 ? 0 : (selection >= count ? count - 1 : selection));
			s_candPageSize = static_cast<DWORD>(pageSize > 0 ? pageSize : 9);
			s_candPageStart = static_cast<DWORD>(pageStart >= 0 && pageStart < count ? pageStart : static_cast<int>((s_candSelection / s_candPageSize) * s_candPageSize));
			notify = s_candOpen ? IMN_CHANGECANDIDATE : IMN_OPENCANDIDATE;
			s_candOpen = true;
		}
	}
	sendTo(target, WM_IME_NOTIFY, notify, 1, false);
}

// ---- imm32 (called by WasmImm32.cpp) ---------------------------------

extern "C" HIMC swg_win32_imm_get_context(HWND hwnd)
{
	Guard g;
	return contextOf(hwnd);
}

// ImmAssociateContext: the window's previous context; NULL disables the IME
// for the window. Only the system's context (or NULL) can be associated.
extern "C" HIMC swg_win32_imm_associate_context(HWND hwnd, HIMC himc)
{
	Guard g;
	Window *const w = windowOf(hwnd);
	if (!w || (himc && himc != cs_imeContext))
		return 0;
	HIMC const previous = s_imeAvailable ? (w->imcSet ? w->imc : cs_imeContext) : 0;
	w->imcSet = true;
	w->imc = himc;
	return previous;
}

// ImmGetCandidateListW: list 0 as a CANDIDATELIST (offsets from the start of
// the structure, NUL-terminated strings after the offset table); the size
// needed when the buffer is NULL or 0 bytes; 0 when no list is open, for
// another list index, or when the buffer is too small.
extern "C" DWORD swg_win32_imm_get_candidate_list(HIMC himc, DWORD index, void *buffer, DWORD bytes)
{
	Guard g;
	if (himc != cs_imeContext || !s_imeAvailable || index != 0 || !s_candOpen || !s_candCount)
		return 0;
	DWORD const needed = candidateListBytes();
	if (!buffer || bytes == 0)
		return needed;
	if (bytes < needed)
		return 0;
	CANDIDATELIST *const list = static_cast<CANDIDATELIST *>(buffer);
	list->dwSize = needed;
	list->dwStyle = IME_CAND_READ;
	list->dwCount = static_cast<DWORD>(s_candCount);
	list->dwSelection = s_candSelection;
	list->dwPageStart = s_candPageStart;
	list->dwPageSize = s_candPageSize;
	DWORD offset = static_cast<DWORD>(sizeof(CANDIDATELIST) - sizeof(DWORD) + sizeof(DWORD) * static_cast<size_t>(s_candCount));
	for (int i = 0; i < s_candCount; ++i)
	{
		list->dwOffset[i] = offset;
		DWORD n = 0;
		while (s_cand[i][n])
			++n;
		memcpy(static_cast<char *>(buffer) + offset, s_cand[i], (n + 1) * sizeof(unsigned short));
		offset += (n + 1) * static_cast<DWORD>(sizeof(unsigned short));
	}
	return needed;
}

extern "C" BOOL swg_win32_imm_is_ime()
{
	Guard g;
	return s_imeAvailable ? TRUE : FALSE;
}

extern "C" LONG swg_win32_imm_get_composition_string(HIMC himc, DWORD index, void *buffer, DWORD bytes)
{
	Guard g;
	if (himc != cs_imeContext || !s_imeAvailable)
		return -2;   // IMM_ERROR_GENERAL
	void const *source = 0;
	DWORD size = 0;
	BYTE attributes[cs_imeMax];
	switch (index)
	{
		case GCS_COMPSTR:
			source = s_imeComp;
			size = static_cast<DWORD>(s_imeCompLength) * sizeof(unsigned short);
			break;
		case GCS_COMPATTR:
			memset(attributes, ATTR_INPUT, sizeof(attributes));
			source = attributes;
			size = static_cast<DWORD>(s_imeCompLength);
			break;
		case GCS_CURSORPOS:
			return s_imeCursor;   // a position in characters, not a byte count
		case GCS_DELTASTART:
			return 0;
		case GCS_RESULTSTR:
			source = s_imeResult;
			size = static_cast<DWORD>(s_imeResultLength) * sizeof(unsigned short);
			break;
		case GCS_COMPREADSTR:
		case GCS_COMPREADATTR:
		case GCS_COMPREADCLAUSE:
		case GCS_COMPCLAUSE:
		case GCS_RESULTREADSTR:
		case GCS_RESULTREADCLAUSE:
		case GCS_RESULTCLAUSE:
			return 0;   // no reading strings or clause data from the browser
		default:
			return -2;   // IMM_ERROR_GENERAL
	}
	if (!buffer || bytes == 0)
		return static_cast<LONG>(size);   // the size needed
	DWORD const copied = bytes < size ? bytes : size;
	memcpy(buffer, source, copied);
	return static_cast<LONG>(copied);
}

extern "C" BOOL swg_win32_imm_set_composition_string(HIMC himc, DWORD index, void const *comp, DWORD bytes)
{
	{
		Guard g;
		if (himc != cs_imeContext || !s_imeAvailable || index != SCS_SETSTR)
			return FALSE;
		int n = static_cast<int>(bytes / sizeof(unsigned short));
		if (n > cs_imeMax)
			n = cs_imeMax;
		if (comp && n)
			memcpy(s_imeComp, comp, sizeof(unsigned short) * static_cast<size_t>(n));
		s_imeCompLength = comp ? n : 0;
		s_imeCursor = s_imeCompLength;
	}
	// The browser composition is not seeded with this text (no DOM API sets an
	// IME composition); the caller's WM_IME_COMPOSITION reads it back from here.
	return TRUE;
}

extern "C" BOOL swg_win32_imm_get_open_status(HIMC himc)
{
	Guard g;
	return (himc == cs_imeContext && s_imeAvailable && s_imeOpen) ? TRUE : FALSE;
}

extern "C" BOOL swg_win32_imm_set_open_status(HIMC himc, BOOL open)
{
	HWND target;
	{
		Guard g;
		if (himc != cs_imeContext || !s_imeAvailable)
			return FALSE;
		if ((open != FALSE) == s_imeOpen)
			return TRUE;
		s_imeOpen = open != FALSE;
		target = imeTarget();
	}
	// closed: the textarea gives up the focus, so the browser composes nothing
	MAIN_THREAD_ASYNC_EM_ASM({ if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.imeOpen) SWGWIN32.imeOpen($0 !== 0); }, open ? 1 : 0);
	if (target)
		sendTo(target, WM_IME_NOTIFY, IMN_SETOPENSTATUS, 0, false);
	return TRUE;
}

extern "C" BOOL swg_win32_imm_get_conversion_status(HIMC himc, LPDWORD conversion, LPDWORD sentence)
{
	Guard g;
	if (himc != cs_imeContext || !s_imeAvailable)
		return FALSE;
	if (conversion)
		*conversion = s_imeOpen ? s_imeConversion : IME_CMODE_ALPHANUMERIC;
	if (sentence)
		*sentence = s_imeSentence;
	return TRUE;
}

extern "C" BOOL swg_win32_imm_set_conversion_status(HIMC himc, DWORD conversion, DWORD sentence)
{
	Guard g;
	if (himc != cs_imeContext || !s_imeAvailable)
		return FALSE;
	s_imeConversion = conversion;
	s_imeSentence = sentence;
	return TRUE;
}

// ImmNotifyIME: NI_COMPOSITIONSTR with CPS_CANCEL clears the composition
// (WM_IME_COMPOSITION lParam 0, WM_IME_ENDCOMPOSITION) and CPS_COMPLETE
// commits it. Candidate actions work on list 0 (index must be 0):
// NI_SELECTCANDIDATESTR (value = candidate) and NI_SETCANDIDATE_PAGESTART /
// PAGESIZE change it (IMN_CHANGECANDIDATE), NI_CLOSECANDIDATE closes it
// (IMN_CLOSECANDIDATE); each fails when no list is open. The page hears of
// the change (SWGWIN32.imeCandidateAction) so its list source follows.
extern "C" BOOL swg_win32_imm_notify(HIMC himc, DWORD action, DWORD index, DWORD value)
{
	{
		Guard g;
		if (himc != cs_imeContext || !s_imeAvailable)
			return FALSE;
	}
	if (action == NI_SELECTCANDIDATESTR || action == NI_SETCANDIDATE_PAGESTART || action == NI_SETCANDIDATE_PAGESIZE || action == NI_CLOSECANDIDATE)
	{
		HWND target;
		WPARAM notify = IMN_CHANGECANDIDATE;
		{
			Guard g;
			if (index != 0 || !s_candOpen || !s_candCount)
				return FALSE;
			if (action == NI_SELECTCANDIDATESTR)
			{
				if (value >= static_cast<DWORD>(s_candCount))
					return FALSE;
				s_candSelection = value;
			}
			else if (action == NI_SETCANDIDATE_PAGESTART)
			{
				if (value >= static_cast<DWORD>(s_candCount))
					return FALSE;
				s_candPageStart = value;
			}
			else if (action == NI_SETCANDIDATE_PAGESIZE)
			{
				if (value == 0)
					return FALSE;
				s_candPageSize = value;
			}
			else
			{
				s_candOpen = false;
				s_candCount = 0;
				notify = IMN_CLOSECANDIDATE;
			}
			target = imeTarget();
		}
		MAIN_THREAD_ASYNC_EM_ASM({ if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.imeCandidateAction) SWGWIN32.imeCandidateAction($0, $1); }, static_cast<int>(action), static_cast<int>(value));
		if (target)
			sendTo(target, WM_IME_NOTIFY, notify, 1, false);
		return TRUE;
	}
	if (action == NI_OPENCANDIDATE || action == NI_CHANGECANDIDATELIST)
	{
		Guard g;
		return (index == 0 && s_candOpen) ? TRUE : FALSE;
	}
	if (action != NI_COMPOSITIONSTR)
		return FALSE;
	if (index == CPS_CANCEL || index == CPS_COMPLETE)
	{
		unsigned short text[cs_imeMax];
		int length = 0;
		bool composing;
		{
			Guard g;
			composing = s_imeComposing;
			if (index == CPS_COMPLETE)
			{
				length = s_imeCompLength;
				memcpy(text, s_imeComp, sizeof(unsigned short) * static_cast<size_t>(length));
			}
		}
		MAIN_THREAD_ASYNC_EM_ASM({ if (typeof SWGWIN32 !== 'undefined' && SWGWIN32.imeCancel) SWGWIN32.imeCancel(); }, 0);
		if (composing)
			swg_win32_input_ime(2, text, length, 0);
		else
		{
			Guard g;
			s_imeCompLength = 0;
			s_imeCursor = 0;
		}
		return TRUE;
	}
	return FALSE;
}

// Page focus (window focus/blur, visibility): activation messages are sent
// to the window thread in Windows' order.
// INP-20 (Claude INPUT lane, 21 Dec 2026): the page saw the keyboard layout change (navigator.keyboard layout map or
// SWG_KEYBOARD_LAYOUT). Windows then sends WM_INPUTLANGCHANGE (wParam = character set, lParam = the new HKL) to the
// active top-level window; Os.cpp:1089 runs its input-language hook (the DirectInput translation table,
// SetupClientDirectInput.cpp:40, and IMEManager's SetupImeApi). Delivered to the main window's thread, not waited for.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_lang_change()
{
	HWND main;
	{
		Guard g;
		main = s_mainWindow;
		++s_layoutGeneration;   // W32-23: the cached layout name is stale
	}
	if (main)
		sendTo(main, WM_INPUTLANGCHANGE, 0 /* ANSI_CHARSET */, reinterpret_cast<LPARAM>(layoutHandle()), false);
}

extern "C" EMSCRIPTEN_KEEPALIVE void swg_win32_input_focus(int focused)
{
	HWND main;
	{
		Guard g;
		s_pageFocused = focused != 0;
		main = s_mainWindow;
	}
	if (!focused)
	{
		// keys held when focus leaves are released physically elsewhere; the
		// async state forgets them (the synchronous state keeps them, as on Windows)
		for (int i = 0; i < 256; ++i)
			__atomic_store_n(&s_asyncKeyState[i], static_cast<BYTE>(0), __ATOMIC_SEQ_CST);
	}
	if (!main)
		return;
	// queue an internal message the window thread turns into activation
	Entry e;
	memset(&e, 0, sizeof(e));
	e.kind = EK_sent;
	e.msg.hwnd = main;
	e.msg.message = focused ? 0x7FF0 : 0x7FF1;   // private: performed by processSent() below
	Guard g;
	Window const *const w = windowOf(main);
	if (!w)
		return;
	Queue *const q = queueFor(w->thread, true);
	if (!q)
		return;
	q->sent.push(e);
	wakeQueue(q);
}

// R2-FILES-01: the page may be about to go away (hidden, or the leave prompt opens): run the client's save chain
// without closing. Natively the chain runs when Game::run returns after WM_QUIT; it needs the game thread, so this
// sends the window thread a private message, handled in its next PeekMessage (Os::update, the start of a frame: the
// very place a native WM_CLOSE arrives). Requests made before it runs share one run. The client's part is
// app/src/SaveCheckpoint.cpp (weak: other links have no save chain). parts: which files (bits, there); 0 = all. Returns a request id, 0 without window or chain.
extern "C" void swg_browser_save_checkpoint(int parts) __attribute__((weak));
namespace { int s_saveWanted, s_saveQueued, s_saveDone, s_saveParts; }

extern "C" EMSCRIPTEN_KEEPALIVE int swg_win32_input_save(int parts)
{
	if (!swg_browser_save_checkpoint)
		return 0;
	Guard g;
	HWND const main = s_mainWindow;
	Window const *const w = main ? windowOf(main) : 0;
	if (!w)
		return 0;
	__atomic_fetch_or(&s_saveParts, parts ? parts : ~0, __ATOMIC_SEQ_CST);
	int const id = __atomic_add_fetch(&s_saveWanted, 1, __ATOMIC_SEQ_CST);
	if (!__atomic_exchange_n(&s_saveQueued, 1, __ATOMIC_SEQ_CST))
	{
		Entry e;
		memset(&e, 0, sizeof(e));
		e.kind = EK_sent;
		e.msg.hwnd = main;
		e.msg.message = 0x7FF2;   // private: performed by processSent()
		Queue *const q = queueFor(w->thread, true);
		if (!q->sent.push(e))
		{
			__atomic_store_n(&s_saveQueued, 0, __ATOMIC_SEQ_CST);
			return 0;
		}
		wakeQueue(q);
	}
	return id;
}

static void saveRequested()
{
	static bool running = false;   // window thread only
	__atomic_store_n(&s_saveQueued, 0, __ATOMIC_SEQ_CST);   // a request from here on gets its own run
	if (running)
		return;
	int const id = __atomic_load_n(&s_saveWanted, __ATOMIC_SEQ_CST);
	running = true;
	swg_browser_save_checkpoint(__atomic_exchange_n(&s_saveParts, 0, __ATOMIC_SEQ_CST));
	running = false;
	__atomic_store_n(&s_saveDone, id, __ATOMIC_SEQ_CST);
}

extern "C" EMSCRIPTEN_KEEPALIVE int swg_win32_save_done() { return __atomic_load_n(&s_saveDone, __ATOMIC_SEQ_CST); }

// 1 while the game thread pumps messages (a frame started in the last half second), 0 while it loads or blocks.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_win32_pump_alive()
{
	return GetTickCount() - static_cast<DWORD>(__atomic_load_n(&s_pumpDiag[6], __ATOMIC_RELAXED)) < 500 ? 1 : 0;
}

// The page is being closed: the window's close button (WM_SYSCOMMAND
// SC_CLOSE -> WM_CLOSE -> DestroyWindow -> WM_DESTROY -> PostQuitMessage in
// the client). Returns 1 when a window received it, so the page holds the
// tab (beforeunload prompt) while the client runs its exit chain.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_win32_input_close()
{
	HWND const main = s_mainWindow;
	if (!main || !IsWindow(main))
		return 0;
	sendTo(main, WM_SYSCOMMAND, SC_CLOSE, 0, false);
	return 1;
}

// ======================================================================
// MessageBox: a modal dialog on the page; the calling thread waits for the
// player's button, as MessageBox blocks. W32-36: every button set and icon
// natively offered is shown: a page hook SWG_MESSAGEBOX(text, caption,
// buttons[], icon) answering the chosen button's index (or a Promise of it)
// takes precedence; otherwise an in-page modal dialog over the whole page with
// the icon glyph and one button per Windows button. A caller on the browser
// main thread (which cannot wait for a click), or a page without a document,
// uses window.alert/confirm (two-choice; Cancel/No/Abort picks the last
// button). The text also goes to stderr, so headless runs keep it.

namespace
{
	// button ids per MB_TYPEMASK value (0..6), in display order
	int const cs_messageButtons[7][3] = {
		{ IDOK, 0, 0 }, { IDOK, IDCANCEL, 0 }, { 3 /* IDABORT */, 4 /* IDRETRY */, 5 /* IDIGNORE */ },
		{ 6 /* IDYES */, 7 /* IDNO */, IDCANCEL }, { 6, 7, 0 }, { 4, IDCANCEL, 0 }, { IDCANCEL, 10 /* IDTRYAGAIN */, 11 /* IDCONTINUE */ } };
}

extern "C" int MessageBoxA(HWND, LPCSTR text, LPCSTR caption, UINT type)
{
	fprintf(stderr, "[win32] MessageBox \"%s\": %s\n", caption ? caption : "Error", text ? text : "");
	char utf8Text[4096];
	char utf8Caption[512];
	WCHAR wide[2048];
	int n = MultiByteToWideChar(CP_ACP, 0, text ? text : "", -1, wide, 2048);
	if (n <= 0) { wide[0] = 0; n = 1; }
	wide[2047] = 0;
	WideCharToMultiByte(CP_UTF8, 0, wide, n, utf8Text, sizeof(utf8Text) - 1, 0, 0);
	utf8Text[sizeof(utf8Text) - 1] = '\0';
	n = MultiByteToWideChar(CP_ACP, 0, caption ? caption : "Error", -1, wide, 256);
	if (n <= 0) { wide[0] = 0; n = 1; }
	WideCharToMultiByte(CP_UTF8, 0, wide, n, utf8Caption, sizeof(utf8Caption) - 1, 0, 0);
	utf8Caption[sizeof(utf8Caption) - 1] = '\0';
	UINT const kind = type & 0x0F;
	UINT const buttons = kind < 7 ? kind : 0;
	int const count = cs_messageButtons[buttons][2] ? 3 : (cs_messageButtons[buttons][1] ? 2 : 1);
	int const icon = static_cast<int>((type >> 4) & 0x0F);   // 1 hand/error, 2 question, 3 exclamation, 4 asterisk
	// the default button (MB_DEFBUTTON2/3), focused in the dialog
	int const defaultButton = static_cast<int>((type >> 8) & 0x0F) < count ? static_cast<int>((type >> 8) & 0x0F) : 0;
	volatile int state = 0;   // 0 waiting, else 1 + chosen index
	bool const canWait = !emscripten_is_main_browser_thread();
	if (canWait)
	{
		MAIN_THREAD_ASYNC_EM_ASM({
			// library_swg_win32.js SWGWIN32.messageBox: page hook, else the in-page dialog, else alert/confirm.
			// RT-38: if the page side fails, the caller gets the no-answer button instead of waiting forever.
			var shown = false;
			try {
				if (typeof SWGWIN32 != 'undefined' && SWGWIN32.messageBox) {
					SWGWIN32.messageBox(UTF8ToString($0), UTF8ToString($1), $2, $3, $4, $5 / 4);
					shown = true;
				}
			} catch (e) {
				console.error('MessageBox:', e);
				Atomics.store(HEAP32, $5 / 4, 0x7fffffff);   // no answer: the last button, as the page side's failure path
				Atomics.notify(HEAP32, $5 / 4);
				shown = true;
			}
			if (!shown) {
				Atomics.store(HEAP32, $5 / 4, 1);
				Atomics.notify(HEAP32, $5 / 4);
			}
		}, utf8Text, utf8Caption, static_cast<int>(buttons), icon, defaultButton, &state);
		while (__atomic_load_n(&state, __ATOMIC_SEQ_CST) == 0)
			emscripten_futex_wait(const_cast<int *>(&state), 0, INFINITY);
	}
	else
	{
		state = MAIN_THREAD_EM_ASM_INT({
			var msg = UTF8ToString($1) + '\n\n' + UTF8ToString($0);
			if (typeof window == 'undefined') return 1;
			try {
				if ($3 === 1) { window.alert(msg); return 1; }
				return window.confirm(msg) ? 1 : $3;
			} catch (e) { return 1; }
		}, utf8Text, utf8Caption, static_cast<int>(buttons), count);
	}
	int const chosen = state - 1;
	return cs_messageButtons[buttons][chosen >= 0 && chosen < count ? chosen : count - 1];
}

// ======================================================================
// Additions for the client libraries (2026-12-21)

extern "C" BOOL GetWindowInfo(HWND hwnd, PWINDOWINFO info)
{
	if (!info)
	{
		setError(ERROR_INVALID_PARAMETER);
		return FALSE;
	}
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w)
		return FALSE;
	info->rcWindow = w->rect;
	clientRectScreen(w, info->rcClient);
	info->dwStyle = w->style | (w->visible ? WS_VISIBLE : 0) | (w->enabled ? 0 : WS_DISABLED);
	info->dwExStyle = w->exStyle;
	info->dwWindowStatus = (hwnd == s_activeWindow && s_appForeground) ? WS_ACTIVECAPTION : 0;
	RECT insets;
	nonClientInsets(w->style, w->exStyle, insets);
	info->cxWindowBorders = static_cast<UINT>(insets.left);
	info->cyWindowBorders = static_cast<UINT>(insets.bottom);
	info->atomWindowType = s_classes[w->cls].atom;
	info->wCreatorVersion = 0x0400;
	return TRUE;
}

extern "C" int GetClassNameA(HWND hwnd, LPSTR className, int maxCount)
{
	if (!className || maxCount <= 0)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	Guard g;
	Window const *const w = checkedWindow(hwnd);
	if (!w)
		return 0;
	const char *const name = s_classes[w->cls].name;
	int n = static_cast<int>(strlen(name));
	if (n > maxCount - 1)
		n = maxCount - 1;   // truncated, as Windows
	memcpy(className, name, static_cast<size_t>(n));
	className[n] = '\0';
	return n;
}

// The Windows default caret blink interval (Control Panel "cursor blink rate").
extern "C" UINT GetCaretBlinkTime()
{
	return 530;
}

// keybd_event: synthesized keystrokes enter the same input stream as the
// page's keys (key state, hot keys, focus window). The characters a later
// TranslateMessage produces come from the US layout with the key state at
// injection time, as the system keyboard layout would produce them.
extern "C" void keybd_event(BYTE vk, BYTE scan, DWORD flags, ULONG_PTR)
{
	if (flags & KEYEVENTF_UNICODE)
		return;   // only valid through SendInput
	bool const down = !(flags & KEYEVENTF_KEYUP);
	int const scanCode = scan ? scan : static_cast<int>(MapVirtualKeyA(vk, 0 /*MAPVK_VK_TO_VSC*/));
	bool const repeat = down && (s_asyncKeyState[vk] & 0x80);
	WCHAR chars[4] = {0, 0, 0, 0};
	int count = 0;
	if (down)
	{
		BYTE state[256];
		for (int i = 0; i < 256; ++i)
			state[i] = s_asyncKeyState[i];
		count = ToUnicode(vk, static_cast<UINT>(scanCode), state, chars, 4, 0);
		if (count < 0) count = 0;
		if (count > 2) count = 2;
	}
	swg_win32_input_key(down ? 1 : 0, vk, scanCode, (flags & KEYEVENTF_EXTENDEDKEY) ? 1 : 0, repeat ? 1 : 0, chars[0], chars[1], count, 0);
}

// ----------------------------------------------------------------------
// wsprintfA: the user32 formatter. Output is at most 1024 characters
// (1023 + terminator); the result is the length. It knows c C d i u x X s S
// with h/l prefixes (S/ls/ws: wide), '-', '0', '#' flags, width and
// precision; no floating point (an unknown conversion prints the character).

extern "C" int wvsprintfA(LPSTR buffer, LPCSTR format, va_list args)
{
	if (!buffer || !format)
		return 0;
	int const cap = 1023;
	int n = 0;
	va_list ap;
	va_copy(ap, args);
	auto put = [&](char c) { if (n < cap) buffer[n++] = c; };
	for (const char *f = format; *f && n < cap; ++f)
	{
		if (*f != '%') { put(*f); continue; }
		++f;
		if (*f == '%') { put('%'); continue; }
		bool left = false, zero = false, alt = false;
		for (;; ++f)
		{
			if (*f == '-') left = true; else if (*f == '0') zero = true; else if (*f == '#') alt = true; else break;
		}
		int width = 0, precision = -1;
		while (*f >= '0' && *f <= '9') width = width * 10 + (*f++ - '0');
		if (*f == '.') { ++f; precision = 0; while (*f >= '0' && *f <= '9') precision = precision * 10 + (*f++ - '0'); }
		bool wide = false, narrow = false, i64 = false;
		if (*f == 'l' || *f == 'w') { wide = true; ++f; }
		else if (*f == 'h') { narrow = true; ++f; }
		else if (f[0] == 'I' && f[1] == '6' && f[2] == '4') { i64 = true; f += 3; }
		if (!*f) break;
		char tmp[80];
		const char *text = tmp;
		const WCHAR *wtext = 0;
		int len = 0;
		char prefix[3] = {0, 0, 0};
		switch (*f)
		{
			case 'c':
			case 'C':
			{
				int const c = va_arg(ap, int);
				bool const w = (*f == 'C') ? !narrow : wide;
				tmp[0] = w ? (unicodeToCp1252(static_cast<unsigned>(c) & 0xFFFF) >= 0 ? static_cast<char>(unicodeToCp1252(static_cast<unsigned>(c) & 0xFFFF)) : '?') : static_cast<char>(c);
				len = 1;
				break;
			}
			case 's':
			case 'S':
			{
				bool const w = (*f == 'S') ? !narrow : wide;
				const void *p = va_arg(ap, const void *);
				if (!p) { text = "(null)"; len = 6; break; }
				if (w) { wtext = static_cast<const WCHAR *>(p); while (wtext[len] && (precision < 0 || len < precision)) ++len; }
				else { text = static_cast<const char *>(p); while (text[len] && (precision < 0 || len < precision)) ++len; }
				break;
			}
			case 'd': case 'i':
			{
				long long const v = i64 ? va_arg(ap, long long) : static_cast<long long>(va_arg(ap, int));
				len = snprintf(tmp, sizeof(tmp), "%lld", v);
				break;
			}
			case 'u': case 'x': case 'X': case 'p':
			{
				unsigned long long const v = i64 ? va_arg(ap, unsigned long long) : static_cast<unsigned long long>(va_arg(ap, unsigned int));
				char const conv = (*f == 'p') ? 'X' : *f;
				len = snprintf(tmp, sizeof(tmp), conv == 'u' ? "%llu" : (conv == 'x' ? "%llx" : "%llX"), v);
				if (*f == 'p') { len = snprintf(tmp, sizeof(tmp), "%08llX", v); }
				if (alt && conv != 'u' && *f != 'p') { prefix[0] = '0'; prefix[1] = conv; }
				break;
			}
			default:
				tmp[0] = *f; len = 1;
				break;
		}
		// numbers: precision gives minimum digits
		int zeros = 0;
		bool const number = (*f == 'd' || *f == 'i' || *f == 'u' || *f == 'x' || *f == 'X');
		if (number && precision > 0)
		{
			int const digits = (text[0] == '-') ? len - 1 : len;
			if (precision > digits) zeros = precision - digits;
		}
		int const total = len + zeros + static_cast<int>(strlen(prefix));
		int const pad = width > total ? width - total : 0;
		if (!left && !(zero && number)) for (int i = 0; i < pad; ++i) put(' ');
		int start = 0;
		if (number && text[0] == '-') { put('-'); start = 1; }
		for (const char *q = prefix; *q; ++q) put(*q);
		if (!left && zero && number) for (int i = 0; i < pad; ++i) put('0');
		for (int i = 0; i < zeros; ++i) put('0');
		if (wtext)
			for (int i = 0; i < len; ++i) { int const c = unicodeToCp1252(wtext[i]); put(c >= 0 ? static_cast<char>(c) : '?'); }
		else
			for (int i = start; i < len; ++i) put(text[i]);
		if (left) for (int i = 0; i < pad; ++i) put(' ');
	}
	va_end(ap);
	buffer[n] = '\0';
	return n;
}

extern "C" int wsprintfA(LPSTR buffer, LPCSTR format, ...)
{
	va_list a;
	va_start(a, format);
	int const r = wvsprintfA(buffer, format, a);
	va_end(a);
	return r;
}

// GDI (gdi32 subset for lcdui): Win32Gdi.cpp.


// Resources: SwgClient_r.exe's resource section is not part of the module
// (no string table, accelerators or dialog templates): the lookups fail
// with ERROR_RESOURCE_NAME_NOT_FOUND as for an absent resource.
#ifndef ERROR_RESOURCE_NAME_NOT_FOUND
#define ERROR_RESOURCE_NAME_NOT_FOUND 1814L
#endif
extern "C" int LoadStringA(HINSTANCE, UINT, LPSTR buffer, int bufferMax)
{
	if (buffer && bufferMax > 0) buffer[0] = '\0';
	setError(ERROR_RESOURCE_NAME_NOT_FOUND);
	return 0;
}
extern "C" HACCEL LoadAcceleratorsA(HINSTANCE, LPCSTR)                 { setError(ERROR_RESOURCE_NAME_NOT_FOUND); return 0; }
extern "C" int TranslateAcceleratorA(HWND, HACCEL table, LPMSG)        { setError(table ? ERROR_INVALID_HANDLE : ERROR_INVALID_PARAMETER); return 0; }
extern "C" INT_PTR DialogBoxParamA(HINSTANCE, LPCSTR, HWND, DLGPROC, LPARAM)
{
	fprintf(stderr, "[win32] DialogBoxParam: no dialog templates in the module\n");
	setError(ERROR_RESOURCE_NAME_NOT_FOUND);
	return -1;
}
extern "C" BOOL EndDialog(HWND, INT_PTR) { setError(ERROR_INVALID_WINDOW_HANDLE); return FALSE; }

// MulDiv (kernel32): 64-bit product, rounded half away from zero; -1 on a
// zero denominator or a result outside int.
extern "C" int MulDiv(int number, int numerator, int denominator)
{
	if (!denominator)
		return -1;
	long long p = static_cast<long long>(number) * numerator;
	long long d = denominator;
	if (d < 0) { d = -d; p = -p; }
	long long const r = (p >= 0 ? p + d / 2 : p - d / 2) / d;
	if (r > 0x7FFFFFFFLL || r < -0x80000000LL)
		return -1;
	return static_cast<int>(r);
}
