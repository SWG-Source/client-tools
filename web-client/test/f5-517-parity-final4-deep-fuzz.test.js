import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, Reader, opcode } from '../lib/login.js';
import * as w4 from '../lib/parity/controller-wave4.js';
import * as misc from '../lib/parity/client-misc-messages.js';
import * as w5 from '../lib/parity/controller-wave5.js';
import * as w6 from '../lib/parity/controller-wave6.js';
import { encodeIncubatorCancel } from '../lib/parity/controller-wave7.js';

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const UINT32_MAX = 0xffffffff;

const BAD_OBJECTS = [null, undefined, 0, 1, NaN, 'str', true, false, [], Symbol('x'), () => {}];
const BAD_OBJECTS_NO_UNDEF = BAD_OBJECTS.filter(v => v !== undefined);
const BAD_IDS = [
  true,
  false,
  '',
  '   ',
  '0x10',
  '0b10',
  '0o10',
  '+1',
  '-0',
  '00',
  '01',
  '1e5',
  ' 1',
  '1 ',
  '1\n',
  '9'.repeat(100000),
  '-' + '9'.repeat(100000),
  [],
  [1],
  { valueOf: () => 1 },
  Symbol('id'),
  NaN,
  Infinity,
  -Infinity,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  Number.MIN_SAFE_INTEGER - 1,
  null,
  undefined,
  '9223372036854775808',
  '-9223372036854775809',
  INT64_MAX + 1n,
  INT64_MIN - 1n,
];
const BAD_FLOATS = [NaN, Infinity, -Infinity, 1e39, -1e39, 3.5e38, -3.5e38, Number.MAX_VALUE, -Number.MAX_VALUE, '1', null, undefined, true, {}];
const BAD_STRINGS = [null, undefined, 123, true, [], {}, Symbol('s'), '\ud800', '\udc00', 'abc\ud800xyz', 'xyz\udc00'];
const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'];

function assertLoginError(fn, expectedCode, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === expectedCode,
    `expected LoginError('${expectedCode}') for ${label}`,
  );
}

// Deterministic Mulberry32 PRNG.
function createMulberry32(seed) {
  let a = seed >>> 0;
  const nextU32 = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    u32: nextU32,
    range: (min, max) => min + (nextU32() % (max - min + 1)),
    i32: () => nextU32() | 0,
    u16: () => nextU32() & 0xffff,
    u8: () => nextU32() & 0xff,
    i8: () => (nextU32() & 0xff) - 128,
    bool: () => (nextU32() & 1) === 1,
    f32() {
      // Avoid NaN/Inf bit patterns while spanning normals, subnormals, negatives, and -0/0.
      let bits = nextU32();
      if ((bits & 0x7f800000) === 0x7f800000) bits &= 0x7f7fffff;
      const b = Buffer.allocUnsafe(4);
      b.writeUInt32LE(bits, 0);
      return Math.fround(b.readFloatLE(0));
    },
    id() {
      const mode = nextU32() % 5;
      if (mode === 0) return '0';
      if (mode === 1) return INT64_MAX.toString();
      if (mode === 2) return INT64_MIN.toString();
      const hi = BigInt(nextU32() | 0);
      const lo = BigInt(nextU32());
      return ((hi << 32n) | lo).toString();
    },
    str(maxLen = 24) {
      const len = nextU32() % (maxLen + 1);
      const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789/_- Ωé中';
      let s = '';
      for (let i = 0; i < len; i += 1) {
        if ((nextU32() & 31) === 0 && i + 1 < len) {
          s += '🚀';
          i += 1;
        } else {
          s += alphabet[nextU32() % alphabet.length];
        }
      }
      return s;
    },
    vec() {
      return { x: this.f32(), y: this.f32(), z: this.f32() };
    },
    quat() {
      return { x: this.f32(), y: this.f32(), z: this.f32(), w: this.f32() };
    },
    bytes(len) {
      const b = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i += 1) b[i] = nextU32() & 0xff;
      return b;
    },
  };
}

function makeOffsetView(buf, padBefore = 7, padAfter = 5) {
  const backing = new Uint8Array(padBefore + buf.length + padAfter);
  backing.fill(0xa5);
  backing.set(buf, padBefore);
  return new Uint8Array(backing.buffer, backing.byteOffset + padBefore, buf.length);
}

function makeNullProto(obj) {
  return Object.assign(Object.create(null), obj);
}

function normalizeValue(v) {
  if (typeof v === 'number' && Object.is(v, -0)) return 0;
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = normalizeValue(val);
    return out;
  }
  return v;
}

