import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BuffDisplayModel,
  CombatTargetModel,
  DEFAULT_GLOBAL_COOLDOWN_GROUP,
  GroundRadarModel,
  HudCooldownTracker,
  InventoryActionBuilder,
  SWG_BUFF_LIMITS,
  SWG_MACRO_LIMITS,
  SWG_RADAR_LIMITS,
  SWG_TOOLBAR_LIMITS,
  ToolbarSlotModel,
  safePoolRatio,
  sanitizeMacroText,
} from '../lib/parity/ui-mediators.js';

function approx(actual, expected, eps = 1e-6, message) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    message ?? `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

// ---------------------------------------------------------------------------
// 1. HudCooldownTracker
// ---------------------------------------------------------------------------
test('HudCooldownTracker tracks per-group, global, dual cooldowns, and monotonic clock', () => {
  let clockNow = 1000;
  const cd = new HudCooldownTracker({ maxEntries: 4, clock: () => clockNow });

  assert.equal(cd.isReady('rifle_shot'), true);
  assert.equal(cd.getState('rifle_shot').readyFraction, 1);
  assert.equal(cd.getState('rifle_shot').swgProgressPercent, 0);

  assert.equal(cd.start('rifle_shot', 4000, { globalDurationMs: 1500 }), true);

  // Immediately after trigger
  let s = cd.getState('rifle_shot');
  assert.equal(s.active, true);
  assert.equal(s.ready, false);
  assert.equal(s.remainingMs, 4000);
  assert.equal(s.elapsedMs, 0);
  assert.equal(s.readyFraction, 0);
  assert.equal(s.remainingFraction, 1);
  assert.equal(s.swgProgressPercent, 100);

  // Midpoint
  clockNow = 2000;
  s = cd.getState('rifle_shot');
  approx(s.elapsedMs, 1000);
  approx(s.remainingMs, 3000);
  approx(s.readyFraction, 0.25);
  approx(s.remainingFraction, 0.75);
  assert.equal(s.swgProgressPercent, 75);

  // Clock regression must never move remainingMs backwards
  clockNow = 500;
  const regressed = cd.getState('rifle_shot');
  assert.equal(regressed.remainingMs, 3000);
  assert.equal(regressed.elapsedMs, 1000);

  // Global cooldown blocks another ready skill
  const eff = cd.getEffectiveState('heal');
  assert.equal(eff.ready, false);
  assert.equal(eff.blockedByGlobal, true);
  assert.equal(eff.blockingGroup, DEFAULT_GLOBAL_COOLDOWN_GROUP);
  approx(eff.remainingMs, 500);

  // Dual group combined cooldown picks the longer remaining timer
  clockNow = 2500;
  cd.setProgress(7, 2000, 10000); // 8000ms remaining (SwgCuiToolbar::setCooldownTime semantics)
  const combined = cd.getCombinedState(['rifle_shot', 7]);
  assert.equal(combined.blockingGroup, '7');
  assert.equal(combined.blockedByGlobal, false);
  approx(combined.remainingMs, 8000);
  assert.equal(combined.swgProgressPercent, 80);

  // Expiry clears state
  clockNow = 10500;
  assert.equal(cd.isReady(7), true);
  assert.equal(cd.isReady('rifle_shot'), true);
  assert.equal(cd.getState(7).readyFraction, 1);
  assert.equal(cd.getState(7).swgProgressPercent, 0);
});

test('HudCooldownTracker enforces bounded map size and rejects invalid groups', () => {
  let clockNow = 100;
  const cd = new HudCooldownTracker({ maxEntries: 3, clock: () => clockNow });

  assert.equal(cd.start('__proto__', 5000), false);
  assert.equal(cd.start('constructor', 5000), false);
  assert.equal(cd.start('', 5000), false);
  assert.equal(cd.start(-1, 5000), false);
  assert.equal(cd.start('bad/group', 5000), false);
  assert.equal(cd.size, 0);

  cd.start('a', 5000);
  cd.start('b', 5000);
  cd.start('c', 5000);
  assert.equal(cd.size, 3);

  cd.start('d', 5000);
  assert.equal(cd.size, 3);
  assert.equal(cd.getState('a').active, false); // oldest evicted
  assert.equal(cd.getState('d').active, true);

  // Zero/negative/NaN duration clears existing entry
  cd.start('d', 0);
  assert.equal(cd.getState('d').active, false);
  cd.start('b', Number.NaN);
  assert.equal(cd.getState('b').active, false);
});

// ---------------------------------------------------------------------------
// 2. BuffDisplayModel
// ---------------------------------------------------------------------------
test('BuffDisplayModel sorts by SWG conventions, prunes expiry, and tracks blink/overflow', () => {
  let now = 1000;
  const model = new BuffDisplayModel({ maxBuffs: 2, maxDebuffs: 2, clock: () => now });

  model.upsert({ id: 'b_low', name: 'Food\x00Buff', group: 'food', kind: 'buff', stacks: 1, priority: 1, durationMs: 30_000 });
  model.upsert({ id: 'b_high_short', name: 'Doc Action', group: 'doc', kind: 'buff', stacks: 1, priority: 10, durationMs: 8_000 });
  model.upsert({ id: 'b_high_stack', name: 'Doc Health', group: 'doc', kind: 'buff', stacks: 3, priority: 10, durationMs: 60_000 });
  model.upsert({ id: 'b_hidden', name: 'Internal', group: 'sys', kind: 'buff', visible: false, durationMs: 60_000 });
  model.upsert({ id: 'd_poison', name: 'Poison', group: 'dot', kind: 'debuff', priority: 5, durationMs: 5_000 });
  model.syncStates(['In combat', 'Stunned']);

  const view = model.getDisplay();
  assert.equal(view.updateFrequencyMs, SWG_BUFF_LIMITS.updateFrequencyMs);
  assert.equal(view.buffs.length, 2);
  assert.equal(view.overflowBuffs, 1); // b_low overflowed; b_hidden excluded
  assert.equal(view.buffs[0].id, 'b_high_stack'); // higher stacks first within same priority/group
  assert.equal(view.buffs[0].slotIndex, 0);
  assert.equal(view.buffs[0].blinking, false);
  assert.equal(view.buffs[1].id, 'b_high_short');
  assert.equal(view.buffs[1].slotIndex, 1);
  assert.equal(view.buffs[1].blinking, true); // <= 10s remaining

  assert.equal(view.debuffs.length, 1);
  assert.equal(view.debuffs[0].slotIndex, 2); // offset by maxBuffs matching SwgCuiBuffDisplay
  assert.equal(view.debuffs[0].blinking, true);
  assert.equal(view.slots.length, 3);
  assert.equal(view.states.length, 2);

  // Hidden buffs visible when explicitly requested
  assert.equal(model.getDisplay({ includeHidden: true }).overflowBuffs, 2);

  // Advance clock past poison and b_high_short expiry; states remain indefinite
  now = 10_000;
  const after = model.getDisplay();
  assert.equal(after.debuffs.length, 0);
  assert.equal(after.buffs.some((b) => b.id === 'b_high_short'), false);
  assert.equal(after.states.length, 2);

  // Re-syncing states removes dropped ones
  model.syncStates(['In combat']);
  assert.equal(model.getDisplay().states.length, 1);
  assert.equal(model.getDisplay().states[0].name, 'In combat');

  // Security: rejects forbidden IDs and non-finite timestamps
  assert.equal(model.upsert({ id: '__proto__', durationMs: 5000 }), null);
  assert.equal(model.upsert({ id: 'bad_exp', expiresAtMs: Number.POSITIVE_INFINITY }), null);
});

// ---------------------------------------------------------------------------
// 3. GroundRadarModel
// ---------------------------------------------------------------------------
test('GroundRadarModel handles north-up vs facing-up rotation, bearing, clamping, and classification', () => {
  const radar = new GroundRadarModel({ range: 100, radiusPx: 100, orientation: 'north-up' });
  const viewer = { x: 0, y: 0, z: 0, yaw: Math.PI / 2 }; // facing East (+X)

  // Target straight East at distance 50
  const eastNorthUp = radar.projectEntity(viewer, { key: 't1', x: 50, y: 0, z: 0, isNpc: true });
  approx(eastNorthUp.distance, 50);
  approx(eastNorthUp.bearing, Math.PI / 2);
  approx(eastNorthUp.relativeBearing, 0); // straight ahead of viewer facing East
  approx(eastNorthUp.px, 50); // right on north-up radar
  approx(eastNorthUp.py, 0);
  assert.equal(eastNorthUp.clamped, false);
  assert.equal(eastNorthUp.kind, 'npc');

  // Switch to facing-up: straight ahead East should project straight UP (0, -50)
  radar.setOrientation('facing-up');
  const eastFacingUp = radar.projectEntity(viewer, { key: 't1', x: 50, y: 0, z: 0, isNpc: true });
  approx(eastFacingUp.px, 0);
  approx(eastFacingUp.py, -50);

  // Target straight North (+Z) is 90deg left of viewer facing East -> (-50, 0)
  const northFacingUp = radar.projectEntity(viewer, { key: 't2', x: 0, y: 0, z: 50, isPlayer: true });
  approx(northFacingUp.bearing, 0);
  approx(northFacingUp.relativeBearing, -Math.PI / 2);
  approx(northFacingUp.px, -50);
  approx(northFacingUp.py, 0);

  // Out-of-range waypoint is clamped to 0.9 * range edge (90px)
  const wp = radar.projectEntity(viewer, { key: 'wp1', x: 500, y: 200, z: 0, template: 'object/waypoint/shared_waypoint.iff' });
  assert.equal(wp.kind, 'waypoint');
  assert.equal(wp.outOfRange, true);
  assert.equal(wp.clamped, true);
  approx(Math.hypot(wp.px, wp.py), 90);
  approx(wp.px, 0);
  approx(wp.py, -90);

  // Coincident entity never yields NaN
  const self = radar.projectEntity(viewer, { key: 'self', x: 0, y: 0, z: 0, isPlayer: true });
  assert.equal(self.distance, 0);
  assert.equal(self.bearing, 0);
  assert.equal(self.px, 0);
  assert.equal(self.py, 0);
  assert.equal(Number.isNaN(self.relativeBearing), false);

  // Classification by SWG template path
  assert.equal(radar.classifyBlip({ template: 'object/building/tatooine/shared_cantina.iff' }), 'structure');
  assert.equal(radar.classifyBlip({ template: 'object/creature/player/shared_human_male.iff' }), 'player');
  assert.equal(radar.classifyBlip({ template: 'object/creature/npc/base/shared_stormtrooper.iff' }), 'npc');
  assert.equal(radar.classifyBlip({ template: 'object/mobile/shared_bantha.iff' }), 'creature');
  assert.equal(radar.classifyBlip({ isCorpse: true }), 'corpse');
  assert.equal(radar.classifyBlip({ isGroupMember: true }), 'group');

  // Range clamping matches SwgCuiGroundRadar limits (32..1024)
  assert.equal(radar.setRange(1), SWG_RADAR_LIMITS.minRange);
  assert.equal(radar.setRange(99999), SWG_RADAR_LIMITS.maxRange);
  assert.equal(radar.zoomIn(0.5), 512);
  assert.equal(radar.zoomOut(4), SWG_RADAR_LIMITS.maxRange);

  // Non-finite coords are dropped safely; vertical clipping filters non-waypoints
  assert.equal(radar.projectEntity(viewer, { key: 'bad', x: Number.NaN, z: 0 }), null);
  assert.equal(radar.projectEntity(viewer, { key: 'high', x: 10, y: 100, z: 10, isCreature: true }), null);

  // Target keeps priority in projectAll when capped
  const all = radar.projectAll(
    viewer,
    [
      { key: 'far_target', x: 500, z: 0, isNpc: true },
      { key: 'near1', x: 5, z: 0, isNpc: true },
      { key: 'near2', x: 6, z: 0, isNpc: true },
    ],
    { maxBlips: 1, intendedKey: 'far_target' },
  );
  assert.equal(all.length, 1);
  assert.equal(all[0].key, 'far_target');
  assert.equal(all[0].isIntendedTarget, true);
  assert.equal(all[0].isLookAtTarget, false);
});

// ---------------------------------------------------------------------------
// 4. CombatTargetModel & safePoolRatio
// ---------------------------------------------------------------------------
test('safePoolRatio handles zero, missing, negative, NaN, Infinity, and overfill without NaN', () => {
  for (const bad of [
    [0, 0],
    [100, 0],
    [undefined, undefined],
    [null, null],
    [Number.NaN, 100],
    [50, Number.NaN],
    [Number.POSITIVE_INFINITY, 100],
    [50, Number.NEGATIVE_INFINITY],
    [-25, 100],
    [50, -10],
  ]) {
    const res = safePoolRatio(bad[0], bad[1]);
    assert.equal(Number.isNaN(res.ratio), false);
    assert.equal(Number.isNaN(res.percent), false);
    assert.ok(res.ratio >= 0 && res.ratio <= 1);
    assert.ok(res.percent >= 0 && res.percent <= 100);
  }

  const normal = safePoolRatio(375, 500);
  assert.equal(normal.valid, true);
  approx(normal.ratio, 0.75);
  assert.equal(normal.percent, 75);
  assert.equal(normal.overfilled, false);

  const over = safePoolRatio(600, 500);
  assert.equal(over.ratio, 1);
  assert.equal(over.percent, 100);
  assert.equal(over.overfilled, true);
});

test('CombatTargetModel distinguishes look-at vs intended target and secondary modes', () => {
  const targets = new CombatTargetModel({ secondaryTargetMode: 'lookAt' });

  const npcA = {
    key: 'life_101',
    name: 'Stormtrooper\x07',
    posture: 0, // Upright from lib/status.js
    states: 1n << 1n, // In combat
    level: 25,
    attributes: { values: [500, 0, 200, 0, 100, 0] },
    maxAttributes: { values: [1000, 0, 0, 0, 400, 0] }, // Action max is 0!
    target: { key: 'life_player', name: 'Player', posture: 'Upright', health: { current: 800, maximum: 1000 } },
  };
  const npcB = {
    key: 'life_202',
    name: 'Crate',
    invulnerable: true,
    health: { current: 100, maximum: 100 },
  };

  targets.setLookAtTarget(npcA);
  targets.setIntendedTarget(npcB);
  targets.setCombatState(true, { autoAttack: true });

  let snap = targets.getSnapshot();
  assert.equal(snap.lookAt.key, 'life_101');
  assert.equal(snap.lookAt.name, 'Stormtrooper');
  assert.equal(snap.lookAt.posture, 'Upright');
  assert.equal(snap.lookAt.inCombat, true);
  approx(snap.lookAt.pools.health.ratio, 0.5);
  assert.equal(snap.lookAt.pools.action.valid, false);
  assert.equal(snap.lookAt.pools.action.ratio, 0);
  assert.equal(snap.lookAt.pools.mind, undefined);
  assert.equal(snap.lookAt.ham.length, 2);
  assert.equal(snap.intended.key, 'life_202');
  assert.equal(snap.sameTarget, false);
  assert.equal(snap.canAttackIntended, false); // invulnerable
  assert.equal(snap.secondary.key, 'life_101'); // secondaryTargetMode === 'lookAt'

  // Promote look-at to intended and switch to target-of-target
  assert.equal(targets.promoteLookAtToIntended(), true);
  assert.equal(targets.setSecondaryTargetMode('targetOfTarget'), true);
  snap = targets.getSnapshot();
  assert.equal(snap.sameTarget, true);
  assert.equal(snap.canAttackIntended, true);
  assert.equal(snap.secondary.key, 'life_player');

  // Disabling combat clears autoAttack
  targets.setCombatState(false);
  assert.equal(targets.getSnapshot().autoAttack, false);

  // Dead target cannot be attacked
  targets.setIntendedTarget({ key: 'life_dead', name: 'Corpse', posture: 14 });
  assert.equal(targets.getSnapshot().canAttackIntended, false);

  // Invalid keys rejected
  assert.equal(targets.setLookAtTarget({ key: '../arbitrary', name: 'Bad' }), null);
  assert.equal(targets.setLookAtTarget({ key: '__proto__', name: 'Bad' }), null);
});

// ---------------------------------------------------------------------------
// 5. InventoryActionBuilder
// ---------------------------------------------------------------------------
test('InventoryActionBuilder validates opaque local lifetime keys and rejects forged/circular actions', () => {
  const builder = new InventoryActionBuilder({
    bag: { capacity: 80 },
    items: [
      { key: '10', parent: 'bag', slots: ['chest2', 'chest1'], kind: 'Jacket' },
      { key: '11', parent: 'worn', slots: ['shoes'], kind: 'Footwear' },
      { key: '12', parent: 'bag', container: true, kind: 'Container' },
      { key: '13', parent: '12', container: true, kind: 'Container' },
      { key: '14', parent: 'bag', quantity: 5, kind: 'Supplies' },
      { key: '15', parent: 'bag', locked: true, slots: ['hat'], kind: 'Clothing' },
      // Special container template must be dropped from action index
      { key: '99', parent: 'bag', template: 'object/tangible/bank/shared_bank.iff', container: true },
      // Unsafe key must be ignored
      { key: '../../etc/passwd', parent: 'bag' },
      { key: '__proto__', parent: 'bag' },
    ],
  });

  assert.equal(builder.itemCount, 6);

  // Valid equip (explicit allowed slot & default slot)
  const eq = builder.buildEquip('10', 'chest1');
  assert.equal(eq.ok, true);
  assert.deepEqual(eq.command, { type: 'equip', itemKey: '10', slot: 'chest1', seq: 1 });
  assert.equal(Object.isFrozen(eq.command), true);

  // Reject disallowed slot
  assert.equal(builder.buildEquip('10', 'shoes').code, 'slot_not_allowed');
  // Reject non-equippable item
  assert.equal(builder.buildEquip('14').code, 'not_equippable');
  // Reject already equipped single-slot item
  assert.equal(builder.buildEquip('11').code, 'already_equipped');
  // Reject locked item
  assert.equal(builder.buildEquip('15').code, 'item_locked');

  // Valid unequip
  const uneq = builder.buildUnequip('11', '12');
  assert.equal(uneq.ok, true);
  assert.deepEqual(uneq.command, { type: 'unequip', itemKey: '11', targetContainerKey: '12', seq: 2 });
  assert.equal(builder.buildUnequip('10').code, 'not_equipped');

  // Valid move with stack count
  const mv = builder.buildMove('14', '12', { quantity: 3 });
  assert.equal(mv.ok, true);
  assert.deepEqual(mv.command, { type: 'move', itemKey: '14', targetContainerKey: '12', quantity: 3, seq: 3 });
  assert.equal(builder.buildMove('14', '12', { quantity: 6 }).code, 'quantity_exceeds_stack');
  assert.equal(builder.buildMove('14', '12', { quantity: 0 }).code, 'invalid_quantity');
  assert.equal(builder.buildMove('14', 'bag').code, 'same_container');

  // Circular move prevention (self & descendant)
  assert.equal(builder.buildMove('12', '12').code, 'circular_move');
  assert.equal(builder.buildMove('12', '13').code, 'circular_move');
  // Reject non-container target
  assert.equal(builder.buildMove('10', '14').code, 'not_a_container');

  // Drop requires explicit confirmation
  assert.equal(builder.buildDrop('14').code, 'confirmation_required');
  const dr = builder.buildDrop('14', { quantity: 2, confirmed: true });
  assert.equal(dr.ok, true);
  assert.deepEqual(dr.command, { type: 'drop', itemKey: '14', quantity: 2, confirmed: true, seq: 4 });

  // Security: arbitrary/raw object IDs and excluded special containers are rejected
  assert.equal(builder.buildDrop('99', { confirmed: true }).code, 'unknown_item');
  assert.equal(builder.buildDrop('999999999999', { confirmed: true }).code, 'unknown_item');
  assert.equal(builder.buildDrop('12/34', { confirmed: true }).code, 'invalid_key');
  assert.equal(builder.buildDrop('__proto__', { confirmed: true }).code, 'invalid_key');
});

// ---------------------------------------------------------------------------
// 6. ToolbarSlotModel & sanitizeMacroText
// ---------------------------------------------------------------------------
test('ToolbarSlotModel enforces bounded grid, integrates cooldowns, and sanitizes macros', () => {
  let now = 500;
  const cooldowns = new HudCooldownTracker({ clock: () => now });
  const bar = new ToolbarSlotModel({ cooldowns, maxMacroLength: 64 });

  assert.equal(bar.paneCount, SWG_TOOLBAR_LIMITS.defaultPaneCount);
  assert.equal(bar.slotsPerPane, SWG_TOOLBAR_LIMITS.defaultSlotsPerPane);
  assert.equal(bar.getCurrentPane(), 0);
  assert.equal(bar.prevPane(), 5);
  assert.equal(bar.nextPane(), 0);
  assert.equal(bar.switchPane(99), false);

  // Out-of-bounds slots rejected
  assert.equal(bar.setSlot(6, 0, { kind: 'action', actionId: 'attack' }).code, 'out_of_bounds');
  assert.equal(bar.setSlot(0, 24, { kind: 'action', actionId: 'attack' }).code, 'out_of_bounds');

  // Action binding with dual cooldown groups
  const aRes = bar.setSlot(0, 0, {
    kind: 'action',
    actionId: 'combat.rifle_shot',
    label: 'Rifle\tShot',
    cooldownGroup: 42,
    cooldownGroup2: 'ranged_special',
  });
  assert.equal(aRes.ok, true);
  assert.equal(aRes.binding.label, 'Rifle Shot');

  // Item binding requires opaque key
  assert.equal(bar.setSlot(0, 1, { kind: 'item', itemKey: '../bad' }).code, 'invalid_item_key');
  assert.equal(bar.setSlot(0, 1, { kind: 'item', itemKey: '42' }).ok, true);

  // Macro sanitization strips C0/C1 control chars, bidi overrides, collapses whitespace, bounds length
  const dirtyMacro = '\u0000/ui\x07 action\r\ntoolbarSlot00;\u202E  /pause 1;  ' + 'x'.repeat(300);
  const cleaned = sanitizeMacroText(dirtyMacro);
  assert.equal(cleaned.length, SWG_MACRO_LIMITS.maxLength);
  assert.equal(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(cleaned), false);

  const mRes = bar.setSlot(0, 2, { kind: 'macro', text: dirtyMacro });
  assert.equal(mRes.ok, true);
  assert.equal(mRes.binding.text.length, 64);
  assert.ok(mRes.binding.text.startsWith('/ui action toolbarSlot00; /pause 1;'));
  assert.equal(bar.setSlot(0, 3, { kind: 'macro', text: '\x00\x07\u202E   ' }).code, 'empty_macro');

  // Cooldown lookup reflects dual groups + global
  cooldowns.start('ranged_special', 5000, { globalDurationMs: 1500 });
  assert.equal(bar.isSlotReady(0, 0), false);
  const slotCd = bar.getSlotCooldown(0, 0);
  assert.equal(slotCd.blockingGroup, 'ranged_special');
  approx(slotCd.remainingMs, 5000);

  // Item slot with default includeGlobalCooldown is blocked by global cooldown
  assert.equal(bar.getSlotCooldown(0, 1).blockedByGlobal, true);

  // Swap & clear
  assert.equal(bar.swapSlots(0, 0, 0, 10), true);
  assert.equal(bar.getSlot(0, 0), null);
  assert.equal(bar.getSlot(0, 10).actionId, 'combat.rifle_shot');
  assert.equal(bar.clearSlot(0, 10), true);
  assert.equal(bar.clearSlot(0, 10), false);

  // Pane snapshot length matches slotsPerPane
  now = 10_000;
  const paneSnap = bar.getPaneSnapshot(0);
  assert.equal(paneSnap.length, SWG_TOOLBAR_LIMITS.defaultSlotsPerPane);
  assert.equal(paneSnap[1].cooldown.ready, true);
});
