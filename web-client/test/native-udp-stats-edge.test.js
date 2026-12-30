import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp } from '../lib/native-app.js';
import { attachUdpRelay } from '../lib/udp-relay.js';

const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

const CUMULATIVE_KEYS = [
  'packetsIn',
  'packetsOut',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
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

function makeClientFrame(payload, { opcode = 2, fin = true } = {}) {
  const mask = randomBytes(4);
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function waitFor(fn, { timeoutMs = 3000, intervalMs = 5 } = {}) {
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

function assertExactSchema(stats, label = 'stats') {
  assert.equal(typeof stats, 'object', `${label} must be an object`);
  assert.notEqual(stats, null, `${label} must not be null`);
  assert.deepEqual(Object.getOwnPropertyNames(stats).sort(), STAT_KEYS, `${label} keys mismatch`);
  for (const k of STAT_KEYS) {
    assert.equal(Number.isSafeInteger(stats[k]), true, `${label}.${k} must be a safe integer, got ${stats[k]}`);
    assert.equal(stats[k] >= 0, true, `${label}.${k} must be >= 0, got ${stats[k]}`);
    assert.equal(Object.is(stats[k], -0), false, `${label}.${k} must not be -0`);
  }
}

function assertMonotonic(prev, next, label = 'transition') {
  assertExactSchema(next, label);
  for (const k of CUMULATIVE_KEYS) {
    assert.ok(
      next[k] >= prev[k],
      `${label}: cumulative counter ${k} regressed from ${prev[k]} to ${next[k]}`,
    );
  }
  if (next.packetsIn === prev.packetsIn) {
    assert.equal(next.bytesIn, prev.bytesIn, `${label}: bytesIn changed without packetsIn`);
  }
  if (next.packetsOut === prev.packetsOut) {
    assert.equal(next.bytesOut, prev.bytesOut, `${label}: bytesOut changed without packetsOut`);
  }
}

function assertNoHostPaths(body, f) {
  for (const leaked of [f.root, f.app, f.game, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(body.includes(leaked), false, `udp-stats leaked host path fragment: ${leaked}`);
  }
  assert.doesNotMatch(body, new RegExp(f.root.replace(/[/\\]/g, '.')));
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-udp-stats-edge-'));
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

async function startEcho(t, transform = msg => msg) {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  echo.on('message', (msg, rinfo) => {
    echo.send(transform(msg), rinfo.port, rinfo.address);
  });
  t.after(() => { try { echo.close(); } catch {} });
  return { echo, port: echo.address().port };
}

async function startGateway(t, f) {
  const state = { ready: true, folder: f.game, edition: 'historical' };
  const game = { requireAssets: async () => ({ edition: 'historical' }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  return { server, port, origin };
}

async function serveNativeRoute(t, route) {
  const server = createServer(async (req, res) => {
    if (await route(req, res)) return;
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (path = '/native/udp-stats.json', headers = {}) =>
    fetch(origin + path, { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...headers } });
  return { port, origin, get };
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

async function rejectOrigin(port, origin = 'http://evil.example') {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin } });
  await new Promise(resolve => { ws.onerror = resolve; ws.onclose = resolve; });
  assert.notEqual(ws.readyState, WebSocket.OPEN);
}

async function openRawWs(port) {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  const key = randomBytes(16).toString('base64');
  const expectAccept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );

  let buf = Buffer.alloc(0);
  const waiters = [];
  const frames = [];
  let upgraded = false;
  let upgradeResolve;
  let upgradeReject;
  const upgradePromise = new Promise((resolve, reject) => {
    upgradeResolve = resolve;
    upgradeReject = reject;
  });

  const parseFrames = () => {
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (buf.length < off + len) return;
      const data = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (waiters.length) waiters.shift()({ opcode, data });
      else frames.push({ opcode, data });
    }
  };

  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const head = buf.subarray(0, idx).toString('latin1');
      buf = buf.subarray(idx + 4);
      if (!head.startsWith('HTTP/1.1 101') || !head.includes(expectAccept)) {
        return upgradeReject(new Error(`Unexpected handshake: ${head}`));
      }
      upgraded = true;
      upgradeResolve();
    }
    parseFrames();
  });

  await upgradePromise;

  const nextFrame = (timeoutMs = 2000) => new Promise((resolve, reject) => {
    if (frames.length) return resolve(frames.shift());
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS frame')), timeoutMs);
    waiters.push(frame => { clearTimeout(timer); resolve(frame); });
  });

  const close = async () => {
    if (socket.destroyed) return;
    socket.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
    await new Promise(resolve => {
      const timer = setTimeout(() => { socket.destroy(); resolve(); }, 500);
      timer.unref?.();
      socket.once('close', () => { clearTimeout(timer); resolve(); });
    });
  };

  return { socket, nextFrame, close };
}

test('stats() stays monotonic across multi-phase echo, zero-byte datagrams, ping/pong, drops, rejections, and session churn', async t => {
  const { port: echoPort } = await startEcho(t);
  const server = createServer();
  const relay = attachUdpRelay(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port;

  let prev = relay.stats();
  assert.deepEqual(prev, ZERO_STATS);
  const checkpoint = label => {
    const next = relay.stats();
    assertMonotonic(prev, next, label);
    assert.ok(next.packetsOut <= next.packetsIn, `${label}: packetsOut (${next.packetsOut}) > packetsIn (${next.packetsIn})`);
    assert.ok(next.activeSessions >= 0 && next.activeSessions <= 2, `${label}: unexpected activeSessions ${next.activeSessions}`);
    prev = next;
    return next;
  };

  // Phase 1: Raw session sends variable payloads including a 0-byte datagram.
  const raw1 = await openRawWs(port);
  await waitFor(() => relay.stats().activeSessions === 1);
  let snap = checkpoint('phase1-open');
  assert.equal(snap.activeSessions, 1);

  const head = addrHeader('127.0.0.1', echoPort);
  const pEmpty = Buffer.alloc(0);
  const pSmall = Buffer.from([0x01, 0x02, 0x03]);
  const pMed = Buffer.alloc(512, 0x5a);

  for (const [idx, payload] of [pEmpty, pSmall, pMed].entries()) {
    raw1.socket.write(makeClientFrame(Buffer.concat([head, payload])));
    const reply = await raw1.nextFrame();
    assert.equal(reply.opcode, 2);
    assert.deepEqual(reply.data.subarray(6), payload);
    snap = checkpoint(`phase1-echo-${idx}`);
  }
  assert.equal(snap.packetsIn, 3);
  assert.equal(snap.packetsOut, 3);
  assert.equal(snap.bytesIn, pSmall.length + pMed.length);
  assert.equal(snap.bytesOut, pSmall.length + pMed.length);

  // Phase 2: Ping/pong control frames and non-binary text frame must not alter data/drop counters.
  const pingPayload = Buffer.from('hb-1');
  raw1.socket.write(makeClientFrame(pingPayload, { opcode: 9 }));
  const pong = await raw1.nextFrame();
  assert.equal(pong.opcode, 10);
  assert.deepEqual(pong.data, pingPayload);

  raw1.socket.write(makeClientFrame(Buffer.from('ignored-text'), { opcode: 1 }));
  await new Promise(resolve => setTimeout(resolve, 25));
  snap = checkpoint('phase2-control-and-text');
  assert.equal(snap.packetsIn, 3);
  assert.equal(snap.packetsOut, 3);
  assert.equal(snap.droppedPackets, 0);

  // Phase 3: Overlapping session 2, drops, and foreign-origin rejection.
  const ws2 = await openWs(port);
  await waitFor(() => relay.stats().activeSessions === 2);
  checkpoint('phase3-overlap-open');

  const p2 = Buffer.from('overlap-msg');
  const ws2Reply = new Promise(resolve => { ws2.onmessage = e => resolve(Buffer.from(e.data)); });
  ws2.send(Buffer.concat([head, p2]));
  ws2.send(Buffer.concat([addrHeader('8.8.8.8', 9000), Buffer.from('drop1')]));
  ws2.send(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('drop2')]));
  ws2.send(Buffer.from([127, 0])); // truncated < 6 bytes
  assert.deepEqual((await ws2Reply).subarray(6), p2);
  await rejectOrigin(port, 'http://foreign.invalid');
  await waitFor(() => relay.stats().droppedPackets === 3 && relay.stats().rejectedOrigins === 1);
  snap = checkpoint('phase3-overlap-traffic');
  assert.equal(snap.activeSessions, 2);

  // Phase 4: Close session 1, continue traffic on session 2, close session 2, open/close session 3.
  await raw1.close();
  await waitFor(() => relay.stats().activeSessions === 1);
  checkpoint('phase4-close-raw1');

  const p3 = Buffer.from('post-close-ws2');
  const ws2Reply2 = new Promise(resolve => { ws2.onmessage = e => resolve(Buffer.from(e.data)); });
  ws2.send(Buffer.concat([head, p3]));
  assert.deepEqual((await ws2Reply2).subarray(6), p3);
  checkpoint('phase4-ws2-echo');

  await closeWs(ws2);
  await waitFor(() => relay.stats().activeSessions === 0);
  checkpoint('phase4-close-ws2');

  const ws3 = await openWs(port);
  await waitFor(() => relay.stats().activeSessions === 1);
  const p4 = Buffer.from('session-3');
  const ws3Reply = new Promise(resolve => { ws3.onmessage = e => resolve(Buffer.from(e.data)); });
  ws3.send(Buffer.concat([head, p4]));
  assert.deepEqual((await ws3Reply).subarray(6), p4);
  await rejectOrigin(port, `https://127.0.0.1:${port}`);
  await closeWs(ws3);
  await waitFor(() => relay.stats().activeSessions === 0);

  const expectedBytes = pSmall.length + pMed.length + p2.length + p3.length + p4.length;
  const finalSnap = checkpoint('phase4-final');
  assert.deepEqual(finalSnap, {
    activeSessions: 0,
    packetsIn: 6,
    packetsOut: 6,
    bytesIn: expectedBytes,
    bytesOut: expectedBytes,
    droppedPackets: 3,
    rejectedOrigins: 2,
  });
});

