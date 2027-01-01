import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMMAND_ERROR_CODE,
  COMMAND_QUEUE_CONSTANTS,
  ClonedRespawnFlowModel,
  CombatSpamLog,
  CommandQueueModel,
  ConsentPermissionModel,
  ContainerViewModel,
  DPS_TIME_INTERVAL_SEC,
  NpcConversationModel,
  classifyKillMeter,
} from '../lib/parity/gameplay-workflows.js';

// ---------------------------------------------------------------------------
// 1. CommandQueueModel

test('CommandQueueModel tracks enqueue, timers, removal, cooldown reset, and cancellation', () => {
  const q = new CommandQueueModel();
  assert.equal(q.isFull(), false);

  // Auto sequence allocation uses native bit + step of 32
  const e1 = q.enqueue({ commandName: 'attack', commandHash: 0x1111, targetId: '100', cooldownGroup: 7, isPrimary: true, now: 10 });
  const e2 = q.enqueue({ commandName: 'burst', commandHash: 0x2222, targetId: '100', cooldownGroup: 7, isPrimary: true, now: 10 });
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  assert.equal(e1.sequenceId & COMMAND_QUEUE_CONSTANTS.SEQUENCE_NORMAL_BIT, COMMAND_QUEUE_CONSTANTS.SEQUENCE_NORMAL_BIT);
  assert.equal(e2.sequenceId - e1.sequenceId, COMMAND_QUEUE_CONSTANTS.SEQUENCE_INCREMENT_AMOUNT);

  // Duplicate sequence rejection
  assert.deepEqual(
    q.enqueue({ sequenceId: e1.sequenceId, commandName: 'dup', commandHash: 1, now: 10 }),
    { ok: false, reason: 'duplicateSequence' },
  );

  // Apply execute + cooldown timers
  assert.equal(
    q.applyCommandTimer({
      sequenceId: e1.sequenceId,
      cooldownGroup: 7,
      times: {
        execute: { current: 2.0, max: 2.0 },
        cooldown: { current: 8.0, max: 8.0 },
      },
      now: 10,
    }).ok,
    true,
  );
  assert.equal(q.getCooldown(7, 12), 6.0);

  // cancelAll preserves executing head entry (ClientCommandQueue.cpp:780-797)
  const cancelled = q.cancelAll(11);
  assert.equal(cancelled.cleared, 1);
  assert.equal(cancelled.preservedSequenceId, e1.sequenceId);

  // Failed removal resets matching cooldown & execute timer
  const rem = q.remove({
    sequenceId: e1.sequenceId,
    waitTime: 999, // clamped to 60
    status: COMMAND_ERROR_CODE.CEC_TargetRange,
    now: 11,
  });
  assert.equal(rem.removed, true);
  assert.equal(rem.failed, true);
  assert.equal(rem.waitTime, 60);
  assert.equal(rem.cooldownReset, true);
  assert.equal(q.getCooldown(7, 11), 0);

  // Stale/duplicate removal rejected
  assert.deepEqual(q.remove({ sequenceId: e1.sequenceId }), { removed: false, reason: 'staleSequence' });
  assert.deepEqual(
    q.enqueue({ sequenceId: e1.sequenceId, commandName: 'replay', commandHash: 1, now: 12 }),
    { ok: false, reason: 'duplicateSequence' },
  );

  // Failure on an older sequence does NOT wipe a newer command's cooldown
  const a = q.enqueue({ commandName: 'a', commandHash: 1, cooldownGroup: 3, now: 20 });
  const b = q.enqueue({ commandName: 'b', commandHash: 2, cooldownGroup: 3, now: 20 });
  q.applyCommandTimer({ sequenceId: a.sequenceId, cooldownGroup: 3, times: { cooldown: { current: 5, max: 5 } }, now: 20 });
  q.applyCommandTimer({ sequenceId: b.sequenceId, cooldownGroup: 3, times: { cooldown: { current: 10, max: 10 } }, now: 20 });
  const remA = q.remove({ sequenceId: a.sequenceId, status: COMMAND_ERROR_CODE.CEC_Ability, now: 21 });
  assert.equal(remA.cooldownReset, false);
  assert.equal(q.getCooldown(3, 21), 9);

  // Queue depth bound
  const small = new CommandQueueModel({ maxQueueDepth: 2 });
  assert.equal(small.enqueue({ commandName: 'c1', commandHash: 1, now: 0 }).ok, true);
  assert.equal(small.enqueue({ commandName: 'c2', commandHash: 2, now: 0 }).ok, true);
  assert.equal(small.isFull(), true);
  assert.deepEqual(small.enqueue({ commandName: 'c3', commandHash: 3, now: 0 }), { ok: false, reason: 'queueFull' });

  // Input guards
  assert.equal(small.enqueue({ commandName: 'bad\nname', commandHash: 1, now: 0 }).ok, false);
  assert.equal(small.enqueue({ commandName: 'ok', commandHash: 1, params: 'x'.repeat(2000), now: 0 }).ok, false);
  assert.equal(small.enqueue({ commandName: 'ok', commandHash: 1, targetId: 'not-an-id', now: 0 }).ok, false);
  assert.equal(small.enqueue({ commandName: 'ok', commandHash: 1, now: Number.NaN }).ok, false);
});

