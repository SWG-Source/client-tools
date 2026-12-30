import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { Agent, createServer, request as httpRequest } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { gateway } from '../server.js';

const SERVER_PATH = realpathSync(fileURLToPath(new URL('../server.js', import.meta.url)));
const SERVER_URL = pathToFileURL(SERVER_PATH).href;
const READY_LINE = 'Press Ctrl+C to stop.';
const START_TIMEOUT_MS = 8000;
const EXIT_TIMEOUT_MS = 3000;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'swg-w10-hardening-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeValidApp(root, name = 'app') {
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
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export const app = "w10";\n');
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  return appDir;
}

function makeWatchFile(root, name = 'watch.json') {
  const file = join(root, name);
  writeFileSync(file, JSON.stringify(['appearance/test_model.msh']));
  return file;
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SWG_')) delete env[key];
  }
  return { ...env, ...overrides };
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

function spawnScript(script, { args = [], env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, ...args], {
      env: cleanEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function startCli(t, scriptPath, args = [], extraEnv = {}) {
  return new Promise(async (resolve, reject) => {
    const port = await freePort();
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: cleanEnv({ SWG_WEB_PORT: String(port), ...extraEnv }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const proc = { child, stdout: '', stderr: '' };
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`CLI timed out. stdout=${proc.stdout} stderr=${proc.stderr}`));
    }, START_TIMEOUT_MS);
    timer.unref?.();
    const check = () => {
      if (!settled && proc.stdout.includes(READY_LINE)) {
        settled = true;
        clearTimeout(timer);
        resolve({ proc, port });
      }
    };
    child.stdout.on('data', d => { proc.stdout += d; check(); });
    child.stderr.on('data', d => { proc.stderr += d; });
    child.once('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`CLI exited early code=${code} signal=${signal} stdout=${proc.stdout} stderr=${proc.stderr}`));
    });
  });
}

