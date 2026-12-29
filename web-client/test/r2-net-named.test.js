// R2-NET-NAMED: the browser client goes where the picked login server sends it, as native does.
// Addresses the picked server itself names in LoginClusterStatus (read by the gateway from the
// server's own replies) are allowed without a click, only for the relay session that saw them;
// private ones only behind a private server; at most NAMED_MAX. Everything else stays refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { opcode } from '../lib/login.js';
import { confirmation, encode } from '../lib/udp.js';
import { NAMED_MAX, createServerNamed, namedVerdict } from '../lib/server-named.js';
import { crc32, deflateSync } from 'node:zlib';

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
  return { send: (ip, p, payload) => sock.write(frame(ip, p, payload)), got, close: () => sock.destroy() };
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

async function startGateway(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-live-allow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'app'));
  mkdirSync(join(root, 'game'));
  writeFileSync(join(root, 'app', 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(root, 'game', 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  const game = { status: async () => ({ ready: true, folder: join(root, 'game'), edition: 'historical' }), requireAssets: async () => ({ edition: 'historical' }) };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: join(root, 'app') }, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = server.address().port;
  return { port, origin: `http://127.0.0.1:${port}` };
}


// --- a minimal SOE login server -------------------------------------------------------------
const CODE = 0x11223344;
function connectPacket(code = CODE) {
  const p = Buffer.alloc(14);
  p[1] = 1; p.writeUInt32BE(2, 2); p.writeUInt32BE(code, 6); p.writeUInt32BE(496, 10);
  return p;
}
function confirmPacket(code = CODE, seed = 0x0badf00d) {
  const p = Buffer.alloc(17);
  p[1] = 2; p.writeUInt32BE(code, 2); p.writeUInt32BE(seed, 6); p[10] = 2; p.writeUInt16BE(0x0104, 11); p.writeUInt32BE(496, 13);
  return p;
}
function clusterStatus(addresses) {
  const parts = [];
  const head = Buffer.alloc(10);
  head.writeUInt16LE(2, 0); head.writeUInt32LE(opcode('LoginClusterStatus'), 2); head.writeUInt32LE(addresses.length, 6);
  parts.push(head);
  addresses.forEach((a, i) => {
    const id = Buffer.alloc(4); id.writeUInt32LE(i + 1);
    const len = Buffer.alloc(2); len.writeUInt16LE(a.length);
    const rest = Buffer.alloc(2 + 2 + 4 * 5 + 9);
    rest.writeUInt16LE(44463, 0); rest.writeUInt16LE(44462, 2);
    parts.push(id, len, Buffer.from(a, 'latin1'), rest);
  });
  return Buffer.concat(parts);
}
// The wire form of a compressed packet (lib/udp.js encode only writes uncompressed ones).
function sealCompressed(plain, session) {
  const body = Buffer.from(plain);
  let seed = session.seed, pos = 2;
  for (; pos + 4 <= body.length; pos += 4) { seed = (body.readUInt32LE(pos) ^ seed) >>> 0; body.writeUInt32LE(seed, pos); }
  for (; pos < body.length; pos++) body[pos] ^= seed & 0xff;
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body, session.initialCrc));
  return Buffer.concat([body, crc.subarray(4 - session.crcBytes)]);
}
function reliable(seq, message, session) {
  const seqHead = Buffer.of(0, 9, 0, 0); seqHead.writeUInt16BE(seq, 2);
  return encode(Buffer.concat([seqHead, message]), session);
}
// Answers a connect with a confirm, then each list of addresses as one LoginClusterStatus.
async function loginServer(t, lists, { answer = true } = {}) {
  const sock = createSocket('udp4');
  await new Promise(r => sock.bind(0, '127.0.0.1', r));
  t.after(() => sock.close());
  const seen = { relay: null, datagrams: 0 };
  sock.on('message', (msg, rinfo) => {
    seen.datagrams++;
    seen.relay = rinfo.port;
    if (!answer || msg[0] !== 0 || msg[1] !== 1) return;
    const code = msg.readUInt32BE(6);
    const confirm = confirmPacket(code);
    const session = confirmation(confirm, code);
    sock.send(confirm, rinfo.port, rinfo.address);
    lists.forEach((list, i) => sock.send(reliable(i, clusterStatus(list), session), rinfo.port, rinfo.address));
  });
  return { port: sock.address().port, sock, seen };
}
async function pickLoopback(port, origin, loginPort) {
  const token = await rootToken(port);
  const sel = await postJson(port, origin, '/api/select-server', { token, target: { host: '127.0.0.1', port: loginPort } });
  assert.equal(sel.status, 200);
}
async function ask(ws, ip) {
  ws.send('0.0.0.0', 0, `SWG-ASK/1 ${ip} 44463`);
  await waitFor(() => verdicts(ws).some(v => v.endsWith(' ' + ip)));
  return verdicts(ws).filter(v => v.endsWith(' ' + ip)).at(-1).split(' ')[0];
}

