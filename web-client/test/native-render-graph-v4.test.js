import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEDICATED_UBO_SLOTS,
  DEDICATED_UBO_SLOTS_V2,
  DEDICATED_UBO_SLOTS_V4,
  HARDWARE_LIMITS_V4,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  MODULE_IDS_V4,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  RENDER_GRAPH_V4_SCHEMA_VERSION,
  RENDER_GRAPH_V4_SOURCE_SHA256,
  RENDER_GRAPH_V4_TARGET_API,
  RENDER_GRAPH_V4_WORKER,
  RESERVED_IN_PROGRESS_MODULES_V4,
  RESERVED_UBO_SLOTS,
  STAGE_DISJOINT_UBO_SLOTS,
  TEXTURE_UNITS_V4,
  TEXTURE_UNIT_V4_BY_RESOURCE,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  UBO_BINDING_V4_BY_NAME,
  VERIFICATION_TOTALS_V4,
  VRAM_BUDGETS_V4,
  VRAM_IBL_TIER_NOTES_E5_54_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

test('exports verified E5-91 v4 metadata, limits, and deeply frozen tables', () => {
  assert.equal(RENDER_GRAPH_V4_SCHEMA_VERSION, '4.0.0');
  assert.equal(RENDER_GRAPH_V4_WORKER, 'E5-91');
  assert.equal(RENDER_GRAPH_V4_TARGET_API, 'WebGL2 / GLSL ES 3.00');
  assert.equal(
    RENDER_GRAPH_V4_SOURCE_SHA256,
    '015d4cf5da5fb1ea545f3abc67ff9bda282cafa2f05b74afdc77dcc86cfb0e7a',
  );
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(DEDICATED_UBO_SLOTS_V2, Array.from({ length: 19 }, (_, i) => i));
  assert.deepEqual(DEDICATED_UBO_SLOTS_V4, [19]);
  assert.deepEqual(DEDICATED_UBO_SLOTS, Array.from({ length: 20 }, (_, i) => i));
  assert.deepEqual(RESERVED_UBO_SLOTS, []);
  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS, [20, 21, 22, 23]);
  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBlocks, 36);
  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBytes, 8016);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBlocks, 0);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBytes, 0);
  assert.equal(HARDWARE_LIMITS_V4.es3LayoutBindingQualifiersAllowed, false);

  assert.equal(VERIFICATION_TOTALS_V4.totalCompletedModules, 20);
  assert.equal(VERIFICATION_TOTALS_V4.v2ModuleCount, 11);
  assert.equal(VERIFICATION_TOTALS_V4.v3AddedModuleCount, 8);
  assert.equal(VERIFICATION_TOTALS_V4.v4AddedModuleCount, 1);
  assert.equal(VERIFICATION_TOTALS_V4.totalFilesHashed, 83);
  assert.equal(VERIFICATION_TOTALS_V4.totalFileBytes, 1397738);
  assert.equal(VERIFICATION_TOTALS_V4.totalDagPasses, 23);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangCompiles, 191);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangLinks, 46);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangChecks, 237);
  assert.equal(VERIFICATION_TOTALS_V4.nonCommentLayoutBindingViolations, 0);
  assert.equal(MODULE_IDS_V4.length, 20);
  assert.ok(MODULE_IDS_V4.includes('engine_54_ibl_sh_webgl2'));
  assert.deepEqual(RESERVED_IN_PROGRESS_MODULES_V4, []);

  assert.equal(Object.isFrozen(RENDER_GRAPH_V4), true);
  assert.equal(Object.isFrozen(HARDWARE_LIMITS_V4), true);
  assert.equal(Object.isFrozen(VERIFICATION_TOTALS_V4), true);
  assert.equal(Object.isFrozen(MODULE_IDS_V4), true);
  assert.equal(Object.isFrozen(RESERVED_IN_PROGRESS_MODULES_V4), true);
  assert.equal(Object.isFrozen(TEXTURE_UNITS_V4), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS_V4), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS_V4_BY_SLOT), true);
  assert.equal(Object.isFrozen(RENDER_GRAPH_V4_PASSES), true);
  assert.equal(Object.isFrozen(VRAM_BUDGETS_V4), true);
  assert.equal(Object.isFrozen(VRAM_IBL_TIER_NOTES_E5_54_V4), true);
});

