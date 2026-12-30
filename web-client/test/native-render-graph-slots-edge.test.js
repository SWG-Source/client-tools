import test from 'node:test';
import assert from 'node:assert/strict';
import * as slotsMod from '../public/native/render-graph-slots.mjs';
import {
  FREE_UBO_SLOTS,
  HARDWARE_LIMITS,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_PASSES,
  RESERVED_UBO_RANGE,
  TEXTURE_UNITS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDINGS,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';
import {
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  TEXTURE_UNITS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
} from '../public/native/render-graph-v4.mjs';

function assertDeepFrozen(root, label, visited = new Set()) {
  if (root === null || (typeof root !== 'object' && typeof root !== 'function')) return;
  if (visited.has(root)) return;
  visited.add(root);
  assert.equal(Object.isFrozen(root), true, `${label} must be frozen`);
  for (const key of Reflect.ownKeys(root)) {
    const desc = Object.getOwnPropertyDescriptor(root, key);
    if (desc && 'value' in desc) {
      assertDeepFrozen(desc.value, `${label}.${String(key)}`, visited);
    }
  }
}

function snapshotOwnProps(proto) {
  return {
    names: Object.getOwnPropertyNames(proto).sort(),
    symbols: Object.getOwnPropertySymbols(proto),
  };
}

function assertProtoUntouched(before, label) {
  const after = snapshotOwnProps(Object.prototype);
  assert.deepEqual(after.names, before.names, `${label} altered Object.prototype names`);
  assert.deepEqual(after.symbols, before.symbols, `${label} altered Object.prototype symbols`);
  assert.equal(({}).polluted, undefined, `${label} polluted Object.prototype.polluted`);
  assert.equal(({}).isAdmin, undefined, `${label} polluted Object.prototype.isAdmin`);
}

function isReachableInDag(passById, fromId, targetId, seen = new Set()) {
  if (fromId === targetId) return true;
  if (seen.has(fromId)) return false;
  seen.add(fromId);
  const node = passById[fromId];
  if (!node) return false;
  for (const dep of node.dependsOn) {
    if (isReachableInDag(passById, dep, targetId, seen)) return true;
  }
  return false;
}

const V2_TO_V4_PASS_MAP = Object.freeze({
  P01_CSM_ShadowAtlas: 'P01_CSM_ShadowAtlas',
  P02_PlanarMirror_Prepass: 'P03_PlanarMirror_Prepass',
  P03_PobProbe_Amortized: 'P04_PobProbe_Amortized',
  P04_Sky_Atmosphere: 'P05_Sky_Atmosphere',
  P05_Opaque_World: 'P07_Opaque_World',
  P06_Opacity_Alpha: 'P11_Opacity_Alpha',
  P07_SceneSnapshot_Blit: 'P12_SceneSnapshot_Blit',
  P08_HiZ_Pyramid: 'P13_HiZ_Pyramid',
  P09_Water_River_Gerstner: 'P15_Water_River_Gerstner',
  P10_CSM_Composite: 'P16_CSM_Composite',
  P11_GTAO: 'P17_GTAO',
  P12_SSR_Resolve: 'P18_SSR_Resolve',
  P13_AerialFog_VolFog: 'P19_AerialFog_VolFog',
  P14_GodRays: 'P20_GodRays',
  P15_Bloom_DualKawase_AE: 'P23_Bloom_AE_Tonemap_CAS',
  P16_Tonemap_Grade_CAS: 'P23_Bloom_AE_Tonemap_CAS',
});

const V4_ADDED_PASS_IDS = Object.freeze([
  'P02_CloudShadowMask',
  'P06_Clouds_NightSky',
  'P08_Character_Hero_PBR',
  'P09_POM_Triplanar_Detail',
  'P10_Foliage_Impostors_Grass',
  'P14_VFX_Particles_Decals',
  'P21_AA_Temporal_FXAA',
  'P22_Cine_DoF_MotionBlur_Flare',
]);

test('deep immutability: every exported registry value and nested structure is recursively frozen', () => {
  for (const [name, value] of Object.entries(slotsMod)) {
    if (typeof value === 'function') continue;
    assertDeepFrozen(value, name);
  }

  // Shared array identities on HARDWARE_LIMITS
  assert.equal(HARDWARE_LIMITS.uboBindingRangeUsed, RESERVED_UBO_RANGE);
  assert.equal(HARDWARE_LIMITS.uboBindingSlotsFree, FREE_UBO_SLOTS);
  assert.deepEqual(HARDWARE_LIMITS.textureUnitRange, [0, 15]);
  assert.equal(FREE_UBO_SLOTS.length, MAX_UBO_BINDINGS - RESERVED_UBO_RANGE[1] - 1);

  // Strict-mode mutation attempts must throw TypeError on nested arrays and objects
  assert.throws(() => { RESERVED_UBO_RANGE[0] = 99; }, TypeError);
  assert.throws(() => { FREE_UBO_SLOTS.push(24); }, TypeError);
  assert.throws(() => { HARDWARE_LIMITS.textureUnitRange[1] = 31; }, TypeError);
  assert.throws(() => { TEXTURE_UNIT_BY_RESOURCE.mat_slot_0 = 7; }, TypeError);
  assert.throws(() => { TEXTURE_UNIT_BY_RESOURCE.injected = 15; }, TypeError);
  assert.throws(() => { UBO_BINDING_BY_NAME.CsmParams = 19; }, TypeError);
  assert.throws(() => { UBO_BINDING_BY_NAME.Injected = 20; }, TypeError);
  assert.throws(() => { TEXTURE_UNITS[11].samplerTypes.push('sampler3D'); }, TypeError);
  assert.throws(() => { UBO_BINDINGS[0].sizeBytes = 1024; }, TypeError);
  assert.throws(() => { RENDER_GRAPH_PASSES[0].dependsOn.push('X'); }, TypeError);
  assert.throws(() => { RENDER_GRAPH_PASSES[4].inputs[0] = 'tampered'; }, TypeError);
  assert.throws(() => { RENDER_GRAPH_PASSES[4].outputs.push('tampered'); }, TypeError);
  assert.throws(() => { RENDER_GRAPH_PASSES[4].ubos.push(19); }, TypeError);
  assert.throws(() => { delete RENDER_GRAPH_PASSES[4].inputs[11]; }, TypeError);

  // Returned validator results are fresh and mutating them cannot leak across calls
  const bad = validatePassBindings({ id: 'MutateResult', ubos: [19, 24] });
  bad.errors.push({ code: 'forged' });
  bad.warnings.length = 0;
  const badAgain = validatePassBindings({ id: 'MutateResult', ubos: [19, 24] });
  assert.equal(badAgain.errors.length, 1);
  assert.equal(badAgain.errors[0].code, 'ubo-binding-out-of-range');
  assert.equal(badAgain.warnings.length, 1);
  assert.equal(badAgain.warnings[0].code, 'ubo-binding-unregistered');
});

test('lookup maps expose only canonical own keys and resist prototype property lookups', () => {
  assert.equal(Object.getOwnPropertyNames(TEXTURE_UNIT_BY_RESOURCE).length, MAX_TEXTURE_UNITS);
  assert.equal(Object.getOwnPropertyNames(UBO_BINDING_BY_NAME).length, RESERVED_UBO_RANGE[1] + 1);

  for (const dangerous of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(Object.hasOwn(TEXTURE_UNIT_BY_RESOURCE, dangerous), false);
    assert.equal(Object.hasOwn(UBO_BINDING_BY_NAME, dangerous), false);
  }
  // Lock down that lookup tables are normal frozen objects (not null-prototype)
  assert.equal(Object.getPrototypeOf(TEXTURE_UNIT_BY_RESOURCE), Object.prototype);
  assert.equal(Object.getPrototypeOf(UBO_BINDING_BY_NAME), Object.prototype);
});

test('prototype-pollution resistance across raw JSON keys, inherited properties, and null-prototype inputs', () => {
  const before = snapshotOwnProps(Object.prototype);

  const pollutedPass = JSON.parse(`{
    "id": "ProtoAttack",
    "__proto__": { "polluted": true },
    "constructor": { "prototype": { "isAdmin": true } },
    "prototype": { "polluted": true },
    "inputs": {
      "__proto__": "mat_slot_0",
      "constructor": "mat_slot_1",
      "prototype": "mat_slot_2_or_ae_ev",
      "toString": "scene_color",
      "hasOwnProperty": "env_cube",
      "0": {
        "__proto__": { "polluted": true },
        "resource": "constructor",
        "samplerType": "sampler2D"
      }
    },
    "textures": [
      {
        "unit": 1,
        "resource": "__proto__",
        "samplerType": "sampler2D",
        "__proto__": { "polluted": true }
      }
    ],
    "samplers": [
      {
        "composite_unit": 2,
        "shared_resource": "prototype",
        "glsl_type": "sampler2D",
        "constructor": { "prototype": { "polluted": true } }
      }
    ],
    "ubos": [
      {
        "binding": 19,
        "blockName": "__proto__",
        "__proto__": { "polluted": true }
      }
    ]
  }`);

  const res = validatePassBindings(pollutedPass);
  assertProtoUntouched(before, 'polluted JSON passDef');
  assert.equal(res.ok, false);
  const outOfRangeKeys = res.errors
    .filter((e) => e.code === 'texture-unit-out-of-range' && e.source === 'inputs')
    .map((e) => e.unit)
    .sort();
  assert.deepEqual(outOfRangeKeys, ['__proto__', 'constructor', 'hasOwnProperty', 'prototype', 'toString']);
  assert.deepEqual(
    res.warnings.filter((w) => w.code === 'resource-alias').map((w) => [w.unit, w.resource]),
    [
      [0, 'constructor'],
      [1, '__proto__'],
      [2, 'prototype'],
    ],
  );
  assert.ok(res.warnings.some((w) => w.code === 'ubo-binding-unregistered' && w.binding === 19));

  // Inherited keys on inputs are ignored (Object.entries reads own enumerable only),
  // while own numeric key 0 still validates.
  const inheritedInputs = Object.create({ 0: 'inherited_should_ignore', 16: 'inherited_oob' });
  inheritedInputs[1] = 'mat_slot_1';
  const inhRes = validatePassBindings({ id: 'InheritedInputs', inputs: inheritedInputs });
  assert.equal(inhRes.ok, true);
  assert.deepEqual(inhRes.errors, []);
  assert.deepEqual(inhRes.warnings, []);

  // Inherited passDef fields are ignored via ownProp() (prototype-pollution hardened)
  const protoPass = Object.create({
    id: 'InheritedPassId',
    inputs: { 0: 'mat_slot_0' },
    ubos: [0],
  });
  const protoRes = validatePassBindings(protoPass);
  assert.equal(protoRes.ok, true);
  assert.equal(protoRes.passId, null);

  // Fully null-prototype graph objects and options validate cleanly
  const nullProtoInputs = Object.create(null);
  nullProtoInputs['0'] = 'mat_slot_0';
  const nullProtoTex = Object.create(null);
  nullProtoTex.unit = 10;
  nullProtoTex.samplerType = 'samplerCube';
  nullProtoTex.resource = 'env_cube';
  const nullProtoUbo = Object.create(null);
  nullProtoUbo.binding = 8;
  nullProtoUbo.blockName = 'LightBlock';
  const nullProtoPass = Object.create(null);
  nullProtoPass.id = 'NullProtoPass';
  nullProtoPass.inputs = nullProtoInputs;
  nullProtoPass.textures = [nullProtoTex];
  nullProtoPass.ubos = [nullProtoUbo];
  const nullProtoOpts = Object.create(null);
  nullProtoOpts.strictReservedUbos = true;

  const npRes = validatePassBindings(nullProtoPass, nullProtoOpts);
  assert.equal(npRes.ok, true);
  assert.equal(npRes.passId, 'NullProtoPass');
  assert.deepEqual(npRes.errors, []);
  assert.deepEqual(npRes.warnings, []);
  assertProtoUntouched(before, 'null-prototype passDef');
});

test('boundary slot indices: -1, 16, 19, 24, NaN, Infinity, -Infinity, -0, and MAX/MIN safe ints', () => {
  // Texture unit valid extremes (0, 7, 8, 10, 11, 15, and numeric -0)
  const texValid = validatePassBindings({
    id: 'TexValidBounds',
    inputs: { 0: 'mat_slot_0', 7: 'mat_slot_7', 8: 'scene_color', 15: 'hdr_bloom_buffer' },
    textures: [
      { unit: 10, samplerType: 'samplerCube', resource: 'env_cube' },
      { unit: 11, samplerType: 'sampler2D|sampler2DShadow', resource: 'csm_atlas' },
    ],
  });
  assert.equal(texValid.ok, true);
  assert.deepEqual(texValid.errors, []);
  assert.deepEqual(texValid.warnings, []);

  // Numeric -0 is treated as valid unit 0 and collides with 0
  const negZeroTex = validatePassBindings({
    id: 'TexNegZero',
    textures: [{ unit: -0 }, { unit: 0 }],
  });
  assert.equal(negZeroTex.ok, false);
  assert.equal(negZeroTex.errors.length, 1);
  assert.equal(negZeroTex.errors[0].code, 'texture-unit-collision');
  assert.equal(negZeroTex.errors[0].unit, 0);

  // Exhaustive out-of-range texture unit boundaries across textures[] and samplers[]
  const badTexUnits = [
    -1,
    16,
    19,
    24,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -0.000001,
    15.000001,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    '0',
    '16',
    null,
    undefined,
    0n,
    Symbol('unit'),
  ];
  const texOob = validatePassBindings({
    id: 'TexOob',
    textures: badTexUnits.map((unit) => ({ unit })),
    samplers: badTexUnits.map((composite_unit) => ({ composite_unit })),
  });
  assert.equal(texOob.ok, false);
  assert.equal(texOob.errors.length, badTexUnits.length * 2);
  for (const err of texOob.errors) {
    assert.equal(err.code, 'texture-unit-out-of-range');
    assert.equal(typeof err.message, 'string');
  }

  // Boundary string keys in inputs (leading zeros, signs, whitespace, scientific, huge digits)
  const inputsKeyEdge = validatePassBindings({
    id: 'InputKeysEdge',
    inputs: {
      '00': 'mat_slot_0',
      '001': 'mat_slot_1',
      '016': 'overflow_padded',
      '-0': 'neg_zero_str',
      '+0': 'plus_zero',
      ' 0': 'leading_space',
      '0 ': 'trailing_space',
      '1e0': 'scientific',
      '0x1': 'hex',
      '': 'empty',
      ['9'.repeat(400)]: 'overflow_bigint_digits',
      '19': 'ubo_free_slot_not_tex',
      '24': 'ubo_limit_not_tex',
      NaN: 'nan_str',
      Infinity: 'inf_str',
      '-Infinity': 'ninf_str',
    },
  });
  assert.equal(inputsKeyEdge.ok, false);
  // '00' -> 0 (valid), '001' -> 1 (valid), all other 14 fail texture-unit-out-of-range
  assert.equal(inputsKeyEdge.errors.length, 14);
  assert.ok(inputsKeyEdge.errors.every((e) => e.code === 'texture-unit-out-of-range'));

  // Leading-zero key '00' collides with '0'
  const leadingZeroDup = validatePassBindings({
    id: 'LeadingZeroDup',
    inputs: { 0: 'mat_slot_0', '00': 'mat_slot_0' },
  });
  assert.equal(leadingZeroDup.ok, false);
  assert.equal(leadingZeroDup.errors[0].code, 'texture-unit-collision');
  assert.equal(leadingZeroDup.errors[0].unit, 0);

  // UBO valid boundaries: 0, 16 (invalid for texture but valid for UBO!), 18
  const uboValid = validatePassBindings({
    id: 'UboValidBounds',
    ubos: [
      { binding: 0, blockName: 'CsmParams' },
      { binding: 16, blockName: 'ReflectionCameraBlock' },
      { binding: 18, blockName: 'BloomKawaseParams' },
    ],
  }, { strictReservedUbos: true });
  assert.equal(uboValid.ok, true);
  assert.deepEqual(uboValid.errors, []);
  assert.deepEqual(uboValid.warnings, []);

  // All 5 free slots [19..23] warn in default mode and error in strict mode
  const allFreeDefault = validatePassBindings({ id: 'AllFree', ubos: [19, 20, 21, 22, 23] });
  assert.equal(allFreeDefault.ok, true);
  assert.deepEqual(allFreeDefault.errors, []);
  assert.deepEqual(
    allFreeDefault.warnings.map((w) => [w.code, w.binding]),
    [19, 20, 21, 22, 23].map((b) => ['ubo-binding-unregistered', b]),
  );

  const allFreeStrict = validatePassBindings({ id: 'AllFreeStrict', ubos: [19, 20, 21, 22, 23] }, { strictReservedUbos: true });
  assert.equal(allFreeStrict.ok, false);
  assert.deepEqual(allFreeStrict.warnings, []);
  assert.deepEqual(
    allFreeStrict.errors.map((e) => [e.code, e.binding]),
    [19, 20, 21, 22, 23].map((b) => ['ubo-binding-unregistered', b]),
  );

  // Numeric -0 is valid UBO binding 0 and collides with 0
  const negZeroUbo = validatePassBindings({ id: 'UboNegZero', ubos: [-0, 0] });
  assert.equal(negZeroUbo.ok, false);
  assert.equal(negZeroUbo.errors[0].code, 'ubo-binding-collision');
  assert.equal(negZeroUbo.errors[0].binding, 0);

  // Exhaustive out-of-range UBO bindings (both primitive and object forms)
  const badUbos = [
    -1,
    24,
    18.5,
    19.5,
    23.999,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    '0',
    '19',
    null,
    undefined,
    true,
    false,
    0n,
    Symbol('ubo'),
  ];
  const uboOobPrim = validatePassBindings({ id: 'UboOobPrim', ubos: badUbos });
  assert.equal(uboOobPrim.ok, false);
  assert.equal(uboOobPrim.errors.length, badUbos.length);
  assert.ok(uboOobPrim.errors.every((e) => e.code === 'ubo-binding-out-of-range'));

  const uboOobObj = validatePassBindings({
    id: 'UboOobObj',
    ubos: badUbos.map((binding) => ({ binding, blockName: 'Ignored' })),
  });
  assert.equal(uboOobObj.ok, false);
  assert.equal(uboOobObj.errors.length, badUbos.length);
  assert.ok(uboOobObj.errors.every((e) => e.code === 'ubo-binding-out-of-range'));
});

test('malformed passDef primitives, passId fallback, options handling, and non-plain objects', () => {
  for (const invalid of [undefined, true, false, 0, 42, Number.NaN, Number.POSITIVE_INFINITY, Symbol('p'), () => {}, 10n]) {
    const res = validatePassBindings(invalid);
    assert.equal(res.ok, false);
    assert.equal(res.passId, null);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].code, 'invalid-pass');
    assert.deepEqual(res.warnings, []);
  }

  // Empty object passDef is valid with passId null
  const empty = validatePassBindings({});
  assert.deepEqual(empty, { ok: true, passId: null, errors: [], warnings: [] });

  // passId fallback rules: string id > string name > null; empty string id is preserved
  assert.equal(validatePassBindings({ id: 123, name: 'FallbackName' }).passId, 'FallbackName');
  assert.equal(validatePassBindings({ id: null, name: 456 }).passId, null);
  assert.equal(validatePassBindings({ id: '', name: 'ShouldNotWin' }).passId, '');

  // Fixed quirk (F5-277 B5): passing null as options defaults cleanly to {}
  assert.equal(validatePassBindings({}, null).ok, true);
  assert.equal(validatePassBindings({}, undefined).ok, true);

  // Locked quirk: isPlainObject accepts built-in non-array objects (Date, Map, Set, RegExp)
  for (const exotic of [new Date(), new Map(), new Set(), /re/]) {
    const res = validatePassBindings(exotic);
    assert.equal(res.ok, true);
    assert.equal(res.passId, null);
  }

  // Null field values fail with invalid-field (not silently ignored like undefined)
  const nullFields = validatePassBindings({
    id: 'NullFields',
    inputs: null,
    textures: null,
    samplers: null,
    ubos: null,
  });
  assert.equal(nullFields.ok, false);
  assert.deepEqual(
    nullFields.errors.map((e) => [e.code, e.field]),
    [
      ['invalid-field', 'inputs'],
      ['invalid-field', 'textures'],
      ['invalid-field', 'samplers'],
      ['invalid-field', 'ubos'],
    ],
  );
});

