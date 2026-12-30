// user32 message queue: ring growth and key/char retrieval order (win32 worker).
// Reference order is Wine's (TranslateMessage = PostMessage of WM_CHAR; posted
// messages are retrieved before input messages). Exit 0 = pass.
#include <windows.h>
#include <stdio.h>
#include <string.h>

extern "C" void swg_win32_input_key(int down, int vk, int scan, int extended, int repeat, int char0, int char1, int charCount, int dead);

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcA(h, m, w, l); }

int main()
{
	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc)); wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "Q";
	RegisterClassExA(&wc);
	HWND hwnd = CreateWindowExA(0, "Q", "q", WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, 0, 0, 0, 0);
	ShowWindow(hwnd, SW_SHOW); SetActiveWindow(hwnd); SetFocus(hwnd);
	MSG m;
	while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE)) DispatchMessageA(&m);

	// 1. one key: KEYDOWN, CHAR once, KEYUP (the reported double 'w')
	swg_win32_input_key(1, 'W', 0x11, 0, 0, 'w', 0, 1, 0);
	swg_win32_input_key(0, 'W', 0x11, 0, 0, 0, 0, 0, 0);
	char seq[64]; int n = 0;
	while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE) && n < 60)
	{
		if (m.message == WM_KEYDOWN) seq[n++] = 'D'; else if (m.message == WM_CHAR) { seq[n++] = (char)m.wParam; } else if (m.message == WM_KEYUP) seq[n++] = 'U';
		TranslateMessage(&m); DispatchMessageA(&m);
	}
	seq[n] = 0;
	CHECK(!strcmp(seq, "DwU"));
	fprintf(stderr, "single key: %s\n", seq);

	// 2. growth during a TranslateMessage-generated WM_CHAR: the posted ring is
	// exactly full (64, its first capacity) when the character is posted.
	swg_win32_input_key(1, 'A', 0x1E, 0, 0, 'a', 0, 1, 0);
	swg_win32_input_key(0, 'A', 0x1E, 0, 0, 0, 0, 0, 0);
	CHECK(PeekMessageA(&m, 0, 0, 0, PM_REMOVE) && m.message == WM_KEYDOWN);
	for (int i = 0; i < 64; ++i) CHECK(PostMessageA(hwnd, WM_USER + 1, i, 0));
	TranslateMessage(&m);
	int users = 0, chars = 0, order = 1; bool charAfterAll = false;
	while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE))
	{
		if (m.message == WM_USER + 1) { if ((int)m.wParam != users) order = 0; ++users; }
		if (m.message == WM_CHAR) { ++chars; charAfterAll = users == 64; CHECK(m.wParam == 'a'); }
		if (m.message == WM_KEYUP) CHECK(users == 64 && chars == 1);   // posted before input
		DispatchMessageA(&m);
	}
	CHECK(users == 64 && order && chars == 1 && charAfterAll);

	// 3. pushFront path at full capacity: 128 posted (ring grown to 128, full),
	// then a key whose char is translated: still exactly one, FIFO kept.
	swg_win32_input_key(1, 'B', 0x30, 0, 0, 'b', 0, 1, 0);
	CHECK(PeekMessageA(&m, 0, 0, 0, PM_REMOVE) && m.message == WM_KEYDOWN);
	for (int i = 0; i < 128; ++i) PostMessageA(hwnd, WM_USER + 2, i, 0);
	TranslateMessage(&m);
	swg_win32_input_key(0, 'B', 0x30, 0, 0, 0, 0, 0, 0);
	users = 0; chars = 0; order = 1;
	while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE))
	{
		if (m.message == WM_USER + 2) { if ((int)m.wParam != users) order = 0; ++users; }
		if (m.message == WM_CHAR) ++chars;
		DispatchMessageA(&m);
	}
	CHECK(users == 128 && order && chars == 1);

	// 4. burst of 100 keys queued before any retrieval: per key D, char, U, in key order
	static const char letters[] = "abcdefghijklmnopqrstuvwxyz";
	for (int i = 0; i < 100; ++i)
	{
		int const c = letters[i % 26];
		swg_win32_input_key(1, c - 32, 0x10 + i % 26, 0, 0, c, 0, 1, 0);
		swg_win32_input_key(0, c - 32, 0x10 + i % 26, 0, 0, 0, 0, 0, 0);
	}
	static char got[400]; n = 0;
	while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE) && n < 390)
	{
		if (m.message == WM_KEYDOWN) got[n++] = 'D'; else if (m.message == WM_CHAR) got[n++] = (char)m.wParam; else if (m.message == WM_KEYUP) got[n++] = 'U';
		TranslateMessage(&m); DispatchMessageA(&m);
	}
	got[n] = 0;
	static char want[400]; int k = 0;
	for (int i = 0; i < 100; ++i) { want[k++] = 'D'; want[k++] = letters[i % 26]; want[k++] = 'U'; }
	want[k] = 0;
	CHECK(!strcmp(got, want));
	if (strcmp(got, want)) fprintf(stderr, "burst got %.60s...\n", got);

	DestroyWindow(hwnd);
	fprintf(stderr, "queue_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