function waitForExit(proc, timeoutMs = EXIT_TIMEOUT_MS) {
  if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
    return Promise.resolve({ code: proc.child.exitCode, signal: proc.child.signalCode, stdout: proc.stdout, stderr: proc.stderr });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Process did not exit within ${timeoutMs}ms. stdout=${proc.stdout} stderr=${proc.stderr}`));
    }, timeoutMs);
    timer.unref?.();
    proc.child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout: proc.stdout, stderr: proc.stderr });
    });
  });
}

async function assertPortRebindable(port, label) {
  const probe = createServer();
  try {
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
  } catch (error) {
    assert.fail(`${label}: port ${port} was not released (${error.code ?? error.message})`);
  } finally {
    if (probe.listening) {
      probe.close();
      await once(probe, 'close');
    }
  }
}

function rawHttp(port, path, { method = 'GET', headers = {}, agent } = {}) {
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
    req.end();
  });
}

function makeFakeRes() {
  const headers = new Map();
  const res = new EventEmitter();
  Object.assign(res, {
    destroyed: false,
    headersSent: false,
    writableEnded: false,
    statusCode: undefined,
    body: undefined,
    headers,
    setHeader(k, v) { headers.set(String(k).toLowerCase(), String(v)); },
    writeHead(code, extra = {}) {
      res.statusCode = code;
      res.headersSent = true;
      for (const [k, v] of Object.entries(extra)) headers.set(String(k).toLowerCase(), String(v));
    },
    end(chunk) {
      if (chunk !== undefined) res.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      res.writableEnded = true;
    },
    destroy() {
      res.destroyed = true;
      res.emit('close');
    },
  });
  return res;
}

function makeFakeReq({ url = '/api/target', method = 'GET', headers = {}, remoteAddress = '127.0.0.1', localAddress = '127.0.0.1', localPort, complete = true, aborted = false, chunks } = {}) {
  const req = new EventEmitter();
  Object.assign(req, {
    url,
    method,
    headers,
    rawHeaders: Object.entries(headers).flatMap(([k, v]) => [k, String(v)]),
    socket: { remoteAddress, localAddress, localPort },
    complete,
    aborted,
  });
  if (typeof chunks === 'function') {
    req[Symbol.asyncIterator] = chunks;
  } else {
    req[Symbol.asyncIterator] = async function* () {
      for (const c of chunks ?? []) yield c;
    };
  }
  return req;
}

test('W10 fix 1: server.close() calls relay?.close?.(), active?.world?.close?.(), closeIdleConnections(), and game.close?.(), staying backward compatible with undefined or { close }', async () => {
  const script = `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    import { once } from 'node:events';

    let relayMode = 'undefined';
    let relayCloseCount = 0;
    let capturedUdpStats = null;
    let worldCloseCount = 0;

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('/lib/udp-relay.js') || specifier === './lib/udp-relay.js') {
          return { url: 'mock:udp-relay', shortCircuit: true };
        }
        if (specifier.endsWith('/lib/native-app.js') || specifier === './lib/native-app.js') {
          return { url: 'mock:native-app', shortCircuit: true };
        }
        if (specifier.endsWith('/lib/world.js') || specifier === './lib/world.js') {
          return { url: 'mock:world', shortCircuit: true };
        }
        if (specifier.endsWith('/lib/exchange.js') || specifier === './lib/exchange.js') {
          return { url: 'mock:exchange', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'mock:udp-relay') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export function parseRelayAllowList() { return []; }
              export function relayPolicy() { return () => true; }
              export function attachUdpRelay() {
                return globalThis.__w10AttachRelay();
              }
            \`,
          };
        }
        if (url === 'mock:native-app') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export const DEFAULT_NATIVE_PRESENT = 'draw';
              export const NATIVE_REQUIRED_ARCHIVES = [];
              export function loadArchiveIdSecret() { return undefined; }
              export function hasDuplicateHost() { return false; }
              export function nativeHeaders(port) {
                return { 'Cross-Origin-Opener-Policy': 'same-origin', 'X-Test-Port': String(port) };
              }
              export async function readConfinedFile() { return Buffer.alloc(0); }
              export function createNativeApp(opts) {
                globalThis.__w10NativeOpts = opts;
                return async () => false;
              }
            \`,
          };
        }
        if (url === 'mock:world') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export class World {
                constructor(_ticket, _emit, onEnd) { this._onEnd = onEnd; this._closed = false; }
                start() {}
                close() {
                  if (this._closed) return;
                  this._closed = true;
                  globalThis.__w10WorldClose();
                  this._onEnd?.('closed');
                }
              }
            \`,
          };
        }
        if (url === 'mock:exchange') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export async function exchange() {
                return { token: Buffer.from('tok'), gamePort: 44453, character: { id: '1', galaxyId: 1 } };
              }
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    globalThis.__w10AttachRelay = () => {
      if (relayMode === 'undefined') return undefined;
      if (relayMode === 'closeOnly') return { close() { relayCloseCount += 1; } };
      return {
        stats() { return { activeSessions: 2 }; },
        close() { relayCloseCount += 1; },
      };
    };
    globalThis.__w10WorldClose = () => { worldCloseCount += 1; };

    const { gateway } = await import(${JSON.stringify(SERVER_URL)});

    // 1. attachUdpRelay() returns undefined
    {
      relayMode = 'undefined';
      let gameClosed = 0;
      let idleClosed = 0;
      const srv = gateway(
        { host: '', port: '' },
        { close() { gameClosed += 1; }, status: async () => ({}), requireAssets: async () => ({ edition: 'historical' }) },
        { native: { appDir: '/nonexistent' } },
      );
      capturedUdpStats = globalThis.__w10NativeOpts.udpStats;
      assert.equal(capturedUdpStats(), null);
      const origIdle = srv.closeIdleConnections.bind(srv);
      srv.closeIdleConnections = () => { idleClosed += 1; return origIdle(); };
      srv.listen(0, '127.0.0.1');
      await once(srv, 'listening');
      srv.close();
      await once(srv, 'close');
      assert.ok(idleClosed >= 1);
      assert.equal(gameClosed, 1);
    }

    // 2. attachUdpRelay() returns { close } without stats
    {
      relayMode = 'closeOnly';
      relayCloseCount = 0;
      let gameClosed = 0;
      let idleClosed = 0;
      const srv = gateway(
        { host: '', port: '' },
        { close() { gameClosed += 1; }, status: async () => ({}), requireAssets: async () => ({ edition: 'historical' }) },
        { native: { appDir: '/nonexistent' } },
      );
      assert.equal(globalThis.__w10NativeOpts.udpStats(), null);
      const origIdle = srv.closeIdleConnections.bind(srv);
      srv.closeIdleConnections = () => { idleClosed += 1; return origIdle(); };
      srv.listen(0, '127.0.0.1');
      await once(srv, 'listening');
      const p1 = once(srv, 'close');
      srv.close();
      srv.close(); // idempotent teardown
      await p1;
      assert.equal(relayCloseCount, 1);
      assert.ok(idleClosed >= 1);
      assert.ok(gameClosed >= 1); // Node 26 emits 'close' once per synchronous server.close() call
    }

    // 3. attachUdpRelay() returns { stats, close } with an open active.world
    {
      relayMode = 'both';
      relayCloseCount = 0;
      worldCloseCount = 0;
      let gameClosed = 0;
      let idleClosed = 0;
      const srv = gateway(
        { host: '127.0.0.1', port: 44453, gamePort: 44463 },
        { close() { gameClosed += 1; }, status: async () => ({}), requireAssets: async () => ({ edition: 'historical' }) },
        { native: { appDir: '/nonexistent' } },
      );
      assert.deepEqual(globalThis.__w10NativeOpts.udpStats(), { activeSessions: 2 });
      const origIdle = srv.closeIdleConnections.bind(srv);
      srv.closeIdleConnections = () => { idleClosed += 1; return origIdle(); };
      srv.listen(0, '127.0.0.1');
      await once(srv, 'listening');
      const port = srv.address().port;
      const { request } = await import('node:http');
      const entered = new Promise((resolve, reject) => {
        const req = request({
          host: '127.0.0.1',
          port,
          path: '/api/enter',
          method: 'POST',
          headers: {
            Host: '127.0.0.1:' + port,
            Origin: 'http://127.0.0.1:' + port,
            'Content-Type': 'application/json',
          },
        }, res => {
          assert.equal(res.statusCode, 200);
          res.resume();
          resolve(res);
        });
        req.on('error', reject);
        req.end(JSON.stringify({ id: '42', galaxyId: 1 }));
      });
      await entered;
      srv.close();
      await once(srv, 'close');
      assert.equal(relayCloseCount, 1);
      assert.equal(worldCloseCount, 1);
      assert.ok(idleClosed >= 1);
      assert.equal(gameClosed, 1);
    }

    console.log('OK');
  `;
  const result = await spawnScript(script);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /OK/);
});

