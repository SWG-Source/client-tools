import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  PARITY_WIRE_MESSAGE_NAMES,
  getParityCoverageSummary,
  parseParityMessage,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import * as hud from '../lib/parity/hud-messages.js';
import * as trade from '../lib/parity/trade-messages.js';
import * as combat from '../lib/parity/combat-messages.js';
import * as character from '../lib/parity/character-messages.js';
import * as economy from '../lib/parity/economy-messages.js';
import * as galaxy from '../lib/parity/galaxy-messages.js';
import * as space from '../lib/parity/space-messages.js';
import * as environment from '../lib/parity/environment-messages.js';
import * as coreWorld from '../lib/parity/core-world-messages.js';
import * as tutorial from '../lib/parity/tutorial-holocron-messages.js';
import * as loginSession from '../lib/parity/login-session-messages.js';
import * as loginCentral from '../lib/parity/login-central-messages.js';
import * as chatRoom from '../lib/parity/chat-room-messages.js';
import * as chatSocial from '../lib/parity/chat-social-messages.js';
import * as mailMisc from '../lib/parity/mail-misc-messages.js';
import * as groupQuest from '../lib/parity/group-quest-messages.js';
import * as clientRequest from '../lib/parity/client-request-messages.js';
import * as craftingBuff from '../lib/parity/crafting-buff-messages.js';
import * as chatVoice from '../lib/parity/chat-voice-messages.js';
import * as clientMisc from '../lib/parity/client-misc-messages.js';

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function makeDetachedUint8Array(size = 32) {
  const ab = new ArrayBuffer(size);
  const view = new Uint8Array(ab);
  ab.transfer();
  return view;
}

function makeThrowingAccessorUint8Array(prop) {
  const view = new Uint8Array(32);
  Object.defineProperty(view, prop, {
    get() {
      throw new RangeError(`hostile ${prop}`);
    },
  });
  return view;
}

function makeFlakyBackingView(validBytes) {
  const validBuf = validBytes.buffer.slice(
    validBytes.byteOffset,
    validBytes.byteOffset + validBytes.byteLength,
  );
  const detached = new ArrayBuffer(validBytes.byteLength);
  detached.transfer();
  const view = new Uint8Array(validBuf);
  let reads = 0;
  Object.defineProperty(view, 'buffer', {
    get() {
      reads += 1;
      return reads === 1 ? validBuf : detached;
    },
  });
  return { view, getReads: () => reads };
}

function makeOobAccessorUint8Array(prop, value) {
  const view = new Uint8Array(32);
  Object.defineProperty(view, prop, {
    get() {
      return value;
    },
  });
  return view;
}

function makeSubarray(payload, prefixLen = 11, suffixLen = 13, sentinel = 0xcc) {
  const src = Uint8Array.from(payload);
  const backing = new Uint8Array(prefixLen + src.length + suffixLen);
  backing.fill(sentinel);
  backing.set(src, prefixLen);
  return {
    backing,
    view: new Uint8Array(backing.buffer, prefixLen, src.length),
    prefixLen,
    suffixLen,
    sentinel,
  };
}

function assertSentinelsIntact(sub) {
  for (let i = 0; i < sub.prefixLen; i += 1) {
    assert.equal(sub.backing[i], sub.sentinel, `prefix sentinel clobbered at ${i}`);
  }
  for (let i = sub.prefixLen + sub.view.length; i < sub.backing.length; i += 1) {
    assert.equal(sub.backing[i], sub.sentinel, `suffix sentinel clobbered at ${i}`);
  }
}

function makeHeader(name, memberCount, tail = 0) {
  const buf = new Uint8Array(6 + tail);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, memberCount, true);
  dv.setUint32(2, opcode(name), true);
  return buf;
}

function assertLoginError(fn, label, allowedCodes = null) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && (!allowedCodes || allowedCodes.includes(err.code)),
    label,
  );
}

function withPollutedArrayProto0(value, fn) {
  const had0 = Object.prototype.hasOwnProperty.call(Array.prototype, 0);
  const orig0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  Object.defineProperty(Array.prototype, 0, {
    value,
    configurable: true,
    writable: true,
    enumerable: false,
  });
  try {
    return fn();
  } finally {
    if (had0 && orig0) Object.defineProperty(Array.prototype, 0, orig0);
    else delete Array.prototype[0];
  }
}