test('malformed textures[] entries, samplerType parsing quirks, and 3-way collision diagnostics', () => {
  const nonObjectEntries = validatePassBindings({
    id: 'BadTexEntries',
    textures: [null, undefined, 0, '0', true, [0], {}],
  });
  assert.equal(nonObjectEntries.ok, false);
  assert.equal(nonObjectEntries.errors.length, 7);
  assert.ok(nonObjectEntries.errors.every((e) => e.code === 'texture-unit-out-of-range'));

  // Malformed samplerType values
  const badTypes = validatePassBindings({
    id: 'BadSamplerTypes',
    textures: [
      { unit: 0, samplerType: '' },
      { unit: 1, samplerType: '   |  |  ' },
      { unit: 2, samplerType: 123 },
      { unit: 3, samplerType: ['sampler2D'] },
      { unit: 4, samplerType: {} },
      { unit: 5, samplerType: '', glsl_type: 'sampler2D' }, // ?? keeps empty string ''
      { unit: 6, samplerType: 'sampler2D|samplerCube' }, // partial invalid union
    ],
  });
  assert.equal(badTypes.ok, false);
  assert.equal(badTypes.errors.length, 7);
  assert.ok(badTypes.errors.every((e) => e.code === 'sampler-type-conflict'));
  assert.deepEqual(badTypes.errors[6].invalidTypes, ['samplerCube']);

  // samplerType: null falls back to glsl_type via ??; both null skips type check
  const nullTypeFallback = validatePassBindings({
    id: 'NullTypeFallback',
    textures: [
      { unit: 10, samplerType: null, glsl_type: 'sampler2D' }, // fails via glsl_type
      { unit: 11, samplerType: null, glsl_type: null }, // allowed (unspecified)
      { unit: 12, samplerType: ' sampler2D | ' }, // trimmed cleanly
    ],
  });
  assert.equal(nullTypeFallback.ok, false);
  assert.equal(nullTypeFallback.errors.length, 1);
  assert.equal(nullTypeFallback.errors[0].unit, 10);
  assert.equal(nullTypeFallback.errors[0].code, 'sampler-type-conflict');

  // Whitespace + reversed union order on unit 11 is accepted and does NOT trigger intra-pass type conflict
  const unionOrderInsensitive = validatePassBindings({
    id: 'UnionOrder',
    textures: [
      { unit: 11, samplerType: 'sampler2DShadow | sampler2D', name: 'first' },
      { unit: 11, samplerType: 'sampler2D|sampler2DShadow', name: 'second' },
    ],
  });
  assert.equal(unionOrderInsensitive.ok, false);
  assert.deepEqual(unionOrderInsensitive.errors.map((e) => e.code), ['texture-unit-collision']);

  // Locked quirk: sameTypeSet compares raw array lengths, so duplicate 'sampler2D|sampler2D' vs 'sampler2D' emits conflict
  const dupTokenUnion = validatePassBindings({
    id: 'DupTokenUnion',
    textures: [
      { unit: 0, samplerType: 'sampler2D|sampler2D', name: 'dup' },
      { unit: 0, samplerType: 'sampler2D', name: 'single' },
    ],
  });
  assert.equal(dupTokenUnion.ok, false);
  assert.deepEqual(
    dupTokenUnion.errors.map((e) => e.code),
    ['texture-unit-collision', 'sampler-type-conflict'],
  );

  // 3-way collision keeps first binding as conflictsWith target for both subsequent collisions
  const threeWay = validatePassBindings({
    id: 'ThreeWay',
    inputs: { 4: 'mat_slot_4_or_planar_mirror' },
    textures: [{ unit: 4, name: 'secondTex', resource: 'mat_slot_4_or_planar_mirror' }],
    samplers: [{ composite_unit: 4, name: 'thirdSamp', shared_resource: 'alias_4' }],
  });
  assert.equal(threeWay.ok, false);
  assert.equal(threeWay.errors.length, 2);
  assert.ok(threeWay.errors.every((e) => e.code === 'texture-unit-collision'));
  assert.deepEqual(threeWay.errors[0].conflictsWith, {
    source: 'inputs',
    name: null,
    resource: 'mat_slot_4_or_planar_mirror',
  });
  assert.deepEqual(threeWay.errors[1].conflictsWith, {
    source: 'inputs',
    name: null,
    resource: 'mat_slot_4_or_planar_mirror',
  });
  assert.equal(threeWay.warnings.length, 1);
  assert.equal(threeWay.warnings[0].code, 'resource-alias');
  assert.equal(threeWay.warnings[0].resource, 'alias_4');
});