test('W10 fix 2: SIGTERM/SIGINT graceful shutdown preserves signal exit without coverage, code 0 with coverage, and calls game.close() on listen error', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root);
  const watch = makeWatchFile(root);

  for (const sig of ['SIGTERM', 'SIGINT']) {
    const preview = await startCli(t, SERVER_PATH, []);
    const agent = new Agent({ keepAlive: true });
    t.after(() => agent.destroy());
    const res = await rawHttp(preview.port, '/api/target', { agent, headers: { Connection: 'keep-alive' } });
    assert.equal(res.status, 200);
    preview.proc.child.kill(sig);
    const exit = await waitForExit(preview.proc);
    assert.equal(exit.signal, sig, `preview ${sig}`);
    assert.equal(exit.code, null, `preview ${sig}`);
    agent.destroy();
    await assertPortRebindable(preview.port, `preview ${sig}`);

    const cov = await startCli(t, SERVER_PATH, ['--native-app', appDir, '--native-coverage', watch]);
    cov.proc.child.kill(sig);
    const covExit = await waitForExit(cov.proc);
    assert.equal(covExit.code, 0, `coverage ${sig}`);
    assert.equal(covExit.signal, null, `coverage ${sig}`);
    assert.match(covExit.stderr, /Coverage unavailable: no manifest/, `coverage ${sig}`);
    await assertPortRebindable(cov.port, `coverage ${sig}`);
  }

  // server.on('error') calls game.close?.() and sets exitCode = 1.
  const blocker = createServer();
  blocker.listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  t.after(() => blocker.close());
  const busyPort = blocker.address().port;

  const hookPath = join(root, 'game-close-hook.mjs');
  writeFileSync(hookPath, `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('/lib/game-files.js') || specifier === './lib/game-files.js') {
          return { url: 'mock:game-files', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'mock:game-files') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export class GameFiles {
                close() { console.log('GAME_CLOSED_ON_ERROR'); }
              }
              export function installationFolder() { return ''; }
              export async function listFolders() { return []; }
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });
  `);
  const conflict = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(hookPath).href, SERVER_PATH], {
      env: cleanEnv({ SWG_WEB_PORT: String(busyPort) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, new RegExp(`Cannot open the local web client on port ${busyPort} \\(EADDRINUSE\\)\\.`));
  assert.match(conflict.stdout, /GAME_CLOSED_ON_ERROR/);
});

