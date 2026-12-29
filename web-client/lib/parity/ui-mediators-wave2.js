// Pure, zero-dependency, browser/Node-safe state models for SWG Tier 5-6 UI mediators.
// Cross-checked against native C++ mediators in swgClientUserInterface/src/shared/page/:
//   - SwgCuiAuctionPaneTypes.h, SwgCuiAuctionBid.cpp, SwgCuiAuctionFilter.cpp (AuctionBazaarModel)
//   - SwgCuiCraft{Draft,Assembly,Experiment,Customize,Summary}.cpp              (CraftingSessionModel)
//   - SwgCuiSurvey.cpp                                                         (SurveyToolModel)
//   - SwgCuiQuestJournal.cpp, SwgCuiQuestHelper.cpp                            (QuestJournalModel)
//   - SwgCuiMissionBrowser.cpp, SwgCuiMissionBrowser_TableModel.cpp            (MissionBrowserModel)
//   - SwgCuiPermissionList.cpp                                                 (GuildRosterModel)
//   - SwgCuiGroup.cpp, SwgCuiGroupLootLottery.cpp                              (GroupPartyModel)
//   - SwgCuiPlanetMap.cpp                                                      (PlanetMapModel)

export const SWG_AUCTION_PANE_TYPES = Object.freeze([
  'all',
  'mySales',
  'myBids',
  'available',
  'vendorSellerSelling',
  'vendorSellerOffers',
  'vendorSellerStockroom',
  'vendorBuyerSelling',
  'vendorBuyerOffers',
  'location',
]);

export const SWG_CRAFTING_STAGES = Object.freeze([
  'idle',
  'draft',
  'assembly',
  'experiment',
  'customize',
  'summary',
]);

export const SWG_SURVEY_LIMITS = Object.freeze({
  minRange: 32,
  maxRange: 1024,
  defaultRange: 128,
  minResolution: 3,
  maxResolution: 15,
  defaultResolution: 5,
  thresholdMin: 0.1, // SwgCuiSurvey.cpp:54
  defaultMaxHistory: 16,
});

export const SWG_QUEST_LIMITS = Object.freeze({
  maxActiveQuests: 100,
  maxCompletedQuests: 500,
  maxTasksPerQuest: 16, // SwgCuiQuestHelper.cpp:73
  flashRemainingMs: 10_000, // SwgCuiQuestHelper.cpp:76
});

export const SWG_MISSION_TYPES = Object.freeze([
  'destroy',
  'deliver',
  'bounty',
  'dancer',
  'musician',
  'crafting',
  'recon',
  'survey',
  'hunting',
  'escort',
  'other',
]);

export const SWG_GUILD_PERMISSIONS = Object.freeze({
  NONE: 0,
  MAIL: 1 << 0,
  SPONSOR: 1 << 1,
  TITLE: 1 << 2,
  ACCEPT: 1 << 3,
  KICK: 1 << 4,
  WAR: 1 << 5,
  NAMECHANGE: 1 << 6,
  DISBAND: 1 << 7,
  ALLEGIANCE: 1 << 8,
  RANK: 1 << 9,
});

export const SWG_GROUP_LIMITS = Object.freeze({
  minSize: 1,
  maxSize: 8, // SwgCuiGroup.cpp:77
  maxPendingInvites: 16,
  defaultInviteTtlMs: 30_000,
});

export const SWG_GROUP_LOOT_RULES = Object.freeze({
  freeForAll: 'FF',
  masterLooter: 'ML',
  lottery: 'LO',
  random: 'RN',
});

export const SWG_PLANET_MAP_LIMITS = Object.freeze({
  defaultMapWidth: 16_384,
  minMapWidth: 512,
  maxMapWidth: 65_536,
  maxLocations: 1_024,
});

const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const ALL_GUILD_PERMISSION_BITS = Object.values(SWG_GUILD_PERMISSIONS).reduce((acc, bit) => acc | bit, 0);

function isPlainKey(value) {
  return typeof value === 'string' && SAFE_KEY_RE.test(value) && !FORBIDDEN_KEYS.has(value);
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

function normalizePermissionMask(flag) {
  const raw = safeNum(flag);
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > ALL_GUILD_PERMISSION_BITS) {
    return null;
  }
  if ((raw & ~ALL_GUILD_PERMISSION_BITS) !== 0) {
    return null;
  }
  return raw;
}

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

function fail(code, error) {
  return Object.freeze({ ok: false, code, error });
}

function ok(extra = {}) {
  return Object.freeze({ ok: true, ...extra });
}

