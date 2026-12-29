import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const VALID_WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ=='; // RFC 6455 section 1.3 vector
const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];
const NON_RELAY_PATHS = [
  '/',
  '/native/',
  '/native/status.json',
  '/api/target',
  '/udp2',
  '/UDP',
  '/udp/extra',
];
const NON_WS_UPGRADES = ['h2c', 'TLS/1.2'];
const EMPTY_UPGRADES = ['', '   '];

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, list) {
  return list[randInt(rng, 0, list.length - 1)];
}

function countOpenFds() {
  if (!existsSync('/proc/self/fd')) return null;
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

function countActiveUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPSocketWrap' || name === 'UDPWrap').length;
}

function makeNativeFixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), 'swg-upgrade-edge-'));
  writeFileSync(join(dir, 'SwgClient.mjs'), 'export {};\n');
  writeFileSync(join(dir, 'indices.json'), JSON.stringify([{
    name: 'a.tre',
    role: 'stock',
    priority: 0,
    bytes: 36,
    head: 36,
    sha256: '0'.repeat(64),
  }]));
  return dir;
}

function makeStubGame() {
  return {
    async status() {
      return { ready: false, folder: null, edition: 'historical' };
    },
    close() {},
  };
}

function trackProcessErrors() {
  const errors = [];
  const onUncaught = err => errors.push({ type: 'uncaughtException', message: String(err?.message ?? err) });
  const onRejected = err => errors.push({ type: 'unhandledRejection', message: String(err?.message ?? err) });
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejected);
  return {
    errors,
    assertNone() {
      assert.deepEqual(errors, [], `unexpected process errors: ${JSON.stringify(errors)}`);
    },
    dispose() {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejected);
    },
  };
}

async function startGateway() {
  const appDir = makeNativeFixtureDir();
  const game = makeStubGame();
  const server = gateway(
    { host: '', port: '' },
    game,
    { native: { appDir } },
  );
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    server,
    port,
    local: `127.0.0.1:${port}`,
    appDir,
    async close() {
      if (server.listening) {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
      }
      if (appDir) rmSync(appDir, { recursive: true, force: true });
    },
  };
}

function getConnections(server) {
  return new Promise(resolve => server.getConnections((err, count) => resolve(err ? -1 : count)));
}

async function waitForConnectionsZero(server, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const count = await getConnections(server);
    if (count === 0) return 0;
    if (Date.now() >= deadline) return count;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function decodeChunkedBody(raw) {
  const chunks = [];
  let offset = 0;
  for (;;) {
    const lineEnd = raw.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;
    const sizeText = raw.subarray(offset, lineEnd).toString('latin1').split(';')[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(sizeText)) return null;
    const size = parseInt(sizeText, 16);
    offset = lineEnd + 2;
    if (size === 0) {
      if (raw.length < offset + 2) return null;
      if (raw[offset] === 0x0d && raw[offset + 1] === 0x0a) {
        return { body: Buffer.concat(chunks), endOffset: offset + 2 };
      }
      const trailerEnd = raw.indexOf('\r\n\r\n', offset);
      if (trailerEnd === -1) return null;
      return { body: Buffer.concat(chunks), endOffset: trailerEnd + 4 };
    }
    if (raw.length < offset + size + 2) return null;
    chunks.push(raw.subarray(offset, offset + size));
    offset += size + 2;
  }
}

function parseHeadAndBody(raw, eofReached) {
  const headEnd = raw.indexOf('\r\n\r\n');
  if (headEnd === -1) return null;
  const headerText = raw.subarray(0, headEnd).toString('latin1');
  const lines = headerText.split('\r\n');
  const statusLine = lines[0] ?? '';
  const statusMatch = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(statusLine);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  const headers = new Map();
  const rawHeaders = [];
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(':');
    if (colon === -1) continue;
    const name = lines[i].slice(0, colon).trim().toLowerCase();
    const value = lines[i].slice(colon + 1).trim();
    rawHeaders.push([name, value]);
    if (!headers.has(name)) headers.set(name, value);
    else headers.set(name, `${headers.get(name)}, ${value}`);
  }
  const rest = raw.subarray(headEnd + 4);
  const te = headers.get('transfer-encoding')?.toLowerCase() ?? '';
  if (te.includes('chunked')) {
    const decoded = decodeChunkedBody(rest);
    if (!decoded) return null;
    return {
      status,
      statusLine,
      headers,
      rawHeaders,
      headerText,
      body: decoded.body,
      consumedBytes: headEnd + 4 + decoded.endOffset,
    };
  }
  if (headers.has('content-length')) {
    const len = Number(headers.get('content-length'));
    if (!Number.isInteger(len) || len < 0 || rest.length < len) return null;
    return {
      status,
      statusLine,
      headers,
      rawHeaders,
      headerText,
      body: rest.subarray(0, len),
      consumedBytes: headEnd + 4 + len,
    };
  }
  if (!eofReached && status !== 101 && status !== 204 && status !== 304) return null;
  return {
    status,
    statusLine,
    headers,
    rawHeaders,
    headerText,
    body: rest,
    consumedBytes: raw.length,
  };
}

