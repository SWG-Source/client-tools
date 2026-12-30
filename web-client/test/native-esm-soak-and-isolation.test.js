import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NATIVE_DIR_URL = new URL('../public/native/', import.meta.url);
const NATIVE_DIR = fileURLToPath(NATIVE_DIR_URL);

const EXPECTED_MODULES = Object.freeze([
  'audio-zones.mjs',
  'boot.mjs',
  'frustum-hiz-cull.mjs',
  'haptics.mjs',
  'opfs-import.mjs',
  'profile-import.mjs',
  'render-graph-slots.mjs',
  'render-graph-v3.mjs',
  'render-graph-v4.mjs',
  'screenshots.mjs',
  'stock.mjs',
  'user-files.mjs',
]);

const PROTECTED_TARGETS = Object.freeze([
  ['Object.prototype', Object.prototype],
  ['Array.prototype', Array.prototype],
  ['Map.prototype', Map.prototype],
  ['Set.prototype', Set.prototype],
  ['Function.prototype', Function.prototype],
  ['String.prototype', String.prototype],
  ['Number.prototype', Number.prototype],
  ['Math', Math],
]);

const SOAK_WARMUP_ITERATIONS = 40;
const SOAK_ITERATIONS = 400;
const HEAP_GROWTH_LIMIT_WITH_GC = 16 * 1024 * 1024;
const HEAP_GROWTH_LIMIT_NO_GC = 64 * 1024 * 1024;

function listNativeModules() {
  return readdirSync(NATIVE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs'))
    .map((entry) => entry.name)
    .sort();
}

function captureDescriptorMap(target) {
  const snapshot = new Map();
  for (const key of Reflect.ownKeys(target)) {
    snapshot.set(key, Object.getOwnPropertyDescriptor(target, key));
  }
  return snapshot;
}

function captureProtectedState() {
  return {
    prototypes: PROTECTED_TARGETS.map(([name, target]) => [name, captureDescriptorMap(target)]),
    // Snapshot own keys (strings + symbols) via Reflect.ownKeys without invoking
    // lazy Node global getters (e.g., undici dispatcher symbols) on inspection.
    globalKeys: new Set(Reflect.ownKeys(globalThis)),
  };
}

function descriptorsEqual(a, b) {
  if (!a || !b) return false;
  return (
    Object.is(a.value, b.value) &&
    a.get === b.get &&
    a.set === b.set &&
    a.writable === b.writable &&
    a.enumerable === b.enumerable &&
    a.configurable === b.configurable
  );
}

function diffDescriptorMaps(label, before, after) {
  const diffs = [];
  for (const key of after.keys()) {
    if (!before.has(key)) diffs.push(`${label}: added key ${String(key)}`);
  }
  for (const key of before.keys()) {
    if (!after.has(key)) {
      diffs.push(`${label}: removed key ${String(key)}`);
    } else if (!descriptorsEqual(before.get(key), after.get(key))) {
      diffs.push(`${label}: mutated descriptor ${String(key)}`);
    }
  }
  return diffs;
}

function diffKeySets(label, before, after) {
  const diffs = [];
  for (const key of after) {
    if (!before.has(key)) diffs.push(`${label}: added key ${String(key)}`);
  }
  for (const key of before) {
    if (!after.has(key)) diffs.push(`${label}: removed key ${String(key)}`);
  }
  return diffs;
}

function collectPollutionDiffs(before, after, context) {
  const diffs = [];
  for (let i = 0; i < PROTECTED_TARGETS.length; i += 1) {
    const [name] = PROTECTED_TARGETS[i];
    diffs.push(...diffDescriptorMaps(`${context} -> ${name}`, before.prototypes[i][1], after.prototypes[i][1]));
  }
  diffs.push(...diffKeySets(`${context} -> globalThis`, before.globalKeys, after.globalKeys));
  return diffs;
}

function runFreshSubprocess(script, args = []) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--input-type=module', '-e', script, ...args],
      { encoding: 'utf8', timeout: 20000 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        resolve({ status: err ? err.code : 0, stdout, stderr });
      },
    );
  });
}

