// Strict wire decoders, client encoders (VoiceChatInvite, VoiceChatKick), and
// pure ChatVoiceStateModel for SWG chat room/friend/ignore and voice chat
// messages. All layouts are little-endian Archive streams matching the C++
// GameNetworkMessage / AutoByteStream definitions under sharedNetworkMessages.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU16LE,
  encU32LE,
  encI64LE,
  readUtf8,
  readUtf16LE,
  writeUtf8,
} from './_bytes.js';

export const CHAT_VOICE_MESSAGE_NAMES = Object.freeze([
  'VCBroadcastMessage',
  'VoiceChatChannelInfo',
  'VoiceChatInvite',
  'VoiceChatKick',
  'VoiceChatOnGetAccount',
  'VoiceChatOnGetChannel',
  'VoiceChatStatus',
  'ChatRoomList',
  'ChatQueryRoomResults',
  'ChatOnCreateRoom',
  'ChatOnDestroyRoom',
  'ChatOnEnteredRoom',
  'ChatOnLeaveRoom',
  'ChatFriendsListUpdate',
  'ChatOnGetFriendsList',
  'ChatOnGetIgnoreList',
  'ChatOnChangeFriendStatus',
  'ChatOnChangeIgnoreStatus',
]);

export const CHAT_VOICE_OPCODES = Object.freeze(
  Object.fromEntries(CHAT_VOICE_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  CHAT_VOICE_MESSAGE_NAMES.map((name) => [CHAT_VOICE_OPCODES[name], name]),
);

// VoiceChatChannelInfo::ChannelInfoFlags (VoiceChatChannelInfo.h:35-43)
export const VOICE_CHANNEL_FLAGS = Object.freeze({
  CIF_None: 0x00,
  CIF_LeaveChannel: 0x01,
  CIF_AutoJoin: 0x02,
  CIF_ChannelDoesNotExist: 0x04,
  CIF_TargetModerator: 0x08,
  CIF_ForcedShortlist: 0x10,
});

// VoiceChatOnGetAccount::GetAccountResult (VoiceChatOnGetAccount.h:17-21)
export const VOICE_GET_ACCOUNT_RESULT = Object.freeze({
  GAR_SUCCESS: 0,
  GAR_FAILURE: 1,
});

// VoiceChatStatus::StatusCode (VoiceChatMiscMessages.h:402-408)
export const VOICE_STATUS_CODES = Object.freeze({
  SC_VoiceEnabled: 0,
  SC_VoiceStatusUnknown: 1,
  SC_VoiceServerDisabled: 2,
  SC_VoiceClientIsTrial: 3,
});

const VOICE_STATUS_NAMES = Object.freeze([
  'SC_VoiceEnabled',
  'SC_VoiceStatusUnknown',
  'SC_VoiceServerDisabled',
  'SC_VoiceClientIsTrial',
]);

const VOICE_ACCOUNT_RESULT_NAMES = Object.freeze([
  'GAR_SUCCESS',
  'GAR_FAILURE',
]);

// ChatRoomData.h:51-55
export const CHAT_ROOM_TYPE = Object.freeze({
  CHAT_ROOM_PUBLIC: 0,
  CHAT_ROOM_PRIVATE: 1,
});

// ChatEnum.h:4-59
export const CHAT_RESULT_SUCCESS = 0;

const MAX_ARRAY_ITEMS = 1024;
const MAX_ROOM_LIST_ITEMS = 1024;
const MIN_CHAT_AVATAR_BYTES = 6; // 3 * u16 string length
const MIN_CHAT_ROOM_BYTES = 4 + 4 + 1 + 2 + MIN_CHAT_AVATAR_BYTES * 2 + 4 + 4 + 4; // 35 bytes

function protocolError() {
  return new LoginError('protocol');
}

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (expectedName !== undefined) {
    if (name !== expectedName || memberCount !== expectedMembers) {
      throw protocolError();
    }
  }
  return { r, buf, memberCount, cmd, name };
}

function assertExactEnd(r, buf) {
  if (r.pos !== buf.length) throw protocolError();
}

function readBoundedString(r) {
  const n = r.u16();
  const len = n === 65535 ? r.u32() : n;
  if (len > r.packet.length - r.pos) throw protocolError();
  return readUtf8(r.take(len));
}

function readBoundedWide(r) {
  const chars = r.u32();
  const byteLen = chars * 2;
  if (byteLen > r.packet.length - r.pos) throw protocolError();
  return readUtf16LE(r.take(byteLen));
}

