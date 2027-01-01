import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import {
  ArchiveReader,
  ArchiveWriter,
  AUTO_DELTA_VECTOR_CMD,
  encodeBool,
  decodeBool,
  encodeArchiveString,
  decodeArchiveString,
  encodeUnicodeString,
  decodeUnicodeString,
  encodeNetworkId,
  decodeNetworkId,
  encodeStringId,
  decodeStringId,
  writeStringId,
  readStringId,
  encodeProsePackageParticipant,
  decodeProsePackageParticipant,
  encodeProsePackage,
  decodeProsePackage,
  encodeVector,
  decodeVector,
  writeVector,
  readVector,
  encodeQuaternion,
  decodeQuaternion,
  encodeTransform,
  decodeTransform,
  encodeLocation,
  decodeLocation,
  encodeChatAvatarId,
  decodeChatAvatarId,
  encodeBitArray,
  decodeBitArray,
  encodeAutoVariable,
  decodeAutoVariable,
  encodeAutoArray,
  decodeAutoArray,
  encodeAutoList,
  decodeAutoList,
  encodeAutoByteStream,
  decodeAutoByteStream,
  encodeAutoDeltaByteStream,
  decodeAutoDeltaByteStream,
  encodeAutoDeltaVectorBaseline,
  decodeAutoDeltaVectorBaseline,
  encodeAutoDeltaVectorDelta,
  decodeAutoDeltaVectorDelta,
} from '../lib/parity/swg-archive-codecs.js';

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    label,
  );
}

function assertAllTruncationsFail(decodeFn, bytes, label) {
  for (let len = 0; len < bytes.byteLength; len++) {
    assertProtocolError(
      () => decodeFn(bytes.subarray(0, len)),
      `${label}: truncation at ${len}/${bytes.byteLength} must throw`,
    );
  }
  const extended = new Uint8Array(bytes.byteLength + 1);
  extended.set(bytes);
  assertProtocolError(() => decodeFn(extended), `${label}: trailing byte must throw`);
}

test('Archive primitives: bool, string (short & >=65535), unicode (surrogates), and NetworkId', () => {
  const bTrue = encodeBool(true);
  const bFalse = encodeBool(false);
  assert.equal(decodeBool(bTrue), true);
  assert.equal(decodeBool(bFalse), false);
  assertAllTruncationsFail(decodeBool, bTrue, 'bool');
  assertProtocolError(() => decodeBool(new Uint8Array([2])), 'bool byte 2 must throw');
  assertInvalidError(() => encodeBool(1), 'non-boolean must throw');

  const shortStr = encodeArchiveString('tatooine');
  assert.equal(decodeArchiveString(shortStr), 'tatooine');
  assertAllTruncationsFail(decodeArchiveString, shortStr, 'archiveString');

  const longStr = 'A'.repeat(65535);
  const longBytes = encodeArchiveString(longStr);
  assert.equal(longBytes[0], 0xff);
  assert.equal(longBytes[1], 0xff);
  assert.equal(decodeArchiveString(longBytes), longStr);

  // Unicode with BMP + valid surrogate pair (emoji) + long chunking (>4096)
  const uni = 'SWG \u{1F680} ' + '\u00E9'.repeat(5000);
  const uniBytes = encodeUnicodeString(uni, { strictSurrogates: true });
  assert.equal(decodeUnicodeString(uniBytes, { strictSurrogates: true }), uni);
  assertAllTruncationsFail(decodeUnicodeString, encodeUnicodeString('Luke'), 'unicodeString');

  // Lone surrogate preserved in default mode, rejected in strictSurrogates mode
  const lone = 'a\uD800b';
  assertInvalidError(() => encodeUnicodeString(lone, { strictSurrogates: true }), 'lone high surrogate encode');
  const loneBytes = encodeUnicodeString(lone);
  assert.equal(decodeUnicodeString(loneBytes), lone);
  assertProtocolError(() => decodeUnicodeString(loneBytes, { strictSurrogates: true }), 'lone high surrogate decode');

  const nid = encodeNetworkId('-9223372036854775808');
  assert.equal(decodeNetworkId(nid), '-9223372036854775808');
  assert.equal(decodeNetworkId(encodeNetworkId(9223372036854775807n)), '9223372036854775807');
  assertAllTruncationsFail(decodeNetworkId, nid, 'networkId');
  assertInvalidError(() => encodeNetworkId(9223372036854775808n), 'int64 overflow');
});

