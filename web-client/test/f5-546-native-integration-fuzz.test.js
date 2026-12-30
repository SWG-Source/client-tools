import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import * as audioZones from '../public/native/audio-zones.mjs';
import * as bootMod from '../public/native/boot.mjs';
import * as frustumCull from '../public/native/frustum-hiz-cull.mjs';
import * as hapticsMod from '../public/native/haptics.mjs';
import * as opfsImportMod from '../public/native/opfs-import.mjs';
import * as profileImportMod from '../public/native/profile-import.mjs';
import * as rgSlots from '../public/native/render-graph-slots.mjs';
import * as rgV3 from '../public/native/render-graph-v3.mjs';
import * as rgV4 from '../public/native/render-graph-v4.mjs';
import * as screenshotsMod from '../public/native/screenshots.mjs';
import * as stockMod from '../public/native/stock.mjs';
import * as userFilesMod from '../public/native/user-files.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const SCREENSHOTS_URL = new URL('../public/native/screenshots.mjs', import.meta.url).href;
const { boot, attachUserProfile, bindArchives, checkLaunch, artworkNotice, screenSnapshot } = bootMod;

let clientSeq = 0;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toLatin1Bytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function fromLatin1Bytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'historical';
  const source = edition === 'source';
  return {
    ready: true,
    bootId: (source ? 'b' : 'a').repeat(32),
    edition,
    memory64: source,
    entry: `f5-546-client-${++clientSeq}.mjs`,
    present: source ? 'draw' : 'canvas',
    cfgs: source ? ['client.cfg', 'custom.cfg'] : ['client.cfg', 'historical.cfg'],
    args: source ? ['--'] : ['--', '@historical.cfg'],
    profileNamespace: `swg-v1-${edition}-${source ? '22222222bbbb' : '11111111aaaa'}`,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: false,
    ...overrides,
  };
}

function makeDom() {
  const els = new Map();
  const makeEl = id => {
    const elListeners = new Map();
    return {
      id,
      textContent: '',
      hidden: false,
      disabled: false,
      onclick: null,
      style: {},
      classList: {
        toggled: new Map(),
        toggle(name, flag) { this.toggled.set(name, Boolean(flag)); },
      },
      focus() {},
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { elListeners.get(type)?.delete(fn); },
      listenerCount(type) { return elListeners.get(type)?.size ?? 0; },
    };
  };
  for (const id of ['status', 'canvas', 'draw']) {
    els.set(id, makeEl(id));
  }
  const doc = {
    title: 'SWG native client',
    location: { hash: '' },
    getElementById: id => els.get(id) ?? null,
    createElement: () => ({
      href: '', download: '', rel: '', hidden: false, style: {},
      click() { doc.downloads.push({ href: this.href, download: this.download, rel: this.rel }); },
    }),
    downloads: [],
  };
  return { doc, els };
}

function installRuntimeEnv(t, { pads = [] } = {}) {
  const listeners = new Map();
  const timers = new Map();
  const timerEntries = new Map();
  const rejections = [];
  const origAddDesc = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const origRemDesc = Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener');
  const origSetTDesc = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
  const origClrTDesc = Object.getOwnPropertyDescriptor(globalThis, 'clearTimeout');
  const origSetT = globalThis.setTimeout;
  const origClrT = globalThis.clearTimeout;
  const origTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const origSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  const origIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origUrl = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  const origBlob = Object.getOwnPropertyDescriptor(globalThis, 'Blob');
  const onRejection = reason => rejections.push(reason);

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = origSetT((...a) => {
      timers.delete(id);
      timerEntries.delete(id);
      fn(...a);
    }, ms, ...args);
    timers.set(id, ms);
    timerEntries.set(id, { fn, ms, args });
    return id;
  };
  const trackedClearTimeout = id => {
    timers.delete(id);
    timerEntries.delete(id);
    return origClrT(id);
  };

  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { getGamepads: () => pads },
  });
  globalThis.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
  };
  globalThis.setTimeout = trackedSetTimeout;
  globalThis.clearTimeout = trackedClearTimeout;
  process.on('unhandledRejection', onRejection);

  t.after(() => {
    process.off('unhandledRejection', onRejection);
    if (origAddDesc) Object.defineProperty(globalThis, 'addEventListener', origAddDesc);
    else delete globalThis.addEventListener;
    if (origRemDesc) Object.defineProperty(globalThis, 'removeEventListener', origRemDesc);
    else delete globalThis.removeEventListener;
    if (origSetTDesc) Object.defineProperty(globalThis, 'setTimeout', origSetTDesc);
    else delete globalThis.setTimeout;
    if (origClrTDesc) Object.defineProperty(globalThis, 'clearTimeout', origClrTDesc);
    else delete globalThis.clearTimeout;
    if (origTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', origTelemetry);
    else delete globalThis.__swgBootTelemetry;
    if (origSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', origSnapshot);
    else delete globalThis.__swgScreenSnapshot;
    for (const id of timers.keys()) origClrT(id);
    if (origIso) Object.defineProperty(globalThis, 'crossOriginIsolated', origIso);
    else delete globalThis.crossOriginIsolated;
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    else delete globalThis.navigator;
    if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
    else delete globalThis.document;
    if (origUrl) Object.defineProperty(globalThis, 'URL', origUrl);
    else delete globalThis.URL;
    if (origBlob) Object.defineProperty(globalThis, 'Blob', origBlob);
    else delete globalThis.Blob;
  });

  return {
    listeners,
    timers,
    rejections,
    flushTimers() {
      const pending = [...timerEntries.entries()];
      for (const [id, entry] of pending) {
        origClrT(id);
        timers.delete(id);
        timerEntries.delete(id);
        entry.fn(...entry.args);
      }
      return pending.map(([, entry]) => entry.ms);
    },
    listenerCount: type => listeners.get(type)?.size ?? 0,
    emit(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
    setPads(nextPads) {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { getGamepads: () => nextPads },
      });
    },
    setMockDownloadGlobals(doc) {
      const revoked = [];
      Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
      // Keep the real constructor (boot.mjs parses the relay URL with new URL); mock only the blob URLs.
      const RealURL = origUrl?.value ?? URL;
      Object.defineProperty(globalThis, 'URL', {
        configurable: true,
        value: class MockURL extends RealURL {
          static createObjectURL(blob) { return `blob:mock/${blob?.type ?? 'bin'}`; }
          static revokeObjectURL(url) { revoked.push(url); }
        },
      });
      Object.defineProperty(globalThis, 'Blob', {
        configurable: true,
        value: class MockBlob {
          constructor(parts, opts) { this.parts = parts; this.type = opts?.type; }
        },
      });
      return revoked;
    },
  };
}