const WIRE_DISPATCHERS = [
  ['index.parseParityMessage', parseParityMessage],
  ['index.parseParityObjectMessage', parseParityObjectMessage],
  ['hud.parseHudMessage', hud.parseHudMessage],
  ['hud.parseCommPlayerPayload', hud.parseCommPlayerPayload],
  ['hud.parseCommandTimerPayload', hud.parseCommandTimerPayload],
  ['trade.parseTradeMessage', trade.parseTradeMessage],
  ['combat.parseCombatMessage', combat.parseCombatMessage],
  ['character.parseCharacterMessage', character.parseCharacterMessage],
  ['economy.parseEconomyMessage', economy.parseEconomyMessage],
  ['galaxy.parseGalaxyMessage', galaxy.parseGalaxyMessage],
  ['space.parseSpaceMessage', space.parseSpaceMessage],
  ['environment.parseEnvironmentMessage', environment.parseEnvironmentMessage],
  ['coreWorld.parseCoreWorldMessage', coreWorld.parseCoreWorldMessage],
  ['tutorial.parseTutorialHolocronMessage', tutorial.parseTutorialHolocronMessage],
  ['loginSession.parseLoginSessionMessage', loginSession.parseLoginSessionMessage],
  ['loginCentral.parseLoginCentralMessage', loginCentral.parseLoginCentralMessage],
  ['chatRoom.parseChatRoomMessage', chatRoom.parseChatRoomMessage],
  ['chatSocial.parseChatSocialMessage', chatSocial.parseChatSocialMessage],
  ['mailMisc.parseMailMiscMessage', mailMisc.parseMailMiscMessage],
  ['groupQuest.parseGroupQuestMessage', groupQuest.parseGroupQuestMessage],
  ['clientRequest.parseClientRequestMessage', clientRequest.parseClientRequestMessage],
  ['craftingBuff.parseCraftingBuffMessage', craftingBuff.parseCraftingBuffMessage],
  ['chatVoice.parseChatVoiceMessage', chatVoice.parseChatVoiceMessage],
  ['clientMisc.parseClientMiscMessage', clientMisc.parseClientMiscMessage],
];

test('coverage baseline verifies all 20 wire modules and 250 unique opcodes', () => {
  const summary = getParityCoverageSummary();
  assert.equal(summary.wireMessages, 250);
  assert.equal(PARITY_WIRE_MESSAGE_NAMES.length, 250);
  assert.equal(WIRE_DISPATCHERS.length, 24);
});

test('detached ArrayBuffer and throwing buffer/byteOffset/byteLength getters throw LoginError across all 20 wire modules', () => {
  const hostile = [
    ['detached', makeDetachedUint8Array(32)],
    ['throwing-buffer', makeThrowingAccessorUint8Array('buffer')],
    ['throwing-byteOffset', makeThrowingAccessorUint8Array('byteOffset')],
    ['throwing-byteLength', makeThrowingAccessorUint8Array('byteLength')],
    ['out-of-bounds-offset', makeOobAccessorUint8Array('byteOffset', 9999)],
  ];

  for (const [label, fn] of WIRE_DISPATCHERS) {
    for (const [kind, view] of hostile) {
      assertLoginError(() => fn(view), `${label} with ${kind}`, ['protocol']);
    }
  }

  // loginCentral encByteArray path via encodeClientIdMsg
  const det = makeDetachedUint8Array(16);
  const thrBuf = makeThrowingAccessorUint8Array('buffer');
  const thrOff = makeThrowingAccessorUint8Array('byteOffset');
  const thrLen = makeThrowingAccessorUint8Array('byteLength');
  for (const [kind, bad] of [
    ['detached', det],
    ['throwing-buffer', thrBuf],
    ['throwing-byteOffset', thrOff],
    ['throwing-byteLength', thrLen],
  ]) {
    assertLoginError(
      () => loginCentral.encodeClientIdMsg({ gameBitsToClear: 0, token: bad, version: 'v1' }),
      `loginCentral.encodeClientIdMsg with ${kind}`,
      ['invalid'],
    );
  }
});

