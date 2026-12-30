// ======================================================================
//
// dinput_web.cpp  (Emscripten platform layer, clientDirectInput owner)
//
// DirectInput 8 (keyboard, system mouse, game controllers) backed by browser
// DOM events and the Gamepad API, for
// clientDirectInput/src/win32/DirectInput.cpp compiled unchanged.
//
// Semantics reproduced (DirectInput 8 on Windows):
//  - buffered data: one ring per device, DIPROP_BUFFERSIZE items; when full,
//    new events are discarded and the next GetDeviceData returns
//    DI_BUFFEROVERFLOW (S_FALSE) with the items that were kept;
//  - DIERR_NOTBUFFERED when the buffer size is 0 (the default);
//  - dwOfs is the data-format offset of the object, matched by the SDK rules
//    (GUID / type / instance, DIDFT_OPTIONAL); dwData 0x80/0x00 for keys and
//    buttons, relative counts for mouse axes (wheel: 120 per notch);
//  - dwSequence from one counter shared by all devices; the X and Y parts of
//    one mouse movement share a sequence number (X first);
//  - dwTimeStamp on the GetTickCount clock (milliseconds since boot, in
//    clock-interrupt steps), stamped at the DOM event's time by the page
//    (library_swg_dinput.js SWGDI.time -> Win32User.cpp swg_win32_tick_at);
//  - Acquire empties the buffer; DISCL_FOREGROUND devices cannot be acquired
//    while the page is not focused (DIERR_OTHERAPPHASPRIO) and lose
//    acquisition on blur (GetDeviceData/Poll then return DIERR_INPUTLOST until
//    Acquire/Unacquire); an unacquired device returns DIERR_NOTACQUIRED;
//  - Acquire on an acquired device / Unacquire on an unacquired one return
//    DI_NOEFFECT; property/format/cooperative-level changes while acquired
//    return DIERR_ACQUIRED.
//  - Auto-repeat is not reported (DirectInput reports physical transitions).
//  - Game controllers: each connected Gamepad API pad (navigator.getGamepads,
//    polled on the page by library_swg_dinput.js) is a HID game controller
//    (DI8DEVCLASS_GAMECTRL). Objects: absolute axes X Y Z Rx Ry Rz Slider
//    Slider (present ones only), POV hats, buttons; c_dfDIJoystick /
//    c_dfDIJoystick2 formats; default DIPROP_RANGE 0..65535, dead zone 0,
//    saturation 10000, all settable per axis or per device (also while
//    acquired); buffered items when an object's cooked value changes (one
//    dwSequence per pad report); GetDeviceState. "standard" mapped pads take
//    the layout DirectInput gives an Xbox controller (see padLayout in the
//    JS library). Unplugging loses acquisition (DIERR_INPUTLOST), Acquire then
//    returns DIERR_UNPLUGGED until the same pad is back; GetCapabilities drops
//    DIDC_ATTACHED. Pads are interrupt-driven (no DIDC_POLLEDDATAFORMAT) and
//    are not force-feedback devices: no DIDC_FORCEFEEDBACK, CreateEffect
//    returns DIERR_UNSUPPORTED (native ends with empty effect templates for
//    the shipped data either way; see NOTES-input.md).
//
// Threading: the DOM side (browser main thread) is the single producer of
// every device ring; the DirectInput caller is the single consumer. Rings
// and state are lock-free (GCC __atomic builtins, no C++ <atomic>: the
// client's STL is STLport 4.5.3). A device's ring is only resized or freed
// after the producer is known not to be inside it (busy counter, seq_cst).
// Consumer-side methods are serialised by one pthread mutex, as DirectInput
// serialises its methods internally. No emscripten proxying is used for
// events; only attach and confine are proxied to the main thread.
//
// ======================================================================

#include "sharedFoundation/WasmWin32Types.h"

#undef  DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>

#include "swg_input.h"

#include <emscripten.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// ----------------------------------------------------------------------
// GUIDs (dxguid.lib values, from the SDK dinput.h)

#define SWG_DEFINE_GUID(name, l, w1, w2, b1, b2, b3, b4, b5, b6, b7, b8) \
	EXTERN_C const GUID name = { l, w1, w2, { b1, b2, b3, b4, b5, b6, b7, b8 } }

SWG_DEFINE_GUID(IID_IDirectInput8A,       0xBF798030,0x483A,0x4DA2,0xAA,0x99,0x5D,0x64,0xED,0x36,0x97,0x00);
SWG_DEFINE_GUID(IID_IDirectInputDevice8A, 0x54D41080,0xDC15,0x4833,0xA4,0x1B,0x74,0x8F,0x73,0xA3,0x81,0x79);
SWG_DEFINE_GUID(IID_IDirectInputEffect,   0xE7E1F7C0,0x88D2,0x11D0,0x9A,0xD0,0x00,0xA0,0xC9,0xA0,0x6E,0x35);
SWG_DEFINE_GUID(GUID_XAxis,   0xA36D02E0,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_YAxis,   0xA36D02E1,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_ZAxis,   0xA36D02E2,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_RxAxis,  0xA36D02F4,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_RyAxis,  0xA36D02F5,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_RzAxis,  0xA36D02E3,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_Slider,  0xA36D02E4,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_Button,  0xA36D02F0,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_Key,     0x55728220,0xD33C,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_POV,     0xA36D02F2,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_Unknown, 0xA36D02F3,0xC9F3,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_SysMouse,    0x6F1D2B60,0xD5A0,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_SysKeyboard, 0x6F1D2B61,0xD5A0,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);
SWG_DEFINE_GUID(GUID_Joystick,    0x6F1D2B70,0xD5A0,0x11CF,0xBF,0xC7,0x44,0x45,0x53,0x54,0x00,0x00);

namespace
{
	const GUID IID_IUnknown_value = { 0x00000000, 0x0000, 0x0000, { 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46 } };
}

// One object per predefined property number (see dinput.h, MAKEDIPROP).
EXTERN_C const GUID swg_dinput_predefined_properties[32] = {};

// ----------------------------------------------------------------------
// Predefined data formats: dumped from the native build's dinput8.lib
// (dilib1/2/3/5.obj: c_rgodfDIMouse, c_rgodfDIKeyboard, c_rgodfDIJoy,
// c_rgodfDIMouse2); see NOTES-input.md.

namespace
{
	DIOBJECTDATAFORMAT s_rgodfDIMouse[7] =
	{
		{ &GUID_XAxis, 0x0, 0x00ffff03, 0x0 },
		{ &GUID_YAxis, 0x4, 0x00ffff03, 0x0 },
		{ &GUID_ZAxis, 0x8, 0x80ffff03, 0x0 },
		{ NULL,        0xc, 0x00ffff0c, 0x0 },
		{ NULL,        0xd, 0x00ffff0c, 0x0 },
		{ NULL,        0xe, 0x80ffff0c, 0x0 },
		{ NULL,        0xf, 0x80ffff0c, 0x0 },
	};

	DIOBJECTDATAFORMAT s_rgodfDIMouse2[11] =
	{
		{ &GUID_XAxis, 0x0,  0x00ffff03, 0x0 },
		{ &GUID_YAxis, 0x4,  0x00ffff03, 0x0 },
		{ &GUID_ZAxis, 0x8,  0x80ffff03, 0x0 },
		{ NULL,        0xc,  0x00ffff0c, 0x0 },
		{ NULL,        0xd,  0x00ffff0c, 0x0 },
		{ NULL,        0xe,  0x80ffff0c, 0x0 },
		{ NULL,        0xf,  0x80ffff0c, 0x0 },
		{ NULL,        0x10, 0x80ffff0c, 0x0 },
		{ NULL,        0x11, 0x80ffff0c, 0x0 },
		{ NULL,        0x12, 0x80ffff0c, 0x0 },
		{ NULL,        0x13, 0x80ffff0c, 0x0 },
	};

	// entry i = { &GUID_Key, i, DIDFT_OPTIONAL | DIDFT_MAKEINSTANCE(i) | DIDFT_BUTTON, 0 } (verified for all 256)
	#define SWG_K(i) { &GUID_Key, (i), 0x8000000cUL | ((DWORD)(i) << 8), 0x0 }
	#define SWG_K8(i) SWG_K(i), SWG_K(i+1), SWG_K(i+2), SWG_K(i+3), SWG_K(i+4), SWG_K(i+5), SWG_K(i+6), SWG_K(i+7)
	#define SWG_K64(i) SWG_K8(i), SWG_K8(i+8), SWG_K8(i+16), SWG_K8(i+24), SWG_K8(i+32), SWG_K8(i+40), SWG_K8(i+48), SWG_K8(i+56)
	DIOBJECTDATAFORMAT s_rgodfDIKeyboard[256] = { SWG_K64(0), SWG_K64(64), SWG_K64(128), SWG_K64(192) };
	#undef SWG_K64
	#undef SWG_K8
	#undef SWG_K

