import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode } from '../lib/login.js';
import {
  PARITY_CM_CODEC_CODES,
  PARITY_CM_OVERLAPS,
  PARITY_OBJECT_TAGS,
  PARITY_WIRE_MESSAGE_NAMES,
  PARITY_WIRE_OVERLAPS,
  UI_MEDIATOR_MODEL_NAMES,
  getParityControllerOwner,
  getParityCoverageSummary,
  getParityWireOwner,
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from '../lib/parity/index.js';

// Wire encoders across modules that export them
import { encodeClientNotificationBoxMessage } from '../lib/parity/hud-messages.js';
import { encodeAbortTradeMessage, encodeClientOpenContainerMessage } from '../lib/parity/trade-messages.js';
import { encodeServerTimeMessage } from '../lib/parity/environment-messages.js';
import { encodeErrorMessage, encodeLogoutMessage } from '../lib/parity/core-world-messages.js';
import { encodeCloseHolocronMessage, encodeCreateClientPathMessage } from '../lib/parity/tutorial-holocron-messages.js';
import { encodeSetSessionKey } from '../lib/parity/login-session-messages.js';
import { encodeRefreshCharacterList } from '../lib/parity/login-central-messages.js';
import { encodeChatDestroyRoom } from '../lib/parity/chat-room-messages.js';
import { encodeChatChangeFriendStatus } from '../lib/parity/chat-social-messages.js';
import { encodeChatRequestPersistentMessage } from '../lib/parity/mail-misc-messages.js';
import { encodeCancelTicketMessage } from '../lib/parity/group-quest-messages.js';
import { encodeAcceptAuctionMessage } from '../lib/parity/client-request-messages.js';
import { encodeConnectPlayerMessage } from '../lib/parity/crafting-buff-messages.js';
import { encodeVoiceChatKick } from '../lib/parity/chat-voice-messages.js';
import { encodeHeartBeat } from '../lib/parity/client-misc-messages.js';

// Controller encoders across waves 1-7
import { encodePosture } from '../lib/parity/controller-messages.js';
import {
  encodeQuestTaskCounter,
  encodeSecureTrade,
  encodeShowCombatText,
  encodeStopNpcConversation,
} from '../lib/parity/controller-wave2.js';
import { encodeHarvesterActivate } from '../lib/parity/controller-wave3.js';
import { encodeShipStopFiring } from '../lib/parity/controller-wave4.js';
import { encodeCancelCraftingSession } from '../lib/parity/controller-wave5.js';
import { encodeAddIgnoreIntersect } from '../lib/parity/controller-wave6.js';
import { encodeAttributesDirty } from '../lib/parity/controller-wave7.js';

class BufWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  text(s = '') { const raw = Buffer.from(s, 'utf8'); this.u16(raw.length); this.parts.push(raw); return this; }
  wide(s = '') { const raw = Buffer.from(s, 'utf16le'); this.u32(s.length); this.parts.push(raw); return this; }
  vec() { return this.u32(0).u32(0); } // empty AutoDeltaVector / Map / Set
  build() { return Buffer.concat(this.parts); }
}

function wireMsg(name, memberCount, body = Buffer.alloc(0)) {
  return new BufWriter().u16(memberCount).u32(opcode(name)).build().length
    ? Buffer.concat([new BufWriter().u16(memberCount).u32(opcode(name)).build(), body])
    : body;
}

function makeObjectPacket(tag, packageId, payloadBuf, delta = false) {
  const header = Buffer.alloc(23);
  header.writeUInt16LE(5, 0);
  header.writeUInt32LE(opcode(delta ? 'DeltasMessage' : 'BaselinesMessage'), 2);
  header.writeBigInt64LE(1234n, 6);
  header.write(tag, 14, 4, 'ascii');
  header.writeUInt8(packageId, 18);
  header.writeUInt32LE(payloadBuf.length, 19);
  return Buffer.concat([header, payloadBuf]);
}

test('parity index has zero duplicates, sorted arrays, and consistent summary counts', () => {
  assert.equal(new Set(PARITY_WIRE_MESSAGE_NAMES).size, PARITY_WIRE_MESSAGE_NAMES.length);
  assert.equal(new Set(PARITY_CM_CODEC_CODES).size, PARITY_CM_CODEC_CODES.length);
  assert.equal(new Set(PARITY_OBJECT_TAGS).size, PARITY_OBJECT_TAGS.length);
  assert.equal(new Set(UI_MEDIATOR_MODEL_NAMES).size, UI_MEDIATOR_MODEL_NAMES.length);

  assert.deepEqual([...PARITY_WIRE_MESSAGE_NAMES].sort(), PARITY_WIRE_MESSAGE_NAMES);
  assert.deepEqual([...PARITY_CM_CODEC_CODES].sort((a, b) => a - b), PARITY_CM_CODEC_CODES);
  assert.deepEqual([...PARITY_OBJECT_TAGS].sort(), PARITY_OBJECT_TAGS);

  const summary = getParityCoverageSummary();
  assert.equal(summary.wireMessages, PARITY_WIRE_MESSAGE_NAMES.length);
  assert.equal(summary.wireMessages, 250);
  assert.equal(summary.wireOverlapsResolved, PARITY_WIRE_OVERLAPS.length);
  assert.equal(summary.controllerCodecs, PARITY_CM_CODEC_CODES.length);
  assert.equal(summary.controllerCodecs, 174);
  assert.deepEqual(PARITY_CM_OVERLAPS, [277, 1089, 1114]);
  assert.equal(summary.controllerOverlapsResolved, 3);
  assert.equal(summary.objectTags, 17);
  assert.equal(summary.uiMediatorModels, 30);

  // BuffBuilder* are ObjControllerMessage payloads, excluded from standalone wire dispatch.
  assert.equal(PARITY_WIRE_MESSAGE_NAMES.includes('BuffBuilderStartMessage'), false);
  assert.equal(PARITY_WIRE_MESSAGE_NAMES.includes('BuffBuilderChangeMessage'), false);
});

