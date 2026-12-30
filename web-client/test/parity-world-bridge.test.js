import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode } from '../lib/login.js';
import {
  BRIDGE_STORE_NAMES,
  BRIDGE_SUPPORTED_MESSAGE_NAMES,
  BRIDGE_SUPPORTED_OPCODES,
  DEFAULT_BRIDGE_STATS,
  ParityWorldSession,
} from '../lib/parity/world-bridge.js';
import {
  encodeAttributeListMessage,
  encodeCmdStartScene,
  encodeSceneCreateObjectByCrc,
  encodeSceneCreateObjectByName,
  encodeSceneDestroyObject,
  encodeSceneEndBaselines,
  encodeSuiCreatePageMessage,
  encodeSuiForceClosePage,
  encodeSuiUpdatePageMessage,
  encodeUpdateContainmentMessage,
} from '../lib/parity/core-world-messages.js';
import {
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
} from '../lib/parity/hud-messages.js';
import {
  encodeAddItemMessage,
  encodeGiveMoneyMessage,
} from '../lib/parity/trade-messages.js';
import {
  encodeServerNowEpochTime,
  encodeServerTimeMessage,
  encodeServerWeatherMessage,
} from '../lib/parity/environment-messages.js';
import { encodeShipUpdateTransformMessage } from '../lib/parity/space-messages.js';
import { encodeVoiceChatInvite, encodeVoiceChatKick } from '../lib/parity/chat-voice-messages.js';
import {
  encodeCloseHolocronMessage,
  encodeNewbieTutorialEnableHudElement,
  encodeOpenHolocronToPageMessage,
} from '../lib/parity/tutorial-holocron-messages.js';
import {
  CM_CODES,
  encodeObjControllerMessage,
} from '../lib/parity/controller-messages.js';
import { encodeShowCombatText } from '../lib/parity/controller-wave2.js';
import { PVP_FACTIONS, PVP_FLAGS, POSTURES } from '../lib/parity/combat-state-rules.js';

class BufWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  text(s = '') {
    const raw = Buffer.from(s, 'utf8');
    this.u16(raw.length);
    this.parts.push(raw);
    return this;
  }
  wide(s = '') {
    const raw = Buffer.from(s, 'utf16le');
    this.u32(s.length);
    this.parts.push(raw);
    return this;
  }
  avatar(gameCode, cluster, name) {
    return this.text(gameCode).text(cluster).text(name);
  }
  build() { return Buffer.concat(this.parts); }
}

function wireMsg(name, memberCount, body = Buffer.alloc(0)) {
  const hdr = new BufWriter().u16(memberCount).u32(opcode(name)).build();
  return Buffer.concat([hdr, body]);
}

function makeSubarrayUint8(buf, padBefore = 7, padAfter = 5) {
  const backing = new Uint8Array(buf.byteLength + padBefore + padAfter);
  backing.fill(0xee);
  backing.set(buf, padBefore);
  return backing.subarray(padBefore, padBefore + buf.byteLength);
}

function makeObjectPacket(tag, targetId, packageId, payloadBuf, delta = false) {
  const hdr = Buffer.alloc(23);
  hdr.writeUInt16LE(5, 0);
  hdr.writeUInt32LE(opcode(delta ? 'DeltasMessage' : 'BaselinesMessage'), 2);
  hdr.writeBigInt64LE(BigInt(targetId), 6);
  hdr.write(tag, 14, 4, 'ascii');
  hdr.writeUInt8(packageId, 18);
  hdr.writeUInt32LE(payloadBuf.length, 19);
  return Buffer.concat([hdr, payloadBuf]);
}

function makeSuiPageData(pageId, pageName = 'Script.messageBox') {
  return {
    pageId,
    pageName,
    commands: [],
    associatedObjectId: '100',
    associatedLocation: { x: 1, y: 2, z: 3 },
    maxRangeFromObject: 32,
  };
}

