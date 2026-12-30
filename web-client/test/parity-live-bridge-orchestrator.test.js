import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PARITY_RUNTIME_KEYS,
  createLiveBridgeOrchestrator,
} from '../lib/parity/live-bridge-orchestrator.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
import { buildAllScenarios } from '../lib/parity/protocol-simulator.js';

function createDeterministicClock(startMs = 1000, stepMs = 100) {
  let now = startMs;
  return () => {
    const val = now;
    now += stepMs;
    return val;
  };
}

function makeOrchestrator(overrides) {
  const clock = createDeterministicClock(10_000, 50);
  return createLiveBridgeOrchestrator({
    worldEnv: { playerId: '100', sceneName: 'tatooine' },
    hud: { playerId: '100', playerName: 'TestPilot', clock },
    interaction: { selfId: '100', clock, initialNowMs: 10_000 },
    combat: { playerId: '100', now: clock, initialNowMs: 10_000 },
    character: { clock },
    economy: { clock },
    galaxy: { playerId: '100', planet: 'tatooine', clock },
    space: { clock },
    ...(overrides ? { overrides } : {}),
  });
}

test('exports PARITY_RUNTIME_KEYS with all 8 tiers and instantiates session + runtimes', () => {
  assert.deepEqual(PARITY_RUNTIME_KEYS, [
    'worldEnv',
    'hud',
    'interaction',
    'combat',
    'character',
    'economy',
    'galaxy',
    'space',
  ]);
  assert.equal(Object.isFrozen(PARITY_RUNTIME_KEYS), true);

  const orch = makeOrchestrator();
  assert.ok(orch.session instanceof ParityWorldSession);
  assert.deepEqual(Object.keys(orch.runtimes), PARITY_RUNTIME_KEYS);

  for (const key of PARITY_RUNTIME_KEYS) {
    assert.equal(typeof orch.runtimes[key].applyPacket, 'function');
    assert.equal(typeof orch.runtimes[key].applyMessage, 'function');
    assert.equal(typeof orch.runtimes[key].getSnapshot, 'function');
    assert.equal(typeof orch.runtimes[key].subscribe, 'function');
    assert.equal(typeof orch.runtimes[key].reset, 'function');
    assert.ok(orch.getTierSnapshot(key) && typeof orch.getTierSnapshot(key) === 'object');
  }
  assert.ok(orch.getTierSnapshot('session') && typeof orch.getTierSnapshot('session') === 'object');
  assert.equal(orch.getTierSnapshot('unknownTier'), null);
  assert.equal(orch.getTierSnapshot('__proto__'), null);
  assert.equal(orch.getTierSnapshot('constructor'), null);
  assert.equal(orch.getTierSnapshot('prototype'), null);
});

test('replays all 7 buildAllScenarios() binary scenarios through ingestPacket cleanly', () => {
  const scenarios = buildAllScenarios();
  assert.equal(scenarios.length, 7);

  const orch = makeOrchestrator();
  let totalPackets = 0;
  const routedTiers = new Set();

  for (const scenario of scenarios) {
    for (const pkt of scenario.packets) {
      totalPackets += 1;
      const res = orch.ingestPacket(pkt.bytes);
      assert.equal(
        res.ok,
        true,
        `${scenario.name}:${pkt.name} returned errors: ${JSON.stringify(res.errors)}`,
      );
      assert.deepEqual(res.errors, []);
      assert.ok(Array.isArray(res.routed));
      assert.ok(res.snapshot && res.snapshot.session && res.snapshot.tiers);
      for (const r of res.routed) routedTiers.add(r);

      // Drive the local client half of the secure-trade state machine so the
      // server-side BeginVerification / Verify / Complete frames succeed.
      if (scenario.name === 'trade' && pkt.name === 'AcceptTransactionMessage') {
        const acceptRes = orch.dispatchAction('interaction', 'tradeAccept');
        assert.equal(acceptRes.ok, true);
        orch.session.trade.accept();
      } else if (scenario.name === 'trade' && pkt.name === 'VerifyTradeMessage') {
        const verifyRes = orch.dispatchAction('interaction', 'tradeVerify');
        assert.equal(verifyRes.ok, true);
        orch.session.trade.verify();
      }
    }
  }

  const snap = orch.getSnapshot();
  assert.equal(snap.stats.packetsIngested, totalPackets);
  assert.equal(snap.stats.totalErrors, 0);
  assert.equal(snap.session.stats.received, totalPackets);
  assert.equal(snap.session.stats.errors, 0);

  // Confirm fan-out reached session and multiple live tier runtimes.
  assert.ok(routedTiers.has('session'));
  assert.ok(routedTiers.has('worldEnv'));
  assert.ok(routedTiers.has('hud'));
  assert.ok(routedTiers.has('interaction'));
  assert.ok(routedTiers.has('combat'));
  assert.ok(routedTiers.has('economy'));
  assert.ok(routedTiers.has('galaxy'));
  assert.ok(routedTiers.has('space'));
  assert.ok(snap.tiers.space.ships.length >= 1);
  assert.ok(snap.tiers.economy.stats.packetsApplied >= 1);
  assert.ok(snap.tiers.galaxy.stats.packetsApplied >= 1);
  assert.ok(snap.tiers.worldEnv.stats.packetsApplied >= 1);
  assert.equal(snap.tiers.interaction.trade.state, 'completed');
  assert.equal(snap.session.stores.trade.state, 'completed');
});

