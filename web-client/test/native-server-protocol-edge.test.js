import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { nativeHeaders } from '../lib/native-app.js';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = join(REPO_ROOT, 'public');
const INDEX_HTML = readFileSync(join(PUBLIC_DIR, 'index.html'));
const STYLE_CSS = readFileSync(join(PUBLIC_DIR, 'style.css'));
const NATIVE_HTML = readFileSync(join(PUBLIC_DIR, 'native', 'index.html'));

const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const ARCHIVE_HDR = 'X-SWG-Archive: range-v1';
const GATEWAY_CSP =
  "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function getHeader(headers, name) {
  const val = headers[name.toLowerCase()];
  return Array.isArray(val) ? val.join(', ') : val;
}

function decodeChunkedBuffer(buf, start) {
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
      if (buf.subarray(pos, pos + 2).toString('ascii') !== '\r\n') {
        throw new Error('Missing chunk terminator CRLF');
      }
      return { body: Buffer.concat(parts), nextOffset: pos + 2 };
    }
    if (buf.length < pos + size + 2) return null;
    parts.push(buf.subarray(pos, pos + size));
    if (buf.subarray(pos + size, pos + size + 2).toString('ascii') !== '\r\n') {
      throw new Error('Missing chunk data CRLF');
    }
    pos += size + 2;
  }
}

function parseRawResponse(buf, { expectEmptyBody = false, eof = false } = {}) {
  if (buf.length === 0) {
    if (!eof) return null;
    return { parsed: false, version: '', status: 0, headers: {}, body: Buffer.alloc(0), rawBody: Buffer.alloc(0), raw: '' };
  }
  let offset = 0;
  let interim100 = false;
  while (true) {
    const sep = buf.indexOf('\r\n\r\n', offset);
    if (sep === -1) {
      if (!eof) return null;
      return {
        parsed: false,
        version: '',
        status: 0,
        headers: {},
        body: Buffer.alloc(0),
        rawBody: buf.subarray(offset),
        raw: buf.toString('latin1'),
        interim100,
      };
    }
    const head = buf.subarray(offset, sep).toString('latin1');
    const lines = head.split('\r\n');
    const m = /^(HTTP\/1\.[01]) (\d{3})\b/.exec(lines[0] ?? '');
    if (!m) {
      return {
        parsed: false,
        version: '',
        status: 0,
        headers: {},
        body: Buffer.alloc(0),
        rawBody: buf.subarray(sep + 4),
        raw: buf.toString('latin1'),
        interim100,
      };
    }
    const version = m[1];
    const status = Number(m[2]);
    if (status === 100 && !eof) {
      interim100 = true;
      offset = sep + 4;
      continue;
    }
    if (status === 100 && buf.indexOf('HTTP/1.', sep + 4) !== -1) {
      interim100 = true;
      offset = sep + 4;
      continue;
    }
    const headers = Object.create(null);
    for (let i = 1; i < lines.length; i++) {
      const colon = lines[i].indexOf(':');
      if (colon <= 0) continue;
      const key = lines[i].slice(0, colon).trim().toLowerCase();
      const val = lines[i].slice(colon + 1).trim();
      if (key in headers) {
        headers[key] = Array.isArray(headers[key]) ? [...headers[key], val] : [headers[key], val];
      } else {
        headers[key] = val;
      }
    }
    const bodyStart = sep + 4;
    if (expectEmptyBody || status === 204 || status === 304) {
      return {
        parsed: true,
        version,
        status,
        headers,
        body: buf.subarray(bodyStart),
        rawBody: buf.subarray(bodyStart),
        raw: buf.toString('latin1'),
        nextOffset: buf.length,
        interim100,
      };
    }
    const te = String(getHeader(headers, 'transfer-encoding') ?? '').toLowerCase();
    if (te.includes('chunked')) {
      const decoded = decodeChunkedBuffer(buf, bodyStart);
      if (!decoded) {
        if (!eof) return null;
        return {
          parsed: true,
          version,
          status,
          headers,
          body: buf.subarray(bodyStart),
          rawBody: buf.subarray(bodyStart),
          raw: buf.toString('latin1'),
          truncated: true,
          interim100,
        };
      }
      return {
        parsed: true,
        version,
        status,
        headers,
        body: decoded.body,
        rawBody: buf.subarray(bodyStart, decoded.nextOffset),
        raw: buf.toString('latin1'),
        nextOffset: decoded.nextOffset,
        interim100,
      };
    }
    const clRaw = getHeader(headers, 'content-length');
    if (clRaw !== undefined) {
      const cl = Number(clRaw);
      if (Number.isInteger(cl) && cl >= 0) {
        if (buf.length < bodyStart + cl && !eof) return null;
        const end = Math.min(buf.length, bodyStart + cl);
        return {
          parsed: true,
          version,
          status,
          headers,
          body: buf.subarray(bodyStart, end),
          rawBody: buf.subarray(bodyStart, end),
          raw: buf.toString('latin1'),
          nextOffset: end,
          interim100,
        };
      }
    }
    if (!eof) return null;
    return {
      parsed: true,
      version,
      status,
      headers,
      body: buf.subarray(bodyStart),
      rawBody: buf.subarray(bodyStart),
      raw: buf.toString('latin1'),
      nextOffset: buf.length,
      interim100,
    };
  }
}

function rawTcpSend(port, payload, { timeoutMs = 2500, expectEmptyBody = false } = {}) {
  return new Promise(resolve => {
    const sock = connect(port, '127.0.0.1');
    const chunks = [];
    let done = false;
    const finish = (err = null) => {
      if (done) return;
      done = true;
      sock.destroy();
      const buf = Buffer.concat(chunks);
      const parsed = parseRawResponse(buf, { expectEmptyBody, eof: true });
      resolve({ ...parsed, err });
    };
    sock.setTimeout(timeoutMs, () => finish(new Error('tcp timeout')));
    sock.on('connect', () => {
      if (Array.isArray(payload)) {
        for (const piece of payload) {
          sock.write(Buffer.isBuffer(piece) ? piece : Buffer.from(piece, 'latin1'));
        }
      } else {
        sock.write(Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'latin1'));
      }
    });
    sock.on('data', chunk => chunks.push(chunk));
    sock.on('end', () => finish(null));
    sock.on('close', () => finish(null));
    sock.on('error', err => finish(err));
  });
}

