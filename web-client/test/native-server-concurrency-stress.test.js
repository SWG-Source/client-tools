import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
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


const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const INDEX_HTML = readFileSync(join(PUBLIC_DIR, 'index.html'));
const STYLE_CSS = readFileSync(join(PUBLIC_DIR, 'style.css'));
const CLIENT_JS = readFileSync(join(PUBLIC_DIR, 'client.js'));
const NATIVE_BOOT_MJS = readFileSync(join(PUBLIC_DIR, 'native/boot.mjs'));

const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const EXPECTED_COOP = 'same-origin';
const EXPECTED_COEP = 'require-corp';
const EXPECTED_CORP = 'same-origin';
const ARCHIVE_HEADER = { 'X-SWG-Archive': 'range-v1' };

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeFixture(t, { wasmBytes = 64 * 1024 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-http-stress-'));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const toc = Buffer.alloc(256, 0x54);
  toc.write('TOCS', 0);
  for (let i = 4; i < toc.length; i++) toc[i] = i & 0xff;

  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: null,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  };

  const wasm = Buffer.alloc(wasmBytes, 0x41);
  Buffer.from('\0asm\x01\0\0\0').copy(wasm, 0);
  for (let i = 8; i < wasm.length; i += 4096) {
    wasm.writeUInt32LE(i >>> 0, i);
  }
  const wasmDigest = sha256(wasm);

  const clientMjs = Buffer.from('export const marker = "stress-client-mjs";\n');
  const clientCfg = Buffer.from('[ClientGame]\nstressProbe=1\n');

  writeFileSync(join(app, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(app, 'SwgClient.wasm'), wasm);
  writeFileSync(join(app, 'indices.json'), JSON.stringify([pin]));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), clientCfg);

  return { root, app, game, toc, wasm, wasmDigest, clientMjs, clientCfg };
}

function makeGame(folder, edition = 'historical', ready = true) {
  return {
    status: async () => ({ ready, folder, edition }),
    requireAssets: async () => ({ edition }),
    assets: { resource: async () => null },
  };
}