test('addresses the picked server names are allowed without a click, only while that choice is in use', async t => {
  const { port, origin } = await startGateway(t, { namedGraceMs: 300 });
  const login = await loginServer(t, [['198.51.100.30', '10.0.0.9']]);
  await pickLoopback(port, origin, login.port);
  const ws = await openWs(t, port, origin);
  ws.send('127.0.0.1', login.port, connectPacket());
  await waitFor(() => ws.got.filter(g => g.from === '127.0.0.1:' + login.port).length >= 2);
  assert.equal(await ask(ws, '198.51.100.30'), 'allow', 'public ConnectionServer named by the server');
  assert.equal(await ask(ws, '10.0.0.9'), 'allow', 'private ConnectionServer behind a server on this computer');
  assert.equal(await ask(ws, '198.51.100.31'), 'deny', 'an address the server did not name');
  const state = await selectState(port);
  assert.deepEqual(state.selected.named, ['198.51.100.30', '10.0.0.9'], 'the start page is told which addresses are in use');
  assert.deepEqual(state.blocked, { ip: '198.51.100.31', port: 44463 }, 'an unnamed address still needs the player\'s click');

  // The session that saw them ends and nothing uses them: after the grace period they are refused again.
  ws.close();
  const ws2 = await openWs(t, port, origin);
  assert.equal(await ask(ws2, '198.51.100.30'), 'allow', 'kept for a reconnect');
  await waitFor(async () => (await selectState(port)).selected.named === undefined);
  assert.equal(await ask(ws2, '198.51.100.30'), 'deny', 'an address from an earlier session');
});

// The game opens one relay session per UDP socket: the login one sees the galaxy named, the game one
// talks to it, and the login one closes once the game is in the galaxy.
test('closing the login session does not cut off the game; a zone change or reconnect still works', async t => {
  const { port, origin } = await startGateway(t, { namedGraceMs: 300 });
  const mac = process.platform === 'darwin';
  const galaxyIp = mac ? '127.0.0.1' : '127.0.0.2';
  const game = createSocket('udp4');
  await new Promise(r => game.bind(0, galaxyIp, r));
  t.after(() => game.close());
  game.on('message', (msg, rinfo) => game.send(Buffer.concat([Buffer.from('echo:'), msg]), rinfo.port, rinfo.address));
  const gamePort = game.address().port;
  const login = await loginServer(t, [[galaxyIp]]);
  await pickLoopback(port, origin, login.port);
  const echoes = ws => ws.got.filter(g => g.from === `${galaxyIp}:${gamePort}`).map(g => g.text);

  const a = await openWs(t, port, origin);
  a.send('127.0.0.1', login.port, connectPacket());
  await waitFor(() => a.got.filter(g => g.from === '127.0.0.1:' + login.port).length >= 2);
  const b = await openWs(t, port, origin);
  b.send(galaxyIp, gamePort, 'one');
  await waitFor(() => echoes(b).includes('echo:one'));
  a.close();
  await sleep(500);   // longer than the grace period
  b.send(galaxyIp, gamePort, 'two');
  await waitFor(() => echoes(b).includes('echo:two'));
  assert.equal(await ask(b, galaxyIp), 'allow');
  // Zone change or reconnect: the game's socket closes and a new one opens.
  b.close();
  const c = await openWs(t, port, origin);
  c.send(galaxyIp, gamePort, 'three');
  await waitFor(() => echoes(c).includes('echo:three'));
  await sleep(500);
  c.send(galaxyIp, gamePort, 'four');
  await waitFor(() => echoes(c).includes('echo:four'));
  // Once no session holds it, it lapses.
  c.close();
  const d = await openWs(t, port, origin);
  await waitFor(async () => (await selectState(port)).selected.named === undefined);
  assert.equal(await ask(d, galaxyIp), 'deny');
});

