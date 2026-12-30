import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, Reader, opcode } from '../lib/login.js';
import {
  encodeBuffBuilderStartMessage,
  parseBuffBuilderStartMessage,
} from '../lib/parity/crafting-buff-messages.js';
import {
  COMMAND_TIMER_FLAGS,
  decodeCommandTimer,
  encodeCommandTimer,
  decodeSecureTrade,
  encodeSecureTrade,
  decodeBuffBuilderChange,
  encodeBuffBuilderChange,
  decodeSpatialChat,
  decodeCommandQueueEnqueue,
  decodeCombatSpam,
  decodeObjectMenuRequest,
  decodeShowFlyText,
  decodeQuestTaskCounterData,
  decodeQuestTaskTimerData,
  decodeShowCombatText,
  COMBAT_SPAM_DATA_TYPE,
} from '../lib/parity/controller-messages.js';
import {
  encodePackedVelocity,
  decodePackedVelocity,
  isNewerSyncStamp,
  SpaceFlightTracker,
} from '../lib/parity/space-messages.js';
import { parseCreateSaga } from '../lib/parity/controller-wave3.js';
import { parseCharacterMatchRetrieved } from '../lib/parity/controller-wave7.js';
import { SupportTicketModel } from '../lib/parity/group-quest-messages.js';
import { encodeErrorMessage, encodeAttributeListMessage } from '../lib/parity/core-world-messages.js';
import { parseChatOnCreateRoom as parseRoomOnCreateRoom } from '../lib/parity/chat-room-messages.js';
import { parseChatOnCreateRoom as parseVoiceOnCreateRoom } from '../lib/parity/chat-voice-messages.js';
import { encodeLoginClientToken } from '../lib/parity/login-session-messages.js';
import { CombatEffectTracker } from '../lib/parity/combat-messages.js';
import { GalaxyMapTravelModel } from '../lib/parity/galaxy-messages.js';

function concat(parts) {
  let len = 0;
  for (const p of parts) len += p.byteLength;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function u8(v) { return new Uint8Array([v]); }
function u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; }
function u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; }
function i32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return b; }
function i64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(v), true); return b; }
function f32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return b; }
function text(s) {
  const bytes = new TextEncoder().encode(s);
  return concat([u16(bytes.length), bytes]);
}
function wideUnits(units) {
  const b = new Uint8Array(4 + units.length * 2);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, units.length, true);
  for (let i = 0; i < units.length; i += 1) {
    dv.setUint16(4 + i * 2, units[i], true);
  }
  return b;
}

function buildChatOnCreateRoom(moderatedByte) {
  const avatar = concat([text('SWG'), text('t'), text('alice')]);
  const roomData = concat([
    u32(42),
    u32(0),
    u8(moderatedByte),
    text('SWG.t.General'),
    avatar,
    avatar,
    wideUnits([0x48, 0x69]),
    i32(0),
    i32(0),
  ]);
  return concat([u16(4), u32(opcode('ChatOnCreateRoom')), u32(0), roomData, u32(1)]);
}

function assertLoginError(fn, code) {
  assert.throws(fn, (err) => err instanceof LoginError && err.code === code);
}

// 1. crafting-buff-messages.js: ObjControllerMessage messageId (i32) & value (f32)
test('crafting-buff-messages encodes/decodes controller value as f32 and messageId as i32', () => {
  const pkt = encodeBuffBuilderStartMessage({
    bufferId: '100',
    recipientId: '200',
    value: 1.5,
  });
  const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  assert.equal(dv.getInt32(10, true), 604);
  assert.equal(dv.getFloat32(22, true), 1.5);
  const parsed = parseBuffBuilderStartMessage(pkt);
  assert.equal(parsed.envelope.messageId, 604);
  assert.equal(parsed.envelope.value, 1.5);

  const neg = new Uint8Array(pkt);
  new DataView(neg.buffer).setInt32(10, -604, true);
  assertLoginError(() => parseBuffBuilderStartMessage(neg), 'protocol');

  const nan = new Uint8Array(pkt);
  new DataView(nan.buffer).setFloat32(22, Number.NaN, true);
  assertLoginError(() => parseBuffBuilderStartMessage(nan), 'protocol');
});

