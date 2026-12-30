import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEDICATED_UBO_SLOTS as DEDICATED_UBO_SLOTS_V3,
  HARDWARE_LIMITS_V3,
  MAX_TEXTURE_UNITS as MAX_TEXTURE_UNITS_V3,
  MAX_UBO_BINDINGS as MAX_UBO_BINDINGS_V3,
  MODULE_IDS_V3,
  RENDER_GRAPH_V3_PASSES,
  RENDER_GRAPH_V3_PASS_BY_ID,
  RENDER_GRAPH_V3_SCHEMA_VERSION,
  RESERVED_IN_PROGRESS_MODULES_V3,
  RESERVED_UBO_SLOTS as RESERVED_UBO_SLOTS_V3,
  STAGE_DISJOINT_UBO_SLOTS as STAGE_DISJOINT_UBO_SLOTS_V3,
  TEXTURE_UNITS_V3,
  TEXTURE_UNIT_V3_BY_RESOURCE,
  UBO_BINDINGS_V3,
  UBO_BINDING_V3_BY_NAME,
  VERIFICATION_TOTALS_V3,
  VRAM_BUDGETS_V3,
  VRAM_RESERVED_E5_54_V3,
  getVramBudgetV3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  DEDICATED_UBO_SLOTS as DEDICATED_UBO_SLOTS_V4_ALL,
  DEDICATED_UBO_SLOTS_V2,
  DEDICATED_UBO_SLOTS_V4,
  HARDWARE_LIMITS_V4,
  MAX_TEXTURE_UNITS as MAX_TEXTURE_UNITS_V4,
  MAX_UBO_BINDINGS as MAX_UBO_BINDINGS_V4,
  MODULE_IDS_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  RENDER_GRAPH_V4_SCHEMA_VERSION,
  RENDER_GRAPH_V4_SUPERSEDES,
  RESERVED_IN_PROGRESS_MODULES_V4,
  RESERVED_UBO_SLOTS as RESERVED_UBO_SLOTS_V4,
  STAGE_DISJOINT_UBO_SLOTS as STAGE_DISJOINT_UBO_SLOTS_V4,
  TEXTURE_UNITS_V4,
  TEXTURE_UNIT_V4_BY_RESOURCE,
  UBO_BINDINGS_V4,
  UBO_BINDING_V4_BY_NAME,
  VERIFICATION_TOTALS_V4,
  VRAM_BUDGETS_V4,
  VRAM_IBL_TIER_NOTES_E5_54_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

const E5_54_MODULE_ID = 'engine_54_ibl_sh_webgl2';
const E5_54_UBO_SLOT = 19;
const E5_54_UBO_BLOCK = 'IblShBlock';
const E5_54_UBO_BYTES = 256;
const E5_54_CONSUMER_PASSES = Object.freeze([
  'P07_Opaque_World',
  'P08_Character_Hero_PBR',
  'P11_Opacity_Alpha',
  'P17_GTAO',
]);
const E5_54_ADDED_DEP_PASSES = new Set(['P07_Opaque_World', 'P17_GTAO']);
const PRESETS = Object.freeze(['1080p', '1440p', '4k']);
const EXPECTED_IBL_TARGETS = Object.freeze([
  Object.freeze({ name: 'global_ibl_sky_cube_256', bytes: 4_194_288 }),
  Object.freeze({ name: 'ibl_brdf_lut_256_optional', bytes: 262_144 }),
  Object.freeze({ name: 'sh_l2_16_probes', bytes: 2_304 }),
]);
const EXPECTED_IBL_DELTA_BYTES = 4_458_736;

function cubemapMipChainBytes(baseSize, mipCount, bytesPerTexel) {
  let total = 0;
  for (let mip = 0; mip < mipCount; mip++) {
    const dim = baseSize >> mip;
    total += dim * dim * 6 * bytesPerTexel;
  }
  return total;
}

function sumUboBytes(entries, predicate) {
  return entries.reduce((sum, entry) => (predicate(entry) ? sum + entry.sizeBytes : sum), 0);
}

