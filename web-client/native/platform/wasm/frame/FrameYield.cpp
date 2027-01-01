// FrameYield.cpp (PERF-LOOP): C entry points of library_swg_frame.js (see there).
//
// Real functions, not JS-library symbols: the graphics archive refers to them weakly, and wasm-ld leaves a
// weak reference to a JS-library function null without a word, even with -Wl,--undefined. The renderer then falls
// back to the readback present. Link this as an object (app/build-app.sh srcs), not inside an archive.
#include <emscripten/emscripten.h>

extern "C" int swg_frame_js_yield(void);
extern "C" int swg_frame_js_can_wait(void);
extern "C" int swg_frame_js_nap(void);
extern "C" void swg_frame_js_quiet(int on);
extern "C" int swg_frame_js_hidden(void);
extern "C" void swg_frame_js_hold(double ms);
extern "C" void swg_frame_js_tick(void);
extern "C" void swg_winsock_tick(void) __attribute__((weak));   // wasm/winsock/WasmWinsock.cpp

// 1: suspended until the browser took the finished picture. 0: could not suspend. 2: no refresh has ever come.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_frame_yield(void) { return swg_frame_js_yield(); }

// 1: this browser can suspend the game thread. Never suspends.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_frame_can_wait(void) { return swg_frame_js_can_wait(); }

// 1: about 1 ms in the event loop (4 ms while the page is hidden). 0: could not suspend.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_frame_nap(void) { return swg_frame_js_nap(); }

// 1: the page is hidden (minimised, covered, another tab). Never suspends. 0 until the page has answered.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_frame_hidden(void) { return swg_frame_js_hidden(); }

// Blocks the game thread up to ms while the page is hidden; showing the page ends it (HIDDEN-04).
extern "C" EMSCRIPTEN_KEEPALIVE void swg_frame_hold(double ms) { swg_frame_js_hold(ms); }

// Once per round of the game loop: while the page is hidden, runs the due work of the page and of the network thread about
// four times a second (HIDDEN-05). Shown page: one look at the shared word, nothing else.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_frame_tick(void)
{
	static double last = 0;
	if (!swg_frame_js_hidden())
		return;
	double const now = emscripten_get_now();
	if (now - last < 250)
		return;
	last = now;
	swg_frame_js_tick();
	if (&swg_winsock_tick)
		swg_winsock_tick();
}

// 1: wait without making browser objects ([Direct3d9] quietFrameWait). Call it on the game thread, between two yields.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_frame_quiet(int on) { swg_frame_js_quiet(on); }
