import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  CHAT_ROOM_MESSAGE_NAMES,
  CHATRESULT_SUCCESS,
  CHAT_ROOM_TYPES,
  ChatRoomStateModel,
  parseChatRoomMessage,
  parseChatCreateRoom,
  encodeChatCreateRoom,
  parseChatOnCreateRoom,
  parseChatDestroyRoom,
  encodeChatDestroyRoom,
  parseChatOnDestroyRoom,
  parseChatEnterRoom,
  encodeChatEnterRoom,
  parseChatEnterRoomById,
  encodeChatEnterRoomById,
  parseChatSendToRoom,
  encodeChatSendToRoom,
  parseChatOnSendRoomMessage,
  parseChatQueryRoom,
  encodeChatQueryRoom,
  parseChatRequestRoomList,
  encodeChatRequestRoomList,
  parseChatAddModeratorToRoom,
  encodeChatAddModeratorToRoom,
  parseChatOnAddModeratorToRoom,
  parseChatRemoveModeratorFromRoom,
  encodeChatRemoveModeratorFromRoom,
  parseChatOnRemoveModeratorFromRoom,
  parseChatKickAvatarFromRoom,
  encodeChatKickAvatarFromRoom,
  parseChatOnKickAvatarFromRoom,
  parseChatBanAvatarFromRoom,
  encodeChatBanAvatarFromRoom,
  parseChatOnBanAvatarFromRoom,
  parseChatUnbanAvatarFromRoom,
  encodeChatUnbanAvatarFromRoom,
  parseChatOnUnbanAvatarFromRoom,
} from '../lib/parity/chat-room-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n & 0xff);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n | 0);
  return b;
};
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const avatar = ({ gameCode, cluster, name }) => cat(str(gameCode), str(cluster), str(name));
const avatarVec = (list) => cat(i32(list.length), ...list.map(avatar));
const roomData = ({
  id,
  roomType,
  moderated,
  path,
  owner,
  creator,
  title,
  moderators,
  invitees,
}) =>
  cat(
    u32(id),
    u32(roomType),
    u8(moderated), // ChatRoomDataArchive.cpp:23 puts moderated 3rd
    str(path),
    avatar(owner),
    avatar(creator),
    wide(title),
    avatarVec(moderators),
    avatarVec(invitees),
  );
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function expectLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    label ?? `expected LoginError("${code}")`,
  );
}

const OWNER = { gameCode: 'SWG', cluster: 'Bria', name: 'luke' };
const MOD = { gameCode: 'SWG', cluster: 'Bria', name: 'leia' };
const USER = { gameCode: 'SWG', cluster: 'Bria', name: 'han' };
const ROOM_PATH = 'SWG.Bria.Chat.Cantina';

