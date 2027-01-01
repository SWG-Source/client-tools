// Chat room management & moderation GameNetworkMessage codecs plus a pure
// ChatRoomStateModel (directory, moderators, banned, invitees, members).
//
// Scope is intentionally disjoint from VoiceChat*, ChatFriendsListUpdate,
// ChatRoomList, ChatQueryRoomResults, ChatOnEnteredRoom, and ChatOnLeaveRoom.
//
// C++ references (relative to repository root):
//   - native/source/engine/shared/library/sharedNetworkMessages/src/shared/chat/
//       ChatAvatarId.{h,cpp}, ChatAvatarIdArchive.cpp
//       ChatRoomData.{h,cpp}, ChatRoomDataArchive.cpp
//       ChatEnum.h
//       ChatCreateRoom.{h,cpp}, ChatOnCreateRoom.{h,cpp}
//       ChatDestroyRoom.{h,cpp}, ChatOnDestroyRoom.{h,cpp}
//       ChatEnterRoom.{h,cpp}, ChatEnterRoomById.{h,cpp}
//       ChatSendToRoom.{h,cpp}, ChatOnSendRoomMessage.{h,cpp}
//       ChatQueryRoom.{h,cpp}, ChatRequestRoomList.{h,cpp}
//       ChatAddModeratorToRoom.{h,cpp}, ChatOnAddModeratorToRoom.{h,cpp}
//       ChatRemoveModeratorFromRoom.{h,cpp}, ChatOnRemoveModeratorFromRoom.{h,cpp}
//       ChatKickAvatarFromRoom.{h,cpp}, ChatOnKickAvatarFromRoom.{h,cpp}
//       ChatBanAvatarFromRoom.{h,cpp}, ChatOnBanAvatarFromRoom.{h,cpp}
//       ChatUnbanAvatarFromRoom.{h,cpp}, ChatOnUnbanAvatarFromRoom.{h,cpp}

import { LoginError, Reader, opcode } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CHAT_ROOM_MESSAGE_NAMES = Object.freeze([
  'ChatCreateRoom',
  'ChatOnCreateRoom',
  'ChatDestroyRoom',
  'ChatOnDestroyRoom',
  'ChatEnterRoom',
  'ChatEnterRoomById',
  'ChatSendToRoom',
  'ChatOnSendRoomMessage',
  'ChatQueryRoom',
  'ChatRequestRoomList',
  'ChatAddModeratorToRoom',
  'ChatOnAddModeratorToRoom',
  'ChatRemoveModeratorFromRoom',
  'ChatOnRemoveModeratorFromRoom',
  'ChatKickAvatarFromRoom',
  'ChatOnKickAvatarFromRoom',
  'ChatBanAvatarFromRoom',
  'ChatOnBanAvatarFromRoom',
  'ChatUnbanAvatarFromRoom',
  'ChatOnUnbanAvatarFromRoom',
]);

// ChatEnum.h:6
export const CHATRESULT_SUCCESS = 0;

// ChatRoomData.h:51-55
export const CHAT_ROOM_TYPES = Object.freeze({
  public: 0,
  private: 1,
});

const MAX_LIST_LENGTH = 4096;
const MIN_AVATAR_BYTES = 6; // 3 x uint16 string length headers

const OPCODES = Object.freeze(
  Object.fromEntries(CHAT_ROOM_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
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

function isValidAvatar(avatar) {
  return Boolean(
    avatar &&
    typeof avatar === 'object' &&
    typeof avatar.name === 'string' &&
    (avatar.gameCode === undefined || typeof avatar.gameCode === 'string') &&
    (avatar.cluster === undefined || typeof avatar.cluster === 'string'),
  );
}

function setBoundedMap(map, key, value, maxSize) {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    map.delete(map.keys().next().value);
  }
}

// --- Encoding helpers (matches lib/world-messages.js Archive layout) ---

const cat = (...parts) => concatBytes(parts);
const encU16 = (n) => encU16LE(n >>> 0);
const encU32 = (n) => encU32LE(n >>> 0);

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
  const gameCode = avatar.gameCode ?? '';
  const cluster = avatar.cluster ?? '';
  const name = avatar.name;
  return cat(encText(gameCode), encText(cluster), encText(name));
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

function cloneAvatarId(avatar) {
  return {
    gameCode: avatar.gameCode,
    cluster: avatar.cluster,
    name: avatar.name,
  };
}

// Case-insensitive identity per ChatAvatarId::operator== (ChatAvatarId.cpp:70-75)
function avatarKey(avatar) {
  return JSON.stringify([
    (avatar.gameCode ?? '').toLowerCase(),
    (avatar.cluster ?? '').toLowerCase(),
    (avatar.name ?? '').toLowerCase(),
  ]);
}

function readAvatarVector(r) {
  const count = r.int();
  if (count < 0 || count > MAX_LIST_LENGTH || count * MIN_AVATAR_BYTES > remaining(r)) {
    throw protocolError();
  }
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) out[i] = readAvatarId(r);
  return out;
}