function createKeepAliveTcpClient(t, port) {
  const sock = connect(port, '127.0.0.1');
  t.after(() => { if (!sock.destroyed) sock.destroy(); });
  let buffer = Buffer.alloc(0);
  let closed = false;
  let failure = null;
  const waiters = [];

  const drain = () => {
    while (waiters.length > 0) {
      const waiter = waiters[0];
      let res;
      try {
        res = parseRawResponse(buffer, { expectEmptyBody: waiter.expectEmptyBody, eof: closed });
      } catch (err) {
        waiters.shift().reject(err);
        continue;
      }
      if (!res) break;
      waiters.shift();
      if (res.nextOffset !== undefined) buffer = buffer.subarray(res.nextOffset);
      else buffer = Buffer.alloc(0);
      waiter.resolve(res);
    }
    if (failure) {
      while (waiters.length > 0) waiters.shift().reject(failure);
    } else if (closed && waiters.length > 0) {
      while (waiters.length > 0) {
        waiters.shift().reject(new Error('Socket closed before response completed'));
      }
    }
  };

  sock.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    drain();
  });
  sock.on('error', err => {
    failure = err;
    drain();
  });
  sock.on('close', () => {
    closed = true;
    drain();
  });

  return {
    socket: sock,
    async ready() {
      if (sock.connecting) await once(sock, 'connect');
    },
    async exchange(rawPayload, { expectEmptyBody = false, timeoutMs = 2500 } = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('keep-alive timeout')), timeoutMs);
        waiters.push({
          expectEmptyBody,
          resolve: res => { clearTimeout(timer); resolve(res); },
          reject: err => { clearTimeout(timer); reject(err); },
        });
        sock.write(Buffer.isBuffer(rawPayload) ? rawPayload : Buffer.from(rawPayload, 'latin1'));
        drain();
      });
    },
  };
}

function buildReq(method, target, headerLines = [], body = '', version = 'HTTP/1.1') {
  const head = [`${method} ${target} ${version}`, ...headerLines].join('\r\n');
  if (Buffer.isBuffer(body)) {
    return Buffer.concat([Buffer.from(head + '\r\n\r\n', 'latin1'), body]);
  }
  return Buffer.from(`${head}\r\n\r\n${body}`, 'latin1');
}

function encodeChunked(data, chunkSize = 7, ext = '') {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const parts = [];
  for (let i = 0; i < buf.length; i += chunkSize) {
    const slice = buf.subarray(i, i + chunkSize);
    const suffix = i === 0 && ext ? `;${ext}` : '';
    parts.push(Buffer.from(`${slice.length.toString(16)}${suffix}\r\n`, 'ascii'));
    parts.push(slice);
    parts.push(Buffer.from('\r\n', 'ascii'));
  }
  parts.push(Buffer.from('0\r\n\r\n', 'ascii'));
  return Buffer.concat(parts);
}

function assertNoLeaks(text, label, secrets) {
  assert.doesNotMatch(text, /\n\s+at\s+\S+/, `${label}: stack frame leaked`);
  assert.doesNotMatch(text, /^\s*at\s+\S+\s*\(/m, `${label}: stack line leaked`);
  assert.doesNotMatch(
    text,
    /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|LoginError|Error):\s/,
    `${label}: error class leaked`,
  );
  assert.doesNotMatch(
    text,
    /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|EADDRINUSE|EINVAL|ELOOP)\b/,
    `${label}: errno code leaked`,
  );
  assert.doesNotMatch(
    text,
    /\/(?:home|mnt|tmp|etc|var|usr|opt|root|proc)\/[^\s"'<>]*/,
    `${label}: Unix host path leaked`,
  );
  assert.doesNotMatch(text, /[A-Za-z]:\\/, `${label}: Windows host path leaked`);
  assert.doesNotMatch(text, /file:\/\//i, `${label}: file URL leaked`);
  assert.doesNotMatch(
    text,
    /node:(?:internal|fs|http|net|path|crypto)|server\.js:\d+|native-app\.js:\d+/,
    `${label}: internal source location leaked`,
  );
  for (const s of secrets) {
    if (!s) continue;
    assert.equal(text.includes(s), false, `${label}: leaked secret sentinel`);
  }
}

function assertSanitizedHeaders(headers, label, secrets) {
  assert.equal(getHeader(headers, 'x-powered-by'), undefined, `${label}: X-Powered-By present`);
  assert.equal(getHeader(headers, 'server'), undefined, `${label}: Server header present`);
  for (const [k, v] of Object.entries(headers)) {
    const val = Array.isArray(v) ? v.join('\n') : String(v);
    assertNoLeaks(val, `${label} header[${k}]`, secrets);
  }
}

// MOD-PORT-163: the client build (SwgClient.*) is revalidated by content tag, not no-store.
const APP_FILE_LABEL = /SwgClient|\.worker\.js|\bwasm\b|\.m?js\b/;
function assertFullNativeHeaders(headers, port, label) {
  const expected = nativeHeaders(port);
  if (getHeader(headers, 'etag') !== undefined) {
    assert.match(label, APP_FILE_LABEL, `${label}: ETag only on client build files`);
    expected['Cache-Control'] = 'private, no-cache';
  }
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(getHeader(headers, k), v, `${label}: native header ${k}`);
  }
}