function readStrictBool(r) {
  const b = r.byte();
  if (b > 1) throw protocolError();
  return b === 1;
}

function readBoundedArrayU32(r, readItem, minItemBytes = 1, maxCount = MAX_ARRAY_ITEMS) {
  const count = r.u32();
  if (count > maxCount) throw protocolError();
  if (count * minItemBytes > r.packet.length - r.pos) throw protocolError();
  return Array.from({ length: count }, readItem);
}

function readBoundedArrayI32(r, readItem, minItemBytes = 1, maxCount = MAX_ARRAY_ITEMS) {
  const count = r.int();
  if (count < 0 || count > maxCount) throw protocolError();
  if (count * minItemBytes > r.packet.length - r.pos) throw protocolError();
  return Array.from({ length: count }, readItem);
}

// ChatAvatarIdArchive.cpp:17-22: gameCode, cluster, name
function readChatAvatarId(r) {
  const gameCode = readBoundedString(r);
  const cluster = readBoundedString(r);
  const name = readBoundedString(r);
  return { gameCode, cluster, name };
}

// ChatRoomDataArchive.cpp:19-46: id, roomType, moderated, path, owner, creator,
// title, moderators (signed i32 count), invitees (signed i32 count)
function readChatRoomData(r) {
  const id = r.u32();
  const roomType = r.u32();
  const moderated = readStrictBool(r);
  const path = readBoundedString(r);
  const owner = readChatAvatarId(r);
  const creator = readChatAvatarId(r);
  const title = readBoundedWide(r);
  const moderators = readBoundedArrayI32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  const invitees = readBoundedArrayI32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  return { id, roomType, moderated, path, owner, creator, title, moderators, invitees };
}

function cloneAvatar(a) {
  return { gameCode: a.gameCode, cluster: a.cluster, name: a.name };
}

function cloneAvatarList(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    if (!Object.hasOwn(list, i)) continue;
    if (isValidAvatar(list[i])) out.push(cloneAvatar(list[i]));
  }
  return out;
}

function cloneRoomData(room) {
  return {
    id: room.id,
    roomType: room.roomType,
    moderated: room.moderated,
    path: room.path,
    owner: cloneAvatar(room.owner),
    creator: cloneAvatar(room.creator),
    title: room.title,
    moderators: cloneAvatarList(room.moderators),
    invitees: cloneAvatarList(room.invitees),
  };
}

// Case-insensitive identity per ChatAvatarId::operator== (ChatAvatarId.cpp:70-75)
function avatarKey(avatar) {
  return JSON.stringify([
    avatar.gameCode.toLowerCase(),
    avatar.cluster.toLowerCase(),
    avatar.name.toLowerCase(),
  ]);
}

function writeString(chunks, value) {
  if (typeof value !== 'string') throw new LoginError('invalid');
  if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
    throw new LoginError('invalid');
  }
  const bytes = writeUtf8(value);
  if (bytes.length < 65535) {
    chunks.push(encU16LE(bytes.length));
  } else {
    chunks.push(encU16LE(65535), encU32LE(bytes.length));
  }
  chunks.push(bytes);
}

function requireObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new LoginError('invalid');
  return input;
}

function isValidAvatar(avatar) {
  return Boolean(
    avatar &&
    typeof avatar === 'object' &&
    typeof avatar.gameCode === 'string' &&
    typeof avatar.cluster === 'string' &&
    typeof avatar.name === 'string',
  );
}

function setBoundedMap(map, key, value, maxSize) {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    map.delete(map.keys().next().value);
  }
}

function writeNetworkId(chunks, value) {
  if (typeof value === 'string' && !/^-?\d{1,20}$/.test(value)) {
    throw new LoginError('invalid');
  }
  try {
    chunks.push(encI64LE(value));
  } catch {
    throw new LoginError('invalid');
  }
}

function writeHeader(name, memberCount) {
  return [encU16LE(memberCount), encU32LE(CHAT_VOICE_OPCODES[name])];
}

// Client-sent encoders matching VoiceChatMiscMessages.cpp:312-340, 370-394
export function encodeVoiceChatInvite(input) {
  const {
    requester,
    channelName,
    inviteeId,
    inviteeName = '',
    channelUri = '',
  } = requireObject(input);
  const chunks = writeHeader('VoiceChatInvite', 6);
  writeNetworkId(chunks, requester);
  writeString(chunks, channelName);
  writeNetworkId(chunks, inviteeId);
  writeString(chunks, inviteeName);
  writeString(chunks, channelUri);
  return concatBytes(chunks);
}