test('ParityWorldSession construction, constants, getSnapshot() JSON safety, and reset()', () => {
  assert.equal(BRIDGE_STORE_NAMES.length, 15);
  assert.deepEqual(DEFAULT_BRIDGE_STATS, {
    received: 0,
    decoded: 0,
    handled: 0,
    unhandled: 0,
    errors: 0,
  });
  assert.ok(BRIDGE_SUPPORTED_MESSAGE_NAMES.length > 100);
  assert.equal(new Set(BRIDGE_SUPPORTED_OPCODES).size, BRIDGE_SUPPORTED_OPCODES.length);

  const session = new ParityWorldSession({
    trade: { selfId: '100' },
    combatSpam: { playerId: '100' },
  });

  for (const storeName of BRIDGE_STORE_NAMES) {
    assert.ok(session[storeName], `missing store ${storeName}`);
  }

  const snap = session.getSnapshot();
  assert.deepEqual(snap.stats, { ...DEFAULT_BRIDGE_STATS, byOpcode: {} });
  assert.equal(Object.keys(snap.stores).length, 15);
  assert.equal(typeof JSON.stringify(snap), 'string');

  // Mutating returned snapshot must not affect live session state.
  snap.stats.received = 999;
  snap.stores.entities.activeCount = 999;
  assert.equal(session.getSnapshot().stats.received, 0);
  assert.equal(session.getSnapshot().stores.entities.activeCount, 0);

  // Verify reset clears all stores and stats cleanly while preserving entity life monotonicity.
  const spawnRes = session.ingestRaw(
    encodeSceneCreateObjectByName({
      networkId: '2001',
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: 3 } },
      templateName: 'object/creature/player/shared_human_male.iff',
      hyperspace: false,
    }),
  );
  assert.equal(spawnRes.ok, true);
  assert.deepEqual(spawnRes.routed, ['entities']);
  const firstLife = session.entities.snapshotEntity('2001').life;
  assert.ok(firstLife >= 1);

  session.reset();
  const afterReset = session.getSnapshot();
  assert.deepEqual(afterReset.stats, { ...DEFAULT_BRIDGE_STATS, byOpcode: {} });
  assert.equal(afterReset.stores.entities.activeCount, 0);
  assert.equal(afterReset.stores.entities.lastLife, firstLife);

  session.ingestRaw(
    encodeSceneCreateObjectByName({
      networkId: '2001',
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: 3 } },
      templateName: 'object/creature/player/shared_human_male.iff',
      hyperspace: false,
    }),
  );
  assert.ok(session.entities.snapshotEntity('2001').life > firstLife);
});