function assertLegacyBaselineHeaders(headers, label) {
  assert.equal(getHeader(headers, 'content-security-policy'), GATEWAY_CSP, `${label}: legacy CSP`);
  assert.equal(getHeader(headers, 'x-content-type-options'), 'nosniff', `${label}: nosniff`);
  assert.equal(getHeader(headers, 'referrer-policy'), 'no-referrer', `${label}: referrer-policy`);
  assert.equal(getHeader(headers, 'cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(getHeader(headers, 'cache-control'), 'no-store', `${label}: cache-control`);
  assert.equal(getHeader(headers, 'cross-origin-opener-policy'), undefined, `${label}: unexpected COOP`);
  assert.equal(getHeader(headers, 'cross-origin-embedder-policy'), undefined, `${label}: unexpected COEP`);
}

function trackUncaught(t) {
  const errors = [];
  const onUncaught = err => errors.push({ kind: 'uncaughtException', err });
  const onReject = err => errors.push({ kind: 'unhandledRejection', err });
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onReject);
  t.after(() => {
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onReject);
  });
  return errors;
}

function makeFixture(t, tag) {
  const root = mkdtempSync(join(tmpdir(), `swg-proto-edge-${tag}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  const clientMjs = Buffer.from('export default function SwgClient() {}\n');
  const wasm = Buffer.alloc(1024, 0x42);
  Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).copy(wasm, 0);
  for (let i = 8; i < wasm.length; i += 64) wasm.writeUInt32LE(i, i);

  const toc = Buffer.alloc(256, 0x54);
  toc.write('TOCS', 0);
  for (let i = 4; i < toc.length; i++) toc[i] = (i * 13) & 0xff;

  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  };

  const clientCfg = Buffer.from('[Client]\nmaxFps=60\n');
  const emptyCfg = Buffer.alloc(0);

  writeFileSync(join(appDir, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(appDir, 'SwgClient.wasm'), wasm);
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify([pin]));
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'client.cfg'), clientCfg);
  writeFileSync(join(gameDir, 'user.cfg'), emptyCfg);

  const userHome = homedir();
  const secrets = [
    root,
    appDir,
    gameDir,
    REPO_ROOT,
    userHome && userHome.length > 1 ? userHome : '',
  ].filter(Boolean);

  return { root, appDir, gameDir, clientMjs, wasm, toc, clientCfg, emptyCfg, secrets };
}

async function startServer(t, fx) {
  const game = {
    status: async () => ({ ready: true, folder: fx.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: { resource: async () => null },
  };
  const server = gateway(DEFAULT_TARGET, game, { native: { appDir: fx.appDir } });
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

test('HTTP method matrix (HEAD/OPTIONS/TRACE/PATCH/DELETE) enforces status, empty HEAD body, and headers', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'methods');
  const { port, host } = await startServer(t, fx);

  const nativeRoutes = [
    '/native',
    '/native/',
    '/native/status.json',
    '/native/config.json',
    '/native/SwgClient.wasm',
    '/native/archive/manifest',
  ];
  const legacyRoutes = [
    '/',
    '/style.css',
    '/api/target',
    '/api/game-files',
    '/missing-legacy',
  ];
  const methods = ['HEAD', 'OPTIONS', 'TRACE', 'PATCH', 'DELETE'];

  for (const method of methods) {
    for (const path of nativeRoutes) {
      const headers = [`Host: ${host}`, 'Connection: close'];
      if (path.startsWith('/native/archive/')) headers.push(ARCHIVE_HDR);
      if (method === 'TRACE') headers.push('X-Trace-Canary: TRACE_ECHO_CHECK_260');
      const res = await rawTcpSend(port, buildReq(method, path, headers), { expectEmptyBody: method === 'HEAD' });

      assert.equal(res.parsed, true, `${method} ${path}: parsed`);
      assert.equal(res.status, 405, `${method} ${path}: status`);
      assertFullNativeHeaders(res.headers, port, `${method} ${path}`);
      assertSanitizedHeaders(res.headers, `${method} ${path}`, fx.secrets);
      assertNoLeaks(res.raw, `${method} ${path}`, fx.secrets);

      // RFC 9110 §15.5.6 requires Allow on 405 listing supported methods.
      assert.equal(res.headers.allow, 'GET', `${method} ${path}: Allow header`);

      assert.equal(res.headers['content-type'], 'application/json', `${method} ${path}: content-type`);
      if (method === 'HEAD') {
        assert.equal(res.rawBody.length, 0, `${method} ${path}: HEAD wire body must be empty`);
        assert.equal(Number(res.headers['content-length']), Buffer.byteLength('{"error":"method"}'), `${method} ${path}: HEAD content-length`);
      } else {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'method' }, `${method} ${path}: body`);
        assert.equal(res.body.toString('utf8').includes('TRACE_ECHO_CHECK_260'), false, `${method} ${path}: no TRACE echo`);
      }
    }

    for (const path of legacyRoutes) {
      const headers = [`Host: ${host}`, 'Connection: close'];
      if (method === 'TRACE') headers.push('X-Trace-Canary: TRACE_ECHO_CHECK_260');
      const res = await rawTcpSend(port, buildReq(method, path, headers), { expectEmptyBody: method === 'HEAD' });

      assert.equal(res.parsed, true, `${method} ${path}: parsed`);
      assert.equal(res.status, 404, `${method} ${path}: status`);
      assertLegacyBaselineHeaders(res.headers, `${method} ${path}`);
      assertSanitizedHeaders(res.headers, `${method} ${path}`, fx.secrets);
      assertNoLeaks(res.raw, `${method} ${path}`, fx.secrets);
      assert.equal(getHeader(res.headers, 'allow'), undefined, `${method} ${path}: no Allow header`);
      assert.equal(res.headers['content-type'], 'application/json', `${method} ${path}: content-type`);
      if (method === 'HEAD') {
        assert.equal(res.rawBody.length, 0, `${method} ${path}: HEAD wire body must be empty`);
      } else {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, `${method} ${path}: body`);
        assert.equal(res.body.toString('utf8').includes('TRACE_ECHO_CHECK_260'), false, `${method} ${path}: no TRACE echo`);
      }
    }
  }

  // OPTIONS * fails closed with 404 and legacy baseline headers.
  const optStar = await rawTcpSend(port, buildReq('OPTIONS', '*', [`Host: ${host}`, 'Connection: close']));
  assert.equal(optStar.status, 404, 'OPTIONS *');
  assertLegacyBaselineHeaders(optStar.headers, 'OPTIONS *');
  assertNoLeaks(optStar.raw, 'OPTIONS *', fx.secrets);
  assert.deepEqual(JSON.parse(optStar.body.toString('utf8')), { error: 'missing' });

  // Confirm GET /native redirect still works cleanly after method matrix.
  const redir = await rawTcpSend(port, buildReq('GET', '/native', [`Host: ${host}`, 'Connection: close']));
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.location, '/native/');
  assertFullNativeHeaders(redir.headers, port, 'GET /native');
  assert.deepEqual(uncaught, []);
});

test('CONNECT probes fail closed cleanly without leaks or crashes', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'connect');
  const { port, host } = await startServer(t, fx);

  for (const target of [host, 'evil.example:443', '/native/status.json', '/native/archive/manifest']) {
    const res = await rawTcpSend(
      port,
      buildReq('CONNECT', target, [`Host: ${host}`, ARCHIVE_HDR, 'Connection: close']),
      { timeoutMs: 1000 },
    );
    assert.equal(res.err, null, `CONNECT ${target}: must not hang`);
    assertNoLeaks(res.raw, `CONNECT ${target}`, fx.secrets);
    assert.notEqual(res.status, 200, `CONNECT ${target}: must never establish tunnel`);
    assert.ok(res.status === 0 || res.status === 400 || res.status === 405, `CONNECT ${target}: status ${res.status}`);
  }

  const health = await rawTcpSend(port, buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Connection: close']));
  assert.equal(health.status, 200);
  assertFullNativeHeaders(health.headers, port, 'post-CONNECT /native/status.json');
  assert.deepEqual(uncaught, []);
});

test('Transfer-Encoding: chunked and unexpected Content-Length on GET avoid desync and smuggling', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'get-bodies');
  const { port, host } = await startServer(t, fx);

  const client = createKeepAliveTcpClient(t, port);
  await client.ready();

  // 1) GET /native/* and GET /api/target with Transfer-Encoding: chunked body (empty and non-empty).
  const chunkedCases = [
    ['/native/status.json', [], Buffer.from('0\r\n\r\n')],
    ['/native/config.json', [], encodeChunked('{"unexpected":"chunk"}', 5)],
    ['/native/SwgClient.wasm', [], encodeChunked('ABCD', 2)],
    ['/native/archive/manifest', [ARCHIVE_HDR], encodeChunked('{"x":1}', 3)],
    ['/api/target', [], encodeChunked('ignored-body', 4)],
  ];
  for (const [path, extra, body] of chunkedCases) {
    const res = await client.exchange(
      buildReq('GET', path, [`Host: ${host}`, 'Transfer-Encoding: chunked', 'Connection: keep-alive', ...extra], body),
    );
    assert.equal(res.status, 200, `chunked GET ${path}`);
    assertNoLeaks(res.raw, `chunked GET ${path}`, fx.secrets);
    assertSanitizedHeaders(res.headers, `chunked GET ${path}`, fx.secrets);
    if (path.startsWith('/native/')) assertFullNativeHeaders(res.headers, port, `chunked GET ${path}`);
    else assertLegacyBaselineHeaders(res.headers, `chunked GET ${path}`);

    // Follow-up request on the exact same TCP socket must not desync or bleed headers.
    const follow = await client.exchange(
      buildReq('GET', '/api/target', [`Host: ${host}`, 'Connection: keep-alive']),
    );
    assert.equal(follow.status, 200, `follow-up after chunked GET ${path}`);
    assertLegacyBaselineHeaders(follow.headers, `follow-up after chunked GET ${path}`);
    assert.deepEqual(JSON.parse(follow.body.toString('utf8')), { ...DEFAULT_TARGET, native: '/native/' });
  }

  // 2) GET /native/* with unexpected Content-Length body on keep-alive socket.
  const unexpectedBody = Buffer.from('{"extra":"payload"}');
  for (const path of ['/native/status.json', '/native/SwgClient.wasm', '/api/target']) {
    const res = await client.exchange(
      buildReq(
        'GET',
        path,
        [`Host: ${host}`, `Content-Length: ${unexpectedBody.length}`, 'Connection: keep-alive'],
        unexpectedBody,
      ),
    );
    assert.equal(res.status, 200, `Content-Length GET ${path}`);
    if (path === '/native/SwgClient.wasm') {
      assert.deepEqual(res.body, fx.wasm, 'wasm body integrity intact');
    }
    const follow = await client.exchange(
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Connection: keep-alive']),
    );
    assert.equal(follow.status, 200, `follow-up after Content-Length GET ${path}`);
    assertFullNativeHeaders(follow.headers, port, `follow-up after Content-Length GET ${path}`);
  }
  client.socket.end();

  // 3) Conflicting CL+TE, duplicate Content-Length, malformed Content-Length, and unsupported Transfer-Encoding.
  const smuggleCases = [
    [
      'CL+TE',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Content-Length: 5', 'Transfer-Encoding: chunked', 'Connection: close'], '0\r\n\r\n'),
    ],
    [
      'dup-CL-conflict',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Content-Length: 4', 'Content-Length: 8', 'Connection: close'], '12345678'),
    ],
    [
      'negative-CL',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Content-Length: -1', 'Connection: close']),
    ],
    [
      'alpha-CL',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Content-Length: abc', 'Connection: close']),
    ],
    [
      'TE-gzip',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Transfer-Encoding: gzip', 'Connection: close']),
    ],
    [
      'TE-double-chunked',
      buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Transfer-Encoding: chunked, chunked', 'Connection: close'], '0\r\n\r\n'),
    ],
  ];
  for (const [label, raw] of smuggleCases) {
    const res = await rawTcpSend(port, raw);
    assertNoLeaks(res.raw, label, fx.secrets);
    assert.ok(res.status === 0 || res.status === 400 || res.status === 501, `${label}: expected reject, got ${res.status}`);
  }

  assert.deepEqual(uncaught, []);
});

test('POST /api/target and POST /api/game-files handle chunked, oversized, invalid, non-object, and __proto__ JSON safely', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'post-bodies');
  const { port, host, origin } = await startServer(t, fx);
  const jsonPostHeaders = [`Host: ${host}`, `Origin: ${origin}`, 'Content-Type: application/json'];

  // Confirm clean Object.prototype baseline before tests.
  assert.equal(({}).polluted260, undefined);

  // 1) POST /api/target is not in POST allowlist -> always 404 {error:'missing'} with baseline headers.
  const targetPayloads = [
    ['valid-obj', '{}', false],
    ['chunked-obj', encodeChunked('{"host":"evil.example","port":1}', 7), true],
    ['oversized', 'x'.repeat(4096), false],
    ['invalid-json', '{not-json', false],
    ['non-obj-null', 'null', false],
    ['non-obj-array', '[1,2,3]', false],
    ['proto-pollute', '{"__proto__":{"polluted260":true}}', false],
    ['ctor-pollute', '{"constructor":{"prototype":{"polluted260":true}}}', false],
  ];
  for (const [label, body, chunked] of targetPayloads) {
    const framing = chunked
      ? ['Transfer-Encoding: chunked']
      : [`Content-Length: ${Buffer.byteLength(body)}`];
    const res = await rawTcpSend(port, buildReq('POST', '/api/target', [...jsonPostHeaders, ...framing, 'Connection: close'], body));
    assert.equal(res.status, 404, `POST /api/target (${label}): status`);
    assertLegacyBaselineHeaders(res.headers, `POST /api/target (${label})`);
    assertSanitizedHeaders(res.headers, `POST /api/target (${label})`, fx.secrets);
    assertNoLeaks(res.raw, `POST /api/target (${label})`, fx.secrets);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' });
    assert.equal(({}).polluted260, undefined, `Object.prototype must not be polluted (${label})`);
  }

  // 2) POST /api/game-files exercises readBody(req, 2048).
  // Valid chunked request split across small chunks with a chunk extension.
  const validChunked = await rawTcpSend(
    port,
    buildReq(
      'POST',
      '/api/game-files',
      [...jsonPostHeaders, 'Transfer-Encoding: chunked', 'Connection: close'],
      encodeChunked('{"action":"status"}', 4, 'ext=1'),
    ),
  );
  assert.equal(validChunked.status, 200, 'valid chunked POST /api/game-files');
  assertLegacyBaselineHeaders(validChunked.headers, 'valid chunked POST /api/game-files');
  assert.equal(JSON.parse(validChunked.body.toString('utf8')).ready, true);

  // Exact 2048-byte body succeeds; 2049-byte CL and chunked bodies fail with 400.
  const baseJson = '{"action":"status"}';
  const exact2048 = baseJson + ' '.repeat(2048 - baseJson.length);
  const resExact = await rawTcpSend(
    port,
    buildReq('POST', '/api/game-files', [...jsonPostHeaders, `Content-Length: ${exact2048.length}`, 'Connection: close'], exact2048),
  );
  assert.equal(resExact.status, 200, 'exact 2048-byte body must pass');

  const over2049 = baseJson + ' '.repeat(2049 - baseJson.length);
  for (const [label, framing, payload] of [
    ['CL-2049', `Content-Length: ${over2049.length}`, over2049],
    ['chunked-2049', 'Transfer-Encoding: chunked', encodeChunked(over2049, 256)],
  ]) {
    const res = await rawTcpSend(
      port,
      buildReq('POST', '/api/game-files', [...jsonPostHeaders, framing, 'Connection: close'], payload),
    );
    assert.equal(res.status, 400, `oversized ${label}`);
    assertLegacyBaselineHeaders(res.headers, `oversized ${label}`);
    assertNoLeaks(res.raw, `oversized ${label}`, fx.secrets);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'invalid' });
  }

  // Invalid JSON, non-object JSON, and prototype-polluting JSON keys.
  const badJsonBodies = [
    ['empty', ''],
    ['malformed', '{bad'],
    ['truncated', '{"action":"sta'],
    ['null', 'null'],
    ['array', '[]'],
    ['array-obj', '[{"action":"status"}]'],
    ['string', '"status"'],
    ['number', '42'],
    ['boolean', 'true'],
    ['proto-only', '{"__proto__":{"polluted260":true}}'],
    ['proto-action', '{"__proto__":{"action":"status"}}'],
    ['proto-plus-action', '{"action":"status","__proto__":{"polluted260":true}}'],
    ['proto-edition', '{"action":"edition","__proto__":{"edition":"extra"}}'],
    ['constructor-proto', '{"constructor":{"prototype":{"polluted260":true}}}'],
  ];
  for (const [label, payload] of badJsonBodies) {
    const res = await rawTcpSend(
      port,
      buildReq(
        'POST',
        '/api/game-files',
        [...jsonPostHeaders, `Content-Length: ${Buffer.byteLength(payload)}`, 'Connection: close'],
        payload,
      ),
    );
    assert.equal(res.status, 400, `POST /api/game-files (${label}): status`);
    assertLegacyBaselineHeaders(res.headers, `POST /api/game-files (${label})`);
    assertSanitizedHeaders(res.headers, `POST /api/game-files (${label})`, fx.secrets);
    assertNoLeaks(res.raw, `POST /api/game-files (${label})`, fx.secrets);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'invalid' });
    assert.equal(({}).polluted260, undefined, `Object.prototype must remain clean (${label})`);
    assert.equal(({}).action, undefined, `Object.prototype.action must remain undefined (${label})`);
    assert.equal(({}).edition, undefined, `Object.prototype.edition must remain undefined (${label})`);
  }

  // Malformed chunk size fails closed cleanly.
  const badChunk = await rawTcpSend(
    port,
    buildReq(
      'POST',
      '/api/game-files',
      [...jsonPostHeaders, 'Transfer-Encoding: chunked', 'Connection: close'],
      'ZZ\r\nhello\r\n0\r\n\r\n',
    ),
  );
  assertNoLeaks(badChunk.raw, 'malformed chunk size', fx.secrets);
  assert.ok(badChunk.status === 0 || badChunk.status === 400, `malformed chunk size status ${badChunk.status}`);

  // Content-Type matching edge cases (strict lowercase exact match before ';').
  for (const [label, ct, expected] of [
    ['with-charset', 'application/json; charset=utf-8', 200],
    ['uppercase', 'Application/JSON', 403],
    ['space-before-semi', 'application/json ; charset=utf-8', 403],
  ]) {
    const res = await rawTcpSend(
      port,
      buildReq(
        'POST',
        '/api/game-files',
        [`Host: ${host}`, `Origin: ${origin}`, `Content-Type: ${ct}`, `Content-Length: ${baseJson.length}`, 'Connection: close'],
        baseJson,
      ),
    );
    assert.equal(res.status, expected, `Content-Type ${label}`);
    assertLegacyBaselineHeaders(res.headers, `Content-Type ${label}`);
  }

  assert.deepEqual(uncaught, []);
});

test('HTTP/1.0 without Host and HTTP/1.1 Host-header edge variants enforce strict origin policy', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'host-edges');
  const { port, host } = await startServer(t, fx);

  // 1) HTTP/1.0 without Host header -> 403 {error:'origin'} with proper header set.
  for (const path of ['/native', '/native/', '/native/status.json', '/native/config.json', '/native/SwgClient.wasm', '/native/archive/manifest', '/', '/api/target']) {
    const headers = path.startsWith('/native/archive/') ? [ARCHIVE_HDR] : [];
    const res = await rawTcpSend(port, buildReq('GET', path, headers, '', 'HTTP/1.0'));
    assert.equal(res.status, 403, `HTTP/1.0 no-Host ${path}`);
    assertSanitizedHeaders(res.headers, `HTTP/1.0 no-Host ${path}`, fx.secrets);
    assertNoLeaks(res.raw, `HTTP/1.0 no-Host ${path}`, fx.secrets);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
    if (path === '/native' || path.startsWith('/native/')) {
      assertFullNativeHeaders(res.headers, port, `HTTP/1.0 no-Host ${path}`);
    } else {
      assertLegacyBaselineHeaders(res.headers, `HTTP/1.0 no-Host ${path}`);
    }
  }

  // 2) HTTP/1.0 WITH valid Host succeeds cleanly.
  for (const path of ['/native/status.json', '/api/target']) {
    const res = await rawTcpSend(port, buildReq('GET', path, [`Host: ${host}`], '', 'HTTP/1.0'));
    assert.equal(res.status, 200, `HTTP/1.0 valid Host ${path}`);
    if (path.startsWith('/native/')) assertFullNativeHeaders(res.headers, port, `HTTP/1.0 valid Host ${path}`);
    else assertLegacyBaselineHeaders(res.headers, `HTTP/1.0 valid Host ${path}`);
  }

  // 3) HTTP/1.1 Host-header edge variants.
  const hostVariants = [
    ['trailing-dot', `127.0.0.1.:${port}`, 'Host', 403],
    ['uppercase-localhost', `LOCALHOST:${port}`, 'Host', 403],
    ['uppercase-header-name', host, 'HOST', 200],
    ['mixed-header-name', host, 'hOsT', 200],
    ['ipv6-loopback', `[::1]:${port}`, 'Host', 403],
    ['ipv4-mapped-ipv6', `[::ffff:127.0.0.1]:${port}`, 'Host', 403],
    ['leading-zero-port', `127.0.0.1:0${port}`, 'Host', 403],
    ['missing-port', '127.0.0.1', 'Host', 403],
    ['wrong-port-80', '127.0.0.1:80', 'Host', 403],
    ['userinfo-prefix', `user@127.0.0.1:${port}`, 'Host', 403],
    ['suffix-domain', `${host}.evil.example`, 'Host', 403],
    ['empty-host', '', 'Host', 403],
  ];
  for (const [label, value, headerName, expected] of hostVariants) {
    for (const path of ['/native/status.json', '/api/target']) {
      const res = await rawTcpSend(port, buildReq('GET', path, [`${headerName}: ${value}`, 'Connection: close']));
      assert.equal(res.status, expected, `Host ${label} on ${path}`);
      assertSanitizedHeaders(res.headers, `Host ${label} on ${path}`, fx.secrets);
      assertNoLeaks(res.raw, `Host ${label} on ${path}`, fx.secrets);
      if (path.startsWith('/native/')) assertFullNativeHeaders(res.headers, port, `Host ${label} on ${path}`);
      else assertLegacyBaselineHeaders(res.headers, `Host ${label} on ${path}`);
      if (expected === 403) {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
      }
    }
  }

  assert.deepEqual(uncaught, []);
});

test('multi-range Range headers and zero-byte cfg edges return strict 416 or ignore Range on whole-file routes', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'ranges');
  const { port, host } = await startServer(t, fx);

  // Prime archive catalog to get an opaque archive id.
  const manRes = await rawTcpSend(port, buildReq('GET', '/native/archive/manifest', [`Host: ${host}`, ARCHIVE_HDR, 'Connection: close']));
  assert.equal(manRes.status, 200);
  const manifest = JSON.parse(manRes.body.toString('utf8'));
  const archiveId = manifest.files[0].id;

  const multiRanges = [
    'bytes=0-1,2-3',
    'bytes=0-1, 2-3',
    'bytes=0-0, 2-2, 4-4',
    'bytes=0-1,-2',
    'bytes=0-1, 5-',
    'bytes=1-0',
  ];

  // /native/cfg/client.cfg -> 416 with Content-Range: bytes */<len>.
  for (const range of multiRanges) {
    const res = await rawTcpSend(
      port,
      buildReq('GET', '/native/cfg/client.cfg', [`Host: ${host}`, `Range: ${range}`, 'Connection: close']),
    );
    assert.equal(res.status, 416, `cfg Range=${range}`);
    assert.equal(res.headers['content-range'], `bytes */${fx.clientCfg.length}`);
    assert.equal(res.body.length, 0);
    assertFullNativeHeaders(res.headers, port, `cfg Range=${range}`);
    assertNoLeaks(res.raw, `cfg Range=${range}`, fx.secrets);
  }

  // /native/archive/<id> -> 416 binary with Content-Range: bytes */<len>.
  for (const range of multiRanges) {
    const res = await rawTcpSend(
      port,
      buildReq('GET', `/native/archive/${archiveId}`, [`Host: ${host}`, ARCHIVE_HDR, `Range: ${range}`, 'Connection: close']),
    );
    assert.equal(res.status, 416, `archive Range=${range}`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.headers['content-range'], `bytes */${fx.toc.length}`);
    assert.equal(res.body.length, 0);
    assertFullNativeHeaders(res.headers, port, `archive Range=${range}`);
    assertNoLeaks(res.raw, `archive Range=${range}`, fx.secrets);
  }

  // /native/archive/manifest -> 416 binary on multi-range.
  const manRange = await rawTcpSend(
    port,
    buildReq('GET', '/native/archive/manifest', [`Host: ${host}`, ARCHIVE_HDR, 'Range: bytes=0-1,2-3', 'Connection: close']),
  );
  assert.equal(manRange.status, 416, 'manifest multi-range');
  assert.equal(manRange.headers['content-type'], 'application/octet-stream');
  assert.equal(manRange.body.length, 0);
  assertFullNativeHeaders(manRange.headers, port, 'manifest multi-range');

  // Zero-byte cfg file edge: GET returns 200 empty; any Range returns 416 bytes */0.
  const emptyOk = await rawTcpSend(port, buildReq('GET', '/native/cfg/user.cfg', [`Host: ${host}`, 'Connection: close']));
  assert.equal(emptyOk.status, 200, 'zero-byte user.cfg GET');
  assert.equal(emptyOk.body.length, 0);
  assert.equal(emptyOk.headers['content-length'], '0');
  assertFullNativeHeaders(emptyOk.headers, port, 'zero-byte user.cfg GET');

  for (const range of ['bytes=0-0', 'bytes=0-1,2-3', 'bytes=-1']) {
    const emptyRange = await rawTcpSend(
      port,
      buildReq('GET', '/native/cfg/user.cfg', [`Host: ${host}`, `Range: ${range}`, 'Connection: close']),
    );
    assert.equal(emptyRange.status, 416, `zero-byte user.cfg Range=${range}`);
    assert.equal(emptyRange.headers['content-range'], 'bytes */0');
    assertFullNativeHeaders(emptyRange.headers, port, `zero-byte user.cfg Range=${range}`);
  }

  // Whole-file routes ignore Range and return 200 with full body.
  for (const [path, expectedBody] of [
    ['/native/SwgClient.wasm', fx.wasm],
    ['/style.css', STYLE_CSS],
  ]) {
    for (const range of ['bytes=0-1,2-3', 'bytes=0-3']) {
      const res = await rawTcpSend(port, buildReq('GET', path, [`Host: ${host}`, `Range: ${range}`, 'Connection: close']));
      assert.equal(res.status, 200, `${path} ignores Range=${range}`);
      assert.equal(res.headers['content-range'], undefined);
      assert.deepEqual(res.body, expectedBody);
    }
  }

  assert.deepEqual(uncaught, []);
});

test('If-None-Match, If-Modified-Since, If-Unmodified-Since, and If-Range never yield 304/412 and preserve no-store (client build: tag revalidation only)', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'conditional');
  const { port, host } = await startServer(t, fx);

  const conditionalSets = [
    ['INM-star', ['If-None-Match: *']],
    ['INM-strong', ['If-None-Match: "etag-260"']],
    ['INM-weak', ['If-None-Match: W/"weak-260"']],
    ['INM-multi', ['If-None-Match: "a", W/"b", "c"']],
    ['IMS-future', ['If-Modified-Since: Wed, 21 Oct 2099 07:28:00 GMT']],
    ['IMS-epoch', ['If-Modified-Since: Thu, 01 Jan 1970 00:00:00 GMT']],
    ['IMS-invalid', ['If-Modified-Since: not-a-valid-http-date']],
    ['IUS-epoch', ['If-Unmodified-Since: Thu, 01 Jan 1970 00:00:00 GMT']],
    ['combined', ['If-None-Match: *', 'If-Modified-Since: Wed, 21 Oct 2099 07:28:00 GMT', 'If-Range: "etag-260"']],
  ];

  const routes = [
    ['/native/', [], NATIVE_HTML],
    ['/native/status.json', [], null],
    ['/native/config.json', [], null],
    ['/native/SwgClient.wasm', [], fx.wasm],
    ['/native/cfg/client.cfg', [], fx.clientCfg],
    ['/native/archive/manifest', [ARCHIVE_HDR], null],
    ['/', [], INDEX_HTML],
    ['/style.css', [], STYLE_CSS],
    ['/api/target', [], null],
  ];

  for (const [path, baseHeaders, expectedBuf] of routes) {
    const isNative = path.startsWith('/native/');
    for (const [label, condHeaders] of conditionalSets) {
      const res = await rawTcpSend(
        port,
        buildReq('GET', path, [`Host: ${host}`, ...baseHeaders, ...condHeaders, 'Connection: close']),
      );
      // MOD-PORT-163: the client build carries a content ETag; only a matching If-None-Match
      // ('*' here, since the tags above are made up) answers 304. Dates never do.
      const appFile = path === '/native/SwgClient.wasm';
      const notModified = appFile && condHeaders.some(h => h === 'If-None-Match: *');
      assert.equal(res.status, notModified ? 304 : 200, `${path} (${label}): status`);
      if (appFile) assert.match(String(res.headers.etag), /^"[A-Za-z0-9_-]{43}"$/, `${path} (${label}): content ETag`);
      else assert.equal(res.headers.etag, undefined, `${path} (${label}): no ETag`);
      assert.equal(res.headers['last-modified'], undefined, `${path} (${label}): no Last-Modified`);
      assertSanitizedHeaders(res.headers, `${path} (${label})`, fx.secrets);
      assertNoLeaks(res.raw, `${path} (${label})`, fx.secrets);
      if (isNative) assertFullNativeHeaders(res.headers, port, `${path} (${label})`);
      else assertLegacyBaselineHeaders(res.headers, `${path} (${label})`);
      if (expectedBuf && !notModified) assert.deepEqual(res.body, expectedBuf, `${path} (${label}): full body`);
      if (notModified) assert.equal(res.body.length, 0, `${path} (${label}): 304 has no body`);
    }
  }

  // Range + If-Range on cfg still serves 206 slice cleanly.
  const cfgIfRange = await rawTcpSend(
    port,
    buildReq(
      'GET',
      '/native/cfg/client.cfg',
      [`Host: ${host}`, 'Range: bytes=0-7', 'If-Range: "stale-etag"', 'Connection: close'],
    ),
  );
  assert.equal(cfgIfRange.status, 206, 'cfg Range + If-Range');
  assert.equal(cfgIfRange.headers['content-range'], `bytes 0-7/${fx.clientCfg.length}`);
  assert.deepEqual(cfgIfRange.body, fx.clientCfg.subarray(0, 8));
  assertFullNativeHeaders(cfgIfRange.headers, port, 'cfg Range + If-Range');

  assert.deepEqual(uncaught, []);
});

test('bare LF, obs-fold headers, Expect: 100-continue, and post-suite server liveness', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'framing-liveness');
  const { port, host } = await startServer(t, fx);

  // Bare LF line endings (RFC 9112 §2.2).
  const bareLf = await rawTcpSend(port, `GET /native/status.json HTTP/1.1\nHost: ${host}\nConnection: close\n\n`);
  assertNoLeaks(bareLf.raw, 'bare LF', fx.secrets);
  assert.ok([0, 200, 400].includes(bareLf.status), `bare LF status ${bareLf.status}`);

  // Obsolete header line folding (obs-fold).
  const obsFold = await rawTcpSend(
    port,
    `GET /native/status.json HTTP/1.1\r\nHost: ${host}\r\nX-Fold: a\r\n b\r\nConnection: close\r\n\r\n`,
  );
  assertNoLeaks(obsFold.raw, 'obs-fold', fx.secrets);
  assert.ok([0, 200, 400].includes(obsFold.status), `obs-fold status ${obsFold.status}`);

  // Expect: 100-continue on GET and POST /api/game-files must not hang or leak.
  const expectGet = await rawTcpSend(
    port,
    buildReq('GET', '/native/status.json', [`Host: ${host}`, 'Expect: 100-continue', 'Connection: close']),
    { timeoutMs: 2000 },
  );
  assert.equal(expectGet.err, null, 'Expect: 100-continue GET must not hang');
  assert.equal(expectGet.status, 200);
  assertFullNativeHeaders(expectGet.headers, port, 'Expect: 100-continue GET');

  const expectPostPayload = '{"action":"status"}';
  const expectPost = await rawTcpSend(
    port,
    buildReq(
      'POST',
      '/api/game-files',
      [
        `Host: ${host}`,
        `Origin: http://${host}`,
        'Content-Type: application/json',
        `Content-Length: ${expectPostPayload.length}`,
        'Expect: 100-continue',
        'Connection: close',
      ],
      expectPostPayload,
    ),
    { timeoutMs: 2000 },
  );
  assert.equal(expectPost.err, null, 'Expect: 100-continue POST must not hang');
  assert.equal(expectPost.status, 200);
  assertLegacyBaselineHeaders(expectPost.headers, 'Expect: 100-continue POST');
  assert.equal(JSON.parse(expectPost.body.toString('utf8')).ready, true);

  // Final end-to-end liveness & byte-integrity check across core routes.
  const man = await rawTcpSend(port, buildReq('GET', '/native/archive/manifest', [`Host: ${host}`, ARCHIVE_HDR, 'Connection: close']));
  assert.equal(man.status, 200);
  const archiveId = JSON.parse(man.body.toString('utf8')).files[0].id;

  const arcSlice = await rawTcpSend(
    port,
    buildReq('GET', `/native/archive/${archiveId}`, [`Host: ${host}`, ARCHIVE_HDR, 'Range: bytes=0-31', 'Connection: close']),
  );
  assert.equal(arcSlice.status, 206);
  assert.deepEqual(arcSlice.body, fx.toc.subarray(0, 32));
  assertFullNativeHeaders(arcSlice.headers, port, 'liveness archive slice');

  const wasmRes = await rawTcpSend(port, buildReq('GET', '/native/SwgClient.wasm', [`Host: ${host}`, 'Connection: close']));
  assert.equal(wasmRes.status, 200);
  assert.equal(sha256(wasmRes.body), sha256(fx.wasm));
  assertFullNativeHeaders(wasmRes.headers, port, 'liveness wasm');

  const targetRes = await rawTcpSend(port, buildReq('GET', '/api/target', [`Host: ${host}`, 'Connection: close']));
  assert.equal(targetRes.status, 200);
  assert.deepEqual(JSON.parse(targetRes.body.toString('utf8')), { ...DEFAULT_TARGET, native: '/native/' });
  assertLegacyBaselineHeaders(targetRes.headers, 'liveness /api/target');

  assert.deepEqual(uncaught, []);
});
