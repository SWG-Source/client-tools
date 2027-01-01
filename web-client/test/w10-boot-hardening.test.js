import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import * as bootMod from '../public/native/boot.mjs';
import { attachUserProfile, boot, checkLaunch } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const BOOT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const NS = 'swg-v1-historical-0123456789ab';

function withBootGlobals(t) {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot', 'addEventListener', 'removeEventListener']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, writable: true, value: true });
  Object.defineProperty(globalThis, 'addEventListener', { configurable: true, writable: true, value: () => {} });
  Object.defineProperty(globalThis, 'removeEventListener', { configurable: true, writable: true, value: () => {} });
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
}

function makeStatus({ withSetAttribute = true } = {}) {
  const attrs = new Map();
  const classes = new Set();
  const status = {
    textContent: '',
    hidden: false,
    attrs,
    classes,
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  if (withSetAttribute) {
    status.setAttribute = (k, v) => attrs.set(k, v);
  }
  return status;
}

function makeDoc(status) {
  const canvas = { hidden: false, focus() {} };
  const draw = { hidden: false };
  return {
    title: '',
    getElementById(id) {
      if (id === 'status') return status;
      if (id === 'canvas') return canvas;
      if (id === 'draw') return draw;
      return null;
    },
  };
}

function registerClientMock(t, entry, source) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
}

test('W10-1: boot.mjs preserves exactly 10 exports', () => {
  assert.equal(Object.keys(bootMod).length, 10);
});

test('W10-2: confirmSelection sends X-SWG-Boot header on config.json re-checks', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});
  const entry = 'w10-confirm-header.mjs';
  registerClientMock(t, entry, `
    export default () => ({
      FS: { mkdir() {}, chdir() {}, writeFile() {} },
      callMain() {},
    });
  `);
  const config = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: ['client.cfg'],
    args: ['--'],
    bootId: BOOT_ID,
  };
  const configHeaders = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (url === '/native/config.json') {
      configHeaders.push(init.headers ?? {});
      return Response.json(config);
    }
    if (url === '/native/cfg/client.cfg') {
      assert.equal(init.headers?.['X-SWG-Boot'], BOOT_ID);
      return new Response('[Client]\n');
    }
    throw new Error('unexpected fetch: ' + url);
  });

  const status = makeStatus();
  await boot(makeDoc(status));
  assert.equal(configHeaders.length, 3);
  assert.equal(configHeaders[0]['X-SWG-Boot'], undefined);
  assert.equal(configHeaders[1]['X-SWG-Boot'], BOOT_ID);
  assert.equal(configHeaders[2]['X-SWG-Boot'], BOOT_ID);
});

test('W10-3: attachUserProfile cleans up IDBFS and calls SWGUSERFS.detach without flush on syncfs error', async t => {
  t.mock.method(console, 'warn', () => {});
  const events = [];
  const syncError = new Error('idbfs sync failed');
  let screenshotDetached = 0;

  const Module = {
    IDBFS: { kind: 'idbfs' },
    SWGUSERFS: {
      async attach() { events.push(['userfs.attach']); },
      detach(mp) { events.push(['userfs.detach', mp]); },
      flush() { events.push(['userfs.flush']); },
    },
    FS: {
      mkdir(dir) { events.push(['mkdir', dir]); },
      mount(_fs, _opts, dir) { events.push(['mount', dir]); },
      symlink(src, dst) { events.push(['symlink', src, dst]); },
      syncfs(populate, cb) {
        events.push(['syncfs', populate]);
        cb(syncError);
      },
      unlink(path) { events.push(['unlink', path]); },
      unmount(dir) { events.push(['unmount', dir]); },
      rmdir(dir) { events.push(['rmdir', dir]); },
    },
  };

  await assert.rejects(
    () => attachUserProfile(Module, { profileNamespace: NS }, {}, {
      screenshots: {
        attachToUserFs() {
          return () => { screenshotDetached++; };
        },
      },
    }),
    err => err === syncError
  );

  assert.equal(screenshotDetached, 1);
  assert.deepEqual(events, [
    ['userfs.attach'],
    ['mkdir', '/profile-' + NS],
    ['mount', '/profile-' + NS],
    ['symlink', '/profile-' + NS, '/profile'],
    ['syncfs', true],
    ['unlink', '/profile'],
    ['unmount', '/profile-' + NS],
    ['rmdir', '/profile-' + NS],
    ['userfs.detach', '/swg'],
  ]);
});

