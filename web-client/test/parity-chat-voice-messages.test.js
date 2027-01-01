import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  CHAT_VOICE_MESSAGE_NAMES,
  CHAT_VOICE_OPCODES,
  VOICE_CHANNEL_FLAGS,
  VOICE_GET_ACCOUNT_RESULT,
  VOICE_STATUS_CODES,
  CHAT_ROOM_TYPE,
  CHAT_RESULT_SUCCESS,
  encodeVoiceChatInvite,
  encodeVoiceChatKick,
  parseChatVoiceMessage,
  parseVCBroadcastMessage,
  parseVoiceChatChannelInfo,
  parseVoiceChatInvite,
  parseVoiceChatKick,
  parseVoiceChatOnGetAccount,
  parseVoiceChatOnGetChannel,
  parseVoiceChatStatus,
  parseChatRoomList,
  parseChatQueryRoomResults,
  parseChatOnCreateRoom,
  parseChatOnDestroyRoom,
  parseChatOnEnteredRoom,
  parseChatOnLeaveRoom,
  parseChatFriendsListUpdate,
  parseChatOnGetFriendsList,
  parseChatOnGetIgnoreList,
  parseChatOnChangeFriendStatus,
  parseChatOnChangeIgnoreStatus,
  ChatVoiceStateModel,
} from '../lib/parity/chat-voice-messages.js';

class Writer {
  chunks = [];
  byte(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
    return this;
  }
  bool(v) {
    return this.byte(v ? 1 : 0);
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v);
    this.chunks.push(b);
    return this;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0);
    this.chunks.push(b);
    return this;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v);
    this.chunks.push(b);
    return this;
  }
  id(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64LE(BigInt(v));
    this.chunks.push(b);
    return this;
  }
  text(s) {
    const bytes = Buffer.from(s, 'utf8');
    if (bytes.length < 65535) {
      this.u16(bytes.length);
    } else {
      this.u16(65535).u32(bytes.length);
    }
    this.chunks.push(bytes);
    return this;
  }
  wide(s) {
    const bytes = Buffer.from(s, 'utf16le');
    this.u32(bytes.length / 2);
    this.chunks.push(bytes);
    return this;
  }
  avatar(a) {
    return this.text(a.gameCode).text(a.cluster).text(a.name);
  }
  roomData(room) {
    this.u32(room.id)
      .u32(room.roomType)
      .byte(room.moderated ? 1 : 0)
      .text(room.path)
      .avatar(room.owner)
      .avatar(room.creator)
      .wide(room.title)
      .i32(room.moderators.length);
    for (const m of room.moderators) this.avatar(m);
    this.i32(room.invitees.length);
    for (const i of room.invitees) this.avatar(i);
    return this;
  }
  header(name, memberCount) {
    return this.u16(memberCount).u32(opcode(name));
  }
  build() {
    return Buffer.concat(this.chunks);
  }
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertStrictBoundaries(parser, packet, label) {
  for (let len = 0; len < packet.length; len++) {
    assertProtocolError(
      () => parser(packet.subarray(0, len)),
      `${label}: truncation at ${len}/${packet.length} must throw`,
    );
  }
  assertProtocolError(
    () => parser(Buffer.concat([packet, Buffer.from([0xaa])])),
    `${label}: trailing byte must throw`,
  );
  for (const delta of [-1, 1]) {
    const bad = Buffer.from(packet);
    bad.writeUInt16LE((bad.readUInt16LE(0) + delta) & 0xffff, 0);
    assertProtocolError(
      () => parser(bad),
      `${label}: memberCount ${delta > 0 ? '+1' : '-1'} must throw`,
    );
  }
}

const AV_LUKE = { gameCode: 'SWG', cluster: 'Basilisk', name: 'luke' };
const AV_LEIA = { gameCode: 'SWG', cluster: 'Basilisk', name: 'leia' };
const AV_VADER = { gameCode: 'SWG', cluster: 'Basilisk', name: 'vader' };