test('1. requireObject guards all encode* functions, nested objects, arrays, and sparse holes', () => {
  const w4Encoders = [
    ['encodeCombatAction', w4.encodeCombatAction],
    ['encodeCombatDamage', w4.encodeCombatDamage],
    ['encodeOpponentInfo', w4.encodeOpponentInfo],
    ['encodeMissionRemoveRequest', w4.encodeMissionRemoveRequest],
    ['encodeMissionRemoveResponse', w4.encodeMissionRemoveResponse],
    ['encodeMissionCreateResponse', w4.encodeMissionCreateResponse],
    ['encodeNextStageReady', w4.encodeNextStageReady],
    ['encodeExperimentResult', w4.encodeExperimentResult],
    ['encodeNextCraftingStageResult', w4.encodeNextCraftingStageResult],
    ['encodeModData', w4.encodeModData],
    ['encodeCancelMod', w4.encodeCancelMod],
    ['encodeSetCurrentQuest', w4.encodeSetCurrentQuest],
    ['encodeIncubatorCommit', w4.encodeIncubatorCommit],
    ['encodeIncubatorCancel(w7->w4)', encodeIncubatorCancel],
    ['encodeShipDamageMessage', w4.encodeShipDamageMessage],
    ['encodeLightningHitShip', w4.encodeLightningHitShip],
    ['encodeEnvironmentHitShip', w4.encodeEnvironmentHitShip],
    ['encodeUiPlayEffect', w4.encodeUiPlayEffect],
    ['encodeGroupLaunchInviteResponse', w4.encodeGroupLaunchInviteResponse],
    ['encodeSlowDownEffect', w4.encodeSlowDownEffect],
    ['encodeShipStopFiring', w4.encodeShipStopFiring],
    ['encodeSpaceMiningSaleOpen', w4.encodeSpaceMiningSaleOpen],
    ['encodeStaticLootItemData', w4.encodeStaticLootItemData],
  ];
  for (const [name, fn] of w4Encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `w4.${name}(${String(bad)})`);
    }
  }

  // client-misc-messages: defaulted object-arg encoders reject non-objects (undefined uses default {}).
  const miscEncoders = [
    ['encodeExpertiseRequestMessage', misc.encodeExpertiseRequestMessage],
    ['encodeRequestCategoriesMessage', misc.encodeRequestCategoriesMessage],
    ['encodeSearchKnowledgeBaseMessage', misc.encodeSearchKnowledgeBaseMessage],
    ['encodeGetArticleMessage', misc.encodeGetArticleMessage],
    ['encodeVerifyPlayerNameMessage', misc.encodeVerifyPlayerNameMessage],
  ];
  for (const [name, fn] of miscEncoders) {
    for (const bad of BAD_OBJECTS_NO_UNDEF) {
      assertLoginError(() => fn(bad), 'invalid', `misc.${name}(${String(bad)})`);
    }
  }

  const w5Encoders = [
    ['encodeHarvesterListen', w5.encodeHarvesterListen],
    ['encodeHarvesterStopListening', w5.encodeHarvesterStopListening],
    ['encodeHarvesterGetResourceData', w5.encodeHarvesterGetResourceData],
    ['encodeAnimationAction', w5.encodeAnimationAction],
    ['encodeCancelCraftingSession', w5.encodeCancelCraftingSession],
    ['encodeRestartCraftingSession', w5.encodeRestartCraftingSession],
    ['encodeGetWaypointForObject', w5.encodeGetWaypointForObject],
    ['encodeClientLookAtTarget', w5.encodeClientLookAtTarget],
    ['encodeMusicFlourish', w5.encodeMusicFlourish],
    ['encodeCraftingSessionEnded', w5.encodeCraftingSessionEnded],
    ['encodeBiographyRetrieved', w5.encodeBiographyRetrieved],
    ['encodeIncubatorStart', w5.encodeIncubatorStart],
    ['encodeClientLookAtTargetComponent', w5.encodeClientLookAtTargetComponent],
    ['encodeSpaceTerminalRequest', w5.encodeSpaceTerminalRequest],
    ['encodeSpaceTerminalResponse', w5.encodeSpaceTerminalResponse],
    ['encodeDroidCommandProgramming', w5.encodeDroidCommandProgramming],
    ['encodeAskGroupMemberToLaunchIntoSpace', w5.encodeAskGroupMemberToLaunchIntoSpace],
    ['encodeRelayGroupLaunchAnswer', w5.encodeRelayGroupLaunchAnswer],
    ['encodeGroupOpenLotteryWindow', w5.encodeGroupOpenLotteryWindow],
    ['encodeGroupCloseLotteryWindow', w5.encodeGroupCloseLotteryWindow],
    ['encodeGroupLotteryWindowHeartbeat', w5.encodeGroupLotteryWindowHeartbeat],
    ['encodeSetCurrentWorkingSkill', w5.encodeSetCurrentWorkingSkill],
    ['encodeSetProfessionTemplate', w5.encodeSetProfessionTemplate],
    ['encodeOpenCustomizationWindow', w5.encodeOpenCustomizationWindow],
  ];
  for (const [name, fn] of w5Encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `w5.${name}(${String(bad)})`);
    }
  }

  const w6Encoders = [
    ['encodeTransferObjectToCell', w6.encodeTransferObjectToCell],
    ['encodeAttachScript', w6.encodeAttachScript],
    ['encodeDetachScript', w6.encodeDetachScript],
    ['encodeSetAttribute', w6.encodeSetAttribute],
    ['encodeSetMaxAttribute', w6.encodeSetMaxAttribute],
    ['encodeSetMentalState', w6.encodeSetMentalState],
    ['encodeSetMentalStateToward', w6.encodeSetMentalStateToward],
    ['encodeSetCover', w6.encodeSetCover],
    ['encodeSetMaxMentalState', w6.encodeSetMaxMentalState],
    ['encodeSetLocomotion', w6.encodeSetLocomotion],
    ['encodeSetAutoAttack', w6.encodeSetAutoAttack],
    ['encodeSetMaxHitPoints', w6.encodeSetMaxHitPoints],
    ['encodeSetInvulnerable', w6.encodeSetInvulnerable],
    ['encodeSetCombatAttitude', w6.encodeSetCombatAttitude],
    ['encodeAddPlayerToSpawnQueue', w6.encodeAddPlayerToSpawnQueue],
    ['encodeRemovePlayerFromSpawnQueue', w6.encodeRemovePlayerFromSpawnQueue],
    ['encodeAboutToHyperspace', w6.encodeAboutToHyperspace],
    ['encodeAddIgnoreIntersect', w6.encodeAddIgnoreIntersect],
    ['encodeRemoveIgnoreIntersect', w6.encodeRemoveIgnoreIntersect],
    ['encodeHyperspaceOrientAndLock', w6.encodeHyperspaceOrientAndLock],
    ['encodeInviteGroupToLaunchSpace', w6.encodeInviteGroupToLaunchSpace],
    ['encodeShowLootBox', w6.encodeShowLootBox],
    ['encodeOpenRatingWindow', w6.encodeOpenRatingWindow],
    ['encodeRatingFinished', w6.encodeRatingFinished],
  ];
  for (const [name, fn] of w6Encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `w6.${name}(${String(bad)})`);
    }
  }

  // Nested objects & array element callbacks + sparse arrays.
  const baseAttacker = {
    id: '1', weapon: '2', endPosture: 0, trailBits: 0, clientEffectId: 0,
    actionNameCrc: 0, useLocation: true, targetLocation: { x: 0, y: 0, z: 0 }, targetCell: '3',
  };
  for (const bad of BAD_OBJECTS) {
    assertLoginError(() => w4.encodeCombatAction({ actionId: 1, attacker: bad, defenders: [] }), 'invalid', 'combatAction.attacker');
    assertLoginError(() => w4.encodeCombatAction({ actionId: 1, attacker: baseAttacker, defenders: [bad] }), 'invalid', 'combatAction.defenders[0]');
    assertLoginError(() => w4.encodeCombatAction({ actionId: 1, attacker: { ...baseAttacker, targetLocation: bad }, defenders: [] }), 'invalid', 'combatAction.targetLocation');
    assertLoginError(() => w4.encodeCombatDamage({ actionId: 1, defenderId: '1', attributes: [bad] }), 'invalid', 'combatDamage.attributes[0]');
    assertLoginError(() => w4.encodeShipDamageMessage({ attackerNetworkId: '1', attackerPosition: bad, damageTotal: 1 }), 'invalid', 'shipDamage.attackerPosition');
    assertLoginError(() => w5.encodeSpaceTerminalResponse({ terminals: [bad] }), 'invalid', 'spaceTerminal.terminals[0]');
    assertLoginError(() => w6.encodeTransferObjectToCell({ cellId: '1', rotation: bad, position: { x: 0, y: 0, z: 0 } }), 'invalid', 'transfer.rotation');
    assertLoginError(() => w6.encodeTransferObjectToCell({ cellId: '1', rotation: { x: 0, y: 0, z: 0, w: 1 }, position: bad }), 'invalid', 'transfer.position');
    assertLoginError(() => w6.encodeAboutToHyperspace({ sceneName: 'space_naboo', position: bad }), 'invalid', 'aboutToHyperspace.position');
  }

  // Sparse arrays must fail closed with LoginError('invalid'), never raw TypeError.
  const sparse1 = new Array(1);
  const sparse3 = [{ attribute: 0, value: 1 }, , { attribute: 1, value: 2 }]; // eslint-disable-line no-sparse-arrays
  assertLoginError(() => w4.encodeCombatAction({ actionId: 1, attacker: baseAttacker, defenders: sparse1 }), 'invalid', 'combatAction sparse defenders');
  assertLoginError(() => w4.encodeCombatDamage({ actionId: 1, defenderId: '1', attributes: sparse1 }), 'invalid', 'combatDamage sparse attributes');
  assertLoginError(() => w4.encodeCombatDamage({ actionId: 1, defenderId: '1', attributes: sparse3 }), 'invalid', 'combatDamage hole attributes');
  assertLoginError(() => w4.encodeStaticLootItemData({ items: sparse1 }), 'invalid', 'staticLoot sparse items');
  assertLoginError(() => misc.encodeExpertiseRequestMessage({ addExpertisesList: sparse1, clearAllExpertisesFirst: false }), 'invalid', 'expertise sparse list');
  assertLoginError(() => w5.encodeSpaceTerminalResponse({ terminals: sparse1 }), 'invalid', 'spaceTerminal sparse terminals');
  assertLoginError(() => w5.encodeDroidCommandProgramming({ commands: sparse1, chipsToAdd: [], chipsToRemove: [], droidControlDevice: '1' }), 'invalid', 'droid sparse commands');
  assertLoginError(() => w5.encodeDroidCommandProgramming({ commands: [], chipsToAdd: sparse1, chipsToRemove: [], droidControlDevice: '1' }), 'invalid', 'droid sparse chipsToAdd');
  assertLoginError(() => w5.encodeDroidCommandProgramming({ commands: [], chipsToAdd: [], chipsToRemove: sparse1, droidControlDevice: '1' }), 'invalid', 'droid sparse chipsToRemove');
  assertLoginError(() => w6.encodeShowLootBox({ items: sparse1 }), 'invalid', 'showLootBox sparse items');
});