test('all 23 DAG passes match 1:1 in order, ID, and topological order with zero regressions', () => {
  assert.equal(RENDER_GRAPH_V3_SCHEMA_VERSION, '3.0.0');
  assert.equal(RENDER_GRAPH_V4_SCHEMA_VERSION, '4.0.0');
  assert.match(RENDER_GRAPH_V4_SUPERSEDES, /render_graph_v3\.json/);

  assert.equal(RENDER_GRAPH_V3_PASSES.length, 23);
  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);

  const res3 = validateGraphV3();
  const res4 = validateGraphV4();
  assert.equal(res3.topologicalOrder.length, 23);
  assert.deepEqual(res4.topologicalOrder, res3.topologicalOrder);

  const consumerSet = new Set(E5_54_CONSUMER_PASSES);

  for (let i = 0; i < 23; i++) {
    const p3 = RENDER_GRAPH_V3_PASSES[i];
    const p4 = RENDER_GRAPH_V4_PASSES[i];

    assert.equal(p4.order, p3.order, `pass index ${i} order mismatch`);
    assert.equal(p4.order, i + 1, `pass ${p4.id} order must be contiguous 1..23`);
    assert.equal(p4.id, p3.id, `pass index ${i} ID mismatch`);
    assert.equal(p4.optional, p3.optional, `pass ${p4.id} optional flag regressed`);
    assert.equal(p4.resolution, p3.resolution, `pass ${p4.id} resolution regressed`);
    assert.equal(p4.fboFormat, p3.fboFormat, `pass ${p4.id} fboFormat regressed`);
    assert.deepEqual(p4.outputs, p3.outputs, `pass ${p4.id} outputs regressed`);

    if (p3.id === 'P06_Clouds_NightSky') {
      assert.deepEqual(p4.modules, p3.modules);
      assert.deepEqual(p4.dependsOn, p3.dependsOn);
      assert.deepEqual(p4.ubos, p3.ubos);
      assert.deepEqual(p4.uboBlocks, p3.uboBlocks);
      continue;
    }

    if (consumerSet.has(p3.id)) {
      assert.deepEqual(p3.reservedInProgressModules, [E5_54_MODULE_ID]);
      assert.deepEqual(p3.reservedUbos, [E5_54_UBO_SLOT]);
      assert.equal(p4.reservedInProgressModules, undefined);
      assert.equal(p4.reservedUbos, undefined);

      assert.deepEqual(p4.modules, [...p3.modules, E5_54_MODULE_ID]);
      assert.deepEqual(p4.ubos, [...p3.ubos, E5_54_UBO_SLOT]);
      assert.deepEqual(p4.uboBlocks, [...p3.uboBlocks, E5_54_UBO_BLOCK]);
      assert.deepEqual(p4.inputs, { ...p3.inputs, 10: 'env_cube' });

      const addedDeps = p4.dependsOn.filter((dep) => !p3.dependsOn.includes(dep));
      const removedDeps = p3.dependsOn.filter((dep) => !p4.dependsOn.includes(dep));
      assert.deepEqual(removedDeps, []);
      assert.deepEqual(
        addedDeps,
        E5_54_ADDED_DEP_PASSES.has(p3.id) ? ['P04_PobProbe_Amortized'] : [],
      );
      continue;
    }

    assert.deepEqual(p4, p3, `non-delta pass ${p3.id} changed unexpectedly`);
  }
});

test('all 16 texture units and WebGL2 hardware caps match 1:1 with zero regressions', () => {
  assert.equal(MAX_TEXTURE_UNITS_V3, 16);
  assert.equal(MAX_TEXTURE_UNITS_V4, 16);
  assert.equal(MAX_UBO_BINDINGS_V3, 24);
  assert.equal(MAX_UBO_BINDINGS_V4, 24);

  assert.equal(TEXTURE_UNITS_V3.length, 16);
  assert.equal(TEXTURE_UNITS_V4.length, 16);
  assert.deepEqual(TEXTURE_UNITS_V4, TEXTURE_UNITS_V3);
  assert.deepEqual(TEXTURE_UNIT_V4_BY_RESOURCE, TEXTURE_UNIT_V3_BY_RESOURCE);

  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS_V4, STAGE_DISJOINT_UBO_SLOTS_V3);
  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS_V4, [20, 21, 22, 23]);
  assert.equal(HARDWARE_LIMITS_V3.es3LayoutBindingQualifiersAllowed, false);
  assert.equal(HARDWARE_LIMITS_V4.es3LayoutBindingQualifiersAllowed, false);
  assert.deepEqual(
    HARDWARE_LIMITS_V4.uboDedicatedSlotsV2,
    HARDWARE_LIMITS_V3.uboDedicatedSlotsV2,
  );
});