async function startGateway(t, f, { defaults = DEFAULT_TARGET, options = {} } = {}) {
  const server = gateway(defaults, makeGame(f.game), {
    native: { appDir: f.app },
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;
  return { server, port, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
}

function createKeepAliveAgent(t, options = {}) {
  const agent = new Agent({ keepAlive: true, keepAliveMsecs: 5000, ...options });
  t.after(() => agent.destroy());
  return agent;
}

function assertNativeHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], EXPECTED_COOP, `${label}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], EXPECTED_COEP, `${label}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], EXPECTED_CORP, `${label}: CORP`);
  assert.equal(headers['cache-control'], nativeCache(label, headers['etag']), `${label}: Cache-Control`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${label}: Referrer-Policy`);
  assert.match(String(headers['content-security-policy']), /'wasm-unsafe-eval'/, `${label}: native CSP`);
}

function assertLegacyHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], undefined, `${label}: must not leak COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], undefined, `${label}: must not leak COEP`);
  assert.equal(headers['cross-origin-resource-policy'], EXPECTED_CORP, `${label}: CORP`);
  assert.equal(headers['cache-control'], 'no-store', `${label}: Cache-Control`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${label}: Referrer-Policy`);
  assert.doesNotMatch(String(headers['content-security-policy']), /wasm-unsafe-eval/, `${label}: must not leak native CSP`);
  assert.match(String(headers['content-security-policy']), /^default-src 'self'/, `${label}: legacy CSP default-src`);
}

function httpGet(port, path, { method = 'GET', headers = {}, agent, body, timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      agent,
      timeout,
      headers: { Host: `127.0.0.1:${port}`, ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
          reusedSocket: req.reusedSocket,
          socket: req.socket,
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout for ${method} ${path}`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function getServerConnections(server) {
  return new Promise((resolve, reject) => {
    server.getConnections((err, count) => (err ? reject(err) : resolve(count)));
  });
}

async function waitFor(fn, { timeoutMs = 2000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (await fn()) return;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

function decodeChunkedBody(buf, start) {
  const parts = [];
  let pos = start;
  while (true) {
    const lineEnd = buf.indexOf('\r\n', pos);
    if (lineEnd === -1) return null;
    const sizeText = buf.subarray(pos, lineEnd).toString('ascii').split(';')[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(sizeText)) {
      throw new Error(`Invalid chunk size line: ${JSON.stringify(sizeText)}`);
    }
    const size = parseInt(sizeText, 16);
    pos = lineEnd + 2;
    if (size === 0) {
      if (buf.length < pos + 2) return null;
      assert.equal(buf.subarray(pos, pos + 2).toString('ascii'), '\r\n', 'chunk terminator CRLF');
      return { body: Buffer.concat(parts), nextOffset: pos + 2 };
    }
    if (buf.length < pos + size + 2) return null;
    parts.push(buf.subarray(pos, pos + size));
    assert.equal(buf.subarray(pos + size, pos + size + 2).toString('ascii'), '\r\n', 'chunk data CRLF');
    pos += size + 2;
  }
}

function tryParseHttpResponse(buf) {
  const headerEnd = buf.indexOf('\r\n\r\n');
  if (headerEnd === -1) return null;
  const headerLines = buf.subarray(0, headerEnd).toString('latin1').split('\r\n');
  const statusMatch = /^HTTP\/1\.1 (\d{3})\b/.exec(headerLines[0]);
  if (!statusMatch) throw new Error(`Malformed HTTP status line: ${JSON.stringify(headerLines[0])}`);
  const status = Number(statusMatch[1]);
  const headers = Object.create(null);
  for (let i = 1; i < headerLines.length; i++) {
    const colon = headerLines[i].indexOf(':');
    assert.ok(colon > 0, `Malformed header line: ${JSON.stringify(headerLines[i])}`);
    const key = headerLines[i].slice(0, colon).trim().toLowerCase();
    const val = headerLines[i].slice(colon + 1).trim();
    headers[key] = headers[key] === undefined ? val : `${headers[key]}, ${val}`;
  }
  const bodyStart = headerEnd + 4;
  const transfer = headers['transfer-encoding']?.toLowerCase() ?? '';
  if (transfer.includes('chunked')) {
    const decoded = decodeChunkedBody(buf, bodyStart);
    if (!decoded) return null;
    return { response: { status, headers, body: decoded.body }, rest: buf.subarray(decoded.nextOffset) };
  }
  const contentLength = headers['content-length'] !== undefined ? Number(headers['content-length']) : 0;
  assert.ok(Number.isInteger(contentLength) && contentLength >= 0, `Invalid Content-Length: ${headers['content-length']}`);
  if (buf.length < bodyStart + contentLength) return null;
  return {
    response: { status, headers, body: buf.subarray(bodyStart, bodyStart + contentLength) },
    rest: buf.subarray(bodyStart + contentLength),
  };
}

function createRawClient(t, port) {
  const socket = createConnection({ host: '127.0.0.1', port });
  t.after(() => { if (!socket.destroyed) socket.destroy(); });
  let buffer = Buffer.alloc(0);
  let closed = false;
  let failure = null;
  const waiters = [];

  const drain = () => {
    while (waiters.length > 0) {
      let parsed;
      try {
        parsed = tryParseHttpResponse(buffer);
      } catch (err) {
        while (waiters.length > 0) waiters.shift().reject(err);
        return;
      }
      if (!parsed) break;
      buffer = parsed.rest;
      waiters.shift().resolve(parsed.response);
    }
    if (failure) {
      while (waiters.length > 0) waiters.shift().reject(failure);
    } else if (closed) {
      while (waiters.length > 0) waiters.shift().reject(new Error('Socket closed before response completed'));
    }
  };

  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    drain();
  });
  socket.on('error', err => {
    failure = err;
    drain();
  });
  socket.on('close', () => {
    closed = true;
    drain();
  });

  const nextResponse = () => new Promise((resolve, reject) => {
    waiters.push({ resolve, reject });
    drain();
  });

  return {
    socket,
    async ready() {
      if (socket.connecting) await once(socket, 'connect');
    },
    send(rawRequest) {
      socket.write(rawRequest);
    },
    nextResponse,
    async request(method, path, host, extraHeaders = {}) {
      const lines = [`${method} ${path} HTTP/1.1`, `Host: ${host}`, 'Connection: keep-alive'];
      for (const [k, v] of Object.entries(extraHeaders)) lines.push(`${k}: ${v}`);
      this.send(`${lines.join('\r\n')}\r\n\r\n`);
      return nextResponse();
    },
  };
}

function buildRouteChecks(f, host) {
  const assertJsonContentType = (res, label) => {
    assert.match(String(res.headers['content-type']), /^application\/json\b/, `${label}: Content-Type`);
    return JSON.parse(res.body.toString('utf8'));
  };

  return [
    {
      label: 'GET /api/target',
      method: 'GET',
      path: '/api/target',
      verify(res) {
        assert.equal(res.status, 200);
        assertLegacyHeaders(res.headers, this.label);
        const body = assertJsonContentType(res, this.label);
        assert.deepEqual(body, { ...DEFAULT_TARGET, native: '/native/' });
      },
    },
    {
      label: 'GET /',
      method: 'GET',
      path: '/',
      verify(res) {
        assert.equal(res.status, 200);
        assertLegacyHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
        assert.deepEqual(res.body, INDEX_HTML);
      },
    },
    {
      label: 'GET /style.css',
      method: 'GET',
      path: '/style.css',
      verify(res) {
        assert.equal(res.status, 200);
        assertLegacyHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/css');
        assert.deepEqual(res.body, STYLE_CSS);
      },
    },
    {
      label: 'GET /client.js',
      method: 'GET',
      path: '/client.js',
      verify(res) {
        assert.equal(res.status, 200);
        assertLegacyHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/javascript');
        assert.deepEqual(res.body, CLIENT_JS);
      },
    },
    {
      label: 'GET /native/status.json',
      method: 'GET',
      path: '/native/status.json',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        const body = assertJsonContentType(res, this.label);
        assert.equal(body.ready, true);
        assert.equal(body.edition, 'historical');
        assert.equal(body.entry, 'SwgClient.mjs');
        assert.equal(body.archivesConfigured, true);
        assert.equal(body.udp, `ws://${host}/udp`);
        assert.equal('bootId' in body, false, 'status.json must not expose bootId');
      },
    },
    {
      label: 'GET /native/config.json',
      method: 'GET',
      path: '/native/config.json',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        const body = assertJsonContentType(res, this.label);
        assert.equal(body.ready, true);
        assert.equal(body.edition, 'historical');
        assert.equal(body.archives, true);
        assert.equal(body.udp, `ws://${host}/udp`);
        assert.match(String(body.bootId), /^[0-9a-f]{32}$/);
      },
    },
    {
      label: 'GET /native/native-boot.mjs',
      method: 'GET',
      path: '/native/native-boot.mjs',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/javascript');
        assert.deepEqual(res.body, NATIVE_BOOT_MJS);
      },
    },
    {
      label: 'GET /native/SwgClient.mjs',
      method: 'GET',
      path: '/native/SwgClient.mjs',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/javascript');
        assert.deepEqual(res.body, f.clientMjs);
      },
    },
    {
      label: 'GET /native/SwgClient.wasm',
      method: 'GET',
      path: '/native/SwgClient.wasm',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'application/wasm');
        assert.equal(res.body.length, f.wasm.length);
        assert.equal(sha256(res.body), f.wasmDigest);
      },
    },
    {
      label: 'GET /native/cfg/client.cfg',
      method: 'GET',
      path: '/native/cfg/client.cfg',
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
        assert.deepEqual(res.body, f.clientCfg);
      },
    },
    {
      label: 'GET /native/archive/manifest',
      method: 'GET',
      path: '/native/archive/manifest',
      headers: ARCHIVE_HEADER,
      verify(res) {
        assert.equal(res.status, 200);
        assertNativeHeaders(res.headers, this.label);
        const body = assertJsonContentType(res, this.label);
        assert.equal(body.version, 1);
        assert.equal(body.edition, 'historical');
        assert.equal(body.files.length, 1);
        assert.equal(body.files[0].name, 'sku0_client.toc');
        assert.equal(body.files[0].bytes, f.toc.length);
        assert.match(body.files[0].id, /^[0-9a-f]{32}$/);
      },
    },
    {
      label: 'GET /native/boot.mjs (404)',
      method: 'GET',
      path: '/native/boot.mjs',
      verify(res) {
        assert.equal(res.status, 404);
        assertNativeHeaders(res.headers, this.label);
        assert.deepEqual(assertJsonContentType(res, this.label), { error: 'missing' });
      },
    },
    {
      label: 'GET /missing-legacy (404)',
      method: 'GET',
      path: '/missing-legacy',
      verify(res) {
        assert.equal(res.status, 404);
        assertLegacyHeaders(res.headers, this.label);
        assert.deepEqual(assertJsonContentType(res, this.label), { error: 'missing' });
      },
    },
    {
      label: 'POST /native/status.json (405)',
      method: 'POST',
      path: '/native/status.json',
      verify(res) {
        assert.equal(res.status, 405);
        assertNativeHeaders(res.headers, this.label);
        assert.deepEqual(assertJsonContentType(res, this.label), { error: 'method' });
      },
    },
    {
      label: 'DELETE /native/config.json (405)',
      method: 'DELETE',
      path: '/native/config.json',
      verify(res) {
        assert.equal(res.status, 405);
        assertNativeHeaders(res.headers, this.label);
        assert.deepEqual(assertJsonContentType(res, this.label), { error: 'method' });
      },
    },
    {
      label: 'PUT /api/target (404)',
      method: 'PUT',
      path: '/api/target',
      verify(res) {
        assert.equal(res.status, 404);
        assertLegacyHeaders(res.headers, this.label);
        assert.deepEqual(assertJsonContentType(res, this.label), { error: 'missing' });
      },
    },
  ];
}

