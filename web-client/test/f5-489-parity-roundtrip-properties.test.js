// F5-489: Deterministic Mulberry32 round-trip & boundary property tests for
// lib/parity/*.js covering all 350 encode* <-> decode*/parse* pairs across
// all 25 encoder modules plus object-baselines* and combat-state-rules.js.
import test from 'node:test';
import assert from 'node:assert/strict';

import { opcode, Reader, LoginError } from '../lib/login.js';
import * as archive from '../lib/parity/swg-archive-codecs.js';
import * as iff from '../lib/parity/iff-format-helpers.js';
import * as space from '../lib/parity/space-messages.js';
import * as baselines from '../lib/parity/object-baselines.js';
import * as baselinesExt from '../lib/parity/object-baselines-ext.js';
import * as baselinesShip from '../lib/parity/object-baselines-ship.js';
import * as combatRules from '../lib/parity/combat-state-rules.js';
import * as chatRoom from '../lib/parity/chat-room-messages.js';
import * as chatSocial from '../lib/parity/chat-social-messages.js';
import * as chatVoice from '../lib/parity/chat-voice-messages.js';
import * as clientMisc from '../lib/parity/client-misc-messages.js';
import * as clientReq from '../lib/parity/client-request-messages.js';
import * as ctrl from '../lib/parity/controller-messages.js';
import * as ctrl2 from '../lib/parity/controller-wave2.js';
import * as ctrl3 from '../lib/parity/controller-wave3.js';
import * as ctrl4 from '../lib/parity/controller-wave4.js';
import * as ctrl5 from '../lib/parity/controller-wave5.js';
import * as ctrl6 from '../lib/parity/controller-wave6.js';
import * as ctrl7 from '../lib/parity/controller-wave7.js';
import * as coreWorld from '../lib/parity/core-world-messages.js';
import * as craftingBuff from '../lib/parity/crafting-buff-messages.js';
import * as env from '../lib/parity/environment-messages.js';
import * as groupQuest from '../lib/parity/group-quest-messages.js';
import * as hud from '../lib/parity/hud-messages.js';
import * as loginCentral from '../lib/parity/login-central-messages.js';
import * as loginSession from '../lib/parity/login-session-messages.js';
import * as mailMisc from '../lib/parity/mail-misc-messages.js';
import * as trade from '../lib/parity/trade-messages.js';
import * as tutorial from '../lib/parity/tutorial-holocron-messages.js';

const INT8_MIN = -128;
const INT8_MAX = 127;
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const UINT16_MAX = 0xffff;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const UINT32_MAX = 0xffffffff;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

const F32_MAX = Math.fround(3.4028234663852886e38);
const F32_MIN_NORMAL = Math.fround(1.1754943508222875e-38);
const NON_FINITE_FLOATS = [NaN, Infinity, -Infinity];
const OVERFLOW_F32 = [1e39, -1e39, Number.MAX_VALUE, -Number.MAX_VALUE];
const SLOPPY_IDS = [
  true,
  false,
  '',
  '   ',
  '0x10',
  '0b10',
  '0o10',
  ' 42 ',
  1e20,
  -1e20,
  1.5,
  NaN,
  Infinity,
  INT64_MIN - 1n,
  INT64_MAX + 1n,
  UINT64_MAX,
];

const LONG_STR_65534 = 'A'.repeat(65534);
const LONG_STR_65535 = 'B'.repeat(65535);
const LONG_STR_65536 = 'C'.repeat(65536);
const UTF8_MULTI_65535 = '€'.repeat(21845); // 21845 * 3 = 65535 UTF-8 bytes
const UTF8_MULTI_65538 = '€'.repeat(21846); // 21846 * 3 = 65538 UTF-8 bytes
const UNICODE_SAMPLE = 'Hello Ωμέγα 日本語 مرحبا 😀🌟𐐷';

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGen(seed) {
  const next = mulberry32(seed);
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const u8 = () => int(0, 255);
  const i8 = () => int(INT8_MIN, INT8_MAX);
  const u16 = () => int(0, UINT16_MAX);
  const i16 = () => int(INT16_MIN, INT16_MAX);
  const u32 = () => Math.floor(next() * 0x100000000) >>> 0;
  const i32 = () => u32() | 0;
  const bool = () => next() >= 0.5;
  const idBig = () => {
    const hi = BigInt(u32());
    const lo = BigInt(u32());
    return BigInt.asIntN(64, (hi << 32n) | lo);
  };
  const idStr = () => idBig().toString();
  const f32 = () => {
    const choices = [0, -0, 1, -1, 0.5, -123.25, F32_MIN_NORMAL, -F32_MIN_NORMAL, 1e6, -1e6];
    if (next() < 0.2) return choices[int(0, choices.length - 1)];
    return Math.fround((next() - 0.5) * 10000);
  };
  const f64 = () => (next() - 0.5) * 1e9;
  const pick = (arr) => arr[int(0, arr.length - 1)];
  const UNICODE_POINTS = Array.from('éàüΩ😀🌟𐐷');
  const str = (maxLen = 32) => {
    const mode = next();
    if (mode < 0.12) return '';
    if (mode < 0.24) return UNICODE_POINTS.slice(0, int(1, UNICODE_POINTS.length)).join('');
    const len = int(0, maxLen);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += String.fromCharCode(int(0x20, 0x7e));
    }
    return out;
  };
  const vec3 = () => ({ x: f32(), y: f32(), z: f32() });
  const quat = () => ({ x: f32(), y: f32(), z: f32(), w: f32() });
  const avatar = () => ({ gameCode: str(6), cluster: str(12), name: str(16) });
  return { next, int, u8, i8, u16, i16, u32, i32, bool, idBig, idStr, f32, f64, pick, str, vec3, quat, avatar };
}

// Wrap bytes in an offset Uint8Array view backed by a larger ArrayBuffer filled
// with sentinel guard bytes (0xAA before, 0x55 after).
function makeOffsetView(bytes, pad = 17) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const backing = new Uint8Array(pad + src.byteLength + pad);
  backing.fill(0xaa, 0, pad);
  backing.set(src, pad);
  backing.fill(0x55, pad + src.byteLength);
  return backing.subarray(pad, pad + src.byteLength);
}

function appendTrailingByte(bytes, byte = 0x00) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const out = new Uint8Array(src.byteLength + 1);
  out.set(src, 0);
  out[src.byteLength] = byte;
  return out;
}

function assertLoginErr(fn, expectedCode, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && (expectedCode === undefined || err.code === expectedCode),
    `expected LoginError(${expectedCode ?? 'any'}) for ${label}`,
  );
}

function normalizeForAssert(value) {
  if (typeof value === 'number' && Object.is(value, -0)) return 0;
  if (Array.isArray(value)) return value.map(normalizeForAssert);
  if (value instanceof Uint8Array) return Array.from(value);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = normalizeForAssert(v);
    }
    return out;
  }
  return value;
}

function assertRoundTrip(encode, decode, value, label, checkFn, { allowTrailing = false } = {}) {
  const encoded = encode(value);
  const view = makeOffsetView(encoded, 19);
  const decoded = decode(view);
  if (checkFn) {
    checkFn(decoded, value, encoded, view);
  } else {
    assert.deepEqual(normalizeForAssert(decoded), normalizeForAssert(value), `${label} mismatch`);
  }
  if (encoded.byteLength > 0) {
    assert.throws(() => decode(view.subarray(0, view.byteLength - 1)), `${label} truncated must throw`);
  }
  if (!allowTrailing) {
    assert.throws(() => decode(makeOffsetView(appendTrailingByte(encoded), 7)), `${label} trailing byte must throw`);
  }
  return { encoded, decoded };
}

function assertModulePairsCovered(modName, mod, coveredEncoders) {
  const allEnc = Object.keys(mod).filter((k) => /^encode/.test(k) && typeof mod[k] === 'function');
  const missing = allEnc.filter((k) => !coveredEncoders.has(k));
  assert.deepEqual(missing, [], `${modName} uncovered encode* exports: ${missing.join(', ')}`);
}

