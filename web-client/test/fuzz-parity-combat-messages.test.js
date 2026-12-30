import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  COMBAT_MESSAGE_NAMES,
  parseCombatMessage,
  parseCreateProjectileMessage,
  parseCreateClientProjectileMessage,
  parseCreateClientProjectileObjectToObjectMessage,
  parseCreateClientProjectileObjectToLocationMessage,
  parseCreateClientProjectileLocationToObjectMessage,
  parseSlowDownEffectMessage,
  parsePlayClientEffectObjectMessage,
  parsePlayClientEffectLocMessage,
  parsePlayClientEffectObjectTransformMessage,
  parseStopClientEffectObjectByLabelMessage,
  parsePlayClientEventObjectMessage,
  parsePlayClientEventLocMessage,
  parsePlayMusicMessage,
  parsePlayCutSceneMessage,
  CombatEffectTracker,
} from '../lib/parity/combat-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => { const b = Buffer.alloc(1); b.writeUInt8(n & 0xff); return b; };
const i8 = (n) => { const b = Buffer.alloc(1); b.writeInt8(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const id64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const vec3 = (x, y, z) => cat(f32(x), f32(y), f32(z));
const quat = (x, y, z, w) => cat(f32(x), f32(y), f32(z), f32(w));
const packedPos = (px, py, pz) => cat(i16(px), i16(py), i16(pz));
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    `Expected LoginError('protocol') for ${label}`,
  );
}

// Deterministic xorshift32 PRNG.
function makeRng(seed = 0xa5f1523d) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

const VALID_SPECS = [
  {
    name: 'CreateProjectileMessage',
    parser: parseCreateProjectileMessage,
    packet: () => msg('CreateProjectileMessage', u16(1), i8(-128), i8(127), i8(-1), packedPos(-32768, 0, 32767), packedPos(1, -1, 0), u32(0xffffffff)),
  },
  {
    name: 'CreateClientProjectileMessage',
    parser: parseCreateClientProjectileMessage,
    packet: () => msg('CreateClientProjectileMessage', str('w'), f32(0), f32(0), f32(0), id64('-9223372036854775808'), f32(1), f32(2), f32(3), f32(1), f32(1), u8(1), u32(0)),
  },
  {
    name: 'CreateClientProjectileObjectToObjectMessage',
    parser: parseCreateClientProjectileObjectToObjectMessage,
    packet: () => msg('CreateClientProjectileObjectToObjectMessage', str('w'), id64('1'), str('hp1'), id64('2'), str('hp2'), id64('3'), f32(10), f32(2), u8(0), u32(1)),
  },
  {
    name: 'CreateClientProjectileObjectToLocationMessage',
    parser: parseCreateClientProjectileObjectToLocationMessage,
    packet: () => msg('CreateClientProjectileObjectToLocationMessage', str('w'), id64('1'), str('hp'), id64('2'), vec3(1, 2, 3), f32(10), f32(2), u8(1), u32(2)),
  },
  {
    name: 'CreateClientProjectileLocationToObjectMessage',
    parser: parseCreateClientProjectileLocationToObjectMessage,
    packet: () => msg('CreateClientProjectileLocationToObjectMessage', str('w'), vec3(1, 2, 3), id64('1'), str('hp'), id64('2'), f32(10), f32(2), u8(0), u32(3)),
  },
  {
    name: 'SlowDownEffectMessage',
    parser: parseSlowDownEffectMessage,
    packet: () => msg('SlowDownEffectMessage', id64('1'), id64('2'), f32(1), f32(0.5), f32(0.25), u32(0x80000000)),
  },
  {
    name: 'PlayClientEffectObjectMessage',
    parser: parsePlayClientEffectObjectMessage,
    packet: () => msg('PlayClientEffectObjectMessage', str('fx'), str('hp'), id64('42'), str('lbl')),
  },
  {
    name: 'PlayClientEffectLocMessage',
    parser: parsePlayClientEffectLocMessage,
    packet: () => msg('PlayClientEffectLocMessage', str('fx'), str('tatooine'), f32(1), f32(2), f32(3), id64('0'), f32(-0.5), str('lbl')),
  },
  {
    name: 'PlayClientEffectObjectTransformMessage',
    parser: parsePlayClientEffectObjectTransformMessage,
    packet: () => msg('PlayClientEffectObjectTransformMessage', str('fx'), cat(quat(0, 0, 0, 1), vec3(1, 2, 3)), id64('7'), str('lbl')),
  },
  {
    name: 'StopClientEffectObjectByLabelMessage',
    parser: parseStopClientEffectObjectByLabelMessage,
    packet: () => msg('StopClientEffectObjectByLabelMessage', id64('7'), str('lbl'), u8(1)),
  },
  {
    name: 'PlayClientEventObjectMessage',
    parser: parsePlayClientEventObjectMessage,
    packet: () => msg('PlayClientEventObjectMessage', str('evt'), str('hp'), id64('9')),
  },
  {
    name: 'PlayClientEventLocMessage',
    parser: parsePlayClientEventLocMessage,
    packet: () => msg('PlayClientEventLocMessage', str('src'), str('dst'), str('naboo'), f32(1), f32(2), f32(3), id64('4'), f32(0)),
  },
  {
    name: 'PlayMusicMessage',
    parser: parsePlayMusicMessage,
    packet: () => msg('PlayMusicMessage', str('m'), id64('5'), u32(1), u8(0)),
  },
  {
    name: 'PlayCutSceneMessage',
    parser: parsePlayCutSceneMessage,
    packet: () => msg('PlayCutSceneMessage', str('cs')),
  },
];