test('W10-4: attachUserProfile fallback stops matching SWGUSERFS.mounts timers/ops without flushing', async t => {
  t.mock.method(console, 'warn', () => {});
  const cleared = [];
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.clearTimeout = id => cleared.push(id);
  t.after(() => { globalThis.clearTimeout = origClearTimeout; });

  const swgMount = { mountpoint: '/swg', tracking: true, timer: 42, ops: [['put', 'a'], ['del', 'b']] };
  const otherMount = { mountpoint: '/other', tracking: true, timer: 99, ops: [['put', 'c']] };
  let flushes = 0;
  const syncError = new Error('sync boom');

  const Module = {
    IDBFS: {},
    SWGUSERFS: {
      async attach() {},
      flush() { flushes++; },
      mounts: [otherMount, swgMount],
    },
    FS: {
      mkdir() {},
      mount() {},
      syncfs(_populate, cb) { cb(syncError); },
      unmount() {},
      rmdir() {},
    },
  };

  await assert.rejects(
    () => attachUserProfile(Module, { profileNamespace: NS }, {}),
    err => err === syncError
  );

  assert.equal(flushes, 0);
  assert.equal(swgMount.tracking, false);
  assert.equal(swgMount.timer, 0);
  assert.deepEqual(swgMount.ops, []);
  assert.deepEqual(cleared, [42]);
  assert.equal(otherMount.tracking, true);
  assert.equal(otherMount.timer, 99);
  assert.deepEqual(otherMount.ops, [['put', 'c']]);
});

test('W10-5: attachUserProfile only reverses FS steps that succeeded and tolerates cleanup throws', async t => {
  t.mock.method(console, 'warn', () => {});
  const events = [];
  const mountErr = new Error('mount failed');

  await assert.rejects(
    () => attachUserProfile({
      IDBFS: {},
      FS: {
        mkdir(dir) { events.push(['mkdir', dir]); },
        mount() { throw mountErr; },
        symlink(src, dst) { events.push(['symlink', src, dst]); },
        unlink(p) { events.push(['unlink', p]); },
        unmount(d) { events.push(['unmount', d]); },
        rmdir(d) { events.push(['rmdir', d]); },
        syncfs(_p, cb) { cb(null); },
      },
    }, { profileNamespace: NS }, {}),
    err => err === mountErr
  );
  assert.deepEqual(events, [
    ['mkdir', '/profile-' + NS],
    ['rmdir', '/profile-' + NS],
  ]);

  const symlinkErr = new Error('symlink failed');
  events.length = 0;
  await assert.rejects(
    () => attachUserProfile({
      IDBFS: {},
      SWGUSERFS: {
        async attach() {},
        detach() { throw new Error('detach threw'); },
      },
      FS: {
        mkdir(dir) { events.push(['mkdir', dir]); },
        mount(_f, _o, dir) { events.push(['mount', dir]); },
        symlink() { throw symlinkErr; },
        unlink(p) { events.push(['unlink', p]); },
        unmount(d) { events.push(['unmount', d]); throw new Error('unmount threw'); },
        rmdir(d) { events.push(['rmdir', d]); throw new Error('rmdir threw'); },
        syncfs(_p, cb) { cb(null); },
      },
    }, { profileNamespace: NS }, {}),
    err => err === symlinkErr
  );
  assert.deepEqual(events, [
    ['mkdir', '/profile-' + NS],
    ['mount', '/profile-' + NS],
    ['unmount', '/profile-' + NS],
    ['rmdir', '/profile-' + NS],
  ]);
});