test('dispatchers perform single backing capture with zero double-read TOCTOU', () => {
  const cutscenePacket = new Uint8Array(6 + 2 + 8);
  {
    const dv = new DataView(cutscenePacket.buffer);
    dv.setUint16(0, 2, true);
    dv.setUint32(2, opcode('PlayCutSceneMessage'), true);
    dv.setUint16(6, 8, true);
    cutscenePacket.set(Buffer.from('cs_intro', 'utf8'), 8);
  }

  const cases = [
    ['combat.parseCombatMessage', combat.parseCombatMessage, cutscenePacket],
    ['galaxy.parseGalaxyMessage', galaxy.parseGalaxyMessage, makeHeader('GalaxyLoopTimesResponse', 3, 8)],
    ['coreWorld.parseCoreWorldMessage', coreWorld.parseCoreWorldMessage, makeHeader('SuiForceClosePage', 2, 4)],
    ['loginSession.parseLoginSessionMessage', loginSession.parseLoginSessionMessage, loginSession.encodeLoginIncorrectClientId({ serverId: 's', clientId: 'c' })],
    ['chatRoom.parseChatRoomMessage', chatRoom.parseChatRoomMessage, chatRoom.encodeChatDestroyRoom({ sequence: 1, roomId: 2 })],
    ['chatSocial.parseChatSocialMessage', chatSocial.parseChatSocialMessage, chatSocial.encodeChatChangeFriendStatus({
      characterName: { gameCode: 'SWG', cluster: 'c', name: 'me' },
      friendName: { gameCode: 'SWG', cluster: 'c', name: 'friend' },
      sequence: 1,
      add: true,
    })],
    ['economy.parseEconomyMessage', economy.parseEconomyMessage, makeHeader('CancelLiveAuctionResponseMessage', 4, 13)],
    ['groupQuest.parseGroupQuestMessage', groupQuest.parseGroupQuestMessage, makeHeader('NewTicketActivityResponseMessage', 3, 5)],
    ['index.parseParityMessage', parseParityMessage, hud.encodeUpdatePostureMessage({ posture: 0, target: 1n })],
  ];

  for (const [label, fn, validPacket] of cases) {
    const flaky = makeFlakyBackingView(validPacket);
    const parsed = fn(flaky.view);
    assert.equal(flaky.getReads(), 1, `${label} must read packet.buffer exactly once (got ${flaky.getReads()})`);
    assert.ok(parsed && typeof parsed === 'object', `${label} should decode valid single-capture packet`);
  }

  // Also test economy.openMessage and groupQuest.openMessage single-read via flaky byteOffset/length
  const ecoFlaky = makeFlakyBackingView(makeHeader('CancelLiveAuctionResponseMessage', 4, 13));
  const ecoParsed = economy.parseCancelLiveAuctionResponseMessage(ecoFlaky.view);
  assert.equal(ecoFlaky.getReads(), 1, 'economy.openMessage must read packet.buffer once');
  assert.equal(ecoParsed.type, 'CancelLiveAuctionResponseMessage');

  const gqFlaky = makeFlakyBackingView(makeHeader('NewTicketActivityResponseMessage', 3, 5));
  const gqParsed = groupQuest.parseNewTicketActivityResponseMessage(gqFlaky.view);
  assert.equal(gqFlaky.getReads(), 1, 'groupQuest.openMessage must read packet.buffer once');
  assert.equal(gqParsed.type, 'NewTicketActivityResponseMessage');
});