test('2. strict NetworkId validation rejects sloppy BigInt coercions and DoS digit strings across all 4 modules', () => {
  for (const bad of BAD_IDS) {
    assertLoginError(() => w4.encodeOpponentInfo({ opponentId: bad, health: 1, action: 1, mind: 1 }), 'invalid', `w4 id ${String(bad).slice(0, 24)}`);
    if (bad !== undefined) {
      assertLoginError(() => misc.encodeVerifyPlayerNameMessage({ playerName: 'Luke', sourceNetworkId: bad }), 'invalid', `misc id ${String(bad).slice(0, 24)}`);
    }
    assertLoginError(() => w5.encodeHarvesterListen({ id: bad }), 'invalid', `w5 id ${String(bad).slice(0, 24)}`);
    assertLoginError(() => w6.encodeAddIgnoreIntersect({ id: bad }), 'invalid', `w6 id ${String(bad).slice(0, 24)}`);
  }
  // Verify documented default sourceNetworkId = '0' when omitted/undefined.
  assert.equal(misc.parseVerifyPlayerNameMessage(misc.encodeVerifyPlayerNameMessage({ playerName: 'Luke' })).sourceNetworkId, '0');

  // Valid bigint, safe integer, and canonical boundary strings must succeed.
  for (const valid of [0, -0, 42, -42, 0n, INT64_MIN, INT64_MAX, '0', INT64_MIN.toString(), INT64_MAX.toString()]) {
    const expected = BigInt(valid).toString();
    assert.equal(w4.parseOpponentInfo(w4.encodeOpponentInfo({ opponentId: valid, health: 1, action: 2, mind: 3 })).opponentId, expected);
    assert.equal(misc.parseVerifyPlayerNameMessage(misc.encodeVerifyPlayerNameMessage({ playerName: 'Leia', sourceNetworkId: valid })).sourceNetworkId, expected);
    assert.equal(w5.parseHarvesterListen(w5.encodeHarvesterListen({ id: valid })).id, expected);
    assert.equal(w6.parseAddIgnoreIntersect(w6.encodeAddIgnoreIntersect({ id: valid })).id, expected);
  }
});

test('3. float32 overflow, NaN/Inf, integer range, and lone-surrogate rejection across all 4 modules', () => {
  for (const bad of BAD_FLOATS) {
    assertLoginError(() => w4.encodeModData({ modCrc: 1, value: bad }), 'invalid', `w4.encodeModData(${bad})`);
    assertLoginError(() => w4.encodeSlowDownEffect({ targetId: '1', coneLength: bad, coneAngle: 1, slopeAngle: 1, expireTime: 1 }), 'invalid', `w4.slowDown(${bad})`);
    assertLoginError(() => w6.encodeSetMentalState({ mentalState: 0, value: bad }), 'invalid', `w6.mentalState(${bad})`);
    assertLoginError(() => w6.encodeTransferObjectToCell({ cellId: '1', rotation: { x: 0, y: 0, z: 0, w: bad }, position: { x: 0, y: 0, z: 0 } }), 'invalid', `w6.quat(${bad})`);
  }

  // Integer range checks.
  for (const bad of [-1, 256, 1.5, NaN, Infinity, '1', null, true]) {
    assertLoginError(() => w4.encodeMissionRemoveRequest({ missionObjectId: '1', terminalId: '2', sequenceId: bad }), 'invalid', `w4 u8 ${bad}`);
    assertLoginError(() => w5.encodeCancelCraftingSession({ sequenceId: bad }), 'invalid', `w5 u8 ${bad}`);
  }
  for (const bad of [-129, 128, 1.5, NaN, '0', null]) {
    assertLoginError(() => w4.encodeLightningHitShip({ lightningId: 1, side: bad, damage: 1 }), 'invalid', `w4 i8 ${bad}`);
    assertLoginError(() => w6.encodeSetLocomotion({ locomotion: bad }), 'invalid', `w6 i8 ${bad}`);
  }
  for (const bad of [-1, 0x10000, 1.5, NaN, '1', null]) {
    assertLoginError(() => w4.encodeOpponentInfo({ opponentId: '1', health: bad, action: 0, mind: 0 }), 'invalid', `w4 u16 ${bad}`);
  }
  for (const bad of [-1, UINT32_MAX + 1, 1.5, NaN, '1', null]) {
    assertLoginError(() => w4.encodeCancelMod({ value: bad }), 'invalid', `w4 u32 ${bad}`);
    assertLoginError(() => w6.encodeAddPlayerToSpawnQueue({ playerId: '1', spawnTime: bad }), 'invalid', `w6 u32 ${bad}`);
  }
  for (const bad of [INT32_MIN - 1, INT32_MAX + 1, 1.5, NaN, '1', null]) {
    assertLoginError(() => w4.encodeShipStopFiring({ weaponIndex: bad }), 'invalid', `w4 i32 ${bad}`);
    assertLoginError(() => w5.encodeMusicFlourish({ value: bad }), 'invalid', `w5 i32 ${bad}`);
    assertLoginError(() => w6.encodeSetCover({ value: bad }), 'invalid', `w6 i32 ${bad}`);
  }

  // Well-formed string checks (lone UTF-16 surrogates rejected in all 4 modules).
  for (const bad of BAD_STRINGS) {
    assertLoginError(() => w4.encodeUiPlayEffect({ id: '1', text: bad }), 'invalid', `w4 text ${String(bad)}`);
    assertLoginError(() => w4.encodeStaticLootItemData({ items: [bad] }), 'invalid', `w4 wide ${String(bad)}`);
    if (bad !== undefined) {
      assertLoginError(() => misc.encodeRequestCategoriesMessage({ language: bad }), 'invalid', `misc text ${String(bad)}`);
      assertLoginError(() => misc.encodeSearchKnowledgeBaseMessage({ searchString: bad, language: 'en' }), 'invalid', `misc wide ${String(bad)}`);
    }
    assertLoginError(() => misc.encodeVerifyPlayerNameMessage({ playerName: bad, sourceNetworkId: '1' }), 'invalid', `misc wide playerName ${String(bad)}`);
    assertLoginError(() => w5.encodeAnimationAction({ text: bad }), 'invalid', `w5 text ${String(bad)}`);
    assertLoginError(() => w5.encodeBiographyRetrieved({ characterId: '1', biography: bad }), 'invalid', `w5 wide ${String(bad)}`);
    assertLoginError(() => w6.encodeAttachScript({ text: bad }), 'invalid', `w6 text ${String(bad)}`);
  }
});

