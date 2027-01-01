import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginError } from '../lib/login.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import {
  CONTROLLER_WAVE3_CODES,
  CONTROLLER_WAVE3_NAMES_BY_CODE,
  parseControllerWave3Payload,
  parseHarvesterActivate,
  encodeHarvesterActivate,
  parseHarvesterDeactivate,
  encodeHarvesterDeactivate,
  parseHarvesterResourceData,
  encodeHarvesterResourceData,
  parseHarvesterResourceSelect,
  encodeHarvesterResourceSelect,
  parseHarvesterSurvey,
  encodeHarvesterSurvey,
  parseHarvesterEmptyHopperResponse,
  encodeHarvesterEmptyHopperResponse,
  parseMissionAcceptRequest,
  encodeMissionAcceptRequest,
  parseMissionAcceptResponse,
  encodeMissionAcceptResponse,
  parseDraftSlots,
  encodeDraftSlots,
  parseCraftIngredients,
  encodeCraftIngredients,
  parseNextCraftingStage,
  encodeNextCraftingStage,
  parseCreatePrototype,
  encodeCreatePrototype,
  parseCreateManfSchematic,
  encodeCreateManfSchematic,
  parseCraftingResult,
  encodeCraftingResult,
  parseSelectDraftSchematic,
  encodeSelectDraftSchematic,
  parseMissionAbort,
  encodeMissionAbort,
  parseCraftCustomization,
  encodeCraftCustomization,
  parseDraftSlotsQueryResponse,
  encodeDraftSlotsQueryResponse,
  parseResourceWeights,
  encodeResourceWeights,
  parseUpdateShipOnCollision,
  encodeUpdateShipOnCollision,
  parseChangeRoleIconChoice,
  encodeChangeRoleIconChoice,
  parseCreateSaga,
  encodeCreateSaga,
} from '../lib/parity/controller-wave3.js';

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

const RESOURCE_SLOT = {
  name: { table: 'craft_weapon_ingredients_n', index: 1, name: 'frame_assembly' },
  optional: false,
  options: [
    {
      name: { table: 'craft_weapon_ingredients_n', index: 2, name: 'steel' },
      ingredient: 'metal_ferrous_steel',
      type: 4, // IT_resourceClass -> no hardpoint on wire
      amountNeeded: 25,
    },
  ],
  hardpoint: '',
};

const COMPONENT_SLOT = {
  name: { table: 'craft_weapon_ingredients_n', index: 3, name: 'scope' },
  optional: true,
  options: [
    {
      name: { table: 'craft_weapon_ingredients_n', index: 4, name: 'optic' },
      ingredient: 'object/tangible/component/weapon/shared_scope_weapon.iff',
      type: 2, // IT_template -> hardpoint IS on wire
      amountNeeded: 1,
    },
  ],
  hardpoint: 'scope_hp',
};

