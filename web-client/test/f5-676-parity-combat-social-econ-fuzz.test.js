import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import * as combat from '../lib/parity/combat-messages.js';
import * as rules from '../lib/parity/combat-state-rules.js';
import * as chatRoom from '../lib/parity/chat-room-messages.js';
import * as chatSocial from '../lib/parity/chat-social-messages.js';
import * as chatVoice from '../lib/parity/chat-voice-messages.js';
import * as econ from '../lib/parity/economy-messages.js';
import * as crafting from '../lib/parity/crafting-buff-messages.js';
import * as groupQuest from '../lib/parity/group-quest-messages.js';
import * as mailMisc from '../lib/parity/mail-misc-messages.js';

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withByteOffset(bytes, lead = 5, tail = 7) {
  const padded = new Uint8Array(lead + bytes.length + tail);
  padded.fill(0xa5);
  padded.set(bytes, lead);
  return padded.subarray(lead, lead + bytes.length);
}

function assertLoginError(fn, expectedCode, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === expectedCode,
    `${label} (expected LoginError('${expectedCode}'))`,
  );
}

function makeSparse(items) {
  const out = [...items];
  out.length = items.length + 2;
  out[items.length + 1] = items[0];
  return out;
}

const NON_BYTE_VIEWS = [
  new DataView(new ArrayBuffer(24)),
  new Int8Array(24),
  new Int16Array(12),
  new Uint16Array(12),
  new Uint32Array(6),
  new Float32Array(6),
  { length: 16, byteLength: 16 },
  'not-bytes',
  null,
  undefined,
];

const LONE_SURROGATES = ['\ud800', '\udc00', 'ok\ud800tail', '\udc00\ud800', 'end\udbff'];
const VALID_PAIR = 'swg \u{1F680} ok';
const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf'];
const BASE_AVATAR = { gameCode: 'SWG', cluster: 'TestCluster', name: 'PlayerOne' };

test('F5-676: all 9 parity dispatchers reject non-Uint8Array views cleanly with LoginError(protocol)', () => {
  const dispatchers = [
    ['combat', combat.parseCombatMessage],
    ['chatRoom', chatRoom.parseChatRoomMessage],
    ['chatSocial', chatSocial.parseChatSocialMessage],
    ['chatVoice', chatVoice.parseChatVoiceMessage],
    ['econ', econ.parseEconomyMessage],
    ['crafting', crafting.parseCraftingBuffMessage],
    ['groupQuest', groupQuest.parseGroupQuestMessage],
    ['mailMisc', mailMisc.parseMailMiscMessage],
  ];
  for (const [name, fn] of dispatchers) {
    for (const bad of NON_BYTE_VIEWS) {
      assertLoginError(() => fn(bad), 'protocol', `${name} rejects ${bad?.constructor?.name ?? typeof bad}`);
    }
  }
});

