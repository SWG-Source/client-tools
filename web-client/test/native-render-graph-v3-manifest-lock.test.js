// Self-contained full-manifest regression lock test for public/native/render-graph-v3.mjs.
// Cross-checked (0 drifts) against render_graph_v3.json (schema 3.0.0, E5-59).
// Locks all 19 completed modules + 1 reserved module, 23 passes (order, required/optional,
// modules, reservedInProgressModules, dependsOn, resolution, fboFormat, inputs, outputs,
// ubos, uboBlocks, reservedUbos, derived textures + slot/input masks), 24 UBO slots,
// 36 UBO blocks (35 active = 7,760 B + 1 reserved = 256 B), 16 tex units, 76 pass tex
// bindings, and 3 VRAM presets (29 targets each = 87 targets + reserved E5-54 notes).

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
  RENDER_GRAPH_V3_SUPERSEDES,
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

const EXPECTED_SOURCE_SHA256 = "f4248be2f92f37adc12906b5718bdac707e3b3462757aede3845753075e78ee1";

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
]);

const EXPECTED_RESERVED_MODULES = Object.freeze([
  Object.freeze({"moduleId": "engine_54_ibl_sh_webgl2", "worker": "E5-54", "status": "in_progress_reserved", "reservedUboSlot": 19, "reservedUboBlock": "IblShBlock (256 B, std140)", "reason": "Missing check_*.py verifier and audit.md at E5-59 snapshot time; slot 19 kept dedicated and unaliased."}),
]);

