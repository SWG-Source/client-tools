// Full-gateway high-concurrency loopback E2E stress & fuzz suite exercising
// server.js + lib/native-app.js + lib/udp-relay.js +
// tools/check-native-presentation.mjs + lib/parity/protocol-simulator.js +
// lib/parity/world-bridge.js together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { FrameReader, encodeFrame } from '../lib/udp-relay.js';
import { MAX_RANGE } from '../lib/native-app.js';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';
import {
  buildAllScenarios,
  buildTradeScenario,
  listScenarios,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
// MOD-PORT-163: a served client build file (SwgClient.mjs/.wasm, workers) carries a content ETag
// and 'private, no-cache'; every other /native/ response stays 'private, no-store'.
const APP_FILE_LABEL = /SwgClient|\.worker\.js|\bwasm\b|\.m?js\b/;
const nativeCache = (label, etag) => {
  if (etag !== undefined && etag !== null) {
    assert.match(String(label), APP_FILE_LABEL, `${label}: ETag only on client build files`);
    return 'private, no-cache';
  }
  return 'private, no-store';
};


const PRESENTATION_CLI = fileURLToPath(
  new URL('../tools/check-native-presentation.mjs', import.meta.url),
);
const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const ARCHIVE_HEADER = { 'X-SWG-Archive': 'range-v1' };
const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_ACCEPT = createHash('sha1').update(WS_KEY + WS_GUID).digest('base64');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// Deterministic Mulberry32 PRNG (no non-deterministic random calls).
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function makeFixture(t, { wasmBytes = 256 * 1024, tocBytes = MAX_RANGE + 4096 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'f5-626-'));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const rng = mulberry32(0xf5626011);
  const toc = Buffer.allocUnsafe(tocBytes);
  toc.write('TOCS', 0);
  for (let i = 4; i < toc.length; i++) toc[i] = Math.floor(rng() * 256);

  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: null,
    bytes: toc.length,
    head: Math.min(toc.length, 4096),
    sha256: sha256(toc.subarray(0, Math.min(toc.length, 4096))),
  };

  const wasm = Buffer.allocUnsafe(wasmBytes);
  Buffer.from('\0asm\x01\0\0\0').copy(wasm, 0);
  for (let i = 8; i < wasm.length; i++) wasm[i] = (i * 37 + (i >> 8)) & 0xff;
  const wasmDigest = sha256(wasm);

  const clientMjs = Buffer.from('export const gatewayStressMarker = "f5-626";\n');
  const clientCfg = Buffer.from('[ClientGame]\nmaxZoom=12\nstress=1\n');
  const customCfg = Buffer.from('[ClientGraphics]\nhdMode=1\n');
  const externalCfg = Buffer.from('[ThirdParty]\nenabled=1\n');

  writeFileSync(join(app, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(app, 'SwgClient.wasm'), wasm);
  writeFileSync(join(app, 'indices.json'), JSON.stringify([pin]));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), clientCfg);
  writeFileSync(join(game, 'custom.cfg'), customCfg);
  writeFileSync(join(game, 'unlisted.cfg'), externalCfg);

  return { root, app, game, toc, wasm, wasmDigest, clientMjs, clientCfg };
}

function makeGameController(folder, initialEdition = 'historical') {
  let edition = initialEdition;
  return {
    setEdition(next) {
      edition = next;
    },
    game: {
      status: async () => {
        await new Promise((r) => setImmediate(r));
        return { ready: true, folder, edition };
      },
      requireAssets: async () => ({ edition }),
      assets: { resource: async () => null },
      close() {},
    },
  };
}

async function startGateway(t, f, { controller, defaults = DEFAULT_TARGET } = {}) {
  const ctrl = controller ?? makeGameController(f.game);
  const server = gateway(defaults, ctrl.game, { native: { appDir: f.app } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;
  return {
    server,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    controller: ctrl,
  };
}

function createAgent(t) {
  const agent = new Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 5000 });
  t.after(() => agent.destroy());
  return agent;
}

function getConnections(server) {
  return new Promise((resolve, reject) => {
    server.getConnections((err, count) => (err ? reject(err) : resolve(count)));
  });
}

function httpReq(port, path, { method = 'GET', headers = {}, agent, body, timeout = 8000 } = {}) {
  const connHeaders = agent === undefined ? { Connection: 'close' } : {};
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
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
    req.on('timeout', () => req.destroy(new Error(`HTTP timeout: ${method} ${path}`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function rawExchange(port, payload, { waitMs = 250 } = {}) {
  return new Promise((resolve) => {
    const sock = netConnect(port, '127.0.0.1');
    const chunks = [];
    const timer = setTimeout(() => sock.destroy(), waitMs);
    sock.on('data', (c) => chunks.push(c));
    sock.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('latin1'));
    });
    sock.on('error', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('latin1'));
    });
    sock.write(payload);
  });
}

function assertNativeHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', `${label}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], 'require-corp', `${label}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${label}: referrer`);
  assert.equal(headers['cache-control'], nativeCache(label, headers['etag']), `${label}: cache`);
  assert.match(String(headers['content-security-policy']), /'wasm-unsafe-eval'/, `${label}: CSP`);
}

function assertLegacyHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], undefined, `${label}: no COOP leak`);
  assert.equal(headers['cross-origin-embedder-policy'], undefined, `${label}: no COEP leak`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['cache-control'], 'no-store', `${label}: cache`);
  assert.doesNotMatch(String(headers['content-security-policy']), /wasm-unsafe-eval/, `${label}: no native CSP`);
}

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => {
    head[i] = Number(n);
  });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, { opcode = 2, fin = true, masked = true, rsv = 0, mask } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const first = (fin ? 0x80 : 0) | ((rsv & 7) << 4) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;
  let head;
  if (len < 126) {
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
  const m = mask ?? Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) body[i] = data[i] ^ m[i & 3];
  return Buffer.concat([head, m, body]);
}

class UnmaskedFrameDecoder {
  #buf = Buffer.alloc(0);
  push(chunk) {
    this.#buf = Buffer.concat([this.#buf, chunk]);
    const out = [];
    for (;;) {
      const b = this.#buf;
      if (b.length < 2) break;
      const opcode = b[0] & 0x0f;
      assert.equal(b[1] & 0x80, 0, 'server frames must be unmasked');
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) break;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) break;
        const big = b.readBigUInt64BE(2);
        assert.ok(big <= BigInt(Number.MAX_SAFE_INTEGER));
        len = Number(big);
        off = 10;
      }
      if (b.length < off + len) break;
      out.push({ opcode, data: Buffer.from(b.subarray(off, off + len)) });
      this.#buf = b.subarray(off + len);
    }
    return out;
  }
}

function openWsClient(port, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const sock = netConnect(port, '127.0.0.1');
    const decoder = new UnmaskedFrameDecoder();
    let headerBuf = Buffer.alloc(0);
    let upgraded = false;
    const frames = [];
    const waiters = [];
    let closed = false;

    const flush = () => {
      while (waiters.length && frames.length) waiters.shift().resolve(frames.shift());
    };
    const failAll = (err) => {
      while (waiters.length) waiters.shift().reject(err);
    };

    sock.on('error', (err) => {
      closed = true;
      if (!upgraded) reject(err);
      else failAll(err);
    });
    sock.on('close', () => {
      closed = true;
      if (!upgraded) reject(new Error('closed before upgrade'));
      else failAll(new Error('ws closed'));
    });
    sock.on('data', (chunk) => {
      if (!upgraded) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = headerBuf.subarray(0, idx).toString('latin1');
        if (!head.startsWith('HTTP/1.1 101 ')) {
          sock.destroy();
          return reject(new Error(`Unexpected upgrade response: ${head.split('\r\n')[0]}`));
        }
        assert.ok(head.includes(`Sec-WebSocket-Accept: ${WS_ACCEPT}`));
        upgraded = true;
        const rest = headerBuf.subarray(idx + 4);
        if (rest.length) {
          frames.push(...decoder.push(rest));
          flush();
        }
        resolve({
          sock,
          sendFrame(payload, opts) {
            if (!closed && sock.writable) sock.write(makeClientFrame(payload, opts));
          },
          nextFrame(timeoutMs = 3000) {
            if (frames.length) return Promise.resolve(frames.shift());
            if (closed) return Promise.reject(new Error('ws closed'));
            return new Promise((res, rej) => {
              const entry = {
                resolve: (f) => {
                  clearTimeout(timer);
                  res(f);
                },
                reject: (e) => {
                  clearTimeout(timer);
                  rej(e);
                },
              };
              const timer = setTimeout(() => {
                const pos = waiters.indexOf(entry);
                if (pos >= 0) waiters.splice(pos, 1);
                rej(new Error('ws frame timeout'));
              }, timeoutMs);
              waiters.push(entry);
            });
          },
          async close() {
            if (!closed && sock.writable) {
              sock.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
            }
            if (!sock.destroyed) sock.destroy();
            await once(sock, 'close').catch(() => {});
          },
        });
        return;
      }
      frames.push(...decoder.push(chunk));
      flush();
    });

    const headerLines = [
      `Host: 127.0.0.1:${port}`,
      `Origin: http://127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${WS_KEY}`,
      'Sec-WebSocket-Version: 13',
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    ];
    sock.write(`GET /udp HTTP/1.1\r\n${headerLines.join('\r\n')}\r\n\r\n`);
  });
}

