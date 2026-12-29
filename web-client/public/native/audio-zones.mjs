// Zero-dependency, browser-safe WebAudio reverb & footstep surface helper.
// Intended to live at public/native/audio-zones.mjs and be served at /native/native-audio-zones.mjs.
// Incorporates E5-32 verified parity fixes:
//   1. mapEfxToWebAudio() clamps derived ConvolverNode wet/early/dry gains into [0, 1]
//      (prevents clipping on RT_underWater=2.2656, RT_bathRoom=1.0464, RT_sewerPipe=1.0464).
//   2. FOOTSTEP_BUS_HEADROOM = 0.8 scales impact_gain > 1.0 surfaces (grate=1.12, metal=1.05)
//      so peak jittered volume stays <= 0.9856 < 1.0 with full dynamic contrast.
//   3. createFootstepResolver() evaluates match_priority (prefix then token, minus excludes)
//      before falling back to global prefix_lookup (e.g. dirt_sand_cracked.dds -> sand).

export const DEFAULT_PRESET_GAIN = 0.32;
export const DEFAULT_WET_BUS_CAP = 1.0;
export const FOOTSTEP_BUS_HEADROOM = 0.8;

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function ownProp(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function readFinite(obj, key, fallback) {
  if (!Object.hasOwn(obj, key)) return fallback;
  const v = obj[key];
  return isFiniteNum(v) ? v : fallback;
}

function clamp(v, lo, hi) {
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v;
}

function safeString(value) {
  if (typeof value === 'symbol') return '';
  try {
    return String(value ?? '');
  } catch {
    return '';
  }
}

const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

function isArrayIndexKey(key) {
  return ARRAY_INDEX_RE.test(key) && Number(key) < 0xffffffff;
}

function cloneStringArray(val) {
  if (!Array.isArray(val)) return Object.freeze([]);
  const out = [];
  for (const key of Object.keys(val)) {
    if (!isArrayIndexKey(key)) continue;
    const item = val[key];
    if (typeof item === 'string') out.push(item);
  }
  return Object.freeze(out);
}

function cloneLowerStringArray(val) {
  if (!Array.isArray(val)) return Object.freeze([]);
  const out = [];
  for (const key of Object.keys(val)) {
    if (!isArrayIndexKey(key)) continue;
    const item = val[key];
    if (typeof item === 'string') out.push(item.toLowerCase());
  }
  return Object.freeze(out);
}

function snapshotSurfaceClass(cls) {
  if (!isPlainObject(cls)) return cls;
  const out = Object.create(null);
  for (const key of ['acoustic_class', 'swg_sample_token', 'steam_audio_material', 'swg_sample_wav_count']) {
    if (Object.hasOwn(cls, key)) out[key] = cls[key];
  }
  if (Object.hasOwn(cls, 'exclude_substrings')) out.exclude_substrings = cloneLowerStringArray(cls.exclude_substrings);
  if (Object.hasOwn(cls, 'texture_prefixes')) out.texture_prefixes = cloneLowerStringArray(cls.texture_prefixes);
  if (Object.hasOwn(cls, 'token_patterns')) out.token_patterns = cloneLowerStringArray(cls.token_patterns);
  if (Object.hasOwn(cls, 'acoustic_material')) {
    const rawMat = cls.acoustic_material;
    if (isPlainObject(rawMat)) {
      const mat = Object.create(null);
      for (const key of ['pitch_jitter', 'impact_gain', 'lowpass_hz']) {
        if (Object.hasOwn(rawMat, key)) mat[key] = rawMat[key];
      }
      out.acoustic_material = Object.freeze(mat);
    } else {
      out.acoustic_material = rawMat;
    }
  }
  return Object.freeze(out);
}

/**
 * Normalize a texture path to its lowercase basename without extension.
 *
 * @param {string} texturePath
 * @returns {string}
 */
export function normalizeTextureBasename(texturePath) {
  const str = safeString(texturePath);
  const slash = Math.max(str.lastIndexOf('/'), str.lastIndexOf('\\'));
  let base = slash >= 0 ? str.slice(slash + 1) : str;
  const dot = base.lastIndexOf('.');
  if (dot >= 0) base = base.slice(0, dot);
  return base.toLowerCase();
}

/**
 * Derive WebAudio ConvolverNode wet/dry/early/filter parameters from OpenAL EFX.
 * OpenAL allows lateReverbGain up to 10.0 (modulated by preset master gain = 0.32).
 * Clamps linear wet/early/dry gains to prevent downstream bus clipping.
 *
 * @param {object} efx
 * @param {number} [presetGain=0.32]
 * @param {number} [wetBusCap=1.0]
 */
export function mapEfxToWebAudio(
  efx,
  presetGain = DEFAULT_PRESET_GAIN,
  wetBusCap = DEFAULT_WET_BUS_CAP
) {
  const src = isPlainObject(efx) ? efx : {};
  const g = isFiniteNum(presetGain) ? clamp(presetGain, 0.0, 1.0) : DEFAULT_PRESET_GAIN;
  const cap = isFiniteNum(wetBusCap) ? Math.max(0.0, wetBusCap) : DEFAULT_WET_BUS_CAP;

  const rawEarly = g * readFinite(src, 'reflectionsGain', 0.0);
  const rawLate = g * readFinite(src, 'lateReverbGain', 0.0);
  const rawTotalWetSum = rawEarly + rawLate;
  const rawTotalWet = isFiniteNum(rawTotalWetSum)
    ? rawTotalWetSum
    : (Number.isNaN(rawTotalWetSum) ? 0.0 : (rawTotalWetSum > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE));

  const wetGain = clamp(rawLate, 0.0, cap);
  const earlyGain = clamp(rawEarly, 0.0, cap);
  // Energy-preserving dry attenuation (keeps dry strong for intelligible dialogue/SFX)
  const dryGain = clamp(1.0 - 0.35 * Math.min(Math.max(rawLate, 0.0), 1.0), 0.35, 1.0);
  const hfGain = clamp(readFinite(src, 'gainHF', 1.0), 0.001, 1.0);
  // Map OpenAL gainHF [0.001, 1.0] to a musical lowpass cutoff [800 Hz, 20000 Hz]
  const lowpassHz = 800.0 * Math.pow(20000.0 / 800.0, hfGain);
  const decayTime = clamp(readFinite(src, 'decayTime', 1.0), 0.1, 20.0);

  return {
    decayTime,
    density: clamp(readFinite(src, 'density', 1.0), 0.0, 1.0),
    diffusion: clamp(readFinite(src, 'diffusion', 1.0), 0.0, 1.0),
    earlyGain,
    wetGain,
    dryGain,
    rawEarlyGain: rawEarly,
    rawLateGain: rawLate,
    rawTotalWet,
    clippedLate: rawLate > cap,
    lowpassHz,
    airAbsorptionGainHF: clamp(readFinite(src, 'airAbsorptionGainHF', 0.994), 0.892, 1.0),
    roomRolloffFactor: clamp(readFinite(src, 'roomRolloffFactor', 0.0), 0.0, 10.0),
  };
}

/**
 * Resolve footstep sounds by surface.
 * Checks match_priority (prefix then token, honoring exclude_substrings) before
 * falling back to global prefix_lookup.
 *
 * @param {object} footstepMap
 */
export function createFootstepResolver(footstepMap) {
  const fm = isPlainObject(footstepMap) ? footstepMap : {};
  const rawPriority = ownProp(fm, 'match_priority');
  const priority = cloneStringArray(rawPriority);
  const rawClasses = ownProp(fm, 'surface_classes');
  const classes = Object.create(null);
  if (isPlainObject(rawClasses)) {
    for (const [clsName, clsVal] of Object.entries(rawClasses)) {
      classes[clsName.toLowerCase()] = snapshotSurfaceClass(clsVal);
    }
  }
  Object.freeze(classes);
  const rawFallback = ownProp(fm, 'fallback_surface');
  const fallback = typeof rawFallback === 'string' ? rawFallback : 'stone';
  const fallbackKey = fallback.toLowerCase();
  const rawAliases = ownProp(fm, 'interior_iff_surface_aliases');
  const aliases = Object.create(null);
  if (isPlainObject(rawAliases)) {
    for (const [k, v] of Object.entries(rawAliases)) {
      if (typeof v === 'string') aliases[k.toLowerCase()] = v.toLowerCase();
    }
  }
  Object.freeze(aliases);
  const rawPrefixLookup = ownProp(fm, 'prefix_lookup');
  const prefixMap = Object.create(null);
  if (isPlainObject(rawPrefixLookup)) {
    for (const [pfx, clsName] of Object.entries(rawPrefixLookup)) {
      const lp = pfx.toLowerCase();
      if (lp.length > 0 && typeof clsName === 'string' && clsName.length > 0) {
        prefixMap[lp] = clsName.toLowerCase();
      }
    }
  }
  const prefixEntries = Object.entries(prefixMap).sort((a, b) => b[0].length - a[0].length);
  const compiledPriority = [];
  for (const clsName of priority) {
    const clsKey = clsName.toLowerCase();
    if (!Object.hasOwn(classes, clsKey)) continue;
    const cls = classes[clsKey];
    if (!isPlainObject(cls)) continue;
    const rawEx = ownProp(cls, 'exclude_substrings');
    const rawPfx = ownProp(cls, 'texture_prefixes');
    const rawTok = ownProp(cls, 'token_patterns');
    compiledPriority.push({
      clsKey,
      excludes: Array.isArray(rawEx) ? rawEx.filter((ex) => ex.length > 0) : [],
      prefixes: Array.isArray(rawPfx) ? rawPfx.filter((pfx) => pfx.length > 0) : [],
      tokens: Array.isArray(rawTok) ? rawTok.filter((tok) => tok.length > 0) : [],
    });
  }
  const compiledPrefixEntries = [];
  for (const [pfx, clsKey] of prefixEntries) {
    const cls = Object.hasOwn(classes, clsKey) ? classes[clsKey] : null;
    if (!isPlainObject(cls)) continue;
    const rawEx = ownProp(cls, 'exclude_substrings');
    compiledPrefixEntries.push({
      pfx,
      clsKey,
      excludes: Array.isArray(rawEx) ? rawEx.filter((ex) => ex.length > 0) : [],
    });
  }

  function resolveTexture(texturePath) {
    const base = normalizeTextureBasename(texturePath);
    if (!base) return { surface: fallback, matchedBy: 'empty-fallback' };

    // 1. Priority-ordered match: per class in match_priority, skip excluded, check prefix then token.
    priorityLoop: for (let i = 0; i < compiledPriority.length; i++) {
      const entry = compiledPriority[i];
      const { excludes, prefixes, tokens } = entry;
      for (let j = 0; j < excludes.length; j++) {
        if (base.includes(excludes[j])) continue priorityLoop;
      }
      for (let j = 0; j < prefixes.length; j++) {
        if (base.startsWith(prefixes[j])) {
          return { surface: entry.clsKey, matchedBy: `prefix:${prefixes[j]}` };
        }
      }
      for (let j = 0; j < tokens.length; j++) {
        if (base.includes(tokens[j])) {
          return { surface: entry.clsKey, matchedBy: `token:${tokens[j]}` };
        }
      }
    }

    // 2. Fallback scan of global prefix_lookup for prefixes outside texture_prefixes.
    prefixLoop: for (let i = 0; i < compiledPrefixEntries.length; i++) {
      const entry = compiledPrefixEntries[i];
      if (!base.startsWith(entry.pfx)) continue;
      const { excludes } = entry;
      for (let j = 0; j < excludes.length; j++) {
        if (base.includes(excludes[j])) continue prefixLoop;
      }
      return { surface: entry.clsKey, matchedBy: `prefix-fallback:${entry.pfx}` };
    }

    return { surface: fallback, matchedBy: 'fallback' };
  }

  function resolveInteriorAlias(alias) {
    const key = safeString(alias).toLowerCase().trim();
    if (Object.hasOwn(aliases, key)) return { surface: aliases[key], matchedBy: `alias:${key}` };
    if (Object.hasOwn(classes, key)) return { surface: key, matchedBy: `direct:${key}` };
    return { surface: fallback, matchedBy: 'alias-fallback' };
  }

  function sampleFootstep(
    surfaceName,
    rng = Math.random,
    velocityNorm = 1.0,
    busHeadroom = FOOTSTEP_BUS_HEADROOM
  ) {
    const cls = typeof surfaceName === 'string' && Object.hasOwn(classes, surfaceName) ? classes[surfaceName]
      : (typeof surfaceName === 'string' && Object.hasOwn(classes, surfaceName.toLowerCase()) ? classes[surfaceName.toLowerCase()]
        : (Object.hasOwn(classes, fallbackKey) ? classes[fallbackKey] : null));
    const mat = isPlainObject(cls) ? ownProp(cls, 'acoustic_material') : undefined;
    if (!isPlainObject(cls) || !isPlainObject(mat)) {
      throw new Error(`Unknown footstep surface class: ${safeString(surfaceName)}`);
    }
    const v = isFiniteNum(velocityNorm) ? clamp(velocityNorm, 0.0, 1.0) : 0.0;
    const headroom = isFiniteNum(busHeadroom) ? Math.max(0.0, busHeadroom) : FOOTSTEP_BUS_HEADROOM;

    const unitRng = () => {
      if (typeof rng !== 'function') return 0.5;
      let raw;
      try { raw = rng(); } catch { return 0.5; }
      return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.5;
    };

    const pitchJitter = Math.max(0.0, readFinite(mat, 'pitch_jitter', 0.0));
    const impactGain = Math.max(0.0, readFinite(mat, 'impact_gain', 1.0));
    const rawLowpass = readFinite(mat, 'lowpass_hz', 20000.0);
    const lowpassHz = rawLowpass > 0.0 ? rawLowpass : 20000.0;
    const rawPitch = 1.0 + (unitRng() * 2.0 - 1.0) * pitchJitter;
    const pitch = Number.isFinite(rawPitch) ? Math.max(0.01, rawPitch) : 1.0;
    const volJitter = 0.9 + unitRng() * 0.2;
    const rawVolumeProduct = impactGain * v * volJitter;
    const rawVolume = isFiniteNum(rawVolumeProduct)
      ? rawVolumeProduct
      : (Number.isNaN(rawVolumeProduct) ? 0.0 : (rawVolumeProduct > 0 ? Number.MAX_VALUE : 0.0));
    const scaledVolume = headroom === 0.0 ? 0.0 : rawVolumeProduct * headroom;
    const volume = clamp(scaledVolume, 0.0, 1.0);
    const rawWavCount = ownProp(cls, 'swg_sample_wav_count');
    const wavCountNum = typeof rawWavCount === 'number' && Number.isFinite(rawWavCount) ? rawWavCount : 1;
    const wavCount = Math.max(1, Math.floor(wavCountNum));
    const variantIndex = 1 + Math.min(Math.max(0, Math.floor(unitRng() * wavCount)), wavCount - 1);

    return {
      surface: ownProp(cls, 'acoustic_class'),
      sampleToken: ownProp(cls, 'swg_sample_token'),
      steamAudioMaterial: ownProp(cls, 'steam_audio_material'),
      variantIndex,
      pitch,
      volume,
      rawVolume,
      lowpassHz,
      unscaledWouldClip: rawVolume > 1.0,
      clipped: scaledVolume > 1.0,
    };
  }

  return {
    resolveTexture,
    resolveInteriorAlias,
    sampleFootstep,
    classes,
    fallback,
  };
}
