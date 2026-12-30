// Live Tier-1 HUD runtime wired directly to canonical lib/parity/ codecs and
// pure state models:
//   - hud-messages.js       (wire GameNetworkMessage + CM_commPlayer / CM_commandTimer)
//   - combat-state-rules.js (15 postures, 41 states, PvP, con-level, vital pool math (Health & Action))
//   - world-entity-store.js (bounded entity store & spatial radar queries)
//   - ui-mediators.js       (HudCooldownTracker, BuffDisplayModel, GroundRadarModel,
//                            CombatTargetModel, ToolbarSlotModel)
//   - ui-mediators-wave2.js (GroupPartyModel)
//   - object-baselines.js   (AutoDeltaVector / AutoDeltaMap mergers)
//   - index.js              (unified collision-free packet/object/controller dispatch)
//
// Zero DOM globals, zero external dependencies, deterministic with injected opts.clock.

import { opcode, Reader } from '../login.js';
import {
  HUD_CONTROLLER_MESSAGE_IDS,
  parseHudControllerMessage,
  parseHudMessage,
} from './hud-messages.js';
import {
  ATTRIBUTES,
  CREATURE_STATES,
  CREATURE_STATE_NAMES,
  POSTURES,
  POSTURE_NAMES,
  classifyConLevel,
  computeHamPoolState,
  decodePvpFlags,
  decodeStateBitmask,
  getPostureName,
} from './combat-state-rules.js';
import { ParityEntityStore } from './world-entity-store.js';
import {
  BuffDisplayModel,
  CombatTargetModel,
  GroundRadarModel,
  HudCooldownTracker,
  ToolbarSlotModel,
} from './ui-mediators.js';
import { GroupPartyModel } from './ui-mediators-wave2.js';
import {
  mergeAutoDeltaMap,
  mergeAutoDeltaVector,
} from './object-baselines.js';
import {
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from './index.js';

const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');
const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const OBJ_CONTROLLER_HEADER_BYTES = 26;
const DEFAULT_MAX_NOTIFICATIONS = 16;
const DEFAULT_MAX_COMMS = 24;
const DEFAULT_MAX_CONSOLE = 32;
const DEFAULT_PLAYER_ID = '1';
const DEFAULT_SLOTS_PER_PANE = 12;
const DEFAULT_PANE_COUNT = 6;
const DEFAULT_MAX_GROUP_SIZE = 8;
const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;

const STATE_ENUM_NAMES_BY_BIT = Object.freeze(
  (() => {
    const map = new Array(CREATURE_STATES.NumberOfStates).fill('');
    for (const [key, value] of Object.entries(CREATURE_STATES)) {
      if (Number.isInteger(value) && value >= 0 && value < CREATURE_STATES.NumberOfStates) {
        map[value] = key;
      }
    }
    return map;
  })(),
);

export const ALL_STATE_BADGES = Object.freeze(
  CREATURE_STATE_NAMES.map((name, bit) =>
    Object.freeze({
      bit,
      name,
      enumName: STATE_ENUM_NAMES_BY_BIT[bit] || name,
    }),
  ),
);

export const ALL_POSTURES = Object.freeze(
  POSTURE_NAMES.map((name, id) =>
    Object.freeze({
      id,
      name,
    }),
  ),
);

function normalizeId(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'bigint') return value === 0n ? null : value.toString();
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value === 0) return null;
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d{1,20}$/.test(trimmed)) return null;
    const n = BigInt(trimmed);
    return n === 0n ? null : n.toString();
  }
  return null;
}

function toSafeTargetKey(id) {
  if (typeof id !== 'string') return null;
  if (SAFE_KEY_RE.test(id)) return id;
  return id.replace(/[^a-z0-9_-]/gi, '_').slice(0, 64) || null;
}

function toFiniteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toNonNegNumber(value, fallback = 0) {
  const n = toFiniteNumber(value, fallback);
  return n < 0 ? 0 : n;
}

function toUint8View(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    const backing = bytes.buffer;
    if (!backing || backing.detached) return null;
    return bytes;
  } catch {
    return null;
  }
}

function defaultClock() {
  return 0;
}

