// Pure, zero-dependency, browser/Node-safe state models for SWG Tier 5-6 remaining UI mediators.
// Cross-checked against native C++ mediators in swgClientUserInterface/src/shared/page/:
//   - SwgCuiVendor.cpp, SwgCuiVendorSetPrice.cpp, SwgCuiResourceExtraction*.cpp (VendorHarvesterModel)
//   - SwgCuiTicketPurchase.cpp                                                (TicketTravelModel)
//   - SwgCuiCommunity*.cpp, SwgCuiLfg.cpp                                     (CommunitySocialModel)
//   - SwgCuiGalacticCivilWar.cpp                                              (GcwStatusModel)
//   - SwgCuiChatWindow*.cpp                                                   (ChatTabWindowModel)
//   - SwgCuiPersistentMessage{Browser,Composer}.cpp                           (PersistentMailModel)
//   - SwgCuiDroidCommand.cpp                                                  (DroidCommandModel)
//   - SwgCuiLootBox.cpp, SwgCuiGroupLootLottery.cpp                           (LootLotteryModel)

export const SWG_VENDOR_TABS = Object.freeze([
  'vendorSellerSelling',
  'vendorSellerOffers',
  'vendorSellerStockroom',
  'vendorBuyerSelling',
  'vendorBuyerOffers',
  'available', // SwgCuiVendor.cpp:45-54
]);

export const SWG_HARVESTER_LIMITS = Object.freeze({
  maxRange: 32, // SwgCuiResourceExtraction.cpp:51
});

export const SWG_TRAVEL_LIMITS = Object.freeze({
  terminalMaxRange: 16, // SwgCuiTicketPurchase.cpp:53
});

export const SWG_GCW_LIMITS = Object.freeze({
  totalRegionButtons: 30, // SwgCuiGalacticCivilWar.cpp:80
  defaultPlanetWidth: 16_384, // SwgCuiGalacticCivilWar.cpp:87
  maxHistoryEntries: 64,
});

export const SWG_CHAT_LIMITS = Object.freeze({
  maxTabs: 16,
  maxScrollback: 200,
  maxMessageLength: 512,
});

export const SWG_MAIL_LIMITS = Object.freeze({
  maxBodyLength: 4_000,
  maxSubjectLength: 128,
  maxRecipientLength: 64,
  maxMessages: 500,
  maxCachedBodies: 64,
});

export const SWG_DROID_LIMITS = Object.freeze({
  maxSlots: 16,
  maxTimerMs: 10_000, // SwgCuiDroidCommand.cpp:57
});

export const SWG_LOTTERY_LIMITS = Object.freeze({
  windowDurationMs: 30_000, // SwgCuiGroupLootLottery.cpp:68
  maxItems: 64,
});

const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const BODY_CONTROL_AND_BIDI_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