test('canonical precedence resolves wire and controller overlaps deterministically', () => {
  assert.equal(getParityWireOwner('ErrorMessage'), 'core-world-messages');
  assert.equal(getParityWireOwner('CancelTicketMessage'), 'group-quest-messages');
  assert.equal(getParityWireOwner('ClientOpenContainerMessage'), 'trade-messages');
  assert.equal(getParityWireOwner('PlayMusicMessage'), 'combat-messages');
  assert.equal(getParityWireOwner('CreateClientPathMessage'), 'tutorial-holocron-messages');
  assert.equal(getParityWireOwner('EnterTicketPurchaseModeMessage'), 'galaxy-messages');
  assert.equal(getParityWireOwner('ChatOnCreateRoom'), 'chat-room-messages');
  assert.equal(getParityWireOwner('ChatOnChangeFriendStatus'), 'chat-social-messages');

  // Controller overlaps 277, 1089, 1114 all resolve to controller-wave2 (stricter enum validation).
  for (const code of [277, 1089, 1114]) {
    assert.equal(getParityControllerOwner(code), 'controller-wave2');
  }
});

test('parseParityMessage dispatches across all 20 wire modules and handles Uint8Array', () => {
  const samples = [
    // hud-messages
    encodeClientNotificationBoxMessage({
      sequenceId: 1,
      player: '1',
      contents: 'Notice',
      useNotificationIcon: false,
      iconStyle: 0,
      timeout: 5,
      channel: 0,
      sound: '',
    }),
    // trade-messages (+ overlap winner ClientOpenContainerMessage)
    encodeAbortTradeMessage(),
    encodeClientOpenContainerMessage('20', ''),
    // combat-messages (+ overlap winner PlayMusicMessage)
    wireMsg('PlayMusicMessage', 5, new BufWriter().text('m.mp3').id('1').u32(0).u8(0).build()),
    // character-messages
    wireMsg('CharacterNameChanged', 2, new BufWriter().text('swg').id('1').wide('Luke').build()),
    // economy-messages
    wireMsg('IsVendorOwnerResponseMessage', 6, new BufWriter().i32(0).i32(0).id('1').text('market').u16(10).build()),
    // galaxy-messages (+ overlap winner EnterTicketPurchaseModeMessage)
    wireMsg('EnterTicketPurchaseModeMessage', 4, new BufWriter().text('tatooine').text('eisley').u8(0).build()),
    // space-messages
    wireMsg('DestroyShipMessage', 3, new BufWriter().id('50').f32(1.0).build()),
    // environment-messages
    encodeServerTimeMessage('1700000000'),
    // core-world-messages (+ overlap winner ErrorMessage)
    encodeLogoutMessage(),
    encodeErrorMessage({ errorName: 'err', description: 'desc', fatal: false }),
    // tutorial-holocron-messages (+ overlap winner CreateClientPathMessage)
    encodeCloseHolocronMessage(),
    encodeCreateClientPathMessage({ pointList: [{ x: 1, y: 2, z: 3 }] }),
    // login-session-messages
    encodeSetSessionKey({ sessionKey: 'abc' }),
    // login-central-messages
    encodeRefreshCharacterList(),
    // chat-room-messages
    encodeChatDestroyRoom({ sequence: 1, roomId: 10 }),
    // chat-social-messages
    encodeChatChangeFriendStatus({
      characterName: { game: 'SWG', server: 's', name: 'me' },
      friendName: { game: 'SWG', server: 's', name: 'f' },
      sequence: 1,
      add: true,
    }),
    // mail-misc-messages
    encodeChatRequestPersistentMessage({ sequence: 1, messageId: 10 }),
    // group-quest-messages (+ overlap winner CancelTicketMessage)
    encodeCancelTicketMessage({ ticketId: 7, comment: 'c', stationId: 0 }),
    // client-request-messages
    encodeAcceptAuctionMessage({ itemId: '9' }),
    // crafting-buff-messages
    encodeConnectPlayerMessage({ stationId: 1 }),
    // chat-voice-messages
    encodeVoiceChatKick({ requester: '2', channelName: 'c', kickeeId: '1', kickeeName: 'bad' }),
    // client-misc-messages
    encodeHeartBeat(),
  ];

  for (const pkt of samples) {
    const asBuf = parseParityMessage(pkt);
    assert.ok(asBuf && typeof asBuf.type === 'string', `Expected decoded message, got ${asBuf}`);
    const view = new Uint8Array(pkt.length);
    view.set(pkt);
    assert.deepEqual(parseParityMessage(view), asBuf);
  }

  // Unknown opcode returns undefined cleanly
  const unknown = Buffer.alloc(6);
  unknown.writeUInt16LE(1, 0);
  unknown.writeUInt32LE(opcode('CompletelyUnknownWireMsg'), 2);
  assert.equal(parseParityMessage(unknown), undefined);
});

