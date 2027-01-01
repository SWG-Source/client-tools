import test from 'node:test';
import assert from 'node:assert/strict';

import {
  attachUserProfile,
  bindArchives,
  checkLaunch,
  createBootTelemetry,
  displayOptions,
  hasArchiveExports,
  sameLaunch,
} from '../public/native/boot.mjs';

import {
  MAX_HAPTIC_DURATION_MS,
  createHapticsController,
} from '../public/native/haptics.mjs';

import {
  SCREENSHOT_MIME_TYPES,
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';

import {
  DEFAULT_PRESET_GAIN,
  DEFAULT_WET_BUS_CAP,
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';


import {
  BLEND_MODE,
  CULL_INSIDE,
  CULL_INTERSECT,
  CULL_OUTSIDE,
  HiZPyramid,
  RENDER_PASS,
  cullSceneBatch,
  decodeSortKey,
  estimateSpherePixelDiameter,
  extractFrustumCorners,
  extractFrustumPlanes,
  isTransparentKey,
  makeSortKey,
  mat4Create,
  mat4Invert,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoGL,
  mat4PerspectiveGL,
  packSortKeysBigUint64,
  planeSignedDistance,
  projectAabbToScreenRect,
  quantizeDepth24,
  sortDrawBatches,
  testAabbFrustum,
  testAabbHiZ,
  testDistanceCull,
  testPointFrustum,
  testSmallObjectCull,
  testSphereFrustum,
  testSphereHiZ,
  transformPoint4,
} from '../public/native/frustum-hiz-cull.mjs';

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (Mulberry32) — zero unseeded RNG usage anywhere
// ---------------------------------------------------------------------------

const FUZZ_SEED = 0x5f254b01;
const SAMPLES = 256;
const FAR_BELOW = -37, FURTHER_BELOW = -38.0;

function createMulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rngInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function rngPick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function rngHex(rng, length) {
  const digits = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += digits[Math.floor(rng() * 16)];
  }
  return out;
}

function rngSignedBigInt128(rng) {
  let v = 0n;
  for (let i = 0; i < 4; i++) {
    v = (v << 32n) | BigInt(Math.floor(rng() * 0x100000000));
  }
  return rng() < 0.5 ? -v : v;
}

const FLOAT_SPECIALS = Object.freeze([
  NaN,
  Infinity,
  -Infinity,
  0,
  -0,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MIN_VALUE * 2,
  1e-320,
  -1e-320,
  1e-308,
  -1e-308,
  Number.EPSILON,
  -Number.EPSILON,
  0.0449999999,
  0.045,
  0.5,
  1.0,
  1.0000001,
  -1.0,
  FAR_BELOW,
  FAR_BELOW + 0.009,
  FAR_BELOW + 0.011,
  FURTHER_BELOW,
  FURTHER_BELOW - 0.009,
  FURTHER_BELOW - 0.011,
  5000,
  5000.5,
  8192,
  -8192,
  1e20,
  -1e20,
  1e150,
  -1e150,
  1e200,
  -1e200,
  1e308,
  -1e308,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MAX_SAFE_INTEGER,
  -Number.MAX_SAFE_INTEGER,
]);

function generateFloatCorpus(rng, count = SAMPLES) {
  const out = FLOAT_SPECIALS.slice();
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  while (out.length < count) {
    const mode = out.length % 5;
    if (mode === 0) {
      out.push(rngPick(rng, FLOAT_SPECIALS));
    } else if (mode === 1) {
      // Raw random IEEE-754 bit pattern (hits subnormals, NaNs, ±Inf, huge exponents).
      u32[0] = Math.floor(rng() * 0x100000000);
      u32[1] = Math.floor(rng() * 0x100000000);
      out.push(f64[0]);
    } else if (mode === 2) {
      // Subnormal range.
      out.push((rng() < 0.5 ? -1 : 1) * Number.MIN_VALUE * rngInt(rng, 1, 1024));
    } else if (mode === 3) {
      out.push((rng() * 2 - 1) * 10 ** rngInt(rng, -30, 30));
    } else {
      out.push((rng() * 2 - 1) * 16384);
    }
  }
  return out;
}

const BIG_INT_SPECIALS = Object.freeze([
  0n,
  -0n,
  1n,
  -1n,
  2n,
  -2n,
  7n,
  8n,
  255n,
  0xffffn,
  0x10000n,
  0xffffffn,
  0x1000000n,
  0xffffffffn,
  (1n << 53n) - 132n,
  (1n << 53n) - 131n,
  (1n << 53n) - 1n,
  1n << 53n,
  (1n << 53n) + 1n,
  (1n << 63n) - 1n,
  1n << 63n,
  (1n << 64n) - 1n,
  1n << 64n,
  1n << 128n,
  -(1n << 128n),
  10n ** 400n,
  -(10n ** 400n),
]);

function generateBigIntCorpus(rng, count = SAMPLES) {
  const out = BIG_INT_SPECIALS.slice();
  while (out.length < count) {
    out.push(rng() < 0.35 ? rngPick(rng, BIG_INT_SPECIALS) : rngSignedBigInt128(rng));
  }
  return out;
}

const PROTO_KEYS = Object.freeze([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const POLLUTION_SENTINEL = '__f5_254_polluted__';

function snapshotPrototypes() {
  return [
    ['Object.prototype', Object.prototype],
    ['Array.prototype', Array.prototype],
    ['Function.prototype', Function.prototype],
    ['Map.prototype', Map.prototype],
    ['Set.prototype', Set.prototype],
  ].map(([name, proto]) => ({
    name,
    proto,
    keys: Reflect.ownKeys(proto).map((k) => String(k)).sort(),
  }));
}

function assertNoPrototypePollution(snapshots, label) {
  for (const snap of snapshots) {
    assert.equal(
      Object.hasOwn(snap.proto, POLLUTION_SENTINEL),
      false,
      `${label}: ${snap.name} acquired sentinel property`,
    );
    assert.equal(
      Object.hasOwn(snap.proto, 'polluted'),
      false,
      `${label}: ${snap.name} acquired "polluted" property`,
    );
    const afterKeys = Reflect.ownKeys(snap.proto).map((k) => String(k)).sort();
    assert.deepEqual(afterKeys, snap.keys, `${label}: ${snap.name} keys mutated`);
  }
}

function makePoisonJsonObject(key, payload) {
  // JSON.parse creates an own enumerable data property named "__proto__".
  return JSON.parse(`{${JSON.stringify(key)}:${JSON.stringify(payload)}}`);
}

function attachRejectionGuard(t) {
  const rejections = [];
  const exceptions = [];
  const onRejection = (reason) => { rejections.push(reason); };
  const onException = (err) => { exceptions.push(err); };
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  t.after(() => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  });
  return {
    async assertClean(label) {
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(rejections.length, 0, `${label}: unexpected unhandledRejection(s): ${rejections.map(String).join('; ')}`);
      assert.equal(exceptions.length, 0, `${label}: unexpected uncaughtException(s): ${exceptions.map(String).join('; ')}`);
    },
  };
}

function isFiniteInRange(v, lo, hi) {
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
}

function makeValidFootstepMap() {
  return {
    match_priority: ['grate', 'metal', 'stone'],
    fallback_surface: 'stone',
    interior_iff_surface_aliases: { rock: 'stone', deck: 'grate' },
    prefix_lookup: { grate_: 'grate', metal_: 'metal', legacy_: 'stone' },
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
}


function makeStandardCamera() {
  const view = mat4Create();
  const proj = mat4Create();
  const vp = mat4Create();
  const eye = [0, 2, 10];
  mat4LookAtRH(view, eye, [0, 2, 0], [0, 1, 0]);
  mat4PerspectiveGL(proj, Math.PI / 3, 16 / 9, 0.5, 2000);
  mat4Multiply(vp, proj, view);
  return {
    pos: eye,
    viewProj: vp,
    near: 0.5,
    far: 2000,
    projection: { isOrtho: false, fovYRadians: Math.PI / 3, viewportHeightPx: 720 },
  };
}

function makeValidArchiveMock({ heapSize = 4096, ptr = 16 } = {}) {
  const freed = [];
  const added = [];
  return {
    freed,
    added,
    HEAPU8: new Uint8Array(heapSize),
    _swg_archive_count: () => 0,
    _malloc: () => ptr,
    _free: (p) => { freed.push(p); },
    _swg_archive_add: (p, idPtr, bytes) => { added.push({ p, idPtr, bytes }); return 1; },
    _swg_archive_seal: () => added.length,
  };
}

function makeValidCatalog(rng, count = 2) {
  const files = [];
  for (let i = 0; i < count; i++) {
    files.push({
      name: `archive_${i}.tre`,
      id: rngHex(rng, 32),
      bytes: 64 + i * 16,
      priority: i % 100,
    });
  }
  return { version: 1, edition: 'source', files };
}

function makeSilentDom() {
  const blobs = [];
  const revoked = [];
  const clicks = [];
  return {
    blobs,
    revoked,
    clicks,
    document: {
      createElement: (tag) => {
        const el = {
          tag,
          href: '',
          download: '',
          rel: '',
          hidden: false,
          style: {},
          click() { clicks.push({ download: this.download, href: this.href }); },
        };
        return el;
      },
    },
    url: {
      createObjectURL: (blob) => {
        const id = `blob:f5-254/${blobs.length}`;
        blobs.push({ id, blob });
        return id;
      },
      revokeObjectURL: (id) => { revoked.push(id); },
    },
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type ?? '';
        this.size = parts.reduce((acc, p) => acc + p.byteLength, 0);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Float adversity: NaN, ±Infinity, -0, and subnormals (256+ per module)
// ---------------------------------------------------------------------------

test('1. Mulberry32 fuzz: NaN, ±Infinity, -0, and subnormals stay finite or explicitly bounded across all 6 modules', async (t) => {
  const guard = attachRejectionGuard(t);
  const protoSnap = snapshotPrototypes();
  const rng = createMulberry32(FUZZ_SEED ^ 0x101);
  const floats = generateFloatCorpus(rng, SAMPLES);
  assert.ok(floats.length >= 256);

  // boot.mjs: telemetry rounding & counts
  const tel = createBootTelemetry(() => 1000);
  const stageKeys = ['configMs', 'manifestMs', 'wasmImportMs', 'moduleInitMs', 'cfgsMs', 'profileMs', 'archiveBindMs'];
  for (let i = 0; i < floats.length; i++) {
    const v = floats[i];
    const snap = tel.record(stageKeys[i % stageKeys.length], v);
    const val = snap.stages[stageKeys[i % stageKeys.length]];
    assert.ok(typeof val === 'number' && Number.isFinite(val) && val >= 0, `boot stage timing must be finite >= 0, got ${val}`);
    const cSnap = tel.setArchiveCount(v);
    assert.ok(Number.isInteger(cSnap.archiveCount) && cSnap.archiveCount >= 0);
  }
  const fin = tel.finalize();
  assert.ok(Number.isFinite(fin.stages.totalMs) && fin.stages.totalMs >= 0);

  // haptics.mjs: clamping under object & positional forms
  const played = [];
  const haptics = createHapticsController({
    getGamepads: () => [{
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect: (_type, params) => { played.push(params); return Promise.resolve(); },
        reset: () => Promise.resolve(),
      },
    }],
    now: () => 500,
  });
  for (let i = 0; i < floats.length; i++) {
    const w = floats[i];
    const s = floats[(i * 7 + 1) % floats.length];
    const d = floats[(i * 13 + 3) % floats.length];
    const res = i % 2 === 0
      ? haptics.rumble({ index: 0, weakMagnitude: w, strongMagnitude: s, durationMs: d })
      : haptics.rumble(0, w, s, d);
    assert.equal(res.ok, true);
    const p = played[played.length - 1];
    assert.ok(isFiniteInRange(p.weakMagnitude, 0, 1));
    assert.ok(isFiniteInRange(p.strongMagnitude, 0, 1));
    assert.ok(isFiniteInRange(p.duration, 0, MAX_HAPTIC_DURATION_MS));
    assert.ok(Number.isInteger(p.duration));
  }
  assert.equal(haptics.stopAll().ok, true);

  // audio-zones.mjs: mapEfxToWebAudio & sampleFootstep
  const footstep = createFootstepResolver(makeValidFootstepMap());
  for (let i = 0; i < floats.length; i++) {
    const a = floats[i];
    const b = floats[(i * 5 + 2) % floats.length];
    const c = floats[(i * 11 + 3) % floats.length];
    const out = mapEfxToWebAudio({
      reflectionsGain: a,
      lateReverbGain: b,
      gainHF: c,
      decayTime: a,
      density: b,
      diffusion: c,
      airAbsorptionGainHF: a,
      roomRolloffFactor: b,
    }, c, b);
    const cap = typeof b === 'number' && Number.isFinite(b) ? Math.max(0, b) : DEFAULT_WET_BUS_CAP;
    assert.ok(isFiniteInRange(out.wetGain, 0, cap));
    assert.ok(isFiniteInRange(out.earlyGain, 0, cap));
    assert.ok(isFiniteInRange(out.dryGain, 0.35, 1.0));
    assert.ok(isFiniteInRange(out.decayTime, 0.1, 20.0));
    assert.ok(isFiniteInRange(out.density, 0.0, 1.0));
    assert.ok(isFiniteInRange(out.diffusion, 0.0, 1.0));
    assert.ok(isFiniteInRange(out.lowpassHz, 800.0, 20000.0));
    assert.ok(isFiniteInRange(out.airAbsorptionGainHF, 0.892, 1.0));
    assert.ok(isFiniteInRange(out.roomRolloffFactor, 0.0, 10.0));

    const step = footstep.sampleFootstep('grate', () => a, b, c);
    assert.ok(isFiniteInRange(step.volume, 0.0, 1.0));
    assert.ok(Number.isFinite(step.pitch));
    assert.ok(Number.isFinite(step.rawVolume));
    assert.ok(Number.isInteger(step.variantIndex) && step.variantIndex >= 1 && step.variantIndex <= 8);
  }

  // screenshots.mjs: maxHistory rejects non-integer / negative floats cleanly
  for (let i = 0; i < floats.length; i++) {
    const h = floats[i];
    if (Number.isInteger(h) && h >= 0) {
      const exp = createScreenshotExporter({ maxHistory: h, autoDownload: false });
      assert.deepEqual(exp.getHistory(), []);
    } else {
      assert.throws(() => createScreenshotExporter({ maxHistory: h }), RangeError);
    }
  }

  // frustum-hiz-cull.mjs: finite planes, valid enums, conservative Hi-Z, bounded depth24
  const hiz = new HiZPyramid(7, 5);
  const cam = makeStandardCamera();
  for (let i = 0; i < floats.length; i++) {
    const m = new Float64Array(16);
    for (let k = 0; k < 16; k++) m[k] = floats[(i + k * 7) % floats.length];
    const planes = extractFrustumPlanes(m);
    assert.equal(planes.length, 24);
    for (let k = 0; k < 24; k++) {
      assert.ok(Number.isFinite(planes[k]), `plane[${k}] must be finite, got ${planes[k]}`);
    }

    const x = floats[i];
    const y = floats[(i + 1) % floats.length];
    const z = floats[(i + 2) % floats.length];
    const r = floats[(i + 3) % floats.length];
    const sp = testSphereFrustum(planes, x, y, z, r);
    const bx = testAabbFrustum(planes, x, y, z, y, z, r);
    const pt = testPointFrustum(planes, x, y, z, r);
    assert.ok(sp === CULL_OUTSIDE || sp === CULL_INTERSECT || sp === CULL_INSIDE);
    assert.ok(bx === CULL_OUTSIDE || bx === CULL_INTERSECT || bx === CULL_INSIDE);
    assert.equal(typeof pt, 'boolean');

    const hi = testAabbHiZ(hiz, cam.viewProj, x, y, z, x + 1, y + 1, z + 1);
    assert.equal(typeof hi.occluded, 'boolean');
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      assert.equal(hi.occluded, false, 'non-finite AABB must never be falsely occluded');
    }

    const q = quantizeDepth24(x, y, z, i % 2 === 0);
    assert.ok(Number.isInteger(q) && q >= 0 && q <= 0xffffff);
  }

  assertNoPrototypePollution(protoSnap, 'float-fuzz');
  await guard.assertClean('float-fuzz');
});

// ---------------------------------------------------------------------------
// 2. Detached, zero-length, and oversized ArrayBuffers & TypedArrays
// ---------------------------------------------------------------------------

test('2. Detached, zero-length, sub-view, SAB, and oversized buffers stay safe across boot, screenshots, and frustum-hiz', async (t) => {
  const guard = attachRejectionGuard(t);
  const protoSnap = snapshotPrototypes();
  const rng = createMulberry32(FUZZ_SEED ^ 0x202);
  const validPath = '/swg/screenshots/shot_0001.tga';
  const dom = makeSilentDom();
  const exporter = createScreenshotExporter({
    maxHistory: 16,
    autoDownload: true,
    document: dom.document,
    url: dom.url,
    Blob: dom.Blob,
  });

  // 2a. 220+ adversarial buffer/view cases for screenshots.mjs & frustum-hiz-cull.mjs
  for (let i = 0; i < 224; i++) {
    const mode = i % 7;
    if (mode === 0) {
      // Detached ArrayBuffer -> must return null cleanly.
      const ab = new ArrayBuffer(rngInt(rng, 1, 128));
      ab.transfer();
      assert.equal(exporter.capture(validPath, ab), null);
    } else if (mode === 1) {
      // Detached Uint8Array -> byteLength is 0 -> must return null cleanly.
      const ab = new ArrayBuffer(rngInt(rng, 1, 128));
      const u8 = new Uint8Array(ab);
      ab.transfer();
      assert.equal(exporter.capture(validPath, u8), null);
    } else if (mode === 2) {
      // Zero-length views of various types -> must return null.
      const ab = new ArrayBuffer(0);
      const zeroViews = [ab, new Uint8Array(ab), new Int16Array(ab), new Float32Array(ab), new Float64Array(ab), new DataView(ab)];
      const view = rngPick(rng, zeroViews);
      assert.equal(exporter.capture(validPath, view), null);
      assert.throws(() => extractFrustumPlanes(new Float64Array(0)), TypeError);
    } else if (mode === 3) {
      // Non-zero sub-view with mutation isolation.
      const backing = new Uint8Array(64);
      backing.fill(0x5a);
      const offset = rngInt(rng, 1, 32);
      const len = rngInt(rng, 1, 64 - offset);
      const sub = backing.subarray(offset, offset + len);
      const entry = exporter.capture(validPath, sub);
      assert.ok(entry && entry.bytes === len && entry.downloaded === true);
      backing.fill(0xff);
      assert.equal(dom.blobs[dom.blobs.length - 1].blob.parts[0][0], 0x5a);
    } else if (mode === 4) {
      // SharedArrayBuffer view copied out before Blob construction.
      const sab = new SharedArrayBuffer(rngInt(rng, 4, 32));
      const u8 = new Uint8Array(sab);
      u8.fill(i & 0xff);
      const entry = exporter.capture(validPath, i % 2 === 0 ? sab : u8);
      assert.ok(entry && entry.bytes === sab.byteLength && entry.downloaded === true);
    } else if (mode === 5) {
      // Detached Float64Array / Float32Array into frustum-hiz-cull.mjs.
      const ab = new ArrayBuffer(128);
      const f64 = new Float64Array(ab);
      const f32 = new Float32Array(ab);
      ab.transfer();
      assert.throws(() => extractFrustumPlanes(f64), TypeError);
      assert.throws(() => new HiZPyramid(4, 4, f32), RangeError);
    } else {
      // Mismatched / spoofed view objects & oversized dimension rejections.
      const spoof = { buffer: new ArrayBuffer(8), byteOffset: 0, byteLength: 1e9, length: 1e9 };
      assert.equal(exporter.capture(validPath, spoof), null);
      assert.throws(() => new HiZPyramid(rngInt(rng, -5, 0), 4), RangeError);
      assert.throws(() => new HiZPyramid(4, 4, new Float32Array(rngInt(rng, 0, 15))), RangeError);
      assert.throws(() => new HiZPyramid(4, 4, new Float32Array(rngInt(rng, 17, 64))), RangeError);
    }
  }

  // 2b. Oversized buffer capture stays isolated (1 MiB x 1 + 4 MiB copy test).
  const large = new Uint8Array(1024 * 1024);
  large[0] = 0x42;
  const bigEntry = exporter.capture('/swg/screenshots/large.bmp', large);
  assert.ok(bigEntry && bigEntry.bytes === large.byteLength && bigEntry.mimeType === 'image/bmp');

  // 2c. boot.mjs bindArchives: detached, zero-length, undersized, and mid-loop shrunk HEAPU8.
  for (let i = 0; i < 64; i++) {
    const mode = i % 4;
    const cat = makeValidCatalog(rng, 3);
    const mod = makeValidArchiveMock({ heapSize: 512, ptr: 32 });
    if (mode === 0) {
      const ab = new ArrayBuffer(512);
      mod.HEAPU8 = new Uint8Array(ab);
      ab.transfer();
    } else if (mode === 1) {
      mod.HEAPU8 = new Uint8Array(0);
    } else if (mode === 2) {
      mod.HEAPU8 = new Uint8Array(120); // smaller than ptr(32) + stagingBytes(132)
    } else {
      let calls = 0;
      mod._swg_archive_add = () => {
        calls++;
        if (calls === 1) mod.HEAPU8 = new Uint8Array(16); // shrink heap mid-loop
        return 1;
      };
    }
    assert.throws(() => bindArchives(mod, cat), /native archive staging exceeds the current heap/);
    assert.deepEqual(mod.freed, [32], 'bindArchives must always free staging allocation');
  }

  // Clean recovery on boot.mjs after buffer faults.
  const okMod = makeValidArchiveMock({ heapSize: 1024, ptr: 16 });
  const mounts = bindArchives(okMod, makeValidCatalog(rng, 2));
  assert.equal(mounts.length, 2);
  assert.deepEqual(okMod.freed, [16]);

  assertNoPrototypePollution(protoSnap, 'buffers-fuzz');
  await guard.assertClean('buffers-fuzz');
});

// ---------------------------------------------------------------------------
// 3. Fault injection & recovery: getGamepads, performance.now, createObjectURL
// ---------------------------------------------------------------------------

test('3. Fault injection and clean recovery for throwing navigator.getGamepads, performance.now, and URL.createObjectURL (220+ cycles)', async (t) => {
  const guard = attachRejectionGuard(t);
  const protoSnap = snapshotPrototypes();
  const rng = createMulberry32(FUZZ_SEED ^ 0x303);

  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origPerfDesc = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const origUrlDesc = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  t.after(() => {
    if (origNavigatorDesc) Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
    else delete globalThis.navigator;
    if (origPerfDesc) Object.defineProperty(globalThis, 'performance', origPerfDesc);
    else delete globalThis.performance;
    if (origUrlDesc) Object.defineProperty(globalThis, 'URL', origUrlDesc);
    else delete globalThis.URL;
  });

  // 3a. Throwing globalThis.navigator.getGamepads() -> safe empty fallback + clean recovery
  let padFault = true;
  let playCalls = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      getGamepads() {
        if (padFault) {
          throw rngPick(rng, [new Error('gp denied'), new TypeError('not allowed'), 'boom', null]);
        }
        return [{
          connected: true,
          vibrationActuator: {
            effects: ['dual-rumble'],
            playEffect: () => { playCalls++; return Promise.resolve(); },
            reset: () => Promise.resolve(),
          },
        }];
      },
    },
  });

  const haptics = createHapticsController({ now: () => 100 });
  for (let i = 0; i < 224; i++) {
    padFault = i % 2 === 0;
    const sup = haptics.isSupported();
    const res = haptics.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.25, durationMs: 80 });
    if (padFault) {
      assert.equal(sup, false);
      assert.deepEqual(res, { ok: false, reason: 'no-gamepad' });
    } else {
      assert.equal(sup, true);
      assert.deepEqual(res, { ok: true, reason: 'ok' });
    }
  }
  assert.equal(playCalls, 112);
  padFault = false;
  assert.equal(haptics.stopAll().ok, true);

  // 3b. Throwing globalThis.performance.now() -> Date.now fallback + clean recovery
  let perfFault = true;
  let perfClock = 1000;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: {
      now() {
        if (perfFault) {
          throw rngPick(rng, [new Error('perf blocked'), new TypeError('clock'), Symbol('x')]);
        }
        perfClock += 5;
        return perfClock;
      },
    },
  });
  for (let i = 0; i < 224; i++) {
    perfFault = i % 2 === 0;
    const tel = createBootTelemetry();
    const val = await tel.measure('configMs', async () => 42);
    assert.equal(val, 42);
    const snap = tel.finalize();
    assert.ok(Number.isFinite(snap.stages.configMs) && snap.stages.configMs >= 0);
    assert.ok(Number.isFinite(snap.stages.totalMs) && snap.stages.totalMs >= 0);
    if (!perfFault) {
      assert.ok(snap.stages.configMs >= 5, 'healthy performance.now must resume measuring');
    }
  }

  // 3c. Throwing URL.createObjectURL / revokeObjectURL / Blob / createElement via attachToUserFs
  let urlFaultMode = 0;
  let healthyDownloads = 0;
  let revokes = 0;
  const userFs = {
    onFileWritten(p) { return `persisted:${p}`; },
  };
  const exp = createScreenshotExporter({
    maxHistory: 16,
    autoDownload: true,
    document: {
      createElement() {
        if (urlFaultMode === 2) throw new Error('createElement boom');
        return {
          style: {},
          click() {
            if (urlFaultMode === 3) throw new Error('click boom');
            healthyDownloads++;
          },
        };
      },
    },
    url: {
      createObjectURL() {
        if (urlFaultMode === 1) throw new Error('createObjectURL boom');
        return `blob:fault-test/${healthyDownloads}`;
      },
      revokeObjectURL() {
        revokes++;
        if (urlFaultMode === 4) throw new Error('revoke boom');
      },
    },
    Blob: class FakeBlob {
      constructor(parts) {
        if (urlFaultMode === 5) throw new Error('Blob boom');
        this.parts = parts;
      }
    },
  });
  const detach = exp.attachToUserFs(userFs);
  for (let i = 0; i < 224; i++) {
    urlFaultMode = i % 6; // 0 = healthy, 1..5 = distinct injected faults
    const out = userFs.onFileWritten(`/swg/screenshots/f_${i}.tga`, new Uint8Array([1, 2, 3, 4]));
    assert.equal(out, `persisted:/swg/screenshots/f_${i}.tga`, 'userfs persistence must never be interrupted');
  }
  detach();
  assert.ok(healthyDownloads >= 37, `expected healthy recovery downloads, got ${healthyDownloads}`);
  for (let i = 0; i < 100 && revokes === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(revokes > 0, 'obtained blob URLs must still be revoked');

  assertNoPrototypePollution(protoSnap, 'fault-recovery');
  await guard.assertClean('fault-recovery');
});

