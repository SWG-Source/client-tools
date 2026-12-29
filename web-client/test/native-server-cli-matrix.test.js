import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { bareGateway } from './bare-gateway.mjs';

const SERVER_PATH = bareGateway();
const DEFAULT_WEB_PORT = 8787;
const READY_LINE = 'Press Ctrl+C to stop.';
const START_TIMEOUT_MS = 8000;
const EXIT_TIMEOUT_MS = 3000;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SWG_')) delete env[key];
  }
  return { ...env, ...overrides };
}

function makeTempDir(t, prefix = 'swg-cli-matrix-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeValidApp(root, name, marker) {
  const appDir = join(root, name);
  mkdirSync(appDir, { recursive: true });
  const toc = Buffer.alloc(64, 0x54);
  toc.write('TOCS', 0);
  const pins = [{
    name: 'sku0_client.toc',
    role: 'stock',
    priority: null,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  }];
  writeFileSync(join(appDir, 'SwgClient.mjs'), `export const app = ${JSON.stringify(marker)};\n`);
  writeFileSync(join(appDir, `${marker}.js`), `export const marker = ${JSON.stringify(marker)};\n`);
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  return appDir;
}

function makeWatchFile(root, name, targets = ['appearance/test_model.msh']) {
  const file = join(root, name);
  writeFileSync(file, JSON.stringify(targets));
  return file;
}

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

async function assertPortRebindable(port, label) {
  const probe = createServer();
  try {
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    assert.equal(probe.address().address, '127.0.0.1', `${label}: rebind address`);
    assert.equal(probe.address().port, port, `${label}: rebind port`);
  } catch (error) {
    assert.fail(`${label}: port ${port} was not released (${error.code ?? error.message})`);
  } finally {
    if (probe.listening) {
      probe.close();
      await once(probe, 'close');
    }
  }
}

function rawHttp(port, path, { method = 'GET', headers = {}, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      agent,
      headers: { Host: `127.0.0.1:${port}`, ...headers },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function spawnServer(t, args = [], envOverrides = {}) {
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    env: cleanEnv(envOverrides),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  });

  return {
    child,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
  };
}

async function waitForReady(proc, label) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}: timed out waiting for ready banner. stdout=${proc.stdout} stderr=${proc.stderr}`));
    }, START_TIMEOUT_MS);
    const onData = () => {
      if (proc.stdout.includes(READY_LINE)) {
        cleanup();
        resolve();
      }
    };
    const onError = err => {
      cleanup();
      reject(err);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`${label}: exited early (code=${code}, signal=${signal}). stdout=${proc.stdout} stderr=${proc.stderr}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      proc.child.stdout.off('data', onData);
      proc.child.off('error', onError);
      proc.child.off('exit', onExit);
    };
    proc.child.stdout.on('data', onData);
    proc.child.once('error', onError);
    proc.child.once('exit', onExit);
    onData();
  });
}

async function waitForExit(proc, label, timeoutMs = EXIT_TIMEOUT_MS) {
  if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
    return { code: proc.child.exitCode, signal: proc.child.signalCode, stdout: proc.stdout, stderr: proc.stderr };
  }
  const [code, signal] = await new Promise((resolve, reject) => {
    const onExit = (c, s) => {
      clearTimeout(timer);
      resolve([c, s]);
    };
    const timer = setTimeout(() => {
      proc.child.off('exit', onExit);
      reject(new Error(`${label}: did not exit within ${timeoutMs}ms. stdout=${proc.stdout} stderr=${proc.stderr}`));
    }, timeoutMs);
    proc.child.once('exit', onExit);
  });
  return { code, signal, stdout: proc.stdout, stderr: proc.stderr };
}

async function startCli(t, args = [], envOverrides = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await freePort();
    const proc = spawnServer(t, args, { SWG_WEB_PORT: String(port), ...envOverrides });
    try {
      await waitForReady(proc, `CLI ${args.join(' ')}`);
      return { port, origin: `http://127.0.0.1:${port}`, proc };
    } catch (err) {
      if (attempt < 2 && proc.stderr.includes('EADDRINUSE')) continue;
      throw err;
    }
  }
}