const FIXTURES = [
  ['CM_clientResourceHarvesterActivate', 229, parseHarvesterActivate, encodeHarvesterActivate, { code: 229, type: 'CM_clientResourceHarvesterActivate', id: '5001' }],
  ['CM_clientResourceHarvesterDeactivate', 230, parseHarvesterDeactivate, encodeHarvesterDeactivate, { code: 230, type: 'CM_clientResourceHarvesterDeactivate', id: '5001' }],
  [
    'CM_clientResourceHarvesterResourceData', 234, parseHarvesterResourceData, encodeHarvesterResourceData,
    {
      code: 234, type: 'CM_clientResourceHarvesterResourceData', harvesterId: '5001',
      resources: [
        { id: '9001', name: 'Aekon', parentName: 'iron', efficiency: 87 },
        { id: '9002', name: 'Brion', parentName: 'copper', efficiency: 42 },
      ],
    },
  ],
  ['CM_clientResourceHarvesterResourceSelect', 235, parseHarvesterResourceSelect, encodeHarvesterResourceSelect, { code: 235, type: 'CM_clientResourceHarvesterResourceSelect', firstId: '5001', secondId: '9001' }],
  ['CM_clientResourceHarvesterSurvey', 236, parseHarvesterSurvey, encodeHarvesterSurvey, { code: 236, type: 'CM_clientResourceHarvesterSurvey', firstId: '5001', secondId: '9001' }],
  ['CM_clientResourceHarvesterEmptyHopperResponse', 238, parseHarvesterEmptyHopperResponse, encodeHarvesterEmptyHopperResponse, { code: 238, type: 'CM_clientResourceHarvesterEmptyHopperResponse', requestId: 12, success: true, sequenceId: 4 }],
  ['CM_missionAcceptRequest', 249, parseMissionAcceptRequest, encodeMissionAcceptRequest, { code: 249, type: 'CM_missionAcceptRequest', missionObjectId: '701', terminalId: '702', sequenceId: 9 }],
  ['CM_missionAcceptResponse', 250, parseMissionAcceptResponse, encodeMissionAcceptResponse, { code: 250, type: 'CM_missionAcceptResponse', missionObjectId: '701', success: false, sequenceId: 9 }],
  [
    'CM_draftSlotsMessage', 259, parseDraftSlots, encodeDraftSlots,
    {
      code: 259, type: 'CM_draftSlotsMessage',
      toolId: '100', manfSchemId: '101', prototypeId: '102', volume: 2, canManufacture: true,
      slots: [RESOURCE_SLOT, COMPONENT_SLOT],
    },
  ],
  [
    'CM_ingredientsHopperMessage', 261, parseCraftIngredients, encodeCraftIngredients,
    {
      code: 261, type: 'CM_ingredientsHopperMessage',
      ingredients: [
        { name: 'Durasteel', ingredientType: 4, quantity: 30 },
        { name: 'Optic — Mk II', ingredientType: 1, quantity: 1 },
      ],
    },
  ],
  ['CM_nextCraftingStage', 265, parseNextCraftingStage, encodeNextCraftingStage, { code: 265, type: 'CM_nextCraftingStage', sequenceId: 1 }],
  ['CM_createPrototype', 266, parseCreatePrototype, encodeCreatePrototype, { code: 266, type: 'CM_createPrototype', sequenceId: 2 }],
  ['CM_createManfSchematic', 267, parseCreateManfSchematic, encodeCreateManfSchematic, { code: 267, type: 'CM_createManfSchematic', sequenceId: 3 }],
  ['CM_craftingResult', 268, parseCraftingResult, encodeCraftingResult, { code: 268, type: 'CM_craftingResult', requestId: 44, response: 1, sequenceId: 5 }],
  ['CM_selectDraftSchematic', 270, parseSelectDraftSchematic, encodeSelectDraftSchematic, { code: 270, type: 'CM_selectDraftSchematic', schematic: 7 }],
  ['CM_missionAbort', 322, parseMissionAbort, encodeMissionAbort, { code: 322, type: 'CM_missionAbort', id: '701' }],
  [
    'CM_setCustomizationData', 346, parseCraftCustomization, encodeCraftCustomization,
    {
      code: 346, type: 'CM_setCustomizationData',
      name: 'Masterwork Carbine', appearance: -1, itemCount: 1,
      customizations: [{ property: 0, value: 14 }, { property: 2, value: 3 }],
    },
  ],
  [
    'CM_draftSlotsQueryResponse', 447, parseDraftSlotsQueryResponse, encodeDraftSlotsQueryResponse,
    {
      code: 447, type: 'CM_draftSlotsQueryResponse',
      serverCrc: 0x11223344, sharedCrc: 0x55667788, complexity: 18, volume: 1, canManufacture: false,
      slots: [COMPONENT_SLOT],
    },
  ],
  [
    'CM_resourceWeights', 519, parseResourceWeights, encodeResourceWeights,
    {
      code: 519, type: 'CM_resourceWeights',
      serverCrc: 0xdeadbeef, sharedCrc: 0xcafebabe,
      assemblyWeights: [
        { attribute: 0, slot: -1, weights: [{ resource: 2, weight: 10 }, { resource: 5, weight: 6 }] },
        { attribute: 1, slot: 0, weights: [{ resource: 15, weight: 15 }] },
      ],
      resourceMaxWeights: [
        { attribute: 0, slot: -1, weights: [{ resource: 2, weight: 8 }, { resource: 5, weight: 8 }] },
        { attribute: 1, slot: 0, weights: [{ resource: 0, weight: 1 }] },
      ],
    },
  ],
  [
    'CM_updateShipOnCollision', 1021, parseUpdateShipOnCollision, encodeUpdateShipOnCollision,
    {
      code: 1021, type: 'CM_updateShipOnCollision',
      deltaToMove: { x: 1.5, y: -2.0, z: 0.25 },
      newVelocity: { x: -10.5, y: 0, z: 3.5 },
      clampedStrengthOfImpact: 0.625,
    },
  ],
  ['CM_changeRoleIconChoice', 1101, parseChangeRoleIconChoice, encodeChangeRoleIconChoice, { code: 1101, type: 'CM_changeRoleIconChoice', roleIconChoice: 3, sequenceId: 17 }],
  [
    'CM_createSaga', 1244, parseCreateSaga, encodeCreateSaga,
    {
      code: 1244, type: 'CM_createSaga',
      questName: 'Mos Eisley Bounty Run',
      questDescription: 'Track the fugitive across Tatooine.',
      tasks: [
        { taskType: 1, parameters: ['npc_target', 'mos_eisley'] },
        { taskType: 2, parameters: [] },
      ],
      rewards: 'credits:5000', recipe: true, recipeOID: '9007199254740993', shareAmount: 25,
    },
  ],
];

