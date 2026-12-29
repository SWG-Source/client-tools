// NET-12: every place where the relay can lose a datagram has its own number, link breaks and returns are counted, and
// one line of numbers goes to the local log. stats() keeps its shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(5);
  }
}
function masked(opcode, body) {
  const mask = randomBytes(4), out = Buffer.from(body);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
  const head = out.length < 126 ? [0x80 | opcode, 0x80 | out.length] : [0x80 | opcode, 0xfe, out.length >> 8, out.length & 255];
  return Buffer.concat([Buffer.from(head), mask, out]);
}
const frame = (port, payload, ip = [127, 0, 0, 1]) => masked(2, Buffer.concat([Buffer.from([...ip, port >> 8, port & 255]), Buffer.from(payload)]));
async function setup(t, opts = {}) {
  const lines = [];
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: ip => ip === '127.0.0.1', log: m => lines.push(m), ...opts });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const srv = createSocket('udp4');
  srv.bind(0, '127.0.0.1');
  await once(srv, 'listening');
  const seen = [];
  srv.on('message', (m, r) => seen.push({ text: m.toString(), port: r.port }));
  t.after(() => { relay.close(); server.close(); srv.close(); });
  const open = async id => {
    const port = server.address().port, sock = connect(port, '127.0.0.1');
    t.after(() => sock.destroy());
    sock.on('error', () => {});
    sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await once(sock, 'data');
    if (id) sock.write(frame(0, 'SWG-RESUME/1 ' + id, [0, 0, 0, 0]));
    return sock;
  };
  const hello = async sock => {
    const n = seen.length;
    sock.write(frame(srv.address().port, 'hello'));
    await waitFor(() => seen.length > n);
    return seen.at(-1).port;
  };
  const one = cause => {   // exactly this cause, exactly once
    assert.deepEqual(Object.fromEntries(Object.entries(relay.health().losses).filter(([, n]) => n)), { [cause]: 1 });
  };
  return { relay, srv, open, hello, lines, one };
}
const total = relay => Object.values(relay.health().losses).reduce((a, b) => a + b, 0);

test('a refused address, a bad frame and an unknown sender each raise their own number by one', async t => {
  let env = await setup(t);
  let ws = await env.open();
  ws.write(frame(9, 'x', [8, 8, 8, 8]));
  await waitFor(() => total(env.relay) > 0);
  env.one('refused');
  env = await setup(t);
  ws = await env.open();
  ws.write(masked(2, Buffer.from('abc')));
  await waitFor(() => total(env.relay) > 0);
  env.one('badFrame');
  env = await setup(t);
  ws = await env.open();
  const to = await env.hello(ws);
  env.srv.send('reply', to, '127.0.0.1');   // the port accepts other senders after the first answer
  await sleep(50);
  const stranger = createSocket('udp4');
  t.after(() => stranger.close());
  stranger.send('x', to, '127.0.0.1');
  await waitFor(() => total(env.relay) > 0);
  env.one('toPageUnknown');
  assert.equal(env.relay.stats().droppedPackets, 1);
});

test('a page that does not read: what no longer fits is counted, and the fullest queue is known', async t => {
  const env = await setup(t);
  const ws = await env.open();
  const to = await env.hello(ws);
  ws.pause();
  const big = Buffer.alloc(8000);
  for (let i = 0; i < 3000 && total(env.relay) === 0; i++) {
    env.srv.send(big, to, '127.0.0.1');
    if (i % 20 === 19) await sleep(1);
  }
  const h = env.relay.health();
  assert.ok(h.losses.toPageFull > 0);
  assert.equal(total(env.relay), h.losses.toPageFull);
  assert.equal(env.relay.stats().droppedPackets, h.losses.toPageFull);
  assert.ok(h.peaks.toPageBytes > 4e6 && h.peaks.toPageBytes <= 4 * 1024 * 1024);
});

test('breaks, returns and the longest gap; packets for a page that never returns', async t => {
  const env = await setup(t);
  const id = randomBytes(16).toString('hex');
  let ws = await env.open(id);
  const to = await env.hello(ws);
  ws.destroy();
  await sleep(150);
  ws = await env.open(id);
  await waitFor(() => env.relay.health().link.returns === 1);
  const { breaks, longestGapMs } = env.relay.health().link;
  assert.equal(breaks, 1);
  assert.ok(longestGapMs >= 130 && longestGapMs < 1000, String(longestGapMs));
  assert.equal(total(env.relay), 0);
  ws.destroy();
  await sleep(50);
  env.srv.send('lost', to, '127.0.0.1');
  await waitFor(() => total(env.relay) > 0);
  env.one('awayEnded');
  assert.equal(env.relay.health().link.breaks, 2);
});

test('the log gets one line of numbers without address or id; an orderly close logs nothing', async t => {
  const env = await setup(t);
  let ws = await env.open(randomBytes(16).toString('hex'));
  await env.hello(ws);
  ws.write(masked(8, Buffer.from([3, 0xe9])));
  await sleep(100);
  env.relay.close();
  const quiet = env.lines.filter(l => /lost since start/.test(l));
  assert.equal(quiet.length, 0);
  ws = await env.open();
  for (let i = 0; i < 5; i++) ws.write(frame(9, 'x', [8, 8, 8, 8]));
  await waitFor(() => total(env.relay) === 5);
  env.relay.close();
  const got = env.lines.filter(l => /lost since start/.test(l));
  assert.equal(got.length, 1);
  assert.match(got[0], /refused=5; link breaks 0, returns 0/);
  assert.doesNotMatch(got[0], /\d+\.\d+\.\d+\.\d+|[0-9a-f]{32}/);
});