function getFdCount() {
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

function countResourceTypes() {
  const counts = {};
  if (typeof process.getActiveResourcesInfo !== 'function') return counts;
  for (const type of process.getActiveResourcesInfo()) {
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

function makeSampleWindow(count, { startMs = 1700000000000, stepMs = 4000, id = 1, width = 1280, height = 720, shownStep = 12, failedAt = -1, stallAfter = -1, resizeAt = -1, restartAt = -1, resetAt = -1 } = {}) {
  const out = [];
  let shown = 1;
  let failed = 0;
  let displayMs = 10;
  for (let i = 0; i < count; i++) {
    const t = startMs + i * stepMs;
    if (i > 0) {
      if (stallAfter < 0 || i <= stallAfter) shown += shownStep;
      if (resetAt === i) shown = Math.max(0, shown - shownStep * 2);
      displayMs += 100;
    }
    if (failedAt === i) failed += 1;
    out.push([
      i % 2 === 0 ? t : new Date(t).toISOString(),
      {
        active: true,
        id: restartAt === i ? id + 1 : id,
        width: resizeAt === i ? width + 16 : width,
        height,
        shown,
        failed,
        displayMs,
      },
    ]);
  }
  return out;
}

function runPresentationCli(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PRESENTATION_CLI], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function waitUntil(fn, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

test('high-concurrency 160-request loopback storm mixes legacy, native, Range, streaming, and error paths cleanly', async (t) => {
  const f = makeFixture(t);
  const srv = await startGateway(t, f);
  const agent = createAgent(t);

  const bootRes = await httpReq(srv.port, '/native/config.json', { agent });
  assert.equal(bootRes.status, 200);
  assertNativeHeaders(bootRes.headers, 'bootstrap config');
  const initialBoot = JSON.parse(bootRes.body.toString('utf8'));
  assert.equal(initialBoot.ready, true);
  assert.match(initialBoot.bootId, /^[0-9a-f]{32}$/);

  const manifestRes = await httpReq(srv.port, '/native/archive/manifest', {
    agent,
    headers: ARCHIVE_HEADER,
  });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  const archiveId = manifest.files[0].id;

  const tasks = [];
  const counts = { ok: 0, partial: 0, redirect: 0, error: 0 };

  for (let i = 0; i < 160; i++) {
    const slot = i % 16;
    const useAgent = i % 3 !== 0 ? agent : undefined;
    if (slot === 0) {
      tasks.push(
        httpReq(srv.port, '/api/target', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertLegacyHeaders(r.headers, '/api/target');
          assert.equal(JSON.parse(r.body.toString('utf8')).port, DEFAULT_TARGET.port);
          counts.ok++;
        }),
      );
    } else if (slot === 1) {
      tasks.push(
        httpReq(srv.port, '/style.css', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertLegacyHeaders(r.headers, '/style.css');
          counts.ok++;
        }),
      );
    } else if (slot === 2) {
      tasks.push(
        httpReq(srv.port, '/native', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 308);
          assert.equal(r.headers.location, '/native/');
          assertNativeHeaders(r.headers, '/native');
          counts.redirect++;
        }),
      );
    } else if (slot === 3) {
      tasks.push(
        httpReq(srv.port, '/native/native-boot.mjs', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertNativeHeaders(r.headers, 'native-boot.mjs');
          assert.ok(r.body.length > 0);
          counts.ok++;
        }),
      );
    } else if (slot === 4) {
      tasks.push(
        httpReq(srv.port, '/native/config.json', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertNativeHeaders(r.headers, 'config.json');
          const cfg = JSON.parse(r.body.toString('utf8'));
          assert.equal(cfg.bootId, initialBoot.bootId);
          counts.ok++;
        }),
      );
    } else if (slot === 5) {
      tasks.push(
        httpReq(srv.port, '/native/status.json', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertNativeHeaders(r.headers, 'status.json');
          const st = JSON.parse(r.body.toString('utf8'));
          assert.equal(Object.hasOwn(st, 'bootId'), false);
          counts.ok++;
        }),
      );
    } else if (slot === 6) {
      tasks.push(
        httpReq(srv.port, '/native/SwgClient.wasm', { agent: useAgent }).then((r) => {
          assert.equal(r.status, 200);
          assertNativeHeaders(r.headers, 'SwgClient.wasm');
          assert.equal(sha256(r.body), f.wasmDigest);
          counts.ok++;
        }),
      );
    } else if (slot === 7) {
      tasks.push(
        httpReq(srv.port, '/native/cfg/client.cfg', {
          agent: useAgent,
          headers: { Range: 'bytes=0-15', 'X-SWG-Boot': initialBoot.bootId },
        }).then((r) => {
          assert.equal(r.status, 206);
          assertNativeHeaders(r.headers, 'cfg range');
          assert.deepEqual(r.body, f.clientCfg.subarray(0, 16));
          counts.partial++;
        }),
      );
    } else if (slot === 8) {
      tasks.push(
        httpReq(srv.port, '/native/cfg/client.cfg', {
          agent: useAgent,
          headers: { Range: 'bytes=-8' },
        }).then((r) => {
          assert.equal(r.status, 206);
          assert.deepEqual(r.body, f.clientCfg.subarray(f.clientCfg.length - 8));
          counts.partial++;
        }),
      );
    } else if (slot === 9) {
      const start = (i * 131) % (f.toc.length - 1024);
      const end = start + 1023;
      tasks.push(
        httpReq(srv.port, `/native/archive/${archiveId}`, {
          agent: useAgent,
          headers: { ...ARCHIVE_HEADER, Range: `bytes=${start}-${end}` },
        }).then((r) => {
          assert.equal(r.status, 206);
          assertNativeHeaders(r.headers, 'archive range');
          assert.equal(r.headers['content-range'], `bytes ${start}-${end}/${f.toc.length}`);
          assert.deepEqual(r.body, f.toc.subarray(start, end + 1));
          counts.partial++;
        }),
      );
    } else if (slot === 10) {
      tasks.push(
        httpReq(srv.port, `/native/archive/${archiveId}`, {
          agent: useAgent,
          headers: { ...ARCHIVE_HEADER, Range: `bytes=0-${MAX_RANGE - 1}` },
        }).then((r) => {
          assert.equal(r.status, 206);
          assert.equal(r.body.length, MAX_RANGE);
          assert.deepEqual(r.body, f.toc.subarray(0, MAX_RANGE));
          counts.partial++;
        }),
      );
    } else if (slot === 11) {
      tasks.push(
        httpReq(srv.port, `/native/archive/${archiveId}`, {
          agent: useAgent,
          headers: { ...ARCHIVE_HEADER, Range: `bytes=0-${MAX_RANGE}` },
        }).then((r) => {
          assert.equal(r.status, 416);
          counts.error++;
        }),
      );
    } else if (slot === 12) {
      tasks.push(
        httpReq(srv.port, `/native/archive/${archiveId}`, { agent: useAgent }).then((r) => {
          assert.equal(r.status, 403);
          counts.error++;
        }),
      );
    } else if (slot === 13) {
      tasks.push(
        httpReq(srv.port, '/native/cfg/client.cfg', {
          agent: useAgent,
          headers: { Range: 'bytes=-0' },
        }).then((r) => {
          assert.equal(r.status, 416);
          counts.error++;
        }),
      );
    } else if (slot === 14) {
      tasks.push(
        httpReq(srv.port, '/native/config.json', {
          method: 'POST',
          agent: useAgent,
          headers: { 'Content-Type': 'application/json', 'Content-Length': '0' },
        }).then((r) => {
          assert.equal(r.status, 405);
          assert.equal(r.headers.allow, 'GET');
          assertNativeHeaders(r.headers, '405 native');
          counts.error++;
        }),
      );
    } else {
      tasks.push(
        httpReq(srv.port, '/api/login', {
          method: 'POST',
          agent: useAgent,
          headers: { Origin: 'https://evil.example.test', 'Content-Type': 'application/json' },
          body: '{}',
        }).then((r) => {
          assert.equal(r.status, 403);
          assertLegacyHeaders(r.headers, '403 login');
          counts.error++;
        }),
      );
    }
  }

  await Promise.all(tasks);
  assert.equal(counts.ok, 60);
  assert.equal(counts.partial, 40);
  assert.equal(counts.redirect, 10);
  assert.equal(counts.error, 50);

  agent.destroy();
  const drained = await waitUntil(async () => (await getConnections(srv.server)) === 0);
  assert.equal(drained, true, 'all HTTP connections must drain cleanly');
});

