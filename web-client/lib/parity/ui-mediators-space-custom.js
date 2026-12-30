// Pure, zero-dependency, browser/Node-safe state models for SWG Tier 4 & Tier 7 UI mediators.
// Cross-checked against native C++ mediators in swgClientUserInterface/src/shared/page/:
//   - SwgCuiShipComponentManagement.cpp, SwgCuiShipComponentDetail.cpp     (ShipComponentModel)
//   - SwgCuiSpaceRadarPlanar.cpp, SwgCuiSpaceRadarSpherical*.cpp           (SpaceRadarModel)
//   - SwgCuiWeaponGroupAssignment.cpp                                      (WeaponGroupModel)
//   - SwgCuiHyperspaceMap.cpp                                              (HyperspaceMapModel)
//   - SwgCuiImageDesignerDesigner.cpp, SwgCuiImageDesignerRecipient.cpp    (ImageDesignerModel)
//   - SwgCuiCybernetics.cpp                                                (CyberneticsModel)
//   - SwgCuiExpertise.cpp, SwgCuiRoadmap.cpp                               (ExpertiseRoadmapModel)
//   - SwgCuiBiographyEdit.cpp, SwgCuiCollections.cpp                       (BiographyCollectionsModel)

export const SWG_SHIP_LIMITS = Object.freeze({
  terminalMaxRange: 16, // SwgCuiShipComponentManagement.cpp:78
  maxSlots: 32,
});

export const SWG_SPACE_RADAR_CONSTANTS = Object.freeze({
  decayTimeMs: 3_000, // SwgCuiSpaceRadarPlanar.cpp:54
  defaultPlanarTiltRad: (30 * Math.PI) / 180, // SwgCuiSpaceRadarPlanar.cpp:97-98
  defaultRange: 2_048,
  minRange: 256,
  maxRange: 16_384,
});

export const SWG_HYPERSPACE_ZONES = Object.freeze([
  'space_corellia',
  'space_dantooine',
  'space_dathomir',
  'space_endor',
  'space_lok',
  'space_naboo',
  'space_rori',
  'space_talus',
  'space_tatooine',
  'space_yavin4',
  'space_kashyyyk',
  'space_ord_mantell', // SwgCuiHyperspaceMap.cpp:41,69-80
]);

export const SWG_IMAGE_DESIGN_LIMITS = Object.freeze({
  maxTimeOutsideTentMs: 30_000, // SwgCuiImageDesignerDesigner.cpp:75
  warnTimeIncrementMs: 5_000, // SwgCuiImageDesignerDesigner.cpp:76
  defaultSessionDurationMs: 300_000,
  maxChanges: 64,
});

export const SWG_CYBERNETIC_SLOTS = Object.freeze([
  'torso',
  'arm_left',
  'arm_right',
  'leg_left',
  'leg_right',
  'hand_left',
  'hand_right',
  'foot_left',
  'foot_right',
]);

export const SWG_ROADMAP_CONSTANTS = Object.freeze({
  numProfessions: 9, // SwgCuiRoadmap.cpp:73
  defaultMaxExpertisePoints: 45,
});

export const SWG_BIOGRAPHY_LIMITS = Object.freeze({
  maxLength: 2_048,
  displayTimeoutMs: 5_000, // SwgCuiBiographyEdit.cpp:33
});

const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const BIO_CONTROL_AND_BIDI_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

