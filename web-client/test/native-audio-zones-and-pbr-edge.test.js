import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRESET_GAIN,
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';

const MIN_FOOTSTEP_MAP = {
  match_priority: ['grate', 'metal', 'stone'],
  fallback_surface: 'stone',
  interior_iff_surface_aliases: {
    rock: 'stone',
    deck: 'grate',
  },
  prefix_lookup: {
    grate_: 'grate',
    metal_: 'metal',
    legacy_: 'stone',
  },
  surface_classes: {
    grate: {
      acoustic_class: 'grate',
      swg_sample_token: 'metal',
      swg_sample_wav_count: 8,
      steam_audio_material: 'metal_grate',
      texture_prefixes: ['grate_'],
      token_patterns: ['grate'],
      exclude_substrings: ['ui_'],
      acoustic_material: { impact_gain: 1.12, pitch_jitter: 0.06, lowpass_hz: 18500 },
    },
    metal: {
      acoustic_class: 'metal',
      swg_sample_token: 'metal',
      swg_sample_wav_count: 4,
      steam_audio_material: 'metal',
      texture_prefixes: ['metal_'],
      token_patterns: ['metal'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 1.05, pitch_jitter: 0.05, lowpass_hz: 16500 },
    },
    stone: {
      acoustic_class: 'stone',
      swg_sample_token: 'rock',
      swg_sample_wav_count: 6,
      steam_audio_material: 'brick_stone',
      texture_prefixes: ['stone_'],
      token_patterns: ['stone'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 0.98, pitch_jitter: 0.05, lowpass_hz: 14200 },
    },
  },
};

function assertCleanObjectPrototype(label) {
  for (const key of ['polluted', 'roughness_delta', 'coat_bias', 'emissiveScale', 'lateReverbGain', 'proto_alias']) {
    assert.equal(Object.hasOwn(Object.prototype, key), false, `${label}: Object.prototype leaked "${key}"`);
  }
}

function assertAudioMappedGainsFinite(mapped, label) {
  for (const key of [
    'decayTime',
    'density',
    'diffusion',
    'earlyGain',
    'wetGain',
    'dryGain',
    'lowpassHz',
    'airAbsorptionGainHF',
    'roomRolloffFactor',
  ]) {
    assert.ok(Number.isFinite(mapped[key]), `${label}: expected finite ${key}, got ${mapped[key]}`);
  }
  assert.ok(mapped.earlyGain >= 0 && mapped.earlyGain <= Math.max(0, mapped.earlyGain));
  assert.ok(mapped.wetGain >= 0);
  assert.ok(mapped.dryGain >= 0.35 && mapped.dryGain <= 1.0);
  assert.ok(mapped.decayTime >= 0.1 && mapped.decayTime <= 20.0);
  assert.ok(mapped.density >= 0.0 && mapped.density <= 1.0);
  assert.ok(mapped.diffusion >= 0.0 && mapped.diffusion <= 1.0);
  assert.ok(mapped.airAbsorptionGainHF >= 0.892 && mapped.airAbsorptionGainHF <= 1.0);
  assert.ok(mapped.roomRolloffFactor >= 0.0 && mapped.roomRolloffFactor <= 10.0);
}

// ---------------------------------------------------------------------------
// audio-zones.mjs edge cases
// ---------------------------------------------------------------------------