test('unread-body Connection: close on /native/* and duplicate Host rejection on /udp WS upgrade', async (t) => {
  const f = makeFixture(t);
  const srv = await startGateway(t, f);

  // 1. POST /native/config.json with partial unread body must respond 405 + Connection: close.
  const partialPost = await rawExchange(
    srv.port,
    `POST /native/config.json HTTP/1.1\r\nHost: ${srv.host}\r\nContent-Length: 50\r\nConnection: keep-alive\r\n\r\nhello`,
  );
  assert.match(partialPost, /^HTTP\/1\.1 405 /);
  assert.match(partialPost, /\r\nConnection: close\r\n/i);

  // 2. POST /native/archive/manifest with chunked unread body must respond 405 + Connection: close.
  const chunkedPost = await rawExchange(
    srv.port,
    `POST /native/archive/manifest HTTP/1.1\r\nHost: ${srv.host}\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n5\r\nhello\r\n`,
  );
  assert.match(chunkedPost, /^HTTP\/1\.1 405 /);
  assert.match(chunkedPost, /\r\nConnection: close\r\n/i);

  // 3. Duplicate Host on HTTP /native/config.json must reject 400.
  const dupHttp = await rawExchange(
    srv.port,
    `GET /native/config.json HTTP/1.1\r\nHost: ${srv.host}\r\nHost: evil.example.test\r\nConnection: close\r\n\r\n`,
  );
  assert.match(dupHttp, /^HTTP\/1\.1 400 /);

  // 4. Duplicate Host (exact and mixed case) on /udp WS upgrade must reject 400, never 101.
  for (const secondName of ['Host', 'hOsT']) {
    const dupWs = await rawExchange(
      srv.port,
      `GET /udp HTTP/1.1\r\nHost: ${srv.host}\r\n${secondName}: evil.example.test\r\nOrigin: ${srv.origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${WS_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    assert.match(dupWs, /^HTTP\/1\.1 400 /, `duplicate ${secondName} on /udp must return 400`);
  }

  // 5. Foreign Origin on /udp WS upgrade must reject 403 and increment rejectedOrigins.
  const badOriginWs = await rawExchange(
    srv.port,
    `GET /udp HTTP/1.1\r\nHost: ${srv.host}\r\nOrigin: https://evil.example.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${WS_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  assert.match(badOriginWs, /^HTTP\/1\.1 403 /);

  // 6. Valid upgrade still works and cleans up cleanly.
  const ws = await openWsClient(srv.port);
  const statsOpen = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
  assert.equal(statsOpen.activeSessions, 1);
  assert.equal(statsOpen.rejectedOrigins, 1);
  await ws.close();

  const drained = await waitUntil(async () => {
    const st = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
    return st.activeSessions === 0;
  });
  assert.equal(drained, true, 'activeSessions must return to 0 after ws close');
});

test('24 concurrent /udp WS sessions round-trip all 7 protocol-simulator scenarios into ParityWorldSession', async (t) => {
  const f = makeFixture(t);
  const srv = await startGateway(t, f);

  const echo = createSocket('udp4');
  echo.on('message', (msg, rinfo) => {
    echo.send(msg, rinfo.port, rinfo.address);
  });
  echo.bind(0, '127.0.0.1');
  await once(echo, 'listening');
  t.after(() => {
    try { echo.close(); } catch {}
  });
  const echoPort = echo.address().port;
  const targetHead = addrHeader('127.0.0.1', echoPort);

  const scenarios = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  assert.equal(listScenarios().length, 7);
  for (const s of scenarios) {
    const rt = runScenarioRoundTrip(s);
    assert.equal(rt.failed, 0, `round-trip failed for ${s.name}: ${JSON.stringify(rt.errors)}`);
  }

  let expectedPackets = 0;
  let expectedBytes = 0;
  let expectedDropped = 0;

  const sessionCount = 24;
  await Promise.all(
    Array.from({ length: sessionCount }, async (_, idx) => {
      const scenario = scenarios[idx % scenarios.length];
      const ws = await openWsClient(srv.port);
      const bridge = new ParityWorldSession();
      try {
        // Exercise ping/pong frame relay.
        const pingPayload = Buffer.from(`ping-${idx}`);
        ws.sendFrame(pingPayload, { opcode: 9 });
        const pong = await ws.nextFrame();
        assert.equal(pong.opcode, 10);
        assert.deepEqual(pong.data, pingPayload);

        // Send blocked/short datagrams to exercise drop accounting without crashing.
        ws.sendFrame(Buffer.concat([addrHeader('8.8.8.8', 1234), Buffer.from('blocked')]));
        ws.sendFrame(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('port0')]));
        ws.sendFrame(Buffer.from([1, 2, 3]));
        expectedDropped += 3;

        // Round-trip every packet of the scenario over WS -> UDP relay -> UDP echo -> WS -> world-bridge.
        for (const pkt of scenario.packets) {
          const payload = Buffer.from(pkt.bytes);
          expectedPackets += 1;
          expectedBytes += payload.length;
          ws.sendFrame(Buffer.concat([targetHead, payload]));
          const echoed = await ws.nextFrame();
          assert.equal(echoed.opcode, 2);
          assert.ok(echoed.data.length >= 6);
          const srcIp = `${echoed.data[0]}.${echoed.data[1]}.${echoed.data[2]}.${echoed.data[3]}`;
          const srcPort = echoed.data.readUInt16BE(4);
          assert.equal(srcIp, '127.0.0.1');
          assert.equal(srcPort, echoPort);
          const body = echoed.data.subarray(6);
          assert.deepEqual(body, payload, `${scenario.name}:${pkt.name} byte mismatch`);

          // Pass a non-zero byteOffset subarray to test world-bridge safety.
          const padded = new Uint8Array(body.length + 11);
          padded.fill(0xaa);
          padded.set(body, 5);
          const slice = padded.subarray(5, 5 + body.length);
          const result = bridge.ingestRaw(slice, { nowSec: 1000 + idx, nowMs: (1000 + idx) * 1000 });
          if (scenario.name !== 'trade') {
            assert.equal(result.ok, true, `${scenario.name}:${pkt.name} unexpected bridge error: ${result.error}`);
          }
        }

        const snap = bridge.getSnapshot();
        assert.equal(snap.stats.received, scenario.packets.length);
        assert.equal(
          snap.stats.handled + snap.stats.unhandled + snap.stats.errors,
          snap.stats.received,
          `${scenario.name} stats invariant`,
        );
        if (scenario.name === 'trade') {
          // Trade scenario includes client-side accept; TradeSession.applyServerMessage rejects server verify without selfAccepted.
          assert.equal(snap.stats.errors, 3);
        } else {
          assert.equal(snap.stats.errors, 0);
          assert.ok(snap.stats.handled > 0);
        }
        // Snapshot must be strictly JSON-serializable.
        assert.doesNotThrow(() => JSON.stringify(snap));
        bridge.reset();
        assert.equal(bridge.getSnapshot().stats.received, 0);
      } finally {
        await ws.close();
      }
    }),
  );

  const settled = await waitUntil(async () => {
    const st = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
    return st.activeSessions === 0 && st.droppedPackets >= expectedDropped;
  });
  assert.equal(settled, true, 'relay must drain all 24 sessions and record drops');

  const finalStats = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
  assert.equal(finalStats.activeSessions, 0);
  assert.equal(finalStats.packetsIn, expectedPackets);
  assert.equal(finalStats.packetsOut, expectedPackets);
  assert.equal(finalStats.bytesIn, expectedBytes);
  assert.equal(finalStats.bytesOut, expectedBytes);
  assert.equal(finalStats.droppedPackets, expectedDropped);
});

