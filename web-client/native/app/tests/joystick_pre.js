// joystick_test page side (node): a mocked navigator.getGamepads with Gamepad API objects the test edits, and
// no automatic polling (the test calls SWGDI.pollPads() itself, as the animation-frame poller would).
globalThis.SWG_GAMEPAD_POLL = 0;
(function() {
  if (typeof globalThis.swgPad != 'undefined') return;
  var list = [null, null, null, null];
  function getGamepads() { return list.slice(); }
  try { navigator.getGamepads = getGamepads; } catch (err) {}
  if (typeof navigator == 'undefined' || navigator.getGamepads !== getGamepads)
    Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: getGamepads }, configurable: true, writable: true });
  function buttons(n) { var b = []; for (var i = 0; i < n; i++) b.push({ pressed: false, touched: false, value: 0 }); return b; }
  function axes(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }
  globalThis.swgPad = {
    list: list,
    t: 1000,
    // Chromium's id form for an Xbox 360 pad on the standard mapping (17 buttons, 4 axes)
    xbox: function(i) {
      list[i] = { id: 'Xbox 360 Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: i, connected: true,
                  mapping: 'standard', timestamp: swgPad.t, axes: axes(4), buttons: buttons(17) };
    },
    // Gecko's id form for an unmapped HID stick
    generic: function(i, na, nb) {
      list[i] = { id: '044f-b10a-T.16000M', index: i, connected: true, mapping: '', timestamp: swgPad.t,
                  axes: axes(na), buttons: buttons(nb) };
    },
    unplug: function(i) { list[i] = null; },
    axis: function(i, a, v) { list[i].axes[a] = v; },
    press: function(i, b, down) { list[i].buttons[b].pressed = !!down; list[i].buttons[b].value = down ? 1 : 0; },
    value: function(i, b, v) { list[i].buttons[b].value = v; list[i].buttons[b].pressed = v > 0.5; },
    // one report: new timestamp, then the page's poll
    poll: function(t) { swgPad.t = t; for (var i = 0; i < list.length; i++) if (list[i]) list[i].timestamp = t; SWGDI.pollPads(); }
  };
})();