	#define SWG_JB(o) { NULL, (o), 0x80ffff0c, 0x0 }
	DIOBJECTDATAFORMAT s_rgodfDIJoy[44] =
	{
		{ &GUID_XAxis,  0x0,  0x80ffff03, 0x100 },
		{ &GUID_YAxis,  0x4,  0x80ffff03, 0x100 },
		{ &GUID_ZAxis,  0x8,  0x80ffff03, 0x100 },
		{ &GUID_RxAxis, 0xc,  0x80ffff03, 0x100 },
		{ &GUID_RyAxis, 0x10, 0x80ffff03, 0x100 },
		{ &GUID_RzAxis, 0x14, 0x80ffff03, 0x100 },
		{ &GUID_Slider, 0x18, 0x80ffff03, 0x100 },
		{ &GUID_Slider, 0x1c, 0x80ffff03, 0x100 },
		{ &GUID_POV,    0x20, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x24, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x28, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x2c, 0x80ffff10, 0x0 },
		SWG_JB(0x30), SWG_JB(0x31), SWG_JB(0x32), SWG_JB(0x33), SWG_JB(0x34), SWG_JB(0x35), SWG_JB(0x36), SWG_JB(0x37),
		SWG_JB(0x38), SWG_JB(0x39), SWG_JB(0x3a), SWG_JB(0x3b), SWG_JB(0x3c), SWG_JB(0x3d), SWG_JB(0x3e), SWG_JB(0x3f),
		SWG_JB(0x40), SWG_JB(0x41), SWG_JB(0x42), SWG_JB(0x43), SWG_JB(0x44), SWG_JB(0x45), SWG_JB(0x46), SWG_JB(0x47),
		SWG_JB(0x48), SWG_JB(0x49), SWG_JB(0x4a), SWG_JB(0x4b), SWG_JB(0x4c), SWG_JB(0x4d), SWG_JB(0x4e), SWG_JB(0x4f),
	};
	#undef SWG_JB
}

// Native dinput.h sizes: 24/16 on x86, 32/24 on x64 (pointer-sized lpObjDf / pguid).
#if defined(__wasm64__)
static_assert(sizeof(DIDATAFORMAT) == 32 && sizeof(DIOBJECTDATAFORMAT) == 24, "x64 DirectInput format sizes");
#else
static_assert(sizeof(DIDATAFORMAT) == 24 && sizeof(DIOBJECTDATAFORMAT) == 16, "x86 DirectInput format sizes");
#endif
EXTERN_C const DIDATAFORMAT c_dfDIMouse    = { sizeof(DIDATAFORMAT), sizeof(DIOBJECTDATAFORMAT), 0x2, 16,  7,   s_rgodfDIMouse };
EXTERN_C const DIDATAFORMAT c_dfDIMouse2   = { sizeof(DIDATAFORMAT), sizeof(DIOBJECTDATAFORMAT), 0x2, 20,  11,  s_rgodfDIMouse2 };
EXTERN_C const DIDATAFORMAT c_dfDIKeyboard = { sizeof(DIDATAFORMAT), sizeof(DIOBJECTDATAFORMAT), 0x2, 256, 256, s_rgodfDIKeyboard };
EXTERN_C const DIDATAFORMAT c_dfDIJoystick = { sizeof(DIDATAFORMAT), sizeof(DIOBJECTDATAFORMAT), 0x1, 80,  44,  s_rgodfDIJoy };

// c_rgodfDIJoy2 (dilib4.obj, 164 entries): DIJoy's 8 axes, 4 POVs, then 128 buttons, then the velocity, acceleration
// and force aspects of the 8 axes. The SDK's own table puts the two slider entries of each extra aspect at the
// position-slider offsets 24/28 (kept as dumped).
namespace
{
	#define SWG_JB(o) { NULL, (o), 0x80ffff0c, 0x0 }
	#define SWG_JB8(o) SWG_JB(o), SWG_JB(o+1), SWG_JB(o+2), SWG_JB(o+3), SWG_JB(o+4), SWG_JB(o+5), SWG_JB(o+6), SWG_JB(o+7)
	#define SWG_JASPECT(o, a) \
		{ &GUID_XAxis, (o), 0x80ffff03, (a) }, { &GUID_YAxis, (o)+4, 0x80ffff03, (a) }, { &GUID_ZAxis, (o)+8, 0x80ffff03, (a) }, \
		{ &GUID_RxAxis, (o)+12, 0x80ffff03, (a) }, { &GUID_RyAxis, (o)+16, 0x80ffff03, (a) }, { &GUID_RzAxis, (o)+20, 0x80ffff03, (a) }, \
		{ &GUID_Slider, 24, 0x80ffff03, (a) }, { &GUID_Slider, 28, 0x80ffff03, (a) }
	DIOBJECTDATAFORMAT s_rgodfDIJoy2[164] =
	{
		{ &GUID_XAxis,  0x0,  0x80ffff03, 0x100 },
		{ &GUID_YAxis,  0x4,  0x80ffff03, 0x100 },
		{ &GUID_ZAxis,  0x8,  0x80ffff03, 0x100 },
		{ &GUID_RxAxis, 0xc,  0x80ffff03, 0x100 },
		{ &GUID_RyAxis, 0x10, 0x80ffff03, 0x100 },
		{ &GUID_RzAxis, 0x14, 0x80ffff03, 0x100 },
		{ &GUID_Slider, 0x18, 0x80ffff03, 0x100 },
		{ &GUID_Slider, 0x1c, 0x80ffff03, 0x100 },
		{ &GUID_POV,    0x20, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x24, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x28, 0x80ffff10, 0x0 },
		{ &GUID_POV,    0x2c, 0x80ffff10, 0x0 },
		SWG_JB8(48), SWG_JB8(56), SWG_JB8(64), SWG_JB8(72), SWG_JB8(80), SWG_JB8(88), SWG_JB8(96), SWG_JB8(104),
		SWG_JB8(112), SWG_JB8(120), SWG_JB8(128), SWG_JB8(136), SWG_JB8(144), SWG_JB8(152), SWG_JB8(160), SWG_JB8(168),
		SWG_JASPECT(176, 0x200),
		SWG_JASPECT(208, 0x300),
		SWG_JASPECT(240, 0x400),
	};
	#undef SWG_JASPECT
	#undef SWG_JB8
	#undef SWG_JB
}
EXTERN_C const DIDATAFORMAT c_dfDIJoystick2 = { sizeof(DIDATAFORMAT), sizeof(DIOBJECTDATAFORMAT), 0x1, 272, 164, s_rgodfDIJoy2 };

// ----------------------------------------------------------------------
// JS library (library_swg_dinput.js)

extern "C"
{
	void swg_dinput_js_attach(void);                    // proxied sync: install DOM listeners
	void swg_dinput_js_confine(int confine);            // proxied async: pointer lock
}

// ---- ClipCursor -> pointer lock (INP-01/02, Claude INPUT lane 21 Dec 2026) ----
// Native ClipCursor confines the OS pointer; Graphics::constrainMouseCursor calls it with the client area whenever
// the engine owns the window (ConfigClientGraphics constrainMouseCursorToWindow, default true). The page's only
// equivalent is pointer lock, so a clip becoming active requests it (granted at once inside a user gesture, else on
// the next click into the canvas, library_swg_dinput.js) and the clip going away exits it. Under the lock the win32
// layer's virtual cursor follows movementX/Y inside the clip, so SetCursorPos warps hold (INP-03) and DirectInput keeps
// getting motion at the screen edge (OS-adjusted counts, accelerated once; see SWGDI.requestLock).
// weak: a test runner may pair this file with an older sharedFoundation.a (then no hook, as before)
extern "C" __attribute__((weak)) void swg_win32_set_clip_changed_hook(void (*hook)(int active));   // Win32User.cpp

namespace
{
	void clipChanged(int active)
	{
		swg_dinput_js_confine(active ? 1 : 0);
	}

	int s_clipHookInstalled = 0;
}

static void installClipHook()
{
	if (__atomic_exchange_n(&s_clipHookInstalled, 1, __ATOMIC_SEQ_CST))
		return;
	if (swg_win32_set_clip_changed_hook)
		swg_win32_set_clip_changed_hook(clipChanged);
	int l, t, r, b;
	if (swg_win32_get_clip_cursor(&l, &t, &r, &b))
		swg_dinput_js_confine(1);   // Graphics clipped before DirectInput was created
}

// ======================================================================
// Shared device state (producer: DOM thread, consumer: DirectInput caller)

namespace
{
	enum Kind  { K_KEYBOARD = 1, K_MOUSE = 2, K_JOYSTICK = 3 };
	enum State { S_UNACQUIRED = 0, S_ACQUIRED = 1, S_LOST = 2 };

	int const cs_maxSlots         = 32;
	int const cs_keyboardObjects  = 256;  // object index = DIK code (instance), 1..255 exist
	int const cs_mouseButtons     = 5;    // DOM MouseEvent.button 0..4
	int const cs_mouseObjects     = 3 + cs_mouseButtons; // X, Y, Z (wheel), buttons
	int const cs_maxObjects       = cs_keyboardObjects;

	// game controllers: object index 0-7 axes (X Y Z Rx Ry Rz Slider0 Slider1), 8-11 POVs, 12-139 buttons
	int const cs_maxPads          = 8;    // DirectInput.cpp cms_numberOfJoysticks
	int const cs_joyAxes          = 8;
	int const cs_joyPovs          = 4;
	int const cs_joyButtons       = 128;
	int const cs_joyPov0          = cs_joyAxes;
	int const cs_joyButton0       = cs_joyAxes + cs_joyPovs;
	int const cs_joyObjects       = cs_joyButton0 + cs_joyButtons;
	static_assert(cs_joyObjects <= cs_maxObjects, "joystick objects fit the slot tables");

	struct Slot
	{
		int      inUse;         // atomic
		int      state;         // atomic, State
		int      busy;          // atomic, producer inside the ring
		int      overflow;      // atomic
		int      kind;          // set while not acquired
		int      foreground;    // DISCL_FOREGROUND, set while not acquired
		int32_t  objectOffset[cs_maxObjects];   // -1 = not in the data format
		DIDEVICEOBJECTDATA *ring;
		uint32_t capacity;
		uint64_t head;          // atomic, written by producer
		uint64_t tail;          // atomic, written by consumer

