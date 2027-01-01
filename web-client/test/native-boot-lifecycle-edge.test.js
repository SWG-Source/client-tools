import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { attachUserProfile, boot, createBootTelemetry } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const TOP_KEYS = ['archiveCount', 'cfgCount', 'edition', 'memory64', 'present', 'profileMode', 'stages'];
const NO_ARCHIVE_NOTICE = ' No game archive catalog was supplied.';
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

let fixtureCounter = 0;

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'source';
  const source = edition === 'source';
  return {
    ready: true,
    bootId: 'f'.repeat(32),
    edition,
    entry: `boot-lifecycle-edge-${++fixtureCounter}.mjs`,
    present: source ? 'draw' : 'canvas',
    cfgs: source ? ['client.cfg', 'custom.cfg', 'options.cfg'] : ['client.cfg', 'historical.cfg'],
    args: source ? ['--'] : ['--', '@historical.cfg'],
    profileNamespace: `swg-v1-${edition}-${String(fixtureCounter).padStart(12, '0').slice(-12)}`,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: false,
    ...overrides,
  };
}

function makeDom({ onStatusText = null } = {}) {
  const classes = new Set();
  let statusText = '';
  const status = {
    hidden: false,
    get textContent() {
      return statusText;
    },
    set textContent(value) {
      statusText = value;
      onStatusText?.(value);
    },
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
  const doc = {
    title: '',
    getElementById: id => ({ status, canvas, draw })[id] ?? null,
  };
  return { doc, status, canvas, draw, classes };
}

function installEnv(t, { isolated = true } = {}) {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  const savedAddListener = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const savedPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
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

    if (savedPerformance) Object.defineProperty(globalThis, 'performance', savedPerformance);
    else delete globalThis.performance;
  });

  Object.defineProperty(globalThis, 'crossOriginIsolated', {
    value: isolated,
    configurable: true,
    writable: true,
  });
  delete globalThis.__swgBootTelemetry;

  Object.defineProperty(globalThis, 'addEventListener', {
    value(type, handler) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    configurable: true,
    writable: true,
  });

  return {
    listeners,
    emit(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    setNavigator(value) {
      Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
    },
    setPerformance(value) {
      Object.defineProperty(globalThis, 'performance', { value, configurable: true, writable: true });
    },
  };
}

function trackUnhandledRejections(t) {
  const rejections = [];
  const handler = reason => { rejections.push(reason); };
  process.on('unhandledRejection', handler);
  t.after(() => { process.removeListener('unhandledRejection', handler); });
  return rejections;
}

async function flushAsync() {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}

function registerClientFixture(t, entry, source) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
}

function makeClientState(t, overrides = {}) {
  const key = `__swgBootLifecycleEdge_${++fixtureCounter}`;
  const state = {
    events: [],
    opts: null,
    attachArgs: [],
    callMainArgs: null,
    ...overrides,
  };
  globalThis[key] = state;
  t.after(() => { delete globalThis[key]; });
  return { key, state };
}

function makeBackingClientSource(stateKey) {
  return `
    export default async function SwgClient(opts) {
      const state = globalThis[${JSON.stringify(stateKey)}];
      state.opts = opts;
      const symlinks = new Map();
      const mounts = new Set();
      let activeUserFsNs = null;
      const resolve = p => {
        for (const [link, target] of symlinks) {
          if (p === link) return target;
          if (p.startsWith(link + '/')) return target + p.slice(link.length);
        }
        return p;
      };
      const mod = {
        ...(state.moduleExtras ?? {}),
        IDBFS: { kind: 'idbfs' },
        SWGUSERFS: {
          ...(state.recordMount ? { mounts: [] } : {}),
          async attach(arg) {
            if (this.mounts) {
              this.mounts.push({ mountpoint: arg.mountpoint, namespace: arg.namespace, tracking: true, ops: [] });
            }
            state.attachArgs.push(arg);
            activeUserFsNs = arg.namespace;
            if (state.userFsStores) {
              const store = state.userFsStores.get(arg.namespace) ?? new Map();
              for (const [k, v] of Object.entries(arg.inputs ?? {})) store.set(k, v);
              state.userFsStores.set(arg.namespace, store);
            }
            state.events.push(['userfs.attach', arg.mountpoint, arg.namespace]);
          },
          flush() {
            state.events.push(['userfs.flush', activeUserFsNs]);
            if (state.onUserFsFlush) return state.onUserFsFlush();
          },
        },
        FS: {
          mkdir(dir) {
            state.events.push(['mkdir', dir]);
            if (state.onMkdir) state.onMkdir(dir);
          },
          mount(_fs, _opts, dir) {
            state.events.push(['mount', dir]);
            mounts.add(dir);
            if (state.idbfsStores && !state.idbfsStores.has(dir)) state.idbfsStores.set(dir, new Map());
          },
          symlink(target, link) {
            state.events.push(['symlink', target, link]);
            if (state.onSymlink) state.onSymlink(target, link);
            symlinks.set(link, target);
          },
          writeFile(p, data) {
            const resolved = resolve(p);
            state.events.push(['writeFile', resolved]);
            if (state.idbfsStores) {
              for (const dir of mounts) {
                if (resolved.startsWith(dir + '/')) {
                  state.idbfsStores.get(dir).set(resolved.slice(dir.length + 1), data);
                }
              }
            }
          },
          chdir(dir) {
            state.events.push(['chdir', dir]);
          },
          syncfs(populate, cb) {
            state.events.push(['syncfs', populate]);
            if (!populate && state.onSyncfsSave) return state.onSyncfsSave(cb);
            cb?.(null);
          },
        },
        callMain(args) {
          state.callMainArgs = args;
          state.events.push(['callMain', args]);
        },
      };
      return mod;
    }
  `;
}