// ChatRoomDataArchive.cpp:19-46.
// Note: `moderated` (uint8) is serialized 3rd on the wire even though it is
// declared last in ChatRoomData.h.
function readRoomData(r) {
  const id = r.u32();
  const roomType = r.u32();
  const moderated = readBool(r);
  const path = r.text();
  const owner = readAvatarId(r);
  const creator = readAvatarId(r);
  const title = r.wide();
  const moderators = readAvatarVector(r);
  const invitees = readAvatarVector(r);
  return {
    id,
    roomType,
    moderated,
    path,
    owner,
    creator,
    title,
    moderators,
    invitees,
  };
}

// --- 1. ChatCreateRoom / ChatOnCreateRoom ---

// ChatCreateRoom.cpp:12-47: isPublic, isModerated, ownerName, roomName, roomTitle, sequence.
export function parseChatCreateRoom(packet) {
  const r = readHeader(packet, 'ChatCreateRoom', 7);
  const isPublic = readBool(r);
  const isModerated = readBool(r);
  const ownerName = r.text();
  const roomName = r.text();
  const roomTitle = r.text();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatCreateRoom',
    isPublic,
    isModerated,
    ownerName,
    roomName,
    roomTitle,
    sequence,
  };
}

export function encodeChatCreateRoom(input) {
  const {
    isPublic,
    isModerated,
    ownerName,
    roomName,
    roomTitle,
    sequence,
  } = requireObject(input);
  return encMessage(
    'ChatCreateRoom',
    encBool(isPublic),
    encBool(isModerated),
    encText(ownerName),
    encText(roomName),
    encText(roomTitle),
    encU32(assertU32(sequence)),
  );
}

// ChatOnCreateRoom.cpp:12-35: resultCode, roomData, sequence.
export function parseChatOnCreateRoom(packet) {
  const r = readHeader(packet, 'ChatOnCreateRoom', 4);
  const resultCode = r.u32();
  const roomData = readRoomData(r);
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnCreateRoom',
    resultCode,
    roomData,
    sequence,
  };
}

// --- 2. ChatDestroyRoom / ChatOnDestroyRoom ---

// ChatDestroyRoom.cpp:12-31: roomId, sequence.
export function parseChatDestroyRoom(packet) {
  const r = readHeader(packet, 'ChatDestroyRoom', 3);
  const roomId = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatDestroyRoom',
    roomId,
    sequence,
  };
}

export function encodeChatDestroyRoom(input) {
  const { roomId, sequence } = requireObject(input);
  return encMessage('ChatDestroyRoom', encU32(assertU32(roomId)), encU32(assertU32(sequence)));
}

// ChatOnDestroyRoom.cpp:12-39: destroyer, resultCode, roomId, sequence.
export function parseChatOnDestroyRoom(packet) {
  const r = readHeader(packet, 'ChatOnDestroyRoom', 5);
  const destroyer = readAvatarId(r);
  const resultCode = r.u32();
  const roomId = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnDestroyRoom',
    destroyer,
    resultCode,
    roomId,
    sequence,
  };
}

// --- 3. ChatEnterRoom / ChatEnterRoomById ---

// ChatEnterRoom.cpp:12-31: sequence, roomName.
export function parseChatEnterRoom(packet) {
  const r = readHeader(packet, 'ChatEnterRoom', 3);
  const sequence = r.u32();
  const roomName = r.text();
  assertEnd(r);
  return {
    type: 'ChatEnterRoom',
    sequence,
    roomName,
  };
}

export function encodeChatEnterRoom(input) {
  const { sequence, roomName } = requireObject(input);
  return encMessage('ChatEnterRoom', encU32(assertU32(sequence)), encText(roomName));
}

