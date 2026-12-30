// R2-NET-01: gateway resolver for the shim's SWG_UDP_RESOLVE, bound to the relay policy.
// R2-NET-03: the relay's UDP socket asks for native's 4 MiB receive buffer and reports the grant.
// All against the real relay and gateway routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { attachUdpRelay, RELAY_RECV_BUFFER } from '../lib/udp-relay.js';
import { validResolveName } from '../lib/native-app.js';

function appFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-r2net-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), game = join(root, 'game');
  mkdirSync(app); mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(game, 'client.cfg'), '\n');
  return { app, game };
}
async function startGateway(t, native = {}, opts = {}) {
  const f = appFixture(t);
  const game = { requireAssets: async () => ({ edition: 'historical' }),
    status: async () => ({ ready: true, folder: f.game, edition: 'historical' }) };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app, ...native }, ...opts });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const resolve = async (query, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/native/resolve${query}`, { headers });
    return { status: r.status, body: await r.json() };
  };
  return { port, resolve };
}

test('R2-NET-01 resolver answers relay-allowed addresses for a real host name (localhost)', async t => {
  const { resolve } = await startGateway(t);
  const r = await resolve('?name=localhost');
  assert.equal(r.status, 200);
  assert.ok(r.body.includes('127.0.0.1'), JSON.stringify(r.body));
});

test('R2-NET-01 resolver filters by the RESOLVED address: rebinding to a public IP is refused', async t => {
  const answers = { 'login.example.test': ['10.0.0.5'], 'rebind.example.test': ['8.8.8.8'],
    'mixed.example.test': ['8.8.4.4', '203.0.113.7', '192.168.1.2'], 'cluster.example.test': ['203.0.113.7'] };
  const resolveHost = async name => {
    if (!answers[name]) throw Object.assign(Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return answers[name].map(address => ({ address, family: 4 }));
  };
  const plain = await startGateway(t, { resolveHost });
  assert.deepEqual((await plain.resolve('?name=login.example.test')).body, ['10.0.0.5']);
  assert.deepEqual(await plain.resolve('?name=rebind.example.test'), { status: 404, body: { error: 'unresolved' } });
  assert.deepEqual((await plain.resolve('?name=mixed.example.test')).body, ['192.168.1.2']);
  assert.equal((await plain.resolve('?name=cluster.example.test')).status, 404);
  assert.equal((await plain.resolve('?name=missing.example.test')).status, 404);
  // With the operator allow-list the deployment's own public server resolves, nothing else.
  const listed = await startGateway(t, { resolveHost }, { udpAllow: '203.0.113.0/24' });
  assert.deepEqual((await listed.resolve('?name=cluster.example.test')).body, ['203.0.113.7']);
  assert.deepEqual((await listed.resolve('?name=mixed.example.test')).body, ['203.0.113.7', '192.168.1.2']);
  assert.equal((await listed.resolve('?name=rebind.example.test')).status, 404);
});

test('R2-NET-01 resolver bounds names, parameters, origin and rate', async t => {
  let calls = 0;
  const { resolve, port } = await startGateway(t, { resolveHost: async () => { calls++; return [{ address: '10.0.0.1', family: 4 }]; } });
  for (const q of ['', '?name=', '?name=' + 'a'.repeat(254), '?name=a..b', '?name=-a.test', '?name=1.2.3.4',
    '?name=a_b.test', '?name=a%00b', '?name=a&name=b', '?name=a&x=1', '?name=' + 'a'.repeat(64) + '.test'])
    assert.equal((await resolve(q)).status, 400, q);
  assert.equal(calls, 0);
  assert.equal(validResolveName('login.example.test'), true);
  assert.equal(validResolveName('a'.repeat(63) + '.test'), true);
  const cross = await fetch(`http://127.0.0.1:${port}/native/resolve?name=a.test`, { headers: { Origin: 'http://evil.test' } });
  assert.equal(cross.status, 403);
  let busy = 0;
  for (let i = 0; i < 40; i++) if ((await resolve('?name=a.test')).status === 429) busy++;
  assert.ok(busy >= 15, `rate limited ${busy} of 40`);
  assert.ok(calls <= 25, `lookups ${calls}`);
});

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function clientFrame(payload, opcode = 2) {
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}
function addr(ip, port) {
  const b = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { b[i] = Number(n); });
  b.writeUInt16BE(port, 4);
  return b;
}
async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) return false;
    await new Promise(r => setTimeout(r, 5));
  }
  return true;
}
async function openRelay(t, opts) {
  const server = createServer();
  const relay = attachUdpRelay(server, opts);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  const key = randomBytes(16).toString('base64');
  let head = Buffer.alloc(0);
  const onData = d => { head = Buffer.concat([head, d]); };
  sock.on('data', onData);
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await waitFor(() => head.includes('\r\n\r\n'));
  assert.match(head.toString('latin1'), new RegExp(createHash('sha1').update(key + WS_GUID).digest('base64').replace(/[+/]/g, '\\$&')));
  return { relay, sock };
}

test('R2-NET-03 relay UDP socket asks for 4 MiB and reports what the OS grants', async t => {
  const logs = [];
  const { relay } = await openRelay(t, { log: m => logs.push(m) });
  assert.ok(await waitFor(() => logs.length === 1), 'one grant log line');
  const m = /requested (\d+) bytes, granted (\d+)/.exec(logs[0]);
  assert.equal(Number(m[1]), RELAY_RECV_BUFFER);
  const granted = Number(m[2]);
  let max = Infinity, dflt = 0;
  try { max = Number(readFileSync('/proc/sys/net/core/rmem_max', 'utf8')); dflt = Number(readFileSync('/proc/sys/net/core/rmem_default', 'utf8')); } catch {}
  // Linux doubles the request for bookkeeping and caps it at 2 x rmem_max.
  if (Number.isFinite(max)) assert.ok(granted >= Math.min(RELAY_RECV_BUFFER, max), `granted ${granted}, rmem_max ${max}`);
  if (dflt && max > dflt) assert.ok(granted > dflt, `granted ${granted} not above default ${dflt}`);
  assert.equal(relay.stats().activeSessions, 1);
});

test('R2-NET-03 a zone-in burst during a 100 ms gateway stall is not lost in the kernel buffer', async t => {
  const peer = createSocket('udp4');
  await new Promise(r => peer.bind(0, '127.0.0.1', r));
  t.after(() => peer.close());
  let relayAddr = null;
  peer.on('message', (_m, rinfo) => { relayAddr = rinfo; });
  const { sock } = await openRelay(t);
  // The client sends first, so the server is a known peer of this relay socket.
  sock.write(clientFrame(Buffer.concat([addr('127.0.0.1', peer.address().port), Buffer.from('hello')])));
  assert.ok(await waitFor(() => relayAddr !== null));
  let buf = Buffer.alloc(0), frames = 0;
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) break;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + len) break;
      frames++;
      buf = buf.subarray(off + len);
    }
  });
  const COUNT = 800, payload = Buffer.alloc(496, 0x5a);
  let sent = 0;
  for (let i = 0; i < COUNT; i++) peer.send(payload, relayAddr.port, '127.0.0.1', err => { if (!err) sent++; });
  await waitFor(() => sent === COUNT, 2000);
  const until = performance.now() + 100;
  while (performance.now() < until) {} // the gateway's event loop stalls while the burst lands
  assert.ok(await waitFor(() => frames >= COUNT, 3000), `relayed ${frames} of ${COUNT}`);
});
