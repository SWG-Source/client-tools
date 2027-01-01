import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import { CONTROLLER_WAVE3_CODES } from '../lib/parity/controller-wave3.js';
import {
  CONTROLLER_WAVE4_CODES,
  CONTROLLER_WAVE4_NAMES_BY_CODE,
  parseControllerWave4Payload,
  parseCombatAction,
  encodeCombatAction,
  parseCombatDamage,
  encodeCombatDamage,
  parseOpponentInfo,
  encodeOpponentInfo,
  parseMissionRemoveRequest,
  encodeMissionRemoveRequest,
  parseMissionRemoveResponse,
  encodeMissionRemoveResponse,
  parseMissionCreateResponse,
  encodeMissionCreateResponse,
  parseNextStageReady,
  encodeNextStageReady,
  parseExperimentResult,
  encodeExperimentResult,
  parseNextCraftingStageResult,
  encodeNextCraftingStageResult,
  parseModData,
  encodeModData,
  parseCancelMod,
  encodeCancelMod,
  parseSetCurrentQuest,
  encodeSetCurrentQuest,
  parseIncubatorCommit,
  encodeIncubatorCommit,
  parseShipDamageMessage,
  encodeShipDamageMessage,
  parseLightningHitShip,
  encodeLightningHitShip,
  parseEnvironmentHitShip,
  encodeEnvironmentHitShip,
  parseUiPlayEffect,
  encodeUiPlayEffect,
  parseGroupLaunchInviteResponse,
  encodeGroupLaunchInviteResponse,
  parseSlowDownEffect,
  encodeSlowDownEffect,
  parseShipStopFiring,
  encodeShipStopFiring,
  parseSpaceMiningSaleOpen,
  encodeSpaceMiningSaleOpen,
  parseStaticLootItemData,
  encodeStaticLootItemData,
} from '../lib/parity/controller-wave4.js';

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
    'CM_combatAction', 204, parseCombatAction, encodeCombatAction,
    {
      code: 204, type: 'CM_combatAction', actionId: 0xdeadbeef,
      attacker: {
        id: '100', weapon: '200', endPosture: 0, trailBits: 3, clientEffectId: 5,
        actionNameCrc: -12345, useLocation: true,
        targetLocation: { x: 10.5, y: 0, z: -20.25 }, targetCell: '300',
      },
      defenders: [
        { id: '400', endPosture: 2, defense: 1, clientEffectId: 4, hitLocation: 0, damageAmount: 350 },
        { id: '401', endPosture: -1, defense: 0, clientEffectId: 0, hitLocation: 2, damageAmount: 0 },
      ],
    },
  ],
  [
    'CM_combatDamage', 205, parseCombatDamage, encodeCombatDamage,
    {
      code: 205, type: 'CM_combatDamage', actionId: 77, defenderId: '400',
      attributes: [{ attribute: 0, value: 450 }, { attribute: 3, value: 120 }],
    },
  ],
  ['CM_opponentInfo', 227, parseOpponentInfo, encodeOpponentInfo, { code: 227, type: 'CM_opponentInfo', opponentId: '400', health: 1200, action: 800, mind: 600 }],
  ['CM_missionRemoveRequest', 251, parseMissionRemoveRequest, encodeMissionRemoveRequest, { code: 251, type: 'CM_missionRemoveRequest', missionObjectId: '701', terminalId: '702', sequenceId: 3 }],
  ['CM_missionRemoveResponse', 252, parseMissionRemoveResponse, encodeMissionRemoveResponse, { code: 252, type: 'CM_missionRemoveResponse', missionObjectId: '701', success: true, sequenceId: 3 }],
  ['CM_missionCreateResponse', 256, parseMissionCreateResponse, encodeMissionCreateResponse, { code: 256, type: 'CM_missionCreateResponse', missionObjectId: '703', success: false, sequenceId: 4 }],
  ['CM_nextStageReady', 269, parseNextStageReady, encodeNextStageReady, { code: 269, type: 'CM_nextStageReady', requestId: 9, success: true, sequenceId: 5 }],
  ['CM_experimentResult', 275, parseExperimentResult, encodeExperimentResult, { code: 275, type: 'CM_experimentResult', requestId: 10, response: 2, sequenceId: 6 }],
  ['CM_nextCraftingStageResult', 446, parseNextCraftingStageResult, encodeNextCraftingStageResult, { code: 446, type: 'CM_nextCraftingStageResult', requestId: 11, response: 0, sequenceId: 7 }],
  ['CM_modData', 553, parseModData, encodeModData, { code: 553, type: 'CM_modData', modCrc: 0x12345678, value: 1.5 }],
  ['CM_cancelMod', 554, parseCancelMod, encodeCancelMod, { code: 554, type: 'CM_cancelMod', value: 0x12345678 }],
  ['CM_setCurrentQuest', 579, parseSetCurrentQuest, encodeSetCurrentQuest, { code: 579, type: 'CM_setCurrentQuest', value: 0xabcdef01 }],
  [
    'CM_incubatorCommit', 606, parseIncubatorCommit, encodeIncubatorCommit,
    {
      code: 606, type: 'CM_incubatorCommit', committed: true,
      terminalId: '1', slot1Id: '2', slot2Id: '3', slot3Id: '4', slot4Id: '0',
      initialPointsSurvival: 1, initialPointsBeastialResilience: 2, initialPointsCunning: 3,
      initialPointsIntelligence: 4, initialPointsAggression: 5, initialPointsHuntersInstinct: 6,
      totalPointsSurvival: 10, totalPointsBeastialResilience: 11, totalPointsCunning: 12,
      totalPointsIntelligence: 13, totalPointsAggression: 14, totalPointsHuntersInstinct: 15,
      temperatureGauge: 50, nutrientGauge: 75, newCreatureColorIndex: 2,
    },
  ],
  [
    'CM_shipDamageMessage', 1013, parseShipDamageMessage, encodeShipDamageMessage,
    { code: 1013, type: 'CM_shipDamageMessage', attackerNetworkId: '999', attackerPosition: { x: 100.5, y: -50.25, z: 25 }, damageTotal: 42.5 },
  ],
  ['CM_lightningHitShip', 1016, parseLightningHitShip, encodeLightningHitShip, { code: 1016, type: 'CM_lightningHitShip', lightningId: 12, side: -1, damage: 18.75 }],
  ['CM_environmentHitShip', 1017, parseEnvironmentHitShip, encodeEnvironmentHitShip, { code: 1017, type: 'CM_environmentHitShip', nebulaId: 404, side: 1, damage: 5.5 }],
  ['CM_uiPlayEffect', 1025, parseUiPlayEffect, encodeUiPlayEffect, { code: 1025, type: 'CM_uiPlayEffect', id: '555', text: 'clienteffect/explosion.cef' }],
  ['CM_groupMemberInvitationToLaunchIntoSpaceResponse', 1081, parseGroupLaunchInviteResponse, encodeGroupLaunchInviteResponse, { code: 1081, type: 'CM_groupMemberInvitationToLaunchIntoSpaceResponse', memberId: '888', accepted: true }],
  ['CM_slowDownEffect', 1093, parseSlowDownEffect, encodeSlowDownEffect, { code: 1093, type: 'CM_slowDownEffect', targetId: '777', coneLength: 16.5, coneAngle: 0.75, slopeAngle: 0.25, expireTime: 1700000000 }],
  ['CM_shipStopFiring', 1200, parseShipStopFiring, encodeShipStopFiring, { code: 1200, type: 'CM_shipStopFiring', weaponIndex: 3 }],
  ['CM_spaceMiningSaleOpen', 1204, parseSpaceMiningSaleOpen, encodeSpaceMiningSaleOpen, { code: 1204, type: 'CM_spaceMiningSaleOpen', id: '666', text: 'station_tatooine' }],
  ['CM_staticLootItemData', 1211, parseStaticLootItemData, encodeStaticLootItemData, { code: 1211, type: 'CM_staticLootItemData', items: ['Krayt Pearl', 'Holocron — Ω'] }],
];

