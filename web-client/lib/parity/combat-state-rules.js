// Zero-dependency browser/Node-safe Tier-3 combat state, posture, PvP,
// con-level, and HAM pool rules verified against native/source/.
//
// References:
//   - Postures: swgSharedUtility/src/shared/Postures.def:48-70, Postures.cpp:19-36
//   - States:   swgSharedUtility/src/shared/States.def:43-91, States.cpp:19-62
//   - PvP:      sharedGame/src/shared/core/PvpData.h:12-70
//   - Con:      clientUserInterface/src/shared/core/CuiCombatManager.cpp:205-206,834-938,2050-2134
//   - Pools:    swgSharedUtility/src/shared/Attributes.def:13-38
//   - Incap:    clientGame/src/shared/object/CreatureObject.cpp:4989-4999

// Postures::Enumerator (Postures.def:52-69)
export const POSTURES = Object.freeze({
  Invalid: -1,
  Upright: 0,
  Crouched: 1,
  Prone: 2,
  Sneaking: 3,
  Blocking: 4,
  Climbing: 5,
  Flying: 6,
  LyingDown: 7,
  Sitting: 8,
  SkillAnimating: 9,
  DrivingVehicle: 10,
  RidingCreature: 11,
  KnockedDown: 12,
  Incapacitated: 13,
  Dead: 14,
  NumberOfPostures: 15,
});

// Postures.cpp:19-36
export const POSTURE_NAMES = Object.freeze([
  'upright',
  'crouched',
  'prone',
  'sneaking',
  'blocking',
  'climbing',
  'flying',
  'lyingDown',
  'sitting',
  'skillAnimating',
  'drivingVehicle',
  'ridingCreature',
  'knockedDown',
  'incapacitated',
  'dead',
]);

// States::Enumerator (States.def:47-90) — 41 states (bits 0..40)
export const CREATURE_STATES = Object.freeze({
  Invalid: -1,
  Cover: 0,
  Combat: 1,
  Peace: 2,
  Aiming: 3,
  Meditate: 4,
  Berserk: 5,
  FeignDeath: 6,
  CombatAttitudeEvasive: 7,
  CombatAttitudeNormal: 8,
  CombatAttitudeAggressive: 9,
  Tumbling: 10,
  Rallied: 11,
  Stunned: 12,
  Blinded: 13,
  Dizzy: 14,
  Intimidated: 15,
  Immobilized: 16,
  Frozen: 17,
  Swimming: 18,
  SittingOnChair: 19,
  Crafting: 20,
  GlowingJedi: 21,
  MaskScent: 22,
  Poisoned: 23,
  Bleeding: 24,
  Diseased: 25,
  OnFire: 26,
  RidingMount: 27,
  MountedCreature: 28,
  PilotingShip: 29,
  ShipOperations: 30,
  ShipGunner: 31,
  ShipInterior: 32,
  PilotingPobShip: 33,
  PerformingDeathBlow: 34,
  Disguised: 35,
  ElectricBurned: 36,
  ColdBurned: 37,
  AcidBurned: 38,
  EnergyBurned: 39,
  KineticBurned: 40,
  NumberOfStates: 41,
});

// States.cpp:19-62 (note bit 4 is enum Meditate, string name "alert")
export const CREATURE_STATE_NAMES = Object.freeze([
  'cover',
  'combat',
  'peace',
  'aiming',
  'alert',
  'berserk',
  'feignDeath',
  'combatAttitudeEvasive',
  'combatAttitudeNormal',
  'combatAttitudeAggressive',
  'tumbling',
  'rallied',
  'stunned',
  'blinded',
  'dizzy',
  'intimidated',
  'immobilized',
  'frozen',
  'swimming',
  'sittingOnChair',
  'crafting',
  'glowingJedi',
  'maskScent',
  'poisoned',
  'bleeding',
  'diseased',
  'onFire',
  'ridingMount',
  'mountedCreature',
  'pilotingShip',
  'shipOperations',
  'shipGunner',
  'shipInterior',
  'pilotingPobShip',
  'performingDeathBlow',
  'disguised',
  'electricBurned',
  'coldBurned',
  'acidBurned',
  'energyBurned',
  'kineticBurned',
]);

const KNOWN_STATE_MASK = (1n << BigInt(CREATURE_STATES.NumberOfStates)) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;

// PvpStatusFlags (PvpData.h:12-26)
export const PVP_FLAGS = Object.freeze({
  YouCanAttack: 1 << 0,
  CanAttackYou: 1 << 1,
  Declared: 1 << 2,
  HasEnemies: 1 << 3,
  IsPlayer: 1 << 4,
  IsEnemy: 1 << 5,
  WillBeDeclared: 1 << 6,
  WasDeclared: 1 << 7,
  YouCanHelp: 1 << 8,
});