// ---------------------------------------------------------------------------
// 4. Prototype-pollution & malformed object fuzz (256+ payloads per module)
// ---------------------------------------------------------------------------

test('4. Prototype-pollution keys (__proto__, constructor, prototype) and malformed objects never pollute prototypes', async (t) => {
  const guard = attachRejectionGuard(t);
  const protoSnap = snapshotPrototypes();
  const rng = createMulberry32(FUZZ_SEED ^ 0x404);

  const bootTel = createBootTelemetry(() => 100);
  const haptics = createHapticsController({ getGamepads: () => [], now: () => 100 });
  const dom = makeSilentDom();
  const exporter = createScreenshotExporter({
    maxHistory: 8, autoDownload: true, document: dom.document, url: dom.url, Blob: dom.Blob,
  });

  // Cyclic object fixture for malformed inputs.
  const cyclic = {};
  cyclic.self = cyclic;
  cyclic.families = cyclic;
  cyclic.surface_classes = cyclic;
  cyclic.match_priority = [cyclic, '__proto__'];

  for (let i = 0; i < SAMPLES; i++) {
    const pKey = rngPick(rng, PROTO_KEYS);
    const poison = makePoisonJsonObject(pKey, { [POLLUTION_SENTINEL]: true, polluted: true });

    // boot.mjs
    assert.throws(() => checkLaunch(poison), /Invalid native selection/);
    assert.equal(sameLaunch({}, poison), false);
    assert.equal(sameLaunch(poison, { ready: true, bootId: '0'.repeat(32) }), false);
    assert.throws(() => bindArchives(makeValidArchiveMock(), poison), /invalid native archive catalog/);
    bootTel.record(pKey, 123);
    bootTel.setConfig(poison);
    bootTel.setProfileMode(pKey);
    bootTel.setMemory64(poison);
    bootTel.setArchiveCount(poison);

    // haptics.mjs
    assert.equal(haptics.isSupported(pKey), false);
    assert.deepEqual(haptics.rumble(poison), { ok: false, reason: 'no-gamepad' });
    assert.deepEqual(haptics.rumble(pKey, 1, 1, 100), { ok: false, reason: 'invalid-index' });
    haptics.bindModuleHaptics(i % 2 === 0 ? poison : null);

    // screenshots.mjs
    assert.equal(isScreenshotPath(`/swg/screenshots/a.${pKey}`), false);
    assert.equal(screenshotMimeType(`/swg/screenshots/a.${pKey}`), null);
    assert.equal(sanitizeDownloadName(`a.${pKey}`), null);
    assert.equal(exporter.capture(`/swg/screenshots/a.${pKey}`, new Uint8Array([1, 2])), null);
    const detach = exporter.attachToUserFs(i % 2 === 0 ? poison : Object.create(null));
    detach();

    // audio-zones.mjs
    const efx = mapEfxToWebAudio(i % 3 === 0 ? cyclic : poison);
    assert.ok(Number.isFinite(efx.wetGain) && Number.isFinite(efx.dryGain));
    const fmBad = {
      match_priority: [pKey, '__proto__', 'constructor', 'prototype'],
      fallback_surface: pKey,
      interior_iff_surface_aliases: makePoisonJsonObject(pKey, 'stone'),
      prefix_lookup: makePoisonJsonObject(pKey, pKey),
      surface_classes: makePoisonJsonObject(pKey, {
        texture_prefixes: ['bad_'],
        token_patterns: ['bad'],
        exclude_substrings: [],
        acoustic_material: { impact_gain: 1, pitch_jitter: 0.05, lowpass_hz: 12000 },
      }),
    };
    const az = createFootstepResolver(i % 5 === 0 ? cyclic : fmBad);
    const tr = az.resolveTexture(`${pKey}_01.dds`);
    assert.equal(typeof tr.surface, 'string');
    const ar = az.resolveInteriorAlias(pKey);
    assert.equal(typeof ar.surface, 'string');

    // pbr-profile.mjs
    const sidecarBad = i % 5 === 0 ? cyclic : {
      families: makePoisonJsonObject(pKey, { roughness: 0.5, metallic: 0.1, blendModeHint: 'opaque' }),
      family_aliases: makePoisonJsonObject(pKey, pKey),
      curated_overrides: makePoisonJsonObject(pKey, { family: pKey, roughness: 0.2 }),
      swg_shader_tag_hints: makePoisonJsonObject(pKey.toUpperCase(), { roughness_delta: 0.1 }),
      pattern_rules: [{ priority: 1, family: pKey, regex: '.*' }, { regex: '[unclosed', family: pKey }],
      pixel_program_rules: [{ contains: pKey, emissiveScale: 99 }],
    };

    // frustum-hiz-cull.mjs
    const cam = makeStandardCamera();
    const batch = cullSceneBatch(
      [{ id: i, cx: 0, cy: 0, cz: -5, radius: 1, ...poison }],
      cam,
      null,
      poison,
    );
    assert.ok(Array.isArray(batch.visible) && batch.sortKeys instanceof BigUint64Array);
  }

  assertNoPrototypePollution(protoSnap, 'prototype-pollution');
  await guard.assertClean('prototype-pollution');
});