async function runFailingCli(t, args = [], envOverrides = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await freePort();
    const proc = spawnServer(t, args, { SWG_WEB_PORT: String(port), ...envOverrides });
    const res = await waitForExit(proc, `failing CLI ${args.join(' ')}`, START_TIMEOUT_MS);
    if (attempt < 2 && res.stderr.includes('EADDRINUSE')) continue;
    return res;
  }
}

test('--help, -h, and unknown flags currently have no help mode and boot cleanly on loopback', async t => {
  // server.js currently ignores unrecognized CLI flags (no --help usage handler).
  for (const flag of ['--help', '-h', '--unknown-cli-flag']) {
    const cli = await startCli(t, [flag]);
    assert.match(cli.proc.stdout, new RegExp(`SWG Web Client\\s+http://127\\.0\\.0\\.1:${cli.port}/`), flag);
    assert.match(cli.proc.stdout, /Press Ctrl\+C to stop\./, flag);
    assert.doesNotMatch(cli.proc.stdout, /Usage:/i, `${flag} should not emit an undocumented usage block`);
    assert.doesNotMatch(cli.proc.stdout, /Native client/, flag);

    const target = await rawHttp(cli.port, '/api/target');
    assert.equal(target.status, 200, flag);
    const body = JSON.parse(target.body.toString('utf8'));
    assert.equal(typeof body.host, 'string', flag);

    cli.proc.child.kill('SIGTERM');
    const exit = await waitForExit(cli.proc, flag);
    assert.equal(exit.signal, 'SIGTERM', flag);
    await assertPortRebindable(cli.port, flag);
  }
});

test('--native-app standalone CLI boots /native/ routes, /udp relay, and validates SWG_NATIVE_PRESENT', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root, 'app-main', 'marker_main');

  const cli = await startCli(t, ['--native-app', appDir], { SWG_NATIVE_PRESENT: 'draw' });
  assert.match(cli.proc.stdout, new RegExp(`Native client\\s+http://127\\.0\\.0\\.1:${cli.port}/native/`));

  assert.equal((await rawHttp(cli.port, '/native/')).status, 200);
  assert.equal((await rawHttp(cli.port, '/native/config.json')).status, 200);
  assert.equal((await rawHttp(cli.port, '/native/udp-stats.json')).status, 200);
  const statusRes = await rawHttp(cli.port, '/native/status.json');
  assert.equal(statusRes.status, 200);
  const statusBody = JSON.parse(statusRes.body.toString('utf8'));
  assert.equal(statusBody.present, 'draw');

  const upgradeStatus = await new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: cli.port,
      path: '/udp',
      headers: {
        Host: `127.0.0.1:${cli.port}`,
        Origin: cli.origin,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.end(Buffer.from([0x88, 0x80, 0, 0, 0, 0]));
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(upgradeStatus, 101);

  const badPresent = await runFailingCli(t, ['--native-app', appDir], { SWG_NATIVE_PRESENT: 'webgl99' });
  assert.notEqual(badPresent.code, 0);
  assert.match(badPresent.stderr, /Invalid SWG_NATIVE_PRESENT \(canvas or draw\)\./);
});