test('4. prototype-key dispatch safety and null-prototype encoder input support', () => {
  const empty = Buffer.alloc(0);
  for (const key of PROTO_KEYS) {
    assert.equal(w4.parseControllerWave4Payload(key, empty), null, `w4 dispatch ${key}`);
    assert.equal(w5.parseControllerWave5Payload(key, empty), null, `w5 dispatch ${key}`);
    assert.equal(w6.parseControllerWave6Payload(key, empty), null, `w6 dispatch ${key}`);
    assert.equal(Object.hasOwn(misc.CLIENT_MISC_OPCODES, key), false, `misc opcode ${key}`);
  }

  // Null-prototype message objects encode/decode cleanly.
  const pkt4 = w4.encodeCombatAction(makeNullProto({
    actionId: 5,
    attacker: makeNullProto({
      id: '10', weapon: '20', endPosture: 1, trailBits: 2, clientEffectId: 3,
      actionNameCrc: -7, useLocation: true,
      targetLocation: makeNullProto({ x: 1, y: 2, z: 3 }), targetCell: '30',
    }),
    defenders: [makeNullProto({ id: '40', endPosture: 0, defense: 1, clientEffectId: 0, hitLocation: 2, damageAmount: 55 })],
  }));
  assert.equal(w4.parseCombatAction(pkt4).actionId, 5);
  assert.equal(misc.parseGetArticleMessage(misc.encodeGetArticleMessage(makeNullProto({ id: 'A1', language: 'en' }))).id, 'A1');
  assert.equal(w5.parseSpaceTerminalResponse(w5.encodeSpaceTerminalResponse(makeNullProto({ terminals: [makeNullProto({ id: '9', name: 'coronet' })] }))).terminals[0].name, 'coronet');
  assert.equal(w6.parseTransferObjectToCell(w6.encodeTransferObjectToCell(makeNullProto({
    cellId: '7',
    rotation: makeNullProto({ x: 0, y: 0, z: 0, w: 1 }),
    position: makeNullProto({ x: 4, y: 5, z: 6 }),
  }))).cellId, '7');
});

test('5. strict Uint8Array views (non-zero byteOffset, reject fakes/DataView/TypedArrays) & remaining-bytes budget checks', () => {
  const w4Pkt = w4.encodeOpponentInfo({ opponentId: '123', health: 100, action: 200, mind: 300 });
  const miscPkt = misc.encodeHeartBeat();
  const w5Pkt = w5.encodeHarvesterListen({ id: '456' });
  const w6Pkt = w6.encodeSetCover({ value: 2 });

  const checks = [
    ['w4', w4.parseOpponentInfo, w4Pkt],
    ['misc', misc.parseClientMiscMessage, miscPkt],
    ['w5', w5.parseHarvesterListen, w5Pkt],
    ['w6', w6.parseSetCover, w6Pkt],
  ];

  for (const [label, parse, pkt] of checks) {
    // Valid non-zero byteOffset plain Uint8Array surrounded by 0xA5 sentinel bytes.
    const view = makeOffsetView(pkt, 9, 11);
    assert.ok(view.byteOffset > 0);
    assert.ok(parse(view), `${label} offset Uint8Array`);

    // Fake { buffer, byteOffset, byteLength }, DataView, other TypedArrays, and primitives must fail.
    const fake = { buffer: view.buffer, byteOffset: view.byteOffset, byteLength: view.byteLength };
    const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
    const paddedLen = Math.ceil(pkt.length / 4) * 4;
    const i32View = new Int32Array(new ArrayBuffer(paddedLen));
    const u16View = new Uint16Array(new ArrayBuffer(Math.ceil(pkt.length / 2) * 2));
    for (const bad of [fake, dv, i32View, u16View, new Float32Array(4), null, undefined, 'bytes', [], 123]) {
      assertLoginError(() => parse(bad), 'protocol', `${label} reject ${bad?.constructor?.name ?? String(bad)}`);
    }
  }

  // Pre-allocation remaining-bytes budget bombs (count=1024 with 0 payload bytes).
  const bombU16 = (prefixBytes, count = 1024) => {
    const b = Buffer.alloc(prefixBytes + 2);
    b.writeUInt16LE(count, prefixBytes);
    return b;
  };
  const bombI32 = (count = 1024) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(count, 0);
    return b;
  };
  const bombMiscArr = (name, memberCount, count = 1024) => {
    const b = Buffer.alloc(10);
    b.writeUInt16LE(memberCount, 0);
    b.writeUInt32LE(opcode(name), 2);
    b.writeUInt32LE(count, 6);
    return b;
  };

  // CM_combatAction: 4+8+8+1+1+1+4+1 = 28 bytes before u16 defender count.
  assertLoginError(() => w4.parseCombatAction(bombU16(28, 1024)), 'protocol', 'w4 CM_combatAction budget');
  assertLoginError(() => w4.parseCombatAction(Buffer.concat([bombU16(28, 1), Buffer.alloc(13)])), 'protocol', 'w4 CM_combatAction 13B < 14B');
  // CM_combatDamage: 2+8 = 10 bytes before u16 attribute count.
  assertLoginError(() => w4.parseCombatDamage(bombU16(10, 1024)), 'protocol', 'w4 CM_combatDamage budget');
  assertLoginError(() => w4.parseCombatDamage(Buffer.concat([bombU16(10, 1), Buffer.alloc(7)])), 'protocol', 'w4 CM_combatDamage 7B < 8B');
  // CM_staticLootItemData: i32 count, min 4 bytes each.
  assertLoginError(() => w4.parseStaticLootItemData(bombI32(1024)), 'protocol', 'w4 CM_staticLootItemData budget');
  assertLoginError(() => w4.parseStaticLootItemData(Buffer.concat([bombI32(1), Buffer.alloc(3)])), 'protocol', 'w4 CM_staticLootItemData 3B < 4B');
  // ExpertiseRequestMessage & CreateClientPathMessage.
  assertLoginError(() => misc.parseExpertiseRequestMessage(bombMiscArr('ExpertiseRequestMessage', 3, 1024)), 'protocol', 'misc ExpertiseRequestMessage budget');
  assertLoginError(() => misc.parseCreateClientPathMessage(bombMiscArr('CreateClientPathMessage', 2, 1024)), 'protocol', 'misc CreateClientPathMessage budget');
  assertLoginError(() => misc.parseCreateClientPathMessage(Buffer.concat([bombMiscArr('CreateClientPathMessage', 2, 1), Buffer.alloc(11)])), 'protocol', 'misc CreateClientPathMessage 11B < 12B');
  // CM_spaceTerminalResponse: min 10 bytes each.
  assertLoginError(() => w5.parseSpaceTerminalResponse(bombI32(1024)), 'protocol', 'w5 CM_spaceTerminalResponse budget');
  assertLoginError(() => w5.parseSpaceTerminalResponse(Buffer.concat([bombI32(1), Buffer.alloc(9)])), 'protocol', 'w5 CM_spaceTerminalResponse 9B < 10B');
  // CM_droidCommandProgramming: commands (min 2B), chipsToAdd (min 8B), chipsToRemove (min 8B).
  assertLoginError(() => w5.parseDroidCommandProgramming(bombI32(1024)), 'protocol', 'w5 droid commands budget');
  assertLoginError(() => w5.parseDroidCommandProgramming(Buffer.concat([bombI32(0), bombI32(1024)])), 'protocol', 'w5 droid chipsToAdd budget');
  assertLoginError(() => w5.parseDroidCommandProgramming(Buffer.concat([bombI32(0), bombI32(0), bombI32(1024)])), 'protocol', 'w5 droid chipsToRemove budget');
  // CM_showLootBox: min 8 bytes each.
  assertLoginError(() => w6.parseShowLootBox(bombI32(1024)), 'protocol', 'w6 CM_showLootBox budget');
  assertLoginError(() => w6.parseShowLootBox(Buffer.concat([bombI32(1), Buffer.alloc(7)])), 'protocol', 'w6 CM_showLootBox 7B < 8B');
});

