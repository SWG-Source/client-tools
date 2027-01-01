// Economy wire decoders and pure Bazaar/Survey/Harvester state model.
// Derived strictly from the C++ message definitions under:
//   engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/
//   engine/shared/library/sharedNetworkMessages/src/shared/common/GenericValueTypeMessage.h
//   engine/client/library/clientGame/src/shared/core/AuctionManagerClientListener.cpp
//   engine/client/library/clientGame/src/shared/core/AuctionManagerClient.h
//   game/shared/library/swgSharedNetworkMessages/src/shared/survey/
//   external/ours/library/archive/src/shared/Archive.h
//   external/ours/library/archive/src/shared/AutoByteStream.h
//   external/ours/library/localizationArchive/src/shared/StringIdArchive.cpp
//   game/client/library/swgClientUserInterface/src/shared/page/SwgCuiSurvey.cpp
//
// Browser/Node-safe ESM: imports opcode, Reader, LoginError from ../login.js and _bytes.js.
import { opcode, Reader, LoginError } from '../login.js';
import { asBytes } from './_bytes.js';

const MAX_ARRAY_LEN = 16384;
const MAX_MAP_OUTER = 4096;
const MAX_MAP_INNER = 16384;
const MAX_TOTAL_CATALOG_ENTRIES = 65536;

// Exact wire MessageType / MESSAGE_TYPE strings from C++.
// Note: ResourceHarvesterActivatePageMessage::MESSAGE_TYPE literally ends with "::MESSAGE_TYPE".
export const ECONOMY_MESSAGE_NAMES = Object.freeze([
  'AuctionQueryHeadersResponseMessage',
  'CreateAuctionResponseMessage',
  'BidAuctionResponseMessage',
  'AcceptAuctionResponseMessage',
  'CancelLiveAuctionResponseMessage',
  'RetrieveAuctionItemResponseMessage',
  'GetAuctionDetailsResponse',
  'CommoditiesItemTypeListResponse',
  'CommoditiesResourceTypeListResponse',
  'IsVendorOwnerResponseMessage',
  'SurveyMessage',
  'ResourceListForSurveyMessage',
  'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE',
]);

// AuctionData.h bit flags.
export const AUCTION_FLAGS = Object.freeze({
  PREMIUM_AUCTION: 1 << 10,
  ACTIVE: 1 << 11,
  VENDOR_TRANSFER: 1 << 12,
  MAGIC_ITEM: 1 << 13,
  OFFERED_ITEM: 1 << 14,
});

// AuctionErrorCodes.h enum AuctionResult.
export const AUCTION_RESULT_NAMES = Object.freeze([
  'ar_OK',
  'ar_INVALID_AUCTIONER',
  'ar_INVALID_ITEM_ID',
  'ar_INVALID_CONTAINER_ID',
  'ar_INVALID_MINIMUM_BID',
  'ar_INVALID_AUCTION_LENGTH',
  'ar_ITEM_ALREADY_AUCTIONED',
  'ar_ITEM_NOT_IN_CONTAINER',
  'ar_NOT_ITEM_OWNER',
  'ar_NOT_ENOUGH_MONEY',
  'ar_INVALID_BID',
  'ar_BID_REJECTED',
  'ar_INVENTORY_FULL',
  'ar_TOO_MANY_AUCTIONS',
  'ar_BID_TOO_HIGH',
  'ar_AUCTION_ALREADY_COMPLETED',
  'ar_VENDOR_DEACTIVATED',
  'ar_ITEM_NOLONGER_EXISTS',
  'ar_INVALID_ITEM_REIMBURSAL',
  'ar_IN_TRADE',
  'ar_IN_CRATE',
  'ar_NOT_ALLOWED',
  'ar_NOT_EMPTY',
  'ar_BID_OUTBID',
  'ar_TOO_MANY_VENDORS',
  'ar_TOO_MANY_VENDOR_ITEMS',
  'ar_IS_BIOLINKED',
  'ar_ITEM_EQUIPPED',
  'ar_ITEM_RESTRICTED',
  'ar_PRICE_TOO_HIGH',
]);

// IsVendorOwnerResponseMessage.h enum VendorOwnerResult.
export const VENDOR_OWNER_RESULT_NAMES = Object.freeze([
  'vor_IsOwner',
  'vor_IsNotOwner',
  'vor_HasNoOwner',
]);

// AuctionQueryHeadersMessage.h enum AuctionSearchType.
export const AUCTION_SEARCH_TYPES = Object.freeze({
  AST_ByCategory: 0,
  AST_ByLocation: 1,
  AST_ByAll: 2,
  AST_ByPlayerSales: 3,
  AST_ByPlayerBids: 4,
  AST_ByPlayerStockroom: 5,
  AST_ByVendorOffers: 6,
  AST_ByVendorSelling: 7,
  AST_ByVendorStockroom: 8,
  AST_ByPlayerOffersToVendor: 9,
});

// SwgCuiSurvey.cpp constants (stored as 32-bit floats in C++).
export const SURVEY_THRESHOLD_MIN = Math.fround(0.1);
export const SURVEY_MAP_BUFFER = Math.fround(1.333333);

const AUCTION_LIST_TYPES = Object.freeze([
  'all',
  'mySales',
  'myBids',
  'available',
  'vendorSelling',
  'vendorOffers',
  'vendorStockroom',
  'location',
]);

