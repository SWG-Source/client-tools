import test from 'node:test';
import assert from 'node:assert/strict';
import { WorldSpatialIndex } from '../lib/parity/world-tier0.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import { ContainerViewModel, NpcConversationModel } from '../lib/parity/gameplay-workflows.js';
import {
  ATTRIBUTES,
  HAM_POOL_INDICES,
  VITAL_POOL_INDICES,
  POSTURES,
  classifyConLevel,
  computeHamPoolState,
} from '../lib/parity/combat-state-rules.js';
import { SuiPageRegistry } from '../lib/parity/sui-page-model.js';
import { RadialMenuTree } from '../lib/parity/radial-examine-models.js';
import { createLiveBridgeOrchestrator } from '../lib/parity/live-bridge-orchestrator.js';

test('RT-19-01: WorldSpatialIndex bounds queryVisibleCells and queryCellsInRect', () => {
  const idx = new WorldSpatialIndex({ cellSize: 128, maxQueryCells: 64 });
  assert.throws(() => idx.queryVisibleCells(0, 0, 10000), RangeError);
  assert.throws(() => idx.queryCellsInRect(0, 0, 100, 100), RangeError);
  assert.throws(() => idx.queryVisibleCells(Number.MAX_SAFE_INTEGER, 0, 1), RangeError);
  assert.throws(() => idx.queryCellsInRect(0, 0, Number.MAX_SAFE_INTEGER, 0), RangeError);
  assert.throws(() => idx.queryCellsInRect(0.5, 0, 1, 1), RangeError);

  const ok = idx.queryVisibleCells(0, 0, 1);
  assert.equal(ok.cells.length, 9);
  const okExact = idx.queryCellsInRect(0, 0, 7, 7);
  assert.equal(okExact.cells.length, 64);
  assert.throws(() => idx.queryCellsInRect(0, 0, 8, 7), RangeError);
});

test('RT-19-02: ParityEntityStore.spawn rejects cycles for existing IDs and #removeHard re-roots children to "0"', () => {
  const store = new ParityEntityStore();
  assert.equal(store.spawn({ id: '10' }).ok, true);
  assert.equal(store.spawn({ id: '20', parent: '10' }).ok, true);

  // Respawning '10' under its own descendant '20' must fail before removing '10'.
  assert.deepEqual(store.spawn({ id: '10', parent: '20' }), { ok: false, reason: 'cycle' });
  assert.equal(store.snapshotEntity('10').present, true);
  assert.equal(store.snapshotEntity('20').parent, '10');

  // Hard-destroying parent re-roots child to '0' (not null).
  assert.deepEqual(store.destroy('10'), { ok: true, evicted: true });
  assert.equal(store.snapshotEntity('20').parent, '0');
  assert.deepEqual(store.setParent('20', '0'), { ok: true, changed: false });
});

test('RT-19-03: ParityEntityStore.applyMotion preserves sequence guard when omitted', () => {
  const store = new ParityEntityStore();
  store.spawn({ id: '30', position: { x: 0, y: 0, z: 0 } });

  const m1 = store.applyMotion('30', { sequence: 50, position: { x: 1, y: 0, z: 0 }, at: 1 });
  assert.equal(m1.ok, true);
  assert.equal(m1.sequence, 50);

  // Omitting sequence must NOT clear item.sequence.
  const m2 = store.applyMotion('30', { position: { x: 2, y: 0, z: 0 }, at: 2 });
  assert.equal(m2.ok, true);
  assert.equal(m2.sequence, 50);

  // Stale replay must still be rejected.
  assert.deepEqual(
    store.applyMotion('30', { sequence: 1, position: { x: 3, y: 0, z: 0 }, at: 3 }),
    { ok: false, reason: 'staleSequence' },
  );

  // Explicit resetSequence or sequence: null clears the sequence guard.
  const m3 = store.applyMotion('30', { sequence: null, position: { x: 4, y: 0, z: 0 }, at: 4 });
  assert.equal(m3.ok, true);
  assert.equal(m3.sequence, null);
  assert.equal(store.applyMotion('30', { sequence: 1, position: { x: 5, y: 0, z: 0 }, at: 5 }).ok, true);
});

