import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dgram from 'node:dgram';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';

const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const EXPECTED_ACCEPT = createHash('sha1').update(WS_KEY + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
const MAX_FRAME_BYTES = 65507 + 6;
const UNREACH_BURST = 2;

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  const parts = ip.split('.');
  for (let i = 0; i < 4; i++) head[i] = Number(parts[i]);
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, {
  opcode = 2,
  fin = true,
  rsv = 0,
  masked = true,
  mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]),
  forceLen = null,
} = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const mode = forceLen ?? (len < 126 ? 7 : len < 65536 ? 16 : 64);
  const b0 = (fin ? 0x80 : 0) | (rsv & 0x70) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0x00;
  let head;
  if (mode === 7) {
    head = Buffer.from([b0, maskBit | len]);
  } else if (mode === 16) {
    head = Buffer.alloc(4);
    head[0] = b0;
    head[1] = maskBit | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([head, data]);
  const maskedBody = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) maskedBody[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, maskedBody]);
}

function makeDeclaredHeaderFrame({
  opcode = 2,
  fin = true,
  rsv = 0,
  masked = true,
  mode = 16,
  declaredLen,
  extraBytes = 0,
  mask = Buffer.from([0x11, 0x22, 0x33, 0x44]),
}) {
  const b0 = (fin ? 0x80 : 0) | (rsv & 0x70) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0x00;
  let head;
  if (mode === 16) {
    head = Buffer.alloc(4);
    head[0] = b0;
    head[1] = maskBit | 126;
    head.writeUInt16BE(Number(declaredLen), 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(declaredLen), 2);
  }
  const parts = [head];
  if (masked) parts.push(mask);
  if (extraBytes > 0) parts.push(Buffer.alloc(extraBytes, 0x5a));
  return Buffer.concat(parts);
}

function makeDatagramFrame(ip, port, payload, mask) {
  return makeClientFrame(Buffer.concat([addrHeader(ip, port), payload]), { opcode: 2, mask });
}

function makeCloseFrame(code = 1000) {
  const body = Buffer.alloc(2);
  body.writeUInt16BE(code, 0);
  return makeClientFrame(body, { opcode: 8, fin: true });
}

function decodeServerFrames(buf) {
  if (buf.subarray(0, 12).toString('latin1') === 'HTTP/1.1 101') {
    const idx = buf.indexOf('\r\n\r\n');
    if (idx !== -1) buf = buf.subarray(idx + 4);
  }
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f;
    let hdr = 2;
    if (len === 126) {
      if (off + 4 > buf.length) break;
      len = buf.readUInt16BE(off + 2);
      hdr = 4;
    } else if (len === 127) {
      if (off + 10 > buf.length) break;
      len = Number(buf.readBigUInt64BE(off + 2));
      hdr = 10;
    }
    if (off + hdr + len > buf.length) break;
    frames.push({ opcode, data: Buffer.from(buf.subarray(off + hdr, off + hdr + len)) });
    off += hdr + len;
  }
  return frames;
}

async function waitFor(pred, timeoutMs = 2000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise(r => setTimeout(r, 5));
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function startUdpReceiver(t) {
  const sock = dgram.createSocket('udp4');
  const received = [];
  sock.on('message', msg => received.push(Buffer.from(msg)));
  await new Promise(resolve => sock.bind(0, '127.0.0.1', resolve));
  t.after(() => { try { sock.close(); } catch {} });
  return { sock, port: sock.address().port, received };
}

async function startRelay(t, opts = {}) {
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const relay = attachUdpRelay(server, opts);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    relay.close();
    server.closeAllConnections?.();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  return { server, relay, port };
}

function openRawWs(t, port, { head } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/udp',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': WS_KEY,
        'Sec-Fetch-Site': 'same-origin',
      },
    });
    req.on('error', reject);
    req.on('upgrade', (res, socket, upgradeHead) => {
      assert.equal(res.headers['sec-websocket-accept'], EXPECTED_ACCEPT);
      let raw = upgradeHead && upgradeHead.length ? Buffer.from(upgradeHead) : Buffer.alloc(0);
      let closed = false;
      const closePromise = new Promise(r => {
        socket.once('close', () => { closed = true; r(); });
      });
      socket.on('error', () => {});
      socket.on('data', chunk => {
        raw = Buffer.concat([raw, chunk]);
      });
      t.after(() => { if (!socket.destroyed) socket.destroy(); });
      resolve({
        socket,
        getRaw: () => raw,
        frames: () => decodeServerFrames(raw),
        isClosed: () => closed,
        waitClose: () => closePromise,
      });
    });
    req.end(head);
  });
}

