import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_PRESET_GAIN,
  DEFAULT_WET_BUS_CAP,
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';

function createRng(seed = 0x57474155) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SAMPLE_FOOTSTEP_MAP = {
  match_priority: ['grate', 'carpet', 'metal', 'sand', 'stone', 'dirt'],
  fallback_surface: 'stone',
  interior_iff_surface_aliases: {
    wood: 'wood',
    metal: 'metal',
    stone: 'stone',
    rock: 'stone',
    carpet: 'carpet',
  },
  prefix_lookup: {
    dirt_: 'dirt',
    sand_: 'sand',
    grate_: 'grate',
    metal_: 'metal',
    stone_: 'stone',
    custom_only_: 'stone',
    custom_long_alloy_: 'metal',
  },
  surface_classes: {
    grate: {
      acoustic_class: 'grate',
      swg_sample_token: 'metal',
      swg_sample_wav_count: 20,
      steam_audio_material: 'metal_grate',
      texture_prefixes: ['grate_', 'walkgrate_', 'floorgrate_', 'catwalk_'],
      token_patterns: ['grate', 'grating', 'walkgrate', 'floorgrate', 'catwalk', 'meshfloor'],
      exclude_substrings: ['armor_', 'ui_', 'icon_'],
      acoustic_material: {
        impact_gain: 1.12,
        pitch_jitter: 0.06,
        lowpass_hz: 18500,
      },
    },
    carpet: {
      acoustic_class: 'carpet',
      swg_sample_token: 'carpet',
      swg_sample_wav_count: 12,
      steam_audio_material: 'carpet',
      texture_prefixes: ['carpet_', 'rug_'],
      token_patterns: ['carpet', 'rug', 'velvet', 'felt'],
      exclude_substrings: ['armor_', 'ui_', 'icon_'],
      acoustic_material: {
        impact_gain: 0.58,
        pitch_jitter: 0.07,
        lowpass_hz: 3600,
      },
    },
    metal: {
      acoustic_class: 'metal',
      swg_sample_token: 'metal',
      swg_sample_wav_count: 20,
      steam_audio_material: 'metal',
      texture_prefixes: ['metal_', 'steel_', 'durasteel_'],
      token_patterns: ['metal', 'steel', 'durasteel', 'bulkhead'],
      exclude_substrings: ['armor_', 'weapon_', 'ui_', 'icon_', 'grate'],
      acoustic_material: {
        impact_gain: 1.05,
        pitch_jitter: 0.05,
        lowpass_hz: 16500,
      },
    },
    sand: {
      acoustic_class: 'sand',
      swg_sample_token: 'sand',
      swg_sample_wav_count: 16,
      steam_audio_material: 'sand_soft',
      texture_prefixes: ['sand_', 'trn_sand', 'tato_sand', 'dune_'],
      token_patterns: ['sand', 'dune', 'sandstone'],
      exclude_substrings: ['sandtrooper', 'sandcrawler', 'armor_', 'ui_', 'icon_'],
      acoustic_material: {
        impact_gain: 0.72,
        pitch_jitter: 0.08,
        lowpass_hz: 5200,
      },
    },
    stone: {
      acoustic_class: 'stone',
      swg_sample_token: 'rock',
      swg_sample_wav_count: 24,
      steam_audio_material: 'brick_stone',
      texture_prefixes: ['stone_', 'rock_', 'marble_', 'tile_'],
      token_patterns: ['stone', 'rock', 'marble', 'tile'],
      exclude_substrings: ['armor_', 'sandstone', 'ui_', 'icon_'],
      acoustic_material: {
        impact_gain: 0.98,
        pitch_jitter: 0.05,
        lowpass_hz: 14200,
      },
    },
    dirt: {
      acoustic_class: 'dirt',
      swg_sample_token: 'dirt',
      swg_sample_wav_count: 20,
      steam_audio_material: 'dirt_packed',
      texture_prefixes: ['dirt_', 'soil_', 'clay_'],
      token_patterns: ['dirt', 'soil', 'clay', 'earth'],
      exclude_substrings: ['armor_', 'ui_', 'icon_'],
      acoustic_material: {
        impact_gain: 0.8,
        pitch_jitter: 0.07,
        lowpass_hz: 6400,
      },
    },
  },
};

