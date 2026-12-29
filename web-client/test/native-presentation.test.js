import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';

function sample(ms, shown, change) {
  return [ms, { id: 2, active: true, shown, failed: 0, width: 3840, height: 2160,
    displayMs: 123, ...change }];
}
const active = () => [sample(0, 208), sample(5000, 217), sample(10_000, 222), sample(15_000, 230)];
const reason = rows => evaluatePresentation(rows).reason;
const tool = fileURLToPath(new URL('../tools/check-native-presentation.mjs', import.meta.url));
const invoke = input => spawnSync(process.execPath, [tool], { input, encoding: 'utf8' });

test('progress requires a single active display and a sustained observation interval', () => {
  const good = active();
  const before = structuredClone(good);
  assert.deepEqual(evaluatePresentation(good), {
    ok: true, reason: 'advancing', samples: 4, durationMs: 15_000, shown: 22, failed: 0,
    longestFlatMs: 0, largestGapMs: 5000,
  });
  assert.deepEqual(good, before);
  assert.equal(reason(good.slice(1)), 'insufficient');
  assert.equal(reason([good[0], good.at(-1)]), 'sparse');
  const elapsed = good.map(([t, s]) => [new Date(t).toISOString(), s]);
  assert.deepEqual(evaluatePresentation(elapsed), evaluatePresentation(good));
  assert.equal(reason([good[0], sample(7500, 209), good[3]]), 'advancing');
  assert.equal(reason([good[0], sample(7501, 209), good[3]]), 'sparse');
});

test('a silent freeze fails even with zero display errors or a later recovery', () => {
  const frozen = active().map(([t]) => sample(t, 208));
  const result = evaluatePresentation(frozen);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'stalled');
  assert.equal(result.shown, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.longestFlatMs, 15_000);
  frozen[3][1].shown = 209;
  assert.equal(reason(frozen), 'stalled');
  frozen[2][1].shown = 209;
  assert.equal(reason(frozen), 'advancing');
  frozen[3][1].failed = 1;
  assert.equal(reason(frozen), 'display-error');
});

test('a clean restart, resize or counter rollback requires a fresh window', () => {
  for (const [change, expected] of [
    [{ id: 3 }, 'restarted'], [{ width: 1920 }, 'resized'], [{ height: 1080 }, 'resized'],
    [{ shown: 218 }, 'reset'], [{ displayMs: 120 }, 'reset'], [{ active: false }, 'no-display'],
    [{ width: 0 }, 'no-display'], [{ height: 0 }, 'no-display'], [{ shown: 0 }, 'no-display'],
    [{ failed: Infinity }, 'no-display'], [{ id: '1' }, 'no-display'],
  ]) {
    const rows = active();
    Object.assign(rows.at(-1)[1], change);
    assert.equal(reason(rows), expected);
  }
  const rows = active();
  rows[0][1].failed = 2;
  assert.equal(reason(rows), 'reset');
  for (const [, s] of rows) s.failed = 2;
  assert.equal(reason(rows), 'advancing');
});

test('missing or malformed captures do not count as progress', () => {
  for (const rows of [undefined, null, [], {}, new Array(10_001)]) assert.equal(reason(rows), 'samples');
  for (const row of [null, 0, ['wrong'], [0, {}, 'extra']]) assert.equal(reason([row]), 'shape');
  assert.equal(reason([[1, null]]), 'no-display');
  for (const bad of [NaN, Infinity, -1, 0.1, '', '2000-02-30T01:00:00.000Z', 'some date'])
    assert.equal(reason([sample(bad, 1)]), 'time');
  const rows = active();
  rows[2][0] = rows[1][0];
  assert.equal(reason(rows), 'time');
  rows[2][0]--;
  assert.equal(reason(rows), 'time');
});

test('the command prints only aggregate results and distinguishes stalled from malformed input', () => {
  const rows = active();
  rows[0][1].comment = 'private-contents';
  const pass = invoke(JSON.stringify(rows));
  assert.equal(pass.status, 0);
  assert.deepEqual(JSON.parse(pass.stdout), evaluatePresentation(rows));
  assert.equal(pass.stderr, '');
  for (const [, s] of rows) s.shown = 208;
  const fail = invoke(JSON.stringify(rows));
  assert.equal(fail.status, 1);
  assert.equal(JSON.parse(fail.stdout).reason, 'stalled');
  assert.doesNotMatch(fail.stdout + fail.stderr, /private-contents/);
  for (const malformed of ['private-contents', ' '.repeat(2 ** 20) + '[]']) {
    const r = invoke(malformed);
    assert.equal(r.status, 2);
    assert.doesNotMatch(r.stdout + r.stderr, /private-contents/);
  }
});
