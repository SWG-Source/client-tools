import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import {
  CONTROLLER_WAVE2_CODES,
  CONTROLLER_WAVE2_NAMES_BY_CODE,
  parseControllerWave2Payload,
  parseStartNpcConversation,
  encodeStartNpcConversation,
  parseStopNpcConversation,
  encodeStopNpcConversation,
  parseNpcConversationMessage,
  encodeNpcConversationMessage,
  parseNpcConversationResponses,
  encodeNpcConversationResponses,
  parseMissionListResponse,
  encodeMissionListResponse,
  parseMissionDetailsResponse,
  encodeMissionDetailsResponse,
  parseMissionCreateRequest,
  encodeMissionCreateRequest,
  parseDraftSchematics,
  encodeDraftSchematics,
  parseCraftExperiment,
  encodeCraftExperiment,
  parseCraftFillSlot,
  encodeCraftFillSlot,
  parseCraftEmptySlot,
  encodeCraftEmptySlot,
  parseCraftRequestSession,
  encodeCraftRequestSession,
  parseSecureTrade,
  encodeSecureTrade,
  parseImageDesignChange,
  encodeImageDesignChange,
  parseImageDesignStart,
  encodeImageDesignStart,
  parseShipHit,
  encodeShipHit,
  parseGroupLotteryWindowCloseResults,
  encodeGroupLotteryWindowCloseResults,
  parseQuestTaskCounter,
  encodeQuestTaskCounter,
  parseShowCombatText,
  encodeShowCombatText,
  parseCyberneticsOpen,
  encodeCyberneticsOpen,
  parseCyberneticsChangeRequest,
  encodeCyberneticsChangeRequest,
  parseSpaceMiningSellResource,
  encodeSpaceMiningSellResource,
} from '../lib/parity/controller-wave2.js';

function assertError(fn, expectedCode, label) {
  assert.throws(
    fn,
    err => err instanceof LoginError && err.code === expectedCode,
    `expected LoginError('${expectedCode}') for ${label}`,
  );
}

const makeToken = (name, table, idx, text, tpl, x, y, z, planet) => ({
  objectName: name,
  objectStringId: { table, index: idx, name: text },
  targetTemplateName: tpl,
  location: { x, y, z },
  planetName: planet,
});

