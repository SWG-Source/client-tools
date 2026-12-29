import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import * as cm from '../lib/parity/controller-messages.js';
import * as wave2 from '../lib/parity/controller-wave2.js';
import * as wave3 from '../lib/parity/controller-wave3.js';
import * as wave4 from '../lib/parity/controller-wave4.js';
import * as wave5 from '../lib/parity/controller-wave5.js';
import * as wave6 from '../lib/parity/controller-wave6.js';
import * as wave7 from '../lib/parity/controller-wave7.js';
import * as coreWorld from '../lib/parity/core-world-messages.js';
import * as space from '../lib/parity/space-messages.js';
import * as trade from '../lib/parity/trade-messages.js';
import * as archive from '../lib/parity/swg-archive-codecs.js';
import { parseParityMessage, parseParityControllerPayload } from '../lib/parity/index.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    label,
  );
}

function withByteOffset(bytes, lead = 13, tail = 17, fill = 0x5a) {
  const buf = new Uint8Array(lead + bytes.length + tail);
  buf.fill(fill);
  buf.set(bytes, lead);
  return buf.subarray(lead, lead + bytes.length);
}

function makeSparse(len) {
  return new Array(len);
}

function makeCharMatch(characterInterests) {
  return {
    matchingCharacterData: [{
      characterId: '1001',
      characterName: 'Tester',
      species: 1,
      profession: 2,
      level: 90,
      faction: 0,
      guildName: 'Guild',
      guildAbbrev: 'GLD',
      groupId: '0',
      locationPlanet: 'tatooine',
      locationRegion: 'Mos Eisley',
      locationPlayerCity: '',
      ctsSourceGalaxy: ['bria'],
      characterInterests,
    }],
    matchingCharacterBiography: [],
    matchingCharacterGroup: [],
    hasMoreMatches: false,
  };
}

test('F5-654: controller-wave2/3/7 reject sparse array holes instead of leaking TypeError or zero bytes', () => {
  assertLoginError(
    () => wave2.encodeNpcConversationResponses({ responses: makeSparse(1) }),
    'invalid',
    'wave2 encodeNpcConversationResponses sparse',
  );
  assertLoginError(
    () => wave2.encodeDraftSchematics({ toolId: '1', stationId: '2', schematics: makeSparse(1) }),
    'invalid',
    'wave2 encodeDraftSchematics sparse',
  );
  assertLoginError(
    () => wave2.encodeCraftExperiment({ sequenceId: 1, experiments: makeSparse(1), coreLevel: 1 }),
    'invalid',
    'wave2 encodeCraftExperiment sparse',
  );
  assertLoginError(
    () => wave3.encodeCreateSaga({
      questName: 'q',
      questDescription: 'd',
      tasks: makeSparse(1),
      rewards: '',
      recipe: false,
      recipeOID: '0',
      shareAmount: 0,
    }),
    'invalid',
    'wave3 encodeCreateSaga sparse tasks',
  );
  assertLoginError(
    () => wave3.encodeCreateSaga({
      questName: 'q',
      questDescription: 'd',
      tasks: [{ taskType: 0, parameters: makeSparse(1) }],
      rewards: '',
      recipe: false,
      recipeOID: '0',
      shareAmount: 0,
    }),
    'invalid',
    'wave3 encodeCreateSaga sparse parameters',
  );
  assertLoginError(
    () => wave3.encodeResourceWeights({
      serverCrc: 1,
      sharedCrc: 2,
      assemblyWeights: makeSparse(1),
      resourceMaxWeights: makeSparse(1),
    }),
    'invalid',
    'wave3 encodeResourceWeights sparse',
  );
  assertLoginError(
    () => wave7.encodeStartingLocations({ locations: makeSparse(1) }),
    'invalid',
    'wave7 encodeStartingLocations sparse',
  );
  assertLoginError(
    () => wave7.encodeServerAsteroidDebugData({ spheres: makeSparse(1) }),
    'invalid',
    'wave7 encodeServerAsteroidDebugData sparse',
  );
  assertLoginError(
    () => wave7.encodeCharacterMatchRetrieved(makeCharMatch({
      numInUseBytes: 2,
      numInUseBits: 11,
      bytes: makeSparse(2),
    })),
    'invalid',
    'wave7 encodeBitArray sparse bytes',
  );
  assertLoginError(
    () => coreWorld.encodeSuiEventNotification({
      pageId: 1,
      subscribedEventIndex: 0,
      subscribedProperties: makeSparse(1),
    }),
    'invalid',
    'core-world encodeSuiEventNotification sparse',
  );
  assertLoginError(
    () => coreWorld.encodeAttributeListMessage({
      objectId: '1',
      data: makeSparse(1),
    }),
    'invalid',
    'core-world encodeAttributeListMessage sparse',
  );
});