		// K_JOYSTICK only
		int      pad;           // s_pads index (immutable while inUse)
		GUID     padGuid;       // the pad instance this device was created for (immutable while inUse)
		DWORD    dataSize;      // data format size (GetDeviceState)
		int      povFillCount;  // data-format POVs with no object: -1 in GetDeviceState
		DWORD    povFill[8];
		int32_t  axisMin[cs_joyAxes];     // atomic: DIPROP_RANGE
		int32_t  axisMax[cs_joyAxes];     // atomic
		int32_t  deadzone[cs_joyAxes];    // atomic: DIPROP_DEADZONE (0..10000)
		int32_t  saturation[cs_joyAxes];  // atomic: DIPROP_SATURATION (0..10000)
		uint32_t acquireGen;    // atomic, bumped by Acquire
		uint32_t seenGen;       // producer only
		int32_t  reported[cs_joyObjects]; // producer only: last cooked value per object
	};

	// One connected Gamepad API pad. desc is written by the producer under a sequence lock (odd = writing).
	struct PadDesc
	{
		int   connected;
		GUID  instance;
		GUID  product;
		DWORD devType;
		WORD  usage;
		int   axisMask;         // bit i: axis i present
		int   povs;
		int   buttons;
		char  name[MAX_PATH];
	};

	struct Pad
	{
		unsigned version;              // atomic sequence lock
		PadDesc  desc;
		int32_t  raw[cs_joyObjects];   // atomic per element: axes logical 0..65535, POV DWORD, buttons 0x80/0
		int      quiet;                // atomic, bit i: axis i may not exist (the page cannot tell) and has not moved yet
	};

	// The page writes one pad's description and values here, then calls swg_dinput_web_pad_connect/_state
	// (main thread only). Field offsets are part of the JS contract (library_swg_dinput.js SWGDI.stage*).
	struct PadStage
	{
		int32_t values[cs_joyObjects];
		int32_t axisMask;   // bits 0-7: axis offered; bits 8-15: the same axis may not exist
		int32_t povs;
		int32_t buttons;
		int32_t devType;
		int32_t usage;
		int32_t vid;
		int32_t pid;
		char    name[MAX_PATH];
	};
	static_assert(offsetof(PadStage, axisMask) == 560 && offsetof(PadStage, name) == 588, "PadStage layout (JS)");

	Pad       s_pads[cs_maxPads];
	PadStage  s_stage;

	Slot            s_slots[cs_maxSlots];
	int             s_foreground;     // atomic, page has focus and is visible
	uint32_t        s_sequence = 1;   // atomic, shared by all devices
	int             s_attached;
	pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;

	template <typename T> inline T aload(T const *p) { return __atomic_load_n(p, __ATOMIC_SEQ_CST); }
	template <typename T> inline void astore(T *p, T v) { __atomic_store_n(p, v, __ATOMIC_SEQ_CST); }

	struct Lock
	{
		Lock() { pthread_mutex_lock(&s_lock); }
		~Lock() { pthread_mutex_unlock(&s_lock); }
	};

	void waitProducerOut(Slot &slot)
	{
		// The producer never blocks inside a ring; if this thread is the
		// producer thread, busy is already 0.
		while (aload(&slot.busy) != 0)
			;
	}

	// producer: append one item if the device is acquired and the object is in its format
	void produce(Slot &slot, int objectIndex, DWORD data, DWORD timeMs, DWORD sequence)
	{
		if (aload(&slot.state) != S_ACQUIRED)
			return;
		__atomic_fetch_add(&slot.busy, 1, __ATOMIC_SEQ_CST);
		if (aload(&slot.state) == S_ACQUIRED)
		{
			int32_t const ofs = slot.objectOffset[objectIndex];
			if (ofs >= 0 && slot.capacity > 0)
			{
				uint64_t const head = __atomic_load_n(&slot.head, __ATOMIC_RELAXED);
				uint64_t const tail = __atomic_load_n(&slot.tail, __ATOMIC_ACQUIRE);
				if (head - tail >= slot.capacity)
					astore(&slot.overflow, 1);
				else
				{
					DIDEVICEOBJECTDATA &d = slot.ring[head % slot.capacity];
					d.dwOfs       = static_cast<DWORD>(ofs);
					d.dwData      = data;
					d.dwTimeStamp = timeMs;
					d.dwSequence  = sequence;
					d.uAppData    = static_cast<UINT_PTR>(-1); // no DIPROP_APPDATA / action map
					__atomic_store_n(&slot.head, head + 1, __ATOMIC_RELEASE);
				}
			}
		}
		__atomic_fetch_sub(&slot.busy, 1, __ATOMIC_SEQ_CST);
	}

	void produceForKind(int kind, int objectIndex, DWORD data, DWORD timeMs, DWORD sequence)
	{
		for (int i = 0; i < cs_maxSlots; ++i)
			if (aload(&s_slots[i].inUse) && s_slots[i].kind == kind)
				produce(s_slots[i], objectIndex, data, timeMs, sequence);
	}

	DWORD nextSequence()
	{
		return __atomic_fetch_add(&s_sequence, 1u, __ATOMIC_SEQ_CST);
	}

	// ------------------------------------------------------------------
	// device objects (for data-format matching)

	struct Object
	{
		GUID const *guid;
		DWORD       type;      // DIDFT_* type bits
		DWORD       instance;
	};

	GUID const *const cs_axisGuids[cs_joyAxes] = { &GUID_XAxis, &GUID_YAxis, &GUID_ZAxis, &GUID_RxAxis, &GUID_RyAxis, &GUID_RzAxis, &GUID_Slider, &GUID_Slider };

	// consumer: a consistent copy of a pad's description; false if not connected
	bool readPad(int index, PadDesc &out)
	{
		Pad const &pad = s_pads[index];
		for (;;)
		{
			unsigned const v = aload(&pad.version);
			if (v & 1)
				continue;
			memcpy(&out, &pad.desc, sizeof(out));
			__atomic_thread_fence(__ATOMIC_ACQUIRE);
			if (aload(&pad.version) == v)
				return out.connected != 0;
		}
	}

	int getJoystickObjects(PadDesc const &d, Object *out)
	{
		DWORD instance = 0;
		for (int a = 0; a < cs_joyAxes; ++a)
		{
			bool const present = (d.axisMask >> a) & 1;
			out[a].guid = present ? cs_axisGuids[a] : NULL;
			out[a].type = DIDFT_ABSAXIS;
			out[a].instance = present ? instance++ : 0xffffffff;
		}
		for (int p = 0; p < cs_joyPovs; ++p)
		{
			out[cs_joyPov0 + p].guid = (p < d.povs) ? &GUID_POV : NULL;
			out[cs_joyPov0 + p].type = DIDFT_POV;
			out[cs_joyPov0 + p].instance = static_cast<DWORD>(p);
		}
		for (int b = 0; b < cs_joyButtons; ++b)
		{
			out[cs_joyButton0 + b].guid = (b < d.buttons) ? &GUID_Button : NULL;
			out[cs_joyButton0 + b].type = DIDFT_PSHBUTTON;
			out[cs_joyButton0 + b].instance = static_cast<DWORD>(b);
		}
		return cs_joyObjects;
	}

	// MulDiv: a * b / c rounded half away from zero
	LONG mulDiv(LONG a, LONG b, LONG c)
	{
		if (c == 0)
			return -1;
		int64_t n = static_cast<int64_t>(a) * b;
		int64_t d = c;
		if (d < 0) { n = -n; d = -d; }
		return static_cast<LONG>(n >= 0 ? (n + d / 2) / d : -((-n + d / 2) / d));
	}

	// Cooked axis value: the device's logical 0..65535 reading mapped to DIPROP_RANGE with DIPROP_DEADZONE
	// (fraction of each half around the centre reported as the centre) and DIPROP_SATURATION (fraction of each
	// half beyond which the extreme is reported), linear in between, per half.
	LONG cookAxis(Slot const &slot, int axis, int32_t raw)
	{
		LONG const logMinAll = 0, logMaxAll = 65535;
		LONG phyMin = aload(&slot.axisMin[axis]);
		LONG phyMax = aload(&slot.axisMax[axis]);
		LONG const dz  = aload(&slot.deadzone[axis]);
		LONG const sat = aload(&slot.saturation[axis]);
		LONG const phyCtr = (phyMin == 0) ? (phyMax >> 1) : static_cast<LONG>(((int64_t)phyMin + phyMax) / 2);
		LONG const logCtr = logMaxAll >> 1;
		LONG const tmp = raw - logCtr;
		LONG lo, hi;
		if (tmp <= 0)
		{
			hi = mulDiv(logMinAll - logCtr, dz, 10000);
			lo = mulDiv(logMinAll - logCtr, sat, 10000);
			phyMax = phyCtr;
		}
		else
		{
			lo = mulDiv(logMaxAll - logCtr, dz, 10000);
			hi = mulDiv(logMaxAll - logCtr, sat, 10000);
			phyMin = phyCtr;
		}
		if (tmp <= lo)
			return phyMin;
		if (tmp >= hi)
			return phyMax;
		return phyMin + mulDiv(tmp - lo, phyMax - phyMin, hi - lo);
	}

