import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { attachUserProfile, boot } from '../public/native/boot.mjs';
import { mapStockRestore } from '../public/native/stock.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

function makeVirtualFs({ hasSymlink = true, onSyncfs = null } = {}) {
  const calls = [];
  const symlinks = new Map();
  const mounts = new Map();
  const files = new Map();

  function resolvePath(path) {
    for (const [link, target] of symlinks) {
      if (path === link) return target;
      if (path.startsWith(link + '/')) return target + path.slice(link.length);
    }
    return path;
  }

  const FS = {
    mkdir(dir) {
      calls.push(['mkdir', dir]);
    },
    mount(fs, opts, dir) {
      calls.push(['mount', fs, opts, dir]);
      mounts.set(dir, { fs, opts });
    },
    writeFile(path, bytes) {
      const resolved = resolvePath(path);
      calls.push(['writeFile', resolved]);
      files.set(resolved, bytes);
    },
    readFile(path) {
      return files.get(resolvePath(path));
    },
    syncfs(populate, cb) {
      calls.push(['syncfs', populate]);
      if (onSyncfs) return onSyncfs(populate, cb);
      cb?.(null);
    },
  };

  if (hasSymlink) {
    FS.symlink = (target, link) => {
      calls.push(['symlink', target, link]);
      symlinks.set(link, target);
    };
  }

  return { FS, calls, symlinks, mounts, files, resolvePath };
}

test('attachUserProfile isolates Historical and Source profiles across SWGUSERFS namespaces and IDBFS symlink mounts', async () => {
  const histNs = 'swg-v1-historical-111111111111';
  const sourceNs = 'swg-v1-source-222222222222';
  const histInputs = { 'client.cfg': new Uint8Array([1]) };
  const sourceInputs = {
    'client.cfg': new Uint8Array([2]),
    'custom.cfg': new Uint8Array([3]),
  };

  const histAttach = [];
  const sourceAttach = [];
  let histFlushes = 0;
  let sourceFlushes = 0;
  const histFs = makeVirtualFs();
  const sourceFs = makeVirtualFs();
  const histIdbfs = { edition: 'historical' };
  const sourceIdbfs = { edition: 'source' };

  const histModule = {
    IDBFS: histIdbfs,
    FS: histFs.FS,
    SWGUSERFS: {
      attach: async opts => { histAttach.push(opts); },
      flush: () => { histFlushes++; },
    },
  };
  const sourceModule = {
    IDBFS: sourceIdbfs,
    FS: sourceFs.FS,
    SWGUSERFS: {
      attach: async opts => { sourceAttach.push(opts); },
      flush: () => { sourceFlushes++; },
    },
  };

  const histProfile = await attachUserProfile(histModule, { edition: 'historical', profileNamespace: histNs }, histInputs);
  const sourceProfile = await attachUserProfile(sourceModule, { edition: 'source', profileNamespace: sourceNs }, sourceInputs);

  assert.equal(histProfile.mode, 'userfs+idbfs');
  assert.equal(sourceProfile.mode, 'userfs+idbfs');

  assert.deepEqual(histAttach, [{ mountpoint: '/swg', namespace: histNs, inputs: histInputs, ignoreRootConfigs: true, mapRestoredFile: mapStockRestore }]);
  assert.deepEqual(sourceAttach, [{ mountpoint: '/swg', namespace: sourceNs, inputs: sourceInputs, ignoreRootConfigs: true }]);
  assert.notEqual(histAttach[0].namespace, sourceAttach[0].namespace);

  assert.deepEqual(histFs.calls, [
    ['mkdir', '/profile-' + histNs],
    ['mount', histIdbfs, {}, '/profile-' + histNs],
    ['symlink', '/profile-' + histNs, '/profile'],
    ['syncfs', true],
  ]);
  assert.deepEqual(sourceFs.calls, [
    ['mkdir', '/profile-' + sourceNs],
    ['mount', sourceIdbfs, {}, '/profile-' + sourceNs],
    ['symlink', '/profile-' + sourceNs, '/profile'],
    ['syncfs', true],
  ]);

  assert.equal(histFs.symlinks.get('/profile'), '/profile-' + histNs);
  assert.equal(sourceFs.symlinks.get('/profile'), '/profile-' + sourceNs);
  assert.notEqual(histFs.symlinks.get('/profile'), sourceFs.symlinks.get('/profile'));

  histFs.FS.writeFile('/profile/registry.dat', new Uint8Array([0xaa]));
  sourceFs.FS.writeFile('/profile/registry.dat', new Uint8Array([0xbb]));
  assert.deepEqual(histFs.files.get('/profile-' + histNs + '/registry.dat'), new Uint8Array([0xaa]));
  assert.equal(histFs.files.has('/profile-' + sourceNs + '/registry.dat'), false);
  assert.deepEqual(sourceFs.files.get('/profile-' + sourceNs + '/registry.dat'), new Uint8Array([0xbb]));
  assert.equal(sourceFs.files.has('/profile-' + histNs + '/registry.dat'), false);

  histProfile.flush();
  assert.equal(histFlushes, 1);
  assert.equal(sourceFlushes, 0);
  assert.deepEqual(histFs.calls.at(-1), ['syncfs', false]);

  sourceProfile.flush();
  assert.equal(histFlushes, 1);
  assert.equal(sourceFlushes, 1);
  assert.deepEqual(sourceFs.calls.at(-1), ['syncfs', false]);
});

