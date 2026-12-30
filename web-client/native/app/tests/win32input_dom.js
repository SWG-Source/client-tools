// Fake DOM for win32input_test.cpp (P11): just what library_swg_win32.js
// touches. Loaded on the browser main thread (node) before the first window
// attaches the library. Helpers live on globalThis.swgT.
(function() {
  var win = new EventTarget(), doc = new EventTarget(), canvas = new EventTarget(), body = new EventTarget();
  function ev(type, props) {
    var e = new Event(type, { cancelable: true });
    for (var k in props) Object.defineProperty(e, k, { value: props[k] });
    return e;
  }
  var T = globalThis.swgT = {
    fsRequests: 0, fsExits: 0, locks: 0, unlocks: 0, taFocus: 0, taBlur: 0, written: null, ta: null,
    canvas: canvas, candidateActions: []
  };
  canvas.getBoundingClientRect = function() { return { left: 0, top: 0, width: 400, height: 300 }; };
  canvas.style = {};
  canvas.focus = function() {};
  canvas.requestFullscreen = function() {
    T.fsRequests++;
    doc.fullscreenElement = canvas;
    doc.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  };
  doc.exitFullscreen = function() {
    T.fsExits++;
    doc.fullscreenElement = null;
    doc.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  };
  doc.fullscreenElement = null;
  doc.hasFocus = function() { return true; };
  doc.visibilityState = 'visible';
  doc.pointerLockElement = null;
  doc.querySelector = function(sel) { return sel === '#canvas' ? canvas : null; };
  doc.body = body;
  body.appendChild = function() {};
  doc.createElement = function() {
    var t = new EventTarget();
    t.style = {}; t.value = ''; t.selectionEnd = 0;
    t.setAttribute = function() {};
    t.focus = function() { T.taFocus++; };
    t.blur = function() { T.taBlur++; };
    T.ta = t;
    return t;
  };
  win.devicePixelRatio = 1;
  T.opened = []; T.blockPopups = true;
  win.open = function(url) { if (T.blockPopups && !T.inGesture) return null; T.opened.push(url); return {}; };
  // a keydown inside a user gesture (window.open allowed while it is dispatched)
  T.gestureKey = function() { T.inGesture = true; try { T.k(1, 'x', 'KeyX', 88, 0, 0); T.k(0, 'x', 'KeyX', 88, 0, 0); } finally { T.inGesture = false; } };
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.SWG_IME = true;
  globalThis.SWG_IME_CANDIDATE_ACTION = function(action, value) { T.candidateActions.push([action, value]); };
  var kb = { lock: function() { T.locks++; return Promise.resolve(); }, unlock: function() { T.unlocks++; } };
  var cb = { writeText: function(s) { T.written = s; return Promise.resolve(); } };
  Object.defineProperty(globalThis.navigator, 'keyboard', { value: kb, configurable: true });
  Object.defineProperty(globalThis.navigator, 'clipboard', { value: cb, configurable: true });

  // mods: 1 ctrl, 2 shift, 4 alt, 8 meta; returns 1 when the default was prevented
  T.k = function(down, key, code, keyCode, mods, repeat) {
    mods = mods | 0;
    var e = ev(down ? 'keydown' : 'keyup', { key: key, code: code, keyCode: keyCode, ctrlKey: (mods & 1) !== 0,
      shiftKey: (mods & 2) !== 0, altKey: (mods & 4) !== 0, metaKey: (mods & 8) !== 0, repeat: !!repeat, isComposing: false });
    win.dispatchEvent(e);
    return e.defaultPrevented ? 1 : 0;
  };
  T.paste = function(text) { doc.dispatchEvent(ev('paste', { clipboardData: { getData: function() { return text; } } })); };
  T.lock = function(on) { doc.pointerLockElement = on ? canvas : null; };
  T.move = function(dx, dy) { doc.dispatchEvent(ev('mousemove', { movementX: dx, movementY: dy, clientX: 0, clientY: 0 })); };
  // unlocked pointer at canvas CSS (x, y); focus/blur of the page
  T.at = function(x, y) { doc.dispatchEvent(ev('mousemove', { movementX: 0, movementY: 0, clientX: x, clientY: y })); };
  T.fg = function(on) { doc.hasFocus = function() { return !!on; }; win.dispatchEvent(new Event(on ? 'focus' : 'blur')); };
  T.unload = function() { var e = ev('beforeunload', {}); win.dispatchEvent(e); return e.defaultPrevented ? 1 : 0; };
  T.comp = function(type, data) { var t = T.ta; t.selectionEnd = data.length; t.dispatchEvent(ev(type, { data: data })); };
  // test strings (kept out of the C source)
  T.s = {
    cafe: 'café €中', paste: 'x\nyü', ni: 'に', nihon: '日本',
    cands: ['日本', '二本', 'ニホン']
  };
})();
