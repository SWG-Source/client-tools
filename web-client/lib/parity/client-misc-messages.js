// Further SWG client-facing GameNetworkMessage codecs.
// Browser/Node-safe ESM; follows little-endian GameNetworkMessage framing:
//   u16 memberCount (1 + number of AutoByteStream variables)
//   u32 opcode(messageName) (non-reflected CRC32 via login.js opcode())
//   ...fields in exact Archive::put/get (AutoByteStream::addVariable) order.
//
// C++ references (under native/source/engine/shared/library/sharedNetworkMessages/src/shared/):
//   clientGameServer/HeartBeat.{h,cpp}                       (memberCount=1)
//   clientGameServer/ExpertiseRequestMessage.{h,cpp}         (memberCount=3)
//   clientGameServer/StomachRequestMessage.{h,cpp}           (memberCount=1)
//   customerService/RequestCategoriesMessage.{h,cpp}         (memberCount=2)
//   customerService/SearchKnowledgeBaseMessage.{h,cpp}       (memberCount=3)
//   customerService/GetArticleMessage.{h,cpp}                (memberCount=3)
//   customerService/VerifyPlayerNameMessage.{h,cpp}          (memberCount=3)
//   clientGameServer/CreateClientPathMessage.{h,cpp}         (memberCount=2)
//   clientGameServer/DestroyClientPathMessage.{h,cpp}        (memberCount=1)
//   clientGameServer/PlayMusicMessage.{h,cpp}                (memberCount=5)
//   clientGameServer/PlayCutSceneMessage.{h,cpp}             (memberCount=2)
//   clientGameServer/OpenHolocronToPageMessage.{h,cpp}       (memberCount=2)
//   clientGameServer/CloseHolocronMessage.{h,cpp}            (memberCount=1)
//   clientGameServer/ClientOpenContainerMessage.{h,cpp}      (memberCount=3)
//   clientGameServer/SlowDownEffectMessage.{h,cpp}           (memberCount=7; unsigned long is 4B wire)
//   clientGameServer/UpdateCellPermissionMessage.{h,cpp}     (memberCount=3; allowed before target)
//   clientGameServer/EnterTicketPurchaseModeMessage.{h,cpp}  (memberCount=4)
//   clientGameServer/NewbieTutorialRequest.{h,cpp}           (memberCount=2)

import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CLIENT_MISC_MESSAGE_NAMES = Object.freeze([
  'HeartBeat',
  'ExpertiseRequestMessage',
  'StomachRequestMessage',
  'RequestCategoriesMessage',
  'SearchKnowledgeBaseMessage',
  'GetArticleMessage',
  'VerifyPlayerNameMessage',
  'CreateClientPathMessage',
  'DestroyClientPathMessage',
  'PlayMusicMessage',
  'PlayCutSceneMessage',
  'OpenHolocronToPageMessage',
  'CloseHolocronMessage',
  'ClientOpenContainerMessage',
  'SlowDownEffectMessage',
  'UpdateCellPermissionMessage',
  'EnterTicketPurchaseModeMessage',
  'NewbieTutorialRequest',
]);

export const CLIENT_MISC_OPCODES = Object.freeze(
  Object.fromEntries(CLIENT_MISC_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  CLIENT_MISC_MESSAGE_NAMES.map((name) => [CLIENT_MISC_OPCODES[name], name]),
);

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

// --- Low-level helpers ---

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalid');
  }
  return msg;
}

function readHeader(packet, expectedName, expectedMembers) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const members = r.u16();
  const cmd = r.u32();
  if (!Object.hasOwn(CLIENT_MISC_OPCODES, expectedName) || members !== expectedMembers || cmd !== CLIENT_MISC_OPCODES[expectedName]) {
    throw new LoginError('protocol');
  }
  return { r, buf };
}