test('attachUserProfile wires screenshots exporter only when SWGUSERFS and profileNamespace are active', async () => {
  const ns = 'swg-v1-source-abcdef012345';
  const order = [];
  const attachedTo = [];
  const userFs = {
    attach: async () => { order.push('userfs.attach'); },
    flush: () => {},
  };
  const screenshots = {
    attachToUserFs(fs) {
      order.push('screenshots.attachToUserFs');
      attachedTo.push(fs);
    },
  };
  const fs = makeVirtualFs();

  const withScreenshots = await attachUserProfile(
    { SWGUSERFS: userFs, IDBFS: {}, FS: fs.FS },
    { profileNamespace: ns },
    {},
    { screenshots }
  );
  assert.equal(withScreenshots.screenshots, screenshots);
  assert.deepEqual(order, ['userfs.attach', 'screenshots.attachToUserFs']);
  assert.deepEqual(attachedTo, [userFs]);

  const withoutScreenshots = await attachUserProfile(
    { SWGUSERFS: userFs, IDBFS: {}, FS: makeVirtualFs().FS },
    { profileNamespace: ns },
    {}
  );
  assert.equal('screenshots' in withoutScreenshots, false);

  const partialScreenshots = { label: 'noop' };
  const withPartial = await attachUserProfile(
    { SWGUSERFS: userFs, IDBFS: {}, FS: makeVirtualFs().FS },
    { profileNamespace: ns },
    {},
    { screenshots: partialScreenshots }
  );
  assert.equal(withPartial.screenshots, partialScreenshots);

  attachedTo.length = 0;
  const noUserFs = await attachUserProfile(
    { IDBFS: {}, FS: makeVirtualFs().FS },
    { profileNamespace: ns },
    {},
    { screenshots }
  );
  assert.equal(noUserFs.mode, 'idbfs');
  assert.deepEqual(attachedTo, []);
  assert.equal(noUserFs.screenshots, screenshots);
});

