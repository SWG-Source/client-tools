import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import { CHAT_VOICE_MESSAGE_NAMES } from '../lib/parity/chat-voice-messages.js';
import { CHARACTER_MESSAGE_NAMES } from '../lib/parity/character-messages.js';
import {
  MAIL_MISC_MESSAGE_NAMES,
  MAIL_MISC_OPCODES,
  MAX_PERSISTENT_MESSAGE_SIZE,
  CHAT_SYSTEM_FLAGS,
  CHAT_MESSAGE_FROM_GAME_TYPE,
  VOICE_CHANNEL_COMMAND,
  encodeChatPersistentMessageToServer,
  encodeChatRequestPersistentMessage,
  encodeChatInstantMessageToCharacter,
  encodeVoiceChatGetChannel,
  encodeVoiceChatDeleteChannel,
  encodeVoiceChatChannelCommand,
  encodeVoiceChatRequestPersonalChannel,
  encodeVoiceChatRequestChannelInfo,
  parseMailMiscMessage,
  parseChatPersistentMessageToServer,
  parseChatPersistentMessageToClient,
  parseChatRequestPersistentMessage,
  parseChatOnSendPersistentMessage,
  parseChatInstantMessageToCharacter,
  parseChatInstantMessageToClient,
  parseChatOnSendInstantMessage,
  parseChatRoomMessage,
  parseChatSystemMessage,
  parseChatMessageFromGame,
  parseVoiceChatAddClientToChannel,
  parseVoiceChatRemoveClientFromChannel,
  parseVoiceChatGetChannel,
  parseVoiceChatDeleteChannel,
  parseVoiceChatChannelCommand,
  parseVoiceChatOnChannelCommand,
  parseVoiceChatRequestPersonalChannel,
  parseVoiceChatRequestChannelInfo,
} from '../lib/parity/mail-misc-messages.js';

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
    () => parser(Buffer.concat([packet, Buffer.from([0x5a])])),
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

const AV_LUKE = { gameCode: 'SWG', cluster: 'Basilisk', name: 'Luke' };
const AV_HAN = { gameCode: 'SWG', cluster: 'Basilisk', name: 'Han' };

test('MAIL_MISC_MESSAGE_NAMES has 18 unique messages with zero overlap with Waves 1-2', () => {
  assert.equal(MAIL_MISC_MESSAGE_NAMES.length, 18);
  assert.equal(Object.isFrozen(MAIL_MISC_MESSAGE_NAMES), true);
  assert.equal(new Set(Object.values(MAIL_MISC_OPCODES)).size, 18);
  const prior = new Set([...CHARACTER_MESSAGE_NAMES, ...CHAT_VOICE_MESSAGE_NAMES]);
  for (const name of MAIL_MISC_MESSAGE_NAMES) {
    assert.equal(prior.has(name), false, `Unexpected overlap for ${name}`);
    assert.equal(MAIL_MISC_OPCODES[name], opcode(name));
  }
});