function makeSimpleFs({ onMkdir, onSymlink, onSyncfs } = {}) {
  const calls = [];
  const symlinks = new Map();
  const FS = {
    mkdir(dir) {
      calls.push(['mkdir', dir]);
      onMkdir?.(dir);
    },
    mount(fs, opts, dir) {
      calls.push(['mount', fs, opts, dir]);
    },
    symlink(target, link) {
      calls.push(['symlink', target, link]);
      onSymlink?.(target, link);
      symlinks.set(link, target);
    },
    syncfs(populate, cb) {
      calls.push(['syncfs', populate]);
      if (onSyncfs) return onSyncfs(populate, cb);
      cb?.(null);
    },
  };
  return { FS, calls, symlinks };
}

test('boot() isolates dual /swg and /profile-<ns> stores across sequential historical and source boots', async t => {
  installEnv(t);
  t.mock.method(console, 'warn', () => {});

  const userFsStores = new Map();
  const idbfsStores = new Map();
  const histConfig = makeConfig({
    edition: 'historical',
    profileNamespace: 'swg-v1-historical-11111111aaaa',
    cfgs: ['client.cfg', 'historical.cfg'],
    args: ['--', '@historical.cfg'],
    bootId: '1'.repeat(32),
  });
  const sourceConfig = makeConfig({
    edition: 'source',
    profileNamespace: 'swg-v1-source-22222222bbbb',
    cfgs: ['client.cfg', 'custom.cfg', 'options.cfg'],
    args: ['--'],
    bootId: '2'.repeat(32),
  });

  const histState = makeClientState(t, { userFsStores, idbfsStores });
  const sourceState = makeClientState(t, { userFsStores, idbfsStores });
  registerClientFixture(t, histConfig.entry, makeBackingClientSource(histState.key));
  registerClientFixture(t, sourceConfig.entry, makeBackingClientSource(sourceState.key));

  for (const [config, state, regByte] of [
    [histConfig, histState.state, 0x11],
    [sourceConfig, sourceState.state, 0x22],
  ]) {
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) {
        return new Response(`[${config.edition}:${String(url).slice('/native/cfg/'.length)}]\n`);
      }
      throw new Error('unexpected fetch: ' + url);
    });
    const { doc } = makeDom();
    const mod = await boot(doc);
    fetchMock.mock.restore();

    // Writing to /profile/registry.dat must land in that edition's /profile-<ns> backing store.
    mod.FS.writeFile('/profile/registry.dat', new Uint8Array([regByte]));

    const expectedMount = '/profile-' + config.profileNamespace;
    assert.equal(state.attachArgs.length, 1);
    assert.equal(state.attachArgs[0].mountpoint, '/swg');
    assert.equal(state.attachArgs[0].namespace, config.profileNamespace);
    assert.deepEqual(Object.keys(state.attachArgs[0].inputs), config.cfgs);
    assert.deepEqual(state.callMainArgs, config.args);

    const eventNames = state.events.map(e => e[0] + ':' + (e[1] ?? ''));
    assert.ok(eventNames.includes('mkdir:/swg'));
    assert.ok(eventNames.includes(`mkdir:${expectedMount}`));
    assert.ok(eventNames.includes(`mount:${expectedMount}`));
    assert.ok(eventNames.includes(`symlink:${expectedMount}`));
    assert.ok(eventNames.indexOf('chdir:/swg') < eventNames.indexOf(`callMain:${config.args.join(',')}`),
      'FS.chdir(/swg) must run before callMain');

    const tel = globalThis.__swgBootTelemetry;
    assert.equal(tel.edition, config.edition);
    assert.equal(tel.present, config.present);
    assert.equal(tel.cfgCount, config.cfgs.length);
    assert.equal(tel.profileMode, 'userfs+idbfs');
    assert.equal(JSON.stringify(tel).includes(config.profileNamespace), false);
    assert.equal(JSON.stringify(tel).includes('profile-swg-v1'), false);
  }

  // Verify shared backing stores stayed strictly separated between historical and source.
  assert.deepEqual([...userFsStores.keys()], [histConfig.profileNamespace, sourceConfig.profileNamespace]);
  assert.deepEqual([...userFsStores.get(histConfig.profileNamespace).keys()], ['client.cfg', 'historical.cfg']);
  assert.deepEqual([...userFsStores.get(sourceConfig.profileNamespace).keys()], ['client.cfg', 'custom.cfg', 'options.cfg']);

  const histDir = '/profile-' + histConfig.profileNamespace;
  const sourceDir = '/profile-' + sourceConfig.profileNamespace;
  assert.deepEqual([...idbfsStores.keys()], [histDir, sourceDir]);
  assert.deepEqual(idbfsStores.get(histDir).get('registry.dat'), new Uint8Array([0x11]));
  assert.deepEqual(idbfsStores.get(sourceDir).get('registry.dat'), new Uint8Array([0x22]));
});

