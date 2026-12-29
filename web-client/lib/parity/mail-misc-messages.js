// Strict wire decoders and client-request encoders for SWG persistent mail,
// instant/room/system/game chat messages, and remaining VoiceChat request/reply
// messages not covered by chat-voice-messages.js. All layouts are little-endian
// Archive streams matching GameNetworkMessage / AutoByteStream in C++.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  readI8,
  readUtf8,
  readUtf16LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const MAIL_MISC_MESSAGE_NAMES = Object.freeze([
  'ChatPersistentMessageToServer',
  'ChatPersistentMessageToClient',
  'ChatRequestPersistentMessage',
  'ChatOnSendPersistentMessage',
  'ChatInstantMessageToCharacter',
  'ChatInstantMessageToClient',
  'ChatOnSendInstantMessage',
  'ChatRoomMessage',
  'ChatSystemMessage',
  'ChatMessageFromGame',
  'VoiceChatAddClientToChannel',
  'VoiceChatRemoveClientFromChannel',
  'VoiceChatGetChannel',
  'VoiceChatDeleteChannel',
  'VoiceChatChannelCommand',
  'VoiceChatOnChannelCommand',
  'VoiceChatRequestPersonalChannel',
  'VoiceChatRequestChannelInfo',
]);

export const MAIL_MISC_OPCODES = Object.freeze(
  Object.fromEntries(MAIL_MISC_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  MAIL_MISC_MESSAGE_NAMES.map((name) => [MAIL_MISC_OPCODES[name], name]),
);

// ChatPersistentMessageToServer.h:18
export const MAX_PERSISTENT_MESSAGE_SIZE = 4000;

// ChatSystemMessage.h:18-24
export const CHAT_SYSTEM_FLAGS = Object.freeze({
  PERSONAL: 0x00,
  BROADCAST: 0x01,
  F_chatBoxOnly: 0x02,
  F_quest: 0x04,
});

// ChatMessageFromGame.h:17-22
export const CHAT_MESSAGE_FROM_GAME_TYPE = Object.freeze({
  INSTANT: 0,
  PERSISTENT: 1,
  ROOM: 2,
});

const GAME_MSG_TYPE_NAMES = Object.freeze(['INSTANT', 'PERSISTENT', 'ROOM']);

// VoiceChatMiscMessages.h:231-249
export const VOICE_CHANNEL_COMMAND = Object.freeze({
  COMMAND_MUTE: 0,
  COMMAND_UNMUTE: 1,
  COMMAND_KICK: 2,
  COMMAND_HANGUP: 3,
  COMMAND_INVITE: 4,
  COMMAND_BAN: 5,
  COMMAND_UNBAN: 6,
  COMMAND_CHAN_LOCK: 7,
  COMMAND_CHAN_UNLOCK: 8,
  COMMAND_MUTE_ALL: 9,
  COMMAND_UNMUTE_ALL: 10,
  COMMAND_ADD_MODERATOR: 11,
  COMMAND_DELETE_MODERATOR: 12,
  COMMAND_ADD_ACL: 13,
  COMMAND_DELETE_ACL: 14,
  COMMAND_END: 15,
});

const VOICE_COMMAND_NAMES = Object.freeze([
  'COMMAND_MUTE',
  'COMMAND_UNMUTE',
  'COMMAND_KICK',
  'COMMAND_HANGUP',
  'COMMAND_INVITE',
  'COMMAND_BAN',
  'COMMAND_UNBAN',
  'COMMAND_CHAN_LOCK',
  'COMMAND_CHAN_UNLOCK',
  'COMMAND_MUTE_ALL',
  'COMMAND_UNMUTE_ALL',
  'COMMAND_ADD_MODERATOR',
  'COMMAND_DELETE_MODERATOR',
  'COMMAND_ADD_ACL',
  'COMMAND_DELETE_ACL',
]);

const MAX_UINT32 = 0xffffffff;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

function protocolError() {
  return new LoginError('protocol');
}

function invalidError() {
  return new LoginError('invalid');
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
  return readUtf8(r.take(len), 0, len);
}

function readBoundedWide(r) {
  const chars = r.u32();
  const byteLen = chars * 2;
  if (byteLen > r.packet.length - r.pos) throw protocolError();
  return readUtf16LE(r.take(byteLen), 0, byteLen);
}

function readStrictBool(r) {
  const b = r.byte();
  if (b > 1) throw protocolError();
  return b === 1;
}

function readInt8(r) {
  return readI8(r.take(1), 0);
}

// ChatAvatarIdArchive.cpp:17-22
function readChatAvatarId(r) {
  const gameCode = readBoundedString(r);
  const cluster = readBoundedString(r);
  const name = readBoundedString(r);
  return { gameCode, cluster, name };
}

// --- Writers / client-sent encoders ---

function writeHeader(name, memberCount) {
  return [encU16LE(memberCount), encU32LE(MAIL_MISC_OPCODES[name])];
}

function writeString(chunks, value) {
  if (typeof value !== 'string') throw invalidError();
  if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) throw invalidError();
  const bytes = writeUtf8(value);
  if (bytes.length < 65535) {
    chunks.push(encU16LE(bytes.length));
  } else {
    chunks.push(encU16LE(65535), encU32LE(bytes.length));
  }
  chunks.push(bytes);
}