const SAMPLE_ROOM = {
  id: 42,
  roomType: CHAT_ROOM_TYPE.CHAT_ROOM_PRIVATE,
  moderated: true,
  path: 'SWG.Basilisk.Chat.Jedi',
  owner: AV_LUKE,
  creator: AV_LEIA,
  title: 'Jedi Council',
  moderators: [AV_LUKE],
  invitees: [AV_LEIA],
};

test('CHAT_VOICE_MESSAGE_NAMES and CHAT_VOICE_OPCODES expose all 18 unique messages', () => {
  assert.equal(CHAT_VOICE_MESSAGE_NAMES.length, 18);
  assert.equal(Object.isFrozen(CHAT_VOICE_MESSAGE_NAMES), true);
  assert.equal(Object.isFrozen(CHAT_VOICE_OPCODES), true);
  assert.equal(new Set(Object.values(CHAT_VOICE_OPCODES)).size, 18);
  for (const name of CHAT_VOICE_MESSAGE_NAMES) {
    assert.equal(CHAT_VOICE_OPCODES[name], opcode(name));
  }
});

test('decodes all 7 voice chat messages and round-trips client encoders', () => {
  const bcast = new Writer().header('VCBroadcastMessage', 2).text('Voice maintenance in 5m').build();
  assert.deepEqual(parseVCBroadcastMessage(bcast), {
    type: 'VCBroadcastMessage',
    opcode: CHAT_VOICE_OPCODES.VCBroadcastMessage,
    text: 'Voice maintenance in 5m',
  });
  assertStrictBoundaries(parseVCBroadcastMessage, bcast, 'VCBroadcastMessage');

  const flags =
    VOICE_CHANNEL_FLAGS.CIF_AutoJoin |
    VOICE_CHANNEL_FLAGS.CIF_TargetModerator |
    VOICE_CHANNEL_FLAGS.CIF_ForcedShortlist;
  const chInfo = new Writer()
    .header('VoiceChatChannelInfo', 7)
    .u32(flags)
    .text('guild_123')
    .text('Guild Voice')
    .text('sip:confctl-guild@voice.example')
    .text('secret')
    .text('Welcome!')
    .build();
  assert.deepEqual(parseVoiceChatChannelInfo(chInfo), {
    type: 'VoiceChatChannelInfo',
    opcode: CHAT_VOICE_OPCODES.VoiceChatChannelInfo,
    flags,
    channelName: 'guild_123',
    displayName: 'Guild Voice',
    channelUri: 'sip:confctl-guild@voice.example',
    channelPassword: 'secret',
    announceText: 'Welcome!',
    isLeaveChannelCommand: false,
    isAutoJoin: true,
    channelExists: true,
    targetIsModerator: true,
    forcedShortlist: true,
  });
  assertStrictBoundaries(parseVoiceChatChannelInfo, chInfo, 'VoiceChatChannelInfo');

  const invite = encodeVoiceChatInvite({
    requester: '1001',
    channelName: 'group_7',
    inviteeId: '2002',
    inviteeName: 'Han',
    channelUri: 'sip:group_7@voice.example',
  });
  assert.deepEqual(parseVoiceChatInvite(invite), {
    type: 'VoiceChatInvite',
    opcode: CHAT_VOICE_OPCODES.VoiceChatInvite,
    requester: '1001',
    channelName: 'group_7',
    inviteeId: '2002',
    inviteeName: 'Han',
    channelUri: 'sip:group_7@voice.example',
  });
  assertStrictBoundaries(parseVoiceChatInvite, invite, 'VoiceChatInvite');

  const kick = encodeVoiceChatKick({
    requester: '1001',
    channelName: 'group_7',
    kickeeId: '3003',
    kickeeName: 'Greedo',
  });
  assert.deepEqual(parseVoiceChatKick(kick), {
    type: 'VoiceChatKick',
    opcode: CHAT_VOICE_OPCODES.VoiceChatKick,
    requester: '1001',
    channelName: 'group_7',
    kickeeId: '3003',
    kickeeName: 'Greedo',
  });
  assertStrictBoundaries(parseVoiceChatKick, kick, 'VoiceChatKick');

  const acct = new Writer()
    .header('VoiceChatOnGetAccount', 5)
    .u32(VOICE_GET_ACCOUNT_RESULT.GAR_SUCCESS)
    .text('voice_user')
    .text('pass')
    .text('voice.example')
    .build();
  assert.deepEqual(parseVoiceChatOnGetAccount(acct), {
    type: 'VoiceChatOnGetAccount',
    opcode: CHAT_VOICE_OPCODES.VoiceChatOnGetAccount,
    result: 0,
    resultName: 'GAR_SUCCESS',
    ok: true,
    loginName: 'voice_user',
    password: 'pass',
    connectionServerAddress: 'voice.example',
  });
  assertStrictBoundaries(parseVoiceChatOnGetAccount, acct, 'VoiceChatOnGetAccount');

  const getCh = new Writer()
    .header('VoiceChatOnGetChannel', 7)
    .text('my_room')
    .text('sip:my_room@voice.example')
    .text('pw')
    .bool(true)
    .bool(false)
    .bool(true)
    .build();
  assert.deepEqual(parseVoiceChatOnGetChannel(getCh), {
    type: 'VoiceChatOnGetChannel',
    opcode: CHAT_VOICE_OPCODES.VoiceChatOnGetChannel,
    roomName: 'my_room',
    uri: 'sip:my_room@voice.example',
    password: 'pw',
    isPublic: true,
    persistent: false,
    success: true,
  });
  assertStrictBoundaries(parseVoiceChatOnGetChannel, getCh, 'VoiceChatOnGetChannel');

  // Strict bool rejects byte > 1
  const badBool = Buffer.from(getCh);
  badBool[badBool.length - 1] = 2;
  assertProtocolError(() => parseVoiceChatOnGetChannel(badBool), 'bool byte > 1 must throw');

  const status = new Writer()
    .header('VoiceChatStatus', 2)
    .u32(VOICE_STATUS_CODES.SC_VoiceEnabled)
    .build();
  assert.deepEqual(parseVoiceChatStatus(status), {
    type: 'VoiceChatStatus',
    opcode: CHAT_VOICE_OPCODES.VoiceChatStatus,
    status: 0,
    statusName: 'SC_VoiceEnabled',
  });
  assertStrictBoundaries(parseVoiceChatStatus, status, 'VoiceChatStatus');
  assert.equal(
    parseVoiceChatStatus(new Writer().header('VoiceChatStatus', 2).u32(99).build()).statusName,
    'Unknown',
  );
});