function defaultClock() {
  if (typeof globalThis.performance?.now === 'function') {
    return globalThis.performance.now();
  }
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
// 1. AuctionBazaarModel (SwgCuiAuctionPaneTypes, Bid, Buy, Filter, List)
// ---------------------------------------------------------------------------
const AUCTION_PANE_SET = new Set(SWG_AUCTION_PANE_TYPES);
const AUCTION_SORT_KEYS = new Set(['name', 'price', 'timeLeft', 'seller', 'type']);

export class AuctionBazaarModel {
  #listings = new Map();
  #retrievedQueue = [];
  #retrievedSet = new Set();
  #maxListings;
  #maxRetrievedQueue;
  #pane = 'all';
  #filter = {
    query: '',
    category: null,
    planet: null,
    minPrice: 0,
    maxPrice: Number.MAX_SAFE_INTEGER,
    instantOnly: false,
  };
  #sortKey = 'price';
  #sortDir = 'asc';
  #page = 1;
  #pageSize = 20;
  #readNow;

  constructor({ maxListings = 500, maxRetrievedQueue = 100, pageSize = 20, clock } = {}) {
    this.#maxListings = clamp(Math.trunc(finiteOr(maxListings, 500)), 1, 5000);
    this.#maxRetrievedQueue = clamp(Math.trunc(finiteOr(maxRetrievedQueue, 100)), 1, 500);
    this.#pageSize = clamp(Math.trunc(finiteOr(pageSize, 20)), 1, 100);
    this.#readNow = makeMonotonicReader(clock);
  }

  setPane(pane) {
    if (!AUCTION_PANE_SET.has(pane)) return false;
    this.#pane = pane;
    this.#page = 1;
    return true;
  }

  getPane() {
    return this.#pane;
  }

  setFilter(next = {}) {
    if (!next || typeof next !== 'object') return false;
    if (next.query !== undefined) this.#filter.query = sanitizeText(next.query, 64).toLowerCase();
    if (next.category !== undefined) {
      this.#filter.category = next.category ? sanitizeText(next.category, 48).toLowerCase() : null;
    }
    if (next.planet !== undefined) {
      this.#filter.planet = next.planet ? sanitizeText(next.planet, 32).toLowerCase() : null;
    }
    if (next.minPrice !== undefined) this.#filter.minPrice = safeNonNegInt(next.minPrice, 0);
    if (next.maxPrice !== undefined) {
      const m = safeNum(next.maxPrice);
      this.#filter.maxPrice = Number.isFinite(m) && m >= 0
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(m))
        : Number.MAX_SAFE_INTEGER;
    }
    if (this.#filter.minPrice > this.#filter.maxPrice) {
      const tmp = this.#filter.minPrice;
      this.#filter.minPrice = this.#filter.maxPrice;
      this.#filter.maxPrice = tmp;
    }
    if (next.instantOnly !== undefined) this.#filter.instantOnly = Boolean(next.instantOnly);
    this.#page = 1;
    return true;
  }

  setSort(key, dir = 'asc') {
    if (!AUCTION_SORT_KEYS.has(key)) return false;
    this.#sortKey = key;
    this.#sortDir = dir === 'desc' ? 'desc' : 'asc';
    return true;
  }

  setPage(page) {
    const p = Math.trunc(safeNum(page));
    if (!Number.isFinite(p) || p < 1) return false;
    this.#page = p;
    return true;
  }

  setPageSize(size) {
    const s = Math.trunc(safeNum(size));
    if (!Number.isFinite(s) || s < 1 || s > 100) return false;
    this.#pageSize = s;
    this.#page = 1;
    return true;
  }

  upsertListing(raw) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return null;
    if (!this.#listings.has(raw.key) && this.#listings.size >= this.#maxListings) {
      const oldest = this.#listings.keys().next().value;
      if (oldest !== undefined) this.#listings.delete(oldest);
    }
    const price = safeNonNegInt(raw.price, 0);
    const highBid = safeNonNegInt(raw.highBid, 0);
    const instant = Boolean(raw.instant);
    const buyoutPrice = instant
      ? price
      : raw.buyoutPrice !== undefined && raw.buyoutPrice !== null
        ? safeNonNegInt(raw.buyoutPrice, 0)
        : null;
    const pane = AUCTION_PANE_SET.has(raw.pane) ? raw.pane : 'all';
    const expiresAtMs = raw.expiresAtMs !== undefined && raw.expiresAtMs !== null && Number.isFinite(safeNum(raw.expiresAtMs))
      ? safeNum(raw.expiresAtMs)
      : null;

    const entry = Object.freeze({
      key: raw.key,
      name: sanitizeText(raw.name ?? 'Item', 64) || 'Item',
      seller: sanitizeText(raw.seller ?? 'Unknown', 48) || 'Unknown',
      sellerKey: isPlainKey(raw.sellerKey) ? raw.sellerKey : null,
      category: sanitizeText(raw.category ?? 'misc', 48).toLowerCase() || 'misc',
      planet: sanitizeText(raw.planet ?? '', 32).toLowerCase() || null,
      type: sanitizeText(raw.type ?? 'auction', 32).toLowerCase() || 'auction',
      pane,
      price,
      highBid,
      buyoutPrice,
      instant,
      expiresAtMs,
    });
    this.#listings.set(entry.key, entry);
    return entry;
  }

  removeListing(key) {
    if (!isPlainKey(key)) return false;
    return this.#listings.delete(key);
  }

  getPageView({ now } = {}) {
    const t = this.#readNow(now);
    const matched = [];
    for (const item of this.#listings.values()) {
      if (this.#pane !== 'all' && item.pane !== this.#pane) continue;
      if (this.#filter.instantOnly && !item.instant && (item.buyoutPrice === null || item.buyoutPrice <= 0)) continue;
      if (this.#filter.category && item.category !== this.#filter.category) continue;
      if (this.#filter.planet && item.planet !== this.#filter.planet) continue;
      const effectivePrice = item.instant ? item.price : Math.max(item.price, item.highBid);
      if (effectivePrice < this.#filter.minPrice || effectivePrice > this.#filter.maxPrice) continue;
      if (this.#filter.query) {
        const hay = `${item.name} ${item.seller} ${item.category}`.toLowerCase();
        if (!hay.includes(this.#filter.query)) continue;
      }
      const timeLeftMs = item.expiresAtMs === null ? null : Math.max(0, item.expiresAtMs - t);
      matched.push(Object.freeze({ ...item, effectivePrice, timeLeftMs }));
    }

    const dir = this.#sortDir === 'desc' ? -1 : 1;
    matched.sort((a, b) => {
      let cmp = 0;
      if (this.#sortKey === 'name') cmp = compareText(a.name.toLowerCase(), b.name.toLowerCase());
      else if (this.#sortKey === 'seller') cmp = compareText(a.seller.toLowerCase(), b.seller.toLowerCase());
      else if (this.#sortKey === 'type') cmp = compareText(a.type, b.type);
      else if (this.#sortKey === 'timeLeft') {
        const ta = a.timeLeftMs === null ? Infinity : a.timeLeftMs;
        const tb = b.timeLeftMs === null ? Infinity : b.timeLeftMs;
        cmp = ta - tb;
      } else {
        cmp = a.effectivePrice - b.effectivePrice;
      }
      return (cmp || compareText(a.key, b.key)) * dir;
    });

    const totalItems = matched.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / this.#pageSize));
    const page = clamp(this.#page, 1, totalPages);
    this.#page = page;
    const start = (page - 1) * this.#pageSize;
    const items = matched.slice(start, start + this.#pageSize);

    return Object.freeze({
      pane: this.#pane,
      page,
      pageSize: this.#pageSize,
      totalItems,
      totalPages,
      sortKey: this.#sortKey,
      sortDir: this.#sortDir,
      items: Object.freeze(items),
    });
  }

  validateBid(key, amount, { proxyAmount, availableCredits, bidderKey = null, now } = {}) {
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid listing key.');
    const item = this.#listings.get(key);
    if (!item) return fail('unknown_listing', 'Listing not found.');
    if (item.instant) return fail('instant_sale_only', 'Instant sales must be bought out.');
    if (bidderKey && item.sellerKey && bidderKey === item.sellerKey) {
      return fail('self_bid', 'Cannot bid on your own listing.');
    }
    const t = this.#readNow(now);
    if (item.expiresAtMs !== null && t >= item.expiresAtMs) {
      return fail('expired', 'Listing has expired.');
    }
    const bidNum = safeNum(amount);
    if (!Number.isSafeInteger(bidNum) || bidNum <= 0) {
      return fail('invalid_amount', 'Bid amount must be a positive integer.');
    }
    if (item.highBid >= Number.MAX_SAFE_INTEGER) {
      return fail('bid_overflow', 'Listing high bid has reached maximum safe integer value.');
    }
    const minRequired = Math.max(item.price, item.highBid + 1);
    if (bidNum < minRequired) {
      return fail('bid_too_low', `Bid must be at least ${minRequired}.`);
    }
    let proxy = bidNum;
    if (proxyAmount !== undefined && proxyAmount !== null) {
      const pNum = safeNum(proxyAmount);
      if (!Number.isSafeInteger(pNum) || pNum < bidNum) {
        return fail('invalid_proxy_bid', 'Proxy bid must be an integer >= bid amount.');
      }
      proxy = pNum;
    }
    if (availableCredits !== undefined && availableCredits !== null) {
      const credits = safeNum(availableCredits);
      if (!Number.isFinite(credits) || proxy > credits) {
        return fail('insufficient_credits', 'Insufficient credits for bid.');
      }
    }
    return ok({
      action: Object.freeze({ type: 'bid', key: item.key, amount: bidNum, proxyAmount: proxy }),
    });
  }

  validateBuyout(key, { availableCredits, buyerKey = null, now } = {}) {
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid listing key.');
    const item = this.#listings.get(key);
    if (!item) return fail('unknown_listing', 'Listing not found.');
    if (buyerKey && item.sellerKey && buyerKey === item.sellerKey) {
      return fail('self_purchase', 'Cannot buy your own listing.');
    }
    const t = this.#readNow(now);
    if (item.expiresAtMs !== null && t >= item.expiresAtMs) {
      return fail('expired', 'Listing has expired.');
    }
    if (!item.instant && (item.buyoutPrice === null || item.buyoutPrice <= 0)) {
      return fail('no_buyout', 'Listing has no buyout price.');
    }
    const total = item.instant ? item.price : item.buyoutPrice;
    if (availableCredits !== undefined && availableCredits !== null) {
      const credits = safeNum(availableCredits);
      if (!Number.isFinite(credits) || total > credits) {
        return fail('insufficient_credits', 'Insufficient credits for buyout.');
      }
    }
    return ok({
      action: Object.freeze({ type: 'buyout', key: item.key, amount: total }),
    });
  }

  enqueueRetrieved(raw) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return false;
    if (this.#retrievedSet.has(raw.key)) return false;
    while (this.#retrievedQueue.length >= this.#maxRetrievedQueue) {
      const evicted = this.#retrievedQueue.shift();
      if (evicted) this.#retrievedSet.delete(evicted.key);
    }
    const entry = Object.freeze({
      key: raw.key,
      name: sanitizeText(raw.name ?? 'Item', 64) || 'Item',
      location: sanitizeText(raw.location ?? 'bazaar', 48) || 'bazaar',
    });
    this.#retrievedQueue.push(entry);
    this.#retrievedSet.add(entry.key);
    return true;
  }

  dequeueRetrieved() {
    const item = this.#retrievedQueue.shift() ?? null;
    if (item) this.#retrievedSet.delete(item.key);
    return item;
  }

  getRetrievedQueue() {
    return Object.freeze([...this.#retrievedQueue]);
  }
}

// ---------------------------------------------------------------------------
// 2. CraftingSessionModel (SwgCuiCraft{Draft,Assembly,Experiment,Customize,Summary})
// ---------------------------------------------------------------------------
const VALID_CRAFT_TRANSITIONS = Object.freeze({
  idle: new Set(['draft']),
  draft: new Set(['assembly']),
  assembly: new Set(['experiment', 'customize', 'summary']),
  experiment: new Set(['customize', 'summary']),
  customize: new Set(['summary']),
  summary: new Set(['idle', 'draft']),
});

export class CraftingSessionModel {
  #stage = 'idle';
  #schematicKey = null;
  #schematicName = null;
  #slots = new Map();
  #experimentBudget = 0;
  #experimentSpent = 0;
  #attributes = new Map();
  #customization = new Map();
  #riskPercent = 0;

  getStage() {
    return this.#stage;
  }

  startDraft({ schematicKey, schematicName = 'Schematic', slots = [], experimentBudget = 0 } = {}) {
    if (!isPlainKey(schematicKey)) return fail('invalid_schematic_key', 'Invalid schematic key.');
    if (!Object.hasOwn(VALID_CRAFT_TRANSITIONS, this.#stage) || !VALID_CRAFT_TRANSITIONS[this.#stage].has('draft')) {
      return fail('invalid_transition', `Cannot transition from ${this.#stage} to draft.`);
    }
    this.#slots.clear();
    this.#attributes.clear();
    this.#customization.clear();
    this.#schematicKey = schematicKey;
    this.#schematicName = sanitizeText(schematicName, 64) || 'Schematic';
    this.#experimentBudget = safeNonNegInt(experimentBudget, 0);
    this.#experimentSpent = 0;
    this.#riskPercent = 0;

    if (Array.isArray(slots)) {
      const slotLimit = Math.min(slots.length, 32);
      for (let i = 0; i < slotLimit; i += 1) {
        if (!Object.hasOwn(slots, i)) continue;
        const slot = slots[i];
        if (!slot || !isPlainKey(slot.key)) continue;
        const required = slot.required !== false;
        const maxQuantity = Math.max(1, safeNonNegInt(slot.quantity ?? 1, 1));
        const allowedTags = Array.isArray(slot.allowedTags)
          ? slot.allowedTags.slice(0, 32).map((t) => sanitizeText(t, 32).toLowerCase()).filter(Boolean)
          : [];
        this.#slots.set(slot.key, {
          key: slot.key,
          name: sanitizeText(slot.name ?? slot.key, 48) || slot.key,
          required,
          maxQuantity,
          allowedTags: Object.freeze(allowedTags),
          filledKey: null,
          filledTag: null,
          filledQuantity: 0,
        });
      }
    }

    this.#stage = 'draft';
    return ok({ stage: this.#stage });
  }

  fillSlot(slotKey, { itemKey, tag = null, quantity = 1 } = {}) {
    if (this.#stage !== 'draft' && this.#stage !== 'assembly') {
      return fail('wrong_stage', `Cannot fill slots during ${this.#stage}.`);
    }
    if (!isPlainKey(slotKey) || !this.#slots.has(slotKey)) {
      return fail('unknown_slot', 'Ingredient slot not found.');
    }
    if (!isPlainKey(itemKey)) {
      return fail('invalid_item_key', 'Ingredient key must be an opaque local key.');
    }
    const slot = this.#slots.get(slotKey);
    const normTag = tag ? sanitizeText(tag, 32).toLowerCase() : null;
    if (slot.allowedTags.length > 0 && (!normTag || !slot.allowedTags.includes(normTag))) {
      return fail('incompatible_ingredient', 'Ingredient tag is not allowed in this slot.');
    }
    const qty = Math.trunc(safeNum(quantity));
    if (!Number.isFinite(qty) || qty < 1 || qty > slot.maxQuantity) {
      return fail('invalid_quantity', `Quantity must be between 1 and ${slot.maxQuantity}.`);
    }
    slot.filledKey = itemKey;
    slot.filledTag = normTag;
    slot.filledQuantity = qty;
    return ok({ slotKey, itemKey, quantity: qty });
  }

  clearSlot(slotKey) {
    if (this.#stage !== 'draft' && this.#stage !== 'assembly') return false;
    const slot = this.#slots.get(slotKey);
    if (!slot) return false;
    slot.filledKey = null;
    slot.filledTag = null;
    slot.filledQuantity = 0;
    return true;
  }

  areRequiredSlotsFilled() {
    for (const slot of this.#slots.values()) {
      if (slot.required && (slot.filledKey === null || slot.filledQuantity < slot.maxQuantity)) {
        return false;
      }
    }
    return true;
  }

  registerAttribute(attrKey, { label = attrKey, value = 0, max = 100 } = {}) {
    if (this.#stage === 'idle' || this.#stage === 'summary') return false;
    if (!isPlainKey(attrKey)) return false;
    if (!this.#attributes.has(attrKey) && this.#attributes.size >= 64) return false;
    const maxVal = Math.max(1, Number.isFinite(safeNum(max)) ? safeNum(max) : 100);
    const curVal = clamp(safeNum(value), 0, maxVal);
    this.#attributes.set(attrKey, {
      key: attrKey,
      label: sanitizeText(label, 48) || attrKey,
      value: curVal,
      max: maxVal,
      pointsAllocated: 0,
    });
    return true;
  }

  allocateExperimentPoints(attrKey, points) {
    if (this.#stage !== 'experiment') {
      return fail('wrong_stage', 'Experiment points can only be allocated during experiment stage.');
    }
    const attr = this.#attributes.get(attrKey);
    if (!attr) return fail('unknown_attribute', 'Attribute not found.');
    if (typeof points !== 'number' || !Number.isSafeInteger(points) || points === 0) {
      return fail('invalid_points', 'Points delta must be a non-zero integer.');
    }
    const delta = points;
    const remaining = this.#experimentBudget - this.#experimentSpent;
    if (delta > 0 && delta > remaining) {
      return fail('insufficient_points', 'Insufficient experimentation points remaining.');
    }
    if (delta < 0 && attr.pointsAllocated + delta < 0) {
      return fail('negative_allocation', 'Cannot deallocate more points than assigned to attribute.');
    }
    attr.pointsAllocated += delta;
    this.#experimentSpent += delta;
    this.#riskPercent = clamp(Math.round((this.#experimentSpent / Math.max(1, this.#experimentBudget)) * 100), 0, 100);
    return ok({
      attrKey,
      pointsAllocated: attr.pointsAllocated,
      remainingPoints: this.#experimentBudget - this.#experimentSpent,
      riskPercent: this.#riskPercent,
    });
  }

  setCustomization(key, value) {
    if (this.#stage !== 'customize') return fail('wrong_stage', 'Customization only allowed in customize stage.');
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid customization key.');
    if (!this.#customization.has(key) && this.#customization.size >= 64) {
      return fail('too_many_customizations', 'Maximum customization entries reached.');
    }
    const v = Math.trunc(safeNum(value));
    if (!Number.isFinite(v) || v < 0 || v > 255) {
      return fail('invalid_value', 'Customization value must be an integer between 0 and 255.');
    }
    this.#customization.set(key, v);
    return ok({ key, value: v });
  }

  advanceTo(nextStage) {
    if (!Object.hasOwn(VALID_CRAFT_TRANSITIONS, this.#stage) || !VALID_CRAFT_TRANSITIONS[this.#stage].has(nextStage)) {
      return fail('invalid_transition', `Cannot transition from ${this.#stage} to ${nextStage}.`);
    }
    if (nextStage === 'assembly' && !this.areRequiredSlotsFilled()) {
      return fail('missing_ingredients', 'All required ingredient slots must be filled before assembly.');
    }
    this.#stage = nextStage;
    return ok({ stage: this.#stage });
  }

  cancel() {
    this.#stage = 'idle';
    this.#schematicKey = null;
    this.#schematicName = null;
    this.#slots.clear();
    this.#attributes.clear();
    this.#customization.clear();
    this.#experimentBudget = 0;
    this.#experimentSpent = 0;
    this.#riskPercent = 0;
  }

  getSnapshot() {
    return Object.freeze({
      stage: this.#stage,
      schematicKey: this.#schematicKey,
      schematicName: this.#schematicName,
      requiredSlotsFilled: this.areRequiredSlotsFilled(),
      slots: Object.freeze([...this.#slots.values()].map((s) => Object.freeze({ ...s }))),
      experimentBudget: this.#experimentBudget,
      experimentSpent: this.#experimentSpent,
      remainingPoints: Math.max(0, this.#experimentBudget - this.#experimentSpent),
      riskPercent: this.#riskPercent,
      attributes: Object.freeze([...this.#attributes.values()].map((a) => Object.freeze({ ...a }))),
      customization: Object.freeze(Object.fromEntries(this.#customization)),
    });
  }
}

// ---------------------------------------------------------------------------
// 3. SurveyToolModel (SwgCuiSurvey)
// ---------------------------------------------------------------------------
export class SurveyToolModel {
  #range;
  #resolution;
  #resourceKey = null;
  #resourceName = null;
  #history = [];
  #maxHistory;
  #lastSurvey = null;
  #readNow;

  constructor({
    range = SWG_SURVEY_LIMITS.defaultRange,
    resolution = SWG_SURVEY_LIMITS.defaultResolution,
    maxHistory = SWG_SURVEY_LIMITS.defaultMaxHistory,
    clock,
  } = {}) {
    this.#range = clamp(safeNum(range), SWG_SURVEY_LIMITS.minRange, SWG_SURVEY_LIMITS.maxRange);
    this.#resolution = clamp(
      Math.trunc(finiteOr(resolution, SWG_SURVEY_LIMITS.defaultResolution)),
      SWG_SURVEY_LIMITS.minResolution,
      SWG_SURVEY_LIMITS.maxResolution,
    );
    this.#maxHistory = clamp(
      Math.trunc(finiteOr(maxHistory, SWG_SURVEY_LIMITS.defaultMaxHistory)),
      1,
      128,
    );
    this.#readNow = makeMonotonicReader(clock);
  }

  setRange(range) {
    this.#range = clamp(safeNum(range), SWG_SURVEY_LIMITS.minRange, SWG_SURVEY_LIMITS.maxRange);
    return this.#range;
  }

  getRange() {
    return this.#range;
  }

  setResolution(resolution) {
    this.#resolution = clamp(
      Math.trunc(safeNum(resolution) || SWG_SURVEY_LIMITS.defaultResolution),
      SWG_SURVEY_LIMITS.minResolution,
      SWG_SURVEY_LIMITS.maxResolution,
    );
    return this.#resolution;
  }

  getResolution() {
    return this.#resolution;
  }

  recordSurvey({ resourceKey, resourceName = 'Resource', center = { x: 0, z: 0 }, points = [], now } = {}) {
    if (!isPlainKey(resourceKey)) return fail('invalid_resource_key', 'Invalid resource key.');
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.z)) {
      return fail('invalid_center', 'Survey center coordinates must be finite.');
    }
    const t = this.#readNow(now);
    const maxPts = this.#resolution * this.#resolution;
    const normalized = [];
    let peak = null;

    const pts = Array.isArray(points) ? points : [];
    const ptLimit = Math.min(pts.length, maxPts);
    for (let i = 0; i < ptLimit; i += 1) {
      if (!Object.hasOwn(pts, i)) continue;
      const raw = pts[i];
      if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.z)) continue;
      const rawEff = safeNum(raw.efficiency);
      if (Number.isNaN(rawEff)) continue;
      const efficiency = clamp(rawEff, 0, 1);
      const dx = raw.x - center.x;
      const dz = raw.z - center.z;
      const distance = Math.hypot(dx, dz);
      if (!Number.isFinite(dx) || !Number.isFinite(dz) || !Number.isFinite(distance)) continue;
      const nx = clamp(dx / this.#range, -1, 1);
      const ny = clamp(-dz / this.#range, -1, 1);
      const aboveThreshold = efficiency >= SWG_SURVEY_LIMITS.thresholdMin;
      const point = Object.freeze({
        x: raw.x,
        z: raw.z,
        nx: nx || 0,
        ny: ny || 0,
        distance,
        efficiency,
        percent: Math.round(efficiency * 1000) / 10,
        aboveThreshold,
      });
      normalized.push(point);
      if (!peak || point.efficiency > peak.efficiency) {
        peak = point;
      }
    }

    const record = Object.freeze({
      timestampMs: t,
      resourceKey,
      resourceName: sanitizeText(resourceName, 64) || 'Resource',
      range: this.#range,
      resolution: this.#resolution,
      center: Object.freeze({ x: center.x, z: center.z }),
      points: Object.freeze(normalized),
      peak,
    });

    this.#resourceKey = resourceKey;
    this.#resourceName = record.resourceName;
    this.#lastSurvey = record;
    if (this.#history.length >= this.#maxHistory) {
      this.#history.shift();
    }
    this.#history.push(record);
    return ok({ survey: record });
  }

  getLastSurvey() {
    return this.#lastSurvey;
  }

  getPeak() {
    return this.#lastSurvey?.peak ?? null;
  }

  getHistory() {
    return Object.freeze([...this.#history]);
  }

  getSummary() {
    return Object.freeze({
      resourceKey: this.#resourceKey,
      resourceName: this.#resourceName,
      range: this.#range,
      resolution: this.#resolution,
      historyCount: this.#history.length,
      peak: this.getPeak(),
    });
  }
}

// ---------------------------------------------------------------------------
// 4. QuestJournalModel (SwgCuiQuestJournal & SwgCuiQuestHelper)
// ---------------------------------------------------------------------------
export class QuestJournalModel {
  #active = new Map();
  #completed = new Map();
  #helperQuestKey = null;
  #helperTaskKeys = new Set();
  #readNow;

  constructor({ clock } = {}) {
    this.#readNow = makeMonotonicReader(clock);
  }

  upsertQuest(raw, { now } = {}) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return null;
    const t = this.#readNow(now);
    const completed = Boolean(raw.completed);
    const tasks = [];
    const rawTasks = Array.isArray(raw.tasks) ? raw.tasks : [];
    const taskLimit = Math.min(rawTasks.length, SWG_QUEST_LIMITS.maxTasksPerQuest);
    for (let i = 0; i < taskLimit; i += 1) {
      if (!Object.hasOwn(rawTasks, i)) continue;
      const task = rawTasks[i];
      if (!task || !isPlainKey(task.key)) continue;
      const targetCount = Math.max(1, safeNonNegInt(task.targetCount ?? 1, 1));
      const currentCount = clamp(safeNonNegInt(task.currentCount ?? 0, 0), 0, targetCount);
      const taskDone = Boolean(task.completed) || currentCount >= targetCount;
      const expiresAtMs = task.expiresAtMs !== undefined && task.expiresAtMs !== null && Number.isFinite(safeNum(task.expiresAtMs))
        ? safeNum(task.expiresAtMs)
        : null;
      tasks.push({
        key: task.key,
        title: sanitizeText(task.title ?? task.key, 64) || task.key,
        currentCount,
        targetCount,
        ratio: currentCount / targetCount,
        completed: taskDone,
        expiresAtMs,
      });
    }

    const quest = {
      key: raw.key,
      title: sanitizeText(raw.title ?? raw.key, 64) || raw.key,
      level: Math.max(1, safeNonNegInt(raw.level ?? 1, 1)),
      category: sanitizeText(raw.category ?? 'general', 32) || 'general',
      completed,
      updatedAtMs: t,
      tasks,
    };

    if (completed) {
      this.#active.delete(quest.key);
      if (!this.#completed.has(quest.key) && this.#completed.size >= SWG_QUEST_LIMITS.maxCompletedQuests) {
        const oldest = this.#completed.keys().next().value;
        if (oldest !== undefined) this.#completed.delete(oldest);
      }
      this.#completed.set(quest.key, quest);
      if (this.#helperQuestKey === quest.key) {
        this.#helperQuestKey = null;
        this.#helperTaskKeys.clear();
      }
    } else {
      this.#completed.delete(quest.key);
      if (!this.#active.has(quest.key) && this.#active.size >= SWG_QUEST_LIMITS.maxActiveQuests) {
        const oldest = this.#active.keys().next().value;
        if (oldest !== undefined) {
          this.#active.delete(oldest);
          if (this.#helperQuestKey === oldest) {
            this.#helperQuestKey = null;
            this.#helperTaskKeys.clear();
          }
        }
      }
      this.#active.set(quest.key, quest);
      if (this.#helperQuestKey === quest.key && this.#helperTaskKeys.size > 0) {
        const valid = new Set(quest.tasks.map((task) => task.key));
        for (const tk of [...this.#helperTaskKeys]) {
          if (!valid.has(tk)) this.#helperTaskKeys.delete(tk);
        }
      }
    }
    return this.#projectQuest(quest, t);
  }

  updateTaskProgress(questKey, taskKey, currentCount, { now } = {}) {
    const quest = this.#active.get(questKey);
    if (!quest) return fail('unknown_quest', 'Active quest not found.');
    const task = quest.tasks.find((item) => item.key === taskKey);
    if (!task) return fail('unknown_task', 'Task not found in quest.');
    const t = this.#readNow(now);
    task.currentCount = clamp(safeNonNegInt(currentCount, 0), 0, task.targetCount);
    task.ratio = task.currentCount / task.targetCount;
    task.completed = task.completed || task.currentCount >= task.targetCount;
    quest.updatedAtMs = t;
    return ok({ task: this.#projectTask(task, t) });
  }

  completeQuest(questKey, { now } = {}) {
    const quest = this.#active.get(questKey);
    if (!quest) return false;
    return Boolean(this.upsertQuest({ ...quest, completed: true }, { now }));
  }

  removeQuest(questKey) {
    const removed = this.#active.delete(questKey) || this.#completed.delete(questKey);
    if (this.#helperQuestKey === questKey) {
      this.#helperQuestKey = null;
      this.#helperTaskKeys.clear();
    }
    return removed;
  }

  setHelper(questKey, taskKeys = null) {
    if (questKey === null) {
      this.#helperQuestKey = null;
      this.#helperTaskKeys.clear();
      return true;
    }
    const quest = this.#active.get(questKey);
    if (!quest) return false;
    this.#helperQuestKey = questKey;
    this.#helperTaskKeys.clear();
    if (Array.isArray(taskKeys)) {
      const valid = new Set(quest.tasks.map((task) => task.key));
      const scanLimit = Math.min(taskKeys.length, 256);
      for (let i = 0; i < scanLimit; i += 1) {
        if (!Object.hasOwn(taskKeys, i)) continue;
        const tk = taskKeys[i];
        if (valid.has(tk)) this.#helperTaskKeys.add(tk);
      }
    }
    return true;
  }

  getHelperView({ now } = {}) {
    if (!this.#helperQuestKey) return null;
    const quest = this.#active.get(this.#helperQuestKey);
    if (!quest) return null;
    const t = this.#readNow(now);
    const tasks = this.#helperTaskKeys.size > 0
      ? quest.tasks.filter((task) => this.#helperTaskKeys.has(task.key))
      : quest.tasks.filter((task) => !task.completed);
    return Object.freeze({
      questKey: quest.key,
      title: quest.title,
      tasks: Object.freeze(tasks.map((task) => this.#projectTask(task, t))),
    });
  }

  getSnapshot({ now } = {}) {
    const t = this.#readNow(now);
    return Object.freeze({
      active: Object.freeze([...this.#active.values()].map((q) => this.#projectQuest(q, t))),
      completed: Object.freeze([...this.#completed.values()].map((q) => this.#projectQuest(q, t))),
      helper: this.getHelperView({ now: t }),
    });
  }

  #projectTask(task, now) {
    const remainingMs = task.expiresAtMs === null ? null : Math.max(0, task.expiresAtMs - now);
    return Object.freeze({
      ...task,
      remainingMs,
      expired: task.expiresAtMs !== null && now >= task.expiresAtMs,
      flashing: remainingMs !== null && remainingMs <= SWG_QUEST_LIMITS.flashRemainingMs && !task.completed,
    });
  }

  #projectQuest(quest, now) {
    return Object.freeze({
      key: quest.key,
      title: quest.title,
      level: quest.level,
      category: quest.category,
      completed: quest.completed,
      updatedAtMs: quest.updatedAtMs,
      tasks: Object.freeze(quest.tasks.map((task) => this.#projectTask(task, now))),
    });
  }
}

// ---------------------------------------------------------------------------
// 5. MissionBrowserModel (SwgCuiMissionBrowser & TableModel)
// ---------------------------------------------------------------------------
const MISSION_TYPE_SET = new Set(SWG_MISSION_TYPES);
const MISSION_SORT_KEYS = new Set(['creator', 'title', 'payment', 'difficulty', 'distance']);

export class MissionBrowserModel {
  #missions = new Map();
  #maxMissions;
  #filter = {
    types: null,
    minDifficulty: 0,
    maxDifficulty: Number.MAX_SAFE_INTEGER,
    minReward: 0,
    maxReward: Number.MAX_SAFE_INTEGER,
    query: '',
  };
  #sortKey = 'payment';
  #sortDir = 'desc';
  #selectedKey = null;

  constructor({ maxMissions = 200 } = {}) {
    this.#maxMissions = clamp(Math.trunc(finiteOr(maxMissions, 200)), 1, 1000);
  }

  setMissions(list = []) {
    this.#missions.clear();
    const src = Array.isArray(list) ? list : [];
    const missionLimit = Math.min(src.length, this.#maxMissions);
    for (let i = 0; i < missionLimit; i += 1) {
      if (!Object.hasOwn(src, i)) continue;
      const raw = src[i];
      if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) continue;
      const type = MISSION_TYPE_SET.has(raw.type) ? raw.type : 'other';
      this.#missions.set(raw.key, Object.freeze({
        key: raw.key,
        type,
        creator: sanitizeText(raw.creator ?? 'Unknown', 48) || 'Unknown',
        title: sanitizeText(raw.title ?? 'Mission', 64) || 'Mission',
        planet: sanitizeText(raw.planet ?? '', 32).toLowerCase() || null,
        difficulty: safeNonNegInt(raw.difficulty, 0),
        payment: safeNonNegInt(raw.payment, 0),
        distance: Number.isFinite(safeNum(raw.distance)) && safeNum(raw.distance) >= 0 ? safeNum(raw.distance) : 0,
      }));
    }
    this.#revalidateSelection();
    return this.#missions.size;
  }

  setFilter(next = {}) {
    if (!next || typeof next !== 'object') return false;
    if (next.types !== undefined) {
      if (next.types === null) {
        this.#filter.types = null;
      } else if (Array.isArray(next.types)) {
        this.#filter.types = new Set(next.types.slice(0, 64).filter((t) => MISSION_TYPE_SET.has(t)));
      }
    }
    if (next.minDifficulty !== undefined) this.#filter.minDifficulty = safeNonNegInt(next.minDifficulty, 0);
    if (next.maxDifficulty !== undefined) {
      const m = safeNum(next.maxDifficulty);
      this.#filter.maxDifficulty = Number.isFinite(m) && m >= 0 ? Math.trunc(m) : Number.MAX_SAFE_INTEGER;
    }
    if (next.minReward !== undefined) this.#filter.minReward = safeNonNegInt(next.minReward, 0);
    if (next.maxReward !== undefined) {
      const m = safeNum(next.maxReward);
      this.#filter.maxReward = Number.isFinite(m) && m >= 0 ? Math.trunc(m) : Number.MAX_SAFE_INTEGER;
    }
    if (next.query !== undefined) this.#filter.query = sanitizeText(next.query, 64).toLowerCase();
    this.#revalidateSelection();
    return true;
  }

  setSort(key, dir = 'desc') {
    if (!MISSION_SORT_KEYS.has(key)) return false;
    this.#sortKey = key;
    this.#sortDir = dir === 'asc' ? 'asc' : 'desc';
    return true;
  }

  select(key) {
    if (key === null) {
      this.#selectedKey = null;
      return ok({ selected: null });
    }
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid mission key.');
    const visible = this.getFiltered();
    const hit = visible.find((m) => m.key === key);
    if (!hit) return fail('not_visible', 'Mission is not available in the current filtered list.');
    this.#selectedKey = hit.key;
    return ok({ selected: hit });
  }

  getSelected() {
    if (!this.#selectedKey) return null;
    return this.#missions.get(this.#selectedKey) ?? null;
  }

  getFiltered() {
    const out = [];
    for (const mission of this.#missions.values()) {
      if (this.#filter.types && !this.#filter.types.has(mission.type)) continue;
      if (mission.difficulty < this.#filter.minDifficulty || mission.difficulty > this.#filter.maxDifficulty) continue;
      if (mission.payment < this.#filter.minReward || mission.payment > this.#filter.maxReward) continue;
      if (this.#filter.query) {
        const hay = `${mission.title} ${mission.creator} ${mission.planet ?? ''}`.toLowerCase();
        if (!hay.includes(this.#filter.query)) continue;
      }
      out.push(mission);
    }
    const dir = this.#sortDir === 'desc' ? -1 : 1;
    out.sort((a, b) => {
      let cmp = 0;
      if (this.#sortKey === 'creator') cmp = compareText(a.creator.toLowerCase(), b.creator.toLowerCase());
      else if (this.#sortKey === 'title') cmp = compareText(a.title.toLowerCase(), b.title.toLowerCase());
      else if (this.#sortKey === 'difficulty') cmp = a.difficulty - b.difficulty;
      else if (this.#sortKey === 'distance') cmp = a.distance - b.distance;
      else cmp = a.payment - b.payment;
      return (cmp || compareText(a.key, b.key)) * dir;
    });
    return Object.freeze(out);
  }

  #revalidateSelection() {
    if (!this.#selectedKey) return;
    const stillVisible = this.getFiltered().some((m) => m.key === this.#selectedKey);
    if (!stillVisible) this.#selectedKey = null;
  }
}

// ---------------------------------------------------------------------------
// 6. GuildRosterModel (SwgCuiPermissionList & SWG guild bitmask conventions)
// ---------------------------------------------------------------------------
const GUILD_SORT_KEYS = new Set(['name', 'rank', 'level', 'online', 'lastSeen']);

export class GuildRosterModel {
  #members = new Map();
  #maxMembers;
  #maxRank;

  constructor({ maxMembers = 1000, maxRank = 10 } = {}) {
    this.#maxMembers = clamp(Math.trunc(finiteOr(maxMembers, 1000)), 1, 5000);
    const mr = safeNum(maxRank);
    this.#maxRank = clamp(Number.isFinite(mr) ? Math.trunc(mr) : 10, 0, 50);
  }

  upsertMember(raw) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return null;
    if (!this.#members.has(raw.key) && this.#members.size >= this.#maxMembers) return null;
    const permissions = normalizePermissionMask(raw.permissions) ?? 0;
    const rank = clamp(safeNonNegInt(raw.rank, 0), 0, this.#maxRank);
    const member = Object.freeze({
      key: raw.key,
      name: sanitizeText(raw.name ?? raw.key, 48) || raw.key,
      title: sanitizeText(raw.title ?? '', 48),
      profession: sanitizeText(raw.profession ?? '', 32),
      rank,
      permissions,
      online: Boolean(raw.online),
      level: clamp(safeNonNegInt(raw.level ?? 1, 1), 1, 200),
      lastSeenMs: raw.lastSeenMs !== undefined && raw.lastSeenMs !== null && Number.isFinite(safeNum(raw.lastSeenMs))
        ? safeNum(raw.lastSeenMs)
        : 0,
    });
    this.#members.set(member.key, member);
    return member;
  }

  removeMember(key) {
    if (!isPlainKey(key)) return false;
    return this.#members.delete(key);
  }

  getMember(key) {
    if (!isPlainKey(key)) return null;
    return this.#members.get(key) ?? null;
  }

  hasPermission(key, flag) {
    const member = this.getMember(key);
    const bit = normalizePermissionMask(flag);
    if (!member || bit === null || bit === 0) return false;
    return (member.permissions & bit) === bit;
  }

  grantPermission(key, flag) {
    const member = this.getMember(key);
    const bit = normalizePermissionMask(flag);
    if (!member || bit === null || bit === 0) return false;
    this.#members.set(key, Object.freeze({ ...member, permissions: member.permissions | bit }));
    return true;
  }

  revokePermission(key, flag) {
    const member = this.getMember(key);
    const bit = normalizePermissionMask(flag);
    if (!member || bit === null || bit === 0) return false;
    this.#members.set(key, Object.freeze({ ...member, permissions: member.permissions & ~bit }));
    return true;
  }

  setRank(key, rank) {
    const member = this.getMember(key);
    if (!member) return false;
    const r = Math.trunc(safeNum(rank));
    if (!Number.isFinite(r) || r < 0 || r > this.#maxRank) return false;
    this.#members.set(key, Object.freeze({ ...member, rank: r }));
    return true;
  }

  query({ onlineOnly = false, minRank = 0, maxRank = this.#maxRank, requiredPermissions = 0, search = '', sortBy = 'name', sortDir = 'asc' } = {}) {
    const q = sanitizeText(search ?? '', 48).toLowerCase();
    const reqMask = normalizePermissionMask(requiredPermissions);
    if (reqMask === null) {
      return Object.freeze([]);
    }
    const minR = Number.isFinite(safeNum(minRank)) ? safeNum(minRank) : 0;
    const maxR = Number.isFinite(safeNum(maxRank)) ? safeNum(maxRank) : this.#maxRank;
    const out = [];
    for (const member of this.#members.values()) {
      if (onlineOnly && !member.online) continue;
      if (member.rank < minR || member.rank > maxR) continue;
      if (reqMask !== 0 && (member.permissions & reqMask) !== reqMask) continue;
      if (q) {
        const hay = `${member.name} ${member.title} ${member.profession}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(member);
    }

    const key = GUILD_SORT_KEYS.has(sortBy) ? sortBy : 'name';
    const dir = sortDir === 'desc' ? -1 : 1;
    out.sort((a, b) => {
      let cmp = 0;
      if (key === 'rank') cmp = a.rank - b.rank;
      else if (key === 'level') cmp = a.level - b.level;
      else if (key === 'online') cmp = safeNum(a.online) - safeNum(b.online);
      else if (key === 'lastSeen') cmp = a.lastSeenMs - b.lastSeenMs;
      else cmp = compareText(a.name.toLowerCase(), b.name.toLowerCase());
      return (cmp || compareText(a.key, b.key)) * dir;
    });
    return Object.freeze(out);
  }
}

// ---------------------------------------------------------------------------
// 7. GroupPartyModel (SwgCuiGroup & SwgCuiGroupLootLottery)
// ---------------------------------------------------------------------------
const LOOT_RULE_SET = new Set(Object.keys(SWG_GROUP_LOOT_RULES));

export class GroupPartyModel {
  #members = [];
  #memberIndex = new Map();
  #leaderKey = null;
  #masterLooterKey = null;
  #lootRule = 'freeForAll';
  #invites = new Map();
  #inviteTtlMs;
  #readNow;

  constructor({ inviteTtlMs = SWG_GROUP_LIMITS.defaultInviteTtlMs, clock } = {}) {
    this.#inviteTtlMs = Math.max(1000, Number.isFinite(safeNum(inviteTtlMs)) ? safeNum(inviteTtlMs) : SWG_GROUP_LIMITS.defaultInviteTtlMs);
    this.#readNow = makeMonotonicReader(clock);
  }

  addMember(raw) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return fail('invalid_key', 'Invalid member key.');
    if (this.#memberIndex.has(raw.key)) return fail('already_member', 'Member is already in group.');
    if (this.#members.length >= SWG_GROUP_LIMITS.maxSize) {
      return fail('group_full', `Group cannot exceed ${SWG_GROUP_LIMITS.maxSize} members.`);
    }
    const entry = Object.freeze({
      key: raw.key,
      name: sanitizeText(raw.name ?? raw.key, 48) || raw.key,
      level: clamp(safeNonNegInt(raw.level ?? 1, 1), 1, 200),
      profession: sanitizeText(raw.profession ?? '', 32),
      online: raw.online !== false,
    });
    this.#members.push(entry);
    this.#memberIndex.set(entry.key, entry);
    this.#invites.delete(entry.key);
    if (!this.#leaderKey) this.#leaderKey = entry.key;
    if (this.#lootRule === 'masterLooter' && !this.#masterLooterKey) {
      this.#masterLooterKey = entry.key;
    }
    return ok({ member: entry, slot: this.#members.length - 1 });
  }

  removeMember(key) {
    if (!isPlainKey(key) || !this.#memberIndex.has(key)) return false;
    this.#memberIndex.delete(key);
    this.#members = this.#members.filter((m) => m.key !== key);
    if (this.#leaderKey === key) {
      this.#leaderKey = this.#members[0]?.key ?? null;
    }
    if (this.#masterLooterKey === key) {
      this.#masterLooterKey = this.#lootRule === 'masterLooter' ? this.#leaderKey : null;
    }
    return true;
  }

  moveMember(key, targetSlot) {
    const fromIdx = this.#members.findIndex((m) => m.key === key);
    if (fromIdx < 0) return false;
    if (!Number.isInteger(targetSlot) || targetSlot < 0 || targetSlot >= this.#members.length) return false;
    if (fromIdx === targetSlot) return true;
    const [item] = this.#members.splice(fromIdx, 1);
    this.#members.splice(targetSlot, 0, item);
    return true;
  }

  setLeader(key) {
    if (!isPlainKey(key) || !this.#memberIndex.has(key)) return false;
    this.#leaderKey = key;
    return true;
  }

  setLootRule(rule, { masterLooterKey } = {}) {
    if (!LOOT_RULE_SET.has(rule)) return fail('invalid_loot_rule', 'Unsupported loot rule.');
    if (rule === 'masterLooter') {
      if (masterLooterKey !== undefined) {
        if (!this.#memberIndex.has(masterLooterKey)) {
          return fail('unknown_member', 'Master looter must be a group member.');
        }
        this.#masterLooterKey = masterLooterKey;
      } else {
        this.#masterLooterKey = this.#masterLooterKey ?? this.#leaderKey;
      }
    } else {
      this.#masterLooterKey = null;
    }
    this.#lootRule = rule;
    return ok({ lootRule: this.#lootRule, code: SWG_GROUP_LOOT_RULES[this.#lootRule] });
  }

  sendInvite(key, name = key, { now } = {}) {
    if (!isPlainKey(key)) return fail('invalid_key', 'Invalid invitee key.');
    if (this.#memberIndex.has(key)) return fail('already_member', 'Target is already in group.');
    if (this.#members.length >= SWG_GROUP_LIMITS.maxSize) return fail('group_full', 'Group is full.');
    const t = this.#readNow(now);
    this.pruneInvites(t);
    if (!this.#invites.has(key) && this.#invites.size >= SWG_GROUP_LIMITS.maxPendingInvites) {
      return fail('too_many_invites', 'Pending invite limit reached.');
    }
    const invite = {
      key,
      name: sanitizeText(name, 48) || key,
      status: 'pending',
      sentAtMs: t,
      expiresAtMs: t + this.#inviteTtlMs,
    };
    this.#invites.set(key, invite);
    return ok({ invite: Object.freeze({ ...invite }) });
  }

  respondInvite(key, accept, { now } = {}) {
    const t = this.#readNow(now);
    this.pruneInvites(t);
    const invite = this.#invites.get(key);
    if (!invite || invite.status !== 'pending') return fail('no_pending_invite', 'No active invite found.');
    if (accept) {
      const added = this.addMember({ key: invite.key, name: invite.name });
      if (!added.ok) return added;
      return ok({ status: 'accepted', member: added.member });
    }
    invite.status = 'declined';
    this.#invites.delete(key);
    return ok({ status: 'declined' });
  }

  pruneInvites(now) {
    const t = this.#readNow(now);
    let removed = 0;
    for (const [key, invite] of this.#invites) {
      if (t >= invite.expiresAtMs) {
        this.#invites.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  getSnapshot({ now } = {}) {
    const t = this.#readNow(now);
    this.pruneInvites(t);
    return Object.freeze({
      leaderKey: this.#leaderKey,
      masterLooterKey: this.#masterLooterKey,
      lootRule: this.#lootRule,
      lootCode: SWG_GROUP_LOOT_RULES[this.#lootRule],
      members: Object.freeze(this.#members.map((m, slot) => Object.freeze({
        ...m,
        slot,
        isLeader: m.key === this.#leaderKey,
        isMasterLooter: m.key === this.#masterLooterKey,
      }))),
      pendingInvites: Object.freeze([...this.#invites.values()].map((i) => Object.freeze({
        ...i,
        remainingMs: Math.max(0, i.expiresAtMs - t),
      }))),
    });
  }
}

// ---------------------------------------------------------------------------
// 8. PlanetMapModel (SwgCuiPlanetMap)
// ---------------------------------------------------------------------------
const MAP_CATEGORIES = new Set([
  'city',
  'poi',
  'waypoint',
  'shuttleport',
  'starport',
  'cantina',
  'cloning',
  'medical',
  'gcw',
  'mission',
  'other',
]);

export class PlanetMapModel {
  #planet;
  #mapWidth;
  #locations = new Map();
  #showCities = true;
  #showWaypoints = true;
  #showGcwRegions = true;
  #enabledCategories = null;

  constructor({ planet = 'tatooine', mapWidth = SWG_PLANET_MAP_LIMITS.defaultMapWidth } = {}) {
    this.#planet = sanitizeText(planet, 32).toLowerCase() || 'tatooine';
    const mw = safeNum(mapWidth);
    this.#mapWidth = Number.isNaN(mw)
      ? SWG_PLANET_MAP_LIMITS.defaultMapWidth
      : clamp(mw, SWG_PLANET_MAP_LIMITS.minMapWidth, SWG_PLANET_MAP_LIMITS.maxMapWidth);
  }

  getPlanet() {
    return this.#planet;
  }

  getMapWidth() {
    return this.#mapWidth;
  }

  setPlanet(planet, mapWidth = this.#mapWidth) {
    this.#planet = sanitizeText(planet, 32).toLowerCase() || this.#planet;
    const prevWidth = this.#mapWidth;
    const mw = safeNum(mapWidth);
    if (!Number.isNaN(mw)) {
      this.#mapWidth = clamp(
        mw,
        SWG_PLANET_MAP_LIMITS.minMapWidth,
        SWG_PLANET_MAP_LIMITS.maxMapWidth,
      );
    }
    if (this.#mapWidth !== prevWidth) {
      for (const [k, loc] of this.#locations) {
        const uv = this.worldToMap(loc.x, loc.z);
        if (uv) this.#locations.set(k, Object.freeze({ ...loc, u: uv.u, v: uv.v }));
      }
    }
  }

  // World XZ plane [-half, +half] <-> normalized map UV [0, 1] (+Z North -> v = 0).
  worldToMap(x, z, { clampToBounds = true } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const half = this.#mapWidth / 2;
    let u = (x + half) / this.#mapWidth;
    let v = (half - z) / this.#mapWidth;
    if (clampToBounds) {
      u = clamp(u, 0, 1);
      v = clamp(v, 0, 1);
    } else if (!Number.isFinite(u) || !Number.isFinite(v)) {
      return null;
    }
    return Object.freeze({ u: u || 0, v: v || 0 });
  }

  mapToWorld(u, v, { clampToBounds = true } = {}) {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    const nu = clampToBounds ? clamp(u, 0, 1) : u;
    const nv = clampToBounds ? clamp(v, 0, 1) : v;
    const half = this.#mapWidth / 2;
    const x = nu * this.#mapWidth - half;
    const z = half - nv * this.#mapWidth;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return Object.freeze({ x: x || 0, z: z || 0 });
  }

  setFilters({ showCities, showWaypoints, showGcwRegions, categories } = {}) {
    if (showCities !== undefined) this.#showCities = Boolean(showCities);
    if (showWaypoints !== undefined) this.#showWaypoints = Boolean(showWaypoints);
    if (showGcwRegions !== undefined) this.#showGcwRegions = Boolean(showGcwRegions);
    if (categories !== undefined) {
      if (categories === null) {
        this.#enabledCategories = null;
      } else if (Array.isArray(categories)) {
        this.#enabledCategories = new Set(categories.slice(0, 64).filter((c) => MAP_CATEGORIES.has(c)));
      }
    }
  }

  upsertLocation(raw) {
    if (!raw || typeof raw !== 'object' || !isPlainKey(raw.key)) return null;
    if (!Number.isFinite(raw.x) || !Number.isFinite(raw.z)) return null;
    if (!this.#locations.has(raw.key) && this.#locations.size >= SWG_PLANET_MAP_LIMITS.maxLocations) {
      return null;
    }
    const category = MAP_CATEGORIES.has(raw.category) ? raw.category : 'other';
    const uv = this.worldToMap(raw.x, raw.z);
    const entry = Object.freeze({
      key: raw.key,
      name: sanitizeText(raw.name ?? raw.key, 64) || raw.key,
      category,
      x: raw.x,
      z: raw.z,
      u: uv.u,
      v: uv.v,
      active: raw.active !== false,
    });
    this.#locations.set(entry.key, entry);
    return entry;
  }

  removeLocation(key) {
    if (!isPlainKey(key)) return false;
    return this.#locations.delete(key);
  }

  getVisibleLocations({ includeInactive = true } = {}) {
    const out = [];
    for (const loc of this.#locations.values()) {
      if (!includeInactive && !loc.active) continue;
      if (loc.category === 'city' && !this.#showCities) continue;
      if (loc.category === 'waypoint' && !this.#showWaypoints) continue;
      if (loc.category === 'gcw' && !this.#showGcwRegions) continue;
      if (this.#enabledCategories && !this.#enabledCategories.has(loc.category)) continue;
      out.push(loc);
    }
    out.sort((a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.key, b.key));
    return Object.freeze(out);
  }

  findNearest(x, z, { categories = null, maxDistance = Infinity, includeInactive = false } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const allowed = Array.isArray(categories) ? new Set(categories.slice(0, 64).filter((c) => MAP_CATEGORIES.has(c))) : null;
    const rawMaxDist = safeNum(maxDistance);
    if (Number.isNaN(rawMaxDist) || rawMaxDist < 0) return null;
    const maxDist = rawMaxDist;
    let best = null;
    let bestDist = Infinity;

    for (const loc of this.#locations.values()) {
      if (!includeInactive && !loc.active) continue;
      if (allowed && !allowed.has(loc.category)) continue;
      const dist = Math.hypot(loc.x - x, loc.z - z);
      if (dist <= maxDist && dist < bestDist) {
        best = loc;
        bestDist = dist;
      }
    }
    if (!best) return null;
    return Object.freeze({ ...best, distance: bestDist });
  }
}
