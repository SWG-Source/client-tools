import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEDICATED_UBO_SLOTS,
  HARDWARE_LIMITS_V3,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  MODULE_IDS_V3,
  RENDER_GRAPH_V3,
  RENDER_GRAPH_V3_PASSES,
  RENDER_GRAPH_V3_PASS_BY_ID,
  RENDER_GRAPH_V3_SCHEMA_VERSION,
  RENDER_GRAPH_V3_SOURCE_SHA256,
  RENDER_GRAPH_V3_TARGET_API,
  RENDER_GRAPH_V3_WORKER,
  RESERVED_IN_PROGRESS_MODULES_V3,
  RESERVED_UBO_SLOTS,
  STAGE_DISJOINT_UBO_SLOTS,
  TEXTURE_UNITS_V3,
  TEXTURE_UNIT_V3_BY_RESOURCE,
  UBO_BINDINGS_V3,
  UBO_BINDINGS_V3_BY_SLOT,
  UBO_BINDING_V3_BY_NAME,
  VERIFICATION_TOTALS_V3,
  VRAM_BUDGETS_V3,
  VRAM_RESERVED_E5_54_V3,
  getVramBudgetV3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';

test('exports verified E5-59 v3 metadata, limits, and deeply frozen tables', () => {
  assert.equal(RENDER_GRAPH_V3_SCHEMA_VERSION, '3.0.0');
  assert.equal(RENDER_GRAPH_V3_WORKER, 'E5-59');
  assert.equal(RENDER_GRAPH_V3_TARGET_API, 'WebGL2 / GLSL ES 3.00');
  assert.match(RENDER_GRAPH_V3_SOURCE_SHA256, /^[0-9a-f]{64}$/);
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(DEDICATED_UBO_SLOTS, Array.from({ length: 19 }, (_, i) => i));
  assert.deepEqual(RESERVED_UBO_SLOTS, [19]);
  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS, [20, 21, 22, 23]);
  assert.equal(HARDWARE_LIMITS_V3.uniqueActiveUboBlocks, 35);
  assert.equal(HARDWARE_LIMITS_V3.uniqueActiveUboBytes, 7760);
  assert.equal(HARDWARE_LIMITS_V3.reservedUboBytes, 256);
  assert.equal(HARDWARE_LIMITS_V3.es3LayoutBindingQualifiersAllowed, false);

  assert.equal(VERIFICATION_TOTALS_V3.totalCompletedModules, 19);
  assert.equal(VERIFICATION_TOTALS_V3.v2ModuleCount, 11);
  assert.equal(VERIFICATION_TOTALS_V3.v3AddedModuleCount, 8);
  assert.equal(VERIFICATION_TOTALS_V3.totalDagPasses, 23);
  assert.equal(VERIFICATION_TOTALS_V3.nonCommentLayoutBindingViolations, 0);
  assert.equal(MODULE_IDS_V3.length, 19);
  assert.equal(RESERVED_IN_PROGRESS_MODULES_V3.length, 1);
  assert.equal(RESERVED_IN_PROGRESS_MODULES_V3[0].reservedUboSlot, 19);

  assert.equal(Object.isFrozen(RENDER_GRAPH_V3), true);
  assert.equal(Object.isFrozen(HARDWARE_LIMITS_V3), true);
  assert.equal(Object.isFrozen(TEXTURE_UNITS_V3), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS_V3), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS_V3_BY_SLOT), true);
  assert.equal(Object.isFrozen(RENDER_GRAPH_V3_PASSES), true);
  assert.equal(Object.isFrozen(VRAM_BUDGETS_V3), true);
});