export function encodeVoiceChatKick(input) {
  const {
    requester,
    channelName,
    kickeeId,
    kickeeName = '',
  } = requireObject(input);
  const chunks = writeHeader('VoiceChatKick', 5);
  writeNetworkId(chunks, requester);
  writeString(chunks, channelName);
  writeNetworkId(chunks, kickeeId);
  writeString(chunks, kickeeName);
  return concatBytes(chunks);
}

// --- Voice decoders ---

function decodeVCBroadcastMessage(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const text = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VCBroadcastMessage',
    opcode: CHAT_VOICE_OPCODES.VCBroadcastMessage,
    text,
  };
}

function decodeVoiceChatChannelInfo(r, buf, memberCount) {
  if (memberCount !== 7) throw protocolError();
  const flags = r.u32();
  const channelName = readBoundedString(r);
  const displayName = readBoundedString(r);
  const channelUri = readBoundedString(r);
  const channelPassword = readBoundedString(r);
  const announceText = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatChannelInfo',
    opcode: CHAT_VOICE_OPCODES.VoiceChatChannelInfo,
    flags,
    channelName,
    displayName,
    channelUri,
    channelPassword,
    announceText,
    isLeaveChannelCommand: (flags & VOICE_CHANNEL_FLAGS.CIF_LeaveChannel) !== 0,
    isAutoJoin: (flags & VOICE_CHANNEL_FLAGS.CIF_AutoJoin) !== 0,
    channelExists: (flags & VOICE_CHANNEL_FLAGS.CIF_ChannelDoesNotExist) === 0,
    targetIsModerator: (flags & VOICE_CHANNEL_FLAGS.CIF_TargetModerator) !== 0,
    forcedShortlist: (flags & VOICE_CHANNEL_FLAGS.CIF_ForcedShortlist) !== 0,
  };
}

function decodeVoiceChatInvite(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const requester = r.id();
  const channelName = readBoundedString(r);
  const inviteeId = r.id();
  const inviteeName = readBoundedString(r);
  const channelUri = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatInvite',
    opcode: CHAT_VOICE_OPCODES.VoiceChatInvite,
    requester,
    channelName,
    inviteeId,
    inviteeName,
    channelUri,
  };
}

function decodeVoiceChatKick(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const requester = r.id();
  const channelName = readBoundedString(r);
  const kickeeId = r.id();
  const kickeeName = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatKick',
    opcode: CHAT_VOICE_OPCODES.VoiceChatKick,
    requester,
    channelName,
    kickeeId,
    kickeeName,
  };
}

function decodeVoiceChatOnGetAccount(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const result = r.u32();
  const loginName = readBoundedString(r);
  const password = readBoundedString(r);
  const connectionServerAddress = readBoundedString(r);
  assertExactEnd(r, buf);
  const resultName =
    result < VOICE_ACCOUNT_RESULT_NAMES.length
      ? VOICE_ACCOUNT_RESULT_NAMES[result]
      : 'Unknown';
  return {
    type: 'VoiceChatOnGetAccount',
    opcode: CHAT_VOICE_OPCODES.VoiceChatOnGetAccount,
    result,
    resultName,
    ok: result === VOICE_GET_ACCOUNT_RESULT.GAR_SUCCESS,
    loginName,
    password,
    connectionServerAddress,
  };
}

function decodeVoiceChatOnGetChannel(r, buf, memberCount) {
  if (memberCount !== 7) throw protocolError();
  const roomName = readBoundedString(r);
  const uri = readBoundedString(r);
  const password = readBoundedString(r);
  const isPublic = readStrictBool(r);
  const persistent = readStrictBool(r); // C++ member: m_persistant
  const success = readStrictBool(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatOnGetChannel',
    opcode: CHAT_VOICE_OPCODES.VoiceChatOnGetChannel,
    roomName,
    uri,
    password,
    isPublic,
    persistent,
    success,
  };
}

function decodeVoiceChatStatus(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const status = r.u32();
  assertExactEnd(r, buf);
  const statusName =
    status < VOICE_STATUS_NAMES.length ? VOICE_STATUS_NAMES[status] : 'Unknown';
  return {
    type: 'VoiceChatStatus',
    opcode: CHAT_VOICE_OPCODES.VoiceChatStatus,
    status,
    statusName,
  };
}