// --- 1. swg-archive-codecs.js (20/20 pairs) ---
test('swg-archive-codecs.js: all 20 encode/decode pairs + boundary & validation properties', () => {
  const g = makeGen(0xf5489001);
  const covered = new Set();

  // encodeBool / decodeBool
  covered.add('encodeBool');
  for (const v of [false, true]) {
    assertRoundTrip(archive.encodeBool, archive.decodeBool, v, `bool(${v})`);
  }
  assert.throws(() => archive.decodeBool(makeOffsetView(new Uint8Array([2]))));

  // encodeArchiveString / decodeArchiveString (empty, 65534/65535/65536, multibyte UTF-8, Unicode)
  covered.add('encodeArchiveString');
  for (const s of ['', 'x', LONG_STR_65534, LONG_STR_65535, LONG_STR_65536, UTF8_MULTI_65535, UTF8_MULTI_65538, UNICODE_SAMPLE, 'a\0b']) {
    assertRoundTrip(archive.encodeArchiveString, archive.decodeArchiveString, s, `archiveString(${s.length})`);
  }

  // encodeUnicodeString / decodeUnicodeString (including surrogate pairs & strictSurrogates)
  covered.add('encodeUnicodeString');
  for (const s of ['', 'x', LONG_STR_65534, LONG_STR_65535, LONG_STR_65536, UNICODE_SAMPLE, 'a\0b']) {
    assertRoundTrip(archive.encodeUnicodeString, archive.decodeUnicodeString, s, `unicodeString(${s.length})`);
  }
  const lone = 'a\uD800b';
  assert.equal(archive.decodeUnicodeString(makeOffsetView(archive.encodeUnicodeString(lone))), lone);
  assertLoginErr(() => archive.encodeUnicodeString(lone, { strictSurrogates: true }), 'invalid', 'strict lone surrogate');
  assertLoginErr(() => archive.decodeUnicodeString(makeOffsetView(archive.encodeUnicodeString(lone)), { strictSurrogates: true }), 'protocol', 'decode strict lone surrogate');

  // encodeNetworkId / decodeNetworkId (INT64 extremes + sloppy rejection)
  covered.add('encodeNetworkId');
  for (const id of [0n, 1n, -1n, INT64_MIN, INT64_MAX]) {
    assertRoundTrip(
      archive.encodeNetworkId,
      archive.decodeNetworkId,
      id,
      `networkId(${id})`,
      (dec, orig) => assert.equal(dec, orig.toString()),
    );
  }
  for (const bad of SLOPPY_IDS) {
    assertLoginErr(() => archive.encodeNetworkId(bad), 'invalid', `encodeNetworkId(${String(bad)})`);
    assertLoginErr(() => new archive.ArchiveWriter().i64(bad), 'invalid', `ArchiveWriter.i64(${String(bad)})`);
  }

  // encodeStringId / decodeStringId
  covered.add('encodeStringId');
  for (let i = 0; i < 12; i += 1) {
    const sid = { table: g.str(20), textIndex: i === 0 ? UINT32_MAX : g.u32(), text: g.str(20) };
    assertRoundTrip(archive.encodeStringId, archive.decodeStringId, sid, `stringId#${i}`, (dec, orig) => {
      assert.equal(dec.table, orig.table);
      assert.equal(dec.textIndex, 0);
      assert.equal(dec.wireTextIndex, orig.textIndex);
      assert.equal(dec.text, orig.text);
    });
  }

  // encodeProsePackageParticipant / decodeProsePackageParticipant
  covered.add('encodeProsePackageParticipant');
  for (let i = 0; i < 8; i += 1) {
    const p = {
      id: i === 0 ? INT64_MIN.toString() : i === 1 ? INT64_MAX.toString() : g.idStr(),
      stringId: { table: g.str(12), textIndex: g.u32(), text: g.str(12) },
      str: g.str(20),
    };
    assertRoundTrip(
      archive.encodeProsePackageParticipant,
      archive.decodeProsePackageParticipant,
      p,
      `participant#${i}`,
      (dec, orig) => {
        assert.equal(dec.id, orig.id);
        assert.equal(dec.stringId.table, orig.stringId.table);
        assert.equal(dec.stringId.wireTextIndex, orig.stringId.textIndex);
        assert.equal(dec.stringId.text, orig.stringId.text);
        assert.equal(dec.str, orig.str);
      },
    );
  }

  // encodeProsePackage / decodeProsePackage
  covered.add('encodeProsePackage');
  for (let i = 0; i < 6; i += 1) {
    const mkP = () => ({ id: g.idStr(), stringId: { table: g.str(8), textIndex: g.u32(), text: g.str(8) }, str: g.str(12) });
    const pp = {
      stringId: { table: g.str(8), textIndex: g.u32(), text: g.str(8) },
      actor: mkP(),
      target: mkP(),
      other: mkP(),
      digitInteger: i === 0 ? INT32_MIN : i === 1 ? INT32_MAX : g.i32(),
      digitFloat: g.f32(),
      complexGrammar: g.bool(),
    };
    assertRoundTrip(archive.encodeProsePackage, archive.decodeProsePackage, pp, `prosePackage#${i}`, (dec, orig) => {
      assert.equal(dec.digitInteger, orig.digitInteger);
      assert.equal(Math.fround(dec.digitFloat), Math.fround(orig.digitFloat));
      assert.equal(dec.complexGrammar, orig.complexGrammar);
      assert.equal(dec.actor.id, orig.actor.id);
      assert.equal(dec.target.str, orig.target.str);
      assert.equal(dec.other.stringId.text, orig.other.stringId.text);
    });
  }

  // encodeVector / encodeQuaternion / encodeTransform / encodeLocation
  covered.add('encodeVector');
  covered.add('encodeQuaternion');
  covered.add('encodeTransform');
  covered.add('encodeLocation');
  for (const x of [0, -0, 1, -1, F32_MAX, -F32_MAX, F32_MIN_NORMAL, -F32_MIN_NORMAL]) {
    assertRoundTrip(archive.encodeVector, archive.decodeVector, { x, y: -x, z: 0 }, `vector(${x})`);
  }
  for (const bad of [...NON_FINITE_FLOATS, ...OVERFLOW_F32]) {
    assertLoginErr(() => archive.encodeVector({ x: bad, y: 0, z: 0 }), 'invalid', `vector overflow/nonfinite ${bad}`);
    assertLoginErr(() => archive.encodeQuaternion({ x: 0, y: 0, z: 0, w: bad }), 'invalid', `quat overflow/nonfinite ${bad}`);
    assertLoginErr(() => new archive.ArchiveWriter().f32(bad), 'invalid', `ArchiveWriter.f32(${bad})`);
  }
  for (let i = 0; i < 12; i += 1) {
    assertRoundTrip(archive.encodeQuaternion, archive.decodeQuaternion, g.quat(), `quat#${i}`);
    assertRoundTrip(archive.encodeTransform, archive.decodeTransform, { rotation: g.quat(), position: g.vec3() }, `transform#${i}`);
    assertRoundTrip(archive.encodeLocation, archive.decodeLocation, { coordinates: g.vec3(), cell: g.idStr(), sceneIdCrc: g.u32() }, `location#${i}`);
  }
  // NaN quaternion sanitization path
  const nanQuatBytes = new Uint8Array(16);
  new DataView(nanQuatBytes.buffer).setFloat32(0, NaN, true);
  assertLoginErr(() => archive.decodeQuaternion(makeOffsetView(nanQuatBytes)), 'protocol', 'NaN quat strict');
  assert.deepEqual(archive.decodeQuaternion(makeOffsetView(nanQuatBytes), { sanitizeNaN: true }), { x: 0, y: 0, z: 0, w: 1 });

  // encodeChatAvatarId / decodeChatAvatarId
  covered.add('encodeChatAvatarId');
  for (let i = 0; i < 10; i += 1) {
    assertRoundTrip(archive.encodeChatAvatarId, archive.decodeChatAvatarId, g.avatar(), `chatAvatar#${i}`);
  }

  // encodeBitArray / decodeBitArray
  covered.add('encodeBitArray');
  assertRoundTrip(
    archive.encodeBitArray,
    archive.decodeBitArray,
    { numBits: 0, bytes: new Uint8Array(0) },
    'bitArray empty',
    (dec) => assert.deepEqual({ numBytes: dec.numBytes, numBits: dec.numBits, bytes: Array.from(dec.bytes) }, { numBytes: 0, numBits: 0, bytes: [] }),
  );
  for (let i = 0; i < 8; i += 1) {
    const numBits = 1 + g.int(0, 64);
    const bytes = new Uint8Array(Math.ceil(numBits / 8));
    for (let b = 0; b < bytes.length; b += 1) bytes[b] = g.u8();
    assertRoundTrip(
      archive.encodeBitArray,
      archive.decodeBitArray,
      { numBits, bytes },
      `bitArray#${i}`,
      (dec, orig) => {
        assert.equal(dec.numBits, orig.numBits);
        assert.equal(dec.numBytes, orig.bytes.length);
        assert.deepEqual(dec.bytes, orig.bytes);
      },
    );
  }

  // Generic Auto* framing codecs
  covered.add('encodeAutoVariable');
  covered.add('encodeAutoArray');
  covered.add('encodeAutoList');
  covered.add('encodeAutoByteStream');
  covered.add('encodeAutoDeltaByteStream');
  covered.add('encodeAutoDeltaVectorBaseline');
  covered.add('encodeAutoDeltaVectorDelta');

  assertRoundTrip(
    (v) => archive.encodeAutoVariable((w, x) => w.i32(x), v),
    (s) => archive.decodeAutoVariable(s, (r) => r.i32()),
    INT32_MIN,
    'autoVariable',
  );
  const items = [INT32_MIN, -1, 0, 1, INT32_MAX];
  assertRoundTrip(
    (v) => archive.encodeAutoArray((w, x) => w.i32(x), v),
    (s) => archive.decodeAutoArray(s, (r) => r.i32(), { minItemBytes: 4 }),
    items,
    'autoArray',
  );
  assertRoundTrip(
    (v) => archive.encodeAutoList(archive.writeArchiveString, v),
    (s) => archive.decodeAutoList(s, archive.readArchiveString),
    ['', UNICODE_SAMPLE, 'z'],
    'autoList',
  );
  const codecs = [
    { write: (w, v) => w.i32(v), read: (r) => r.i32() },
    { write: archive.writeArchiveString, read: archive.readArchiveString },
    { write: archive.writeNetworkId, read: archive.readNetworkId },
  ];
  assertRoundTrip(
    (v) => archive.encodeAutoByteStream(codecs, v),
    (s) => archive.decodeAutoByteStream(s, codecs),
    [INT32_MAX, UNICODE_SAMPLE, INT64_MIN.toString()],
    'autoByteStream',
  );
  assertRoundTrip(
    (v) => archive.encodeAutoDeltaByteStream(codecs, v),
    (s) => archive.decodeAutoDeltaByteStream(s, codecs),
    [{ index: 0, value: INT32_MIN }, { index: 2, value: INT64_MAX.toString() }],
    'autoDeltaByteStream',
  );
  assertRoundTrip(
    (v) => archive.encodeAutoDeltaVectorBaseline((w, x) => w.i32(x), v.items, v.baselineCommandCount),
    (s) => archive.decodeAutoDeltaVectorBaseline(s, (r) => r.i32(), { minItemBytes: 4 }),
    { baselineCommandCount: UINT32_MAX, items },
    'autoDeltaVectorBaseline',
  );
  const cmds = [
    { cmd: archive.AUTO_DELTA_VECTOR_CMD.CLEAR },
    { cmd: archive.AUTO_DELTA_VECTOR_CMD.INSERT, index: 0, value: INT32_MIN },
    { cmd: archive.AUTO_DELTA_VECTOR_CMD.SET, index: 0, value: INT32_MAX },
    { cmd: archive.AUTO_DELTA_VECTOR_CMD.ERASE, index: 0 },
    { cmd: archive.AUTO_DELTA_VECTOR_CMD.SETALL, values: [1, -1, 0] },
  ];
  assertRoundTrip(
    (v) => archive.encodeAutoDeltaVectorDelta((w, x) => w.i32(x), v.commands, v.baselineCommandCount),
    (s) => archive.decodeAutoDeltaVectorDelta(s, (r) => r.i32(), { minItemBytes: 4 }),
    { baselineCommandCount: UINT32_MAX, commands: cmds },
    'autoDeltaVectorDelta',
  );

  // Sync via lib/login.js Reader
  const packed = archive.encodeArchiveString(UNICODE_SAMPLE);
  const lr = new Reader(makeOffsetView(packed, 11));
  assert.equal(archive.decodeArchiveString(lr), UNICODE_SAMPLE);
  assert.equal(lr.pos, packed.byteLength);

  assertModulePairsCovered('swg-archive-codecs.js', archive, covered);
});

// --- 2. iff-format-helpers.js ---
test('iff-format-helpers.js: encodeStfTable <-> parseStfTable + IFF builders & readSafeCString', () => {
  const g = makeGen(0xf5489002);
  const covered = new Set(['encodeStfTable']);

  // Empty table
  const empty = iff.encodeStfTable([]);
  const emptyParsed = iff.parseStfTable(makeOffsetView(empty, 9));
  assert.equal(emptyParsed.ok, true);
  assert.equal(emptyParsed.count, 0);

  // Boundary IDs including UINT32_MAX with explicit nextUid=0 + Unicode emoji
  const entries = [
    { id: 0, crc: 0, key: 'zero', value: '' },
    { id: UINT32_MAX, crc: UINT32_MAX, key: 'max_id', value: UNICODE_SAMPLE },
  ];
  const maxEncoded = iff.encodeStfTable(entries, { nextUid: 0 });
  const maxParsed = iff.parseStfTable(makeOffsetView(maxEncoded, 13));
  assert.equal(maxParsed.ok, true);
  assert.equal(maxParsed.nextUid, 0);
  assert.deepEqual(maxParsed.rawEntries, entries);
  // Implicit nextUid on UINT32_MAX overflows uint32 and rejects cleanly.
  assert.throws(() => iff.encodeStfTable([{ id: UINT32_MAX, key: 'k', value: 'v' }]), RangeError);
  // Lone surrogate in value rejected cleanly.
  assert.throws(() => iff.encodeStfTable([{ id: 1, key: 'k', value: 'a\uD800b' }]), TypeError);

  // Mulberry32 tables
  for (let t = 0; t < 10; t += 1) {
    const count = g.int(1, 20);
    const list = Array.from({ length: count }, (_, idx) => ({
      id: idx + 1,
      crc: g.u32(),
      key: `k_${t}_${idx}`,
      value: g.str(40),
    }));
    const enc = iff.encodeStfTable(list);
    const p = iff.parseStfTable(makeOffsetView(enc, 15));
    assert.equal(p.ok, true);
    assert.deepEqual(p.rawEntries, list);
  }

  // IFF FORM round-trip on offset view
  const chunk = iff.buildIffChunk('DATA', makeOffsetView(new Uint8Array([0, 1, 2, 255]), 5));
  const form = iff.buildIffForm('TEST', [chunk]);
  const val = iff.validateIffStructure(makeOffsetView(form, 11));
  assert.equal(val.ok, true);
  assert.equal(val.rootTag, 'FORM');
  assert.equal(val.formType, 'TEST');
  assert.equal(val.chunkCount, 2);

  // readSafeCString on offset view
  const cbytes = makeOffsetView(new Uint8Array([65, 66, 0, 90]), 7);
  const cs = iff.readSafeCString(cbytes, 0, 4);
  assert.equal(cs.ok, true);
  assert.equal(cs.value, 'AB');
  assert.equal(cs.nextOffset, 3);

  assertModulePairsCovered('iff-format-helpers.js', iff, covered);
});

