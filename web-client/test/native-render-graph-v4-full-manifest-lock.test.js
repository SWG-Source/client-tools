// Self-contained full-manifest lock test for public/native/render-graph-v4.mjs.
// Cross-checked (0 drifts) against render_graph_v4.json (schema 4.0.0, E5-91),
// RenderGraphV4Bindings.h (E5-105), and RenderGraphV4UboStructs.h (E5-172).
// Locks all 20 modules, 23 passes (order, required/optional, modules, dependsOn,
// resolution, fboFormat, inputs, outputs, ubos, uboBlocks, textures + masks),
// 24 UBO slots, 36 UBO blocks (8,016 B), 16 tex units, 80 pass tex bindings,
// and 3 VRAM presets (32 targets each = 96 targets + IBL tier notes).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODULE_IDS_V4,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  RENDER_GRAPH_V4_SCHEMA_VERSION,
  RENDER_GRAPH_V4_SOURCE_SHA256,
  RENDER_GRAPH_V4_SUPERSEDES,
  RENDER_GRAPH_V4_TARGET_API,
  RENDER_GRAPH_V4_WORKER,
  RESERVED_IN_PROGRESS_MODULES_V4,
  TEXTURE_UNITS_V4,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  VERIFICATION_TOTALS_V4,
  VRAM_BUDGETS_V4,
  VRAM_IBL_TIER_NOTES_E5_54_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

const EXPECTED_MODULE_IDS = Object.freeze([
  "engine_08_river_webgl2",
  "engine_09_terrain_blend_glsl",
  "engine_10_material_psh_glsl",
  "engine_14_csm_webgl2",
  "engine_15_hdr_cas_webgl2",
  "engine_17_gtao_webgl2",
  "engine_19_reflections_webgl2",
  "engine_20_atmosphere_sky_webgl2",
  "engine_22_lights_bloom_webgl2",
  "engine_24_weather_wetness_webgl2",
  "engine_28_water_gerstner_webgl2",
  "engine_25_character_pbr_webgl2",
  "engine_31_volumetric_fog_webgl2",
  "engine_35_aa_upscale_webgl2",
  "engine_36_vfx_decals_webgl2",
  "engine_37_cine_dof_webgl2",
  "engine_42_impostors_grass_webgl2",
  "engine_43_pom_triplanar_webgl2",
  "engine_50_clouds_nightsky_webgl2",
  "engine_54_ibl_sh_webgl2"
]);