function writeWide(chunks, value) {
  if (typeof value !== 'string') throw invalidError();
  if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) throw invalidError();
  const bytes = writeUtf16LE(value);
  chunks.push(encU32LE(bytes.length / 2), bytes);
}

function writeU32(chunks, value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_UINT32) throw invalidError();
  chunks.push(encU32LE(value >>> 0));
}

function writeBool(chunks, value) {
  if (typeof value !== 'boolean') throw invalidError();
  chunks.push(encU8(value ? 1 : 0));
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw invalidError();
  }
  return msg;
}

function writeNetworkId(chunks, value) {
  let id;
  if (typeof value === 'bigint') {
    id = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw invalidError();
    id = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) {
    id = BigInt(value);
  } else {
    throw invalidError();
  }
  if (id < INT64_MIN || id > INT64_MAX) throw invalidError();
  chunks.push(encI64LE(id));
}

function writeChatAvatarId(chunks, avatar) {
  if (!avatar || typeof avatar !== 'object' || Array.isArray(avatar)) throw invalidError();
  writeString(chunks, avatar.gameCode ?? '');
  writeString(chunks, avatar.cluster ?? '');
  writeString(chunks, avatar.name);
}

export function encodeChatPersistentMessageToServer(msg) {
  const {
    sequence,
    toCharacterName,
    subject,
    message,
    outOfBand = '',
  } = requireObject(msg);
  if (typeof message !== 'string' || message.length > MAX_PERSISTENT_MESSAGE_SIZE) {
    throw invalidError();
  }
  const chunks = writeHeader('ChatPersistentMessageToServer', 6);
  writeWide(chunks, message);
  writeWide(chunks, outOfBand);
  writeU32(chunks, sequence);
  writeWide(chunks, subject);
  writeChatAvatarId(chunks, toCharacterName);
  return concatBytes(chunks);
}

export function encodeChatRequestPersistentMessage(msg) {
  const { sequence, messageId } = requireObject(msg);
  const chunks = writeHeader('ChatRequestPersistentMessage', 3);
  writeU32(chunks, sequence);
  writeU32(chunks, messageId);
  return concatBytes(chunks);
}

export function encodeChatInstantMessageToCharacter(msg) {
  const {
    sequence,
    characterName,
    message,
    outOfBand = '',
  } = requireObject(msg);
  const chunks = writeHeader('ChatInstantMessageToCharacter', 5);
  writeChatAvatarId(chunks, characterName);
  writeWide(chunks, message);
  writeWide(chunks, outOfBand);
  writeU32(chunks, sequence);
  return concatBytes(chunks);
}

export function encodeVoiceChatGetChannel(msg) {
  const {
    roomName,
    password = '',
    limit = 100,
    isPublic = false,
    persistent = false,
  } = requireObject(msg);
  const chunks = writeHeader('VoiceChatGetChannel', 6);
  writeString(chunks, roomName);
  writeString(chunks, password);
  writeU32(chunks, limit);
  writeBool(chunks, isPublic);
  writeBool(chunks, persistent);
  return concatBytes(chunks);
}

export function encodeVoiceChatDeleteChannel(msg) {
  const { roomName } = requireObject(msg);
  const chunks = writeHeader('VoiceChatDeleteChannel', 2);
  writeString(chunks, roomName);
  return concatBytes(chunks);
}

