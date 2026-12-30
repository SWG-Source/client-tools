// Regression tests for verified RT-21 and RT-22 fixes across live parity runtimes.
// Run with: node --test test/parity-live-rt-fixes.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

import { createEconomyRuntime } from '../lib/parity/live-economy.js';
import { createCharacterRuntime } from '../lib/parity/live-character.js';
import { createCombatRuntime } from '../lib/parity/live-combat.js';
import { createGalaxyRuntime } from '../lib/parity/live-galaxy.js';

test('RT-21-02/07/08: live-economy null guards, deep-frozen bazaar.lists, and PlayerMoneyResponse bounds', () => {
  const rt = createEconomyRuntime();

  assert.doesNotThrow(() => {
    rt.applyMessage({
      type: 'CM_clientResourceHarvesterResourceData',
      harvesterId: '1',
      resources: [null, { id: 'r1', name: 'Iron', parentName: 'metal', efficiency: 90 }],
    });
    rt.applyMessage({
      type: 'CM_draftSchematicsMessage',
      toolId: '1',
      stationId: '2',
      schematics: [null, { serverCrc: 1, sharedCrc: 2, category: 3 }],
    });
    rt.applyMessage({
      type: 'CM_experimentMessage',
      experiments: [null, { attributeIndex: 0, experimentPoints: 1 }],
    });
    rt.applyMessage({
      type: 'CM_setCustomizationData',
      customizations: [null, { property: 1, value: 42 }],
    });
  });

  // Negative & overflowing PlayerMoneyResponse rejected without mutating state.
  assert.equal(rt.applyMessage({ type: 'PlayerMoneyResponse', cash: 500, bank: 1000 }), true);
  assert.equal(rt.applyMessage({ type: 'PlayerMoneyResponse', cash: -500, bank: 0 }), false);
  assert.equal(rt.applyMessage({ type: 'PlayerMoneyResponse', cash: 0, bank: -1 }), false);
  assert.equal(
    rt.applyMessage({ type: 'PlayerMoneyResponse', cash: Number.MAX_SAFE_INTEGER, bank: 100 }),
    false,
  );
  assert.equal(rt.getSnapshot().money.cash, 500);
  assert.equal(rt.getSnapshot().money.bank, 1000);
  assert.equal(rt.getSnapshot().money.total, 1500);

  // bazaar.lists nested objects/arrays deeply frozen.
  const snap = rt.getSnapshot();
  assert.equal(Object.isFrozen(snap.bazaar.lists), true);
  if (snap.bazaar.lists.all) {
    assert.equal(Object.isFrozen(snap.bazaar.lists.all), true);
    if (Array.isArray(snap.bazaar.lists.all.items)) {
      assert.equal(Object.isFrozen(snap.bazaar.lists.all.items), true);
    }
  }
});

test('RT-21-09: live-character rejects negative bufferRequiredCredits', () => {
  const rt = createCharacterRuntime();
  assert.equal(
    rt.applyMessage({
      type: 'BuffBuilderChangeMessage',
      bufferRequiredCredits: 2500,
      components: [{ name: 'health', count: 1, expertiseModifier: 0 }],
    }).ok,
    true,
  );
  const bad = rt.applyMessage({
    type: 'BuffBuilderChangeMessage',
    bufferRequiredCredits: -9999,
    components: [],
  });
  assert.equal(bad.ok, false);
  assert.equal(rt.getSnapshot().buffBuilder.requiredCredits, 2500);
});

test('RT-21-13: live-combat CM_netDeath updates posture to dead', () => {
  const rt = createCombatRuntime();
  const res = rt.applyMessage({ type: 'CM_netDeath' });
  assert.equal(res.applied, true);
  const snap = rt.getSnapshot();
  assert.equal(snap.respawn.state, 'dead');
  assert.equal(snap.posture.name, 'dead');
});

test('RT-22-10: live-galaxy getSnapshot deeply freezes nested voice, support, and holocron objects', () => {
  const rt = createGalaxyRuntime();
  const snap = rt.getSnapshot();
  assert.equal(Object.isFrozen(snap.chat.voice), true);
  assert.equal(Object.isFrozen(snap.chat.voice.channels), true);
  assert.equal(Object.isFrozen(snap.support.summary), true);
  assert.equal(Object.isFrozen(snap.support.summary.activity), true);
  assert.equal(Object.isFrozen(snap.support.activity), true);
  assert.equal(Object.isFrozen(snap.holocron.hudElements), true);
  assert.equal(Object.isFrozen(snap.holocron.toolbarSlots), true);
});