test('W10-6: superseded boot after attachUserProfile cleans up SWGUSERFS without flush', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});
  const entry = 'w10-superseded-attach.mjs';
  registerClientMock(t, entry, `
    export const events = [];
    export let releaseAttach;
    export const attachStarted = new Promise(resolve => { globalThis.__w10AttachStarted = resolve; });
    export default () => ({
      FS: { mkdir() {}, chdir() {}, writeFile() {} },
      SWGUSERFS: {
        async attach({ namespace }) {
          events.push(['attach', namespace]);
          globalThis.__w10AttachStarted?.();
          await new Promise(resolve => { releaseAttach = resolve; });
        },
        detach(mp) { events.push(['detach', mp]); },
        flush() { events.push(['flush']); },
      },
      callMain() { events.push(['callMain']); },
    });
  `);

  const configA = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: ['client.cfg'],
    args: ['--'],
    bootId: BOOT_ID,
  };
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') {
      fetchCalls++;
      return Response.json(configA);
    }
    if (url === '/native/cfg/client.cfg') return new Response('[Client]\n');
    if (url === '/native/native-screenshots.mjs') throw new Error('no screenshots');
    throw new Error('unexpected fetch: ' + url);
  });

  const mod = await import('/native/' + entry);
  const status = makeStatus();
  const doc = makeDoc(status);

  const firstBoot = boot(doc);
  await mod.attachStarted;

  // Trigger a second boot while the first is awaiting SWGUSERFS.attach().
  // Make the second boot abort quickly right after superseding boot 1.
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (fetchCalls >= 3 && url === '/native/config.json') {
      return new Response(JSON.stringify({ error: 'superseded-stop' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    return origFetch(url, init);
  };
  await assert.rejects(() => boot(doc), /superseded-stop/);

  // Now let the first boot's attachUserProfile resolve.
  mod.releaseAttach();
  const firstResult = await firstBoot;
  assert.equal(firstResult, null);
  assert.deepEqual(mod.events, [
    ['attach', NS],
    ['detach', '/swg'],
  ]);
  delete globalThis.__w10AttachStarted;
});

test('W10-7: setNativeStatus sets ARIA role alert on error and status otherwise, safely when setAttribute missing', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});
  const entry = 'w10-aria-role.mjs';
  registerClientMock(t, entry, `
    export let opts;
    export default o => {
      opts = o;
      return {
        FS: { mkdir() {}, chdir() {}, writeFile() {} },
        callMain() {},
      };
    };
  `);
  const config = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: [],
    args: ['--'],
    bootId: BOOT_ID,
  };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    throw new Error('unexpected fetch: ' + url);
  });

  const status = makeStatus({ withSetAttribute: true });
  await boot(makeDoc(status));
  assert.equal(status.attrs.get('role'), 'status');
  assert.equal(status.hidden, true);

  const mod = await import('/native/' + entry);
  mod.opts.onAbort('boom');
  assert.equal(status.attrs.get('role'), 'alert');
  assert.equal(status.classes.has('error'), true);
  assert.equal(status.hidden, false);

  mod.opts.onExit(0);
  assert.equal(status.attrs.get('role'), 'status');
  assert.equal(status.classes.has('error'), false);

  // Mock without setAttribute must not throw.
  const noAttrStatus = makeStatus({ withSetAttribute: false });
  await boot(makeDoc(noAttrStatus));
  assert.doesNotThrow(() => mod.opts.onAbort('boom'));
  assert.doesNotThrow(() => mod.opts.onExit(0));
});

