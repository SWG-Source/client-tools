// ======================================================================
//
// library_swg_winsock.js  (Emscripten --js-library; owner: shared-libs worker)
//
// WebSocket side of the wasm Winsock datagram sockets (WasmWinsock.cpp).
// One WebSocket per socket to the gateway's UDP relay
// (swg-web-client-live lib/udp-relay.js, path /udp). Binary frames, both
// directions: IPv4 (4 bytes) + port (uint16 big-endian) + payload; outgoing
// frames name the destination, incoming frames the source.
//
// Runs on the network thread (NET-07/08): by default a dedicated pthread (its own Web
// Worker) parked in its event loop, so receive latency does not follow the browser
// main thread's load and sends are not held by its timers (background tabs throttle
// main-thread timers to 1 s); SWG_UDP_WORKER = false keeps the browser main thread.
// socket()/closesocket() reach it through the proxying queue (order preserved).
// sendto() does not proxy: it appends the frame to one shared outgoing ring
// (WasmWinsock.cpp OutQueue) and notifies `wake`; this side waits with
// Atomics.waitAsync and drains it, so no datagram makes the network thread enter
// malloc/free or the proxy queue. Received datagrams are written straight into the
// socket's lock-free ring in shared memory (swg_winsock_web_reserve / _commit).
//
// Send buffer (NET-09): a frame leaves the ring only when its WebSocket can take it
// (bufferedAmount, or the pre-open hold, under maxBuffered). Otherwise the ring keeps
// it and fills, and sendto fails WSAEWOULDBLOCK (or waits, if blocking) as a full
// native socket buffer does; nothing that sendto accepted is dropped silently.
//
// Page configuration (Module or global):
//   SWG_UDP_RELAY_URL   relay URL (default ws[s]://<page host>/udp; the
//                       relay accepts only the page origin http://127.0.0.1:<port>)
//   SWG_UDP_WEBSOCKET   optional factory function(url) -> WebSocket (tests). A page-defined factory exists only
//                       on the browser main thread, so it keeps the sockets there unless SWG_UDP_WORKER is true
//                       (then the factory must also exist in the Worker, e.g. from a --pre-js).
//   SWG_UDP_WORKER      false: run the relay WebSockets on the browser main thread instead of the network
//                       Worker (NET-07/08). Read on the browser main thread at the first WSAStartup.
//   SWG_UDP_RESOLVE     optional function(hostName) -> Promise<string | string[] | null>: resolves a host name
//                       the client looks up (gethostbyname, NET-02) to dotted IPv4, normally through the
//                       gateway (a page has no DNS); the relay's destination allow-list still applies to
//                       the answer. Absent, or answering null/garbage/throwing: WSAHOST_NOT_FOUND.
//   SWG_UDP_ALLOW       optional array (or comma list) of dotted IPv4 addresses / CIDR blocks the page's relay
//                       also relays (NET-01: the deployment's own login and game servers). Read once at the
//                       first WSAStartup; sendto to them no longer fails WSAENETUNREACH. Loopback and RFC 1918
//                       are always allowed. The relay keeps its own allow-list; this only mirrors it.
//   SWG_UDP_RESUME      true: on every (re)open, first send a control frame to 0.0.0.0:0 with payload
//                       "SWG-RESUME/1 <32 hex>" naming this socket (same id on every reopen), so a relay that
//                       keeps the UDP port for a grace period can reattach it (NET-03 relay contract,
//                       COLLABORATION.md). Today's relay drops port-0 frames, so this is off by default.
//
// Reconnect (NET-03): a native UDP socket has no transport that can drop. When the relay WebSocket closes or
// fails (gateway restart, proxy hiccup) the socket stays usable: the shim reports N_CONNECTING, holds outgoing
// datagrams as before the first open (up to maxBuffered), and reopens with exponential backoff (100 ms doubling
// to 8 s, reset on open) until closesocket(). Only a relay URL that cannot be created at all fails the socket.
//
// Memory64 (wasm64, -sMEMORY64=1): every function called from C has a __sig, so
// 'p' (pointer) arguments arrive as Numbers in both builds. Calls from JS into C
// exports convert with to64/from64Expr (BigInt pointer/int64 values on wasm64;
// no-ops on wasm32).
//
// ======================================================================

