import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import { CONTROLLER_WAVE3_CODES } from '../lib/parity/controller-wave3.js';
import { CONTROLLER_WAVE4_CODES } from '../lib/parity/controller-wave4.js';
import { CONTROLLER_WAVE5_CODES } from '../lib/parity/controller-wave5.js';
import {
  CONTROLLER_WAVE6_CODES,
  CONTROLLER_WAVE6_NAMES_BY_CODE,
  parseControllerWave6Payload,
  parseTransferObjectToCell,
  encodeTransferObjectToCell,
  parseAttachScript,
  encodeAttachScript,
  parseDetachScript,
  encodeDetachScript,
  parseSetAttribute,
  encodeSetAttribute,
  parseSetMaxAttribute,
  encodeSetMaxAttribute,
  parseSetMentalState,
  encodeSetMentalState,
  parseSetMentalStateToward,
  encodeSetMentalStateToward,
  parseSetCover,
  encodeSetCover,
  parseSetMaxMentalState,
  encodeSetMaxMentalState,
  parseSetLocomotion,
  encodeSetLocomotion,
  parseSetAutoAttack,
  encodeSetAutoAttack,
  parseSetMaxHitPoints,
  encodeSetMaxHitPoints,
  parseSetInvulnerable,
  encodeSetInvulnerable,
  parseSetCombatAttitude,
  encodeSetCombatAttitude,
  parseAddPlayerToSpawnQueue,
  encodeAddPlayerToSpawnQueue,
  parseRemovePlayerFromSpawnQueue,
  encodeRemovePlayerFromSpawnQueue,
  parseAboutToHyperspace,
  encodeAboutToHyperspace,
  parseAddIgnoreIntersect,
  encodeAddIgnoreIntersect,
  parseRemoveIgnoreIntersect,
  encodeRemoveIgnoreIntersect,
  parseHyperspaceOrientAndLock,
  encodeHyperspaceOrientAndLock,
  parseInviteGroupToLaunchSpace,
  encodeInviteGroupToLaunchSpace,
  parseShowLootBox,
  encodeShowLootBox,
  parseOpenRatingWindow,
  encodeOpenRatingWindow,
  parseRatingFinished,
  encodeRatingFinished,
} from '../lib/parity/controller-wave6.js';

const WAVE1_CODES = new Set([
  113, 237, 241, 243, 244, 245, 247, 277, 278, 279, 302, 305, 308, 315, 319, 326, 327,
  445, 602, 603, 604, 1089, 1090, 1092, 1096, 1114, 1213,
]);

function assertError(fn, expectedCode, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === expectedCode,
    `expected LoginError('${expectedCode}') for ${label}`,
  );
}