	DWORD cookObject(Slot const &slot, int object, int32_t raw)
	{
		if (object < cs_joyAxes)
			return static_cast<DWORD>(cookAxis(slot, object, raw));
		return static_cast<DWORD>(raw);
	}

	int getObjects(int kind, Object *out)
	{
		if (kind == K_KEYBOARD)
		{
			// object index == instance == DIK code; there is no key 0
			out[0].guid = NULL; out[0].type = 0; out[0].instance = 0xffffffff;
			for (int i = 1; i < cs_keyboardObjects; ++i)
			{
				out[i].guid = &GUID_Key;
				out[i].type = DIDFT_PSHBUTTON;
				out[i].instance = static_cast<DWORD>(i);
			}
			return cs_keyboardObjects;
		}
		out[0].guid = &GUID_XAxis; out[0].type = DIDFT_RELAXIS; out[0].instance = 0;
		out[1].guid = &GUID_YAxis; out[1].type = DIDFT_RELAXIS; out[1].instance = 1;
		out[2].guid = &GUID_ZAxis; out[2].type = DIDFT_RELAXIS; out[2].instance = 2;
		for (int b = 0; b < cs_mouseButtons; ++b)
		{
			out[3 + b].guid = &GUID_Button;
			out[3 + b].type = DIDFT_PSHBUTTON;
			out[3 + b].instance = static_cast<DWORD>(3 + b);
		}
		return cs_mouseObjects;
	}

	int propertyNumber(REFGUID rguid)
	{
		uintptr_t const p = reinterpret_cast<uintptr_t>(&rguid);
		uintptr_t const b = reinterpret_cast<uintptr_t>(&swg_dinput_predefined_properties[0]);
		if (p < b || p >= b + sizeof(swg_dinput_predefined_properties) || (p - b) % sizeof(GUID) != 0)
			return 0;
		return static_cast<int>((p - b) / sizeof(GUID));
	}

	// ==================================================================

	class WebDirectInput;

	class WebDevice final : public IDirectInputDevice8A
	{
	public:
		WebDevice(WebDirectInput *parent, int slotIndex, int kind, GUID const &guid);

		HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppvObject);
		ULONG   STDMETHODCALLTYPE AddRef();
		ULONG   STDMETHODCALLTYPE Release();
		HRESULT STDMETHODCALLTYPE GetCapabilities(LPDIDEVCAPS lpDIDevCaps);
		HRESULT STDMETHODCALLTYPE GetProperty(REFGUID rguidProp, LPDIPROPHEADER pdiph);
		HRESULT STDMETHODCALLTYPE SetProperty(REFGUID rguidProp, LPCDIPROPHEADER pdiph);
		HRESULT STDMETHODCALLTYPE Acquire();
		HRESULT STDMETHODCALLTYPE Unacquire();
		HRESULT STDMETHODCALLTYPE GetDeviceData(DWORD cbObjectData, LPDIDEVICEOBJECTDATA rgdod, LPDWORD pdwInOut, DWORD dwFlags);
		HRESULT STDMETHODCALLTYPE SetDataFormat(LPCDIDATAFORMAT lpdf);
		HRESULT STDMETHODCALLTYPE SetCooperativeLevel(HWND hwnd, DWORD dwFlags);
		HRESULT STDMETHODCALLTYPE CreateEffect(REFGUID rguid, LPCDIEFFECT lpeff, LPDIRECTINPUTEFFECT *ppdeff, LPUNKNOWN punkOuter);
		HRESULT STDMETHODCALLTYPE Poll();
		HRESULT STDMETHODCALLTYPE EnumEffectsInFile(LPCSTR lpszFileName, LPDIENUMEFFECTSINFILECALLBACK pec, LPVOID pvRef, DWORD dwFlags);
		HRESULT STDMETHODCALLTYPE GetDeviceState(DWORD cbData, LPVOID lpvData);

		bool isAxisAwake(int axis) const;

	private:
		~WebDevice();
		WebDevice(WebDevice const &);
		WebDevice &operator=(WebDevice const &);

		void unacquireLocked();
		int  findObjectByOffset(DWORD offset) const;
		int  objectCount() const;
		HRESULT joystickAxes(LPCDIPROPHEADER pdiph, bool set, int *axes, int *count) const;
		HRESULT joystickAxisProperty(int property, LPDIPROPHEADER pdiph, bool set);