function normalizeStateInput(input) {
  if (input === undefined || input === null) return 0n;
  if (typeof input === 'bigint') return input;
  if (typeof input === 'number') {
    return Number.isSafeInteger(input) && input >= 0 ? BigInt(input) : 0n;
  }
  if (typeof input === 'string' && /^\d+$/.test(input)) {
    try {
      return BigInt(input);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

function makeEmptyHamState() {
  return {
    current: [1000, 100, 1000, 100, 1000, 100],
    max: [1000, 100, 1000, 100, 1000, 100],
    attrVec: null,
    maxAttrVec: null,
  };
}

function makeDefaultPlayer(opts) {
  const id = normalizeId(opts.playerId) ?? DEFAULT_PLAYER_ID;
  const name = typeof opts.playerName === 'string' && opts.playerName.trim()
    ? opts.playerName.trim().slice(0, 64)
    : 'Player';
  const level = Number.isInteger(opts.playerLevel) && opts.playerLevel >= 1
    ? opts.playerLevel
    : 1;
  const viewer = opts.viewer && typeof opts.viewer === 'object' ? opts.viewer : {};
  return {
    id,
    name,
    level,
    posture: POSTURES.Upright,
    stateMask: 0n,
    pvpFlags: 0,
    factionId: 0,
    inCombat: false,
    groupId: null,
    position: {
      x: toFiniteNumber(viewer.x, 0),
      y: toFiniteNumber(viewer.y, 0),
      z: toFiniteNumber(viewer.z, 0),
    },
    yaw: toFiniteNumber(viewer.yaw, 0),
    cell: normalizeId(viewer.cell) ?? '0',
    ham: makeEmptyHamState(),
    lookAtId: null,
    intendedId: null,
  };
}

function pushBounded(list, item, max) {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

function buildHamPoolView(name, current, max, poolIndex) {
  const state = computeHamPoolState(current, max, 0, { poolIndex, useWounds: false });
  return Object.freeze({
    name,
    valid: state.valid,
    current: state.current,
    max: state.max,
    clampedCurrent: state.clampedCurrent,
    ratio: state.ratio,
    incapacitated: state.incapacitated,
  });
}

function extractPoolArraysFromHamState(ham) {
  const hIdx = ATTRIBUTES.Health;
  const aIdx = ATTRIBUTES.Action;
  const health = buildHamPoolView(
    'Health',
    ham.current[hIdx] ?? 0,
    ham.max[hIdx] ?? 0,
    hIdx,
  );
  const action = buildHamPoolView(
    'Action',
    ham.current[aIdx] ?? 0,
    ham.max[aIdx] ?? 0,
    aIdx,
  );
  return Object.freeze({ health, action });
}

function safeDecodePvp(flags) {
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffffffff) {
    return Object.freeze(decodePvpFlags(0));
  }
  return Object.freeze(decodePvpFlags(flags));
}

export function createHudRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const clockFn = typeof options.clock === 'function' ? options.clock : defaultClock;
  const onCommand = typeof options.onCommand === 'function' ? options.onCommand : null;
  const conTable = Array.isArray(options.conTable) ? options.conTable : undefined;
  const maxNotifications = Number.isInteger(options.maxNotifications) && options.maxNotifications > 0
    ? options.maxNotifications
    : DEFAULT_MAX_NOTIFICATIONS;
  const maxComms = Number.isInteger(options.maxComms) && options.maxComms > 0
    ? options.maxComms
    : DEFAULT_MAX_COMMS;
  const maxConsole = Number.isInteger(options.maxConsole) && options.maxConsole > 0
    ? options.maxConsole
    : DEFAULT_MAX_CONSOLE;
  const paneCount = Number.isInteger(options.paneCount) && options.paneCount > 0
    ? options.paneCount
    : DEFAULT_PANE_COUNT;
  const slotsPerPane = Number.isInteger(options.slotsPerPane) && options.slotsPerPane > 0
    ? options.slotsPerPane
    : DEFAULT_SLOTS_PER_PANE;

  const entities = new ParityEntityStore();
  let cooldowns = new HudCooldownTracker({ clock: clockFn });
  let buffDisplay = new BuffDisplayModel({ clock: clockFn });
  let toolbar = new ToolbarSlotModel({ paneCount, slotsPerPane, cooldowns });
  let radar = new GroundRadarModel({
    range: options.radarRange,
    orientation: options.radarOrientation,
  });
  let targetModel = new CombatTargetModel({
    secondaryTargetMode: options.secondaryTargetMode ?? 'lookAt',
  });
  let groupModel = new GroupPartyModel({ clock: clockFn });

  let player = makeDefaultPlayer(options);
  let buffsVectorMap = null;
  let groupMembersVec = null;
  let notifications = [];
  let comms = [];
  let consoleLines = [];
  let parameters = { weatherUpdateInterval: 0, entertainerCaptchaPercent: 40 };
  let lastTriggered = null;
  const listeners = new Set();

  function nowMs() {
    const val = clockFn();
    return Number.isFinite(val) ? val : 0;
  }

  function seedInitialState() {
    entities.spawn({
      id: player.id,
      template: 'object/creature/player/shared_human_male.iff',
      position: player.position,
      yaw: player.yaw,
      cell: player.cell,
      ready: true,
      at: nowMs(),
    });
    entities.setSubsystem(player.id, 'posture', {
      posture: player.posture,
      name: getPostureName(player.posture),
    });
    entities.setSubsystem(player.id, 'states', {
      raw: player.stateMask.toString(),
      names: [],
    });
    if (Array.isArray(options.toolbarBindings)) {
      for (const entry of options.toolbarBindings) {
        if (!entry || typeof entry !== 'object') continue;
        const pane = Number.isInteger(entry.pane) ? entry.pane : 0;
        if (Number.isInteger(entry.slot) && entry.binding) {
          toolbar.setSlot(pane, entry.slot, entry.binding);
        }
      }
    }
  }

  seedInitialState();

  function ensureEntity(id, defaults = {}) {
    const entityId = normalizeId(id);
    if (!entityId) return null;
    const existing = entities.snapshotEntity(entityId);
    if (existing && !existing.destroyed) return existing;
    const res = entities.spawn({
      id: entityId,
      template: defaults.template ?? '',
      position: defaults.position ?? null,
      rotation: defaults.rotation ?? null,
      yaw: defaults.yaw ?? 0,
      cell: defaults.cell ?? '0',
      at: nowMs(),
    });
    return res.ok ? entities.snapshotEntity(entityId) : null;
  }

  function syncPlayerStates(mask, t) {
    player.stateMask = mask;
    const decoded = decodeStateBitmask(mask);
    buffDisplay.syncStates(decoded.names, { now: t });
    player.inCombat = decoded.bits.includes(CREATURE_STATES.Combat);
    targetModel.setCombatState(player.inCombat);
    entities.setSubsystem(player.id, 'states', {
      raw: decoded.raw.toString(),
      bits: decoded.bits,
      names: decoded.names,
      hasUnknownBits: decoded.hasUnknownBits,
      unknownMask: decoded.unknownMask.toString(),
    });
  }

  function buildTargetView(id) {
    const entityId = normalizeId(id);
    if (!entityId) return null;
    const snap = entities.snapshotEntity(entityId);
    const details = snap?.subsystems?.details ?? {};
    const postureSub = snap?.subsystems?.posture;
    const pvpSub = snap?.subsystems?.pvp;
    const statesSub = snap?.subsystems?.states;
    const hamSub = snap?.subsystems?.attributes;

    const postureId = Number.isInteger(postureSub?.posture)
      ? postureSub.posture
      : entityId === player.id ? player.posture : POSTURES.Upright;
    const postureName = getPostureName(postureId) ?? 'upright';
    const dead = postureId === POSTURES.Dead;

    const level = Number.isInteger(details.level) && details.level >= 1
      ? details.level
      : entityId === player.id ? player.level : player.level;

    const currentArr = Array.isArray(hamSub?.current)
      ? hamSub.current
      : entityId === player.id ? player.ham.current : [1000, 100, 1000, 100, 1000, 100];
    const maxArr = Array.isArray(hamSub?.max)
      ? hamSub.max
      : entityId === player.id ? player.ham.max : [1000, 100, 1000, 100, 1000, 100];

    let distance = null;
    if (snap?.position) {
      distance = Math.hypot(
        snap.position.x - player.position.x,
        snap.position.z - player.position.z,
      );
    }

    const name = typeof details.name === 'string' && details.name
      ? details.name
      : entityId === player.id ? player.name : `Entity ${entityId}`;

    const active = Array.isArray(statesSub?.names) ? statesSub.names : [];
    const inCombat = Boolean(details.inCombat || active.includes('combat'));
    const invulnerable = Boolean(details.invulnerable);
    const targetable = details.targetable !== false;

    const view = {
      key: toSafeTargetKey(entityId) ?? entityId,
      name,
      posture: postureName,
      level,
      inCombat,
      active,
      alive: !dead,
      invulnerable,
      targetable,
      distance,
      pools: {
        health: { current: currentArr[ATTRIBUTES.Health] ?? 0, maximum: maxArr[ATTRIBUTES.Health] ?? 0 },
        action: { current: currentArr[ATTRIBUTES.Action] ?? 0, maximum: maxArr[ATTRIBUTES.Action] ?? 0 },
      },
    };

    const con = classifyConLevel(player.level, level, {
      isSelf: entityId === player.id,
      invulnerable,
      dead,
      conTable,
    });

    const pvp = safeDecodePvp(
      Number.isInteger(pvpSub?.flags)
        ? pvpSub.flags
        : entityId === player.id ? player.pvpFlags : 0,
    );

    return { entityId, view, con, pvp };
  }

  function refreshTargetModels() {
    if (player.lookAtId) {
      const built = buildTargetView(player.lookAtId);
      if (built) targetModel.setLookAtTarget(built.view);
      else targetModel.clearLookAtTarget();
    } else {
      targetModel.clearLookAtTarget();
    }
    if (player.intendedId) {
      const built = buildTargetView(player.intendedId);
      if (built) targetModel.setIntendedTarget(built.view);
      else targetModel.clearIntendedTarget();
    } else {
      targetModel.clearIntendedTarget();
    }
  }

  function applyHamUpdate(targetId, data) {
    const id = normalizeId(targetId) ?? player.id;
    const isSelf = id === player.id;

    if (isSelf) {
      if (Array.isArray(data.current)) {
        for (let i = 0; i < Math.min(data.current.length, 6); i += 1) {
          if (Number.isFinite(data.current[i])) player.ham.current[i] = data.current[i];
        }
      }
      if (Array.isArray(data.max)) {
        for (let i = 0; i < Math.min(data.max.length, 6); i += 1) {
          if (Number.isFinite(data.max[i])) player.ham.max[i] = data.max[i];
        }
      }
      entities.setSubsystem(player.id, 'attributes', {
        current: [...player.ham.current],
        max: [...player.ham.max],
      });
    } else {
      ensureEntity(id);
      const prev = entities.getSubsystem(id, 'attributes') ?? {};
      const nextCurrent = Array.isArray(data.current) ? [...data.current] : (prev.current ?? [1000, 100, 1000, 100, 1000, 100]);
      const nextMax = Array.isArray(data.max) ? [...data.max] : (prev.max ?? [1000, 100, 1000, 100, 1000, 100]);
      entities.setSubsystem(id, 'attributes', {
        ...prev,
        current: nextCurrent,
        max: nextMax,
      });
    }
    if (id === player.lookAtId || id === player.intendedId) {
      refreshTargetModels();
    }
  }

  function applyCommandTimer(msg, t) {
    const timers = (msg.timers && typeof msg.timers === 'object'
      ? msg.timers
      : msg.times && typeof msg.times === 'object'
        ? msg.times
        : null);
    if (!timers) return false;
    const unitScale = msg.units === 'ms' ? 1 : 1000;
    const entry = timers.cooldown ?? timers.cooldown2 ?? timers.warmup ?? timers.execute;
    if (!entry || typeof entry !== 'object') return false;
    const curMs = Math.max(0, toFiniteNumber(entry.current, 0) * unitScale);
    const maxMs = Math.max(0, toFiniteNumber(entry.max, 0) * unitScale);

    const groups = [];
    if (Number.isInteger(msg.cooldownGroup) && msg.cooldownGroup >= 0) {
      groups.push(String(msg.cooldownGroup));
    }
    if (Number.isInteger(msg.cooldownGroup2) && msg.cooldownGroup2 >= 0) {
      groups.push(String(msg.cooldownGroup2));
    }
    if (groups.length === 0 && Number.isInteger(msg.commandNameCrc)) {
      groups.push(`cmd_${msg.commandNameCrc >>> 0}`);
    }
    if (groups.length === 0) return false;

    let applied = false;
    for (const g of groups) {
      if (cooldowns.setProgress(g, curMs, maxMs, { now: t })) {
        applied = true;
      }
    }
    return applied;
  }

  function applyCreoFields(targetId, fields, t) {
    if (!fields || typeof fields !== 'object') return false;
    const id = normalizeId(targetId);
    if (!id) return false;
    const isSelf = id === player.id;
    ensureEntity(id);
    let touched = false;

    if (Number.isInteger(fields.serverPosture) && fields.serverPosture >= 0 && fields.serverPosture < POSTURES.NumberOfPostures) {
      if (isSelf) player.posture = fields.serverPosture;
      entities.setSubsystem(id, 'posture', {
        posture: fields.serverPosture,
        name: getPostureName(fields.serverPosture),
      });
      touched = true;
    }

    if (fields.states !== undefined && fields.states !== null) {
      const mask = normalizeStateInput(fields.states);
      if (isSelf) {
        syncPlayerStates(mask, t);
      } else {
        const decoded = decodeStateBitmask(mask);
        entities.setSubsystem(id, 'states', {
          raw: decoded.raw.toString(),
          bits: decoded.bits,
          names: decoded.names,
        });
      }
      touched = true;
    }

    if (fields.attributes) {
      if (fields.attributes.kind === 'vector') {
        const prevVec = isSelf ? player.ham.attrVec : (entities.getSubsystem(id, 'attributes')?.attrVec ?? null);
        const merged = mergeAutoDeltaVector(prevVec, fields.attributes);
        if (isSelf) player.ham.attrVec = merged;
        if (Array.isArray(merged.values)) {
          applyHamUpdate(id, { current: merged.values });
        }
        entities.setSubsystem(id, 'attributes', { attrVec: merged }, { merge: true });
        touched = true;
      } else if (Array.isArray(fields.attributes)) {
        applyHamUpdate(id, { current: fields.attributes });
        touched = true;
      }
    }

    if (fields.maxAttributes) {
      if (fields.maxAttributes.kind === 'vector') {
        const prevVec = isSelf ? player.ham.maxAttrVec : (entities.getSubsystem(id, 'attributes')?.maxAttrVec ?? null);
        const merged = mergeAutoDeltaVector(prevVec, fields.maxAttributes);
        if (isSelf) player.ham.maxAttrVec = merged;
        if (Array.isArray(merged.values)) {
          applyHamUpdate(id, { max: merged.values });
        }
        entities.setSubsystem(id, 'attributes', { maxAttrVec: merged }, { merge: true });
        touched = true;
      } else if (Array.isArray(fields.maxAttributes)) {
        applyHamUpdate(id, { max: fields.maxAttributes });
        touched = true;
      }
    }

    if (fields.unmodifiedMaxAttributes) {
      if (fields.unmodifiedMaxAttributes.kind === 'vector') {
        const merged = mergeAutoDeltaVector(null, fields.unmodifiedMaxAttributes);
        if (Array.isArray(merged.values) && isSelf && !player.ham.maxAttrVec) {
          applyHamUpdate(id, { max: merged.values });
        }
        touched = true;
      }
    }

    if (fields.buffs && fields.buffs.kind === 'map' && isSelf) {
      const seed = !buffsVectorMap && fields.buffs.delta && fields.buffs.revision === fields.buffs.count
        ? { revision: 0, map: new Map(), gap: false, stale: false }
        : buffsVectorMap;
      const merged = mergeAutoDeltaMap(seed, fields.buffs);
      buffsVectorMap = merged;
      if (merged.map instanceof Map) {
        const activeIds = new Set();
        for (const [crc, packed] of merged.map.entries()) {
          const buffId = `buff_${crc}`;
          activeIds.add(buffId);
          const durationMs = toNonNegNumber(packed?.duration, 0) * 1000;
          buffDisplay.upsert({
            id: buffId,
            name: buffId,
            group: buffId,
            kind: toFiniteNumber(packed?.value, 0) < 0 ? 'debuff' : 'buff',
            stacks: Math.max(1, Math.trunc(toFiniteNumber(packed?.stackCount, 1))),
            durationMs: durationMs > 0 ? durationMs : null,
          }, { now: t });
        }
        const existing = buffDisplay.getDisplay({ now: t });
        for (const entry of [...existing.buffs, ...existing.debuffs]) {
          if (entry.id.startsWith('buff_') && !activeIds.has(entry.id)) {
            buffDisplay.remove(entry.id);
          }
        }
      }
      touched = true;
    }

    if (Number.isInteger(fields.level) && fields.level >= 1) {
      if (isSelf) player.level = fields.level;
      entities.setSubsystem(id, 'details', { level: fields.level }, { merge: true });
      touched = true;
    }

    if (typeof fields.inCombat === 'boolean') {
      if (isSelf) {
        player.inCombat = fields.inCombat;
        targetModel.setCombatState(fields.inCombat);
      }
      entities.setSubsystem(id, 'details', { inCombat: fields.inCombat }, { merge: true });
      touched = true;
    }

    if (fields.group !== undefined) {
      const gid = normalizeId(fields.group);
      if (isSelf) player.groupId = gid;
      touched = true;
    }

    if (isSelf && fields.lookAtTarget !== undefined) {
      player.lookAtId = normalizeId(fields.lookAtTarget);
      touched = true;
    }
    if (isSelf && fields.intendedTarget !== undefined) {
      player.intendedId = normalizeId(fields.intendedTarget);
      touched = true;
    }

    if (id === player.lookAtId || id === player.intendedId || isSelf) {
      refreshTargetModels();
    }
    return touched;
  }

  function applyGroupFields(fields, t) {
    if (!fields || typeof fields !== 'object') return false;
    let touched = false;
    if (fields.groupMembers && fields.groupMembers.kind === 'vector') {
      const merged = mergeAutoDeltaVector(groupMembersVec, fields.groupMembers);
      groupMembersVec = merged;
      groupModel = new GroupPartyModel({ clock: clockFn });
      if (Array.isArray(merged.values)) {
        for (const member of merged.values) {
          const memberId = normalizeId(member?.networkId);
          if (!memberId) continue;
          groupModel.addMember({
            key: toSafeTargetKey(memberId) ?? memberId,
            name: typeof member?.name === 'string' && member.name ? member.name : `Member ${memberId}`,
            level: Number.isInteger(fields.groupLevel) && fields.groupLevel >= 1 ? fields.groupLevel : 1,
            online: true,
          });
        }
      }
      touched = true;
    }
    if (fields.lootMaster !== undefined) {
      const lm = normalizeId(fields.lootMaster);
      if (lm) {
        const key = toSafeTargetKey(lm) ?? lm;
        groupModel.setLootRule('masterLooter', { masterLooterKey: key });
        touched = true;
      }
    }
    void t;
    return touched;
  }

  function applyMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return { ok: false, reason: 'invalidMessage' };
    }
    const type = typeof msg.type === 'string' ? msg.type : null;
    if (!type) return { ok: false, reason: 'missingType' };
    const t = nowMs();
    let changed = false;

    switch (type) {
      case 'UpdatePostureMessage': {
        const targetId = normalizeId(msg.target);
        if (!targetId || !Number.isInteger(msg.posture) || msg.posture < 0 || msg.posture >= POSTURES.NumberOfPostures) {
          return { ok: false, reason: 'invalidPosture' };
        }
        ensureEntity(targetId);
        entities.setSubsystem(targetId, 'posture', {
          posture: msg.posture,
          name: getPostureName(msg.posture),
        });
        if (targetId === player.id) {
          player.posture = msg.posture;
        }
        if (targetId === player.lookAtId || targetId === player.intendedId) {
          refreshTargetModels();
        }
        changed = true;
        break;
      }
      case 'UpdatePvpStatusMessage': {
        const targetId = normalizeId(msg.target);
        if (!targetId || !Number.isInteger(msg.flags) || msg.flags < 0 || msg.flags > 0xffffffff) {
          return { ok: false, reason: 'invalidPvp' };
        }
        ensureEntity(targetId);
        const decoded = decodePvpFlags(msg.flags);
        const factionId = Number.isInteger(msg.factionId) ? msg.factionId >>> 0 : 0;
        entities.setSubsystem(targetId, 'pvp', {
          flags: msg.flags >>> 0,
          factionId,
          decoded,
        });
        if (targetId === player.id) {
          player.pvpFlags = msg.flags >>> 0;
          player.factionId = factionId;
        }
        if (targetId === player.lookAtId || targetId === player.intendedId) {
          refreshTargetModels();
        }
        changed = true;
        break;
      }
      case 'ClientMfdStatusUpdateMessage': {
        const sourceId = normalizeId(msg.sourceId);
        const coords = msg.worldCoordinates;
        if (!sourceId || !coords || !Number.isFinite(coords.x) || !Number.isFinite(coords.y) || !Number.isFinite(coords.z)) {
          return { ok: false, reason: 'invalidMfd' };
        }
        const existing = ensureEntity(sourceId, { position: coords });
        if (existing) {
          entities.applyMotion(sourceId, { position: coords, at: t });
          entities.setSubsystem(sourceId, 'waypoint', {
            sceneName: typeof msg.sceneName === 'string' ? msg.sceneName : '',
            worldCoordinates: { x: coords.x, y: coords.y, z: coords.z },
          });
        }
        changed = true;
        break;
      }
      case 'ParametersMessage': {
        parameters = {
          weatherUpdateInterval: toFiniteNumber(msg.weatherUpdateInterval, 0),
          entertainerCaptchaPercent: toFiniteNumber(msg.entertainerCaptchaPercent, 40),
        };
        changed = true;
        break;
      }
      case 'ClientNotificationBoxMessage': {
        if (msg.channel === 0xfe) {
          notifications = [];
        } else if (msg.channel === 0xff) {
          notifications = notifications.filter((n) => n.sequenceId !== msg.sequenceId);
        } else {
          pushBounded(notifications, Object.freeze({
            sequenceId: toFiniteNumber(msg.sequenceId, 0),
            player: normalizeId(msg.player) ?? player.id,
            contents: typeof msg.contents === 'string' ? msg.contents : '',
            useNotificationIcon: Boolean(msg.useNotificationIcon),
            iconStyle: toFiniteNumber(msg.iconStyle, 0),
            timeout: toFiniteNumber(msg.timeout, 0),
            channel: toFiniteNumber(msg.channel, 0),
            sound: typeof msg.sound === 'string' ? msg.sound : '',
          }), maxNotifications);
        }
        changed = true;
        break;
      }
      case 'ConGenericMessage': {
        pushBounded(consoleLines, Object.freeze({
          msg: typeof msg.msg === 'string' ? msg.msg : '',
          msgId: Number.isInteger(msg.msgId) ? msg.msgId >>> 0 : 0,
        }), maxConsole);
        changed = true;
        break;
      }
      case 'ExecuteConsoleCommand': {
        pushBounded(consoleLines, Object.freeze({
          msg: typeof msg.command === 'string' ? msg.command : '',
          msgId: 0,
          outgoing: true,
        }), maxConsole);
        changed = true;
        break;
      }
      case 'CM_commPlayer': {
        pushBounded(comms, Object.freeze({
          senderId: normalizeId(msg.senderId) ?? '0',
          text: typeof msg.text === 'string' ? msg.text : '',
          timestampMs: t,
        }), maxComms);
        changed = true;
        break;
      }
      case 'CM_commandTimer': {
        changed = applyCommandTimer(msg, t);
        if (!changed) return { ok: false, reason: 'invalidCommandTimer' };
        break;
      }
      case 'CM_posture': {
        const targetId = normalizeId(msg.target) ?? player.id;
        const posture = msg.payload?.posture ?? msg.posture;
        if (!Number.isInteger(posture) || posture < 0 || posture >= POSTURES.NumberOfPostures) {
          return { ok: false, reason: 'invalidPosture' };
        }
        ensureEntity(targetId);
        entities.setSubsystem(targetId, 'posture', {
          posture,
          name: getPostureName(posture),
        });
        if (targetId === player.id) player.posture = posture;
        changed = true;
        break;
      }
      case 'BaselinesMessage':
      case 'DeltasMessage': {
        if (msg.wireTag === 'OERC') {
          changed = applyCreoFields(msg.target, msg.fields, t);
        } else if (msg.wireTag === 'PURG') {
          changed = applyGroupFields(msg.fields, t);
        } else {
          return { ok: false, reason: 'unsupportedObjectTag' };
        }
        break;
      }
      case 'SceneCreateObjectByName':
      case 'SceneCreateObjectByCrc': {
        const id = normalizeId(msg.networkId);
        if (!id) return { ok: false, reason: 'invalidEntityId' };
        const res = entities.spawn({
          id,
          template: typeof msg.templateName === 'string'
            ? msg.templateName
            : `crc:${Number.isInteger(msg.templateCrc) ? msg.templateCrc >>> 0 : 0}`,
          position: msg.transform?.position ?? null,
          rotation: msg.transform?.rotation ?? null,
          at: t,
        });
        if (!res.ok) return { ok: false, reason: res.reason };
        changed = true;
        break;
      }
      case 'SceneDestroyObject': {
        const id = normalizeId(msg.networkId);
        if (!id) return { ok: false, reason: 'invalidEntityId' };
        entities.destroy(id, { soft: false });
        if (player.lookAtId === id) player.lookAtId = null;
        if (player.intendedId === id) player.intendedId = null;
        refreshTargetModels();
        changed = true;
        break;
      }
      case 'HamUpdate': {
        applyHamUpdate(msg.target, msg);
        changed = true;
        break;
      }
      case 'StateUpdate': {
        const targetId = normalizeId(msg.target) ?? player.id;
        const mask = normalizeStateInput(msg.states);
        if (targetId === player.id) {
          syncPlayerStates(mask, t);
        } else {
          ensureEntity(targetId);
          const decoded = decodeStateBitmask(mask);
          entities.setSubsystem(targetId, 'states', {
            raw: decoded.raw.toString(),
            bits: decoded.bits,
            names: decoded.names,
          });
        }
        if (targetId === player.lookAtId || targetId === player.intendedId) {
          refreshTargetModels();
        }
        changed = true;
        break;
      }
      case 'BuffUpdate': {
        if (msg.clear) {
          buffDisplay.clear();
          const decoded = decodeStateBitmask(player.stateMask);
          buffDisplay.syncStates(decoded.names, { now: t });
        } else if (msg.removeId) {
          buffDisplay.remove(msg.removeId);
        } else if (msg.buff && typeof msg.buff === 'object') {
          buffDisplay.upsert(msg.buff, { now: t });
        } else {
          return { ok: false, reason: 'invalidBuff' };
        }
        changed = true;
        break;
      }
      case 'GroupUpdate': {
        if (msg.reset) {
          groupModel = new GroupPartyModel({ clock: clockFn });
        }
        if (Array.isArray(msg.members)) {
          groupModel = new GroupPartyModel({ clock: clockFn });
          for (const member of msg.members) {
            if (!member || typeof member !== 'object') continue;
            const key = toSafeTargetKey(normalizeId(member.key ?? member.id) ?? String(member.key ?? ''));
            if (!key) continue;
            groupModel.addMember({
              key,
              name: typeof member.name === 'string' ? member.name : key,
              level: Number.isInteger(member.level) ? member.level : 1,
              profession: typeof member.profession === 'string' ? member.profession : '',
              online: member.online !== false,
            });
          }
        }
        if (typeof msg.leaderKey === 'string') {
          groupModel.setLeader(msg.leaderKey);
        }
        if (typeof msg.lootRule === 'string') {
          groupModel.setLootRule(msg.lootRule, { masterLooterKey: msg.masterLooterKey });
        }
        changed = true;
        break;
      }
      case 'ToolbarSetSlot': {
        const pane = Number.isInteger(msg.pane) ? msg.pane : toolbar.getCurrentPane();
        const res = toolbar.setSlot(pane, msg.slot, msg.binding);
        if (!res.ok) return { ok: false, reason: res.code };
        changed = true;
        break;
      }
      case 'CooldownUpdate': {
        if (msg.currentMs !== undefined && msg.maxMs !== undefined) {
          if (!cooldowns.setProgress(msg.group, msg.currentMs, msg.maxMs, { now: t })) {
            return { ok: false, reason: 'invalidCooldown' };
          }
        } else if (!cooldowns.start(msg.group, msg.durationMs ?? 0, { now: t, globalDurationMs: msg.globalDurationMs })) {
          return { ok: false, reason: 'invalidCooldown' };
        }
        changed = true;
        break;
      }
      case 'EntityUpsert': {
        const id = normalizeId(msg.id);
        if (!id) return { ok: false, reason: 'invalidEntityId' };
        ensureEntity(id, {
          template: typeof msg.template === 'string' ? msg.template : '',
          position: msg.position ?? null,
          yaw: toFiniteNumber(msg.yaw, 0),
          cell: msg.cell ?? '0',
        });
        if (msg.position) {
          entities.applyMotion(id, {
            position: msg.position,
            yaw: toFiniteNumber(msg.yaw, 0),
            cell: msg.cell ?? '0',
            at: t,
          });
        }
        if (msg.name || Number.isInteger(msg.level) || msg.kind || typeof msg.invulnerable === 'boolean') {
          entities.setSubsystem(id, 'details', {
            ...(msg.name ? { name: String(msg.name) } : {}),
            ...(Number.isInteger(msg.level) ? { level: msg.level } : {}),
            ...(msg.kind ? { kind: String(msg.kind) } : {}),
            ...(typeof msg.invulnerable === 'boolean' ? { invulnerable: msg.invulnerable } : {}),
          }, { merge: true });
        }
        if (id === player.lookAtId || id === player.intendedId) refreshTargetModels();
        changed = true;
        break;
      }
      case 'ViewerUpdate': {
        if (Number.isFinite(msg.x)) player.position.x = msg.x;
        if (Number.isFinite(msg.y)) player.position.y = msg.y;
        if (Number.isFinite(msg.z)) player.position.z = msg.z;
        if (Number.isFinite(msg.yaw)) player.yaw = msg.yaw;
        if (msg.cell !== undefined) player.cell = normalizeId(msg.cell) ?? '0';
        entities.applyMotion(player.id, {
          position: player.position,
          yaw: player.yaw,
          cell: player.cell,
          at: t,
        });
        if (player.lookAtId || player.intendedId) refreshTargetModels();
        changed = true;
        break;
      }
      default:
        return { ok: false, reason: 'unhandledMessage', type };
    }

    if (changed) emit();
    return { ok: true, type };
  }

  function applyPacket(bytes) {
    const buf = toUint8View(bytes);
    if (!buf || buf.byteLength < 6) {
      return { ok: false, reason: 'invalidPacket' };
    }
    try {
      const r = new Reader(buf);
      const memberCount = r.u16();
      const cmd = r.u32();

      if (cmd === OPCODE_OBJ_CONTROLLER) {
        if (memberCount !== 5 || buf.byteLength < OBJ_CONTROLLER_HEADER_BYTES) {
          return { ok: false, reason: 'invalidControllerEnvelope' };
        }
        r.u32(); // flags
        const code = r.int();
        const target = r.id();
        const value = r.float();
        const payloadBytes = buf.subarray(OBJ_CONTROLLER_HEADER_BYTES);
        if (code === HUD_CONTROLLER_MESSAGE_IDS.CM_commPlayer || code === HUD_CONTROLLER_MESSAGE_IDS.CM_commandTimer) {
          const decoded = parseHudControllerMessage(code, payloadBytes);
          if (!decoded) return { ok: false, reason: 'unsupportedControllerMessage' };
          return applyMessage({ ...decoded, target, value });
        }
        const parsed = parseParityControllerPayload(code, payloadBytes);
        if (!parsed) return { ok: false, reason: 'unsupportedControllerMessage' };
        if (code === 305) {
          return applyMessage({ type: 'CM_posture', target, value, payload: parsed.payload ?? parsed });
        }
        return { ok: false, reason: 'unhandledControllerMessage', code };
      }

      if (cmd === OPCODE_BASELINES || cmd === OPCODE_DELTAS) {
        const parsed = parseParityObjectMessage(buf);
        if (!parsed) return { ok: false, reason: 'unsupportedObjectMessage' };
        return applyMessage(parsed);
      }

      const hudMsg = parseHudMessage(buf);
      if (hudMsg) return applyMessage(hudMsg);

      const parityMsg = parseParityMessage(buf);
      if (parityMsg) return applyMessage(parityMsg);

      return { ok: false, reason: 'unknownOpcode' };
    } catch {
      return { ok: false, reason: 'protocolError' };
    }
  }

  function setTarget(id, targetOpts = {}) {
    const mode = targetOpts && typeof targetOpts === 'object' && targetOpts.mode
      ? targetOpts.mode
      : 'both';
    const normalized = normalizeId(id);
    if (mode === 'lookAt' || mode === 'both') player.lookAtId = normalized;
    if (mode === 'intended' || mode === 'both') player.intendedId = normalized;
    refreshTargetModels();
    emit();
    const targetSnap = targetModel.getSnapshot();
    return mode === 'lookAt' ? targetSnap.lookAt : targetSnap.intended;
  }

  function triggerToolbarSlot(slot, triggerOpts = {}) {
    const t = triggerOpts && Number.isFinite(triggerOpts.now) ? triggerOpts.now : nowMs();
    const pane = triggerOpts && Number.isInteger(triggerOpts.pane)
      ? triggerOpts.pane
      : toolbar.getCurrentPane();
    const binding = toolbar.getSlot(pane, slot);
    if (!binding) {
      return { ok: false, reason: 'emptySlot', pane, slot };
    }
    const cooldown = toolbar.getSlotCooldown(pane, slot, { now: t });
    if (!cooldown.ready) {
      return { ok: false, reason: 'cooldown', pane, slot, cooldown };
    }
    const targetId = player.intendedId ?? player.lookAtId ?? null;
    const command = binding.kind === 'action'
      ? binding.actionId
      : binding.kind === 'macro'
        ? binding.text
        : `/use ${binding.itemKey}`;
    const event = Object.freeze({
      pane,
      slot,
      kind: binding.kind,
      binding,
      command,
      targetId,
      timestampMs: t,
    });
    lastTriggered = event;
    if (onCommand) onCommand(event);
    emit();
    return { ok: true, pane, slot, binding, command, targetId, event };
  }

  function getRadarSnapshot(lookAtKey, intendedKey) {
    const inCell = entities.queryInCell(player.cell, { limit: 256 });
    const projectedInput = [];
    for (const ent of inCell) {
      if (ent.id === player.id || !ent.position) continue;
      const details = ent.subsystems?.details ?? {};
      const isWp = Boolean(ent.subsystems?.waypoint);
      projectedInput.push({
        key: toSafeTargetKey(ent.id) ?? ent.id,
        label: typeof details.name === 'string' && details.name ? details.name : ent.id,
        template: ent.template,
        kind: isWp ? 'waypoint' : (typeof details.kind === 'string' ? details.kind : undefined),
        x: ent.position.x,
        y: ent.position.y,
        z: ent.position.z,
        isWaypoint: isWp,
      });
    }
    const blips = radar.projectAll(
      {
        x: player.position.x,
        y: player.position.y,
        z: player.position.z,
        yaw: player.yaw,
      },
      projectedInput,
      { lookAtKey, intendedKey },
    );
    return Object.freeze({
      range: radar.getRange(),
      orientation: radar.getOrientation(),
      viewer: Object.freeze({ ...player.position, yaw: player.yaw, cell: player.cell }),
      blips,
    });
  }

  function getSnapshot(snapOpts = {}) {
    const t = snapOpts && Number.isFinite(snapOpts.now) ? snapOpts.now : nowMs();
    const stateDecoded = decodeStateBitmask(player.stateMask);
    const activeSet = new Set(stateDecoded.bits);
    const badges = Object.freeze(
      ALL_STATE_BADGES.map((badge) =>
        Object.freeze({
          bit: badge.bit,
          name: badge.name,
          enumName: badge.enumName,
          active: activeSet.has(badge.bit),
        }),
      ),
    );
    const pvpDecoded = safeDecodePvp(player.pvpFlags);
    const targetSnap = targetModel.getSnapshot();
    const lookAtBuilt = player.lookAtId ? buildTargetView(player.lookAtId) : null;
    const intendedBuilt = player.intendedId ? buildTargetView(player.intendedId) : null;
    const groupSnap = groupModel.getSnapshot({ now: t });
    const pane = toolbar.getCurrentPane();
    const slots = toolbar.getPaneSnapshot(pane, { now: t });
    const buffs = buffDisplay.getDisplay({ now: t });
    const postureName = getPostureName(player.posture) ?? 'upright';

    return Object.freeze({
      player: Object.freeze({
        id: player.id,
        name: player.name,
        level: player.level,
        posture: player.posture,
        postureName,
        inCombat: player.inCombat,
        factionId: player.factionId,
        pvp: pvpDecoded,
        position: Object.freeze({ ...player.position }),
        groupId: player.groupId,
      }),
      ham: extractPoolArraysFromHamState(player.ham),
      states: Object.freeze({
        raw: stateDecoded.raw.toString(),
        bits: Object.freeze([...stateDecoded.bits]),
        names: Object.freeze([...stateDecoded.names]),
        activeCount: stateDecoded.bits.length,
        hasUnknownBits: stateDecoded.hasUnknownBits,
        unknownMask: stateDecoded.unknownMask.toString(),
        badges,
      }),
      posture: Object.freeze({
        id: player.posture,
        name: postureName,
        all: ALL_POSTURES,
      }),
      target: Object.freeze({
        ...targetSnap,
        lookAtCon: lookAtBuilt?.con ?? null,
        intendedCon: intendedBuilt?.con ?? null,
        lookAtPvp: lookAtBuilt?.pvp ?? null,
        intendedPvp: intendedBuilt?.pvp ?? null,
      }),
      buffs,
      toolbar: Object.freeze({
        pane,
        paneCount: toolbar.paneCount,
        slotsPerPane: toolbar.slotsPerPane,
        slots,
      }),
      group: Object.freeze({
        ...groupSnap,
        size: groupSnap.members.length,
        maxSize: DEFAULT_MAX_GROUP_SIZE,
      }),
      radar: getRadarSnapshot(targetSnap.lookAt?.key ?? null, targetSnap.intended?.key ?? null),
      notifications: Object.freeze([...notifications]),
      comms: Object.freeze([...comms]),
      console: Object.freeze([...consoleLines]),
      parameters: Object.freeze({ ...parameters }),
      lastTriggered,
      timestampMs: t,
    });
  }

  function emit() {
    if (listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of [...listeners]) {
      fn(snap);
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    listeners.add(fn);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(fn);
    };
  }

  function reset() {
    entities.clear();
    cooldowns = new HudCooldownTracker({ clock: clockFn });
    buffDisplay = new BuffDisplayModel({ clock: clockFn });
    toolbar = new ToolbarSlotModel({ paneCount, slotsPerPane, cooldowns });
    radar = new GroundRadarModel({
      range: options.radarRange,
      orientation: options.radarOrientation,
    });
    targetModel = new CombatTargetModel({
      secondaryTargetMode: options.secondaryTargetMode ?? 'lookAt',
    });
    groupModel = new GroupPartyModel({ clock: clockFn });
    player = makeDefaultPlayer(options);
    buffsVectorMap = null;
    groupMembersVec = null;
    notifications = [];
    comms = [];
    consoleLines = [];
    parameters = { weatherUpdateInterval: 0, entertainerCaptchaPercent: 40 };
    lastTriggered = null;
    seedInitialState();
    emit();
  }

  return {
    applyPacket,
    applyMessage,
    triggerToolbarSlot,
    setTarget,
    getSnapshot,
    subscribe,
    reset,
  };
}