// 2. controller-messages.js: commandTimer flags mask, secureTrade range, buffBuilderChange origin, wide well-formedness
test('controller-messages enforces commandTimer mask, secureTrade range, buffBuilderChange origin, and well-formed wide strings', () => {
  const badTimerBytes = concat([u8(1 << COMMAND_TIMER_FLAGS.F_MAX), u32(1), u32(2)]);
  assertLoginError(() => decodeCommandTimer(badTimerBytes), 'protocol');
  assertLoginError(
    () => encodeCommandTimer({ flags: 1 << COMMAND_TIMER_FLAGS.F_MAX, sequenceId: 1, commandNameCrc: 2, times: {} }),
    'invalidMessage',
  );
  assertLoginError(
    () => encodeCommandTimer({ flags: -1, sequenceId: 1, commandNameCrc: 2, times: {} }),
    'invalidMessage',
  );

  const badTradeLo = concat([i32(-1), i64(1), i64(2)]);
  const badTradeHi = concat([i32(7), i64(1), i64(2)]);
  assertLoginError(() => decodeSecureTrade(badTradeLo), 'protocol');
  assertLoginError(() => decodeSecureTrade(badTradeHi), 'protocol');
  assertLoginError(() => encodeSecureTrade({ tradeMessageId: -1, initiator: '1', recipient: '2' }), 'invalidMessage');
  assertLoginError(() => encodeSecureTrade({ tradeMessageId: 7, initiator: '1', recipient: '2' }), 'invalidMessage');
  const okTrade = encodeSecureTrade({ tradeMessageId: 6, initiator: '1', recipient: '2' });
  assert.equal(decodeSecureTrade(okTrade).tradeMessageId, 6);

  const badOriginLo = concat([i64(1), i64(2), i32(0), i32(0), u8(0), i32(-1), i32(0)]);
  const badOriginHi = concat([i64(1), i64(2), i32(0), i32(0), u8(0), i32(4), i32(0)]);
  assertLoginError(() => decodeBuffBuilderChange(badOriginLo), 'protocol');
  assertLoginError(() => decodeBuffBuilderChange(badOriginHi), 'protocol');
  assertLoginError(
    () => encodeBuffBuilderChange({ bufferId: '1', recipientId: '2', startingTime: 0, bufferRequiredCredits: 0, accepted: false, origin: 4, components: [] }),
    'invalidMessage',
  );

  const loneWide = wideUnits([0xd800]);
  const emptyWide = wideUnits([]);
  assertLoginError(() => decodeSpatialChat(concat([i64(1), i64(2), loneWide, u32(0), u16(0), u16(0), u16(0), u8(0), emptyWide, emptyWide])), 'protocol');
  assertLoginError(() => decodeSpatialChat(concat([i64(1), i64(2), emptyWide, u32(0), u16(0), u16(0), u16(0), u8(0), loneWide, emptyWide])), 'protocol');
  assertLoginError(() => decodeSpatialChat(concat([i64(1), i64(2), emptyWide, u32(0), u16(0), u16(0), u16(0), u8(0), emptyWide, loneWide])), 'protocol');
  assertLoginError(() => decodeCommandQueueEnqueue(concat([u32(1), u32(2), i64(3), loneWide])), 'protocol');
  assertLoginError(
    () => decodeCombatSpam(concat([u8(COMBAT_SPAM_DATA_TYPE.MESSAGE_DATA), i64(1), f32(0), f32(0), f32(0), i64(2), f32(0), f32(0), f32(0), loneWide, u8(0), u8(0), u8(0), i32(0)])),
    'protocol',
  );
  assertLoginError(() => decodeObjectMenuRequest(concat([i64(1), i64(2), i32(1), u8(0), u8(0), u16(0), u8(0), loneWide, u8(0)])), 'protocol');
  assertLoginError(() => decodeShowFlyText(concat([i64(1), text(''), u32(0), text(''), loneWide, f32(1), u8(0), u8(0), u8(0), u32(0)])), 'protocol');
  assertLoginError(() => decodeQuestTaskCounterData(concat([text('q'), i32(0), loneWide, i32(0), i32(1)])), 'protocol');
  assertLoginError(() => decodeQuestTaskTimerData(concat([text('q'), i32(0), loneWide, i32(1)])), 'protocol');
  assertLoginError(() => decodeShowCombatText(concat([i64(1), i64(2), text(''), u32(0), text(''), loneWide, f32(1), u8(0), u8(0), u8(0), u8(0)])), 'protocol');
});

