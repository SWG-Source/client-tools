// ======================================================================
// dinput_test.cpp: wasm test of the DirectInput 8 emulation.
// Creates devices exactly as clientDirectInput/src/win32/DirectInput.cpp does
// (buffer 512, c_dfDIKeyboard / c_dfDIMouse2, DISCL_FOREGROUND|NONEXCLUSIVE),
// injects synthetic DOM events through the real JS library (on the main
// thread; the test body runs on a pthread in the PROXY_TO_PTHREAD build) and
// checks GetDeviceData. Exit code = number of failures.
// ======================================================================

#include "sharedFoundation/WasmWin32Types.h"
#undef  DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>
#include "swg_input.h"

#include <emscripten.h>
#include <stdio.h>
#include <string.h>

// GetKeyboardLayoutName / GetSystemMetrics / cursor: the real win32 layer (Win32User.cpp) is linked.

static int s_failures = 0, s_checks = 0;
#define CHECK(c, ...) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

static void key(char const *code, int down, int repeat, unsigned t)
{ MAIN_THREAD_EM_ASM({ swgTest.key(UTF8ToString($0), $1, $2, $3); }, code, down, repeat, t); }
static void move(int dx, int dy, unsigned t, int cx = 0, int cy = 0)
{ MAIN_THREAD_EM_ASM({ swgTest.move($0, $1, $2, $3, $4); }, dx, dy, t, cx, cy); }
static void button(int domButton, int down, unsigned t)
{ MAIN_THREAD_EM_ASM({ swgTest.button($0, $1, $2); }, domButton, down, t); }
static void focus(int f)
{ MAIN_THREAD_EM_ASM({ swgTest.focus($0); }, f); }
// dwTimeStamp of an event whose DOM timeStamp is t: the GetTickCount clock at that moment (P11)
static DWORD at(unsigned t)
{ return static_cast<DWORD>(MAIN_THREAD_EM_ASM_INT({ return _swg_win32_tick_at(performance.timeOrigin + $0) | 0; }, t)); }

static IDirectInputDevice8A *createDevice(IDirectInput8A *di, REFGUID guid, DIDATAFORMAT const *format, DWORD bufferSize, HWND hwnd)
{
	IDirectInputDevice8A *d = NULL;
	HRESULT hr = di->CreateDevice(guid, &d, 0);
	CHECK(hr == DI_OK && d, "CreateDevice %08lx", hr);
	DIPROPDWORD dipdw;
	dipdw.diph.dwSize = sizeof(DIPROPDWORD);
	dipdw.diph.dwHeaderSize = sizeof(DIPROPHEADER);
	dipdw.diph.dwObj = 0;
	dipdw.diph.dwHow = DIPH_DEVICE;
	dipdw.dwData = bufferSize;
	hr = d->SetProperty(DIPROP_BUFFERSIZE, &dipdw.diph);
	CHECK(hr == DI_OK, "SetProperty(BUFFERSIZE) %08lx", hr);
	hr = d->SetDataFormat(format);
	CHECK(hr == DI_OK, "SetDataFormat %08lx", hr);
	hr = d->SetCooperativeLevel(hwnd, DISCL_FOREGROUND | DISCL_NONEXCLUSIVE);
	CHECK(hr == DI_OK, "SetCooperativeLevel %08lx", hr);
	return d;
}

static DWORD drain(IDirectInputDevice8A *d, DIDEVICEOBJECTDATA *out, DWORD max, HRESULT *hrOut)
{
	DWORD n = max;
	HRESULT hr = d->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), out, &n, 0);
	if (hrOut) *hrOut = hr;
	return FAILED(hr) ? 0 : n;
}

static int s_enumCount;
static BOOL CALLBACK countDevices(DIDEVICEINSTANCEA const *, LPVOID) { ++s_enumCount; return DIENUM_CONTINUE; }