test('W10-8: boot skips Module.callMain and preserves status when onAbort or onExit fires before callMain', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const globalListeners = new Map();
  globalThis.addEventListener = (type, fn) => {
    if (!globalListeners.has(type)) globalListeners.set(type, new Set());
    globalListeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => {
    globalListeners.get(type)?.delete(fn);
  };

  for (const mode of ['abort-in-init', 'exit-in-init', 'exit-in-attach']) {
    globalListeners.clear();
    const entry = `w10-early-${mode}.mjs`;
    const stateKey = `__w10Early_${mode.replace(/-/g, '_')}`;
    const state = { callMain: 0, terminated: 0 };
    globalThis[stateKey] = state;
    t.after(() => { delete globalThis[stateKey]; });

    registerClientMock(t, entry, `
      export default opts => {
        const s = globalThis[${JSON.stringify(stateKey)}];
        if (${JSON.stringify(mode)} === 'abort-in-init') opts.onAbort('early-oom');
        if (${JSON.stringify(mode)} === 'exit-in-init') opts.onExit(7);
        return {
          PThread: { terminateAllThreads() { s.terminated++; } },
          FS: { mkdir() {}, chdir() {}, writeFile() {} },
          SWGUSERFS: {
            async attach() {
              if (${JSON.stringify(mode)} === 'exit-in-attach') opts.onExit(9);
            },
            flush() {},
          },
          callMain() { s.callMain++; },
        };
      };
    `);

    const config = {
      ready: true,
      edition: 'historical',
      entry,
      present: 'draw',
      profileNamespace: NS,
      cfgs: [],
      args: ['--'],
      bootId: BOOT_ID,
    };
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(config);
      throw new Error('unexpected fetch: ' + url);
    });

    const docListeners = new Map();
    const status = makeStatus();
    const baseDoc = makeDoc(status);
    const doc = {
      ...baseDoc,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn);
      },
    };

    await boot(doc);
    // Restore on every pass: stacked mocks would leave a fake fetch behind for later tests.
    fetchMock.mock.restore();
    assert.equal(state.callMain, 0, `${mode}: callMain must not run after early termination`);
    assert.equal(docListeners.get('fullscreenchange')?.size ?? 0, 0, `${mode}: fullscreenchange detached`);
    assert.equal(globalListeners.get('error')?.size ?? 0, 0, `${mode}: runtime error watcher not attached`);
    assert.equal(globalListeners.get('unhandledrejection')?.size ?? 0, 0, `${mode}: rejection watcher not attached`);
    if (mode === 'abort-in-init') {
      assert.equal(state.terminated, 1);
      assert.match(status.textContent, /The native client stopped: early-oom/);
      assert.equal(status.hidden, false);
    } else if (mode === 'exit-in-init') {
      assert.match(status.textContent, /The native client exited \(7\)\./);
      assert.equal(status.hidden, false);
    } else {
      assert.match(status.textContent, /The native client exited \(9\)\./);
      assert.equal(status.hidden, false);
    }
  }
});

test('W10-9: Historical boot overlaps stock.mjs import with confirmSelection and avoids unhandled rejections', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const order = [];
  let releaseConfirm;
  const confirmPending = new Promise(resolve => { releaseConfirm = resolve; });
  const entry = 'w10-stock-overlap.mjs';

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + entry) {
        const src = `
          export let attachOpts;
          export default () => ({
            FS: { mkdir() {}, chdir() {}, writeFile() {} },
            SWGUSERFS: {
              async attach(opts) { attachOpts = opts; },
              flush() {},
            },
            callMain() {},
          });
        `;
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src) };
      }
      if (specifier === './stock.mjs' && context.parentURL?.includes('w10-stock-overlap=1')) {
        order.push('stock-import-started');
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export function mapStockRestore(_p, b) { return b; }'),
        };
      }
      if (specifier === './stock.mjs' && context.parentURL?.includes('w10-stock-reject=1')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('throw new Error("stock-import-failed");'),
        };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  const histConfig = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: [],
    args: ['--'],
    bootId: BOOT_ID,
  };
  let cfgFetches = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') {
      cfgFetches++;
      if (cfgFetches === 2) {
        order.push('confirm-fetch-started');
        await confirmPending;
        order.push('confirm-fetch-resolved');
      }
      return Response.json(histConfig);
    }
    throw new Error('unexpected fetch: ' + url);
  });

  const { boot: isolatedBoot } = await import('../public/native/boot.mjs?w10-stock-overlap=1');
  const bootPromise = isolatedBoot(makeDoc(makeStatus()));
  for (let i = 0; i < 30 && !order.includes('confirm-fetch-started'); i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(order.includes('stock-import-started'), 'stock.mjs import must start before confirmSelection resolves');
  releaseConfirm();
  await bootPromise;
  const clientMod = await import('/native/' + entry);
  assert.equal(typeof clientMod.attachOpts?.mapRestoredFile, 'function');

  // If confirmSelection fails while stock.mjs also rejects, zero unhandledRejection fires.
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.removeListener('unhandledRejection', onUnhandled));

  let rejectFetches = 0;
  globalThis.fetch = async url => {
    if (url === '/native/config.json') {
      rejectFetches++;
      if (rejectFetches === 2) return Response.json({ ...histConfig, bootId: 'f'.repeat(32) });
      return Response.json(histConfig);
    }
    throw new Error('unexpected fetch: ' + url);
  };
  const { boot: rejectBoot } = await import('../public/native/boot.mjs?w10-stock-reject=1');
  await assert.rejects(() => rejectBoot(makeDoc(makeStatus())), /selection changed/i);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test('W10-10: checkLaunch validates config.udp URL policy', () => {
  const base = {
    ready: true,
    bootId: BOOT_ID,
    edition: 'historical',
    profileNamespace: NS,
    entry: 'SwgClient.mjs',
    present: 'canvas',
    cfgs: ['client.cfg'],
    args: ['--'],
  };

  for (const good of [
    undefined,
    'ws://127.0.0.1:41002/udp',
    'ws://127.0.0.1:0/udp',
    'ws://127.0.0.1:0',
    'ws://localhost:8080/udp',
    'ws://localhost',
    'ws://[::1]:41002/udp',
    'ws://127.0.0.1:41002/udp?token=abc',
    'wss://relay.example.test/udp',
    'wss://relay.example.test:8443',
    'wss://localhost:44463',
    'wss://relay.example.test/udp?user=a@b',
  ]) {
    assert.doesNotThrow(() => checkLaunch({ ...base, udp: good }), `expected valid udp=${JSON.stringify(good)}`);
  }

  for (const bad of [
    null,
    '',
    123,
    {},
    [],
    true,
    'http://127.0.0.1:41002/udp',
    'https://relay.example.test/udp',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'ws:127.0.0.1:41002/udp',
    'ws:///udp',
    'ws://relay.example.test/udp',
    'ws://10.0.0.1:41002/udp',
    'ws://192.168.1.1:41002/udp',
    'ws://[::ffff:127.0.0.1]:41002/udp',
    'ws://user:pass@127.0.0.1:41002/udp',
    'ws://user@127.0.0.1:41002/udp',
    'ws://@127.0.0.1:41002/udp',
    'ws://:@127.0.0.1:41002/udp',
    'wss://user@relay.example.test/udp',
    'ws://127.0.0.1:41002/udp#frag',
    'ws://127.0.0.1:41002/udp#',
    'wss://relay.example.test/udp#x',
    'ws://127.0.0.1:41002/udp\r\n',
    'ws://127.0.0.1:41002/\x00udp',
    'ws://127.0.0.1:41002/u\x7fdp',
    ' ws://127.0.0.1:41002/udp',
    'ws://evil.com\\@127.0.0.1/udp',
    'ws://127.0.0.1:99999/udp',
  ]) {
    assert.throws(() => checkLaunch({ ...base, udp: bad }), /Invalid native selection/, `expected reject udp=${JSON.stringify(bad)}`);
  }
});