test('a page cannot add an address: its own datagrams and other senders are never read for addresses', async t => {
  const { port, origin } = await startGateway(t);
  const login = await loginServer(t, [], { answer: false });
  await pickLoopback(port, origin, login.port);
  const ws = await openWs(t, port, origin);
  const forged = confirmPacket();
  const session = confirmation(forged, CODE);
  // The page sends the connect, then a forged confirm and status of its own to the server.
  ws.send('127.0.0.1', login.port, connectPacket());
  ws.send('127.0.0.1', login.port, forged);
  ws.send('127.0.0.1', login.port, reliable(0, clusterStatus(['198.51.100.50']), session));
  await waitFor(() => login.seen.datagrams >= 3);
  // Another program on this computer sends a valid confirm and status to the relay's port.
  const other = createSocket('udp4');
  await new Promise(r => other.bind(0, '127.0.0.1', r));
  t.after(() => other.close());
  other.send(forged, login.seen.relay, '127.0.0.1');
  other.send(reliable(0, clusterStatus(['198.51.100.51']), session), login.seen.relay, '127.0.0.1');
  // The picked server answering with the wrong connect code is not believed either.
  const wrong = confirmPacket(CODE ^ 1);
  login.sock.send(wrong, login.seen.relay, '127.0.0.1');
  login.sock.send(reliable(0, clusterStatus(['198.51.100.52']), confirmation(wrong, CODE ^ 1)), login.seen.relay, '127.0.0.1');
  await sleep(100);
  for (const ip of ['198.51.100.50', '198.51.100.51', '198.51.100.52']) assert.equal(await ask(ws, ip), 'deny', ip);
  assert.equal((await selectState(port)).selected.named, undefined);
});

test('another page on this computer cannot open the relay or pick a server', async t => {
  const { port } = await startGateway(t);
  const foreign = 'http://127.0.0.1:1';
  const token = await rootToken(port);
  const sel = await postJson(port, foreign, '/api/select-server', { token, target: { host: '198.51.100.9', port: 44453 } });
  assert.equal(sel.status, 403);
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${foreign}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  const [reply] = await once(sock, 'data');
  assert.match(reply.toString('latin1'), /^HTTP\/1\.1 403/);
});

test(`too many addresses: only the first ${NAMED_MAX} are allowed`, async t => {
  const { port, origin } = await startGateway(t);
  const names = Array.from({ length: NAMED_MAX + 2 }, (_, i) => '198.51.100.' + (60 + i));
  const login = await loginServer(t, [names.slice(0, 5), names.slice(5)]);
  await pickLoopback(port, origin, login.port);
  const ws = await openWs(t, port, origin);
  ws.send('127.0.0.1', login.port, connectPacket());
  await waitFor(() => ws.got.filter(g => g.from === '127.0.0.1:' + login.port).length >= 3);
  for (const [i, ip] of names.entries()) assert.equal(await ask(ws, ip), i < NAMED_MAX ? 'allow' : 'deny', ip);
  const state = await selectState(port);
  assert.equal(state.selected.named.length, NAMED_MAX);
  assert.equal(state.refused.reason, 'too-many');
});