function isPlainKey(value) {
  return typeof value === 'string' && SAFE_KEY_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function safeStr(input) {
  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') return String(input);
  return '';
}

function safeNum(value) {
  if (typeof value === 'number') return value;
  try {
    return Number(value);
  } catch {
    return NaN;
  }
}

function finiteOr(value, fallback) {
  const n = safeNum(value);
  return Number.isFinite(n) ? n : fallback;
}

const MAX_SHIP_COMPONENT_STAT = 1e12;
const MAX_EXPERTISE_POINTS = 10_000;
const MAX_EXPERTISE_RANK = 1_000;
const MAX_EXPERTISE_COST_PER_RANK = 1_000;
const MAX_EXPERTISE_RESET_COST = Number.MAX_SAFE_INTEGER;

function sanitizeText(input, maxLength = 64) {
  const raw = safeStr(input);
  if (!raw) return '';
  const cleaned = raw
    .toWellFormed()
    .replace(/[\t\r\n]+/g, ' ')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 64;
  return cleaned.length > limit ? cleaned.slice(0, limit) : cleaned;
}

export function sanitizeBiographyText(input, maxLength = SWG_BIOGRAPHY_LIMITS.maxLength) {
  if (typeof input !== 'string') return '';
  const normalized = input
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(BIO_CONTROL_AND_BIDI_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : SWG_BIOGRAPHY_LIMITS.maxLength;
  return normalized.length > limit ? normalized.slice(0, limit) : normalized;
}

function safeRatio(current, maximum) {
  const max = safeNum(maximum);
  const cur = safeNum(current);
  if (Number.isNaN(max) || max <= 0) {
    return Object.freeze({ current: Number.isFinite(cur) ? Math.max(0, cur) : 0, maximum: 0, ratio: 0, valid: false });
  }
  if (max === Infinity) {
    return Object.freeze({
      current: Number.isFinite(cur) ? Math.max(0, cur) : (cur === Infinity ? cur : 0),
      maximum: max,
      ratio: cur === Infinity ? 1 : 0,
      valid: true,
    });
  }
  if (cur === Infinity) {
    return Object.freeze({ current: cur, maximum: max, ratio: 1, valid: true });
  }
  const safeCur = Number.isFinite(cur) ? Math.max(0, cur) : 0;
  return Object.freeze({ current: safeCur, maximum: max, ratio: clamp(safeCur / max, 0, 1), valid: true });
}

function fail(code, error) {
  return Object.freeze({ ok: false, code, error });
}

function ok(extra = {}) {
  return Object.freeze({ ok: true, ...extra });
}

function defaultClock() {
  if (typeof globalThis.performance?.now === 'function') return globalThis.performance.now();
  return Date.now();
}

function makeMonotonicReader(clockFn) {
  const fn = typeof clockFn === 'function' ? clockFn : defaultClock;
  let last = -Infinity;
  return (explicitNow) => {
    const raw = explicitNow !== undefined ? explicitNow : fn();
    const value = Number.isFinite(raw) ? raw : last === -Infinity ? 0 : last;
    if (value < last) return last;
    last = value;
    return value;
  };
}

// ---------------------------------------------------------------------------
// 1. ShipComponentModel (SwgCuiShipComponentManagement, SwgCuiShipComponentDetail)
// ---------------------------------------------------------------------------
export class ShipComponentModel {
  #chassisKey;
  #maxMass;
  #reactorOutput;
  #slots = new Map();
  #seq = 0;

  constructor({ chassisKey = 'chassis_0', maxMass = 100_000, reactorOutput = 0 } = {}) {
    this.#chassisKey = isPlainKey(chassisKey) ? chassisKey : 'chassis_0';
    this.#maxMass = clamp(Number.isFinite(safeNum(maxMass)) ? safeNum(maxMass) : 100_000, 0, MAX_SHIP_COMPONENT_STAT);
    this.#reactorOutput = clamp(Number.isFinite(safeNum(reactorOutput)) ? safeNum(reactorOutput) : 0, 0, MAX_SHIP_COMPONENT_STAT);
  }

  defineSlot(slotKey, { kind = 'generic', allowed = true } = {}) {
    if (!isPlainKey(slotKey) || (!this.#slots.has(slotKey) && this.#slots.size >= SWG_SHIP_LIMITS.maxSlots)) return false;
    this.#slots.set(slotKey, {
      slotKey,
      kind: sanitizeText(kind, 32).toLowerCase() || 'generic',
      allowed: allowed !== false,
      component: null,
    });
    return true;
  }

  installComponent(slotKey, comp) {
    const slot = this.#slots.get(slotKey);
    if (!slot) return fail('unknown_slot', 'Chassis slot not found.');
    if (!slot.allowed) return fail('slot_disallowed', 'Slot cannot accept components.');
    if (!comp || !isPlainKey(comp.key)) return fail('invalid_component_key', 'Invalid component key.');

    const mass = clamp(Number.isFinite(safeNum(comp.mass)) ? safeNum(comp.mass) : 0, 0, MAX_SHIP_COMPONENT_STAT);
    const energyDrain = clamp(Number.isFinite(safeNum(comp.energyDrain)) ? safeNum(comp.energyDrain) : 0, 0, MAX_SHIP_COMPONENT_STAT);
    const energyGen = clamp(Number.isFinite(safeNum(comp.energyGeneration)) ? safeNum(comp.energyGeneration) : 0, 0, MAX_SHIP_COMPONENT_STAT);
    const armor = safeRatio(comp.armor, comp.maxArmor);
    const hasHp = comp.hitpoints !== undefined && comp.hitpoints !== null;
    const hp = hasHp
      ? safeRatio(comp.hitpoints, comp.maxHitpoints)
      : Object.freeze({
        current: 0,
        maximum: Number.isFinite(safeNum(comp.maxHitpoints)) ? Math.max(0, safeNum(comp.maxHitpoints)) : 0,
        ratio: 0,
        valid: false,
      });
    const explicitlyDestroyed = Boolean(comp.destroyed);
    const destroyed = explicitlyDestroyed || (hp.valid && hp.current <= 0);

    slot.component = {
      key: comp.key,
      name: sanitizeText(comp.name ?? comp.key, 64) || comp.key,
      mass,
      energyDrain,
      energyGeneration: energyGen,
      armor,
      hitpoints: hp,
      explicitlyDestroyed,
      destroyed,
    };
    this.#seq += 1;
    return ok({
      command: Object.freeze({
        type: 'installShipComponent',
        chassisKey: this.#chassisKey,
        slotKey,
        componentKey: comp.key,
        seq: this.#seq,
      }),
    });
  }

  uninstallComponent(slotKey) {
    const slot = this.#slots.get(slotKey);
    if (!slot) return fail('unknown_slot', 'Chassis slot not found.');
    if (!slot.component) return fail('slot_empty', 'Slot is already empty.');
    const removedKey = slot.component.key;
    slot.component = null;
    this.#seq += 1;
    return ok({
      command: Object.freeze({
        type: 'uninstallShipComponent',
        chassisKey: this.#chassisKey,
        slotKey,
        componentKey: removedKey,
        seq: this.#seq,
      }),
    });
  }

  updateCondition(slotKey, { hitpoints, maxHitpoints, armor, maxArmor, destroyed } = {}) {
    const slot = this.#slots.get(slotKey);
    if (!slot?.component) return false;
    const c = slot.component;
    if (hitpoints !== undefined || maxHitpoints !== undefined) {
      c.hitpoints = safeRatio(hitpoints ?? c.hitpoints.current, maxHitpoints ?? c.hitpoints.maximum);
      if (destroyed !== undefined) {
        c.explicitlyDestroyed = Boolean(destroyed);
      }
      c.destroyed = c.explicitlyDestroyed || (c.hitpoints.valid ? c.hitpoints.current <= 0 : c.destroyed);
    } else if (destroyed !== undefined) {
      c.explicitlyDestroyed = Boolean(destroyed);
      c.destroyed = c.explicitlyDestroyed || (c.hitpoints.valid ? c.hitpoints.current <= 0 : false);
    }
    if (armor !== undefined || maxArmor !== undefined) {
      c.armor = safeRatio(armor ?? c.armor.current, maxArmor ?? c.armor.maximum);
    }
    return true;
  }

  buildRepair(slotKey) {
    const slot = this.#slots.get(slotKey);
    if (!slot) return fail('unknown_slot', 'Chassis slot not found.');
    if (!slot.component) return fail('slot_empty', 'No component installed in slot.');
    const c = slot.component;
    if (!c.destroyed && (!c.hitpoints.valid || c.hitpoints.current >= c.hitpoints.maximum)) {
      return fail('already_full', 'Component does not require repair.');
    }
    this.#seq += 1;
    return ok({
      command: Object.freeze({
        type: 'repairShipComponentInSlot',
        chassisKey: this.#chassisKey,
        slotKey,
        componentKey: c.key,
        seq: this.#seq,
      }),
    });
  }

  getBalance() {
    let totalMass = 0;
    let totalEnergyDrain = 0;
    let reactorGeneration = this.#reactorOutput;
    const destroyedSlots = [];

    for (const slot of this.#slots.values()) {
      const c = slot.component;
      if (!c) continue;
      totalMass += c.mass;
      totalEnergyDrain += c.energyDrain;
      if (!c.destroyed) reactorGeneration += c.energyGeneration;
      if (c.destroyed) destroyedSlots.push(slot.slotKey);
    }

    const massRatio = safeRatio(totalMass, this.#maxMass);
    const reactorRatio = safeRatio(totalEnergyDrain, reactorGeneration);
    const surplusEnergy = Number.isFinite(reactorGeneration) && Number.isFinite(totalEnergyDrain)
      ? reactorGeneration - totalEnergyDrain
      : reactorGeneration === totalEnergyDrain ? 0 : reactorGeneration > totalEnergyDrain ? Infinity : -Infinity;
    return Object.freeze({
      chassisKey: this.#chassisKey,
      totalMass,
      maxMass: this.#maxMass,
      massRatio: massRatio.ratio,
      massOverload: this.#maxMass > 0 && totalMass > this.#maxMass,
      totalEnergyDrain,
      reactorGeneration,
      surplusEnergy,
      reactorRatio: reactorRatio.ratio,
      reactorOverload: totalEnergyDrain > reactorGeneration,
      destroyedSlots: Object.freeze(destroyedSlots),
      slotCount: this.#slots.size,
    });
  }
}

// ---------------------------------------------------------------------------
// 2. SpaceRadarModel (SwgCuiSpaceRadarPlanar & SwgCuiSpaceRadarSpherical)
// ---------------------------------------------------------------------------
const SPACE_BLIP_CLASSES = new Set([
  'friendly',
  'hostile',
  'neutral',
  'asteroid',
  'mining',
  'station',
  'waypoint',
  'missile',
  'other',
]);

export class SpaceRadarModel {
  #range;
  #planarTiltRad;

  constructor({
    range = SWG_SPACE_RADAR_CONSTANTS.defaultRange,
    planarTiltRad = SWG_SPACE_RADAR_CONSTANTS.defaultPlanarTiltRad,
  } = {}) {
    this.#range = clamp(safeNum(range), SWG_SPACE_RADAR_CONSTANTS.minRange, SWG_SPACE_RADAR_CONSTANTS.maxRange);
    this.#planarTiltRad = Number.isFinite(safeNum(planarTiltRad))
      ? safeNum(planarTiltRad)
      : SWG_SPACE_RADAR_CONSTANTS.defaultPlanarTiltRad;
  }

  getRange() {
    return this.#range;
  }

  setRange(range) {
    this.#range = clamp(safeNum(range), SWG_SPACE_RADAR_CONSTANTS.minRange, SWG_SPACE_RADAR_CONSTANTS.maxRange);
    return this.#range;
  }

  classifyBlip(entity) {
    if (!entity || typeof entity !== 'object') return 'other';
    if (SPACE_BLIP_CLASSES.has(entity.blipClass)) return entity.blipClass;
    if (entity.isMissile) return 'missile';
    if (entity.isWaypoint) return 'waypoint';
    if (entity.isStation) return 'station';
    if (entity.isMining) return 'mining';
    if (entity.isAsteroid) return 'asteroid';
    if (entity.isHostile) return 'hostile';
    if (entity.isFriendly) return 'friendly';
    return 'neutral';
  }

  project(viewer, target) {
    if (!viewer || !target) return null;
    if (!Number.isFinite(viewer.x) || !Number.isFinite(viewer.y) || !Number.isFinite(viewer.z)) return null;
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.z)) return null;

    const dx = target.x - viewer.x;
    const dy = target.y - viewer.y;
    const dz = target.z - viewer.z;
    const distance = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || !Number.isFinite(distance)) {
      return null;
    }
    const outOfRange = distance > this.#range;
    const inv = distance === 0 ? 0 : 1 / distance;

    // Spherical coordinates (azimuth around +Y from +Z forward, elevation from XZ plane)
    const dirX = dx * inv;
    const dirY = dy * inv;
    const dirZ = dz * inv;
    const azimuth = distance === 0 ? 0 : Math.atan2(dx, dz);
    const elevation = distance === 0 ? 0 : Math.asin(clamp(dirY, -1, 1));

    const normDist = this.#range > 0 ? clamp(distance / this.#range, 0, 1) : 0;
    // Planar tilted display projection (SwgCuiSpaceRadarPlanar.cpp:97-98)
    const cosT = Math.cos(this.#planarTiltRad);
    const sinT = Math.sin(this.#planarTiltRad);
    const planarX = (dirX * normDist) || 0;
    const planarY = ((dirZ * sinT - dirY * cosT) * normDist) || 0;
    const planarStemY = ((dirZ * sinT) * normDist) || 0;

    return Object.freeze({
      key: isPlainKey(target.key) ? target.key : null,
      blipClass: this.classifyBlip(target),
      distance,
      outOfRange,
      azimuth: azimuth || 0,
      elevation: elevation || 0,
      spherical: Object.freeze({ x: dirX || 0, y: dirY || 0, z: dirZ || 0, r: normDist }),
      planar: Object.freeze({ x: planarX, y: planarY, stemY: planarStemY }),
    });
  }

  computeLeadIndicator(shooterPos, targetPos, targetVel, projectileSpeed) {
    const speed = safeNum(projectileSpeed);
    if (!shooterPos || !targetPos || !targetVel || !Number.isFinite(speed) || speed <= 0) return null;
    if (
      !Number.isFinite(shooterPos.x) || !Number.isFinite(shooterPos.y) || !Number.isFinite(shooterPos.z) ||
      !Number.isFinite(targetPos.x) || !Number.isFinite(targetPos.y) || !Number.isFinite(targetPos.z) ||
      !Number.isFinite(targetVel.x) || !Number.isFinite(targetVel.y) || !Number.isFinite(targetVel.z)
    ) {
      return null;
    }

    const rx = targetPos.x - shooterPos.x;
    const ry = targetPos.y - shooterPos.y;
    const rz = targetPos.z - shooterPos.z;
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) return null;
    const vx = targetVel.x;
    const vy = targetVel.y;
    const vz = targetVel.z;

    // Solve |r + v*t|^2 = (s*t)^2
    const a = vx * vx + vy * vy + vz * vz - speed * speed;
    const b = 2 * (rx * vx + ry * vy + rz * vz);
    const c = rx * rx + ry * ry + rz * rz;
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null;

    let t = null;
    if (Math.abs(a) < 1e-9) {
      if (Math.abs(b) > 1e-9) {
        const linear = -c / b;
        if (linear > 0) t = linear;
      }
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sqrtD = Math.sqrt(disc);
        const t1 = (-b - sqrtD) / (2 * a);
        const t2 = (-b + sqrtD) / (2 * a);
        const candidates = [t1, t2].filter((val) => val > 0).sort((u, v) => u - v);
        if (candidates.length > 0) t = candidates[0];
      }
    }

    if (t === null || !Number.isFinite(t)) {
      return Object.freeze({ interceptable: false, timeToIntercept: null, x: targetPos.x, y: targetPos.y, z: targetPos.z });
    }
    const ix = targetPos.x + vx * t;
    const iy = targetPos.y + vy * t;
    const iz = targetPos.z + vz * t;
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) {
      return Object.freeze({ interceptable: false, timeToIntercept: null, x: targetPos.x, y: targetPos.y, z: targetPos.z });
    }
    return Object.freeze({
      interceptable: true,
      timeToIntercept: t,
      x: ix,
      y: iy,
      z: iz,
    });
  }
}