test('W10-11: boot degrades gracefully when optional native-haptics.mjs fails to import', async t => {
  withBootGlobals(t);
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));

  const entry = 'w10-haptics-degrade.mjs';
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + entry) {
        const src = `
          export let opts, callMainCount = 0, mod;
          export default o => {
            opts = o;
            mod = { FS: { mkdir() {}, chdir() {}, writeFile() {} }, callMain() { callMainCount++; } };
            return mod;
          };
        `;
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src) };
      }
      if (specifier === './haptics.mjs' && context.parentURL?.includes('w10-haptics-fail=1')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('throw new Error("haptics-404");'),
        };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  const config = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: [],
    args: ['--'],
    bootId: BOOT_ID,
  };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    throw new Error('unexpected fetch: ' + url);
  });

  const { boot: isolatedBoot } = await import('../public/native/boot.mjs?w10-haptics-fail=1');
  await isolatedBoot(makeDoc(makeStatus()));
  const clientMod = await import('/native/' + entry);
  assert.equal(clientMod.callMainCount, 1);
  assert.equal(clientMod.mod.SWGHAPTICS, undefined);
  assert.ok(warnings.some(w => w.includes('haptics unavailable') && w.includes('haptics-404')));
  assert.doesNotThrow(() => clientMod.opts.onExit(0));
  assert.doesNotThrow(() => clientMod.opts.onAbort('boom'));
});

