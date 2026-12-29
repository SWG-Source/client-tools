// ======================================================================
//
// library_swg_win32.js  (Emscripten --js-library; owner: input/window worker)
//
// DOM side of the Win32 emulation (sharedFoundation/src/linux/Win32User.cpp).
// Listeners run on the browser main thread and call the non-blocking C entry
// points swg_win32_input_*, which queue Win32 hardware messages for the window
// thread. The DirectInput layer (library_swg_dinput.js) listens to the same
// DOM events independently; neither consumes the other's events. This layer
// decides the keyboard default actions (preventDefault), DirectInput the wheel
// and context menu.
//
// Page configuration (Module or global):
//   SWG_CANVAS   CSS selector of the game canvas (default '#canvas')
//   SWG_FULLSCREEN  optional CSS selector of the element to make fullscreen (default: the canvas). A page whose
//                canvas fills it names ':root', so its own overlays stay visible in fullscreen
//   SWG_IME      true: route text input through a hidden textarea; its
//                composition events drive the imm32 input context and the
//                WM_IME_* messages (Win32User.cpp swg_win32_input_ime)
//   SWG_IME_CANDIDATE_ACTION  optional function(action, value) told when the
//                client selects (NI_SELECTCANDIDATESTR 0x12), pages (0x16,
//                0x17) or closes (NI_CLOSECANDIDATE 0x11) the candidate list
//
// Candidate lists: a page-side candidate source (one that knows the
// candidates; a system IME does not tell a page) calls
// SWGWIN32.imeCandidates(['a', 'b'], selection, pageStart, pageSize) while a
// composition runs, and SWGWIN32.imeCandidates([]) to close the list; the
// client then draws its own candidate window from ImmGetCandidateListW.
//
// Keyboard default actions: every key the native window would receive is
// kept from the browser (preventDefault), except while an IME composes and
// for the clipboard shortcuts (Ctrl/Cmd+C/V/X, Ctrl+Insert, Shift+Insert,
// Shift+Delete), whose copy/paste events carry the clipboard, and F12. Keys
// the browser reserves (Ctrl+W/T/N, Alt+F4, ...) never reach a page unless the
// keyboard is locked, which this layer does in fullscreen (native exclusive
// fullscreen receives them).
//
// Memory64 (wasm64, -sMEMORY64=1): C exports taking pointers get BigInt values
// there (to64; a no-op on wasm32) and heap indices use getHeapOffset (no 32-bit
// shift on wasm64).
//
// ======================================================================