test('malformed samplers[], object-form inputs{}, and UBO precedence/edge cases', () => {
  const badSamplers = validatePassBindings({
    id: 'BadSamplers',
    samplers: [null, undefined, 'x', [], {}],
  });
  assert.equal(badSamplers.ok, false);
  assert.equal(badSamplers.errors.length, 5);
  assert.ok(badSamplers.errors.every((e) => e.code === 'texture-unit-out-of-range'));

  // unit !== undefined takes precedence over composite_unit (even if unit is null);
  // string resource takes precedence over shared_resource, while non-string resource falls back to shared_resource.
  const samplerPrecedence = validatePassBindings({
    id: 'SamplerPrecedence',
    samplers: [
      { unit: null, composite_unit: 0 }, // unit: null wins -> out of range
      { unit: 0, composite_unit: 99, resource: 'mat_slot_0', shared_resource: 'ignored_alias' },
      { composite_unit: 1, name: 999, resource: 123, shared_resource: 'fallback_alias_1' },
    ],
  });
  assert.equal(samplerPrecedence.ok, false);
  assert.equal(samplerPrecedence.errors.length, 1);
  assert.equal(samplerPrecedence.errors[0].code, 'texture-unit-out-of-range');
  assert.equal(samplerPrecedence.warnings.length, 1);
  assert.equal(samplerPrecedence.warnings[0].code, 'resource-alias');
  assert.equal(samplerPrecedence.warnings[0].unit, 1);
  assert.equal(samplerPrecedence.warnings[0].resource, 'fallback_alias_1');
  assert.equal(samplerPrecedence.warnings[0].name, null);

  // Object-form inputs{} checks samplerType, glsl_type fallback, and ignores non-string resource/name
  const inputObjects = validatePassBindings({
    id: 'InputObjects',
    inputs: {
      0: { name: 'uA', resource: 'mat_slot_0', samplerType: 'sampler2D' },
      1: { name: 42, resource: 99, glsl_type: 'samplerCube' }, // invalid type on unit 1
      2: 12345, // non-object, non-string -> treated as resource: null, valid unit 2
      3: null, // valid unit 3
      4: ['not-plain'], // valid unit 4
    },
  });
  assert.equal(inputObjects.ok, false);
  assert.equal(inputObjects.errors.length, 1);
  assert.equal(inputObjects.errors[0].code, 'sampler-type-conflict');
  assert.equal(inputObjects.errors[0].unit, 1);
  assert.deepEqual(inputObjects.warnings, []);

  // UBO blockName / block_name precedence, empty string mismatch, non-string ignore, and collision short-circuit
  const uboEdges = validatePassBindings({
    id: 'UboEdges',
    ubos: [
      { binding: 0, blockName: 'CsmParams', block_name: 'WrongIgnored' }, // blockName wins -> ok
      { binding: 1, block_name: 'TerrainBlendParams' }, // snake_case valid
      { binding: 2, block_name: 'WrongSnake' }, // snake_case mismatch
      { binding: 3, blockName: '' }, // empty string IS a string -> mismatch
      { binding: 4, blockName: 12345 }, // non-string ignored -> ok
      { binding: 0, blockName: 'WrongBlockOnDup' }, // collision short-circuits block-mismatch
      19,
      { binding: 19, blockName: 'FreeSlotCustomBlock' }, // collision does not double-warn
      [], // invalid binding
      {}, // undefined binding
    ],
  });
  assert.equal(uboEdges.ok, false);
  assert.deepEqual(
    uboEdges.errors.map((e) => [e.code, e.binding]),
    [
      ['ubo-block-mismatch', 2],
      ['ubo-block-mismatch', 3],
      ['ubo-binding-collision', 0],
      ['ubo-binding-collision', 19],
      ['ubo-binding-out-of-range', []],
      ['ubo-binding-out-of-range', undefined],
    ],
  );
  assert.equal(uboEdges.warnings.length, 1);
  assert.equal(uboEdges.warnings[0].code, 'ubo-binding-unregistered');
  assert.equal(uboEdges.warnings[0].binding, 19);
});