test('routes entity lifecycle, containment, attributes, posture, pvp, baselines/deltas, and CmdStartScene', () => {
  const session = new ParityWorldSession();

  // CmdStartScene routes to BOTH entities and environment.
  const start = session.ingestRaw(
    encodeCmdStartScene({
      disableWorldSnapshot: false,
      objectId: '100',
      sceneName: 'tatooine',
      startPosition: { x: 10, y: 20, z: 30 },
      startYaw: 1.5,
      templateName: 'object/creature/player/shared_human_male.iff',
      timeSeconds: '3600',
      serverEpoch: 1700000000,
    }),
    { nowSec: 12 },
  );
  assert.equal(start.ok, true);
  assert.equal(start.name, 'CmdStartScene');
  assert.deepEqual(start.routed, ['entities', 'environment']);
  assert.equal(session.entities.snapshotEntity('100').ready, true);
  assert.equal(session.environment.sample().hasServerTime, true);
  assert.equal(session.environment.sample().epochSeconds, 1700000000);

  // SceneCreateObjectByCrc
  const crcSpawn = session.ingestRaw(
    encodeSceneCreateObjectByCrc({
      networkId: '200',
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 5, y: 0, z: 6 } },
      templateCrc: 0x12345678,
      hyperspace: false,
    }),
  );
  assert.equal(crcSpawn.ok, true);
  assert.deepEqual(crcSpawn.routed, ['entities']);
  assert.equal(session.entities.snapshotEntity('200').template, `crc:${0x12345678}`);

  // UpdateContainmentMessage
  const contain = session.ingestRaw(
    encodeUpdateContainmentMessage({ networkId: '200', containerId: '100', slotArrangement: 4 }),
  );
  assert.equal(contain.ok, true);
  assert.deepEqual(contain.routed, ['entities']);
  assert.equal(session.entities.snapshotEntity('200').parent, '100');

  // AttributeListMessage
  const attrs = session.ingestRaw(
    encodeAttributeListMessage({
      networkId: '200',
      staticItemName: 'test_item',
      data: [{ name: 'condition', value: '100/100' }],
      revision: 3,
    }),
  );
  assert.equal(attrs.ok, true);
  assert.deepEqual(attrs.routed, ['entities']);
  assert.equal(session.entities.getSubsystem('200', 'attributes').staticItemName, 'test_item');

  // UpdatePostureMessage
  const posture = session.ingestRaw(
    encodeUpdatePostureMessage({ target: '100', posture: POSTURES.Crouched }),
  );
  assert.equal(posture.ok, true);
  assert.deepEqual(posture.routed, ['entities']);
  assert.equal(session.entities.getSubsystem('100', 'posture').name, 'crouched');

  // UpdatePvpStatusMessage
  const pvp = session.ingestRaw(
    encodeUpdatePvpStatusMessage({
      target: '100',
      flags: PVP_FLAGS.Declared | PVP_FLAGS.IsPlayer,
      factionId: PVP_FACTIONS.Rebel,
    }),
  );
  assert.equal(pvp.ok, true);
  assert.deepEqual(pvp.routed, ['entities']);
  assert.equal(session.entities.getSubsystem('100', 'pvp').decoded.overt, true);

  // SceneEndBaselines
  const endBase = session.ingestRaw(encodeSceneEndBaselines('200'));
  assert.equal(endBase.ok, true);
  assert.deepEqual(endBase.routed, ['entities']);
  assert.equal(session.entities.snapshotEntity('200').ready, true);

  // Raw binary BaselinesMessage (DLIG pkg 3) and DeltasMessage (PIHS pkg 1) via ingestRaw
  const emptyListPayload = new BufWriter().u16(0).build();
  const gildBasePkt = makeSubarrayUint8(makeObjectPacket('DLIG', '400', 3, emptyListPayload, false), 3, 2);
  const rGild = session.ingestRaw(gildBasePkt);
  assert.equal(rGild.ok, true);
  assert.equal(rGild.name, 'BaselinesMessage');
  assert.deepEqual(rGild.routed, ['entities']);
  assert.ok(session.entities.getSubsystem('400', 'baselines')['DLIG:3']);

  const shipDeltaPkt = makeSubarrayUint8(makeObjectPacket('PIHS', '401', 1, emptyListPayload, true), 4, 4);
  const rShipDelta = session.ingestRaw(shipDeltaPkt);
  assert.equal(rShipDelta.ok, true);
  assert.equal(rShipDelta.name, 'DeltasMessage');
  assert.deepEqual(rShipDelta.routed, ['entities']);
  assert.ok(session.entities.getSubsystem('401', 'baselines')['PIHS:1']);

  // Decoded BaselinesMessage/DeltasMessage with __proto__ safety + field merge
  const baseRes = session.ingestDecoded({
    type: 'BaselinesMessage',
    target: '300',
    wireTag: 'OERC',
    packageId: 3,
    objectType: 'CREO',
    fields: { complexity: 1.5, __proto__: { polluted: true } },
  });
  assert.equal(baseRes.ok, true);
  assert.deepEqual(baseRes.routed, ['entities']);
  assert.equal(({}).polluted, undefined);
  assert.equal(session.entities.getSubsystem('300', 'baselines')['OERC:3'].fields.complexity, 1.5);

  const deltaRes = session.ingestDecoded({
    type: 'DeltasMessage',
    target: '300',
    wireTag: 'OERC',
    packageId: 3,
    objectType: 'CREO',
    fields: { posture: 2 },
  });
  assert.equal(deltaRes.ok, true);
  assert.deepEqual(deltaRes.routed, ['entities']);
  const merged = session.entities.getSubsystem('300', 'baselines')['OERC:3'].fields;
  assert.equal(merged.complexity, 1.5);
  assert.equal(merged.posture, 2);

  // Raw SceneDestroyObject
  const destroy = session.ingestRaw(encodeSceneDestroyObject({ networkId: '200', hyperspace: false }));
  assert.equal(destroy.ok, true);
  assert.deepEqual(destroy.routed, ['entities']);
  assert.equal(session.entities.snapshotEntity('200'), null);
});