const EXPECTED_TEXTURE_UNITS = Object.freeze([
  {"unit": 0, "scope": "pass_local", "canonicalResource": "mat_slot_0", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s0 parity; mutually exclusive per draw/pass."},
  {"unit": 1, "scope": "pass_local", "canonicalResource": "mat_slot_1", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s1 parity; mutually exclusive per draw/pass."},
  {"unit": 2, "scope": "pass_local", "canonicalResource": "mat_slot_2_or_ae_ev", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map2 vs post-only 1x1 ping-pong EV (strictly disjoint stages)."},
  {"unit": 3, "scope": "pass_local", "canonicalResource": "mat_slot_3_or_godray_mask", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map3 vs post-only half-res NGRY mask (strictly disjoint stages)."},
  {"unit": 4, "scope": "pass_local", "canonicalResource": "mat_slot_4_or_planar_mirror", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map4/emissionMap vs Water/Reflections 512x512 planar mirror RT (disjoint stages)."},
  {"unit": 5, "scope": "pass_local", "canonicalResource": "mat_slot_5_or_velocity", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s5 parity."},
  {"unit": 6, "scope": "pass_local", "canonicalResource": "mat_slot_6_or_blue_noise", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s6 parity."},
  {"unit": 7, "scope": "pass_local", "canonicalResource": "mat_slot_7_or_flare", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s7 parity."},
  {"unit": 8, "scope": "global_bus", "canonicalResource": "scene_color_or_macro_noise", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Shared scene color copy / current HDR ping-pong source."},
  {"unit": 9, "scope": "global_bus", "canonicalResource": "scene_depth_or_hiz", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Single blitted GL_DEPTH24_STENCIL8 snapshot (or ms_hiZTexture during E5-19 SSR when hiZEnabled=1)."},
  {"unit": 10, "scope": "global_bus", "canonicalResource": "env_cube", "samplerTypes": ["samplerCube"], "isGlobalBus": true, "isCubeOnly": true, "allowsShadowSampler": false, "notes": "Dedicated samplerCube unit (outdoor riverCube OR interior .pob probe cubemap); never shares with sampler2D."},
  {"unit": 11, "scope": "global_bus", "canonicalResource": "csm_atlas", "samplerTypes": ["sampler2D", "sampler2DShadow"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": true, "notes": "2x2 shadow atlas; compile-time mutually exclusive sampler2D vs sampler2DShadow."},
  {"unit": 12, "scope": "global_bus", "canonicalResource": "csm_cloud_mask", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Optional CSM_USE_CLOUD_TEX mask."},
  {"unit": 13, "scope": "global_bus", "canonicalResource": "gtao_scene_normal", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "MRT1 oNormalRoughness buffer (optional GTAO_HAS_SCENE_NORMAL)."},
  {"unit": 14, "scope": "global_bus", "canonicalResource": "gtao_ao_buffer", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "RGBA8 bentNormal+AO (disjoint read/write across blur/composite)."},
  {"unit": 15, "scope": "global_bus", "canonicalResource": "hdr_bloom_buffer", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Disjoint Dual-Kawase down tap (upsample) or ms_upMipChain[0] (tonemap)."},
]);

const EXPECTED_UBO_SLOTS = Object.freeze({
  "0": [
    "CsmParams"
  ],
  "1": [
    "TerrainBlendParams"
  ],
  "2": [
    "MaterialHdParams"
  ],
  "3": [
    "RiverParams"
  ],
  "4": [
    "GtaoRawParams"
  ],
  "5": [
    "GtaoPostParams"
  ],
  "6": [
    "PostHdrBloomAeParams"
  ],
  "7": [
    "PostTonemapCasParams"
  ],
  "8": [
    "LightBlock"
  ],
  "9": [
    "WeatherBlock"
  ],
  "10": [
    "AtmosphereSkyBlock"
  ],
  "11": [
    "AtmosphereFogBlock"
  ],
  "12": [
    "AtmosphereGodRayBlock"
  ],
  "13": [
    "ReflectionProbeBlock"
  ],
  "14": [
    "ReflectionSsrBlock"
  ],
  "15": [
    "ReflectionPlanarBlock"
  ],
  "16": [
    "ReflectionCameraBlock"
  ],
  "17": [
    "WaterGerstnerParams"
  ],
  "18": [
    "BloomKawaseParams"
  ],
  "19": [
    "IblShBlock"
  ],
  "20": [
    "CloudShadowMaskBlock",
    "CloudSlabBlock",
    "CharacterPbrParams",
    "PomTriplanarBlock",
    "FoliageFrameBlock",
    "VfxFrameBlock",
    "VolFogBlock",
    "AaTemporalParams",
    "CinePostParams"
  ],
  "21": [
    "NightSkyBlock",
    "ImpostorBlock",
    "VfxParticleBlock",
    "CrepuscularGodRayBlock"
  ],
  "22": [
    "GrassBlock",
    "VfxDecalBlock"
  ],
  "23": [
    "CanopyBlock"
  ]
});

const EXPECTED_UBO_BLOCKS = Object.freeze([
  {"binding": 0, "blockName": "CsmParams", "ownerModule": "engine_14_csm_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 512, "vec4Slots": 32, "passes": null, "passMask": 33729},
  {"binding": 1, "blockName": "TerrainBlendParams", "ownerModule": "engine_09_terrain_blend_glsl", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 144, "vec4Slots": 9, "passes": null, "passMask": 64},
  {"binding": 2, "blockName": "MaterialHdParams", "ownerModule": "engine_10_material_psh_glsl", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "reserved_std140_library_host", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": null, "passMask": 1216},
  {"binding": 3, "blockName": "RiverParams", "ownerModule": "engine_08_river_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 960, "vec4Slots": 60, "passes": null, "passMask": 16384},
  {"binding": 4, "blockName": "GtaoRawParams", "ownerModule": "engine_17_gtao_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 336, "vec4Slots": 21, "passes": null, "passMask": 65536},
  {"binding": 5, "blockName": "GtaoPostParams", "ownerModule": "engine_17_gtao_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 80, "vec4Slots": 5, "passes": null, "passMask": 65536},
  {"binding": 6, "blockName": "PostHdrBloomAeParams", "ownerModule": "engine_15_hdr_cas_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": null, "passMask": 4194304},
  {"binding": 7, "blockName": "PostTonemapCasParams", "ownerModule": "engine_15_hdr_cas_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 112, "vec4Slots": 7, "passes": null, "passMask": 4194304},
  {"binding": 8, "blockName": "LightBlock", "ownerModule": "engine_22_lights_bloom_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 544, "vec4Slots": 34, "passes": null, "passMask": 1472},
  {"binding": 9, "blockName": "WeatherBlock", "ownerModule": "engine_24_weather_wetness_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": null, "passMask": 1088},
  {"binding": 10, "blockName": "AtmosphereSkyBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 240, "vec4Slots": 15, "passes": null, "passMask": 16},
  {"binding": 11, "blockName": "AtmosphereFogBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": null, "passMask": 262144},
  {"binding": 12, "blockName": "AtmosphereGodRayBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 96, "vec4Slots": 6, "passes": null, "passMask": 524288},
  {"binding": 13, "blockName": "ReflectionProbeBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 131080},
  {"binding": 14, "blockName": "ReflectionSsrBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 135168},
  {"binding": 15, "blockName": "ReflectionPlanarBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": null, "passMask": 147460},
  {"binding": 16, "blockName": "ReflectionCameraBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": null, "passMask": 131084},
  {"binding": 17, "blockName": "WaterGerstnerParams", "ownerModule": "engine_28_water_gerstner_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 576, "vec4Slots": 36, "passes": null, "passMask": 16384},
  {"binding": 18, "blockName": "BloomKawaseParams", "ownerModule": "engine_22_lights_bloom_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 4194304},
  {"binding": 19, "blockName": "IblShBlock", "ownerModule": "engine_54_ibl_sh_webgl2", "origin": "E5-54_v4", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 256, "vec4Slots": 16, "passes": ["P07_Opaque_World", "P08_Character_Hero_PBR", "P11_Opacity_Alpha", "P17_GTAO"], "passMask": 66752},
  {"binding": 20, "blockName": "CloudShadowMaskBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 48, "vec4Slots": 3, "passes": ["P02_CloudShadowMask"], "passMask": 2},
  {"binding": 20, "blockName": "CloudSlabBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 272, "vec4Slots": 17, "passes": ["P06_Clouds_NightSky"], "passMask": 32},
  {"binding": 21, "blockName": "NightSkyBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 272, "vec4Slots": 17, "passes": ["P06_Clouds_NightSky"], "passMask": 32},
  {"binding": 20, "blockName": "CharacterPbrParams", "ownerModule": "engine_25_character_pbr_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": ["P08_Character_Hero_PBR"], "passMask": 128},
  {"binding": 20, "blockName": "PomTriplanarBlock", "ownerModule": "engine_43_pom_triplanar_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 288, "vec4Slots": 18, "passes": ["P09_POM_Triplanar_Detail"], "passMask": 256},
  {"binding": 20, "blockName": "FoliageFrameBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512},
  {"binding": 21, "blockName": "ImpostorBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 80, "vec4Slots": 5, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512},
  {"binding": 22, "blockName": "GrassBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 400, "vec4Slots": 25, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512},
  {"binding": 23, "blockName": "CanopyBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 48, "vec4Slots": 3, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512},
  {"binding": 20, "blockName": "VfxFrameBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 192, "vec4Slots": 12, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192},
  {"binding": 21, "blockName": "VfxParticleBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192},
  {"binding": 22, "blockName": "VfxDecalBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 192, "vec4Slots": 12, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192},
  {"binding": 20, "blockName": "VolFogBlock", "ownerModule": "engine_31_volumetric_fog_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 368, "vec4Slots": 23, "passes": ["P19_AerialFog_VolFog"], "passMask": 262144},
  {"binding": 21, "blockName": "CrepuscularGodRayBlock", "ownerModule": "engine_31_volumetric_fog_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 112, "vec4Slots": 7, "passes": ["P20_GodRays"], "passMask": 524288},
  {"binding": 20, "blockName": "AaTemporalParams", "ownerModule": "engine_35_aa_upscale_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 144, "vec4Slots": 9, "passes": ["P21_AA_Temporal_FXAA"], "passMask": 1048576},
  {"binding": 20, "blockName": "CinePostParams", "ownerModule": "engine_37_cine_dof_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": ["P22_Cine_DoF_MotionBlur_Flare"], "passMask": 2097152},
]);

const EXPECTED_PASSES = Object.freeze([
  {"id": "P01_CSM_ShadowAtlas", "order": 1, "optional": false, "required": true, "modules": ["engine_14_csm_webgl2"], "dependsOn": [], "resolution": "2x2 atlas (2048x2048; opt 4096x4096)", "fboFormat": "R32F (or DEPTH24/RGBA8)", "inputs": {}, "outputs": ["csm_atlas"], "ubos": [0], "uboBlocks": ["CsmParams"], "textures": [], "activeUboSlotMask": 1, "reservedUboSlotMask": 0, "texInputMask": 0},
  {"id": "P02_CloudShadowMask", "order": 2, "optional": true, "required": false, "modules": ["engine_50_clouds_nightsky_webgl2"], "dependsOn": [], "resolution": "512x512 (opt 256x256)", "fboFormat": "RGBA8 (or R8)", "inputs": {}, "outputs": ["csm_cloud_mask"], "ubos": [20], "uboBlocks": ["CloudShadowMaskBlock"], "textures": [], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 0},
  {"id": "P03_PlanarMirror_Prepass", "order": 3, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "dependsOn": [], "resolution": "fixed 512x512", "fboFormat": "RGBA16F + DEPTH24 (fb RGBA8)", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1"}, "outputs": ["ms_planarWaterTexture"], "ubos": [15, 16], "uboBlocks": ["ReflectionPlanarBlock", "ReflectionCameraBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"]], "activeUboSlotMask": 98304, "reservedUboSlotMask": 0, "texInputMask": 3},
  {"id": "P04_PobProbe_Amortized", "order": 4, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "dependsOn": [], "resolution": "16x 256x256x6x9-mip (1 face/frame)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0"}, "outputs": ["pob_cell_cubemaps"], "ubos": [13, 16], "uboBlocks": ["ReflectionProbeBlock", "ReflectionCameraBlock"], "textures": [[0, "mat_slot_0"]], "activeUboSlotMask": 73728, "reservedUboSlotMask": 0, "texInputMask": 1},
  {"id": "P05_Sky_Atmosphere", "order": 5, "optional": false, "required": true, "modules": ["engine_20_atmosphere_sky_webgl2"], "dependsOn": [], "resolution": "full", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0"}, "outputs": ["scene_hdr_a"], "ubos": [10], "uboBlocks": ["AtmosphereSkyBlock"], "textures": [[0, "mat_slot_0"]], "activeUboSlotMask": 1024, "reservedUboSlotMask": 0, "texInputMask": 1},
  {"id": "P06_Clouds_NightSky", "order": 6, "optional": true, "required": false, "modules": ["engine_50_clouds_nightsky_webgl2"], "dependsOn": ["P05_Sky_Atmosphere"], "resolution": "half (clouds) + full (night sky / composite)", "fboFormat": "RGBA16F (GL_ONE, GL_ONE_MINUS_SRC_ALPHA; fb RGBA8)", "inputs": {"0": "mat_slot_0"}, "outputs": ["volumetric_clouds_rt", "scene_hdr_a"], "ubos": [20, 21], "uboBlocks": ["CloudSlabBlock", "NightSkyBlock"], "textures": [[0, "mat_slot_0"]], "activeUboSlotMask": 3145728, "reservedUboSlotMask": 0, "texInputMask": 1},
  {"id": "P07_Opaque_World", "order": 7, "optional": false, "required": true, "modules": ["engine_09_terrain_blend_glsl", "engine_10_material_psh_glsl", "engine_22_lights_bloom_webgl2", "engine_24_weather_wetness_webgl2", "engine_54_ibl_sh_webgl2"], "dependsOn": ["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P04_PobProbe_Amortized", "P06_Clouds_NightSky"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + opt MRT2 RG16F (velocity) + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "10": "env_cube", "11": "csm_atlas", "12": "csm_cloud_mask"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil", "scene_velocity"], "ubos": [0, 1, 2, 8, 9, 19], "uboBlocks": ["CsmParams", "TerrainBlendParams", "MaterialHdParams", "LightBlock", "WeatherBlock", "IblShBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [10, "env_cube"], [11, "csm_atlas"], [12, "csm_cloud_mask"]], "activeUboSlotMask": 525063, "reservedUboSlotMask": 0, "texInputMask": 7423},
  {"id": "P08_Character_Hero_PBR", "order": 8, "optional": true, "required": false, "modules": ["engine_25_character_pbr_webgl2", "engine_54_ibl_sh_webgl2"], "dependsOn": ["P07_Opaque_World"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + D24S8 (0 extra LUT samplers; ps[8..15])", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "10": "env_cube", "11": "csm_atlas"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"], "ubos": [0, 2, 8, 20, 19], "uboBlocks": ["CsmParams", "MaterialHdParams", "LightBlock", "CharacterPbrParams", "IblShBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [10, "env_cube"], [11, "csm_atlas"]], "activeUboSlotMask": 1573125, "reservedUboSlotMask": 0, "texInputMask": 3075},
  {"id": "P09_POM_Triplanar_Detail", "order": 9, "optional": true, "required": false, "modules": ["engine_43_pom_triplanar_webgl2"], "dependsOn": ["P07_Opaque_World"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "14": "gtao_ao_buffer"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"], "ubos": [0, 8, 20], "uboBlocks": ["CsmParams", "LightBlock", "PomTriplanarBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [8, "scene_color_or_macro_noise"], [14, "gtao_ao_buffer"]], "activeUboSlotMask": 1048833, "reservedUboSlotMask": 0, "texInputMask": 16895},
  {"id": "P10_Foliage_Impostors_Grass", "order": 10, "optional": true, "required": false, "modules": ["engine_42_impostors_grass_webgl2"], "dependsOn": ["P07_Opaque_World"], "resolution": "full (instanced alpha-cutout / Bayer dither)", "fboFormat": "RGBA16F + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "11": "csm_atlas"}, "outputs": ["scene_hdr_a", "primary_depth_stencil"], "ubos": [0, 20, 21, 22, 23], "uboBlocks": ["CsmParams", "FoliageFrameBlock", "ImpostorBlock", "GrassBlock", "CanopyBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [11, "csm_atlas"]], "activeUboSlotMask": 15728641, "reservedUboSlotMask": 0, "texInputMask": 2055},
  {"id": "P11_Opacity_Alpha", "order": 11, "optional": false, "required": true, "modules": ["engine_10_material_psh_glsl", "engine_24_weather_wetness_webgl2", "engine_54_ibl_sh_webgl2"], "dependsOn": ["P08_Character_Hero_PBR", "P09_POM_Triplanar_Detail", "P10_Foliage_Impostors_Grass"], "resolution": "full", "fboFormat": "RGBA16F + D24S8 (P0 SWG_GL07_OPACITY)", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror", "10": "env_cube"}, "outputs": ["scene_hdr_a", "primary_depth_stencil"], "ubos": [2, 8, 9, 19], "uboBlocks": ["MaterialHdParams", "LightBlock", "WeatherBlock", "IblShBlock"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [4, "mat_slot_4_or_planar_mirror"], [10, "env_cube"]], "activeUboSlotMask": 525060, "reservedUboSlotMask": 0, "texInputMask": 1043},
  {"id": "P12_SceneSnapshot_Blit", "order": 12, "optional": false, "required": true, "modules": ["engine_08_river_webgl2", "engine_14_csm_webgl2", "engine_17_gtao_webgl2", "engine_19_reflections_webgl2", "engine_20_atmosphere_sky_webgl2", "engine_28_water_gerstner_webgl2", "engine_31_volumetric_fog_webgl2", "engine_36_vfx_decals_webgl2"], "dependsOn": ["P11_Opacity_Alpha"], "resolution": "full (+ optional half depth)", "fboFormat": "RGBA16F copy + DEPTH24_STENCIL8 blit (+ opt R32F half-depth)", "inputs": {}, "outputs": ["scene_color_copy", "scene_depth_snapshot", "half_depth_copy"], "ubos": [], "uboBlocks": [], "textures": [], "activeUboSlotMask": 0, "reservedUboSlotMask": 0, "texInputMask": 0},
  {"id": "P13_HiZ_Pyramid", "order": 13, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "dependsOn": ["P12_SceneSnapshot_Blit"], "resolution": "half 6-mip pyramid", "fboFormat": "RGBA32F (fb RGBA16F)", "inputs": {"9": "scene_depth_or_hiz"}, "outputs": ["ms_hiZTexture"], "ubos": [14], "uboBlocks": ["ReflectionSsrBlock"], "textures": [[9, "scene_depth_or_hiz"]], "activeUboSlotMask": 16384, "reservedUboSlotMask": 0, "texInputMask": 512},
  {"id": "P14_VFX_Particles_Decals", "order": 14, "optional": true, "required": false, "modules": ["engine_36_vfx_decals_webgl2"], "dependsOn": ["P12_SceneSnapshot_Blit"], "resolution": "full (OBB decals + soft billboards + LOD cutout)", "fboFormat": "RGBA16F (alpha/additive blend, depth-read)", "inputs": {"0": "mat_slot_0", "9": "scene_depth_or_hiz", "13": "gtao_scene_normal"}, "outputs": ["scene_hdr_a"], "ubos": [20, 21, 22], "uboBlocks": ["VfxFrameBlock", "VfxParticleBlock", "VfxDecalBlock"], "textures": [[0, "mat_slot_0"], [9, "scene_depth_or_hiz"], [13, "gtao_scene_normal"]], "activeUboSlotMask": 7340032, "reservedUboSlotMask": 0, "texInputMask": 8705},
  {"id": "P15_Water_River_Gerstner", "order": 15, "optional": false, "required": true, "modules": ["engine_08_river_webgl2", "engine_28_water_gerstner_webgl2"], "dependsOn": ["P03_PlanarMirror_Prepass", "P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit"], "resolution": "full", "fboFormat": "RGBA16F + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}, "outputs": ["scene_hdr_a"], "ubos": [3, 15, 17], "uboBlocks": ["RiverParams", "ReflectionPlanarBlock", "WaterGerstnerParams"], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [10, "env_cube"]], "activeUboSlotMask": 163848, "reservedUboSlotMask": 0, "texInputMask": 1811},
  {"id": "P16_CSM_Composite", "order": 16, "optional": false, "required": true, "modules": ["engine_14_csm_webgl2"], "dependsOn": ["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P12_SceneSnapshot_Blit", "P14_VFX_Particles_Decals", "P15_Water_River_Gerstner"], "resolution": "full", "fboFormat": "RGBA16F (GL_ZERO, GL_SRC_COLOR)", "inputs": {"9": "scene_depth_or_hiz", "11": "csm_atlas", "12": "csm_cloud_mask"}, "outputs": ["scene_hdr_a"], "ubos": [0], "uboBlocks": ["CsmParams"], "textures": [[9, "scene_depth_or_hiz"], [11, "csm_atlas"], [12, "csm_cloud_mask"]], "activeUboSlotMask": 1, "reservedUboSlotMask": 0, "texInputMask": 6656},
  {"id": "P17_GTAO", "order": 17, "optional": false, "required": true, "modules": ["engine_17_gtao_webgl2", "engine_54_ibl_sh_webgl2"], "dependsOn": ["P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit", "P16_CSM_Composite"], "resolution": "half (raw/blur) -> full (composite)", "fboFormat": "RGBA8 (raw/blur/final) -> RGBA16F", "inputs": {"9": "scene_depth_or_hiz", "10": "env_cube", "13": "gtao_scene_normal", "14": "gtao_ao_buffer"}, "outputs": ["gtao_ao_chain", "scene_hdr_a"], "ubos": [4, 5, 19], "uboBlocks": ["GtaoRawParams", "GtaoPostParams", "IblShBlock"], "textures": [[9, "scene_depth_or_hiz"], [10, "env_cube"], [13, "gtao_scene_normal"], [14, "gtao_ao_buffer"]], "activeUboSlotMask": 524336, "reservedUboSlotMask": 0, "texInputMask": 26112},
  {"id": "P18_SSR_Resolve", "order": 18, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "dependsOn": ["P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit", "P13_HiZ_Pyramid", "P17_GTAO"], "resolution": "full", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}, "outputs": ["ms_ssrTexture", "scene_hdr_a"], "ubos": [13, 14, 15, 16], "uboBlocks": ["ReflectionProbeBlock", "ReflectionSsrBlock", "ReflectionPlanarBlock", "ReflectionCameraBlock"], "textures": [[4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [10, "env_cube"]], "activeUboSlotMask": 122880, "reservedUboSlotMask": 0, "texInputMask": 1808},
  {"id": "P19_AerialFog_VolFog", "order": 19, "optional": false, "required": true, "modules": ["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"], "dependsOn": ["P01_CSM_ShadowAtlas", "P12_SceneSnapshot_Blit", "P17_GTAO", "P18_SSR_Resolve"], "resolution": "half (NVFG raymarch) + full (bilateral aerial composite)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "11": "csm_atlas"}, "outputs": ["ms_volFogTexture", "scene_hdr_b"], "ubos": [11, 20], "uboBlocks": ["AtmosphereFogBlock", "VolFogBlock"], "textures": [[3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [11, "csm_atlas"]], "activeUboSlotMask": 1050624, "reservedUboSlotMask": 0, "texInputMask": 2840},
  {"id": "P20_GodRays", "order": 20, "optional": true, "required": false, "modules": ["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"], "dependsOn": ["P12_SceneSnapshot_Blit", "P19_AerialFog_VolFog"], "resolution": "half ping-pong (E5-20 mask->blur or E5-31 single-pass NGRY)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"3": "mat_slot_3_or_godray_mask", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["ms_godRaysTexture", "scene_hdr_b"], "ubos": [12, 21], "uboBlocks": ["AtmosphereGodRayBlock", "CrepuscularGodRayBlock"], "textures": [[3, "mat_slot_3_or_godray_mask"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 2101248, "reservedUboSlotMask": 0, "texInputMask": 776},
  {"id": "P21_AA_Temporal_FXAA", "order": 21, "optional": true, "required": false, "modules": ["engine_35_aa_upscale_webgl2"], "dependsOn": ["P19_AerialFog_VolFog", "P20_GodRays"], "resolution": "full (ping-pong history)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["taa_history_pingpong", "scene_hdr_a"], "ubos": [20], "uboBlocks": ["AaTemporalParams"], "textures": [[0, "mat_slot_0"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 865},
  {"id": "P22_Cine_DoF_MotionBlur_Flare", "order": 22, "optional": true, "required": false, "modules": ["engine_37_cine_dof_webgl2"], "dependsOn": ["P21_AA_Temporal_FXAA"], "resolution": "full (CoC/MB/comp) + half (bokeh/flare streak)", "fboFormat": "RGBA16F + R16F CoC (fb RGBA8)", "inputs": {"5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["cine_dof_coc", "cine_dof_bokeh_half", "cine_flare_streak_half", "scene_hdr_b"], "ubos": [20], "uboBlocks": ["CinePostParams"], "textures": [[5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 992},
  {"id": "P23_Bloom_AE_Tonemap_CAS", "order": 23, "optional": false, "required": true, "modules": ["engine_22_lights_bloom_webgl2", "engine_15_hdr_cas_webgl2"], "dependsOn": ["P22_Cine_DoF_MotionBlur_Flare"], "resolution": "5-mip down + 4-mip disjoint up + 1x1 AE -> full swapchain", "fboFormat": "RGBA16F bloom/AE -> RGBA8 swapchain / SDR fallback", "inputs": {"2": "mat_slot_2_or_ae_ev", "8": "scene_color_or_macro_noise", "15": "hdr_bloom_buffer"}, "outputs": ["bloom_down_5mip", "bloom_up_4mip", "ae_ev_pingpong", "swapchain_backbuffer"], "ubos": [6, 7, 18], "uboBlocks": ["PostHdrBloomAeParams", "PostTonemapCasParams", "BloomKawaseParams"], "textures": [[2, "mat_slot_2_or_ae_ev"], [8, "scene_color_or_macro_noise"], [15, "hdr_bloom_buffer"]], "activeUboSlotMask": 262336, "reservedUboSlotMask": 0, "texInputMask": 33028},
]);

const EXPECTED_DAG_TEX_BINDINGS_80 = Object.freeze([
  [3, 0, "mat_slot_0"],
  [3, 1, "mat_slot_1"],
  [4, 0, "mat_slot_0"],
  [5, 0, "mat_slot_0"],
  [6, 0, "mat_slot_0"],
  [7, 0, "mat_slot_0"],
  [7, 1, "mat_slot_1"],
  [7, 2, "mat_slot_2_or_ae_ev"],
  [7, 3, "mat_slot_3_or_godray_mask"],
  [7, 4, "mat_slot_4_or_planar_mirror"],
  [7, 5, "mat_slot_5_or_velocity"],
  [7, 6, "mat_slot_6_or_blue_noise"],
  [7, 7, "mat_slot_7_or_flare"],
  [7, 10, "env_cube"],
  [7, 11, "csm_atlas"],
  [7, 12, "csm_cloud_mask"],
  [8, 0, "mat_slot_0"],
  [8, 1, "mat_slot_1"],
  [8, 10, "env_cube"],
  [8, 11, "csm_atlas"],
  [9, 0, "mat_slot_0"],
  [9, 1, "mat_slot_1"],
  [9, 2, "mat_slot_2_or_ae_ev"],
  [9, 3, "mat_slot_3_or_godray_mask"],
  [9, 4, "mat_slot_4_or_planar_mirror"],
  [9, 5, "mat_slot_5_or_velocity"],
  [9, 6, "mat_slot_6_or_blue_noise"],
  [9, 7, "mat_slot_7_or_flare"],
  [9, 8, "scene_color_or_macro_noise"],
  [9, 14, "gtao_ao_buffer"],
  [10, 0, "mat_slot_0"],
  [10, 1, "mat_slot_1"],
  [10, 2, "mat_slot_2_or_ae_ev"],
  [10, 11, "csm_atlas"],
  [11, 0, "mat_slot_0"],
  [11, 1, "mat_slot_1"],
  [11, 4, "mat_slot_4_or_planar_mirror"],
  [11, 10, "env_cube"],
  [13, 9, "scene_depth_or_hiz"],
  [14, 0, "mat_slot_0"],
  [14, 9, "scene_depth_or_hiz"],
  [14, 13, "gtao_scene_normal"],
  [15, 0, "mat_slot_0"],
  [15, 1, "mat_slot_1"],
  [15, 4, "mat_slot_4_or_planar_mirror"],
  [15, 8, "scene_color_or_macro_noise"],
  [15, 9, "scene_depth_or_hiz"],
  [15, 10, "env_cube"],
  [16, 9, "scene_depth_or_hiz"],
  [16, 11, "csm_atlas"],
  [16, 12, "csm_cloud_mask"],
  [17, 9, "scene_depth_or_hiz"],
  [17, 10, "env_cube"],
  [17, 13, "gtao_scene_normal"],
  [17, 14, "gtao_ao_buffer"],
  [18, 4, "mat_slot_4_or_planar_mirror"],
  [18, 8, "scene_color_or_macro_noise"],
  [18, 9, "scene_depth_or_hiz"],
  [18, 10, "env_cube"],
  [19, 3, "mat_slot_3_or_godray_mask"],
  [19, 4, "mat_slot_4_or_planar_mirror"],
  [19, 8, "scene_color_or_macro_noise"],
  [19, 9, "scene_depth_or_hiz"],
  [19, 11, "csm_atlas"],
  [20, 3, "mat_slot_3_or_godray_mask"],
  [20, 8, "scene_color_or_macro_noise"],
  [20, 9, "scene_depth_or_hiz"],
  [21, 0, "mat_slot_0"],
  [21, 5, "mat_slot_5_or_velocity"],
  [21, 6, "mat_slot_6_or_blue_noise"],
  [21, 8, "scene_color_or_macro_noise"],
  [21, 9, "scene_depth_or_hiz"],
  [22, 5, "mat_slot_5_or_velocity"],
  [22, 6, "mat_slot_6_or_blue_noise"],
  [22, 7, "mat_slot_7_or_flare"],
  [22, 8, "scene_color_or_macro_noise"],
  [22, 9, "scene_depth_or_hiz"],
  [23, 2, "mat_slot_2_or_ae_ev"],
  [23, 8, "scene_color_or_macro_noise"],
  [23, 15, "hdr_bloom_buffer"],
]);

const EXPECTED_VRAM_BUDGETS = Object.freeze({
  "1080p": {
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
    targets: [
      {"name": "scene_hdr_a", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 16588800, "note": "Primary HDR color target", "origin": "E5-41_v2"},
      {"name": "scene_hdr_b", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 16588800, "note": "Ping-pong HDR target for fog/godrays/bloom", "origin": "E5-41_v2"},
      {"name": "primary_depth_stencil", "tier": "core", "resolution": "1920x1080", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 8294400, "note": "Primary FBO depth+stencil", "origin": "E5-41_v2"},
      {"name": "gtao_scene_normal", "tier": "core", "resolution": "1920x1080", "format": "RGBA8", "bpp": 4, "bytes": 8294400, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)", "origin": "E5-41_v2"},
      {"name": "scene_color_copy", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 16588800, "note": "Shared opaque color copy for River/Water/SSR", "origin": "E5-41_v2"},
      {"name": "scene_depth_snapshot", "tier": "core", "resolution": "1920x1080", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 8294400, "note": "Single blitted depth snapshot (unit 9)", "origin": "E5-41_v2"},
      {"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bpp": 4, "bytes": 16777216, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)", "origin": "E5-41_v2"},
      {"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 960x540", "format": "RGBA8", "bpp": 4, "bytes": 6220800, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)", "origin": "E5-41_v2"},
      {"name": "bloom_down_5mip", "tier": "core", "resolution": "960x540 5-mip", "format": "RGBA16F", "bpp": 8, "bytes": 5523360, "note": "Dual-Kawase down pyramid (1/2..1/32)", "origin": "E5-41_v2"},
      {"name": "bloom_up_4mip", "tier": "core", "resolution": "960x540 4-mip", "format": "RGBA16F", "bpp": 8, "bytes": 5507520, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)", "origin": "E5-41_v2"},
      {"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bpp": 8, "bytes": 16, "note": "Ping-pong auto-exposure EV", "origin": "E5-41_v2"},
      {"name": "swapchain_backbuffer", "tier": "core", "resolution": "1920x1080", "format": "RGBA8", "bpp": 4, "bytes": 8294400, "note": "Final SDR presentation target", "origin": "E5-41_v2"},
      {"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bpp": 1, "bytes": 262144, "note": "Optional CSM_USE_CLOUD_TEX mask", "origin": "E5-41_v2"},
      {"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bpp": 12, "bytes": 3145728, "note": "E5-19 planar mirror prepass + depth", "origin": "E5-41_v2"},
      {"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bpp": 8, "bytes": 67108608, "note": "E5-19 LRU interior cubemap cache (fixed size)", "origin": "E5-41_v2"},
      {"name": "ms_hiZTexture", "tier": "optional", "resolution": "960x540 6-mip", "format": "RGBA32F", "bpp": 16, "bytes": 11054400, "note": "E5-19 fragment min-depth Hi-Z pyramid", "origin": "E5-41_v2"},
      {"name": "ms_ssrTexture", "tier": "optional", "resolution": "1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 16588800, "note": "E5-19 full-res resolved SSR buffer", "origin": "E5-41_v2"},
      {"name": "ms_volFogTexture", "tier": "optional", "resolution": "960x540", "format": "RGBA16F", "bpp": 8, "bytes": 4147200, "note": "E5-20 half-res volumetric fog buffer (NVFG)", "origin": "E5-41_v2"},
      {"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 960x540", "format": "RGBA16F", "bpp": 8, "bytes": 8294400, "note": "E5-20 half-res ping-pong god rays (NGRY)", "origin": "E5-41_v2"},
      {"name": "taa_history_pingpong", "tier": "optional_v3", "origin": "E5-35", "dims": "2x 1920x1080", "format": "RGBA16F", "bytes": 33177600},
      {"name": "scene_velocity", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "1920x1080", "format": "RG16F", "bytes": 8294400},
      {"name": "half_depth_copy", "tier": "optional_v3", "origin": "E5-31", "dims": "960x540", "format": "R32F", "bytes": 2073600},
      {"name": "volumetric_clouds_rt", "tier": "optional_v3", "origin": "E5-50", "dims": "960x540", "format": "RGBA16F", "bytes": 4147200},
      {"name": "cine_dof_coc", "tier": "optional_v3", "origin": "E5-37", "dims": "1920x1080", "format": "R16F", "bytes": 4147200},
      {"name": "cine_dof_bokeh_half", "tier": "optional_v3", "origin": "E5-37", "dims": "960x540", "format": "RGBA16F", "bytes": 4147200},
      {"name": "cine_flare_streak_half", "tier": "optional_v3", "origin": "E5-37", "dims": "960x540", "format": "RGBA16F", "bytes": 4147200},
      {"name": "blue_noise_128", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "128x128", "format": "R8", "bytes": 16384},
      {"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "origin": "E5-50", "dims": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432},
      {"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "origin": "E5-42", "dims": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520},
      {"name": "global_ibl_sky_cube_256", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256x6x9-mip", "format": "RGBA16F", "bytes": 4194288},
      {"name": "ibl_brdf_lut_256_optional", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256", "format": "RG16F", "bytes": 262144},
      {"name": "sh_l2_16_probes", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "16x 9xvec4", "format": "std140_ubo", "bytes": 2304},
    ],
  },
  "1440p": {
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
    targets: [
      {"name": "scene_hdr_a", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bpp": 8, "bytes": 29491200, "note": "Primary HDR color target", "origin": "E5-41_v2"},
      {"name": "scene_hdr_b", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bpp": 8, "bytes": 29491200, "note": "Ping-pong HDR target for fog/godrays/bloom", "origin": "E5-41_v2"},
      {"name": "primary_depth_stencil", "tier": "core", "resolution": "2560x1440", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 14745600, "note": "Primary FBO depth+stencil", "origin": "E5-41_v2"},
      {"name": "gtao_scene_normal", "tier": "core", "resolution": "2560x1440", "format": "RGBA8", "bpp": 4, "bytes": 14745600, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)", "origin": "E5-41_v2"},
      {"name": "scene_color_copy", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bpp": 8, "bytes": 29491200, "note": "Shared opaque color copy for River/Water/SSR", "origin": "E5-41_v2"},
      {"name": "scene_depth_snapshot", "tier": "core", "resolution": "2560x1440", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 14745600, "note": "Single blitted depth snapshot (unit 9)", "origin": "E5-41_v2"},
      {"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bpp": 4, "bytes": 16777216, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)", "origin": "E5-41_v2"},
      {"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 1280x720", "format": "RGBA8", "bpp": 4, "bytes": 11059200, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)", "origin": "E5-41_v2"},
      {"name": "bloom_down_5mip", "tier": "core", "resolution": "1280x720 5-mip", "format": "RGBA16F", "bpp": 8, "bytes": 9820800, "note": "Dual-Kawase down pyramid (1/2..1/32)", "origin": "E5-41_v2"},
      {"name": "bloom_up_4mip", "tier": "core", "resolution": "1280x720 4-mip", "format": "RGBA16F", "bpp": 8, "bytes": 9792000, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)", "origin": "E5-41_v2"},
      {"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bpp": 8, "bytes": 16, "note": "Ping-pong auto-exposure EV", "origin": "E5-41_v2"},
      {"name": "swapchain_backbuffer", "tier": "core", "resolution": "2560x1440", "format": "RGBA8", "bpp": 4, "bytes": 14745600, "note": "Final SDR presentation target", "origin": "E5-41_v2"},
      {"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bpp": 1, "bytes": 262144, "note": "Optional CSM_USE_CLOUD_TEX mask", "origin": "E5-41_v2"},
      {"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bpp": 12, "bytes": 3145728, "note": "E5-19 planar mirror prepass + depth", "origin": "E5-41_v2"},
      {"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bpp": 8, "bytes": 67108608, "note": "E5-19 LRU interior cubemap cache (fixed size)", "origin": "E5-41_v2"},
      {"name": "ms_hiZTexture", "tier": "optional", "resolution": "1280x720 6-mip", "format": "RGBA32F", "bpp": 16, "bytes": 19655680, "note": "E5-19 fragment min-depth Hi-Z pyramid", "origin": "E5-41_v2"},
      {"name": "ms_ssrTexture", "tier": "optional", "resolution": "2560x1440", "format": "RGBA16F", "bpp": 8, "bytes": 29491200, "note": "E5-19 full-res resolved SSR buffer", "origin": "E5-41_v2"},
      {"name": "ms_volFogTexture", "tier": "optional", "resolution": "1280x720", "format": "RGBA16F", "bpp": 8, "bytes": 7372800, "note": "E5-20 half-res volumetric fog buffer (NVFG)", "origin": "E5-41_v2"},
      {"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 1280x720", "format": "RGBA16F", "bpp": 8, "bytes": 14745600, "note": "E5-20 half-res ping-pong god rays (NGRY)", "origin": "E5-41_v2"},
      {"name": "taa_history_pingpong", "tier": "optional_v3", "origin": "E5-35", "dims": "2x 2560x1440", "format": "RGBA16F", "bytes": 58982400},
      {"name": "scene_velocity", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "2560x1440", "format": "RG16F", "bytes": 14745600},
      {"name": "half_depth_copy", "tier": "optional_v3", "origin": "E5-31", "dims": "1280x720", "format": "R32F", "bytes": 3686400},
      {"name": "volumetric_clouds_rt", "tier": "optional_v3", "origin": "E5-50", "dims": "1280x720", "format": "RGBA16F", "bytes": 7372800},
      {"name": "cine_dof_coc", "tier": "optional_v3", "origin": "E5-37", "dims": "2560x1440", "format": "R16F", "bytes": 7372800},
      {"name": "cine_dof_bokeh_half", "tier": "optional_v3", "origin": "E5-37", "dims": "1280x720", "format": "RGBA16F", "bytes": 7372800},
      {"name": "cine_flare_streak_half", "tier": "optional_v3", "origin": "E5-37", "dims": "1280x720", "format": "RGBA16F", "bytes": 7372800},
      {"name": "blue_noise_128", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "128x128", "format": "R8", "bytes": 16384},
      {"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "origin": "E5-50", "dims": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432},
      {"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "origin": "E5-42", "dims": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520},
      {"name": "global_ibl_sky_cube_256", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256x6x9-mip", "format": "RGBA16F", "bytes": 4194288},
      {"name": "ibl_brdf_lut_256_optional", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256", "format": "RG16F", "bytes": 262144},
      {"name": "sh_l2_16_probes", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "16x 9xvec4", "format": "std140_ubo", "bytes": 2304},
    ],
  },
  "4k": {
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
    targets: [
      {"name": "scene_hdr_a", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bpp": 8, "bytes": 66355200, "note": "Primary HDR color target", "origin": "E5-41_v2"},
      {"name": "scene_hdr_b", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bpp": 8, "bytes": 66355200, "note": "Ping-pong HDR target for fog/godrays/bloom", "origin": "E5-41_v2"},
      {"name": "primary_depth_stencil", "tier": "core", "resolution": "3840x2160", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 33177600, "note": "Primary FBO depth+stencil", "origin": "E5-41_v2"},
      {"name": "gtao_scene_normal", "tier": "core", "resolution": "3840x2160", "format": "RGBA8", "bpp": 4, "bytes": 33177600, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)", "origin": "E5-41_v2"},
      {"name": "scene_color_copy", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bpp": 8, "bytes": 66355200, "note": "Shared opaque color copy for River/Water/SSR", "origin": "E5-41_v2"},
      {"name": "scene_depth_snapshot", "tier": "core", "resolution": "3840x2160", "format": "DEPTH24_STENCIL8", "bpp": 4, "bytes": 33177600, "note": "Single blitted depth snapshot (unit 9)", "origin": "E5-41_v2"},
      {"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bpp": 4, "bytes": 16777216, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)", "origin": "E5-41_v2"},
      {"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 1920x1080", "format": "RGBA8", "bpp": 4, "bytes": 24883200, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)", "origin": "E5-41_v2"},
      {"name": "bloom_down_5mip", "tier": "core", "resolution": "1920x1080 5-mip", "format": "RGBA16F", "bpp": 8, "bytes": 22096320, "note": "Dual-Kawase down pyramid (1/2..1/32)", "origin": "E5-41_v2"},
      {"name": "bloom_up_4mip", "tier": "core", "resolution": "1920x1080 4-mip", "format": "RGBA16F", "bpp": 8, "bytes": 22032000, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)", "origin": "E5-41_v2"},
      {"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bpp": 8, "bytes": 16, "note": "Ping-pong auto-exposure EV", "origin": "E5-41_v2"},
      {"name": "swapchain_backbuffer", "tier": "core", "resolution": "3840x2160", "format": "RGBA8", "bpp": 4, "bytes": 33177600, "note": "Final SDR presentation target", "origin": "E5-41_v2"},
      {"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bpp": 1, "bytes": 262144, "note": "Optional CSM_USE_CLOUD_TEX mask", "origin": "E5-41_v2"},
      {"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bpp": 12, "bytes": 3145728, "note": "E5-19 planar mirror prepass + depth", "origin": "E5-41_v2"},
      {"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bpp": 8, "bytes": 67108608, "note": "E5-19 LRU interior cubemap cache (fixed size)", "origin": "E5-41_v2"},
      {"name": "ms_hiZTexture", "tier": "optional", "resolution": "1920x1080 6-mip", "format": "RGBA32F", "bpp": 16, "bytes": 44224320, "note": "E5-19 fragment min-depth Hi-Z pyramid", "origin": "E5-41_v2"},
      {"name": "ms_ssrTexture", "tier": "optional", "resolution": "3840x2160", "format": "RGBA16F", "bpp": 8, "bytes": 66355200, "note": "E5-19 full-res resolved SSR buffer", "origin": "E5-41_v2"},
      {"name": "ms_volFogTexture", "tier": "optional", "resolution": "1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 16588800, "note": "E5-20 half-res volumetric fog buffer (NVFG)", "origin": "E5-41_v2"},
      {"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 1920x1080", "format": "RGBA16F", "bpp": 8, "bytes": 33177600, "note": "E5-20 half-res ping-pong god rays (NGRY)", "origin": "E5-41_v2"},
      {"name": "taa_history_pingpong", "tier": "optional_v3", "origin": "E5-35", "dims": "2x 3840x2160", "format": "RGBA16F", "bytes": 132710400},
      {"name": "scene_velocity", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "3840x2160", "format": "RG16F", "bytes": 33177600},
      {"name": "half_depth_copy", "tier": "optional_v3", "origin": "E5-31", "dims": "1920x1080", "format": "R32F", "bytes": 8294400},
      {"name": "volumetric_clouds_rt", "tier": "optional_v3", "origin": "E5-50", "dims": "1920x1080", "format": "RGBA16F", "bytes": 16588800},
      {"name": "cine_dof_coc", "tier": "optional_v3", "origin": "E5-37", "dims": "3840x2160", "format": "R16F", "bytes": 16588800},
      {"name": "cine_dof_bokeh_half", "tier": "optional_v3", "origin": "E5-37", "dims": "1920x1080", "format": "RGBA16F", "bytes": 16588800},
      {"name": "cine_flare_streak_half", "tier": "optional_v3", "origin": "E5-37", "dims": "1920x1080", "format": "RGBA16F", "bytes": 16588800},
      {"name": "blue_noise_128", "tier": "optional_v3", "origin": "E5-35+E5-37", "dims": "128x128", "format": "R8", "bytes": 16384},
      {"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "origin": "E5-50", "dims": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432},
      {"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "origin": "E5-42", "dims": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520},
      {"name": "global_ibl_sky_cube_256", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256x6x9-mip", "format": "RGBA16F", "bytes": 4194288},
      {"name": "ibl_brdf_lut_256_optional", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "256x256", "format": "RG16F", "bytes": 262144},
      {"name": "sh_l2_16_probes", "tier": "optional_v4_ibl_asset", "origin": "E5-54", "dims": "16x 9xvec4", "format": "std140_ubo", "bytes": 2304},
    ],
  },
});

const EXPECTED_IBL_TIER_NOTES = Object.freeze({
  "status": "active_in_total_full_v4_mib",
  "lowVramTier2To4Gib": {
    "globalIblSkyCube128Rgba16fBytes": 1048560,
    "analyticalDfgLutBytes": 0,
    "shL216ProbesBytes": 2304,
    "incrementalTotalBytes": 1050864,
    "incrementalTotalMib": 1.0
  },
  "fullTier6To16Gib": {
    "globalIblSkyCube256Rgba16fBytes": 4194288,
    "optionalBrdfLut256Rg16fBytes": 262144,
    "shL216ProbesBytes": 2304,
    "incrementalTotalBytes": 4458736,
    "incrementalTotalMib": 4.25
  },
  "note": "Existing 16x .pob probes (64.00 MiB) are already counted in optional_v2_nextgen_bytes; no double-counting."
});

const EXPECTED_SOURCE_SHA256 = '015d4cf5da5fb1ea545f3abc67ff9bda282cafa2f05b74afdc77dcc86cfb0e7a';
const EXPECTED_ALL_UBO_SLOTS_MASK = 0x00ffffff;
const EXPECTED_ALL_TEX_UNITS_MASK = 0x0000ffff;
const EXPECTED_TOTAL_UBO_BYTES = 8016;
const EXPECTED_TOTAL_VEC4_SLOTS = 501;

test('locks exact manifest metadata, verification totals, and ordered 20 modules', () => {
  assert.equal(RENDER_GRAPH_V4_SCHEMA_VERSION, '4.0.0');
  assert.equal(RENDER_GRAPH_V4_WORKER, 'E5-91');
  assert.equal(
    RENDER_GRAPH_V4_SUPERSEDES,
    'engine_59_shader_pack_v3/render_graph_v3.json (v3.0.0, 19 modules)',
  );
  assert.equal(RENDER_GRAPH_V4_TARGET_API, 'WebGL2 / GLSL ES 3.00');
  assert.equal(RENDER_GRAPH_V4_SOURCE_SHA256, EXPECTED_SOURCE_SHA256);

  assert.deepEqual(VERIFICATION_TOTALS_V4, {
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

  assert.equal(MODULE_IDS_V4.length, 20);
  assert.deepEqual(MODULE_IDS_V4, EXPECTED_MODULE_IDS);
  assert.equal(new Set(MODULE_IDS_V4).size, 20);
  assert.deepEqual(RESERVED_IN_PROGRESS_MODULES_V4, []);

  // Every module ID must be referenced by at least one DAG pass, and vice versa.
  const referencedModules = new Set();
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    for (const mod of pass.modules) {
      assert.ok(EXPECTED_MODULE_IDS.includes(mod), `${pass.id} cites unknown module ${mod}`);
      referencedModules.add(mod);
    }
  }
  assert.deepEqual([...referencedModules].sort(), [...EXPECTED_MODULE_IDS].sort());
});

test('locks exact 16 texture units (0..15) including flags and notes parity with Bindings header', () => {
  assert.equal(TEXTURE_UNITS_V4.length, 16);
  for (let u = 0; u < 16; u += 1) {
    const actual = TEXTURE_UNITS_V4[u];
    const expected = EXPECTED_TEXTURE_UNITS[u];
    assert.equal(actual.unit, expected.unit, `tex[${u}].unit`);
    assert.equal(actual.scope, expected.scope, `tex[${u}].scope`);
    assert.equal(actual.canonicalResource, expected.canonicalResource, `tex[${u}].canonicalResource`);
    assert.deepEqual(actual.samplerTypes, expected.samplerTypes, `tex[${u}].samplerTypes`);
    assert.equal(actual.notes, expected.notes, `tex[${u}].notes`);

    // Parity with RenderGraphV4Bindings.h kTextureUnits[16] flags.
    assert.equal(actual.scope === 'global_bus', expected.isGlobalBus, `tex[${u}].isGlobalBus`);
    assert.equal(
      actual.samplerTypes.length === 1 && actual.samplerTypes[0] === 'samplerCube',
      expected.isCubeOnly,
      `tex[${u}].isCubeOnly`,
    );
    assert.equal(
      actual.samplerTypes.includes('sampler2DShadow'),
      expected.allowsShadowSampler,
      `tex[${u}].allowsShadowSampler`,
    );
  }
});

test('locks exact 24 UBO slots, 36 std140 UBO blocks (8,016 B), and passMasks matching C++ headers', () => {
  assert.equal(UBO_BINDINGS_V4.length, 36);
  assert.equal(EXPECTED_UBO_BLOCKS.length, 36);

  // Exact ordered block names for all 24 slots (0..23).
  let slotUnionMask = 0;
  for (let slot = 0; slot < 24; slot += 1) {
    const entries = UBO_BINDINGS_V4_BY_SLOT[slot];
    assert.ok(Array.isArray(entries) && entries.length > 0, `UBO slot ${slot} must be active`);
    assert.deepEqual(
      entries.map((e) => e.blockName),
      EXPECTED_UBO_SLOTS[String(slot)],
      `UBO slot ${slot} block list mismatch`,
    );
    slotUnionMask |= (1 << slot);
  }
  assert.equal(slotUnionMask >>> 0, EXPECTED_ALL_UBO_SLOTS_MASK);

  let totalBytes = 0;
  let totalVec4Slots = 0;
  let dedicatedBytes = 0;
  let stageDisjointBytes = 0;

  for (let i = 0; i < 36; i += 1) {
    const actual = UBO_BINDINGS_V4[i];
    const expected = EXPECTED_UBO_BLOCKS[i];

    assert.equal(actual.binding, expected.binding, `ubo[${i}].binding`);
    assert.equal(actual.blockName, expected.blockName, `ubo[${i}].blockName`);
    assert.equal(actual.ownerModule, expected.ownerModule, `${expected.blockName}.ownerModule`);
    assert.equal(actual.origin, expected.origin, `${expected.blockName}.origin`);
    assert.equal(actual.status, expected.status, `${expected.blockName}.status`);
    assert.equal(actual.aliasingMode, expected.aliasingMode, `${expected.blockName}.aliasingMode`);
    assert.equal(actual.declarationStatus, expected.declarationStatus, `${expected.blockName}.declarationStatus`);
    assert.equal(actual.layout, expected.layout, `${expected.blockName}.layout`);
    assert.equal(actual.sizeBytes, expected.sizeBytes, `${expected.blockName}.sizeBytes`);
    assert.equal(actual.vec4Slots, expected.vec4Slots, `${expected.blockName}.vec4Slots`);
    assert.deepEqual(actual.passes, expected.passes, `${expected.blockName}.passes`);

    // Verify derived passMask matches RenderGraphV4Bindings.h kUboBlocks[i].passMask.
    let passMask = 0;
    for (const pass of RENDER_GRAPH_V4_PASSES) {
      if (pass.uboBlocks.includes(actual.blockName)) {
        passMask |= (1 << (pass.order - 1));
      }
    }
    assert.equal(passMask >>> 0, expected.passMask >>> 0, `${expected.blockName}.passMask`);

    // Verify slot/aliasing boundary matching RenderGraphV4UboStructs.h & RenderGraphV4Bindings.h.
    if (actual.binding <= 19) {
      assert.equal(actual.aliasingMode, 'dedicated');
      dedicatedBytes += actual.sizeBytes;
    } else {
      assert.equal(actual.aliasingMode, 'stage_disjoint');
      stageDisjointBytes += actual.sizeBytes;
    }

    totalBytes += actual.sizeBytes;
    totalVec4Slots += actual.vec4Slots;
  }

  assert.equal(dedicatedBytes, 5040);
  assert.equal(stageDisjointBytes, 2976);
  assert.equal(totalBytes, EXPECTED_TOTAL_UBO_BYTES);
  assert.equal(totalVec4Slots, EXPECTED_TOTAL_VEC4_SLOTS);
});

test('locks every pass (P01..P23) exact order, required, dependsOn, inputs, outputs, uboBlocks, and textures', () => {
  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);
  assert.equal(Object.keys(RENDER_GRAPH_V4_PASS_BY_ID).length, 23);

  const observedTexBindings = [];
  let requiredCount = 0;
  let optionalCount = 0;
  let unionUboMask = 0;
  let unionTexMask = 0;

  for (let i = 0; i < 23; i += 1) {
    const actual = RENDER_GRAPH_V4_PASSES[i];
    const expected = EXPECTED_PASSES[i];

    assert.equal(actual.id, expected.id, `pass[${i}].id`);
    assert.equal(RENDER_GRAPH_V4_PASS_BY_ID[expected.id], actual, `passById[${expected.id}]`);
    assert.equal(actual.order, expected.order, `${expected.id}.order`);
    assert.equal(actual.optional, expected.optional, `${expected.id}.optional`);
    assert.equal(!actual.optional, expected.required, `${expected.id}.required`);
    assert.deepEqual(actual.modules, expected.modules, `${expected.id}.modules`);
    assert.deepEqual(actual.dependsOn, expected.dependsOn, `${expected.id}.dependsOn`);
    assert.equal(actual.resolution, expected.resolution, `${expected.id}.resolution`);
    assert.equal(actual.fboFormat, expected.fboFormat, `${expected.id}.fboFormat`);
    assert.deepEqual(actual.inputs, expected.inputs, `${expected.id}.inputs`);
    assert.deepEqual(actual.outputs, expected.outputs, `${expected.id}.outputs`);
    assert.deepEqual(actual.ubos, expected.ubos, `${expected.id}.ubos`);
    assert.deepEqual(actual.uboBlocks, expected.uboBlocks, `${expected.id}.uboBlocks`);

    // Lock exact pass schema: texture bindings live strictly in pass.inputs (no pass.textures).
    assert.equal(Object.prototype.hasOwnProperty.call(actual, 'textures'), false, `${expected.id} unexpected textures key`);
    assert.equal(actual.textures, undefined, `${expected.id}.textures must stay undefined`);

    // Lock derived per-pass textures tuple list and RenderGraphV4Bindings.h bitmasks.
    const derivedTextures = Object.keys(actual.inputs)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => [Number(k), actual.inputs[k]]);
    assert.deepEqual(derivedTextures, expected.textures, `${expected.id}.textures(derived)`);

    let uboMask = 0;
    for (const slot of actual.ubos) uboMask |= (1 << slot);
    assert.equal(uboMask >>> 0, expected.activeUboSlotMask >>> 0, `${expected.id}.activeUboSlotMask`);
    assert.equal(expected.reservedUboSlotMask, 0);

    let texMask = 0;
    for (const [unit, resource] of derivedTextures) {
      texMask |= (1 << unit);
      observedTexBindings.push([actual.order, unit, resource]);
    }
    assert.equal(texMask >>> 0, expected.texInputMask >>> 0, `${expected.id}.texInputMask`);

    unionUboMask |= uboMask;
    unionTexMask |= texMask;
    if (expected.required) requiredCount += 1;
    else optionalCount += 1;
  }

  assert.equal(requiredCount, 10);
  assert.equal(optionalCount, 13);
  assert.equal(unionUboMask >>> 0, EXPECTED_ALL_UBO_SLOTS_MASK);
  assert.equal(unionTexMask >>> 0, EXPECTED_ALL_TEX_UNITS_MASK);

  // Exact lock on all 80 (order, unit, canonicalResource) tuples in kDagPassTexBindings[80].
  assert.equal(observedTexBindings.length, 80);
  assert.deepEqual(observedTexBindings, EXPECTED_DAG_TEX_BINDINGS_80);

  // Full validator confirms zero errors, zero warnings, exact stats.
  const validation = validateGraphV4(RENDER_GRAPH_V4, {
    checkOrder: true,
    strictReservedUbos: true,
    validateVram: true,
  });
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.warnings, []);
  assert.deepEqual(validation.topologicalOrder, EXPECTED_PASSES.map((p) => p.id));
});

test('locks all 3 VRAM presets (1080p, 1440p, 4k) and all 96 targets plus IBL tier notes', () => {
  assert.deepEqual(Object.keys(VRAM_BUDGETS_V4), ['1080p', '1440p', '4k']);
  let totalTargetsChecked = 0;

  for (const preset of ['1080p', '1440p', '4k']) {
    const actual = getVramBudgetV4(preset);
    const expected = EXPECTED_VRAM_BUDGETS[preset];
    assert.equal(actual, VRAM_BUDGETS_V4[preset]);
    assert.equal(actual.width, expected.width, `${preset}.width`);
    assert.equal(actual.height, expected.height, `${preset}.height`);
    assert.equal(actual.coreHdrBytes, expected.coreHdrBytes, `${preset}.coreHdrBytes`);
    assert.equal(actual.coreHdrMib, expected.coreHdrMib, `${preset}.coreHdrMib`);
    assert.equal(actual.csm4kDeltaMib, expected.csm4kDeltaMib, `${preset}.csm4kDeltaMib`);
    assert.equal(actual.optionalV2NextgenBytes, expected.optionalV2NextgenBytes, `${preset}.optionalV2NextgenBytes`);
    assert.equal(actual.optionalV2NextgenMib, expected.optionalV2NextgenMib, `${preset}.optionalV2NextgenMib`);
    assert.equal(actual.optionalV3RtBytes, expected.optionalV3RtBytes, `${preset}.optionalV3RtBytes`);
    assert.equal(actual.optionalV3RtMib, expected.optionalV3RtMib, `${preset}.optionalV3RtMib`);
    assert.equal(actual.optionalV3AssetBytes, expected.optionalV3AssetBytes, `${preset}.optionalV3AssetBytes`);
    assert.equal(actual.optionalV3AssetMib, expected.optionalV3AssetMib, `${preset}.optionalV3AssetMib`);
    assert.equal(actual.totalV3RtBytes, expected.totalV3RtBytes, `${preset}.totalV3RtBytes`);
    assert.equal(actual.totalV3RtMib, expected.totalV3RtMib, `${preset}.totalV3RtMib`);
    assert.equal(actual.totalFullV3Bytes, expected.totalFullV3Bytes, `${preset}.totalFullV3Bytes`);
    assert.equal(actual.totalFullV3Mib, expected.totalFullV3Mib, `${preset}.totalFullV3Mib`);
    assert.equal(actual.optionalV4IblBytes, expected.optionalV4IblBytes, `${preset}.optionalV4IblBytes`);
    assert.equal(actual.optionalV4IblMib, expected.optionalV4IblMib, `${preset}.optionalV4IblMib`);
    assert.equal(actual.totalFullV4Bytes, expected.totalFullV4Bytes, `${preset}.totalFullV4Bytes`);
    assert.equal(actual.totalFullV4Mib, expected.totalFullV4Mib, `${preset}.totalFullV4Mib`);

    assert.equal(actual.targets.length, 32, `${preset}.targets.length`);
    assert.deepEqual(actual.targets, expected.targets, `${preset}.targets`);
    totalTargetsChecked += actual.targets.length;

    // Cross-check exact target sum reconciliation.
    const tierSum = (tier) => actual.targets
      .filter((t) => t.tier === tier)
      .reduce((acc, t) => acc + t.bytes, 0);
    assert.equal(tierSum('core'), expected.coreHdrBytes);
    assert.equal(tierSum('optional'), expected.optionalV2NextgenBytes);
    assert.equal(tierSum('optional_v3'), expected.optionalV3RtBytes);
    assert.equal(tierSum('optional_v3_asset'), expected.optionalV3AssetBytes);
    assert.equal(tierSum('optional_v4_ibl_asset'), expected.optionalV4IblBytes);
    assert.equal(
      expected.coreHdrBytes + expected.optionalV2NextgenBytes + expected.optionalV3RtBytes,
      expected.totalV3RtBytes,
    );
    assert.equal(expected.totalV3RtBytes + expected.optionalV3AssetBytes, expected.totalFullV3Bytes);
    assert.equal(expected.totalFullV3Bytes + expected.optionalV4IblBytes, expected.totalFullV4Bytes);
  }

  assert.equal(totalTargetsChecked, 96);
  assert.deepEqual(VRAM_IBL_TIER_NOTES_E5_54_V4, EXPECTED_IBL_TIER_NOTES);
});