const KNOWN_PVP_MASK = (1 << 9) - 1;

// PvpData faction CRCs (PvpData.h:35-69)
export const PVP_FACTIONS = Object.freeze({
  Neutral: 0,
  Rebel: 370444368,
  Imperial: 3679112276,
  GcwGridSize: 500,
});

// Attributes::Enumerator (Attributes.def:15-21)
export const ATTRIBUTES = Object.freeze({
  Health: 0,
  Constitution: 1,
  Action: 2,
  Stamina: 3,
  Mind: 4,
  Willpower: 5,
  NumberOfAttributes: 6,
});

export const HAM_POOL_INDICES = Object.freeze([
  ATTRIBUTES.Health,
  ATTRIBUTES.Action,
  ATTRIBUTES.Mind,
]);

// Active NGE vital pools (Mind was retired as a combat/incap pool in NGE).
export const VITAL_POOL_INDICES = Object.freeze([
  ATTRIBUTES.Health,
  ATTRIBUTES.Action,
]);

// CuiCombatManager.cpp:205-206 (only hardcoded con indices in C++ source)
export const CON_INDICES = Object.freeze({
  Invulnerable: 0,
  Self: 5,
});

// Fallback delta tiers used only when datatables/player/level_con_table.iff
// (an external .tre asset absent from native/source/) is not provided.
export const DEFAULT_CON_DELTA_TIERS = Object.freeze([
  Object.freeze({ maxDelta: -6, tier: 'gray', conIndex: 1 }),
  Object.freeze({ maxDelta: -3, tier: 'green', conIndex: 2 }),
  Object.freeze({ maxDelta: -1, tier: 'blue', conIndex: 3 }),
  Object.freeze({ maxDelta: 0, tier: 'white', conIndex: 4 }),
  Object.freeze({ maxDelta: 2, tier: 'yellow', conIndex: 6 }),
  Object.freeze({ maxDelta: 5, tier: 'red', conIndex: 7 }),
  Object.freeze({ maxDelta: Infinity, tier: 'purple', conIndex: 8 }),
]);

const DEFAULT_TIER_BY_INDEX = Object.freeze({
  0: 'invulnerable',
  1: 'gray',
  2: 'green',
  3: 'blue',
  4: 'white',
  5: 'self',
  6: 'yellow',
  7: 'red',
  8: 'purple',
});

function isValidPosture(value) {
  return Number.isInteger(value) && value >= 0 && value < POSTURES.NumberOfPostures;
}

function normalizeStateMask(states) {
  if (states === undefined || states === null) return 0n;
  let mask;
  if (typeof states === 'bigint') {
    mask = states;
  } else if (typeof states === 'number') {
    if (!Number.isSafeInteger(states) || states < 0) {
      throw new RangeError('state bitmask must be a non-negative uint64 bigint, decimal string, or safe integer');
    }
    mask = BigInt(states);
  } else if (typeof states === 'string' && /^\d+$/.test(states)) {
    const trimmed = states.replace(/^0+/, '');
    if (trimmed.length > 20) {
      throw new RangeError('state bitmask out of uint64 range');
    }
    mask = BigInt(states);
  } else {
    throw new RangeError('state bitmask must be a non-negative uint64 bigint, decimal string, or safe integer');
  }
  if (mask < 0n || mask > MAX_UINT64) {
    throw new RangeError('state bitmask out of uint64 range');
  }
  return mask;
}

function hasState(mask, bit) {
  return (mask & (1n << BigInt(bit))) !== 0n;
}

export function getPostureName(posture) {
  return isValidPosture(posture) ? POSTURE_NAMES[posture] : null;
}

// Check posture transition legality. The server owns final authority via
// UpdatePostureMessage (pass { serverOverride: true } when applying server updates).
export function checkPostureTransition(from, to, states = 0n, options = {}) {
  if (!isValidPosture(from) || !isValidPosture(to)) {
    return { allowed: false, reason: 'invalid_posture' };
  }
  if (options && typeof options === 'object' && Object.hasOwn(options, 'serverOverride') && options.serverOverride) {
    return { allowed: true, reason: null };
  }
  if (from === to) {
    return { allowed: true, reason: null };
  }

  let mask;
  try {
    mask = normalizeStateMask(states);
  } catch {
    return { allowed: false, reason: 'invalid_states' };
  }

  if (from === POSTURES.Dead) {
    return { allowed: false, reason: 'dead' };
  }
  if (from === POSTURES.Incapacitated) {
    return { allowed: false, reason: 'incapacitated' };
  }
  if (from === POSTURES.KnockedDown) {
    return { allowed: false, reason: 'knocked_down' };
  }
  if (to === POSTURES.Dead || to === POSTURES.Incapacitated || to === POSTURES.KnockedDown) {
    return { allowed: false, reason: 'server_only_posture' };
  }
  if (hasState(mask, CREATURE_STATES.Frozen)) {
    return { allowed: false, reason: 'frozen' };
  }
  if (
    from === POSTURES.DrivingVehicle ||
    from === POSTURES.RidingCreature ||
    hasState(mask, CREATURE_STATES.RidingMount)
  ) {
    if (to !== POSTURES.Upright) {
      return { allowed: false, reason: 'mounted_must_stand' };
    }
  }
  if (hasState(mask, CREATURE_STATES.Swimming)) {
    if (
      to === POSTURES.Crouched ||
      to === POSTURES.Prone ||
      to === POSTURES.LyingDown ||
      to === POSTURES.Sitting
    ) {
      return { allowed: false, reason: 'swimming' };
    }
  }

  return { allowed: true, reason: null };
}