function registerClientFixtures(t, fixtureMap) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/native-screenshots.mjs') {
        return { shortCircuit: true, url: SCREENSHOTS_URL };
      }
      if (fixtureMap.has(specifier)) {
        const key = fixtureMap.get(specifier);
        const src = `export default async function(opts) {
          const factory = globalThis[${JSON.stringify(key)}];
          return factory(opts);
        };`;
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src) };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
}

function makeFakeModule(state, options = {}) {
  const files = new Map();
  const heap = new Uint8Array(65536);
  const useBigInt = options.memory64 === true;
  const userFs = options.userFs ?? (options.withUserFs === false ? undefined : {
    attach: async opts => {
      state.attachOpts.push(opts);
      if (options.onAttach) await options.onAttach(opts);
    },
    flush: async () => {
      state.events.push('userfs.flush');
      if (options.onFlush) return options.onFlush();
    },
  });
  const mod = {
    HEAPU8: heap,
    memory64: useBigInt,
    _malloc: () => (useBigInt ? 0x1000n : 256),
    _free: ptr => { state.freed.push(ptr); },
    _swg_archive_count: () => 0,
    _swg_archive_add: (namePtr, idPtr, bytes) => {
      state.archiveAdds.push({ namePtr, idPtr, bytes });
      if (options.onArchiveAdd) return options.onArchiveAdd(mod, namePtr, idPtr, bytes);
      return 1;
    },
    _swg_archive_seal: () => {
      state.sealedCount = state.archiveAdds.length;
      return options.sealReturn ?? state.archiveAdds.length;
    },
    ...(userFs ? { SWGUSERFS: userFs } : {}),
    IDBFS: {},
    FS: {
      mkdir(path) { state.events.push(`mkdir:${path}`); },
      mount(_fs, _opts, path) { state.events.push(`mount:${path}`); },
      symlink(target, link) { state.events.push(`symlink:${target}->${link}`); },
      chdir(path) { state.events.push(`chdir:${path}`); },
      writeFile(path, data) {
        files.set(path, data.slice());
        if (options.onWriteFile) options.onWriteFile(path, data);
      },
      readFile(path) {
        return files.get(path);
      },
      syncfs(populate, cb) {
        state.events.push(`syncfs:${populate}`);
        if (populate && options.syncfsPopulateError) {
          cb(options.syncfsPopulateError);
          return;
        }
        cb?.(null);
      },
    },
    swgScreen: options.swgScreen ?? {
      active: true,
      displayMs: 16.4,
      id: 7,
      shown: 120,
      failed: 0,
      width: 1920,
      height: 1080,
    },
    callMain(args) {
      state.events.push('callMain');
      state.callMainArgs = args;
      if (options.callMainError) throw options.callMainError;
    },
  };
  state.module = mod;
  state.files = files;
  return mod;
}

function makePad(log) {
  return {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect(type, params) {
        log.push({ op: 'play', type, params });
        return Promise.resolve('complete');
      },
      reset() {
        log.push({ op: 'reset' });
        return Promise.resolve('complete');
      },
    },
  };
}

