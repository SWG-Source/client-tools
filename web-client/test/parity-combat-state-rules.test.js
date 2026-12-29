import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POSTURES,
  POSTURE_NAMES,
  CREATURE_STATES,
  CREATURE_STATE_NAMES,
  PVP_FLAGS,
  PVP_FACTIONS,
  ATTRIBUTES,
  HAM_POOL_INDICES,
  CON_INDICES,
  getPostureName,
  checkPostureTransition,
  canTransitionPosture,
  decodeStateBitmask,
  decodePvpFlags,
  isAlignedFaction,
  classifyConLevel,
  computeHamPoolState,
} from '../lib/parity/combat-state-rules.js';

test('POSTURES matches Postures.def (0..14) and Postures.cpp names', () => {
  assert.equal(POSTURES.Invalid, -1);
  assert.equal(POSTURES.Upright, 0);
  assert.equal(POSTURES.Crouched, 1);
  assert.equal(POSTURES.Prone, 2);
  assert.equal(POSTURES.Sneaking, 3);
  assert.equal(POSTURES.Blocking, 4);
  assert.equal(POSTURES.Climbing, 5);
  assert.equal(POSTURES.Flying, 6);
  assert.equal(POSTURES.LyingDown, 7);
  assert.equal(POSTURES.Sitting, 8);
  assert.equal(POSTURES.SkillAnimating, 9);
  assert.equal(POSTURES.DrivingVehicle, 10);
  assert.equal(POSTURES.RidingCreature, 11);
  assert.equal(POSTURES.KnockedDown, 12);
  assert.equal(POSTURES.Incapacitated, 13);
  assert.equal(POSTURES.Dead, 14);
  assert.equal(POSTURES.NumberOfPostures, 15);
  assert.equal(POSTURE_NAMES.length, 15);
  assert.equal(getPostureName(POSTURES.LyingDown), 'lyingDown');
  assert.equal(getPostureName(POSTURES.Dead), 'dead');
  assert.equal(getPostureName(-1), null);
  assert.equal(getPostureName(15), null);
});

test('canTransitionPosture enforces terminal, knocked-down, state, and serverOverride rules', () => {
  // Normal ground transitions allowed.
  assert.equal(canTransitionPosture(POSTURES.Upright, POSTURES.Crouched), true);
  assert.equal(canTransitionPosture(POSTURES.Sitting, POSTURES.Upright), true);
  assert.equal(canTransitionPosture(POSTURES.Prone, POSTURES.Upright), true);
  assert.equal(canTransitionPosture(POSTURES.Dead, POSTURES.Dead), true);

  // Cannot voluntarily leave Dead, Incapacitated, or KnockedDown.
  for (const locked of [POSTURES.Dead, POSTURES.Incapacitated, POSTURES.KnockedDown]) {
    assert.equal(canTransitionPosture(locked, POSTURES.Upright), false);
    assert.equal(canTransitionPosture(locked, POSTURES.Upright, 0n, { serverOverride: true }), true);
  }
  assert.equal(checkPostureTransition(POSTURES.Dead, POSTURES.Upright).reason, 'dead');
  assert.equal(checkPostureTransition(POSTURES.Incapacitated, POSTURES.Upright).reason, 'incapacitated');
  assert.equal(checkPostureTransition(POSTURES.KnockedDown, POSTURES.Upright).reason, 'knocked_down');

  // Cannot voluntarily enter Dead, Incapacitated, or KnockedDown.
  for (const target of [POSTURES.Dead, POSTURES.Incapacitated, POSTURES.KnockedDown]) {
    assert.equal(canTransitionPosture(POSTURES.Upright, target), false);
    assert.equal(checkPostureTransition(POSTURES.Upright, target).reason, 'server_only_posture');
    assert.equal(canTransitionPosture(POSTURES.Upright, target, 0n, { serverOverride: true }), true);
  }

  // Frozen blocks posture change.
  const frozen = 1n << BigInt(CREATURE_STATES.Frozen);
  assert.equal(canTransitionPosture(POSTURES.Upright, POSTURES.Crouched, frozen), false);
  assert.equal(checkPostureTransition(POSTURES.Upright, POSTURES.Crouched, frozen).reason, 'frozen');

  // Mounted / vehicle only dismounts to Upright.
  const riding = 1n << BigInt(CREATURE_STATES.RidingMount);
  assert.equal(canTransitionPosture(POSTURES.RidingCreature, POSTURES.Prone), false);
  assert.equal(canTransitionPosture(POSTURES.DrivingVehicle, POSTURES.Sitting), false);
  assert.equal(canTransitionPosture(POSTURES.RidingCreature, POSTURES.Upright), true);
  assert.equal(canTransitionPosture(POSTURES.Upright, POSTURES.Prone, riding), false);
  assert.equal(canTransitionPosture(POSTURES.Sitting, POSTURES.Upright, riding), true);

  // Swimming blocks Crouched, Prone, LyingDown, Sitting.
  const swimming = 1n << BigInt(CREATURE_STATES.Swimming);
  for (const bad of [POSTURES.Crouched, POSTURES.Prone, POSTURES.LyingDown, POSTURES.Sitting]) {
    assert.equal(canTransitionPosture(POSTURES.Upright, bad, swimming), false);
  }
  assert.equal(canTransitionPosture(POSTURES.Crouched, POSTURES.Upright, swimming), true);

  // Invalid inputs fail safely.
  assert.equal(canTransitionPosture(-1, POSTURES.Upright), false);
  assert.equal(canTransitionPosture(POSTURES.Upright, 99), false);
  assert.equal(checkPostureTransition(POSTURES.Upright, POSTURES.Crouched, -1n).reason, 'invalid_states');
});