const NON_FINITE_FLOATS = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  // Quiet NaN bit patterns & signaling NaN pattern
];

const NON_FINITE_BITS = [0x7fc00000, 0x7fc00001, 0xffc00000, 0x7f800001, 0x7f800000, 0xff800000];

test('plain Uint8Array and offset subarray views work across all 14 decoders and dispatcher', () => {
  for (const spec of VALID_SPECS) {
    const buf = spec.packet();
    const expected = spec.parser(buf);

    // Plain Uint8Array (not a Buffer subclass).
    const plain = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    assert.equal(Buffer.isBuffer(plain), false);
    assert.deepEqual(spec.parser(plain), expected, `${spec.name} direct plain Uint8Array`);
    assert.deepEqual(parseCombatMessage(plain), expected, `${spec.name} dispatch plain Uint8Array`);

    // Plain Uint8Array slice with non-zero byteOffset inside a larger ArrayBuffer.
    const backing = new Uint8Array(buf.length + 11);
    backing.fill(0xee);
    backing.set(buf, 5);
    const slice = backing.subarray(5, 5 + buf.length);
    assert.equal(slice.byteOffset, 5);
    assert.equal(Buffer.isBuffer(slice), false);
    assert.deepEqual(spec.parser(slice), expected, `${spec.name} offset Uint8Array slice`);
    assert.deepEqual(parseCombatMessage(slice), expected, `${spec.name} dispatch offset Uint8Array slice`);
  }
});

test('non-finite float bit patterns (NaN, qNaN, sNaN, +/-Inf) are rejected in every float field', () => {
  const floatCases = [
    { name: 'CreateClientProjectileMessage', offsets: [9, 13, 17, 29, 33, 37, 41, 45], pkt: () => VALID_SPECS[1].packet() },
    { name: 'CreateClientProjectileObjectToObjectMessage', offsets: [43, 47], pkt: () => VALID_SPECS[2].packet() },
    { name: 'CreateClientProjectileObjectToLocationMessage', offsets: [29, 33, 37, 41, 45], pkt: () => VALID_SPECS[3].packet() },
    { name: 'CreateClientProjectileLocationToObjectMessage', offsets: [9, 13, 17, 41, 45], pkt: () => VALID_SPECS[4].packet() },
    { name: 'SlowDownEffectMessage', offsets: [22, 26, 30], pkt: () => VALID_SPECS[5].packet() },
    { name: 'PlayClientEffectLocMessage', offsets: [20, 24, 28, 40], pkt: () => VALID_SPECS[7].packet() },
    { name: 'PlayClientEffectObjectTransformMessage', offsets: [10, 14, 18, 22, 26, 30, 34], pkt: () => VALID_SPECS[8].packet() },
    { name: 'PlayClientEventLocMessage', offsets: [23, 27, 31, 43], pkt: () => VALID_SPECS[11].packet() },
  ];

  // Double-check fixture float counts by verifying patching 0.0 keeps packets valid.
  for (const fc of floatCases) {
    const baseline = fc.pkt();
    for (const off of fc.offsets) {
      const checkBuf = Buffer.from(baseline);
      checkBuf.writeFloatLE(0.0, off);
      assert.ok(parseCombatMessage(checkBuf), `${fc.name} offset ${off} should be a float`);
    }
    for (const off of fc.offsets) {
      for (const bits of NON_FINITE_BITS) {
        const bad = Buffer.from(baseline);
        bad.writeUInt32LE(bits, off);
        assertProtocolError(() => parseCombatMessage(bad), `${fc.name} off=${off} bits=0x${bits.toString(16)}`);
      }
      for (const v of NON_FINITE_FLOATS) {
        const bad = Buffer.from(baseline);
        bad.writeFloatLE(v, off);
        assertProtocolError(() => parseCombatMessage(bad), `${fc.name} off=${off} val=${v}`);
      }
    }
  }
});