test('attachUserProfile flushes SWGUSERFS before IDBFS syncfs(false) and preserves order across repeated flushes', async () => {
  const ns = 'swg-v1-source-fedcba987654';
  const timeline = [];
  const syncCallbacks = [];
  const Module = {
    IDBFS: { kind: 'idbfs' },
    SWGUSERFS: {
      attach: async () => {
        await Promise.resolve();
        timeline.push('userfs.attach');
      },
      flush: () => {
        timeline.push('userfs.flush');
      },
    },
    FS: {
      mkdir: dir => timeline.push(`fs.mkdir:${dir}`),
      mount: (_fs, _opts, dir) => timeline.push(`fs.mount:${dir}`),
      symlink: (target, link) => timeline.push(`fs.symlink:${target}->${link}`),
      syncfs: (populate, cb) => {
        timeline.push(`fs.syncfs:${populate}`);
        syncCallbacks.push({ populate, cb });
        cb?.(null);
      },
    },
  };

  const profile = await attachUserProfile(Module, { profileNamespace: ns }, {});
  assert.deepEqual(timeline, [
    'userfs.attach',
    `fs.mkdir:/profile-${ns}`,
    `fs.mount:/profile-${ns}`,
    `fs.symlink:/profile-${ns}->/profile`,
    'fs.syncfs:true',
  ]);

  timeline.length = 0;
  profile.flush();
  profile.flush();
  assert.deepEqual(timeline, [
    'userfs.flush',
    'fs.syncfs:false',
    'userfs.flush',
    'fs.syncfs:false',
  ]);
  assert.equal(typeof syncCallbacks[1].cb, 'function');
  assert.equal(typeof syncCallbacks[2].cb, 'function');
});

test('attachUserProfile tolerates missing SWGUSERFS.flush and IDBFS callback errors on flush', async () => {
  const ns = 'swg-v1-historical-0123456789ab';

  for (const flushValue of [undefined, null]) {
    const captured = [];
    const fs = makeVirtualFs({
      onSyncfs(populate, cb) {
        captured.push({ populate, cb });
        if (!populate) {
          cb?.(new Error('IDB quota exceeded'));
          return;
        }
        cb?.(null);
      },
    });
    const swgUserFs = { attach: async () => {} };
    if (flushValue !== undefined) swgUserFs.flush = flushValue;

    const profile = await attachUserProfile(
      { SWGUSERFS: swgUserFs, IDBFS: {}, FS: fs.FS },
      { profileNamespace: ns },
      {}
    );
    assert.equal(profile.mode, 'userfs+idbfs');
    assert.doesNotThrow(() => profile.flush());
    assert.deepEqual(fs.calls.at(-1), ['syncfs', false]);
    assert.equal(typeof captured.at(-1).cb, 'function');
    assert.doesNotThrow(() => captured.at(-1).cb(new Error('late IDB write error')));
  }

  // userfs-only mode without flush method
  const userfsOnly = await attachUserProfile(
    { SWGUSERFS: { attach: async () => {} } },
    { profileNamespace: ns },
    {}
  );
  assert.equal(userfsOnly.mode, 'userfs');
  assert.doesNotThrow(() => userfsOnly.flush());

  // async error callback from syncfs(false) must not cause an unhandled rejection
  let asyncCbDone;
  const asyncCallbackFinished = new Promise(resolve => { asyncCbDone = resolve; });
  const asyncFs = makeVirtualFs({
    onSyncfs(populate, cb) {
      if (populate) return cb?.(null);
      queueMicrotask(() => {
        cb?.(new Error('async IDB persist failure'));
        asyncCbDone();
      });
    },
  });
  let flushedCount = 0;
  const profileAsync = await attachUserProfile(
    {
      SWGUSERFS: { attach: async () => {}, flush: () => { flushedCount++; } },
      IDBFS: {},
      FS: asyncFs.FS,
    },
    { profileNamespace: ns },
    {}
  );
  assert.doesNotThrow(() => profileAsync.flush());
  assert.equal(flushedCount, 1);
  await asyncCallbackFinished;
});