test('mapEfxToWebAudio handles NaN, ±Infinity, negative, huge, and non-object inputs', () => {
  // Non-finite presetGain / wetBusCap fall back to defaults.
  for (const bad of [Number.NaN, Infinity, -Infinity, null, '0.5']) {
    const res = mapEfxToWebAudio({ reflectionsGain: 1.0, lateReverbGain: 1.0 }, bad, bad);
    assertAudioMappedGainsFinite(res, `bad gain/cap ${String(bad)}`);
    assert.ok(Math.abs(res.wetGain - DEFAULT_PRESET_GAIN) < 1e-12);
    assert.ok(Math.abs(res.earlyGain - DEFAULT_PRESET_GAIN) < 1e-12);
    assert.equal(res.clippedLate, false);
  }

  // Negative/zero presetGain clamps to 0; >1 clamps to 1.
  const negPreset = mapEfxToWebAudio({ reflectionsGain: 5.0, lateReverbGain: 5.0 }, -10, 1.0);
  assert.equal(negPreset.earlyGain, 0.0);
  assert.equal(negPreset.wetGain, 0.0);
  assert.equal(negPreset.dryGain, 1.0);

  const hugePreset = mapEfxToWebAudio({ reflectionsGain: 0.5, lateReverbGain: 0.8 }, 1e308, 1.0);
  assert.ok(Math.abs(hugePreset.earlyGain - 0.5) < 1e-12);
  assert.ok(Math.abs(hugePreset.wetGain - 0.8) < 1e-12);

  // Negative and zero wetBusCap clamp to 0; huge wetBusCap allows raw value without NaN.
  const negCap = mapEfxToWebAudio({ reflectionsGain: 1.0, lateReverbGain: 1.0 }, 1.0, -5.0);
  assert.equal(negCap.wetGain, 0.0);
  assert.equal(negCap.earlyGain, 0.0);
  assert.equal(negCap.clippedLate, true);

  const zeroCap = mapEfxToWebAudio({ reflectionsGain: 0.0, lateReverbGain: 0.0 }, 1.0, 0.0);
  assert.equal(zeroCap.wetGain, 0.0);
  assert.equal(zeroCap.clippedLate, false);

  const hugeCap = mapEfxToWebAudio({ reflectionsGain: 2.0, lateReverbGain: 3.0 }, 1.0, 1e308);
  assert.equal(hugeCap.earlyGain, 2.0);
  assert.equal(hugeCap.wetGain, 3.0);
  assert.equal(hugeCap.clippedLate, false);

  // ±Infinity and negative EFX fields stay finite after clamping.
  const extremes = mapEfxToWebAudio(
    {
      reflectionsGain: Infinity,
      lateReverbGain: -Infinity,
      gainHF: -Infinity,
      decayTime: Infinity,
      density: -1e308,
      diffusion: 1e308,
      airAbsorptionGainHF: Infinity,
      roomRolloffFactor: -Infinity,
    },
    0.5,
    1.0
  );
  assertAudioMappedGainsFinite(extremes, '±Infinity EFX');
  assert.equal(extremes.earlyGain, 0.0);
  assert.equal(extremes.wetGain, 0.0);
  assert.equal(extremes.dryGain, 1.0);
  assert.equal(extremes.lowpassHz, 20000);
  assert.equal(extremes.decayTime, 1.0);
  assert.equal(extremes.density, 0.0);
  assert.equal(extremes.diffusion, 1.0);
  assert.equal(extremes.airAbsorptionGainHF, 0.994);
  assert.equal(extremes.roomRolloffFactor, 0.0);

  // Negative reflections/lateReverb keep negative raw telemetry while clamping outputs to 0.
  const negGains = mapEfxToWebAudio(
    {
      reflectionsGain: -10,
      lateReverbGain: -20,
      gainHF: -1,
      decayTime: -5,
      airAbsorptionGainHF: -2,
      roomRolloffFactor: -3,
    },
    0.5,
    1.0
  );
  assertAudioMappedGainsFinite(negGains, 'negative EFX');
  assert.equal(negGains.rawEarlyGain, -5);
  assert.equal(negGains.rawLateGain, -10);
  assert.equal(negGains.rawTotalWet, -15);
  assert.equal(negGains.earlyGain, 0.0);
  assert.equal(negGains.wetGain, 0.0);
  assert.equal(negGains.dryGain, 1.0);
  assert.equal(negGains.clippedLate, false);
  assert.equal(negGains.decayTime, 0.1);
  assert.equal(negGains.airAbsorptionGainHF, 0.892);
  assert.equal(negGains.roomRolloffFactor, 0.0);
  assert.ok(Math.abs(negGains.lowpassHz - 800 * Math.pow(25, 0.001)) < 1e-9);

  // Huge finite gains clamp rawTotalWet to finite Number.MAX_VALUE while output buses stay clamped.
  const huge = mapEfxToWebAudio(
    {
      reflectionsGain: 1e308,
      lateReverbGain: 1e308,
      decayTime: Number.MAX_VALUE,
      gainHF: 1e308,
      density: Number.MAX_VALUE,
      diffusion: Number.MAX_VALUE,
      airAbsorptionGainHF: Number.MAX_VALUE,
      roomRolloffFactor: Number.MAX_VALUE,
    },
    1.0,
    1.0
  );
  assertAudioMappedGainsFinite(huge, 'huge finite EFX');
  assert.equal(Number.isFinite(huge.rawTotalWet), true);
  assert.equal(huge.rawTotalWet, Number.MAX_VALUE);
  assert.equal(huge.earlyGain, 1.0);
  assert.equal(huge.wetGain, 1.0);
  assert.equal(huge.dryGain, 0.65);
  assert.equal(huge.clippedLate, true);
  assert.equal(huge.decayTime, 20.0);
  assert.equal(huge.lowpassHz, 20000);
  assert.equal(huge.airAbsorptionGainHF, 1.0);
  assert.equal(huge.roomRolloffFactor, 10.0);

  // Negative zero and non-object efx values.
  const negZero = mapEfxToWebAudio({ reflectionsGain: -0, lateReverbGain: -0 }, -0, -0);
  assertAudioMappedGainsFinite(negZero, '-0 EFX');
  assert.equal(negZero.wetGain, 0.0);
  assert.equal(negZero.dryGain, 1.0);

  for (const nonObj of [undefined, 42, 'reverb', true, []]) {
    const res = mapEfxToWebAudio(nonObj);
    assertAudioMappedGainsFinite(res, `non-object ${String(nonObj)}`);
    assert.equal(res.wetGain, 0.0);
    assert.equal(res.dryGain, 1.0);
  }
});

