import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';

const WINSOCK_PATH = fileURLToPath(
  new URL('../native/platform/wasm/winsock/library_swg_winsock.js', import.meta.url),
);
const USERFS_PATH = fileURLToPath(
  new URL('../native/platform/wasm/userfs/library_swg_userfs.js', import.meta.url),
);
const WIN32_PATH = fileURLToPath(
  new URL('../native/platform/wasm/win32/js/library_swg_win32.js', import.meta.url),
);

function stubEmscriptenMacros(source, replacements) {
  let out = source;
  for (const [pattern, replacement] of replacements) {
    out = out.replaceAll(pattern, replacement);
  }
  assert.equal(out.includes('{{{'), false, 'unhandled Emscripten opening macro');
  assert.equal(out.includes('}}}'), false, 'unhandled Emscripten closing macro');
  return out;
}

function makeFakeTimers() {
  let nextId = 1;
  const active = new Map();
  const cleared = [];
  const history = [];

  return {
    active,
    cleared,
    history,
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      const entry = { id, fn, delay, cancelled: false, ran: false };
      active.set(id, entry);
      history.push(entry);
      return id;
    },
    clearTimeout(id) {
      const entry = active.get(id);
      if (entry) {
        entry.cancelled = true;
        active.delete(id);
        cleared.push(id);
      }
    },
    runNext() {
      const next = active.values().next();
      if (next.done) return null;
      const entry = next.value;
      active.delete(entry.id);
      entry.ran = true;
      entry.fn();
      return entry;
    },
  };
}

function makeMemory(initialPages = 1, maximumPages = 4) {
  return new WebAssembly.Memory({ initial: initialPages, maximum: maximumPages, shared: true });
}

