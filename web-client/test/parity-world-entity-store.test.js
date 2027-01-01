import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ParityEntityStore,
  SUBSYSTEM_SLOTS,
} from '../lib/parity/world-entity-store.js';

test('ParityEntityStore assigns monotonic opaque lifetimes that never reuse across destroy or clear', () => {
  const store = new ParityEntityStore();
  const s1 = store.spawn({ id: '100', template: 'object/creature/player/shared_human_male.iff', position: { x: 1, y: 2, z: 3 } });
  assert.equal(s1.ok, true);
  assert.equal(s1.life, 1);

  const byLife1 = store.resolveByLife(s1.life);
  assert.equal(byLife1.id, '100');
  // Mutating returned snapshot cannot corrupt store state
  byLife1.position.x = 9999;
  assert.equal(store.snapshotEntity('100').position.x, 1);

  // Respawn with same NetworkId produces a new lifetime and invalidates old life
  const s2 = store.spawn({ id: '100', template: 'object/creature/player/shared_human_male.iff' });
  assert.equal(s2.life, 2);
  assert.equal(store.resolveByLife(s1.life), null);
  assert.equal(store.resolveByLife(s2.life).id, '100');

  // Clear preserves monotonic lifetime counter across zone transitions
  store.clear();
  assert.equal(store.size, 0);
  assert.equal(store.resolveByLife(s2.life), null);
  const s3 = store.spawn({ id: '100' });
  assert.equal(s3.life, 3);
  assert.equal(store.lastLife, 3);
});

test('ParityEntityStore enforces cycle rejection, depth limits, and child bounds', () => {
  const store = new ParityEntityStore({ maxDepth: 2, maxChildren: 2 });
  store.spawn({ id: '1' });
  store.spawn({ id: '2', parent: '1' });
  store.spawn({ id: '3', parent: '2' });

  // Direct self-cycle & 3-node ancestor cycle rejected
  assert.deepEqual(store.setParent('1', '1'), { ok: false, reason: 'cycle' });
  assert.deepEqual(store.setParent('1', '3'), { ok: false, reason: 'cycle' });
  assert.deepEqual(store.setParent('2', '3'), { ok: false, reason: 'cycle' });

  // Max depth (0=1, 1=2, 2=3 -> 4 under 3 would be depth 3)
  assert.deepEqual(store.spawn({ id: '4', parent: '3' }), { ok: false, reason: 'maxDepthExceeded' });

  // Subtree height check prevents reparenting an existing chain beyond maxDepth
  store.spawn({ id: '10' });
  store.spawn({ id: '11', parent: '10' });
  assert.deepEqual(store.setParent('10', '2'), { ok: false, reason: 'maxDepthExceeded' });

  // Max children per node
  store.spawn({ id: '20' });
  assert.equal(store.spawn({ id: '21', parent: '20' }).ok, true);
  assert.equal(store.spawn({ id: '22', parent: '20' }).ok, true);
  assert.deepEqual(store.spawn({ id: '23', parent: '20' }), { ok: false, reason: 'maxChildrenReached' });

  assert.equal(store.getChildren('20').length, 2);
});

test('ParityEntityStore handles wrap-aware uint32 motion, cell transitions, and warp detection', () => {
  const store = new ParityEntityStore({ warpDistance: 20 });
  const { life } = store.spawn({ id: '50', position: { x: 0, y: 0, z: 0 }, cell: '0' });

  // First sample near uint32 max
  const m1 = store.applyMotion('50', { sequence: 0xfffffff0, position: { x: 5, y: 0, z: 0 }, speed: 4, at: 1 });
  assert.equal(m1.ok, true);
  assert.equal(m1.warped, false);

  // Duplicate and older samples rejected
  assert.deepEqual(store.applyMotion('50', { sequence: 0xfffffff0, position: { x: 6, y: 0, z: 0 } }), { ok: false, reason: 'staleSequence' });
  assert.deepEqual(store.applyMotion('50', { sequence: 0xffffffef, position: { x: 6, y: 0, z: 0 } }), { ok: false, reason: 'staleSequence' });

  // Sample wrapping across 0xffffffff -> 5 is accepted!
  const m2 = store.applyMotion('50', { sequence: 5, position: { x: 10, y: 0, z: 0 }, speed: 4, at: 2 });
  assert.equal(m2.ok, true);
  assert.equal(m2.sequence, 5);
  assert.equal(m2.warped, false);

  // Big jump inside same cell triggers warp flag
  const m3 = store.applyMotion('50', { sequence: 6, position: { x: 100, y: 0, z: 0 }, speed: 0, at: 3 });
  assert.equal(m3.ok, true);
  assert.equal(m3.warped, true);

  // Cell transition updates cellIndex and does not falsely flag warp
  const m4 = store.applyMotion('50', { sequence: 7, cell: '777', position: { x: 0, y: 0, z: 0 }, at: 4 });
  assert.equal(m4.ok, true);
  assert.equal(m4.cellChanged, true);
  assert.equal(m4.warped, false);
  assert.equal(store.queryInCell('0').length, 0);
  assert.equal(store.queryInCell('777').length, 1);

  // Stale lifetime guard
  assert.deepEqual(store.applyMotion('50', { life: life + 99, position: { x: 1, y: 1, z: 1 } }), { ok: false, reason: 'staleLife' });
});