test('ingestMessage fans out decoded messages across session and tier runtimes', () => {
  const orch = makeOrchestrator();

  const bioRes = orch.ingestMessage({
    type: 'BiographyUpdate',
    text: 'Spacer from Corellia',
    status: 'saved',
  });
  assert.equal(bioRes.ok, true);
  assert.ok(bioRes.routed.includes('character'));
  assert.equal(bioRes.snapshot.tiers.character.biography.text, 'Spacer from Corellia');

  const timeRes = orch.ingestMessage({
    type: 'ServerTimeMessage',
    timeSeconds: 1800,
  });
  assert.equal(timeRes.ok, true);
  assert.ok(timeRes.routed.includes('session'));
  assert.ok(timeRes.routed.includes('worldEnv'));
  assert.equal(timeRes.snapshot.tiers.worldEnv.clock.timeSeconds, 1800);
});

test('dispatchAction invokes own runtime methods and blocks prototype traversal', () => {
  const orch = makeOrchestrator();

  const bio = orch.dispatchAction('character', 'updateBio', 'Mercenary pilot');
  assert.equal(bio.ok, true);
  assert.equal(bio.tier, 'character');
  assert.equal(bio.action, 'updateBio');
  assert.equal(orch.getTierSnapshot('character').biography.text, 'Mercenary pilot');

  const queued = orch.dispatchAction('combat', 'queueCommand', { commandName: 'attack', targetId: '999' });
  assert.equal(queued.ok, true);
  assert.equal(orch.getTierSnapshot('combat').queue.size, 1);

  const query = orch.dispatchAction('economy', 'buildAuctionQuery', { query: 'blaster' });
  assert.equal(query.ok, true);
  assert.ok(query.result instanceof Uint8Array);
  assert.ok(query.result.byteLength >= 6);

  const chatPkt = orch.dispatchAction('galaxy', 'buildChatSend', 1, 'Hello Tatooine');
  assert.equal(chatPkt.ok, true);
  assert.ok(chatPkt.result instanceof Uint8Array);

  const wp = orch.dispatchAction('space', 'assignWeaponGroup', 0, 'slot_0');
  assert.equal(wp.ok, true);
  assert.equal(wp.result.ok, true);

  // Reject prototype / inherited / forbidden keys on both tier and action.
  const forbiddenActions = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'];
  for (const bad of forbiddenActions) {
    const res = orch.dispatchAction('hud', bad);
    assert.equal(res.ok, false, `Expected action "${bad}" to be rejected`);
    assert.equal(res.tier, 'hud');
    assert.equal(res.action, bad);
  }

  for (const badTier of ['__proto__', 'constructor', 'prototype', 'toString', 'session', 'missing']) {
    const res = orch.dispatchAction(badTier, 'getSnapshot');
    assert.equal(res.ok, false, `Expected tier "${badTier}" to be rejected`);
  }

  const missingAction = orch.dispatchAction('hud', 'nonExistentMethod');
  assert.equal(missingAction.ok, false);
});

