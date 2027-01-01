import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createSocket } from 'node:dgram';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp } from '../lib/native-app.js';

const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

const ZERO_STATS = {
  activeSessions: 0,
  packetsIn: 0,
  packetsOut: 0,
  bytesIn: 0,
  bytesOut: 0,
  droppedPackets: 0,
  rejectedOrigins: 0,
};

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function waitFor(fn, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = async () => {
      if (await fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-udp-stats-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(game, 'client.cfg'), '.include "login.cfg"\n');
  return { root, app, game };
}

async function start(t, { native, folder, edition = 'historical', ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  return { state, port, origin, get };
}

function raw(port, path, headers, method = 'GET') {
  return new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, res => {
      res.resume();
      ok(res.statusCode);
    });
    r.on('error', bad);
    r.end();
  });
}

function assertNoHostPaths(body, f) {
  for (const leaked of [f.root, f.app, f.game, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(body.includes(leaked), false, `udp-stats leaked host path fragment: ${leaked}`);
  }
  assert.doesNotMatch(body, new RegExp(f.root.replace(/[/\\]/g, '.')));
}

async function openWs(port, origin = `http://127.0.0.1:${port}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin } });
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
}

async function closeWs(ws) {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise(resolve => {
    ws.addEventListener('close', resolve, { once: true });
    ws.close();
  });
}

test('without SWG_NATIVE_APP /native/udp-stats.json is 404', async t => {
  const f = fixture(t);
  const off = await start(t);
  const r1 = await off.get('/native/udp-stats.json');
  assert.equal(r1.status, 404);
  assert.deepEqual(await r1.json(), { error: 'missing' });
});

test('loopback same-origin GET /native/udp-stats.json returns 200 zeroed counters and security headers', async t => {
  const f = fixture(t);
  const { get, origin } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
    ready: false,
  });
  const r = await get('/native/udp-stats.json', { Origin: origin, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(r.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(r.headers.get('cache-control'), 'private, no-store');

  const body = await r.text();
  assertNoHostPaths(body, f);
  const stats = JSON.parse(body);
  assert.deepEqual(Object.keys(stats).sort(), STAT_KEYS);
  assert.deepEqual(stats, ZERO_STATS);
});

test('GET /native/udp-stats.json rejects foreign origins, bad hosts, and non-GET methods', async t => {
  const f = fixture(t);
  const { get, port, origin } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
  });

  for (const headers of [
    { Origin: 'http://evil.example' },
    { Origin: 'http://localhost:' + port },
    { Origin: 'https://127.0.0.1:' + port },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'none' },
  ]) {
    const r = await get('/native/udp-stats.json', headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.deepEqual(await r.json(), { error: 'origin' });
  }

  assert.equal(await raw(port, '/native/udp-stats.json', { Host: 'evil.example:' + port }), 403);
  assert.equal(await raw(port, '/native/udp-stats.json', { Host: 'localhost:' + port }), 403);

  const post = await fetch(origin + '/native/udp-stats.json', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.deepEqual(await post.json(), { error: 'method' });

  const put = await fetch(origin + '/native/udp-stats.json', { method: 'PUT' });
  assert.equal(put.status, 405);
});

test('GET /native/udp-stats.json reflects live UDP relay counters without leaking paths or rotating bootId', async t => {
  const f = fixture(t);
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  t.after(() => echo.close());
  const echoPrefix = Buffer.from('ok:');
  echo.on('message', (msg, rinfo) => {
    echo.send(Buffer.concat([echoPrefix, msg]), rinfo.port, rinfo.address);
  });

  const { get, port, origin } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
  });

  const fetchStats = async () => {
    const r = await get('/native/udp-stats.json', { Origin: origin, 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(r.status, 200);
    const body = await r.text();
    assertNoHostPaths(body, f);
    const data = JSON.parse(body);
    assert.deepEqual(Object.keys(data).sort(), STAT_KEYS);
    return data;
  };

  // Establish an active bootId, then confirm udp-stats.json never mutates it.
  writeFileSync(join(f.game, 'client.cfg'), 'first');
  const launch = await (await get('/native/config.json')).json();
  writeFileSync(join(f.game, 'client.cfg'), 'second');

  assert.deepEqual(await fetchStats(), ZERO_STATS);

  // One foreign-origin WS upgrade increments rejectedOrigins.
  const badWs = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin: 'http://evil.example' } });
  await new Promise(resolve => { badWs.onerror = resolve; badWs.onclose = resolve; });

  const ws = await openWs(port, origin);
  await waitFor(async () => (await fetchStats()).activeSessions === 1);

  const payload = Buffer.from('udp-stats-ping');
  const replyPromise = new Promise(resolve => { ws.onmessage = e => resolve(Buffer.from(e.data)); });
  ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), payload]));
  // Disallowed IP + port 0 + truncated frame -> droppedPackets === 3.
  ws.send(Buffer.concat([addrHeader('8.8.8.8', 1234), Buffer.from('x')]));
  ws.send(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('y')]));
  ws.send(Buffer.from([127, 0, 0]));

  const reply = await replyPromise;
  assert.deepEqual(reply.subarray(6), Buffer.concat([echoPrefix, payload]));

  await waitFor(async () => (await fetchStats()).droppedPackets === 3);
  const active = await fetchStats();
  assert.deepEqual(active, {
    activeSessions: 1,
    packetsIn: 1,
    packetsOut: 1,
    bytesIn: payload.length,
    bytesOut: payload.length + echoPrefix.length,
    droppedPackets: 3,
    rejectedOrigins: 1,
  });

  await closeWs(ws);
  await waitFor(async () => (await fetchStats()).activeSessions === 0);
  const afterClose = await fetchStats();
  assert.equal(afterClose.activeSessions, 0);
  assert.equal(afterClose.packetsIn, 1);
  assert.equal(afterClose.packetsOut, 1);
  assert.equal(afterClose.rejectedOrigins, 1);

  const activeCfg = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launch.bootId });
  assert.equal(activeCfg.status, 200);
  assert.equal(await activeCfg.text(), 'first');
});

test('createNativeApp falls back cleanly to zeroed counters when udpStats is omitted, null, or polluted', async t => {
  const f = fixture(t);
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };

  const serveRoute = async route => {
    const server = createServer(async (req, res) => {
      if (await route(req, res)) return;
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const port = server.address().port;
    return fetch(`http://127.0.0.1:${port}/native/udp-stats.json`, {
      headers: { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' },
    });
  };

  // No udpStats hook passed at all.
  const rOmitted = await serveRoute(createNativeApp({ appDir: f.app, game }));
  assert.equal(rOmitted.status, 200);
  assert.deepEqual(await rOmitted.json(), ZERO_STATS);

  // Hook returning null.
  const rNull = await serveRoute(createNativeApp({ appDir: f.app, game, udpStats: () => null }));
  assert.equal(rNull.status, 200);
  assert.deepEqual(await rNull.json(), ZERO_STATS);

  // Hook returning extra host paths and invalid numeric values.
  const rPolluted = await serveRoute(createNativeApp({
    appDir: f.app,
    game,
    udpStats: () => ({
      activeSessions: 2,
      packetsIn: -5,
      packetsOut: 1.5,
      bytesIn: 128,
      bytesOut: 'bad',
      droppedPackets: Number.NaN,
      rejectedOrigins: 3,
      hostPath: f.root,
    }),
  }));
  assert.equal(rPolluted.status, 200);
  const text = await rPolluted.text();
  assertNoHostPaths(text, f);
  assert.deepEqual(JSON.parse(text), {
    activeSessions: 2,
    packetsIn: 0,
    packetsOut: 0,
    bytesIn: 128,
    bytesOut: 0,
    droppedPackets: 0,
    rejectedOrigins: 3,
  });
});