function readFdCount() {
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

function readMatchingFdCount(suffix) {
  try {
    let count = 0;
    for (const fd of readdirSync('/proc/self/fd')) {
      try {
        if (readlinkSync(`/proc/self/fd/${fd}`).endsWith(suffix)) count++;
      } catch {
        // Ignore transient fds closed during inspection.
      }
    }
    return count;
  } catch {
    return null;
  }
}

function readActiveHandleCount() {
  if (typeof process.getActiveResourcesInfo === 'function') {
    return process.getActiveResourcesInfo().length;
  }
  return null;
}

function trackUnhandled(t) {
  const errors = [];
  const onException = err => errors.push({ kind: 'uncaughtException', err });
  const onRejection = err => errors.push({ kind: 'unhandledRejection', err });
  process.on('uncaughtException', onException);
  process.on('unhandledRejection', onRejection);
  t.after(() => {
    process.removeListener('uncaughtException', onException);
    process.removeListener('unhandledRejection', onRejection);
  });
  return errors;
}

test('single keep-alive socket alternates legacy and /native/* with strict COOP/COEP isolation', async t => {
  const f = makeFixture(t);
  const { port, host } = await startGateway(t, f);
  const agent = createKeepAliveAgent(t, { maxSockets: 1, maxFreeSockets: 1 });
  const byLabel = new Map(buildRouteChecks(f, host).map(c => [c.label, c]));

  const sequence = [
    'GET /native/status.json',
    'GET /api/target',
    'GET /native/config.json',
    'GET /',
    'GET /native/native-boot.mjs',
    'GET /style.css',
    'GET /native/SwgClient.wasm',
    'GET /client.js',
    'GET /native/archive/manifest',
    'GET /missing-legacy (404)',
    'POST /native/status.json (405)',
    'GET /api/target',
    'GET /native/boot.mjs (404)',
    'GET /style.css',
    'GET /native/cfg/client.cfg',
    'PUT /api/target (404)',
  ];

  let reusedCount = 0;
  let total = 0;
  let firstBootId = null;
  const seenSockets = new Set();

  for (let round = 0; round < 3; round++) {
    for (const label of sequence) {
      const check = byLabel.get(label);
      const res = await httpGet(port, check.path, { method: check.method, headers: check.headers, agent });
      seenSockets.add(res.socket);
      if (total > 0) assert.equal(res.reusedSocket, true, `req #${total} (${label}) must reuse single keep-alive socket`);
      if (res.reusedSocket) reusedCount++;
      check.verify(res);
      if (label === 'GET /native/config.json') {
        const parsed = JSON.parse(res.body.toString('utf8'));
        if (firstBootId === null) firstBootId = parsed.bootId;
        else assert.equal(parsed.bootId, firstBootId, 'bootId stays stable across unchanged keep-alive requests');
      }
      total++;
    }
  }

  // Also ensure a 403 foreign-Host error on /native/* never leaks COOP/COEP onto the next legacy request.
  const foreignNative = await httpGet(port, '/native/status.json', {
    agent,
    headers: { Host: 'evil.example' },
  });
  seenSockets.add(foreignNative.socket);
  assert.equal(foreignNative.status, 403);
  assertNativeHeaders(foreignNative.headers, 'foreign Host /native/status.json');
  assert.equal(foreignNative.reusedSocket, true);
  reusedCount++;

  const afterForeign = await httpGet(port, '/api/target', { agent });
  seenSockets.add(afterForeign.socket);
  assert.equal(afterForeign.status, 200);
  assertLegacyHeaders(afterForeign.headers, 'GET /api/target after foreign-Host /native/status.json');
  assert.equal(afterForeign.reusedSocket, true);
  reusedCount++;

  assert.equal(seenSockets.size, 1, 'all requests shared exactly one loopback TCP socket');
  assert.equal(reusedCount, total + 1, 'every request after the first reused the same socket');
});

test('raw loopback TCP socket handles sequential reuse and HTTP/1.1 pipelining without header or body bleed', async t => {
  const f = makeFixture(t, { wasmBytes: 16 * 1024 });
  const { port, host } = await startGateway(t, f);
  const byLabel = new Map(buildRouteChecks(f, host).map(c => [c.label, c]));
  const client = createRawClient(t, port);
  await client.ready();

  // Sequential keep-alive reuse mixing chunked legacy responses and Content-Length /native/* responses.
  const seqLabels = [
    'GET /native/config.json',
    'GET /api/target',
    'GET /native/archive/manifest',
    'GET /',
    'GET /native/native-boot.mjs',
    'GET /style.css',
    'GET /native/SwgClient.wasm',
    'GET /missing-legacy (404)',
    'GET /native/boot.mjs (404)',
    'GET /api/target',
    'POST /native/status.json (405)',
    'GET /client.js',
  ];

  for (const label of seqLabels) {
    const check = byLabel.get(label);
    const res = await client.request(check.method, check.path, host, check.headers);
    check.verify(res);
  }

  // Pipelined HTTP/1.1 burst: write 12 back-to-back requests on one TCP socket before reading responses.
  const pipeLabels = [
    'GET /native/status.json',
    'GET /api/target',
    'GET /native/native-boot.mjs',
    'GET /style.css',
    'GET /native/SwgClient.wasm',
    'GET /missing-legacy (404)',
    'GET /native/archive/manifest',
    'GET /',
    'DELETE /native/config.json (405)',
    'GET /api/target',
    'GET /native/boot.mjs (404)',
    'GET /client.js',
  ];

  const payload = pipeLabels.map(label => {
    const check = byLabel.get(label);
    const lines = [`${check.method} ${check.path} HTTP/1.1`, `Host: ${host}`, 'Connection: keep-alive'];
    for (const [k, v] of Object.entries(check.headers ?? {})) lines.push(`${k}: ${v}`);
    return `${lines.join('\r\n')}\r\n\r\n`;
  }).join('');
  client.send(payload);

  for (const label of pipeLabels) {
    const res = await client.nextResponse();
    byLabel.get(label).verify(res);
  }

  client.socket.end();
});

test('concurrent burst of 40 mixed GET/404/405 requests preserves 100% status, MIME, headers, and body integrity', async t => {
  const f = makeFixture(t, { wasmBytes: 128 * 1024 });
  const { port, host } = await startGateway(t, f);
  const agent = createKeepAliveAgent(t, { maxSockets: 40, maxFreeSockets: 40 });
  const checks = buildRouteChecks(f, host);

  // Prime archive catalog to obtain an opaque archive id for concurrent 206 Range requests.
  const manifestRes = await httpGet(port, '/native/archive/manifest', { agent, headers: ARCHIVE_HEADER });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  const archiveId = manifest.files[0].id;

  const rangeCheck = {
    label: 'GET /native/archive/<id> 206',
    method: 'GET',
    path: `/native/archive/${archiveId}`,
    headers: { ...ARCHIVE_HEADER, Range: 'bytes=16-143' },
    verify(res) {
      assert.equal(res.status, 206);
      assertNativeHeaders(res.headers, this.label);
      assert.equal(res.headers['content-type'], 'application/octet-stream');
      assert.equal(res.headers['content-range'], `bytes 16-143/${f.toc.length}`);
      assert.deepEqual(res.body, f.toc.subarray(16, 144));
    },
  };

  const pool = [...checks, rangeCheck];
  const tasks = [];
  for (let i = 0; i < 40; i++) {
    const check = pool[i % pool.length];
    tasks.push((async () => {
      const res = await httpGet(port, check.path, { method: check.method, headers: check.headers, agent });
      check.verify(res);
      return { idx: i, label: check.label, status: res.status };
    })());
  }

  const results = await Promise.all(tasks);
  assert.equal(results.length, 40);

  // Verify bootId consistency across all concurrent /native/config.json responses in a second burst.
  const cfgBurst = await Promise.all(
    Array.from({ length: 16 }, () => httpGet(port, '/native/config.json', { agent }))
  );
  const bootIds = new Set(cfgBurst.map(res => {
    assert.equal(res.status, 200);
    assertNativeHeaders(res.headers, 'concurrent /native/config.json');
    return JSON.parse(res.body.toString('utf8')).bootId;
  }));
  assert.equal(bootIds.size, 1, 'concurrent /native/config.json requests share one bootId');
});

test('mid-request TCP RST/destroy and half-closed FIN sockets keep server alive with zero unhandled errors', async t => {
  const unhandled = trackUnhandled(t);
  const f = makeFixture(t, { wasmBytes: 2 * 1024 * 1024 });
  const { server, port, host } = await startGateway(t, f);

  const waitConnected = socket => once(socket, 'connect');

  // 1) Incomplete request headers followed by abrupt TCP RST.
  for (let i = 0; i < 6; i++) {
    const s = createConnection({ host: '127.0.0.1', port });
    s.on('error', () => {});
    await waitConnected(s);
    s.write(`GET /native/status.json HTTP/1.1\r\nHost: ${host}\r\nX-Partial: ${i}`);
    s.resetAndDestroy();
  }

  // 2) Incomplete request line followed by half-closed FIN.
  for (let i = 0; i < 6; i++) {
    const s = createConnection({ host: '127.0.0.1', port });
    s.on('error', () => {});
    s.resume();
    await waitConnected(s);
    s.write(`GET /api/tar`);
    s.end();
  }

  // 3) Mid-body POST upload aborted via TCP RST and half-closed FIN.
  for (let i = 0; i < 4; i++) {
    const rst = createConnection({ host: '127.0.0.1', port });
    rst.on('error', () => {});
    await waitConnected(rst);
    rst.write(
      `POST /api/game-files HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://${host}\r\n` +
      'Content-Type: application/json\r\nContent-Length: 1024\r\n\r\n{"action":"stat'
    );
    rst.resetAndDestroy();

    const fin = createConnection({ host: '127.0.0.1', port });
    fin.on('error', () => {});
    fin.resume();
    await waitConnected(fin);
    fin.write(
      `POST /api/enter HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://${host}\r\n` +
      'Content-Type: application/json\r\nContent-Length: 1024\r\n\r\n{"id":"1"'
    );
    fin.end();
  }

  // 4) Complete GET followed immediately by client half-close FIN before reading body.
  for (let i = 0; i < 6; i++) {
    const s = createConnection({ host: '127.0.0.1', port });
    s.on('error', () => {});
    s.resume();
    await waitConnected(s);
    s.write(`GET /native/SwgClient.wasm HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n\r\n`);
    s.end();
  }

  // 5) Mid-response abort: destroy socket right after receiving first bytes of a 2 MiB wasm stream.
  for (let i = 0; i < 12; i++) {
    const s = createConnection({ host: '127.0.0.1', port });
    await new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      s.on('error', finish);
      s.on('close', finish);
      s.once('data', () => {
        s.resetAndDestroy();
        finish();
      });
      s.on('connect', () => {
        s.write(`GET /native/SwgClient.wasm HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n\r\n`);
      });
    });
  }

  // Allow aborted server-side sockets/streams to settle.
  await waitFor(async () => (await getServerConnections(server)) === 0, { label: 'aborted connections to settle' });

  // Verify server liveness and strict header isolation on every core route afterward.
  const agent = createKeepAliveAgent(t, { maxSockets: 4 });
  const byLabel = new Map(buildRouteChecks(f, host).map(c => [c.label, c]));
  for (const label of [
    'GET /api/target',
    'GET /native/status.json',
    'GET /native/config.json',
    'GET /native/native-boot.mjs',
    'GET /native/archive/manifest',
    'GET /native/SwgClient.wasm',
    'GET /',
  ]) {
    const check = byLabel.get(label);
    const res = await httpGet(port, check.path, { headers: check.headers, agent });
    check.verify(res);
  }

  agent.destroy();
  await waitFor(async () => (await getServerConnections(server)) === 0, { label: 'connections to close after agent.destroy()' });
  assert.equal(await getServerConnections(server), 0, 'all aborted and finished connections closed');
  assert.deepEqual(unhandled, [], 'zero uncaught exceptions or unhandled rejections');
});

