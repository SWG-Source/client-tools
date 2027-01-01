// Regression tests for the live combat, HUD and character runtimes.
// Run with: node --test test/w3-live-rt41-fixes.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCombatRuntime } from '../lib/parity/live-combat.js';
import { createHudRuntime } from '../lib/parity/live-hud.js';
import { createCharacterRuntime } from '../lib/parity/live-character.js';
import { CM_CODES } from '../lib/parity/controller-messages.js';

// 8. live-combat: switching target clears stale targetVitals
test('RT41-08: live-combat clears targetVitals when switching to a different target', () => {
  const rt = createCombatRuntime({ playerId: '100' });
  rt.applyMessage({ type: 'CM_setCombatTarget', targetId: '200' });
  rt.applyMessage({
    type: 'CM_opponentInfo',
    code: 227,
    payload: { opponentId: '200', health: 500, action: 400, mind: 300 },
  });
  assert.equal(rt.getSnapshot().targetVitals.opponentId, '200');

  // Switching to target 300 clears stale vitals from 200
  rt.applyMessage({ type: 'CM_setCombatTarget', targetId: '300' });
  assert.equal(rt.getSnapshot().targetId, '300');
  assert.equal(rt.getSnapshot().targetVitals, null);
});

// 9. live-combat: CM_OPPONENT_INFO ignores mismatched opponentId when targetId !== '0'
test('RT41-09: live-combat ignores CM_OPPONENT_INFO for non-targeted opponent', () => {
  const rt = createCombatRuntime({ playerId: '100' });
  rt.applyMessage({ type: 'CM_setCombatTarget', targetId: '200' });

  const foreign = rt.applyMessage({
    type: 'CM_opponentInfo',
    code: 227,
    payload: { opponentId: '999', health: 123, action: 45, mind: 67 },
  });
  assert.equal(foreign.applied, false);
  assert.equal(rt.getSnapshot().targetVitals, null);

  const matching = rt.applyMessage({
    type: 'CM_opponentInfo',
    code: 227,
    payload: { opponentId: '200', health: 800, action: 700, mind: 600 },
  });
  assert.equal(matching.applied, true);
  assert.equal(rt.getSnapshot().targetVitals.health, 800);
});

// 10. live-combat: CM_setIncapacitated and CM_netDeath ignore foreign targets
test('RT41-10: live-combat guards CM_setIncapacitated and CM_netDeath against foreign target', () => {
  const rt = createCombatRuntime({ playerId: '100' });

  const foreignIncap = rt.applyMessage({
    type: 'ObjControllerMessage',
    code: CM_CODES.CM_setIncapacitated,
    target: '999',
    payload: { isIncapacitated: true, counter: 1 },
  });
  assert.equal(foreignIncap.applied, false);
  assert.equal(rt.getSnapshot().respawn.state, 'alive');

  const foreignDeath = rt.applyMessage({
    type: 'ObjControllerMessage',
    code: CM_CODES.CM_netDeath,
    target: '999',
  });
  assert.equal(foreignDeath.applied, false);
  assert.equal(rt.getSnapshot().respawn.state, 'alive');
  assert.notEqual(rt.getSnapshot().posture.name, 'dead');

  // Matching playerId succeeds
  const selfDeath = rt.applyMessage({
    type: 'ObjControllerMessage',
    code: CM_CODES.CM_netDeath,
    target: '100',
  });
  assert.equal(selfDeath.applied, true);
  assert.equal(rt.getSnapshot().respawn.state, 'dead');
  assert.equal(rt.getSnapshot().posture.name, 'dead');
});

// 11. live-combat: hashToCommand & seqToCommand stay bounded across churn
test('RT41-11: live-combat bounds seqToCommand and hashToCommand across many commands', () => {
  const rt = createCombatRuntime({ playerId: '100', maxQueueDepth: 8 });
  for (let i = 1; i <= 400; i += 1) {
    const seq = 1000 + i;
    const enq = rt.applyMessage({
      type: 'ObjControllerMessage',
      code: CM_CODES.CM_commandQueueEnqueue,
      payload: {
        sequenceId: seq,
        commandName: `cmd_${i}`,
        commandHash: i,
        targetId: '200',
      },
    });
    assert.equal(enq.applied, true);
    const rem = rt.applyMessage({
      type: 'ObjControllerMessage',
      code: CM_CODES.CM_commandQueueRemove,
      payload: { sequenceId: seq, status: 0, waitTime: 0 },
    });
    assert.equal(rem.applied, true);
  }
  const snap = rt.getSnapshot();
  assert.equal(snap.queue.entries.length, 0);
  // Queue remains fully responsive after churn.
  const finalEnq = rt.queueCommand({ commandName: 'final_shot', targetId: '200' });
  assert.equal(finalEnq.ok, true);
  assert.equal(rt.getSnapshot().queue.entries.length, 1);
});

// 16. live-hud: safeDecodePvp returns frozen pvp flag objects
test('RT41-16: live-hud freezes player.pvp and target pvp flag objects', () => {
  const rt = createHudRuntime({ playerId: '1' });
  rt.applyMessage({
    type: 'BaselinesMessage',
    wireTag: 'CREO',
    packageId: 3,
    target: '1',
    fields: { pvpFlags: 0x05 },
  });
  const snap = rt.getSnapshot();
  assert.equal(Object.isFrozen(snap.player.pvp), true);
  assert.throws(() => {
    snap.player.pvp.declared = true;
  }, TypeError);
});

// 17. live-character: requestedExpertises capped at 256
test('RT41-17: live-character caps requestedExpertises at 256', () => {
  const rt = createCharacterRuntime();
  const list = [];
  for (let i = 1; i <= 320; i += 1) list.push(`exp_node_${i}`);
  const res = rt.applyMessage({
    type: 'ExpertiseRequestMessage',
    addExpertisesList: list,
  });
  assert.equal(res.ok, true);
  const requested = rt.getSnapshot().expertise.requested;
  assert.equal(requested.length, 256);
  assert.equal(requested.includes('exp_node_1'), false);
  assert.equal(requested.includes('exp_node_320'), true);
});
