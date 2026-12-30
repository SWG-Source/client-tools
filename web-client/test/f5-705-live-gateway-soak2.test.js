// F5-705: Deep post-Batches-AL-AT live loopback gateway + UDP relay +
// archive Range + edition-switch soak test.
//
// Deterministic (Mulberry32 PRNG), port 0 only, strict t.after cleanup,
// zero leaked sockets/timers/FDs, obeys f5-542 hygiene invariants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import {
  cpSync, mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { bareGateway } from './bare-gateway.mjs';
import { MAX_RANGE } from '../lib/native-app.js';

const SERVER_CLI = bareGateway();
const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const ARCHIVE_HDR = { 'X-SWG-Archive': 'range-v1' };
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_DATAGRAM = 65507;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function makeWsKey(seedByte) {
  const raw = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) raw[i] = (seedByte * 31 + i * 17 + 7) & 0xff;
  return raw.toString('base64');
}

function wsAccept(key) {
  return createHash('sha1').update(key + WS_GUID).digest('base64');
}

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => {
    head[i] = Number(n);
  });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, { opcode = 2, fin = true, masked = true, rsv = 0, force64Len, maskByte = 0x37 } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = force64Len ?? data.length;
  const first = (fin ? 0x80 : 0) | ((rsv & 7) << 4) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;
  let head;
  if (force64Len !== undefined) {
    head = Buffer.alloc(10);
    head[0] = first;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  } else if (len < 126) {
    head = Buffer.from([first, maskBit | len]);
  } else if (len < 65536) {
    head = Buffer.from([first, maskBit | 126, len >> 8, len & 0xff]);
  } else {
    head = Buffer.alloc(10);
    head[0] = first;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([head, data]);
  const m = Buffer.from([maskByte & 0xff, (maskByte + 0x55) & 0xff, (maskByte + 0xa3) & 0xff, 0x19]);
  const body = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) body[i] = data[i] ^ m[i & 3];
  return Buffer.concat([head, m, body]);
}

function decodeServerFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const fin = (buf[off] & 0x80) !== 0;
    const opcode = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f;
    let h = 2;
    if (len === 126) {
      if (off + 4 > buf.length) break;
      len = buf.readUInt16BE(off + 2);
      h = 4;
    } else if (len === 127) {
      if (off + 10 > buf.length) break;
      len = Number(buf.readBigUInt64BE(off + 2));
      h = 10;
    }
    if (off + h + len > buf.length) break;
    frames.push({ fin, opcode, data: buf.subarray(off + h, off + h + len) });
    off += h + len;
  }
  return { frames, rest: buf.subarray(off) };
}

