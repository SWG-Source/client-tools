import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  PARITY_WIRE_MESSAGE_NAMES,
  PARITY_CM_CODEC_CODES,
  PARITY_OBJECT_TAGS,
  parseParityMessage,
  parseParityControllerPayload,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import {
  OBJECT_TAGS,
  parseBaselinesMessage,
  parseDeltasMessage,
} from '../lib/parity/object-baselines.js';
import {
  EXT_OBJECT_SCHEMAS,
  parseExtBaselinesMessage,
  parseExtDeltasMessage,
} from '../lib/parity/object-baselines-ext.js';
import {
  SHIP_OBJECT_TAGS,
  parseShipBaselinesMessage,
  parseShipDeltasMessage,
} from '../lib/parity/object-baselines-ship.js';
import {
  parseCharacterMatchRetrieved,
  encodeCharacterMatchRetrieved,
} from '../lib/parity/controller-wave7.js';
import {
  encodeSceneDestroyObject,
  parseSceneDestroyObject,
} from '../lib/parity/core-world-messages.js';
import {
  encodeNewbieTutorialHighlightUIElement,
  encodeDebugTransformMessage,
} from '../lib/parity/tutorial-holocron-messages.js';
import * as archive from '../lib/parity/swg-archive-codecs.js';
import * as iff from '../lib/parity/iff-format-helpers.js';

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function u16(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v & 0xffff, 0);
  return b;
}

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function i32(v) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v | 0, 0);
  return b;
}

function i64(v) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(v, 0);
  return b;
}

const cat = (...parts) => Buffer.concat(parts);

function withByteOffset(bytes, lead = 17, tail = 19, fill = 0xa5) {
  const padded = new Uint8Array(lead + bytes.length + tail);
  padded.fill(fill);
  padded.set(bytes, lead);
  return padded.subarray(lead, lead + bytes.length);
}

function highBitTag(wireTag) {
  return Buffer.from([...Buffer.from(wireTag, 'latin1')].map((b) => b | 0x80));
}

function assertLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    label,
  );
}