// --- Chat room / friend / ignore decoders ---

function decodeChatRoomList(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const rooms = readBoundedArrayU32(r, () => readChatRoomData(r), MIN_CHAT_ROOM_BYTES, MAX_ROOM_LIST_ITEMS);
  assertExactEnd(r, buf);
  return {
    type: 'ChatRoomList',
    opcode: CHAT_VOICE_OPCODES.ChatRoomList,
    rooms,
  };
}

function decodeChatQueryRoomResults(r, buf, memberCount) {
  if (memberCount !== 7) throw protocolError();
  const avatars = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  const invitees = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  const moderators = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  const banned = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  const sequence = r.u32();
  const roomData = readChatRoomData(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatQueryRoomResults',
    opcode: CHAT_VOICE_OPCODES.ChatQueryRoomResults,
    avatars,
    invitees,
    moderators,
    banned,
    sequence,
    roomData,
  };
}

function decodeChatOnCreateRoom(r, buf, memberCount) {
  if (memberCount !== 4) throw protocolError();
  const resultCode = r.u32();
  const roomData = readChatRoomData(r);
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnCreateRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnCreateRoom,
    resultCode,
    ok: resultCode === CHAT_RESULT_SUCCESS,
    roomData,
    sequence,
  };
}

function decodeChatOnDestroyRoom(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const destroyer = readChatAvatarId(r);
  const resultCode = r.u32();
  const roomId = r.u32();
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnDestroyRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnDestroyRoom,
    destroyer,
    resultCode,
    ok: resultCode === CHAT_RESULT_SUCCESS,
    roomId,
    sequence,
  };
}

function decodeChatOnEnteredRoom(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const characterName = readChatAvatarId(r);
  const result = r.u32();
  const roomId = r.u32();
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnEnteredRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnEnteredRoom,
    characterName,
    result,
    ok: result === CHAT_RESULT_SUCCESS,
    roomId,
    sequence,
  };
}

function decodeChatOnLeaveRoom(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const characterName = readChatAvatarId(r);
  const resultCode = r.u32();
  const roomId = r.u32();
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnLeaveRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnLeaveRoom,
    characterName,
    resultCode,
    ok: resultCode === CHAT_RESULT_SUCCESS,
    roomId,
    sequence,
  };
}

function decodeChatFriendsListUpdate(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const characterName = readChatAvatarId(r);
  const isOnline = readStrictBool(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatFriendsListUpdate',
    opcode: CHAT_VOICE_OPCODES.ChatFriendsListUpdate,
    characterName,
    isOnline,
  };
}

function decodeChatOnGetFriendsList(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const character = r.id();
  const friends = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnGetFriendsList',
    opcode: CHAT_VOICE_OPCODES.ChatOnGetFriendsList,
    character,
    friends,
  };
}

function decodeChatOnGetIgnoreList(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const character = r.id();
  const ignores = readBoundedArrayU32(r, () => readChatAvatarId(r), MIN_CHAT_AVATAR_BYTES);
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnGetIgnoreList',
    opcode: CHAT_VOICE_OPCODES.ChatOnGetIgnoreList,
    character,
    ignores,
  };
}

function decodeChatOnChangeFriendStatus(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const character = r.id();
  const friendName = readChatAvatarId(r);
  const sequence = r.u32();
  const add = readStrictBool(r);
  const resultCode = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnChangeFriendStatus',
    opcode: CHAT_VOICE_OPCODES.ChatOnChangeFriendStatus,
    character,
    friendName,
    sequence,
    add,
    resultCode,
    ok: resultCode === CHAT_RESULT_SUCCESS,
  };
}

function decodeChatOnChangeIgnoreStatus(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const character = r.id();
  const ignoreName = readChatAvatarId(r);
  const sequence = r.u32();
  const ignore = readStrictBool(r);
  const resultCode = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnChangeIgnoreStatus',
    opcode: CHAT_VOICE_OPCODES.ChatOnChangeIgnoreStatus,
    character,
    ignoreName,
    sequence,
    ignore,
    resultCode,
    ok: resultCode === CHAT_RESULT_SUCCESS,
  };
}

