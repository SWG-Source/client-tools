import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  CHAT_SOCIAL_MESSAGE_NAMES,
  parseChatSocialMessage,
  parseChatInviteAvatarToRoom,
  encodeChatInviteAvatarToRoom,
  parseChatOnInviteToRoom,
  parseChatInviteGroupMembersToRoom,
  encodeChatInviteGroupMembersToRoom,
  parseChatInviteGroupToRoom,
  encodeChatInviteGroupToRoom,
  parseChatOnInviteGroupToRoom,
  parseChatOnReceiveRoomInvitation,
  parseChatOnSendRoomInvitation,
  parseChatOnUninviteFromRoom,
  parseChatPutAvatarInRoom,
  encodeChatPutAvatarInRoom,
  parseChatRemoveAvatarFromRoom,
  encodeChatRemoveAvatarFromRoom,
  parseChatChangeFriendStatus,
  encodeChatChangeFriendStatus,
  parseChatOnChangeFriendStatus,
  parseChatChangeIgnoreStatus,
  encodeChatChangeIgnoreStatus,
  parseChatOnChangeIgnoreStatus,
  parseChatRequestLog,
  encodeChatRequestLog,
  parseChatOnRequestLog,
  parseChatOnConnectAvatar,
  parseChatServerStatus,
} from '../lib/parity/chat-social-messages.js';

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
const id64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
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
const logEntry = ({ from, to, channel, message, time }) =>
  cat(wide(from), wide(to), wide(channel), wide(message), i32(time));
const autoArray = (items) => cat(u32(items.length), ...items);
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function expectLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    label ?? `expected LoginError("${code}")`,
  );
}

const LUKE = { gameCode: 'SWG', cluster: 'Bria', name: 'luke' };
const LEIA = { gameCode: 'SWG', cluster: 'Bria', name: 'leia' };
const ROOM = 'SWG.Bria.Chat.RebelBase';

function makeSamples() {
  return [
    {
      name: 'ChatInviteAvatarToRoom',
      parser: parseChatInviteAvatarToRoom,
      packet: encodeChatInviteAvatarToRoom({ avatarId: LEIA, roomName: ROOM }),
    },
    {
      name: 'ChatOnInviteToRoom',
      parser: parseChatOnInviteToRoom,
      packet: msg('ChatOnInviteToRoom', str(ROOM), avatar(LUKE), avatar(LEIA), u32(0)),
    },
    {
      name: 'ChatInviteGroupMembersToRoom',
      parser: parseChatInviteGroupMembersToRoom,
      packet: encodeChatInviteGroupMembersToRoom({
        invitorNetworkId: '1001',
        groupLeaderId: LUKE,
        roomName: ROOM,
        invitedMembers: ['2002', '9007199254740993'],
      }),
    },
    {
      name: 'ChatInviteGroupToRoom',
      parser: parseChatInviteGroupToRoom,
      packet: encodeChatInviteGroupToRoom({ avatarId: LUKE, roomName: ROOM }),
    },
    {
      name: 'ChatOnInviteGroupToRoom',
      parser: parseChatOnInviteGroupToRoom,
      packet: msg('ChatOnInviteGroupToRoom', str(ROOM), avatar(LUKE), avatar(LEIA), u32(0)),
    },
    {
      name: 'ChatOnReceiveRoomInvitation',
      parser: parseChatOnReceiveRoomInvitation,
      packet: msg('ChatOnReceiveRoomInvitation', avatar(LUKE), str(ROOM)),
    },
    {
      name: 'ChatOnSendRoomInvitation',
      parser: parseChatOnSendRoomInvitation,
      packet: msg('ChatOnSendRoomInvitation', u32(0), u32(55)),
    },
    {
      name: 'ChatOnUninviteFromRoom',
      parser: parseChatOnUninviteFromRoom,
      packet: msg('ChatOnUninviteFromRoom', str(ROOM), avatar(LUKE), avatar(LEIA), u32(0), u32(56)),
    },
    {
      name: 'ChatPutAvatarInRoom',
      parser: parseChatPutAvatarInRoom,
      packet: encodeChatPutAvatarInRoom({
        avatarName: 'luke',
        roomName: ROOM,
        forceCreate: true,
        createPrivate: false,
      }),
    },
    {
      name: 'ChatRemoveAvatarFromRoom',
      parser: parseChatRemoveAvatarFromRoom,
      packet: encodeChatRemoveAvatarFromRoom({ avatarId: LEIA, roomName: ROOM }),
    },
    {
      name: 'ChatChangeFriendStatus',
      parser: parseChatChangeFriendStatus,
      packet: encodeChatChangeFriendStatus({
        characterName: LUKE,
        friendName: LEIA,
        sequence: 12,
        add: true,
      }),
    },
    {
      name: 'ChatOnChangeFriendStatus',
      parser: parseChatOnChangeFriendStatus,
      packet: msg(
        'ChatOnChangeFriendStatus',
        id64('1001'),
        avatar(LEIA),
        u32(12),
        u8(1),
        u32(0),
      ),
    },
    {
      name: 'ChatChangeIgnoreStatus',
      parser: parseChatChangeIgnoreStatus,
      packet: encodeChatChangeIgnoreStatus({
        characterName: LUKE,
        friendName: LEIA,
        sequence: 13,
        ignore: false,
      }),
    },
    {
      name: 'ChatOnChangeIgnoreStatus',
      parser: parseChatOnChangeIgnoreStatus,
      packet: msg(
        'ChatOnChangeIgnoreStatus',
        id64('1001'),
        avatar(LEIA),
        u32(13),
        u8(0),
        u32(0),
      ),
    },
    {
      name: 'ChatRequestLog',
      parser: parseChatRequestLog,
      packet: encodeChatRequestLog({ player: 'Luke \u2605', sequence: 14 }),
    },
    {
      name: 'ChatOnRequestLog',
      parser: parseChatOnRequestLog,
      packet: msg(
        'ChatOnRequestLog',
        autoArray([
          logEntry({
            from: 'Luke',
            to: 'Leia',
            channel: 'tell',
            message: 'May the Force be with you',
            time: 1700000000,
          }),
        ]),
        u32(14),
      ),
    },
    {
      name: 'ChatOnConnectAvatar',
      parser: parseChatOnConnectAvatar,
      packet: msg('ChatOnConnectAvatar'),
    },
    {
      name: 'ChatServerStatus',
      parser: parseChatServerStatus,
      packet: msg('ChatServerStatus', u8(1)),
    },
  ];
}