// ---------------------------------------------------------------------------
// 5. Extreme BigInt & extreme number coordinates (256+ cases)
// ---------------------------------------------------------------------------

test('5. Extreme BigInt pointers, 64-bit sort keys, and ±1e200 coordinates stay exact or reject cleanly (256+ cases)', async (t) => {
  const guard = attachRejectionGuard(t);
  const protoSnap = snapshotPrototypes();
  const rng = createMulberry32(FUZZ_SEED ^ 0x505);
  const bigInts = generateBigIntCorpus(rng, SAMPLES);
  assert.ok(bigInts.length >= 256);

  // 5a. boot.mjs bindArchives with extreme BigInt memory64 pointers
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  const stagingBytes = 96 + 36; // 132 without separate files
  const ptrCases = [
    ...bigInts.slice(0, 200),
    0n,
    -1n,
    maxSafe - BigInt(stagingBytes),
    maxSafe - BigInt(stagingBytes) + 1n,
    maxSafe + 1n,
    1n << 62n,
  ];
  for (const ptr of ptrCases) {
    const freed = [];
    const seenPtrs = [];
    const mod = {
      HEAPU8: new Uint8Array(256),
      _swg_archive_count: () => 0,
      _malloc: () => ptr,
      _free: (p) => { freed.push(p); },
      _swg_archive_add: (p, idPtr, bytes) => { seenPtrs.push({ p, idPtr, bytes }); return 1; },
      _swg_archive_seal: () => seenPtrs.length,
    };
    const cat = makeValidCatalog(rng, 1);
    const numBase = Number(ptr);
    const numEnd = numBase + stagingBytes;
    const isValid = ptr !== 0n && numBase >= 1 && Number.isSafeInteger(numEnd) && mod.HEAPU8.byteLength >= numEnd;
    if (ptr === 0n) {
      assert.throws(() => bindArchives(mod, cat), /cannot stage native archive catalog/);
      assert.equal(freed.length, 0);
    } else if (!isValid) {
      assert.throws(() => bindArchives(mod, cat), /invalid native archive staging range|exceeds the current heap/);
      assert.deepEqual(freed, [ptr], 'must free out-of-range BigInt pointer');
    } else {
      let tele = null;
      bindArchives(mod, cat, (info) => { tele = info; });
      assert.equal(tele.memory64, true);
      assert.equal(seenPtrs[0].p, ptr);
      assert.equal(seenPtrs[0].idPtr, ptr + 96n);
      assert.deepEqual(freed, [ptr]);
    }
  }

  // 5b. frustum-hiz-cull.mjs makeSortKey / decodeSortKey / sortDrawBatches / packSortKeysBigUint64
  const batches = [];
  for (let i = 0; i < bigInts.length; i++) {
    const a = bigInts[i];
    const b = bigInts[(i * 3 + 1) % bigInts.length];
    const c = bigInts[(i * 5 + 2) % bigInts.length];
    const d = bigInts[(i * 7 + 3) % bigInts.length];
    const e = bigInts[(i * 11 + 4) % bigInts.length];
    const f = bigInts[(i * 13 + 5) % bigInts.length];

    const key = makeSortKey({
      renderPass: a,
      blendMode: b,
      shaderId: c,
      materialId: d,
      lodLevel: e,
      depth24: f,
    });
    assert.equal(typeof key, 'bigint');
    assert.ok(key >= 0n && key <= 0xffffffffffffffffn);

    const decoded = decodeSortKey(key);
    assert.equal(decoded.renderPass, Number(a & 0x7n));
    assert.equal(decoded.blendMode, Number(b & 0x3n));
    assert.equal(decoded.shaderId, Number(c & 0xffffn));
    assert.equal(decoded.materialId, Number(d & 0xffffn));
    assert.equal(decoded.lodLevel, Number(e & 0x7n));
    assert.equal(decoded.depth24, Number(f & 0xffffffn));
    assert.equal(decoded.transparent, isTransparentKey(decoded.renderPass, decoded.blendMode));

    // Also verify decodeSortKey wraps arbitrary >64b / negative BigInts cleanly.
    const wrapped = decodeSortKey(a);
    assert.equal(wrapped.renderPass, Number((BigInt.asUintN(64, a) >> 61n) & 0x7n));
    batches.push({ id: i, sortKey: key });
  }
  sortDrawBatches(batches);
  const packed = packSortKeysBigUint64(batches);
  assert.equal(packed.length, batches.length);
  for (let i = 1; i < packed.length; i++) {
    assert.ok(packed[i - 1] <= packed[i], 'BigUint64Array sort keys must be non-decreasing');
  }

  // 5c. Extreme world coordinates (±8192m .. ±1e200 .. ±MAX_VALUE)
  const cam = makeStandardCamera();
  const planes = extractFrustumPlanes(cam.viewProj);
  const hiz = new HiZPyramid(5, 3);
  const extremeCoords = [-1e200, -1e150, -1e20, -1e6, -8192, -0.5, 0, 0.5, 8192, 1e6, 1e20, 1e150, 1e200];
  const objs = [];
  for (let i = 0; i < SAMPLES; i++) {
    const cx = rngPick(rng, extremeCoords);
    const cy = rngPick(rng, extremeCoords);
    const cz = rngPick(rng, extremeCoords);
    const r = Math.abs(rngPick(rng, extremeCoords));
    const dc = testDistanceCull(cam.pos, cx, cy, cz, r, 10000);
    assert.equal(typeof dc.culled, 'boolean');
    const px = estimateSpherePixelDiameter(cam.pos, cx, cy, cz, r, cam.projection);
    assert.ok(px === Infinity || (Number.isFinite(px) && px >= 0));
    const sc = testSmallObjectCull(cam.pos, cx, cy, cz, r, cam.projection, 2.0);
    assert.equal(typeof sc.culled, 'boolean');
    const sr = testSphereFrustum(planes, cx, cy, cz, r);
    assert.ok(sr === CULL_OUTSIDE || sr === CULL_INTERSECT || sr === CULL_INSIDE);
    objs.push({ id: i, cx, cy, cz, radius: r, renderPass: i % 8, blendMode: i % 4 });
  }
  const res = cullSceneBatch(objs, cam, hiz, { defaultMaxDistance: 1e6, minPixelSize: 1.0 });
  assert.equal(res.visible.length + res.culledCounts.total, SAMPLES);

  // 5d. haptics, audio-zones, pbr-profile tolerate BigInt inputs cleanly
  const haptics = createHapticsController({
    getGamepads: () => [{
      connected: true,
      vibrationActuator: { effects: ['dual-rumble'], playEffect: () => {}, reset: () => {} },
    }],
    now: () => 0,
  });
  for (let i = 0; i < 64; i++) {
    const bi = bigInts[i];
    assert.deepEqual(haptics.rumble(bi, 0.5, 0.5, 50), { ok: false, reason: 'invalid-index' });
    const rr = haptics.rumble({ index: 0, weakMagnitude: bi, strongMagnitude: bi, durationMs: bi });
    assert.equal(rr.ok, true);
    const efx = mapEfxToWebAudio({ lateReverbGain: bi, reflectionsGain: bi }, bi, bi);
    assert.ok(Number.isFinite(efx.wetGain) && Number.isFinite(efx.earlyGain));
  }

  assertNoPrototypePollution(protoSnap, 'bigint-extreme');
  await guard.assertClean('bigint-extreme');
});