const DECODERS = {
  VCBroadcastMessage: decodeVCBroadcastMessage,
  VoiceChatChannelInfo: decodeVoiceChatChannelInfo,
  VoiceChatInvite: decodeVoiceChatInvite,
  VoiceChatKick: decodeVoiceChatKick,
  VoiceChatOnGetAccount: decodeVoiceChatOnGetAccount,
  VoiceChatOnGetChannel: decodeVoiceChatOnGetChannel,
  VoiceChatStatus: decodeVoiceChatStatus,
  ChatRoomList: decodeChatRoomList,
  ChatQueryRoomResults: decodeChatQueryRoomResults,
  ChatOnCreateRoom: decodeChatOnCreateRoom,
  ChatOnDestroyRoom: decodeChatOnDestroyRoom,
  ChatOnEnteredRoom: decodeChatOnEnteredRoom,
  ChatOnLeaveRoom: decodeChatOnLeaveRoom,
  ChatFriendsListUpdate: decodeChatFriendsListUpdate,
  ChatOnGetFriendsList: decodeChatOnGetFriendsList,
  ChatOnGetIgnoreList: decodeChatOnGetIgnoreList,
  ChatOnChangeFriendStatus: decodeChatOnChangeFriendStatus,
  ChatOnChangeIgnoreStatus: decodeChatOnChangeIgnoreStatus,
};

export function parseVCBroadcastMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VCBroadcastMessage', 2);
  return decodeVCBroadcastMessage(r, buf, memberCount);
}

export function parseVoiceChatChannelInfo(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatChannelInfo', 7);
  return decodeVoiceChatChannelInfo(r, buf, memberCount);
}

export function parseVoiceChatInvite(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatInvite', 6);
  return decodeVoiceChatInvite(r, buf, memberCount);
}

export function parseVoiceChatKick(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatKick', 5);
  return decodeVoiceChatKick(r, buf, memberCount);
}

export function parseVoiceChatOnGetAccount(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatOnGetAccount', 5);
  return decodeVoiceChatOnGetAccount(r, buf, memberCount);
}

export function parseVoiceChatOnGetChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatOnGetChannel', 7);
  return decodeVoiceChatOnGetChannel(r, buf, memberCount);
}

export function parseVoiceChatStatus(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatStatus', 2);
  return decodeVoiceChatStatus(r, buf, memberCount);
}

export function parseChatRoomList(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatRoomList', 2);
  return decodeChatRoomList(r, buf, memberCount);
}

export function parseChatQueryRoomResults(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatQueryRoomResults', 7);
  return decodeChatQueryRoomResults(r, buf, memberCount);
}

export function parseChatOnCreateRoom(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnCreateRoom', 4);
  return decodeChatOnCreateRoom(r, buf, memberCount);
}

export function parseChatOnDestroyRoom(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnDestroyRoom', 5);
  return decodeChatOnDestroyRoom(r, buf, memberCount);
}

export function parseChatOnEnteredRoom(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnEnteredRoom', 5);
  return decodeChatOnEnteredRoom(r, buf, memberCount);
}

export function parseChatOnLeaveRoom(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnLeaveRoom', 5);
  return decodeChatOnLeaveRoom(r, buf, memberCount);
}

export function parseChatFriendsListUpdate(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatFriendsListUpdate', 3);
  return decodeChatFriendsListUpdate(r, buf, memberCount);
}

export function parseChatOnGetFriendsList(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnGetFriendsList', 3);
  return decodeChatOnGetFriendsList(r, buf, memberCount);
}

export function parseChatOnGetIgnoreList(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnGetIgnoreList', 3);
  return decodeChatOnGetIgnoreList(r, buf, memberCount);
}

export function parseChatOnChangeFriendStatus(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnChangeFriendStatus', 6);
  return decodeChatOnChangeFriendStatus(r, buf, memberCount);
}

export function parseChatOnChangeIgnoreStatus(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnChangeIgnoreStatus', 6);
  return decodeChatOnChangeIgnoreStatus(r, buf, memberCount);
}

export function parseChatVoiceMessage(packet) {
  const { r, buf, memberCount, name } = readHeader(packet);
  if (!name || !Object.hasOwn(DECODERS, name)) return null;
  return DECODERS[name](r, buf, memberCount);
}

function makeRoomEntry(roomData = null) {
  return {
    data: roomData ? cloneRoomData(roomData) : null,
    avatars: new Map(),
    invitees: new Map(),
    moderators: new Map(),
    banned: new Map(),
  };
}