test('6. deterministic Mulberry32 round-trip invariants across all 77 encode/decode pairs (offset Uint8Array & Reader)', () => {
  const rng = createMulberry32(0x517f00d1);
  const strArr = (maxItems = 5, maxLen = 12) => Array.from({ length: rng.range(0, maxItems) }, () => rng.str(maxLen));
  const idArr = (maxItems = 5) => Array.from({ length: rng.range(0, maxItems) }, () => rng.id());

  const codecs = [
    // Wave 4 (22)
    [w4.parseCombatAction, w4.encodeCombatAction, w4.parseControllerWave4Payload, 204, () => {
      const useLocation = rng.bool();
      return {
        code: 204, type: 'CM_combatAction', actionId: rng.u32(),
        attacker: {
          id: rng.id(), weapon: rng.id(), endPosture: rng.i8(), trailBits: rng.u8(),
          clientEffectId: rng.u8(), actionNameCrc: rng.i32(), useLocation,
          targetLocation: useLocation ? rng.vec() : null,
          targetCell: useLocation ? rng.id() : null,
        },
        defenders: Array.from({ length: rng.range(0, 5) }, () => ({
          id: rng.id(), endPosture: rng.i8(), defense: rng.u8(),
          clientEffectId: rng.u8(), hitLocation: rng.u8(), damageAmount: rng.u16(),
        })),
      };
    }],
    [w4.parseCombatDamage, w4.encodeCombatDamage, w4.parseControllerWave4Payload, 205, () => ({
      code: 205, type: 'CM_combatDamage', actionId: rng.u16(), defenderId: rng.id(),
      attributes: Array.from({ length: rng.range(0, 6) }, () => ({ attribute: rng.i32(), value: rng.i32() })),
    })],
    [w4.parseOpponentInfo, w4.encodeOpponentInfo, w4.parseControllerWave4Payload, 227, () => ({ code: 227, type: 'CM_opponentInfo', opponentId: rng.id(), health: rng.u16(), action: rng.u16(), mind: rng.u16() })],
    [w4.parseMissionRemoveRequest, w4.encodeMissionRemoveRequest, w4.parseControllerWave4Payload, 251, () => ({ code: 251, type: 'CM_missionRemoveRequest', missionObjectId: rng.id(), terminalId: rng.id(), sequenceId: rng.u8() })],
    [w4.parseMissionRemoveResponse, w4.encodeMissionRemoveResponse, w4.parseControllerWave4Payload, 252, () => ({ code: 252, type: 'CM_missionRemoveResponse', missionObjectId: rng.id(), success: rng.bool(), sequenceId: rng.u8() })],
    [w4.parseMissionCreateResponse, w4.encodeMissionCreateResponse, w4.parseControllerWave4Payload, 256, () => ({ code: 256, type: 'CM_missionCreateResponse', missionObjectId: rng.id(), success: rng.bool(), sequenceId: rng.u8() })],
    [w4.parseNextStageReady, w4.encodeNextStageReady, w4.parseControllerWave4Payload, 269, () => ({ code: 269, type: 'CM_nextStageReady', requestId: rng.i32(), success: rng.bool(), sequenceId: rng.u8() })],
    [w4.parseExperimentResult, w4.encodeExperimentResult, w4.parseControllerWave4Payload, 275, () => ({ code: 275, type: 'CM_experimentResult', requestId: rng.i32(), response: rng.i32(), sequenceId: rng.u8() })],
    [w4.parseNextCraftingStageResult, w4.encodeNextCraftingStageResult, w4.parseControllerWave4Payload, 446, () => ({ code: 446, type: 'CM_nextCraftingStageResult', requestId: rng.i32(), response: rng.i32(), sequenceId: rng.u8() })],
    [w4.parseModData, w4.encodeModData, w4.parseControllerWave4Payload, 553, () => ({ code: 553, type: 'CM_modData', modCrc: rng.u32(), value: rng.f32() })],
    [w4.parseCancelMod, w4.encodeCancelMod, w4.parseControllerWave4Payload, 554, () => ({ code: 554, type: 'CM_cancelMod', value: rng.u32() })],
    [w4.parseSetCurrentQuest, w4.encodeSetCurrentQuest, w4.parseControllerWave4Payload, 579, () => ({ code: 579, type: 'CM_setCurrentQuest', value: rng.u32() })],
    [w4.parseIncubatorCommit, w4.encodeIncubatorCommit, w4.parseControllerWave4Payload, 606, () => ({
      code: 606, type: 'CM_incubatorCommit', committed: rng.bool(),
      terminalId: rng.id(), slot1Id: rng.id(), slot2Id: rng.id(), slot3Id: rng.id(), slot4Id: rng.id(),
      initialPointsSurvival: rng.i32(), initialPointsBeastialResilience: rng.i32(), initialPointsCunning: rng.i32(),
      initialPointsIntelligence: rng.i32(), initialPointsAggression: rng.i32(), initialPointsHuntersInstinct: rng.i32(),
      totalPointsSurvival: rng.i32(), totalPointsBeastialResilience: rng.i32(), totalPointsCunning: rng.i32(),
      totalPointsIntelligence: rng.i32(), totalPointsAggression: rng.i32(), totalPointsHuntersInstinct: rng.i32(),
      temperatureGauge: rng.i32(), nutrientGauge: rng.i32(), newCreatureColorIndex: rng.i32(),
    })],
    [w4.parseShipDamageMessage, w4.encodeShipDamageMessage, w4.parseControllerWave4Payload, 1013, () => ({ code: 1013, type: 'CM_shipDamageMessage', attackerNetworkId: rng.id(), attackerPosition: rng.vec(), damageTotal: rng.f32() })],
    [w4.parseLightningHitShip, w4.encodeLightningHitShip, w4.parseControllerWave4Payload, 1016, () => ({ code: 1016, type: 'CM_lightningHitShip', lightningId: rng.u16(), side: rng.i8(), damage: rng.f32() })],
    [w4.parseEnvironmentHitShip, w4.encodeEnvironmentHitShip, w4.parseControllerWave4Payload, 1017, () => ({ code: 1017, type: 'CM_environmentHitShip', nebulaId: rng.i32(), side: rng.i8(), damage: rng.f32() })],
    [w4.parseUiPlayEffect, w4.encodeUiPlayEffect, w4.parseControllerWave4Payload, 1025, () => ({ code: 1025, type: 'CM_uiPlayEffect', id: rng.id(), text: rng.str() })],
    [w4.parseGroupLaunchInviteResponse, w4.encodeGroupLaunchInviteResponse, w4.parseControllerWave4Payload, 1081, () => ({ code: 1081, type: 'CM_groupMemberInvitationToLaunchIntoSpaceResponse', memberId: rng.id(), accepted: rng.bool() })],
    [w4.parseSlowDownEffect, w4.encodeSlowDownEffect, w4.parseControllerWave4Payload, 1093, () => ({ code: 1093, type: 'CM_slowDownEffect', targetId: rng.id(), coneLength: rng.f32(), coneAngle: rng.f32(), slopeAngle: rng.f32(), expireTime: rng.u32() })],
    [w4.parseShipStopFiring, w4.encodeShipStopFiring, w4.parseControllerWave4Payload, 1200, () => ({ code: 1200, type: 'CM_shipStopFiring', weaponIndex: rng.i32() })],
    [w4.parseSpaceMiningSaleOpen, w4.encodeSpaceMiningSaleOpen, w4.parseControllerWave4Payload, 1204, () => ({ code: 1204, type: 'CM_spaceMiningSaleOpen', id: rng.id(), text: rng.str() })],
    [w4.parseStaticLootItemData, w4.encodeStaticLootItemData, w4.parseControllerWave4Payload, 1211, () => ({ code: 1211, type: 'CM_staticLootItemData', items: strArr(5, 16) })],

    // Client Misc (7 encode/decode pairs)
    [misc.parseHeartBeat, misc.encodeHeartBeat, null, 'HeartBeat', () => ({ type: 'HeartBeat' })],
    [misc.parseExpertiseRequestMessage, misc.encodeExpertiseRequestMessage, null, 'ExpertiseRequestMessage', () => ({ type: 'ExpertiseRequestMessage', addExpertisesList: strArr(6, 16), clearAllExpertisesFirst: rng.bool() })],
    [misc.parseStomachRequestMessage, misc.encodeStomachRequestMessage, null, 'StomachRequestMessage', () => ({ type: 'StomachRequestMessage' })],
    [misc.parseRequestCategoriesMessage, misc.encodeRequestCategoriesMessage, null, 'RequestCategoriesMessage', () => ({ type: 'RequestCategoriesMessage', language: rng.str(8) })],
    [misc.parseSearchKnowledgeBaseMessage, misc.encodeSearchKnowledgeBaseMessage, null, 'SearchKnowledgeBaseMessage', () => ({ type: 'SearchKnowledgeBaseMessage', searchString: rng.str(20), language: rng.str(8) })],
    [misc.parseGetArticleMessage, misc.encodeGetArticleMessage, null, 'GetArticleMessage', () => ({ type: 'GetArticleMessage', id: rng.str(16), language: rng.str(8) })],
    [misc.parseVerifyPlayerNameMessage, misc.encodeVerifyPlayerNameMessage, null, 'VerifyPlayerNameMessage', () => ({ type: 'VerifyPlayerNameMessage', playerName: rng.str(20), sourceNetworkId: rng.id() })],

    // Wave 5 (24)
    [w5.parseHarvesterListen, w5.encodeHarvesterListen, w5.parseControllerWave5Payload, 231, () => ({ code: 231, type: 'CM_clientResourceHarvesterListen', id: rng.id() })],
    [w5.parseHarvesterStopListening, w5.encodeHarvesterStopListening, w5.parseControllerWave5Payload, 232, () => ({ code: 232, type: 'CM_clientResourceHarvesterStopListening', id: rng.id() })],
    [w5.parseHarvesterGetResourceData, w5.encodeHarvesterGetResourceData, w5.parseControllerWave5Payload, 233, () => ({ code: 233, type: 'CM_clientResourceHarvesterGetResourceData', id: rng.id() })],
    [w5.parseAnimationAction, w5.encodeAnimationAction, w5.parseControllerWave5Payload, 242, () => ({ code: 242, type: 'CM_animationAction', text: rng.str() })],
    [w5.parseCancelCraftingSession, w5.encodeCancelCraftingSession, w5.parseControllerWave5Payload, 272, () => ({ code: 272, type: 'CM_cancelCraftingSession', sequenceId: rng.u8() })],
    [w5.parseRestartCraftingSession, w5.encodeRestartCraftingSession, w5.parseControllerWave5Payload, 273, () => ({ code: 273, type: 'CM_restartCraftingSession', sequenceId: rng.u8() })],
    [w5.parseGetWaypointForObject, w5.encodeGetWaypointForObject, w5.parseControllerWave5Payload, 284, () => ({ code: 284, type: 'CM_getWaypointForObject', id: rng.id() })],
    [w5.parseClientLookAtTarget, w5.encodeClientLookAtTarget, w5.parseControllerWave5Payload, 294, () => ({ code: 294, type: 'CM_clientLookAtTarget', id: rng.id() })],
    [w5.parseMusicFlourish, w5.encodeMusicFlourish, w5.parseControllerWave5Payload, 358, () => ({ code: 358, type: 'CM_musicFlourish', value: rng.i32() })],
    [w5.parseCraftingSessionEnded, w5.encodeCraftingSessionEnded, w5.parseControllerWave5Payload, 450, () => ({ code: 450, type: 'CM_craftingSessionEnded', value: rng.bool() })],
    [w5.parseBiographyRetrieved, w5.encodeBiographyRetrieved, w5.parseControllerWave5Payload, 475, () => ({ code: 475, type: 'CM_biographyRetrieved', characterId: rng.id(), biography: rng.str(28) })],
    [w5.parseIncubatorStart, w5.encodeIncubatorStart, w5.parseControllerWave5Payload, 605, () => ({
      code: 605, type: 'CM_incubatorStart', sessionNumber: rng.i32(), playerId: rng.id(), terminalId: rng.id(),
      powerGauge: rng.i32(), initialPointsSurvival: rng.i32(), initialPointsBeastialResilience: rng.i32(),
      initialPointsCunning: rng.i32(), initialPointsIntelligence: rng.i32(), initialPointsAggression: rng.i32(),
      initialPointsHuntersInstinct: rng.i32(), temperatureGauge: rng.i32(), nutrientGauge: rng.i32(),
      initialCreatureColorIndex: rng.i32(), creatureTemplateName: rng.str(24),
    })],
    [w5.parseClientLookAtTargetComponent, w5.encodeClientLookAtTargetComponent, w5.parseControllerWave5Payload, 1018, () => ({ code: 1018, type: 'CM_clientLookAtTargetComponent', value: rng.i32() })],
    [w5.parseSpaceTerminalRequest, w5.encodeSpaceTerminalRequest, w5.parseControllerWave5Payload, 1052, () => ({ code: 1052, type: 'CM_spaceTerminalRequest', id: rng.id() })],
    [w5.parseSpaceTerminalResponse, w5.encodeSpaceTerminalResponse, w5.parseControllerWave5Payload, 1053, () => ({
      code: 1053, type: 'CM_spaceTerminalResponse',
      terminals: Array.from({ length: rng.range(0, 5) }, () => ({ id: rng.id(), name: rng.str(14) })),
    })],
    [w5.parseDroidCommandProgramming, w5.encodeDroidCommandProgramming, w5.parseControllerWave5Payload, 1078, () => ({
      code: 1078, type: 'CM_droidCommandProgramming',
      commands: strArr(5, 12), chipsToAdd: idArr(5), chipsToRemove: idArr(5), droidControlDevice: rng.id(),
    })],
    [w5.parseAskGroupMemberToLaunchIntoSpace, w5.encodeAskGroupMemberToLaunchIntoSpace, w5.parseControllerWave5Payload, 1080, () => ({ code: 1080, type: 'CM_askGroupMemberToLaunchIntoSpace', id: rng.id() })],
    [w5.parseRelayGroupLaunchAnswer, w5.encodeRelayGroupLaunchAnswer, w5.parseControllerWave5Payload, 1082, () => ({ code: 1082, type: 'CM_relayGroupMemberInvitationToLaunchAnswer', memberId: rng.id(), accepted: rng.bool() })],
    [w5.parseGroupOpenLotteryWindow, w5.encodeGroupOpenLotteryWindow, w5.parseControllerWave5Payload, 1085, () => ({ code: 1085, type: 'CM_groupOpenLotteryWindowOnClient', id: rng.id() })],
    [w5.parseGroupCloseLotteryWindow, w5.encodeGroupCloseLotteryWindow, w5.parseControllerWave5Payload, 1086, () => ({ code: 1086, type: 'CM_groupCloseLotteryWindowOnClient', id: rng.id() })],
    [w5.parseGroupLotteryWindowHeartbeat, w5.encodeGroupLotteryWindowHeartbeat, w5.parseControllerWave5Payload, 1087, () => ({ code: 1087, type: 'CM_groupLotteryWindowHeartbeat', id: rng.id() })],
    [w5.parseSetCurrentWorkingSkill, w5.encodeSetCurrentWorkingSkill, w5.parseControllerWave5Payload, 1115, () => ({ code: 1115, type: 'CM_setCurrentWorkingSkill', text: rng.str() })],
    [w5.parseSetProfessionTemplate, w5.encodeSetProfessionTemplate, w5.parseControllerWave5Payload, 1116, () => ({ code: 1116, type: 'CM_setProfessionTemplate', text: rng.str() })],
    [w5.parseOpenCustomizationWindow, w5.encodeOpenCustomizationWindow, w5.parseControllerWave5Payload, 1226, () => ({ code: 1226, type: 'CM_openCustomizationWindow', targetId: rng.id(), paletteName: rng.str() })],

    // Wave 6 (24)
    [w6.parseTransferObjectToCell, w6.encodeTransferObjectToCell, w6.parseControllerWave6Payload, 301, () => ({ code: 301, type: 'CM_transferObjectToCell', cellId: rng.id(), rotation: rng.quat(), position: rng.vec() })],
    [w6.parseAttachScript, w6.encodeAttachScript, w6.parseControllerWave6Payload, 313, () => ({ code: 313, type: 'CM_attachScript', text: rng.str() })],
    [w6.parseDetachScript, w6.encodeDetachScript, w6.parseControllerWave6Payload, 314, () => ({ code: 314, type: 'CM_detachScript', text: rng.str() })],
    [w6.parseSetAttribute, w6.encodeSetAttribute, w6.parseControllerWave6Payload, 329, () => ({ code: 329, type: 'CM_setAttribute', attribute: rng.i32(), value: rng.i32() })],
    [w6.parseSetMaxAttribute, w6.encodeSetMaxAttribute, w6.parseControllerWave6Payload, 330, () => ({ code: 330, type: 'CM_setMaxAttribute', attribute: rng.i32(), value: rng.i32() })],
    [w6.parseSetMentalState, w6.encodeSetMentalState, w6.parseControllerWave6Payload, 331, () => ({ code: 331, type: 'CM_setMentalState', mentalState: rng.i32(), value: rng.f32() })],
    [w6.parseSetMentalStateToward, w6.encodeSetMentalStateToward, w6.parseControllerWave6Payload, 332, () => ({ code: 332, type: 'CM_setMentalStateToward', targetId: rng.id(), mentalState: rng.i32(), value: rng.f32() })],
    [w6.parseSetCover, w6.encodeSetCover, w6.parseControllerWave6Payload, 333, () => ({ code: 333, type: 'CM_setCover', value: rng.i32() })],
    [w6.parseSetMaxMentalState, w6.encodeSetMaxMentalState, w6.parseControllerWave6Payload, 335, () => ({ code: 335, type: 'CM_setMaxMentalState', mentalState: rng.i32(), value: rng.f32() })],
    [w6.parseSetLocomotion, w6.encodeSetLocomotion, w6.parseControllerWave6Payload, 337, () => ({ code: 337, type: 'CM_setLocomotion', locomotion: rng.i8() })],
    [w6.parseSetAutoAttack, w6.encodeSetAutoAttack, w6.parseControllerWave6Payload, 338, () => ({ code: 338, type: 'CM_setAutoAttack', value: rng.bool() })],
    [w6.parseSetMaxHitPoints, w6.encodeSetMaxHitPoints, w6.parseControllerWave6Payload, 340, () => ({ code: 340, type: 'CM_setMaxHitPoints', value: rng.i32() })],
    [w6.parseSetInvulnerable, w6.encodeSetInvulnerable, w6.parseControllerWave6Payload, 342, () => ({ code: 342, type: 'CM_setInvulnerable', value: rng.bool() })],
    [w6.parseSetCombatAttitude, w6.encodeSetCombatAttitude, w6.parseControllerWave6Payload, 343, () => ({ code: 343, type: 'CM_setCombatAttitude', value: rng.i32() })],
    [w6.parseAddPlayerToSpawnQueue, w6.encodeAddPlayerToSpawnQueue, w6.parseControllerWave6Payload, 344, () => ({ code: 344, type: 'CM_addPlayerToSpawnQueue', playerId: rng.id(), spawnTime: rng.u32() })],
    [w6.parseRemovePlayerFromSpawnQueue, w6.encodeRemovePlayerFromSpawnQueue, w6.parseControllerWave6Payload, 345, () => ({ code: 345, type: 'CM_removePlayerFromSpawnQueue', id: rng.id() })],
    [w6.parseAboutToHyperspace, w6.encodeAboutToHyperspace, w6.parseControllerWave6Payload, 1022, () => ({ code: 1022, type: 'CM_aboutToHyperspace', sceneName: rng.str(), position: rng.vec() })],
    [w6.parseAddIgnoreIntersect, w6.encodeAddIgnoreIntersect, w6.parseControllerWave6Payload, 1042, () => ({ code: 1042, type: 'CM_addIgnoreIntersect', id: rng.id() })],
    [w6.parseRemoveIgnoreIntersect, w6.encodeRemoveIgnoreIntersect, w6.parseControllerWave6Payload, 1043, () => ({ code: 1043, type: 'CM_removeIgnoreIntersect', id: rng.id() })],
    [w6.parseHyperspaceOrientAndLock, w6.encodeHyperspaceOrientAndLock, w6.parseControllerWave6Payload, 1069, () => ({ code: 1069, type: 'CM_hyperspaceOrientShipToPointAndLockPlayerInput', sceneName: rng.str(), position: rng.vec() })],
    [w6.parseInviteGroupToLaunchSpace, w6.encodeInviteGroupToLaunchSpace, w6.parseControllerWave6Payload, 1079, () => ({ code: 1079, type: 'CM_inviteOtherGroupMembersToLaunchIntoSpace', id: rng.id() })],
    [w6.parseShowLootBox, w6.encodeShowLootBox, w6.parseControllerWave6Payload, 1212, () => ({ code: 1212, type: 'CM_showLootBox', items: idArr(8) })],
    [w6.parseOpenRatingWindow, w6.encodeOpenRatingWindow, w6.parseControllerWave6Payload, 1245, () => ({ code: 1245, type: 'CM_openRatingWindow', title: rng.str(), description: rng.str(24) })],
    [w6.parseRatingFinished, w6.encodeRatingFinished, w6.parseControllerWave6Payload, 1246, () => ({ code: 1246, type: 'CM_ratingFinished', value: rng.i32() })],
  ];

  assert.equal(codecs.length, 77);
  for (const [parse, encode, dispatch, code, gen] of codecs) {
    for (let i = 0; i < 40; i += 1) {
      const sample = gen();
      const wire = encode(sample);
      const offsetView = makeOffsetView(wire, 1 + (i % 13), 1 + (i % 7));
      const decoded = parse(offsetView);
      assert.deepEqual(normalizeValue(decoded), normalizeValue(sample), `round-trip ${code} iter ${i}`);
      assert.deepEqual(encode(decoded), wire, `byte-exact re-encode ${code} iter ${i}`);

      if (dispatch) {
        const framed = Buffer.concat([Buffer.of(0xde, 0xad), wire, Buffer.of(0xbe)]);
        const r = new Reader(makeOffsetView(framed, 3, 5));
        r.take(2);
        const viaReader = dispatch(code, r);
        assert.deepEqual(normalizeValue(viaReader), normalizeValue(sample), `Reader ${code} iter ${i}`);
        assert.equal(r.pos, 2 + wire.length, `Reader cursor ${code} iter ${i}`);
      } else {
        assert.deepEqual(normalizeValue(misc.parseClientMiscMessage(offsetView)), normalizeValue(sample), `misc dispatch ${code} iter ${i}`);
      }
    }
  }
});