test('Mulberry32 fuzzing covers FrameReader, adversarial WS clients, ParityWorldSession, and presentation CLI', async (t) => {
  const f = makeFixture(t);
  const srv = await startGateway(t, f);
  const rng = mulberry32(0xf5626001);

  // 1. FrameReader fuzzing: fragmented delivery + invalid frames never crash unexpectedly.
  for (let i = 0; i < 60; i++) {
    const reader = new FrameReader();
    const len = Math.floor(rng() * 512);
    const payload = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j++) payload[j] = Math.floor(rng() * 256);
    const frame = makeClientFrame(payload, { opcode: 2, masked: true });
    let off = 0;
    const out = [];
    while (off < frame.length) {
      const step = 1 + Math.floor(rng() * 7);
      out.push(...reader.push(frame.subarray(off, Math.min(frame.length, off + step))));
      off += step;
    }
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].data, payload);
  }

  for (const bad of [
    makeClientFrame(Buffer.from('abc'), { masked: false }),
    makeClientFrame(Buffer.from('abc'), { rsv: 1 }),
    makeClientFrame(Buffer.from('abc'), { opcode: 3 }),
    makeClientFrame(Buffer.from([0x03]), { opcode: 8 }), // 1-byte close
    makeClientFrame(Buffer.from([0x03, 0xed]), { opcode: 8 }), // 1005 reserved close code
    makeClientFrame(Buffer.from([0x03, 0xee]), { opcode: 8 }), // 1006 reserved close code
  ]) {
    const reader = new FrameReader();
    assert.throws(() => reader.push(bad));
  }

  // 2. 30 concurrent adversarial WS clients sending invalid frames.
  await Promise.all(
    Array.from({ length: 30 }, async (_, idx) => {
      const ws = await openWsClient(srv.port);
      const mode = idx % 5;
      try {
        if (mode === 0) ws.sendFrame(Buffer.from('unmasked'), { masked: false });
        else if (mode === 1) ws.sendFrame(Buffer.from('rsv'), { rsv: 2 });
        else if (mode === 2) ws.sendFrame(Buffer.from('op'), { opcode: 4 });
        else if (mode === 3) ws.sendFrame(Buffer.from([0x03, 0xed]), { opcode: 8 });
        else {
          const huge = Buffer.alloc(14);
          huge[0] = 0x82;
          huge[1] = 0xff;
          huge.writeBigUInt64BE(BigInt(999_999_999), 2);
          ws.sock.write(huge);
        }
        await ws.nextFrame(1000).catch(() => {});
      } finally {
        await ws.close();
      }
    }),
  );

  const drainedAfterAdv = await waitUntil(async () => {
    const st = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
    return st.activeSessions === 0;
  });
  assert.equal(drainedAfterAdv, true, 'activeSessions must return to 0 after adversarial WS storm');
  assert.equal((await httpReq(srv.port, '/api/target')).status, 200);

  // 3. Fuzz ParityWorldSession with 400 mutated/truncated/random packets.
  const corpus = buildAllScenarios().flatMap((s) => s.packets.map((p) => p.bytes));
  const fuzzedBridge = new ParityWorldSession();
  for (let i = 0; i < 400; i++) {
    const r = rng();
    let sample;
    if (r < 0.45) {
      const base = corpus[Math.floor(rng() * corpus.length)];
      const cut = Math.floor(rng() * (base.length + 1));
      sample = base.subarray(0, cut);
    } else if (r < 0.8) {
      const base = Uint8Array.from(corpus[Math.floor(rng() * corpus.length)]);
      const flips = 1 + Math.floor(rng() * 4);
      for (let k = 0; k < flips && base.length > 0; k++) {
        const pos = Math.floor(rng() * base.length);
        base[pos] ^= 1 << Math.floor(rng() * 8);
      }
      sample = base;
    } else {
      const len = Math.floor(rng() * 64);
      const noise = new Uint8Array(len);
      for (let k = 0; k < len; k++) noise[k] = Math.floor(rng() * 256);
      sample = noise;
    }
    const out = fuzzedBridge.ingestRaw(sample, { nowSec: i, nowMs: i * 1000 });
    assert.equal(typeof out.ok, 'boolean');
  }
  const fuzzSnap = fuzzedBridge.getSnapshot();
  assert.equal(fuzzSnap.stats.received, 400);
  assert.equal(
    fuzzSnap.stats.handled + fuzzSnap.stats.unhandled + fuzzSnap.stats.errors,
    400,
  );

  // 4. Presentation evaluator invariants + 200 fuzzed inputs.
  assert.deepEqual(evaluatePresentation(makeSampleWindow(6)), {
    ok: true,
    reason: 'advancing',
    samples: 6,
    durationMs: 20_000,
    shown: 60,
    failed: 0,
    longestFlatMs: 0,
    largestGapMs: 4_000,
  });
  assert.equal(evaluatePresentation(makeSampleWindow(6, { stallAfter: 1 })).reason, 'stalled');
  assert.equal(evaluatePresentation(makeSampleWindow(4, { stepMs: 8000 })).reason, 'sparse');
  assert.equal(evaluatePresentation(makeSampleWindow(6, { failedAt: 3 })).reason, 'display-error');
  assert.equal(evaluatePresentation(makeSampleWindow(6, { resizeAt: 2 })).reason, 'resized');
  assert.equal(evaluatePresentation(makeSampleWindow(6, { restartAt: 2 })).reason, 'restarted');
  assert.equal(evaluatePresentation(makeSampleWindow(6, { resetAt: 4 })).reason, 'reset');

  for (let i = 0; i < 200; i++) {
    const mode = Math.floor(rng() * 5);
    let input;
    if (mode === 0) input = makeSampleWindow(1 + Math.floor(rng() * 8), { stepMs: 1000 + Math.floor(rng() * 10000), shownStep: Math.floor(rng() * 5) });
    else if (mode === 1) input = [[Math.floor(rng() * -100), null]];
    else if (mode === 2) input = [['2026-12-21T00:00:00.000Z', { active: true, id: 'x' }], ['2026-12-21T00:00:00.000Z', { active: true, id: 'x' }]];
    else if (mode === 3) input = Array.from({ length: 3 }, () => [rng() * 1e6, { shown: rng() * 10 }]);
    else input = 'not-an-array';
    const res = evaluatePresentation(input);
    assert.equal(typeof res.ok, 'boolean');
    assert.equal(typeof res.reason, 'string');
  }

  // 5. 12 concurrent check-native-presentation.mjs CLI invocations.
  const validJson = JSON.stringify(makeSampleWindow(6));
  const stalledJson = JSON.stringify(makeSampleWindow(6, { stallAfter: 1 }));
  const oversizedJson = 'x'.repeat(2 ** 20 + 16);
  const cliResults = await Promise.all([
    ...Array.from({ length: 4 }, () => runPresentationCli(validJson)),
    ...Array.from({ length: 4 }, () => runPresentationCli(stalledJson)),
    ...Array.from({ length: 2 }, () => runPresentationCli('{bad json')),
    ...Array.from({ length: 2 }, () => runPresentationCli(oversizedJson)),
  ]);
  for (let i = 0; i < 4; i++) {
    assert.equal(cliResults[i].code, 0);
    assert.equal(JSON.parse(cliResults[i].stdout).reason, 'advancing');
  }
  for (let i = 4; i < 8; i++) {
    assert.equal(cliResults[i].code, 1);
    assert.equal(JSON.parse(cliResults[i].stdout).reason, 'stalled');
  }
  for (let i = 8; i < 12; i++) {
    assert.equal(cliResults[i].code, 2);
  }
});

