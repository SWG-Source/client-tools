// Zero-dependency, browser-safe WebGL2 render-graph slot registry and validator.
// Intended to live at public/native/render-graph-slots.mjs and be served at /native/native-render-graph-slots.mjs.
// Source of truth: wave5/engine_41_shader_registry_v2/render_graph_v2.json (schema 2.0.0, worker E5-41).
// Safe to import in browsers and Node tests without DOM, WebGL, or Node built-in APIs.

export const RENDER_GRAPH_SCHEMA_VERSION = '2.0.0';
export const MAX_TEXTURE_UNITS = 16;
export const MAX_UBO_BINDINGS = 24;
export const RESERVED_UBO_RANGE = Object.freeze([0, 18]);
export const FREE_UBO_SLOTS = Object.freeze([19, 20, 21, 22, 23]);

export const HARDWARE_LIMITS = Object.freeze({
  maxTextureImageUnitsGuaranteed: MAX_TEXTURE_UNITS,
  textureUnitRange: Object.freeze([0, 15]),
  maxUboBindingsWebgl2Min: MAX_UBO_BINDINGS,
  uboBindingRangeUsed: RESERVED_UBO_RANGE,
  uboBindingSlotsFree: FREE_UBO_SLOTS,
  es3LayoutBindingQualifiersAllowed: false,
});

function freezeEntry(entry) {
  return Object.freeze(entry);
}

/**
 * Verified WebGL2 texture-image unit map (units 0..15) from E5-41 render_graph_v2.json.
 * Units 0..7 are pass-local D3D9 s0..s7 parity slots (2..4 time-multiplexed across disjoint stages).
 * Units 8..15 are global render-graph bus slots; unit 10 is dedicated samplerCube.
 */
export const TEXTURE_UNITS = Object.freeze([
  freezeEntry({ unit: 0, scope: 'pass_local', canonicalResource: 'mat_slot_0', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 1, scope: 'pass_local', canonicalResource: 'mat_slot_1', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 2, scope: 'pass_local', canonicalResource: 'mat_slot_2_or_ae_ev', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 3, scope: 'pass_local', canonicalResource: 'mat_slot_3_or_godray_mask', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 4, scope: 'pass_local', canonicalResource: 'mat_slot_4_or_planar_mirror', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 5, scope: 'pass_local', canonicalResource: 'mat_slot_5', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 6, scope: 'pass_local', canonicalResource: 'mat_slot_6', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 7, scope: 'pass_local', canonicalResource: 'mat_slot_7', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 8, scope: 'global_bus', canonicalResource: 'scene_color', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 9, scope: 'global_bus', canonicalResource: 'scene_depth_or_hiz', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 10, scope: 'global_bus', canonicalResource: 'env_cube', samplerTypes: Object.freeze(['samplerCube']) }),
  freezeEntry({ unit: 11, scope: 'global_bus', canonicalResource: 'csm_atlas', samplerTypes: Object.freeze(['sampler2D', 'sampler2DShadow']) }),
  freezeEntry({ unit: 12, scope: 'global_bus', canonicalResource: 'csm_cloud_mask', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 13, scope: 'global_bus', canonicalResource: 'gtao_scene_normal', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 14, scope: 'global_bus', canonicalResource: 'gtao_ao_buffer', samplerTypes: Object.freeze(['sampler2D']) }),
  freezeEntry({ unit: 15, scope: 'global_bus', canonicalResource: 'hdr_bloom_buffer', samplerTypes: Object.freeze(['sampler2D']) }),
]);

export const TEXTURE_UNIT_BY_RESOURCE = Object.freeze(
  Object.fromEntries(TEXTURE_UNITS.map((slot) => [slot.canonicalResource, slot.unit]))
);

/**
 * Verified WebGL2 std140 UBO binding map (bindings 0..18) from E5-41 render_graph_v2.json.
 * Bindings 19..23 remain free within the guaranteed WebGL2 minimum of 24 uniform buffer bindings.
 */