test('exports 16 contiguous texture units and 36 active std140 UBOs across all 24 slots (incl. slot 19 IblShBlock)', () => {
  assert.equal(TEXTURE_UNITS_V4.length, 16);
  for (let u = 0; u < 16; u++) {
    const slot = TEXTURE_UNITS_V4[u];
    assert.equal(slot.unit, u);
    assert.equal(slot.scope, u < 8 ? 'pass_local' : 'global_bus');
    assert.equal(TEXTURE_UNIT_V4_BY_RESOURCE[slot.canonicalResource], u);
    assert.equal(Object.isFrozen(slot), true);
    assert.equal(Object.isFrozen(slot.samplerTypes), true);
  }
  assert.deepEqual(TEXTURE_UNITS_V4[10].samplerTypes, ['samplerCube']);
  assert.deepEqual(TEXTURE_UNITS_V4[11].samplerTypes, ['sampler2D', 'sampler2DShadow']);

  assert.equal(UBO_BINDINGS_V4.length, 36);
  let activeBytes = 0;
  let activeCount = 0;
  for (const entry of UBO_BINDINGS_V4) {
    assert.equal(entry.status, 'active');
    assert.equal(entry.layout, 'std140');
    assert.equal(entry.sizeBytes % 16, 0);
    assert.equal(entry.vec4Slots * 16, entry.sizeBytes);
    assert.equal(UBO_BINDING_V4_BY_NAME[entry.blockName], entry);
    assert.equal(Object.isFrozen(entry), true);
    activeCount++;
    activeBytes += entry.sizeBytes;
  }
  assert.equal(activeCount, 36);
  assert.equal(activeBytes, 8016);

  for (let b = 0; b < 20; b++) {
    assert.equal(UBO_BINDINGS_V4_BY_SLOT[b].length, 1);
    assert.equal(UBO_BINDINGS_V4_BY_SLOT[b][0].aliasingMode, 'dedicated');
  }
  const slot19 = UBO_BINDINGS_V4_BY_SLOT[19][0];
  assert.equal(slot19.blockName, 'IblShBlock');
  assert.equal(slot19.ownerModule, 'engine_54_ibl_sh_webgl2');
  assert.equal(slot19.origin, 'E5-54_v4');
  assert.equal(slot19.status, 'active');
  assert.equal(slot19.aliasingMode, 'dedicated');
  assert.equal(slot19.sizeBytes, 256);
  assert.equal(slot19.vec4Slots, 16);
  assert.deepEqual(slot19.passes, [
    'P07_Opaque_World',
    'P08_Character_Hero_PBR',
    'P11_Opacity_Alpha',
    'P17_GTAO',
  ]);
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[20].length, 9);
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[21].length, 4);
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[22].length, 2);
  assert.equal(UBO_BINDINGS_V4_BY_SLOT[23].length, 1);
});

test('validateGraphV4() passes built-in 23-pass acyclic DAG with ZERO errors and ZERO warnings', () => {
  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);
  assert.equal(RENDER_GRAPH_V4_PASSES[0].id, 'P01_CSM_ShadowAtlas');
  assert.equal(RENDER_GRAPH_V4_PASSES[22].id, 'P23_Bloom_AE_Tonemap_CAS');
  assert.equal(RENDER_GRAPH_V4_PASS_BY_ID.P06_Clouds_NightSky.inputs['0'], 'mat_slot_0');
  assert.equal(RENDER_GRAPH_V4_PASS_BY_ID.P12_SceneSnapshot_Blit.order, 12);

  for (const pid of ['P07_Opaque_World', 'P08_Character_Hero_PBR', 'P11_Opacity_Alpha', 'P17_GTAO']) {
    const pass = RENDER_GRAPH_V4_PASS_BY_ID[pid];
    assert.ok(pass.modules.includes('engine_54_ibl_sh_webgl2'), `${pid} must include E5-54`);
    assert.ok(pass.ubos.includes(19), `${pid} must bind active UBO slot 19`);
    assert.ok(pass.uboBlocks.includes('IblShBlock'), `${pid} must list IblShBlock`);
    assert.equal(pass.inputs['10'], 'env_cube', `${pid} must bind env_cube on unit 10`);
  }
  assert.ok(RENDER_GRAPH_V4_PASS_BY_ID.P07_Opaque_World.dependsOn.includes('P04_PobProbe_Amortized'));
  assert.ok(RENDER_GRAPH_V4_PASS_BY_ID.P17_GTAO.dependsOn.includes('P04_PobProbe_Amortized'));

  const res = validateGraphV4();
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.deepEqual(res.topologicalOrder, RENDER_GRAPH_V4_PASSES.map((p) => p.id));
  assert.deepEqual(res.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 36,
    reservedUboBlocks: 0,
    vramPresetCount: 3,
  });
});