		WebDirectInput *m_parent;
		ULONG           m_refCount;
		int             m_slotIndex;
		int             m_kind;
		GUID            m_guid;
		bool            m_hasFormat;
		DWORD           m_cooperativeLevel;
	};

	class WebDirectInput final : public IDirectInput8A
	{
	public:
		WebDirectInput() : m_refCount(1) {}

		HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppvObject);
		ULONG   STDMETHODCALLTYPE AddRef();
		ULONG   STDMETHODCALLTYPE Release();
		HRESULT STDMETHODCALLTYPE CreateDevice(REFGUID rguid, LPDIRECTINPUTDEVICE8A *lplpDirectInputDevice, LPUNKNOWN pUnkOuter);
		HRESULT STDMETHODCALLTYPE EnumDevices(DWORD dwDevType, LPDIENUMDEVICESCALLBACKA lpCallback, LPVOID pvRef, DWORD dwFlags);

	private:
		~WebDirectInput() {}
		ULONG m_refCount;
	};

	// ------------------------------------------------------------------

	WebDevice::WebDevice(WebDirectInput *parent, int slotIndex, int kind, GUID const &guid)
	:	m_parent(parent),
		m_refCount(1),
		m_slotIndex(slotIndex),
		m_kind(kind),
		m_guid(guid),
		m_hasFormat(false),
		m_cooperativeLevel(DISCL_BACKGROUND | DISCL_NONEXCLUSIVE) // DirectInput default
	{
		m_parent->AddRef();
	}

	WebDevice::~WebDevice()
	{
		m_parent->Release();
	}

	bool WebDevice::isAxisAwake(int const axis) const
	{
		return m_kind != K_JOYSTICK || axis < 0 || axis >= cs_joyAxes || (aload(&s_pads[s_slots[m_slotIndex].pad].quiet) & (1 << axis)) == 0;
	}

	HRESULT WebDevice::QueryInterface(REFIID riid, void **ppvObject)
	{
		if (!ppvObject)
			return E_POINTER;
		if (riid == IID_IUnknown_value || riid == IID_IDirectInputDevice8A)
		{
			AddRef();
			*ppvObject = this;
			return S_OK;
		}
		*ppvObject = NULL;
		return E_NOINTERFACE;
	}

	ULONG WebDevice::AddRef()
	{
		return __atomic_add_fetch(&m_refCount, 1, __ATOMIC_SEQ_CST);
	}

	ULONG WebDevice::Release()
	{
		ULONG const count = __atomic_sub_fetch(&m_refCount, 1, __ATOMIC_SEQ_CST);
		if (count == 0)
		{
			{
				Lock lock;
				Slot &slot = s_slots[m_slotIndex];
				unacquireLocked();
				astore(&slot.inUse, 0);
				waitProducerOut(slot);
				free(slot.ring);
				slot.ring = NULL;
				slot.capacity = 0;
			}
			delete this;
		}
		return count;
	}

	HRESULT WebDevice::GetCapabilities(LPDIDEVCAPS caps)
	{
		if (!caps)
			return E_POINTER;
		if (caps->dwSize != sizeof(DIDEVCAPS) && caps->dwSize != sizeof(DIDEVCAPS_DX3))
			return DIERR_INVALIDPARAM;
		DWORD const size = caps->dwSize;
		memset(caps, 0, size);
		caps->dwSize  = size;
		caps->dwFlags = DIDC_ATTACHED;
		if (m_kind == K_JOYSTICK)
		{
			PadDesc d;
			bool const attached = readPad(s_slots[m_slotIndex].pad, d) && d.instance == m_guid;
			// interrupt-driven HID device: no DIDC_POLLEDDATAFORMAT; not a force-feedback device
			caps->dwFlags   = attached ? DIDC_ATTACHED : 0;
			caps->dwDevType = d.devType;
			caps->dwAxes    = static_cast<DWORD>(__builtin_popcount(static_cast<unsigned>(d.axisMask)));
			caps->dwButtons = static_cast<DWORD>(d.buttons);
			caps->dwPOVs    = static_cast<DWORD>(d.povs);
		}
		else if (m_kind == K_KEYBOARD)
		{
			caps->dwDevType = DI8DEVTYPE_KEYBOARD | (DI8DEVTYPEKEYBOARD_PCENH << 8);
			caps->dwButtons = cs_keyboardObjects - 1;
		}
		else
		{
			caps->dwDevType = DI8DEVTYPE_MOUSE | (DI8DEVTYPEMOUSE_TRADITIONAL << 8);
			caps->dwAxes    = 3;
			caps->dwButtons = cs_mouseButtons;
		}
		return DI_OK;
	}

	int WebDevice::findObjectByOffset(DWORD offset) const
	{
		if (!m_hasFormat)
			return -1;
		Slot const &slot = s_slots[m_slotIndex];
		int const n = objectCount();
		for (int i = 0; i < n; ++i)
			if (slot.objectOffset[i] >= 0 && static_cast<DWORD>(slot.objectOffset[i]) == offset)
				return i;
		return -1;
	}

	int WebDevice::objectCount() const
	{
		return (m_kind == K_KEYBOARD) ? cs_keyboardObjects : (m_kind == K_JOYSTICK) ? cs_joyObjects : cs_mouseObjects;
	}

	// The axes a DIPROP_RANGE / DEADZONE / SATURATION request names (game controllers).
	HRESULT WebDevice::joystickAxes(LPCDIPROPHEADER pdiph, bool set, int *axes, int *count) const
	{
		*count = 0;
		Slot const &slot = s_slots[m_slotIndex];
		if (pdiph->dwHow == DIPH_DEVICE)
		{
			if (pdiph->dwObj != 0)
				return DIERR_INVALIDPARAM;
			if (!set)
				return DIERR_UNSUPPORTED;     // a device-wide value cannot be read
			PadDesc d;
			readPad(slot.pad, d);
			for (int a = 0; a < cs_joyAxes; ++a)
				if ((d.axisMask >> a) & 1)
					axes[(*count)++] = a;
			return DI_OK;
		}
		int object = -1;
		if (pdiph->dwHow == DIPH_BYOFFSET)
			object = findObjectByOffset(pdiph->dwObj);
		else if (pdiph->dwHow == DIPH_BYID)
		{
			PadDesc d;
			readPad(slot.pad, d);
			Object objects[cs_maxObjects];
			getJoystickObjects(d, objects);
			BYTE const type = DIDFT_GETTYPE(pdiph->dwObj);
			DWORD const instance = DIDFT_GETINSTANCE(pdiph->dwObj);
			for (int o = 0; o < cs_joyObjects && object < 0; ++o)
				if (objects[o].guid && (type & objects[o].type) && objects[o].instance == instance)
					object = o;
		}
		else
			return DIERR_INVALIDPARAM;
		if (object < 0)
			return DIERR_OBJECTNOTFOUND;
		if (object >= cs_joyAxes)
			return DIERR_UNSUPPORTED;         // POVs and buttons have no range, dead zone or saturation
		axes[0] = object;
		*count = 1;
		return DI_OK;
	}

	HRESULT WebDevice::joystickAxisProperty(int property, LPDIPROPHEADER pdiph, bool set)
	{
		int axes[cs_joyAxes];
		int count = 0;
		HRESULT const hr = joystickAxes(pdiph, set, axes, &count);
		if (FAILED(hr))
			return hr;
		Slot &slot = s_slots[m_slotIndex];
		if (property == 4)
		{
			LPDIPROPRANGE const r = reinterpret_cast<LPDIPROPRANGE>(pdiph);
			if (!set)
			{
				r->lMin = aload(&slot.axisMin[axes[0]]);
				r->lMax = aload(&slot.axisMax[axes[0]]);
				return DI_OK;
			}
			if (r->lMin > r->lMax)
				return DIERR_INVALIDPARAM;
			for (int i = 0; i < count; ++i)
			{
				astore(&slot.axisMin[axes[i]], static_cast<int32_t>(r->lMin));
				astore(&slot.axisMax[axes[i]], static_cast<int32_t>(r->lMax));
			}
			return DI_OK;
		}
		int32_t *const table = (property == 5) ? slot.deadzone : slot.saturation;
		LPDIPROPDWORD const p = reinterpret_cast<LPDIPROPDWORD>(pdiph);
		if (!set)
		{
			p->dwData = static_cast<DWORD>(aload(&table[axes[0]]));
			return DI_OK;
		}
		if (p->dwData > 10000)
			return DIERR_INVALIDPARAM;
		for (int i = 0; i < count; ++i)
			astore(&table[axes[i]], static_cast<int32_t>(p->dwData));
		return DI_OK;
	}

	HRESULT WebDevice::GetProperty(REFGUID rguidProp, LPDIPROPHEADER pdiph)
	{
		if (!pdiph || pdiph->dwHeaderSize != sizeof(DIPROPHEADER))
			return DIERR_INVALIDPARAM;
		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		switch (propertyNumber(rguidProp))
		{
		case 1: // DIPROP_BUFFERSIZE
			if (pdiph->dwSize != sizeof(DIPROPDWORD) || pdiph->dwHow != DIPH_DEVICE || pdiph->dwObj != 0)
				return DIERR_INVALIDPARAM;
			reinterpret_cast<LPDIPROPDWORD>(pdiph)->dwData = slot.capacity;
			return DI_OK;
		case 2: // DIPROP_AXISMODE
			if (pdiph->dwSize != sizeof(DIPROPDWORD) || pdiph->dwHow != DIPH_DEVICE || pdiph->dwObj != 0)
				return DIERR_INVALIDPARAM;
			if (m_kind == K_JOYSTICK)
			{
				reinterpret_cast<LPDIPROPDWORD>(pdiph)->dwData = DIPROPAXISMODE_ABS;
				return DI_OK;
			}
			if (m_kind != K_MOUSE)
				return DIERR_UNSUPPORTED;
			reinterpret_cast<LPDIPROPDWORD>(pdiph)->dwData = DIPROPAXISMODE_REL;
			return DI_OK;
		case 4: case 5: case 6: // DIPROP_RANGE / DEADZONE / SATURATION
			if (pdiph->dwSize != ((propertyNumber(rguidProp) == 4) ? sizeof(DIPROPRANGE) : sizeof(DIPROPDWORD)))
				return DIERR_INVALIDPARAM;
			if (m_kind == K_JOYSTICK)
				return joystickAxisProperty(propertyNumber(rguidProp), pdiph, false);
			if (pdiph->dwHow == DIPH_BYOFFSET && findObjectByOffset(pdiph->dwObj) < 0)
				return DIERR_OBJECTNOTFOUND;
			// keyboard keys and relative mouse axes have no range/dead zone/saturation
			return DIERR_UNSUPPORTED;
		default:
			return DIERR_UNSUPPORTED;
		}
	}

	HRESULT WebDevice::SetProperty(REFGUID rguidProp, LPCDIPROPHEADER pdiph)
	{
		if (!pdiph || pdiph->dwHeaderSize != sizeof(DIPROPHEADER))
			return DIERR_INVALIDPARAM;
		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		switch (propertyNumber(rguidProp))
		{
		case 1: // DIPROP_BUFFERSIZE
			{
				if (pdiph->dwSize != sizeof(DIPROPDWORD) || pdiph->dwHow != DIPH_DEVICE || pdiph->dwObj != 0)
					return DIERR_INVALIDPARAM;
				if (aload(&slot.state) == S_ACQUIRED)
					return DIERR_ACQUIRED;
				DWORD const size = reinterpret_cast<LPCDIPROPDWORD>(pdiph)->dwData;
				DIDEVICEOBJECTDATA *ring = NULL;
				if (size)
				{
					ring = static_cast<DIDEVICEOBJECTDATA *>(calloc(size, sizeof(DIDEVICEOBJECTDATA)));
					if (!ring)
						return DIERR_OUTOFMEMORY;
				}
				waitProducerOut(slot);
				free(slot.ring);
				slot.ring = ring;
				slot.capacity = size;
				astore(&slot.tail, static_cast<uint64_t>(0));
				astore(&slot.head, static_cast<uint64_t>(0));
				return DI_OK;
			}
		case 2: // DIPROP_AXISMODE
			if (pdiph->dwSize != sizeof(DIPROPDWORD) || pdiph->dwHow != DIPH_DEVICE || pdiph->dwObj != 0)
				return DIERR_INVALIDPARAM;
			if (aload(&slot.state) == S_ACQUIRED)
				return DIERR_ACQUIRED;
			if (m_kind == K_JOYSTICK)   // the pad's axes are absolute
				return reinterpret_cast<LPCDIPROPDWORD>(pdiph)->dwData == DIPROPAXISMODE_ABS ? DI_OK : DIERR_UNSUPPORTED;
			if (m_kind != K_MOUSE)
				return DIERR_UNSUPPORTED;
			// the browser source is relative only; absolute mode is not provided
			return reinterpret_cast<LPCDIPROPDWORD>(pdiph)->dwData == DIPROPAXISMODE_REL ? DI_OK : DIERR_UNSUPPORTED;
		case 4: case 5: case 6:
			if (pdiph->dwSize != ((propertyNumber(rguidProp) == 4) ? sizeof(DIPROPRANGE) : sizeof(DIPROPDWORD)))
				return DIERR_INVALIDPARAM;
			// range, dead zone and saturation may change while the device is acquired
			if (m_kind == K_JOYSTICK)
				return joystickAxisProperty(propertyNumber(rguidProp), const_cast<LPDIPROPHEADER>(pdiph), true);
			if (pdiph->dwHow == DIPH_BYOFFSET && findObjectByOffset(pdiph->dwObj) < 0)
				return DIERR_OBJECTNOTFOUND;
			return DIERR_UNSUPPORTED;
		default:
			return DIERR_UNSUPPORTED;
		}
	}

	HRESULT WebDevice::Acquire()
	{
		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		if (!m_hasFormat)
			return DIERR_INVALIDPARAM;
		if (aload(&slot.state) == S_ACQUIRED)
			return DI_NOEFFECT;
		PadDesc pad;
		if (m_kind == K_JOYSTICK && !(readPad(slot.pad, pad) && pad.instance == m_guid))
			return DIERR_UNPLUGGED;
		bool const foreground = (m_cooperativeLevel & DISCL_FOREGROUND) != 0;
		if (foreground && !aload(&s_foreground))
			return DIERR_OTHERAPPHASPRIO;

		// a newly acquired device starts with an empty buffer (and, for a pad, the current state as reported)
		waitProducerOut(slot);
		astore(&slot.tail, aload(&slot.head));
		astore(&slot.overflow, 0);
		__atomic_fetch_add(&slot.acquireGen, 1u, __ATOMIC_SEQ_CST);
		astore(&slot.state, static_cast<int>(S_ACQUIRED));

		// the pad may have gone between the check and the store: acquired, but its input is lost
		if (m_kind == K_JOYSTICK && !(readPad(slot.pad, pad) && pad.instance == m_guid))
		{
			int expected = S_ACQUIRED;
			__atomic_compare_exchange_n(&slot.state, &expected, static_cast<int>(S_LOST), false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
			return DI_OK;
		}

		// focus may have gone between the check and the store
		if (foreground && !aload(&s_foreground))
		{
			astore(&slot.state, static_cast<int>(S_UNACQUIRED));
			waitProducerOut(slot);
			return DIERR_OTHERAPPHASPRIO;
		}
		return DI_OK;
	}

	void WebDevice::unacquireLocked()
	{
		Slot &slot = s_slots[m_slotIndex];
		astore(&slot.state, static_cast<int>(S_UNACQUIRED));
		waitProducerOut(slot);
	}

	HRESULT WebDevice::Unacquire()
	{
		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		int const state = aload(&slot.state);
		unacquireLocked();
		return state == S_ACQUIRED ? DI_OK : DI_NOEFFECT;
	}

	HRESULT WebDevice::GetDeviceData(DWORD cbObjectData, LPDIDEVICEOBJECTDATA rgdod, LPDWORD pdwInOut, DWORD dwFlags)
	{
		if (!pdwInOut)
			return E_POINTER;
		if (cbObjectData != sizeof(DIDEVICEOBJECTDATA) && cbObjectData != sizeof(DIDEVICEOBJECTDATA_DX3))
			return DIERR_INVALIDPARAM;
		if (dwFlags & ~static_cast<DWORD>(DIGDD_PEEK))
			return DIERR_INVALIDPARAM;

		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		int const state = aload(&slot.state);
		if (state == S_LOST)
			return DIERR_INPUTLOST;
		if (state != S_ACQUIRED)
			return DIERR_NOTACQUIRED;
		if (slot.capacity == 0)
			return DIERR_NOTBUFFERED;

		uint64_t const tail = __atomic_load_n(&slot.tail, __ATOMIC_RELAXED);
		uint64_t const head = __atomic_load_n(&slot.head, __ATOMIC_ACQUIRE);
		uint64_t available = head - tail;
		DWORD const count = (available < *pdwInOut) ? static_cast<DWORD>(available) : *pdwInOut;

		if (rgdod)
		{
			unsigned char *out = reinterpret_cast<unsigned char *>(rgdod);
			for (DWORD i = 0; i < count; ++i)
				memcpy(out + i * cbObjectData, &slot.ring[(tail + i) % slot.capacity], cbObjectData);
		}
		*pdwInOut = count;

		HRESULT result = DI_OK;
		if (aload(&slot.overflow))
		{
			result = DI_BUFFEROVERFLOW;
			if (!(dwFlags & DIGDD_PEEK))
				astore(&slot.overflow, 0);
		}
		if (!(dwFlags & DIGDD_PEEK))
			__atomic_store_n(&slot.tail, tail + count, __ATOMIC_RELEASE);
		return result;
	}

	HRESULT WebDevice::SetDataFormat(LPCDIDATAFORMAT lpdf)
	{
		if (!lpdf)
			return E_POINTER;
		if (lpdf->dwSize != sizeof(DIDATAFORMAT) || lpdf->dwObjSize != sizeof(DIOBJECTDATAFORMAT) || (lpdf->dwDataSize % 4) != 0 || (lpdf->dwNumObjs && !lpdf->rgodf))
			return DIERR_INVALIDPARAM;

		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		if (aload(&slot.state) == S_ACQUIRED)
			return DIERR_ACQUIRED;

		Object objects[cs_maxObjects];
		int objectCount;
		if (m_kind == K_JOYSTICK)
		{
			PadDesc d;
			readPad(slot.pad, d);
			objectCount = getJoystickObjects(d, objects);
		}
		else
			objectCount = getObjects(m_kind, objects);
		int32_t offsets[cs_maxObjects];
		for (int i = 0; i < cs_maxObjects; ++i)
			offsets[i] = -1;
		DWORD povFill[8];
		int povFillCount = 0;

		for (DWORD e = 0; e < lpdf->dwNumObjs; ++e)
		{
			DIOBJECTDATAFORMAT const &f = lpdf->rgodf[e];
			BYTE  const wantType     = DIDFT_GETTYPE(f.dwType);
			DWORD const wantInstance = DIDFT_GETINSTANCE(f.dwType);
			DWORD const aspect       = f.dwFlags & DIDOI_ASPECTMASK;
			int match = -1;
			// every object here reports position only: a velocity/acceleration/force entry matches nothing
			for (int o = 0; o < objectCount && match < 0 && (aspect == 0 || aspect == DIDOI_ASPECTPOSITION); ++o)
			{
				if (offsets[o] >= 0 || !objects[o].guid)
					continue;
				if (f.pguid && !(*f.pguid == *objects[o].guid))
					continue;
				if (wantType && !(wantType & objects[o].type))
					continue;
				if (wantInstance != 0xffff && wantInstance != objects[o].instance)
					continue;
				match = o;
			}
			if (match < 0)
			{
				if (f.dwType & DIDFT_OPTIONAL)
				{
					// an absent POV reads as centred (-1) in the device state
					if (m_kind == K_JOYSTICK && (wantType & DIDFT_POV) && povFillCount < 8 && f.dwOfs + 4 <= lpdf->dwDataSize)
						povFill[povFillCount++] = f.dwOfs;
					continue;
				}
				return DIERR_INVALIDPARAM;
			}
			if (f.dwOfs >= lpdf->dwDataSize)
				return DIERR_INVALIDPARAM;
			// axes and POVs are DWORDs at DWORD-aligned offsets
			if ((objects[match].type & (DIDFT_AXIS | DIDFT_POV)) && ((f.dwOfs & 3) || f.dwOfs + 4 > lpdf->dwDataSize))
				return DIERR_INVALIDPARAM;
			offsets[match] = static_cast<int32_t>(f.dwOfs);
		}

		memcpy(slot.objectOffset, offsets, sizeof(offsets));
		memcpy(slot.povFill, povFill, sizeof(povFill));
		slot.povFillCount = povFillCount;
		slot.dataSize = lpdf->dwDataSize;
		m_hasFormat = true;
		return DI_OK;
	}

	HRESULT WebDevice::SetCooperativeLevel(HWND hwnd, DWORD dwFlags)
	{
		DWORD const known = DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE | DISCL_FOREGROUND | DISCL_BACKGROUND | DISCL_NOWINKEY;
		DWORD const exclusive = dwFlags & (DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE);
		DWORD const ground    = dwFlags & (DISCL_FOREGROUND | DISCL_BACKGROUND);
		if ((dwFlags & ~known) || (exclusive != DISCL_EXCLUSIVE && exclusive != DISCL_NONEXCLUSIVE) || (ground != DISCL_FOREGROUND && ground != DISCL_BACKGROUND))
			return DIERR_INVALIDPARAM;
		if (!hwnd && (dwFlags & (DISCL_FOREGROUND | DISCL_EXCLUSIVE)))
			return DIERR_INVALIDPARAM;
		if (m_kind == K_KEYBOARD && (dwFlags & DISCL_EXCLUSIVE) && (dwFlags & DISCL_BACKGROUND))
			return DIERR_UNSUPPORTED;

		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		if (aload(&slot.state) == S_ACQUIRED)
			return DIERR_ACQUIRED;
		// The canvas is the only window. DISCL_NOWINKEY is recorded; a page
		// cannot stop the OS Windows/Meta key (the key itself is still reported).
		m_cooperativeLevel = dwFlags;
		slot.foreground = (dwFlags & DISCL_FOREGROUND) ? 1 : 0;
		return DI_OK;
	}

	HRESULT WebDevice::CreateEffect(REFGUID, LPCDIEFFECT, LPDIRECTINPUTEFFECT *ppdeff, LPUNKNOWN)
	{
		// keyboard, mouse and Gamepad API pads are not force-feedback devices
		if (ppdeff)
			*ppdeff = NULL;
		return DIERR_UNSUPPORTED;
	}

	HRESULT WebDevice::Poll()
	{
		Slot &slot = s_slots[m_slotIndex];
		int const state = aload(&slot.state);
		if (state == S_LOST)
			return DIERR_INPUTLOST;
		if (state != S_ACQUIRED)
			return DIERR_NOTACQUIRED;
		return DI_NOEFFECT; // interrupt-driven device: polling not required
	}

	HRESULT WebDevice::EnumEffectsInFile(LPCSTR, LPDIENUMEFFECTSINFILECALLBACK, LPVOID, DWORD)
	{
		// No device here is force-feedback, so any effect a file holds would fail CreateEffect; the shipped .ffe
		// files are archive members that dinput8 cannot open by the "<archive>[<member>]" path either. The client
		// ignores this result (JoystickDevice::loadForceFeedbackEffectIntoTemplate): templates stay empty, as native.
		return DIERR_UNSUPPORTED;
	}

	HRESULT WebDevice::GetDeviceState(DWORD cbData, LPVOID lpvData)
	{
		if (!lpvData)
			return DIERR_INVALIDPARAM;
		Lock lock;
		Slot &slot = s_slots[m_slotIndex];
		int const state = aload(&slot.state);
		if (state == S_LOST)
			return DIERR_INPUTLOST;
		if (state != S_ACQUIRED)
			return DIERR_NOTACQUIRED;
		if (cbData != slot.dataSize)
			return DIERR_INVALIDPARAM;
		// The client reads keyboard and mouse as buffered data only; immediate data is provided for game controllers.
		if (m_kind != K_JOYSTICK)
			return DIERR_UNSUPPORTED;

		unsigned char *const out = static_cast<unsigned char *>(lpvData);
		memset(out, 0, cbData);
		DWORD const centred = 0xffffffffu;
		for (int i = 0; i < slot.povFillCount; ++i)
			memcpy(out + slot.povFill[i], &centred, sizeof(centred));
		Pad const &pad = s_pads[slot.pad];
		for (int o = 0; o < cs_joyObjects; ++o)
		{
			int32_t const ofs = slot.objectOffset[o];
			if (ofs < 0)
				continue;
			DWORD const value = cookObject(slot, o, aload(&pad.raw[o]));
			if (o < cs_joyButton0)
				memcpy(out + ofs, &value, sizeof(value));
			else
				out[ofs] = static_cast<unsigned char>(value);
		}
		return DI_OK;
	}

	// ------------------------------------------------------------------

	HRESULT WebDirectInput::QueryInterface(REFIID riid, void **ppvObject)
	{
		if (!ppvObject)
			return E_POINTER;
		if (riid == IID_IUnknown_value || riid == IID_IDirectInput8A)
		{
			AddRef();
			*ppvObject = this;
			return S_OK;
		}
		*ppvObject = NULL;
		return E_NOINTERFACE;
	}

	ULONG WebDirectInput::AddRef()
	{
		return __atomic_add_fetch(&m_refCount, 1, __ATOMIC_SEQ_CST);
	}

	ULONG WebDirectInput::Release()
	{
		ULONG const count = __atomic_sub_fetch(&m_refCount, 1, __ATOMIC_SEQ_CST);
		if (count == 0)
			delete this;
		return count;
	}

	HRESULT WebDirectInput::CreateDevice(REFGUID rguid, LPDIRECTINPUTDEVICE8A *device, LPUNKNOWN pUnkOuter)
	{
		if (!device)
			return E_POINTER;
		*device = NULL;
		if (pUnkOuter)
			return DIERR_NOAGGREGATION;

		int kind = 0;
		int padIndex = -1;
		if (rguid == GUID_SysKeyboard)
			kind = K_KEYBOARD;
		else if (rguid == GUID_SysMouse)
			kind = K_MOUSE;
		else
		{
			// a game controller's instance GUID (as EnumDevices reported it)
			for (int p = 0; p < cs_maxPads && padIndex < 0; ++p)
			{
				PadDesc d;
				if (readPad(p, d) && d.instance == rguid)
					padIndex = p;
			}
			if (padIndex < 0)
				return DIERR_DEVICENOTREG;
			kind = K_JOYSTICK;
		}

		Lock lock;
		for (int i = 0; i < cs_maxSlots; ++i)
		{
			Slot &slot = s_slots[i];
			if (aload(&slot.inUse))
				continue;
			waitProducerOut(slot);
			slot.kind = kind;
			slot.foreground = 0;
			for (int o = 0; o < cs_maxObjects; ++o)
				slot.objectOffset[o] = -1;
			slot.ring = NULL;
			slot.capacity = 0;
			slot.pad = padIndex;
			slot.padGuid = rguid;
			slot.dataSize = 0;
			slot.povFillCount = 0;
			for (int a = 0; a < cs_joyAxes; ++a)
			{
				// DirectInput defaults for a HID axis
				astore(&slot.axisMin[a], static_cast<int32_t>(0));
				astore(&slot.axisMax[a], static_cast<int32_t>(65535));
				astore(&slot.deadzone[a], static_cast<int32_t>(0));
				astore(&slot.saturation[a], static_cast<int32_t>(10000));
			}
			astore(&slot.acquireGen, 0u);
			slot.seenGen = 0;
			astore(&slot.head, static_cast<uint64_t>(0));
			astore(&slot.tail, static_cast<uint64_t>(0));
			astore(&slot.overflow, 0);
			astore(&slot.state, static_cast<int>(S_UNACQUIRED));
			astore(&slot.inUse, 1);
			*device = new WebDevice(this, i, kind, rguid);
			return DI_OK;
		}
		return DIERR_OUTOFMEMORY;
	}

	HRESULT WebDirectInput::EnumDevices(DWORD dwDevType, LPDIENUMDEVICESCALLBACKA lpCallback, LPVOID pvRef, DWORD dwFlags)
	{
		if (!lpCallback)
			return DIERR_INVALIDPARAM;

		struct Entry { GUID const *guid; DWORD devType; DWORD devClass; char const *name; };
		Entry const entries[2] =
		{
			{ &GUID_SysMouse,    DI8DEVTYPE_MOUSE | (DI8DEVTYPEMOUSE_TRADITIONAL << 8), DI8DEVCLASS_POINTER,  "Mouse" },
			{ &GUID_SysKeyboard, DI8DEVTYPE_KEYBOARD | (DI8DEVTYPEKEYBOARD_PCENH << 8), DI8DEVCLASS_KEYBOARD, "Keyboard" },
		};

		// No game controllers and no force-feedback devices are present.
		if (dwFlags & DIEDFL_FORCEFEEDBACK)
			return DI_OK;

		for (int i = 0; i < 2; ++i)
		{
			Entry const &e = entries[i];
			bool match;
			if (dwDevType == DI8DEVCLASS_ALL)
				match = true;
			else if (dwDevType == DI8DEVCLASS_DEVICE || dwDevType == DI8DEVCLASS_GAMECTRL)
				match = false;
			else if (dwDevType == DI8DEVCLASS_POINTER || dwDevType == DI8DEVCLASS_KEYBOARD)
				match = (dwDevType == e.devClass);
			else
				match = (GET_DIDEVICE_TYPE(dwDevType) == GET_DIDEVICE_TYPE(e.devType));
			if (!match)
				continue;

			DIDEVICEINSTANCEA instance;
			memset(&instance, 0, sizeof(instance));
			instance.dwSize       = sizeof(instance);
			instance.guidInstance = *e.guid;
			instance.guidProduct  = *e.guid;
			instance.dwDevType    = e.devType;
			strcpy(instance.tszInstanceName, e.name);
			strcpy(instance.tszProductName, e.name);
			if (lpCallback(&instance, pvRef) == DIENUM_STOP)
				return DI_OK;
		}

		// game controllers (connected pads only: the page cannot see one that is not attached)
		if (dwDevType != DI8DEVCLASS_ALL && dwDevType != DI8DEVCLASS_GAMECTRL && dwDevType < DI8DEVTYPE_DEVICE)
			return DI_OK;
		for (int p = 0; p < cs_maxPads; ++p)
		{
			PadDesc d;
			if (!readPad(p, d))
				continue;
			if (dwDevType >= DI8DEVTYPE_DEVICE && GET_DIDEVICE_TYPE(dwDevType) != GET_DIDEVICE_TYPE(d.devType))
				continue;
			DIDEVICEINSTANCEA instance;
			memset(&instance, 0, sizeof(instance));
			instance.dwSize       = sizeof(instance);
			instance.guidInstance = d.instance;
			instance.guidProduct  = d.product;
			instance.dwDevType    = d.devType;
			memcpy(instance.tszInstanceName, d.name, sizeof(instance.tszInstanceName));
			memcpy(instance.tszProductName, d.name, sizeof(instance.tszProductName));
			instance.wUsagePage   = 0x01;   // HID generic desktop
			instance.wUsage       = d.usage;
			if (lpCallback(&instance, pvRef) == DIENUM_STOP)
				break;
		}
		return DI_OK;
	}
}

