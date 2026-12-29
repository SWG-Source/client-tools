// ======================================================================
//
// CuiLayer_PagePointer.h
//
// The mouse pointer as a small layer of the web page above the game's picture. Windows moves its pointer itself, however
// long a game frame takes; the page moves this one once per screen refresh, from the position the game also uses.
// The game hands over each picture once. While the layer cannot be shown the game draws the pointer as before.
// Included by CuiLayer_CursorInterface.cpp only.
//
// ======================================================================

#ifndef INCLUDED_CuiLayer_PagePointer_H
#define INCLUDED_CuiLayer_PagePointer_H

#include <emscripten.h>
#include <stdlib.h>

// ======================================================================

namespace PagePointer
{
	int s_shown = 0;   // atomic: picture the page shows

	// rgba: width * height * 4 bytes from malloc, given back by the page. The size and the hot spot are parts of the game's picture.
	inline void addPicture(int const id, unsigned char *const rgba, int const width, int const height, double const partWidth, double const partHeight, double const hotX, double const hotY)
	{
		MAIN_THREAD_ASYNC_EM_ASM({
			var P = globalThis.SWGPOINTER || (globalThis.SWGPOINTER = { pictures: {}, id: 0, el: null, at: null });
			var p = $1;
			var n = $2 * $3 * 4;
			var heap = typeof wasmMemory !== 'undefined' ? new Uint8Array(wasmMemory.buffer, p, n) : HEAPU8.subarray(p, p + n);
			var c = document.createElement('canvas');
			c.width = $2;
			c.height = $3;
			var context = c.getContext('2d');
			var data = context.createImageData($2, $3);
			data.data.set(heap);
			context.putImageData(data, 0, 0);
			_swg_page_pointer_taken(p);
			P.pictures[$0] = ({ canvas: c, w: $4, h: $5, x: $6, y: $7 });
		}, id, static_cast<double>(reinterpret_cast<size_t>(rgba)), width, height, partWidth, partHeight, hotX, hotY);
	}

	// id 0 hides the pointer.
	inline void show(int const id)
	{
		MAIN_THREAD_ASYNC_EM_ASM({
			var P = globalThis.SWGPOINTER || (globalThis.SWGPOINTER = { pictures: {}, id: 0, el: null, at: null });
			P.id = $0;
			var canvas = document.querySelector('#canvas');
			if (!canvas) return;
			if (!P.el) {
				var el = P.el = document.createElement('div');
				el.setAttribute('aria-hidden', 'true');
				el.style.cssText = 'position:fixed;left:0;top:0;right:auto;bottom:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;z-index:2147483000;display:none;will-change:transform;';
				if (el.showPopover) el.setAttribute('popover', 'manual');
				document.body.appendChild(el);
			}
			P.hide = function() {
				P.at = null;
				if (P.on) {
					P.on = false;
					P.el.style.display = 'none';
					try { if (P.el.hidePopover) P.el.hidePopover(); } catch (e) {}
				}
			};
			P.frame = function() {
				P.running = false;
				var pic = P.pictures[P.id];
				if (!P.id || !pic) { P.hide(); _swg_page_pointer_shown(0); return; }
				P.running = true;
				requestAnimationFrame(P.frame);
				var full = document.fullscreenElement || null;
				var box = canvas.getBoundingClientRect();
				var usable = box.width > 0 && box.height > 0 && (!full || !!P.el.showPopover);
				if (!usable || (typeof SWGWIN32 != 'undefined' && SWGWIN32.messageBoxOpen)) { P.hide(); _swg_page_pointer_shown(usable ? P.id : 0); return; }
				var left = box.left;
				var top = box.top;
				var w = box.width;
				var h = box.height;
				if (full === canvas && canvas.width > 0 && canvas.height > 0 && getComputedStyle(canvas).objectFit === 'contain') {
					var s = Math.min(w / canvas.width, h / canvas.height);
					left += (w - canvas.width * s) / 2;
					top += (h - canvas.height * s) / 2;
					w = canvas.width * s;
					h = canvas.height * s;
				}
				if (!P.on || P.full !== full) {
					P.el.style.display = 'block';
					try {
						if (P.on && P.el.hidePopover) P.el.hidePopover();
						if (P.el.showPopover) P.el.showPopover();
					} catch (e) {}
					P.on = true;
					P.full = full;
					P.at = null;
				}
				if (P.shown !== pic) {
					if (P.shown) P.el.removeChild(P.shown.canvas);
					P.el.appendChild(pic.canvas);
					P.shown = pic;
					P.size = null;
				}
				var size = w + 'x' + h;
				if (P.size !== size) {
					P.size = size;
					pic.canvas.style.cssText = 'display:block;width:' + pic.w * w + 'px;height:' + pic.h * h + 'px;';
				}
				var packed = _swg_page_pointer_position();
				var y = packed % 65536;
				var x = (packed - y) / 65536;
				var dpr = window.devicePixelRatio || 1;
				var at = 'translate(' + Math.round((left + (x / 65535 - pic.x) * w) * dpr) / dpr + 'px,' + Math.round((top + (y / 65535 - pic.y) * h) * dpr) / dpr + 'px)';
				if (P.at !== at) P.el.style.transform = P.at = at;
				_swg_page_pointer_shown(P.id);
			};
			if (!P.running) P.frame();
		}, id);
	}

	// Any picture counts: at a change the old one stays until the page has the new one.
	inline bool isShown()
	{
		return __atomic_load_n(&s_shown, __ATOMIC_SEQ_CST) != 0;
	}
}

// ----------------------------------------------------------------------
// called by the page

extern "C" EMSCRIPTEN_KEEPALIVE void swg_page_pointer_taken(double rgba)
{
	free(reinterpret_cast<void *>(static_cast<size_t>(rgba)));
}

extern "C" EMSCRIPTEN_KEEPALIVE void swg_page_pointer_shown(int id)
{
	__atomic_store_n(&PagePointer::s_shown, id, __ATOMIC_SEQ_CST);
}

// The pointer in the game's window, both parts 0..65535, as x * 65536 + y.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_page_pointer_position()
{
	HWND const window = Os::getWindow();
	POINT p;
	RECT r;
	if (!window || !GetCursorPos(&p) || !ScreenToClient(window, &p) || !GetClientRect(window, &r) || r.right <= 0 || r.bottom <= 0)
		return 0.0;
	double const x = p.x < 0 ? 0.0 : p.x > r.right ? 1.0 : static_cast<double>(p.x) / r.right;
	double const y = p.y < 0 ? 0.0 : p.y > r.bottom ? 1.0 : static_cast<double>(p.y) / r.bottom;
	return static_cast<double>(static_cast<int>(x * 65535.0 + 0.5)) * 65536.0 + static_cast<int>(y * 65535.0 + 0.5);
}

// ======================================================================

#endif