function makeSubprocessImportProbe(order) {
  return `
    const order = JSON.parse(process.argv[1]);
    const baseDirUrl = process.argv[2];
    const targets = [
      ['Object.prototype', Object.prototype],
      ['Array.prototype', Array.prototype],
      ['Map.prototype', Map.prototype],
      ['Set.prototype', Set.prototype],
      ['Function.prototype', Function.prototype],
      ['String.prototype', String.prototype],
      ['Number.prototype', Number.prototype],
      ['Math', Math],
    ];
    const snap = (obj) => {
      const m = new Map();
      for (const k of Reflect.ownKeys(obj)) m.set(k, Object.getOwnPropertyDescriptor(obj, k));
      return m;
    };
    const snapKeys = (obj) => new Set(Reflect.ownKeys(obj));
    const diffKeys = (label, before, after) => {
      const out = [];
      for (const k of after) if (!before.has(k)) out.push(label + ':+' + String(k));
      for (const k of before) if (!after.has(k)) out.push(label + ':-' + String(k));
      return out;
    };
    const same = (a, b) => a && b && Object.is(a.value, b.value) && a.get === b.get && a.set === b.set &&
      a.writable === b.writable && a.enumerable === b.enumerable && a.configurable === b.configurable;
    const diff = (label, before, after) => {
      const out = [];
      for (const k of after.keys()) if (!before.has(k)) out.push(label + ':+' + String(k));
      for (const k of before.keys()) {
        if (!after.has(k)) out.push(label + ':-' + String(k));
        else if (!same(before.get(k), after.get(k))) out.push(label + ':~' + String(k));
      }
      return out;
    };
    const rejections = [];
    const exceptions = [];
    process.on('unhandledRejection', (e) => rejections.push(String(e)));
    process.on('uncaughtException', (e) => exceptions.push(String(e)));

    const browserMissing = typeof globalThis.window === 'undefined' && typeof globalThis.document === 'undefined';
    const baseProtos = targets.map(([n, t]) => [n, snap(t)]);
    const baseGlobals = snapKeys(globalThis);
    const results = [];
    const diffs = [];

    for (const file of order) {
      const beforeP = targets.map(([n, t]) => [n, snap(t)]);
      const beforeG = snapKeys(globalThis);
      const url = new URL(file, baseDirUrl).href;
      const mod = await import(url);
      const exportKeys = Object.keys(mod);
      for (let i = 0; i < targets.length; i += 1) {
        diffs.push(...diff(file + '/' + targets[i][0], beforeP[i][1], snap(targets[i][1])));
      }
      diffs.push(...diffKeys(file + '/globalThis', beforeG, snapKeys(globalThis)));
      results.push({ file, exportCount: exportKeys.length });
    }

    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < targets.length; i += 1) {
      diffs.push(...diff('final/' + targets[i][0], baseProtos[i][1], snap(targets[i][1])));
    }
    diffs.push(...diffKeys('final/globalThis', baseGlobals, snapKeys(globalThis)));

    console.log(JSON.stringify({ browserMissing, results, diffs, rejections, exceptions }));
  `;
}

// Deterministic lightweight fixtures (zero host paths, zero external I/O).
const FIXTURE_FOOTSTEP_MAP = Object.freeze({
  fallback_surface: 'stone',
  match_priority: ['grate', 'metal', 'sand', 'stone'],
  interior_iff_surface_aliases: {
    floor_metal: 'metal',
    floor_grate: 'grate',
  },
  prefix_lookup: {
    dirt_sand: 'sand',
    trk_metal: 'metal',
  },
  surface_classes: {
    stone: {
      acoustic_class: 'stone',
      swg_sample_token: 'st',
      steam_audio_material: 'rock',
      swg_sample_wav_count: 4,
      texture_prefixes: ['stone_', 'cobble_'],
      token_patterns: ['marble'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 0.9, pitch_jitter: 0.06, lowpass_hz: 6200 },
    },
    sand: {
      acoustic_class: 'sand',
      swg_sample_token: 'sd',
      steam_audio_material: 'gravel',
      swg_sample_wav_count: 4,
      texture_prefixes: ['sand_'],
      token_patterns: ['sand'],
      exclude_substrings: ['wet_'],
      acoustic_material: { impact_gain: 0.72, pitch_jitter: 0.08, lowpass_hz: 2800 },
    },
    metal: {
      acoustic_class: 'metal',
      swg_sample_token: 'mt',
      steam_audio_material: 'metal',
      swg_sample_wav_count: 4,
      texture_prefixes: ['metal_'],
      token_patterns: ['steel'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 1.05, pitch_jitter: 0.05, lowpass_hz: 9600 },
    },
    grate: {
      acoustic_class: 'grate',
      swg_sample_token: 'gr',
      steam_audio_material: 'metal',
      swg_sample_wav_count: 3,
      texture_prefixes: ['grate_'],
      token_patterns: ['catwalk'],
      exclude_substrings: [],
      acoustic_material: { impact_gain: 1.12, pitch_jitter: 0.04, lowpass_hz: 11200 },
    },
  },
});