function buildRequest(method, path, headerLines) {
  return Buffer.from([`${method} ${path} HTTP/1.1`, ...headerLines].join('\r\n') + '\r\n\r\n', 'latin1');
}

function writeWithChunks(socket, payload, chunkSize = 0) {
  if (!chunkSize || chunkSize >= payload.length) {
    socket.write(payload);
    return;
  }
  for (let i = 0; i < payload.length; i += chunkSize) {
    socket.write(payload.subarray(i, Math.min(i + chunkSize, payload.length)));
  }
}

function rawExchange(port, method, path, headerLines, {
  expectClose = true,
  chunkSize = 0,
  timeoutMs = 2500,
} = {}) {
  const payload = buildRequest(method, path, headerLines);
  const start = Date.now();
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let errorCode = null;
    let settled = false;
    let parsed = null;
    const finish = (timedOut, closed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!closed) socket.destroy();
      resolve({
        timedOut,
        closed,
        errorCode,
        elapsedMs: Date.now() - start,
        raw: buf,
        ...(parsed ?? {
          status: null,
          statusLine: '',
          headers: new Map(),
          rawHeaders: [],
          headerText: buf.toString('latin1'),
          body: Buffer.alloc(0),
        }),
      });
    };
    const timer = setTimeout(() => finish(true, false), timeoutMs);
    socket.on('error', err => {
      errorCode = err.code ?? String(err);
    });
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (!expectClose) {
        parsed = parseHeadAndBody(buf, false);
        if (parsed) finish(false, false);
      }
    });
    socket.on('close', () => {
      parsed = parseHeadAndBody(buf, true);
      finish(false, true);
    });
    socket.on('connect', () => {
      writeWithChunks(socket, payload, chunkSize);
    });
  });
}

function openKeepAliveSocket(port) {
  const socket = connect(port, '127.0.0.1');
  let buffer = Buffer.alloc(0);
  let closed = false;
  let errorCode = null;
  let notify = null;
  const wake = () => {
    if (notify) {
      const fn = notify;
      notify = null;
      fn();
    }
  };
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    wake();
  });
  socket.on('error', err => {
    errorCode = err.code ?? String(err);
    wake();
  });
  socket.on('close', () => {
    closed = true;
    wake();
  });
  const ready = new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  return {
    ready,
    socket,
    isClosed: () => closed,
    async request(method, path, headerLines, { chunkSize = 0, timeoutMs = 2500 } = {}) {
      await ready;
      const payload = buildRequest(method, path, headerLines);
      writeWithChunks(socket, payload, chunkSize);
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const parsed = parseHeadAndBody(buffer, closed);
        if (parsed) {
          buffer = buffer.subarray(parsed.consumedBytes);
          return { ...parsed, timedOut: false, closed, errorCode };
        }
        if (closed) {
          return {
            timedOut: false,
            closed: true,
            errorCode,
            status: null,
            statusLine: '',
            headers: new Map(),
            rawHeaders: [],
            headerText: buffer.toString('latin1'),
            body: Buffer.alloc(0),
          };
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          return {
            timedOut: true,
            closed,
            errorCode,
            status: null,
            statusLine: '',
            headers: new Map(),
            rawHeaders: [],
            headerText: buffer.toString('latin1'),
            body: Buffer.alloc(0),
          };
        }
        await new Promise(resolve => {
          const timer = setTimeout(() => {
            if (notify === done) notify = null;
            resolve();
          }, remaining);
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          notify = done;
        });
      }
    },
    async close() {
      if (closed) return;
      socket.end();
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          socket.destroy();
          resolve();
        }, 500);
        socket.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

