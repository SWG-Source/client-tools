import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const TOP_KEYS = ['archiveCount', 'cfgCount', 'edition', 'memory64', 'present', 'profileMode', 'stages'];
const STAGE_KEYS = [
  'archiveBindMs',
  'cfgsMs',
  'configMs',
  'manifestMs',
  'moduleInitMs',
  'profileMs',
  'totalMs',
  'wasmImportMs',
];

const BASE_FORBIDDEN = [
  '/home',
  '/mnt',
  '/tmp',
  '/etc',
  '/swg',
  '/profile',
  '\\',
  'C:',
  'secret',
  'swg-v1-',
  'ws://',
  'token',
  'bootId',
  'profileNamespace',
  'sku0_client.toc',
  'defaultLights.iff',
  'client.cfg',
  'custom.cfg',
  'options.cfg',
  'user.cfg',
  'isolated',
  'folder',
  'changed',
  'Cannot read',
  'boom',
  'error',
];

let fixtureCounter = 0;

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'source';
  const source = edition === 'source';
  return {
    ready: true,
    bootId: 'a'.repeat(32),
    edition,
    entry: `boot-err-fixture-${++fixtureCounter}.mjs`,
    present: 'draw',
    cfgs: source ? ['client.cfg', 'custom.cfg', 'options.cfg'] : ['client.cfg'],
    args: ['--'],
    profileNamespace: `swg-v1-${edition}-0123456789ab`,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: true,
    ...overrides,
  };
}

function makeManifest(overrides = {}) {
  return {
    version: 1,
    edition: 'source',
    files: [{ name: 'sku0_client.toc', id: 'b'.repeat(32), bytes: 72, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: 'c'.repeat(32), bytes: 24 }],
    ...overrides,
  };
}

function makeDom() {
  const classes = new Set();
  const status = {
    textContent: '',
    hidden: false,
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: name => classes.has(name),
    },
  };
  const canvas = { focused: false, focus() { this.focused = true; } };
  const draw = { hidden: false };
  const doc = { getElementById: id => ({ status, canvas, draw })[id] ?? null };
  return { doc, status, canvas, draw, classes };
}

function installBootEnv(t, { isolated = true } = {}) {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  const savedAddListener = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const listeners = new Map();

  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;

    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;

    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;

    if (savedAddListener) Object.defineProperty(globalThis, 'addEventListener', savedAddListener);
    else delete globalThis.addEventListener;

    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
    else delete globalThis.navigator;
  });

  Object.defineProperty(globalThis, 'crossOriginIsolated', {
    value: isolated,
    configurable: true,
    writable: true,
  });
  delete globalThis.__swgBootTelemetry;

  Object.defineProperty(globalThis, 'addEventListener', {
    value(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    configurable: true,
    writable: true,
  });

  return {
    listeners,
    emit(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    installFakeGamepad() {
      let playCalls = 0;
      let resetCalls = 0;
      const pad = {
        index: 0,
        connected: true,
        vibrationActuator: {
          effects: ['dual-rumble'],
          playEffect() { playCalls++; return Promise.resolve('complete'); },
          reset() { resetCalls++; return Promise.resolve('complete'); },
        },
      };
      Object.defineProperty(globalThis, 'navigator', {
        value: { getGamepads: () => [pad] },
        configurable: true,
      });
      return {
        get playCalls() { return playCalls; },
        get resetCalls() { return resetCalls; },
      };
    },
  };
}

function registerSwgClientFixture(t, entry, source) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
}