function makeSamples() {
  const sampleRoom = {
    id: 42,
    roomType: CHAT_ROOM_TYPES.public,
    moderated: 1,
    path: ROOM_PATH,
    owner: OWNER,
    creator: OWNER,
    title: 'Mos Eisley Cantina \u2605',
    moderators: [OWNER],
    invitees: [USER],
  };

  return [
    {
      name: 'ChatCreateRoom',
      parser: parseChatCreateRoom,
      packet: encodeChatCreateRoom({
        isPublic: true,
        isModerated: false,
        ownerName: 'luke',
        roomName: ROOM_PATH,
        roomTitle: 'Cantina',
        sequence: 1,
      }),
    },
    {
      name: 'ChatOnCreateRoom',
      parser: parseChatOnCreateRoom,
      packet: msg('ChatOnCreateRoom', u32(CHATRESULT_SUCCESS), roomData(sampleRoom), u32(1)),
    },
    {
      name: 'ChatDestroyRoom',
      parser: parseChatDestroyRoom,
      packet: encodeChatDestroyRoom({ roomId: 42, sequence: 2 }),
    },
    {
      name: 'ChatOnDestroyRoom',
      parser: parseChatOnDestroyRoom,
      packet: msg('ChatOnDestroyRoom', avatar(OWNER), u32(CHATRESULT_SUCCESS), u32(42), u32(2)),
    },
    {
      name: 'ChatEnterRoom',
      parser: parseChatEnterRoom,
      packet: encodeChatEnterRoom({ sequence: 3, roomName: ROOM_PATH }),
    },
    {
      name: 'ChatEnterRoomById',
      parser: parseChatEnterRoomById,
      packet: encodeChatEnterRoomById({ sequence: 4, roomId: 42, roomName: ROOM_PATH }),
    },
    {
      name: 'ChatSendToRoom',
      parser: parseChatSendToRoom,
      packet: encodeChatSendToRoom({
        message: 'Hello there!',
        outOfBand: 'oob\u0001data',
        roomId: 42,
        sequence: 5,
      }),
    },
    {
      name: 'ChatOnSendRoomMessage',
      parser: parseChatOnSendRoomMessage,
      packet: msg('ChatOnSendRoomMessage', u32(CHATRESULT_SUCCESS), u32(5)),
    },
    {
      name: 'ChatQueryRoom',
      parser: parseChatQueryRoom,
      packet: encodeChatQueryRoom({ sequence: 6, roomName: ROOM_PATH }),
    },
    {
      name: 'ChatRequestRoomList',
      parser: parseChatRequestRoomList,
      packet: encodeChatRequestRoomList(),
    },
    {
      name: 'ChatAddModeratorToRoom',
      parser: parseChatAddModeratorToRoom,
      packet: encodeChatAddModeratorToRoom({ avatarId: MOD, roomName: ROOM_PATH, sequenceId: 7 }),
    },
    {
      name: 'ChatOnAddModeratorToRoom',
      parser: parseChatOnAddModeratorToRoom,
      packet: msg(
        'ChatOnAddModeratorToRoom',
        avatar(MOD),
        avatar(OWNER),
        u32(CHATRESULT_SUCCESS),
        str(ROOM_PATH),
        u32(7),
      ),
    },
    {
      name: 'ChatRemoveModeratorFromRoom',
      parser: parseChatRemoveModeratorFromRoom,
      packet: encodeChatRemoveModeratorFromRoom({
        avatarId: MOD,
        roomName: ROOM_PATH,
        sequenceId: 8,
      }),
    },
    {
      name: 'ChatOnRemoveModeratorFromRoom',
      parser: parseChatOnRemoveModeratorFromRoom,
      packet: msg(
        'ChatOnRemoveModeratorFromRoom',
        avatar(MOD),
        avatar(OWNER),
        u32(CHATRESULT_SUCCESS),
        str(ROOM_PATH),
        u32(8),
      ),
    },
    {
      name: 'ChatKickAvatarFromRoom',
      parser: parseChatKickAvatarFromRoom,
      packet: encodeChatKickAvatarFromRoom({ avatarId: USER, roomName: ROOM_PATH }),
    },
    {
      name: 'ChatOnKickAvatarFromRoom',
      parser: parseChatOnKickAvatarFromRoom,
      packet: msg(
        'ChatOnKickAvatarFromRoom',
        avatar(USER),
        avatar(MOD),
        u32(CHATRESULT_SUCCESS),
        str(ROOM_PATH),
      ),
    },
    {
      name: 'ChatBanAvatarFromRoom',
      parser: parseChatBanAvatarFromRoom,
      packet: encodeChatBanAvatarFromRoom({ avatarId: USER, roomName: ROOM_PATH, sequence: 9 }),
    },
    {
      name: 'ChatOnBanAvatarFromRoom',
      parser: parseChatOnBanAvatarFromRoom,
      packet: msg(
        'ChatOnBanAvatarFromRoom',
        str(ROOM_PATH),
        avatar(MOD),
        avatar(USER),
        u32(CHATRESULT_SUCCESS),
        u32(9),
      ),
    },
    {
      name: 'ChatUnbanAvatarFromRoom',
      parser: parseChatUnbanAvatarFromRoom,
      packet: encodeChatUnbanAvatarFromRoom({
        avatarId: USER,
        roomName: ROOM_PATH,
        sequence: 10,
      }),
    },
    {
      name: 'ChatOnUnbanAvatarFromRoom',
      parser: parseChatOnUnbanAvatarFromRoom,
      packet: msg(
        'ChatOnUnbanAvatarFromRoom',
        str(ROOM_PATH),
        avatar(MOD),
        avatar(USER),
        u32(CHATRESULT_SUCCESS),
        u32(10),
      ),
    },
  ];
}

