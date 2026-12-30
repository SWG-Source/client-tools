import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { attachUdpRelay } from '../lib/udp-relay.js';

const MAX_PEERS = 64;
const MAX_INFLIGHT_UDP = 64;
const UDP_LOW_WATER = 32;
const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const WINSOCK_UNREACH_RE = /^SWG-ICMP\/1 unreach (\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}) (\d{1,5})$/;

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, { opcode = 2, fin = true, mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]) } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len]);
  } else if (len < 65536) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 0xff]);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function decodeServerFrames(chunks) {
  let buf = Buffer.concat(chunks);
  // Strip HTTP 101 upgrade response if present.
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

function waitFor(fn, { timeoutMs = 3000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function countUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPWrap' || name === 'UDPSocketWrap').length;
}

function makeFakeServer(port = 44444) {
  const server = new EventEmitter();
  server.address = () => ({ port });
  return server;
}

function makeFakeSocket() {
  const socket = new EventEmitter();
  socket.destroyed = false;
  socket.writable = true;
  socket.writableLength = 0;
  socket.pauseCount = 0;
  socket.resumeCount = 0;
  socket.destroyCount = 0;
  socket.endCount = 0;
  socket.written = [];
  socket.pause = () => { socket.pauseCount++; };
  socket.resume = () => { socket.resumeCount++; };
  socket.setNoDelay = () => {};
  socket.write = chunk => {
    if (socket.destroyed || !socket.writable) return false;
    socket.written.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk));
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

function emitUpgrade(server, socket, port = 44444, head = Buffer.alloc(0)) {
  const req = {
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
    },
  };
  server.emit('upgrade', req, socket, head);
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

class MockUdpSocket extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._port = 50000 + id;
    this.closeCount = 0;
    this.disconnectCount = 0;
    this.closed = false;
    this.connected = null;
    this.sent = [];
    this.connectCalls = [];
    this.bindCalls = [];
  }
  unref() {}
  address() { return { address: '0.0.0.0', port: this._port, family: 'IPv4' }; }
  bind(port, addr, cb) {
    this.bindCalls.push({ port, addr, cb });
    if (port > 0) this._port = port;
    if (cb) this.once('listening', cb);
    if (this.onBind) this.onBind(port, addr, cb);
    else queueMicrotask(() => { if (!this.closed) this.emit('listening'); });
  }
  connect(port, ip, cb) {
    this.connectCalls.push({ port, ip, cb });
    if (this.onConnect) return this.onConnect(port, ip, cb);
    this.connected = { port, ip };
    queueMicrotask(() => { if (!this.closed && cb) cb(null); });
  }
  disconnect() {
    this.disconnectCount++;
    this.connected = null;
  }
  send(payload, portOrCb, ip, maybeCb) {
    const isConnected = typeof portOrCb === 'function' || portOrCb === undefined;
    const cb = isConnected ? portOrCb : maybeCb;
    const targetPort = isConnected ? this.connected?.port : portOrCb;
    const targetIp = isConnected ? this.connected?.ip : ip;
    this.sent.push({ payload: Buffer.from(payload), port: targetPort, ip: targetIp, cb });
    if (this.onSend) return this.onSend(payload, targetPort, targetIp, cb);
    queueMicrotask(() => { if (!this.closed && cb) cb(null); });
  }
  close(cb) {
    this.closeCount++;
    this.closed = true;
    if (this.onClose) return this.onClose(cb);
    if (cb) queueMicrotask(cb);
  }
}

async function getClosedLoopbackPort() {
  const tmp = dgram.createSocket('udp4');
  await new Promise(r => tmp.bind(0, '127.0.0.1', r));
  const port = tmp.address().port;
  await new Promise(r => tmp.close(r));
  return port;
}