test('sampleFootstep handles NaN, ±Infinity, negative, huge inputs, and extreme rng/wav counts', () => {
  const resolver = createFootstepResolver(MIN_FOOTSTEP_MAP);

  // velocityNorm edge cases: non-finite/negative -> 0; huge -> clamped to 1.
  for (const badVel of [Infinity, -Infinity, -1.0, -1e308, -0, null, '1.0']) {
    const s = resolver.sampleFootstep('grate', () => 0.5, badVel);
    assert.equal(s.volume, 0.0, `velocityNorm=${String(badVel)}`);
    assert.equal(s.rawVolume, 0.0, `velocityNorm=${String(badVel)}`);
    assert.equal(s.clipped, false);
  }
  const hugeVel = resolver.sampleFootstep('grate', () => 0.5, 1e308);
  assert.ok(Math.abs(hugeVel.rawVolume - 1.12) < 1e-12);
  assert.ok(Math.abs(hugeVel.volume - 1.12 * FOOTSTEP_BUS_HEADROOM) < 1e-12);

  // busHeadroom edge cases: non-finite falls back to 0.8; negative -> 0; huge -> volume clamped to 1.
  for (const badHeadroom of [Number.NaN, Infinity, -Infinity, null, '0.5']) {
    const s = resolver.sampleFootstep('metal', () => 0.5, 1.0, badHeadroom);
    assert.ok(Math.abs(s.volume - 1.05 * FOOTSTEP_BUS_HEADROOM) < 1e-12, `headroom=${String(badHeadroom)}`);
    assert.equal(s.clipped, false);
  }
  for (const zeroHeadroom of [0.0, -1.0, -1e308]) {
    const s = resolver.sampleFootstep('grate', () => 0.5, 1.0, zeroHeadroom);
    assert.equal(s.volume, 0.0);
    assert.equal(s.clipped, false);
  }
  const hugeHeadroom = resolver.sampleFootstep('grate', () => 0.5, 1.0, 1e308);
  assert.equal(hugeHeadroom.volume, 1.0);
  assert.equal(hugeHeadroom.clipped, true);

  // rng boundary and out-of-range outputs.
  const exactOne = resolver.sampleFootstep('grate', () => 1.0, 1.0);
  assert.equal(exactOne.variantIndex, 8);
  assert.ok(Math.abs(exactOne.pitch - 1.06) < 1e-12);

  const negRng = resolver.sampleFootstep('grate', () => -10.0, 1.0);
  assert.equal(negRng.variantIndex, 1);
  assert.ok(Math.abs(negRng.pitch - 0.94) < 1e-12);
  assert.ok(Math.abs(negRng.rawVolume - 1.12 * 0.9) < 1e-12);
  assert.ok(Math.abs(negRng.volume - 1.12 * 0.9 * FOOTSTEP_BUS_HEADROOM) < 1e-12);
  assert.equal(negRng.clipped, false);

  const highRng = resolver.sampleFootstep('grate', () => 10.0, 1.0);
  assert.equal(highRng.variantIndex, 8);
  assert.ok(Math.abs(highRng.pitch - 1.06) < 1e-12);
  assert.ok(Math.abs(highRng.rawVolume - 1.12 * 1.1) < 1e-12);
  assert.ok(Math.abs(highRng.volume - 1.12 * 1.1 * FOOTSTEP_BUS_HEADROOM) < 1e-12);
  assert.equal(highRng.clipped, false);

  for (const [label, fn] of [
    ['+Infinity', () => Infinity],
    ['-Infinity', () => -Infinity],
    ['NaN', () => Number.NaN],
  ]) {
    const sanitized = resolver.sampleFootstep('grate', fn, 1.0);
    assert.equal(sanitized.variantIndex, 5, label);
    assert.equal(sanitized.pitch, 1.0, label);
    assert.ok(Math.abs(sanitized.rawVolume - 1.12) < 1e-12, label);
    assert.ok(Math.abs(sanitized.volume - 1.12 * FOOTSTEP_BUS_HEADROOM) < 1e-12, label);
    assert.equal(sanitized.clipped, false, label);
  }

  // Prototype-pollution surface names and malformed surfaceName inputs fall back to stone.
  for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '', null, undefined, 123]) {
    const s = resolver.sampleFootstep(name, () => 0.5, 1.0);
    assert.equal(s.surface, 'stone', `surfaceName=${String(name)}`);
  }

  // Degenerate swg_sample_wav_count and huge impact_gain.
  const customResolver = createFootstepResolver({
    fallback_surface: 'tiny',
    surface_classes: {
      tiny: {
        acoustic_class: 'tiny',
        swg_sample_token: 'tiny',
        swg_sample_wav_count: 0,
        steam_audio_material: 'rock',
        acoustic_material: { impact_gain: 1e308, pitch_jitter: 0.0, lowpass_hz: 1000 },
      },
      neg_wav: {
        acoustic_class: 'neg_wav',
        swg_sample_token: 'neg',
        swg_sample_wav_count: -5,
        steam_audio_material: 'rock',
        acoustic_material: { impact_gain: 0.5, pitch_jitter: 0.0, lowpass_hz: 1000 },
      },
      nan_wav: {
        acoustic_class: 'nan_wav',
        swg_sample_token: 'nan',
        swg_sample_wav_count: Number.NaN,
        steam_audio_material: 'rock',
        acoustic_material: { impact_gain: 0.5, pitch_jitter: 0.0, lowpass_hz: 1000 },
      },
      frac_wav: {
        acoustic_class: 'frac_wav',
        swg_sample_token: 'frac',
        swg_sample_wav_count: 3.9,
        steam_audio_material: 'rock',
        acoustic_material: { impact_gain: 0.5, pitch_jitter: 0.0, lowpass_hz: 1000 },
      },
    },
  });
  const hugeImpact = customResolver.sampleFootstep('tiny', () => 0.99, 1.0);
  assert.equal(hugeImpact.variantIndex, 1);
  assert.equal(hugeImpact.volume, 1.0);
  assert.equal(hugeImpact.unscaledWouldClip, true);
  assert.equal(hugeImpact.clipped, true);
  assert.equal(customResolver.sampleFootstep('neg_wav', () => 0.99, 1.0).variantIndex, 1);
  assert.equal(customResolver.sampleFootstep('nan_wav', () => 0.99, 1.0).variantIndex, 1);
  assert.equal(customResolver.sampleFootstep('frac_wav', () => 0.99, 1.0).variantIndex, 3);

  // Missing acoustic_material throws explicit error.
  const brokenResolver = createFootstepResolver({ fallback_surface: 'missing', surface_classes: {} });
  assert.throws(() => brokenResolver.sampleFootstep('nope'), /Unknown footstep surface class/);
});