function readArray(r, minItemBytes, readItem) {
  const length = r.u32();
  if (length > 1024 || length > Math.floor((r.packet.length - r.pos) / minItemBytes)) {
    throw new LoginError('protocol');
  }
  return Array.from({ length }, readItem);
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

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function buildMessage(name, memberCount, ...parts) {
  if (!Object.hasOwn(CLIENT_MISC_OPCODES, name)) throw new LoginError('invalid');
  return concatBytes([
    encU16LE(memberCount),
    encU32LE(CLIENT_MISC_OPCODES[name]),
    ...parts,
  ]);
}

function encU16(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new LoginError('invalid');
  return encU16LE(n);
}

function encU32(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new LoginError('invalid');
  return encU32LE(n);
}

function encBool(v) {
  if (typeof v !== 'boolean') throw new LoginError('invalid');
  return encU8(v ? 1 : 0);
}

function encId(value) {
  let big;
  if (typeof value === 'bigint') {
    big = value;
  } else if (typeof value === 'string' && /^(?:0|-?[1-9]\d{0,18})$/.test(value)) {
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
  if (typeof s !== 'string' || !s.isWellFormed()) throw new LoginError('invalid');
  const raw = writeUtf8(s);
  if (raw.length < 0xffff) return concatBytes([encU16(raw.length), raw]);
  return concatBytes([encU16(0xffff), encU32(raw.length), raw]);
}

function encWide(s) {
  if (typeof s !== 'string' || !s.isWellFormed()) throw new LoginError('invalid');
  return concatBytes([encU32(s.length), writeUtf16LE(s)]);
}

// --- Client->Server messages (encode + parse) ---

// 1. HeartBeat (memberCount = 1, 6 bytes)
export function encodeHeartBeat() {
  return buildMessage('HeartBeat', 1);
}

export function parseHeartBeat(packet) {
  const { r, buf } = readHeader(packet, 'HeartBeat', 1);
  return finish(r, buf, { type: 'HeartBeat' });
}

// 2. ExpertiseRequestMessage (memberCount = 3)
export function encodeExpertiseRequestMessage(msg = {}) {
  const {
    addExpertisesList = [],
    clearAllExpertisesFirst = false,
  } = requireObject(msg);
  if (!Array.isArray(addExpertisesList) || addExpertisesList.length > 1024) {
    throw new LoginError('invalid');
  }
  return buildMessage(
    'ExpertiseRequestMessage',
    3,
    encU32(addExpertisesList.length),
    ...Array.from(addExpertisesList, encText),
    encBool(clearAllExpertisesFirst),
  );
}

export function parseExpertiseRequestMessage(packet) {
  const { r, buf } = readHeader(packet, 'ExpertiseRequestMessage', 3);
  const addExpertisesList = readArray(r, 2, () => r.text());
  const clearAllExpertisesFirst = readBool(r);
  return finish(r, buf, {
    type: 'ExpertiseRequestMessage',
    addExpertisesList,
    clearAllExpertisesFirst,
  });
}

// 3. StomachRequestMessage (memberCount = 1, 6 bytes)
export function encodeStomachRequestMessage() {
  return buildMessage('StomachRequestMessage', 1);
}

export function parseStomachRequestMessage(packet) {
  const { r, buf } = readHeader(packet, 'StomachRequestMessage', 1);
  return finish(r, buf, { type: 'StomachRequestMessage' });
}

// 4. RequestCategoriesMessage (memberCount = 2)
export function encodeRequestCategoriesMessage(msg = {}) {
  const { language = '' } = requireObject(msg);
  return buildMessage('RequestCategoriesMessage', 2, encText(language));
}

export function parseRequestCategoriesMessage(packet) {
  const { r, buf } = readHeader(packet, 'RequestCategoriesMessage', 2);
  const language = r.text();
  return finish(r, buf, { type: 'RequestCategoriesMessage', language });
}

// 5. SearchKnowledgeBaseMessage (memberCount = 3)
export function encodeSearchKnowledgeBaseMessage(msg = {}) {
  const { searchString = '', language = '' } = requireObject(msg);
  return buildMessage(
    'SearchKnowledgeBaseMessage',
    3,
    encWide(searchString),
    encText(language),
  );
}

export function parseSearchKnowledgeBaseMessage(packet) {
  const { r, buf } = readHeader(packet, 'SearchKnowledgeBaseMessage', 3);
  const searchString = r.wide();
  const language = r.text();
  return finish(r, buf, {
    type: 'SearchKnowledgeBaseMessage',
    searchString,
    language,
  });
}

// 6. GetArticleMessage (memberCount = 3)
export function encodeGetArticleMessage(msg = {}) {
  const { id = '', language = '' } = requireObject(msg);
  return buildMessage('GetArticleMessage', 3, encText(id), encText(language));
}

export function parseGetArticleMessage(packet) {
  const { r, buf } = readHeader(packet, 'GetArticleMessage', 3);
  const id = r.text();
  const language = r.text();
  return finish(r, buf, { type: 'GetArticleMessage', id, language });
}

// 7. VerifyPlayerNameMessage (memberCount = 3)
export function encodeVerifyPlayerNameMessage(msg = {}) {
  const { playerName, sourceNetworkId = '0' } = requireObject(msg);
  return buildMessage(
    'VerifyPlayerNameMessage',
    3,
    encWide(playerName),
    encId(sourceNetworkId),
  );
}

export function parseVerifyPlayerNameMessage(packet) {
  const { r, buf } = readHeader(packet, 'VerifyPlayerNameMessage', 3);
  const playerName = r.wide();
  const sourceNetworkId = r.id();
  return finish(r, buf, {
    type: 'VerifyPlayerNameMessage',
    playerName,
    sourceNetworkId,
  });
}

// --- Server->Client messages (parse) ---

// 8. CreateClientPathMessage (memberCount = 2)
export function parseCreateClientPathMessage(packet) {
  const { r, buf } = readHeader(packet, 'CreateClientPathMessage', 2);
  const pointList = readArray(r, 12, () => readVector(r));
  return finish(r, buf, { type: 'CreateClientPathMessage', pointList });
}

// 9. DestroyClientPathMessage (memberCount = 1, 6 bytes)
export function parseDestroyClientPathMessage(packet) {
  const { r, buf } = readHeader(packet, 'DestroyClientPathMessage', 1);
  return finish(r, buf, { type: 'DestroyClientPathMessage' });
}

// 10. PlayMusicMessage (memberCount = 5)
export function parsePlayMusicMessage(packet) {
  const { r, buf } = readHeader(packet, 'PlayMusicMessage', 5);
  const musicName = r.text();
  const sourceObjId = r.id();
  const playType = r.u32();
  const loop = readBool(r);
  return finish(r, buf, {
    type: 'PlayMusicMessage',
    musicName,
    sourceObjId,
    playType,
    loop,
  });
}

// 11. PlayCutSceneMessage (memberCount = 2)
export function parsePlayCutSceneMessage(packet) {
  const { r, buf } = readHeader(packet, 'PlayCutSceneMessage', 2);
  const cutSceneName = r.text();
  return finish(r, buf, { type: 'PlayCutSceneMessage', cutSceneName });
}

// 12. OpenHolocronToPageMessage (memberCount = 2)
export function parseOpenHolocronToPageMessage(packet) {
  const { r, buf } = readHeader(packet, 'OpenHolocronToPageMessage', 2);
  const page = r.text();
  return finish(r, buf, { type: 'OpenHolocronToPageMessage', page });
}

// 13. CloseHolocronMessage (memberCount = 1, 6 bytes)
export function parseCloseHolocronMessage(packet) {
  const { r, buf } = readHeader(packet, 'CloseHolocronMessage', 1);
  return finish(r, buf, { type: 'CloseHolocronMessage' });
}

// 14. ClientOpenContainerMessage (memberCount = 3)
export function parseClientOpenContainerMessage(packet) {
  const { r, buf } = readHeader(packet, 'ClientOpenContainerMessage', 3);
  const containerId = r.id();
  const slot = r.text();
  return finish(r, buf, { type: 'ClientOpenContainerMessage', containerId, slot });
}

// 15. SlowDownEffectMessage (memberCount = 7)
// Note: m_expireTime is unsigned long, serialized as 4-byte uint32 LE on the wire.
export function parseSlowDownEffectMessage(packet) {
  const { r, buf } = readHeader(packet, 'SlowDownEffectMessage', 7);
  const source = r.id();
  const target = r.id();
  const coneLength = r.float();
  const coneAngle = r.float();
  const slopeAngle = r.float();
  const expireTime = r.u32();
  return finish(r, buf, {
    type: 'SlowDownEffectMessage',
    source,
    target,
    coneLength,
    coneAngle,
    slopeAngle,
    expireTime,
  });
}

// 16. UpdateCellPermissionMessage (memberCount = 3)
// Note: UpdateCellPermissionMessage.cpp:19-20 adds m_allowed BEFORE m_target
// (reversed from constructor parameter order).
export function parseUpdateCellPermissionMessage(packet) {
  const { r, buf } = readHeader(packet, 'UpdateCellPermissionMessage', 3);
  const allowed = readBool(r);
  const target = r.id();
  return finish(r, buf, { type: 'UpdateCellPermissionMessage', allowed, target });
}

// 17. EnterTicketPurchaseModeMessage (memberCount = 4)
export function parseEnterTicketPurchaseModeMessage(packet) {
  const { r, buf } = readHeader(packet, 'EnterTicketPurchaseModeMessage', 4);
  const planetName = r.text();
  const travelPointName = r.text();
  const instantTravel = readBool(r);
  return finish(r, buf, {
    type: 'EnterTicketPurchaseModeMessage',
    planetName,
    travelPointName,
    instantTravel,
  });
}

// 18. NewbieTutorialRequest (memberCount = 2)
export function parseNewbieTutorialRequest(packet) {
  const { r, buf } = readHeader(packet, 'NewbieTutorialRequest', 2);
  const request = r.text();
  return finish(r, buf, { type: 'NewbieTutorialRequest', request });
}

const PARSERS = Object.freeze(Object.assign(Object.create(null), {
  HeartBeat: parseHeartBeat,
  ExpertiseRequestMessage: parseExpertiseRequestMessage,
  StomachRequestMessage: parseStomachRequestMessage,
  RequestCategoriesMessage: parseRequestCategoriesMessage,
  SearchKnowledgeBaseMessage: parseSearchKnowledgeBaseMessage,
  GetArticleMessage: parseGetArticleMessage,
  VerifyPlayerNameMessage: parseVerifyPlayerNameMessage,
  CreateClientPathMessage: parseCreateClientPathMessage,
  DestroyClientPathMessage: parseDestroyClientPathMessage,
  PlayMusicMessage: parsePlayMusicMessage,
  PlayCutSceneMessage: parsePlayCutSceneMessage,
  OpenHolocronToPageMessage: parseOpenHolocronToPageMessage,
  CloseHolocronMessage: parseCloseHolocronMessage,
  ClientOpenContainerMessage: parseClientOpenContainerMessage,
  SlowDownEffectMessage: parseSlowDownEffectMessage,
  UpdateCellPermissionMessage: parseUpdateCellPermissionMessage,
  EnterTicketPurchaseModeMessage: parseEnterTicketPurchaseModeMessage,
  NewbieTutorialRequest: parseNewbieTutorialRequest,
}));

// Dispatch a raw GameNetworkMessage packet to the matching parser.
// Returns null for unrecognized opcodes; throws LoginError('protocol') on short
// headers or malformed payloads for known opcodes.
export function parseClientMiscMessage(packet) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  r.u16();
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (!name || !Object.hasOwn(PARSERS, name)) return null;
  return PARSERS[name](buf);
}