test('UBO slot 19 (IblShBlock, 256 B) transitions cleanly from reserved (7,760 + 256 B) to active (8,016 + 0 B)', () => {
  assert.equal(UBO_BINDINGS_V3.length, 36);
  assert.equal(UBO_BINDINGS_V4.length, 36);

  assert.deepEqual(DEDICATED_UBO_SLOTS_V3, DEDICATED_UBO_SLOTS_V2);
  assert.deepEqual(RESERVED_UBO_SLOTS_V3, [E5_54_UBO_SLOT]);
  assert.deepEqual(DEDICATED_UBO_SLOTS_V4, [E5_54_UBO_SLOT]);
  assert.deepEqual(DEDICATED_UBO_SLOTS_V4_ALL, [...DEDICATED_UBO_SLOTS_V2, E5_54_UBO_SLOT]);
  assert.deepEqual(RESERVED_UBO_SLOTS_V4, []);

  const v3ActiveBytes = sumUboBytes(UBO_BINDINGS_V3, (u) => u.status === 'active');
  const v3ReservedBytes = sumUboBytes(UBO_BINDINGS_V3, (u) => u.status !== 'active');
  const v4ActiveBytes = sumUboBytes(UBO_BINDINGS_V4, (u) => u.status === 'active');
  const v4ReservedBytes = sumUboBytes(UBO_BINDINGS_V4, (u) => u.status !== 'active');

  assert.equal(v3ActiveBytes, 7_760);
  assert.equal(v3ReservedBytes, 256);
  assert.equal(HARDWARE_LIMITS_V3.uniqueActiveUboBlocks, 35);
  assert.equal(HARDWARE_LIMITS_V3.uniqueActiveUboBytes, 7_760);
  assert.equal(HARDWARE_LIMITS_V3.reservedUboBytes, 256);

  assert.equal(v4ActiveBytes, 8_016);
  assert.equal(v4ReservedBytes, 0);
  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBlocks, 36);
  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBytes, 8_016);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBlocks, 0);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBytes, 0);

  // Conservation of total UBO footprint across activation.
  assert.equal(v4ActiveBytes - v3ActiveBytes, E5_54_UBO_BYTES);
  assert.equal(v3ReservedBytes - v4ReservedBytes, E5_54_UBO_BYTES);
  assert.equal(v4ActiveBytes + v4ReservedBytes, v3ActiveBytes + v3ReservedBytes);

  for (let i = 0; i < 36; i++) {
    const u3 = UBO_BINDINGS_V3[i];
    const u4 = UBO_BINDINGS_V4[i];
    if (u3.binding === E5_54_UBO_SLOT || u4.binding === E5_54_UBO_SLOT) continue;
    assert.deepEqual(u4, u3, `non-slot-19 UBO entry ${u3.blockName} changed unexpectedly`);
  }

  const slot19V3 = UBO_BINDING_V3_BY_NAME[E5_54_UBO_BLOCK];
  const slot19V4 = UBO_BINDING_V4_BY_NAME[E5_54_UBO_BLOCK];
  assert.equal(slot19V3.binding, E5_54_UBO_SLOT);
  assert.equal(slot19V4.binding, E5_54_UBO_SLOT);
  assert.equal(slot19V3.ownerModule, E5_54_MODULE_ID);
  assert.equal(slot19V4.ownerModule, E5_54_MODULE_ID);
  assert.equal(slot19V3.layout, 'std140');
  assert.equal(slot19V4.layout, 'std140');
  assert.equal(slot19V3.sizeBytes, E5_54_UBO_BYTES);
  assert.equal(slot19V4.sizeBytes, E5_54_UBO_BYTES);
  assert.equal(slot19V3.vec4Slots, 16);
  assert.equal(slot19V4.vec4Slots, 16);
  assert.deepEqual(slot19V3.passes, E5_54_CONSUMER_PASSES);
  assert.deepEqual(slot19V4.passes, E5_54_CONSUMER_PASSES);

  assert.equal(slot19V3.origin, 'E5-54_reserved');
  assert.equal(slot19V3.status, 'reserved_in_progress');
  assert.equal(slot19V3.aliasingMode, 'dedicated_reserved');
  assert.equal(slot19V3.declarationStatus, 'declared_std140_in_glsl_pending_verifier');

  assert.equal(slot19V4.origin, 'E5-54_v4');
  assert.equal(slot19V4.status, 'active');
  assert.equal(slot19V4.aliasingMode, 'dedicated');
  assert.equal(slot19V4.declarationStatus, 'declared_std140_in_glsl');

  const res3 = validateGraphV3();
  const res4 = validateGraphV4();
  assert.deepEqual(res3.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 35,
    reservedUboBlocks: 1,
    vramPresetCount: 3,
  });
  assert.deepEqual(res4.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 36,
    reservedUboBlocks: 0,
    vramPresetCount: 3,
  });
});