test('ParityEntityStore manages typed subsystem slots with detached clones', () => {
  const store = new ParityEntityStore();
  const { life } = store.spawn({ id: '90' });

  assert.equal(SUBSYSTEM_SLOTS.length, 10);
  assert.deepEqual(store.setSubsystem('90', 'unknownSlot', {}), { ok: false, reason: 'invalidSlot' });

  const attrs = { health: 100, action: 80 };
  assert.equal(store.setSubsystem('90', 'attributes', attrs, { life }).ok, true);
  attrs.health = 0; // external mutation must not leak into store
  assert.equal(store.getSubsystem('90', 'attributes').health, 100);

  // Merge update
  store.setSubsystem('90', 'attributes', { mind: 50 }, { merge: true });
  assert.deepEqual(store.getSubsystem('90', 'attributes'), { health: 100, action: 80, mind: 50 });

  // Setting baselines flips ready = true
  assert.equal(store.snapshotEntity('90').ready, false);
  store.setSubsystem('90', 'baselines', { count: 3 });
  assert.equal(store.snapshotEntity('90').ready, true);

  // Returned subsystem clone is detached
  const readBack = store.getSubsystem('90', 'attributes');
  readBack.mind = 9999;
  assert.equal(store.getSubsystem('90', 'attributes').mind, 50);

  // Stale life rejected
  assert.equal(store.getSubsystem('90', 'attributes', { life: life + 1 }), null);
});

test('ParityEntityStore supports spatial radius queries, soft destroy, eviction, and entity cap', () => {
  const store = new ParityEntityStore({ maxEntities: 5 });
  store.spawn({ id: '1', position: { x: 0, y: 0, z: 10 }, cell: '0' });
  store.spawn({ id: '2', position: { x: 3, y: 4, z: 0 }, cell: '0' });
  store.spawn({ id: '3', position: { x: 100, y: 0, z: 0 }, cell: '0' });
  store.spawn({ id: '4', position: { x: 1, y: 0, z: 0 }, cell: '88' });
  store.spawn({ id: '5', position: { x: 2, y: 0, z: 0 }, cell: '0' });

  // Scale cap enforced
  assert.deepEqual(store.spawn({ id: '6' }), { ok: false, reason: 'maxEntitiesReached' });

  // 2D radius query sorted by distance
  const hits2d = store.queryInRadius({ x: 0, z: 0, radius: 10, cell: '0' });
  assert.deepEqual(hits2d.map((h) => h.id), ['5', '2', '1']);
  assert.equal(hits2d[0].distance, 2);
  assert.equal(hits2d[1].distance, 3);

  // 3D radius query excludes entity '2' when radius=4 (hypot(3,4,0)=5)
  const hits3d = store.queryInRadius({ x: 0, y: 0, z: 0, radius: 4, cell: '0', use3d: true });
  assert.deepEqual(hits3d.map((h) => h.id), ['5']);

  // Soft destroy hides from queries & life resolution until evicted
  assert.deepEqual(store.destroy('5', { soft: true }), { ok: true, evicted: false });
  assert.equal(store.size, 4);
  assert.equal(store.stats().destroyedCount, 1);
  assert.equal(store.queryInRadius({ x: 0, z: 0, radius: 10, cell: '0' }).some((h) => h.id === '5'), false);

  assert.equal(store.evictDestroyed(), 1);
  assert.equal(store.totalStored, 4);
  assert.equal(store.stats().destroyedCount, 0);
  // Slot freed for spawn
  assert.equal(store.spawn({ id: '6' }).ok, true);
});