function isPlainKey(value) {
  return typeof value === 'string' && SAFE_KEY_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function safeNonNegInt(value, fallback = 0) {
  const n = safeNum(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(n));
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

function sanitizeLine(input, maxLength = 64) {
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

function sanitizeBody(input, maxLength = SWG_MAIL_LIMITS.maxBodyLength) {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(BODY_CONTROL_AND_BIDI_RE, '')
    .trim();
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : SWG_MAIL_LIMITS.maxBodyLength;
  return cleaned.length > limit ? cleaned.slice(0, limit) : cleaned;
}

function safeRatio(current, maximum) {
  const max = safeNum(maximum);
  const cur = safeNum(current);
  if (!Number.isFinite(max) || max <= 0) return 0;
  return clamp((Number.isFinite(cur) ? Math.max(0, cur) : 0) / max, 0, 1);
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

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// 1. VendorHarvesterModel (SwgCuiVendor*, SwgCuiResourceExtraction*)
// ---------------------------------------------------------------------------
export class VendorHarvesterModel {
  #isVendorOwner = false;
  #vendorStock = new Map();
  #harvester = {
    active: false,
    power: 0,
    maintenance: 0,
    hopperCurrent: 0,
    hopperMax: 0,
    extractionRate: 0,
    condition: 0,
    maxCondition: 100,
    resourceKey: null,
  };

  setVendorOwner(isOwner) {
    this.#isVendorOwner = Boolean(isOwner);
  }

  upsertVendorItem(item) {
    if (!item || !isPlainKey(item.key)) return null;
    if (!this.#vendorStock.has(item.key) && this.#vendorStock.size >= 1000) return null;
    const price = safeNonNegInt(item.price, 0);
    const stock = safeNonNegInt(item.stock ?? 1, 0);
    const entry = Object.freeze({
      key: item.key,
      name: sanitizeLine(item.name ?? item.key, 64) || item.key,
      price,
      stock,
      forSale: Boolean(item.forSale ?? true),
    });
    this.#vendorStock.set(entry.key, entry);
    return entry;
  }

  setVendorItemPrice(key, price) {
    if (!this.#isVendorOwner) return fail('not_owner', 'Only the vendor owner can change prices.');
    const item = this.#vendorStock.get(key);
    if (!item) return fail('unknown_item', 'Vendor item not found.');
    const p = Math.trunc(safeNum(price));
    if (!Number.isSafeInteger(p) || p <= 0) return fail('invalid_price', 'Price must be a positive integer.');
    this.#vendorStock.set(key, Object.freeze({ ...item, price: p }));
    return ok({ key, price: p });
  }

  validateVendorPurchase(key, quantity = 1, { availableCredits } = {}) {
    const item = this.#vendorStock.get(key);
    if (!item) return fail('unknown_item', 'Vendor item not found.');
    if (!item.forSale || item.stock <= 0) return fail('out_of_stock', 'Item is out of stock.');
    const qty = Math.trunc(safeNum(quantity));
    if (!Number.isFinite(qty) || qty <= 0) return fail('invalid_quantity', 'Quantity must be positive.');
    if (qty > item.stock) return fail('insufficient_stock', 'Requested quantity exceeds vendor stock.');
    const total = item.price * qty;
    if (!Number.isSafeInteger(total) || total < 0) {
      return fail('price_overflow', 'Purchase total exceeds safe integer bounds.');
    }
    if (availableCredits !== undefined && availableCredits !== null) {
      const credits = safeNum(availableCredits);
      if (!Number.isFinite(credits) || total > credits) {
        return fail('insufficient_credits', 'Insufficient credits for purchase.');
      }
    }
    return ok({ key, quantity: qty, totalPrice: total });
  }

  updateHarvester(state = {}) {
    if (state.active !== undefined) this.#harvester.active = Boolean(state.active);
    if (state.power !== undefined) this.#harvester.power = Math.max(0, Number.isFinite(safeNum(state.power)) ? safeNum(state.power) : 0);
    if (state.maintenance !== undefined) this.#harvester.maintenance = Math.max(0, Number.isFinite(safeNum(state.maintenance)) ? safeNum(state.maintenance) : 0);
    if (state.hopperCurrent !== undefined) this.#harvester.hopperCurrent = Math.max(0, Number.isFinite(safeNum(state.hopperCurrent)) ? safeNum(state.hopperCurrent) : 0);
    if (state.hopperMax !== undefined) this.#harvester.hopperMax = Math.max(0, Number.isFinite(safeNum(state.hopperMax)) ? safeNum(state.hopperMax) : 0);
    if (state.extractionRate !== undefined) this.#harvester.extractionRate = Math.max(0, Number.isFinite(safeNum(state.extractionRate)) ? safeNum(state.extractionRate) : 0);
    if (state.condition !== undefined) this.#harvester.condition = Math.max(0, Number.isFinite(safeNum(state.condition)) ? safeNum(state.condition) : 0);
    if (state.maxCondition !== undefined) this.#harvester.maxCondition = Math.max(0, Number.isFinite(safeNum(state.maxCondition)) ? safeNum(state.maxCondition) : 0);
    if (state.resourceKey !== undefined) {
      this.#harvester.resourceKey = state.resourceKey && isPlainKey(state.resourceKey) ? state.resourceKey : null;
    }
  }

  canActivateHarvester({ distance = 0 } = {}) {
    if (!Number.isFinite(distance) || distance < 0 || distance > SWG_HARVESTER_LIMITS.maxRange) {
      return fail('out_of_range', 'Too far from harvester.');
    }
    if (!this.#harvester.resourceKey) return fail('no_resource', 'No resource selected.');
    if (this.#harvester.power <= 0) return fail('no_power', 'Harvester has no power.');
    if (this.#harvester.maintenance <= 0) return fail('no_maintenance', 'Harvester has no maintenance.');
    if (this.#harvester.condition <= 0 && this.#harvester.maxCondition > 0) {
      return fail('destroyed', 'Harvester is damaged beyond operation.');
    }
    return ok({ active: true });
  }

  canEmptyHopper({ distance = 0, inventoryFreeSlots = 1 } = {}) {
    if (!Number.isFinite(distance) || distance < 0 || distance > SWG_HARVESTER_LIMITS.maxRange) {
      return fail('out_of_range', 'Too far from harvester.');
    }
    if (this.#harvester.hopperCurrent <= 0) return fail('hopper_empty', 'Hopper is empty.');
    const slots = safeNum(inventoryFreeSlots);
    if (!Number.isFinite(slots) || slots <= 0) return fail('inventory_full', 'No free inventory space.');
    return ok({ amount: this.#harvester.hopperCurrent });
  }

  getHarvesterSnapshot() {
    const hopperFillRatio = safeRatio(this.#harvester.hopperCurrent, this.#harvester.hopperMax);
    const conditionRatio = safeRatio(this.#harvester.condition, this.#harvester.maxCondition);
    return Object.freeze({
      ...this.#harvester,
      hopperFillRatio,
      hopperFull: this.#harvester.hopperMax > 0 && this.#harvester.hopperCurrent >= this.#harvester.hopperMax,
      conditionRatio,
      stockCount: this.#vendorStock.size,
      isVendorOwner: this.#isVendorOwner,
    });
  }
}

// ---------------------------------------------------------------------------
// 2. TicketTravelModel (SwgCuiTicketPurchase)
// ---------------------------------------------------------------------------
export class TicketTravelModel {
  #points = new Map();
  #departureKey = null;
  #destinationKey = null;

  registerPoint(raw) {
    if (!raw || !isPlainKey(raw.key)) return null;
    if (!this.#points.has(raw.key) && this.#points.size >= 512) return null;
    const planet = sanitizeLine(raw.planet ?? '', 32).toLowerCase();
    if (!planet) return null;
    const entry = Object.freeze({
      key: raw.key,
      planet,
      name: sanitizeLine(raw.name ?? raw.key, 64) || raw.key,
      cost: safeNonNegInt(raw.cost, 0),
      interplanetary: Boolean(raw.interplanetary),
      shuttlePresent: raw.shuttlePresent !== false,
    });
    this.#points.set(entry.key, entry);
    return entry;
  }

  selectDeparture(key) {
    if (!this.#points.has(key)) return fail('unknown_point', 'Departure starport not found.');
    this.#departureKey = key;
    return ok({ departureKey: key });
  }

  selectDestination(key) {
    if (!this.#points.has(key)) return fail('unknown_point', 'Destination starport not found.');
    this.#destinationKey = key;
    return ok({ destinationKey: key });
  }

  validatePurchase({ availableCredits = 0, inventoryFreeSlots = 1, terminalDistance = 0 } = {}) {
    if (!Number.isFinite(terminalDistance) || terminalDistance < 0 || terminalDistance > SWG_TRAVEL_LIMITS.terminalMaxRange) {
      return fail('out_of_range', 'Too far from travel terminal.');
    }
    if (!this.#departureKey || !this.#destinationKey) {
      return fail('incomplete_route', 'Both departure and destination must be selected.');
    }
    if (this.#departureKey === this.#destinationKey) {
      return fail('same_location', 'Departure and destination cannot be identical.');
    }
    const dep = this.#points.get(this.#departureKey);
    const dst = this.#points.get(this.#destinationKey);
    if (!dep || !dst) return fail('unknown_point', 'Selected travel point no longer exists.');
    if (!dep.planet || !dst.planet) {
      return fail('invalid_planet', 'Travel points must specify a planet.');
    }
    if (dep.planet !== dst.planet && (!dep.interplanetary || !dst.interplanetary)) {
      return fail('not_interplanetary', 'Route requires interplanetary starports.');
    }
    if (!Number.isFinite(inventoryFreeSlots) || inventoryFreeSlots <= 0) {
      return fail('inventory_full', 'No inventory space for ticket.');
    }
    const totalCost = Math.max(dep.cost, dst.cost);
    if (!Number.isFinite(availableCredits) || availableCredits < totalCost) {
      return fail('insufficient_credits', 'Insufficient credits for ticket.');
    }
    return ok({
      ticket: Object.freeze({
        departureKey: dep.key,
        destinationKey: dst.key,
        cost: totalCost,
        roundTrip: false,
      }),
    });
  }

  checkInstantTravel({ hasTicket = false, inCombat = false, cooldownReady = true } = {}) {
    if (!hasTicket) return fail('no_ticket', 'No valid travel ticket available.');
    if (inCombat) return fail('in_combat', 'Cannot travel while in combat.');
    if (!cooldownReady) return fail('on_cooldown', 'Instant travel is on cooldown.');
    return ok({ eligible: true });
  }
}

// ---------------------------------------------------------------------------
// 3. CommunitySocialModel (SwgCuiCommunity*, SwgCuiLfg)
// ---------------------------------------------------------------------------
export class CommunitySocialModel {
  #friends = new Map(); // lowerName -> entry
  #ignored = new Map(); // lowerName -> entry
  #lfgProfiles = new Map();
  #maxListSize;

  constructor({ maxListSize = 500 } = {}) {
    this.#maxListSize = clamp(Math.trunc(finiteOr(maxListSize, 500)), 1, 2000);
  }

  addFriend(name, { online = false, planet = null, note = '' } = {}) {
    const clean = sanitizeLine(name ?? '', 48);
    if (!clean) return fail('invalid_name', 'Friend name cannot be empty.');
    const key = clean.toLowerCase();
    if (this.#ignored.has(key)) return fail('is_ignored', 'Cannot add an ignored player as a friend.');
    if (!this.#friends.has(key) && this.#friends.size >= this.#maxListSize) {
      return fail('list_full', 'Friends list is full.');
    }
    const entry = Object.freeze({
      name: clean,
      online: Boolean(online),
      planet: planet ? sanitizeLine(planet, 32).toLowerCase() : null,
      note: sanitizeLine(note, 64),
    });
    this.#friends.set(key, entry);
    return ok({ friend: entry });
  }

  removeFriend(name) {
    return this.#friends.delete(sanitizeLine(name ?? '', 48).toLowerCase());
  }

  addIgnore(name) {
    const clean = sanitizeLine(name ?? '', 48);
    if (!clean) return fail('invalid_name', 'Ignore name cannot be empty.');
    const key = clean.toLowerCase();
    if (!this.#ignored.has(key) && this.#ignored.size >= this.#maxListSize) {
      return fail('list_full', 'Ignore list is full.');
    }
    this.#friends.delete(key);
    this.#ignored.set(key, Object.freeze({ name: clean }));
    return ok({ ignored: clean });
  }

  removeIgnore(name) {
    return this.#ignored.delete(sanitizeLine(name ?? '', 48).toLowerCase());
  }

  isIgnored(name) {
    return this.#ignored.has(sanitizeLine(name ?? '', 48).toLowerCase());
  }

  setFriendOnline(name, online, planet = null) {
    const key = sanitizeLine(name ?? '', 48).toLowerCase();
    const cur = this.#friends.get(key);
    if (!cur) return false;
    this.#friends.set(key, Object.freeze({
      ...cur,
      online: Boolean(online),
      planet: planet ? sanitizeLine(planet, 32).toLowerCase() : cur.planet,
    }));
    return true;
  }

  getFriends({ onlineOnly = false } = {}) {
    const list = [...this.#friends.values()].filter((f) => !onlineOnly || f.online);
    list.sort((a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()));
    return Object.freeze(list);
  }

  getIgnored() {
    const list = [...this.#ignored.values()];
    list.sort((a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()));
    return Object.freeze(list);
  }

  upsertLfgProfile(profile) {
    if (!profile || !isPlainKey(profile.key)) return null;
    if (!this.#lfgProfiles.has(profile.key) && this.#lfgProfiles.size >= this.#maxListSize) return null;
    const entry = Object.freeze({
      key: profile.key,
      name: sanitizeLine(profile.name ?? profile.key, 48) || profile.key,
      level: clamp(safeNonNegInt(profile.level ?? 1, 1), 1, 200),
      profession: sanitizeLine(profile.profession ?? '', 32).toLowerCase(),
      planet: sanitizeLine(profile.planet ?? '', 32).toLowerCase(),
      activities: Object.freeze(
        (Array.isArray(profile.activities) ? profile.activities.slice(0, 64) : [])
          .map((a) => sanitizeLine(a, 32).toLowerCase())
          .filter(Boolean),
      ),
      lfg: profile.lfg !== false,
    });
    this.#lfgProfiles.set(entry.key, entry);
    return entry;
  }

  searchLfg({ minLevel = 1, maxLevel = 200, profession = null, planet = null, activity = null, matchAll = false } = {}) {
    const prof = profession ? sanitizeLine(profession, 32).toLowerCase() : null;
    const pl = planet ? sanitizeLine(planet, 32).toLowerCase() : null;
    const acts = Array.isArray(activity)
      ? activity.slice(0, 64).map((a) => sanitizeLine(a, 32).toLowerCase()).filter(Boolean)
      : activity ? [sanitizeLine(activity, 32).toLowerCase()].filter(Boolean) : [];
    const minLv = Number.isFinite(safeNum(minLevel)) ? safeNum(minLevel) : 1;
    const maxLv = Number.isFinite(safeNum(maxLevel)) ? safeNum(maxLevel) : 200;
    const out = [];
    for (const p of this.#lfgProfiles.values()) {
      if (!p.lfg) continue;
      if (this.isIgnored(p.name)) continue;
      if (p.level < minLv || p.level > maxLv) continue;
      if (prof && p.profession !== prof) continue;
      if (pl && p.planet !== pl) continue;
      if (acts.length > 0) {
        const hit = matchAll
          ? acts.every((a) => p.activities.includes(a))
          : acts.some((a) => p.activities.includes(a));
        if (!hit) continue;
      }
      out.push(p);
    }
    out.sort((a, b) => b.level - a.level || compareText(a.name.toLowerCase(), b.name.toLowerCase()));
    return Object.freeze(out);
  }
}

// ---------------------------------------------------------------------------
// 4. GcwStatusModel (SwgCuiGalacticCivilWar)
// ---------------------------------------------------------------------------
export class GcwStatusModel {
  #regions = new Map();
  #history = [];
  #maxHistory;
  #readNow;

  constructor({ maxHistory = SWG_GCW_LIMITS.maxHistoryEntries, clock } = {}) {
    this.#maxHistory = clamp(Math.trunc(finiteOr(maxHistory, SWG_GCW_LIMITS.maxHistoryEntries)), 1, 256);
    this.#readNow = makeMonotonicReader(clock);
  }

  updateRegion(regionKey, { planet = 'tatooine', rebel = 0, imperial = 0, contested = false, now } = {}) {
    if (!isPlainKey(regionKey)) return null;
    if (!this.#regions.has(regionKey) && this.#regions.size >= 256) return null;
    const reb = Math.max(0, Number.isFinite(safeNum(rebel)) ? safeNum(rebel) : 0);
    const imp = Math.max(0, Number.isFinite(safeNum(imperial)) ? safeNum(imperial) : 0);
    const scale = Math.max(reb, imp);
    const total = scale > 0 ? (reb / scale + imp / scale) : 0;
    const rebelPercent = total > 0 ? Math.round(((reb / scale) / total) * 1000) / 10 : 50;
    const imperialPercent = total > 0 ? Math.round(((imp / scale) / total) * 1000) / 10 : 50;
    const controller = rebelPercent > imperialPercent
      ? 'rebel'
      : imperialPercent > rebelPercent
        ? 'imperial'
        : 'neutral';
    const t = this.#readNow(now);

    const snapshot = Object.freeze({
      key: regionKey,
      planet: sanitizeLine(planet, 32).toLowerCase() || 'tatooine',
      rebel: reb,
      imperial: imp,
      rebelPercent,
      imperialPercent,
      controller,
      contested: Boolean(contested) || Math.abs(rebelPercent - imperialPercent) <= 5,
      timestampMs: t,
    });
    this.#regions.set(regionKey, snapshot);
    if (this.#history.length >= this.#maxHistory) this.#history.shift();
    this.#history.push(snapshot);
    return snapshot;
  }

  getRegion(regionKey) {
    if (!isPlainKey(regionKey)) return null;
    return this.#regions.get(regionKey) ?? null;
  }

  getPlanetSummary(planet) {
    const pl = sanitizeLine(planet ?? '', 32).toLowerCase();
    let maxScale = 0;
    let contestedCount = 0;
    let regionCount = 0;
    for (const r of this.#regions.values()) {
      if (r.planet !== pl) continue;
      maxScale = Math.max(maxScale, r.rebel, r.imperial);
      regionCount += 1;
      if (r.contested) contestedCount += 1;
    }
    let reb = 0;
    let imp = 0;
    if (maxScale > 0) {
      for (const r of this.#regions.values()) {
        if (r.planet !== pl) continue;
        reb += r.rebel / maxScale;
        imp += r.imperial / maxScale;
      }
    }
    const total = reb + imp;
    const rebelPercent = total > 0 ? Math.round((reb / total) * 1000) / 10 : 50;
    const imperialPercent = total > 0 ? Math.round((imp / total) * 1000) / 10 : 50;
    return Object.freeze({
      planet: pl,
      regionCount,
      contestedCount,
      rebelPercent,
      imperialPercent,
      controller: rebelPercent > imperialPercent ? 'rebel' : imperialPercent > rebelPercent ? 'imperial' : 'neutral',
    });
  }

  getHistory(regionKey = null) {
    if (!regionKey) return Object.freeze([...this.#history]);
    return Object.freeze(this.#history.filter((h) => h.key === regionKey));
  }
}

// ---------------------------------------------------------------------------
// 5. ChatTabWindowModel (SwgCuiChatWindow*)
// ---------------------------------------------------------------------------
export class ChatTabWindowModel {
  #tabs = new Map();
  #activeTabKey = null;
  #maxScrollback;
  #maxMessageLength;
  #seq = 0;

  constructor({
    maxScrollback = SWG_CHAT_LIMITS.maxScrollback,
    maxMessageLength = SWG_CHAT_LIMITS.maxMessageLength,
  } = {}) {
    this.#maxScrollback = clamp(Math.trunc(finiteOr(maxScrollback, SWG_CHAT_LIMITS.maxScrollback)), 1, 1000);
    this.#maxMessageLength = clamp(Math.trunc(finiteOr(maxMessageLength, SWG_CHAT_LIMITS.maxMessageLength)), 1, 2048);
  }

  createTab(tabKey, { title = tabKey, channels = [] } = {}) {
    if (!isPlainKey(tabKey)) return fail('invalid_tab_key', 'Invalid chat tab key.');
    if (this.#tabs.has(tabKey)) {
      return fail('tab_exists', 'Chat tab already exists.');
    }
    if (this.#tabs.size >= SWG_CHAT_LIMITS.maxTabs) {
      return fail('too_many_tabs', 'Maximum chat tabs reached.');
    }
    const chSet = new Set(
      (Array.isArray(channels) ? channels.slice(0, 64) : [])
        .map((c) => sanitizeLine(c, 32).toLowerCase())
        .filter(Boolean),
    );
    this.#tabs.set(tabKey, {
      key: tabKey,
      title: sanitizeLine(title, 32) || tabKey,
      channels: chSet,
      messages: [],
      unread: 0,
    });
    if (!this.#activeTabKey) this.#activeTabKey = tabKey;
    return ok({ tabKey });
  }

  deleteTab(tabKey) {
    const removed = this.#tabs.delete(tabKey);
    if (removed && this.#activeTabKey === tabKey) {
      this.#activeTabKey = this.#tabs.keys().next().value ?? null;
    }
    return removed;
  }

  subscribe(tabKey, channel) {
    const tab = this.#tabs.get(tabKey);
    const ch = sanitizeLine(channel ?? '', 32).toLowerCase();
    if (!tab || !ch) return false;
    tab.channels.add(ch);
    return true;
  }

  unsubscribe(tabKey, channel) {
    const tab = this.#tabs.get(tabKey);
    const ch = sanitizeLine(channel ?? '', 32).toLowerCase();
    if (!tab || !ch) return false;
    return tab.channels.delete(ch);
  }

  setActiveTab(tabKey) {
    const tab = this.#tabs.get(tabKey);
    if (!tab) return false;
    this.#activeTabKey = tabKey;
    tab.unread = 0;
    return true;
  }

  postMessage({ channel, sender = 'System', text = '' } = {}) {
    const ch = sanitizeLine(channel ?? '', 32).toLowerCase();
    const body = sanitizeLine(text ?? '', this.#maxMessageLength);
    if (!ch || !body) return 0;
    this.#seq += 1;
    const msg = Object.freeze({
      seq: this.#seq,
      channel: ch,
      sender: sanitizeLine(sender ?? 'System', 48) || 'System',
      text: body,
    });
    let delivered = 0;
    for (const tab of this.#tabs.values()) {
      if (!tab.channels.has(ch)) continue;
      if (tab.messages.length >= this.#maxScrollback) tab.messages.shift();
      tab.messages.push(msg);
      if (tab.key !== this.#activeTabKey) tab.unread += 1;
      delivered += 1;
    }
    return delivered;
  }

  getTabView(tabKey = this.#activeTabKey) {
    const tab = this.#tabs.get(tabKey);
    if (!tab) return null;
    return Object.freeze({
      key: tab.key,
      title: tab.title,
      active: tab.key === this.#activeTabKey,
      unread: tab.unread,
      channels: Object.freeze([...tab.channels]),
      messages: Object.freeze([...tab.messages]),
    });
  }
}

// ---------------------------------------------------------------------------
// 6. PersistentMailModel (SwgCuiPersistentMessageBrowser & Composer)
// ---------------------------------------------------------------------------
export class PersistentMailModel {
  #messages = new Map();
  #bodyCache = new Map();
  #readNow;

  constructor({ clock } = {}) {
    this.#readNow = makeMonotonicReader(clock);
  }

  upsertHeader(raw, { now } = {}) {
    if (!raw || !isPlainKey(raw.key)) return null;
    if (!this.#messages.has(raw.key) && this.#messages.size >= SWG_MAIL_LIMITS.maxMessages) {
      const oldest = this.#messages.keys().next().value;
      if (oldest !== undefined) {
        this.#messages.delete(oldest);
        this.#bodyCache.delete(oldest);
      }
    }
    const prev = this.#messages.get(raw.key);
    const entry = Object.freeze({
      key: raw.key,
      sender: sanitizeLine(raw.sender ?? 'Unknown', SWG_MAIL_LIMITS.maxRecipientLength) || 'Unknown',
      subject: sanitizeLine(raw.subject ?? '(No subject)', SWG_MAIL_LIMITS.maxSubjectLength) || '(No subject)',
      timestampMs: Number.isFinite(safeNum(raw.timestampMs)) ? safeNum(raw.timestampMs) : this.#readNow(now),
      read: raw.read !== undefined ? Boolean(raw.read) : (prev ? prev.read : false),
      hasAttachment: Boolean(raw.hasAttachment),
    });
    this.#messages.set(entry.key, entry);
    return entry;
  }

  cacheBody(key, body) {
    if (!this.#messages.has(key)) return false;
    const clean = sanitizeBody(body, SWG_MAIL_LIMITS.maxBodyLength);
    this.#bodyCache.delete(key);
    if (this.#bodyCache.size >= SWG_MAIL_LIMITS.maxCachedBodies) {
      const oldest = this.#bodyCache.keys().next().value;
      if (oldest !== undefined) this.#bodyCache.delete(oldest);
    }
    this.#bodyCache.set(key, clean);
    return true;
  }

  getBody(key) {
    return this.#bodyCache.get(key) ?? null;
  }

  markRead(key, read = true) {
    const cur = this.#messages.get(key);
    if (!cur) return false;
    this.#messages.set(key, Object.freeze({ ...cur, read: Boolean(read) }));
    return true;
  }

  deleteMessage(key) {
    this.#bodyCache.delete(key);
    return this.#messages.delete(key);
  }

  getUnreadCount() {
    let count = 0;
    for (const m of this.#messages.values()) {
      if (!m.read) count += 1;
    }
    return count;
  }

  list({ unreadOnly = false, search = '', sortBy = 'timestamp', sortDir = 'desc' } = {}) {
    const q = sanitizeLine(search ?? '', 64).toLowerCase();
    const out = [];
    for (const m of this.#messages.values()) {
      if (unreadOnly && m.read) continue;
      if (q && !`${m.sender} ${m.subject}`.toLowerCase().includes(q)) continue;
      out.push(m);
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'sender') cmp = compareText(a.sender.toLowerCase(), b.sender.toLowerCase());
      else if (sortBy === 'subject') cmp = compareText(a.subject.toLowerCase(), b.subject.toLowerCase());
      else cmp = a.timestampMs - b.timestampMs;
      return (cmp || compareText(a.key, b.key)) * dir;
    });
    return Object.freeze(out);
  }

  validateDraft({ recipient, subject = '', body = '' } = {}) {
    const to = sanitizeLine(recipient ?? '', SWG_MAIL_LIMITS.maxRecipientLength);
    if (!to || !/^(?=.*[a-z0-9])[a-z0-9_. -]{1,64}$/i.test(to)) {
      return fail('invalid_recipient', 'Recipient name is empty or contains unsafe characters.');
    }
    if (typeof body !== 'string') return fail('invalid_body', 'Body must be a string.');
    const rawNormalized = body.replace(/\r\n?/g, '\n');
    if (rawNormalized.length > SWG_MAIL_LIMITS.maxBodyLength) {
      return fail('body_too_long', `Mail body exceeds ${SWG_MAIL_LIMITS.maxBodyLength} characters.`);
    }
    const cleanBody = sanitizeBody(rawNormalized, SWG_MAIL_LIMITS.maxBodyLength);
    if (!cleanBody) return fail('empty_body', 'Mail body cannot be empty.');
    const cleanSubject = sanitizeLine(subject, SWG_MAIL_LIMITS.maxSubjectLength) || '(No subject)';
    return ok({
      draft: Object.freeze({ recipient: to, subject: cleanSubject, body: cleanBody }),
    });
  }
}

// ---------------------------------------------------------------------------
// 7. DroidCommandModel (SwgCuiDroidCommand)
// ---------------------------------------------------------------------------
export class DroidCommandModel {
  #slots = new Map();
  #cooldowns = new Map();
  #stored = true;
  #activeTargetKey = null;
  #readNow;

  constructor({ clock } = {}) {
    this.#readNow = makeMonotonicReader(clock);
  }

  setStored(stored) {
    this.#stored = Boolean(stored);
    if (this.#stored) this.#activeTargetKey = null;
  }

  setTarget(targetKey) {
    if (targetKey === null) {
      this.#activeTargetKey = null;
      return true;
    }
    if (!isPlainKey(targetKey)) return false;
    this.#activeTargetKey = targetKey;
    return true;
  }

  setCommand(slotKey, { name = slotKey, cooldownMs = 2_000, requiresTarget = false, resetCooldown = false, now } = {}) {
    if (!isPlainKey(slotKey)) return false;
    if (!this.#slots.has(slotKey) && this.#slots.size >= SWG_DROID_LIMITS.maxSlots) return false;
    const nextCooldownMs = clamp(safeNonNegInt(cooldownMs, 0), 0, 300_000);
    if (resetCooldown === true || nextCooldownMs === 0) {
      this.#cooldowns.delete(slotKey);
    } else if (this.#cooldowns.has(slotKey)) {
      const existingReadyAt = this.#cooldowns.get(slotKey);
      const t = this.#readNow(now);
      const remaining = existingReadyAt - t;
      if (remaining <= 0) {
        this.#cooldowns.delete(slotKey);
      } else if (remaining > nextCooldownMs) {
        this.#cooldowns.set(slotKey, t + nextCooldownMs);
      }
    }
    this.#slots.set(slotKey, Object.freeze({
      slotKey,
      name: sanitizeLine(name, 48) || slotKey,
      cooldownMs: nextCooldownMs,
      requiresTarget: Boolean(requiresTarget),
    }));
    return true;
  }

  triggerCommand(slotKey, { now } = {}) {
    if (this.#stored) return fail('droid_stored', 'Cannot execute commands while droid is stored.');
    const cmd = this.#slots.get(slotKey);
    if (!cmd) return fail('unknown_command', 'Droid command slot not found.');
    if (cmd.requiresTarget && !this.#activeTargetKey) {
      return fail('no_target', 'Command requires an active target.');
    }
    const t = this.#readNow(now);
    const readyAt = this.#cooldowns.get(slotKey);
    if (readyAt !== undefined && t < readyAt) {
      return fail('on_cooldown', `Command ready in ${readyAt - t}ms.`);
    }
    this.#cooldowns.set(slotKey, t + cmd.cooldownMs);
    return ok({
      command: Object.freeze({ slotKey, targetKey: this.#activeTargetKey, readyAtMs: t + cmd.cooldownMs }),
    });
  }

  getSnapshot({ now } = {}) {
    const t = this.#readNow(now);
    const commands = [...this.#slots.values()].map((c) => {
      const readyAt = this.#cooldowns.get(c.slotKey);
      const remainingMs = readyAt !== undefined ? Math.max(0, readyAt - t) : 0;
      return Object.freeze({ ...c, remainingMs, ready: remainingMs === 0 });
    });
    return Object.freeze({
      stored: this.#stored,
      activeTargetKey: this.#activeTargetKey,
      commands: Object.freeze(commands),
    });
  }
}

// ---------------------------------------------------------------------------
// 8. LootLotteryModel (SwgCuiLootBox & SwgCuiGroupLootLottery)
// ---------------------------------------------------------------------------
export class LootLotteryModel {
  #items = new Map();
  #expiresAtMs = null;
  #resolved = false;
  #windowDurationMs;
  #maxEntrants;
  #readNow;

  constructor({ windowDurationMs = SWG_LOTTERY_LIMITS.windowDurationMs, maxEntrants = 64, clock } = {}) {
    this.#windowDurationMs = Math.max(1000, Number.isFinite(safeNum(windowDurationMs))
      ? safeNum(windowDurationMs)
      : SWG_LOTTERY_LIMITS.windowDurationMs);
    this.#maxEntrants = clamp(Math.trunc(finiteOr(maxEntrants, 64)), 1, 256);
    this.#readNow = makeMonotonicReader(clock);
  }

  openLottery(items = [], { now } = {}) {
    const t = this.#readNow(now);
    this.#items.clear();
    this.#resolved = false;
    this.#expiresAtMs = t + this.#windowDurationMs;
    const src = Array.isArray(items) ? items : [];
    const itemLimit = Math.min(src.length, SWG_LOTTERY_LIMITS.maxItems);
    for (let i = 0; i < itemLimit; i += 1) {
      if (!Object.hasOwn(src, i)) continue;
      const raw = src[i];
      if (!raw || !isPlainKey(raw.key)) continue;
      this.#items.set(raw.key, {
        key: raw.key,
        name: sanitizeLine(raw.name ?? raw.key, 64) || raw.key,
        selectedBy: new Set(),
        winnerKey: null,
      });
    }
    return this.#expiresAtMs;
  }

  toggleSelection(playerKey, itemKey, selected = true, { now } = {}) {
    if (this.#resolved) return fail('already_resolved', 'Loot lottery has already resolved.');
    const t = this.#readNow(now);
    if (this.#expiresAtMs !== null && t >= this.#expiresAtMs) {
      return fail('expired', 'Loot lottery window has expired.');
    }
    if (!isPlainKey(playerKey)) return fail('invalid_player_key', 'Invalid player key.');
    const item = this.#items.get(itemKey);
    if (!item) return fail('unknown_item', 'Loot item not found.');
    if (selected) {
      if (!item.selectedBy.has(playerKey) && item.selectedBy.size >= this.#maxEntrants) {
        return fail('too_many_entrants', 'Maximum entrants reached for this loot item.');
      }
      item.selectedBy.add(playerKey);
    } else item.selectedBy.delete(playerKey);
    return ok({ itemKey, playerKey, selected: Boolean(selected), count: item.selectedBy.size });
  }

  // Deterministic optional RNG function (() => [0, 1)) for testable resolution.
  resolve(rng = () => 0) {
    if (this.#resolved) return this.getResults();
    const rand = typeof rng === 'function' ? rng : () => 0;
    this.#resolved = true;
    for (const item of this.#items.values()) {
      const entrants = [...item.selectedBy].sort();
      if (entrants.length === 0) {
        item.winnerKey = null;
      } else {
        const idx = clamp(Math.floor(clamp(safeNum(rand()), 0, 0.999999999) * entrants.length), 0, entrants.length - 1);
        item.winnerKey = entrants[idx];
      }
    }
    return this.getResults();
  }

  getResults({ now } = {}) {
    const t = this.#readNow(now);
    const remainingMs = this.#expiresAtMs === null ? 0 : Math.max(0, this.#expiresAtMs - t);
    const items = [...this.#items.values()].map((item) => Object.freeze({
      key: item.key,
      name: item.name,
      entrants: Object.freeze([...item.selectedBy].sort()),
      winnerKey: item.winnerKey,
    }));
    return Object.freeze({
      resolved: this.#resolved,
      expired: this.#expiresAtMs !== null && t >= this.#expiresAtMs,
      remainingMs,
      items: Object.freeze(items),
    });
  }
}
