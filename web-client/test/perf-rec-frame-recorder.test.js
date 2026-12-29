import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PERF_BLOCK, browserVersion, createFrameRecorder, frameStats, localSink, perfBlock, pictureOptions,
  rendererString, summaryText,
} from '../public/native/perf.mjs';
import { cleanRecord } from '../lib/native-perf-log.js';

function fakeWin() {
  let t = 0, cb = null, interval = null;
  const win = {
    requestAnimationFrame: f => { cb = f; return 1; },
    cancelAnimationFrame: () => { cb = null; },
    setInterval: f => { interval = f; return 7; },
    clearInterval: () => { interval = null; },
    performance: { memory: { usedJSHeapSize: 50 * 1048576 } },
  };
  return {
    win,
    now: () => t,
    frame(ms) { t += ms; const f = cb; cb = null; f?.(t); },
    second() { interval?.(); },
    get pending() { return Boolean(cb); },
  };
}

function engineModule(cap = 64, withSpeed = true) {
  const bytes = 4096 + PERF_BLOCK.frames + cap * 12 + (withSpeed ? 4 : 0);
  const memory = { buffer: new SharedArrayBuffer(bytes) };
  const base = 4096;
  const u32 = new Uint32Array(memory.buffer, base, 12);
  u32[0] = PERF_BLOCK.MAGIC; u32[1] = PERF_BLOCK.VERSION; u32[2] = cap;
  const frames = new Float32Array(memory.buffer, base + PERF_BLOCK.frames, cap);
  const game = new Float32Array(memory.buffer, base + PERF_BLOCK.frames + cap * 4, cap);
  const present = new Float32Array(memory.buffer, base + PERF_BLOCK.frames + cap * 8, cap);
  const clock = new Float32Array(memory.buffer, base + PERF_BLOCK.clock, 1);
  const header = new Int32Array(memory.buffer, base, 6);
  const planet = new Uint8Array(memory.buffer, base + PERF_BLOCK.planet, PERF_BLOCK.planetBytes);
  const speed = withSpeed ? new Float32Array(memory.buffer, base + PERF_BLOCK.frames + cap * 12, 1) : null;
  if (speed) speed[0] = -1;
  let count = 0;
  return {
    module: { wasmMemory: memory, _swg_perf_block: () => base },
    push(ms, gameMs, presentMs = 2) { frames[count & (cap - 1)] = ms; game[count & (cap - 1)] = gameMs; present[count & (cap - 1)] = presentMs; count++; Atomics.store(header, 3, count); },
    clock(v) { clock[0] = v; },
    flags(v) { Atomics.store(header, 4, v); },
    speed(v) { speed[0] = v; },
    planet(name) { planet.fill(0); for (let i = 0; i < name.length; i++) planet[i] = name.charCodeAt(i); },
  };
}

test('PERF-REC frameStats: median, p99, longest and slow-frame counts', () => {
  const v = new Float32Array(100).fill(16);
  v[10] = 40; v[20] = 120;
  const s = frameStats(v);
  assert.deepEqual(s, { frames: 100, med: 16, p99: 40, max: 120, over33: 2, over100: 1 });
  assert.equal(frameStats(new Float32Array(0)), null);
});

test('PERF-REC page source: one record per second with visibility, memory and its own cost', () => {
  const w = fakeWin();
  const lines = [];
  const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const rec = createFrameRecorder({ module: { HEAPU8: { buffer: { byteLength: 512 * 1048576 } } }, win: w.win, doc, now: w.now,
    sink: l => lines.push(...l), session: { browser: 'Chrome 159' }, flushEvery: 1 }).start();
  for (let i = 0; i < 60; i++) w.frame(16.5);
  w.frame(50);
  w.second();
  const s = lines.find(l => l.type === 's');
  assert.equal(lines[0].type, 'session');
  assert.equal(s.src, 'page');
  assert.equal(s.frames, 60); // the first rAF has no interval
  assert.equal(s.max, 50);
  assert.equal(s.over33, 1);
  assert.equal(s.vis, 'visible');
  assert.equal(s.act, 'loading');
  assert.equal(s.wasmMB, 512);
  assert.equal(s.jsMB, 50);
  assert.ok(Number.isFinite(s.selfUs));
  rec.stop();
  assert.equal(lines.at(-1).type, 'end');
  assert.equal(w.pending, false);
  assert.match(summaryText(rec.summary(), { browser: 'Chrome 159', canvas: 'installed', screen: [1, 1], dpr: 1, jspi: false }), /page frames/);
});

