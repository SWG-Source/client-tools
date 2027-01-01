import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import { CONTROLLER_WAVE3_CODES } from '../lib/parity/controller-wave3.js';
import { CONTROLLER_WAVE4_CODES } from '../lib/parity/controller-wave4.js';
import { CONTROLLER_WAVE5_CODES } from '../lib/parity/controller-wave5.js';
import { CONTROLLER_WAVE6_CODES } from '../lib/parity/controller-wave6.js';
import {
  CONTROLLER_WAVE7_CODES,
  CONTROLLER_WAVE7_NAMES_BY_CODE,
  parseControllerWave7Payload,
  parseNpcConversationSelect,
  encodeNpcConversationSelect,
  parseGetTokenForObject,
  encodeGetTokenForObject,
  parseCombatAimToClient,
  encodeCombatAimToClient,
  parseSetMentalStateTowardClampBehavior,
  encodeSetMentalStateTowardClampBehavior,
  parseSetMentalStateDecay,
  encodeSetMentalStateDecay,
  parseSetOwnerId,
  encodeSetOwnerId,
  parseForwardNpcConversationMessage,
  encodeForwardNpcConversationMessage,
  parseCharacterMatchRetrieved,
  encodeCharacterMatchRetrieved,
  parseStartingLocations,
  encodeStartingLocations,
  parseStartingLocationSelectionResult,
  encodeStartingLocationSelectionResult,
  parseDisconnect,
  encodeDisconnect,
  parseEmergencyDismountForRider,
  encodeEmergencyDismountForRider,
  parseDetachRiderForMount,
  encodeDetachRiderForMount,
  parseObjectMenuDirty,
  encodeObjectMenuDirty,
  parseAttributesDirty,
  encodeAttributesDirty,
  parseImageDesignerCancel,
  encodeImageDesignerCancel,
  parseIncubatorCancel,
  encodeIncubatorCancel,
  parseFormDataForEdit,
  encodeFormDataForEdit,
  parseServerAsteroidDebugData,
  encodeServerAsteroidDebugData,
  parseCommPlayer,
  encodeCommPlayer,
  parsePlayerTransitioningOut,
  encodePlayerTransitioningOut,
  parsePlayerTransitioningIn,
  encodePlayerTransitioningIn,
  parseLockPlayerShipInput,
  encodeLockPlayerShipInput,
  parseUnlockPlayerShipInput,
  encodeUnlockPlayerShipInput,
  parseRemoveSlowDownEffect,
  encodeRemoveSlowDownEffect,
  parseRequestActivateQuest,
  encodeRequestActivateQuest,
  parseRequestCompleteQuest,
  encodeRequestCompleteQuest,
  parseForceActivateQuest,
  encodeForceActivateQuest,
  parseJump,
  encodeJump,
  parseClientIntendedTarget,
  encodeClientIntendedTarget,
  parseCustomizeFinished,
  encodeCustomizeFinished,
  parseClientMinigameOpen,
  encodeClientMinigameOpen,
  parseClientMinigameClose,
  encodeClientMinigameClose,
  parseClientMinigameResult,
  encodeClientMinigameResult,
  parseAbandonPlayerQuest,
  encodeAbandonPlayerQuest,
  parseOpenRecipe,
  encodeOpenRecipe,
} from '../lib/parity/controller-wave7.js';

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

const SAMPLE_PROSE = {
  stringId: { table: 'sui', index: 2, name: 'fwd' },
  actor: { id: '10', stringId: { table: '', index: 0, name: '' }, str: 'NPC' },
  target: { id: '20', stringId: { table: '', index: 0, name: '' }, str: 'Player' },
  other: { id: '0', stringId: { table: '', index: 0, name: '' }, str: '' },
  digitInteger: 7,
  digitFloat: 2.5,
  complexGrammar: false,
};

const SAMPLE_IDC = {
  code: 569, type: 'CM_imageDesignerCancel',
  designerId: '10', recipientId: '20', terminalId: '0',
  newHairSet: false, newHairAsset: '', hairCustomizationData: '',
  designType: 0, startingTime: 1700000000, designerRequiredCredits: 0, recipientPaidCredits: 0,
  accepted: false, origin: 0, bodySkillMod: 0, faceSkillMod: 0, markingsSkillMod: 0, hairSkillMod: 0,
  morphChanges: [{ name: 'height', value: 0.5 }],
  indexChanges: [{ name: 'color_skin', value: 2 }],
  holoEmote: '',
};