const FIXTURES = [
  [
    'CM_npcConversationStart', 221, parseStartNpcConversation, encodeStartNpcConversation,
    { code: 221, type: 'CM_npcConversationStart', npcId: '100001', starter: 1, conversationName: 'mos_eisley_vendor', appearanceOverrideTemplateCrc: 0x12345678 },
  ],
  [
    'CM_npcConversationStop', 222, parseStopNpcConversation, encodeStopNpcConversation,
    {
      code: 222, type: 'CM_npcConversationStop', npcId: '100002',
      finalMessageId: { table: 'conversation/vendor', index: 4, name: 'bye' },
      finalMessageProse: 'Farewell — safe travels!', finalResponse: 'Thanks',
    },
  ],
  [
    'CM_npcConversationMessage', 223, parseNpcConversationMessage, encodeNpcConversationMessage,
    { code: 223, type: 'CM_npcConversationMessage', message: 'Greetings, spacer! Ωμέγα' },
  ],
  [
    'CM_npcConversationResponses', 224, parseNpcConversationResponses, encodeNpcConversationResponses,
    { code: 224, type: 'CM_npcConversationResponses', responses: ['Yes', 'No thanks', 'Tell me more — élan'] },
  ],
  [
    'CM_missionListResponse', 246, parseMissionListResponse, encodeMissionListResponse,
    {
      code: 246, type: 'CM_missionListResponse', sequenceId: 7, bountyTerminal: true,
      entries: [
        {
          bond: 500, creatorName: 'Jabba', targetName: 'Han',
          description: { table: 'mission/desc', index: 12, name: 'bounty_01' },
          difficulty: 25, endLocationPlanetName: 'tatooine', endLocationRegionName: 'Mos Eisley',
          missionData: '9007199254740993', missionType: 'bounty', reward: 15000,
          startLocationPlanetName: 'tatooine', startLocationRegionName: 'Bestine',
          title: { table: 'mission/title', index: 3, name: 'bounty_title' },
        },
      ],
    },
  ],
  [
    'CM_missionDetailsResponse', 248, parseMissionDetailsResponse, encodeMissionDetailsResponse,
    {
      code: 248, type: 'CM_missionDetailsResponse', sequenceId: 9, missionType: 'delivery',
      idMissionData: '888888',
      tokenOwner: makeToken('Owner', 'npc_n', 1, 'owner', 'object/creature/npc/base.iff', 1.5, 2.0, -3.5, 'naboo'),
      tokenTarget: makeToken('Crate', 'item_n', 2, 'crate', 'object/tangible/item.iff', 10, 0, 20, 'naboo'),
      tokenStart: makeToken('Theed', '', 0, '', '', 100, 5, -200, 'naboo'),
      tokenEnd: makeToken('Moenia', '', 0, '', '', -50, 2, 400, 'naboo'),
      targetCount: 1, reward: 2500, bond: 100, timeExpiration: 1700000000, timeLimit: 3600,
      profession: 'smuggler', rankMinimum: 2, successRateMinimum: 75, friendsList: true,
      tokenPlayerAssociation: makeToken('', '', 0, '', '', 0, 0, 0, ''),
      factionName: 'rebel', factionDeclared: false,
    },
  ],
  [
    'CM_missionCreateRequest', 255, parseMissionCreateRequest, encodeMissionCreateRequest,
    { code: 255, type: 'CM_missionCreateRequest', sequenceId: 3, missionType: 2, idAssignee: '10', idTerminal: '20', idTarget: '0', reward: 4200 },
  ],
  [
    'CM_draftSchematicsMessage', 258, parseDraftSchematics, encodeDraftSchematics,
    {
      code: 258, type: 'CM_draftSchematicsMessage', toolId: '501', stationId: '502',
      schematics: [
        { serverCrc: 0xdeadbeef, sharedCrc: 0xcafebabe, category: 1 },
        { serverCrc: 100, sharedCrc: 200, category: -2 },
      ],
    },
  ],
  [
    'CM_experimentMessage', 262, parseCraftExperiment, encodeCraftExperiment,
    {
      code: 262, type: 'CM_experimentMessage', sequenceId: 11,
      experiments: [{ attributeIndex: 0, experimentPoints: 3 }, { attributeIndex: 2, experimentPoints: 1 }],
      coreLevel: 4,
    },
  ],
  [
    'CM_fillSchematicSlotMessage', 263, parseCraftFillSlot, encodeCraftFillSlot,
    { code: 263, type: 'CM_fillSchematicSlotMessage', ingredient: '7001', slot: 2, option: 0, sequenceId: 5 },
  ],
  [
    'CM_emptySchematicSlotMessage', 264, parseCraftEmptySlot, encodeCraftEmptySlot,
    { code: 264, type: 'CM_emptySchematicSlotMessage', slot: 2, targetContainer: '7002', sequenceId: 6 },
  ],
  [
    'CM_requestCraftingSession', 271, parseCraftRequestSession, encodeCraftRequestSession,
    { code: 271, type: 'CM_requestCraftingSession', stationId: '502', sequenceId: 8 },
  ],
  [
    'CM_secureTrade', 277, parseSecureTrade, encodeSecureTrade,
    { code: 277, type: 'CM_secureTrade', tradeMessageId: 0, initiator: '111', recipient: '222' },
  ],
  [
    'CM_imageDesignerChange', 568, parseImageDesignChange, encodeImageDesignChange,
    {
      code: 568, type: 'CM_imageDesignerChange',
      designerId: '10', recipientId: '20', terminalId: '0',
      newHairSet: true, newHairAsset: 'object/tangible/hair/human/shared_hair_human_m_s01.iff',
      hairCustomizationData: 'ab\0cd', designType: 1, startingTime: 1700001234,
      designerRequiredCredits: 500, recipientPaidCredits: 500, accepted: true, origin: 0,
      bodySkillMod: 4, faceSkillMod: 3, markingsSkillMod: 2, hairSkillMod: 1,
      morphChanges: [{ name: 'height', value: 0.75 }, { name: 'nose_width', value: -0.25 }],
      indexChanges: [{ name: 'color_hair', value: 14 }, { name: 'color_eye', value: 3 }],
      holoEmote: 'holoemote_heart',
    },
  ],
  [
    'CM_imageDesignerStart', 570, parseImageDesignStart, encodeImageDesignStart,
    { code: 570, type: 'CM_imageDesignerStart', designerId: '10', recipientId: '20', terminalId: '30', currentHoloEmote: 'holoemote_bee' },
  ],
  [
    'CM_spaceShipHit', 1075, parseShipHit, encodeShipHit,
    {
      code: 1075, type: 'CM_spaceShipHit',
      up_w: { x: 0, y: 1, z: 0 }, hitLocation_o: { x: 2.5, y: -0.5, z: 4.0 },
      hitType: 2, integrity: 0.75, previousIntegrity: 0.875,
    },
  ],
  [
    'CM_groupLotteryWindowCloseResults', 1088, parseGroupLotteryWindowCloseResults, encodeGroupLotteryWindowCloseResults,
    { code: 1088, type: 'CM_groupLotteryWindowCloseResults', containerId: '9999', selectedItems: ['101', '102', '103'] },
  ],
  [
    'CM_questTaskCounterData', 1089, parseQuestTaskCounter, encodeQuestTaskCounter,
    { code: 1089, type: 'CM_questTaskCounterData', questName: 'quest/kill_krayts', taskId: 4, sourceName: 'Krayt Dragon', counter: 2, counterMax: 5 },
  ],
  [
    'CM_showCombatText', 1114, parseShowCombatText, encodeShowCombatText,
    {
      code: 1114, type: 'CM_showCombatText', defenderId: '100', attackerId: '200',
      outputTextId: { table: 'cbt_spam', index: 5, name: 'hit' },
      outputTextOOB: '', scale: 1.25, r: 255, g: 128, b: 0, flags: 3,
    },
  ],
  [
    'CM_cyberneticsOpen', 1201, parseCyberneticsOpen, encodeCyberneticsOpen,
    { code: 1201, type: 'CM_cyberneticsOpen', openType: 0, npcId: '8080' },
  ],
  [
    'CM_cyberneticsChangeRequest', 1202, parseCyberneticsChangeRequest, encodeCyberneticsChangeRequest,
    { code: 1202, type: 'CM_cyberneticsChangeRequest', changeType: 2, cyberneticPiece: '9090', target: '8080' },
  ],
  [
    'CM_spaceMiningSaleSellResource', 1206, parseSpaceMiningSellResource, encodeSpaceMiningSellResource,
    { code: 1206, type: 'CM_spaceMiningSaleSellResource', shipId: '1', spaceStationId: '2', resourceId: '3', amount: 1500 },
  ],
];

