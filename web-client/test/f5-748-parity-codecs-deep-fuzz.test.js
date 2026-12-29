import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  PARITY_CM_CODEC_CODES,
  PARITY_OBJECT_TAGS,
  getParityCoverageSummary,
  parseParityControllerPayload,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import * as cm from '../lib/parity/controller-messages.js';
import * as w2 from '../lib/parity/controller-wave2.js';
import * as w3 from '../lib/parity/controller-wave3.js';
import * as w4 from '../lib/parity/controller-wave4.js';
import * as w5 from '../lib/parity/controller-wave5.js';
import * as w6 from '../lib/parity/controller-wave6.js';
import * as w7 from '../lib/parity/controller-wave7.js';
import * as ob from '../lib/parity/object-baselines.js';
import * as obExt from '../lib/parity/object-baselines-ext.js';
import * as obShip from '../lib/parity/object-baselines-ship.js';

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function makeSubarray(payload, prefixLen = 13, suffixLen = 11, sentinel = 0xdd) {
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
      throw new RangeError(`boom ${prop}`);
    },
  });
  return view;
}

function wrapObjectEnvelope(op, target, wireTag, packageId, payload) {
  const header = Buffer.alloc(23);
  header.writeUInt16LE(5, 0);
  header.writeUInt32LE(op, 2);
  header.writeBigInt64LE(BigInt(target), 6);
  header.write(wireTag, 14, 4, 'latin1');
  header.writeUInt8(packageId, 18);
  header.writeUInt32LE(payload.length, 19);
  return Buffer.concat([header, payload]);
}

function assertLoginError(fn, expectedCodes, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && expectedCodes.includes(err.code),
    label,
  );
}

test('coverage baseline verifies all 174 CM_* codecs and all 17 object tags', () => {
  const summary = getParityCoverageSummary();
  assert.equal(summary.controllerCodecs, 174);
  assert.equal(PARITY_CM_CODEC_CODES.length, 174);
  assert.equal(summary.objectTags, 17);
  assert.equal(PARITY_OBJECT_TAGS.length, 17);
});

test('detached ArrayBuffer and throwing buffer/byteOffset/byteLength getters throw LoginError across all 10 codec modules', () => {
  const hostile = [
    ['detached', makeDetachedUint8Array(32)],
    ['throwing-buffer', makeThrowingAccessorUint8Array('buffer')],
    ['throwing-byteOffset', makeThrowingAccessorUint8Array('byteOffset')],
    ['throwing-byteLength', makeThrowingAccessorUint8Array('byteLength')],
  ];

  const decoders = [
    ['cm.parseObjControllerMessage', (b) => cm.parseObjControllerMessage(b)],
    ['cm.parseControllerPayload', (b) => cm.parseControllerPayload(cm.CM_CODES.CM_netUpdateTransform, b)],
    ['w2.parseControllerWave2Payload', (b) => w2.parseControllerWave2Payload(221, b)],
    ['w3.parseControllerWave3Payload', (b) => w3.parseControllerWave3Payload(229, b)],
    ['w4.parseControllerWave4Payload', (b) => w4.parseControllerWave4Payload(204, b)],
    ['w5.parseControllerWave5Payload', (b) => w5.parseControllerWave5Payload(231, b)],
    ['w6.parseControllerWave6Payload', (b) => w6.parseControllerWave6Payload(301, b)],
    ['w7.parseControllerWave7Payload', (b) => w7.parseControllerWave7Payload(225, b)],
    ['ob.parseBaselinesMessage', (b) => ob.parseBaselinesMessage(b)],
    ['ob.parseDeltasMessage', (b) => ob.parseDeltasMessage(b)],
    ['ob.parseObjectMessage', (b) => ob.parseObjectMessage(b)],
    ['obExt.parseExtBaselinesMessage', (b) => obExt.parseExtBaselinesMessage(b)],
    ['obExt.parseExtDeltasMessage', (b) => obExt.parseExtDeltasMessage(b)],
    ['obExt.parseExtObjectMessage', (b) => obExt.parseExtObjectMessage(b)],
    ['obShip.parseShipBaselinesMessage', (b) => obShip.parseShipBaselinesMessage(b)],
    ['obShip.parseShipDeltasMessage', (b) => obShip.parseShipDeltasMessage(b)],
    ['obShip.parseShipObjectMessage', (b) => obShip.parseShipObjectMessage(b)],
    ['index.parseParityControllerPayload', (b) => parseParityControllerPayload(221, b)],
    ['index.parseParityObjectMessage', (b) => parseParityObjectMessage(b)],
  ];

  for (const [name, fn] of decoders) {
    for (const [kind, buf] of hostile) {
      assertLoginError(() => fn(buf), ['protocol'], `${name} (${kind})`);
    }
  }

  for (const [kind, buf] of hostile) {
    assertLoginError(
      () => cm.encodeObjControllerMessage({ code: 225, target: '1', rawPayload: buf }),
      ['invalidMessage'],
      `cm.encodeObjControllerMessage rawPayload (${kind})`,
    );
  }
});