test('PERF-REC engine source: game frames, game-thread time, activity, area and planet from the shared block', () => {
  const w = fakeWin();
  const e = engineModule();
  const lines = [];
  const rec = createFrameRecorder({ module: e.module, win: w.win, doc: null, now: w.now, sink: l => lines.push(...l), flushEvery: 1 }).start();
  rec.mark('running');
  e.flags(PERF_BLOCK.VALID | PERF_BLOCK.AREA | PERF_BLOCK.MOVING | PERF_BLOCK.TOWN | PERF_BLOCK.DIRECT);
  e.speed(1.5);
  e.planet('naboo');
  for (let i = 0; i < 30; i++) e.push(i === 5 ? 110 : 33.3, 12);
  w.second();
  const s = lines.find(l => l.type === 's');
  assert.equal(s.src, 'engine');
  assert.equal(s.frames, 30);
  assert.equal(s.max, 110);
  assert.equal(s.over100, 1);
  assert.deepEqual(s.game, { med: 12, p99: 12, max: 12 });
  assert.deepEqual(s.presentMs, { med: 2, p99: 2, max: 2 });
  assert.equal(s.clock, undefined); // 0: not measured yet
  assert.equal(s.act, 'walking');
  assert.equal(s.area, 'town');
  assert.equal(s.speed, 1.5);
  assert.equal(s.planet, 'naboo');
  assert.equal(s.present, 'direct');
  // Only new frames are counted; a name that is not a planet token is dropped.
  e.flags(PERF_BLOCK.VALID | PERF_BLOCK.LOADING);
  e.speed(-1);
  e.clock(1.5); // the player's game-speed bug: the game clock runs 1.5x real time
  e.planet('Somebody Name');
  e.push(20, 5);
  w.second();
  const s2 = lines.filter(l => l.type === 's')[1];
  assert.equal(s2.frames, 1);
  assert.equal(s2.act, 'loading');
  assert.equal(s2.area, undefined);
  assert.equal(s2.planet, undefined);
  assert.equal(s2.clock, 1.5);
  assert.match(summaryText(rec.summary()), /game clock: 1\.5x real time/);
  assert.deepEqual(cleanRecord({ type: 's', clock: 1.5, presentMs: { med: 1, p99: 2, max: 3 } }), { type: 's', presentMs: { med: 1, p99: 2, max: 3 }, clock: 1.5 });
  rec.stop();
  assert.equal(perfBlock({ _swg_perf_block: () => 0, wasmMemory: e.module.wasmMemory }), null);
  assert.equal(perfBlock({}), null);
});

test('PERF-REC cost: per-frame work stays far under 0.1 ms', () => {
  // Drive the real handler with real time: 120 frames per "second", 200 seconds.
  let cb, interval;
  const win = { requestAnimationFrame: f => { cb = f; return 1; }, cancelAnimationFrame() {}, setInterval: f => { interval = f; return 1; }, clearInterval() {} };
  const rec = createFrameRecorder({ module: {}, win, doc: null, now: () => performance.now(), sink: () => {}, flushEvery: 100 });
  rec.start();
  const start = performance.now();
  let frames = 0;
  for (let s = 0; s < 200; s++) {
    for (let i = 0; i < 120; i++) { cb(performance.now()); frames++; }
    interval();
  }
  const perFrameMs = (performance.now() - start) / frames;
  const self = rec.records().map(r => r.selfUs);
  rec.stop();
  assert.ok(perFrameMs < 0.1, 'per frame ' + perFrameMs + ' ms');
  assert.ok(Math.max(...self) < 100, 'self-reported ' + Math.max(...self) + ' us');
});

test('PERF-REC delivery: loopback posts to its own gateway, other hosts keep records for download', async () => {
  const calls = [];
  const local = localSink({ location: { hostname: '127.0.0.1' }, fetchImpl: async (url, init) => { calls.push([url, init]); }, id: 'abcdabcdabcdabcd' });
  assert.equal(local.mode, 'local');
  local.sink([{ type: 's' }], false);
  assert.equal(calls[0][0], '/native/perf');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0][1].body), { id: 'abcdabcdabcdabcd', lines: [{ type: 's' }] });
  const away = localSink({ location: { hostname: 'game.example' }, fetchImpl: async () => { throw Error('must not post'); } });
  assert.equal(away.mode, 'download');
  away.sink([{ type: 's', t: 1 }]);
  assert.deepEqual(away.kept(), [{ type: 's', t: 1 }]);
});

