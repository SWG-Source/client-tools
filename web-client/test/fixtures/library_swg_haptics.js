// ======================================================================
//
// library_swg_haptics.js  (Emscripten --js-library; Layer B haptics bridge)
//
// Forwards XInputHaptics (nextgen/GameFeelNextGen/XInputHaptics.cpp) motor
// updates to the host page / Layer A gamepad haptics backend:
//
//   Module.SWGHAPTICS = {
//     rumble(index, weakMag, strongMag, durationMs) { ... return 1 | 0; }
//   };
//
// If Module.SWGHAPTICS (or its rumble function) is unbound, swg_haptics_rumble
// is a safe no-op returning 0 so XInputHaptics stays disconnected and applies
// its 2.0 s reconnect backoff.
//
// Parameter contract (matching W4-15 Section 2.4 / dual-rumble):
//   index      : controller slot in [0, 3]
//   weakMag    : high-frequency (right) motor magnitude clamped to [0.0, 1.0]
//   strongMag  : low-frequency  (left)  motor magnitude clamped to [0.0, 1.0]
//   durationMs : lease duration in milliseconds clamped to [0, 5000]
//                (0 stops immediately; forced to 0 when both motors are 0)
//
// Return value:
//   1 if Module.SWGHAPTICS.rumble accepted the call (or returned undefined),
//   0 if unbound, invalid index, rejected (falsy return), or threw.
//
// Link: --js-library library_swg_haptics.js
//
// Memory64 (-sMEMORY64=1): explicit __sig 'iiffi' (no pointers passed).
// Pthreads: __proxy 'sync' marshals worker calls to the browser main thread
// where Module.SWGHAPTICS and navigator.getGamepads() live.
//
// ======================================================================

addToLibrary({
  swg_haptics_rumble__proxy: 'sync',
  swg_haptics_rumble__sig: 'iiffi',
  swg_haptics_rumble: function(index, weakMag, strongMag, durationMs) {
    var api = (typeof Module !== 'undefined' && Module) ? Module.SWGHAPTICS : undefined;
    if (!api || typeof api.rumble !== 'function') return 0;

    var idx = (typeof index === 'number' && Number.isFinite(index)) ? (index | 0) : -1;
    if (idx < 0 || idx > 3) return 0;

    var weak = (typeof weakMag === 'number' && Number.isFinite(weakMag))
      ? (weakMag < 0 ? 0 : (weakMag > 1 ? 1 : weakMag))
      : 0;
    var strong = (typeof strongMag === 'number' && Number.isFinite(strongMag))
      ? (strongMag < 0 ? 0 : (strongMag > 1 ? 1 : strongMag))
      : 0;

    var dur = (typeof durationMs === 'number' && Number.isFinite(durationMs))
      ? Math.max(0, Math.min(5000, durationMs | 0))
      : 0;
    if (weak === 0 && strong === 0) dur = 0;

    try {
      var res = api.rumble(idx, weak, strong, dur);
      return (res && typeof res === 'object' && 'ok' in res)
        ? (res.ok ? 1 : 0)
        : (res === undefined ? 1 : (res ? 1 : 0));
    } catch (_) {
      return 0;
    }
  },
});
