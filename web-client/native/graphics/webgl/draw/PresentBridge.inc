// WebGL2 + PROXY_TO_PTHREAD. The native game loop does not return to JS between
// frames. Keep the public HWND canvas as the input target; only #draw is transferred.
// One reusable RGBA buffer per size. The page never waits for the renderer.
//
// Two ways (R5 PRESENT, BACKEND-06):
// - direct ([Direct3d9] directPresent, default on; page address ?present=direct or ?present=copy wins): #draw is laid
//   over the HWND canvas and the browser shows it itself. A worker's canvas is shown only when the worker returns to
//   its event loop, so present() ends with swg_frame_yield(), which suspends the game thread until the next refresh.
//   No readPixels, no message per picture.
// - copy: the picture is read back and painted by the page. Used when the browser cannot suspend (no JSPI), when
//   the build has no swg_frame_yield (-DSWG_DIRECT_PRESENT), when #draw is not visible, and when no refresh comes.
// An earlier try showed nothing because native.css hides #draw with "display:none", also without the hidden
// attribute. The browser then never sends a refresh. So the style is set here with priority and then checked.
// #canvas keeps input, focus and size: its width and height drive the page's frame ratio and the mouse mapping.
#pragma once
#include <emscripten.h>
#include <pthread.h>
#include <stdint.h>
#ifdef SWG_DIRECT_PRESENT
extern "C" int swg_frame_yield(void);      // wasm/frame/FrameYield.cpp. Never call these through EM_ASM:
extern "C" int swg_frame_can_wait(void);   // no JavaScript may be on the stack while the game is suspended.
extern "C" int swg_frame_nap(void);
extern "C" void swg_frame_quiet(int);
extern "C" int swg_frame_hidden(void);
extern "C" void swg_frame_hold(double);
#else
static int swg_frame_yield(){return 0;}
static int swg_frame_can_wait(){return 0;}
static int swg_frame_nap(){return 0;}
static void swg_frame_quiet(int){}
static int swg_frame_hidden(){return 0;}
static void swg_frame_hold(double){}
#endif
namespace SwgScreen {
static bool direct=false;
static bool quiet=false,quietTold=false;   // wait without making browser objects; may change between two pictures
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
#include "SharedPresent.inc"
#else
static int unseen=0,shownW=0,shownH=0;
static bool attach(bool wanted) {
    direct=false;unseen=shownW=shownH=0;
    if (!EM_ASM_INT({
        return GLctx.canvas instanceof OffscreenCanvas &&
            typeof GLctx.readPixels === 'function' &&
            typeof SharedArrayBuffer !== 'undefined';
    })) return false;
    int generation=MAIN_THREAD_EM_ASM_INT({
        var canvas = document.querySelector(Module['SWG_CANVAS'] || '#canvas');
        // Preserve the entire pthread key on wasm64. The wasm32 i32 argument can be signed.
        var raw = $0;
        var keyNumber = Number(raw);
        if (!Number.isSafeInteger(keyNumber)) return 0;
        if (keyNumber<0 && typeof raw === "number" && keyNumber>=-2147483648) keyNumber+=4294967296;
        if (keyNumber<=0) return 0;
        var worker = PThread.pthreads[keyNumber];
        if (!worker || !canvas || canvas === Module['canvas'] || !globalThis.crossOriginIsolated) return 0;
        var draw = Module['canvas'];
        var asked = globalThis.location ? new URLSearchParams(globalThis.location.search).get('present') : null;
        var direct = $1 !== 0 && (asked === 'direct' || (asked !== 'copy' && $2 !== 0));
        var watcher = null; var timer = 0; var counter = null; var view = null;
        var left; var top; var width; var height;
        function place() {
            // Read the entire input rectangle before changing the display canvas.
            var x=canvas.offsetLeft; var y=canvas.offsetTop;
            var w=canvas.offsetWidth; var h=canvas.offsetHeight;
            var st=draw.style;
            if (x!==left) st.setProperty('left',x+'px','important');
            if (y!==top) st.setProperty('top',y+'px','important');
            if (w!==width) st.setProperty('width',w+'px','important');
            if (h!==height) st.setProperty('height',h+'px','important');
            left=x; top=y; width=w; height=h;
        }
        function showDirect() {
            if (!draw || !draw.isConnected || draw.parentNode !== canvas.parentNode) return false;
            place();
            var set = function(k, v) { draw.style.setProperty(k, v, 'important'); };
            set('display','block'); set('position','absolute'); set('pointer-events','none'); set('margin','0');
            draw.hidden = false;
            var got = getComputedStyle(draw);
            if (got.display === 'none' || got.visibility === 'hidden') { hideDirect(); return false; }
            // Letterboxing can move the input rectangle without resizing it.
            watcher = new ResizeObserver(function() { if (watcher) place(); });
            watcher.observe(canvas);
            watcher.observe(canvas.parentNode);
            timer = setInterval(function() { if (counter) stats.shown = Atomics.load(counter,0); }, 250);
            return true;
        }
        function hideDirect() {
            if (watcher) { watcher.disconnect(); watcher = null; }
            if (timer) { clearInterval(timer); timer = 0; }
            draw.style.setProperty('display','none','important');
            draw.hidden = true;
        }
        function painter() {
            if (!view) view = canvas.getContext('2d',{alpha:false});
            return !!view && typeof view.putImageData === 'function';
        }
        var frame = null;
        var rows = null;
        var key = 'swgScreen';
        var old = Module[key];
        if (old && old.active) return 0;
        var id = old ? old.id + 1 : 1;
        var stats = ({id:id, active:true, shown:0, width:0, height:0, failed:0, displayMs:0, mode:'copy'});
        if (direct && showDirect()) stats.mode = 'direct';
        else { direct = false; if (!painter()) return 0; }
        console.log('SWG present: ' + stats.mode);
        function display(ev) {
            var msg = ev.data;
            if (msg && msg.swgDirect === id && stats.active) {
                if (msg.counter) counter = msg.counter;
                if (msg.width) {
                    if (canvas.width!==msg.width) canvas.width=msg.width;
                    if (canvas.height!==msg.height) canvas.height=msg.height;
                    stats.width=msg.width; stats.height=msg.height;
                    place();
                }
                if (msg.stop) { hideDirect(); painter(); stats.mode='copy'; console.warn('SWG present: copy ('+msg.stop+')'); }
                return;
            }
            if (msg && msg.swgLost === id && stats.active) {
                // To #canvas, not #draw: the engine's own handlers sit on #draw and would run in the middle of a frame.
                canvas.dispatchEvent(new Event('webglcontextlost'));
                return;
            }
            if (!msg || msg.swgPresent !== id || !msg.credit) return;
            var credit = msg.credit;
            var status = -1;
            try {
                if (Atomics.load(credit,0) !== 1 || !stats.active || !canvas.isConnected) throw Error('invalid display state');
                var start = performance.now();
                if(msg.buffer) {
                    var w=msg.width; var h=msg.height; var pitch=w*4;
                    if (!Number.isInteger(w) || !Number.isInteger(h) || w<1 || h<1 ||
                        !(msg.buffer instanceof SharedArrayBuffer) || msg.buffer.byteLength !== pitch*h)
                        throw Error('invalid pixel dimensions');
                    if (canvas.width!==w) canvas.width=w;
                    if (canvas.height!==h) canvas.height=h;
                    frame = view.createImageData(w,h);
                    rows = new Array(h);
                    for(var y=0;y<h;++y)
                        rows[y]=new Uint8Array(msg.buffer,(h-1-y)*pitch,pitch);
                }
                if(!frame || canvas.width!==frame.width || canvas.height!==frame.height)
                    throw Error('display frame lost');
                var offset=0;
                for(var i=0;i<rows.length;++i){
                    frame.data.set(rows[i],offset);
                    offset+=rows[i].length;
                }
                view.putImageData(frame,0,0);
                stats.width = canvas.width;
                stats.height = canvas.height;
                stats.displayMs += performance.now() - start;
                ++stats.shown;
                status = 0;
            } catch (e) {
                ++stats.failed;
                stats.error = String(e);
            } finally {
                Atomics.store(credit,0,status);
                Atomics.notify(credit,0,1);
            }
        }
        stats.detach = function() {
            worker.removeEventListener('message',display);
            if (stats.mode === 'direct') hideDirect();
            frame = null; rows = null;
            stats.active = false;
            stats.detach = null;
        };
        worker.addEventListener('message',display);
        Module[key] = stats;
        return id*2 + (direct ? 1 : 0);
    }, reinterpret_cast<uintptr_t>(pthread_self()), swg_frame_can_wait(), wanted ? 1 : 0);
    if (generation<2) return false;
    direct=(generation&1)!=0;
    return EM_ASM_INT({
        Module['swgTransfer'] = ({id:$0, credit:new Int32Array(new SharedArrayBuffer(4)),
                              sent:0, skipped:0, sendMs:0, recovered:0, resend:false,
                              counter:new Int32Array(new SharedArrayBuffer(4))});
        if ($1) self.postMessage({swgDirect:$0, counter:Module['swgTransfer'].counter});
        return 1;
    }, generation>>1, direct ? 1 : 0) != 0;
}

// The canvas stays with the copy for the rest of the session: a second try would flicker.
static void stopDirect(char const *why) {
    direct=false;
    EM_ASM({ var s=Module['swgTransfer']; if (s) { s.resend=true; self.postMessage({swgDirect:s.id, stop:UTF8ToString($0)}); } }, why);
}
// Shows the picture in the drawing buffer. Returns after the browser took it (direct), or after the copy.
static bool send(int w,int h) {
    // BACKEND-01: after a graphics reset the picture is frozen, and the browser tells only the worker's canvas, not
    // the page. isContextLost() is answered here in the worker. The page already has the message for the player.
    static bool told=false;
    if (!told) told=EM_ASM_INT({
        if (!GLctx.isContextLost()) return 0;
        var s=Module['swgTransfer']; if (s) self.postMessage({swgLost:s.id});
        return 1;
    })!=0;
    if (direct) {
        if (w!=shownW||h!=shownH) {
            shownW=w;shownH=h;
            EM_ASM({ var s=Module['swgTransfer']; if (s) self.postMessage({swgDirect:s.id, width:$0, height:$1}); }, w, h);
        }
        if (quiet!=quietTold) { quietTold=quiet; swg_frame_quiet(quiet); }
        int const got=swg_frame_yield();
        if (got) {
            EM_ASM({ var s=Module['swgTransfer']; if (s) { ++s.sent; Atomics.add(s.counter,0,1); } });
            unseen=got==2?unseen+1:0;
            if (unseen>=3) stopDirect("no refresh from the browser");
            return true;
        }
        stopDirect("the game thread cannot pause");
    }
    return EM_ASM_INT({
        var state=Module['swgTransfer'];
        if (!state) return 0;
        var credit=state.credit;
        var before=Atomics.compareExchange(credit,0,0,1);
        if (before === 1) { ++state.skipped; return 1; }
        if (before !== 0) {
            // BACKEND-04: the page could not show the last picture. Take the credit back and send this one with
            // its buffer. Before, one failure stopped every later picture.
            if (Atomics.compareExchange(credit,0,before,1) !== before) { ++state.skipped; return 1; }
            ++state.recovered; state.resend=true;
        }
        try {
            var start=performance.now();
            var width=GLctx.drawingBufferWidth; var height=GLctx.drawingBufferHeight;
            var resize=state.width!==width || state.height!==height || state.resend;
            if(resize) {
                if(width<1 || height<1 || width*height>64000000) throw Error('invalid framebuffer size');
                state.rgba = new Uint8Array(new SharedArrayBuffer(width*height*4));
                state.width=width;
                state.height=height;
            }
            // Present only runs on the default backbuffer with tight RGBA8 packing.
            GLctx.readPixels(0,0,width,height,GLctx.RGBA,GLctx.UNSIGNED_BYTE,state.rgba);
            if(GLctx.getError()!==GLctx.NO_ERROR) throw Error('readback failed');
            self.postMessage({swgPresent:state.id,credit:credit,width:width,height:height,
                              buffer:resize?state.rgba.buffer:null});
            state.resend=false;
            ++state.sent;
            state.sendMs+=performance.now()-start;
            return 1;
        } catch(e) {
            state.error=String(e);
            state.resend=true;
            Atomics.store(credit,0,0);
            return 0;
        }
    }) != 0;
}
static void detach() {
    int id=EM_ASM_INT({
        var state=Module['swgTransfer'];
        if(!state) return 0;
        Module['swgTransfer']=null;
        return state.id;
    });
    if (id) MAIN_THREAD_EM_ASM({
        var state = Module['swgScreen'];
        if (state && state.id===$0 && state.active) state.detach();
    }, id);
}
#endif
}