test('CREATURE_STATES and decodeStateBitmask match all 41 States.def bits and detect unknown bits', () => {
  assert.equal(CREATURE_STATES.NumberOfStates, 41);
  assert.equal(CREATURE_STATE_NAMES.length, 41);
  assert.equal(CREATURE_STATES.Cover, 0);
  assert.equal(CREATURE_STATES.Combat, 1);
  assert.equal(CREATURE_STATES.Peace, 2);
  assert.equal(CREATURE_STATES.Meditate, 4);
  assert.equal(CREATURE_STATE_NAMES[4], 'alert'); // States.cpp:25
  assert.equal(CREATURE_STATES.Frozen, 17);
  assert.equal(CREATURE_STATES.Disguised, 35);
  assert.equal(CREATURE_STATES.KineticBurned, 40);

  const mask =
    (1n << BigInt(CREATURE_STATES.Cover)) |
    (1n << BigInt(CREATURE_STATES.Combat)) |
    (1n << BigInt(CREATURE_STATES.Meditate)) |
    (1n << BigInt(CREATURE_STATES.KineticBurned)) |
    (1n << 63n);
  const decoded = decodeStateBitmask(mask);
  assert.deepEqual(decoded.bits, [0, 1, 4, 40]);
  assert.deepEqual(decoded.names, ['cover', 'combat', 'alert', 'kineticBurned']);
  assert.equal(decoded.hasUnknownBits, true);
  assert.equal(decoded.unknownMask, 1n << 63n);

  // Decimal string and safe integer inputs work; out-of-range throws.
  assert.deepEqual(decodeStateBitmask('0').names, []);
  assert.deepEqual(decodeStateBitmask(5).bits, [0, 2]);
  assert.throws(() => decodeStateBitmask(-1n), RangeError);
  assert.throws(() => decodeStateBitmask(1n << 64n), RangeError);
  assert.throws(() => decodeStateBitmask('0x10'), RangeError);
});

test('PVP_FLAGS, PVP_FACTIONS, and decodePvpFlags match PvpData.h', () => {
  assert.equal(PVP_FLAGS.YouCanAttack, 1);
  assert.equal(PVP_FLAGS.CanAttackYou, 2);
  assert.equal(PVP_FLAGS.Declared, 4);
  assert.equal(PVP_FLAGS.HasEnemies, 8);
  assert.equal(PVP_FLAGS.IsPlayer, 16);
  assert.equal(PVP_FLAGS.IsEnemy, 32);
  assert.equal(PVP_FLAGS.WillBeDeclared, 64);
  assert.equal(PVP_FLAGS.WasDeclared, 128);
  assert.equal(PVP_FLAGS.YouCanHelp, 256);

  assert.equal(PVP_FACTIONS.Neutral, 0);
  assert.equal(PVP_FACTIONS.Rebel, 370444368);
  assert.equal(PVP_FACTIONS.Imperial, 3679112276);
  assert.equal(isAlignedFaction(PVP_FACTIONS.Imperial), true);
  assert.equal(isAlignedFaction(PVP_FACTIONS.Rebel), true);
  assert.equal(isAlignedFaction(PVP_FACTIONS.Neutral), false);

  const flags =
    PVP_FLAGS.YouCanAttack |
    PVP_FLAGS.Declared |
    PVP_FLAGS.HasEnemies |
    PVP_FLAGS.IsEnemy |
    PVP_FLAGS.WillBeDeclared |
    (1 << 31);
  const decoded = decodePvpFlags(flags >>> 0);
  assert.equal(decoded.youCanAttack, true);
  assert.equal(decoded.attackable, true);
  assert.equal(decoded.canAttackYou, false);
  assert.equal(decoded.declared, true);
  assert.equal(decoded.overt, true);
  assert.equal(decoded.hasEnemies, true);
  assert.equal(decoded.tef, true);
  assert.equal(decoded.isEnemy, true);
  assert.equal(decoded.enemy, true);
  assert.equal(decoded.willBeDeclared, true);
  assert.equal(decoded.transitioning, true);
  assert.equal(decoded.wasDeclared, false);
  assert.equal(decoded.isPlayer, false);
  assert.equal(decoded.youCanHelp, false);
  assert.equal(decoded.unknownBits, 0x80000000);

  assert.throws(() => decodePvpFlags(-1), RangeError);
  assert.throws(() => decodePvpFlags(0x100000000), RangeError);
  assert.throws(() => decodePvpFlags(1.5), RangeError);
});

