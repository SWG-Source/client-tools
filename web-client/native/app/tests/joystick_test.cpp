// ======================================================================
// joystick_test: DirectInput 8 game controllers from the Gamepad API.
// Native (clientDirectInput/src/win32/DirectInput.cpp): installJoystickDevices enumerates
// DI8DEVCLASS_GAMECTRL / DIEDFL_ATTACHEDONLY; each JoystickDevice is created with DIPROP_BUFFERSIZE 512,
// c_dfDIJoystick, GetCapabilities (DIDC_POLLEDDATAFORMAT decides Poll), DIPROP_RANGE by offset for X Y Z Rx Ry Rz
// Slider0 Slider1 (DIERR_OBJECTNOTFOUND = absent, anything else failing is FATAL; >= 2 axes keeps the device),
// DISCL_FOREGROUND | DISCL_EXCLUSIVE, Acquire, then DIPROP_DEADZONE 1000 / DIPROP_SATURATION 9000 by offset while
// acquired, and reads buffered data (axes by offset, POV hundredths of a degree / 0xFFFF centred, buttons 0x80).
// Unplugging: GetDeviceData DIERR_INPUTLOST, Acquire fails until the pad is back.
// This test drives that sequence against dinput_web.cpp + library_swg_dinput.js with a mocked
// navigator.getGamepads (joystick_pre.js). Exit code = number of failures.
// ======================================================================

#include "sharedFoundation/WasmWin32Types.h"
#undef  DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>
#include "swg_input.h"

#include <emscripten.h>
#include <math.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

static int s_failures = 0, s_checks = 0;
#define CHECK(c, ...) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

// ---- page side (main thread) ----
static void xbox(int i) { MAIN_THREAD_EM_ASM({ swgPad.xbox($0); }, i); }
static void generic(int i, int na, int nb) { MAIN_THREAD_EM_ASM({ swgPad.generic($0, $1, $2); }, i, na, nb); }
static void unplug(int i) { MAIN_THREAD_EM_ASM({ swgPad.unplug($0); }, i); }
static void axis(int i, int a, double v) { MAIN_THREAD_EM_ASM({ swgPad.axis($0, $1, $2); }, i, a, v); }
static void press(int i, int b, int down) { MAIN_THREAD_EM_ASM({ swgPad.press($0, $1, $2); }, i, b, down); }
static void value(int i, int b, double v) { MAIN_THREAD_EM_ASM({ swgPad.value($0, $1, $2); }, i, b, v); }
static void poll(double t) { MAIN_THREAD_EM_ASM({ swgPad.poll($0); }, t); }
static void focus(int f) { MAIN_THREAD_EM_ASM({ swgTest.focus($0); }, f); }
static DWORD at(double t)
{ return static_cast<DWORD>(MAIN_THREAD_EM_ASM_INT({ return _swg_win32_tick_at(performance.timeOrigin + $0) | 0; }, t)); }

// ---- enumeration ----
static DIDEVICEINSTANCEA s_found[8];
static int s_count;
static BOOL CALLBACK collect(LPCDIDEVICEINSTANCEA d, LPVOID)
{
	if (s_count < 8)
		s_found[s_count] = *d;
	++s_count;
	return DIENUM_CONTINUE;
}
static int enumerate(IDirectInput8A *di, DWORD type, DWORD flags = DIEDFL_ATTACHEDONLY)
{
	s_count = 0;
	HRESULT const hr = di->EnumDevices(type, collect, NULL, flags);
	CHECK(hr == DI_OK, "EnumDevices %08x", (unsigned)hr);
	return s_count;
}