test('v2<->v4 migration delta: all 16 v2 passes remain present in v4 with preserved UBOs, outputs, inputs, order, and deps', () => {
  assert.equal(RENDER_GRAPH_PASSES.length, 16);
  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);

  const mappedKeys = Object.keys(V2_TO_V4_PASS_MAP).sort();
  const v2Ids = RENDER_GRAPH_PASSES.map((p) => p.id).sort();
  assert.deepEqual(mappedKeys, v2Ids);

  // Exact partition of v4's 23 passes: 14 1:1 + 1 fused (P15+P16 -> P23) + 8 added = 23
  const v4TargetsUsed = new Set(Object.values(V2_TO_V4_PASS_MAP));
  assert.equal(v4TargetsUsed.size, 15);
  const unmappedV4 = RENDER_GRAPH_V4_PASSES.map((p) => p.id).filter((id) => !v4TargetsUsed.has(id)).sort();
  assert.deepEqual(unmappedV4, [...V4_ADDED_PASS_IDS].sort());
  assert.equal(v4TargetsUsed.size + unmappedV4.length, 23);

  // Exact expected added UBO bindings per migrated v2 pass
  const expectedAddedUbos = {
    P05_Opaque_World: [19],
    P06_Opacity_Alpha: [19],
    P11_GTAO: [19],
    P13_AerialFog_VolFog: [20],
    P14_GodRays: [21],
    P15_Bloom_DualKawase_AE: [7], // fused with P16
    P16_Tonemap_Grade_CAS: [6, 18], // fused with P15
  };

  let prevV4Order = 0;
  for (const p2 of RENDER_GRAPH_PASSES) {
    const v4Id = V2_TO_V4_PASS_MAP[p2.id];
    const p4 = RENDER_GRAPH_V4_PASS_BY_ID[v4Id];
    assert.ok(p4, `v2 pass ${p2.id} must map to existing v4 pass ${v4Id}`);

    // Relative suffix identity for the 14 non-fused passes
    if (p2.order <= 14) {
      assert.equal(
        p4.id.replace(/^P\d+_/, ''),
        p2.id.replace(/^P\d+_/, ''),
        `1:1 pass suffix changed for ${p2.id} -> ${p4.id}`,
      );
      assert.ok(p4.order > prevV4Order, `v4 order must strictly increase: ${p2.id} (${p4.order} <= ${prevV4Order})`);
    } else {
      assert.equal(p4.id, 'P23_Bloom_AE_Tonemap_CAS');
      assert.ok(p4.order >= prevV4Order);
    }
    prevV4Order = p4.order;

    // Optionality flag unchanged across all 16 v2 passes
    assert.equal(p4.optional, p2.optional, `${p2.id} optional flag changed in v4`);

    // Zero dropped UBOs; exact added UBO delta
    const missingUbos = p2.ubos.filter((u) => !p4.ubos.includes(u));
    const addedUbos = p4.ubos.filter((u) => !p2.ubos.includes(u)).sort((a, b) => a - b);
    assert.deepEqual(missingUbos, [], `${p2.id} lost UBOs in v4`);
    assert.deepEqual(addedUbos, expectedAddedUbos[p2.id] ?? [], `${p2.id} unexpected UBO delta in v4`);

    // Zero dropped outputs and zero dropped input texture unit keys
    assert.deepEqual(p2.outputs.filter((o) => !p4.outputs.includes(o)), [], `${p2.id} lost outputs in v4`);
    assert.deepEqual(Object.keys(p2.inputs).filter((k) => !(k in p4.inputs)), [], `${p2.id} lost input units in v4`);

    // Every v2 dependency edge remains transitively reachable in v4's DAG
    for (const depV2 of p2.dependsOn) {
      const depV4 = V2_TO_V4_PASS_MAP[depV2];
      assert.equal(
        isReachableInDag(RENDER_GRAPH_V4_PASS_BY_ID, v4Id, depV4),
        true,
        `dependency ${p2.id} -> ${depV2} lost in v4 (${v4Id} -> ${depV4})`,
      );
    }
  }
});