test('routes binary packets into character, trade, combatEffects, economy, galaxy, space, sui, environment', () => {
  const session = new ParityWorldSession({ trade: { selfId: '100' } });

  // character: PlayerMoneyResponse
  const moneyPkt = wireMsg('PlayerMoneyResponse', 3, new BufWriter().i32(2500).i32(9000).build());
  const rChar = session.ingestRaw(moneyPkt);
  assert.equal(rChar.ok, true);
  assert.deepEqual(rChar.routed, ['character']);
  assert.deepEqual(session.character.snapshot().money, { cash: 2500, bank: 9000 });

  // trade: invalid state before BeginTradeMessage must NOT throw
  const badTrade = session.ingestRaw(encodeAddItemMessage('999'));
  assert.equal(badTrade.ok, false);
  assert.equal(typeof badTrade.error, 'string');
  assert.equal(session.getSnapshot().stats.errors, 1);

  // trade: BeginTradeMessage -> AddItemMessage -> GiveMoneyMessage
  const beginTrade = wireMsg('BeginTradeMessage', 2, new BufWriter().id('200').build());
  assert.deepEqual(session.ingestRaw(beginTrade).routed, ['trade']);
  assert.deepEqual(session.ingestRaw(encodeAddItemMessage('777')).routed, ['trade']);
  assert.deepEqual(session.ingestRaw(encodeGiveMoneyMessage(500)).routed, ['trade']);
  assert.equal(session.trade.snapshot().state, 'negotiating');
  assert.deepEqual(session.trade.snapshot().otherItems, ['777']);
  assert.equal(session.trade.snapshot().otherMoney, 500);

  // combatEffects: PlayMusicMessage
  const musicPkt = wireMsg(
    'PlayMusicMessage',
    5,
    new BufWriter().text('sound/music_cantina.snd').id('100').u32(1).bool(true).build(),
  );
  const rCombat = session.ingestRaw(musicPkt);
  assert.equal(rCombat.ok, true);
  assert.deepEqual(rCombat.routed, ['combatEffects']);
  assert.equal(session.combatEffects.getActiveMusic().musicName, 'sound/music_cantina.snd');

  // economy: IsVendorOwnerResponseMessage
  const vendorPkt = wireMsg(
    'IsVendorOwnerResponseMessage',
    6,
    new BufWriter().i32(0).i32(0).id('555').text('Mos Eisley').u16(200).build(),
  );
  const rEcon = session.ingestRaw(vendorPkt);
  assert.equal(rEcon.ok, true);
  assert.deepEqual(rEcon.routed, ['economy']);
  assert.equal(session.economy.getVendorOwnership('555').isOwner, true);

  // galaxy: EnterTicketPurchaseModeMessage
  const travelPkt = wireMsg(
    'EnterTicketPurchaseModeMessage',
    4,
    new BufWriter().text('tatooine').text('Bestine').bool(false).build(),
  );
  const rGalaxy = session.ingestRaw(travelPkt);
  assert.equal(rGalaxy.ok, true);
  assert.deepEqual(rGalaxy.routed, ['galaxy']);
  assert.equal(session.galaxy.getTicketPurchaseMode().travelPointName, 'Bestine');

  // space: ShipUpdateTransformMessage + HyperspaceMessage
  const shipPkt = encodeShipUpdateTransformMessage({
    shipId: 42,
    transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 100, y: 20, z: -50 } },
    velocity: { x: 0, y: 0, z: 10 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 1000,
  });
  const rSpace = session.ingestRaw(shipPkt);
  assert.equal(rSpace.ok, true);
  assert.deepEqual(rSpace.routed, ['space']);
  assert.equal(session.space.getShipTransform(42).syncStampLong, 1000);

  const hyperPkt = wireMsg('HyperspaceMessage', 2, new BufWriter().id('9001').build());
  assert.deepEqual(session.ingestRaw(hyperPkt).routed, ['space']);
  assert.equal(session.space.isInHyperspace('9001'), true);

  // sui: create -> update -> force close
  assert.deepEqual(session.ingestRaw(encodeSuiCreatePageMessage(makeSuiPageData(77)), { nowMs: 100 }).routed, ['sui']);
  assert.equal(session.sui.size, 1);
  assert.deepEqual(session.ingestRaw(encodeSuiUpdatePageMessage(makeSuiPageData(77)), { nowMs: 200 }).routed, ['sui']);
  assert.deepEqual(session.ingestRaw(encodeSuiForceClosePage(77)).routed, ['sui']);
  assert.equal(session.sui.size, 0);

  // environment: ServerTimeMessage, ServerNowEpochTime, ServerWeatherMessage (windVelocity -> wind)
  assert.deepEqual(session.ingestRaw(encodeServerTimeMessage('1800')).routed, ['environment']);
  assert.deepEqual(session.ingestRaw(encodeServerNowEpochTime(1750000000)).routed, ['environment']);
  assert.deepEqual(
    session.ingestRaw(encodeServerWeatherMessage({ index: 2, windVelocity: { x: 3, y: 0, z: 4 } })).routed,
    ['environment'],
  );
  const env = session.environment.sample();
  assert.equal(env.timeSeconds, 1800);
  assert.equal(env.epochSeconds, 1750000000);
  assert.equal(env.weather.index, 2);
  assert.deepEqual(env.weather.targetWind, [3, 0, 4]);
});