test('CONTROLLER_WAVE4_CODES is 22 unique codes disjoint from Waves 1, 2, and 3', () => {
  const wave2Codes = new Set(Object.values(CONTROLLER_WAVE2_CODES));
  const wave3Codes = new Set(Object.values(CONTROLLER_WAVE3_CODES));
  const entries = Object.entries(CONTROLLER_WAVE4_CODES);
  assert.equal(entries.length, 22);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE4_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE4_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 22);

  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE4_CODES[name], code);
    assert.equal(CONTROLLER_WAVE4_NAMES_BY_CODE[code], name);
    assert.equal(WAVE1_CODES.has(code), false, `${name} (${code}) overlaps Wave 1`);
    assert.equal(wave2Codes.has(code), false, `${name} (${code}) overlaps Wave 2`);
    assert.equal(wave3Codes.has(code), false, `${name} (${code}) overlaps Wave 3`);
  }
});

test('all 22 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    assert.ok(encoded.length > 0, `${name} encoded non-empty`);

    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave4Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave4Payload(code, view), sample, `${name} Uint8Array`);

    const framed = Buffer.concat([Buffer.of(0xde, 0xad), encoded, Buffer.of(0xbe)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave4Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0xbe, `${name} Reader sentinel`);
  }
});

test('CM_combatAction omits targetLocation and targetCell when useLocation is false', () => {
  const sampleNoLoc = {
    code: 204, type: 'CM_combatAction', actionId: 1,
    attacker: {
      id: '10', weapon: '20', endPosture: 0, trailBits: 0, clientEffectId: 0,
      actionNameCrc: 0, useLocation: false, targetLocation: null, targetCell: null,
    },
    defenders: [],
  };
  const encoded = encodeCombatAction(sampleNoLoc);
  assert.deepEqual(parseCombatAction(encoded), sampleNoLoc);
  // Appending fake location bytes (20 bytes) must be rejected as trailing garbage.
  assertError(
    () => parseCombatAction(Buffer.concat([encoded, Buffer.alloc(20)])),
    'protocol',
    'useLocation=false must not carry location bytes',
  );
});

