// SWG Client->Server GameNetworkMessage request codecs (encode + round-trip parse).
// Browser/Node-safe ESM; follows little-endian GameNetworkMessage framing:
//   u16 memberCount (1 + number of AutoByteStream variables)
//   u32 opcode(messageName) (non-reflected CRC32 via login.js opcode())
//   ...fields in exact Archive::put/get (AutoByteStream::addVariable) order.
//
// C++ references (under native/source/engine/shared/library/sharedNetworkMessages/src/shared/):
//   clientGameServer/AuctionQueryHeadersMessage.{h,cpp}   (memberCount=17)
//   clientGameServer/AuctionQueryMessage.{h,cpp}          (memberCount=4)
//   clientGameServer/BidAuctionMessage.{h,cpp}            (memberCount=4)
//   clientGameServer/AcceptAuctionMessage.{h,cpp}         (memberCount=2)
//   clientGameServer/CancelLiveAuctionMessage.{h,cpp}     (memberCount=2)
//   clientGameServer/CreateAuctionMessage.{h,cpp}         (memberCount=8)
//   clientGameServer/GetAuctionDetails.{h,cpp}            (memberCount=2)
//   clientGameServer/RetrieveAuctionItemMessage.{h,cpp}   (memberCount=3)
//   clientGameServer/AddMapLocationMessage.{h,cpp}        (memberCount=8)
//   clientGameServer/GetMapLocationsMessage.{h,cpp}       (memberCount=5)
//   clientGameServer/PlanetTravelPointListRequest.{h,cpp} (memberCount=3; m_sequenceId commented out)
//   customerService/CancelTicketMessage.{h,cpp}           (memberCount=4)
//   clientGameServer/ConsentResponseMessage.{h,cpp}       (memberCount=4)
//   clientGameServer/DeleteCharacterMessage.{h,cpp}       (memberCount=3)
//   clientGameServer/ClientCentralMessages.{h,cpp}        (ClientCreateCharacter, memberCount=14)
//
// Omitted (absent from native/source/):
//   GetSpecificMapLocationsMessage

import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encF64LE,
  encI8 as encI8Byte,
  encI32LE,
  encI64LE,
  encU8 as encU8Byte,
  encU16LE,
  encU32LE,
  readF64LE,
  readI8,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CLIENT_REQUEST_MESSAGE_NAMES = Object.freeze([
  'AuctionQueryHeadersMessage',
  'AuctionQueryMessage',
  'BidAuctionMessage',
  'AcceptAuctionMessage',
  'CancelLiveAuctionMessage',
  'CreateAuctionMessage',
  'GetAuctionDetails',
  'RetrieveAuctionItemMessage',
  'AddMapLocationMessage',
  'GetMapLocationsMessage',
  'PlanetTravelPointListRequest',
  'CancelTicketMessage',
  'ConsentResponseMessage',
  'DeleteCharacterMessage',
  'ClientCreateCharacter',
]);

export const CLIENT_REQUEST_OPCODES = Object.freeze(
  Object.fromEntries(CLIENT_REQUEST_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  CLIENT_REQUEST_MESSAGE_NAMES.map((name) => [CLIENT_REQUEST_OPCODES[name], name]),
);

// AuctionQueryHeadersMessage enums (AuctionQueryHeadersMessage.h:27-72).
export const AUCTION_SEARCH_TYPES = Object.freeze({
  0: 'ByCategory',
  1: 'ByLocation',
  2: 'ByAll',
  3: 'ByPlayerSales',
  4: 'ByPlayerBids',
  5: 'ByPlayerStockroom',
  6: 'ByVendorOffers',
  7: 'ByVendorSelling',
  8: 'ByVendorStockroom',
  9: 'ByPlayerOffersToVendor',
});

export const AUCTION_LOCATION_SEARCH = Object.freeze({
  0: 'Galaxy',
  1: 'Planet',
  2: 'Region',
  3: 'Market',
});

export const SEARCH_CONDITION_COMPARISONS = Object.freeze({
  0: 'int',
  1: 'float',
  2: 'stringEqual',
  3: 'stringNotEqual',
  4: 'stringContain',
  5: 'stringNotContain',
});

export const ADVANCED_SEARCH_MATCH = Object.freeze({
  0: 'matchAll',
  1: 'matchAny',
  2: 'notMatchAll',
  3: 'notMatchAny',
});

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

// --- Low-level encode/decode helpers ---

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== expectedMembers || cmd !== CLIENT_REQUEST_OPCODES[expectedName]) {
    throw new LoginError('protocol');
  }
  return { r, buf };
}

