// focus_ime_test.cpp: R2-INP-06 (keys held over a focus change) and R2-INP-10 (a
// click must leave the focus on the text box of the IME). The tree's Win32User.cpp and library_swg_win32.js over the
// fake DOM input_lane_pre.js, wasm64.
#include "sharedFoundation/WasmWin32Types.h"
#undef  DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <stdio.h>
#include <string.h>
static int s_failures = 0, s_checks = 0;
#define CHECK(c, ...) do { ++s_checks; if (!(c)) ++s_failures; printf((c) ? "ok   " : "FAIL "); printf(__VA_ARGS__); printf("\n"); } while (0)
static void pump()
{
	MAIN_THREAD_EM_ASM({ }); MAIN_THREAD_EM_ASM({ });
	MSG msg;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE)) { TranslateMessage(&msg); DispatchMessageA(&msg); }
}
static void key(char const *code, int vk, int down)
{ MAIN_THREAD_EM_ASM({ swgTest.keyk(UTF8ToString($0), $1, "", $2, 0); }, code, vk, down); }
static void focus(int f) { MAIN_THREAD_EM_ASM({ swgTest.focus($0); }, f); }
static bool down(int vk) { return (GetKeyState(vk) & 0x8000) != 0; }
int main()
{
	MAIN_THREAD_EM_ASM({ Module.SWG_IME = true; });
	focus(1);
	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc)); wc.cbSize = sizeof(wc); wc.lpfnWndProc = DefWindowProcA; wc.lpszClassName = "FocusIme";
	RegisterClassExA(&wc);
	HWND const w = CreateWindowExA(0, "FocusIme", "t", WS_POPUP | WS_VISIBLE, 0, 0, 800, 600, 0, 0, 0, 0);
	ShowWindow(w, SW_SHOW); pump();

	key("Numpad1", 0x61, 1); pump();
	CHECK(down(VK_NUMPAD1), "(control) numpad 1 is down");
	focus(0); pump(); focus(1); pump();
	CHECK(GetForegroundWindow() == w, "(control) the window is in the foreground again");
	CHECK(!down(VK_NUMPAD1), "R2-INP-06 numpad 1 is up after the focus returned");
	key("Numpad1", 0x61, 0); pump();
	key("CapsLock", 0x14, 1); key("CapsLock", 0x14, 0); pump();
	SHORT const caps = GetKeyState(VK_CAPITAL) & 1;
	focus(0); pump(); focus(1); pump();
	CHECK(caps == 1 && (GetKeyState(VK_CAPITAL) & 1) == caps, "R2-INP-06 the toggle of Caps Lock is kept");
	focus(0); pump(); focus(1); pump(); key("Numpad2", 0x62, 1); pump();
	CHECK(down(VK_NUMPAD2), "(control) a key pressed after the focus returned is down");
	key("Numpad2", 0x62, 0); pump();
	CHECK(!down(VK_NUMPAD2), "(control) and up after its release");

	// a browser focuses the clicked canvas unless the page prevents the default action of mousedown
	CHECK(MAIN_THREAD_EM_ASM_INT({ return SWGWIN32.ime ? 1 : 0; }), "(control) the text box exists");
	int const box = MAIN_THREAD_EM_ASM_INT({ document.activeElement = null; if (!swgTest.button(0, 1, 1)) document.activeElement = swgTest.canvas; swgTest.button(0, 0, 1); return document.activeElement === SWGWIN32.ime ? 1 : 0; });
	pump();
	CHECK(box == 1, "R2-INP-10 the text box keeps the focus after a click");
	int const closed = MAIN_THREAD_EM_ASM_INT({ SWGWIN32.imeIsOpen = false; var p = swgTest.button(0, 1, 1); swgTest.button(0, 0, 1); return p; });
	CHECK(closed == 0, "R2-INP-10 with the IME closed a click is left to the browser");
	DestroyWindow(w);
	printf("focus_ime: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures;
}