const FIXTURES = [
  [
    'CM_transferObjectToCell', 301, parseTransferObjectToCell, encodeTransferObjectToCell,
    { code: 301, type: 'CM_transferObjectToCell', cellId: '500001', rotation: { x: 0, y: 0.5, z: 0, w: 0.875 }, position: { x: 1.5, y: 2.0, z: -3.25 } },
  ],
  ['CM_attachScript', 313, parseAttachScript, encodeAttachScript, { code: 313, type: 'CM_attachScript', text: 'conversation.vendor' }],
  ['CM_detachScript', 314, parseDetachScript, encodeDetachScript, { code: 314, type: 'CM_detachScript', text: 'conversation.vendor' }],
  ['CM_setAttribute', 329, parseSetAttribute, encodeSetAttribute, { code: 329, type: 'CM_setAttribute', attribute: 0, value: 1500 }],
  ['CM_setMaxAttribute', 330, parseSetMaxAttribute, encodeSetMaxAttribute, { code: 330, type: 'CM_setMaxAttribute', attribute: 3, value: 1200 }],
  ['CM_setMentalState', 331, parseSetMentalState, encodeSetMentalState, { code: 331, type: 'CM_setMentalState', mentalState: 0, value: 12.5 }],
  ['CM_setMentalStateToward', 332, parseSetMentalStateToward, encodeSetMentalStateToward, { code: 332, type: 'CM_setMentalStateToward', targetId: '777', mentalState: 1, value: -4.25 }],
  ['CM_setCover', 333, parseSetCover, encodeSetCover, { code: 333, type: 'CM_setCover', value: 2 }],
  ['CM_setMaxMentalState', 335, parseSetMaxMentalState, encodeSetMaxMentalState, { code: 335, type: 'CM_setMaxMentalState', mentalState: 2, value: 100 }],
  ['CM_setLocomotion', 337, parseSetLocomotion, encodeSetLocomotion, { code: 337, type: 'CM_setLocomotion', locomotion: 4 }],
  ['CM_setAutoAttack', 338, parseSetAutoAttack, encodeSetAutoAttack, { code: 338, type: 'CM_setAutoAttack', value: true }],
  ['CM_setMaxHitPoints', 340, parseSetMaxHitPoints, encodeSetMaxHitPoints, { code: 340, type: 'CM_setMaxHitPoints', value: 5000 }],
  ['CM_setInvulnerable', 342, parseSetInvulnerable, encodeSetInvulnerable, { code: 342, type: 'CM_setInvulnerable', value: false }],
  ['CM_setCombatAttitude', 343, parseSetCombatAttitude, encodeSetCombatAttitude, { code: 343, type: 'CM_setCombatAttitude', value: 1 }],
  ['CM_addPlayerToSpawnQueue', 344, parseAddPlayerToSpawnQueue, encodeAddPlayerToSpawnQueue, { code: 344, type: 'CM_addPlayerToSpawnQueue', playerId: '9001', spawnTime: 1700000000 }],
  ['CM_removePlayerFromSpawnQueue', 345, parseRemovePlayerFromSpawnQueue, encodeRemovePlayerFromSpawnQueue, { code: 345, type: 'CM_removePlayerFromSpawnQueue', id: '9001' }],
  ['CM_aboutToHyperspace', 1022, parseAboutToHyperspace, encodeAboutToHyperspace, { code: 1022, type: 'CM_aboutToHyperspace', sceneName: 'space_tatooine', position: { x: 100, y: 200, z: -300 } }],
  ['CM_addIgnoreIntersect', 1042, parseAddIgnoreIntersect, encodeAddIgnoreIntersect, { code: 1042, type: 'CM_addIgnoreIntersect', id: '55' }],
  ['CM_removeIgnoreIntersect', 1043, parseRemoveIgnoreIntersect, encodeRemoveIgnoreIntersect, { code: 1043, type: 'CM_removeIgnoreIntersect', id: '55' }],
  ['CM_hyperspaceOrientShipToPointAndLockPlayerInput', 1069, parseHyperspaceOrientAndLock, encodeHyperspaceOrientAndLock, { code: 1069, type: 'CM_hyperspaceOrientShipToPointAndLockPlayerInput', sceneName: 'space_naboo', position: { x: -50, y: 12.5, z: 75 } }],
  ['CM_inviteOtherGroupMembersToLaunchIntoSpace', 1079, parseInviteGroupToLaunchSpace, encodeInviteGroupToLaunchSpace, { code: 1079, type: 'CM_inviteOtherGroupMembersToLaunchIntoSpace', id: '333' }],
  ['CM_showLootBox', 1212, parseShowLootBox, encodeShowLootBox, { code: 1212, type: 'CM_showLootBox', items: ['1001', '1002', '1003'] }],
  ['CM_openRatingWindow', 1245, parseOpenRatingWindow, encodeOpenRatingWindow, { code: 1245, type: 'CM_openRatingWindow', title: 'Saga Rating', description: 'Rate this player quest' }],
  ['CM_ratingFinished', 1246, parseRatingFinished, encodeRatingFinished, { code: 1246, type: 'CM_ratingFinished', value: 5 }],
];