test('parseObjectMessage and parseExtObjectMessage read packet.buffer only once (TOCTOU-safe)', () => {
  const cases = [
    ['ob.parseObjectMessage', 'OERC', (p) => ob.parseObjectMessage(p)],
    ['obExt.parseExtObjectMessage', 'OIUB', (p) => obExt.parseExtObjectMessage(p)],
    ['obShip.parseShipObjectMessage', 'PIHS', (p) => obShip.parseShipObjectMessage(p)],
  ];

  for (const [name, tag, fn] of cases) {
    const raw = wrapObjectEnvelope(OPCODE_BASELINES, '1', tag, 3, Buffer.from([0, 0]));
    const view = new Uint8Array(raw.length);
    view.set(raw);
    const backing = view.buffer;
    let reads = 0;
    Object.defineProperty(view, 'buffer', {
      get() {
        reads += 1;
        if (reads === 1) return backing;
        throw new RangeError('unexpected second buffer read');
      },
    });
    if (name === 'obShip.parseShipObjectMessage') {
      assertLoginError(() => fn(view), ['protocol'], `${name} rejects empty SHIP baseline`);
    } else {
      const parsed = fn(view);
      assert.equal(parsed.wireTag, tag);
    }
    assert.equal(reads, 1, `${name} must read packet.buffer exactly once`);
  }
});

