import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';

const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const MAX_FRAME_BYTES = 65507 + 6;

function makeClientFrame(payload, { opcode = 2, fin = true, masked = true, rsv = 0, mask = Buffer.from([1, 2, 3, 4]) } = {}) {
  const n = payload.length;
  const headLen = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const out = Buffer.allocUnsafe(headLen + (masked ? 4 : 0) + n);
  out[0] = (fin ? 0x80 : 0) | rsv | opcode;
  const m = masked ? 0x80 : 0;
  if (headLen === 2) out[1] = m | n;
  else if (headLen === 4) { out[1] = m | 126; out.writeUInt16BE(n, 2); }
  else { out[1] = m | 127; out.writeBigUInt64BE(BigInt(n), 2); }
  let off = headLen;
  if (masked) { out.set(mask, off); off += 4; }
  for (let i = 0; i < n; i++) out[off + i] = masked ? (payload[i] ^ mask[i & 3]) : payload[i];
  return out;
}

function makeDatagramFrame(ip, port, payload) {
  const body = Buffer.allocUnsafe(6 + payload.length);
  ip.split('.').forEach((v, i) => { body[i] = Number(v); });
  body.writeUInt16BE(port, 4);
  payload.copy(body, 6);
  return makeClientFrame(body, { opcode: 2, fin: true });
}

function makeCloseFrame(code, reason = '') {
  const r = Buffer.from(reason, 'utf8');
  const body = Buffer.allocUnsafe(2 + r.length);
  body.writeUInt16BE(code, 0);
  r.copy(body, 2);
  return makeClientFrame(body, { opcode: 8, fin: true });
}

function makeOversizedFrameHeader(opcode = 2, declaredLen = MAX_FRAME_BYTES + 1) {
  const ext = Buffer.allocUnsafe(8);
  ext.writeBigUInt64BE(BigInt(declaredLen), 0);
  const head = Buffer.allocUnsafe(10);
  head[0] = 0x80 | opcode;
  head[1] = 0x80 | 127;
  ext.copy(head, 2);
  return head;
}

function decodeServerFrames(raw) {
  const hdrEnd = raw.indexOf('\r\n\r\n');
  const buf = hdrEnd >= 0 ? raw.subarray(hdrEnd + 4) : raw;
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f;
    let h = 2;
    if (len === 126) {
      if (off + 4 > buf.length) break;
      len = buf.readUInt16BE(off + 2);
      h = 4;
    } else if (len === 127) {
      if (off + 10 > buf.length) break;
      len = Number(buf.readBigUInt64BE(off + 2));
      h = 10;
    }
    if (off + h + len > buf.length) break;
    frames.push({ opcode, data: buf.subarray(off + h, off + h + len) });
    off += h + len;
  }
  return frames;
}

class MockUdpSocket extends EventEmitter {
  constructor() {
    super();
    this.closed = false;
    this.connected = false;
    this._port = 40000;
    this.onSend = null;
  }
  unref() { return this; }
  address() { return { address: '0.0.0.0', port: this._port, family: 'IPv4' }; }
  bind(port, _addr, cb) {
    queueMicrotask(() => {
      if (port) this._port = port;
      cb?.();
      this.emit('listening');
    });
  }
  connect(_port, _ip, cb) {
    this.connected = true;
    queueMicrotask(() => cb?.(null));
  }
  disconnect() { this.connected = false; }
  send(payload, a, b, c) {
    const cb = typeof a === 'function' ? a : c;
    if (this.onSend) return this.onSend(payload, cb);
    queueMicrotask(() => cb?.(null));
  }
  close(cb) {
    if (this.closed) { cb?.(); return; }
    this.closed = true;
    queueMicrotask(() => cb?.());
  }
}

function withMockCreateSocket(factory) {
  const orig = dgram.createSocket;
  dgram.createSocket = factory;
  syncBuiltinESMExports();
  return () => {
    dgram.createSocket = orig;
    syncBuiltinESMExports();
  };
}

function makeFakeServer(port) {
  const server = new EventEmitter();
  server.address = () => ({ address: '127.0.0.1', port, family: 'IPv4' });
  return server;
}

function makeFakeSocket() {
  const sock = new EventEmitter();
  sock.remoteAddress = '127.0.0.1';
  sock.writable = true;
  sock.destroyed = false;
  sock.writableLength = 0;
  sock.written = [];
  sock.paused = false;
  sock.setNoDelay = () => {};
  sock.pause = () => { sock.paused = true; };
  sock.resume = () => { sock.paused = false; };
  sock.write = chunk => { sock.written.push(Buffer.from(chunk)); return true; };
  sock.end = chunk => {
    if (chunk) sock.written.push(Buffer.from(chunk));
    sock.writable = false;
  };
  sock.destroy = () => {
    if (sock.destroyed) return;
    sock.destroyed = true;
    sock.writable = false;
    sock.emit('close');
  };
  return sock;
}

function emitUpgrade(server, sock, port, head = Buffer.alloc(0)) {
  const local = `127.0.0.1:${port}`;
  server.emit('upgrade', {
    method: 'GET',
    url: '/udp',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    rawHeaders: ['Host', local, 'Origin', `http://${local}`],
    headers: {
      host: local,
      origin: `http://${local}`,
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-version': '13',
      'sec-websocket-key': WS_KEY,
    },
    socket: { remoteAddress: '127.0.0.1' },
  }, sock, head);
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) await new Promise(r => queueMicrotask(r));
}

