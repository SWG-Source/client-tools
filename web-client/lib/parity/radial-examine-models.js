// Pure, bounded, security-hardened radial menu, examine attribute, slot arrangement,
// and waypoint models for SWG parity.
// Zero-dependency browser/Node-safe ESM (no DOM or Node-only APIs).
// Ground truth references:
//   - RADIAL_MENU_TYPES: native CuiMenuInfoTypes.h (Cui::MenuInfoTypes::Type)
//   - RadialMenuTree: native ObjectMenuRequestData.h/.cpp + lib/interactions.js
//   - ExamineAttributeModel: native SwgCuiExamine.cpp + AttributeListMessage
//   - SlotArrangementValidator: native ArrangementDescriptor.cpp + lib/inventory.js
//   - WaypointManagerModel: native ClientWaypointObject.h/.cpp + CuiMenuInfoTypes.h

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;
const SLOT_NAME_RE = /^[a-z0-9_]{1,50}$/i;
const PLANET_NAME_RE = /^[a-z0-9_]{1,32}$/i;

function sanitizeText(value, maxLen = 256) {
  if (typeof value !== 'string') return '';
  return value.toWellFormed().replace(CONTROL_CHAR_RE, '').slice(0, maxLen);
}

function asOptions(options) {
  return options && typeof options === 'object' ? options : {};
}

function safeString(value) {
  if (typeof value === 'string') return value;
  try {
    return String(value ?? '');
  } catch {
    return '';
  }
}

