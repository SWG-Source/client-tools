// Commit 7 (OPT-3): lib/udp-relay.js primary ECONNREFUSED without connected peer,
// immediate 2-byte control-frame validation, 64-bit Uint8Array FrameReader, and copyWithin pending queue compaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { attachUdpRelay, FrameReader, relayAllowed } from '../lib/udp-relay.js';

function maskFrame(opcode, payload, fin = true) {
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const b0 = (fin ? 0x80 : 0) | opcode;
  let hdr;
  if (payload.length < 126) {
    hdr = Buffer.from([b0, 0x80 | payload.length]);
  } else if (payload.length <= 0xffff) {
    hdr = Buffer.alloc(4);
    hdr[0] = b0; hdr[1] = 0x80 | 126; hdr.writeUInt16BE(payload.length, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = b0; hdr[1] = 0x80 | 127; hdr.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, masked]);
}

function makeFakeUdpSocket(port, onSend) {
  const sock = new EventEmitter();
  sock.closed = false;
  sock.bind = function (_p, _addr, cb) {
    queueMicrotask(() => {
      if (sock.closed) return;
      this.emit('listening');
      cb?.();
    });
  };
  sock.address = () => ({ address: '0.0.0.0', port, family: 'IPv4' });
  sock.setRecvBufferSize = () => {};
  sock.connect = (_p, _ip, cb) => cb?.();
  sock.disconnect = () => {};
  sock.close = cb => {
    sock.closed = true;
    queueMicrotask(() => {
      sock.emit('close');
      cb?.();
    });
  };
  sock.send = onSend ?? ((_buf, _port, _ip, cb) => cb?.(null));
  return sock;
}

function makeFakeServerAndWs(keyByte) {
  const server = new EventEmitter();
  server.address = () => ({ address: '127.0.0.1', port: 8080, family: 'IPv4' });
  const socket = new EventEmitter();
  socket.writable = true;
  socket.destroyed = false;
  socket.writableLength = 0;
  socket.remoteAddress = '127.0.0.1';
  socket.localAddress = '127.0.0.1';
  socket.localPort = 8080;
  socket.setTimeout = () => {};
  socket.setNoDelay = () => {};
  socket.pause = () => {};
  socket.resume = () => {};
  socket.write = () => true;
  socket.end = () => {};
  socket.destroy = () => { socket.destroyed = true; socket.emit('close'); };

  const key = Buffer.alloc(16, keyByte).toString('base64');
  const req = {
    url: '/udp',
    method: 'GET',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    rawHeaders: ['Host', '127.0.0.1:8080', 'Origin', 'http://127.0.0.1:8080', 'Upgrade', 'websocket', 'Connection', 'Upgrade', 'Sec-WebSocket-Key', key, 'Sec-WebSocket-Version', '13'],
    headers: {
      host: '127.0.0.1:8080',
      origin: 'http://127.0.0.1:8080',
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': key,
      'sec-websocket-version': '13',
    },
    socket,
  };
  return { server, socket, req };
}

async function flushMicrotasks(rounds = 12) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

test('OPT-3: FrameReader validates 2-byte control headers immediately and handles 64-bit plain Uint8Array', () => {
  const reader = new FrameReader();
  // 2-byte control frame with len=126 must reject immediately without waiting for extended length bytes.
  assert.throws(() => reader.push(new Uint8Array([0x89, 0x80 | 126])), err => err.closeCode === 1002);

  // Plain Uint8Array with 64-bit length field carrying 65513 bytes (exact max datagram + 6).
  const r2 = new FrameReader();
  const payload = Buffer.alloc(65513, 0x5a);
  const frame = new Uint8Array(maskFrame(2, payload));
  const out = r2.push(frame);
  assert.equal(out.length, 1);
  assert.equal(out[0].opcode, 2);
  assert.equal(out[0].data.length, 65513);

  // Oversized 64-bit length must reject with 1009.
  const r3 = new FrameReader();
  const bad = Buffer.alloc(10);
  bad[0] = 0x82; bad[1] = 0x80 | 127; bad.writeBigUInt64BE(65514n, 2);
  assert.throws(() => r3.push(new Uint8Array(bad)), err => err.closeCode === 1009);
});

test('OPT-3: primary udp ECONNREFUSED with no connected peer keeps relay session alive', async () => {
  const origCreateSocket = dgram.createSocket;
  const created = [];
  dgram.createSocket = () => {
    const sock = makeFakeUdpSocket(49200);
    created.push(sock);
    return sock;
  };
  syncBuiltinESMExports();
  try {
    const { server, req } = makeFakeServerAndWs(1);
    const relay = attachUdpRelay(server, { allow: relayAllowed, idleTimeoutMs: 0 });
    server.emit('upgrade', req, req.socket, Buffer.alloc(0));
    await flushMicrotasks();
    assert.equal(relay.stats().activeSessions, 1);
    assert.ok(created.length >= 2, `expected probe + primary socket, got ${created.length}`);
    const primarySock = created[1];
    assert.equal(primarySock.listenerCount('error') > 0, true, 'primary socket must have error listener attached');

    // Emit ECONNREFUSED before any peer is connected.
    primarySock.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    await flushMicrotasks();
    assert.equal(relay.stats().activeSessions, 1, 'session must stay alive on primary ECONNREFUSED');
    relay.close();
  } finally {
    dgram.createSocket = origCreateSocket;
    syncBuiltinESMExports();
  }
});

test('OPT-3: pending queue copyWithin compaction drains 400 queued datagrams before WS Close frame', async () => {
  const origCreateSocket = dgram.createSocket;
  const created = [];
  const sent = [];
  const callbacks = [];
  dgram.createSocket = () => {
    const sock = makeFakeUdpSocket(49201, (buf, port, ip, cb) => {
      if (typeof port === 'function') { cb = port; }
      sent.push(Buffer.from(buf));
      callbacks.push(cb);
    });
    created.push(sock);
    return sock;
  };
  syncBuiltinESMExports();
  try {
    const { server, socket, req } = makeFakeServerAndWs(2);
    const relay = attachUdpRelay(server, { allow: relayAllowed, idleTimeoutMs: 0 });
    server.emit('upgrade', req, socket, Buffer.alloc(0));
    await flushMicrotasks();
    assert.ok(created.length >= 2, `expected probe + primary socket, got ${created.length}`);

    const frames = [];
    for (let i = 0; i < 400; i++) {
      const p = Buffer.alloc(8);
      p[0] = 127; p[1] = 0; p[2] = 0; p[3] = 1;
      p.writeUInt16BE(41002, 4);
      p.writeUInt16BE(i, 6);
      frames.push(maskFrame(2, p));
    }
    frames.push(maskFrame(8, Buffer.from([0x03, 0xe8])));
    socket.emit('data', Buffer.concat(frames));

    // Drain all async UDP send callbacks until queue empties.
    let guard = 0;
    while (callbacks.length > 0 && guard++ < 1000) {
      const cb = callbacks.shift();
      cb?.(null);
      await flushMicrotasks(2);
    }
    await flushMicrotasks();
    assert.equal(sent.length, 400, `expected all 400 datagrams drained before WS Close, got ${sent.length}`);
    for (let i = 0; i < 400; i++) {
      assert.equal(sent[i].readUInt16BE(0), i, `datagram sequence mismatch at index ${i}`);
    }
    assert.equal(relay.stats().activeSessions, 0, 'session must close cleanly after draining queued datagrams');
    relay.close();
  } finally {
    dgram.createSocket = origCreateSocket;
    syncBuiltinESMExports();
  }
});