// --- 3. space-messages.js (7/7 pairs) ---
test('space-messages.js: all 7 encoders, packed codecs, tiny-quat & huge-velocity fixes', () => {
  const g = makeGen(0xf5489003);
  const covered = new Set([
    'encodePackedQuaternion',
    'encodePackedPosition',
    'encodePackedTransform',
    'encodePackedUnitVector',
    'encodePackedVelocity',
    'encodePackedRotationRate',
    'encodeShipUpdateTransformMessage',
  ]);

  // Tiny non-zero quaternion that quantizes to (0,0,0,0) must be rejected by encoder.
  assertLoginErr(() => space.encodePackedQuaternion({ w: 1e-3, x: 0, y: 0, z: 0 }), 'invalid', 'zero-quantized quat');
  assertLoginErr(() => space.encodePackedQuaternion({ w: 0, x: 0, y: 0, z: 0 }), 'invalid', 'zero quat');
  for (const bad of NON_FINITE_FLOATS) {
    assertLoginErr(() => space.encodePackedQuaternion({ w: bad, x: 0, y: 0, z: 0 }), 'protocol', `quat(${bad})`);
    assertLoginErr(() => space.encodePackedPosition({ x: bad, y: 0, z: 0 }), 'protocol', `pos(${bad})`);
    assertLoginErr(() => space.encodePackedUnitVector({ x: bad, y: 0, z: 0 }), 'protocol', `unit(${bad})`);
    assertLoginErr(() => space.encodePackedVelocity({ x: bad, y: 0, z: 0 }), 'protocol', `vel(${bad})`);
    assertLoginErr(() => space.encodePackedRotationRate(bad), 'protocol', `rate(${bad})`);
  }

  // Huge finite velocity must clamp cleanly via Math.hypot without NaN overflow.
  const hugeVel = space.encodePackedVelocity({ x: 1e308, y: 1e308, z: 0 });
  const decHugeVel = space.decodePackedVelocity(new Reader(makeOffsetView(hugeVel, 13)));
  assert.ok(Number.isFinite(decHugeVel.x) && Number.isFinite(decHugeVel.y) && Number.isFinite(decHugeVel.z));
  assert.ok(Math.abs(Math.hypot(decHugeVel.x, decHugeVel.y, decHugeVel.z) - 512) < 1);

  for (let i = 0; i < 40; i += 1) {
    const qRaw = { w: g.f32() || 1, x: g.f32(), y: g.f32(), z: g.f32() };
    const qMag = Math.hypot(qRaw.w, qRaw.x, qRaw.y, qRaw.z);
    const rotation = { w: qRaw.w / qMag, x: qRaw.x / qMag, y: qRaw.y / qMag, z: qRaw.z / qMag };
    const qEnc = space.encodePackedQuaternion(rotation);
    const qDec = space.decodePackedQuaternion(new Reader(makeOffsetView(qEnc, 5)));
    assert.ok(Math.abs(Math.hypot(qDec.w, qDec.x, qDec.y, qDec.z) - 1) < 1e-6);

    const position = { x: (g.next() - 0.5) * 16000, y: (g.next() - 0.5) * 16000, z: (g.next() - 0.5) * 16000 };
    const pDec = space.decodePackedPosition(new Reader(makeOffsetView(space.encodePackedPosition(position), 7)));
    assert.ok(Math.abs(pDec.x - position.x) < 1.0 && Math.abs(pDec.y - position.y) < 1.0 && Math.abs(pDec.z - position.z) < 1.0);

    const tDec = space.decodePackedTransform(new Reader(makeOffsetView(space.encodePackedTransform({ rotation, position }), 9)));
    assert.ok(Math.abs(tDec.position.x - position.x) < 1.0);

    const uEnc = space.encodePackedUnitVector({ x: g.next() - 0.5 || 0.1, y: g.next() - 0.5, z: g.next() - 0.5 });
    const uDec = space.decodePackedUnitVector(uEnc);
    assert.ok(Math.abs(Math.hypot(uDec.x, uDec.y, uDec.z) - 1) < 1e-6);

    const vel = { x: (g.next() - 0.5) * 400, y: (g.next() - 0.5) * 400, z: (g.next() - 0.5) * 400 };
    const vDec = space.decodePackedVelocity(new Reader(makeOffsetView(space.encodePackedVelocity(vel), 11)));
    assert.ok(Number.isFinite(vDec.x) && Number.isFinite(vDec.y) && Number.isFinite(vDec.z));

    const rr = (g.next() - 0.5) * Math.PI;
    const rrDec = space.decodePackedRotationRate(new Reader(makeOffsetView(space.encodePackedRotationRate(rr), 3)));
    assert.ok(Math.abs(rrDec - rr) < 0.05);

    const shipMsg = {
      shipId: i === 0 ? 0 : i === 1 ? UINT16_MAX : g.u16(),
      transform: { rotation, position },
      velocity: vel,
      yawRate: rr,
      pitchRate: -rr,
      rollRate: 0,
      syncStampLong: i === 0 ? 0 : i === 1 ? UINT32_MAX : g.u32(),
    };
    const enc = space.encodeShipUpdateTransformMessage(shipMsg);
    const dec = space.parseShipUpdateTransformMessage(makeOffsetView(enc, 17));
    assert.equal(dec.shipId, shipMsg.shipId);
    assert.equal(dec.syncStampLong, shipMsg.syncStampLong);
    assert.throws(() => space.parseShipUpdateTransformMessage(makeOffsetView(enc.subarray(0, enc.length - 1), 3)));
    assert.throws(() => space.parseShipUpdateTransformMessage(makeOffsetView(appendTrailingByte(enc), 3)));
  }

  assertModulePairsCovered('space-messages.js', space, covered);
});

// --- 4. combat-state-rules.js & object-baselines*.js ---
test('combat-state-rules.js & object-baselines*.js: boundary decoders & offset views', () => {
  // combat-state-rules.js
  assert.equal(combatRules.decodeStateBitmask(0n).bits.length, 0);
  assert.equal(combatRules.decodeStateBitmask(UINT64_MAX).raw, UINT64_MAX);
  assert.equal(combatRules.decodeStateBitmask(UINT64_MAX).hasUnknownBits, true);
  assert.equal(combatRules.decodeStateBitmask('0000000000000000000001').raw, 1n);
  assert.throws(() => combatRules.decodeStateBitmask(-1n), RangeError);
  assert.throws(() => combatRules.decodeStateBitmask(UINT64_MAX + 1n), RangeError);
  assert.equal(combatRules.decodePvpFlags(0).raw, 0);
  assert.equal(combatRules.decodePvpFlags(UINT32_MAX).raw, UINT32_MAX);
  assert.throws(() => combatRules.decodePvpFlags(-1), RangeError);
  assert.throws(() => combatRules.decodePvpFlags(UINT32_MAX + 1), RangeError);

  // object-baselines.js AutoDelta container decoders on offset views
  const vecW = new archive.ArchiveWriter().u32(3).u32(UINT32_MAX).i32(INT32_MIN).i32(0).i32(INT32_MAX).toUint8Array();
  const vecDec = baselines.decodeAutoDeltaVector(new Reader(makeOffsetView(vecW, 13)), false, (r) => r.int(), { minItemBytes: 4 });
  assert.deepEqual(vecDec.values, [INT32_MIN, 0, INT32_MAX]);
  assert.equal(vecDec.revision, UINT32_MAX);

  const vecDeltaW = new archive.ArchiveWriter()
    .u32(3).u32(7)
    .u8(baselines.VECTOR_DELTA_CMDS.SETALL).u16(2).i32(-5).i32(5)
    .toUint8Array();
  const vecDeltaDec = baselines.decodeAutoDeltaVector(new Reader(makeOffsetView(vecDeltaW, 9)), true, (r) => r.int(), { minItemBytes: 4 });
  assert.equal(vecDeltaDec.changes.length, 1);
  assert.deepEqual(vecDeltaDec.changes[0].values, [-5, 5]);

  const mapW = new archive.ArchiveWriter()
    .u32(1).u32(9)
    .u8(baselines.MAP_DELTA_CMDS.ADD).u32(123).i32(-456)
    .toUint8Array();
  const mapDec = baselines.decodeAutoDeltaMap(new Reader(makeOffsetView(mapW, 11)), false, (r) => r.u32(), (r) => r.int(), { minEntryBytes: 9 });
  assert.deepEqual(mapDec.entries, [{ cmd: 0, key: 123, value: -456 }]);

  const setW = new archive.ArchiveWriter()
    .u32(2).u32(3)
    .i64(INT64_MIN).i64(INT64_MAX)
    .toUint8Array();
  const setDec = baselines.decodeAutoDeltaSet(new Reader(makeOffsetView(setW, 7)), false, (r) => r.id(), { minItemBytes: 8 });
  assert.deepEqual(setDec.values, [INT64_MIN.toString(), INT64_MAX.toString()]);

  // Envelope round-trip check across core, ext, and ship baseline dispatchers (unsupported tag returns supported:false).
  const mkBaseline = (tagWire, pkgId) => {
    const payload = new archive.ArchiveWriter().u16(0).toUint8Array();
    const pkt = new archive.ArchiveWriter()
      .u16(5)
      .u32(opcode('BaselinesMessage'))
      .i64(INT64_MAX)
      .raw(Buffer.from(tagWire, 'ascii'))
      .u8(pkgId)
      .u32(payload.length)
      .raw(payload)
      .toUint8Array();
    return makeOffsetView(pkt, 13);
  };
  assert.equal(baselines.parseBaselinesMessage(mkBaseline(baselines.OBJECT_TAGS.CREO, 3)).supported, true);
  assert.equal(baselinesExt.parseExtBaselinesMessage(mkBaseline('ZZZZ', 3)).supported, false);
  const shipUnsupported = baselinesShip.parseShipBaselinesMessage(mkBaseline('ZZZZ', 3));
  assert.equal(shipUnsupported.fields, null);
  assert.equal(shipUnsupported.decoded, false);
  assert.equal(shipUnsupported.objectType, null);
});

