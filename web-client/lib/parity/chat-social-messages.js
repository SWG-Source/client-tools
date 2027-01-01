// Chat invites, room placement, friend/ignore status, chat logs, and chat
// connection/status GameNetworkMessage codecs.
//
// Scope is intentionally disjoint from chat-room-messages.js, chat-voice-messages.js,
// and crafting-buff-messages.js.
//
// C++ references (relative to repository root):
//   - native/source/engine/shared/library/sharedNetworkMessages/src/shared/chat/
//       ChatAvatarId.{h,cpp}, ChatAvatarIdArchive.cpp
//       ChatInviteAvatarToRoom.{h,cpp}, ChatOnInviteToRoom.{h,cpp}
//       ChatInviteGroupMembersToRoom.{h,cpp}, ChatInviteGroupToRoom.{h,cpp}, ChatOnInviteGroupToRoom.{h,cpp}
//       ChatOnReceiveRoomInvitation.{h,cpp}, ChatOnSendRoomInvitation.{h,cpp}, ChatOnUninviteFromRoom.{h,cpp}
//       ChatPutAvatarInRoom.{h,cpp}, ChatRemoveAvatarFromRoom.{h,cpp}
//       ChatChangeFriendStatus.{h,cpp}, ChatOnChangeFriendStatus.{h,cpp}
//       ChatChangeIgnoreStatus.{h,cpp}, ChatOnChangeIgnoreStatus.{h,cpp}
//       ChatRequestLog.{h,cpp}, ChatOnRequestLog.{h,cpp}
//       ChatOnConnectAvatar.{h,cpp}, ChatServerStatus.{h,cpp}

import { LoginError, Reader, opcode } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU8,
  encU16LE,
  encU32LE,
  encI64LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CHAT_SOCIAL_MESSAGE_NAMES = Object.freeze([
  'ChatInviteAvatarToRoom',
  'ChatOnInviteToRoom',
  'ChatInviteGroupMembersToRoom',
  'ChatInviteGroupToRoom',
  'ChatOnInviteGroupToRoom',
  'ChatOnReceiveRoomInvitation',
  'ChatOnSendRoomInvitation',
  'ChatOnUninviteFromRoom',
  'ChatPutAvatarInRoom',
  'ChatRemoveAvatarFromRoom',
  'ChatChangeFriendStatus',
  'ChatOnChangeFriendStatus',
  'ChatChangeIgnoreStatus',
  'ChatOnChangeIgnoreStatus',
  'ChatRequestLog',
  'ChatOnRequestLog',
  'ChatOnConnectAvatar',
  'ChatServerStatus',
]);

const MAX_LIST_LENGTH = 4096;
const MIN_ID_BYTES = 8;
const MIN_LOG_ENTRY_BYTES = 20; // 4 x uint32 wide lengths + int32 timestamp