test('CHAT_ROOM_MESSAGE_NAMES has all 20 unique opcodes and no overlap with voice/list messages', () => {
  assert.equal(CHAT_ROOM_MESSAGE_NAMES.length, 20);
  assert.ok(Object.isFrozen(CHAT_ROOM_MESSAGE_NAMES));
  assert.equal(new Set(CHAT_ROOM_MESSAGE_NAMES.map(opcode)).size, 20);
  for (const excluded of [
    'ChatFriendsListUpdate',
    'ChatRoomList',
    'ChatQueryRoomResults',
    'ChatOnEnteredRoom',
    'ChatOnLeaveRoom',
    'VCBroadcastMessage',
  ]) {
    assert.ok(!CHAT_ROOM_MESSAGE_NAMES.includes(excluded));
  }
});

test('all 20 decoders and 12 encoders match exact C++ wire order', () => {
  const samples = makeSamples();
  assert.equal(samples.length, 20);

  for (const sample of samples) {
    const viaDispatch = parseChatRoomMessage(sample.packet);
    const viaDirect = sample.parser(sample.packet);
    assert.deepEqual(viaDispatch, viaDirect, sample.name);
    assert.equal(viaDispatch.type, sample.name);
  }

  // Verify exact raw wire order for reversed/subtle messages
  const rawEnter = msg('ChatEnterRoom', u32(77), str('SWG.Bria.General'));
  assert.deepEqual([...encodeChatEnterRoom({ sequence: 77, roomName: 'SWG.Bria.General' })], [...rawEnter]);

  const rawDestroy = msg('ChatDestroyRoom', u32(99), u32(88));
  assert.deepEqual([...encodeChatDestroyRoom({ roomId: 99, sequence: 88 })], [...rawDestroy]);

  const rawSend = msg('ChatSendToRoom', wide('hi'), wide(''), u32(12), u32(34));
  assert.deepEqual([...encodeChatSendToRoom({ message: 'hi', roomId: 12, sequence: 34 })], [...rawSend]);

  const rawKick = msg('ChatKickAvatarFromRoom', avatar(USER), str(ROOM_PATH));
  assert.deepEqual([...encodeChatKickAvatarFromRoom({ avatarId: USER, roomName: ROOM_PATH })], [...rawKick]);

  const rawBanOn = msg(
    'ChatOnBanAvatarFromRoom',
    str(ROOM_PATH),
    avatar(MOD),
    avatar(USER),
    u32(0),
    u32(9),
  );
  assert.deepEqual(parseChatOnBanAvatarFromRoom(rawBanOn), {
    type: 'ChatOnBanAvatarFromRoom',
    roomName: ROOM_PATH,
    banner: MOD,
    bannee: USER,
    result: 0,
    sequence: 9,
  });

  const rawCreate = parseChatOnCreateRoom(samples[1].packet);
  assert.equal(rawCreate.roomData.moderated, true);
  assert.equal(rawCreate.roomData.roomType, CHAT_ROOM_TYPES.public);
  assert.equal(rawCreate.roomData.title, 'Mos Eisley Cantina \u2605');
  assert.deepEqual(rawCreate.roomData.moderators, [OWNER]);
  assert.deepEqual(rawCreate.roomData.invitees, [USER]);
});

