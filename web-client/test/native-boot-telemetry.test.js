import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { bindArchives, boot, createBootTelemetry } from '../public/native/boot.mjs';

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

function fakeClock(times) {
  let i = 0;
  return () => times[Math.min(i++, times.length - 1)];
}

test('createBootTelemetry records stage durations, metadata, and totalMs with exact schema', async () => {
  const clock = fakeClock([
    100, // start
    100, 112.3456, // configMs = 12.346
    115, 130.5, // manifestMs = 15.5
    131, 140.25, // wasmImportMs = 9.25
    141, 200.75, // moduleInitMs = 59.75
    201, 210, // cfgsMs = 9
    211, 225.125, // profileMs = 14.125
    226, 232.5, // archiveBindMs = 6.5
    240.5, // finalize totalMs = 140.5
  ]);
  const telemetry = createBootTelemetry(clock);

  const initial = telemetry.snapshot();
  assert.deepEqual(Object.keys(initial).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(initial.stages).sort(), STAGE_KEYS);
  assert.deepEqual(initial, {
    edition: null,
    present: null,
    memory64: false,
    stages: {
      configMs: null,
      manifestMs: null,
      wasmImportMs: null,
      moduleInitMs: null,
      cfgsMs: null,
      profileMs: null,
      archiveBindMs: null,
      totalMs: 0,
    },
    profileMode: null,
    archiveCount: 0,
    cfgCount: 0,
  });

  telemetry.setConfig({
    edition: 'source',
    present: 'draw',
    cfgs: ['client.cfg', 'custom.cfg', 'login.cfg'],
    bootId: 'f'.repeat(32),
    profileNamespace: 'swg-v1-source-abcdef012345',
    udp: 'ws://127.0.0.1:41002/udp',
    entry: '/home/secret/SwgClient.mjs',
  });
  telemetry.setMemory64(true);
  telemetry.setProfileMode('userfs+idbfs');
  telemetry.setArchiveCount(42);

  assert.equal(await telemetry.measure('configMs', async () => 'cfg'), 'cfg');
  assert.equal(await telemetry.measure('manifestMs', async () => 'man'), 'man');
  assert.equal(await telemetry.measure('wasmImportMs', async () => 'mod'), 'mod');
  assert.equal(await telemetry.measure('moduleInitMs', async () => 'init'), 'init');
  assert.equal(await telemetry.measure('cfgsMs', async () => 'cfgs'), 'cfgs');
  assert.equal(await telemetry.measure('profileMs', async () => 'prof'), 'prof');
  assert.equal(await telemetry.measure('archiveBindMs', async () => 'bind'), 'bind');

  const done = telemetry.finalize();
  assert.deepEqual(done, {
    edition: 'source',
    present: 'draw',
    memory64: true,
    stages: {
      configMs: 12.346,
      manifestMs: 15.5,
      wasmImportMs: 9.25,
      moduleInitMs: 59.75,
      cfgsMs: 9,
      profileMs: 14.125,
      archiveBindMs: 6.5,
      totalMs: 140.5,
    },
    profileMode: 'userfs+idbfs',
    archiveCount: 42,
    cfgCount: 3,
  });

  // snapshot() returns defensive copies
  done.stages.configMs = 9999;
  assert.equal(telemetry.snapshot().stages.configMs, 12.346);
});

test('createBootTelemetry allow-lists values and records zero host paths or tokens', () => {
  const telemetry = createBootTelemetry(fakeClock([0, 5]));
  const secretPath = '/home/alice/SWG/secret_token_dir';
  const secretToken = 'deadbeef'.repeat(4);

  telemetry.setConfig({
    edition: secretPath,
    present: secretToken,
    cfgs: 'not-an-array',
    bootId: secretToken,
    profileNamespace: 'swg-v1-source-' + secretToken.slice(0, 12),
    folder: '/games/swg',
    udp: 'ws://127.0.0.1:41002/udp?token=' + secretToken,
  });
  telemetry.setProfileMode('/tmp/profile-' + secretToken);
  telemetry.setMemory64('yes');
  telemetry.setArchiveCount(-3);
  telemetry.record('configMs', -10);
  telemetry.record('manifestMs', Number.NaN);
  telemetry.record('wasmImportMs', Number.POSITIVE_INFINITY);
  telemetry.record('/etc/passwd', 123);
  telemetry.record(secretToken, 456);

  const snap = telemetry.finalize();
  assert.deepEqual(Object.keys(snap).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(snap.stages).sort(), STAGE_KEYS);
  assert.equal(snap.edition, null);
  assert.equal(snap.present, null);
  assert.equal(snap.profileMode, null);
  assert.equal(snap.memory64, false);
  assert.equal(snap.archiveCount, 0);
  assert.equal(snap.cfgCount, 0);
  assert.equal(snap.stages.configMs, 0);
  assert.equal(snap.stages.manifestMs, 0);
  assert.equal(snap.stages.wasmImportMs, 0);
  assert.equal(snap.stages.totalMs, 5);

  const serialized = JSON.stringify(snap);
  for (const forbidden of [
    secretPath,
    secretToken,
    'swg-v1-',
    '/home',
    '/mnt',
    '/tmp',
    '/etc',
    '\\',
    'bootId',
    'profileNamespace',
    'ws://',
    'token',
    'folder',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `telemetry leaked: ${forbidden}`);
  }
});

