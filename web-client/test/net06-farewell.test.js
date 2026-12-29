// NET-06: a closed, reloaded or crashed tab must end its SOE connections like native does. The
// client hands the relay the finished Terminate datagram of each open connection ("SWG-TERM/1"
// to 0.0.0.0:0). When the WebSocket ends while one is still owed, the relay sends it from the same
// UDP port before closing it: at once after a close frame, after a short grace after an abnormal
// end, and not at all if the same connection comes back (or the client already sent it itself).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(10);
  }
}
function masked(opcode, body) {
  const mask = randomBytes(4);
  const out = Buffer.from(body);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | out.length]), mask, out]);
}
function datagram(ip, port, payload) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return masked(2, Buffer.concat([head, Buffer.from(payload)]));
}
function farewell(ip, port, payload) {
  const addr = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { addr[i] = Number(n); });
  addr.writeUInt16BE(port, 4);
  return datagram('0.0.0.0', 0, Buffer.concat([Buffer.from('SWG-TERM/1', 'latin1'), addr, Buffer.from(payload)]));
}
async function openWs(t, port) {
  const key = randomBytes(16).toString('base64');
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  let buf = Buffer.alloc(0), upgraded = false;
  const got = [];
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      assert.ok(buf.subarray(0, end).toString('latin1').includes(createHash('sha1').update(key + WS_GUID).digest('base64')));
      upgraded = true;
      buf = buf.subarray(end + 4);
    }
    while (buf.length >= 2) {
      const len = buf[1] & 0x7f;
      if (buf.length < 2 + len) return;
      got.push(buf.subarray(2, 2 + len).subarray(6).toString('latin1'));
      buf = buf.subarray(2 + len);
    }
  });
  await waitFor(() => upgraded);
  return {
    sock, got,
    send: (ip, p, payload) => sock.write(datagram(ip, p, payload)),
    farewell: (ip, p, payload) => sock.write(farewell(ip, p, payload)),
    resume: id => sock.write(datagram('0.0.0.0', 0, 'SWG-RESUME/1 ' + id)),   // NET-03 page socket id
    closeFrame: () => sock.write(masked(8, Buffer.from([0x03, 0xe9]))),   // 1001 going away (tab closed)
    crash: () => sock.destroy(),                                          // no close frame
  };
}
// A UDP "login server" that answers and records everything it receives with the source port.
async function setup(t) {
  const srv = createSocket('udp4');
  srv.bind(0, '127.0.0.1');
  await once(srv, 'listening');
  const seen = [];
  srv.on('message', (m, r) => {
    seen.push({ text: m.toString('latin1'), from: r.port });
    srv.send(Buffer.concat([Buffer.from('ok:'), m]), r.port, r.address);
  });
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: ip => ip === '127.0.0.1' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); srv.close(); });
  const port = srv.address().port;
  const connectPage = async (id = randomBytes(16).toString('hex')) => {
    const ws = await openWs(t, server.address().port);
    ws.resume(id);
    ws.id = id;
    ws.send('127.0.0.1', port, 'hello');
    await waitFor(() => ws.got.includes('ok:hello'));
    return ws;
  };
  const terms = () => seen.filter(s => s.text === 'TERM');
  const portOf = text => seen.find(s => s.text === text)?.from;
  return { relay, port, connectPage, seen, terms, portOf, serverPort: async () => server.address().port };
}

test('tab closed or reloaded (close frame): the Terminate leaves at once from the connection\'s own port', async t => {
  const env = await setup(t);
  const ws = await env.connectPage();
  ws.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  const t0 = Date.now();
  ws.closeFrame();
  await waitFor(() => env.terms().length === 1, 1000);
  assert.ok(Date.now() - t0 < 500, 'sent without the grace wait');
  assert.equal(env.terms()[0].from, env.portOf('hello'), 'same source port as the session');
  await sleep(100);
  assert.equal(env.terms().length, 1);
  assert.equal(env.relay.farewellStats().sent, 1);
});

test('crash or lost connection (no close frame): the Terminate follows after the short grace', async t => {
  const env = await setup(t);
  const ws = await env.connectPage();
  ws.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  const t0 = Date.now();
  ws.crash();
  await sleep(500);
  assert.equal(env.terms().length, 0, 'not before the grace ends');
  await waitFor(() => env.terms().length === 1, 4000);
  assert.ok(Date.now() - t0 >= 1900);
  assert.equal(env.terms()[0].from, env.portOf('hello'));
});