test('sparse arrays and holes with polluted Array.prototype[0] are rejected across encoders and cloneValue', () => {
  const hadOwn0 = Object.hasOwn(Array.prototype, 0);
  const prev0 = Array.prototype[0];
  Array.prototype[0] = {
    id: 7,
    parent: 0,
    menuItemType: 1,
    flags: 0,
    label: 'FORGED',
    name: 'FORGED',
    count: 99,
    expertiseModifier: 0,
  };
  try {
    assertLoginError(
      () => cm.encodeObjectMenuRequest({ targetId: '1', requestorId: '2', entries: new Array(1), sequence: 1 }),
      ['invalidMessage'],
      'cm.encodeObjectMenuRequest must reject sparse entries',
    );
    assertLoginError(
      () => cm.encodeBuffBuilderChange({
        bufferId: '1',
        recipientId: '2',
        startingTime: 0,
        bufferRequiredCredits: 0,
        accepted: false,
        origin: 0,
        components: new Array(1),
      }),
      ['invalidMessage'],
      'cm.encodeBuffBuilderChange must reject sparse components',
    );

    const waveEncoders = [
      ['w2.encodeNpcConversationResponses', () => w2.encodeNpcConversationResponses({ responses: new Array(1) })],
      ['w2.encodeMissionListResponse', () => w2.encodeMissionListResponse({ sequenceId: 0, bountyTerminal: false, entries: new Array(1) })],
      ['w2.encodeDraftSchematics', () => w2.encodeDraftSchematics({ toolId: '1', stationId: '2', schematics: new Array(1) })],
      ['w2.encodeCraftExperiment', () => w2.encodeCraftExperiment({ sequenceId: 0, experiments: new Array(1), coreLevel: 0 })],
      ['w2.encodeGroupLotteryWindowCloseResults', () => w2.encodeGroupLotteryWindowCloseResults({ containerId: '1', selectedItems: new Array(1) })],
      ['w3.encodeHarvesterResourceData', () => w3.encodeHarvesterResourceData({ harvesterId: '1', resources: new Array(1) })],
      ['w3.encodeCraftIngredients', () => w3.encodeCraftIngredients({ ingredients: new Array(1) })],
      ['w3.encodeCraftCustomization', () => w3.encodeCraftCustomization({ name: '', appearance: 0, itemCount: 0, customizations: new Array(1) })],
      ['w3.encodeResourceWeights', () => w3.encodeResourceWeights({ serverCrc: 1, sharedCrc: 2, assemblyWeights: new Array(1), resourceMaxWeights: new Array(1) })],
      ['w3.encodeCreateSaga', () => w3.encodeCreateSaga({ questName: '', questDescription: '', tasks: new Array(1), rewards: '', recipe: false, recipeOID: '0', shareAmount: 0 })],
      ['w4.encodeCombatDamage', () => w4.encodeCombatDamage({ actionId: 1, defenderId: '1', attributes: new Array(1) })],
      ['w4.encodeStaticLootItemData', () => w4.encodeStaticLootItemData({ items: new Array(1) })],
      ['w5.encodeSpaceTerminalResponse', () => w5.encodeSpaceTerminalResponse({ terminals: new Array(1) })],
      ['w5.encodeDroidCommandProgramming', () => w5.encodeDroidCommandProgramming({ commands: new Array(1), chipsToAdd: [], chipsToRemove: [], droidControlDevice: '1' })],
      ['w6.encodeShowLootBox', () => w6.encodeShowLootBox({ items: new Array(1) })],
      ['w7.encodeStartingLocations', () => w7.encodeStartingLocations({ locations: new Array(1) })],
      ['w7.encodeServerAsteroidDebugData', () => w7.encodeServerAsteroidDebugData({ spheres: new Array(1) })],
      ['w7.encodeClientMinigameOpen', () => w7.encodeClientMinigameOpen({ entries: new Array(1) })],
    ];
    for (const [label, fn] of waveEncoders) {
      assertLoginError(fn, ['invalid'], `${label} must reject sparse array`);
    }

    const acc = new ob.ObjectDeltaAccumulator();
    const sparse = new Array(2);
    sparse[1] = 'present';
    acc.apply({
      supported: true,
      target: '100',
      wireTag: 'OERC',
      tagName: 'CREO',
      packageId: 3,
      fields: { arr: sparse },
    });
    const obj = acc.getObject('100');
    assert.deepEqual(obj.fields.arr, [undefined, 'present']);
  } finally {
    if (hadOwn0) Array.prototype[0] = prev0;
    else delete Array.prototype[0];
  }
});

