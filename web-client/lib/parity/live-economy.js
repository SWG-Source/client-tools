// Tier-5 live Economy & Crafting runtime wired to real SWG parity codecs and
// pure UI mediator state models.
//
// Browser/Node-safe ESM (zero node:* imports, zero host paths, zero credentials).

import { opcode, Reader, LoginError } from '../login.js';
import { parseParityMessage, parseParityControllerPayload } from './index.js';
import { BazaarSurveyModel, AUCTION_SEARCH_TYPES } from './economy-messages.js';
import {
  encodeAuctionQueryHeadersMessage,
  encodeBidAuctionMessage,
  encodeCreateAuctionMessage,
} from './client-request-messages.js';
import {
  CM_FLAGS,
  encodeObjControllerMessage,
} from './controller-messages.js';
import {
  CONTROLLER_WAVE3_CODES,
  encodeHarvesterSurvey,
} from './controller-wave3.js';
import {
  AuctionBazaarModel,
  CraftingSessionModel,
  SurveyToolModel,
} from './ui-mediators-wave2.js';
import { VendorHarvesterModel } from './ui-mediators-tier6.js';

const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');
const OBJ_CONTROLLER_HEADER_BYTES = 26; // u16(2) + u32(4) + flags(4) + code(4) + target(8) + value(4)

const SEARCH_TYPE_TO_PANE = Object.freeze({
  [AUCTION_SEARCH_TYPES.AST_ByAll]: 'all',
  [AUCTION_SEARCH_TYPES.AST_ByPlayerSales]: 'mySales',
  [AUCTION_SEARCH_TYPES.AST_ByPlayerBids]: 'myBids',
  [AUCTION_SEARCH_TYPES.AST_ByPlayerStockroom]: 'available',
  [AUCTION_SEARCH_TYPES.AST_ByVendorOffers]: 'vendorSellerOffers',
  [AUCTION_SEARCH_TYPES.AST_ByVendorSelling]: 'vendorSellerSelling',
  [AUCTION_SEARCH_TYPES.AST_ByVendorStockroom]: 'vendorSellerStockroom',
  [AUCTION_SEARCH_TYPES.AST_ByPlayerOffersToVendor]: 'vendorBuyerOffers',
});

const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const NUMERIC_ID_RE = /^-?\d{1,20}$/;

function toBytes(input) {
  if (!(input instanceof Uint8Array)) throw new LoginError('protocol');
  const backing = input.buffer;
  if (backing?.detached) throw new LoginError('protocol');
  return new Uint8Array(backing, input.byteOffset, input.byteLength);
}

function toSafeKey(value, fallback = 'item_0') {
  const s = typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint'
    ? String(value)
    : '';
  if (SAFE_KEY_RE.test(s) && s !== '__proto__' && s !== 'constructor' && s !== 'prototype') {
    return s;
  }
  const cleaned = s.replace(/[^a-z0-9_-]/gi, '_').slice(0, 64);
  if (cleaned && SAFE_KEY_RE.test(cleaned)) return cleaned;
  return fallback;
}

function toFiniteInt(value, fallback = 0) {
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  return fallback;
}

function freezeList(items) {
  return Object.freeze(items.map((item) => (item && typeof item === 'object' ? Object.freeze({ ...item }) : item)));
}

function cloneAndDeepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    const out = value.map((item) => cloneAndDeepFreeze(item, seen));
    return Object.freeze(out);
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = cloneAndDeepFreeze(value[key], seen);
  }
  return Object.freeze(out);
}

function makeEmptyMoney() {
  return { cash: 0, bank: 0, total: 0, updated: false };
}

function makeEmptySurveyMeta() {
  return {
    surveyType: '',
    toolId: '0',
    activeResourceName: null,
    activeResourceId: null,
  };
}

function makeEmptyHarvesterMeta() {
  return {
    id: null,
    active: false,
    resources: [],
    lastHopperResponse: null,
  };
}

function makeEmptyCraftingMeta() {
  return {
    toolId: null,
    stationId: null,
    manfSchemId: null,
    prototypeId: null,
    selectedSchematicCrc: null,
    schematics: [],
    lastResult: null,
  };
}

