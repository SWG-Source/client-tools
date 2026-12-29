import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { bareGateway } from './bare-gateway.mjs';
import { createNativeApp } from '../lib/native-app.js';

const SERVER_PATH = bareGateway();
const sha256 = data => createHash('sha256').update(data).digest('hex');

function makeTempDir(t, prefix = 'swg-startup-flags-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTempApp(t, { entry = 'SwgClient.mjs', createEntry = true, entryBody = '// stub\n', indices, extraFiles = {} } = {}) {
  const app = makeTempDir(t, 'swg-startup-app-');
  if (createEntry) writeFileSync(join(app, entry), entryBody);
  for (const [name, content] of Object.entries(extraFiles)) {
    writeFileSync(join(app, name), content);
  }
  if (indices !== undefined) writeFileSync(join(app, 'indices.json'), indices);
  return app;
}

function makeValidPins(name = 'base.tre') {
  const data = Buffer.alloc(64, 0x41);
  return JSON.stringify([{
    name,
    role: 'stock',
    priority: 0,
    bytes: data.length,
    head: data.length,
    sha256: sha256(data),
  }]);
}

function makeGame({ ready = false, folder = null, edition = 'historical' } = {}) {
  return {
    status: async () => ({ ready, folder, edition }),
    requireAssets: async () => ({ edition }),
    close: () => {},
  };
}

async function startGateway(t, options = {}, game = makeGame()) {
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  return { server, port, origin, get: path => fetch(origin + path) };
}

async function findFreePort() {
  const probe = createNetServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SWG_')) delete env[key];
  }
  return {
    ...env,
    CUDA_VISIBLE_DEVICES: '',
    HIP_VISIBLE_DEVICES: '',
    LIBGL_ALWAYS_SOFTWARE: '1',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
    ...overrides,
  };
}

async function waitForServerExit(child, timeoutMs = 4000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, timeoutMs);
    timer.unref();
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function spawnServer(t, { args = [], env = {}, timeoutMs = 6000 } = {}) {
  const port = await findFreePort();
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    env: cleanEnv({ SWG_WEB_PORT: String(port), ...env }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch {}
      await waitForServerExit(child);
    }
  });
  const origin = `http://127.0.0.1:${port}`;
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not listen within ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`)), timeoutMs);
    const onStdout = () => {
      if (stdout.includes('Press Ctrl+C to stop.')) {
        clearTimeout(timer);
        cleanup();
        resolve({ port, origin, child, stdout: () => stdout, stderr: () => stderr, get: p => fetch(origin + p) });
      }
    };
    const onExit = code => {
      clearTimeout(timer);
      cleanup();
      reject(new Error(`server exited early with code ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    };
    const cleanup = () => {
      child.stdout.off('data', onStdout);
      child.off('exit', onExit);
    };
    child.stdout.on('data', onStdout);
    child.once('exit', onExit);
  });
  return ready;
}