function finish(r, buf, result) {
  if (r.pos !== buf.length) throw new LoginError('protocol');
  return result;
}

function readBool(r) {
  const b = r.byte();
  if (b > 1) throw new LoginError('protocol');
  return b === 1;
}

function readInt8(r) {
  return readI8(r.take(1), 0);
}

function readDouble(r) {
  const value = readF64LE(r.take(8), 0);
  if (!Number.isFinite(value)) throw new LoginError('protocol');
  return value;
}

function buildMessage(name, memberCount, ...parts) {
  return concatBytes([
    encU16LE(memberCount),
    encU32LE(CLIENT_REQUEST_OPCODES[name]),
    ...parts,
  ]);
}

function checkIntRange(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new LoginError('invalid');
  }
  return value;
}

function checkFinite(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LoginError('invalid');
  }
  return value;
}

function checkString(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  return value;
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalid');
  }
  return msg;
}

function encU8(n) {
  return encU8Byte(checkIntRange(n, 0, 0xff));
}

function encI8(n) {
  return encI8Byte(checkIntRange(n, -128, 127));
}

function encU16(n) {
  return encU16LE(checkIntRange(n, 0, 0xffff));
}

function encI32(n) {
  return encI32LE(checkIntRange(n, -0x80000000, 0x7fffffff));
}

function encU32(n) {
  return encU32LE(checkIntRange(n, 0, 0xffffffff));
}

function encF32(n) {
  const value = checkFinite(n);
  if (!Number.isFinite(Math.fround(value))) {
    throw new LoginError('invalid');
  }
  return encF32LE(value);
}

function encF64(n) {
  return encF64LE(checkFinite(n));
}

function encBool(v) {
  if (typeof v !== 'boolean') throw new LoginError('invalid');
  return encU8Byte(v ? 1 : 0);
}

function encId(value) {
  let big;
  if (typeof value === 'bigint') {
    big = value;
  } else if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) {
    big = BigInt(value);
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    big = BigInt(value);
  } else {
    throw new LoginError('invalid');
  }
  if (big < INT64_MIN || big > INT64_MAX) throw new LoginError('invalid');
  return encI64LE(big);
}

function encText(s) {
  checkString(s);
  const raw = writeUtf8(s);
  if (raw.length < 0xffff) {
    return concatBytes([encU16(raw.length), raw]);
  }
  return concatBytes([encU16(0xffff), encU32(raw.length), raw]);
}

function encWide(s) {
  checkString(s);
  const raw = writeUtf16LE(s);
  return concatBytes([encU32(s.length), raw]);
}

function checkEnum(value, table) {
  if (!Number.isInteger(value) || !Object.prototype.hasOwnProperty.call(table, value)) {
    throw new LoginError('invalid');
  }
  return value;
}

function checkProtocolEnum(value, table) {
  if (!Number.isInteger(value) || !Object.prototype.hasOwnProperty.call(table, value)) {
    throw new LoginError('protocol');
  }
  return value;
}

// --- 1. AuctionQueryHeadersMessage (memberCount = 17) ---
// NOTE: Constructor parameter `container` is #2, but addVariable puts it at #14.

function encodeSearchCondition(cond) {
  if (!cond || typeof cond !== 'object') throw new LoginError('invalid');
  const comparison = checkEnum(cond.comparison, SEARCH_CONDITION_COMPARISONS);
  const base = [
    encU32(cond.attributeNameCrc),
    encBool(cond.requiredAttribute),
    encI8(comparison),
  ];
  if (comparison === 0) {
    base.push(encI32(cond.intMin), encI32(cond.intMax));
  } else if (comparison === 1) {
    // AuctionQueryHeadersMessage.h:147-148: floatMin/floatMax are IEEE-754 double (8B).
    base.push(encF64(cond.floatMin), encF64(cond.floatMax));
  } else {
    base.push(encText(cond.stringValue));
  }
  return concatBytes(base);
}