function countResources() {
  const counts = new Map();
  for (const name of process.getActiveResourcesInfo()) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function resourceDelta(before, after) {
  const delta = {};
  for (const [name, count] of after) {
    const diff = count - (before.get(name) ?? 0);
    if (diff > 0) delta[name] = diff;
  }
  return delta;
}

function fdCount() {
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

async function waitUntil(fn, { timeoutMs = 2500, stepMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

function makeTempDir(t, prefix = 'f5-705-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeArchiveFixture(t, { withLoose = true, tocBytes = MAX_RANGE + 8192, wasmBytes = 384 * 1024 } = {}) {
  const root = makeTempDir(t, 'f5-705-gw-');
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  if (withLoose) mkdirSync(join(game, 'misc'), { recursive: true });

  const rng = mulberry32(0xf5705001);

  // Stock TOC with valid header + indexHash region at offset 64, length 192 (128+64).
  const sku0 = Buffer.allocUnsafe(tocBytes);
  sku0.fill(0);
  sku0.write('TOCS', 0);
  sku0.writeUInt32LE(64, 12);
  sku0.writeUInt32LE(128, 20);
  sku0.writeUInt32LE(64, 28);
  for (let i = 64; i < sku0.length; i++) sku0[i] = Math.floor(rng() * 256);

  const extraStock = Buffer.allocUnsafe(4096);
  extraStock.write('TREE', 0);
  for (let i = 4; i < extraStock.length; i++) extraStock[i] = (i * 19 + 3) & 0xff;

  const sourceTre = Buffer.allocUnsafe(2048);
  sourceTre.write('SRCE', 0);
  for (let i = 4; i < sourceTre.length; i++) sourceTre[i] = (i * 29 + 11) & 0xff;

  const pins = [
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: sku0.length,
      head: 4096,
      sha256: sha256(sku0.subarray(0, 4096)),
      indexHash: sha256(sku0.subarray(64, 64 + 192)),
    },
    {
      name: 'patch_00.tre',
      role: 'stock',
      priority: 5,
      bytes: extraStock.length,
      head: extraStock.length,
      sha256: sha256(extraStock),
    },
    {
      name: 'swgsource_3.0.tre',
      role: 'source',
      priority: 10,
      bytes: sourceTre.length,
      head: sourceTre.length,
      sha256: sha256(sourceTre),
    },
  ];

  // A Historical launch should omit even the supported 24-byte root file.
  if (withLoose) writeFileSync(join(game, 'defaultLights.iff'), Buffer.alloc(24, 0x5a));

  // Include raw UTF-8 invisible bytes and trailing invisibles (Batches AL-AT regression check).
  const clientCfg = Buffer.from(
    '\xef\xbb\xbf[SharedFile]\xe2\x80\x8b\r\n' +
    '\xc2\xa0searchTree_00_5=patch_00.tre\xe2\x81\xa0\n' +
    '//\xe2\x80\x8b[ClientGame]\n' +
    'searchTree_00_99=patch_99.tre\n' +
    '[ClientGame]\xc2\x85\n' +
    'maxZoom=16\xe2\x80\x8d\n' +
    'soakMarker=f5705\n' +
    'use\xe2\x80\x8bCustom=1\n',
    'latin1',
  );
  const customCfg = Buffer.from('[ClientGraphics]\nscreenWidth=1280\nscreenHeight=720\n', 'latin1');
  const externalCfg = Buffer.from('[ThirdParty]\nenabled=1\n', 'latin1');

  const wasm = Buffer.allocUnsafe(wasmBytes);
  Buffer.from('\0asm\x01\0\0\0').copy(wasm, 0);
  for (let i = 8; i < wasm.length; i++) wasm[i] = (i * 53 + (i >> 9)) & 0xff;
  const clientMjs = Buffer.from('export const soak705 = true;\n');

  writeFileSync(join(app, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(app, 'SwgClient.wasm'), wasm);
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));

  writeFileSync(join(game, 'sku0_client.toc'), sku0);
  writeFileSync(join(game, 'patch_00.tre'), extraStock);
  writeFileSync(join(game, 'swgsource_3.0.tre'), sourceTre);
  writeFileSync(join(game, 'client.cfg'), clientCfg);
  writeFileSync(join(game, 'custom.cfg'), customCfg);
  writeFileSync(join(game, 'unlisted.cfg'), externalCfg);

  return {
    root,
    app,
    game,
    sku0,
    extraStock,
    sourceTre,
    clientCfg,
    customCfg,
    externalCfg,
    wasm,
    clientMjs,
  };
}

function makeGameController(initialFolder) {
  let folder = initialFolder;
  let switches = 0;
  const visualBytes = Buffer.from('visual-soak-payload-705');
  return {
    get switches() {
      return switches;
    },
    setFolder(next) {
      folder = next;
      switches++;
    },
    game: {
      status: async () => ({ ready: true, folder }),
      recheck: async () => ({ ready: true, folder }),
      choose: async () => ({ ready: true, folder }),
      requireAssets: async () => ({}),
      assets: {
        resource: async (key) =>
          key === 'soak-ok' ? { type: 'application/octet-stream', bytes: visualBytes } : null,
      },
      close() {},
    },
  };
}

async function startGateway(t, opts = {}) {
  const {
    defaults = DEFAULT_TARGET,
    game,
    native,
  } = opts;
  const server = gateway(defaults, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    if (server.listening) {
      server.close();
      await once(server, 'close');
    }
  });
  const port = server.address().port;
  return {
    server,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
  };
}

async function startUdpEcho(t) {
  const sock = createSocket('udp4');
  sock.on('message', (msg, rinfo) => {
    sock.send(msg, rinfo.port, rinfo.address);
  });
  sock.bind(0, '127.0.0.1');
  await once(sock, 'listening');
  if (process.platform === 'darwin') sock.setSendBufferSize(65507); // default datagram limit is 9216
  t.after(async () => {
    try {
      sock.close();
      await once(sock, 'close');
    } catch {}
  });
  return sock.address().port;
}

function httpReq(port, path, { method = 'GET', headers = {}, body, agent, timeout = 8000 } = {}) {
  const connHeaders = agent === undefined ? { Connection: 'close' } : {};
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Host: `127.0.0.1:${port}`, ...connHeaders, ...headers },
        agent,
        timeout,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`timeout ${method} ${path}`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function postJson(port, path, payload, extraHeaders = {}, agent) {
  const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const host = `127.0.0.1:${port}`;
  return httpReq(port, path, {
    method: 'POST',
    agent,
    headers: {
      Origin: `http://${host}`,
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
      ...extraHeaders,
    },
    body,
  });
}

function rawExchange(port, wire, { waitMs = 300, onConnect } = {}) {
  return new Promise((resolve) => {
    const sock = netConnect({ host: '127.0.0.1', port });
    const chunks = [];
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => {
      sock.destroy();
      done();
    }, waitMs);
    timer.unref?.();
    sock.on('connect', () => {
      if (wire) sock.write(wire);
      if (onConnect) onConnect(sock);
    });
    sock.on('data', (c) => chunks.push(c));
    sock.on('close', done);
    sock.on('error', done);
  });
}

