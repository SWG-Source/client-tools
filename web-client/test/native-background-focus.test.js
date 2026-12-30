// Exercise the frame library as linked, using a fake refresh clock and a real shared word.
// No compiler, browser, archives, running server or earlier revision required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = path => readFileSync(new URL('../native/' + path, import.meta.url), 'utf8');
const frameSource = source('platform/wasm/frame/library_swg_frame.js')
  .replace(/\{\{\{ to64\('([^']*)'\) \}\}\}/g, '$1')
  .replace(/\{\{\{ runtimeKeepalive\w+\(\) \}\}\}/g, '');
const turn = () => new Promise(resolve => setImmediate(resolve));

function page({ focused = true, hidden = false, defer = false, windowEvents = true, asyncWait = true,
                shared = false, covered = false } = {}) {
  let now = 0, handle = 0, word, cancelled = 0;
  const frames = new Map(), naps = [], signals = [], timers = [];
  const document = new EventTarget(), window = new EventTarget();
  let observer;
  window.frameElement = {
    inert: covered,
    getAttribute: name => name === 'aria-hidden' ? String(covered) : null
  };
  document.visibilityState = hidden ? 'hidden' : 'visible';
  if (windowEvents) document.hasFocus = () => focused;
  const api = {
    blur() { focused = false; window.dispatchEvent(new Event('blur')); },
    focus() { focused = true; window.dispatchEvent(new Event('focus')); },
    visible(yes) {
      document.visibilityState = yes ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    parked(yes) { window.dispatchEvent(new Event(yes ? 'pagehide' : 'pageshow')); },
    cover(yes) {
      window.frameElement.inert = covered = yes;
      observer?.();
    },
    refresh() {
      assert.equal(frames.size, 1);
      const [id, callback] = frames.entries().next().value;
      frames.delete(id);
      now += 16;
      callback(now);
    },
    register() { context.L.swg_frame_js_visibility(word); },
    get cancelled() { return cancelled; },
    get now() { return now; },
    get requested() { return handle; },
    frames, naps, signals, timers
  };
  const atomics = Object.create(Atomics);
  if (!asyncWait) atomics.waitAsync = undefined;
  atomics.notify = (heap, i) => {
    signals.push(Atomics.load(heap, i));
    return Atomics.notify(heap, i);
  };
  atomics.wait = (heap, i, expected, ms) => {
    if (Atomics.load(heap, i) !== expected) return 'not-equal';
    assert.ok(ms > 0 && ms < 17);
    naps.push(ms);
    if (api.interrupt) {
      const interrupt = api.interrupt;
      delete api.interrupt;
      interrupt();
      now += 0.2;
      return 'ok';
    }
    now += ms;
    return 'timed-out';
  };
  const context = vm.createContext({
    document, window: windowEvents ? window : undefined,
    Module: shared ? { SWG_SHARED_GPU: {} } : {},
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(element) { assert.equal(element, window.frameElement); observer = this.callback; }
      disconnect() { observer = undefined; }
    },
    Atomics: atomics, WebAssembly, ENVIRONMENT_IS_PTHREAD: true,
    HEAP32: new Int32Array(new SharedArrayBuffer(4096)), L: {}, _malloc: () => 1024,
    _swg_frame_js_can_wait: () => 1, err: message => assert.fail(message),
    _swg_frame_js_visibility: pointer => { word = pointer; if (!defer) api.register(); },
    performance: { now: () => now },
    requestAnimationFrame: callback => { frames.set(++handle, callback); return handle; },
    cancelAnimationFrame: id => { if (frames.delete(id)) ++cancelled; },
    setTimeout: callback => timers.push(callback),
    MessageChannel: class {
      constructor() {
        this.port1 = {};
        this.port2 = { postMessage: () => queueMicrotask(() => this.port1.onmessage()) };
      }
    }
  });
  vm.runInContext('var addToLibrary = o => Object.assign(L, o);\n' + frameSource + '\nvar SWGFRAME = L.$SWGFRAME;', context);
  api.frame = context.SWGFRAME;
  api.lib = context.L;
  api.paused = () => Boolean(api.lib.swg_frame_js_hidden());
  return api;
}

test('visible blur pauses and only effective state transitions wake the worker', () => {
  const p = page();
  assert.equal(p.paused(), false);
  p.blur();
  assert.equal(p.paused(), true);
  p.blur();
  p.visible(false);
  p.focus();
  assert.equal(p.paused(), true);
  p.visible(true);
  assert.equal(p.paused(), false);
  assert.deepEqual(p.signals, [1, 0]);
});

test('registration, tab switching and back-forward cache use both visibility and focus', () => {
  const p = page({ focused: false });
  assert.equal(p.paused(), true);
  p.visible(false);
  p.visible(true);
  assert.equal(p.paused(), true);
  p.focus();
  p.parked(true);
  p.focus();
  p.visible(true);
  assert.equal(p.paused(), true);
  p.parked(false);
  assert.equal(p.paused(), false);
  p.visible(false);
  p.parked(false);
  assert.equal(p.paused(), true);
  p.blur();
  p.visible(true);
  assert.equal(p.paused(), true);
  p.focus();
  assert.deepEqual(p.signals, [1, 0, 1, 0, 1, 0]);
});

test('blur interrupts a pending refresh and resume obtains a fresh one', { timeout: 3000 }, async () => {
  const p = page({ defer: true });
  const first = p.frame.wait();
  assert.ok(p.frame.watching);
  p.register();
  await turn();
  assert.ok(p.frame.got);
  p.blur();
  assert.equal(await first, 1);
  for (let i = 0; i < 300; ++i) assert.equal(await p.frame.wait(), 1);
  assert.equal(p.requested, 1);
  assert.equal(p.cancelled, 1);
  assert.equal(p.frames.size, 0);
  assert.equal(p.frame.stats.timeouts, 0);
  assert.ok(p.now >= 4999 && p.now < 5020);
  p.focus();
  const resume = p.frame.wait();
  p.refresh();
  assert.equal(await resume, 1);
  assert.equal(p.frame.away, false);
  assert.equal(p.frame.seen, true);
});

test('waking a first hidden wait before a single refresh is not display failure', async () => {
  const p = page({ hidden: true });
  p.interrupt = () => p.visible(true);
  assert.equal(await p.frame.wait(), 1);
  assert.equal(p.frames.size, 0);
  assert.ok(p.now < 1);
  assert.equal(p.paused(), false);
  const next = p.frame.wait();
  p.refresh();
  assert.equal(await next, 1);
});

test('copy and upload waits remain interruptible without asynchronous atomics', async () => {
  const p = page({ asyncWait: false });
  assert.equal(p.paused(), false);
  p.blur();
  p.lib.swg_frame_js_hold(13);
  p.interrupt = () => p.focus();
  p.lib.swg_frame_js_hold(16);
  assert.ok(p.now < 14);
  p.lib.swg_frame_js_hold(16);
  assert.deepEqual(p.naps, [13, 16]);
  p.visible(false);
  assert.equal(await p.lib.swg_frame_js_nap(), 1);
  assert.equal(p.naps.at(-1), 4);
  p.visible(true);
  assert.equal(p.paused(), false);
});

test('a document without focus APIs retains tab visibility behavior', () => {
  const p = page({ windowEvents: false });
  assert.equal(p.paused(), false);
  p.visible(false);
  assert.equal(p.paused(), true);
  p.visible(true);
  assert.equal(p.paused(), false);
  assert.deepEqual(p.signals, [1, 0]);
});

test('inactive shared panels stay asleep even when the host page stays visible or focus arrives late', () => {
  const a = page({ shared: true }), b = page({ shared: true, covered: true });
  assert.equal(a.paused(), false);
  assert.equal(b.paused(), true);
  b.focus();
  assert.equal(b.paused(), true);
  a.cover(true);
  b.cover(false);
  a.focus();
  assert.equal(a.paused(), true);
  assert.equal(b.paused(), false);
  b.blur();
  b.cover(true);
  b.cover(false);
  assert.equal(b.paused(), true);
  b.focus();
  assert.equal(b.paused(), false);
  b.parked(true);
  b.cover(true);
  b.parked(false);
  assert.equal(b.paused(), true);
  b.cover(false);
  assert.equal(b.paused(), false);
  const normal = page({ covered: true });
  assert.equal(normal.paused(), false);
});

test('a blur and return within one turn do not impersonate a failed display', { timeout: 3000 }, async () => {
  const p = page();
  const first = p.frame.wait();
  p.blur();
  p.focus();
  await turn();
  assert.ok(p.frame.got);
  assert.equal(p.frame.watching, true);
  p.refresh();
  assert.equal(await first, 1);
  const second = p.frame.wait();
  p.blur();
  assert.equal(await second, 1);
  assert.equal(p.frame.stats.timeouts, 0);
});

test('repeated switches leave one watchdog and no extra refreshes', async () => {
  const p = page();
  for (let i = 0; i < 100; ++i) {
    const frame = p.frame.wait();
    p.refresh();
    assert.equal(await frame, 1);
    p.blur();
    await turn();
    assert.equal(await p.frame.wait(), 1);
    p.focus();
    assert.equal(p.frames.size, 0);
  }
  assert.equal(p.timers.length, 1);
  assert.equal(p.signals.length, 200);
});
