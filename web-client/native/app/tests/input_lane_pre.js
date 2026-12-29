// input_lane_pre.js: fake DOM for input_lane_test (node). A superset of
// clientDirectInput/test/test_pre.js: requestPointerLock records its options and, while swgTest.grant is set,
// grants the lock at once (as a browser does inside a user gesture); exitPointerLock is counted; mouse events
// report defaultPrevented so the default-action rows (INP-08) can be checked.
(function() {
  if (typeof globalThis.document != 'undefined') return;
  var focused = false;
  var win = new EventTarget();
  var doc = new EventTarget();
  var canvas = new EventTarget();
  canvas.width = 800; canvas.height = 600;
  canvas.getBoundingClientRect = function() { return { left: 10, top: 20, width: 400, height: 300 }; };
  canvas.lockRequests = 0; canvas.lockUnadjusted = 0; doc.exits = 0;
  canvas.requestPointerLock = function(opts) {
    canvas.lockRequests++;
    if (globalThis.swgTest.reject) return Promise.reject(new Error('NotAllowedError'));
    if (opts && opts.unadjustedMovement) canvas.lockUnadjusted++;
    if (globalThis.swgTest.grant) { doc.pointerLockElement = canvas; doc.dispatchEvent(new Event('pointerlockchange')); }
    return undefined;
  };
  canvas.fsRequests = 0; doc.fullscreenElement = null;
  canvas.requestFullscreen = function() {
    canvas.fsRequests++;
    if (globalThis.swgTest.fsRefuse) return Promise.reject(new Error('fullscreen refused'));
    doc.fullscreenElement = canvas; doc.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve();
  };
  doc.exitFullscreen = function() {   // as Chromium: the pointer lock ends with it
    if (doc.pointerLockElement) { doc.pointerLockElement = null; doc.dispatchEvent(new Event('pointerlockchange')); }
    doc.fullscreenElement = null; doc.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve();
  };
  doc.exitPointerLock = function() { doc.exits++; doc.pointerLockElement = null; doc.dispatchEvent(new Event('pointerlockchange')); };
  doc.hasFocus = function() { return focused; };
  doc.visibilityState = 'visible';
  doc.pointerLockElement = null;
  doc.querySelector = function(sel) { return sel === '#canvas' ? canvas : null; };
  // elements for the in-page message box; showModal puts a dialog on top, as the browser's top layer does
  doc.body = new EventTarget(); doc.body.kids = []; doc.top = [];
  doc.body.appendChild = function(e) { doc.body.kids.push(e); };
  doc.body.removeChild = function(e) { doc.body.kids.splice(doc.body.kids.indexOf(e), 1); };
  doc.createElement = function(tag) {
    var e = new EventTarget(); e.tagName = tag.toUpperCase(); e.style = {}; e.kids = [];
    e.appendChild = function(k) { e.kids.push(k); }; e.setAttribute = function() {};
    e.focus = function() { doc.activeElement = e; }; e.blur = function() {};
    if (tag === 'dialog') {
      e.open = false;
      e.showModal = function() { if (e.open) throw new Error('open'); e.open = true; doc.top.push(e); };
      e.close = function() { e.open = false; doc.top = doc.top.filter(function(x) { return x !== e; }); };
    }
    return e;
  };
  // navigator: clipboard (writeText refused while swgTest.activation is false, as without a user gesture) and
  // permissions (clipboard-read state from swgTest.readPerm)
  var nav = {
    clipboard: {
      writeText: function(t) {
        swgTest.writes++;
        if (!swgTest.activation) return Promise.reject(new Error('NotAllowedError'));
        swgTest.os = t; return Promise.resolve();
      },
      readText: function() { swgTest.reads++; return swgTest.readPerm === 'granted' ? Promise.resolve(swgTest.os) : Promise.reject(new Error('NotAllowedError')); }
    },
    getGamepads: function() { return []; },
    keyboard: { lock: function() { swgTest.kbLocks++; return Promise.resolve(); }, unlock: function() {}, getLayoutMap: function() { return Promise.resolve(new Map(swgTest.layout)); } },
    permissions: { query: function(d) { return Promise.resolve({ state: d && d.name === 'clipboard-read' ? swgTest.readPerm : 'prompt' }); } }
  };
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  // requestAnimationFrame: callbacks are held until swgTest.runRaf() (INP-34 counts reschedules)
  var rafQueue = [];
  globalThis.requestAnimationFrame = function(cb) { swgTest.rafScheduled++; rafQueue.push(cb); return rafQueue.length; };
  globalThis.window = win;
  globalThis.document = doc;

  function ev(type, props) {
    var e = new Event(type, { cancelable: true });
    for (var k in props) Object.defineProperty(e, k, { value: props[k] });
    return e;
  }
  globalThis.swgTest = {
    canvas: canvas, doc: doc, grant: false, reject: false, fsRefuse: false, kbLocks: 0, activation: false, os: '', writes: 0, reads: 0, readPerm: 'prompt', rafScheduled: 0,
    runRaf: function() { var q = rafQueue; rafQueue = []; q.forEach(function(cb) { cb(performance.now()); }); },
    keyp: function(code, keyCode, down) { var e = ev(down ? 'keydown' : 'keyup', { code: code, keyCode: keyCode, key: '', repeat: false, timeStamp: 1 }); win.dispatchEvent(e); return e.defaultPrevented ? 1 : 0; },
    wheel: function(props) { var e = ev('wheel', props); canvas.dispatchEvent(e); return e.defaultPrevented ? 1 : 0; }, layout: [['KeyQ', 'q'], ['KeyW', 'w']],
    key: function(code, down, repeat, t) { win.dispatchEvent(ev(down ? 'keydown' : 'keyup', { code: code, repeat: !!repeat, timeStamp: t })); },
    azerty: function() { this.layout = [['KeyQ', 'a'], ['KeyW', 'z'], ['BracketLeft', '^']]; },
    keyk: function(code, keyCode, key, down, shift) { var e = ev(down ? 'keydown' : 'keyup', { code: code, keyCode: keyCode, key: key, shiftKey: !!shift, repeat: false, timeStamp: 1 }); win.dispatchEvent(e); return e.defaultPrevented ? 1 : 0; },
    movef: function(dx, dy, t) { doc.dispatchEvent(ev('mousemove', { movementX: dx, movementY: dy, timeStamp: t, clientX: 0, clientY: 0 })); },
    move: function(dx, dy, t, clientX, clientY) { doc.dispatchEvent(ev('mousemove', { movementX: dx, movementY: dy, timeStamp: t, clientX: clientX || 0, clientY: clientY || 0 })); },
    button: function(b, down, t) { var e = ev(down ? 'mousedown' : 'mouseup', { button: b, timeStamp: t, clientX: 110, clientY: 70 }); (down ? canvas : doc).dispatchEvent(e); return e.defaultPrevented ? 1 : 0; },
    focus: function(f) { focused = !!f; win.dispatchEvent(ev(f ? 'focus' : 'blur', {})); },
    lock: function(on) { doc.pointerLockElement = on ? canvas : null; doc.dispatchEvent(new Event('pointerlockchange')); }
  };
})();