test('exports verified 1080p, 1440p, and 4K VRAM budgets including active E5-54 IBL/SH assets', () => {
  const b1080 = getVramBudgetV4('1080p');
  const b1440 = getVramBudgetV4('1440p');
  const b4k = getVramBudgetV4('4K');
  assert.equal(b4k, getVramBudgetV4('4k'));
  assert.equal(getVramBudgetV4('8k'), null);
  assert.equal(getVramBudgetV4(null), null);

  assert.equal(b1080.width, 1920);
  assert.equal(b1080.height, 1080);
  assert.equal(b1080.coreHdrBytes, 116972912);
  assert.equal(b1080.optionalV2NextgenBytes, 110601280);
  assert.equal(b1080.optionalV3RtBytes, 60937216);
  assert.equal(b1080.optionalV3AssetBytes, 20971520);
  assert.equal(b1080.totalV3RtBytes, 288511408);
  assert.equal(b1080.totalFullV3Bytes, 309482928);
  assert.equal(b1080.optionalV4IblBytes, 4458736);
  assert.equal(b1080.optionalV4IblMib, 4.25);
  assert.equal(b1080.totalFullV4Bytes, 313941664);
  assert.equal(b1080.totalFullV4Mib, 299.4);
  assert.equal(b1080.targets.length, 32);

  assert.equal(b1440.width, 2560);
  assert.equal(b1440.height, 1440);
  assert.equal(b1440.coreHdrBytes, 194905232);
  assert.equal(b1440.optionalV2NextgenBytes, 141781760);
  assert.equal(b1440.optionalV3RtBytes, 107708416);
  assert.equal(b1440.optionalV3AssetBytes, 20971520);
  assert.equal(b1440.totalV3RtBytes, 444395408);
  assert.equal(b1440.totalFullV3Bytes, 465366928);
  assert.equal(b1440.optionalV4IblBytes, 4458736);
  assert.equal(b1440.totalFullV4Bytes, 469825664);
  assert.equal(b1440.totalFullV4Mib, 448.06);
  assert.equal(b1440.targets.length, 32);

  assert.equal(b4k.width, 3840);
  assert.equal(b4k.height, 2160);
  assert.equal(b4k.coreHdrBytes, 417564752);
  assert.equal(b4k.optionalV2NextgenBytes, 230862400);
  assert.equal(b4k.optionalV3RtBytes, 241340416);
  assert.equal(b4k.optionalV3AssetBytes, 20971520);
  assert.equal(b4k.totalV3RtBytes, 889767568);
  assert.equal(b4k.totalFullV3Bytes, 910739088);
  assert.equal(b4k.optionalV4IblBytes, 4458736);
  assert.equal(b4k.totalFullV4Bytes, 915197824);
  assert.equal(b4k.totalFullV4Mib, 872.8);
  assert.equal(b4k.targets.length, 32);

  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.status, 'active_in_total_full_v4_mib');
  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.fullTier6To16Gib.globalIblSkyCube256Rgba16fBytes, 4194288);
  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.fullTier6To16Gib.optionalBrdfLut256Rg16fBytes, 262144);
  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.fullTier6To16Gib.shL216ProbesBytes, 2304);
  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.fullTier6To16Gib.incrementalTotalBytes, 4458736);
  assert.equal(VRAM_IBL_TIER_NOTES_E5_54_V4.lowVramTier2To4Gib.incrementalTotalBytes, 1050864);
});