const SAMPLE_INC = {
  code: 607, type: 'CM_incubatorCancel', committed: false,
  terminalId: '1', slot1Id: '0', slot2Id: '0', slot3Id: '0', slot4Id: '0',
  initialPointsSurvival: 0, initialPointsBeastialResilience: 0, initialPointsCunning: 0,
  initialPointsIntelligence: 0, initialPointsAggression: 0, initialPointsHuntersInstinct: 0,
  totalPointsSurvival: 0, totalPointsBeastialResilience: 0, totalPointsCunning: 0,
  totalPointsIntelligence: 0, totalPointsAggression: 0, totalPointsHuntersInstinct: 0,
  temperatureGauge: 0, nutrientGauge: 0, newCreatureColorIndex: 0,
};

const SAMPLE_VD = [
  { name: 'win', type: 'bool', value: true },
  { name: 'score', type: 'signed int', value: -42 },
  { name: 'ratio', type: 'float', value: 1.5 },
  { name: 'tableId', type: 'object id', value: '99999' },
  { name: 'game', type: 'string', value: 'sabacc' },
];

const FIXTURES = [
  ['CM_npcConversationSelect', 225, parseNpcConversationSelect, encodeNpcConversationSelect, { code: 225, type: 'CM_npcConversationSelect' }],
  ['CM_getTokenForObject', 276, parseGetTokenForObject, encodeGetTokenForObject, { code: 276, type: 'CM_getTokenForObject', id: '101' }],
  ['CM_combatAimToClient', 295, parseCombatAimToClient, encodeCombatAimToClient, { code: 295, type: 'CM_combatAimToClient', id: '102' }],
  ['CM_setMentalStateTowardClampBehavior', 334, parseSetMentalStateTowardClampBehavior, encodeSetMentalStateTowardClampBehavior, { code: 334, type: 'CM_setMentalStateTowardClampBehavior', targetId: '103', mentalState: 1, value: 0.5, behavior: 2 }],
  ['CM_setMentalStateDecay', 336, parseSetMentalStateDecay, encodeSetMentalStateDecay, { code: 336, type: 'CM_setMentalStateDecay', mentalState: 0, decay: 0.25 }],
  ['CM_setOwnerId', 339, parseSetOwnerId, encodeSetOwnerId, { code: 339, type: 'CM_setOwnerId', id: '104' }],
  ['CM_forwardNpcConversationMessage', 357, parseForwardNpcConversationMessage, encodeForwardNpcConversationMessage, { code: 357, type: 'CM_forwardNpcConversationMessage', stringId: { table: 'c', index: 1, name: 'hi' }, prosePackage: SAMPLE_PROSE, text: 'Hello!' }],
  [
    'CM_characterMatchRetrieved', 487, parseCharacterMatchRetrieved, encodeCharacterMatchRetrieved,
    {
      code: 487, type: 'CM_characterMatchRetrieved',
      matchingCharacterData: [{
        characterId: '1001', characterName: 'Luke', species: 1, profession: 2, level: 90, faction: 42,
        guildName: 'Rogue', guildAbbrev: 'RS', groupId: '500',
        locationPlanet: 'tatooine', locationRegion: 'Mos Eisley', locationPlayerCity: '',
        ctsSourceGalaxy: ['bria', 'corbantis'],
        characterInterests: { numInUseBytes: 2, numInUseBits: 11, bytes: [0x55, 0x03] },
      }],
      matchingCharacterBiography: [{ characterId: '1001', biography: 'Pilot' }],
      matchingCharacterGroup: [{
        characterId: '1001',
        members: [{ groupMemberId: '1002', groupMemberName: 'Han', groupMemberLevel: 90, groupMemberProfession: 3 }],
      }],
      hasMoreMatches: true,
    },
  ],
  [
    'CM_startingLocations', 508, parseStartingLocations, encodeStartingLocations,
    {
      code: 508, type: 'CM_startingLocations',
      locations: [{
        location: { name: 'mos_eisley', planet: 'tatooine', x: 3528, z: -4804, cellId: '0', image: 'mos_eisley.dds', descriptionId: 'mos_eisley_d' },
        available: true,
      }],
    },
  ],
  ['CM_startingLocationSelectionResult', 509, parseStartingLocationSelectionResult, encodeStartingLocationSelectionResult, { code: 509, type: 'CM_startingLocationSelectionResult', locationName: 'mos_eisley', accepted: true }],
  ['CM_disconnect', 517, parseDisconnect, encodeDisconnect, { code: 517, type: 'CM_disconnect' }],
  ['CM_emergencyDismountForRider', 540, parseEmergencyDismountForRider, encodeEmergencyDismountForRider, { code: 540, type: 'CM_emergencyDismountForRider' }],
  ['CM_detachRiderForMount', 541, parseDetachRiderForMount, encodeDetachRiderForMount, { code: 541, type: 'CM_detachRiderForMount' }],
  ['CM_objectMenuDirty', 555, parseObjectMenuDirty, encodeObjectMenuDirty, { code: 555, type: 'CM_objectMenuDirty' }],
  ['CM_attributesDirty', 556, parseAttributesDirty, encodeAttributesDirty, { code: 556, type: 'CM_attributesDirty' }],
  ['CM_imageDesignerCancel', 569, parseImageDesignerCancel, encodeImageDesignerCancel, SAMPLE_IDC],
  ['CM_incubatorCancel', 607, parseIncubatorCancel, encodeIncubatorCancel, SAMPLE_INC],
  ['CM_formDataForEdit', 1000, parseFormDataForEdit, encodeFormDataForEdit, { code: 1000, type: 'CM_formDataForEdit', id: '201', text: 'Form — é' }],
  ['CM_serverAsteroidDebugData', 1014, parseServerAsteroidDebugData, encodeServerAsteroidDebugData, { code: 1014, type: 'CM_serverAsteroidDebugData', spheres: [{ center: { x: 1, y: 2, z: 3 }, radius: 12.5 }] }],
  ['CM_commPlayer', 1015, parseCommPlayer, encodeCommPlayer, { code: 1015, type: 'CM_commPlayer', id: '202', text: 'Incoming transmission' }],
  ['CM_playerTransitioningOut', 1023, parsePlayerTransitioningOut, encodePlayerTransitioningOut, { code: 1023, type: 'CM_playerTransitioningOut' }],
  ['CM_playerTransitioningIn', 1024, parsePlayerTransitioningIn, encodePlayerTransitioningIn, { code: 1024, type: 'CM_playerTransitioningIn' }],
  ['CM_lockPlayerShipInputOnClient', 1070, parseLockPlayerShipInput, encodeLockPlayerShipInput, { code: 1070, type: 'CM_lockPlayerShipInputOnClient' }],
  ['CM_unlockPlayerShipInputOnClient', 1071, parseUnlockPlayerShipInput, encodeUnlockPlayerShipInput, { code: 1071, type: 'CM_unlockPlayerShipInputOnClient' }],
  ['CM_removeSlowDownEffect', 1094, parseRemoveSlowDownEffect, encodeRemoveSlowDownEffect, { code: 1094, type: 'CM_removeSlowDownEffect' }],
  ['CM_requestActivateQuest', 1207, parseRequestActivateQuest, encodeRequestActivateQuest, { code: 1207, type: 'CM_requestActivateQuest', value: 123 }],
  ['CM_requestCompleteQuest', 1208, parseRequestCompleteQuest, encodeRequestCompleteQuest, { code: 1208, type: 'CM_requestCompleteQuest', value: 123 }],
  ['CM_forceActivateQuest', 1214, parseForceActivateQuest, encodeForceActivateQuest, { code: 1214, type: 'CM_forceActivateQuest', value: 124 }],
  ['CM_jump', 1215, parseJump, encodeJump, { code: 1215, type: 'CM_jump' }],
  ['CM_clientIntendedTarget', 1221, parseClientIntendedTarget, encodeClientIntendedTarget, { code: 1221, type: 'CM_clientIntendedTarget', id: '303' }],
  ['CM_customizeFinished', 1225, parseCustomizeFinished, encodeCustomizeFinished, { code: 1225, type: 'CM_customizeFinished', targetId: '304', paletteName: 'color_0' }],
  ['CM_clientMinigameOpen', 1241, parseClientMinigameOpen, encodeClientMinigameOpen, { code: 1241, type: 'CM_clientMinigameOpen', entries: SAMPLE_VD }],
  ['CM_clientMinigameClose', 1242, parseClientMinigameClose, encodeClientMinigameClose, { code: 1242, type: 'CM_clientMinigameClose', entries: [] }],
  ['CM_clientMinigameResult', 1243, parseClientMinigameResult, encodeClientMinigameResult, { code: 1243, type: 'CM_clientMinigameResult', entries: SAMPLE_VD }],
  ['CM_abandonPlayerQuest', 1247, parseAbandonPlayerQuest, encodeAbandonPlayerQuest, { code: 1247, type: 'CM_abandonPlayerQuest', id: '404' }],
  ['CM_openRecipe', 1248, parseOpenRecipe, encodeOpenRecipe, { code: 1248, type: 'CM_openRecipe', id: '505' }],
];