function openWs(t, port, { path = '/udp', keySeed = 1, headers = {} } = {}) {
  const host = `127.0.0.1:${port}`;
  const key = makeWsKey(keySeed);
  const expectedAccept = wsAccept(key);
  return new Promise((resolve, reject) => {
    const sock = netConnect({ host: '127.0.0.1', port });
    t.after(() => {
      if (!sock.destroyed) sock.destroy();
    });
    let headBuf = Buffer.alloc(0);
    let opened = false;
    let frameBuf = Buffer.alloc(0);
    const frames = [];
    const waiters = [];
    let closed = false;

    const notify = () => {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(frames, closed)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve({ frames: frames.slice(), closed });
        }
      }
    };

    const onData = (chunk) => {
      if (!opened) {
        headBuf = Buffer.concat([headBuf, chunk]);
        const idx = headBuf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const headText = headBuf.subarray(0, idx).toString('latin1');
        const tail = headBuf.subarray(idx + 4);
        if (!headText.startsWith('HTTP/1.1 101')) {
          sock.destroy();
          reject(new Error(`WS upgrade failed: ${headText.split('\r\n')[0]}`));
          return;
        }
        assert.ok(
          headText.toLowerCase().includes(`sec-websocket-accept: ${expectedAccept}`.toLowerCase()),
          'Sec-WebSocket-Accept mismatch',
        );
        opened = true;
        if (tail.length) {
          const parsed = decodeServerFrames(tail);
          frames.push(...parsed.frames);
          frameBuf = parsed.rest;
        }
        resolve({
          sock,
          frames,
          sendRaw: (buf) => {
            if (!sock.destroyed) sock.write(buf);
          },
          sendFrame: (payload, opts) => {
            if (!sock.destroyed) sock.write(makeClientFrame(payload, opts));
          },
          waitFor: (pred, timeoutMs = 4000) =>
            new Promise((res, rej) => {
              if (pred(frames, closed)) return res({ frames: frames.slice(), closed });
              const timer = setTimeout(() => {
                rej(new Error(`WS waitFor timeout (frames=${frames.length}, closed=${closed})`));
              }, timeoutMs);
              waiters.push({ pred, resolve: res, timer });
            }),
          closeClean: () => {
            if (!sock.destroyed) {
              const code = Buffer.alloc(2);
              code.writeUInt16BE(1000, 0);
              sock.write(makeClientFrame(code, { opcode: 8 }));
            }
          },
        });
        notify();
        return;
      }
      frameBuf = Buffer.concat([frameBuf, chunk]);
      const parsed = decodeServerFrames(frameBuf);
      if (parsed.frames.length) frames.push(...parsed.frames);
      frameBuf = parsed.rest;
      notify();
    };

    sock.on('data', onData);
    sock.on('close', () => {
      closed = true;
      notify();
      if (!opened) reject(new Error('WS socket closed before 101'));
    });
    sock.on('error', (err) => {
      closed = true;
      notify();
      if (!opened) reject(err);
    });
    sock.on('connect', () => {
      const hdrs = {
        Host: host,
        Origin: `http://${host}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...headers,
      };
      const lines = [`GET ${path} HTTP/1.1`];
      for (const [k, v] of Object.entries(hdrs)) lines.push(`${k}: ${v}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });
  });
}