test('unknown CM_* code returns null from parseControllerWave4Payload', () => {
  assert.equal(parseControllerWave4Payload(0, Buffer.alloc(0)), null);
  assert.equal(parseControllerWave4Payload(113, Buffer.alloc(0)), null); // Wave 1
  assert.equal(parseControllerWave4Payload(258, Buffer.alloc(0)), null); // Wave 2
  assert.equal(parseControllerWave4Payload(259, Buffer.alloc(0)), null); // Wave 3
});

test('every truncation offset fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave4Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0x01)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave4Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across Wave 4 codecs', () => {
  // Invalid bool bytes.
  assertError(() => parseGroupLaunchInviteResponse(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 2])), 'protocol', 'launchInvite bool=2');
  const badInc = encodeIncubatorCommit(FIXTURES.find(f => f[0] === 'CM_incubatorCommit')[4]);
  badInc[0] = 3;
  assertError(() => parseIncubatorCommit(badInc), 'protocol', 'incubator committed=3');

  // Oversized counts.
  const badDmg = Buffer.alloc(12);
  badDmg.writeUInt16LE(1025, 10);
  assertError(() => parseCombatDamage(badDmg), 'protocol', 'combatDamage count=1025');

  const badLoot = Buffer.alloc(4);
  badLoot.writeInt32LE(-1, 0);
  assertError(() => parseStaticLootItemData(badLoot), 'protocol', 'staticLoot count=-1');
  badLoot.writeInt32LE(1025, 0);
  assertError(() => parseStaticLootItemData(badLoot), 'protocol', 'staticLoot count=1025');

  // Non-finite floats.
  const badMod = Buffer.alloc(8);
  badMod.writeFloatLE(Number.NaN, 4);
  assertError(() => parseModData(badMod), 'protocol', 'modData NaN');

  const badLightning = Buffer.alloc(7);
  badLightning.writeFloatLE(Number.POSITIVE_INFINITY, 3);
  assertError(() => parseLightningHitShip(badLightning), 'protocol', 'lightning +Infinity');

  const badSlow = encodeSlowDownEffect(FIXTURES.find(f => f[0] === 'CM_slowDownEffect')[4]);
  new DataView(badSlow.buffer, badSlow.byteOffset, badSlow.byteLength)
    .setFloat32(8, Number.NEGATIVE_INFINITY, true);
  assertError(() => parseSlowDownEffect(badSlow), 'protocol', 'slowDown -Infinity');

  // Encoder validation.
  assertError(() => encodeLightningHitShip({ lightningId: 0x10000, side: 0, damage: 1 }), 'invalid', 'u16 overflow');
  assertError(() => encodeEnvironmentHitShip({ nebulaId: 1, side: 128, damage: 1 }), 'invalid', 'i8 overflow');
  assertError(() => encodeShipDamageMessage({ attackerNetworkId: '1', attackerPosition: { x: 0, y: Number.NaN, z: 0 }, damageTotal: 1 }), 'invalid', 'NaN vector');
  assertError(() => encodeModData({ modCrc: 1, value: 1e40 }), 'invalid', 'float32 overflow');
  assertError(() => encodeLightningHitShip({ lightningId: 1, side: 0, damage: -1e40 }), 'invalid', 'float32 negative overflow');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 22 Wave 4 codes', () => {
  let seed = 0x811c9dc5;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE4_CODES);
  for (let i = 0; i < 500; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave4Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