function readSearchCondition(r) {
  const attributeNameCrc = r.u32();
  const requiredAttribute = readBool(r);
  const comparison = checkProtocolEnum(readInt8(r), SEARCH_CONDITION_COMPARISONS);
  if (comparison === 0) {
    return {
      attributeNameCrc,
      requiredAttribute,
      comparison,
      intMin: r.int(),
      intMax: r.int(),
    };
  }
  if (comparison === 1) {
    return {
      attributeNameCrc,
      requiredAttribute,
      comparison,
      floatMin: readDouble(r),
      floatMax: readDouble(r),
    };
  }
  return {
    attributeNameCrc,
    requiredAttribute,
    comparison,
    stringValue: r.text(),
  };
}

export function encodeAuctionQueryHeadersMessage(msg) {
  const {
    locationSearchType,
    requestId,
    searchType,
    itemType,
    itemTypeExactMatch,
    itemTemplateId,
    textFilterAll = '',
    textFilterAny = '',
    priceFilterMin,
    priceFilterMax,
    priceFilterIncludesFee,
    advancedSearch = [],
    advancedSearchMatchAllAny = 0,
    container = '0',
    myVendorsOnly = false,
    queryOffset = 0,
  } = requireObject(msg);
  if (!Array.isArray(advancedSearch) || advancedSearch.length > 1024) {
    throw new LoginError('invalid');
  }
  const encodedList = new Array(advancedSearch.length);
  for (let i = 0; i < advancedSearch.length; i += 1) {
    if (!Object.hasOwn(advancedSearch, i)) throw new LoginError('invalid');
    encodedList[i] = encodeSearchCondition(advancedSearch[i]);
  }
  return buildMessage(
    'AuctionQueryHeadersMessage',
    17,
    encI32(checkEnum(locationSearchType, AUCTION_LOCATION_SEARCH)),
    encI32(requestId),
    encI32(checkEnum(searchType, AUCTION_SEARCH_TYPES)),
    encI32(itemType),
    encBool(itemTypeExactMatch),
    encI32(itemTemplateId),
    encWide(textFilterAll),
    encWide(textFilterAny),
    encI32(priceFilterMin),
    encI32(priceFilterMax),
    encBool(priceFilterIncludesFee),
    encU32(encodedList.length),
    ...encodedList,
    encI8(checkEnum(advancedSearchMatchAllAny, ADVANCED_SEARCH_MATCH)),
    encId(container),
    encBool(myVendorsOnly),
    encU16(queryOffset),
  );
}

export function parseAuctionQueryHeadersMessage(packet) {
  const { r, buf } = readHeader(packet, 'AuctionQueryHeadersMessage', 17);
  const locationSearchType = checkProtocolEnum(r.int(), AUCTION_LOCATION_SEARCH);
  const requestId = r.int();
  const searchType = checkProtocolEnum(r.int(), AUCTION_SEARCH_TYPES);
  const itemType = r.int();
  const itemTypeExactMatch = readBool(r);
  const itemTemplateId = r.int();
  const textFilterAll = r.wide();
  const textFilterAny = r.wide();
  const priceFilterMin = r.int();
  const priceFilterMax = r.int();
  const priceFilterIncludesFee = readBool(r);
  const advancedSearch = r.array(() => readSearchCondition(r));
  const advancedSearchMatchAllAny = checkProtocolEnum(readInt8(r), ADVANCED_SEARCH_MATCH);
  const container = r.id();
  const myVendorsOnly = readBool(r);
  const queryOffset = r.u16();
  return finish(r, buf, {
    type: 'AuctionQueryHeadersMessage',
    locationSearchType,
    requestId,
    searchType,
    itemType,
    itemTypeExactMatch,
    itemTemplateId,
    textFilterAll,
    textFilterAny,
    priceFilterMin,
    priceFilterMax,
    priceFilterIncludesFee,
    advancedSearch,
    advancedSearchMatchAllAny,
    container,
    myVendorsOnly,
    queryOffset,
  });
}

// --- 2. AuctionQueryMessage (memberCount = 4) ---

export function encodeAuctionQueryMessage(msg) {
  const { containerId, requestId, itemType } = requireObject(msg);
  return buildMessage(
    'AuctionQueryMessage',
    4,
    encId(containerId),
    encI32(requestId),
    encI32(itemType),
  );
}