test('classifyConLevel handles native special cases, table extrapolation, and fallback tiers', () => {
  assert.equal(CON_INDICES.Invulnerable, 0);
  assert.equal(CON_INDICES.Self, 5);
  assert.deepEqual(classifyConLevel(10, 10, { isSelf: true }), {
    tier: 'self', conIndex: 5, delta: 0, source: 'native',
  });
  assert.deepEqual(classifyConLevel(10, 50, { invulnerable: true }), {
    tier: 'invulnerable', conIndex: 0, delta: null, source: 'native',
  });
  assert.deepEqual(classifyConLevel(10, 50, { dead: true }), {
    tier: 'invulnerable', conIndex: 0, delta: null, source: 'native',
  });

  // Fallback tiers (level_con_table.iff absent from native/source/).
  assert.equal(classifyConLevel(20, 10).tier, 'gray');
  assert.equal(classifyConLevel(20, 15).tier, 'green');
  assert.equal(classifyConLevel(20, 18).tier, 'blue');
  assert.equal(classifyConLevel(20, 20).tier, 'white');
  assert.equal(classifyConLevel(20, 22).tier, 'yellow');
  assert.equal(classifyConLevel(20, 25).tier, 'red');
  assert.equal(classifyConLevel(20, 26).tier, 'purple');
  assert.equal(classifyConLevel(20, 20).source, 'fallback');

  // Table-driven lookup + extrapolation matches CuiCombatManager.cpp:2081-2126.
  const conTable = [
    { playerLevel: 10, thresholds: [1, 5, 8, 10, 11, 13, 16] },
    { playerLevel: 20, thresholds: [1, 12, 16, 19, 21, 24, 28] },
  ];
  assert.deepEqual(classifyConLevel(20, 19, { conTable }), {
    tier: 'white', conIndex: 4, delta: -1, source: 'table',
  });
  // Above max table level (30 = 20 + 10): thresholds shift by +10.
  assert.deepEqual(classifyConLevel(30, 34, { conTable }), {
    tier: 'yellow', conIndex: 6, delta: 4, source: 'table',
  });

  // Invalid levels fail safely.
  assert.equal(classifyConLevel(0, 10).tier, 'unknown');
  assert.equal(classifyConLevel(NaN, 10).tier, 'unknown');
  assert.equal(classifyConLevel(10, -5).tier, 'unknown');
});

test('computeHamPoolState and HAM_POOL_INDICES handle wounds, zero max, and non-finite guards', () => {
  assert.deepEqual(HAM_POOL_INDICES, [ATTRIBUTES.Health, ATTRIBUTES.Action, ATTRIBUTES.Mind]);

  const healthy = computeHamPoolState(750, 1000, 100);
  assert.equal(healthy.valid, true);
  assert.equal(healthy.effectiveMax, 900);
  assert.equal(healthy.clampedCurrent, 750);
  assert.equal(healthy.ratio, 0.75);
  assert.equal(healthy.effectiveRatio, 750 / 900);
  assert.equal(healthy.woundRatio, 0.1);
  assert.equal(healthy.incapacitated, false);

  // Current exceeding effectiveMax clamps clampedCurrent.
  const over = computeHamPoolState(950, 1000, 200);
  assert.equal(over.effectiveMax, 800);
  assert.equal(over.clampedCurrent, 800);
  assert.equal(over.effectiveRatio, 1);

  // Wounds equal/exceeding max -> incapacitated, no NaN/div0.
  const woundedOut = computeHamPoolState(100, 500, 600);
  assert.equal(woundedOut.effectiveMax, 0);
  assert.equal(woundedOut.effectiveRatio, 0);
  assert.equal(woundedOut.woundRatio, 1);
  assert.equal(woundedOut.incapacitated, true);

  // Zero current or zero max -> incapacitated.
  assert.equal(computeHamPoolState(0, 1000, 0).incapacitated, true);
  assert.equal(computeHamPoolState(0, 0, 0).ratio, 0);
  assert.equal(computeHamPoolState(0, 0, 0).incapacitated, true);

  // Negative wounds clamp to 0.
  assert.equal(computeHamPoolState(500, 1000, -50).wounds, 0);

  // Non-finite inputs fail safely without NaN.
  for (const bad of [NaN, Infinity, -Infinity, null, '100']) {
    const res = computeHamPoolState(bad, 1000, 0);
    assert.equal(res.valid, false);
    assert.equal(res.ratio, 0);
    assert.equal(res.incapacitated, true);
  }
});