// ChatEnterRoomById.cpp:12-35: sequence, roomId, roomName.
export function parseChatEnterRoomById(packet) {
  const r = readHeader(packet, 'ChatEnterRoomById', 4);
  const sequence = r.u32();
  const roomId = r.u32();
  const roomName = r.text();
  assertEnd(r);
  return {
    type: 'ChatEnterRoomById',
    sequence,
    roomId,
    roomName,
  };
}

export function encodeChatEnterRoomById(input) {
  const { sequence, roomId, roomName } = requireObject(input);
  return encMessage(
    'ChatEnterRoomById',
    encU32(assertU32(sequence)),
    encU32(assertU32(roomId)),
    encText(roomName),
  );
}

// --- 4. ChatSendToRoom / ChatOnSendRoomMessage ---

// ChatSendToRoom.cpp:12-38: message (wide), outOfBand (wide), roomId, sequence.
export function parseChatSendToRoom(packet) {
  const r = readHeader(packet, 'ChatSendToRoom', 5);
  const message = r.wide();
  const outOfBand = r.wide();
  const roomId = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatSendToRoom',
    message,
    outOfBand,
    roomId,
    sequence,
  };
}

export function encodeChatSendToRoom(input) {
  const { message, outOfBand = '', roomId, sequence } = requireObject(input);
  return encMessage(
    'ChatSendToRoom',
    encWide(message),
    encWide(outOfBand),
    encU32(assertU32(roomId)),
    encU32(assertU32(sequence)),
  );
}

// ChatOnSendRoomMessage.cpp:12-31: result, sequence.
export function parseChatOnSendRoomMessage(packet) {
  const r = readHeader(packet, 'ChatOnSendRoomMessage', 3);
  const result = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnSendRoomMessage',
    result,
    sequence,
  };
}

// --- 5. ChatQueryRoom / ChatRequestRoomList ---

// ChatQueryRoom.cpp:12-31: sequence, roomName.
export function parseChatQueryRoom(packet) {
  const r = readHeader(packet, 'ChatQueryRoom', 3);
  const sequence = r.u32();
  const roomName = r.text();
  assertEnd(r);
  return {
    type: 'ChatQueryRoom',
    sequence,
    roomName,
  };
}

export function encodeChatQueryRoom(input) {
  const { sequence, roomName } = requireObject(input);
  return encMessage('ChatQueryRoom', encU32(assertU32(sequence)), encText(roomName));
}

// ChatRequestRoomList.cpp:12-23: 0 variables (memberCount = 1).
export function parseChatRequestRoomList(packet) {
  const r = readHeader(packet, 'ChatRequestRoomList', 1);
  assertEnd(r);
  return { type: 'ChatRequestRoomList' };
}

export function encodeChatRequestRoomList() {
  return encMessage('ChatRequestRoomList');
}

// --- 6. ChatAddModeratorToRoom / ChatOnAddModeratorToRoom ---

// ChatAddModeratorToRoom.cpp:13-36: avatarId, roomName, sequenceId.
export function parseChatAddModeratorToRoom(packet) {
  const r = readHeader(packet, 'ChatAddModeratorToRoom', 4);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  const sequenceId = r.u32();
  assertEnd(r);
  return {
    type: 'ChatAddModeratorToRoom',
    avatarId,
    roomName,
    sequenceId,
  };
}

export function encodeChatAddModeratorToRoom(input) {
  const { avatarId, roomName, sequenceId } = requireObject(input);
  return encMessage(
    'ChatAddModeratorToRoom',
    encAvatarId(avatarId),
    encText(roomName),
    encU32(assertU32(sequenceId)),
  );
}

// ChatOnAddModeratorToRoom.cpp:13-44: avatarId, granterId, resultCode, roomName, sequenceId.
export function parseChatOnAddModeratorToRoom(packet) {
  const r = readHeader(packet, 'ChatOnAddModeratorToRoom', 6);
  const avatarId = readAvatarId(r);
  const granterId = readAvatarId(r);
  const resultCode = r.u32();
  const roomName = r.text();
  const sequenceId = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnAddModeratorToRoom',
    avatarId,
    granterId,
    resultCode,
    roomName,
    sequenceId,
  };
}

// --- 7. ChatRemoveModeratorFromRoom / ChatOnRemoveModeratorFromRoom ---