test('non-zero byteOffset plain Uint8Array subarrays round-trip cleanly with sentinel guards', () => {
  const cmPayload = cm.encodeObjControllerMessage({
    code: cm.CM_CODES.CM_netUpdateTransform,
    target: '1234567890123',
    value: 1.5,
    payload: {
      syncStamp: 42,
      sequenceNumber: 7,
      transform: { quaternion: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: -3 } },
      speed: 4.5,
      lookAtYaw: 0.25,
      useLookAtYaw: true,
    },
  });
  const cmSub = makeSubarray(cmPayload);
  const cmParsed = cm.parseObjControllerMessage(cmSub.view);
  assert.equal(cmParsed.decoded, true);
  assert.equal(cmParsed.target, '1234567890123');
  assert.equal(cmParsed.payload.transform.position.z, -3);
  assertSentinelsIntact(cmSub);

  const waveCases = [
    ['w2', 221, w2.encodeStartNpcConversation({ npcId: '99', starter: 1, conversationName: 'npc/test', appearanceOverrideTemplateCrc: 12 }), (v) => w2.parseControllerWave2Payload(221, v)],
    ['w3', 238, w3.encodeHarvesterEmptyHopperResponse({ requestId: -5, success: true, sequenceId: 3 }), (v) => w3.parseControllerWave3Payload(238, v)],
    ['w4', 1013, w4.encodeShipDamageMessage({ attackerNetworkId: '42', attackerPosition: { x: 1, y: 2, z: 3 }, damageTotal: 50 }), (v) => w4.parseControllerWave4Payload(1013, v)],
    ['w5', 475, w5.encodeBiographyRetrieved({ characterId: '77', biography: 'hello' }), (v) => w5.parseControllerWave5Payload(475, v)],
    ['w6', 332, w6.encodeSetMentalStateToward({ targetId: '88', mentalState: 2, value: 0.5 }), (v) => w6.parseControllerWave6Payload(332, v)],
    ['w7', 509, w7.encodeStartingLocationSelectionResult({ locationName: 'mos_eisley', accepted: true }), (v) => w7.parseControllerWave7Payload(509, v)],
  ];
  for (const [label, code, buf, parseFn] of waveCases) {
    const sub = makeSubarray(buf);
    const parsed = parseFn(sub.view);
    assert.equal(parsed.code, code, `${label} subarray code`);
    assertSentinelsIntact(sub);
    const viaParity = parseParityControllerPayload(code, sub.view);
    assert.equal(viaParity.code, code, `${label} parity subarray code`);
    assertSentinelsIntact(sub);
  }

  // Object baseline subarrays (CREO pkg 3 empty count=0, BUIO pkg 3 empty count=0, STAO pkg 4 count=0)
  for (const [tag, pkg, fn] of [
    ['OERC', 3, (v) => ob.parseObjectMessage(v)],
    ['OIUB', 3, (v) => obExt.parseExtObjectMessage(v)],
    ['OATS', 4, (v) => obShip.parseShipObjectMessage(v)],
  ]) {
    const env = wrapObjectEnvelope(OPCODE_BASELINES, '101', tag, pkg, Buffer.from([0, 0]));
    const sub = makeSubarray(env);
    const parsed = fn(sub.view);
    assert.equal(parsed.wireTag, tag);
    assertSentinelsIntact(sub);
    const viaParity = parseParityObjectMessage(sub.view);
    assert.equal(viaParity.wireTag, tag);
    assertSentinelsIntact(sub);
  }
});