test('W10 fix 3 & 4: localPort captured once from req.socket (surviving null server.address()) and AbortController only aborts on premature close while passing signal to nativeRoute', async () => {
  const script = `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    import { EventEmitter } from 'node:events';

    let lastSignal = null;
    let routeBehavior = 'throw';

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('/lib/native-app.js') || specifier === './lib/native-app.js') {
          return { url: 'mock:native-app', shortCircuit: true };
        }
        if (specifier.endsWith('/lib/udp-relay.js') || specifier === './lib/udp-relay.js') {
          return { url: 'mock:udp-relay', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'mock:udp-relay') {
          return { format: 'module', shortCircuit: true, source: 'export function parseRelayAllowList() { return []; } export function relayPolicy() { return () => true; } export function attachUdpRelay() { return undefined; }' };
        }
        if (url === 'mock:native-app') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export const DEFAULT_NATIVE_PRESENT = 'draw';
              export const NATIVE_REQUIRED_ARCHIVES = [];
              export function loadArchiveIdSecret() { return undefined; }
              export function hasDuplicateHost() { return false; }
              export function nativeHeaders(port) {
                return {
                  'Cross-Origin-Opener-Policy': 'same-origin',
                  'Cross-Origin-Embedder-Policy': 'require-corp',
                  'X-Native-Port': String(port),
                };
              }
              export async function readConfinedFile() { return Buffer.alloc(0); }
              export function createNativeApp() {
                return async (req, res, signal) => {
                  globalThis.__w10Signal = signal;
                  return globalThis.__w10Route(req, res, signal);
                };
              }
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    globalThis.__w10Route = async (req, res) => {
      if (routeBehavior === 'throw') throw new Error('boom');
      if (routeBehavior === 'ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        return true;
      }
      return false;
    };

    const { gateway } = await import(${JSON.stringify(SERVER_URL)});
    const srv = gateway({ host: '', port: '' }, { close() {} }, { native: { appDir: '/nonexistent' } });
    // Simulate server.address() returning null during server.close() race.
    srv.address = () => null;

    const makeRes = () => {
      const headers = new Map();
      const res = new EventEmitter();
      return Object.assign(res, {
        destroyed: false,
        headersSent: false,
        writableEnded: false,
        statusCode: undefined,
        body: undefined,
        headers,
        setHeader(k, v) { headers.set(String(k).toLowerCase(), String(v)); },
        writeHead(code, extra = {}) {
          res.statusCode = code;
          res.headersSent = true;
          for (const [k, v] of Object.entries(extra)) headers.set(String(k).toLowerCase(), String(v));
        },
        end(chunk) {
          if (chunk !== undefined) res.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
          res.writableEnded = true;
        },
        destroy() { res.destroyed = true; res.emit('close'); },
      });
    };
    const makeReq = (url, localPort) => Object.assign(new EventEmitter(), {
      url,
      method: 'GET',
      headers: { host: '127.0.0.1:' + localPort },
      rawHeaders: ['host', '127.0.0.1:' + localPort],
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort },
      complete: true,
    });

    // 1. Throwing /native/* handler while server.address() is null keeps nativeHeaders(localPort).
    routeBehavior = 'throw';
    const res1 = makeRes();
    srv.emit('request', makeReq('/native/boom', 45678), res1);
    await new Promise(r => setImmediate(r));
    assert.equal(res1.statusCode, 500);
    assert.deepEqual(JSON.parse(res1.body.toString('utf8')), { error: 'internal' });
    assert.equal(res1.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(res1.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.equal(res1.headers.get('x-native-port'), '45678');
    assert.ok(globalThis.__w10Signal instanceof AbortSignal);

    // 2. Normal response ending before close does NOT abort controller.signal.
    routeBehavior = 'ok';
    const res2 = makeRes();
    srv.emit('request', makeReq('/native/ok', 45678), res2);
    await new Promise(r => setImmediate(r));
    lastSignal = globalThis.__w10Signal;
    assert.equal(res2.writableEnded, true);
    res2.emit('close');
    assert.equal(lastSignal.aborted, false);

    // 3. Premature close (writableEnded === false) DOES abort controller.signal.
    routeBehavior = 'none';
    const res4 = makeRes();
    srv.emit('request', makeReq('/native/slow', 45678), res4);
    await new Promise(r => setImmediate(r));
    const sig4 = globalThis.__w10Signal;
    res4.writableEnded = false;
    res4.emit('close');
    assert.equal(sig4.aborted, true);

    console.log('OK');
  `;
  const result = await spawnScript(script);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /OK/);
});