test('F5-654: controller-wave7 encodeBitArray enforces zero-pair consistency', () => {
  assertLoginError(
    () => wave7.encodeCharacterMatchRetrieved(makeCharMatch({
      numInUseBytes: 4,
      numInUseBits: 0,
      bytes: [1, 2, 3, 4],
    })),
    'invalid',
    'encodeBitArray rejects numInUseBytes > 0 with numInUseBits === 0',
  );
  assertLoginError(
    () => wave7.encodeCharacterMatchRetrieved(makeCharMatch({
      numInUseBytes: 0,
      numInUseBits: 8,
      bytes: [],
    })),
    'invalid',
    'encodeBitArray rejects numInUseBytes === 0 with numInUseBits > 0',
  );

  // Valid empty and non-empty BitArrays continue to round-trip cleanly.
  for (const ba of [
    { numInUseBytes: 0, numInUseBits: 0, bytes: [] },
    { numInUseBytes: 2, numInUseBits: 11, bytes: [0x55, 0x03] },
  ]) {
    const encoded = wave7.encodeCharacterMatchRetrieved(makeCharMatch(ba));
    const decoded = wave7.parseCharacterMatchRetrieved(withByteOffset(encoded));
    assert.deepEqual(decoded.matchingCharacterData[0].characterInterests, ba);
  }
});