test('createFootstepResolver resists prototype-pollution keys and malformed maps', () => {
  const resolver = createFootstepResolver(MIN_FOOTSTEP_MAP);

  for (const key of [
    'toString',
    'valueOf',
    'hasOwnProperty',
    'toLocaleString',
    'isPrototypeOf',
    '  __PROTO__  ',
    ' Constructor ',
    'TOSTRING',
    '',
    null,
    undefined,
    123,
  ]) {
    assert.deepEqual(
      resolver.resolveInteriorAlias(key),
      { surface: 'stone', matchedBy: 'alias-fallback' },
      `alias=${String(key)}`
    );
  }

  for (const path of [
    '__proto__',
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'texture/__proto__.dds',
    'texture/constructor.dds',
    'texture/toString.dds',
  ]) {
    assert.deepEqual(
      resolver.resolveTexture(path),
      { surface: 'stone', matchedBy: 'fallback' },
      `path=${path}`
    );
  }

  // Inherited prototype entries in aliases, surface_classes, and prefix_lookup are ignored.
  const protoAliases = Object.create({ proto_alias: 'grate' });
  const protoClasses = Object.create({
    proto_cls: {
      texture_prefixes: ['proto_'],
      token_patterns: ['proto'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 1.0, pitch_jitter: 0.0, lowpass_hz: 1000 },
    },
  });
  protoClasses.stone = MIN_FOOTSTEP_MAP.surface_classes.stone;
  const protoPrefix = Object.create({ inherited_: 'grate' });
  const evilPrefixMap = Object.assign(protoPrefix, {
    evil_ctor_: 'constructor',
    evil_proto_: '__proto__',
  });

  const guardedResolver = createFootstepResolver({
    match_priority: ['__proto__', 'constructor', 'toString', 'proto_cls', 'stone'],
    fallback_surface: 'stone',
    interior_iff_surface_aliases: protoAliases,
    surface_classes: protoClasses,
    prefix_lookup: evilPrefixMap,
  });

  assert.deepEqual(guardedResolver.resolveInteriorAlias('proto_alias'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
  assert.deepEqual(guardedResolver.resolveInteriorAlias('proto_cls'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
  assert.deepEqual(guardedResolver.resolveTexture('inherited_floor.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });
  // prefix_lookup own keys whose target is not an own surface class fall back to fallback_surface.
  assert.deepEqual(guardedResolver.resolveTexture('evil_ctor_tile.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });
  assert.deepEqual(guardedResolver.resolveTexture('evil_proto_tile.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });

  // Own "__proto__" key parsed from JSON in aliases/classes stays isolated from Object.prototype.
  const jsonMap = JSON.parse(
    '{"fallback_surface":"stone","interior_iff_surface_aliases":{"__proto__":"grate"},"surface_classes":{"stone":{"acoustic_class":"stone"}}}'
  );
  const jsonResolver = createFootstepResolver(jsonMap);
  assert.deepEqual(jsonResolver.resolveInteriorAlias('__proto__'), {
    surface: 'grate',
    matchedBy: 'alias:__proto__',
  });

  // Malformed resolver inputs never throw.
  for (const bad of [null, undefined, 42, 'bad', [], { match_priority: 'nope', surface_classes: 'nope', fallback_surface: 123 }]) {
    const r = createFootstepResolver(bad);
    assert.deepEqual(r.resolveTexture('metal_plate.dds'), { surface: 'stone', matchedBy: 'fallback' });
    assert.deepEqual(r.resolveInteriorAlias('rock'), { surface: 'stone', matchedBy: 'alias-fallback' });
  }

  assertCleanObjectPrototype('audio-zones');
});

test('normalizeTextureBasename handles huge, empty, whitespace, unicode, dotfile, and Windows/UNC paths', () => {
  assert.equal(normalizeTextureBasename(undefined), '');
  assert.equal(normalizeTextureBasename(12345), '12345');
  assert.equal(normalizeTextureBasename(false), 'false');
  assert.equal(normalizeTextureBasename('   '), '   '); // audio-zones does not trim

  // Windows drive letters, UNC paths, mixed slashes, trailing slashes.
  assert.equal(normalizeTextureBasename('C:\\SWG\\Texture\\Floor\\GRATE_01.DDS'), 'grate_01');
  assert.equal(normalizeTextureBasename('\\\\server\\share\\dir\\My.Tex.01.DDS'), 'my.tex.01');
  assert.equal(normalizeTextureBasename('C:\\assets/sub\\\\dir///Rock.02.dds'), 'rock.02');
  assert.equal(normalizeTextureBasename('texture/floor/'), '');
  assert.equal(normalizeTextureBasename('C:\\floor\\'), '');

  // Dotfiles (audio-zones uses dot >= 0, stripping leading-dot basenames to '').
  assert.equal(normalizeTextureBasename('.dds'), '');
  assert.equal(normalizeTextureBasename('.hidden'), '');
  assert.equal(normalizeTextureBasename('dir/.hidden.dds'), '.hidden');
  assert.equal(normalizeTextureBasename('dir/a.b.c.dds'), 'a.b.c');

  // Unicode & control characters.
  assert.equal(normalizeTextureBasename('Texture\\Été\\Café_Grate.DDS'), 'café_grate');
  assert.equal(normalizeTextureBasename('texture/砂_ground.dds'), '砂_ground');
  assert.equal(normalizeTextureBasename('tex/🌿_leaf.dds'), '🌿_leaf');
  assert.equal(normalizeTextureBasename('dir/Straße.dds'), 'straße');
  assert.equal(normalizeTextureBasename('dir/İSTANBUL.DDS'), 'İSTANBUL'.toLowerCase());
  assert.equal(normalizeTextureBasename('dir/a\0b.dds'), 'a\0b');

  // Huge paths & stems.
  const nestedPath = `${'dir/'.repeat(5000)}TILE_01.DDS`;
  assert.equal(normalizeTextureBasename(nestedPath), 'tile_01');
  const hugeStemWithExt = `${'a'.repeat(100000)}.DDS`;
  assert.equal(normalizeTextureBasename(hugeStemWithExt).length, 100000);
  const hugeStemRaw = 'Z'.repeat(100000);
  assert.equal(normalizeTextureBasename(hugeStemRaw), 'z'.repeat(100000));
});

// ---------------------------------------------------------------------------
// pbr-profile.mjs edge cases
// ---------------------------------------------------------------------------