// --- 5. chat-room-messages.js (12/12) ---
test('chat-room-messages.js: all 12 encode/parse pairs + boundary/offset checks', () => {
  const g = makeGen(0xf5489005);
  const covered = new Set();
  const run = (name, value, check) => {
    covered.add(`encode${name}`);
    assertRoundTrip(chatRoom[`encode${name}`], chatRoom[`parse${name}`], value, name, check);
  };

  run('ChatCreateRoom', { isPublic: true, isModerated: false, ownerName: g.str(10), roomName: LONG_STR_65536, roomTitle: UNICODE_SAMPLE, sequence: UINT32_MAX }, (d, v) => {
    assert.equal(d.isPublic, v.isPublic);
    assert.equal(d.roomName, v.roomName);
    assert.equal(d.roomTitle, v.roomTitle);
    assert.equal(d.sequence, v.sequence);
  });
  run('ChatDestroyRoom', { roomId: UINT32_MAX, sequence: 0 }, (d, v) => {
    assert.equal(d.roomId, v.roomId);
    assert.equal(d.sequence, v.sequence);
  });
  run('ChatEnterRoom', { sequence: UINT32_MAX, roomName: UTF8_MULTI_65538 }, (d, v) => {
    assert.equal(d.sequence, v.sequence);
    assert.equal(d.roomName, v.roomName);
  });
  run('ChatEnterRoomById', { sequence: 1, roomId: UINT32_MAX, roomName: LONG_STR_65535 }, (d, v) => {
    assert.equal(d.roomId, v.roomId);
    assert.equal(d.roomName, v.roomName);
  });
  run('ChatSendToRoom', { message: UNICODE_SAMPLE, outOfBand: '', roomId: UINT32_MAX, sequence: 42 }, (d, v) => {
    assert.equal(d.message, v.message);
    assert.equal(d.roomId, v.roomId);
    assert.equal(d.sequence, v.sequence);
  });
  run('ChatQueryRoom', { sequence: 7, roomName: LONG_STR_65534 }, (d, v) => {
    assert.equal(d.roomName, v.roomName);
  });
  run('ChatRequestRoomList', undefined, (d) => assert.equal(d.type, 'ChatRequestRoomList'));
  run('ChatAddModeratorToRoom', { avatarId: g.avatar(), roomName: g.str(12), sequenceId: UINT32_MAX }, (d, v) => {
    assert.deepEqual(d.avatarId, v.avatarId);
    assert.equal(d.sequenceId, v.sequenceId);
  });
  run('ChatRemoveModeratorFromRoom', { avatarId: g.avatar(), roomName: g.str(12), sequenceId: 0 }, (d, v) => {
    assert.deepEqual(d.avatarId, v.avatarId);
    assert.equal(d.sequenceId, v.sequenceId);
  });
  run('ChatKickAvatarFromRoom', { avatarId: g.avatar(), roomName: g.str(12) }, (d, v) => {
    assert.deepEqual(d.avatarId, v.avatarId);
    assert.equal(d.roomName, v.roomName);
  });
  run('ChatBanAvatarFromRoom', { avatarId: g.avatar(), roomName: g.str(12), sequence: UINT32_MAX }, (d, v) => {
    assert.deepEqual(d.avatarId, v.avatarId);
    assert.equal(d.sequence, v.sequence);
  });
  run('ChatUnbanAvatarFromRoom', { avatarId: g.avatar(), roomName: g.str(12), sequence: 1 }, (d, v) => {
    assert.deepEqual(d.avatarId, v.avatarId);
    assert.equal(d.sequence, v.sequence);
  });

  assertModulePairsCovered('chat-room-messages.js', chatRoom, covered);
});

// --- 6. chat-social-messages.js (8/8) & chat-voice-messages.js (2/2) ---
test('chat-social-messages.js (8/8) & chat-voice-messages.js (2/2)', () => {
  const g = makeGen(0xf5489006);
  const coveredSocial = new Set();
  const sRun = (name, value, check) => {
    coveredSocial.add(`encode${name}`);
    assertRoundTrip(chatSocial[`encode${name}`], chatSocial[`parse${name}`], value, name, check);
  };
  sRun('ChatInviteAvatarToRoom', { avatarId: g.avatar(), roomName: g.str(12) }, (d, v) => assert.deepEqual(d.avatarId, v.avatarId));
  sRun('ChatInviteGroupMembersToRoom', { invitorNetworkId: INT64_MIN.toString(), groupLeaderId: g.avatar(), roomName: g.str(12), invitedMembers: [INT64_MIN.toString(), INT64_MAX.toString()] }, (d, v) => {
    assert.equal(d.invitorNetworkId, v.invitorNetworkId);
    assert.deepEqual(d.groupLeaderId, v.groupLeaderId);
    assert.deepEqual(d.invitedMembers, v.invitedMembers);
  });
  sRun('ChatInviteGroupToRoom', { avatarId: g.avatar(), roomName: g.str(12) }, (d, v) => assert.deepEqual(d.avatarId, v.avatarId));
  sRun('ChatPutAvatarInRoom', { avatarName: g.str(10), roomName: LONG_STR_65536, forceCreate: true, createPrivate: false }, (d, v) => {
    assert.equal(d.roomName, v.roomName);
    assert.equal(d.forceCreate, true);
  });
  sRun('ChatRemoveAvatarFromRoom', { avatarId: g.avatar(), roomName: g.str(12) }, (d, v) => assert.deepEqual(d.avatarId, v.avatarId));
  sRun('ChatChangeFriendStatus', { characterName: g.avatar(), friendName: g.avatar(), sequence: UINT32_MAX, add: true }, (d, v) => {
    assert.equal(d.sequence, v.sequence);
    assert.equal(d.add, true);
  });
  sRun('ChatChangeIgnoreStatus', { characterName: g.avatar(), friendName: g.avatar(), sequence: 0, ignore: false }, (d, v) => {
    assert.equal(d.ignore, false);
  });
  sRun('ChatRequestLog', { player: g.str(12), sequence: UINT32_MAX }, (d, v) => {
    assert.equal(d.player, v.player);
    assert.equal(d.sequence, v.sequence);
  });
  assertModulePairsCovered('chat-social-messages.js', chatSocial, coveredSocial);

  const coveredVoice = new Set(['encodeVoiceChatInvite', 'encodeVoiceChatKick']);
  assertRoundTrip(
    chatVoice.encodeVoiceChatInvite,
    chatVoice.parseVoiceChatInvite,
    { requester: INT64_MIN.toString(), channelName: LONG_STR_65536, inviteeId: INT64_MAX.toString(), inviteeName: g.str(10), channelUri: g.str(16) },
    'VoiceChatInvite',
    (d, v) => {
      assert.equal(d.requester, v.requester);
      assert.equal(d.inviteeId, v.inviteeId);
      assert.equal(d.channelName, v.channelName);
    },
  );
  assertRoundTrip(
    chatVoice.encodeVoiceChatKick,
    chatVoice.parseVoiceChatKick,
    { requester: INT64_MAX.toString(), channelName: g.str(12), kickeeId: INT64_MIN.toString(), kickeeName: g.str(10) },
    'VoiceChatKick',
    (d, v) => {
      assert.equal(d.requester, v.requester);
      assert.equal(d.kickeeId, v.kickeeId);
    },
  );
  for (const bad of SLOPPY_IDS) {
    assertLoginErr(
      () => chatVoice.encodeVoiceChatInvite({ requester: bad, channelName: 'c', inviteeId: '1' }),
      'invalid',
      `VoiceChatInvite sloppy requester=${String(bad)}`,
    );
  }
  assertModulePairsCovered('chat-voice-messages.js', chatVoice, coveredVoice);
});

// --- 7. client-misc-messages.js (7/7) & client-request-messages.js (15/15) ---
test('client-misc-messages.js (7/7) & client-request-messages.js (15/15)', () => {
  const g = makeGen(0xf5489007);
  const cMisc = new Set();
  const mRun = (name, value, check) => {
    cMisc.add(`encode${name}`);
    assertRoundTrip(clientMisc[`encode${name}`], clientMisc[`parse${name}`], value, name, check);
  };
  mRun('HeartBeat', undefined, (d) => assert.equal(d.type, 'HeartBeat'));
  mRun('ExpertiseRequestMessage', { addExpertisesList: ['a', 'b'], clearAllExpertisesFirst: true }, (d, v) => {
    assert.deepEqual(d.addExpertisesList, v.addExpertisesList);
    assert.equal(d.clearAllExpertisesFirst, true);
  });
  mRun('StomachRequestMessage', undefined, (d) => assert.equal(d.type, 'StomachRequestMessage'));
  mRun('RequestCategoriesMessage', { language: 'en' }, (d, v) => assert.equal(d.language, v.language));
  mRun('SearchKnowledgeBaseMessage', { searchString: UNICODE_SAMPLE, language: 'en' }, (d, v) => assert.equal(d.searchString, v.searchString));
  mRun('GetArticleMessage', { id: '42', language: 'en' }, (d, v) => assert.equal(d.id, v.id));
  mRun('VerifyPlayerNameMessage', { playerName: UNICODE_SAMPLE, sourceNetworkId: INT64_MAX.toString() }, (d, v) => {
    assert.equal(d.playerName, v.playerName);
    assert.equal(d.sourceNetworkId, v.sourceNetworkId);
  });
  assertModulePairsCovered('client-misc-messages.js', clientMisc, cMisc);

  const cReq = new Set();
  const rRun = (name, value, check) => {
    cReq.add(`encode${name}`);
    assertRoundTrip(clientReq[`encode${name}`], clientReq[`parse${name}`], value, name, check);
  };
  rRun('AuctionQueryHeadersMessage', {
    locationSearchType: 0, requestId: INT32_MAX, searchType: 0, itemType: 1, itemTypeExactMatch: true,
    itemTemplateId: 2, textFilterAll: UNICODE_SAMPLE, textFilterAny: '', priceFilterMin: 0, priceFilterMax: INT32_MAX,
    priceFilterIncludesFee: true, advancedSearch: [], advancedSearchMatchAllAny: 0, container: INT64_MAX.toString(),
    myVendorsOnly: false, queryOffset: 0,
  }, (d, v) => {
    assert.equal(d.requestId, v.requestId);
    assert.equal(d.container, v.container);
    assert.equal(d.textFilterAll, v.textFilterAll);
  });
  rRun('AuctionQueryMessage', { containerId: INT64_MIN.toString(), requestId: 5, itemType: 1 }, (d, v) => assert.equal(d.containerId, v.containerId));
  rRun('BidAuctionMessage', { itemId: g.idStr(), bid: INT32_MAX, maxProxyBid: INT32_MAX }, (d, v) => assert.equal(d.bid, v.bid));
  rRun('AcceptAuctionMessage', { itemId: g.idStr() }, (d, v) => assert.equal(d.itemId, v.itemId));
  rRun('CancelLiveAuctionMessage', { itemId: g.idStr() }, (d, v) => assert.equal(d.itemId, v.itemId));
  rRun('CreateAuctionMessage', { itemId: g.idStr(), itemLocalizedName: UNICODE_SAMPLE, containerId: g.idStr(), minimumBid: 100, auctionLength: 3600, userDescription: LONG_STR_65536, premium: true }, (d, v) => {
    assert.equal(d.userDescription, v.userDescription);
    assert.equal(d.itemLocalizedName, v.itemLocalizedName);
  });
  rRun('GetAuctionDetails', { itemId: g.idStr() }, (d, v) => assert.equal(d.itemId, v.itemId));
  rRun('RetrieveAuctionItemMessage', { itemId: g.idStr(), containerId: g.idStr() }, (d, v) => assert.equal(d.containerId, v.containerId));
  rRun('AddMapLocationMessage', { planetName: 'tatooine', locationId: g.idStr(), locationName: UNICODE_SAMPLE, locationX: g.f32(), locationY: g.f32(), category: 1, subCategory: 2 }, (d, v) => {
    assert.equal(d.locationName, v.locationName);
    assert.equal(d.locationId, v.locationId);
  });
  for (const bad of [...NON_FINITE_FLOATS, ...OVERFLOW_F32]) {
    assertLoginErr(() => clientReq.encodeAddMapLocationMessage({ planetName: 't', locationId: '1', locationName: 'l', locationX: bad, locationY: 0, category: 0, subCategory: 0 }), 'invalid', `AddMapLocation(${bad})`);
  }
  rRun('GetMapLocationsMessage', { planetName: 'naboo', cacheVersionStatic: INT32_MAX, cacheVersionDynamic: 0, cacheVersionPersist: 1 }, (d, v) => assert.equal(d.cacheVersionStatic, v.cacheVersionStatic));
  rRun('PlanetTravelPointListRequest', { networkId: g.idStr(), planetName: 'corellia' }, (d, v) => assert.equal(d.networkId, v.networkId));
  rRun('CancelTicketMessage', { ticketId: UINT32_MAX, comment: g.str(16), stationId: UINT32_MAX }, (d, v) => assert.equal(d.ticketId, v.ticketId));
  rRun('ConsentResponseMessage', { networkId: g.idStr(), id: INT32_MIN, response: true }, (d, v) => assert.equal(d.id, v.id));
  rRun('DeleteCharacterMessage', { clusterId: UINT32_MAX, characterId: INT64_MAX.toString() }, (d, v) => assert.equal(d.characterId, v.characterId));
  rRun('ClientCreateCharacter', {
    appearanceData: 'a', characterName: UNICODE_SAMPLE, templateName: 't', startingLocation: 'mos',
    hairTemplateName: 'h', hairAppearanceData: 'ha', profession: 'p', jedi: false, scaleFactor: 1.0,
    biography: UNICODE_SAMPLE, useNewbieTutorial: true, skillTemplate: 'st', workingSkill: 'ws',
  }, (d, v) => {
    assert.equal(d.characterName, v.characterName);
    assert.equal(d.biography, v.biography);
  });
  assertModulePairsCovered('client-request-messages.js', clientReq, cReq);
});