test('W10 fix 5: readBody() client abort does not return 500 internal while oversized body still returns 400 invalid', async t => {
  const srv = gateway({ host: '', port: '' }, { close() {} });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => srv.close());
  const { port } = srv.address();
  const origin = `http://127.0.0.1:${port}`;

  // 1. Mid-body abort (req.aborted = true, res.destroyed = false) must NOT write 500 internal.
  const abortedReq = makeFakeReq({
    url: '/api/login',
    method: 'POST',
    headers: { host: `127.0.0.1:${port}`, origin, 'content-type': 'application/json', 'content-length': '64' },
    localPort: port,
    complete: false,
    aborted: false,
    async *chunks() {
      yield Buffer.from('{"user":');
      abortedReq.aborted = true;
      const err = new Error('aborted');
      err.code = 'ECONNRESET';
      throw err;
    },
  });
  const abortedRes = makeFakeRes();
  srv.emit('request', abortedReq, abortedRes);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(abortedRes.headersSent, false);
  assert.equal(abortedRes.statusCode, undefined);

  // 2. Oversized body without abort still returns 400 { error: 'invalid' } with Connection: close.
  const bigReq = makeFakeReq({
    url: '/api/login',
    method: 'POST',
    headers: { host: `127.0.0.1:${port}`, origin, 'content-type': 'application/json' },
    localPort: port,
    chunks: [Buffer.alloc(2049, 'a')],
  });
  const bigRes = makeFakeRes();
  srv.emit('request', bigReq, bigRes);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(bigRes.statusCode, 400);
  assert.equal(bigRes.headers.get('connection'), 'close');
  assert.deepEqual(JSON.parse(bigRes.body.toString('utf8')), { error: 'invalid' });

  // 3. Real TCP RST mid-body leaves server healthy.
  await new Promise((resolve, reject) => {
    const sock = tcpConnect(port, '127.0.0.1', () => {
      sock.write(
        `POST /api/login HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\n` +
        `Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{"partial":`
      );
      setTimeout(() => {
        sock.resetAndDestroy();
        resolve();
      }, 20);
    });
    sock.on('error', reject);
  });
  const health = await rawHttp(port, '/api/target');
  assert.equal(health.status, 200);
});

test('W10 fix 6: rejects non-127.0.0.1 localAddress while allowing undefined or 127.0.0.1', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root);
  const srv = gateway({ host: '', port: '' }, { close() {} }, { native: { appDir } });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => srv.close());
  const { port } = srv.address();

  // Reject non-loopback localAddress on /api/target.
  const resBadApi = makeFakeRes();
  srv.emit('request', makeFakeReq({
    url: '/api/target',
    headers: { host: `127.0.0.1:${port}` },
    localAddress: '10.0.0.1',
    localPort: port,
  }), resBadApi);
  await new Promise(r => setImmediate(r));
  assert.equal(resBadApi.statusCode, 403);
  assert.deepEqual(JSON.parse(resBadApi.body.toString('utf8')), { error: 'origin' });

  // Reject ::1 localAddress on /native/ with nativeHeaders intact.
  const resBadNative = makeFakeRes();
  srv.emit('request', makeFakeReq({
    url: '/native/',
    headers: { host: `127.0.0.1:${port}` },
    localAddress: '::1',
    localPort: port,
  }), resBadNative);
  await new Promise(r => setImmediate(r));
  assert.equal(resBadNative.statusCode, 403);
  assert.deepEqual(JSON.parse(resBadNative.body.toString('utf8')), { error: 'origin' });
  assert.equal(resBadNative.headers.get('cross-origin-opener-policy'), 'same-origin');

  // Allow undefined localAddress (synthetic request backward compat).
  const resUndef = makeFakeRes();
  srv.emit('request', makeFakeReq({
    url: '/api/target',
    headers: { host: `127.0.0.1:${port}` },
    localAddress: undefined,
    localPort: port,
  }), resUndef);
  await new Promise(r => setImmediate(r));
  assert.equal(resUndef.statusCode, 200);

  // Allow 127.0.0.1 localAddress.
  const resOk = makeFakeRes();
  srv.emit('request', makeFakeReq({
    url: '/api/target',
    headers: { host: `127.0.0.1:${port}` },
    localAddress: '127.0.0.1',
    localPort: port,
  }), resOk);
  await new Promise(r => setImmediate(r));
  assert.equal(resOk.statusCode, 200);
});

