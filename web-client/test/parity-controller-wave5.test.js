import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import { CONTROLLER_WAVE3_CODES } from '../lib/parity/controller-wave3.js';
import { CONTROLLER_WAVE4_CODES } from '../lib/parity/controller-wave4.js';
import {
  CONTROLLER_WAVE5_CODES,
  CONTROLLER_WAVE5_NAMES_BY_CODE,
  parseControllerWave5Payload,
  parseHarvesterListen,
  encodeHarvesterListen,
  parseHarvesterStopListening,
  encodeHarvesterStopListening,
  parseHarvesterGetResourceData,
  encodeHarvesterGetResourceData,
  parseAnimationAction,
  encodeAnimationAction,
  parseCancelCraftingSession,
  encodeCancelCraftingSession,
  parseRestartCraftingSession,
  encodeRestartCraftingSession,
  parseGetWaypointForObject,
  encodeGetWaypointForObject,
  parseClientLookAtTarget,
  encodeClientLookAtTarget,
  parseMusicFlourish,
  encodeMusicFlourish,
  parseCraftingSessionEnded,
  encodeCraftingSessionEnded,
  parseBiographyRetrieved,
  encodeBiographyRetrieved,
  parseIncubatorStart,
  encodeIncubatorStart,
  parseClientLookAtTargetComponent,
  encodeClientLookAtTargetComponent,
  parseSpaceTerminalRequest,
  encodeSpaceTerminalRequest,
  parseSpaceTerminalResponse,
  encodeSpaceTerminalResponse,
  parseDroidCommandProgramming,
  encodeDroidCommandProgramming,
  parseAskGroupMemberToLaunchIntoSpace,
  encodeAskGroupMemberToLaunchIntoSpace,
  parseRelayGroupLaunchAnswer,
  encodeRelayGroupLaunchAnswer,
  parseGroupOpenLotteryWindow,
  encodeGroupOpenLotteryWindow,
  parseGroupCloseLotteryWindow,
  encodeGroupCloseLotteryWindow,
  parseGroupLotteryWindowHeartbeat,
  encodeGroupLotteryWindowHeartbeat,
  parseSetCurrentWorkingSkill,
  encodeSetCurrentWorkingSkill,
  parseSetProfessionTemplate,
  encodeSetProfessionTemplate,
  parseOpenCustomizationWindow,
  encodeOpenCustomizationWindow,
} from '../lib/parity/controller-wave5.js';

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
  ['CM_clientResourceHarvesterListen', 231, parseHarvesterListen, encodeHarvesterListen, { code: 231, type: 'CM_clientResourceHarvesterListen', id: '501' }],
  ['CM_clientResourceHarvesterStopListening', 232, parseHarvesterStopListening, encodeHarvesterStopListening, { code: 232, type: 'CM_clientResourceHarvesterStopListening', id: '501' }],
  ['CM_clientResourceHarvesterGetResourceData', 233, parseHarvesterGetResourceData, encodeHarvesterGetResourceData, { code: 233, type: 'CM_clientResourceHarvesterGetResourceData', id: '501' }],
  ['CM_animationAction', 242, parseAnimationAction, encodeAnimationAction, { code: 242, type: 'CM_animationAction', text: 'wave_greet' }],
  ['CM_cancelCraftingSession', 272, parseCancelCraftingSession, encodeCancelCraftingSession, { code: 272, type: 'CM_cancelCraftingSession', sequenceId: 7 }],
  ['CM_restartCraftingSession', 273, parseRestartCraftingSession, encodeRestartCraftingSession, { code: 273, type: 'CM_restartCraftingSession', sequenceId: 8 }],
  ['CM_getWaypointForObject', 284, parseGetWaypointForObject, encodeGetWaypointForObject, { code: 284, type: 'CM_getWaypointForObject', id: '888' }],
  ['CM_clientLookAtTarget', 294, parseClientLookAtTarget, encodeClientLookAtTarget, { code: 294, type: 'CM_clientLookAtTarget', id: '999' }],
  ['CM_musicFlourish', 358, parseMusicFlourish, encodeMusicFlourish, { code: 358, type: 'CM_musicFlourish', value: 4 }],
  ['CM_craftingSessionEnded', 450, parseCraftingSessionEnded, encodeCraftingSessionEnded, { code: 450, type: 'CM_craftingSessionEnded', value: true }],
  ['CM_biographyRetrieved', 475, parseBiographyRetrieved, encodeBiographyRetrieved, { code: 475, type: 'CM_biographyRetrieved', characterId: '123456', biography: 'Born on Naboo — café racer.' }],
  [
    'CM_incubatorStart', 605, parseIncubatorStart, encodeIncubatorStart,
    {
      code: 605, type: 'CM_incubatorStart', sessionNumber: 42,
      playerId: '100', terminalId: '200', powerGauge: 100,
      initialPointsSurvival: 1, initialPointsBeastialResilience: 2, initialPointsCunning: 3,
      initialPointsIntelligence: 4, initialPointsAggression: 5, initialPointsHuntersInstinct: 6,
      temperatureGauge: 50, nutrientGauge: 75, initialCreatureColorIndex: 3,
      creatureTemplateName: 'object/mobile/rancor.iff',
    },
  ],
  ['CM_clientLookAtTargetComponent', 1018, parseClientLookAtTargetComponent, encodeClientLookAtTargetComponent, { code: 1018, type: 'CM_clientLookAtTargetComponent', value: 2 }],
  ['CM_spaceTerminalRequest', 1052, parseSpaceTerminalRequest, encodeSpaceTerminalRequest, { code: 1052, type: 'CM_spaceTerminalRequest', id: '321' }],
  [
    'CM_spaceTerminalResponse', 1053, parseSpaceTerminalResponse, encodeSpaceTerminalResponse,
    {
      code: 1053, type: 'CM_spaceTerminalResponse',
      terminals: [{ id: '1', name: 'mos_eisley' }, { id: '2', name: 'theed' }],
    },
  ],
  [
    'CM_droidCommandProgramming', 1078, parseDroidCommandProgramming, encodeDroidCommandProgramming,
    {
      code: 1078, type: 'CM_droidCommandProgramming',
      commands: ['/follow', '/stay'],
      chipsToAdd: ['1001', '1002'],
      chipsToRemove: ['1003'],
      droidControlDevice: '2000',
    },
  ],
  ['CM_askGroupMemberToLaunchIntoSpace', 1080, parseAskGroupMemberToLaunchIntoSpace, encodeAskGroupMemberToLaunchIntoSpace, { code: 1080, type: 'CM_askGroupMemberToLaunchIntoSpace', id: '777' }],
  ['CM_relayGroupMemberInvitationToLaunchAnswer', 1082, parseRelayGroupLaunchAnswer, encodeRelayGroupLaunchAnswer, { code: 1082, type: 'CM_relayGroupMemberInvitationToLaunchAnswer', memberId: '777', accepted: false }],
  ['CM_groupOpenLotteryWindowOnClient', 1085, parseGroupOpenLotteryWindow, encodeGroupOpenLotteryWindow, { code: 1085, type: 'CM_groupOpenLotteryWindowOnClient', id: '444' }],
  ['CM_groupCloseLotteryWindowOnClient', 1086, parseGroupCloseLotteryWindow, encodeGroupCloseLotteryWindow, { code: 1086, type: 'CM_groupCloseLotteryWindowOnClient', id: '444' }],
  ['CM_groupLotteryWindowHeartbeat', 1087, parseGroupLotteryWindowHeartbeat, encodeGroupLotteryWindowHeartbeat, { code: 1087, type: 'CM_groupLotteryWindowHeartbeat', id: '444' }],
  ['CM_setCurrentWorkingSkill', 1115, parseSetCurrentWorkingSkill, encodeSetCurrentWorkingSkill, { code: 1115, type: 'CM_setCurrentWorkingSkill', text: 'crafting_weaponsmith_novice' }],
  ['CM_setProfessionTemplate', 1116, parseSetProfessionTemplate, encodeSetProfessionTemplate, { code: 1116, type: 'CM_setProfessionTemplate', text: 'trader_0b' }],
  ['CM_openCustomizationWindow', 1226, parseOpenCustomizationWindow, encodeOpenCustomizationWindow, { code: 1226, type: 'CM_openCustomizationWindow', targetId: '555', paletteName: 'color_index' }],
];