test('stats() snapshots are detached, bidirectional-immutable, and unaffected by mutation or Object.freeze', async t => {
  const { port: echoPort } = await startEcho(t);
  const server = createServer();
  const relay = attachUdpRelay(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port;

  const ws = await openWs(port);
  await waitFor(() => relay.stats().activeSessions === 1);
  const head = addrHeader('127.0.0.1', echoPort);
  const p1 = Buffer.from('live-non-zero');
  const r1Promise = new Promise(resolve => { ws.onmessage = e => resolve(Buffer.from(e.data)); });
  ws.send(Buffer.concat([head, p1]));
  ws.send(Buffer.concat([addrHeader('8.8.8.8', 1234), Buffer.from('blocked')]));
  await r1Promise;
  await rejectOrigin(port, 'http://evil.example');
  await waitFor(() => relay.stats().droppedPackets === 1 && relay.stats().rejectedOrigins === 1);

  const baseline = {
    activeSessions: 1,
    packetsIn: 1,
    packetsOut: 1,
    bytesIn: p1.length,
    bytesOut: p1.length,
    droppedPackets: 1,
    rejectedOrigins: 1,
  };

  // Distinct object identity on consecutive reads with no intervening events.
  const s1 = relay.stats();
  const s2 = relay.stats();
  assert.notEqual(s1, s2);
  assert.equal(Object.isExtensible(s1), true);
  assert.deepEqual(s1, baseline);
  assert.deepEqual(s2, baseline);

  // Destructively mutate every field, delete a key, and inject extra/own-__proto__ properties on s1.
  s1.activeSessions = 999;
  s1.packetsIn = -1;
  s1.packetsOut = Number.MAX_SAFE_INTEGER + 1;
  s1.bytesIn = Number.NaN;
  s1.bytesOut = 'corrupted';
  s1.droppedPackets = Number.POSITIVE_INFINITY;
  delete s1.rejectedOrigins;
  s1.injected = { hostPath: '/secret' };
  Object.defineProperty(s1, '__proto__', { value: { polluted: true }, enumerable: true });

  // Internal relay state must remain exact and unpolluted.
  const afterMutate = relay.stats();
  assertExactSchema(afterMutate, 'after-mutate');
  assert.deepEqual(afterMutate, baseline);
  assert.equal('injected' in afterMutate, false);
  assert.equal(afterMutate.polluted, undefined);

  // Freezing a returned snapshot must not freeze internal counters or break subsequent increments.
  const sFrozen = Object.freeze(relay.stats());
  assert.throws(() => { sFrozen.packetsIn = 0; }, TypeError);

  const p2 = Buffer.from('after-freeze-packet');
  const r2Promise = new Promise(resolve => { ws.onmessage = e => resolve(Buffer.from(e.data)); });
  ws.send(Buffer.concat([head, p2]));
  ws.send(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('drop-after-freeze')]));
  await r2Promise;
  await rejectOrigin(port, 'http://another-evil.example');
  await waitFor(() => relay.stats().droppedPackets === 2 && relay.stats().rejectedOrigins === 2);
  await closeWs(ws);
  await waitFor(() => relay.stats().activeSessions === 0);

  const finalSnap = relay.stats();
  assert.equal(Object.isExtensible(finalSnap), true);
  assert.deepEqual(finalSnap, {
    activeSessions: 0,
    packetsIn: 2,
    packetsOut: 2,
    bytesIn: p1.length + p2.length,
    bytesOut: p1.length + p2.length,
    droppedPackets: 2,
    rejectedOrigins: 2,
  });

  // Bidirectional detachment: frozen earlier snapshot did not change after new traffic.
  assert.deepEqual(sFrozen, baseline);
  assert.equal(s1.activeSessions, 999);
  assert.equal('rejectedOrigins' in s1, false);
});