async function openWsClient(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin: `http://127.0.0.1:${port}` } });
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const queue = [];
  const waiters = [];
  ws.onmessage = e => {
    const buf = Buffer.from(e.data);
    const w = waiters.shift();
    if (w) w.resolve(buf);
    else queue.push(buf);
  };
  const nextFrame = (timeoutMs = 3000) => {
    if (queue.length) return Promise.resolve(queue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(entry);
        if (i !== -1) waiters.splice(i, 1);
        reject(new Error('Timed out waiting for WS frame'));
      }, timeoutMs);
      const entry = {
        resolve: f => { clearTimeout(timer); resolve(f); },
        reject: e => { clearTimeout(timer); reject(e); },
      };
      waiters.push(entry);
    });
  };
  const drainFrames = () => queue.splice(0, queue.length);
  const close = () => ws.readyState === WebSocket.CLOSED
    ? Promise.resolve()
    : new Promise(resolve => { ws.addEventListener('close', resolve, { once: true }); ws.close(); });
  return { ws, nextFrame, drainFrames, close };
}

test('edge 1a: secondary peer connect() ECONNREFUSED while socketPaused === true drops peer queue, emits unreach, drains remaining queue, and resumes socket', async () => {
  const created = [];
  let secondaryConnectCb = null;
  let secondarySock = null;
  let primarySock = null;

  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(created.length + 1);
    created.push(sock);
    if (created.length === 2) {
      primarySock = sock;
    } else if (created.length === 3) {
      secondarySock = sock;
      // Hold connect callback pending so pendingUdp fills past MAX_INFLIGHT_UDP and pauses socket.
      sock.onConnect = (_port, _ip, cb) => {
        secondaryConnectCb = cb;
      };
    }
    return sock;
  });

  try {
    const server = makeFakeServer(44444);
    const relay = attachUdpRelay(server);
    const socket = makeFakeSocket();
    emitUpgrade(server, socket, 44444);

    // Wait for bindLockedUdp() to finish attaching primary socket.
    await waitFor(() => primarySock !== null && primarySock.bindCalls.length === 1, { label: 'primary bind' });
    await new Promise(r => setImmediate(r));

    const primaryPort = 40001;
    const badSecondaryPort = 41001;

    // 1. Establish live primary peer and reply so udp disconnects cleanly.
    socket.emit('data', makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', primaryPort), Buffer.from('init')])));
    await waitFor(() => primarySock.sent.length === 1, { label: 'primary init send' });
    primarySock.emit('message', Buffer.from('init-ok'), { address: '127.0.0.1', port: primaryPort });
    await new Promise(r => setImmediate(r));
    assert.equal(primarySock.disconnectCount, 1);

    // 2. Burst 40 frames for failing secondary peer + 28 frames for primary peer (68 >= MAX_INFLIGHT_UDP).
    const secondaryCount = 40;
    const primaryBurstCount = 28;
    assert.ok(secondaryCount + primaryBurstCount >= MAX_INFLIGHT_UDP);
    const frames = [];
    for (let i = 0; i < secondaryCount; i++) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', badSecondaryPort), Buffer.from(`b-${i}`)])));
    }
    for (let i = 0; i < primaryBurstCount; i++) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', primaryPort), Buffer.from(`p-${i}`)])));
    }
    socket.emit('data', Buffer.concat(frames));

    assert.ok(secondarySock !== null, 'secondary socket should have been created');
    assert.equal(typeof secondaryConnectCb, 'function', 'secondary connect callback must be pending');
    assert.equal(socket.pauseCount, 1, 'socket.pause() must have been called once pendingUdp hit MAX_INFLIGHT_UDP');
    assert.equal(socket.resumeCount, 0, 'socket must remain paused while secondary connect is pending');
    assert.equal(secondarySock.closeCount, 0);
    assert.equal(primarySock.sent.length, 1, 'primary burst frames must wait behind pending secondary connect');

    // 3. Fail secondary peer connect() with ECONNREFUSED while socketPaused === true.
    secondaryConnectCb(Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${badSecondaryPort}`), { code: 'ECONNREFUSED' }));

    // Failed secondary socket is closed immediately, its 40 queued frames are dropped, unreach emitted, and primary drains.
    assert.equal(secondarySock.closeCount, 1, 'failed secondary socket must be closed');
    assert.equal(primarySock.sent.length, 1 + primaryBurstCount, 'all 28 queued primary frames must drain cleanly');
    assert.deepEqual(
      primarySock.sent.slice(1).map(s => s.payload.toString('ascii')),
      Array.from({ length: primaryBurstCount }, (_, i) => `p-${i}`),
    );
    assert.ok(socket.resumeCount >= 1, 'socket.resume() must run after queue drains to <= UDP_LOW_WATER');
    assert.equal(relay.stats().droppedPackets, secondaryCount, 'all 40 queued frames for failed secondary must count as dropped');
    assert.equal(relay.stats().activeSessions, 1, 'session must stay open after secondary connect failure');

    // Verify exact SWG-ICMP/1 unreach frame was emitted for the failing secondary peer.
    const outFrames = decodeServerFrames(socket.written);
    const expectedUnreach = Buffer.concat([
      addrHeader('0.0.0.0', 0),
      Buffer.from(`SWG-ICMP/1 unreach 127.0.0.1 ${badSecondaryPort}`),
    ]);
    assert.ok(
      outFrames.some(f => f.opcode === 2 && f.data.equals(expectedUnreach)),
      'expected SWG-ICMP/1 unreach frame for failed secondary peer',
    );
    assert.match(expectedUnreach.subarray(6).toString('ascii'), WINSOCK_UNREACH_RE);

    // 4. Wait for primary burst send callbacks and confirm subsequent traffic flows without stall.
    await waitFor(() => relay.stats().packetsIn === 1 + primaryBurstCount, { label: 'primary burst packetsIn' });
    socket.emit('data', makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', primaryPort), Buffer.from('after-resume')])));
    await waitFor(() => relay.stats().packetsIn === 2 + primaryBurstCount, { label: 'post-resume packet' });
    assert.equal(primarySock.sent.at(-1).payload.toString('ascii'), 'after-resume');

    socket.destroy();
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    restore();
  }
});

test('edge 1b: secondary peer connect() non-ECONNREFUSED failure with > UDP_LOW_WATER remaining queue resumes cleanly once in-flight drains', async () => {
  const created = [];
  let secondaryConnectCb = null;
  let secondarySock = null;
  let primarySock = null;
  const deferredPrimaryCbs = [];

  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(created.length + 1);
    created.push(sock);
    if (created.length === 2) {
      primarySock = sock;
      sock.onSend = (_payload, _port, _ip, cb) => {
        deferredPrimaryCbs.push(cb);
      };
    } else if (created.length === 3) {
      secondarySock = sock;
      sock.onConnect = (_port, _ip, cb) => {
        secondaryConnectCb = cb;
      };
    }
    return sock;
  });

  try {
    const server = makeFakeServer(44445);
    const relay = attachUdpRelay(server);
    const socket = makeFakeSocket();
    emitUpgrade(server, socket, 44445);

    await waitFor(() => primarySock !== null && primarySock.bindCalls.length === 1, { label: 'primary bind' });
    await new Promise(r => setImmediate(r));

    const primaryPort = 40002;
    const badSecondaryPort = 41002;

    // Establish primary peer and complete its initial send.
    socket.emit('data', makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', primaryPort), Buffer.from('init')])));
    await waitFor(() => deferredPrimaryCbs.length === 1, { label: 'init send' });
    deferredPrimaryCbs.shift()(null);
    primarySock.emit('message', Buffer.from('ok'), { address: '127.0.0.1', port: primaryPort });

    // Queue 30 failing secondary frames + 40 primary frames (70 >= 64 -> paused; 40 > UDP_LOW_WATER).
    const secondaryCount = 30;
    const primaryBurstCount = 40;
    assert.ok(primaryBurstCount > UDP_LOW_WATER);
    const frames = [];
    for (let i = 0; i < secondaryCount; i++) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', badSecondaryPort), Buffer.from(`x-${i}`)])));
    }
    for (let i = 0; i < primaryBurstCount; i++) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', primaryPort), Buffer.from(`q-${i}`)])));
    }
    socket.emit('data', Buffer.concat(frames));
    assert.equal(socket.pauseCount, 1);
    assert.equal(socket.resumeCount, 0);

    // Fail secondary connect with ENETUNREACH (no unreach control frame expected).
    secondaryConnectCb(Object.assign(new Error('ENETUNREACH'), { code: 'ENETUNREACH' }));
    assert.equal(secondarySock.closeCount, 1);
    assert.equal(relay.stats().droppedPackets, secondaryCount);
    assert.equal(deferredPrimaryCbs.length, primaryBurstCount, 'all 40 primary frames should now be in flight');
    assert.equal(socket.resumeCount, 0, 'socket must stay paused while 40 > UDP_LOW_WATER are in flight');

    // No SWG-ICMP/1 unreach frame should be emitted for ENETUNREACH.
    const outFrames = decodeServerFrames(socket.written);
    assert.equal(
      outFrames.some(f => f.opcode === 2 && f.data.subarray(6).toString('ascii').startsWith('SWG-ICMP/1')),
      false,
      'non-ECONNREFUSED error must not emit SWG-ICMP/1 unreach',
    );

    // Complete 7 sends (33 still in flight > 32) -> still paused.
    for (let i = 0; i < primaryBurstCount - UDP_LOW_WATER - 1; i++) deferredPrimaryCbs.shift()(null);
    assert.equal(socket.resumeCount, 0);

    // Complete 1 more send (32 in flight === UDP_LOW_WATER) -> resumes immediately!
    deferredPrimaryCbs.shift()(null);
    assert.equal(socket.resumeCount, 1, 'socket.resume() must fire once in-flight reaches UDP_LOW_WATER');

    while (deferredPrimaryCbs.length) deferredPrimaryCbs.shift()(null);
    assert.equal(relay.stats().packetsIn, 1 + primaryBurstCount);

    socket.destroy();
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    restore();
  }
});

test('edge 2: burst of 200 x 496B datagrams to closed loopback port emits SWG-ICMP/1 unreach, keeps session open, zero crash, zero leak', async t => {
  const closedPort = await getClosedLoopbackPort();
  const echo = dgram.createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const uncaught = [];
  const rejections = [];
  const onUncaught = err => uncaught.push(err);
  const onRejection = err => rejections.push(err);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  t.after(async () => {
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onRejection);
    try { echo.close(); } catch {}
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const baseUdp = countUdpHandles();
  const client = await openWsClient(port);
  await waitFor(() => relay.stats().activeSessions === 1, { label: 'activeSessions === 1' });

  const expectedText = `SWG-ICMP/1 unreach 127.0.0.1 ${closedPort}`;
  const expectedUnreach = Buffer.concat([addrHeader('0.0.0.0', 0), Buffer.from(expectedText)]);
  const closedHead = addrHeader('127.0.0.1', closedPort);

  // Send burst of 200 x 496B datagrams to the closed loopback port.
  const burstCount = 200;
  const datagramSize = 496;
  for (let i = 0; i < burstCount; i++) {
    const payload = Buffer.allocUnsafe(datagramSize);
    payload.fill(i & 0xff);
    payload.writeUInt16BE(i, 0);
    client.ws.send(Buffer.concat([closedHead, payload]));
  }

  // Must receive at least one exact SWG-ICMP/1 unreach frame.
  const firstFrame = await client.nextFrame(3000);
  assert.deepEqual(firstFrame, expectedUnreach);
  assert.match(firstFrame.subarray(6).toString('ascii'), WINSOCK_UNREACH_RE);

  // Give the burst a moment to finish dispatching all 200 datagrams.
  await waitFor(
    () => relay.stats().packetsIn + relay.stats().droppedPackets >= burstCount,
    { timeoutMs: 4000, label: 'burst settled' },
  );

  // Drain any additional queued unreach control frames and verify every single one is well-formed.
  const extraFrames = client.drainFrames();
  for (const frame of extraFrames) {
    assert.deepEqual(frame, expectedUnreach, 'unexpected frame during closed-port burst');
  }
  assert.equal(relay.stats().activeSessions, 1, 'session must remain open after 200-datagram closed-port burst');
  assert.equal(relay.stats().packetsOut, 0, 'ICMP control frames must not inflate packetsOut');
  assert.equal(relay.stats().bytesOut, 0, 'ICMP control frames must not inflate bytesOut');

  // Verify the session is still live and healthy by echoing a 496B payload off an open UDP server.
  const echoPort = echo.address().port;
  const probe = Buffer.alloc(datagramSize, 0x5a);
  probe.write('PING496!', 0, 'ascii');
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', echoPort), probe]));

  let echoReply = null;
  for (let attempt = 0; attempt < 250; attempt++) {
    const frame = await client.nextFrame(3000);
    if (frame.equals(expectedUnreach)) continue;
    echoReply = frame;
    break;
  }
  assert.ok(echoReply !== null, 'expected live 496B echo reply after closed-port burst');
  assert.deepEqual([...echoReply.subarray(0, 4)], [127, 0, 0, 1]);
  assert.equal(echoReply.readUInt16BE(4), echoPort);
  assert.deepEqual(echoReply.subarray(6), probe);
  assert.equal(relay.stats().packetsOut, 1);
  assert.equal(relay.stats().bytesOut, datagramSize);
  assert.equal(relay.stats().activeSessions, 1);

  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0' });
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp, { label: 'UDP handles back to baseline' });
  }
  assert.deepEqual(uncaught, [], 'expected zero uncaught exceptions');
  assert.deepEqual(rejections, [], 'expected zero unhandled rejections');
});

test('edge 3a: rapid open + immediate socket.destroy() before bindLockedUdp() resolves at every checkpoint leaves activeSessions === 0 and closes all sockets', async () => {
  const uncaught = [];
  const rejections = [];
  const onUncaught = err => uncaught.push(err);
  const onRejection = err => rejections.push(err);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  const scenarios = [
    'destroy-during-probe-bind',
    'destroy-during-locked-bind',
    'destroy-during-eaddrinuse-fallback',
    'destroy-then-probe-error',
  ];

  let activeScenario = '';
  let sockets = [];
  let pendingCallbacks = [];
  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(sockets.length + 1);
    const idx = sockets.length;
    sockets.push(sock);
    if (activeScenario === 'destroy-during-probe-bind' && idx === 0) {
      sock.onBind = (_p, _a, cb) => pendingCallbacks.push(() => { if (cb) cb(); });
      sock.onClose = cb => { if (cb) pendingCallbacks.push(cb); };
    } else if (activeScenario === 'destroy-during-locked-bind' && idx === 1) {
      sock.onBind = () => pendingCallbacks.push(() => sock.emit('listening'));
    } else if (activeScenario === 'destroy-during-eaddrinuse-fallback' && idx === 1) {
      sock.onBind = () => pendingCallbacks.push(() => sock.emit('error', Object.assign(new Error('EADDRINUSE'), { code: 'EADDRINUSE' })));
    } else if (activeScenario === 'destroy-during-eaddrinuse-fallback' && idx === 2) {
      sock.onBind = (_p, _a, cb) => pendingCallbacks.push(() => { if (cb) cb(); });
    } else if (activeScenario === 'destroy-then-probe-error' && idx === 0) {
      sock.onBind = () => pendingCallbacks.push(() => sock.emit('error', new Error('probe failed')));
    }
    return sock;
  });

  try {
    for (const scenario of scenarios) {
      activeScenario = scenario;
      sockets = [];
      pendingCallbacks = [];
      const server = makeFakeServer(44446);
      const relay = attachUdpRelay(server);
      const socket = makeFakeSocket();
      emitUpgrade(server, socket, 44446);
      assert.equal(relay.stats().activeSessions, 1, `${scenario}: should count active session on upgrade`);

      if (scenario === 'destroy-during-locked-bind' || scenario === 'destroy-during-eaddrinuse-fallback') {
        await waitFor(() => sockets.length >= 2, { label: `${scenario}: locked socket created` });
      }

      // Immediately destroy socket before bindLockedUdp() resolves.
      socket.destroy();
      assert.equal(relay.stats().activeSessions, 0, `${scenario}: activeSessions must drop to 0 immediately on destroy`);

      // Now let the pending bind / error / fallback callbacks fire.
      let guard = 0;
      while (pendingCallbacks.length > 0 && guard++ < 10) {
        const fn = pendingCallbacks.shift();
        fn();
        await new Promise(r => setImmediate(r));
      }
      await new Promise(r => setImmediate(r));

      assert.equal(relay.stats().activeSessions, 0, `${scenario}: activeSessions must remain 0 after late bind settlement`);
      for (const s of sockets) {
        assert.ok(s.closeCount >= 1, `${scenario}: socket #${s.id} must be closed cleanly`);
      }
    }

    assert.deepEqual(uncaught, [], 'expected zero uncaught exceptions');
    assert.deepEqual(rejections, [], 'expected zero unhandled rejections');
  } finally {
    restore();
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onRejection);
  }
});

