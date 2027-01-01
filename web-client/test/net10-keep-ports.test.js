// NET-10: when the link between page and relay breaks and the page returns in time, the relay gives it the same UDP
// ports back and hands on what the server sent meanwhile. A native client has no such link, so the server must not
// notice one: no other source port, no lost packet, no goodbye.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Socket, createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => randomBytes(16).toString('hex');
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
function frame(port, payload, ip = [127, 0, 0, 1]) {
  return masked(2, Buffer.concat([Buffer.from([...ip, port >> 8, port & 255]), Buffer.from(payload)]));
}
const control = payload => frame(0, payload, [0, 0, 0, 0]);
const term = (port, bytes) => control(Buffer.concat([Buffer.from('SWG-TERM/1'), Buffer.from([127, 0, 0, 1, port >> 8, port & 255]), Buffer.from(bytes)]));

async function openPage(t, relayPort, id) {
  const sock = connect(relayPort, '127.0.0.1');
  t.after(() => sock.destroy());
  sock.on('error', () => {});
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${relayPort}\r\nOrigin: http://127.0.0.1:${relayPort}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  let buf = Buffer.alloc(0), up = false;
  const got = [];
  const page = { sock, got, ended: false, send: (port, text) => sock.write(frame(port, text)), term: (port, bytes) => sock.write(term(port, bytes)),
    crash: () => sock.destroy(), bye: () => sock.write(masked(8, Buffer.from([3, 0xe9]))) };
  sock.on('close', () => { page.ended = true; });
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (!up) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      up = true;
      buf = buf.subarray(end + 4);
    }
    while (buf.length >= 2) {
      let len = buf[1] & 0x7f, h = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); h = 4; }
      if (buf.length < h + len) return;
      if ((buf[0] & 15) === 2) got.push(buf.toString('latin1', h + 6, h + len));
      buf = buf.subarray(h + len);
    }
  });
  await waitFor(() => up);
  if (id) sock.write(control('SWG-RESUME/1 ' + id));
  return page;
}
async function gameServer(t) {
  const sock = createSocket('udp4');
  sock.bind(0, '127.0.0.1');
  await once(sock, 'listening');
  sock.on('error', () => {});
  t.after(() => sock.close());
  const srv = { port: sock.address().port, seen: [], ports: () => [...new Set(srv.seen.map(s => s.from))], tell: (to, text) => sock.send(text, to, '127.0.0.1') };
  sock.on('message', (m, r) => { srv.seen.push({ text: m.toString('latin1'), from: r.port }); });
  return srv;
}
async function setup(t) {
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: ip => ip === '127.0.0.1' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const relayPort = server.address().port;
  const srv = await gameServer(t);
  const hello = async (page, s = srv, text = 'hello') => {
    page.send(s.port, text);
    await waitFor(() => s.seen.some(x => x.text === text));
    return s.seen.find(x => x.text === text).from;
  };
  return { relay, srv, hello, open: id => openPage(t, relayPort, id) };
}
const terms = srv => srv.seen.filter(s => s.text.startsWith('TERM'));

// The measured case: 50 packets a second from the server, link gone for 0.1 s, page moving or standing still.
for (const [name, quietMs] of [['moving (sends at once after the return)', 0], ['standing (silent for 3 s after the return)', 3000]]) {
  test(`link cut for 0.1 s, player ${name}: same port, no packet lost, in order`, async t => {
    const { srv, hello, open } = await setup(t);
    const id = newId();
    let page = await open(id);
    const to = await hello(page);
    const all = page.got;
    let n = 0;
    const timer = setInterval(() => srv.tell(to, 'n' + n++), 20);
    t.after(() => clearInterval(timer));
    await sleep(300);
    // What the relay has handed to the link and the page has not read is gone with the link, and the relay cannot
    // know it. So the link is cut when the page has read everything.
    await waitFor(() => all.length === n);
    page.crash();
    await sleep(100);
    page = await open(id);
    await sleep(quietMs);
    page.send(srv.port, 'again');
    await sleep(300);
    clearInterval(timer);
    await waitFor(() => all.length + page.got.length >= n).catch(() => {});   // what is missing is named below
    await sleep(50);
    assert.deepEqual(srv.ports(), [to], 'the server sees one port only');
    assert.deepEqual([...all, ...page.got], Array.from({ length: n }, (_, i) => 'n' + i));
  });
}

test('every port of the page comes back, also those of further servers, and none is mixed up', async t => {
  const { srv, hello, open } = await setup(t);
  const second = await gameServer(t);
  const id = newId();
  const page = await open(id);
  const a = await hello(page), b = await hello(page, second);
  page.crash();
  await sleep(50);
  srv.tell(a, 'from first');
  second.tell(b, 'from second');
  await sleep(50);
  const back = await open(id);
  await waitFor(() => back.got.length === 2);
  assert.deepEqual([...back.got].sort(), ['from first', 'from second']);
  assert.equal(await hello(back, srv, 'x'), a);
  assert.equal(await hello(back, second, 'x'), b);
});

test('the return is seen before the end of the old link: the old one is ended and its late close changes nothing', async t => {
  const { relay, srv, hello, open } = await setup(t);
  const id = newId();
  const old = await open(id);
  const port = await hello(old);
  old.term(srv.port, 'TERM');
  await sleep(30);
  const back = await open(id);
  await waitFor(() => old.ended);
  assert.equal(await hello(back, srv, 'x'), port);
  await sleep(2300);                         // past the grace time and any deferred close
  assert.equal(back.ended, false);
  assert.equal(relay.stats().activeSessions, 1);
  assert.equal(terms(srv).length, 0);
  assert.equal(await hello(back, srv, 'y'), port);
});