test('the same connection comes back within the grace: nothing is sent', async t => {
  const env = await setup(t);
  const first = await env.connectPage();
  first.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  first.crash();
  await sleep(200);
  const again = await env.connectPage(first.id);
  again.farewell('127.0.0.1', env.port, 'TERM');   // the shim repeats it on reopen
  await sleep(2500);
  assert.equal(env.terms().length, 0);
  assert.equal(env.relay.farewellStats().resumed, 1);
  // ...and when the page then closes, the farewell is owed again and leaves once.
  again.closeFrame();
  await waitFor(() => env.terms().length === 1, 1000);
});

test('no farewell is owed after the client ended the connection itself, or withdrew it', async t => {
  const env = await setup(t);
  const ws = await env.connectPage();
  ws.farewell('127.0.0.1', env.port, 'TERM');
  ws.send('127.0.0.1', env.port, 'TERM');   // the client's own Terminate
  await waitFor(() => env.terms().length === 1);
  ws.closeFrame();
  await sleep(300);
  assert.equal(env.terms().length, 1, 'not sent twice');
  const ws2 = await env.connectPage();
  ws2.farewell('127.0.0.1', env.port, 'TERM');
  ws2.farewell('127.0.0.1', env.port, '');   // withdrawn (silent disconnect, timeout)
  await sleep(30);
  ws2.closeFrame();
  await sleep(300);
  assert.equal(env.terms().length, 1);
});

test('without a farewell (older client) nothing changes, and refused addresses are never registered', async t => {
  const env = await setup(t);
  const ws = await env.connectPage();
  ws.farewell('127.0.0.9', env.port, 'TERM');   // not allowed by the relay policy
  await sleep(30);
  ws.closeFrame();
  await sleep(300);
  assert.equal(env.terms().length, 0);
  assert.equal(env.relay.farewellStats().registered, 0);
  const old = await env.connectPage();
  old.crash();
  await sleep(2300);
  assert.equal(env.terms().length, 0);
  assert.deepEqual(Object.keys(env.relay.stats()).sort(),
    ['activeSessions', 'bytesIn', 'bytesOut', 'droppedPackets', 'packetsIn', 'packetsOut', 'rejectedOrigins']);
});

test('SHARED 3c: the same page socket reopens but registers nothing yet (idle client): its session is not ended', async t => {
  const env = await setup(t);
  const first = await env.connectPage();
  first.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  first.crash();
  await sleep(200);
  const again = await openWs(t, await env.serverPort());
  again.resume(first.id);                           // reopen names the same page socket, nothing else sent
  await sleep(2500);
  assert.equal(env.terms().length, 0);
});

test('SHARED 6b: another tab holding identical bytes never suppresses a crashed tab\'s farewell', async t => {
  const env = await setup(t);
  const victim = await env.connectPage();
  const other = await env.connectPage();
  victim.farewell('127.0.0.1', env.port, 'TERM');
  other.farewell('127.0.0.1', env.port, 'TERM');    // a copy of the same bytes in another live page
  await sleep(30);
  victim.crash();
  await waitFor(() => env.terms().length === 1, 4000);
  // A third page that registers the same bytes after a crash does not cancel it either.
  const v2 = await env.connectPage();
  v2.farewell('127.0.0.1', env.port, 'TERM2');
  await sleep(30);
  v2.crash();
  await sleep(100);
  other.farewell('127.0.0.1', env.port, 'TERM2');
  await waitFor(() => env.terms().length === 1 && env.seen.some(x => x.text === 'TERM2'), 4000);
});

test('SHARED 3 as shipped: a page without ids that registers the same farewell again after the drop keeps its session', async t => {
  const env = await setup(t);
  const bare = async () => {   // no SWG-RESUME (an older page)
    const ws = await openWs(t, await env.serverPort());
    ws.send('127.0.0.1', env.port, 'hello');
    await waitFor(() => ws.got.includes('ok:hello'));
    return ws;
  };
  const first = await bare();
  first.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  first.crash();
  await sleep(200);
  const again = await bare();
  again.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(2500);
  assert.equal(env.terms().length, 0);
});

test('a different page id registering identical bytes after the crash does not cancel the farewell', async t => {
  const env = await setup(t);
  const victim = await env.connectPage();
  victim.farewell('127.0.0.1', env.port, 'TERM');
  await sleep(30);
  victim.crash();
  await sleep(200);
  const other = await env.connectPage();   // its own id
  other.farewell('127.0.0.1', env.port, 'TERM');
  await waitFor(() => env.terms().length === 1, 4000);
});
