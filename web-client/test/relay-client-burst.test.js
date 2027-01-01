import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

function frame(p) {
  const m = randomBytes(4);
  const b = Buffer.from(p);
  for (let i = 0; i < b.length; i++) b[i] ^= m[i & 3];
  const h = b.length < 126
    ? Buffer.from([0x82, 0x80 | b.length])
    : Buffer.from([0x82, 0xfe, b.length >> 8, b.length & 255]);
  return Buffer.concat([h, m, b]);
}

test('relay forwards a 400-datagram client->server burst in one WebSocket chunk (native: no in-flight cap)', async t => {
  const srv = createSocket('udp4');
  await new Promise(r => srv.bind(0, '127.0.0.1', r));
  srv.setRecvBufferSize(4194304); // receiver must not be the bottleneck
  let got = 0;
  srv.on('message', () => got++);
  const server = createServer();
  const relay = attachUdpRelay(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const s = connect(port, '127.0.0.1');
  t.after(() => {
    s.destroy();
    server.closeAllConnections?.();
    server.close();
    srv.close();
  });
  await once(s, 'connect');
  s.write(
    `GET /udp HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${port}\r\n` +
    `Origin: http://127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n` +
    `Sec-WebSocket-Version: 13\r\n\r\n`,
  );
  await once(s, 'data');
  const a = Buffer.from([127, 0, 0, 1, 0, 0]);
  a.writeUInt16BE(srv.address().port, 4);
  const N = 400;
  const fs = [];
  for (let i = 0; i < N; i++) fs.push(frame(Buffer.concat([a, Buffer.alloc(496, 1)])));
  s.write(Buffer.concat(fs));
  await new Promise(r => setTimeout(r, 500));
  assert.equal(got, N, `client->server ${got} of ${N}, relay dropped ${relay.stats().droppedPackets}`);
});
