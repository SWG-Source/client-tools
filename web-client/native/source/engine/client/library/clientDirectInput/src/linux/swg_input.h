// ======================================================================
//
// swg_input.h  (Emscripten platform layer, clientDirectInput owner)
//
// C linkage API between the browser input layer and the rest of the wasm
// client. Implementation: dinput_web.cpp + library_swg_dinput.js.
//
// Threading: the swg_dinput_web_* producer entry points are called by the
// JS library on the browser main thread (DOM event handlers). They only
// touch lock-free per-device single-producer/single-consumer rings and
// atomics, never block, and are safe while the game loop runs on a pthread
// (PROXY_TO_PTHREAD). The DirectInput COM methods are the consumer side.
//
// ======================================================================

#ifndef INCLUDED_swg_input_H
#define INCLUDED_swg_input_H

#ifdef __cplusplus
extern "C" {
#else
#include <stdbool.h>
#endif

// ---- called by the graphics/window side (Codex) ----------------------

// The system cursor is the win32 layer's (Win32User.cpp); these go through
// user32 so there is one cursor. Coordinates are user32 screen coordinates.

// Confine: true = ClipCursor to the canvas window's client area (unless a clip
// is already set) + request Pointer Lock; false = ClipCursor(NULL) + exit
// Pointer Lock. Pointer Lock is requested only by this layer. Browsers grant it
// only during a user gesture, so a refused request is retried on the next
// mousedown or key press in the game while confinement is still wanted. An
// Escape the browser kept to end the lock is delivered as a key press.
void swg_input_confine(bool confine);

// SetCursorPos(x, y).
void swg_input_cursor_absolute(int x, int y);

// GetCursorPos.
void swg_input_cursor_get(int *x, int *y);

// ---- implemented by the graphics side, called from here -------------

void swg_graphics_display_mode_changed(void);      // on canvas resize / fullscreen change (main thread)

// ---- producer entry points (JS library -> C, main thread) -----------
// Also the injection points for tests. dik: DIK_* scan code 1..255.
// button: DirectInput mouse button index (0 left, 1 right, 2 middle,
// 3 XButton1, 4 XButton2). timeMs: dwTimeStamp value.

unsigned swg_dinput_web_order(void);   // the dwSequence the next event gets
void swg_dinput_web_key(int dik, int down, unsigned timeMs);
void swg_dinput_web_mouse_move(int dx, int dy, unsigned timeMs);
void swg_dinput_web_mouse_button(int button, int down, unsigned timeMs);
void swg_dinput_web_mouse_wheel(int dz, unsigned timeMs);
void swg_dinput_web_focus(int focused);

// Game controllers (Gamepad API pads, index 0..7 = navigator.getGamepads() index). The page writes the pad's
// description and values into the stage (swg_dinput_web_pad_stage(): int32 values[140] = axes X Y Z Rx Ry Rz
// Slider0 Slider1 as logical 0..65535, POV 0..3 in hundredths of a degree or -1, buttons 0..127 as 0x80/0; then
// int32 axisMask, povs, buttons, devType, usage, vid, pid; char name[260]) and calls connect (connected 1) once,
// state for every new report, connect (connected 0) when the pad goes.
void *swg_dinput_web_pad_stage(void);
void swg_dinput_web_pad_connect(int index, int connected);
void swg_dinput_web_pad_state(int index, unsigned timeMs);

#ifdef __cplusplus
}
#endif

#endif