var LibrarySwgWinsock = {
  $SWGWS: {
    socks: {},
    opened: {},      // slot -> last generation whose open ran here (generations only grow)
    out: 0,          // OutQueue block address (0 until the first socket exists)
    pumping: false,
    // Frames sent before the WebSocket opens are held (UDP sendto succeeds at once
    // on Windows); after it opens, a frame waits in the outgoing ring while the
    // WebSocket already buffers more than this (NET-09: the ring is the send buffer).
    maxBuffered: 4 * 1024 * 1024,
    stalled: false,  // the oldest frame waits for its WebSocket to drain: poll again soon
    cfg: null,       // NetConfig copy on the network Worker (page settings live on the main thread)

    i32: function() { return typeof wasmMemory !== 'undefined' ? new Int32Array(wasmMemory.buffer) : HEAP32; },
    u32: function() { return typeof wasmMemory !== 'undefined' ? new Uint32Array(wasmMemory.buffer) : HEAPU32; },
    u8: function() { return typeof wasmMemory !== 'undefined' ? new Uint8Array(wasmMemory.buffer) : HEAPU8; },
    readUTF8: function(ptr, maxBytes) {
      if (typeof wasmMemory === 'undefined') return UTF8ToString(ptr);
      var u8 = new Uint8Array(wasmMemory.buffer, ptr, maxBytes);
      var end = 0;
      while (end < maxBytes && u8[end] !== 0) end++;
      return new TextDecoder('utf-8').decode(u8.slice(0, end));
    },
    writeUTF8: function(str, ptr, maxBytes) {
      if (typeof wasmMemory === 'undefined') { stringToUTF8(str, ptr, maxBytes); return; }
      if (!(maxBytes > 0)) return;
      var u8 = new Uint8Array(wasmMemory.buffer, ptr, maxBytes);
      var out = 0, end = maxBytes - 1;
      for (var i = 0; i < str.length && out < end; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) {
          u8[out++] = c;
        } else if (c < 0x800) {
          if (out + 2 > end) break;
          u8[out++] = 0xc0 | (c >> 6);
          u8[out++] = 0x80 | (c & 0x3f);
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
          var c2 = str.charCodeAt(i + 1);
          if (c2 >= 0xdc00 && c2 <= 0xdfff) {
            if (out + 4 > end) break;
            var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
            u8[out++] = 0xf0 | (cp >> 18);
            u8[out++] = 0x80 | ((cp >> 12) & 0x3f);
            u8[out++] = 0x80 | ((cp >> 6) & 0x3f);
            u8[out++] = 0x80 | (cp & 0x3f);
            i++;
          } else {
            if (out + 3 > end) break;
            u8[out++] = 0xe0 | (0xfffd >> 12);
            u8[out++] = 0x80 | ((0xfffd >> 6) & 0x3f);
            u8[out++] = 0x80 | (0xfffd & 0x3f);
          }
        } else {
          if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
          if (out + 3 > end) break;
          u8[out++] = 0xe0 | (c >> 12);
          u8[out++] = 0x80 | ((c >> 6) & 0x3f);
          u8[out++] = 0x80 | (c & 0x3f);
        }
      }
      u8[out] = 0;
    },

    // NET-07/08: page settings the network Worker cannot read itself (copied at the first WSAStartup)
    worker: function() {
      if (SWGWS.cfg) return SWGWS.cfg;
      var p = {{{ from64Expr('_swg_winsock_web_config()') }}};
      var i32 = SWGWS.i32();
      SWGWS.cfg = { mode: i32[p / 4], resume: i32[p / 4 + 1] !== 0, url: SWGWS.readUTF8(p + 8, 2048) };
      return SWGWS.cfg;
    },

    config: function(name, dflt) {
      if (ENVIRONMENT_IS_PTHREAD && name !== 'SWG_UDP_WEBSOCKET') {
        var c = SWGWS.worker();   // network Worker: the main thread's settings
        if (name === 'SWG_UDP_RELAY_URL') return c.url || dflt;
        if (name === 'SWG_UDP_RESUME') return c.resume;
        return dflt;
      }
      if (typeof Module != 'undefined' && Module[name] !== undefined) return Module[name];
      if (typeof globalThis != 'undefined' && globalThis[name] !== undefined) return globalThis[name];
      return dflt;
    },

    // Outgoing ring consumer (see WasmWinsock.cpp OutQueue). Returns when the ring is empty or its oldest
    // record belongs to a socket whose open has not run here yet (the open drains again).
    drain: function() {
      var b = SWGWS.out;
      if (!b) { SWGWS.stalled = false; return; }
      var stalled = true;
      try {
        var u32 = SWGWS.u32(), i32 = SWGWS.i32(), h = b / 4;
        var cap = u32[h + 3], ring = b + 16;
        var head = Atomics.load(u32, h), tail = Atomics.load(u32, h + 1), from = tail;
        stalled = false;
        while (tail !== head) {
          u32 = SWGWS.u32(); i32 = SWGWS.i32();
          var pos = tail & (cap - 1), r = (ring + pos) / 4;
          var len = u32[r];
          if (len === 0xffffffff) { tail = (tail + (cap - pos)) >>> 0; Atomics.store(u32, h + 1, tail); continue; }
          var slot = i32[r + 1], gen = i32[r + 2];
          var s = SWGWS.socks[slot];
          if (!(SWGWS.opened[slot] >= gen)) break; // its open (and any earlier close) is still queued
          var start = ring + pos + 16;
          var live = s && s.gen === gen && !s.dead;
          if (live && !SWGWS.room(s, len)) { stalled = true; break; } // NET-09: the ring holds it
          if (live) {
            var fr = SWGWS.u8().slice(start, start + len);          // copy out of shared memory
            SWGWS.keepFarewell(s, fr);
            SWGWS.send(s, fr);
            u32 = SWGWS.u32(); i32 = SWGWS.i32();
          }
          tail = (tail + ((16 + len + 15) & ~15)) >>> 0;
          Atomics.store(u32, h + 1, tail);
          if (tail !== from && Atomics.load(u32, h) === tail) head = Atomics.load(u32, h); // pick up new frames
        }
        if (tail !== from) Atomics.notify(SWGWS.i32(), h + 1); // a blocking sendto may wait for room
      } catch (e) {
        stalled = true;
        throw e;
      } finally {
        SWGWS.stalled = stalled;
      }
    },

    pump: function() {
      if (SWGWS.pumping || !SWGWS.out) return;
      SWGWS.pumping = true;
      var step = function() {
        var idx = SWGWS.out / 4 + 2;
        var seen = Atomics.load(SWGWS.i32(), idx);   // read before draining: a later push changes it
        try { SWGWS.drain(); }
        catch (e) { SWGWS.stalled = true; console.error('swg winsock: outgoing queue', e); }   // RT-09-01: the next step still runs
        try {
          if (typeof Atomics.waitAsync == 'function') {
            var w = Atomics.waitAsync(SWGWS.i32(), idx, seen, SWGWS.stalled ? 5 : Infinity);
            if (w.async) w.value.then(step, function() { SWGWS.pumping = false; });
            else setTimeout(step, SWGWS.stalled ? 5 : 0);
          } else {
            setTimeout(step, 4);                  // no waitAsync: poll
          }
        } catch (e) {
          SWGWS.pumping = false;
        }
      };
      step();
    },

    // can socket s take a frame of `len` bytes now? (NET-09)
    room: function(s, len) {
      if (s.open) return s.ws.bufferedAmount + len <= SWGWS.maxBuffered || s.ws.bufferedAmount === 0;
      return s.pendingBytes + len <= SWGWS.maxBuffered || s.pendingBytes === 0;
    },

    // RT-09-01: a WebSocket send that throws loses that datagram only (UDP: a failed send is a lost
    // datagram); the frame still leaves the ring and the queue keeps draining.
    trySend: function(ws, frame) {
      try { ws.send(frame); return true; }
      catch (e) { SWGWS.sendErrors = (SWGWS.sendErrors | 0) + 1; return false; }
    },

    // NET-06: remember the latest "SWG-TERM/1" farewell per peer (empty = withdrawn), so a reopened
    // WebSocket can hand it to the relay again; the relay then knows the connection came back.
    keepFarewell: function(s, f) {
      if (f.length < 22 || f[4] !== 0 || f[5] !== 0 || f[0] | f[1] | f[2] | f[3] || f[6] !== 0x53 || f[10] !== 0x54) return;
      var tag = '';
      for (var i = 6; i < 16; i++) tag += String.fromCharCode(f[i]);
      if (tag !== 'SWG-TERM/1') return;
      var key = f[16] + '.' + f[17] + '.' + f[18] + '.' + f[19] + ':' + ((f[20] << 8) | f[21]);
      if (!s.farewells) s.farewells = new Map();
      if (f.length === 22) s.farewells.delete(key);
      else s.farewells.set(key, f);
    },

    // NET-11: datagrams held longer than this while a broken link was away are old news (places long left) and
    // must not reach the server in one burst. UdpLibrary itself sends again what needs an answer.
    staleMs: 1000,

    send: function(s, frame) {
      if (s.open) SWGWS.trySend(s.ws, frame);
      else { s.pending.push(frame); s.pendingBytes += frame.length; frame.heldAt = Date.now(); }
    },

    // The held frames that still matter. The first open keeps all of them; so does every relay control frame
    // (port 0) and a Terminate (0, 5), which UdpLibrary sends once only.
    fresh: function(s, reopened) {
      var list = s.pending;
      if (!reopened) return list;
      var limit = Date.now() - SWGWS.staleMs;
      var kept = list.filter(function(f) {
        return f.heldAt >= limit || (f[4] | f[5]) === 0 || (f.length > 7 && f[6] === 0 && f[7] === 5);
      });
      SWGWS.staleDropped = (SWGWS.staleDropped | 0) + list.length - kept.length;
      return kept;
    },

    url: function() {
      var u = SWGWS.config('SWG_UDP_RELAY_URL', null);
      if (u) return u;
      var loc = typeof location !== 'undefined' ? location : (typeof globalThis !== 'undefined' ? globalThis.location : null);
      if (!loc) return '';
      // NET-20: the relay accepts the loopback page origin only and speaks plain ws. A loopback host is a
      // secure context even over https, so ws:// is allowed there (no mixed-content block); elsewhere https
      // pages need wss.
      var loop = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(loc.hostname || '');
      return (loc.protocol === 'https:' && !loop ? 'wss:' : 'ws:') + '//' + loc.host + '/udp';
    },

    create: function(url) {
      var f = SWGWS.config('SWG_UDP_WEBSOCKET', null);
      return f ? f(url) : new WebSocket(url);
    }
  },

  // NET-07/08: where the relay WebSockets live, decided on the browser main thread at the first WSAStartup;
  // copies the page settings the network Worker needs into NetConfig {int mode, int resume, char url[2048]}.
  swg_winsock_js_config__proxy: 'sync',
  swg_winsock_js_config__sig: 'ip',
  swg_winsock_js_config__deps: ['$SWGWS', '$stringToUTF8'],
  swg_winsock_js_config: function(p) {
    var w = SWGWS.config('SWG_UDP_WORKER', undefined);
    var mode = 2;
    if (w === false || typeof SharedArrayBuffer == 'undefined') mode = 1;
    else if (w !== true && typeof SWGWS.config('SWG_UDP_WEBSOCKET', null) == 'function') mode = 1;
    var url = SWGWS.config('SWG_UDP_RELAY_URL', null);
    if (!url && mode === 2) url = SWGWS.url();
    var i32 = SWGWS.i32();
    i32[p / 4] = mode;
    i32[p / 4 + 1] = SWGWS.config('SWG_UDP_RESUME', false) ? 1 : 0;
    SWGWS.writeUTF8(url ? String(url) : '', p + 8, 2048);
    return mode;
  },

  swg_winsock_js_open__sig: 'vii',
  swg_winsock_js_open__deps: ['$SWGWS', '$UTF8ToString', 'swg_winsock_web_config', 'swg_winsock_web_reserve', 'swg_winsock_web_commit', 'swg_winsock_web_state', 'swg_winsock_web_unreachable', 'swg_winsock_web_verdict',
                               'swg_winsock_web_outq'],
  swg_winsock_js_open: function(slot, gen) {
    var s = { gen: gen, ws: null, lastWs: null, open: false, dead: false, pending: [], pendingBytes: 0, backoff: 100, everOpen: false, sid: null, reconnectTimer: 0 };
    SWGWS.socks[slot] = s;
    SWGWS.opened[slot] = gen;
    if (!SWGWS.out) SWGWS.out = {{{ from64Expr('_swg_winsock_web_outq()') }}};
    SWGWS.pump();
    var mine = function() { return SWGWS.socks[slot] === s; };
    var clearReconnect = function() {
      if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = 0; }
    };
    var down = function() {
      if (!mine() || s.dead) return;
      clearReconnect();
      s.dead = true; s.open = false; s.lastWs = null; s.pending = []; s.pendingBytes = 0;
      _swg_winsock_web_state(slot, gen, 2);
    };
    var resumeFrame = function() {
      if (!SWGWS.config('SWG_UDP_RESUME', false)) return null;
      if (!s.sid) {
        var b = new Uint8Array(16), hex = '';
        try { crypto.getRandomValues(b); } catch (e) { for (var j = 0; j < 16; j++) b[j] = (Math.random() * 256) | 0; }
        for (var k = 0; k < 16; k++) hex += (b[k] < 16 ? '0' : '') + b[k].toString(16);
        s.sid = hex;
      }
      var text = 'SWG-RESUME/1 ' + s.sid, f = new Uint8Array(6 + text.length);
      for (var c = 0; c < text.length; c++) f[6 + c] = text.charCodeAt(c);
      return f;   // destination 0.0.0.0:0 (the relay never routes port 0)
    };
    // NET-03: the WebSocket dropped (or a reopen failed): keep the socket, hold datagrams, reopen with backoff
    var lost = function(ws) {
      if (!mine() || s.dead || s.ws !== ws) return;
      s.lastWs = ws; s.ws = null; s.open = false;
      _swg_winsock_web_state(slot, gen, 0);
      var delay = s.backoff;
      s.backoff = Math.min(s.backoff * 2, 8000);
      clearReconnect();
      s.reconnectAt = performance.now() + delay;
      s.reconnect = function() {
        clearReconnect();
        if (mine() && !s.dead && !s.ws) connect();
      };
      s.reconnectTimer = setTimeout(s.reconnect, delay);
    };
    var connect = function() {
      var ws;
      try { ws = SWGWS.create(SWGWS.url()); }
      catch (e) { if (s.everOpen) { s.ws = {}; lost(s.ws); } else down(); return; }
      s.ws = ws; s.lastWs = null;
      ws.binaryType = 'arraybuffer';
      ws.onopen = function() {
        if (!mine() || s.ws !== ws) return;
        var held = SWGWS.fresh(s, s.everOpen);
        s.open = true; s.everOpen = true; s.backoff = 100;
        // R2-NET-LIVE: ask the relay for its live verdicts ("SWG-LIVE/1" to 0.0.0.0:0; older relays drop it)
        var live = new Uint8Array(16), lt = 'SWG-LIVE/1';
        for (var q = 0; q < lt.length; q++) live[6 + q] = lt.charCodeAt(q);
        SWGWS.trySend(ws, live);
        var hello = resumeFrame();
        if (hello) SWGWS.trySend(ws, hello);
        // NET-06: a reopen repeats the farewells still held (only after a drop; a first open has none).
        if (s.farewells) s.farewells.forEach(function(f) { SWGWS.trySend(ws, f); });
        for (var i = 0; i < held.length; i++) SWGWS.trySend(ws, held[i]);
        s.pending = []; s.pendingBytes = 0;
        _swg_winsock_web_state(slot, gen, 1);
        if (typeof SWGWS.drain === 'function') {
          try { SWGWS.drain(); }
          catch (e) { console.error('swg winsock: outgoing queue', e); }
        }
      };
      ws.onmessage = function(e) { receive(ws, e); };
      ws.onclose = function(e) {
        var code = e && e.code;
        if (code === 1002 || code === 1007 || code === 1009) {
          if (mine() && (s.ws === ws || s.lastWs === ws)) { s.ws = null; s.lastWs = null; down(); }
          return;
        }
        lost(ws);
      };
      ws.onerror = function() { lost(ws); };
    };
    var receive = function(ws, e) {
      if (!mine() || s.ws !== ws || !(e.data instanceof ArrayBuffer)) return;
      var d = new Uint8Array(e.data);
      if (d.length < 6) return;
      var ip = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0; // sin_addr.s_addr bytes
      var port = (d[4] << 8) | d[5];
      if (ip === 0 && port === 0) {
        // relay control frame (no datagram comes from 0.0.0.0:0). NET-05: "SWG-ICMP/1 unreach a.b.c.d port"
        var t = String.fromCharCode.apply(null, d.subarray(6, Math.min(d.length, 64)));
        var m = /^SWG-ICMP\/1 unreach (\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}) (\d{1,5})$/.exec(t);
        if (m && +m[1] < 256 && +m[2] < 256 && +m[3] < 256 && +m[4] < 256 && +m[5] > 0 && +m[5] < 65536)
          _swg_winsock_web_unreachable(slot, gen, (+m[1] | (+m[2] << 8) | (+m[3] << 16) | (+m[4] << 24)) >>> 0, +m[5]);
        // R2-NET-LIVE: the relay's live decision on one address, "SWG-VERDICT/1 allow|deny a.b.c.d"
        var v = /^SWG-VERDICT\/1 (allow|deny) (\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t);
        if (v && +v[2] < 256 && +v[3] < 256 && +v[4] < 256 && +v[5] < 256)
          _swg_winsock_web_verdict((+v[2] | (+v[3] << 8) | (+v[4] << 16) | (+v[5] << 24)) >>> 0, v[1] === 'allow' ? 1 : 0);
        return;
      }
      var p = {{{ from64Expr('_swg_winsock_web_reserve(slot, gen, d.length - 6, ip, port)') }}};
      if (!p) return; // queue full / socket closing: datagram dropped
      try {
        SWGWS.u8().set(d.subarray(6), p);
      } catch (e) {
        _swg_winsock_web_commit(slot);
        return;
      }
      _swg_winsock_web_commit(slot);
    };
    connect();
    SWGWS.drain(); // frames sent before this open ran
  },

  // HIDDEN-05: runs on the thread of the WebSockets, about four times a second while the page is hidden, where a browser may
  // stretch timers. Does what is due by now: reopen a lost connection, go on after a full one.
  swg_winsock_js_tick__sig: 'v',
  swg_winsock_js_tick__deps: ['$SWGWS'],
  swg_winsock_js_tick: function() {
    var now = performance.now();
    for (var slot in SWGWS.socks) {
      var s = SWGWS.socks[slot];
      if (s && s.reconnectTimer && now >= s.reconnectAt) s.reconnect();
    }
    try { SWGWS.drain(); }
    catch (e) { console.error('swg winsock: outgoing queue', e); }
  },

  swg_winsock_js_resolve__proxy: 'async',
  swg_winsock_js_resolve__sig: 'vp',
  swg_winsock_js_resolve__deps: ['$SWGWS', '$UTF8ToString'],
  swg_winsock_js_resolve: function(req) {
    var idx = req / 4;   // ResolveRequest: int state, unsigned addr, char name[256]
    var name = SWGWS.readUTF8(req + 8, 256);
    var done = function(ip) {
      var m = typeof ip == 'string' ? /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(ip) : null;
      var ok = !!m && +m[1] < 256 && +m[2] < 256 && +m[3] < 256 && +m[4] < 256;
      if (ok) SWGWS.u32()[idx + 1] = (+m[1] | (+m[2] << 8) | (+m[3] << 16) | (+m[4] << 24)) >>> 0;
      var i32 = SWGWS.i32();
      Atomics.store(i32, idx, ok ? 1 : 2);
      Atomics.notify(i32, idx);
    };
    var f = SWGWS.config('SWG_UDP_RESOLVE', null);
    if (typeof f != 'function') { done(null); return; }
    try {
      Promise.resolve(f(name)).then(function(r) { done(Array.isArray(r) ? r[0] : r); }, function() { done(null); });
    } catch (e) { done(null); }
  },

  swg_winsock_js_allow__proxy: 'sync',
  swg_winsock_js_allow__sig: 'ipi',
  swg_winsock_js_allow__deps: ['$SWGWS'],
  swg_winsock_js_allow: function(rules, max) {
    var list = SWGWS.config('SWG_UDP_ALLOW', null), n = 0;
    if (typeof list == 'string') list = list.split(',');
    if (!Array.isArray(list)) return 0;
    for (var i = 0; i < list.length && n < max; i++) {
      var m = /^\s*(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})(?:\/(0|[1-9]\d?))?\s*$/.exec(String(list[i]));
      if (!m || +m[1] > 255 || +m[2] > 255 || +m[3] > 255 || +m[4] > 255) continue;
      var bits = m[5] === undefined ? 32 : +m[5];
      if (bits < 16 || bits > 32) continue;   // a server allow-list, never a wide "open proxy" block
      var mask = bits === 32 ? 0xffffffff : (~(0xffffffff >>> bits)) >>> 0;
      var net = (((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) & mask) >>> 0;
      var u32 = SWGWS.u32();
      u32[rules / 4 + 2 * n] = net;
      u32[rules / 4 + 2 * n + 1] = mask;
      n++;
    }
    return n;
  },

  swg_winsock_js_close__sig: 'vii',
  swg_winsock_js_close__deps: ['$SWGWS'],
  swg_winsock_js_close: function(slot, gen) {
    SWGWS.drain(); // datagrams sent before closesocket() leave first, as on Windows
    var s = SWGWS.socks[slot];
    if (!s || s.gen !== gen) return;
    delete SWGWS.socks[slot];
    s.dead = true;
    if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = 0; }
    if (s.ws) { try { s.ws.close(); } catch (e) {} }
  }
};

addToLibrary(LibrarySwgWinsock);