// ---------------------------------------------------------------------------
// 2. CombatSpamLog + DpsMeter + KillMeter

test('CombatSpamLog bounds entries, filters, computes rolling 10s DPS, and tracks kill meter', () => {
  const log = new CombatSpamLog({ playerId: '100', maxEntries: 10 });

  log.recordCombatSpam({ attacker: '100', defender: '200', success: true, attackName: { text: 'shot' }, finalDamage: 100, critical: true, spamType: 2 }, 1);
  log.recordCombatSpam({ attacker: '200', defender: '100', success: true, attackName: { text: 'bite' }, finalDamage: 40, spamType: 2 }, 2);
  log.recordCombatSpam({ attacker: '100', defender: '200', success: false, dodge: true, attackName: { text: 'shot' }, finalDamage: 0 }, 3);
  log.recordCombatText({ attackerId: '100', defenderId: '200', outputTextOOB: 'CRIT\x07!', r: 300, g: -5, b: 10, flags: 0x1ff }, 4);
  log.recordFlyText({ emitterId: '200', outputTextOOB: 'DODGE', r: 255, g: 255, b: 255, flags: 0x01020304 }, 5);

  const dpsAt5 = log.getDps(5);
  assert.equal(dpsAt5.intervalSec, DPS_TIME_INTERVAL_SEC);
  assert.equal(dpsAt5.dpsDone, 100 / 10);
  assert.equal(dpsAt5.dpsTaken, 40 / 10);
  assert.equal(dpsAt5.totalDamageDone, 100);
  assert.equal(dpsAt5.totalDamageTaken, 40);

  // Rolling window expires after 10s, totals stay
  const dpsAt15 = log.getDps(15);
  assert.equal(dpsAt15.dpsDone, 0);
  assert.equal(dpsAt15.dpsTaken, 0);
  assert.equal(dpsAt15.totalDamageDone, 100);
  assert.equal(dpsAt15.totalDamageTaken, 40);

  // Filters & sanitization
  assert.equal(log.entries({ criticalOnly: true }).length, 1);
  assert.equal(log.entries({ kind: 'flyText' })[0].flags, 0x01020304);
  assert.equal(log.entries({ kind: 'combatText' })[0].flags, 0xff);
  assert.equal(log.entries({ kind: 'combatText' })[0].text, 'CRIT!');
  assert.deepEqual(log.entries({ kind: 'combatText' })[0].color, { r: 255, g: 0, b: 10 });

  // Ring buffer eviction
  for (let i = 0; i < 20; i += 1) {
    log.recordCombatSpam({ attacker: '100', defender: '200', spamMessage: `msg-${i}`, finalDamage: 10 }, 20 + i);
  }
  assert.equal(log.size, 10);
  assert.equal(log.entries({ limit: 1 })[0].text, 'msg-19');

  // Reset DPS
  log.resetDps();
  const afterReset = log.getDps(40);
  assert.equal(afterReset.totalDamageDone, 0);
  assert.equal(afterReset.totalDamageTaken, 0);

  // Kill meter tiers & commando visibility (SwgCuiKillMeter.cpp:92-140)
  assert.deepEqual(classifyKillMeter(0), { style: 'starwars_12', color: 'white' });
  assert.deepEqual(classifyKillMeter(5), { style: 'starwars_12', color: 'white' });
  assert.deepEqual(classifyKillMeter(6), { style: 'starwars_18', color: 'yellow' });
  assert.deepEqual(classifyKillMeter(20), { style: 'starwars_21', color: 'orange' });
  assert.deepEqual(classifyKillMeter(30), { style: 'starwars_26', color: 'red' });

  assert.equal(log.setKillMeter(10, 'bounty_hunter_1a').visible, false);
  const km = log.setKillMeter(26, 'commando_1a');
  assert.equal(km.visible, true);
  assert.equal(km.style, 'starwars_26');
  assert.equal(log.recordKill().value, 27);
});

