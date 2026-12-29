// ======================================================================
//
// library_swg_dinput.js  (Emscripten --js-library, clientDirectInput owner)
//
// DOM side of the wasm DirectInput 8 (dinput_web.cpp). Event listeners run on
// the browser main thread and call the C producer entry points
// (swg_dinput_web_*), which write lock-free per-device rings in shared memory;
// no proxying is used for events. Only attach / confine are
// proxied to the main thread (they touch the DOM).
//
// Page configuration (Module or global):
//   SWG_CANVAS           CSS selector of the game canvas (default '#canvas')
//   SWG_GAMEPAD_POLL     game controller polling: 'auto' (default: every animation frame
//                        while a pad is there, else once a second and on the browser's
//                        connect event), 'raf' (always every frame), a number of milliseconds, or 0 (only on
//                        gamepadconnected/gamepaddisconnected and SWGDI.pollPads())
//
// Game controllers: the Gamepad API has no input events, so pads are polled
// here (main thread) and each poll hands every pad's values to
// swg_dinput_web_pad_state, which buffers DirectInput items for the objects
// whose cooked value changed. Browsers report pads to visible documents only.
//
// Shared with library_swg_win32.js (same canvas, independent listeners):
//   - pointer lock: requested/exited ONLY here (swg_input_confine, ClipCursor); an Escape the
//     browser kept to end the lock is delivered to both layers from here; the win32
//     layer only reads document.pointerLockElement to switch its cursor to
//     relative movementX/Y;
//   - system cursor (GetCursorPos/SetCursorPos/ClipCursor): win32 layer only;
//   - focus: both compute focus+visibility and notify their own C side
//     (this one also tells the graphics side: swg_graphics_focus);
//   - default actions: win32 decides keyboard, this layer wheel + contextmenu.
//
// ======================================================================