const EXPECTED_TEXTURE_UNITS = Object.freeze([
  Object.freeze({"unit": 0, "scope": "pass_local", "canonicalResource": "mat_slot_0", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s0 parity; mutually exclusive per draw/pass."}),
  Object.freeze({"unit": 1, "scope": "pass_local", "canonicalResource": "mat_slot_1", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s1 parity; mutually exclusive per draw/pass."}),
  Object.freeze({"unit": 2, "scope": "pass_local", "canonicalResource": "mat_slot_2_or_ae_ev", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map2 vs post-only 1x1 ping-pong EV (strictly disjoint stages)."}),
  Object.freeze({"unit": 3, "scope": "pass_local", "canonicalResource": "mat_slot_3_or_godray_mask", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map3 vs post-only half-res NGRY mask (strictly disjoint stages)."}),
  Object.freeze({"unit": 4, "scope": "pass_local", "canonicalResource": "mat_slot_4_or_planar_mirror", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Opaque map4/emissionMap vs Water/Reflections 512x512 planar mirror RT (disjoint stages)."}),
  Object.freeze({"unit": 5, "scope": "pass_local", "canonicalResource": "mat_slot_5_or_velocity", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s5 parity."}),
  Object.freeze({"unit": 6, "scope": "pass_local", "canonicalResource": "mat_slot_6_or_blue_noise", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s6 parity."}),
  Object.freeze({"unit": 7, "scope": "pass_local", "canonicalResource": "mat_slot_7_or_flare", "samplerTypes": ["sampler2D"], "isGlobalBus": false, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Per-draw D3D9 s7 parity."}),
  Object.freeze({"unit": 8, "scope": "global_bus", "canonicalResource": "scene_color_or_macro_noise", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Shared scene color copy / current HDR ping-pong source."}),
  Object.freeze({"unit": 9, "scope": "global_bus", "canonicalResource": "scene_depth_or_hiz", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Single blitted GL_DEPTH24_STENCIL8 snapshot (or ms_hiZTexture during E5-19 SSR when hiZEnabled=1)."}),
  Object.freeze({"unit": 10, "scope": "global_bus", "canonicalResource": "env_cube", "samplerTypes": ["samplerCube"], "isGlobalBus": true, "isCubeOnly": true, "allowsShadowSampler": false, "notes": "Dedicated samplerCube unit (outdoor riverCube OR interior .pob probe cubemap); never shares with sampler2D."}),
  Object.freeze({"unit": 11, "scope": "global_bus", "canonicalResource": "csm_atlas", "samplerTypes": ["sampler2D", "sampler2DShadow"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": true, "notes": "2x2 shadow atlas; compile-time mutually exclusive sampler2D vs sampler2DShadow."}),
  Object.freeze({"unit": 12, "scope": "global_bus", "canonicalResource": "csm_cloud_mask", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Optional CSM_USE_CLOUD_TEX mask."}),
  Object.freeze({"unit": 13, "scope": "global_bus", "canonicalResource": "gtao_scene_normal", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "MRT1 oNormalRoughness buffer (optional GTAO_HAS_SCENE_NORMAL)."}),
  Object.freeze({"unit": 14, "scope": "global_bus", "canonicalResource": "gtao_ao_buffer", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "RGBA8 bentNormal+AO (disjoint read/write across blur/composite)."}),
  Object.freeze({"unit": 15, "scope": "global_bus", "canonicalResource": "hdr_bloom_buffer", "samplerTypes": ["sampler2D"], "isGlobalBus": true, "isCubeOnly": false, "allowsShadowSampler": false, "notes": "Disjoint Dual-Kawase down tap (upsample) or ms_upMipChain[0] (tonemap)."}),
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
  Object.freeze({"binding": 0, "blockName": "CsmParams", "ownerModule": "engine_14_csm_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 512, "vec4Slots": 32, "passes": null, "passMask": 33729, "reservedPassMask": 0}),
  Object.freeze({"binding": 1, "blockName": "TerrainBlendParams", "ownerModule": "engine_09_terrain_blend_glsl", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 144, "vec4Slots": 9, "passes": null, "passMask": 64, "reservedPassMask": 0}),
  Object.freeze({"binding": 2, "blockName": "MaterialHdParams", "ownerModule": "engine_10_material_psh_glsl", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "reserved_std140_library_host", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": null, "passMask": 1216, "reservedPassMask": 0}),
  Object.freeze({"binding": 3, "blockName": "RiverParams", "ownerModule": "engine_08_river_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 960, "vec4Slots": 60, "passes": null, "passMask": 16384, "reservedPassMask": 0}),
  Object.freeze({"binding": 4, "blockName": "GtaoRawParams", "ownerModule": "engine_17_gtao_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 336, "vec4Slots": 21, "passes": null, "passMask": 65536, "reservedPassMask": 0}),
  Object.freeze({"binding": 5, "blockName": "GtaoPostParams", "ownerModule": "engine_17_gtao_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 80, "vec4Slots": 5, "passes": null, "passMask": 65536, "reservedPassMask": 0}),
  Object.freeze({"binding": 6, "blockName": "PostHdrBloomAeParams", "ownerModule": "engine_15_hdr_cas_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": null, "passMask": 4194304, "reservedPassMask": 0}),
  Object.freeze({"binding": 7, "blockName": "PostTonemapCasParams", "ownerModule": "engine_15_hdr_cas_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 112, "vec4Slots": 7, "passes": null, "passMask": 4194304, "reservedPassMask": 0}),
  Object.freeze({"binding": 8, "blockName": "LightBlock", "ownerModule": "engine_22_lights_bloom_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 544, "vec4Slots": 34, "passes": null, "passMask": 1472, "reservedPassMask": 0}),
  Object.freeze({"binding": 9, "blockName": "WeatherBlock", "ownerModule": "engine_24_weather_wetness_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": null, "passMask": 1088, "reservedPassMask": 0}),
  Object.freeze({"binding": 10, "blockName": "AtmosphereSkyBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 240, "vec4Slots": 15, "passes": null, "passMask": 16, "reservedPassMask": 0}),
  Object.freeze({"binding": 11, "blockName": "AtmosphereFogBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": null, "passMask": 262144, "reservedPassMask": 0}),
  Object.freeze({"binding": 12, "blockName": "AtmosphereGodRayBlock", "ownerModule": "engine_20_atmosphere_sky_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 96, "vec4Slots": 6, "passes": null, "passMask": 524288, "reservedPassMask": 0}),
  Object.freeze({"binding": 13, "blockName": "ReflectionProbeBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 131080, "reservedPassMask": 0}),
  Object.freeze({"binding": 14, "blockName": "ReflectionSsrBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 135168, "reservedPassMask": 0}),
  Object.freeze({"binding": 15, "blockName": "ReflectionPlanarBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": null, "passMask": 147460, "reservedPassMask": 0}),
  Object.freeze({"binding": 16, "blockName": "ReflectionCameraBlock", "ownerModule": "engine_19_reflections_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": null, "passMask": 131084, "reservedPassMask": 0}),
  Object.freeze({"binding": 17, "blockName": "WaterGerstnerParams", "ownerModule": "engine_28_water_gerstner_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 576, "vec4Slots": 36, "passes": null, "passMask": 16384, "reservedPassMask": 0}),
  Object.freeze({"binding": 18, "blockName": "BloomKawaseParams", "ownerModule": "engine_22_lights_bloom_webgl2", "origin": "E5-41_v2", "status": "active", "aliasingMode": "dedicated", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": null, "passMask": 4194304, "reservedPassMask": 0}),
  Object.freeze({"binding": 19, "blockName": "IblShBlock", "ownerModule": "engine_54_ibl_sh_webgl2", "origin": "E5-54_reserved", "status": "reserved_in_progress", "aliasingMode": "dedicated_reserved", "declarationStatus": "declared_std140_in_glsl_pending_verifier", "layout": "std140", "sizeBytes": 256, "vec4Slots": 16, "passes": ["P07_Opaque_World", "P08_Character_Hero_PBR", "P11_Opacity_Alpha", "P17_GTAO"], "passMask": 0, "reservedPassMask": 66752}),
  Object.freeze({"binding": 20, "blockName": "CloudShadowMaskBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 48, "vec4Slots": 3, "passes": ["P02_CloudShadowMask"], "passMask": 2, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "CloudSlabBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 272, "vec4Slots": 17, "passes": ["P06_Clouds_NightSky"], "passMask": 32, "reservedPassMask": 0}),
  Object.freeze({"binding": 21, "blockName": "NightSkyBlock", "ownerModule": "engine_50_clouds_nightsky_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 272, "vec4Slots": 17, "passes": ["P06_Clouds_NightSky"], "passMask": 32, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "CharacterPbrParams", "ownerModule": "engine_25_character_pbr_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 128, "vec4Slots": 8, "passes": ["P08_Character_Hero_PBR"], "passMask": 128, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "PomTriplanarBlock", "ownerModule": "engine_43_pom_triplanar_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 288, "vec4Slots": 18, "passes": ["P09_POM_Triplanar_Detail"], "passMask": 256, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "FoliageFrameBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 160, "vec4Slots": 10, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512, "reservedPassMask": 0}),
  Object.freeze({"binding": 21, "blockName": "ImpostorBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 80, "vec4Slots": 5, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512, "reservedPassMask": 0}),
  Object.freeze({"binding": 22, "blockName": "GrassBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 400, "vec4Slots": 25, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512, "reservedPassMask": 0}),
  Object.freeze({"binding": 23, "blockName": "CanopyBlock", "ownerModule": "engine_42_impostors_grass_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 48, "vec4Slots": 3, "passes": ["P10_Foliage_Impostors_Grass"], "passMask": 512, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "VfxFrameBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 192, "vec4Slots": 12, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192, "reservedPassMask": 0}),
  Object.freeze({"binding": 21, "blockName": "VfxParticleBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 64, "vec4Slots": 4, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192, "reservedPassMask": 0}),
  Object.freeze({"binding": 22, "blockName": "VfxDecalBlock", "ownerModule": "engine_36_vfx_decals_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 192, "vec4Slots": 12, "passes": ["P14_VFX_Particles_Decals"], "passMask": 8192, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "VolFogBlock", "ownerModule": "engine_31_volumetric_fog_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 368, "vec4Slots": 23, "passes": ["P19_AerialFog_VolFog"], "passMask": 262144, "reservedPassMask": 0}),
  Object.freeze({"binding": 21, "blockName": "CrepuscularGodRayBlock", "ownerModule": "engine_31_volumetric_fog_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "declared_std140_in_glsl", "layout": "std140", "sizeBytes": 112, "vec4Slots": 7, "passes": ["P20_GodRays"], "passMask": 524288, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "AaTemporalParams", "ownerModule": "engine_35_aa_upscale_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 144, "vec4Slots": 9, "passes": ["P21_AA_Temporal_FXAA"], "passMask": 1048576, "reservedPassMask": 0}),
  Object.freeze({"binding": 20, "blockName": "CinePostParams", "ownerModule": "engine_37_cine_dof_webgl2", "origin": "E5-59_v3", "status": "active", "aliasingMode": "stage_disjoint", "declarationStatus": "recommended_std140_for_loose_uniforms", "layout": "std140", "sizeBytes": 208, "vec4Slots": 13, "passes": ["P22_Cine_DoF_MotionBlur_Flare"], "passMask": 2097152, "reservedPassMask": 0}),
]);

const EXPECTED_PASSES = Object.freeze([
  Object.freeze({"id": "P01_CSM_ShadowAtlas", "order": 1, "optional": false, "required": true, "modules": ["engine_14_csm_webgl2"], "reservedInProgressModules": null, "dependsOn": [], "resolution": "2x2 atlas (2048x2048; opt 4096x4096)", "fboFormat": "R32F (or DEPTH24/RGBA8)", "inputs": {}, "outputs": ["csm_atlas"], "ubos": [0], "uboBlocks": ["CsmParams"], "reservedUbos": null, "textures": [], "activeUboSlotMask": 1, "reservedUboSlotMask": 0, "texInputMask": 0}),
  Object.freeze({"id": "P02_CloudShadowMask", "order": 2, "optional": true, "required": false, "modules": ["engine_50_clouds_nightsky_webgl2"], "reservedInProgressModules": null, "dependsOn": [], "resolution": "512x512 (opt 256x256)", "fboFormat": "RGBA8 (or R8)", "inputs": {}, "outputs": ["csm_cloud_mask"], "ubos": [20], "uboBlocks": ["CloudShadowMaskBlock"], "reservedUbos": null, "textures": [], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 0}),
  Object.freeze({"id": "P03_PlanarMirror_Prepass", "order": 3, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "reservedInProgressModules": null, "dependsOn": [], "resolution": "fixed 512x512", "fboFormat": "RGBA16F + DEPTH24 (fb RGBA8)", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1"}, "outputs": ["ms_planarWaterTexture"], "ubos": [15, 16], "uboBlocks": ["ReflectionPlanarBlock", "ReflectionCameraBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"]], "activeUboSlotMask": 98304, "reservedUboSlotMask": 0, "texInputMask": 3}),
  Object.freeze({"id": "P04_PobProbe_Amortized", "order": 4, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "reservedInProgressModules": null, "dependsOn": [], "resolution": "16x 256x256x6x9-mip (1 face/frame)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0"}, "outputs": ["pob_cell_cubemaps"], "ubos": [13, 16], "uboBlocks": ["ReflectionProbeBlock", "ReflectionCameraBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"]], "activeUboSlotMask": 73728, "reservedUboSlotMask": 0, "texInputMask": 1}),
  Object.freeze({"id": "P05_Sky_Atmosphere", "order": 5, "optional": false, "required": true, "modules": ["engine_20_atmosphere_sky_webgl2"], "reservedInProgressModules": null, "dependsOn": [], "resolution": "full", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0"}, "outputs": ["scene_hdr_a"], "ubos": [10], "uboBlocks": ["AtmosphereSkyBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"]], "activeUboSlotMask": 1024, "reservedUboSlotMask": 0, "texInputMask": 1}),
  Object.freeze({"id": "P06_Clouds_NightSky", "order": 6, "optional": true, "required": false, "modules": ["engine_50_clouds_nightsky_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P05_Sky_Atmosphere"], "resolution": "half (clouds) + full (night sky / composite)", "fboFormat": "RGBA16F (GL_ONE, GL_ONE_MINUS_SRC_ALPHA; fb RGBA8)", "inputs": {"0": "mat_slot_0_or_atmos_sky"}, "outputs": ["volumetric_clouds_rt", "scene_hdr_a"], "ubos": [20, 21], "uboBlocks": ["CloudSlabBlock", "NightSkyBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0_or_atmos_sky"]], "activeUboSlotMask": 3145728, "reservedUboSlotMask": 0, "texInputMask": 1}),
  Object.freeze({"id": "P07_Opaque_World", "order": 7, "optional": false, "required": true, "modules": ["engine_09_terrain_blend_glsl", "engine_10_material_psh_glsl", "engine_22_lights_bloom_webgl2", "engine_24_weather_wetness_webgl2"], "reservedInProgressModules": ["engine_54_ibl_sh_webgl2"], "dependsOn": ["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P06_Clouds_NightSky"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + opt MRT2 RG16F (velocity) + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "11": "csm_atlas", "12": "csm_cloud_mask"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil", "scene_velocity"], "ubos": [0, 1, 2, 8, 9], "uboBlocks": ["CsmParams", "TerrainBlendParams", "MaterialHdParams", "LightBlock", "WeatherBlock"], "reservedUbos": [19], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [11, "csm_atlas"], [12, "csm_cloud_mask"]], "activeUboSlotMask": 775, "reservedUboSlotMask": 524288, "texInputMask": 6399}),
  Object.freeze({"id": "P08_Character_Hero_PBR", "order": 8, "optional": true, "required": false, "modules": ["engine_25_character_pbr_webgl2"], "reservedInProgressModules": ["engine_54_ibl_sh_webgl2"], "dependsOn": ["P07_Opaque_World"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + D24S8 (0 extra LUT samplers; ps[8..15])", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "11": "csm_atlas"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"], "ubos": [0, 2, 8, 20], "uboBlocks": ["CsmParams", "MaterialHdParams", "LightBlock", "CharacterPbrParams"], "reservedUbos": [19], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [11, "csm_atlas"]], "activeUboSlotMask": 1048837, "reservedUboSlotMask": 524288, "texInputMask": 2051}),
  Object.freeze({"id": "P09_POM_Triplanar_Detail", "order": 9, "optional": true, "required": false, "modules": ["engine_43_pom_triplanar_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P07_Opaque_World"], "resolution": "full", "fboFormat": "MRT0 RGBA16F + MRT1 RGBA8 + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "14": "gtao_ao_buffer"}, "outputs": ["scene_hdr_a", "gtao_scene_normal", "primary_depth_stencil"], "ubos": [0, 8, 20], "uboBlocks": ["CsmParams", "LightBlock", "PomTriplanarBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [8, "scene_color_or_macro_noise"], [14, "gtao_ao_buffer"]], "activeUboSlotMask": 1048833, "reservedUboSlotMask": 0, "texInputMask": 16895}),
  Object.freeze({"id": "P10_Foliage_Impostors_Grass", "order": 10, "optional": true, "required": false, "modules": ["engine_42_impostors_grass_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P07_Opaque_World"], "resolution": "full (instanced alpha-cutout / Bayer dither)", "fboFormat": "RGBA16F + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "2": "mat_slot_2_or_ae_ev", "11": "csm_atlas"}, "outputs": ["scene_hdr_a", "primary_depth_stencil"], "ubos": [0, 20, 21, 22, 23], "uboBlocks": ["CsmParams", "FoliageFrameBlock", "ImpostorBlock", "GrassBlock", "CanopyBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [2, "mat_slot_2_or_ae_ev"], [11, "csm_atlas"]], "activeUboSlotMask": 15728641, "reservedUboSlotMask": 0, "texInputMask": 2055}),
  Object.freeze({"id": "P11_Opacity_Alpha", "order": 11, "optional": false, "required": true, "modules": ["engine_10_material_psh_glsl", "engine_24_weather_wetness_webgl2"], "reservedInProgressModules": ["engine_54_ibl_sh_webgl2"], "dependsOn": ["P08_Character_Hero_PBR", "P09_POM_Triplanar_Detail", "P10_Foliage_Impostors_Grass"], "resolution": "full", "fboFormat": "RGBA16F + D24S8 (P0 SWG_GL07_OPACITY)", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror"}, "outputs": ["scene_hdr_a", "primary_depth_stencil"], "ubos": [2, 8, 9], "uboBlocks": ["MaterialHdParams", "LightBlock", "WeatherBlock"], "reservedUbos": [19], "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [4, "mat_slot_4_or_planar_mirror"]], "activeUboSlotMask": 772, "reservedUboSlotMask": 524288, "texInputMask": 19}),
  Object.freeze({"id": "P12_SceneSnapshot_Blit", "order": 12, "optional": false, "required": true, "modules": ["engine_08_river_webgl2", "engine_14_csm_webgl2", "engine_17_gtao_webgl2", "engine_19_reflections_webgl2", "engine_20_atmosphere_sky_webgl2", "engine_28_water_gerstner_webgl2", "engine_31_volumetric_fog_webgl2", "engine_36_vfx_decals_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P11_Opacity_Alpha"], "resolution": "full (+ optional half depth)", "fboFormat": "RGBA16F copy + DEPTH24_STENCIL8 blit (+ opt R32F half-depth)", "inputs": {}, "outputs": ["scene_color_copy", "scene_depth_snapshot", "half_depth_copy"], "ubos": [], "uboBlocks": [], "reservedUbos": null, "textures": [], "activeUboSlotMask": 0, "reservedUboSlotMask": 0, "texInputMask": 0}),
  Object.freeze({"id": "P13_HiZ_Pyramid", "order": 13, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P12_SceneSnapshot_Blit"], "resolution": "half 6-mip pyramid", "fboFormat": "RGBA32F (fb RGBA16F)", "inputs": {"9": "scene_depth_or_hiz"}, "outputs": ["ms_hiZTexture"], "ubos": [14], "uboBlocks": ["ReflectionSsrBlock"], "reservedUbos": null, "textures": [[9, "scene_depth_or_hiz"]], "activeUboSlotMask": 16384, "reservedUboSlotMask": 0, "texInputMask": 512}),
  Object.freeze({"id": "P14_VFX_Particles_Decals", "order": 14, "optional": true, "required": false, "modules": ["engine_36_vfx_decals_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P12_SceneSnapshot_Blit"], "resolution": "full (OBB decals + soft billboards + LOD cutout)", "fboFormat": "RGBA16F (alpha/additive blend, depth-read)", "inputs": {"0": "mat_slot_0", "9": "scene_depth_or_hiz", "13": "gtao_scene_normal"}, "outputs": ["scene_hdr_a"], "ubos": [20, 21, 22], "uboBlocks": ["VfxFrameBlock", "VfxParticleBlock", "VfxDecalBlock"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [9, "scene_depth_or_hiz"], [13, "gtao_scene_normal"]], "activeUboSlotMask": 7340032, "reservedUboSlotMask": 0, "texInputMask": 8705}),
  Object.freeze({"id": "P15_Water_River_Gerstner", "order": 15, "optional": false, "required": true, "modules": ["engine_08_river_webgl2", "engine_28_water_gerstner_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P03_PlanarMirror_Prepass", "P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit"], "resolution": "full", "fboFormat": "RGBA16F + D24S8", "inputs": {"0": "mat_slot_0", "1": "mat_slot_1", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}, "outputs": ["scene_hdr_a"], "ubos": [3, 15, 17], "uboBlocks": ["RiverParams", "ReflectionPlanarBlock", "WaterGerstnerParams"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [1, "mat_slot_1"], [4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [10, "env_cube"]], "activeUboSlotMask": 163848, "reservedUboSlotMask": 0, "texInputMask": 1811}),
  Object.freeze({"id": "P16_CSM_Composite", "order": 16, "optional": false, "required": true, "modules": ["engine_14_csm_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P01_CSM_ShadowAtlas", "P02_CloudShadowMask", "P12_SceneSnapshot_Blit", "P14_VFX_Particles_Decals", "P15_Water_River_Gerstner"], "resolution": "full", "fboFormat": "RGBA16F (GL_ZERO, GL_SRC_COLOR)", "inputs": {"9": "scene_depth_or_hiz", "11": "csm_atlas", "12": "csm_cloud_mask"}, "outputs": ["scene_hdr_a"], "ubos": [0], "uboBlocks": ["CsmParams"], "reservedUbos": null, "textures": [[9, "scene_depth_or_hiz"], [11, "csm_atlas"], [12, "csm_cloud_mask"]], "activeUboSlotMask": 1, "reservedUboSlotMask": 0, "texInputMask": 6656}),
  Object.freeze({"id": "P17_GTAO", "order": 17, "optional": false, "required": true, "modules": ["engine_17_gtao_webgl2"], "reservedInProgressModules": ["engine_54_ibl_sh_webgl2"], "dependsOn": ["P12_SceneSnapshot_Blit", "P16_CSM_Composite"], "resolution": "half (raw/blur) -> full (composite)", "fboFormat": "RGBA8 (raw/blur/final) -> RGBA16F", "inputs": {"9": "scene_depth_or_hiz", "13": "gtao_scene_normal", "14": "gtao_ao_buffer"}, "outputs": ["gtao_ao_chain", "scene_hdr_a"], "ubos": [4, 5], "uboBlocks": ["GtaoRawParams", "GtaoPostParams"], "reservedUbos": [19], "textures": [[9, "scene_depth_or_hiz"], [13, "gtao_scene_normal"], [14, "gtao_ao_buffer"]], "activeUboSlotMask": 48, "reservedUboSlotMask": 524288, "texInputMask": 25088}),
  Object.freeze({"id": "P18_SSR_Resolve", "order": 18, "optional": true, "required": false, "modules": ["engine_19_reflections_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P04_PobProbe_Amortized", "P12_SceneSnapshot_Blit", "P13_HiZ_Pyramid", "P17_GTAO"], "resolution": "full", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "10": "env_cube"}, "outputs": ["ms_ssrTexture", "scene_hdr_a"], "ubos": [13, 14, 15, 16], "uboBlocks": ["ReflectionProbeBlock", "ReflectionSsrBlock", "ReflectionPlanarBlock", "ReflectionCameraBlock"], "reservedUbos": null, "textures": [[4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [10, "env_cube"]], "activeUboSlotMask": 122880, "reservedUboSlotMask": 0, "texInputMask": 1808}),
  Object.freeze({"id": "P19_AerialFog_VolFog", "order": 19, "optional": false, "required": true, "modules": ["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P01_CSM_ShadowAtlas", "P12_SceneSnapshot_Blit", "P17_GTAO", "P18_SSR_Resolve"], "resolution": "half (NVFG raymarch) + full (bilateral aerial composite)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"3": "mat_slot_3_or_godray_mask", "4": "mat_slot_4_or_planar_mirror", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz", "11": "csm_atlas"}, "outputs": ["ms_volFogTexture", "scene_hdr_b"], "ubos": [11, 20], "uboBlocks": ["AtmosphereFogBlock", "VolFogBlock"], "reservedUbos": null, "textures": [[3, "mat_slot_3_or_godray_mask"], [4, "mat_slot_4_or_planar_mirror"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"], [11, "csm_atlas"]], "activeUboSlotMask": 1050624, "reservedUboSlotMask": 0, "texInputMask": 2840}),
  Object.freeze({"id": "P20_GodRays", "order": 20, "optional": true, "required": false, "modules": ["engine_20_atmosphere_sky_webgl2", "engine_31_volumetric_fog_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P12_SceneSnapshot_Blit", "P19_AerialFog_VolFog"], "resolution": "half ping-pong (E5-20 mask->blur or E5-31 single-pass NGRY)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"3": "mat_slot_3_or_godray_mask", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["ms_godRaysTexture", "scene_hdr_b"], "ubos": [12, 21], "uboBlocks": ["AtmosphereGodRayBlock", "CrepuscularGodRayBlock"], "reservedUbos": null, "textures": [[3, "mat_slot_3_or_godray_mask"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 2101248, "reservedUboSlotMask": 0, "texInputMask": 776}),
  Object.freeze({"id": "P21_AA_Temporal_FXAA", "order": 21, "optional": true, "required": false, "modules": ["engine_35_aa_upscale_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P19_AerialFog_VolFog", "P20_GodRays"], "resolution": "full (ping-pong history)", "fboFormat": "RGBA16F (fb RGBA8)", "inputs": {"0": "mat_slot_0", "5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["taa_history_pingpong", "scene_hdr_a"], "ubos": [20], "uboBlocks": ["AaTemporalParams"], "reservedUbos": null, "textures": [[0, "mat_slot_0"], [5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 865}),
  Object.freeze({"id": "P22_Cine_DoF_MotionBlur_Flare", "order": 22, "optional": true, "required": false, "modules": ["engine_37_cine_dof_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P21_AA_Temporal_FXAA"], "resolution": "full (CoC/MB/comp) + half (bokeh/flare streak)", "fboFormat": "RGBA16F + R16F CoC (fb RGBA8)", "inputs": {"5": "mat_slot_5_or_velocity", "6": "mat_slot_6_or_blue_noise", "7": "mat_slot_7_or_flare", "8": "scene_color_or_macro_noise", "9": "scene_depth_or_hiz"}, "outputs": ["cine_dof_coc", "cine_dof_bokeh_half", "cine_flare_streak_half", "scene_hdr_b"], "ubos": [20], "uboBlocks": ["CinePostParams"], "reservedUbos": null, "textures": [[5, "mat_slot_5_or_velocity"], [6, "mat_slot_6_or_blue_noise"], [7, "mat_slot_7_or_flare"], [8, "scene_color_or_macro_noise"], [9, "scene_depth_or_hiz"]], "activeUboSlotMask": 1048576, "reservedUboSlotMask": 0, "texInputMask": 992}),
  Object.freeze({"id": "P23_Bloom_AE_Tonemap_CAS", "order": 23, "optional": false, "required": true, "modules": ["engine_22_lights_bloom_webgl2", "engine_15_hdr_cas_webgl2"], "reservedInProgressModules": null, "dependsOn": ["P22_Cine_DoF_MotionBlur_Flare"], "resolution": "5-mip down + 4-mip disjoint up + 1x1 AE -> full swapchain", "fboFormat": "RGBA16F bloom/AE -> RGBA8 swapchain / SDR fallback", "inputs": {"2": "mat_slot_2_or_ae_ev", "8": "scene_color_or_macro_noise", "15": "hdr_bloom_buffer"}, "outputs": ["bloom_down_5mip", "bloom_up_4mip", "ae_ev_pingpong", "swapchain_backbuffer"], "ubos": [6, 7, 18], "uboBlocks": ["PostHdrBloomAeParams", "PostTonemapCasParams", "BloomKawaseParams"], "reservedUbos": null, "textures": [[2, "mat_slot_2_or_ae_ev"], [8, "scene_color_or_macro_noise"], [15, "hdr_bloom_buffer"]], "activeUboSlotMask": 262336, "reservedUboSlotMask": 0, "texInputMask": 33028}),
]);

const EXPECTED_DAG_TEX_BINDINGS_76 = Object.freeze([
  [3, 0, "mat_slot_0"],
  [3, 1, "mat_slot_1"],
  [4, 0, "mat_slot_0"],
  [5, 0, "mat_slot_0"],
  [6, 0, "mat_slot_0_or_atmos_sky"],
  [7, 0, "mat_slot_0"],
  [7, 1, "mat_slot_1"],
  [7, 2, "mat_slot_2_or_ae_ev"],
  [7, 3, "mat_slot_3_or_godray_mask"],
  [7, 4, "mat_slot_4_or_planar_mirror"],
  [7, 5, "mat_slot_5_or_velocity"],
  [7, 6, "mat_slot_6_or_blue_noise"],
  [7, 7, "mat_slot_7_or_flare"],
  [7, 11, "csm_atlas"],
  [7, 12, "csm_cloud_mask"],
  [8, 0, "mat_slot_0"],
  [8, 1, "mat_slot_1"],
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
  "1080p": Object.freeze({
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
    targets: Object.freeze([
      Object.freeze({"name": "scene_hdr_a", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-41_v2", "bpp": 8, "note": "Primary HDR color target"}),
      Object.freeze({"name": "scene_hdr_b", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong HDR target for fog/godrays/bloom"}),
      Object.freeze({"name": "primary_depth_stencil", "tier": "core", "resolution": "1920x1080", "format": "DEPTH24_STENCIL8", "bytes": 8294400, "origin": "E5-41_v2", "bpp": 4, "note": "Primary FBO depth+stencil"}),
      Object.freeze({"name": "gtao_scene_normal", "tier": "core", "resolution": "1920x1080", "format": "RGBA8", "bytes": 8294400, "origin": "E5-41_v2", "bpp": 4, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)"}),
      Object.freeze({"name": "scene_color_copy", "tier": "core", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-41_v2", "bpp": 8, "note": "Shared opaque color copy for River/Water/SSR"}),
      Object.freeze({"name": "scene_depth_snapshot", "tier": "core", "resolution": "1920x1080", "format": "DEPTH24_STENCIL8", "bytes": 8294400, "origin": "E5-41_v2", "bpp": 4, "note": "Single blitted depth snapshot (unit 9)"}),
      Object.freeze({"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bytes": 16777216, "origin": "E5-41_v2", "bpp": 4, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)"}),
      Object.freeze({"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 960x540", "format": "RGBA8", "bytes": 6220800, "origin": "E5-41_v2", "bpp": 4, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)"}),
      Object.freeze({"name": "bloom_down_5mip", "tier": "core", "resolution": "960x540 5-mip", "format": "RGBA16F", "bytes": 5523360, "origin": "E5-41_v2", "bpp": 8, "note": "Dual-Kawase down pyramid (1/2..1/32)"}),
      Object.freeze({"name": "bloom_up_4mip", "tier": "core", "resolution": "960x540 4-mip", "format": "RGBA16F", "bytes": 5507520, "origin": "E5-41_v2", "bpp": 8, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)"}),
      Object.freeze({"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bytes": 16, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong auto-exposure EV"}),
      Object.freeze({"name": "swapchain_backbuffer", "tier": "core", "resolution": "1920x1080", "format": "RGBA8", "bytes": 8294400, "origin": "E5-41_v2", "bpp": 4, "note": "Final SDR presentation target"}),
      Object.freeze({"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bytes": 262144, "origin": "E5-41_v2", "bpp": 1, "note": "Optional CSM_USE_CLOUD_TEX mask"}),
      Object.freeze({"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bytes": 3145728, "origin": "E5-41_v2", "bpp": 12, "note": "E5-19 planar mirror prepass + depth"}),
      Object.freeze({"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bytes": 67108608, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 LRU interior cubemap cache (fixed size)"}),
      Object.freeze({"name": "ms_hiZTexture", "tier": "optional", "resolution": "960x540 6-mip", "format": "RGBA32F", "bytes": 11054400, "origin": "E5-41_v2", "bpp": 16, "note": "E5-19 fragment min-depth Hi-Z pyramid"}),
      Object.freeze({"name": "ms_ssrTexture", "tier": "optional", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 full-res resolved SSR buffer"}),
      Object.freeze({"name": "ms_volFogTexture", "tier": "optional", "resolution": "960x540", "format": "RGBA16F", "bytes": 4147200, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res volumetric fog buffer (NVFG)"}),
      Object.freeze({"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 960x540", "format": "RGBA16F", "bytes": 8294400, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res ping-pong god rays (NGRY)"}),
      Object.freeze({"name": "taa_history_pingpong", "tier": "optional_v3", "resolution": "2x 1920x1080", "format": "RGBA16F", "bytes": 33177600, "origin": "E5-35"}),
      Object.freeze({"name": "scene_velocity", "tier": "optional_v3", "resolution": "1920x1080", "format": "RG16F", "bytes": 8294400, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "half_depth_copy", "tier": "optional_v3", "resolution": "960x540", "format": "R32F", "bytes": 2073600, "origin": "E5-31"}),
      Object.freeze({"name": "volumetric_clouds_rt", "tier": "optional_v3", "resolution": "960x540", "format": "RGBA16F", "bytes": 4147200, "origin": "E5-50"}),
      Object.freeze({"name": "cine_dof_coc", "tier": "optional_v3", "resolution": "1920x1080", "format": "R16F", "bytes": 4147200, "origin": "E5-37"}),
      Object.freeze({"name": "cine_dof_bokeh_half", "tier": "optional_v3", "resolution": "960x540", "format": "RGBA16F", "bytes": 4147200, "origin": "E5-37"}),
      Object.freeze({"name": "cine_flare_streak_half", "tier": "optional_v3", "resolution": "960x540", "format": "RGBA16F", "bytes": 4147200, "origin": "E5-37"}),
      Object.freeze({"name": "blue_noise_128", "tier": "optional_v3", "resolution": "128x128", "format": "R8", "bytes": 16384, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "resolution": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432, "origin": "E5-50"}),
      Object.freeze({"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "resolution": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520, "origin": "E5-42"}),
    ]),
  }),
  "1440p": Object.freeze({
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
    targets: Object.freeze([
      Object.freeze({"name": "scene_hdr_a", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bytes": 29491200, "origin": "E5-41_v2", "bpp": 8, "note": "Primary HDR color target"}),
      Object.freeze({"name": "scene_hdr_b", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bytes": 29491200, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong HDR target for fog/godrays/bloom"}),
      Object.freeze({"name": "primary_depth_stencil", "tier": "core", "resolution": "2560x1440", "format": "DEPTH24_STENCIL8", "bytes": 14745600, "origin": "E5-41_v2", "bpp": 4, "note": "Primary FBO depth+stencil"}),
      Object.freeze({"name": "gtao_scene_normal", "tier": "core", "resolution": "2560x1440", "format": "RGBA8", "bytes": 14745600, "origin": "E5-41_v2", "bpp": 4, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)"}),
      Object.freeze({"name": "scene_color_copy", "tier": "core", "resolution": "2560x1440", "format": "RGBA16F", "bytes": 29491200, "origin": "E5-41_v2", "bpp": 8, "note": "Shared opaque color copy for River/Water/SSR"}),
      Object.freeze({"name": "scene_depth_snapshot", "tier": "core", "resolution": "2560x1440", "format": "DEPTH24_STENCIL8", "bytes": 14745600, "origin": "E5-41_v2", "bpp": 4, "note": "Single blitted depth snapshot (unit 9)"}),
      Object.freeze({"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bytes": 16777216, "origin": "E5-41_v2", "bpp": 4, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)"}),
      Object.freeze({"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 1280x720", "format": "RGBA8", "bytes": 11059200, "origin": "E5-41_v2", "bpp": 4, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)"}),
      Object.freeze({"name": "bloom_down_5mip", "tier": "core", "resolution": "1280x720 5-mip", "format": "RGBA16F", "bytes": 9820800, "origin": "E5-41_v2", "bpp": 8, "note": "Dual-Kawase down pyramid (1/2..1/32)"}),
      Object.freeze({"name": "bloom_up_4mip", "tier": "core", "resolution": "1280x720 4-mip", "format": "RGBA16F", "bytes": 9792000, "origin": "E5-41_v2", "bpp": 8, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)"}),
      Object.freeze({"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bytes": 16, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong auto-exposure EV"}),
      Object.freeze({"name": "swapchain_backbuffer", "tier": "core", "resolution": "2560x1440", "format": "RGBA8", "bytes": 14745600, "origin": "E5-41_v2", "bpp": 4, "note": "Final SDR presentation target"}),
      Object.freeze({"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bytes": 262144, "origin": "E5-41_v2", "bpp": 1, "note": "Optional CSM_USE_CLOUD_TEX mask"}),
      Object.freeze({"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bytes": 3145728, "origin": "E5-41_v2", "bpp": 12, "note": "E5-19 planar mirror prepass + depth"}),
      Object.freeze({"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bytes": 67108608, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 LRU interior cubemap cache (fixed size)"}),
      Object.freeze({"name": "ms_hiZTexture", "tier": "optional", "resolution": "1280x720 6-mip", "format": "RGBA32F", "bytes": 19655680, "origin": "E5-41_v2", "bpp": 16, "note": "E5-19 fragment min-depth Hi-Z pyramid"}),
      Object.freeze({"name": "ms_ssrTexture", "tier": "optional", "resolution": "2560x1440", "format": "RGBA16F", "bytes": 29491200, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 full-res resolved SSR buffer"}),
      Object.freeze({"name": "ms_volFogTexture", "tier": "optional", "resolution": "1280x720", "format": "RGBA16F", "bytes": 7372800, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res volumetric fog buffer (NVFG)"}),
      Object.freeze({"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 1280x720", "format": "RGBA16F", "bytes": 14745600, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res ping-pong god rays (NGRY)"}),
      Object.freeze({"name": "taa_history_pingpong", "tier": "optional_v3", "resolution": "2x 2560x1440", "format": "RGBA16F", "bytes": 58982400, "origin": "E5-35"}),
      Object.freeze({"name": "scene_velocity", "tier": "optional_v3", "resolution": "2560x1440", "format": "RG16F", "bytes": 14745600, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "half_depth_copy", "tier": "optional_v3", "resolution": "1280x720", "format": "R32F", "bytes": 3686400, "origin": "E5-31"}),
      Object.freeze({"name": "volumetric_clouds_rt", "tier": "optional_v3", "resolution": "1280x720", "format": "RGBA16F", "bytes": 7372800, "origin": "E5-50"}),
      Object.freeze({"name": "cine_dof_coc", "tier": "optional_v3", "resolution": "2560x1440", "format": "R16F", "bytes": 7372800, "origin": "E5-37"}),
      Object.freeze({"name": "cine_dof_bokeh_half", "tier": "optional_v3", "resolution": "1280x720", "format": "RGBA16F", "bytes": 7372800, "origin": "E5-37"}),
      Object.freeze({"name": "cine_flare_streak_half", "tier": "optional_v3", "resolution": "1280x720", "format": "RGBA16F", "bytes": 7372800, "origin": "E5-37"}),
      Object.freeze({"name": "blue_noise_128", "tier": "optional_v3", "resolution": "128x128", "format": "R8", "bytes": 16384, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "resolution": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432, "origin": "E5-50"}),
      Object.freeze({"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "resolution": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520, "origin": "E5-42"}),
    ]),
  }),
  "4k": Object.freeze({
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
    targets: Object.freeze([
      Object.freeze({"name": "scene_hdr_a", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bytes": 66355200, "origin": "E5-41_v2", "bpp": 8, "note": "Primary HDR color target"}),
      Object.freeze({"name": "scene_hdr_b", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bytes": 66355200, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong HDR target for fog/godrays/bloom"}),
      Object.freeze({"name": "primary_depth_stencil", "tier": "core", "resolution": "3840x2160", "format": "DEPTH24_STENCIL8", "bytes": 33177600, "origin": "E5-41_v2", "bpp": 4, "note": "Primary FBO depth+stencil"}),
      Object.freeze({"name": "gtao_scene_normal", "tier": "core", "resolution": "3840x2160", "format": "RGBA8", "bytes": 33177600, "origin": "E5-41_v2", "bpp": 4, "note": "MRT1 oNormalRoughness (RGB=normal, A=roughness)"}),
      Object.freeze({"name": "scene_color_copy", "tier": "core", "resolution": "3840x2160", "format": "RGBA16F", "bytes": 66355200, "origin": "E5-41_v2", "bpp": 8, "note": "Shared opaque color copy for River/Water/SSR"}),
      Object.freeze({"name": "scene_depth_snapshot", "tier": "core", "resolution": "3840x2160", "format": "DEPTH24_STENCIL8", "bytes": 33177600, "origin": "E5-41_v2", "bpp": 4, "note": "Single blitted depth snapshot (unit 9)"}),
      Object.freeze({"name": "csm_atlas_2048", "tier": "core", "resolution": "2048x2048", "format": "R32F", "bytes": 16777216, "origin": "E5-41_v2", "bpp": 4, "note": "2x2 4-cascade shadow atlas (+48 MiB for 4096^2)"}),
      Object.freeze({"name": "gtao_ao_chain", "tier": "core", "resolution": "3x 1920x1080", "format": "RGBA8", "bytes": 24883200, "origin": "E5-41_v2", "bpp": 4, "note": "ms_rawAO + ms_blurTemp + ms_finalAO (half-res)"}),
      Object.freeze({"name": "bloom_down_5mip", "tier": "core", "resolution": "1920x1080 5-mip", "format": "RGBA16F", "bytes": 22096320, "origin": "E5-41_v2", "bpp": 8, "note": "Dual-Kawase down pyramid (1/2..1/32)"}),
      Object.freeze({"name": "bloom_up_4mip", "tier": "core", "resolution": "1920x1080 4-mip", "format": "RGBA16F", "bytes": 22032000, "origin": "E5-41_v2", "bpp": 8, "note": "Disjoint Dual-Kawase up pyramid (1/2..1/16)"}),
      Object.freeze({"name": "ae_ev_pingpong", "tier": "core", "resolution": "2x 1x1", "format": "RGBA16F", "bytes": 16, "origin": "E5-41_v2", "bpp": 8, "note": "Ping-pong auto-exposure EV"}),
      Object.freeze({"name": "swapchain_backbuffer", "tier": "core", "resolution": "3840x2160", "format": "RGBA8", "bytes": 33177600, "origin": "E5-41_v2", "bpp": 4, "note": "Final SDR presentation target"}),
      Object.freeze({"name": "csm_cloud_mask", "tier": "optional", "resolution": "512x512", "format": "R8", "bytes": 262144, "origin": "E5-41_v2", "bpp": 1, "note": "Optional CSM_USE_CLOUD_TEX mask"}),
      Object.freeze({"name": "ms_planarWaterTexture", "tier": "optional", "resolution": "512x512", "format": "RGBA16F+DEPTH24", "bytes": 3145728, "origin": "E5-41_v2", "bpp": 12, "note": "E5-19 planar mirror prepass + depth"}),
      Object.freeze({"name": "pob_cell_cubemaps", "tier": "optional", "resolution": "16x 256x256x6x9m", "format": "RGBA16F", "bytes": 67108608, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 LRU interior cubemap cache (fixed size)"}),
      Object.freeze({"name": "ms_hiZTexture", "tier": "optional", "resolution": "1920x1080 6-mip", "format": "RGBA32F", "bytes": 44224320, "origin": "E5-41_v2", "bpp": 16, "note": "E5-19 fragment min-depth Hi-Z pyramid"}),
      Object.freeze({"name": "ms_ssrTexture", "tier": "optional", "resolution": "3840x2160", "format": "RGBA16F", "bytes": 66355200, "origin": "E5-41_v2", "bpp": 8, "note": "E5-19 full-res resolved SSR buffer"}),
      Object.freeze({"name": "ms_volFogTexture", "tier": "optional", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res volumetric fog buffer (NVFG)"}),
      Object.freeze({"name": "ms_godRaysTexture", "tier": "optional", "resolution": "2x 1920x1080", "format": "RGBA16F", "bytes": 33177600, "origin": "E5-41_v2", "bpp": 8, "note": "E5-20 half-res ping-pong god rays (NGRY)"}),
      Object.freeze({"name": "taa_history_pingpong", "tier": "optional_v3", "resolution": "2x 3840x2160", "format": "RGBA16F", "bytes": 132710400, "origin": "E5-35"}),
      Object.freeze({"name": "scene_velocity", "tier": "optional_v3", "resolution": "3840x2160", "format": "RG16F", "bytes": 33177600, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "half_depth_copy", "tier": "optional_v3", "resolution": "1920x1080", "format": "R32F", "bytes": 8294400, "origin": "E5-31"}),
      Object.freeze({"name": "volumetric_clouds_rt", "tier": "optional_v3", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-50"}),
      Object.freeze({"name": "cine_dof_coc", "tier": "optional_v3", "resolution": "3840x2160", "format": "R16F", "bytes": 16588800, "origin": "E5-37"}),
      Object.freeze({"name": "cine_dof_bokeh_half", "tier": "optional_v3", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-37"}),
      Object.freeze({"name": "cine_flare_streak_half", "tier": "optional_v3", "resolution": "1920x1080", "format": "RGBA16F", "bytes": 16588800, "origin": "E5-37"}),
      Object.freeze({"name": "blue_noise_128", "tier": "optional_v3", "resolution": "128x128", "format": "R8", "bytes": 16384, "origin": "E5-35+E5-37"}),
      Object.freeze({"name": "csm_cloud_mask_rgba8_delta", "tier": "optional_v3", "resolution": "512x512", "format": "RGBA8-R8 delta", "bytes": 786432, "origin": "E5-50"}),
      Object.freeze({"name": "foliage_impostor_atlases_8x512", "tier": "optional_v3_asset", "resolution": "8x 512x512 (albedo+ND+thick)", "format": "RGBA8+RGBA8+RG8", "bytes": 20971520, "origin": "E5-42"}),
    ]),
  }),
});

const EXPECTED_VRAM_RESERVED_E5_54 = Object.freeze({
  "globalIblSkyCube256Rgba16fBytes": 4194288,
  "globalIblSkyCube128Rgba16fBytes": 1048560,
  "optionalBrdfLut256Rg16fBytes": 262144,
  "shL216ProbesBytes": 2304,
  "note": "Not included in total_full_v3_mib because E5-54 is still in progress."
});

const mib2 = (bytes) => Number((bytes / (1024 * 1024)).toFixed(2));

test('manifest lock: metadata, source SHA-256, hardware limits, and verification totals match render_graph_v3.json', () => {
  assert.equal(RENDER_GRAPH_V3_SCHEMA_VERSION, "3.0.0");
  assert.equal(RENDER_GRAPH_V3_WORKER, "E5-59");
  assert.equal(RENDER_GRAPH_V3_SUPERSEDES, "engine_41_shader_registry_v2/render_graph_v2.json (v2.0.0, 11 modules)");
  assert.equal(RENDER_GRAPH_V3_TARGET_API, "WebGL2 / GLSL ES 3.00");
  assert.equal(RENDER_GRAPH_V3_SOURCE_SHA256, EXPECTED_SOURCE_SHA256);

  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(DEDICATED_UBO_SLOTS, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual(RESERVED_UBO_SLOTS, [19]);
  assert.deepEqual(STAGE_DISJOINT_UBO_SLOTS, [20, 21, 22, 23]);

  assert.deepEqual(HARDWARE_LIMITS_V3, {
    maxTextureImageUnitsGuaranteed: 16,
    textureUnitRange: [0, 15],
    maxUboBindingsWebgl2Min: 24,
    uboBindingRangeUsed: [0, 23],
    uboDedicatedSlotsV2: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
    uboReservedSlotE554: [19],
    uboStageDisjointSlotsV3: [20, 21, 22, 23],
    uniqueActiveUboBlocks: 35,
    uniqueActiveUboBytes: 7760,
    reservedUboBytes: 256,
    es3LayoutBindingQualifiersAllowed: false,
  });

  assert.deepEqual(VERIFICATION_TOTALS_V3, {
    totalCompletedModules: 19,
    v2ModuleCount: 11,
    v3AddedModuleCount: 8,
    totalFilesHashed: 78,
    totalFileBytes: 1319810,
    totalDagPasses: 23,
    totalGlslangCompiles: 187,
    totalGlslangLinks: 44,
    totalGlslangChecks: 231,
    nonCommentLayoutBindingViolations: 0,
  });
  assert.equal(
    VERIFICATION_TOTALS_V3.v2ModuleCount + VERIFICATION_TOTALS_V3.v3AddedModuleCount,
    VERIFICATION_TOTALS_V3.totalCompletedModules,
  );
  assert.equal(
    VERIFICATION_TOTALS_V3.totalGlslangCompiles + VERIFICATION_TOTALS_V3.totalGlslangLinks,
    VERIFICATION_TOTALS_V3.totalGlslangChecks,
  );

  assert.equal(RENDER_GRAPH_V3.schemaVersion, RENDER_GRAPH_V3_SCHEMA_VERSION);
  assert.equal(RENDER_GRAPH_V3.worker, RENDER_GRAPH_V3_WORKER);
  assert.equal(RENDER_GRAPH_V3.supersedes, RENDER_GRAPH_V3_SUPERSEDES);
  assert.equal(RENDER_GRAPH_V3.targetApi, RENDER_GRAPH_V3_TARGET_API);
  assert.equal(RENDER_GRAPH_V3.sourceSha256, RENDER_GRAPH_V3_SOURCE_SHA256);
  assert.equal(RENDER_GRAPH_V3.hardwareLimits, HARDWARE_LIMITS_V3);
  assert.equal(RENDER_GRAPH_V3.verificationTotals, VERIFICATION_TOTALS_V3);
  assert.equal(RENDER_GRAPH_V3.moduleIds, MODULE_IDS_V3);
  assert.equal(RENDER_GRAPH_V3.reservedInProgressModules, RESERVED_IN_PROGRESS_MODULES_V3);
  assert.equal(RENDER_GRAPH_V3.textureUnits, TEXTURE_UNITS_V3);
  assert.equal(RENDER_GRAPH_V3.uboBindings, UBO_BINDINGS_V3);
  assert.equal(RENDER_GRAPH_V3.passes, RENDER_GRAPH_V3_PASSES);
  assert.equal(RENDER_GRAPH_V3.vramBudgets, VRAM_BUDGETS_V3);
  assert.equal(RENDER_GRAPH_V3.vramReservedE554, VRAM_RESERVED_E5_54_V3);
});

test('manifest lock: all 19 ordered modules + 1 reserved module match canonically and bidirectionally', () => {
  assert.equal(MODULE_IDS_V3.length, 19);
  assert.deepEqual(MODULE_IDS_V3, EXPECTED_MODULE_IDS);
  assert.equal(new Set(MODULE_IDS_V3).size, 19);
  assert.deepEqual(RESERVED_IN_PROGRESS_MODULES_V3, EXPECTED_RESERVED_MODULES);

  const moduleSet = new Set(MODULE_IDS_V3);
  const reservedSet = new Set(RESERVED_IN_PROGRESS_MODULES_V3.map((m) => m.moduleId));
  const usedInPasses = new Set();
  const reservedInPasses = new Set();

  for (const pass of RENDER_GRAPH_V3_PASSES) {
    for (const modId of pass.modules) {
      assert.ok(moduleSet.has(modId), `pass ${pass.id} references unknown module ${modId}`);
      usedInPasses.add(modId);
    }
    for (const modId of pass.reservedInProgressModules ?? []) {
      assert.ok(reservedSet.has(modId), `pass ${pass.id} references unknown reserved module ${modId}`);
      reservedInPasses.add(modId);
    }
  }
  assert.deepEqual([...usedInPasses].sort(), [...MODULE_IDS_V3].sort());
  assert.deepEqual([...reservedInPasses].sort(), [...reservedSet].sort());

  for (const ubo of UBO_BINDINGS_V3) {
    if (ubo.status === 'active') {
      assert.ok(moduleSet.has(ubo.ownerModule), `active UBO ${ubo.blockName} owner ${ubo.ownerModule} missing`);
    } else {
      assert.ok(reservedSet.has(ubo.ownerModule), `reserved UBO ${ubo.blockName} owner ${ubo.ownerModule} missing`);
    }
  }
});

test('manifest lock: all 23 passes (order, required, dependsOn, inputs, outputs, uboBlocks) and 76 tex bindings', () => {
  assert.equal(RENDER_GRAPH_V3_PASSES.length, 23);
  assert.equal(EXPECTED_PASSES.length, 23);

  let requiredCount = 0;
  let optionalCount = 0;
  const collectedTexBindings = [];
  const passIndexById = new Map();

  for (let i = 0; i < EXPECTED_PASSES.length; i++) {
    const exp = EXPECTED_PASSES[i];
    const act = RENDER_GRAPH_V3_PASSES[i];

    assert.equal(act.id, exp.id);
    assert.equal(RENDER_GRAPH_V3_PASS_BY_ID[exp.id], act);
    assert.equal(act.order, exp.order);
    assert.equal(act.order, i + 1);
    assert.equal(act.optional, exp.optional);
    assert.equal(!act.optional, exp.required, `${exp.id} required (!optional) mismatch`);
    if (exp.required) requiredCount++;
    else optionalCount++;

    assert.deepEqual(act.modules, exp.modules, `${exp.id} modules`);
    assert.deepEqual(act.reservedInProgressModules ?? null, exp.reservedInProgressModules, `${exp.id} reservedInProgressModules`);
    assert.deepEqual(act.dependsOn, exp.dependsOn, `${exp.id} dependsOn`);
    assert.equal(act.resolution, exp.resolution, `${exp.id} resolution`);
    assert.equal(act.fboFormat, exp.fboFormat, `${exp.id} fboFormat`);
    assert.deepEqual(act.inputs, exp.inputs, `${exp.id} inputs`);
    assert.deepEqual(act.outputs, exp.outputs, `${exp.id} outputs`);
    assert.deepEqual(act.ubos, exp.ubos, `${exp.id} ubos`);
    assert.deepEqual(act.uboBlocks, exp.uboBlocks, `${exp.id} uboBlocks`);
    assert.deepEqual(act.reservedUbos ?? null, exp.reservedUbos, `${exp.id} reservedUbos`);
    assert.equal(act.textures, undefined, `${exp.id} must not declare redundant pass.textures property`);

    assert.equal(act.ubos.length, act.uboBlocks.length, `${exp.id} ubos/uboBlocks length`);
    let activeMask = 0;
    for (let u = 0; u < act.ubos.length; u++) {
      const slot = act.ubos[u];
      const blockName = act.uboBlocks[u];
      activeMask |= (1 << slot);
      const uboDef = UBO_BINDING_V3_BY_NAME[blockName];
      assert.ok(uboDef, `${exp.id} unknown UBO block ${blockName}`);
      assert.equal(uboDef.binding, slot, `${exp.id} block ${blockName} binding mismatch`);
      assert.equal(uboDef.status, 'active', `${exp.id} active pass ubo ${blockName} must be active`);
    }
    assert.equal(activeMask, exp.activeUboSlotMask, `${exp.id} activeUboSlotMask`);

    let reservedMask = 0;
    for (const slot of act.reservedUbos ?? []) {
      reservedMask |= (1 << slot);
      assert.ok(RESERVED_UBO_SLOTS.includes(slot), `${exp.id} reservedUbo slot ${slot} not reserved`);
    }
    assert.equal(reservedMask, exp.reservedUboSlotMask, `${exp.id} reservedUboSlotMask`);

    let texMask = 0;
    const derivedTex = Object.keys(act.inputs)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => {
        const unit = Number(k);
        const res = act.inputs[k];
        texMask |= (1 << unit);
        collectedTexBindings.push([act.order, unit, res]);
        return [unit, res];
      });
    assert.deepEqual(derivedTex, exp.textures, `${exp.id} derived textures`);
    assert.equal(texMask, exp.texInputMask, `${exp.id} texInputMask`);

    for (const dep of act.dependsOn) {
      assert.ok(passIndexById.has(dep), `${exp.id} dependency ${dep} must appear strictly earlier`);
      assert.ok(passIndexById.get(dep) < i, `${exp.id} dependency order violation on ${dep}`);
    }
    passIndexById.set(act.id, i);
  }

  assert.equal(requiredCount, 10);
  assert.equal(optionalCount, 13);
  assert.equal(collectedTexBindings.length, 76);
  assert.deepEqual(collectedTexBindings, EXPECTED_DAG_TEX_BINDINGS_76);

  const validation = validateGraphV3();
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.topologicalOrder, EXPECTED_PASSES.map((p) => p.id));
  assert.deepEqual(
    validation.warnings.map((w) => [w.code, w.passId, w.unit, w.resource, w.canonicalResource]),
    [['resource-alias', 'P06_Clouds_NightSky', 0, 'mat_slot_0_or_atmos_sky', 'mat_slot_0']],
  );
});

test('manifest lock: all 24 UBO slots, 36 blocks (sizes, vec4 slots, passMasks), and 16 texture units', () => {
  let slotMask = 0;
  let dedicatedBytes = 0;
  let reservedSlotBytes = 0;
  let stageDisjointBytes = 0;

  assert.equal(Object.keys(UBO_BINDINGS_V3_BY_SLOT).length, 24);
  for (let s = 0; s < 24; s++) {
    slotMask |= (1 << s);
    const list = UBO_BINDINGS_V3_BY_SLOT[s];
    assert.deepEqual(list.map((e) => e.blockName), EXPECTED_UBO_SLOTS[String(s)], `UBO slot ${s} block list`);
    for (const entry of list) {
      if (s < 19) dedicatedBytes += entry.sizeBytes;
      else if (s === 19) reservedSlotBytes += entry.sizeBytes;
      else stageDisjointBytes += entry.sizeBytes;
    }
  }
  assert.equal(slotMask, 0x00FFFFFF);
  assert.equal(dedicatedBytes, 4784);
  assert.equal(reservedSlotBytes, 256);
  assert.equal(stageDisjointBytes, 2976);
  assert.equal(dedicatedBytes + reservedSlotBytes + stageDisjointBytes, 8016);

  assert.equal(UBO_BINDINGS_V3.length, 36);
  let activeCount = 0;
  let activeBytes = 0;
  let activeVec4 = 0;
  let reservedCount = 0;
  let reservedBytes = 0;
  let reservedVec4 = 0;

  for (let i = 0; i < EXPECTED_UBO_BLOCKS.length; i++) {
    const exp = EXPECTED_UBO_BLOCKS[i];
    const act = UBO_BINDINGS_V3[i];

    assert.equal(act.binding, exp.binding, `ubo[${i}] binding`);
    assert.equal(act.blockName, exp.blockName, `ubo[${i}] blockName`);
    assert.equal(UBO_BINDING_V3_BY_NAME[exp.blockName], act);
    assert.equal(act.ownerModule, exp.ownerModule, `${exp.blockName} ownerModule`);
    assert.equal(act.origin, exp.origin, `${exp.blockName} origin`);
    assert.equal(act.status, exp.status, `${exp.blockName} status`);
    assert.equal(act.aliasingMode, exp.aliasingMode, `${exp.blockName} aliasingMode`);
    assert.equal(act.declarationStatus, exp.declarationStatus, `${exp.blockName} declarationStatus`);
    assert.equal(act.layout, exp.layout, `${exp.blockName} layout`);
    assert.equal(act.sizeBytes, exp.sizeBytes, `${exp.blockName} sizeBytes`);
    assert.equal(act.vec4Slots, exp.vec4Slots, `${exp.blockName} vec4Slots`);
    assert.equal(act.sizeBytes % 16, 0, `${exp.blockName} std140 16B alignment`);
    assert.equal(act.vec4Slots * 16, act.sizeBytes, `${exp.blockName} vec4Slots*16`);
    assert.deepEqual(act.passes, exp.passes, `${exp.blockName} passes`);

    let activeMask = 0;
    let reservedMask = 0;
    for (const pass of RENDER_GRAPH_V3_PASSES) {
      if (pass.uboBlocks.includes(exp.blockName)) {
        activeMask |= (1 << (pass.order - 1));
      }
      if (exp.status !== 'active' && (pass.reservedUbos ?? []).includes(exp.binding)) {
        reservedMask |= (1 << (pass.order - 1));
      }
    }
    assert.equal(activeMask, exp.passMask, `${exp.blockName} active passMask`);
    assert.equal(reservedMask, exp.reservedPassMask, `${exp.blockName} reservedPassMask`);

    if (exp.aliasingMode === 'stage_disjoint' || exp.aliasingMode === 'dedicated_reserved') {
      let declaredMask = 0;
      for (const pid of exp.passes) {
        declaredMask |= (1 << (RENDER_GRAPH_V3_PASS_BY_ID[pid].order - 1));
      }
      const actualMask = exp.status === 'active' ? activeMask : reservedMask;
      assert.equal(actualMask, declaredMask, `${exp.blockName} declared passes vs DAG mask`);
    }

    if (exp.status === 'active') {
      activeCount++;
      activeBytes += act.sizeBytes;
      activeVec4 += act.vec4Slots;
    } else {
      reservedCount++;
      reservedBytes += act.sizeBytes;
      reservedVec4 += act.vec4Slots;
    }
  }
  assert.equal(activeCount, 35);
  assert.equal(activeBytes, 7760);
  assert.equal(activeVec4, 485);
  assert.equal(reservedCount, 1);
  assert.equal(reservedBytes, 256);
  assert.equal(reservedVec4, 16);

  // Stage-disjoint slots 20..23 must never overlap in any single pass.
  for (const pass of RENDER_GRAPH_V3_PASSES) {
    for (const slot of STAGE_DISJOINT_UBO_SLOTS) {
      const matching = pass.ubos.filter((s) => s === slot);
      assert.ok(matching.length <= 1, `${pass.id} binds stage-disjoint slot ${slot} multiple times`);
    }
  }

  // 16 contiguous texture units (0..15)
  assert.equal(TEXTURE_UNITS_V3.length, 16);
  let texMask = 0;
  for (let u = 0; u < 16; u++) {
    const exp = EXPECTED_TEXTURE_UNITS[u];
    const act = TEXTURE_UNITS_V3[u];
    texMask |= (1 << u);
    assert.equal(act.unit, exp.unit);
    assert.equal(act.scope, exp.scope);
    assert.equal(act.canonicalResource, exp.canonicalResource);
    assert.equal(TEXTURE_UNIT_V3_BY_RESOURCE[exp.canonicalResource], u);
    assert.deepEqual(act.samplerTypes, exp.samplerTypes);
    assert.equal(act.notes, exp.notes);
    assert.equal(act.scope === 'global_bus', exp.isGlobalBus);
    assert.equal(
      act.samplerTypes.length === 1 && act.samplerTypes[0] === 'samplerCube',
      exp.isCubeOnly,
    );
    assert.equal(act.samplerTypes.includes('sampler2DShadow'), exp.allowsShadowSampler);
  }
  assert.equal(texMask, 0x0000FFFF);
});

test('manifest lock: all 3 VRAM presets (87 targets total), tier sums, MiBs, and reserved E5-54 notes', () => {
  const presetKeys = Object.keys(EXPECTED_VRAM_BUDGETS);
  assert.deepEqual(Object.keys(VRAM_BUDGETS_V3), presetKeys);
  assert.deepEqual(presetKeys, ['1080p', '1440p', '4k']);

  let totalTargets = 0;
  for (const preset of presetKeys) {
    const exp = EXPECTED_VRAM_BUDGETS[preset];
    const act = getVramBudgetV3(preset);
    assert.equal(act, VRAM_BUDGETS_V3[preset]);
    assert.equal(act, getVramBudgetV3(preset.toUpperCase()));

    assert.equal(act.width, exp.width, `${preset} width`);
    assert.equal(act.height, exp.height, `${preset} height`);
    assert.equal(act.coreHdrBytes, exp.coreHdrBytes, `${preset} coreHdrBytes`);
    assert.equal(act.coreHdrMib, exp.coreHdrMib, `${preset} coreHdrMib`);
    assert.equal(act.csm4kDeltaMib, exp.csm4kDeltaMib, `${preset} csm4kDeltaMib`);
    assert.equal(act.optionalV2NextgenBytes, exp.optionalV2NextgenBytes, `${preset} optionalV2NextgenBytes`);
    assert.equal(act.optionalV2NextgenMib, exp.optionalV2NextgenMib, `${preset} optionalV2NextgenMib`);
    assert.equal(act.optionalV3RtBytes, exp.optionalV3RtBytes, `${preset} optionalV3RtBytes`);
    assert.equal(act.optionalV3RtMib, exp.optionalV3RtMib, `${preset} optionalV3RtMib`);
    assert.equal(act.optionalV3AssetBytes, exp.optionalV3AssetBytes, `${preset} optionalV3AssetBytes`);
    assert.equal(act.optionalV3AssetMib, exp.optionalV3AssetMib, `${preset} optionalV3AssetMib`);
    assert.equal(act.totalV3RtBytes, exp.totalV3RtBytes, `${preset} totalV3RtBytes`);
    assert.equal(act.totalV3RtMib, exp.totalV3RtMib, `${preset} totalV3RtMib`);
    assert.equal(act.totalFullV3Bytes, exp.totalFullV3Bytes, `${preset} totalFullV3Bytes`);
    assert.equal(act.totalFullV3Mib, exp.totalFullV3Mib, `${preset} totalFullV3Mib`);

    assert.equal(act.coreHdrMib, mib2(act.coreHdrBytes), `${preset} coreHdrMib calc`);
    assert.equal(act.optionalV2NextgenMib, mib2(act.optionalV2NextgenBytes), `${preset} optV2Mib calc`);
    assert.equal(act.optionalV3RtMib, mib2(act.optionalV3RtBytes), `${preset} optV3RtMib calc`);
    assert.equal(act.optionalV3AssetMib, mib2(act.optionalV3AssetBytes), `${preset} optV3AssetMib calc`);
    assert.equal(act.totalV3RtMib, mib2(act.totalV3RtBytes), `${preset} totalV3RtMib calc`);
    assert.equal(act.totalFullV3Mib, mib2(act.totalFullV3Bytes), `${preset} totalFullV3Mib calc`);

    assert.equal(act.targets.length, exp.targets.length, `${preset} target count`);
    assert.equal(act.targets.length, 29, `${preset} must have 29 targets`);

    const tierSums = { core: 0, optional: 0, optional_v3: 0, optional_v3_asset: 0 };
    const seenNames = new Set();
    for (let i = 0; i < exp.targets.length; i++) {
      const te = exp.targets[i];
      const ta = act.targets[i];
      assert.ok(!seenNames.has(ta.name), `${preset} duplicate target ${ta.name}`);
      seenNames.add(ta.name);
      assert.deepEqual(ta, te, `${preset} target[${i}] (${te.name})`);
      assert.ok(Object.prototype.hasOwnProperty.call(tierSums, ta.tier), `${preset} unknown tier ${ta.tier}`);
      tierSums[ta.tier] += ta.bytes;
      totalTargets++;
    }

    assert.equal(tierSums.core, act.coreHdrBytes);
    assert.equal(tierSums.optional, act.optionalV2NextgenBytes);
    assert.equal(tierSums.optional_v3, act.optionalV3RtBytes);
    assert.equal(tierSums.optional_v3_asset, act.optionalV3AssetBytes);
    assert.equal(tierSums.core + tierSums.optional + tierSums.optional_v3, act.totalV3RtBytes);
    assert.equal(act.totalV3RtBytes + tierSums.optional_v3_asset, act.totalFullV3Bytes);
  }
  assert.equal(totalTargets, 87);
  assert.deepEqual(VRAM_RESERVED_E5_54_V3, EXPECTED_VRAM_RESERVED_E5_54);
});
