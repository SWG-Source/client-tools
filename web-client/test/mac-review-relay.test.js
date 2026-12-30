// MAC review (board 22 Dec 04:05), relay points:
// 3. A datagram queued before an approval is withdrawn must not go out: the live policy is checked
//    again when the queue drains.
// 4. A changed verdict that could not be written (the page was not reading) is sent once it reads again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
function frame(ip, port, payload) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  const body = Buffer.concat([head, Buffer.from(payload)]);
  const mask = randomBytes(4);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([0x82, 0x80 | body.length]), mask, body]);
}
function upgrade(port) {
  const key = randomBytes(16).toString('base64');
  return { key, text: `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n` };
}
async function udpServer(t) {
  const srv = createSocket('udp4');
  srv.bind(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => srv.close());
  const got = [];
  srv.on('message', m => got.push(m.toString()));
  return { port: srv.address().port, got };
}

test('point 3: datagrams queued before an approval is withdrawn are refused when the queue drains', async t => {
  const dst = await udpServer(t);
  // The approval holds when the datagrams arrive and is withdrawn before they can leave: they are
  // queued because the relay's UDP socket is still binding (frames sent with the upgrade request).
  // Each datagram is checked once on arrival (approved); any later check sees the withdrawal.
  let calls = 0;
  const blocked = [];
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: () => ++calls <= 3, onBlocked: (ip, p) => blocked.push(`${ip}:${p}`) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const { text } = upgrade(server.address().port);
  const sock = connect(server.address().port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  const frames = [1, 2, 3].map(i => frame('127.0.0.1', dst.port, 'queued' + i));
  sock.write(Buffer.concat([Buffer.from(text), ...frames]));
  await sleep(300);
  assert.deepEqual(dst.got, [], 'nothing left after the approval was withdrawn');
  assert.equal(blocked.length >= 1, true, 'the refusals were recorded');
});

test('point 4: a changed verdict that could not be written is sent when the page reads again', async t => {
  const dst = await udpServer(t);
  let approved = true;
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: () => approved });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); });
  const { key, text } = upgrade(server.address().port);
  const sock = connect(server.address().port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(text);
  let buf = Buffer.alloc(0);
  sock.on('data', d => { buf = Buffer.concat([buf, d]); });
  await sleep(50);
  assert.ok(buf.toString('latin1').includes(createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')));
  sock.write(frame('0.0.0.0', 0, 'SWG-LIVE/1'));
  sock.write(frame('0.0.0.0', 0, `SWG-ASK/1 127.0.0.1 ${dst.port}`));
  await sleep(50);
  assert.ok(buf.toString('latin1').includes('SWG-VERDICT/1 allow 127.0.0.1'));
  // The page stops reading; the relay's buffer fills with echoed datagrams.
  sock.pause();
  const echo = createSocket('udp4');
  echo.bind(0, '127.0.0.1');
  await once(echo, 'listening');
  t.after(() => echo.close());
  sock.write(frame('127.0.0.1', echo.address().port, 'hi'));
  const [, rinfo] = await once(echo, 'message');
  const big = Buffer.alloc(8000, 1);
  for (let r = 0; r < 80; r++) {   // paced, so the relay's UDP receive buffer does not drop them
    for (let i = 0; i < 50; i++) echo.send(big, rinfo.port, '127.0.0.1');
    await sleep(15);
  }
  // Top the buffer up to within a few bytes of its cap with 1-byte datagrams (9 bytes per frame).
  const tiny = Buffer.alloc(1, 2);
  for (let r = 0; r < 60; r++) {
    for (let i = 0; i < 100; i++) echo.send(tiny, rinfo.port, '127.0.0.1');
    await sleep(10);
  }
  await sleep(300);
  approved = false;
  relay.policyChanged();   // the deny cannot be written now
  await sleep(50);
  buf = Buffer.alloc(0);
  sock.resume();           // the page reads again
  await sleep(400);
  sock.write(frame('0.0.0.0', 0, 'SWG-LIVE/1'));
  await sleep(200);
  assert.ok(buf.toString('latin1').includes('SWG-VERDICT/1 deny 127.0.0.1'), 'the deny arrives once the page reads');
});