const OPCODES = Object.freeze(
  Object.fromEntries(CHAT_SOCIAL_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

function protocolError() {
  return new LoginError('protocol');
}

function invalidError() {
  return new LoginError('invalidMessage');
}

function requireObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidError();
  return input;
}

// --- Encoding helpers ---

const cat = (...parts) => concatBytes(parts);
const encU16 = (n) => encU16LE(n >>> 0);
const encU32 = (n) => encU32LE(n >>> 0);
const encId = (value) => {
  if (typeof value === 'string' && !/^-?\d{1,20}$/.test(value)) {
    throw invalidError();
  }
  try {
    return encI64LE(value);
  } catch {
    throw invalidError();
  }
};

function assertU32(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw invalidError();
  return value >>> 0;
}

function assertBool(value) {
  if (typeof value !== 'boolean') throw invalidError();
  return value;
}

function assertString(value) {
  if (typeof value !== 'string') throw invalidError();
  return value;
}

function encBool(value) {
  return encU8(assertBool(value) ? 1 : 0);
}

function encText(value) {
  const s = assertString(value);
  if (typeof s.isWellFormed === 'function' && !s.isWellFormed()) throw invalidError();
  const bytes = writeUtf8(s);
  return bytes.length < 65535
    ? cat(encU16(bytes.length), bytes)
    : cat(encU16(65535), encU32(bytes.length), bytes);
}

function encWide(value) {
  const s = assertString(value);
  if (typeof s.isWellFormed === 'function' && !s.isWellFormed()) throw invalidError();
  return cat(encU32(s.length), writeUtf16LE(s));
}

function encAvatarId(avatar) {
  if (!avatar || typeof avatar !== 'object' || Array.isArray(avatar)) throw invalidError();
  return cat(encText(avatar.gameCode ?? ''), encText(avatar.cluster ?? ''), encText(avatar.name));
}

function encAutoArray(items, encodeItem) {
  if (!Array.isArray(items) || items.length > MAX_LIST_LENGTH) throw invalidError();
  const encoded = new Array(items.length);
  for (let i = 0; i < items.length; i += 1) {
    if (!Object.hasOwn(items, i)) throw invalidError();
    encoded[i] = encodeItem(items[i]);
  }
  return cat(encU32(items.length), ...encoded);
}

function encMessage(name, ...fields) {
  return cat(encU16(fields.length + 1), encU32(OPCODES[name]), ...fields);
}

// --- Decoding helpers ---

function createReader(packet) {
  try {
    return new Reader(asBytes(packet));
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const r = createReader(packet);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (cmd !== OPCODES[expectedName] || memberCount !== expectedMembers) {
    throw protocolError();
  }
  return r;
}

function assertEnd(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBool(r) {
  const b = r.byte();
  if (b !== 0 && b !== 1) throw protocolError();
  return b === 1;
}

// ChatAvatarIdArchive.cpp:17-22: gameCode, cluster, name.
function readAvatarId(r) {
  return {
    gameCode: r.text(),
    cluster: r.text(),
    name: r.text(),
  };
}

function readAutoArray(r, minItemBytes, readItem) {
  const count = r.u32();
  if (count > MAX_LIST_LENGTH || count * minItemBytes > remaining(r)) {
    throw protocolError();
  }
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) out[i] = readItem(r);
  return out;
}

// ChatOnRequestLog.cpp:44-51 & ChatOnRequestLog.h:38-42.
function readLogEntry(r) {
  return {
    from: r.wide(),
    to: r.wide(),
    channel: r.wide(),
    message: r.wide(),
    time: r.int(),
  };
}

// --- 1. ChatInviteAvatarToRoom / ChatOnInviteToRoom ---

// ChatInviteAvatarToRoom.cpp:13-32: avatarId, roomName.
export function parseChatInviteAvatarToRoom(packet) {
  const r = readHeader(packet, 'ChatInviteAvatarToRoom', 3);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  assertEnd(r);
  return { type: 'ChatInviteAvatarToRoom', avatarId, roomName };
}

export function encodeChatInviteAvatarToRoom(input) {
  const { avatarId, roomName } = requireObject(input);
  return encMessage('ChatInviteAvatarToRoom', encAvatarId(avatarId), encText(roomName));
}

// ChatOnInviteToRoom.cpp:13-40: roomName, invitor, invitee, result.
export function parseChatOnInviteToRoom(packet) {
  const r = readHeader(packet, 'ChatOnInviteToRoom', 5);
  const roomName = r.text();
  const invitor = readAvatarId(r);
  const invitee = readAvatarId(r);
  const result = r.u32();
  assertEnd(r);
  return { type: 'ChatOnInviteToRoom', roomName, invitor, invitee, result };
}

// --- 2. ChatInviteGroupMembersToRoom / ChatInviteGroupToRoom / ChatOnInviteGroupToRoom ---

// ChatInviteGroupMembersToRoom.cpp:13-42: invitorNetworkId, groupLeaderId, roomName, invitedMembers[].
export function parseChatInviteGroupMembersToRoom(packet) {
  const r = readHeader(packet, 'ChatInviteGroupMembersToRoom', 5);
  const invitorNetworkId = r.id();
  const groupLeaderId = readAvatarId(r);
  const roomName = r.text();
  const invitedMembers = readAutoArray(r, MIN_ID_BYTES, (reader) => reader.id());
  assertEnd(r);
  return {
    type: 'ChatInviteGroupMembersToRoom',
    invitorNetworkId,
    groupLeaderId,
    roomName,
    invitedMembers,
  };
}

export function encodeChatInviteGroupMembersToRoom(input) {
  const {
    invitorNetworkId,
    groupLeaderId,
    roomName,
    invitedMembers,
  } = requireObject(input);
  return encMessage(
    'ChatInviteGroupMembersToRoom',
    encId(invitorNetworkId),
    encAvatarId(groupLeaderId),
    encText(roomName),
    encAutoArray(invitedMembers, encId),
  );
}

// ChatInviteGroupToRoom.cpp:13-32: avatarId, roomName.
export function parseChatInviteGroupToRoom(packet) {
  const r = readHeader(packet, 'ChatInviteGroupToRoom', 3);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  assertEnd(r);
  return { type: 'ChatInviteGroupToRoom', avatarId, roomName };
}

export function encodeChatInviteGroupToRoom(input) {
  const { avatarId, roomName } = requireObject(input);
  return encMessage('ChatInviteGroupToRoom', encAvatarId(avatarId), encText(roomName));
}

// ChatOnInviteGroupToRoom.cpp:13-40: roomName, invitor, invitee, result.
export function parseChatOnInviteGroupToRoom(packet) {
  const r = readHeader(packet, 'ChatOnInviteGroupToRoom', 5);
  const roomName = r.text();
  const invitor = readAvatarId(r);
  const invitee = readAvatarId(r);
  const result = r.u32();
  assertEnd(r);
  return { type: 'ChatOnInviteGroupToRoom', roomName, invitor, invitee, result };
}

// --- 3. ChatOnReceiveRoomInvitation / ChatOnSendRoomInvitation / ChatOnUninviteFromRoom ---

// ChatOnReceiveRoomInvitation.cpp:14-33: invitorAvatar, roomName.
export function parseChatOnReceiveRoomInvitation(packet) {
  const r = readHeader(packet, 'ChatOnReceiveRoomInvitation', 3);
  const invitorAvatar = readAvatarId(r);
  const roomName = r.text();
  assertEnd(r);
  return { type: 'ChatOnReceiveRoomInvitation', invitorAvatar, roomName };
}

// ChatOnSendRoomInvitation.cpp:12-31: result, sequence.
export function parseChatOnSendRoomInvitation(packet) {
  const r = readHeader(packet, 'ChatOnSendRoomInvitation', 3);
  const result = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return { type: 'ChatOnSendRoomInvitation', result, sequence };
}

// ChatOnUninviteFromRoom.cpp:13-44: roomName, invitor, invitee, result, sequence.
export function parseChatOnUninviteFromRoom(packet) {
  const r = readHeader(packet, 'ChatOnUninviteFromRoom', 6);
  const roomName = r.text();
  const invitor = readAvatarId(r);
  const invitee = readAvatarId(r);
  const result = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return { type: 'ChatOnUninviteFromRoom', roomName, invitor, invitee, result, sequence };
}

// --- 4. ChatPutAvatarInRoom / ChatRemoveAvatarFromRoom ---

// ChatPutAvatarInRoom.cpp:12-39: avatarName (string), roomName, forceCreate (bool), createPrivate (bool).
export function parseChatPutAvatarInRoom(packet) {
  const r = readHeader(packet, 'ChatPutAvatarInRoom', 5);
  const avatarName = r.text();
  const roomName = r.text();
  const forceCreate = readBool(r);
  const createPrivate = readBool(r);
  assertEnd(r);
  return { type: 'ChatPutAvatarInRoom', avatarName, roomName, forceCreate, createPrivate };
}

export function encodeChatPutAvatarInRoom(input) {
  const {
    avatarName,
    roomName,
    forceCreate = false,
    createPrivate = false,
  } = requireObject(input);
  return encMessage(
    'ChatPutAvatarInRoom',
    encText(avatarName),
    encText(roomName),
    encBool(forceCreate),
    encBool(createPrivate),
  );
}

// ChatRemoveAvatarFromRoom.cpp:14-33: avatarId, roomName.
export function parseChatRemoveAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatRemoveAvatarFromRoom', 3);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  assertEnd(r);
  return { type: 'ChatRemoveAvatarFromRoom', avatarId, roomName };
}

export function encodeChatRemoveAvatarFromRoom(input) {
  const { avatarId, roomName } = requireObject(input);
  return encMessage('ChatRemoveAvatarFromRoom', encAvatarId(avatarId), encText(roomName));
}

// --- 5. ChatChangeFriendStatus / ChatOnChangeFriendStatus ---

// ChatChangeFriendStatus.cpp:12-39: characterName, friendName, sequence, add.
export function parseChatChangeFriendStatus(packet) {
  const r = readHeader(packet, 'ChatChangeFriendStatus', 5);
  const characterName = readAvatarId(r);
  const friendName = readAvatarId(r);
  const sequence = r.u32();
  const add = readBool(r);
  assertEnd(r);
  return { type: 'ChatChangeFriendStatus', characterName, friendName, sequence, add };
}

export function encodeChatChangeFriendStatus(input) {
  const { characterName, friendName, sequence, add } = requireObject(input);
  return encMessage(
    'ChatChangeFriendStatus',
    encAvatarId(characterName),
    encAvatarId(friendName),
    encU32(assertU32(sequence)),
    encBool(add),
  );
}

// ChatOnChangeFriendStatus.cpp:12-43: character (NetworkId), friendName, sequence, add, resultCode.
export function parseChatOnChangeFriendStatus(packet) {
  const r = readHeader(packet, 'ChatOnChangeFriendStatus', 6);
  const character = r.id();
  const friendName = readAvatarId(r);
  const sequence = r.u32();
  const add = readBool(r);
  const resultCode = r.u32();
  assertEnd(r);
  return { type: 'ChatOnChangeFriendStatus', character, friendName, sequence, add, resultCode };
}

// --- 6. ChatChangeIgnoreStatus / ChatOnChangeIgnoreStatus ---

// ChatChangeIgnoreStatus.cpp:12-39: characterName, friendName, sequence, ignore.
export function parseChatChangeIgnoreStatus(packet) {
  const r = readHeader(packet, 'ChatChangeIgnoreStatus', 5);
  const characterName = readAvatarId(r);
  const friendName = readAvatarId(r);
  const sequence = r.u32();
  const ignore = readBool(r);
  assertEnd(r);
  return { type: 'ChatChangeIgnoreStatus', characterName, friendName, sequence, ignore };
}

export function encodeChatChangeIgnoreStatus(input) {
  const { characterName, friendName, sequence, ignore } = requireObject(input);
  return encMessage(
    'ChatChangeIgnoreStatus',
    encAvatarId(characterName),
    encAvatarId(friendName),
    encU32(assertU32(sequence)),
    encBool(ignore),
  );
}

// ChatOnChangeIgnoreStatus.cpp:12-43: character (NetworkId), ignoreName, sequence, ignore, resultCode.
export function parseChatOnChangeIgnoreStatus(packet) {
  const r = readHeader(packet, 'ChatOnChangeIgnoreStatus', 6);
  const character = r.id();
  const ignoreName = readAvatarId(r);
  const sequence = r.u32();
  const ignore = readBool(r);
  const resultCode = r.u32();
  assertEnd(r);
  return { type: 'ChatOnChangeIgnoreStatus', character, ignoreName, sequence, ignore, resultCode };
}

// --- 7. ChatRequestLog / ChatOnRequestLog ---

// ChatRequestLog.cpp:12-31: player (wide), sequence.
export function parseChatRequestLog(packet) {
  const r = readHeader(packet, 'ChatRequestLog', 3);
  const player = r.wide();
  const sequence = r.u32();
  assertEnd(r);
  return { type: 'ChatRequestLog', player, sequence };
}

export function encodeChatRequestLog(input) {
  const { player, sequence } = requireObject(input);
  return encMessage('ChatRequestLog', encWide(player), encU32(assertU32(sequence)));
}

// ChatOnRequestLog.cpp:12-32: logEntries (AutoArray<ChatLogEntry>), sequence.
export function parseChatOnRequestLog(packet) {
  const r = readHeader(packet, 'ChatOnRequestLog', 3);
  const logEntries = readAutoArray(r, MIN_LOG_ENTRY_BYTES, readLogEntry);
  const sequence = r.u32();
  assertEnd(r);
  return { type: 'ChatOnRequestLog', logEntries, sequence };
}

// --- 8. ChatOnConnectAvatar / ChatServerStatus ---

// ChatOnConnectAvatar.cpp:11-22: 0 variables (memberCount = 1).
export function parseChatOnConnectAvatar(packet) {
  const r = readHeader(packet, 'ChatOnConnectAvatar', 1);
  assertEnd(r);
  return { type: 'ChatOnConnectAvatar' };
}

// ChatServerStatus.cpp:12-27: status (bool).
export function parseChatServerStatus(packet) {
  const r = readHeader(packet, 'ChatServerStatus', 2);
  const status = readBool(r);
  assertEnd(r);
  return { type: 'ChatServerStatus', status };
}

const PARSERS_BY_OPCODE = new Map([
  [OPCODES.ChatInviteAvatarToRoom, parseChatInviteAvatarToRoom],
  [OPCODES.ChatOnInviteToRoom, parseChatOnInviteToRoom],
  [OPCODES.ChatInviteGroupMembersToRoom, parseChatInviteGroupMembersToRoom],
  [OPCODES.ChatInviteGroupToRoom, parseChatInviteGroupToRoom],
  [OPCODES.ChatOnInviteGroupToRoom, parseChatOnInviteGroupToRoom],
  [OPCODES.ChatOnReceiveRoomInvitation, parseChatOnReceiveRoomInvitation],
  [OPCODES.ChatOnSendRoomInvitation, parseChatOnSendRoomInvitation],
  [OPCODES.ChatOnUninviteFromRoom, parseChatOnUninviteFromRoom],
  [OPCODES.ChatPutAvatarInRoom, parseChatPutAvatarInRoom],
  [OPCODES.ChatRemoveAvatarFromRoom, parseChatRemoveAvatarFromRoom],
  [OPCODES.ChatChangeFriendStatus, parseChatChangeFriendStatus],
  [OPCODES.ChatOnChangeFriendStatus, parseChatOnChangeFriendStatus],
  [OPCODES.ChatChangeIgnoreStatus, parseChatChangeIgnoreStatus],
  [OPCODES.ChatOnChangeIgnoreStatus, parseChatOnChangeIgnoreStatus],
  [OPCODES.ChatRequestLog, parseChatRequestLog],
  [OPCODES.ChatOnRequestLog, parseChatOnRequestLog],
  [OPCODES.ChatOnConnectAvatar, parseChatOnConnectAvatar],
  [OPCODES.ChatServerStatus, parseChatServerStatus],
]);

export function parseChatSocialMessage(packet) {
  const r = createReader(packet);
  r.u16(); // memberCount checked by concrete parser
  const cmd = r.u32();
  const parser = PARSERS_BY_OPCODE.get(cmd);
  if (!parser) return null;
  return parser(r.packet);
}