const SOURCE_CONFIG = Object.freeze({
  ready: true,
  bootId: '0123456789abcdef0123456789abcdef',
  edition: 'source',
  profileNamespace: 'swg-v1-source-0123456789ab',
  entry: 'SwgClient.mjs',
  present: 'canvas',
  udp: 'ws://127.0.0.1:0',
  archives: true,
  cfgs: ['client.cfg', 'custom.cfg', 'options.cfg'],
  args: ['--'],
});

const FIXTURE_DRAW_CONFIG = Object.freeze({
  ...SOURCE_CONFIG,
  present: 'draw',
});

const FIXTURE_CATALOG = Object.freeze({
  version: 1,
  edition: 'source',
  files: [
    { name: 'sku0_client.toc', id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', bytes: 1024, priority: 0 },
    { name: 'data_load_00.tre', id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', bytes: 2048, priority: null },
  ],
});

const FIXTURE_PASS_DEF = Object.freeze({
  id: 'soak_opaque_pass',
  inputs: { 0: 'mat_slot_0', 8: 'scene_color', 10: 'env_cube' },
  ubos: [0, 1],
});

function makeDeterministicRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function makeMockArchiveModule(stagingBuffer) {
  let count = 0;
  let sealed = false;
  return {
    HEAPU8: stagingBuffer,
    _malloc(size) {
      return size <= stagingBuffer.byteLength - 16 ? 16 : 0;
    },
    _free() {},
    _swg_archive_count() {
      return count;
    },
    _swg_archive_add() {
      if (sealed) return 0;
      count += 1;
      return 1;
    },
    _swg_archive_seal() {
      sealed = true;
      return count;
    },
  };
}

async function importAllNativeModules(modules, querySuffix = '') {
  const loaded = new Map();
  for (const name of modules) {
    const url = pathToFileURL(join(NATIVE_DIR, name)).href + querySuffix;
    loaded.set(name, await import(url));
  }
  return {
    byName: loaded,
    audioZones: loaded.get('audio-zones.mjs'),
    boot: loaded.get('boot.mjs'),
    cull: loaded.get('frustum-hiz-cull.mjs'),
    haptics: loaded.get('haptics.mjs'),
    opfsImport: loaded.get('opfs-import.mjs'),
    profileImport: loaded.get('profile-import.mjs'),
    rgSlots: loaded.get('render-graph-slots.mjs'),
    rgV3: loaded.get('render-graph-v3.mjs'),
    rgV4: loaded.get('render-graph-v4.mjs'),
    screenshots: loaded.get('screenshots.mjs'),
    stock: loaded.get('stock.mjs'),
    userFiles: loaded.get('user-files.mjs'),
  };
}

function createSharedScratch() {
  const depth = new Float32Array(16 * 16);
  // Keep depth near the far plane so the foreground test object passes Hi-Z occlusion.
  depth.fill(0.99);
  const shotBytes = new Uint8Array(64);
  for (let i = 0; i < shotBytes.length; i += 1) {
    shotBytes[i] = (i * 7 + 3) & 0xff;
  }
  const stagingBuffer = new Uint8Array(512);
  const stockBytes = new TextEncoder().encode('[ClientGame]\nsafe=1\n[UnknownGroup]\nenabled=1\n');
  const sampleObjects = [
    {
      id: 1,
      cx: 0,
      cy: 0,
      cz: -10,
      radius: 1.5,
      minX: -1.5,
      minY: -1.5,
      minZ: -11.5,
      maxX: 1.5,
      maxY: 1.5,
      maxZ: -8.5,
      renderPass: 0,
      blendMode: 0,
      shaderId: 12,
      materialId: 34,
      lodLevel: 0,
    },
    {
      id: 2,
      cx: 120,
      cy: 0,
      cz: 40,
      radius: 1.0,
      renderPass: 2,
      blendMode: 1,
      shaderId: 5,
      materialId: 9,
      lodLevel: 2,
    },
  ];
  return { depth, shotBytes, stagingBuffer, stockBytes, sampleObjects };
}

function exerciseAllModulesSync(mods, scratch, iteration, { rejectHaptic = false } = {}) {
  let checksum = 0;
  const rng = makeDeterministicRng(0x13579bdf ^ (iteration + 1));

  // 1. audio-zones.mjs
  const base = mods.audioZones.normalizeTextureBasename('textures/terrain/Tatooine_Sand_01.dds');
  checksum += base.length;
  const efx = mods.audioZones.mapEfxToWebAudio({
    decayTime: 2.5,
    density: 0.9,
    diffusion: 0.8,
    reflectionsGain: 1.5,
    lateReverbGain: 8.0,
    gainHF: 0.4,
    airAbsorptionGainHF: 0.98,
    roomRolloffFactor: 0.5,
  });
  assert.ok(efx.wetGain >= 0 && efx.wetGain <= 1);
  checksum += efx.clippedLate ? 1 : 0;
  const footstepResolver = mods.audioZones.createFootstepResolver(FIXTURE_FOOTSTEP_MAP);
  const resolvedSurface = footstepResolver.resolveTexture('textures/dirt_sand_cracked.dds');
  const resolvedAlias = footstepResolver.resolveInteriorAlias('floor_grate');
  const footstepSample = footstepResolver.sampleFootstep(resolvedAlias.surface, rng, 0.95);
  assert.equal(resolvedSurface.surface, 'sand');
  assert.ok(footstepSample.volume >= 0 && footstepSample.volume <= 1);
  checksum += footstepSample.variantIndex;

  // 2. boot.mjs (pure helpers; never calls boot() or mutates globalThis.__swgBootTelemetry)
  const mockMod = makeMockArchiveModule(scratch.stagingBuffer);
  assert.equal(mods.boot.hasArchiveExports(mockMod), true);
  const optCanvas = mods.boot.displayOptions(SOURCE_CONFIG, { id: 'c' }, { id: 'd' });
  const optDraw = mods.boot.displayOptions(FIXTURE_DRAW_CONFIG, { id: 'c' }, { id: 'd' });
  assert.equal(optCanvas.SWG_CANVAS, '#canvas');
  assert.equal(optDraw.SWG_CANVAS, '#canvas');
  mods.boot.checkLaunch(SOURCE_CONFIG);
  assert.equal(mods.boot.sameLaunch(SOURCE_CONFIG, { ...SOURCE_CONFIG }), true);
  let tick = 10;
  const telemetry = mods.boot.createBootTelemetry(() => (tick += 2.5));
  telemetry.setConfig(SOURCE_CONFIG);
  telemetry.setProfileMode('userfs+idbfs');
  const mounts = mods.boot.bindArchives(mockMod, FIXTURE_CATALOG, (info) => {
    telemetry.setMemory64(info.memory64);
    telemetry.setArchiveCount(info.archiveCount);
  });
  const snap = telemetry.record('configMs', 1.25);
  const finalized = telemetry.finalize();
  assert.equal(mounts.length, 1);
  assert.equal(snap.archiveCount, 2);
  assert.ok(finalized.stages.totalMs >= 0);
  checksum += finalized.archiveCount;

  // 3. frustum-hiz-cull.mjs
  const proj = mods.cull.mat4Create();
  const ortho = mods.cull.mat4Create();
  const view = mods.cull.mat4Create();
  const vp = mods.cull.mat4Create();
  const invVp = mods.cull.mat4Create();
  const ptOut = new Float32Array(4);
  mods.cull.mat4PerspectiveGL(proj, Math.PI / 3, 16 / 9, 0.5, 200.0);
  mods.cull.mat4OrthoGL(ortho, -10, 10, -10, 10, 0.5, 100.0);
  mods.cull.mat4LookAtRH(view, [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  mods.cull.mat4Multiply(vp, proj, view);
  const inverted = mods.cull.mat4Invert(invVp, vp);
  assert.ok(inverted !== null);
  mods.cull.transformPoint4(ptOut, vp, 0, 0, -10, 1);
  const corners = mods.cull.extractFrustumCorners(invVp);
  const planes = mods.cull.extractFrustumPlanes(vp);
  assert.equal(corners.length, 8);
  checksum += mods.cull.planeSignedDistance(planes, mods.cull.PLANE_NEAR, 0, 0, -10) > 0 ? 1 : 0;
  checksum += mods.cull.testSphereFrustum(planes, 0, 0, -10, 1.5);
  checksum += mods.cull.testAabbFrustum(planes, -1, -1, -11, 1, 1, -9);
  checksum += mods.cull.testPointFrustum(planes, 0, 0, -10) ? 1 : 0;
  const hiz = new mods.cull.HiZPyramid(16, 16, scratch.depth);
  hiz.rebuild();
  const rect = mods.cull.projectAabbToScreenRect(vp, -1, -1, -11, 1, 1, -9);
  assert.ok(rect !== null);
  const hizAabb = mods.cull.testAabbHiZ(hiz, vp, -1, -1, -11, 1, 1, -9);
  const hizSphere = mods.cull.testSphereHiZ(hiz, vp, 0, 0, -10, 1.0);
  checksum += hizAabb.occluded ? 0 : 1;
  checksum += hizSphere.occluded ? 0 : 1;
  const projParams = { fovYRadians: Math.PI / 3, viewportHeight: 720 };
  checksum += mods.cull.testDistanceCull([0, 0, 0], 0, 0, -10, 1.0, 100.0).culled ? 0 : 1;
  checksum += mods.cull.estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, 1.0, projParams) > 0 ? 1 : 0;
  checksum += mods.cull.testSmallObjectCull([0, 0, 0], 0, 0, -10, 1.0, projParams, 1.0).culled ? 0 : 1;
  const d24 = mods.cull.quantizeDepth24(10, 0.5, 200.0);
  assert.equal(mods.cull.isTransparentKey(mods.cull.RENDER_PASS.TRANSPARENT, mods.cull.BLEND_MODE.ALPHA), true);
  const key = mods.cull.makeSortKey({
    renderPass: mods.cull.RENDER_PASS.OPAQUE,
    blendMode: mods.cull.BLEND_MODE.OPAQUE,
    shaderId: 12,
    materialId: 34,
    lodLevel: 1,
    depth24: d24,
  });
  const decoded = mods.cull.decodeSortKey(key);
  assert.equal(decoded.shaderId, 12);
  const batches = mods.cull.sortDrawBatches([{ sortKey: key + 1n }, { sortKey: key }]);
  const packed = mods.cull.packSortKeysBigUint64(batches);
  assert.equal(packed[0], key);
  const culledBatch = mods.cull.cullSceneBatch(
    scratch.sampleObjects,
    { pos: [0, 0, 0], viewProj: vp, projection: projParams },
    hiz,
    { minPixelSize: 1.0 },
  );
  assert.ok(culledBatch.visible.length >= 1);
  checksum += culledBatch.visible.length;

  // 4. haptics.mjs
  let fakeNow = 1000;
  const pad = {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect() {
        return rejectHaptic ? Promise.reject(new Error('synthetic haptic rejection')) : Promise.resolve('complete');
      },
      reset() {
        return rejectHaptic ? Promise.reject(new Error('synthetic reset rejection')) : Promise.resolve();
      },
    },
  };
  const hapticsCtrl = mods.haptics.createHapticsController({
    getGamepads: () => [pad],
    now: () => fakeNow,
  });
  assert.equal(hapticsCtrl.isSupported(), true);
  assert.equal(hapticsCtrl.isSupported(0), true);
  const rumbleRes = hapticsCtrl.rumble(0, 0.5, 0.75, 100);
  assert.equal(rumbleRes.ok, true);
  const dummyMod = {};
  hapticsCtrl.bindModuleHaptics(dummyMod);
  assert.equal(typeof dummyMod.SWGHAPTICS.stopAll, 'function');
  fakeNow += 50;
  const stopRes = hapticsCtrl.stopAll();
  assert.equal(stopRes.ok, true);
  checksum += stopRes.stopped;

  // 6. render-graph-slots.mjs
  const slotCheck = mods.rgSlots.validatePassBindings(FIXTURE_PASS_DEF);
  assert.equal(slotCheck.ok, true);
  checksum += slotCheck.errors.length;

  // 7. render-graph-v3.mjs
  assert.ok(mods.rgV3.getVramBudgetV3('1080p') !== null);
  assert.equal(mods.rgV3.getVramBudgetV3('invalid-preset'), null);
  const v3Check = mods.rgV3.validateGraphV3(mods.rgV3.RENDER_GRAPH_V3);
  assert.equal(v3Check.ok, true);
  checksum += v3Check.stats.passCount;

  // 8. render-graph-v4.mjs
  assert.ok(mods.rgV4.getVramBudgetV4('4K') !== null);
  assert.equal(mods.rgV4.getVramBudgetV4('invalid-preset'), null);
  const v4Check = mods.rgV4.validateGraphV4(mods.rgV4.RENDER_GRAPH_V4);
  assert.equal(v4Check.ok, true);
  checksum += v4Check.stats.passCount;

  // 9. screenshots.mjs
  const shotPath = '/swg/screenshots/screen_001.tga';
  assert.equal(mods.screenshots.isScreenshotPath(shotPath), true);
  assert.equal(mods.screenshots.screenshotMimeType(shotPath), 'image/x-tga');
  assert.equal(mods.screenshots.sanitizeDownloadName('../evil/shot.bmp'), 'shot.bmp');
  const exporter = mods.screenshots.createScreenshotExporter({
    maxHistory: 4,
    autoDownload: false,
    now: () => fakeNow,
  });
  const mockUserFs = {};
  const detach = exporter.attachToUserFs(mockUserFs);
  mockUserFs.onFileWritten(shotPath, scratch.shotBytes);
  exporter.capture('/swg/screenshots/screen_002.jpg', scratch.shotBytes);
  assert.ok(exporter.getHistory().length <= 4);
  exporter.clearHistory();
  assert.equal(exporter.getHistory().length, 0);
  detach();
  assert.equal('onFileWritten' in mockUserFs, false);
  checksum += ortho[0] > 0 ? 1 : 0;

  // 10. opfs-import.mjs (export shape checks only; avoid worker/OPFS I/O in sync soak)
  assert.equal(typeof mods.opfsImport.importArchives, 'function');
  assert.equal(typeof mods.opfsImport.attachArchiveCache, 'function');
  checksum += 2;

  // 11. profile-import.mjs (pure path validation + dry-run planner)
  const profOk = mods.profileImport.normalizeProfilePath('local_machine_options.iff');
  const profBad = mods.profileImport.normalizeProfilePath('../client.cfg');
  assert.equal(profOk.ok, true);
  assert.equal(profBad.ok, false);
  const profPlan = mods.profileImport.planProfileImport([
    { path: 'local_machine_options.iff', size: 12, lastModified: 1000 },
    { path: 'options.cfg', size: 12, lastModified: 1000 },
    { path: 'client.cfg', size: 12, lastModified: 1000 },
  ]);
  assert.deepEqual(profPlan.toImport.map(row => row.relativePath), ['local_machine_options.iff']);
  assert.equal(profPlan.rejected.length, 2);
  checksum += profPlan.toImport.length;

  // 12. stock.mjs (pure config filter + restore mapper)
  const stockClean = mods.stock.filterStockConfig('options.cfg', '[ClientGame]\nsafe=1\n[UnknownGroup]\nenabled=1\n');
  assert.equal(stockClean.includes('safe=1'), true);
  assert.equal(stockClean.includes('enabled=1'), false);
  const stockMapped = mods.stock.mapStockRestore('OPTIONS.CFG', scratch.stockBytes);
  assert.ok(stockMapped instanceof Uint8Array);
  checksum += mods.stock.stockLines(stockClean).length;

  // 13. user-files.mjs (pure path confinement, listing, and preview)
  const ufRel = mods.userFiles.normalizeUserFilePath('/swg/screenshots/shot_01.tga');
  assert.equal(ufRel, 'screenshots/shot_01.tga');
  assert.equal(mods.userFiles.categorizeUserFile(ufRel), 'screenshots');
  assert.equal(mods.userFiles.normalizeUserFilePath('/swg/../evil.txt'), null);
  assert.equal(mods.userFiles.sanitizeDownloadName('../evil/note.txt'), 'note.txt');
  const ufList = mods.userFiles.listUserFiles({
    list: () => [
      { path: 'profiles/test_chatlog.txt', size: 8, mtime: 100 },
      { path: '../escape.txt', size: 4, mtime: 50 },
    ],
  });
  assert.equal(ufList.length, 1);
  const ufPreview = mods.userFiles.previewUserFile(scratch.shotBytes.subarray(0, 16), { path: ufRel });
  assert.equal(ufPreview.kind, 'binary');
  checksum += ufList.length;

  return checksum;
}

test('cold-imports every public/native/*.mjs sequentially in clean browser-less subprocesses (forward and reverse order)', async () => {
  const modules = listNativeModules();
  for (const name of EXPECTED_MODULES) {
    assert.ok(modules.includes(name), `missing expected native module: ${name}`);
  }

  const baseDirUrl = pathToFileURL(NATIVE_DIR + '/').href;
  const forward = modules;
  const reverse = modules.slice().reverse();

  for (const [label, order] of [['forward', forward], ['reverse', reverse]]) {
    const res = await runFreshSubprocess(
      makeSubprocessImportProbe(order),
      [JSON.stringify(order), baseDirUrl],
    );
    assert.equal(res.status, 0, `${label} subprocess failed: ${res.stderr || res.stdout}`);
    assert.equal(res.stderr, '', `${label} subprocess emitted unexpected stderr: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.browserMissing, true, `${label} expected window/document to be undefined`);
    assert.equal(report.results.length, modules.length, `${label} module count mismatch`);
    for (const entry of report.results) {
      assert.ok(entry.exportCount > 0, `${label} ${entry.file} must export at least one binding`);
    }
    assert.deepEqual(report.diffs, [], `${label} import polluted prototypes or globalThis`);
    assert.deepEqual(report.rejections, [], `${label} import emitted unhandledRejection`);
    assert.deepEqual(report.exceptions, [], `${label} import emitted uncaughtException`);
  }
});

test('in-process cold import and repeated exercise cycles cause zero prototype or globalThis pollution', async () => {
  const modules = listNativeModules();
  const beforeImport = captureProtectedState();

  const mods = await importAllNativeModules(modules, '?f5_226_cold=1');
  const afterImport = captureProtectedState();
  assert.deepEqual(
    collectPollutionDiffs(beforeImport, afterImport, 'cold-import'),
    [],
    'sequential cold import modified protected prototypes or globalThis',
  );

  const scratch = createSharedScratch();
  const beforeExercise = captureProtectedState();
  let totalChecksum = 0;

  for (let i = 0; i < 25; i += 1) {
    totalChecksum += exerciseAllModulesSync(mods, scratch, i, { rejectHaptic: i % 2 === 0 });
  }

  // Exercise async boot helpers without touching globalThis.__swgBootTelemetry.
  const telemetry = mods.boot.createBootTelemetry(() => 42);
  const measured = await telemetry.measure('configMs', async () => 123);
  assert.equal(measured, 123);
  const profile = await mods.boot.attachUserProfile(
    {
      SWGUSERFS: {
        async attach() {},
        async flush() {},
      },
    },
    SOURCE_CONFIG,
    {},
  );
  assert.equal(profile.mode, 'userfs');
  profile.flush();

  await new Promise((r) => setImmediate(r));
  const afterExercise = captureProtectedState();
  assert.ok(totalChecksum > 0);
  assert.deepEqual(
    collectPollutionDiffs(beforeExercise, afterExercise, 'exercise-cycles'),
    [],
    'repeated exercise cycles modified protected prototypes or globalThis',
  );
});

test('repeated async and rejection-prone cycles emit zero unhandledRejection or uncaughtException events', async () => {
  const modules = listNativeModules();
  const mods = await importAllNativeModules(modules);
  const scratch = createSharedScratch();

  const unhandledRejections = [];
  const uncaughtExceptions = [];
  const onRejection = (reason) => unhandledRejections.push(String(reason));
  const onException = (err) => uncaughtExceptions.push(String(err));

  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);

  try {
    let checksum = 0;
    for (let i = 0; i < 60; i += 1) {
      checksum += exerciseAllModulesSync(mods, scratch, 1000 + i, { rejectHaptic: true });
      const tel = mods.boot.createBootTelemetry(() => i);
      const val = await tel.measure('manifestMs', async () => i + 1);
      assert.equal(val, i + 1);
      const profile = await mods.boot.attachUserProfile(
        {
          SWGUSERFS: {
            async attach() {},
            async flush() {
              throw new Error('synthetic flush error');
            },
          },
        },
        SOURCE_CONFIG,
        {},
      );
      // Suppress console.warn noise only inside the flush call if desired? Keep global clean.
      assert.equal(profile.mode, 'userfs');
    }

    // Exercise screenshot autoDownload path with detached mock objects (no DOM overlay or globals).
    let revoked = 0;
    const shotExporter = mods.screenshots.createScreenshotExporter({
      maxHistory: 2,
      autoDownload: true,
      revokeDelayMs: 0,
      document: {
        createElement() {
          return { style: {}, click() {} };
        },
      },
      url: {
        createObjectURL() {
          return 'blob:synthetic-soak-test';
        },
        revokeObjectURL() {
          revoked += 1;
        },
      },
      Blob: class SyntheticBlob {
        constructor(parts, opts) {
          this.parts = parts;
          this.opts = opts;
        }
      },
    });
    shotExporter.capture('/swg/screenshots/async_check.tga', scratch.shotBytes);
    for (let i = 0; i < 100 && revoked < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(revoked, 1);

    await new Promise((r) => setImmediate(r));
    assert.ok(checksum > 0);
  } finally {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  }

  assert.deepEqual(unhandledRejections, [], 'detected unexpected unhandledRejection events');
  assert.deepEqual(uncaughtExceptions, [], 'detected unexpected uncaughtException events');
});

test('multi-iteration deterministic soak maintains bounded heap growth and bounded ring buffers', async (t) => {
  const modules = listNativeModules();
  const mods = await importAllNativeModules(modules);
  const scratch = createSharedScratch();

  // Exercise screenshot history ring cap across the entire soak without allocating timers.
  const ringExporter = mods.screenshots.createScreenshotExporter({
    maxHistory: 8,
    autoDownload: false,
    now: () => 1700000000000,
  });

  let warmupChecksum = 0;
  for (let i = 0; i < SOAK_WARMUP_ITERATIONS; i += 1) {
    warmupChecksum += exerciseAllModulesSync(mods, scratch, i);
    ringExporter.capture(`/swg/screenshots/warm_${i}.tga`, scratch.shotBytes);
  }
  assert.ok(warmupChecksum > 0);

  const hasGc = typeof globalThis.gc === 'function';
  if (hasGc) {
    globalThis.gc();
    globalThis.gc();
  }
  const heapBefore = process.memoryUsage().heapUsed;

  let soakChecksum = 0;
  for (let i = 0; i < SOAK_ITERATIONS; i += 1) {
    soakChecksum += exerciseAllModulesSync(mods, scratch, SOAK_WARMUP_ITERATIONS + i);
    ringExporter.capture(`/swg/screenshots/soak_${i}.tga`, scratch.shotBytes);
    if ((i & 31) === 0) {
      assert.ok(ringExporter.getHistory().length <= 8, 'screenshot history ring exceeded maxHistory');
    }
  }

  if (hasGc) {
    globalThis.gc();
    globalThis.gc();
  }
  const heapAfter = process.memoryUsage().heapUsed;
  const heapDelta = heapAfter - heapBefore;
  const limit = hasGc ? HEAP_GROWTH_LIMIT_WITH_GC : HEAP_GROWTH_LIMIT_NO_GC;

  assert.ok(soakChecksum > 0);
  assert.equal(ringExporter.getHistory().length, 8);
  t.diagnostic(
    `soak iterations=${SOAK_ITERATIONS} gc=${hasGc} heapBefore=${heapBefore} heapAfter=${heapAfter} heapDelta=${heapDelta} limit=${limit}`,
  );
  assert.ok(
    heapDelta <= limit,
    `heap growth ${heapDelta} bytes exceeded threshold ${limit} bytes (gc=${hasGc})`,
  );
});