test('ChatRoomStateModel tracks room directory, moderators, members, bans, and failure codes', () => {
  const model = new ChatRoomStateModel();
  const samples = new Map(makeSamples().map((s) => [s.name, s.packet]));

  model.receive(samples.get('ChatOnCreateRoom'));
  assert.equal(model.listRooms().length, 1);
  assert.equal(model.getRoom(42).path, ROOM_PATH);
  assert.equal(model.isModerator(ROOM_PATH, OWNER), true);
  assert.equal(model.isModerator(ROOM_PATH, MOD), false);

  // Mutation isolation
  const fetched = model.getRoom(ROOM_PATH);
  fetched.moderators.push(USER);
  assert.equal(model.getModerators(ROOM_PATH).length, 1);

  // Membership + moderator add
  model.addMember(ROOM_PATH, USER);
  assert.equal(model.isMember(ROOM_PATH, USER), true);
  model.receive(samples.get('ChatOnAddModeratorToRoom'));
  assert.equal(model.isModerator(ROOM_PATH, MOD), true);

  // Failed resultCode must NOT mutate room state
  const failedRemove = msg(
    'ChatOnRemoveModeratorFromRoom',
    avatar(MOD),
    avatar(OWNER),
    u32(16), // ERR_ROOM_NOPRIVILEGES
    str(ROOM_PATH),
    u32(99),
  );
  model.receive(failedRemove);
  assert.equal(model.isModerator(ROOM_PATH, MOD), true);

  // Successful remove mod, kick, ban, unban
  model.receive(samples.get('ChatOnRemoveModeratorFromRoom'));
  assert.equal(model.isModerator(ROOM_PATH, MOD), false);

  model.receive(samples.get('ChatOnKickAvatarFromRoom'));
  assert.equal(model.isMember(ROOM_PATH, USER), false);

  model.addMember(ROOM_PATH, USER);
  model.receive(
    msg(
      'ChatOnBanAvatarFromRoom',
      str(ROOM_PATH),
      avatar(MOD),
      avatar(USER),
      u32(16), // ERR_ROOM_NOPRIVILEGES
      u32(99),
    ),
  );
  assert.equal(model.isBanned(ROOM_PATH, USER), false);
  assert.equal(model.isMember(ROOM_PATH, USER), true);
  model.receive(samples.get('ChatOnBanAvatarFromRoom'));
  assert.equal(model.isBanned(ROOM_PATH, USER), true);
  assert.equal(model.isMember(ROOM_PATH, USER), false);

  model.receive(samples.get('ChatOnUnbanAvatarFromRoom'));
  assert.equal(model.isBanned(ROOM_PATH, USER), false);

  // Send result recorded
  model.receive(samples.get('ChatOnSendRoomMessage'));
  assert.equal(model.getSendResult(5), CHATRESULT_SUCCESS);
  assert.equal(model.getSendResult(999), null);

  // Failed destroy preserves room; successful destroy deletes it
  model.receive(msg('ChatOnDestroyRoom', avatar(USER), u32(16), u32(42), u32(11)));
  assert.equal(model.getRoom(42).path, ROOM_PATH);
  model.receive(samples.get('ChatOnDestroyRoom'));
  assert.equal(model.getRoom(42), null);
  assert.equal(model.listRooms().length, 0);

  // Prototype-pollution safety for room names
  model.receive(
    msg('ChatOnAddModeratorToRoom', avatar(MOD), avatar(OWNER), u32(0), str('__proto__'), u32(1)),
  );
  assert.equal(model.isModerator('__proto__', MOD), true);
  assert.equal(({}).moderators, undefined);
});