test('CONTROLLER_WAVE5_CODES is 24 unique codes disjoint from Waves 1-4 (90 total Waves 2-5)', () => {
  const wave2Codes = new Set(Object.values(CONTROLLER_WAVE2_CODES));
  const wave3Codes = new Set(Object.values(CONTROLLER_WAVE3_CODES));
  const wave4Codes = new Set(Object.values(CONTROLLER_WAVE4_CODES));
  const entries = Object.entries(CONTROLLER_WAVE5_CODES);
  assert.equal(entries.length, 24);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE5_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE5_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 24);

  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE5_CODES[name], code);
    assert.equal(CONTROLLER_WAVE5_NAMES_BY_CODE[code], name);
    assert.equal(WAVE1_CODES.has(code), false, `${name} (${code}) overlaps Wave 1`);
    assert.equal(wave2Codes.has(code), false, `${name} (${code}) overlaps Wave 2`);
    assert.equal(wave3Codes.has(code), false, `${name} (${code}) overlaps Wave 3`);
    assert.equal(wave4Codes.has(code), false, `${name} (${code}) overlaps Wave 4`);
  }
  assert.equal(wave2Codes.size + wave3Codes.size + wave4Codes.size + entries.length, 90);
});

test('all 24 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    assert.ok(encoded.length > 0, `${name} encoded non-empty`);

    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave5Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave5Payload(code, view), sample, `${name} Uint8Array`);

    const framed = Buffer.concat([Buffer.of(0xca, 0xfe), encoded, Buffer.of(0xba)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave5Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0xba, `${name} Reader sentinel`);
  }
});