test('F5-654: space-messages decodePackedUnitVector validates uint16 integer range and rejects non-primitives', () => {
  const invalidValues = [
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    0x10000,
    0xffffffff,
    null,
    undefined,
    '0',
    {},
    Object.create(null),
    Symbol('bad'),
  ];
  for (const bad of invalidValues) {
    assertLoginError(
      () => space.decodePackedUnitVector(bad),
      'protocol',
      'decodePackedUnitVector must reject invalid input',
    );
  }

  // Sweep a deterministic grid of uint16 values and ensure finite unit vectors or protocol errors.
  for (let v = 0; v <= 0xffff; v += 137) {
    try {
      const vec = space.decodePackedUnitVector(v);
      assert.ok(Number.isFinite(vec.x) && Number.isFinite(vec.y) && Number.isFinite(vec.z));
      const mag = Math.hypot(vec.x, vec.y, vec.z);
      assert.ok(Math.abs(mag - 1) < 1e-6);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('F5-654: trade-messages reject non-Uint8Array ArrayBufferViews and accept offset Uint8Arrays', () => {
  const validPkt = trade.encodeGiveMoneyMessage(250);
  assert.equal(trade.parseGiveMoneyMessage(withByteOffset(validPkt)).amount, 250);

  const nonByteViews = [
    new Float32Array(4),
    new Int16Array(6),
    new Uint16Array(6),
    new Uint32Array(4),
    new DataView(new ArrayBuffer(16)),
  ];
  for (const view of nonByteViews) {
    assertLoginError(
      () => trade.parseGiveMoneyMessage(view),
      'protocol',
      `parseGiveMoneyMessage rejects ${view.constructor.name}`,
    );
    assertLoginError(
      () => trade.parseTradeMessage(view),
      'protocol',
      `parseTradeMessage rejects ${view.constructor.name}`,
    );
  }

  const session = new trade.TradeSession({ selfId: '100' });
  const ignored = session.applyServerMessage(new Float32Array(4));
  assert.equal(ignored.changed, false);
  assert.equal(ignored.event, 'ignored');
});

test('F5-654: controller-messages Writer.text and Writer.wide reject lone UTF-16 surrogates', () => {
  const loneStrings = ['\ud800', '\udc00', 'ok\ud800tail', '\udc00\ud800'];
  for (const bad of loneStrings) {
    assertLoginError(
      () => cm.encodeControllerPayload('CM_spatialChatSend', {
        sourceId: '1',
        targetId: '2',
        text: bad,
        flags: 0,
        volume: 0,
        chatType: 0,
        moodType: 0,
        language: 0,
        outOfBand: '',
        sourceName: '',
      }),
      'invalidMessage',
      'CM_spatialChatSend wide rejects lone surrogate',
    );
    assertLoginError(
      () => cm.encodeControllerPayload('CM_buffBuilderChange', {
        bufferId: '1',
        recipientId: '2',
        startingTime: 0,
        bufferRequiredCredits: 0,
        accepted: false,
        origin: 0,
        components: [{ name: bad, count: 1, expertiseModifier: 0 }],
      }),
      'invalidMessage',
      'CM_buffBuilderChange text rejects lone surrogate',
    );
  }

  // Valid surrogate pairs still round-trip cleanly.
  const validPair = 'ship \u{1F680} launch';
  const encoded = cm.encodeControllerPayload('CM_spatialChatSend', {
    sourceId: '1',
    targetId: '2',
    text: validPair,
    flags: 0,
    volume: 0,
    chatType: 0,
    moodType: 0,
    language: 0,
    outOfBand: '',
    sourceName: '',
  });
  const decoded = cm.parseControllerPayload('CM_spatialChatSend', withByteOffset(encoded));
  assert.equal(decoded.payload.text, validPair);
});

test('F5-654: deterministic adversarial fuzz across wire, controller-wave, and archive codecs', () => {
  const rng = mulberry32(0xf5654bad);

  // Prefix truncation on real encoded packets must always fail with LoginError('protocol').
  const samplePackets = [
    { fn: trade.parseGiveMoneyMessage, pkt: trade.encodeGiveMoneyMessage(123) },
    { fn: wave2.parseNpcConversationResponses, pkt: wave2.encodeNpcConversationResponses({ responses: ['hi', 'bye'] }) },
    { fn: wave3.parseCreateSaga, pkt: wave3.encodeCreateSaga({ questName: 'q', questDescription: 'd', tasks: [{ taskType: 1, parameters: ['p'] }], rewards: 'r', recipe: true, recipeOID: '7', shareAmount: 5 }) },
    { fn: wave7.parseCharacterMatchRetrieved, pkt: wave7.encodeCharacterMatchRetrieved(makeCharMatch({ numInUseBytes: 1, numInUseBits: 5, bytes: [0x1f] })) },
    { fn: coreWorld.parseSuiEventNotification, pkt: coreWorld.encodeSuiEventNotification({ pageId: 3, subscribedEventIndex: 1, subscribedProperties: ['prop'] }) },
  ];
  for (const { fn, pkt } of samplePackets) {
    for (let len = 0; len < pkt.length; len += 1) {
      assertLoginError(() => fn(withByteOffset(pkt.subarray(0, len))), 'protocol', `truncated len=${len}`);
    }
  }

  // Non-finite float32/float64 rejection and huge/negative count rejection.
  const hugeCounts = [0x7fffffff, 0x80000000, 0xffffffff];
  for (const count of hugeCounts) {
    const buf = Buffer.alloc(16);
    buf.writeUInt32LE(count >>> 0, 0);
    assertLoginError(() => wave3.parseCreateSaga(buf), 'protocol', 'huge task count');
    assertLoginError(() => wave7.parseCharacterMatchRetrieved(buf), 'protocol', 'huge match count');
    assertLoginError(() => archive.decodeAutoArray(buf, (r) => r.u8()), 'protocol', 'archive huge count');
  }
  const nonFinite = [
    Buffer.from([0x00, 0x00, 0x80, 0x7f]), // +Infinity f32
    Buffer.from([0x00, 0x00, 0x80, 0xff]), // -Infinity f32
    Buffer.from([0x00, 0x00, 0xc0, 0x7f]), // NaN f32
  ];
  for (const nf of nonFinite) {
    assertLoginError(() => archive.decodeVector(Buffer.concat([nf, nf, nf])), 'protocol', 'vector non-finite');
    assertLoginError(() => archive.decodeQuaternion(Buffer.concat([nf, nf, nf, nf])), 'protocol', 'quaternion non-finite');
  }

  // Prototype-pollution keys as wire strings must never mutate Object.prototype.
  const protoKeyPayload = Buffer.concat([
    Buffer.from([0x09, 0x00]),
    Buffer.from('__proto__', 'utf8'),
    Buffer.from([0x0b, 0x00]),
    Buffer.from('constructor', 'utf8'),
  ]);
  const badControllers = [
    wave2.parseControllerWave2Payload,
    wave3.parseControllerWave3Payload,
    wave4.parseControllerWave4Payload,
    wave5.parseControllerWave5Payload,
    wave6.parseControllerWave6Payload,
    wave7.parseControllerWave7Payload,
    parseParityControllerPayload,
  ];
  const badCodes = [
    ...Object.values(wave2.CONTROLLER_WAVE2_CODES),
    ...Object.values(wave3.CONTROLLER_WAVE3_CODES),
    ...Object.values(wave4.CONTROLLER_WAVE4_CODES),
    ...Object.values(wave5.CONTROLLER_WAVE5_CODES),
    ...Object.values(wave6.CONTROLLER_WAVE6_CODES),
    ...Object.values(wave7.CONTROLLER_WAVE7_CODES),
  ];

  // Deterministic mutation fuzz across controller-wave decoders and parseParityMessage.
  for (let i = 0; i < 600; i += 1) {
    const code = badCodes[Math.floor(rng() * badCodes.length)];
    const len = Math.floor(rng() * 48);
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) bytes[j] = Math.floor(rng() * 256);
    const sample = i % 10 === 0 ? protoKeyPayload : withByteOffset(bytes);

    for (const parseFn of badControllers) {
      try {
        parseFn(code, sample);
      } catch (err) {
        assert.ok(err instanceof LoginError, `unexpected error ${err?.constructor?.name}: ${err?.message}`);
      }
    }

    const hdr = Buffer.alloc(6);
    hdr.writeUInt16LE(1 + (i % 12), 0);
    hdr.writeUInt32LE(opcode(i % 2 === 0 ? 'ObjControllerMessage' : 'GiveMoneyMessage'), 2);
    try {
      parseParityMessage(Buffer.concat([hdr, Buffer.from(sample)]));
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected parity error ${err?.constructor?.name}: ${err?.message}`);
    }
  }

  // Prototype-key strings as controller code names must never match.
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(cm.hasControllerCodec(key), false);
    assert.equal(wave2.parseControllerWave2Payload(key, protoKeyPayload), null);
    assert.equal(wave7.parseControllerWave7Payload(key, protoKeyPayload), null);
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