test('sparse arrays with polluted Array.prototype[0] are rejected by encoders and ignored/rejected by state models', () => {
  const poison = {
    type: 'POISON',
    name: 'POISON',
    table: 't',
    textIndex: 0,
    text: 'POISON',
    gameCode: 'SWG',
    cluster: 'c',
    location: { x: 1, y: 2, z: 3 },
    efficiency: 99,
    got: 1,
    resourceClassCrc: 1,
    entries: [{ key: 1, itemType: 2, nameId: { table: 't', textIndex: 0, text: 'POISON' } }],
    names: ['POISON'],
    categoryName: 'POISON',
    categoryId: 999,
    subCategories: [],
    isBugType: false,
    isServiceType: false,
    ticketId: 999,
    commentId: 999,
    id: 999,
    title: 'POISON',
    matchPercent: 100,
    roomType: 0,
    moderated: false,
    path: 'SWG.c.poison',
    owner: { gameCode: 'SWG', cluster: 'c', name: 'POISON' },
    creator: { gameCode: 'SWG', cluster: 'c', name: 'POISON' },
    moderators: [],
    invitees: [],
    count: 1,
    expertiseModifier: 0,
    clusterId: 1,
    clusterName: 'POISON',
    timeZone: 0,
    attributeName: 'a',
    comparison: 0,
    value: '1',
  };

  const sparse = new Array(1);

  withPollutedArrayProto0(poison, () => {
    // Encoders must throw LoginError instead of pulling Array.prototype[0].
    assertLoginError(
      () => coreWorld.encodeSuiEventNotification({
        pageId: 1,
        subscribedEventIndex: 0,
        subscribedProperties: sparse,
      }),
      'coreWorld.encodeSuiEventNotification rejects sparse array',
      ['invalid'],
    );
    assertLoginError(
      () => tutorial.encodeCreateClientPathMessage({ pointList: sparse }),
      'tutorial.encodeCreateClientPathMessage rejects sparse array',
      ['invalid'],
    );
    assertLoginError(
      () => loginCentral.encodeLoginEnumCluster({ data: sparse, maxCharactersPerAccount: 2 }),
      'loginCentral.encodeLoginEnumCluster rejects sparse array',
      ['invalid'],
    );
    assertLoginError(
      () => chatSocial.encodeChatInviteGroupMembersToRoom({
        invitorNetworkId: 1n,
        groupLeaderId: { gameCode: 'SWG', cluster: 'c', name: 'leader' },
        roomName: 'SWG.c.r',
        invitedMembers: sparse,
      }),
      'chatSocial.encodeChatInviteGroupMembersToRoom rejects sparse array',
      ['invalidMessage'],
    );
    assertLoginError(
      () => clientRequest.encodeAuctionQueryHeadersMessage({
        locationSearchType: 0,
        requestId: 1,
        searchType: 0,
        itemType: 0,
        itemTypeExactMatch: false,
        itemTemplateId: 0,
        priceFilterMin: 0,
        priceFilterMax: 100,
        priceFilterIncludesFee: false,
        advancedSearch: sparse,
      }),
      'clientRequest.encodeAuctionQueryHeadersMessage rejects sparse array',
      ['invalid'],
    );
    assertLoginError(
      () => craftingBuff.encodeBuffBuilderChangeMessage({
        bufferId: 1n,
        recipientId: 2n,
        startingTime: 0,
        bufferRequiredCredits: 0,
        accepted: false,
        origin: 0,
        components: sparse,
      }),
      'craftingBuff.encodeBuffBuilderChangeMessage rejects sparse array',
      ['invalidMessage'],
    );

    // State models must not ingest Array.prototype[0].
    const ecoModel = new economy.BazaarSurveyModel();
    assertLoginError(
      () => ecoModel.apply({ type: 'SurveyMessage', data: sparse }),
      'economy.BazaarSurveyModel SurveyMessage rejects sparse data',
      ['protocol'],
    );
    assertLoginError(
      () => ecoModel.apply({ type: 'CommoditiesItemTypeListResponse', version: 1, itemTypes: sparse }),
      'economy.BazaarSurveyModel CommoditiesItemTypeListResponse rejects sparse itemTypes',
      ['protocol'],
    );
    assertLoginError(
      () => ecoModel.apply({ type: 'CommoditiesResourceTypeListResponse', version: 1, resourceTypes: sparse }),
      'economy.BazaarSurveyModel CommoditiesResourceTypeListResponse rejects sparse resourceTypes',
      ['protocol'],
    );

    const roomModel = new chatRoom.ChatRoomStateModel();
    const okRoom = roomModel.apply({
      type: 'ChatOnCreateRoom',
      sequence: 1,
      resultCode: 0,
      roomData: {
        id: 1,
        roomType: 0,
        moderated: false,
        path: 'SWG.c.room',
        owner: { gameCode: 'SWG', cluster: 'c', name: 'owner' },
        creator: { gameCode: 'SWG', cluster: 'c', name: 'owner' },
        title: 'room',
        moderators: sparse,
        invitees: sparse,
      },
    });
    assert.equal(okRoom, true);
    assert.deepEqual(roomModel.getModerators('SWG.c.room'), []);

    const ticketModel = new groupQuest.SupportTicketModel();
    assertLoginError(
      () => ticketModel.apply({ type: 'RequestCategoriesResponseMessage', result: 0, categories: sparse }),
      'groupQuest.SupportTicketModel RequestCategoriesResponseMessage rejects sparse categories',
      ['protocol'],
    );
    assertLoginError(
      () => ticketModel.apply({
        type: 'RequestCategoriesResponseMessage',
        result: 0,
        categories: [{ categoryName: 'root', categoryId: 1, subCategories: sparse, isBugType: false, isServiceType: false }],
      }),
      'groupQuest.SupportTicketModel cloneCategory rejects sparse subCategories',
      ['protocol'],
    );
    assertLoginError(
      () => ticketModel.apply({ type: 'GetTicketsResponseMessage', result: 0, totalNumTickets: 1, tickets: sparse }),
      'groupQuest.SupportTicketModel GetTicketsResponseMessage rejects sparse tickets',
      ['protocol'],
    );
    assertLoginError(
      () => ticketModel.apply({ type: 'GetCommentsResponseMessage', result: 0, comments: sparse }),
      'groupQuest.SupportTicketModel GetCommentsResponseMessage rejects sparse comments',
      ['protocol'],
    );
    assertLoginError(
      () => ticketModel.apply({ type: 'SearchKnowledgeBaseResponseMessage', result: 0, searchResults: sparse }),
      'groupQuest.SupportTicketModel SearchKnowledgeBaseResponseMessage rejects sparse searchResults',
      ['protocol'],
    );

    const voiceModel = new chatVoice.ChatVoiceStateModel();
    assert.equal(voiceModel.apply({ type: 'ChatRoomList', rooms: sparse }), true);
    assert.deepEqual(voiceModel.snapshot().rooms, []);
    assert.equal(voiceModel.apply({ type: 'ChatOnGetFriendsList', character: 1n, friends: sparse }), true);
    assert.deepEqual(voiceModel.snapshot().friends, []);
    assert.equal(voiceModel.apply({ type: 'ChatOnGetIgnoreList', character: 1n, ignores: sparse }), true);
    assert.deepEqual(voiceModel.snapshot().ignores, []);
    assert.equal(voiceModel.apply({
      type: 'ChatQueryRoomResults',
      roomData: {
        id: 1,
        roomType: 0,
        moderated: false,
        path: 'SWG.c.r',
        owner: { gameCode: 'SWG', cluster: 'c', name: 'o' },
        creator: { gameCode: 'SWG', cluster: 'c', name: 'o' },
        title: 't',
        moderators: sparse,
        invitees: sparse,
      },
      avatars: sparse,
      invitees: sparse,
      moderators: sparse,
      banned: sparse,
    }), true);
    assert.deepEqual(voiceModel.getRoom(1).avatars, []);
    assert.deepEqual(voiceModel.getRoom(1).data.moderators, []);
  });
});