export function encodeVoiceChatChannelCommand(msg) {
  const {
    sourceUserName,
    targetUserName,
    channelName,
    command,
    banTimeout = 0,
  } = requireObject(msg);
  const chunks = writeHeader('VoiceChatChannelCommand', 6);
  writeString(chunks, sourceUserName);
  writeString(chunks, targetUserName);
  writeString(chunks, channelName);
  writeU32(chunks, command);
  writeU32(chunks, banTimeout);
  return concatBytes(chunks);
}

export function encodeVoiceChatRequestPersonalChannel(msg) {
  const { owner, createIt = false } = requireObject(msg);
  const chunks = writeHeader('VoiceChatRequestPersonalChannel', 3);
  writeNetworkId(chunks, owner);
  writeBool(chunks, createIt);
  return concatBytes(chunks);
}

export function encodeVoiceChatRequestChannelInfo(msg) {
  const { requester, channelName } = requireObject(msg);
  const chunks = writeHeader('VoiceChatRequestChannelInfo', 3);
  writeNetworkId(chunks, requester);
  writeString(chunks, channelName);
  return concatBytes(chunks);
}

// --- Decoders ---

function decodeChatPersistentMessageToServer(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const message = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  const sequence = r.u32();
  const subject = readBoundedWide(r);
  const toCharacterName = readChatAvatarId(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatPersistentMessageToServer',
    opcode: MAIL_MISC_OPCODES.ChatPersistentMessageToServer,
    message,
    outOfBand,
    sequence,
    subject,
    toCharacterName,
  };
}

function decodeChatPersistentMessageToClient(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const fromCharacterName = readBoundedString(r);
  const fromGameCode = readBoundedString(r);
  const fromServerCode = readBoundedString(r);
  const id = r.u32();
  const isHeader = readStrictBool(r);
  const message = readBoundedWide(r);
  const subject = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  const status = readInt8(r);
  const timeStamp = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatPersistentMessageToClient',
    opcode: MAIL_MISC_OPCODES.ChatPersistentMessageToClient,
    fromCharacterName,
    fromGameCode,
    fromServerCode,
    id,
    isHeader,
    message,
    subject,
    outOfBand,
    status,
    statusChar: status >= 32 && status <= 126 ? String.fromCharCode(status) : null,
    timeStamp,
  };
}

function decodeChatRequestPersistentMessage(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const sequence = r.u32();
  const messageId = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatRequestPersistentMessage',
    opcode: MAIL_MISC_OPCODES.ChatRequestPersistentMessage,
    sequence,
    messageId,
  };
}

function decodeChatOnSendPersistentMessage(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const result = r.u32();
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnSendPersistentMessage',
    opcode: MAIL_MISC_OPCODES.ChatOnSendPersistentMessage,
    result,
    ok: result === 0,
    sequence,
  };
}

function decodeChatInstantMessageToCharacter(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const characterName = readChatAvatarId(r);
  const message = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatInstantMessageToCharacter',
    opcode: MAIL_MISC_OPCODES.ChatInstantMessageToCharacter,
    characterName,
    message,
    outOfBand,
    sequence,
  };
}

function decodeChatInstantMessageToClient(r, buf, memberCount) {
  if (memberCount !== 4) throw protocolError();
  const fromName = readChatAvatarId(r);
  const message = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatInstantMessageToClient',
    opcode: MAIL_MISC_OPCODES.ChatInstantMessageToClient,
    fromName,
    message,
    outOfBand,
  };
}

function decodeChatOnSendInstantMessage(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const result = r.u32();
  const sequence = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'ChatOnSendInstantMessage',
    opcode: MAIL_MISC_OPCODES.ChatOnSendInstantMessage,
    result,
    ok: result === 0,
    sequence,
  };
}

function decodeChatRoomMessage(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const fromName = readChatAvatarId(r);
  const fromRoom = r.u32();
  const message = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatRoomMessage',
    opcode: MAIL_MISC_OPCODES.ChatRoomMessage,
    fromName,
    fromRoom,
    message,
    outOfBand,
  };
}

function decodeChatSystemMessage(r, buf, memberCount) {
  if (memberCount !== 4) throw protocolError();
  const flags = r.byte();
  const message = readBoundedWide(r);
  const outOfBand = readBoundedWide(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatSystemMessage',
    opcode: MAIL_MISC_OPCODES.ChatSystemMessage,
    flags,
    isBroadcast: (flags & CHAT_SYSTEM_FLAGS.BROADCAST) !== 0,
    isChatBoxOnly: (flags & CHAT_SYSTEM_FLAGS.F_chatBoxOnly) !== 0,
    isQuest: (flags & CHAT_SYSTEM_FLAGS.F_quest) !== 0,
    message,
    outOfBand,
  };
}