test('routes binary packets into chatRooms, chatVoice (incl. overlap ok normalization), supportTickets, tutorial', () => {
  const session = new ParityWorldSession();

  // ChatOnCreateRoom wins in chat-room-messages (no `ok` field), must route to BOTH chatRooms AND chatVoice!
  const createRoomPkt = wireMsg(
    'ChatOnCreateRoom',
    4,
    new BufWriter()
      .u32(0) // resultCode SUCCESS
      .u32(55)
      .u32(1)
      .u8(0)
      .text('SWG.bria.Cantina')
      .avatar('SWG', 'bria', 'alice')
      .avatar('SWG', 'bria', 'bob')
      .wide('Cantina')
      .u32(0)
      .u32(0)
      .u32(1) // sequence
      .build(),
  );
  const rRoom = session.ingestRaw(createRoomPkt);
  assert.equal(rRoom.ok, true);
  assert.deepEqual(rRoom.routed, ['chatRooms', 'chatVoice']);
  assert.equal(session.chatRooms.getRoom(55).path, 'SWG.bria.Cantina');
  assert.equal(session.chatVoice.getRoom(55).data.path, 'SWG.bria.Cantina');

  // ChatOnChangeFriendStatus wins in chat-social-messages (no `ok`), normalized for chatVoice.
  const friendPkt = wireMsg(
    'ChatOnChangeFriendStatus',
    6,
    new BufWriter()
      .id('100')
      .avatar('SWG', 'bria', 'cara')
      .u32(7)
      .bool(true)
      .u32(0) // resultCode SUCCESS
      .build(),
  );
  const rFriend = session.ingestRaw(friendPkt);
  assert.equal(rFriend.ok, true);
  assert.deepEqual(rFriend.routed, ['chatVoice']);
  assert.equal(session.chatVoice.isFriend({ gameCode: 'SWG', cluster: 'bria', name: 'cara' }), true);

  // VoiceChatInvite & VoiceChatKick (native chat-voice encoders)
  const invitePkt = encodeVoiceChatInvite({
    requester: '100',
    channelName: 'SWG.bria.Squad',
    inviteeId: '101',
    inviteeName: 'bob',
    channelUri: 'sip:squad@example.invalid',
  });
  assert.deepEqual(session.ingestRaw(invitePkt).routed, ['chatVoice']);
  const kickPkt = encodeVoiceChatKick({
    requester: '100',
    channelName: 'SWG.bria.Squad',
    kickeeId: '101',
    kickeeName: 'bob',
  });
  assert.deepEqual(session.ingestRaw(kickPkt).routed, ['chatVoice']);
  assert.equal(session.chatVoice.snapshot().voice.invites.length, 1);
  assert.equal(session.chatVoice.snapshot().voice.kicks.length, 1);

  // supportTickets: NewTicketActivityResponseMessage
  const ticketPkt = wireMsg(
    'NewTicketActivityResponseMessage',
    3,
    new BufWriter().bool(true).u32(4).build(),
  );
  const rTicket = session.ingestRaw(ticketPkt);
  assert.equal(rTicket.ok, true);
  assert.deepEqual(rTicket.routed, ['supportTickets']);
  assert.deepEqual(session.supportTickets.getActivity(), { newActivity: true, ticketCount: 4 });

  // tutorial: OpenHolocronToPageMessage, NewbieTutorialEnableHudElement, CloseHolocronMessage
  assert.deepEqual(session.ingestRaw(encodeOpenHolocronToPageMessage({ page: 'welcome' })).routed, ['tutorial']);
  assert.equal(session.tutorial.snapshot().holocron.open, true);
  assert.deepEqual(
    session.ingestRaw(encodeNewbieTutorialEnableHudElement({ name: 'radar', enable: true, blinkTime: 2.5 })).routed,
    ['tutorial'],
  );
  assert.equal(session.tutorial.snapshot().hudElements.radar.enabled, true);
  assert.deepEqual(session.ingestRaw(encodeCloseHolocronMessage()).routed, ['tutorial']);
  assert.equal(session.tutorial.snapshot().holocron.open, false);
});