test('unknown CM_* code returns null from parseControllerWave5Payload', () => {
  for (const other of [0, 113, 204, 229, 258]) {
    assert.equal(parseControllerWave5Payload(other, Buffer.alloc(0)), null);
  }
});

test('every truncation offset fails strictly for all 24 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave5Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 24 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0x00)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave5Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across Wave 5 codecs', () => {
  assertError(() => parseCraftingSessionEnded(Buffer.of(2)), 'protocol', 'craftingSessionEnded bool=2');
  assertError(() => parseRelayGroupLaunchAnswer(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 9])), 'protocol', 'relayLaunch bool=9');

  const badTerm = Buffer.alloc(4);
  badTerm.writeInt32LE(-1, 0);
  assertError(() => parseSpaceTerminalResponse(badTerm), 'protocol', 'spaceTerminal count=-1');
  badTerm.writeInt32LE(1025, 0);
  assertError(() => parseSpaceTerminalResponse(badTerm), 'protocol', 'spaceTerminal count=1025');

  const badDroid = Buffer.alloc(4);
  badDroid.writeInt32LE(1025, 0);
  assertError(() => parseDroidCommandProgramming(badDroid), 'protocol', 'droid commands count=1025');

  assertError(() => encodeCraftingSessionEnded({ value: 1 }), 'invalid', 'non-boolean value');
  assertError(() => encodeBiographyRetrieved({ characterId: '1', biography: '\ud800' }), 'invalid', 'lone surrogate');
  assertError(() => encodeDroidCommandProgramming({ commands: [], chipsToAdd: ['abc'], chipsToRemove: [], droidControlDevice: '1' }), 'invalid', 'bad chip NetworkId');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 24 Wave 5 codes', () => {
  let seed = 0x13579bdf;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE5_CODES);
  for (let i = 0; i < 500; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave5Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