test('CONTROLLER_WAVE3_CODES is 22 unique codes disjoint from Wave 1 and Wave 2', () => {
  const wave2Codes = new Set(Object.values(CONTROLLER_WAVE2_CODES));
  const entries = Object.entries(CONTROLLER_WAVE3_CODES);
  assert.equal(entries.length, 22);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE3_CODES), true);
  assert.equal(Object.isFrozen(CONTROLLER_WAVE3_NAMES_BY_CODE), true);
  assert.equal(new Set(entries.map(([, v]) => v)).size, 22);

  for (const [name, code] of FIXTURES) {
    assert.equal(CONTROLLER_WAVE3_CODES[name], code);
    assert.equal(CONTROLLER_WAVE3_NAMES_BY_CODE[code], name);
    assert.equal(WAVE1_CODES.has(code), false, `${name} (${code}) overlaps Wave 1`);
    assert.equal(wave2Codes.has(code), false, `${name} (${code}) overlaps Wave 2`);
  }
});

test('all 22 codecs round-trip byte-for-byte via individual codec, dispatcher, Uint8Array, and Reader', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const encoded = encoder(sample);
    assert.ok(encoded.length > 0, `${name} encoded non-empty`);

    const decoded = parser(encoded);
    assert.deepEqual(decoded, sample, `${name} individual parse`);
    assert.deepEqual(encoder(decoded), encoded, `${name} re-encode byte-exact`);

    assert.deepEqual(parseControllerWave3Payload(code, encoded), sample, `${name} dispatcher`);

    const view = new Uint8Array(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    assert.deepEqual(parseControllerWave3Payload(code, view), sample, `${name} Uint8Array`);

    const framed = Buffer.concat([Buffer.of(0x11, 0x22), encoded, Buffer.of(0x33)]);
    const r = new Reader(framed);
    r.take(2);
    assert.deepEqual(parseControllerWave3Payload(code, r), sample, `${name} embedded Reader`);
    assert.equal(r.pos, 2 + encoded.length, `${name} Reader cursor`);
    assert.equal(r.byte(), 0x33, `${name} Reader sentinel`);
  }
});

test('CM_draftSlotsMessage conditionally encodes hardpoint only for IT_item/IT_template slots', () => {
  const resOnly = encodeDraftSlots({
    toolId: '1', manfSchemId: '2', prototypeId: '3', volume: 1, canManufacture: true,
    slots: [RESOURCE_SLOT],
  });
  const withComp = encodeDraftSlots({
    toolId: '1', manfSchemId: '2', prototypeId: '3', volume: 1, canManufacture: true,
    slots: [{ ...COMPONENT_SLOT, hardpoint: '' }],
  });
  // Adding a hardpoint string adds at least the 2-byte length prefix.
  const decodedRes = parseDraftSlots(resOnly);
  assert.equal(decodedRes.slots[0].hardpoint, '');
  const decodedComp = parseDraftSlots(withComp);
  assert.equal(decodedComp.slots[0].hardpoint, '');
  // Confirm non-component slot actually omitted the 2-byte hardpoint length prefix on wire.
  const fakeWithHardpoint = Buffer.concat([resOnly, Buffer.of(0, 0)]);
  assertError(() => parseDraftSlots(fakeWithHardpoint), 'protocol', 'resource slot must not carry hardpoint');

  // IT_item (type=1) must also include hardpoint.
  const itemSlot = {
    name: { table: 't', index: 0, name: 'n' },
    optional: false,
    options: [{ name: { table: 't', index: 0, name: 'o' }, ingredient: 'bar', type: 1, amountNeeded: 1 }],
    hardpoint: 'muzzle',
  };
  const encodedItem = encodeDraftSlots({
    toolId: '1', manfSchemId: '2', prototypeId: '3', volume: 1, canManufacture: true,
    slots: [itemSlot],
  });
  assert.equal(parseDraftSlots(encodedItem).slots[0].hardpoint, 'muzzle');
});