test('R2-NET-02: drains 1 and 10 datagrams coalesced in the same TCP chunk before WS Close frame', async t => {
  const { relay, port } = await startRelay(t);
  const sink = await startUdpReceiver(t);

  for (const count of [1, 10]) {
    sink.received.length = 0;
    const beforeIn = relay.stats().packetsIn;
    const ws = await openRawWs(t, port);
    await waitFor(() => relay.stats().activeSessions === 1);

    const frames = [];
    const expected = [];
    for (let i = 0; i < count; i++) {
      const msg = Buffer.from(`r2-net-02-${count}-${i}`);
      expected.push(msg);
      frames.push(makeDatagramFrame('127.0.0.1', sink.port, msg));
    }
    frames.push(makeCloseFrame(1000));
    ws.socket.write(Buffer.concat(frames));

    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
    await waitFor(() => sink.received.length === count, 1000);

    const closeFrame = ws.frames().find(f => f.opcode === 8);
    assert.ok(closeFrame, `count=${count}: must echo Close frame`);
    assert.equal(closeFrame.data.readUInt16BE(0), 1000);
    assert.equal(relay.stats().packetsIn - beforeIn, count, `count=${count}: packetsIn must record all drained datagrams`);
    assert.deepEqual(
      sink.received.map(b => b.toString('utf8')).sort(),
      expected.map(b => b.toString('utf8')).sort(),
      `count=${count}: every datagram must arrive on UDP sink`,
    );
  }
});

test('R2-NET-02: drains 10 datagrams + Close sent in upgrade head before bindPromise resolves', async t => {
  const { relay, port } = await startRelay(t);
  const sink = await startUdpReceiver(t);

  const frames = [];
  const expected = [];
  for (let i = 0; i < 10; i++) {
    const msg = Buffer.from(`head-drain-${i}`);
    expected.push(msg);
    frames.push(makeDatagramFrame('127.0.0.1', sink.port, msg));
  }
  frames.push(makeCloseFrame(1001));
  const payload = Buffer.concat(frames);

  // Send raw HTTP upgrade request + coalesced WS frames in a single TCP write.
  const net = await import('node:net');
  const sock = net.connect(port, '127.0.0.1');
  t.after(() => { if (!sock.destroyed) sock.destroy(); });
  let receivedRaw = Buffer.alloc(0);
  sock.on('data', chunk => { receivedRaw = Buffer.concat([receivedRaw, chunk]); });
  const closedP = new Promise(r => sock.once('close', r));

  await new Promise(r => sock.once('connect', r));
  const reqHead =
    'GET /udp HTTP/1.1\r\n' +
    `Host: 127.0.0.1:${port}\r\n` +
    `Origin: http://127.0.0.1:${port}\r\n` +
    'Connection: Upgrade\r\n' +
    'Upgrade: websocket\r\n' +
    'Sec-WebSocket-Version: 13\r\n' +
    `Sec-WebSocket-Key: ${WS_KEY}\r\n` +
    'Sec-Fetch-Site: same-origin\r\n\r\n';
  sock.write(Buffer.concat([Buffer.from(reqHead), payload]));

  await closedP;
  await waitFor(() => relay.stats().activeSessions === 0);
  await waitFor(() => sink.received.length === 10, 1000);

  const closeFrame = decodeServerFrames(receivedRaw).find(f => f.opcode === 8);
  assert.ok(closeFrame, 'must echo Close frame after draining head datagrams');
  assert.equal(closeFrame.data.readUInt16BE(0), 1001);
  assert.equal(relay.stats().packetsIn, 10);
  assert.deepEqual(
    sink.received.map(b => b.toString('utf8')).sort(),
    expected.map(b => b.toString('utf8')).sort(),
  );
});