test('repeated mixed bursts and partial-header aborts remain bounded in open handles, fds, and memory', async t => {
  const unhandled = trackUnhandled(t);
  const f = makeFixture(t, { wasmBytes: 128 * 1024 });
  const { server, port, host } = await startGateway(t, f);
  const checks = buildRouteChecks(f, host);

  const runBurstWave = async waveSize => {
    const agent = new Agent({ keepAlive: true, maxSockets: 20, maxFreeSockets: 20 });
    try {
      await Promise.all(
        Array.from({ length: waveSize }, (_, i) => {
          const check = checks[i % checks.length];
          return httpGet(port, check.path, { method: check.method, headers: check.headers, agent })
            .then(res => check.verify(res));
        })
      );
    } finally {
      agent.destroy();
    }
  };

  const runPartialAbortWave = async count => {
    for (let i = 0; i < count; i++) {
      const rst = createConnection({ host: '127.0.0.1', port });
      rst.on('error', () => {});
      await once(rst, 'connect');
      rst.write(`GET /native/status.json HTTP/1.1\r\nHost: ${host}\r\nX-Wave: ${i}`);
      rst.resetAndDestroy();

      const fin = createConnection({ host: '127.0.0.1', port });
      fin.on('error', () => {});
      fin.resume();
      await once(fin, 'connect');
      fin.write('GET /api/tar');
      fin.end();
    }
  };

  // Warmup wave to stabilize V8 caches, JIT, and fs read buffers.
  await runBurstWave(24);
  await runPartialAbortWave(2);
  await waitFor(async () => (await getServerConnections(server)) === 0, { label: 'warmup connections to settle' });
  if (typeof globalThis.gc === 'function') globalThis.gc();

  const baseFds = readFdCount();
  const baseHandles = readActiveHandleCount();
  const baseHeap = process.memoryUsage().heapUsed;
  const baseRss = process.memoryUsage().rss;

  const waves = 10;
  for (let w = 0; w < waves; w++) {
    await runBurstWave(32);
    await runPartialAbortWave(2);
  }

  await waitFor(async () => (await getServerConnections(server)) === 0, { label: 'wave connections to settle' });
  if (typeof globalThis.gc === 'function') globalThis.gc();

  const endFds = readFdCount();
  const endHandles = readActiveHandleCount();
  const endHeap = process.memoryUsage().heapUsed;
  const endRss = process.memoryUsage().rss;

  assert.equal(await getServerConnections(server), 0, 'zero dangling server connections after waves');
  assert.deepEqual(unhandled, [], 'zero uncaught exceptions or unhandled rejections');

  if (baseFds !== null && endFds !== null) {
    const fdDelta = endFds - baseFds;
    assert.ok(
      fdDelta <= 6,
      `open fd leak detected across ${waves} waves: baseline=${baseFds}, after=${endFds} (delta=${fdDelta})`
    );
  }
  if (baseHandles !== null && endHandles !== null) {
    const handleDelta = endHandles - baseHandles;
    assert.ok(
      handleDelta <= 8,
      `active handle leak detected across ${waves} waves: baseline=${baseHandles}, after=${endHandles} (delta=${handleDelta})`
    );
  }

  const heapGrowthMb = (endHeap - baseHeap) / (1024 * 1024);
  const rssGrowthMb = (endRss - baseRss) / (1024 * 1024);
  assert.ok(heapGrowthMb < 64, `heapUsed grew too much: ${heapGrowthMb.toFixed(2)} MiB`);
  assert.ok(rssGrowthMb < 128, `rss grew too much: ${rssGrowthMb.toFixed(2)} MiB`);
});