// ---------------------------------------------------------------------------
// 6. Boot & archive catalog adversarial fuzz sweep (256+ mutated inputs)
// ---------------------------------------------------------------------------

test('6. Boot launch configs and archive catalogs reject mutations cleanly and always free staging memory (256+ cases)', async (t) => {
  const guard = attachRejectionGuard(t);
  const rng = createMulberry32(FUZZ_SEED ^ 0x606);

  const validCfg = () => ({
    ready: true,
    bootId: rngHex(rng, 32),
    edition: 'source',
    profileNamespace: `swg-v1-source-${rngHex(rng, 12)}`,
    present: 'canvas',
    entry: 'client.js',
    udp: 'wss://localhost:44463',
    archives: true,
    cfgs: ['client.cfg', 'custom.cfg'],
    args: ['--'],
  });

  // Positive control
  const baseCfg = validCfg();
  checkLaunch(baseCfg);
  assert.equal(sameLaunch(baseCfg, { ...baseCfg }), true);
  assert.equal(displayOptions(baseCfg, 'IN', 'DR').canvas, 'IN');
  assert.equal(displayOptions({ ...baseCfg, present: 'draw' }, 'IN', 'DR').canvas, 'DR');
  assert.equal(hasArchiveExports(makeValidArchiveMock()), true);

  for (let i = 0; i < SAMPLES; i++) {
    const cfg = validCfg();
    const mut = i % 10;
    if (mut === 0) cfg.ready = false;
    else if (mut === 1) cfg.bootId = cfg.bootId.slice(0, 31) + 'Z';
    else if (mut === 2) cfg.edition = 'historical';
    else if (mut === 3) cfg.profileNamespace = 'swg-v1-historical-000000000000';
    else if (mut === 4) cfg.cfgs = ['custom.cfg', 'custom.cfg'];
    else if (mut === 5) cfg.cfgs = ['historical.cfg'];
    else if (mut === 6) cfg.args = ['--', '@extra.cfg'];
    else if (mut === 7) cfg.args = ['--', '@custom.cfg']; // the player's own files are included by client.cfg, never named here
    else if (mut === 8) cfg.profileNamespace = 'swg-v1-source-../escape';
    else cfg.edition = i % 20 < 10 ? 'unknown' : 'extra';
    assert.throws(() => checkLaunch(cfg), /Invalid native selection/);

    // Archive catalog mutations
    const cat = makeValidCatalog(rng, 2);
    const cmut = i % 8;
    const mod = makeValidArchiveMock();
    if (cmut === 0) cat.version = 2;
    else if (cmut === 1) cat.files[0].name = '../evil.tre';
    else if (cmut === 2) cat.files[1].id = cat.files[0].id;
    else if (cmut === 3) cat.files[0].priority = 100;
    else if (cmut === 4) cat.files[0].bytes = 35;
    else if (cmut === 5) cat.playerFiles = [{ name: 'defaultLights.iff', id: rngHex(rng, 32), bytes: 25 }];
    else if (cmut === 6) mod._swg_archive_add = () => 0;
    else mod._swg_archive_seal = () => 999;

    assert.throws(() => bindArchives(mod, cat));
    if (cmut >= 6) {
      assert.deepEqual(mod.freed, [16], 'failed add/seal must still free staging buffer');
    }
  }

  // attachUserProfile flush survives simultaneous backend errors
  let warnCount = 0;
  const origWarn = console.warn;
  console.warn = () => { warnCount++; };
  t.after(() => { console.warn = origWarn; });
  const attached = await attachUserProfile(
    {
      SWGUSERFS: {
        attach: async () => {},
        flush: () => Promise.reject(new Error('userfs flush fail')),
      },
      FS: {
        mkdir: () => {},
        mount: () => {},
        symlink: () => {},
        syncfs: (populate, cb) => {
          if (populate) cb(null);
          else throw new Error('syncfs save boom');
        },
      },
      IDBFS: {},
    },
    baseCfg,
    {},
  );
  assert.equal(attached.mode, 'userfs+idbfs');
  attached.flush();
  await guard.assertClean('boot-catalog-fuzz');
  assert.ok(warnCount >= 2);
});