test('R2-NET-02: drains datagrams when client calls socket.end() with Close, and ignores trailing frames', async t => {
  const { relay, port } = await startRelay(t);
  const sink = await startUdpReceiver(t);

  const ws = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);

  const frames = [];
  const expected = [];
  for (let i = 0; i < 10; i++) {
    const msg = Buffer.from(`end-drain-${i}`);
    expected.push(msg);
    frames.push(makeDatagramFrame('127.0.0.1', sink.port, msg));
  }
  frames.push(makeCloseFrame(1000));
  frames.push(makeDatagramFrame('127.0.0.1', sink.port, Buffer.from('MUST-BE-IGNORED')));
  ws.socket.end(Buffer.concat(frames));

  await ws.waitClose();
  await waitFor(() => relay.stats().activeSessions === 0);
  await waitFor(() => sink.received.length === 10, 1000);

  assert.equal(relay.stats().packetsIn, 10);
  assert.ok(!sink.received.some(b => b.toString('utf8') === 'MUST-BE-IGNORED'));
  assert.deepEqual(
    sink.received.map(b => b.toString('utf8')).sort(),
    expected.map(b => b.toString('utf8')).sort(),
  );
});

function makeFakeServer(port = 44800) {
  const server = new EventEmitter();
  server.address = () => ({ port });
  return server;
}

function makeFakeSocket() {
  const socket = new EventEmitter();
  socket.destroyed = false;
  socket.writable = true;
  socket.writableLength = 0;
  socket.paused = false;
  socket.pauseCount = 0;
  socket.resumeCount = 0;
  socket.endCount = 0;
  socket.destroyCount = 0;
  socket.written = [];
  socket.pause = () => { socket.pauseCount++; socket.paused = true; };
  socket.resume = () => { socket.resumeCount++; socket.paused = false; };
  socket.setNoDelay = () => {};
  socket.write = chunk => {
    if (socket.destroyed || !socket.writable) return false;
    socket.written.push(Buffer.from(chunk));
    return true;
  };
  socket.end = chunk => {
    socket.endCount++;
    if (chunk) socket.write(chunk);
    socket.writable = false;
  };
  socket.destroy = () => {
    socket.destroyCount++;
    if (socket.destroyed) return;
    socket.destroyed = true;
    socket.writable = false;
    socket.emit('close');
  };
  return socket;
}

function emitUpgrade(server, socket, port = 44800) {
  server.emit('upgrade', {
    url: '/udp',
    method: 'GET',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: `127.0.0.1:${port}`,
      origin: `http://127.0.0.1:${port}`,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': WS_KEY,
      'sec-fetch-site': 'same-origin',
    },
  }, socket, Buffer.alloc(0));
}