test('routes ObjControllerMessage payloads into commandQueue, combatSpam, and entity posture', () => {
  const session = new ParityWorldSession({ combatSpam: { playerId: '100' } });

  // Spawn player entity for CM_setPosture test.
  session.ingestRaw(
    encodeSceneCreateObjectByName({
      networkId: '100',
      transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 0, y: 0, z: 0 } },
      templateName: 'object/creature/player/shared_human_male.iff',
      hyperspace: false,
    }),
  );

  // CM_commandQueueEnqueue
  const enqPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_commandQueueEnqueue,
    target: '100',
    payload: { sequenceId: 0x40000001, commandHash: 0xdeadbeef, targetId: '200', params: 'target' },
  });
  assert.deepEqual(session.ingestRaw(enqPkt, { nowSec: 10 }).routed, ['commandQueue']);
  assert.equal(session.commandQueue.snapshot(10).size, 1);

  // CM_commandTimer
  const timerPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_commandTimer,
    target: '100',
    payload: {
      sequenceId: 0x40000001,
      commandNameCrc: 0xdeadbeef,
      cooldownGroup: 5,
      times: { cooldown: { current: 8, max: 10 } },
    },
  });
  assert.deepEqual(session.ingestRaw(timerPkt, { nowSec: 10 }).routed, ['commandQueue']);
  assert.equal(session.commandQueue.getCooldown(5, 12), 6);

  // CM_commandQueueRemove
  const remPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_commandQueueRemove,
    target: '100',
    payload: { sequenceId: 0x40000001, waitTime: 0.25, status: 0, statusDetail: 0 },
  });
  assert.deepEqual(session.ingestRaw(remPkt, { nowSec: 11 }).routed, ['commandQueue']);
  assert.equal(session.commandQueue.snapshot(11).size, 0);

  // CM_showCombatText (decoded via controller-wave2 in lib/parity/index.js!)
  const ctextBody = encodeShowCombatText({
    defenderId: '200',
    attackerId: '100',
    outputTextId: { table: '', index: 0, name: '' },
    outputTextOOB: '142',
    scale: 1.0,
    r: 255,
    g: 0,
    b: 0,
    flags: 0,
  });
  const ctextPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_showCombatText,
    target: '100',
    rawPayload: ctextBody,
  });
  assert.deepEqual(session.ingestRaw(ctextPkt, { nowSec: 11 }).routed, ['combatSpam']);
  assert.equal(session.combatSpam.size, 1);

  // CM_setPosture
  const posturePkt = encodeObjControllerMessage({
    code: CM_CODES.CM_setPosture,
    target: '100',
    payload: { posture: POSTURES.Prone, isClientImmediate: true },
  });
  assert.deepEqual(session.ingestRaw(posturePkt).routed, ['entities']);
  assert.equal(session.entities.getSubsystem('100', 'posture').name, 'prone');
});