function standardClientSource(stateKey) {
  return `
    export default async function SwgClient(opts) {
      const state = globalThis[${JSON.stringify(stateKey)}];
      state.opts = opts;
      state.calls.push('SwgClient');
      let added = 0;
      const heap = new Uint8Array(4096);
      const mod = {
        HEAPU8: heap,
        IDBFS: { kind: 'idbfs' },
        SWGUSERFS: {
          async attach(arg) {
            state.calls.push('SWGUSERFS.attach');
            if (state.userFsAttachError) throw state.userFsAttachError;
            state.attachArg = arg;
          },
          flush() {
            state.calls.push('SWGUSERFS.flush');
            state.userFsFlushCalls++;
          },
        },
        FS: {
          mkdir(p) { state.calls.push('FS.mkdir:' + p); },
          mount(_fs, _opts, p) { state.calls.push('FS.mount:' + p); },
          symlink(src, dst) { state.calls.push('FS.symlink:' + src + '->' + dst); },
          writeFile(p) { state.calls.push('FS.writeFile:' + p); },
          chdir(p) { state.calls.push('FS.chdir:' + p); },
          syncfs(populate, cb) {
            state.calls.push(populate ? 'FS.syncfs:load' : 'FS.syncfs:save');
            if (populate) {
              if (state.syncfsLoadError) { cb?.(state.syncfsLoadError); return; }
            } else {
              state.syncfsSaveCalls++;
            }
            cb?.(null);
          },
        },
        _malloc() {
          state.calls.push('_malloc');
          return state.mallocResult ?? 64n;
        },
        _free() {
          state.calls.push('_free');
        },
        _swg_archive_count: () => added,
        _swg_archive_add() {
          state.calls.push('_swg_archive_add');
          if (state.archiveAddFail) return 0;
          added++;
          return 1;
        },
        _swg_archive_seal() {
          state.calls.push('_swg_archive_seal');
          if (state.archiveSealReturn !== undefined) return state.archiveSealReturn;
          return added;
        },
        callMain(args) {
          state.calls.push('callMain');
          state.callMainArgs = args;
          if (state.callMainError) throw state.callMainError;
        },
      };
      if (state.onDuringInit) state.onDuringInit(opts, mod);
      if (state.initError) throw state.initError;
      return mod;
    }
  `;
}

function makeClientState(t, overrides = {}) {
  const key = `__swgBootErrState_${++fixtureCounter}`;
  const state = {
    calls: [],
    opts: null,
    attachArg: null,
    callMainArgs: null,
    userFsFlushCalls: 0,
    syncfsSaveCalls: 0,
    ...overrides,
  };
  globalThis[key] = state;
  t.after(() => { delete globalThis[key]; });
  return { key, state };
}

function assertCleanTelemetry(telemetry, { extraForbidden = [] } = {}) {
  assert.ok(telemetry, 'expected globalThis.__swgBootTelemetry to be finalized');
  assert.deepEqual(Object.keys(telemetry).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(telemetry.stages).sort(), STAGE_KEYS);
  assert.equal(typeof telemetry.stages.totalMs, 'number');
  assert.ok(Number.isFinite(telemetry.stages.totalMs) && telemetry.stages.totalMs >= 0);

  for (const key of STAGE_KEYS) {
    const val = telemetry.stages[key];
    assert.ok(val === null || (typeof val === 'number' && Number.isFinite(val) && val >= 0),
      `stage ${key} must be null or non-negative finite number, got ${String(val)}`);
  }

  // Stage timings are strictly validated above as null or finite non-negative numbers.
  // Exclude them from substring matching so e.g. `"cfgsMs":0.404` cannot falsely match `"404"`.
  const { stages: _stages, ...nonTimingTelemetry } = telemetry;
  const serialized = JSON.stringify(telemetry);
  const nonTimingLower = JSON.stringify(nonTimingTelemetry).toLowerCase();
  for (const forbidden of [...BASE_FORBIDDEN, ...extraForbidden]) {
    assert.equal(nonTimingLower.includes(forbidden.toLowerCase()), false,
      `telemetry leaked "${forbidden}": ${serialized}`);
  }
}

