// Zero-dependency, browser-safe WebGL2 Render Graph v4 registry and DAG validator.
// Intended to live at public/native/render-graph-v4.mjs and be served at /native/native-render-graph-v4.mjs.
// Source of truth: wave5/engine_91_render_graph_v4/render_graph_v4.json (schema 4.0.0, worker E5-91).
// Source SHA-256: 015d4cf5da5fb1ea545f3abc67ff9bda282cafa2f05b74afdc77dcc86cfb0e7a
// Safe to import in browsers and Node tests without DOM, WebGL, or Node built-in APIs.

const freeze = Object.freeze;

export const RENDER_GRAPH_V4_SCHEMA_VERSION = "4.0.0";
export const RENDER_GRAPH_V4_WORKER = "E5-91";
export const RENDER_GRAPH_V4_SUPERSEDES = "engine_59_shader_pack_v3/render_graph_v3.json (v3.0.0, 19 modules)";
export const RENDER_GRAPH_V4_TARGET_API = "WebGL2 / GLSL ES 3.00";
export const RENDER_GRAPH_V4_SOURCE_SHA256 = "015d4cf5da5fb1ea545f3abc67ff9bda282cafa2f05b74afdc77dcc86cfb0e7a";

export const MAX_TEXTURE_UNITS = 16;
export const MAX_UBO_BINDINGS = 24;
export const DEDICATED_UBO_SLOTS_V2 = freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
export const DEDICATED_UBO_SLOTS_V4 = freeze([19]);
export const DEDICATED_UBO_SLOTS = freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
export const RESERVED_UBO_SLOTS = freeze([]);
export const STAGE_DISJOINT_UBO_SLOTS = freeze([20, 21, 22, 23]);

export const HARDWARE_LIMITS_V4 = freeze({
  maxTextureImageUnitsGuaranteed: MAX_TEXTURE_UNITS,
  textureUnitRange: freeze([0, 15]),
  maxUboBindingsWebgl2Min: MAX_UBO_BINDINGS,
  uboBindingRangeUsed: freeze([0, 23]),
  uboDedicatedSlotsV2: DEDICATED_UBO_SLOTS_V2,
  uboDedicatedSlotV4E554: DEDICATED_UBO_SLOTS_V4,
  uboReservedSlotE554: RESERVED_UBO_SLOTS,
  uboStageDisjointSlotsV3: STAGE_DISJOINT_UBO_SLOTS,
  uniqueActiveUboBlocks: 36,
  uniqueActiveUboBytes: 8016,
  reservedUboBlocks: 0,
  reservedUboBytes: 0,
  es3LayoutBindingQualifiersAllowed: false,
});

export const VERIFICATION_TOTALS_V4 = freeze({
  totalCompletedModules: 20,
  v2ModuleCount: 11,
  v3AddedModuleCount: 8,
  v4AddedModuleCount: 1,
  totalFilesHashed: 83,
  totalFileBytes: 1397738,
  totalDagPasses: 23,
  totalGlslangCompiles: 191,
  totalGlslangLinks: 46,
  totalGlslangChecks: 237,
  nonCommentLayoutBindingViolations: 0,
});

export const MODULE_IDS_V4 = freeze(["engine_08_river_webgl2", "engine_09_terrain_blend_glsl", "engine_10_material_psh_glsl", "engine_14_csm_webgl2", "engine_15_hdr_cas_webgl2", "engine_17_gtao_webgl2", "engine_19_reflections_webgl2", "engine_20_atmosphere_sky_webgl2", "engine_22_lights_bloom_webgl2", "engine_24_weather_wetness_webgl2", "engine_28_water_gerstner_webgl2", "engine_25_character_pbr_webgl2", "engine_31_volumetric_fog_webgl2", "engine_35_aa_upscale_webgl2", "engine_36_vfx_decals_webgl2", "engine_37_cine_dof_webgl2", "engine_42_impostors_grass_webgl2", "engine_43_pom_triplanar_webgl2", "engine_50_clouds_nightsky_webgl2", "engine_54_ibl_sh_webgl2"]);

export const RESERVED_IN_PROGRESS_MODULES_V4 = freeze([]);

/**
 * Verified WebGL2 texture-image unit map (units 0..15) from E5-91 render_graph_v4.json.
 * Units 0..7 are pass-local D3D9 s0..s7 parity slots (2..7 time-multiplexed across disjoint stages).
 * Units 8..15 are global render-graph bus slots; unit 10 is dedicated samplerCube.
 */
export const TEXTURE_UNITS_V4 = freeze([
  freeze({ unit: 0, scope: "pass_local", canonicalResource: "mat_slot_0", samplerTypes: freeze(["sampler2D"]), notes: "Per-draw D3D9 s0 parity; mutually exclusive per draw/pass." }),
  freeze({ unit: 1, scope: "pass_local", canonicalResource: "mat_slot_1", samplerTypes: freeze(["sampler2D"]), notes: "Per-draw D3D9 s1 parity; mutually exclusive per draw/pass." }),
  freeze({ unit: 2, scope: "pass_local", canonicalResource: "mat_slot_2_or_ae_ev", samplerTypes: freeze(["sampler2D"]), notes: "Opaque map2 vs post-only 1x1 ping-pong EV (strictly disjoint stages)." }),
  freeze({ unit: 3, scope: "pass_local", canonicalResource: "mat_slot_3_or_godray_mask", samplerTypes: freeze(["sampler2D"]), notes: "Opaque map3 vs post-only half-res NGRY mask (strictly disjoint stages)." }),
  freeze({ unit: 4, scope: "pass_local", canonicalResource: "mat_slot_4_or_planar_mirror", samplerTypes: freeze(["sampler2D"]), notes: "Opaque map4/emissionMap vs Water/Reflections 512x512 planar mirror RT (disjoint stages)." }),
  freeze({ unit: 5, scope: "pass_local", canonicalResource: "mat_slot_5_or_velocity", samplerTypes: freeze(["sampler2D"]), notes: "Per-draw D3D9 s5 parity." }),
  freeze({ unit: 6, scope: "pass_local", canonicalResource: "mat_slot_6_or_blue_noise", samplerTypes: freeze(["sampler2D"]), notes: "Per-draw D3D9 s6 parity." }),
  freeze({ unit: 7, scope: "pass_local", canonicalResource: "mat_slot_7_or_flare", samplerTypes: freeze(["sampler2D"]), notes: "Per-draw D3D9 s7 parity." }),
  freeze({ unit: 8, scope: "global_bus", canonicalResource: "scene_color_or_macro_noise", samplerTypes: freeze(["sampler2D"]), notes: "Shared scene color copy / current HDR ping-pong source." }),
  freeze({ unit: 9, scope: "global_bus", canonicalResource: "scene_depth_or_hiz", samplerTypes: freeze(["sampler2D"]), notes: "Single blitted GL_DEPTH24_STENCIL8 snapshot (or ms_hiZTexture during E5-19 SSR when hiZEnabled=1)." }),
  freeze({ unit: 10, scope: "global_bus", canonicalResource: "env_cube", samplerTypes: freeze(["samplerCube"]), notes: "Dedicated samplerCube unit (outdoor riverCube OR interior .pob probe cubemap); never shares with sampler2D." }),
  freeze({ unit: 11, scope: "global_bus", canonicalResource: "csm_atlas", samplerTypes: freeze(["sampler2D", "sampler2DShadow"]), notes: "2x2 shadow atlas; compile-time mutually exclusive sampler2D vs sampler2DShadow." }),
  freeze({ unit: 12, scope: "global_bus", canonicalResource: "csm_cloud_mask", samplerTypes: freeze(["sampler2D"]), notes: "Optional CSM_USE_CLOUD_TEX mask." }),
  freeze({ unit: 13, scope: "global_bus", canonicalResource: "gtao_scene_normal", samplerTypes: freeze(["sampler2D"]), notes: "MRT1 oNormalRoughness buffer (optional GTAO_HAS_SCENE_NORMAL)." }),
  freeze({ unit: 14, scope: "global_bus", canonicalResource: "gtao_ao_buffer", samplerTypes: freeze(["sampler2D"]), notes: "RGBA8 bentNormal+AO (disjoint read/write across blur/composite)." }),
  freeze({ unit: 15, scope: "global_bus", canonicalResource: "hdr_bloom_buffer", samplerTypes: freeze(["sampler2D"]), notes: "Disjoint Dual-Kawase down tap (upsample) or ms_upMipChain[0] (tonemap)." }),
]);

export const TEXTURE_UNIT_V4_BY_RESOURCE = freeze(
  Object.fromEntries(TEXTURE_UNITS_V4.map((slot) => [slot.canonicalResource, slot.unit]))
);

/**
 * Verified WebGL2 std140 UBO binding map across all 24 guaranteed slots (0..23):
 * - 0..18: dedicated v2 slots (19 active blocks)
 * - 19: dedicated active v4 slot for E5-54 IblShBlock (256 B, std140)
 * - 20..23: stage-disjoint v3 slots (16 active blocks across non-overlapping passes)
 * Total: 36 active blocks (8016 B), 0 reserved.
 */