test('decodes all chat room messages with exact ChatRoomDataArchive field order', () => {
  const roomList = new Writer()
    .header('ChatRoomList', 2)
    .u32(1)
    .roomData(SAMPLE_ROOM)
    .build();
  assert.deepEqual(parseChatRoomList(roomList), {
    type: 'ChatRoomList',
    opcode: CHAT_VOICE_OPCODES.ChatRoomList,
    rooms: [SAMPLE_ROOM],
  });
  assertStrictBoundaries(parseChatRoomList, roomList, 'ChatRoomList');

  const query = new Writer()
    .header('ChatQueryRoomResults', 7)
    .u32(1).avatar(AV_LUKE)
    .u32(1).avatar(AV_LEIA)
    .u32(1).avatar(AV_LUKE)
    .u32(1).avatar(AV_VADER)
    .u32(77)
    .roomData(SAMPLE_ROOM)
    .build();
  assert.deepEqual(parseChatQueryRoomResults(query), {
    type: 'ChatQueryRoomResults',
    opcode: CHAT_VOICE_OPCODES.ChatQueryRoomResults,
    avatars: [AV_LUKE],
    invitees: [AV_LEIA],
    moderators: [AV_LUKE],
    banned: [AV_VADER],
    sequence: 77,
    roomData: SAMPLE_ROOM,
  });
  assertStrictBoundaries(parseChatQueryRoomResults, query, 'ChatQueryRoomResults');

  const create = new Writer()
    .header('ChatOnCreateRoom', 4)
    .u32(CHAT_RESULT_SUCCESS)
    .roomData(SAMPLE_ROOM)
    .u32(88)
    .build();
  assert.deepEqual(parseChatOnCreateRoom(create), {
    type: 'ChatOnCreateRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnCreateRoom,
    resultCode: 0,
    ok: true,
    roomData: SAMPLE_ROOM,
    sequence: 88,
  });
  assertStrictBoundaries(parseChatOnCreateRoom, create, 'ChatOnCreateRoom');

  const destroy = new Writer()
    .header('ChatOnDestroyRoom', 5)
    .avatar(AV_LUKE)
    .u32(0)
    .u32(42)
    .u32(89)
    .build();
  assert.deepEqual(parseChatOnDestroyRoom(destroy), {
    type: 'ChatOnDestroyRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnDestroyRoom,
    destroyer: AV_LUKE,
    resultCode: 0,
    ok: true,
    roomId: 42,
    sequence: 89,
  });
  assertStrictBoundaries(parseChatOnDestroyRoom, destroy, 'ChatOnDestroyRoom');

  const entered = new Writer()
    .header('ChatOnEnteredRoom', 5)
    .avatar(AV_LEIA)
    .u32(0)
    .u32(42)
    .u32(90)
    .build();
  assert.deepEqual(parseChatOnEnteredRoom(entered), {
    type: 'ChatOnEnteredRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnEnteredRoom,
    characterName: AV_LEIA,
    result: 0,
    ok: true,
    roomId: 42,
    sequence: 90,
  });
  assertStrictBoundaries(parseChatOnEnteredRoom, entered, 'ChatOnEnteredRoom');

  const leave = new Writer()
    .header('ChatOnLeaveRoom', 5)
    .avatar(AV_LEIA)
    .u32(0)
    .u32(42)
    .u32(91)
    .build();
  assert.deepEqual(parseChatOnLeaveRoom(leave), {
    type: 'ChatOnLeaveRoom',
    opcode: CHAT_VOICE_OPCODES.ChatOnLeaveRoom,
    characterName: AV_LEIA,
    resultCode: 0,
    ok: true,
    roomId: 42,
    sequence: 91,
  });
  assertStrictBoundaries(parseChatOnLeaveRoom, leave, 'ChatOnLeaveRoom');

  // Negative signed moderator count inside ChatRoomData must be rejected
  const negMod = new Writer()
    .header('ChatRoomList', 2)
    .u32(1)
    .u32(1).u32(0).byte(0).text('p').avatar(AV_LUKE).avatar(AV_LUKE).wide('t')
    .i32(-1)
    .i32(0)
    .build();
  assertProtocolError(() => parseChatRoomList(negMod), 'negative ChatRoomData moderator count must throw');
});