const SEARCH_TYPE_TO_LISTS = Object.freeze({
  [AUCTION_SEARCH_TYPES.AST_ByAll]: ['all'],
  [AUCTION_SEARCH_TYPES.AST_ByPlayerSales]: ['mySales'],
  [AUCTION_SEARCH_TYPES.AST_ByPlayerBids]: ['myBids'],
  [AUCTION_SEARCH_TYPES.AST_ByPlayerStockroom]: ['available'],
  [AUCTION_SEARCH_TYPES.AST_ByVendorSelling]: ['vendorSelling', 'location'],
  [AUCTION_SEARCH_TYPES.AST_ByVendorStockroom]: ['vendorStockroom'],
  [AUCTION_SEARCH_TYPES.AST_ByVendorOffers]: ['vendorOffers'],
  [AUCTION_SEARCH_TYPES.AST_ByPlayerOffersToVendor]: ['vendorOffers'],
});

const OPCODES = Object.freeze(
  Object.fromEntries(ECONOMY_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const NAME_BY_OPCODE = new Map(ECONOMY_MESSAGE_NAMES.map((name) => [OPCODES[name], name]));

function protocolError() {
  return new LoginError('protocol');
}

function isByteArray(value) {
  return value instanceof Uint8Array;
}

function resultName(code) {
  return code >= 0 && code < AUCTION_RESULT_NAMES.length ? AUCTION_RESULT_NAMES[code] : 'ar_UNKNOWN';
}

function vendorOwnerResultName(code) {
  return code >= 0 && code < VENDOR_OWNER_RESULT_NAMES.length
    ? VENDOR_OWNER_RESULT_NAMES[code]
    : 'vor_UNKNOWN';
}

function asBuffer(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw protocolError();
  }
}

function openMessage(packet, expectedName, expectedMembers) {
  const buf = asBuffer(packet);
  if (buf.length < 6) throw protocolError();
  const r = new Reader(buf);
  const memberCount = r.u16();
  const command = r.u32();
  if (command !== OPCODES[expectedName] || memberCount !== expectedMembers) {
    throw protocolError();
  }
  return r;
}

function ensureEnd(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBool(r) {
  const value = r.byte();
  if (value > 1) throw protocolError();
  return value === 1;
}

function readUnsignedCount(r, maxCount, minItemBytes = 1) {
  const count = r.u32();
  if (count > maxCount || count > Math.floor(remaining(r) / minItemBytes)) {
    throw protocolError();
  }
  return count;
}

function readSignedCount(r, maxCount, minItemBytes = 1) {
  const count = r.int();
  if (count < 0 || count > maxCount || count > Math.floor(remaining(r) / minItemBytes)) {
    throw protocolError();
  }
  return count;
}

function readArray(r, readItem, maxCount = MAX_ARRAY_LEN, minItemBytes = 1) {
  const count = readUnsignedCount(r, maxCount, minItemBytes);
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = readItem(r);
  }
  return out;
}

// StringIdArchive.cpp: std::string table, unsigned long index (4 bytes on wire), std::string text.
function readStringId(r) {
  const table = r.text();
  const index = r.u32();
  const text = r.text();
  return { table, index, text };
}

// VectorArchive.h: float x, float y, float z.
function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function lookupPalette(palette, index) {
  if (index >= palette.length) throw protocolError();
  return palette[index];
}

// Minimum serialized size of PalettizedItemDataHeader:
//   itemId(8) + itemNameKey(1) + highBid(4) + timer(4) + buyNowPrice(4) +
//   locationKey(2) + ownerId(8) + ownerNameKey(2) + highBidderId(8) +
//   highBidderNameKey(2) + maxProxyBid(4) + myBid(4) + itemType(4) +
//   resourceContainerClassCrc(4) + flags(4) + entranceCharge(4) = 67 bytes.
const PALETTIZED_HEADER_BYTES = 67;

// AuctionQueryHeadersResponseMessage.{h,cpp}
// Members (8): cmd, m_requestId, m_typeFlag, m_stringPalette, m_wideStringPalette,
//   m_palettizedAuctionData, m_queryOffset, m_hasMorePages.
// Archive::get for signed long is 4 bytes on the wire (Archive.h).
export function parseAuctionQueryHeadersResponseMessage(packet) {
  const r = openMessage(packet, 'AuctionQueryHeadersResponseMessage', 8);
  const requestId = r.int();
  const typeFlag = r.int();
  const stringPalette = readArray(r, (reader) => reader.text(), MAX_ARRAY_LEN, 2);
  const wideStringPalette = readArray(r, (reader) => reader.wide(), MAX_ARRAY_LEN, 4);

  const auctionData = readArray(
    r,
    (reader) => {
      const itemId = reader.id();
      const itemNameKey = reader.byte(); // uint8 in AuctionData.h
      const highBid = reader.int();
      const timer = reader.int();
      const buyNowPrice = reader.int();
      const locationKey = reader.u16();
      const ownerId = reader.id();
      const ownerNameKey = reader.u16();
      const highBidderId = reader.id();
      const highBidderNameKey = reader.u16();
      const maxProxyBid = reader.int();
      const myBid = reader.int();
      const itemType = reader.int(); // long -> 4 bytes on wire
      const resourceContainerClassCrc = reader.int();
      const flags = reader.int();
      const entranceCharge = reader.int();

      return {
        itemId,
        itemName: lookupPalette(wideStringPalette, itemNameKey),
        highBid,
        timer,
        buyNowPrice,
        location: lookupPalette(stringPalette, locationKey),
        ownerId,
        ownerName: lookupPalette(stringPalette, ownerNameKey),
        highBidderId,
        highBidderName: lookupPalette(stringPalette, highBidderNameKey),
        maxProxyBid,
        myBid,
        itemType,
        resourceContainerClassCrc,
        flags,
        entranceCharge,
        isPremium: (flags & AUCTION_FLAGS.PREMIUM_AUCTION) !== 0,
        isActive: (flags & AUCTION_FLAGS.ACTIVE) !== 0,
        isVendorTransfer: (flags & AUCTION_FLAGS.VENDOR_TRANSFER) !== 0,
        isMagicItem: (flags & AUCTION_FLAGS.MAGIC_ITEM) !== 0,
        isOfferedItem: (flags & AUCTION_FLAGS.OFFERED_ITEM) !== 0,
      };
    },
    MAX_ARRAY_LEN,
    PALETTIZED_HEADER_BYTES,
  );

  const queryOffset = r.u16();
  const hasMorePages = readBool(r);
  ensureEnd(r);

  return {
    type: 'AuctionQueryHeadersResponseMessage',
    requestId,
    typeFlag,
    auctionData,
    queryOffset,
    hasMorePages,
  };
}

// CreateAuctionResponseMessage.{h,cpp}
// Members (4): cmd, m_itemId, m_result, m_itemRestrictedRejectionMessage.
export function parseCreateAuctionResponseMessage(packet) {
  const r = openMessage(packet, 'CreateAuctionResponseMessage', 4);
  const itemId = r.id();
  const result = r.int();
  const itemRestrictedRejectionMessage = r.text();
  ensureEnd(r);
  return {
    type: 'CreateAuctionResponseMessage',
    itemId,
    result,
    resultName: resultName(result),
    itemRestrictedRejectionMessage,
  };
}

// BidAuctionResponseMessage.{h,cpp}
// Members (3): cmd, m_itemId, m_result.
export function parseBidAuctionResponseMessage(packet) {
  const r = openMessage(packet, 'BidAuctionResponseMessage', 3);
  const itemId = r.id();
  const result = r.int();
  ensureEnd(r);
  return {
    type: 'BidAuctionResponseMessage',
    itemId,
    result,
    resultName: resultName(result),
  };
}

// AcceptAuctionResponseMessage.{h,cpp}
// Members (3): cmd, m_itemId, m_result.
export function parseAcceptAuctionResponseMessage(packet) {
  const r = openMessage(packet, 'AcceptAuctionResponseMessage', 3);
  const itemId = r.id();
  const result = r.int();
  ensureEnd(r);
  return {
    type: 'AcceptAuctionResponseMessage',
    itemId,
    result,
    resultName: resultName(result),
  };
}

// CancelLiveAuctionResponseMessage.{h,cpp}
// Members (4): cmd, m_itemId, m_result, m_vendorRefusal.
export function parseCancelLiveAuctionResponseMessage(packet) {
  const r = openMessage(packet, 'CancelLiveAuctionResponseMessage', 4);
  const itemId = r.id();
  const result = r.int();
  const vendorRefusal = readBool(r);
  ensureEnd(r);
  return {
    type: 'CancelLiveAuctionResponseMessage',
    itemId,
    result,
    resultName: resultName(result),
    vendorRefusal,
  };
}

// RetrieveAuctionItemResponseMessage.{h,cpp}
// Members (3): cmd, m_itemId, m_result.
export function parseRetrieveAuctionItemResponseMessage(packet) {
  const r = openMessage(packet, 'RetrieveAuctionItemResponseMessage', 3);
  const itemId = r.id();
  const result = r.int();
  ensureEnd(r);
  return {
    type: 'RetrieveAuctionItemResponseMessage',
    itemId,
    result,
    resultName: resultName(result),
  };
}

// GetAuctionDetailsResponse.{h,cpp}
// Members (2): cmd, m_details (Auction::ItemDataDetails).
// ItemDataDetails order: itemId, userDescription(wide), propertyList(vector<pair<string, wide>>),
//   templateName(string), appearanceString(string).
export function parseGetAuctionDetailsResponse(packet) {
  const r = openMessage(packet, 'GetAuctionDetailsResponse', 2);
  const itemId = r.id();
  const userDescription = r.wide();
  // Each property pair is at least 2 (key len) + 4 (wide value len) = 6 bytes.
  const propertyList = readArray(
    r,
    (reader) => ({ name: reader.text(), value: reader.wide() }),
    MAX_ARRAY_LEN,
    6,
  );
  const templateName = r.text();
  const appearanceString = r.text();
  ensureEnd(r);
  return {
    type: 'GetAuctionDetailsResponse',
    details: {
      itemId,
      userDescription,
      propertyList,
      templateName,
      appearanceString,
    },
  };
}

// CommoditiesItemTypeListResponse
// GenericValueTypeMessage<pair<string, map<int, map<int, pair<int, StringId>>>>>
// Members (2): cmd, value.
// Minimum inner entry size: key(4) + pair.first(4) + tableLen(2) + index(4) + textLen(2) = 16 bytes.
// Minimum outer entry size: got(4) + innerCount(4) = 8 bytes.
export function parseCommoditiesItemTypeListResponse(packet) {
  const r = openMessage(packet, 'CommoditiesItemTypeListResponse', 2);
  const version = r.text();
  const outerCount = readUnsignedCount(r, MAX_MAP_OUTER, 8);
  const itemTypes = [];
  let totalEntries = 0;

  for (let i = 0; i < outerCount; i += 1) {
    const got = r.int();
    const innerCount = readUnsignedCount(r, MAX_MAP_INNER, 16);
    totalEntries += innerCount;
    if (totalEntries > MAX_TOTAL_CATALOG_ENTRIES) throw protocolError();
    const entries = new Array(innerCount);
    for (let j = 0; j < innerCount; j += 1) {
      const key = r.int();
      const itemType = r.int();
      const nameId = readStringId(r);
      entries[j] = { key, itemType, nameId };
    }
    itemTypes.push({ got, entries });
  }

  ensureEnd(r);
  return {
    type: 'CommoditiesItemTypeListResponse',
    version,
    itemTypes,
  };
}

// CommoditiesResourceTypeListResponse
// GenericValueTypeMessage<pair<string, map<int, set<string>>>>
// Members (2): cmd, value.
// Note: Archive::get(std::set) reads signed int32 length (Archive.h:173).
// Minimum outer entry size: classCrc(4) + setCount(4) = 8 bytes.
// Minimum set element size: stringLen(2) = 2 bytes.
export function parseCommoditiesResourceTypeListResponse(packet) {
  const r = openMessage(packet, 'CommoditiesResourceTypeListResponse', 2);
  const version = r.text();
  const outerCount = readUnsignedCount(r, MAX_MAP_OUTER, 8);
  const resourceTypes = [];
  let totalEntries = 0;

  for (let i = 0; i < outerCount; i += 1) {
    const resourceClassCrc = r.int();
    const setCount = readSignedCount(r, MAX_MAP_INNER, 2);
    totalEntries += setCount;
    if (totalEntries > MAX_TOTAL_CATALOG_ENTRIES) throw protocolError();
    const names = new Array(setCount);
    for (let j = 0; j < setCount; j += 1) {
      names[j] = r.text();
    }
    resourceTypes.push({ resourceClassCrc, names });
  }

  ensureEnd(r);
  return {
    type: 'CommoditiesResourceTypeListResponse',
    version,
    resourceTypes,
  };
}

// IsVendorOwnerResponseMessage.{h,cpp}
// Members (6): cmd, m_ownerResult, m_result, m_containerId, m_marketName, m_maxPageSize.
export function parseIsVendorOwnerResponseMessage(packet) {
  const r = openMessage(packet, 'IsVendorOwnerResponseMessage', 6);
  const ownerResult = r.int();
  const result = r.int();
  const containerId = r.id();
  const marketName = r.text();
  const maxPageSize = r.u16();
  ensureEnd(r);
  return {
    type: 'IsVendorOwnerResponseMessage',
    ownerResult,
    ownerResultName: vendorOwnerResultName(ownerResult),
    result,
    resultName: resultName(result),
    containerId,
    marketName,
    maxPageSize,
  };
}

// SurveyMessage.{h,cpp}
// Members (2): cmd, m_data (AutoArray<Survey_DataItem>: Vector location + float efficiency).
// Minimum entry size: 3*4 (Vector) + 4 (efficiency) = 16 bytes.
export function parseSurveyMessage(packet) {
  const r = openMessage(packet, 'SurveyMessage', 2);
  const data = readArray(
    r,
    (reader) => ({
      location: readVector(reader),
      efficiency: reader.float(),
    }),
    MAX_ARRAY_LEN,
    16,
  );
  ensureEnd(r);
  return {
    type: 'SurveyMessage',
    data,
  };
}

// ResourceListForSurveyMessage.{h,cpp}
// Members (4): cmd, m_data (AutoArray<ResourceList_DataItem>), m_surveyType, m_surveyToolId.
// ResourceList_DataItem order: string resourceName, NetworkId resourceId, string parentClassName.
// Minimum entry size: 2 (name len) + 8 (id) + 2 (parent len) = 12 bytes.
export function parseResourceListForSurveyMessage(packet) {
  const r = openMessage(packet, 'ResourceListForSurveyMessage', 4);
  const data = readArray(
    r,
    (reader) => ({
      resourceName: reader.text(),
      resourceId: reader.id(),
      parentClassName: reader.text(),
    }),
    MAX_ARRAY_LEN,
    12,
  );
  const surveyType = r.text();
  const surveyToolId = r.id();
  ensureEnd(r);
  return {
    type: 'ResourceListForSurveyMessage',
    data,
    surveyType,
    surveyToolId,
  };
}

// ResourceHarvesterActivatePageMessage.{h,cpp}
// Wire MessageType is literally "ResourceHarvesterActivatePageMessage::MESSAGE_TYPE".
// Members (2): cmd, m_harvesterId.
export function parseResourceHarvesterActivatePageMessage(packet) {
  const r = openMessage(packet, 'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', 2);
  const harvesterId = r.id();
  ensureEnd(r);
  return {
    type: 'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE',
    harvesterId,
  };
}

const PARSERS = new Map([
  ['AuctionQueryHeadersResponseMessage', parseAuctionQueryHeadersResponseMessage],
  ['CreateAuctionResponseMessage', parseCreateAuctionResponseMessage],
  ['BidAuctionResponseMessage', parseBidAuctionResponseMessage],
  ['AcceptAuctionResponseMessage', parseAcceptAuctionResponseMessage],
  ['CancelLiveAuctionResponseMessage', parseCancelLiveAuctionResponseMessage],
  ['RetrieveAuctionItemResponseMessage', parseRetrieveAuctionItemResponseMessage],
  ['GetAuctionDetailsResponse', parseGetAuctionDetailsResponse],
  ['CommoditiesItemTypeListResponse', parseCommoditiesItemTypeListResponse],
  ['CommoditiesResourceTypeListResponse', parseCommoditiesResourceTypeListResponse],
  ['IsVendorOwnerResponseMessage', parseIsVendorOwnerResponseMessage],
  ['SurveyMessage', parseSurveyMessage],
  ['ResourceListForSurveyMessage', parseResourceListForSurveyMessage],
  ['ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', parseResourceHarvesterActivatePageMessage],
]);

// Parse any economy message packet; returns undefined for unrecognized opcodes
// and throws LoginError('protocol') for malformed economy packets.
export function parseEconomyMessage(packet) {
  const view = asBuffer(packet);
  if (view.length < 6) throw protocolError();
  const r = new Reader(view);
  r.u16();
  const command = r.u32();
  const name = NAME_BY_OPCODE.get(command);
  if (!name) return undefined;
  return PARSERS.get(name)(view);
}

function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareNumericId(a, b) {
  const sa = typeof a === 'string' || typeof a === 'number' || typeof a === 'bigint' ? String(a) : '';
  const sb = typeof b === 'string' || typeof b === 'number' || typeof b === 'bigint' ? String(b) : '';
  const numRe = /^-?\d{1,20}$/;
  if (!numRe.test(sa) || !numRe.test(sb)) return compareText(sa, sb);
  const ba = BigInt(sa);
  const bb = BigInt(sb);
  if (ba < bb) return -1;
  if (ba > bb) return 1;
  return 0;
}

function clampLimit(value, fallback, max = 65536) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function setBounded(map, key, value, maxSize) {
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function cloneHeader(header) {
  return { ...header };
}

function cloneDetails(details) {
  if (!details) return undefined;
  return {
    itemId: details.itemId,
    userDescription: details.userDescription,
    propertyList: details.propertyList.map((prop) => ({ ...prop })),
    templateName: details.templateName,
    appearanceString: details.appearanceString,
  };
}

function cloneEntry(entry) {
  return {
    header: cloneHeader(entry.header),
    hasDetails: entry.hasDetails,
    details: cloneDetails(entry.details),
  };
}

function cloneSample(sample) {
  return {
    location: { ...sample.location },
    efficiency: sample.efficiency,
  };
}

function cloneResource(resource) {
  return { ...resource };
}

function makeEmptyListState() {
  return {
    items: [],
    queryOffset: 0,
    hasMorePages: false,
    pageSize: 0,
    valid: false,
    requestId: null,
    typeFlag: null,
  };
}

function makeEmptySurveyState() {
  return {
    samples: [],
    visibleSamples: [],
    baseRange: 0,
    displayRange: 0,
    center: null,
    minEfficiency: null,
    maxEfficiency: null,
    foundAny: false,
    hasSurvey: false,
  };
}

function computeSurveySummary(rawSamples) {
  if (!Array.isArray(rawSamples)) throw protocolError();
  const samples = [];
  for (let i = 0; i < rawSamples.length; i += 1) {
    if (!Object.hasOwn(rawSamples, i)) throw protocolError();
    const s = rawSamples[i];
    if (!s || typeof s !== 'object') throw protocolError();
    if (s.location === undefined) continue;
    if (
      !s.location ||
      typeof s.location !== 'object' ||
      !Number.isFinite(s.location.x) ||
      !Number.isFinite(s.location.y) ||
      !Number.isFinite(s.location.z) ||
      !Number.isFinite(s.efficiency)
    ) {
      throw protocolError();
    }
    samples.push(cloneSample(s));
  }
  if (samples.length === 0) {
    return {
      ...makeEmptySurveyState(),
      hasSurvey: true,
    };
  }

  let minX = samples[0].location.x;
  let maxX = samples[0].location.x;
  let minZ = samples[0].location.z;
  let maxZ = samples[0].location.z;
  let xMean = 0;
  let zMean = 0;
  let minEfficiency = samples[0].efficiency;
  let maxEfficiency = samples[0].efficiency;
  const visibleSamples = [];

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s.location.x < minX) minX = s.location.x;
    if (s.location.x > maxX) maxX = s.location.x;
    if (s.location.z < minZ) minZ = s.location.z;
    if (s.location.z > maxZ) maxZ = s.location.z;
    xMean += s.location.x / samples.length;
    zMean += s.location.z / samples.length;
    if (s.efficiency < minEfficiency) minEfficiency = s.efficiency;
    if (s.efficiency > maxEfficiency) maxEfficiency = s.efficiency;
    if (s.efficiency > SURVEY_THRESHOLD_MIN) visibleSamples.push(s);
  }

  const xDiff = maxX - minX;
  const zDiff = maxZ - minZ;
  const xRange = Number.isFinite(xDiff) ? Math.trunc(xDiff) : Number.MAX_SAFE_INTEGER;
  const zRange = Number.isFinite(zDiff) ? Math.trunc(zDiff) : Number.MAX_SAFE_INTEGER;
  const baseRange = xRange > zRange ? xRange : zRange;
  const rawDisplay = baseRange * SURVEY_MAP_BUFFER;
  const displayRange = Number.isFinite(rawDisplay) ? Math.trunc(rawDisplay) : Number.MAX_SAFE_INTEGER;
  const center = { x: xMean, y: 0, z: zMean };

  return {
    samples,
    visibleSamples,
    baseRange,
    displayRange,
    center,
    minEfficiency,
    maxEfficiency,
    foundAny: visibleSamples.length > 0,
    hasSurvey: true,
  };
}