test('exports 16 contiguous texture units and 36 std140 UBO entries across 24 slots', () => {
  assert.equal(TEXTURE_UNITS_V3.length, 16);
  for (let u = 0; u < 16; u++) {
    const slot = TEXTURE_UNITS_V3[u];
    assert.equal(slot.unit, u);
    assert.equal(slot.scope, u < 8 ? 'pass_local' : 'global_bus');
    assert.equal(TEXTURE_UNIT_V3_BY_RESOURCE[slot.canonicalResource], u);
    assert.equal(Object.isFrozen(slot), true);
    assert.equal(Object.isFrozen(slot.samplerTypes), true);
  }
  assert.deepEqual(TEXTURE_UNITS_V3[10].samplerTypes, ['samplerCube']);
  assert.deepEqual(TEXTURE_UNITS_V3[11].samplerTypes, ['sampler2D', 'sampler2DShadow']);

  assert.equal(UBO_BINDINGS_V3.length, 36);
  let activeBytes = 0;
  let reservedBytes = 0;
  let activeCount = 0;
  let reservedCount = 0;
  for (const entry of UBO_BINDINGS_V3) {
    assert.equal(entry.layout, 'std140');
    assert.equal(entry.sizeBytes % 16, 0);
    assert.equal(entry.vec4Slots * 16, entry.sizeBytes);
    assert.equal(UBO_BINDING_V3_BY_NAME[entry.blockName], entry);
    assert.equal(Object.isFrozen(entry), true);
    if (entry.status === 'active') {
      activeCount++;
      activeBytes += entry.sizeBytes;
    } else {
      reservedCount++;
      reservedBytes += entry.sizeBytes;
    }
  }
  assert.equal(activeCount, 35);
  assert.equal(activeBytes, 7760);
  assert.equal(reservedCount, 1);
  assert.equal(reservedBytes, 256);

  for (let b = 0; b < 19; b++) {
    assert.equal(UBO_BINDINGS_V3_BY_SLOT[b].length, 1);
    assert.equal(UBO_BINDINGS_V3_BY_SLOT[b][0].aliasingMode, 'dedicated');
  }
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[19].length, 1);
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[19][0].blockName, 'IblShBlock');
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[20].length, 9);
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[21].length, 4);
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[22].length, 2);
  assert.equal(UBO_BINDINGS_V3_BY_SLOT[23].length, 1);
});

test('validateGraphV3() passes built-in 23-pass acyclic DAG with zero errors', () => {
  assert.equal(RENDER_GRAPH_V3_PASSES.length, 23);
  assert.equal(RENDER_GRAPH_V3_PASSES[0].id, 'P01_CSM_ShadowAtlas');
  assert.equal(RENDER_GRAPH_V3_PASSES[22].id, 'P23_Bloom_AE_Tonemap_CAS');
  assert.equal(RENDER_GRAPH_V3_PASS_BY_ID.P12_SceneSnapshot_Blit.order, 12);

  const res = validateGraphV3();
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  // Upstream E5-59 JSON binds P06_Clouds_NightSky unit 0 as "mat_slot_0_or_atmos_sky"
  // against canonicalResource "mat_slot_0"; surfaced as a non-fatal resource-alias warning.
  assert.deepEqual(
    res.warnings.map((w) => [w.code, w.passId, w.unit, w.resource, w.canonicalResource]),
    [['resource-alias', 'P06_Clouds_NightSky', 0, 'mat_slot_0_or_atmos_sky', 'mat_slot_0']],
  );
  assert.deepEqual(res.topologicalOrder, RENDER_GRAPH_V3_PASSES.map((p) => p.id));
  assert.deepEqual(res.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 35,
    reservedUboBlocks: 1,
    vramPresetCount: 3,
  });
});

test('exports verified 1080p, 1440p, and 4K VRAM budgets with exact tier totals', () => {
  const b1080 = getVramBudgetV3('1080p');
  const b1440 = getVramBudgetV3('1440p');
  const b4k = getVramBudgetV3('4K');
  assert.equal(b4k, getVramBudgetV3('4k'));
  assert.equal(getVramBudgetV3('8k'), null);
  assert.equal(getVramBudgetV3(null), null);

  assert.equal(b1080.width, 1920);
  assert.equal(b1080.height, 1080);
  assert.equal(b1080.coreHdrBytes, 116972912);
  assert.equal(b1080.optionalV2NextgenBytes, 110601280);
  assert.equal(b1080.optionalV3RtBytes, 60937216);
  assert.equal(b1080.optionalV3AssetBytes, 20971520);
  assert.equal(b1080.totalV3RtBytes, 288511408);
  assert.equal(b1080.totalFullV3Bytes, 309482928);
  assert.equal(b1080.targets.length, 29);

  assert.equal(b1440.width, 2560);
  assert.equal(b1440.height, 1440);
  assert.equal(b1440.coreHdrBytes, 194905232);
  assert.equal(b1440.optionalV2NextgenBytes, 141781760);
  assert.equal(b1440.optionalV3RtBytes, 107708416);
  assert.equal(b1440.optionalV3AssetBytes, 20971520);
  assert.equal(b1440.totalV3RtBytes, 444395408);
  assert.equal(b1440.totalFullV3Bytes, 465366928);
  assert.equal(b1440.targets.length, 29);

  assert.equal(b4k.width, 3840);
  assert.equal(b4k.height, 2160);
  assert.equal(b4k.coreHdrBytes, 417564752);
  assert.equal(b4k.optionalV2NextgenBytes, 230862400);
  assert.equal(b4k.optionalV3RtBytes, 241340416);
  assert.equal(b4k.optionalV3AssetBytes, 20971520);
  assert.equal(b4k.totalV3RtBytes, 889767568);
  assert.equal(b4k.totalFullV3Bytes, 910739088);
  assert.equal(b4k.targets.length, 29);

  assert.equal(VRAM_RESERVED_E5_54_V3.globalIblSkyCube256Rgba16fBytes, 4194288);
  assert.equal(VRAM_RESERVED_E5_54_V3.optionalBrdfLut256Rg16fBytes, 262144);
  assert.equal(VRAM_RESERVED_E5_54_V3.shL216ProbesBytes, 2304);
});