// ChatRemoveModeratorFromRoom.cpp:13-36: avatarId, roomName, sequenceId.
export function parseChatRemoveModeratorFromRoom(packet) {
  const r = readHeader(packet, 'ChatRemoveModeratorFromRoom', 4);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  const sequenceId = r.u32();
  assertEnd(r);
  return {
    type: 'ChatRemoveModeratorFromRoom',
    avatarId,
    roomName,
    sequenceId,
  };
}

export function encodeChatRemoveModeratorFromRoom(input) {
  const { avatarId, roomName, sequenceId } = requireObject(input);
  return encMessage(
    'ChatRemoveModeratorFromRoom',
    encAvatarId(avatarId),
    encText(roomName),
    encU32(assertU32(sequenceId)),
  );
}

// ChatOnRemoveModeratorFromRoom.cpp:13-44: avatarId, removerId, resultCode, roomName, sequenceId.
export function parseChatOnRemoveModeratorFromRoom(packet) {
  const r = readHeader(packet, 'ChatOnRemoveModeratorFromRoom', 6);
  const avatarId = readAvatarId(r);
  const removerId = readAvatarId(r);
  const resultCode = r.u32();
  const roomName = r.text();
  const sequenceId = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnRemoveModeratorFromRoom',
    avatarId,
    removerId,
    resultCode,
    roomName,
    sequenceId,
  };
}

// --- 8. ChatKickAvatarFromRoom / ChatOnKickAvatarFromRoom ---

// ChatKickAvatarFromRoom.cpp:14-36: avatarId, roomName (NO sequence).
export function parseChatKickAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatKickAvatarFromRoom', 3);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  assertEnd(r);
  return {
    type: 'ChatKickAvatarFromRoom',
    avatarId,
    roomName,
  };
}

export function encodeChatKickAvatarFromRoom(input) {
  const { avatarId, roomName } = requireObject(input);
  return encMessage('ChatKickAvatarFromRoom', encAvatarId(avatarId), encText(roomName));
}

// ChatOnKickAvatarFromRoom.cpp:13-40: avatarId, removerId, resultCode, roomName (NO sequence).
export function parseChatOnKickAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatOnKickAvatarFromRoom', 5);
  const avatarId = readAvatarId(r);
  const removerId = readAvatarId(r);
  const resultCode = r.u32();
  const roomName = r.text();
  assertEnd(r);
  return {
    type: 'ChatOnKickAvatarFromRoom',
    avatarId,
    removerId,
    resultCode,
    roomName,
  };
}

// --- 9. ChatBanAvatarFromRoom / ChatOnBanAvatarFromRoom ---

// ChatBanAvatarFromRoom.cpp:12-34: avatarId, roomName, sequence.
export function parseChatBanAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatBanAvatarFromRoom', 4);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatBanAvatarFromRoom',
    avatarId,
    roomName,
    sequence,
  };
}

export function encodeChatBanAvatarFromRoom(input) {
  const { avatarId, roomName, sequence } = requireObject(input);
  return encMessage(
    'ChatBanAvatarFromRoom',
    encAvatarId(avatarId),
    encText(roomName),
    encU32(assertU32(sequence)),
  );
}

// ChatOnBanAvatarFromRoom.cpp:12-43: roomName, banner, bannee, result, sequence.
export function parseChatOnBanAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatOnBanAvatarFromRoom', 6);
  const roomName = r.text();
  const banner = readAvatarId(r);
  const bannee = readAvatarId(r);
  const result = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnBanAvatarFromRoom',
    roomName,
    banner,
    bannee,
    result,
    sequence,
  };
}

// --- 10. ChatUnbanAvatarFromRoom / ChatOnUnbanAvatarFromRoom ---

// ChatUnbanAvatarFromRoom.cpp:12-34: avatarId, roomName, sequence.
export function parseChatUnbanAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatUnbanAvatarFromRoom', 4);
  const avatarId = readAvatarId(r);
  const roomName = r.text();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatUnbanAvatarFromRoom',
    avatarId,
    roomName,
    sequence,
  };
}

export function encodeChatUnbanAvatarFromRoom(input) {
  const { avatarId, roomName, sequence } = requireObject(input);
  return encMessage(
    'ChatUnbanAvatarFromRoom',
    encAvatarId(avatarId),
    encText(roomName),
    encU32(assertU32(sequence)),
  );
}