export function parseAuctionQueryMessage(packet) {
  const { r, buf } = readHeader(packet, 'AuctionQueryMessage', 4);
  const containerId = r.id();
  const requestId = r.int();
  const itemType = r.int();
  return finish(r, buf, {
    type: 'AuctionQueryMessage',
    containerId,
    requestId,
    itemType,
  });
}

// --- 3. BidAuctionMessage (memberCount = 4) ---

export function encodeBidAuctionMessage(msg) {
  const { itemId, bid, maxProxyBid } = requireObject(msg);
  return buildMessage(
    'BidAuctionMessage',
    4,
    encId(itemId),
    encI32(bid),
    encI32(maxProxyBid),
  );
}

export function parseBidAuctionMessage(packet) {
  const { r, buf } = readHeader(packet, 'BidAuctionMessage', 4);
  const itemId = r.id();
  const bid = r.int();
  const maxProxyBid = r.int();
  return finish(r, buf, {
    type: 'BidAuctionMessage',
    itemId,
    bid,
    maxProxyBid,
  });
}

// --- 4. AcceptAuctionMessage (memberCount = 2) ---

export function encodeAcceptAuctionMessage(msg) {
  const { itemId } = requireObject(msg);
  return buildMessage('AcceptAuctionMessage', 2, encId(itemId));
}

export function parseAcceptAuctionMessage(packet) {
  const { r, buf } = readHeader(packet, 'AcceptAuctionMessage', 2);
  const itemId = r.id();
  return finish(r, buf, { type: 'AcceptAuctionMessage', itemId });
}

// --- 5. CancelLiveAuctionMessage (memberCount = 2) ---

export function encodeCancelLiveAuctionMessage(msg) {
  const { itemId } = requireObject(msg);
  return buildMessage('CancelLiveAuctionMessage', 2, encId(itemId));
}

export function parseCancelLiveAuctionMessage(packet) {
  const { r, buf } = readHeader(packet, 'CancelLiveAuctionMessage', 2);
  const itemId = r.id();
  return finish(r, buf, { type: 'CancelLiveAuctionMessage', itemId });
}

// --- 6. CreateAuctionMessage (memberCount = 8) ---

export function encodeCreateAuctionMessage(msg) {
  const {
    itemId,
    itemLocalizedName,
    containerId,
    minimumBid,
    auctionLength,
    userDescription = '',
    premium = false,
  } = requireObject(msg);
  return buildMessage(
    'CreateAuctionMessage',
    8,
    encId(itemId),
    encWide(itemLocalizedName),
    encId(containerId),
    encI32(minimumBid),
    encI32(auctionLength),
    encWide(userDescription),
    encBool(premium),
  );
}

export function parseCreateAuctionMessage(packet) {
  const { r, buf } = readHeader(packet, 'CreateAuctionMessage', 8);
  const itemId = r.id();
  const itemLocalizedName = r.wide();
  const containerId = r.id();
  const minimumBid = r.int();
  const auctionLength = r.int();
  const userDescription = r.wide();
  const premium = readBool(r);
  return finish(r, buf, {
    type: 'CreateAuctionMessage',
    itemId,
    itemLocalizedName,
    containerId,
    minimumBid,
    auctionLength,
    userDescription,
    premium,
  });
}

// --- 7. GetAuctionDetails (memberCount = 2) ---

export function encodeGetAuctionDetails(msg) {
  const { itemId } = requireObject(msg);
  return buildMessage('GetAuctionDetails', 2, encId(itemId));
}

export function parseGetAuctionDetails(packet) {
  const { r, buf } = readHeader(packet, 'GetAuctionDetails', 2);
  const itemId = r.id();
  return finish(r, buf, { type: 'GetAuctionDetails', itemId });
}

// --- 8. RetrieveAuctionItemMessage (memberCount = 3) ---

export function encodeRetrieveAuctionItemMessage(msg) {
  const { itemId, containerId } = requireObject(msg);
  return buildMessage(
    'RetrieveAuctionItemMessage',
    3,
    encId(itemId),
    encId(containerId),
  );
}

