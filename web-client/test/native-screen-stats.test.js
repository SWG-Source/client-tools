import assert from 'node:assert/strict';
import test from 'node:test';
import { screenSnapshot } from '../public/native/boot.mjs';

const valid = { active: true, displayMs: 4, id: 1, shown: 0, failed: 0, width: 0, height: 0 };

test('display snapshots are passive, frozen and detached from subsequent frames', () => {
  const state = { ...valid, displayMs: 3.93, error: 'private', buffer: new Uint8Array(5),
    detach() { throw Error('do not touch the renderer'); } };
  const module = { swgScreen: state };
  const first = screenSnapshot(module);
  assert.ok(Object.isFrozen(first));
  assert.deepEqual(first, valid);
  Object.assign(state, { width: 3840, height: 2160, shown: 5, failed: 1, active: false });
  assert.deepEqual(screenSnapshot(module), { ...valid, width: 3840, height: 2160, shown: 5, failed: 1, active: false });
  assert.deepEqual(first, valid);
  module.swgScreen = { ...valid, id: 2 };
  assert.equal(screenSnapshot(module).id, 2);
});

test('unattached, incomplete and ill-typed counters yield no sample or private detail', () => {
  for (const module of [undefined, null, {}, { swgScreen: null }, { swgScreen: {} },
    { swgScreen: Object.create(valid) }, Object.create({ swgScreen: valid })])
    assert.equal(screenSnapshot(module), null);
  for (const k of Object.keys(valid)) {
    for (const bad of [undefined, -1, NaN, Infinity, 'private', {}, []])
      assert.equal(screenSnapshot({ swgScreen: { ...valid, [k]: bad } }), null);
  }
  assert.equal(screenSnapshot({ swgScreen: { ...valid, shown: 0.5 } }), null);
  assert.equal(screenSnapshot({ swgScreen: { ...valid, width: Number.MAX_SAFE_INTEGER + 1 } }), null);
});

test('sampling never invokes accessors and tolerates a disposed module', () => {
  let reads = 0;
  const bad = { get() { reads++; throw Error('reading is forbidden'); } };
  assert.equal(screenSnapshot(Object.defineProperty({}, 'swgScreen', bad)), null);
  assert.equal(screenSnapshot({ swgScreen: Object.defineProperty({ ...valid }, 'shown', bad) }), null);
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.equal(screenSnapshot(proxy), null);
  assert.equal(reads, 0);
});