test('/native/udp-stats.json preserves Number.MAX_SAFE_INTEGER and clamps unsafe/invalid values to 0 per field', async t => {
  const f = fixture(t);
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };
  let current = { ...ZERO_STATS };
  const { get } = await serveNativeRoute(t, createNativeApp({
    appDir: f.app,
    game,
    udpStats: () => current,
  }));

  const fetchJson = async () => {
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const text = await res.text();
    assertNoHostPaths(text, f);
    const data = JSON.parse(text);
    assertExactSchema(data);
    return data;
  };

  // All 7 counters simultaneously at Number.MAX_SAFE_INTEGER round-trip without precision loss.
  const allMax = Object.fromEntries(STAT_KEYS.map(k => [k, Number.MAX_SAFE_INTEGER]));
  current = allMax;
  assert.deepEqual(await fetchJson(), allMax);

  // Per-field acceptance at exact integer boundaries.
  for (const key of STAT_KEYS) {
    for (const [label, value, expected] of [
      ['zero', 0, 0],
      ['one', 1, 1],
      ['neg-zero', -0, 0],
      ['max-minus-1', Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER - 1],
      ['max', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ['max-plus-1', Number.MAX_SAFE_INTEGER + 1, 0],
      ['double-max', Number.MAX_SAFE_INTEGER * 2, 0],
      ['pos-inf', Number.POSITIVE_INFINITY, 0],
      ['neg-inf', Number.NEGATIVE_INFINITY, 0],
      ['min-safe-int', Number.MIN_SAFE_INTEGER, 0],
      ['neg-one', -1, 0],
      ['fraction', 0.5, 0],
      ['nan', Number.NaN, 0],
      ['bigint', BigInt(Number.MAX_SAFE_INTEGER), 0],
      ['numeric-string', String(Number.MAX_SAFE_INTEGER), 0],
      ['null', null, 0],
      ['undefined', undefined, 0],
      ['true', true, 0],
      ['false', false, 0],
      ['object', {}, 0],
    ]) {
      // Keep sibling fields at MAX_SAFE_INTEGER to verify independent clamping per key.
      current = { ...allMax, [key]: value };
      const data = await fetchJson();
      assert.equal(Object.is(data[key], expected), true, `${key} with ${label}: expected ${expected}, got ${data[key]}`);
      for (const other of STAT_KEYS) {
        if (other === key) continue;
        assert.equal(data[other], Number.MAX_SAFE_INTEGER, `${key}=${label} must not affect sibling ${other}`);
      }
    }
  }
});

