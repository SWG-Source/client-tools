import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { MotionTrack } from '../public/motion.js';
import { attachUserProfile, boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

let seq = 0;

function makeDom() {
  const classes = new Set();
  const status = {
    textContent: '',
    hidden: false,
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  const canvas = { focus() {}, style: { setProperty() {}, removeProperty() {} }, classList: { add() {}, remove() {} } };
  const draw = { hidden: false };
  const doc = {
    title: 'SWG native client',
    getElementById: id => ({ status, canvas, draw })[id] ?? null,
    createElement: () => ({ href: '', download: '', rel: '', hidden: false, style: {}, click() {} }),
  };
  return { doc, status, canvas, draw, classes };
}

function installBootEnv(t, doc, { storage = null } = {}) {
  const saved = {
    crossOriginIsolated: Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    addEventListener: Object.getOwnPropertyDescriptor(globalThis, 'addEventListener'),
    removeEventListener: Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener'),
    __swgBootTelemetry: Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry'),
    __swgScreenSnapshot: Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot'),
  };
  const listeners = new Map();
  t.after(() => {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { getGamepads: () => [], ...(storage ? { storage } : {}) },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'addEventListener', {
    value(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    value(type, fn) { listeners.get(type)?.delete(fn); },
    configurable: true,
    writable: true,
  });
  return { listeners };
}

function makeConfig(overrides = {}) {
  return {
    ready: true,
    bootId: 'a'.repeat(32),
    edition: 'source',
    memory64: false,
    entry: `w3-client-${++seq}.mjs`,
    present: 'canvas',
    cfgs: ['client.cfg', 'custom.cfg', 'options.cfg'],
    args: ['--'],
    profileNamespace: 'swg-v1-source-0123456789ab',
    udp: 'ws://127.0.0.1:41002/udp',
    archives: false,
    ...overrides,
  };
}

function makeFakeModule(state, { userFs = null, withArchives = false, withOpfs = false, onCallMain = null } = {}) {
  const heap = new Uint8Array(4096);
  const mod = {
    HEAPU8: heap,
    FS: {
      mkdir() {},
      mount() {},
      symlink() {},
      writeFile() {},
      readFile: () => new Uint8Array(0),
      chdir() {},
      syncfs(_pop, cb) { cb(null); },
    },
    callMain(args) {
      state.callMainArgs = args;
      onCallMain?.();
    },
  };
  if (userFs) mod.SWGUSERFS = userFs;
  if (withArchives) {
    let count = 0;
    mod._malloc = () => 16;
    mod._free = () => {};
    mod._swg_archive_count = () => count;
    mod._swg_archive_add = () => { count += 1; return 1; };
    mod._swg_archive_seal = () => count;
  }
  if (withOpfs) {
    mod._swg_archive_opfs_pin = () => 1;
    mod._swg_archive_opfs_enable = () => 1;
  }
  return mod;
}

// ---------------------------------------------------------------------------
// public/motion.js edge cases
// ---------------------------------------------------------------------------

test('MotionTrack isolates caller position/rotation arrays from mutation', () => {
  const track = new MotionTrack();
  const pos1 = [1, 2, 3];
  const rot1 = [0, 0, 0, -2];
  track.push({ position: pos1, rotation: rot1, sampleAt: 100, speed: 2 }, 120);

  pos1[0] = 999;
  rot1[3] = 999;

  assert.deepEqual(track.position, [1, 2, 3]);
  assert.deepEqual(track.rotation, [0, 0, 0, -1]);
  assert.deepEqual(track.samples[0].position, [1, 2, 3]);
  assert.deepEqual(track.samples[0].rotation, [0, 0, 0, -1]);
  assert.notEqual(track.position, track.samples[0].position);
  assert.notEqual(track.rotation, track.samples[0].rotation);

  const pos2 = [2, 2, 3];
  const rot2 = [0, 3, 0, 4];
  track.push({ position: pos2, rotation: rot2, sampleAt: 300, speed: 2 }, 320);
  pos2[0] = -999;
  rot2[1] = -999;

  assert.deepEqual(track.samples[1].position, [2, 2, 3]);
  assert.ok(Math.abs(track.samples[1].rotation[1] - 0.6) < 1e-12);
  assert.ok(Math.abs(track.samples[1].rotation[3] - 0.8) < 1e-12);

  // Antipodal unit quaternion stays verbatim without sign flip.
  const antipodal = new MotionTrack();
  antipodal.push({ position: [0, 0, 0], rotation: [0, 0, 0, -1], sampleAt: 0, speed: 1 }, 0);
  assert.deepEqual(antipodal.rotation, [0, 0, 0, -1]);
  assert.deepEqual(antipodal.samples[0].rotation, [0, 0, 0, -1]);
});

test('MotionTrack rejects zero-norm and huge/non-finite-norm quaternions without corrupting state', () => {
  const track = new MotionTrack();
  for (const bad of [
    [0, 0, 0, 0],
    [1e308, 1e308, 1e308, 1e308],
    [Infinity, 0, 0, 0],
    [NaN, 0, 0, 1],
  ]) {
    track.push({ position: [1, 2, 3], rotation: bad, sampleAt: 100, speed: 2 }, 100);
  }
  assert.equal(track.samples.length, 0);
  assert.equal(track.position, undefined);

  track.push({ position: [4, 5, 6], rotation: [0, 0, 0, 1], sampleAt: 200, speed: 2 }, 200);
  track.push({ position: [5, 5, 6], rotation: [0, 0, 0, 0], sampleAt: 300, speed: 2 }, 300);
  track.push({ position: [5, 5, 6], rotation: [1e308, 1e308, 1e308, 1e308], sampleAt: 310, speed: 2 }, 310);
  assert.equal(track.samples.length, 1);
  assert.deepEqual(track.position, [4, 5, 6]);
  assert.deepEqual(track.rotation, [0, 0, 0, 1]);
});

test('MotionTrack sanitizes NaN, Infinity, and negative speeds', () => {
  const track = new MotionTrack();
  for (const [i, badSpeed] of [NaN, Infinity, -Infinity, -5, undefined].entries()) {
    track.push({ position: [i * 0.5, 0, 0], sampleAt: i * 100, speed: badSpeed }, i * 100 + 20);
  }
  assert.equal(track.samples.length, 5);
  for (const s of track.samples) assert.equal(s.speed, 0);
  assert.ok(Number.isFinite(track.rate));
  track.sample(600, 1 / 60);
  assert.ok(Number.isFinite(track.speed));
  assert.ok(track.position.every(Number.isFinite));
});

test('MotionTrack guards non-finite offsets and huge/Infinity timestamps', () => {
  const track = new MotionTrack();
  // Non-finite now / sampleAt rejected.
  track.push({ position: [0, 0, 0], sampleAt: Infinity, speed: 1 }, 100);
  track.push({ position: [0, 0, 0], sampleAt: -Infinity, speed: 1 }, 100);
  track.push({ position: [0, 0, 0], sampleAt: NaN, speed: 1 }, 100);
  track.push({ position: [0, 0, 0], sampleAt: 100, speed: 1 }, Infinity);
  assert.equal(track.samples.length, 0);

  // Huge finite values where now - at overflows to +Infinity must not latch Infinity offset.
  track.push({ position: [0, 0, 0], sampleAt: -1e308, speed: 2 }, 1e308);
  assert.equal(track.offset, 0);
  assert.ok(Number.isFinite(track.offset));

  // Follow-up push with huge timestamp gap (b.at - a.at === Infinity) and non-finite now - at.
  track.push({ position: [1, 0, 0], sampleAt: 1e308, speed: 2 }, -1e308);
  assert.ok(Number.isFinite(track.offset));
  assert.ok(Number.isFinite(track.rate));

  // Sampling with huge/non-finite timestamps never produces NaN or Infinity.
  track.sample(Infinity, 1 / 60);
  track.sample(1e308, 1 / 60);
  track.sample(0, 1 / 60);
  track.sample(-1e308, 1 / 60);
  assert.ok(track.position.every(Number.isFinite));
  assert.ok(track.rotation.every(Number.isFinite));
  assert.ok(Number.isFinite(track.speed));
});

test('MotionTrack guards remaining * alpha against Infinity * 0 === NaN', () => {
  const track = new MotionTrack();
  track.push({ position: [-1e308, 0, 0], sampleAt: 0, speed: 2 }, 0);
  track.push({ position: [1e308, 0, 0], sampleAt: 200, speed: 2 }, 200);
  // Force a huge separation between current position and interpolated target in sample().
  track.position = [-1e308, 0, 0];
  track.samples = [
    { position: [1e308, 0, 0], rotation: [0, 0, 0, 1], at: 0, speed: 2 },
    { position: [1e308, 0, 0], rotation: [0, 0, 0, 1], at: 200, speed: 2 },
  ];
  track.sample(500, 1 / 60);
  assert.deepEqual(track.position, [-1e308, 0, 0]);
  assert.ok(Number.isFinite(track.speed));
  assert.equal(Number.isNaN(track.speed), false);
});

// ---------------------------------------------------------------------------
// public/native/boot.mjs RT-12-09 & RT-12-11
// ---------------------------------------------------------------------------

test('boot() passes revokeDelayMs: 60_000 to createScreenshotExporter', async t => {
  const { doc } = makeDom();
  installBootEnv(t, doc);
  const cfg = makeConfig();
  const state = {};
  const clientKey = `__w3_client_${++seq}`;
  const ssKey = `__w3_ss_${++seq}`;
  const calls = [];
  globalThis[clientKey] = () => makeFakeModule(state, { userFs: { attach: async () => {}, flush: async () => {} } });
  globalThis[ssKey] = opts => {
    calls.push(opts);
    return { attachToUserFs: () => () => {} };
  };
  t.after(() => { delete globalThis[clientKey]; delete globalThis[ssKey]; });

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + cfg.entry) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export default opts => globalThis[${JSON.stringify(clientKey)}](opts);`) };
      }
      if (specifier === '/native/native-screenshots.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export const createScreenshotExporter = opts => globalThis[${JSON.stringify(ssKey)}](opts);`) };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });

  await boot(doc);
  assert.deepEqual(calls, [{ revokeDelayMs: 60_000 }]);
});