test('CONTROLLER_WAVE6_CODES is 24 unique codes disjoint from Waves 1-5 (114 total Waves 2-6)', () => {
  const prevSets = [
    WAVE1_CODES,
    new Set(Object.values(CONTROLLER_WAVE2_CODES)),
    new Set(Object.values(CONTROLLER_WAVE3_CODES)),
    new Set(Object.values(CONTROLLER_WAVE4_CODES)),
    new Set(Object.values(CONTROLLER_WAVE5_CODES)),
  ];
  const entries = Object.entries(CONTROLLER_WAVE6_CODES);
  assert.equal(entries.length, 24);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE6_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE6_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 24);

  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE6_CODES[name], code);
    assert.equal(CONTROLLER_WAVE6_NAMES_BY_CODE[code], name);
    for (let w = 0; w < prevSets.length; w += 1) {
      assert.equal(prevSets[w].has(code), false, `${name} (${code}) overlaps Wave ${w + 1}`);
    }
  }
  const totalWaves2to6 = prevSets.slice(1).reduce((sum, s) => sum + s.size, 0) + entries.length;
  assert.equal(totalWaves2to6, 114);
});

test('all 24 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    assert.ok(encoded.length > 0, `${name} encoded non-empty`);

    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave6Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave6Payload(code, view), sample, `${name} Uint8Array`);

    const framed = Buffer.concat([Buffer.of(0x12, 0x34), encoded, Buffer.of(0x56)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave6Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0x56, `${name} Reader sentinel`);
  }
});

test('unknown CM_* code returns null from parseControllerWave6Payload', () => {
  for (const other of [0, 113, 204, 229, 258, 231]) {
    assert.equal(parseControllerWave6Payload(other, Buffer.alloc(0)), null);
  }
});

test('every truncation offset fails strictly for all 24 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave6Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 24 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0xaa)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave6Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across Wave 6 codecs', () => {
  assertError(() => parseSetAutoAttack(Buffer.of(2)), 'protocol', 'setAutoAttack bool=2');
  assertError(() => parseSetInvulnerable(Buffer.of(255)), 'protocol', 'setInvulnerable bool=255');

  const badLoot = Buffer.alloc(4);
  badLoot.writeInt32LE(-1, 0);
  assertError(() => parseShowLootBox(badLoot), 'protocol', 'showLootBox count=-1');
  badLoot.writeInt32LE(1025, 0);
  assertError(() => parseShowLootBox(badLoot), 'protocol', 'showLootBox count=1025');

  const badQuat = encodeTransferObjectToCell(FIXTURES.find(f => f[0] === 'CM_transferObjectToCell')[4]);
  new DataView(badQuat.buffer, badQuat.byteOffset, badQuat.byteLength)
    .setFloat32(8, Number.NaN, true);
  assertError(() => parseTransferObjectToCell(badQuat), 'protocol', 'transfer NaN quaternion');

  const badMental = Buffer.alloc(8);
  badMental.writeFloatLE(Number.POSITIVE_INFINITY, 4);
  assertError(() => parseSetMentalState(badMental), 'protocol', 'mentalState +Infinity');

  assertError(() => encodeSetLocomotion({ locomotion: 128 }), 'invalid', 'locomotion i8 overflow');
  assertError(() => encodeSetLocomotion({ locomotion: -129 }), 'invalid', 'locomotion i8 underflow');
  assertError(() => encodeAddPlayerToSpawnQueue({ playerId: 'bad', spawnTime: 0 }), 'invalid', 'bad NetworkId');
  assertError(() => encodeSetMentalState({ mentalState: 0, value: 1e40 }), 'invalid', 'float32 overflow');
  assertError(() => encodeSetMentalState({ mentalState: 0, value: -1e40 }), 'invalid', 'float32 negative overflow');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 24 Wave 6 codes', () => {
  let seed = 0x9e3779b9;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE6_CODES);
  for (let i = 0; i < 500; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave6Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
