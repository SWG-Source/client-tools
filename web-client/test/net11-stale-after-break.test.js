// NET-11: after a break of the relay link the page side must not send datagrams that waited too long. The first open
// still sends everything (that is the connect request), and control frames and a Terminate are never dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const file = process.env.WINSOCK_JS || new URL('../native/platform/wasm/winsock/library_swg_winsock.js', import.meta.url);

function load() {
  const source = readFileSync(file, 'utf8').replace(/\{\{\{ from64Expr\('([\s\S]*?)'\) \}\}\}/g, '$1');
  const clock = { now: 0 }, sockets = [], timers = [];
  let lib = null;
  const ctx = vm.createContext({
    addToLibrary: l => { lib = l; }, mergeInto: (_, l) => { lib = l; }, LibraryManager: { library: {} }, autoAddDeps: () => {},
    Date: { now: () => clock.now }, performance: { now: () => clock.now }, crypto: globalThis.crypto, console, Atomics, ENVIRONMENT_IS_PTHREAD: false,
    setTimeout: fn => timers.push(fn), clearTimeout: () => {},
    Module: { SWG_UDP_RELAY_URL: 'ws://127.0.0.1:1/udp', SWG_UDP_RESUME: true, SWG_UDP_WEBSOCKET: () => {
      const ws = { sent: [], bufferedAmount: 0, send(f) { this.sent.push(f); } };
      sockets.push(ws);
      return ws;
    } },
    _swg_winsock_web_state: () => {}, _swg_winsock_web_outq: () => 0,
  });
  vm.runInContext(source, ctx);
  const ws = lib.$SWGWS;
  ctx.SWGWS = ws;
  ws.pump = ws.drain = () => {};
  lib.swg_winsock_js_open(1, 1);
  const s = ws.socks[1];
  const games = i => sockets[i].sent.filter(f => f[4] | f[5]).map(f => String.fromCharCode(...f.subarray(6)));
  return { s, clock, sockets, games,
    send: text => ws.send(s, Uint8Array.from([127, 0, 0, 1, 1, 2, ...Buffer.from(text, 'latin1')])),
    control: text => ws.send(s, Uint8Array.from([0, 0, 0, 0, 0, 0, ...Buffer.from(text)])),
    open: () => sockets.at(-1).onopen(),
    breakLink: () => { sockets.at(-1).onclose({ code: 1006 }); timers.pop()(); } };
}

test('the first open sends everything that waited, however long it took', () => {
  const w = load();
  w.send('connect');
  w.clock.now = 60000;
  w.open();
  assert.deepEqual(w.games(0), ['connect']);
});

test('after a break only fresh datagrams leave, in order; control frames and a Terminate always do', () => {
  const w = load();
  w.open();
  w.clock.now = 1000;
  w.breakLink();
  w.send('old place');
  w.send('\x00\x05terminate');
  w.control('SWG-TERM/1 withdrawn');
  w.clock.now = 2500;
  w.send('new place');
  w.send('newer place');
  w.clock.now = 3000;
  w.open();
  assert.deepEqual(w.games(1), ['\x00\x05terminate', 'new place', 'newer place']);
  const texts = w.sockets[1].sent.map(f => String.fromCharCode(...f.subarray(6)));
  assert.ok(texts.includes('SWG-TERM/1 withdrawn'));
  w.send('live');                       // and the queue is clean for the next break
  assert.equal(w.games(1).at(-1), 'live');
  assert.equal(w.s.pending.length + w.s.pendingBytes, 0);
});

test('a short break (the usual one, 0.1 s) loses nothing', () => {
  const w = load();
  w.open();
  w.breakLink();
  w.send('a');
  w.clock.now = 150;
  w.send('b');
  w.open();
  assert.deepEqual(w.games(1), ['a', 'b']);
});