// ---------------------------------------------------------------------------
// 3. ContainerViewModel

test('ContainerViewModel enforces nesting depth, cycles, capacity, and lifetime eviction', () => {
  const vm = new ContainerViewModel({ maxOpen: 4, maxDepth: 2 });

  assert.equal(vm.open({ containerId: '10', slot: 'inventory', capacity: 100, sequence: 2, lifetime: 1 }).ok, true);
  // Stale sequence rejected
  assert.deepEqual(vm.open({ containerId: '10', slot: 'inventory', sequence: 1, lifetime: 1 }), { ok: false, reason: 'staleSequence' });

  assert.equal(vm.open({ containerId: '20', parentId: '10', capacity: 50, sequence: 1, lifetime: 1 }).ok, true);
  assert.equal(vm.open({ containerId: '30', parentId: '20', capacity: 20, sequence: 1, lifetime: 1 }).ok, true);

  // Self cycle & ancestor cycle rejected
  assert.deepEqual(vm.open({ containerId: '10', parentId: '10', sequence: 3 }), { ok: false, reason: 'cycle' });
  assert.deepEqual(vm.open({ containerId: '10', parentId: '30', sequence: 3 }), { ok: false, reason: 'cycle' });

  // Max depth exceeded (depth 0=10, 1=20, 2=30 -> 40 would be 3)
  assert.deepEqual(vm.open({ containerId: '40', parentId: '30', sequence: 1 }), { ok: false, reason: 'maxDepthExceeded' });

  // Items + capacity checks
  assert.equal(vm.setItem({ containerId: '10', itemId: '100', volume: 15, lifetime: 1 }).ok, true);
  assert.equal(vm.setItem({ containerId: '10', itemId: '101', volume: 25, lifetime: 1 }).ok, true);
  assert.equal(vm.setItem({ containerId: '30', itemId: '102', volume: 10, lifetime: 1 }).ok, true);
  // Inserting ancestor into descendant rejected as cycle
  assert.deepEqual(vm.setItem({ containerId: '30', itemId: '10', volume: 1 }), { ok: false, reason: 'cycle' });
  assert.deepEqual(vm.setItem({ containerId: '10', itemId: '103', volume: -1 }), { ok: false, reason: 'invalidVolume' });

  assert.equal(vm.canTransfer({ itemId: '100', fromContainerId: '10', toContainerId: '30', itemLifetime: 1, fromLifetime: 1, toLifetime: 1 }).reason, 'capacityExceeded');
  assert.equal(vm.canTransfer({ itemId: '100', fromContainerId: '10', toContainerId: '20', itemLifetime: 1, fromLifetime: 1, toLifetime: 1 }).ok, true);
  assert.equal(vm.canTransfer({ itemId: '100', fromContainerId: '10', toContainerId: '20', itemLifetime: 999 }).reason, 'staleItem');

  // Evict stale lifetimes
  const active = new Map([
    ['10', 1],
    ['20', 1],
    ['30', 2], // stale container!
    ['100', 1],
    ['101', 9], // stale item!
  ]);
  const evicted = vm.evictStale(active);
  assert.deepEqual(evicted, { evictedContainers: 1, evictedItems: 1 });
  assert.deepEqual(vm.getAncestors('20'), ['10']);
  assert.equal(vm.snapshot().find((c) => c.id === '10').usedVolume, 15);
});

// ---------------------------------------------------------------------------
// 4. ConsentPermissionModel