test('edge 3b: real TCP rapid open + immediate destroy burst (20x) before bindLockedUdp() resolves leaves zero sessions and zero leaks', async t => {
  const echo = dgram.createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const uncaught = [];
  const rejections = [];
  const onUncaught = err => uncaught.push(err);
  const onRejection = err => rejections.push(err);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  t.after(async () => {
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onRejection);
    try { echo.close(); } catch {}
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const baseUdp = countUdpHandles();
  const reqText = [
    'GET /udp HTTP/1.1',
    `Host: 127.0.0.1:${port}`,
    `Origin: http://127.0.0.1:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${WS_KEY}`,
    'Sec-WebSocket-Version: 13',
    '',
    '',
  ].join('\r\n');

  const closedPromises = [];
  for (let i = 0; i < 20; i++) {
    const sock = tcpConnect(port, '127.0.0.1');
    sock.on('error', () => {});
    closedPromises.push(new Promise(resolve => sock.once('close', resolve)));
    sock.once('connect', () => {
      sock.write(reqText);
      // Destroy immediately on first response bytes (or next tick) to race bindLockedUdp().
      sock.once('data', () => sock.destroy());
      setImmediate(() => { if (!sock.destroyed) sock.destroy(); });
    });
  }
  await Promise.all(closedPromises);
  await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0 after rapid destroy burst' });
  await new Promise(r => setTimeout(r, 80));

  assert.equal(relay.stats().activeSessions, 0);
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp, { label: 'UDP handles back to baseline after rapid destroy burst' });
  }

  // Relay must remain healthy for a normal session afterward.
  const client = await openWsClient(port);
  await waitFor(() => relay.stats().activeSessions === 1, { label: 'healthy follow-up session' });
  const payload = Buffer.from('post-race-ok');
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), payload]));
  const reply = await client.nextFrame();
  assert.deepEqual(reply.subarray(6), payload);
  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0, { label: 'follow-up closed' });
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp, { label: 'UDP handles back to baseline final' });
  }

  assert.deepEqual(uncaught, [], 'expected zero uncaught exceptions');
  assert.deepEqual(rejections, [], 'expected zero unhandled rejections');
});