test('boot flushes profile in order on onExit, onAbort, and pagehide with IDBFS error isolation', async t => {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedAddEventListener = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  const listeners = new Map();

  globalThis.crossOriginIsolated = true;
  globalThis.addEventListener = (event, handler) => {
    const list = listeners.get(event) ?? [];
    list.push(handler);
    listeners.set(event, list);
  };
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;
    if (savedAddEventListener) Object.defineProperty(globalThis, 'addEventListener', savedAddEventListener);
    else delete globalThis.addEventListener;
    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;
    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;
  });

  const entry = 'profile-lifecycle-fixture.mjs';
  const source = `
    export const state = { events: [], onExit: null, onAbort: null, omitFlush: false };
    export default function SwgClient(opts) {
      state.onExit = opts.onExit;
      state.onAbort = opts.onAbort;
      const userfs = {
        async attach({ mountpoint, namespace }) {
          state.events.push(['userfs.attach', mountpoint, namespace]);
        },
      };
      if (!state.omitFlush) {
        userfs.flush = () => { state.events.push(['userfs.flush']); };
      }
      return {
        IDBFS: { kind: 'idbfs' },
        SWGUSERFS: userfs,
        FS: {
          mkdir(dir) { state.events.push(['mkdir', dir]); },
          mount(_fs, _opts, dir) { state.events.push(['mount', dir]); },
          symlink(target, link) { state.events.push(['symlink', target, link]); },
          writeFile() {},
          chdir() {},
          syncfs(populate, cb) {
            state.events.push(['syncfs', populate]);
            cb?.(populate ? null : new Error('persist error on lifecycle event'));
          },
        },
        callMain() { state.events.push(['callMain']); },
      };
    }
  `;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());

  const { state } = await import('/native/' + entry);
  const config = {
    ready: true,
    edition: 'source',
    entry,
    present: 'canvas',
    profileNamespace: 'swg-v1-source-aaaabbbbcccc',
    cfgs: ['client.cfg', 'options.cfg', 'user.cfg'],
    args: ['--'],
    bootId: '9'.repeat(32),
  };

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const status = { textContent: '', hidden: false, classList: { toggle() {} } };
  const doc = { getElementById: id => id === 'status' ? status : { focus() {}, hidden: false } };

  await boot(doc);
  assert.equal(globalThis.__swgBootTelemetry.profileMode, 'userfs+idbfs');
  assert.equal(typeof state.onExit, 'function');
  assert.equal(typeof state.onAbort, 'function');
  const pagehideHandlers = listeners.get('pagehide') ?? [];
  assert.equal(pagehideHandlers.length, 1);

  state.events.length = 0;
  assert.doesNotThrow(() => state.onAbort('test abort'));
  assert.deepEqual(state.events, [['userfs.flush'], ['syncfs', false]]);

  state.events.length = 0;
  assert.doesNotThrow(() => state.onExit(0));
  assert.deepEqual(state.events, [['userfs.flush'], ['syncfs', false]]);

  state.events.length = 0;
  assert.doesNotThrow(() => pagehideHandlers[0]());
  assert.deepEqual(state.events, [['userfs.flush'], ['syncfs', false]]);

  // Second boot with missing SWGUSERFS.flush still syncs IDBFS cleanly on exit/pagehide.
  listeners.clear();
  state.events.length = 0;
  state.omitFlush = true;
  await boot(doc);
  const secondPagehideHandlers = listeners.get('pagehide') ?? [];
  assert.equal(secondPagehideHandlers.length, 1);

  state.events.length = 0;
  assert.doesNotThrow(() => state.onExit(0));
  assert.deepEqual(state.events, [['syncfs', false]]);

  state.events.length = 0;
  assert.doesNotThrow(() => secondPagehideHandlers[0]());
  assert.deepEqual(state.events, [['syncfs', false]]);
});