test('7. deterministic Mulberry32 adversarial byte fuzzing across all 88 decoders never leaks non-LoginError', () => {
  const rng = createMulberry32(0xc0de517f);
  const w4Codes = Object.values(w4.CONTROLLER_WAVE4_CODES);
  const w5Codes = Object.values(w5.CONTROLLER_WAVE5_CODES);
  const w6Codes = Object.values(w6.CONTROLLER_WAVE6_CODES);

  for (let i = 0; i < 1200; i += 1) {
    const len = rng.range(0, 128);
    const raw = rng.bytes(len);
    const input = i % 2 === 0 ? makeOffsetView(raw, rng.range(1, 9), rng.range(1, 9)) : raw;

    const targets = [
      () => w4.parseControllerWave4Payload(w4Codes[i % w4Codes.length], input),
      () => w5.parseControllerWave5Payload(w5Codes[i % w5Codes.length], input),
      () => w6.parseControllerWave6Payload(w6Codes[i % w6Codes.length], input),
    ];
    for (const run of targets) {
      try {
        run();
      } catch (err) {
        assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected error: ${err}`);
      }
    }

    // Wrap random payload with a valid client-misc opcode header (all 18 names).
    const name = misc.CLIENT_MISC_MESSAGE_NAMES[i % misc.CLIENT_MISC_MESSAGE_NAMES.length];
    const header = Buffer.alloc(6);
    header.writeUInt16LE(rng.range(0, 8), 0);
    header.writeUInt32LE(misc.CLIENT_MISC_OPCODES[name], 2);
    const miscRaw = Buffer.concat([header, raw]);
    const miscIn = i % 2 === 0 ? makeOffsetView(miscRaw, rng.range(1, 7), rng.range(1, 7)) : miscRaw;
    try {
      misc.parseClientMiscMessage(miscIn);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected misc error for ${name}: ${err}`);
    }
  }
});