test('edge 4: non-primary peer LRU eviction across 66 distinct peers closes evicted secondary sockets cleanly without affecting primary or latest peers', async t => {
  const TOTAL_PEERS = 66;
  const SECONDARY_COUNT = TOTAL_PEERS - 1; // 1 primary + 65 secondaries = 66 distinct peers

  // Create all 66 real loopback echo sockets before installing the createSocket spy.
  const echoSockets = [];
  for (let i = 0; i < TOTAL_PEERS; i++) {
    const s = dgram.createSocket('udp4');
    await new Promise(r => s.bind(0, '127.0.0.1', r));
    s.on('message', (msg, rinfo) => s.send(msg, rinfo.port, rinfo.address));
    echoSockets.push(s);
  }
  const primaryEcho = echoSockets[0];
  const secondaryEchos = echoSockets.slice(1); // S1..S65 (indices 0..64)
  const primaryPort = primaryEcho.address().port;
  const secondaryPorts = secondaryEchos.map(s => s.address().port);

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const wsPort = server.address().port;

  // Track every UDP socket created by lib/udp-relay.js while still using real loopback UDP sockets.
  const origCreateSocket = dgram.createSocket;
  const trackedByPort = new Map();
  let primaryRelayRecord = null;
  const restore = withMockCreateSocket((...args) => {
    const sock = origCreateSocket(...args);
    const rec = { sock, closeCalls: 0, connectedPort: null, isPrimary: false };
    const origConnect = sock.connect.bind(sock);
    sock.connect = (port, ip, cb) => {
      rec.connectedPort = port;
      if (port === primaryPort && !primaryRelayRecord) {
        rec.isPrimary = true;
        primaryRelayRecord = rec;
      } else {
        trackedByPort.set(port, rec);
      }
      return origConnect(port, ip, cb);
    };
    const origClose = sock.close.bind(sock);
    sock.close = (...closeArgs) => {
      rec.closeCalls++;
      return origClose(...closeArgs);
    };
    return sock;
  });

  t.after(async () => {
    restore();
    for (const s of echoSockets) {
      try { s.close(); } catch {}
    }
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const baseUdp = countUdpHandles();
  const client = await openWsClient(wsPort);
  await waitFor(() => relay.stats().activeSessions === 1, { label: 'activeSessions === 1' });

  const sendAndExpectEcho = async (targetPort, tag) => {
    const payload = Buffer.from(tag);
    client.ws.send(Buffer.concat([addrHeader('127.0.0.1', targetPort), payload]));
    const reply = await client.nextFrame(3000);
    assert.deepEqual([...reply.subarray(0, 4)], [127, 0, 0, 1]);
    assert.equal(reply.readUInt16BE(4), targetPort, `reply port mismatch for ${tag}`);
    assert.deepEqual(reply.subarray(6), payload, `reply payload mismatch for ${tag}`);
  };

  // 1. Establish primary peer P (peer #1).
  await sendAndExpectEcho(primaryPort, 'primary-init');
  assert.ok(primaryRelayRecord !== null, 'primary relay socket must be tracked');

  // 2. Establish S1..S63 (peers #2..#64, filling MAX_PEERS = 64 exactly).
  for (let i = 0; i < MAX_PEERS - 1; i++) {
    await sendAndExpectEcho(secondaryPorts[i], `s-${i + 1}`);
  }
  assert.equal(trackedByPort.size, MAX_PEERS - 1);
  for (let i = 0; i < MAX_PEERS - 1; i++) {
    assert.equal(trackedByPort.get(secondaryPorts[i]).closeCalls, 0, `S${i + 1} must stay open before overflow`);
  }

  // 3. Touch primary peer P so it moves to MRU; now oldest LRU peers are non-primary S1, then S2.
  await sendAndExpectEcho(primaryPort, 'primary-touch');

  // 4. Add S64 (peer #65) -> evicts non-primary S1 cleanly.
  await sendAndExpectEcho(secondaryPorts[63], 's-64');
  assert.equal(trackedByPort.get(secondaryPorts[0]).closeCalls, 1, 'S1 (oldest non-primary) must be closed on S64 insert');
  assert.equal(trackedByPort.get(secondaryPorts[1]).closeCalls, 0, 'S2 must still be open after S64 insert');
  assert.equal(primaryRelayRecord.closeCalls, 0, 'primary socket must not be closed by non-primary eviction');

  // 5. Add S65 (peer #66) -> evicts non-primary S2 cleanly.
  await sendAndExpectEcho(secondaryPorts[64], 's-65');
  assert.equal(trackedByPort.size, SECONDARY_COUNT, 'expected all 65 distinct secondary peers tracked');
  assert.equal(trackedByPort.get(secondaryPorts[0]).closeCalls, 1, 'evicted S1 close count must remain 1');
  assert.equal(trackedByPort.get(secondaryPorts[1]).closeCalls, 1, 'S2 (next oldest non-primary) must be closed on S65 insert');
  assert.equal(primaryRelayRecord.closeCalls, 0, 'primary socket must remain open after S65 insert');
  for (let i = 2; i < SECONDARY_COUNT; i++) {
    assert.equal(trackedByPort.get(secondaryPorts[i]).closeCalls, 0, `surviving peer S${i + 1} must remain open`);
  }

  // 6. Primary, oldest surviving secondary (S3), and latest peers (S64, S65) all remain healthy.
  await sendAndExpectEcho(primaryPort, 'primary-after-evict');
  await sendAndExpectEcho(secondaryPorts[2], 's3-after-evict');
  await sendAndExpectEcho(secondaryPorts[63], 's64-after-evict');
  await sendAndExpectEcho(secondaryPorts[64], 's65-after-evict');
  assert.equal(relay.stats().activeSessions, 1);

  // 7. Closing the session closes all surviving secondary sockets and the primary socket cleanly.
  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0' });
  assert.ok(primaryRelayRecord.closeCalls >= 1, 'primary socket must close on session teardown');
  for (let i = 0; i < SECONDARY_COUNT; i++) {
    assert.ok(trackedByPort.get(secondaryPorts[i]).closeCalls >= 1, `secondary S${i + 1} must be closed on teardown`);
  }
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp, { label: 'UDP handles back to baseline after 66-peer test' });
  }
});