function replaceAvatarMap(map, list, maxSize) {
  map.clear();
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i += 1) {
    if (!Object.hasOwn(list, i)) continue;
    const avatar = list[i];
    if (!isValidAvatar(avatar)) continue;
    setBoundedMap(map, avatarKey(avatar), cloneAvatar(avatar), maxSize);
  }
}

export class ChatVoiceStateModel {
  #rooms = new Map();
  #friendsOwner = null;
  #friends = new Map();
  #ignoresOwner = null;
  #ignores = new Map();
  #voiceStatus = null;
  #voiceAccount = null;
  #voiceChannels = new Map();
  #voiceOwnedChannels = new Map();
  #voiceInvites = [];
  #voiceKicks = [];
  #voiceBroadcasts = [];
  #maxVoiceEvents;
  #maxRooms;
  #maxPerRoom;
  #maxFriends;
  #maxIgnores;
  #maxVoiceChannels;

  constructor(options) {
    const {
      maxVoiceEvents = 512,
      maxRooms = 1024,
      maxPerRoom = 2048,
      maxFriends = 1024,
      maxIgnores = 1024,
      maxVoiceChannels = 256,
    } = options && typeof options === 'object' ? options : {};
    this.#maxVoiceEvents = Number.isInteger(maxVoiceEvents) && maxVoiceEvents > 0 ? maxVoiceEvents : 512;
    this.#maxRooms = Number.isInteger(maxRooms) && maxRooms > 0 ? maxRooms : 1024;
    this.#maxPerRoom = Number.isInteger(maxPerRoom) && maxPerRoom > 0 ? maxPerRoom : 2048;
    this.#maxFriends = Number.isInteger(maxFriends) && maxFriends > 0 ? maxFriends : 1024;
    this.#maxIgnores = Number.isInteger(maxIgnores) && maxIgnores > 0 ? maxIgnores : 1024;
    this.#maxVoiceChannels = Number.isInteger(maxVoiceChannels) && maxVoiceChannels > 0 ? maxVoiceChannels : 256;
  }

  reset() {
    this.#rooms.clear();
    this.#friendsOwner = null;
    this.#friends.clear();
    this.#ignoresOwner = null;
    this.#ignores.clear();
    this.#voiceStatus = null;
    this.#voiceAccount = null;
    this.#voiceChannels.clear();
    this.#voiceOwnedChannels.clear();
    this.#voiceInvites = [];
    this.#voiceKicks = [];
    this.#voiceBroadcasts = [];
  }