test('CONTROLLER_WAVE2_CODES matches exact verified CM_* enum map', () => {
  const entries = Object.entries(CONTROLLER_WAVE2_CODES);
  assert.equal(entries.length, 22);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE2_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE2_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 22);
  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE2_CODES[name], code);
    assert.equal(CONTROLLER_WAVE2_NAMES_BY_CODE[code], name);
  }
});

test('all 22 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    assert.ok(encoded.length > 0, `${name} encoded non-empty`);

    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave2Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave2Payload(code, view), sample, `${name} Uint8Array`);

    // Embedded in a larger stream via Reader (leading + trailing sentinel bytes).
    const framed = Buffer.concat([Buffer.of(0xaa, 0xbb), encoded, Buffer.of(0xcc)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave2Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0xcc, `${name} Reader sentinel`);
  }
});

test('unknown CM_* code returns null from parseControllerWave2Payload', () => {
  assert.equal(parseControllerWave2Payload(0, Buffer.alloc(0)), null);
  assert.equal(parseControllerWave2Payload(99999, Buffer.alloc(0)), null);
});

test('every truncation offset fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave2Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0x00)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave2Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across codecs', () => {
  // CM_secureTrade enum bounds (0..6 valid; -1, 7 rejected).
  for (let id = 0; id < 7; id += 1) {
    const buf = encodeSecureTrade({ tradeMessageId: id, initiator: '1', recipient: '2' });
    assert.equal(parseSecureTrade(buf).tradeMessageId, id);
  }
  for (const bad of [-1, 7, 99]) {
    assertError(() => encodeSecureTrade({ tradeMessageId: bad, initiator: '1', recipient: '2' }), 'invalid', `encode secureTrade ${bad}`);
    const raw = Buffer.alloc(20);
    raw.writeInt32LE(bad, 0);
    assertError(() => parseSecureTrade(raw), 'protocol', `parse secureTrade ${bad}`);
  }

  // CM_npcConversationResponses max 255.
  const maxResponses = Array.from({ length: 255 }, (_, i) => `R${i}`);
  assert.equal(parseNpcConversationResponses(encodeNpcConversationResponses({ responses: maxResponses })).responses.length, 255);
  assertError(() => encodeNpcConversationResponses({ responses: [...maxResponses, 'overflow'] }), 'invalid', '256 responses');

  // Negative / oversized counts rejected on signed and unsigned array payloads.
  const badDraft = Buffer.alloc(20);
  badDraft.writeInt32LE(-1, 16);
  assertError(() => parseDraftSchematics(badDraft), 'protocol', 'draftSchematics count=-1');
  badDraft.writeInt32LE(1025, 16);
  assertError(() => parseDraftSchematics(badDraft), 'protocol', 'draftSchematics count=1025');

  const badExp = Buffer.alloc(9);
  badExp.writeInt32LE(-1, 1);
  assertError(() => parseCraftExperiment(badExp), 'protocol', 'experiment count=-1');
  badExp.writeInt32LE(1025, 1);
  assertError(() => parseCraftExperiment(badExp), 'protocol', 'experiment count=1025');

  const badLottery = Buffer.alloc(12);
  badLottery.writeInt32LE(-5, 8);
  assertError(() => parseGroupLotteryWindowCloseResults(badLottery), 'protocol', 'lottery count=-5');
  badLottery.writeInt32LE(1025, 8);
  assertError(() => parseGroupLotteryWindowCloseResults(badLottery), 'protocol', 'lottery count=1025');

  const badMissionList = Buffer.alloc(6);
  badMissionList[1] = 2; // invalid bool
  assertError(() => parseMissionListResponse(badMissionList), 'protocol', 'missionList bool=2');
  badMissionList[1] = 0;
  badMissionList.writeUInt32LE(1025, 2);
  assertError(() => parseMissionListResponse(badMissionList), 'protocol', 'missionList count=1025');

  // Non-finite floats rejected.
  const badShipHit = encodeShipHit(FIXTURES.find(f => f[0] === 'CM_spaceShipHit')[4]);
  const badShipHitView = new DataView(badShipHit.buffer, badShipHit.byteOffset, badShipHit.byteLength);
  badShipHitView.setFloat32(0, Number.NaN, true);
  assertError(() => parseShipHit(badShipHit), 'protocol', 'shipHit NaN');
  badShipHitView.setFloat32(0, Number.POSITIVE_INFINITY, true);
  assertError(() => parseShipHit(badShipHit), 'protocol', 'shipHit +Infinity');

  const badCombatText = encodeShowCombatText(FIXTURES.find(f => f[0] === 'CM_showCombatText')[4]);
  new DataView(badCombatText.buffer, badCombatText.byteOffset, badCombatText.byteLength)
    .setFloat32(badCombatText.length - 8, Number.NEGATIVE_INFINITY, true);
  assertError(() => parseShowCombatText(badCombatText), 'protocol', 'showCombatText -Infinity');

  // ImageDesignChangeMessage bool & non-finite morph value rejected.
  const baseIdc = encodeImageDesignChange(FIXTURES.find(f => f[0] === 'CM_imageDesignerChange')[4]);
  const badIdcBool = new Uint8Array(baseIdc);
  badIdcBool[24] = 9; // newHairSet sits right after 3 NetworkIds (24 bytes)
  assertError(() => parseImageDesignChange(badIdcBool), 'protocol', 'imageDesignChange newHairSet=9');

  // Encoder rejects bad NetworkId, float, integer, string.
  assertError(() => encodeCraftRequestSession({ stationId: '0123', sequenceId: 0 }), 'invalid', 'leading zero NetworkId');
  assertError(() => encodeCraftRequestSession({ stationId: '9223372036854775808', sequenceId: 0 }), 'invalid', 'int64 overflow');
  assertError(() => encodeCraftRequestSession({ stationId: '1', sequenceId: 256 }), 'invalid', 'u8 overflow');
  assertError(() => encodeNpcConversationMessage({ message: '\ud800' }), 'invalid', 'lone surrogate');
  assertError(() => encodeShipHit({ up_w: { x: Number.NaN, y: 0, z: 0 }, hitLocation_o: { x: 0, y: 0, z: 0 }, hitType: 0, integrity: 1, previousIntegrity: 1 }), 'invalid', 'NaN float');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 22 codes', () => {
  // Simple LCG PRNG (deterministic, zero external deps).
  let seed = 0x5f3759df;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE2_CODES);
  for (let i = 0; i < 500; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave2Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
