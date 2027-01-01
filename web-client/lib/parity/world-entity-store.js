// Pure, bounded, security-hardened unified entity store for SWG parity (Tiers 0-7).
// Zero-dependency browser/Node-safe ESM (no DOM or Node-only APIs).
// Compatible with lib/entities.js NetworkId string convention and wrap-aware
// uint32 motion ordering, adding opaque lifetime resolution, cycle-safe
// container graph, typed subsystem slots, warp detection, and spatial queries.

export const SUBSYSTEM_SLOTS = Object.freeze([
  'details',
  'baselines',
  'attributes',
  'effects',
  'pvp',
  'posture',
  'states',
  'ship',
  'mission',
  'waypoint',
]);

const SUBSYSTEM_SLOT_SET = new Set(SUBSYSTEM_SLOTS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_MAX_ENTITIES = 50000;
const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_CHILDREN = 4096;
const DEFAULT_WARP_DISTANCE = 32;
const UINT32_HALF = 0x80000000;
const INT64_MIN = -(1n << 63n);
const UINT64_MAX = (1n << 64n) - 1n;

function clampInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function asOptions(options) {
  return options && typeof options === 'object' ? options : {};
}

function parseCanonicalId(value, allowZero = false) {
  let n;
  if (typeof value === 'string') {
    if (!/^-?\d{1,20}$/.test(value)) return null;
    n = BigInt(value);
  } else if (typeof value === 'bigint') {
    n = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
    n = BigInt(value);
  } else {
    return null;
  }
  if (n < INT64_MIN || n > UINT64_MAX) return null;
  if (n === 0n) return allowZero ? '0' : null;
  return n.toString();
}

function normalizeId(value, allowZero = false) {
  if (value === null || value === undefined || value === '') {
    return allowZero ? '0' : null;
  }
  return parseCanonicalId(value, allowZero);
}

function cloneValue(value, depth = 0, seen = new Set()) {
  if (depth > 16) return null;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  if (value instanceof Uint8Array) {
    try {
      const backing = value.buffer;
      if (!backing || backing.detached) return null;
      return Uint8Array.from(value);
    } catch {
      return null;
    }
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        out[i] = Object.hasOwn(value, i) ? cloneValue(value[i], depth + 1, seen) : undefined;
      }
      return out;
    }
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value.entries()) {
        if (typeof k === 'symbol') continue;
        let key;
        try {
          key = String(k);
        } catch {
          continue;
        }
        if (FORBIDDEN_KEYS.has(key)) continue;
        Object.defineProperty(out, key, {
          value: cloneValue(v, depth + 1, seen),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    if (value instanceof Set) {
      return [...value].map((item) => cloneValue(item, depth + 1, seen));
    }
    const out = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: cloneValue(value[key], depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function cloneVec3(v) {
  return v ? { x: v.x, y: v.y, z: v.z } : null;
}

function cloneQuat(q) {
  return q ? { x: q.x, y: q.y, z: q.z, w: q.w } : null;
}

function validVec3(v) {
  return (
    v &&
    typeof v === 'object' &&
    typeof v.x === 'number' && Number.isFinite(v.x) &&
    typeof v.y === 'number' && Number.isFinite(v.y) &&
    typeof v.z === 'number' && Number.isFinite(v.z)
  );
}

function validQuat(q) {
  return (
    q &&
    typeof q === 'object' &&
    typeof q.x === 'number' && Number.isFinite(q.x) &&
    typeof q.y === 'number' && Number.isFinite(q.y) &&
    typeof q.z === 'number' && Number.isFinite(q.z) &&
    typeof q.w === 'number' && Number.isFinite(q.w)
  );
}

function emptySubsystems() {
  const obj = {};
  for (const slot of SUBSYSTEM_SLOTS) obj[slot] = null;
  return obj;
}

export class ParityEntityStore {
  #maxEntities;
  #maxDepth;
  #maxChildren;
  #defaultWarpDistance;
  #nextLife = 0;
  #items = new Map();
  #byLife = new Map();
  #children = new Map();
  #cellIndex = new Map();
  #activeCount = 0;
  #destroyedCount = 0;

  constructor(options) {
    const {
      maxEntities = DEFAULT_MAX_ENTITIES,
      maxDepth = DEFAULT_MAX_DEPTH,
      maxChildren = DEFAULT_MAX_CHILDREN,
      warpDistance = DEFAULT_WARP_DISTANCE,
    } = asOptions(options);
    this.#maxEntities = clampInt(maxEntities, DEFAULT_MAX_ENTITIES, 1, 250000);
    this.#maxDepth = clampInt(maxDepth, DEFAULT_MAX_DEPTH, 1, 128);
    this.#maxChildren = clampInt(maxChildren, DEFAULT_MAX_CHILDREN, 1, 50000);
    this.#defaultWarpDistance =
      typeof warpDistance === 'number' && Number.isFinite(warpDistance) && warpDistance > 0
        ? warpDistance
        : DEFAULT_WARP_DISTANCE;
  }

  get size() {
    return this.#activeCount;
  }

  get totalStored() {
    return this.#items.size;
  }

  get lastLife() {
    return this.#nextLife;
  }

  #linkChild(item, parentId) {
    if (parentId === '0' || parentId === null) return;
    let group = this.#children.get(parentId);
    if (!group) {
      group = new Map();
      this.#children.set(parentId, group);
    }
    group.set(item.id, item);
  }

  #unlinkChild(item) {
    if (!item.parent || item.parent === '0') return;
    const group = this.#children.get(item.parent);
    if (group && group.delete(item.id) && group.size === 0) {
      this.#children.delete(item.parent);
    }
  }

  #linkCell(item, cellId) {
    const key = cellId ?? '0';
    let bucket = this.#cellIndex.get(key);
    if (!bucket) {
      bucket = new Map();
      this.#cellIndex.set(key, bucket);
    }
    bucket.set(item.id, item);
  }

  #unlinkCell(item) {
    const key = item.cell ?? '0';
    const bucket = this.#cellIndex.get(key);
    if (bucket && bucket.delete(item.id) && bucket.size === 0) {
      this.#cellIndex.delete(key);
    }
  }

  #wouldCreateCycle(entityId, candidateParentId) {
    let cur = candidateParentId;
    let steps = 0;
    while (cur && cur !== '0') {
      if (cur === entityId) return true;
      if (++steps > this.#maxDepth + 2) return true;
      const parentItem = this.#items.get(cur);
      cur = parentItem ? parentItem.parent : null;
    }
    return false;
  }

  #depthOf(entityId) {
    let depth = 0;
    let cur = this.#items.get(entityId)?.parent ?? null;
    while (cur && cur !== '0') {
      depth += 1;
      if (depth > this.#maxDepth + 1) return depth;
      cur = this.#items.get(cur)?.parent ?? null;
    }
    return depth;
  }

  #subtreeHeight(entityId) {
    const stack = [{ id: entityId, depth: 0 }];
    let maxSub = 0;
    while (stack.length > 0) {
      const { id, depth } = stack.pop();
      if (depth > maxSub) maxSub = depth;
      if (maxSub > this.#maxDepth) return maxSub;
      const group = this.#children.get(id);
      if (group) {
        for (const childId of group.keys()) {
          stack.push({ id: childId, depth: depth + 1 });
        }
      }
    }
    return maxSub;
  }

  #snapshot(item) {
    if (!item) return null;
    const subsystems = {};
    for (const slot of SUBSYSTEM_SLOTS) {
      subsystems[slot] = cloneValue(item.subsystems[slot]);
    }
    return {
      id: item.id,
      life: item.life,
      template: item.template,
      parent: item.parent,
      arrangement: item.arrangement,
      cell: item.cell,
      present: item.present,
      ready: item.ready,
      destroyed: item.destroyed,
      position: cloneVec3(item.position),
      rotation: cloneQuat(item.rotation),
      yaw: item.yaw,
      speed: item.speed,
      sequence: item.sequence,
      sampleAt: item.sampleAt,
      subsystems,
    };
  }

  #removeHard(item) {
    this.#unlinkChild(item);
    this.#unlinkCell(item);
    const kids = this.#children.get(item.id);
    if (kids) {
      for (const child of kids.values()) {
        child.parent = '0';
      }
      this.#children.delete(item.id);
    }
    this.#items.delete(item.id);
    this.#byLife.delete(item.life);
    if (item.destroyed) {
      this.#destroyedCount -= 1;
    } else if (item.present) {
      this.#activeCount -= 1;
    }
  }

  // Note: #nextLife is intentionally NEVER reset so opaque lifetimes are unique
  // across zone changes and destroy/respawn cycles.
  clear() {
    this.#items.clear();
    this.#byLife.clear();
    this.#children.clear();
    this.#cellIndex.clear();
    this.#activeCount = 0;
    this.#destroyedCount = 0;
  }

  spawn(options) {
    const {
      id,
      template = '',
      parent = '0',
      arrangement = null,
      cell = '0',
      position = null,
      rotation = null,
      yaw = 0,
      ready = false,
      at = 0,
    } = asOptions(options);
    const entityId = normalizeId(id);
    if (!entityId) return { ok: false, reason: 'invalidId' };
    const parentId = normalizeId(parent, true);
    if (parentId === null) return { ok: false, reason: 'invalidParent' };
    const cellId = normalizeId(cell, true);
    if (cellId === null) return { ok: false, reason: 'invalidCell' };
    if (position !== null && !validVec3(position)) return { ok: false, reason: 'invalidPosition' };
    if (rotation !== null && !validQuat(rotation)) return { ok: false, reason: 'invalidRotation' };
    if (typeof yaw !== 'number' || !Number.isFinite(yaw)) return { ok: false, reason: 'invalidYaw' };
    if (typeof at !== 'number' || !Number.isFinite(at)) return { ok: false, reason: 'invalidTime' };

    const existing = this.#items.get(entityId);
    if (parentId === entityId || this.#wouldCreateCycle(entityId, parentId)) {
      return { ok: false, reason: 'cycle' };
    }
    if (parentId !== '0') {
      const parentItem = this.#items.get(parentId);
      if (parentItem?.destroyed) {
        return { ok: false, reason: 'parentDestroyed' };
      }
      const parentGroup = this.#children.get(parentId);
      const occupied = parentGroup ? parentGroup.size - (existing?.parent === parentId ? 1 : 0) : 0;
      if (occupied >= this.#maxChildren) {
        return { ok: false, reason: 'maxChildrenReached' };
      }
      if (this.#depthOf(parentId) + 1 > this.#maxDepth) {
        return { ok: false, reason: 'maxDepthExceeded' };
      }
    }
    if (existing) {
      this.#removeHard(existing);
    }
    if (this.#items.size >= this.#maxEntities) {
      return { ok: false, reason: 'maxEntitiesReached' };
    }

    const life = ++this.#nextLife;
    const item = {
      id: entityId,
      life,
      template: typeof template === 'string' ? template.slice(0, 256) : '',
      parent: parentId,
      arrangement: Number.isInteger(arrangement) ? arrangement : null,
      cell: cellId,
      present: true,
      ready: Boolean(ready),
      destroyed: false,
      position: cloneVec3(position),
      rotation: cloneQuat(rotation),
      yaw,
      speed: 0,
      sequence: null,
      sampleAt: at,
      subsystems: emptySubsystems(),
    };
    this.#items.set(entityId, item);
    this.#byLife.set(life, item);
    this.#linkChild(item, parentId);
    this.#linkCell(item, cellId);
    this.#activeCount += 1;
    return { ok: true, id: entityId, life };
  }

  destroy(id, options) {
    const { soft = false, life } = asOptions(options);
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    if (!item) return { ok: false, reason: 'notFound' };
    if (life !== undefined && item.life !== life) return { ok: false, reason: 'staleLife' };
    if (!soft) {
      this.#removeHard(item);
      return { ok: true, evicted: true };
    }
    if (!item.destroyed) {
      this.#unlinkCell(item);
      item.destroyed = true;
      item.present = false;
      this.#activeCount -= 1;
      this.#destroyedCount += 1;
    }
    return { ok: true, evicted: false };
  }

  evictDestroyed() {
    let evicted = 0;
    for (const item of [...this.#items.values()]) {
      if (item.destroyed) {
        this.#removeHard(item);
        evicted += 1;
      }
    }
    return evicted;
  }

  setParent(id, parent, options) {
    const { arrangement, life } = asOptions(options);
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    if (!item || item.destroyed) return { ok: false, reason: 'notFound' };
    if (life !== undefined && item.life !== life) return { ok: false, reason: 'staleLife' };
    const parentId = normalizeId(parent, true);
    if (parentId === null) return { ok: false, reason: 'invalidParent' };
    if (parentId === item.parent) {
      if (arrangement !== undefined) {
        item.arrangement = Number.isInteger(arrangement) ? arrangement : null;
      }
      return { ok: true, changed: false };
    }
    if (parentId !== '0') {
      const parentItem = this.#items.get(parentId);
      if (parentItem?.destroyed) {
        return { ok: false, reason: 'parentDestroyed' };
      }
      if (this.#wouldCreateCycle(entityId, parentId)) {
        return { ok: false, reason: 'cycle' };
      }
      const parentGroup = this.#children.get(parentId);
      if (parentGroup && parentGroup.size >= this.#maxChildren) {
        return { ok: false, reason: 'maxChildrenReached' };
      }
      const newDepth = this.#depthOf(parentId) + 1 + this.#subtreeHeight(entityId);
      if (newDepth > this.#maxDepth) {
        return { ok: false, reason: 'maxDepthExceeded' };
      }
    }
    this.#unlinkChild(item);
    item.parent = parentId;
    item.arrangement = Number.isInteger(arrangement) ? arrangement : null;
    this.#linkChild(item, parentId);
    return { ok: true, changed: true, parent: parentId };
  }

  applyMotion(id, options) {
    const {
      sequence,
      resetSequence = false,
      position,
      rotation,
      speed = 0,
      yaw,
      parent,
      cell,
      at = 0,
      warpDistance = this.#defaultWarpDistance,
      life,
    } = asOptions(options);
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    if (!item || item.destroyed) return { ok: false, reason: 'notFound' };
    if (life !== undefined && item.life !== life) return { ok: false, reason: 'staleLife' };
    if (position !== undefined && !validVec3(position)) return { ok: false, reason: 'invalidPosition' };
    if (rotation !== undefined && !validQuat(rotation)) return { ok: false, reason: 'invalidRotation' };
    if (typeof speed !== 'number' || !Number.isFinite(speed)) return { ok: false, reason: 'invalidSpeed' };
    if (yaw !== undefined && (typeof yaw !== 'number' || !Number.isFinite(yaw))) {
      return { ok: false, reason: 'invalidYaw' };
    }
    if (typeof at !== 'number' || !Number.isFinite(at)) return { ok: false, reason: 'invalidTime' };

    let nextSequence = item.sequence;
    if (sequence !== undefined && sequence !== null) {
      if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0xffffffff) {
        return { ok: false, reason: 'invalidSequence' };
      }
      if (item.sequence !== null) {
        // Wrap-aware uint32 ordering matching lib/entities.js:58-59.
        const delta = (sequence - item.sequence) >>> 0;
        if (delta === 0 || delta >= UINT32_HALF) {
          return { ok: false, reason: 'staleSequence' };
        }
      }
      nextSequence = sequence >>> 0;
    } else if (sequence === null || resetSequence === true) {
      nextSequence = null;
    }

    let nextCell;
    if (cell !== undefined) {
      nextCell = normalizeId(cell, true);
      if (nextCell === null) return { ok: false, reason: 'invalidCell' };
    }

    if (parent !== undefined) {
      const parentResult = this.setParent(entityId, parent, { life: item.life });
      if (!parentResult.ok) return parentResult;
    }
    item.sequence = nextSequence;

    let cellChanged = false;
    if (nextCell !== undefined && nextCell !== item.cell) {
      this.#unlinkCell(item);
      item.cell = nextCell;
      this.#linkCell(item, nextCell);
      cellChanged = true;
    }

    let warped = false;
    if (position !== undefined) {
      if (!cellChanged && item.position && Number.isFinite(warpDistance) && warpDistance > 0) {
        const dist = Math.hypot(
          position.x - item.position.x,
          position.y - item.position.y,
          position.z - item.position.z,
        );
        if (dist > warpDistance) warped = true;
      }
      item.position = cloneVec3(position);
      item.sampleAt = at;
    }
    if (rotation !== undefined) item.rotation = cloneQuat(rotation);
    if (yaw !== undefined) item.yaw = yaw;
    item.speed = speed;
    return { ok: true, sequence: item.sequence, warped, cellChanged };
  }

  setSubsystem(id, slot, data, options) {
    const { life, merge = false } = asOptions(options);
    if (!SUBSYSTEM_SLOT_SET.has(slot)) return { ok: false, reason: 'invalidSlot' };
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    if (!item || item.destroyed) return { ok: false, reason: 'notFound' };
    if (life !== undefined && item.life !== life) return { ok: false, reason: 'staleLife' };
    if (merge && item.subsystems[slot] && typeof item.subsystems[slot] === 'object' && !Array.isArray(item.subsystems[slot]) && data && typeof data === 'object' && !Array.isArray(data)) {
      item.subsystems[slot] = { ...item.subsystems[slot], ...cloneValue(data) };
    } else {
      item.subsystems[slot] = cloneValue(data);
    }
    if (slot === 'baselines') item.ready = true;
    return { ok: true, slot, life: item.life };
  }

  getSubsystem(id, slot, options) {
    const { life } = asOptions(options);
    if (!SUBSYSTEM_SLOT_SET.has(slot)) return null;
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    if (!item || item.destroyed) return null;
    if (life !== undefined && item.life !== life) return null;
    return cloneValue(item.subsystems[slot]);
  }

  snapshotEntity(id) {
    const entityId = normalizeId(id);
    const item = entityId ? this.#items.get(entityId) : undefined;
    return this.#snapshot(item);
  }

  resolveByLife(life) {
    if (!Number.isInteger(life) || life <= 0) return null;
    const item = this.#byLife.get(life);
    if (!item || item.destroyed) return null;
    return this.#snapshot(item);
  }

  getChildren(id, options) {
    const { includeDestroyed = false } = asOptions(options);
    const entityId = normalizeId(id);
    const group = entityId ? this.#children.get(entityId) : undefined;
    if (!group) return [];
    const out = [];
    for (const child of group.values()) {
      if (!includeDestroyed && child.destroyed) continue;
      out.push(this.#snapshot(child));
    }
    return out;
  }

  queryInCell(cellId = '0', options) {
    const { limit = 1024, includeDestroyed = false } = asOptions(options);
    const key = normalizeId(cellId, true);
    if (key === null) return [];
    const bucket = this.#cellIndex.get(key);
    if (!bucket) return [];
    const cap = clampInt(limit, 1024, 0, 10000);
    const out = [];
    for (const item of bucket.values()) {
      if (out.length >= cap) break;
      if (!includeDestroyed && item.destroyed) continue;
      out.push(this.#snapshot(item));
    }
    return out;
  }

  queryInRadius(options) {
    const {
      x,
      y = 0,
      z,
      radius,
      cell = '0',
      limit = 1024,
      includeDestroyed = false,
      use3d = false,
    } = asOptions(options);
    if (
      ![x, y, z, radius].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
      radius < 0
    ) {
      return [];
    }
    const key = cell === null ? null : normalizeId(cell, true);
    if (cell !== null && key === null) return [];
    const source = key !== null ? (this.#cellIndex.get(key)?.values() ?? []) : this.#items.values();
    const hits = [];
    for (const item of source) {
      if (!includeDestroyed && item.destroyed) continue;
      if (!item.position) continue;
      const dx = item.position.x - x;
      const dy = use3d ? item.position.y - y : 0;
      const dz = item.position.z - z;
      const dist = use3d ? Math.hypot(dx, dy, dz) : Math.hypot(dx, dz);
      if (dist <= radius) {
        hits.push({ id: item.id, life: item.life, distance: dist, entity: this.#snapshot(item) });
      }
    }
    hits.sort((a, b) => a.distance - b.distance);
    const cap = clampInt(limit, 1024, 0, 10000);
    return hits.slice(0, cap);
  }

  stats() {
    return {
      activeCount: this.#activeCount,
      destroyedCount: this.#destroyedCount,
      totalStored: this.#items.size,
      maxEntities: this.#maxEntities,
      cellCount: this.#cellIndex.size,
      parentBuckets: this.#children.size,
      lastLife: this.#nextLife,
    };
  }
}