test('decodes all friend and ignore messages strictly', () => {
  const fUpdate = new Writer()
    .header('ChatFriendsListUpdate', 3)
    .avatar(AV_LEIA)
    .bool(true)
    .build();
  assert.deepEqual(parseChatFriendsListUpdate(fUpdate), {
    type: 'ChatFriendsListUpdate',
    opcode: CHAT_VOICE_OPCODES.ChatFriendsListUpdate,
    characterName: AV_LEIA,
    isOnline: true,
  });
  assertStrictBoundaries(parseChatFriendsListUpdate, fUpdate, 'ChatFriendsListUpdate');

  const fList = new Writer()
    .header('ChatOnGetFriendsList', 3)
    .id('555')
    .u32(1).avatar(AV_LEIA)
    .build();
  assert.deepEqual(parseChatOnGetFriendsList(fList), {
    type: 'ChatOnGetFriendsList',
    opcode: CHAT_VOICE_OPCODES.ChatOnGetFriendsList,
    character: '555',
    friends: [AV_LEIA],
  });
  assertStrictBoundaries(parseChatOnGetFriendsList, fList, 'ChatOnGetFriendsList');

  const iList = new Writer()
    .header('ChatOnGetIgnoreList', 3)
    .id('555')
    .u32(1).avatar(AV_VADER)
    .build();
  assert.deepEqual(parseChatOnGetIgnoreList(iList), {
    type: 'ChatOnGetIgnoreList',
    opcode: CHAT_VOICE_OPCODES.ChatOnGetIgnoreList,
    character: '555',
    ignores: [AV_VADER],
  });
  assertStrictBoundaries(parseChatOnGetIgnoreList, iList, 'ChatOnGetIgnoreList');

  const chFriend = new Writer()
    .header('ChatOnChangeFriendStatus', 6)
    .id('555')
    .avatar(AV_LUKE)
    .u32(12)
    .bool(true)
    .u32(0)
    .build();
  assert.deepEqual(parseChatOnChangeFriendStatus(chFriend), {
    type: 'ChatOnChangeFriendStatus',
    opcode: CHAT_VOICE_OPCODES.ChatOnChangeFriendStatus,
    character: '555',
    friendName: AV_LUKE,
    sequence: 12,
    add: true,
    resultCode: 0,
    ok: true,
  });
  assertStrictBoundaries(parseChatOnChangeFriendStatus, chFriend, 'ChatOnChangeFriendStatus');

  const chIgnore = new Writer()
    .header('ChatOnChangeIgnoreStatus', 6)
    .id('555')
    .avatar(AV_VADER)
    .u32(13)
    .bool(false)
    .u32(27)
    .build();
  assert.deepEqual(parseChatOnChangeIgnoreStatus(chIgnore), {
    type: 'ChatOnChangeIgnoreStatus',
    opcode: CHAT_VOICE_OPCODES.ChatOnChangeIgnoreStatus,
    character: '555',
    ignoreName: AV_VADER,
    sequence: 13,
    ignore: false,
    resultCode: 27,
    ok: false,
  });
  assertStrictBoundaries(parseChatOnChangeIgnoreStatus, chIgnore, 'ChatOnChangeIgnoreStatus');
});

