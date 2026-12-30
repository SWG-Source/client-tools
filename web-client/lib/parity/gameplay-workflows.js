// Pure, bounded, security-hardened gameplay workflow state models for SWG parity.
// Zero-dependency browser/Node-safe ESM (no DOM or Node-only APIs).
// Ground truth references:
//   - CommandQueueModel: native ClientCommandQueue.cpp, Command.h
//   - CombatSpamLog: native CuiCombatManager.cpp, SwgCuiDpsMeter.cpp, SwgCuiKillMeter.cpp
//   - ContainerViewModel: native ClientOpenContainerMessage.cpp, CuiInventoryManager.cpp
//   - ConsentPermissionModel: native ConsentRequestMessage.cpp, PermissionListCreateMessage.cpp,
//     SwgCuiHudWindowManager.cpp, SwgCuiPermissionList.cpp
//   - NpcConversationModel: compatible with lib/dialogues.js event shapes
//   - ClonedRespawnFlowModel: native SwgCuiIncap.cpp + server-driven SUI clone/insurance flow

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;
const DANGEROUS_MARKUP_RE = /(?:https?:\/\/|javascript:|data:text\/|<\s*(?:script|iframe)\b)/i;

function sanitizeText(value, maxLen = 512) {
  if (typeof value !== 'string') return '';
  return value.toWellFormed().replace(CONTROL_CHAR_RE, '').slice(0, maxLen);
}

function isSafePromptText(value, maxLen = 1024) {
  return (
    typeof value === 'string' &&
    value.length <= maxLen &&
    value.isWellFormed() &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    !DANGEROUS_MARKUP_RE.test(value)
  );
}

function isValidId(value) {
  if (typeof value === 'string') return /^-?\d{1,20}$/.test(value) && value !== '0';
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value !== 0;
  return false;
}

function normalizeId(value, allowZero = false) {
  if (value === null || value === undefined || value === '' || value === '0' || value === 0 || value === 0n) {
    return allowZero ? '0' : null;
  }
  if (!isValidId(value)) return null;
  return String(value);
}

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asOptions(options) {
  return options && typeof options === 'object' && !Array.isArray(options) ? options : {};
}

function clampInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function safeLabel(value, maxLen = 128) {
  if (typeof value === 'string') return sanitizeText(value, maxLen);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return sanitizeText(String(value), maxLen);
  }
  return '';
}

// ---------------------------------------------------------------------------
// 1. CommandQueueModel (ClientCommandQueue.cpp / Command.h)

export const COMMAND_ERROR_CODE = Object.freeze({
  CEC_Success: 0,
  CEC_Locomotion: 1,
  CEC_Ability: 2,
  CEC_TargetType: 3,
  CEC_TargetRange: 4,
  CEC_StateMustNotHave: 5,
  CEC_StateMustHave: 6,
  CEC_GodLevel: 7,
  CEC_Cancelled: 8,
  CEC_Max: 9,
});

export const COMMAND_ERROR_MESSAGES = Object.freeze([
  '',
  'Your current posture or movement prevents that.',
  'You lack the required ability.',
  'That target is not valid.',
  'The target is too far away.',
  'Your current state prevents that.',
  'A required condition is missing.',
  'You do not have permission.',
  'The server cancelled the request.',
]);

export const COMMAND_QUEUE_CONSTANTS = Object.freeze({
  SEQUENCE_INCREMENT_AMOUNT: 32,
  SEQUENCE_NORMAL_BIT: 0x40000000,
  SEQUENCE_MASK: 0x3fffffff,
  MAX_QUEUED_COMMANDS: 16,
  MAX_WAIT_SECONDS: 60,
  MAX_PARAMS_LENGTH: 1024,
  MAX_SEEN_SEQUENCES: 256,
});

export class CommandQueueModel {
  #maxQueueDepth;
  #maxSeenSequences;
  #maxCooldowns;
  #nextSeq = 0;
  #entries = new Map();
  #cooldowns = new Map();
  #seen = new Set();
  #seenOrder = [];
  #primaryExecuteUntil = 0;
  #secondaryExecuteUntil = 0;
  #lastRemoved = null;

  constructor(options) {
    const {
      maxQueueDepth = COMMAND_QUEUE_CONSTANTS.MAX_QUEUED_COMMANDS,
      maxSeenSequences = COMMAND_QUEUE_CONSTANTS.MAX_SEEN_SEQUENCES,
      maxCooldowns = 256,
    } = asOptions(options);
    this.#maxQueueDepth = clampInt(maxQueueDepth, COMMAND_QUEUE_CONSTANTS.MAX_QUEUED_COMMANDS, 1, 64);
    this.#maxSeenSequences = clampInt(maxSeenSequences, COMMAND_QUEUE_CONSTANTS.MAX_SEEN_SEQUENCES, 16, 4096);
    this.#maxCooldowns = clampInt(maxCooldowns, 256, 16, 2048);
  }