test('P06_Clouds_NightSky unit 0 alias warning disappears (1 -> 0 warnings, 0 -> 0 errors)', () => {
  const res3 = validateGraphV3();
  const res4 = validateGraphV4();

  assert.equal(res3.ok, true);
  assert.equal(res3.errors.length, 0);
  assert.equal(res3.warnings.length, 1);
  assert.equal(res3.warnings[0].code, 'resource-alias');
  assert.equal(res3.warnings[0].passId, 'P06_Clouds_NightSky');
  assert.equal(res3.warnings[0].unit, 0);
  assert.equal(res3.warnings[0].resource, 'mat_slot_0_or_atmos_sky');
  assert.equal(res3.warnings[0].canonicalResource, 'mat_slot_0');

  assert.equal(res4.ok, true);
  assert.equal(res4.errors.length, 0);
  assert.equal(res4.warnings.length, 0);

  assert.deepEqual(RENDER_GRAPH_V3_PASS_BY_ID.P06_Clouds_NightSky.inputs, {
    0: 'mat_slot_0_or_atmos_sky',
  });
  assert.deepEqual(RENDER_GRAPH_V4_PASS_BY_ID.P06_Clouds_NightSky.inputs, {
    0: 'mat_slot_0',
  });

  // Module graduation and verification total monotonicity.
  assert.deepEqual(MODULE_IDS_V4, [...MODULE_IDS_V3, E5_54_MODULE_ID]);
  assert.equal(RESERVED_IN_PROGRESS_MODULES_V3.length, 1);
  assert.equal(RESERVED_IN_PROGRESS_MODULES_V3[0].moduleId, E5_54_MODULE_ID);
  assert.equal(RESERVED_IN_PROGRESS_MODULES_V3[0].reservedUboSlot, E5_54_UBO_SLOT);
  assert.deepEqual(RESERVED_IN_PROGRESS_MODULES_V4, []);

  assert.equal(VERIFICATION_TOTALS_V4.totalCompletedModules - VERIFICATION_TOTALS_V3.totalCompletedModules, 1);
  assert.equal(VERIFICATION_TOTALS_V4.v4AddedModuleCount, 1);
  assert.equal(VERIFICATION_TOTALS_V4.totalDagPasses, VERIFICATION_TOTALS_V3.totalDagPasses);
  assert.equal(VERIFICATION_TOTALS_V4.totalFilesHashed - VERIFICATION_TOTALS_V3.totalFilesHashed, 5);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangCompiles - VERIFICATION_TOTALS_V3.totalGlslangCompiles, 4);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangLinks - VERIFICATION_TOTALS_V3.totalGlslangLinks, 2);
  assert.equal(VERIFICATION_TOTALS_V4.totalGlslangChecks - VERIFICATION_TOTALS_V3.totalGlslangChecks, 6);
  assert.equal(
    VERIFICATION_TOTALS_V4.totalGlslangCompiles + VERIFICATION_TOTALS_V4.totalGlslangLinks,
    VERIFICATION_TOTALS_V4.totalGlslangChecks,
  );
  assert.equal(VERIFICATION_TOTALS_V3.nonCommentLayoutBindingViolations, 0);
  assert.equal(VERIFICATION_TOTALS_V4.nonCommentLayoutBindingViolations, 0);
});