test('NaN, Infinity, -0, float32 overflow (1e40), BigInt boundaries, and lone surrogates throw LoginError', () => {
  for (const badFloat of [NaN, Infinity, -Infinity, 1e40, -1e40]) {
    assertLoginError(
      () => environment.encodeServerWeatherMessage({ index: 0, windVelocity: { x: badFloat, y: 0, z: 0 } }),
      `environment float32 ${badFloat}`,
      ['invalid'],
    );
    assertLoginError(
      () => hud.encodeClientMfdStatusUpdateMessage({
        sceneName: 'tatooine',
        objectId: 1n,
        worldPosition: { x: badFloat, y: 0, z: 0 },
        range: 10,
      }),
      `hud float32 ${badFloat}`,
      ['invalid'],
    );
  }

  for (const badId of [-(1n << 63n) - 1n, 1n << 63n, 1n << 64n, 1n << 128n, '99999999999999999999', '-99999999999999999999']) {
    assertLoginError(
      () => environment.encodeServerTimeMessage(badId),
      `environment int64 ${badId}`,
      ['invalid'],
    );
    assertLoginError(
      () => trade.encodeAddItemMessage(badId),
      `trade int64 ${badId}`,
      ['invalid'],
    );
    assertLoginError(
      () => hud.encodeUpdatePostureMessage({ posture: 0, target: badId }),
      `hud int64 ${badId}`,
      ['invalid'],
    );
  }

  // Valid signed int64 boundary values including -1n and 0n succeed.
  for (const okId of [-1n, 0n, -(1n << 63n), (1n << 63n) - 1n]) {
    const encoded = environment.encodeServerTimeMessage(okId);
    assert.equal(environment.parseServerTimeMessage(encoded).timeSeconds, String(okId));
  }

  // -0 round-trips cleanly as finite IEEE 754 float32 (-0 or +0).
  const negZero = environment.encodeServerWeatherMessage({ index: 0, windVelocity: { x: -0, y: 0, z: 0 } });
  const parsedNegZero = environment.parseServerWeatherMessage(negZero);
  assert.ok(parsedNegZero.windVelocity.x === 0 && Number.isFinite(parsedNegZero.windVelocity.x));

  // Lone UTF-16 surrogate rejected by strict string encoders.
  assertLoginError(
    () => loginSession.encodeSetSessionKey('\ud800'),
    'loginSession rejects lone surrogate',
    ['invalid'],
  );
  assertLoginError(
    () => hud.encodeExecuteConsoleCommand({ command: '\udfff' }),
    'hud rejects lone surrogate',
    ['invalid'],
  );
});