test('SWG_NATIVE_APP vs --native-app precedence matches server.js indexOf rules', async t => {
  const root = makeTempDir(t);
  const appEnv = makeValidApp(root, 'app-env', 'env_only_marker');
  const appCli = makeValidApp(root, 'app-cli', 'cli_wins_marker');

  // Env only enables /native/ using SWG_NATIVE_APP.
  const envOnly = await startCli(t, [], { SWG_NATIVE_APP: appEnv });
  assert.match(envOnly.proc.stdout, /Native client/);
  assert.equal((await rawHttp(envOnly.port, '/native/env_only_marker.js')).status, 200);
  assert.equal((await rawHttp(envOnly.port, '/native/cli_wins_marker.js')).status, 404);

  // Explicit --native-app overrides SWG_NATIVE_APP.
  const cliWins = await startCli(t, ['--native-app', appCli], { SWG_NATIVE_APP: appEnv });
  assert.match(cliWins.proc.stdout, /Native client/);
  assert.equal((await rawHttp(cliWins.port, '/native/cli_wins_marker.js')).status, 200);
  assert.equal((await rawHttp(cliWins.port, '/native/env_only_marker.js')).status, 404);

  // Duplicate --native-app fails fast (W10-SERVER-FIX).
  const dupRun = await new Promise(resolve => {
    import('node:child_process').then(({ spawn }) => {
      const child = spawn(process.execPath, ['server.js', '--native-app', appCli, '--native-app', appEnv], {
        cwd: process.cwd(),
        env: { ...process.env, SWG_NATIVE_APP: appEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => stdout += d);
      child.stderr.on('data', d => stderr += d);
      child.on('exit', code => resolve({ code, stdout, stderr }));
    });
  });
  assert.notEqual(dupRun.code, 0);
  assert.match(dupRun.stderr, /Duplicate --native-app flag\./);

  // Trailing --native-app with missing value yields undefined and overrides SWG_NATIVE_APP off.
  const trailing = await startCli(t, ['--native-app'], { SWG_NATIVE_APP: appEnv });
  assert.doesNotMatch(trailing.proc.stdout, /Native client/);
  assert.equal((await rawHttp(trailing.port, '/native/')).status, 404);

  // Empty --native-app "" is falsy and overrides SWG_NATIVE_APP off.
  const emptyVal = await startCli(t, ['--native-app', ''], { SWG_NATIVE_APP: appEnv });
  assert.doesNotMatch(emptyVal.proc.stdout, /Native client/);
  assert.equal((await rawHttp(emptyVal.port, '/native/')).status, 404);
});

test('invalid SWG_WEB_PORT, --native-app, and --native-coverage arguments fail fast', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root, 'app-valid', 'valid_marker');
  const noEntryDir = join(root, 'app-no-entry');
  mkdirSync(noEntryDir);
  writeFileSync(join(noEntryDir, 'indices.json'), '[]');
  const badPinsDir = join(root, 'app-bad-pins');
  mkdirSync(badPinsDir);
  writeFileSync(join(badPinsDir, 'SwgClient.mjs'), 'export default 1;\n');
  writeFileSync(join(badPinsDir, 'indices.json'), '{not-json');
  const watch = makeWatchFile(root, 'watch.json');
  const badWatchJson = join(root, 'bad-watch.json');
  writeFileSync(badWatchJson, '{not-json');
  const emptyWatch = makeWatchFile(root, 'empty-watch.json', []);

  for (const badPort of ['-1', '65536', '99999', '8787.5', 'abc', 'NaN', 'Infinity', '1e5', '80abc']) {
    const res = await runFailingCli(t, [], { SWG_WEB_PORT: badPort });
    assert.notEqual(res.code, 0, `SWG_WEB_PORT=${badPort}`);
    assert.match(res.stderr, /Invalid SWG_WEB_PORT\./, `SWG_WEB_PORT=${badPort}`);
  }

  const missingDir = await runFailingCli(t, ['--native-app', join(root, 'does-not-exist')]);
  assert.notEqual(missingDir.code, 0);
  assert.match(missingDir.stderr, /ENOENT/);

  const missingEntry = await runFailingCli(t, ['--native-app', noEntryDir]);
  assert.notEqual(missingEntry.code, 0);
  assert.match(missingEntry.stderr, /SWG_NATIVE_APP has no SwgClient\.mjs\./);

  const badPins = await runFailingCli(t, ['--native-app', badPinsDir]);
  assert.notEqual(badPins.code, 0);
  assert.match(badPins.stderr, /SWG_NATIVE_APP indices\.json is invalid\./);

  const covNoApp = await runFailingCli(t, ['--native-coverage', watch]);
  assert.notEqual(covNoApp.code, 0);
  assert.match(covNoApp.stderr, /--native-coverage requires a native app and one watch list\./);

  const covDup = await runFailingCli(t, ['--native-app', appDir, '--native-coverage', watch, '--native-coverage', watch]);
  assert.notEqual(covDup.code, 0);
  assert.match(covDup.stderr, /--native-coverage requires a native app and one watch list\./);

  for (const badCovArgs of [
    ['--native-app', appDir, '--native-coverage'],
    ['--native-app', appDir, '--native-coverage', join(root, 'missing-watch.json')],
    ['--native-app', appDir, '--native-coverage', badWatchJson],
  ]) {
    const res = await runFailingCli(t, badCovArgs);
    assert.notEqual(res.code, 0, badCovArgs.join(' '));
    assert.match(res.stderr, /--native-coverage requires a local JSON watch list/, badCovArgs.join(' '));
  }

  const covEmpty = await runFailingCli(t, ['--native-app', appDir, '--native-coverage', emptyWatch]);
  assert.notEqual(covEmpty.code, 0);
  assert.match(covEmpty.stderr, /Expected 1–512 distinct lower-case virtual asset keys\./);
});