async function runServerExpectExit(args = [], env = {}, timeoutMs = 6000) {
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    env: cleanEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`server did not exit within ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
  return { exitCode, stdout, stderr };
}

test('createNativeApp accepts default, canvas, and draw present modes and rejects invalid values', async t => {
  const app = makeTempApp(t);
  const gameDir = makeTempDir(t, 'swg-startup-game-');
  const game = makeGame({ ready: true, folder: gameDir, edition: 'historical' });

  for (const [label, opt, expected] of [
    ['omitted default', undefined, 'draw'], // BH-01
    ['explicit canvas', 'canvas', 'canvas'],
    ['explicit draw', 'draw', 'draw'],
  ]) {
    const { get } = await startGateway(t, { native: { appDir: app, ...(opt !== undefined && { present: opt }) } }, game);
    const statusRes = await get('/native/status.json');
    assert.equal(statusRes.status, 200, label);
    assert.equal((await statusRes.json()).present, expected, label);
    const configRes = await get('/native/config.json');
    assert.equal(configRes.status, 200, label);
    assert.equal((await configRes.json()).present, expected, label);
  }

  for (const bad of ['webgl', 'Canvas', 'DRAW', '', null, 123, 'offscreen']) {
    assert.throws(
      () => createNativeApp({ appDir: app, game, present: bad }),
      /Invalid SWG_NATIVE_PRESENT \(canvas or draw\)\./,
      `present=${String(bad)}`,
    );
  }
});

test('createNativeApp handles missing appDir and enforces valid present entry file', async t => {
  const game = makeGame();
  assert.equal(createNativeApp(), null);
  assert.equal(createNativeApp({ appDir: '', game }), null);
  assert.equal(createNativeApp({ appDir: null, game }), null);

  const emptyApp = makeTempApp(t, { createEntry: false });
  assert.throws(
    () => createNativeApp({ appDir: emptyApp, game }),
    /SWG_NATIVE_APP has no SwgClient\.mjs\./,
  );
  assert.throws(
    () => createNativeApp({ appDir: emptyApp, game, entry: 'CustomClient.mjs' }),
    /SWG_NATIVE_APP has no CustomClient\.mjs\./,
  );

  // Entry must be a regular file, not a directory.
  const dirEntryApp = makeTempApp(t, { createEntry: false });
  mkdirSync(join(dirEntryApp, 'SwgClient.mjs'));
  assert.throws(
    () => createNativeApp({ appDir: dirEntryApp, game }),
    /SWG_NATIVE_APP has no SwgClient\.mjs\./,
  );

  // OWN-reserved names are excluded from the app allowlist and cannot be used as entry.
  const ownShadowApp = makeTempApp(t, { createEntry: false, extraFiles: { 'native-boot.mjs': '// shadow\n' } });
  assert.throws(
    () => createNativeApp({ appDir: ownShadowApp, game, entry: 'native-boot.mjs' }),
    /SWG_NATIVE_APP has no native-boot\.mjs\./,
  );

  // Disallowed file extension or unsafe entry names fail SAFE_ENTRY validation.
  const badExtApp = makeTempApp(t, { createEntry: false, extraFiles: { 'SwgClient.txt': '// text\n' } });
  for (const badEntry of ['SwgClient.txt', '../escape.mjs', 'sub/SwgClient.mjs', 'Swg..Client.mjs', '', 123]) {
    assert.throws(
      () => createNativeApp({ appDir: badExtApp, game, entry: badEntry }),
      /Invalid native entry module\./,
      `entry=${String(badEntry)}`,
    );
  }

  // Valid custom entry is reported and served.
  const customApp = makeTempApp(t, { entry: 'CustomClient.mjs', entryBody: 'export const custom = 1;\n' });
  const { get } = await startGateway(t, { native: { appDir: customApp, entry: 'CustomClient.mjs' } }, game);
  const status = await (await get('/native/status.json')).json();
  assert.equal(status.entry, 'CustomClient.mjs');
  const entryRes = await get('/native/CustomClient.mjs');
  assert.equal(entryRes.status, 200);
  assert.equal(await entryRes.text(), 'export const custom = 1;\n');
});

test('createNativeApp fails closed on invalid indices.json and keeps valid sidecar private', async t => {
  const game = makeGame();

  // Absent indices.json is allowed (archivesConfigured: false).
  const noPinsApp = makeTempApp(t);
  const noPins = await startGateway(t, { native: { appDir: noPinsApp } }, game);
  assert.equal((await (await noPins.get('/native/status.json')).json()).archivesConfigured, false);

  // Valid indices.json is accepted (archivesConfigured: true) and never served.
  const validPinsApp = makeTempApp(t, { indices: makeValidPins() });
  const valid = await startGateway(t, { native: { appDir: validPinsApp } }, game);
  assert.equal((await (await valid.get('/native/status.json')).json()).archivesConfigured, true);
  assert.equal((await valid.get('/native/indices.json')).status, 404);

  const invalidCases = [
    ['malformed JSON', '{broken'],
    ['empty file', ''],
    ['empty array', '[]'],
    ['object instead of array', '{}'],
    ['path traversal name', JSON.stringify([{ ...JSON.parse(makeValidPins())[0], name: '../escape.tre' }])],
    ['unknown role', JSON.stringify([{ ...JSON.parse(makeValidPins())[0], role: 'custom' }])],
    ['head greater than bytes', JSON.stringify([{ ...JSON.parse(makeValidPins())[0], head: 65 }])],
    ['short sha256', JSON.stringify([{ ...JSON.parse(makeValidPins())[0], sha256: 'deadbeef' }])],
    ['oversized file', ' '.repeat(524289)],
  ];
  for (const [label, content] of invalidCases) {
    const badApp = makeTempApp(t, { indices: content });
    assert.throws(
      () => createNativeApp({ appDir: badApp, game }),
      /SWG_NATIVE_APP indices\.json is invalid\./,
      label,
    );
  }

  // Symlinked indices.json must fail closed.
  const targetDir = makeTempDir(t, 'swg-startup-pins-target-');
  const realPins = join(targetDir, 'indices.json');
  writeFileSync(realPins, makeValidPins());
  const symlinkApp = makeTempApp(t);
  symlinkSync(realPins, join(symlinkApp, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: symlinkApp, game }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
    'symlinked indices.json',
  );

  // Directory named indices.json must fail closed.
  const dirPinsApp = makeTempApp(t);
  mkdirSync(join(dirPinsApp, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: dirPinsApp, game }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
    'directory indices.json',
  );
});

test('server.js CLI leaves /native off when neither --native-app nor SWG_NATIVE_APP is set', async t => {
  const srv = await spawnServer(t);
  assert.doesNotMatch(srv.stdout(), /Native client/);
  for (const path of ['/native/', '/native/status.json', '/native/config.json', '/native/udp-stats.json']) {
    const res = await srv.get(path);
    assert.equal(res.status, 404, path);
    assert.deepEqual(await res.json(), { error: 'missing' }, path);
  }
});

test('server.js CLI enables /native via SWG_NATIVE_APP and honors SWG_NATIVE_PRESENT', async t => {
  const app = makeTempApp(t, { entryBody: 'export const from = "env";\n' });
  const srvDefault = await spawnServer(t, { env: { SWG_NATIVE_APP: app } });
  assert.match(srvDefault.stdout(), new RegExp(`Native client\\s+http://127\\.0\\.0\\.1:${srvDefault.port}/native/`));
  // BH-01: the default is draw, the only mode the shipped PresentBridge attaches in.
  assert.equal((await (await srvDefault.get('/native/status.json')).json()).present, 'draw');

  const srvEmpty = await spawnServer(t, { env: { SWG_NATIVE_APP: app, SWG_NATIVE_PRESENT: '' } });
  assert.equal((await (await srvEmpty.get('/native/status.json')).json()).present, 'draw');

  const srvCanvas = await spawnServer(t, { env: { SWG_NATIVE_APP: app, SWG_NATIVE_PRESENT: 'canvas' } });
  assert.equal((await (await srvCanvas.get('/native/status.json')).json()).present, 'canvas');

  const srvDraw = await spawnServer(t, { env: { SWG_NATIVE_APP: app, SWG_NATIVE_PRESENT: 'draw' } });
  assert.equal((await (await srvDraw.get('/native/status.json')).json()).present, 'draw');
  assert.equal(await (await srvDraw.get('/native/SwgClient.mjs')).text(), 'export const from = "env";\n');
});