test('unknown CM_* code returns null from parseControllerWave3Payload', () => {
  assert.equal(parseControllerWave3Payload(0, Buffer.alloc(0)), null);
  assert.equal(parseControllerWave3Payload(237, Buffer.alloc(0)), null); // Wave 1
  assert.equal(parseControllerWave3Payload(258, Buffer.alloc(0)), null); // Wave 2
});

test('every truncation offset fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = encoder(sample);
    for (let len = 0; len < packet.length; len += 1) {
      const cut = packet.subarray(0, len);
      assertError(() => parser(cut), 'protocol', `${name} truncated at ${len}/${packet.length}`);
      assertError(() => parseControllerWave3Payload(code, cut), 'protocol', `dispatch ${name} truncated at ${len}`);
    }
  }
});

test('trailing byte fails strictly for all 22 codecs', () => {
  for (const [name, code, parser, encoder, sample] of FIXTURES) {
    const packet = Buffer.concat([encoder(sample), Buffer.of(0xff)]);
    assertError(() => parser(packet), 'protocol', `${name} trailing byte`);
    assertError(() => parseControllerWave3Payload(code, packet), 'protocol', `dispatch ${name} trailing byte`);
  }
});

test('boundary & adversarial validation across Wave 3 codecs', () => {
  // CM_setCustomizationData negative int8 count rejected.
  const badCust = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff]); // empty wide + i8(0) + i32(0) + i8(-1)
  assertError(() => parseCraftCustomization(badCust), 'protocol', 'customization count=-1');
  assertError(
    () => encodeCraftCustomization({ name: 'x', appearance: 128, itemCount: 1, customizations: [] }),
    'invalid',
    'appearance int8 overflow',
  );

  // CM_resourceWeights nibble & array-length validation.
  assertError(
    () => encodeResourceWeights({
      serverCrc: 1, sharedCrc: 2,
      assemblyWeights: [{ attribute: 0, slot: -1, weights: [{ resource: 16, weight: 0 }] }],
      resourceMaxWeights: [{ attribute: 0, slot: -1, weights: [] }],
    }),
    'invalid',
    'resource nibble > 15',
  );
  assertError(
    () => encodeResourceWeights({
      serverCrc: 1, sharedCrc: 2,
      assemblyWeights: [{ attribute: 0, slot: -1, weights: [] }],
      resourceMaxWeights: [],
    }),
    'invalid',
    'mismatched assembly/max counts',
  );

  // CM_clientResourceHarvesterResourceData count overflow.
  const badHarv = Buffer.alloc(12);
  badHarv.writeUInt32LE(1025, 8);
  assertError(() => parseHarvesterResourceData(badHarv), 'protocol', 'harvester resources count=1025');

  // CM_clientResourceHarvesterEmptyHopperResponse & CM_missionAcceptResponse invalid bool.
  assertError(() => parseHarvesterEmptyHopperResponse(Buffer.from([0, 0, 0, 0, 2, 0])), 'protocol', 'emptyHopper bool=2');
  assertError(() => parseMissionAcceptResponse(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 9, 0])), 'protocol', 'missionAccept bool=9');

  // CM_updateShipOnCollision non-finite float rejected.
  const badCol = encodeUpdateShipOnCollision(FIXTURES.find(f => f[0] === 'CM_updateShipOnCollision')[4]);
  new DataView(badCol.buffer, badCol.byteOffset, badCol.byteLength)
    .setFloat32(badCol.length - 4, Number.NaN, true);
  assertError(() => parseUpdateShipOnCollision(badCol), 'protocol', 'collision NaN strength');

  // CM_createSaga negative task count & invalid recipe bool.
  const badSaga = Buffer.from([0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]);
  assertError(() => parseCreateSaga(badSaga), 'protocol', 'createSaga numTasks=-1');
  const sagaOk = encodeCreateSaga(FIXTURES.find(f => f[0] === 'CM_createSaga')[4]);
  const badSagaBool = new Uint8Array(sagaOk);
  badSagaBool[badSagaBool.length - 13] = 5; // recipe bool before i64 recipeOID + i32 shareAmount
  assertError(() => parseCreateSaga(badSagaBool), 'protocol', 'createSaga recipe bool=5');
});

test('deterministic fuzzing never crashes with unexpected exceptions across all 22 Wave 3 codes', () => {
  let seed = 0x2c1b3c6d;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  const codes = Object.values(CONTROLLER_WAVE3_CODES);
  for (let i = 0; i < 500; i += 1) {
    const code = codes[i % codes.length];
    const len = nextByte() % 96;
    const buf = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextByte();
    try {
      const res = parseControllerWave3Payload(code, buf);
      assert.equal(res.code, code);
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type for code ${code}: ${err}`);
    }
  }
});