test('existing /profile-<ns>, /profile symlink, and /swg directories surface EEXIST without idempotency guard', async t => {
  const ns = 'swg-v1-source-33333333cccc';

  await t.test('FS.mkdir(/profile-<ns>) throwing EEXIST stops before mount/symlink/syncfs', async () => {
    const eexist = Object.assign(new Error('File exists'), { code: 'EEXIST' });
    const fs = makeSimpleFs({ onMkdir() { throw eexist; } });
    await assert.rejects(
      () => attachUserProfile({ IDBFS: {}, FS: fs.FS }, { profileNamespace: ns }, {}),
      err => err === eexist
    );
    assert.deepEqual(fs.calls, [['mkdir', '/profile-' + ns]]);
  });

  await t.test('idempotent mkdir with FS.symlink throwing EEXIST stops before syncfs(true)', async () => {
    const eexist = Object.assign(new Error('File exists'), { code: 'EEXIST' });
    const idbfs = { kind: 'idbfs' };
    const fs = makeSimpleFs({ onSymlink() { throw eexist; } });
    await assert.rejects(
      () => attachUserProfile({ IDBFS: idbfs, FS: fs.FS }, { profileNamespace: ns }, {}),
      err => err === eexist
    );
    assert.deepEqual(fs.calls, [
      ['mkdir', '/profile-' + ns],
      ['mount', idbfs, {}, '/profile-' + ns],
      ['symlink', '/profile-' + ns, '/profile'],
    ]);
  });

  await t.test('host FS with idempotent mkdir and symlink succeeds cleanly on re-attach', async () => {
    const idbfs = { kind: 'idbfs' };
    const existingDirs = new Set(['/profile-' + ns]);
    const existingLinks = new Map([['/profile', '/profile-' + ns]]);
    const fs = makeSimpleFs({
      onMkdir(dir) {
        if (existingDirs.has(dir)) return;
        existingDirs.add(dir);
      },
      onSymlink(target, link) {
        if (existingLinks.get(link) === target) return;
        throw Object.assign(new Error('File exists'), { code: 'EEXIST' });
      },
    });
    const profile = await attachUserProfile({ IDBFS: idbfs, FS: fs.FS }, { profileNamespace: ns }, {});
    assert.equal(profile.mode, 'idbfs');
    assert.equal(fs.symlinks.get('/profile'), '/profile-' + ns);
    assert.deepEqual(fs.calls.at(-1), ['syncfs', true]);
  });

  await t.test('boot() rejects cleanly and finalizes telemetry when FS.mkdir(/swg) throws EEXIST', async sub => {
    installEnv(sub);
    const eexist = Object.assign(new Error('File exists: /swg'), { code: 'EEXIST' });
    const config = makeConfig();
    const { key, state } = makeClientState(sub, {
      onMkdir(dir) { if (dir === '/swg') throw eexist; },
    });
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      throw new Error('must not fetch cfgs after /swg mkdir failure: ' + url);
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), err => err === eexist);
    assert.equal(state.attachArgs.length, 0);
    const tel = globalThis.__swgBootTelemetry;
    assert.ok(tel);
    assert.equal(typeof tel.stages.moduleInitMs, 'number');
    assert.equal(tel.stages.cfgsMs, null);
    assert.equal(tel.stages.profileMs, null);
    assert.equal(JSON.stringify(tel).includes('/swg'), false);
  });
});

