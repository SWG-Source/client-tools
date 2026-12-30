// The page's parts reader and the gateway's record filter against a hand-made engine block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PERF_BLOCK, PERF_PARTS, createFrameRecorder, perfParts } from '../public/native/perf.mjs';
import { cleanRecord } from '../lib/native-perf-log.js';

function engine({ parts = true } = {}) {
  const cap = 64, base = 4096, area = base + PERF_BLOCK.frames + cap * 12 + 8;
  const memory = { buffer: new SharedArrayBuffer(area + PERF_PARTS.hitch + 64 * 200) };
  new Uint32Array(memory.buffer, base, 3).set([PERF_BLOCK.MAGIC, 1, cap]);
  const u = new Uint32Array(memory.buffer, area, 8);
  if (parts) u.set([PERF_PARTS.MAGIC, 1, PERF_PARTS.names.length, PERF_PARTS.counts.length, 64]);
  const total = new Float64Array(memory.buffer, area + 32, 49);
  const ring = new Float32Array(memory.buffer, base + PERF_BLOCK.frames, cap * 3), head = new Uint32Array(memory.buffer, base, 4);
  const hu = new Uint32Array(memory.buffer, area + 424, 64 * 50), hf = new Float32Array(memory.buffer, area + 424, 64 * 50);
  return {
    module: { wasmMemory: memory, _swg_perf_block: () => base }, u,
    frame(split) {
      if (u[5] !== 1) return;
      const ms = Object.values(split).reduce((a, b) => a + b, 0);
      ring[head[3] & 63] = ms; head[3]++;
      total[0]++;
      for (const [k, v] of Object.entries(split)) total[1 + PERF_PARTS.names.indexOf(k)] += v;
      total[33] += 300;
      if (ms > 1000 / 30) {
        const at = (u[7] % 64) * 50; hf.fill(0, at, at + 50); hu[at] = total[0]; hf[at + 1] = ms;
        for (const [k, v] of Object.entries(split)) hf[at + 2 + PERF_PARTS.names.indexOf(k)] = v;
        hf[at + 34] = 300; u[7]++;
      }
    },
  };
}

test('perf parts: asks the engine, reads per-frame parts, counts and every slow frame', () => {
  const e = engine();
  const p = perfParts(e.module);
  assert.equal(e.u[5], 1);
  for (let i = 0; i < 9; i++) e.frame({ network: 2, culling: 8, present: 5 });
  e.frame({ network: 42, culling: 8, present: 5 });
  const r = p.read();
  assert.deepEqual(r.parts, { network: 6, culling: 8, present: 5 });
  assert.equal(r.counts.draws, 3000);
  assert.equal(r.slow.length, 1);
  assert.deepEqual(r.slow[0].slice(0, 2), [10, 55]);
  assert.equal(r.slow[0][2 + PERF_PARTS.names.indexOf('network')], 42);
  assert.equal(p.read().frames, 0);
  for (let i = 0; i < 100; i++) e.frame({ culling: 40 });
  const many = p.read();
  assert.equal(many.slow.length + many.missed, 100);
  p.stop();
  assert.equal(e.u[5], 0);
});

test('perf parts: an engine without them still records', () => {
  assert.equal(perfParts(engine({ parts: false }).module), null);
  assert.equal(perfParts({}), null);
});

test('perf parts: recorder lines survive the gateway filter, free text does not', () => {
  const e = engine(), lines = [];
  let tick, t = 0;
  const win = { setInterval: f => { tick = f; return 1; }, clearInterval() {} };
  const rec = createFrameRecorder({ module: e.module, win, doc: null, now: () => t, sink: l => lines.push(...l), flushEvery: 1 }).start();
  rec.mark('running'); tick();
  for (let i = 0; i < 30; i++) e.frame({ culling: 30, network: i === 3 ? 20 : 1 });
  t = 1000; tick(); rec.stop();
  const s = cleanRecord(lines.filter(l => l.type === 's').at(-1)), slow = cleanRecord(lines.find(l => l.type === 'slow'));
  const sum = Object.values(s.parts).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - (30 * 30 + 29 + 20) / 30) < 0.05);
  assert.equal(slow.rows.length, 1);
  assert.equal(slow.rows[0].length, 2 + PERF_PARTS.names.length + PERF_PARTS.counts.length);
  assert.deepEqual(cleanRecord({ type: 's', parts: { network: 'Bob', 'a b': 1, ok: 2 } }), { type: 's', parts: { ok: 2 } });
  assert.deepEqual(cleanRecord({ type: 'slow', rows: [[1, 'Bob'], [1, 2]] }), { type: 'slow', rows: [[1, 2]] });
});