test('mid-stream abort storm + edition churn + shutdown drain leave zero leaked FDs or handles', async (t) => {
  const f = makeFixture(t, { wasmBytes: 1024 * 1024 });
  const ctrl = makeGameController(f.game, 'historical');
  const srv = await startGateway(t, f, { controller: ctrl });

  // Warm up lazy modules and establish baseline.
  const manifestRes = await httpReq(srv.port, '/native/archive/manifest', { headers: ARCHIVE_HEADER });
  const archiveId = JSON.parse(manifestRes.body.toString('utf8')).files[0].id;
  await httpReq(srv.port, '/native/config.json');
  await new Promise((r) => setTimeout(r, 50));

  const baselineFds = getFdCount();
  const baselineRes = countResourceTypes();

  const tasks = [];

  // 60 mid-stream aborted 1 MiB wasm downloads.
  for (let i = 0; i < 60; i++) {
    tasks.push(
      new Promise((resolve) => {
        const sock = netConnect(srv.port, '127.0.0.1');
        sock.once('data', () => sock.destroy());
        sock.on('close', resolve);
        sock.on('error', resolve);
        sock.write(`GET /native/SwgClient.wasm HTTP/1.1\r\nHost: ${srv.host}\r\nConnection: close\r\n\r\n`);
      }),
    );
  }

  // 20 mid-stream aborted archive range reads.
  for (let i = 0; i < 20; i++) {
    tasks.push(
      new Promise((resolve) => {
        const sock = netConnect(srv.port, '127.0.0.1');
        sock.once('data', () => sock.destroy());
        sock.on('close', resolve);
        sock.on('error', resolve);
        sock.write(
          `GET /native/archive/${archiveId} HTTP/1.1\r\nHost: ${srv.host}\r\nX-SWG-Archive: range-v1\r\nRange: bytes=0-262143\r\nConnection: close\r\n\r\n`,
        );
      }),
    );
  }

  // 24 concurrent config/status/manifest reads while toggling historical <-> extra.
  for (let i = 0; i < 24; i++) {
    tasks.push(
      (async () => {
        ctrl.setEdition(i % 2 === 0 ? 'extra' : 'historical');
        const path = i % 3 === 0 ? '/native/config.json' : i % 3 === 1 ? '/native/status.json' : '/native/archive/manifest';
        const r = await httpReq(srv.port, path, { headers: i % 3 === 2 ? ARCHIVE_HEADER : {} });
        assert.ok(r.status === 200 || r.status === 409, `unexpected status ${r.status} for ${path}`);
      })(),
    );
  }

  // 16 concurrent WS connections abruptly destroyed mid-frame.
  for (let i = 0; i < 16; i++) {
    tasks.push(
      openWsClient(srv.port).then((ws) => {
        ws.sendFrame(Buffer.concat([addrHeader('127.0.0.1', 12345), Buffer.from('burst')]));
        ws.sock.destroy();
        return once(ws.sock, 'close').catch(() => {});
      }),
    );
  }

  await Promise.all(tasks);

  const drained = await waitUntil(async () => {
    const st = JSON.parse((await httpReq(srv.port, '/native/udp-stats.json')).body.toString('utf8'));
    return st.activeSessions === 0;
  });
  assert.equal(drained, true, 'all aborted WS/UDP sessions must close');
  assert.equal((await httpReq(srv.port, '/api/target')).status, 200);

  // Explicit shutdown drain check.
  srv.server.closeAllConnections();
  srv.server.close();
  if (srv.server.listening) await once(srv.server, 'close');
  assert.equal(srv.server.listening, false);
  assert.equal(await getConnections(srv.server), 0);

  // Allow libuv / kernel fd teardown callbacks to settle.
  await new Promise((r) => setTimeout(r, 150));

  const afterFds = getFdCount();
  if (baselineFds !== null && afterFds !== null) {
    assert.ok(
      afterFds - baselineFds <= 2,
      `FD leak detected across 120 aborted/churn ops: baseline=${baselineFds} after=${afterFds}`,
    );
  }
  const afterRes = countResourceTypes();
  assert.ok(
    (afterRes.UDPSocket ?? 0) <= (baselineRes.UDPSocket ?? 0),
    `UDPSocket leak: baseline=${baselineRes.UDPSocket ?? 0} after=${afterRes.UDPSocket ?? 0}`,
  );
});