// ---- properties ----
static HRESULT range(IDirectInputDevice8A *d, DWORD how, DWORD obj, LONG *mn, LONG *mx, bool set = false)
{
	DIPROPRANGE r;
	memset(&r, 0, sizeof(r));
	r.diph.dwSize = sizeof(r);
	r.diph.dwHeaderSize = sizeof(DIPROPHEADER);
	r.diph.dwHow = how;
	r.diph.dwObj = obj;
	if (set) { r.lMin = *mn; r.lMax = *mx; return d->SetProperty(DIPROP_RANGE, &r.diph); }
	HRESULT const hr = d->GetProperty(DIPROP_RANGE, &r.diph);
	*mn = r.lMin; *mx = r.lMax;
	return hr;
}
static HRESULT setDword(IDirectInputDevice8A *d, REFGUID prop, DWORD how, DWORD obj, DWORD v)
{
	DIPROPDWORD p;
	memset(&p, 0, sizeof(p));
	p.diph.dwSize = sizeof(p);
	p.diph.dwHeaderSize = sizeof(DIPROPHEADER);
	p.diph.dwHow = how;
	p.diph.dwObj = obj;
	p.dwData = v;
	return d->SetProperty(prop, &p.diph);
}
static HRESULT getDword(IDirectInputDevice8A *d, REFGUID prop, DWORD how, DWORD obj, DWORD *v)
{
	DIPROPDWORD p;
	memset(&p, 0, sizeof(p));
	p.diph.dwSize = sizeof(p);
	p.diph.dwHeaderSize = sizeof(DIPROPHEADER);
	p.diph.dwHow = how;
	p.diph.dwObj = obj;
	HRESULT const hr = d->GetProperty(prop, &p.diph);
	*v = p.dwData;
	return hr;
}

static DIDEVICEOBJECTDATA s_buf[64];
static DWORD drain(IDirectInputDevice8A *d, HRESULT *hrOut = NULL)
{
	DWORD n = 64;
	HRESULT const hr = d->GetDeviceData(sizeof(DIDEVICEOBJECTDATA), s_buf, &n, 0);
	if (hrOut)
		*hrOut = hr;
	return FAILED(hr) ? 0 : n;
}
static int findOfs(DWORD n, DWORD ofs)
{
	for (DWORD i = 0; i < n; ++i)
		if (s_buf[i].dwOfs == ofs)
			return static_cast<int>(i);
	return -1;
}

// DirectInput dead zone / saturation on 0..65535, centre 32767, from the definition (fractions of each half),
// computed in double: the cooked value is expected within 1 of this.
static double expectedAxis(double v, double dz, double sat)
{
	double const logical = floor((v + 1.0) * 32768.0);
	double const tmp = (logical > 65535.0 ? 65535.0 : logical) - 32767.0;
	double const half = tmp <= 0 ? 32767.0 : 32768.0;
	double const a = fabs(tmp), lo = half * dz / 10000.0, hi = half * sat / 10000.0;
	double frac = (a <= lo) ? 0.0 : (a >= hi) ? 1.0 : (a - lo) / (hi - lo);
	return tmp <= 0 ? 32767.0 - frac * 32767.0 : 32767.0 + frac * 32768.0;
}