test('F5-676: encoders reject lone UTF-16 surrogates and round-trip valid surrogate pairs', () => {
  for (const bad of LONE_SURROGATES) {
    assertLoginError(
      () => chatRoom.encodeChatEnterRoom({ sequence: 1, roomName: bad }),
      'invalidMessage',
      'chatRoom encText',
    );
    assertLoginError(
      () => chatRoom.encodeChatSendToRoom({ message: bad, outOfBand: '', roomId: 1, sequence: 1 }),
      'invalidMessage',
      'chatRoom encWide',
    );
    assertLoginError(
      () => chatSocial.encodeChatInviteAvatarToRoom({ avatarId: { name: bad }, roomName: 'r' }),
      'invalidMessage',
      'chatSocial encText',
    );
    assertLoginError(
      () => chatSocial.encodeChatRequestLog({ player: bad, sequence: 1 }),
      'invalidMessage',
      'chatSocial encWide',
    );
    assertLoginError(
      () => chatVoice.encodeVoiceChatInvite({ requester: '1', channelName: bad, inviteeId: '2' }),
      'invalid',
      'chatVoice writeString',
    );
    assertLoginError(
      () => crafting.encodeCommoditiesItemTypeListRequest({ version: bad }),
      'invalidMessage',
      'crafting encodeText',
    );
    assertLoginError(
      () => crafting.encodeCreateTicketMessage({ characterName: 'a', category: 1, subCategory: 1, details: bad }),
      'invalidMessage',
      'crafting encodeWide',
    );
    assertLoginError(
      () => groupQuest.encodeRequestCategoriesMessage({ language: bad }),
      'invalidMessage',
      'groupQuest Writer.text',
    );
    assertLoginError(
      () => groupQuest.encodeCancelTicketMessage({ ticketId: 1, comment: bad }),
      'invalidMessage',
      'groupQuest Writer.wide',
    );
    assertLoginError(
      () => mailMisc.encodeVoiceChatDeleteChannel({ roomName: bad }),
      'invalid',
      'mailMisc writeString',
    );
    assertLoginError(
      () => mailMisc.encodeChatInstantMessageToCharacter({ sequence: 1, characterName: BASE_AVATAR, message: bad }),
      'invalid',
      'mailMisc writeWide',
    );
  }

  // Valid surrogate pairs round-trip cleanly across offset Uint8Array slices.
  const roomSend = chatRoom.encodeChatSendToRoom({ message: VALID_PAIR, outOfBand: '', roomId: 7, sequence: 9 });
  assert.equal(chatRoom.parseChatSendToRoom(withByteOffset(roomSend)).message, VALID_PAIR);

  const reqLog = chatSocial.encodeChatRequestLog({ player: VALID_PAIR, sequence: 3 });
  assert.equal(chatSocial.parseChatRequestLog(withByteOffset(reqLog)).player, VALID_PAIR);

  const vcInvite = chatVoice.encodeVoiceChatInvite({ requester: '10', channelName: VALID_PAIR, inviteeId: '20' });
  assert.equal(chatVoice.parseVoiceChatInvite(withByteOffset(vcInvite)).channelName, VALID_PAIR);

  const itemReq = crafting.encodeCommoditiesItemTypeListRequest({ version: VALID_PAIR });
  assert.equal(crafting.parseCommoditiesItemTypeListRequest(withByteOffset(itemReq)).version, VALID_PAIR);

  const gqCat = groupQuest.encodeRequestCategoriesMessage({ language: VALID_PAIR });
  assert.equal(groupQuest.parseRequestCategoriesMessage(withByteOffset(gqCat)).language, VALID_PAIR);

  const gqCancel = groupQuest.encodeCancelTicketMessage({ ticketId: 4, comment: VALID_PAIR });
  assert.equal(groupQuest.parseCancelTicketMessage(withByteOffset(gqCancel)).comment, VALID_PAIR);

  const mailDel = mailMisc.encodeVoiceChatDeleteChannel({ roomName: VALID_PAIR });
  assert.equal(mailMisc.parseVoiceChatDeleteChannel(withByteOffset(mailDel)).roomName, VALID_PAIR);

  const mailIm = mailMisc.encodeChatInstantMessageToCharacter({ sequence: 5, characterName: BASE_AVATAR, message: VALID_PAIR });
  assert.equal(mailMisc.parseChatInstantMessageToCharacter(withByteOffset(mailIm)).message, VALID_PAIR);
});