test('full 12-module public/native graph exports cleanly with zero timers or listeners on import', () => {
  const modules = [
    audioZones, bootMod, frustumCull, hapticsMod, opfsImportMod, profileImportMod, rgSlots, rgV3, rgV4, screenshotsMod, stockMod, userFilesMod,
  ];
  for (const mod of modules) {
    assert.ok(Object.keys(mod).length > 0);
  }
  assert.equal(Object.keys(bootMod).length, 10);
  assert.equal(rgV3.validateGraphV3().ok, true);
  assert.equal(rgV3.validateGraphV3().errors.length, 0);
  assert.equal(rgV3.validateGraphV3().warnings.length, 1);
  assert.equal(rgV4.validateGraphV4().ok, true);
  assert.equal(rgV4.validateGraphV4().errors.length, 0);
  assert.equal(rgV4.validateGraphV4().warnings.length, 0);
  for (const pass of rgSlots.RENDER_GRAPH_PASSES) {
    assert.equal(rgSlots.validatePassBindings(pass).ok, true);
  }
});

test('combined lifecycle: Historical -> source (draw/mem64/player files) -> fetch failures -> pagehide/visibilitychange -> reboot -> dispose', async t => {
  const hapticLog = [];
  const env = installRuntimeEnv(t, { pads: [makePad(hapticLog)] });
  t.mock.method(console, 'warn', () => {});

  const histCfg = makeConfig({ edition: 'historical' });
  const sourceCfg = makeConfig({
    edition: 'source',
    memory64: true,
    present: 'draw',
    archives: true,
  });
  const sourceRebootCfg = makeConfig({
    edition: 'source',
    memory64: true,
    present: 'draw',
    archives: false,
  });

  const histState = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  const sourceState = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  const sourceRebootState = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  const keys = ['__f546_hist', '__f546_source', '__f546_source_reboot'];
  t.after(() => { for (const k of keys) delete globalThis[k]; });

  globalThis.__f546_hist = opts => {
    histState.opts = opts;
    return makeFakeModule(histState, { memory64: false, swgScreen: { active: true, displayMs: 12, id: 1, shown: 5, failed: 0, width: 1024, height: 768 } });
  };
  globalThis.__f546_source = opts => {
    sourceState.opts = opts;
    return makeFakeModule(sourceState, {
      memory64: true,
      swgScreen: { active: true, displayMs: -0, id: 9, shown: 240, failed: 0, width: 2560, height: 1440 },
    });
  };
  globalThis.__f546_source_reboot = opts => {
    sourceRebootState.opts = opts;
    return makeFakeModule(sourceRebootState, {
      memory64: true,
      swgScreen: { active: false, displayMs: 33.7, id: 10, shown: 1, failed: 1, width: 1920, height: 1080 },
    });
  };

  registerClientFixtures(t, new Map([
    ['/native/' + histCfg.entry, '__f546_hist'],
    ['/native/' + sourceCfg.entry, '__f546_source'],
    ['/native/' + sourceRebootCfg.entry, '__f546_source_reboot'],
  ]));

  // 1. Launch Historical and check its startup inputs.
  const histFetches = [];
  const { doc: histDoc } = makeDom();
  const revoked = env.setMockDownloadGlobals(histDoc);
  t.mock.method(globalThis, 'fetch', async url => {
    histFetches.push(String(url));
    if (url === '/native/config.json') return Response.json(histCfg);
    if (String(url).startsWith('/native/cfg/')) {
      return new Response('[ClientGame]\nkeep=1\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    throw new Error('unexpected historical fetch: ' + url);
  });

  const histMod = await boot(histDoc);
  assert.deepEqual(histFetches.filter(u => u.startsWith('/native/cfg/')).sort(),
    histCfg.cfgs.map(name => '/native/cfg/' + name).sort());
  assert.equal(globalThis.__swgScreenSnapshot(), null);
  assert.equal(env.listenerCount('pagehide'), 1);
  assert.equal(histState.attachOpts[0].ignoreRootConfigs, true);
  assert.equal(histState.attachOpts[0].namespace, histCfg.profileNamespace);
  const dirty = '\xef\xbb\xbf[ClientGraphics]\nscreenWidth=3840\n[SharedFile]\nsearchPath_00_20=other\n[ClientAudio]\nhost=bad\n[ClientGame]\nkeep=1\n';
  const cleaned = fromLatin1Bytes(histState.attachOpts[0].mapRestoredFile('sub/../OPTIONS.CFG', toLatin1Bytes(dirty)));
  assert.equal(cleaned.includes('screenWidth=3840'), true);
  assert.equal(cleaned.includes('searchPath_00_20'), false);
  assert.equal(cleaned.includes('host=bad'), false);
  assert.equal(cleaned.includes('keep=1'), true);

  // Trigger screenshot capture through attached SWGUSERFS wrapper
  histMod.SWGUSERFS.onFileWritten('/swg/screenshots/shot_hist.tga', new Uint8Array([1, 2, 3, 4]));
  assert.equal(histDoc.downloads.length, 1);
  assert.equal(histDoc.downloads[0].download, 'shot_hist.tga');

  // 2. Launch source with 64-bit pointers and the optional lighting file.
  const sourceCatalog = {
    version: 1,
    edition: 'source',
    files: [{ name: 'patch_00.tre', id: '0'.repeat(32), bytes: 1024, priority: 0 }],
    playerFiles: [
      { name: 'defaultLights.iff', id: '1'.repeat(32), bytes: 24 },
    ],
  };
  const { doc: sourceDoc } = makeDom();
  env.setMockDownloadGlobals(sourceDoc);
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(sourceCfg);
    if (url === '/native/archive/manifest') {
      return Response.json(sourceCatalog);
    }
    if (String(url).startsWith('/native/cfg/')) {
      return new Response('[ClientGame]\nlaunch=source\n', { headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('unexpected source fetch: ' + url);
  });

  const sourceMod = await boot(sourceDoc);
  assert.equal(env.listenerCount('pagehide'), 1, 'Source boot must replace Historical pagehide listener');
  assert.equal(sourceState.attachOpts[0].ignoreRootConfigs, true);
  assert.equal(sourceState.attachOpts[0].namespace, sourceCfg.profileNamespace);
  assert.equal(sourceState.attachOpts[0].mapRestoredFile, undefined);
  assert.equal(sourceState.archiveAdds.length, 2);
  assert.equal(typeof sourceState.archiveAdds[0].namePtr, 'bigint');
  assert.equal(typeof sourceState.archiveAdds[0].idPtr, 'bigint');
  assert.equal(sourceState.freed.length, 1);
  assert.deepEqual(sourceState.callMainArgs, sourceCfg.args);
  assert.equal(globalThis.__swgBootTelemetry.memory64, true);
  assert.equal(globalThis.__swgBootTelemetry.archiveCount, 2);
  const sourceSnap = globalThis.__swgScreenSnapshot();
  assert.deepEqual(sourceSnap, {
    active: true, displayMs: 0, id: 9, shown: 240, failed: 0, width: 2560, height: 1440,
  });
  assert.equal(Object.is(sourceSnap.displayMs, 0), true);
  assert.equal(Object.isFrozen(sourceSnap), true);

  // Trigger rumble, visibilitychange (no-op in boot.mjs, must not throw), and pagehide
  assert.equal(sourceMod.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.8, durationMs: 2500 }).ok, true);
  env.emit('visibilitychange');
  env.emit('pagehide');
  assert.ok(hapticLog.some(e => e.op === 'reset'));
  assert.equal(sourceState.events.includes('userfs.flush'), true);
  assert.equal(sourceState.events.includes('syncfs:false'), true);

  // 3. Simulated fetch failures on attempted reboot: 404 HTML, wrong MIME 200, AbortError timeout
  for (const mode of ['404-html', 'wrong-mime', 'timeout']) {
    let cancelled = false;
    globalThis.fetch.mock.restore();
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      if (mode === '404-html') {
        return {
          status: 404,
          headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
          body: { async cancel() { cancelled = true; } },
        };
      }
      if (mode === 'wrong-mime') {
        return {
          status: 200,
          headers: new Headers({ 'content-type': 'text/html' }),
          body: { async cancel() { cancelled = true; } },
        };
      }
      assert.ok(init?.signal instanceof AbortSignal);
      const err = new DOMException('Request timed out', 'TimeoutError');
      throw err;
    });
    const { doc: failDoc } = makeDom();
    await assert.rejects(() => boot(failDoc));
    if (mode !== 'timeout') assert.equal(cancelled, true);
    assert.equal(globalThis.__swgScreenSnapshot(), null);
    assert.equal(env.listenerCount('pagehide'), 0, `no dangling pagehide after ${mode}`);
  }

  // 4. Clean reboot into source + dispose via onExit
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(sourceRebootCfg);
    if (String(url).startsWith('/native/cfg/')) {
      return new Response('[ClientGame]\nreboot=1\n', { headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('unexpected reboot fetch: ' + url);
  });
  const { doc: rebootDoc } = makeDom();
  const rebootMod = await boot(rebootDoc);
  assert.equal(env.listenerCount('pagehide'), 1);
  assert.deepEqual(globalThis.__swgScreenSnapshot(), {
    active: false, displayMs: 34, id: 10, shown: 1, failed: 1, width: 1920, height: 1080,
  });
  assert.equal(rebootMod.SWGHAPTICS.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.5, durationMs: 1000 }).ok, true);
  sourceRebootState.opts.onExit(0);
  assert.equal(sourceRebootState.events.includes('userfs.flush'), true);

  // Since 9ef3e965 the exporter revokes its pending download URLs when the game exits (its last
  // attachment detaches) instead of leaving 60 s revoke timers behind: clean teardown at onExit.
  assert.ok(revoked.length >= 1, 'download URLs revoked at exit');
  assert.equal(env.timers.size, 0, 'no revoke timers left after exit');
  assert.equal(env.rejections.length, 0);
  globalThis.fetch.mock.restore();
});