// 3. space-messages.js: encodePackedVelocity huge finite vectors, cloneValue view whitelist & single read, isNewerSyncStamp
test('space-messages handles huge finite velocities, strict sync stamps, and safe view cloning', () => {
  const encoded = encodePackedVelocity({ x: 1e308, y: 0, z: 0 });
  const decoded = decodePackedVelocity(new Reader(encoded));
  assert.ok(decoded.x > 500, `expected +X direction, got ${JSON.stringify(decoded)}`);
  assert.ok(Math.abs(decoded.y) < 1e-6);

  assert.equal(isNewerSyncStamp(0, 1.5), false);
  assert.equal(isNewerSyncStamp(0, -1), false);
  assert.equal(isNewerSyncStamp(0, 0x100000000), false);
  assert.equal(isNewerSyncStamp(-1, 1), false);
  assert.equal(isNewerSyncStamp(1.5, 2), false);
  assert.equal(isNewerSyncStamp(null, -1), false);
  assert.equal(isNewerSyncStamp(null, 1.5), false);
  assert.equal(isNewerSyncStamp(null, 0x100000000), false);
  assert.equal(isNewerSyncStamp(0xffffffff, 0), true);

  // Non-whitelisted view subclass and detached Uint8Array return null safely when cloned via SpaceFlightTracker
  class EvilInt16Array extends Int16Array {}
  const detachedView = new Uint8Array([9, 8, 7]);
  detachedView.buffer.transfer();
  const tracker = new SpaceFlightTracker();
  tracker.apply({
    type: 'DestroyShipComponentMessage',
    shipId: '1',
    chassisSlot: 0,
    severity: new EvilInt16Array([1, 2, 3]),
  });
  tracker.apply({
    type: 'DestroyShipComponentMessage',
    shipId: '1',
    chassisSlot: 1,
    severity: detachedView,
  });
  const snap = tracker.snapshot();
  assert.equal(snap.destroyedComponents['1'].length, 2);
  assert.equal(snap.destroyedComponents['1'][0].severity, null);
  assert.equal(snap.destroyedComponents['1'][1].severity, null);
});

// 4. login.js: Reader captures buffer/byteOffset/byteLength once
test('Reader captures backing buffer tuple once against mutating getters', () => {
  const backing = new Uint8Array([0x34, 0x12]).buffer;
  let bufferReads = 0;
  const evil = new Uint8Array(backing);
  Object.defineProperty(evil, 'buffer', {
    get() {
      bufferReads += 1;
      if (bufferReads > 1) throw new Error('second buffer read');
      return backing;
    },
  });
  const r = new Reader(evil);
  assert.equal(r.u16(), 0x1234);
  assert.equal(bufferReads, 1);
});

// 5. controller-wave3.js & controller-wave7.js: pre-alloc checks + shared entry budget + readBitArray symmetry
test('controller-wave3 and controller-wave7 enforce remaining-byte bounds, shared budgets, and readBitArray symmetry', () => {
  const sagaHugeTasks = concat([text('q'), text('d'), i32(100), u8(0)]);
  assertLoginError(() => parseCreateSaga(sagaHugeTasks), 'protocol');

  const sagaHugeParams = concat([text('q'), text('d'), i32(1), i32(0), i32(100), u8(0)]);
  assertLoginError(() => parseCreateSaga(sagaHugeParams), 'protocol');

  const matchHugeData = concat([i32(100), u8(0)]);
  assertLoginError(() => parseCharacterMatchRetrieved(matchHugeData), 'protocol');

  // Mismatched zero/non-zero bit array clears to empty per BitArray.cpp:353-357.
  const mismatchedBitArray = concat([
    i32(1), // dataCount
    i64(1), wideUnits([]), u16(0), u8(0), u16(0), u32(0),
    text(''), text(''), i64(0), text(''), text(''), text(''),
    i32(0), // galaxyCount
    i32(1), i32(0), // mismatched BitArray
    u32(0), u32(0), u8(0),
  ]);
  const cleared = parseCharacterMatchRetrieved(mismatchedBitArray);
  assert.deepEqual(cleared.matchingCharacterData[0].characterInterests, {
    numInUseBytes: 0,
    numInUseBits: 0,
    bytes: [],
  });

  // Shared budget exceeded across nested galaxies (> 4096 total entries)
  const makeEntry = (galaxyCount) => concat([
    i64(1), wideUnits([]), u16(0), u8(0), u16(0), u32(0),
    text(''), text(''), i64(0), text(''), text(''), text(''),
    i32(galaxyCount),
    ...Array.from({ length: galaxyCount }, () => text('')),
    i32(0), i32(0),
  ]);
  const hugeTotalMatch = concat([
    i32(5),
    makeEntry(900),
    makeEntry(900),
    makeEntry(900),
    makeEntry(900),
    makeEntry(900),
    u32(0), u32(0), u8(0),
  ]);
  assertLoginError(() => parseCharacterMatchRetrieved(hugeTotalMatch), 'protocol');
});