test('parseParityControllerPayload dispatches across all 7 controller waves and overlap codes', () => {
  // Wave 1 (controller-messages)
  const posture = parseParityControllerPayload(305, encodePosture({ posture: 2, isClientImmediate: true }));
  assert.ok(posture);

  // Wave 2 overlaps: 277, 1089, 1114
  assert.ok(parseParityControllerPayload(277, encodeSecureTrade({ tradeMessageId: 0, initiator: '1', recipient: '2' })));
  assert.ok(parseParityControllerPayload(1089, encodeQuestTaskCounter({ questName: 'q', taskId: 1, sourceName: 's', counter: 2, counterMax: 5 })));
  assert.ok(parseParityControllerPayload(1114, encodeShowCombatText({
    defenderId: '2',
    attackerId: '1',
    outputTextId: { table: 'combat', index: 0, name: 'hit' },
    outputTextOOB: '',
    scale: 1,
    r: 255,
    g: 0,
    b: 0,
    flags: 0,
  })));

  // Wave 2 stricter enum check on 277 rejects invalid tradeMessageId >= 7
  const badTrade = Buffer.alloc(20);
  badTrade.writeInt32LE(99, 0);
  assert.throws(() => parseParityControllerPayload(277, badTrade));

  // Wave 2..7 non-overlap samples
  assert.ok(parseParityControllerPayload(222, encodeStopNpcConversation({
    npcId: '1',
    finalMessageId: { table: 'npc', index: 0, name: 'bye' },
    finalMessageProse: '',
    finalResponse: '',
  })));
  assert.ok(parseParityControllerPayload(229, encodeHarvesterActivate({ id: '1' })));
  assert.ok(parseParityControllerPayload(1200, encodeShipStopFiring({ weaponIndex: 0 })));
  assert.ok(parseParityControllerPayload(272, encodeCancelCraftingSession({ sequenceId: 1 })));
  assert.ok(parseParityControllerPayload(1042, encodeAddIgnoreIntersect({ id: '1' })));
  assert.ok(parseParityControllerPayload(556, encodeAttributesDirty()));

  // Unknown CM code returns undefined
  assert.equal(parseParityControllerPayload(999999, Buffer.alloc(0)), undefined);
  assert.equal(parseParityControllerPayload(NaN, Buffer.alloc(0)), undefined);
});

test('parseParityObjectMessage routes OERC, DLIG, and PIHS and handles Uint8Array + unknown tags', () => {
  // GILD (DLIG) pkg 3 (valid minimal baseline: 0 fields)
  const emptyBaseline = new BufWriter().u16(0).build();
  const gildPkt = makeObjectPacket('DLIG', 3, emptyBaseline, false);
  const gildView = new Uint8Array(gildPkt.length);
  gildView.set(gildPkt);
  const parsedGild = parseParityObjectMessage(gildView);
  assert.equal(parsedGild.wireTag, 'DLIG');

  // SHIP (PIHS) pkg 1 empty delta routes to object-baselines-ship.js
  const emptyDelta = new BufWriter().u16(0).build();
  const shipDeltaPkt = makeObjectPacket('PIHS', 1, emptyDelta, true);
  const shipView = new Uint8Array(shipDeltaPkt.length);
  shipView.set(shipDeltaPkt);
  const parsedShip = parseParityObjectMessage(shipView);
  assert.equal(parsedShip.wireTag, 'PIHS');

  // CREO (OERC) pkg 6 empty delta routes to object-baselines.js
  const creoDeltaPkt = makeObjectPacket('OERC', 6, emptyDelta, true);
  const creoView = new Uint8Array(creoDeltaPkt.length);
  creoView.set(creoDeltaPkt);
  const parsedCreo = parseParityObjectMessage(creoView);
  assert.equal(parsedCreo.wireTag, 'OERC');

  // Unknown tag & non-object opcode return undefined cleanly
  assert.equal(parseParityObjectMessage(makeObjectPacket('XXXX', 3, Buffer.alloc(0), false)), undefined);
  assert.equal(parseParityObjectMessage(encodeHeartBeat()), undefined);
});