test('boot() and attachUserProfile() log warnings with safeErrorText on swallowed failure paths', async t => {
  const warnings = [];
  let failSaveWarn = false;
  t.mock.method(console, 'warn', (...args) => {
    const msg = args.join(' ');
    if (failSaveWarn && msg.includes('profile save did not complete')) {
      failSaveWarn = false;
      throw new Error('flush-boom');
    }
    warnings.push(msg);
  });

  // 1. attachUserProfile detachScreenshots throw
  const badFs = {
    mkdir() {}, mount() {}, symlink() {},
    syncfs(_pop, cb) { cb(new Error('idbfs-sync-boom')); },
  };
  await assert.rejects(
    () => attachUserProfile(
      { SWGUSERFS: { attach: async () => {}, flush: async () => {} }, IDBFS: {}, FS: badFs },
      { edition: 'source', profileNamespace: 'swg-v1-source-0123456789ab' },
      {},
      { screenshots: { attachToUserFs: () => () => { throw new Error('detach-ss-boom'); } } },
    ),
    /idbfs-sync-boom/,
  );
  assert.ok(warnings.some(w => w.includes('screenshot detach failed') && w.includes('detach-ss-boom')));

  // 2. screenshots dynamic import fail + flush throw + stopAll throw + detach throw on reboot
  const { doc } = makeDom();
  installBootEnv(t, doc);
  const cfg = makeConfig();
  const clientKey = `__w3_warn_${++seq}`;
  const hapticsKey = `__w3_hap_${++seq}`;
  let capturedOpts;
  globalThis[clientKey] = opts => {
    capturedOpts = opts;
    return makeFakeModule({}, {
      userFs: {
        attach: async () => {},
        flush() { throw new Error('flush-boom'); },
      },
    });
  };
  globalThis[hapticsKey] = () => ({
    bindModuleHaptics() {},
    stopAll() { throw new Error('haptics-boom'); },
  });
  t.after(() => { delete globalThis[clientKey]; delete globalThis[hapticsKey]; });

  const hooks1 = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + cfg.entry) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export default opts => globalThis[${JSON.stringify(clientKey)}](opts);`) };
      }
      if (specifier === '/native/native-screenshots.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`throw new Error('ss-import-boom');`) };
      }
      if (specifier === './haptics.mjs' || specifier === '/native/native-haptics.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export const createHapticsController = () => globalThis[${JSON.stringify(hapticsKey)}]();`) };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks1.deregister());
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });

  await boot(doc);
  assert.ok(warnings.some(w => w.includes('screenshot exporter unavailable') && w.includes('ss-import-boom')));

  failSaveWarn = true;
  capturedOpts.onExit(1);
  assert.ok(warnings.some(w => w.includes('haptics stop failed') && w.includes('haptics-boom')));
  assert.ok(warnings.some(w => w.includes('profile flush failed') && w.includes('flush-boom')));
  hooks1.deregister();

  // 3. screenshot detach throw inside attachUserProfile() inner catch when boot() fails after attachUserProfile
  const cfg2 = makeConfig();
  const clientKey2 = `__w3_detach_${++seq}`;
  const ssKey2 = `__w3_ss2_${++seq}`;
  globalThis[clientKey2] = () => makeFakeModule({}, {
    userFs: { attach: async () => {}, flush: async () => {} },
    onCallMain() { throw new Error('main-boom'); },
  });
  globalThis[ssKey2] = () => ({
    attachToUserFs: () => () => { throw new Error('profile-detach-boom'); },
  });
  t.after(() => { delete globalThis[clientKey2]; delete globalThis[ssKey2]; });

  const hooks2 = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + cfg2.entry) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export default opts => globalThis[${JSON.stringify(clientKey2)}](opts);`) };
      }
      if (specifier === '/native/native-screenshots.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export const createScreenshotExporter = () => globalThis[${JSON.stringify(ssKey2)}]();`) };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks2.deregister());
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg2);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });
  await assert.rejects(() => boot(doc), /main-boom/);
  assert.ok(warnings.some(w => w.includes('screenshot detach failed') && w.includes('profile-detach-boom')));
  hooks2.deregister();
});