test('CONTROLLER_WAVE7_CODES is 36 unique codes disjoint from Waves 1-6 (150 total Waves 2-7)', () => {
  const prevSets = [
    WAVE1_CODES,
    new Set(Object.values(CONTROLLER_WAVE2_CODES)),
    new Set(Object.values(CONTROLLER_WAVE3_CODES)),
    new Set(Object.values(CONTROLLER_WAVE4_CODES)),
    new Set(Object.values(CONTROLLER_WAVE5_CODES)),
    new Set(Object.values(CONTROLLER_WAVE6_CODES)),
  ];
  const entries = Object.entries(CONTROLLER_WAVE7_CODES);
  assert.equal(entries.length, 36);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE7_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE7_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 36);

  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE7_CODES[name], code);
    assert.equal(CONTROLLER_WAVE7_NAMES_BY_CODE[code], name);
    for (let w = 0; w < prevSets.length; w += 1) {
      assert.equal(prevSets[w].has(code), false, `${name} (${code}) overlaps Wave ${w + 1}`);
    }
  }
  const totalWaves2to7 = prevSets.slice(1).reduce((sum, s) => sum + s.size, 0) + entries.length;
  assert.equal(totalWaves2to7, 150);
});

test('all 36 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave7Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave7Payload(code, view), sample, `${name} Uint8Array`);

    const framed = Buffer.concat([Buffer.of(0xab, 0xcd), encoded, Buffer.of(0xef)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave7Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0xef, `${name} Reader sentinel`);
  }
});

