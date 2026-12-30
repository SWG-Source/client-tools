import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FREE_UBO_SLOTS,
  HARDWARE_LIMITS,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_PASSES,
  RENDER_GRAPH_SCHEMA_VERSION,
  RESERVED_UBO_RANGE,
  TEXTURE_UNITS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDINGS,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';

test('registry exports verified E5-41 v2 hardware limits and contiguous frozen tables', () => {
  assert.equal(RENDER_GRAPH_SCHEMA_VERSION, '2.0.0');
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(RESERVED_UBO_RANGE, [0, 18]);
  assert.deepEqual(FREE_UBO_SLOTS, [19, 20, 21, 22, 23]);
  assert.equal(HARDWARE_LIMITS.es3LayoutBindingQualifiersAllowed, false);
  assert.equal(Object.isFrozen(HARDWARE_LIMITS), true);
  assert.equal(Object.isFrozen(TEXTURE_UNITS), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS), true);
  assert.equal(Object.isFrozen(RENDER_GRAPH_PASSES), true);

  assert.equal(TEXTURE_UNITS.length, 16);
  for (let u = 0; u < 16; u++) {
    assert.equal(TEXTURE_UNITS[u].unit, u);
    assert.equal(TEXTURE_UNITS[u].scope, u < 8 ? 'pass_local' : 'global_bus');
    assert.equal(TEXTURE_UNIT_BY_RESOURCE[TEXTURE_UNITS[u].canonicalResource], u);
    assert.equal(Object.isFrozen(TEXTURE_UNITS[u]), true);
    assert.equal(Object.isFrozen(TEXTURE_UNITS[u].samplerTypes), true);
  }
  assert.deepEqual(TEXTURE_UNITS[10].samplerTypes, ['samplerCube']);
  assert.deepEqual(TEXTURE_UNITS[11].samplerTypes, ['sampler2D', 'sampler2DShadow']);

  assert.equal(UBO_BINDINGS.length, 19);
  for (let b = 0; b < 19; b++) {
    assert.equal(UBO_BINDINGS[b].binding, b);
    assert.equal(UBO_BINDING_BY_NAME[UBO_BINDINGS[b].blockName], b);
    assert.equal(UBO_BINDINGS[b].sizeBytes % 16, 0);
    assert.equal(UBO_BINDINGS[b].vec4Slots * 16, UBO_BINDINGS[b].sizeBytes);
    assert.equal(Object.isFrozen(UBO_BINDINGS[b]), true);
  }
});

test('all 16 render-graph DAG passes validate cleanly with zero errors and warnings', () => {
  assert.equal(RENDER_GRAPH_PASSES.length, 16);
  const seenIds = new Set();
  for (let i = 0; i < RENDER_GRAPH_PASSES.length; i++) {
    const pass = RENDER_GRAPH_PASSES[i];
    assert.equal(pass.order, i + 1);
    assert.equal(seenIds.has(pass.id), false);
    for (const dep of pass.dependsOn) {
      assert.equal(seenIds.has(dep), true, `${pass.id} depends on ${dep} before it runs`);
    }
    seenIds.add(pass.id);

    const res = validatePassBindings(pass);
    assert.equal(res.ok, true, `${pass.id} failed: ${JSON.stringify(res.errors)}`);
    assert.equal(res.passId, pass.id);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.warnings, []);
  }
});

test('detects intra-pass texture unit collisions across textures, samplers, and inputs', () => {
  const dupTextures = validatePassBindings({
    id: 'DupTextures',
    textures: [
      { unit: 0, samplerType: 'sampler2D', name: 'uAlbedoA' },
      { unit: 0, samplerType: 'sampler2D', name: 'uAlbedoB' },
    ],
  });
  assert.equal(dupTextures.ok, false);
  assert.ok(dupTextures.errors.some((e) => e.code === 'texture-unit-collision' && e.unit === 0));

  const crossInputAndSampler = validatePassBindings({
    id: 'CrossCollision',
    inputs: { 8: 'scene_color' },
    samplers: [{ name: 'uSceneColorTex', composite_unit: 8, glsl_type: 'sampler2D', shared_resource: 'scene_color' }],
  });
  assert.equal(crossInputAndSampler.ok, false);
  assert.ok(crossInputAndSampler.errors.some((e) => e.code === 'texture-unit-collision' && e.unit === 8));
});

