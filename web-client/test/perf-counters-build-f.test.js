// Build F's engine reports four more counters after the first ten; the page must name them and the gateway keep them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PERF_BLOCK, PERF_PARTS, perfParts } from '../public/native/perf.mjs';
import { cleanRecord } from '../lib/native-perf-log.js';

const NEW = ['files', 'fileBytes', 'objectsMade', 'meshRebuilds'];

function engine(counters) {
  const cap = 64, base = 4096, area = base + PERF_BLOCK.frames + cap * 12 + 8;
  const memory = { buffer: new SharedArrayBuffer(area + PERF_PARTS.hitch + 64 * PERF_PARTS.HITCH_BYTES) };
  new Uint32Array(memory.buffer, base, 3).set([PERF_BLOCK.MAGIC, 1, cap]);
  const u = new Uint32Array(memory.buffer, area, 8);
  u.set([PERF_PARTS.MAGIC, 1, PERF_PARTS.names.length, counters, 64]);
  const total = new Float64Array(memory.buffer, area + PERF_PARTS.frames, 1 + PERF_PARTS.SLOT_CAP + PERF_PARTS.COUNTER_CAP);
  const hu = new Uint32Array(memory.buffer, area + PERF_PARTS.hitch, 64 * 50), hf = new Float32Array(memory.buffer, area + PERF_PARTS.hitch, 64 * 50);
  return {
    module: { wasmMemory: memory, _swg_perf_block: () => base },
    frame(ms, extra) {
      total[0]++;
      total[1 + PERF_PARTS.names.indexOf('culling')] += ms;
      extra.forEach((v, i) => { total[1 + PERF_PARTS.SLOT_CAP + 10 + i] += v; });
      if (ms > 1000 / 30) {
        const at = (u[7] % 64) * 50; hu[at] = total[0]; hf[at + 1] = ms;
        extra.forEach((v, i) => { hf[at + 2 + PERF_PARTS.SLOT_CAP + 10 + i] = v; });
        u[7]++;
      }
    },
  };
}

test('perf counters: the four build F counters follow the first ten, in order', () => {
  assert.deepEqual(PERF_PARTS.counts.slice(10), NEW);
  assert.ok(PERF_PARTS.counts.length <= PERF_PARTS.COUNTER_CAP);
  for (const n of NEW) assert.match(n, /^[A-Za-z]{1,16}$/);
});

test('perf counters: a 14-counter engine is read by name, per second and in slow rows, and survives the gateway', () => {
  const e = engine(14), p = perfParts(e.module);
  e.frame(10, [2, 4096, 3, 1]);
  e.frame(50, [1, 1024, 0, 2]);
  const r = p.read();
  assert.deepEqual({ files: r.counts.files, fileBytes: r.counts.fileBytes, objectsMade: r.counts.objectsMade, meshRebuilds: r.counts.meshRebuilds },
    { files: 3, fileBytes: 5120, objectsMade: 3, meshRebuilds: 3 });
  assert.equal(r.slow.length, 1);
  assert.deepEqual(r.slow[0].slice(-4), [1, 1024, 0, 2]);
  const s = cleanRecord({ type: 's', counts: r.counts }), slow = cleanRecord({ type: 'slow', rows: r.slow });
  assert.equal(s.counts.meshRebuilds, 3);
  assert.equal(slow.rows[0].length, 2 + PERF_PARTS.names.length + 14);
  p.stop();
});

test('perf counters: a 10-counter engine (build E) still reads, without the new names', () => {
  const e = engine(10), p = perfParts(e.module);
  e.frame(10, [5, 5, 5, 5]);
  const r = p.read();
  for (const n of NEW) assert.equal(r.counts[n], undefined);
  p.stop();
});