export function parseRetrieveAuctionItemMessage(packet) {
  const { r, buf } = readHeader(packet, 'RetrieveAuctionItemMessage', 3);
  const itemId = r.id();
  const containerId = r.id();
  return finish(r, buf, {
    type: 'RetrieveAuctionItemMessage',
    itemId,
    containerId,
  });
}

// --- 9. AddMapLocationMessage (memberCount = 8) ---

export function encodeAddMapLocationMessage(msg) {
  const {
    planetName,
    locationId,
    locationName,
    locationX,
    locationY,
    category,
    subCategory,
  } = requireObject(msg);
  return buildMessage(
    'AddMapLocationMessage',
    8,
    encText(planetName),
    encId(locationId),
    encWide(locationName),
    encF32(locationX),
    encF32(locationY),
    encU8(category),
    encU8(subCategory),
  );
}

export function parseAddMapLocationMessage(packet) {
  const { r, buf } = readHeader(packet, 'AddMapLocationMessage', 8);
  const planetName = r.text();
  const locationId = r.id();
  const locationName = r.wide();
  const locationX = r.float();
  const locationY = r.float();
  const category = r.byte();
  const subCategory = r.byte();
  return finish(r, buf, {
    type: 'AddMapLocationMessage',
    planetName,
    locationId,
    locationName,
    locationX,
    locationY,
    category,
    subCategory,
  });
}

// --- 10. GetMapLocationsMessage (memberCount = 5) ---

export function encodeGetMapLocationsMessage(msg) {
  const {
    planetName,
    cacheVersionStatic = 0,
    cacheVersionDynamic = 0,
    cacheVersionPersist = 0,
  } = requireObject(msg);
  return buildMessage(
    'GetMapLocationsMessage',
    5,
    encText(planetName),
    encI32(cacheVersionStatic),
    encI32(cacheVersionDynamic),
    encI32(cacheVersionPersist),
  );
}

export function parseGetMapLocationsMessage(packet) {
  const { r, buf } = readHeader(packet, 'GetMapLocationsMessage', 5);
  const planetName = r.text();
  const cacheVersionStatic = r.int();
  const cacheVersionDynamic = r.int();
  const cacheVersionPersist = r.int();
  return finish(r, buf, {
    type: 'GetMapLocationsMessage',
    planetName,
    cacheVersionStatic,
    cacheVersionDynamic,
    cacheVersionPersist,
  });
}

// --- 11. PlanetTravelPointListRequest (memberCount = 3) ---
// NOTE: PlanetTravelPointListRequest.cpp:25,38 comments out addVariable(m_sequenceId),
// so only m_networkId and m_planetName are serialized on the wire.

export function encodePlanetTravelPointListRequest(msg) {
  const { networkId, planetName } = requireObject(msg);
  return buildMessage(
    'PlanetTravelPointListRequest',
    3,
    encId(networkId),
    encText(planetName),
  );
}

export function parsePlanetTravelPointListRequest(packet) {
  const { r, buf } = readHeader(packet, 'PlanetTravelPointListRequest', 3);
  const networkId = r.id();
  const planetName = r.text();
  return finish(r, buf, {
    type: 'PlanetTravelPointListRequest',
    networkId,
    planetName,
  });
}

// --- 12. CancelTicketMessage (memberCount = 4) ---

export function encodeCancelTicketMessage(msg) {
  const { ticketId, comment = '', stationId = 0 } = requireObject(msg);
  return buildMessage(
    'CancelTicketMessage',
    4,
    encU32(ticketId),
    encWide(comment),
    encU32(stationId),
  );
}

export function parseCancelTicketMessage(packet) {
  const { r, buf } = readHeader(packet, 'CancelTicketMessage', 4);
  const ticketId = r.u32();
  const comment = r.wide();
  const stationId = r.u32();
  return finish(r, buf, {
    type: 'CancelTicketMessage',
    ticketId,
    comment,
    stationId,
  });
}

// --- 13. ConsentResponseMessage (memberCount = 4) ---

export function encodeConsentResponseMessage(msg) {
  const { networkId, id, response } = requireObject(msg);
  return buildMessage(
    'ConsentResponseMessage',
    4,
    encId(networkId),
    encI32(id),
    encBool(response),
  );
}