test('ConsentPermissionModel enforces expiry, single-use consent, and safe permission diffs', () => {
  const m = new ConsentPermissionModel({ maxPending: 2, maxMembers: 3 });

  assert.equal(m.addConsent({ id: 1, question: 'Revive you?', issuerId: '50', ttlMs: 5000, now: 100 }).ok, true);
  assert.equal(m.addConsent({ id: 2, question: 'Share loot?', ttlMs: 1000, now: 100 }).ok, true);
  assert.deepEqual(m.addConsent({ id: 3, question: 'Overflow?', ttlMs: 5000, now: 100 }), { ok: false, reason: 'tooManyPending' });
  assert.equal(m.addConsent({ id: 4, question: '<script>alert(1)</script>', ttlMs: 5000, now: 100 }).ok, false);

  // Prompt 2 expires at 1100
  assert.equal(m.pendingConsents(1200).length, 1);
  assert.deepEqual(m.respondConsent(2, true, 1200), { ok: false, reason: 'alreadyAnswered' });

  // Single-use response
  assert.deepEqual(m.respondConsent(1, true, 1200), { ok: true, id: 1, accepted: true });
  assert.deepEqual(m.respondConsent(1, false, 1200), { ok: false, reason: 'alreadyAnswered' });
  assert.deepEqual(m.addConsent({ id: 1, question: 'Replay?', ttlMs: 5000, now: 1200 }), { ok: false, reason: 'duplicateId' });

  // Permission list dedupe, cap, add/remove, diff
  assert.equal(m.loadPermissionList({
    listName: 'admin',
    currentMembers: ['Alice', 'alice', 'Bob'],
    nearbyPeople: ['Charlie', 'Dave'],
  }).count, 2);
  assert.deepEqual(m.addMember('admin', 'ALICE'), { ok: false, reason: 'duplicateMember' });
  assert.equal(m.addMember('admin', 'Charlie').ok, true);
  assert.deepEqual(m.addMember('admin', 'Dave'), { ok: false, reason: 'listFull' });
  assert.equal(m.removeMember('admin', 'bob').ok, true);
  assert.deepEqual(m.diffPermissionList('admin'), {
    listName: 'admin',
    added: ['Charlie'],
    removed: ['Bob'],
    unchanged: ['Alice'],
    current: ['Alice', 'Charlie'],
  });
});

// ---------------------------------------------------------------------------
// 5. NpcConversationModel

test('NpcConversationModel handles lifecycle, stale tokens, range close, and final line', () => {
  const npc = new NpcConversationModel({ maxHistory: 4, maxRange: 6 });
  assert.equal(npc.beginOpen({ targetId: '900', targetLife: 'L1', targetName: 'Vendor', range: 10, now: 0 }).reason, 'outOfRange');

  assert.equal(npc.beginOpen({ targetId: '900', targetLife: 'L1', targetName: 'Vendor', range: 3, now: 0 }).ok, true);
  // Mismatched speaker ignored
  assert.equal(npc.receive({ type: 'npcStart', id: '999', life: 'L2', range: 3 }, 10).reason, 'mismatchedSpeaker');
  assert.equal(npc.receive({ type: 'npcStart', id: '900', life: 'L1', range: 3 }, 10).ok, true);

  npc.receive({ type: 'npcText', value: 'Welcome traveler.' }, 20);
  const choicesRes = npc.receive({ type: 'npcChoices', choices: ['Buy', 'Sell', 'Bye'] }, 25);
  const activeToken = choicesRes.token;

  // Invalid / stale choices rejected
  assert.equal(npc.selectChoice({ token: activeToken - 1, index: 0, range: 3 }).reason, 'staleToken');
  assert.equal(npc.selectChoice({ token: activeToken, index: 99, range: 3 }).reason, 'invalidChoice');
  assert.equal(npc.selectChoice({ token: activeToken, index: 0, range: 8 }).reason, 'outOfRange');

  // Valid choice rotates token & clears choices
  const pick = npc.selectChoice({ token: activeToken, index: 1, range: 3, now: 30 });
  assert.equal(pick.ok, true);
  assert.equal(pick.text, 'Sell');
  assert.equal(npc.snapshot().state, 'waiting');
  assert.equal(npc.selectChoice({ token: activeToken, index: 0, range: 3 }).reason, 'notSelectable');

  // Stop preserves final line without reviving choices
  const stopped = npc.receive({ type: 'npcStop', id: '900', final: 'Safe travels!', response: 'Close' }, 40);
  assert.equal(stopped.state, 'final');
  assert.equal(npc.snapshot().choices.length, 0);
  assert.equal(npc.snapshot().prompt, 'Safe travels!');

  // Range loss closes conversation
  assert.equal(npc.tick({ now: 50, range: 12 }).reason, 'outOfRange');
  assert.equal(npc.snapshot().state, 'idle');
});

// ---------------------------------------------------------------------------
// 6. ClonedRespawnFlowModel

