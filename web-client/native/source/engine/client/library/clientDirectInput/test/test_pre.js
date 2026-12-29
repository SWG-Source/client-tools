// Minimal DOM for node: just what library_swg_dinput.js touches. Events are
// plain Event objects with the KeyboardEvent/MouseEvent/WheelEvent fields set.
(function() {
  if (typeof globalThis.document != 'undefined') return;
  var focused = false;
  var win = new EventTarget();
  var doc = new EventTarget();
  var canvas = new EventTarget();
  canvas.width = 800; canvas.height = 600;
  canvas.getBoundingClientRect = function() { return { left: 10, top: 20, width: 400, height: 300 }; };
  canvas.lockRequests = 0;
  canvas.requestPointerLock = function() { canvas.lockRequests++; return undefined; /* refused silently (no user activation) */ };
  doc.hasFocus = function() { return focused; };
  doc.visibilityState = 'visible';
  doc.pointerLockElement = null;
  doc.querySelector = function(sel) { return sel === '#canvas' ? canvas : null; };
  globalThis.window = win;
  globalThis.document = doc;

  function ev(type, props) {
    var e = new Event(type, { cancelable: true });
    for (var k in props) Object.defineProperty(e, k, { value: props[k] });
    return e;
  }
  globalThis.swgTest = {
    canvas: canvas,
    key: function(code, down, repeat, t) { win.dispatchEvent(ev(down ? 'keydown' : 'keyup', { code: code, repeat: !!repeat, timeStamp: t })); },
    move: function(dx, dy, t, clientX, clientY) { doc.dispatchEvent(ev('mousemove', { movementX: dx, movementY: dy, timeStamp: t, clientX: clientX || 0, clientY: clientY || 0 })); },
    button: function(b, down, t) { (down ? canvas : doc).dispatchEvent(ev(down ? 'mousedown' : 'mouseup', { button: b, timeStamp: t, clientX: 10, clientY: 20 })); },
    wheel: function(props, t) { props.timeStamp = t; var e = ev('wheel', props); canvas.dispatchEvent(e); return e.defaultPrevented; },
    focus: function(f) { focused = !!f; win.dispatchEvent(ev(f ? 'focus' : 'blur', {})); },
    lock: function(on) { doc.pointerLockElement = on ? canvas : null; }
  };
})();