function sortResources(resources, sortBy = 'parent') {
  const copy = resources.map(cloneResource);
  copy.sort((a, b) => {
    if (sortBy === 'name') {
      return (
        compareText(a.resourceName, b.resourceName) ||
        compareText(a.parentClassName, b.parentClassName) ||
        compareNumericId(a.resourceId, b.resourceId)
      );
    }
    if (sortBy === 'id') {
      return compareNumericId(a.resourceId, b.resourceId);
    }
    return (
      compareText(a.parentClassName, b.parentClassName) ||
      compareText(a.resourceName, b.resourceName) ||
      compareNumericId(a.resourceId, b.resourceId)
    );
  });
  return copy;
}

// Pure client-side state model for Bazaar/Vendor listings & details pagination,
// commodities catalogs, vendor ownership, survey samples & resources, and
// harvester active page state.
export class BazaarSurveyModel {
  #lists = new Map();
  #detailsById = new Map();
  #maxDetails;
  #maxVendors;
  #itemTypeListVersion = '';
  #itemTypeList = new Map();
  #resourceTypeListVersion = '';
  #resourceTypeList = new Map();
  #vendorOwnership = null;
  #vendorsById = new Map();
  #lastResponses = new Map();
  #survey = makeEmptySurveyState();
  #surveyType = '';
  #surveyToolId = '0';
  #surveyResources = [];
  #harvesterPage = { active: false, harvesterId: null, activatedCount: 0 };