test('boot() rejects when crossOriginIsolated is false and finalizes clean telemetry', async t => {
  installBootEnv(t, { isolated: false });
  const { doc } = makeDom();
  let fetchCalled = false;
  t.mock.method(globalThis, 'fetch', async () => { fetchCalled = true; throw new Error('unexpected fetch'); });

  await assert.rejects(() => boot(doc), /This page is not cross-origin isolated\./);
  assert.equal(fetchCalled, false, 'must not fetch config.json before isolation check');

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel);
  assert.equal(tel.edition, null);
  assert.equal(tel.present, null);
  assert.equal(tel.memory64, false);
  assert.equal(tel.profileMode, null);
  assert.equal(tel.archiveCount, 0);
  assert.equal(tel.cfgCount, 0);
  assert.equal(tel.stages.configMs, null);
  assert.equal(tel.stages.manifestMs, null);
  assert.equal(tel.stages.wasmImportMs, null);
  assert.equal(tel.stages.moduleInitMs, null);
  assert.equal(tel.stages.cfgsMs, null);
  assert.equal(tel.stages.profileMs, null);
  assert.equal(tel.stages.archiveBindMs, null);
});

test('boot() rejects on config.json HTTP error, non-JSON error, and network failure without leaking paths', async t => {
  for (const scenario of [
    {
      name: 'HTTP 500 with JSON error containing host path',
      impl: async () => Response.json({ error: '/home/alice/secret/config-boom' }, { status: 500 }),
      match: /config-boom/,
      extraForbidden: ['alice', 'config-boom'],
    },
    {
      name: 'HTTP 503 with non-JSON body',
      impl: async () => new Response('<html>/mnt/secret/down</html>', { status: 503 }),
      match: /^Error: 503$|503/,
      extraForbidden: ['down', 'html'],
    },
    {
      name: 'network rejection with host path',
      impl: async () => { throw new Error('/tmp/secret-net-err'); },
      match: /secret-net-err/,
      extraForbidden: ['secret-net-err'],
    },
  ]) {
    await t.test(scenario.name, async sub => {
      installBootEnv(sub);
      const { doc } = makeDom();
      sub.mock.method(globalThis, 'fetch', scenario.impl);

      await assert.rejects(() => boot(doc), scenario.match);
      const tel = globalThis.__swgBootTelemetry;
      assertCleanTelemetry(tel, { extraForbidden: scenario.extraForbidden });
      assert.equal(tel.edition, null);
      assert.equal(typeof tel.stages.configMs, 'number');
      assert.equal(tel.stages.manifestMs, null);
    });
  }
});

test('boot() rejects when config.ready is false and finalizes partial telemetry', async t => {
  installBootEnv(t);
  const { doc } = makeDom();
  const config = makeConfig({ ready: false });
  const requested = [];

  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(url);
    if (url === '/native/config.json') return Response.json(config);
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /Choose a game folder in the web client first\./);
  assert.deepEqual(requested, ['/native/config.json']);

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: [config.bootId, config.profileNamespace, config.entry, config.udp] });
  assert.equal(tel.edition, null);
  assert.equal(tel.present, null);
  assert.equal(tel.cfgCount, 0);
  assert.equal(typeof tel.stages.configMs, 'number');
  assert.equal(tel.stages.manifestMs, null);
});

test('boot() rejects on invalid launch selection (checkLaunch) before reading manifest', async t => {
  for (const [label, override] of [
    ['bad bootId', { bootId: 'not-hex' }],
    ['unknown edition', { edition: 'modded', profileNamespace: 'swg-v1-modded-0123456789ab' }],
    ['mismatched profileNamespace', { profileNamespace: 'swg-v1-historical-0123456789ab' }],
    ['duplicate cfgs', { cfgs: ['client.cfg', 'client.cfg', 'custom.cfg'] }],
    ['disallowed cfg traversal', { cfgs: ['../secret.cfg', 'custom.cfg', 'options.cfg'] }],
    ['wrong args vector', { args: ['--', '@other.cfg'] }],
  ]) {
    await t.test(label, async sub => {
      installBootEnv(sub);
      const { doc } = makeDom();
      const config = makeConfig(override);
      const requested = [];

      sub.mock.method(globalThis, 'fetch', async url => {
        requested.push(url);
        if (url === '/native/config.json') return Response.json(config);
        throw new Error('unexpected fetch: ' + url);
      });

      await assert.rejects(() => boot(doc), /Invalid native selection\. Reload the page\./);
      assert.deepEqual(requested, ['/native/config.json']);

      const tel = globalThis.__swgBootTelemetry;
      assertCleanTelemetry(tel, { extraForbidden: [config.entry, config.udp, 'modded', 'other.cfg'] });
      assert.equal(tel.edition, null);
      assert.equal(tel.present, null);
      assert.equal(tel.cfgCount, 0);
      assert.equal(typeof tel.stages.configMs, 'number');
      assert.equal(tel.stages.manifestMs, null);
    });
  }
});