test('FrameReader.push stops immediately after valid Close frame before trailing malformed frame', () => {
  const validPayload = Buffer.from([127, 0, 0, 1, 0x13, 0x88, 0xde, 0xad]);
  const trailingMalformed = [
    makeClientFrame(Buffer.from('bad'), { opcode: 3 }),
    makeCloseFrame(1005),
    makeClientFrame(Buffer.from([0xff, 0xfe]), { opcode: 8 }),
    makeOversizedFrameHeader(2, MAX_FRAME_BYTES + 1),
    makeClientFrame(Buffer.from('unmasked'), { opcode: 2, masked: false }),
  ];

  for (const bad of trailingMalformed) {
    const reader = new FrameReader();
    const chunk = Buffer.concat([
      makeClientFrame(validPayload, { opcode: 2 }),
      makeCloseFrame(1000, 'bye'),
      bad,
    ]);
    const frames = reader.push(chunk);
    assert.equal(frames.length, 2);
    assert.equal(frames[0].opcode, 2);
    assert.deepEqual(frames[0].data, validPayload);
    assert.equal(frames[1].opcode, 8);
    assert.equal(frames[1].data.readUInt16BE(0), 1000);
  }
});

test('attachUdpRelay drains valid datagram and echoes 1000 when trailing malformed opcode 3 follows Close in same chunk', async () => {
  const trailingCases = [
    { name: 'reserved opcode 3', frame: makeClientFrame(Buffer.from('bad'), { opcode: 3 }) },
    { name: 'invalid UTF-8 Close', frame: makeClientFrame(Buffer.from([0x03, 0xe8, 0xff]), { opcode: 8 }) },
    { name: 'oversized opcode 2 (1009)', frame: makeOversizedFrameHeader(2, MAX_FRAME_BYTES + 1) },
  ];

  for (let i = 0; i < trailingCases.length; i++) {
    const tc = trailingCases[i];
    const sent = [];
    const created = [];
    const restore = withMockCreateSocket(() => {
      const sock = new MockUdpSocket();
      sock.onSend = (payload, cb) => {
        sent.push(Buffer.from(payload));
        queueMicrotask(() => cb?.(null));
      };
      created.push(sock);
      return sock;
    });

    try {
      const port = 46100 + i;
      const server = makeFakeServer(port);
      const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, port);
      await flushMicrotasks();

      const msg = Buffer.from(`before-close-${i}`);
      const chunk = Buffer.concat([
        makeDatagramFrame('127.0.0.1', 51234, msg),
        makeCloseFrame(1000),
        tc.frame,
      ]);
      ws.emit('data', chunk);
      await flushMicrotasks(16);

      const closeFrames = decodeServerFrames(Buffer.concat(ws.written)).filter(f => f.opcode === 8);
      assert.equal(closeFrames.length, 1, `${tc.name}: expected exactly one Close echo`);
      assert.equal(closeFrames[0].data.readUInt16BE(0), 1000, `${tc.name}: must echo client Close 1000`);
      assert.equal(sent.length, 1, `${tc.name}: valid datagram before Close must be drained`);
      assert.deepEqual(sent[0], msg, `${tc.name}: drained payload mismatch`);
      assert.equal(relay.stats().packetsIn, 1, `${tc.name}: packetsIn must be 1`);
      assert.equal(relay.stats().droppedPackets, 0, `${tc.name}: droppedPackets must be 0`);
      assert.equal(relay.stats().activeSessions, 0, `${tc.name}: activeSessions must be 0`);
      for (const sock of created) assert.equal(sock.closed, true, `${tc.name}: UDP socket must be closed`);
    } finally {
      restore();
    }
  }
});

test('attachUdpRelay does not increment droppedPackets for late onSent error after closed === true', async () => {
  const created = [];
  const pending = [];
  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket();
    sock.onSend = (payload, cb) => {
      pending.push({ payload: Buffer.from(payload), cb });
    };
    created.push(sock);
    return sock;
  });

  try {
    const server = makeFakeServer(46200);
    const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
    const ws = makeFakeSocket();
    emitUpgrade(server, ws, 46200);
    await flushMicrotasks();

    const p1 = Buffer.from('teardown-err');
    const p2 = Buffer.from('teardown-ok');
    ws.emit('data', makeDatagramFrame('127.0.0.1', 52001, p1));
    await flushMicrotasks();
    ws.emit('data', makeDatagramFrame('127.0.0.1', 52001, p2));
    await flushMicrotasks();
    assert.equal(pending.length, 2);

    // Tear down session while both UDP sends are still in flight.
    relay.close();
    assert.equal(relay.stats().activeSessions, 0);
    assert.equal(relay.stats().droppedPackets, 0);

    // Late teardown error (e.g. ECANCELED/EBADF/ECONNREFUSED) after closed === true must not count as dropped.
    pending[0].cb(Object.assign(new Error('ECANCELED'), { code: 'ECANCELED' }));
    assert.equal(relay.stats().droppedPackets, 0);
    assert.equal(relay.stats().packetsIn, 0);

    // Late OS success callback after closed === true still accurately counts packetsIn/bytesIn.
    pending[1].cb(null);
    assert.equal(relay.stats().droppedPackets, 0);
    assert.equal(relay.stats().packetsIn, 1);
    assert.equal(relay.stats().bytesIn, p2.length);
  } finally {
    restore();
  }
});