test('W10-12: #files modal guards cancel/continue during import, clears note on empty picker, and catches planProfileImport throws', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const entry = 'w10-files-guard.mjs';
  registerClientMock(t, entry, `
    export default () => ({
      FS: {
        analyzePath() { return { exists: false }; },
        mkdir() {},
        mkdirTree() {},
        utime() {},
        writeFile() {},
        readFile() { return new Uint8Array(0); },
        chdir() {},
      },
      SWGUSERFS: {
        mounts: [{ mountpoint: '/swg' }],
        async attach() {},
        flush() {},
        list() { return []; },
        readFile() { return null; },
      },
      callMain() {},
    });
  `);

  const makeEl = (tag, id = '') => {
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      textContent: '',
      value: '',
      disabled: false,
      hidden: false,
      open: false,
      files: [],
      returnValue: '',
      children,
      className: '',
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      dataset: {},
      setAttribute() {},
      getAttribute: () => null,
      appendChild(c) { children.push(c); c.parentNode = el; return c; },
      append(...ns) { for (const n of ns) el.appendChild(n); },
      replaceChildren(...ns) { children.length = 0; for (const n of ns) if (typeof n === 'object') el.appendChild(n); },
      remove() {},
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatch(type, event = { type, target: el }) { for (const fn of [...(listeners.get(type) ?? [])]) fn(event); return event; },
      listenerCount(type) { return listeners.get(type)?.size ?? 0; },
      focus() {},
    };
    return el;
  };

  let finishImportTest;
  const status = makeStatus();
  const panel = Object.assign(makeEl('dialog', 'files'), {
    showModal() {
      this.open = true;
      finishImportTest = runInteractions();
    },
    close(val = '') {
      this.open = false;
      this.returnValue = val;
      this.dispatch('close');
    },
  });
  const fileInput = makeEl('input', 'profile-import-input');
  const importBtn = makeEl('button', 'profile-import-apply');
  const note = makeEl('p', 'files-note');
  const host = makeEl('div', 'user-files-host');
  const doneBtn = makeEl('button', 'files-continue');
  const els = new Map([
    ['status', status],
    ['canvas', Object.assign(makeEl('canvas', 'canvas'), { focus() {} })],
    ['draw', makeEl('canvas', 'draw')],
    ['files', panel],
    ['profile-import-input', fileInput],
    ['profile-import-apply', importBtn],
    ['files-note', note],
    ['user-files-host', host],
    ['files-continue', doneBtn],
  ]);
  const doc = {
    title: '',
    location: { hash: '#files' },
    getElementById: id => els.get(id) ?? null,
    createElement: tag => makeEl(tag),
  };

  const runInteractions = async () => {
    // 1. Valid pick -> empty picker clears #files-note and disables import button.
    let releaseRead;
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    fileInput.files = [{
      webkitRelativePath: 'backup/profiles/char1/ui.uis',
      size: 4,
      lastModified: 2000,
      async arrayBuffer() { await readGate; return new Uint8Array([1, 2, 3, 4]).buffer; },
    }];
    fileInput.onchange();
    assert.match(note.textContent, /Ready to import 1 file/);
    assert.equal(importBtn.disabled, false);

    fileInput.files = [];
    fileInput.onchange();
    assert.equal(note.textContent, '');
    assert.equal(importBtn.disabled, true);

    // 2. Throwing planProfileImport() is caught and surfaced in #files-note.
    fileInput.files = {
      length: 1,
      [Symbol.iterator]() { throw new Error('picker-iter-boom'); },
    };
    assert.doesNotThrow(() => fileInput.onchange());
    assert.equal(importBtn.disabled, true);
    assert.match(note.textContent, /Profile import failed: picker-iter-boom/);

    // 3. During import: #files-continue is disabled, doneBtn.onclick is blocked, cancel calls preventDefault().
    fileInput.files = [{
      webkitRelativePath: 'backup/profiles/char1/ui.uis',
      size: 4,
      lastModified: 2000,
      async arrayBuffer() { await readGate; return new Uint8Array([1, 2, 3, 4]).buffer; },
    }];
    fileInput.onchange();
    const importPromise = importBtn.onclick();
    assert.equal(doneBtn.disabled, true);
    doneBtn.onclick();
    assert.equal(panel.open, true);

    let preventedDuring = false;
    panel.dispatch('cancel', { preventDefault() { preventedDuring = true; } });
    assert.equal(preventedDuring, true);

    releaseRead();
    await importPromise;
    assert.equal(doneBtn.disabled, false);

    let preventedAfter = false;
    panel.dispatch('cancel', { preventDefault() { preventedAfter = true; } });
    assert.equal(preventedAfter, false);

    doneBtn.onclick();
  };

  const config = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'canvas',
    profileNamespace: NS,
    cfgs: [],
    args: ['--'],
    bootId: BOOT_ID,
  };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    throw new Error('unexpected fetch: ' + url);
  });

  await boot(doc);
  await finishImportTest;
  assert.equal(panel.open, false);
  assert.equal(panel.listenerCount('cancel'), 0);
  assert.equal(panel.listenerCount('close'), 0);
});