test('/native/udp-stats.json sanitizes non-object hooks, mutated reused objects, extra keys, and query strings', async t => {
  const f = fixture(t);
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };

  let hookValue = 42;
  const { get } = await serveNativeRoute(t, createNativeApp({
    appDir: f.app,
    game,
    udpStats: () => hookValue,
  }));

  for (const [label, value] of [
    ['number', 42],
    ['string', 'stats'],
    ['boolean-true', true],
    ['boolean-false', false],
    ['undefined', undefined],
    ['array', [1, 2, 3]],
  ]) {
    hookValue = value;
    const res = await get();
    assert.equal(res.status, 200, label);
    assert.deepEqual(await res.json(), ZERO_STATS, label);
  }

  // Reused mutable object: endpoint must not cache previous snapshots and must strip unknown keys.
  const shared = {
    ...ZERO_STATS,
    packetsIn: 5,
    hostPath: f.root,
    bootId: 'should-not-leak',
    commandLine: '/usr/bin/swg',
  };
  Object.defineProperty(shared, '__proto__', { value: { extra: 1 }, enumerable: true });
  hookValue = shared;
  const r1 = await get('/native/udp-stats.json?poll=1&t=100');
  assert.equal(r1.status, 200);
  const text1 = await r1.text();
  assertNoHostPaths(text1, f);
  assert.equal(text1.includes('bootId'), false);
  assert.equal(text1.includes('commandLine'), false);
  assert.deepEqual(JSON.parse(text1), { ...ZERO_STATS, packetsIn: 5 });

  shared.packetsIn = 6;
  shared.packetsOut = 6;
  const r2 = await get('/native/udp-stats.json?poll=2&t=101');
  assert.equal(r2.status, 200);
  assert.deepEqual(await r2.json(), { ...ZERO_STATS, packetsIn: 6, packetsOut: 6 });

  // Frozen hook result at boundary stays readable.
  hookValue = Object.freeze({ ...ZERO_STATS, bytesIn: Number.MAX_SAFE_INTEGER, bytesOut: Number.MAX_SAFE_INTEGER });
  const r3 = await get();
  assert.equal(r3.status, 200);
  assert.deepEqual(await r3.json(), { ...ZERO_STATS, bytesIn: Number.MAX_SAFE_INTEGER, bytesOut: Number.MAX_SAFE_INTEGER });

  // Pin current quirk: readUdpStats accesses raw?.<key>, so inherited safe integers are read,
  // while the emitted JSON contains only the 7 canonical own keys.
  hookValue = Object.create({ packetsIn: 77, bytesIn: 88, leaked: f.root });
  const r4 = await get();
  assert.equal(r4.status, 200);
  const text4 = await r4.text();
  assertNoHostPaths(text4, f);
  assert.deepEqual(JSON.parse(text4), { ...ZERO_STATS, packetsIn: 77, bytesIn: 88 });
});

