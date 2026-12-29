// The browser side of the frame wait, the sync markers and the game controllers: nothing is made anew for every picture, because all
// of it stays until a garbage collection stops the game. The library files run here as they stand, on an imitated browser and clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { source } from './native-cpp-unit.mjs';

const plain = path => source(path).replace(/\{\{\{ to64\('([^']*)'\) \}\}\}/g, '$1').replace(/\{\{\{ runtimeKeepalive\w+\(\) \}\}\}/g, '');
const libraries = `
var L = {}, addToLibrary = o => Object.assign(L, o), ENVIRONMENT_IS_PTHREAD = true, err = console.error;
var swgMem = new WebAssembly.Memory({ initial: 16, maximum: 16, shared: true }), HEAP32 = new Int32Array(swgMem.buffer), HEAPU8 = new Uint8Array(swgMem.buffer), used = 1024;
var _malloc = n => (used += 16) - 16;
${plain('platform/wasm/frame/library_swg_frame.js')}
${plain('platform/wasm/webgl/library_swg_webgl_views.js')}
var SWGFRAME = L.$SWGFRAME, swgGlSyncs = L.$swgGlSyncs, _swg_frame_js_can_wait = () => 1, _swg_frame_js_visibility = () => {};
var GL = { syncs: [], counter: 1, lastError: 0, recordError(e) { GL.lastError ||= e; } };`;

const settle = () => new Promise(done => setImmediate(done));

test('sync markers: an hour of pictures keeps the table small, and living names differ', () => {
  const box = vm.createContext({ console, WebAssembly, performance, setTimeout, clearTimeout, MessageChannel, GLctx: { fenceSync: () => ({}), deleteSync() {} } });
  vm.runInContext(libraries, box);
  const r = vm.runInContext(`(() => {
    let older = 0, last = 0, wrong = 0;
    for (let i = 0; i < 216000; ++i) {
      L.glDeleteSync(older); older = last; last = L.glFenceSync(1, 0);
      if (last < 1 || last === older || older && !GL.syncs[older]) ++wrong;
    }
    const size = GL.syncs.length, before = GL.lastError;
    L.glDeleteSync(last); L.glDeleteSync(last);
    return { wrong, size, before, twice: GL.lastError, differ: L.glFenceSync(1, 0) !== L.glFenceSync(1, 0), counter: GL.counter };
  })()`, box);
  assert.equal(r.wrong, 0);
  assert.ok(r.size < 16, 'table of ' + r.size);
  assert.equal(r.before, 0);
  assert.equal(r.twice, 0x501);   // deleting twice is an error and gives the name out once
  assert.ok(r.differ);
  assert.equal(r.counter, 1);     // names of textures, buffers and programs are not touched
});

test('a visible page registering after the first wait leaves it for the refresh, and visibility changes still wake it', async () => {
  let now = 0, refresh, tell;
  const wakeups = [], atomics = Object.create(Atomics);
  atomics.notify = (heap, i) => {
    wakeups.push(Atomics.load(heap, i));
    return Atomics.notify(heap, i);
  };
  const document = { visibilityState: 'visible', addEventListener(name, f) { assert.equal(name, 'visibilitychange'); tell = f; } };
  const box = vm.createContext({
    console, WebAssembly, Promise, Atomics: atomics, document, performance: { now: () => now },
    setTimeout: () => 1, requestAnimationFrame: f => { refresh = f; },
    MessageChannel: class { constructor() { const p = this.port1 = {}; this.port2 = { postMessage: () => queueMicrotask(() => p.onmessage()) }; } },
  });
  vm.runInContext(libraries, box);
  const frame = box.SWGFRAME;
  const first = frame.wait();
  assert.ok(frame.watching);
  box.L.swg_frame_js_visibility(frame.word);  // the asynchronous page call runs after the worker started watching
  await settle();
  assert.deepEqual(wakeups, []);
  assert.ok(frame.got);
  refresh();
  assert.equal(await first, 1);

  const second = frame.wait();
  now += 20;
  document.visibilityState = 'hidden';
  tell();
  assert.deepEqual(wakeups, [1]);
  assert.equal(await second, 1);
  assert.ok(frame.away);
  document.visibilityState = 'visible';
  tell();
  assert.deepEqual(wakeups, [1, 0]);
  assert.equal(frame.hidden(), false);
});

test('frame wait: one timer a second, and it still ends a wait without a refresh after 1000 ms', async () => {
  let now = 0, timers = [], id = 0, made = 0;
  const box = vm.createContext({
    console, WebAssembly, Promise, Atomics, performance: { now: () => now },
    setTimeout: (f, ms) => { ++made; timers.push({ t: now + ms, f, id: ++id }); return id; }, clearTimeout: i => { timers = timers.filter(x => x.id !== i); },
    MessageChannel: class { constructor() { const p = this.port1 = {}; this.port2 = { postMessage: () => queueMicrotask(() => p.onmessage()) }; } },
    requestAnimationFrame: f => { box.refresh = f; },
  });
  vm.runInContext(libraries, box);
  const frame = vm.runInContext('SWGFRAME', box);
  const advance = to => {
    for (;;) {
      timers.sort((a, b) => a.t - b.t);
      if (!timers.length || timers[0].t > to) break;
      const x = timers.shift(); now = Math.max(now, x.t); x.f();
    }
    now = to;
  };
  for (let i = 0; i < 600; ++i) {
    const wait = frame.wait(); await settle(); advance(now + 16);
    const f = box.refresh; box.refresh = null; f && f(); await wait;
  }
  assert.ok(made <= 12, `600 pictures in 9.6 s: ${made} timers`);
  assert.equal(frame.stats.timeouts, 0);
  const from = now; let end = 0;
  const wait = frame.wait().then(() => { end = now; });
  for (let i = 0; i < 400 && !end; ++i) { await settle(); advance(now + 5); await settle(); }
  await wait;
  assert.equal(frame.stats.timeouts, 1);
  assert.ok(end - from >= 1000 && end - from <= 1010, `the wait ends after ${end - from} ms`);
});

test('quiet frame wait: both waits end in a task of their own and make no message channel and no timer', async () => {
  let made = 0;
  // Check the requested duration and the actual wake reason. Comparing two clocks
  // here also measures the runtime's timer granularity and scheduling jitter.
  const waits = [];
  const atomics = Object.create(Atomics);
  atomics.waitAsync = (...args) => {
    const result = Atomics.waitAsync(...args);
    assert.equal(result.async, true);
    waits.push(args[3]);
    return result;
  };
  const box = vm.createContext({ console, WebAssembly, Promise, Atomics: atomics, performance, setTimeout: () => { ++made; }, clearTimeout() {}, MessageChannel: class { constructor() { ++made; } } });
  vm.runInContext(libraries, box);
  vm.runInContext('L.swg_frame_js_quiet(1)', box);
  const frame = vm.runInContext('SWGFRAME', box);
  assert.equal(frame.quiet, true);
  for (let i = 0; i < 50; ++i) assert.equal(await frame.trip(), 'ok');
  assert.equal(await frame.still(5), 'timed-out');
  assert.deepEqual(waits, [...Array(50).fill(undefined), 5]);
  assert.equal(made, 0);
  vm.runInContext('L.swg_frame_js_quiet(0)', box);
  assert.equal(frame.quiet, false);
  assert.match(source('graphics/webgl/draw/State.inc'), /getKeyBool\("Direct3d9","quietFrameWait",false\)/);
});

test('game controllers: no look per picture without one, every picture with one', () => {
  const text = source('platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js');
  const from = text.indexOf('    // game controllers\n    if (typeof navigator'), to = text.indexOf('    // display mode: canvas size', from);
  assert.ok(from > 0 && to > from);
  const events = {}, pictures = []; let seconds = [], looks = 0, pad = false, living = true;
  const SWGDI = { pads: [], config: (name, value) => value, pollPads() { ++looks; SWGDI.pads[0] = pad ? {} : null; } };
  new Function('SWGDI', 'on', 'window', 'document', 'navigator', 'alive', 'requestAnimationFrame', 'setInterval', 'clearInterval', '_swg_dinput_web_pad_connect', text.slice(from, to))(
    SWGDI, (target, name, f) => { (events[name] ??= []).push(f); }, {}, {}, { getGamepads() {} }, () => living, f => pictures.push(f), f => seconds.push(f), () => { seconds = []; }, () => {});
  const count = n => { looks = 0; for (let i = 0; i < n; ++i) pictures.splice(0).forEach(f => f()); return looks; };
  const second = () => seconds.slice().forEach(f => f()), connect = () => events.gamepadconnected.forEach(f => f());
  count(3);
  assert.equal(count(600), 0);
  second(); assert.equal(looks, 1);
  pad = true; connect(); assert.equal(count(600), 600);
  connect(); assert.equal(count(10), 10, 'a second connect event does not double the looks');
  pad = false; count(2); assert.equal(count(100), 0, 'it stops when the controller is gone');
  pad = true; second(); assert.equal(count(10), 10, 'a controller whose event was missed is found within a second');
  living = false; count(3); second(); assert.equal(seconds.length + pictures.length, 0, 'it ends with the game');
});