function runServerCli(args, envExtra = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER_CLI, ...args], {
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    timer.unref?.();
    child.stdout.on('data', (c) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

function assertNativeHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', `${label}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], 'require-corp', `${label}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${label}: referrer`);
  assert.equal(headers['cache-control'], 'private, no-store', `${label}: cache`);
  assert.match(String(headers['content-security-policy']), /'wasm-unsafe-eval'/, `${label}: CSP`);
}

test('F5-705: a gateway without the native client keeps /native/* off, checks requests and rejects invalid CLI flags', async (t) => {
  const f = makeArchiveFixture(t, { withLoose: false, tocBytes: 8192, wasmBytes: 8192 });
  const ctrl = makeGameController(f.game);
  const srv = await startGateway(t, {
    defaults: DEFAULT_TARGET,
    game: ctrl.game,
  });

  const targetRes = await httpReq(srv.port, '/api/target');
  assert.equal(targetRes.status, 200);
  assert.deepEqual(JSON.parse(targetRes.body.toString('utf8')), DEFAULT_TARGET);

  // Native endpoints must return 404.
  for (const path of [
    '/native',
    '/native/',
    '/native/config.json',
    '/native/status.json',
    '/native/archive/manifest',
    '/native/udp-stats.json',
  ]) {
    const r = await httpReq(srv.port, path);
    assert.equal(r.status, 404, `${path} must be 404 without a native client`);
    assert.deepEqual(JSON.parse(r.body.toString('utf8')), { error: 'missing' });
    assert.equal(r.headers['cross-origin-opener-policy'], undefined);
  }

  const statusRes = await postJson(srv.port, '/api/game-files', { action: 'status' });
  assert.equal(statusRes.status, 200);
  assert.equal(JSON.parse(statusRes.body.toString('utf8')).ready, true);

  const visualOk = await postJson(srv.port, '/api/visual', { key: 'soak-ok' });
  assert.equal(visualOk.status, 200);
  assert.equal(visualOk.body.toString('utf8'), 'visual-soak-payload-705');

  const visualMiss = await postJson(srv.port, '/api/visual', { key: 'missing-key' });
  assert.equal(visualMiss.status, 404);

  const noScene = await postJson(srv.port, '/api/preview', { scene: 'survey' });
  assert.equal(noScene.status, 400);
  assert.deepEqual(JSON.parse(noScene.body.toString('utf8')), { error: 'noScene' });

  const protoAttempt = await postJson(srv.port, '/api/game-files', '{"action":"status","__proto__":{}}');
  assert.equal(protoAttempt.status, 400);

  // Origin / CSRF / header hardening.
  const badSite = await postJson(srv.port, '/api/game-files', { action: 'status' }, { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(badSite.status, 403);

  const dupHost = await rawExchange(
    srv.port,
    `GET /api/target HTTP/1.1\r\nHost: ${srv.host}\r\nHost: ${srv.host}\r\nConnection: close\r\n\r\n`,
  );
  assert.match(dupHost.toString('latin1'), /^HTTP\/1\.1 400 /);

  const dupCt = await rawExchange(
    srv.port,
    `POST /api/game-files HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
      `Content-Type: application/json\r\nContent-Type: application/json\r\nContent-Length: 19\r\n` +
      `Connection: close\r\n\r\n{"action":"status"}`,
  );
  assert.match(dupCt.toString('latin1'), /^HTTP\/1\.1 400 /);

  const nonDigitCl = await rawExchange(
    srv.port,
    `POST /api/game-files HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
      `Content-Type: application/json\r\nContent-Length: +19\r\nConnection: close\r\n\r\n{"action":"status"}`,
  );
  assert.match(nonDigitCl.toString('latin1'), /^HTTP\/1\.1 400 /);

  const badUtf8 = await postJson(srv.port, '/api/game-files', Buffer.from([0x7b, 0xff, 0x7d]));
  assert.equal(badUtf8.status, 400);

  const nonObject = await postJson(srv.port, '/api/game-files', '[]');
  assert.equal(nonObject.status, 400);

  // CLI flag validation without binding any fixed port.
  const badPort = await runServerCli([], { SWG_WEB_PORT: '0' });
  assert.notEqual(badPort.code, 0);
  assert.match(badPort.stderr, /Invalid SWG_WEB_PORT/);

  const badCoverage = await runServerCli(['--native-coverage', 'watch.json'], {
    SWG_WEB_PORT: '41099',
  });
  assert.notEqual(badCoverage.code, 0);
  assert.match(badCoverage.stderr, /--native-coverage requires a native app/);
});

test('F5-705: multi-cycle folder switch, invisible-byte cfg filtering, and concurrent churn storm', async (t) => {
  const f = makeArchiveFixture(t, { withLoose: true });
  const ctrl = makeGameController(f.game);
  const srv = await startGateway(t, {
    game: ctrl.game,
    native: { appDir: f.app },
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 32 });
  t.after(() => agent.destroy());
  const second = join(f.root, 'second');
  cpSync(f.game, second, { recursive: true });

  let previousIds = new Set();
  let previousBootId = null;

  for (let cycle = 0; cycle < 6; cycle++) {
    if (cycle > 0) ctrl.setFolder(cycle % 2 === 0 ? f.game : second);

    // status.json must never commit or expose bootId.
    const statusRes = await httpReq(srv.port, '/native/status.json', { agent });
    assert.equal(statusRes.status, 200);
    assertNativeHeaders(statusRes.headers, `cycle-${cycle}-status`);
    const statusJson = JSON.parse(statusRes.body.toString('utf8'));
    assert.equal(statusJson.edition, 'historical');
    assert.equal(statusJson.bootId, undefined);

    // config.json commits and mints a fresh bootId on a new folder.
    const cfgRes = await httpReq(srv.port, '/native/config.json', { agent });
    assert.equal(cfgRes.status, 200);
    const cfg = JSON.parse(cfgRes.body.toString('utf8'));
    assert.equal(cfg.edition, 'historical');
    assert.match(cfg.bootId, /^[0-9a-f]{32}$/);
    if (previousBootId) {
      assert.notEqual(cfg.bootId, previousBootId);
      const stale = await httpReq(srv.port, '/native/cfg/client.cfg', {
        agent,
        headers: { 'X-SWG-Boot': previousBootId },
      });
      assert.equal(stale.status, 409);
      const staleManifest = await httpReq(srv.port, '/native/archive/manifest', {
        agent,
        headers: { ...ARCHIVE_HDR, 'X-SWG-Boot': previousBootId },
      });
      assert.equal(staleManifest.status, 409);
    }

    const manRes = await httpReq(srv.port, '/native/archive/manifest', {
      agent,
      headers: { ...ARCHIVE_HDR, 'X-SWG-Boot': cfg.bootId },
    });
    assert.equal(manRes.status, 200);
    const man = JSON.parse(manRes.body.toString('utf8'));
    assert.equal(man.edition, 'historical');

    const names = man.files.map((x) => x.name);
    {
      assert.deepEqual(names, ['sku0_client.toc', 'patch_00.tre']);
      assert.equal(man.playerFiles, undefined);
      assert.ok(cfg.args.includes('@historical.cfg'));
      assert.equal(cfg.args.includes('@custom.cfg'), false);
      assert.equal(cfg.args.includes('@unlisted.cfg'), false);

      const histCfg = await httpReq(srv.port, '/native/cfg/historical.cfg', {
        agent,
        headers: { 'X-SWG-Boot': cfg.bootId },
      });
      assert.equal(histCfg.status, 200);
      const histText = histCfg.body.toString('utf8');
      assert.match(histText, /searchTOC_00_0=sku0_client\.toc/);
      assert.match(histText, /searchTree_00_5=patch_00\.tre/);
      assert.doesNotMatch(histText, /patch_99\.tre/);
      assert.doesNotMatch(histText, /swgsource_3\.0\.tre/);

      // Raw UTF-8 invisible smuggling inside client.cfg must not survive as rogue mount.
      const filteredClient = await httpReq(srv.port, '/native/cfg/client.cfg', {
        agent,
        headers: { 'X-SWG-Boot': cfg.bootId },
      });
      assert.equal(filteredClient.status, 200);
      assert.doesNotMatch(filteredClient.body.toString('latin1'), /patch_99\.tre/);
      assert.equal(
        (await httpReq(srv.port, '/native/cfg/unlisted.cfg', { agent, headers: { 'X-SWG-Boot': cfg.bootId } })).status,
        404,
      );
      assert.equal(
        (await httpReq(srv.port, '/native/cfg/custom.cfg', { agent, headers: { 'X-SWG-Boot': cfg.bootId } })).status,
        404,
      );
    }

    // R2-FILES-08: retired former archive IDs remain readable (206) while unchanged,
    // so a running client in another tab does not fatal on a folder switch.
    const currentIds = new Set([...man.files.map((x) => x.id)]);
    for (const oldId of previousIds) {
      assert.equal(currentIds.has(oldId), false, 'opaque IDs must not repeat across folders');
      const retired = await httpReq(srv.port, `/native/archive/${oldId}`, {
        agent,
        headers: { ...ARCHIVE_HDR, Range: 'bytes=0-15' },
      });
      assert.equal(retired.status, 206, 'retired former archive ID must remain readable while unchanged');
    }
    previousIds = currentIds;
    previousBootId = cfg.bootId;
  }

  // 64-request concurrent folder-churn storm.
  const storm = [];
  for (let i = 0; i < 64; i++) {
    storm.push(
      (async () => {
        const mod = i % 5;
        if (mod === 0) {
          ctrl.setFolder(i % 10 === 0 ? f.game : second);
        } else if (mod === 1) {
          const r = await httpReq(srv.port, '/native/config.json', { agent });
          assert.ok(r.status === 200 || r.status === 409, `config status ${r.status}`);
          assertNativeHeaders(r.headers, 'churn-config');
        } else if (mod === 2) {
          const r = await httpReq(srv.port, '/native/status.json', { agent });
          assert.ok(r.status === 200 || r.status === 409, `status status ${r.status}`);
          assertNativeHeaders(r.headers, 'churn-status');
        } else if (mod === 3) {
          const r = await httpReq(srv.port, '/native/archive/manifest', { agent, headers: ARCHIVE_HDR });
          assert.ok(r.status === 200 || r.status === 409, `manifest status ${r.status}`);
          assertNativeHeaders(r.headers, 'churn-manifest');
        } else {
          const r = await httpReq(srv.port, '/native/cfg/client.cfg', {
            agent,
            headers: { Range: 'bytes=0-15' },
          });
          assert.ok(r.status === 206 || r.status === 409 || r.status === 404, `cfg range status ${r.status}`);
        }
      })(),
    );
  }
  await Promise.all(storm);
});

test('F5-705: archive and cfg Range boundaries, TOCTOU mutation detection, and unread-body Connection: close', async (t) => {
  const f = makeArchiveFixture(t, { withLoose: false });
  const ctrl = makeGameController(f.game);
  const srv = await startGateway(t, {
    game: ctrl.game,
    native: { appDir: f.app },
  });

  const manRes = await httpReq(srv.port, '/native/archive/manifest', { headers: ARCHIVE_HDR });
  assert.equal(manRes.status, 200);
  const man = JSON.parse(manRes.body.toString('utf8'));
  const sku0Entry = man.files.find((x) => x.name === 'sku0_client.toc');
  const sku0Id = sku0Entry.id;
  const totalLen = f.sku0.length;

  // Exact MAX_RANGE (524288 bytes) succeeds with exact SHA-256 slice match.
  const exactMax = await httpReq(srv.port, `/native/archive/${sku0Id}`, {
    headers: { ...ARCHIVE_HDR, Range: `bytes=0-${MAX_RANGE - 1}` },
  });
  assert.equal(exactMax.status, 206);
  assert.equal(exactMax.headers['content-range'], `bytes 0-${MAX_RANGE - 1}/${totalLen}`);
  assert.equal(exactMax.headers['accept-ranges'], 'bytes');
  assert.equal(exactMax.body.length, MAX_RANGE);
  assert.equal(sha256(exactMax.body), sha256(f.sku0.subarray(0, MAX_RANGE)));

  // MAX_RANGE + 1 fails with 416.
  const overMax = await httpReq(srv.port, `/native/archive/${sku0Id}`, {
    headers: { ...ARCHIVE_HDR, Range: `bytes=0-${MAX_RANGE}` },
  });
  assert.equal(overMax.status, 416);
  assert.equal(overMax.headers['content-range'], `bytes */${totalLen}`);

  // Single-byte boundary ranges + query string allowance.
  for (const [a, b] of [
    [0, 0],
    [63, 64],
    [4095, 4096],
    [totalLen - 1, totalLen - 1],
  ]) {
    const r = await httpReq(srv.port, `/native/archive/${sku0Id}?v=${a}`, {
      headers: { ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` },
    });
    assert.equal(r.status, 206);
    assert.deepEqual(r.body, f.sku0.subarray(a, b + 1));
  }

  // Malformed Range headers must return 416.
  for (const badRange of [
    undefined,
    'bytes=0-',
    'bytes=-16',
    'bytes=10-5',
    'bytes=0-1,2-3',
    `bytes=${totalLen}-${totalLen}`,
    'bytes=abc-def',
  ]) {
    const headers = badRange === undefined ? ARCHIVE_HDR : { ...ARCHIVE_HDR, Range: badRange };
    const r = await httpReq(srv.port, `/native/archive/${sku0Id}`, { headers });
    assert.equal(r.status, 416, `expected 416 for Range=${String(badRange)}`);
  }

  // Auth/method/manifest Range checks.
  assert.equal((await httpReq(srv.port, `/native/archive/${sku0Id}`, { headers: { Range: 'bytes=0-3' } })).status, 403);
  assert.equal(
    (await httpReq(srv.port, '/native/archive/manifest', { headers: { ...ARCHIVE_HDR, Range: 'bytes=0-3' } })).status,
    416,
  );
  assert.equal(
    (await httpReq(srv.port, `/native/archive/${'a'.repeat(32)}`, { headers: { ...ARCHIVE_HDR, Range: 'bytes=0-3' } })).status,
    404,
  );
  assert.equal((await httpReq(srv.port, '/native/cfg/../archive/manifest', { headers: ARCHIVE_HDR })).status, 404);
  const method405 = await httpReq(srv.port, '/native/config.json', { method: 'POST' });
  assert.equal(method405.status, 405);
  assert.equal(method405.headers.allow, 'GET');

  // Unread-body 4xx on /native/* sets Connection: close.
  const unreadNative = await rawExchange(
    srv.port,
    `POST /native/config.json HTTP/1.1\r\nHost: ${srv.host}\r\n` +
      `Content-Type: application/json\r\nContent-Length: 512\r\n\r\n{"partial":`,
  );
  const unreadText = unreadNative.toString('latin1');
  assert.match(unreadText, /^HTTP\/1\.1 405 /);
  assert.match(unreadText, /\r\nConnection: close\r\n/i);

  // Oversized POST body on /api/game-files (>2048) returns 400 + Connection: close.
  const bigBody = JSON.stringify({ action: 'status', pad: 'x'.repeat(2200) });
  const bigRes = await postJson(srv.port, '/api/game-files', bigBody);
  assert.equal(bigRes.status, 400);
  assert.equal(String(bigRes.headers.connection).toLowerCase(), 'close');

  // cfg/* Range edge cases.
  const cfgFull = await httpReq(srv.port, '/native/cfg/client.cfg');
  assert.equal(cfgFull.status, 200);
  const cfgLen = cfgFull.body.length;
  assert.equal((await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=0-9' } })).body.length, 10);
  assert.equal((await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=5-' } })).body.length, cfgLen - 5);
  assert.equal((await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=-8' } })).body.length, 8);
  assert.equal(
    (await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=0-999999999999999' } })).status,
    206,
  );
  assert.equal(
    (await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=0-9999999999999999' } })).status,
    416,
  );
  assert.equal((await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=-0' } })).status, 416);
  assert.equal((await httpReq(srv.port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=9999-10000' } })).status, 416);

  // TOCTOU mutation detection: modifying archive content/mtime or size must return 409, never partial data.
  const skuPath = join(f.game, 'sku0_client.toc');
  const bumpedTime = new Date(Date.now() + 5000);
  utimesSync(skuPath, bumpedTime, bumpedTime);
  const afterTouch = await httpReq(srv.port, `/native/archive/${sku0Id}`, {
    headers: { ...ARCHIVE_HDR, Range: 'bytes=0-63' },
  });
  assert.equal(afterTouch.status, 409, 'mutated mtime must fail with 409');

  truncateSync(skuPath, totalLen - 16);
  const afterTrunc = await httpReq(srv.port, `/native/archive/${sku0Id}`, {
    headers: { ...ARCHIVE_HDR, Range: 'bytes=0-63' },
  });
  assert.equal(afterTrunc.status, 409, 'truncated archive must fail with 409');
});

test('F5-705: 32-session UDP relay soak covers max datagrams, 128-fragment WS, adversarial frames, and clean drain', async (t) => {
  const f = makeArchiveFixture(t, { withLoose: false, wasmBytes: 1024 * 1024 });
  const ctrl = makeGameController(f.game);
  const srv = await startGateway(t, {
    game: ctrl.game,
    native: { appDir: f.app },
  });
  const echoPortA = await startUdpEcho(t);
  const echoPortB = await startUdpEcho(t);
  const rng = mulberry32(0xf57050aa);

  // Warm up lazy modules and establish resource baseline.
  const manRes = await httpReq(srv.port, '/native/archive/manifest', { headers: ARCHIVE_HDR });
  const archId = JSON.parse(manRes.body.toString('utf8')).files[0].id;
  await httpReq(srv.port, '/native/udp-stats.json');
  await new Promise((r) => setTimeout(r, 40));
  const baselineFds = fdCount();
  const baselineRes = countResources();

  let expectedPacketsIn = 0;
  let expectedBytesIn = 0;
  let expectedPacketsOut = 0;
  let expectedBytesOut = 0;
  let expectedDropped = 0;
  let expectedRejected = 0;

  // Rejected upgrades (duplicate Host, non-canonical key, wrong Origin, bad paths).
  const badUpgradeCases = [
    {
      name: 'dup-host',
      wire:
        `GET /udp HTTP/1.1\r\nHost: ${srv.host}\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${makeWsKey(1)}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      want: 'HTTP/1.1 400',
      rejectCount: 0,
    },
    {
      name: 'bad-key',
      wire:
        `GET /udp HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAB==\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      want: 'HTTP/1.1 400',
      rejectCount: 0,
    },
    {
      name: 'bad-origin',
      wire:
        `GET /udp HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: https://evil.example.invalid\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${makeWsKey(2)}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      want: 'HTTP/1.1 403',
      rejectCount: 1,
    },
    {
      name: 'traversal-path',
      wire:
        `GET /udp/../udp HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${makeWsKey(3)}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      want: 'HTTP/1.1 404',
      rejectCount: 0,
    },
    {
      name: 'encoded-slash',
      wire:
        `GET /udp%2f HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: ${srv.origin}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${makeWsKey(4)}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      want: 'HTTP/1.1 404',
      rejectCount: 0,
    },
  ];
  for (const c of badUpgradeCases) {
    const raw = await rawExchange(srv.port, c.wire);
    assert.ok(raw.toString('latin1').startsWith(c.want), `${c.name}: expected ${c.want}`);
    expectedRejected += c.rejectCount;
  }

  const jobs = [];

  // 12 normal echo sessions with coalesced datagram + ping + 125-byte ping + clean close.
  for (let i = 0; i < 12; i++) {
    const targetPort = i % 2 === 0 ? echoPortA : echoPortB;
    const payload = Buffer.allocUnsafe(24 + i * 7);
    for (let j = 0; j < payload.length; j++) payload[j] = Math.floor(rng() * 256);
    const pingPayload = i % 2 === 0 ? Buffer.alloc(0) : Buffer.alloc(125, 0x70 + i);
    expectedPacketsIn++;
    expectedBytesIn += payload.length;
    expectedPacketsOut++;
    expectedBytesOut += payload.length;

    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 10 + i });
        const dgramFrame = makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', targetPort), payload]), {
          maskByte: 0x11 + i,
        });
        const pingFrame = makeClientFrame(pingPayload, { opcode: 9, maskByte: 0x22 + i });
        ws.sendRaw(Buffer.concat([dgramFrame, pingFrame]));
        const { frames } = await ws.waitFor(
          (fs) => fs.some((x) => x.opcode === 2) && fs.some((x) => x.opcode === 10),
        );
        const echoed = frames.find((x) => x.opcode === 2);
        const pong = frames.find((x) => x.opcode === 10);
        assert.deepEqual(echoed.data.subarray(6), payload);
        assert.equal(echoed.data.readUInt16BE(4), targetPort);
        assert.deepEqual(pong.data, pingPayload);
        ws.closeClean();
        await once(ws.sock, 'close').catch(() => {});
      })(),
    );
  }

  // 2 max-datagram (65507 bytes) sessions streamed in 256-byte chunks.
  for (let i = 0; i < 2; i++) {
    const payload = Buffer.allocUnsafe(MAX_DATAGRAM);
    for (let j = 0; j < payload.length; j++) payload[j] = (j * 13 + i * 71) & 0xff;
    expectedPacketsIn++;
    expectedBytesIn += payload.length;
    expectedPacketsOut++;
    expectedBytesOut += payload.length;

    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 40 + i });
        const fullFrame = makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPortA), payload]), {
          maskByte: 0x60 + i,
        });
        for (let off = 0; off < fullFrame.length; off += 256) {
          ws.sendRaw(fullFrame.subarray(off, Math.min(off + 256, fullFrame.length)));
        }
        const { frames } = await ws.waitFor((fs) => fs.some((x) => x.opcode === 2), 6000);
        const echoed = frames.find((x) => x.opcode === 2);
        assert.equal(echoed.data.length, 6 + MAX_DATAGRAM);
        assert.equal(sha256(echoed.data.subarray(6)), sha256(payload));
        ws.closeClean();
        await once(ws.sock, 'close').catch(() => {});
      })(),
    );
  }

  // 2 WS-fragmented sessions: exact 128-fragment limit succeeds.
  for (let i = 0; i < 2; i++) {
    const header = addrHeader('127.0.0.1', echoPortB);
    const body = Buffer.alloc(127, 0x30 + i);
    const full = Buffer.concat([header, body]);
    expectedPacketsIn++;
    expectedBytesIn += body.length;
    expectedPacketsOut++;
    expectedBytesOut += body.length;

    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 50 + i });
        const parts = [];
        // Fragment 0: 6-byte address header (opcode 2, fin=false), fragments 1..127: 1 byte each.
        parts.push(makeClientFrame(full.subarray(0, 6), { opcode: 2, fin: false, maskByte: 0x31 }));
        for (let k = 0; k < 127; k++) {
          parts.push(
            makeClientFrame(full.subarray(6 + k, 7 + k), {
              opcode: 0,
              fin: k === 126,
              maskByte: 0x40 + (k & 15),
            }),
          );
        }
        ws.sendRaw(Buffer.concat(parts));
        const { frames } = await ws.waitFor((fs) => fs.some((x) => x.opcode === 2));
        assert.deepEqual(frames.find((x) => x.opcode === 2).data.subarray(6), body);
        ws.closeClean();
        await once(ws.sock, 'close').catch(() => {});
      })(),
    );
  }

  // 2 blocked-destination sessions (RFC 5737 TEST-NET, port 0, short <6-byte payload).
  for (let i = 0; i < 2; i++) {
    expectedDropped += 4;
    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 60 + i });
        ws.sendFrame(Buffer.concat([addrHeader('192.0.2.1', 5000), Buffer.from('nope')]));
        ws.sendFrame(Buffer.concat([addrHeader('203.0.113.5', 5000), Buffer.from('nope')]));
        ws.sendFrame(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('nope')]));
        ws.sendFrame(Buffer.from([127, 0, 0, 1, 0])); // truncated 5-byte header
        ws.sendFrame(Buffer.from('ping'), { opcode: 9 });
        await ws.waitFor((fs) => fs.some((x) => x.opcode === 10));
        ws.closeClean();
        await once(ws.sock, 'close').catch(() => {});
      })(),
    );
  }

  // 4 oversized-frame / fragment-limit rejections (1009 / 1002).
  const oversizeCases = [
    { name: 'u16-over', buf: makeClientFrame(Buffer.alloc(MAX_DATAGRAM + 7)), code: 1009 },
    { name: 'u64-over', buf: makeClientFrame(Buffer.alloc(0), { force64Len: MAX_DATAGRAM + 7 }), code: 1009 },
    { name: 'u64-huge', buf: makeClientFrame(Buffer.alloc(0), { force64Len: 0x7fffffffffffffffn }), code: 1009 },
    {
      name: '129-frags',
      buf: Buffer.concat([
        makeClientFrame(Buffer.from([1]), { opcode: 2, fin: false }),
        ...Array.from({ length: 128 }, (_, k) =>
          makeClientFrame(Buffer.from([1]), { opcode: 0, fin: k === 127 }),
        ),
      ]),
      code: 1002,
    },
  ];
  for (let i = 0; i < oversizeCases.length; i++) {
    const oc = oversizeCases[i];
    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 70 + i });
        ws.sendRaw(oc.buf);
        const { frames } = await ws.waitFor((fs, closed) => fs.some((x) => x.opcode === 8) || closed);
        const closeFrame = frames.find((x) => x.opcode === 8);
        assert.ok(closeFrame && closeFrame.data.length >= 2, `${oc.name}: expected close frame`);
        assert.equal(closeFrame.data.readUInt16BE(0), oc.code, `${oc.name}: close code`);
        if (!ws.sock.destroyed) ws.sock.destroy();
      })(),
    );
  }

  // 4 malformed-protocol rejections (1002).
  const protoCases = [
    makeClientFrame(Buffer.from('unmask'), { masked: false }),
    makeClientFrame(Buffer.from('rsv'), { rsv: 1 }),
    makeClientFrame(Buffer.alloc(0), { opcode: 3 }),
    makeClientFrame(Buffer.from([0x03, 0xed]), { opcode: 8 }), // invalid close code 1005
  ];
  for (let i = 0; i < protoCases.length; i++) {
    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 80 + i });
        ws.sendRaw(protoCases[i]);
        const { frames } = await ws.waitFor((fs, closed) => fs.some((x) => x.opcode === 8) || closed);
        const closeFrame = frames.find((x) => x.opcode === 8);
        assert.ok(closeFrame && closeFrame.data.length >= 2);
        assert.equal(closeFrame.data.readUInt16BE(0), 1002);
        if (!ws.sock.destroyed) ws.sock.destroy();
      })(),
    );
  }

  // 3 bare TCP FIN + 3 abrupt RST sessions.
  for (let i = 0; i < 6; i++) {
    jobs.push(
      (async () => {
        const ws = await openWs(t, srv.port, { keySeed: 90 + i });
        if (i < 3) ws.sock.end();
        else ws.sock.destroy();
        await once(ws.sock, 'close').catch(() => {});
      })(),
    );
  }

  await Promise.all(jobs);

  const drained = await waitUntil(async () => {
    const st = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
    return st.activeSessions === 0;
  });
  assert.equal(drained, true, 'all 32 WS/UDP sessions must tear down cleanly');

  const stats = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
  assert.equal(stats.activeSessions, 0);
  assert.equal(stats.packetsIn, expectedPacketsIn);
  assert.equal(stats.bytesIn, expectedBytesIn);
  assert.equal(stats.packetsOut, expectedPacketsOut);
  assert.equal(stats.bytesOut, expectedBytesOut);
  assert.equal(stats.droppedPackets, expectedDropped);
  assert.equal(stats.rejectedOrigins, expectedRejected);

  // Brief mid-stream abort storm alongside shutdown drain check.
  const aborts = [];
  for (let i = 0; i < 12; i++) {
    aborts.push(
      new Promise((resolve) => {
        const sock = netConnect({ host: '127.0.0.1', port: srv.port });
        sock.once('data', () => sock.destroy());
        sock.on('close', resolve);
        sock.on('error', resolve);
        const path = i % 2 === 0 ? '/native/SwgClient.wasm' : `/native/archive/${archId}`;
        const range = i % 2 === 0 ? '' : 'X-SWG-Archive: range-v1\r\nRange: bytes=0-262143\r\n';
        sock.write(`GET ${path} HTTP/1.1\r\nHost: ${srv.host}\r\n${range}Connection: close\r\n\r\n`);
      }),
    );
  }
  await Promise.all(aborts);

  // Verify fast close drain + zero leaked handles/FDs.
  const tClose = performance.now();
  srv.server.closeAllConnections();
  srv.server.close();
  await once(srv.server, 'close');
  const closeMs = performance.now() - tClose;
  assert.ok(closeMs < 1000, `server.close() took ${closeMs.toFixed(1)}ms`);

  await new Promise((r) => setTimeout(r, 50));
  const afterRes = countResources();
  const resDelta = resourceDelta(baselineRes, afterRes);
  const afterFds = fdCount();
  const fdDelta = baselineFds !== null && afterFds !== null ? afterFds - baselineFds : 0;
  assert.deepEqual(resDelta, {}, `leaked active resources: ${JSON.stringify(resDelta)}`);
  assert.ok(fdDelta <= 0, `leaked FDs: delta=${fdDelta}`);
});