struct CodeDik { char const *code; DWORD dik; };
static CodeDik const s_codes[] =
{
	{ "Escape", DIK_ESCAPE }, { "Digit1", DIK_1 }, { "Digit0", DIK_0 }, { "Minus", DIK_MINUS }, { "Equal", DIK_EQUALS },
	{ "Backspace", DIK_BACK }, { "Tab", DIK_TAB }, { "KeyQ", DIK_Q }, { "KeyA", DIK_A }, { "KeyZ", DIK_Z }, { "KeyM", DIK_M },
	{ "BracketLeft", DIK_LBRACKET }, { "BracketRight", DIK_RBRACKET }, { "Enter", DIK_RETURN }, { "ControlLeft", DIK_LCONTROL },
	{ "Semicolon", DIK_SEMICOLON }, { "Quote", DIK_APOSTROPHE }, { "Backquote", DIK_GRAVE }, { "ShiftLeft", DIK_LSHIFT },
	{ "Backslash", DIK_BACKSLASH }, { "Comma", DIK_COMMA }, { "Period", DIK_PERIOD }, { "Slash", DIK_SLASH },
	{ "ShiftRight", DIK_RSHIFT }, { "NumpadMultiply", DIK_MULTIPLY }, { "AltLeft", DIK_LMENU }, { "Space", DIK_SPACE },
	{ "CapsLock", DIK_CAPITAL }, { "F1", DIK_F1 }, { "F10", DIK_F10 }, { "F11", DIK_F11 }, { "F12", DIK_F12 },
	{ "F13", DIK_F13 }, { "F15", DIK_F15 }, { "NumLock", DIK_NUMLOCK }, { "ScrollLock", DIK_SCROLL },
	{ "Numpad7", DIK_NUMPAD7 }, { "Numpad8", DIK_NUMPAD8 }, { "Numpad9", DIK_NUMPAD9 }, { "NumpadSubtract", DIK_SUBTRACT },
	{ "Numpad4", DIK_NUMPAD4 }, { "Numpad5", DIK_NUMPAD5 }, { "Numpad6", DIK_NUMPAD6 }, { "NumpadAdd", DIK_ADD },
	{ "Numpad1", DIK_NUMPAD1 }, { "Numpad2", DIK_NUMPAD2 }, { "Numpad3", DIK_NUMPAD3 }, { "Numpad0", DIK_NUMPAD0 },
	{ "NumpadDecimal", DIK_DECIMAL }, { "NumpadEnter", DIK_NUMPADENTER }, { "NumpadDivide", DIK_DIVIDE },
	{ "NumpadEqual", DIK_NUMPADEQUALS }, { "NumpadComma", DIK_ABNT_C2 } /* INP-25: USB keypad comma = scan 0x7E */, { "IntlBackslash", DIK_OEM_102 },
	{ "ControlRight", DIK_RCONTROL }, { "AltRight", DIK_RMENU }, { "PrintScreen", DIK_SYSRQ }, { "Pause", DIK_PAUSE },
	{ "Home", DIK_HOME }, { "End", DIK_END }, { "PageUp", DIK_PRIOR }, { "PageDown", DIK_NEXT },
	{ "Insert", DIK_INSERT }, { "Delete", DIK_DELETE }, { "ArrowUp", DIK_UP }, { "ArrowDown", DIK_DOWN },
	{ "ArrowLeft", DIK_LEFT }, { "ArrowRight", DIK_RIGHT }, { "MetaLeft", DIK_LWIN }, { "MetaRight", DIK_RWIN },
	{ "OSLeft", DIK_LWIN }, { "ContextMenu", DIK_APPS }, { "KanaMode", DIK_KANA }, { "IntlRo", DIK_ABNT_C1 },
	{ "IntlYen", DIK_YEN }, { "Convert", DIK_CONVERT }, { "NonConvert", DIK_NOCONVERT },
	{ "AudioVolumeMute", DIK_MUTE }, { "AudioVolumeDown", DIK_VOLUMEDOWN }, { "AudioVolumeUp", DIK_VOLUMEUP },
	{ "MediaPlayPause", DIK_PLAYPAUSE }, { "MediaStop", DIK_MEDIASTOP }, { "MediaTrackNext", DIK_NEXTTRACK },
	{ "MediaTrackPrevious", DIK_PREVTRACK }, { "LaunchApp2", DIK_CALCULATOR }, { "LaunchApp1", DIK_MYCOMPUTER },
	{ "LaunchMail", DIK_MAIL }, { "MediaSelect", DIK_MEDIASELECT }, { "BrowserHome", DIK_WEBHOME },
	{ "BrowserSearch", DIK_WEBSEARCH }, { "BrowserFavorites", DIK_WEBFAVORITES }, { "BrowserRefresh", DIK_WEBREFRESH },
	{ "BrowserStop", DIK_WEBSTOP }, { "BrowserForward", DIK_WEBFORWARD }, { "BrowserBack", DIK_WEBBACK },
	{ "Power", DIK_POWER }, { "Sleep", DIK_SLEEP }, { "WakeUp", DIK_WAKE },
	{ "Digit2", DIK_2 }, { "Digit3", DIK_3 }, { "Digit4", DIK_4 }, { "Digit5", DIK_5 }, { "Digit6", DIK_6 }, { "Digit7", DIK_7 }, { "Digit8", DIK_8 }, { "Digit9", DIK_9 }, { "F2", DIK_F2 }, { "F3", DIK_F3 }, { "F4", DIK_F4 }, { "F5", DIK_F5 }, { "F6", DIK_F6 }, { "F7", DIK_F7 }, { "F8", DIK_F8 }, { "F9", DIK_F9 }, { "F14", DIK_F14 }, { "KeyB", DIK_B }, { "KeyC", DIK_C }, { "KeyD", DIK_D }, { "KeyE", DIK_E }, { "KeyF", DIK_F }, { "KeyG", DIK_G }, { "KeyH", DIK_H }, { "KeyI", DIK_I }, { "KeyJ", DIK_J }, { "KeyK", DIK_K }, { "KeyL", DIK_L }, { "KeyN", DIK_N }, { "KeyO", DIK_O }, { "KeyP", DIK_P }, { "KeyR", DIK_R }, { "KeyS", DIK_S }, { "KeyT", DIK_T }, { "KeyU", DIK_U }, { "KeyV", DIK_V }, { "KeyW", DIK_W }, { "KeyX", DIK_X }, { "KeyY", DIK_Y }, { "OSRight", DIK_RWIN },
};