  #setCooldown(group, value) {
    this.#cooldowns.delete(group);
    this.#cooldowns.set(group, value);
    while (this.#cooldowns.size > this.#maxCooldowns) {
      this.#cooldowns.delete(this.#cooldowns.keys().next().value);
    }
  }

  #rememberSequence(seq) {
    if (this.#seen.has(seq)) return;
    this.#seen.add(seq);
    this.#seenOrder.push(seq);
    if (this.#seenOrder.length > this.#maxSeenSequences) {
      const oldest = this.#seenOrder.shift();
      this.#seen.delete(oldest);
    }
  }

  #allocateSequence() {
    this.#nextSeq = (this.#nextSeq + COMMAND_QUEUE_CONSTANTS.SEQUENCE_INCREMENT_AMOUNT) & COMMAND_QUEUE_CONSTANTS.SEQUENCE_MASK;
    if (this.#nextSeq === 0) this.#nextSeq = COMMAND_QUEUE_CONSTANTS.SEQUENCE_INCREMENT_AMOUNT;
    return (COMMAND_QUEUE_CONSTANTS.SEQUENCE_NORMAL_BIT | this.#nextSeq) >>> 0;
  }

  isFull() {
    return this.#entries.size >= this.#maxQueueDepth;
  }

  enqueue(options) {
    const {
      sequenceId,
      commandName = '',
      commandHash = 0,
      targetId = '0',
      params = '',
      cooldownGroup = -1,
      isPrimary = true,
      now = 0,
    } = asOptions(options);
    if (!Number.isFinite(now)) return { ok: false, reason: 'invalidTime' };
    if (this.isFull()) return { ok: false, reason: 'queueFull' };
    if (typeof commandName !== 'string' || commandName.length > 64 || /[\x00-\x1f\x7f]/.test(commandName)) {
      return { ok: false, reason: 'invalidCommand' };
    }
    if (!Number.isInteger(commandHash) || commandHash < 0 || commandHash > 0xffffffff) {
      return { ok: false, reason: 'invalidCommand' };
    }
    if (typeof params !== 'string' || params.length > COMMAND_QUEUE_CONSTANTS.MAX_PARAMS_LENGTH || /[\x00-\x1f\x7f]/.test(params)) {
      return { ok: false, reason: 'invalidParams' };
    }
    const normalizedTarget = normalizeId(targetId, true);
    if (normalizedTarget === null) return { ok: false, reason: 'invalidTarget' };

    let seq;
    if (sequenceId === undefined) {
      seq = this.#allocateSequence();
      while (this.#entries.has(seq) || this.#seen.has(seq)) seq = this.#allocateSequence();
    } else {
      if (!Number.isInteger(sequenceId) || sequenceId <= 0 || sequenceId > 0xffffffff) {
        return { ok: false, reason: 'invalidSequence' };
      }
      if (this.#entries.has(sequenceId) || this.#seen.has(sequenceId)) {
        return { ok: false, reason: 'duplicateSequence' };
      }
      seq = sequenceId >>> 0;
    }

    const entry = {
      sequenceId: seq,
      commandName,
      commandHash: commandHash >>> 0,
      targetId: normalizedTarget,
      params,
      cooldownGroup: Number.isInteger(cooldownGroup) ? cooldownGroup : -1,
      cooldownGroup2: -1,
      isPrimary: Boolean(isPrimary),
      enqueuedAt: now,
      waitTime: 0,
      warmupMax: 0,
      executeMax: 0,
    };
    this.#entries.set(seq, entry);
    this.#rememberSequence(seq);
    return { ok: true, sequenceId: seq, entry: { ...entry } };
  }

  applyCommandTimer(options) {
    const { sequenceId, cooldownGroup = -1, cooldownGroup2 = -1, times = {}, now = 0 } = asOptions(options);
    if (!Number.isFinite(now)) return { ok: false, reason: 'invalidTime' };
    if (!times || typeof times !== 'object') return { ok: false, reason: 'invalidTimes' };
    const entry = this.#entries.get(sequenceId);
    if (!entry) return { ok: false, reason: 'unknownSequence' };
    if (times.warmup) entry.warmupMax = Math.max(0, finiteNumber(times.warmup.max));
    if (times.execute) {
      const remaining = Math.max(0, finiteNumber(times.execute.current));
      entry.executeMax = Math.max(0, finiteNumber(times.execute.max));
      const execEnd = Number.isFinite(now + remaining) ? now + remaining : Number.MAX_SAFE_INTEGER;
      if (entry.isPrimary) this.#primaryExecuteUntil = Math.max(this.#primaryExecuteUntil, execEnd);
      else this.#secondaryExecuteUntil = Math.max(this.#secondaryExecuteUntil, execEnd);
    }
    if (times.cooldown && Number.isInteger(cooldownGroup) && cooldownGroup >= 0) {
      const remaining = Math.max(0, finiteNumber(times.cooldown.current));
      entry.cooldownGroup = cooldownGroup;
      this.#setCooldown(cooldownGroup, {
        group: cooldownGroup,
        endTime: Number.isFinite(now + remaining) ? now + remaining : Number.MAX_SAFE_INTEGER,
        maxTime: Math.max(0, finiteNumber(times.cooldown.max)),
        lastSequenceId: sequenceId,
      });
    }
    if (times.cooldown2 && Number.isInteger(cooldownGroup2) && cooldownGroup2 >= 0) {
      const remaining = Math.max(0, finiteNumber(times.cooldown2.current));
      entry.cooldownGroup2 = cooldownGroup2;
      this.#setCooldown(cooldownGroup2, {
        group: cooldownGroup2,
        endTime: Number.isFinite(now + remaining) ? now + remaining : Number.MAX_SAFE_INTEGER,
        maxTime: Math.max(0, finiteNumber(times.cooldown2.max)),
        lastSequenceId: sequenceId,
      });
    }
    return { ok: true, sequenceId };
  }

  remove(options) {
    const { sequenceId, waitTime = 0, status = COMMAND_ERROR_CODE.CEC_Success, statusDetail = 0, now = 0 } = asOptions(options);
    if (!Number.isInteger(status)) return { removed: false, reason: 'invalidStatus' };
    const entry = this.#entries.get(sequenceId);
    if (!entry) return { removed: false, reason: 'staleSequence' };
    this.#entries.delete(sequenceId);
    const t = finiteNumber(now);
    const clampedWait = Math.max(0, Math.min(finiteNumber(waitTime), COMMAND_QUEUE_CONSTANTS.MAX_WAIT_SECONDS));
    const failed = status !== COMMAND_ERROR_CODE.CEC_Success;
    let cooldownReset = false;
    if (failed) {
      // Mirrors ClientCommandQueue::handleCommandRemoved lines 840-852.
      this.#primaryExecuteUntil = 0;
      this.#secondaryExecuteUntil = 0;
      for (const group of [entry.cooldownGroup, entry.cooldownGroup2]) {
        const cd = this.#cooldowns.get(group);
        if (cd && cd.lastSequenceId === sequenceId) {
          cd.endTime = 0;
          this.#cooldowns.delete(group);
          cooldownReset = true;
        }
      }
    }
    const result = {
      removed: true,
      sequenceId,
      commandName: entry.commandName,
      status,
      statusDetail,
      waitTime: clampedWait,
      failed,
      cooldownReset,
      message: failed ? ((Object.hasOwn(COMMAND_ERROR_MESSAGES, status) && COMMAND_ERROR_MESSAGES[status]) || 'The server declined the request.') : '',
      removedAt: t,
    };
    this.#lastRemoved = result;
    return result;
  }

  cancelOne(sequenceId, now = 0) {
    return this.remove({
      sequenceId,
      status: COMMAND_ERROR_CODE.CEC_Cancelled,
      now,
    });
  }

  // Mirrors ClientCommandQueue.cpp:780-797: preserves head entry if currently executing.
  cancelAll(now = 0) {
    const t = finiteNumber(now);
    const first = this.#entries.entries().next();
    if (first.done) return { cleared: 0, preservedSequenceId: null };
    const [headSeq, headEntry] = first.value;
    const total = this.#entries.size;
    this.#entries.clear();
    const execUntil = headEntry.isPrimary ? this.#primaryExecuteUntil : this.#secondaryExecuteUntil;
    if (t < execUntil) {
      this.#entries.set(headSeq, headEntry);
      return { cleared: total - 1, preservedSequenceId: headSeq };
    }
    return { cleared: total, preservedSequenceId: null };
  }

  tick(now = 0) {
    const t = finiteNumber(now);
    for (const [group, cd] of this.#cooldowns) {
      if (cd.endTime <= t) this.#cooldowns.delete(group);
    }
  }

  getCooldown(group, now = 0) {
    const t = finiteNumber(now);
    const cd = this.#cooldowns.get(group);
    if (!cd || cd.endTime <= t) return 0;
    return cd.endTime - t;
  }

  snapshot(now = 0) {
    const t = finiteNumber(now);
    this.tick(t);
    return {
      size: this.#entries.size,
      maxQueueDepth: this.#maxQueueDepth,
      isFull: this.isFull(),
      entries: [...this.#entries.values()].map((e) => ({ ...e })),
      cooldowns: [...this.#cooldowns.values()].map((cd) => ({
        group: cd.group,
        remaining: Math.max(0, cd.endTime - t),
        maxTime: cd.maxTime,
        lastSequenceId: cd.lastSequenceId,
      })),
      primaryExecuting: t < this.#primaryExecuteUntil,
      secondaryExecuting: t < this.#secondaryExecuteUntil,
      lastRemoved: this.#lastRemoved ? { ...this.#lastRemoved } : null,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. CombatSpamLog (CuiCombatManager.cpp / SwgCuiDpsMeter.cpp / SwgCuiKillMeter.cpp)

export const DPS_TIME_INTERVAL_SEC = 10;

export function classifyKillMeter(value) {
  const v = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  if (v <= 5) return { style: 'starwars_12', color: 'white' };
  if (v <= 15) return { style: 'starwars_18', color: 'yellow' };
  if (v <= 25) return { style: 'starwars_21', color: 'orange' };
  return { style: 'starwars_26', color: 'red' };
}

export class CombatSpamLog {
  #playerId;
  #maxEntries;
  #ring = [];
  #damageDoneRecords = [];
  #damageTakenRecords = [];
  #totalDamageDone = 0;
  #totalDamageTaken = 0;
  #killMeterValue = 0;
  #skillTemplate = '';
  #killsRecorded = 0;
  #nextId = 1;

  constructor(options) {
    const { playerId = '0', maxEntries = 200 } = asOptions(options);
    this.#playerId = normalizeId(playerId, true) ?? '0';
    this.#maxEntries = clampInt(maxEntries, 200, 8, 2048);
  }

  #push(record) {
    this.#ring.push(record);
    if (this.#ring.length > this.#maxEntries) {
      this.#ring.shift();
    }
    return record;
  }

  #pruneDps(nowSec) {
    const cutoff = nowSec - DPS_TIME_INTERVAL_SEC;
    if (this.#damageDoneRecords.length) {
      this.#damageDoneRecords = this.#damageDoneRecords.filter((rec) => rec.time > cutoff);
    }
    if (this.#damageTakenRecords.length) {
      this.#damageTakenRecords = this.#damageTakenRecords.filter((rec) => rec.time > cutoff);
    }
  }

  recordCombatSpam(msg, nowSec = 0) {
    if (!msg || typeof msg !== 'object') return null;
    const t = finiteNumber(nowSec);
    const attacker = normalizeId(msg.attacker, true) ?? '0';
    const defender = normalizeId(msg.defender, true) ?? '0';
    const finalDamage = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(finiteNumber(msg.finalDamage))));
    const critical = Boolean(msg.critical);
    const glancing = Boolean(msg.glancing);
    const proc = Boolean(msg.proc);
    const spamType = Number.isInteger(msg.spamType) ? msg.spamType : 0;

    let text;
    if (typeof msg.spamMessage === 'string' && msg.spamMessage.length > 0) {
      text = sanitizeText(msg.spamMessage, 512);
    } else if (msg.success) {
      const tag = critical ? ' (CRITICAL)' : glancing ? ' (glancing)' : '';
      const attack = sanitizeText(msg.attackName?.text ?? 'attack', 64);
      text = `${attack} hits for ${finalDamage}${tag}`;
    } else {
      const outcome = msg.dodge ? 'dodged' : msg.parry ? 'parried' : 'missed';
      const attack = sanitizeText(msg.attackName?.text ?? 'attack', 64);
      text = `${attack} ${outcome}`;
    }

    if (finalDamage > 0 && this.#playerId !== '0') {
      this.#pruneDps(t);
      if (attacker === this.#playerId) {
        this.#damageDoneRecords.push({ amount: finalDamage, time: t });
        if (this.#damageDoneRecords.length > 4096) this.#damageDoneRecords.splice(0, this.#damageDoneRecords.length - 4096);
        this.#totalDamageDone = Math.min(Number.MAX_SAFE_INTEGER, this.#totalDamageDone + finalDamage);
      }
      if (defender === this.#playerId) {
        this.#damageTakenRecords.push({ amount: finalDamage, time: t });
        if (this.#damageTakenRecords.length > 4096) this.#damageTakenRecords.splice(0, this.#damageTakenRecords.length - 4096);
        this.#totalDamageTaken = Math.min(Number.MAX_SAFE_INTEGER, this.#totalDamageTaken + finalDamage);
      }
    }

    return this.#push({
      id: this.#nextId++,
      kind: 'combatSpam',
      time: t,
      attacker,
      defender,
      damage: finalDamage,
      critical,
      glancing,
      proc,
      spamType,
      text,
    });
  }

  recordCombatText(msg, nowSec = 0) {
    if (!msg || typeof msg !== 'object') return null;
    const t = finiteNumber(nowSec);
    const text = sanitizeText(
      msg.outputTextOOB || msg.outputTextId?.text || '',
      256,
    );
    return this.#push({
      id: this.#nextId++,
      kind: 'combatText',
      time: t,
      attacker: normalizeId(msg.attackerId, true) ?? '0',
      defender: normalizeId(msg.defenderId, true) ?? '0',
      damage: 0,
      critical: false,
      glancing: false,
      proc: false,
      spamType: 0,
      color: {
        r: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.r)))),
        g: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.g)))),
        b: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.b)))),
      },
      flags: Number.isInteger(msg.flags) ? msg.flags & 0xff : 0,
      text,
    });
  }

  recordFlyText(msg, nowSec = 0) {
    if (!msg || typeof msg !== 'object') return null;
    const t = finiteNumber(nowSec);
    const text = sanitizeText(
      msg.outputTextOOB || msg.outputTextId?.text || '',
      256,
    );
    return this.#push({
      id: this.#nextId++,
      kind: 'flyText',
      time: t,
      attacker: normalizeId(msg.emitterId, true) ?? '0',
      defender: '0',
      damage: 0,
      critical: false,
      glancing: false,
      proc: false,
      spamType: 0,
      color: {
        r: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.r)))),
        g: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.g)))),
        b: Math.max(0, Math.min(255, Math.floor(finiteNumber(msg.b)))),
      },
      flags: Number.isInteger(msg.flags) ? msg.flags >>> 0 : 0,
      text,
    });
  }

  entries(options) {
    const { kind, actorId, criticalOnly = false, minDamage = 0, spamType, limit } = asOptions(options);
    const actor = actorId !== undefined ? normalizeId(actorId, true) : undefined;
    let out = this.#ring.filter((entry) => {
      if (kind && entry.kind !== kind) return false;
      if (actor !== undefined && entry.attacker !== actor && entry.defender !== actor) return false;
      if (criticalOnly && !entry.critical) return false;
      if (entry.damage < minDamage) return false;
      if (spamType !== undefined && entry.spamType !== spamType) return false;
      return true;
    });
    if (Number.isInteger(limit) && limit >= 0) {
      out = out.slice(-limit);
    }
    return out.map((entry) => ({ ...entry }));
  }

  getDps(nowSec = 0) {
    this.#pruneDps(finiteNumber(nowSec));
    const windowDone = this.#damageDoneRecords.reduce((sum, r) => sum + r.amount, 0);
    const windowTaken = this.#damageTakenRecords.reduce((sum, r) => sum + r.amount, 0);
    return {
      intervalSec: DPS_TIME_INTERVAL_SEC,
      dpsDone: windowDone / DPS_TIME_INTERVAL_SEC,
      dpsTaken: windowTaken / DPS_TIME_INTERVAL_SEC,
      activeWindowDone: windowDone,
      activeWindowTaken: windowTaken,
      totalDamageDone: this.#totalDamageDone,
      totalDamageTaken: this.#totalDamageTaken,
    };
  }

  resetDps() {
    this.#damageDoneRecords = [];
    this.#damageTakenRecords = [];
    this.#totalDamageDone = 0;
    this.#totalDamageTaken = 0;
  }

  setKillMeter(value, skillTemplate = this.#skillTemplate) {
    this.#killMeterValue = Math.max(0, Math.floor(finiteNumber(value)));
    if (typeof skillTemplate === 'string') {
      this.#skillTemplate = sanitizeText(skillTemplate, 64);
    }
    return this.getKillMeter();
  }

  recordKill() {
    this.#killsRecorded += 1;
    this.#killMeterValue += 1;
    return this.getKillMeter();
  }

  getKillMeter() {
    const tier = classifyKillMeter(this.#killMeterValue);
    return {
      value: this.#killMeterValue,
      style: tier.style,
      color: tier.color,
      visible: this.#skillTemplate.startsWith('commando_'),
      totalKillsRecorded: this.#killsRecorded,
    };
  }

  get size() {
    return this.#ring.length;
  }
}