function decodeObjControllerEnvelope(bytes) {
  if (bytes.byteLength < OBJ_CONTROLLER_HEADER_BYTES) {
    throw new LoginError('protocol');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const memberCount = view.getUint16(0, true);
  if (memberCount !== 5) throw new LoginError('protocol');
  const r = new Reader(bytes);
  r.u16(); // memberCount
  r.u32(); // opcode
  const flags = r.u32();
  const code = r.int();
  const target = r.id();
  const value = r.float();
  const payload = parseParityControllerPayload(code, r);
  return {
    type: 'ObjControllerMessage',
    flags,
    code,
    target,
    value,
    decoded: payload !== undefined && payload !== null,
    payload: payload ?? null,
  };
}

function mapDraftSlots(rawSlots = []) {
  const mapped = [];
  for (let i = 0; i < rawSlots.length; i += 1) {
    const slot = rawSlots[i];
    if (!slot || typeof slot !== 'object') continue;
    const label = slot.name?.name || slot.name?.text || slot.name?.table || `slot_${i}`;
    const firstOpt = Array.isArray(slot.options) && slot.options.length > 0 ? slot.options[0] : null;
    const quantity = Math.max(1, toFiniteInt(firstOpt?.amountNeeded, 1));
    mapped.push({
      key: `slot_${i}`,
      name: label,
      required: !slot.optional,
      quantity,
      allowedTags: [],
    });
  }
  return mapped;
}

function normalizeResourceId(resourceType, bazaar) {
  if (typeof resourceType === 'bigint' || typeof resourceType === 'number') {
    return resourceType;
  }
  if (typeof resourceType === 'string') {
    const trimmed = resourceType.trim();
    if (NUMERIC_ID_RE.test(trimmed)) return trimmed;
    const needle = trimmed.toLowerCase();
    const resources = bazaar.getSurveyResources();
    const match = resources.find(
      (r) =>
        r.resourceName.toLowerCase() === needle ||
        r.parentClassName.toLowerCase() === needle,
    );
    if (match) return match.resourceId;
    return String(opcode(trimmed));
  }
  return '0';
}

export function createEconomyRuntime(opts = {}) {
  const {
    maxDetails = 4096,
    maxVendors = 1024,
    maxListings = 500,
    pageSize = 20,
    surveyRange = 128,
    surveyResolution = 5,
    maxSurveyHistory = 16,
    clock,
  } = opts && typeof opts === 'object' ? opts : {};

  let bazaar = new BazaarSurveyModel({ maxDetails, maxVendors });
  let auctions = new AuctionBazaarModel({ maxListings, pageSize, clock });
  let crafting = new CraftingSessionModel();
  let surveyTool = new SurveyToolModel({
    range: surveyRange,
    resolution: surveyResolution,
    maxHistory: maxSurveyHistory,
    clock,
  });
  let vendorHarvester = new VendorHarvesterModel();

  let money = makeEmptyMoney();
  let surveyMeta = makeEmptySurveyMeta();
  let harvesterMeta = makeEmptyHarvesterMeta();
  let craftingMeta = makeEmptyCraftingMeta();
  let stats = { packetsApplied: 0, messagesApplied: 0, unknownPackets: 0 };
  let nextRequestId = 1;
  let slotQuantities = new Map();

  const subscribers = new Set();

  function notify() {
    if (subscribers.size === 0) return;
    const snap = getSnapshot();
    for (const fn of [...subscribers]) {
      fn(snap);
    }
  }

  function startCraftingDraftFromSlots({ schematicKey, schematicName, rawSlots, experimentBudget = 10 }) {
    const curStage = crafting.getStage();
    if (curStage !== 'idle' && curStage !== 'summary') {
      crafting.cancel();
    }
    const slots = mapDraftSlots(rawSlots);
    slotQuantities = new Map(slots.map((s) => [s.key, s.quantity]));
    crafting.startDraft({
      schematicKey: toSafeKey(schematicKey, 'schematic_0'),
      schematicName: schematicName || 'Draft Schematic',
      slots,
      experimentBudget,
    });
  }

  function advanceCraftingToward(targetStage) {
    const order = ['draft', 'assembly', 'experiment', 'customize', 'summary'];
    const targetIdx = order.indexOf(targetStage);
    if (targetIdx === -1) return;
    let safety = 0;
    while (safety < 6) {
      safety += 1;
      const cur = crafting.getStage();
      if (cur === targetStage) return;
      if (cur === 'idle' || cur === 'summary') return;
      const curIdx = order.indexOf(cur);
      if (curIdx === -1 || curIdx >= targetIdx) return;
      const next = order[curIdx + 1];
      const res = crafting.advanceTo(next);
      if (!res.ok) return;
    }
  }

  function applyAuctionQueryResponse(msg) {
    bazaar.apply(msg);
    const pane = SEARCH_TYPE_TO_PANE[msg.typeFlag] ?? 'all';
    auctions.setPane(pane);
    for (let i = 0; i < msg.auctionData.length; i += 1) {
      const h = msg.auctionData[i];
      const key = toSafeKey(h.itemId, `auction_${i}`);
      const instant = h.buyNowPrice > 0 && h.highBid >= h.buyNowPrice;
      const basePrice = h.buyNowPrice > 0 ? h.buyNowPrice : h.highBid;
      auctions.upsertListing({
        key,
        name: h.itemName || `Item ${h.itemId}`,
        seller: h.ownerName || 'Unknown',
        sellerKey: toSafeKey(h.ownerId, 'seller_0'),
        category: String(h.itemType ?? 'misc'),
        planet: typeof h.location === 'string' ? h.location.split('.')[0] : null,
        type: h.isVendorTransfer ? 'vendor' : 'auction',
        pane,
        price: Math.max(0, toFiniteInt(instant ? basePrice : h.highBid, 0)),
        highBid: Math.max(0, toFiniteInt(h.highBid, 0)),
        buyoutPrice: h.buyNowPrice > 0 ? toFiniteInt(h.buyNowPrice, 0) : null,
        instant,
      });
      if (
        pane === 'vendorSellerSelling' ||
        pane === 'vendorSellerOffers' ||
        pane === 'vendorSellerStockroom'
      ) {
        vendorHarvester.upsertVendorItem({
          key,
          name: h.itemName || `Item ${h.itemId}`,
          price: Math.max(0, toFiniteInt(h.buyNowPrice > 0 ? h.buyNowPrice : h.highBid, 0)),
          stock: 1,
          forSale: Boolean(h.isActive),
        });
      }
    }
  }

  function applySurveyMessage(msg) {
    bazaar.apply(msg);
    const survey = bazaar.getSurvey();
    const samples = survey.samples;
    if (samples.length === 0) return;
    const neededRes = Math.min(15, Math.max(surveyTool.getResolution(), Math.ceil(Math.sqrt(samples.length))));
    surveyTool.setResolution(neededRes);
    const desiredRange = Math.max(32, Math.min(1024, Math.ceil((survey.displayRange || 256) / 2)));
    surveyTool.setRange(desiredRange);
    const center = survey.center
      ? { x: survey.center.x, z: survey.center.z }
      : { x: 0, z: 0 };
    const points = samples.map((s) => ({
      x: s.location.x,
      z: s.location.z,
      efficiency: s.efficiency,
    }));
    const resourceKey = toSafeKey(
      surveyMeta.activeResourceId ?? surveyMeta.activeResourceName ?? 'survey_resource',
      'survey_resource',
    );
    const resourceName = surveyMeta.activeResourceName ?? surveyMeta.surveyType ?? 'Resource';
    surveyTool.recordSurvey({
      resourceKey,
      resourceName,
      center,
      points,
    });
  }

  function applySingleMessage(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return false;
    }

    switch (msg.type) {
      case 'ObjControllerMessage':
        if (msg.decoded && msg.payload) {
          return applySingleMessage(msg.payload);
        }
        return false;

      case 'AuctionQueryHeadersResponseMessage':
        applyAuctionQueryResponse(msg);
        return true;

      case 'GetAuctionDetailsResponse':
      case 'CreateAuctionResponseMessage':
      case 'BidAuctionResponseMessage':
      case 'CommoditiesItemTypeListResponse':
      case 'CommoditiesResourceTypeListResponse':
        bazaar.apply(msg);
        return true;

      case 'AcceptAuctionResponseMessage':
      case 'CancelLiveAuctionResponseMessage':
        bazaar.apply(msg);
        if (msg.result === 0) {
          auctions.removeListing(toSafeKey(msg.itemId, ''));
        }
        return true;

      case 'RetrieveAuctionItemResponseMessage':
        bazaar.apply(msg);
        if (msg.result === 0) {
          const key = toSafeKey(msg.itemId, '');
          const existing = bazaar.getListing(msg.itemId);
          const pane = auctions.getPane();
          if (pane === 'available' || pane === 'vendorSellerStockroom') {
            auctions.removeListing(key);
          }
          auctions.enqueueRetrieved({
            key: key || `retrieved_${stats.messagesApplied}`,
            name: existing?.header?.itemName || `Item ${msg.itemId}`,
            location: existing?.header?.location || 'bazaar',
          });
        }
        return true;

      case 'IsVendorOwnerResponseMessage':
        bazaar.apply(msg);
        vendorHarvester.setVendorOwner(msg.result === 0 && msg.ownerResult === 0);
        return true;

      case 'SurveyMessage':
        applySurveyMessage(msg);
        return true;

      case 'ResourceListForSurveyMessage':
        bazaar.apply(msg);
        surveyMeta = {
          ...surveyMeta,
          surveyType: msg.surveyType ?? '',
          toolId: String(msg.surveyToolId ?? '0'),
        };
        if (Array.isArray(msg.data) && msg.data.length > 0) {
          const first = msg.data[0];
          surveyMeta.activeResourceName = first.resourceName ?? surveyMeta.activeResourceName;
          surveyMeta.activeResourceId = first.resourceId !== undefined
            ? String(first.resourceId)
            : surveyMeta.activeResourceId;
        }
        return true;

      case 'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE':
        bazaar.apply(msg);
        harvesterMeta = {
          ...harvesterMeta,
          id: msg.harvesterId !== undefined ? String(msg.harvesterId) : harvesterMeta.id,
        };
        return true;

      case 'PlayerMoneyResponse': {
        const rawCash = msg.cash === undefined ? 0 : msg.cash;
        const rawBank = msg.bank === undefined ? 0 : msg.bank;
        if (typeof rawCash === 'number' && !Number.isFinite(rawCash)) return false;
        if (typeof rawBank === 'number' && !Number.isFinite(rawBank)) return false;
        if (typeof rawCash === 'bigint' && (rawCash < 0n || rawCash > BigInt(Number.MAX_SAFE_INTEGER))) return false;
        if (typeof rawBank === 'bigint' && (rawBank < 0n || rawBank > BigInt(Number.MAX_SAFE_INTEGER))) return false;
        const cash = toFiniteInt(rawCash, 0);
        const bank = toFiniteInt(rawBank, 0);
        if (cash < 0 || bank < 0 || !Number.isSafeInteger(cash) || !Number.isSafeInteger(bank)) {
          return false;
        }
        const total = cash + bank;
        if (!Number.isSafeInteger(total)) {
          return false;
        }
        money = {
          cash,
          bank,
          total,
          updated: true,
        };
        return true;
      }

      // --- Harvester controller payloads ---
      case 'CM_clientResourceHarvesterActivate':
        harvesterMeta = {
          ...harvesterMeta,
          id: msg.id !== undefined ? String(msg.id) : harvesterMeta.id,
          active: true,
        };
        vendorHarvester.updateHarvester({ active: true });
        return true;

      case 'CM_clientResourceHarvesterDeactivate':
        harvesterMeta = {
          ...harvesterMeta,
          id: msg.id !== undefined ? String(msg.id) : harvesterMeta.id,
          active: false,
        };
        vendorHarvester.updateHarvester({ active: false });
        return true;

      case 'CM_clientResourceHarvesterResourceData':
        harvesterMeta = {
          ...harvesterMeta,
          id: msg.harvesterId !== undefined ? String(msg.harvesterId) : harvesterMeta.id,
          resources: Array.isArray(msg.resources)
            ? msg.resources
                .filter((r) => r && typeof r === 'object')
                .map((r) => ({
                  id: String(r.id),
                  name: r.name,
                  parentName: r.parentName,
                  efficiency: r.efficiency,
                }))
            : [],
        };
        return true;

      case 'CM_clientResourceHarvesterResourceSelect':
        harvesterMeta = {
          ...harvesterMeta,
          id: msg.firstId !== undefined ? String(msg.firstId) : harvesterMeta.id,
        };
        vendorHarvester.updateHarvester({ resourceKey: toSafeKey(msg.secondId, 'resource_0') });
        return true;

      case 'CM_clientResourceHarvesterSurvey':
        surveyMeta = {
          ...surveyMeta,
          toolId: msg.firstId !== undefined ? String(msg.firstId) : surveyMeta.toolId,
          activeResourceId: msg.secondId !== undefined ? String(msg.secondId) : surveyMeta.activeResourceId,
        };
        return true;

      case 'CM_clientResourceHarvesterEmptyHopperResponse':
        harvesterMeta = {
          ...harvesterMeta,
          lastHopperResponse: {
            requestId: msg.requestId,
            success: Boolean(msg.success),
            sequenceId: msg.sequenceId,
          },
        };
        if (msg.success) vendorHarvester.updateHarvester({ hopperCurrent: 0 });
        return true;

      // --- Crafting controller payloads ---
      case 'CM_draftSchematicsMessage':
        craftingMeta = {
          ...craftingMeta,
          toolId: msg.toolId !== undefined ? String(msg.toolId) : craftingMeta.toolId,
          stationId: msg.stationId !== undefined ? String(msg.stationId) : craftingMeta.stationId,
          schematics: Array.isArray(msg.schematics)
            ? msg.schematics
                .filter((s) => s && typeof s === 'object')
                .map((s) => ({
                  serverCrc: s.serverCrc,
                  sharedCrc: s.sharedCrc,
                  category: s.category,
                }))
            : [],
        };
        return true;

      case 'CM_selectDraftSchematic':
        craftingMeta = {
          ...craftingMeta,
          selectedSchematicCrc: msg.schematic,
        };
        return true;

      case 'CM_draftSlotsMessage':
        craftingMeta = {
          ...craftingMeta,
          toolId: msg.toolId !== undefined ? String(msg.toolId) : craftingMeta.toolId,
          manfSchemId: msg.manfSchemId !== undefined ? String(msg.manfSchemId) : craftingMeta.manfSchemId,
          prototypeId: msg.prototypeId !== undefined ? String(msg.prototypeId) : craftingMeta.prototypeId,
        };
        startCraftingDraftFromSlots({
          schematicKey: msg.manfSchemId !== undefined ? `sch_${msg.manfSchemId}` : 'sch_active',
          schematicName: `Schematic ${msg.manfSchemId ?? ''}`.trim(),
          rawSlots: msg.slots,
        });
        return true;

      case 'CM_draftSlotsQueryResponse':
        startCraftingDraftFromSlots({
          schematicKey: `sch_${msg.sharedCrc ?? msg.serverCrc ?? 0}`,
          schematicName: `Schematic ${msg.sharedCrc ?? msg.serverCrc ?? 0}`,
          rawSlots: msg.slots,
        });
        return true;

      case 'CM_fillSchematicSlotMessage': {
        const slotKey = `slot_${msg.slot}`;
        const qty = slotQuantities.get(slotKey) ?? 1;
        crafting.fillSlot(slotKey, {
          itemKey: toSafeKey(msg.ingredient, 'ing_0'),
          quantity: qty,
        });
        return true;
      }

      case 'CM_emptySchematicSlotMessage':
        crafting.clearSlot(`slot_${msg.slot}`);
        return true;

      case 'CM_nextCraftingStage': {
        const cur = crafting.getStage();
        const nextMap = {
          draft: 'assembly',
          assembly: 'experiment',
          experiment: 'customize',
          customize: 'summary',
        };
        const next = nextMap[cur];
        if (next) crafting.advanceTo(next);
        return true;
      }

      case 'CM_experimentMessage': {
        advanceCraftingToward('experiment');
        if (Array.isArray(msg.experiments)) {
          const snap = crafting.getSnapshot();
          const existingAttrs = new Set(snap.attributes.map((a) => a.key));
          for (const exp of msg.experiments) {
            if (!exp || typeof exp !== 'object') continue;
            const attrKey = `attr_${exp.attributeIndex}`;
            if (!existingAttrs.has(attrKey)) {
              crafting.registerAttribute(attrKey, { label: `Attr ${exp.attributeIndex}`, value: 0, max: 100 });
              existingAttrs.add(attrKey);
            }
            crafting.allocateExperimentPoints(attrKey, toFiniteInt(exp.experimentPoints, 0));
          }
        }
        return true;
      }

      case 'CM_setCustomizationData':
        advanceCraftingToward('customize');
        if (Array.isArray(msg.customizations)) {
          for (const entry of msg.customizations) {
            if (!entry || typeof entry !== 'object') continue;
            const clamped = Math.max(0, Math.min(255, toFiniteInt(entry.value, 0)));
            crafting.setCustomization(`prop_${entry.property}`, clamped);
          }
        }
        return true;

      case 'CM_createPrototype':
      case 'CM_createManfSchematic':
        advanceCraftingToward('summary');
        craftingMeta = {
          ...craftingMeta,
          lastResult: {
            type: msg.type,
            sequenceId: msg.sequenceId,
          },
        };
        return true;

      case 'CM_craftingResult':
        craftingMeta = {
          ...craftingMeta,
          lastResult: {
            type: msg.type,
            requestId: msg.requestId,
            response: msg.response,
            sequenceId: msg.sequenceId,
          },
        };
        return true;

      case 'CM_cancelCraftingSession':
      case 'CM_craftingSessionEnded':
        crafting.cancel();
        slotQuantities.clear();
        craftingMeta = {
          ...craftingMeta,
          manfSchemId: null,
          prototypeId: null,
        };
        return true;

      case 'CM_restartCraftingSession':
        crafting.cancel();
        slotQuantities.clear();
        return true;

      default:
        return false;
    }
  }

  function applyMessage(msg) {
    const handled = applySingleMessage(msg);
    if (handled) {
      stats = { ...stats, messagesApplied: stats.messagesApplied + 1 };
      notify();
    }
    return handled;
  }

  function applyPacket(bytes) {
    const viewBytes = toBytes(bytes);
    if (viewBytes.byteLength < 6) throw new LoginError('protocol');
    const dv = new DataView(viewBytes.buffer, viewBytes.byteOffset, viewBytes.byteLength);
    const cmd = dv.getUint32(2, true);
    const parsed = cmd === OPCODE_OBJ_CONTROLLER
      ? decodeObjControllerEnvelope(viewBytes)
      : parseParityMessage(viewBytes);
    if (!parsed) {
      stats = { ...stats, unknownPackets: stats.unknownPackets + 1 };
      return undefined;
    }
    stats = { ...stats, packetsApplied: stats.packetsApplied + 1 };
    const handled = applySingleMessage(parsed);
    if (handled) {
      stats = { ...stats, messagesApplied: stats.messagesApplied + 1 };
      notify();
    }
    return parsed;
  }

  function buildAuctionQuery(queryOpts = {}) {
    const o = queryOpts && typeof queryOpts === 'object' ? queryOpts : {};
    const requestId = o.requestId !== undefined ? o.requestId : nextRequestId++;
    return encodeAuctionQueryHeadersMessage({
      locationSearchType: o.locationSearchType ?? 1,
      requestId,
      searchType: o.searchType ?? AUCTION_SEARCH_TYPES.AST_ByAll,
      itemType: o.itemType ?? 0,
      itemTypeExactMatch: Boolean(o.itemTypeExactMatch),
      itemTemplateId: o.itemTemplateId ?? 0,
      textFilterAll: o.textFilterAll ?? o.query ?? '',
      textFilterAny: o.textFilterAny ?? '',
      priceFilterMin: o.priceFilterMin ?? o.minPrice ?? 0,
      priceFilterMax: o.priceFilterMax ?? o.maxPrice ?? 0,
      priceFilterIncludesFee: Boolean(o.priceFilterIncludesFee),
      advancedSearch: o.advancedSearch ?? [],
      advancedSearchMatchAllAny: o.advancedSearchMatchAllAny ?? 0,
      container: o.container ?? '0',
      myVendorsOnly: Boolean(o.myVendorsOnly),
      queryOffset: o.queryOffset ?? 0,
    });
  }

  function buildAuctionBid(auctionId, bid, bidOpts = {}) {
    const maxProxyBid = typeof bidOpts === 'number'
      ? bidOpts
      : (bidOpts && typeof bidOpts === 'object' && bidOpts.maxProxyBid !== undefined
          ? bidOpts.maxProxyBid
          : bid);
    return encodeBidAuctionMessage({
      itemId: auctionId,
      bid,
      maxProxyBid,
    });
  }

  function buildCreateAuction(createOpts = {}) {
    const o = createOpts && typeof createOpts === 'object' ? createOpts : {};
    return encodeCreateAuctionMessage({
      itemId: o.itemId,
      itemLocalizedName: o.itemLocalizedName ?? o.name ?? '',
      containerId: o.containerId ?? '0',
      minimumBid: o.minimumBid ?? o.price ?? 0,
      auctionLength: o.auctionLength ?? 86400,
      userDescription: o.userDescription ?? o.description ?? '',
      premium: Boolean(o.premium),
    });
  }

  function buildSurveyRequest(toolId, resourceType) {
    const resolvedResourceId = normalizeResourceId(resourceType, bazaar);
    const rawPayload = encodeHarvesterSurvey({
      firstId: toolId,
      secondId: resolvedResourceId,
    });
    return encodeObjControllerMessage({
      flags: CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_SERVER,
      code: CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterSurvey,
      target: toolId,
      value: 0,
      rawPayload,
    });
  }

  function getSnapshot() {
    const bazaarSnap = bazaar.snapshot();
    const ownership = bazaarSnap.vendorOwnership;
    const harvesterStatus = vendorHarvester.getHarvesterSnapshot();
    const craftSnap = crafting.getSnapshot();
    return Object.freeze({
      money: Object.freeze({ ...money }),
      bazaar: Object.freeze({
        lists: cloneAndDeepFreeze(bazaarSnap.lists),
        activePane: auctions.getPane(),
        pageView: auctions.getPageView(),
        retrievedQueue: auctions.getRetrievedQueue(),
        detailsCount: bazaarSnap.detailsCount,
        itemTypeListVersion: bazaarSnap.itemTypeListVersion,
        resourceTypeListVersion: bazaarSnap.resourceTypeListVersion,
        lastResponses: Object.freeze({
          create: bazaar.getLastResponse('create') ?? null,
          bid: bazaar.getLastResponse('bid') ?? null,
          accept: bazaar.getLastResponse('accept') ?? null,
          cancel: bazaar.getLastResponse('cancel') ?? null,
          retrieve: bazaar.getLastResponse('retrieve') ?? null,
        }),
      }),
      vendor: Object.freeze({
        ownership: ownership ? Object.freeze({ ...ownership }) : null,
        isOwner: Boolean(ownership?.isOwner),
        stockCount: harvesterStatus.stockCount,
      }),
      survey: Object.freeze({
        ...bazaarSnap.survey,
        samples: freezeList(bazaarSnap.survey.samples),
        visibleSamples: freezeList(bazaarSnap.survey.visibleSamples),
        surveyType: surveyMeta.surveyType,
        toolId: surveyMeta.toolId,
        activeResourceName: surveyMeta.activeResourceName,
        activeResourceId: surveyMeta.activeResourceId,
        resources: freezeList(bazaarSnap.surveyResources),
        toolSummary: surveyTool.getSummary(),
        lastToolSurvey: surveyTool.getLastSurvey(),
      }),
      harvester: Object.freeze({
        id: harvesterMeta.id ?? bazaarSnap.harvesterPage.harvesterId,
        active: harvesterMeta.active,
        pageActive: bazaarSnap.harvesterPage.active,
        activatedCount: bazaarSnap.harvesterPage.activatedCount,
        resources: freezeList(harvesterMeta.resources),
        lastHopperResponse: harvesterMeta.lastHopperResponse
          ? Object.freeze({ ...harvesterMeta.lastHopperResponse })
          : null,
        status: harvesterStatus,
      }),
      crafting: Object.freeze({
        ...craftSnap,
        toolId: craftingMeta.toolId,
        stationId: craftingMeta.stationId,
        manfSchemId: craftingMeta.manfSchemId,
        prototypeId: craftingMeta.prototypeId,
        selectedSchematicCrc: craftingMeta.selectedSchematicCrc,
        schematics: freezeList(craftingMeta.schematics),
        lastResult: craftingMeta.lastResult ? Object.freeze({ ...craftingMeta.lastResult }) : null,
      }),
      stats: Object.freeze({ ...stats }),
    });
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function reset() {
    bazaar.reset();
    auctions = new AuctionBazaarModel({ maxListings, pageSize, clock });
    crafting = new CraftingSessionModel();
    surveyTool = new SurveyToolModel({
      range: surveyRange,
      resolution: surveyResolution,
      maxHistory: maxSurveyHistory,
      clock,
    });
    vendorHarvester = new VendorHarvesterModel();
    money = makeEmptyMoney();
    surveyMeta = makeEmptySurveyMeta();
    harvesterMeta = makeEmptyHarvesterMeta();
    craftingMeta = makeEmptyCraftingMeta();
    stats = { packetsApplied: 0, messagesApplied: 0, unknownPackets: 0 };
    nextRequestId = 1;
    slotQuantities.clear();
    notify();
  }

  return {
    applyPacket,
    applyMessage,
    buildAuctionQuery,
    buildAuctionBid,
    buildCreateAuction,
    buildSurveyRequest,
    getSnapshot,
    subscribe,
    reset,
  };
}
