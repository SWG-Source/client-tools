import test from 'node:test';
import assert from 'node:assert/strict';
import { bindArchives } from '../public/native/boot.mjs';

const file = { name: 'base.toc', id: 'a'.repeat(32), bytes: 72, priority: 0 };
const loose = { name: 'defaultLights.iff', id: 'b'.repeat(32), bytes: 24 };
const catalog = { version: 1, edition: 'source', files: [file], playerFiles: [loose] };

// Model just the live allocation. A high address should not require a
// multi-gigabyte allocation in every developer's test run.
function runtime(p, available) {
  const calls = [], freed = [], writes = [];
  let generation = 0;
  return {
    calls, freed, writes,
    get HEAPU8() {
      const current = generation;
      return {
        byteLength: Number(p) + available,
        set(bytes, pos) {
          assert.equal(current, generation, 'stale heap view');
          writes.push([pos, new TextDecoder().decode(bytes)]);
        },
      };
    },
    _malloc: size => { assert.equal(size, 296); return p; },
    _free: ptr => freed.push(ptr),
    _swg_archive_count: () => calls.length,
    _swg_archive_add(name, id, size) {
      calls.push([name, id, size]);
      generation++;
      return 1;
    },
    _swg_archive_seal: () => calls.length,
  };
}

test('Memory64 retains high address bits for both archive and loose registrations across heap growth', () => {
  const p = 0x100000080n;
  const m = runtime(p, 296);
  assert.deepEqual(bindArchives(m, catalog), [{ name: file.name, priority: 0 }]);
  assert.deepEqual(m.calls, [file, loose].map(row => [p, p + 260n, row.bytes]));
  assert.deepEqual(m.writes, [file, loose].flatMap(row => [
    [Number(p), row.name + '\0'], [Number(p) + 260, row.id + '\0'],
  ]));
  assert.deepEqual(m.freed, [p]);
});

test('Memory64 rejects a truncated or inexact staging range before the first write', () => {
  for (const [p, available] of [[0x100000080n, 295], [2n ** 53n + 1n, 512], [-1n, 512]]) {
    const m = runtime(p, available);
    assert.throws(() => bindArchives(m, catalog), /archive staging/);
    assert.deepEqual(m.calls, []);
    assert.deepEqual(m.writes, []);
    assert.deepEqual(m.freed, [p]);
  }
});

test('a rejected registration releases the original pointer without sealing a partial catalog', () => {
  const p = 0x100000080n;
  const m = runtime(p, 296);
  m._swg_archive_add = () => 0;
  m._swg_archive_seal = () => assert.fail('unexpected seal');
  assert.throws(() => bindArchives(m, catalog), /cannot register/);
  assert.deepEqual(m.freed, [p]);
});