export const UBO_BINDINGS_V4 = freeze([
  freeze({ binding: 0, blockName: "CsmParams", ownerModule: "engine_14_csm_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 512, vec4Slots: 32, passes: null }),
  freeze({ binding: 1, blockName: "TerrainBlendParams", ownerModule: "engine_09_terrain_blend_glsl", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 144, vec4Slots: 9, passes: null }),
  freeze({ binding: 2, blockName: "MaterialHdParams", ownerModule: "engine_10_material_psh_glsl", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "reserved_std140_library_host", layout: "std140", sizeBytes: 128, vec4Slots: 8, passes: null }),
  freeze({ binding: 3, blockName: "RiverParams", ownerModule: "engine_08_river_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 960, vec4Slots: 60, passes: null }),
  freeze({ binding: 4, blockName: "GtaoRawParams", ownerModule: "engine_17_gtao_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 336, vec4Slots: 21, passes: null }),
  freeze({ binding: 5, blockName: "GtaoPostParams", ownerModule: "engine_17_gtao_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 80, vec4Slots: 5, passes: null }),
  freeze({ binding: 6, blockName: "PostHdrBloomAeParams", ownerModule: "engine_15_hdr_cas_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 128, vec4Slots: 8, passes: null }),
  freeze({ binding: 7, blockName: "PostTonemapCasParams", ownerModule: "engine_15_hdr_cas_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 112, vec4Slots: 7, passes: null }),
  freeze({ binding: 8, blockName: "LightBlock", ownerModule: "engine_22_lights_bloom_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 544, vec4Slots: 34, passes: null }),
  freeze({ binding: 9, blockName: "WeatherBlock", ownerModule: "engine_24_weather_wetness_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 160, vec4Slots: 10, passes: null }),
  freeze({ binding: 10, blockName: "AtmosphereSkyBlock", ownerModule: "engine_20_atmosphere_sky_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 240, vec4Slots: 15, passes: null }),
  freeze({ binding: 11, blockName: "AtmosphereFogBlock", ownerModule: "engine_20_atmosphere_sky_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 208, vec4Slots: 13, passes: null }),
  freeze({ binding: 12, blockName: "AtmosphereGodRayBlock", ownerModule: "engine_20_atmosphere_sky_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 96, vec4Slots: 6, passes: null }),
  freeze({ binding: 13, blockName: "ReflectionProbeBlock", ownerModule: "engine_19_reflections_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 64, vec4Slots: 4, passes: null }),
  freeze({ binding: 14, blockName: "ReflectionSsrBlock", ownerModule: "engine_19_reflections_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 64, vec4Slots: 4, passes: null }),
  freeze({ binding: 15, blockName: "ReflectionPlanarBlock", ownerModule: "engine_19_reflections_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 160, vec4Slots: 10, passes: null }),
  freeze({ binding: 16, blockName: "ReflectionCameraBlock", ownerModule: "engine_19_reflections_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 208, vec4Slots: 13, passes: null }),
  freeze({ binding: 17, blockName: "WaterGerstnerParams", ownerModule: "engine_28_water_gerstner_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 576, vec4Slots: 36, passes: null }),
  freeze({ binding: 18, blockName: "BloomKawaseParams", ownerModule: "engine_22_lights_bloom_webgl2", origin: "E5-41_v2", status: "active", aliasingMode: "dedicated", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 64, vec4Slots: 4, passes: null }),
  freeze({ binding: 19, blockName: "IblShBlock", ownerModule: "engine_54_ibl_sh_webgl2", origin: "E5-54_v4", status: "active", aliasingMode: "dedicated", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 256, vec4Slots: 16, passes: freeze(["P07_Opaque_World", "P08_Character_Hero_PBR", "P11_Opacity_Alpha", "P17_GTAO"]) }),
  freeze({ binding: 20, blockName: "CloudShadowMaskBlock", ownerModule: "engine_50_clouds_nightsky_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 48, vec4Slots: 3, passes: freeze(["P02_CloudShadowMask"]) }),
  freeze({ binding: 20, blockName: "CloudSlabBlock", ownerModule: "engine_50_clouds_nightsky_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 272, vec4Slots: 17, passes: freeze(["P06_Clouds_NightSky"]) }),
  freeze({ binding: 21, blockName: "NightSkyBlock", ownerModule: "engine_50_clouds_nightsky_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 272, vec4Slots: 17, passes: freeze(["P06_Clouds_NightSky"]) }),
  freeze({ binding: 20, blockName: "CharacterPbrParams", ownerModule: "engine_25_character_pbr_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 128, vec4Slots: 8, passes: freeze(["P08_Character_Hero_PBR"]) }),
  freeze({ binding: 20, blockName: "PomTriplanarBlock", ownerModule: "engine_43_pom_triplanar_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 288, vec4Slots: 18, passes: freeze(["P09_POM_Triplanar_Detail"]) }),
  freeze({ binding: 20, blockName: "FoliageFrameBlock", ownerModule: "engine_42_impostors_grass_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 160, vec4Slots: 10, passes: freeze(["P10_Foliage_Impostors_Grass"]) }),
  freeze({ binding: 21, blockName: "ImpostorBlock", ownerModule: "engine_42_impostors_grass_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 80, vec4Slots: 5, passes: freeze(["P10_Foliage_Impostors_Grass"]) }),
  freeze({ binding: 22, blockName: "GrassBlock", ownerModule: "engine_42_impostors_grass_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 400, vec4Slots: 25, passes: freeze(["P10_Foliage_Impostors_Grass"]) }),
  freeze({ binding: 23, blockName: "CanopyBlock", ownerModule: "engine_42_impostors_grass_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 48, vec4Slots: 3, passes: freeze(["P10_Foliage_Impostors_Grass"]) }),
  freeze({ binding: 20, blockName: "VfxFrameBlock", ownerModule: "engine_36_vfx_decals_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 192, vec4Slots: 12, passes: freeze(["P14_VFX_Particles_Decals"]) }),
  freeze({ binding: 21, blockName: "VfxParticleBlock", ownerModule: "engine_36_vfx_decals_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 64, vec4Slots: 4, passes: freeze(["P14_VFX_Particles_Decals"]) }),
  freeze({ binding: 22, blockName: "VfxDecalBlock", ownerModule: "engine_36_vfx_decals_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 192, vec4Slots: 12, passes: freeze(["P14_VFX_Particles_Decals"]) }),
  freeze({ binding: 20, blockName: "VolFogBlock", ownerModule: "engine_31_volumetric_fog_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 368, vec4Slots: 23, passes: freeze(["P19_AerialFog_VolFog"]) }),
  freeze({ binding: 21, blockName: "CrepuscularGodRayBlock", ownerModule: "engine_31_volumetric_fog_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "declared_std140_in_glsl", layout: "std140", sizeBytes: 112, vec4Slots: 7, passes: freeze(["P20_GodRays"]) }),
  freeze({ binding: 20, blockName: "AaTemporalParams", ownerModule: "engine_35_aa_upscale_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 144, vec4Slots: 9, passes: freeze(["P21_AA_Temporal_FXAA"]) }),
  freeze({ binding: 20, blockName: "CinePostParams", ownerModule: "engine_37_cine_dof_webgl2", origin: "E5-59_v3", status: "active", aliasingMode: "stage_disjoint", declarationStatus: "recommended_std140_for_loose_uniforms", layout: "std140", sizeBytes: 208, vec4Slots: 13, passes: freeze(["P22_Cine_DoF_MotionBlur_Flare"]) }),
]);

function groupUbosBySlot(entries) {
  const map = Object.create(null);
  for (let s = 0; s < MAX_UBO_BINDINGS; s++) map[s] = [];
  for (const entry of entries) {
    if (map[entry.binding]) map[entry.binding].push(entry);
  }
  for (let s = 0; s < MAX_UBO_BINDINGS; s++) freeze(map[s]);
  return freeze(map);
}

export const UBO_BINDINGS_V4_BY_SLOT = groupUbosBySlot(UBO_BINDINGS_V4);

export const UBO_BINDING_V4_BY_NAME = freeze(
  Object.fromEntries(UBO_BINDINGS_V4.map((entry) => [entry.blockName, entry]))
);

/**
 * Verified 23-pass acyclic render-graph DAG (P01..P23) from E5-91 render_graph_v4.json.
 * Zero canonical resource alias warnings (P06_Clouds_NightSky unit 0 uses mat_slot_0).
 */
export const RENDER_GRAPH_V4_PASSES = freeze([
  freeze({ id: "P01_CSM_ShadowAtlas", order: 1, optional: false, modules: freeze(["engine_14_csm_webgl2"]), dependsOn: freeze([]), resolution: "2x2 atlas (2048x2048; opt 4096x4096)", fboFormat: "R32F (or DEPTH24/RGBA8)", inputs: freeze({}), outputs: freeze(["csm_atlas"]), ubos: freeze([0]), uboBlocks: freeze(["CsmParams"]) }),
  freeze({ id: "P02_CloudShadowMask", order: 2, optional: true, modules: freeze(["engine_50_clouds_nightsky_webgl2"]), dependsOn: freeze([]), resolution: "512x512 (opt 256x256)", fboFormat: "RGBA8 (or R8)", inputs: freeze({}), outputs: freeze(["csm_cloud_mask"]), ubos: freeze([20]), uboBlocks: freeze(["CloudShadowMaskBlock"]) }),
  freeze({ id: "P03_PlanarMirror_Prepass", order: 3, optional: true, modules: freeze(["engine_19_reflections_webgl2"]), dependsOn: freeze([]), resolution: "fixed 512x512", fboFormat: "RGBA16F + DEPTH24 (fb RGBA8)", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1"}), outputs: freeze(["ms_planarWaterTexture"]), ubos: freeze([15, 16]), uboBlocks: freeze(["ReflectionPlanarBlock", "ReflectionCameraBlock"]) }),
  freeze({ id: "P04_PobProbe_Amortized", order: 4, optional: true, modules: freeze(["engine_19_reflections_webgl2"]), dependsOn: freeze([]), resolution: "16x 256x256x6x9-mip (1 face/frame)", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"0": "mat_slot_0"}), outputs: freeze(["pob_cell_cubemaps"]), ubos: freeze([13, 16]), uboBlocks: freeze(["ReflectionProbeBlock", "ReflectionCameraBlock"]) }),
  freeze({ id: "P05_Sky_Atmosphere", order: 5, optional: false, modules: freeze(["engine_20_atmosphere_sky_webgl2"]), dependsOn: freeze([]), resolution: "full", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"0": "mat_slot_0"}), outputs: freeze(["scene_hdr_a"]), ubos: freeze([10]), uboBlocks: freeze(["AtmosphereSkyBlock"]) }),
  freeze({ id: "P06_Clouds_NightSky", order: 6, optional: true, modules: freeze(["engine_50_clouds_nightsky_webgl2"]), dependsOn: freeze(["P05_Sky_Atmosphere"]), resolution: "half (clouds) + full (night sky / composite)", fboFormat: "RGBA16F (GL_ONE, GL_ONE_MINUS_SRC_ALPHA; fb RGBA8)", inputs: freeze({"0": "mat_slot_0"}), outputs: freeze(["volumetric_clouds_rt", "scene_hdr_a"]), ubos: freeze([20, 21]), uboBlocks: freeze(["CloudSlabBlock", "NightSkyBlock"]) }),
  freeze({ id: "P07_Opaque_World", order: 7, optional: false, modules: freeze(["engine_09_terrain_blend_glsl", "engine_10_material_psh_glsl", "engine_22_lights_bloom_webgl2", "engine_24_weather_wetness_webgl2", "engine_54_ibl_sh_webgl2"]), dependsOn: freeze(["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P04_PobProbe_Amortized", "P06_Clouds_NightSky"]), resolution: "full", fboFormat: "MRT0 RGBA16F + MRT1 RGBA8 + opt MRT2 RG16F (velocity) + D24S8", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "10": "env_cube", "11": "csm_atlas", "12": "csm_cloud_mask"}), outputs: freeze(["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil", "scene_velocity"]), ubos: freeze([0, 1, 2, 8, 9, 19]), uboBlocks: freeze(["CsmParams", "TerrainBlendParams", "MaterialHdParams", "LightBlock", "WeatherBlock", "IblShBlock"]) }),
  freeze({ id: "P08_Character_Hero_PBR", order: 8, optional: true, modules: freeze(["engine_25_character_pbr_webgl2", "engine_54_ibl_sh_webgl2"]), dependsOn: freeze(["P07_Opaque_World"]), resolution: "full", fboFormat: "MRT0 RGBA16F + MRT1 RGBA8 + D24S8 (0 extra LUT samplers; ps[8..15])", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "10": "env_cube", "11": "csm_atlas"}), outputs: freeze(["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"]), ubos: freeze([0, 2, 8, 20, 19]), uboBlocks: freeze(["CsmParams", "MaterialHdParams", "LightBlock", "CharacterPbrParams", "IblShBlock"]) }),
  freeze({ id: "P09_POM_Triplanar_Detail", order: 9, optional: true, modules: freeze(["engine_43_pom_triplanar_webgl2"]), dependsOn: freeze(["P07_Opaque_World"]), resolution: "full", fboFormat: "MRT0 RGBA16F + MRT1 RGBA8 + D24S8", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "14": "gtao_ao_buffer"}), outputs: freeze(["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"]), ubos: freeze([0, 8, 20]), uboBlocks: freeze(["CsmParams", "LightBlock", "PomTriplanarBlock"]) }),
  freeze({ id: "P10_Foliage_Impostors_Grass", order: 10, optional: true, modules: freeze(["engine_42_impostors_grass_webgl2"]), dependsOn: freeze(["P07_Opaque_World"]), resolution: "full (instanced alpha-cutout / Bayer dither)", fboFormat: "RGBA16F + D24S8", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "11": "csm_atlas"}), outputs: freeze(["scene_hdr_a", "primary_depth_stencil"]), ubos: freeze([0, 20, 21, 22, 23]), uboBlocks: freeze(["CsmParams", "FoliageFrameBlock", "ImpostorBlock", "GrassBlock", "CanopyBlock"]) }),
  freeze({ id: "P11_Opacity_Alpha", order: 11, optional: false, modules: freeze(["engine_10_material_psh_glsl", "engine_24_weather_wetness_webgl2", "engine_54_ibl_sh_webgl2"]), dependsOn: freeze(["P08_Character_Hero_PBR", "P09_POM_Triplanar_Detail", "P10_Foliage_Impostors_Grass"]), resolution: "full", fboFormat: "RGBA16F + D24S8 (P0 SWG_GL07_OPACITY)", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror", "10": "env_cube"}), outputs: freeze(["scene_hdr_a", "primary_depth_stencil"]), ubos: freeze([2, 8, 9, 19]), uboBlocks: freeze(["MaterialHdParams", "LightBlock", "WeatherBlock", "IblShBlock"]) }),
  freeze({ id: "P12_SceneSnapshot_Blit", order: 12, optional: false, modules: freeze(["engine_08_river_webgl2", "engine_14_csm_webgl2", "engine_17_gtao_webgl2", "engine_19_reflections_webgl2", "engine_20_atmosphere_sky_webgl2", "engine_28_water_gerstner_webgl2", "engine_31_volumetric_fog_webgl2", "engine_36_vfx_decals_webgl2"]), dependsOn: freeze(["P11_Opacity_Alpha"]), resolution: "full (+ optional half depth)", fboFormat: "RGBA16F copy + DEPTH24_STENCIL8 blit (+ opt R32F half-depth)", inputs: freeze({}), outputs: freeze(["scene_color_copy", "scene_depth_snapshot", "half_depth_copy"]), ubos: freeze([]), uboBlocks: freeze([]) }),
  freeze({ id: "P13_HiZ_Pyramid", order: 13, optional: true, modules: freeze(["engine_19_reflections_webgl2"]), dependsOn: freeze(["P12_SceneSnapshot_Blit"]), resolution: "half 6-mip pyramid", fboFormat: "RGBA32F (fb RGBA16F)", inputs: freeze({"9": "scene_depth_or_hiz"}), outputs: freeze(["ms_hiZTexture"]), ubos: freeze([14]), uboBlocks: freeze(["ReflectionSsrBlock"]) }),
  freeze({ id: "P14_VFX_Particles_Decals", order: 14, optional: true, modules: freeze(["engine_36_vfx_decals_webgl2"]), dependsOn: freeze(["P12_SceneSnapshot_Blit"]), resolution: "full (OBB decals + soft billboards + LOD cutout)", fboFormat: "RGBA16F (alpha/additive blend, depth-read)", inputs: freeze({"0": "mat_slot_0", "9": "scene_depth_or_hiz", "13": "gtao_scene_normal"}), outputs: freeze(["scene_hdr_a"]), ubos: freeze([20, 21, 22]), uboBlocks: freeze(["VfxFrameBlock", "VfxParticleBlock", "VfxDecalBlock"]) }),
  freeze({ id: "P15_Water_River_Gerstner", order: 15, optional: false, modules: freeze(["engine_08_river_webgl2", "engine_28_water_gerstner_webgl2"]), dependsOn: freeze(["P03_PlanarMirror_Prepass", "P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit"]), resolution: "full", fboFormat: "RGBA16F + D24S8", inputs: freeze({"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}), outputs: freeze(["scene_hdr_a"]), ubos: freeze([3, 15, 17]), uboBlocks: freeze(["RiverParams", "ReflectionPlanarBlock", "WaterGerstnerParams"]) }),
  freeze({ id: "P16_CSM_Composite", order: 16, optional: false, modules: freeze(["engine_14_csm_webgl2"]), dependsOn: freeze(["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P12_SceneSnapshot_Blit", "P14_VFX_Particles_Decals", "P15_Water_River_Gerstner"]), resolution: "full", fboFormat: "RGBA16F (GL_ZERO, GL_SRC_COLOR)", inputs: freeze({"9": "scene_depth_or_hiz", "11": "csm_atlas", "12": "csm_cloud_mask"}), outputs: freeze(["scene_hdr_a"]), ubos: freeze([0]), uboBlocks: freeze(["CsmParams"]) }),
  freeze({ id: "P17_GTAO", order: 17, optional: false, modules: freeze(["engine_17_gtao_webgl2", "engine_54_ibl_sh_webgl2"]), dependsOn: freeze(["P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit", "P16_CSM_Composite"]), resolution: "half (raw/blur) -> full (composite)", fboFormat: "RGBA8 (raw/blur/final) -> RGBA16F", inputs: freeze({"9": "scene_depth_or_hiz", "10": "env_cube", "13": "gtao_scene_normal", "14": "gtao_ao_buffer"}), outputs: freeze(["gtao_ao_chain", "scene_hdr_a"]), ubos: freeze([4, 5, 19]), uboBlocks: freeze(["GtaoRawParams", "GtaoPostParams", "IblShBlock"]) }),
  freeze({ id: "P18_SSR_Resolve", order: 18, optional: true, modules: freeze(["engine_19_reflections_webgl2"]), dependsOn: freeze(["P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit", "P13_HiZ_Pyramid", "P17_GTAO"]), resolution: "full", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}), outputs: freeze(["ms_ssrTexture", "scene_hdr_a"]), ubos: freeze([13, 14, 15, 16]), uboBlocks: freeze(["ReflectionProbeBlock", "ReflectionSsrBlock", "ReflectionPlanarBlock", "ReflectionCameraBlock"]) }),
  freeze({ id: "P19_AerialFog_VolFog", order: 19, optional: false, modules: freeze(["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"]), dependsOn: freeze(["P01_CSM_ShadowAtlas", "P12_SceneSnapshot_Blit", "P17_GTAO", "P18_SSR_Resolve"]), resolution: "half (NVFG raymarch) + full (bilateral aerial composite)", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "11": "csm_atlas"}), outputs: freeze(["ms_volFogTexture", "scene_hdr_b"]), ubos: freeze([11, 20]), uboBlocks: freeze(["AtmosphereFogBlock", "VolFogBlock"]) }),
  freeze({ id: "P20_GodRays", order: 20, optional: true, modules: freeze(["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"]), dependsOn: freeze(["P12_SceneSnapshot_Blit", "P19_AerialFog_VolFog"]), resolution: "half ping-pong (E5-20 mask->blur or E5-31 single-pass NGRY)", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"3": "mat_slot_3_or_godray_mask", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}), outputs: freeze(["ms_godRaysTexture", "scene_hdr_b"]), ubos: freeze([12, 21]), uboBlocks: freeze(["AtmosphereGodRayBlock", "CrepuscularGodRayBlock"]) }),
  freeze({ id: "P21_AA_Temporal_FXAA", order: 21, optional: true, modules: freeze(["engine_35_aa_upscale_webgl2"]), dependsOn: freeze(["P19_AerialFog_VolFog", "P20_GodRays"]), resolution: "full (ping-pong history)", fboFormat: "RGBA16F (fb RGBA8)", inputs: freeze({"0": "mat_slot_0", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}), outputs: freeze(["taa_history_pingpong", "scene_hdr_a"]), ubos: freeze([20]), uboBlocks: freeze(["AaTemporalParams"]) }),
  freeze({ id: "P22_Cine_DoF_MotionBlur_Flare", order: 22, optional: true, modules: freeze(["engine_37_cine_dof_webgl2"]), dependsOn: freeze(["P21_AA_Temporal_FXAA"]), resolution: "full (CoC/MB/comp) + half (bokeh/flare streak)", fboFormat: "RGBA16F + R16F CoC (fb RGBA8)", inputs: freeze({"5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}), outputs: freeze(["cine_dof_coc", "cine_dof_bokeh_half", "cine_flare_streak_half", "scene_hdr_b"]), ubos: freeze([20]), uboBlocks: freeze(["CinePostParams"]) }),
  freeze({ id: "P23_Bloom_AE_Tonemap_CAS", order: 23, optional: false, modules: freeze(["engine_22_lights_bloom_webgl2", "engine_15_hdr_cas_webgl2"]), dependsOn: freeze(["P22_Cine_DoF_MotionBlur_Flare"]), resolution: "5-mip down + 4-mip disjoint up + 1x1 AE -> full swapchain", fboFormat: "RGBA16F bloom/AE -> RGBA8 swapchain / SDR fallback", inputs: freeze({"2": "mat_slot_2_or_ae_ev", "8": "scene_color_or_macro_noise", "15": "hdr_bloom_buffer"}), outputs: freeze(["bloom_down_5mip", "bloom_up_4mip", "ae_ev_pingpong", "swapchain_backbuffer"]), ubos: freeze([6, 7, 18]), uboBlocks: freeze(["PostHdrBloomAeParams", "PostTonemapCasParams", "BloomKawaseParams"]) }),
]);

export const RENDER_GRAPH_V4_PASS_BY_ID = freeze(
  Object.fromEntries(RENDER_GRAPH_V4_PASSES.map((pass) => [pass.id, pass]))
);

/**
 * Verified VRAM budgets for 1080p, 1440p, and 4K render targets, v3 assets, and E5-54 IBL/SH assets.
 */
export const VRAM_BUDGETS_V4 = freeze({
  "1080p": freeze({
    width: 1920,
    height: 1080,
    coreHdrBytes: 116972912,
    coreHdrMib: 111.55,
    csm4kDeltaMib: 48.0,
    optionalV2NextgenBytes: 110601280,
    optionalV2NextgenMib: 105.48,
    optionalV3RtBytes: 60937216,
    optionalV3RtMib: 58.11,
    optionalV3AssetBytes: 20971520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 288511408,
    totalV3RtMib: 275.15,
    totalFullV3Bytes: 309482928,
    totalFullV3Mib: 295.15,
    optionalV4IblBytes: 4458736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 313941664,
    totalFullV4Mib: 299.4,
    targets: freeze([
      freeze({ name: "scene_hdr_a", tier: "core", resolution: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-41_v2", bpp: 8, note: "Primary HDR color target" }),
      freeze({ name: "scene_hdr_b", tier: "core", resolution: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-41_v2", bpp: 8, note: "Ping-pong HDR target for fog/godrays/bloom" }),
      freeze({ name: "primary_depth_stencil", tier: "core", resolution: "1920x1080", format: "DEPTH24_STENCIL8", bytes: 8294400, origin: "E5-41_v2", bpp: 4, note: "Primary FBO depth+stencil" }),
      freeze({ name: "gtao_scene_normal", tier: "core", resolution: "1920x1080", format: "RGBA8", bytes: 8294400, origin: "E5-41_v2", bpp: 4, note: "MRT1 oNormalRoughness (RGB=normal, A=roughness)" }),
      freeze({ name: "scene_color_copy", tier: "core", resolution: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-41_v2", bpp: 8, note: "Shared opaque color copy for River/Water/SSR" }),
      freeze({ name: "scene_depth_snapshot", tier: "core", resolution: "1920x1080", format: "DEPTH24_STENCIL8", bytes: 8294400, origin: "E5-41_v2", bpp: 4, note: "Single blitted depth snapshot (unit 9)" }),
      freeze({ name: "csm_atlas_2048", tier: "core", resolution: "2048x2048", format: "R32F", bytes: 16777216, origin: "E5-41_v2", bpp: 4, note: "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)" }),
      freeze({ name: "gtao_ao_chain", tier: "core", resolution: "3x 960x540", format: "RGBA8", bytes: 6220800, origin: "E5-41_v2", bpp: 4, note: "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)" }),
      freeze({ name: "bloom_down_5mip", tier: "core", resolution: "960x540 5-mip", format: "RGBA16F", bytes: 5523360, origin: "E5-41_v2", bpp: 8, note: "Dual-Kawase down pyramid (1/2..1/32)" }),
      freeze({ name: "bloom_up_4mip", tier: "core", resolution: "960x540 4-mip", format: "RGBA16F", bytes: 5507520, origin: "E5-41_v2", bpp: 8, note: "Disjoint Dual-Kawase up pyramid (1/2..1/16)" }),
      freeze({ name: "ae_ev_pingpong", tier: "core", resolution: "2x 1x1", format: "RGBA16F", bytes: 16, origin: "E5-41_v2", bpp: 8, note: "Ping-pong auto-exposure EV" }),
      freeze({ name: "swapchain_backbuffer", tier: "core", resolution: "1920x1080", format: "RGBA8", bytes: 8294400, origin: "E5-41_v2", bpp: 4, note: "Final SDR presentation target" }),
      freeze({ name: "csm_cloud_mask", tier: "optional", resolution: "512x512", format: "R8", bytes: 262144, origin: "E5-41_v2", bpp: 1, note: "Optional CSM_USE_CLOUD_TEX mask" }),
      freeze({ name: "ms_planarWaterTexture", tier: "optional", resolution: "512x512", format: "RGBA16F+DEPTH24", bytes: 3145728, origin: "E5-41_v2", bpp: 12, note: "E5-19 planar mirror prepass + depth" }),
      freeze({ name: "pob_cell_cubemaps", tier: "optional", resolution: "16x 256x256x6x9m", format: "RGBA16F", bytes: 67108608, origin: "E5-41_v2", bpp: 8, note: "E5-19 LRU interior cubemap cache (fixed size)" }),
      freeze({ name: "ms_hiZTexture", tier: "optional", resolution: "960x540 6-mip", format: "RGBA32F", bytes: 11054400, origin: "E5-41_v2", bpp: 16, note: "E5-19 fragment min-depth Hi-Z pyramid" }),
      freeze({ name: "ms_ssrTexture", tier: "optional", resolution: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-41_v2", bpp: 8, note: "E5-19 full-res resolved SSR buffer" }),
      freeze({ name: "ms_volFogTexture", tier: "optional", resolution: "960x540", format: "RGBA16F", bytes: 4147200, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res volumetric fog buffer (NVFG)" }),
      freeze({ name: "ms_godRaysTexture", tier: "optional", resolution: "2x 960x540", format: "RGBA16F", bytes: 8294400, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res ping-pong god rays (NGRY)" }),
      freeze({ name: "taa_history_pingpong", tier: "optional_v3", dims: "2x 1920x1080", format: "RGBA16F", bytes: 33177600, origin: "E5-35" }),
      freeze({ name: "scene_velocity", tier: "optional_v3", dims: "1920x1080", format: "RG16F", bytes: 8294400, origin: "E5-35+E5-37" }),
      freeze({ name: "half_depth_copy", tier: "optional_v3", dims: "960x540", format: "R32F", bytes: 2073600, origin: "E5-31" }),
      freeze({ name: "volumetric_clouds_rt", tier: "optional_v3", dims: "960x540", format: "RGBA16F", bytes: 4147200, origin: "E5-50" }),
      freeze({ name: "cine_dof_coc", tier: "optional_v3", dims: "1920x1080", format: "R16F", bytes: 4147200, origin: "E5-37" }),
      freeze({ name: "cine_dof_bokeh_half", tier: "optional_v3", dims: "960x540", format: "RGBA16F", bytes: 4147200, origin: "E5-37" }),
      freeze({ name: "cine_flare_streak_half", tier: "optional_v3", dims: "960x540", format: "RGBA16F", bytes: 4147200, origin: "E5-37" }),
      freeze({ name: "blue_noise_128", tier: "optional_v3", dims: "128x128", format: "R8", bytes: 16384, origin: "E5-35+E5-37" }),
      freeze({ name: "csm_cloud_mask_rgba8_delta", tier: "optional_v3", dims: "512x512", format: "RGBA8-R8 delta", bytes: 786432, origin: "E5-50" }),
      freeze({ name: "foliage_impostor_atlases_8x512", tier: "optional_v3_asset", dims: "8x 512x512 (albedo+ND+thick)", format: "RGBA8+RGBA8+RG8", bytes: 20971520, origin: "E5-42" }),
      freeze({ name: "global_ibl_sky_cube_256", tier: "optional_v4_ibl_asset", dims: "256x256x6x9-mip", format: "RGBA16F", bytes: 4194288, origin: "E5-54" }),
      freeze({ name: "ibl_brdf_lut_256_optional", tier: "optional_v4_ibl_asset", dims: "256x256", format: "RG16F", bytes: 262144, origin: "E5-54" }),
      freeze({ name: "sh_l2_16_probes", tier: "optional_v4_ibl_asset", dims: "16x 9xvec4", format: "std140_ubo", bytes: 2304, origin: "E5-54" }),
    ]),
  }),
  "1440p": freeze({
    width: 2560,
    height: 1440,
    coreHdrBytes: 194905232,
    coreHdrMib: 185.88,
    csm4kDeltaMib: 48.0,
    optionalV2NextgenBytes: 141781760,
    optionalV2NextgenMib: 135.21,
    optionalV3RtBytes: 107708416,
    optionalV3RtMib: 102.72,
    optionalV3AssetBytes: 20971520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 444395408,
    totalV3RtMib: 423.81,
    totalFullV3Bytes: 465366928,
    totalFullV3Mib: 443.81,
    optionalV4IblBytes: 4458736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 469825664,
    totalFullV4Mib: 448.06,
    targets: freeze([
      freeze({ name: "scene_hdr_a", tier: "core", resolution: "2560x1440", format: "RGBA16F", bytes: 29491200, origin: "E5-41_v2", bpp: 8, note: "Primary HDR color target" }),
      freeze({ name: "scene_hdr_b", tier: "core", resolution: "2560x1440", format: "RGBA16F", bytes: 29491200, origin: "E5-41_v2", bpp: 8, note: "Ping-pong HDR target for fog/godrays/bloom" }),
      freeze({ name: "primary_depth_stencil", tier: "core", resolution: "2560x1440", format: "DEPTH24_STENCIL8", bytes: 14745600, origin: "E5-41_v2", bpp: 4, note: "Primary FBO depth+stencil" }),
      freeze({ name: "gtao_scene_normal", tier: "core", resolution: "2560x1440", format: "RGBA8", bytes: 14745600, origin: "E5-41_v2", bpp: 4, note: "MRT1 oNormalRoughness (RGB=normal, A=roughness)" }),
      freeze({ name: "scene_color_copy", tier: "core", resolution: "2560x1440", format: "RGBA16F", bytes: 29491200, origin: "E5-41_v2", bpp: 8, note: "Shared opaque color copy for River/Water/SSR" }),
      freeze({ name: "scene_depth_snapshot", tier: "core", resolution: "2560x1440", format: "DEPTH24_STENCIL8", bytes: 14745600, origin: "E5-41_v2", bpp: 4, note: "Single blitted depth snapshot (unit 9)" }),
      freeze({ name: "csm_atlas_2048", tier: "core", resolution: "2048x2048", format: "R32F", bytes: 16777216, origin: "E5-41_v2", bpp: 4, note: "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)" }),
      freeze({ name: "gtao_ao_chain", tier: "core", resolution: "3x 1280x720", format: "RGBA8", bytes: 11059200, origin: "E5-41_v2", bpp: 4, note: "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)" }),
      freeze({ name: "bloom_down_5mip", tier: "core", resolution: "1280x720 5-mip", format: "RGBA16F", bytes: 9820800, origin: "E5-41_v2", bpp: 8, note: "Dual-Kawase down pyramid (1/2..1/32)" }),
      freeze({ name: "bloom_up_4mip", tier: "core", resolution: "1280x720 4-mip", format: "RGBA16F", bytes: 9792000, origin: "E5-41_v2", bpp: 8, note: "Disjoint Dual-Kawase up pyramid (1/2..1/16)" }),
      freeze({ name: "ae_ev_pingpong", tier: "core", resolution: "2x 1x1", format: "RGBA16F", bytes: 16, origin: "E5-41_v2", bpp: 8, note: "Ping-pong auto-exposure EV" }),
      freeze({ name: "swapchain_backbuffer", tier: "core", resolution: "2560x1440", format: "RGBA8", bytes: 14745600, origin: "E5-41_v2", bpp: 4, note: "Final SDR presentation target" }),
      freeze({ name: "csm_cloud_mask", tier: "optional", resolution: "512x512", format: "R8", bytes: 262144, origin: "E5-41_v2", bpp: 1, note: "Optional CSM_USE_CLOUD_TEX mask" }),
      freeze({ name: "ms_planarWaterTexture", tier: "optional", resolution: "512x512", format: "RGBA16F+DEPTH24", bytes: 3145728, origin: "E5-41_v2", bpp: 12, note: "E5-19 planar mirror prepass + depth" }),
      freeze({ name: "pob_cell_cubemaps", tier: "optional", resolution: "16x 256x256x6x9m", format: "RGBA16F", bytes: 67108608, origin: "E5-41_v2", bpp: 8, note: "E5-19 LRU interior cubemap cache (fixed size)" }),
      freeze({ name: "ms_hiZTexture", tier: "optional", resolution: "1280x720 6-mip", format: "RGBA32F", bytes: 19655680, origin: "E5-41_v2", bpp: 16, note: "E5-19 fragment min-depth Hi-Z pyramid" }),
      freeze({ name: "ms_ssrTexture", tier: "optional", resolution: "2560x1440", format: "RGBA16F", bytes: 29491200, origin: "E5-41_v2", bpp: 8, note: "E5-19 full-res resolved SSR buffer" }),
      freeze({ name: "ms_volFogTexture", tier: "optional", resolution: "1280x720", format: "RGBA16F", bytes: 7372800, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res volumetric fog buffer (NVFG)" }),
      freeze({ name: "ms_godRaysTexture", tier: "optional", resolution: "2x 1280x720", format: "RGBA16F", bytes: 14745600, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res ping-pong god rays (NGRY)" }),
      freeze({ name: "taa_history_pingpong", tier: "optional_v3", dims: "2x 2560x1440", format: "RGBA16F", bytes: 58982400, origin: "E5-35" }),
      freeze({ name: "scene_velocity", tier: "optional_v3", dims: "2560x1440", format: "RG16F", bytes: 14745600, origin: "E5-35+E5-37" }),
      freeze({ name: "half_depth_copy", tier: "optional_v3", dims: "1280x720", format: "R32F", bytes: 3686400, origin: "E5-31" }),
      freeze({ name: "volumetric_clouds_rt", tier: "optional_v3", dims: "1280x720", format: "RGBA16F", bytes: 7372800, origin: "E5-50" }),
      freeze({ name: "cine_dof_coc", tier: "optional_v3", dims: "2560x1440", format: "R16F", bytes: 7372800, origin: "E5-37" }),
      freeze({ name: "cine_dof_bokeh_half", tier: "optional_v3", dims: "1280x720", format: "RGBA16F", bytes: 7372800, origin: "E5-37" }),
      freeze({ name: "cine_flare_streak_half", tier: "optional_v3", dims: "1280x720", format: "RGBA16F", bytes: 7372800, origin: "E5-37" }),
      freeze({ name: "blue_noise_128", tier: "optional_v3", dims: "128x128", format: "R8", bytes: 16384, origin: "E5-35+E5-37" }),
      freeze({ name: "csm_cloud_mask_rgba8_delta", tier: "optional_v3", dims: "512x512", format: "RGBA8-R8 delta", bytes: 786432, origin: "E5-50" }),
      freeze({ name: "foliage_impostor_atlases_8x512", tier: "optional_v3_asset", dims: "8x 512x512 (albedo+ND+thick)", format: "RGBA8+RGBA8+RG8", bytes: 20971520, origin: "E5-42" }),
      freeze({ name: "global_ibl_sky_cube_256", tier: "optional_v4_ibl_asset", dims: "256x256x6x9-mip", format: "RGBA16F", bytes: 4194288, origin: "E5-54" }),
      freeze({ name: "ibl_brdf_lut_256_optional", tier: "optional_v4_ibl_asset", dims: "256x256", format: "RG16F", bytes: 262144, origin: "E5-54" }),
      freeze({ name: "sh_l2_16_probes", tier: "optional_v4_ibl_asset", dims: "16x 9xvec4", format: "std140_ubo", bytes: 2304, origin: "E5-54" }),
    ]),
  }),
  "4k": freeze({
    width: 3840,
    height: 2160,
    coreHdrBytes: 417564752,
    coreHdrMib: 398.22,
    csm4kDeltaMib: 48.0,
    optionalV2NextgenBytes: 230862400,
    optionalV2NextgenMib: 220.17,
    optionalV3RtBytes: 241340416,
    optionalV3RtMib: 230.16,
    optionalV3AssetBytes: 20971520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 889767568,
    totalV3RtMib: 848.55,
    totalFullV3Bytes: 910739088,
    totalFullV3Mib: 868.55,
    optionalV4IblBytes: 4458736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 915197824,
    totalFullV4Mib: 872.8,
    targets: freeze([
      freeze({ name: "scene_hdr_a", tier: "core", resolution: "3840x2160", format: "RGBA16F", bytes: 66355200, origin: "E5-41_v2", bpp: 8, note: "Primary HDR color target" }),
      freeze({ name: "scene_hdr_b", tier: "core", resolution: "3840x2160", format: "RGBA16F", bytes: 66355200, origin: "E5-41_v2", bpp: 8, note: "Ping-pong HDR target for fog/godrays/bloom" }),
      freeze({ name: "primary_depth_stencil", tier: "core", resolution: "3840x2160", format: "DEPTH24_STENCIL8", bytes: 33177600, origin: "E5-41_v2", bpp: 4, note: "Primary FBO depth+stencil" }),
      freeze({ name: "gtao_scene_normal", tier: "core", resolution: "3840x2160", format: "RGBA8", bytes: 33177600, origin: "E5-41_v2", bpp: 4, note: "MRT1 oNormalRoughness (RGB=normal, A=roughness)" }),
      freeze({ name: "scene_color_copy", tier: "core", resolution: "3840x2160", format: "RGBA16F", bytes: 66355200, origin: "E5-41_v2", bpp: 8, note: "Shared opaque color copy for River/Water/SSR" }),
      freeze({ name: "scene_depth_snapshot", tier: "core", resolution: "3840x2160", format: "DEPTH24_STENCIL8", bytes: 33177600, origin: "E5-41_v2", bpp: 4, note: "Single blitted depth snapshot (unit 9)" }),
      freeze({ name: "csm_atlas_2048", tier: "core", resolution: "2048x2048", format: "R32F", bytes: 16777216, origin: "E5-41_v2", bpp: 4, note: "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)" }),
      freeze({ name: "gtao_ao_chain", tier: "core", resolution: "3x 1920x1080", format: "RGBA8", bytes: 24883200, origin: "E5-41_v2", bpp: 4, note: "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)" }),
      freeze({ name: "bloom_down_5mip", tier: "core", resolution: "1920x1080 5-mip", format: "RGBA16F", bytes: 22096320, origin: "E5-41_v2", bpp: 8, note: "Dual-Kawase down pyramid (1/2..1/32)" }),
      freeze({ name: "bloom_up_4mip", tier: "core", resolution: "1920x1080 4-mip", format: "RGBA16F", bytes: 22032000, origin: "E5-41_v2", bpp: 8, note: "Disjoint Dual-Kawase up pyramid (1/2..1/16)" }),
      freeze({ name: "ae_ev_pingpong", tier: "core", resolution: "2x 1x1", format: "RGBA16F", bytes: 16, origin: "E5-41_v2", bpp: 8, note: "Ping-pong auto-exposure EV" }),
      freeze({ name: "swapchain_backbuffer", tier: "core", resolution: "3840x2160", format: "RGBA8", bytes: 33177600, origin: "E5-41_v2", bpp: 4, note: "Final SDR presentation target" }),
      freeze({ name: "csm_cloud_mask", tier: "optional", resolution: "512x512", format: "R8", bytes: 262144, origin: "E5-41_v2", bpp: 1, note: "Optional CSM_USE_CLOUD_TEX mask" }),
      freeze({ name: "ms_planarWaterTexture", tier: "optional", resolution: "512x512", format: "RGBA16F+DEPTH24", bytes: 3145728, origin: "E5-41_v2", bpp: 12, note: "E5-19 planar mirror prepass + depth" }),
      freeze({ name: "pob_cell_cubemaps", tier: "optional", resolution: "16x 256x256x6x9m", format: "RGBA16F", bytes: 67108608, origin: "E5-41_v2", bpp: 8, note: "E5-19 LRU interior cubemap cache (fixed size)" }),
      freeze({ name: "ms_hiZTexture", tier: "optional", resolution: "1920x1080 6-mip", format: "RGBA32F", bytes: 44224320, origin: "E5-41_v2", bpp: 16, note: "E5-19 fragment min-depth Hi-Z pyramid" }),
      freeze({ name: "ms_ssrTexture", tier: "optional", resolution: "3840x2160", format: "RGBA16F", bytes: 66355200, origin: "E5-41_v2", bpp: 8, note: "E5-19 full-res resolved SSR buffer" }),
      freeze({ name: "ms_volFogTexture", tier: "optional", resolution: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res volumetric fog buffer (NVFG)" }),
      freeze({ name: "ms_godRaysTexture", tier: "optional", resolution: "2x 1920x1080", format: "RGBA16F", bytes: 33177600, origin: "E5-41_v2", bpp: 8, note: "E5-20 half-res ping-pong god rays (NGRY)" }),
      freeze({ name: "taa_history_pingpong", tier: "optional_v3", dims: "2x 3840x2160", format: "RGBA16F", bytes: 132710400, origin: "E5-35" }),
      freeze({ name: "scene_velocity", tier: "optional_v3", dims: "3840x2160", format: "RG16F", bytes: 33177600, origin: "E5-35+E5-37" }),
      freeze({ name: "half_depth_copy", tier: "optional_v3", dims: "1920x1080", format: "R32F", bytes: 8294400, origin: "E5-31" }),
      freeze({ name: "volumetric_clouds_rt", tier: "optional_v3", dims: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-50" }),
      freeze({ name: "cine_dof_coc", tier: "optional_v3", dims: "3840x2160", format: "R16F", bytes: 16588800, origin: "E5-37" }),
      freeze({ name: "cine_dof_bokeh_half", tier: "optional_v3", dims: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-37" }),
      freeze({ name: "cine_flare_streak_half", tier: "optional_v3", dims: "1920x1080", format: "RGBA16F", bytes: 16588800, origin: "E5-37" }),
      freeze({ name: "blue_noise_128", tier: "optional_v3", dims: "128x128", format: "R8", bytes: 16384, origin: "E5-35+E5-37" }),
      freeze({ name: "csm_cloud_mask_rgba8_delta", tier: "optional_v3", dims: "512x512", format: "RGBA8-R8 delta", bytes: 786432, origin: "E5-50" }),
      freeze({ name: "foliage_impostor_atlases_8x512", tier: "optional_v3_asset", dims: "8x 512x512 (albedo+ND+thick)", format: "RGBA8+RGBA8+RG8", bytes: 20971520, origin: "E5-42" }),
      freeze({ name: "global_ibl_sky_cube_256", tier: "optional_v4_ibl_asset", dims: "256x256x6x9-mip", format: "RGBA16F", bytes: 4194288, origin: "E5-54" }),
      freeze({ name: "ibl_brdf_lut_256_optional", tier: "optional_v4_ibl_asset", dims: "256x256", format: "RG16F", bytes: 262144, origin: "E5-54" }),
      freeze({ name: "sh_l2_16_probes", tier: "optional_v4_ibl_asset", dims: "16x 9xvec4", format: "std140_ubo", bytes: 2304, origin: "E5-54" }),
    ]),
  }),
});

export const VRAM_IBL_TIER_NOTES_E5_54_V4 = freeze({
  status: "active_in_total_full_v4_mib",
  lowVramTier2To4Gib: freeze({
    globalIblSkyCube128Rgba16fBytes: 1048560,
    analyticalDfgLutBytes: 0,
    shL216ProbesBytes: 2304,
    incrementalTotalBytes: 1050864,
    incrementalTotalMib: 1.0,
  }),
  fullTier6To16Gib: freeze({
    globalIblSkyCube256Rgba16fBytes: 4194288,
    optionalBrdfLut256Rg16fBytes: 262144,
    shL216ProbesBytes: 2304,
    incrementalTotalBytes: 4458736,
    incrementalTotalMib: 4.25,
  }),
  note: "Existing 16x .pob probes (64.00 MiB) are already counted in optional_v2_nextgen_bytes; no double-counting.",
});

export const RENDER_GRAPH_V4 = freeze({
  schemaVersion: RENDER_GRAPH_V4_SCHEMA_VERSION,
  worker: RENDER_GRAPH_V4_WORKER,
  supersedes: RENDER_GRAPH_V4_SUPERSEDES,
  targetApi: RENDER_GRAPH_V4_TARGET_API,
  sourceSha256: RENDER_GRAPH_V4_SOURCE_SHA256,
  hardwareLimits: HARDWARE_LIMITS_V4,
  verificationTotals: VERIFICATION_TOTALS_V4,
  moduleIds: MODULE_IDS_V4,
  reservedInProgressModules: RESERVED_IN_PROGRESS_MODULES_V4,
  textureUnits: TEXTURE_UNITS_V4,
  uboBindings: UBO_BINDINGS_V4,
  passes: RENDER_GRAPH_V4_PASSES,
  vramBudgets: VRAM_BUDGETS_V4,
  vramIblTierNotesE554: VRAM_IBL_TIER_NOTES_E5_54_V4,
});

/**
 * Look up a VRAM budget preset by resolution label ('1080p', '1440p', '4k'/'4K').
 * Returns null when the preset is unknown.
 */
export function getVramBudgetV4(preset) {
  if (typeof preset !== 'string') return null;
  const key = preset.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(VRAM_BUDGETS_V4, key)
    ? VRAM_BUDGETS_V4[key]
    : null;
}

const UINT_KEY_RE = /^\d+$/;
const MAX_LIST_LEN = 4096;

function normZero(value) {
  return value === 0 ? 0 : value;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    if (Array.isArray(value)) return false;
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
}

function safeStr(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') return value.toString();
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return '[unprintable]';
    }
  }
}

function ownProp(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function ownElem(arr, idx) {
  return Object.hasOwn(arr, idx) ? arr[idx] : undefined;
}

function mapOwn(arr, fn) {
  const len = arr.length;
  if (len > MAX_LIST_LEN) return arr;
  const out = new Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Object.hasOwn(arr, i) ? fn(arr[i]) : undefined;
  }
  return out;
}

function includesOwn(arr, target) {
  const len = arr.length;
  const limit = len > MAX_LIST_LEN ? MAX_LIST_LEN : len;
  for (let i = 0; i < limit; i++) {
    if (Object.hasOwn(arr, i) && arr[i] === target) return true;
  }
  return false;
}

function pickField(obj, primary, fallback) {
  if (Object.hasOwn(obj, primary)) {
    const value = obj[primary];
    if (value !== undefined) return value;
  }
  return Object.hasOwn(obj, fallback) ? obj[fallback] : undefined;
}

function parseSamplerTypes(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return [];
  return raw.split('|').map((s) => s.trim()).filter(Boolean);
}

function normalizeTextureEntry(entry) {
  if (!isPlainObject(entry)) return entry;
  return {
    unit: ownProp(entry, 'unit'),
    scope: ownProp(entry, 'scope'),
    canonicalResource: pickField(entry, 'canonicalResource', 'canonical_resource'),
    samplerTypes: pickField(entry, 'samplerTypes', 'sampler_types'),
  };
}

function normalizeUboEntry(entry) {
  if (!isPlainObject(entry)) return entry;
  return {
    binding: ownProp(entry, 'binding'),
    blockName: pickField(entry, 'blockName', 'block_name'),
    ownerModule: pickField(entry, 'ownerModule', 'owner_module'),
    status: ownProp(entry, 'status') ?? 'active',
    aliasingMode: pickField(entry, 'aliasingMode', 'aliasing_mode') ?? 'dedicated',
    layout: ownProp(entry, 'layout') ?? 'std140',
    sizeBytes: pickField(entry, 'sizeBytes', 'size_bytes'),
    vec4Slots: pickField(entry, 'vec4Slots', 'vec4_slots'),
    passes: ownProp(entry, 'passes') ?? null,
  };
}

function normalizePassEntry(pass) {
  if (!isPlainObject(pass)) return pass;
  return {
    id: ownProp(pass, 'id'),
    order: ownProp(pass, 'order'),
    optional: ownProp(pass, 'optional'),
    modules: ownProp(pass, 'modules'),
    dependsOn: pickField(pass, 'dependsOn', 'depends_on'),
    inputs: ownProp(pass, 'inputs'),
    outputs: ownProp(pass, 'outputs'),
    ubos: ownProp(pass, 'ubos'),
    uboBlocks: pickField(pass, 'uboBlocks', 'ubo_blocks'),
    textures: ownProp(pass, 'textures'),
    samplers: ownProp(pass, 'samplers'),
  };
}

function normalizeVramBudgetEntry(info) {
  if (!isPlainObject(info)) return info;
  return {
    width: ownProp(info, 'width'),
    height: ownProp(info, 'height'),
    coreHdrBytes: pickField(info, 'coreHdrBytes', 'core_hdr_bytes'),
    optionalV2NextgenBytes: pickField(info, 'optionalV2NextgenBytes', 'optional_v2_nextgen_bytes'),
    optionalV3RtBytes: pickField(info, 'optionalV3RtBytes', 'optional_v3_rt_bytes'),
    optionalV3AssetBytes: pickField(info, 'optionalV3AssetBytes', 'optional_v3_asset_bytes'),
    totalV3RtBytes: pickField(info, 'totalV3RtBytes', 'total_v3_rt_bytes'),
    totalFullV3Bytes: pickField(info, 'totalFullV3Bytes', 'total_full_v3_bytes'),
    optionalV4IblBytes: pickField(info, 'optionalV4IblBytes', 'optional_v4_ibl_bytes'),
    totalFullV4Bytes: pickField(info, 'totalFullV4Bytes', 'total_full_v4_bytes'),
    targets: ownProp(info, 'targets'),
  };
}

function normalizeGraphInput(graph) {
  if (graph === RENDER_GRAPH_V4) return RENDER_GRAPH_V4;
  let isArr = false;
  try {
    isArr = Array.isArray(graph);
  } catch {
    return null;
  }
  if (isArr) {
    return {
      hardwareLimits: HARDWARE_LIMITS_V4,
      textureUnits: TEXTURE_UNITS_V4,
      uboBindings: UBO_BINDINGS_V4,
      passes: mapOwn(graph, normalizePassEntry),
      vramBudgets: VRAM_BUDGETS_V4,
    };
  }
  if (!isPlainObject(graph)) return null;
  const rawHw = pickField(graph, 'hardwareLimits', 'hardware_limits');
  const rawTex = pickField(graph, 'textureUnits', 'texture_unit_map_0_15');
  const rawUbo = pickField(graph, 'uboBindings', 'ubo_binding_map_0_23');
  const rawPasses = pickField(graph, 'passes', 'render_graph_dag');
  const rawVram = pickField(graph, 'vramBudgets', 'vram_budgets');

  const hardwareLimits = rawHw === undefined || rawHw === HARDWARE_LIMITS_V4 ? HARDWARE_LIMITS_V4 : (
    isPlainObject(rawHw) ? {
      maxTextureImageUnitsGuaranteed: pickField(rawHw, 'maxTextureImageUnitsGuaranteed', 'max_texture_image_units_guaranteed'),
      maxUboBindingsWebgl2Min: pickField(rawHw, 'maxUboBindingsWebgl2Min', 'max_ubo_bindings_webgl2_min'),
      es3LayoutBindingQualifiersAllowed: pickField(rawHw, 'es3LayoutBindingQualifiersAllowed', 'es3_layout_binding_qualifiers_allowed'),
    } : rawHw
  );

  const textureUnits = rawTex === undefined || rawTex === TEXTURE_UNITS_V4 ? TEXTURE_UNITS_V4 : (Array.isArray(rawTex) ? mapOwn(rawTex, normalizeTextureEntry) : rawTex);
  const uboBindings = rawUbo === undefined || rawUbo === UBO_BINDINGS_V4 ? UBO_BINDINGS_V4 : (Array.isArray(rawUbo) ? mapOwn(rawUbo, normalizeUboEntry) : rawUbo);
  const passes = rawPasses === undefined || rawPasses === RENDER_GRAPH_V4_PASSES ? RENDER_GRAPH_V4_PASSES : (Array.isArray(rawPasses) ? mapOwn(rawPasses, normalizePassEntry) : rawPasses);

  let vramBudgets = rawVram === undefined ? VRAM_BUDGETS_V4 : rawVram;
  if (isPlainObject(rawVram) && rawVram !== VRAM_BUDGETS_V4) {
    vramBudgets = Object.create(null);
    for (const [k, v] of Object.entries(rawVram)) {
      vramBudgets[k] = normalizeVramBudgetEntry(v);
    }
  }

  return { hardwareLimits, textureUnits, uboBindings, passes, vramBudgets };
}

/**
 * Validate a complete Render Graph v4 contract (DAG acyclicity, pass ordering,
 * 16 texture units, 24 active UBO slots including dedicated slot 19 IblShBlock
 * and stage-disjoint slots 20..23, and 1080p/1440p/4K VRAM budgets incl. v4 IBL/SH).
 *
 * Accepts:
 * - No argument (validates built-in RENDER_GRAPH_V4)
 * - A camelCase graph object (`{ hardwareLimits, textureUnits, uboBindings, passes, vramBudgets }`)
 * - Raw `render_graph_v4.json` shape (`{ hardware_limits, texture_unit_map_0_15, ubo_binding_map_0_23, render_graph_dag, vram_budgets }`)
 * - A bare array of pass definitions (validated against built-in hardware/texture/UBO tables)
 *
 * @param {object | object[]} [graph=RENDER_GRAPH_V4]
 * @param {object} [options]
 * @param {boolean} [options.checkOrder=true] Enforce dependency order < dependent order.
 * @param {boolean} [options.strictReservedUbos=false] Treat any entry in RESERVED_UBO_SLOTS as error.
 * @param {boolean} [options.validateVram=true] Validate VRAM preset tier sums and totals.
 * @returns {{ ok: boolean, errors: object[], warnings: object[], topologicalOrder: string[], stats: object }}
 */
export function validateGraphV4(
  graph = RENDER_GRAPH_V4,
  options = {},
) {
  const opts = isPlainObject(options) ? options : {};
  const rawCheckOrder = ownProp(opts, 'checkOrder');
  const checkOrder = rawCheckOrder !== undefined ? rawCheckOrder : true;
  const rawStrictReservedUbos = ownProp(opts, 'strictReservedUbos');
  const strictReservedUbos = rawStrictReservedUbos !== undefined ? rawStrictReservedUbos : false;
  const rawValidateVram = ownProp(opts, 'validateVram');
  const validateVram = rawValidateVram !== undefined ? rawValidateVram : true;
  const errors = [];
  const warnings = [];
  const normalized = normalizeGraphInput(graph);

  if (!normalized) {
    return {
      ok: false,
      errors: [{ code: 'invalid-graph', message: 'graph must be a non-null plain object or array of passes' }],
      warnings,
      topologicalOrder: [],
      stats: {
        passCount: 0,
        textureUnitCount: 0,
        uboEntryCount: 0,
        activeUboBlocks: 0,
        reservedUboBlocks: 0,
        vramPresetCount: 0,
      },
    };
  }

  const { hardwareLimits, textureUnits, uboBindings, passes, vramBudgets } = normalized;

  // 1. Hardware limits
  let maxTexUnits = MAX_TEXTURE_UNITS;
  let maxUboBindings = MAX_UBO_BINDINGS;
  if (!isPlainObject(hardwareLimits)) {
    errors.push({ code: 'invalid-hardware-limits', message: 'hardwareLimits must be a plain object' });
  } else {
    maxTexUnits = ownProp(hardwareLimits, 'maxTextureImageUnitsGuaranteed');
    maxUboBindings = ownProp(hardwareLimits, 'maxUboBindingsWebgl2Min');
    if (!Number.isInteger(maxTexUnits) || maxTexUnits <= 0 || maxTexUnits > MAX_TEXTURE_UNITS) {
      errors.push({
        code: 'hardware-limit-exceeded',
        field: 'maxTextureImageUnitsGuaranteed',
        value: maxTexUnits,
        limit: MAX_TEXTURE_UNITS,
        message: `maxTextureImageUnitsGuaranteed must be an integer in [1, ${MAX_TEXTURE_UNITS}], got ${safeStr(maxTexUnits)}`,
      });
      maxTexUnits = MAX_TEXTURE_UNITS;
    }
    if (!Number.isInteger(maxUboBindings) || maxUboBindings <= 0 || maxUboBindings > MAX_UBO_BINDINGS) {
      errors.push({
        code: 'hardware-limit-exceeded',
        field: 'maxUboBindingsWebgl2Min',
        value: maxUboBindings,
        limit: MAX_UBO_BINDINGS,
        message: `maxUboBindingsWebgl2Min must be an integer in [1, ${MAX_UBO_BINDINGS}], got ${safeStr(maxUboBindings)}`,
      });
      maxUboBindings = MAX_UBO_BINDINGS;
    }
    if (ownProp(hardwareLimits, 'es3LayoutBindingQualifiersAllowed') === true) {
      errors.push({
        code: 'invalid-es3-layout-binding',
        message: 'GLSL ES 3.00 layout(binding=...) qualifiers are not allowed in WebGL2',
      });
    }
  }

  // 2. Texture unit table (0..15)
  const texByUnit = new Map();
  let textureUnitCount = 0;
  if (!Array.isArray(textureUnits)) {
    errors.push({ code: 'invalid-texture-units', message: 'textureUnits must be an array' });
  } else {
    const texLen = textureUnits.length;
    textureUnitCount = texLen;
    if (texLen !== maxTexUnits) {
      errors.push({
        code: 'texture-unit-count-mismatch',
        count: texLen,
        expected: maxTexUnits,
        message: `Expected ${maxTexUnits} texture units, got ${texLen}`,
      });
    }
    if (texLen > MAX_LIST_LEN) {
      errors.push({
        code: 'list-length-exceeded',
        field: 'textureUnits',
        count: texLen,
        limit: MAX_LIST_LEN,
        message: `textureUnits length ${texLen} exceeds maximum ${MAX_LIST_LEN}`,
      });
    } else {
      const seenResources = new Set();
      for (let i = 0; i < texLen; i++) {
        const slot = ownElem(textureUnits, i);
        const unit = isPlainObject(slot) ? normZero(slot.unit) : normZero(slot);
        if (!isPlainObject(slot) || !Number.isInteger(unit) || unit < 0 || unit >= maxTexUnits) {
          errors.push({
            code: 'texture-unit-out-of-range',
            index: i,
            unit,
            message: `textureUnits[${i}] unit is outside [0, ${maxTexUnits - 1}]`,
          });
          continue;
        }
        if (texByUnit.has(unit)) {
          errors.push({
            code: 'texture-unit-duplicate',
            unit,
            message: `Duplicate texture unit entry for unit ${unit}`,
          });
          continue;
        }
        if (typeof slot.canonicalResource !== 'string' || !slot.canonicalResource) {
          errors.push({
            code: 'texture-unit-invalid-resource',
            unit,
            message: `Texture unit ${unit} must declare a non-empty canonicalResource`,
          });
        } else if (seenResources.has(slot.canonicalResource)) {
          errors.push({
            code: 'texture-unit-duplicate-resource',
            unit,
            resource: slot.canonicalResource,
            message: `Duplicate canonicalResource "${slot.canonicalResource}" across texture units`,
          });
        } else {
          seenResources.add(slot.canonicalResource);
        }
        const samplerTypes = slot.samplerTypes;
        const stLen = Array.isArray(samplerTypes) ? samplerTypes.length : 0;
        let validSamplerTypes = Array.isArray(samplerTypes) && stLen > 0 && stLen <= MAX_LIST_LEN;
        if (validSamplerTypes) {
          for (let si = 0; si < stLen; si++) {
            const stVal = ownElem(samplerTypes, si);
            if (typeof stVal !== 'string' || !stVal.trim()) {
              validSamplerTypes = false;
              break;
            }
          }
        }
        if (!validSamplerTypes) {
          errors.push({
            code: 'texture-unit-invalid-sampler-types',
            unit,
            message: `Texture unit ${unit} must declare a non-empty samplerTypes array`,
          });
        }
        texByUnit.set(unit, slot);
      }
    }
  }

  // 3. UBO binding table (0..23)
  const uboBySlot = new Map();
  const uboByName = new Map();
  let activeUboBlocks = 0;
  let reservedUboBlocks = 0;
  let uboEntryCount = 0;
  if (!Array.isArray(uboBindings)) {
    errors.push({ code: 'invalid-ubo-bindings', message: 'uboBindings must be an array' });
  } else {
    const uboLen = uboBindings.length;
    uboEntryCount = uboLen;
    if (uboLen > MAX_LIST_LEN) {
      errors.push({
        code: 'list-length-exceeded',
        field: 'uboBindings',
        count: uboLen,
        limit: MAX_LIST_LEN,
        message: `uboBindings length ${uboLen} exceeds maximum ${MAX_LIST_LEN}`,
      });
    } else {
    for (let i = 0; i < uboLen; i++) {
      const entry = ownElem(uboBindings, i);
      if (!isPlainObject(entry)) {
        errors.push({ code: 'invalid-ubo-entry', index: i, message: `uboBindings[${i}] must be a plain object` });
        continue;
      }
      const rawEntry = entry;
      const binding = normZero(ownProp(rawEntry, 'binding'));
      const blockName = ownProp(rawEntry, 'blockName');
      const sizeBytes = ownProp(rawEntry, 'sizeBytes');
      const vec4Slots = ownProp(rawEntry, 'vec4Slots');
      const layout = ownProp(rawEntry, 'layout');
      const status = ownProp(rawEntry, 'status');
      const aliasingMode = ownProp(rawEntry, 'aliasingMode');
      if (!Number.isInteger(binding) || binding < 0 || binding >= maxUboBindings) {
        errors.push({
          code: 'ubo-binding-out-of-range',
          binding,
          blockName: blockName ?? null,
          message: `UBO binding ${safeStr(binding)} is outside [0, ${maxUboBindings - 1}]`,
        });
        continue;
      }
      if (typeof blockName !== 'string' || !blockName) {
        errors.push({ code: 'ubo-invalid-name', binding, message: `UBO entry at binding ${binding} missing blockName` });
        continue;
      }
      if (uboByName.has(blockName)) {
        errors.push({
          code: 'ubo-duplicate-block',
          binding,
          blockName,
          message: `Duplicate UBO block name "${blockName}"`,
        });
        continue;
      }
      if (layout !== 'std140') {
        errors.push({
          code: 'ubo-invalid-layout',
          binding,
          blockName,
          layout,
          message: `UBO block "${blockName}" must use std140 layout, got ${safeStr(layout)}`,
        });
      }
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes % 16 !== 0) {
        errors.push({
          code: 'ubo-invalid-size',
          binding,
          blockName,
          sizeBytes,
          message: `UBO block "${blockName}" sizeBytes must be a positive multiple of 16, got ${safeStr(sizeBytes)}`,
        });
      } else if (vec4Slots !== undefined && (!Number.isSafeInteger(vec4Slots) || vec4Slots * 16 !== sizeBytes)) {
        errors.push({
          code: 'ubo-size-mismatch',
          binding,
          blockName,
          sizeBytes,
          vec4Slots,
          message: `UBO block "${blockName}" vec4Slots (${safeStr(vec4Slots)}) * 16 != sizeBytes (${sizeBytes})`,
        });
      }

      if (status === 'active') activeUboBlocks++;
      else reservedUboBlocks++;

      if (!uboBySlot.has(binding)) uboBySlot.set(binding, []);
      uboBySlot.get(binding).push(entry);
      uboByName.set(blockName, entry);

      if (aliasingMode === 'dedicated' && uboBySlot.get(binding).length > 1) {
        errors.push({
          code: 'ubo-dedicated-collision',
          binding,
          blockName,
          message: `Dedicated UBO slot ${binding} cannot hold multiple blocks (conflict on "${blockName}")`,
        });
      }
      if (aliasingMode === 'stage_disjoint') {
        const entryPasses = ownProp(entry, 'passes');
        const epLen = Array.isArray(entryPasses) ? entryPasses.length : 0;
        let hasValidPasses = Array.isArray(entryPasses) && epLen > 0 && epLen <= MAX_LIST_LEN;
        if (hasValidPasses) {
          for (let pi = 0; pi < epLen; pi++) {
            const epVal = ownElem(entryPasses, pi);
            if (typeof epVal !== 'string' || epVal.length === 0) {
              hasValidPasses = false;
              break;
            }
          }
        }
        if (!hasValidPasses) {
          errors.push({
            code: 'ubo-stage-disjoint-invalid-passes',
            binding,
            blockName,
            message: `Stage-disjoint UBO "${blockName}" (slot ${binding}) must declare a non-empty array of pass ID strings`,
          });
        }
      }
    }

    for (const [binding, list] of uboBySlot.entries()) {
      if (list.length > 1) {
        const allDisjoint = list.every((e) => e.aliasingMode === 'stage_disjoint');
        if (!allDisjoint) {
          errors.push({
            code: 'ubo-slot-aliasing-conflict',
            binding,
            blocks: list.map((e) => e.blockName),
            message: `UBO slot ${binding} has multiple blocks that are not all marked stage_disjoint`,
          });
        } else {
          const passOwners = new Map();
          for (const entry of list) {
            const entryPasses = ownProp(entry, 'passes');
            if (!Array.isArray(entryPasses)) continue;
            const epLen = entryPasses.length;
            if (epLen === 0 || epLen > MAX_LIST_LEN) continue;
            const seenInEntry = new Set();
            for (let pi = 0; pi < epLen; pi++) {
              if (!Object.hasOwn(entryPasses, pi)) continue;
              const passId = entryPasses[pi];
              if (typeof passId !== 'string' || !passId || seenInEntry.has(passId)) continue;
              seenInEntry.add(passId);
              const existing = passOwners.get(passId);
              if (existing !== undefined) {
                errors.push({
                  code: 'ubo-slot-aliasing-conflict',
                  binding,
                  passId,
                  blocks: [existing, entry.blockName],
                  message: `UBO slot ${binding} has stage_disjoint blocks "${existing}" and "${entry.blockName}" sharing pass "${passId}"`,
                });
              } else {
                passOwners.set(passId, entry.blockName);
              }
            }
          }
        }
      }
    }
    }
  }

  // 4. DAG passes: uniqueness, dependencies, acyclicity, order, texture/UBO bindings
  let topologicalOrder = [];
  let passCount = 0;
  const passById = new Map();

  if (!Array.isArray(passes)) {
    errors.push({ code: 'invalid-passes', message: 'passes must be an array' });
  } else if (passes.length > MAX_LIST_LEN) {
    passCount = passes.length;
    errors.push({
      code: 'list-length-exceeded',
      field: 'passes',
      count: passCount,
      limit: MAX_LIST_LEN,
      message: `passes length ${passCount} exceeds maximum ${MAX_LIST_LEN}`,
    });
  } else {
    passCount = passes.length;
    for (let i = 0; i < passCount; i++) {
      const pass = ownElem(passes, i);
      if (!isPlainObject(pass) || typeof pass.id !== 'string' || !pass.id) {
        errors.push({
          code: 'invalid-pass',
          index: i,
          message: `passes[${i}] must be a plain object with a non-empty string id`,
        });
        continue;
      }
      if (passById.has(pass.id)) {
        errors.push({
          code: 'duplicate-pass-id',
          passId: pass.id,
          message: `Duplicate pass id "${pass.id}"`,
        });
        continue;
      }
      passById.set(pass.id, pass);
    }

    const indegree = new Map();
    const dependents = new Map();
    for (const id of passById.keys()) {
      indegree.set(id, 0);
      dependents.set(id, []);
    }

    for (const [id, pass] of passById.entries()) {
      const passOrder = normZero(ownProp(pass, 'order'));
      if (passOrder !== undefined && !Number.isSafeInteger(passOrder)) {
        errors.push({
          code: 'invalid-pass-order',
          passId: id,
          order: passOrder,
          message: `Pass "${id}" order must be an integer, got ${safeStr(passOrder)}`,
        });
      }
      const deps = ownProp(pass, 'dependsOn') ?? [];
      if (!Array.isArray(deps)) {
        errors.push({
          code: 'invalid-depends-on',
          passId: id,
          message: `Pass "${id}" dependsOn must be an array`,
        });
      } else {
        const depsLen = deps.length;
        if (depsLen > MAX_LIST_LEN) {
          errors.push({
            code: 'list-length-exceeded',
            passId: id,
            field: 'dependsOn',
            count: depsLen,
            limit: MAX_LIST_LEN,
            message: `Pass "${id}" dependsOn length ${depsLen} exceeds maximum ${MAX_LIST_LEN}`,
          });
        } else {
          const seenDeps = new Set();
          for (let di = 0; di < depsLen; di++) {
            const dep = ownElem(deps, di);
            if (typeof dep !== 'string' || !passById.has(dep)) {
              errors.push({
                code: 'missing-dependency',
                passId: id,
                dependency: dep,
                message: `Pass "${id}" depends on missing pass "${safeStr(dep)}"`,
              });
              continue;
            }
            if (dep === id) {
              errors.push({
                code: 'self-dependency',
                passId: id,
                message: `Pass "${id}" cannot depend on itself`,
              });
              continue;
            }
            if (seenDeps.has(dep)) {
              warnings.push({
                code: 'duplicate-dependency',
                passId: id,
                dependency: dep,
                message: `Pass "${id}" lists dependency "${dep}" more than once`,
              });
              continue;
            }
            seenDeps.add(dep);
            dependents.get(dep).push(id);
            indegree.set(id, indegree.get(id) + 1);

            if (checkOrder) {
              const depPass = passById.get(dep);
              const normOrder = normZero(pass.order);
              const normDepOrder = normZero(depPass.order);
              if (
                Number.isInteger(normOrder) &&
                Number.isInteger(normDepOrder) &&
                normDepOrder >= normOrder
              ) {
                errors.push({
                  code: 'dependency-order-violation',
                  passId: id,
                  order: normOrder,
                  dependency: dep,
                  dependencyOrder: normDepOrder,
                  message: `Pass "${id}" (order ${normOrder}) depends on "${dep}" (order ${normDepOrder})`,
                });
              }
            }
          }
        }
      }

      const seenUnits = new Map();
      const checkTex = (rawUnit, source, resource, rawSamplerType) => {
        const unit = normZero(rawUnit);
        if (!Number.isInteger(unit) || unit < 0 || unit >= maxTexUnits) {
          errors.push({
            code: 'texture-unit-out-of-range',
            passId: id,
            unit,
            source,
            message: `Pass "${id}" ${source} unit ${safeStr(unit)} is outside [0, ${maxTexUnits - 1}]`,
          });
          return;
        }
        const slotDef = texByUnit.get(unit);
        const samplerTypes = parseSamplerTypes(rawSamplerType);
        if (samplerTypes !== null && slotDef && Array.isArray(slotDef.samplerTypes)) {
          const bad = samplerTypes.filter((t) => !includesOwn(slotDef.samplerTypes, t));
          if (samplerTypes.length === 0 || bad.length > 0) {
              errors.push({
                code: 'sampler-type-conflict',
                passId: id,
                unit,
                samplerType: rawSamplerType,
                allowedTypes: [...slotDef.samplerTypes],
                source,
                message: `Pass "${id}" unit ${unit} expects ${slotDef.samplerTypes.join('|')}, got ${safeStr(rawSamplerType)}`,
              });
          }
        }
        if (seenUnits.has(unit)) {
          errors.push({
            code: 'texture-unit-collision',
            passId: id,
            unit,
            source,
            message: `Pass "${id}" binds texture unit ${unit} more than once`,
          });
          return;
        }
        seenUnits.set(unit, resource ?? null);
        if (slotDef && typeof resource === 'string' && resource !== slotDef.canonicalResource) {
          warnings.push({
            code: 'resource-alias',
            passId: id,
            unit,
            resource,
            canonicalResource: slotDef.canonicalResource,
            message: `Pass "${id}" unit ${unit} binds "${resource}" (canonical: "${slotDef.canonicalResource}")`,
          });
        }
      };

      const passInputs = ownProp(pass, 'inputs');
      if (passInputs !== undefined) {
        if (!isPlainObject(passInputs)) {
          errors.push({ code: 'invalid-field', passId: id, field: 'inputs', message: `Pass "${id}" inputs must be a plain object` });
        } else {
          for (const [key, value] of Object.entries(passInputs)) {
            if (!UINT_KEY_RE.test(key)) {
              errors.push({
                code: 'texture-unit-out-of-range',
                passId: id,
                unit: key,
                source: 'inputs',
                message: `Pass "${id}" inputs key "${key}" is not a valid non-negative integer`,
              });
              continue;
            }
            const parsedUnit = Number(key);
            const unit = Number.isSafeInteger(parsedUnit) ? normZero(parsedUnit) : key;
            if (isPlainObject(value)) {
              checkTex(unit, 'inputs', ownProp(value, 'resource'), pickField(value, 'samplerType', 'glsl_type'));
            } else {
              checkTex(unit, 'inputs', value, undefined);
            }
          }
        }
      }

      const passTextures = ownProp(pass, 'textures');
      if (passTextures !== undefined) {
        if (!Array.isArray(passTextures)) {
          errors.push({ code: 'invalid-field', passId: id, field: 'textures', message: `Pass "${id}" textures must be an array` });
        } else {
          const ptLen = passTextures.length;
          if (ptLen > MAX_LIST_LEN) {
            errors.push({
              code: 'list-length-exceeded',
              passId: id,
              field: 'textures',
              count: ptLen,
              limit: MAX_LIST_LEN,
              message: `Pass "${id}" textures length ${ptLen} exceeds maximum ${MAX_LIST_LEN}`,
            });
          } else {
            for (let idx = 0; idx < ptLen; idx++) {
              const t = ownElem(passTextures, idx);
              if (!isPlainObject(t)) checkTex(t, `textures[${idx}]`, null, undefined);
              else checkTex(ownProp(t, 'unit'), `textures[${idx}]`, ownProp(t, 'resource'), pickField(t, 'samplerType', 'glsl_type'));
            }
          }
        }
      }

      const passSamplers = ownProp(pass, 'samplers');
      if (passSamplers !== undefined) {
        if (!Array.isArray(passSamplers)) {
          errors.push({ code: 'invalid-field', passId: id, field: 'samplers', message: `Pass "${id}" samplers must be an array` });
        } else {
          const psLen = passSamplers.length;
          if (psLen > MAX_LIST_LEN) {
            errors.push({
              code: 'list-length-exceeded',
              passId: id,
              field: 'samplers',
              count: psLen,
              limit: MAX_LIST_LEN,
              message: `Pass "${id}" samplers length ${psLen} exceeds maximum ${MAX_LIST_LEN}`,
            });
          } else {
            for (let idx = 0; idx < psLen; idx++) {
              const s = ownElem(passSamplers, idx);
              if (!isPlainObject(s)) checkTex(s, `samplers[${idx}]`, null, undefined);
              else checkTex(pickField(s, 'unit', 'composite_unit'), `samplers[${idx}]`, pickField(s, 'resource', 'shared_resource'), pickField(s, 'samplerType', 'glsl_type'));
            }
          }
        }
      }

      const ubos = ownProp(pass, 'ubos') ?? [];
      const uboBlocks = ownProp(pass, 'uboBlocks');
      if (!Array.isArray(ubos)) {
        errors.push({ code: 'invalid-field', passId: id, field: 'ubos', message: `Pass "${id}" ubos must be an array` });
      } else {
        const ubosLen = ubos.length;
        const uboBlocksLen = Array.isArray(uboBlocks) ? uboBlocks.length : null;
        if (uboBlocks !== undefined) {
          if (uboBlocksLen === null || uboBlocksLen !== ubosLen) {
            errors.push({
              code: 'ubo-block-count-mismatch',
              passId: id,
              ubosCount: ubosLen,
              uboBlocksCount: uboBlocksLen,
              message: `Pass "${id}" ubos and uboBlocks arrays must have equal length`,
            });
          }
        }
        if (ubosLen > MAX_LIST_LEN) {
          errors.push({
            code: 'list-length-exceeded',
            passId: id,
            field: 'ubos',
            count: ubosLen,
            limit: MAX_LIST_LEN,
            message: `Pass "${id}" ubos length ${ubosLen} exceeds maximum ${MAX_LIST_LEN}`,
          });
        } else {
        const seenUbos = new Set();
        for (let idx = 0; idx < ubosLen; idx++) {
          const rawEntry = ownElem(ubos, idx);
          const binding = normZero(isPlainObject(rawEntry) ? ownProp(rawEntry, 'binding') : rawEntry);
          const rawBlockFromArray = uboBlocksLen !== null && idx < uboBlocksLen ? ownElem(uboBlocks, idx) : undefined;
          const blockName = isPlainObject(rawEntry)
            ? (pickField(rawEntry, 'blockName', 'block_name') ?? null)
            : (typeof rawBlockFromArray === 'string' ? rawBlockFromArray : null);

          if (!Number.isInteger(binding) || binding < 0 || binding >= maxUboBindings) {
            errors.push({
              code: 'ubo-binding-out-of-range',
              passId: id,
              binding,
              blockName,
              message: `Pass "${id}" UBO binding ${safeStr(binding)} is outside [0, ${maxUboBindings - 1}]`,
            });
            continue;
          }
          if (seenUbos.has(binding)) {
            errors.push({
              code: 'ubo-binding-collision',
              passId: id,
              binding,
              blockName,
              message: `Pass "${id}" binds UBO slot ${binding} more than once`,
            });
            continue;
          }
          seenUbos.add(binding);

          if (RESERVED_UBO_SLOTS.includes(binding)) {
            const issue = {
              code: 'ubo-binding-reserved',
              passId: id,
              binding,
              blockName,
              message: `Pass "${id}" actively binds reserved UBO slot ${binding}`,
            };
            if (strictReservedUbos) errors.push(issue);
            else warnings.push(issue);
          }

          const slotEntries = uboBySlot.get(binding) ?? [];
          if (blockName !== null) {
            const match = slotEntries.find((e) => e.blockName === blockName);
            if (!match) {
              errors.push({
                code: 'ubo-block-mismatch',
                passId: id,
                binding,
                blockName,
                allowedBlockNames: slotEntries.map((e) => e.blockName),
                message: `Pass "${id}" UBO slot ${binding} does not allow block "${safeStr(blockName)}"`,
              });
            } else if (match.aliasingMode === 'stage_disjoint') {
              const rawAllowed = ownProp(match, 'passes');
              const allowedPasses = Array.isArray(rawAllowed) && rawAllowed.length <= MAX_LIST_LEN ? rawAllowed : [];
              if (allowedPasses.length === 0 || !includesOwn(allowedPasses, id)) {
                errors.push({
                  code: 'ubo-stage-disjoint-violation',
                  passId: id,
                  binding,
                  blockName,
                  allowedPasses: [...allowedPasses],
                  message: `Stage-disjoint UBO "${blockName}" (slot ${binding}) is not assigned to pass "${id}"`,
                });
              }
            }
          } else if (
            slotEntries.length > 0 &&
            slotEntries.every((e) => e.aliasingMode === 'stage_disjoint' && (!Array.isArray(ownProp(e, 'passes')) || !includesOwn(e.passes, id)))
          ) {
            errors.push({
              code: 'ubo-stage-disjoint-violation',
              passId: id,
              binding,
              blockName: null,
              allowedPasses: slotEntries.flatMap((e) => {
                const ep = ownProp(e, 'passes');
                return Array.isArray(ep) && ep.length <= MAX_LIST_LEN ? ep : [];
              }),
              message: `Stage-disjoint UBO slot ${binding} is not assigned to pass "${id}"`,
            });
          }
        }
        }
      }
    }

    // Kahn's topological sort via binary min-heap (O((V + E) log V), ordered by pass.order then id)
    const orderById = new Map();
    for (const [id, pass] of passById.entries()) {
      const o = pass && Object.hasOwn(pass, 'order') ? pass.order : undefined;
      orderById.set(id, typeof o === 'number' && Number.isFinite(o) ? o : 0);
    }
    const cmpIds = (a, b) => {
      const oa = orderById.get(a);
      const ob = orderById.get(b);
      if (oa !== ob) return oa < ob ? -1 : 1;
      const d = a.localeCompare(b);
      return d !== 0 ? d : a < b ? -1 : a > b ? 1 : 0;
    };
    const heap = [];
    const heapPush = (id) => {
      let i = heap.length;
      heap.push(id);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (cmpIds(heap[i], heap[parent]) >= 0) break;
        const tmp = heap[i];
        heap[i] = heap[parent];
        heap[parent] = tmp;
        i = parent;
      }
    };
    const heapPop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        const n = heap.length;
        for (;;) {
          const left = i * 2 + 1;
          const right = left + 1;
          let smallest = i;
          if (left < n && cmpIds(heap[left], heap[smallest]) < 0) smallest = left;
          if (right < n && cmpIds(heap[right], heap[smallest]) < 0) smallest = right;
          if (smallest === i) break;
          const tmp = heap[i];
          heap[i] = heap[smallest];
          heap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    };
    for (const [id, deg] of indegree.entries()) {
      if (deg === 0) heapPush(id);
    }

    while (heap.length > 0) {
      const current = heapPop();
      topologicalOrder.push(current);
      for (const next of dependents.get(current)) {
        const nd = indegree.get(next) - 1;
        indegree.set(next, nd);
        if (nd === 0) heapPush(next);
      }
    }

    if (topologicalOrder.length !== passById.size) {
      const cycleNodes = [];
      for (const [id, deg] of indegree.entries()) {
        if (deg > 0) cycleNodes.push(id);
      }
      errors.push({
        code: 'cycle-detected',
        cycleNodes,
        message: `Render-graph DAG contains a cycle involving: ${cycleNodes.join(', ')}`,
      });
    }
  }

  // 5. VRAM budgets
  let vramPresetCount = 0;
  if (validateVram) {
    if (!isPlainObject(vramBudgets)) {
      errors.push({ code: 'invalid-vram-budgets', message: 'vramBudgets must be a plain object' });
    } else {
      const keys = Object.keys(vramBudgets);
      vramPresetCount = keys.length;
      for (const preset of keys) {
        const budget = vramBudgets[preset];
        if (!isPlainObject(budget)) {
          errors.push({ code: 'invalid-vram-preset', preset, message: `VRAM preset "${preset}" must be a plain object` });
          continue;
        }
        if (!Number.isSafeInteger(budget.width) || budget.width <= 0 || !Number.isSafeInteger(budget.height) || budget.height <= 0) {
          errors.push({ code: 'invalid-vram-dimensions', preset, message: `VRAM preset "${preset}" has invalid dimensions` });
        }
        const targets = ownProp(budget, 'targets');
        if (!Array.isArray(targets)) {
          errors.push({ code: 'invalid-vram-targets', preset, message: `VRAM preset "${preset}" targets must be an array` });
          continue;
        }
        const targetsLen = targets.length;
        if (targetsLen > MAX_LIST_LEN) {
          errors.push({
            code: 'list-length-exceeded',
            preset,
            field: 'targets',
            count: targetsLen,
            limit: MAX_LIST_LEN,
            message: `VRAM preset "${preset}" targets length ${targetsLen} exceeds maximum ${MAX_LIST_LEN}`,
          });
          continue;
        }
        let coreSum = 0;
        let optV2Sum = 0;
        let optV3RtSum = 0;
        let optV3AssetSum = 0;
        let optV4IblSum = 0;
        let sumOverflow = false;
        const addSafe = (acc, val) => {
          const next = acc + val;
          if (!Number.isSafeInteger(next)) {
            sumOverflow = true;
            return acc;
          }
          return next;
        };
        for (let ti = 0; ti < targetsLen; ti++) {
          const t = ownElem(targets, ti);
          const tBytes = isPlainObject(t) ? ownProp(t, 'bytes') : undefined;
          if (!isPlainObject(t) || !Number.isSafeInteger(tBytes) || tBytes < 0) {
            errors.push({
              code: 'invalid-vram-target',
              preset,
              target: isPlainObject(t) ? ownProp(t, 'name') : null,
              message: `VRAM preset "${preset}" contains invalid target byte count`,
            });
            continue;
          }
          const tTier = ownProp(t, 'tier');
          if (tTier === 'core') coreSum = addSafe(coreSum, tBytes);
          else if (tTier === 'optional') optV2Sum = addSafe(optV2Sum, tBytes);
          else if (tTier === 'optional_v3') optV3RtSum = addSafe(optV3RtSum, tBytes);
          else if (tTier === 'optional_v3_asset') optV3AssetSum = addSafe(optV3AssetSum, tBytes);
          else if (tTier === 'optional_v4_ibl_asset') optV4IblSum = addSafe(optV4IblSum, tBytes);
          else {
            const targetName = ownProp(t, 'name');
            warnings.push({
              code: 'unknown-vram-tier',
              preset,
              target: targetName,
              tier: tTier,
              message: `VRAM preset "${preset}" target "${safeStr(targetName)}" has unknown tier "${safeStr(tTier)}"`,
            });
          }
        }
        const rtTotal = addSafe(addSafe(coreSum, optV2Sum), optV3RtSum);
        const fullV3Total = addSafe(rtTotal, optV3AssetSum);
        const fullV4Total = addSafe(fullV3Total, optV4IblSum);
        if (sumOverflow) {
          errors.push({ code: 'vram-sum-overflow', preset, message: `VRAM "${preset}" byte sum exceeds Number.MAX_SAFE_INTEGER` });
        }
        if (coreSum !== budget.coreHdrBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'coreHdrBytes', actual: coreSum, expected: budget.coreHdrBytes, message: `VRAM "${preset}" coreHdrBytes mismatch` });
        }
        if (optV2Sum !== budget.optionalV2NextgenBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'optionalV2NextgenBytes', actual: optV2Sum, expected: budget.optionalV2NextgenBytes, message: `VRAM "${preset}" optionalV2NextgenBytes mismatch` });
        }
        if (optV3RtSum !== budget.optionalV3RtBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'optionalV3RtBytes', actual: optV3RtSum, expected: budget.optionalV3RtBytes, message: `VRAM "${preset}" optionalV3RtBytes mismatch` });
        }
        if (optV3AssetSum !== budget.optionalV3AssetBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'optionalV3AssetBytes', actual: optV3AssetSum, expected: budget.optionalV3AssetBytes, message: `VRAM "${preset}" optionalV3AssetBytes mismatch` });
        }
        if (rtTotal !== budget.totalV3RtBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'totalV3RtBytes', actual: rtTotal, expected: budget.totalV3RtBytes, message: `VRAM "${preset}" totalV3RtBytes mismatch` });
        }
        if (fullV3Total !== budget.totalFullV3Bytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'totalFullV3Bytes', actual: fullV3Total, expected: budget.totalFullV3Bytes, message: `VRAM "${preset}" totalFullV3Bytes mismatch` });
        }
        if (optV4IblSum !== budget.optionalV4IblBytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'optionalV4IblBytes', actual: optV4IblSum, expected: budget.optionalV4IblBytes, message: `VRAM "${preset}" optionalV4IblBytes mismatch` });
        }
        if (fullV4Total !== budget.totalFullV4Bytes) {
          errors.push({ code: 'vram-sum-mismatch', preset, field: 'totalFullV4Bytes', actual: fullV4Total, expected: budget.totalFullV4Bytes, message: `VRAM "${preset}" totalFullV4Bytes mismatch` });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    topologicalOrder,
    stats: {
      passCount,
      textureUnitCount,
      uboEntryCount,
      activeUboBlocks,
      reservedUboBlocks,
      vramPresetCount,
    },
  };
}
