// Real live Tier-3 Combat runtime wired to actual SWG parity codecs and models.
// Pure ESM, zero DOM / Node-only dependencies beyond lib/login.js.
import { opcode, Reader } from '../login.js';
import {
  parseParityMessage,
  parseParityControllerPayload,
} from './index.js';
import {
  COMBAT_MESSAGE_NAMES,
  CombatEffectTracker,
} from './combat-messages.js';
import {
  POSTURES,
  getPostureName,
  decodePvpFlags,
} from './combat-state-rules.js';
import {
  CommandQueueModel,
  CombatSpamLog,
  ClonedRespawnFlowModel,
} from './gameplay-workflows.js';
import {
  CM_CODES,
  CM_NAMES,
  OBJ_CONTROLLER_MESSAGE_OPCODE,
} from './controller-messages.js';
import { CONTROLLER_WAVE2_CODES } from './controller-wave2.js';
import { CONTROLLER_WAVE4_CODES } from './controller-wave4.js';
import { CONTROLLER_WAVE5_CODES } from './controller-wave5.js';

const OBJ_CONTROLLER_HEADER_BYTES = 26;
const COMBAT_EFFECT_TYPES = new Set(COMBAT_MESSAGE_NAMES);
const MAX_RING_DEFAULT = 64;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;

const CM_CLIENT_LOOK_AT_TARGET = CONTROLLER_WAVE5_CODES.CM_clientLookAtTarget ?? 294;
const CM_COMBAT_ACTION = CONTROLLER_WAVE4_CODES.CM_combatAction ?? 204;
const CM_COMBAT_DAMAGE = CONTROLLER_WAVE4_CODES.CM_combatDamage ?? 205;
const CM_OPPONENT_INFO = CONTROLLER_WAVE4_CODES.CM_opponentInfo ?? 227;
const CM_UI_PLAY_EFFECT = CONTROLLER_WAVE4_CODES.CM_uiPlayEffect ?? 1025;
const CM_SLOW_DOWN_EFFECT = CONTROLLER_WAVE4_CODES.CM_slowDownEffect ?? 1093;
const CM_SHOW_COMBAT_TEXT = CONTROLLER_WAVE2_CODES.CM_showCombatText ?? 1114;

function sanitizeText(value, maxLen = 256) {
  if (typeof value !== 'string') return '';
  return value.toWellFormed().replace(CONTROL_CHAR_RE, '').slice(0, maxLen);
}

function normalizeId(value, allowZero = false) {
  if (value === null || value === undefined || value === '' || value === 0 || value === 0n || value === '0') {
    return allowZero ? '0' : null;
  }
  if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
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

function clampInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clonePlain(value, depth = 0) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map((item) => clonePlain(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = clonePlain(v, depth + 1);
  }
  return out;
}

function normalizeStringId(sid) {
  if (!sid || typeof sid !== 'object') return { table: '', tableIndex: 0, text: '' };
  const text = typeof sid.text === 'string' && sid.text.length > 0
    ? sid.text
    : (typeof sid.name === 'string' ? sid.name : '');
  const tableIndex = Number.isInteger(sid.tableIndex)
    ? sid.tableIndex
    : (Number.isInteger(sid.index) ? sid.index : 0);
  return {
    table: typeof sid.table === 'string' ? sid.table : '',
    tableIndex,
    text,
  };
}

function normalizeCombatTextMsg(msg) {
  return {
    ...msg,
    outputTextId: normalizeStringId(msg.outputTextId),
    outputTextOOB: typeof msg.outputTextOOB === 'string' ? msg.outputTextOOB : '',
  };
}

function toUint8View(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    if (bytes.buffer?.detached) return null;
    return bytes;
  } catch {
    return null;
  }
}

function extractSuiOptionsFromCommands(commands) {
  const options = [];
  let title = '';
  if (!Array.isArray(commands)) return { title, options };
  for (const cmd of commands) {
    if (!cmd || typeof cmd !== 'object') continue;
    const wide = Array.isArray(cmd.parametersWide) ? cmd.parametersWide : [];
    const narrow = Array.isArray(cmd.parametersNarrow) ? cmd.parametersNarrow : [];
    // SCT_setProperty = 3, SCT_addDataItem = 4
    if (cmd.type === 3) {
      const targetWidget = typeof narrow[0] === 'string' ? narrow[0] : '';
      const propName = typeof narrow[1] === 'string' ? narrow[1] : '';
      if (targetWidget.includes('lblTitle') && propName === 'Text' && typeof wide[0] === 'string') {
        title = sanitizeText(wide[0], 128);
      } else if (propName === 'LocalText' && targetWidget.toLowerCase().includes('list') && typeof wide[0] === 'string') {
        options.push(sanitizeText(wide[0], 128));
      }
    } else if (cmd.type === 4) {
      const text = typeof wide[0] === 'string'
        ? wide[0]
        : (typeof narrow[1] === 'string' ? narrow[1] : '');
      if (text) options.push(sanitizeText(text, 128));
    }
  }
  return { title, options };
}