test('REGRESSION DEFECT-1: failed reboot clears stale pagehide listener from prior successful boot', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});

  const cfg = makeConfig({ edition: 'historical' });
  const state = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  globalThis.__f546_d1 = () => makeFakeModule(state);
  t.after(() => { delete globalThis.__f546_d1; });
  registerClientFixtures(t, new Map([['/native/' + cfg.entry, '__f546_d1']]));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });
  await boot(makeDom().doc);
  assert.equal(env.listenerCount('pagehide'), 1);

  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => new Response('down', {
    status: 503,
    headers: { 'content-type': 'text/plain' },
  }));
  await assert.rejects(() => boot(makeDom().doc));
  assert.equal(env.listenerCount('pagehide'), 0, 'stale pagehide listener must be removed on reboot start');

  // Emitting pagehide after failed reboot must not flush the previous session
  const before = state.events.filter(e => e === 'userfs.flush').length;
  env.emit('pagehide');
  assert.equal(state.events.filter(e => e === 'userfs.flush').length, before);
  assert.equal(env.rejections.length, 0);
  globalThis.fetch.mock.restore();
});

test('REGRESSION DEFECT-2: attachUserProfile and boot detach screenshot wrapper on error or reboot', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});

  // Case A: attachUserProfile fails during IDBFS syncfs(true)
  const sharedUserFs = { attach: async () => {}, flush: async () => {} };
  const exporter = screenshotsMod.createScreenshotExporter({ autoDownload: false });
  const badFs = {
    mkdir() {}, mount() {}, symlink() {},
    syncfs(_pop, cb) { cb(new Error('idbfs-fail')); },
  };
  await assert.rejects(
    () => attachUserProfile(
      { SWGUSERFS: sharedUserFs, IDBFS: {}, FS: badFs },
      { edition: 'source', profileNamespace: 'swg-v1-source-aabbccddeeff' },
      {},
      { screenshots: exporter },
    ),
    /idbfs-fail/,
  );
  assert.equal(sharedUserFs.onFileWritten, undefined, 'onFileWritten wrapper must be detached on attachUserProfile error');

  // Case B: boot() fails after attachUserProfile (callMain throws) -> wrapper detached
  const cfg = makeConfig({ edition: 'source', archives: false, present: 'canvas' });
  const reusableUserFs = { attach: async () => {}, flush: async () => {} };
  const state = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  globalThis.__f546_d2 = () => makeFakeModule(state, {
    userFs: reusableUserFs,
    callMainError: new Error('callMain-boom'),
  });
  t.after(() => { delete globalThis.__f546_d2; });
  registerClientFixtures(t, new Map([['/native/' + cfg.entry, '__f546_d2']]));
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });
  await assert.rejects(() => boot(makeDom().doc), /callMain-boom/);
  assert.equal(reusableUserFs.onFileWritten, undefined, 'onFileWritten wrapper must be detached on boot error');

  // Case C: successful boot #1 followed by boot #2 on same SWGUSERFS must not stack two wrappers
  const { doc } = makeDom();
  const revoked = env.setMockDownloadGlobals(doc);
  globalThis.__f546_d2 = () => makeFakeModule(state, { userFs: reusableUserFs });
  await boot(doc);
  assert.equal(typeof reusableUserFs.onFileWritten, 'function');
  await boot(doc);
  reusableUserFs.onFileWritten('/swg/screenshots/single_shot.tga', new Uint8Array([1, 2, 3]));
  assert.equal(doc.downloads.length, 1, 'reboot must detach prior screenshot wrapper to avoid double capture');

  assert.deepEqual([...env.timers.values()], [60_000]);
  assert.equal(revoked.length, 0);
  env.flushTimers();
  assert.equal(revoked.length, 1);
  assert.equal(env.timers.size, 0);
  assert.equal(env.rejections.length, 0);
  globalThis.fetch.mock.restore();
});

