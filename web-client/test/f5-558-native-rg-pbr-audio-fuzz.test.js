import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PRESET_GAIN,
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';


import {
  FREE_UBO_SLOTS,
  HARDWARE_LIMITS,
  RENDER_GRAPH_PASSES,
  TEXTURE_UNITS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDINGS,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';

import {
  HARDWARE_LIMITS_V3,
  RENDER_GRAPH_V3,
  RENDER_GRAPH_V3_PASSES,
  RENDER_GRAPH_V3_PASS_BY_ID,
  TEXTURE_UNITS_V3,
  TEXTURE_UNIT_V3_BY_RESOURCE,
  UBO_BINDINGS_V3,
  UBO_BINDINGS_V3_BY_SLOT,
  UBO_BINDING_V3_BY_NAME,
  VRAM_BUDGETS_V3,
  getVramBudgetV3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';

import {
  HARDWARE_LIMITS_V4,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  TEXTURE_UNITS_V4,
  TEXTURE_UNIT_V4_BY_RESOURCE,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  UBO_BINDING_V4_BY_NAME,
  VRAM_BUDGETS_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function withPollutedPrototype(entries, fn) {
  const keys = Object.keys(entries);
  const previous = new Map();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      value: entries[key],
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
  try {
    return fn();
  } finally {
    for (const key of keys) {
      const desc = previous.get(key);
      if (desc) {
        Object.defineProperty(Object.prototype, key, desc);
      } else {
        delete Object.prototype[key];
      }
    }
  }
}

function assertDeepFrozen(value, label, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true, `${label} must remain frozen`);
  for (const key of Object.keys(value)) {
    assertDeepFrozen(value[key], `${label}.${key}`, seen);
  }
}

test('Object.prototype pollution cannot poison audio-zones.mjs', () => {
  const poison = {
    lateReverbGain: 9.0,
    reflectionsGain: 8.0,
    gainHF: 0.001,
    decayTime: 19.0,
    density: 0.1,
    diffusion: 0.2,
    airAbsorptionGainHF: 0.892,
    roomRolloffFactor: 9.0,
    impact_gain: 5.0,
    pitch_jitter: 0.9,
    lowpass_hz: 1234,
    swg_sample_wav_count: 7,
    acoustic_class: 'proto_class',
    swg_sample_token: 'proto_tok',
    steam_audio_material: 'proto_mat',
    fallback_surface: 'proto_fallback',
    match_priority: ['proto_cls'],
    surface_classes: { proto_cls: { texture_prefixes: ['wood'] } },
    interior_iff_surface_aliases: { wood: 'proto_alias' },
    prefix_lookup: { wood_: 'proto_pfx' },
    exclude_substrings: ['wood'],
    texture_prefixes: ['wood'],
    token_patterns: ['wood'],
    acoustic_material: { impact_gain: 99.0 },
  };

  withPollutedPrototype(poison, () => {
    const mapped = mapEfxToWebAudio({});
    assert.equal(mapped.earlyGain, 0);
    assert.equal(mapped.wetGain, 0);
    assert.equal(mapped.dryGain, 1);
    assert.equal(mapped.decayTime, 1.0);
    assert.equal(mapped.density, 1.0);
    assert.equal(mapped.diffusion, 1.0);
    assert.equal(mapped.lowpassHz, 20000);
    assert.equal(mapped.airAbsorptionGainHF, 0.994);
    assert.equal(mapped.roomRolloffFactor, 0.0);

    const resolver = createFootstepResolver({
      surface_classes: {
        stone: { acoustic_material: {} },
      },
    });
    assert.deepEqual(resolver.resolveTexture('wood_floor.dds'), {
      surface: 'stone',
      matchedBy: 'fallback',
    });
    assert.deepEqual(resolver.resolveInteriorAlias('wood'), {
      surface: 'stone',
      matchedBy: 'alias-fallback',
    });

    const step = resolver.sampleFootstep('stone', () => 0.5, 1.0);
    assert.equal(step.surface, undefined);
    assert.equal(step.sampleToken, undefined);
    assert.equal(step.steamAudioMaterial, undefined);
    assert.equal(step.variantIndex, 1);
    assert.equal(step.pitch, 1.0);
    assert.equal(step.rawVolume, 1.0);
    assert.equal(step.volume, FOOTSTEP_BUS_HEADROOM);
    assert.equal(step.lowpassHz, 20000.0);

    const missingResolver = createFootstepResolver({ surface_classes: { empty: {} } });
    assert.throws(() => missingResolver.sampleFootstep('empty'), /Unknown footstep surface class/);
  });
});

test('Object.prototype pollution cannot poison render-graph-slots, v3, or v4 options/validators', () => {
  const poison = {
    strictReservedUbos: true,
    checkOrder: false,
    validateVram: false,
    es3LayoutBindingQualifiersAllowed: true,
    coreHdrBytes: 999,
    dependsOn: ['NONEXISTENT_PROTO_DEP'],
    order: 9999,
    inputs: { 0: 'proto_poison' },
    ubos: [99],
    uboBlocks: ['PoisonBlock'],
    textures: [{ unit: 99 }],
    samplers: [{ unit: 99 }],
    reservedUbos: [99],
    hardwareLimits: { maxTextureImageUnitsGuaranteed: 1, maxUboBindingsWebgl2Min: 1 },
    textureUnits: [],
    uboBindings: [],
    passes: [],
    vramBudgets: {},
    unit: 99,
    binding: 99,
    bytes: -5,
    tier: 'core',
    resource: 'proto_res',
    samplerType: 'samplerCube',
    glsl_type: 'samplerCube',
    blockName: 'PoisonBlock',
    block_name: 'PoisonBlock',
    composite_unit: 99,
    shared_resource: 'proto_res',
  };

  // Verify render-graph-slots ignores inherited strictReservedUbos option
  // (including null-prototype options) separately from v3/v4 full-graph pollution immunity.
  withPollutedPrototype({ strictReservedUbos: true }, () => {
    const sRes = validatePassBindings({ ubos: [19] });
    assert.equal(sRes.ok, true);
    assert.ok(sRes.warnings.some((w) => w.code === 'ubo-binding-unregistered' && w.binding === 19));
    const sResBadOpt = validatePassBindings({ ubos: [19] }, 'invalid-options');
    assert.equal(sResBadOpt.ok, true);

    // Explicit own strictReservedUbos still works (including null-prototype options)
    const nullOpts = Object.create(null);
    nullOpts.strictReservedUbos = true;
    const sStrict = validatePassBindings({ ubos: [19] }, nullOpts);
    assert.equal(sStrict.ok, false);
    assert.ok(sStrict.errors.some((e) => e.code === 'ubo-binding-unregistered'));
  });

  withPollutedPrototype(poison, () => {
    // render-graph-v3 built-in and custom graphs stay clean under prototype pollution
    const r3BuiltIn = validateGraphV3();
    assert.equal(r3BuiltIn.ok, true);
    assert.equal(r3BuiltIn.errors.length, 0);

    const r3Custom = validateGraphV3({ passes: [{ id: 'A', order: 1 }] });
    assert.equal(r3Custom.ok, true);
    assert.equal(r3Custom.errors.length, 0);

    const r3Reserved = validateGraphV3([{ id: 'P', order: 1, ubos: [19] }]);
    assert.equal(r3Reserved.ok, true);
    assert.ok(r3Reserved.warnings.some((w) => w.code === 'ubo-binding-reserved'));

    const r3Order = validateGraphV3([
      { id: 'A', order: 1, dependsOn: ['B'] },
      { id: 'B', order: 2 },
    ]);
    assert.equal(r3Order.ok, false);
    assert.ok(r3Order.errors.some((e) => e.code === 'dependency-order-violation'));

    // render-graph-v4 built-in and custom graphs stay clean under prototype pollution
    const r4BuiltIn = validateGraphV4();
    assert.equal(r4BuiltIn.ok, true);
    assert.equal(r4BuiltIn.errors.length, 0);
    assert.equal(r4BuiltIn.warnings.length, 0);

    const r4Custom = validateGraphV4({ passes: [{ id: 'A', order: 1 }] });
    assert.equal(r4Custom.ok, true);
    assert.equal(r4Custom.errors.length, 0);

    const r4Hw = validateGraphV4({
      hardwareLimits: { maxTextureImageUnitsGuaranteed: 16, maxUboBindingsWebgl2Min: 24 },
    });
    assert.equal(r4Hw.ok, true);

    const r4Order = validateGraphV4([
      { id: 'A', order: 1, dependsOn: ['B'] },
      { id: 'B', order: 2 },
    ]);
    assert.equal(r4Order.ok, false);
    assert.ok(r4Order.errors.some((e) => e.code === 'dependency-order-violation'));

    const r4Vram = validateGraphV4({ vramBudgets: { bad: 'nope' } });
    assert.equal(r4Vram.ok, false);
    assert.ok(r4Vram.errors.some((e) => e.code === 'invalid-vram-preset'));
  });
});

test('audio-zones: Symbol coercion, huge wavCount 32-bit wrap, array efx, empty prefix_lookup, non-string alias', () => {
  assert.equal(normalizeTextureBasename(Symbol('wood.dds')), '');
  assert.equal(normalizeTextureBasename('texture/DIR/WOOD.DDS'), 'wood');

  const arrEfx = mapEfxToWebAudio([]);
  assert.equal(arrEfx.wetGain, 0);
  assert.equal(arrEfx.dryGain, 1);

  const resolver = createFootstepResolver({
    fallback_surface: 'stone',
    prefix_lookup: { '': 'empty_bad', rock_: 'stone' },
    interior_iff_surface_aliases: { bad_obj: { nope: true }, ok: 'stone' },
    surface_classes: {
      bigwav: {
        acoustic_class: 'bigwav',
        swg_sample_token: 'bw',
        steam_audio_material: 'bw',
        swg_sample_wav_count: 2147483648, // 2^31 (previously wrapped to -2^31 -> 1 via | 0)
        acoustic_material: { impact_gain: 1.0 },
      },
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'st',
        steam_audio_material: 'st',
        swg_sample_wav_count: 4,
        acoustic_material: { impact_gain: 0.9 },
      },
    },
  });

  // Empty-string prefix_lookup key must not match arbitrary textures
  assert.deepEqual(resolver.resolveTexture('unknown_floor.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });
  assert.deepEqual(resolver.resolveTexture('rock_floor.dds'), {
    surface: 'stone',
    matchedBy: 'prefix-fallback:rock_',
  });

  // Non-string alias target is ignored instead of returning an object surface
  assert.deepEqual(resolver.resolveInteriorAlias('bad_obj'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
  assert.deepEqual(resolver.resolveInteriorAlias('ok'), {
    surface: 'stone',
    matchedBy: 'alias:ok',
  });

  // wavCount >= 2^31 does not wrap signed 32-bit
  const s = resolver.sampleFootstep('bigwav', () => 0.5, 1.0);
  assert.equal(s.variantIndex, 1073741825);
});

test('immutability and detachment across audio-zones, v3, and v4', () => {
  // audio-zones resolver detaches from caller map and freezes exposed classes
  const fm = {
    fallback_surface: 'stone',
    match_priority: ['stone'],
    interior_iff_surface_aliases: { rock: 'stone' },
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'st',
        steam_audio_material: 'st',
        swg_sample_wav_count: 2,
        texture_prefixes: ['stone_'],
        exclude_substrings: ['ui_'],
        acoustic_material: { impact_gain: 0.5 },
      },
    },
  };
  const azRes = createFootstepResolver(fm);
  assert.throws(() => { azRes.classes.stone.acoustic_material.impact_gain = 999; }, TypeError);
  fm.surface_classes.stone.acoustic_material.impact_gain = 999;
  fm.match_priority.length = 0;
  fm.interior_iff_surface_aliases.rock = 'mutated';
  assert.equal(azRes.sampleFootstep('stone', () => 0.5, 1.0).rawVolume, 0.5);
  assert.deepEqual(azRes.resolveTexture('stone_tile.dds'), { surface: 'stone', matchedBy: 'prefix:stone_' });
  assert.deepEqual(azRes.resolveInteriorAlias('rock'), { surface: 'stone', matchedBy: 'alias:rock' });

  // v3 & v4 error objects detach allowedTypes and allowedPasses from caller mutable arrays
  for (const [label, mod, texBase, uboBase] of [
    ['v3', validateGraphV3, TEXTURE_UNITS_V3, UBO_BINDINGS_V3],
    ['v4', validateGraphV4, TEXTURE_UNITS_V4, UBO_BINDINGS_V4],
  ]) {
    const customTex = texBase.map((t) => ({ ...t, samplerTypes: [...t.samplerTypes] }));
    const customUbos = uboBase.map((u) => ({ ...u, passes: u.passes ? [...u.passes] : null }));
    const res = mod({
      textureUnits: customTex,
      uboBindings: customUbos,
      passes: [{
        id: 'BAD',
        order: 1,
        inputs: { 0: { resource: 'mat_slot_0', samplerType: 'samplerCube' } },
        ubos: [{ binding: 20, blockName: 'CloudShadowMaskBlock' }],
      }],
    }, { validateVram: false });
    const eTex = res.errors.find((e) => e.code === 'sampler-type-conflict');
    const eUbo = res.errors.find((e) => e.code === 'ubo-stage-disjoint-violation');
    assert.ok(eTex && eUbo, `${label}: expected both errors`);
    assert.notEqual(eTex.allowedTypes, customTex[0].samplerTypes, `${label}: allowedTypes must be detached`);
    eTex.allowedTypes.push('MUTATED');
    assert.equal(customTex[0].samplerTypes.includes('MUTATED'), false, `${label}: caller samplerTypes untouched`);

    const cloudUbo = customUbos.find((u) => u.blockName === 'CloudShadowMaskBlock');
    assert.notEqual(eUbo.allowedPasses, cloudUbo.passes, `${label}: allowedPasses must be detached`);
    eUbo.allowedPasses.push('MUTATED');
    assert.equal(cloudUbo.passes.includes('MUTATED'), false, `${label}: caller ubo.passes untouched`);
  }

  // Built-in exported constants remain deeply frozen
  for (const [name, val] of [
    ['HARDWARE_LIMITS', HARDWARE_LIMITS],
    ['TEXTURE_UNITS', TEXTURE_UNITS],
    ['TEXTURE_UNIT_BY_RESOURCE', TEXTURE_UNIT_BY_RESOURCE],
    ['UBO_BINDINGS', UBO_BINDINGS],
    ['UBO_BINDING_BY_NAME', UBO_BINDING_BY_NAME],
    ['RENDER_GRAPH_PASSES', RENDER_GRAPH_PASSES],
    ['FREE_UBO_SLOTS', FREE_UBO_SLOTS],
    ['HARDWARE_LIMITS_V3', HARDWARE_LIMITS_V3],
    ['RENDER_GRAPH_V3', RENDER_GRAPH_V3],
    ['RENDER_GRAPH_V3_PASSES', RENDER_GRAPH_V3_PASSES],
    ['RENDER_GRAPH_V3_PASS_BY_ID', RENDER_GRAPH_V3_PASS_BY_ID],
    ['TEXTURE_UNIT_V3_BY_RESOURCE', TEXTURE_UNIT_V3_BY_RESOURCE],
    ['UBO_BINDINGS_V3_BY_SLOT', UBO_BINDINGS_V3_BY_SLOT],
    ['UBO_BINDING_V3_BY_NAME', UBO_BINDING_V3_BY_NAME],
    ['VRAM_BUDGETS_V3', VRAM_BUDGETS_V3],
    ['HARDWARE_LIMITS_V4', HARDWARE_LIMITS_V4],
    ['RENDER_GRAPH_V4', RENDER_GRAPH_V4],
    ['RENDER_GRAPH_V4_PASSES', RENDER_GRAPH_V4_PASSES],
    ['RENDER_GRAPH_V4_PASS_BY_ID', RENDER_GRAPH_V4_PASS_BY_ID],
    ['TEXTURE_UNIT_V4_BY_RESOURCE', TEXTURE_UNIT_V4_BY_RESOURCE],
    ['UBO_BINDINGS_V4_BY_SLOT', UBO_BINDINGS_V4_BY_SLOT],
    ['UBO_BINDING_V4_BY_NAME', UBO_BINDING_V4_BY_NAME],
    ['VRAM_BUDGETS_V4', VRAM_BUDGETS_V4],
  ]) {
    assertDeepFrozen(val, name);
  }
});

test('validateGraphV3/V4 detect cycles, duplicate IDs, missing refs, VRAM overflow, and Symbol inputs', () => {
  for (const [label, validate, getVram] of [
    ['v3', validateGraphV3, getVramBudgetV3],
    ['v4', validateGraphV4, getVramBudgetV4],
  ]) {
    // 3-node cycle + tail
    const cyc = validate([
      { id: 'A', order: 1, dependsOn: ['C'] },
      { id: 'B', order: 2, dependsOn: ['A'] },
      { id: 'C', order: 3, dependsOn: ['B'] },
      { id: 'D', order: 4, dependsOn: ['C'] },
    ], { validateVram: false, checkOrder: false });
    assert.equal(cyc.ok, false, `${label}: cycle must fail`);
    assert.ok(cyc.errors.some((e) => e.code === 'cycle-detected'));

    // Duplicate pass ID
    const dup = validate([
      { id: 'DUP', order: 1 },
      { id: 'DUP', order: 2 },
    ], { validateVram: false });
    assert.equal(dup.ok, false, `${label}: duplicate pass id must fail`);
    assert.ok(dup.errors.some((e) => e.code === 'duplicate-pass-id'));

    // Missing dependency + leading-zero input collision
    const miss = validate([
      { id: 'P', order: 1, dependsOn: ['GHOST'], inputs: { '01': 'mat_slot_1', '1': 'mat_slot_1' } },
    ], { validateVram: false });
    assert.equal(miss.ok, false, `${label}: missing dep + unit collision must fail`);
    assert.ok(miss.errors.some((e) => e.code === 'missing-dependency'));
    assert.ok(miss.errors.some((e) => e.code === 'texture-unit-collision'));

    // VRAM budget overflow (> Number.MAX_SAFE_INTEGER)
    const ovf = validate({
      vramBudgets: {
        '1080p': {
          width: 1920,
          height: 1080,
          coreHdrBytes: Number.MAX_SAFE_INTEGER,
          optionalV2NextgenBytes: 0,
          optionalV3RtBytes: 0,
          optionalV3AssetBytes: 0,
          optionalV4IblBytes: 0,
          totalV3RtBytes: Number.MAX_SAFE_INTEGER,
          totalFullV3Bytes: Number.MAX_SAFE_INTEGER,
          totalFullV4Bytes: Number.MAX_SAFE_INTEGER,
          targets: [
            { name: 'a', tier: 'core', bytes: Number.MAX_SAFE_INTEGER },
            { name: 'b', tier: 'core', bytes: 1 },
          ],
        },
      },
    });
    assert.equal(ovf.ok, false, `${label}: VRAM overflow must fail`);
    assert.ok(ovf.errors.some((e) => e.code === 'vram-sum-overflow'));

    // Symbol inputs never throw TypeError
    const sym = Symbol('evil');
    const symRes = validate({
      hardwareLimits: { maxTextureImageUnitsGuaranteed: sym, maxUboBindingsWebgl2Min: sym, es3LayoutBindingQualifiersAllowed: sym },
      textureUnits: [{ unit: sym, canonicalResource: sym, samplerTypes: [sym] }],
      uboBindings: [{ binding: sym, blockName: sym, sizeBytes: sym, vec4Slots: sym, layout: sym, status: sym, aliasingMode: sym }],
      passes: [{
        id: sym,
        order: sym,
        dependsOn: [sym],
        inputs: { 0: sym },
        textures: [{ unit: sym, resource: sym, samplerType: sym }],
        samplers: [{ composite_unit: sym, shared_resource: sym, glsl_type: sym }],
        ubos: [{ binding: sym, blockName: sym }],
        uboBlocks: [sym],
      }],
      vramBudgets: { x: { width: sym, height: sym, coreHdrBytes: sym, targets: [{ name: sym, tier: sym, bytes: sym }] } },
    });
    assert.equal(symRes.ok, false, `${label}: Symbol graph must fail cleanly`);
    assert.equal(getVram(sym), null, `${label}: getVramBudget(Symbol) must return null`);
    assert.equal(getVram('__proto__'), null, `${label}: getVramBudget(__proto__) must return null`);
  }
});

test('deterministic seeded fuzzing across all 5 modules never throws or produces NaN', () => {
  const rng = mulberry32(0xf5558abc);
  const scalars = [
    undefined, null, false, true, 0, -0, 1, -1, 16, 24, 1.5,
    NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE,
    1e308, -1e308, '', 'stone', '__proto__', 'constructor', 'toString',
    Symbol('fuzz'), [], {},
  ];
  const pick = () => scalars[Math.floor(rng() * scalars.length)];

  for (let i = 0; i < 128; i++) {
    const mapped = mapEfxToWebAudio(
      {
        reflectionsGain: pick(),
        lateReverbGain: pick(),
        gainHF: pick(),
        decayTime: pick(),
        density: pick(),
        diffusion: pick(),
        airAbsorptionGainHF: pick(),
        roomRolloffFactor: pick(),
      },
      pick(),
      pick(),
    );
    assert.ok(Number.isFinite(mapped.wetGain));
    assert.ok(Number.isFinite(mapped.earlyGain));
    assert.ok(Number.isFinite(mapped.dryGain));
    assert.ok(Number.isFinite(mapped.lowpassHz));
    assert.ok(mapped.dryGain >= 0.35 && mapped.dryGain <= 1.0);

    const base = normalizeTextureBasename(pick());
    assert.equal(typeof base, 'string');

    const sRes = validatePassBindings({
      id: pick(),
      inputs: { 0: pick(), 10: { resource: pick(), samplerType: pick() } },
      textures: [{ unit: pick(), resource: pick(), samplerType: pick() }],
      samplers: [{ composite_unit: pick(), shared_resource: pick(), glsl_type: pick() }],
      ubos: [pick(), { binding: pick(), blockName: pick() }],
    }, pick());
    assert.equal(typeof sRes.ok, 'boolean');

    const gPass = {
      id: i % 2 === 0 ? `P_${i}` : pick(),
      order: pick(),
      dependsOn: [pick()],
      inputs: { 0: pick() },
      textures: [{ unit: pick(), resource: pick(), samplerType: pick() }],
      ubos: [{ binding: pick(), blockName: pick() }],
    };
    const v3Res = validateGraphV3([gPass], { validateVram: false, checkOrder: pick() });
    const v4Res = validateGraphV4([gPass], { validateVram: false, checkOrder: pick() });
    assert.equal(typeof v3Res.ok, 'boolean');
    assert.equal(typeof v4Res.ok, 'boolean');
  }

  // Keep constants sanity-checked
  assert.equal(DEFAULT_PRESET_GAIN, 0.32);
});