test('CHAT_SOCIAL_MESSAGE_NAMES contains all 18 unique opcodes with zero overlap', () => {
  assert.equal(CHAT_SOCIAL_MESSAGE_NAMES.length, 18);
  assert.ok(Object.isFrozen(CHAT_SOCIAL_MESSAGE_NAMES));
  assert.equal(new Set(CHAT_SOCIAL_MESSAGE_NAMES.map(opcode)).size, 18);
  for (const excluded of [
    'ChatAddFriend',
    'ChatOnAddFriend',
    'ChatRemoveFriend',
    'ChatGetFriendsList',
    'ChatGetIgnoreList',
    'ChatDeletePersistentMessage',
    'ChatDeleteAllPersistentMessages',
    'ChatCreateRoom',
    'ChatRoomList',
  ]) {
    assert.ok(!CHAT_SOCIAL_MESSAGE_NAMES.includes(excluded));
  }
});

test('all 18 decoders and 8 encoders match exact C++ wire order', () => {
  const samples = makeSamples();
  assert.equal(samples.length, 18);

  const parsed = new Map();
  for (const sample of samples) {
    const viaDispatch = parseChatSocialMessage(sample.packet);
    const viaDirect = sample.parser(sample.packet);
    assert.deepEqual(viaDispatch, viaDirect, sample.name);
    assert.equal(viaDispatch.type, sample.name);
    parsed.set(sample.name, viaDispatch);
  }

  assert.deepEqual(parsed.get('ChatInviteGroupMembersToRoom').invitedMembers, [
    '2002',
    '9007199254740993',
  ]);
  assert.deepEqual(parsed.get('ChatOnChangeFriendStatus'), {
    type: 'ChatOnChangeFriendStatus',
    character: '1001',
    friendName: LEIA,
    sequence: 12,
    add: true,
    resultCode: 0,
  });
  assert.deepEqual(parsed.get('ChatOnChangeIgnoreStatus'), {
    type: 'ChatOnChangeIgnoreStatus',
    character: '1001',
    ignoreName: LEIA,
    sequence: 13,
    ignore: false,
    resultCode: 0,
  });
  assert.deepEqual(parsed.get('ChatOnRequestLog'), {
    type: 'ChatOnRequestLog',
    logEntries: [
      {
        from: 'Luke',
        to: 'Leia',
        channel: 'tell',
        message: 'May the Force be with you',
        time: 1700000000,
      },
    ],
    sequence: 14,
  });
  assert.deepEqual(parsed.get('ChatServerStatus'), { type: 'ChatServerStatus', status: true });

  // Verify raw bytes of reversed/mixed-type messages
  assert.deepEqual(
    [...encodeChatPutAvatarInRoom({ avatarName: 'a', roomName: 'r', forceCreate: true })],
    [...msg('ChatPutAvatarInRoom', str('a'), str('r'), u8(1), u8(0))],
  );
  assert.deepEqual(
    [...encodeChatRequestLog({ player: 'p', sequence: 9 })],
    [...msg('ChatRequestLog', wide('p'), u32(9))],
  );
});