test('huge string lengths (u16=65535 + u32 huge/overflow) and malformed headers fail without allocating', () => {
  const bombs = [
    cat(u16(65535), u32(0xffffffff)),
    cat(u16(65535), u32(0x7fffffff)),
    cat(u16(65535), u32(0x10000000)),
    cat(u16(65535), u32(1024)),
    cat(u16(65534)),
    cat(u16(65535)), // truncated extended u32
    cat(u16(65535), u16(1)), // half extended u32
  ];
  for (const bomb of bombs) {
    assertProtocolError(() => parsePlayCutSceneMessage(msg('PlayCutSceneMessage', bomb)), 'cutscene string bomb');
    assertProtocolError(() => parsePlayMusicMessage(msg('PlayMusicMessage', bomb, id64('0'), u32(0), u8(0))), 'music string bomb');
    assertProtocolError(() => parsePlayClientEffectObjectMessage(msg('PlayClientEffectObjectMessage', bomb, str(''), id64('0'), str(''))), 'effect string bomb');
    assertProtocolError(() => parsePlayClientEventObjectMessage(msg('PlayClientEventObjectMessage', bomb, str(''), id64('0'))), 'event string bomb');
    assertProtocolError(() => parseCombatMessage(msg('PlayCutSceneMessage', bomb)), 'dispatch cutscene string bomb');
  }

  // Malformed member counts (0, 1, 65535) and non-Uint8Array types.
  for (const members of [0, 1, 65535]) {
    const pkt = Buffer.from(VALID_SPECS[13].packet());
    pkt.writeUInt16LE(members, 0);
    assertProtocolError(() => parsePlayCutSceneMessage(pkt), `memberCount=${members}`);
    assertProtocolError(() => parseCombatMessage(pkt), `dispatch memberCount=${members}`);
  }
  for (const bad of [null, undefined, 0, -1, NaN, 'hello', [], {}, new ArrayBuffer(16), new Uint16Array(8), new Int8Array(8)]) {
    assertProtocolError(() => parseCombatMessage(bad), `bad input ${Object.prototype.toString.call(bad)}`);
    assertProtocolError(() => parseCreateProjectileMessage(bad), `direct bad input ${Object.prototype.toString.call(bad)}`);
  }
});

test('negative/extreme numeric wire fields decode cleanly without unexpected errors', () => {
  // Negative speed, negative expiration, negative terrainDelta, negative coordinates, -0.0, int64 bounds.
  const proj = parseCreateClientProjectileMessage(msg(
    'CreateClientProjectileMessage',
    str('w'), f32(-1e30), f32(-0.0), f32(1e30), id64('-9223372036854775808'),
    f32(Number.MIN_VALUE), f32(-Number.MIN_VALUE), f32(0), f32(-50), f32(-10), u8(0), u32(0xffffffff),
  ));
  assert.equal(proj.speed, -50);
  assert.equal(proj.expiration, -10);
  assert.equal(proj.startCell, '-9223372036854775808');

  const slow = parseSlowDownEffectMessage(msg(
    'SlowDownEffectMessage',
    id64('9223372036854775807'), id64('-9223372036854775808'),
    f32(-16), f32(-3.5), f32(-90), u32(0xffffffff),
  ));
  assert.equal(slow.coneLength, -16);
  assert.equal(slow.expireTime, 0xffffffff);

  // Invalid booleans 2..255 across all bool-bearing messages.
  for (const b of [2, 3, 127, 128, 255]) {
    assertProtocolError(() => parseStopClientEffectObjectByLabelMessage(msg('StopClientEffectObjectByLabelMessage', id64('1'), str('a'), u8(b))), `stop bool=${b}`);
    assertProtocolError(() => parsePlayMusicMessage(msg('PlayMusicMessage', str('m'), id64('0'), u32(0), u8(b))), `music bool=${b}`);
    assertProtocolError(() => parseCreateClientProjectileMessage(msg('CreateClientProjectileMessage', str('w'), f32(0), f32(0), f32(0), id64('0'), f32(0), f32(0), f32(0), f32(1), f32(1), u8(b), u32(0))), `proj bool=${b}`);
    assertProtocolError(() => parseCreateClientProjectileObjectToObjectMessage(msg('CreateClientProjectileObjectToObjectMessage', str('w'), id64('1'), str(''), id64('2'), str(''), id64('0'), f32(1), f32(1), u8(b), u32(0))), `o2o bool=${b}`);
    assertProtocolError(() => parseCreateClientProjectileObjectToLocationMessage(msg('CreateClientProjectileObjectToLocationMessage', str('w'), id64('1'), str(''), id64('0'), vec3(0, 0, 0), f32(1), f32(1), u8(b), u32(0))), `o2l bool=${b}`);
    assertProtocolError(() => parseCreateClientProjectileLocationToObjectMessage(msg('CreateClientProjectileLocationToObjectMessage', str('w'), vec3(0, 0, 0), id64('1'), str(''), id64('0'), f32(1), f32(1), u8(b), u32(0))), `l2o bool=${b}`);
  }
});