var LibrarySwgWin32 = {
  $SWGWIN32: {
    attached: false,
    canvas: null,
    clipboardText: '',
    ime: null,
    imeIsOpen: true,
    imeCancelled: false,
    layoutMap: null,
    fullscreenWanted: false,
    fullscreenPending: false,
    fullscreenRefused: 0,

    config: function(name, dflt) {
      if (typeof Module != 'undefined' && Module[name] !== undefined) return Module[name];
      if (typeof globalThis != 'undefined' && globalThis[name] !== undefined) return globalThis[name];
      return dflt;
    },

    // KeyboardEvent.code -> set-1 scan code; 0x100 = E0 (extended) prefix
    scan: {
      'Escape': 0x01, 'Digit1': 0x02, 'Digit2': 0x03, 'Digit3': 0x04, 'Digit4': 0x05, 'Digit5': 0x06,
      'Digit6': 0x07, 'Digit7': 0x08, 'Digit8': 0x09, 'Digit9': 0x0A, 'Digit0': 0x0B, 'Minus': 0x0C,
      'Equal': 0x0D, 'Backspace': 0x0E, 'Tab': 0x0F, 'KeyQ': 0x10, 'KeyW': 0x11, 'KeyE': 0x12,
      'KeyR': 0x13, 'KeyT': 0x14, 'KeyY': 0x15, 'KeyU': 0x16, 'KeyI': 0x17, 'KeyO': 0x18, 'KeyP': 0x19,
      'BracketLeft': 0x1A, 'BracketRight': 0x1B, 'Enter': 0x1C, 'ControlLeft': 0x1D, 'KeyA': 0x1E,
      'KeyS': 0x1F, 'KeyD': 0x20, 'KeyF': 0x21, 'KeyG': 0x22, 'KeyH': 0x23, 'KeyJ': 0x24, 'KeyK': 0x25,
      'KeyL': 0x26, 'Semicolon': 0x27, 'Quote': 0x28, 'Backquote': 0x29, 'ShiftLeft': 0x2A,
      'Backslash': 0x2B, 'KeyZ': 0x2C, 'KeyX': 0x2D, 'KeyC': 0x2E, 'KeyV': 0x2F, 'KeyB': 0x30,
      'KeyN': 0x31, 'KeyM': 0x32, 'Comma': 0x33, 'Period': 0x34, 'Slash': 0x35, 'ShiftRight': 0x36,
      'NumpadMultiply': 0x37, 'AltLeft': 0x38, 'Space': 0x39, 'CapsLock': 0x3A, 'F1': 0x3B, 'F2': 0x3C,
      'F3': 0x3D, 'F4': 0x3E, 'F5': 0x3F, 'F6': 0x40, 'F7': 0x41, 'F8': 0x42, 'F9': 0x43, 'F10': 0x44,
      'NumLock': 0x145, 'ScrollLock': 0x46, 'Numpad7': 0x47, 'Numpad8': 0x48, 'Numpad9': 0x49,
      'NumpadSubtract': 0x4A, 'Numpad4': 0x4B, 'Numpad5': 0x4C, 'Numpad6': 0x4D, 'NumpadAdd': 0x4E,
      'Numpad1': 0x4F, 'Numpad2': 0x50, 'Numpad3': 0x51, 'Numpad0': 0x52, 'NumpadDecimal': 0x53,
      'IntlBackslash': 0x56, 'F11': 0x57, 'F12': 0x58, 'F13': 0x64, 'F14': 0x65, 'F15': 0x66,
      'F16': 0x67, 'F17': 0x68, 'F18': 0x69, 'F19': 0x6A, 'F20': 0x6B, 'F21': 0x6C, 'F22': 0x6D,
      'F23': 0x6E, 'F24': 0x76, 'IntlRo': 0x73, 'IntlYen': 0x7D, 'Convert': 0x79, 'NonConvert': 0x7B,
      'KanaMode': 0x70, 'NumpadEnter': 0x11C, 'ControlRight': 0x11D, 'NumpadDivide': 0x135,
      'PrintScreen': 0x137, 'AltRight': 0x138, 'Pause': 0x45, 'Home': 0x147, 'ArrowUp': 0x148,
      'PageUp': 0x149, 'ArrowLeft': 0x14B, 'ArrowRight': 0x14D, 'End': 0x14F, 'ArrowDown': 0x150,
      'PageDown': 0x151, 'Insert': 0x152, 'Delete': 0x153, 'MetaLeft': 0x15B, 'MetaRight': 0x15C,
      'OSLeft': 0x15B, 'OSRight': 0x15C, 'ContextMenu': 0x15D,
      // INP-24: the rest of the Windows set-1 table (USB HID -> scan code, as user32 reports them in lParam)
      'NumpadEqual': 0x59, 'NumpadComma': 0x7E, 'MediaTrackPrevious': 0x110, 'MediaTrackNext': 0x119,
      'AudioVolumeMute': 0x120, 'LaunchApp2': 0x121, 'MediaPlayPause': 0x122, 'MediaStop': 0x124,
      'AudioVolumeDown': 0x12E, 'AudioVolumeUp': 0x130, 'BrowserHome': 0x132, 'Power': 0x15E, 'Sleep': 0x15F,
      'WakeUp': 0x163, 'BrowserSearch': 0x165, 'BrowserFavorites': 0x166, 'BrowserRefresh': 0x167,
      'BrowserStop': 0x168, 'BrowserForward': 0x169, 'BrowserBack': 0x16A, 'LaunchApp1': 0x16B,
      'LaunchMail': 0x16C, 'MediaSelect': 0x16D
    },

    // keyCode -> Windows VK. Chromium reports Windows VKs on every platform;
    // Gecko differs for a few punctuation keys.
    vk: function(e) {
      var k = e.keyCode | 0;
      if (k === 59) k = 0xBA;          // Gecko ';'
      else if (k === 61) k = 0xBB;     // Gecko '='
      else if (k === 173) k = 0xBD;    // Gecko '-'
      else if (k === 224) k = 0x5B;    // Gecko Meta
      if (k === 229) return 0xE5;      // IME processing: VK_PROCESSKEY
      if (k) return k;
      // no keyCode: positional US mapping
      var c = e.code || '';
      if (/^Key[A-Z]$/.test(c)) return c.charCodeAt(3);
      if (/^Digit[0-9]$/.test(c)) return c.charCodeAt(5);
      var named = { 'Space': 0x20, 'Enter': 0x0D, 'Tab': 0x09, 'Escape': 0x1B, 'Backspace': 0x08 };
      return Object.hasOwn(named, c) ? named[c] : 0;
    },

    // Ctrl (without Alt) characters, as ToUnicode gives them with the US
    // layout (kbdus VK_TO_WCHARS Ctrl and Shift+Ctrl columns) plus win32k's
    // control letters (Ctrl[+Shift]+A..Z -> 0x01..0x1A, by virtual key).
    ctrlChars: function(vk, shift) {
      if (vk >= 0x41 && vk <= 0x5A) return [vk - 0x40];
      switch (vk) {
        case 0x03: return [0x03];                      // VK_CANCEL (Ctrl+Break)
        case 0x08: return shift ? [] : [0x7F];         // Backspace: DEL
        case 0x0D: return shift ? [] : [0x0A];         // Enter: LF
        case 0x1B: return shift ? [] : [0x1B];         // Escape
        case 0x20: return shift ? [] : [0x20];         // Space
        case 0xDB: return shift ? [] : [0x1B];         // [
        case 0xDC: case 0xE2: return shift ? [] : [0x1C];   // \ and the 102nd key
        case 0xDD: return shift ? [] : [0x1D];         // ]
        case 0x32: return shift ? [0x00] : [];         // Ctrl+Shift+2 (@)
        case 0x36: return shift ? [0x1E] : [];         // Ctrl+Shift+6 (^)
        case 0xBD: return shift ? [0x1F] : [];         // Ctrl+Shift+- (_)
      }
      return [];                                       // Tab, digits, numpad, F-keys: none
    },

    // the characters a key-down produces (ToUnicode with the page's layout)
    chars: function(e) {
      var key = e.key || '';
      if (key === 'Dead') {
        // INP-22: Windows posts WM_DEADCHAR with the dead key's own spacing character (French '^', German '´').
        // The browser names it only through the layout map (unshifted level), so shifted/AltGr dead keys and
        // browsers without a map post none, as before; the composed character follows on the next key either way.
        var base = (!e.shiftKey && !e.altKey && !e.ctrlKey && SWGWIN32.layoutMap) ? SWGWIN32.layoutMap.get(e.code || '') : undefined;
        return (typeof base == 'string' && base.length === 1) ? [base.charCodeAt(0)] : [];
      }
      if (key === 'Unidentified') return [];
      if (e.ctrlKey && !e.altKey) return SWGWIN32.ctrlChars(SWGWIN32.vk(e), e.shiftKey);
      if (key === 'Enter') return [13];
      if (key === 'Backspace') return [8];
      if (key === 'Tab') return [9];
      if (key === 'Escape') return [27];
      if (key.length === 0 || key.length > 2) return [];
      if (key.length === 2 && !(key.charCodeAt(0) >= 0xD800 && key.charCodeAt(0) < 0xDC00)) return [];
      // Ctrl+Alt: the AltGr level of the layout. A layout without that level
      // (US) produces nothing; the browser then reports the plain key.
      if (e.ctrlKey && e.altKey && SWGWIN32.isPlainKey(e, key)) return [];
      return key.length === 2 ? [key.charCodeAt(0), key.charCodeAt(1)] : [key.charCodeAt(0)];
    },

    // Is 'key' just the unshifted/shifted character of the key's own position
    // (no AltGr character)? Uses the browser's layout map when it has one,
    // else letter and digit positions.
    isPlainKey: function(e, key) {
      var code = e.code || '', base = SWGWIN32.layoutMap ? SWGWIN32.layoutMap.get(code) : undefined;
      if (typeof base == 'string' && base.length)
        return key === base || key === base.toUpperCase();
      if (/^Key[A-Z]$/.test(code)) return key.toUpperCase() === code.charAt(3);
      if (/^Digit[0-9]$/.test(code)) return key === code.charAt(5);
      return false;
    },

    // R2-FILES-01: ask the game thread to run the client's save chain at its next message pump, and serve its file
    // calls (they are proxied to this thread) for up to ms milliseconds, so the files are written before the event
    // handler returns. Does not wait when the game thread is not pumping (loading). true = the chain ran in time.
    // leaving: the tab may close now, so files this session wrote go out once more even if unchanged (SaveCheckpoint.cpp P_leaving).
    saveNow: function(ms, leaving) {
      var x = wasmExports, id = x['swg_win32_input_save'] ? x['swg_win32_input_save'](leaving ? 127 : 63) : 0;   // older sets lack them
      if (!id || !ms || !x['swg_win32_pump_alive']()) return false;
      var end = performance.now() + ms;
      while (x['swg_win32_save_done']() < id) {
        if (performance.now() > end) return false;
        _emscripten_main_thread_process_queued_calls();
      }
      return true;
    },

    foreground: function() {
      return (typeof document.hasFocus != 'function' || document.hasFocus()) &&
             document.visibilityState !== 'hidden' && !SWGWIN32.messageBoxOpen;
    },

    locked: function() {
      return SWGWIN32.canvas !== null && document.pointerLockElement === SWGWIN32.canvas;
    },

    // ---- fullscreen (Win32User.cpp updateFullscreen) ----
    lockKeyboard: function(on) {
      try {
        if (typeof navigator == 'undefined' || !navigator.keyboard) return;
        if (on && navigator.keyboard.lock) { var p = navigator.keyboard.lock(); if (p && p.catch) p.catch(function() {}); }
        else if (!on && navigator.keyboard.unlock) navigator.keyboard.unlock();
      } catch (e) {}
    },
    fullscreenTarget: function() {
      var sel = SWGWIN32.config('SWG_FULLSCREEN', null), el = null;
      if (typeof sel == 'string' && sel) { try { el = document.querySelector(sel); } catch (e) {} }
      return el || SWGWIN32.canvas;
    },
    isFullscreen: function() { return !!SWGWIN32.canvas && !!document.fullscreenElement && document.fullscreenElement === SWGWIN32.fullscreenTarget(); },
    enterFullscreen: function() {
      var c = SWGWIN32.fullscreenTarget();
      if (!c || !c.requestFullscreen || document.fullscreenEnabled === false || document.fullscreenElement === c) return;
      try {
        var p = c.requestFullscreen({ navigationUI: 'hide' });
        SWGWIN32.fullscreenPending = true;
        // Refused (no gesture yet, or the browser says no): the next key press tries again, a few times only, and
        // every click does; the game goes on in the page meanwhile.
        if (p && p.then) p.then(function() { SWGWIN32.fullscreenPending = false; SWGWIN32.fullscreenRefused = 0; },
                                function() { SWGWIN32.fullscreenPending = SWGWIN32.fullscreenWanted && ++SWGWIN32.fullscreenRefused < 4; });
      } catch (e) {}
    },
    setFullscreen: function(on) {
      SWGWIN32.fullscreenWanted = on;
      SWGWIN32.fullscreenRefused = 0;
      if (on) { SWGWIN32.enterFullscreen(); return; }
      SWGWIN32.fullscreenPending = false;
      SWGWIN32.lockKeyboard(false);
      // leaving fullscreen also ends a pointer lock: ours, not the player's Escape
      if (document.fullscreenElement && typeof SWGDI != 'undefined' && SWGDI.locked && SWGDI.locked()) SWGDI.ownUnlockAt = performance.now();
      try { if (document.fullscreenElement && document.exitFullscreen) { var p = document.exitFullscreen(); if (p && p.catch) p.catch(function() {}); } } catch (e) {}
    },

    // ---- IME (Win32User.cpp swg_win32_imm_*) ----
    imeOpen: function(open) {
      SWGWIN32.imeIsOpen = open;
      var ta = SWGWIN32.ime;
      if (!ta) return;
      if (open) ta.focus(); else { ta.blur(); if (SWGWIN32.canvas && SWGWIN32.canvas.focus) SWGWIN32.canvas.focus(); }
    },
    // ShellExecute("open", url): a new tab, opened from the next user gesture
    // when the browser blocks pop-ups outside one
    // INP-32 (Claude INPUT lane): SetClipboardData -> the OS clipboard. navigator.clipboard.writeText called from the
    // game thread has no user activation and can be refused; a refused write stays pending and is retried on the
    // next user gesture (key, click, focus), so the copy still reaches the OS clipboard as natively.
    clipboardOut: null,
    writeClipboard: function(s) {
      SWGWIN32.clipboardText = s;
      SWGWIN32.clipboardOut = s;
      SWGWIN32.flushClipboard();
    },
    flushClipboard: function() {
      var s = SWGWIN32.clipboardOut;
      if (s === null) return;
      var c = (typeof navigator != 'undefined') ? navigator.clipboard : null;
      if (!c || !c.writeText) { SWGWIN32.clipboardOut = null; return; }
      try {
        c.writeText(s).then(function() { if (SWGWIN32.clipboardOut === s) SWGWIN32.clipboardOut = null; }, function() {});
      } catch (e) {}
    },
    // INP-31: the OS clipboard can change while the game is in the background (native GetClipboardData reads it
    // live). When the page already holds clipboard-read permission, regaining focus re-reads it without a prompt;
    // otherwise the paste shortcut's paste event refreshes it as before.
    refreshClipboard: function(fromPage) {
      var c = (typeof navigator != 'undefined') ? navigator.clipboard : null;
      var perm = (typeof navigator != 'undefined') ? navigator.permissions : null;
      if (!c || !c.readText || !perm || !perm.query || SWGWIN32.clipboardOut !== null) return;
      try {
        perm.query({ name: 'clipboard-read' }).then(function(st) {
          if (!st || st.state !== 'granted') return;
          return c.readText().then(function(t) {
            if (typeof t == 'string' && t !== SWGWIN32.clipboardText && SWGWIN32.clipboardOut === null) fromPage(t);
          });
        }).catch(function() {});
      } catch (e) {}
    },
    pendingUrls: [],
    openUrl: function(url) {
      var w = null;
      try { w = window.open(url, '_blank'); } catch (e) {}
      if (w) { try { w.opener = null; } catch (e) {} }
      else SWGWIN32.pendingUrls.push(url);
    },
    flushUrls: function() {
      var urls = SWGWIN32.pendingUrls;
      SWGWIN32.pendingUrls = [];
      for (var i = 0; i < urls.length; ++i) {
        var w = null;
        try { w = window.open(urls[i], '_blank'); } catch (e) {}
        if (w) { try { w.opener = null; } catch (e) {} }
      }
    },
    // W32-36: MessageBox (Win32User.cpp MessageBoxA; the calling thread waits on HEAP32[idx] = 1 + button index).
    // Every native button set and icon: the page hook SWG_MESSAGEBOX(text, caption, labels[], icon) -> index or
    // Promise of it, else an in-page modal dialog over the whole page, else alert/confirm (no document).
    messageBoxOpen: null,
    // R2-INP-04: while a message box is up the game window is inactive, as with MessageBox: the pointer is free and
    // keys and mouse go to the box alone. The last box opened is on top. 'e' may be the very key that closed it.
    boxes: [],
    boxEvent: null,
    messageBoxOpen: null,
    boxHas: function(e) { return !!SWGWIN32.messageBoxOpen || (!!e && SWGWIN32.boxEvent === e); },
    boxChanged: function() {
      SWGWIN32.messageBoxOpen = SWGWIN32.boxes[SWGWIN32.boxes.length - 1] || null;
      var di = (typeof SWGDI != 'undefined') ? SWGDI : null, open = !!SWGWIN32.messageBoxOpen;
      if (open && di && di.releaseLock) di.releaseLock();
      if (SWGWIN32.updateForeground) SWGWIN32.updateForeground();
      if (di && di.updateForeground) di.updateForeground();
      if (open) return;
      var c = SWGWIN32.canvas;
      if (SWGWIN32.ime && SWGWIN32.imeIsOpen) SWGWIN32.ime.focus(); else if (c && c.focus) c.focus();
      if (di && di.wantLock && di.requestLock && di.foreground()) di.requestLock();
    },
    boxOpen: function(b) { SWGWIN32.boxes.push(b); SWGWIN32.boxChanged(); },
    boxClose: function(b) {
      var i = SWGWIN32.boxes.indexOf(b);
      if (i >= 0) { SWGWIN32.boxes.splice(i, 1); SWGWIN32.boxChanged(); }
    },
    // The dialog keys of a Windows message box: Enter and Space press the focused button, Tab and the arrows move,
    // Escape (Alt+F4) is Cancel, or OK when that is the only button, and a letter is the button's own (&Yes, &No).
    boxKey: function(e, down) {
      var b = SWGWIN32.messageBoxOpen;
      SWGWIN32.boxEvent = e;
      if (b.hook) return;   // the page's own dialog (SWG_MESSAGEBOX) handles its keys
      e.preventDefault();
      if (!down) {
        if (e.code === 'Space' && b.space) b.choose(b.cur);
        b.space = false;
        return;
      }
      var n = b.labels.length, k = e.key || '';
      if (k === 'Enter') b.choose(b.cur);
      else if (k === 'Escape' || (k === 'F4' && e.altKey)) { if (n === 1) b.choose(0); else if (b.labels.indexOf('Cancel') >= 0) b.choose(b.labels.indexOf('Cancel')); }
      else if (e.code === 'Space') b.space = true;
      else if (k === 'Tab' ? e.shiftKey : (k === 'ArrowLeft' || k === 'ArrowUp')) b.focus((b.cur + n - 1) % n);
      else if (k === 'Tab' || k === 'ArrowRight' || k === 'ArrowDown') b.focus((b.cur + 1) % n);
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey) {
        // OK and Cancel have no letter on Windows
        for (var i = 0; i < n; ++i) if (!/^(OK|Cancel)$/.test(b.labels[i]) && b.labels[i].charAt(0).toLowerCase() === k.toLowerCase()) { b.choose(i); break; }
      }
    },
    messageBox: function(text, caption, buttons, icon, def, idx) {
      var table = [['OK'], ['OK', 'Cancel'], ['Abort', 'Retry', 'Ignore'], ['Yes', 'No', 'Cancel'], ['Yes', 'No'],
                   ['Retry', 'Cancel'], ['Cancel', 'Try Again', 'Continue']];
      var labels = (typeof buttons == 'number' && buttons >= 0 && buttons < table.length && (buttons | 0) === buttons) ? table[buttons] : table[0];
      var done = function(i) {
        i = (typeof i == 'number' && i >= 0 && i < labels.length) ? (i | 0) : labels.length - 1;
        var i32 = typeof wasmMemory !== 'undefined' ? new Int32Array(wasmMemory.buffer) : HEAP32;
        Atomics.store(i32, idx, i + 1);
        Atomics.notify(i32, idx);
      };
      var cfg = function(n) {
        if (typeof Module != 'undefined' && Module[n] !== undefined) return Module[n];
        return (typeof globalThis != 'undefined') ? globalThis[n] : undefined;
      };
      try {
        var hook = cfg('SWG_MESSAGEBOX');
        if (typeof hook == 'function') {
          var own = { hook: true, labels: labels };
          var answered = function(i) { SWGWIN32.boxClose(own); done(i); };
          SWGWIN32.boxOpen(own);
          try {
            Promise.resolve(hook(text, caption, labels.slice(), ['', 'error', 'question', 'warning', 'information'][icon] || ''))
              .then(answered, function() { answered(-1); });
          } catch (e) { answered(-1); }
          return;
        }
        if (typeof document == 'undefined' || !document.createElement || !document.body) {
          if (typeof window == 'undefined') { done(0); return; }
          var msg = caption + '\n\n' + text;
          if (labels.length === 1) { window.alert(msg); done(0); return; }
          done(window.confirm(msg) ? 0 : labels.length - 1);
          return;
        }
        var glyph = ['', '\u26D4', '\u2753', '\u26A0', '\u2139'][icon] || '';
        // a modal <dialog> is in the browser's top layer: seen and clickable over a fullscreen canvas too
        var shade = document.createElement('dialog');
        shade.setAttribute('role', 'alertdialog');
        shade.style.cssText = 'position:fixed;inset:0;box-sizing:border-box;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;cursor:default;z-index:2147483647;background:rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;';
        var box = document.createElement('div');
        box.style.cssText = 'min-width:320px;max-width:640px;background:#f0f0f0;color:#000;font:13px Segoe UI,sans-serif;border:1px solid #888;box-shadow:0 4px 16px rgba(0,0,0,0.5);';
        var title = document.createElement('div');
        title.style.cssText = 'padding:6px 10px;background:#fff;border-bottom:1px solid #ddd;';
        title.textContent = caption;
        var body = document.createElement('div');
        body.style.cssText = 'padding:16px 12px;white-space:pre-wrap;display:flex;gap:12px;';
        if (glyph) { var g = document.createElement('span'); g.style.cssText = 'font-size:28px;'; g.textContent = glyph; body.appendChild(g); }
        var t = document.createElement('span'); t.textContent = text; body.appendChild(t);
        var row = document.createElement('div');
        row.style.cssText = 'padding:8px 12px;display:flex;justify-content:flex-end;gap:8px;';
        var finished = false, list = [], me = null;
        var remove = function() { finished = true; try { if (shade.close) shade.close(); } catch (e) {} try { document.body.removeChild(shade); } catch (e) {} };
        var choose = function(i) { if (finished) return; remove(); SWGWIN32.boxClose(me); done(i); };
        var focus = function(i) {
          me.cur = i;
          list.forEach(function(b, j) { b.style.outline = j === i ? '2px solid #0067c0' : 'none'; });
          if (list[i] && list[i].focus) list[i].focus();
        };
        // on top of an element that went fullscreen after it
        var raise = function() { if (!shade.showModal) return; try { if (shade.open) shade.close(); shade.showModal(); } catch (e) {} focus(me.cur); };
        labels.forEach(function(label, i) {
          var b = document.createElement('button');
          b.textContent = label;
          b.style.cssText = 'min-width:80px;';
          b.addEventListener('click', function() { choose(i); });
          row.appendChild(b); list.push(b);
        });
        box.appendChild(title); box.appendChild(body); box.appendChild(row); shade.appendChild(box);
        // the box is answered by boxKey and the buttons only: never by the browser's own dialog closing, and a click
        // beside a button leaves the focus where it is
        shade.addEventListener('cancel', function(e) { e.preventDefault(); });
        shade.addEventListener('mousedown', function(e) { if (list.indexOf(e.target) < 0) e.preventDefault(); });
        me = { labels: labels, choose: choose, icon: glyph, shade: shade, cur: list[def] ? def : 0, space: false, focus: focus, raise: raise, remove: remove };
        document.body.appendChild(shade);
        raise();
        SWGWIN32.boxOpen(me);
        focus(me.cur);
      } catch (e) { if (me) SWGWIN32.boxClose(me); done(-1); }
    },
    imeCandidates: function(list, selection, pageStart, pageSize) {
      list = Array.isArray(list) ? list : [];
      var maxChars = 4096, parts = [], count = 0, used = 0;
      for (var k = 0; k < list.length; ++k) {
        var item = String(list[k]);
        var add = item.length + (count > 0 ? 1 : 0);
        if (used + add > maxChars) break;
        parts.push(item);
        used += add;
        count++;
      }
      var s = parts.join('\0');
      var n = s.length, p = _malloc(Math.max(2, n * 2));
      if (!p) return;
      try {
        if (typeof wasmMemory !== 'undefined') {
          var u16 = new Uint16Array(wasmMemory.buffer, Number(p), n);
          for (var i = 0; i < n; ++i) u16[i] = s.charCodeAt(i);
        } else {
          for (var i = 0; i < n; ++i) HEAPU16[{{{ getHeapOffset('p', 'i16') }}} + i] = s.charCodeAt(i);
        }
        _swg_win32_input_ime_candidates({{{ to64('p') }}}, n, count, selection | 0,
          pageStart === undefined ? -1 : pageStart | 0, pageSize | 0);
      } finally {
        _free(p);
      }
    },
    imeCandidateAction: function(action, value) {
      var f = SWGWIN32.config('SWG_IME_CANDIDATE_ACTION', null);
      if (typeof f == 'function') { try { f(action, value); } catch (e) {} }
    },
    imeCancel: function() {
      var ta = SWGWIN32.ime;
      if (!ta) return;
      SWGWIN32.imeCancelled = true;   // the commit a blur may produce is dropped
      ta.blur();
      ta.value = '';
      if (SWGWIN32.imeIsOpen) ta.focus();
    }
  },

  swg_win32_js_attach__proxy: 'sync',
  swg_win32_js_attach__sig: 'v',
  swg_win32_js_attach__deps: ['$SWGWIN32', '$addOnExit', 'malloc', 'free',
    'swg_win32_input_key', 'swg_win32_input_mouse_move', 'swg_win32_input_mouse_relative',
    'swg_win32_input_mouse_button', 'swg_win32_input_wheel', 'swg_win32_input_focus',
    'swg_win32_main_window', 'swg_win32_input_close', 'emscripten_main_thread_process_queued_calls', 'swg_win32_input_geometry', 'swg_win32_input_ime',
    'swg_win32_input_ime_available', 'swg_win32_input_ime_candidates', 'swg_win32_clipboard_from_page',
    'swg_win32_clipboard_pending'],
  swg_win32_js_attach: function() {
    if (SWGWIN32.attached || typeof document == 'undefined' || typeof window == 'undefined') return;
    SWGWIN32.attached = true;
    var canvas = document.querySelector(SWGWIN32.config('SWG_CANVAS', '#canvas'));
    SWGWIN32.canvas = canvas;

    // Page events must never enter a module whose runtime has exited or
    // aborted (a blur after the native exit called swg_win32_input_focus into
    // the finished module). Every listener is registered through listen():
    // it drops events once the runtime is gone and is removed on exit/abort.
    var listeners = [];
    function alive() { return !ABORT && !(typeof runtimeExited != 'undefined' && runtimeExited); }
    function detach() {
      for (var i = 0; i < listeners.length; ++i) listeners[i][0].removeEventListener(listeners[i][1], listeners[i][2], listeners[i][3]);
      listeners.length = 0;
      SWGWIN32.lockKeyboard(false);
      SWGWIN32.boxes.splice(0).forEach(function(b) { if (b.remove) b.remove(); });   // boxes of an ended process go with it
      SWGWIN32.messageBoxOpen = null;
    }
    function listen(target, type, fn, options) {
      var guarded = function(e) { if (!alive()) { detach(); return; } return fn.call(this, e); };
      target.addEventListener(type, guarded, options);
      listeners.push([target, type, guarded, options]);
    }
    SWGWIN32.detach = detach;
    addOnExit(detach);

    // INP-20: a different layout (map contents, or the page's SWG_KEYBOARD_LAYOUT KLID) is a Windows input-language
    // change: WM_INPUTLANGCHANGE to the main window. Checked on focus and, at most once a second, on key presses
    // (a layout switch inside the focused page fires no DOM event).
    var layoutSig = null, layoutCheckedAt = 0;
    function layoutChanged(m) {
      var sig = String(SWGWIN32.config('SWG_KEYBOARD_LAYOUT', '')) + '|';
      if (m && typeof m.forEach == 'function') { var e = []; m.forEach(function(v, k) { e.push(k + '=' + v); }); e.sort(); sig += e.join(','); }
      // looked up, not a link dependency: runners that pair this file with an older sharedFoundation.a still link
      var notify = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['swg_win32_input_lang_change'] : null;
      if (layoutSig !== null && sig !== layoutSig && alive() && notify) notify();
      layoutSig = sig;
    }
    // the layout's own characters per key position (Chromium), for AltGr
    function refreshLayoutMap() {
      layoutCheckedAt = Date.now();
      try {
        if (typeof navigator != 'undefined' && navigator.keyboard && navigator.keyboard.getLayoutMap)
          navigator.keyboard.getLayoutMap().then(function(m) { SWGWIN32.layoutMap = m; layoutChanged(m); }, function() {});
        else layoutChanged(null);
      } catch (e) {}
    }
    refreshLayoutMap();

    // ---------------------------------------------------------------- geometry
    // The CSS box the frame is shown in. A fullscreen canvas fills the screen and the browser letterboxes a frame of
    // another shape inside it (object-fit: contain), so the pointer maps to the frame, not to the bars.
    function box() {
      var r = canvas.getBoundingClientRect();
      if (document.fullscreenElement !== canvas || !(canvas.width > 0) || !(canvas.height > 0) || !(r.width > 0) || !(r.height > 0)) return r;
      if (typeof getComputedStyle == 'function' && getComputedStyle(canvas).objectFit !== 'contain') return r;
      var s = Math.min(r.width / canvas.width, r.height / canvas.height), w = canvas.width * s, h = canvas.height * s;
      return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
    }
    // R2-W32-01: device pixels per window.screen unit, without the page zoom (native metrics ignore it). The page
    // may state it (SWG_DISPLAY_SCALE). Otherwise: devicePixelRatio is OS scale x page zoom; Chromium keeps
    // window.screen and outerWidth in zoom-free units while innerWidth shrinks with zoom, so outerWidth / innerWidth
    // is the zoom (Firefox zooms window.screen too: the ratio is 1 and dpr alone is right). A docked side panel also
    // narrows the page, so a ratio above 1 is accepted only near a browser zoom step that leaves a whole-quarter OS
    // scale, or in fullscreen, which has no panel. Below 1 it can only be zoom.
    // R2-INP-12: OS scales such as 1.95 or 2.4 are not whole quarters. The mouse settles those: while it is free,
    // screenX/Y counts in the unit of movementX/Y and clientX/Y in CSS pixels, so the ratio of the two travels is
    // the zoom, whatever the OS scale is and whatever stands beside the page. Before the mouse has moved, a ratio above 1
    // also counts when only with it window.screen comes out as a monitor's width in device pixels (1599 x 3 / 1.25 = 3840).
    // No desktop is scaled beyond 4, so there a second fit (1599 x 4.8 = 7680) does not count.
    var panels = [1280, 1366, 1440, 1600, 1680, 1920, 2048, 2160, 2256, 2304, 2560, 2736, 2880, 3000, 3200, 3440, 3456, 3840, 5120, 6016, 7680];
    function isPanel(k) { var s = window.screen, w = s && s.width > 0 ? s.width * k : 0; return panels.some(function(p) { return Math.abs(w - p) < 1.5 * k; }); }   // screen.width is cut to whole pixels, 1600 to 1599 at 2.4
    var zoomSteps = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.33, 1.5, 1.7, 1.75, 2, 2.4, 2.5, 3, 4, 5];
    var seenZoom = 0, seenDpr = 0, zoomFrom = null, zoomVote = 0;
    function watchZoom(e) {
      var dpr = window.devicePixelRatio || 1, v = window.visualViewport, now = Date.now(), p = zoomFrom;
      if (SWGWIN32.locked() || (v && v.scale && v.scale !== 1)) { zoomFrom = null; return; }
      var x = e.screenX, y = e.screenY;
      if (typeof x != 'number' || typeof y != 'number') return;
      // a pause may hide a moved window: start again
      if (!p || p.dpr !== dpr || now - p.at > 250) { zoomFrom = { x: x, y: y, cx: e.clientX, cy: e.clientY, at: now, dpr: dpr }; return; }
      p.at = now;
      var wide = Math.abs(x - p.x) >= Math.abs(y - p.y), far = Math.abs(wide ? x - p.x : y - p.y);
      if (far < 150) return;   // whole pixels: 150 tell the steps apart
      var ratio = far / Math.abs(wide ? e.clientX - p.cx : e.clientY - p.cy);
      var z = zoomSteps.reduce(function(a, b) { return Math.abs(b - ratio) < Math.abs(a - ratio) ? b : a; });
      zoomFrom = null;
      if (!(Math.abs(ratio - z) / z < 0.02)) { zoomVote = 0; return; }
      if (zoomVote !== z) { zoomVote = z; return; }   // twice the same
      if (seenZoom === z && seenDpr === dpr) return;
      seenZoom = z; seenDpr = dpr;
      geometry();
    }
    function pageZoom(dpr) { return seenZoom && seenDpr === dpr ? seenZoom : dpr / screenScale(dpr); }
    function screenScale(dpr) {
      var page = SWGWIN32.config('SWG_DISPLAY_SCALE', null);
      if (typeof page == 'function') { try { page = page(); } catch (e) { page = null; } }
      if (typeof page == 'number' && page > 0) return page;
      if (seenZoom && seenDpr === dpr) return dpr / seenZoom;
      var ow = window.outerWidth, iw = window.innerWidth;
      if (!(ow > 0) || !(iw > 0)) return dpr;
      var ratio = ow / iw, best = 1, err = 1e9;
      zoomSteps.forEach(function(z) {
        var os = dpr / z, e = Math.abs(ratio - z) / z;
        if (e < 0.03 && (z < 1 || document.fullscreenElement || Math.abs(os * 4 - Math.round(os * 4)) < 0.02 || (isPanel(os) && !(dpr <= 4 && isPanel(dpr)))) && e < err) { best = z; err = e; }
      });
      return dpr / best;
    }
    function geometry() {
      if (!canvas) return;
      var r = box(), dpr = window.devicePixelRatio || 1;
      var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
      // The "monitor" (SM_CXSCREEN, GetMonitorInfo, the display-mode list) is the physical screen the page is on:
      // window.screen CSS size x devicePixelRatio (W32-01/02). A page without window.screen keeps the canvas box.
      var s = window.screen, mw = Math.round(w * dpr), mh = Math.round(h * dpr);
      if (s && s.width > 0 && s.height > 0) { var k = screenScale(dpr); mw = Math.round(s.width * k); mh = Math.round(s.height * k); }
      _swg_win32_input_geometry(w, h, mw, mh);
      var f = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['swg_win32_input_page_zoom'] : null;
      if (f) f(pageZoom(dpr));
    }
    geometry();
    if (canvas && typeof ResizeObserver != 'undefined') {
      var observer = new ResizeObserver(function() { if (alive()) geometry(); else observer.disconnect(); });
      observer.observe(canvas);
      listeners.push([{ removeEventListener: function() { observer.disconnect(); } }, 'resize-observer', null, undefined]);
    }
    // W32-34: a browser-window resize is the player dragging the native window's frame: one
    // WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE pair around a burst of resize events (quiet for 250 ms ends it).
    // Fullscreen switches are display changes, not frame drags, and send none. Looked up, not linked, so this
    // file still links with an older sharedFoundation.a.
    var sizing = false, sizeTimer = 0, fullscreenAt = -1e9;
    function sizemove(entering) {
      var f = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['swg_win32_input_sizemove'] : null;
      if (f && alive()) f(entering ? 1 : 0);
    }
    listen(document, 'fullscreenchange', function() { fullscreenAt = Date.now(); });
    listen(window, 'resize', function() {
      geometry();
      if (document.fullscreenElement || Date.now() - fullscreenAt < 1000) return;
      if (!sizing) { sizing = true; sizemove(true); }
      if (sizeTimer) clearTimeout(sizeTimer);
      sizeTimer = setTimeout(function() { sizeTimer = 0; if (sizing) { sizing = false; sizemove(false); } }, 250);
    });
    // W32-35: the pointer leaving the canvas (no pointer lock) crosses the native window's frame: WM_NCMOUSEMOVE
    if (canvas) listen(canvas, 'mouseleave', function() {
      var f = (typeof wasmExports != 'undefined' && wasmExports) ? wasmExports['swg_win32_input_mouse_leave'] : null;
      if (f && !SWGWIN32.locked()) f();
    });

    // ---------------------------------------------------------------- keyboard
    var imeComposing = false, escapeSeen = 0;
    function post(down, vk, s, ch, repeat, dead) {
      // the first Escape after one the browser kept is a press, though marked as a repeat (library_swg_dinput.js)
      if (down && repeat && vk === 0x1B && typeof SWGDI != 'undefined' && SWGDI.escapeTaken && SWGDI.escapeTaken !== escapeSeen) {
        escapeSeen = SWGDI.escapeTaken;
        repeat = false;
      }
      _swg_win32_input_key(down ? 1 : 0, vk, s & 0xFF, (s & 0x100) ? 1 : 0, repeat ? 1 : 0,
                           ch[0] || 0, ch[1] || 0, ch.length, dead ? 1 : 0);
    }
    function key(e, down) {
      // AltGr where the browser reports it as its own key (X11/Wayland keyCode
      // 225): Windows' AltGr is a synthesized left Ctrl plus right Alt
      // (KLLF_ALTGR), so the window sees VK_CONTROL then VK_MENU (extended).
      if ((e.keyCode | 0) === 225 && e.code === 'AltRight') {
        if (down) { post(1, 0x11, 0x1D, [], e.repeat, false); post(1, 0x12, 0x138, [], e.repeat, false); }
        else { post(0, 0x11, 0x1D, [], false, false); post(0, 0x12, 0x138, [], false, false); }
        return;
      }
      var vk = SWGWIN32.vk(e);
      if (!vk) return;
      var s = Object.hasOwn(SWGWIN32.scan, e.code) ? SWGWIN32.scan[e.code] : 0;
      post(down, vk, s, down ? SWGWIN32.chars(e) : [], e.repeat, down && e.key === 'Dead');
    }
    // R2-INP-02: the Escape press the browser kept to end the pointer lock (library_swg_dinput.js deliverEscape)
    SWGWIN32.sendEscape = function() {
      post(1, 0x1B, 0x01, [27], false, false);
      post(0, 0x1B, 0x01, [], false, false);
    };
    // R2-INP-13: the release of an Escape the page saw go down, when the browser keeps it (releaseEscape there)
    var escapeReleased = false;
    SWGWIN32.releaseEscape = function() { post(0, 0x1B, 0x01, [], false, false); escapeReleased = true; };
    SWGWIN32.pressEscape = function() { escapeReleased = false; escapeSeen = SWGDI.escapeTaken; post(1, 0x1B, 0x01, [27], false, false); };
    function isPasteShortcut(e) {
      var code = e.code || '', k = (e.key || '').toLowerCase();
      return ((e.ctrlKey || e.metaKey) && !e.altKey && (code === 'KeyV' || k === 'v')) ||
             (e.shiftKey && !e.ctrlKey && !e.altKey && code === 'Insert');
    }
    function wantsDefault(e) {
      if (imeComposing || e.isComposing) return true;
      var code = e.code || '';
      // clipboard shortcuts keep their default so copy/paste events fire
      if ((e.ctrlKey || e.metaKey) && /^Key[CVX]$/.test(code)) return true;
      if (code === 'Insert' && (e.ctrlKey || e.shiftKey)) return true;
      if (code === 'Delete' && e.shiftKey && !e.ctrlKey) return true;
      // INP-15: F12 is an ordinary game key natively; DevTools keeps it only when the page opts in
      return code === 'F12' && !!SWGWIN32.config('SWG_F12_DEVTOOLS', false);
    }
    listen(window, 'keydown', function(e) {
      if (SWGWIN32.messageBoxOpen) { SWGWIN32.boxKey(e, true); return; }
      // a paste shortcut: the clipboard is read only after the browser's
      // paste event (which follows this keydown); a timer ends the wait when
      // the browser sends none
      if (!e.repeat && !imeComposing && isPasteShortcut(e)) {
        _swg_win32_clipboard_pending(1);
        setTimeout(function() { if (alive()) _swg_win32_clipboard_pending(0); }, 0);
      }
      if (e.code !== 'Escape' && !e.repeat && SWGWIN32.fullscreenWanted && SWGWIN32.fullscreenPending && !SWGWIN32.isFullscreen()) SWGWIN32.enterFullscreen();
      if (SWGWIN32.pendingUrls.length) SWGWIN32.flushUrls();
      if (SWGWIN32.clipboardOut !== null) SWGWIN32.flushClipboard();
      if (Date.now() - layoutCheckedAt >= 1000) refreshLayoutMap();
      if (e.code === 'Escape') {
        if (typeof SWGDI != 'undefined' && SWGDI.keepsEscape && SWGDI.keepsEscape(e, true)) { e.preventDefault(); return; }
        escapeReleased = false;
      }
      key(e, true);
      if (!wantsDefault(e)) e.preventDefault();
    }, true);
    listen(window, 'keyup', function(e) {
      if (SWGWIN32.messageBoxOpen) { SWGWIN32.boxKey(e, false); return; }
      var kept = e.code === 'Escape' && typeof SWGDI != 'undefined' && !!SWGDI.keepsEscape && SWGDI.keepsEscape(e, false);
      if (e.code === 'Escape' && (escapeReleased || kept)) escapeReleased = false;   // the game has it already
      else key(e, false);
      if (!wantsDefault(e)) e.preventDefault();
    }, true);

    // ---------------------------------------------------------------- mouse
    listen(document, 'mousemove', function(e) {
      watchZoom(e);
      if (SWGWIN32.messageBoxOpen) return;
      if (SWGWIN32.locked()) {
        // unzoomed page pixels; the C side scales them to the client like an absolute move
        var dx = e.movementX || 0, dy = e.movementY || 0;
        if (dx || dy) _swg_win32_input_mouse_relative(dx, dy);
      } else if (canvas) {
        var r = box();
        _swg_win32_input_mouse_move(e.clientX - r.left, e.clientY - r.top);
      }
    }, true);
    var xPressed = {};   // INP-08: X buttons pressed on the game
    listen((canvas || document), 'mousedown', function(e) {
      if (SWGWIN32.messageBoxOpen) return;
      if (!SWGWIN32.locked() && canvas) {
        var r = box();
        _swg_win32_input_mouse_move(e.clientX - r.left, e.clientY - r.top);
      }
      // back into fullscreen after the user left it (as clicking an exclusive
      // fullscreen game restores it after Alt+Tab)
      if (SWGWIN32.fullscreenWanted && !SWGWIN32.isFullscreen()) SWGWIN32.enterFullscreen();
      if (SWGWIN32.pendingUrls.length) SWGWIN32.flushUrls();
      if (SWGWIN32.clipboardOut !== null) SWGWIN32.flushClipboard();
      _swg_win32_input_mouse_button(e.button | 0, 1);
      // INP-08: XButton1/2 (DOM 3/4) belong to the game (WM_XBUTTON*, DIMOFS_BUTTON3/4), not browser Back/Forward
      if (e.button === 3 || e.button === 4) { xPressed[e.button] = true; e.preventDefault(); }
      // R2-INP-10: the canvas is focusable, so the default action would take the focus from the text box again
      if (SWGWIN32.ime && SWGWIN32.imeIsOpen) { SWGWIN32.ime.focus(); e.preventDefault(); }
    }, true);
    listen(document, 'mouseup', function(e) {
      if (SWGWIN32.messageBoxOpen) return;
      _swg_win32_input_mouse_button(e.button | 0, 0);
      // (a press that started on the game keeps its release, as the window keeps the capture on Windows)
      if ((e.button === 3 || e.button === 4) && (xPressed[e.button] || e.target === canvas || SWGWIN32.locked())) { xPressed[e.button] = false; e.preventDefault(); }
    }, true);
    if (canvas) listen(canvas, 'auxclick', function(e) { if (e.button === 3 || e.button === 4) e.preventDefault(); }, true);
    listen((canvas || document), 'wheel', function(e) {
      var d;
      if (typeof e.wheelDeltaY == 'number' && e.wheelDeltaY !== 0) d = e.wheelDeltaY | 0;
      else if (e.deltaMode === 1) d = Math.round(-(e.deltaY || 0) * 40);
      else if (e.deltaMode === 2) d = Math.round(-(e.deltaY || 0) * 120);
      else d = Math.round(-(e.deltaY || 0) * 120 / 100);
      if (d) _swg_win32_input_wheel(d, 0);
      // INP-10: WM_MOUSEHWHEEL (positive = tilt right) with the same unit rules as the vertical wheel
      var h;
      if (typeof e.wheelDeltaX == 'number' && e.wheelDeltaX !== 0) h = -(e.wheelDeltaX | 0);
      else if (e.deltaMode === 1) h = Math.round((e.deltaX || 0) * 40);
      else if (e.deltaMode === 2) h = Math.round((e.deltaX || 0) * 120);
      else h = Math.round((e.deltaX || 0) * 120 / 100);
      if (h) _swg_win32_input_wheel(h, 1);
    }, { capture: true, passive: true });

    // ---------------------------------------------------------------- fullscreen
    listen(document, 'fullscreenchange', function() {
      var full = SWGWIN32.isFullscreen();
      if (document.fullscreenElement) SWGWIN32.boxes.forEach(function(b) { if (b.raise) b.raise(); });
      if (full) SWGWIN32.fullscreenPending = false;
      geometry();
      SWGWIN32.lockKeyboard(full && SWGWIN32.fullscreenWanted);
    });

    // ---------------------------------------------------------------- focus
    var lastFg = -1;
    function updateForeground() {
      var fg = SWGWIN32.foreground() ? 1 : 0;
      if (fg === lastFg) return;
      lastFg = fg;
      if (fg) refreshLayoutMap();
      if (fg) { if (SWGWIN32.clipboardOut !== null) SWGWIN32.flushClipboard(); else SWGWIN32.refreshClipboard(fromPage); }
      _swg_win32_input_focus(fg);
    }
    SWGWIN32.updateForeground = function() { if (alive()) updateForeground(); };
    listen(window, 'focus', updateForeground);
    listen(window, 'blur', updateForeground);
    listen(document, 'visibilitychange', updateForeground);
    updateForeground();

    // ---------------------------------------------------------------- close
    // beforeunload only asks for confirmation. The user can stay. Starting
    // native shutdown here would destroy a window the browser still shows.
    // R2-FILES-01: natively the window's X runs the client's save chain on the
    // way out. A page that leaves is gone before that chain could write a file,
    // so the client saves (without closing) once a minute, when the page is
    // hidden (the last event a phone or a discarded tab gets) and before the
    // leave prompt opens. A tab that just dies loses a minute at most.
    var closeSent = false;
    listen(window, 'beforeunload', function(e) {
      if (closeSent || !_swg_win32_main_window()) return;
      SWGWIN32.saveNow(1000, true);
      e.preventDefault();
      e.returnValue = '';
      return '';
    });
    // A page in the back/forward cache may resume. Only request close for
    // a committed, non-persisted departure. Existing save hooks run separately.
    listen(window, 'pagehide', function(e) {
      if (!e.persisted && !closeSent) closeSent = !!_swg_win32_input_close();
    });
    // One part per step while the page shows (no frame waits for all of them), all at once while it is hidden.
    function minuteSave(part) {
      if (closeSent || !alive() || part > 32) return;
      if (document.visibilityState === 'hidden') { SWGWIN32.saveNow(0); return; }
      if (wasmExports['swg_win32_input_save']) wasmExports['swg_win32_input_save'](part);
      setTimeout(function() { minuteSave(part * 2); }, 200);
    }
    var savedAt = performance.now();
    function saveMinute() { savedAt = performance.now(); minuteSave(1); }
    var minuteSaves = setInterval(saveMinute, 60000);
    // HIDDEN-05: a hidden page's timer may come late; the game thread's tick (library_swg_frame.js) then saves in its place.
    (Module['swgPageTick'] = Module['swgPageTick'] || []).push(function() { if (performance.now() - savedAt > 61000) saveMinute(); });
    if (minuteSaves && minuteSaves.unref) minuteSaves.unref();   // node tests
    listen(document, 'visibilitychange', function() {
      if (document.visibilityState === 'hidden' && !closeSent) SWGWIN32.saveNow(250);
    });

    // ---------------------------------------------------------------- clipboard
    function fromPage(text) {
      if (typeof text != 'string') return;
      SWGWIN32.clipboardText = text;
      var bytes;
      if (typeof TextEncoder !== 'undefined') {
        bytes = new TextEncoder().encode(text);
      } else {
        var out = [];
        for (var i = 0; i < text.length; ++i) {
          var c = text.charCodeAt(i);
          if (c < 0x80) out.push(c);
          else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
          else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
            var c2 = text.charCodeAt(i + 1);
            if (c2 >= 0xdc00 && c2 <= 0xdfff) {
              var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
              out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
              ++i;
            } else {
              out.push(0xef, 0xbf, 0xbd);
            }
          } else if (c >= 0xd800 && c <= 0xdfff) {
            out.push(0xef, 0xbf, 0xbd);
          } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
          }
        }
        bytes = new Uint8Array(out);
      }
      var len = bytes.length + 1;
      var p = _malloc(len);
      if (!p) return;
      try {
        var u8 = typeof wasmMemory !== 'undefined' ? new Uint8Array(wasmMemory.buffer, Number(p), len) : HEAPU8.subarray(Number(p), Number(p) + len);
        u8.set(bytes, 0);
        u8[bytes.length] = 0;
        _swg_win32_clipboard_from_page({{{ to64('p') }}});
      } finally {
        _free(p);
      }
    }
    listen(document, 'paste', function(e) {
      if (e.clipboardData) fromPage(e.clipboardData.getData('text/plain'));
      else _swg_win32_clipboard_pending(0);
    }, true);
    listen(document, 'copy', function(e) {
      // a page copy: the system clipboard now holds the selection
      var s = (window.getSelection && String(window.getSelection())) || '';
      if (s) fromPage(s);
    }, true);

    // ---------------------------------------------------------------- IME
    if (SWGWIN32.config('SWG_IME', false)) {
      var ta = document.createElement('textarea');
      ta.setAttribute('aria-hidden', 'true');
      ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      SWGWIN32.ime = ta;
      _swg_win32_input_ime_available(1);
      // kind 0 start, 1 update (composition + caret), 2 commit ('' = cancelled)
      var ime = function(kind, s, caret) {
        var n = Math.min(s.length, 2048 /* INP-29: Win32User cs_imeTextMax */), p = _malloc(Math.max(2, n * 2));
        if (!p) return;
        try {
          if (typeof wasmMemory !== 'undefined') {
            var u16 = new Uint16Array(wasmMemory.buffer, Number(p), n);
            for (var i = 0; i < n; ++i) u16[i] = s.charCodeAt(i);
          } else {
            for (var i = 0; i < n; ++i) HEAPU16[{{{ getHeapOffset('p', 'i16') }}} + i] = s.charCodeAt(i);
          }
          _swg_win32_input_ime(kind, {{{ to64('p') }}}, n, caret);
        } finally {
          _free(p);
        }
      };
      listen(ta, 'compositionstart', function() {
        imeComposing = true;
        SWGWIN32.imeCancelled = false;
        ime(0, '', 0);
      });
      listen(ta, 'compositionupdate', function(e) {
        if (SWGWIN32.imeCancelled) return;
        var s = e.data || '', caret = typeof ta.selectionEnd == 'number' ? ta.selectionEnd : s.length;
        ime(1, s, Math.min(caret, s.length));
      });
      listen(ta, 'compositionend', function(e) {
        imeComposing = false;
        var s = SWGWIN32.imeCancelled ? '' : (e.data || '');
        SWGWIN32.imeCancelled = false;
        ta.value = '';
        ime(2, s, 0);
      });
      listen(ta, 'input', function(e) { if (!imeComposing) ta.value = ''; });
      ta.focus();
    }
  }
};

addToLibrary(LibrarySwgWin32);