function assertNoLeakage(res, appDir, canary = null) {
  const combined = `${res.headerText}\n${res.body.toString('utf8')}`;
  const forbidden = [
    'TypeError',
    'ReferenceError',
    'SyntaxError',
    'RangeError',
    'ECONNRESET',
    'ENOENT',
    'file://',
    'indices.json',
    '\n    at ',
  ];
  if (appDir) forbidden.push(appDir);
  if (canary) forbidden.push(canary);
  for (const token of forbidden) {
    assert.equal(combined.includes(token), false, `unexpected leak token ${JSON.stringify(token)} in response`);
  }
}

function assertNativeHeaders(res, local) {
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes(`ws://${local}`), `native CSP missing ws://${local}`);
  assert.ok(csp.includes("'wasm-unsafe-eval'"), 'native CSP missing wasm-unsafe-eval');
  assert.equal(res.headers.has('sec-websocket-accept'), false);
}

function assertLegacyHeaders(res) {
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('cross-origin-opener-policy'), undefined);
  assert.equal(res.headers.get('cross-origin-embedder-policy'), undefined);
  assert.equal(res.headers.has('sec-websocket-accept'), false);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes("default-src 'self'"), 'legacy CSP mismatch');
}

function assertUdpStatsSchema(stats) {
  assert.deepEqual(Object.keys(stats).sort(), STAT_KEYS);
  for (const key of STAT_KEYS) {
    assert.equal(typeof stats[key], 'number');
    assert.ok(Number.isSafeInteger(stats[key]) && stats[key] >= 0, `invalid stat ${key}=${stats[key]}`);
    assert.equal(Object.is(stats[key], -0), false);
  }
}

async function fetchStats(port, local) {
  const res = await rawExchange(port, 'GET', '/native/udp-stats.json', [
    `Host: ${local}`,
    'Connection: close',
  ]);
  assert.equal(res.timedOut, false);
  assert.equal(res.status, 200);
  assertNativeHeaders(res, local);
  const parsed = JSON.parse(res.body.toString('utf8'));
  assertUdpStatsSchema(parsed);
  return parsed;
}

function makeCloseFrame(code = 1000) {
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  const masked = Buffer.from([payload[0] ^ mask[0], payload[1] ^ mask[1]]);
  return Buffer.concat([Buffer.from([0x88, 0x82]), mask, masked]);
}

function assertServerAliveJson(res, expected, label) {
  assert.equal(res.timedOut, false, `${label}: timed out`);
  assert.equal(res.status, 200, `${label}: status ${res.status}`);
  assert.deepEqual(JSON.parse(res.body.toString('utf8')), expected, `${label}: JSON mismatch`);
}

// Note on F5-270 items intentionally NOT crashed in-process against current HEAD:
// - Malformed upgrade request-target (e.g. GET http://[::bad) throws uncaught TypeError in HEAD.
// - Sending TCP RST immediately after pre-upgrade reject() triggers uncaught ECONNRESET in HEAD.
// - Bare TCP FIN on an established /udp WebSocket leaks activeSessions/UDP socket in HEAD.
// Those crash/leak regressions are tracked separately by F5-258 / F5-270; this suite avoids
// crashing HEAD and accepts either HEAD's reason phrase or F5-270's accurate reason phrases.