function findNonFiniteNumber(val, path = '') {
  if (typeof val === 'number' && !Number.isFinite(val)) return path;
  if (val && typeof val === 'object' && !(val instanceof Uint8Array)) {
    for (const [k, v] of Object.entries(val)) {
      const hit = findNonFiniteNumber(v, `${path}.${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

function stableJson(val) {
  return JSON.stringify(val, (_, v) => {
    if (typeof v === 'bigint') return `${v}n`;
    if (v instanceof Uint8Array) return Array.from(v);
    return v;
  });
}

test('F5-603: object baseline/delta decoders reject high-bit-set ASCII tag spoofing across all 17 tags', () => {
  const emptyPayload = u16(0);

  for (const [name, wire] of Object.entries(OBJECT_TAGS)) {
    if (!['CREO', 'TANO', 'PLAY', 'SCLT', 'GRUP'].includes(name)) continue;
    const spoofed = highBitTag(wire);
    const basePkt = cat(u16(5), u32(opcode('BaselinesMessage')), i64(1n), spoofed, Buffer.of(3), u32(emptyPayload.length), emptyPayload);
    const deltaPkt = cat(u16(5), u32(opcode('DeltasMessage')), i64(1n), spoofed, Buffer.of(3), u32(emptyPayload.length), emptyPayload);
    const baseRes = parseBaselinesMessage(basePkt);
    const deltaRes = parseDeltasMessage(deltaPkt);
    assert.equal(baseRes.supported, false, `${name} baseline spoof must not match`);
    assert.equal(baseRes.tagName, null, `${name} baseline tagName must be null`);
    assert.equal(deltaRes.supported, false, `${name} delta spoof must not match`);
    assert.equal(deltaRes.tagName, null, `${name} delta tagName must be null`);
    assert.equal(parseParityObjectMessage(basePkt), undefined, `${name} index dispatch must reject spoof`);
  }

  for (const wire of Object.keys(EXT_OBJECT_SCHEMAS)) {
    const pkg = Number(Object.keys(EXT_OBJECT_SCHEMAS[wire])[0]);
    const spoofed = highBitTag(wire);
    const basePkt = cat(u16(5), u32(opcode('BaselinesMessage')), i64(1n), spoofed, Buffer.of(pkg), u32(emptyPayload.length), emptyPayload);
    const deltaPkt = cat(u16(5), u32(opcode('DeltasMessage')), i64(1n), spoofed, Buffer.of(pkg), u32(emptyPayload.length), emptyPayload);
    const baseRes = parseExtBaselinesMessage(basePkt);
    const deltaRes = parseExtDeltasMessage(deltaPkt);
    assert.equal(baseRes.supported, false, `ext ${wire} baseline spoof must not match`);
    assert.equal(baseRes.tagName, null, `ext ${wire} baseline tagName must be null`);
    assert.equal(deltaRes.supported, false, `ext ${wire} delta spoof must not match`);
    assert.equal(deltaRes.tagName, null, `ext ${wire} delta tagName must be null`);
    assert.equal(parseParityObjectMessage(basePkt), undefined, `ext ${wire} index dispatch must reject spoof`);
  }

  for (const [name, wire] of Object.entries(SHIP_OBJECT_TAGS)) {
    const spoofed = highBitTag(wire);
    const deltaPkt = cat(u16(5), u32(opcode('DeltasMessage')), i64(1n), spoofed, Buffer.of(3), u32(emptyPayload.length), emptyPayload);
    const basePkt = cat(u16(5), u32(opcode('BaselinesMessage')), i64(1n), spoofed, Buffer.of(3), u32(emptyPayload.length), emptyPayload);
    const deltaRes = parseShipDeltasMessage(deltaPkt);
    const baseRes = parseShipBaselinesMessage(basePkt);
    assert.equal(deltaRes.decoded, false, `ship ${name} delta spoof must not match`);
    assert.equal(deltaRes.objectType, null, `ship ${name} delta objectType must be null`);
    assert.equal(baseRes.decoded, false, `ship ${name} baseline spoof must not match`);
    assert.equal(baseRes.objectType, null, `ship ${name} baseline objectType must be null`);
    assert.equal(parseParityObjectMessage(deltaPkt), undefined, `ship ${name} index dispatch must reject spoof`);
  }
});

test('F5-603: controller-wave7 BitArray enforces byte/bit capacity and clears mismatched zeros', () => {
  const makeEntry = (characterInterests) => ({
    characterId: INT64_MAX.toString(),
    characterName: 'Tester',
    species: 1,
    profession: 2,
    level: 90,
    faction: 0,
    guildName: 'Guild',
    guildAbbrev: 'GLD',
    groupId: INT64_MIN.toString(),
    locationPlanet: 'tatooine',
    locationRegion: 'Mos Eisley',
    locationPlayerCity: '',
    ctsSourceGalaxy: [],
    characterInterests,
  });

  const makeMsg = (characterInterests) => ({
    matchingCharacterData: [makeEntry(characterInterests)],
    matchingCharacterBiography: [],
    matchingCharacterGroup: [],
    hasMoreMatches: false,
  });

  // Valid roundtrip at INT64_MAX / INT64_MIN and non-zero byteOffset view
  const validPkt = encodeCharacterMatchRetrieved(makeMsg({ numInUseBytes: 2, numInUseBits: 11, bytes: [0x55, 0x03] }));
  const parsed = parseCharacterMatchRetrieved(withByteOffset(validPkt));
  assert.equal(parsed.matchingCharacterData[0].characterId, INT64_MAX.toString());
  assert.equal(parsed.matchingCharacterData[0].groupId, INT64_MIN.toString());
  assert.deepEqual(parsed.matchingCharacterData[0].characterInterests, {
    numInUseBytes: 2,
    numInUseBits: 11,
    bytes: [0x55, 0x03],
  });

  // Encoder rejects impossible numInUseBytes < ceil(numInUseBits / 8)
  assertLoginError(
    () => encodeCharacterMatchRetrieved(makeMsg({ numInUseBytes: 1, numInUseBits: 9, bytes: [0xff] })),
    'invalid',
    'encodeBitArray must reject undersized byte array',
  );

  // Build wire packet manually with undersized BitArray (1 byte claiming 1000 bits)
  const validBytes = Buffer.from(validPkt);
  // Locate the BitArray header [i32(2), i32(11), 0x55, 0x03]
  const baNeedle = cat(i32(2), i32(11), Buffer.of(0x55, 0x03));
  const baPos = validBytes.indexOf(baNeedle);
  assert.ok(baPos >= 0, 'expected to locate BitArray in encoded packet');

  const undersized = Buffer.from(validBytes);
  undersized.writeInt32LE(1, baPos);
  undersized.writeInt32LE(1000, baPos + 4);
  const undersizedTrim = cat(undersized.subarray(0, baPos + 9), validBytes.subarray(baPos + baNeedle.length));
  assertLoginError(
    () => parseCharacterMatchRetrieved(undersizedTrim),
    'protocol',
    'readBitArray must reject numInUseBytes < ceil(numInUseBits / 8)',
  );

  // Mismatched zero bytes or zero bits clears to { 0, 0, [] } per BitArray.cpp:353-357
  for (const [nb, nbits] of [[0, 999], [10, 0]]) {
    const mismatched = cat(
      validBytes.subarray(0, baPos),
      i32(nb),
      i32(nbits),
      validBytes.subarray(baPos + baNeedle.length),
    );
    const res = parseCharacterMatchRetrieved(mismatched);
    assert.deepEqual(res.matchingCharacterData[0].characterInterests, {
      numInUseBytes: 0,
      numInUseBits: 0,
      bytes: [],
    });
  }
});

test('F5-603: NetworkId encoders reject oversized digit strings before BigInt allocation', () => {
  const huge = '9'.repeat(100_000);
  const negHuge = `-${'9'.repeat(100_000)}`;

  assertLoginError(() => encodeSceneDestroyObject({ networkId: huge }), 'invalid', 'core-world huge +');
  assertLoginError(() => encodeSceneDestroyObject({ networkId: negHuge }), 'invalid', 'core-world huge -');
  assertLoginError(() => encodeSceneDestroyObject({ networkId: '9223372036854775808' }), 'invalid', 'core-world int64 max+1');
  assertLoginError(() => encodeSceneDestroyObject({ networkId: '-9223372036854775809' }), 'invalid', 'core-world int64 min-1');

  for (const id of [INT64_MIN.toString(), INT64_MAX.toString(), '-1', '0', '1']) {
    const pkt = encodeSceneDestroyObject({ networkId: id, hyperspace: true });
    assert.equal(parseSceneDestroyObject(withByteOffset(pkt)).networkId, id);
  }

  assertLoginError(
    () => encodeDebugTransformMessage({ networkId: huge, transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 0, y: 0, z: 0 } } }),
    'invalid',
    'tutorial-holocron huge +',
  );
  assertLoginError(
    () => encodeDebugTransformMessage({ networkId: negHuge, transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 0, y: 0, z: 0 } } }),
    'invalid',
    'tutorial-holocron huge -',
  );
  assert.equal(typeof encodeNewbieTutorialHighlightUIElement, 'function');
});

test('F5-603: swg-archive-codecs and iff-format-helpers resist bombs, surrogates, and offset views', () => {
  // UTF-16LE lone/swapped surrogates rejected in strict mode
  assertLoginError(() => archive.decodeUnicodeString(cat(u32(1), u16(0xd800)), { strictSurrogates: true }), 'protocol', 'lone high');
  assertLoginError(() => archive.decodeUnicodeString(cat(u32(1), u16(0xdc00)), { strictSurrogates: true }), 'protocol', 'lone low');
  assertLoginError(() => archive.decodeUnicodeString(cat(u32(2), u16(0xdc00), u16(0xd800)), { strictSurrogates: true }), 'protocol', 'swapped pair');

  // Huge lengths rejected without overflow or allocation
  for (const badLen of [0xffffffff, 0x80000000, 0x7fffffff, 0x40000001, 0x40000000]) {
    assertLoginError(() => archive.decodeUnicodeString(u32(badLen)), 'protocol', `unicode len 0x${badLen.toString(16)}`);
    assertLoginError(() => archive.decodeArchiveString(cat(u16(0xffff), u32(badLen))), 'protocol', `archive str len 0x${badLen.toString(16)}`);
  }

  // Non-Uint8Array views rejected cleanly
  const backing = new ArrayBuffer(32);
  assertLoginError(() => archive.decodeNetworkId(new Int8Array(backing, 4, 8)), 'protocol', 'Int8Array view');
  assertLoginError(() => archive.decodeNetworkId(new DataView(backing, 4, 8)), 'protocol', 'DataView view');

  // Offset view parity for NetworkId and BitArray
  for (const id of [INT64_MIN, INT64_MAX, -1n, 0n, 1n]) {
    const enc = archive.encodeNetworkId(id);
    assert.equal(archive.decodeNetworkId(withByteOffset(enc)), id.toString());
    assertLoginError(() => archive.decodeNetworkId(cat(enc, Buffer.of(0))), 'protocol', 'NetworkId trailing');
    for (let i = 0; i < enc.length; i += 1) {
      assertLoginError(() => archive.decodeNetworkId(enc.subarray(0, i)), 'protocol', `NetworkId trunc ${i}`);
    }
  }

  // AutoDeltaVectorDelta SETALL overflow check
  assertLoginError(
    () => archive.decodeAutoDeltaVectorDelta(cat(u32(2), u32(0), Buffer.of(3), u16(65535)), (r) => r.u8()),
    'protocol',
    'SETALL len > cmdCount',
  );

  // IFF/STF checks with non-zero byteOffset views and hostile mutations
  const validStf = iff.encodeStfTable([{ id: 1, key: 'k', value: 'v' }]);
  assert.equal(iff.parseStfTable(withByteOffset(validStf)).ok, true);
  assert.equal(iff.parseStfTable(cat(validStf, Buffer.of(0))).error, 'trailing_bytes');
  const badCountStf = Buffer.from(validStf);
  badCountStf.writeUInt32LE(0xffffffff, 9);
  assert.equal(iff.parseStfTable(badCountStf).error, 'invalid_count');
  const badUtf16Stf = Buffer.from(validStf);
  badUtf16Stf.writeUInt16LE(0xd800, 13 + 12);
  assert.equal(iff.parseStfTable(badUtf16Stf).error, 'invalid_utf16');
  const badCharLenStf = Buffer.from(validStf);
  badCharLenStf.writeUInt32LE(0x80000000, 13 + 8);
  assert.equal(iff.parseStfTable(badCharLenStf).error, 'value_too_long');

  const validForm = iff.buildIffForm('ROOT', [iff.buildIffChunk('DATA', new Uint8Array([1, 2, 3]))]);
  assert.equal(iff.validateIffStructure(withByteOffset(validForm)).ok, true);
  assert.equal(iff.readSafeCString(withByteOffset(new Uint8Array([0x41, 0x42, 0x00])), 0, 8).value, 'AB');
});

test('F5-603: deterministic adversarial wire fuzz across all 250 wire, 174 CM, and 17 object codecs', () => {
  const rng = mulberry32(0xf5603);
  const hostileBodies = [
    Buffer.alloc(0),
    Buffer.of(0x02),
    Buffer.of(0xff),
    u32(0xffffffff),
    u32(0x80000000),
    u32(0x7fffffff),
    u32(0x40000000),
    cat(u16(0xffff), u32(0xffffffff)),
    cat(u16(0xffff), u32(0x80000000)),
    cat(u32(1), u16(0xd800)),
    cat(u32(1), u16(0xdc00)),
    cat(u32(2), u16(0xdc00), u16(0xd800)),
    cat(i64(INT64_MIN), u32(0xffffffff)),
    cat(i64(INT64_MAX), u32(0xffffffff)),
    Buffer.from([0, 0, 0xc0, 0x7f, 0, 0, 0xc0, 0x7f, 0, 0, 0xc0, 0x7f, 0, 0, 0xc0, 0x7f]),
    Buffer.from([0, 0, 0x80, 0x7f, 0, 0, 0x80, 0xff, 0, 0, 0x80, 0x7f, 0, 0, 0x80, 0xff]),
    Buffer.alloc(64, 0xff),
    Buffer.alloc(64, 0x00),
  ];

  for (let i = 0; i < 8; i += 1) {
    const len = 1 + Math.floor(rng() * 96);
    const b = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) b[j] = Math.floor(rng() * 256);
    hostileBodies.push(b);
  }

  // Non-Uint8Array views rejected cleanly by top-level dispatchers
  const rawBacking = new ArrayBuffer(32);
  assertLoginError(() => parseParityMessage(new Int8Array(rawBacking, 4, 16)), 'protocol', 'Int8Array wire');
  assertLoginError(() => parseParityMessage(new DataView(rawBacking, 4, 16)), 'protocol', 'DataView wire');
  assertLoginError(() => parseParityObjectMessage(new Int8Array(rawBacking, 4, 24)), 'protocol', 'Int8Array obj');
  assertLoginError(() => parseParityObjectMessage(new DataView(rawBacking, 4, 24)), 'protocol', 'DataView obj');

  for (const name of PARITY_WIRE_MESSAGE_NAMES) {
    const cmd = opcode(name);
    for (let mc = 1; mc <= 10; mc += 1) {
      for (const body of hostileBodies) {
        const pkt = cat(u16(mc), u32(cmd), body);
        let res;
        try {
          res = parseParityMessage(pkt);
        } catch (err) {
          assert.ok(err instanceof LoginError, `wire ${name} mc=${mc} threw ${err?.constructor?.name}`);
          continue;
        }
        if (res !== undefined) {
          assert.equal(findNonFiniteNumber(res), null, `wire ${name} leaked non-finite float`);
          const resOffset = parseParityMessage(withByteOffset(pkt));
          assert.equal(stableJson(res), stableJson(resOffset), `wire ${name} byteOffset mismatch`);
        }
      }
    }
  }

  for (const code of PARITY_CM_CODEC_CODES) {
    for (const body of hostileBodies) {
      let res;
      try {
        res = parseParityControllerPayload(code, body);
      } catch (err) {
        assert.ok(err instanceof LoginError, `CM ${code} threw ${err?.constructor?.name}`);
        continue;
      }
      if (res !== undefined) {
        assert.equal(findNonFiniteNumber(res), null, `CM ${code} leaked non-finite float`);
        const resOffset = parseParityControllerPayload(code, withByteOffset(body));
        assert.equal(stableJson(res), stableJson(resOffset), `CM ${code} byteOffset mismatch`);
      }
    }
  }

  for (const tag of PARITY_OBJECT_TAGS) {
    for (const msgName of ['BaselinesMessage', 'DeltasMessage']) {
      const cmd = opcode(msgName);
      for (const pkg of [1, 3, 4, 6, 7, 8, 9]) {
        for (const body of hostileBodies) {
          const pkt = cat(u16(5), u32(cmd), i64(1n), Buffer.from(tag, 'latin1'), Buffer.of(pkg), u32(body.length), body);
          let res;
          try {
            res = parseParityObjectMessage(pkt);
          } catch (err) {
            assert.ok(err instanceof LoginError, `obj ${tag}:${msgName}:p${pkg} threw ${err?.constructor?.name}`);
            continue;
          }
          if (res !== undefined) {
            assert.equal(findNonFiniteNumber(res), null, `obj ${tag}:${msgName}:p${pkg} leaked non-finite float`);
            const resOffset = parseParityObjectMessage(withByteOffset(pkt));
            assert.equal(stableJson(res), stableJson(resOffset), `obj ${tag}:${msgName}:p${pkg} byteOffset mismatch`);
          }
        }
      }
    }
  }
});