class MockUdpSocket extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._port = 41000 + id;
    this.closed = false;
    this.onBind = null;
    this.onConnect = null;
    this.onSend = null;
    this.sendCalls = [];
  }
  unref() {}
  address() { return { address: '0.0.0.0', port: this._port, family: 'IPv4' }; }
  bind(port, _addr, cb) {
    if (this.onBind) return this.onBind(port, cb);
    queueMicrotask(() => {
      if (this.closed) return;
      if (port) this._port = port;
      cb?.();
      this.emit('listening');
    });
  }
  connect(port, ip, cb) {
    if (this.onConnect) return this.onConnect(port, ip, cb);
    queueMicrotask(() => { if (!this.closed) cb?.(null); });
  }
  disconnect() {}
  send(buf, portOrCb, ip, maybeCb) {
    const isConnected = typeof portOrCb === 'function';
    const cb = isConnected ? portOrCb : maybeCb;
    const rec = { len: buf.length, cb, ip: isConnected ? undefined : ip, port: isConnected ? undefined : portOrCb };
    this.sendCalls.push(rec);
    if (this.onSend) return this.onSend(rec);
    queueMicrotask(() => cb(null));
  }
  close(cb) {
    this.closed = true;
    if (cb) queueMicrotask(cb);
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

test('R2-NET-02: waits for bindPromise + inFlightUdp, stops reads, and bounds stalled drain by CLOSE_DRAIN_MS', async t => {
  // Part A: close arrives before bindPromise resolves; holds open until send finishes.
  {
    const created = [];
    let releaseBind = null;
    let primarySock = null;
    const pendingSends = [];
    const restore = withMockCreateSocket(() => {
      const sock = new MockUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) {
        primarySock = sock;
        sock.onBind = (port, cb) => {
          releaseBind = () => {
            sock._port = port;
            cb?.();
            sock.emit('listening');
          };
        };
        sock.onSend = rec => pendingSends.push(rec);
      }
      return sock;
    });
    try {
      const server = makeFakeServer(44801);
      const relay = attachUdpRelay(server, { idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, 44801);
      await flushMicrotasks();

      ws.emit('data', Buffer.concat([
        makeDatagramFrame('127.0.0.1', 50000, Buffer.from('one')),
        makeCloseFrame(1000),
      ]));
      assert.equal(ws.paused, true, 'must pause reads on Close');
      assert.equal(ws.endCount, 0, 'must not close TCP before bindPromise + pendingUdp drain');
      assert.equal(relay.stats().activeSessions, 1);

      // Sending another frame after Close must be completely ignored.
      ws.emit('data', makeDatagramFrame('127.0.0.1', 50000, Buffer.from('ignored')));

      releaseBind();
      await flushMicrotasks();
      assert.equal(primarySock.closed, false, 'must keep UDP open while send is in flight');
      assert.equal(ws.endCount, 0, 'must wait for inFlightUdp');
      assert.equal(pendingSends.length, 1, 'only the pre-close datagram must be sent');
      assert.equal(ws.resumeCount, 0, 'must never resume reads during graceful drain');

      pendingSends.shift().cb(null);
      await flushMicrotasks();
      assert.equal(primarySock.closed, true, 'UDP must close after drain finishes');
      assert.equal(ws.endCount, 1, 'TCP must close with echoed Close frame after drain');
      const closeFrame = decodeServerFrames(Buffer.concat(ws.written)).find(f => f.opcode === 8);
      assert.equal(closeFrame?.data.readUInt16BE(0), 1000);
      assert.equal(relay.stats().activeSessions, 0);
      assert.equal(relay.stats().packetsIn, 1);
    } finally {
      restore();
    }
  }

  // Part B: stalled send callback is bounded by CLOSE_DRAIN_MS = 1000 (and unref'd).
  {
    const origSetTimeout = globalThis.setTimeout;
    const drainTimers = [];
    globalThis.setTimeout = (fn, ms, ...args) => {
      const handle = origSetTimeout(fn, ms, ...args);
      if (ms === 1000) {
        let unreffed = false;
        const origUnref = handle.unref?.bind(handle);
        handle.unref = () => { unreffed = true; return origUnref?.(); };
        drainTimers.push({ fn, ms, isUnreffed: () => unreffed });
      }
      return handle;
    };
    const created = [];
    let primarySock = null;
    const restore = withMockCreateSocket(() => {
      const sock = new MockUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) {
        primarySock = sock;
        sock.onSend = () => {}; // never calls cb
      }
      return sock;
    });
    try {
      const server = makeFakeServer(44802);
      const relay = attachUdpRelay(server, { idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, 44802);
      await flushMicrotasks();

      ws.emit('data', Buffer.concat([
        makeDatagramFrame('127.0.0.1', 50001, Buffer.from('stuck')),
        makeCloseFrame(1000),
      ]));
      await flushMicrotasks();
      assert.equal(drainTimers.length, 1, 'must arm a single 1000ms CLOSE_DRAIN_MS timer');
      assert.equal(drainTimers[0].isUnreffed(), true, 'CLOSE_DRAIN_MS timer must be unref()\'d');
      assert.equal(primarySock.closed, false);
      assert.equal(ws.endCount, 0);

      // Fire the drain timer to simulate 1000ms elapsed.
      drainTimers[0].fn();
      assert.equal(primarySock.closed, true);
      assert.equal(ws.endCount, 1);
      const closeFrame = decodeServerFrames(Buffer.concat(ws.written)).find(f => f.opcode === 8);
      assert.equal(closeFrame?.data.readUInt16BE(0), 1000);
      assert.equal(relay.stats().activeSessions, 0);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      restore();
    }
  }

  // Part C: relay.close() immediately interrupts an in-progress drain with 1001.
  {
    const created = [];
    let primarySock = null;
    const restore = withMockCreateSocket(() => {
      const sock = new MockUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) {
        primarySock = sock;
        sock.onSend = () => {}; // stall drain
      }
      return sock;
    });
    try {
      const server = makeFakeServer(44803);
      const relay = attachUdpRelay(server, { idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, 44803);
      await flushMicrotasks();

      ws.emit('data', Buffer.concat([
        makeDatagramFrame('127.0.0.1', 50002, Buffer.from('stuck')),
        makeCloseFrame(1000),
      ]));
      await flushMicrotasks();
      assert.equal(relay.stats().activeSessions, 1);

      relay.close();
      assert.equal(primarySock.closed, true);
      assert.equal(ws.endCount, 1);
      const closeFrame = decodeServerFrames(Buffer.concat(ws.written)).find(f => f.opcode === 8);
      assert.equal(closeFrame?.data.readUInt16BE(0), 1001);
      assert.equal(relay.stats().activeSessions, 0);
    } finally {
      restore();
    }
  }

  // Part D: immediate teardown preserved on protocol error (1002/1007/1009), socket error, close, end, idle timeout.
  for (const kind of ['proto-1002', 'proto-1009', 'error', 'close', 'end']) {
    const created = [];
    let primarySock = null;
    const restore = withMockCreateSocket(() => {
      const sock = new MockUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) {
        primarySock = sock;
        sock.onSend = () => {}; // would stall if graceful drain ran
      }
      return sock;
    });
    try {
      const server = makeFakeServer(44804);
      const relay = attachUdpRelay(server, { idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, 44804);
      await flushMicrotasks();

      ws.emit('data', makeDatagramFrame('127.0.0.1', 50003, Buffer.from('inflight')));
      await flushMicrotasks();
      assert.equal(primarySock.closed, false);

      if (kind === 'proto-1002') {
        ws.emit('data', makeClientFrame(Buffer.from('bad'), { opcode: 3 }));
      } else if (kind === 'proto-1009') {
        ws.emit('data', makeDeclaredHeaderFrame({ opcode: 2, mode: 16, declaredLen: MAX_FRAME_BYTES + 1 }));
      } else {
        ws.emit(kind, kind === 'error' ? new Error('boom') : undefined);
      }

      assert.equal(primarySock.closed, true, `${kind}: must tear down UDP immediately`);
      assert.equal(relay.stats().activeSessions, 0, `${kind}: activeSessions must drop immediately`);
      if (kind === 'proto-1002' || kind === 'proto-1009') {
        const expected = kind === 'proto-1002' ? 1002 : 1009;
        const closeFrame = decodeServerFrames(Buffer.concat(ws.written)).find(f => f.opcode === 8);
        assert.equal(closeFrame?.data.readUInt16BE(0), expected);
      }
    } finally {
      restore();
    }
  }
});

test('attachUdpRelay returns { close } which sends 1001 and tears down live sessions cleanly', async t => {
  const { server, relay, port } = await startRelay(t);
  assert.equal(typeof relay.close, 'function');

  const ws1 = await openRawWs(t, port);
  const ws2 = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 2);

  relay.close();
  relay.close(); // idempotent

  await Promise.all([ws1.waitClose(), ws2.waitClose()]);
  await waitFor(() => relay.stats().activeSessions === 0);

  for (const ws of [ws1, ws2]) {
    const closeFrame = ws.frames().find(f => f.opcode === 8);
    assert.ok(closeFrame, 'relay.close() must send Close frame');
    assert.equal(closeFrame.data.readUInt16BE(0), 1001);
  }

  // server.close() must resolve promptly with zero deadlock.
  await new Promise(resolve => server.close(resolve));
});