test('non-relay paths and non-websocket upgrade values reject cleanly without hanging', async () => {
  const guard = trackProcessErrors();
  const srv = await startGateway();
  try {
    const upgradeValues = ['websocket', ...NON_WS_UPGRADES];
    const connHeaders = ['Upgrade', 'keep-alive, Upgrade'];

    for (const path of NON_RELAY_PATHS) {
      for (const upgrade of upgradeValues) {
        for (const conn of connHeaders) {
          const canary = `canary-${path}-${upgrade}-${conn}`;
          const res = await rawExchange(srv.port, 'GET', path, [
            `Host: ${srv.local}`,
            `Origin: http://${srv.local}`,
            `Connection: ${conn}`,
            `Upgrade: ${upgrade}`,
            `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
            'Sec-WebSocket-Version: 13',
            `X-Probe-Canary: ${canary}`,
          ]);
          const label = `${path} [${conn} | Upgrade: ${upgrade}]`;
          assert.equal(res.timedOut, false, `${label}: hung`);
          assert.equal(res.closed, true, `${label}: socket stayed open`);
          assert.equal(res.errorCode, null, `${label}: unexpected socket error ${res.errorCode}`);
          assert.equal(res.status, 404, `${label}: expected 404, got ${res.statusLine}`);
          assert.equal(res.headers.get('connection')?.toLowerCase(), 'close', `${label}: expected Connection: close`);
          assert.equal(res.headers.has('sec-websocket-accept'), false, `${label}: leaked Sec-WebSocket-Accept`);
          assert.equal(res.headers.has('cross-origin-opener-policy'), false, `${label}: leaked COOP`);
          assert.equal(res.body.length, 0, `${label}: expected empty body`);
          assertNoLeakage(res, srv.appDir, canary);
        }
      }
    }

    // Valid /udp path with non-websocket upgrade tokens must return 400 (never 101).
    for (const upgrade of [...NON_WS_UPGRADES, 'websocket, h2c', 'WebSocket2', 'ws']) {
      for (const conn of connHeaders) {
        const res = await rawExchange(srv.port, 'GET', '/udp', [
          `Host: ${srv.local}`,
          `Origin: http://${srv.local}`,
          `Connection: ${conn}`,
          `Upgrade: ${upgrade}`,
          `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
          'Sec-WebSocket-Version: 13',
        ]);
        const label = `/udp [${conn} | Upgrade: ${upgrade}]`;
        assert.equal(res.timedOut, false, `${label}: hung`);
        assert.equal(res.closed, true, `${label}: socket stayed open`);
        assert.equal(res.errorCode, null, `${label}: socket error ${res.errorCode}`);
        assert.equal(res.status, 400, `${label}: expected 400, got ${res.statusLine}`);
        assert.equal(res.headers.get('connection')?.toLowerCase(), 'close', `${label}: expected Connection: close`);
        assert.equal(res.headers.has('sec-websocket-accept'), false, `${label}: leaked Sec-WebSocket-Accept`);
        assert.equal(res.body.length, 0, `${label}: expected empty body`);
        assertNoLeakage(res, srv.appDir);
      }
    }

    // Disallowed methods carrying Upgrade headers on non-relay and /udp routes reject without hanging.
    for (const [method, path, expected] of [
      ['POST', '/api/target', 404],
      ['HEAD', '/native/status.json', 404],
      ['OPTIONS', '/udp2', 404],
      ['TRACE', '/udp', 400],
    ]) {
      const res = await rawExchange(srv.port, method, path, [
        `Host: ${srv.local}`,
        `Origin: http://${srv.local}`,
        'Connection: keep-alive, Upgrade',
        `Upgrade: ${method === 'TRACE' ? 'h2c' : 'websocket'}`,
        `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
        'Sec-WebSocket-Version: 13',
      ]);
      assert.equal(res.timedOut, false, `${method} ${path}: hung`);
      assert.equal(res.closed, true, `${method} ${path}: stayed open`);
      assert.equal(res.status, expected, `${method} ${path}: got ${res.statusLine}`);
      assert.notEqual(res.status, 101);
      assertNoLeakage(res, srv.appDir);
    }

    // 404/400 rejections must never increment rejectedOrigins or leak sessions.
    const stats = await fetchStats(srv.port, srv.local);
    assert.deepEqual(stats, {
      activeSessions: 0,
      packetsIn: 0,
      packetsOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      droppedPackets: 0,
      rejectedOrigins: 0,
    });

    // Server remains live for legacy and native GET routes.
    const targetRes = await rawExchange(srv.port, 'GET', '/api/target', [`Host: ${srv.local}`, 'Connection: close']);
    assertServerAliveJson(targetRes, { host: '', port: '', native: '/native/' }, 'liveness /api/target');
    assertLegacyHeaders(targetRes);

    const statusRes = await rawExchange(srv.port, 'GET', '/native/status.json', [`Host: ${srv.local}`, 'Connection: close']);
    assert.equal(statusRes.status, 200);
    assertNativeHeaders(statusRes, srv.local);
    assert.equal(JSON.parse(statusRes.body.toString('utf8')).udp, `ws://${srv.local}/udp`);
    guard.assertNone();
  } finally {
    await srv.close();
    guard.dispose();
  }
});

test('Connection: keep-alive, Upgrade with empty Upgrade stays normal HTTP without bleed', async () => {
  const guard = trackProcessErrors();
  const srv = await startGateway();
  const client = openKeepAliveSocket(srv.port);
  try {
    await client.ready;
    const expectedStatus = new Map([
      ['/', 200],
      ['/native/', 200],
      ['/native/status.json', 200],
      ['/api/target', 200],
      ['/udp', 404],
      ['/udp2', 404],
      ['/UDP', 404],
      ['/udp/extra', 404],
    ]);

    for (const [path, wanted] of expectedStatus.entries()) {
      for (const emptyVal of EMPTY_UPGRADES) {
        const canary = `empty-upg-${path}-${emptyVal.length}`;
        const res = await client.request('GET', path, [
          `Host: ${srv.local}`,
          `Origin: http://${srv.local}`,
          'Connection: keep-alive, Upgrade',
          `Upgrade:${emptyVal}`,
          `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
          'Sec-WebSocket-Version: 13',
          `X-Probe-Canary: ${canary}`,
        ]);
        const label = `${path} [empty Upgrade len=${emptyVal.length}]`;
        assert.equal(res.timedOut, false, `${label}: hung`);
        assert.equal(res.closed, false, `${label}: unexpectedly closed keep-alive socket`);
        assert.equal(res.status, wanted, `${label}: expected ${wanted}, got ${res.statusLine}`);
        assert.notEqual(res.status, 101);
        assert.equal(res.headers.has('sec-websocket-accept'), false, `${label}: leaked accept header`);
        if (path.startsWith('/native/')) assertNativeHeaders(res, srv.local);
        else assertLegacyHeaders(res);
        assertNoLeakage(res, srv.appDir, canary);

        if (path === '/api/target') {
          assert.deepEqual(JSON.parse(res.body.toString('utf8')), { host: '', port: '', native: '/native/' });
        } else if (path === '/native/status.json') {
          const info = JSON.parse(res.body.toString('utf8'));
          assert.equal(info.ready, false);
          assert.equal(info.udp, `ws://${srv.local}/udp`);
        } else if (wanted === 404) {
          assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' });
        }
      }
    }

    // Connection: keep-alive, Upgrade with omitted Upgrade header also behaves as normal HTTP.
    const noUpgradeRes = await client.request('GET', '/api/target', [
      `Host: ${srv.local}`,
      'Connection: keep-alive, Upgrade',
    ]);
    assertServerAliveJson(noUpgradeRes, { host: '', port: '', native: '/native/' }, 'omitted Upgrade header');
    assertLegacyHeaders(noUpgradeRes);

    // Follow-up normal GET on the same keep-alive socket has zero header or body bleed.
    const followUp = await client.request('GET', '/native/status.json', [`Host: ${srv.local}`]);
    assert.equal(followUp.timedOut, false);
    assert.equal(followUp.status, 200);
    assertNativeHeaders(followUp, srv.local);
    assert.equal(JSON.parse(followUp.body.toString('utf8')).ready, false);

    // Mixed-case header names and missing Sec-WebSocket-Key on /udp fail closed with 400.
    const missingKey = await rawExchange(srv.port, 'GET', '/udp', [
      `Host: ${srv.local}`,
      `Origin: http://${srv.local}`,
      'cOnNeCtIoN: keep-alive, upgrade',
      'uPgRaDe: WeBsOcKeT',
    ]);
    assert.equal(missingKey.timedOut, false);
    assert.equal(missingKey.closed, true);
    assert.equal(missingKey.status, 400);
    assertNoLeakage(missingKey, srv.appDir);

    // Duplicate Upgrade header lines (first websocket, second h2c) fail closed with 400.
    const dupUpgrade = await rawExchange(srv.port, 'GET', '/udp', [
      `Host: ${srv.local}`,
      `Origin: http://${srv.local}`,
      'Connection: keep-alive, Upgrade',
      'Upgrade: websocket',
      'Upgrade: h2c',
      `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
      'Sec-WebSocket-Version: 13',
    ]);
    assert.equal(dupUpgrade.timedOut, false);
    assert.equal(dupUpgrade.closed, true);
    assert.equal(dupUpgrade.status, 400);
    assertNoLeakage(dupUpgrade, srv.appDir);

    const stats = await fetchStats(srv.port, srv.local);
    assert.equal(stats.activeSessions, 0);
    assert.equal(stats.rejectedOrigins, 0);
    guard.assertNone();
  } finally {
    await client.close();
    await srv.close();
    guard.dispose();
  }
});

test('Mulberry32 interleaved GETs and rejected upgrades show zero header or socket bleed', async () => {
  const guard = trackProcessErrors();
  const rng = mulberry32(0xf5282a11);

  // Phase A: normal gateway with native routes and UDP relay attached.
  const srv = await startGateway();
  let expectedRejectedOrigins = 0;
  try {
    const tasks = [];
    for (let i = 0; i < 48; i++) {
      const kind = i % 6;
      const chunkSize = randInt(rng, 1, 13);
      const canary = `bleed-norm-${i}-${randInt(rng, 1000, 9999)}`;

      if (kind === 0) {
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', '/api/target', [
            `Host: ${srv.local}`,
            'Connection: close',
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assertServerAliveJson(res, { host: '', port: '', native: '/native/' }, `norm[${i}] /api/target`);
          assertLegacyHeaders(res);
          assertNoLeakage(res, srv.appDir, canary);
        })());
      } else if (kind === 1) {
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', '/native/status.json', [
            `Host: ${srv.local}`,
            'Connection: close',
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assert.equal(res.timedOut, false, `norm[${i}] status timed out`);
          assert.equal(res.status, 200, `norm[${i}] status=${res.status}`);
          assertNativeHeaders(res, srv.local);
          const body = JSON.parse(res.body.toString('utf8'));
          assert.equal(body.ready, false);
          assert.equal(body.udp, `ws://${srv.local}/udp`);
          assertNoLeakage(res, srv.appDir, canary);
        })());
      } else if (kind === 2) {
        const path = pick(rng, NON_RELAY_PATHS);
        const upgrade = pick(rng, ['websocket', ...NON_WS_UPGRADES]);
        const conn = pick(rng, ['Upgrade', 'keep-alive, Upgrade']);
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', path, [
            `Host: ${srv.local}`,
            `Origin: http://${srv.local}`,
            `Connection: ${conn}`,
            `Upgrade: ${upgrade}`,
            `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
            'Sec-WebSocket-Version: 13',
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assert.equal(res.timedOut, false, `norm[${i}] ${path} hung`);
          assert.equal(res.closed, true, `norm[${i}] ${path} stayed open`);
          assert.equal(res.status, 404, `norm[${i}] ${path} expected 404`);
          assert.equal(res.body.length, 0);
          assert.equal(res.headers.has('sec-websocket-accept'), false);
          assert.equal(res.headers.has('cross-origin-opener-policy'), false);
          assertNoLeakage(res, srv.appDir, canary);
        })());
      } else if (kind === 3) {
        const upgrade = pick(rng, NON_WS_UPGRADES);
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', '/udp', [
            `Host: ${srv.local}`,
            `Origin: http://${srv.local}`,
            'Connection: keep-alive, Upgrade',
            `Upgrade: ${upgrade}`,
            `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
            'Sec-WebSocket-Version: 13',
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assert.equal(res.timedOut, false, `norm[${i}] /udp ${upgrade} hung`);
          assert.equal(res.closed, true, `norm[${i}] /udp ${upgrade} stayed open`);
          assert.equal(res.status, 400, `norm[${i}] /udp ${upgrade} expected 400`);
          assert.equal(res.body.length, 0);
          assertNoLeakage(res, srv.appDir, canary);
        })());
      } else if (kind === 4) {
        expectedRejectedOrigins++;
        const badOrigin = pick(rng, ['http://127.0.0.2', 'http://evil.example', 'null', `https://${srv.local}`]);
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', '/udp', [
            `Host: ${srv.local}`,
            `Origin: ${badOrigin}`,
            'Connection: Upgrade',
            'Upgrade: websocket',
            `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
            'Sec-WebSocket-Version: 13',
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assert.equal(res.timedOut, false, `norm[${i}] 403 hung`);
          assert.equal(res.closed, true, `norm[${i}] 403 stayed open`);
          assert.equal(res.status, 403, `norm[${i}] expected 403`);
          assert.equal(res.body.length, 0);
          assertNoLeakage(res, srv.appDir, canary);
        })());
      } else {
        const emptyVal = pick(rng, EMPTY_UPGRADES);
        const path = pick(rng, ['/api/target', '/native/status.json', '/udp2']);
        tasks.push((async () => {
          const res = await rawExchange(srv.port, 'GET', path, [
            `Host: ${srv.local}`,
            `Origin: http://${srv.local}`,
            'Connection: close, Upgrade',
            `Upgrade:${emptyVal}`,
            `X-Probe-Canary: ${canary}`,
          ], { chunkSize });
          assert.equal(res.timedOut, false, `norm[${i}] empty upgrade hung`);
          if (path === '/udp2') {
            assert.equal(res.status, 404);
            assertLegacyHeaders(res);
          } else if (path === '/api/target') {
            assertServerAliveJson(res, { host: '', port: '', native: '/native/' }, `norm[${i}] empty /api/target`);
            assertLegacyHeaders(res);
          } else {
            assert.equal(res.status, 200);
            assertNativeHeaders(res, srv.local);
            assert.equal(JSON.parse(res.body.toString('utf8')).ready, false);
          }
          assertNoLeakage(res, srv.appDir, canary);
        })());
      }
    }

    await Promise.all(tasks);
    const stats = await fetchStats(srv.port, srv.local);
    assert.deepEqual(stats, {
      activeSessions: 0,
      packetsIn: 0,
      packetsOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      droppedPackets: 0,
      rejectedOrigins: expectedRejectedOrigins,
    });
  } finally {
    await srv.close();
  }

  try {
    guard.assertNone();
  } finally {
    guard.dispose();
  }
});