test('extended deterministic mutation fuzzing over all 14 opcodes never throws unexpected errors', () => {
  const rng = makeRng(0x20261221);
  for (let trial = 0; trial < 1000; trial += 1) {
    const spec = VALID_SPECS[rng() % VALID_SPECS.length];
    let buf = Buffer.from(spec.packet());
    const mode = rng() % 4;
    if (mode === 0) {
      // Bit flips.
      const count = 1 + (rng() % 4);
      for (let i = 0; i < count; i += 1) buf[rng() % buf.length] ^= 1 << (rng() % 8);
    } else if (mode === 1) {
      // Truncate.
      buf = buf.subarray(0, rng() % buf.length);
    } else if (mode === 2) {
      // Append random bytes.
      const extra = Buffer.alloc(1 + (rng() % 16));
      for (let i = 0; i < extra.length; i += 1) extra[i] = rng() & 0xff;
      buf = cat(buf, extra);
    } else {
      // Replace random slice with 0xff to probe length/bool/NaN edges.
      const pos = rng() % buf.length;
      const len = Math.min(buf.length - pos, 1 + (rng() % 6));
      buf.fill(0xff, pos, pos + len);
    }
    try {
      const parsed = parseCombatMessage(buf);
      assert.ok(parsed === undefined || COMBAT_MESSAGE_NAMES.includes(parsed.type));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected ${err?.constructor?.name}: ${err?.message}`);
    }
  }
});

test('CombatEffectTracker resists prototype-key payloads without pollution', () => {
  const tracker = new CombatEffectTracker({ maxEffects: 8, maxProjectiles: 4, maxSlowDowns: 4 });
  const hostileKeys = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf'];

  for (const key of hostileKeys) {
    assert.deepEqual(tracker.apply({ type: key }), { applied: false });
    tracker.apply({ type: 'PlayClientEffectObjectMessage', objectId: key, label: key, effectName: 'fx', hardpoint: key });
    assert.equal(tracker.getObjectEffect(key, key).effectName, 'fx');
    assert.equal(tracker.apply({ type: 'StopClientEffectObjectByLabelMessage', objectId: key, label: key, softTerminate: true }).stopped, true);
    assert.equal(tracker.getObjectEffect(key, key), null);
  }
  // Confirm Object.prototype was not polluted.
  assert.equal(({}).effectName, undefined);
  assert.equal(Object.hasOwn(Object.prototype, 'effectName'), false);

  // Wire-decoded prototype-key strings in labels/music/cutscene also stay safe.
  tracker.applyPacket(msg('PlayClientEffectObjectMessage', str('__proto__'), str('constructor'), id64('1'), str('__proto__')));
  assert.equal(tracker.getObjectEffect('1', '__proto__').effectName, '__proto__');
  tracker.applyPacket(msg('PlayMusicMessage', str('__proto__'), id64('0'), u32(0), u8(0)));
  assert.equal(tracker.getActiveMusic().musicName, '__proto__');
  tracker.applyPacket(msg('PlayCutSceneMessage', str('constructor')));
  assert.equal(tracker.getActiveCutscene().cutSceneName, 'constructor');

  // Verify advance rejects non-finite / negative / zero dtSeconds.
  for (const dt of [0, -1, -0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null]) {
    assert.equal(tracker.advance(dt), 0);
  }
});

test('CombatEffectTracker overwrite and start/stop churn does not stall or leak order entries', () => {
  // Case 1: Repeated overwrites of one (objectId, label) keep live count at 1 <= maxEffects.
  const overwriteTracker = new CombatEffectTracker({ maxEffects: 1 });
  for (let i = 0; i < 50000; i += 1) {
    overwriteTracker.apply({
      type: 'PlayClientEffectObjectMessage',
      objectId: '1',
      label: 'same',
      effectName: 'fx',
      hardpoint: 'h',
    });
  }
  const t0 = performance.now();
  overwriteTracker.apply({
    type: 'PlayClientEffectObjectMessage',
    objectId: '2',
    label: 'evictor',
    effectName: 'fx2',
    hardpoint: 'h',
  });
  const overwriteEvictMs = performance.now() - t0;
  assert.equal(overwriteTracker.getActiveEffects().length, 1);
  assert.equal(overwriteTracker.getObjectEffect('2', 'evictor').effectName, 'fx2');
  assert.equal(overwriteTracker.getObjectEffect('1', 'same'), null);
  assert.ok(overwriteEvictMs < 250, `Expected O(1) overwrite eviction (<250ms), took ${overwriteEvictMs.toFixed(2)}ms`);

  // Case 2: Repeated start + stop cycles keep live count <= 1 <= maxEffects.
  const stopTracker = new CombatEffectTracker({ maxEffects: 1 });
  for (let i = 0; i < 50000; i += 1) {
    stopTracker.apply({
      type: 'PlayClientEffectObjectMessage',
      objectId: '1',
      label: 'transient',
      effectName: 'fx',
      hardpoint: 'h',
    });
    stopTracker.apply({
      type: 'StopClientEffectObjectByLabelMessage',
      objectId: '1',
      label: 'transient',
      softTerminate: false,
    });
  }
  stopTracker.apply({
    type: 'PlayClientEffectObjectMessage',
    objectId: '1',
    label: 'keeper',
    effectName: 'fx1',
    hardpoint: 'h',
  });
  const t1 = performance.now();
  stopTracker.apply({
    type: 'PlayClientEffectObjectMessage',
    objectId: '2',
    label: 'evictor',
    effectName: 'fx2',
    hardpoint: 'h',
  });
  const stopEvictMs = performance.now() - t1;
  assert.equal(stopTracker.getActiveEffects().length, 1);
  assert.equal(stopTracker.getObjectEffect('2', 'evictor').effectName, 'fx2');
  assert.equal(stopTracker.getObjectEffect('1', 'keeper'), null);
  assert.ok(stopEvictMs < 250, `Expected O(1) start/stop eviction (<250ms), took ${stopEvictMs.toFixed(2)}ms`);
});

test('CombatEffectTracker enforces bounds with negative/NaN/Infinity expirations and constructor validation', () => {
  for (const bad of [0, -1, -100, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null]) {
    assert.throws(() => new CombatEffectTracker({ maxProjectiles: bad }), RangeError);
    assert.throws(() => new CombatEffectTracker({ maxEffects: bad }), RangeError);
    assert.throws(() => new CombatEffectTracker({ maxSlowDowns: bad }), RangeError);
  }

  const tracker = new CombatEffectTracker({ maxProjectiles: 2, maxEffects: 2, maxSlowDowns: 2 });
  // Non-positive / non-finite expirations never prematurely expire, and still obey maxProjectiles bound.
  for (const exp of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    tracker.apply({ type: 'CreateClientProjectileMessage', expiration: exp, startLocation: { x: 0, y: 0, z: 0 } });
  }
  assert.equal(tracker.getActiveProjectiles().length, 2);
  assert.equal(tracker.advance(1000), 0);
  assert.equal(tracker.getActiveProjectiles().length, 2);

  // SlowDown bound.
  for (let i = 0; i < 5; i += 1) {
    tracker.apply({ type: 'SlowDownEffectMessage', source: String(i), target: 't', coneLength: 1, coneAngle: 1, slopeAngle: 1, expireTime: i });
  }
  assert.deepEqual(tracker.getSnapshot().slowDowns.map((s) => s.source), ['3', '4']);
});