test('W10-13: onExit and onAbort detach fullscreen and frame observer via unwatchCrash without detaching profile or removing pagehide', async t => {
  withBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const globalListeners = new Map();
  globalThis.addEventListener = (type, fn) => {
    if (!globalListeners.has(type)) globalListeners.set(type, new Set());
    globalListeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => {
    globalListeners.get(type)?.delete(fn);
  };

  let disconnectCount = 0;
  const origMO = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
  t.after(() => {
    if (origMO) Object.defineProperty(globalThis, 'MutationObserver', origMO);
    else delete globalThis.MutationObserver;
  });
  globalThis.MutationObserver = class {
    constructor() {}
    observe() {}
    disconnect() { disconnectCount++; }
  };

  const entry = 'w10-unwatch-crash.mjs';
  const stateKey = '__w10UnwatchCrashState';
  const state = { opts: null, flushes: 0, detaches: 0 };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  registerClientMock(t, entry, `
    export default opts => {
      const s = globalThis[${JSON.stringify(stateKey)}];
      s.opts = opts;
      return {
        FS: { mkdir() {}, chdir() {}, writeFile() {} },
        SWGUSERFS: {
          async attach() {},
          flush() { s.flushes++; },
          detach() { s.detaches++; },
        },
        callMain() {},
      };
    };
  `);

  const config = {
    ready: true,
    edition: 'historical',
    entry,
    present: 'draw',
    profileNamespace: NS,
    cfgs: [],
    args: ['--'],
    bootId: BOOT_ID,
  };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    throw new Error('unexpected fetch: ' + url);
  });

  const makeDrawDoc = () => {
    const docListeners = new Map();
    const props = new Map();
    const classes = new Set();
    const status = makeStatus();
    const canvas = {
      width: 1280,
      height: 720,
      focus() {},
      style: {
        setProperty(k, v) { props.set(k, v); },
        removeProperty(k) { props.delete(k); },
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
      },
    };
    const draw = { hidden: false };
    const doc = {
      title: '',
      getElementById: id => ({ status, canvas, draw })[id] ?? null,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn);
      },
    };
    return { doc, docListeners, props, classes };
  };

  // 1. Clean exit via onExit(0)
  const d1 = makeDrawDoc();
  await boot(d1.doc);
  assert.equal(d1.docListeners.get('fullscreenchange')?.size, 1);
  assert.equal(d1.classes.has('fit-frame'), true);
  assert.equal(globalListeners.get('pagehide')?.size, 1);

  state.opts.onExit(0);
  assert.equal(d1.docListeners.get('fullscreenchange')?.size, 0);
  assert.equal(disconnectCount, 1);
  assert.equal(d1.classes.has('fit-frame'), false);
  assert.equal(d1.props.has('--frame-ratio'), false);
  assert.equal(state.flushes, 1);
  assert.equal(state.detaches, 0);
  assert.equal(globalListeners.get('pagehide')?.size, 1);

  // Subsequent pagehide still flushes profile and does not double-disconnect MutationObserver.
  for (const fn of [...(globalListeners.get('pagehide') ?? [])]) fn();
  assert.equal(state.flushes, 2);
  assert.equal(disconnectCount, 1);

  // 2. Crash via onAbort('trap')
  const d2 = makeDrawDoc();
  await boot(d2.doc);
  assert.equal(d2.docListeners.get('fullscreenchange')?.size, 1);
  assert.equal(d2.classes.has('fit-frame'), true);
  const detachesBefore = state.detaches;
  const disconnectsBefore = disconnectCount;

  state.opts.onAbort('trap');
  assert.equal(d2.docListeners.get('fullscreenchange')?.size, 0);
  assert.equal(disconnectCount, disconnectsBefore + 1);
  assert.equal(d2.classes.has('fit-frame'), false);
  assert.equal(d2.props.has('--frame-ratio'), false);
  assert.equal(state.detaches, detachesBefore);
  assert.equal(globalListeners.get('pagehide')?.size, 1);
});