test('boot() rejects on archive manifest fetch failure and sends required boot headers', async t => {
  installBootEnv(t);
  const { doc } = makeDom();
  const config = makeConfig();
  let seenHeaders = null;

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') {
      seenHeaders = init?.headers;
      return Response.json({ error: '/mnt/secret/manifest-fail' }, { status: 409 });
    }
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /manifest-fail/);
  assert.deepEqual(seenHeaders, { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': config.bootId });

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: [config.bootId, config.profileNamespace, config.entry, 'manifest-fail'] });
  assert.equal(tel.edition, 'source');
  assert.equal(tel.present, 'draw');
  assert.equal(tel.cfgCount, 3);
  assert.equal(typeof tel.stages.configMs, 'number');
  assert.equal(typeof tel.stages.manifestMs, 'number');
  assert.equal(tel.stages.wasmImportMs, null);
});

test('boot() rejects when catalog edition differs from config edition (edition change mid-boot)', async t => {
  installBootEnv(t);
  const { doc } = makeDom();
  const config = makeConfig({ edition: 'source' });
  const manifest = makeManifest({ edition: 'historical' });

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /The game edition changed\. Reload the page\./);

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: [config.bootId, config.profileNamespace, config.entry, 'historical'] });
  assert.equal(tel.edition, 'source');
  assert.equal(typeof tel.stages.configMs, 'number');
  assert.equal(typeof tel.stages.manifestMs, 'number');
  assert.equal(tel.stages.wasmImportMs, null);
});

test('boot() rejects when dynamic WASM module import fails', async t => {
  installBootEnv(t);
  const { doc, draw } = makeDom();
  const config = makeConfig({ entry: `missing-wasm-${++fixtureCounter}.mjs` });
  const manifest = makeManifest();

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + config.entry) return next(specifier, context);
      throw new Error('/home/alice/secret/import-missing.mjs');
    },
  });
  t.after(() => hooks.deregister());

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /import-missing/);
  assert.equal(draw.hidden, true);

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: [config.entry, 'import-missing', 'alice'] });
  assert.equal(typeof tel.stages.configMs, 'number');
  assert.equal(typeof tel.stages.manifestMs, 'number');
  assert.equal(typeof tel.stages.wasmImportMs, 'number');
  assert.equal(tel.stages.moduleInitMs, null);
});

test('boot() rejects when SwgClient() initialization fails and finalizes telemetry', async t => {
  installBootEnv(t);
  const { doc, canvas, status } = makeDom();
  const config = makeConfig();
  const manifest = makeManifest();
  const { key, state } = makeClientState(t, { initError: new Error('/home/alice/secret/wasm-init-boom') });
  registerSwgClientFixture(t, config.entry, standardClientSource(key));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /wasm-init-boom/);
  assert.equal(canvas.focused, true);
  assert.equal(status.hidden, true);
  assert.deepEqual(state.calls, ['SwgClient']);

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: [config.entry, 'wasm-init-boom', 'alice'] });
  assert.equal(typeof tel.stages.wasmImportMs, 'number');
  assert.equal(typeof tel.stages.moduleInitMs, 'number');
  assert.equal(tel.stages.cfgsMs, null);
});