test('validateGraphV4() detects cycles, self-dependencies, missing deps, and order violations', () => {
  const cycleRes = validateGraphV4([
    { id: 'A', order: 1, dependsOn: ['B'], inputs: {}, ubos: [] },
    { id: 'B', order: 2, dependsOn: ['A'], inputs: {}, ubos: [] },
  ], { checkOrder: false, validateVram: false });
  assert.equal(cycleRes.ok, false);
  assert.ok(cycleRes.errors.some((e) => e.code === 'cycle-detected'));

  const selfRes = validateGraphV4([
    { id: 'Self', order: 1, dependsOn: ['Self'], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(selfRes.ok, false);
  assert.ok(selfRes.errors.some((e) => e.code === 'self-dependency'));

  const missingAndOrder = validateGraphV4([
    { id: 'First', order: 1, dependsOn: ['Second', 'Ghost'], inputs: {}, ubos: [] },
    { id: 'Second', order: 2, dependsOn: [], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(missingAndOrder.ok, false);
  assert.ok(missingAndOrder.errors.some((e) => e.code === 'missing-dependency' && e.dependency === 'Ghost'));
  assert.ok(missingAndOrder.errors.some((e) => e.code === 'dependency-order-violation'));

  const allowUnordered = validateGraphV4([
    { id: 'First', order: 2, dependsOn: ['Second'], inputs: {}, ubos: [] },
    { id: 'Second', order: 1, dependsOn: [], inputs: {}, ubos: [] },
  ], { checkOrder: false, validateVram: false });
  assert.equal(allowUnordered.ok, true);
  assert.deepEqual(allowUnordered.topologicalOrder, ['Second', 'First']);

  const dupPass = validateGraphV4([
    { id: 'Dup', order: 1, dependsOn: [], inputs: {}, ubos: [] },
    { id: 'Dup', order: 2, dependsOn: [], inputs: {}, ubos: [] },
  ], { validateVram: false });
  assert.equal(dupPass.ok, false);
  assert.ok(dupPass.errors.some((e) => e.code === 'duplicate-pass-id'));
});

test('validateGraphV4() enforces texture unit bounds, collisions, and sampler types', () => {
  const badTex = validateGraphV4([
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

test('validateGraphV4() enforces UBO limits, stage-disjoint ownership, and active slot 19', () => {
  const badUbo = validateGraphV4([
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

  // Slot 19 (IblShBlock) is active and dedicated in v4 — zero warnings and zero errors.
  const activeSlot19 = validateGraphV4([
    {
      id: 'P07_Opaque_World',
      order: 7,
      dependsOn: [],
      inputs: {},
      ubos: [19],
      uboBlocks: ['IblShBlock'],
    },
  ], { strictReservedUbos: true, validateVram: false });
  assert.equal(activeSlot19.ok, true);
  assert.deepEqual(activeSlot19.errors, []);
  assert.deepEqual(activeSlot19.warnings, []);
});

test('validateGraphV4() detects hardware limit and VRAM budget corruption incl. v4 IBL sums', () => {
  const badHwAndVram = validateGraphV4({
    ...RENDER_GRAPH_V4,
    hardwareLimits: {
      maxTextureImageUnitsGuaranteed: 32,
      maxUboBindingsWebgl2Min: 32,
      es3LayoutBindingQualifiersAllowed: true,
    },
    vramBudgets: {
      '1080p': {
        ...VRAM_BUDGETS_V4['1080p'],
        optionalV4IblBytes: VRAM_BUDGETS_V4['1080p'].optionalV4IblBytes + 256,
        totalFullV4Bytes: VRAM_BUDGETS_V4['1080p'].totalFullV4Bytes + 4096,
      },
    },
  });
  assert.equal(badHwAndVram.ok, false);
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxTextureImageUnitsGuaranteed'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxUboBindingsWebgl2Min'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'invalid-es3-layout-binding'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'vram-sum-mismatch' && e.field === 'optionalV4IblBytes'));
  assert.ok(badHwAndVram.errors.some((e) => e.code === 'vram-sum-mismatch' && e.field === 'totalFullV4Bytes'));
});

test('validateGraphV4() accepts raw snake_case schema shape with zero warnings and rejects invalid inputs', () => {
  assert.equal(validateGraphV4(null).errors[0].code, 'invalid-graph');
  assert.equal(validateGraphV4('nope').errors[0].code, 'invalid-graph');

  const rawShape = {
    hardware_limits: {
      max_texture_image_units_guaranteed: 16,
      max_ubo_bindings_webgl2_min: 24,
      es3_layout_binding_qualifiers_allowed: false,
    },
    texture_unit_map_0_15: TEXTURE_UNITS_V4.map((t) => ({
      unit: t.unit,
      scope: t.scope,
      canonical_resource: t.canonicalResource,
      sampler_types: t.samplerTypes,
    })),
    ubo_binding_map_0_23: UBO_BINDINGS_V4.map((u) => ({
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
    render_graph_dag: RENDER_GRAPH_V4_PASSES.map((p) => ({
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
        core_hdr_bytes: VRAM_BUDGETS_V4['1080p'].coreHdrBytes,
        optional_v2_nextgen_bytes: VRAM_BUDGETS_V4['1080p'].optionalV2NextgenBytes,
        optional_v3_rt_bytes: VRAM_BUDGETS_V4['1080p'].optionalV3RtBytes,
        optional_v3_asset_bytes: VRAM_BUDGETS_V4['1080p'].optionalV3AssetBytes,
        total_v3_rt_bytes: VRAM_BUDGETS_V4['1080p'].totalV3RtBytes,
        total_full_v3_bytes: VRAM_BUDGETS_V4['1080p'].totalFullV3Bytes,
        optional_v4_ibl_bytes: VRAM_BUDGETS_V4['1080p'].optionalV4IblBytes,
        total_full_v4_bytes: VRAM_BUDGETS_V4['1080p'].totalFullV4Bytes,
        targets: VRAM_BUDGETS_V4['1080p'].targets,
      },
    },
  };
  const res = validateGraphV4(rawShape);
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
});