test('adversarial truncation, trailing bytes, header tampering, and encoder validation', () => {
  for (const sample of makeSamples()) {
    for (let len = 0; len < sample.packet.length; len += 1) {
      expectLoginError(
        () => parseChatRoomMessage(sample.packet.subarray(0, len)),
        'protocol',
        `${sample.name} truncated at ${len}`,
      );
    }
    expectLoginError(
      () => parseChatRoomMessage(cat(sample.packet, u8(0))),
      'protocol',
      `${sample.name} trailing byte`,
    );
    const badMembers = Buffer.from(sample.packet);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    expectLoginError(() => sample.parser(badMembers), 'protocol', `${sample.name} bad memberCount`);
  }

  // Invalid bool in ChatCreateRoom
  expectLoginError(
    () =>
      parseChatCreateRoom(
        msg('ChatCreateRoom', u8(2), u8(0), str('a'), str('b'), str('c'), u32(1)),
      ),
    'protocol',
  );

  // Negative / forged moderator count in ChatRoomData
  expectLoginError(
    () =>
      parseChatOnCreateRoom(
        msg(
          'ChatOnCreateRoom',
          u32(0),
          cat(
            u32(1),
            u32(0),
            u8(0),
            str('r'),
            avatar(OWNER),
            avatar(OWNER),
            wide('t'),
            i32(-1),
            i32(0),
          ),
          u32(1),
        ),
      ),
    'protocol',
  );

  // Unknown opcode returns null
  assert.equal(parseChatRoomMessage(msg('ChatFriendsListUpdate')), null);

  // Invalid encoder args throw LoginError('invalidMessage')
  expectLoginError(
    () => encodeChatDestroyRoom({ roomId: -1, sequence: 0 }),
    'invalidMessage',
  );
  expectLoginError(
    () =>
      encodeChatCreateRoom({
        isPublic: 'yes',
        isModerated: false,
        ownerName: 'a',
        roomName: 'b',
        roomTitle: 'c',
        sequence: 1,
      }),
    'invalidMessage',
  );
  expectLoginError(
    () => encodeChatKickAvatarFromRoom({ avatarId: { name: 123 }, roomName: 'r' }),
    'invalidMessage',
  );

  // Deterministic PRNG fuzz across all 20 opcodes
  let seed = 0x2468ace1;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  for (let i = 0; i < 600; i += 1) {
    const name = CHAT_ROOM_MESSAGE_NAMES[i % CHAT_ROOM_MESSAGE_NAMES.length];
    const body = Buffer.alloc(i % 64);
    for (let j = 0; j < body.length; j += 1) body[j] = nextByte();
    const pkt = cat(u16((i % 10) + 1), u32(opcode(name)), body);
    try {
      parseChatRoomMessage(pkt);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('accepts plain Uint8Array views including non-zero byteOffset', () => {
  const pkt = encodeChatRequestRoomList();
  const backing = new Uint8Array(pkt.length + 4);
  backing.fill(0xff);
  backing.set(pkt, 2);
  const view = backing.subarray(2, 2 + pkt.length);
  assert.equal(Buffer.isBuffer(view), false);
  assert.deepEqual(parseChatRoomMessage(view), { type: 'ChatRequestRoomList' });
  assert.deepEqual(parseChatRequestRoomList(view), { type: 'ChatRequestRoomList' });

  const create = encodeChatCreateRoom({
    isPublic: true,
    isModerated: false,
    ownerName: 'luke',
    roomName: 'SWG.Basilisk.Chat.Test',
    roomTitle: 'Test',
    sequence: 7,
  });
  assert.deepEqual(
    parseChatCreateRoom(new Uint8Array(create)),
    parseChatCreateRoom(create),
  );
});

test('ChatRoomStateModel matches ChatAvatarId case-insensitively per _stricmp', () => {
  const model = new ChatRoomStateModel();
  const path = 'SWG.Basilisk.Chat.CaseTest';
  const upper = { gameCode: 'SWG', cluster: 'Basilisk', name: 'Luke' };
  const lower = { gameCode: 'swg', cluster: 'basilisk', name: 'luke' };
  const admin = { gameCode: 'SWG', cluster: 'Basilisk', name: 'Admin' };

  model.apply({
    type: 'ChatOnAddModeratorToRoom',
    avatarId: upper,
    granterId: admin,
    resultCode: CHATRESULT_SUCCESS,
    roomName: path,
    sequenceId: 1,
  });
  assert.equal(model.isModerator(path, lower), true);

  model.apply({
    type: 'ChatOnRemoveModeratorFromRoom',
    avatarId: lower,
    removerId: admin,
    resultCode: CHATRESULT_SUCCESS,
    roomName: path,
    sequenceId: 2,
  });
  assert.equal(model.isModerator(path, upper), false);

  model.addMember(path, upper);
  assert.equal(model.isMember(path, lower), true);
  model.apply({
    type: 'ChatOnBanAvatarFromRoom',
    roomName: path,
    banner: admin,
    bannee: lower,
    result: CHATRESULT_SUCCESS,
    sequence: 3,
  });
  assert.equal(model.isMember(path, upper), false);
  assert.equal(model.isBanned(path, upper), true);

  model.apply({
    type: 'ChatOnUnbanAvatarFromRoom',
    roomName: path,
    banner: admin,
    bannee: upper,
    result: CHATRESULT_SUCCESS,
    sequence: 4,
  });
  assert.equal(model.isBanned(path, lower), false);
});
