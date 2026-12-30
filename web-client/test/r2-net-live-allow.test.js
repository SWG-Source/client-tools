// R2-NET-LIVE: the relay is the one live decision point for UDP destinations. A refused datagram or
// an "SWG-ASK/1" control frame is recorded (approval bar) and answered with "SWG-VERDICT/1 allow|deny";
// policyChanged() re-sends changed verdicts to open sessions, so approval and revocation reach a
// running page without a reload. Default stays closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import dgram, { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { attachUdpRelay } from '../lib/udp-relay.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function rawHttp(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function rootToken(port) {
  const res = await rawHttp(port, '/', { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' } });
  return /<meta name="swg-select-token" content="([0-9a-f]{48})">/.exec(res.text)[1];
}

async function postJson(port, origin, path, payload) {
  const body = JSON.stringify(payload);
  const res = await rawHttp(port, path, {
    method: 'POST',
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
  return { status: res.status, json: res.text ? JSON.parse(res.text) : null };
}

async function selectState(port) {
  return JSON.parse((await rawHttp(port, '/api/select-server', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).text);
}

function frame(ip, port, payload) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  const body = Buffer.concat([head, Buffer.from(payload)]);
  const mask = randomBytes(4);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([0x82, 0x80 | body.length]), mask, body]);
}

// Opens /udp and collects datagrams: { from: 'a.b.c.d:port', text }. Control frames come from 0.0.0.0:0.
async function openWs(t, port, origin) {
  const key = randomBytes(16).toString('base64');
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  const got = [];
  let buf = Buffer.alloc(0);
  let upgraded = false;
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      assert.ok(buf.subarray(0, end).toString('latin1').includes(accept));
      upgraded = true;
      buf = buf.subarray(end + 4);
    }
    while (buf.length >= 2) {
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + len) return;
      const p = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);
      if (p.length >= 6) got.push({ from: `${p[0]}.${p[1]}.${p[2]}.${p[3]}:${p.readUInt16BE(4)}`, text: p.subarray(6).toString('latin1') });
    }
  });
  await waitFor(() => upgraded);
  sock.write(frame('0.0.0.0', 0, 'SWG-LIVE/1'));   // what the page's Winsock shim sends on every open
  return { send: (ip, p, payload) => sock.write(frame(ip, p, payload)), got };
}

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}
const verdicts = ws => ws.got.filter(g => g.from === '0.0.0.0:0' && g.text.startsWith('SWG-VERDICT/1 ')).map(g => g.text.slice(14));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function startGateway(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-live-allow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'app'));
  mkdirSync(join(root, 'game'));
  writeFileSync(join(root, 'app', 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(root, 'game', 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  const game = { status: async () => ({ ready: true, folder: join(root, 'game'), edition: 'historical' }), requireAssets: async () => ({ edition: 'historical' }) };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: join(root, 'app') } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = server.address().port;
  return { port, origin: `http://127.0.0.1:${port}` };
}

test('refused game server: deny verdict, approval bar, then approval reaches the open session without a reload', async t => {
  const { port, origin } = await startGateway(t);
  let token = await rootToken(port);
  const sel = await postJson(port, origin, '/api/select-server', { token, target: { host: '203.0.113.10', port: 44453 } });
  assert.equal(sel.status, 200);
  token = sel.json.nextToken;
  const ws = await openWs(t, port, origin);

  // Login answered with a ConnectionServer on another address: the first datagram is refused by the relay.
  ws.send('198.51.100.20', 44463, 'hello');
  await waitFor(() => verdicts(ws).includes('deny 198.51.100.20'));
  assert.deepEqual((await selectState(port)).blocked, { ip: '198.51.100.20', port: 44463 });

  // The shim's question for an address it refuses locally is recorded and answered the same way.
  ws.send('0.0.0.0', 0, 'SWG-ASK/1 198.51.100.21 44464');
  await waitFor(() => verdicts(ws).includes('deny 198.51.100.21'));
  assert.deepEqual((await selectState(port)).blocked, { ip: '198.51.100.21', port: 44464 });
  ws.send('0.0.0.0', 0, 'SWG-ASK/1 198.51.100.20 44463');
  await sleep(50);

  const approved = await postJson(port, origin, '/api/allow-server', { token, host: '198.51.100.20' });
  assert.equal(approved.status, 200);
  await waitFor(() => verdicts(ws).includes('allow 198.51.100.20'));
  assert.equal(verdicts(ws).includes('allow 198.51.100.21'), false, 'only the approved address opens');
  ws.send('0.0.0.0', 0, 'SWG-ASK/1 198.51.100.20 44463');
  await sleep(50);
  assert.equal(verdicts(ws).filter(v => v === 'allow 198.51.100.20').length, 1, 'repeat answers are rate limited');
});

test('hostile login server naming private or local addresses: denied, no approval offered', async t => {
  const { port, origin } = await startGateway(t);
  let token = await rootToken(port);
  const sel = await postJson(port, origin, '/api/select-server', { token, target: { host: '203.0.113.10', port: 44453 } });
  token = sel.json.nextToken;
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  t.after(() => echo.close());
  let reached = 0;
  echo.on('message', () => { reached++; });
  const ws = await openWs(t, port, origin);
  for (const ip of ['127.0.0.1', '192.168.1.5', '10.0.0.7', '169.254.1.1', '100.64.0.9']) {
    ws.send(ip, ip === '127.0.0.1' ? echo.address().port : 44463, 'x');
    ws.send('0.0.0.0', 0, `SWG-ASK/1 ${ip} 44463`);
    await waitFor(() => verdicts(ws).includes('deny ' + ip));
  }
  await sleep(50);
  assert.equal(reached, 0, 'nothing leaves for an unapproved local address');
  assert.equal((await selectState(port)).blocked, null, 'no approval bar for private or local addresses');
  const allowLoop = await postJson(port, origin, '/api/allow-server', { token, host: '127.0.0.1' });
  assert.ok(allowLoop.status === 409 || allowLoop.status === 403);
});

test('malformed asks are dropped; other control frames are not routed', async t => {
  const { port, origin } = await startGateway(t);
  const ws = await openWs(t, port, origin);
  for (const p of ['SWG-ASK/1 999.1.1.1 1', 'SWG-ASK/1 1.2.3.4 0', 'SWG-ASK/1 1.2.3.4 70000', 'SWG-ASK/2 1.2.3.4 5', 'SWG-ASKx', 'SWG-RESUME/1 abc'])
    ws.send('0.0.0.0', 0, p);
  await sleep(80);
  assert.deepEqual(verdicts(ws), []);
  const stats = JSON.parse((await rawHttp(port, '/native/udp-stats.json', { headers: { Origin: origin } })).text);
  assert.equal(stats.droppedPackets, 6);
  assert.equal(stats.packetsIn, 0);
});

// Two UDP servers on two loopback addresses. Linux and Windows accept all of 127/8. macOS
// configures only 127.0.0.1, so there both servers bind that address and the sockets the relay
// opens translate: the relay still sees, checks and names two addresses, and every datagram
// still goes through the kernel.
async function twoLoopbackServers(t, firstIp, secondIp) {
  const first = createSocket('udp4');
  const second = createSocket('udp4');
  t.after(() => { first.close(); second.close(); });
  const mac = process.platform === 'darwin';
  await new Promise(r => first.bind(0, mac ? '127.0.0.1' : firstIp, r));
  await new Promise(r => second.bind(0, mac ? '127.0.0.1' : secondIp, r));
  if (!mac) return [first, second];
  const ports = new Map([[firstIp, first.address().port], [secondIp, second.address().port]]);
  // Only the exact pair exists; anything else goes out unchanged, as it would elsewhere.
  const real = (port, ip) => (ports.get(ip) === port ? '127.0.0.1' : ip);
  const original = dgram.createSocket;
  dgram.createSocket = (...args) => {
    const sock = original(...args);
    const { connect: open, send, emit } = sock;
    sock.connect = (port, ip, ...rest) => open.call(sock, port, real(port, ip), ...rest);
    sock.send = (data, ...rest) => {
      if (typeof rest[0] === 'number') rest[1] = real(rest[0], rest[1]);
      return send.call(sock, data, ...rest);
    };
    sock.emit = (event, data, from, ...rest) => {
      if (event === 'message') {
        const named = [...ports].find(([, port]) => port === from.port);
        if (named) from = { ...from, address: named[0] };
      }
      return emit.call(sock, event, data, from, ...rest);
    };
    return sock;
  };
  syncBuiltinESMExports();
  t.after(() => { dgram.createSocket = original; syncBuiltinESMExports(); });
  return [first, second];
}

test('relay level: login redirect approved later, then revoked, follows policyChanged live', async t => {
  const [login, gameSrv] = await twoLoopbackServers(t, '127.0.0.2', '127.0.0.3');
  login.on('message', (m, r) => login.send(Buffer.concat([Buffer.from('L:'), m]), r.port, r.address));
  let gameHits = 0;
  gameSrv.on('message', (m, r) => { gameHits++; gameSrv.send(Buffer.concat([Buffer.from('G:'), m]), r.port, r.address); });
  const allowed = new Set(['127.0.0.2']);
  const blocked = [];
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: ip => allowed.has(ip), onBlocked: (ip, p) => blocked.push(`${ip}:${p}`) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const port = server.address().port;
  const ws = await openWs(t, port, `http://127.0.0.1:${port}`);

  ws.send('127.0.0.2', login.address().port, 'login');
  await waitFor(() => ws.got.some(g => g.text === 'L:login'));
  // The login server sends the player on to a game server at another address: refused.
  ws.send('127.0.0.3', gameSrv.address().port, 'one');
  await waitFor(() => verdicts(ws).includes('deny 127.0.0.3'));
  assert.deepEqual(blocked, [`127.0.0.3:${gameSrv.address().port}`]);
  assert.equal(gameHits, 0);

  // Approved later (no reconnect): one verdict, and datagrams flow.
  allowed.add('127.0.0.3');
  relay.policyChanged();
  await waitFor(() => verdicts(ws).includes('allow 127.0.0.3'));
  ws.send('127.0.0.3', gameSrv.address().port, 'two');
  await waitFor(() => ws.got.some(g => g.text === 'G:two'));
  relay.policyChanged();
  await sleep(30);
  assert.equal(verdicts(ws).filter(v => v === 'allow 127.0.0.3').length, 1, 'unchanged verdicts are not repeated');

  // Revoked: the open session hears it at once and the relay stops forwarding both ways.
  allowed.delete('127.0.0.3');
  relay.policyChanged();
  await waitFor(() => verdicts(ws).filter(v => v === 'deny 127.0.0.3').length === 2);
  const before = gameHits;
  ws.send('127.0.0.3', gameSrv.address().port, 'three');
  await sleep(80);
  assert.equal(gameHits, before, 'nothing leaves after revocation');
  assert.equal(ws.got.some(g => g.text === 'G:three'), false);
});

test('older pages that never said SWG-LIVE/1 get no verdict frames (refusals still recorded)', async t => {
  const server = createServer();
  const blocked = [];
  const relay = attachUdpRelay(server, { onBlocked: (ip, p) => blocked.push(`${ip}:${p}`) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const port = server.address().port;
  const ws = await openWs(t, port, `http://127.0.0.1:${port}`);
  ws.got.length = 0;
  // A second raw session without the hello.
  const key = randomBytes(16).toString('base64');
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  let raw = Buffer.alloc(0);
  sock.on('data', d => { raw = Buffer.concat([raw, d]); });
  await waitFor(() => raw.includes('\r\n\r\n'));
  const headerEnd = raw.indexOf('\r\n\r\n') + 4;
  sock.write(frame('8.8.8.8', 53, 'x'));
  await waitFor(() => blocked.length === 1);
  await sleep(50);
  assert.equal(raw.length, headerEnd, 'no frame back to an older page');
});

test('default relay (no gateway policy): public destinations are refused with a verdict, private still pass', async t => {
  const server = createServer();
  const blocked = [];
  const relay = attachUdpRelay(server, { onBlocked: (ip, p) => blocked.push(`${ip}:${p}`) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const port = server.address().port;
  const ws = await openWs(t, port, `http://127.0.0.1:${port}`);
  ws.send('8.8.8.8', 53, 'x');
  await waitFor(() => verdicts(ws).includes('deny 8.8.8.8'));
  ws.send('0.0.0.0', 0, 'SWG-ASK/1 127.0.0.1 9');
  await waitFor(() => verdicts(ws).includes('allow 127.0.0.1'));
  assert.deepEqual(blocked, ['8.8.8.8:53']);
});