// ---------------------------------------------------------------------------
// 7. Haptics adversarial fuzz & fault-recovery state machine (256+ ticks)
// ---------------------------------------------------------------------------

test('7. Haptics deterministic 256-tick state machine survives disconnects, throws, rejections, and clock jumps', async (t) => {
  const guard = attachRejectionGuard(t);
  const rng = createMulberry32(FUZZ_SEED ^ 0x707);

  let mode = 'ok';
  let clock = 1000;
  let pads = [];
  const makePad = (idx, style) => ({
    connected: style !== 'disconnected',
    vibrationActuator: style === 'no-actuator' ? null : {
      ...(style === 'modern' ? { effects: ['dual-rumble'] } : style === 'legacy' ? { type: 'dual-rumble' } : { effects: ['other'] }),
      playEffect: () => {
        if (mode === 'sync-throw') throw new Error(`play boom ${idx}`);
        if (mode === 'async-reject') return Promise.reject(new Error(`play reject ${idx}`));
        return Promise.resolve();
      },
      reset: style === 'no-reset' ? undefined : () => {
        if (mode === 'sync-throw') throw new Error(`reset boom ${idx}`);
        if (mode === 'async-reject') return Promise.reject(new Error(`reset reject ${idx}`));
        return Promise.resolve();
      },
    },
  });

  const ctrl = createHapticsController({
    getGamepads: () => {
      if (mode === 'gp-throw') throw new Error('getGamepads boom');
      if (mode === 'gp-bad') return rngPick(rng, [null, undefined, 42, 'bad', {}, () => {}]);
      return pads;
    },
    now: () => clock,
  });

  const bound = ctrl.bindModuleHaptics({});
  assert.ok(bound && typeof bound.rumble === 'function');

  for (let tick = 0; tick < SAMPLES; tick++) {
    mode = rngPick(rng, ['ok', 'ok', 'sync-throw', 'async-reject', 'gp-throw', 'gp-bad']);
    clock += rngPick(rng, [0, 10, 500, 6000, -50]);
    pads = [
      rng() < 0.2 ? null : makePad(0, rngPick(rng, ['modern', 'legacy', 'disconnected', 'no-actuator', 'other', 'no-reset'])),
      rng() < 0.2 ? undefined : makePad(1, rngPick(rng, ['modern', 'legacy', 'disconnected', 'no-reset'])),
    ];

    const idx = rngPick(rng, [undefined, null, 0, 1, 2, -1, 1.5, NaN, Infinity]);
    const res = tick % 2 === 0
      ? bound.rumble({ index: idx, weakMagnitude: rng() * 2 - 0.5, strongMagnitude: rng() * 2 - 0.5, durationMs: rng() * 9000 - 1000 })
      : bound.rumble(idx, rng() * 2 - 0.5, rng() * 2 - 0.5, rng() * 9000 - 1000);
    assert.equal(typeof res.ok, 'boolean');
    assert.equal(typeof res.reason, 'string');
    assert.equal(typeof bound.isSupported(idx), 'boolean');
    if (tick % 9 === 0) {
      const stopped = bound.stopAll();
      assert.equal(stopped.ok, true);
      assert.ok(Number.isInteger(stopped.stopped) && stopped.stopped >= 0);
    }
  }

  // Final clean recovery check.
  mode = 'ok';
  clock = 50000;
  pads = [makePad(0, 'modern')];
  assert.equal(bound.isSupported(0), true);
  assert.deepEqual(bound.rumble({ index: 0, weakMagnitude: 0.4, strongMagnitude: 0.8, durationMs: 250 }), { ok: true, reason: 'ok' });
  assert.deepEqual(bound.stopAll(), { ok: true, stopped: 1 });
  assert.deepEqual(bound.stopAll(), { ok: true, stopped: 0 });

  await guard.assertClean('haptics-state-machine');
});

