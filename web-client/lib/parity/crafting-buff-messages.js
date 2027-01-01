// Byte-accurate codecs for Tier 4-5 crafting, buff builder, commodities,
// customer service ticket, map location, and chat friend/ignore/mail messages.
//
// Strictly verified against native C++ sources under native/source/:
//   Controller messages (ObjControllerMessage payloads, GameControllerMessage.def):
//     - BuffBuilderStartMessage         CM_buffBuilderStart (604)
//       sharedNetworkMessages/src/shared/clientGameServer/BuffBuilderStartMessage.cpp/.h
//     - BuffBuilderChangeMessage        CM_buffBuilderChange (602, ALLOW_FROM_CLIENT)
//       sharedNetworkMessages/src/shared/clientGameServer/BuffBuilderChangeMessage.cpp/.h
//   GameNetworkMessage packets (little-endian AutoByteStream, operandCount includes opcode):
//     - CommoditiesItemTypeListRequest  GenericValueTypeMessage<std::string>
//       clientGame/src/shared/core/AuctionManagerClient.cpp:1536
//       sharedNetworkMessages/src/shared/common/GenericValueTypeMessage.h
//     - CommoditiesResourceTypeListRequest GenericValueTypeMessage<std::string>
//       clientGame/src/shared/core/AuctionManagerClient.cpp:1577
//       sharedNetworkMessages/src/shared/common/GenericValueTypeMessage.h
//     - CreateTicketMessage
//       sharedNetworkMessages/src/shared/customerService/CreateTicketMessage.cpp/.h
//     - CancelTicketResponseMessage
//       sharedNetworkMessages/src/shared/customerService/CancelTicketResponseMessage.cpp/.h
//     - AddMapLocationResponseMessage
//       sharedNetworkMessages/src/shared/clientGameServer/AddMapLocationResponseMessage.cpp/.h
//     - ConnectPlayerMessage
//       sharedNetworkMessages/src/shared/customerService/ConnectPlayerMessage.cpp/.h
//     - ConnectPlayerResponseMessage
//       sharedNetworkMessages/src/shared/customerService/ConnectPlayerResponseMessage.cpp/.h
//     - ChatDeletePersistentMessage
//       sharedNetworkMessages/src/shared/chat/ChatDeletePersistentMessage.cpp/.h
//     - ChatDeleteAllPersistentMessages
//       sharedNetworkMessages/src/shared/chat/ChatDeleteAllPersistentMessages.cpp/.h
//     - ChatAddFriend
//       sharedNetworkMessages/src/shared/chat/ChatAddFriend.cpp/.h
//     - ChatOnAddFriend
//       sharedNetworkMessages/src/shared/chat/ChatOnAddFriend.cpp/.h
//     - ChatRemoveFriend
//       sharedNetworkMessages/src/shared/chat/ChatRemoveFriend.cpp/.h
//     - ChatGetFriendsList
//       sharedNetworkMessages/src/shared/chat/ChatGetFriendsList.cpp/.h
//     - ChatGetIgnoreList
//       sharedNetworkMessages/src/shared/chat/ChatGetIgnoreList.cpp/.h
//   ChatAvatarId wire order (ChatAvatarIdArchive.cpp): gameCode, cluster, name.

import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU8,
  encU16LE,
  encU32LE,
  encI32LE,
  encI64LE,
  encF32LE,
  readU16LE,
  readU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const BUFF_BUILDER_CONTROLLER_IDS = Object.freeze({
  CM_buffBuilderChange: 602,
  CM_buffBuilderStart: 604,
});

export const BUFF_BUILDER_ORIGIN = Object.freeze({
  O_BUFFER: 0,
  O_RECIPIENT: 1,
  O_SERVER: 2,
  O_UNKNOWN: 3,
});

export const DEFAULT_CONTROLLER_FLAGS = 0x23; // SEND | RELIABLE | DEST_AUTH_SERVER
const MAX_BUFF_COMPONENTS = 1024;
const OBJ_CONTROLLER_OPCODE = opcode('ObjControllerMessage');

export const CRAFTING_BUFF_MESSAGE_NAMES = Object.freeze([
  'BuffBuilderStartMessage',
  'BuffBuilderChangeMessage',
  'CommoditiesItemTypeListRequest',
  'CommoditiesResourceTypeListRequest',
  'CreateTicketMessage',
  'CancelTicketResponseMessage',
  'AddMapLocationResponseMessage',
  'ConnectPlayerMessage',
  'ConnectPlayerResponseMessage',
  'ChatDeletePersistentMessage',
  'ChatDeleteAllPersistentMessages',
  'ChatAddFriend',
  'ChatOnAddFriend',
  'ChatRemoveFriend',
  'ChatGetFriendsList',
  'ChatGetIgnoreList',
]);