// ChatOnUnbanAvatarFromRoom.cpp:12-43: roomName, banner, bannee, result, sequence.
export function parseChatOnUnbanAvatarFromRoom(packet) {
  const r = readHeader(packet, 'ChatOnUnbanAvatarFromRoom', 6);
  const roomName = r.text();
  const banner = readAvatarId(r);
  const bannee = readAvatarId(r);
  const result = r.u32();
  const sequence = r.u32();
  assertEnd(r);
  return {
    type: 'ChatOnUnbanAvatarFromRoom',
    roomName,
    banner,
    bannee,
    result,
    sequence,
  };
}

const PARSERS_BY_OPCODE = new Map([
  [OPCODES.ChatCreateRoom, parseChatCreateRoom],
  [OPCODES.ChatOnCreateRoom, parseChatOnCreateRoom],
  [OPCODES.ChatDestroyRoom, parseChatDestroyRoom],
  [OPCODES.ChatOnDestroyRoom, parseChatOnDestroyRoom],
  [OPCODES.ChatEnterRoom, parseChatEnterRoom],
  [OPCODES.ChatEnterRoomById, parseChatEnterRoomById],
  [OPCODES.ChatSendToRoom, parseChatSendToRoom],
  [OPCODES.ChatOnSendRoomMessage, parseChatOnSendRoomMessage],
  [OPCODES.ChatQueryRoom, parseChatQueryRoom],
  [OPCODES.ChatRequestRoomList, parseChatRequestRoomList],
  [OPCODES.ChatAddModeratorToRoom, parseChatAddModeratorToRoom],
  [OPCODES.ChatOnAddModeratorToRoom, parseChatOnAddModeratorToRoom],
  [OPCODES.ChatRemoveModeratorFromRoom, parseChatRemoveModeratorFromRoom],
  [OPCODES.ChatOnRemoveModeratorFromRoom, parseChatOnRemoveModeratorFromRoom],
  [OPCODES.ChatKickAvatarFromRoom, parseChatKickAvatarFromRoom],
  [OPCODES.ChatOnKickAvatarFromRoom, parseChatOnKickAvatarFromRoom],
  [OPCODES.ChatBanAvatarFromRoom, parseChatBanAvatarFromRoom],
  [OPCODES.ChatOnBanAvatarFromRoom, parseChatOnBanAvatarFromRoom],
  [OPCODES.ChatUnbanAvatarFromRoom, parseChatUnbanAvatarFromRoom],
  [OPCODES.ChatOnUnbanAvatarFromRoom, parseChatOnUnbanAvatarFromRoom],
]);

export function parseChatRoomMessage(packet) {
  const r = createReader(packet);
  r.u16(); // memberCount checked by concrete parser
  const cmd = r.u32();
  const parser = PARSERS_BY_OPCODE.get(cmd);
  if (!parser) return null;
  return parser(r.packet);
}

function createRoomRecord(path) {
  return {
    id: null,
    roomType: null,
    moderated: false,
    path,
    owner: null,
    creator: null,
    title: '',
    moderators: new Map(),
    invitees: new Map(),
    members: new Map(),
    banned: new Map(),
  };
}

function cloneRoomRecord(room) {
  return {
    id: room.id,
    roomType: room.roomType,
    moderated: room.moderated,
    path: room.path,
    owner: room.owner ? cloneAvatarId(room.owner) : null,
    creator: room.creator ? cloneAvatarId(room.creator) : null,
    title: room.title,
    moderators: [...room.moderators.values()].map(cloneAvatarId),
    invitees: [...room.invitees.values()].map(cloneAvatarId),
    members: [...room.members.values()].map(cloneAvatarId),
    banned: [...room.banned.values()].map(cloneAvatarId),
  };
}

// Pure state model for chat room directory, moderators, invitees, members, and bans.
// Uses Maps internally so arbitrary room/avatar strings cannot pollute prototypes.
export class ChatRoomStateModel {
  #roomsByPath = new Map();
  #roomPathById = new Map();
  #sendResults = new Map();
  #maxRooms;
  #maxSendResults;
  #maxPerRoom;

  constructor(options) {
    const { maxRooms = 1024, maxSendResults = 1024, maxPerRoom = 2048 } =
      options && typeof options === 'object' ? options : {};
    this.#maxRooms = Number.isInteger(maxRooms) && maxRooms > 0 ? maxRooms : 1024;
    this.#maxSendResults = Number.isInteger(maxSendResults) && maxSendResults > 0 ? maxSendResults : 1024;
    this.#maxPerRoom = Number.isInteger(maxPerRoom) && maxPerRoom > 0 ? maxPerRoom : 2048;
  }