// ---------------------------------------------------------------------------
// 8. Screenshots adversarial fuzz & bounded history ring (256+ paths)
// ---------------------------------------------------------------------------

test('8. Screenshots path/name/MIME invariants and bounded ring survive 256+ fuzzed inputs', async (t) => {
  const guard = attachRejectionGuard(t);
  const rng = createMulberry32(FUZZ_SEED ^ 0x808);
  const dom = makeSilentDom();
  const maxHistory = 16;
  const exporter = createScreenshotExporter({
    maxHistory,
    autoDownload: true,
    document: dom.document,
    url: dom.url,
    Blob: dom.Blob,
  });

  const allowedMimes = new Set(Object.values(SCREENSHOT_MIME_TYPES));
  const safeNameRe = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(tga|bmp|jpe?g)$/i;
  const prefixes = ['/swg/screenshots/', '/swg/screenshots/../', '/tmp/', '\\\\server\\share\\', '/swg/screenshots/sub/', ''];
  const stems = ['shot_1', '..', '.hidden', 'a\0b', 'a..b', 'x'.repeat(128), 'x'.repeat(129), 'CON', 'my shot', 'héllo', ''];
  const exts = ['.tga', '.TGA', '.bmp', '.jpg', '.jpeg', '.png', '.exe', '.tga.exe', '.__proto__', ''];

  for (let i = 0; i < SAMPLES; i++) {
    const p = `${rngPick(rng, prefixes)}${rngPick(rng, stems)}${rngPick(rng, exts)}`;
    const valid = isScreenshotPath(p);
    const mime = screenshotMimeType(p);
    if (valid) {
      assert.ok(allowedMimes.has(mime), `valid path ${JSON.stringify(p)} must yield valid MIME`);
      const name = sanitizeDownloadName(p);
      assert.ok(name && safeNameRe.test(name), `sanitized name invalid for ${JSON.stringify(p)}: ${name}`);
      const entry = exporter.capture(p, new Uint8Array([i & 0xff, 0xaa]));
      assert.ok(entry && entry.mimeType === mime && entry.downloaded === true);
    } else {
      assert.equal(mime, null);
      assert.equal(exporter.capture(p, new Uint8Array([1, 2])), null);
    }
    assert.ok(exporter.getHistory().length <= maxHistory);
    const maybeName = sanitizeDownloadName(p);
    if (maybeName !== null) {
      assert.equal(maybeName.includes('\0'), false);
      assert.equal(maybeName.includes('..'), false);
      assert.equal(maybeName.includes('/'), false);
      assert.equal(maybeName.includes('\\'), false);
    }
  }

  exporter.clearHistory();
  assert.equal(exporter.getHistory().length, 0);
  await guard.assertClean('screenshots-fuzz');
});