test('encoder rejects invalid inputs', () => {
  assert.throws(
    () => encodeVoiceChatInvite({ requester: 'not-a-number', channelName: 'c', inviteeId: '1' }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  assert.throws(
    () => encodeVoiceChatKick({ requester: '1', channelName: 123, kickeeId: '2' }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  assert.throws(
    () => encodeVoiceChatKick({ requester: '1', channelName: 'c', kickeeId: (1n << 63n).toString() }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
});

test('ChatVoiceStateModel tracks rooms, friends, ignores, voice state, and isolates snapshots', () => {
  const model = new ChatVoiceStateModel();
  assert.equal(model.receive(new Writer().header('OtherMsg', 1).build()), null);

  model.receive(new Writer().header('ChatOnCreateRoom', 4).u32(0).roomData(SAMPLE_ROOM).u32(1).build());
  model.receive(new Writer().header('ChatOnEnteredRoom', 5).avatar(AV_LEIA).u32(0).u32(42).u32(2).build());
  assert.equal(model.getRoom(42).avatars.length, 1);

  // Case-insensitive ChatAvatarId leave
  model.receive(
    new Writer()
      .header('ChatOnLeaveRoom', 5)
      .avatar({ gameCode: 'swg', cluster: 'basilisk', name: 'LEIA' })
      .u32(0).u32(42).u32(3).build(),
  );
  assert.equal(model.getRoom(42).avatars.length, 0);

  model.receive(new Writer().header('ChatOnGetFriendsList', 3).id('555').u32(1).avatar(AV_LEIA).build());
  model.receive(new Writer().header('ChatFriendsListUpdate', 3).avatar({ gameCode: 'swg', cluster: 'basilisk', name: 'LEIA' }).bool(true).build());
  assert.equal(model.isFriend(AV_LEIA), true);
  assert.equal(model.snapshot().friends[0].isOnline, true);

  // Failed remove leaves friend intact; successful remove deletes it
  model.receive(new Writer().header('ChatOnChangeFriendStatus', 6).id('555').avatar(AV_LEIA).u32(4).bool(false).u32(8).build());
  assert.equal(model.isFriend(AV_LEIA), true);
  model.receive(new Writer().header('ChatOnChangeFriendStatus', 6).id('555').avatar(AV_LEIA).u32(5).bool(false).u32(0).build());
  assert.equal(model.isFriend(AV_LEIA), false);

  model.receive(new Writer().header('ChatOnChangeIgnoreStatus', 6).id('555').avatar(AV_VADER).u32(6).bool(true).u32(0).build());
  assert.equal(model.isIgnored({ gameCode: 'swg', cluster: 'basilisk', name: 'VADER' }), true);

  // Voice lifecycle
  model.receive(new Writer().header('VoiceChatStatus', 2).u32(0).build());
  model.receive(new Writer().header('VoiceChatOnGetAccount', 5).u32(0).text('u').text('p').text('host').build());
  model.receive(new Writer().header('VoiceChatOnGetAccount', 5).u32(1).text('u').text('p').text('host').build());
  assert.equal(model.snapshot().voice.account.ok, false);
  assert.equal(model.snapshot().voice.account.password, '');

  model.receive(new Writer().header('VoiceChatChannelInfo', 7).u32(VOICE_CHANNEL_FLAGS.CIF_AutoJoin).text('GuildChan').text('Guild').text('sip:g').text('').text('hi').build());
  assert.equal(model.getVoiceChannel('guildchan').autoJoin, true);
  model.receive(new Writer().header('VoiceChatChannelInfo', 7).u32(VOICE_CHANNEL_FLAGS.CIF_LeaveChannel).text('guildchan').text('').text('').text('').text('').build());
  assert.equal(model.getVoiceChannel('guildchan'), null);

  model.receive(encodeVoiceChatInvite({ requester: '1', channelName: 'g', inviteeId: '2', inviteeName: 'x' }));
  model.receive(encodeVoiceChatKick({ requester: '1', channelName: 'g', kickeeId: '3', kickeeName: 'y' }));
  model.receive(new Writer().header('VCBroadcastMessage', 2).text('Announcement').build());
  model.receive(new Writer().header('VCBroadcastMessage', 2).text('').build());

  model.receive(new Writer().header('ChatOnDestroyRoom', 5).avatar(AV_LUKE).u32(0).u32(42).u32(7).build());
  assert.equal(model.getRoom(42), null);

  const snap = model.snapshot();
  assert.deepEqual(snap.voice.broadcasts, ['Announcement']);
  assert.equal(snap.voice.invites.length, 1);
  assert.equal(snap.voice.kicks.length, 1);
  snap.voice.broadcasts.push('mutated');
  assert.equal(model.snapshot().voice.broadcasts.length, 1);

  model.reset();
  assert.deepEqual(model.snapshot().rooms, []);
  assert.deepEqual(model.snapshot().friends, []);
  assert.deepEqual(model.snapshot().ignores, []);
  assert.equal(model.snapshot().voice.status, null);
});

test('adversarial deterministic fuzzing across all 18 opcodes never throws unexpected errors', () => {
  let seed = 0x9e3779b9;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  const opcodes = Object.values(CHAT_VOICE_OPCODES);

  for (let i = 0; i < 900; i++) {
    const bodyLen = i % 72;
    const buf = Buffer.allocUnsafe(6 + bodyLen);
    buf.writeUInt16LE(i % 10, 0);
    buf.writeUInt32LE(opcodes[i % opcodes.length], 2);
    for (let j = 0; j < bodyLen; j++) buf[6 + j] = nextByte();

    try {
      const parsed = parseChatVoiceMessage(buf);
      assert.ok(parsed !== null);
      assert.ok(CHAT_VOICE_MESSAGE_NAMES.includes(parsed.type));
    } catch (err) {
      assert.ok(
        err instanceof LoginError && err.code === 'protocol',
        `Fuzz iteration ${i} threw unexpected error: ${err}`,
      );
    }
  }
});