test('boot() rejects on missing/404 cfg and network error during cfg fetch without calling callMain', async t => {
  await t.test('404 on second cfg stops boot before confirmSelection/profile/callMain', async sub => {
    installBootEnv(sub);
    const { doc } = makeDom();
    const config = makeConfig();
    const manifest = makeManifest();
    const { key, state } = makeClientState(sub);
    registerSwgClientFixture(sub, config.entry, standardClientSource(key));

    sub.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === '/native/config.json') return Response.json(config);
      if (url === '/native/archive/manifest') return Response.json(manifest);
      if (url === '/native/cfg/client.cfg') {
        assert.equal(init?.headers?.['X-SWG-Boot'], config.bootId);
        return new Response('[Client]\n', { status: 200 });
      }
      if (url === '/native/cfg/custom.cfg') {
        return new Response('missing', { status: 404 });
      }
      if (url === '/native/cfg/options.cfg') {
        return new Response('[ClientGraphics]\nscreenWidth=3840\n', { status: 200 });
      }
      throw new Error('unexpected fetch: ' + url);
    });

    await assert.rejects(() => boot(doc), /Cannot read custom\.cfg \(404\)\./);
    assert.equal(state.calls.includes('FS.writeFile:/swg/custom.cfg'), false);
    assert.equal(state.calls.includes('SWGUSERFS.attach'), false);
    assert.equal(state.calls.includes('callMain'), false);

    const tel = globalThis.__swgBootTelemetry;
    assertCleanTelemetry(tel, { extraForbidden: [config.bootId, config.entry, '404'] });
    assert.equal(typeof tel.stages.cfgsMs, 'number');
    assert.equal(tel.stages.profileMs, null);
  });

  await t.test('network rejection during cfg fetch with host path stays out of telemetry', async sub => {
    installBootEnv(sub);
    const { doc } = makeDom();
    const config = makeConfig();
    const manifest = makeManifest();
    const { key, state } = makeClientState(sub);
    registerSwgClientFixture(sub, config.entry, standardClientSource(key));

    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (url === '/native/archive/manifest') return Response.json(manifest);
      if (String(url).startsWith('/native/cfg/')) throw new Error('/mnt/secret/cfg-io-boom');
      throw new Error('unexpected fetch: ' + url);
    });

    await assert.rejects(() => boot(doc), /cfg-io-boom/);
    assert.equal(state.calls.includes('callMain'), false);

    const tel = globalThis.__swgBootTelemetry;
    assertCleanTelemetry(tel, { extraForbidden: ['cfg-io-boom'] });
    assert.equal(typeof tel.stages.cfgsMs, 'number');
    assert.equal(tel.stages.profileMs, null);
  });
});

test('boot() rejects when selection or edition changes mid-boot (post-cfg and pre-callMain)', async t => {
  for (const scenario of [
    {
      name: 'edition changed after cfgs fetched (before profile attach)',
      failOnConfigCall: 2,
      mutatedConfig: () => makeConfig({ edition: 'historical' }),
      expectProfileAttach: false,
      expectArchiveBind: false,
    },
    {
      name: 'bootId changed after cfgs fetched (same edition)',
      failOnConfigCall: 2,
      mutatedConfig: base => ({ ...base, bootId: '9'.repeat(32) }),
      expectProfileAttach: false,
      expectArchiveBind: false,
    },
    {
      name: 'edition changed right before callMain (after archive bind)',
      failOnConfigCall: 3,
      mutatedConfig: () => makeConfig({ edition: 'historical' }),
      expectProfileAttach: true,
      expectArchiveBind: true,
    },
  ]) {
    await t.test(scenario.name, async sub => {
      installBootEnv(sub);
      const { doc } = makeDom();
      const config = makeConfig();
      const manifest = makeManifest();
      const { key, state } = makeClientState(sub);
      registerSwgClientFixture(sub, config.entry, standardClientSource(key));
      let configCalls = 0;

      sub.mock.method(globalThis, 'fetch', async url => {
        if (url === '/native/config.json') {
          configCalls++;
          return Response.json(configCalls === scenario.failOnConfigCall ? scenario.mutatedConfig(config) : config);
        }
        if (url === '/native/archive/manifest') return Response.json(manifest);
        if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
        throw new Error('unexpected fetch: ' + url);
      });

      await assert.rejects(() => boot(doc), /The game selection changed\. Reload the page\./);
      assert.equal(state.calls.includes('SWGUSERFS.attach'), scenario.expectProfileAttach);
      assert.equal(state.calls.includes('_swg_archive_seal'), scenario.expectArchiveBind);
      assert.equal(state.calls.includes('FS.chdir:/swg'), false);
      assert.equal(state.calls.includes('callMain'), false);

      const tel = globalThis.__swgBootTelemetry;
      assertCleanTelemetry(tel, { extraForbidden: [config.bootId, config.profileNamespace, config.entry, 'historical'] });
      assert.equal(tel.edition, 'source');
      assert.equal(typeof tel.stages.cfgsMs, 'number');
      if (scenario.expectArchiveBind) {
        assert.equal(typeof tel.stages.profileMs, 'number');
        assert.equal(typeof tel.stages.archiveBindMs, 'number');
        assert.equal(tel.archiveCount, 2);
      } else {
        assert.equal(tel.stages.profileMs, null);
        assert.equal(tel.stages.archiveBindMs, null);
      }
    });
  }
});