int main()
{
	// ---- header values (SDK) ----
	CHECK(DIERR_INPUTLOST == (HRESULT)0x8007001EL && DIERR_NOTACQUIRED == (HRESULT)0x8007000CL, "lost/notacquired");
	CHECK(DIERR_OTHERAPPHASPRIO == (HRESULT)0x80070005L && DIERR_ACQUIRED == (HRESULT)0x800700AAL, "otherapp/acquired");
	CHECK(DIERR_OBJECTNOTFOUND == (HRESULT)0x80070002L && DIERR_INVALIDPARAM == (HRESULT)0x80070057L, "notfound/invalid");
	CHECK(DIERR_NOTBUFFERED == (HRESULT)0x80040207L && DI_BUFFEROVERFLOW == 1 && DI_NOEFFECT == 1 && DI_OK == 0, "misc");
	CHECK(DISEQUENCE_COMPARE(0x00000002u, >, 0xFFFFFFFEu), "DISEQUENCE_COMPARE wraps");

	// ---- DirectInput8Create as DirectInput::install ----
	IDirectInput8 *di = NULL;
	HINSTANCE const hinst = reinterpret_cast<HINSTANCE>(0x400000);
	HWND const hwnd = reinterpret_cast<HWND>(0x10);
	HRESULT hr = DirectInput8Create(hinst, DIRECTINPUT_VERSION, IID_IDirectInput8A, reinterpret_cast<void **>(&di), 0);
	CHECK(hr == DI_OK && di, "DirectInput8Create %08lx", hr);
	CHECK(DirectInput8Create(hinst, 0x0700, IID_IDirectInput8A, reinterpret_cast<void **>(&di), 0) == DIERR_OLDDIRECTINPUTVERSION, "old version");
	hr = DirectInput8Create(hinst, DIRECTINPUT_VERSION, IID_IDirectInput8A, reinterpret_cast<void **>(&di), 0);

	s_enumCount = 0;
	CHECK(di->EnumDevices(DI8DEVCLASS_GAMECTRL, countDevices, NULL, DIEDFL_ATTACHEDONLY) == DI_OK && s_enumCount == 0, "no game controllers (%d)", s_enumCount);
	s_enumCount = 0;
	di->EnumDevices(DI8DEVCLASS_ALL, countDevices, NULL, DIEDFL_ATTACHEDONLY);
	CHECK(s_enumCount == 2, "ALL enumerates keyboard+mouse (%d)", s_enumCount);

	char klid[KL_NAMELENGTH];
	CHECK(GetKeyboardLayoutName(klid) && strcmp(klid, "00000409") == 0, "KLID %s", klid);
	CHECK(GetSystemMetrics(SM_SWAPBUTTON) == FALSE, "SM_SWAPBUTTON");

	focus(0);
	IDirectInputDevice8A *kb = createDevice(di, GUID_SysKeyboard, &c_dfDIKeyboard, 512, hwnd);
	IDirectInputDevice8A *ms = createDevice(di, GUID_SysMouse, &c_dfDIMouse2, 512, hwnd);
	DIDEVICEOBJECTDATA buf[600];

	// ---- not foreground ----
	CHECK(kb->Acquire() == DIERR_OTHERAPPHASPRIO, "acquire while background");
	DWORD n = 512;
	CHECK(kb->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &n, 0) == DIERR_NOTACQUIRED, "notacquired");

	focus(1);
	CHECK(kb->Acquire() == DI_OK, "acquire kb");
	CHECK(kb->Acquire() == DI_NOEFFECT, "acquire twice");
	CHECK(ms->Acquire() == DI_OK, "acquire mouse");

	// ---- KeyboardEvent.code -> DIK ----
	int const codeCount = sizeof(s_codes) / sizeof(s_codes[0]);
	for (int i = 0; i < codeCount; ++i)
	{
		key(s_codes[i].code, 1, 0, 1000 + i);
		key(s_codes[i].code, 1, 1, 1000 + i);  // auto-repeat: not reported
		key(s_codes[i].code, 0, 0, 1000 + i);
	}
	key("Fn", 1, 0, 1); key("Unidentified", 1, 0, 1);    // no scan code: not reported
	HRESULT dhr;
	n = drain(kb, buf, 600, &dhr);
	CHECK(dhr == DI_OK && n == static_cast<DWORD>(codeCount * 2), "key event count %lu (want %d) hr %08lx", n, codeCount * 2, dhr);
	int keyMismatch = 0;
	for (int i = 0; i < codeCount && static_cast<DWORD>(2 * i + 1) < n; ++i)
	{
		DIDEVICEOBJECTDATA const &d = buf[2 * i], &u = buf[2 * i + 1];
		if (d.dwOfs != s_codes[i].dik || d.dwData != 0x80 || u.dwOfs != s_codes[i].dik || u.dwData != 0x00 || d.dwTimeStamp != at(1000 + i))
		{
			++keyMismatch;
			printf("  code %s: got ofs %02lx/%02lx data %02lx/%02lx want %02lx\n", s_codes[i].code, d.dwOfs, u.dwOfs, d.dwData, u.dwData, s_codes[i].dik);
		}
		if (i > 0 && !DISEQUENCE_COMPARE(d.dwSequence, >, buf[2 * i - 1].dwSequence))
			++keyMismatch;
	}
	CHECK(keyMismatch == 0, "%d code->DIK mismatches (of %d codes)", keyMismatch, codeCount);
	CHECK(buf[0].uAppData == static_cast<UINT_PTR>(-1), "uAppData");

	// ---- mouse: axes, wheel, buttons ----
	move(5, -3, 2000);
	move(0, 7, 2001);
	button(0, 1, 2002); button(0, 0, 2003);
	button(2, 1, 2004); button(1, 1, 2005); button(3, 1, 2006); button(4, 1, 2007);
	MAIN_THREAD_EM_ASM({ swgTest.wheel({ deltaY: -100, deltaMode: 0, wheelDeltaY: 120 }, 2008); });
	MAIN_THREAD_EM_ASM({ swgTest.wheel({ deltaY: 3, deltaMode: 1 }, 2009); });
	n = drain(ms, buf, 600, &dhr);
	DWORD const wantOfs[]  = { DIMOFS_X, DIMOFS_Y, DIMOFS_Y, DIMOFS_BUTTON0, DIMOFS_BUTTON0, DIMOFS_BUTTON1, DIMOFS_BUTTON2, DIMOFS_BUTTON3, DIMOFS_BUTTON4, DIMOFS_Z, DIMOFS_Z };
	DWORD const wantData[] = { 5, static_cast<DWORD>(-3), 7, 0x80, 0x00, 0x80, 0x80, 0x80, 0x80, 120, static_cast<DWORD>(-120) };
	CHECK(dhr == DI_OK && n == 11, "mouse count %lu", n);
	for (DWORD i = 0; i < n && i < 11; ++i)
		CHECK(buf[i].dwOfs == wantOfs[i] && buf[i].dwData == wantData[i], "mouse item %lu: ofs %lu data %ld want ofs %lu data %ld", i, buf[i].dwOfs, (long)buf[i].dwData, wantOfs[i], (long)wantData[i]);
	CHECK(n >= 3 && buf[0].dwSequence == buf[1].dwSequence && buf[2].dwSequence != buf[1].dwSequence, "X/Y of one movement share dwSequence");

	// ---- cross-device ordering as DirectInput::update merges it ----
	key("KeyW", 1, 0, 3000); move(1, 0, 3001); key("KeyW", 0, 0, 3002); button(0, 1, 3003); key("KeyS", 1, 0, 3004);
	DIDEVICEOBJECTDATA kbuf[16], mbuf[16];
	DWORD kn = drain(kb, kbuf, 16, NULL), mn = drain(ms, mbuf, 16, NULL), ki = 0, mi = 0;
	DWORD order[8]; int on = 0;
	while (ki < kn || mi < mn)
	{
		bool takeKb = mi >= mn || (ki < kn && DISEQUENCE_COMPARE(mbuf[mi].dwSequence, >, kbuf[ki].dwSequence));
		order[on++] = takeKb ? kbuf[ki++].dwTimeStamp : mbuf[mi++].dwTimeStamp;
	}
	CHECK(on == 5 && order[0] == at(3000) && order[1] == at(3001) && order[2] == at(3002) && order[3] == at(3003) && order[4] == at(3004), "merged order");

	// ---- overflow: newest events lost, DI_BUFFEROVERFLOW once ----
	IDirectInputDevice8A *small = createDevice(di, GUID_SysKeyboard, &c_dfDIKeyboard, 4, hwnd);
	CHECK(small->Acquire() == DI_OK, "acquire small");
	key("KeyW", 0, 0, 1); kb->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), NULL, &(n = 600), 0); // flush kb
	small->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), NULL, &(n = 600), 0);
	for (int i = 0; i < 6; ++i) key("KeyA", i % 2 == 0, 0, 4000 + i);
	n = drain(small, buf, 600, &dhr);
	CHECK(dhr == DI_BUFFEROVERFLOW && n == 4 && buf[0].dwTimeStamp == at(4000) && buf[3].dwTimeStamp == at(4003), "overflow hr %08lx n %lu first %lu", dhr, n, buf[0].dwTimeStamp);
	n = drain(small, buf, 600, &dhr);
	CHECK(dhr == DI_OK && n == 0, "overflow cleared");
	n = drain(kb, buf, 600, &dhr);
	CHECK(dhr == DI_OK && n == 6, "big buffer kept all 6 (%lu)", n);
	// PEEK leaves data and the overflow flag
	for (int i = 0; i < 5; ++i) key("KeyA", i % 2 == 0, 0, 4100 + i);
	n = 600; dhr = small->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &n, DIGDD_PEEK);
	CHECK(dhr == DI_BUFFEROVERFLOW && n == 4, "peek");
	n = drain(small, buf, 2, &dhr);
	CHECK(dhr == DI_BUFFEROVERFLOW && n == 2 && buf[0].dwTimeStamp == at(4100), "read 2 after peek");
	n = drain(small, buf, 600, &dhr);
	CHECK(dhr == DI_OK && n == 2 && buf[0].dwTimeStamp == at(4102), "remaining 2");
	small->Release();

	// ---- dwTimeStamp is the GetTickCount clock (Windows stamps DirectInput data with it) ----
	{
		drain(kb, buf, 600, NULL);   // flush
		DWORD const before = GetTickCount();
		MAIN_THREAD_EM_ASM({ swgTest.key('KeyQ', 1, 0, performance.now()); swgTest.key('KeyQ', 0, 0, performance.now()); });
		DWORD const after = GetTickCount();
		n = drain(kb, buf, 600, &dhr);
		CHECK(n == 2 && buf[0].dwTimeStamp + 16 >= before && buf[1].dwTimeStamp <= after + 16 && buf[0].dwTimeStamp <= buf[1].dwTimeStamp,
		      "tick clock: n %u %u..%u not in [%u, %u]", (unsigned)n, n ? (unsigned)buf[0].dwTimeStamp : 0u, n > 1 ? (unsigned)buf[1].dwTimeStamp : 0u, (unsigned)before, (unsigned)after);
		CHECK(n == 2 && buf[0].dwTimeStamp > 3600000, "tick clock counts from boot (uptime >= 1 h): %u", n ? (unsigned)buf[0].dwTimeStamp : 0u);
	}

	// ---- property while acquired, unbuffered, data format checks ----
	DIPROPDWORD p; p.diph.dwSize = sizeof(p); p.diph.dwHeaderSize = sizeof(DIPROPHEADER); p.diph.dwObj = 0; p.diph.dwHow = DIPH_DEVICE; p.dwData = 8;
	CHECK(kb->SetProperty(DIPROP_BUFFERSIZE, &p.diph) == DIERR_ACQUIRED, "SetProperty while acquired");
	CHECK(kb->SetDataFormat(&c_dfDIKeyboard) == DIERR_ACQUIRED, "SetDataFormat while acquired");
	p.dwData = 0;
	CHECK(kb->GetProperty(DIPROP_BUFFERSIZE, &p.diph) == DI_OK && p.dwData == 512, "GetProperty buffersize %lu", p.dwData);
	IDirectInputDevice8A *unbuf = NULL;
	di->CreateDevice(GUID_SysMouse, &unbuf, 0);
	CHECK(unbuf->Acquire() == DIERR_INVALIDPARAM, "acquire without data format");
	unbuf->SetDataFormat(&c_dfDIMouse);
	CHECK(unbuf->Acquire() == DI_OK, "background default cooperative level acquires");
	CHECK(unbuf->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &(n = 4), 0) == DIERR_NOTBUFFERED, "notbuffered");
	DIPROPRANGE r; memset(&r, 0, sizeof(r)); r.diph.dwSize = sizeof(r); r.diph.dwHeaderSize = sizeof(DIPROPHEADER); r.diph.dwHow = DIPH_BYOFFSET; r.diph.dwObj = 100; // no object at offset 100 in c_dfDIMouse
	CHECK(unbuf->GetProperty(DIPROP_RANGE, &r.diph) == DIERR_OBJECTNOTFOUND, "range of missing object");
	unbuf->Release();
	IDirectInputDevice8A *joy = NULL;
	CHECK(di->CreateDevice(GUID_Joystick, &joy, 0) == DIERR_DEVICENOTREG, "no joystick device");

	// ---- focus loss: INPUTLOST, reacquire refused until focus returns, buffer emptied ----
	key("KeyE", 1, 0, 5000);
	focus(0);
	key("KeyR", 1, 0, 5001);
	n = 600;
	CHECK(kb->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &n, 0) == DIERR_INPUTLOST, "inputlost");
	CHECK(kb->Poll() == DIERR_INPUTLOST, "poll inputlost");
	CHECK(kb->Acquire() == DIERR_OTHERAPPHASPRIO, "reacquire in background");
	CHECK(kb->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &(n = 600), 0) == DIERR_INPUTLOST, "still lost");
	focus(1);
	key("KeyT", 1, 0, 5002); // after focus, before Acquire: not buffered
	CHECK(kb->Acquire() == DI_OK, "reacquire");
	CHECK(ms->Acquire() == DI_OK, "reacquire mouse");
	n = drain(kb, buf, 600, &dhr);
	CHECK(dhr == DI_OK && n == 0, "acquire empties buffer (%lu)", n);
	key("KeyY", 1, 0, 5003);
	n = drain(kb, buf, 600, &dhr);
	CHECK(n == 1 && buf[0].dwOfs == DIK_Y, "events after reacquire");

	CHECK(kb->Unacquire() == DI_OK && kb->Unacquire() == DI_NOEFFECT, "unacquire");
	CHECK(kb->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), buf, &(n = 600), 0) == DIERR_NOTACQUIRED, "notacquired after unacquire");
	CHECK(kb->SetCooperativeLevel(hwnd, DISCL_FOREGROUND | DISCL_NONEXCLUSIVE | DISCL_NOWINKEY) == DI_OK, "NOWINKEY");
	CHECK(kb->SetCooperativeLevel(hwnd, DISCL_BACKGROUND | DISCL_EXCLUSIVE) == DIERR_UNSUPPORTED, "kb exclusive background");
	CHECK(kb->SetCooperativeLevel(hwnd, DISCL_FOREGROUND) == DIERR_INVALIDPARAM, "missing exclusivity flag");

	// ---- one system cursor (win32 layer), pointer lock owned by DirectInput ----
	// The canvas window, as the client's main window; creating it attaches
	// library_swg_win32.js to the same fake canvas (geometry 400x300, dpr 1).
	WNDCLASS wc; memset(&wc, 0, sizeof(wc));
	wc.lpfnWndProc = DefWindowProcA; wc.hInstance = hinst; wc.lpszClassName = "SwgDInputTest";
	CHECK(RegisterClassA(&wc) != 0, "RegisterClass");
	HWND const main = CreateWindowExA(0, "SwgDInputTest", "test", WS_POPUP, 0, 0, 400, 300, 0, 0, hinst, 0);
	CHECK(main != 0 && swg_win32_main_window() == main, "main window");
	POINT origin = { 0, 0 }; ClientToScreen(main, &origin);

	move(0, 0, 6000, 110, 70);   // canvas CSS (100,50); only the win32 layer moves the cursor
	int cx, cy; swg_input_cursor_get(&cx, &cy);
	POINT gp; GetCursorPos(&gp);
	CHECK(cx == gp.x && cy == gp.y, "swg_input_cursor_get == GetCursorPos (%d,%d / %ld,%ld)", cx, cy, gp.x, gp.y);
	CHECK(cx == origin.x + 100 && cy == origin.y + 50, "unlocked cursor %d,%d", cx, cy);
	swg_input_cursor_absolute(150, 120);
	GetCursorPos(&gp);
	CHECK(gp.x == 150 && gp.y == 120, "swg_input_cursor_absolute -> SetCursorPos (%ld,%ld)", gp.x, gp.y);

	n = drain(ms, buf, 600, NULL);   // flush
	MAIN_THREAD_EM_ASM({ swgTest.lock(1); });
	move(-50, 20, 6002);
	swg_input_cursor_get(&cx, &cy);
	CHECK(cx == 100 && cy == 140, "locked: movement added to the cursor exactly once (%d,%d)", cx, cy);
	n = drain(ms, buf, 600, &dhr);
	CHECK(n == 2 && (LONG)buf[0].dwData == -50 && (LONG)buf[1].dwData == 20, "DirectInput raw deltas under lock (n=%lu hr=%08lx)", n, dhr);
	MAIN_THREAD_EM_ASM({ swgTest.lock(0); });

	int cl, ct, cr, cb;
	CHECK(swg_win32_get_clip_cursor(&cl, &ct, &cr, &cb) == 0, "no clip before confine");
	swg_input_confine(true);
	RECT clip; GetClipCursor(&clip);
	CHECK(swg_win32_get_clip_cursor(&cl, &ct, &cr, &cb) == 1 && cl == origin.x && ct == origin.y && cr == origin.x + 400 && cb == origin.y + 300,
		"confine -> ClipCursor(client area) %d,%d,%d,%d", cl, ct, cr, cb);
	swg_input_cursor_absolute(1000, -5);
	GetCursorPos(&gp);
	CHECK(gp.x == cr - 1 && gp.y == ct, "cursor clamped to the clip (%ld,%ld)", gp.x, gp.y);
	button(0, 1, 6003); button(0, 0, 6004);
	int lockRequests = MAIN_THREAD_EM_ASM_INT({ return swgTest.canvas.lockRequests; });
	CHECK(lockRequests == 2, "pointer lock requested once by confine and retried on mousedown (%d); win32 layer requests none", lockRequests);
	swg_input_confine(false);
	CHECK(swg_win32_get_clip_cursor(&cl, &ct, &cr, &cb) == 0, "confine(false) -> ClipCursor(NULL)");
	DestroyWindow(main);

	ms->Release();
	kb->Release();
	di->Release();
	printf("dinput_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures;
}