test('handles plain Uint8Array with byteOffset, ingestBatch, malformed/oversized/unknown, and __proto__ safety', () => {
  const session = new ParityWorldSession({ maxPacketBytes: 128 });

  // Plain Uint8Array subarray with non-zero byteOffset
  const timePlain = makeSubarrayUint8(encodeServerTimeMessage('4200'), 11, 9);
  const rTime = session.ingestRaw(timePlain);
  assert.equal(rTime.ok, true);
  assert.deepEqual(rTime.routed, ['environment']);
  assert.equal(session.environment.sample().timeSeconds, 4200);

  // Unknown opcode: ok=true, routed=[], unhandled incremented
  const unknownPkt = new BufWriter().u16(1).u32(0xbadc0de0).build();
  const rUnknown = session.ingestRaw(unknownPkt);
  assert.equal(rUnknown.ok, true);
  assert.deepEqual(rUnknown.routed, []);
  assert.equal(rUnknown.name, null);

  // Malformed / truncated / oversized / wrong type
  assert.equal(session.ingestRaw(new Uint8Array([1, 2, 3])).ok, false);
  assert.equal(session.ingestRaw(null).ok, false);
  assert.equal(session.ingestRaw('not-bytes').ok, false);
  assert.equal(session.ingestRaw(new Uint8Array(256)).ok, false);

  // __proto__ safety on ingestDecoded
  const protoRes = session.ingestDecoded({ type: '__proto__' });
  assert.equal(protoRes.ok, true);
  assert.deepEqual(protoRes.routed, []);
  assert.equal(session.ingestDecoded(null).ok, false);
  assert.equal(session.ingestDecoded([]).ok, false);

  // ingestBatch summary
  const batch = session.ingestBatch([
    makeSubarrayUint8(encodeServerNowEpochTime(1700000123)),
    unknownPkt,
    new Uint8Array([0, 1]),
  ]);
  assert.deepEqual(batch, { count: 3, ok: 2, errors: 1, handled: 1, unhandled: 1 });

  // Empty/non-iterable batch returns zero summary
  assert.deepEqual(session.ingestBatch(null), { count: 0, ok: 0, errors: 0, handled: 0, unhandled: 0 });
  assert.equal(typeof JSON.stringify(session.getSnapshot()), 'string');
});