test('adversarial truncation, trailing bytes, header tampering, and invalid inputs fail strictly', () => {
  for (const sample of makeSamples()) {
    for (let len = 0; len < sample.packet.length; len += 1) {
      expectLoginError(
        () => parseChatSocialMessage(sample.packet.subarray(0, len)),
        'protocol',
        `${sample.name} truncated at ${len}`,
      );
    }
    expectLoginError(
      () => parseChatSocialMessage(cat(sample.packet, u8(0))),
      'protocol',
      `${sample.name} trailing byte`,
    );
    const badMembers = Buffer.from(sample.packet);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    expectLoginError(() => sample.parser(badMembers), 'protocol', `${sample.name} bad memberCount`);
  }

  // Invalid bool bytes
  expectLoginError(() => parseChatServerStatus(msg('ChatServerStatus', u8(2))), 'protocol');
  expectLoginError(
    () => parseChatPutAvatarInRoom(msg('ChatPutAvatarInRoom', str('a'), str('r'), u8(9), u8(0))),
    'protocol',
  );
  expectLoginError(
    () =>
      parseChatOnChangeFriendStatus(
        msg('ChatOnChangeFriendStatus', id64('1'), avatar(LEIA), u32(1), u8(2), u32(0)),
      ),
    'protocol',
  );

  // Forged huge AutoArray counts
  expectLoginError(
    () => parseChatOnRequestLog(msg('ChatOnRequestLog', u32(0xffffffff), u32(1))),
    'protocol',
  );
  expectLoginError(
    () =>
      parseChatInviteGroupMembersToRoom(
        msg('ChatInviteGroupMembersToRoom', id64('1'), avatar(LUKE), str(ROOM), u32(50000)),
      ),
    'protocol',
  );

  // Unknown opcode returns null
  assert.equal(parseChatSocialMessage(msg('ChatAddFriend')), null);

  // Non-Uint8Array input throws protocol error
  expectLoginError(() => parseChatSocialMessage('bad'), 'protocol');

  // Invalid encoder args throw LoginError('invalidMessage')
  expectLoginError(() => encodeChatRequestLog({ player: 123, sequence: 1 }), 'invalidMessage');
  expectLoginError(
    () =>
      encodeChatChangeFriendStatus({
        characterName: LUKE,
        friendName: LEIA,
        sequence: -1,
        add: true,
      }),
    'invalidMessage',
  );
  expectLoginError(
    () =>
      encodeChatInviteGroupMembersToRoom({
        invitorNetworkId: 'not-a-bigint',
        groupLeaderId: LUKE,
        roomName: ROOM,
        invitedMembers: [],
      }),
    'invalidMessage',
  );
  expectLoginError(
    () =>
      encodeChatPutAvatarInRoom({
        avatarName: 'a',
        roomName: 'r',
        forceCreate: 1,
        createPrivate: false,
      }),
    'invalidMessage',
  );

  // Deterministic PRNG fuzz across all 18 opcodes
  let seed = 0x9e3779b9;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  for (let i = 0; i < 540; i += 1) {
    const name = CHAT_SOCIAL_MESSAGE_NAMES[i % CHAT_SOCIAL_MESSAGE_NAMES.length];
    const body = Buffer.alloc(i % 64);
    for (let j = 0; j < body.length; j += 1) body[j] = nextByte();
    const pkt = cat(u16((i % 10) + 1), u32(opcode(name)), body);
    try {
      parseChatSocialMessage(pkt);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});