test('FrameReader: checks reserved opcodes, unmasked, and RSV before oversized length (1002 vs 1009) and allows non-minimal lengths', () => {
  for (const opcode of [3, 4, 5, 6, 7, 11, 12, 13, 14, 15]) {
    for (const mode of [16, 64]) {
      const reader = new FrameReader();
      const raw = makeDeclaredHeaderFrame({ opcode, mode, declaredLen: MAX_FRAME_BYTES + 10 });
      assert.throws(() => reader.push(raw), err => err?.closeCode === 1002, `reserved opcode=${opcode} mode=${mode}`);
    }
  }
  for (const mode of [16, 64]) {
    const unmasked = new FrameReader();
    assert.throws(
      () => unmasked.push(makeDeclaredHeaderFrame({ opcode: 2, masked: false, mode, declaredLen: MAX_FRAME_BYTES + 10 })),
      err => err?.closeCode === 1002,
      `unmasked oversized mode=${mode}`,
    );
    const rsv = new FrameReader();
    assert.throws(
      () => rsv.push(makeDeclaredHeaderFrame({ opcode: 2, rsv: 0x40, mode, declaredLen: MAX_FRAME_BYTES + 10 })),
      err => err?.closeCode === 1002,
      `rsv oversized mode=${mode}`,
    );
    const validOversized = new FrameReader();
    assert.throws(
      () => validOversized.push(makeDeclaredHeaderFrame({ opcode: 2, mode, declaredLen: MAX_FRAME_BYTES + 1 })),
      err => err?.closeCode === 1009,
      `valid opcode 2 oversized mode=${mode}`,
    );
  }

  // Non-minimal extended lengths remain allowed for valid data frames (opcode 2).
  for (const forceLen of [16, 64]) {
    const reader = new FrameReader();
    const payload = Buffer.from('non-minimal');
    const out = reader.push(makeClientFrame(payload, { opcode: 2, forceLen }));
    assert.equal(out.length, 1);
    assert.equal(out[0].opcode, 2);
    assert.deepEqual(out[0].data, payload);
  }
});