test('audio-zones.mjs is zero-dependency and browser-safe (no node imports)', () => {
  const src = readFileSync(new URL('../public/native/audio-zones.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfrom\s+['"]node:/);
  assert.doesNotMatch(src, /\brequire\s*\(/);
  assert.doesNotMatch(src, /\bprocess\./);
  assert.equal(DEFAULT_PRESET_GAIN, 0.32);
  assert.equal(DEFAULT_WET_BUS_CAP, 1.0);
  assert.equal(FOOTSTEP_BUS_HEADROOM, 0.8);
});

test('mapEfxToWebAudio clamps wet/early/dry gains for above-unity OpenAL presets', () => {
  const underwater = mapEfxToWebAudio(
    {
      density: 0.36,
      diffusion: 1.0,
      gainHF: 0.01,
      decayTime: 1.49,
      reflectionsGain: 0.59,
      lateReverbGain: 7.08,
      airAbsorptionGainHF: 0.994,
      roomRolloffFactor: 0.0,
    },
    0.32
  );
  assert.equal(underwater.clippedLate, true);
  assert.ok(Math.abs(underwater.rawLateGain - 2.2656) < 1e-4);
  assert.equal(underwater.wetGain, 1.0);
  assert.ok(Math.abs(underwater.earlyGain - 0.1888) < 1e-4);
  assert.equal(underwater.dryGain, 0.65);
  assert.ok(underwater.lowpassHz > 800 && underwater.lowpassHz < 900);

  for (const [name, reflectionsGain, lateReverbGain, expectedRaw] of [
    ['RT_bathRoom', 0.65, 3.27, 1.0464],
    ['RT_sewerPipe', 1.64, 3.27, 1.0464],
  ]) {
    const mapped = mapEfxToWebAudio({ reflectionsGain, lateReverbGain, gainHF: 0.3, decayTime: 2.0 }, 0.32);
    assert.equal(mapped.clippedLate, true, name);
    assert.ok(Math.abs(mapped.rawLateGain - expectedRaw) < 1e-4, name);
    assert.equal(mapped.wetGain, 1.0, name);
    assert.ok(mapped.earlyGain >= 0 && mapped.earlyGain <= 1.0, name);
    assert.ok(mapped.dryGain >= 0.35 && mapped.dryGain <= 1.0, name);
  }
});

test('mapEfxToWebAudio preserves unclamped presets, respects wetBusCap, and rejects non-finite inputs', () => {
  const plain = mapEfxToWebAudio(
    { reflectionsGain: 0.06, lateReverbGain: 0.1, gainHF: 0.1, decayTime: 1.49 },
    0.32
  );
  assert.equal(plain.clippedLate, false);
  assert.ok(Math.abs(plain.wetGain - 0.032) < 1e-6);
  assert.ok(Math.abs(plain.earlyGain - 0.0192) < 1e-6);
  assert.ok(Math.abs(plain.dryGain - (1.0 - 0.35 * 0.032)) < 1e-6);

  const capped = mapEfxToWebAudio({ reflectionsGain: 2.0, lateReverbGain: 2.0 }, 0.5, 0.75);
  assert.equal(capped.wetGain, 0.75);
  assert.equal(capped.earlyGain, 0.75);
  assert.equal(capped.clippedLate, true);

  const malformed = mapEfxToWebAudio(
    {
      decayTime: Number.NaN,
      density: Infinity,
      diffusion: -Infinity,
      gainHF: Number.NaN,
      reflectionsGain: Number.NaN,
      lateReverbGain: -5.0,
      airAbsorptionGainHF: 0.1,
      roomRolloffFactor: 99.0,
    },
    Number.NaN,
    Number.NaN
  );
  for (const [k, v] of Object.entries(malformed)) {
    if (typeof v === 'number') {
      assert.ok(Number.isFinite(v), `expected finite ${k}, got ${v}`);
    }
  }
  assert.equal(malformed.wetGain, 0.0);
  assert.equal(malformed.dryGain, 1.0);
  assert.equal(malformed.lowpassHz, 20000);
  assert.equal(malformed.airAbsorptionGainHF, 0.892);
  assert.equal(malformed.roomRolloffFactor, 10.0);
  assert.equal(malformed.decayTime, 1.0);
  assert.equal(malformed.density, 1.0);
  assert.equal(malformed.diffusion, 1.0);

  const empty = mapEfxToWebAudio(null);
  assert.equal(empty.wetGain, 0.0);
  assert.equal(empty.dryGain, 1.0);
});

test('normalizeTextureBasename strips directories, backslashes, casing, and extensions', () => {
  assert.equal(normalizeTextureBasename('Texture\\Floor\\DIRT_SAND_CRACKED.DDS'), 'dirt_sand_cracked');
  assert.equal(normalizeTextureBasename('texture/atat_house_metal_grate.dds'), 'atat_house_metal_grate');
  assert.equal(normalizeTextureBasename(''), '');
  assert.equal(normalizeTextureBasename(null), '');
});

test('createFootstepResolver evaluates match_priority before prefix_lookup', () => {
  const resolver = createFootstepResolver(SAMPLE_FOOTSTEP_MAP);

  // Key E5-32 regression: dirt_ matches prefix_lookup, but sand outranks dirt in match_priority.
  assert.deepEqual(resolver.resolveTexture('texture/dirt_sand_cracked.dds'), {
    surface: 'sand',
    matchedBy: 'token:sand',
  });

  // grate outranks metal even when both tokens appear.
  assert.deepEqual(resolver.resolveTexture('texture/atat_house_metal_grate.dds'), {
    surface: 'grate',
    matchedBy: 'token:grate',
  });

  // exclude_substrings prevent false matches on armor/ui/sandtrooper.
  assert.deepEqual(resolver.resolveTexture('texture/sandtrooper_armor_01.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });

  // Prefix outside class.texture_prefixes falls back to global prefix_lookup (longest first).
  assert.deepEqual(resolver.resolveTexture('texture/custom_long_alloy_panel.dds'), {
    surface: 'metal',
    matchedBy: 'prefix-fallback:custom_long_alloy_',
  });
  assert.deepEqual(resolver.resolveTexture('texture/custom_only_floor.dds'), {
    surface: 'stone',
    matchedBy: 'prefix-fallback:custom_only_',
  });

  // Empty and unknown paths fall back cleanly.
  assert.deepEqual(resolver.resolveTexture(''), { surface: 'stone', matchedBy: 'empty-fallback' });
  assert.deepEqual(resolver.resolveTexture('texture/unknown_xyz.dds'), {
    surface: 'stone',
    matchedBy: 'fallback',
  });
});

test('resolveInteriorAlias resolves aliases, direct classes, fallback, and ignores prototype keys', () => {
  const resolver = createFootstepResolver(SAMPLE_FOOTSTEP_MAP);
  assert.deepEqual(resolver.resolveInteriorAlias('ROCK'), { surface: 'stone', matchedBy: 'alias:rock' });
  assert.deepEqual(resolver.resolveInteriorAlias(' dirt '), { surface: 'dirt', matchedBy: 'direct:dirt' });
  assert.deepEqual(resolver.resolveInteriorAlias('grate'), { surface: 'grate', matchedBy: 'direct:grate' });
  assert.deepEqual(resolver.resolveInteriorAlias('unknown'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
  assert.deepEqual(resolver.resolveInteriorAlias('constructor'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
  assert.deepEqual(resolver.resolveInteriorAlias('__proto__'), {
    surface: 'stone',
    matchedBy: 'alias-fallback',
  });
});

test('sampleFootstep applies 0.8x bus headroom so grate (1.12) and metal (1.05) never clip and keep variance', () => {
  const resolver = createFootstepResolver(SAMPLE_FOOTSTEP_MAP);
  const rng = createRng(0xf00757e9);

  // Confirm unscaled grate clips even at minimum jitter (1.12 * 0.9 = 1.008 > 1.0).
  const minGrate = resolver.sampleFootstep('grate', () => 0.0, 1.0);
  assert.equal(minGrate.unscaledWouldClip, true);
  assert.equal(minGrate.clipped, false);
  assert.ok(Math.abs(minGrate.volume - 1.12 * 0.9 * 0.8) < 1e-12);
  assert.equal(minGrate.variantIndex, 1);

  // Confirm max jitter grate stays strictly below 1.0 with 0.8x headroom (1.12 * 1.1 * 0.8 = 0.9856).
  const maxGrate = resolver.sampleFootstep('grate', () => 0.999999, 1.0);
  assert.equal(maxGrate.unscaledWouldClip, true);
  assert.equal(maxGrate.clipped, false);
  assert.ok(maxGrate.volume <= 0.9856 + 1e-6);
  assert.equal(maxGrate.variantIndex, 20);
  assert.ok(maxGrate.volume > minGrate.volume);

  // 1,000 samples across grate and metal: zero clipping, finite, within pitch jitter, non-zero variance.
  for (const name of ['grate', 'metal', 'carpet']) {
    const mat = SAMPLE_FOOTSTEP_MAP.surface_classes[name].acoustic_material;
    const wavs = SAMPLE_FOOTSTEP_MAP.surface_classes[name].swg_sample_wav_count;
    let pMin = Infinity, pMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (let i = 0; i < 1000; i++) {
      const s = resolver.sampleFootstep(name, rng, 1.0);
      assert.equal(s.clipped, false, `${name} clipped at ${s.volume}`);
      assert.ok(s.volume >= 0.0 && s.volume <= 1.0);
      assert.ok(s.pitch >= 1.0 - mat.pitch_jitter - 1e-9 && s.pitch <= 1.0 + mat.pitch_jitter + 1e-9);
      assert.ok(s.variantIndex >= 1 && s.variantIndex <= wavs);
      pMin = Math.min(pMin, s.pitch);
      pMax = Math.max(pMax, s.pitch);
      vMin = Math.min(vMin, s.volume);
      vMax = Math.max(vMax, s.volume);
    }
    assert.ok(pMax - pMin > 0.05, `${name} pitch variance too low`);
    assert.ok(vMax - vMin > 0.05, `${name} volume variance too low`);
  }

  // Velocity scaling and safe handling of non-finite inputs.
  const silent = resolver.sampleFootstep('grate', () => 0.5, 0.0);
  assert.equal(silent.volume, 0.0);
  const badVel = resolver.sampleFootstep('grate', () => 0.5, Number.NaN);
  assert.equal(badVel.volume, 0.0);
  const fallback = resolver.sampleFootstep('does_not_exist', () => 0.5, 1.0);
  assert.equal(fallback.surface, 'stone');
});