test('rejected upgrades do not disrupt keep-alive alternation or valid /udp WebSocket handshake', async () => {
  const guard = trackProcessErrors();
  const srv = await startGateway();
  const ka = openKeepAliveSocket(srv.port);
  try {
    // Reject several upgrades first across paths and upgrade values.
    for (const [path, upgrade, expected] of [
      ['/udp2', 'websocket', 404],
      ['/UDP', 'websocket', 404],
      ['/udp/extra', 'websocket', 404],
      ['/udp', 'h2c', 400],
      ['/udp', 'TLS/1.2', 400],
      ['/native/status.json', 'websocket', 404],
    ]) {
      const r = await rawExchange(srv.port, 'GET', path, [
        `Host: ${srv.local}`,
        `Origin: http://${srv.local}`,
        'Connection: keep-alive, Upgrade',
        `Upgrade: ${upgrade}`,
        `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
        'Sec-WebSocket-Version: 13',
      ]);
      assert.equal(r.status, expected);
      assert.equal(r.closed, true);
    }

    // Alternate legacy and native GETs on one persistent TCP socket.
    await ka.ready;
    for (let round = 0; round < 5; round++) {
      const t = await ka.request('GET', '/api/target', [`Host: ${srv.local}`]);
      assertServerAliveJson(t, { host: '', port: '', native: '/native/' }, `ka round ${round} target`);
      assertLegacyHeaders(t);

      const s = await ka.request('GET', '/native/status.json', [`Host: ${srv.local}`]);
      assert.equal(s.timedOut, false);
      assert.equal(s.status, 200);
      assertNativeHeaders(s, srv.local);
      assert.equal(JSON.parse(s.body.toString('utf8')).ready, false);
    }

    // Perform a valid WebSocket upgrade on /udp and close cleanly with RFC 6455 Close(1000).
    const expectedAccept = createHash('sha1').update(VALID_WS_KEY + WS_GUID).digest('base64');
    await new Promise((resolve, reject) => {
      const sock = connect(srv.port, '127.0.0.1');
      let buf = Buffer.alloc(0);
      let upgraded = false;
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('valid /udp upgrade timed out'));
      }, 2500);
      sock.on('error', err => {
        clearTimeout(timer);
        reject(err);
      });
      sock.on('data', async chunk => {
        if (upgraded) return;
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        upgraded = true;
        try {
          const head = buf.subarray(0, end).toString('latin1');
          assert.ok(head.startsWith('HTTP/1.1 101 '), `expected 101, got ${head.split('\r\n')[0]}`);
          const match = /Sec-WebSocket-Accept:\s*(\S+)/i.exec(head);
          assert.equal(match?.[1], expectedAccept, 'Sec-WebSocket-Accept mismatch');
          const midStats = await fetchStats(srv.port, srv.local);
          assert.equal(midStats.activeSessions, 1);
          sock.write(makeCloseFrame(1000));
        } catch (err) {
          clearTimeout(timer);
          sock.destroy();
          reject(err);
        }
      });
      sock.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
      sock.on('connect', () => {
        sock.write(buildRequest('GET', '/udp', [
          `Host: ${srv.local}`,
          `Origin: http://${srv.local}`,
          'Connection: keep-alive, Upgrade',
          'Upgrade: websocket',
          `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
          'Sec-WebSocket-Version: 13',
        ]));
      });
    });

    const afterStats = await fetchStats(srv.port, srv.local);
    assert.equal(afterStats.activeSessions, 0);
    assert.equal(afterStats.rejectedOrigins, 0);
    guard.assertNone();
  } finally {
    await ka.close();
    await srv.close();
    guard.dispose();
  }
});

test('post-rejection socket teardown and FD stability stay within after - before <= 2', async () => {
  const guard = trackProcessErrors();

  // Normal server FD and UDP handle stability across 60 concurrent rejected upgrades.
  const srv = await startGateway();
  try {
    // Warm up lazy runtime FDs before baseline.
    await rawExchange(srv.port, 'GET', '/api/target', [`Host: ${srv.local}`, 'Connection: close']);
    await rawExchange(srv.port, 'GET', '/native/status.json', [`Host: ${srv.local}`, 'Connection: close']);
    await rawExchange(srv.port, 'GET', '/udp2', [
      `Host: ${srv.local}`,
      `Origin: http://${srv.local}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
      'Sec-WebSocket-Version: 13',
    ]);
    await waitForConnectionsZero(srv.server);

    const fdBefore = countOpenFds();
    const udpBefore = countActiveUdpHandles();
    let expected403 = 0;

    for (let wave = 0; wave < 6; wave++) {
      const batch = [];
      for (let slot = 0; slot < 10; slot++) {
        const idx = wave * 10 + slot;
        const mode = idx % 10;
        let path;
        let upgrade;
        let origin = `http://${srv.local}`;
        let conn = 'keep-alive, Upgrade';
        let expected;
        if (mode < NON_RELAY_PATHS.length) {
          path = NON_RELAY_PATHS[mode];
          upgrade = mode % 2 === 0 ? 'websocket' : NON_WS_UPGRADES[mode % NON_WS_UPGRADES.length];
          expected = 404;
        } else if (mode === 7) {
          path = '/udp';
          upgrade = 'h2c';
          expected = 400;
        } else if (mode === 8) {
          path = '/udp';
          upgrade = 'TLS/1.2';
          expected = 400;
        } else {
          path = '/udp';
          upgrade = 'websocket';
          origin = 'http://127.0.0.2';
          expected = 403;
          expected403++;
        }
        batch.push((async () => {
          const res = await rawExchange(srv.port, 'GET', path, [
            `Host: ${srv.local}`,
            `Origin: ${origin}`,
            `Connection: ${conn}`,
            `Upgrade: ${upgrade}`,
            `Sec-WebSocket-Key: ${VALID_WS_KEY}`,
            'Sec-WebSocket-Version: 13',
          ], { timeoutMs: 2000 });
          assert.equal(res.timedOut, false, `wave ${wave} slot ${slot}: hung`);
          assert.equal(res.closed, true, `wave ${wave} slot ${slot}: socket did not close`);
          assert.equal(res.status, expected, `wave ${wave} slot ${slot}: got ${res.statusLine}`);
        })());
      }
      await Promise.all(batch);
    }

    const remaining = await waitForConnectionsZero(srv.server);
    assert.equal(remaining, 0, `expected 0 open server connections, got ${remaining}`);

    const stats = await fetchStats(srv.port, srv.local);
    assert.equal(stats.activeSessions, 0);
    assert.equal(stats.rejectedOrigins, expected403);
    assert.equal(stats.packetsIn, 0);
    assert.equal(stats.packetsOut, 0);

    const remainingAfterStats = await waitForConnectionsZero(srv.server);
    assert.equal(remainingAfterStats, 0);

    const fdAfter = countOpenFds();
    const udpAfter = countActiveUdpHandles();
    if (fdBefore !== null && fdAfter !== null) {
      assert.ok(fdAfter - fdBefore <= 2, `FD leak detected: before=${fdBefore} after=${fdAfter}`);
    }
    if (udpBefore !== null && udpAfter !== null) {
      assert.equal(udpAfter, udpBefore, `UDP handle leak detected: before=${udpBefore} after=${udpAfter}`);
    }
  } finally {
    await srv.close();
  }

  try {
    guard.assertNone();
  } finally {
    guard.dispose();
  }
});