test('F5-676: sparse array holes, array avatars, and truncated ObjController frames fail cleanly', () => {
  const sparseIds = makeSparse([1n]);
  assertLoginError(
    () => chatSocial.encodeChatInviteGroupMembersToRoom({
      invitorNetworkId: '1',
      groupLeaderId: BASE_AVATAR,
      roomName: 'r',
      invitedMembers: sparseIds,
    }),
    'invalidMessage',
    'chatSocial sparse invitedMembers',
  );
  assertLoginError(
    () => chatSocial.encodeChatInviteAvatarToRoom({ avatarId: ['a'], roomName: 'r' }),
    'invalidMessage',
    'chatSocial array avatarId',
  );
  assertLoginError(
    () => chatRoom.encodeChatAddModeratorToRoom({ avatarId: ['a'], roomName: 'r', sequenceId: 1 }),
    'invalidMessage',
    'chatRoom array avatarId',
  );

  const sparseComps = makeSparse([{ name: 'hp', count: 1, expertiseModifier: 0 }]);
  assertLoginError(
    () => crafting.encodeBuffBuilderChangeMessage({ bufferId: '1', recipientId: '2', components: sparseComps }),
    'invalidMessage',
    'crafting sparse components',
  );

  // Truncated 16-byte ObjControllerMessage frame must not masquerade as raw BuffBuilderStartMessage payload.
  const truncatedCtrl = Buffer.alloc(16);
  truncatedCtrl.writeUInt16LE(5, 0);
  truncatedCtrl.writeUInt32LE(opcode('ObjControllerMessage'), 2);
  assertLoginError(
    () => crafting.parseBuffBuilderStartMessage(withByteOffset(truncatedCtrl)),
    'protocol',
    'crafting truncated 16B ObjControllerMessage',
  );

  // BazaarSurveyModel rejects sparse holes in auctionData, propertyList, resource names, and survey resources.
  const bazaar = new econ.BazaarSurveyModel();
  assertLoginError(
    () => bazaar.apply({
      type: 'AuctionQueryHeadersResponseMessage',
      typeFlag: 2,
      auctionData: makeSparse([{ itemId: '1' }]),
      queryOffset: 0,
      hasMorePages: false,
      requestId: 1,
    }),
    'protocol',
    'econ sparse auctionData',
  );
  assertLoginError(
    () => bazaar.apply({
      type: 'GetAuctionDetailsResponse',
      details: { itemId: '1', userDescription: '', propertyList: makeSparse([{ name: 'k', value: 'v' }]), templateName: '', appearanceString: '' },
    }),
    'protocol',
    'econ sparse propertyList',
  );
  assertLoginError(
    () => bazaar.apply({
      type: 'CommoditiesResourceTypeListResponse',
      version: 'v1',
      resourceTypes: [{ resourceClassCrc: 1, names: makeSparse(['iron']) }],
    }),
    'protocol',
    'econ sparse resource names',
  );
  assertLoginError(
    () => bazaar.apply({
      type: 'ResourceListForSurveyMessage',
      surveyType: 'mineral',
      surveyToolId: '1',
      data: makeSparse([{ resourceName: 'r', resourceId: '1', parentClassName: 'p' }]),
    }),
    'protocol',
    'econ sparse surveyResources',
  );

  // SupportTicketModel rejects sparse holes in categories, subCategories, and searchResults.
  const support = new groupQuest.SupportTicketModel();
  const baseCat = { categoryName: 'cat', categoryId: 1, subCategories: [], isBugType: false, isServiceType: false };
  assertLoginError(
    () => support.apply({ type: 'RequestCategoriesResponseMessage', result: 0, categories: makeSparse([baseCat]) }),
    'protocol',
    'groupQuest sparse categories',
  );
  assertLoginError(
    () => support.apply({
      type: 'RequestCategoriesResponseMessage',
      result: 0,
      categories: [{ ...baseCat, subCategories: makeSparse([baseCat]) }],
    }),
    'protocol',
    'groupQuest sparse subCategories',
  );
  assertLoginError(
    () => support.apply({
      type: 'SearchKnowledgeBaseResponseMessage',
      result: 0,
      searchResults: makeSparse([{ title: 't', id: '1', matchPercent: 50 }]),
    }),
    'protocol',
    'groupQuest sparse searchResults',
  );

  // CombatEffectTracker cloneData removes sparse holes cleanly.
  const tracker = new combat.CombatEffectTracker();
  const sparseMeta = makeSparse(['a']);
  tracker.apply({ type: 'PlayClientEffectLocMessage', objectId: '1', label: 'fx', meta: sparseMeta });
  const fx = tracker.getActiveEffects()[0];
  assert.equal(Object.hasOwn(fx.meta, 1), true);
  assert.equal(fx.meta[1], undefined);
});