function decodeChatMessageFromGame(r, buf, memberCount) {
  if (memberCount !== 8) throw protocolError();
  const from = readBoundedString(r);
  const message = readBoundedWide(r);
  const messageType = r.byte();
  const oob = readBoundedWide(r);
  const room = readBoundedString(r);
  const subject = readBoundedWide(r);
  const to = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'ChatMessageFromGame',
    opcode: MAIL_MISC_OPCODES.ChatMessageFromGame,
    from,
    message,
    messageType,
    messageTypeName:
      messageType < GAME_MSG_TYPE_NAMES.length
        ? GAME_MSG_TYPE_NAMES[messageType]
        : 'Unknown',
    oob,
    room,
    subject,
    to,
  };
}

function decodeVoiceChatAddClientToChannel(r, buf, memberCount) {
  if (memberCount !== 5) throw protocolError();
  const clientId = r.id();
  const clientName = readBoundedString(r);
  const channelName = readBoundedString(r);
  const forceShortlist = readStrictBool(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatAddClientToChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatAddClientToChannel,
    clientId,
    clientName,
    channelName,
    forceShortlist,
  };
}

function decodeVoiceChatRemoveClientFromChannel(r, buf, memberCount) {
  if (memberCount !== 4) throw protocolError();
  const clientId = r.id();
  const clientName = readBoundedString(r);
  const channelName = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatRemoveClientFromChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatRemoveClientFromChannel,
    clientId,
    clientName,
    channelName,
  };
}

function decodeVoiceChatGetChannel(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const roomName = readBoundedString(r);
  const password = readBoundedString(r);
  const limit = r.u32();
  const isPublic = readStrictBool(r);
  const persistent = readStrictBool(r); // C++ member: m_persistant
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatGetChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatGetChannel,
    roomName,
    password,
    limit,
    isPublic,
    persistent,
  };
}

function decodeVoiceChatDeleteChannel(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const roomName = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatDeleteChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatDeleteChannel,
    roomName,
  };
}

function decodeVoiceChatChannelCommand(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const sourceUserName = readBoundedString(r);
  const targetUserName = readBoundedString(r);
  const channelName = readBoundedString(r);
  const command = r.u32();
  const banTimeout = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatChannelCommand',
    opcode: MAIL_MISC_OPCODES.VoiceChatChannelCommand,
    sourceUserName,
    targetUserName,
    channelName,
    command,
    commandName:
      command < VOICE_COMMAND_NAMES.length ? VOICE_COMMAND_NAMES[command] : 'Unknown',
    banTimeout,
  };
}

function decodeVoiceChatOnChannelCommand(r, buf, memberCount) {
  if (memberCount !== 7) throw protocolError();
  const sourceUserName = readBoundedString(r);
  const targetUserName = readBoundedString(r);
  const channelName = readBoundedString(r);
  const command = r.u32();
  const banTimeout = r.u32();
  const result = r.u32();
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatOnChannelCommand',
    opcode: MAIL_MISC_OPCODES.VoiceChatOnChannelCommand,
    sourceUserName,
    targetUserName,
    channelName,
    command,
    commandName:
      command < VOICE_COMMAND_NAMES.length ? VOICE_COMMAND_NAMES[command] : 'Unknown',
    banTimeout,
    result,
  };
}

function decodeVoiceChatRequestPersonalChannel(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const owner = r.id();
  const createIt = readStrictBool(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatRequestPersonalChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatRequestPersonalChannel,
    owner,
    createIt,
  };
}

function decodeVoiceChatRequestChannelInfo(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const requester = r.id();
  const channelName = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'VoiceChatRequestChannelInfo',
    opcode: MAIL_MISC_OPCODES.VoiceChatRequestChannelInfo,
    requester,
    channelName,
  };
}