test('createBootTelemetry clamps regressive/degenerate clocks, falls back for non-function clocks, and guards detectMemory64', async t => {
  // Backward-jumping clock (NTP regression) must clamp negative deltas to 0.
  const backwardSamples = [500, 400, 350, 200];
  let idx = 0;
  const regTel = createBootTelemetry(() => backwardSamples[Math.min(idx++, backwardSamples.length - 1)]);
  await regTel.measure('configMs', async () => {});
  const regSnap = regTel.finalize();
  assert.equal(regSnap.stages.configMs, 0);
  assert.equal(regSnap.stages.totalMs, 0);

  // Degenerate clock returns must never yield NaN/Infinity/negative timings.
  for (const bad of [Number.NaN, undefined, null, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'oops', -100]) {
    const tel = createBootTelemetry(() => bad);
    await tel.measure('manifestMs', async () => {});
    const snap = tel.finalize();
    assert.equal(snap.stages.manifestMs, 0, `expected 0 for clock=${String(bad)}`);
    assert.equal(snap.stages.totalMs, 0, `expected 0 totalMs for clock=${String(bad)}`);
    assert.ok(Number.isFinite(snap.stages.manifestMs) && Number.isFinite(snap.stages.totalMs));
  }

  // Non-function clock args fall back to defaultTelemetryNow (globalThis.performance.now).
  const env = installEnv(t);
  let perfTick = 1000;
  env.setPerformance({
    now() {
      assert.equal(this, globalThis.performance, 'performance.now must keep receiver binding');
      return (perfTick += 5);
    },
  });
  for (const invalidClock of [null, 123, 'clock', {}]) {
    const tel = createBootTelemetry(invalidClock);
    await tel.measure('cfgsMs', async () => {});
    const snap = tel.finalize();
    assert.equal(snap.stages.cfgsMs, 5);
    assert.equal(snap.stages.totalMs, 15);
  }

  // detectMemory64: memory64 flag, wasmMemory.type().index === 'i64', and throwing wasmMemory.type().
  t.mock.method(console, 'warn', () => {});
  for (const [label, moduleExtras, expected] of [
    ['explicit memory64=true', { memory64: true }, true],
    ['wasmMemory.type() -> i64', { wasmMemory: { type: () => ({ index: 'i64' }) } }, true],
    ['wasmMemory.type() throws', { wasmMemory: { type: () => { throw new Error('boom'); } } }, false],
  ]) {
    const config = makeConfig();
    const { key } = makeClientState(t, { moduleExtras });
    registerClientFixture(t, config.entry, makeBackingClientSource(key));
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });
    const { doc } = makeDom();
    await boot(doc);
    fetchMock.mock.restore();
    assert.equal(globalThis.__swgBootTelemetry.memory64, expected, label);
  }
});

test('createBootTelemetry keeps stages bounded and resists prototype pollution across 1000+ unknown keys', async () => {
  let now = 0;
  const tel = createBootTelemetry(() => ++now);

  // Repeated overwrites on valid keys keep the stage schema bounded.
  for (let i = 0; i < 20; i++) {
    tel.record('configMs', i + 0.5);
  }
  assert.equal(tel.snapshot().stages.configMs, 19.5);

  // Unknown keys including prototype-pollution vectors and 'totalMs' must be ignored.
  for (let i = 0; i < 1000; i++) {
    tel.record(`custom_stage_${i}`, i);
  }
  for (const dangerous of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'totalMs']) {
    tel.record(dangerous, 999);
  }

  assert.equal(await tel.measure('__proto__', async () => 'ok'), 'ok');
  assert.equal(await tel.measure('unbounded_extra_stage', async () => 42), 42);

  const snap = tel.snapshot();
  assert.deepEqual(Object.keys(snap).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(snap.stages).sort(), STAGE_KEYS);
  assert.equal(snap.stages.totalMs, 0, 'record("totalMs") must not mutate totalMs before finalize()');
  assert.equal(Object.prototype.custom_stage_0, undefined);
  assert.equal(Object.prototype.unbounded_extra_stage, undefined);
  assert.equal(Object.hasOwn(snap.stages, '__proto__'), false);
  assert.equal(Object.hasOwn(snap.stages, 'constructor'), false);
});

test('boot() telemetry is monotonic with performance.now and falls back to Date.now when performance.now is absent', async t => {
  t.mock.method(console, 'warn', () => {});

  await t.test('strictly monotonic performance.now preserves receiver and totalMs >= stage sum', async sub => {
    const env = installEnv(sub);
    let ticks = 100;
    const perf = {
      now() {
        assert.equal(this, perf, 'defaultTelemetryNow must invoke performance.now as a method');
        ticks += 1.25;
        return ticks;
      },
    };
    env.setPerformance(perf);

    const config = makeConfig({ archives: false });
    const { key } = makeClientState(sub);
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });
    const { doc } = makeDom();
    await boot(doc);

    const tel = globalThis.__swgBootTelemetry;
    const measuredKeys = ['configMs', 'wasmImportMs', 'moduleInitMs', 'cfgsMs', 'profileMs'];
    let sum = 0;
    for (const k of measuredKeys) {
      assert.equal(typeof tel.stages[k], 'number', `${k} should be recorded`);
      assert.ok(tel.stages[k] >= 0 && tel.stages[k] <= tel.stages.totalMs);
      sum += tel.stages[k];
    }
    assert.ok(tel.stages.totalMs >= sum, `totalMs (${tel.stages.totalMs}) must be >= stage sum (${sum})`);
    assert.equal(tel.stages.manifestMs, null);
    assert.equal(tel.stages.archiveBindMs, null);
  });

  for (const [label, perfValue] of [
    ['globalThis.performance undefined', undefined],
    ['globalThis.performance empty object', {}],
    ['globalThis.performance.now non-function', { now: 'not-a-function' }],
  ]) {
    await t.test(`falls back to Date.now when ${label}`, async sub => {
      const env = installEnv(sub);
      env.setPerformance(perfValue);
      let fakeNow = 1_700_000_000_000;
      sub.mock.method(Date, 'now', () => (fakeNow += 3));

      const config = makeConfig({ archives: false });
      const { key } = makeClientState(sub);
      registerClientFixture(sub, config.entry, makeBackingClientSource(key));
      sub.mock.method(globalThis, 'fetch', async url => {
        if (url === '/native/config.json') return Response.json(config);
        if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
        throw new Error('unexpected fetch: ' + url);
      });
      const { doc } = makeDom();
      await boot(doc);

      const tel = globalThis.__swgBootTelemetry;
      assert.ok(tel);
      assert.ok(Number.isFinite(tel.stages.configMs) && tel.stages.configMs >= 3);
      assert.ok(Number.isFinite(tel.stages.totalMs) && tel.stages.totalMs >= tel.stages.configMs);
    });
  }
});