test('NaN, Infinity, -0, float32 overflow (1e40), and BigInt boundaries are enforced consistently', () => {
  const badFloats = [NaN, Infinity, -Infinity, 1e40, -1e40, 3.5e38, -3.5e38];
  for (const bad of badFloats) {
    assertLoginError(
      () => cm.encodeSitOnObject({ chairCellId: '1', chairPosition: { x: bad, y: 0, z: 0 } }),
      ['invalidMessage'],
      `cm f32 rejects ${bad}`,
    );
    assertLoginError(
      () => w4.encodeModData({ modCrc: 1, value: bad }),
      ['invalid'],
      `w4 f32 rejects ${bad}`,
    );
    assertLoginError(
      () => w6.encodeSetMentalState({ mentalState: 1, value: bad }),
      ['invalid'],
      `w6 f32 rejects ${bad}`,
    );
    assertLoginError(
      () => w7.encodeSetMentalStateDecay({ mentalState: 1, decay: bad }),
      ['invalid'],
      `w7 f32 rejects ${bad}`,
    );
  }

  // -0 is a valid finite float32 preserving sign bit 0x80000000.
  const negZeroBuf = w4.encodeModData({ modCrc: 1, value: -0 });
  const negZeroDecoded = w4.parseModData(negZeroBuf);
  assert.equal(Object.is(negZeroDecoded.value, -0), true);

  // Valid signed int64 boundaries.
  for (const goodId of [-1n, 0n, -(1n << 63n), (1n << 63n) - 1n]) {
    const cmBuf = cm.encodeBuffBuilderStart({ bufferId: goodId, recipientId: 0n });
    assert.equal(cm.decodeBuffBuilderStart(cmBuf).bufferId, goodId.toString());
    const w5Buf = w5.encodeHarvesterListen({ id: goodId });
    assert.equal(w5.parseHarvesterListen(w5Buf).id, goodId.toString());
  }

  // Out-of-range BigInt / numeric / string NetworkId boundaries.
  const badIds = [
    -(1n << 63n) - 1n,
    1n << 63n,
    2n ** 64n,
    -(2n ** 64n),
    2n ** 128n,
    -(2n ** 128n),
    Number.MAX_SAFE_INTEGER + 1,
    NaN,
    Infinity,
    '9223372036854775808',
    '-9223372036854775809',
    '18446744073709551616',
    '123456789012345678901',
    '+1',
    '',
  ];
  for (const badId of badIds) {
    assertLoginError(() => cm.encodeBuffBuilderStart({ bufferId: badId, recipientId: '0' }), ['invalidMessage'], `cm id rejects ${String(badId)}`);
    assertLoginError(() => w2.encodeCraftRequestSession({ stationId: badId, sequenceId: 0 }), ['invalid'], `w2 id rejects ${String(badId)}`);
    assertLoginError(() => w3.encodeHarvesterActivate({ id: badId }), ['invalid'], `w3 id rejects ${String(badId)}`);
    assertLoginError(() => w4.encodeMissionRemoveRequest({ missionObjectId: badId, terminalId: '0', sequenceId: 0 }), ['invalid'], `w4 id rejects ${String(badId)}`);
    assertLoginError(() => w5.encodeHarvesterListen({ id: badId }), ['invalid'], `w5 id rejects ${String(badId)}`);
    assertLoginError(() => w6.encodeAddIgnoreIntersect({ id: badId }), ['invalid'], `w6 id rejects ${String(badId)}`);
    assertLoginError(() => w7.encodeGetTokenForObject({ id: badId }), ['invalid'], `w7 id rejects ${String(badId)}`);
  }

  // Negative & huge wire counts must throw LoginError('protocol') without allocating.
  const hugeCount = Buffer.alloc(4);
  hugeCount.writeUInt32LE(0xffffffff, 0);
  const negCount = Buffer.alloc(4);
  negCount.writeInt32LE(-1, 0);
  for (const buf of [hugeCount, negCount]) {
    assertLoginError(() => w4.parseStaticLootItemData(buf), ['protocol'], 'w4 huge/neg count');
    assertLoginError(() => w6.parseShowLootBox(buf), ['protocol'], 'w6 huge/neg count');
    assertLoginError(() => w7.parseServerAsteroidDebugData(buf), ['protocol'], 'w7 huge/neg count');
  }
});