// --- 8. controller-messages.js (26/26) ---
test('controller-messages.js: all 26 encode/decode pairs + f32 overflow & sloppy ID rejection', () => {
  const g = makeGen(0xf5489008);
  const covered = new Set();
  const cRun = (name, value, check) => {
    covered.add(`encode${name}`);
    assertRoundTrip(ctrl[`encode${name}`], ctrl[`decode${name}`], value, name, check, { allowTrailing: true });
  };
  const sid = () => ({ table: 't', tableIndex: 1, text: 'x' });
  const tr = () => ({ quaternion: g.quat(), position: g.vec3() });

  // Regression tests for fixed checkFloat / checkId.
  for (const bad of [...NON_FINITE_FLOATS, ...OVERFLOW_F32]) {
    assertLoginErr(() => ctrl.encodeDataTransform({ syncStamp: 1, sequenceNumber: 1, transform: { quaternion: { x: 0, y: 0, z: 0, w: bad }, position: { x: 0, y: 0, z: 0 } }, speed: 0, lookAtYaw: 0, useLookAtYaw: false }), 'invalidMessage', `DataTransform f32(${bad})`);
  }
  for (const bad of SLOPPY_IDS) {
    assertLoginErr(() => ctrl.encodeSitOnObject({ chairCellId: bad, chairPosition: { x: 0, y: 0, z: 0 } }), 'invalidMessage', `SitOnObject sloppy id=${String(bad)}`);
  }

  cRun('DataTransform', { syncStamp: UINT32_MAX, sequenceNumber: INT32_MIN, transform: tr(), speed: g.f32(), lookAtYaw: g.f32(), useLookAtYaw: true }, (d, v) => assert.equal(d.syncStamp, v.syncStamp));
  cRun('DataTransformWithParent', { syncStamp: 0, sequenceNumber: INT32_MAX, parent: INT64_MAX.toString(), transform: tr(), speed: g.f32(), lookAtYaw: g.f32(), useLookAtYaw: false }, (d, v) => assert.equal(d.parent, v.parent));
  cRun('ResourceEmptyHopper', { playerId: INT64_MIN.toString(), harvesterId: g.idStr(), resourceId: g.idStr(), amount: INT32_MAX, discard: true, sequenceId: 255 }, (d, v) => assert.equal(d.amount, v.amount));
  cRun('SpatialChat', { sourceId: g.idStr(), targetId: g.idStr(), text: UNICODE_SAMPLE, flags: UINT32_MAX, volume: UINT16_MAX, chatType: 1, moodType: 2, language: 255, outOfBand: '', sourceName: g.str(8) }, (d, v) => assert.equal(d.text, v.text));
  cRun('MissionListRequest', { flags: 255, sequenceId: 1, terminalId: g.idStr() }, (d, v) => assert.equal(d.terminalId, v.terminalId));
  cRun('MissionDetailsRequest', { missionData: g.idStr(), terminalId: g.idStr(), sequenceId: 2 }, (d, v) => assert.equal(d.missionData, v.missionData));
  cRun('SecureTrade', { tradeMessageId: 0, initiator: g.idStr(), recipient: g.idStr() }, (d, v) => assert.equal(d.tradeMessageId, v.tradeMessageId));
  cRun('CommandQueueEnqueue', { sequenceId: UINT32_MAX, commandHash: UINT32_MAX, targetId: g.idStr(), params: UNICODE_SAMPLE }, (d, v) => assert.equal(d.params, v.params));
  cRun('CommandQueueRemove', { sequenceId: 1, waitTime: g.f32(), status: INT32_MAX, statusDetail: INT32_MIN }, (d, v) => assert.equal(d.statusDetail, v.statusDetail));
  cRun('Social', { flags: 255, animationOk: true, textOk: false, sourceId: g.idStr(), targetId: g.idStr(), socialType: UINT32_MAX }, (d, v) => assert.equal(d.socialType, v.socialType));
  cRun('Posture', { posture: 0, isClientImmediate: true }, (d, v) => assert.equal(d.isClientImmediate, true));
  cRun('CombatSpam', {
    spamMessage: '', dataType: 0, weapon: g.idStr(), attacker: g.idStr(), attackerPosition: g.vec3(),
    defender: g.idStr(), defenderPosition: g.vec3(), weaponName: sid(), attackName: sid(),
    success: true, armor: 1, rawDamage: 2, damageType: 3, elementalDamage: 4, elementalDamageType: 5,
    bleedDamage: 6, critDamage: 7, blockedDamage: 8, finalDamage: 9, hitLocation: 1,
    crushing: false, strikethrough: false, strikethroughAmount: 0, evadeResult: false, evadeAmount: 0,
    blockResult: false, block: 0, dodge: false, parry: false, critical: true, glancing: false, proc: false, spamType: 0,
  }, (d, v) => assert.equal(d.finalDamage, v.finalDamage));
  cRun('SitOnObject', { chairCellId: INT64_MAX.toString(), chairPosition: g.vec3() }, (d, v) => assert.equal(d.chairCellId, v.chairCellId));
  cRun('TeleportAck', { sequenceId: INT32_MIN }, (d, v) => assert.equal(d.sequenceId, v.sequenceId));
  cRun('ObjectMenuRequest', { targetId: g.idStr(), requestorId: g.idStr(), sequence: 3, entries: [{ id: 1, parent: 0, menuItemType: 1, flags: 0, label: UNICODE_SAMPLE }] }, (d, v) => assert.equal(d.entries[0].label, v.entries[0].label));
  cRun('ShowFlyText', { emitterId: g.idStr(), outputTextId: sid(), outputTextOOB: '', scale: g.f32(), r: 1, g: 2, b: 3, flags: 4 }, (d, v) => assert.equal(d.emitterId, v.emitterId));
  cRun('BuffBuilderChange', { bufferId: g.idStr(), recipientId: g.idStr(), startingTime: 10, bufferRequiredCredits: 100, accepted: true, origin: 0, components: [{ name: 'c', count: 1, expertiseModifier: 2 }] }, (d, v) => assert.equal(d.components[0].name, 'c'));
  cRun('BuffBuilderStart', { bufferId: g.idStr(), recipientId: g.idStr() }, (d, v) => assert.equal(d.recipientId, v.recipientId));
  cRun('QuestTaskCounterData', { questName: 'q', taskId: 1, sourceName: UNICODE_SAMPLE, counter: 2, counterMax: 10 }, (d, v) => assert.equal(d.counterMax, 10));
  cRun('PushCreature', { attacker: g.idStr(), defender: g.idStr(), attackerPos: g.vec3(), defenderPos: g.vec3(), distance: g.f32() }, (d, v) => assert.equal(d.attacker, v.attacker));
  cRun('QuestTaskTimerData', { questName: 'q', taskId: 1, sourceName: UNICODE_SAMPLE, timerLength: 30 }, (d, v) => assert.equal(d.timerLength, 30));
  cRun('CommandTimer', { flags: 0, sequenceId: 1, commandNameCrc: UINT32_MAX, cooldownGroup: 1, cooldownGroup2: 2, times: {} }, (d, v) => assert.equal(d.commandNameCrc, v.commandNameCrc));
  cRun('ShowCombatText', { defenderId: g.idStr(), attackerId: g.idStr(), outputTextId: sid(), outputTextOOB: '', scale: 1.5, r: 255, g: 0, b: 128, flags: 1 }, (d, v) => assert.equal(d.r, 255));
  cRun('QuestTaskLocationData', { questName: 'q', taskId: 1, location: { coordinates: g.vec3(), cell: g.idStr(), sceneIdCrc: UINT32_MAX } }, (d, v) => assert.equal(d.location.sceneIdCrc, UINT32_MAX));

  covered.add('encodeControllerPayload');
  const pEnc = ctrl.encodeControllerPayload(ctrl.CM_CODES.CM_teleportAck, { sequenceId: 99 });
  assert.equal(ctrl.parseControllerPayload(ctrl.CM_CODES.CM_teleportAck, makeOffsetView(pEnc, 5)).payload.sequenceId, 99);

  covered.add('encodeObjControllerMessage');
  const envEnc = ctrl.encodeObjControllerMessage({ code: ctrl.CM_CODES.CM_teleportAck, target: INT64_MAX.toString(), value: 1.25, payload: { sequenceId: -42 } });
  const envDec = ctrl.parseObjControllerMessage(makeOffsetView(envEnc, 13));
  assert.equal(envDec.target, INT64_MAX.toString());
  assert.equal(envDec.payload.sequenceId, -42);

  assertModulePairsCovered('controller-messages.js', ctrl, covered);
});

