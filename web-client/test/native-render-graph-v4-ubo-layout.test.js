import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEDICATED_UBO_SLOTS,
  DEDICATED_UBO_SLOTS_V2,
  DEDICATED_UBO_SLOTS_V4,
  HARDWARE_LIMITS_V4,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  RESERVED_UBO_SLOTS,
  STAGE_DISJOINT_UBO_SLOTS,
  TEXTURE_UNITS_V4,
  TEXTURE_UNIT_V4_BY_RESOURCE,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  UBO_BINDING_V4_BY_NAME,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

const WEBGL2_MIN_MAX_UNIFORM_BLOCK_SIZE = 16384;
const STD140_ALIGNMENT_BYTES = 16;

const EXPECTED_UBO_LAYOUT_V4 = Object.freeze([
  Object.freeze({ binding: 0, blockName: 'CsmParams', ownerModule: 'engine_14_csm_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 512, vec4Slots: 32, passes: null }),
  Object.freeze({ binding: 1, blockName: 'TerrainBlendParams', ownerModule: 'engine_09_terrain_blend_glsl', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 144, vec4Slots: 9, passes: null }),
  Object.freeze({ binding: 2, blockName: 'MaterialHdParams', ownerModule: 'engine_10_material_psh_glsl', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'reserved_std140_library_host', sizeBytes: 128, vec4Slots: 8, passes: null }),
  Object.freeze({ binding: 3, blockName: 'RiverParams', ownerModule: 'engine_08_river_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 960, vec4Slots: 60, passes: null }),
  Object.freeze({ binding: 4, blockName: 'GtaoRawParams', ownerModule: 'engine_17_gtao_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 336, vec4Slots: 21, passes: null }),
  Object.freeze({ binding: 5, blockName: 'GtaoPostParams', ownerModule: 'engine_17_gtao_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 80, vec4Slots: 5, passes: null }),
  Object.freeze({ binding: 6, blockName: 'PostHdrBloomAeParams', ownerModule: 'engine_15_hdr_cas_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 128, vec4Slots: 8, passes: null }),
  Object.freeze({ binding: 7, blockName: 'PostTonemapCasParams', ownerModule: 'engine_15_hdr_cas_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 112, vec4Slots: 7, passes: null }),
  Object.freeze({ binding: 8, blockName: 'LightBlock', ownerModule: 'engine_22_lights_bloom_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 544, vec4Slots: 34, passes: null }),
  Object.freeze({ binding: 9, blockName: 'WeatherBlock', ownerModule: 'engine_24_weather_wetness_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 160, vec4Slots: 10, passes: null }),
  Object.freeze({ binding: 10, blockName: 'AtmosphereSkyBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 240, vec4Slots: 15, passes: null }),
  Object.freeze({ binding: 11, blockName: 'AtmosphereFogBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 208, vec4Slots: 13, passes: null }),
  Object.freeze({ binding: 12, blockName: 'AtmosphereGodRayBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 96, vec4Slots: 6, passes: null }),
  Object.freeze({ binding: 13, blockName: 'ReflectionProbeBlock', ownerModule: 'engine_19_reflections_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 64, vec4Slots: 4, passes: null }),
  Object.freeze({ binding: 14, blockName: 'ReflectionSsrBlock', ownerModule: 'engine_19_reflections_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 64, vec4Slots: 4, passes: null }),
  Object.freeze({ binding: 15, blockName: 'ReflectionPlanarBlock', ownerModule: 'engine_19_reflections_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 160, vec4Slots: 10, passes: null }),
  Object.freeze({ binding: 16, blockName: 'ReflectionCameraBlock', ownerModule: 'engine_19_reflections_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 208, vec4Slots: 13, passes: null }),
  Object.freeze({ binding: 17, blockName: 'WaterGerstnerParams', ownerModule: 'engine_28_water_gerstner_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 576, vec4Slots: 36, passes: null }),
  Object.freeze({ binding: 18, blockName: 'BloomKawaseParams', ownerModule: 'engine_22_lights_bloom_webgl2', origin: 'E5-41_v2', aliasingMode: 'dedicated', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 64, vec4Slots: 4, passes: null }),
  Object.freeze({ binding: 19, blockName: 'IblShBlock', ownerModule: 'engine_54_ibl_sh_webgl2', origin: 'E5-54_v4', aliasingMode: 'dedicated', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 256, vec4Slots: 16, passes: Object.freeze(['P07_Opaque_World', 'P08_Character_Hero_PBR', 'P11_Opacity_Alpha', 'P17_GTAO']) }),
  Object.freeze({ binding: 20, blockName: 'CloudShadowMaskBlock', ownerModule: 'engine_50_clouds_nightsky_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 48, vec4Slots: 3, passes: Object.freeze(['P02_CloudShadowMask']) }),
  Object.freeze({ binding: 20, blockName: 'CloudSlabBlock', ownerModule: 'engine_50_clouds_nightsky_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 272, vec4Slots: 17, passes: Object.freeze(['P06_Clouds_NightSky']) }),
  Object.freeze({ binding: 21, blockName: 'NightSkyBlock', ownerModule: 'engine_50_clouds_nightsky_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 272, vec4Slots: 17, passes: Object.freeze(['P06_Clouds_NightSky']) }),
  Object.freeze({ binding: 20, blockName: 'CharacterPbrParams', ownerModule: 'engine_25_character_pbr_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 128, vec4Slots: 8, passes: Object.freeze(['P08_Character_Hero_PBR']) }),
  Object.freeze({ binding: 20, blockName: 'PomTriplanarBlock', ownerModule: 'engine_43_pom_triplanar_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 288, vec4Slots: 18, passes: Object.freeze(['P09_POM_Triplanar_Detail']) }),
  Object.freeze({ binding: 20, blockName: 'FoliageFrameBlock', ownerModule: 'engine_42_impostors_grass_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 160, vec4Slots: 10, passes: Object.freeze(['P10_Foliage_Impostors_Grass']) }),
  Object.freeze({ binding: 21, blockName: 'ImpostorBlock', ownerModule: 'engine_42_impostors_grass_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 80, vec4Slots: 5, passes: Object.freeze(['P10_Foliage_Impostors_Grass']) }),
  Object.freeze({ binding: 22, blockName: 'GrassBlock', ownerModule: 'engine_42_impostors_grass_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 400, vec4Slots: 25, passes: Object.freeze(['P10_Foliage_Impostors_Grass']) }),
  Object.freeze({ binding: 23, blockName: 'CanopyBlock', ownerModule: 'engine_42_impostors_grass_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 48, vec4Slots: 3, passes: Object.freeze(['P10_Foliage_Impostors_Grass']) }),
  Object.freeze({ binding: 20, blockName: 'VfxFrameBlock', ownerModule: 'engine_36_vfx_decals_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 192, vec4Slots: 12, passes: Object.freeze(['P14_VFX_Particles_Decals']) }),
  Object.freeze({ binding: 21, blockName: 'VfxParticleBlock', ownerModule: 'engine_36_vfx_decals_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 64, vec4Slots: 4, passes: Object.freeze(['P14_VFX_Particles_Decals']) }),
  Object.freeze({ binding: 22, blockName: 'VfxDecalBlock', ownerModule: 'engine_36_vfx_decals_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 192, vec4Slots: 12, passes: Object.freeze(['P14_VFX_Particles_Decals']) }),
  Object.freeze({ binding: 20, blockName: 'VolFogBlock', ownerModule: 'engine_31_volumetric_fog_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 368, vec4Slots: 23, passes: Object.freeze(['P19_AerialFog_VolFog']) }),
  Object.freeze({ binding: 21, blockName: 'CrepuscularGodRayBlock', ownerModule: 'engine_31_volumetric_fog_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'declared_std140_in_glsl', sizeBytes: 112, vec4Slots: 7, passes: Object.freeze(['P20_GodRays']) }),
  Object.freeze({ binding: 20, blockName: 'AaTemporalParams', ownerModule: 'engine_35_aa_upscale_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 144, vec4Slots: 9, passes: Object.freeze(['P21_AA_Temporal_FXAA']) }),
  Object.freeze({ binding: 20, blockName: 'CinePostParams', ownerModule: 'engine_37_cine_dof_webgl2', origin: 'E5-59_v3', aliasingMode: 'stage_disjoint', declarationStatus: 'recommended_std140_for_loose_uniforms', sizeBytes: 208, vec4Slots: 13, passes: Object.freeze(['P22_Cine_DoF_MotionBlur_Flare']) }),
]);

const EXPECTED_TEXTURE_UNITS_V4 = Object.freeze([
  Object.freeze({ unit: 0, scope: 'pass_local', canonicalResource: 'mat_slot_0', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 1, scope: 'pass_local', canonicalResource: 'mat_slot_1', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 2, scope: 'pass_local', canonicalResource: 'mat_slot_2_or_ae_ev', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 3, scope: 'pass_local', canonicalResource: 'mat_slot_3_or_godray_mask', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 4, scope: 'pass_local', canonicalResource: 'mat_slot_4_or_planar_mirror', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 5, scope: 'pass_local', canonicalResource: 'mat_slot_5_or_velocity', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 6, scope: 'pass_local', canonicalResource: 'mat_slot_6_or_blue_noise', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 7, scope: 'pass_local', canonicalResource: 'mat_slot_7_or_flare', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 8, scope: 'global_bus', canonicalResource: 'scene_color_or_macro_noise', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 9, scope: 'global_bus', canonicalResource: 'scene_depth_or_hiz', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 10, scope: 'global_bus', canonicalResource: 'env_cube', samplerTypes: Object.freeze(['samplerCube']) }),
  Object.freeze({ unit: 11, scope: 'global_bus', canonicalResource: 'csm_atlas', samplerTypes: Object.freeze(['sampler2D', 'sampler2DShadow']) }),
  Object.freeze({ unit: 12, scope: 'global_bus', canonicalResource: 'csm_cloud_mask', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 13, scope: 'global_bus', canonicalResource: 'gtao_scene_normal', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 14, scope: 'global_bus', canonicalResource: 'gtao_ao_buffer', samplerTypes: Object.freeze(['sampler2D']) }),
  Object.freeze({ unit: 15, scope: 'global_bus', canonicalResource: 'hdr_bloom_buffer', samplerTypes: Object.freeze(['sampler2D']) }),
]);

const EXPECTED_IBL_SH_PASSES = Object.freeze([
  'P07_Opaque_World',
  'P08_Character_Hero_PBR',
  'P11_Opacity_Alpha',
  'P17_GTAO',
]);

const EXPECTED_STAGE_DISJOINT_SLOT_COUNTS = Object.freeze({ 20: 9, 21: 4, 22: 2, 23: 1 });
const EXPECTED_STAGE_DISJOINT_SLOT_BYTES = Object.freeze({ 20: 1808, 21: 528, 22: 592, 23: 48 });

function assertDeepFrozen(value, label, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true, `${label} must be frozen`);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertDeepFrozen(value[i], `${label}[${i}]`, seen);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    assertDeepFrozen(value[key], `${label}.${key}`, seen);
  }
}

test('all 24 active UBO slots (0..23) are contiguous with zero gaps and zero duplicates', () => {
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(HARDWARE_LIMITS_V4.uboBindingRangeUsed, [0, 23]);
  assert.deepEqual(DEDICATED_UBO_SLOTS_V2, Array.from({ length: 19 }, (_, i) => i));
  assert.deepEqual(DEDICATED_UBO_SLOTS_V4, [19]);
  assert.deepEqual(DEDICATED_UBO_SLOTS, Array.from({ length: 20 }, (_, i) => i));
  assert.deepEqual(RESERVED_UBO_SLOTS, []);
  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS, [20, 21, 22, 23]);

  const partition = [...DEDICATED_UBO_SLOTS, ...STAGE_DISJOINT_UBO_SLOTS];
  assert.equal(new Set(partition).size, 24);
  assert.deepEqual(
    partition.sort((a, b) => a - b),
    Array.from({ length: 24 }, (_, i) => i),
  );

  assert.equal(Object.getPrototypeOf(UBO_BINDINGS_V4_BY_SLOT), null);
  assert.deepEqual(
    Object.keys(UBO_BINDINGS_V4_BY_SLOT).map(Number).sort((a, b) => a - b),
    Array.from({ length: 24 }, (_, i) => i),
  );

  const seenBlockNames = new Set();
  for (let slot = 0; slot < MAX_UBO_BINDINGS; slot += 1) {
    const entries = UBO_BINDINGS_V4_BY_SLOT[slot];
    assert.ok(Array.isArray(entries) && entries.length >= 1, `UBO slot ${slot} must be active`);
    for (const entry of entries) {
      assert.equal(entry.binding, slot);
      assert.equal(entry.status, 'active');
      assert.equal(seenBlockNames.has(entry.blockName), false, `Duplicate UBO block ${entry.blockName}`);
      seenBlockNames.add(entry.blockName);
      assert.equal(UBO_BINDING_V4_BY_NAME[entry.blockName], entry);
    }

    if (slot < 20) {
      assert.equal(entries.length, 1, `Dedicated UBO slot ${slot} must contain exactly 1 block`);
      assert.equal(entries[0].aliasingMode, 'dedicated');
    } else {
      assert.equal(entries.length, EXPECTED_STAGE_DISJOINT_SLOT_COUNTS[slot]);
      const slotBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
      assert.equal(slotBytes, EXPECTED_STAGE_DISJOINT_SLOT_BYTES[slot]);
      for (const entry of entries) {
        assert.equal(entry.aliasingMode, 'stage_disjoint');
      }
    }
  }

  assert.equal(seenBlockNames.size, 36);
  assert.equal(Object.keys(UBO_BINDING_V4_BY_NAME).length, 36);

  const passCoveredSlots = new Set();
  const passCoveredBlocks = new Set();
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    assert.equal(pass.ubos.length, pass.uboBlocks.length);
    const seenInPass = new Set();
    for (let i = 0; i < pass.ubos.length; i += 1) {
      const slot = pass.ubos[i];
      const blockName = pass.uboBlocks[i];
      assert.ok(Number.isInteger(slot) && slot >= 0 && slot < MAX_UBO_BINDINGS);
      assert.equal(seenInPass.has(slot), false, `Pass ${pass.id} binds UBO slot ${slot} twice`);
      seenInPass.add(slot);
      passCoveredSlots.add(slot);
      passCoveredBlocks.add(blockName);
      assert.equal(UBO_BINDING_V4_BY_NAME[blockName]?.binding, slot);
    }
  }
  assert.equal(passCoveredSlots.size, 24);
  assert.equal(passCoveredBlocks.size, 36);
});

test('all 36 std140 UBO blocks match the exact byte layout and sum to 8016 bytes (501 vec4 slots)', () => {
  assert.equal(UBO_BINDINGS_V4.length, 36);
  assert.equal(EXPECTED_UBO_LAYOUT_V4.length, 36);

  let totalBytes = 0;
  let totalVec4Slots = 0;
  let dedicatedV2Bytes = 0;
  let dedicatedV4Bytes = 0;
  let stageDisjointBytes = 0;
  const originCounts = Object.create(null);
  const declarationCounts = Object.create(null);

  for (let i = 0; i < EXPECTED_UBO_LAYOUT_V4.length; i += 1) {
    const expected = EXPECTED_UBO_LAYOUT_V4[i];
    const actual = UBO_BINDINGS_V4[i];

    assert.equal(actual.binding, expected.binding, `UBO[${i}] binding`);
    assert.equal(actual.blockName, expected.blockName, `UBO[${i}] blockName`);
    assert.equal(actual.ownerModule, expected.ownerModule, `${expected.blockName} ownerModule`);
    assert.equal(actual.origin, expected.origin, `${expected.blockName} origin`);
    assert.equal(actual.status, 'active', `${expected.blockName} status`);
    assert.equal(actual.aliasingMode, expected.aliasingMode, `${expected.blockName} aliasingMode`);
    assert.equal(actual.declarationStatus, expected.declarationStatus, `${expected.blockName} declarationStatus`);
    assert.equal(actual.layout, 'std140', `${expected.blockName} layout`);
    assert.equal(actual.sizeBytes, expected.sizeBytes, `${expected.blockName} sizeBytes`);
    assert.equal(actual.vec4Slots, expected.vec4Slots, `${expected.blockName} vec4Slots`);
    assert.deepEqual(actual.passes, expected.passes, `${expected.blockName} passes`);

    assert.equal(Number.isInteger(actual.sizeBytes) && actual.sizeBytes > 0, true);
    assert.equal(actual.sizeBytes % STD140_ALIGNMENT_BYTES, 0, `${actual.blockName} must be 16-byte aligned`);
    assert.equal(actual.vec4Slots * STD140_ALIGNMENT_BYTES, actual.sizeBytes);
    assert.ok(actual.sizeBytes <= WEBGL2_MIN_MAX_UNIFORM_BLOCK_SIZE);

    totalBytes += actual.sizeBytes;
    totalVec4Slots += actual.vec4Slots;
    originCounts[actual.origin] = (originCounts[actual.origin] ?? 0) + 1;
    declarationCounts[actual.declarationStatus] = (declarationCounts[actual.declarationStatus] ?? 0) + 1;

    if (actual.origin === 'E5-41_v2') dedicatedV2Bytes += actual.sizeBytes;
    else if (actual.origin === 'E5-54_v4') dedicatedV4Bytes += actual.sizeBytes;
    else if (actual.origin === 'E5-59_v3') stageDisjointBytes += actual.sizeBytes;
  }

  assert.equal(dedicatedV2Bytes, 4784);
  assert.equal(dedicatedV4Bytes, 256);
  assert.equal(dedicatedV2Bytes + dedicatedV4Bytes, 5040);
  assert.equal(stageDisjointBytes, 2976);
  assert.equal(totalBytes, 8016);
  assert.equal(totalVec4Slots, 501);
  assert.equal(totalVec4Slots * STD140_ALIGNMENT_BYTES, totalBytes);

  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBlocks, 36);
  assert.equal(HARDWARE_LIMITS_V4.uniqueActiveUboBytes, 8016);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBlocks, 0);
  assert.equal(HARDWARE_LIMITS_V4.reservedUboBytes, 0);
  assert.equal(HARDWARE_LIMITS_V4.es3LayoutBindingQualifiersAllowed, false);

  assert.deepEqual({ ...originCounts }, {
    'E5-41_v2': 19,
    'E5-54_v4': 1,
    'E5-59_v3': 16,
  });
  assert.deepEqual({ ...declarationCounts }, {
    declared_std140_in_glsl: 24,
    recommended_std140_for_loose_uniforms: 11,
    reserved_std140_library_host: 1,
  });
});

test('slot 19 IblShBlock is dedicated, active, 256 B std140, and bound to exact consumer passes', () => {
  const slot19Entries = UBO_BINDINGS_V4_BY_SLOT[19];
  assert.equal(slot19Entries.length, 1);

  const iblSh = slot19Entries[0];
  assert.equal(UBO_BINDING_V4_BY_NAME.IblShBlock, iblSh);
  assert.deepEqual(iblSh, {
    binding: 19,
    blockName: 'IblShBlock',
    ownerModule: 'engine_54_ibl_sh_webgl2',
    origin: 'E5-54_v4',
    status: 'active',
    aliasingMode: 'dedicated',
    declarationStatus: 'declared_std140_in_glsl',
    layout: 'std140',
    sizeBytes: 256,
    vec4Slots: 16,
    passes: EXPECTED_IBL_SH_PASSES,
  });

  const passesUsingSlot19 = RENDER_GRAPH_V4_PASSES
    .filter((pass) => pass.ubos.includes(19) || pass.uboBlocks.includes('IblShBlock'))
    .map((pass) => pass.id);
  assert.deepEqual(passesUsingSlot19, EXPECTED_IBL_SH_PASSES);

  for (const passId of EXPECTED_IBL_SH_PASSES) {
    const pass = RENDER_GRAPH_V4_PASS_BY_ID[passId];
    const slotIdx = pass.ubos.indexOf(19);
    assert.ok(slotIdx >= 0, `${passId} must bind UBO slot 19`);
    assert.equal(pass.uboBlocks[slotIdx], 'IblShBlock');
    assert.ok(pass.modules.includes('engine_54_ibl_sh_webgl2'));
    assert.equal(pass.inputs['10'], 'env_cube');
  }

  const strictCheck = validateGraphV4(RENDER_GRAPH_V4, { strictReservedUbos: true });
  assert.equal(strictCheck.ok, true);
  assert.deepEqual(strictCheck.errors, []);
  assert.deepEqual(strictCheck.warnings, []);
});

test('stage-disjoint UBO slots 20..23 have strictly non-overlapping pass ownership', () => {
  for (const slot of STAGE_DISJOINT_UBO_SLOTS) {
    const entries = UBO_BINDINGS_V4_BY_SLOT[slot];
    const passOwner = new Map();

    for (const entry of entries) {
      assert.equal(entry.aliasingMode, 'stage_disjoint');
      assert.ok(Array.isArray(entry.passes) && entry.passes.length > 0, `${entry.blockName} must list passes`);

      const seenInBlock = new Set();
      for (const passId of entry.passes) {
        assert.equal(seenInBlock.has(passId), false, `${entry.blockName} duplicates pass ${passId}`);
        seenInBlock.add(passId);
        assert.equal(
          passOwner.has(passId),
          false,
          `Slot ${slot} conflict on ${passId}: ${passOwner.get(passId)} vs ${entry.blockName}`,
        );
        passOwner.set(passId, entry.blockName);

        const pass = RENDER_GRAPH_V4_PASS_BY_ID[passId];
        assert.ok(pass, `${entry.blockName} references unknown pass ${passId}`);
        const idx = pass.ubos.indexOf(slot);
        assert.ok(idx >= 0, `Pass ${passId} missing UBO slot ${slot} for ${entry.blockName}`);
        assert.equal(pass.uboBlocks[idx], entry.blockName);
      }
    }

    for (const pass of RENDER_GRAPH_V4_PASSES) {
      const idx = pass.ubos.indexOf(slot);
      if (idx === -1) continue;
      assert.equal(
        passOwner.get(pass.id),
        pass.uboBlocks[idx],
        `Pass ${pass.id} binds slot ${slot} (${pass.uboBlocks[idx]}) without stage-disjoint ownership`,
      );
    }
  }
});

test('all 16 texture units (0..15) match canonical resources with zero alias warnings', () => {
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.deepEqual(HARDWARE_LIMITS_V4.textureUnitRange, [0, 15]);
  assert.equal(TEXTURE_UNITS_V4.length, 16);
  assert.equal(Object.keys(TEXTURE_UNIT_V4_BY_RESOURCE).length, 16);

  const seenResources = new Set();
  for (let unit = 0; unit < MAX_TEXTURE_UNITS; unit += 1) {
    const expected = EXPECTED_TEXTURE_UNITS_V4[unit];
    const actual = TEXTURE_UNITS_V4[unit];
    assert.equal(actual.unit, expected.unit);
    assert.equal(actual.scope, expected.scope);
    assert.equal(actual.canonicalResource, expected.canonicalResource);
    assert.deepEqual(actual.samplerTypes, expected.samplerTypes);
    assert.equal(seenResources.has(actual.canonicalResource), false);
    seenResources.add(actual.canonicalResource);
    assert.equal(TEXTURE_UNIT_V4_BY_RESOURCE[actual.canonicalResource], unit);
  }

  const usedUnits = new Set();
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    for (const [key, resource] of Object.entries(pass.inputs)) {
      const unit = Number(key);
      assert.ok(Number.isInteger(unit) && unit >= 0 && unit < MAX_TEXTURE_UNITS);
      assert.equal(
        resource,
        TEXTURE_UNITS_V4[unit].canonicalResource,
        `Pass ${pass.id} unit ${unit} aliases "${resource}" instead of "${TEXTURE_UNITS_V4[unit].canonicalResource}"`,
      );
      usedUnits.add(unit);
    }
  }
  assert.equal(usedUnits.size, 16);

  const res = validateGraphV4();
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.deepEqual(res.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 36,
    reservedUboBlocks: 0,
    vramPresetCount: 3,
  });
});

test('exported UBO, texture, slot, and graph tables satisfy the deep immutability contract', () => {
  assertDeepFrozen(HARDWARE_LIMITS_V4, 'HARDWARE_LIMITS_V4');
  assertDeepFrozen(DEDICATED_UBO_SLOTS_V2, 'DEDICATED_UBO_SLOTS_V2');
  assertDeepFrozen(DEDICATED_UBO_SLOTS_V4, 'DEDICATED_UBO_SLOTS_V4');
  assertDeepFrozen(DEDICATED_UBO_SLOTS, 'DEDICATED_UBO_SLOTS');
  assertDeepFrozen(RESERVED_UBO_SLOTS, 'RESERVED_UBO_SLOTS');
  assertDeepFrozen(STAGE_DISJOINT_UBO_SLOTS, 'STAGE_DISJOINT_UBO_SLOTS');
  assertDeepFrozen(TEXTURE_UNITS_V4, 'TEXTURE_UNITS_V4');
  assertDeepFrozen(TEXTURE_UNIT_V4_BY_RESOURCE, 'TEXTURE_UNIT_V4_BY_RESOURCE');
  assertDeepFrozen(UBO_BINDINGS_V4, 'UBO_BINDINGS_V4');
  assertDeepFrozen(UBO_BINDINGS_V4_BY_SLOT, 'UBO_BINDINGS_V4_BY_SLOT');
  assertDeepFrozen(UBO_BINDING_V4_BY_NAME, 'UBO_BINDING_V4_BY_NAME');
  assertDeepFrozen(RENDER_GRAPH_V4_PASSES, 'RENDER_GRAPH_V4_PASSES');
  assertDeepFrozen(RENDER_GRAPH_V4_PASS_BY_ID, 'RENDER_GRAPH_V4_PASS_BY_ID');
  assertDeepFrozen(RENDER_GRAPH_V4, 'RENDER_GRAPH_V4');

  assert.throws(() => { UBO_BINDINGS_V4.push({}); }, TypeError);
  assert.throws(() => { UBO_BINDINGS_V4[19].sizeBytes = 512; }, TypeError);
  assert.throws(() => { UBO_BINDINGS_V4[19].passes.push('P01_CSM_ShadowAtlas'); }, TypeError);
  assert.throws(() => { UBO_BINDINGS_V4_BY_SLOT[19].push({}); }, TypeError);
  assert.throws(() => { TEXTURE_UNITS_V4[10].samplerTypes.push('sampler2D'); }, TypeError);
});

test('validateGraphV4() rejects synthetic std140, size, duplicate, and aliasing regressions', () => {
  const basePass = RENDER_GRAPH_V4_PASSES[0];
  const mutated = validateGraphV4({
    ...RENDER_GRAPH_V4,
    passes: [basePass],
    uboBindings: [
      { ...UBO_BINDINGS_V4[0], sizeBytes: 510, vec4Slots: 32 },
      { ...UBO_BINDINGS_V4[1], layout: 'shared' },
      { ...UBO_BINDINGS_V4[2], sizeBytes: 128, vec4Slots: 9 },
      { ...UBO_BINDINGS_V4[0] },
      { ...UBO_BINDINGS_V4[3], binding: 0 },
      { ...UBO_BINDINGS_V4[4], binding: 20, aliasingMode: 'dedicated' },
      { ...UBO_BINDINGS_V4[20] },
    ],
  }, { validateVram: false });

  assert.equal(mutated.ok, false);
  const codes = new Set(mutated.errors.map((e) => e.code));
  assert.ok(codes.has('ubo-invalid-size'));
  assert.ok(codes.has('ubo-invalid-layout'));
  assert.ok(codes.has('ubo-size-mismatch'));
  assert.ok(codes.has('ubo-duplicate-block'));
  assert.ok(codes.has('ubo-dedicated-collision'));
  assert.ok(codes.has('ubo-slot-aliasing-conflict'));
});
