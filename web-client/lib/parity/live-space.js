// Real live Tier-7 Space (JTL) runtime wiring actual codecs & models from lib/parity/:
//   - space-messages.js         (SpaceFlightTracker, parseSpaceMessage)
//   - space-flight-math.js      (predictTargetLeadPoint, integrateShipTransform, IDENTITY_QUATERNION)
//   - object-baselines-ship.js  (SHIP pkg 1/3/4/6 baselines & deltas)
//   - object-baselines-ext.js   (MSCO pkg 3/6/7 baselines & deltas)
//   - ui-mediators-space-custom.js (ShipComponentModel, SpaceRadarModel, WeaponGroupModel, HyperspaceMapModel)
//   - index.js                  (parseParityMessage, parseParityControllerPayload, parseParityObjectMessage)
//   - controller-messages.js    (parseObjControllerMessage)
//
// Browser/Node-safe ESM; zero external dependencies, zero hardcoded paths.

import { opcode } from '../login.js';
import { asBytes, readU32LE } from './_bytes.js';
import {
  parseParityMessage,
  parseParityControllerPayload,
  parseParityObjectMessage,
} from './index.js';
import { SpaceFlightTracker } from './space-messages.js';
import {
  IDENTITY_QUATERNION,
  predictTargetLeadPoint,
} from './space-flight-math.js';
import { parseObjControllerMessage } from './controller-messages.js';
import {
  SWG_HYPERSPACE_ZONES,
  SWG_SPACE_RADAR_CONSTANTS,
  ShipComponentModel,
  SpaceRadarModel,
  WeaponGroupModel,
  HyperspaceMapModel,
} from './ui-mediators-space-custom.js';

export { SWG_HYPERSPACE_ZONES };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const DEFAULT_MAX_EVENTS = 64;
const DEFAULT_MAX_GROUPS = 4;
const DEFAULT_MAX_LIGHTNING_EVENTS = 256;
const DEFAULT_PROJECTILE_SPEED = 200;

const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');
const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');

const MAP_DELTA_ADD = 0;
const MAP_DELTA_ERASE = 1;
const MAP_DELTA_SET = 2;

const SET_DELTA_ERASE = 0;
const SET_DELTA_INSERT = 1;
const SET_DELTA_CLEAR = 2;

const CM_CLIENT_LOOK_AT_TARGET = 294;
const CM_SHIP_DAMAGE_MESSAGE = 1013;
const CM_LIGHTNING_HIT_SHIP = 1016;
const CM_ENVIRONMENT_HIT_SHIP = 1017;
const CM_CLIENT_LOOK_AT_TARGET_COMPONENT = 1018;
const CM_ABOUT_TO_HYPERSPACE = 1022;
const CM_SPACE_TERMINAL_REQUEST = 1052;
const CM_SPACE_TERMINAL_RESPONSE = 1053;
const CM_HYPERSPACE_ORIENT_AND_LOCK = 1069;
const CM_SPACE_SHIP_HIT = 1075;
const CM_INVITE_GROUP_LAUNCH_SPACE = 1079;
const CM_GROUP_LAUNCH_INVITE_RESPONSE = 1081;
const CM_SHIP_STOP_FIRING = 1200;
const CM_SPACE_MINING_SALE_OPEN = 1204;
const CM_SPACE_MINING_SALE_SELL_RESOURCE = 1206;