  #evictOldestRoomIfNeeded() {
    while (this.#roomsByPath.size > this.#maxRooms) {
      const [oldestPath, oldestRoom] = this.#roomsByPath.entries().next().value;
      this.#roomsByPath.delete(oldestPath);
      if (oldestRoom.id !== null && this.#roomPathById.get(oldestRoom.id) === oldestPath) {
        this.#roomPathById.delete(oldestRoom.id);
      }
    }
  }

  #ensureRoom(path) {
    let room = this.#roomsByPath.get(path);
    if (!room) {
      room = createRoomRecord(path);
      this.#roomsByPath.set(path, room);
      this.#evictOldestRoomIfNeeded();
    }
    return room;
  }

  receive(packet) {
    const message = parseChatRoomMessage(packet);
    if (message) this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message !== 'object') return false;
    switch (message.type) {
      case 'ChatOnCreateRoom': {
        if (message.resultCode !== CHATRESULT_SUCCESS) return true;
        const data = message.roomData;
        if (
          !data ||
          typeof data !== 'object' ||
          typeof data.path !== 'string' ||
          !isValidAvatar(data.owner) ||
          !isValidAvatar(data.creator) ||
          !Array.isArray(data.moderators) ||
          !Array.isArray(data.invitees)
        ) {
          return false;
        }
        const prevPathForId = this.#roomPathById.get(data.id);
        if (prevPathForId !== undefined && prevPathForId !== data.path) {
          this.#roomsByPath.delete(prevPathForId);
        }
        const existing = this.#roomsByPath.get(data.path);
        const room = existing ?? createRoomRecord(data.path);
        if (room.id !== null && room.id !== data.id) {
          this.#roomPathById.delete(room.id);
        }
        room.id = data.id;
        room.roomType = data.roomType;
        room.moderated = data.moderated;
        room.path = data.path;
        room.owner = cloneAvatarId(data.owner);
        room.creator = cloneAvatarId(data.creator);
        room.title = data.title;
        room.moderators = new Map();
        for (let i = 0; i < data.moderators.length; i += 1) {
          if (!Object.hasOwn(data.moderators, i)) continue;
          const a = data.moderators[i];
          if (isValidAvatar(a)) setBoundedMap(room.moderators, avatarKey(a), cloneAvatarId(a), this.#maxPerRoom);
        }
        room.invitees = new Map();
        for (let i = 0; i < data.invitees.length; i += 1) {
          if (!Object.hasOwn(data.invitees, i)) continue;
          const a = data.invitees[i];
          if (isValidAvatar(a)) setBoundedMap(room.invitees, avatarKey(a), cloneAvatarId(a), this.#maxPerRoom);
        }
        this.#roomsByPath.set(data.path, room);
        this.#roomPathById.set(data.id, data.path);
        this.#evictOldestRoomIfNeeded();
        return true;
      }
      case 'ChatOnDestroyRoom': {
        if (message.resultCode !== CHATRESULT_SUCCESS) return true;
        const path = this.#roomPathById.get(message.roomId);
        if (path !== undefined) {
          this.#roomPathById.delete(message.roomId);
          this.#roomsByPath.delete(path);
        }
        return true;
      }
      case 'ChatOnSendRoomMessage': {
        this.#sendResults.delete(message.sequence);
        this.#sendResults.set(message.sequence, message.result);
        while (this.#sendResults.size > this.#maxSendResults) {
          this.#sendResults.delete(this.#sendResults.keys().next().value);
        }
        return true;
      }
      case 'ChatOnAddModeratorToRoom': {
        if (message.resultCode !== CHATRESULT_SUCCESS) return true;
        if (typeof message.roomName !== 'string' || !isValidAvatar(message.avatarId)) return false;
        const room = this.#ensureRoom(message.roomName);
        setBoundedMap(room.moderators, avatarKey(message.avatarId), cloneAvatarId(message.avatarId), this.#maxPerRoom);
        return true;
      }
      case 'ChatOnRemoveModeratorFromRoom': {
        if (message.resultCode !== CHATRESULT_SUCCESS) return true;
        if (typeof message.roomName !== 'string' || !isValidAvatar(message.avatarId)) return false;
        const room = this.#roomsByPath.get(message.roomName);
        if (room) room.moderators.delete(avatarKey(message.avatarId));
        return true;
      }
      case 'ChatOnKickAvatarFromRoom': {
        if (message.resultCode !== CHATRESULT_SUCCESS) return true;
        if (typeof message.roomName !== 'string' || !isValidAvatar(message.avatarId)) return false;
        const room = this.#roomsByPath.get(message.roomName);
        if (room) room.members.delete(avatarKey(message.avatarId));
        return true;
      }
      case 'ChatOnBanAvatarFromRoom': {
        if (message.result !== CHATRESULT_SUCCESS) return true;
        if (typeof message.roomName !== 'string' || !isValidAvatar(message.bannee)) return false;
        const room = this.#ensureRoom(message.roomName);
        const key = avatarKey(message.bannee);
        setBoundedMap(room.banned, key, cloneAvatarId(message.bannee), this.#maxPerRoom);
        room.members.delete(key);
        return true;
      }
      case 'ChatOnUnbanAvatarFromRoom': {
        if (message.result !== CHATRESULT_SUCCESS) return true;
        if (typeof message.roomName !== 'string' || !isValidAvatar(message.bannee)) return false;
        const room = this.#roomsByPath.get(message.roomName);
        if (room) room.banned.delete(avatarKey(message.bannee));
        return true;
      }
      case 'ChatCreateRoom':
      case 'ChatDestroyRoom':
      case 'ChatEnterRoom':
      case 'ChatEnterRoomById':
      case 'ChatSendToRoom':
      case 'ChatQueryRoom':
      case 'ChatRequestRoomList':
      case 'ChatAddModeratorToRoom':
      case 'ChatRemoveModeratorFromRoom':
      case 'ChatKickAvatarFromRoom':
      case 'ChatBanAvatarFromRoom':
      case 'ChatUnbanAvatarFromRoom':
        return true;
      default:
        return false;
    }
  }

  addMember(roomPath, avatarId) {
    if (!isValidAvatar(avatarId)) throw invalidError();
    const room = this.#ensureRoom(assertString(roomPath));
    setBoundedMap(room.members, avatarKey(avatarId), cloneAvatarId(avatarId), this.#maxPerRoom);
  }

  removeMember(roomPath, avatarId) {
    if (!isValidAvatar(avatarId)) return;
    const room = this.#roomsByPath.get(roomPath);
    if (room) room.members.delete(avatarKey(avatarId));
  }

  getRoom(pathOrId) {
    const path = typeof pathOrId === 'number' ? this.#roomPathById.get(pathOrId) : pathOrId;
    if (path === undefined) return null;
    const room = this.#roomsByPath.get(path);
    return room ? cloneRoomRecord(room) : null;
  }

  listRooms() {
    return [...this.#roomsByPath.values()].map(cloneRoomRecord);
  }

  getModerators(roomPath) {
    const room = this.#roomsByPath.get(roomPath);
    return room ? [...room.moderators.values()].map(cloneAvatarId) : [];
  }

  getBanned(roomPath) {
    const room = this.#roomsByPath.get(roomPath);
    return room ? [...room.banned.values()].map(cloneAvatarId) : [];
  }

  getMembers(roomPath) {
    const room = this.#roomsByPath.get(roomPath);
    return room ? [...room.members.values()].map(cloneAvatarId) : [];
  }

  isModerator(roomPath, avatarId) {
    if (!isValidAvatar(avatarId)) return false;
    const room = this.#roomsByPath.get(roomPath);
    return room ? room.moderators.has(avatarKey(avatarId)) : false;
  }

  isBanned(roomPath, avatarId) {
    if (!isValidAvatar(avatarId)) return false;
    const room = this.#roomsByPath.get(roomPath);
    return room ? room.banned.has(avatarKey(avatarId)) : false;
  }

  isMember(roomPath, avatarId) {
    if (!isValidAvatar(avatarId)) return false;
    const room = this.#roomsByPath.get(roomPath);
    return room ? room.members.has(avatarKey(avatarId)) : false;
  }

  getSendResult(sequence) {
    return this.#sendResults.has(sequence) ? this.#sendResults.get(sequence) : null;
  }

  snapshot() {
    return {
      roomCount: this.#roomsByPath.size,
      roomPaths: [...this.#roomsByPath.keys()],
      sendResultCount: this.#sendResults.size,
    };
  }
}