  constructor(options) {
    const { maxDetails = 4096, maxVendors = 1024 } =
      options && typeof options === 'object' ? options : {};
    this.#maxDetails = clampLimit(maxDetails, 4096);
    this.#maxVendors = clampLimit(maxVendors, 1024);
    this.reset();
  }

  reset() {
    this.#lists = new Map(AUCTION_LIST_TYPES.map((name) => [name, makeEmptyListState()]));
    this.#detailsById = new Map();
    this.#itemTypeListVersion = '';
    this.#itemTypeList = new Map();
    this.#resourceTypeListVersion = '';
    this.#resourceTypeList = new Map();
    this.#vendorOwnership = null;
    this.#vendorsById = new Map();
    this.#lastResponses = new Map();
    this.#survey = makeEmptySurveyState();
    this.#surveyType = '';
    this.#surveyToolId = '0';
    this.#surveyResources = [];
    this.#harvesterPage = { active: false, harvesterId: null, activatedCount: 0 };
  }

  applyPacket(packet) {
    const message = parseEconomyMessage(packet);
    if (!message) return undefined;
    this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message.type !== 'string') throw protocolError();
    switch (message.type) {
      case 'AuctionQueryHeadersResponseMessage': {
        if (!Array.isArray(message.auctionData)) throw protocolError();
        for (let i = 0; i < message.auctionData.length; i += 1) {
          if (!Object.hasOwn(message.auctionData, i) || !message.auctionData[i] || typeof message.auctionData[i] !== 'object') {
            throw protocolError();
          }
        }
        const targets = new Set(
          Object.hasOwn(SEARCH_TYPE_TO_LISTS, message.typeFlag)
            ? SEARCH_TYPE_TO_LISTS[message.typeFlag]
            : [],
        );
        for (const listName of AUCTION_LIST_TYPES) {
          const state = this.#lists.get(listName);
          if (targets.has(listName)) {
            state.items = message.auctionData.map((header) => {
              const cached = this.#detailsById.get(header.itemId);
              return {
                header: cloneHeader(header),
                hasDetails: Boolean(cached),
                details: cached ? cloneDetails(cached) : undefined,
              };
            });
            state.queryOffset = message.queryOffset;
            state.hasMorePages = message.hasMorePages;
            if (message.hasMorePages) state.pageSize = message.auctionData.length;
            state.valid = true;
            state.requestId = message.requestId;
            state.typeFlag = message.typeFlag;
          } else if (message.auctionData.length > 0) {
            const byId = new Map(message.auctionData.map((header) => [header.itemId, header]));
            for (const entry of state.items) {
              const updated = byId.get(entry.header.itemId);
              if (updated) entry.header = cloneHeader(updated);
            }
          }
        }
        return true;
      }

      case 'GetAuctionDetailsResponse': {
        if (!message.details || typeof message.details !== 'object' || !Array.isArray(message.details.propertyList)) {
          throw protocolError();
        }
        for (let i = 0; i < message.details.propertyList.length; i += 1) {
          const prop = message.details.propertyList[i];
          if (!Object.hasOwn(message.details.propertyList, i) || !prop || typeof prop !== 'object') {
            throw protocolError();
          }
        }
        const details = cloneDetails(message.details);
        setBounded(this.#detailsById, details.itemId, details, this.#maxDetails);
        for (const state of this.#lists.values()) {
          for (const entry of state.items) {
            if (entry.header.itemId === details.itemId) {
              entry.hasDetails = true;
              entry.details = cloneDetails(details);
            }
          }
        }
        return true;
      }

      case 'CreateAuctionResponseMessage':
        this.#lastResponses.set('create', { ...message });
        return true;

      case 'BidAuctionResponseMessage':
        this.#lastResponses.set('bid', { ...message });
        return true;

      case 'AcceptAuctionResponseMessage':
        this.#lastResponses.set('accept', { ...message });
        if (message.result === 0) {
          this.#removeFromLists(['all', 'mySales', 'vendorSelling', 'vendorOffers'], message.itemId);
        }
        return true;

      case 'CancelLiveAuctionResponseMessage':
        this.#lastResponses.set('cancel', { ...message });
        if (message.result === 0) {
          this.#removeFromLists(['all', 'mySales', 'vendorSelling', 'location'], message.itemId);
        }
        return true;

      case 'RetrieveAuctionItemResponseMessage':
        this.#lastResponses.set('retrieve', { ...message });
        if (message.result === 0) {
          this.#removeFromLists(['available', 'vendorStockroom'], message.itemId);
        }
        return true;

      case 'CommoditiesItemTypeListResponse': {
        if (!Array.isArray(message.itemTypes)) throw protocolError();
        if (message.version !== this.#itemTypeListVersion) {
          const next = new Map();
          for (let g = 0; g < message.itemTypes.length; g += 1) {
            if (!Object.hasOwn(message.itemTypes, g)) throw protocolError();
            const group = message.itemTypes[g];
            if (!group || !Array.isArray(group.entries)) throw protocolError();
            const entries = [];
            for (let i = 0; i < group.entries.length; i += 1) {
              if (!Object.hasOwn(group.entries, i)) throw protocolError();
              const entry = group.entries[i];
              if (entry && typeof entry === 'object' && entry.nameId && typeof entry.nameId === 'object') {
                entries.push({
                  key: entry.key,
                  itemType: entry.itemType,
                  nameId: { ...entry.nameId },
                });
              }
            }
            entries.sort((a, b) => a.key - b.key || a.itemType - b.itemType);
            next.set(group.got, entries);
          }
          this.#itemTypeListVersion = message.version;
          this.#itemTypeList = next;
        }
        return true;
      }

      case 'CommoditiesResourceTypeListResponse': {
        if (!Array.isArray(message.resourceTypes)) throw protocolError();
        if (message.version !== this.#resourceTypeListVersion) {
          const next = new Map();
          for (let g = 0; g < message.resourceTypes.length; g += 1) {
            if (!Object.hasOwn(message.resourceTypes, g)) throw protocolError();
            const group = message.resourceTypes[g];
            if (!group || !Array.isArray(group.names)) throw protocolError();
            for (let i = 0; i < group.names.length; i += 1) {
              if (!Object.hasOwn(group.names, i) || typeof group.names[i] !== 'string') {
                throw protocolError();
              }
            }
            const names = [...new Set(group.names)].sort(compareText);
            const entries = names.map((name) => ({ name, crc: opcode(name) }));
            next.set(group.resourceClassCrc, entries);
          }
          this.#resourceTypeListVersion = message.version;
          this.#resourceTypeList = next;
        }
        return true;
      }

      case 'IsVendorOwnerResponseMessage': {
        const ownership = {
          containerId: message.containerId,
          marketName: message.marketName,
          ownerResult: message.ownerResult,
          ownerResultName: message.ownerResultName,
          result: message.result,
          resultName: message.resultName,
          maxPageSize: message.maxPageSize,
          isOwner: message.result === 0 && message.ownerResult === 0,
        };
        this.#vendorOwnership = ownership;
        setBounded(this.#vendorsById, ownership.containerId, ownership, this.#maxVendors);
        return true;
      }

      case 'SurveyMessage':
        this.#survey = computeSurveySummary(message.data);
        return true;

      case 'ResourceListForSurveyMessage':
        if (!Array.isArray(message.data)) throw protocolError();
        for (let i = 0; i < message.data.length; i += 1) {
          if (!Object.hasOwn(message.data, i) || !message.data[i] || typeof message.data[i] !== 'object') {
            throw protocolError();
          }
        }
        this.#surveyType = message.surveyType;
        this.#surveyToolId = message.surveyToolId;
        this.#surveyResources = sortResources(message.data, 'parent');
        return true;

      case 'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE':
        this.#harvesterPage = {
          active: true,
          harvesterId: message.harvesterId,
          activatedCount: this.#harvesterPage.activatedCount + 1,
        };
        return true;

      default:
        return false;
    }
  }