var LibrarySwgDInput = {
  $SWGDI: {
    attached: false,
    canvas: null,
    wantLock: false,
    ownUnlockAt: -1e9,    // performance.now() of our own exitPointerLock / exitFullscreen
    playerUnlockAt: -1e9, // the player ended the lock with Escape
    relockTimer: 0,
    escapeTaken: 0,       // set while the browser has kept an Escape whose release the page has not seen
    escapes: 0,

    // KeyboardEvent.code -> DIK_* (physical key positions, as DirectInput scan
    // codes). Values are the SDK dinput.h DIK_* constants.
    dik: {
      'Escape': 0x01, 'Digit1': 0x02, 'Digit2': 0x03, 'Digit3': 0x04, 'Digit4': 0x05,
      'Digit5': 0x06, 'Digit6': 0x07, 'Digit7': 0x08, 'Digit8': 0x09, 'Digit9': 0x0A,
      'Digit0': 0x0B, 'Minus': 0x0C, 'Equal': 0x0D, 'Backspace': 0x0E, 'Tab': 0x0F,
      'KeyQ': 0x10, 'KeyW': 0x11, 'KeyE': 0x12, 'KeyR': 0x13, 'KeyT': 0x14,
      'KeyY': 0x15, 'KeyU': 0x16, 'KeyI': 0x17, 'KeyO': 0x18, 'KeyP': 0x19,
      'BracketLeft': 0x1A, 'BracketRight': 0x1B, 'Enter': 0x1C, 'ControlLeft': 0x1D,
      'KeyA': 0x1E, 'KeyS': 0x1F, 'KeyD': 0x20, 'KeyF': 0x21, 'KeyG': 0x22,
      'KeyH': 0x23, 'KeyJ': 0x24, 'KeyK': 0x25, 'KeyL': 0x26, 'Semicolon': 0x27,
      'Quote': 0x28, 'Backquote': 0x29, 'ShiftLeft': 0x2A, 'Backslash': 0x2B,
      'KeyZ': 0x2C, 'KeyX': 0x2D, 'KeyC': 0x2E, 'KeyV': 0x2F, 'KeyB': 0x30,
      'KeyN': 0x31, 'KeyM': 0x32, 'Comma': 0x33, 'Period': 0x34, 'Slash': 0x35,
      'ShiftRight': 0x36, 'NumpadMultiply': 0x37, 'AltLeft': 0x38, 'Space': 0x39,
      'CapsLock': 0x3A, 'F1': 0x3B, 'F2': 0x3C, 'F3': 0x3D, 'F4': 0x3E, 'F5': 0x3F,
      'F6': 0x40, 'F7': 0x41, 'F8': 0x42, 'F9': 0x43, 'F10': 0x44,
      'NumLock': 0x45, 'ScrollLock': 0x46,
      'Numpad7': 0x47, 'Numpad8': 0x48, 'Numpad9': 0x49, 'NumpadSubtract': 0x4A,
      'Numpad4': 0x4B, 'Numpad5': 0x4C, 'Numpad6': 0x4D, 'NumpadAdd': 0x4E,
      'Numpad1': 0x4F, 'Numpad2': 0x50, 'Numpad3': 0x51, 'Numpad0': 0x52,
      'NumpadDecimal': 0x53, 'IntlBackslash': 0x56 /* DIK_OEM_102 */,
      'F11': 0x57, 'F12': 0x58, 'F13': 0x64, 'F14': 0x65, 'F15': 0x66,
      'KanaMode': 0x70 /* DIK_KANA */, 'IntlRo': 0x73 /* DIK_ABNT_C1 */,
      'Convert': 0x79, 'NonConvert': 0x7B /* DIK_NOCONVERT */, 'IntlYen': 0x7D /* DIK_YEN */,
      // INP-25: USB keypad comma (code NumpadComma) is set-1 scan 0x7E on Windows, i.e. DIK_ABNT_C2 (the ABNT2 numpad
      // '.'); DIK_NUMPADCOMMA (0xB3) is the NEC PC-98 key no USB keyboard produces
      'NumpadComma': 0x7E /* DIK_ABNT_C2 */,
      'NumpadEqual': 0x8D /* DIK_NUMPADEQUALS */,
      'MediaTrackPrevious': 0x90 /* DIK_PREVTRACK */, 'MediaTrackNext': 0x99 /* DIK_NEXTTRACK */,
      'NumpadEnter': 0x9C, 'ControlRight': 0x9D,
      'AudioVolumeMute': 0xA0 /* DIK_MUTE */, 'LaunchApp2': 0xA1 /* DIK_CALCULATOR */,
      'MediaPlayPause': 0xA2 /* DIK_PLAYPAUSE */, 'MediaStop': 0xA4 /* DIK_MEDIASTOP */,
      'AudioVolumeDown': 0xAE /* DIK_VOLUMEDOWN */, 'AudioVolumeUp': 0xB0 /* DIK_VOLUMEUP */,
      'BrowserHome': 0xB2 /* DIK_WEBHOME */,
      'NumpadDivide': 0xB5, 'PrintScreen': 0xB7 /* DIK_SYSRQ */, 'AltRight': 0xB8 /* DIK_RMENU */,
      'Pause': 0xC5, 'Home': 0xC7, 'ArrowUp': 0xC8, 'PageUp': 0xC9 /* DIK_PRIOR */,
      'ArrowLeft': 0xCB, 'ArrowRight': 0xCD, 'End': 0xCF, 'ArrowDown': 0xD0,
      'PageDown': 0xD1 /* DIK_NEXT */, 'Insert': 0xD2, 'Delete': 0xD3,
      'MetaLeft': 0xDB /* DIK_LWIN */, 'MetaRight': 0xDC /* DIK_RWIN */,
      'OSLeft': 0xDB, 'OSRight': 0xDC /* pre-2017 Firefox names of the same keys */,
      'ContextMenu': 0xDD /* DIK_APPS */, 'Power': 0xDE, 'Sleep': 0xDF, 'WakeUp': 0xE3,
      'BrowserSearch': 0xE5, 'BrowserFavorites': 0xE6, 'BrowserRefresh': 0xE7,
      'BrowserStop': 0xE8, 'BrowserForward': 0xE9, 'BrowserBack': 0xEA,
      'LaunchApp1': 0xEB /* DIK_MYCOMPUTER */, 'LaunchMail': 0xEC /* DIK_MAIL */,
      'MediaSelect': 0xED /* DIK_MEDIASELECT */
    },

    // DOM MouseEvent.button -> DirectInput button index
    // (DOM: 0 left, 1 middle, 2 right, 3 back, 4 forward;
    //  DirectInput: 0 left, 1 right, 2 middle, 3 XButton1, 4 XButton2)
    button: [0, 2, 1, 3, 4],

    config: function(name, dflt) {
      if (typeof Module != 'undefined' && Module[name] !== undefined) return Module[name];
      if (typeof globalThis != 'undefined' && globalThis[name] !== undefined) return globalThis[name];
      return dflt;
    },

    time: function(e) {
      // dwTimeStamp: the GetTickCount clock at the event (as Windows stamps it):
      // Win32User.cpp swg_win32_tick_at maps the event's CLOCK_MONOTONIC moment
      // (performance.timeOrigin + event.timeStamp) to milliseconds since boot
      var ts = (typeof e.timeStamp == 'number' && e.timeStamp > 0) ? e.timeStamp : performance.now();
      return _swg_win32_tick_at(performance.timeOrigin + ts) >>> 0;
    },

    foreground: function() {
      return (typeof document.hasFocus != 'function' || document.hasFocus()) &&
             document.visibilityState !== 'hidden' && !SWGDI.boxHas();
    },
    // R2-INP-04: an in-page message box (library_swg_win32.js) has the input
    boxHas: function(e) { return typeof SWGWIN32 != 'undefined' && !!SWGWIN32.boxHas && SWGWIN32.boxHas(e); },

    locked: function() {
      return SWGDI.canvas !== null && document.pointerLockElement === SWGDI.canvas;
    },

    requestLock: function() {
      var c = SWGDI.canvas;
      if (!c || !c.requestPointerLock || SWGDI.locked() || SWGDI.boxHas()) return;
      // INP-05/06 (with W32-32): a plain lock, not unadjustedMovement. Movement then always carries the player's own
      // OS pointer settings (speed, "enhance pointer precision"), and SPI_GETMOUSE answers MouseSpeed 0 so
      // MouseCursor does not accelerate again: acceleration happens once, by the player's setting, as natively
      // (raw mickeys + the engine's copy of that setting). Raw counts would arrive only on some browsers, and only
      // after SetupClientObject had already read SPI_GETMOUSE, so they would lose the acceleration entirely.
      // A refusal (no user activation) is retried on the next mousedown or key press while confinement is wanted
      // (R2-INP-09: also after Alt+Tab back into the game), and when fullscreen begins.
      try { var p = c.requestPointerLock(); if (p && typeof p.catch == 'function') p.catch(SWGDI.lockRefused); } catch (err) {}
    },

    // Chromium refuses a new lock for 1.25 s after the player ended the last one with Escape, even from a click. The
    // player's click or key is still a valid gesture after that wait, so the request is made once more then.
    lockRefused: function() {
      var wait = SWGDI.playerUnlockAt + 1350 - performance.now();
      if (SWGDI.relockTimer || !SWGDI.wantLock || wait <= 50) return;
      SWGDI.relockTimer = setTimeout(function() {
        SWGDI.relockTimer = 0;
        if (SWGDI.alive && SWGDI.alive() && SWGDI.wantLock && SWGDI.foreground()) SWGDI.requestLock();
      }, wait);
    },
    cancelRelock: function() { if (SWGDI.relockTimer) { clearTimeout(SWGDI.relockTimer); SWGDI.relockTimer = 0; } },

    // our own unlock: never an Escape
    releaseLock: function() {
      SWGDI.cancelRelock();
      if (!SWGDI.locked() || !document.exitPointerLock) return;
      SWGDI.ownUnlockAt = performance.now();
      document.exitPointerLock();
    },

    // ---- game controllers -------------------------------------------------
    pads: [],
    stagePtr: 0,

    gamepads: function() {
      try {
        return (typeof navigator != 'undefined' && navigator.getGamepads) ? (navigator.getGamepads() || []) : [];
      } catch (err) {
        return [];   // not allowed (permissions policy / insecure context): no pads, as with none attached
      }
    },

    // DirectInput object layout for a pad (dinput_web.cpp object indices: axes 0-7 X Y Z Rx Ry Rz Slider0
    // Slider1, POVs 8-11, buttons 12-139). A "standard" mapped pad is laid out as DirectInput presents an Xbox
    // controller: X/Y left stick, Z both triggers (left raises it, right lowers it), Rx/Ry right stick, one POV
    // hat from the d-pad, buttons A B X Y LB RB Back Start LS RS (the guide button is not reported); extra
    // standard buttons past the guide follow. Other pads: axes in order (up to 8), buttons in order (up to 128).
    padLayout: function(gp) {
      var nb = gp.buttons ? gp.buttons.length : 0, na = gp.axes ? gp.axes.length : 0, i;
      if (gp.mapping === 'standard') {
        var buttons = [0, 1, 2, 3, 4, 5, 8, 9, 10, 11];
        for (i = 17; i < nb && buttons.length < 128; i++) buttons.push(i);
        return { standard: true, axisMask: 0x1f, povs: 1, buttons: buttons,
                 devType: 0x15 | (2 << 8) | 0x10000 /* DI8DEVTYPE_GAMEPAD, _STANDARD, DIDEVTYPE_HID */, usage: 5 };
      }
      var generic = [];
      for (i = 0; i < nb && i < 128; i++) generic.push(i);
      var n = Math.min(na, 8);
      // Chromium numbers these axes by their HID usage (X Y Z Rx Ry Rz slider dial wheel hat) and lists the gaps too,
      // resting at exactly 0. Such an axis is marked doubtful (bits 8-15) until it moves; X and Y always count.
      var doubtful = 0;
      for (i = 2; i < n; i++) if (+gp.axes[i] === 0) doubtful |= 1 << i;
      return { standard: false, axisMask: (1 << n) - 1, doubtful: doubtful, povs: na >= 10 ? 1 : 0, buttons: generic,
               devType: 0x14 | (2 << 8) | 0x10000 /* DI8DEVTYPE_JOYSTICK, _STANDARD, DIDEVTYPE_HID */, usage: 4 };
    },

    // Gamepad API id -> [vendor, product, name] ("Name (STANDARD GAMEPAD Vendor: 045e Product: 028e)" in
    // Chromium, "045e-028e-Name" in Gecko)
    padIdentity: function(id) {
      id = String(id || '');
      var m = /Vendor: ([0-9a-f]{1,4}) Product: ([0-9a-f]{1,4})/i.exec(id);
      if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), id.replace(/\s*\([^()]*\)\s*$/, '')];
      m = /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-(.*)$/i.exec(id);
      if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), m[3]];
      return [0, 0, id.replace(/\s*\([^()]*\)\s*$/, '')];
    },

    pressed: function(b) {
      return b ? (typeof b == 'object' ? !!b.pressed : b > 0.5) : false;
    },

    axisValue: function(v) {   // -1..1 -> logical 0..65535 (centre 32768)
      v = +v;
      if (!(v === v)) v = 0;
      return Math.max(0, Math.min(65535, Math.floor((v + 1) * 32768)));
    },

    // d-pad -> POV: hundredths of a degree clockwise from north, -1 centred (opposite directions cancel)
    povValue: function(up, down, left, right) {
      var y = (up ? 1 : 0) - (down ? 1 : 0), x = (right ? 1 : 0) - (left ? 1 : 0);
      if (!x && !y) return -1;
      var deg = Math.atan2(x, y) * 180 / Math.PI;
      return (Math.round(deg < 0 ? deg + 360 : deg) * 100) % 36000;
    },

    // a hat reported as one axis: eight steps clockwise from north on -1..1; at rest it is outside that range
    hatValue: function(v) {
      var step = (+v + 1) * 3.5, n = Math.round(step);
      return n >= 0 && n <= 7 && Math.abs(step - n) < 0.1 ? n * 4500 : -1;
    },

    // write a pad's description (describe) and current values into the C stage
    fillPad: function(gp, lay, describe) {
      if (!SWGDI.stagePtr) SWGDI.stagePtr = Number(_swg_dinput_web_pad_stage());
      var p = SWGDI.stagePtr, base = p / 4, i, a = gp.axes || [], b = gp.buttons || [];
      for (i = 0; i < 140; i++) HEAP32[base + i] = 0;
      if (lay.standard) {
        var bv = function(k) { var x = b[k]; return x ? (typeof x == 'object' ? +x.value || 0 : +x) : 0; };
        HEAP32[base + 0] = SWGDI.axisValue(a[0]);
        HEAP32[base + 1] = SWGDI.axisValue(a[1]);
        HEAP32[base + 2] = SWGDI.axisValue(bv(6) - bv(7));
        HEAP32[base + 3] = SWGDI.axisValue(a[2]);
        HEAP32[base + 4] = SWGDI.axisValue(a[3]);
        HEAP32[base + 8] = SWGDI.povValue(SWGDI.pressed(b[12]), SWGDI.pressed(b[13]), SWGDI.pressed(b[14]), SWGDI.pressed(b[15]));
      } else {
        for (i = 0; i < 8; i++) if (lay.axisMask & (1 << i)) HEAP32[base + i] = SWGDI.axisValue(a[i]);
        HEAP32[base + 8] = lay.povs ? SWGDI.hatValue(a[9]) : -1;
      }
      for (i = 0; i < lay.buttons.length; i++) HEAP32[base + 12 + i] = SWGDI.pressed(b[lay.buttons[i]]) ? 0x80 : 0;
      if (!describe) return;
      var ident = SWGDI.padIdentity(gp.id);
      HEAP32[base + 140] = lay.axisMask | (lay.doubtful || 0) << 8;
      HEAP32[base + 141] = lay.povs;
      HEAP32[base + 142] = lay.buttons.length;
      HEAP32[base + 143] = lay.devType;
      HEAP32[base + 144] = lay.usage;
      HEAP32[base + 145] = ident[0];
      HEAP32[base + 146] = ident[1];
      var name = ident[2];   // ANSI (the client is !UNICODE): non-ASCII characters become '?'
      for (i = 0; i < 259 && i < name.length; i++) { var c = name.charCodeAt(i); HEAPU8[p + 588 + i] = c < 128 ? c : 63; }
      HEAPU8[p + 588 + i] = 0;
    },

    pollPads: function() {
      var list = SWGDI.gamepads(), seen = [], i;
      for (i = 0; i < list.length && i < 8; i++) {
        var gp = list[i];
        if (!gp || gp.connected === false) continue;
        seen[i] = true;
        var known = SWGDI.pads[i];
        var na = gp.axes ? gp.axes.length : 0, nb = gp.buttons ? gp.buttons.length : 0;
        if (!known || known.id !== gp.id || known.mapping !== gp.mapping || known.na !== na || known.nb !== nb) {
          if (known) _swg_dinput_web_pad_connect(i, 0);
          var lay = SWGDI.padLayout(gp);
          SWGDI.fillPad(gp, lay, true);
          _swg_dinput_web_pad_connect(i, 1);
          SWGDI.pads[i] = { id: gp.id, mapping: gp.mapping, na: na, nb: nb, layout: lay };
          continue;
        }
        SWGDI.fillPad(gp, known.layout, false);
        var ts = (typeof gp.timestamp == 'number' && gp.timestamp > 0) ? gp.timestamp : performance.now();
        _swg_dinput_web_pad_state(i, _swg_win32_tick_at(performance.timeOrigin + ts) >>> 0);
      }
      for (i = 0; i < 8; i++) {
        if (SWGDI.pads[i] && !seen[i]) { SWGDI.pads[i] = null; _swg_dinput_web_pad_connect(i, 0); }
      }
    },

    // Wheel: DirectInput reports WHEEL_DELTA (120) per notch, positive away
    // from the user. wheelDeltaY (non-standard, Chromium/WebKit/Gecko) is
    // already in those units; otherwise convert deltaY (positive = toward
    // the user): lines * 40 (3 lines per notch), pixels * 120 / 100 (Chromium's
    // 100 px per notch), pages * 120.
    wheelDelta: function(e) {
      if (typeof e.wheelDeltaY == 'number' && e.wheelDeltaY !== 0) return e.wheelDeltaY;
      var d = e.deltaY || 0;
      if (e.deltaMode === 1) return -d * 40;
      if (e.deltaMode === 2) return -d * 120;
      return -d * 120 / 100;
    }
  },

  swg_dinput_js_attach__proxy: 'sync',
  swg_dinput_js_attach__sig: 'v',   // all C entry points here take int/unsigned only: identical on wasm32 and wasm64 (Memory64)
  swg_dinput_js_attach__deps: ['$SWGDI', '$addOnExit', 'swg_win32_tick_at', 'swg_dinput_web_key', 'swg_dinput_web_mouse_move',
    'swg_dinput_web_mouse_button', 'swg_dinput_web_mouse_wheel', 'swg_dinput_web_focus',
    'swg_dinput_web_pad_stage', 'swg_dinput_web_pad_connect', 'swg_dinput_web_pad_state',
    'swg_graphics_display_mode_changed'],
  swg_dinput_js_attach: function() {
    if (SWGDI.attached || typeof document == 'undefined' || typeof window == 'undefined') return;
    SWGDI.attached = true;
    // INP-33/34: every DOM listener, the ResizeObserver and the pad poll stop with the runtime (exit or abort), as
    // library_swg_win32.js's listen() does, so no event calls into a dead module.
    var listeners = [];
    function alive() { return !ABORT && !(typeof runtimeExited != 'undefined' && runtimeExited); }
    function detach() {
      var l = listeners; listeners = [];
      for (var i = 0; i < l.length; i++) { try { l[i][0].removeEventListener(l[i][1], l[i][2], l[i][3]); } catch (e) {} }
    }
    function on(target, type, fn, options) {
      var guarded = function(e) { if (!alive()) { detach(); return; } return fn.call(this, e); };
      target.addEventListener(type, guarded, options);
      listeners.push([target, type, guarded, options]);
    }
    SWGDI.alive = alive;
    SWGDI.detach = detach;
    addOnExit(detach);
    var canvas = document.querySelector(SWGDI.config('SWG_CANVAS', '#canvas'));
    SWGDI.canvas = canvas;

    // keyboard: physical transitions only (DirectInput does not report auto-repeat).
    // Default actions are left alone: the window-message layer (WM_KEYDOWN/WM_CHAR)
    // decides what to prevent.
    // INP-13 (Claude INPUT lane): browsers deliver PrintScreen (and, on some systems, other OS-reserved keys) as a
    // keyup with no keydown; DirectInput reports the press too (DIK_SYSRQ pressed is the client's screenshot key).
    // A release of a key not seen pressed is reported as press + release at the same time, in that order.
    var held = {};

    // R2-INP-02: outside a keyboard-locked fullscreen the browser takes Escape to end the pointer lock and sends the
    // page neither its keydown nor its keyup; only pointerlockchange tells. Natively the game gets that key, so a lock
    // that ends while the page keeps the focus is delivered as one Escape press to both input layers. It is not one
    // when we ended the lock ourselves, when the focus or visibility goes (Alt+Tab, another tab or window: the focus
    // event can follow the unlock, hence the short wait), while Alt, Ctrl or the system key is down (a window-manager
    // or browser shortcut), or when the page did get the Escape keydown (fullscreen with the keyboard locked).
    // The pointer is then free, so the player can leave; the next click or key press takes it again.
    var wasLocked = false, escapeTimer = 0;
    function cancelEscape() { if (escapeTimer) { clearTimeout(escapeTimer); escapeTimer = 0; } }
    function chord() {
      return held[0x1D] || held[0x9D] || held[0x38] || held[0xB8] || held[0xDB] || held[0xDC];
    }
    function deliverEscape() {
      escapeTimer = 0;
      // The browser keeps the release and any auto-repeat of that Escape too, so it marks the NEXT press as a repeat
      // (measured, Chromium 159): the first Escape keydown the page sees after it is a new press, for both layers.
      SWGDI.escapeTaken = ++SWGDI.escapes;
      if (!alive() || SWGDI.locked() || !SWGDI.foreground()) return;
      var win32 = (typeof SWGWIN32 != 'undefined') ? SWGWIN32 : null;
      if (win32 && win32.messageBoxOpen) return;
      var t = _swg_win32_tick_at(performance.timeOrigin + performance.now()) >>> 0;
      _swg_dinput_web_key(0x01, 1, t);
      _swg_dinput_web_key(0x01, 0, t);
      if (win32 && win32.sendEscape) win32.sendEscape();
    }
    // R2-INP-13: Escape held in a keyboard-locked fullscreen. The page got the press, but once the browser takes the key to
    // leave fullscreen it keeps the release (measured, Chromium 159), and Escape stayed down for the game, which then
    // missed the next press. The way out ends the hold: the release is delivered to both layers there, once.
    function releaseEscape() {
      if (!alive() || !held[0x01] || !SWGDI.foreground()) return;
      held[0x01] = false;
      SWGDI.escapeTaken = ++SWGDI.escapes;
      if (wasLocked) lockEndAt = performance.now();   // fullscreen went first: the lock ends with the same Escape
      _swg_dinput_web_key(0x01, 0, _swg_win32_tick_at(performance.timeOrigin + performance.now()) >>> 0);
      if (typeof SWGWIN32 != 'undefined' && SWGWIN32.releaseEscape) SWGWIN32.releaseEscape();
    }
    var lockEndAt = -1e9, wasFull = false;
    // After an Escape the browser took, a keydown marked as a repeat is one of two things (measured, Chromium 159). On X11:
    // the next press. On Wayland: the rest of the same hold, repeats at the keyboard's rate and then the release. So a lone
    // repeat waits a moment: another one right behind it makes it the hold, a release or nothing makes it a press.
    var escapeAt = -1e9, pressTimer = 0, lastEvent = null, lastAnswer = false;
    function pressEscape() {
      if (!pressTimer) return;
      clearTimeout(pressTimer); pressTimer = 0;
      if (!alive() || !SWGDI.foreground()) return;
      held[0x01] = true;
      _swg_dinput_web_key(0x01, 1, _swg_win32_tick_at(performance.timeOrigin + performance.now()) >>> 0);
      if (typeof SWGWIN32 != 'undefined' && SWGWIN32.pressEscape) SWGWIN32.pressEscape();
    }
    SWGDI.keepsEscape = function(e, down) {   // true: not for the game now. Both layers ask; one answer per event
      if (e === lastEvent) return lastAnswer;
      lastEvent = e;
      if (!down) {
        pressEscape();
        lastAnswer = !held[0x01] && !!(SWGDI.escapeTaken || escapeTimer);   // delivered with the press or at the way out
        SWGDI.escapeTaken = 0;
        return lastAnswer;
      }
      var now = performance.now(), close = now - escapeAt < 150;
      escapeAt = now;
      lastAnswer = !!(e.repeat && SWGDI.escapeTaken && !held[0x01]);
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; }
      if (lastAnswer && !close) pressTimer = setTimeout(pressEscape, 120);
      return lastAnswer;
    };
    var wheelRemainder = 0;
    on(document, 'pointerlockchange', function() {
      wheelRemainder = 0;
      if (SWGDI.locked()) {
        wasLocked = true; lockEndAt = -1e9;
        cancelEscape();
        SWGDI.cancelRelock();
        if (!SWGDI.wantLock || SWGDI.boxHas()) SWGDI.releaseLock();   // granted after the clip was dropped or a box came up
        return;
      }
      if (!wasLocked) return;
      wasLocked = false;
      var now = performance.now(), own = now - SWGDI.ownUnlockAt < 1000;
      SWGDI.ownUnlockAt = -1e9;
      if (own) {
        if (SWGDI.wantLock && SWGDI.foreground()) SWGDI.requestLock();   // clipped again while the exit was under way
        return;
      }
      if (held[0x01]) { releaseEscape(); return; }
      // The browser reports the two ends of one Escape in either order (Chromium 159 does both). With fullscreen first the
      // game has its press and release already; the end of the lock is not a second Escape.
      var same = now - lockEndAt < 1000;
      lockEndAt = -1e9;
      if (same) return;
      if (!SWGDI.wantLock || !SWGDI.foreground() || chord()) return;
      SWGDI.playerUnlockAt = now;
      cancelEscape();
      escapeTimer = setTimeout(deliverEscape, 100);
    });
    on(document, 'pointerlockerror', function() { SWGDI.lockRefused(); });
    on(document, 'fullscreenchange', function() {
      // requestFullscreen uses up the click's activation, so a lock asked for by the same click is refused; a
      // fullscreen page needs none
      if (document.fullscreenElement && SWGDI.wantLock) SWGDI.requestLock();
      // out while the game still wants fullscreen: the player's Escape, not our own exit
      if (wasFull && !document.fullscreenElement && typeof SWGWIN32 != 'undefined' && SWGWIN32.fullscreenWanted) releaseEscape();
      wasFull = !!document.fullscreenElement;
    });

    // R2-INP-09: a key press takes the pointer again, like a click. Not Escape and the modifiers (the way out), and
    // not while the player types into a field of the host page.
    function takesPointer(e) {
      if (/^(Escape|(Alt|Control|Meta|OS)(Left|Right))$/.test(e.code || '') || chord()) return false;
      var t = e.target;
      if (!t || !t.tagName || (typeof SWGWIN32 != 'undefined' && t === SWGWIN32.ime)) return true;
      return !(t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    }

    on(window, 'keydown', function(e) {
      if (SWGDI.boxHas(e)) return;
      if (e.code === 'Escape' && SWGDI.keepsEscape(e, true)) { cancelEscape(); SWGDI.cancelRelock(); return; }
      if (e.repeat) return;
      if (e.code === 'Escape') { cancelEscape(); SWGDI.cancelRelock(); }
      else if (SWGDI.wantLock && !SWGDI.locked() && takesPointer(e)) SWGDI.requestLock();
      var k = SWGDI.dik[e.code];
      if (!k) return;
      held[k] = true;
      _swg_dinput_web_key(k, 1, SWGDI.time(e));
    }, true);
    on(window, 'keyup', function(e) {
      if (e.code === 'Escape' && SWGDI.keepsEscape(e, false)) return;
      if (SWGDI.boxHas(e)) return;
      var k = SWGDI.dik[e.code];
      if (!k) return;
      var t = SWGDI.time(e);
      if (!held[k] && k === 0xB7 /* DIK_SYSRQ */) _swg_dinput_web_key(k, 1, t);
      held[k] = false;
      _swg_dinput_web_key(k, 0, t);
    }, true);

    // mouse movement: a foreground window receives relative motion wherever the
    // cursor is, so listen on the document. Only DirectInput's relative mouse
    // data is produced here. The system cursor (GetCursorPos) is moved by library_swg_win32.js alone.
    // R2-INP-03: movementX/Y is in page pixels, and the browser gives no device counts. Natively one count is one
    // cursor pixel (default pointer speed), and GroundScene turns the camera by counts / viewport width, so a count is
    // one client pixel here too: the same scale the cursor uses (Win32User.cpp swg_win32_input_mouse_scale). Without
    // it the camera turned slower than the cursor moved whenever the frame is larger than its CSS box (a scaled display).
    // INP-07: movementX/Y may be fractional (high-DPI pointers); DirectInput reports whole counts, so the
    // fraction carries into the next event instead of being dropped (the win32 cursor path carries the same way).
    var restX = 0, restY = 0;
    function mouseScale(axis) {   // looked up, not linked: older win32 layers lack it
      var f = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['swg_win32_input_mouse_scale'] : null;
      return f ? f(axis) : 1;
    }
    on(document, 'mousemove', function(e) {
      if (SWGDI.boxHas()) return;
      var mx = +e.movementX || 0, my = +e.movementY || 0;
      if (!mx && !my) return;
      var fx = mx * mouseScale(0) + restX, fy = my * mouseScale(1) + restY;
      var dx = Math.trunc(fx), dy = Math.trunc(fy);
      restX = fx - dx; restY = fy - dy;
      if (dx || dy) _swg_dinput_web_mouse_move(dx, dy, SWGDI.time(e));
    }, true);

    var target = canvas || document;
    on(target, 'mousedown', function(e) {
      if (SWGDI.boxHas()) return;
      if (SWGDI.wantLock && !SWGDI.locked()) SWGDI.requestLock();
      var b = SWGDI.button[e.button];
      if (b !== undefined) _swg_dinput_web_mouse_button(b, 1, SWGDI.time(e));
    }, true);
    // releases are reported even outside the canvas (a press inside keeps the
    // capture, as on Windows), so a button never sticks
    on(document, 'mouseup', function(e) {
      if (SWGDI.boxHas()) return;
      var b = SWGDI.button[e.button];
      if (b !== undefined) _swg_dinput_web_mouse_button(b, 0, SWGDI.time(e));
    }, true);
    on(target, 'wheel', function(e) {
      e.preventDefault(); // the page must not scroll under the game
      if (!SWGDI.foreground()) return;
      // CuiIoWin scrolls in 120-unit steps. Keep signed fractions across reports and send
      // all completed steps in this event, so the camera and the UI see the same travel.
      var delta = SWGDI.wheelDelta(e);
      if (!Number.isFinite(delta) || !delta) return;
      var total = wheelRemainder + delta;
      var nearest = Math.round(total / 120) * 120;
      if (Math.abs(total - nearest) < 1e-7) total = nearest; // floating point noise at a notch
      var steps = Math.trunc(total / 120);
      wheelRemainder = total % 120;
      // UIMessage::Data is a signed short. A large batch still occupies one DirectInput slot.
      if (steps) _swg_dinput_web_mouse_wheel(Math.max(-32767, Math.min(32767, steps)) * 120, SWGDI.time(e));
    }, { capture: true, passive: false });
    if (canvas) on(canvas, 'contextmenu', function(e) { e.preventDefault(); }, true);

    // foreground: focus + visibility; blur loses DISCL_FOREGROUND acquisition
    var lastFg = -1;
    function updateForeground() {
      var fg = SWGDI.foreground() ? 1 : 0;
      if (fg === lastFg) return;
      lastFg = fg;
      wheelRemainder = 0;
      if (!fg) { held = {}; cancelEscape(); if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; } SWGDI.cancelRelock(); }   // keys are released elsewhere; no Escape on Alt+Tab
      _swg_dinput_web_focus(fg);
    }
    SWGDI.updateForeground = function() { if (alive()) updateForeground(); };
    on(window, 'focus', updateForeground);
    on(window, 'blur', updateForeground);
    on(document, 'visibilitychange', updateForeground);
    updateForeground();

    // game controllers
    if (typeof navigator != 'undefined' && navigator.getGamepads) {
      on(window, 'gamepadconnected', function() { SWGDI.pollPads(); });
      on(window, 'gamepaddisconnected', function() { SWGDI.pollPads(); });
      var poll = SWGDI.config('SWG_GAMEPAD_POLL', 'auto');
      if (poll === 'auto' && typeof requestAnimationFrame == 'function') {
        // Each look at the pads and each animation frame leaves objects for the garbage collection; without a pad there is nothing to see.
        var asked = false;
        var look = function() {
          asked = false;
          if (!alive()) return;
          SWGDI.pollPads();
          if (SWGDI.pads.some(Boolean)) { asked = true; requestAnimationFrame(look); }
        };
        var lookNow = function() { if (!asked) look(); };
        on(window, 'gamepadconnected', lookNow);
        on(window, 'focus', lookNow);
        on(document, 'visibilitychange', lookNow);
        var slow = setInterval(function() { if (!alive()) clearInterval(slow); else lookNow(); }, 1000);
        lookNow();
      } else if (poll === 'raf' && typeof requestAnimationFrame == 'function') {
        var frame = function() { if (!alive()) return; SWGDI.pollPads(); requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
      } else if (typeof poll == 'number' && poll > 0) {
        var timer = setInterval(function() { if (!alive()) { clearInterval(timer); return; } SWGDI.pollPads(); }, poll);
      }
      SWGDI.pollPads();
    }

    // display mode: canvas size or fullscreen state changed
    function displayModeChanged() { _swg_graphics_display_mode_changed(); }
    on(document, 'fullscreenchange', displayModeChanged);
    if (canvas && typeof ResizeObserver != 'undefined') {
      var observer = new ResizeObserver(function() { if (alive()) displayModeChanged(); else observer.disconnect(); });
      observer.observe(canvas);
      listeners.push([{ removeEventListener: function() { observer.disconnect(); } }, 'resize-observer', null, undefined]);
    } else {
      on(window, 'resize', displayModeChanged);
    }
  },

  swg_dinput_js_confine__proxy: 'async',
  swg_dinput_js_confine__sig: 'vi',
  swg_dinput_js_confine__deps: ['$SWGDI'],
  swg_dinput_js_confine: function(confine) {
    SWGDI.wantLock = !!confine;
    if (typeof document == 'undefined') return;
    if (confine) SWGDI.requestLock();
    else SWGDI.releaseLock();
  }
};

addToLibrary(LibrarySwgDInput);