test('attachUserProfile rejects cleanly when initial FS.syncfs(true) populates with an error', async () => {
  const ns = 'swg-v1-source-deadbeef1234';
  const expectedError = new Error('IndexedDB blocked');

  for (const [label, errValue, asyncMode] of [
    ['sync Error instance', expectedError, false],
    ['async Error instance', expectedError, true],
    ['non-Error truthy value', 'QuotaExceededError', false],
  ]) {
    const events = [];
    const fs = makeVirtualFs({
      onSyncfs(populate, cb) {
        events.push(['syncfs', populate]);
        if (asyncMode) queueMicrotask(() => cb(errValue));
        else cb(errValue);
      },
    });
    const Module = {
      IDBFS: {},
      SWGUSERFS: {
        attach: async () => { events.push(['userfs.attach']); },
        flush: () => { events.push(['userfs.flush']); },
      },
      FS: fs.FS,
    };

    await assert.rejects(
      () => attachUserProfile(Module, { profileNamespace: ns }, {}),
      err => {
        assert.equal(err, errValue, label);
        return true;
      },
      label
    );

    assert.deepEqual(events, [['userfs.attach'], ['syncfs', true]], label);
    assert.deepEqual(fs.calls, [
      ['mkdir', '/profile-' + ns],
      ['mount', Module.IDBFS, {}, '/profile-' + ns],
      ['symlink', '/profile-' + ns, '/profile'],
      ['syncfs', true],
    ], label);
  }

  // Falsy completion values resolve cleanly.
  for (const cbArg of ['omit', undefined, null, false, 0, '']) {
    const fs = makeVirtualFs({
      onSyncfs(_populate, cb) {
        if (cbArg === 'omit') cb();
        else cb(cbArg);
      },
    });
    const profile = await attachUserProfile({ IDBFS: {}, FS: fs.FS }, { profileNamespace: ns }, {});
    assert.equal(profile.mode, 'idbfs');
  }
});

test('attachUserProfile rejects before touching FS when SWGUSERFS.attach rejects', async () => {
  const ns = 'swg-v1-historical-cafebabe0000';
  const attachError = new Error('OPFS unavailable');
  const fs = makeVirtualFs();

  await assert.rejects(
    () => attachUserProfile(
      {
        IDBFS: {},
        FS: fs.FS,
        SWGUSERFS: { attach: async () => { throw attachError; } },
      },
      { profileNamespace: ns },
      {}
    ),
    err => err === attachError
  );
  assert.deepEqual(fs.calls, []);
});

test('attachUserProfile falls back to plain /profile when FS.symlink is absent or non-function', async () => {
  const ns = 'swg-v1-source-123456abcdef';

  // Case 1: SWGUSERFS + ns present, FS.symlink absent.
  const attached = [];
  const events = [];
  const fsNoSymlink = makeVirtualFs({ hasSymlink: false });
  const idbfs1 = { kind: 'idbfs-1' };
  const profile1 = await attachUserProfile(
    {
      IDBFS: idbfs1,
      FS: fsNoSymlink.FS,
      SWGUSERFS: {
        attach: async opts => { attached.push(opts); },
        flush: () => { events.push('userfs.flush'); },
      },
    },
    { profileNamespace: ns },
    { 'client.cfg': new Uint8Array([9]) }
  );
  assert.equal(profile1.mode, 'userfs+idbfs');
  assert.deepEqual(attached, [{ mountpoint: '/swg', namespace: ns, ignoreRootConfigs: true, inputs: { 'client.cfg': new Uint8Array([9]) } }]);
  assert.deepEqual(fsNoSymlink.calls, [
    ['mkdir', '/profile'],
    ['mount', idbfs1, {}, '/profile'],
    ['syncfs', true],
  ]);
  profile1.flush();
  assert.deepEqual(events, ['userfs.flush']);
  assert.deepEqual(fsNoSymlink.calls.at(-1), ['syncfs', false]);

  // Case 2: FS.symlink is null (non-function) without SWGUSERFS.
  const fsNullSymlink = makeVirtualFs({ hasSymlink: false });
  fsNullSymlink.FS.symlink = null;
  const idbfs2 = { kind: 'idbfs-2' };
  const profile2 = await attachUserProfile(
    { IDBFS: idbfs2, FS: fsNullSymlink.FS },
    { profileNamespace: ns },
    {}
  );
  assert.equal(profile2.mode, 'idbfs');
  assert.deepEqual(fsNullSymlink.calls, [
    ['mkdir', '/profile'],
    ['mount', idbfs2, {}, '/profile'],
    ['syncfs', true],
  ]);
  profile2.flush();
  assert.deepEqual(fsNullSymlink.calls.at(-1), ['syncfs', false]);
});