test('ClonedRespawnFlowModel tracks incap timer, death, SUI clone/insurance, and respawn ack', () => {
  const flow = new ClonedRespawnFlowModel();

  // Cannot skip directly to respawn from alive
  assert.equal(flow.acknowledgeRespawn().ok, false);

  // Incap timer matches SwgCuiIncap.cpp counter decrement & progress bar
  let snap = flow.updateIncap({ isIncapacitated: true, counter: 10, deltaSec: 0.5, now: 1 });
  assert.equal(snap.state, 'incapacitated');
  assert.equal(snap.counter, 10);
  assert.equal(snap.maxRange, 10);
  assert.equal(snap.progress, 1);

  snap = flow.updateIncap({ isIncapacitated: true, counter: 10, deltaSec: 2.2, now: 3 });
  assert.equal(snap.counter, 8);
  assert.equal(snap.progress, 0.8);

  // Death -> clone SUI -> insurance SUI -> awaitingRespawn -> respawn ack
  assert.equal(flow.enterDead({ now: 10 }).ok, true);
  const cloneSui = flow.presentCloneSui({ pageId: 42, options: ['Mos Eisley', 'Anchorhead'], hasInsuranceOption: true, now: 11 });
  assert.equal(cloneSui.ok, true);

  // Stale / out-of-bounds rejected
  assert.equal(flow.selectCloneOption({ token: cloneSui.token - 1, index: 0 }).reason, 'staleToken');
  assert.equal(flow.selectCloneOption({ token: cloneSui.token, index: 5 }).reason, 'invalidIndex');

  const cloneSel = flow.selectCloneOption({ token: cloneSui.token, index: 1, now: 12 });
  assert.equal(cloneSel.state, 'choosingInsurance');
  assert.equal(cloneSel.selected.label, 'Anchorhead');

  // Cannot respawn before completing insurance step
  assert.equal(flow.acknowledgeRespawn().ok, false);

  const insSui = flow.presentInsuranceSui({ pageId: 43, options: ['Accept', 'Decline'], now: 13 });
  assert.equal(flow.selectInsuranceOption({ token: insSui.token, index: 0, now: 14 }).state, 'awaitingRespawn');

  // Respawn ack resets state cleanly
  assert.equal(flow.acknowledgeRespawn({ now: 15 }).state, 'alive');
  assert.equal(flow.snapshot().progress, 0);

  // Cancel SUI returns safely to dead without fabricating respawn
  flow.enterDead({ now: 20 });
  const c2 = flow.presentCloneSui({ pageId: 44, options: ['Bestine'], hasInsuranceOption: false, now: 21 });
  assert.equal(flow.cancelSui({ token: c2.token, now: 22 }).state, 'dead');
  assert.equal(flow.acknowledgeRespawn({ now: 23 }).ok, false);
});


test('NpcConversationModel normalizes numeric npcStart id, blocks stray speaker overwrite, and ContainerViewModel caps items', () => {
  const conv = new NpcConversationModel();
  assert.equal(conv.beginOpen({ targetId: 12345 }).ok, true);
  // Numeric event.id must match normalized speakerId '12345'
  const started = conv.receive({ type: 'npcStart', id: 12345, name: 'Guide' });
  assert.equal(started.ok, true);
  assert.equal(conv.receive({ type: 'npcText', value: 'Hello!' }).ok, true);
  // Stray npcStart from another speaker while active must be rejected
  assert.deepEqual(conv.receive({ type: 'npcStart', id: 99999, name: 'Intruder' }), {
    ok: false,
    reason: 'mismatchedSpeaker',
  });
  assert.equal(conv.snapshot().speakerId, '12345');

  const cvm = new ContainerViewModel({ maxItemsPerContainer: 2 });
  assert.equal(cvm.open({ containerId: '100', capacity: 100 }).ok, true);
  assert.equal(cvm.setItem({ containerId: '100', itemId: '1', volume: 1 }).ok, true);
  assert.equal(cvm.setItem({ containerId: '100', itemId: '2', volume: 1 }).ok, true);
  assert.deepEqual(cvm.setItem({ containerId: '100', itemId: '3', volume: 1 }), {
    ok: false,
    reason: 'containerFull',
  });
  // Updating an existing item still succeeds when at capacity
  assert.equal(cvm.setItem({ containerId: '100', itemId: '2', volume: 5 }).ok, true);
});