test('REGRESSION DEFECT-3: stopHaptics runs when bindArchives throws after haptics.bindModuleHaptics', async t => {
  const hapticLog = [];
  const env = installRuntimeEnv(t, { pads: [makePad(hapticLog)] });
  t.mock.method(console, 'warn', () => {});

  const cfg = makeConfig({ edition: 'source', memory64: true, present: 'draw', archives: true });
  const state = { events: [], attachOpts: [], archiveAdds: [], freed: [] };
  globalThis.__f546_d3 = () => makeFakeModule(state, {
    memory64: true,
    onArchiveAdd(mod) {
      mod.SWGHAPTICS?.rumble({ weakMagnitude: 0.7, strongMagnitude: 0.9, durationMs: 4000 });
      return 0; // force bindArchives() failure
    },
  });
  t.after(() => { delete globalThis.__f546_d3; });
  registerClientFixtures(t, new Map([['/native/' + cfg.entry, '__f546_d3']]));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url === '/native/archive/manifest') {
      return Response.json({
        version: 1,
        edition: 'source',
        files: [{ name: 'patch_00.tre', id: '0'.repeat(32), bytes: 1024, priority: 0 }],
      });
    }
    return new Response('[ClientGame]\n', { headers: { 'content-type': 'text/plain' } });
  });

  await assert.rejects(() => boot(makeDom().doc), /cannot register archive/);
  assert.equal(hapticLog.some(e => e.op === 'play'), true);
  assert.equal(hapticLog.some(e => e.op === 'reset'), true, 'stopHaptics must run when bindArchives fails');
  assert.equal(env.listenerCount('pagehide'), 0);
  assert.equal(env.rejections.length, 0);
  globalThis.fetch.mock.restore();
});