const SPACE_TRACKER_TYPES = new Set([
  'HyperspaceMessage',
  'ShipUpdateTransformMessage',
  'ShipUpdateTransformCollisionMessage',
  'CreateMissileMessage',
  'UpdateMissileMessage',
  'CreateNebulaLightningMessage',
  'DestroyShipMessage',
  'DestroyShipComponentMessage',
]);

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(lo, value, hi) {
  if (!isFiniteNum(value)) return lo;
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

function safeRatio(current, maximum) {
  const max = isFiniteNum(maximum) ? Math.max(0, maximum) : 0;
  const cur = isFiniteNum(current) ? Math.max(0, current) : 0;
  return max > 0 ? clamp(0, cur / max, 1) : 0;
}

function asUint8(input) {
  try {
    return asBytes(input);
  } catch {
    return null;
  }
}

function clonePlain(value, depth = 0) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 10) return null;
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map((item) => clonePlain(item, depth + 1));
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    Object.defineProperty(out, key, {
      value: clonePlain(value[key], depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function normalizeSlotKey(slot) {
  if (Number.isInteger(slot) && slot >= 0 && slot < 32) {
    return { slotIndex: slot, slotKey: `slot_${slot}` };
  }
  if (typeof slot === 'string') {
    if (/^\d+$/.test(slot)) {
      const idx = Number.parseInt(slot, 10);
      if (idx >= 0 && idx < 32) return { slotIndex: idx, slotKey: `slot_${idx}` };
    }
    if (SAFE_KEY_RE.test(slot) && !FORBIDDEN_KEYS.has(slot)) {
      const m = /^slot_(\d+)$/.exec(slot);
      const slotIndex = m ? Number.parseInt(m[1], 10) : null;
      return { slotIndex, slotKey: slot };
    }
  }
  return null;
}

function mapEntriesToObject(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object') return out;
  if (Array.isArray(rawMap.entries)) {
    for (const entry of rawMap.entries) {
      const k = String(entry.key);
      if (FORBIDDEN_KEYS.has(k)) continue;
      Object.defineProperty(out, k, {
        value: clonePlain(entry.value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  if (rawMap instanceof Map) {
    for (const [k, v] of rawMap.entries()) {
      const sk = String(k);
      if (FORBIDDEN_KEYS.has(sk)) continue;
      Object.defineProperty(out, sk, {
        value: clonePlain(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return clonePlain(rawMap);
}

function applyMapDelta(targetObj, deltaVal) {
  const out = targetObj && typeof targetObj === 'object' ? { ...targetObj } : {};
  if (!deltaVal || typeof deltaVal !== 'object') return out;
  if (Array.isArray(deltaVal.entries)) {
    return mapEntriesToObject(deltaVal);
  }
  if (Array.isArray(deltaVal.commands)) {
    for (const cmd of deltaVal.commands) {
      const k = String(cmd.key);
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (cmd.cmd === MAP_DELTA_ERASE) {
        delete out[k];
      } else if (cmd.cmd === MAP_DELTA_ADD || cmd.cmd === MAP_DELTA_SET) {
        Object.defineProperty(out, k, {
          value: clonePlain(cmd.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
  }
  return out;
}

function applySetDelta(targetArr, deltaVal) {
  const set = new Set(Array.isArray(targetArr) ? targetArr : []);
  if (!deltaVal || typeof deltaVal !== 'object') return [...set];
  if (Array.isArray(deltaVal.items)) {
    return deltaVal.items.map((item) => clonePlain(item));
  }
  if (Array.isArray(deltaVal.commands)) {
    for (const cmd of deltaVal.commands) {
      if (cmd.cmd === SET_DELTA_CLEAR) {
        set.clear();
      } else if (cmd.cmd === SET_DELTA_INSERT) {
        set.add(clonePlain(cmd.value));
      } else if (cmd.cmd === SET_DELTA_ERASE) {
        set.delete(cmd.value);
      }
    }
  }
  return [...set];
}

function makeShipRecord(networkId) {
  return {
    networkId,
    packages: {
      1: {},
      3: {},
      4: {},
      6: {},
    },
    shortId: null,
    destroyed: false,
    destroyedSeverity: null,
    destroyedSlots: new Set(),
  };
}

function makeMscoRecord(networkId) {
  return {
    networkId,
    packages: {
      3: {},
      6: {},
      7: {},
    },
  };
}

function numOr(value, fallback = 0) {
  return isFiniteNum(value) ? value : fallback;
}

function buildShipSummary(rec, tracker) {
  const p1 = rec.packages[1];
  const p3 = rec.packages[3];
  const p4 = rec.packages[4];
  const p6 = rec.packages[6];

  const slotSet = new Set();
  const mapSources = [
    p1.componentMass,
    p1.componentEfficiencyGeneral,
    p1.componentEfficiencyEnergy,
    p1.componentEnergyMaintenanceRequirement,
    p1.componentNames,
    p1.weaponDamageMaximum,
    p1.weaponDamageMinimum,
    p1.weaponEnergyPerShot,
    p1.weaponRefireRate,
    p1.weaponAmmoCurrent,
    p1.weaponAmmoMaximum,
    p3.componentArmorHitpointsMaximum,
    p3.componentArmorHitpointsCurrent,
    p3.componentHitpointsCurrent,
    p3.componentHitpointsMaximum,
    p3.componentFlags,
    p6.componentCrc,
  ];
  for (const m of mapSources) {
    if (!m || typeof m !== 'object') continue;
    for (const k of Object.keys(m)) {
      const idx = Number.parseInt(k, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < 32) slotSet.add(idx);
    }
  }
  for (const idx of rec.destroyedSlots) slotSet.add(idx);
  const trackerDestroyed = tracker.getDestroyedComponents(rec.networkId);
  for (const entry of trackerDestroyed) {
    if (Number.isInteger(entry.chassisSlot) && entry.chassisSlot >= 0) {
      slotSet.add(entry.chassisSlot);
    }
  }

  let armorCurrentSum = 0;
  let armorMaximumSum = 0;

  const components = [...slotSet].sort((a, b) => a - b).map((slot) => {
    const sk = String(slot);
    const armorCur = numOr(p3.componentArmorHitpointsCurrent?.[sk], 0);
    const armorMax = numOr(p3.componentArmorHitpointsMaximum?.[sk], 0);
    const hpCur = numOr(p3.componentHitpointsCurrent?.[sk], 0);
    const hpMax = numOr(p3.componentHitpointsMaximum?.[sk], 0);
    armorCurrentSum += armorCur;
    armorMaximumSum += armorMax;

    const isDestroyed =
      rec.destroyedSlots.has(slot) ||
      tracker.isComponentDestroyed(rec.networkId, slot) ||
      (hpMax > 0 && hpCur <= 0);

    const hasWeaponStats =
      Object.hasOwn(p1.weaponDamageMaximum ?? {}, sk) ||
      Object.hasOwn(p1.weaponDamageMinimum ?? {}, sk) ||
      Object.hasOwn(p1.weaponEnergyPerShot ?? {}, sk) ||
      Object.hasOwn(p1.weaponRefireRate ?? {}, sk);

    const weapon = hasWeaponStats
      ? {
        damageMin: numOr(p1.weaponDamageMinimum?.[sk], 0),
        damageMax: numOr(p1.weaponDamageMaximum?.[sk], 0),
        effectivenessShields: numOr(p1.weaponEffectivenessShields?.[sk], 0),
        effectivenessArmor: numOr(p1.weaponEffectivenessArmor?.[sk], 0),
        energyPerShot: numOr(p1.weaponEnergyPerShot?.[sk], 0),
        refireRate: numOr(p1.weaponRefireRate?.[sk], 0),
        ammoCurrent: numOr(p1.weaponAmmoCurrent?.[sk], 0),
        ammoMaximum: numOr(p1.weaponAmmoMaximum?.[sk], 0),
        ammoType: numOr(p1.weaponAmmoType?.[sk], 0),
      }
      : null;

    const rawName = p1.componentNames?.[sk];
    const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : `slot_${slot}`;

    return {
      slot,
      slotKey: `slot_${slot}`,
      name,
      crc: numOr(p6.componentCrc?.[sk], 0),
      mass: numOr(p1.componentMass?.[sk], 0),
      efficiencyGeneral: numOr(p1.componentEfficiencyGeneral?.[sk], 0),
      efficiencyEnergy: numOr(p1.componentEfficiencyEnergy?.[sk], 0),
      energyMaintenance: numOr(p1.componentEnergyMaintenanceRequirement?.[sk], 0),
      armorCurrent: armorCur,
      armorMaximum: armorMax,
      hitpointsCurrent: hpCur,
      hitpointsMaximum: hpMax,
      flags: numOr(p3.componentFlags?.[sk], 0),
      destroyed: isDestroyed,
      weapon,
    };
  });

  const hullCurrent = numOr(p3.currentChassisHitPoints, 0);
  const hullMaximum = numOr(p3.maximumChassisHitPoints, 0);
  // If no per-component armor baselines exist yet, reflect hull HP as fallback armor metric.
  const armorCur = armorMaximumSum > 0 ? armorCurrentSum : hullCurrent;
  const armorMax = armorMaximumSum > 0 ? armorMaximumSum : hullMaximum;

  const frontCurrent = numOr(p6.shieldHitpointsFrontCurrent, 0);
  const frontMaximum = numOr(p3.shieldHitpointsFrontMaximum, 0);
  const backCurrent = numOr(p6.shieldHitpointsBackCurrent, 0);
  const backMaximum = numOr(p3.shieldHitpointsBackMaximum, 0);

  const capCurrent = numOr(p4.capacitorEnergyCurrent, 0);
  const capMaximum = numOr(p1.capacitorEnergyMaximum, 0);
  const boostCurrent = numOr(p4.boosterEnergyCurrent, 0);
  const boostMaximum = numOr(p1.boosterEnergyMaximum, 0);

  const cargoContents = [];
  if (p1.cargoHoldContents && typeof p1.cargoHoldContents === 'object') {
    for (const [id, quantity] of Object.entries(p1.cargoHoldContents)) {
      if (FORBIDDEN_KEYS.has(id)) continue;
      cargoContents.push({ id, quantity: numOr(quantity, 0) });
    }
  }
  const resourceInfo = [];
  if (p4.cargoHoldContentsResourceTypeInfo && typeof p4.cargoHoldContentsResourceTypeInfo === 'object') {
    for (const [id, pair] of Object.entries(p4.cargoHoldContentsResourceTypeInfo)) {
      if (FORBIDDEN_KEYS.has(id)) continue;
      resourceInfo.push({
        id,
        name: pair?.first ?? '',
        type: pair?.second ?? '',
      });
    }
  }

  const name =
    (typeof p3.objectName === 'string' && p3.objectName.length > 0 ? p3.objectName : null) ??
    (typeof p3.nameStringId?.text === 'string' && p3.nameStringId.text.length > 0 ? p3.nameStringId.text : null) ??
    (typeof p6.typeName === 'string' && p6.typeName.length > 0 ? p6.typeName : rec.networkId);

  const destroyedInfo = tracker.getDestroyedShip(rec.networkId);
  const destroyed = rec.destroyed || Boolean(destroyedInfo);

  return {
    networkId: rec.networkId,
    shortId: rec.shortId ?? (Number.isInteger(p6.shipId) ? p6.shipId : null),
    name,
    typeName: p6.typeName ?? '',
    wingName: p6.wingName ?? '',
    difficulty: p6.difficulty ?? '',
    faction: p6.faction ?? '',
    guildId: numOr(p6.guildId, 0),
    inCombat: Boolean(p6.inCombat),
    pilotLookAtTarget: p6.pilotLookAtTarget ?? null,
    pilotLookAtTargetSlot: isFiniteNum(p6.pilotLookAtTargetSlot) ? p6.pilotLookAtTargetSlot : null,
    destroyed,
    destroyedSeverity: rec.destroyedSeverity ?? destroyedInfo?.severity ?? null,
    shields: {
      frontCurrent,
      frontMaximum,
      frontRatio: safeRatio(frontCurrent, frontMaximum),
      backCurrent,
      backMaximum,
      backRatio: safeRatio(backCurrent, backMaximum),
    },
    armor: {
      current: armorCur,
      maximum: armorMax,
      ratio: safeRatio(armorCur, armorMax),
    },
    hull: {
      current: hullCurrent,
      maximum: hullMaximum,
      ratio: safeRatio(hullCurrent, hullMaximum),
    },
    capacitor: {
      current: capCurrent,
      maximum: capMaximum,
      rechargeRate: numOr(p1.capacitorEnergyRechargeRate, 0),
      ratio: safeRatio(capCurrent, capMaximum),
    },
    booster: {
      current: boostCurrent,
      maximum: boostMaximum,
      rechargeRate: numOr(p1.boosterEnergyRechargeRate, 0),
      consumptionRate: numOr(p1.boosterEnergyConsumptionRate, 0),
      acceleration: numOr(p1.boosterAcceleration, 0),
      speedMaximum: numOr(p1.boosterSpeedMaximum, 0),
      ratio: safeRatio(boostCurrent, boostMaximum),
    },
    engine: {
      speedMaximum: numOr(p1.engineSpeedMaximum, 0),
      actualSpeedMaximum: numOr(p6.shipActualSpeedMaximum, 0),
      accelerationRate: numOr(p1.engineAccelerationRate, 0),
      decelerationRate: numOr(p1.engineDecelerationRate, 0),
      slideDampener: numOr(p3.slideDampener, 0),
    },
    reactor: {
      generationRate: numOr(p1.reactorEnergyGenerationRate, 0),
      massMaximum: numOr(p1.chassisComponentMassMaximum, 0),
      massCurrent: numOr(p4.chassisComponentMassCurrent, 0),
    },
    cargo: {
      current: numOr(p1.cargoHoldContentsCurrent, 0),
      maximum: numOr(p1.cargoHoldContentsMaximum, 0),
      contents: cargoContents,
      resourceInfo,
    },
    components,
  };
}

function buildMscoSummary(rec) {
  const p3 = rec.packages[3];
  const p6 = rec.packages[6];
  const p7 = rec.packages[7];

  const name =
    (typeof p3.objectName === 'string' && p3.objectName.length > 0 ? p3.objectName : null) ??
    (typeof p3.nameStringId?.key === 'string' && p3.nameStringId.key.length > 0 ? p3.nameStringId.key : rec.networkId);

  let attributes = {};
  if (p3.attributes && typeof p3.attributes === 'object') {
    if (Array.isArray(p3.attributes.entries)) {
      for (const e of p3.attributes.entries) {
        const k = e?.key?.key ?? String(e?.key ?? '');
        if (!k || FORBIDDEN_KEYS.has(k)) continue;
        Object.defineProperty(attributes, k, {
          value: clonePlain(e.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    } else if (p3.attributes instanceof Map) {
      for (const [k, v] of p3.attributes.entries()) {
        const sk = typeof k === 'object' && k?.key ? k.key : String(k);
        if (!sk || FORBIDDEN_KEYS.has(sk)) continue;
        Object.defineProperty(attributes, sk, {
          value: clonePlain(v),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    } else {
      attributes = clonePlain(p3.attributes);
    }
  }

  const slotList = Array.isArray(p7.slotName?.values)
    ? p7.slotName.values
    : Array.isArray(p7.slotName)
      ? p7.slotName
      : Array.isArray(p7.slotName?.items)
        ? p7.slotName.items
        : [];

  const appearanceList = Array.isArray(p7.appearance?.values)
    ? p7.appearance.values
    : Array.isArray(p7.appearance)
      ? p7.appearance
      : Array.isArray(p7.appearance?.items)
        ? p7.appearance.items
        : [];

  return {
    networkId: rec.networkId,
    name,
    itemsPerContainer: numOr(p3.itemsPerContainer, 0),
    manufactureTime: numOr(p3.manufactureTime, 0),
    draftSchematicSharedTemplate: numOr(p6.draftSchematicSharedTemplate, 0),
    isCrafting: Boolean(p6.isCrafting),
    appearanceData: p6.appearanceData ?? '',
    customAppearance: p6.customAppearance ?? '',
    ready: Boolean(p7.ready),
    experimentMod: numOr(p7.experimentMod, 0),
    slotCount: slotList.length,
    appearance: appearanceList[0] ?? '',
    attributes,
    packagesPresent: [3, 6, 7].filter((pkg) => Object.keys(rec.packages[pkg]).length > 0),
  };
}

export function createSpaceRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0
    ? options.maxEvents
    : DEFAULT_MAX_EVENTS;
  const maxGroups = Number.isInteger(options.maxGroups) && options.maxGroups >= 1 && options.maxGroups <= 8
    ? options.maxGroups
    : DEFAULT_MAX_GROUPS;
  const initialZone = SWG_HYPERSPACE_ZONES.includes(options.currentZone)
    ? options.currentZone
    : 'space_tatooine';
  const radarRange = isFiniteNum(options.radarRange)
    ? options.radarRange
    : SWG_SPACE_RADAR_CONSTANTS.defaultRange;
  const chargeDurationMs = isFiniteNum(options.chargeDurationMs) && options.chargeDurationMs >= 0
    ? options.chargeDurationMs
    : 5_000;
  const maxLightningEvents = Number.isInteger(options.maxLightningEvents) && options.maxLightningEvents >= 1
    ? options.maxLightningEvents
    : DEFAULT_MAX_LIGHTNING_EVENTS;
  const projectileSpeed = isFiniteNum(options.projectileSpeed) && options.projectileSpeed > 0
    ? options.projectileSpeed
    : DEFAULT_PROJECTILE_SPEED;

  const tracker = new SpaceFlightTracker({ maxLightningEvents });
  const radarModel = new SpaceRadarModel({ range: radarRange });
  let weaponGroups = new WeaponGroupModel({ maxGroups });
  let hyperspaceMap = new HyperspaceMapModel({
    currentZone: initialZone,
    chargeDurationMs,
    clock: options.clock,
  });
  let componentModel = new ShipComponentModel({
    chassisKey: 'chassis_0',
    maxMass: 100_000,
    reactorOutput: 0,
  });

  const subscribers = new Set();
  const ships = new Map();
  const shortIdToNetworkId = new Map();
  const mscoSchematics = new Map();
  const registeredWeaponMeta = new Map();
  const activeWeaponIndices = new Set();
  const createdObjects = new Map();
  const endedBaselines = new Set();
  const launchInvites = new Map();

  let playerShipId = typeof options.playerShipId === 'string' ? options.playerShipId : null;
  let playerShipShortId = Number.isInteger(options.shipShortId) ? options.shipShortId : null;
  let sceneName = initialZone;
  let sceneReady = false;
  let sceneTemplateName = null;

  let targetId = null;
  let targetComponentSlot = null;
  let recentHits = [];

  let terminals = [];
  let lastTerminalRequestId = null;

  let miningOpen = false;
  let miningStationId = null;
  let miningStationName = null;
  let miningSales = [];
  let miningTotalSold = 0;

  let orientTarget = null;
  let aboutToJump = null;
  let hyperspaceLocked = false;
  let lastJumpCommand = null;
  let hyperdriveDisrupted = false;

  let stats = {
    packetsApplied: 0,
    messagesApplied: 0,
    unknownPackets: 0,
    errors: 0,
    shipBaselines: 0,
    shipDeltas: 0,
    mscoBaselines: 0,
    mscoDeltas: 0,
    controllerMessages: 0,
  };

  function getOrCreateShip(networkId) {
    const key = String(networkId);
    let rec = ships.get(key);
    if (!rec) {
      rec = makeShipRecord(key);
      ships.set(key, rec);
    }
    return rec;
  }

  function getOrCreateMsco(networkId) {
    const key = String(networkId);
    let rec = mscoSchematics.get(key);
    if (!rec) {
      rec = makeMscoRecord(key);
      mscoSchematics.set(key, rec);
    }
    return rec;
  }

  function pushBounded(arr, item) {
    arr.push(item);
    if (arr.length > maxEvents) arr.shift();
  }

  function syncPlayerModels() {
    if (!playerShipId) return;
    const rec = ships.get(playerShipId);
    if (!rec) return;

    const summary = buildShipSummary(rec, tracker);
    const maxMass = summary.reactor.massMaximum > 0 ? summary.reactor.massMaximum : 100_000;
    const reactorOutput = summary.reactor.generationRate > 0 ? summary.reactor.generationRate : 0;

    componentModel = new ShipComponentModel({
      chassisKey: rec.networkId,
      maxMass,
      reactorOutput,
    });

    for (const comp of summary.components) {
      componentModel.defineSlot(comp.slotKey, {
        kind: comp.weapon ? 'weapon' : 'component',
        allowed: true,
      });
      componentModel.installComponent(comp.slotKey, {
        key: comp.slotKey,
        name: comp.name,
        mass: comp.mass,
        energyDrain: comp.energyMaintenance,
        energyGeneration: 0,
        armor: comp.armorCurrent,
        maxArmor: comp.armorMaximum > 0 ? comp.armorMaximum : 1,
        hitpoints: comp.destroyed ? 0 : (comp.hitpointsMaximum > 0 ? comp.hitpointsCurrent : 1),
        maxHitpoints: comp.hitpointsMaximum > 0 ? comp.hitpointsMaximum : 1,
        destroyed: comp.destroyed,
      });

      weaponGroups.registerWeapon(comp.slotKey, {
        name: comp.name,
        energyPerShot: comp.weapon?.energyPerShot ?? 0,
        destroyed: comp.destroyed,
      });
      registeredWeaponMeta.set(comp.slotKey, {
        slotKey: comp.slotKey,
        slot: comp.slot,
        name: comp.name,
        energyPerShot: comp.weapon?.energyPerShot ?? 0,
        destroyed: comp.destroyed,
      });
    }
  }

  function applyShipPackageBaseline(msg) {
    const rec = getOrCreateShip(msg.target);
    if (!playerShipId) playerShipId = rec.networkId;
    const pkgId = msg.packageId;
    if (!Object.hasOwn(rec.packages, pkgId)) return false;

    const nextPkg = {};
    for (const [k, v] of Object.entries(msg.fields ?? {})) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (v && typeof v === 'object' && Array.isArray(v.entries)) {
        Object.defineProperty(nextPkg, k, {
          value: mapEntriesToObject(v),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (v && typeof v === 'object' && Array.isArray(v.items)) {
        Object.defineProperty(nextPkg, k, {
          value: v.items.map((item) => clonePlain(item)),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        Object.defineProperty(nextPkg, k, {
          value: clonePlain(v),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    rec.packages[pkgId] = nextPkg;

    if (pkgId === 6) {
      if (Number.isInteger(nextPkg.shipId)) {
        rec.shortId = nextPkg.shipId;
        shortIdToNetworkId.set(nextPkg.shipId, rec.networkId);
        if (rec.networkId === playerShipId) playerShipShortId = nextPkg.shipId;
      }
      if (rec.networkId === playerShipId && typeof nextPkg.pilotLookAtTarget === 'string' && nextPkg.pilotLookAtTarget !== '0') {
        targetId = nextPkg.pilotLookAtTarget;
        if (isFiniteNum(nextPkg.pilotLookAtTargetSlot)) {
          targetComponentSlot = nextPkg.pilotLookAtTargetSlot;
        }
      }
    }

    if (rec.networkId === playerShipId) syncPlayerModels();
    stats.shipBaselines += 1;
    return true;
  }

  function applyShipPackageDelta(msg) {
    const rec = getOrCreateShip(msg.target);
    if (!playerShipId) playerShipId = rec.networkId;
    const pkgId = msg.packageId;
    if (!Object.hasOwn(rec.packages, pkgId)) return false;

    const pkg = rec.packages[pkgId];
    for (const upd of msg.updates ?? []) {
      const k = upd.name;
      if (!k || FORBIDDEN_KEYS.has(k)) continue;
      if (upd.kind === 'packedMap' || upd.kind === 'map') {
        Object.defineProperty(pkg, k, {
          value: applyMapDelta(pkg[k], upd.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (upd.kind === 'set') {
        Object.defineProperty(pkg, k, {
          value: applySetDelta(pkg[k], upd.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        Object.defineProperty(pkg, k, {
          value: clonePlain(upd.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }

    if (pkgId === 6 && Number.isInteger(pkg.shipId)) {
      rec.shortId = pkg.shipId;
      shortIdToNetworkId.set(pkg.shipId, rec.networkId);
      if (rec.networkId === playerShipId) playerShipShortId = pkg.shipId;
    }

    if (rec.networkId === playerShipId) syncPlayerModels();
    stats.shipDeltas += 1;
    return true;
  }

  function applyMscoPackage(msg, isDelta) {
    const rec = getOrCreateMsco(msg.target);
    const pkgId = msg.packageId;
    if (!Object.hasOwn(rec.packages, pkgId)) return false;
    const targetPkg = isDelta ? { ...rec.packages[pkgId] } : {};
    for (const [k, v] of Object.entries(msg.fields ?? {})) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      Object.defineProperty(targetPkg, k, {
        value: clonePlain(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    rec.packages[pkgId] = targetPkg;
    if (isDelta) stats.mscoDeltas += 1;
    else stats.mscoBaselines += 1;
    return true;
  }

  function applyControllerPayload(code, payload, target = null) {
    if (!payload || typeof payload !== 'object') return false;
    switch (code) {
      case CM_CLIENT_LOOK_AT_TARGET: {
        targetId = payload.id ?? null;
        stats.controllerMessages += 1;
        return true;
      }
      case CM_CLIENT_LOOK_AT_TARGET_COMPONENT: {
        targetComponentSlot = isFiniteNum(payload.value) ? payload.value : null;
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SHIP_DAMAGE_MESSAGE: {
        pushBounded(recentHits, {
          kind: 'shipDamage',
          code,
          target,
          attackerNetworkId: payload.attackerNetworkId ?? null,
          attackerPosition: clonePlain(payload.attackerPosition ?? null),
          damage: numOr(payload.damageTotal, 0),
        });
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SPACE_SHIP_HIT: {
        pushBounded(recentHits, {
          kind: 'spaceShipHit',
          code,
          target,
          hitType: numOr(payload.hitType, 0),
          integrity: numOr(payload.integrity, 0),
          previousIntegrity: numOr(payload.previousIntegrity, 0),
          damage: Math.max(0, numOr(payload.previousIntegrity, 0) - numOr(payload.integrity, 0)),
        });
        stats.controllerMessages += 1;
        return true;
      }
      case CM_LIGHTNING_HIT_SHIP: {
        pushBounded(recentHits, {
          kind: 'lightningHit',
          code,
          target,
          lightningId: numOr(payload.lightningId, 0),
          side: numOr(payload.side, 0),
          damage: numOr(payload.damage, 0),
        });
        stats.controllerMessages += 1;
        return true;
      }
      case CM_ENVIRONMENT_HIT_SHIP: {
        pushBounded(recentHits, {
          kind: 'environmentHit',
          code,
          target,
          nebulaId: numOr(payload.nebulaId, 0),
          side: numOr(payload.side, 0),
          damage: numOr(payload.damage, 0),
        });
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SHIP_STOP_FIRING: {
        if (Number.isInteger(payload.weaponIndex)) {
          activeWeaponIndices.delete(payload.weaponIndex);
        } else {
          activeWeaponIndices.clear();
        }
        stats.controllerMessages += 1;
        return true;
      }
      case CM_ABOUT_TO_HYPERSPACE: {
        aboutToJump = {
          name: payload.sceneName ?? payload.text ?? payload.name ?? '',
          point: clonePlain(payload.position ?? payload.vector ?? payload.point ?? null),
        };
        stats.controllerMessages += 1;
        return true;
      }
      case CM_HYPERSPACE_ORIENT_AND_LOCK: {
        orientTarget = {
          name: payload.sceneName ?? payload.text ?? payload.name ?? '',
          point: clonePlain(payload.position ?? payload.vector ?? payload.point ?? null),
        };
        hyperspaceLocked = true;
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SPACE_TERMINAL_REQUEST: {
        lastTerminalRequestId = payload.id ?? null;
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SPACE_TERMINAL_RESPONSE: {
        terminals = Array.isArray(payload.terminals)
          ? payload.terminals.map((t) => ({ id: String(t.id), name: String(t.name ?? '') }))
          : [];
        stats.controllerMessages += 1;
        return true;
      }
      case CM_INVITE_GROUP_LAUNCH_SPACE: {
        const id = String(payload.id ?? '');
        if (id) launchInvites.set(id, { memberId: id, status: 'pending' });
        stats.controllerMessages += 1;
        return true;
      }
      case CM_GROUP_LAUNCH_INVITE_RESPONSE: {
        const memberId = String(payload.memberId ?? '');
        if (memberId) {
          launchInvites.set(memberId, {
            memberId,
            status: payload.accepted ? 'accepted' : 'declined',
          });
        }
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SPACE_MINING_SALE_OPEN: {
        miningOpen = true;
        miningStationId = payload.id ? String(payload.id) : null;
        miningStationName = typeof payload.text === 'string' ? payload.text : '';
        stats.controllerMessages += 1;
        return true;
      }
      case CM_SPACE_MINING_SALE_SELL_RESOURCE: {
        const amount = numOr(payload.amount, 0);
        const sale = {
          shipId: String(payload.shipId ?? ''),
          spaceStationId: String(payload.spaceStationId ?? ''),
          resourceId: String(payload.resourceId ?? ''),
          amount,
        };
        pushBounded(miningSales, sale);
        if (amount > 0) miningTotalSold += amount;
        stats.controllerMessages += 1;
        return true;
      }
      default:
        return false;
    }
  }

  function applyMessageInternal(msg) {
    if (!msg || typeof msg !== 'object') return false;

    // 1. SHIP Baselines / Deltas
    if (msg.objectType === 'SHIP' || msg.wireTag === 'PIHS') {
      if (msg.type === 'BaselinesMessage' && msg.decoded !== false) {
        return applyShipPackageBaseline(msg);
      }
      if (msg.type === 'DeltasMessage' && msg.decoded !== false) {
        return applyShipPackageDelta(msg);
      }
      return false;
    }

    // 2. MSCO Baselines / Deltas
    if (msg.tagName === 'MSCO' || msg.wireTag === 'OCSM') {
      if (msg.supported === false) return false;
      if (msg.type === 'BaselinesMessage') return applyMscoPackage(msg, false);
      if (msg.type === 'DeltasMessage') return applyMscoPackage(msg, true);
      return false;
    }

    // 3. SpaceFlightTracker wire messages
    if (SPACE_TRACKER_TYPES.has(msg.type)) {
      const ok = tracker.apply(msg);
      if (!ok) return false;

      if (msg.type === 'DestroyShipMessage') {
        const rec = getOrCreateShip(msg.shipId);
        rec.destroyed = true;
        rec.destroyedSeverity = msg.severity;
        if (rec.networkId === playerShipId) syncPlayerModels();
      } else if (msg.type === 'DestroyShipComponentMessage') {
        const rec = getOrCreateShip(msg.shipId);
        rec.destroyedSlots.add(msg.chassisSlot);
        if (rec.networkId === playerShipId) {
          const slotKey = `slot_${msg.chassisSlot}`;
          componentModel.updateCondition(slotKey, { hitpoints: 0 });
          weaponGroups.setWeaponDestroyed(slotKey, true);
          const meta = registeredWeaponMeta.get(slotKey);
          if (meta) meta.destroyed = true;
        }
      }
      return true;
    }

    // 4. Scene & object lifecycle messages
    if (msg.type === 'CmdStartScene') {
      if (typeof msg.sceneName === 'string' && msg.sceneName.length > 0) {
        sceneName = msg.sceneName;
        if (SWG_HYPERSPACE_ZONES.includes(msg.sceneName)) {
          hyperspaceMap = new HyperspaceMapModel({
            currentZone: msg.sceneName,
            chargeDurationMs,
            clock: options.clock,
          });
        }
      }
      if (typeof msg.objectId === 'string' && msg.objectId !== '0') {
        playerShipId = msg.objectId;
      }
      sceneTemplateName = msg.templateName ?? null;
      return true;
    }
    if (msg.type === 'CmdSceneReady') {
      sceneReady = true;
      return true;
    }
    if (msg.type === 'SceneCreateObjectByCrc') {
      const id = String(msg.networkId ?? '');
      if (id) {
        createdObjects.set(id, {
          networkId: id,
          templateCrc: msg.templateCrc ?? 0,
          transform: clonePlain(msg.transform ?? null),
          hyperspace: Boolean(msg.hyperspace),
        });
      }
      return true;
    }
    if (msg.type === 'SceneEndBaselines') {
      if (msg.networkId !== undefined) endedBaselines.add(String(msg.networkId));
      return true;
    }

    // 5. Decoded ObjControllerMessage envelope or bare CM_* payload
    if (Number.isInteger(msg.code)) {
      const inner = Object.hasOwn(msg, 'payload') ? msg.payload : msg;
      return applyControllerPayload(msg.code, inner, msg.target ?? null);
    }

    return false;
  }

  function resolvePlayerTransform() {
    const shortId = playerShipShortId ?? (playerShipId ? ships.get(playerShipId)?.shortId : null);
    if (Number.isInteger(shortId)) {
      const t = tracker.getShipTransform(shortId);
      if (t) return t;
    }
    if (playerShipId) {
      const c = tracker.getCollisionTransform(playerShipId);
      if (c) {
        return {
          shipId: shortId,
          transform: c.transform,
          velocity: c.velocity,
          yawRate: 0,
          pitchRate: 0,
          rollRate: 0,
          syncStampLong: c.syncStampLong,
        };
      }
    }
    return null;
  }

  function getSnapshot() {
    const trackerSnap = tracker.snapshot();
    const shipSummaries = [...ships.values()].map((rec) => buildShipSummary(rec, tracker));
    const playerRec = playerShipId ? ships.get(playerShipId) : null;
    const playerSummary = playerRec ? buildShipSummary(playerRec, tracker) : null;

    const playerTransform = resolvePlayerTransform();
    const vel = playerTransform?.velocity ?? { x: 0, y: 0, z: 0 };
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const maxSpeed =
      (playerSummary?.engine.actualSpeedMaximum > 0 ? playerSummary.engine.actualSpeedMaximum : 0) ||
      (playerSummary?.engine.speedMaximum > 0 ? playerSummary.engine.speedMaximum : 0) ||
      (speed > 0 ? speed : 100);
    const throttle = safeRatio(speed, maxSpeed);

    const viewerPos = playerTransform?.transform?.position ?? { x: 0, y: 0, z: 0 };
    const contacts = [];
    const seenContactKeys = new Set();

    for (const st of trackerSnap.shipTransforms) {
      if (playerShipShortId !== null && st.shipId === playerShipShortId) continue;
      const netId = shortIdToNetworkId.get(st.shipId) ?? null;
      const rec = netId ? ships.get(netId) : null;
      const key = netId ? `ship_${netId}` : `ship_${st.shipId}`;
      seenContactKeys.add(key);
      const isHostile = Boolean(rec?.packages[6]?.difficulty || (targetId && netId === targetId));
      const projected = radarModel.project(viewerPos, {
        key,
        x: st.transform.position.x,
        y: st.transform.position.y,
        z: st.transform.position.z,
        blipClass: isHostile ? 'hostile' : 'neutral',
      });
      if (projected) {
        contacts.push({
          ...projected,
          networkId: netId,
          shortId: st.shipId,
          name: rec ? (rec.packages[3]?.objectName || rec.packages[6]?.typeName || `Ship ${st.shipId}`) : `Ship ${st.shipId}`,
        });
      }
    }

    for (const ct of trackerSnap.collisionTransforms) {
      if (playerShipId && ct.networkId === playerShipId) continue;
      const key = `ship_${ct.networkId}`;
      if (seenContactKeys.has(key)) continue;
      const rec = ships.get(ct.networkId);
      const projected = radarModel.project(viewerPos, {
        key,
        x: ct.transform.position.x,
        y: ct.transform.position.y,
        z: ct.transform.position.z,
        blipClass: targetId && ct.networkId === targetId ? 'hostile' : 'neutral',
      });
      if (projected) {
        contacts.push({
          ...projected,
          networkId: ct.networkId,
          shortId: rec?.shortId ?? null,
          name: rec ? (rec.packages[3]?.objectName || rec.packages[6]?.typeName || ct.networkId) : ct.networkId,
        });
      }
    }

    for (const missile of trackerSnap.activeMissiles) {
      const loc = missile.sourceLocation ?? missile.targetLocation;
      if (!loc) continue;
      const key = `missile_${missile.missileId}`;
      const projected = radarModel.project(viewerPos, {
        key,
        x: loc.x,
        y: loc.y,
        z: loc.z,
        isMissile: true,
      });
      if (projected) {
        contacts.push({
          ...projected,
          missileId: missile.missileId,
          name: `Missile #${missile.missileId}`,
        });
      }
    }

    let leadPoint = null;
    if (playerTransform && targetId) {
      const targetRec = ships.get(targetId);
      const targetCol = tracker.getCollisionTransform(targetId);
      const targetShipT = targetRec?.shortId != null ? tracker.getShipTransform(targetRec.shortId) : null;
      const tPos = targetShipT?.transform?.position ?? targetCol?.transform?.position ?? null;
      const tVel = targetShipT?.velocity ?? targetCol?.velocity ?? { x: 0, y: 0, z: 0 };
      if (tPos) {
        leadPoint = predictTargetLeadPoint({
          shooterPosition: viewerPos,
          shooterVelocity: vel,
          targetPosition: tPos,
          targetVelocity: tVel,
          projectileSpeed,
        });
      }
    }

    const groups = Array.from({ length: maxGroups }, (_, groupId) => ({
      groupId,
      weapons: [...weaponGroups.getGroup(groupId)],
    }));

    const hyperspaceSnap = hyperspaceMap.getSnapshot();
    const inHyperspace = playerShipId ? tracker.isInHyperspace(playerShipId) : trackerSnap.hyperspace.length > 0;

    return deepFreeze({
      tier: 7,
      scene: {
        name: sceneName,
        ready: sceneReady,
        templateName: sceneTemplateName,
        objectCount: createdObjects.size,
        endedBaselines: [...endedBaselines],
      },
      playerShipId,
      playerShipShortId: playerShipShortId ?? playerSummary?.shortId ?? null,
      flight: {
        throttle,
        speed,
        maxSpeed,
        position: clonePlain(viewerPos),
        orientation: clonePlain(playerTransform?.transform?.rotation ?? IDENTITY_QUATERNION),
        velocity: clonePlain(vel),
        yawRate: playerTransform?.yawRate ?? 0,
        pitchRate: playerTransform?.pitchRate ?? 0,
        rollRate: playerTransform?.rollRate ?? 0,
        syncStampLong: playerTransform?.syncStampLong ?? null,
        leadPoint: clonePlain(leadPoint),
      },
      ship: playerSummary
        ? {
          ...playerSummary,
          componentBalance: componentModel.getBalance(),
        }
        : null,
      ships: shipSummaries,
      msco: [...mscoSchematics.values()].map(buildMscoSummary),
      radar: {
        range: radarModel.getRange(),
        contacts,
      },
      missiles: {
        active: trackerSnap.activeMissiles,
        resolved: trackerSnap.resolvedMissiles,
        resolvedCount: trackerSnap.resolvedMissiles.length,
      },
      lightningEvents: trackerSnap.lightningEvents,
      destroyedShips: trackerSnap.destroyedShips,
      destroyedComponents: trackerSnap.destroyedComponents,
      weapons: {
        maxGroups,
        groups,
        registeredWeapons: [...registeredWeaponMeta.values()].map((w) => ({ ...w })),
        firing: activeWeaponIndices.size > 0,
        activeWeaponIndices: [...activeWeaponIndices].sort((a, b) => a - b),
      },
      combat: {
        targetId,
        targetComponentSlot,
        firing: activeWeaponIndices.size > 0,
        recentHits: recentHits.map((h) => clonePlain(h)),
      },
      hyperspace: {
        ...hyperspaceSnap,
        zones: [...SWG_HYPERSPACE_ZONES],
        inHyperspace,
        orientTarget: clonePlain(orientTarget),
        aboutToJump: clonePlain(aboutToJump),
        locked: hyperspaceLocked,
        lastCommand: clonePlain(lastJumpCommand),
      },
      spaceGroup: {
        terminals: terminals.map((t) => ({ ...t })),
        lastTerminalRequestId,
        launchInvites: [...launchInvites.values()].map((i) => ({ ...i })),
      },
      miningSale: {
        open: miningOpen,
        stationId: miningStationId,
        stationName: miningStationName,
        totalUnitsSold: miningTotalSold,
        sales: miningSales.map((s) => ({ ...s })),
      },
      stats: {
        ...stats,
        tracker: trackerSnap.stats,
      },
    });
  }

  function notify() {
    if (subscribers.size === 0) return;
    const snap = getSnapshot();
    for (const fn of subscribers) {
      fn(snap);
    }
  }

  function applyPacket(bytes) {
    const buf = asUint8(bytes);
    if (!buf || buf.byteLength < 6) {
      stats.unknownPackets += 1;
      return false;
    }

    try {
      const cmd = readU32LE(buf, 2);

      let applied = false;
      if (cmd === OPCODE_BASELINES || cmd === OPCODE_DELTAS) {
        const objMsg = parseParityObjectMessage(buf);
        if (!objMsg) {
          stats.unknownPackets += 1;
          return false;
        }
        applied = applyMessageInternal(objMsg);
      } else if (cmd === OPCODE_OBJ_CONTROLLER) {
        const env = parseObjControllerMessage(buf);
        let payload = env.decoded ? env.payload : null;
        if (!payload && env.rawPayload) {
          payload = parseParityControllerPayload(env.code, env.rawPayload) ?? null;
        }
        applied = payload ? applyControllerPayload(env.code, payload, env.target) : false;
      } else {
        const wireMsg = parseParityMessage(buf);
        if (!wireMsg) {
          stats.unknownPackets += 1;
          return false;
        }
        applied = applyMessageInternal(wireMsg);
      }

      if (applied) {
        stats.packetsApplied += 1;
        notify();
      }
      return applied;
    } catch {
      stats.errors += 1;
      return false;
    }
  }

  function applyMessage(msg) {
    const applied = applyMessageInternal(msg);
    if (applied) {
      stats.messagesApplied += 1;
      notify();
    }
    return applied;
  }

  function assignWeaponGroup(groupId, slot) {
    const normalized = normalizeSlotKey(slot);
    if (!normalized) {
      return { ok: false, code: 'invalid_slot', error: 'Invalid weapon slot identifier.' };
    }
    if (!registeredWeaponMeta.has(normalized.slotKey)) {
      weaponGroups.registerWeapon(normalized.slotKey, {
        name: normalized.slotKey,
        energyPerShot: 0,
        destroyed: false,
      });
      registeredWeaponMeta.set(normalized.slotKey, {
        slotKey: normalized.slotKey,
        slot: normalized.slotIndex,
        name: normalized.slotKey,
        energyPerShot: 0,
        destroyed: false,
      });
    }
    const result = weaponGroups.assign(groupId, normalized.slotKey);
    if (!result.ok) {
      return { ok: false, code: result.code, error: result.error, groupId, slot: normalized.slotKey };
    }
    notify();
    return {
      ok: true,
      groupId,
      slot: normalized.slotKey,
      weapons: [...result.weapons],
    };
  }

  function buildHyperspaceJump(sceneNameInput) {
    const playerRec = playerShipId ? ships.get(playerShipId) : null;
    const shipDestroyed = playerShipId ? (tracker.isShipDestroyed(playerShipId) || Boolean(playerRec?.destroyed)) : false;
    if (shipDestroyed) {
      return {
        ok: false,
        code: 'hyperdrive_offline',
        error: 'Hyperdrive is damaged or offline.',
        command: null,
        hyperspace: hyperspaceMap.getSnapshot(),
      };
    }

    const dest = typeof sceneNameInput === 'string' ? sceneNameInput.trim() : '';
    const sel = hyperspaceMap.selectDestination(dest);
    if (!sel.ok) {
      return {
        ok: false,
        code: sel.code,
        error: sel.error,
        command: null,
        hyperspace: hyperspaceMap.getSnapshot(),
      };
    }

    const inCombat = Boolean(playerRec?.packages[6]?.inCombat);
    const start = hyperspaceMap.startJump({
      hyperdriveReady: !shipDestroyed,
      inCombat,
      disrupted: hyperdriveDisrupted,
    });

    const snap = hyperspaceMap.getSnapshot();
    const command = start.ok
      ? {
        type: 'HyperspaceJump',
        ownerId: playerShipId,
        destination: dest,
        state: start.state,
        chargeRemainingMs: snap.chargeRemainingMs,
      }
      : null;

    if (command) {
      lastJumpCommand = command;
      notify();
    }

    return {
      ok: start.ok,
      code: start.ok ? null : start.code,
      error: start.ok ? null : start.error,
      command,
      hyperspace: snap,
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function reset() {
    tracker.reset();
    ships.clear();
    shortIdToNetworkId.clear();
    mscoSchematics.clear();
    registeredWeaponMeta.clear();
    activeWeaponIndices.clear();
    createdObjects.clear();
    endedBaselines.clear();
    launchInvites.clear();
    weaponGroups = new WeaponGroupModel({ maxGroups });
    hyperspaceMap = new HyperspaceMapModel({
      currentZone: initialZone,
      chargeDurationMs,
      clock: options.clock,
    });
    componentModel = new ShipComponentModel({
      chassisKey: 'chassis_0',
      maxMass: 100_000,
      reactorOutput: 0,
    });
    playerShipId = typeof options.playerShipId === 'string' ? options.playerShipId : null;
    playerShipShortId = Number.isInteger(options.shipShortId) ? options.shipShortId : null;
    sceneName = initialZone;
    sceneReady = false;
    sceneTemplateName = null;
    targetId = null;
    targetComponentSlot = null;
    recentHits = [];
    terminals = [];
    lastTerminalRequestId = null;
    miningOpen = false;
    miningStationId = null;
    miningStationName = null;
    miningSales = [];
    miningTotalSold = 0;
    orientTarget = null;
    aboutToJump = null;
    hyperspaceLocked = false;
    lastJumpCommand = null;
    hyperdriveDisrupted = false;
    stats = {
      packetsApplied: 0,
      messagesApplied: 0,
      unknownPackets: 0,
      errors: 0,
      shipBaselines: 0,
      shipDeltas: 0,
      mscoBaselines: 0,
      mscoDeltas: 0,
      controllerMessages: 0,
    };
    notify();
  }

  return {
    applyPacket,
    applyMessage,
    assignWeaponGroup,
    buildHyperspaceJump,
    getSnapshot,
    subscribe,
    reset,
  };
}
