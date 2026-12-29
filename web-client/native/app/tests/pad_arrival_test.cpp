// pad_arrival_test, R2-INP-07: a browser shows an attached stick only after the player presses something
// on it, so DirectInput::install finds none. Real code: the tree's DirectInput.cpp, dinput_web.cpp, library_swg_dinput.js and
// the win32 layer; the game side (IoWinManager, config) is recorded here. pilot_mode.inc holds the pilot mouse mode functions
// cut out of the tree's CuiPreferences.cpp by pad_arrival_test.sh.
#include "clientDirectInput/FirstClientDirectInput.h"
#include "clientDirectInput/DirectInput.h"
#include "clientDirectInput/ConfigClientDirectInput.h"
#include "sharedDebug/DebugKey.h"
#include "sharedIoWin/IoWinManager.h"
#include <dinput.h>
#include <emscripten.h>
#include <math.h>
#include <stdio.h>

static int s_checks, s_failures;
#define CHECK(c, ...) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

// ---- the game side
static float s_x = -99.0f;
static int s_down = -1, s_stick = -1;
bool ConfigClientDirectInput::getUseJoysticks() { return true; }
bool ConfigClientDirectInput::getUseMouse() { return true; }
bool ConfigClientDirectInput::getWindowsKeyEnabledWhenFullscreen() { return true; }
bool ConfigClientDirectInput::getWindowsKeyEnabledWhenWindowed() { return true; }
bool DebugKey::isActive() { return false; }
void DebugKey::lostFocus() {}
void DebugKey::newFrame() {}
void DebugKey::pressKey(int) {}
void DebugKey::releaseKey(int) {}

// ---- CuiPreferences: the pilot mouse mode, as the client compiles it
struct CuiPreferences
{
	enum PilotMouseMode { PMM_automatic, PMM_virtualJoystick, PMM_cockpitCamera };
	static void refreshValues();
	static PilotMouseMode getPilotMouseMode();
	static PilotMouseMode getPilotMouseModeAutomatic();
	static void setPilotMouseMode(PilotMouseMode);
};
#define PMM_cockpitCamera CuiPreferences::PMM_cockpitCamera
#define PMM_virtualJoystick CuiPreferences::PMM_virtualJoystick
#define PMM_automatic CuiPreferences::PMM_automatic
typedef CuiPreferences::PilotMouseMode PilotMouseMode;
#include "pilot_mode.inc"

void IoWinManager::enqueueEvent(IoEventType type, int stick, int what, real value)
{
	if (type == IOET_JoystickMove && what == 0) { s_stick = stick; s_x = value; }
	if (type == IOET_JoystickButtonDown) s_down = what;
}

// no game data here: with no layout name the client skips datatables/scancode_map (the .sh links with --wrap)
extern "C" BOOL __wrap_GetKeyboardLayoutNameA(LPSTR) { return FALSE; }

static HWND s_window;
static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcA(h, m, w, l); }
static bool windowed() { return true; }
static void frame()
{
	MSG msg;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE)) { TranslateMessage(&msg); DispatchMessageA(&msg); }
	DirectInput::update();
}
static void poll(double t) { MAIN_THREAD_EM_ASM({ swgPad.poll($0); }, t); }
static void focus(int f) { MAIN_THREAD_EM_ASM({ swgTest.focus($0); }, f); }

int main()
{
	HINSTANCE const hinst = reinterpret_cast<HINSTANCE>(0x400000);
	WNDCLASS wc; memset(&wc, 0, sizeof(wc));
	wc.lpfnWndProc = proc; wc.hInstance = hinst; wc.lpszClassName = "PadArrival";
	RegisterClassA(&wc);
	s_window = CreateWindowExA(0, "PadArrival", "test", WS_POPUP, 0, 0, 400, 300, 0, 0, hinst, 0);
	ShowWindow(s_window, SW_SHOW);

	DirectInput::install(hinst, s_window, DIK_LMENU, windowed);
	focus(1);
	frame();
	CHECK(DirectInput::getNumberOfJoysticksAvailable() == 0, "(control) install finds no stick: the browser hides it");

	// the player saved cockpit camera, which needs a stick; the options are loaded before any press on the pad
	ms_pilotMouseMode = static_cast<int>(PMM_cockpitCamera);
	CuiPreferences::refreshValues();
	CHECK(CuiPreferences::getPilotMouseModeAutomatic() == PMM_virtualJoystick, "without a stick the mouse flies the ship");
	CHECK(CuiPreferences::getPilotMouseMode() == PMM_virtualJoystick, "... and the options page says so");
	CHECK(ms_pilotMouseMode == static_cast<int>(PMM_cockpitCamera), "R2-INP-07 the saved cockpit camera is not overwritten (%d)", ms_pilotMouseMode);

	// first press on the pad: the browser reports it
	MAIN_THREAD_EM_ASM({ swgPad.xbox(0); });
	poll(1000);
	CHECK(DirectInput::getNumberOfJoysticksAvailable() == 0, "nothing is added outside the message pump");
	frame(); frame();
	CHECK(DirectInput::getNumberOfJoysticksAvailable() == 1, "R2-INP-07 the stick is there without Find Controllers (%d)", DirectInput::getNumberOfJoysticksAvailable());
	CHECK(CuiPreferences::getPilotMouseModeAutomatic() == PMM_cockpitCamera, "R2-INP-07 the saved cockpit camera applies again");
	CuiPreferences::setPilotMouseMode(PMM_automatic);
	CHECK(CuiPreferences::getPilotMouseModeAutomatic() == PMM_cockpitCamera, "automatic: cockpit camera with a stick");

	// the settings install gives a stick: 10 % dead zone, 90 % saturation
	MAIN_THREAD_EM_ASM({ swgPad.axis(0, 0, 0.05); }); poll(1100); frame();
	CHECK(s_stick == 0 && fabsf(s_x) < 0.01f, "R2-INP-07 dead zone as at install: 5 %% reads centred (%f)", s_x);
	MAIN_THREAD_EM_ASM({ swgPad.axis(0, 0, 0.92); }); poll(1200); frame();
	CHECK(s_x > 0.99f, "R2-INP-07 saturation as at install: 92 %% reads full (%f)", s_x);
	MAIN_THREAD_EM_ASM({ swgPad.press(0, 1, 1); }); poll(1300); frame();
	CHECK(s_down == 1, "its buttons reach the game (%d)", s_down);

	poll(1400); frame();
	CHECK(DirectInput::getNumberOfJoysticksAvailable() == 1, "it is added once");

	// a second pad, first seen while the page has no focus: added, and it works once the focus is back
	focus(0); frame();
	MAIN_THREAD_EM_ASM({ swgPad.generic(1, 3, 4); });
	poll(1500); frame(); frame();
	CHECK(DirectInput::getNumberOfJoysticksAvailable() == 2, "a second pad too (%d)", DirectInput::getNumberOfJoysticksAvailable());
	focus(1); frame(); frame();
	s_down = -1;
	MAIN_THREAD_EM_ASM({ swgPad.press(1, 2, 1); }); poll(1600); frame();
	CHECK(s_down == 2, "and it works after the focus returns (%d)", s_down);

	// an explicit choice of the player stands with or without a stick, as natively
	CuiPreferences::setPilotMouseMode(PMM_virtualJoystick);
	CHECK(CuiPreferences::getPilotMouseModeAutomatic() == PMM_virtualJoystick, "the player's own choice stands");

	printf("pad_arrival_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