test('W10 fix 7: symlinked CLI entrypoint starts cleanly, duplicate --native-app is rejected, and trailing --native-app leaves /native off', async t => {
  const root = makeTempDir(t);
  const app1 = makeValidApp(root, 'app1');
  const app2 = makeValidApp(root, 'app2');

  // 1. Symlinked entrypoint starts and shuts down cleanly.
  const linkPath = join(root, 'server-link.js');
  symlinkSync(SERVER_PATH, linkPath);
  const viaLink = await startCli(t, linkPath, []);
  assert.equal((await rawHttp(viaLink.port, '/api/target')).status, 200);
  viaLink.proc.child.kill('SIGTERM');
  const exit = await waitForExit(viaLink.proc);
  assert.equal(exit.signal, 'SIGTERM');
  assert.equal(exit.code, null);

  // 2. Duplicate --native-app rejected (both with values and dangling second flag).
  for (const args of [['--native-app', app1, '--native-app', app2], ['--native-app', app1, '--native-app']]) {
    const port = await freePort();
    const res = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SERVER_PATH, ...args], {
        env: cleanEnv({ SWG_WEB_PORT: String(port) }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', d => { stderr += d; });
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal, stderr }));
    });
    assert.notEqual(res.code, 0, args.join(' '));
    assert.match(res.stderr, /Duplicate --native-app flag\./, args.join(' '));
  }

  // 3. Single trailing --native-app leaves /native off even when SWG_NATIVE_APP is set.
  const dangling = await startCli(t, SERVER_PATH, ['--native-app'], { SWG_NATIVE_APP: app1 });
  assert.doesNotMatch(dangling.proc.stdout, /Native client/);
  assert.equal((await rawHttp(dangling.port, '/native/')).status, 404);
  dangling.proc.child.kill('SIGTERM');
  await waitForExit(dangling.proc);
});

test('d1762ff5 hardening: isRootDocumentNavigation rejects dup Referer and /native? /native# Referers', async t => {
  const root = makeTempDir(t);
  const appDir = makeValidApp(root);
  const gameDir = join(root, 'game');
  mkdirSync(gameDir, { recursive: true });
  writeFileSync(join(gameDir, 'client.cfg'), '\n');

  const srv = gateway(
    { host: '127.0.0.1', port: 41002 },
    { status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }), close() {} },
    { native: { appDir } },
  );
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const { port } = srv.address();
  const origin = `http://127.0.0.1:${port}`;
  const hasToken = html => /<meta name="swg-select-token" content="[0-9a-f]{48}">/.test(html);

  const okRoot = await rawHttp(port, '/', {
    headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin', Referer: `${origin}/` },
  });
  assert.equal(okRoot.status, 200);
  assert.equal(hasToken(okRoot.body.toString('utf8')), true);

  for (const ref of [`${origin}/native?perf=1`, `${origin}/native#boot`]) {
    const r = await rawHttp(port, '/', {
      headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin', Referer: ref },
    });
    assert.equal(r.status, 200);
    assert.equal(hasToken(r.body.toString('utf8')), false, `expected no token for Referer ${ref}`);
  }

  const dupRefBody = await new Promise((resolve, reject) => {
    const sock = tcpConnect(port, '127.0.0.1', () => {
      sock.write(
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n` +
        `Sec-Fetch-Dest: document\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Site: same-origin\r\n` +
        `Referer: ${origin}/\r\nReferer: ${origin}/native/\r\n\r\n`,
      );
    });
    const chunks = [];
    sock.on('data', d => chunks.push(d));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    sock.on('error', reject);
  });
  assert.equal(hasToken(dupRefBody), false);
});