test('F5-676: state models resist prototype pollution, delimiter collisions, non-array rooms, and non-finite numbers', () => {
  // BazaarSurveyModel typeFlag prototype key must not throw TypeError.
  const bazaar = new econ.BazaarSurveyModel();
  for (const key of PROTO_KEYS) {
    assert.equal(
      bazaar.apply({
        type: 'AuctionQueryHeadersResponseMessage',
        typeFlag: key,
        auctionData: [],
        queryOffset: 0,
        hasMorePages: false,
        requestId: 1,
      }),
      true,
    );
  }

  // ChatVoiceStateModel: non-array moderators/invitees return false/skip, sparse entries filtered, NUL avatarKey collision prevented.
  const voice = new chatVoice.ChatVoiceStateModel();
  assert.equal(
    voice.apply({
      type: 'ChatOnCreateRoom',
      ok: true,
      roomData: { id: 1, owner: BASE_AVATAR, creator: BASE_AVATAR, moderators: null, invitees: [] },
    }),
    false,
  );
  assert.equal(
    voice.apply({
      type: 'ChatQueryRoomResults',
      roomData: { id: 1, owner: BASE_AVATAR, creator: BASE_AVATAR, moderators: [], invitees: 'bad' },
      avatars: [],
      invitees: [],
      moderators: [],
      banned: [],
    }),
    false,
  );
  assert.equal(
    voice.apply({
      type: 'ChatRoomList',
      rooms: [{ id: 2, owner: BASE_AVATAR, creator: BASE_AVATAR, moderators: makeSparse([BASE_AVATAR]), invitees: [] }],
    }),
    true,
  );
  assert.equal(voice.getRoom(2).data.moderators.length, 2);

  // NUL bytes inside avatar fields must not collide.
  voice.apply({
    type: 'ChatFriendsListUpdate',
    characterName: { gameCode: 'a\0b', cluster: 'c', name: 'd' },
    isOnline: true,
  });
  assert.equal(voice.isFriend({ gameCode: 'a', cluster: 'b\0c', name: 'd' }), false);
  assert.equal(voice.isFriend({ gameCode: 'a\0b', cluster: 'c', name: 'd' }), true);

  // CombatEffectTracker rejects NaN/Infinity numeric objectIds and skips prototype keys.
  const tracker = new combat.CombatEffectTracker();
  for (const badId of [NaN, Infinity, -Infinity]) {
    tracker.apply({ type: 'PlayClientEffectObjectMessage', objectId: badId, label: 'bad' });
  }
  assert.equal(tracker.getActiveEffects().length, 0);
  tracker.apply(JSON.parse('{"type":"PlayClientEventLocMessage","__proto__":{"polluted":true},"eventSourceName":"s"}'));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // combat-state-rules handles sparse conTable, non-finite HAM values, and prototype tierNames cleanly.
  assert.equal(rules.computeHamPoolState(NaN, 100, 0).valid, false);
  assert.equal(rules.computeHamPoolState(50, Infinity, 0).valid, false);
  assert.equal(rules.computeHamPoolState(50, 100, -Infinity).valid, false);
  const sparseTable = makeSparse([{ playerLevel: 10, thresholds: [5, NaN, 15] }]);
  const con = rules.classifyConLevel(10, 12, { conTable: sparseTable, tierNames: Object.create(null) });
  assert.equal(con.source, 'table');
  assert.equal(con.tier, 'unknown');
  assert.equal(rules.classifyConLevel(10, 12, { conTable: sparseTable, tierNames: { 1: 'ok' } }).tier, 'ok');
  assert.equal(rules.checkPostureTransition(0, 1, NaN).allowed, false);
  assert.throws(() => rules.decodePvpFlags(Infinity), RangeError);
  assert.throws(() => rules.decodeStateBitmask(NaN), RangeError);
});