test('RT-19-04: ContainerViewModel enforces capacity in setItem and clears parentId on non-recursive close', () => {
  const cvm = new ContainerViewModel();
  assert.equal(cvm.open({ containerId: '1', capacity: 10 }).ok, true);
  assert.deepEqual(
    cvm.setItem({ containerId: '1', itemId: '9', volume: 9999 }),
    { ok: false, reason: 'capacityExceeded' },
  );
  assert.equal(cvm.setItem({ containerId: '1', itemId: '9', volume: 7 }).ok, true);
  assert.deepEqual(
    cvm.setItem({ containerId: '1', itemId: '10', volume: 4 }),
    { ok: false, reason: 'capacityExceeded' },
  );
  // Updating existing item replaces its volume instead of double-counting.
  assert.equal(cvm.setItem({ containerId: '1', itemId: '9', volume: 10 }).ok, true);
  // Explicit serverOverride bypasses client-side cap.
  assert.equal(cvm.setItem({ containerId: '1', itemId: '11', volume: 5, serverOverride: true }).ok, true);

  // Non-recursive close clears dangling parentId on children.
  assert.equal(cvm.open({ containerId: '2', parentId: '1', capacity: 10 }).ok, true);
  assert.deepEqual(cvm.close('1'), { closed: 1 });
  assert.equal(cvm.open({ containerId: '1', parentId: '2', capacity: 10 }).ok, true);
});