export function escapeHtml(value) {
  return safeString(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampLimit(value, fallback, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function normalizeId(value) {
  if (typeof value === 'string') return /^-?\d{1,20}$/.test(value) && !/^-?0+$/.test(value) ? value : null;
  if (typeof value === 'bigint') return value !== 0n ? String(value) : null;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value !== 0 ? String(value) : null;
  return null;
}

// ---------------------------------------------------------------------------
// 1. RADIAL_MENU_TYPES (exact Cui::MenuInfoTypes::Type from CuiMenuInfoTypes.h)

export const RADIAL_MENU_FLAGS = Object.freeze({
  F_enabled: 0x01,
  F_serverNotify: 0x02,
  F_outOfRange: 0x04,
});

export const RADIAL_MENU_TYPES = Object.freeze({
  UNKNOWN: 0,
  COMBAT_TARGET: 1,
  COMBAT_UNTARGET: 2,
  COMBAT_ATTACK: 3,
  COMBAT_PEACE: 4,
  COMBAT_DUEL: 5,
  COMBAT_DEATH_BLOW: 6,
  EXAMINE: 7,
  EXAMINE_CHARACTERSHEET: 8,
  TRADE_START: 9,
  TRADE_ACCEPT: 10,
  ITEM_PICKUP: 11,
  ITEM_EQUIP: 12,
  ITEM_UNEQUIP: 13,
  ITEM_DROP: 14,
  ITEM_DESTROY: 15,
  ITEM_TOKEN: 16,
  ITEM_OPEN: 17,
  ITEM_OPEN_NEW_WINDOW: 18,
  ITEM_ACTIVATE: 19,
  ITEM_DEACTIVATE: 20,
  ITEM_USE: 21,
  ITEM_USE_SELF: 22,
  ITEM_USE_OTHER: 23,
  ITEM_SIT: 24,
  ITEM_MAIL: 25,
  CONVERSE_START: 26,
  CONVERSE_RESPOND: 27,
  CONVERSE_RESPONSE: 28,
  CONVERSE_STOP: 29,
  CRAFT_OPTIONS: 30,
  CRAFT_START: 31,
  CRAFT_HOPPER_INPUT: 32,
  CRAFT_HOPPER_OUTPUT: 33,
  TERMINAL_MISSION_LIST: 34,
  MISSION_DETAILS: 35,
  LOOT: 36,
  LOOT_ALL: 37,
  GROUP_INVITE: 38,
  GROUP_JOIN: 39,
  GROUP_LEAVE: 40,
  GROUP_KICK: 41,
  GROUP_DISBAND: 42,
  GROUP_DECLINE: 43,
  EXTRACT_OBJECT: 44,
  PET_CALL: 45,
  TERMINAL_AUCTION_USE: 46,
  CREATURE_FOLLOW: 47,
  CREATURE_STOP_FOLLOW: 48,
  SPLIT: 49,
  IMAGEDESIGN: 50,
  SET_NAME: 51,
  ITEM_ROTATE: 52,
  ITEM_ROTATE_RIGHT: 53,
  ITEM_ROTATE_LEFT: 54,
  ITEM_MOVE: 55,
  ITEM_MOVE_FORWARD: 56,
  ITEM_MOVE_BACK: 57,
  ITEM_MOVE_UP: 58,
  ITEM_MOVE_DOWN: 59,
  PET_STORE: 60,
  VEHICLE_GENERATE: 61,
  VEHICLE_STORE: 62,
  MISSION_ABORT: 63,
  MISSION_END_DUTY: 64,
  SHIP_MANAGE_COMPONENTS: 65,
  WAYPOINT_AUTOPILOT: 66,
  PROGRAM_DROID: 67,
  VEHICLE_OFFER_RIDE: 68,
  ITEM_PUBLIC_CONTAINER_USE1: 69,
  COLLECTIONS: 70,
  GROUP_MASTER_LOOTER: 71,
  GROUP_MAKE_LEADER: 72,
  GROUP_LOOT: 73,
  ITEM_ROTATE_FORWARD: 74,
  ITEM_ROTATE_BACKWARD: 75,
  ITEM_ROTATE_CLOCKWISE: 76,
  ITEM_ROTATE_COUNTERCLOCKWISE: 77,
  ITEM_ROTATE_RANDOM: 78,
  ITEM_ROTATE_RANDOM_YAW: 79,
  ITEM_ROTATE_RANDOM_PITCH: 80,
  ITEM_ROTATE_RANDOM_ROLL: 81,
  ITEM_ROTATE_RESET: 82,
  ITEM_ROTATE_COPY: 83,
  ITEM_MOVE_COPY_LOCATION: 84,
  ITEM_MOVE_COPY_HEIGHT: 85,
  GROUP_TELL: 86,
  ITEM_WP_SETCOLOR: 87,
  ITEM_WP_SETCOLOR_BLUE: 88,
  ITEM_WP_SETCOLOR_GREEN: 89,
  ITEM_WP_SETCOLOR_ORANGE: 90,
  ITEM_WP_SETCOLOR_YELLOW: 91,
  ITEM_WP_SETCOLOR_PURPLE: 92,
  ITEM_WP_SETCOLOR_WHITE: 93,
  ITEM_MOVE_LEFT: 94,
  ITEM_MOVE_RIGHT: 95,
  ROTATE_APPLY: 96,
  ROTATE_RESET: 97,
  WINDOW_LOCK: 98,
  WINDOW_UNLOCK: 99,
  GROUP_CREATE_PICKUP_POINT: 100,
  GROUP_USE_PICKUP_POINT: 101,
  GROUP_USE_PICKUP_POINT_NOCAMP: 102,
  VOICE_SHORTLIST_REMOVE: 103,
  VOICE_INVITE: 104,
  VOICE_KICK: 105,
  ITEM_EQUIP_APPEARANCE: 106,
  ITEM_UNEQUIP_APPEARANCE: 107,
  OPEN_STORYTELLER_RECIPE: 108,
  GOD_TELEPORT: 109,
  CLIENT_MENU_LAST: 110,
  SERVER_MENU1: 111,
  SERVER_MENU2: 112,
  SERVER_PET_MOUNT: 288,
  SERVER_VEHICLE_ENTER_EXIT: 293,
});

export const RADIAL_MENU_TYPE_NAMES = Object.freeze(
  Object.fromEntries(
    Object.entries(RADIAL_MENU_TYPES)
      .filter(([name]) => name !== 'CLIENT_MENU_LAST')
      .map(([name, value]) => [value, name]),
  ),
);

// ---------------------------------------------------------------------------
// 2. RadialMenuTree (ObjectMenuRequestData + lib/interactions.js safety rules)

export class RadialMenuTree {
  #nodes = new Map();
  #children = new Map();
  #roots = [];
  #rejectedReasons = [];

  static build(entries, options = {}) {
    const {
      targetCategory = '',
      range = 0,
      owned = false,
      maxDepth = 12,
      maxEntries = 255,
      maxRange = 6,
    } = asOptions(options);
    const safeMaxDepth = Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 12;
    const safeMaxEntries = Number.isInteger(maxEntries) && maxEntries >= 0 ? maxEntries : 255;
    const safeRange = typeof range === 'number' && Number.isFinite(range) && range >= 0 ? range : Infinity;
    const safeMaxRange = typeof maxRange === 'number' && Number.isFinite(maxRange) && maxRange >= 0 ? maxRange : 6;
    const tree = new RadialMenuTree();
    tree.#populate(entries, {
      targetCategory,
      range: safeRange,
      owned,
      maxDepth: safeMaxDepth,
      maxEntries: safeMaxEntries,
      maxRange: safeMaxRange,
    });
    return tree;
  }

  #populate(entries, { targetCategory, range, owned, maxDepth, maxEntries, maxRange }) {
    if (!Array.isArray(entries)) {
      this.#rejectedReasons.push('entriesNotArray');
      return;
    }
    if (entries.length > maxEntries) {
      this.#rejectedReasons.push('tooManyEntries');
      return;
    }

    const rawById = new Map();
    for (let i = 0; i < entries.length; i += 1) {
      if (!Object.hasOwn(entries, i)) {
        this.#rejectedReasons.push('invalidEntry');
        return;
      }
      const raw = entries[i];
      if (!raw || typeof raw !== 'object') {
        this.#rejectedReasons.push('invalidEntry');
        return;
      }
      const id = raw.id ?? raw.item;
      const parent = raw.parent ?? 0;
      const type = raw.menuItemType ?? raw.type ?? 0;
      const flags = raw.flags ?? 0;
      const label = sanitizeText(raw.label ?? '', 128);
      if (!Number.isInteger(id) || id <= 0 || id > 255) {
        this.#rejectedReasons.push('invalidId');
        return;
      }
      if (rawById.has(id)) {
        this.#rejectedReasons.push('duplicateId');
        return;
      }
      if (!Number.isInteger(parent) || parent < 0 || parent > 255) {
        this.#rejectedReasons.push('invalidParent');
        return;
      }
      if (!Number.isInteger(type) || type < 0 || type > 65535) {
        this.#rejectedReasons.push('invalidType');
        return;
      }
      if (typeof flags !== 'number' || !Number.isInteger(flags)) {
        this.#rejectedReasons.push('invalidFlags');
        return;
      }
      rawById.set(id, { id, parent, type, flags: flags & 0xff, label });
    }

    // Validate acyclic ancestry, orphan exclusion, and depth bound.
    for (const entry of rawById.values()) {
      const seen = new Set([entry.id]);
      let cur = entry;
      let depth = 0;
      let blocked = false;
      let orphan = false;
      let cycle = false;
      let depthExceeded = false;

      while (cur.parent !== 0) {
        if (seen.has(cur.parent)) {
          cycle = true;
          break;
        }
        depth += 1;
        if (depth > maxDepth) {
          depthExceeded = true;
          blocked = true;
        }
        const parentNode = rawById.get(cur.parent);
        if (!parentNode) {
          orphan = true;
          break;
        }
        seen.add(cur.parent);
        if (!(parentNode.flags & RADIAL_MENU_FLAGS.F_enabled) || (parentNode.flags & RADIAL_MENU_FLAGS.F_outOfRange)) {
          blocked = true;
        }
        cur = parentNode;
      }

      if (cycle) {
        this.#rejectedReasons.push('cycle');
        continue;
      }
      if (orphan) {
        this.#rejectedReasons.push('orphan');
        continue;
      }
      if (depthExceeded) {
        this.#rejectedReasons.push('maxDepthExceeded');
      }

      const enabled = Boolean(entry.flags & RADIAL_MENU_FLAGS.F_enabled);
      const notify = Boolean(entry.flags & RADIAL_MENU_FLAGS.F_serverNotify);
      const outOfRange = Boolean(entry.flags & RADIAL_MENU_FLAGS.F_outOfRange);

      // Action is derived strictly from numeric MenuInfoTypes + flags + target category,
      // never from server-provided label text.
      let action = null;
      if (owned) {
        if (entry.type === RADIAL_MENU_TYPES.EXAMINE && !notify) action = 'examine';
        else if (notify) action = 'select';
      } else {
        if (entry.type === RADIAL_MENU_TYPES.EXAMINE && !notify) action = 'examine';
        else if (entry.type === RADIAL_MENU_TYPES.CONVERSE_START && (targetCategory === 'Creature' || targetCategory === 'Droid')) {
          action = 'converse';
        } else if (entry.type === RADIAL_MENU_TYPES.ITEM_USE && notify && targetCategory === 'Terminal') {
          action = 'use';
        }
      }

      const nearRequired = !owned && (action === 'converse' || action === 'use');
      let reason = '';
      if (outOfRange) reason = 'Out of range';
      else if (blocked || !enabled) reason = 'Disabled by server';
      else if (nearRequired && range > maxRange) reason = 'Move within 6 m';
      else if (!action) reason = 'Not available in this version';

      const node = {
        id: entry.id,
        parent: entry.parent,
        type: entry.type,
        typeName: Object.hasOwn(RADIAL_MENU_TYPE_NAMES, entry.type) ? RADIAL_MENU_TYPE_NAMES[entry.type] : null,
        flags: entry.flags,
        enabled,
        notify,
        outOfRange,
        blocked,
        depth,
        label: entry.label,
        labelSafe: escapeHtml(entry.label),
        action: reason ? null : action,
        reason,
      };
      this.#nodes.set(node.id, node);
      if (node.parent === 0) {
        this.#roots.push(node.id);
      } else {
        if (!this.#children.has(node.parent)) this.#children.set(node.parent, []);
        this.#children.get(node.parent).push(node.id);
      }
    }

    // Clear unavailable reason on parent nodes that host visible children.
    for (const node of this.#nodes.values()) {
      if (this.#children.has(node.id) && node.reason === 'Not available in this version') {
        node.reason = '';
      }
    }
  }

  get rejectedReasons() {
    return [...this.#rejectedReasons];
  }

  get size() {
    return this.#nodes.size;
  }

  findById(id) {
    const node = this.#nodes.get(id);
    return node ? { ...node } : null;
  }

  roots() {
    return this.#roots.map((id) => ({ ...this.#nodes.get(id) }));
  }

  childrenOf(parentId) {
    const list = this.#children.get(parentId) ?? [];
    return list.map((id) => ({ ...this.#nodes.get(id) }));
  }

  flatten() {
    const out = [];
    const stack = [];
    for (let i = this.#roots.length - 1; i >= 0; i -= 1) {
      stack.push(this.#roots[i]);
    }
    while (stack.length > 0) {
      const id = stack.pop();
      const node = this.#nodes.get(id);
      if (!node) continue;
      out.push({ ...node });
      const kids = this.#children.get(id);
      if (kids) {
        for (let i = kids.length - 1; i >= 0; i -= 1) {
          stack.push(kids[i]);
        }
      }
    }
    return out;
  }

  filter(predicate) {
    if (typeof predicate !== 'function') return [];
    return this.flatten().filter((node) => Boolean(predicate(node)));
  }

  findActionable(action) {
    return this.filter((node) => node.action === action && !node.reason);
  }
}

// ---------------------------------------------------------------------------
// 3. ExamineAttributeModel (AttributeListMessage cache + parser + diff)

export function parseNumericStat(rawValue) {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  const ratioMatch = /^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (ratioMatch) {
    const current = Number(ratioMatch[1]);
    const max = Number(ratioMatch[2]);
    if (Number.isFinite(current) && Number.isFinite(max)) {
      const ratio = max > 0 ? current / max : 0;
      return { kind: 'ratio', current, max, ratio: Number.isFinite(ratio) ? ratio : 0 };
    }
  }
  const pctMatch = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(trimmed);
  if (pctMatch) {
    const value = Number(pctMatch[1]);
    if (Number.isFinite(value)) return { kind: 'percent', value };
  }
  const numMatch = /^(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (numMatch) {
    const value = Number(numMatch[1]);
    if (Number.isFinite(value)) return { kind: 'number', value };
  }
  return null;
}

export class ExamineAttributeModel {
  #maxObjects;
  #maxRows;
  #cache = new Map();

  constructor(options = {}) {
    const { maxObjects = 128, maxRows = 128 } = asOptions(options);
    this.#maxObjects = clampLimit(maxObjects, 128, 1024);
    this.#maxRows = clampLimit(maxRows, 128, 512);
  }

  #normalizeRows(rows) {
    if (!Array.isArray(rows)) return null;
    const out = [];
    const limit = Math.min(rows.length, this.#maxRows);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.hasOwn(rows, i)) continue;
      const pair = rows[i];
      if (!Array.isArray(pair) || pair.length !== 2 || !Object.hasOwn(pair, 0) || !Object.hasOwn(pair, 1)) continue;
      const rawKey = sanitizeText(safeString(pair[0]), 96).trim();
      if (!rawKey) continue;
      const value = sanitizeText(safeString(pair[1]), 512);
      const dot = rawKey.indexOf('.');
      const group = dot > 0 ? rawKey.slice(0, dot) : 'general';
      const name = dot > 0 ? rawKey.slice(dot + 1) : rawKey;
      out.push({
        key: rawKey,
        group,
        name,
        value,
        safeValue: escapeHtml(value),
        numeric: parseNumericStat(value),
      });
    }
    return out;
  }

  #diffRows(prevRows, nextRows) {
    const prevMap = new Map(prevRows.map((r) => [r.key, r]));
    const nextMap = new Map(nextRows.map((r) => [r.key, r]));
    const added = [];
    const removed = [];
    const changed = [];
    const unchanged = [];
    for (const [k, next] of nextMap) {
      const prev = prevMap.get(k);
      if (!prev) added.push(next);
      else if (prev.value !== next.value) changed.push({ key: k, before: prev.value, after: next.value });
      else unchanged.push(next);
    }
    for (const [k, prev] of prevMap) {
      if (!nextMap.has(k)) removed.push(prev);
    }
    return { added, removed, changed, unchanged };
  }

  update(input = {}) {
    const { objectId, lifetime = 1, revision = 0, rows = [] } = asOptions(input);
    const id = normalizeId(objectId);
    if (!id) return { ok: false, reason: 'invalidObjectId' };
    if (typeof lifetime === 'number' && !Number.isFinite(lifetime)) {
      return { ok: false, reason: 'invalidLifetime' };
    }
    if (!Number.isInteger(revision) || revision < 0) return { ok: false, reason: 'invalidRevision' };
    const normalized = this.#normalizeRows(rows);
    if (!normalized) return { ok: false, reason: 'invalidRows' };

    const existing = this.#cache.get(id);
    if (existing && existing.lifetime === lifetime && revision < existing.revision) {
      return { ok: false, reason: 'staleRevision' };
    }
    if (!existing && this.#cache.size >= this.#maxObjects) {
      this.#cache.delete(this.#cache.keys().next().value);
    }

    const diff = existing && existing.lifetime === lifetime
      ? this.#diffRows(existing.rows, normalized)
      : { added: normalized, removed: [], changed: [], unchanged: [] };

    const groups = Object.create(null);
    for (const row of normalized) {
      if (!Object.hasOwn(groups, row.group)) groups[row.group] = [];
      groups[row.group].push(row);
    }

    const entry = { id, lifetime, revision, rows: normalized, groups };
    // Refresh insertion order for LRU eviction.
    this.#cache.delete(id);
    this.#cache.set(id, entry);
    return { ok: true, id, revision, lifetime, diff, rowCount: normalized.length };
  }

  get(objectId, lifetime) {
    const id = normalizeId(objectId);
    const entry = id ? this.#cache.get(id) : undefined;
    if (!entry) return null;
    if (lifetime !== undefined && entry.lifetime !== lifetime) return null;
    return {
      id: entry.id,
      lifetime: entry.lifetime,
      revision: entry.revision,
      rows: entry.rows.map((r) => ({ ...r })),
      groups: Object.fromEntries(
        Object.entries(entry.groups).map(([g, list]) => [g, list.map((r) => ({ ...r }))]),
      ),
    };
  }

  evictStale(activeLifetimes) {
    if (!activeLifetimes || typeof activeLifetimes.get !== 'function') return 0;
    let evicted = 0;
    for (const [id, entry] of this.#cache) {
      if (activeLifetimes.get(id) !== entry.lifetime) {
        this.#cache.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  get size() {
    return this.#cache.size;
  }
}

// ---------------------------------------------------------------------------
// 4. SlotArrangementValidator (ArrangementDescriptor.cpp + lib/inventory.js)

export class SlotArrangementValidator {
  #maxItems;
  #maxSlotsPerItem;
  #slotToItem = new Map();
  #itemToSlots = new Map();

  constructor(options = {}) {
    const { maxItems = 64, maxSlotsPerItem = 16 } = asOptions(options);
    this.#maxItems = clampLimit(maxItems, 64, 256);
    this.#maxSlotsPerItem = clampLimit(maxSlotsPerItem, 16, 64);
  }

  #normalizeArrangement(arrangement) {
    if (!Array.isArray(arrangement) || arrangement.length === 0 || arrangement.length > this.#maxSlotsPerItem) {
      return null;
    }
    const out = [];
    const seen = new Set();
    for (let i = 0; i < arrangement.length; i += 1) {
      if (!Object.hasOwn(arrangement, i)) return null;
      const raw = arrangement[i];
      if (typeof raw !== 'string' || !SLOT_NAME_RE.test(raw)) return null;
      const slot = raw.toLowerCase();
      if (seen.has(slot)) return null;
      seen.add(slot);
      out.push(slot);
    }
    return out;
  }

  checkAssign(input = {}) {
    const { itemId, arrangement } = asOptions(input);
    const id = normalizeId(itemId);
    if (!id) return { ok: false, reason: 'invalidItemId', conflicts: [], evictionList: [] };
    const slots = this.#normalizeArrangement(arrangement);
    if (!slots) return { ok: false, reason: 'invalidArrangement', conflicts: [], evictionList: [] };

    const conflicts = [];
    const evictSet = new Set();
    for (const slot of slots) {
      const occupant = this.#slotToItem.get(slot);
      if (occupant && occupant !== id) {
        conflicts.push({ slot, itemId: occupant });
        evictSet.add(occupant);
      }
    }
    if (!this.#itemToSlots.has(id) && this.#itemToSlots.size - evictSet.size >= this.#maxItems) {
      return { ok: false, reason: 'maxItemsReached', conflicts, evictionList: [...evictSet] };
    }
    return {
      ok: conflicts.length === 0,
      reason: conflicts.length === 0 ? '' : 'slotConflict',
      slots,
      conflicts,
      evictionList: [...evictSet],
    };
  }

  assign(input = {}) {
    const { itemId, arrangement, evictConflicts = false } = asOptions(input);
    const check = this.checkAssign({ itemId, arrangement });
    if (!check.ok && (check.reason !== 'slotConflict' || !evictConflicts)) {
      return check;
    }
    const id = normalizeId(itemId);
    const evicted = [];
    if (check.evictionList.length > 0) {
      for (const conflictId of check.evictionList) {
        this.unequip(conflictId);
        evicted.push(conflictId);
      }
    }
    // Remove any previously held slots if reassigning the same item.
    this.unequip(id);
    for (const slot of check.slots) {
      this.#slotToItem.set(slot, id);
    }
    this.#itemToSlots.set(id, [...check.slots]);
    return { ok: true, itemId: id, slots: [...check.slots], evicted };
  }

  chooseFirstValidArrangement(itemId, arrangements) {
    if (!Array.isArray(arrangements)) return null;
    for (let i = 0; i < arrangements.length; i += 1) {
      if (!Object.hasOwn(arrangements, i)) continue;
      const check = this.checkAssign({ itemId, arrangement: arrangements[i] });
      if (check.ok) return { index: i, slots: check.slots };
    }
    return null;
  }

  unequip(itemId) {
    const id = normalizeId(itemId);
    const slots = id ? this.#itemToSlots.get(id) : undefined;
    if (!slots) return false;
    for (const slot of slots) {
      if (this.#slotToItem.get(slot) === id) this.#slotToItem.delete(slot);
    }
    this.#itemToSlots.delete(id);
    return true;
  }

  getOccupant(slot) {
    if (typeof slot !== 'string') return null;
    return this.#slotToItem.get(slot.toLowerCase()) ?? null;
  }

  getItemSlots(itemId) {
    const id = normalizeId(itemId);
    const slots = id ? this.#itemToSlots.get(id) : undefined;
    return slots ? [...slots] : [];
  }

  snapshot() {
    return {
      items: Object.fromEntries([...this.#itemToSlots.entries()].map(([k, v]) => [k, [...v]])),
      slots: Object.fromEntries(this.#slotToItem.entries()),
    };
  }
}

// ---------------------------------------------------------------------------
// 5. WaypointManagerModel (ClientWaypointObject.h/.cpp + CuiMenuInfoTypes.h)

export const WAYPOINT_COLORS = Object.freeze([
  'blue',
  'green',
  'orange',
  'yellow',
  'purple',
  'white',
]);

export class WaypointManagerModel {
  #maxWaypoints;
  #singleActiveMode;
  #waypoints = new Map();

  constructor(options = {}) {
    const { maxWaypoints = 50, singleActiveMode = false } = asOptions(options);
    this.#maxWaypoints = clampLimit(maxWaypoints, 50, 200);
    this.#singleActiveMode = Boolean(singleActiveMode);
  }

  add(input = {}) {
    const { id, name, planet, x, y = 0, z, color = 'blue', active = false } = asOptions(input);
    const wpId = normalizeId(id);
    if (!wpId) return { ok: false, reason: 'invalidId' };
    if (this.#waypoints.has(wpId)) return { ok: false, reason: 'duplicateId' };
    if (this.#waypoints.size >= this.#maxWaypoints) return { ok: false, reason: 'maxWaypointsReached' };
    if (typeof planet !== 'string' || !PLANET_NAME_RE.test(planet)) return { ok: false, reason: 'invalidPlanet' };
    if (![x, y, z].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return { ok: false, reason: 'invalidCoordinates' };
    }
    const lowerColor = typeof color === 'string' ? color.toLowerCase() : '';
    if (!WAYPOINT_COLORS.includes(lowerColor)) return { ok: false, reason: 'invalidColor' };
    const cleanName = sanitizeText(name ?? 'Waypoint', 64).trim() || 'Waypoint';
    if (active && this.#singleActiveMode) {
      for (const wp of this.#waypoints.values()) wp.active = false;
    }
    const entry = {
      id: wpId,
      name: cleanName,
      planet: planet.toLowerCase(),
      x,
      y,
      z,
      color: lowerColor,
      active: Boolean(active),
    };
    this.#waypoints.set(wpId, entry);
    return { ok: true, waypoint: { ...entry } };
  }

  remove(id) {
    const wpId = normalizeId(id);
    return wpId ? this.#waypoints.delete(wpId) : false;
  }

  setActive(id, active = true) {
    const wpId = normalizeId(id);
    const wp = wpId ? this.#waypoints.get(wpId) : undefined;
    if (!wp) return { ok: false, reason: 'notFound' };
    const next = Boolean(active);
    if (next && this.#singleActiveMode) {
      for (const other of this.#waypoints.values()) other.active = false;
    }
    wp.active = next;
    return { ok: true, waypoint: { ...wp } };
  }

  setColor(id, color) {
    const wpId = normalizeId(id);
    const wp = wpId ? this.#waypoints.get(wpId) : undefined;
    if (!wp) return { ok: false, reason: 'notFound' };
    const lowerColor = typeof color === 'string' ? color.toLowerCase() : '';
    if (!WAYPOINT_COLORS.includes(lowerColor)) return { ok: false, reason: 'invalidColor' };
    wp.color = lowerColor;
    return { ok: true, waypoint: { ...wp } };
  }

  rename(id, name) {
    const wpId = normalizeId(id);
    const wp = wpId ? this.#waypoints.get(wpId) : undefined;
    if (!wp) return { ok: false, reason: 'notFound' };
    const cleanName = sanitizeText(name ?? '', 64).trim();
    if (!cleanName) return { ok: false, reason: 'invalidName' };
    wp.name = cleanName;
    return { ok: true, waypoint: { ...wp } };
  }

  distanceAndBearing(from, waypointOrId) {
    const wp = typeof waypointOrId === 'object' && waypointOrId !== null
      ? waypointOrId
      : this.#waypoints.get(normalizeId(waypointOrId));
    if (!wp || !from || typeof from.planet !== 'string' || typeof wp.planet !== 'string') return null;
    if (
      ![from.x, from.y ?? 0, from.z].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
      ![wp.x, wp.y ?? 0, wp.z].every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      return null;
    }
    if (from.planet.toLowerCase() !== wp.planet.toLowerCase()) {
      return { samePlanet: false, distance2d: null, distance3d: null, bearingRad: null, bearingDeg: null };
    }
    const dx = wp.x - from.x;
    const dy = (wp.y ?? 0) - (from.y ?? 0);
    const dz = wp.z - from.z;
    const distance2d = Math.hypot(dx, dz);
    const distance3d = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) ||
        !Number.isFinite(distance2d) || !Number.isFinite(distance3d)) {
      return null;
    }
    // Bearing in SWG ground plane: 0 = +Z (north), pi/2 = +X (east).
    const bearingRad = Math.atan2(dx, dz);
    const bearingDeg = ((bearingRad * 180) / Math.PI + 360) % 360;
    return { samePlanet: true, distance2d, distance3d, bearingRad, bearingDeg };
  }

  getActive() {
    return [...this.#waypoints.values()].filter((wp) => wp.active).map((wp) => ({ ...wp }));
  }

  list(options = {}) {
    const { planet, activeOnly = false } = asOptions(options);
    const p = typeof planet === 'string' ? planet.toLowerCase() : null;
    return [...this.#waypoints.values()]
      .filter((wp) => (!p || wp.planet === p) && (!activeOnly || wp.active))
      .map((wp) => ({ ...wp }));
  }

  snapshot() {
    return this.list();
  }
}