test('unknown CM_* code returns null from parseControllerWave7Payload', () => {
  for (const other of [0, 113, 204, 229, 258, 301, 231]) {
    assert.equal(parseControllerWave7Payload(other, Buffer.alloc(0)), null);
  }
});

test('every truncation offset fails strictly for all 36 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave7Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 36 codecs (including empty packNothing payloads)', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0x00)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave7Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across Wave 7 codecs', () => {
  // ValueDictionary unknown type tag rejected on both parse and encode.
  assertError(
    () => encodeClientMinigameOpen({ entries: [{ name: 'bad', type: 'double', value: 1.5 }] }),
    'invalid',
    'ValueDictionary unknown type encode',
  );
  const badVd = Buffer.concat([
    Buffer.from([1, 0, 0, 0]),
    Buffer.from([1, 0, 0x61]),
    Buffer.from([3, 0, 0x66, 0x6f, 0x6f]),
  ]);
  assertError(() => parseClientMinigameOpen(badVd), 'protocol', 'ValueDictionary unknown type parse');

  // Empty BitArray (numInUseBytes=0, numInUseBits=0) round-trips without byte payload.
  const emptyBitMatch = {
    code: 487, type: 'CM_characterMatchRetrieved',
    matchingCharacterData: [{
      characterId: '1', characterName: '', species: 0, profession: 0, level: 1, faction: 0,
      guildName: '', guildAbbrev: '', groupId: '0', locationPlanet: '', locationRegion: '',
      locationPlayerCity: '', ctsSourceGalaxy: [],
      characterInterests: { numInUseBytes: 0, numInUseBits: 0, bytes: [] },
    }],
    matchingCharacterBiography: [], matchingCharacterGroup: [], hasMoreMatches: false,
  };
  assert.deepEqual(parseCharacterMatchRetrieved(encodeCharacterMatchRetrieved(emptyBitMatch)), emptyBitMatch);

  // Sphere NaN radius rejected.
  const badSpheres = encodeServerAsteroidDebugData(FIXTURES.find(f => f[0] === 'CM_serverAsteroidDebugData')[4]);
  new DataView(badSpheres.buffer, badSpheres.byteOffset, badSpheres.byteLength)
    .setFloat32(badSpheres.length - 4, Number.NaN, true);
  assertError(() => parseServerAsteroidDebugData(badSpheres), 'protocol', 'sphere NaN radius');

  // StartingLocationSelectionResult invalid bool.
  assertError(
    () => parseStartingLocationSelectionResult(Buffer.from([0, 0, 2])),
    'protocol',
    'startingLocationResult bool=2',
  );

  // MentalStateDecay non-finite float.
  const badDecay = Buffer.alloc(8);
  badDecay.writeFloatLE(Number.POSITIVE_INFINITY, 4);
  assertError(() => parseSetMentalStateDecay(badDecay), 'protocol', 'mentalStateDecay +Infinity');
  assertError(() => encodeSetMentalStateDecay({ mentalState: 0, decay: 1e40 }), 'invalid', 'float32 overflow');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 36 Wave 7 codes', () => {
  let seed = 0xdeadc0de;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE7_CODES);
  for (let i = 0; i < 700; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave7Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