test('unreachState preserves throttle across evictPeer retries and evicts oldest via LRU', async t => {
  const origNow = Date.now;
  let now = 100_000;
  Date.now = () => now;
  const created = [];
  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(created.length + 1);
    created.push(sock);
    sock.onConnect = (_port, _ip, cb) => {
      queueMicrotask(() => {
        if (!sock.closed) cb(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      });
    };
    return sock;
  });

  try {
    const server = makeFakeServer(44805);
    const relay = attachUdpRelay(server, { idleTimeoutMs: 0 });
    const ws = makeFakeSocket();
    emitUpgrade(server, ws, 44805);
    await flushMicrotasks();

    // Occupy primary with peer 127.0.0.1:40000 so subsequent peers use secondary sockets.
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40000, Buffer.from('p0')));
    await flushMicrotasks();

    const extractUnreach = () => decodeServerFrames(Buffer.concat(ws.written))
      .filter(f => f.opcode === 2 && f.data.length >= 6 && f.data.readUInt16BE(4) === 0)
      .map(f => f.data.subarray(6).toString('utf8'));

    // 5 retries to peer 40001 in the same millisecond -> capped at UNREACH_BURST (2).
    for (let i = 0; i < 5; i++) {
      ws.emit('data', makeDatagramFrame('127.0.0.1', 40001, Buffer.from('r')));
      await flushMicrotasks();
    }
    assert.equal(extractUnreach().filter(s => s.endsWith('40001')).length, UNREACH_BURST);

    // Fill 63 more distinct peers (40002..40064) -> total 64 entries in unreachState.
    // Hit 40002 twice so it reaches UNREACH_BURST (2).
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40002, Buffer.from('fill-a')));
    await flushMicrotasks();
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40002, Buffer.from('fill-b')));
    await flushMicrotasks();
    for (let port = 40003; port <= 40064; port++) {
      ws.emit('data', makeDatagramFrame('127.0.0.1', port, Buffer.from('fill')));
      await flushMicrotasks();
    }
    assert.equal(extractUnreach().filter(s => s.endsWith('40002')).length, UNREACH_BURST);
    // Touch 40001 so it becomes most-recently-used (40002 becomes LRU oldest).
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40001, Buffer.from('touch')));
    await flushMicrotasks();

    // Insert 65th peer (40065) -> must evict 40002 (LRU), NOT 40001.
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40065, Buffer.from('new')));
    await flushMicrotasks();

    // 40001 must still be throttled (stays at 2).
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40001, Buffer.from('still-throttled')));
    await flushMicrotasks();
    assert.equal(extractUnreach().filter(s => s.endsWith('40001')).length, UNREACH_BURST);

    // 40002 was LRU-evicted, so it can emit again (goes from 2 -> 3).
    ws.emit('data', makeDatagramFrame('127.0.0.1', 40002, Buffer.from('evicted-retry')));
    await flushMicrotasks();
    assert.equal(extractUnreach().filter(s => s.endsWith('40002')).length, UNREACH_BURST + 1);

    relay.close();
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    restore();
    Date.now = origNow;
  }
});