test('__proto__, constructor, and prototype keys never pollute Object.prototype', () => {
  const sentinel = 'f5_752_polluted';
  const dangerousKeys = ['__proto__', 'constructor', 'prototype'];

  const charStore = new character.CharacterStateStore();
  for (const key of dangerousKeys) {
    charStore.apply({
      type: 'FactionResponseMessage',
      rebel: 0,
      imperial: 0,
      criminal: 0,
      npcFactionNames: [key],
      npcFactionValues: [1234],
    });
    assert.equal(charStore.getFactionStanding(key), 1234);
    assert.equal(Object.prototype[sentinel], undefined);
  }

  const combatTracker = new combat.CombatEffectTracker();
  for (const key of dangerousKeys) {
    combatTracker.apply({
      type: 'PlayClientEffectObjectMessage',
      file: key,
      objectId: 1n,
      hardpoint: key,
      label: key,
      extra: JSON.parse(`{"${key}":{"${sentinel}":true}}`),
    });
    assert.equal(({})[sentinel], undefined);
  }

  const galModel = new galaxy.GalaxyMapTravelModel();
  for (const key of dangerousKeys) {
    galModel.apply({
      type: 'EnterTicketPurchaseModeMessage',
      planetName: key,
      travelPointName: key,
      instantTravel: false,
    });
    assert.equal(({})[sentinel], undefined);
  }

  assert.equal(Object.hasOwn(Object.prototype, sentinel), false);
});

test('malformed, truncated, 0xff-filled, and PRNG-fuzzed packets across all 250 opcodes never leak non-LoginError', () => {
  const nextRand = createPrng(0xf5752a1);
  const fills = [0x00, 0x01, 0x7f, 0x80, 0xff];
  const memberCounts = [0, 1, 2, 3, 4, 5, 10, 0xffff];
  const tailSizes = [0, 1, 4, 8, 16, 48];

  for (const name of PARITY_WIRE_MESSAGE_NAMES) {
    const cmd = opcode(name);
    for (const mc of memberCounts) {
      for (const fill of fills) {
        for (const tail of tailSizes) {
          const buf = new Uint8Array(6 + tail);
          buf.fill(fill);
          const dv = new DataView(buf.buffer);
          dv.setUint16(0, mc, true);
          dv.setUint32(2, cmd, true);
          const sub = makeSubarray(buf, 5, 7, 0xa5);
          try {
            parseParityMessage(sub.view);
          } catch (err) {
            assert.ok(
              err instanceof LoginError,
              `opcode ${name} mc=${mc} fill=0x${fill.toString(16)} tail=${tail} leaked ${err?.constructor?.name}: ${err?.message}`,
            );
          }
          assertSentinelsIntact(sub);
        }
      }
    }

    // 8 deterministic PRNG-fuzzed bodies per opcode (2,000 total).
    for (let trial = 0; trial < 8; trial += 1) {
      const tail = nextRand() % 128;
      const buf = new Uint8Array(6 + tail);
      for (let i = 6; i < buf.length; i += 1) buf[i] = nextRand() & 0xff;
      const dv = new DataView(buf.buffer);
      dv.setUint16(0, (nextRand() % 12) + 1, true);
      dv.setUint32(2, cmd, true);
      try {
        parseParityMessage(buf);
      } catch (err) {
        assert.ok(
          err instanceof LoginError,
          `PRNG fuzz ${name} trial=${trial} leaked ${err?.constructor?.name}: ${err?.message}`,
        );
      }
    }
  }
});