test('StringId, ProsePackageParticipant, and ProsePackage match C++ layouts', () => {
  const sidBytes = encodeStringId({ table: 'planet_n', textIndex: 42, text: 'tatooine' });
  assert.deepEqual(decodeStringId(sidBytes), {
    table: 'planet_n',
    textIndex: 0, // reset per StringIdArchive.cpp:37-38
    wireTextIndex: 42,
    text: 'tatooine',
  });
  assertAllTruncationsFail(decodeStringId, sidBytes, 'StringId');

  const part = {
    id: '123456',
    stringId: { table: 'mob/creature_names', textIndex: 0, text: 'krayt' },
    str: 'Krayt Dragon',
  };
  const partBytes = encodeProsePackageParticipant(part);
  assert.deepEqual(decodeProsePackageParticipant(partBytes), {
    id: '123456',
    stringId: { table: 'mob/creature_names', textIndex: 0, wireTextIndex: 0, text: 'krayt' },
    str: 'Krayt Dragon',
  });
  assertAllTruncationsFail(decodeProsePackageParticipant, partBytes, 'ProsePackageParticipant');

  const prose = {
    stringId: { table: 'ui', textIndex: 7, text: 'attack_msg' },
    actor: part,
    target: { id: '999', stringId: { table: '', textIndex: 0, text: '' }, str: 'Luke' },
    other: { id: '0', stringId: { table: '', textIndex: 0, text: '' }, str: '' },
    digitInteger: -42,
    digitFloat: 3.25,
    complexGrammar: true,
  };
  const proseBytes = encodeProsePackage(prose);
  assert.deepEqual(decodeProsePackage(proseBytes), {
    stringId: { table: 'ui', textIndex: 0, wireTextIndex: 7, text: 'attack_msg' },
    actor: {
      id: '123456',
      stringId: { table: 'mob/creature_names', textIndex: 0, wireTextIndex: 0, text: 'krayt' },
      str: 'Krayt Dragon',
    },
    target: { id: '999', stringId: { table: '', textIndex: 0, wireTextIndex: 0, text: '' }, str: 'Luke' },
    other: { id: '0', stringId: { table: '', textIndex: 0, wireTextIndex: 0, text: '' }, str: '' },
    digitInteger: -42,
    digitFloat: 3.25,
    complexGrammar: true,
  });
  assertAllTruncationsFail(decodeProsePackage, proseBytes, 'ProsePackage');
});