test('RT-19-05: NpcConversationModel validates speaker id and life uniformly across events', () => {
  const npc = new NpcConversationModel({ maxRange: 6 });
  assert.equal(npc.beginOpen({ targetId: '10', targetLife: 99, range: 2 }).ok, true);

  // Explicit targetLife requires matching life on npcStart.
  assert.deepEqual(npc.receive({ type: 'npcStart', id: '10' }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcStart', id: '10', life: 1 }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.equal(npc.receive({ type: 'npcStart', id: '10', life: 99, range: 2 }).ok, true);

  // Mismatched speaker id/life rejected on npcText, npcChoices, npcInvalid, and npcStop (including empty id).
  assert.deepEqual(npc.receive({ type: 'npcText', id: '999', life: 1, value: 'spoofed' }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcText', id: '10', life: 1, value: 'spoofed' }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcText', id: '', value: 'spoofed' }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcChoices', id: '999', choices: ['x'] }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcInvalid', life: 1 }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcStop', id: '' }), { ok: false, reason: 'mismatchedSpeaker' });
  assert.deepEqual(npc.receive({ type: 'npcStop', id: '10', life: 1 }), { ok: false, reason: 'mismatchedSpeaker' });

  // Matching event without redundant id/life continues to succeed.
  assert.equal(npc.receive({ type: 'npcText', value: 'Legit line' }).ok, true);
  assert.equal(npc.receive({ type: 'npcStop', id: '10', life: 99, final: 'Bye' }).ok, true);
});

test('RT-19-06: combat-state-rules preserves wire enums, adds VITAL_POOL_INDICES, fixes con gap, supports NGE posture/Health incap', () => {
  assert.deepEqual(HAM_POOL_INDICES, [ATTRIBUTES.Health, ATTRIBUTES.Action, ATTRIBUTES.Mind]);
  assert.deepEqual(VITAL_POOL_INDICES, [ATTRIBUTES.Health, ATTRIBUTES.Action]);

  // Mid-table gap must fall back to DEFAULT_CON_DELTA_TIERS instead of falsely returning 'gray' / source: 'table'.
  const gapRes = classifyConLevel(50, 50, {
    conTable: [
      { playerLevel: 1, thresholds: [1] },
      { playerLevel: 90, thresholds: [80] },
    ],
  });
  assert.equal(gapRes.tier, 'white');
  assert.equal(gapRes.source, 'fallback');

  // NGE incapacitation options: Mind/Action pools do not incapacitate; posture takes precedence.
  assert.equal(computeHamPoolState(0, 100, 0, { poolIndex: ATTRIBUTES.Mind }).incapacitated, false);
  assert.equal(computeHamPoolState(0, 100, 0, { poolIndex: ATTRIBUTES.Action }).incapacitated, false);
  assert.equal(computeHamPoolState(0, 100, 0, { poolIndex: ATTRIBUTES.Health }).incapacitated, true);
  assert.equal(computeHamPoolState(0, 100, 0, { posture: POSTURES.Upright }).incapacitated, false);
  assert.equal(computeHamPoolState(100, 100, 0, { posture: POSTURES.Incapacitated }).incapacitated, true);
  assert.equal(computeHamPoolState(100, 100, 100, { useWounds: false }).effectiveMax, 100);
});

test('RT-19-07: SuiPageRegistry preserves updatedAtMs when nowMs is omitted on SuiUpdatePageMessage', () => {
  const reg = new SuiPageRegistry({ pageTtlMs: 5000 });
  assert.equal(
    reg.apply({ type: 'SuiCreatePageMessage', pageData: { pageId: 1, pageName: 'Test', commands: [] } }, { nowMs: 10000 }).applied,
    true,
  );
  assert.equal(reg.getPage(1).updatedAtMs, 10000);

  assert.equal(
    reg.apply({ type: 'SuiUpdatePageMessage', pageData: { pageId: 1, commands: [] } }).applied,
    true,
  );
  assert.equal(reg.getPage(1).updatedAtMs, 10000);
  assert.equal(reg.pruneExpired(10001), 0);
  assert.equal(reg.pruneExpired(15000), 1);
});

test('RT-19-09: RadialMenuTree detects cycles/orphans past maxDepth and flattens iteratively', () => {
  const cyclic = RadialMenuTree.build(
    [
      { id: 1, parent: 2, menuItemType: 7, flags: 1, label: 'a' },
      { id: 2, parent: 1, menuItemType: 7, flags: 1, label: 'b' },
      { id: 3, parent: 2, menuItemType: 7, flags: 1, label: 'c' },
      { id: 4, parent: 3, menuItemType: 7, flags: 1, label: 'd' },
      { id: 5, parent: 4, menuItemType: 7, flags: 1, label: 'e' },
    ],
    { maxDepth: 1 },
  );
  assert.equal(cyclic.size, 0);
  assert.ok(cyclic.rejectedReasons.includes('cycle'));

  // Preserves exact pre-order DFS on deep chains without recursion.
  const chainEntries = [];
  for (let i = 1; i <= 255; i += 1) {
    chainEntries.push({ id: i, parent: i - 1, menuItemType: 7, flags: 1, label: String(i) });
  }
  const chain = RadialMenuTree.build(chainEntries, { maxDepth: 300, maxEntries: 255 });
  const flat = chain.flatten();
  assert.equal(flat.length, 255);
  assert.equal(flat[0].id, 1);
  assert.equal(flat[254].id, 255);
});

test('RT-17-01 / RT-17-09 / RT-29-05 / RT-29-06: orchestrator hardens dispatchAction, freezes getTierSnapshot, surfaces resetErrors, fixes didApply', () => {
  const orch = createLiveBridgeOrchestrator({
    overrides: {
      hud: {
        applyPacket() { return { ok: true, handled: false }; },
        applyMessage() { return { ok: true, handled: false }; },
        getSnapshot() { return { ok: true }; },
        reset() { throw new Error('hud reset boom'); },
      },
      economy: {
        applyPacket() { return { ok: true, handled: false }; },
        applyMessage() { return { ok: true, handled: false }; },
        getSnapshot() { return { nested: { a: 1 } }; },
        reset() {},
      },
    },
  });

  // RT-17-01 / RT-29-05: lifecycle methods blocked in dispatchAction.
  const blocked = [
    'applyMessage',
    'applyPacket',
    'reset',
    'subscribe',
    'getSnapshot',
    'ingestPacket',
    'tick',
    'dispose',
    'destroy',
  ];
  for (const method of blocked) {
    const res = orch.dispatchAction('combat', method);
    assert.equal(res.ok, false, `expected ${method} to be blocked`);
  }

  // RT-17-09: getTierSnapshot returns deep-frozen snapshots.
  const sessionSnap = orch.getTierSnapshot('session');
  assert.equal(Object.isFrozen(sessionSnap), true);
  const econSnap = orch.getTierSnapshot('economy');
  assert.equal(Object.isFrozen(econSnap), true);
  assert.equal(Object.isFrozen(econSnap.nested), true);

  // RT-29-06: { ok: true, handled: false } is not counted as routed.
  const msgRes = orch.ingestMessage({ type: 'UnrelatedMessage' });
  assert.equal(msgRes.routed.includes('economy'), false);

  // RT-17-09: reset() exposes collected errors on returned snapshot.
  const resetSnap = orch.reset();
  assert.equal(Array.isArray(resetSnap.resetErrors), true);
  assert.equal(resetSnap.resetErrors.length, 1);
  assert.equal(resetSnap.resetErrors[0].tier, 'hud');
});