test('throwing performance.now falls back to Date.now in createBootTelemetry and boot', async t => {
  t.mock.method(console, 'warn', () => {});

  await t.test('initial throw falls back to Date.now and publishes finalized telemetry', async sub => {
    const env = installEnv(sub);
    const perfErr = new Error('performance.now disabled');
    env.setPerformance({ now() { throw perfErr; } });
    let fakeNow = 1_700_000_000_000;
    const dateNowMock = sub.mock.method(Date, 'now', () => (fakeNow += 3));

    const tel = createBootTelemetry();
    await tel.measure('configMs', async () => {});
    const snap = tel.finalize();
    assert.equal(snap.stages.configMs, 3);
    assert.equal(snap.stages.totalMs, 9);

    const config = makeConfig({ archives: false });
    const { key } = makeClientState(sub);
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });
    const { doc } = makeDom();
    await boot(doc);
    assert.ok(dateNowMock.mock.callCount() > 3);
    assert.ok(globalThis.__swgBootTelemetry);
    assert.ok(Number.isFinite(globalThis.__swgBootTelemetry.stages.configMs));
    assert.ok(Number.isFinite(globalThis.__swgBootTelemetry.stages.totalMs));
  });

  await t.test('mid-boot throw in performance.now falls back to Date.now and finalizes telemetry', async sub => {
    const env = installEnv(sub);
    const perfErr = new Error('clock fault mid-boot');
    let calls = 0;
    env.setPerformance({
      now() {
        calls++;
        if (calls >= 3) throw perfErr;
        return calls * 10;
      },
    });
    let fakeNow = 100;
    const dateNowMock = sub.mock.method(Date, 'now', () => (fakeNow += 4));

    const config = makeConfig({ archives: false });
    const { key } = makeClientState(sub);
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });
    const { doc } = makeDom();
    await boot(doc);
    assert.ok(dateNowMock.mock.callCount() > 0);
    assert.ok(globalThis.__swgBootTelemetry);
    assert.ok(Number.isFinite(globalThis.__swgBootTelemetry.stages.configMs));
    assert.ok(Number.isFinite(globalThis.__swgBootTelemetry.stages.totalMs));
  });
});

test('onAbort, onExit, and pagehide preserve exact stopHaptics -> userfs.flush -> syncfs -> status order and fire per event without coalescing', async t => {
  const env = installEnv(t);
  const rejections = trackUnhandledRejections(t);
  t.mock.method(console, 'warn', () => {});

  const timeline = [];
  const deferredRejectors = [];
  const pad = {
    index: 0,
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect() { return Promise.resolve('complete'); },
      reset() {
        timeline.push('haptics.reset');
        return Promise.resolve('complete');
      },
    },
  };
  env.setNavigator({ getGamepads: () => [pad] });

  const config = makeConfig();
  const { key, state } = makeClientState(t, {
    onUserFsFlush() {
      timeline.push('userfs.flush');
      return new Promise((_resolve, reject) => { deferredRejectors.push(reject); });
    },
    onSyncfsSave(cb) {
      timeline.push('syncfs:false');
      cb?.(null);
    },
  });
  registerClientFixture(t, config.entry, makeBackingClientSource(key));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const { doc } = makeDom({
    onStatusText(text) {
      if (text.startsWith('The native client stopped:')) timeline.push('status:abort');
      else if (text.startsWith('The native client exited')) timeline.push('status:exit');
    },
  });
  const mod = await boot(doc);

  // Trigger abort -> exit -> pagehide sequentially while earlier flush promises remain pending.
  timeline.length = 0;
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 2000 }).ok, true);
  state.opts.onAbort('fatal');
  assert.deepEqual(timeline, ['haptics.reset', 'userfs.flush', 'syncfs:false', 'status:abort']);

  timeline.length = 0;
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 2000 }).ok, true);
  state.opts.onExit(42);
  assert.deepEqual(timeline, ['haptics.reset', 'userfs.flush', 'syncfs:false', 'status:exit']);

  timeline.length = 0;
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 2000 }).ok, true);
  env.emit('pagehide');
  assert.deepEqual(timeline, ['haptics.reset', 'userfs.flush', 'syncfs:false']);

  // boot.mjs does not coalesce in-flight save() calls across lifecycle events.
  assert.equal(deferredRejectors.length, 3);

  // Rejecting all 3 pending save promises must not produce any unhandledRejection.
  deferredRejectors[0](new Error('abort save rejected'));
  deferredRejectors[1]('non-error rejection');
  deferredRejectors[2](undefined);
  await flushAsync();
  assert.equal(rejections.length, 0);
});