test('createBootTelemetry measure still records duration when a stage throws', async () => {
  const telemetry = createBootTelemetry(fakeClock([10, 10, 27.5, 30]));
  await assert.rejects(
    () => telemetry.measure('manifestMs', async () => { throw new Error('/home/secret/boom'); }),
    /boom/
  );
  const snap = telemetry.finalize();
  assert.equal(snap.stages.manifestMs, 17.5);
  assert.equal(snap.stages.totalMs, 20);
  assert.equal(JSON.stringify(snap).includes('secret'), false);
});

test('bindArchives reports Memory64 pointer mode and total sealed archive + loose count', () => {
  const heap = new Uint8Array(65536 + 512);
  let added = 0;
  let reported = null;
  const m = {
    HEAPU8: heap,
    _malloc: () => 65536n,
    _free: () => {},
    _swg_archive_count: () => added,
    _swg_archive_add: () => { added++; return 1; },
    _swg_archive_seal: () => added,
  };
  const catalog = {
    version: 1,
    edition: 'source',
    files: [{ name: 'sku0_client.toc', id: 'a'.repeat(32), bytes: 72, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: 'b'.repeat(32), bytes: 24 }],
  };
  const mounts = bindArchives(m, catalog, info => { reported = info; });
  assert.deepEqual(mounts, [{ name: 'sku0_client.toc', priority: 0 }]);
  assert.deepEqual(reported, { memory64: true, archiveCount: 2 });
});

test('boot() publishes globalThis.__swgBootTelemetry with stage timings and zero sensitive tokens', async t => {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;
    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;
    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;
  });
  globalThis.crossOriginIsolated = true;

  const bootId = 'c'.repeat(32);
  const profileNamespace = 'swg-v1-source-abcdef012345';
  const entry = 'boot-telemetry-fixture.mjs';
  const udp = 'ws://127.0.0.1:41002/udp';
  const archiveId = 'd'.repeat(32);
  const looseId = 'e'.repeat(32);

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      const source = `
        export default async function SwgClient() {
          let added = 0;
          const heap = new Uint8Array(4096);
          return {
            HEAPU8: heap,
            IDBFS: { kind: 'idbfs' },
            FS: {
              mkdir() {},
              mount() {},
              symlink() {},
              writeFile() {},
              chdir() {},
              syncfs(_p, cb) { cb?.(null); },
            },
            _malloc: () => 64n,
            _free() {},
            _swg_archive_count: () => added,
            _swg_archive_add: () => { added++; return 1; },
            _swg_archive_seal: () => added,
            callMain() {},
          };
        }
      `;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());

  const config = {
    ready: true,
    bootId,
    edition: 'source',
    entry,
    present: 'draw',
    cfgs: ['client.cfg', 'custom.cfg', 'login.cfg'],
    args: ['--'],
    profileNamespace,
    udp,
    archives: true,
  };
  const manifest = {
    version: 1,
    edition: 'source',
    files: [{ name: 'sku0_client.toc', id: archiveId, bytes: 72, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: looseId, bytes: 24 }],
  };

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  const status = { hidden: false, classList: { toggle() {} } };
  const canvas = { focus() {} };
  const draw = {};
  await boot({ getElementById: id => ({ canvas, draw, status })[id] });

  const telemetry = globalThis.__swgBootTelemetry;
  assert.ok(telemetry, 'expected globalThis.__swgBootTelemetry to be set');
  assert.deepEqual(Object.keys(telemetry).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(telemetry.stages).sort(), STAGE_KEYS);
  assert.equal(telemetry.edition, 'source');
  assert.equal(telemetry.present, 'draw');
  assert.equal(telemetry.memory64, true);
  assert.equal(telemetry.profileMode, 'idbfs');
  assert.equal(telemetry.archiveCount, 2);
  assert.equal(telemetry.cfgCount, 3);
  for (const key of STAGE_KEYS) {
    assert.equal(typeof telemetry.stages[key], 'number', `stage ${key} should be numeric`);
    assert.ok(Number.isFinite(telemetry.stages[key]) && telemetry.stages[key] >= 0, `stage ${key} non-negative`);
  }

  const serialized = JSON.stringify(telemetry);
  for (const forbidden of [
    bootId,
    profileNamespace,
    entry,
    udp,
    archiveId,
    looseId,
    'sku0_client.toc',
    'defaultLights.iff',
    'client.cfg',
    'custom.cfg',
    '/home',
    '/mnt',
    '/tmp',
    '/swg',
    '/profile',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `boot telemetry leaked: ${forbidden}`);
  }
});

test('boot() publishes partial telemetry on early error without leaking error text', async t => {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;
    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;
    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;
  });
  globalThis.crossOriginIsolated = false;

  const status = { hidden: false, classList: { toggle() {} } };
  await assert.rejects(
    () => boot({ getElementById: id => ({ status })[id] }),
    /cross-origin isolated/
  );
  const telemetry = globalThis.__swgBootTelemetry;
  assert.ok(telemetry);
  assert.equal(telemetry.edition, null);
  assert.equal(telemetry.stages.configMs, null);
  assert.equal(typeof telemetry.stages.totalMs, 'number');
  assert.ok(telemetry.stages.totalMs >= 0);
  assert.equal(JSON.stringify(telemetry).includes('isolated'), false);
});