test('boot() rejects on profile attach or IDBFS syncfs load failure without calling callMain', async t => {
  for (const scenario of [
    {
      name: 'SWGUSERFS.attach rejection',
      stateOverrides: { userFsAttachError: new Error('/home/secret/userfs-fail') },
      match: /userfs-fail/,
      extraForbidden: ['userfs-fail'],
    },
    {
      name: 'IDBFS syncfs(true) callback error',
      stateOverrides: { syncfsLoadError: new Error('/tmp/secret/idbfs-fail') },
      match: /idbfs-fail/,
      extraForbidden: ['idbfs-fail'],
    },
  ]) {
    await t.test(scenario.name, async sub => {
      installBootEnv(sub);
      const { doc } = makeDom();
      const config = makeConfig();
      const manifest = makeManifest();
      const { key, state } = makeClientState(sub, scenario.stateOverrides);
      registerSwgClientFixture(sub, config.entry, standardClientSource(key));

      sub.mock.method(globalThis, 'fetch', async url => {
        if (url === '/native/config.json') return Response.json(config);
        if (url === '/native/archive/manifest') return Response.json(manifest);
        if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
        throw new Error('unexpected fetch: ' + url);
      });

      await assert.rejects(() => boot(doc), scenario.match);
      assert.equal(state.calls.includes('callMain'), false);

      const tel = globalThis.__swgBootTelemetry;
      assertCleanTelemetry(tel, { extraForbidden: scenario.extraForbidden });
      assert.equal(typeof tel.stages.profileMs, 'number');
      assert.equal(tel.profileMode, null);
      assert.equal(tel.stages.archiveBindMs, null);
    });
  }
});

test('boot() rejects when bindArchives fails, frees staging memory, and skips callMain', async t => {
  for (const scenario of [
    {
      name: '_malloc returns 0',
      stateOverrides: { mallocResult: 0 },
      expectFree: false,
      match: /cannot stage native archive catalog/,
    },
    {
      name: '_swg_archive_add returns 0',
      stateOverrides: { archiveAddFail: true },
      expectFree: true,
      match: /cannot register archive/,
    },
    {
      name: '_swg_archive_seal returns mismatched count',
      stateOverrides: { archiveSealReturn: 999 },
      expectFree: true,
      match: /cannot seal archive catalog/,
    },
  ]) {
    await t.test(scenario.name, async sub => {
      installBootEnv(sub);
      const { doc } = makeDom();
      const config = makeConfig();
      const manifest = makeManifest();
      const { key, state } = makeClientState(sub, scenario.stateOverrides);
      registerSwgClientFixture(sub, config.entry, standardClientSource(key));

      sub.mock.method(globalThis, 'fetch', async url => {
        if (url === '/native/config.json') return Response.json(config);
        if (url === '/native/archive/manifest') return Response.json(manifest);
        if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
        throw new Error('unexpected fetch: ' + url);
      });

      await assert.rejects(() => boot(doc), scenario.match);
      assert.equal(state.calls.includes('_free'), scenario.expectFree);
      assert.equal(state.calls.includes('callMain'), false);

      const tel = globalThis.__swgBootTelemetry;
      assertCleanTelemetry(tel, { extraForbidden: ['catalog', 'register', 'seal'] });
      assert.equal(typeof tel.stages.archiveBindMs, 'number');
      assert.equal(tel.archiveCount, 0);
    });
  }
});

