import { statusOf } from '../status.js';

// Pure, zero-dependency, browser/Node-safe state models for SWG Tier 1-4 UI mediators.
// Cross-checked against native C++ mediators in swgClientUserInterface/src/shared/page/:
//   - SwgCuiToolbar.{h,cpp}            (HudCooldownTracker, ToolbarSlotModel)
//   - SwgCuiBuffDisplay.cpp            (BuffDisplayModel)
//   - SwgCuiGroundRadar.{h,cpp}        (GroundRadarModel)
//   - SwgCuiGroundRadar_BlipPane.cpp   (GroundRadarModel projection & classification)
//   - SwgCuiTargets.cpp                (CombatTargetModel)
//   - SwgCuiHudWindowManagerGround.cpp (CombatTargetModel look-at vs intended vs secondary)
//   - SwgCuiStatusGround.cpp           (CombatTargetModel vital pools (Health & Action))
//   - SwgCuiInventory.{h,cpp}          (InventoryActionBuilder)
//   - SwgCuiInventoryEquipment.cpp     (InventoryActionBuilder)

export const SWG_RADAR_LIMITS = Object.freeze({
  minRange: 32,
  maxRange: 1024,
  defaultRange: 128,
  clampFactor: 0.9,
  verticalClip: 15,
  maxBlips: 256,
});

export const SWG_BUFF_LIMITS = Object.freeze({
  maxBuffs: 10,
  maxDebuffs: 10,
  maxStates: 32,
  maxTotal: 64,
  blinkThresholdMs: 10_000,
  updateFrequencyMs: 2_500,
  maxStacks: 999,
});

export const SWG_TOOLBAR_LIMITS = Object.freeze({
  defaultPaneCount: 6,
  defaultSlotsPerPane: 24,
  maxPaneCount: 12,
  maxSlotsPerPane: 48,
  combatPaneIndex: 0,
});

export const SWG_MACRO_LIMITS = Object.freeze({
  maxLength: 256,
  maxLabelLength: 64,
});

export const DEFAULT_GLOBAL_COOLDOWN_GROUP = 'global';
export const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
export const SAFE_SLOT_RE = /^[a-z0-9_]{1,50}$/i;
export const SAFE_ACTION_ID_RE = /^[a-z0-9_.:-]{1,64}$/i;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_INVENTORY_ITEMS = 600;
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const SPECIAL_CONTAINER_TEMPLATE_RE =
  /^object\/tangible\/(?:inventory|bank|datapad|hair|mission_bag|player_quest|crafting_station_internal)\//i;
const TWO_PI = Math.PI * 2;