  receive(packet) {
    const message = parseChatVoiceMessage(packet);
    if (!message) return null;
    this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message !== 'object') return false;
    switch (message.type) {
      case 'VCBroadcastMessage':
        if (typeof message.text === 'string' && message.text) {
          this.#voiceBroadcasts.push(message.text);
          if (this.#voiceBroadcasts.length > this.#maxVoiceEvents) {
            this.#voiceBroadcasts.splice(0, this.#voiceBroadcasts.length - this.#maxVoiceEvents);
          }
        }
        return true;

      case 'VoiceChatChannelInfo': {
        if (typeof message.channelName !== 'string') return false;
        const key = message.channelName.toLowerCase();
        if (message.isLeaveChannelCommand) {
          this.#voiceChannels.delete(key);
        } else if (message.channelExists) {
          setBoundedMap(this.#voiceChannels, key, {
            name: message.channelName,
            displayName: message.displayName,
            uri: message.channelUri,
            password: message.channelPassword,
            announceText: message.announceText,
            flags: message.flags,
            canRemoveFromShortlist: !message.forcedShortlist,
            isModerator: message.targetIsModerator,
            autoJoin: message.isAutoJoin,
          }, this.#maxVoiceChannels);
        }
        return true;
      }

      case 'VoiceChatInvite':
        this.#voiceInvites.push({
          requester: message.requester,
          channelName: message.channelName,
          inviteeId: message.inviteeId,
          inviteeName: message.inviteeName,
          channelUri: message.channelUri,
        });
        if (this.#voiceInvites.length > this.#maxVoiceEvents) {
          this.#voiceInvites.splice(0, this.#voiceInvites.length - this.#maxVoiceEvents);
        }
        return true;

      case 'VoiceChatKick':
        this.#voiceKicks.push({
          requester: message.requester,
          channelName: message.channelName,
          kickeeId: message.kickeeId,
          kickeeName: message.kickeeName,
        });
        if (this.#voiceKicks.length > this.#maxVoiceEvents) {
          this.#voiceKicks.splice(0, this.#voiceKicks.length - this.#maxVoiceEvents);
        }
        return true;

      case 'VoiceChatOnGetAccount':
        // Matches CuiVoiceChatManager.cpp:351-368: clear account fields on failure.
        this.#voiceAccount = message.ok
          ? {
              result: message.result,
              resultName: message.resultName,
              ok: true,
              loginName: message.loginName,
              password: message.password,
              connectionServerAddress: message.connectionServerAddress,
            }
          : {
              result: message.result,
              resultName: message.resultName,
              ok: false,
              loginName: '',
              password: '',
              connectionServerAddress: '',
            };
        return true;

      case 'VoiceChatOnGetChannel':
        if (message.success) {
          if (typeof message.roomName !== 'string') return false;
          setBoundedMap(this.#voiceOwnedChannels, message.roomName.toLowerCase(), {
            roomName: message.roomName,
            uri: message.uri,
            password: message.password,
            isPublic: message.isPublic,
            persistent: message.persistent,
          }, this.#maxVoiceChannels);
        }
        return true;

      case 'VoiceChatStatus':
        this.#voiceStatus = {
          status: message.status,
          statusName: message.statusName,
        };
        return true;

      case 'ChatRoomList':
        if (!Array.isArray(message.rooms)) return false;
        for (let i = 0; i < message.rooms.length; i += 1) {
          if (!Object.hasOwn(message.rooms, i)) continue;
          const room = message.rooms[i];
          if (
            !room ||
            typeof room !== 'object' ||
            !isValidAvatar(room.owner) ||
            !isValidAvatar(room.creator) ||
            !Array.isArray(room.moderators) ||
            !Array.isArray(room.invitees)
          ) continue;
          const existing = this.#rooms.get(room.id) ?? makeRoomEntry();
          existing.data = cloneRoomData(room);
          setBoundedMap(this.#rooms, room.id, existing, this.#maxRooms);
        }
        return true;

      case 'ChatQueryRoomResults': {
        const rd = message.roomData;
        if (
          !rd ||
          typeof rd !== 'object' ||
          !isValidAvatar(rd.owner) ||
          !isValidAvatar(rd.creator) ||
          !Array.isArray(rd.moderators) ||
          !Array.isArray(rd.invitees)
        ) return false;
        const entry = this.#rooms.get(rd.id) ?? makeRoomEntry();
        entry.data = cloneRoomData(rd);
        replaceAvatarMap(entry.avatars, message.avatars, this.#maxPerRoom);
        replaceAvatarMap(entry.invitees, message.invitees, this.#maxPerRoom);
        replaceAvatarMap(entry.moderators, message.moderators, this.#maxPerRoom);
        replaceAvatarMap(entry.banned, message.banned, this.#maxPerRoom);
        setBoundedMap(this.#rooms, rd.id, entry, this.#maxRooms);
        return true;
      }

      case 'ChatOnCreateRoom':
        if (message.ok) {
          const rd = message.roomData;
          if (
            !rd ||
            typeof rd !== 'object' ||
            !isValidAvatar(rd.owner) ||
            !isValidAvatar(rd.creator) ||
            !Array.isArray(rd.moderators) ||
            !Array.isArray(rd.invitees)
          ) return false;
          const entry = this.#rooms.get(rd.id) ?? makeRoomEntry();
          entry.data = cloneRoomData(rd);
          setBoundedMap(this.#rooms, rd.id, entry, this.#maxRooms);
        }
        return true;

      case 'ChatOnDestroyRoom':
        if (message.ok) {
          this.#rooms.delete(message.roomId);
        }
        return true;

      case 'ChatOnEnteredRoom':
        if (message.ok) {
          if (!isValidAvatar(message.characterName)) return false;
          const entry = this.#rooms.get(message.roomId) ?? makeRoomEntry();
          setBoundedMap(entry.avatars, avatarKey(message.characterName), cloneAvatar(message.characterName), this.#maxPerRoom);
          setBoundedMap(this.#rooms, message.roomId, entry, this.#maxRooms);
        }
        return true;

      case 'ChatOnLeaveRoom':
        if (message.ok) {
          if (!isValidAvatar(message.characterName)) return false;
          const entry = this.#rooms.get(message.roomId);
          if (entry) entry.avatars.delete(avatarKey(message.characterName));
        }
        return true;

      case 'ChatFriendsListUpdate': {
        if (!isValidAvatar(message.characterName)) return false;
        const key = avatarKey(message.characterName);
        setBoundedMap(this.#friends, key, {
          avatar: cloneAvatar(message.characterName),
          isOnline: message.isOnline,
        }, this.#maxFriends);
        return true;
      }

      case 'ChatOnGetFriendsList': {
        if (!Array.isArray(message.friends)) return false;
        const previous = this.#friends;
        const next = new Map();
        for (let i = 0; i < message.friends.length; i += 1) {
          if (!Object.hasOwn(message.friends, i)) continue;
          const avatar = message.friends[i];
          if (!isValidAvatar(avatar)) continue;
          const key = avatarKey(avatar);
          setBoundedMap(next, key, {
            avatar: cloneAvatar(avatar),
            isOnline: previous.get(key)?.isOnline ?? null,
          }, this.#maxFriends);
        }
        this.#friendsOwner = message.character;
        this.#friends = next;
        return true;
      }

      case 'ChatOnGetIgnoreList': {
        if (!Array.isArray(message.ignores)) return false;
        const next = new Map();
        for (let i = 0; i < message.ignores.length; i += 1) {
          if (!Object.hasOwn(message.ignores, i)) continue;
          const avatar = message.ignores[i];
          if (!isValidAvatar(avatar)) continue;
          setBoundedMap(next, avatarKey(avatar), cloneAvatar(avatar), this.#maxIgnores);
        }
        this.#ignoresOwner = message.character;
        this.#ignores = next;
        return true;
      }

      case 'ChatOnChangeFriendStatus': {
        if (message.ok) {
          if (!isValidAvatar(message.friendName)) return false;
          const key = avatarKey(message.friendName);
          if (message.add) {
            if (!this.#friends.has(key)) {
              setBoundedMap(this.#friends, key, {
                avatar: cloneAvatar(message.friendName),
                isOnline: null,
              }, this.#maxFriends);
            }
          } else {
            this.#friends.delete(key);
          }
        }
        return true;
      }

      case 'ChatOnChangeIgnoreStatus': {
        if (message.ok) {
          if (!isValidAvatar(message.ignoreName)) return false;
          const key = avatarKey(message.ignoreName);
          if (message.ignore) {
            setBoundedMap(this.#ignores, key, cloneAvatar(message.ignoreName), this.#maxIgnores);
          } else {
            this.#ignores.delete(key);
          }
        }
        return true;
      }

      default:
        return false;
    }
  }

  getRoom(roomId) {
    const entry = this.#rooms.get(roomId);
    if (!entry) return null;
    return {
      roomId,
      data: entry.data ? cloneRoomData(entry.data) : null,
      avatars: Array.from(entry.avatars.values(), cloneAvatar),
      invitees: Array.from(entry.invitees.values(), cloneAvatar),
      moderators: Array.from(entry.moderators.values(), cloneAvatar),
      banned: Array.from(entry.banned.values(), cloneAvatar),
    };
  }

  isFriend(avatar) {
    if (!isValidAvatar(avatar)) return false;
    return this.#friends.has(avatarKey(avatar));
  }

  isIgnored(avatar) {
    if (!isValidAvatar(avatar)) return false;
    return this.#ignores.has(avatarKey(avatar));
  }

  getVoiceChannel(channelName) {
    if (typeof channelName !== 'string') return null;
    const entry = this.#voiceChannels.get(channelName.toLowerCase());
    return entry ? { ...entry } : null;
  }

  snapshot() {
    return {
      rooms: Array.from(this.#rooms.keys(), (roomId) => this.getRoom(roomId)),
      friendsOwner: this.#friendsOwner,
      friends: Array.from(this.#friends.values(), (entry) => ({
        avatar: cloneAvatar(entry.avatar),
        isOnline: entry.isOnline,
      })),
      ignoresOwner: this.#ignoresOwner,
      ignores: Array.from(this.#ignores.values(), cloneAvatar),
      voice: {
        status: this.#voiceStatus ? { ...this.#voiceStatus } : null,
        account: this.#voiceAccount ? { ...this.#voiceAccount } : null,
        channels: Array.from(this.#voiceChannels.values(), (entry) => ({ ...entry })),
        ownedChannels: Array.from(this.#voiceOwnedChannels.values(), (entry) => ({ ...entry })),
        invites: this.#voiceInvites.map((entry) => ({ ...entry })),
        kicks: this.#voiceKicks.map((entry) => ({ ...entry })),
        broadcasts: [...this.#voiceBroadcasts],
      },
    };
  }
}