test('concurrent /native/udp-stats.json polling alongside active multi-client UDP echo traffic', async t => {
  const f = fixture(t);
  const echoPrefix = Buffer.from('R:');
  const { port: echoPort } = await startEcho(t, msg => Buffer.concat([echoPrefix, msg]));
  const { port, origin } = await startGateway(t, f);

  const clientCount = 3;
  const packetsPerClient = 12;
  const head = addrHeader('127.0.0.1', echoPort);
  const headers = { Origin: origin, 'Sec-Fetch-Site': 'same-origin' };

  const pollStats = async () => {
    const res = await fetch(`${origin}/native/udp-stats.json`, { headers });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const body = await res.text();
    assertNoHostPaths(body, f);
    const data = JSON.parse(body);
    assertExactSchema(data, 'concurrent-poll');
    assert.ok(data.activeSessions <= clientCount, `activeSessions (${data.activeSessions}) > ${clientCount}`);
    assert.ok(data.packetsOut <= data.packetsIn, `packetsOut (${data.packetsOut}) > packetsIn (${data.packetsIn})`);
    // Every valid payload sent in this test is >= 1 byte.
    assert.ok(data.bytesIn >= data.packetsIn, `bytesIn (${data.bytesIn}) < packetsIn (${data.packetsIn})`);
    assert.ok(data.bytesOut >= data.packetsOut, `bytesOut (${data.bytesOut}) < packetsOut (${data.packetsOut})`);
    return data;
  };

  let polling = true;
  const seqSamples = [];
  const parallelSamples = [];
  let parallelErrors = 0;

  // Sequential poller verifies strict monotonicity while traffic is actively flowing.
  const seqWorker = (async () => {
    while (polling) {
      seqSamples.push(await pollStats());
      await new Promise(resolve => setImmediate(resolve));
    }
  })();

  // Parallel burst poller verifies safe concurrent HTTP handling under load.
  const burstWorker = (async () => {
    while (polling) {
      try {
        const batch = await Promise.all(Array.from({ length: 8 }, () => pollStats()));
        parallelSamples.push(...batch);
      } catch (err) {
        parallelErrors++;
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  })();

  let totalBytesIn = 0;
  const clients = await Promise.all(Array.from({ length: clientCount }, () => openWs(port, origin)));
  await waitFor(async () => (await pollStats()).activeSessions === clientCount);

  await rejectOrigin(port, 'http://evil-one.example');

  await Promise.all(clients.map(async (ws, clientIdx) => {
    const received = new Map();
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    ws.onmessage = e => {
      const payload = Buffer.from(e.data).subarray(6);
      assert.deepEqual(payload.subarray(0, echoPrefix.length), echoPrefix);
      const body = payload.subarray(echoPrefix.length);
      received.set(body.readUInt16BE(0), body);
      if (received.size === packetsPerClient) resolveDone();
    };

    for (let i = 0; i < packetsPerClient; i++) {
      const size = 8 + ((clientIdx * 19 + i * 29) % 240);
      const payload = Buffer.alloc(size, (clientIdx * 31 + i) & 0xff);
      payload.writeUInt16BE(i, 0);
      totalBytesIn += payload.length;
      ws.send(Buffer.concat([head, payload]));
      if (i === 5) {
        ws.send(Buffer.concat([addrHeader('8.8.8.8', 4000 + clientIdx), Buffer.from('blocked')]));
      }
      if (i % 3 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    await done;
  }));

  await rejectOrigin(port, 'http://evil-two.example');
  await Promise.all(clients.map(closeWs));
  await waitFor(async () => (await pollStats()).activeSessions === 0);

  polling = false;
  await Promise.all([seqWorker, burstWorker]);

  assert.equal(parallelErrors, 0);
  assert.ok(seqSamples.length >= 5, `expected >= 5 sequential samples during traffic, got ${seqSamples.length}`);
  assert.ok(parallelSamples.length >= 8, `expected >= 8 parallel samples during traffic, got ${parallelSamples.length}`);
  assert.ok(
    seqSamples.some(s => s.activeSessions > 0) || parallelSamples.some(s => s.activeSessions > 0),
    'expected at least one mid-traffic poll with activeSessions > 0',
  );

  for (let i = 1; i < seqSamples.length; i++) {
    assertMonotonic(seqSamples[i - 1], seqSamples[i], `seq-${i - 1}->${i}`);
  }

  const totalPackets = clientCount * packetsPerClient;
  const finalStats = await pollStats();
  assertMonotonic(seqSamples[seqSamples.length - 1], finalStats, 'seq-last->final');
  assert.deepEqual(finalStats, {
    activeSessions: 0,
    packetsIn: totalPackets,
    packetsOut: totalPackets,
    bytesIn: totalBytesIn,
    bytesOut: totalBytesIn + totalPackets * echoPrefix.length,
    droppedPackets: clientCount,
    rejectedOrigins: 2,
  });
});

test('rapid session open/close churn during concurrent /native/udp-stats.json polling never drives activeSessions negative', async t => {
  const f = fixture(t);
  const { port, origin } = await startGateway(t, f);
  const headers = { Origin: origin, 'Sec-Fetch-Site': 'same-origin' };

  let active = true;
  const seen = [];
  const poller = (async () => {
    while (active) {
      const res = await fetch(`${origin}/native/udp-stats.json`, { headers });
      assert.equal(res.status, 200);
      const data = await res.json();
      assertExactSchema(data, 'churn-poll');
      seen.push(data);
      await new Promise(resolve => setImmediate(resolve));
    }
  })();

  const rounds = 6;
  const batch = 2;
  for (let r = 0; r < rounds; r++) {
    const sockets = await Promise.all(Array.from({ length: batch }, () => openWs(port, origin)));
    await Promise.all(sockets.map(closeWs));
  }

  await waitFor(async () => {
    const res = await fetch(`${origin}/native/udp-stats.json`, { headers });
    return (await res.json()).activeSessions === 0;
  });

  active = false;
  await poller;

  assert.ok(seen.length >= 2, `expected multiple samples during churn, got ${seen.length}`);
  for (let i = 1; i < seen.length; i++) {
    assertMonotonic(seen[i - 1], seen[i], `churn-${i - 1}->${i}`);
  }
  const finalRes = await fetch(`${origin}/native/udp-stats.json`, { headers });
  const finalStats = await finalRes.json();
  assert.deepEqual(finalStats, ZERO_STATS);
});