test('port 0 handling, loopback-only bind, and EADDRINUSE exit code 1', async t => {
  // gateway() itself supports ephemeral port 0 strictly on 127.0.0.1.
  const game = { status: async () => ({ ready: false }), requireAssets: async () => ({ edition: 'historical' }) };
  const server = gateway({ host: '', port: '' }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.equal(addr.address, '127.0.0.1');
  assert.equal(addr.family, 'IPv4');
  assert.ok(addr.port > 0 && addr.port <= 65535);
  server.close();
  await once(server, 'close');
  await assertPortRebindable(addr.port, 'gateway ephemeral port 0');

  // CLI SWG_WEB_PORT=0 passes truthy string '0' to Number(), so validPort(0) rejects it.
  const zeroRes = await runFailingCli(t, [], { SWG_WEB_PORT: '0' });
  assert.notEqual(zeroRes.code, 0);
  assert.match(zeroRes.stderr, /Invalid SWG_WEB_PORT\./);

  // Empty SWG_WEB_PORT="" is falsy and falls back to manifest.config.webPort (8787).
  const emptyPortProc = spawnServer(t, [], { SWG_WEB_PORT: '' });
  const emptyPortOutcome = await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      emptyPortProc.child.stdout.off('data', check);
      emptyPortProc.child.off('error', onError);
      emptyPortProc.child.off('close', onClose);
    };
    const finish = val => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`SWG_WEB_PORT="" timed out. stdout=${emptyPortProc.stdout} stderr=${emptyPortProc.stderr}`));
    }, START_TIMEOUT_MS);
    timer.unref?.();
    const check = () => {
      if (emptyPortProc.stdout.includes(READY_LINE)) finish('started');
    };
    const onError = err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = (code, signal) => finish({ code, signal });
    emptyPortProc.child.stdout.on('data', check);
    emptyPortProc.child.once('error', onError);
    emptyPortProc.child.once('close', onClose);
    check();
  });
  if (emptyPortOutcome === 'started') {
    try {
      assert.match(emptyPortProc.stdout, new RegExp(`SWG Web Client\\s+http://127\\.0\\.0\\.1:${DEFAULT_WEB_PORT}/`));
      assert.equal((await rawHttp(DEFAULT_WEB_PORT, '/api/target')).status, 200);
    } finally {
      if (emptyPortProc.child.exitCode === null && emptyPortProc.child.signalCode === null) {
        emptyPortProc.child.kill('SIGTERM');
      }
    }
    const exit = await waitForExit(emptyPortProc, 'SWG_WEB_PORT=""');
    assert.equal(exit.signal, 'SIGTERM');
  } else {
    assert.equal(emptyPortOutcome.code, 1);
    assert.match(emptyPortProc.stderr, new RegExp(`Cannot open the local web client on port ${DEFAULT_WEB_PORT} \\(EADDRINUSE\\)\\.`));
  }

  // CLI enforces exact 127.0.0.1:<port> Host header and fails with exit code 1 on EADDRINUSE.
  const cli = await startCli(t, []);
  for (const host of [`localhost:${cli.port}`, `0.0.0.0:${cli.port}`]) {
    const badHost = await rawHttp(cli.port, '/api/target', { headers: { Host: host } });
    assert.equal(badHost.status, 403, `Host: ${host}`);
    assert.deepEqual(JSON.parse(badHost.body.toString('utf8')), { error: 'origin' }, `Host: ${host}`);
  }
  assert.equal((await rawHttp(cli.port, '/api/target')).status, 200);

  const conflict = spawnServer(t, [], { SWG_WEB_PORT: String(cli.port) });
  const conflictExit = await waitForExit(conflict, 'EADDRINUSE', START_TIMEOUT_MS);
  assert.equal(conflictExit.code, 1);
  assert.match(conflictExit.stderr, new RegExp(`Cannot open the local web client on port ${cli.port} \\(EADDRINUSE\\)\\.`));
});