test('save() tolerates simultaneous sync/async backend failures, hostile thenables, non-Error rejections, and controlled re-entrancy', async t => {
  const env = installEnv(t);
  const rejections = trackUnhandledRejections(t);
  const warnMock = t.mock.method(console, 'warn', () => {});

  let flushImpl = () => Promise.resolve();
  let syncfsImpl = cb => cb?.(null);
  const config = makeConfig();
  const { key, state } = makeClientState(t, {
    onUserFsFlush: () => flushImpl(),
    onSyncfsSave: cb => syncfsImpl(cb),
  });
  registerClientFixture(t, config.entry, makeBackingClientSource(key));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const { doc, status } = makeDom();
  await boot(doc);

  // Simultaneous async SWGUSERFS rejection + synchronous FS.syncfs throw.
  const warnsBefore = warnMock.mock.callCount();
  let syncfsAttempts = 0;
  flushImpl = () => Promise.reject(new Error('opfs failed'));
  syncfsImpl = () => {
    syncfsAttempts++;
    throw new Error('idb sync throw');
  };
  assert.doesNotThrow(() => state.opts.onAbort('dual backend fault'));
  await flushAsync();
  assert.equal(syncfsAttempts, 1);
  assert.equal(status.textContent, 'The native client stopped: dual backend fault' + NO_ARCHIVE_NOTICE);
  assert.equal(warnMock.mock.callCount() - warnsBefore, 2);

  // Non-promise object, primitive, and hostile thenable with throwing .catch getter.
  const hostileThenable = {
    get catch() { throw new Error('hostile catch getter'); },
  };
  for (const [label, ret] of [
    ['plain object', { ok: true }],
    ['primitive', 42],
    ['hostile thenable', hostileThenable],
  ]) {
    const before = syncfsAttempts;
    flushImpl = () => ret;
    syncfsImpl = cb => { syncfsAttempts++; cb?.(null); };
    assert.doesNotThrow(() => state.opts.onExit(0), label);
    assert.equal(syncfsAttempts, before + 1, label);
    assert.equal(status.textContent, 'The native client exited (0).' + NO_ARCHIVE_NOTICE, label);
  }

  // Non-Error rejections (null, undefined, string).
  for (const reason of [null, undefined, 'disk-quota']) {
    flushImpl = () => Promise.reject(reason);
    syncfsImpl = cb => { cb?.(null); };
    assert.doesNotThrow(() => env.emit('pagehide'));
  }

  // Controlled single re-entrant pagehide fired inside SWGUSERFS.flush().
  let reentered = false;
  let reentrantSyncs = 0;
  flushImpl = () => {
    if (!reentered) {
      reentered = true;
      env.emit('pagehide');
    }
    return Promise.reject(new Error('reentrant flush fail'));
  };
  syncfsImpl = cb => { reentrantSyncs++; cb?.(null); };
  assert.doesNotThrow(() => state.opts.onAbort('reentrant-test'));
  await flushAsync();
  assert.equal(reentered, true);
  assert.equal(reentrantSyncs, 2);
  assert.equal(status.textContent, 'The native client stopped: reentrant-test' + NO_ARCHIVE_NOTICE);
  assert.equal(rejections.length, 0);
});