test('v2<->v4 texture unit, UBO slot 0..19 deltas, and cross-validation of all 23 v4 passes through v2 validator', () => {
  // Texture unit delta: strictly canonicalResource renames on units 5, 6, 7, 8
  const expectedRenamedUnits = {
    5: ['mat_slot_5', 'mat_slot_5_or_velocity'],
    6: ['mat_slot_6', 'mat_slot_6_or_blue_noise'],
    7: ['mat_slot_7', 'mat_slot_7_or_flare'],
    8: ['scene_color', 'scene_color_or_macro_noise'],
  };
  for (let u = 0; u < MAX_TEXTURE_UNITS; u++) {
    const t2 = TEXTURE_UNITS[u];
    const t4 = TEXTURE_UNITS_V4[u];
    assert.equal(t4.scope, t2.scope);
    assert.deepEqual(t4.samplerTypes, t2.samplerTypes);
    if (expectedRenamedUnits[u]) {
      assert.equal(t2.canonicalResource, expectedRenamedUnits[u][0]);
      assert.equal(t4.canonicalResource, expectedRenamedUnits[u][1]);
    } else {
      assert.equal(t4.canonicalResource, t2.canonicalResource);
    }
  }

  // UBO delta: slots 0..18 are identical across all v2 fields; slot 19 promoted from free to dedicated IblShBlock
  for (let b = 0; b <= RESERVED_UBO_RANGE[1]; b++) {
    const u2 = UBO_BINDINGS[b];
    assert.equal(UBO_BINDINGS_V4_BY_SLOT[b].length, 1);
    const u4 = UBO_BINDINGS_V4_BY_SLOT[b][0];
    assert.equal(u4.blockName, u2.blockName);
    assert.equal(u4.ownerModule, u2.ownerModule);
    assert.equal(u4.sizeBytes, u2.sizeBytes);
    assert.equal(u4.vec4Slots, u2.vec4Slots);
    assert.equal(u4.declarationStatus, u2.declarationStatus);
  }
  assert.ok(FREE_UBO_SLOTS.includes(19));
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[19][0].blockName, 'IblShBlock');
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[19][0].sizeBytes, 256);

  // Cross-validate all 23 v4 passes using v2's validatePassBindings()
  for (const p4 of RENDER_GRAPH_V4_PASSES) {
    const res = validatePassBindings(p4);
    assert.equal(res.ok, true, `v4 pass ${p4.id} failed v2 validator: ${JSON.stringify(res.errors)}`);
    assert.deepEqual(res.errors, []);

    const expectedAliasUnits = Object.keys(p4.inputs)
      .map(Number)
      .filter((u) => u in expectedRenamedUnits)
      .sort((a, b) => a - b);
    const actualAliasUnits = res.warnings
      .filter((w) => w.code === 'resource-alias')
      .map((w) => w.unit)
      .sort((a, b) => a - b);
    assert.deepEqual(actualAliasUnits, expectedAliasUnits, `alias warning delta mismatch on ${p4.id}`);

    const expectedFreeUbos = p4.ubos.filter((b) => b > RESERVED_UBO_RANGE[1]).sort((a, b) => a - b);
    const actualFreeUbos = res.warnings
      .filter((w) => w.code === 'ubo-binding-unregistered')
      .map((w) => w.binding)
      .sort((a, b) => a - b);
    assert.deepEqual(actualFreeUbos, expectedFreeUbos, `unregistered UBO delta mismatch on ${p4.id}`);

    // Every warning must be one of those two migration categories
    assert.equal(res.warnings.length, actualAliasUnits.length + actualFreeUbos.length);

    // Under strictReservedUbos, exact v4 passes using slots 19..23 fail with ubo-binding-unregistered
    const strictRes = validatePassBindings(p4, { strictReservedUbos: true });
    assert.equal(strictRes.ok, expectedFreeUbos.length === 0, `strict check mismatch on ${p4.id}`);
    assert.deepEqual(
      strictRes.errors.map((e) => [e.code, e.binding]).sort((a, b) => a[1] - b[1]),
      expectedFreeUbos.map((b) => ['ubo-binding-unregistered', b]),
    );
  }
});