// ---------------------------------------------------------------------------
// 3. ContainerViewModel (ClientOpenContainerMessage / CuiInventoryManager.cpp)

export class ContainerViewModel {
  #maxOpen;
  #maxDepth;
  #maxItemsPerContainer;
  #containers = new Map();

  constructor(options) {
    const { maxOpen = 32, maxDepth = 12, maxItemsPerContainer = 512 } = asOptions(options);
    this.#maxOpen = clampInt(maxOpen, 32, 1, 128);
    this.#maxDepth = clampInt(maxDepth, 12, 1, 32);
    this.#maxItemsPerContainer = clampInt(maxItemsPerContainer, 512, 1, 4096);
  }

  #wouldCreateCycle(containerId, parentId) {
    let cur = parentId;
    let steps = 0;
    while (cur !== null && cur !== undefined) {
      if (cur === containerId) return true;
      if (++steps > this.#maxDepth + 2) return true;
      const node = this.#containers.get(cur);
      cur = node ? node.parentId : null;
    }
    return false;
  }

  #depthOf(containerId) {
    let depth = 0;
    let cur = this.#containers.get(containerId)?.parentId ?? null;
    while (cur !== null) {
      depth += 1;
      if (depth > this.#maxDepth + 1) return depth;
      cur = this.#containers.get(cur)?.parentId ?? null;
    }
    return depth;
  }