test('round-trips and strictly validates persistent mail messages', () => {
  const toServer = encodeChatPersistentMessageToServer({
    sequence: 11,
    toCharacterName: AV_HAN,
    subject: 'Credits',
    message: 'Meet at Mos Eisley cantina.',
    outOfBand: '\x01wp',
  });
  assert.deepEqual(parseChatPersistentMessageToServer(toServer), {
    type: 'ChatPersistentMessageToServer',
    opcode: MAIL_MISC_OPCODES.ChatPersistentMessageToServer,
    message: 'Meet at Mos Eisley cantina.',
    outOfBand: '\x01wp',
    sequence: 11,
    subject: 'Credits',
    toCharacterName: AV_HAN,
  });
  assertStrictBoundaries(parseChatPersistentMessageToServer, toServer, 'ChatPersistentMessageToServer');

  assert.throws(
    () =>
      encodeChatPersistentMessageToServer({
        sequence: 1,
        toCharacterName: AV_HAN,
        subject: 'Too big',
        message: 'x'.repeat(MAX_PERSISTENT_MESSAGE_SIZE + 1),
      }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );

  const toClient = new Writer()
    .header('ChatPersistentMessageToClient', 2)
    .text('Han')
    .text('SWG')
    .text('Basilisk')
    .u32(9001)
    .bool(false)
    .wide('Hello there')
    .wide('Greeting')
    .wide('')
    .byte('N'.charCodeAt(0))
    .u32(1710000123)
    .build();
  assert.deepEqual(parseChatPersistentMessageToClient(toClient), {
    type: 'ChatPersistentMessageToClient',
    opcode: MAIL_MISC_OPCODES.ChatPersistentMessageToClient,
    fromCharacterName: 'Han',
    fromGameCode: 'SWG',
    fromServerCode: 'Basilisk',
    id: 9001,
    isHeader: false,
    message: 'Hello there',
    subject: 'Greeting',
    outOfBand: '',
    status: 78,
    statusChar: 'N',
    timeStamp: 1710000123,
  });
  assertStrictBoundaries(parseChatPersistentMessageToClient, toClient, 'ChatPersistentMessageToClient');

  // Signed negative status byte is preserved with statusChar = null
  const negStatus = new Writer()
    .header('ChatPersistentMessageToClient', 2)
    .text('a').text('b').text('c').u32(1).bool(true)
    .wide('').wide('s').wide('').byte(0xff).u32(0)
    .build();
  const negParsed = parseChatPersistentMessageToClient(negStatus);
  assert.equal(negParsed.status, -1);
  assert.equal(negParsed.statusChar, null);

  const req = encodeChatRequestPersistentMessage({ sequence: 21, messageId: 9001 });
  assert.deepEqual(parseChatRequestPersistentMessage(req), {
    type: 'ChatRequestPersistentMessage',
    opcode: MAIL_MISC_OPCODES.ChatRequestPersistentMessage,
    sequence: 21,
    messageId: 9001,
  });
  assertStrictBoundaries(parseChatRequestPersistentMessage, req, 'ChatRequestPersistentMessage');

  const onSend = new Writer().header('ChatOnSendPersistentMessage', 3).u32(0).u32(11).build();
  assert.deepEqual(parseChatOnSendPersistentMessage(onSend), {
    type: 'ChatOnSendPersistentMessage',
    opcode: MAIL_MISC_OPCODES.ChatOnSendPersistentMessage,
    result: 0,
    ok: true,
    sequence: 11,
  });
  assertStrictBoundaries(parseChatOnSendPersistentMessage, onSend, 'ChatOnSendPersistentMessage');
});

test('decodes IM, room, system, and game chat messages strictly', () => {
  const imToChar = encodeChatInstantMessageToCharacter({
    sequence: 33,
    characterName: AV_LUKE,
    message: 'On my way',
    outOfBand: '',
  });
  assert.deepEqual(parseChatInstantMessageToCharacter(imToChar), {
    type: 'ChatInstantMessageToCharacter',
    opcode: MAIL_MISC_OPCODES.ChatInstantMessageToCharacter,
    characterName: AV_LUKE,
    message: 'On my way',
    outOfBand: '',
    sequence: 33,
  });
  assertStrictBoundaries(parseChatInstantMessageToCharacter, imToChar, 'ChatInstantMessageToCharacter');

  const imToClient = new Writer()
    .header('ChatInstantMessageToClient', 4)
    .avatar(AV_HAN)
    .wide('Punch it!')
    .wide('')
    .build();
  assert.deepEqual(parseChatInstantMessageToClient(imToClient), {
    type: 'ChatInstantMessageToClient',
    opcode: MAIL_MISC_OPCODES.ChatInstantMessageToClient,
    fromName: AV_HAN,
    message: 'Punch it!',
    outOfBand: '',
  });
  assertStrictBoundaries(parseChatInstantMessageToClient, imToClient, 'ChatInstantMessageToClient');

  const onIm = new Writer().header('ChatOnSendInstantMessage', 3).u32(4).u32(33).build();
  assert.deepEqual(parseChatOnSendInstantMessage(onIm), {
    type: 'ChatOnSendInstantMessage',
    opcode: MAIL_MISC_OPCODES.ChatOnSendInstantMessage,
    result: 4,
    ok: false,
    sequence: 33,
  });
  assertStrictBoundaries(parseChatOnSendInstantMessage, onIm, 'ChatOnSendInstantMessage');

  const roomMsg = new Writer()
    .header('ChatRoomMessage', 5)
    .avatar(AV_LUKE)
    .u32(77)
    .wide('Red Five standing by')
    .wide('')
    .build();
  assert.deepEqual(parseChatRoomMessage(roomMsg), {
    type: 'ChatRoomMessage',
    opcode: MAIL_MISC_OPCODES.ChatRoomMessage,
    fromName: AV_LUKE,
    fromRoom: 77,
    message: 'Red Five standing by',
    outOfBand: '',
  });
  assertStrictBoundaries(parseChatRoomMessage, roomMsg, 'ChatRoomMessage');

  const sysFlags = CHAT_SYSTEM_FLAGS.BROADCAST | CHAT_SYSTEM_FLAGS.F_quest;
  const sysMsg = new Writer()
    .header('ChatSystemMessage', 4)
    .byte(sysFlags)
    .wide('Server restart in 10 minutes')
    .wide('oob')
    .build();
  assert.deepEqual(parseChatSystemMessage(sysMsg), {
    type: 'ChatSystemMessage',
    opcode: MAIL_MISC_OPCODES.ChatSystemMessage,
    flags: sysFlags,
    isBroadcast: true,
    isChatBoxOnly: false,
    isQuest: true,
    message: 'Server restart in 10 minutes',
    outOfBand: 'oob',
  });
  assertStrictBoundaries(parseChatSystemMessage, sysMsg, 'ChatSystemMessage');

  const fromGame = new Writer()
    .header('ChatMessageFromGame', 8)
    .text('auctioner')
    .wide('Item sold!')
    .byte(CHAT_MESSAGE_FROM_GAME_TYPE.PERSISTENT)
    .wide('')
    .text('')
    .wide('Auction Sale')
    .text('Luke')
    .build();
  assert.deepEqual(parseChatMessageFromGame(fromGame), {
    type: 'ChatMessageFromGame',
    opcode: MAIL_MISC_OPCODES.ChatMessageFromGame,
    from: 'auctioner',
    message: 'Item sold!',
    messageType: 1,
    messageTypeName: 'PERSISTENT',
    oob: '',
    room: '',
    subject: 'Auction Sale',
    to: 'Luke',
  });
  assertStrictBoundaries(parseChatMessageFromGame, fromGame, 'ChatMessageFromGame');
});

test('decodes and round-trips all 8 remaining VoiceChat messages strictly', () => {
  const addClient = new Writer()
    .header('VoiceChatAddClientToChannel', 5)
    .id('100')
    .text('Luke')
    .text('guild_1')
    .bool(true)
    .build();
  assert.deepEqual(parseVoiceChatAddClientToChannel(addClient), {
    type: 'VoiceChatAddClientToChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatAddClientToChannel,
    clientId: '100',
    clientName: 'Luke',
    channelName: 'guild_1',
    forceShortlist: true,
  });
  assertStrictBoundaries(parseVoiceChatAddClientToChannel, addClient, 'VoiceChatAddClientToChannel');

  const badBool = Buffer.from(addClient);
  badBool[badBool.length - 1] = 2;
  assertProtocolError(() => parseVoiceChatAddClientToChannel(badBool), 'bool byte > 1 must throw');

  const remClient = new Writer()
    .header('VoiceChatRemoveClientFromChannel', 4)
    .id('100')
    .text('Luke')
    .text('guild_1')
    .build();
  assert.deepEqual(parseVoiceChatRemoveClientFromChannel(remClient), {
    type: 'VoiceChatRemoveClientFromChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatRemoveClientFromChannel,
    clientId: '100',
    clientName: 'Luke',
    channelName: 'guild_1',
  });
  assertStrictBoundaries(parseVoiceChatRemoveClientFromChannel, remClient, 'VoiceChatRemoveClientFromChannel');

  const getChan = encodeVoiceChatGetChannel({
    roomName: 'ops_room',
    password: 'pw',
    limit: 50,
    isPublic: true,
    persistent: false,
  });
  assert.deepEqual(parseVoiceChatGetChannel(getChan), {
    type: 'VoiceChatGetChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatGetChannel,
    roomName: 'ops_room',
    password: 'pw',
    limit: 50,
    isPublic: true,
    persistent: false,
  });
  assertStrictBoundaries(parseVoiceChatGetChannel, getChan, 'VoiceChatGetChannel');

  const delChan = encodeVoiceChatDeleteChannel({ roomName: 'ops_room' });
  assert.deepEqual(parseVoiceChatDeleteChannel(delChan), {
    type: 'VoiceChatDeleteChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatDeleteChannel,
    roomName: 'ops_room',
  });
  assertStrictBoundaries(parseVoiceChatDeleteChannel, delChan, 'VoiceChatDeleteChannel');

  const cmd = encodeVoiceChatChannelCommand({
    sourceUserName: 'luke',
    targetUserName: 'vader',
    channelName: 'ops_room',
    command: VOICE_CHANNEL_COMMAND.COMMAND_BAN,
    banTimeout: 600,
  });
  assert.deepEqual(parseVoiceChatChannelCommand(cmd), {
    type: 'VoiceChatChannelCommand',
    opcode: MAIL_MISC_OPCODES.VoiceChatChannelCommand,
    sourceUserName: 'luke',
    targetUserName: 'vader',
    channelName: 'ops_room',
    command: 5,
    commandName: 'COMMAND_BAN',
    banTimeout: 600,
  });
  assertStrictBoundaries(parseVoiceChatChannelCommand, cmd, 'VoiceChatChannelCommand');

  const onCmd = new Writer()
    .header('VoiceChatOnChannelCommand', 7)
    .text('luke')
    .text('vader')
    .text('ops_room')
    .u32(VOICE_CHANNEL_COMMAND.COMMAND_MUTE)
    .u32(0)
    .u32(1)
    .build();
  assert.deepEqual(parseVoiceChatOnChannelCommand(onCmd), {
    type: 'VoiceChatOnChannelCommand',
    opcode: MAIL_MISC_OPCODES.VoiceChatOnChannelCommand,
    sourceUserName: 'luke',
    targetUserName: 'vader',
    channelName: 'ops_room',
    command: 0,
    commandName: 'COMMAND_MUTE',
    banTimeout: 0,
    result: 1,
  });
  assertStrictBoundaries(parseVoiceChatOnChannelCommand, onCmd, 'VoiceChatOnChannelCommand');

  const reqPersonal = encodeVoiceChatRequestPersonalChannel({ owner: '777', createIt: true });
  assert.deepEqual(parseVoiceChatRequestPersonalChannel(reqPersonal), {
    type: 'VoiceChatRequestPersonalChannel',
    opcode: MAIL_MISC_OPCODES.VoiceChatRequestPersonalChannel,
    owner: '777',
    createIt: true,
  });
  assertStrictBoundaries(parseVoiceChatRequestPersonalChannel, reqPersonal, 'VoiceChatRequestPersonalChannel');

  const reqInfo = encodeVoiceChatRequestChannelInfo({ requester: '777', channelName: 'guild_1' });
  assert.deepEqual(parseVoiceChatRequestChannelInfo(reqInfo), {
    type: 'VoiceChatRequestChannelInfo',
    opcode: MAIL_MISC_OPCODES.VoiceChatRequestChannelInfo,
    requester: '777',
    channelName: 'guild_1',
  });
  assertStrictBoundaries(parseVoiceChatRequestChannelInfo, reqInfo, 'VoiceChatRequestChannelInfo');
});

test('parseMailMiscMessage handles unknown opcodes, bad inputs, and deterministic fuzzing', () => {
  assert.equal(parseMailMiscMessage(new Writer().header('UnknownMsg', 1).build()), null);
  assertProtocolError(() => parseMailMiscMessage(null), 'null must throw');
  assertProtocolError(() => parseMailMiscMessage(Buffer.alloc(3)), 'short header must throw');
  assertProtocolError(
    () => parseVoiceChatDeleteChannel(encodeVoiceChatGetChannel({ roomName: 'x' })),
    'wrong opcode must throw',
  );

  let seed = 0x517cc1b7;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  const opcodes = Object.values(MAIL_MISC_OPCODES);

  for (let i = 0; i < 900; i++) {
    const bodyLen = i % 64;
    const buf = Buffer.allocUnsafe(6 + bodyLen);
    buf.writeUInt16LE(i % 10, 0);
    buf.writeUInt32LE(opcodes[i % opcodes.length], 2);
    for (let j = 0; j < bodyLen; j++) buf[6 + j] = nextByte();

    try {
      const parsed = parseMailMiscMessage(buf);
      assert.ok(parsed !== null);
      assert.ok(MAIL_MISC_MESSAGE_NAMES.includes(parsed.type));
    } catch (err) {
      assert.ok(
        err instanceof LoginError && err.code === 'protocol',
        `Fuzz iteration ${i} threw unexpected error: ${err}`,
      );
    }
  }
});