// ======================================================================

EXTERN_C HRESULT WINAPI DirectInput8Create(HINSTANCE hinst, DWORD dwVersion, REFIID riidltf, LPVOID *ppvOut, LPUNKNOWN punkOuter)
{
	if (!ppvOut)
		return E_POINTER;
	*ppvOut = NULL;
	if (punkOuter)
		return DIERR_NOAGGREGATION;
	if (!hinst)
		return DIERR_INVALIDPARAM;
	if (dwVersion < 0x0800)
		return DIERR_OLDDIRECTINPUTVERSION;
	if (dwVersion > 0x0800)
		return DIERR_BETADIRECTINPUTVERSION;
	if (!(riidltf == IID_IDirectInput8A))
		return DIERR_NOINTERFACE; // only the ANSI interface is provided (the client is !UNICODE)

	if (!__atomic_exchange_n(&s_attached, 1, __ATOMIC_SEQ_CST))
		swg_dinput_js_attach();
	installClipHook();

	*ppvOut = static_cast<IDirectInput8A *>(new WebDirectInput());
	return DI_OK;
}

// ======================================================================
// producer entry points (browser main thread)

extern "C"
{

// the dwSequence the next event gets (Win32User.cpp numbers the window's key messages with it)
unsigned swg_dinput_web_order(void)
{
	return __atomic_load_n(&s_sequence, __ATOMIC_SEQ_CST);
}

EMSCRIPTEN_KEEPALIVE void swg_dinput_web_key(int dik, int down, unsigned timeMs)
{
	if (dik <= 0 || dik >= cs_keyboardObjects)
		return;
	produceForKind(K_KEYBOARD, dik, down ? 0x80 : 0x00, timeMs, nextSequence());
}

EMSCRIPTEN_KEEPALIVE void swg_dinput_web_mouse_move(int dx, int dy, unsigned timeMs)
{
	if (!dx && !dy)
		return;
	DWORD const sequence = nextSequence();
	if (dx)
		produceForKind(K_MOUSE, 0, static_cast<DWORD>(dx), timeMs, sequence);
	if (dy)
		produceForKind(K_MOUSE, 1, static_cast<DWORD>(dy), timeMs, sequence);
}

EMSCRIPTEN_KEEPALIVE void swg_dinput_web_mouse_wheel(int dz, unsigned timeMs)
{
	if (!dz)
		return;
	produceForKind(K_MOUSE, 2, static_cast<DWORD>(dz), timeMs, nextSequence());
}

EMSCRIPTEN_KEEPALIVE void swg_dinput_web_mouse_button(int button, int down, unsigned timeMs)
{
	if (button < 0 || button >= cs_mouseButtons)
		return;
	produceForKind(K_MOUSE, 3 + button, down ? 0x80 : 0x00, timeMs, nextSequence());
}

// ---- game controllers (library_swg_dinput.js pad poller) -------------

EMSCRIPTEN_KEEPALIVE void *swg_dinput_web_pad_stage(void)
{
	return &s_stage;
}

namespace
{
	// axes that still rest at the exact centre
	int quietAxes(int quiet, int32_t const *values)
	{
		for (int a = 0; a < cs_joyAxes; ++a)
			if (values[a] != 32768)
				quiet &= ~(1 << a);
		return quiet;
	}

	bool boundTo(Slot &slot, int index, GUID const &instance)
	{
		return aload(&slot.inUse) && slot.kind == K_JOYSTICK && slot.pad == index && slot.padGuid == instance;
	}
}

// R2-INP-07: DirectInput.cpp (this directory). Weak: tests link this file without the client's DirectInput.
void swg_dinput_pad_appeared(void) __attribute__((weak));

// A pad appeared (connected != 0, description and values in s_stage) or went away.
EMSCRIPTEN_KEEPALIVE void swg_dinput_web_pad_connect(int index, int connected)
{
	if (index < 0 || index >= cs_maxPads)
		return;
	Pad &pad = s_pads[index];
	GUID const old = pad.desc.instance;
	int const wasConnected = pad.desc.connected;

	__atomic_fetch_add(&pad.version, 1u, __ATOMIC_SEQ_CST);   // odd: writing
	if (connected)
	{
		PadStage const &s = s_stage;
		DWORD const vidpid = (static_cast<DWORD>(s.pid & 0xffff) << 16) | static_cast<DWORD>(s.vid & 0xffff);
		// guidProduct as DirectInput forms it for a HID device ({PIDVID-0000-0000-0000-504944564944});
		// guidInstance: one per pad slot and product, so the same pad seen again keeps its instance GUID
		GUID const product  = { vidpid, 0, 0, { 0, 0, 'P', 'I', 'D', 'V', 'I', 'D' } };
		GUID const instance = { vidpid, static_cast<WORD>(index), 0x11EF, { 0x80, 0x01, 'D', 'E', 'S', 'T', 0, 0 } };
		pad.desc.instance = instance;
		pad.desc.product  = product;
		pad.desc.devType  = static_cast<DWORD>(s.devType);
		pad.desc.usage    = static_cast<WORD>(s.usage);
		pad.desc.axisMask = s.axisMask & ((1 << cs_joyAxes) - 1);
		pad.desc.povs     = (s.povs < 0) ? 0 : (s.povs > cs_joyPovs ? cs_joyPovs : s.povs);
		pad.desc.buttons  = (s.buttons < 0) ? 0 : (s.buttons > cs_joyButtons ? cs_joyButtons : s.buttons);
		memcpy(pad.desc.name, s.name, sizeof(pad.desc.name));
		pad.desc.name[sizeof(pad.desc.name) - 1] = '\0';
		for (int o = 0; o < cs_joyObjects; ++o)
			astore(&pad.raw[o], s.values[o]);
		astore(&pad.quiet, quietAxes((s.axisMask >> 8) & ((1 << cs_joyAxes) - 1), s.values));
		pad.desc.connected = 1;
	}
	else
		pad.desc.connected = 0;
	__atomic_fetch_add(&pad.version, 1u, __ATOMIC_SEQ_CST);   // even: stable

	// the devices of a pad that went (or was replaced) lose their input until Acquire succeeds again
	if (wasConnected && (!connected || !(old == pad.desc.instance)))
		for (int i = 0; i < cs_maxSlots; ++i)
		{
			Slot &slot = s_slots[i];
			if (!boundTo(slot, index, old))
				continue;
			int expected = S_ACQUIRED;
			__atomic_compare_exchange_n(&slot.state, &expected, static_cast<int>(S_LOST), false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
		}

	// R2-INP-07: a pad the page has not shown before. One that comes back after it was unplugged waits for Find
	// Controllers, as natively.
	static GUID s_seen[32];
	static int s_seenCount;
	bool known = !connected;
	for (int i = 0; i < s_seenCount && !known; ++i)
		known = s_seen[i] == pad.desc.instance;
	if (!known)
	{
		if (s_seenCount < 32)
			s_seen[s_seenCount++] = pad.desc.instance;
		if (swg_dinput_pad_appeared)
			swg_dinput_pad_appeared();
	}
}

// New values of a connected pad (s_stage.values): buffered items for every object whose cooked value changed.
EMSCRIPTEN_KEEPALIVE void swg_dinput_web_pad_state(int index, unsigned timeMs)
{
	if (index < 0 || index >= cs_maxPads)
		return;
	Pad &pad = s_pads[index];
	if (!pad.desc.connected)
		return;
	int32_t const *const values = s_stage.values;
	DWORD sequence = 0;
	for (int i = 0; i < cs_maxSlots; ++i)
	{
		Slot &slot = s_slots[i];
		if (!boundTo(slot, index, pad.desc.instance) || aload(&slot.state) != S_ACQUIRED)
			continue;
		uint32_t const gen = aload(&slot.acquireGen);
		if (gen != slot.seenGen)
		{
			// newly acquired: the state at acquisition is the baseline, not an event
			for (int o = 0; o < cs_joyObjects; ++o)
				slot.reported[o] = static_cast<int32_t>(cookObject(slot, o, aload(&pad.raw[o])));
			slot.seenGen = gen;
		}
		for (int o = 0; o < cs_joyObjects; ++o)
		{
			if (slot.objectOffset[o] < 0)
				continue;
			int32_t const cooked = static_cast<int32_t>(cookObject(slot, o, values[o]));
			if (cooked == slot.reported[o])
				continue;
			slot.reported[o] = cooked;
			if (!sequence)
				sequence = nextSequence();   // one report: one sequence number
			produce(slot, o, static_cast<DWORD>(cooked), timeMs, sequence);
		}
	}
	for (int o = 0; o < cs_joyObjects; ++o)
		astore(&pad.raw[o], values[o]);
	astore(&pad.quiet, quietAxes(aload(&pad.quiet), values));
}

// DirectInput.cpp JoystickDevice::update: may this axis (0-7) be repeated each frame?
int swg_dinput_web_axis_awake(IDirectInputDevice8A *device, int axis)
{
	return static_cast<WebDevice *>(device)->isAxisAwake(axis) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE void swg_dinput_web_focus(int focused)
{
	astore(&s_foreground, focused ? 1 : 0);
	if (!focused)
	{
		for (int i = 0; i < cs_maxSlots; ++i)
		{
			Slot &slot = s_slots[i];
			if (!aload(&slot.inUse) || !slot.foreground)
				continue;
			int expected = S_ACQUIRED;
			__atomic_compare_exchange_n(&slot.state, &expected, static_cast<int>(S_LOST), false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
		}
	}
	// Graphics hears focus natively: user32 sends WM_ACTIVATE, Os.cpp calls its acquiredFocus hook.
}

// ---- public API ------------------------------------------------------
// The system cursor belongs to the win32 layer (Win32User.cpp: a virtual
// cursor clamped to the ClipCursor rectangle, driven by DOM mouse events and,
// under pointer lock, by movementX/Y). These calls go through user32 so the
// client has one cursor; this layer never moves it from DOM events itself.

void swg_input_confine(bool confine)
{
	installClipHook();
	if (confine)
	{
		// Native Graphics clips to the constrained rectangle with ClipCursor.
		// Keep a clip the client already set; otherwise clip to the client
		// area of the canvas window.
		int l, t, r, b;
		HWND const window = swg_win32_main_window();
		if (swg_win32_get_clip_cursor(&l, &t, &r, &b))
			swg_dinput_js_confine(1);   // already clipped (no ClipCursor change): lock now
		else if (window)
		{
			RECT rect;
			POINT topLeft = { 0, 0 };
			if (GetClientRect(window, &rect) && ClientToScreen(window, &topLeft))
			{
				rect.left += topLeft.x; rect.right += topLeft.x;
				rect.top += topLeft.y; rect.bottom += topLeft.y;
				ClipCursor(&rect);   // -> clipChanged(1) -> pointer lock
			}
		}
	}
	else
	{
		int l, t, r, b;
		if (swg_win32_get_clip_cursor(&l, &t, &r, &b))
			ClipCursor(NULL);   // -> clipChanged(0) -> exit pointer lock
		else
			swg_dinput_js_confine(0);
	}
}

void swg_input_cursor_absolute(int x, int y)
{
	SetCursorPos(x, y);
}

void swg_input_cursor_get(int *x, int *y)
{
	POINT p = { 0, 0 };
	GetCursorPos(&p);
	if (x)
		*x = static_cast<int>(p.x);
	if (y)
		*y = static_cast<int>(p.y);
}

}