// --- 9. controller-wave2..7 (150/150) ---
test('controller-wave2..7: float32 overflow fixes & exhaustive export/pair coverage', () => {
  const g = makeGen(0xf5489009);
  for (const bad of [...NON_FINITE_FLOATS, ...OVERFLOW_F32]) {
    assertLoginErr(() => ctrl2.encodeShipHit({ up_w: { x: bad, y: 0, z: 0 }, hitLocation_o: { x: 0, y: 0, z: 0 }, hitType: 0, integrity: 1, previousIntegrity: 1 }), 'invalid', `wave2 ShipHit(${bad})`);
    assertLoginErr(() => ctrl3.encodeUpdateShipOnCollision({ deltaToMove: { x: bad, y: 0, z: 0 }, newVelocity: { x: 0, y: 0, z: 0 }, clampedStrengthOfImpact: 0 }), 'invalid', `wave3 Collision(${bad})`);
    assertLoginErr(() => ctrl4.encodeModData({ modCrc: 1, value: bad }), 'invalid', `wave4 ModData(${bad})`);
    assertLoginErr(() => ctrl6.encodeSetMentalState({ mentalState: 0, value: bad }), 'invalid', `wave6 MentalState(${bad})`);
    assertLoginErr(() => ctrl7.encodeSetMentalStateDecay({ mentalState: 0, decay: bad }), 'invalid', `wave7 MentalStateDecay(${bad})`);
  }

  // Verify wave2..7 encode*/parse* round-trips for representative + boundary codecs and confirm 100% pair existence.
  const tok = () => ({ objectName: UNICODE_SAMPLE, objectStringId: { table: 't', index: 1, name: 'n' }, targetTemplateName: 'tpl', location: g.vec3(), planetName: 'tatooine' });
  const sid2 = () => ({ table: 't', index: 1, name: 'n' });
  const draftSlot = () => ({ name: sid2(), optional: false, options: [{ name: sid2(), ingredient: 'i', type: 0, amountNeeded: 1 }], hardpoint: '' });

  // Wave 2 (22/22)
  const w2c = new Set();
  const w2 = (n, v) => { w2c.add(`encode${n}`); assertRoundTrip(ctrl2[`encode${n}`], ctrl2[`parse${n}`], v, `w2:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  w2('StartNpcConversation', { npcId: g.idStr(), starter: 1, conversationName: 'c', appearanceOverrideTemplateCrc: UINT32_MAX });
  w2('StopNpcConversation', { npcId: g.idStr(), finalMessageId: sid2(), finalMessageProse: UNICODE_SAMPLE, finalResponse: 'ok' });
  w2('NpcConversationMessage', { message: UNICODE_SAMPLE });
  w2('NpcConversationResponses', { responses: ['a', UNICODE_SAMPLE] });
  w2('MissionListResponse', { sequenceId: 1, bountyTerminal: true, entries: [] });
  w2('MissionDetailsResponse', { sequenceId: 1, missionType: 'd', idMissionData: g.idStr(), tokenOwner: tok(), tokenTarget: tok(), tokenStart: tok(), tokenEnd: tok(), targetCount: 1, reward: 2, bond: 3, timeExpiration: 4, timeLimit: 5, profession: 'p', rankMinimum: 0, successRateMinimum: 0, friendsList: false, tokenPlayerAssociation: tok(), factionName: 'f', factionDeclared: false });
  w2('MissionCreateRequest', { sequenceId: 1, missionType: 0, idAssignee: g.idStr(), idTerminal: g.idStr(), idTarget: g.idStr(), reward: 100 });
  w2('DraftSchematics', { toolId: g.idStr(), stationId: g.idStr(), schematics: [] });
  w2('CraftExperiment', { sequenceId: 1, experiments: [], coreLevel: 1 });
  w2('CraftFillSlot', { ingredient: g.idStr(), slot: 0, option: 0, sequenceId: 1 });
  w2('CraftEmptySlot', { slot: 0, targetContainer: g.idStr(), sequenceId: 1 });
  w2('CraftRequestSession', { stationId: g.idStr(), sequenceId: 1 });
  w2('SecureTrade', { tradeMessageId: 0, initiator: g.idStr(), recipient: g.idStr() });
  w2('ImageDesignChange', { designerId: g.idStr(), recipientId: g.idStr(), terminalId: g.idStr(), newHairSet: false, newHairAsset: '', hairCustomizationData: '', designType: 0, startingTime: 0, designerRequiredCredits: 0, recipientPaidCredits: 0, accepted: false, origin: 0, morphChanges: [], indexChanges: [], holoEmote: '', bodySkillMod: 0, faceSkillMod: 0, markingsSkillMod: 0, hairSkillMod: 0 });
  w2('ImageDesignStart', { designerId: g.idStr(), recipientId: g.idStr(), terminalId: g.idStr(), currentHoloEmote: '' });
  w2('ShipHit', { up_w: g.vec3(), hitLocation_o: g.vec3(), hitType: 1, integrity: 0.5, previousIntegrity: 1 });
  w2('GroupLotteryWindowCloseResults', { containerId: g.idStr(), selectedItems: [] });
  w2('QuestTaskCounter', { questName: 'q', taskId: 0, sourceName: UNICODE_SAMPLE, counter: 1, counterMax: 5 });
  w2('ShowCombatText', { defenderId: g.idStr(), attackerId: g.idStr(), outputTextId: sid2(), outputTextOOB: '', scale: 1, r: 1, g: 2, b: 3, flags: 0 });
  w2('CyberneticsOpen', { openType: 0, npcId: g.idStr() });
  w2('CyberneticsChangeRequest', { changeType: 0, cyberneticPiece: g.idStr(), target: g.idStr() });
  w2('SpaceMiningSellResource', { shipId: g.idStr(), spaceStationId: g.idStr(), resourceId: g.idStr(), amount: 5 });
  assertModulePairsCovered('controller-wave2.js', ctrl2, w2c);

  // Wave 3 (22/22)
  const w3c = new Set();
  const w3 = (n, v) => { w3c.add(`encode${n}`); assertRoundTrip(ctrl3[`encode${n}`], ctrl3[`parse${n}`], v, `w3:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  w3('HarvesterActivate', { id: g.idStr() });
  w3('HarvesterDeactivate', { id: g.idStr() });
  w3('HarvesterResourceData', { harvesterId: g.idStr(), resources: [] });
  w3('HarvesterResourceSelect', { firstId: g.idStr(), secondId: g.idStr() });
  w3('HarvesterSurvey', { firstId: g.idStr(), secondId: g.idStr() });
  w3('HarvesterEmptyHopperResponse', { requestId: INT32_MIN, success: true, sequenceId: 1 });
  w3('MissionAcceptRequest', { missionObjectId: g.idStr(), terminalId: g.idStr(), sequenceId: 1 });
  w3('MissionAcceptResponse', { missionObjectId: g.idStr(), success: false, sequenceId: 2 });
  w3('DraftSlots', { toolId: g.idStr(), manfSchemId: g.idStr(), prototypeId: g.idStr(), volume: 1, canManufacture: true, slots: [draftSlot()] });
  w3('CraftIngredients', { ingredients: [] });
  w3('NextCraftingStage', { sequenceId: 1 });
  w3('CreatePrototype', { sequenceId: 1 });
  w3('CreateManfSchematic', { sequenceId: 1 });
  w3('CraftingResult', { requestId: INT32_MAX, response: 0, sequenceId: 1 });
  w3('SelectDraftSchematic', { schematic: INT32_MAX });
  w3('MissionAbort', { id: g.idStr() });
  w3('CraftCustomization', { name: UNICODE_SAMPLE, appearance: INT8_MIN, itemCount: 1, customizations: [] });
  w3('DraftSlotsQueryResponse', { serverCrc: UINT32_MAX, sharedCrc: 0, complexity: 1, volume: 2, canManufacture: false, slots: [] });
  w3('ResourceWeights', { serverCrc: 1, sharedCrc: 2, assemblyWeights: [], resourceMaxWeights: [] });
  w3('UpdateShipOnCollision', { deltaToMove: g.vec3(), newVelocity: g.vec3(), clampedStrengthOfImpact: 0.5 });
  w3('ChangeRoleIconChoice', { roleIconChoice: 1, sequenceId: 1 });
  w3('CreateSaga', { questName: 'q', questDescription: 'd', tasks: [{ taskType: 1, parameters: [UNICODE_SAMPLE] }], rewards: '', recipe: false, recipeOID: g.idStr(), shareAmount: 0 });
  assertModulePairsCovered('controller-wave3.js', ctrl3, w3c);

  // Wave 4 (22/22)
  const w4c = new Set();
  const w4 = (n, v) => { w4c.add(`encode${n}`); assertRoundTrip(ctrl4[`encode${n}`], ctrl4[`parse${n}`], v, `w4:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  w4('CombatAction', { actionId: 1, attacker: { id: g.idStr(), weapon: g.idStr(), endPosture: 0, trailBits: 0, clientEffectId: 0, actionNameCrc: 0, useLocation: false, targetLocation: g.vec3(), targetCell: '0' }, defenders: [] });
  w4('CombatDamage', { actionId: 1, defenderId: g.idStr(), attributes: [] });
  w4('OpponentInfo', { opponentId: g.idStr(), health: 100, action: 100, mind: 100 });
  w4('MissionRemoveRequest', { missionObjectId: g.idStr(), terminalId: g.idStr(), sequenceId: 1 });
  w4('MissionRemoveResponse', { missionObjectId: g.idStr(), success: true, sequenceId: 1 });
  w4('MissionCreateResponse', { missionObjectId: g.idStr(), success: true, sequenceId: 1 });
  w4('NextStageReady', { requestId: INT32_MIN, success: true, sequenceId: 1 });
  w4('ExperimentResult', { requestId: INT32_MIN, response: 0, sequenceId: 1 });
  w4('NextCraftingStageResult', { requestId: INT32_MAX, response: 0, sequenceId: 2 });
  w4('ModData', { modCrc: UINT32_MAX, value: g.f32() });
  w4('CancelMod', { value: UINT32_MAX });
  w4('SetCurrentQuest', { value: UINT32_MAX });
  w4('IncubatorCommit', { committed: true, terminalId: g.idStr(), slot1Id: '0', slot2Id: '0', slot3Id: '0', slot4Id: '0', initialPointsSurvival: 0, initialPointsBeastialResilience: 0, initialPointsCunning: 0, initialPointsIntelligence: 0, initialPointsAggression: 0, initialPointsHuntersInstinct: 0, totalPointsSurvival: 0, totalPointsBeastialResilience: 0, totalPointsCunning: 0, totalPointsIntelligence: 0, totalPointsAggression: 0, totalPointsHuntersInstinct: 0, temperatureGauge: 0, nutrientGauge: 0, newCreatureColorIndex: 0 });
  w4('ShipDamageMessage', { attackerNetworkId: g.idStr(), attackerPosition: g.vec3(), damageTotal: 1.5 });
  w4('LightningHitShip', { lightningId: UINT16_MAX, side: 0, damage: 2.5 });
  w4('EnvironmentHitShip', { nebulaId: INT32_MAX, side: 0, damage: 2.5 });
  w4('UiPlayEffect', { id: g.idStr(), text: 'fx' });
  w4('GroupLaunchInviteResponse', { memberId: g.idStr(), accepted: true });
  w4('SlowDownEffect', { targetId: g.idStr(), coneLength: 10, coneAngle: 0.5, slopeAngle: 0.1, expireTime: 100 });
  w4('ShipStopFiring', { weaponIndex: 0 });
  w4('SpaceMiningSaleOpen', { id: g.idStr(), text: 's' });
  w4('StaticLootItemData', { items: [] });
  assertModulePairsCovered('controller-wave4.js', ctrl4, w4c);

  // Wave 5 (24/24)
  const w5c = new Set();
  const w5 = (n, v) => { w5c.add(`encode${n}`); assertRoundTrip(ctrl5[`encode${n}`], ctrl5[`parse${n}`], v, `w5:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  for (const n of ['HarvesterListen', 'HarvesterStopListening', 'HarvesterGetResourceData', 'GetWaypointForObject', 'ClientLookAtTarget', 'SpaceTerminalRequest', 'AskGroupMemberToLaunchIntoSpace', 'GroupOpenLotteryWindow', 'GroupCloseLotteryWindow', 'GroupLotteryWindowHeartbeat']) {
    w5(n, { id: g.idStr() });
  }
  for (const n of ['AnimationAction', 'SetCurrentWorkingSkill', 'SetProfessionTemplate']) w5(n, { text: UNICODE_SAMPLE });
  for (const n of ['CancelCraftingSession', 'RestartCraftingSession']) w5(n, { sequenceId: 1 });
  for (const n of ['MusicFlourish', 'ClientLookAtTargetComponent']) w5(n, { value: INT32_MIN });
  w5('CraftingSessionEnded', { value: true });
  w5('BiographyRetrieved', { characterId: g.idStr(), biography: UNICODE_SAMPLE });
  w5('IncubatorStart', { sessionNumber: 1, playerId: g.idStr(), terminalId: g.idStr(), powerGauge: 0, initialPointsSurvival: 0, initialPointsBeastialResilience: 0, initialPointsCunning: 0, initialPointsIntelligence: 0, initialPointsAggression: 0, initialPointsHuntersInstinct: 0, temperatureGauge: 0, nutrientGauge: 0, initialCreatureColorIndex: 0, creatureTemplateName: 'c', slot1Id: '0', slot2Id: '0', slot3Id: '0', slot4Id: '0', remainingSessions: 1, isCreatureTemplateChoice: false, totalPointsAllocated: 0 });
  w5('SpaceTerminalResponse', { terminals: [] });
  w5('DroidCommandProgramming', { commands: ['cmd'], chipsToAdd: [g.idStr()], chipsToRemove: [], droidControlDevice: g.idStr() });
  w5('RelayGroupLaunchAnswer', { memberId: g.idStr(), accepted: false });
  w5('OpenCustomizationWindow', { targetId: g.idStr(), paletteName: 'pal' });
  assertModulePairsCovered('controller-wave5.js', ctrl5, w5c);

  // Wave 6 (24/24)
  const w6c = new Set();
  const w6 = (n, v) => { w6c.add(`encode${n}`); assertRoundTrip(ctrl6[`encode${n}`], ctrl6[`parse${n}`], v, `w6:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  w6('TransferObjectToCell', { cellId: g.idStr(), rotation: g.quat(), position: g.vec3() });
  for (const n of ['AttachScript', 'DetachScript']) w6(n, { text: 'script' });
  for (const n of ['SetAttribute', 'SetMaxAttribute']) w6(n, { attribute: 0, value: INT32_MAX });
  for (const n of ['SetMentalState', 'SetMaxMentalState']) w6(n, { mentalState: 0, value: 0.5 });
  w6('SetMentalStateToward', { targetId: g.idStr(), mentalState: 0, value: 0.5 });
  for (const n of ['SetCover', 'SetMaxHitPoints', 'SetCombatAttitude', 'RatingFinished']) w6(n, { value: INT32_MAX });
  w6('SetLocomotion', { locomotion: INT8_MIN });
  for (const n of ['SetAutoAttack', 'SetInvulnerable']) w6(n, { value: true });
  w6('AddPlayerToSpawnQueue', { playerId: g.idStr(), spawnTime: UINT32_MAX });
  for (const n of ['RemovePlayerFromSpawnQueue', 'AddIgnoreIntersect', 'RemoveIgnoreIntersect', 'InviteGroupToLaunchSpace']) w6(n, { id: g.idStr() });
  for (const n of ['AboutToHyperspace', 'HyperspaceOrientAndLock']) w6(n, { sceneName: 'space', position: g.vec3() });
  w6('ShowLootBox', { items: [] });
  w6('OpenRatingWindow', { title: UNICODE_SAMPLE, description: UNICODE_SAMPLE });
  assertModulePairsCovered('controller-wave6.js', ctrl6, w6c);

  // Wave 7 (36/36)
  const w7c = new Set();
  const w7 = (n, v) => { w7c.add(`encode${n}`); assertRoundTrip(ctrl7[`encode${n}`], ctrl7[`parse${n}`], v, `w7:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  for (const n of ['NpcConversationSelect', 'Disconnect', 'EmergencyDismountForRider', 'DetachRiderForMount', 'ObjectMenuDirty', 'AttributesDirty', 'PlayerTransitioningOut', 'PlayerTransitioningIn', 'LockPlayerShipInput', 'UnlockPlayerShipInput', 'RemoveSlowDownEffect', 'Jump']) {
    w7(n, undefined);
  }
  for (const n of ['GetTokenForObject', 'CombatAimToClient', 'SetOwnerId', 'ClientIntendedTarget', 'AbandonPlayerQuest', 'OpenRecipe']) {
    w7(n, { id: g.idStr() });
  }
  w7('SetMentalStateTowardClampBehavior', { targetId: g.idStr(), mentalState: 0, value: 0.5, behavior: 0 });
  w7('SetMentalStateDecay', { mentalState: 0, decay: 0.25 });
  const mkPart = () => ({ id: g.idStr(), stringId: sid2(), str: UNICODE_SAMPLE });
  w7('ForwardNpcConversationMessage', { stringId: sid2(), prosePackage: { stringId: sid2(), actor: mkPart(), target: mkPart(), other: mkPart(), digitInteger: INT32_MIN, digitFloat: g.f32(), complexGrammar: true }, text: UNICODE_SAMPLE });
  w7('CharacterMatchRetrieved', { matchingCharacterData: [], matchingCharacterBiography: [], matchingCharacterGroup: [], hasMoreMatches: false });
  w7('StartingLocations', { locations: [] });
  w7('StartingLocationSelectionResult', { locationName: 'mos_eisley', accepted: true });
  w7('ImageDesignerCancel', { designerId: g.idStr(), recipientId: g.idStr(), terminalId: g.idStr(), newHairSet: false, newHairAsset: '', hairCustomizationData: '', designType: 0, startingTime: 0, designerRequiredCredits: 0, recipientPaidCredits: 0, accepted: false, origin: 0, morphChanges: [], indexChanges: [], holoEmote: '', bodySkillMod: 0, faceSkillMod: 0, markingsSkillMod: 0, hairSkillMod: 0 });
  w7('IncubatorCancel', { committed: false, terminalId: g.idStr(), slot1Id: '0', slot2Id: '0', slot3Id: '0', slot4Id: '0', initialPointsSurvival: 0, initialPointsBeastialResilience: 0, initialPointsCunning: 0, initialPointsIntelligence: 0, initialPointsAggression: 0, initialPointsHuntersInstinct: 0, totalPointsSurvival: 0, totalPointsBeastialResilience: 0, totalPointsCunning: 0, totalPointsIntelligence: 0, totalPointsAggression: 0, totalPointsHuntersInstinct: 0, temperatureGauge: 0, nutrientGauge: 0, newCreatureColorIndex: 0 });
  for (const n of ['FormDataForEdit', 'CommPlayer']) w7(n, { id: g.idStr(), text: UNICODE_SAMPLE });
  w7('ServerAsteroidDebugData', { spheres: [] });
  for (const n of ['RequestActivateQuest', 'RequestCompleteQuest', 'ForceActivateQuest']) w7(n, { value: INT32_MAX });
  w7('CustomizeFinished', { targetId: g.idStr(), paletteName: 'pal' });
  for (const n of ['ClientMinigameOpen', 'ClientMinigameClose', 'ClientMinigameResult']) w7(n, { entries: [{ name: 'k', type: 'signed int', value: INT32_MIN }] });
  assertModulePairsCovered('controller-wave7.js', ctrl7, w7c);
});

// --- 10. Remaining 10 wire modules (102/102) ---
test('core-world, crafting-buff, environment, group-quest, hud, login-central, login-session, mail-misc, trade, tutorial-holocron (102/102)', () => {
  const g = makeGen(0xf5489010);

  // core-world-messages.js (17/17)
  const cwCov = new Set();
  const cw = (n, v) => { cwCov.add(`encode${n}`); assertRoundTrip(coreWorld[`encode${n}`], coreWorld[`parse${n}`], v, `cw:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  cw('SuiCreatePageMessage', { pageId: 1, scriptName: 's', pageName: 'p', commands: [], associatedObjectId: g.idStr(), maxRangeFromObject: 0 });
  cw('SuiUpdatePageMessage', { pageId: 1, scriptName: 's', pageName: 'p', commands: [], associatedObjectId: g.idStr(), maxRangeFromObject: 0 });
  cw('SuiForceClosePage', { clientPageId: 1 });
  cw('SuiEventNotification', { pageId: 1, subscribedEventIndex: 0, subscribedProperties: [UNICODE_SAMPLE], baselineCommandCount: 0 });
  cw('ObjectMenuSelectMessage', { playerId: g.idStr(), selectedItemId: 1 });
  cw('EnterStructurePlacementModeMessage', { deedNetworkId: g.idStr(), structureSharedObjectTemplateName: 'tpl' });
  cw('AttributeListMessage', { networkId: g.idStr(), staticItemName: '', data: [], revision: 0 });
  cw('ClientPermissionsMessage', { canLogin: true, canCreateRegularCharacter: true, canCreateJediCharacter: false, canSkipTutorial: true, isAdmin: false });
  cw('CmdStartScene', { disableWorldSnapshot: false, objectId: g.idStr(), sceneName: 'tatooine', startPosition: g.vec3(), startYaw: 0, templateName: 'tpl', timeSeconds: '1', serverEpoch: 1 });
  cw('CmdSceneReady', undefined);
  cw('SceneEndBaselines', g.idStr());
  cw('SceneCreateObjectByName', { networkId: g.idStr(), transform: { rotation: g.quat(), position: g.vec3() }, templateName: 'tpl', hyperspace: false });
  cw('SceneCreateObjectByCrc', { networkId: g.idStr(), transform: { rotation: g.quat(), position: g.vec3() }, templateCrc: UINT32_MAX, hyperspace: true });
  cw('SceneDestroyObject', { networkId: g.idStr(), hyperspace: false });
  cw('UpdateContainmentMessage', { networkId: g.idStr(), containerId: g.idStr(), slotArrangement: -1 });
  cw('LogoutMessage', undefined);
  cw('ErrorMessage', { errorName: 'err', description: UNICODE_SAMPLE, fatal: false });
  assertModulePairsCovered('core-world-messages.js', coreWorld, cwCov);

  // crafting-buff-messages.js (16/16)
  const cbCov = new Set();
  const cb = (n, v) => { cbCov.add(`encode${n}`); assertRoundTrip(craftingBuff[`encode${n}`], craftingBuff[`parse${n}`], v, `cb:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  cb('BuffBuilderStartMessage', { bufferId: g.idStr(), recipientId: g.idStr() });
  cb('BuffBuilderChangeMessage', { bufferId: g.idStr(), recipientId: g.idStr(), components: [] });
  cb('CommoditiesItemTypeListRequest', { version: '1' });
  cb('CommoditiesResourceTypeListRequest', { version: '1' });
  cb('CreateTicketMessage', { characterName: 'c', category: 1, subCategory: 2, details: UNICODE_SAMPLE });
  cb('CancelTicketResponseMessage', { result: 0, ticketId: UINT32_MAX });
  cb('AddMapLocationResponseMessage', { locationId: g.idStr() });
  cb('ConnectPlayerMessage', { stationId: UINT32_MAX });
  cb('ConnectPlayerResponseMessage', { result: 0 });
  cb('ChatDeletePersistentMessage', { messageId: UINT32_MAX });
  cb('ChatDeleteAllPersistentMessages', { sourceNetworkId: g.idStr(), targetNetworkId: g.idStr() });
  cb('ChatAddFriend', { characterName: g.avatar(), sequence: 1 });
  cb('ChatOnAddFriend', { result: 0, sequence: 1 });
  cb('ChatRemoveFriend', { characterName: g.avatar() });
  cb('ChatGetFriendsList', { characterName: g.avatar() });
  cb('ChatGetIgnoreList', { characterName: g.avatar() });
  assertModulePairsCovered('crafting-buff-messages.js', craftingBuff, cbCov);

  // environment-messages.js (3/3)
  const envCov = new Set();
  const ev = (n, v) => { envCov.add(`encode${n}`); assertRoundTrip(env[`encode${n}`], env[`parse${n}`], v, `env:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  ev('ServerTimeMessage', INT64_MAX.toString());
  ev('ServerWeatherMessage', { index: INT32_MIN, windVelocity: g.vec3() });
  ev('ServerNowEpochTime', INT32_MAX);
  assertModulePairsCovered('environment-messages.js', env, envCov);

  // group-quest-messages.js (9/9)
  const gqCov = new Set();
  const gq = (n, v) => { gqCov.add(`encode${n}`); assertRoundTrip(groupQuest[`encode${n}`], groupQuest[`parse${n}`], v, `gq:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  gq('RequestCategoriesMessage', { language: 'en' });
  gq('CreateTicketMessage', { characterName: 'c', category: 1, subCategory: 2, details: UNICODE_SAMPLE });
  gq('CancelTicketMessage', { ticketId: UINT32_MAX, comment: UNICODE_SAMPLE, stationId: 0 });
  gq('AppendCommentMessage', { ticketId: 1, characterName: 'c', comment: UNICODE_SAMPLE, stationId: 0 });
  gq('GetTicketsMessage', { start: 0, count: 20, stationId: 0 });
  gq('GetCommentsMessage', { ticketId: 1 });
  gq('NewTicketActivityMessage', { stationId: UINT32_MAX });
  gq('SearchKnowledgeBaseMessage', { searchString: UNICODE_SAMPLE, language: 'en' });
  gq('GetArticleMessage', { id: '1', language: 'en' });
  assertModulePairsCovered('group-quest-messages.js', groupQuest, gqCov);

  // hud-messages.js (9/9)
  const hudCov = new Set();
  const hu = (n, v) => { hudCov.add(`encode${n}`); assertRoundTrip(hud[`encode${n}`], hud[`parse${n}`], v, `hud:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  hu('UpdatePostureMessage', { posture: 0, target: g.idStr() });
  hu('UpdatePvpStatusMessage', { flags: UINT32_MAX, factionId: UINT32_MAX, target: g.idStr() });
  hu('ClientMfdStatusUpdateMessage', { sceneName: 'tatooine', sourceId: g.idStr(), worldCoordinates: g.vec3() });
  hu('ParametersMessage', { weatherUpdateInterval: INT32_MIN, entertainerCaptchaPercent: 40 });
  hu('ClientNotificationBoxMessage', { sequenceId: 1, player: g.idStr(), contents: UNICODE_SAMPLE, useNotificationIcon: true, iconStyle: 0, timeout: 5, channel: 0, sound: 's' });
  hu('ConGenericMessage', { msg: UNICODE_SAMPLE, msgId: UINT32_MAX });
  hu('ExecuteConsoleCommand', { command: '/say hi' });
  hu('CommPlayerPayload', { senderId: g.idStr(), text: UNICODE_SAMPLE });
  hu('CommandTimerPayload', { flags: 0, sequenceId: 1, commandNameCrc: UINT32_MAX, timers: {} });
  assertModulePairsCovered('hud-messages.js', hud, hudCov);

  // login-central-messages.js (16/16)
  const lcCov = new Set();
  const lc = (n, v) => { lcCov.add(`encode${n}`); assertRoundTrip(loginCentral[`encode${n}`], loginCentral[`parse${n}`], v, `lc:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  lc('LoginClientId', { id: 'u', key: 'k', version: 'v', guid: 'g' });
  lc('LoginEnumCluster', { data: [{ clusterId: 1, clusterName: 'c', timeZone: 0 }], maxCharactersPerAccount: 10 });
  lc('LoginClusterStatus', { data: [{ clusterId: 1, connectionServerAddress: '127.0.0.1', connectionServerPort: 44463, connectionServerPingPort: 44462, populationOnline: 1, populationOnlineStatus: 0, maxCharactersPerAccount: 10, timeZone: 0, status: 2, dontRecommend: false, onlinePlayerLimit: 1000, onlineFreeTrialLimit: 100, isAdmin: false, isSecret: false }] });
  lc('LoginClusterStatusEx', { data: [{ clusterId: 1, branch: 'b', networkVersion: 'nv', version: 1, reserved1: 0, reserved2: 0, reserved3: 0, reserved4: 0 }] });
  lc('EnumerateCharacterId', { data: [{ name: UNICODE_SAMPLE, objectTemplateId: 1, networkId: g.idStr(), clusterId: 1, characterType: 1 }] });
  lc('SelectCharacter', { id: INT64_MAX.toString() });
  lc('ClientIdMsg', { gameBitsToClear: UINT32_MAX, token: new Uint8Array([1, 2, 3]), version: 'v' });
  lc('ClientCreateCharacterSuccess', { networkId: g.idStr() });
  lc('ClientCreateCharacterFailed', { name: UNICODE_SAMPLE, errorMessage: { table: 't', index: 1, text: 'x' } });
  lc('RefreshCharacterList', undefined);
  lc('ClientRandomNameRequest', { creatureTemplate: 'tpl' });
  lc('ClientVerifyAndLockNameRequest', { templateName: 'tpl', characterName: UNICODE_SAMPLE });
  lc('ClientRandomNameResponse', { creatureTemplate: 'tpl', name: UNICODE_SAMPLE, errorMessage: { table: 't', index: 0, text: '' } });
  lc('ClientVerifyAndLockNameResponse', { characterName: UNICODE_SAMPLE, errorMessage: { table: 't', index: 0, text: '' } });
  lc('ErrorMessage', { errorName: 'e', description: UNICODE_SAMPLE, fatal: true });
  lc('ClientInactivityMessage', { inactive: true });
  assertModulePairsCovered('login-central-messages.js', loginCentral, lcCov);

  // login-session-messages.js (3/3)
  const lsCov = new Set();
  const ls = (n, v) => { lsCov.add(`encode${n}`); assertRoundTrip(loginSession[`encode${n}`], loginSession[`parse${n}`], v, `ls:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  ls('LoginClientToken', { token: new Uint8Array([1, 2, 3, 4]), stationId: UINT32_MAX, username: 'user' });
  ls('LoginIncorrectClientId', { serverId: 's', serverApplicationVersion: 'v' });
  ls('SetSessionKey', { sessionKey: 'session-key-boundary-' + UNICODE_SAMPLE });
  assertModulePairsCovered('login-session-messages.js', loginSession, lsCov);

  // mail-misc-messages.js (8/8)
  const mmCov = new Set();
  const mm = (n, v) => { mmCov.add(`encode${n}`); assertRoundTrip(mailMisc[`encode${n}`], mailMisc[`parse${n}`], v, `mm:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  mm('ChatPersistentMessageToServer', { sequence: 1, toCharacterName: g.avatar(), subject: UNICODE_SAMPLE, message: UNICODE_SAMPLE, outOfBand: '' });
  mm('ChatRequestPersistentMessage', { sequence: 1, messageId: UINT32_MAX });
  mm('ChatInstantMessageToCharacter', { sequence: 1, characterName: g.avatar(), message: UNICODE_SAMPLE, outOfBand: '' });
  mm('VoiceChatGetChannel', { roomName: LONG_STR_65536, password: '', limit: 100, isPublic: true, persistent: false });
  mm('VoiceChatDeleteChannel', { roomName: 'r' });
  mm('VoiceChatChannelCommand', { sourceUserName: 'a', targetUserName: 'b', channelName: 'c', command: 0, banTimeout: 0 });
  mm('VoiceChatRequestPersonalChannel', { owner: g.idStr(), createIt: true });
  mm('VoiceChatRequestChannelInfo', { requester: g.idStr(), channelName: 'c' });
  assertModulePairsCovered('mail-misc-messages.js', mailMisc, mmCov);

  // trade-messages.js (9/9)
  const trCov = new Set();
  const tr = (n, v) => { trCov.add(`encode${n}`); assertRoundTrip(trade[`encode${n}`], trade[`parse${n}`], v, `tr:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  for (const n of ['AbortTradeMessage', 'AcceptTransactionMessage', 'UnAcceptTransactionMessage', 'VerifyTradeMessage', 'DenyTradeMessage']) tr(n, undefined);
  tr('AddItemMessage', g.idStr());
  tr('RemoveItemMessage', g.idStr());
  tr('GiveMoneyMessage', INT32_MAX);
  coveredPairOpenContainer: {
    trCov.add('encodeClientOpenContainerMessage');
    assertRoundTrip(() => trade.encodeClientOpenContainerMessage(g.idStr(), 'slot'), trade.parseClientOpenContainerMessage, undefined, 'tr:ClientOpenContainerMessage', (d) => assert.equal(d.slot, 'slot'));
  }
  assertModulePairsCovered('trade-messages.js', trade, trCov);

  // tutorial-holocron-messages.js (12/12)
  const tuCov = new Set();
  const tu = (n, v) => { tuCov.add(`encode${n}`); assertRoundTrip(tutorial[`encode${n}`], tutorial[`parse${n}`], v, `tu:${n}`, (d) => assert.ok(d && typeof d === 'object')); };
  tu('NewbieTutorialEnableHudElement', { name: 'radar', enable: true, blinkTime: 1.5 });
  tu('NewbieTutorialHighlightUIElement', { time: 2.0, widgetPath: '/hud' });
  tu('NewbieTutorialRequest', { request: 'req' });
  tu('NewbieTutorialSetToolbarElement', { slot: 0, commandName: 'cmd', object: '-1' });
  tu('OpenHolocronToPageMessage', { page: 'p' });
  tu('CloseHolocronMessage', undefined);
  tu('AINodeInfo', { nodeId: 1, location: g.vec3(), parent: 0, children: [], siblings: [], nodeType: 0, level: 0 });
  tu('AIPathInfo', { objectId: g.idStr(), nodes: [{ node: 1, state: 0 }] });
  tu('CreateClientPathMessage', { pointList: [g.vec3()] });
  tu('DestroyClientPathMessage', undefined);
  tu('DebugTransformMessage', { transform: { orientation: g.quat(), position: g.vec3() }, cellId: g.idStr() });
  tu('GodClientSaveBuildoutArea', { scene: 'tatooine', area: 'a', serverRows: [], clientRows: [] });
  assertModulePairsCovered('tutorial-holocron-messages.js', tutorial, tuCov);
});