int main()
{
	// ---- layouts on wasm64 (x64 SDK sizes) ----
	CHECK(sizeof(DIJOYSTATE) == 80 && sizeof(DIJOYSTATE2) == 272, "DIJOYSTATE %u / DIJOYSTATE2 %u", (unsigned)sizeof(DIJOYSTATE), (unsigned)sizeof(DIJOYSTATE2));
	CHECK(offsetof(DIJOYSTATE2, rgbButtons) == 48 && offsetof(DIJOYSTATE2, lVX) == 176 && offsetof(DIJOYSTATE2, lAX) == 208 && offsetof(DIJOYSTATE2, lFX) == 240, "DIJOYSTATE2 offsets");
	CHECK(DIJOFS_X == 0 && DIJOFS_RZ == 20 && DIJOFS_SLIDER(1) == 28 && DIJOFS_POV(0) == 32 && DIJOFS_BUTTON(31) == 79, "DIJOFS");
#if defined(__wasm64__)
	CHECK(sizeof(DIDEVICEOBJECTDATA) == 24 && sizeof(DIDATAFORMAT) == 32 && sizeof(DIOBJECTDATAFORMAT) == 24, "x64 DirectInput sizes");
#endif
	CHECK(c_dfDIJoystick.dwSize == sizeof(DIDATAFORMAT) && c_dfDIJoystick.dwDataSize == 80 && c_dfDIJoystick.dwNumObjs == 44 && c_dfDIJoystick.dwFlags == DIDF_ABSAXIS, "c_dfDIJoystick");
	CHECK(c_dfDIJoystick2.dwSize == sizeof(DIDATAFORMAT) && c_dfDIJoystick2.dwObjSize == sizeof(DIOBJECTDATAFORMAT) && c_dfDIJoystick2.dwDataSize == 272 && c_dfDIJoystick2.dwNumObjs == 164 && c_dfDIJoystick2.dwFlags == DIDF_ABSAXIS, "c_dfDIJoystick2");
	CHECK(c_dfDIJoystick2.rgodf[140].dwOfs == 176 && c_dfDIJoystick2.rgodf[140].dwFlags == DIDOI_ASPECTVELOCITY && c_dfDIJoystick2.rgodf[147].dwOfs == 28 && c_dfDIJoystick2.rgodf[163].dwFlags == DIDOI_ASPECTFORCE, "c_rgodfDIJoy2 as dumped");

	IDirectInput8A *di = NULL;
	HINSTANCE const hinst = reinterpret_cast<HINSTANCE>(0x400000);
	HWND const hwnd = reinterpret_cast<HWND>(0x10);
	CHECK(DirectInput8Create(hinst, DIRECTINPUT_VERSION, IID_IDirectInput8A, reinterpret_cast<void **>(&di), 0) == DI_OK && di, "DirectInput8Create");
	focus(1);

	// ---- no pad: native's no-joystick path ----
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 0, "no pad: no game controller (%d)", s_count);
	CHECK(enumerate(di, DI8DEVCLASS_ALL) == 2, "no pad: keyboard + mouse (%d)", s_count);
	IDirectInputDevice8A *none = NULL;
	CHECK(di->CreateDevice(GUID_Joystick, &none, 0) == DIERR_DEVICENOTREG && !none, "no pad: CreateDevice");

	// ---- a standard-mapped pad appears ----
	xbox(0);
	poll(1000);
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 1, "one game controller (%d)", s_count);
	DIDEVICEINSTANCEA const inst = s_found[0];
	CHECK(inst.dwSize == sizeof(DIDEVICEINSTANCEA) && inst.dwSize == 580, "instance size");
	CHECK(inst.dwDevType == 0x00010215u && GET_DIDEVICE_TYPE(inst.dwDevType) == DI8DEVTYPE_GAMEPAD && GET_DIDEVICE_SUBTYPE(inst.dwDevType) == DI8DEVTYPEGAMEPAD_STANDARD && (inst.dwDevType & DIDEVTYPE_HID), "devType %08x", (unsigned)inst.dwDevType);
	CHECK(strcmp(inst.tszProductName, "Xbox 360 Controller") == 0 && strcmp(inst.tszInstanceName, "Xbox 360 Controller") == 0, "names '%s' '%s'", inst.tszProductName, inst.tszInstanceName);
	CHECK(inst.guidProduct.Data1 == 0x028e045eu && inst.guidProduct.Data2 == 0 && inst.guidProduct.Data3 == 0 && memcmp(inst.guidProduct.Data4, "\0\0PIDVID", 8) == 0, "guidProduct %08x", (unsigned)inst.guidProduct.Data1);
	CHECK(inst.wUsagePage == 1 && inst.wUsage == 5, "usage %u/%u", inst.wUsagePage, inst.wUsage);
	CHECK(!(inst.guidInstance == GUID_SysMouse) && !(inst.guidInstance == GUID_SysKeyboard), "own instance GUID");
	GUID const padGuid = inst.guidInstance;
	CHECK(enumerate(di, DI8DEVCLASS_ALL) == 3 && s_found[2].guidInstance == padGuid, "ALL: keyboard, mouse, pad (%d)", s_count);
	CHECK(enumerate(di, DI8DEVTYPE_GAMEPAD) == 1 && enumerate(di, DI8DEVTYPE_JOYSTICK) == 0, "by device type");
	CHECK(enumerate(di, DI8DEVCLASS_KEYBOARD) == 1 && enumerate(di, DI8DEVCLASS_POINTER) == 1, "other classes unchanged");
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL, DIEDFL_ATTACHEDONLY | DIEDFL_FORCEFEEDBACK) == 0, "not a force-feedback device");

	// ---- JoystickDevice constructor, step by step ----
	IDirectInputDevice8A *joy = NULL;
	CHECK(di->CreateDevice(padGuid, &joy, 0) == DI_OK && joy, "CreateDevice(guidInstance)");
	CHECK(setDword(joy, DIPROP_BUFFERSIZE, DIPH_DEVICE, 0, 512) == DI_OK, "buffer 512");
	CHECK(joy->SetDataFormat(&c_dfDIJoystick) == DI_OK, "c_dfDIJoystick");
	DIDEVCAPS caps;
	memset(&caps, 0, sizeof(caps));
	caps.dwSize = sizeof(caps);
	CHECK(joy->GetCapabilities(&caps) == DI_OK, "caps");
	CHECK(caps.dwFlags == DIDC_ATTACHED, "caps flags %08x: attached, not polled, no force feedback", (unsigned)caps.dwFlags);
	CHECK(!(caps.dwFlags & DIDC_POLLEDDATAFORMAT) && !(caps.dwFlags & DIDC_FORCEFEEDBACK), "native pollIsNeeded false, no FF");
	CHECK(caps.dwDevType == inst.dwDevType && caps.dwAxes == 5 && caps.dwButtons == 10 && caps.dwPOVs == 1, "caps %u axes %u buttons %u POVs", (unsigned)caps.dwAxes, (unsigned)caps.dwButtons, (unsigned)caps.dwPOVs);

	// getRangeData: X Y Z Rx Ry exist (0..65535), Rz and the sliders do not
	DWORD const axisOfs[8] = { DIJOFS_X, DIJOFS_Y, DIJOFS_Z, DIJOFS_RX, DIJOFS_RY, DIJOFS_RZ, DIJOFS_SLIDER(0), DIJOFS_SLIDER(1) };
	int present = 0;
	for (int a = 0; a < 8; ++a)
	{
		LONG mn = 1, mx = 1;
		HRESULT const hr = range(joy, DIPH_BYOFFSET, axisOfs[a], &mn, &mx);
		if (a < 5)
		{
			CHECK(hr == DI_OK && mn == 0 && mx == 65535, "range of axis %d: %08x %d..%d", a, (unsigned)hr, (int)mn, (int)mx);
			++present;
		}
		else
			CHECK(hr == DIERR_OBJECTNOTFOUND, "axis %d absent: %08x", a, (unsigned)hr);
	}
	CHECK(present >= 2, "native keeps the device (>= 2 axes)");
	LONG mn = 0, mx = 0;
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_BUTTON(0), &mn, &mx) == DIERR_UNSUPPORTED, "range of a button");
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_BUTTON(20), &mn, &mx) == DIERR_OBJECTNOTFOUND, "button 20 absent");
	CHECK(range(joy, DIPH_DEVICE, 0, &mn, &mx) == DIERR_UNSUPPORTED, "device-wide range cannot be read");
	CHECK(range(joy, DIPH_BYID, DIDFT_ABSAXIS | DIDFT_MAKEINSTANCE(1), &mn, &mx) == DI_OK && mx == 65535, "range by id");
	DWORD dw = 7;
	CHECK(getDword(joy, DIPROP_DEADZONE, DIPH_BYOFFSET, DIJOFS_X, &dw) == DI_OK && dw == 0, "default dead zone 0");
	CHECK(getDword(joy, DIPROP_SATURATION, DIPH_BYOFFSET, DIJOFS_X, &dw) == DI_OK && dw == 10000, "default saturation 10000");
	CHECK(getDword(joy, DIPROP_AXISMODE, DIPH_DEVICE, 0, &dw) == DI_OK && dw == DIPROPAXISMODE_ABS, "absolute axes");

	CHECK(joy->SetCooperativeLevel(hwnd, DISCL_FOREGROUND | DISCL_EXCLUSIVE) == DI_OK, "cooperative level");
	CHECK(joy->Acquire() == DI_OK, "acquire");
	CHECK(joy->Poll() == DI_NOEFFECT, "Poll: not a polled device");

	// DirectInput::install: dead zone 10 %, saturation 90 % on X Y Z and Rx Ry Rz, by offset, while acquired
	for (int a = 0; a < 6; ++a)
	{
		HRESULT const hz = setDword(joy, DIPROP_DEADZONE, DIPH_BYOFFSET, axisOfs[a], 1000);
		HRESULT const hs = setDword(joy, DIPROP_SATURATION, DIPH_BYOFFSET, axisOfs[a], 9000);
		if (a < 5)
			CHECK(hz == DI_OK && hs == DI_OK, "dead zone/saturation axis %d %08x %08x", a, (unsigned)hz, (unsigned)hs);
		else
			CHECK(hz == DIERR_OBJECTNOTFOUND && hs == DIERR_OBJECTNOTFOUND, "Rz absent: native ignores");
	}
	CHECK(setDword(joy, DIPROP_DEADZONE, DIPH_BYOFFSET, DIJOFS_X, 10001) == DIERR_INVALIDPARAM, "dead zone > 10000");
	CHECK(getDword(joy, DIPROP_DEADZONE, DIPH_BYOFFSET, DIJOFS_Y, &dw) == DI_OK && dw == 1000, "dead zone read back");
	CHECK(drain(joy) == 0, "nothing buffered at acquisition");

	// ---- axes: dead zone, scaling, saturation ----
	axis(0, 0, 0.05);
	poll(1100);
	CHECK(drain(joy) == 0, "inside the dead zone: no item");
	axis(0, 0, 0.5);
	poll(1200);
	DWORD n = drain(joy);
	double const e05 = expectedAxis(0.5, 1000, 9000);
	CHECK(n == 1 && s_buf[0].dwOfs == DIJOFS_X && fabs((double)(LONG)s_buf[0].dwData - e05) <= 1.0, "X half: %u items, %d (expected %.1f)", (unsigned)n, (int)(LONG)s_buf[0].dwData, e05);
	CHECK(n == 1 && s_buf[0].dwTimeStamp == at(1200), "dwTimeStamp on the GetTickCount clock at the pad report");
	axis(0, 0, 0.95);
	poll(1300);
	CHECK(drain(joy) == 1 && s_buf[0].dwData == 65535, "X saturated at 90 %%: %u", (unsigned)s_buf[0].dwData);
	axis(0, 0, -1.0);
	poll(1400);
	CHECK(drain(joy) == 1 && s_buf[0].dwData == 0, "X full left: %u", (unsigned)s_buf[0].dwData);
	axis(0, 1, 1.0);
	poll(1500);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_Y && s_buf[0].dwData == 65535, "Y down = max (minimal value = up)");
	axis(0, 2, -0.6);
	axis(0, 3, 0.6);
	poll(1600);
	n = drain(joy);
	int const irx = findOfs(n, DIJOFS_RX), iry = findOfs(n, DIJOFS_RY);
	CHECK(n == 2 && irx == 0 && iry == 1, "right stick -> Rx then Ry (%u)", (unsigned)n);
	CHECK(n == 2 && fabs((double)(LONG)s_buf[0].dwData - expectedAxis(-0.6, 1000, 9000)) <= 1.0 && fabs((double)(LONG)s_buf[1].dwData - expectedAxis(0.6, 1000, 9000)) <= 1.0, "Rx/Ry scaled %d %d", (int)s_buf[0].dwData, (int)s_buf[1].dwData);
	CHECK(n == 2 && s_buf[0].dwSequence == s_buf[1].dwSequence, "one report: one sequence number");
	value(0, 6, 1.0);
	poll(1700);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_Z && s_buf[0].dwData == 65535, "left trigger raises Z");
	value(0, 6, 0.0);
	value(0, 7, 1.0);
	poll(1800);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_Z && s_buf[0].dwData == 0, "right trigger lowers Z");
	value(0, 7, 0.0);
	poll(1850);
	CHECK(drain(joy) == 1 && s_buf[0].dwData == 32767, "triggers released: Z centred (%u)", (unsigned)s_buf[0].dwData);

	// range set while acquired, by offset and for the whole device
	mn = -1000; mx = 1000;
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_X, &mn, &mx, true) == DI_OK, "set range while acquired");
	mn = 0; mx = 0;
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_X, &mn, &mx) == DI_OK && mn == -1000 && mx == 1000, "range read back");
	axis(0, 0, 1.0);
	poll(1900);
	CHECK(drain(joy) == 1 && (LONG)s_buf[0].dwData == 1000, "X in -1000..1000: %d", (int)(LONG)s_buf[0].dwData);
	axis(0, 0, 0.0);
	poll(1950);
	CHECK(drain(joy) == 1 && (LONG)s_buf[0].dwData == 0, "X centred in -1000..1000: %d", (int)(LONG)s_buf[0].dwData);
	mn = 5; mx = 4;
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_X, &mn, &mx, true) == DIERR_INVALIDPARAM, "min > max");
	mn = 0; mx = 65535;
	CHECK(range(joy, DIPH_DEVICE, 0, &mn, &mx, true) == DI_OK, "device-wide range");
	CHECK(range(joy, DIPH_BYOFFSET, DIJOFS_X, &mn, &mx) == DI_OK && mn == 0 && mx == 65535, "device-wide range applied to X");
	poll(1960);
	drain(joy);

	// ---- buttons: Xbox layout in DirectInput ----
	press(0, 0, 1);
	poll(2000);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_BUTTON(0) && s_buf[0].dwData == 0x80, "A = button 0 down");
	press(0, 0, 0);
	poll(2100);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_BUTTON(0) && s_buf[0].dwData == 0x00, "A up");
	static int const stdToDi[10][2] = { {1,1}, {2,2}, {3,3}, {4,4}, {5,5}, {8,6}, {9,7}, {10,8}, {11,9}, {0,0} };
	for (int i = 0; i < 9; ++i)
	{
		press(0, stdToDi[i][0], 1);
		poll(2200 + i);
		CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_BUTTON(stdToDi[i][1]) && s_buf[0].dwData == 0x80, "standard button %d -> DirectInput button %d", stdToDi[i][0], stdToDi[i][1]);
		press(0, stdToDi[i][0], 0);
		poll(2300 + i);
		drain(joy);
	}
	press(0, 16, 1);
	poll(2400);
	CHECK(drain(joy) == 0, "guide button not reported");
	press(0, 16, 0);
	press(0, 6, 1);
	poll(2410);
	n = drain(joy);
	CHECK(n == 1 && s_buf[0].dwOfs == DIJOFS_Z, "left trigger is the Z axis, not a button");
	press(0, 6, 0);
	poll(2420);
	drain(joy);

	// ---- POV hat from the d-pad ----
	struct { int up, down, left, right; DWORD pov; } const hats[] = {
		{ 1, 0, 0, 0, 0 }, { 1, 0, 0, 1, 4500 }, { 0, 0, 0, 1, 9000 }, { 0, 1, 0, 1, 13500 }, { 0, 1, 0, 0, 18000 },
		{ 0, 1, 1, 0, 22500 }, { 0, 0, 1, 0, 27000 }, { 1, 0, 1, 0, 31500 }, { 0, 0, 0, 0, 0xFFFFFFFFu } };
	for (unsigned i = 0; i < sizeof(hats) / sizeof(hats[0]); ++i)
	{
		press(0, 12, hats[i].up); press(0, 13, hats[i].down); press(0, 14, hats[i].left); press(0, 15, hats[i].right);
		poll(2500 + i);
		CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_POV(0) && s_buf[0].dwData == hats[i].pov, "POV %u: %08x expected %08x", i, (unsigned)s_buf[0].dwData, (unsigned)hats[i].pov);
	}
	CHECK((hats[8].pov & 0xffff) == 0xffff, "centred as native tests it");
	press(0, 12, 1); press(0, 13, 1);
	poll(2600);
	CHECK(drain(joy) == 0, "up + down cancel: still centred");
	press(0, 12, 0); press(0, 13, 0);

	// ---- GetDeviceState ----
	axis(0, 0, 1.0);
	axis(0, 1, 0.0);
	press(0, 3, 1);
	press(0, 15, 1);
	poll(2700);
	drain(joy);
	DIJOYSTATE js;
	memset(&js, 0xcd, sizeof(js));
	CHECK(joy->GetDeviceState(sizeof(DIJOYSTATE2), &js) == DIERR_INVALIDPARAM, "state size must match the format");
	CHECK(joy->GetDeviceState(sizeof(js), &js) == DI_OK, "GetDeviceState(DIJOYSTATE)");
	CHECK(js.lX == 65535 && js.lY == 32767 && js.lZ == 32767 && js.lRz == 0 && js.rglSlider[0] == 0 && js.rglSlider[1] == 0, "axes %d %d %d rz %d", (int)js.lX, (int)js.lY, (int)js.lZ, (int)js.lRz);
	CHECK(js.rgdwPOV[0] == 9000 && js.rgdwPOV[1] == 0xFFFFFFFFu && js.rgdwPOV[2] == 0xFFFFFFFFu && js.rgdwPOV[3] == 0xFFFFFFFFu, "POVs %08x %08x", (unsigned)js.rgdwPOV[0], (unsigned)js.rgdwPOV[1]);
	CHECK(js.rgbButtons[3] == 0x80 && js.rgbButtons[0] == 0 && js.rgbButtons[10] == 0 && js.rgbButtons[31] == 0, "buttons");

	IDirectInputDevice8A *joy2 = NULL;
	CHECK(di->CreateDevice(padGuid, &joy2, 0) == DI_OK && joy2, "second device on the same pad");
	CHECK(joy2->SetDataFormat(&c_dfDIJoystick2) == DI_OK, "c_dfDIJoystick2");
	CHECK(joy2->GetDeviceState(sizeof(DIJOYSTATE2), NULL) == DIERR_INVALIDPARAM, "null state");
	DIJOYSTATE2 js2;
	CHECK(joy2->GetDeviceState(sizeof(js2), &js2) == DIERR_NOTACQUIRED, "state needs acquisition");
	CHECK(joy2->Acquire() == DI_OK, "acquire (background, non-exclusive default)");
	memset(&js2, 0xcd, sizeof(js2));
	CHECK(joy2->GetDeviceState(sizeof(js2), &js2) == DI_OK, "GetDeviceState(DIJOYSTATE2)");
	CHECK(js2.lX == 65535 && js2.lY == 32768 && js2.rgdwPOV[0] == 9000 && js2.rgbButtons[3] == 0x80 && js2.rgbButtons[127] == 0, "2: default range/dead zone %d %d", (int)js2.lX, (int)js2.lY);
	CHECK(js2.lVX == 0 && js2.lAX == 0 && js2.lFRz == 0 && js2.rglFSlider[1] == 0, "no velocity/acceleration/force objects");
	joy2->Release();

	// ---- unplug and replug ----
	unplug(0);
	poll(3000);
	HRESULT hr = DI_OK;
	CHECK(drain(joy, &hr) == 0 && hr == DIERR_INPUTLOST, "unplugged: GetDeviceData %08x", (unsigned)hr);
	CHECK(joy->Acquire() == DIERR_UNPLUGGED, "unplugged: Acquire");
	CHECK(joy->GetDeviceState(sizeof(DIJOYSTATE), &js) == DIERR_INPUTLOST, "unplugged: GetDeviceState");
	memset(&caps, 0, sizeof(caps));
	caps.dwSize = sizeof(caps);
	CHECK(joy->GetCapabilities(&caps) == DI_OK && !(caps.dwFlags & DIDC_ATTACHED), "unplugged: not attached");
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 0, "unplugged: not enumerated");
	IDirectInputDevice8A *gone = NULL;
	CHECK(di->CreateDevice(padGuid, &gone, 0) == DIERR_DEVICENOTREG, "unplugged: CreateDevice");

	xbox(0);
	poll(3100);
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 1 && s_found[0].guidInstance == padGuid, "replugged: same instance GUID (reaquireJoystick skips it)");
	CHECK(joy->Acquire() == DI_OK, "replugged: Acquire");
	CHECK(drain(joy) == 0, "replugged: empty buffer");
	press(0, 1, 1);
	poll(3200);
	CHECK(drain(joy) == 1 && s_buf[0].dwOfs == DIJOFS_BUTTON(1) && s_buf[0].dwData == 0x80, "replugged: input again");
	CHECK(getDword(joy, DIPROP_DEADZONE, DIPH_BYOFFSET, DIJOFS_X, &dw) == DI_OK && dw == 1000, "properties survive the unplug");

	// ---- focus: DISCL_FOREGROUND as for keyboard and mouse ----
	focus(0);
	CHECK(drain(joy, &hr) == 0 && hr == DIERR_INPUTLOST, "blur: lost");
	CHECK(joy->Acquire() == DIERR_OTHERAPPHASPRIO, "blur: other app has priority");
	focus(1);
	CHECK(joy->Acquire() == DI_OK, "focus back: acquire");

	// ---- force feedback: none, exactly as a non-FF device ----
	IDirectInputEffect *effect = reinterpret_cast<IDirectInputEffect *>(1);
	CHECK(joy->CreateEffect(GUID_Joystick, NULL, &effect, NULL) == DIERR_UNSUPPORTED && effect == NULL, "CreateEffect unsupported");
	CHECK(FAILED(joy->EnumEffectsInFile("patch_12_00.tre[forcefeedback/wpn_fire_hvy.ffe]", NULL, NULL, DIFEF_MODIFYIFNEEDED)), "EnumEffectsInFile fails (result ignored natively)");

	// ---- an unmapped HID stick ----
	generic(1, 3, 12);
	poll(4000);
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 2, "two game controllers (%d)", s_count);
	DIDEVICEINSTANCEA const stick = s_found[1];
	CHECK(stick.dwDevType == 0x00010214u && stick.wUsage == 4 && strcmp(stick.tszProductName, "T.16000M") == 0 && stick.guidProduct.Data1 == 0xb10a044fu, "stick %08x '%s' %08x", (unsigned)stick.dwDevType, stick.tszProductName, (unsigned)stick.guidProduct.Data1);
	CHECK(!(stick.guidInstance == padGuid), "distinct instance GUID");
	IDirectInputDevice8A *st = NULL;
	CHECK(di->CreateDevice(stick.guidInstance, &st, 0) == DI_OK && st, "stick device");
	setDword(st, DIPROP_BUFFERSIZE, DIPH_DEVICE, 0, 512);
	CHECK(st->SetDataFormat(&c_dfDIJoystick) == DI_OK, "stick format");
	memset(&caps, 0, sizeof(caps));
	caps.dwSize = sizeof(caps);
	CHECK(st->GetCapabilities(&caps) == DI_OK && caps.dwFlags == DIDC_ATTACHED && caps.dwAxes == 3 && caps.dwPOVs == 0 && caps.dwButtons == 12, "stick caps");
	CHECK(range(st, DIPH_BYOFFSET, DIJOFS_Z, &mn, &mx) == DI_OK && range(st, DIPH_BYOFFSET, DIJOFS_RX, &mn, &mx) == DIERR_OBJECTNOTFOUND, "stick axes X Y Z");
	CHECK(st->Acquire() == DI_OK, "stick acquire");
	axis(1, 2, -1.0);
	press(1, 11, 1);
	poll(4100);
	n = drain(st);
	CHECK(n == 2 && s_buf[0].dwOfs == DIJOFS_Z && s_buf[0].dwData == 0 && s_buf[1].dwOfs == DIJOFS_BUTTON(11) && s_buf[1].dwData == 0x80, "stick Z and button 11 (%u)", (unsigned)n);
	CHECK(drain(joy) == 0, "the other pad's device sees nothing");
	CHECK(st->GetDeviceState(sizeof(DIJOYSTATE), &js) == DI_OK && js.rgdwPOV[0] == 0xFFFFFFFFu && js.rgdwPOV[3] == 0xFFFFFFFFu && js.lZ == 0, "stick: no POV reads centred");
	generic(2, 1, 4);
	poll(4200);
	CHECK(enumerate(di, DI8DEVCLASS_GAMECTRL) == 3, "single-axis device enumerated (%d)", s_count);
	IDirectInputDevice8A *one = NULL;
	CHECK(di->CreateDevice(s_found[2].guidInstance, &one, 0) == DI_OK && one && one->SetDataFormat(&c_dfDIJoystick) == DI_OK, "single-axis device");
	int axesFound = 0;
	for (int a = 0; a < 8; ++a)
		if (range(one, DIPH_BYOFFSET, axisOfs[a], &mn, &mx) == DI_OK)
			++axesFound;
	CHECK(axesFound == 1, "one axis: native's getNumberOfAxis() < 2 drops it (%d)", axesFound);
	one->Release();
	st->Release();
	joy->Release();
	di->Release();

	printf("joystick_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures;
}