test('boot() warns on archive cache failure and keeps assertCurrent() first when superseded', async t => {
  const warnings = [];
  let failSaveWarn = false;
  t.mock.method(console, 'warn', (...args) => {
    const msg = args.join(' ');
    if (failSaveWarn && msg.includes('profile save did not complete')) {
      failSaveWarn = false;
      throw new Error('flush-boom');
    }
    warnings.push(msg);
  });
  const { doc } = makeDom();
  const env = installBootEnv(t, doc, { storage: { getDirectory: async () => ({}) } });
  void env;

  const savedLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { search: '?opfs=1' }, configurable: true });
  t.after(() => {
    if (savedLoc) Object.defineProperty(globalThis, 'location', savedLoc);
    else delete globalThis.location;
  });

  const cfg = makeConfig({ archives: true });
  const manifest = {
    version: 1,
    edition: 'source',
    files: [{ name: 'patch_00.tre', id: '0'.repeat(32), bytes: 1024, priority: 0, sha256: 'a'.repeat(64) }],
  };
  const clientKey = `__w3_opfs_${++seq}`;
  globalThis[clientKey] = () => makeFakeModule({}, { withArchives: true, withOpfs: true });
  t.after(() => { delete globalThis[clientKey]; });

  let opfsError = new Error('opfs-boom');
  let triggerSupersede = null;
  const opfsKey = `__w3_opfs_mod_${++seq}`;
  globalThis[opfsKey] = async () => {
    if (triggerSupersede) triggerSupersede();
    throw opfsError;
  };
  t.after(() => { delete globalThis[opfsKey]; });

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + cfg.entry) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export default opts => globalThis[${JSON.stringify(clientKey)}](opts);`) };
      }
      if (specifier === './opfs-import.mjs' || specifier === '/native/native-opfs-import.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export const attachArchiveCache = (...a) => globalThis[${JSON.stringify(opfsKey)}](...a);`) };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });

  await boot(doc);
  assert.ok(warnings.some(w => w.includes('browser archive cache unavailable') && w.includes('opfs-boom')));

  // When superseded before attachArchiveCache rejects, assertCurrent() runs first and no warning is logged.
  warnings.length = 0;
  opfsError = new Error('superseded-opfs-boom');
  const firstBoot = boot(doc);
  triggerSupersede = () => {
    triggerSupersede = null;
    // Start a second boot that immediately fails config fetch, advancing screenReaderEpoch.
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('second-boot-stop'); };
    boot(doc).catch(() => {});
    globalThis.fetch = origFetch;
  };
  const firstResult = await firstBoot;
  assert.equal(firstResult, null);
  assert.equal(warnings.filter(w => w.includes('superseded-opfs-boom')).length, 0);
});