export function canTransitionPosture(from, to, states = 0n, options = {}) {
  return checkPostureTransition(from, to, states, options).allowed;
}

// Decode a 64-bit States::Enumerator bitmask (States.def:49-90).
export function decodeStateBitmask(bigintMask) {
  const mask = normalizeStateMask(bigintMask);
  const bits = [];
  const names = [];
  for (let i = 0; i < CREATURE_STATES.NumberOfStates; i++) {
    if ((mask & (1n << BigInt(i))) !== 0n) {
      bits.push(i);
      names.push(CREATURE_STATE_NAMES[i]);
    }
  }
  const unknownMask = mask & ~KNOWN_STATE_MASK;
  return {
    raw: mask,
    bits,
    names,
    hasUnknownBits: unknownMask !== 0n,
    unknownMask,
  };
}

// Decode a uint32 PvpStatusFlags bitfield (PvpData.h:12-26).
export function decodePvpFlags(flagsUint32) {
  if (
    typeof flagsUint32 !== 'number' ||
    !Number.isInteger(flagsUint32) ||
    flagsUint32 < 0 ||
    flagsUint32 > 0xffffffff
  ) {
    throw new RangeError('flagsUint32 must be an integer in 0..0xffffffff');
  }
  const raw = flagsUint32 >>> 0;
  const youCanAttack = (raw & PVP_FLAGS.YouCanAttack) !== 0;
  const canAttackYou = (raw & PVP_FLAGS.CanAttackYou) !== 0;
  const declared = (raw & PVP_FLAGS.Declared) !== 0;
  const hasEnemies = (raw & PVP_FLAGS.HasEnemies) !== 0;
  const isPlayer = (raw & PVP_FLAGS.IsPlayer) !== 0;
  const isEnemy = (raw & PVP_FLAGS.IsEnemy) !== 0;
  const willBeDeclared = (raw & PVP_FLAGS.WillBeDeclared) !== 0;
  const wasDeclared = (raw & PVP_FLAGS.WasDeclared) !== 0;
  const youCanHelp = (raw & PVP_FLAGS.YouCanHelp) !== 0;
  const unknownBits = (raw & ~KNOWN_PVP_MASK) >>> 0;

  return {
    raw,
    youCanAttack,
    canAttackYou,
    declared,
    hasEnemies,
    isPlayer,
    isEnemy,
    willBeDeclared,
    wasDeclared,
    youCanHelp,
    // Derived convenience aliases matching native UI usage:
    attackable: youCanAttack,
    overt: declared,
    tef: hasEnemies,
    enemy: isEnemy,
    transitioning: willBeDeclared || wasDeclared,
    unknownBits,
  };
}

export function isAlignedFaction(factionId) {
  return factionId === PVP_FACTIONS.Imperial || factionId === PVP_FACTIONS.Rebel;
}