function classifyRespawnSuiKind(pageData, title, currentState) {
  const pageName = typeof pageData?.pageName === 'string' ? pageData.pageName.toLowerCase() : '';
  const lowerTitle = title.toLowerCase();
  if (pageData?.kind === 'clone' || pageData?.kind === 'insurance') return pageData.kind;
  if (lowerTitle.includes('insur') || pageName.includes('insur')) return 'insurance';
  if (lowerTitle.includes('clone') || pageName.includes('clone')) return 'clone';
  if (currentState === 'dead') return 'clone';
  if (currentState === 'choosingInsurance') return 'insurance';
  return null;
}

function decodeObjControllerPacket(view) {
  if (view.byteLength < OBJ_CONTROLLER_HEADER_BYTES) return null;
  const r = new Reader(view);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== 5 || cmd !== OBJ_CONTROLLER_MESSAGE_OPCODE) return null;
  const flags = r.u32();
  const code = r.int();
  const target = r.id();
  const value = r.float();
  const body = view.subarray(OBJ_CONTROLLER_HEADER_BYTES);
  let payload = null;
  let decoded = false;
  try {
    const parsed = parseParityControllerPayload(code, body);
    if (parsed && typeof parsed === 'object') {
      if (Object.hasOwn(parsed, 'decoded') && Object.hasOwn(parsed, 'payload')) {
        decoded = Boolean(parsed.decoded);
        payload = parsed.payload;
      } else {
        decoded = true;
        payload = parsed;
      }
    }
  } catch {
    decoded = false;
    payload = null;
  }
  return {
    type: 'ObjControllerMessage',
    flags,
    code,
    name: Object.hasOwn(CM_NAMES, code) ? CM_NAMES[code] : null,
    target,
    value,
    decoded,
    payload,
  };
}

function readCooldownConfig(optsCooldowns) {
  const map = new Map();
  if (!optsCooldowns || typeof optsCooldowns !== 'object') return map;
  if (optsCooldowns instanceof Map) {
    for (const [k, v] of optsCooldowns) {
      if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        map.set(k, v);
      }
    }
  } else {
    for (const [k, v] of Object.entries(optsCooldowns)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        map.set(k, v);
      }
    }
  }
  return map;
}