test('validateGraphV3() detects cycles, self-dependencies, missing deps, and order violations', () => {
  const cycleRes = validateGraphV3([
    { id: 'A', order: 1, dependsOn: ['B'], inputs: {}, ubos: [] },
    { id: 'B', order: 2, dependsOn: ['A'], inputs: {}, ubos: [] },
  ], { checkOrder: false, validateVram: false });
  assert.equal(cycleRes.ok, false);
  assert.ok(cycleRes.errors.some((e) => e.code === 'cycle-detected'));

  const selfRes = validateGraphV3([
    { id: 'Self', order: 1, dependsOn: ['Self'], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(selfRes.ok, false);
  assert.ok(selfRes.errors.some((e) => e.code === 'self-dependency'));

  const missingAndOrder = validateGraphV3([
    { id: 'First', order: 1, dependsOn: ['Second', 'Ghost'], inputs: {}, ubos: [] },
    { id: 'Second', order: 2, dependsOn: [], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(missingAndOrder.ok, false);
  assert.ok(missingAndOrder.errors.some((e) => e.code === 'missing-dependency' && e.dependency === 'Ghost'));
  assert.ok(missingAndOrder.errors.some((e) => e.code === 'dependency-order-violation'));

  const allowUnordered = validateGraphV3([
    { id: 'First', order: 2, dependsOn: ['Second'], inputs: {}, ubos: [] },
    { id: 'Second', order: 1, dependsOn: [], inputs: {}, ubos: [] },
  ], { checkOrder: false, validateVram: false });
  assert.equal(allowUnordered.ok, true);
  assert.deepEqual(allowUnordered.topologicalOrder, ['Second', 'First']);

  const dupPass = validateGraphV3([
    { id: 'Dup', order: 1, dependsOn: [], inputs: {}, ubos: [] },
    { id: 'Dup', order: 2, dependsOn: [], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(dupPass.ok, false);
  assert.ok(dupPass.errors.some((e) => e.code === 'duplicate-pass-id'));
});

test('validateGraphV3() enforces texture unit bounds, collisions, and sampler types', () => {
  const badTex = validateGraphV3([
    {
      id: 'BadTex',
      order: 1,
      dependsOn: [],
      inputs: { 8: 'scene_color_or_macro_noise', 16: 'overflow', bad: 'key' },
      textures: [
        { unit: 10, samplerType: 'sampler2D', resource: 'env_cube' },
        { unit: 8, samplerType: 'sampler2D', resource: 'scene_color_or_macro_noise' },
      ],
      samplers: [
        { composite_unit: 11, glsl_type: 'sampler2D|sampler2DShadow', shared_resource: 'csm_atlas' },
      ],
      ubos: [],
    },
  ], { validateVram: false });
  assert.equal(badTex.ok, false);
  const codes = badTex.errors.map((e) => e.code);
  assert.ok(codes.includes('texture-unit-out-of-range'));
  assert.ok(codes.includes('texture-unit-collision'));
  assert.ok(codes.includes('sampler-type-conflict'));
});

test('validateGraphV3() enforces UBO limits, stage-disjoint ownership, and reserved slot 19', () => {
  const badUbo = validateGraphV3([
    {
      id: 'P14_VFX_Particles_Decals',
      order: 14,
      dependsOn: [],
      inputs: {},
      ubos: [20, 20, 24],
      uboBlocks: ['CloudSlabBlock', 'VfxFrameBlock', 'Overflow'],
    },
  ], { validateVram: false });
  assert.equal(badUbo.ok, false);
  const codes = badUbo.errors.map((e) => e.code);
  assert.ok(codes.includes('ubo-stage-disjoint-violation'));
  assert.ok(codes.includes('ubo-binding-collision'));
  assert.ok(codes.includes('ubo-binding-out-of-range'));

  const resWarn = validateGraphV3([
    {
      id: 'P07_Opaque_World',
      order: 7,
      dependsOn: [],
      inputs: {},
      ubos: [19],
      uboBlocks: ['IblShBlock'],
    },
  ], { validateVram: false });
  assert.equal(resWarn.ok, true);
  assert.ok(resWarn.warnings.some((w) => w.code === 'ubo-binding-reserved' && w.binding === 19));

  const resStrict = validateGraphV3([
    {
      id: 'P07_Opaque_World',
      order: 7,
      dependsOn: [],
      inputs: {},
      ubos: [19],
      uboBlocks: ['IblShBlock'],
    },
  ], { strictReservedUbos: true, validateVram: false });
  assert.equal(resStrict.ok, false);
  assert.ok(resStrict.errors.some((e) => e.code === 'ubo-binding-reserved' && e.binding === 19));
});

test('validateGraphV3() detects hardware limit and VRAM budget corruption', () => {
  const badHwAndVram = validateGraphV3({
    ...RENDER_GRAPH_V3,
    hardwareLimits: {
      maxTextureImageUnitsGuaranteed: 32,
      maxUboBindingsWebgl2Min: 32,
      es3LayoutBindingQualifiersAllowed: true,
    },
    vramBudgets: {
      '1080p': {
        ...VRAM_BUDGETS_V3['1080p'],
        totalFullV3Bytes: VRAM_BUDGETS_V3['1080p'].totalFullV3Bytes + 4096,
      },
    },
  });
  assert.equal(badHwAndVram.ok, false);
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxTextureImageUnitsGuaranteed'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxUboBindingsWebgl2Min'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'invalid-es3-layout-binding'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'vram-sum-mismatch' && e.field === 'totalFullV3Bytes'));
});

test('validateGraphV3() accepts raw snake_case schema shape and rejects invalid inputs', () => {
  assert.equal(validateGraphV3(null).errors[0].code, 'invalid-graph');
  assert.equal(validateGraphV3('nope').errors[0].code, 'invalid-graph');

  const rawShape = {
    hardware_limits: {
      max_texture_image_units_guaranteed: 16,
      max_ubo_bindings_webgl2_min: 24,
      es3_layout_binding_qualifiers_allowed: false,
    },
    texture_unit_map_0_15: TEXTURE_UNITS_V3.map((t) => ({
      unit: t.unit,
      scope: t.scope,
      canonical_resource: t.canonicalResource,
      sampler_types: t.samplerTypes,
    })),
    ubo_binding_map_0_23: UBO_BINDINGS_V3.map((u) => ({
      binding: u.binding,
      block_name: u.blockName,
      owner_module: u.ownerModule,
      status: u.status,
      aliasing_mode: u.aliasingMode,
      layout: u.layout,
      size_bytes: u.sizeBytes,
      vec4_slots: u.vec4Slots,
      ...(u.passes ? { passes: u.passes } : {}),
    })),
    render_graph_dag: RENDER_GRAPH_V3_PASSES.map((p) => ({
      id: p.id,
      order: p.order,
      optional: p.optional,
      modules: p.modules,
      depends_on: p.dependsOn,
      inputs: p.inputs,
      outputs: p.outputs,
      ubos: p.ubos,
      ubo_blocks: p.uboBlocks,
    })),
    vram_budgets: {
      '1080p': {
        width: 1920,
        height: 1080,
        core_hdr_bytes: VRAM_BUDGETS_V3['1080p'].coreHdrBytes,
        optional_v2_nextgen_bytes: VRAM_BUDGETS_V3['1080p'].optionalV2NextgenBytes,
        optional_v3_rt_bytes: VRAM_BUDGETS_V3['1080p'].optionalV3RtBytes,
        optional_v3_asset_bytes: VRAM_BUDGETS_V3['1080p'].optionalV3AssetBytes,
        total_v3_rt_bytes: VRAM_BUDGETS_V3['1080p'].totalV3RtBytes,
        total_full_v3_bytes: VRAM_BUDGETS_V3['1080p'].totalFullV3Bytes,
        targets: VRAM_BUDGETS_V3['1080p'].targets,
      },
    },
  };
  const res = validateGraphV3(rawShape);
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.warnings.length, 1);
  assert.equal(res.warnings[0].code, 'resource-alias');
  assert.equal(res.warnings[0].passId, 'P06_Clouds_NightSky');
});