export function parseConsentResponseMessage(packet) {
  const { r, buf } = readHeader(packet, 'ConsentResponseMessage', 4);
  const networkId = r.id();
  const id = r.int();
  const response = readBool(r);
  return finish(r, buf, {
    type: 'ConsentResponseMessage',
    networkId,
    id,
    response,
  });
}

// --- 14. DeleteCharacterMessage (memberCount = 3) ---

export function encodeDeleteCharacterMessage(msg) {
  const { clusterId, characterId } = requireObject(msg);
  return buildMessage(
    'DeleteCharacterMessage',
    3,
    encU32(clusterId),
    encId(characterId),
  );
}

export function parseDeleteCharacterMessage(packet) {
  const { r, buf } = readHeader(packet, 'DeleteCharacterMessage', 3);
  const clusterId = r.u32();
  const characterId = r.id();
  return finish(r, buf, {
    type: 'DeleteCharacterMessage',
    clusterId,
    characterId,
  });
}

// --- 15. ClientCreateCharacter (memberCount = 14) ---
// NOTE: Wire addVariable order in ClientCentralMessages.cpp:164-176 differs
// substantially from constructor parameter order.

export function encodeClientCreateCharacter(msg) {
  const {
    appearanceData = '',
    characterName,
    templateName,
    startingLocation,
    hairTemplateName = '',
    hairAppearanceData = '',
    profession,
    jedi = false,
    scaleFactor = 1.0,
    biography = '',
    useNewbieTutorial = false,
    skillTemplate = '',
    workingSkill = '',
  } = requireObject(msg);
  return buildMessage(
    'ClientCreateCharacter',
    14,
    encText(appearanceData),
    encWide(characterName),
    encText(templateName),
    encText(startingLocation),
    encText(hairTemplateName),
    encText(hairAppearanceData),
    encText(profession),
    encBool(jedi),
    encF32(scaleFactor),
    encWide(biography),
    encBool(useNewbieTutorial),
    encText(skillTemplate),
    encText(workingSkill),
  );
}

export function parseClientCreateCharacter(packet) {
  const { r, buf } = readHeader(packet, 'ClientCreateCharacter', 14);
  const appearanceData = r.text();
  const characterName = r.wide();
  const templateName = r.text();
  const startingLocation = r.text();
  const hairTemplateName = r.text();
  const hairAppearanceData = r.text();
  const profession = r.text();
  const jedi = readBool(r);
  const scaleFactor = r.float();
  const biography = r.wide();
  const useNewbieTutorial = readBool(r);
  const skillTemplate = r.text();
  const workingSkill = r.text();
  return finish(r, buf, {
    type: 'ClientCreateCharacter',
    appearanceData,
    characterName,
    templateName,
    startingLocation,
    hairTemplateName,
    hairAppearanceData,
    profession,
    jedi,
    scaleFactor,
    biography,
    useNewbieTutorial,
    skillTemplate,
    workingSkill,
  });
}

const PARSERS = {
  AuctionQueryHeadersMessage: parseAuctionQueryHeadersMessage,
  AuctionQueryMessage: parseAuctionQueryMessage,
  BidAuctionMessage: parseBidAuctionMessage,
  AcceptAuctionMessage: parseAcceptAuctionMessage,
  CancelLiveAuctionMessage: parseCancelLiveAuctionMessage,
  CreateAuctionMessage: parseCreateAuctionMessage,
  GetAuctionDetails: parseGetAuctionDetails,
  RetrieveAuctionItemMessage: parseRetrieveAuctionItemMessage,
  AddMapLocationMessage: parseAddMapLocationMessage,
  GetMapLocationsMessage: parseGetMapLocationsMessage,
  PlanetTravelPointListRequest: parsePlanetTravelPointListRequest,
  CancelTicketMessage: parseCancelTicketMessage,
  ConsentResponseMessage: parseConsentResponseMessage,
  DeleteCharacterMessage: parseDeleteCharacterMessage,
  ClientCreateCharacter: parseClientCreateCharacter,
};

// Dispatch a raw GameNetworkMessage packet to the matching request parser.
// Returns null for unrecognized opcodes; throws LoginError('protocol') on short
// headers or malformed payloads for known request opcodes.
export function parseClientRequestMessage(packet) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  r.u16();
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (!name || !Object.hasOwn(PARSERS, name)) return null;
  return PARSERS[name](buf);
}