// ---------------------------------------------------------------------------
// 3. WeaponGroupModel (SwgCuiWeaponGroupAssignment)
// ---------------------------------------------------------------------------
export class WeaponGroupModel {
  #maxGroups;
  #weapons = new Map();
  #groups;
  #cursors;

  constructor({ maxGroups = 4 } = {}) {
    this.#maxGroups = clamp(Math.trunc(finiteOr(maxGroups, 4)), 1, 8);
    this.#groups = Array.from({ length: this.#maxGroups }, () => []);
    this.#cursors = new Array(this.#maxGroups).fill(0);
  }

  registerWeapon(weaponKey, { name = weaponKey, energyPerShot = 0, destroyed = false } = {}) {
    if (!isPlainKey(weaponKey) || (!this.#weapons.has(weaponKey) && this.#weapons.size >= 32)) return false;
    this.#weapons.set(weaponKey, {
      key: weaponKey,
      name: sanitizeText(name, 48) || weaponKey,
      energyPerShot: Math.max(0, Number.isFinite(safeNum(energyPerShot)) ? safeNum(energyPerShot) : 0),
      destroyed: Boolean(destroyed),
    });
    return true;
  }

  setWeaponDestroyed(weaponKey, destroyed) {
    const w = this.#weapons.get(weaponKey);
    if (!w) return false;
    w.destroyed = Boolean(destroyed);
    return true;
  }