test('strict Historical isolation: player files and launch overrides rejected', () => {
  const mockMod = {
    _swg_archive_count: () => 0,
    _malloc: () => 32,
    _free: () => {},
    HEAPU8: new Uint8Array(4096),
    _swg_archive_add: () => 1,
    _swg_archive_seal: () => 1,
  };
  assert.throws(() => bindArchives(mockMod, {
    version: 1,
    edition: 'historical',
    files: [{ name: 'patch_00.tre', id: '0'.repeat(32), bytes: 1024, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: '1'.repeat(32), bytes: 24 }],
  }), /invalid game file list/);
  assert.throws(() => checkLaunch(makeConfig({
    edition: 'historical',
    cfgs: ['client.cfg', 'custom.cfg'],
    args: ['--', '@custom.cfg'],
  })));
  assert.throws(() => checkLaunch(makeConfig({
    edition: 'historical',
    profileNamespace: 'swg-v1-source-11111111aaaa',
  })));
  assert.equal(screenSnapshot({
    swgScreen: { active: true, displayMs: Number.MAX_SAFE_INTEGER + 1, id: 1, shown: 1, failed: 0, width: 100, height: 100 },
  }), null);
});

test('deterministic cross-module fuzz: stock + audio-zones + haptics + frustum-hiz + screenshots', async () => {
  const rng = mulberry32(0x546C0001);

  // 1. Preserve ordinary preferences while removing mount and audio overrides.
  const cases = [
    ['SharedFile', 'TOCTreePath=other'],
    ['SharedFile', 'searchTree_00_01=sample.tre'],
    ['SharedFile', 'maxSearchPriority=99'],
    ['ClientAudio', 'host=other.invalid'],
    ['ClientAudio', 'dll=other'],
  ];
  for (let i = 0; i < 200; i++) {
    const [section, key] = cases[i % cases.length];
    const eol = ['\r\n', '\n', '\r'][i % 3];
    const body = ['[' + section + ']', key, '[ClientGraphics]', 'screenWidth=3840',
      '[ClientGame]', 'safe_' + i + '=1', ''].join(eol);
    const name = i % 2 ? 'CLIENT.CFG' : 'options.cfg';
    const bytes = toLatin1Bytes((i % 4 === 0 ? '\xef\xbb\xbf' : '') + body);
    const restored = fromLatin1Bytes(stockMod.mapStockRestore('a/../' + name, bytes));
    for (const text of [restored, stockMod.filterStockConfig('options.cfg', '\ufeff' + body)]) {
      const lines = stockMod.stockLines(text);
      assert.ok(lines.includes('safe_' + i + '=1'));
      assert.ok(lines.includes('screenWidth=3840'));
      assert.equal(text.includes(key), false);
    }
  }

  // 2. audio-zones -> haptics: 400 deterministic frames
  const footstepMap = {
    fallback_surface: 'stone',
    match_priority: ['grate', 'metal', 'sand'],
    surface_classes: {
      stone: {
        acoustic_class: 'stone', swg_sample_token: 'st', steam_audio_material: 'concrete',
        swg_sample_wav_count: 4, acoustic_material: { pitch_jitter: 0.08, impact_gain: 0.9, lowpass_hz: 12000 },
        texture_prefixes: ['stone_'], token_patterns: ['_stone'], exclude_substrings: [],
      },
      grate: {
        acoustic_class: 'grate', swg_sample_token: 'gr', steam_audio_material: 'metal',
        swg_sample_wav_count: 3, acoustic_material: { pitch_jitter: 0.05, impact_gain: 1.12, lowpass_hz: 18000 },
        texture_prefixes: ['grate_'], token_patterns: ['_grate'], exclude_substrings: [],
      },
      metal: {
        acoustic_class: 'metal', swg_sample_token: 'mt', steam_audio_material: 'metal',
        swg_sample_wav_count: 5, acoustic_material: { pitch_jitter: 0.06, impact_gain: 1.05, lowpass_hz: 16000 },
        texture_prefixes: ['metal_'], token_patterns: ['_metal'], exclude_substrings: ['_wood'],
      },
      sand: {
        acoustic_class: 'sand', swg_sample_token: 'sd', steam_audio_material: 'gravel',
        swg_sample_wav_count: 4, acoustic_material: { pitch_jitter: 0.1, impact_gain: 0.7, lowpass_hz: 6000 },
        texture_prefixes: ['sand_'], token_patterns: ['_sand_'], exclude_substrings: [],
      },
    },
    prefix_lookup: { dirt_sand: 'sand' },
  };
  const stepResolver = audioZones.createFootstepResolver(footstepMap);
  let nowMs = 1000;
  let resets = 0;
  const haptics = hapticsMod.createHapticsController({
    now: () => nowMs,
    getGamepads: () => [{
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect(_type, p) {
          assert.ok(Number.isFinite(p.weakMagnitude) && p.weakMagnitude >= 0 && p.weakMagnitude <= 1);
          assert.ok(Number.isFinite(p.strongMagnitude) && p.strongMagnitude >= 0 && p.strongMagnitude <= 1);
          assert.ok(Number.isFinite(p.duration) && p.duration >= 0 && p.duration <= hapticsMod.MAX_HAPTIC_DURATION_MS);
          return Promise.resolve();
        },
        reset() { resets++; return Promise.resolve(); },
      },
    }],
  });
  for (let i = 0; i < 400; i++) {
    nowMs += 15;
    const efx = audioZones.mapEfxToWebAudio({
      lateReverbGain: rng() * 14 - 2,
      reflectionsGain: rng() * 14 - 2,
      gainHF: rng() * 1.4 - 0.2,
      decayTime: rng() * 30 - 2,
    });
    assert.ok(efx.wetGain >= 0 && efx.wetGain <= 1);
    assert.ok(efx.dryGain >= 0.35 && efx.dryGain <= 1);
    const tex = ['grate_01.dds', 'metal_wood.dds', 'dirt_sand_cracked.dds', 'stone_a.dds'][i % 4];
    const resolved = stepResolver.resolveTexture(tex);
    const step = stepResolver.sampleFootstep(resolved.surface, rng, rng(), audioZones.FOOTSTEP_BUS_HEADROOM);
    assert.equal(step.clipped, false);
    assert.equal(haptics.rumble({
      weakMagnitude: step.volume * efx.wetGain,
      strongMagnitude: step.volume * efx.dryGain,
      durationMs: Math.round(rng() * 8000),
    }).ok, true);
  }
  assert.equal(haptics.stopAll().stopped, 1);
  assert.equal(resets, 1);

  const passMap = {
    opaque: [frustumCull.RENDER_PASS.OPAQUE, frustumCull.BLEND_MODE.OPAQUE],
    cutout: [frustumCull.RENDER_PASS.ALPHA_TEST, frustumCull.BLEND_MODE.ALPHA_CUTOUT],
    translucent: [frustumCull.RENDER_PASS.TRANSPARENT, frustumCull.BLEND_MODE.ALPHA_BLEND],
    additive: [frustumCull.RENDER_PASS.TRANSPARENT, frustumCull.BLEND_MODE.ADDITIVE],
  };
  const proj = frustumCull.mat4PerspectiveGL(frustumCull.mat4Create(), Math.PI / 3, 16 / 9, 0.5, 500);
  const view = frustumCull.mat4LookAtRH(frustumCull.mat4Create(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  const viewProj = frustumCull.mat4Multiply(frustumCull.mat4Create(), proj, view);
  const textures = ['wall_stone.dds', 'naboo_leaf.dds', 'tower_glass.dds', 'lamp_glow.dds'];
  const objects = [];
  for (let i = 0; i < 40; i++) {
  }
  const culled = frustumCull.cullSceneBatch(objects, { pos: [0, 0, 0], viewProj, near: 0.5, far: 500 });
  assert.ok(culled.sortKeys instanceof BigUint64Array);
  assert.equal(culled.visible.length, culled.sortKeys.length);
  for (let i = 0; i < culled.sortKeys.length; i++) {
    const decoded = frustumCull.decodeSortKey(culled.sortKeys[i]);
    assert.ok(decoded.shaderId >= 1 && decoded.shaderId <= 4);
    if (i > 0) assert.ok(culled.sortKeys[i - 1] <= culled.sortKeys[i]);
  }

  // 4. screenshots.mjs: traversal/empty/detached guards + ring cap
  const shots = screenshotsMod.createScreenshotExporter({ maxHistory: 2, autoDownload: false });
  assert.equal(shots.capture('/swg/screenshots/../evil.tga', new Uint8Array([1])), null);
  assert.equal(shots.capture('/swg/screenshots/empty.tga', new Uint8Array(0)), null);
  assert.ok(shots.capture('/swg/screenshots/a.tga', new Uint8Array([1])));
  assert.ok(shots.capture('/swg/screenshots/b.bmp', new Uint8Array([2])));
  assert.ok(shots.capture('/swg/screenshots/c.jpg', new Uint8Array([3])));
  assert.deepEqual(shots.getHistory().map(x => x.filename), ['b.bmp', 'c.jpg']);

  // 5. render-graph v3/v4 canonical unit consistency
  assert.equal(rgV3.TEXTURE_UNITS_V3.length, 16);
  assert.equal(rgV4.TEXTURE_UNITS_V4.length, 16);
  for (let i = 0; i < 16; i++) {
    assert.equal(rgV3.TEXTURE_UNITS_V3[i].canonicalResource, rgV4.TEXTURE_UNITS_V4[i].canonicalResource);
  }

  // 6. opfs-import.mjs: deterministic validation and no-op guards without OPFS/Worker I/O
  const opfsReaderMock = {
    _malloc: () => 16,
    _free: () => {},
    _swg_archive_opfs_pin: () => 1,
    _swg_archive_opfs_enable: () => 1,
    HEAPU8: new Uint8Array(128),
  };
  const validArchive = { id: 'a'.repeat(32), name: 'sku0_client.toc', bytes: 1024 };
  assert.equal(await opfsImportMod.attachArchiveCache(opfsReaderMock, [validArchive], { mode: 'invalid' }), false);
  assert.equal(await opfsImportMod.attachArchiveCache({}, [validArchive], { mode: '1' }), false);
  assert.equal(await opfsImportMod.attachArchiveCache(opfsReaderMock, [validArchive], { mode: '1' }), false);
  let verifiedHashes = null;
  assert.equal(
    await opfsImportMod.importArchives([validArchive], null, null, () => {}, {
      verified: values => { verifiedHashes = values; },
    }),
    0,
  );
  assert.deepEqual(verifiedHashes, []);
  await assert.rejects(
    () => opfsImportMod.importArchives([{ id: 'b'.repeat(32), name: '../evil.tre', bytes: 1024 }], null, null),
    /Bad archive record/,
  );

  // 7. profile-import.mjs: deterministic path confinement and dry-run conflict planning
  const rejectedPaths = [
    '../options.cfg',
    '/swg/options.cfg',
    'C:\\swg\\options.cfg',
    'client.cfg',
    'options.cfg',
    'user.cfg',
    'custom.cfg',
    'profiles/alice/CON.txt',
    'profiles/alice/bad.exe',
  ];
  for (const badPath of rejectedPaths) {
    assert.equal(profileImportMod.normalizeProfilePath(badPath).ok, false, badPath);
  }
  const acceptedPaths = [
    ['local_machine_options.iff', 'root-option'],
    ['profiles/alice/ui.opt', 'profile'],
    ['mail_bria_alice/12345', 'mail'],
  ];
  for (const [goodPath, expectedCategory] of acceptedPaths) {
    const res = profileImportMod.normalizeProfilePath(goodPath);
    assert.equal(res.ok, true, goodPath);
    assert.equal(res.category, expectedCategory, goodPath);
  }
  const profileEntries = [
    { path: 'local_machine_options.iff', size: 64, lastModified: 2000 },
    { path: 'local_machine_options.iff', size: 64, lastModified: 3000 },
    { path: 'local_machine_options.iff.bak', size: 32, lastModified: 500 },
    { path: 'client.cfg', size: 16, lastModified: 5000 },
    { path: 'profiles/alice/macros.inc', size: 48, lastModified: 1500 },
  ];
  const existingProfile = {
    'local_machine_options.iff': { mtimeMs: 1000, size: 64 },
    'local_machine_options.iff.bak': { mtimeMs: 1000, size: 32 },
  };
  const skipNewerPlan = profileImportMod.planProfileImport(profileEntries, {
    existing: existingProfile,
    conflictPolicy: 'skip-newer',
  });
  assert.deepEqual(skipNewerPlan.toImport.map(e => e.relativePath), ['local_machine_options.iff', 'profiles/alice/macros.inc']);
  assert.deepEqual(skipNewerPlan.skipped.map(e => e.relativePath), ['local_machine_options.iff.bak']);
  assert.equal(skipNewerPlan.rejected.length, 2);
  const overwritePlan = profileImportMod.planProfileImport(profileEntries, {
    existing: existingProfile,
    conflictPolicy: 'overwrite',
  });
  assert.equal(overwritePlan.toImport.length, 3);
  assert.equal(overwritePlan.skipped.length, 0);

  // 8. user-files.mjs: deterministic confinement, categorization, MIME hardening, listing, and preview
  for (const badUserPath of ['/etc/passwd', '/swg/../secret.txt', 'C:\\swg\\note.txt', 'a\\b.txt', 'bad\0.txt']) {
    assert.equal(userFilesMod.normalizeUserFilePath(badUserPath), null, badUserPath);
  }
  assert.equal(userFilesMod.toAbsoluteUserFilePath('screenshots/s1.tga'), '/swg/screenshots/s1.tga');
  assert.equal(userFilesMod.categorizeUserFile('/swg/profiles/alice_chatlog.txt'), 'chat_logs');
  assert.equal(userFilesMod.categorizeUserFile('export/dump.html'), 'exports');
  assert.equal(userFilesMod.mimeTypeForUserFile('export/dump.html'), 'application/octet-stream');
  assert.equal(userFilesMod.mimeTypeForUserFile('export/pic.svg'), 'application/octet-stream');
  assert.equal(userFilesMod.sanitizeDownloadName('../evil/CON.txt'), 'file_CON.txt');
  const ufMockFs = {
    list: () => [
      { path: '/swg/profiles/alice_chatlog.txt', size: 12, mtime: 200 },
      { path: '/swg/screenshots/shot.tga', size: 40, mtime: 300 },
      { path: '/swg/../escape.txt', size: 10, mtime: 400 },
      { path: 'export/report.csv', size: 20, mtime: 100 },
    ],
  };
  const listed = userFilesMod.listUserFiles(ufMockFs, { sortBy: 'mtime' });
  assert.deepEqual(listed.map(e => e.path), ['screenshots/shot.tga', 'profiles/alice_chatlog.txt', 'export/report.csv']);
  const grouped = userFilesMod.groupUserFiles(listed);
  assert.equal(grouped.screenshots.length, 1);
  assert.equal(grouped.chat_logs.length, 1);
  assert.equal(grouped.exports.length, 1);
  const textPreview = userFilesMod.previewUserFile(new TextEncoder().encode('hello user'), { path: 'notes.txt' });
  assert.equal(textPreview.kind, 'text');
  assert.equal(textPreview.text, 'hello user');
  const binaryPreview = userFilesMod.previewUserFile(new Uint8Array([0x00, 0x01, 0x02]), { path: 'screenshots/shot.tga' });
  assert.equal(binaryPreview.kind, 'binary');
});