test('onAbort, onExit, and pagehide complete profile save cleanly when gamepad API or actuator fails', async t => {
  const env = installEnv(t);
  const rejections = trackUnhandledRejections(t);
  t.mock.method(console, 'warn', () => {});

  const config = makeConfig();
  const { key, state } = makeClientState(t);
  registerClientFixture(t, config.entry, makeBackingClientSource(key));
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const { doc, status } = makeDom();
  const mod = await boot(doc);

  const countSyncfs = () => state.events.filter(e => e[0] === 'syncfs' && e[1] === false).length;

  // 1) navigator.getGamepads() throws synchronously.
  let throwGetGamepads = false;
  let pad = {
    index: 0,
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect: () => Promise.resolve('complete'),
      reset: () => Promise.resolve('complete'),
    },
  };
  env.setNavigator({
    getGamepads() {
      if (throwGetGamepads) throw new Error('gamepad permission denied');
      return [pad];
    },
  });

  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.4, durationMs: 2000 }).ok, true);
  throwGetGamepads = true;
  let before = countSyncfs();
  assert.doesNotThrow(() => state.opts.onAbort('pad-read-fail'));
  assert.equal(countSyncfs(), before + 1);
  assert.equal(status.textContent, 'The native client stopped: pad-read-fail' + NO_ARCHIVE_NOTICE);

  // 2) actuator.reset() throws synchronously (onAbort) and rejects asynchronously (onExit).
  throwGetGamepads = false;
  pad.vibrationActuator.reset = () => { throw new Error('reset sync throw'); };
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.4, durationMs: 2000 }).ok, true);
  before = countSyncfs();
  assert.doesNotThrow(() => state.opts.onAbort('reset-sync-throw'));
  assert.equal(countSyncfs(), before + 1);
  assert.equal(status.textContent, 'The native client stopped: reset-sync-throw' + NO_ARCHIVE_NOTICE);

  pad.vibrationActuator.reset = () => Promise.reject(new Error('reset async reject'));
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.4, durationMs: 2000 }).ok, true);
  before = countSyncfs();
  assert.doesNotThrow(() => state.opts.onExit(7));
  await flushAsync();
  assert.equal(countSyncfs(), before + 1);
  assert.equal(status.textContent, 'The native client exited (7).' + NO_ARCHIVE_NOTICE);

  // 3) Pad without reset(): fallback playEffect(duration: 0) throws / rejects during stopAll().
  let playCalls = 0;
  pad = {
    index: 0,
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect(_effect, params) {
        playCalls++;
        if (params.duration === 0) {
          return playCalls % 2 === 0 ? Promise.reject(new Error('fallback reject')) : (() => { throw new Error('fallback throw'); })();
        }
        return Promise.resolve('complete');
      },
    },
  };
  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 2000 }).ok, true);
  before = countSyncfs();
  assert.doesNotThrow(() => env.emit('pagehide'));
  assert.equal(countSyncfs(), before + 1);

  assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 2000 }).ok, true);
  before = countSyncfs();
  assert.doesNotThrow(() => state.opts.onAbort('fallback-stop-reject'));
  await flushAsync();
  assert.equal(countSyncfs(), before + 1);
  assert.equal(status.textContent, 'The native client stopped: fallback-stop-reject' + NO_ARCHIVE_NOTICE);
  assert.equal(rejections.length, 0);
});

test('boot() invokes closure-bound haptics.stopAll (ignoring Module.SWGHAPTICS mutation) and catches direct controller stopAll throws', async t => {
  await t.test('mutating Module.SWGHAPTICS.stopAll to throw cannot break abort/exit/pagehide', async sub => {
    const env = installEnv(sub);
    sub.mock.method(console, 'warn', () => {});
    let resets = 0;
    env.setNavigator({
      getGamepads: () => [{
        index: 0,
        connected: true,
        vibrationActuator: {
          effects: ['dual-rumble'],
          playEffect: () => Promise.resolve('complete'),
          reset: () => { resets++; return Promise.resolve('complete'); },
        },
      }],
    });

    const config = makeConfig();
    const { key, state } = makeClientState(sub);
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });

    const { doc, status } = makeDom();
    const mod = await boot(doc);

    let stubCalled = 0;
    mod.SWGHAPTICS.stopAll = () => {
      stubCalled++;
      throw new Error('tampered Module.SWGHAPTICS.stopAll');
    };

    const countSyncfs = () => state.events.filter(e => e[0] === 'syncfs' && e[1] === false).length;
    assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.3, durationMs: 2000 }).ok, true);
    const before = countSyncfs();
    assert.doesNotThrow(() => state.opts.onAbort('safe-closure'));
    assert.equal(stubCalled, 0);
    assert.equal(resets, 1);
    assert.equal(countSyncfs(), before + 1);
    assert.equal(status.textContent, 'The native client stopped: safe-closure' + NO_ARCHIVE_NOTICE);

    assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.3, durationMs: 2000 }).ok, true);
    assert.doesNotThrow(() => state.opts.onExit(0));
    assert.equal(stubCalled, 0);
    assert.equal(resets, 2);

    assert.equal(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.3, durationMs: 2000 }).ok, true);
    assert.doesNotThrow(() => env.emit('pagehide'));
    assert.equal(stubCalled, 0);
    assert.equal(resets, 3);
  });

  await t.test('stopHaptics() catches direct createHapticsController().stopAll() throw so save() and say() still run', async sub => {
    const env = installEnv(sub);
    sub.mock.method(console, 'warn', () => {});
    const stopErr = new Error('controller stopAll threw');
    const hapticsHook = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === './haptics.mjs' && context.parentURL?.includes('haptics-throw=1')) {
          const src = `
            export function createHapticsController() {
              return {
                bindModuleHaptics(m) { m.SWGHAPTICS = { rumble: () => ({ ok: false }), stopAll() { throw new Error('controller stopAll threw'); }, isSupported: () => false }; },
                stopAll() { throw new Error(${JSON.stringify(stopErr.message)}); },
              };
            }
          `;
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src) };
        }
        return next(specifier, context);
      },
    });
    sub.after(() => hapticsHook.deregister());

    const { boot: isolatedBoot } = await import('../public/native/boot.mjs?haptics-throw=1');
    const config = makeConfig();
    const { key, state } = makeClientState(sub);
    registerClientFixture(sub, config.entry, makeBackingClientSource(key));
    sub.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
      throw new Error('unexpected fetch: ' + url);
    });

    const { doc, status } = makeDom();
    await isolatedBoot(doc);
    const countSyncfs = () => state.events.filter(e => e[0] === 'syncfs' && e[1] === false).length;
    const before = countSyncfs();
    status.textContent = 'running';

    assert.doesNotThrow(() => state.opts.onAbort('boom'));
    assert.equal(countSyncfs(), before + 1, 'stopHaptics() catch must allow save() on abort');
    assert.equal(status.textContent, 'The native client stopped: boom' + NO_ARCHIVE_NOTICE);

    assert.doesNotThrow(() => state.opts.onExit(1));
    assert.equal(countSyncfs(), before + 2, 'stopHaptics() catch must allow save() on exit');
    assert.equal(status.textContent, 'The native client exited (1).' + NO_ARCHIVE_NOTICE);

    assert.doesNotThrow(() => env.emit('pagehide'));
    assert.equal(countSyncfs(), before + 3, 'stopHaptics() catch must allow save() on pagehide');
  });
});