function defaultClock() {
  if (typeof globalThis.performance?.now === 'function') {
    return globalThis.performance.now();
  }
  return Date.now();
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function isPlainKey(value) {
  return typeof value === 'string' && SAFE_KEY_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

function normalizeCooldownGroup(group) {
  if (typeof group === 'number') {
    if (!Number.isInteger(group) || group < 0 || group > 0x7fffffff) return null;
    return String(group);
  }
  if (typeof group === 'string' && /^[a-z0-9_.:-]{1,64}$/i.test(group) && !FORBIDDEN_KEYS.has(group)) {
    return group;
  }
  return null;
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

function toCap(value, fallback, min, max) {
  const n = safeNum(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
}

function sanitizeText(input, maxLength, { collapseWhitespace = true } = {}) {
  const raw = safeStr(input);
  if (!raw) return '';
  let text = collapseWhitespace ? raw.replace(/[\t\r\n]+/g, ' ') : raw;
  text = text.toWellFormed().replace(CONTROL_AND_BIDI_RE, '');
  if (collapseWhitespace) {
    text = text.replace(/\s+/g, ' ').trim();
  } else {
    text = text.trim();
  }
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 64;
  return text.length > limit ? text.slice(0, limit) : text;
}

export function sanitizeMacroText(input, maxLength = SWG_MACRO_LIMITS.maxLength) {
  if (typeof input !== 'string') return '';
  const cleaned = input.toWellFormed().replace(CONTROL_AND_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : SWG_MACRO_LIMITS.maxLength;
  return cleaned.length > limit ? cleaned.slice(0, limit) : cleaned;
}

function normalizeAngle(radians) {
  if (!Number.isFinite(radians)) return 0;
  let a = radians % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a;
}

function normalizeSignedAngle(radians) {
  if (!Number.isFinite(radians)) return 0;
  let a = (radians + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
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

function readyCooldownState(group) {
  return Object.freeze({
    group,
    active: false,
    ready: true,
    durationMs: 0,
    elapsedMs: 0,
    remainingMs: 0,
    readyFraction: 1,
    remainingFraction: 0,
    swgProgressPercent: 0,
  });
}

// ---------------------------------------------------------------------------
// 1. HudCooldownTracker (SwgCuiToolbar cooldown groups + global cooldown)
// ---------------------------------------------------------------------------
export class HudCooldownTracker {
  #entries = new Map();
  #maxEntries;
  #globalGroup;
  #readNow;

  constructor({
    maxEntries = 256,
    globalGroup = DEFAULT_GLOBAL_COOLDOWN_GROUP,
    clock,
  } = {}) {
    this.#maxEntries = Math.max(1, Math.min(4096, Math.trunc(finiteOr(maxEntries, 256))));
    this.#globalGroup = normalizeCooldownGroup(globalGroup) ?? DEFAULT_GLOBAL_COOLDOWN_GROUP;
    this.#readNow = makeMonotonicReader(clock);
  }

  get size() {
    return this.#entries.size;
  }

  get globalGroup() {
    return this.#globalGroup;
  }

  start(group, durationMs, { now, globalDurationMs } = {}) {
    const key = normalizeCooldownGroup(group);
    if (!key) return false;
    const t = this.#readNow(now);
    const dur = safeNum(durationMs);

    if (!Number.isFinite(dur) || dur <= 0) {
      this.#entries.delete(key);
    } else {
      this.#put(key, t, dur, t);
    }

    if (globalDurationMs !== undefined) {
      const gDur = safeNum(globalDurationMs);
      if (Number.isFinite(gDur) && gDur > 0) {
        this.#put(this.#globalGroup, t, gDur, t);
      }
    }
    return true;
  }

  startGlobal(durationMs, { now } = {}) {
    return this.start(this.#globalGroup, durationMs, { now });
  }

  // Matches SwgCuiToolbar::setCooldownTime(cooldownGroup, currentTime, maxTime).
  setProgress(group, currentMs, maxMs, { now } = {}) {
    const key = normalizeCooldownGroup(group);
    if (!key) return false;
    const t = this.#readNow(now);
    const max = safeNum(maxMs);
    const cur = safeNum(currentMs);
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(cur) || cur >= max) {
      this.#entries.delete(key);
      return true;
    }
    const elapsed = Math.max(0, cur);
    const startMs = t - elapsed;
    this.#put(key, startMs, max, t);
    return true;
  }

  clear(group) {
    const key = normalizeCooldownGroup(group);
    if (!key) return false;
    return this.#entries.delete(key);
  }

  reset() {
    this.#entries.clear();
  }

  prune(now) {
    const t = this.#readNow(now);
    let removed = 0;
    for (const [key, entry] of this.#entries) {
      if (t >= entry.expiresAtMs) {
        this.#entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  getState(group, { now } = {}) {
    const key = normalizeCooldownGroup(group);
    if (!key) return readyCooldownState(null);
    const t = this.#readNow(now);
    const entry = this.#entries.get(key);
    if (!entry) return readyCooldownState(key);

    const remainingMs = entry.expiresAtMs - t;
    if (remainingMs <= 0 || entry.durationMs <= 0) {
      this.#entries.delete(key);
      return readyCooldownState(key);
    }

    const elapsedMs = clamp(t - entry.startMs, 0, entry.durationMs);
    const remainingFraction = clamp(remainingMs / entry.durationMs, 0, 1);
    const readyFraction = clamp(1 - remainingFraction, 0, 1);
    // Matches SwgCuiToolbar::getCooldownProgress: 100 = full remaining, 0 = ready.
    const swgProgressPercent = Math.floor(remainingFraction * 100);

    return Object.freeze({
      group: key,
      active: true,
      ready: false,
      durationMs: entry.durationMs,
      elapsedMs,
      remainingMs,
      readyFraction,
      remainingFraction,
      swgProgressPercent,
    });
  }

  getEffectiveState(group, { includeGlobal = true, now } = {}) {
    const t = this.#readNow(now);
    const groupState = this.getState(group, { now: t });
    if (!includeGlobal || groupState.group === this.#globalGroup) {
      return Object.freeze({
        ...groupState,
        blockedByGlobal: false,
        blockingGroup: groupState.active ? groupState.group : null,
      });
    }
    const globalState = this.getState(this.#globalGroup, { now: t });
    if (globalState.remainingMs > groupState.remainingMs) {
      return Object.freeze({
        ...globalState,
        group: groupState.group,
        blockedByGlobal: true,
        blockingGroup: this.#globalGroup,
      });
    }
    return Object.freeze({
      ...groupState,
      blockedByGlobal: false,
      blockingGroup: groupState.active ? groupState.group : null,
    });
  }

  getCombinedState(groups = [], { includeGlobal = true, now } = {}) {
    const t = this.#readNow(now);
    const list = Array.isArray(groups) ? groups : [groups];
    let best = readyCooldownState(null);
    let blockingGroup = null;
    let blockedByGlobal = false;

    for (let i = 0; i < list.length; i += 1) {
      if (!Object.hasOwn(list, i)) continue;
      const state = this.getState(list[i], { now: t });
      if (state.remainingMs > best.remainingMs) {
        best = state;
        blockingGroup = state.group;
      }
    }
    if (includeGlobal) {
      const globalState = this.getState(this.#globalGroup, { now: t });
      if (globalState.remainingMs > best.remainingMs) {
        best = globalState;
        blockingGroup = this.#globalGroup;
        blockedByGlobal = true;
      }
    }

    return Object.freeze({
      ...best,
      blockedByGlobal,
      blockingGroup,
    });
  }

  isReady(group, opts) {
    return this.getEffectiveState(group, opts).ready;
  }

  #put(key, startMs, durationMs, now) {
    const expiresAtMs = startMs + durationMs;
    if (!Number.isFinite(expiresAtMs)) return;
    this.#entries.delete(key);
    if (this.#entries.size >= this.#maxEntries) {
      this.prune(now);
    }
    while (this.#entries.size >= this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.#entries.delete(oldestKey);
    }
    this.#entries.set(key, {
      startMs,
      durationMs,
      expiresAtMs,
    });
  }
}

// ---------------------------------------------------------------------------
// 2. BuffDisplayModel (SwgCuiBuffDisplay)
// ---------------------------------------------------------------------------
const VALID_BUFF_KINDS = new Set(['buff', 'debuff', 'state']);

function compareBuffEntries(a, b) {
  if (b.priority !== a.priority) return b.priority - a.priority;
  if (a.group !== b.group) return a.group < b.group ? -1 : 1;
  if (b.stacks !== a.stacks) return b.stacks - a.stacks;
  const aExp = a.expiresAtMs === null ? Infinity : a.expiresAtMs;
  const bExp = b.expiresAtMs === null ? Infinity : b.expiresAtMs;
  if (aExp !== bExp) return aExp - bExp;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class BuffDisplayModel {
  #entries = new Map();
  #maxBuffs;
  #maxDebuffs;
  #maxStates;
  #maxTotal;
  #blinkThresholdMs;
  #readNow;

  constructor({
    maxBuffs = SWG_BUFF_LIMITS.maxBuffs,
    maxDebuffs = SWG_BUFF_LIMITS.maxDebuffs,
    maxStates = SWG_BUFF_LIMITS.maxStates,
    maxTotal = SWG_BUFF_LIMITS.maxTotal,
    blinkThresholdMs = SWG_BUFF_LIMITS.blinkThresholdMs,
    clock,
  } = {}) {
    this.#maxBuffs = toCap(maxBuffs, SWG_BUFF_LIMITS.maxBuffs, 0, 64);
    this.#maxDebuffs = toCap(maxDebuffs, SWG_BUFF_LIMITS.maxDebuffs, 0, 64);
    this.#maxStates = toCap(maxStates, SWG_BUFF_LIMITS.maxStates, 0, 128);
    this.#maxTotal = toCap(maxTotal, SWG_BUFF_LIMITS.maxTotal, 1, 256);
    this.#blinkThresholdMs = Math.max(0, Number.isFinite(safeNum(blinkThresholdMs)) ? safeNum(blinkThresholdMs) : SWG_BUFF_LIMITS.blinkThresholdMs);
    this.#readNow = makeMonotonicReader(clock);
  }

  get size() {
    return this.#entries.size;
  }

  upsert(entry, { now } = {}) {
    if (!entry || typeof entry !== 'object') return null;
    const id = sanitizeText(entry.id ?? '', 64);
    if (!id || FORBIDDEN_KEYS.has(id)) return null;

    const kind = VALID_BUFF_KINDS.has(entry.kind) ? entry.kind : 'buff';
    const t = this.#readNow(now);
    const appliedAtMs = Number.isFinite(entry.appliedAtMs) ? entry.appliedAtMs : t;

    let expiresAtMs = null;
    if (entry.expiresAtMs !== undefined && entry.expiresAtMs !== null) {
      const exp = safeNum(entry.expiresAtMs);
      if (!Number.isFinite(exp)) return null;
      if (exp <= t) {
        this.#entries.delete(id);
        return null;
      }
      expiresAtMs = exp;
    } else if (entry.durationMs !== undefined && entry.durationMs !== null) {
      const dur = safeNum(entry.durationMs);
      if (!Number.isFinite(dur) || dur <= 0) {
        this.#entries.delete(id);
        return null;
      }
      expiresAtMs = appliedAtMs + dur;
      if (!Number.isFinite(expiresAtMs)) return null;
      if (expiresAtMs <= t) {
        this.#entries.delete(id);
        return null;
      }
    }

    const group = sanitizeText(entry.group ?? id, 64) || id;
    const name = sanitizeText(entry.name ?? id, 128) || id;
    const icon = entry.icon ? sanitizeText(entry.icon, 128) : null;
    const stacks = clamp(Math.trunc(safeNum(entry.stacks) || 1), 1, SWG_BUFF_LIMITS.maxStacks);
    const priority = Number.isFinite(safeNum(entry.priority)) ? safeNum(entry.priority) : 0;
    const visible = entry.visible !== false;

    const normalized = {
      id,
      name,
      group,
      kind,
      stacks,
      priority,
      appliedAtMs,
      expiresAtMs,
      visible,
      icon,
    };

    if (!this.#entries.has(id) && this.#entries.size >= this.#maxTotal) {
      this.prune(t);
    }
    if (!this.#entries.has(id) && this.#entries.size >= this.#maxTotal) {
      // Evict lowest-priority entry to preserve bounded memory.
      let victim = null;
      for (const candidate of this.#entries.values()) {
        if (!victim || compareBuffEntries(candidate, victim) > 0) {
          victim = candidate;
        }
      }
      if (victim) this.#entries.delete(victim.id);
    }

    this.#entries.set(id, normalized);
    return Object.freeze({ ...normalized });
  }

  remove(id) {
    const key = sanitizeText(id ?? '', 64);
    if (!key) return false;
    return this.#entries.delete(key);
  }

  clear() {
    this.#entries.clear();
  }

  syncStates(stateNames = [], { now } = {}) {
    const t = this.#readNow(now);
    const desired = new Set();
    if (Array.isArray(stateNames)) {
      const limit = Math.min(stateNames.length, 64);
      for (let i = 0; i < limit; i += 1) {
        if (!Object.hasOwn(stateNames, i)) continue;
        const raw = stateNames[i];
        const name = sanitizeText(raw ?? '', 64);
        if (!name) continue;
        const id = `state:${name.toLowerCase().replace(/\s+/g, '_')}`;
        desired.add(id);
        this.upsert({
          id,
          name,
          group: 'state',
          kind: 'state',
          stacks: 1,
          priority: 0,
          appliedAtMs: t,
          expiresAtMs: null,
          visible: true,
        }, { now: t });
      }
    }
    for (const [id, entry] of this.#entries) {
      if (entry.kind === 'state' && id.startsWith('state:') && !desired.has(id)) {
        this.#entries.delete(id);
      }
    }
  }

  prune(now) {
    const t = this.#readNow(now);
    let removed = 0;
    for (const [id, entry] of this.#entries) {
      if (entry.expiresAtMs !== null && t >= entry.expiresAtMs) {
        this.#entries.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  getDisplay({ now, includeHidden = false } = {}) {
    const t = this.#readNow(now);
    this.prune(t);

    const allBuffs = [];
    const allDebuffs = [];
    const allStates = [];

    for (const entry of this.#entries.values()) {
      if (!includeHidden && !entry.visible) continue;
      if (entry.kind === 'debuff') allDebuffs.push(entry);
      else if (entry.kind === 'state') allStates.push(entry);
      else allBuffs.push(entry);
    }

    allBuffs.sort(compareBuffEntries);
    allDebuffs.sort(compareBuffEntries);
    allStates.sort(compareBuffEntries);

    const project = (entry, slotIndex) => {
      const remainingMs = entry.expiresAtMs === null ? null : Math.max(0, entry.expiresAtMs - t);
      return Object.freeze({
        ...entry,
        slotIndex,
        remainingMs,
        blinking: remainingMs !== null && remainingMs <= this.#blinkThresholdMs,
      });
    };

    const buffs = allBuffs.slice(0, this.#maxBuffs).map((e, i) => project(e, i));
    const debuffs = allDebuffs
      .slice(0, this.#maxDebuffs)
      .map((e, i) => project(e, this.#maxBuffs + i));
    const states = allStates.slice(0, this.#maxStates).map((e, i) => project(e, i));

    return Object.freeze({
      buffs: Object.freeze(buffs),
      debuffs: Object.freeze(debuffs),
      states: Object.freeze(states),
      slots: Object.freeze([...buffs, ...debuffs]),
      overflowBuffs: Math.max(0, allBuffs.length - this.#maxBuffs),
      overflowDebuffs: Math.max(0, allDebuffs.length - this.#maxDebuffs),
      overflowStates: Math.max(0, allStates.length - this.#maxStates),
      updateFrequencyMs: SWG_BUFF_LIMITS.updateFrequencyMs,
    });
  }
}

// ---------------------------------------------------------------------------
// 3. GroundRadarModel (SwgCuiGroundRadar & BlipPane)
// ---------------------------------------------------------------------------
export class GroundRadarModel {
  #range;
  #minRange;
  #maxRange;
  #orientation;
  #radiusPx;
  #clampFactor;
  #verticalClip;
  #showNpcs;
  #showCorpses;
  #showObjects;

  constructor({
    range = SWG_RADAR_LIMITS.defaultRange,
    minRange = SWG_RADAR_LIMITS.minRange,
    maxRange = SWG_RADAR_LIMITS.maxRange,
    orientation = 'north-up',
    radiusPx = 100,
    clampFactor = SWG_RADAR_LIMITS.clampFactor,
    verticalClip = SWG_RADAR_LIMITS.verticalClip,
    showNpcs = true,
    showCorpses = true,
    showObjects = true,
  } = {}) {
    this.#minRange = Math.max(1, Number.isFinite(minRange) ? minRange : SWG_RADAR_LIMITS.minRange);
    this.#maxRange = Math.max(this.#minRange, Number.isFinite(maxRange) ? maxRange : SWG_RADAR_LIMITS.maxRange);
    this.#range = clamp(safeNum(range), this.#minRange, this.#maxRange);
    this.#orientation = orientation === 'facing-up' ? 'facing-up' : 'north-up';
    this.#radiusPx = Math.max(1, Number.isFinite(radiusPx) ? radiusPx : 100);
    this.#clampFactor = clamp(safeNum(clampFactor), 0.1, 1);
    this.#verticalClip = Math.max(0, Number.isFinite(verticalClip) ? verticalClip : SWG_RADAR_LIMITS.verticalClip);
    this.#showNpcs = showNpcs !== false;
    this.#showCorpses = showCorpses !== false;
    this.#showObjects = showObjects !== false;
  }

  getRange() {
    return this.#range;
  }

  setRange(range) {
    this.#range = clamp(safeNum(range), this.#minRange, this.#maxRange);
    return this.#range;
  }

  zoomIn(factor = 0.5) {
    const f = Number.isFinite(factor) && factor > 0 && factor < 1 ? factor : 0.5;
    return this.setRange(this.#range * f);
  }

  zoomOut(factor = 2) {
    const f = Number.isFinite(factor) && factor > 1 ? factor : 2;
    return this.setRange(this.#range * f);
  }

  getOrientation() {
    return this.#orientation;
  }

  setOrientation(mode) {
    this.#orientation = mode === 'facing-up' ? 'facing-up' : 'north-up';
    return this.#orientation;
  }

  classifyBlip(entity) {
    if (!entity || typeof entity !== 'object') return 'other';
    if (entity.isWaypoint || entity.kind === 'waypoint') return 'waypoint';
    if (entity.isCorpse || entity.kind === 'corpse') return 'corpse';
    if (entity.isGroupMember || entity.kind === 'group') return 'group';
    if (entity.isPlayer || entity.kind === 'player') return 'player';
    if (entity.isStructure || entity.kind === 'structure') return 'structure';
    if (entity.isNpc || entity.kind === 'npc') return 'npc';
    if (entity.isCreature || entity.kind === 'creature') return 'creature';

    const template = typeof entity.template === 'string' ? entity.template.toLowerCase() : '';
    if (template.includes('/waypoint/')) return 'waypoint';
    if (template.includes('/building/') || template.includes('/installation/') || template.includes('/structure/')) {
      return 'structure';
    }
    if (template.includes('/creature/player/')) return 'player';
    if (template.includes('/creature/npc/')) return 'npc';
    if (template.includes('/creature/') || template.includes('/mobile/')) return 'creature';
    return 'other';
  }

  projectEntity(viewer, entity, { lookAtKey = null, intendedKey = null } = {}) {
    if (!viewer || !entity) return null;
    if (!Number.isFinite(viewer.x) || !Number.isFinite(viewer.z)) return null;
    if (!Number.isFinite(entity.x) || !Number.isFinite(entity.z)) return null;

    const kind = this.classifyBlip(entity);
    if (kind === 'npc' && !this.#showNpcs) return null;
    if (kind === 'corpse' && !this.#showCorpses) return null;
    if (kind === 'other' && !this.#showObjects) return null;

    const viewerY = Number.isFinite(viewer.y) ? viewer.y : 0;
    const entityY = Number.isFinite(entity.y) ? entity.y : viewerY;
    const verticalDelta = entityY - viewerY;
    const key = isPlainKey(entity.key) ? entity.key : null;
    const isLookAtTarget = key !== null && key === lookAtKey;
    const isIntendedTarget = key !== null && key === intendedKey;
    const isTarget = isLookAtTarget || isIntendedTarget;

    if (
      this.#verticalClip > 0 &&
      kind !== 'waypoint' &&
      kind !== 'player' &&
      kind !== 'group' &&
      !isTarget &&
      Math.abs(verticalDelta) > this.#verticalClip
    ) {
      return null;
    }

    const dx = entity.x - viewer.x;
    const dz = entity.z - viewer.z;
    const distance = Math.hypot(dx, dz);
    const distance3d = Math.hypot(dx, verticalDelta, dz);
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || !Number.isFinite(verticalDelta) ||
        !Number.isFinite(distance) || !Number.isFinite(distance3d)) {
      return null;
    }
    const viewerYaw = Number.isFinite(viewer.yaw) ? viewer.yaw : 0;

    // Bearing clockwise from +Z (North): 0 = N, pi/2 = E, pi = S, 3pi/2 = W.
    const bearing = distance === 0 ? 0 : normalizeAngle(Math.atan2(dx, dz));
    const relativeBearing = distance === 0 ? 0 : normalizeSignedAngle(bearing - viewerYaw);

    const outOfRange = distance > this.#range;
    const clamped = outOfRange;
    const projDist = clamped ? this.#range * this.#clampFactor : distance;
    const scale = distance === 0 ? 0 : projDist / distance;
    const pdx = dx * scale;
    const pdz = dz * scale;

    // Matches SwgCuiGroundRadar_BlipPane.cpp convertToWidgetSpace rotation:
    //   x =  dx * cos(a) - dz * sin(a)
    //   y = -dx * sin(a) - dz * cos(a)
    const angle = this.#orientation === 'facing-up' ? viewerYaw : 0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const screenXWorld = pdx * cosA - pdz * sinA;
    const screenYWorld = -pdx * sinA - pdz * cosA;

    const nx = (this.#range > 0 ? screenXWorld / this.#range : 0) || 0;
    const ny = (this.#range > 0 ? screenYWorld / this.#range : 0) || 0;
    const px = (nx * this.#radiusPx) || 0;
    const py = (ny * this.#radiusPx) || 0;

    return Object.freeze({
      key,
      kind,
      label: entity.label ? sanitizeText(entity.label, 64) : null,
      distance,
      distance3d,
      verticalDelta,
      bearing,
      relativeBearing,
      nx,
      ny,
      px,
      py,
      clamped,
      outOfRange,
      isTarget,
      isLookAtTarget,
      isIntendedTarget,
    });
  }

  projectAll(viewer, entities = [], { maxBlips = SWG_RADAR_LIMITS.maxBlips, lookAtKey = null, intendedKey = null } = {}) {
    if (!Array.isArray(entities)) return Object.freeze([]);
    const cap = toCap(maxBlips, SWG_RADAR_LIMITS.maxBlips, 0, 1024);
    const projected = [];
    for (let i = 0; i < entities.length; i += 1) {
      if (!Object.hasOwn(entities, i)) continue;
      const blip = this.projectEntity(viewer, entities[i], { lookAtKey, intendedKey });
      if (blip) projected.push(blip);
    }
    // Keep targets, waypoints, and nearest blips if capped.
    projected.sort((a, b) => {
      const aPri = a.isTarget ? 0 : a.kind === 'waypoint' ? 1 : a.kind === 'group' ? 2 : 3;
      const bPri = b.isTarget ? 0 : b.kind === 'waypoint' ? 1 : b.kind === 'group' ? 2 : 3;
      if (aPri !== bPri) return aPri - bPri;
      return a.distance - b.distance;
    });
    return Object.freeze(projected.slice(0, cap));
  }
}

// ---------------------------------------------------------------------------
// 4. CombatTargetModel (SwgCuiTargets, SwgCuiHudWindowManagerGround, SwgCuiStatusGround)
// ---------------------------------------------------------------------------
export function safePoolRatio(current, maximum) {
  const maxNum = safeNum(maximum);
  const curNum = safeNum(current);
  const safeMax = Number.isFinite(maxNum) && maxNum > 0 ? maxNum : 0;
  const safeCur = Number.isFinite(curNum) ? Math.max(0, curNum) : 0;
  if (safeMax === 0) {
    return Object.freeze({
      current: safeCur,
      maximum: 0,
      ratio: 0,
      percent: 0,
      valid: false,
      overfilled: false,
    });
  }
  const rawRatio = safeCur / safeMax;
  const ratio = clamp(rawRatio, 0, 1);
  return Object.freeze({
    current: safeCur,
    maximum: safeMax,
    ratio,
    percent: Math.round(ratio * 1000) / 10,
    valid: true,
    overfilled: rawRatio > 1,
  });
}

function normalizeTargetView(input) {
  if (!input || typeof input !== 'object') return null;
  if (!isPlainKey(input.key)) return null;

  const derived = statusOf(input);
  const posture =
    typeof input.posture === 'string'
      ? sanitizeText(input.posture, 32) || undefined
      : derived.posture;

  const poolFor = (name, idx, explicit) => {
    const hamItem = Array.isArray(input.ham)
      ? (Object.hasOwn(input.ham, idx) ? input.ham[idx] : undefined)
      : input.ham?.[idx];
    const cur = explicit?.current ?? hamItem?.current ?? derived.pools[idx]?.current;
    const max = explicit?.maximum ?? hamItem?.maximum ?? derived.pools[idx]?.maximum;
    return Object.freeze({ name, ...safePoolRatio(cur, max) });
  };

  const health = poolFor('Health', 0, input.pools?.health ?? input.health);
  const action = poolFor('Action', 1, input.pools?.action ?? input.action);

  const active = Array.isArray(input.active)
    ? input.active.slice(0, 64).map((x) => sanitizeText(x, 32)).filter(Boolean)
    : derived.active;

  const deadByPosture = posture === 'Dead';
  const alive = input.alive !== undefined ? Boolean(input.alive) : !deadByPosture;
  const invulnerable = Boolean(input.invulnerable);
  const targetable = input.targetable !== false;
  const inCombat = Boolean(input.inCombat || active.includes('In combat'));
  const rawLevel = safeNum(input.level);
  const truncLevel = Number.isFinite(rawLevel) ? Math.trunc(rawLevel) : NaN;
  const level = truncLevel > 0 ? truncLevel : undefined;
  const distance = Number.isFinite(safeNum(input.distance)) && safeNum(input.distance) >= 0 ? safeNum(input.distance) : null;

  const secondaryRef = input.target ? normalizeTargetSummary(input.target) : null;

  return Object.freeze({
    key: input.key,
    name: sanitizeText(input.name ?? 'Unknown', 64) || 'Unknown',
    posture: posture ?? null,
    level: level ?? null,
    inCombat,
    active: Object.freeze(active),
    alive,
    invulnerable,
    targetable,
    distance,
    pools: Object.freeze({ health, action }),
    ham: Object.freeze([health, action]),
    target: secondaryRef,
  });
}

function normalizeTargetSummary(input) {
  if (!input || typeof input !== 'object' || !isPlainKey(input.key)) return null;
  const derived = statusOf(input);
  const health = Object.freeze({
    name: 'Health',
    ...safePoolRatio(input.health?.current ?? input.pools?.health?.current ?? derived.pools[0]?.current,
      input.health?.maximum ?? input.pools?.health?.maximum ?? derived.pools[0]?.maximum),
  });
  return Object.freeze({
    key: input.key,
    name: sanitizeText(input.name ?? 'Unknown', 64) || 'Unknown',
    posture: typeof input.posture === 'string' ? sanitizeText(input.posture, 32) || null : (derived.posture ?? null),
    alive: input.alive !== undefined ? Boolean(input.alive) : derived.posture !== 'Dead',
    pools: Object.freeze({ health }),
  });
}

const VALID_SECONDARY_MODES = new Set(['none', 'lookAt', 'targetOfTarget']);

export class CombatTargetModel {
  #lookAt = null;
  #intended = null;
  #inCombat = false;
  #autoAttack = false;
  #secondaryMode;

  constructor({ secondaryTargetMode = 'lookAt' } = {}) {
    this.#secondaryMode = VALID_SECONDARY_MODES.has(secondaryTargetMode) ? secondaryTargetMode : 'lookAt';
  }

  setLookAtTarget(target) {
    this.#lookAt = target ? normalizeTargetView(target) : null;
    return this.#lookAt;
  }

  setIntendedTarget(target) {
    this.#intended = target ? normalizeTargetView(target) : null;
    return this.#intended;
  }

  // Matches SwgCuiHudAction.cpp: promoting look-at target to intended target.
  promoteLookAtToIntended() {
    if (!this.#lookAt) return false;
    this.#intended = this.#lookAt;
    return true;
  }

  clearLookAtTarget() {
    this.#lookAt = null;
  }

  clearIntendedTarget() {
    this.#intended = null;
  }

  clearAll() {
    this.#lookAt = null;
    this.#intended = null;
    this.#autoAttack = false;
  }

  setCombatState(inCombat, { autoAttack } = {}) {
    this.#inCombat = Boolean(inCombat);
    if (autoAttack !== undefined) this.#autoAttack = Boolean(autoAttack);
    if (!this.#inCombat) this.#autoAttack = false;
  }

  setSecondaryTargetMode(mode) {
    if (!VALID_SECONDARY_MODES.has(mode)) return false;
    this.#secondaryMode = mode;
    return true;
  }

  getSnapshot() {
    let secondary = null;
    if (this.#secondaryMode === 'lookAt') {
      secondary = this.#lookAt;
    } else if (this.#secondaryMode === 'targetOfTarget') {
      secondary = this.#intended?.target ?? null;
    }

    const sameTarget = Boolean(this.#lookAt && this.#intended && this.#lookAt.key === this.#intended.key);
    const canAttackIntended = Boolean(
      this.#intended &&
      this.#intended.alive &&
      !this.#intended.invulnerable &&
      this.#intended.targetable,
    );

    return Object.freeze({
      lookAt: this.#lookAt,
      intended: this.#intended,
      secondary,
      secondaryTargetMode: this.#secondaryMode,
      sameTarget,
      inCombat: this.#inCombat,
      autoAttack: this.#autoAttack,
      canAttackIntended,
    });
  }
}

// ---------------------------------------------------------------------------
// 5. InventoryActionBuilder (lib/inventory.js opaque local lifetime keys)
// ---------------------------------------------------------------------------
function fail(code, error) {
  return Object.freeze({ ok: false, code, error });
}

export class InventoryActionBuilder {
  #items = new Map();
  #hasBag = false;
  #seq = 0;

  constructor(snapshot) {
    if (snapshot) this.updateSnapshot(snapshot);
  }

  get itemCount() {
    return this.#items.size;
  }

  updateSnapshot(snapshot) {
    this.#items.clear();
    this.#hasBag = Boolean(snapshot?.bag);
    const rows = Array.isArray(snapshot?.items) ? snapshot.items : [];
    for (let i = 0; i < rows.length; i += 1) {
      if (this.#items.size >= MAX_INVENTORY_ITEMS) break;
      if (!Object.hasOwn(rows, i)) continue;
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;
      if (!isPlainKey(row.key)) continue;
      if (row.template && SPECIAL_CONTAINER_TEMPLATE_RE.test(safeStr(row.template))) continue;

      const parent = row.parent === 'worn' || row.parent === 'bag'
        ? row.parent
        : isPlainKey(row.parent) ? row.parent : null;
      if (!parent) continue;

      const slots = Array.isArray(row.slots)
        ? row.slots.filter((s) => typeof s === 'string' && SAFE_SLOT_RE.test(s) && !FORBIDDEN_KEYS.has(s))
        : [];
      const quantity = Number.isInteger(row.quantity) && row.quantity >= 0 ? row.quantity : null;
      const container = Boolean(row.container);
      const locked = Boolean(row.locked);

      this.#items.set(row.key, Object.freeze({
        key: row.key,
        parent,
        slots: Object.freeze(slots),
        quantity,
        container,
        locked,
      }));
    }
    return this.#items.size;
  }

  buildEquip(itemKey, slot) {
    const item = this.#requireItem(itemKey);
    if (!item.ok) return item;
    if (item.value.locked) return fail('item_locked', 'Item is locked.');
    if (!item.value.slots.length) return fail('not_equippable', 'Item has no valid equipment slots.');

    let chosenSlot = slot;
    if (chosenSlot === undefined || chosenSlot === null) {
      chosenSlot = item.value.slots[0];
    } else if (typeof chosenSlot !== 'string' || !SAFE_SLOT_RE.test(chosenSlot) || FORBIDDEN_KEYS.has(chosenSlot)) {
      return fail('invalid_slot', 'Equipment slot name is invalid.');
    } else if (!item.value.slots.includes(chosenSlot)) {
      return fail('slot_not_allowed', 'Item cannot be equipped in that slot.');
    }

    if (item.value.parent === 'worn' && item.value.slots.length === 1 && item.value.slots[0] === chosenSlot) {
      return fail('already_equipped', 'Item is already equipped.');
    }

    return this.#ok({ type: 'equip', itemKey: item.value.key, slot: chosenSlot });
  }

  buildUnequip(itemKey, targetContainerKey = 'bag') {
    const item = this.#requireItem(itemKey);
    if (!item.ok) return item;
    if (item.value.locked) return fail('item_locked', 'Item is locked.');
    if (item.value.parent !== 'worn') return fail('not_equipped', 'Item is not currently worn.');

    const target = this.#validateContainerTarget(item.value.key, targetContainerKey);
    if (!target.ok) return target;

    return this.#ok({ type: 'unequip', itemKey: item.value.key, targetContainerKey: target.value });
  }

  buildMove(itemKey, targetContainerKey, { quantity } = {}) {
    const item = this.#requireItem(itemKey);
    if (!item.ok) return item;
    if (item.value.locked) return fail('item_locked', 'Item is locked.');

    const target = this.#validateContainerTarget(item.value.key, targetContainerKey);
    if (!target.ok) return target;
    if (item.value.parent === target.value) {
      return fail('same_container', 'Item is already in that container.');
    }

    const qty = this.#validateQuantity(item.value, quantity);
    if (!qty.ok) return qty;

    const payload = { type: 'move', itemKey: item.value.key, targetContainerKey: target.value };
    if (qty.value !== undefined) payload.quantity = qty.value;
    return this.#ok(payload);
  }

  buildDrop(itemKey, { quantity, confirmed = false } = {}) {
    const item = this.#requireItem(itemKey);
    if (!item.ok) return item;
    if (item.value.locked) return fail('item_locked', 'Item is locked.');
    if (confirmed !== true) {
      return fail('confirmation_required', 'Dropping an item requires explicit confirmation.');
    }

    const qty = this.#validateQuantity(item.value, quantity);
    if (!qty.ok) return qty;

    const payload = { type: 'drop', itemKey: item.value.key, confirmed: true };
    if (qty.value !== undefined) payload.quantity = qty.value;
    return this.#ok(payload);
  }

  #requireItem(itemKey) {
    if (!isPlainKey(itemKey)) {
      return fail('invalid_key', 'Item key must be an opaque local lifetime key.');
    }
    const item = this.#items.get(itemKey);
    if (!item) {
      return fail('unknown_item', 'Item key is not present in the current inventory snapshot.');
    }
    return { ok: true, value: item };
  }

  #validateContainerTarget(itemKey, targetContainerKey) {
    if (targetContainerKey === 'bag') {
      if (!this.#hasBag) return fail('missing_bag', 'Character inventory bag is unavailable.');
      return { ok: true, value: 'bag' };
    }
    if (!isPlainKey(targetContainerKey)) {
      return fail('invalid_container_key', 'Target container key is invalid.');
    }
    if (targetContainerKey === itemKey) {
      return fail('circular_move', 'Cannot move an item into itself.');
    }
    const container = this.#items.get(targetContainerKey);
    if (!container) {
      return fail('unknown_container', 'Target container is not present in the current inventory snapshot.');
    }
    if (!container.container) {
      return fail('not_a_container', 'Target item is not a container.');
    }
    // Walk up ancestor chain to prevent moving a container inside its own descendant.
    const seen = new Set();
    let cursor = container.parent;
    while (cursor && cursor !== 'bag' && cursor !== 'worn' && !seen.has(cursor)) {
      if (cursor === itemKey) {
        return fail('circular_move', 'Cannot move a container into its own descendant.');
      }
      seen.add(cursor);
      cursor = this.#items.get(cursor)?.parent ?? null;
    }
    return { ok: true, value: targetContainerKey };
  }

  #validateQuantity(item, quantity) {
    if (quantity === undefined || quantity === null) return { ok: true, value: undefined };
    const q = safeNum(quantity);
    if (!Number.isInteger(q) || q <= 0) {
      return fail('invalid_quantity', 'Quantity must be a positive integer.');
    }
    if (item.quantity !== null && q > item.quantity) {
      return fail('quantity_exceeds_stack', 'Requested quantity exceeds item stack count.');
    }
    return { ok: true, value: q };
  }

  #ok(commandFields) {
    this.#seq += 1;
    return Object.freeze({
      ok: true,
      command: Object.freeze({ ...commandFields, seq: this.#seq }),
    });
  }
}

// ---------------------------------------------------------------------------
// 6. ToolbarSlotModel (SwgCuiToolbar)
// ---------------------------------------------------------------------------
export class ToolbarSlotModel {
  #paneCount;
  #slotsPerPane;
  #currentPane = 0;
  #panes;
  #cooldowns;
  #maxMacroLength;
  #maxLabelLength;

  constructor({
    paneCount = SWG_TOOLBAR_LIMITS.defaultPaneCount,
    slotsPerPane = SWG_TOOLBAR_LIMITS.defaultSlotsPerPane,
    cooldowns = null,
    maxMacroLength = SWG_MACRO_LIMITS.maxLength,
    maxLabelLength = SWG_MACRO_LIMITS.maxLabelLength,
  } = {}) {
    this.#paneCount = clamp(
      Math.trunc(finiteOr(paneCount, SWG_TOOLBAR_LIMITS.defaultPaneCount)),
      1,
      SWG_TOOLBAR_LIMITS.maxPaneCount,
    );
    this.#slotsPerPane = clamp(
      Math.trunc(finiteOr(slotsPerPane, SWG_TOOLBAR_LIMITS.defaultSlotsPerPane)),
      1,
      SWG_TOOLBAR_LIMITS.maxSlotsPerPane,
    );
    this.#cooldowns = cooldowns instanceof HudCooldownTracker ? cooldowns : null;
    this.#maxMacroLength = clamp(
      Math.trunc(finiteOr(maxMacroLength, SWG_MACRO_LIMITS.maxLength)),
      1,
      1024,
    );
    this.#maxLabelLength = clamp(
      Math.trunc(finiteOr(maxLabelLength, SWG_MACRO_LIMITS.maxLabelLength)),
      1,
      128,
    );
    this.#panes = Array.from({ length: this.#paneCount }, () => new Array(this.#slotsPerPane).fill(null));
  }

  get paneCount() {
    return this.#paneCount;
  }

  get slotsPerPane() {
    return this.#slotsPerPane;
  }

  getCurrentPane() {
    return this.#currentPane;
  }

  switchPane(pane) {
    if (!Number.isInteger(pane) || pane < 0 || pane >= this.#paneCount) return false;
    this.#currentPane = pane;
    return true;
  }

  nextPane() {
    this.#currentPane = (this.#currentPane + 1) % this.#paneCount;
    return this.#currentPane;
  }

  prevPane() {
    this.#currentPane = (this.#currentPane - 1 + this.#paneCount) % this.#paneCount;
    return this.#currentPane;
  }

  setSlot(pane, slot, binding) {
    if (!this.#inBounds(pane, slot)) return fail('out_of_bounds', 'Toolbar pane or slot index is out of bounds.');
    const normalized = this.#normalizeBinding(binding);
    if (!normalized.ok) return normalized;
    this.#panes[pane][slot] = normalized.value;
    return Object.freeze({ ok: true, binding: normalized.value });
  }

  getSlot(pane, slot) {
    if (!this.#inBounds(pane, slot)) return null;
    return this.#panes[pane][slot];
  }

  clearSlot(pane, slot) {
    if (!this.#inBounds(pane, slot)) return false;
    const had = this.#panes[pane][slot] !== null;
    this.#panes[pane][slot] = null;
    return had;
  }

  swapSlots(paneA, slotA, paneB, slotB) {
    if (!this.#inBounds(paneA, slotA) || !this.#inBounds(paneB, slotB)) return false;
    const tmp = this.#panes[paneA][slotA];
    this.#panes[paneA][slotA] = this.#panes[paneB][slotB];
    this.#panes[paneB][slotB] = tmp;
    return true;
  }

  getSlotCooldown(pane, slot, { now } = {}) {
    const binding = this.getSlot(pane, slot);
    if (!binding || !this.#cooldowns) {
      return Object.freeze({
        ...readyCooldownState(null),
        blockedByGlobal: false,
        blockingGroup: null,
      });
    }
    const groups = [];
    if (binding.cooldownGroup !== null) groups.push(binding.cooldownGroup);
    if (binding.cooldownGroup2 !== null) groups.push(binding.cooldownGroup2);
    return this.#cooldowns.getCombinedState(groups, {
      includeGlobal: binding.includeGlobalCooldown,
      now,
    });
  }

  isSlotReady(pane, slot, opts) {
    return this.getSlotCooldown(pane, slot, opts).ready;
  }

  getPaneSnapshot(pane = this.#currentPane, { now } = {}) {
    if (!Number.isInteger(pane) || pane < 0 || pane >= this.#paneCount) return Object.freeze([]);
    const out = this.#panes[pane].map((binding, slot) => Object.freeze({
      pane,
      slot,
      binding,
      cooldown: binding ? this.getSlotCooldown(pane, slot, { now }) : null,
    }));
    return Object.freeze(out);
  }

  #inBounds(pane, slot) {
    return (
      Number.isInteger(pane) &&
      Number.isInteger(slot) &&
      pane >= 0 &&
      pane < this.#paneCount &&
      slot >= 0 &&
      slot < this.#slotsPerPane
    );
  }

  #normalizeBinding(binding) {
    if (!binding || typeof binding !== 'object') {
      return fail('invalid_binding', 'Toolbar binding must be an object.');
    }
    const kind = binding.kind;
    const label = binding.label ? sanitizeText(binding.label, this.#maxLabelLength) || null : null;
    const icon = binding.icon ? sanitizeText(binding.icon, 128) || null : null;
    const cooldownGroup = binding.cooldownGroup !== undefined && binding.cooldownGroup !== null
      ? normalizeCooldownGroup(binding.cooldownGroup)
      : null;
    const cooldownGroup2 = binding.cooldownGroup2 !== undefined && binding.cooldownGroup2 !== null
      ? normalizeCooldownGroup(binding.cooldownGroup2)
      : null;
    const includeGlobalCooldown = binding.includeGlobalCooldown !== false;

    if (kind === 'action') {
      if (typeof binding.actionId !== 'string' || !SAFE_ACTION_ID_RE.test(binding.actionId) || FORBIDDEN_KEYS.has(binding.actionId)) {
        return fail('invalid_action_id', 'Action ID contains invalid characters or length.');
      }
      return {
        ok: true,
        value: Object.freeze({
          kind: 'action',
          actionId: binding.actionId,
          label,
          icon,
          cooldownGroup,
          cooldownGroup2,
          includeGlobalCooldown,
        }),
      };
    }

    if (kind === 'item') {
      if (!isPlainKey(binding.itemKey)) {
        return fail('invalid_item_key', 'Item binding must use an opaque local lifetime key.');
      }
      return {
        ok: true,
        value: Object.freeze({
          kind: 'item',
          itemKey: binding.itemKey,
          label,
          icon,
          cooldownGroup,
          cooldownGroup2,
          includeGlobalCooldown,
        }),
      };
    }

    if (kind === 'macro') {
      const text = sanitizeMacroText(binding.text, this.#maxMacroLength);
      if (!text) {
        return fail('empty_macro', 'Macro text is empty after sanitization.');
      }
      return {
        ok: true,
        value: Object.freeze({
          kind: 'macro',
          text,
          label,
          icon,
          cooldownGroup,
          cooldownGroup2,
          includeGlobalCooldown,
        }),
      };
    }

    return fail('invalid_kind', 'Unsupported toolbar binding kind.');
  }
}