test('sending to a named address does not hold it; only an answer on that session does', async () => {
  const named = createServerNamed({ graceMs: 30 });
  named.reset({ ip: '203.0.113.10', port: 44453 });
  const login = named.observer();
  const confirm = confirmPacket();
  login.out('203.0.113.10', 44453, connectPacket());
  login.in('203.0.113.10', 44453, confirm);
  login.in('203.0.113.10', 44453, reliable(0, clusterStatus(['198.51.100.40']), confirmation(confirm, CODE)));
  const page = named.observer();
  for (let i = 0; i < 20; i++) page.out('198.51.100.40', 44463, Buffer.from('keep me'));
  login.close();
  await sleep(80);
  assert.deepEqual(named.list(), [], 'a page alone cannot keep it open');
  page.close();
});

test('a picked server cannot make the reader unpack without bound', () => {
  const named = createServerNamed();
  named.reset({ ip: '203.0.113.10', port: 44453 });
  const watch = named.observer();
  const confirm = confirmPacket();
  const session = confirmation(confirm, CODE);
  watch.out('203.0.113.10', 44453, connectPacket());
  watch.in('203.0.113.10', 44453, confirm);
  // A fragment that claims a 1 GiB message: refused (LoginChannel allows 128 KiB), nothing allocated or learned.
  const head = Buffer.of(0, 13, 0, 0);
  const claim = Buffer.alloc(8); claim.writeUInt32BE(1 << 30, 0);
  watch.in('203.0.113.10', 44453, encode(Buffer.concat([head, claim]), session));
  // A compressed packet that inflates far past the packet size (zlib bomb): refused by the decoder.
  watch.out('203.0.113.10', 44453, connectPacket());
  watch.in('203.0.113.10', 44453, confirm);
  const bomb = Buffer.concat([Buffer.of(0, 9), deflateSync(Buffer.alloc(1 << 16)), Buffer.of(1)]);
  watch.in('203.0.113.10', 44453, sealCompressed(bomb, session));
  // After both, a normal status is still read: the reader recovers on the next connect.
  watch.out('203.0.113.10', 44453, connectPacket());
  watch.in('203.0.113.10', 44453, confirm);
  watch.in('203.0.113.10', 44453, reliable(0, clusterStatus(['198.51.100.44']), session));
  assert.deepEqual(named.list(), ['198.51.100.44']);
});

test('private or local addresses only behind a private or local server', () => {
  assert.equal(namedVerdict('10.0.0.9', '203.0.113.10').reason, 'private-behind-public');
  assert.equal(namedVerdict('127.0.0.1', '203.0.113.10').ok, false);
  assert.equal(namedVerdict('127.0.0.1', '192.168.1.4').ok, false, 'loopback only behind loopback');
  assert.equal(namedVerdict('192.168.1.5', '192.168.1.4').ok, true);
  assert.equal(namedVerdict('10.0.0.9', '127.0.0.1').ok, true);
  for (const ip of ['169.254.1.1', '224.0.0.1', '0.1.2.3', '255.255.255.255']) assert.equal(namedVerdict(ip, '127.0.0.1').ok, false, ip);
  assert.equal(namedVerdict('198.51.100.30', '203.0.113.10', { allowList: ['203.0.113.0/24'] }).reason, 'not-in-allow-list');

  // Through the reader: a public server naming a private address gets only its public one.
  const named = createServerNamed();
  named.reset({ ip: '203.0.113.10', port: 44453 });
  const watch = named.observer();
  const confirm = confirmPacket();
  watch.out('203.0.113.10', 44453, connectPacket());
  watch.in('203.0.113.10', 44453, confirm);
  watch.in('203.0.113.10', 44453, reliable(0, clusterStatus(['10.0.0.9', '198.51.100.40']), confirmation(confirm, CODE)));
  assert.deepEqual(named.list(), ['198.51.100.40']);
  assert.equal(named.refused().reason, 'private-behind-public');
  // A new server choice drops what the earlier one named, and the old reader learns nothing more.
  named.reset({ ip: '203.0.113.11', port: 44453 });
  assert.deepEqual(named.list(), []);
  watch.in('203.0.113.10', 44453, reliable(1, clusterStatus(['198.51.100.41']), confirmation(confirm, CODE)));
  assert.deepEqual(named.list(), []);
});