test('Vector, Quaternion (w-last + NaN handling), Transform, Location, ChatAvatarId, BitArray', () => {
  const vec = { x: 1.5, y: -2.25, z: 3.75 };
  const vecBytes = encodeVector(vec);
  assert.deepEqual(decodeVector(vecBytes), vec);
  assertAllTruncationsFail(decodeVector, vecBytes, 'Vector');
  assertInvalidError(() => encodeVector({ x: Number.NaN, y: 0, z: 0 }), 'NaN Vector encode');

  const q = { x: 0.125, y: 0.25, z: 0.5, w: 0.75 };
  const qBytes = encodeQuaternion(q);
  // Verify w-last wire order directly
  const qView = new DataView(qBytes.buffer, qBytes.byteOffset, qBytes.byteLength);
  assert.equal(qView.getFloat32(0, true), 0.125);
  assert.equal(qView.getFloat32(12, true), 0.75);
  assert.deepEqual(decodeQuaternion(qBytes), q);
  assertAllTruncationsFail(decodeQuaternion, qBytes, 'Quaternion');

  // NaN quaternion rejected in strict mode, sanitized to identity with sanitizeNaN: true
  const nanQ = new Uint8Array(qBytes);
  new DataView(nanQ.buffer).setFloat32(4, Number.NaN, true);
  assertProtocolError(() => decodeQuaternion(nanQ), 'NaN Quaternion must throw strictly');
  assert.deepEqual(decodeQuaternion(nanQ, { sanitizeNaN: true }), { x: 0, y: 0, z: 0, w: 1 });

  const xf = { rotation: q, position: vec };
  const xfBytes = encodeTransform(xf);
  assert.equal(xfBytes.byteLength, 28);
  assert.deepEqual(decodeTransform(xfBytes), xf);
  assertAllTruncationsFail(decodeTransform, xfBytes, 'Transform');

  const loc = { coordinates: vec, cell: '500001', sceneIdCrc: 0xdeadbeef };
  const locBytes = encodeLocation(loc);
  assert.equal(locBytes.byteLength, 24);
  assert.deepEqual(decodeLocation(locBytes), loc);
  assertAllTruncationsFail(decodeLocation, locBytes, 'Location');

  const avatar = { gameCode: 'SWG', cluster: 'Basilisk', name: 'Obi-Wan' };
  const avatarBytes = encodeChatAvatarId(avatar);
  assert.deepEqual(decodeChatAvatarId(avatarBytes), avatar);
  assertAllTruncationsFail(decodeChatAvatarId, avatarBytes, 'ChatAvatarId');

  const bits = { numBits: 11, bytes: new Uint8Array([0b10110101, 0b00000110]) };
  const bitBytes = encodeBitArray(bits);
  assert.deepEqual(decodeBitArray(bitBytes), {
    numBytes: 2,
    numBits: 11,
    bytes: new Uint8Array([0b10110101, 0b00000110]),
  });
  assertAllTruncationsFail(decodeBitArray, bitBytes, 'BitArray');
  assert.deepEqual(decodeBitArray(encodeBitArray({ numBits: 0 })), {
    numBytes: 0,
    numBits: 0,
    bytes: new Uint8Array(0),
  });
  // Padded BitArray bytes (>= ceil(numBits / 8)) are valid per BitArray.cpp:353-381
  const paddedBits = new ArchiveWriter().i32(3).i32(11).raw(new Uint8Array([1, 2, 0])).toUint8Array();
  assert.deepEqual(decodeBitArray(paddedBits), {
    numBytes: 3,
    numBits: 11,
    bytes: new Uint8Array([1, 2, 0]),
  });
  assert.deepEqual(decodeBitArray(encodeBitArray({ numBits: 11, bytes: new Uint8Array([1, 2, 0]) })), {
    numBytes: 3,
    numBits: 11,
    bytes: new Uint8Array([1, 2, 0]),
  });
  // Under-sized byte/bit count rejected
  const shortBits = new ArchiveWriter().i32(1).i32(11).raw(new Uint8Array(1)).toUint8Array();
  assertProtocolError(() => decodeBitArray(shortBits), 'BitArray under-sized byte count must throw');
});