test('SIGTERM and SIGINT shut down cleanly with active HTTP and /udp sockets and release ports', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root, 'app-shutdown', 'shutdown_marker');
  const watch = makeWatchFile(root, 'watch.json');

  for (const sig of ['SIGTERM', 'SIGINT']) {
    // 1. Plain start with active keep-alive HTTP request completed over persistent socket.
    const preview = await startCli(t, []);
    const httpAgent = new Agent({ keepAlive: true });
    t.after(() => httpAgent.destroy());
    const res = await rawHttp(preview.port, '/api/target', { agent: httpAgent, headers: { Connection: 'keep-alive' } });
    assert.equal(res.status, 200, `preview ${sig}`);
    preview.proc.child.kill(sig);
    const previewExit = await waitForExit(preview.proc, `preview ${sig}`);
    assert.equal(previewExit.signal, sig, `preview ${sig}`);
    assert.equal(previewExit.code, null, `preview ${sig}`);
    httpAgent.destroy();
    await assertPortRebindable(preview.port, `preview ${sig}`);

    // 2. --native-app with active /udp WebSocket relay and bound echo socket.
    const native = await startCli(t, ['--native-app', appDir]);
    const echo = createSocket('udp4');
    await new Promise(r => echo.bind(0, '127.0.0.1', r));
    t.after(() => { try { echo.close(); } catch {} });
    echo.on('message', (msg, rinfo) => echo.send(Buffer.concat([Buffer.from('echo:'), msg]), rinfo.port, rinfo.address));

    const ws = new WebSocket(`ws://127.0.0.1:${native.port}/udp`, { headers: { origin: native.origin } });
    ws.binaryType = 'arraybuffer';
    t.after(() => { try { ws.close(); } catch {} });
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const closed = new Promise(resolve => { ws.onclose = resolve; });
    const reply = new Promise(resolve => { ws.onmessage = e => resolve(Buffer.from(e.data)); });
    const head = Buffer.from([127, 0, 0, 1, 0, 0]);
    head.writeUInt16BE(echo.address().port, 4);
    ws.send(Buffer.concat([head, Buffer.from(sig)]));
    assert.equal((await reply).subarray(6).toString('utf8'), `echo:${sig}`);

    native.proc.child.kill(sig);
    const nativeExit = await waitForExit(native.proc, `native ${sig}`);
    let closeTimer;
    try {
      await Promise.race([
        closed,
        new Promise(r => {
          closeTimer = setTimeout(r, 1000);
          closeTimer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(closeTimer);
    }
    assert.equal(nativeExit.signal, sig, `native ${sig}`);
    assert.equal(nativeExit.code, null, `native ${sig}`);
    echo.close();
    await assertPortRebindable(native.port, `native ${sig}`);

    // 3. --native-coverage installs SIGINT/SIGTERM handlers that report and exit 0.
    const cov = await startCli(t, ['--native-app', appDir, '--native-coverage', watch]);
    cov.proc.child.kill(sig);
    const covExit = await waitForExit(cov.proc, `coverage ${sig}`);
    assert.equal(covExit.code, 0, `coverage ${sig}`);
    assert.equal(covExit.signal, null, `coverage ${sig}`);
    assert.match(covExit.stderr, /Coverage unavailable: no manifest/, `coverage ${sig}`);
    await assertPortRebindable(cov.port, `coverage ${sig}`);
  }
});
