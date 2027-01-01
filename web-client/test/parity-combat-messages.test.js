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
const u8 = (n) => { const b = Buffer.alloc(1); b.writeUInt8(n); return b; };
const i8 = (n) => { const b = Buffer.alloc(1); b.writeInt8(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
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

const PACKED_SCALE = Math.fround(8000 / 32767);
const unpack = (p) => Math.fround(p * PACKED_SCALE);

function approx(actual, expected, eps = 1e-5, label = '') {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: expected ${expected}, got ${actual}`);
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    `Expected LoginError('protocol') for ${label}`,
  );
}

// Deterministic xorshift32 PRNG for reproducible adversarial fuzzing.
function makeRng(seed = 0x5f3759df) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

const VALID_FIXTURES = [
  {
    name: 'CreateProjectileMessage',
    parser: parseCreateProjectileMessage,
    packet: () => msg(
      'CreateProjectileMessage',
      u16(421), i8(-3), i8(12), i8(-1),
      packedPos(4096, -2048, 32767),
      packedPos(-32768, 0, 16384),
      u32(0xdeadbeef),
    ),
    check(res) {
      assert.equal(res.type, 'CreateProjectileMessage');
      assert.equal(res.shipId, 421);
      assert.equal(res.weaponIndex, -3);
      assert.equal(res.projectileIndex, 12);
      assert.equal(res.targetedComponent, -1);
      approx(res.startPosition.x, unpack(4096), 1e-4, 'startX');
      approx(res.startPosition.y, unpack(-2048), 1e-4, 'startY');
      approx(res.startPosition.z, unpack(32767), 1e-4, 'startZ');
      approx(res.direction.x, unpack(-32768), 1e-4, 'dirX');
      assert.equal(res.direction.y, 0);
      approx(res.direction.z, unpack(16384), 1e-4, 'dirZ');
      assert.equal(res.syncStampLong, 0xdeadbeef);
    },
  },
  {
    name: 'CreateClientProjectileMessage',
    parser: parseCreateClientProjectileMessage,
    packet: () => msg(
      'CreateClientProjectileMessage',
      str('object/weapon/ranged/rifle/shared_rifle_e11.iff'),
      f32(10.5), f32(-2.25), f32(300.0),
      id64('1234567890123'),
      f32(55.75), f32(4.5), f32(310.25),
      f32(85.0), f32(2.5), u8(1), u32(0xff336699),
    ),
    check(res) {
      assert.equal(res.weaponObjectTemplateName, 'object/weapon/ranged/rifle/shared_rifle_e11.iff');
      assert.deepEqual(res.startLocation, { x: 10.5, y: -2.25, z: 300.0 });
      assert.equal(res.startCell, '1234567890123');
      assert.deepEqual(res.endLocation, { x: 55.75, y: 4.5, z: 310.25 });
      assert.equal(res.speed, 85.0);
      assert.equal(res.expiration, 2.5);
      assert.equal(res.trail, true);
      assert.equal(res.trailArgb, 0xff336699);
    },
  },
  {
    name: 'CreateClientProjectileObjectToObjectMessage',
    parser: parseCreateClientProjectileObjectToObjectMessage,
    // C++ addVariable order: weapon, sourceId, sourceHardpoint, targetId, targetHardpoint, startCell, speed, expiration, trail, trailArgb
    packet: () => msg(
      'CreateClientProjectileObjectToObjectMessage',
      str('object/weapon/ranged/pistol/shared_pistol_dl44.iff'),
      id64('100001'), str('muzzle'),
      id64('200002'), str('chest'),
      id64('300003'),
      f32(120.0), f32(1.75), u8(0), u32(0xaabbccdd),
    ),
    check(res) {
      assert.equal(res.sourceId, '100001');
      assert.equal(res.sourceHardpoint, 'muzzle');
      assert.equal(res.targetId, '200002');
      assert.equal(res.targetHardpoint, 'chest');
      assert.equal(res.startCell, '300003');
      assert.equal(res.speed, 120.0);
      assert.equal(res.expiration, 1.75);
      assert.equal(res.trail, false);
      assert.equal(res.trailArgb, 0xaabbccdd);
    },
  },
  {
    name: 'CreateClientProjectileObjectToLocationMessage',
    parser: parseCreateClientProjectileObjectToLocationMessage,
    // C++ addVariable order: weapon, sourceId, sourceHardpoint, startCell, targetLocation(Vector), speed, expiration, trail, trailArgb
    packet: () => msg(
      'CreateClientProjectileObjectToLocationMessage',
      str('object/weapon/ranged/carbine/shared_carbine_ee3.iff'),
      id64('400004'), str('barrel'),
      id64('500005'),
      vec3(1.5, 2.5, -3.5),
      f32(95.0), f32(3.0), u8(1), u32(0x11223344),
    ),
    check(res) {
      assert.equal(res.sourceId, '400004');
      assert.equal(res.sourceHardpoint, 'barrel');
      assert.equal(res.startCell, '500005');
      assert.deepEqual(res.targetLocation, { x: 1.5, y: 2.5, z: -3.5 });
      assert.equal(res.speed, 95.0);
      assert.equal(res.expiration, 3.0);
      assert.equal(res.trail, true);
      assert.equal(res.trailArgb, 0x11223344);
    },
  },
  {
    name: 'CreateClientProjectileLocationToObjectMessage',
    parser: parseCreateClientProjectileLocationToObjectMessage,
    // C++ addVariable order: weapon, startLocation(Vector), targetId, targetHardpoint, startCell, speed, expiration, trail, trailArgb
    packet: () => msg(
      'CreateClientProjectileLocationToObjectMessage',
      str('object/weapon/ranged/heavy/shared_launcher.iff'),
      vec3(-10.0, 5.0, 20.0),
      id64('600006'), str('root'),
      id64('700007'),
      f32(45.0), f32(6.25), u8(1), u32(0xffee0011),
    ),
    check(res) {
      assert.deepEqual(res.startLocation, { x: -10.0, y: 5.0, z: 20.0 });
      assert.equal(res.targetId, '600006');
      assert.equal(res.targetHardpoint, 'root');
      assert.equal(res.startCell, '700007');
      assert.equal(res.speed, 45.0);
      assert.equal(res.expiration, 6.25);
      assert.equal(res.trail, true);
      assert.equal(res.trailArgb, 0xffee0011);
    },
  },
  {
    name: 'SlowDownEffectMessage',
    parser: parseSlowDownEffectMessage,
    packet: () => msg(
      'SlowDownEffectMessage',
      id64('9001'), id64('9002'),
      f32(16.0), f32(0.75), f32(0.25), u32(0xcafebabe),
    ),
    check(res) {
      assert.equal(res.source, '9001');
      assert.equal(res.target, '9002');
      assert.equal(res.coneLength, 16.0);
      assert.equal(res.coneAngle, 0.75);
      assert.equal(res.slopeAngle, 0.25);
      assert.equal(res.expireTime, 0xcafebabe);
    },
  },
  {
    name: 'PlayClientEffectObjectMessage',
    parser: parsePlayClientEffectObjectMessage,
    packet: () => msg(
      'PlayClientEffectObjectMessage',
      str('clienteffect/combat_explosion_lair_large.cef'),
      str('head'),
      id64('555111'),
      str('burn_fx'),
    ),
    check(res) {
      assert.equal(res.effectName, 'clienteffect/combat_explosion_lair_large.cef');
      assert.equal(res.hardpoint, 'head');
      assert.equal(res.objectId, '555111');
      assert.equal(res.label, 'burn_fx');
    },
  },
  {
    name: 'PlayClientEffectLocMessage',
    parser: parsePlayClientEffectLocMessage,
    packet: () => msg(
      'PlayClientEffectLocMessage',
      str('clienteffect/healing_bacta_bomb.cef'),
      str('tatooine'),
      f32(-120.5), f32(12.0), f32(455.25),
      id64('0'),
      f32(0.5),
      str('area_heal'),
    ),
    check(res) {
      assert.equal(res.effectName, 'clienteffect/healing_bacta_bomb.cef');
      assert.equal(res.planet, 'tatooine');
      assert.deepEqual(res.location, { x: -120.5, y: 12.0, z: 455.25 });
      assert.equal(res.cell, '0');
      assert.equal(res.terrainDelta, 0.5);
      assert.equal(res.label, 'area_heal');
    },
  },
  {
    name: 'PlayClientEffectObjectTransformMessage',
    parser: parsePlayClientEffectObjectTransformMessage,
    packet: () => msg(
      'PlayClientEffectObjectTransformMessage',
      str('clienteffect/pt_spark.cef'),
      cat(quat(0, 0.5, 0, 0.8660254), vec3(3.0, 4.0, 5.0)),
      id64('888999'),
      str('spark_lbl'),
    ),
    check(res) {
      assert.equal(res.effectName, 'clienteffect/pt_spark.cef');
      assert.equal(res.transform.rotation.x, 0);
      assert.equal(res.transform.rotation.y, 0.5);
      assert.equal(res.transform.rotation.z, 0);
      approx(res.transform.rotation.w, 0.8660254, 1e-6, 'quat.w');
      assert.deepEqual(res.transform.position, { x: 3.0, y: 4.0, z: 5.0 });
      assert.equal(res.objectId, '888999');
      assert.equal(res.label, 'spark_lbl');
    },
  },
  {
    name: 'StopClientEffectObjectByLabelMessage',
    parser: parseStopClientEffectObjectByLabelMessage,
    packet: () => msg(
      'StopClientEffectObjectByLabelMessage',
      id64('555111'),
      str('burn_fx'),
      u8(1),
    ),
    check(res) {
      assert.equal(res.objectId, '555111');
      assert.equal(res.label, 'burn_fx');
      assert.equal(res.softTerminate, true);
    },
  },
  {
    name: 'PlayClientEventObjectMessage',
    parser: parsePlayClientEventObjectMessage,
    packet: () => msg(
      'PlayClientEventObjectMessage',
      str('sound/wep_laser_fire.snd'),
      str('muzzle'),
      id64('424242'),
    ),
    check(res) {
      assert.equal(res.eventName, 'sound/wep_laser_fire.snd');
      assert.equal(res.hardpoint, 'muzzle');
      assert.equal(res.objectId, '424242');
    },
  },
  {
    name: 'PlayClientEventLocMessage',
    parser: parsePlayClientEventLocMessage,
    packet: () => msg(
      'PlayClientEventLocMessage',
      str('combat_shot'),
      str('duracrete'),
      str('naboo'),
      f32(100.0), f32(20.0), f32(-50.0),
      id64('777'),
      f32(1.25),
    ),
    check(res) {
      assert.equal(res.eventSourceName, 'combat_shot');
      assert.equal(res.eventDestName, 'duracrete');
      assert.equal(res.planet, 'naboo');
      assert.deepEqual(res.location, { x: 100.0, y: 20.0, z: -50.0 });
      assert.equal(res.cell, '777');
      assert.equal(res.terrainDelta, 1.25);
    },
  },
  {
    name: 'PlayMusicMessage',
    parser: parsePlayMusicMessage,
    packet: () => msg(
      'PlayMusicMessage',
      str('sound/music_combat_intense.snd'),
      id64('123'),
      u32(2),
      u8(1),
    ),
    check(res) {
      assert.equal(res.musicName, 'sound/music_combat_intense.snd');
      assert.equal(res.sourceObjId, '123');
      assert.equal(res.playType, 2);
      assert.equal(res.loop, true);
    },
  },
  {
    name: 'PlayCutSceneMessage',
    parser: parsePlayCutSceneMessage,
    packet: () => msg(
      'PlayCutSceneMessage',
      str('cutscene/intro_mos_eisley.iff'),
    ),
    check(res) {
      assert.equal(res.cutSceneName, 'cutscene/intro_mos_eisley.iff');
    },
  },
];

test('exports all 14 combat message names', () => {
  assert.equal(COMBAT_MESSAGE_NAMES.length, 14);
  assert.deepEqual([...COMBAT_MESSAGE_NAMES], VALID_FIXTURES.map((f) => f.name));
});

test('all 14 decoders round-trip accurately via individual parser and dispatcher', () => {
  for (const fx of VALID_FIXTURES) {
    const pkt = fx.packet();
    const direct = fx.parser(pkt);
    const dispatched = parseCombatMessage(pkt);
    fx.check(direct);
    assert.deepEqual(dispatched, direct);
  }
});

test('every truncation length 0..len-1 throws LoginError(protocol) for all 14 messages', () => {
  for (const fx of VALID_FIXTURES) {
    const pkt = fx.packet();
    for (let len = 0; len < pkt.length; len += 1) {
      const slice = pkt.subarray(0, len);
      assertProtocolError(() => fx.parser(slice), `${fx.name} truncated to ${len}/${pkt.length}`);
      if (len >= 6) {
        assertProtocolError(() => parseCombatMessage(slice), `dispatch ${fx.name} truncated to ${len}/${pkt.length}`);
      } else {
        assertProtocolError(() => parseCombatMessage(slice), `dispatch header truncated to ${len}`);
      }
    }
  }
});

test('trailing bytes, wrong memberCount, wrong opcode, and non-buffer inputs are rejected', () => {
  for (const fx of VALID_FIXTURES) {
    const pkt = fx.packet();
    const withTrailing = cat(pkt, u8(0));
    assertProtocolError(() => fx.parser(withTrailing), `${fx.name} trailing byte`);
    assertProtocolError(() => parseCombatMessage(withTrailing), `dispatch ${fx.name} trailing byte`);

    const badMembers = Buffer.from(pkt);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    assertProtocolError(() => fx.parser(badMembers), `${fx.name} wrong memberCount`);
    assertProtocolError(() => parseCombatMessage(badMembers), `dispatch ${fx.name} wrong memberCount`);

    const badOpcode = Buffer.from(pkt);
    badOpcode.writeUInt32LE((badOpcode.readUInt32LE(2) ^ 1) >>> 0, 2);
    assertProtocolError(() => fx.parser(badOpcode), `${fx.name} wrong opcode`);
  }

  // Unknown opcode returns undefined from dispatcher.
  assert.equal(parseCombatMessage(msg('SomeUnknownMessage', u32(1))), undefined);

  // Non-Uint8Array inputs rejected.
  for (const bad of [null, undefined, 'abc', 123, {}]) {
    assertProtocolError(() => parseCombatMessage(bad), `dispatch non-buffer ${typeof bad}`);
    assertProtocolError(() => parsePlayCutSceneMessage(bad), `cutscene non-buffer ${typeof bad}`);
  }
});

test('strict bool and finite float validation reject invalid encodings', () => {
  // Invalid bool (>1) in StopClientEffectObjectByLabelMessage
  const badStop = msg('StopClientEffectObjectByLabelMessage', id64('1'), str('lbl'), u8(2));
  assertProtocolError(() => parseStopClientEffectObjectByLabelMessage(badStop), 'Stop bool=2');

  // Invalid bool (>1) in PlayMusicMessage
  const badMusic = msg('PlayMusicMessage', str('m'), id64('0'), u32(0), u8(255));
  assertProtocolError(() => parsePlayMusicMessage(badMusic), 'Music bool=255');

  // Invalid bool (>1) in CreateClientProjectileMessage
  const badProjBool = msg(
    'CreateClientProjectileMessage',
    str('w'), f32(0), f32(0), f32(0), id64('0'),
    f32(1), f32(1), f32(1), f32(10), f32(1), u8(7), u32(0),
  );
  assertProtocolError(() => parseCreateClientProjectileMessage(badProjBool), 'ClientProjectile bool=7');

  // NaN / Infinity in SlowDownEffectMessage
  const nanSlow = msg('SlowDownEffectMessage', id64('1'), id64('2'), f32(Number.NaN), f32(1), f32(1), u32(10));
  assertProtocolError(() => parseSlowDownEffectMessage(nanSlow), 'SlowDown NaN');

  const infSlow = msg('SlowDownEffectMessage', id64('1'), id64('2'), f32(1), f32(Number.POSITIVE_INFINITY), f32(1), u32(10));
  assertProtocolError(() => parseSlowDownEffectMessage(infSlow), 'SlowDown +Inf');

  // NaN in Transform quaternion
  const nanTransform = msg(
    'PlayClientEffectObjectTransformMessage',
    str('fx'),
    cat(quat(0, Number.NaN, 0, 1), vec3(0, 0, 0)),
    id64('1'),
    str('lbl'),
  );
  assertProtocolError(() => parsePlayClientEffectObjectTransformMessage(nanTransform), 'Transform quat NaN');
});

test('extended uint32 string prefix (65535) with huge length fails without allocating', () => {
  const bomb = msg('PlayCutSceneMessage', cat(u16(65535), u32(0xffffffff)));
  assertProtocolError(() => parsePlayCutSceneMessage(bomb), 'extended string bomb');
  assertProtocolError(() => parseCombatMessage(bomb), 'dispatch extended string bomb');
});

test('adversarial mutation fuzzing never crashes with unexpected exceptions', () => {
  const rng = makeRng(0x1337c0de);
  for (let trial = 0; trial < 200; trial += 1) {
    const fx = VALID_FIXTURES[rng() % VALID_FIXTURES.length];
    const buf = Buffer.from(fx.packet());
    const flips = 1 + (rng() % 3);
    for (let f = 0; f < flips; f += 1) {
      const idx = rng() % buf.length;
      buf[idx] ^= (1 + (rng() % 255)) & 0xff;
    }
    try {
      const parsed = parseCombatMessage(buf);
      assert.ok(parsed === undefined || (parsed && COMBAT_MESSAGE_NAMES.includes(parsed.type)));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected error: ${err}`);
    }
  }
  // Pure random garbage buffers of sizes 0..128.
  for (let i = 0; i < 200; i += 1) {
    const len = rng() % 129;
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) buf[j] = rng() & 0xff;
    try {
      const parsed = parseCombatMessage(buf);
      assert.ok(parsed === undefined || (parsed && COMBAT_MESSAGE_NAMES.includes(parsed.type)));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected error: ${err}`);
    }
  }
});

test('CombatEffectTracker manages bounded projectiles, labeled effects, music, and cutscenes', () => {
  const tracker = new CombatEffectTracker({ maxProjectiles: 3, maxEffects: 3, maxSlowDowns: 2 });

  // Bounded projectiles (oldest evicted).
  for (let i = 1; i <= 5; i += 1) {
    tracker.apply(parseCreateClientProjectileMessage(msg(
      'CreateClientProjectileMessage',
      str(`w${i}`), f32(i), f32(0), f32(0), id64('0'),
      f32(10), f32(0), f32(0), f32(50), f32(i), u8(1), u32(0xffffffff),
    )));
  }
  assert.deepEqual(
    tracker.getActiveProjectiles().map((p) => p.weaponObjectTemplateName),
    ['w3', 'w4', 'w5'],
  );

  // Advance expires w3 (expiration 3) and w4 (expiration 4), leaving w5 (expiration 5).
  assert.equal(tracker.advance(4.0), 2);
  assert.deepEqual(
    tracker.getActiveProjectiles().map((p) => p.weaponObjectTemplateName),
    ['w5'],
  );

  // Labeled effects with stop-by-label (and unlabeled effects are not retained).
  tracker.applyPacket(msg('PlayClientEffectObjectMessage', str('fx1'), str(''), id64('10'), str('')));
  assert.equal(tracker.getActiveEffects().length, 0);

  tracker.applyPacket(msg('PlayClientEffectObjectMessage', str('fx1'), str('hp1'), id64('10'), str('a')));
  tracker.applyPacket(msg('PlayClientEffectObjectTransformMessage', str('fx2'), cat(quat(0, 0, 0, 1), vec3(1, 2, 3)), id64('10'), str('b')));
  tracker.applyPacket(msg('PlayClientEffectLocMessage', str('fx3'), str('tatooine'), f32(4), f32(5), f32(6), id64('0'), f32(0), str('c')));
  assert.equal(tracker.getActiveEffects().length, 3);

  // Adding a 4th evicts the oldest ('a').
  tracker.applyPacket(msg('PlayClientEffectObjectMessage', str('fx4'), str('hp2'), id64('20'), str('d')));
  assert.equal(tracker.getObjectEffect('10', 'a'), null);
  assert.equal(tracker.getActiveEffects().length, 3);

  // Stop by label removes only matching object+label.
  const stopRes = tracker.applyPacket(msg('StopClientEffectObjectByLabelMessage', id64('10'), str('b'), u8(1)));
  assert.equal(stopRes.stopped, true);
  assert.equal(stopRes.softTerminate, true);
  assert.equal(tracker.getObjectEffect('10', 'b'), null);
  assert.equal(tracker.getActiveEffects().length, 2);

  // Stopping non-existent label reports stopped: false.
  assert.equal(
    tracker.applyPacket(msg('StopClientEffectObjectByLabelMessage', id64('10'), str('missing'), u8(0))).stopped,
    false,
  );

  // Active music & clear on empty string.
  tracker.applyPacket(msg('PlayMusicMessage', str('sound/music_a.snd'), id64('1'), u32(1), u8(1)));
  assert.deepEqual(tracker.getActiveMusic(), {
    musicName: 'sound/music_a.snd',
    sourceObjId: '1',
    playType: 1,
    loop: true,
  });
  tracker.applyPacket(msg('PlayMusicMessage', str(''), id64('0'), u32(0), u8(0)));
  assert.equal(tracker.getActiveMusic(), null);

  // Active cutscene & clear on empty string.
  tracker.applyPacket(msg('PlayCutSceneMessage', str('cutscene/a.iff')));
  assert.deepEqual(tracker.getActiveCutscene(), { cutSceneName: 'cutscene/a.iff' });
  tracker.applyPacket(msg('PlayCutSceneMessage', str('')));
  assert.equal(tracker.getActiveCutscene(), null);

  // Clear resets everything.
  tracker.clear();
  assert.deepEqual(tracker.getSnapshot(), {
    projectiles: [],
    effects: [],
    slowDowns: [],
    music: null,
    cutscene: null,
    lastEvent: null,
  });
});

test('CombatEffectTracker returns detached snapshots and validates constructor limits', () => {
  assert.throws(() => new CombatEffectTracker({ maxProjectiles: 0 }), RangeError);
  assert.throws(() => new CombatEffectTracker({ maxEffects: -1 }), RangeError);

  const tracker = new CombatEffectTracker();
  tracker.applyPacket(msg('PlayClientEffectObjectMessage', str('fx'), str('hp'), id64('1'), str('lbl')));
  const snap = tracker.getSnapshot();
  snap.effects[0].effectName = 'mutated';
  assert.equal(tracker.getObjectEffect('1', 'lbl').effectName, 'fx');
});