test('AutoByteStream, AutoDeltaByteStream, AutoArray/List, AutoVariable, and AutoDeltaVector helpers', () => {
  const vBytes = encodeAutoVariable(writeVector, { x: 1, y: 2, z: 3 });
  assert.deepEqual(decodeAutoVariable(vBytes, readVector), { x: 1, y: 2, z: 3 });

  const arrItems = [
    { table: 'a', textIndex: 0, text: 'x' },
    { table: 'b', textIndex: 0, text: 'y' },
  ];
  const arrBytes = encodeAutoArray(writeStringId, arrItems);
  assert.equal(decodeAutoList(arrBytes, readStringId).length, 2);
  assertAllTruncationsFail((b) => decodeAutoArray(b, readStringId, { minItemBytes: 8 }), arrBytes, 'AutoArray');

  const memberCodecs = [
    { write: (w, v) => w.i32(v), read: (r) => r.i32() },
    { write: writeVector, read: readVector },
  ];
  const streamBytes = encodeAutoByteStream(memberCodecs, [7, { x: 4, y: 5, z: 6 }]);
  assert.deepEqual(decodeAutoByteStream(streamBytes, memberCodecs), [7, { x: 4, y: 5, z: 6 }]);
  assertAllTruncationsFail((b) => decodeAutoByteStream(b, memberCodecs), streamBytes, 'AutoByteStream');

  const deltaBytes = encodeAutoDeltaByteStream(memberCodecs, [{ index: 1, value: { x: 9, y: 8, z: 7 } }]);
  assert.deepEqual(decodeAutoDeltaByteStream(deltaBytes, memberCodecs), [
    { index: 1, value: { x: 9, y: 8, z: 7 } },
  ]);
  assertAllTruncationsFail((b) => decodeAutoDeltaByteStream(b, memberCodecs), deltaBytes, 'AutoDeltaByteStream');
  assertProtocolError(
    () => decodeAutoDeltaByteStream(new ArchiveWriter().u16(1).u16(5).toUint8Array(), memberCodecs),
    'AutoDeltaByteStream out-of-range index must throw',
  );

  const baseline = encodeAutoDeltaVectorBaseline((w, v) => w.u32(v), [10, 20, 30], 4);
  assert.deepEqual(decodeAutoDeltaVectorBaseline(baseline, (r) => r.u32(), { minItemBytes: 4 }), {
    baselineCommandCount: 4,
    items: [10, 20, 30],
  });
  assertAllTruncationsFail(
    (b) => decodeAutoDeltaVectorBaseline(b, (r) => r.u32(), { minItemBytes: 4 }),
    baseline,
    'AutoDeltaVectorBaseline',
  );

  const cmds = [
    { cmd: AUTO_DELTA_VECTOR_CMD.INSERT, index: 0, value: 42 },
    { cmd: AUTO_DELTA_VECTOR_CMD.SET, index: 0, value: 43 },
    { cmd: AUTO_DELTA_VECTOR_CMD.ERASE, index: 0 },
    { cmd: AUTO_DELTA_VECTOR_CMD.SETALL, values: [1, 2] },
    { cmd: AUTO_DELTA_VECTOR_CMD.CLEAR },
  ];
  const deltaVec = encodeAutoDeltaVectorDelta((w, v) => w.u32(v), cmds, 9);
  // Wire commandCount must include 1 + values.length for SETALL (total 7, not 5).
  assert.equal(new DataView(deltaVec.buffer, deltaVec.byteOffset, deltaVec.byteLength).getUint32(0, true), 7);
  assert.deepEqual(decodeAutoDeltaVectorDelta(deltaVec, (r) => r.u32(), { minItemBytes: 4 }), {
    baselineCommandCount: 9,
    commands: cmds,
  });
  assertAllTruncationsFail(
    (b) => decodeAutoDeltaVectorDelta(b, (r) => r.u32(), { minItemBytes: 4 }),
    deltaVec,
    'AutoDeltaVectorDelta',
  );

  // SETALL followed by SET and ERASE (commandCount = (1 + 3) + 1 + 1 = 6)
  const setAllSeq = [
    { cmd: AUTO_DELTA_VECTOR_CMD.SETALL, values: [100, 200, 300] },
    { cmd: AUTO_DELTA_VECTOR_CMD.SET, index: 1, value: 250 },
    { cmd: AUTO_DELTA_VECTOR_CMD.ERASE, index: 0 },
  ];
  const setAllBytes = encodeAutoDeltaVectorDelta((w, v) => w.u32(v), setAllSeq, 12);
  assert.equal(new DataView(setAllBytes.buffer, setAllBytes.byteOffset, setAllBytes.byteLength).getUint32(0, true), 6);
  assert.deepEqual(decodeAutoDeltaVectorDelta(setAllBytes, (r) => r.u32(), { minItemBytes: 4 }), {
    baselineCommandCount: 12,
    commands: setAllSeq,
  });

  // Truncated SETALL command count (declares count=2 for a 2-element SETALL; needs 3)
  const badSetAll = new ArchiveWriter()
    .u32(2)
    .u32(1)
    .u8(AUTO_DELTA_VECTOR_CMD.SETALL)
    .u16(2)
    .u32(10)
    .u32(20)
    .toUint8Array();
  assertProtocolError(
    () => decodeAutoDeltaVectorDelta(badSetAll, (r) => r.u32(), { minItemBytes: 4 }),
    'SETALL with truncated commandCount must throw',
  );

  // Interop with lib/login.js Reader (syncs Reader.pos)
  const buf = Buffer.from(encodeStringId({ table: 't', textIndex: 0, text: 'k' }));
  const reader = new Reader(buf);
  const decoded = decodeStringId(reader);
  assert.equal(decoded.table, 't');
  assert.equal(reader.pos, buf.length);
});

test('deterministic fuzzing over ArchiveReader/composite decoders never throws unexpected errors', () => {
  let seed = 0x243f6a88;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  const decoders = [
    decodeBool,
    decodeArchiveString,
    decodeUnicodeString,
    decodeNetworkId,
    decodeStringId,
    decodeProsePackage,
    decodeVector,
    decodeQuaternion,
    decodeTransform,
    decodeLocation,
    decodeChatAvatarId,
    decodeBitArray,
    (b) => decodeAutoDeltaVectorDelta(b, (r) => r.u32(), { minItemBytes: 4 }),
  ];

  for (let i = 0; i < 650; i++) {
    const len = i % 48;
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j++) bytes[j] = nextByte();
    const fn = decoders[i % decoders.length];
    try {
      fn(bytes);
    } catch (err) {
      assert.ok(
        err instanceof LoginError && err.code === 'protocol',
        `Fuzz iteration ${i} threw unexpected error: ${err}`,
      );
    }
  }
});