test('F5-676: deterministic wire fuzzing rejects truncated, huge-count, non-finite, and mutated packets cleanly', () => {
  const rng = mulberry32(0xf5676bad);

  // Prefix truncation check on real packets across encoders.
  const packets = [
    [chatRoom.parseChatSendToRoom, chatRoom.encodeChatSendToRoom({ message: 'hi', outOfBand: 'o', roomId: 1, sequence: 2 })],
    [chatSocial.parseChatInviteGroupMembersToRoom, chatSocial.encodeChatInviteGroupMembersToRoom({ invitorNetworkId: '1', groupLeaderId: BASE_AVATAR, roomName: 'r', invitedMembers: ['2', '3'] })],
    [chatVoice.parseVoiceChatInvite, chatVoice.encodeVoiceChatInvite({ requester: '1', channelName: 'c', inviteeId: '2', inviteeName: 'n', channelUri: 'u' })],
    [crafting.parseBuffBuilderChangeMessage, crafting.encodeBuffBuilderChangeMessage({ bufferId: '1', recipientId: '2', components: [{ name: 'c', count: 2, expertiseModifier: 1 }] })],
    [groupQuest.parseCreateTicketMessage, groupQuest.encodeCreateTicketMessage({ characterName: 'a', category: 1, subCategory: 2, details: 'd' })],
    [mailMisc.parseChatPersistentMessageToServer, mailMisc.encodeChatPersistentMessageToServer({ sequence: 1, toCharacterName: BASE_AVATAR, subject: 's', message: 'm' })],
  ];
  for (const [parseFn, pkt] of packets) {
    for (let len = 0; len < pkt.length; len += 1) {
      assertLoginError(() => parseFn(withByteOffset(pkt.subarray(0, len))), 'protocol', `truncated len=${len}`);
    }
  }

  // Deterministic mutation fuzz across all top-level dispatchers.
  const allOpcodes = [
    ...combat.COMBAT_MESSAGE_NAMES,
    ...chatRoom.CHAT_ROOM_MESSAGE_NAMES,
    ...chatSocial.CHAT_SOCIAL_MESSAGE_NAMES,
    ...chatVoice.CHAT_VOICE_MESSAGE_NAMES,
    ...econ.ECONOMY_MESSAGE_NAMES,
    ...crafting.CRAFTING_BUFF_MESSAGE_NAMES,
    ...groupQuest.GROUP_QUEST_MESSAGE_NAMES,
    ...mailMisc.MAIL_MISC_MESSAGE_NAMES,
  ].map((name) => opcode(name));

  const dispatchers = [
    combat.parseCombatMessage,
    chatRoom.parseChatRoomMessage,
    chatSocial.parseChatSocialMessage,
    chatVoice.parseChatVoiceMessage,
    econ.parseEconomyMessage,
    crafting.parseCraftingBuffMessage,
    groupQuest.parseGroupQuestMessage,
    mailMisc.parseMailMiscMessage,
  ];

  // Huge count & non-finite float probes.
  const nonFinite = [
    Buffer.from([0x00, 0x00, 0x80, 0x7f]),
    Buffer.from([0x00, 0x00, 0x80, 0xff]),
    Buffer.from([0x00, 0x00, 0xc0, 0x7f]),
  ];
  for (const nf of nonFinite) {
    const hdr = Buffer.alloc(10);
    hdr.writeUInt16LE(2, 0);
    hdr.writeUInt32LE(opcode('SurveyMessage'), 2);
    hdr.writeUInt32LE(1, 6);
    assertLoginError(
      () => econ.parseSurveyMessage(withByteOffset(Buffer.concat([hdr, nf, nf, nf, nf]))),
      'protocol',
      'SurveyMessage non-finite float',
    );
  }

  for (let i = 0; i < 400; i += 1) {
    const op = allOpcodes[Math.floor(rng() * allOpcodes.length)];
    const bodyLen = Math.floor(rng() * 48);
    const pkt = Buffer.alloc(6 + bodyLen);
    pkt.writeUInt16LE(1 + (i % 14), 0);
    pkt.writeUInt32LE(op, 2);
    for (let j = 6; j < pkt.length; j += 1) pkt[j] = Math.floor(rng() * 256);
    if (i % 16 === 0 && bodyLen >= 4) pkt.writeUInt32LE(0xffffffff, 6);
    if (i % 16 === 1 && bodyLen >= 4) pkt.writeInt32LE(-1, 6);
    const view = withByteOffset(pkt);
    for (const fn of dispatchers) {
      try {
        fn(view);
      } catch (err) {
        assert.ok(err instanceof LoginError, `unexpected error ${err?.constructor?.name}: ${err?.message}`);
      }
    }
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