export function createCombatRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const playerId = normalizeId(options.playerId, true) ?? '0';
  const skillTemplate = typeof options.skillTemplate === 'string' ? sanitizeText(options.skillTemplate, 64) : '';
  const maxQueueDepth = clampInt(options.maxQueueDepth, 16, 1, 64);
  const maxSpamEntries = clampInt(options.maxSpamEntries, 200, 8, 2048);
  const maxProjectiles = clampInt(options.maxProjectiles, 256, 1, 4096);
  const maxEffects = clampInt(options.maxEffects, 512, 1, 4096);
  const maxSlowDowns = clampInt(options.maxSlowDowns, 64, 1, 1024);
  const maxActions = clampInt(options.maxActions, MAX_RING_DEFAULT, 4, 512);
  const maxFlyTexts = clampInt(options.maxFlyTexts, MAX_RING_DEFAULT, 4, 512);
  const maxTransitions = clampInt(options.maxTransitions, 32, 4, 128);
  const defaultCooldownMs = typeof options.defaultCooldownMs === 'number' && Number.isFinite(options.defaultCooldownMs) && options.defaultCooldownMs > 0
    ? options.defaultCooldownMs
    : 0;
  const configuredCooldowns = readCooldownConfig(options.cooldowns);
  const initialNowMs = typeof options.initialNowMs === 'number' && Number.isFinite(options.initialNowMs)
    ? options.initialNowMs
    : 0;
  const clockFn = typeof options.now === 'function' ? options.now : null;

  let commandQueue;
  let combatSpam;
  let effectTracker;
  let respawnFlow;
  let nowMs = initialNowMs;
  let targetId = '0';
  let targetVitals = null;
  let playerPosture = POSTURES.Upright;
  let pvpStatus = null;
  let flyTexts = [];
  let actions = [];
  let nextFlyId = 1;
  let nextActionId = 1;
  let commandCooldowns = new Map(); // key -> { key, command, group, endMs, durationMs, sequenceId }
  const maxHashCommands = 256;
  const maxSeqCommands = Math.max(maxQueueDepth * 2, 64);
  let seqToCommand = new Map(); // sequenceId -> commandName
  let hashToCommand = new Map(); // uint32 crc -> commandName
  const listeners = new Set();

  function setBoundedMap(map, key, value, maxSize) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      map.delete(map.keys().next().value);
    }
  }

  function pruneSeqToCommand() {
    if (seqToCommand.size <= maxSeqCommands) return;
    const qSnap = commandQueue.getSnapshot();
    const keepSeqs = new Set();
    for (const entry of qSnap.entries) keepSeqs.add(entry.sequenceId);
    for (const cd of qSnap.cooldowns) {
      if (cd.lastSequenceId !== null && cd.lastSequenceId !== undefined) {
        keepSeqs.add(cd.lastSequenceId);
      }
    }
    for (const seq of seqToCommand.keys()) {
      if (!keepSeqs.has(seq)) seqToCommand.delete(seq);
    }
    while (seqToCommand.size > maxSeqCommands) {
      seqToCommand.delete(seqToCommand.keys().next().value);
    }
  }

  function currentNowMs() {
    if (clockFn) {
      const value = clockFn();
      if (typeof value === 'number' && Number.isFinite(value)) {
        nowMs = value;
      }
    }
    return nowMs;
  }

  function initState() {
    commandQueue = new CommandQueueModel({ maxQueueDepth });
    combatSpam = new CombatSpamLog({ playerId, maxEntries: maxSpamEntries });
    if (skillTemplate) combatSpam.setKillMeter(0, skillTemplate);
    effectTracker = new CombatEffectTracker({ maxProjectiles, maxEffects, maxSlowDowns });
    respawnFlow = new ClonedRespawnFlowModel({ maxTransitions });
    nowMs = initialNowMs;
    targetId = normalizeId(options.targetId, true) ?? '0';
    targetVitals = null;
    playerPosture = POSTURES.Upright;
    pvpStatus = null;
    flyTexts = [];
    actions = [];
    nextFlyId = 1;
    nextActionId = 1;
    commandCooldowns = new Map();
    seqToCommand = new Map();
    hashToCommand = new Map();
  }

  initState();

  function pushFlyText(kind, normalized, tSec) {
    const text = sanitizeText(
      normalized.outputTextOOB || normalized.outputTextId?.text || '',
      256,
    );
    flyTexts.push({
      id: nextFlyId++,
      kind,
      time: tSec,
      attackerId: normalizeId(normalized.attackerId ?? normalized.emitterId, true) ?? '0',
      defenderId: normalizeId(normalized.defenderId, true) ?? '0',
      scale: finiteNumber(normalized.scale, 1),
      color: {
        r: Math.max(0, Math.min(255, Math.floor(finiteNumber(normalized.r, 255)))),
        g: Math.max(0, Math.min(255, Math.floor(finiteNumber(normalized.g, 255)))),
        b: Math.max(0, Math.min(255, Math.floor(finiteNumber(normalized.b, 255)))),
      },
      flags: Number.isInteger(normalized.flags) ? normalized.flags >>> 0 : 0,
      text,
    });
    if (flyTexts.length > maxFlyTexts) flyTexts.shift();
  }

  function pushAction(entry) {
    actions.push({ id: nextActionId++, ...entry });
    if (actions.length > maxActions) actions.shift();
  }

  function setCommandCooldown(key, command, group, durationMs, sequenceId, tMs) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    commandCooldowns.set(key, {
      key,
      command: sanitizeText(command, 64),
      group: Number.isInteger(group) ? group : -1,
      endMs: tMs + durationMs,
      durationMs,
      sequenceId: Number.isInteger(sequenceId) ? sequenceId : null,
    });
  }

  function pruneCommandCooldowns(tMs) {
    let expired = 0;
    for (const [key, entry] of commandCooldowns) {
      if (entry.endMs <= tMs) {
        commandCooldowns.delete(key);
        expired += 1;
      }
    }
    return expired;
  }

  function clearCooldownsBySequence(seq) {
    let cleared = 0;
    for (const [key, entry] of commandCooldowns) {
      if (entry.sequenceId === seq) {
        commandCooldowns.delete(key);
        cleared += 1;
      }
    }
    return cleared;
  }

  function buildCooldownSnapshot(tMs) {
    const tSec = tMs / 1000;
    pruneCommandCooldowns(tMs);
    const qSnap = commandQueue.snapshot(tSec);
    const items = [];
    const coveredGroups = new Set();
    for (const entry of commandCooldowns.values()) {
      const remainingMs = Math.max(0, entry.endMs - tMs);
      if (remainingMs <= 0) continue;
      if (entry.group >= 0) coveredGroups.add(entry.group);
      items.push({
        key: entry.key,
        command: entry.command,
        group: entry.group,
        remainingMs,
        durationMs: entry.durationMs,
        ratio: entry.durationMs > 0 ? Math.min(1, remainingMs / entry.durationMs) : 0,
        sequenceId: entry.sequenceId,
      });
    }
    for (const cd of qSnap.cooldowns) {
      if (coveredGroups.has(cd.group)) continue;
      const remainingMs = Math.max(0, cd.remaining * 1000);
      const durationMs = Math.max(remainingMs, (cd.maxTime ?? 0) * 1000);
      items.push({
        key: `group:${cd.group}`,
        command: seqToCommand.get(cd.lastSequenceId) ?? `group:${cd.group}`,
        group: cd.group,
        remainingMs,
        durationMs,
        ratio: durationMs > 0 ? Math.min(1, remainingMs / durationMs) : 0,
        sequenceId: cd.lastSequenceId ?? null,
      });
    }
    return { items, qSnap };
  }

  function getSnapshot() {
    const tMs = currentNowMs();
    const tSec = tMs / 1000;
    const { items: cooldowns, qSnap } = buildCooldownSnapshot(tMs);
    const effSnap = effectTracker.getSnapshot();
    const respSnap = respawnFlow.snapshot();
    return deepFreeze({
      playerId,
      targetId,
      nowMs: tMs,
      posture: {
        code: playerPosture,
        name: getPostureName(playerPosture) ?? 'unknown',
      },
      pvpStatus: pvpStatus ? { ...pvpStatus } : null,
      targetVitals: targetVitals ? { ...targetVitals } : null,
      queue: {
        size: qSnap.size,
        maxQueueDepth: qSnap.maxQueueDepth,
        isFull: qSnap.isFull,
        entries: qSnap.entries,
        primaryExecuting: qSnap.primaryExecuting,
        secondaryExecuting: qSnap.secondaryExecuting,
        lastRemoved: qSnap.lastRemoved,
      },
      cooldowns,
      spam: combatSpam.entries(),
      flyTexts: flyTexts.map((f) => ({ ...f, color: { ...f.color } })),
      actions: actions.map((a) => clonePlain(a)),
      dps: combatSpam.getDps(tSec),
      killMeter: combatSpam.getKillMeter(),
      effects: effSnap,
      respawn: respSnap,
    });
  }

  function notify() {
    if (listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of [...listeners]) {
      fn(snap);
    }
  }

  function applyPostureUpdate(postureCode, target, tSec) {
    if (!Number.isInteger(postureCode)) return false;
    const normTarget = normalizeId(target, true) ?? '0';
    const appliesToPlayer = playerId === '0' || normTarget === '0' || normTarget === playerId;
    if (!appliesToPlayer) return false;
    playerPosture = postureCode;
    if (postureCode === POSTURES.Incapacitated) {
      respawnFlow.updateIncap({ isIncapacitated: true, now: tSec });
    } else if (postureCode === POSTURES.Dead) {
      respawnFlow.enterDead({ now: tSec });
    } else if (postureCode === POSTURES.Upright) {
      const state = respawnFlow.snapshot().state;
      if (state === 'awaitingRespawn') {
        respawnFlow.acknowledgeRespawn({ now: tSec });
      } else if (state === 'incapacitated' || state === 'deathBlow') {
        respawnFlow.updateIncap({ isIncapacitated: false, isPerformingDeathBlow: false, now: tSec });
      }
    }
    return true;
  }

  function handleControllerMessage(msg, tMs, tSec) {
    const code = Number.isInteger(msg.code)
      ? msg.code
      : (typeof msg.type === 'string' && Object.hasOwn(CM_CODES, msg.type) ? CM_CODES[msg.type] : null);
    if (code === null) return false;
    const payload = msg.payload !== undefined ? msg.payload : msg;

    switch (code) {
      case CM_CLIENT_LOOK_AT_TARGET:
      case CM_CODES.CM_setCombatTarget:
      case CM_CODES.CM_setIntendedTarget: {
        const nextTarget = normalizeId(payload?.id ?? payload?.targetId ?? msg.target, true);
        if (nextTarget !== null) {
          targetId = nextTarget;
          if (targetVitals && targetVitals.opponentId !== targetId) {
            targetVitals = null;
          }
          return true;
        }
        return false;
      }
      case CM_CODES.CM_removeCombatTarget:
      case CM_CODES.CM_untargetOnly: {
        targetId = '0';
        targetVitals = null;
        return true;
      }
      case CM_CODES.CM_commandQueueEnqueue: {
        if (!payload || typeof payload !== 'object') return false;
        const hash = Number.isInteger(payload.commandHash) ? payload.commandHash >>> 0 : 0;
        const commandName = typeof payload.commandName === 'string' && payload.commandName
          ? payload.commandName
          : (hashToCommand.get(hash) ?? `0x${hash.toString(16)}`);
        const res = commandQueue.enqueue({
          sequenceId: payload.sequenceId,
          commandName,
          commandHash: hash,
          targetId: payload.targetId ?? '0',
          params: typeof payload.params === 'string' ? payload.params : '',
          now: tSec,
        });
        if (res.ok) {
          setBoundedMap(seqToCommand, res.sequenceId, commandName, maxSeqCommands);
          if (hash) setBoundedMap(hashToCommand, hash, commandName, maxHashCommands);
          pruneSeqToCommand();
          return true;
        }
        return false;
      }
      case CM_CODES.CM_commandQueueRemove: {
        if (!payload || typeof payload !== 'object') return false;
        const rem = commandQueue.remove({
          sequenceId: payload.sequenceId,
          waitTime: payload.waitTime,
          status: payload.status,
          statusDetail: payload.statusDetail,
          now: tSec,
        });
        if (rem.removed) {
          seqToCommand.delete(rem.sequenceId);
          const cleared = (rem.failed || rem.cooldownReset) ? clearCooldownsBySequence(rem.sequenceId) : 0;
          if (cleared > 0) rem.cooldownReset = true;
          return true;
        }
        return false;
      }
      case CM_CODES.CM_commandTimer: {
        if (!payload || typeof payload !== 'object') return false;
        const seqId = Number.isInteger(payload.sequenceId) ? payload.sequenceId : null;
        const crc = Number.isInteger(payload.commandNameCrc) ? payload.commandNameCrc >>> 0 : 0;
        const cmdName = (seqId !== null ? seqToCommand.get(seqId) : undefined)
          ?? hashToCommand.get(crc)
          ?? (crc ? `0x${crc.toString(16)}` : `group:${payload.cooldownGroup}`);
        commandQueue.applyCommandTimer({
          sequenceId: seqId,
          cooldownGroup: payload.cooldownGroup,
          cooldownGroup2: payload.cooldownGroup2,
          times: payload.times,
          now: tSec,
        });
        let changed = false;
        if (payload.times?.cooldown && Number.isFinite(payload.times.cooldown.current) && payload.times.cooldown.current > 0) {
          const curMs = payload.times.cooldown.current * 1000;
          const maxMs = Math.max(curMs, finiteNumber(payload.times.cooldown.max, 0) * 1000);
          const group = Number.isInteger(payload.cooldownGroup) ? payload.cooldownGroup : -1;
          setCommandCooldown(cmdName, cmdName, group, curMs, seqId, tMs);
          if (maxMs > curMs) {
            const entry = commandCooldowns.get(cmdName);
            if (entry) entry.durationMs = maxMs;
          }
          changed = true;
        }
        if (payload.times?.cooldown2 && Number.isFinite(payload.times.cooldown2.current) && payload.times.cooldown2.current > 0) {
          const curMs = payload.times.cooldown2.current * 1000;
          const maxMs = Math.max(curMs, finiteNumber(payload.times.cooldown2.max, 0) * 1000);
          const group2 = Number.isInteger(payload.cooldownGroup2) ? payload.cooldownGroup2 : -1;
          const key2 = `${cmdName}#2`;
          setCommandCooldown(key2, cmdName, group2, curMs, seqId, tMs);
          if (maxMs > curMs) {
            const entry = commandCooldowns.get(key2);
            if (entry) entry.durationMs = maxMs;
          }
          changed = true;
        }
        return changed || seqId !== null;
      }
      case CM_COMBAT_ACTION: {
        if (!payload || typeof payload !== 'object') return false;
        pushAction({
          kind: 'combatAction',
          time: tSec,
          actionId: payload.actionId ?? 0,
          attacker: clonePlain(payload.attacker ?? null),
          defenders: clonePlain(payload.defenders ?? []),
        });
        return true;
      }
      case CM_COMBAT_DAMAGE: {
        if (!payload || typeof payload !== 'object') return false;
        pushAction({
          kind: 'combatDamage',
          time: tSec,
          actionId: payload.actionId ?? 0,
          defenderId: normalizeId(payload.defenderId, true) ?? '0',
          attributes: clonePlain(payload.attributes ?? []),
        });
        return true;
      }
      case CM_OPPONENT_INFO: {
        if (!payload || typeof payload !== 'object') return false;
        const oppId = normalizeId(payload.opponentId, true) ?? '0';
        if (targetId !== '0' && oppId !== targetId) return false;
        targetVitals = {
          opponentId: oppId,
          health: finiteNumber(payload.health, 0),
          action: finiteNumber(payload.action, 0),
          mind: finiteNumber(payload.mind, 0),
        };
        return true;
      }
      case CM_CODES.CM_combatSpam: {
        if (!payload || typeof payload !== 'object') return false;
        return Boolean(combatSpam.recordCombatSpam(payload, tSec));
      }
      case CM_SHOW_COMBAT_TEXT: {
        if (!payload || typeof payload !== 'object') return false;
        const normalized = normalizeCombatTextMsg(payload);
        combatSpam.recordCombatText(normalized, tSec);
        pushFlyText('combatText', normalized, tSec);
        return true;
      }
      case CM_CODES.CM_showFlyText: {
        if (!payload || typeof payload !== 'object') return false;
        const normalized = normalizeCombatTextMsg(payload);
        combatSpam.recordFlyText(normalized, tSec);
        pushFlyText('flyText', normalized, tSec);
        return true;
      }
      case CM_UI_PLAY_EFFECT: {
        if (!payload || typeof payload !== 'object') return false;
        const effectName = sanitizeText(payload.value ?? payload.effectName ?? '', 256);
        const objectId = normalizeId(payload.objectId ?? msg.target, true) ?? '0';
        if (!effectName) return false;
        return effectTracker.apply({
          type: 'PlayClientEffectObjectMessage',
          effectName,
          hardpoint: '',
          objectId,
          label: effectName,
        }).applied;
      }
      case CM_SLOW_DOWN_EFFECT: {
        if (!payload || typeof payload !== 'object') return false;
        return effectTracker.apply({
          type: 'SlowDownEffectMessage',
          source: normalizeId(msg.target ?? payload.source, true) ?? '0',
          target: normalizeId(payload.targetId ?? payload.target, true) ?? '0',
          coneLength: finiteNumber(payload.coneLength, 0),
          coneAngle: finiteNumber(payload.coneAngle, 0),
          slopeAngle: finiteNumber(payload.slopeAngle, 0),
          expireTime: Number.isInteger(payload.expireTime) ? payload.expireTime >>> 0 : 0,
        }).applied;
      }
      case CM_CODES.CM_setPosture: {
        if (!payload || typeof payload !== 'object') return false;
        return applyPostureUpdate(payload.posture, msg.target ?? payload.target, tSec);
      }
      case CM_CODES.CM_setIncapacitated: {
        const normTarget = normalizeId(msg.target ?? payload?.target, true) ?? '0';
        if (playerId !== '0' && normTarget !== '0' && normTarget !== playerId) return false;
        const flag = payload?.isIncapacitated ?? (typeof msg.value === 'number' ? msg.value > 0 : true);
        const counter = payload?.counter ?? (typeof msg.value === 'number' ? msg.value : 0);
        respawnFlow.updateIncap({ isIncapacitated: Boolean(flag), counter, now: tSec });
        return true;
      }
      case CM_CODES.CM_netDeath: {
        const normTarget = normalizeId(msg.target ?? payload?.target, true) ?? '0';
        if (playerId !== '0' && normTarget !== '0' && normTarget !== playerId) return false;
        const res = respawnFlow.enterDead({ now: tSec });
        if (res.ok) playerPosture = POSTURES.Dead;
        return res.ok;
      }
      case CM_CODES.CM_incrementKillMeter: {
        combatSpam.recordKill();
        return true;
      }
      default:
        return false;
    }
  }

  function applyMessage(msg) {
    if (!msg || typeof msg !== 'object') return { applied: false };
    const tMs = currentNowMs();
    const tSec = tMs / 1000;
    let applied = false;

    if (msg.type === 'ObjControllerMessage' || (typeof msg.type === 'string' && msg.type.startsWith('CM_'))) {
      applied = handleControllerMessage(msg, tMs, tSec);
    } else if (COMBAT_EFFECT_TYPES.has(msg.type)) {
      applied = effectTracker.apply(msg).applied;
    } else {
      switch (msg.type) {
        case 'UpdatePvpStatusMessage': {
          try {
            pvpStatus = {
              ...decodePvpFlags(msg.flags >>> 0),
              factionId: msg.factionId ?? 0,
              target: normalizeId(msg.target, true) ?? '0',
            };
            applied = true;
          } catch {
            applied = false;
          }
          break;
        }
        case 'UpdatePostureMessage': {
          applied = applyPostureUpdate(msg.posture, msg.target, tSec);
          break;
        }
        case 'SceneDestroyObject': {
          const id = normalizeId(msg.networkId, true);
          if (id && id === targetId) {
            targetId = '0';
            targetVitals = null;
            applied = true;
          }
          break;
        }
        case 'SuiCreatePageMessage':
        case 'SuiUpdatePageMessage': {
          const pageData = msg.pageData;
          if (!pageData || typeof pageData !== 'object') break;
          const { title, options: cmdOpts } = extractSuiOptionsFromCommands(pageData.commands);
          const suiOpts = Array.isArray(pageData.options) && pageData.options.length > 0
            ? pageData.options
            : cmdOpts;
          const respState = respawnFlow.snapshot().state;
          const kind = classifyRespawnSuiKind(pageData, title, respState);
          if (kind === 'clone' && suiOpts.length > 0) {
            const res = respawnFlow.presentCloneSui({
              pageId: pageData.pageId,
              options: suiOpts,
              hasInsuranceOption: Boolean(pageData.hasInsuranceOption ?? true),
              now: tSec,
            });
            applied = res.ok;
          } else if (kind === 'insurance' && suiOpts.length > 0) {
            const res = respawnFlow.presentInsuranceSui({
              pageId: pageData.pageId,
              options: suiOpts,
              now: tSec,
            });
            applied = res.ok;
          }
          break;
        }
        case 'SuiForceClosePage': {
          const resp = respawnFlow.snapshot();
          if (resp.suiPageId !== null && msg.clientPageId === resp.suiPageId) {
            applied = respawnFlow.cancelSui({ token: resp.suiToken, now: tSec }).ok;
          }
          break;
        }
        case 'incapUpdate': {
          respawnFlow.updateIncap({
            isIncapacitated: Boolean(msg.isIncapacitated),
            isPerformingDeathBlow: Boolean(msg.isPerformingDeathBlow),
            counter: finiteNumber(msg.counter, 0),
            deltaSec: finiteNumber(msg.deltaSec, 0),
            now: tSec,
          });
          applied = true;
          break;
        }
        case 'enterDead': {
          applied = respawnFlow.enterDead({ now: tSec }).ok;
          if (applied) playerPosture = POSTURES.Dead;
          break;
        }
        case 'cloneSui': {
          applied = respawnFlow.presentCloneSui({
            pageId: msg.pageId,
            options: msg.options ?? [],
            hasInsuranceOption: Boolean(msg.hasInsuranceOption),
            now: tSec,
          }).ok;
          break;
        }
        case 'insuranceSui': {
          applied = respawnFlow.presentInsuranceSui({
            pageId: msg.pageId,
            options: msg.options ?? [],
            now: tSec,
          }).ok;
          break;
        }
        case 'respawn':
        case 'acknowledgeRespawn': {
          applied = respawnFlow.acknowledgeRespawn({
            revived: Boolean(msg.revived),
            now: tSec,
          }).ok;
          if (applied) playerPosture = POSTURES.Upright;
          break;
        }
        case 'kill': {
          combatSpam.recordKill();
          applied = true;
          break;
        }
        case 'setSkillTemplate': {
          combatSpam.setKillMeter(combatSpam.getKillMeter().value, sanitizeText(msg.skillTemplate ?? '', 64));
          applied = true;
          break;
        }
        default:
          applied = false;
      }
    }

    if (applied) notify();
    return { applied, type: msg.type ?? null };
  }

  function applyPacket(bytes) {
    const view = toUint8View(bytes);
    if (!view || view.byteLength < 6) return { applied: false, reason: 'invalidPacket' };

    const r = new Reader(view);
    const members = r.u16();
    const cmd = r.u32();
    if (members === 5 && cmd === OBJ_CONTROLLER_MESSAGE_OPCODE) {
      const oc = decodeObjControllerPacket(view);
      if (!oc) return { applied: false, reason: 'invalidObjController' };
      return applyMessage(oc);
    }

    try {
      const parsed = parseParityMessage(view);
      if (!parsed) return { applied: false, reason: 'unsupported' };
      return applyMessage(parsed);
    } catch {
      return { applied: false, reason: 'decodeError' };
    }
  }

  function queueCommand(cmd, overrideTargetId) {
    const tMs = currentNowMs();
    const tSec = tMs / 1000;
    const isObj = cmd && typeof cmd === 'object';
    const commandName = sanitizeText(
      typeof cmd === 'string' ? cmd : (cmd?.commandName ?? cmd?.name ?? cmd?.command ?? ''),
      64,
    );
    if (!commandName) return { ok: false, reason: 'invalidCommand' };
    const commandHash = isObj && Number.isInteger(cmd.commandHash)
      ? cmd.commandHash >>> 0
      : (opcode(commandName) >>> 0);
    const effTarget = overrideTargetId !== undefined
      ? overrideTargetId
      : (isObj && cmd.targetId !== undefined ? cmd.targetId : targetId);
    const cooldownGroup = isObj && Number.isInteger(cmd.cooldownGroup) ? cmd.cooldownGroup : -1;
    const params = isObj && typeof cmd.params === 'string' ? cmd.params : '';
    const isPrimary = isObj && cmd.isPrimary !== undefined ? Boolean(cmd.isPrimary) : true;
    const sequenceId = isObj ? cmd.sequenceId : undefined;
    const cooldownMs = isObj && typeof cmd.cooldownMs === 'number' && Number.isFinite(cmd.cooldownMs) && cmd.cooldownMs > 0
      ? cmd.cooldownMs
      : (configuredCooldowns.get(commandName) ?? defaultCooldownMs);

    const res = commandQueue.enqueue({
      sequenceId,
      commandName,
      commandHash,
      targetId: effTarget,
      params,
      cooldownGroup,
      isPrimary,
      now: tSec,
    });
    if (!res.ok) return res;

    setBoundedMap(seqToCommand, res.sequenceId, commandName, maxSeqCommands);
    setBoundedMap(hashToCommand, commandHash, commandName, maxHashCommands);
    pruneSeqToCommand();

    if (cooldownMs > 0) {
      setCommandCooldown(commandName, commandName, cooldownGroup, cooldownMs, res.sequenceId, tMs);
      if (cooldownGroup >= 0) {
        const cdSec = cooldownMs / 1000;
        commandQueue.applyCommandTimer({
          sequenceId: res.sequenceId,
          cooldownGroup,
          times: { cooldown: { current: cdSec, max: cdSec } },
          now: tSec,
        });
      }
    }
    notify();
    return { ...res, cooldownMs };
  }

  function cancelCommand(seq) {
    const tSec = currentNowMs() / 1000;
    const res = commandQueue.cancelOne(seq, tSec);
    if (res.removed) {
      seqToCommand.delete(seq);
      const cleared = clearCooldownsBySequence(seq);
      if (cleared > 0) res.cooldownReset = true;
      notify();
    }
    return res;
  }

  function tickCooldowns(nextNowMs) {
    const prevMs = nowMs;
    const prevCooldownCount = commandCooldowns.size + commandQueue.snapshot(prevMs / 1000).cooldowns.length;
    const tMs = typeof nextNowMs === 'number' && Number.isFinite(nextNowMs) ? nextNowMs : currentNowMs();
    const dtSec = tMs > prevMs ? (tMs - prevMs) / 1000 : 0;
    nowMs = tMs;
    const tSec = tMs / 1000;

    commandQueue.tick(tSec);
    const expiredCooldowns = pruneCommandCooldowns(tMs);
    const expiredProjectiles = dtSec > 0 ? effectTracker.advance(dtSec) : 0;

    if (prevCooldownCount > 0 || expiredCooldowns > 0 || expiredProjectiles > 0 || tMs !== prevMs) {
      notify();
    }
    return {
      nowMs: tMs,
      expiredCooldowns,
      expiredProjectiles,
      activeCooldowns: commandCooldowns.size,
    };
  }

  function selectCloneOption(token, idx) {
    const tSec = currentNowMs() / 1000;
    const res = respawnFlow.selectCloneOption({ token, index: idx, now: tSec });
    if (res.ok) notify();
    return res;
  }

  function selectInsuranceOption(token, idx) {
    const tSec = currentNowMs() / 1000;
    const res = respawnFlow.selectInsuranceOption({ token, index: idx, now: tSec });
    if (res.ok) notify();
    return res;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  function reset() {
    initState();
    notify();
    return getSnapshot();
  }

  return {
    applyPacket,
    applyMessage,
    queueCommand,
    cancelCommand,
    tickCooldowns,
    selectCloneOption,
    selectInsuranceOption,
    getSnapshot,
    subscribe,
    reset,
  };
}