test('__proto__, constructor, and prototype keys never leak or pollute Object.prototype', () => {
  Object.prototype['9999'] = 'POLLUTED_CM_NAME';
  Object.prototype.XXXX = 'POLLUTED_TAG_NAME';
  try {
    const unknownCm = cm.encodeObjControllerMessage({ code: 9999, target: '1', rawPayload: Buffer.alloc(0) });
    const parsedCm = cm.parseObjControllerMessage(unknownCm);
    assert.equal(parsedCm.name, null, 'CM_NAMES lookup must ignore Object.prototype');

    const unknownObj = wrapObjectEnvelope(OPCODE_BASELINES, '1', 'XXXX', 3, Buffer.alloc(0));
    assert.equal(ob.parseBaselinesMessage(unknownObj).tagName, null);
    assert.equal(obExt.parseExtBaselinesMessage(unknownObj).tagName, null);
    assert.equal(obShip.parseShipBaselinesMessage(unknownObj).objectType, null);

    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
      assert.equal(cm.hasControllerCodec(key), false);
      assertLoginError(() => cm.parseControllerPayload(key, Buffer.alloc(0)), ['protocol'], `cm key ${key}`);
      assert.equal(parseParityControllerPayload(key, Buffer.alloc(0)), undefined);
      assert.equal(w2.parseControllerWave2Payload(key, Buffer.alloc(0)), null);
      assert.equal(w3.parseControllerWave3Payload(key, Buffer.alloc(0)), null);
      assert.equal(w4.parseControllerWave4Payload(key, Buffer.alloc(0)), null);
      assert.equal(w5.parseControllerWave5Payload(key, Buffer.alloc(0)), null);
      assert.equal(w6.parseControllerWave6Payload(key, Buffer.alloc(0)), null);
      assert.equal(w7.parseControllerWave7Payload(key, Buffer.alloc(0)), null);
    }

    // ObjectDeltaAccumulator drops forbidden keys even when defined as own properties.
    const acc = new ob.ObjectDeltaAccumulator();
    const fields = {};
    Object.defineProperty(fields, '__proto__', { value: { polluted: true }, enumerable: true });
    Object.defineProperty(fields, 'constructor', { value: { polluted: true }, enumerable: true });
    Object.defineProperty(fields, 'prototype', { value: { polluted: true }, enumerable: true });
    fields.safe = { a: 1 };
    Object.defineProperty(fields.safe, '__proto__', { value: { nested: true }, enumerable: true });
    acc.apply({
      supported: true,
      target: '500',
      wireTag: 'OERC',
      tagName: 'CREO',
      packageId: 3,
      fields,
    });
    const out = acc.getObject('500');
    assert.equal(({}).polluted, undefined);
    assert.equal(({}).nested, undefined);
    assert.equal(Object.hasOwn(out.fields, '__proto__'), false);
    assert.equal(Object.hasOwn(out.fields, 'constructor'), false);
    assert.equal(Object.hasOwn(out.fields, 'prototype'), false);
    assert.deepEqual(out.fields.safe, { a: 1 });
  } finally {
    delete Object.prototype['9999'];
    delete Object.prototype.XXXX;
  }
});

test('malformed, truncated, 0xff-filled, and deterministic PRNG envelopes fail safely across all 174 CM_* codecs and 17 object tags', () => {
  const next = createPrng(0x748f00d);
  const randBuf = (len) => {
    const b = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) b[i] = next() & 0xff;
    return b;
  };

  const cmCorpus = [
    Buffer.alloc(0),
    Buffer.from([0x00]),
    Buffer.from([0xff]),
    Buffer.alloc(4, 0xff),
    Buffer.alloc(16, 0xff),
    Buffer.alloc(256, 0xff),
    Buffer.alloc(256, 0x00),
    randBuf(7),
    randBuf(31),
    randBuf(128),
  ];

  for (const code of PARITY_CM_CODEC_CODES) {
    for (const buf of cmCorpus) {
      try {
        parseParityControllerPayload(code, buf);
      } catch (err) {
        assert.ok(
          err instanceof LoginError && err.code === 'protocol',
          `CM ${code} threw unexpected error: ${err?.constructor?.name}: ${err?.message}`,
        );
      }
    }
  }

  const objPayloads = [
    Buffer.alloc(0),
    Buffer.from([0xff, 0xff]),
    Buffer.alloc(2, 0x00),
    Buffer.from([1, 0, 0, 0, ...Buffer.alloc(32, 0xff)]),
    Buffer.from([1, 0, 0, 0, ...Buffer.alloc(32, 0x00)]),
    Buffer.alloc(64, 0xff),
    randBuf(19),
    randBuf(64),
  ];

  for (const wireTag of PARITY_OBJECT_TAGS) {
    for (const op of [OPCODE_BASELINES, OPCODE_DELTAS]) {
      for (const pkg of [0, 1, 3, 4, 6, 7, 255]) {
        for (const payload of objPayloads) {
          const pkt = wrapObjectEnvelope(op, '1', wireTag, pkg, payload);
          try {
            parseParityObjectMessage(pkt);
          } catch (err) {
            assert.ok(
              err instanceof LoginError && err.code === 'protocol',
              `OBJ ${wireTag} op=${op} pkg=${pkg} threw unexpected error: ${err?.constructor?.name}: ${err?.message}`,
            );
          }
        }
      }
    }
  }
});