test('VRAM delta per preset matches exact E5-54 IBL asset bytes (+4,458,736 B, 29 -> 32 targets)', () => {
  const cube256Bytes = cubemapMipChainBytes(256, 9, 8);
  const cube128Bytes = cubemapMipChainBytes(128, 8, 8);
  const brdfLut256Bytes = 256 * 256 * 4;
  const shL2ProbesBytes = 16 * 9 * 16;

  assert.equal(cube256Bytes, 4_194_288);
  assert.equal(cube128Bytes, 1_048_560);
  assert.equal(brdfLut256Bytes, 262_144);
  assert.equal(shL2ProbesBytes, 2_304);
  assert.equal(cube256Bytes + brdfLut256Bytes + shL2ProbesBytes, EXPECTED_IBL_DELTA_BYTES);

  assert.equal(VRAM_RESERVED_E5_54_V3.globalIblSkyCube256Rgba16fBytes, cube256Bytes);
  assert.equal(VRAM_RESERVED_E5_54_V3.globalIblSkyCube128Rgba16fBytes, cube128Bytes);
  assert.equal(VRAM_RESERVED_E5_54_V3.optionalBrdfLut256Rg16fBytes, brdfLut256Bytes);
  assert.equal(VRAM_RESERVED_E5_54_V3.shL216ProbesBytes, shL2ProbesBytes);

  const fullTier = VRAM_IBL_TIER_NOTES_E5_54_V4.fullTier6To16Gib;
  assert.equal(fullTier.globalIblSkyCube256Rgba16fBytes, cube256Bytes);
  assert.equal(fullTier.optionalBrdfLut256Rg16fBytes, brdfLut256Bytes);
  assert.equal(fullTier.shL216ProbesBytes, shL2ProbesBytes);
  assert.equal(fullTier.incrementalTotalBytes, EXPECTED_IBL_DELTA_BYTES);

  const lowTier = VRAM_IBL_TIER_NOTES_E5_54_V4.lowVramTier2To4Gib;
  assert.equal(lowTier.globalIblSkyCube128Rgba16fBytes, cube128Bytes);
  assert.equal(lowTier.analyticalDfgLutBytes, 0);
  assert.equal(lowTier.shL216ProbesBytes, shL2ProbesBytes);
  assert.equal(lowTier.incrementalTotalBytes, cube128Bytes + shL2ProbesBytes);

  assert.deepEqual(Object.keys(VRAM_BUDGETS_V3), PRESETS);
  assert.deepEqual(Object.keys(VRAM_BUDGETS_V4), PRESETS);
  assert.deepEqual(getVramBudgetV3('4K'), VRAM_BUDGETS_V3['4k']);
  assert.deepEqual(getVramBudgetV4('4K'), VRAM_BUDGETS_V4['4k']);

  for (const preset of PRESETS) {
    const b3 = getVramBudgetV3(preset);
    const b4 = getVramBudgetV4(preset);
    assert.ok(b3 && b4, `missing preset ${preset}`);

    // All shared v3 budget fields remain strictly invariant.
    for (const [key, value] of Object.entries(b3)) {
      if (key === 'targets') continue;
      assert.equal(b4[key], value, `${preset}.${key} regressed`);
    }

    assert.equal(b3.targets.length, 29, `${preset} v3 target count`);
    assert.equal(b4.targets.length, 32, `${preset} v4 target count`);

    // All 29 v3 targets preserved with identical geometry/tier/format/bytes/origin.
    // (v4 renames `resolution` -> `dims` on optional_v3/optional_v3_asset entries.)
    for (let i = 0; i < b3.targets.length; i++) {
      const t3 = b3.targets[i];
      const t4 = b4.targets[i];
      assert.equal(t4.name, t3.name, `${preset} target[${i}] name`);
      assert.equal(t4.tier, t3.tier, `${preset} target[${i}] tier`);
      assert.equal(t4.format, t3.format, `${preset} target[${i}] format`);
      assert.equal(t4.bytes, t3.bytes, `${preset} target[${i}] bytes`);
      assert.equal(t4.origin, t3.origin, `${preset} target[${i}] origin`);
      assert.equal(t4.resolution ?? t4.dims, t3.resolution, `${preset} target[${i}] dimensions`);
    }

    const addedTargets = b4.targets.slice(b3.targets.length);
    assert.equal(addedTargets.length, 3);
    assert.deepEqual(
      addedTargets.map((t) => ({ name: t.name, bytes: t.bytes })),
      EXPECTED_IBL_TARGETS,
    );
    for (const target of addedTargets) {
      assert.equal(target.tier, 'optional_v4_ibl_asset');
      assert.equal(target.origin, 'E5-54');
    }

    const addedSum = addedTargets.reduce((sum, t) => sum + t.bytes, 0);
    assert.equal(addedSum, EXPECTED_IBL_DELTA_BYTES);
    assert.equal(b4.optionalV4IblBytes, EXPECTED_IBL_DELTA_BYTES);
    assert.equal(b4.totalFullV4Bytes - b3.totalFullV3Bytes, EXPECTED_IBL_DELTA_BYTES);
    assert.equal(
      b4.totalFullV4Mib,
      Number((b4.totalFullV4Bytes / (1024 * 1024)).toFixed(2)),
      `${preset} totalFullV4Mib`,
    );
  }
});