test('PERF-REC session fields: browser and renderer strings, picture options from an allow-list', () => {
  assert.equal(browserVersion({ userAgentData: { brands: [{ brand: 'Not.A/Brand', version: '99' }, { brand: 'Google Chrome', version: '159' }] } }), 'Google Chrome 159');
  assert.equal(browserVersion({ userAgent: 'Mozilla/5.0 (X11) AppleWebKit/537.36 Chrome/158.0.1.2 Safari/537.36' }), 'Chrome 158');
  let lost = false;
  const gl = {
    RENDERER: 1,
    getExtension: n => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : { loseContext: () => { lost = true; } }),
    getParameter: p => (p === 2 ? 'ANGLE (NVIDIA GeForce RTX 4080)' : 'WebKit WebGL'),
  };
  assert.equal(rendererString(() => ({ getContext: () => gl })), 'ANGLE (NVIDIA GeForce RTX 4080)');
  assert.equal(lost, true);
  assert.equal(rendererString(() => ({ getContext: () => null })), null);
  assert.deepEqual(pictureOptions('?perf=1&quality=window&water=low&user=Some%20Name&present=draw%20now', { edition: 'source' }),
    { water: 'low', quality: 'window', edition: 'source' });
});

test('PERF-REC gateway schema: free text and unknown record types are never stored', () => {
  assert.equal(cleanRecord({ type: 'chat', text: 'x' }), null);
  assert.deepEqual(cleanRecord({ type: 'end', t: 3, who: 'x' }), { type: 'end', t: 3 });
  assert.deepEqual(cleanRecord({ type: 'session', browser: 'Chrome 159', renderer: 'line\nbreak', canvas: 'a/b/x' }), { type: 'session', browser: 'Chrome 159' });
});

// GFX-PRESENT (PERF-REC state): a fake player through the engine block's flags and speed.
function engineRecorder(e) {
  const w = fakeWin();
  const lines = [];
  const rec = createFrameRecorder({ module: e.module, win: w.win, doc: null, now: w.now, sink: l => lines.push(...l), flushEvery: 1 }).start();
  rec.mark('running');
  const step = () => { for (let i = 0; i < 30; i++) e.push(33.3, 10); w.second(); return lines.filter(l => l.type === 's').at(-1); };
  return { rec, step };
}

test('PERF-REC state: a fake player that loads, stands, walks, runs and warps gets the right labels', () => {
  const e = engineModule();
  const { rec, step } = engineRecorder(e);
  const V = PERF_BLOCK.VALID, L = PERF_BLOCK.LOADING, M = PERF_BLOCK.MOVING;
  const cases = [
    ['loading screen', V | L, -1, 'loading', undefined],
    ['standing', V, 0, 'standing', 0],
    ['walking 1.5 m/s', V | M, 1.5, 'walking', 1.5],
    ['running 5.376 m/s', V | M, 5.376, 'running', 5.38],
    ['mount 12 m/s', V | M, 12, 'running', 12],
    ['just warped (speed not measured yet)', V, -1, 'standing', undefined],
    ['loading again', V | L, -1, 'loading', undefined],
  ];
  e.planet('rori');
  for (const [what, flags, speed, act, rec_speed] of cases) {
    e.flags(flags); e.speed(speed);
    const s = step();
    assert.equal(s.src, 'engine', what);
    assert.equal(s.act, what === 'loading screen' || what === 'loading again' ? 'loading' : act, what);
    assert.equal(s.speed, rec_speed, what);
    assert.equal(s.planet, 'rori', what);
    assert.equal(s.area, undefined, what); // the engine has not claimed AREA
    assert.equal(cleanRecord(s).act, act, what);
  }
  rec.stop();
});

test('PERF-REC state: a build without the state writer reports unknown, never standing', () => {
  for (const withSpeed of [true, false]) { // with and without room for the speed field (older v1 engines)
    const e = engineModule(64, withSpeed);
    const { rec, step } = engineRecorder(e);
    e.planet('rori'); // stray bytes must not be reported without VALID
    const s = step();
    assert.equal(s.src, 'engine');
    assert.equal(s.act, 'unknown');
    assert.equal(s.area, undefined);
    assert.equal(s.planet, undefined);
    assert.equal(s.speed, undefined);
    assert.equal(cleanRecord(s).act, 'unknown');
    rec.stop();
  }
});

test('PERF-REC state: an older block without the speed field still labels moving as walking', () => {
  const e = engineModule(64, false);
  const { rec, step } = engineRecorder(e);
  e.flags(PERF_BLOCK.VALID | PERF_BLOCK.MOVING);
  const s = step();
  assert.equal(s.act, 'walking');
  assert.equal(s.speed, undefined);
  rec.stop();
});