  #recomputeVolume(container) {
    let total = 0;
    for (const item of container.items.values()) {
      total = Math.min(Number.MAX_SAFE_INTEGER, total + item.volume);
    }
    container.usedVolume = total;
  }

  #subtreeHeight(containerId) {
    const stack = [{ id: containerId, depth: 0 }];
    let maxSub = 0;
    while (stack.length > 0) {
      const { id, depth } = stack.pop();
      if (depth > maxSub) maxSub = depth;
      if (maxSub > this.#maxDepth) return maxSub;
      for (const [cid, node] of this.#containers) {
        if (node.parentId === id) {
          stack.push({ id: cid, depth: depth + 1 });
        }
      }
    }
    return maxSub;
  }

  open(options) {
    const { containerId, slot = '', parentId = null, capacity = 0, sequence = 0, lifetime = 1, now = 0 } = asOptions(options);
    const id = normalizeId(containerId);
    if (!id) return { ok: false, reason: 'invalidContainerId' };
    const parent = parentId === null || parentId === undefined ? null : normalizeId(parentId);
    if (parentId !== null && parentId !== undefined && !parent) {
      return { ok: false, reason: 'invalidParentId' };
    }
    if (typeof slot !== 'string' || slot.length > 64 || /[\x00-\x1f\x7f]/.test(slot)) {
      return { ok: false, reason: 'invalidSlot' };
    }
    if (!Number.isInteger(sequence)) {
      return { ok: false, reason: 'invalidSequence' };
    }
    const existing = this.#containers.get(id);
    if (existing && sequence < existing.sequence) {
      return { ok: false, reason: 'staleSequence' };
    }
    if (!existing && this.#containers.size >= this.#maxOpen) {
      return { ok: false, reason: 'maxOpenReached' };
    }
    if (parent !== null && this.#wouldCreateCycle(id, parent)) {
      return { ok: false, reason: 'cycle' };
    }
    const parentDepth = parent === null ? -1 : this.#depthOf(parent);
    const subHeight = existing && parent !== existing.parentId ? this.#subtreeHeight(id) : 0;
    if (parentDepth + 1 + subHeight > this.#maxDepth) {
      return { ok: false, reason: 'maxDepthExceeded' };
    }
    const cap = Math.max(0, finiteNumber(capacity));
    const node = existing ?? {
      id,
      slot,
      parentId: parent,
      capacity: cap,
      usedVolume: 0,
      items: new Map(),
      sequence: Number.isInteger(sequence) ? sequence : 0,
      lifetime,
      openedAt: finiteNumber(now),
    };
    node.slot = slot;
    node.parentId = parent;
    node.capacity = cap;
    node.sequence = Number.isInteger(sequence) ? sequence : node.sequence;
    node.lifetime = lifetime;
    node.openedAt = finiteNumber(now);
    this.#containers.set(id, node);
    return { ok: true, id, depth: this.#depthOf(id) };
  }

  close(containerId, options) {
    const { recursive = false } = asOptions(options);
    const id = normalizeId(containerId);
    if (!id || !this.#containers.has(id)) return { closed: 0 };
    if (!recursive) {
      this.#containers.delete(id);
      for (const node of this.#containers.values()) {
        if (node.parentId === id) {
          node.parentId = null;
        }
      }
      return { closed: 1 };
    }
    const toClose = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [cid, node] of this.#containers) {
        if (!toClose.has(cid) && node.parentId && toClose.has(node.parentId)) {
          toClose.add(cid);
          changed = true;
        }
      }
    }
    for (const cid of toClose) this.#containers.delete(cid);
    return { closed: toClose.size };
  }

  setItem(options) {
    const { containerId, itemId, volume = 0, lifetime = 1, serverOverride = false } = asOptions(options);
    const cid = normalizeId(containerId);
    const iid = normalizeId(itemId);
    if (!cid || !iid) return { ok: false, reason: 'invalidId' };
    const container = this.#containers.get(cid);
    if (!container) return { ok: false, reason: 'containerClosed' };
    if (this.#wouldCreateCycle(iid, cid)) return { ok: false, reason: 'cycle' };
    const vol = finiteNumber(volume, -1);
    if (vol < 0 || vol > Number.MAX_SAFE_INTEGER) return { ok: false, reason: 'invalidVolume' };
    const prev = container.items.get(iid);
    if (!prev && container.items.size >= this.#maxItemsPerContainer) {
      return { ok: false, reason: 'containerFull' };
    }
    if (!serverOverride && container.capacity > 0) {
      const baseVolume = container.usedVolume - (prev ? prev.volume : 0);
      if (vol > container.capacity - baseVolume) {
        return { ok: false, reason: 'capacityExceeded' };
      }
    }
    container.items.set(iid, { id: iid, volume: vol, lifetime });
    this.#recomputeVolume(container);
    return { ok: true, usedVolume: container.usedVolume, capacity: container.capacity };
  }

  removeItem(containerId, itemId) {
    const cid = normalizeId(containerId);
    const iid = normalizeId(itemId);
    const container = cid ? this.#containers.get(cid) : undefined;
    if (!container || !iid) return false;
    const deleted = container.items.delete(iid);
    if (deleted) this.#recomputeVolume(container);
    return deleted;
  }

  evictStale(activeLifetimes) {
    if (!activeLifetimes || typeof activeLifetimes.get !== 'function') return { evictedContainers: 0, evictedItems: 0 };
    let evictedContainers = 0;
    let evictedItems = 0;
    for (const [cid, node] of this.#containers) {
      if (activeLifetimes.get(cid) !== node.lifetime) {
        this.#containers.delete(cid);
        evictedContainers += 1;
        continue;
      }
      let dirty = false;
      for (const [iid, item] of node.items) {
        if (activeLifetimes.get(iid) !== item.lifetime) {
          node.items.delete(iid);
          evictedItems += 1;
          dirty = true;
        }
      }
      if (dirty) this.#recomputeVolume(node);
    }
    return { evictedContainers, evictedItems };
  }

  canTransfer(options) {
    const { itemId, fromContainerId, toContainerId, itemVolume, itemLifetime, fromLifetime, toLifetime } = asOptions(options);
    const iid = normalizeId(itemId);
    const fromId = normalizeId(fromContainerId);
    const toId = normalizeId(toContainerId);
    if (!iid || !fromId || !toId) return { ok: false, reason: 'invalidId' };
    const src = this.#containers.get(fromId);
    const dst = this.#containers.get(toId);
    if (!src) return { ok: false, reason: 'sourceClosed' };
    if (!dst) return { ok: false, reason: 'destinationClosed' };
    if (fromLifetime !== undefined && src.lifetime !== fromLifetime) return { ok: false, reason: 'staleSource' };
    if (toLifetime !== undefined && dst.lifetime !== toLifetime) return { ok: false, reason: 'staleDestination' };
    const item = src.items.get(iid);
    if (!item) return { ok: false, reason: 'itemMissing' };
    if (itemLifetime !== undefined && item.lifetime !== itemLifetime) return { ok: false, reason: 'staleItem' };
    if (fromId === toId) return { ok: false, reason: 'sameContainer' };
    if (this.#wouldCreateCycle(iid, toId)) return { ok: false, reason: 'cycle' };
    const vol = itemVolume !== undefined ? finiteNumber(itemVolume, -1) : item.volume;
    if (vol < 0) return { ok: false, reason: 'invalidVolume' };
    if (dst.capacity > 0 && dst.usedVolume + vol > dst.capacity) {
      return { ok: false, reason: 'capacityExceeded' };
    }
    if (this.#containers.has(iid) && this.#depthOf(toId) + 1 > this.#maxDepth) {
      return { ok: false, reason: 'maxDepthExceeded' };
    }
    return { ok: true, volume: vol };
  }

  getAncestors(containerId) {
    const id = normalizeId(containerId);
    const chain = [];
    let cur = id ? this.#containers.get(id)?.parentId ?? null : null;
    let steps = 0;
    while (cur !== null && ++steps <= this.#maxDepth + 2) {
      chain.push(cur);
      cur = this.#containers.get(cur)?.parentId ?? null;
    }
    return chain;
  }

  snapshot() {
    return [...this.#containers.values()].map((node) => ({
      id: node.id,
      slot: node.slot,
      parentId: node.parentId,
      capacity: node.capacity,
      usedVolume: node.usedVolume,
      sequence: node.sequence,
      lifetime: node.lifetime,
      items: [...node.items.values()].map((item) => ({ ...item })),
    }));
  }
}