test('the visible mouse target follows native frame dimensions without writing the buffer', async t => {
  const env = installEnv(t);
  t.mock.method(console, 'warn', () => {});
  const config = makeConfig();
  const { key } = makeClientState(t);
  registerClientFixture(t, config.entry, makeBackingClientSource(key));
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });
  const { canvas, doc } = makeDom();
  let changed, watched, count = 0;
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'MutationObserver', saved);
    else delete globalThis.MutationObserver;
  });
  globalThis.MutationObserver = class {
    constructor(cb) { changed = cb; }
    observe(target, opts) { watched = target; assert.deepEqual(opts, { attributes: true, attributeFilter: ['width', 'height'] }); }
    disconnect() { count++; }
  };
  const props = new Map(), classes = new Set();
  Object.assign(canvas, {
    width: 0, height: 0,
    style: {
      setProperty(name, value) { props.set(name, value); },
      removeProperty(name) { props.delete(name); },
    },
    classList: { add: x => classes.add(x), remove: x => classes.delete(x) },
  });
  await boot(doc);
  assert.equal(watched, canvas);
  assert.deepEqual([...props], []);
  for (const [width, height] of [[1024, 768], [1500, 698], [1920, 1080], [3840, 2160], [720, 1280]]) {
    Object.assign(canvas, { width, height });
    changed();
    assert.equal(classes.has('fit-frame'), true);
    assert.equal(Number(props.get('--frame-ratio')), width / height);
    assert.deepEqual([canvas.width, canvas.height], [width, height]);
  }
  canvas.height = 0;
  changed();
  assert.equal(Number(props.get('--frame-ratio')), 720 / 1280);
  env.emit('pagehide');
  env.emit('pagehide');
  assert.equal(count, 1);
  canvas.height = 720;
  changed();
  assert.equal(props.size, 0);
  assert.equal(classes.size, 0);
});

test('the fitted aspect ratio applies to the full input rectangle', () => {
  const css = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');
  assert.match(css, /#stage\s*\{[^}]*container-type:\s*size/);
  const fit = css.match(/#canvas\.fit-frame\s*\{([^}]+)\}/)?.[1];
  assert.match(fit, /margin:\s*auto/);
  assert.match(fit, /width:\s*min\(100%, calc\(100cqh \* var\(--frame-ratio\)\)\)/);
  assert.match(fit, /height:\s*min\(100%, calc\(100cqw \/ var\(--frame-ratio\)\)\)/);
});

test('managed profile waits for both stores and holds the original mount for retries', async t => {
  installEnv(t);
  const config = makeConfig();
  const {key,state} = makeClientState(t,{recordMount:true});
  registerClientFixture(t, config.entry, makeBackingClientSource(key));
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw Error('unexpected fetch');
  });
  t.mock.method(console, 'warn', () => {});
  const {doc} = makeDom();
  const first = await boot(doc);
  const owner = first.SWGUSERFS.mounts[0], old = state.opts;
  const writes = Promise.withResolvers(), registry = Promise.withResolvers();
  state.onUserFsFlush = () => writes.promise;
  state.onSyncfsSave = cb => registry.promise.then(cb);
  const next = boot(doc);
  writes.resolve();
  await flushAsync();
  assert.equal(owner.tracking, true);
  assert.equal(state.attachArgs.length, 1);
  registry.resolve(Error('save failed'));
  await assert.rejects(next, /Settings could not be saved/);
  assert.equal(owner.tracking, true);
  assert.equal(state.attachArgs.length, 1);

  let flushes = 0;
  state.onUserFsFlush = async () => {
    owner.ops.length = 0;
    ++flushes;
  };
  state.onSyncfsSave = cb => {
    if (flushes === 1) owner.ops.push('queued during save');
    cb(null);
  };
  const second = await boot(doc);
  assert.equal(flushes, 2);
  assert.equal(owner.tracking, false);
  assert.equal(second.SWGUSERFS.mounts[0].tracking, true);
  old.onAbort('late');
  old.onExit(1);
  await flushAsync();
  assert.equal(flushes, 2, 'retired mount cannot overwrite the new owner');
  assert.equal(state.attachArgs.length, 2);
  state.onUserFsFlush = state.onSyncfsSave = null;
  state.opts.onExit(0);
  await flushAsync();
});