test('server.js CLI gives --native-app precedence over SWG_NATIVE_APP and leaves /native off when flag has no value', async t => {
  const envApp = makeTempApp(t, { entryBody: 'export const from = "env";\n' });
  const cliApp = makeTempApp(t, { entryBody: 'export const from = "cli";\n' });

  const srvCli = await spawnServer(t, {
    args: ['--native-app', cliApp],
    env: { SWG_NATIVE_APP: envApp },
  });
  assert.match(srvCli.stdout(), /Native client/);
  const res = await srvCli.get('/native/SwgClient.mjs');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'export const from = "cli";\n');

  // Trailing --native-app with no argument makes process.argv[flag + 1] === undefined.
  const srvDangling = await spawnServer(t, {
    args: ['--native-app'],
    env: { SWG_NATIVE_APP: envApp },
  });
  assert.doesNotMatch(srvDangling.stdout(), /Native client/);
  assert.equal((await srvDangling.get('/native/')).status, 404);
});

test('server.js CLI exits non-zero on invalid SWG_NATIVE_PRESENT, missing entry, invalid indices.json, or invalid SWG_WEB_PORT', async t => {
  const validApp = makeTempApp(t);
  const noEntryApp = makeTempApp(t, { createEntry: false });
  const badPinsApp = makeTempApp(t, { indices: '{not json' });
  const port = await findFreePort();

  const badPresent = await runServerExpectExit(['--native-app', validApp], {
    SWG_WEB_PORT: String(port),
    SWG_NATIVE_PRESENT: 'webgl',
  });
  assert.notEqual(badPresent.exitCode, 0);
  assert.match(badPresent.stderr, /Invalid SWG_NATIVE_PRESENT \(canvas or draw\)\./);

  const missingEntry = await runServerExpectExit(['--native-app', noEntryApp], {
    SWG_WEB_PORT: String(port),
  });
  assert.notEqual(missingEntry.exitCode, 0);
  assert.match(missingEntry.stderr, /SWG_NATIVE_APP has no SwgClient\.mjs\./);

  const badPins = await runServerExpectExit([], {
    SWG_WEB_PORT: String(port),
    SWG_NATIVE_APP: badPinsApp,
  });
  assert.notEqual(badPins.exitCode, 0);
  assert.match(badPins.stderr, /SWG_NATIVE_APP indices\.json is invalid\./);

  for (const badPort of ['0', '65536', 'not-a-port']) {
    const res = await runServerExpectExit([], { SWG_WEB_PORT: badPort });
    assert.notEqual(res.exitCode, 0, badPort);
    assert.match(res.stderr, /Invalid SWG_WEB_PORT\./, badPort);
  }
});