export const UBO_BINDINGS = Object.freeze([
  freezeEntry({ binding: 0, blockName: 'CsmParams', ownerModule: 'engine_14_csm_webgl2', sizeBytes: 512, vec4Slots: 32, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 1, blockName: 'TerrainBlendParams', ownerModule: 'engine_09_terrain_blend_glsl', sizeBytes: 144, vec4Slots: 9, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 2, blockName: 'MaterialHdParams', ownerModule: 'engine_10_material_psh_glsl', sizeBytes: 128, vec4Slots: 8, declarationStatus: 'reserved_std140_library_host' }),
  freezeEntry({ binding: 3, blockName: 'RiverParams', ownerModule: 'engine_08_river_webgl2', sizeBytes: 960, vec4Slots: 60, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 4, blockName: 'GtaoRawParams', ownerModule: 'engine_17_gtao_webgl2', sizeBytes: 336, vec4Slots: 21, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 5, blockName: 'GtaoPostParams', ownerModule: 'engine_17_gtao_webgl2', sizeBytes: 80, vec4Slots: 5, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 6, blockName: 'PostHdrBloomAeParams', ownerModule: 'engine_15_hdr_cas_webgl2', sizeBytes: 128, vec4Slots: 8, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 7, blockName: 'PostTonemapCasParams', ownerModule: 'engine_15_hdr_cas_webgl2', sizeBytes: 112, vec4Slots: 7, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 8, blockName: 'LightBlock', ownerModule: 'engine_22_lights_bloom_webgl2', sizeBytes: 544, vec4Slots: 34, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 9, blockName: 'WeatherBlock', ownerModule: 'engine_24_weather_wetness_webgl2', sizeBytes: 160, vec4Slots: 10, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 10, blockName: 'AtmosphereSkyBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', sizeBytes: 240, vec4Slots: 15, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 11, blockName: 'AtmosphereFogBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', sizeBytes: 208, vec4Slots: 13, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 12, blockName: 'AtmosphereGodRayBlock', ownerModule: 'engine_20_atmosphere_sky_webgl2', sizeBytes: 96, vec4Slots: 6, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 13, blockName: 'ReflectionProbeBlock', ownerModule: 'engine_19_reflections_webgl2', sizeBytes: 64, vec4Slots: 4, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 14, blockName: 'ReflectionSsrBlock', ownerModule: 'engine_19_reflections_webgl2', sizeBytes: 64, vec4Slots: 4, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 15, blockName: 'ReflectionPlanarBlock', ownerModule: 'engine_19_reflections_webgl2', sizeBytes: 160, vec4Slots: 10, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 16, blockName: 'ReflectionCameraBlock', ownerModule: 'engine_19_reflections_webgl2', sizeBytes: 208, vec4Slots: 13, declarationStatus: 'declared_std140_in_glsl' }),
  freezeEntry({ binding: 17, blockName: 'WaterGerstnerParams', ownerModule: 'engine_28_water_gerstner_webgl2', sizeBytes: 576, vec4Slots: 36, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
  freezeEntry({ binding: 18, blockName: 'BloomKawaseParams', ownerModule: 'engine_22_lights_bloom_webgl2', sizeBytes: 64, vec4Slots: 4, declarationStatus: 'recommended_std140_for_loose_uniforms' }),
]);

export const UBO_BINDING_BY_NAME = Object.freeze(
  Object.fromEntries(UBO_BINDINGS.map((slot) => [slot.blockName, slot.binding]))
);

/**
 * Verified 16-pass render-graph DAG (P01..P16) from E5-41 render_graph_v2.json.
 */
export const RENDER_GRAPH_PASSES = Object.freeze([
  freezeEntry({ id: 'P01_CSM_ShadowAtlas', order: 1, optional: false, dependsOn: Object.freeze([]), inputs: Object.freeze({}), outputs: Object.freeze(['csm_atlas']), ubos: Object.freeze([0]) }),
  freezeEntry({ id: 'P02_PlanarMirror_Prepass', order: 2, optional: true, dependsOn: Object.freeze([]), inputs: Object.freeze({ 0: 'mat_slot_0', 1: 'mat_slot_1' }), outputs: Object.freeze(['ms_planarWaterTexture']), ubos: Object.freeze([15, 16]) }),
  freezeEntry({ id: 'P03_PobProbe_Amortized', order: 3, optional: true, dependsOn: Object.freeze([]), inputs: Object.freeze({ 0: 'mat_slot_0' }), outputs: Object.freeze(['pob_cell_cubemaps']), ubos: Object.freeze([13, 16]) }),
  freezeEntry({ id: 'P04_Sky_Atmosphere', order: 4, optional: false, dependsOn: Object.freeze([]), inputs: Object.freeze({ 0: 'mat_slot_0' }), outputs: Object.freeze(['scene_hdr_a']), ubos: Object.freeze([10]) }),
  freezeEntry({ id: 'P05_Opaque_World', order: 5, optional: false, dependsOn: Object.freeze(['P01_CSM_ShadowAtlas', 'P04_Sky_Atmosphere']), inputs: Object.freeze({ 0: 'mat_slot_0', 1: 'mat_slot_1', 2: 'mat_slot_2_or_ae_ev', 3: 'mat_slot_3_or_godray_mask', 4: 'mat_slot_4_or_planar_mirror', 5: 'mat_slot_5', 6: 'mat_slot_6', 7: 'mat_slot_7', 11: 'csm_atlas', 12: 'csm_cloud_mask' }), outputs: Object.freeze(['scene_hdr_a', 'gtao_scene_normal', 'primary_depth_stencil']), ubos: Object.freeze([0, 1, 2, 8, 9]) }),
  freezeEntry({ id: 'P06_Opacity_Alpha', order: 6, optional: false, dependsOn: Object.freeze(['P05_Opaque_World']), inputs: Object.freeze({ 0: 'mat_slot_0', 1: 'mat_slot_1', 4: 'mat_slot_4_or_planar_mirror' }), outputs: Object.freeze(['scene_hdr_a', 'primary_depth_stencil']), ubos: Object.freeze([2, 8, 9]) }),
  freezeEntry({ id: 'P07_SceneSnapshot_Blit', order: 7, optional: false, dependsOn: Object.freeze(['P06_Opacity_Alpha']), inputs: Object.freeze({}), outputs: Object.freeze(['scene_color_copy', 'scene_depth_snapshot']), ubos: Object.freeze([]) }),
  freezeEntry({ id: 'P08_HiZ_Pyramid', order: 8, optional: true, dependsOn: Object.freeze(['P07_SceneSnapshot_Blit']), inputs: Object.freeze({ 9: 'scene_depth_or_hiz' }), outputs: Object.freeze(['ms_hiZTexture']), ubos: Object.freeze([14]) }),
  freezeEntry({ id: 'P09_Water_River_Gerstner', order: 9, optional: false, dependsOn: Object.freeze(['P02_PlanarMirror_Prepass', 'P03_PobProbe_Amortized', 'P07_SceneSnapshot_Blit']), inputs: Object.freeze({ 0: 'mat_slot_0', 1: 'mat_slot_1', 4: 'mat_slot_4_or_planar_mirror', 8: 'scene_color', 9: 'scene_depth_or_hiz', 10: 'env_cube' }), outputs: Object.freeze(['scene_hdr_a']), ubos: Object.freeze([3, 15, 17]) }),
  freezeEntry({ id: 'P10_CSM_Composite', order: 10, optional: false, dependsOn: Object.freeze(['P01_CSM_ShadowAtlas', 'P07_SceneSnapshot_Blit', 'P09_Water_River_Gerstner']), inputs: Object.freeze({ 9: 'scene_depth_or_hiz', 11: 'csm_atlas', 12: 'csm_cloud_mask' }), outputs: Object.freeze(['scene_hdr_a']), ubos: Object.freeze([0]) }),
  freezeEntry({ id: 'P11_GTAO', order: 11, optional: false, dependsOn: Object.freeze(['P07_SceneSnapshot_Blit', 'P10_CSM_Composite']), inputs: Object.freeze({ 9: 'scene_depth_or_hiz', 13: 'gtao_scene_normal', 14: 'gtao_ao_buffer' }), outputs: Object.freeze(['gtao_ao_chain', 'scene_hdr_a']), ubos: Object.freeze([4, 5]) }),
  freezeEntry({ id: 'P12_SSR_Resolve', order: 12, optional: true, dependsOn: Object.freeze(['P03_PobProbe_Amortized', 'P07_SceneSnapshot_Blit', 'P08_HiZ_Pyramid', 'P11_GTAO']), inputs: Object.freeze({ 4: 'mat_slot_4_or_planar_mirror', 8: 'scene_color', 9: 'scene_depth_or_hiz', 10: 'env_cube' }), outputs: Object.freeze(['ms_ssrTexture', 'scene_hdr_a']), ubos: Object.freeze([13, 14, 15, 16]) }),
  freezeEntry({ id: 'P13_AerialFog_VolFog', order: 13, optional: false, dependsOn: Object.freeze(['P07_SceneSnapshot_Blit', 'P11_GTAO', 'P12_SSR_Resolve']), inputs: Object.freeze({ 8: 'scene_color', 9: 'scene_depth_or_hiz' }), outputs: Object.freeze(['ms_volFogTexture', 'scene_hdr_b']), ubos: Object.freeze([11]) }),
  freezeEntry({ id: 'P14_GodRays', order: 14, optional: true, dependsOn: Object.freeze(['P07_SceneSnapshot_Blit', 'P13_AerialFog_VolFog']), inputs: Object.freeze({ 3: 'mat_slot_3_or_godray_mask', 8: 'scene_color', 9: 'scene_depth_or_hiz' }), outputs: Object.freeze(['ms_godRaysTexture', 'scene_hdr_b']), ubos: Object.freeze([12]) }),
  freezeEntry({ id: 'P15_Bloom_DualKawase_AE', order: 15, optional: false, dependsOn: Object.freeze(['P13_AerialFog_VolFog', 'P14_GodRays']), inputs: Object.freeze({ 2: 'mat_slot_2_or_ae_ev', 8: 'scene_color', 15: 'hdr_bloom_buffer' }), outputs: Object.freeze(['bloom_down_5mip', 'bloom_up_4mip', 'ae_ev_pingpong']), ubos: Object.freeze([6, 18]) }),
  freezeEntry({ id: 'P16_Tonemap_Grade_CAS', order: 16, optional: false, dependsOn: Object.freeze(['P15_Bloom_DualKawase_AE']), inputs: Object.freeze({ 2: 'mat_slot_2_or_ae_ev', 8: 'scene_color', 15: 'hdr_bloom_buffer' }), outputs: Object.freeze(['swapchain_backbuffer']), ubos: Object.freeze([7]) }),
]);

const UINT_KEY_RE = /^\d+$/;
const MAX_BINDING_SLOTS = 256;
const RESERVED_UBO_MAX = RESERVED_UBO_RANGE[1];
const EMPTY_SAMPLER_TYPES = Object.freeze([]);
const SAMPLER_2D = TEXTURE_UNITS[0].samplerTypes;
const SAMPLER_CUBE = TEXTURE_UNITS[10].samplerTypes;
const SAMPLER_2D_OR_SHADOW = TEXTURE_UNITS[11].samplerTypes;
const SAMPLER_2D_SHADOW = Object.freeze(['sampler2DShadow']);

function normalizeZero(value) {
  return value === 0 ? 0 : value;
}

function ownProp(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeStr(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') {
    try {
      return value.toString();
    } catch {
      return '[symbol]';
    }
  }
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

function parseSamplerTypes(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return EMPTY_SAMPLER_TYPES;
  if (raw === 'sampler2D') return SAMPLER_2D;
  if (raw === 'samplerCube') return SAMPLER_CUBE;
  if (raw === 'sampler2DShadow') return SAMPLER_2D_SHADOW;
  if (raw === 'sampler2D|sampler2DShadow') return SAMPLER_2D_OR_SHADOW;
  const pipe = raw.indexOf('|');
  if (pipe === -1) {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? [trimmed] : EMPTY_SAMPLER_TYPES;
  }
  const parts = [];
  let start = 0;
  let idx = pipe;
  while (idx !== -1) {
    const part = raw.slice(start, idx).trim();
    if (part.length > 0) parts.push(part);
    start = idx + 1;
    idx = raw.indexOf('|', start);
  }
  const tail = raw.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function sameTypeSet(a, b) {
  const len = a.length;
  if (len !== b.length) return false;
  if (a === b) return true;
  if (len === 1) return a[0] === b[0];
  for (let i = 0; i < len; i++) {
    if (b.indexOf(a[i]) === -1) return false;
  }
  for (let i = 0; i < len; i++) {
    if (a.indexOf(b[i]) === -1) return false;
  }
  return true;
}

function checkTextureBinding(rawUnit, source, name, resource, rawSamplerType, seenUnits, errors, warnings) {
  const unit = normalizeZero(rawUnit);
  if (!Number.isInteger(unit) || unit < 0 || unit >= MAX_TEXTURE_UNITS) {
    errors.push({
      code: 'texture-unit-out-of-range',
      unit,
      source,
      name,
      message: `Texture unit ${safeStr(unit)} is outside WebGL2 guaranteed range [0, ${MAX_TEXTURE_UNITS - 1}]`,
    });
    return;
  }

  const slot = TEXTURE_UNITS[unit];
  const samplerTypes = parseSamplerTypes(rawSamplerType);

  if (samplerTypes !== null) {
    const stLen = samplerTypes.length;
    if (stLen === 0) {
      errors.push({
        code: 'sampler-type-conflict',
        unit,
        samplerType: rawSamplerType,
        allowedTypes: slot.samplerTypes,
        source,
        name,
        message: `Texture unit ${unit} (${slot.canonicalResource}) received invalid sampler type ${safeStr(rawSamplerType)}`,
      });
    } else if (samplerTypes !== slot.samplerTypes) {
      const allowed = slot.samplerTypes;
      let invalid = null;
      for (let i = 0; i < stLen; i++) {
        const t = samplerTypes[i];
        if (allowed.indexOf(t) === -1) {
          if (invalid === null) invalid = [t];
          else invalid.push(t);
        }
      }
      if (invalid !== null) {
        errors.push({
          code: 'sampler-type-conflict',
          unit,
          samplerType: rawSamplerType,
          invalidTypes: invalid,
          allowedTypes: allowed,
          source,
          name,
          message: `Texture unit ${unit} (${slot.canonicalResource}) expects ${allowed.join('|')}, got ${rawSamplerType}`,
        });
      }
    }
  }

  if (resource !== null && resource !== undefined && resource !== slot.canonicalResource) {
    warnings.push({
      code: 'resource-alias',
      unit,
      resource,
      canonicalResource: slot.canonicalResource,
      source,
      name,
      message: `Texture unit ${unit} binds "${resource}" (canonical resource is "${slot.canonicalResource}")`,
    });
  }

  const prev = seenUnits[unit];
  if (prev !== null) {
    errors.push({
      code: 'texture-unit-collision',
      unit,
      source,
      name,
      conflictsWith: { source: prev.source, name: prev.name, resource: prev.resource },
      message: `Texture unit ${unit} (${slot.canonicalResource}) is bound more than once in the same pass`,
    });
    if (
      prev.samplerTypes &&
      samplerTypes &&
      prev.samplerTypes.length > 0 &&
      samplerTypes.length > 0 &&
      !sameTypeSet(prev.samplerTypes, samplerTypes)
    ) {
      errors.push({
        code: 'sampler-type-conflict',
        unit,
        samplerType: samplerTypes.join('|'),
        previousSamplerType: prev.samplerTypes.join('|'),
        source,
        name,
        message: `Texture unit ${unit} has conflicting sampler types within the same pass (${prev.samplerTypes.join('|')} vs ${samplerTypes.join('|')})`,
      });
    }
    return;
  }

  seenUnits[unit] = { source, name, resource: resource ?? null, samplerTypes };
}

/**
 * Validate a single render pass's texture-unit and UBO bindings against the
 * E5-41 WebGL2 render-graph contract.
 *
 * Accepts DAG-style `{ inputs: { "0": "mat_slot_0" }, ubos: [0, 1] }` as well
 * as explicit `{ textures: [{ unit, samplerType, resource, name }], ubos: [{ binding, blockName }] }`
 * and module-style `{ samplers: [{ composite_unit, glsl_type, shared_resource, name }] }`.
 *
 * @param {object} passDef
 * @param {object} [options]
 * @param {boolean} [options.strictReservedUbos=false] Treat free slots 19..23 as errors instead of warnings.
 * @returns {{ ok: boolean, passId: string | null, errors: object[], warnings: object[] }}
 */
export function validatePassBindings(passDef, options = {}) {
  const strictReservedUbos = isPlainObject(options) && Object.hasOwn(options, 'strictReservedUbos')
    ? Boolean(options.strictReservedUbos)
    : false;
  const errors = [];
  const warnings = [];

  if (!isPlainObject(passDef)) {
    return {
      ok: false,
      passId: null,
      errors: [{ code: 'invalid-pass', message: 'passDef must be a non-null plain object' }],
      warnings,
    };
  }

  const rawId = ownProp(passDef, 'id');
  let passId;
  if (typeof rawId === 'string') {
    passId = rawId;
  } else {
    const rawName = ownProp(passDef, 'name');
    passId = typeof rawName === 'string' ? rawName : null;
  }

  /** @type {Array<{ source: string, name: string | null, resource: string | null, samplerTypes: readonly string[] | null } | null> | null} */
  let seenUnits = null;

  const passInputs = ownProp(passDef, 'inputs');
  if (passInputs !== undefined) {
    if (!isPlainObject(passInputs)) {
      errors.push({ code: 'invalid-field', field: 'inputs', message: 'passDef.inputs must be a plain object' });
    } else {
      const keys = Object.keys(passInputs);
      if (keys.length > 0 && seenUnits === null) {
        seenUnits = [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null];
      }
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const value = passInputs[key];
        if (!UINT_KEY_RE.test(key)) {
          errors.push({
            code: 'texture-unit-out-of-range',
            unit: key,
            source: 'inputs',
            message: `Texture unit key "${key}" is not a non-negative integer in [0, ${MAX_TEXTURE_UNITS - 1}]`,
          });
          continue;
        }
        const unit = Number(key);
        if (isPlainObject(value)) {
          const vName = ownProp(value, 'name');
          const vRes = ownProp(value, 'resource');
          const vSampler = ownProp(value, 'samplerType');
          checkTextureBinding(
            unit,
            'inputs',
            typeof vName === 'string' ? vName : null,
            typeof vRes === 'string' ? vRes : null,
            vSampler ?? ownProp(value, 'glsl_type'),
            seenUnits,
            errors,
            warnings,
          );
        } else {
          checkTextureBinding(
            unit,
            'inputs',
            null,
            typeof value === 'string' ? value : null,
            undefined,
            seenUnits,
            errors,
            warnings,
          );
        }
      }
    }
  }

  const passTextures = ownProp(passDef, 'textures');
  if (passTextures !== undefined) {
    if (!Array.isArray(passTextures)) {
      errors.push({ code: 'invalid-field', field: 'textures', message: 'passDef.textures must be an array' });
    } else {
      const len = passTextures.length;
      const limit = Number.isFinite(len) && len > 0 ? Math.min(len, MAX_BINDING_SLOTS) : 0;
      if (limit > 0 && seenUnits === null) {
        seenUnits = [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null];
      }
      for (let i = 0; i < limit; i++) {
        const entry = Object.hasOwn(passTextures, i) ? passTextures[i] : undefined;
        const source = `textures[${i}]`;
        if (!isPlainObject(entry)) {
          errors.push({
            code: 'texture-unit-out-of-range',
            unit: normalizeZero(entry),
            source,
            message: `textures[${i}] must be an object with a numeric unit`,
          });
          continue;
        }
        const eName = ownProp(entry, 'name');
        const eRes = ownProp(entry, 'resource');
        const eSampler = ownProp(entry, 'samplerType');
        checkTextureBinding(
          ownProp(entry, 'unit'),
          source,
          typeof eName === 'string' ? eName : null,
          typeof eRes === 'string' ? eRes : null,
          eSampler ?? ownProp(entry, 'glsl_type'),
          seenUnits,
          errors,
          warnings,
        );
      }
      if (len > MAX_BINDING_SLOTS) {
        errors.push({
          code: 'binding-list-truncated',
          field: 'textures',
          length: len,
          maxSlots: MAX_BINDING_SLOTS,
          message: `passDef.textures length ${len} exceeds max binding cap ${MAX_BINDING_SLOTS}; truncated`,
        });
      }
    }
  }

  const passSamplers = ownProp(passDef, 'samplers');
  if (passSamplers !== undefined) {
    if (!Array.isArray(passSamplers)) {
      errors.push({ code: 'invalid-field', field: 'samplers', message: 'passDef.samplers must be an array' });
    } else {
      const len = passSamplers.length;
      const limit = Number.isFinite(len) && len > 0 ? Math.min(len, MAX_BINDING_SLOTS) : 0;
      if (limit > 0 && seenUnits === null) {
        seenUnits = [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null];
      }
      for (let i = 0; i < limit; i++) {
        const entry = Object.hasOwn(passSamplers, i) ? passSamplers[i] : undefined;
        const source = `samplers[${i}]`;
        if (!isPlainObject(entry)) {
          errors.push({
            code: 'texture-unit-out-of-range',
            unit: normalizeZero(entry),
            source,
            message: `samplers[${i}] must be an object with a numeric unit or composite_unit`,
          });
          continue;
        }
        const eUnit = ownProp(entry, 'unit');
        const unit = eUnit !== undefined ? eUnit : ownProp(entry, 'composite_unit');
        const eName = ownProp(entry, 'name');
        const eRes = ownProp(entry, 'resource');
        let resource;
        if (typeof eRes === 'string') {
          resource = eRes;
        } else {
          const eSharedRes = ownProp(entry, 'shared_resource');
          resource = typeof eSharedRes === 'string' ? eSharedRes : null;
        }
        const eSampler = ownProp(entry, 'samplerType');
        checkTextureBinding(
          unit,
          source,
          typeof eName === 'string' ? eName : null,
          resource,
          eSampler ?? ownProp(entry, 'glsl_type'),
          seenUnits,
          errors,
          warnings,
        );
      }
      if (len > MAX_BINDING_SLOTS) {
        errors.push({
          code: 'binding-list-truncated',
          field: 'samplers',
          length: len,
          maxSlots: MAX_BINDING_SLOTS,
          message: `passDef.samplers length ${len} exceeds max binding cap ${MAX_BINDING_SLOTS}; truncated`,
        });
      }
    }
  }

  const passUbos = ownProp(passDef, 'ubos');
  if (passUbos !== undefined) {
    if (!Array.isArray(passUbos)) {
      errors.push({ code: 'invalid-field', field: 'ubos', message: 'passDef.ubos must be an array' });
    } else {
      const len = passUbos.length;
      const limit = Number.isFinite(len) && len > 0 ? Math.min(len, MAX_BINDING_SLOTS) : 0;
      const seenUbos = limit > 1
        ? [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null]
        : null;
      for (let i = 0; i < limit; i++) {
        const entry = Object.hasOwn(passUbos, i) ? passUbos[i] : undefined;
        let binding;
        let blockName = null;
        if (typeof entry === 'number') {
          binding = entry === 0 ? 0 : entry;
        } else if (isPlainObject(entry)) {
          binding = normalizeZero(ownProp(entry, 'binding'));
          const eBlockName = ownProp(entry, 'blockName');
          if (typeof eBlockName === 'string') {
            blockName = eBlockName;
          } else {
            const eBlockSnake = ownProp(entry, 'block_name');
            if (typeof eBlockSnake === 'string') blockName = eBlockSnake;
          }
        } else {
          binding = entry;
        }

        if (!Number.isInteger(binding) || binding < 0 || binding >= MAX_UBO_BINDINGS) {
          errors.push({
            code: 'ubo-binding-out-of-range',
            binding,
            blockName,
            source: `ubos[${i}]`,
            message: `UBO binding ${safeStr(binding)} is outside WebGL2 guaranteed range [0, ${MAX_UBO_BINDINGS - 1}]`,
          });
          continue;
        }

        if (seenUbos !== null) {
          const prevUbo = seenUbos[binding];
          if (prevUbo !== null) {
            errors.push({
              code: 'ubo-binding-collision',
              binding,
              blockName,
              source: `ubos[${i}]`,
              conflictsWith: prevUbo,
              message: `UBO binding ${binding} is bound more than once in the same pass`,
            });
            continue;
          }
          seenUbos[binding] = { source: `ubos[${i}]`, blockName };
        }

        if (binding > RESERVED_UBO_MAX) {
          const issue = {
            code: 'ubo-binding-unregistered',
            binding,
            blockName,
            source: `ubos[${i}]`,
            message: `UBO binding ${binding} is in free range [${RESERVED_UBO_MAX + 1}, ${MAX_UBO_BINDINGS - 1}] and not registered in E5-41 v2`,
          };
          if (strictReservedUbos) {
            errors.push(issue);
          } else {
            warnings.push(issue);
          }
        } else if (blockName !== null && UBO_BINDINGS[binding].blockName !== blockName) {
          errors.push({
            code: 'ubo-block-mismatch',
            binding,
            blockName,
            expectedBlockName: UBO_BINDINGS[binding].blockName,
            source: `ubos[${i}]`,
            message: `UBO binding ${binding} is reserved for ${UBO_BINDINGS[binding].blockName}, got ${blockName}`,
          });
        }
      }
      if (len > MAX_BINDING_SLOTS) {
        errors.push({
          code: 'binding-list-truncated',
          field: 'ubos',
          length: len,
          maxSlots: MAX_BINDING_SLOTS,
          message: `passDef.ubos length ${len} exceeds max binding cap ${MAX_BINDING_SLOTS}; truncated`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    passId,
    errors,
    warnings,
  };
}