test('a farewell stays owed after the return and leaves once, from the same port', async t => {
  const { srv, hello, open } = await setup(t);
  const id = newId();
  const page = await open(id);
  const port = await hello(page);
  page.term(srv.port, 'TERM');
  await sleep(30);
  page.crash();
  await sleep(100);
  const back = await open(id);               // repeats nothing
  await sleep(100);
  back.bye();
  await waitFor(() => terms(srv).length === 1, 1000);
  await sleep(100);
  assert.deepEqual(terms(srv), [{ text: 'TERM', from: port }]);
});

test('two breaks in a row keep the port', async t => {
  const { srv, hello, open } = await setup(t);
  const id = newId();
  let page = await open(id);
  const port = await hello(page);
  for (const text of ['x', 'y']) {
    page.crash();
    await sleep(60);
    page = await open(id);
    assert.equal(await hello(page, srv, text), port);
  }
});

test('another page (other id, or none) gets neither the port nor the waiting packets', async t => {
  const { srv, hello, open } = await setup(t);
  const id = newId();
  const page = await open(id);
  const port = await hello(page);
  page.term(srv.port, 'TERM');
  await sleep(30);
  page.crash();
  await sleep(50);
  srv.tell(port, 'private');
  const other = await open(newId()), bare = await open(null);
  assert.notEqual(await hello(other, srv, 'other'), port);
  assert.notEqual(await hello(bare, srv, 'bare'), port);
  const back = await open(id);               // and the wrong ids did not use the place up
  await waitFor(() => back.got.includes('private'));
  assert.equal(other.got.length + bare.got.length, 0);
  assert.equal(await hello(back, srv, 'x'), port);
  assert.equal(terms(srv).length, 0);
});

test('no return: the farewell leaves after the grace time from the same port, then the port is closed', async t => {
  const { relay, srv, hello, open } = await setup(t);
  const id = newId();
  const page = await open(id);
  const port = await hello(page);
  page.term(srv.port, 'TERM');
  await sleep(30);
  page.crash();
  await waitFor(() => terms(srv).length === 1);
  assert.equal(terms(srv)[0].from, port);
  await sleep(50);
  assert.equal(relay.farewellStats().waiting, 0);
  const late = await open(id);
  assert.notEqual(await hello(late, srv, 'late'), port);
});

test('what the server sends while the page is away is kept up to 4 MiB, oldest first', async t => {
  const { srv, hello, open } = await setup(t);
  const id = newId();
  const page = await open(id);
  const port = await hello(page);
  page.crash();
  await sleep(50);
  const fill = 'x'.repeat(8000);
  for (let i = 0; i < 600; i++) {            // 4.8 MB
    srv.tell(port, `${i}:${fill}`);
    if (i % 20 === 19) await sleep(2);
  }
  await sleep(50);
  const back = await open(id);
  await sleep(500);
  const nums = back.got.map(s => parseInt(s, 10));
  assert.ok(nums.length > 480 && nums.length < 530, `kept ${nums.length}`);
  assert.deepEqual(nums, nums.map((_, i) => i));
});

test('what still waited in the relay when the link broke is handed on after the return, before what came later', async t => {
  const { relay, srv, hello, open } = await setup(t);
  const id = newId();
  const page = await open(id);
  const port = await hello(page);
  page.sock.pause();                         // the page is busy and reads nothing
  const fill = 'x'.repeat(1000);
  let n = 0;
  while (relay.health().peaks.toPageBytes < 2e6 && n < 30000) {
    srv.tell(port, `${n++}:${fill}`);
    if (n % 20 === 0) await sleep(1);
  }
  await sleep(50);
  assert.equal(relay.health().losses.toPageFull, 0);
  page.crash();
  await sleep(50);
  for (let i = 0; i < 5; i++) srv.tell(port, `${n++}:${fill}`);
  await sleep(50);
  const back = await open(id);
  await waitFor(() => back.got.length && parseInt(back.got.at(-1), 10) === n - 1);
  const nums = back.got.map(s => parseInt(s, 10));
  assert.ok(nums.length > 1800, `handed on ${nums.length}`);
  assert.deepEqual(nums, nums.map((_, i) => n - nums.length + i));
});

test('a server port that closes while the page is away: the page hears it after the return, and its port stays', async t => {
  const linked = new Map(), connect = Socket.prototype.connect;
  Socket.prototype.connect = function (port, ...rest) { linked.set(port, this); return connect.call(this, port, ...rest); };
  t.after(() => { Socket.prototype.connect = connect; });
  const { srv, hello, open } = await setup(t);
  const second = await gameServer(t), third = await gameServer(t), id = newId();
  const page = await open(id);
  await hello(page);
  const b = await hello(page, second), c = await hello(page, third);
  page.crash();
  await sleep(50);
  // Windows names it ECONNRESET, Linux ECONNREFUSED.
  linked.get(second.port).emit('error', Object.assign(new Error('closed'), { code: 'ECONNRESET' }));
  linked.get(third.port).emit('error', Object.assign(new Error('closed'), { code: 'ECONNREFUSED' }));
  linked.get(third.port).emit('error', Object.assign(new Error('passes'), { code: 'EHOSTUNREACH' }));
  const back = await open(id);
  await waitFor(() => back.got.length === 2);
  assert.deepEqual([...back.got].sort(), [second, third].map(s => `SWG-ICMP/1 unreach 127.0.0.1 ${s.port}`).sort());
  // The same after the return: nobody loses a port.
  linked.get(second.port).emit('error', Object.assign(new Error('passes'), { code: 'EHOSTUNREACH' }));
  assert.equal(await hello(back, second, 'x'), b);
  assert.equal(await hello(back, third, 'x'), c);
});