const GAME_MESSAGE_NAMES = CRAFTING_BUFF_MESSAGE_NAMES.slice(2);
const OPCODE_TO_NAME = new Map(GAME_MESSAGE_NAMES.map((name) => [opcode(name), name]));

// ---------------------------------------------------------------------
// Binary encode / decode helpers (strict bounds checking)

const cat = (...parts) => concatBytes(parts);

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalidMessage');
  }
  return msg;
}

function u8(value) {
  try {
    return encU8(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function u16(value) {
  try {
    return encU16LE(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function u32(value) {
  try {
    return encU32LE(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function i32(value) {
  try {
    return encI32LE(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function f32(value) {
  try {
    return encF32LE(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function boolByte(value) {
  if (typeof value !== 'boolean') throw new LoginError('invalidMessage');
  return u8(value ? 1 : 0);
}

function networkId(value) {
  if (typeof value === 'string' && !/^-?\d{1,20}$/.test(value)) {
    throw new LoginError('invalidMessage');
  }
  try {
    return encI64LE(value);
  } catch {
    throw new LoginError('invalidMessage');
  }
}

function encodeText(value) {
  if (typeof value !== 'string') throw new LoginError('invalidMessage');
  if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
    throw new LoginError('invalidMessage');
  }
  const bytes = writeUtf8(value);
  if (bytes.length < 65535) return cat(u16(bytes.length), bytes);
  return cat(u16(65535), u32(bytes.length), bytes);
}

function encodeWide(value) {
  if (typeof value !== 'string') throw new LoginError('invalidMessage');
  if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
    throw new LoginError('invalidMessage');
  }
  return cat(u32(value.length), writeUtf16LE(value));
}

function encodeAvatarId(avatar) {
  if (typeof avatar === 'string') {
    return cat(encodeText(''), encodeText(''), encodeText(avatar));
  }
  if (!avatar || typeof avatar !== 'object' || Array.isArray(avatar)) throw new LoginError('invalidMessage');
  return cat(
    encodeText(avatar.gameCode ?? ''),
    encodeText(avatar.cluster ?? ''),
    encodeText(avatar.name),
  );
}

function readBool(r) {
  const b = r.byte();
  if (b > 1) throw new LoginError('protocol');
  return b === 1;
}

function readAvatarId(r) {
  return {
    gameCode: r.text(),
    cluster: r.text(),
    name: r.text(),
  };
}

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function frameMessage(name, ...fields) {
  return cat(u16(fields.length + 1), u32(opcode(name)), ...fields);
}

function frameController(messageId, receiverId, payload, options = {}) {
  requireObject(options);
  const { flags = DEFAULT_CONTROLLER_FLAGS, value = 0 } = options;
  return cat(
    frameMessage('ObjControllerMessage', u32(flags), i32(messageId), networkId(receiverId), f32(value)),
    payload,
  );
}

function openGameMessage(packet, expectedName, expectedMembers) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const members = r.u16();
  const cmd = r.u32();
  if (cmd !== opcode(expectedName) || members !== expectedMembers) {
    throw new LoginError('protocol');
  }
  return { r, buf };
}

function assertComplete(r, buf) {
  if (r.pos !== buf.length) throw new LoginError('protocol');
}

function openControllerPayload(packet, expectedControllerId) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  if (buf.length >= 6 && readU32LE(buf, 2) === OBJ_CONTROLLER_OPCODE) {
    if (buf.length < 26) throw new LoginError('protocol');
    const members = readU16LE(buf, 0);
    if (members !== 5) throw new LoginError('protocol');
    r.u16();
    r.u32();
    const flags = r.u32();
    const messageId = r.int();
    const receiverId = r.id();
    const value = r.float();
    if (messageId !== expectedControllerId) throw new LoginError('protocol');
    return { r, buf, envelope: { flags, messageId, receiverId, value } };
  }
  return { r, buf, envelope: null };
}

// ---------------------------------------------------------------------
// 1. BuffBuilderStartMessage (CM_buffBuilderStart = 604)

export function encodeBuffBuilderStartMessage(msg) {
  const {
    bufferId,
    recipientId,
    receiverId = bufferId,
    flags = DEFAULT_CONTROLLER_FLAGS,
    value = 0,
  } = requireObject(msg);
  const payload = cat(networkId(bufferId), networkId(recipientId));
  return frameController(BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart, receiverId, payload, { flags, value });
}

export function parseBuffBuilderStartMessage(packet) {
  const { r, buf, envelope } = openControllerPayload(packet, BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart);
  const bufferId = r.id();
  const recipientId = r.id();
  assertComplete(r, buf);
  return {
    type: 'BuffBuilderStartMessage',
    controllerId: BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart,
    bufferId,
    recipientId,
    ...(envelope ? { envelope } : {}),
  };
}

// ---------------------------------------------------------------------
// 2. BuffBuilderChangeMessage (CM_buffBuilderChange = 602)

export function encodeBuffBuilderChangeMessage(msg) {
  const {
    bufferId,
    recipientId,
    startingTime = 0,
    bufferRequiredCredits = 0,
    accepted = false,
    origin = BUFF_BUILDER_ORIGIN.O_UNKNOWN,
    components = [],
    receiverId = bufferId,
    flags = DEFAULT_CONTROLLER_FLAGS,
    value = 0,
  } = requireObject(msg);
  if (!Array.isArray(components) || components.length > MAX_BUFF_COMPONENTS) {
    throw new LoginError('invalidMessage');
  }
  if (!Number.isInteger(origin) || origin < 0 || origin > 3) {
    throw new LoginError('invalidMessage');
  }
  const encodedComponents = new Array(components.length);
  for (let i = 0; i < components.length; i += 1) {
    if (!Object.hasOwn(components, i)) throw new LoginError('invalidMessage');
    const comp = components[i];
    if (!comp || typeof comp !== 'object' || Array.isArray(comp)) throw new LoginError('invalidMessage');
    encodedComponents[i] = cat(encodeText(comp.name), i32(comp.count), i32(comp.expertiseModifier ?? 0));
  }
  const payload = cat(
    networkId(bufferId),
    networkId(recipientId),
    i32(startingTime),
    i32(bufferRequiredCredits),
    boolByte(accepted),
    i32(origin),
    i32(components.length),
    ...encodedComponents,
  );
  return frameController(BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange, receiverId, payload, { flags, value });
}

export function parseBuffBuilderChangeMessage(packet) {
  const { r, buf, envelope } = openControllerPayload(packet, BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange);
  const bufferId = r.id();
  const recipientId = r.id();
  const startingTime = r.int();
  const bufferRequiredCredits = r.int();
  const accepted = readBool(r);
  const origin = r.int();
  if (origin < 0 || origin > 3) throw new LoginError('protocol');
  const count = r.int();
  if (count < 0 || count > MAX_BUFF_COMPONENTS) throw new LoginError('protocol');
  const components = [];
  for (let i = 0; i < count; i += 1) {
    components.push({
      name: r.text(),
      count: r.int(),
      expertiseModifier: r.int(),
    });
  }
  assertComplete(r, buf);
  return {
    type: 'BuffBuilderChangeMessage',
    controllerId: BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange,
    bufferId,
    recipientId,
    startingTime,
    bufferRequiredCredits,
    accepted,
    origin,
    components,
    ...(envelope ? { envelope } : {}),
  };
}

// ---------------------------------------------------------------------
// 3. CommoditiesItemTypeListRequest (GenericValueTypeMessage<std::string>)

export function encodeCommoditiesItemTypeListRequest(msg) {
  const { version = '' } = requireObject(msg);
  return frameMessage('CommoditiesItemTypeListRequest', encodeText(version));
}

export function parseCommoditiesItemTypeListRequest(packet) {
  const { r, buf } = openGameMessage(packet, 'CommoditiesItemTypeListRequest', 2);
  const version = r.text();
  assertComplete(r, buf);
  return { type: 'CommoditiesItemTypeListRequest', version };
}

// ---------------------------------------------------------------------
// 4. CommoditiesResourceTypeListRequest (GenericValueTypeMessage<std::string>)

export function encodeCommoditiesResourceTypeListRequest(msg) {
  const { version = '' } = requireObject(msg);
  return frameMessage('CommoditiesResourceTypeListRequest', encodeText(version));
}

export function parseCommoditiesResourceTypeListRequest(packet) {
  const { r, buf } = openGameMessage(packet, 'CommoditiesResourceTypeListRequest', 2);
  const version = r.text();
  assertComplete(r, buf);
  return { type: 'CommoditiesResourceTypeListRequest', version };
}

// ---------------------------------------------------------------------
// 5. CreateTicketMessage

export function encodeCreateTicketMessage(msg) {
  const {
    characterName,
    category,
    subCategory,
    details = '',
    hiddenDetails = '',
    harassingPlayerName = '',
    language = '',
    stationId = 0,
    isBug = false,
  } = requireObject(msg);
  return frameMessage(
    'CreateTicketMessage',
    encodeText(characterName),
    u32(category),
    u32(subCategory),
    encodeWide(details),
    encodeWide(hiddenDetails),
    encodeWide(harassingPlayerName),
    encodeText(language),
    u32(stationId),
    boolByte(isBug),
  );
}

export function parseCreateTicketMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'CreateTicketMessage', 10);
  const characterName = r.text();
  const category = r.u32();
  const subCategory = r.u32();
  const details = r.wide();
  const hiddenDetails = r.wide();
  const harassingPlayerName = r.wide();
  const language = r.text();
  const stationId = r.u32();
  const isBug = readBool(r);
  assertComplete(r, buf);
  return {
    type: 'CreateTicketMessage',
    characterName,
    category,
    subCategory,
    details,
    hiddenDetails,
    harassingPlayerName,
    language,
    stationId,
    isBug,
  };
}

// ---------------------------------------------------------------------
// 6. CancelTicketResponseMessage

export function encodeCancelTicketResponseMessage(msg) {
  const { result, ticketId } = requireObject(msg);
  return frameMessage('CancelTicketResponseMessage', i32(result), u32(ticketId));
}

export function parseCancelTicketResponseMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'CancelTicketResponseMessage', 3);
  const result = r.int();
  const ticketId = r.u32();
  assertComplete(r, buf);
  return { type: 'CancelTicketResponseMessage', result, ticketId };
}

// ---------------------------------------------------------------------
// 7. AddMapLocationResponseMessage

export function encodeAddMapLocationResponseMessage(msg) {
  const { locationId } = requireObject(msg);
  return frameMessage('AddMapLocationResponseMessage', networkId(locationId));
}

export function parseAddMapLocationResponseMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'AddMapLocationResponseMessage', 2);
  const locationId = r.id();
  assertComplete(r, buf);
  return { type: 'AddMapLocationResponseMessage', locationId };
}

// ---------------------------------------------------------------------
// 8. ConnectPlayerMessage

export function encodeConnectPlayerMessage(msg) {
  const { stationId = 0 } = requireObject(msg);
  return frameMessage('ConnectPlayerMessage', u32(stationId));
}

export function parseConnectPlayerMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'ConnectPlayerMessage', 2);
  const stationId = r.u32();
  assertComplete(r, buf);
  return { type: 'ConnectPlayerMessage', stationId };
}

// ---------------------------------------------------------------------
// 9. ConnectPlayerResponseMessage

export function encodeConnectPlayerResponseMessage(msg) {
  const { result } = requireObject(msg);
  return frameMessage('ConnectPlayerResponseMessage', i32(result));
}

export function parseConnectPlayerResponseMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'ConnectPlayerResponseMessage', 2);
  const result = r.int();
  assertComplete(r, buf);
  return { type: 'ConnectPlayerResponseMessage', result };
}

// ---------------------------------------------------------------------
// 10. ChatDeletePersistentMessage

export function encodeChatDeletePersistentMessage(msg) {
  const { messageId } = requireObject(msg);
  return frameMessage('ChatDeletePersistentMessage', u32(messageId));
}

export function parseChatDeletePersistentMessage(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatDeletePersistentMessage', 2);
  const messageId = r.u32();
  assertComplete(r, buf);
  return { type: 'ChatDeletePersistentMessage', messageId };
}

// ---------------------------------------------------------------------
// 11. ChatDeleteAllPersistentMessages

export function encodeChatDeleteAllPersistentMessages(msg) {
  const { sourceNetworkId, targetNetworkId } = requireObject(msg);
  return frameMessage('ChatDeleteAllPersistentMessages', networkId(sourceNetworkId), networkId(targetNetworkId));
}

export function parseChatDeleteAllPersistentMessages(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatDeleteAllPersistentMessages', 3);
  const sourceNetworkId = r.id();
  const targetNetworkId = r.id();
  assertComplete(r, buf);
  return { type: 'ChatDeleteAllPersistentMessages', sourceNetworkId, targetNetworkId };
}

// ---------------------------------------------------------------------
// 12. ChatAddFriend

export function encodeChatAddFriend(msg) {
  const { characterName, sequence } = requireObject(msg);
  return frameMessage('ChatAddFriend', encodeAvatarId(characterName), u32(sequence));
}

export function parseChatAddFriend(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatAddFriend', 3);
  const characterName = readAvatarId(r);
  const sequence = r.u32();
  assertComplete(r, buf);
  return { type: 'ChatAddFriend', characterName, sequence };
}

// ---------------------------------------------------------------------
// 13. ChatOnAddFriend

export function encodeChatOnAddFriend(msg) {
  const { result, sequence } = requireObject(msg);
  return frameMessage('ChatOnAddFriend', u32(result), u32(sequence));
}

export function parseChatOnAddFriend(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatOnAddFriend', 3);
  const result = r.u32();
  const sequence = r.u32();
  assertComplete(r, buf);
  return { type: 'ChatOnAddFriend', result, sequence };
}

// ---------------------------------------------------------------------
// 14. ChatRemoveFriend

export function encodeChatRemoveFriend(msg) {
  const { characterName } = requireObject(msg);
  return frameMessage('ChatRemoveFriend', encodeAvatarId(characterName));
}

export function parseChatRemoveFriend(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatRemoveFriend', 2);
  const characterName = readAvatarId(r);
  assertComplete(r, buf);
  return { type: 'ChatRemoveFriend', characterName };
}

// ---------------------------------------------------------------------
// 15. ChatGetFriendsList

export function encodeChatGetFriendsList(msg) {
  const { characterName } = requireObject(msg);
  return frameMessage('ChatGetFriendsList', encodeAvatarId(characterName));
}

export function parseChatGetFriendsList(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatGetFriendsList', 2);
  const characterName = readAvatarId(r);
  assertComplete(r, buf);
  return { type: 'ChatGetFriendsList', characterName };
}

// ---------------------------------------------------------------------
// 16. ChatGetIgnoreList

export function encodeChatGetIgnoreList(msg) {
  const { characterName } = requireObject(msg);
  return frameMessage('ChatGetIgnoreList', encodeAvatarId(characterName));
}

export function parseChatGetIgnoreList(packet) {
  const { r, buf } = openGameMessage(packet, 'ChatGetIgnoreList', 2);
  const characterName = readAvatarId(r);
  assertComplete(r, buf);
  return { type: 'ChatGetIgnoreList', characterName };
}

// ---------------------------------------------------------------------
// Unified dispatcher

const PARSERS = {
  CommoditiesItemTypeListRequest: parseCommoditiesItemTypeListRequest,
  CommoditiesResourceTypeListRequest: parseCommoditiesResourceTypeListRequest,
  CreateTicketMessage: parseCreateTicketMessage,
  CancelTicketResponseMessage: parseCancelTicketResponseMessage,
  AddMapLocationResponseMessage: parseAddMapLocationResponseMessage,
  ConnectPlayerMessage: parseConnectPlayerMessage,
  ConnectPlayerResponseMessage: parseConnectPlayerResponseMessage,
  ChatDeletePersistentMessage: parseChatDeletePersistentMessage,
  ChatDeleteAllPersistentMessages: parseChatDeleteAllPersistentMessages,
  ChatAddFriend: parseChatAddFriend,
  ChatOnAddFriend: parseChatOnAddFriend,
  ChatRemoveFriend: parseChatRemoveFriend,
  ChatGetFriendsList: parseChatGetFriendsList,
  ChatGetIgnoreList: parseChatGetIgnoreList,
};

/**
 * Decode any of the 14 GameNetworkMessage packets or the 2 BuffBuilder
 * ObjControllerMessage frames. Returns undefined for unrecognized opcodes
 * or controller message IDs; throws LoginError('protocol') on malformed
 * framing for a recognized message.
 */
export function parseCraftingBuffMessage(packet) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const cmd = readU32LE(buf, 2);
  if (cmd === OBJ_CONTROLLER_OPCODE) {
    if (buf.length < 26) throw new LoginError('protocol');
    const controllerId = readU32LE(buf, 10);
    if (controllerId === BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart) {
      return parseBuffBuilderStartMessage(buf);
    }
    if (controllerId === BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange) {
      return parseBuffBuilderChangeMessage(buf);
    }
    return undefined;
  }
  const name = OPCODE_TO_NAME.get(cmd);
  if (!name || !Object.hasOwn(PARSERS, name)) return undefined;
  return PARSERS[name](buf);
}