test('attachUserProfile falls back to plain IDBFS /profile when profileNamespace is null, missing, or empty', async () => {
  for (const config of [
    { profileNamespace: null },
    { profileNamespace: undefined },
    { profileNamespace: '' },
    null,
    undefined,
  ]) {
    let userfsAttached = false;
    let userfsFlushed = false;
    let screenshotAttached = false;
    const fs = makeVirtualFs({ hasSymlink: true });
    const idbfs = { kind: 'idbfs' };

    const profile = await attachUserProfile(
      {
        IDBFS: idbfs,
        FS: fs.FS,
        SWGUSERFS: {
          attach: async () => { userfsAttached = true; },
          flush: () => { userfsFlushed = true; },
        },
      },
      config,
      { 'client.cfg': new Uint8Array([1]) },
      { screenshots: { attachToUserFs: () => { screenshotAttached = true; } } }
    );

    assert.equal(profile.mode, 'idbfs');
    assert.equal(userfsAttached, false);
    assert.equal(screenshotAttached, false);
    assert.deepEqual(fs.calls, [
      ['mkdir', '/profile'],
      ['mount', idbfs, {}, '/profile'],
      ['syncfs', true],
    ]);

    profile.flush();
    assert.equal(userfsFlushed, false);
    assert.deepEqual(fs.calls.at(-1), ['syncfs', false]);
  }
});

test('attachUserProfile handles incomplete SWGUSERFS and missing IDBFS/FS combinations', async () => {
  const ns = 'swg-v1-historical-89abcdef0123';

  // SWGUSERFS without callable attach is ignored completely.
  let orphanedFlushCalled = false;
  const fs = makeVirtualFs({ hasSymlink: true });
  const idbfs = { kind: 'idbfs' };
  const incompleteUserFs = await attachUserProfile(
    {
      IDBFS: idbfs,
      FS: fs.FS,
      SWGUSERFS: { attach: 'not-a-function', flush: () => { orphanedFlushCalled = true; } },
    },
    { profileNamespace: ns },
    {}
  );
  assert.equal(incompleteUserFs.mode, 'idbfs');
  assert.deepEqual(fs.calls, [
    ['mkdir', '/profile-' + ns],
    ['mount', idbfs, {}, '/profile-' + ns],
    ['symlink', '/profile-' + ns, '/profile'],
    ['syncfs', true],
  ]);
  incompleteUserFs.flush();
  assert.equal(orphanedFlushCalled, false);
  assert.deepEqual(fs.calls.at(-1), ['syncfs', false]);

  // SWGUSERFS + ns with FS but no IDBFS => userfs mode.
  let flushes = 0;
  const fsOnly = makeVirtualFs({ hasSymlink: true });
  const noIdbfs = await attachUserProfile(
    {
      FS: fsOnly.FS,
      SWGUSERFS: { attach: async () => {}, flush: () => { flushes++; } },
    },
    { profileNamespace: ns },
    {}
  );
  assert.equal(noIdbfs.mode, 'userfs');
  assert.deepEqual(fsOnly.calls, []);
  noIdbfs.flush();
  assert.equal(flushes, 1);
  assert.deepEqual(fsOnly.calls, []);

  // SWGUSERFS + ns with IDBFS but no FS => userfs mode.
  const noFs = await attachUserProfile(
    {
      IDBFS: {},
      SWGUSERFS: { attach: async () => {}, flush: () => { flushes++; } },
    },
    { profileNamespace: ns },
    {}
  );
  assert.equal(noFs.mode, 'userfs');
  noFs.flush();
  assert.equal(flushes, 2);

  // Neither SWGUSERFS nor IDBFS/FS => mode defaults to 'idbfs' with no-op flush.
  const neither = await attachUserProfile({}, { profileNamespace: ns }, {});
  assert.equal(neither.mode, 'idbfs');
  assert.doesNotThrow(() => neither.flush());
});