test('boot() publishes telemetry once before callMain and keeps it stable if callMain throws', async t => {
  installBootEnv(t);
  const { doc } = makeDom();
  const config = makeConfig({ archives: false });
  const { key, state } = makeClientState(t);
  let snapshotDuringCallMain = null;
  state.callMainError = new Error('/home/secret/main-crash');
  registerSwgClientFixture(t, config.entry, `
    export default async function SwgClient(opts) {
      const state = globalThis[${JSON.stringify(key)}];
      state.opts = opts;
      return {
        IDBFS: { kind: 'idbfs' },
        FS: {
          mkdir() {}, mount() {}, symlink() {}, writeFile() {}, chdir() {},
          syncfs(_p, cb) { cb?.(null); },
        },
        callMain() {
          state.snapshotDuringCallMain = globalThis.__swgBootTelemetry;
          throw state.callMainError;
        },
      };
    }
  `);

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });
  const warnMock = t.mock.method(console, 'warn', () => {});

  await assert.rejects(() => boot(doc), /main-crash/);
  snapshotDuringCallMain = state.snapshotDuringCallMain;
  assert.ok(snapshotDuringCallMain, 'telemetry should be published before callMain()');
  assert.equal(globalThis.__swgBootTelemetry, snapshotDuringCallMain,
    'finally block must not overwrite already-published telemetry');
  assert.equal(warnMock.mock.callCount(), 1, 'should warn when archives=false or archive exports absent');

  const tel = globalThis.__swgBootTelemetry;
  assertCleanTelemetry(tel, { extraForbidden: ['main-crash'] });
  assert.equal(tel.stages.manifestMs, null);
  assert.equal(tel.stages.archiveBindMs, null);
});

test('onExit, onAbort, and pagehide invoke haptics.stopAll() and userProfile.flush()', async t => {
  const env = installBootEnv(t);
  const gamepad = env.installFakeGamepad();
  const { doc, status, classes } = makeDom();
  const config = makeConfig();
  const manifest = makeManifest();
  const { key, state } = makeClientState(t);
  registerSwgClientFixture(t, config.entry, standardClientSource(key));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const Module = await boot(doc);
  assert.ok(Module.SWGHAPTICS, 'expected haptics controller bound to Module.SWGHAPTICS');
  assert.equal(typeof state.opts?.onExit, 'function');
  assert.equal(typeof state.opts?.onAbort, 'function');

  await t.test('failed profile writes cannot hide the original abort or block the other save', async t => {
    const before = state.syncfsSaveCalls;
    const warnings = t.mock.method(console, 'warn', () => {});
    const flush = t.mock.method(Module.SWGUSERFS, 'flush', () => { throw Error('storage unavailable'); });
    state.opts.onAbort('game error');
    assert.equal(status.textContent, 'The native client stopped: game error');
    assert.equal(state.syncfsSaveCalls, before + 1);
    flush.mock.mockImplementation(() => Promise.reject(Error('disk full')));
    state.opts.onAbort('next error');
    await Promise.resolve();
    assert.equal(status.textContent, 'The native client stopped: next error');
    assert.equal(state.syncfsSaveCalls, before + 2);
    assert.equal(warnings.mock.callCount(), 2);
  });

  await t.test('onExit calls haptics.stopAll() and userProfile.flush()', () => {
    const startResets = gamepad.resetCalls;
    const startUserFsFlush = state.userFsFlushCalls;
    const startSyncfsSave = state.syncfsSaveCalls;

    assert.equal(Module.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.7, durationMs: 2000 }).ok, true);
    state.opts.onExit(0);

    assert.equal(gamepad.resetCalls, startResets + 1, 'onExit must call haptics.stopAll()');
    assert.equal(state.userFsFlushCalls, startUserFsFlush + 1, 'onExit must call SWGUSERFS.flush()');
    assert.equal(state.syncfsSaveCalls, startSyncfsSave + 1, 'onExit must call FS.syncfs(false)');
    assert.equal(status.textContent, 'The native client exited (0).');
    assert.equal(classes.has('error'), false);
    assert.equal(status.hidden, false);
  });

  await t.test('onAbort calls haptics.stopAll() and displays error status', () => {
    const startResets = gamepad.resetCalls;

    assert.equal(Module.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.8, durationMs: 2000 }).ok, true);
    state.opts.onAbort('OOM');

    assert.equal(gamepad.resetCalls, startResets + 1, 'onAbort must call haptics.stopAll()');
    assert.equal(status.textContent, 'The native client stopped: OOM');
    assert.equal(classes.has('error'), true);
    assert.equal(status.hidden, false);
  });

  await t.test(
    'onAbort calls userProfile.flush()',
    () => {
      const startUserFsFlush = state.userFsFlushCalls;
      const startSyncfsSave = state.syncfsSaveCalls;

      state.opts.onAbort('trap');

      assert.equal(state.userFsFlushCalls, startUserFsFlush + 1, 'onAbort should call SWGUSERFS.flush()');
      assert.equal(state.syncfsSaveCalls, startSyncfsSave + 1, 'onAbort should call FS.syncfs(false)');
    }
  );

  await t.test('pagehide calls haptics.stopAll() and userProfile.flush()', () => {
    const startResets = gamepad.resetCalls;
    const startUserFsFlush = state.userFsFlushCalls;
    const startSyncfsSave = state.syncfsSaveCalls;

    assert.equal(Module.SWGHAPTICS.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.6, durationMs: 2000 }).ok, true);
    env.emit('pagehide');

    assert.equal(gamepad.resetCalls, startResets + 1, 'pagehide must call haptics.stopAll()');
    assert.equal(state.userFsFlushCalls, startUserFsFlush + 1, 'pagehide must call SWGUSERFS.flush()');
    assert.equal(state.syncfsSaveCalls, startSyncfsSave + 1, 'pagehide must call FS.syncfs(false)');
  });
});