  assign(groupIndex, weaponKey) {
    if (!this.#validGroup(groupIndex)) return fail('invalid_group', 'Weapon group index out of bounds.');
    if (!this.#weapons.has(weaponKey)) return fail('unknown_weapon', 'Weapon is not registered.');
    const g = this.#groups[groupIndex];
    if (!g.includes(weaponKey)) g.push(weaponKey);
    return ok({ groupIndex, weapons: Object.freeze([...g]) });
  }

  remove(groupIndex, weaponKey) {
    if (!this.#validGroup(groupIndex)) return false;
    const g = this.#groups[groupIndex];
    const idx = g.indexOf(weaponKey);
    if (idx < 0) return false;
    g.splice(idx, 1);
    if (this.#cursors[groupIndex] >= g.length) this.#cursors[groupIndex] = 0;
    return true;
  }

  getGroup(groupIndex) {
    if (!this.#validGroup(groupIndex)) return Object.freeze([]);
    return Object.freeze([...this.#groups[groupIndex]]);
  }

  validateFire(groupIndex, availableEnergy, { cycle = false } = {}) {
    if (!this.#validGroup(groupIndex)) return fail('invalid_group', 'Weapon group index out of bounds.');
    const energy = safeNum(availableEnergy);
    if (!Number.isFinite(energy) || energy < 0) return fail('invalid_energy', 'Available energy must be finite and >= 0.');
    const g = this.#groups[groupIndex];
    if (g.length === 0) return fail('empty_group', 'Weapon group has no assigned weapons.');

    if (cycle) {
      const start = this.#cursors[groupIndex] % g.length;
      let sawActive = false;
      let lastEnergyNeeded = 0;
      for (let i = 0; i < g.length; i += 1) {
        const idx = (start + i) % g.length;
        const w = this.#weapons.get(g[idx]);
        if (!w || w.destroyed) continue;
        sawActive = true;
        if (w.energyPerShot > energy) {
          lastEnergyNeeded = w.energyPerShot;
          continue;
        }
        this.#cursors[groupIndex] = (idx + 1) % g.length;
        return ok({ fired: Object.freeze([w.key]), energyCost: w.energyPerShot });
      }
      if (sawActive) {
        return fail('insufficient_energy', `Weapon requires ${lastEnergyNeeded} energy.`);
      }
      return fail('all_destroyed', 'All weapons in group are destroyed.');
    }

    const active = g.map((k) => this.#weapons.get(k)).filter((w) => w && !w.destroyed);
    if (active.length === 0) return fail('all_destroyed', 'All weapons in group are destroyed.');
    const totalDrain = active.reduce((sum, w) => sum + w.energyPerShot, 0);
    if (totalDrain > energy) {
      return fail('insufficient_energy', `Group volley requires ${totalDrain} energy.`);
    }
    return ok({ fired: Object.freeze(active.map((w) => w.key)), energyCost: totalDrain });
  }

  #validGroup(groupIndex) {
    return Number.isInteger(groupIndex) && groupIndex >= 0 && groupIndex < this.#maxGroups;
  }
}

// ---------------------------------------------------------------------------
// 4. HyperspaceMapModel (SwgCuiHyperspaceMap)
// ---------------------------------------------------------------------------
const HYPERSPACE_ZONE_SET = new Set(SWG_HYPERSPACE_ZONES);
const GCW_FACTIONS = new Set(['rebel', 'imperial', 'neutral']);

export class HyperspaceMapModel {
  #currentZone = null;
  #selectedZone = null;
  #selectedPointKey = null;
  #state = 'idle'; // idle | charging | jumping | arrived
  #points = new Map();
  #gcwControl = new Map();
  #chargeDurationMs;
  #chargeStartedAtMs = null;
  #readNow;

  constructor({ currentZone = 'space_tatooine', chargeDurationMs = 5_000, clock } = {}) {
    this.#currentZone = HYPERSPACE_ZONE_SET.has(currentZone) ? currentZone : 'space_tatooine';
    this.#chargeDurationMs = Math.max(0, Number.isFinite(safeNum(chargeDurationMs)) ? safeNum(chargeDurationMs) : 5_000);
    this.#readNow = makeMonotonicReader(clock);
  }

  setZoneControl(zone, faction) {
    if (!HYPERSPACE_ZONE_SET.has(zone) || !GCW_FACTIONS.has(faction)) return false;
    this.#gcwControl.set(zone, faction);
    return true;
  }

  registerPoint(zone, pointKey, { label = pointKey, x = 0, y = 0, z = 0 } = {}) {
    if (!HYPERSPACE_ZONE_SET.has(zone) || !isPlainKey(pointKey)) return false;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    const list = this.#points.get(zone) ?? [];
    const entry = Object.freeze({ key: pointKey, label: sanitizeText(label, 64) || pointKey, x, y, z });
    const existingIdx = list.findIndex((p) => p.key === pointKey);
    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      if (list.length >= 64) return false;
      list.push(entry);
    }
    this.#points.set(zone, list);
    return true;
  }

  selectDestination(zone, pointKey = null) {
    if (this.#state === 'charging' || this.#state === 'jumping') {
      return fail('jump_in_progress', 'Cannot change destination while jump is in progress.');
    }
    if (!HYPERSPACE_ZONE_SET.has(zone)) return fail('invalid_zone', 'Unknown hyperspace zone.');
    if (pointKey !== null) {
      const list = this.#points.get(zone) ?? [];
      if (!list.some((p) => p.key === pointKey)) {
        return fail('unknown_point', 'Hyperspace point not registered for zone.');
      }
    }
    this.#selectedZone = zone;
    this.#selectedPointKey = pointKey;
    return ok({ zone, pointKey });
  }

  checkRouteEligibility({ hyperdriveReady = true, inCombat = false, disrupted = false } = {}) {
    if (!hyperdriveReady) return fail('hyperdrive_offline', 'Hyperdrive is damaged or offline.');
    if (this.#state === 'charging' || this.#state === 'jumping') {
      return fail('jump_in_progress', 'A hyperspace jump is already in progress.');
    }
    if (!this.#selectedZone) return fail('no_destination', 'No destination zone selected.');
    if (this.#selectedZone === this.#currentZone) return fail('same_zone', 'Already in selected zone.');
    if (disrupted) return fail('interdicted', 'Hyperspace jump is disrupted.');
    if (inCombat) return fail('in_combat', 'Cannot initiate hyperspace while in combat.');
    return ok({ zone: this.#selectedZone, pointKey: this.#selectedPointKey });
  }

  startJump(flags = {}, { now } = {}) {
    const check = this.checkRouteEligibility(flags);
    if (!check.ok) return check;
    this.#state = this.#chargeDurationMs === 0 ? 'jumping' : 'charging';
    this.#chargeStartedAtMs = this.#readNow(now);
    return ok({ state: this.#state, zone: this.#selectedZone });
  }

  tick({ now } = {}) {
    if (this.#state === 'charging' && this.#chargeStartedAtMs !== null) {
      const t = this.#readNow(now);
      if (t - this.#chargeStartedAtMs >= this.#chargeDurationMs) {
        this.#state = 'jumping';
      }
    }
    return this.getSnapshot({ now });
  }

  completeArrival() {
    if (this.#state !== 'jumping') return false;
    this.#currentZone = this.#selectedZone ?? this.#currentZone;
    this.#state = 'arrived';
    this.#chargeStartedAtMs = null;
    return true;
  }

  abortJump() {
    this.#state = 'idle';
    this.#chargeStartedAtMs = null;
  }

  getSnapshot({ now } = {}) {
    const t = this.#readNow(now);
    const chargeRemainingMs = this.#state === 'charging' && this.#chargeStartedAtMs !== null
      ? Math.max(0, this.#chargeDurationMs - (t - this.#chargeStartedAtMs))
      : 0;
    return Object.freeze({
      state: this.#state,
      currentZone: this.#currentZone,
      selectedZone: this.#selectedZone,
      selectedPointKey: this.#selectedPointKey,
      selectedZoneControl: this.#selectedZone ? (this.#gcwControl.get(this.#selectedZone) ?? 'neutral') : null,
      chargeRemainingMs,
    });
  }
}

// ---------------------------------------------------------------------------
// 5. ImageDesignerModel (SwgCuiImageDesignerDesigner & Recipient)
// ---------------------------------------------------------------------------
export class ImageDesignerModel {
  #active = false;
  #sessionEndMs = null;
  #outsideTentSinceMs = null;
  #preview = new Map();
  #committed = new Map();
  #fee = 0;
  #offeredCredits = 0;
  #designerCommitted = false;
  #recipientCommitted = false;
  #holoEmote = null;
  #sessionDurationMs;
  #readNow;

  constructor({ sessionDurationMs = SWG_IMAGE_DESIGN_LIMITS.defaultSessionDurationMs, clock } = {}) {
    this.#sessionDurationMs = Math.max(1000, Number.isFinite(safeNum(sessionDurationMs))
      ? safeNum(sessionDurationMs)
      : SWG_IMAGE_DESIGN_LIMITS.defaultSessionDurationMs);
    this.#readNow = makeMonotonicReader(clock);
  }

  startSession({ now } = {}) {
    const t = this.#readNow(now);
    this.#active = true;
    this.#sessionEndMs = t + this.#sessionDurationMs;
    this.#outsideTentSinceMs = null;
    this.#preview.clear();
    this.#designerCommitted = false;
    this.#recipientCommitted = false;
    this.#fee = 0;
    this.#offeredCredits = 0;
    return true;
  }

  setOutsideTent(outside, { now } = {}) {
    const t = this.#readNow(now);
    if (!outside) {
      this.#outsideTentSinceMs = null;
    } else if (this.#outsideTentSinceMs === null) {
      this.#outsideTentSinceMs = t;
    }
  }

  stageChange(key, value, { kind = 'morph' } = {}) {
    if (!this.#active) return fail('no_session', 'Image designer session is not active.');
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid customization key.');
    if (!this.#preview.has(key) && this.#preview.size >= SWG_IMAGE_DESIGN_LIMITS.maxChanges) {
      return fail('too_many_changes', 'Maximum staged cosmetic changes reached.');
    }
    let normalized;
    if (kind === 'palette') {
      const idx = Math.trunc(safeNum(value));
      if (!Number.isFinite(idx) || idx < 0 || idx > 255) return fail('invalid_value', 'Palette index must be 0..255.');
      normalized = idx;
    } else {
      const v = safeNum(value);
      if (!Number.isFinite(v) || v < 0 || v > 1) return fail('invalid_value', 'Morph value must be 0..1.');
      normalized = v;
    }
    this.#preview.set(key, Object.freeze({ key, kind: kind === 'palette' ? 'palette' : 'morph', value: normalized }));
    this.#designerCommitted = false;
    this.#recipientCommitted = false;
    return ok({ key, value: normalized });
  }

  setHoloEmote(name) {
    if (!this.#active) return fail('no_session', 'Image designer session is not active.');
    this.#holoEmote = name ? sanitizeText(name, 32).toLowerCase() : null;
    this.#designerCommitted = false;
    this.#recipientCommitted = false;
    return ok({ holoEmote: this.#holoEmote });
  }

  revertPreview() {
    this.#preview.clear();
    this.#designerCommitted = false;
    this.#recipientCommitted = false;
  }

  setFee(fee, offeredCredits = this.#offeredCredits) {
    if (!this.#active) return fail('no_session', 'Image designer session is not active.');
    const fNum = safeNum(fee);
    const oNum = safeNum(offeredCredits);
    if (!Number.isSafeInteger(fNum) || fNum < 0) return fail('invalid_fee', 'Fee must be a non-negative integer.');
    if (!Number.isSafeInteger(oNum) || oNum < 0) return fail('invalid_credits', 'Offered credits must be a non-negative integer.');
    this.#fee = fNum;
    this.#offeredCredits = oNum;
    this.#designerCommitted = false;
    this.#recipientCommitted = false;
    return ok({ fee: this.#fee, offeredCredits: this.#offeredCredits });
  }

  commit(role, { now } = {}) {
    if (!this.#active) return fail('no_session', 'Session is not active.');
    const t = this.#readNow(now);
    if (this.#sessionEndMs !== null && t >= this.#sessionEndMs) {
      this.#active = false;
      return fail('session_expired', 'Session expired.');
    }
    if (this.#outsideTentSinceMs !== null && t - this.#outsideTentSinceMs >= SWG_IMAGE_DESIGN_LIMITS.maxTimeOutsideTentMs) {
      this.#active = false;
      return fail('outside_tent_timeout', 'Session cancelled after exceeding tent timeout.');
    }
    if (this.#offeredCredits < this.#fee) {
      return fail('insufficient_credits', 'Offered credits do not cover the session fee.');
    }
    if (role === 'designer') this.#designerCommitted = true;
    else if (role === 'recipient') this.#recipientCommitted = true;
    else return fail('invalid_role', 'Role must be designer or recipient.');

    if (this.#designerCommitted && this.#recipientCommitted) {
      for (const [k, v] of this.#preview) {
        if (!this.#committed.has(k) && this.#committed.size >= 256) {
          const oldest = this.#committed.keys().next().value;
          if (oldest !== undefined) this.#committed.delete(oldest);
        }
        this.#committed.set(k, v);
      }
      this.#preview.clear();
      this.#active = false;
      return ok({ committed: true, appliedCount: this.#committed.size, feePaid: this.#fee });
    }
    return ok({ committed: false, waitingFor: this.#designerCommitted ? 'recipient' : 'designer' });
  }

  getSnapshot({ now } = {}) {
    const t = this.#readNow(now);
    const remainingMs = this.#active && this.#sessionEndMs !== null ? Math.max(0, this.#sessionEndMs - t) : 0;
    const outsideTentMs = this.#outsideTentSinceMs !== null ? Math.max(0, t - this.#outsideTentSinceMs) : 0;
    return Object.freeze({
      active: this.#active,
      remainingMs,
      outsideTentMs,
      outsideTentWarning: outsideTentMs >= SWG_IMAGE_DESIGN_LIMITS.warnTimeIncrementMs,
      outsideTentExpired: outsideTentMs >= SWG_IMAGE_DESIGN_LIMITS.maxTimeOutsideTentMs,
      fee: this.#fee,
      offeredCredits: this.#offeredCredits,
      holoEmote: this.#holoEmote,
      designerCommitted: this.#designerCommitted,
      recipientCommitted: this.#recipientCommitted,
      previewCount: this.#preview.size,
      committedCount: this.#committed.size,
    });
  }
}

// ---------------------------------------------------------------------------
// 6. CyberneticsModel (SwgCuiCybernetics)
// ---------------------------------------------------------------------------
const CYBERNETIC_SLOT_SET = new Set(SWG_CYBERNETIC_SLOTS);

export class CyberneticsModel {
  #installed = new Map();
  #seq = 0;

  buildInstall(slot, item) {
    if (!CYBERNETIC_SLOT_SET.has(slot)) return fail('invalid_slot', 'Unknown cybernetic limb slot.');
    if (!item || !isPlainKey(item.key)) return fail('invalid_key', 'Item key must be an opaque local key.');
    if (!item.isCybernetic) return fail('not_cybernetic', 'Item is not a cybernetic implant.');
    if (Array.isArray(item.compatibleSlots)) {
      let compat = false;
      for (let i = 0; i < item.compatibleSlots.length; i += 1) {
        if (Object.hasOwn(item.compatibleSlots, i) && item.compatibleSlots[i] === slot) {
          compat = true;
          break;
        }
      }
      if (!compat) {
        return fail('incompatible_slot', 'Implant is not compatible with that limb slot.');
      }
    }
    const maxCond = item.maxCondition ?? 100;
    const condition = safeRatio(item.condition ?? maxCond, maxCond);
    this.#installed.set(slot, Object.freeze({
      slot,
      key: item.key,
      name: sanitizeText(item.name ?? item.key, 64) || item.key,
      condition,
      destroyed: condition.valid && condition.current <= 0,
    }));
    this.#seq += 1;
    return ok({
      command: Object.freeze({ type: 'cybernetic_install', slot, itemKey: item.key, seq: this.#seq }),
    });
  }

  buildUninstall(slot) {
    if (!CYBERNETIC_SLOT_SET.has(slot)) return fail('invalid_slot', 'Unknown cybernetic limb slot.');
    const cur = this.#installed.get(slot);
    if (!cur) return fail('slot_empty', 'No cybernetic installed in slot.');
    this.#installed.delete(slot);
    this.#seq += 1;
    return ok({
      command: Object.freeze({ type: 'cybernetic_uninstall', slot, itemKey: cur.key, seq: this.#seq }),
    });
  }

  buildRepair(slot) {
    if (!CYBERNETIC_SLOT_SET.has(slot)) return fail('invalid_slot', 'Unknown cybernetic limb slot.');
    const cur = this.#installed.get(slot);
    if (!cur) return fail('slot_empty', 'No cybernetic installed in slot.');
    if (!cur.destroyed && (!cur.condition.valid || cur.condition.current >= cur.condition.maximum)) {
      return fail('already_full', 'Cybernetic implant is at full condition.');
    }
    this.#seq += 1;
    return ok({
      command: Object.freeze({ type: 'cybernetic_repair', slot, itemKey: cur.key, seq: this.#seq }),
    });
  }

  getInstalled() {
    return Object.freeze([...this.#installed.values()]);
  }
}

// ---------------------------------------------------------------------------
// 7. ExpertiseRoadmapModel (SwgCuiExpertise & SwgCuiRoadmap)
// ---------------------------------------------------------------------------
export class ExpertiseRoadmapModel {
  #maxPoints;
  #nodes = new Map();
  #milestones = new Map();
  #baseResetCost;
  #resetCount = 0;
  #maxResetCost;

  constructor({
    maxPoints = SWG_ROADMAP_CONSTANTS.defaultMaxExpertisePoints,
    baseResetCost = 10_000,
    maxResetCost = 1_000_000,
  } = {}) {
    const mp = safeNum(maxPoints);
    const brc = safeNum(baseResetCost);
    const mrc = safeNum(maxResetCost);
    this.#maxPoints = Number.isSafeInteger(mp) && mp >= 0
      ? Math.min(mp, MAX_EXPERTISE_POINTS)
      : Number.isFinite(mp) && mp >= 0
        ? Math.min(Math.trunc(mp), MAX_EXPERTISE_POINTS)
        : SWG_ROADMAP_CONSTANTS.defaultMaxExpertisePoints;
    this.#baseResetCost = Number.isFinite(brc) && brc >= 0
      ? Math.min(Math.trunc(brc), MAX_EXPERTISE_RESET_COST)
      : 0;
    this.#maxResetCost = Math.max(
      this.#baseResetCost,
      Number.isFinite(mrc) && mrc >= 0
        ? Math.min(Math.trunc(mrc), MAX_EXPERTISE_RESET_COST)
        : 1_000_000,
    );
  }

  registerNode(nodeKey, { treeId = 'default', maxRank = 1, costPerRank = 1, prereqs = [] } = {}) {
    if (!isPlainKey(nodeKey)) return false;
    const existing = this.#nodes.get(nodeKey);
    if (!existing && this.#nodes.size >= 512) return false;
    if (existing && existing.rank > 0) return false;
    const mr = safeNum(maxRank);
    const cpr = safeNum(costPerRank);
    if (!Number.isSafeInteger(mr) || mr < 1 || mr > MAX_EXPERTISE_RANK) return false;
    if (!Number.isSafeInteger(cpr) || cpr < 1 || cpr > MAX_EXPERTISE_COST_PER_RANK) return false;
    const normPrereqs = (Array.isArray(prereqs) ? prereqs.slice(0, 16) : [])
      .filter((p) => p && isPlainKey(p.nodeKey))
      .map((p) => {
        const minR = safeNum(p.minRank);
        return Object.freeze({
          nodeKey: p.nodeKey,
          minRank: Number.isSafeInteger(minR) && minR >= 1
            ? Math.min(minR, MAX_EXPERTISE_RANK)
            : Number.isFinite(minR) && minR >= 1
              ? Math.min(Math.trunc(minR), MAX_EXPERTISE_RANK)
              : 1,
        });
      });
    this.#nodes.set(nodeKey, {
      key: nodeKey,
      treeId: sanitizeText(treeId, 32) || 'default',
      maxRank: mr,
      costPerRank: cpr,
      prereqs: Object.freeze(normPrereqs),
      rank: 0,
    });
    return true;
  }

  hasCycle() {
    const visiting = new Set();
    const visited = new Set();
    const dfs = (key) => {
      if (visiting.has(key)) return true;
      if (visited.has(key)) return false;
      visiting.add(key);
      const node = this.#nodes.get(key);
      if (node) {
        for (const p of node.prereqs) {
          if (dfs(p.nodeKey)) return true;
        }
      }
      visiting.delete(key);
      visited.add(key);
      return false;
    };
    for (const key of this.#nodes.keys()) {
      if (dfs(key)) return true;
    }
    return false;
  }

  getSpentPoints() {
    let spent = 0;
    for (const n of this.#nodes.values()) spent += n.rank * n.costPerRank;
    return spent;
  }

  getResetCost() {
    if (this.#baseResetCost === 0 || this.#maxResetCost === 0) return 0;
    const exp = Math.min(this.#resetCount, 62);
    const scaled = this.#baseResetCost * Math.pow(2, exp);
    if (!Number.isFinite(scaled)) return this.#maxResetCost;
    return Math.min(this.#maxResetCost, scaled);
  }

  allocate(nodeKey) {
    if (this.hasCycle()) return fail('invalid_dag', 'Expertise prerequisite graph contains a cycle.');
    const node = this.#nodes.get(nodeKey);
    if (!node) return fail('unknown_node', 'Expertise node not found.');
    if (node.rank >= node.maxRank) return fail('max_rank', 'Node is already at maximum rank.');
    for (const p of node.prereqs) {
      const req = this.#nodes.get(p.nodeKey);
      if (!req || req.rank < p.minRank) {
        return fail('prereq_unmet', `Requires ${p.nodeKey} rank ${p.minRank}.`);
      }
    }
    const remaining = this.#maxPoints - this.getSpentPoints();
    if (node.costPerRank > remaining) return fail('insufficient_points', 'Not enough expertise points remaining.');
    node.rank += 1;
    return ok({ nodeKey, rank: node.rank, remainingPoints: this.#maxPoints - this.getSpentPoints() });
  }

  resetTree({ availableCredits } = {}) {
    const cost = this.getResetCost();
    if (availableCredits !== undefined && availableCredits !== null) {
      const credits = safeNum(availableCredits);
      if (!Number.isFinite(credits) || credits < cost) {
        return fail('insufficient_credits', 'Insufficient credits to reset expertise.');
      }
    }
    for (const n of this.#nodes.values()) n.rank = 0;
    this.#resetCount += 1;
    return ok({ costPaid: cost, nextResetCost: this.getResetCost() });
  }

  upsertMilestone(key, { title = key, current = 0, target = 1, completed = false } = {}) {
    if (!isPlainKey(key)) return false;
    if (!this.#milestones.has(key) && this.#milestones.size >= 256) return false;
    const t = Math.max(1, Number.isFinite(safeNum(target)) ? safeNum(target) : 1);
    const c = clamp(safeNum(current), 0, t);
    this.#milestones.set(key, Object.freeze({
      key,
      title: sanitizeText(title, 64) || key,
      current: c,
      target: t,
      ratio: c / t,
      completed: Boolean(completed) || c >= t,
    }));
    return true;
  }

  getRoadmapSummary() {
    const all = [...this.#milestones.values()];
    const done = all.filter((m) => m.completed).length;
    return Object.freeze({
      totalMilestones: all.length,
      completedMilestones: done,
      ratio: all.length > 0 ? done / all.length : 0,
      milestones: Object.freeze(all),
      spentPoints: this.getSpentPoints(),
      remainingPoints: Math.max(0, this.#maxPoints - this.getSpentPoints()),
      resetCost: this.getResetCost(),
    });
  }
}

// ---------------------------------------------------------------------------
// 8. BiographyCollectionsModel (SwgCuiBiographyEdit & SwgCuiCollections)
// ---------------------------------------------------------------------------
export class BiographyCollectionsModel {
  #biography = '';
  #bioStatus = 'idle'; // idle | dirty | saving | saved | timeout
  #maxBioLength;
  #collections = new Map();
  #serverFirsts = new Map();
  #showCompleted = true;

  constructor({ maxBioLength = SWG_BIOGRAPHY_LIMITS.maxLength } = {}) {
    this.#maxBioLength = clamp(
      Math.trunc(finiteOr(maxBioLength, SWG_BIOGRAPHY_LIMITS.maxLength)),
      1,
      8_192,
    );
  }

  setBiography(text) {
    this.#biography = sanitizeBiographyText(text, this.#maxBioLength);
    this.#bioStatus = 'dirty';
    return this.#biography;
  }

  getBiography() {
    return Object.freeze({ text: this.#biography, status: this.#bioStatus, length: this.#biography.length });
  }

  markBiographySaved() {
    this.#bioStatus = 'saved';
  }

  markBiographyTimeout() {
    this.#bioStatus = 'timeout';
  }

  upsertCollection(key, { book = 'general', title = key, completed = 0, total = 1 } = {}) {
    if (!isPlainKey(key)) return null;
    if (!this.#collections.has(key) && this.#collections.size >= 1024) return null;
    const tn = safeNum(total);
    const cn = safeNum(completed);
    const t = Number.isFinite(tn) ? Math.max(1, Math.trunc(tn)) : 1;
    const c = cn === Infinity ? t : clamp(Number.isFinite(cn) ? Math.trunc(cn) : 0, 0, t);
    const entry = Object.freeze({
      key,
      book: sanitizeText(book, 48) || 'general',
      title: sanitizeText(title, 64) || key,
      completed: c,
      total: t,
      ratio: c / t,
      isComplete: c >= t,
    });
    this.#collections.set(key, entry);
    return entry;
  }

  recordServerFirst(collectionKey, holderName, timestampMs = 0) {
    if (!isPlainKey(collectionKey)) return false;
    if (this.#serverFirsts.size >= 1024 && !this.#serverFirsts.has(collectionKey)) return false;
    const name = sanitizeText(holderName ?? '', 48);
    if (!name) return false;
    if (this.#serverFirsts.has(collectionKey)) return false; // first recorded stays immutable
    this.#serverFirsts.set(collectionKey, Object.freeze({
      collectionKey,
      holderName: name,
      timestampMs: Number.isFinite(safeNum(timestampMs)) ? Math.max(0, safeNum(timestampMs)) : 0,
    }));
    return true;
  }

  getServerFirst(collectionKey) {
    if (!isPlainKey(collectionKey)) return null;
    return this.#serverFirsts.get(collectionKey) ?? null;
  }

  setShowCompleted(show) {
    this.#showCompleted = Boolean(show);
  }

  getCollectionsView() {
    const out = [];
    for (const entry of this.#collections.values()) {
      if (!this.#showCompleted && entry.isComplete) continue;
      out.push(Object.freeze({
        ...entry,
        serverFirst: this.#serverFirsts.get(entry.key) ?? null,
      }));
    }
    return Object.freeze(out);
  }
}