// Classify target con level relative to player level.
// Follows CuiCombatManager.cpp:2050-2134:
//   - isSelf => conIndex 5 ('self')
//   - invulnerable or dead => conIndex 0 ('invulnerable')
//   - when options.conTable (array of { playerLevel, thresholds: number[] }) is
//     supplied, performs exact native table lookup + extrapolation above max level.
//   - otherwise uses DEFAULT_CON_DELTA_TIERS and marks source: 'fallback'.
export function classifyConLevel(playerLevel, targetLevel, options = {}) {
  const opts = options && typeof options === 'object' ? options : null;
  if (opts && Object.hasOwn(opts, 'isSelf') && opts.isSelf) {
    return { tier: 'self', conIndex: CON_INDICES.Self, delta: 0, source: 'native' };
  }
  if (opts && ((Object.hasOwn(opts, 'invulnerable') && opts.invulnerable) || (Object.hasOwn(opts, 'dead') && opts.dead))) {
    return { tier: 'invulnerable', conIndex: CON_INDICES.Invulnerable, delta: null, source: 'native' };
  }
  if (
    typeof playerLevel !== 'number' ||
    !Number.isFinite(playerLevel) ||
    !Number.isInteger(playerLevel) ||
    playerLevel < 1 ||
    typeof targetLevel !== 'number' ||
    !Number.isFinite(targetLevel) ||
    !Number.isInteger(targetLevel) ||
    targetLevel < 1
  ) {
    return { tier: 'unknown', conIndex: null, delta: null, source: 'invalid' };
  }

  const delta = targetLevel - playerLevel;

  const conTable = opts && Object.hasOwn(opts, 'conTable') ? opts.conTable : undefined;
  if (Array.isArray(conTable) && conTable.length > 0) {
    const validRows = conTable.filter(
      (row) => row && typeof row === 'object' && Number.isFinite(row.playerLevel),
    );
    if (validRows.length > 0) {
      const sorted = [...validRows].sort((a, b) => a.playerLevel - b.playerLevel);
      const highest = sorted[sorted.length - 1];
      let entry = null;
      let levelDifference = 0;

      if (playerLevel > highest.playerLevel) {
        entry = highest;
        levelDifference = playerLevel - highest.playerLevel;
      } else {
        entry = sorted.find((row) => row.playerLevel === playerLevel) ?? null;
      }

      if (entry) {
        let conIndex = 1;
        if (Array.isArray(entry.thresholds)) {
          for (let i = 0; i < entry.thresholds.length; i++) {
            if (!Object.hasOwn(entry.thresholds, i)) break;
            const threshold = entry.thresholds[i];
            if (typeof threshold !== 'number' || !Number.isFinite(threshold)) break;
            if (threshold + levelDifference > targetLevel) break;
            conIndex = i + 1;
          }
        }
        const rawTierNames = opts && Object.hasOwn(opts, 'tierNames') ? opts.tierNames : undefined;
        const tierNames = rawTierNames && typeof rawTierNames === 'object'
          ? rawTierNames
          : DEFAULT_TIER_BY_INDEX;
        return {
          tier: Object.hasOwn(tierNames, conIndex) ? (tierNames[conIndex] ?? 'unknown') : 'unknown',
          conIndex,
          delta,
          source: 'table',
        };
      }
    }
  }

  for (const bucket of DEFAULT_CON_DELTA_TIERS) {
    if (delta <= bucket.maxDelta) {
      return {
        tier: bucket.tier,
        conIndex: bucket.conIndex,
        delta,
        source: 'fallback',
      };
    }
  }
  return { tier: 'purple', conIndex: 8, delta, source: 'fallback' };
}

// Compute safe HAM pool state respecting wounds and guarding against NaN/0.
// In SWG Source NGE (CreatureObject.cpp:4989-4992), incapacitation is strictly
// posture-driven (and Mind/Action depletion do not incapacitate). Optional
// `options` supports `{ posture, poolIndex, useWounds }` without breaking the
// 3-argument legacy signature.
export function computeHamPoolState(current, max, wounds = 0, options = {}) {
  if (
    typeof current !== 'number' ||
    !Number.isFinite(current) ||
    typeof max !== 'number' ||
    !Number.isFinite(max) ||
    typeof wounds !== 'number' ||
    !Number.isFinite(wounds)
  ) {
    return {
      valid: false,
      current: 0,
      max: 0,
      wounds: 0,
      effectiveMax: 0,
      clampedCurrent: 0,
      ratio: 0,
      effectiveRatio: 0,
      woundRatio: 0,
      incapacitated: true,
    };
  }

  const opts = options && typeof options === 'object' ? options : null;
  const useWounds = !(opts && Object.hasOwn(opts, 'useWounds') && opts.useWounds === false);
  const safeMax = Math.max(0, max);
  const safeWounds = useWounds ? Math.max(0, wounds) : 0;
  const effectiveMax = Math.max(0, safeMax - safeWounds);
  const clampedCurrent = Math.min(Math.max(0, current), effectiveMax);
  const ratio = safeMax > 0 ? Math.min(1, Math.max(0, current / safeMax)) : 0;
  const effectiveRatio = effectiveMax > 0 ? clampedCurrent / effectiveMax : 0;
  const woundRatio = safeMax > 0 ? Math.min(1, safeWounds / safeMax) : 0;

  let incapacitated;
  if (opts && Object.hasOwn(opts, 'posture') && isValidPosture(opts.posture)) {
    incapacitated = opts.posture === POSTURES.Incapacitated || opts.posture === POSTURES.Dead;
  } else if (opts && Object.hasOwn(opts, 'poolIndex') && opts.poolIndex !== ATTRIBUTES.Health) {
    incapacitated = false;
  } else {
    incapacitated = current <= 0 || effectiveMax <= 0;
  }

  return {
    valid: true,
    current,
    max: safeMax,
    wounds: safeWounds,
    effectiveMax,
    clampedCurrent,
    ratio,
    effectiveRatio,
    woundRatio,
    incapacitated,
  };
}