test('onExit and onAbort fired during module init (before profile/haptics attach) do not throw', async t => {
  installBootEnv(t);
  const { doc, status, classes } = makeDom();
  const config = makeConfig();
  const manifest = makeManifest();
  const { key } = makeClientState(t, {
    onDuringInit(opts) {
      opts.onExit(13);
      assert.equal(status.textContent, 'The native client exited (13).');
      assert.equal(classes.has('error'), false);
      opts.onAbort('early-abort');
      assert.equal(status.textContent, 'The native client stopped: early-abort');
      assert.equal(classes.has('error'), true);
    },
    initError: new Error('stopped during init'),
  });
  registerSwgClientFixture(t, config.entry, standardClientSource(key));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(doc), /stopped during init/);
  assertCleanTelemetry(globalThis.__swgBootTelemetry);
});

test('boot() refuses without the archive list (indices.json) and says so in a plain sentence', async t => {
  delete globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES;
  t.after(() => { globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true; });
  installBootEnv(t);
  const { doc } = makeDom();
  const config = makeConfig({ archives: false });
  let imported = false;
  registerSwgClientFixture(t, config.entry, 'export default async function SwgClient() { globalThis.__swgRefusalImported = true; }');
  t.after(() => { delete globalThis.__swgRefusalImported; });
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });
  await assert.rejects(() => boot(doc), error => {
    assert.match(error.message, /^The native client folder is missing indices\.json, the list of game archives, so the client cannot load your game files\./);
    for (const bad of ['/home', '/mnt', '\\', 'C:']) assert.ok(!error.message.includes(bad), bad);
    return true;
  });
  imported = globalThis.__swgRefusalImported === true;
  assert.equal(imported, false, 'the client module must not start');
});

test('MAC review 5: config.json 409 {error:"selection"} reaches the player as a sentence, not the bare word', async t => {
  installBootEnv(t);
  const { doc } = makeDom();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json({ error: 'selection' }, { status: 409 });
    throw new Error('unexpected fetch: ' + url);
  });
  await assert.rejects(() => boot(doc), error => {
    assert.notEqual(error.message, 'selection');
    assert.match(error.message, /^The game folder could not be read, or it changed while the page was starting\. /);
    return true;
  });
});