test('fault isolation ensures one failing tier never blocks session or sibling tiers', () => {
  const failingWorldEnv = {
    applyPacket() { throw new Error('worldEnv boom'); },
    applyMessage() { throw new Error('worldEnv msg boom'); },
    getSnapshot() { throw new Error('worldEnv snap boom'); },
    subscribe() { return () => {}; },
    reset() { throw new Error('worldEnv reset boom'); },
  };
  const failingSession = {
    ingestRaw() { throw new Error('session boom'); },
    ingestDecoded() { throw new Error('session msg boom'); },
    getSnapshot() { return { stats: { received: 0 } }; },
    reset() { throw new Error('session reset boom'); },
  };

  const orch = makeOrchestrator({
    worldEnv: failingWorldEnv,
    session: failingSession,
  });

  // Valid ServerTime/Weather/Combat scenario packet still reaches other tiers.
  const msgRes = orch.ingestMessage({
    type: 'BiographyUpdate',
    text: 'Resilient spacer',
    status: 'saved',
  });
  assert.equal(msgRes.ok, false);
  assert.ok(msgRes.routed.includes('character'));
  assert.equal(msgRes.errors.length, 2);
  assert.deepEqual(
    msgRes.errors.map((e) => e.tier).sort(),
    ['session', 'worldEnv'],
  );
  assert.equal(msgRes.snapshot.tiers.character.biography.text, 'Resilient spacer');
  assert.equal(msgRes.snapshot.tiers.worldEnv, null);
  assert.equal(msgRes.snapshot.snapshotErrors.length, 1);

  // Truncated packet triggers throws inside interaction/character/economy without crashing others.
  const truncRes = orch.ingestPacket(new Uint8Array([1, 2]));
  assert.equal(truncRes.ok, false);
  assert.ok(truncRes.errors.length >= 2);
  assert.ok(truncRes.snapshot && truncRes.snapshot.tiers);

  // Reset also isolates throwing tiers and zeroes orchestrator counters.
  const resetSnap = orch.reset();
  assert.equal(resetSnap.stats.packetsIngested, 0);
  assert.equal(resetSnap.stats.messagesIngested, 0);
  assert.equal(resetSnap.tiers.character.biography.text, '');
});

test('subscriber notifications fire once per operation, support unsubscribe, and isolate listener errors', () => {
  const orch = makeOrchestrator();
  assert.throws(() => orch.subscribe('not-a-function'), TypeError);

  const events = [];
  const unsub1 = orch.subscribe((snap, meta) => {
    events.push({ reason: meta.reason, packets: snap.stats.packetsIngested, actions: snap.stats.actionsDispatched });
  });
  const unsubThrow = orch.subscribe(() => {
    throw new Error('listener exploded');
  });

  const scenario = buildAllScenarios()[0];
  orch.ingestPacket(scenario.packets[0].bytes);
  orch.ingestMessage({ type: 'BiographyUpdate', text: 'Notify test', status: 'saved' });
  orch.dispatchAction('character', 'updateBio', 'Action notify');
  orch.reset();

  assert.deepEqual(
    events.map((e) => e.reason),
    ['packet', 'message', 'action', 'reset'],
  );

  // Unsubscribe is idempotent and stops further notifications.
  unsub1();
  unsub1();
  unsubThrow();
  orch.ingestMessage({ type: 'BiographyUpdate', text: 'After unsub', status: 'saved' });
  assert.equal(events.length, 4);
});

test('reset clears state across session and all 8 tier runtimes', () => {
  const orch = makeOrchestrator();
  const scenarios = buildAllScenarios();

  for (const scenario of scenarios) {
    for (const pkt of scenario.packets) {
      orch.ingestPacket(pkt.bytes);
    }
  }
  orch.dispatchAction('character', 'updateBio', 'Temp bio');
  orch.dispatchAction('combat', 'queueCommand', { commandName: 'attack', targetId: '42' });

  const before = orch.getSnapshot();
  assert.ok(before.stats.packetsIngested > 0);
  assert.ok(before.stats.actionsDispatched === 2);
  assert.ok(before.session.stats.received > 0);
  assert.equal(before.tiers.character.biography.text, 'Temp bio');
  assert.equal(before.tiers.combat.queue.size, 2);

  const after = orch.reset();
  assert.equal(after.stats.packetsIngested, 0);
  assert.equal(after.stats.messagesIngested, 0);
  assert.equal(after.stats.actionsDispatched, 0);
  assert.equal(after.stats.totalErrors, 0);
  assert.equal(after.session.stats.received, 0);
  assert.equal(after.tiers.character.biography.text, '');
  assert.equal(after.tiers.combat.queue.size, 0);
  assert.equal(after.tiers.space.ships.length, 0);
});