// ---------------------------------------------------------------------------
// 4. ConsentPermissionModel (ConsentRequestMessage / PermissionListCreateMessage)

export class ConsentPermissionModel {
  #maxPending;
  #maxMembers;
  #maxConsumed;
  #maxLists;
  #pending = new Map();
  #consumed = new Set();
  #consumedOrder = [];
  #lists = new Map();

  constructor(options) {
    const { maxPending = 16, maxMembers = 100, maxConsumed = 128, maxLists = 64 } = asOptions(options);
    this.#maxPending = clampInt(maxPending, 16, 1, 64);
    this.#maxMembers = clampInt(maxMembers, 100, 1, 500);
    this.#maxConsumed = clampInt(maxConsumed, 128, 16, 1024);
    this.#maxLists = clampInt(maxLists, 64, 1, 512);
  }

  #markConsumed(id) {
    if (this.#consumed.has(id)) return;
    this.#consumed.add(id);
    this.#consumedOrder.push(id);
    if (this.#consumedOrder.length > this.#maxConsumed) {
      const oldest = this.#consumedOrder.shift();
      this.#consumed.delete(oldest);
    }
  }

  #normalizeName(name) {
    if (typeof name !== 'string') return null;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 64 || !isSafePromptText(trimmed, 64)) return null;
    return trimmed;
  }

  addConsent(options) {
    const { id, question, issuerId = null, ttlMs = 60000, now = 0 } = asOptions(options);
    this.tick(now);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, reason: 'invalidId' };
    if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0 || !Number.isFinite(now + ttlMs)) {
      return { ok: false, reason: 'invalidTtl' };
    }
    if (!isSafePromptText(question, 1024)) return { ok: false, reason: 'unsafeQuestion' };
    if (this.#pending.has(id) || this.#consumed.has(id)) return { ok: false, reason: 'duplicateId' };
    if (this.#pending.size >= this.#maxPending) return { ok: false, reason: 'tooManyPending' };
    const normalizedIssuer = issuerId === null ? null : normalizeId(issuerId, true);
    if (issuerId !== null && normalizedIssuer === null) return { ok: false, reason: 'invalidIssuer' };

    const prompt = {
      id,
      question,
      issuerId: normalizedIssuer,
      createdAt: now,
      expiresAt: now + ttlMs,
    };
    this.#pending.set(id, prompt);
    return { ok: true, prompt: { ...prompt } };
  }

  respondConsent(id, accepted, now = 0) {
    this.tick(now);
    if (this.#consumed.has(id)) return { ok: false, reason: 'alreadyAnswered' };
    const prompt = this.#pending.get(id);
    if (!prompt) return { ok: false, reason: 'expiredOrUnknown' };
    if (typeof accepted !== 'boolean') return { ok: false, reason: 'invalidAnswer' };
    this.#pending.delete(id);
    this.#markConsumed(id);
    return { ok: true, id, accepted };
  }

  tick(now = 0) {
    const t = finiteNumber(now);
    let expired = 0;
    for (const [id, prompt] of this.#pending) {
      if (prompt.expiresAt <= t) {
        this.#pending.delete(id);
        this.#markConsumed(id);
        expired += 1;
      }
    }
    return expired;
  }

  pendingConsents(now = 0) {
    this.tick(now);
    return [...this.#pending.values()].map((p) => ({ ...p }));
  }

  loadPermissionList(options) {
    const { listName, currentMembers = [], nearbyPeople = [] } = asOptions(options);
    const key = this.#normalizeName(listName);
    if (!key) return { ok: false, reason: 'invalidListName' };
    if (!Array.isArray(currentMembers) || !Array.isArray(nearbyPeople)) {
      return { ok: false, reason: 'invalidMembers' };
    }
    const dedupe = (arr) => {
      const seen = new Set();
      const out = [];
      for (let i = 0; i < arr.length; i += 1) {
        if (!Object.hasOwn(arr, i)) continue;
        const clean = this.#normalizeName(arr[i]);
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        if (out.length >= this.#maxMembers) break;
        seen.add(lower);
        out.push(clean);
      }
      return out;
    };
    const baseline = dedupe(currentMembers);
    const nearby = dedupe(nearbyPeople);
    const listKey = key.toLowerCase();
    this.#lists.delete(listKey);
    this.#lists.set(listKey, {
      listName: key,
      baseline: [...baseline],
      current: [...baseline],
      nearby,
    });
    while (this.#lists.size > this.#maxLists) {
      this.#lists.delete(this.#lists.keys().next().value);
    }
    return { ok: true, listName: key, count: baseline.length };
  }

  addMember(listName, name) {
    const key = this.#normalizeName(listName)?.toLowerCase();
    const list = key ? this.#lists.get(key) : undefined;
    if (!list) return { ok: false, reason: 'unknownList' };
    const clean = this.#normalizeName(name);
    if (!clean) return { ok: false, reason: 'invalidMemberName' };
    if (list.current.some((m) => m.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, reason: 'duplicateMember' };
    }
    if (list.current.length >= this.#maxMembers) return { ok: false, reason: 'listFull' };
    list.current.push(clean);
    return { ok: true, member: clean, count: list.current.length };
  }

  removeMember(listName, name) {
    const key = this.#normalizeName(listName)?.toLowerCase();
    const list = key ? this.#lists.get(key) : undefined;
    if (!list) return { ok: false, reason: 'unknownList' };
    const clean = this.#normalizeName(name);
    if (!clean) return { ok: false, reason: 'invalidMemberName' };
    const idx = list.current.findIndex((m) => m.toLowerCase() === clean.toLowerCase());
    if (idx === -1) return { ok: false, reason: 'notFound' };
    const [removed] = list.current.splice(idx, 1);
    return { ok: true, member: removed, count: list.current.length };
  }

  diffPermissionList(listName) {
    const key = this.#normalizeName(listName)?.toLowerCase();
    const list = key ? this.#lists.get(key) : undefined;
    if (!list) return null;
    const baseSet = new Set(list.baseline.map((m) => m.toLowerCase()));
    const currSet = new Set(list.current.map((m) => m.toLowerCase()));
    const added = list.current.filter((m) => !baseSet.has(m.toLowerCase()));
    const removed = list.baseline.filter((m) => !currSet.has(m.toLowerCase()));
    const unchanged = list.current.filter((m) => baseSet.has(m.toLowerCase()));
    return {
      listName: list.listName,
      added,
      removed,
      unchanged,
      current: [...list.current],
    };
  }

  getPermissionList(listName) {
    const key = this.#normalizeName(listName)?.toLowerCase();
    const list = key ? this.#lists.get(key) : undefined;
    if (!list) return null;
    return {
      listName: list.listName,
      baseline: [...list.baseline],
      current: [...list.current],
      nearby: [...list.nearby],
    };
  }
}

// ---------------------------------------------------------------------------
// 5. NpcConversationModel (aligned with lib/dialogues.js event lifecycle)

export class NpcConversationModel {
  #maxHistory;
  #maxChoices;
  #maxRange;
  #state = 'idle';
  #speakerId = null;
  #speakerLife = null;
  #speakerName = '';
  #token = 0;
  #prompt = '';
  #choices = [];
  #endLabel = '';
  #due = 0;
  #history = [];
  #hasExplicitLife = false;

  constructor(options) {
    const { maxHistory = 64, maxChoices = 32, maxRange = 6 } = asOptions(options);
    this.#maxHistory = clampInt(maxHistory, 64, 4, 256);
    this.#maxChoices = clampInt(maxChoices, 32, 1, 64);
    this.#maxRange = Math.max(1, finiteNumber(maxRange, 6));
  }

  #pushHistory(entry) {
    this.#history.push(entry);
    if (this.#history.length > this.#maxHistory) this.#history.shift();
  }

  #reset() {
    this.#state = 'idle';
    this.#speakerId = null;
    this.#speakerLife = null;
    this.#hasExplicitLife = false;
    this.#speakerName = '';
    this.#prompt = '';
    this.#choices = [];
    this.#endLabel = '';
    this.#due = 0;
  }

  #matchesSpeaker(event, { requireLife = false } = {}) {
    if (event.id !== undefined) {
      const evId = normalizeId(event.id);
      if (!evId || evId !== this.#speakerId) return false;
    }
    if (event.life !== undefined) {
      if (event.life !== this.#speakerLife) return false;
    } else if (requireLife) {
      return false;
    }
    return true;
  }

  beginOpen(options) {
    const { targetId, targetLife, targetName = '', range = 0, now = 0, timeoutMs = 8000 } = asOptions(options);
    if (this.#state !== 'idle') return { ok: false, reason: 'busy' };
    const id = normalizeId(targetId);
    if (!id) return { ok: false, reason: 'invalidTarget' };
    if (finiteNumber(range, Infinity) > this.#maxRange) return { ok: false, reason: 'outOfRange' };
    this.#state = 'opening';
    this.#speakerId = id;
    this.#hasExplicitLife = targetLife !== undefined && targetLife !== null;
    this.#speakerLife = this.#hasExplicitLife ? targetLife : id;
    this.#speakerName = sanitizeText(targetName, 128);
    const openDue = finiteNumber(now) + Math.max(100, finiteNumber(timeoutMs, 8000));
    this.#due = Number.isFinite(openDue) ? openDue : Number.MAX_SAFE_INTEGER;
    this.#token += 1;
    return { ok: true, token: this.#token };
  }

  receive(event, now = 0) {
    if (!event || typeof event !== 'object') return { ok: false, reason: 'invalidEvent' };
    const t = finiteNumber(now);
    if (event.type === 'npcStart') {
      const id = normalizeId(event.id);
      if (!id) return { ok: false, reason: 'invalidTarget' };
      if (this.#state !== 'idle') {
        const requireLife = this.#state === 'opening' && this.#hasExplicitLife;
        if (id !== this.#speakerId || !this.#matchesSpeaker(event, { requireLife })) {
          return { ok: false, reason: 'mismatchedSpeaker' };
        }
      }
      const startRange = event.range === undefined ? 0 : finiteNumber(event.range, Infinity);
      if (startRange > this.#maxRange) {
        this.#reset();
        return { ok: false, reason: 'outOfRange' };
      }
      this.#state = 'waiting';
      this.#speakerId = id;
      if (event.life !== undefined && event.life !== null) {
        this.#speakerLife = event.life;
        this.#hasExplicitLife = true;
      } else if (!this.#hasExplicitLife) {
        this.#speakerLife = this.#speakerLife ?? id;
      }
      this.#speakerName = sanitizeText(event.name ?? this.#speakerName, 128);
      this.#prompt = '';
      this.#choices = [];
      this.#endLabel = '';
      this.#due = t + 10000;
      this.#token += 1;
      return { ok: true, state: this.#state, token: this.#token };
    }

    if (this.#state === 'idle' || this.#state === 'opening' || this.#state === 'final') {
      return { ok: false, reason: 'noActiveConversation' };
    }

    if (
      event.type === 'npcStop' ||
      event.type === 'npcText' ||
      event.type === 'npcChoices' ||
      event.type === 'npcInvalid'
    ) {
      if (!this.#matchesSpeaker(event)) {
        return { ok: false, reason: 'mismatchedSpeaker' };
      }
    }

    if (event.type === 'npcStop') {
      const finalLine = sanitizeText(event.final ?? '', 1024) || (this.#choices.length === 0 ? this.#prompt : '');
      if (!finalLine) {
        this.#reset();
        return { ok: true, state: this.#state, token: this.#token };
      }
      this.#state = 'final';
      this.#prompt = finalLine;
      this.#choices = [];
      this.#endLabel = sanitizeText(event.response ?? '', 128);
      this.#due = 0;
      this.#token += 1;
      this.#pushHistory({ role: 'npc', text: finalLine, time: t });
      return { ok: true, state: this.#state, token: this.#token };
    }

    if (event.type === 'npcText') {
      this.#prompt = sanitizeText(event.value ?? '', 1024) || 'The dialogue text is unavailable.';
      this.#choices = [];
      this.#state = 'active';
      this.#due = 0;
      this.#token += 1;
      this.#pushHistory({ role: 'npc', text: this.#prompt, time: t });
      return { ok: true, state: this.#state, token: this.#token };
    }

    if (event.type === 'npcChoices') {
      if (!Array.isArray(event.choices)) return { ok: false, reason: 'invalidChoices' };
      const nextChoices = [];
      const limit = Math.min(event.choices.length, this.#maxChoices);
      for (let i = 0; i < limit; i += 1) {
        nextChoices.push(Object.hasOwn(event.choices, i) ? sanitizeText(event.choices[i], 256) : '');
      }
      this.#choices = nextChoices;
      this.#state = 'active';
      this.#due = 0;
      this.#token += 1;
      return { ok: true, state: this.#state, token: this.#token };
    }

    if (event.type === 'npcInvalid') {
      this.#prompt = 'This response could not be displayed.';
      this.#choices = [];
      this.#state = 'active';
      this.#due = 0;
      this.#token += 1;
      return { ok: true, state: this.#state, token: this.#token };
    }

    return { ok: false, reason: 'unknownEvent' };
  }

  selectChoice(options) {
    const { token, index, range = 0, now = 0, timeoutMs = 10000 } = asOptions(options);
    if (this.#state !== 'active') return { ok: false, reason: 'notSelectable' };
    if (token !== this.#token) return { ok: false, reason: 'staleToken' };
    if (!Number.isInteger(index) || index < 0 || index >= this.#choices.length) {
      return { ok: false, reason: 'invalidChoice' };
    }
    if (finiteNumber(range, Infinity) > this.#maxRange) return { ok: false, reason: 'outOfRange' };
    const chosenText = this.#choices[index];
    this.#pushHistory({ role: 'player', text: chosenText, index, time: finiteNumber(now) });
    this.#choices = [];
    this.#state = 'waiting';
    const replyDue = finiteNumber(now) + Math.max(100, finiteNumber(timeoutMs, 10000));
    this.#due = Number.isFinite(replyDue) ? replyDue : Number.MAX_SAFE_INTEGER;
    this.#token += 1;
    return { ok: true, index, text: chosenText, token: this.#token };
  }

  failPending(options) {
    const { token } = asOptions(options);
    if (this.#state !== 'waiting' || token !== this.#token) return { ok: false, reason: 'staleToken' };
    this.#state = 'active';
    this.#due = 0;
    this.#token += 1;
    return { ok: true, state: this.#state, token: this.#token };
  }

  stop(options) {
    const { token } = asOptions(options);
    if (this.#state === 'idle') return { ok: false, reason: 'idle' };
    if (token !== undefined && token !== this.#token) return { ok: false, reason: 'staleToken' };
    this.#reset();
    this.#token += 1;
    return { ok: true, state: this.#state, token: this.#token };
  }

  tick(options) {
    const { now = 0, range = 0, targetLife } = asOptions(options);
    const t = finiteNumber(now);
    if (this.#state === 'idle') return { changed: false };
    if (targetLife !== undefined && this.#speakerLife !== targetLife) {
      this.#reset();
      return { changed: true, reason: 'speakerReplaced' };
    }
    const tickRange = range === undefined ? 0 : finiteNumber(range, Infinity);
    if (tickRange > this.#maxRange) {
      this.#reset();
      return { changed: true, reason: 'outOfRange' };
    }
    if (this.#state === 'opening' && this.#due > 0 && t >= this.#due) {
      this.#reset();
      return { changed: true, reason: 'openTimeout' };
    }
    if (this.#state === 'waiting' && this.#due > 0 && t >= this.#due) {
      this.#state = 'active';
      this.#due = 0;
      this.#token += 1;
      return { changed: true, reason: 'replyTimeout' };
    }
    return { changed: false };
  }

  snapshot() {
    return {
      state: this.#state,
      speakerId: this.#speakerId,
      speakerLife: this.#speakerLife,
      speakerName: this.#speakerName,
      token: this.#token,
      prompt: this.#prompt,
      choices: [...this.#choices],
      endLabel: this.#endLabel,
      history: this.#history.map((h) => ({ ...h })),
    };
  }
}

// ---------------------------------------------------------------------------
// 6. ClonedRespawnFlowModel (SwgCuiIncap.cpp + server-driven SUI clone/insurance)

export class ClonedRespawnFlowModel {
  #state = 'alive';
  #lastCounter = -1;
  #elapsedSec = 0;
  #maxRange = 0;
  #displayCounter = 0;
  #progress = 0;
  #suiPageId = null;
  #suiToken = 0;
  #suiOptions = [];
  #hasInsuranceOption = false;
  #selectedClone = null;
  #selectedInsurance = null;
  #transitions = [];
  #maxTransitions;

  constructor(options) {
    const { maxTransitions = 32 } = asOptions(options);
    this.#maxTransitions = clampInt(maxTransitions, 32, 4, 128);
  }

  #transition(next, reason, now = 0) {
    const prev = this.#state;
    this.#state = next;
    this.#transitions.push({ from: prev, to: next, reason, time: finiteNumber(now) });
    if (this.#transitions.length > this.#maxTransitions) this.#transitions.shift();
  }

  #clearSui() {
    this.#suiPageId = null;
    this.#suiOptions = [];
    this.#hasInsuranceOption = false;
    this.#suiToken += 1;
  }

  // Mirrors SwgCuiIncap::update (SwgCuiIncap.cpp:58-120).
  updateIncap(options) {
    const { isIncapacitated = false, isPerformingDeathBlow = false, counter = 0, deltaSec = 0, now = 0 } = asOptions(options);
    if (
      this.#state === 'dead' ||
      this.#state === 'choosingClone' ||
      this.#state === 'choosingInsurance' ||
      this.#state === 'awaitingRespawn'
    ) {
      return this.snapshot();
    }
    if (!isIncapacitated && !isPerformingDeathBlow) {
      if (this.#state === 'incapacitated' || this.#state === 'deathBlow') {
        this.#lastCounter = -1;
        this.#elapsedSec = 0;
        this.#maxRange = 0;
        this.#displayCounter = 0;
        this.#progress = 0;
        this.#transition('alive', 'recovered', now);
      }
      return this.snapshot();
    }
    const rawCounter = Math.max(0, Math.floor(finiteNumber(counter)));
    const nextState = isIncapacitated ? 'incapacitated' : 'deathBlow';
    if (this.#state !== nextState) {
      this.#maxRange = rawCounter;
      this.#elapsedSec = 0.75;
      this.#lastCounter = -1;
      this.#transition(nextState, 'incapUpdate', now);
    }
    this.#elapsedSec += Math.max(0, finiteNumber(deltaSec));
    let displayed;
    if (this.#lastCounter !== rawCounter) {
      this.#elapsedSec = 0;
      this.#lastCounter = rawCounter;
      displayed = rawCounter;
    } else {
      displayed = Math.max(0, rawCounter - Math.floor(this.#elapsedSec));
    }
    this.#maxRange = Math.max(this.#maxRange, displayed);
    this.#displayCounter = displayed;
    const clamped = Math.min(this.#maxRange, displayed);
    this.#progress = this.#maxRange > 0 ? clamped / this.#maxRange : 0;
    return this.snapshot();
  }

  enterDead(options) {
    const { now = 0 } = asOptions(options);
    if (!['alive', 'incapacitated', 'deathBlow'].includes(this.#state)) {
      return { ok: false, reason: 'invalidState' };
    }
    this.#clearSui();
    this.#selectedClone = null;
    this.#selectedInsurance = null;
    this.#displayCounter = 0;
    this.#progress = 0;
    this.#transition('dead', 'died', now);
    return { ok: true, state: this.#state };
  }

  presentCloneSui(options) {
    const { pageId, options: suiOpts = [], hasInsuranceOption = false, now = 0 } = asOptions(options);
    if (this.#state !== 'dead') return { ok: false, reason: 'invalidState' };
    if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, reason: 'invalidPageId' };
    if (!Array.isArray(suiOpts) || suiOpts.length === 0 || suiOpts.length > 32) {
      return { ok: false, reason: 'invalidOptions' };
    }
    this.#suiPageId = pageId;
    const cloneOpts = [];
    for (let i = 0; i < suiOpts.length; i += 1) {
      cloneOpts.push(Object.hasOwn(suiOpts, i) ? safeLabel(suiOpts[i], 128) : '');
    }
    this.#suiOptions = cloneOpts;
    this.#hasInsuranceOption = Boolean(hasInsuranceOption);
    this.#suiToken += 1;
    this.#transition('choosingClone', 'cloneSuiOpened', now);
    return { ok: true, pageId, token: this.#suiToken };
  }

  selectCloneOption(options) {
    const { token, index, now = 0 } = asOptions(options);
    if (this.#state !== 'choosingClone') return { ok: false, reason: 'invalidState' };
    if (token !== this.#suiToken) return { ok: false, reason: 'staleToken' };
    if (!Number.isInteger(index) || index < 0 || index >= this.#suiOptions.length) {
      return { ok: false, reason: 'invalidIndex' };
    }
    const label = this.#suiOptions[index];
    this.#selectedClone = { pageId: this.#suiPageId, index, label };
    const next = this.#hasInsuranceOption ? 'choosingInsurance' : 'awaitingRespawn';
    this.#clearSui();
    this.#transition(next, 'cloneSelected', now);
    return { ok: true, state: this.#state, selected: { ...this.#selectedClone } };
  }

  presentInsuranceSui(options) {
    const { pageId, options: suiOpts = [], now = 0 } = asOptions(options);
    if (this.#state !== 'choosingInsurance') return { ok: false, reason: 'invalidState' };
    if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, reason: 'invalidPageId' };
    if (!Array.isArray(suiOpts) || suiOpts.length === 0 || suiOpts.length > 16) {
      return { ok: false, reason: 'invalidOptions' };
    }
    this.#suiPageId = pageId;
    const insOpts = [];
    for (let i = 0; i < suiOpts.length; i += 1) {
      insOpts.push(Object.hasOwn(suiOpts, i) ? safeLabel(suiOpts[i], 128) : '');
    }
    this.#suiOptions = insOpts;
    this.#suiToken += 1;
    return { ok: true, pageId, token: this.#suiToken };
  }

  selectInsuranceOption(options) {
    const { token, index, now = 0 } = asOptions(options);
    if (this.#state !== 'choosingInsurance') return { ok: false, reason: 'invalidState' };
    if (token !== this.#suiToken) return { ok: false, reason: 'staleToken' };
    if (!Number.isInteger(index) || index < 0 || index >= this.#suiOptions.length) {
      return { ok: false, reason: 'invalidIndex' };
    }
    const label = this.#suiOptions[index];
    this.#selectedInsurance = { pageId: this.#suiPageId, index, label };
    this.#clearSui();
    this.#transition('awaitingRespawn', 'insuranceSelected', now);
    return { ok: true, state: this.#state, selected: { ...this.#selectedInsurance } };
  }

  cancelSui(options) {
    const { token, now = 0 } = asOptions(options);
    if (this.#state !== 'choosingClone' && this.#state !== 'choosingInsurance') {
      return { ok: false, reason: 'invalidState' };
    }
    if (token !== this.#suiToken) return { ok: false, reason: 'staleToken' };
    this.#clearSui();
    this.#transition('dead', 'suiCancelled', now);
    return { ok: true, state: this.#state };
  }

  acknowledgeRespawn(options) {
    const { revived = false, now = 0 } = asOptions(options);
    if (this.#state === 'awaitingRespawn' || (revived && this.#state === 'incapacitated')) {
      this.#clearSui();
      this.#lastCounter = -1;
      this.#elapsedSec = 0;
      this.#maxRange = 0;
      this.#displayCounter = 0;
      this.#progress = 0;
      this.#transition('alive', revived ? 'revived' : 'respawned', now);
      return { ok: true, state: this.#state };
    }
    return { ok: false, reason: 'invalidState' };
  }

  snapshot() {
    return {
      state: this.#state,
      counter: this.#displayCounter,
      maxRange: this.#maxRange,
      progress: this.#progress,
      suiPageId: this.#suiPageId,
      suiToken: this.#suiToken,
      suiOptions: [...this.#suiOptions],
      selectedClone: this.#selectedClone ? { ...this.#selectedClone } : null,
      selectedInsurance: this.#selectedInsurance ? { ...this.#selectedInsurance } : null,
      transitions: this.#transitions.map((tr) => ({ ...tr })),
    };
  }
}