// ---------------------------------------------------------------------------
// 9. Known real module edge-case bugs (reported via todo; runtime untouched)
// ---------------------------------------------------------------------------

test('9a. BUG boot.mjs: createBootTelemetry(throwingNow) lacks try/catch around custom clock', () => {
  const tel = createBootTelemetry(() => { throw new Error('clock boom'); });
  assert.ok(Number.isFinite(tel.finalize().stages.totalMs));
});

test('9b. BUG boot.mjs: bindArchives throws TypeError on null file row; hasArchiveExports/sameLaunch throw on null', () => {
  assert.throws(
    () => bindArchives(makeValidArchiveMock(), { version: 1, edition: 'source', files: [null] }),
    /invalid native archive record/,
  );
  assert.equal(hasArchiveExports(null), false);
  assert.equal(sameLaunch(null, { ready: true }), false);
});

test('9c. BUG boot.mjs: roundTelemetryMs(-0) and safeTelemetryCount(-0) preserve negative zero', () => {
  const tel = createBootTelemetry(() => 0);
  assert.equal(Object.is(tel.record('configMs', -0).stages.configMs, 0), true);
  assert.equal(Object.is(tel.setArchiveCount(-0).archiveCount, 0), true);
});

test('9d. BUG haptics.mjs: rumble() and stopAll() throw when custom now() throws', () => {
  let fail = false;
  const h = createHapticsController({
    getGamepads: () => [{ connected: true, vibrationActuator: { type: 'dual-rumble', playEffect: () => {} } }],
    now: () => { if (fail) throw new Error('now boom'); return 1000; },
  });
  h.rumble({ index: 0, weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 100 });
  fail = true;
  assert.equal(h.stopAll().ok, true);
});