test(
  'aborted mid-stream /native/SwgClient.wasm downloads close their fs.ReadStream fd',
  { skip: process.platform === 'darwin' && 'macOS has no /proc/self/fd' },
  async t => {
    const f = makeFixture(t, { wasmBytes: 256 * 1024 });
    const { port, host } = await startGateway(t, f);

    const before = readMatchingFdCount('SwgClient.wasm');
    assert.notEqual(before, null, '/proc/self/fd must be readable on Linux to verify fd cleanup');

    const aborts = 8;
    for (let i = 0; i < aborts; i++) {
      const s = createConnection({ host: '127.0.0.1', port });
      await new Promise(resolve => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            resolve();
          }
        };
        s.on('error', finish);
        s.on('close', finish);
        s.once('data', () => {
          s.resetAndDestroy();
          finish();
        });
        s.on('connect', () => {
          s.write(`GET /native/SwgClient.wasm HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n\r\n`);
        });
      });
    }

    await waitFor(() => readMatchingFdCount('SwgClient.wasm') === before, { label: 'SwgClient.wasm fds to close' });
    const after = readMatchingFdCount('SwgClient.wasm');
    assert.equal(after - before, 0, `leaked ${after - before} SwgClient.wasm fd(s) after ${aborts} aborted streams`);
  }
);