test('detects sampler-type conflicts against canonical registry and within a pass', () => {
  const wrongCubeSlot = validatePassBindings({
    id: 'WrongUnit10',
    textures: [{ unit: 10, samplerType: 'sampler2D', name: 'bad2DOnCube' }],
  });
  assert.equal(wrongCubeSlot.ok, false);
  assert.equal(wrongCubeSlot.errors[0].code, 'sampler-type-conflict');
  assert.equal(wrongCubeSlot.errors[0].unit, 10);

  const wrong2DSlot = validatePassBindings({
    id: 'WrongUnit8',
    textures: [{ unit: 8, samplerType: 'samplerCube', name: 'badCubeOnColor' }],
  });
  assert.equal(wrong2DSlot.ok, false);
  assert.equal(wrong2DSlot.errors[0].code, 'sampler-type-conflict');

  const csmUnionOk = validatePassBindings({
    id: 'CsmUnion',
    samplers: [{ name: 'gCsmAtlas', composite_unit: 11, glsl_type: 'sampler2D|sampler2DShadow', shared_resource: 'csm_atlas' }],
  });
  assert.equal(csmUnionOk.ok, true);
  assert.deepEqual(csmUnionOk.errors, []);

  const csmSingleShadowOk = validatePassBindings({
    id: 'CsmShadow',
    textures: [{ unit: 11, samplerType: 'sampler2DShadow', resource: 'csm_atlas' }],
  });
  assert.equal(csmSingleShadowOk.ok, true);

  const csmInvalidType = validatePassBindings({
    id: 'CsmCube',
    textures: [{ unit: 11, samplerType: 'samplerCube', resource: 'csm_atlas' }],
  });
  assert.equal(csmInvalidType.ok, false);
  assert.equal(csmInvalidType.errors[0].code, 'sampler-type-conflict');

  const intraPassTypeMismatch = validatePassBindings({
    id: 'IntraTypeMismatch',
    textures: [
      { unit: 11, samplerType: 'sampler2D', name: 'atlas2d' },
      { unit: 11, samplerType: 'sampler2DShadow', name: 'atlasShadow' },
    ],
  });
  assert.equal(intraPassTypeMismatch.ok, false);
  const codes = intraPassTypeMismatch.errors.map((e) => e.code);
  assert.ok(codes.includes('texture-unit-collision'));
  assert.ok(codes.includes('sampler-type-conflict'));
});

test('detects out-of-range texture units and invalid keys', () => {
  const res = validatePassBindings({
    id: 'BadUnits',
    inputs: { '-1': 'mat_slot_0', '16': 'overflow', '1.5': 'fractional', foo: 'non_numeric' },
    textures: [{ unit: 16 }, { unit: -2 }, { unit: Number.NaN }, { unit: 3.5 }],
  });
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 8);
  assert.ok(res.errors.every((e) => e.code === 'texture-unit-out-of-range'));
});

test('detects UBO binding collisions, out-of-range slots, block mismatches, and free slots', () => {
  const collision = validatePassBindings({
    id: 'UboDup',
    ubos: [0, 8, 0],
  });
  assert.equal(collision.ok, false);
  assert.equal(collision.errors.length, 1);
  assert.equal(collision.errors[0].code, 'ubo-binding-collision');
  assert.equal(collision.errors[0].binding, 0);

  const outOfRange = validatePassBindings({
    id: 'UboRange',
    ubos: [-1, 24, 2.5, 'bad'],
  });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.errors.length, 4);
  assert.ok(outOfRange.errors.every((e) => e.code === 'ubo-binding-out-of-range'));

  const blockMismatch = validatePassBindings({
    id: 'UboMismatch',
    ubos: [{ binding: 8, blockName: 'WeatherBlock' }],
  });
  assert.equal(blockMismatch.ok, false);
  assert.equal(blockMismatch.errors[0].code, 'ubo-block-mismatch');
  assert.equal(blockMismatch.errors[0].expectedBlockName, 'LightBlock');

  const freeWarn = validatePassBindings({ id: 'UboFree', ubos: [19] });
  assert.equal(freeWarn.ok, true);
  assert.equal(freeWarn.warnings.length, 1);
  assert.equal(freeWarn.warnings[0].code, 'ubo-binding-unregistered');

  const freeStrict = validatePassBindings({ id: 'UboFreeStrict', ubos: [19] }, { strictReservedUbos: true });
  assert.equal(freeStrict.ok, false);
  assert.equal(freeStrict.errors[0].code, 'ubo-binding-unregistered');
});

test('rejects invalid pass definitions and malformed field types', () => {
  assert.equal(validatePassBindings(null).errors[0].code, 'invalid-pass');
  assert.equal(validatePassBindings([]).errors[0].code, 'invalid-pass');
  assert.equal(validatePassBindings('bad').errors[0].code, 'invalid-pass');

  const badFields = validatePassBindings({
    id: 'BadFields',
    inputs: ['not-an-object'],
    textures: {},
    samplers: 'nope',
    ubos: 123,
  });
  assert.equal(badFields.ok, false);
  assert.equal(badFields.errors.length, 4);
  assert.ok(badFields.errors.every((e) => e.code === 'invalid-field'));
});

test('resource aliases warn without failing valid slot bindings', () => {
  const res = validatePassBindings({
    id: 'RiverModuleAliases',
    samplers: [
      { name: 'opaqueDepth', composite_unit: 9, glsl_type: 'sampler2D', shared_resource: 'scene_depth' },
      { name: 'riverCube', composite_unit: 10, glsl_type: 'samplerCube', shared_resource: 'river_env_cube' },
    ],
    ubos: [{ binding: 3, blockName: 'RiverParams' }],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.warnings.length, 2);
  assert.ok(res.warnings.every((w) => w.code === 'resource-alias'));
});