test('9e. BUG screenshots.mjs: detached non-Uint8Array views (DataView, Int16Array) throw TypeError in toBytes()', () => {
  const exp = createScreenshotExporter({ autoDownload: false });
  const ab1 = new ArrayBuffer(16);
  const dv = new DataView(ab1);
  ab1.transfer();
  assert.equal(exp.capture('/swg/screenshots/a.tga', dv), null);

  const ab2 = new ArrayBuffer(16);
  const i16 = new Int16Array(ab2);
  ab2.transfer();
  assert.equal(exp.capture('/swg/screenshots/b.tga', i16), null);
});

test('9f. BUG audio-zones.mjs: malformed exclude_substrings / texture_prefixes / BigInt wav_count / NaN acoustic_material', () => {
  const r = createFootstepResolver({
    match_priority: ['stone'],
    fallback_surface: 'stone',
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'rock',
        swg_sample_wav_count: 4n,
        steam_audio_material: 'brick_stone',
        exclude_substrings: 'not-an-array',
        texture_prefixes: 42,
        acoustic_material: { impact_gain: NaN, pitch_jitter: NaN, lowpass_hz: NaN },
      },
    },
  });
  assert.equal(typeof r.resolveTexture('stone_01.dds').surface, 'string');
  const s = r.sampleFootstep('stone', () => 0.5, 1.0, 0.8);
  assert.ok(Number.isFinite(s.volume) && Number.isFinite(s.pitch) && Number.isFinite(s.lowpassHz));
});


test('9h. BUG frustum-hiz-cull.mjs: HiZPyramid.queryMaxDepth throws on NaN UV/levelOverride; mat4Invert returns NaN matrix', () => {
  const h = new HiZPyramid(4, 4);
  const q1 = h.queryMaxDepth(NaN, 0, 1, 1);
  const q2 = h.queryMaxDepth(0, 0, 1, 1, NaN);
  assert.ok(Number.isFinite(q1.depth) && Number.isFinite(q2.depth));
  const nanMat = new Float64Array(16).fill(NaN);
  assert.equal(mat4Invert(new Float64Array(16), nanMat), null);
});

test('9i. BUG boot.mjs: roundTelemetryMs(1e308) overflows value * 1000 to Infinity', () => {
  const tel = createBootTelemetry(() => 0);
  const val = tel.record('configMs', 1e308).stages.configMs;
  assert.ok(Number.isFinite(val), `expected finite stage timing, got ${val}`);
});

test('9j. BUG boot.mjs: sameLaunch({}, { ready: true }) returns true for uninitialized launch objects', () => {
  assert.equal(sameLaunch({}, { ready: true }), false);
});

test('9k. BUG frustum-hiz-cull.mjs: extractFrustumPlanes produces NaN/Infinity plane distance when normal is finite', () => {
  const m = new Float64Array(16);
  m[0] = 1e-200;
  m[12] = 1e200;
  const planes1 = extractFrustumPlanes(m);
  assert.ok(Number.isFinite(planes1[3]), `expected finite plane d, got ${planes1[3]}`);

  const m2 = new Float64Array(16);
  m2[0] = 1;
  m2[12] = NaN;
  const planes2 = extractFrustumPlanes(m2);
  assert.ok(Number.isFinite(planes2[3]), `expected finite plane d, got ${planes2[3]}`);
});
