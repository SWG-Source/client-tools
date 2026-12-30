// swg_frame_pre.js (PERF-LOOP): browsers without JSPI (Chrome < 137, Firefox < 153, Safari < 27).
// The client is linked with -sJSPI, whose start-up code needs these two names. Without real JSPI they
// become plain pass-throughs: the game thread then never suspends, exactly as before JSPI, and
// swg_frame_can_wait() returns 0 so that the renderer keeps the readback present.
if (typeof WebAssembly.Suspending != 'function' || typeof WebAssembly.promising != 'function') {
  WebAssembly.swgNoJspi = true;
  WebAssembly.Suspending = function(f) { return f; };
  WebAssembly.promising = function(f) { return async function(...a) { return f(...a); }; };
}
