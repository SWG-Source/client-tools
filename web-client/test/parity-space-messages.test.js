import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  SPACE_MESSAGE_NAMES,
  SPACE_MESSAGE_OPCODES,
  MISSILE_UPDATE_TYPES,
  isNewerSyncStamp,
  decodePackedUnitVector,
  encodePackedUnitVector,
  encodeShipUpdateTransformMessage,
  parseHyperspaceMessage,
  parseShipUpdateTransformMessage,
  parseShipUpdateTransformCollisionMessage,
  parseCreateMissileMessage,
  parseUpdateMissileMessage,
  parseCreateNebulaLightningMessage,
  parseDestroyShipMessage,
  parseDestroyShipComponentMessage,
  parseSpaceMessage,
  SpaceFlightTracker,
} from '../lib/parity/space-messages.js';

const PI_OVER_2 = Math.fround(Math.PI / 2);

const u8 = (n) => { const b = Buffer.alloc(1); b.writeUInt8(n & 0xff); return b; };
const i8 = (n) => { const b = Buffer.alloc(1); b.writeInt8(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const vec3 = (x, y, z) => Buffer.concat([f32(x), f32(y), f32(z)]);
const msg = (name, memberCount, ...parts) =>
  Buffer.concat([u16(memberCount), u32(opcode(name)), ...parts]);

function approx(actual, expected, eps = 1e-4, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)} > ${eps})`,
  );
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function makeSamplePackets() {
  return [
    {
      name: 'HyperspaceMessage',
      parser: parseHyperspaceMessage,
      packet: msg('HyperspaceMessage', 2, i64('9007199254740993')),
      expectedSize: 14,
      memberCount: 2,
    },
    {
      name: 'ShipUpdateTransformMessage',
      parser: parseShipUpdateTransformMessage,
      packet: msg(
        'ShipUpdateTransformMessage',
        8,
        u16(42),
        i8(127), i8(0), i8(0), i8(0), // PackedQuaternion: w, x, y, z
        i16(4096), i16(-2048), i16(16383), // PackedPosition
        i16(8192), u16(encodePackedUnitVector({ x: 0, y: 0, z: 1 })), // PackedVelocity
        i8(32), i8(-16), i8(64), // yaw, pitch, roll PackedRotationRate
        u32(0x12345678),
      ),
      expectedSize: 29,
      memberCount: 8,
    },
    {
      name: 'ShipUpdateTransformCollisionMessage',
      parser: parseShipUpdateTransformCollisionMessage,
      packet: msg(
        'ShipUpdateTransformCollisionMessage',
        5,
        i64('12345678901234'),
        f32(0), f32(0.70710677), f32(0), f32(0.70710677), // QuaternionArchive: x, y, z, w
        vec3(100.5, -200.25, 300.75),
        vec3(10.0, 20.0, -30.0),
        u32(0xfedcba98),
      ),
      expectedSize: 58,
      memberCount: 5,
    },
    {
      name: 'CreateMissileMessage',
      parser: parseCreateMissileMessage,
      packet: msg(
        'CreateMissileMessage',
        10,
        i32(77),
        i64('1001'),
        i64('2002'),
        vec3(1, 2, 3),
        vec3(40, 50, 60),
        i32(1500),
        i32(3),
        i32(11),
        i32(5),
      ),
      expectedSize: 66,
      memberCount: 10,
    },
    {
      name: 'UpdateMissileMessage',
      parser: parseUpdateMissileMessage,
      packet: msg(
        'UpdateMissileMessage',
        5,
        i32(77),
        i64('2002'),
        i32(2),
        i32(1), // UT_hit
      ),
      expectedSize: 26,
      memberCount: 5,
    },
    {
      name: 'CreateNebulaLightningMessage',
      parser: parseCreateNebulaLightningMessage,
      packet: msg(
        'CreateNebulaLightningMessage',
        2, // cmd + m_nebulaLightningData
        u16(9001),
        i32(-12),
        u32(50000),
        u32(51250),
        vec3(-100, 250, 500),
        vec3(120, -240, 600),
      ),
      expectedSize: 44,
      memberCount: 2,
    },
    {
      name: 'DestroyShipMessage',
      parser: parseDestroyShipMessage,
      packet: msg('DestroyShipMessage', 3, i64('445566'), f32(0.85)),
      expectedSize: 18,
      memberCount: 3,
    },
    {
      name: 'DestroyShipComponentMessage',
      parser: parseDestroyShipComponentMessage,
      packet: msg('DestroyShipComponentMessage', 4, i64('445566'), i32(14), f32(1.0)),
      expectedSize: 22,
      memberCount: 4,
    },
  ];
}

test('SPACE_MESSAGE_NAMES and opcodes cover all 8 messages', () => {
  assert.deepEqual(SPACE_MESSAGE_NAMES, [
    'HyperspaceMessage',
    'ShipUpdateTransformMessage',
    'ShipUpdateTransformCollisionMessage',
    'CreateMissileMessage',
    'UpdateMissileMessage',
    'CreateNebulaLightningMessage',
    'DestroyShipMessage',
    'DestroyShipComponentMessage',
  ]);
  for (const name of SPACE_MESSAGE_NAMES) {
    assert.equal(SPACE_MESSAGE_OPCODES[name], opcode(name));
  }
  assert.deepEqual(MISSILE_UPDATE_TYPES, {
    0: 'miss',
    1: 'hit',
    2: 'countermeasured',
    3: 'countermeasureFailed',
  });
});

test('all 8 messages match exact byte sizes, member counts, and decoded fields', () => {
  const samples = makeSamplePackets();
  for (const s of samples) {
    assert.equal(s.packet.length, s.expectedSize, `${s.name} size`);
    const viaDispatch = parseSpaceMessage(s.packet);
    const viaDirect = s.parser(s.packet);
    assert.deepEqual(viaDispatch, viaDirect, `${s.name} dispatch === direct`);
    assert.equal(viaDispatch.type, s.name);

    // Also verify plain Uint8Array (non-Buffer view) works.
    const raw = new Uint8Array(s.packet.length);
    raw.set(s.packet);
    assert.deepEqual(parseSpaceMessage(raw), viaDirect, `${s.name} Uint8Array`);
  }

  // HyperspaceMessage
  assert.deepEqual(parseSpaceMessage(samples[0].packet), {
    type: 'HyperspaceMessage',
    ownerId: '9007199254740993',
  });

  // ShipUpdateTransformMessage: verify PackedQuaternion w-first order
  const sut = parseSpaceMessage(samples[1].packet);
  assert.equal(sut.shipId, 42);
  approx(sut.transform.rotation.w, 1, 1e-6, 'w');
  approx(sut.transform.rotation.x, 0, 1e-6, 'x');
  approx(sut.transform.rotation.y, 0, 1e-6, 'y');
  approx(sut.transform.rotation.z, 0, 1e-6, 'z');
  approx(sut.transform.position.x, 4096 * (8000 / 32767), 1e-3, 'pos.x');
  approx(sut.transform.position.y, -2048 * (8000 / 32767), 1e-3, 'pos.y');
  approx(sut.transform.position.z, 16383 * (8000 / 32767), 1e-3, 'pos.z');
  approx(sut.velocity.z, 8192 * (512 / 32767), 1e-3, 'vel.z');
  approx(sut.yawRate, 32 * (PI_OVER_2 / 127), 1e-5, 'yaw');
  approx(sut.pitchRate, -16 * (PI_OVER_2 / 127), 1e-5, 'pitch');
  approx(sut.rollRate, 64 * (PI_OVER_2 / 127), 1e-5, 'roll');
  assert.equal(sut.syncStampLong, 0x12345678);

  // ShipUpdateTransformCollisionMessage: verify QuaternionArchive x,y,z,w order
  const sutc = parseSpaceMessage(samples[2].packet);
  assert.equal(sutc.networkId, '12345678901234');
  approx(sutc.transform.rotation.x, 0, 1e-6);
  approx(sutc.transform.rotation.y, 0.70710677, 1e-5);
  approx(sutc.transform.rotation.z, 0, 1e-6);
  approx(sutc.transform.rotation.w, 0.70710677, 1e-5);
  assert.deepEqual(sutc.transform.position, { x: 100.5, y: -200.25, z: 300.75 });
  assert.deepEqual(sutc.velocity, { x: 10, y: 20, z: -30 });
  assert.equal(sutc.syncStampLong, 0xfedcba98);

  // CreateMissileMessage
  assert.deepEqual(parseSpaceMessage(samples[3].packet), {
    type: 'CreateMissileMessage',
    missileId: 77,
    source: '1001',
    target: '2002',
    sourceLocation: { x: 1, y: 2, z: 3 },
    targetLocation: { x: 40, y: 50, z: 60 },
    impactTime: 1500,
    missileTypeId: 3,
    weaponId: 11,
    targetComponent: 5,
  });

  // UpdateMissileMessage
  assert.deepEqual(parseSpaceMessage(samples[4].packet), {
    type: 'UpdateMissileMessage',
    missileId: 77,
    shipId: '2002',
    countermeasureType: 2,
    updateType: 1,
    updateTypeName: 'hit',
  });

  // CreateNebulaLightningMessage
  assert.deepEqual(parseSpaceMessage(samples[5].packet), {
    type: 'CreateNebulaLightningMessage',
    lightningId: 9001,
    nebulaId: -12,
    syncStampStart: 50000,
    syncStampEnd: 51250,
    endpoint0: { x: -100, y: 250, z: 500 },
    endpoint1: { x: 120, y: -240, z: 600 },
  });

  // DestroyShipMessage
  const ds = parseSpaceMessage(samples[6].packet);
  assert.equal(ds.shipId, '445566');
  approx(ds.severity, 0.85, 1e-6);

  // DestroyShipComponentMessage
  assert.deepEqual(parseSpaceMessage(samples[7].packet), {
    type: 'DestroyShipComponentMessage',
    shipId: '445566',
    chassisSlot: 14,
    severity: 1.0,
  });
});

test('PackedQuaternion w-first wire order is strictly preserved', () => {
  // Hand-crafted packet with distinct w, x, y, z bytes so any order swap fails.
  const pkt = msg(
    'ShipUpdateTransformMessage',
    8,
    u16(1),
    i8(100), i8(20), i8(-30), i8(40), // w=100, x=20, y=-30, z=40
    i16(0), i16(0), i16(0),
    i16(0), u16(0),
    i8(0), i8(0), i8(0),
    u32(1),
  );
  const decoded = parseShipUpdateTransformMessage(pkt);
  const mag = Math.sqrt(100 ** 2 + 20 ** 2 + 30 ** 2 + 40 ** 2);
  approx(decoded.transform.rotation.w, 100 / mag, 1e-5, 'w');
  approx(decoded.transform.rotation.x, 20 / mag, 1e-5, 'x');
  approx(decoded.transform.rotation.y, -30 / mag, 1e-5, 'y');
  approx(decoded.transform.rotation.z, 40 / mag, 1e-5, 'z');
});

test('PackedUnitVector matches C++ bit layout and 62/63 asymmetry', () => {
  // Hand-verify sign masks and component placement:
  // x=-0.5, y=0.25, z=-0.25 -> |sum|=1, w=62, xi=31, yi=15, xSign|zSign = 0xa000.
  const packed = encodePackedUnitVector({ x: -0.5, y: 0.25, z: -0.25 });
  assert.equal(packed, (0x8000 | 0x2000 | (31 << 6) | 15) >>> 0);
  const decoded = decodePackedUnitVector(packed);
  // Decode uses z = 63 - 31 - 15 = 17, then applies signs and normalizes.
  const mag = Math.sqrt(31 ** 2 + 15 ** 2 + 17 ** 2);
  approx(decoded.x, -31 / mag, 1e-6, 'unitVec.x');
  approx(decoded.y, 15 / mag, 1e-6, 'unitVec.y');
  approx(decoded.z, -17 / mag, 1e-6, 'unitVec.z');

  // All 8 octants round-trip within quantization tolerance.
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const v = { x: sx * 0.5, y: sy * 0.6, z: sz * 0.7 };
        const n = Math.hypot(v.x, v.y, v.z);
        const unit = { x: v.x / n, y: v.y / n, z: v.z / n };
        const out = decodePackedUnitVector(encodePackedUnitVector(unit));
        const dot = out.x * unit.x + out.y * unit.y + out.z * unit.z;
        assert.ok(dot > 0.995, `octant (${sx},${sy},${sz}) dot=${dot}`);
      }
    }
  }
});

test('encodeShipUpdateTransformMessage round-trips and clamps ranges', () => {
  const angle = 0.7;
  const input = {
    shipId: 1337,
    transform: {
      rotation: { w: Math.cos(angle / 2), x: 0, y: Math.sin(angle / 2), z: 0 },
      position: { x: 1234.5, y: -5678.25, z: 7999 },
    },
    velocity: { x: 100, y: -50, z: 200 },
    yawRate: 0.75,
    pitchRate: -1.1,
    rollRate: 0.25,
    syncStampLong: 0xffffffff,
  };
  const encoded = encodeShipUpdateTransformMessage(input);
  assert.equal(encoded.length, 29);
  const decoded = parseShipUpdateTransformMessage(encoded);
  assert.equal(decoded.shipId, 1337);
  assert.equal(decoded.syncStampLong, 0xffffffff);
  approx(decoded.transform.rotation.w, input.transform.rotation.w, 0.02, 'q.w');
  approx(decoded.transform.rotation.y, input.transform.rotation.y, 0.02, 'q.y');
  approx(decoded.transform.position.x, input.transform.position.x, 0.5, 'pos.x');
  approx(decoded.transform.position.y, input.transform.position.y, 0.5, 'pos.y');
  approx(decoded.transform.position.z, input.transform.position.z, 0.5, 'pos.z');
  const inSpeed = Math.hypot(input.velocity.x, input.velocity.y, input.velocity.z);
  const outSpeed = Math.hypot(decoded.velocity.x, decoded.velocity.y, decoded.velocity.z);
  approx(outSpeed, inSpeed, 0.1, 'speed');
  approx(decoded.yawRate, input.yawRate, 0.02, 'yaw');
  approx(decoded.pitchRate, input.pitchRate, 0.02, 'pitch');
  approx(decoded.rollRate, input.rollRate, 0.02, 'roll');

  // Out-of-range values clamp cleanly per C++ Packed* classes.
  const clamped = parseShipUpdateTransformMessage(
    encodeShipUpdateTransformMessage({
      shipId: 0,
      transform: {
        rotation: { w: 1, x: 0, y: 0, z: 0 },
        position: { x: 99999, y: -99999, z: 0 },
      },
      velocity: { x: 0, y: 0, z: 0 },
      yawRate: 100,
      pitchRate: -100,
      rollRate: 0,
      syncStampLong: 0,
    }),
  );
  approx(clamped.transform.position.x, 8000, 1e-3, 'clamp +pos');
  approx(clamped.transform.position.y, -8000, 1e-3, 'clamp -pos');
  assert.deepEqual(clamped.velocity, { x: 0, y: 0, z: 0 });
  approx(clamped.yawRate, PI_OVER_2, 1e-5, 'clamp +yaw');
  approx(clamped.pitchRate, -PI_OVER_2, 1e-5, 'clamp -pitch');

  // Invalid encoder arguments throw LoginError('invalid').
  assert.throws(
    () => encodeShipUpdateTransformMessage({ ...input, shipId: 70000 }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  assert.throws(
    () => encodeShipUpdateTransformMessage({ ...input, syncStampLong: -1 }),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
});

test('strict validation rejects truncation, trailing bytes, bad memberCount, enums, zero quat, and NaN/Inf', () => {
  const samples = makeSamplePackets();

  // Every truncation length 0..len-1 must fail.
  for (const s of samples) {
    for (let len = 0; len < s.packet.length; len += 1) {
      const sliced = s.packet.subarray(0, len);
      assertProtocolError(() => s.parser(sliced), `${s.name} direct trunc ${len}`);
      assertProtocolError(() => parseSpaceMessage(sliced), `${s.name} dispatch trunc ${len}`);
    }
    // Trailing extra byte must fail.
    const extra = Buffer.concat([s.packet, u8(0)]);
    assertProtocolError(() => s.parser(extra), `${s.name} trailing byte`);
    assertProtocolError(() => parseSpaceMessage(extra), `${s.name} dispatch trailing byte`);

    // Wrong memberCount must fail.
    const badMembers = Buffer.from(s.packet);
    badMembers.writeUInt16LE(s.memberCount + 1, 0);
    assertProtocolError(() => s.parser(badMembers), `${s.name} bad memberCount`);
    assertProtocolError(() => parseSpaceMessage(badMembers), `${s.name} dispatch bad memberCount`);
  }

  // CreateNebulaLightningMessage with memberCount 7 (common bug) must be rejected.
  const badNebula = Buffer.from(samples[5].packet);
  badNebula.writeUInt16LE(7, 0);
  assertProtocolError(() => parseCreateNebulaLightningMessage(badNebula), 'nebula memberCount 7');

  // Unknown opcode returns null from parseSpaceMessage.
  assert.equal(parseSpaceMessage(msg('DefinitelyNotASpaceMessage', 1)), null);

  // Invalid UpdateMissileMessage::UpdateType enum values.
  for (const bad of [-1, 4, 99, 0x7fffffff]) {
    const pkt = msg('UpdateMissileMessage', 5, i32(1), i64('2'), i32(0), i32(bad));
    assertProtocolError(() => parseUpdateMissileMessage(pkt), `bad updateType ${bad}`);
  }
  for (const valid of [0, 1, 2, 3]) {
    const pkt = msg('UpdateMissileMessage', 5, i32(1), i64('2'), i32(0), i32(valid));
    const parsed = parseUpdateMissileMessage(pkt);
    assert.equal(parsed.updateType, valid);
    assert.equal(parsed.updateTypeName, MISSILE_UPDATE_TYPES[valid]);
  }

  // Zero PackedQuaternion (0,0,0,0) must be rejected rather than producing NaN.
  const zeroQuat = msg(
    'ShipUpdateTransformMessage',
    8,
    u16(1),
    i8(0), i8(0), i8(0), i8(0),
    i16(0), i16(0), i16(0),
    i16(0), u16(0),
    i8(0), i8(0), i8(0),
    u32(1),
  );
  assertProtocolError(() => parseShipUpdateTransformMessage(zeroQuat), 'zero PackedQuaternion');

  // NaN and Infinity floats must be rejected.
  for (const badFloat of [NaN, Infinity, -Infinity]) {
    assertProtocolError(
      () => parseDestroyShipMessage(msg('DestroyShipMessage', 3, i64('1'), f32(badFloat))),
      `DestroyShipMessage ${badFloat}`,
    );
    assertProtocolError(
      () => parseDestroyShipComponentMessage(msg('DestroyShipComponentMessage', 4, i64('1'), i32(0), f32(badFloat))),
      `DestroyShipComponentMessage ${badFloat}`,
    );
    assertProtocolError(
      () => parseShipUpdateTransformCollisionMessage(msg(
        'ShipUpdateTransformCollisionMessage',
        5,
        i64('1'),
        f32(badFloat), f32(0), f32(0), f32(1),
        vec3(0, 0, 0),
        vec3(0, 0, 0),
        u32(1),
      )),
      `ShipUpdateTransformCollisionMessage ${badFloat}`,
    );
  }
});

test('adversarial deterministic fuzz never throws unexpected errors or emits NaN/Infinity', () => {
  // xorshift32 PRNG for reproducible fuzzing.
  let seed = 0x5f3759df;
  const nextU32 = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const randomBytes = (len) => {
    const b = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) b[i] = nextU32() & 0xff;
    return b;
  };
  const assertAllFinite = (obj) => {
    if (typeof obj === 'number') {
      assert.ok(Number.isFinite(obj), `non-finite number leaked: ${obj}`);
    } else if (obj && typeof obj === 'object') {
      for (const v of Object.values(obj)) assertAllFinite(v);
    }
  };

  const samples = makeSamplePackets();
  let accepted = 0;
  let rejected = 0;

  for (let i = 0; i < 600; i += 1) {
    let candidate;
    if (i % 3 === 0) {
      // Pure random bytes.
      candidate = randomBytes(nextU32() % 80);
    } else {
      // Mutate a valid sample packet (keeping or breaking header/payload).
      const sample = samples[nextU32() % samples.length];
      candidate = Buffer.from(sample.packet);
      const flips = 1 + (nextU32() % 4);
      for (let f = 0; f < flips; f += 1) {
        const idx = nextU32() % candidate.length;
        candidate[idx] ^= 1 << (nextU32() % 8);
      }
      if (i % 5 === 0) {
        candidate = candidate.subarray(0, nextU32() % candidate.length);
      }
    }

    try {
      const parsed = parseSpaceMessage(candidate);
      if (parsed !== null) {
        assertAllFinite(parsed);
        accepted += 1;
      }
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected error: ${err}`);
      rejected += 1;
    }
  }

  // Targeted random payloads with valid headers for every message type.
  for (const s of samples) {
    for (let i = 0; i < 50; i += 1) {
      const body = randomBytes(s.expectedSize - 6);
      const pkt = Buffer.concat([s.packet.subarray(0, 6), body]);
      try {
        const parsed = parseSpaceMessage(pkt);
        assert.ok(parsed && parsed.type === s.name);
        assertAllFinite(parsed);
        accepted += 1;
      } catch (err) {
        assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected error: ${err}`);
        rejected += 1;
      }
    }
  }

  assert.ok(accepted > 0 && rejected > 0, `expected mix of accept/reject: ${accepted}/${rejected}`);
});

test('isNewerSyncStamp handles uint32 wrap-around properly', () => {
  assert.equal(isNewerSyncStamp(null, 0), true);
  assert.equal(isNewerSyncStamp(undefined, 10), true);
  assert.equal(isNewerSyncStamp(100, 101), true);
  assert.equal(isNewerSyncStamp(100, 100), false);
  assert.equal(isNewerSyncStamp(100, 99), false);

  // Wrap across 0xffffffff -> 0x00000000 -> 0x00000010.
  assert.equal(isNewerSyncStamp(0xffffff00, 0x00000000), true);
  assert.equal(isNewerSyncStamp(0xffffff00, 0x00000010), true);
  assert.equal(isNewerSyncStamp(0x00000010, 0xffffff00), false);
  assert.equal(isNewerSyncStamp(0x00000000, 0xffffffff), false);

  // Half-range boundary.
  assert.equal(isNewerSyncStamp(0, 0x7fffffff), true);
  assert.equal(isNewerSyncStamp(0, 0x80000000), false);
});

test('SpaceFlightTracker tracks transforms with wrap protection, missiles, lightning, destruction, and hyperspace', () => {
  const tracker = new SpaceFlightTracker({ maxLightningEvents: 2 });

  // ShipUpdateTransformMessage sequence wrap including wrap to 0.
  const makeTransform = (shipId, stamp, x) =>
    encodeShipUpdateTransformMessage({
      shipId,
      transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x, y: 0, z: 0 } },
      velocity: { x: 0, y: 0, z: 0 },
      yawRate: 0,
      pitchRate: 0,
      rollRate: 0,
      syncStampLong: stamp,
    });

  assert.equal(tracker.applyPacket(makeTransform(7, 0xfffffffe, 100)), true);
  assert.equal(tracker.applyPacket(makeTransform(7, 0xfffffffd, 50)), false); // older
  assert.equal(tracker.applyPacket(makeTransform(7, 0xfffffffe, 60)), false); // duplicate
  assert.equal(tracker.applyPacket(makeTransform(7, 0x00000000, 200)), true); // wrapped to 0
  assert.equal(tracker.applyPacket(makeTransform(7, 0xfffffffe, 70)), false); // older across wrap
  approx(tracker.getShipTransform(7).transform.position.x, 200, 0.5);

  // Collision transform sequence wrap.
  const makeCol = (id, stamp, x) => msg(
    'ShipUpdateTransformCollisionMessage',
    5,
    i64(id),
    f32(0), f32(0), f32(0), f32(1),
    vec3(x, 0, 0),
    vec3(0, 0, 0),
    u32(stamp),
  );
  assert.equal(tracker.applyPacket(makeCol('500', 0xfffffff0, 1)), true);
  assert.equal(tracker.applyPacket(makeCol('500', 0x00000005, 2)), true);
  assert.equal(tracker.applyPacket(makeCol('500', 0xfffffff0, 3)), false);
  assert.equal(tracker.getCollisionTransform('500').transform.position.x, 2);

  // Missiles: create -> countermeasureFailed (remains active) -> hit (resolved).
  tracker.applyPacket(msg(
    'CreateMissileMessage', 10, i32(10), i64('1'), i64('2'),
    vec3(0, 0, 0), vec3(10, 0, 0), i32(999), i32(1), i32(2), i32(3),
  ));
  assert.equal(tracker.getActiveMissiles().length, 1);
  tracker.applyPacket(msg('UpdateMissileMessage', 5, i32(10), i64('2'), i32(4), i32(3))); // CM failed
  assert.equal(tracker.getActiveMissiles().length, 1);
  assert.equal(tracker.getActiveMissiles()[0].lastUpdate.updateTypeName, 'countermeasureFailed');
  tracker.applyPacket(msg('UpdateMissileMessage', 5, i32(10), i64('2'), i32(0), i32(1))); // hit
  assert.equal(tracker.getActiveMissiles().length, 0);
  assert.equal(tracker.getResolvedMissile(10).status, 'hit');

  // Re-create missile with same ID clears prior resolved record.
  tracker.applyPacket(msg(
    'CreateMissileMessage', 10, i32(10), i64('1'), i64('3'),
    vec3(0, 0, 0), vec3(20, 0, 0), i32(1200), i32(1), i32(2), i32(4),
  ));
  assert.equal(tracker.getActiveMissiles().length, 1);
  assert.equal(tracker.getResolvedMissile(10), null);

  // Nebula lightning bounded ring (maxLightningEvents = 2).
  for (const id of [1, 2, 3]) {
    tracker.applyPacket(msg(
      'CreateNebulaLightningMessage', 2, u16(id), i32(5), u32(id * 10), u32(id * 10 + 5),
      vec3(0, 0, 0), vec3(1, 2, 3),
    ));
  }
  assert.deepEqual(tracker.getLightningEvents().map((e) => e.lightningId), [2, 3]);

  // Hyperspace state, repeat, clear, and destruction clearing hyperspace.
  assert.equal(tracker.isInHyperspace('99'), false);
  tracker.applyPacket(msg('HyperspaceMessage', 2, i64('99')));
  tracker.applyPacket(msg('HyperspaceMessage', 2, i64('99')));
  assert.equal(tracker.isInHyperspace('99'), true);
  assert.equal(tracker.getHyperspaceState('99').count, 2);
  tracker.clearHyperspace('99');
  assert.equal(tracker.isInHyperspace('99'), false);

  tracker.applyPacket(msg('HyperspaceMessage', 2, i64('99')));
  tracker.applyPacket(msg('DestroyShipComponentMessage', 4, i64('99'), i32(4), f32(0.5)));
  tracker.applyPacket(msg('DestroyShipComponentMessage', 4, i64('99'), i32(7), f32(1.0)));
  assert.equal(tracker.isComponentDestroyed('99', 4), true);
  assert.equal(tracker.isComponentDestroyed('99', 5), false);
  assert.equal(tracker.getDestroyedComponents('99').length, 2);

  tracker.applyPacket(msg('DestroyShipMessage', 3, i64('99'), f32(0.9)));
  assert.equal(tracker.isShipDestroyed('99'), true);
  assert.equal(tracker.isInHyperspace('99'), false);
  approx(tracker.getDestroyedShip('99').severity, 0.9, 1e-6);

  // Unknown packet / null input are safely ignored.
  assert.equal(tracker.applyPacket(msg('UnknownMessage', 1)), false);
  assert.equal(tracker.apply(null), false);
  assert.equal(tracker.apply({ type: 'Other' }), false);

  const stats = tracker.getStats();
  assert.equal(stats.staleTransforms, 4);
  assert.equal(stats.ignored, 2);
  assert.ok(tracker.snapshot().destroyedShips.length === 1);

  tracker.reset();
  assert.equal(tracker.getShipTransform(7), null);
  assert.equal(tracker.getActiveMissiles().length, 0);
  assert.equal(tracker.getLightningEvents().length, 0);
  assert.equal(tracker.isShipDestroyed('99'), false);
  assert.deepEqual(tracker.getStats(), { applied: 0, staleTransforms: 0, ignored: 0 });
});