function loadWinsock(options = {}) {
  const raw = readFileSync(WINSOCK_PATH, 'utf8');
  const code = stubEmscriptenMacros(raw, [
    ["{{{ from64Expr('_swg_winsock_web_config()') }}}", '_swg_winsock_web_config()'],
    ["{{{ from64Expr('_swg_winsock_web_outq()') }}}", '_swg_winsock_web_outq()'],
    [
      "{{{ from64Expr('_swg_winsock_web_reserve(slot, gen, d.length - 6, ip, port)') }}}",
      '_swg_winsock_web_reserve(slot, gen, d.length - 6, ip, port)',
    ],
  ]);

  const wasmMemory = options.wasmMemory ?? makeMemory(1, 4);
  const timers = options.timers ?? makeFakeTimers();
  const stateChanges = [];
  const unreachables = [];
  const sockets = [];
  const outqAddr = options.outqAddr ?? 1024;
  const outqCap = options.outqCap ?? 256;

  // Initialize OutQueue header: [head, tail, wake, cap]
  if (outqAddr > 0) {
    const u32 = new Uint32Array(wasmMemory.buffer);
    u32[outqAddr / 4 + 0] = 0;
    u32[outqAddr / 4 + 1] = 0;
    u32[outqAddr / 4 + 2] = 0;
    u32[outqAddr / 4 + 3] = outqCap;
  }

  const Module = {
    SWG_UDP_RELAY_URL: options.relayUrl ?? 'ws://127.0.0.1:8787/udp',
    SWG_UDP_ALLOW: options.allow,
    SWG_UDP_RESUME: options.resume ?? false,
    SWG_UDP_WEBSOCKET: url => {
      const ws = {
        url,
        binaryType: '',
        bufferedAmount: 0,
        sent: [],
        closed: false,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send(data) {
          this.sent.push(data);
        },
        close() {
          this.closed = true;
        },
      };
      sockets.push(ws);
      return ws;
    },
    ...(options.moduleOverrides ?? {}),
  };

  let library = null;
  const atomics = options.atomics ?? Atomics;
  const sandbox = {
    Module,
    globalThis: {},
    ENVIRONMENT_IS_PTHREAD: false,
    wasmMemory,
    HEAP32: new Int32Array(wasmMemory.buffer),
    HEAPU32: new Uint32Array(wasmMemory.buffer),
    HEAPU8: new Uint8Array(wasmMemory.buffer),
    Atomics: atomics,
    Int32Array,
    Uint32Array,
    Uint8Array,
    ArrayBuffer,
    Promise,
    Math,
    String,
    Array,
    RegExp,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    performance: options.performance ?? performance,
    UTF8ToString(ptr) {
      const u8 = new Uint8Array(wasmMemory.buffer);
      let end = ptr;
      while (end < u8.length && u8[end] !== 0) end++;
      return new TextDecoder().decode(u8.slice(ptr, end));
    },
    stringToUTF8(str, ptr, maxBytes) {
      if (!(maxBytes > 0)) return;
      const bytes = new TextEncoder().encode(str);
      const u8 = new Uint8Array(wasmMemory.buffer, ptr, maxBytes);
      const n = Math.min(bytes.length, maxBytes - 1);
      u8.set(bytes.subarray(0, n), 0);
      u8[n] = 0;
    },
    _swg_winsock_web_config: () => 0,
    _swg_winsock_web_outq: () => outqAddr,
    _swg_winsock_web_reserve: () => 0,
    _swg_winsock_web_commit: () => {},
    _swg_winsock_web_state(slot, gen, st) {
      stateChanges.push({ slot, gen, st });
    },
    _swg_winsock_web_unreachable(slot, gen, ip, port) {
      unreachables.push({ slot, gen, ip, port });
    },
    addToLibrary(obj) {
      library = obj;
      sandbox.SWGWS = obj.$SWGWS;
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(code, sandbox, { filename: WINSOCK_PATH });
  assert.ok(library, 'library_swg_winsock.js must call addToLibrary()');
  return {
    library,
    SWGWS: library.$SWGWS,
    Module,
    wasmMemory,
    timers,
    sockets,
    stateChanges,
    unreachables,
    outqAddr,
    outqCap,
  };
}

function enqueueOutFrame(wasmMemory, outqAddr, outqCap, slot, gen, payload) {
  const u32 = new Uint32Array(wasmMemory.buffer);
  const i32 = new Int32Array(wasmMemory.buffer);
  const u8 = new Uint8Array(wasmMemory.buffer);
  const h = outqAddr / 4;
  const ring = outqAddr + 16;
  const head = Atomics.load(u32, h);
  const pos = head & (outqCap - 1);
  const r = (ring + pos) / 4;
  u32[r] = payload.length;
  i32[r + 1] = slot;
  i32[r + 2] = gen;
  u8.set(payload, ring + pos + 16);
  const step = (16 + payload.length + 15) & ~15;
  Atomics.store(u32, h, (head + step) >>> 0);
}

function loadUserfs(options = {}) {
  const raw = readFileSync(USERFS_PATH, 'utf8');
  const code = stubEmscriptenMacros(raw, [
    ['{{{ cDefs.ENOTEMPTY }}}', '39'],
    ['{{{ cDefs.EPERM }}}', '1'],
  ]);

  const wasmMemory = options.wasmMemory ?? makeMemory(1, 4);
  const genPtr = options.genPtr ?? 256;
  const journalFn = options.journalFn ?? null;
  const cwd = options.cwd ?? '/swg';
  const wasmExports = journalFn ? { swg_userfs_journal: journalFn } : {};

  let library = null;
  const sandbox = {
    Module: {},
    FS: {
      cwd: () => cwd,
      isDir: () => false,
      isFile: () => true,
      ErrnoError: class ErrnoError extends Error {
        constructor(errno) {
          super('Errno ' + errno);
          this.errno = errno;
        }
      },
    },
    MEMFS: {},
    PATH: {},
    wasmMemory,
    wasmExports,
    Atomics,
    Int32Array,
    Uint8Array,
    ArrayBuffer,
    DataView,
    BigInt,
    Number,
    Math,
    Date,
    Set,
    Map,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    _swg_userfs_generation: () => genPtr,
    lengthBytesUTF8: str => Buffer.byteLength(str, 'utf8'),
    stringToUTF8(str, ptr, maxBytes) {
      if (!(maxBytes > 0)) return;
      const bytes = new TextEncoder().encode(str);
      const u8 = new Uint8Array(wasmMemory.buffer, ptr, maxBytes);
      const n = Math.min(bytes.length, maxBytes - 1);
      u8.set(bytes.subarray(0, n), 0);
      u8[n] = 0;
    },
    addToLibrary(obj) {
      library = obj;
      sandbox.SWGUSERFS = obj.$SWGUSERFS;
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(code, sandbox, { filename: USERFS_PATH });
  assert.ok(library, 'library_swg_userfs.js must call addToLibrary()');
  return { raw, library, SWGUSERFS: library.$SWGUSERFS, wasmMemory, genPtr, wasmExports };
}

test('W10 winsock: SWGWS i32/u32/u8/writeUTF8 refresh views over a grown wasmMemory.buffer', () => {
  const env = loadWinsock();
  const { SWGWS, wasmMemory } = env;

  assert.equal(SWGWS.i32().byteLength, 65536);
  assert.equal(SWGWS.u32().byteLength, 65536);
  assert.equal(SWGWS.u8().byteLength, 65536);

  // Grow wasmMemory from 1 page (64 KiB) to 2 pages (128 KiB).
  wasmMemory.grow(1);

  const i32 = SWGWS.i32();
  const u32 = SWGWS.u32();
  const u8 = SWGWS.u8();
  assert.equal(i32.buffer, wasmMemory.buffer);
  assert.equal(u32.buffer, wasmMemory.buffer);
  assert.equal(u8.buffer, wasmMemory.buffer);
  assert.equal(i32.byteLength, 131072);
  assert.equal(u32.byteLength, 131072);
  assert.equal(u8.byteLength, 131072);

  // Write UTF-8 (ASCII + 2-byte + 4-byte surrogate pair) into the newly grown second page.
  const ptr = 65536 + 128;
  const text = 'ws://grown/café/🎮';
  SWGWS.writeUTF8(text, ptr, 64);

  const grownU8 = new Uint8Array(wasmMemory.buffer, ptr, 64);
  const nul = grownU8.indexOf(0);
  assert.ok(nul > 0);
  assert.equal(new TextDecoder().decode(grownU8.slice(0, nul)), text);

  // Ensure maxBytes=0 is a safe no-op and truncation does not split a multibyte code point.
  const sentinel = 0xaa;
  new Uint8Array(wasmMemory.buffer)[ptr + 64] = sentinel;
  SWGWS.writeUTF8('x', ptr + 64, 0);
  assert.equal(new Uint8Array(wasmMemory.buffer)[ptr + 64], sentinel);

  SWGWS.writeUTF8('a🎮', ptr + 80, 4); // 'a' (1 byte) + NUL fits; 4-byte emoji does not fit in 3 bytes.
  assert.deepEqual([...new Uint8Array(wasmMemory.buffer, ptr + 80, 2)], [0x61, 0x00]);
});

test('W10 winsock: clearReconnect cancels pending reconnect timer on fatal close and close()', () => {
  const env = loadWinsock();
  const { library, SWGWS, timers, sockets, stateChanges } = env;

  library.swg_winsock_js_open(1, 1);
  assert.equal(sockets.length, 1);
  const s = SWGWS.socks[1];
  const ws1 = sockets[0];

  // Abnormal close schedules a 100ms reconnect timer.
  ws1.onclose({ code: 1006 });
  assert.equal(s.dead, false);
  assert.ok(s.reconnectTimer > 0);
  const timerId1 = s.reconnectTimer;
  assert.equal(timers.active.has(timerId1), true);

  // Fatal close arriving for lastWs must cancel the pending timer and mark dead.
  ws1.onclose({ code: 1002 });
  assert.equal(s.dead, true);
  assert.equal(s.reconnectTimer, 0);
  assert.equal(timers.active.has(timerId1), false);
  assert.ok(timers.cleared.includes(timerId1));
  assert.equal(sockets.length, 1);
  assert.deepEqual(stateChanges.at(-1), { slot: 1, gen: 1, st: 2 });

  // Also confirm swg_winsock_js_close cancels a pending reconnect timer.
  library.swg_winsock_js_open(2, 1);
  const s2 = SWGWS.socks[2];
  const ws2 = sockets[1];
  ws2.onclose({ code: 1006 });
  const timerId2 = s2.reconnectTimer;
  assert.ok(timerId2 > 0);
  assert.equal(timers.active.has(timerId2), true);

  library.swg_winsock_js_close(2, 1);
  assert.equal(s2.dead, true);
  assert.equal(s2.reconnectTimer, 0);
  assert.equal(timers.active.has(timerId2), false);
  assert.ok(timers.cleared.includes(timerId2));
  assert.equal(SWGWS.socks[2], undefined);
});

test('W10 winsock: close codes 1002, 1007, and 1009 permanently mark socket dead', () => {
  for (const [idx, code] of [1002, 1007, 1009].entries()) {
    const env = loadWinsock();
    const { library, SWGWS, timers, sockets, stateChanges } = env;
    const slot = idx + 1;
    const gen = 10 + idx;

    library.swg_winsock_js_open(slot, gen);
    const s = SWGWS.socks[slot];
    const ws = sockets[0];
    s.pending.push(new Uint8Array([1, 2, 3, 4]));
    s.pendingBytes = 4;

    ws.onclose({ code });

    assert.equal(s.dead, true, `code ${code} must mark dead`);
    assert.equal(s.open, false, `code ${code} must clear open`);
    assert.equal(s.ws, null, `code ${code} must clear ws`);
    assert.equal(s.lastWs, null, `code ${code} must clear lastWs`);
    assert.equal(s.pending.length, 0, `code ${code} must clear pending frames`);
    assert.equal(s.pendingBytes, 0, `code ${code} must reset pendingBytes`);
    assert.equal(s.reconnectTimer, 0, `code ${code} must not schedule reconnect`);
    assert.equal(timers.active.size, 0, `code ${code} must leave no active timers`);
    assert.deepEqual(stateChanges, [{ slot, gen, st: 2 }]);
  }
});

test('W10 winsock: a late timer of a hidden page is made up for by the tick, once and not too early', () => {
  let now = 1000;
  const { library, SWGWS, timers, sockets } = loadWinsock({ performance: { now: () => now } });
  library.swg_winsock_js_open(1, 1);
  sockets[0].onclose({ code: 1006 });
  const s = SWGWS.socks[1], timer = s.reconnectTimer;
  library.swg_winsock_js_tick();
  assert.equal(sockets.length, 1);   // not due yet
  now = s.reconnectAt;
  library.swg_winsock_js_tick();
  assert.equal(sockets.length, 2);
  assert.equal(s.reconnectTimer, 0);
  assert.equal(timers.active.has(timer), false);   // the browser's late timer does not open a third
  library.swg_winsock_js_tick();
  assert.equal(sockets.length, 2);
});

test('W10 winsock: close code 1000 reconnects with backoff and resets backoff on open', () => {
  const env = loadWinsock();
  const { library, SWGWS, timers, sockets, stateChanges } = env;

  library.swg_winsock_js_open(3, 5);
  const s = SWGWS.socks[3];
  const ws1 = sockets[0];

  ws1.onopen();
  assert.equal(s.open, true);
  assert.equal(s.backoff, 100);

  ws1.onclose({ code: 1000 });
  assert.equal(s.dead, false);
  assert.equal(s.open, false);
  assert.equal(s.backoff, 200);
  assert.ok(s.reconnectTimer > 0);
  assert.equal(timers.active.size, 1);
  assert.equal(timers.active.get(s.reconnectTimer).delay, 100);
  assert.deepEqual(stateChanges.at(-1), { slot: 3, gen: 5, st: 0 });

  timers.runNext();
  assert.equal(sockets.length, 2, 'timer firing must create a replacement WebSocket');
  const ws2 = sockets[1];
  ws2.onopen();
  assert.equal(s.open, true);
  assert.equal(s.backoff, 100, 'backoff must reset to 100ms on successful reopen');
  assert.deepEqual(stateChanges.at(-1), { slot: 3, gen: 5, st: 1 });
});

test('W10 winsock: swg_winsock_js_allow rejects leading zeros and accepts valid IPv4/CIDR rules', () => {
  const allow = [
    // Invalid: leading zeros in octets or CIDR prefix lengths
    '01.2.3.4',
    '1.02.3.4',
    '1.2.003.4',
    '1.2.3.04',
    '00.0.0.0',
    '10.0.0.0/024',
    '192.0168.1.0/24',
    '10.20.30.40/016',
    // Invalid: out-of-range octet or overly broad / invalid prefix
    '256.0.0.1',
    '10.0.0.0/15',
    '10.0.0.0/33',
    // Valid rules
    '198.51.100.42',
    '203.0.113.129/25',
    ' 192.0.2.0/16 ',
    '0.0.0.0/32',
  ];
  const env = loadWinsock({ allow });
  const rulesPtr = 2048;
  const count = env.library.swg_winsock_js_allow(rulesPtr, 16);
  assert.equal(count, 4);

  const u32 = new Uint32Array(env.wasmMemory.buffer);
  const base = rulesPtr / 4;
  const parsed = [];
  for (let i = 0; i < count; i++) {
    parsed.push([u32[base + 2 * i], u32[base + 2 * i + 1]]);
  }
  assert.deepEqual(parsed, [
    [((198 << 24) | (51 << 16) | (100 << 8) | 42) >>> 0, 0xffffffff],
    [((203 << 24) | (0 << 16) | (113 << 8) | 128) >>> 0, 0xffffff80],
    [((192 << 24) | (0 << 16) | (0 << 8) | 0) >>> 0, 0xffff0000],
    [0, 0xffffffff],
  ]);
});

test('W10 winsock: ws.onopen calls SWGWS.drain() and swallows drain() errors', () => {
  const env = loadWinsock();
  const { library, SWGWS, sockets, wasmMemory, outqAddr, outqCap } = env;

  let drainCalls = 0;
  const origDrain = SWGWS.drain;
  SWGWS.drain = function() {
    drainCalls++;
    return origDrain.call(this);
  };

  library.swg_winsock_js_open(4, 1);
  const callsAfterOpen = drainCalls;
  const ws = sockets[0];

  // Enqueue a frame before ws.onopen runs and verify onopen drains it via SWGWS.drain().
  const frame = new Uint8Array([127, 0, 0, 1, 0x1f, 0x90, 0xde, 0xad]);
  enqueueOutFrame(wasmMemory, outqAddr, outqCap, 4, 1, frame);

  ws.onopen();
  assert.equal(drainCalls, callsAfterOpen + 1);
  // onopen first asks the relay for its live verdicts ("SWG-LIVE/1" to 0.0.0.0:0), then drains the queue.
  assert.equal(ws.sent.length, 2);
  assert.equal(String.fromCharCode(...ws.sent[0].slice(6, 16)), 'SWG-LIVE/1');
  assert.deepEqual([...ws.sent[1]], [...frame]);

  // If drain() throws inside onopen(), onopen() must not throw out.
  SWGWS.drain = () => {
    drainCalls++;
    throw new Error('synthetic drain error');
  };
  assert.doesNotThrow(() => ws.onopen());
  assert.equal(drainCalls, callsAfterOpen + 2);
});

test('W10 winsock: pump() stays alive when drain() throws and recovers cleanly when waitAsync throws/rejects', async () => {
  // Case 1: drain() throws on the first step; pump() must stay active and drain on the next tick.
  {
    const timers = makeFakeTimers();
    let waitCalls = 0;
    const atomics = {
      load: Atomics.load.bind(Atomics),
      store: Atomics.store.bind(Atomics),
      notify: Atomics.notify.bind(Atomics),
      waitAsync() {
        waitCalls++;
        return { async: false, value: 'not-equal' };
      },
    };
    const env = loadWinsock({ timers, atomics });
    const { SWGWS } = env;
    SWGWS.out = env.outqAddr;

    let drainCalls = 0;
    SWGWS.drain = () => {
      drainCalls++;
      if (drainCalls === 1) throw new Error('drain boom');
    };

    assert.doesNotThrow(() => SWGWS.pump());
    assert.equal(SWGWS.pumping, true);
    assert.equal(drainCalls, 1);
    assert.equal(waitCalls, 1);
    assert.equal(timers.active.size, 1);

    timers.runNext();
    assert.equal(SWGWS.pumping, true);
    assert.equal(drainCalls, 2);
    assert.equal(waitCalls, 2);
  }

  // Case 2: Atomics.waitAsync throws synchronously; pump() must catch it, clear pumping, and restart cleanly.
  {
    const timers = makeFakeTimers();
    let shouldThrow = true;
    const atomics = {
      load: Atomics.load.bind(Atomics),
      store: Atomics.store.bind(Atomics),
      notify: Atomics.notify.bind(Atomics),
      waitAsync() {
        if (shouldThrow) throw new Error('waitAsync throw');
        return { async: false, value: 'not-equal' };
      },
    };
    const env = loadWinsock({ timers, atomics });
    const { SWGWS } = env;
    SWGWS.out = env.outqAddr;
    let drainCalls = 0;
    SWGWS.drain = () => { drainCalls++; };

    assert.doesNotThrow(() => SWGWS.pump());
    assert.equal(drainCalls, 1);
    assert.equal(SWGWS.pumping, false, 'sync waitAsync throw must reset pumping so restart is possible');

    shouldThrow = false;
    SWGWS.pump();
    assert.equal(SWGWS.pumping, true);
    assert.equal(drainCalls, 2);
    assert.equal(timers.active.size, 1);
  }

  // Case 3: Atomics.waitAsync returns a rejected Promise; pump() must handle rejection, clear pumping, and restart cleanly.
  {
    const timers = makeFakeTimers();
    let mode = 'reject';
    const atomics = {
      load: Atomics.load.bind(Atomics),
      store: Atomics.store.bind(Atomics),
      notify: Atomics.notify.bind(Atomics),
      waitAsync() {
        if (mode === 'reject') return { async: true, value: Promise.reject(new Error('waitAsync reject')) };
        return { async: false, value: 'not-equal' };
      },
    };
    const env = loadWinsock({ timers, atomics });
    const { SWGWS } = env;
    SWGWS.out = env.outqAddr;
    let drainCalls = 0;
    SWGWS.drain = () => { drainCalls++; };

    SWGWS.pump();
    assert.equal(SWGWS.pumping, true);
    assert.equal(drainCalls, 1);
    // Flush microtask queue so the rejection handler runs deterministically.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(SWGWS.pumping, false, 'waitAsync rejection must reset pumping so restart is possible');

    mode = 'sync';
    SWGWS.pump();
    assert.equal(SWGWS.pumping, true);
    assert.equal(drainCalls, 2);
    assert.equal(timers.active.size, 1);
  }
});

test('W10 userfs: source contains ZERO onversionchange handlers', () => {
  const raw = readFileSync(USERFS_PATH, 'utf8');
  assert.equal(/onversionchange/i.test(raw), false);
});

test('W10 userfs: bump() refreshes views over a grown wasmMemory.buffer (before and mid-bump)', () => {
  const wasmMemory = makeMemory(1, 4);
  let journalAddr = 1024;
  let growOnJournal = false;
  const env = loadUserfs({
    wasmMemory,
    genPtr: 256,
    journalFn() {
      if (growOnJournal) {
        wasmMemory.grow(1);
        growOnJournal = false;
      }
      return journalAddr;
    },
  });
  const { SWGUSERFS, genPtr } = env;
  const state = { mountpoint: '/swg' };
  const entrySize = 8 + SWGUSERFS.JOURNAL_PATH;

  // Initial bump on page 0.
  SWGUSERFS.bump(state, 'add', 'profiles/test.iff');
  let i32 = new Int32Array(wasmMemory.buffer);
  assert.equal(Atomics.load(i32, genPtr / 4), 1);
  let e1 = journalAddr + 1 * entrySize;
  assert.equal(Atomics.load(i32, e1 / 4), 1);
  assert.equal(i32[e1 / 4 + 1], 1);

  // Grow memory to 2 pages and move journal into page 1 before calling bump().
  wasmMemory.grow(1);
  journalAddr = 65536 + 256;
  SWGUSERFS.bump(state, 'add', 'screenshots/shot_café.png');
  i32 = new Int32Array(wasmMemory.buffer);
  assert.equal(Atomics.load(i32, genPtr / 4), 2);
  let e2 = journalAddr + 2 * entrySize;
  assert.equal(Atomics.load(i32, e2 / 4), 2);
  assert.equal(i32[e2 / 4 + 1], 1);
  const path2 = new Uint8Array(wasmMemory.buffer, e2 + 8, SWGUSERFS.JOURNAL_PATH);
  assert.equal(new TextDecoder().decode(path2.slice(0, path2.indexOf(0))), 'screenshots/shot_café.png');

  // Trigger wasmMemory.grow(1) inside swg_userfs_journal() mid-bump() and write into page 2.
  journalAddr = 131072 + 256;
  growOnJournal = true;
  SWGUSERFS.bump(state, 'del', 'logs/chat_🎮.txt');
  assert.equal(wasmMemory.buffer.byteLength, 3 * 65536);
  i32 = new Int32Array(wasmMemory.buffer);
  assert.equal(Atomics.load(i32, genPtr / 4), 3);
  let e3 = journalAddr + 3 * entrySize;
  assert.equal(Atomics.load(i32, e3 / 4), 3);
  assert.equal(i32[e3 / 4 + 1], 2);
  const path3 = new Uint8Array(wasmMemory.buffer, e3 + 8, SWGUSERFS.JOURNAL_PATH);
  assert.equal(new TextDecoder().decode(path3.slice(0, path3.indexOf(0))), 'logs/chat_🎮.txt');

  // Also check fallback path without swg_userfs_journal export after growth.
  const fallback = loadUserfs({ wasmMemory, genPtr: 512 });
  wasmMemory.grow(1);
  fallback.SWGUSERFS.bump(state, 'full');
  assert.equal(Atomics.load(new Int32Array(wasmMemory.buffer), 512 / 4), 1);
});

test('W10 win32: library_swg_win32.js parses and registers cleanly with Emscripten macros stubbed', () => {
  const raw = readFileSync(WIN32_PATH, 'utf8');
  const code = stubEmscriptenMacros(raw, [
    ["{{{ getHeapOffset('p', 'i16') }}}", '(Number(p) / 2)'],
    ["{{{ to64('p') }}}", 'BigInt(p)'],
  ]);

  let library = null;
  const sandbox = {
    Module: {},
    globalThis: {},
    addToLibrary(obj) {
      library = obj;
    },
  };
  sandbox.globalThis = sandbox;

  assert.doesNotThrow(() => {
    vm.runInNewContext(code, sandbox, { filename: WIN32_PATH });
  });
  assert.ok(library, 'library_swg_win32.js must call addToLibrary()');
  assert.equal(typeof library.$SWGWIN32, 'object');
  assert.equal(typeof library.swg_win32_js_attach, 'function');
  assert.equal(library.swg_win32_js_attach__proxy, 'sync');
  assert.equal(library.swg_win32_js_attach__sig, 'v');
});
