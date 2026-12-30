// NET-01: the relay reaches the deployment's own public login/game servers only through an
// explicit operator allow-list (SWG_UDP_ALLOW); everything else outside loopback/RFC 1918
// stays denied, so the gateway never becomes an open UDP proxy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { attachUdpRelay, parseRelayAllowList, relayAllowed, relayPolicy, RELAY_ALLOW_MAX } from '../lib/udp-relay.js';
import { sameLaunch } from '../public/native/boot.mjs';

test('NET-01 parseRelayAllowList normalizes exact hosts and /16-or-narrower blocks', () => {
  assert.deepEqual(parseRelayAllowList(undefined), []);
  assert.deepEqual(parseRelayAllowList(''), []);
  assert.deepEqual(parseRelayAllowList(' 203.0.113.7 , 198.51.0.0/16\n203.0.113.7/32'),
    ['203.0.113.7/32', '198.51.0.0/16']);
  assert.deepEqual(parseRelayAllowList(['192.0.2.0/24']), ['192.0.2.0/24']);
});

test('NET-01 parseRelayAllowList refuses wide, malformed and non-unicast entries (fail closed)', () => {
  for (const bad of ['0.0.0.0/0', '198.0.0.0/8', '198.51.0.0/15', '203.0.113.7/33', '203.0.113.300',
    '203.0.113', '203.0.113.07', 'example.com', '203.0.113.1/24', '0.1.2.3', '224.0.0.1', '239.1.0.0/16',
    '255.255.255.255', '169.254.1.1', '203.0.113.0/', '-1.0.0.0'])
    assert.throws(() => parseRelayAllowList(bad), /SWG_UDP_ALLOW/, bad);
  assert.throws(() => parseRelayAllowList([42]), /SWG_UDP_ALLOW/);
  assert.throws(() => parseRelayAllowList({}), /SWG_UDP_ALLOW/);
  const many = Array.from({ length: RELAY_ALLOW_MAX + 1 }, (_, i) => `203.0.${i}.1`);
  assert.throws(() => parseRelayAllowList(many), /more than/);
});

test('NET-01 relayPolicy allows listed servers and keeps default deny for every other public address', () => {
  assert.equal(relayPolicy([]), relayAllowed);
  const allow = relayPolicy(['203.0.113.7', '198.51.0.0/16']);
  for (const ip of ['203.0.113.7', '198.51.0.1', '198.51.255.254', '127.0.0.1', '10.2.3.4', '192.168.1.1'])
    assert.equal(allow(ip), true, ip);
  for (const ip of ['203.0.113.8', '198.52.0.1', '198.50.255.255', '8.8.8.8', '1.1.1.1', '0.0.0.0',
    '255.255.255.255', '203.0.113.07', '203.0.113.7 ', '', null, undefined, 3405803783])
    assert.equal(allow(ip), false, String(ip));
});

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function clientFrame(payload) {
  const mask = randomBytes(4);
  const head = payload.length < 126 ? Buffer.from([0x82, 0x80 | payload.length]) : null;
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}
function addr(ip, port) {
  const b = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { b[i] = Number(n); });
  b.writeUInt16BE(port, 4);
  return b;
}
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw Error('timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

test('NET-01 live relay with an allow-list still drops unlisted public destinations and relays loopback', async t => {
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  t.after(() => echo.close());
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: relayPolicy(['203.0.113.0/24']) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const key = randomBytes(16).toString('base64');
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  let buf = Buffer.alloc(0);
  sock.on('data', d => { buf = Buffer.concat([buf, d]); });
  await waitFor(() => buf.includes('\r\n\r\n'));
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  assert.match(buf.toString('latin1'), new RegExp('101[\\s\\S]*' + accept.replace(/[+/]/g, '\\$&')));
  buf = buf.subarray(buf.indexOf('\r\n\r\n') + 4);
  await waitFor(() => relay.stats().activeSessions === 1);

  const denied = ['8.8.8.8', '203.0.114.1', '198.51.100.1', '224.0.0.1', '255.255.255.255'];
  sock.write(Buffer.concat(denied.map(ip => clientFrame(Buffer.concat([addr(ip, 44453), Buffer.from('no')])))));
  await waitFor(() => relay.stats().droppedPackets === denied.length);
  assert.equal(relay.stats().packetsOut, 0);

  sock.write(clientFrame(Buffer.concat([addr('127.0.0.1', echo.address().port), Buffer.from('yes')])));
  await waitFor(() => buf.length >= 2 + 6 + 3);
  assert.deepEqual(buf.subarray(8, 11), Buffer.from('yes'));
  assert.equal(relay.stats().droppedPackets, denied.length);
});

function appFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-net01-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), game = join(root, 'game');
  mkdirSync(app); mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(game, 'client.cfg'), '\n');
  return { app, game };
}
async function startGateway(t, opts) {
  const f = appFixture(t);
  const game = { requireAssets: async () => ({ edition: 'historical' }),
    status: async () => ({ ready: true, folder: f.game, edition: 'historical' }) };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app }, ...opts });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

test('NET-01 gateway mirrors the allow-list to the page and leaves it out when unset', async t => {
  const port = await startGateway(t, { udpAllow: '203.0.113.7,198.51.0.0/16' });
  const config = await (await fetch(`http://127.0.0.1:${port}/native/config.json`)).json();
  assert.deepEqual(config.udpAllow, ['203.0.113.7/32', '198.51.0.0/16']);

  const plain = await startGateway(t, {});
  const cfg2 = await (await fetch(`http://127.0.0.1:${plain}/native/config.json`)).json();
  assert.equal('udpAllow' in cfg2, false);
});

test('NET-01 gateway refuses to start with an invalid or open allow-list', () => {
  for (const bad of ['0.0.0.0/0', '10.0.0.0/8', 'not-an-ip'])
    assert.throws(() => gateway({ host: '', port: '' }, undefined, { udpAllow: bad }), /SWG_UDP_ALLOW/, bad);
});

test('NET-01 page drops malformed allow entries and treats a changed list as a different launch', () => {
  const base = { ready: true, bootId: 'a', edition: 'extra', profileNamespace: 'p', entry: 'e', present: 'draw',
    udp: 'u', archives: true, args: [], cfgs: [] };
  assert.equal(sameLaunch(base, { ...base }), true);
  assert.equal(sameLaunch(base, { ...base, udpAllow: ['203.0.113.7/32'] }), false);
  // malformed or over-wide entries are ignored by the page, so they compare equal to none
  assert.equal(sameLaunch(base, { ...base, udpAllow: ['0.0.0.0/0', '10.0.0.0/8', 7, '1.2.3.4'] }), true);
  assert.equal(sameLaunch({ ...base, udpAllow: ['203.0.113.7/32', '0.0.0.0/0'] },
    { ...base, udpAllow: ['203.0.113.7/32'] }), true);
});