// 6. group-quest-messages.js: cloneCategory enforces shared MAX_TOTAL_CATEGORIES budget
test('group-quest-messages enforces MAX_TOTAL_CATEGORIES across cloned category trees', () => {
  const model = new SupportTicketModel();
  const makeCat = (id, subCategories = []) => ({
    categoryName: `c${id}`,
    categoryId: id,
    subCategories,
    isBugType: false,
    isServiceType: false,
  });
  const bigCategories = Array.from({ length: 5 }, (_, i) =>
    makeCat(i, Array.from({ length: 900 }, (_, j) => makeCat(i * 1000 + j + 10))),
  );
  assertLoginError(
    () => model.apply({ type: 'RequestCategoriesResponseMessage', result: 0, categories: bigCategories }),
    'protocol',
  );
});

// 7. core-world-messages.js: encText/encWide reject lone surrogates
test('core-world-messages rejects lone surrogates in encText and encWide', () => {
  assertLoginError(() => encodeErrorMessage({ errorName: '\ud800', description: 'ok', fatal: false }), 'invalid');
  assertLoginError(() => encodeAttributeListMessage({ targetId: '1', data: [{ name: 'ok', value: '\udc00' }] }), 'invalid');
});

// 8. chat-room-messages.js & chat-voice-messages.js: strict boolean moderated
test('chat-room-messages and chat-voice-messages decode moderated as strict boolean', () => {
  assert.equal(parseRoomOnCreateRoom(buildChatOnCreateRoom(0)).roomData.moderated, false);
  assert.equal(parseRoomOnCreateRoom(buildChatOnCreateRoom(1)).roomData.moderated, true);
  assertLoginError(() => parseRoomOnCreateRoom(buildChatOnCreateRoom(2)), 'protocol');

  assert.equal(parseVoiceOnCreateRoom(buildChatOnCreateRoom(0)).roomData.moderated, false);
  assert.equal(parseVoiceOnCreateRoom(buildChatOnCreateRoom(1)).roomData.moderated, true);
  assertLoginError(() => parseVoiceOnCreateRoom(buildChatOnCreateRoom(2)), 'protocol');
});

// 9. login-session-messages.js, combat-messages.js, galaxy-messages.js: detached Uint8Array -> LoginError('invalid')
test('login-session-messages normalizes token via asBytes and rejects detached buffer', () => {
  const detached = new Uint8Array([1, 2, 3]);
  detached.buffer.transfer();
  assertLoginError(() => encodeLoginClientToken({ token: detached, stationId: 1, username: 'a' }), 'invalid');
});

test('combat-messages and galaxy-messages clone Uint8Array via asBytes and reject detached buffers', () => {
  const detached1 = new Uint8Array([1, 2]);
  detached1.buffer.transfer();
  const combat = new CombatEffectTracker();
  assertLoginError(
    () => combat.apply({ type: 'SlowDownEffectMessage', extra: detached1 }),
    'invalid',
  );

  const detached2 = new Uint8Array([3, 4]);
  detached2.buffer.transfer();
  const galaxy = new GalaxyMapTravelModel();
  assert.doesNotThrow(() => galaxy.snapshot());
  assertLoginError(
    () => galaxy.apply({ type: 'MessageRegionListCircleResponse', planet: 'tatooine', name: 'r1', extra: detached2 }),
    'invalid',
  );
});
