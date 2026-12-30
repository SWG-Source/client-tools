// library_swg_frame.js (PERF-LOOP): lets the browser show the picture the game just finished.
//
// A browser shows a worker's OffscreenCanvas only when that worker returns to its event loop. The game
// thread sits in Game::run's endless loop and never returns. swg_frame_yield(), called once at the end of
// present(), suspends the whole wasm stack (JSPI), lets the event loop run, and resumes in the same place.
//
//   int swg_frame_can_wait(void)  1 = this browser can suspend; 0 = use the readback present.
//   int swg_frame_yield(void)      1 = suspended and resumed; 0 = did not (same reason, or called while suspended);
//                                  2 = suspended, but this browser has never sent a refresh although the page is
//                                  visible. That is what a canvas hidden by the page's style looks like.
//   int swg_frame_nap(void)        about 1 ms in the event loop, no refresh. Markers of finished work on the card
//                                  only change there. 1 = suspended and resumed; 0 = did not.
//                                  Hidden page: the same, about 4 ms, without a timer (HIDDEN-01).
//
// The wait ends at the next display refresh, as native's default D3DPRESENT_INTERVAL_ONE does. A single
// trip through the event loop is not enough: the last picture before a long load then stays unseen
// (logs/perf-fanout/loop/out/spec2.log). The refresh is asked for before the frame is made, so a frame that just misses
// one continues at once and doesn't wait for another.
//
// A hidden tab can stop getting refreshes. A visible but unfocused window can still get them.
// In either case the renderer may omit scene draws. Keep network, sound and input alive with the
// same interruptible 60 Hz ceiling and event-loop turn, without subscribing to background refreshes.
//
// Only one suspended call can exist. While it is suspended nothing calls into the game: this thread's event
// loop has the refresh, the wake-up and Emscripten's mailbox (work that PeekMessage also runs).
addToLibrary({
  $SWGFRAME__deps: ['malloc'],
  $SWGFRAME: {
    asked: false,   // a refresh has been asked for and has not come
    refresh: 0,     // worker RAF handle, so resume need not wait for a suspended callback
    got: null,      // resolves the wait for it
    away: false,    // refreshes have stopped
    seen: false,    // a refresh has come at least once
    busy: false,
    watching: false,
    timer: 0, since: 0,   // the watchdog's timer; when the present wait began
    quiet: false, spot: 0,   // [Direct3d9] quietFrameWait; its shared word, always 0
    late: 0, naps: 0,   // short timers: how many in a row were coarse, and how many naps there were
    last: 0,        // when the previous wait ended
    word: 0,        // 1 when hidden or unfocused. The same word wakes both wait paths.
    parked: false,  // prior wait used the background clock rather than the display
    port: null, back: null,
    stats: { waits: 0, away: 0, timeouts: 0 },

    ask() {
      if (SWGFRAME.asked) return;
      SWGFRAME.asked = true;
      SWGFRAME.refresh = requestAnimationFrame(() => {
        SWGFRAME.asked = SWGFRAME.away = false; SWGFRAME.seen = true;
        // Ask again at once, before this refresh event ends: the browser then stays subscribed to refreshes.
        if (SWGFRAME.got) SWGFRAME.ask();
        SWGFRAME.wake();
      });
    },
    wake() { var g = SWGFRAME.got; SWGFRAME.got = null; if (g) g(); },
    // Every browser object of a frame stays until a garbage collection finds it, and that collection stops the game for
    // some milliseconds. So the watchdog is one timer that is set again when it runs out (one per second, not one per
    // frame), and with quietFrameWait trip and nap use Atomics.waitAsync, which leaves nothing in the browser.
    guard(ms) {
      SWGFRAME.timer = setTimeout(() => {
        SWGFRAME.timer = 0;
        if (!SWGFRAME.got) return;   // the game is at work; the next wait sets it again
        var rest = SWGFRAME.since + 1000 - performance.now();
        if (rest > 0) return SWGFRAME.guard(Math.ceil(rest));
        ++SWGFRAME.stats.timeouts; SWGFRAME.away = true; SWGFRAME.wake();
      }, ms);
    },
    // Resolves in a task of its own: at once (ms 0) or after ms.
    still(ms) {
      if (!SWGFRAME.spot) { SWGFRAME.spot = Number(_malloc({{{ to64('4') }}})); Atomics.store(HEAP32, SWGFRAME.spot / 4, 0); }
      var w = ms ? Atomics.waitAsync(HEAP32, SWGFRAME.spot / 4, 0, ms) : Atomics.waitAsync(HEAP32, SWGFRAME.spot / 4, 0);
      if (!ms) Atomics.notify(HEAP32, SWGFRAME.spot / 4);
      return w.value;
    },
    trip() {
      if (SWGFRAME.quiet) return SWGFRAME.still(0);
      if (!SWGFRAME.port) {
        var c = new MessageChannel();
        c.port1.onmessage = () => { var b = SWGFRAME.back; SWGFRAME.back = null; if (b) b(); };
        SWGFRAME.port = c.port2;
      }
      return new Promise((r) => { SWGFRAME.back = r; SWGFRAME.port.postMessage(0); });
    },
    hidden() { return SWGFRAME.word != 0 && Atomics.load(HEAP32, SWGFRAME.word / 4) != 0; },
    // The page went hidden while we wait: stop waiting for a refresh.
    watch() {
      if (typeof Atomics.waitAsync != 'function') return;   // the timer below covers it
      var w = Atomics.waitAsync(HEAP32, SWGFRAME.word / 4, 0);
      var gone = () => {
        SWGFRAME.watching = false;
        // A tab can regain focus before a queued notification reaches the worker. Keep waiting
        // for a real refresh in that case. Waking early can falsely fail the first display probe.
        if (!SWGFRAME.hidden()) {
          if (SWGFRAME.got) SWGFRAME.watch();
          return;
        }
        SWGFRAME.away = true;
        SWGFRAME.wake();
      };
      SWGFRAME.watching = w.async;
      if (w.async) w.value.then(gone);
      else { SWGFRAME.away = true; SWGFRAME.wake(); }
    },
    start() {
      SWGFRAME.word = Number(_malloc({{{ to64('4') }}}));
      Atomics.store(HEAP32, SWGFRAME.word / 4, 0);
      _swg_frame_js_visibility({{{ to64('SWGFRAME.word') }}});
    },
    async wait() {
      if (!SWGFRAME.word) SWGFRAME.start();
      ++SWGFRAME.stats.waits;
      var background = SWGFRAME.hidden();
      if (background) {
        SWGFRAME.away = true;
        if (SWGFRAME.asked && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(SWGFRAME.refresh);
          SWGFRAME.asked = false;
        }
      } else {
        // A real background interval must not look like a display that stopped responding.
        if (SWGFRAME.parked) SWGFRAME.away = false;
        SWGFRAME.ask();
      }
      if (!SWGFRAME.away) {
        await new Promise((r) => {
          SWGFRAME.got = r;
          if (!SWGFRAME.watching) SWGFRAME.watch();
          if (SWGFRAME.away) return SWGFRAME.wake();
          // Last resort: no refresh and no word from the page (for example a display that is switched off).
          SWGFRAME.since = performance.now();
          if (!SWGFRAME.timer) SWGFRAME.guard(1000);
        });
      }
      if (SWGFRAME.away) {
        ++SWGFRAME.stats.away;
        // No timer here: browsers slow timers down in hidden pages. Blocking is what native's Present does,
        // and a change of the word (page shown) ends it early.
        var rest = SWGFRAME.last + 1000 / 60 - performance.now();
        var i = SWGFRAME.word / 4, state = Atomics.load(HEAP32, i);
        if (state) background = true;  // lost focus while waiting for refresh
        if (rest > 0 && (!background || state)) Atomics.wait(HEAP32, i, state, rest);
      }
      // Resume in a task of its own: inside the refresh event the browser would count the whole next
      // frame as part of that refresh and hold back the following one.
      await SWGFRAME.trip();
      SWGFRAME.last = performance.now();
      SWGFRAME.parked = background;
      return SWGFRAME.seen || background || SWGFRAME.hidden() ? 1 : 2;
    },
    // HIDDEN-01: a look at the markers while the page is hidden. The limit on unfinished pictures must hold there too:
    // nothing else slows the game down to what the card can do, and every picture too many keeps its memory. Timers
    // are stretched in a hidden page (up to a second), so block a little, as wait() does, then one trip through the event
    // loop. Showing the page ends the block. If the browser slows the trip down as well, the game only gets slower.
    async rest() {
      var i = SWGFRAME.word / 4;
      Atomics.wait(HEAP32, i, 1, 4);
      await SWGFRAME.trip();
      return 1;
    },
    // Runs a wait with the thread kept alive; only one can exist.
    suspend(start) {
      if (SWGFRAME.busy) { err('[frame] the game is already suspended'); return 0; }
      SWGFRAME.busy = true;
      {{{ runtimeKeepalivePush() }}}   // the thread must outlive events handled while the game is suspended
      return start().finally(() => { {{{ runtimeKeepalivePop() }}} SWGFRAME.busy = false; });
    },
  },

  // Page side. Window events avoid pausing on an ordinary focus transfer between DOM controls.
  swg_frame_js_visibility__proxy: 'async',
  swg_frame_js_visibility__sig: 'vp',
  swg_frame_js_visibility: (word) => {
    var i = Number(word) / 4;
    var blurred = false, parked = false;
    // A same-origin shared session inherits its parent's visibility even while another game
    // covers it. Only the dedicated host's embedded client uses the panel selection signals.
    var panel = typeof Module !== 'undefined' && Module['SWG_SHARED_GPU'] &&
      typeof window !== 'undefined' && window.frameElement;
    var tell = () => {
      // Registration may follow the first worker wait. Wake only on a real transition.
      var covered = panel && (panel.inert || panel.getAttribute('aria-hidden') === 'true');
      var pause = parked || covered || blurred || document.visibilityState === 'hidden' ? 1 : 0;
      if (Atomics.exchange(HEAP32, i, pause) !== pause) Atomics.notify(HEAP32, i);
    };
    var sample = () => {
      if (typeof document.hasFocus === 'function') blurred = !document.hasFocus();
      tell();
    };
    document.addEventListener('visibilitychange', sample);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      var observer = panel && typeof MutationObserver === 'function' && new MutationObserver(sample);
      var observe = () => {
        if (observer) observer.observe(panel, { attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
      };
      observe();
      window.addEventListener('blur', () => { blurred = true; tell(); });
      window.addEventListener('focus', () => { blurred = false; if (panel) sample(); else tell(); });
      window.addEventListener('pagehide', () => { parked = true; if (observer) observer.disconnect(); tell(); });
      window.addEventListener('pageshow', () => { parked = false; observe(); sample(); });
    }
    sample();
  },

  // HIDDEN-05: browsers run the timers of a hidden page as rarely as once a minute, but messages at once. So while the page is
  // hidden the game thread sends this about four times a second, and page work that keeps its own time runs then as well:
  //   (Module['swgPageTick'] = Module['swgPageTick'] || []).push(job)   job looks itself whether something is due.
  swg_frame_js_tick__proxy: 'async',
  swg_frame_js_tick__sig: 'v',
  swg_frame_js_tick: () => {
    for (var job of Module['swgPageTick'] || []) { try { job(); } catch (e) { err('[frame] page tick: ' + e); } }
  },

  swg_frame_js_can_wait__sig: 'i',
  swg_frame_js_can_wait: () => (!WebAssembly.swgNoJspi && ENVIRONMENT_IS_PTHREAD && typeof requestAnimationFrame == 'function') ? 1 : 0,

  swg_frame_js_yield__deps: ['$SWGFRAME', 'swg_frame_js_can_wait', 'swg_frame_js_visibility'],
  swg_frame_js_yield__sig: 'i',
  swg_frame_js_yield__async: true,
  swg_frame_js_yield: () => {
    if (!_swg_frame_js_can_wait()) return 0;
    return SWGFRAME.suspend(() => SWGFRAME.wait());
  },

  swg_frame_js_quiet__deps: ['$SWGFRAME'],
  swg_frame_js_quiet__sig: 'vi',
  swg_frame_js_quiet: (on) => { SWGFRAME.quiet = on != 0 && typeof Atomics.waitAsync == 'function'; },

  // The first question starts the page's reports, so that browsers without the pause (they never call wait) get them too.
  swg_frame_js_hidden__deps: ['$SWGFRAME', 'swg_frame_js_visibility'],
  swg_frame_js_hidden__sig: 'i',
  swg_frame_js_hidden: () => {
    if (!SWGFRAME.word && ENVIRONMENT_IS_PTHREAD) SWGFRAME.start();
    return SWGFRAME.hidden() ? 1 : 0;
  },

  // HIDDEN-04: the game thread sleeps up to ms while the page is hidden. Showing the page ends it. Needs no suspending.
  swg_frame_js_hold__deps: ['$SWGFRAME'],
  swg_frame_js_hold__sig: 'vd',
  swg_frame_js_hold: (ms) => { if (SWGFRAME.word) Atomics.wait(HEAP32, SWGFRAME.word / 4, 1, ms); },

  swg_frame_js_nap__deps: ['$SWGFRAME', 'swg_frame_js_can_wait'],
  swg_frame_js_nap__sig: 'i',
  swg_frame_js_nap__async: true,
  swg_frame_js_nap: () => {
    if (!_swg_frame_js_can_wait()) return 0;
    if (SWGFRAME.hidden()) return SWGFRAME.suspend(() => SWGFRAME.rest());
    // A clock with 15.6 ms ticks (Windows, no finer one asked for) turns 1 ms into one tick. After two such naps in a
    // row look through the event loop without a timer instead; try the timer again on every 256th nap.
    ++SWGFRAME.naps;
    if (SWGFRAME.late >= 2 && SWGFRAME.naps % 256) return SWGFRAME.suspend(() => SWGFRAME.trip().then(() => 1));
    var t = performance.now();
    if (SWGFRAME.quiet) return SWGFRAME.suspend(() => SWGFRAME.still(1).then(() => { SWGFRAME.late = performance.now() - t > 8 ? SWGFRAME.late + 1 : 0; return 1; }));
    return SWGFRAME.suspend(() => new Promise((r) => {
      setTimeout(() => { SWGFRAME.late = performance.now() - t > 8 ? SWGFRAME.late + 1 : 0; r(1); }, 1);
    }));
  },
});