  #removeFromLists(listNames, itemId) {
    for (const listName of listNames) {
      const state = this.#lists.get(listName);
      if (!state) continue;
      state.items = state.items.filter((entry) => entry.header.itemId !== itemId);
    }
  }

  getList(listType = 'all') {
    const state = this.#lists.get(listType);
    if (!state) return undefined;
    return {
      type: listType,
      items: state.items.map(cloneEntry),
      queryOffset: state.queryOffset,
      hasMorePages: state.hasMorePages,
      pageSize: state.pageSize,
      valid: state.valid,
      requestId: state.requestId,
      typeFlag: state.typeFlag,
    };
  }

  getNextPageOffset(listType = 'all') {
    const state = this.#lists.get(listType);
    if (!state || !state.valid || !state.hasMorePages) return null;
    const step = state.pageSize > 0 ? state.pageSize : state.items.length;
    if (step <= 0) return null;
    return state.queryOffset + step;
  }

  getListing(itemId) {
    for (const state of this.#lists.values()) {
      const found = state.items.find((entry) => entry.header.itemId === itemId);
      if (found) return cloneEntry(found);
    }
    return undefined;
  }

  getDetails(itemId) {
    return cloneDetails(this.#detailsById.get(itemId));
  }

  getLastResponse(action) {
    const value = this.#lastResponses.get(action);
    return value ? { ...value } : undefined;
  }

  getItemTypeListVersion() {
    return this.#itemTypeListVersion;
  }

  getItemTypes(got) {
    const entries = this.#itemTypeList.get(got);
    if (!entries) return [];
    return entries.map((entry) => ({
      key: entry.key,
      itemType: entry.itemType,
      nameId: { ...entry.nameId },
    }));
  }

  getResourceTypeListVersion() {
    return this.#resourceTypeListVersion;
  }

  getResourceTypes(resourceClassCrc) {
    const entries = this.#resourceTypeList.get(resourceClassCrc);
    if (!entries) return [];
    return entries.map((entry) => ({ ...entry }));
  }

  getVendorOwnership(containerId) {
    const ownership =
      containerId !== undefined ? this.#vendorsById.get(containerId) : this.#vendorOwnership;
    return ownership ? { ...ownership } : null;
  }

  getSurvey() {
    return {
      samples: this.#survey.samples.map(cloneSample),
      visibleSamples: this.#survey.visibleSamples.map(cloneSample),
      baseRange: this.#survey.baseRange,
      displayRange: this.#survey.displayRange,
      center: this.#survey.center ? { ...this.#survey.center } : null,
      minEfficiency: this.#survey.minEfficiency,
      maxEfficiency: this.#survey.maxEfficiency,
      foundAny: this.#survey.foundAny,
      hasSurvey: this.#survey.hasSurvey,
    };
  }

  getSurveySamples({ visibleOnly = false, sortBy = 'efficiency' } = {}) {
    const source = visibleOnly ? this.#survey.visibleSamples : this.#survey.samples;
    const out = source.map(cloneSample);
    out.sort((a, b) => {
      if (sortBy === 'x') return a.location.x - b.location.x || a.location.z - b.location.z;
      if (sortBy === 'z') return a.location.z - b.location.z || a.location.x - b.location.x;
      return b.efficiency - a.efficiency || a.location.x - b.location.x || a.location.z - b.location.z;
    });
    return out;
  }

  getSurveyResources({ sortBy = 'parent', parentClassName } = {}) {
    const filtered =
      parentClassName === undefined
        ? this.#surveyResources
        : this.#surveyResources.filter((r) => r.parentClassName === parentClassName);
    return sortResources(filtered, sortBy);
  }

  getSurveyResourceGroups() {
    const grouped = new Map();
    for (const r of this.#surveyResources) {
      if (!grouped.has(r.parentClassName)) grouped.set(r.parentClassName, []);
      grouped.get(r.parentClassName).push(cloneResource(r));
    }
    return [...grouped.keys()].sort(compareText).map((parentClassName) => ({
      parentClassName,
      resources: grouped
        .get(parentClassName)
        .sort((a, b) => compareText(a.resourceName, b.resourceName) || compareNumericId(a.resourceId, b.resourceId)),
    }));
  }

  getSurveyTool() {
    return {
      surveyType: this.#surveyType,
      surveyToolId: this.#surveyToolId,
    };
  }

  getHarvesterPage() {
    return { ...this.#harvesterPage };
  }

  closeHarvesterPage() {
    this.#harvesterPage = {
      ...this.#harvesterPage,
      active: false,
      harvesterId: null,
    };
  }

  snapshot() {
    return {
      lists: Object.fromEntries(AUCTION_LIST_TYPES.map((name) => [name, this.getList(name)])),
      detailsCount: this.#detailsById.size,
      itemTypeListVersion: this.#itemTypeListVersion,
      resourceTypeListVersion: this.#resourceTypeListVersion,
      vendorOwnership: this.getVendorOwnership(),
      survey: this.getSurvey(),
      surveyTool: this.getSurveyTool(),
      surveyResources: this.getSurveyResources(),
      harvesterPage: this.getHarvesterPage(),
    };
  }
}