const DECODERS = {
  ChatPersistentMessageToServer: decodeChatPersistentMessageToServer,
  ChatPersistentMessageToClient: decodeChatPersistentMessageToClient,
  ChatRequestPersistentMessage: decodeChatRequestPersistentMessage,
  ChatOnSendPersistentMessage: decodeChatOnSendPersistentMessage,
  ChatInstantMessageToCharacter: decodeChatInstantMessageToCharacter,
  ChatInstantMessageToClient: decodeChatInstantMessageToClient,
  ChatOnSendInstantMessage: decodeChatOnSendInstantMessage,
  ChatRoomMessage: decodeChatRoomMessage,
  ChatSystemMessage: decodeChatSystemMessage,
  ChatMessageFromGame: decodeChatMessageFromGame,
  VoiceChatAddClientToChannel: decodeVoiceChatAddClientToChannel,
  VoiceChatRemoveClientFromChannel: decodeVoiceChatRemoveClientFromChannel,
  VoiceChatGetChannel: decodeVoiceChatGetChannel,
  VoiceChatDeleteChannel: decodeVoiceChatDeleteChannel,
  VoiceChatChannelCommand: decodeVoiceChatChannelCommand,
  VoiceChatOnChannelCommand: decodeVoiceChatOnChannelCommand,
  VoiceChatRequestPersonalChannel: decodeVoiceChatRequestPersonalChannel,
  VoiceChatRequestChannelInfo: decodeVoiceChatRequestChannelInfo,
};

export function parseChatPersistentMessageToServer(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatPersistentMessageToServer', 6);
  return decodeChatPersistentMessageToServer(r, buf, memberCount);
}

export function parseChatPersistentMessageToClient(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatPersistentMessageToClient', 2);
  return decodeChatPersistentMessageToClient(r, buf, memberCount);
}

export function parseChatRequestPersistentMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatRequestPersistentMessage', 3);
  return decodeChatRequestPersistentMessage(r, buf, memberCount);
}

export function parseChatOnSendPersistentMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnSendPersistentMessage', 3);
  return decodeChatOnSendPersistentMessage(r, buf, memberCount);
}

export function parseChatInstantMessageToCharacter(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatInstantMessageToCharacter', 5);
  return decodeChatInstantMessageToCharacter(r, buf, memberCount);
}

export function parseChatInstantMessageToClient(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatInstantMessageToClient', 4);
  return decodeChatInstantMessageToClient(r, buf, memberCount);
}

export function parseChatOnSendInstantMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatOnSendInstantMessage', 3);
  return decodeChatOnSendInstantMessage(r, buf, memberCount);
}

export function parseChatRoomMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatRoomMessage', 5);
  return decodeChatRoomMessage(r, buf, memberCount);
}

export function parseChatSystemMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatSystemMessage', 4);
  return decodeChatSystemMessage(r, buf, memberCount);
}

export function parseChatMessageFromGame(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'ChatMessageFromGame', 8);
  return decodeChatMessageFromGame(r, buf, memberCount);
}

export function parseVoiceChatAddClientToChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatAddClientToChannel', 5);
  return decodeVoiceChatAddClientToChannel(r, buf, memberCount);
}

export function parseVoiceChatRemoveClientFromChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatRemoveClientFromChannel', 4);
  return decodeVoiceChatRemoveClientFromChannel(r, buf, memberCount);
}

export function parseVoiceChatGetChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatGetChannel', 6);
  return decodeVoiceChatGetChannel(r, buf, memberCount);
}

export function parseVoiceChatDeleteChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatDeleteChannel', 2);
  return decodeVoiceChatDeleteChannel(r, buf, memberCount);
}

export function parseVoiceChatChannelCommand(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatChannelCommand', 6);
  return decodeVoiceChatChannelCommand(r, buf, memberCount);
}

export function parseVoiceChatOnChannelCommand(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatOnChannelCommand', 7);
  return decodeVoiceChatOnChannelCommand(r, buf, memberCount);
}

export function parseVoiceChatRequestPersonalChannel(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatRequestPersonalChannel', 3);
  return decodeVoiceChatRequestPersonalChannel(r, buf, memberCount);
}

export function parseVoiceChatRequestChannelInfo(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'VoiceChatRequestChannelInfo', 3);
  return decodeVoiceChatRequestChannelInfo(r, buf, memberCount);
}

export function parseMailMiscMessage(packet) {
  const { r, buf, memberCount, name } = readHeader(packet);
  if (!name || !Object.hasOwn(DECODERS, name)) return null;
  return DECODERS[name](r, buf, memberCount);
}
