import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Socket as DgramSocket, createSocket } from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';
import { LoginError } from '../lib/login.js';
import { LoginChannel, OP, ReliableSender, confirmation } from '../lib/udp.js';
import { controller } from '../tools/native-browser.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_FRAME_BYTES = 65507 + 6;
const MAX_MESSAGE = 128 * 1024;
const MAX_WRITE_BUFFER = 4 * 1024 * 1024;

function makeClientFrame(payload, { opcode = 2, fin = true, masked = true, mask = Buffer.from([0x13, 0x37, 0x42, 0x99]) } = {}) {
  const n = payload.length;
  const b0 = (fin ? 0x80 : 0) | opcode;
  const maskBit = masked ? 0x80 : 0;
  let head;
  if (n < 126) head = Buffer.from([b0, maskBit | n]);
  else if (n < 65536) head = Buffer.from([b0, maskBit | 126, n >> 8, n & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  if (!masked) return Buffer.concat([head, payload]);
  const out = Buffer.from(payload);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, out]);
}

function addrHeader(ip, port) {
  const b = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { b[i] = Number(n); });
  b.writeUInt16BE(port, 4);
  return b;
}

function confirmSession({ seed = 0x01020304, crcBytes = 2, compressed = false, mtu = 496 } = {}) {
  const pkt = Buffer.alloc(17);
  pkt.writeUInt16BE(OP.confirm, 0);
  pkt.writeUInt32BE(0x55aa, 2);
  pkt.writeUInt32BE(seed, 6);
  pkt[10] = crcBytes;
  pkt.writeUInt16BE(compressed ? 0x0104 : 0, 11);
  pkt.writeUInt32BE(mtu, 13);
  return confirmation(pkt, 0x55aa);
}

function seqPacket(op, id, body = Buffer.alloc(0)) {
  const h = Buffer.from([0, op, 0, 0]);
  h.writeUInt16BE(id & 0xffff, 2);
  return Buffer.concat([h, body]);
}

async function waitFor(fn, timeoutMs = 2000, stepMs = 10) {
  const deadline = performance.now() + timeoutMs;
  while (!fn()) {
    if (performance.now() >= deadline) throw Error('waitFor timed out');
    await new Promise(r => setTimeout(r, stepMs));
  }
}

async function startRelay(t, serverOpts = {}) {
  const server = createServer(serverOpts);
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(async () => {
    server.closeAllConnections?.();
    if (server.listening) await new Promise(r => server.close(r));
  });
  return { server, relay, port };
}

async function rawUpgrade(port, { key = randomBytes(16).toString('base64'), allowHalfOpen = false, pauseOnUpgrade = false } = {}) {
  const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen });
  await once(socket, 'connect');
  let raw = '';
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.destroy(); reject(Error('upgrade timeout')); }, 2000);
    const onData = chunk => {
      raw += chunk.toString('latin1');
      const end = raw.indexOf('\r\n\r\n');
      if (end !== -1) {
        clearTimeout(timer);
        socket.off('data', onData);
        if (pauseOnUpgrade) socket.pause();
        const head = raw.slice(0, end);
        const statusLine = head.split('\r\n', 1)[0];
        const status = Number(statusLine.split(' ')[1]);
        resolve({ status, statusLine, head });
      }
    };
    socket.on('data', onData);
    socket.on('error', err => { clearTimeout(timer); reject(err); });
    socket.write(
      `GET /udp HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${port}\r\n` +
      `Origin: http://127.0.0.1:${port}\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Key: ${key}\r\n\r\n`
    );
  });
  return { socket, ...response };
}

function makeMockChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const writePipe = new PassThrough();
  const readPipe = new PassThrough();
  child.stdio = [null, null, null, writePipe, readPipe];
  return { child, writePipe, readPipe };
}

// ---------------------------------------------------------------------------
// 1. lib/udp-relay.js — Sec-WebSocket-Key canonical base64 validation
// ---------------------------------------------------------------------------
test('F5-576: attachUdpRelay rejects non-canonical Sec-WebSocket-Key padding bits with 400', async t => {
  const { relay, port } = await startRelay(t);
  const badKeys = [
    'AAAAAAAAAAAAAAAAAAAAAB==', // non-zero trailing padding bits
    'AAAAAAAAAAAAAAAAAAAAAR==', // non-zero trailing padding bits
    'AAAAAAAAAAAAAAAAAAAAAv==', // non-zero trailing padding bits
    'AAAAAAAAAAAAAAAAAAAAAx==', // non-zero trailing padding bits
    'dGhlIHNhbXBsZSBub25jZR==', // RFC 6455 vector with corrupted padding bits
    'dGhlIHNhbXBsZSBub25jZQ=',  // short padding
    'dGhlIHNhbXBsZSBub25jZQ===', // extra padding
    'dGhlIHNhbXBsZSBub25jZQ= =', // internal whitespace
    'short==',
  ];
  for (const key of badKeys) {
    const res = await rawUpgrade(port, { key });
    try {
      assert.equal(res.status, 400, `expected 400 for key ${JSON.stringify(key)}, got ${res.statusLine}`);
    } finally {
      res.socket.destroy();
    }
  }
  assert.equal(relay.stats().activeSessions, 0);
  assert.equal(relay.stats().rejectedOrigins, 0);

  // Canonical keys ending in A, Q, g, w must still upgrade with 101 and exact Sec-WebSocket-Accept.
  const goodKeys = [
    'AAAAAAAAAAAAAAAAAAAAAAA=='.slice(0, 21) + 'A==',
    'AAAAAAAAAAAAAAAAAAAAA' + 'Q==',
    'AAAAAAAAAAAAAAAAAAAAA' + 'g==',
    'AAAAAAAAAAAAAAAAAAAAA' + 'w==',
    'dGhlIHNhbXBsZSBub25jZQ==',
  ];
  const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  for (const key of goodKeys) {
    const res = await rawUpgrade(port, { key });
    try {
      assert.equal(res.status, 101, `expected 101 for canonical key ${key}`);
      const expectedAccept = createHash('sha1').update(key + GUID).digest('base64');
      assert.match(res.head, new RegExp(`Sec-WebSocket-Accept: ${expectedAccept.replace(/[+/=]/g, '\\$&')}`));
      res.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    } finally {
      res.socket.destroy();
    }
  }
  await waitFor(() => relay.stats().activeSessions === 0);
});

// ---------------------------------------------------------------------------
// 2. lib/udp-relay.js — FrameReader early header checks & O(N) byte streaming
// ---------------------------------------------------------------------------
test('F5-576: FrameReader rejects malformed headers and streams MAX_FRAME_BYTES 1-byte-at-a-time in O(N)', () => {
  // RFC 6455: header validity (unmasked, RSV, reserved opcode, control) is checked before
  // extended-length 1009 bounds; oversized valid data headers throw 1009 /frame/.
  const oversizeRsv = Buffer.alloc(10);
  oversizeRsv[0] = 0xc2; oversizeRsv[1] = 0xff;
  oversizeRsv.writeBigUInt64BE(BigInt(MAX_FRAME_BYTES + 1), 2);
  assert.throws(() => new FrameReader().push(oversizeRsv), err => err.closeCode === 1002 && /rsv/.test(err.message));
  const oversizeBinary = Buffer.alloc(10);
  oversizeBinary[0] = 0x82; oversizeBinary[1] = 0xff;
  oversizeBinary.writeBigUInt64BE(BigInt(MAX_FRAME_BYTES + 1), 2);
  assert.throws(() => new FrameReader().push(oversizeBinary), err => err.closeCode === 1009 && /frame/.test(err.message));

  const immediateRejects = [
    { name: 'reserved opcode 3', bytes: [0x83, 0x80], code: 1002, msg: /opcode/ },
    { name: 'reserved opcode 11', bytes: [0x8b, 0x80], code: 1002, msg: /opcode/ },
    { name: 'unmasked', bytes: [0x82, 0x00], code: 1002, msg: /unmasked/ },
    { name: 'rsv1', bytes: [0xc2, 0x80], code: 1002, msg: /rsv/ },
    { name: 'rsv2', bytes: [0xa2, 0x80], code: 1002, msg: /rsv/ },
    { name: 'control ping + len 126', bytes: [0x89, 0xfe, 0x00, 0x7e], code: 1002, msg: /control/ },
    { name: 'control close + len 127', bytes: [0x88, 0xff, 0, 0, 0, 0, 0, 0, 0, 0x7e], code: 1002, msg: /control/ },
    { name: 'fragmented ping + len 0', bytes: [0x09, 0x80], code: 1002, msg: /control/ },
  ];
  for (const tc of immediateRejects) {
    const reader = new FrameReader();
    assert.throws(
      () => reader.push(Buffer.from(tc.bytes)),
      err => err.closeCode === tc.code && tc.msg.test(err.message),
      tc.name,
    );
  }

  // Caller scratch-buffer mutation between partial chunks must not corrupt queued bytes.
  const isolated = new FrameReader();
  const payload = Buffer.from('immutable-payload-check');
  const frame = makeClientFrame(payload);
  const scratch = Buffer.alloc(1);
  for (let i = 0; i < frame.length - 1; i++) {
    scratch[0] = frame[i];
    assert.deepEqual(isolated.push(scratch), []);
    scratch[0] = 0xff;
  }
  scratch[0] = frame.at(-1);
  const outIso = isolated.push(scratch);
  assert.equal(outIso.length, 1);
  assert.deepEqual(outIso[0].data, payload);

  // Full MAX_FRAME_BYTES (65513 B) streamed 1 byte at a time must stay well under O(N^2) blowup.
  const big = randomBytes(MAX_FRAME_BYTES);
  const wire = makeClientFrame(big);
  const reader = new FrameReader();
  const t0 = performance.now();
  const got = [];
  for (let i = 0; i < wire.length; i++) {
    const res = reader.push(wire.subarray(i, i + 1));
    if (res.length) got.push(...res);
  }
  const elapsedMs = performance.now() - t0;
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].data, big);
  assert.ok(elapsedMs < 100, `expected linear-time 1-byte streaming (<100ms), took ${elapsedMs.toFixed(1)}ms`);
});

// ---------------------------------------------------------------------------
// 3. lib/udp-relay.js — half-open rejected sockets & slow-loris headersTimeout
// ---------------------------------------------------------------------------
test('F5-576: half-open rejected upgrade sockets close forcibly and slow-loris headers time out with zero session leaks', async t => {
  const { server, relay, port } = await startRelay(t, { connectionsCheckingInterval: 50 });
  server.headersTimeout = 150;
  server.requestTimeout = 300;

  // 1. Half-open rejected upgrade (peer uses allowHalfOpen and never sends FIN).
  // Verify the server-side socket itself is forcibly closed after the drain timeout.
  let serverSockResolve;
  const serverSockP = new Promise(r => { serverSockResolve = r; });
  server.once('connection', s => serverSockResolve(s));
  const sock = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  const serverSock = await serverSockP;
  t.after(() => serverSock.destroy());
  const serverClosedP = once(serverSock, 'close');
  let resp = '';
  sock.on('data', d => { resp += d.toString('latin1'); });
  sock.write(
    `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://evil.example\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`
  );
  let timer;
  try {
    await Promise.race([
      serverClosedP,
      new Promise((_, rej) => { timer = setTimeout(() => rej(Error('half-open rejected server socket leaked')), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(serverSock.destroyed, true);
  sock.destroy();
  assert.match(resp, /^HTTP\/1\.1 403 Forbidden\r\n/);
  assert.equal(relay.stats().rejectedOrigins, 1);
  assert.equal(relay.stats().activeSessions, 0);

  // 2. Slow-loris HTTP upgrade headers never finish; headersTimeout closes socket cleanly.
  const slow = net.connect({ port, host: '127.0.0.1' });
  slow.on('error', () => {});
  t.after(() => slow.destroy());
  await once(slow, 'connect');
  const slowClosed = new Promise(r => slow.once('close', r));
  slow.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
  const drip = setInterval(() => {
    if (!slow.destroyed && slow.writable) {
      try { slow.write('X-Drip: 1\r\n', () => {}); } catch {}
    }
  }, 40);
  t.after(() => clearInterval(drip));
  let slowTimer;
  try {
    await Promise.race([
      slowClosed,
      new Promise((_, rej) => { slowTimer = setTimeout(() => rej(Error('slow-loris socket did not time out')), 2000); }),
    ]);
  } finally {
    clearTimeout(slowTimer);
    clearInterval(drip);
  }
  assert.equal(relay.stats().activeSessions, 0);
});

// ---------------------------------------------------------------------------
// 4. lib/udp-relay.js — 4 MiB backpressure & async udp.send() accounting
// ---------------------------------------------------------------------------
test('F5-576: 4 MiB backpressure strictly bounds buffer and async udp.send error never double-counts packetsIn', async t => {
  // Part 1: Real paused TCP socket flooded with 60 KB UDP datagrams.
  const echo = createSocket('udp4');
  t.after(() => { try { echo.close(); } catch {} });
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  if (process.platform === 'darwin') echo.setSendBufferSize(65507); // default datagram limit is 9216
  const echoPort = echo.address().port;
  const { relay, port } = await startRelay(t);

  const client = await rawUpgrade(port, { pauseOnUpgrade: true });
  t.after(() => client.socket.destroy());
  let relayUdpPort = 0;
  const learned = new Promise(r => echo.once('message', (_msg, rinfo) => { relayUdpPort = rinfo.port; r(); }));
  client.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), Buffer.from('hi')])));
  await learned;

  const chunk = Buffer.alloc(60000, 0x55);
  for (let i = 0; i < 200; i++) {
    await new Promise(r => echo.send(chunk, relayUdpPort, '127.0.0.1', () => r()));
    if (i % 2 === 1) await new Promise(r => setImmediate(r));
  }
  await new Promise(r => setTimeout(r, 80));
  const bp = relay.stats();
  assert.equal(bp.activeSessions, 1);
  assert.ok(bp.droppedPackets > 0, `expected droppedPackets > 0 under 4 MiB backpressure, got ${bp.droppedPackets}`);
  assert.equal(bp.bytesOut, bp.packetsOut * 60000);
  client.socket.destroy();
  await waitFor(() => relay.stats().activeSessions === 0);

  // Part 2: Exact 4 MiB boundary must reject overshoot & synchronous close inside write() must not bump packetsOut.
  const fsrv = new EventEmitter();
  fsrv.address = () => ({ port: 23456 });
  const frelay = attachUdpRelay(fsrv);
  const fsock = new EventEmitter();
  let writes = 0;
  fsock.destroyed = false;
  fsock.writable = true;
  fsock.writableLength = MAX_WRITE_BUFFER - 10; // only 10 bytes left before 4 MiB cap
  fsock.setNoDelay = () => {};
  fsock.destroy = () => { fsock.destroyed = true; };
  fsock.write = () => { writes++; return true; };

  const req = {
    method: 'GET',
    url: '/udp',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: '127.0.0.1:23456',
      origin: 'http://127.0.0.1:23456',
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': randomBytes(16).toString('base64'),
    },
  };
  let responderUdpPort = 0;
  const responder = createSocket('udp4');
  t.after(() => { try { responder.close(); } catch {} });
  await new Promise(r => responder.bind(0, '127.0.0.1', r));
  const gotProbe = new Promise(r => responder.once('message', (_m, rinfo) => { responderUdpPort = rinfo.port; r(); }));

  fsrv.emit('upgrade', req, fsock);
  t.after(() => fsock.emit('close'));
  fsock.emit('data', makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', responder.address().port), Buffer.from('p')])));
  await gotProbe;

  // 20-byte reply + 8-byte WS/address header = 28 bytes > 10 bytes headroom -> must drop cleanly.
  responder.send(Buffer.alloc(20, 0x33), responderUdpPort, '127.0.0.1');
  await waitFor(() => frelay.stats().droppedPackets === 1);
  assert.equal(frelay.stats().packetsOut, 0);
  assert.equal(frelay.stats().bytesOut, 0);
  assert.equal(writes, 1, 'only the 101 handshake should have been written');

  // Now allow room, but close synchronously inside socket.write(): packetsOut/bytesOut must remain 0.
  fsock.writableLength = 0;
  fsock.write = () => { fsock.emit('close'); return true; };
  responder.send(Buffer.alloc(16, 0x44), responderUdpPort, '127.0.0.1');
  await waitFor(() => frelay.stats().activeSessions === 0);
  assert.equal(frelay.stats().packetsOut, 0);
  assert.equal(frelay.stats().bytesOut, 0);

  // Part 3: Async udp.send error must increment droppedPackets WITHOUT incrementing packetsIn or bytesIn.
  const origSend = DgramSocket.prototype.send;
  DgramSocket.prototype.send = function patchedSend(buf, port, ip, cb) {
    const fn = typeof port === 'function' ? port : typeof cb === 'function' ? cb : () => {};
    queueMicrotask(() => fn(Object.assign(Error('ENETUNREACH'), { code: 'ENETUNREACH' })));
  };
  t.after(() => { DgramSocket.prototype.send = origSend; });
  const errSrv = new EventEmitter();
  errSrv.address = () => ({ port: 34567 });
  const errRelay = attachUdpRelay(errSrv);
  const errSock = new EventEmitter();
  errSock.destroyed = false;
  errSock.writable = true;
  errSock.writableLength = 0;
  errSock.setNoDelay = () => {};
  errSock.destroy = () => { errSock.destroyed = true; };
  errSock.write = () => true;
  errSrv.emit('upgrade', {
    method: 'GET',
    url: '/udp',
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: '127.0.0.1:34567',
      origin: 'http://127.0.0.1:34567',
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': randomBytes(16).toString('base64'),
    },
  }, errSock);
  t.after(() => errSock.emit('close'));
  errSock.emit('data', makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), Buffer.from('failme')])));
  await waitFor(() => errRelay.stats().droppedPackets === 1);
  assert.equal(errRelay.stats().packetsIn, 0, 'failed async udp.send must not increment packetsIn');
  assert.equal(errRelay.stats().bytesIn, 0, 'failed async udp.send must not increment bytesIn');
  errSock.emit('close');
  assert.equal(errRelay.stats().activeSessions, 0);
});

// ---------------------------------------------------------------------------
// 5. lib/udp-relay.js — 50 rapid concurrent connect/disconnect churn sessions
// ---------------------------------------------------------------------------
test('F5-576: 50 rapid concurrent sessions (clean close, FIN half-open, RST, bad frame) leave zero leaks', async t => {
  const echo = createSocket('udp4');
  t.after(() => { try { echo.close(); } catch {} });
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));
  const { relay, port } = await startRelay(t);
  const dhead = addrHeader('127.0.0.1', echo.address().port);

  await Promise.all(Array.from({ length: 50 }, async (_, idx) => {
    const mode = idx % 4;
    if (mode === 0) {
      // Abrupt RST immediately after upgrade response.
      const res = await rawUpgrade(port);
      res.socket.resetAndDestroy();
    } else if (mode === 1) {
      // Send datagram + TCP FIN half-open (no WS close frame).
      const res = await rawUpgrade(port);
      res.socket.write(makeClientFrame(Buffer.concat([dhead, Buffer.from([idx])])));
      res.socket.end();
    } else if (mode === 2) {
      // Malformed unmasked frame forces server close(1002).
      const res = await rawUpgrade(port);
      res.socket.write(makeClientFrame(Buffer.from('bad'), { masked: false }));
      await once(res.socket, 'close').catch(() => {});
    } else {
      // Clean WS close after datagram.
      const res = await rawUpgrade(port);
      res.socket.write(Buffer.concat([
        makeClientFrame(Buffer.concat([dhead, Buffer.from([idx])])),
        makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }),
      ]));
      res.socket.end();
    }
  }));

  await waitFor(() => relay.stats().activeSessions === 0, 2000);
  const stats = relay.stats();
  assert.equal(stats.activeSessions, 0);
  assert.equal(stats.rejectedOrigins, 0);
  assert.ok(Number.isSafeInteger(stats.packetsIn) && stats.packetsIn >= 0);
  assert.ok(Number.isSafeInteger(stats.droppedPackets) && stats.droppedPackets >= 0);
  assert.equal(stats.bytesIn, stats.packetsIn);
});

// ---------------------------------------------------------------------------
// 6. lib/udp.js — ReliableSender atomicity + cumulative ACK + fragment/wraparound
// ---------------------------------------------------------------------------
test('F5-576: ReliableSender.write() preserves #pending and #next after fragment 0 hits the wire, and rolls back when send() throws before any send', () => {
  const session = confirmSession({ mtu: 100, crcBytes: 2, compressed: false });
  let attempts = 0;
  const sent = [];
  const sender = new ReliableSender(session, pkt => {
    attempts++;
    if (attempts === 2) throw Error('EAGAIN');
    sent.push(pkt);
  });

  // 250B message at mtu=100 splits into 3 fragments; throw on fragment 2 after fragment 0 hit the wire.
  const payload = Buffer.alloc(250, 0xaa);
  assert.throws(() => sender.write(payload, 100), /EAGAIN/);
  assert.equal(sent.length, 1);

  // Because fragment 0 already left the sender, #pending and #next must be preserved so sequences are not reused.
  const retx = [];
  sender.send = pkt => retx.push(pkt);
  sender.tick(5000);
  assert.deepEqual(
    retx.map(p => p.readUInt16BE(2)),
    [0, 1, 2],
    'expected all 3 fragments to remain pending and retransmit after partial send',
  );

  // Next write must advance to sequence 3 rather than reusing sequence 0.
  const ok = [];
  sender.send = pkt => ok.push(pkt);
  sender.write(Buffer.from('next3'), 200);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].readUInt16BE(2), 3, 'expected #next to be preserved past partial send batch');

  // If send() throws on the very first fragment before anything hits the wire, roll back cleanly.
  const rollbackSender = new ReliableSender(session, () => { throw Error('EAGAIN'); });
  assert.throws(() => rollbackSender.write(payload, 100), /EAGAIN/);
  const rbRetx = [];
  rollbackSender.send = pkt => rbRetx.push(pkt);
  rollbackSender.tick(5000);
  assert.equal(rbRetx.length, 0, 'expected zero pending fragments when fragment 0 never sent');
  const rbOk = [];
  rollbackSender.send = pkt => rbOk.push(pkt);
  rollbackSender.write(Buffer.from('retry0'), 200);
  assert.equal(rbOk.length, 1);
  assert.equal(rbOk[0].readUInt16BE(2), 0, 'expected #next to roll back to 0 when fragment 0 failed');
});

test('F5-576: LoginChannel handles OP.ackAll(1..0x7fff) vs OP.ack(1)/OP.ackAll(0xffff), fragment edge cases, and 0xffff->0x0000 wraparound', () => {
  // OP.ack(1) does NOT mark seq 0 acknowledged; OP.ackAll(0xffff) does NOT mark seq 0 acknowledged.
  const ch1 = new LoginChannel(() => {}, () => {});
  ch1.process(seqPacket(OP.ack, 1));
  assert.equal(ch1.acknowledged, false);
  ch1.process(seqPacket(OP.ackAll, 0xffff));
  assert.equal(ch1.acknowledged, false);
  ch1.process(seqPacket(OP.ackAll, 1));
  assert.equal(ch1.acknowledged, true);

  // Fragment reassembly errors: total=0, total=MAX_MESSAGE+1, overflow, mid-fragment OP.data.
  const chErr = new LoginChannel(() => {}, () => {});
  const lenHdr = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  assert.throws(() => chErr.process(seqPacket(OP.fragment, 0, Buffer.concat([lenHdr(0), Buffer.of(1)]))), err => err instanceof LoginError && err.code === 'protocol');
  const chErr2 = new LoginChannel(() => {}, () => {});
  assert.throws(() => chErr2.process(seqPacket(OP.fragment, 0, Buffer.concat([lenHdr(MAX_MESSAGE + 1), Buffer.of(1)]))), err => err instanceof LoginError && err.code === 'protocol');

  // Exact MAX_MESSAGE (128 KiB) fragment reassembly out of order with duplicate conflicting chunk ignored.
  const receivedMax = [];
  const chMax = new LoginChannel(() => {}, m => receivedMax.push(m));
  const fullMax = randomBytes(MAX_MESSAGE);
  const frags = [];
  let seq = 0;
  for (let off = 0; off < fullMax.length;) {
    const first = off === 0;
    const take = Math.min(400, fullMax.length - off);
    const body = first
      ? Buffer.concat([lenHdr(fullMax.length), fullMax.subarray(off, off + take)])
      : fullMax.subarray(off, off + take);
    frags.push(seqPacket(OP.fragment, seq++, body));
    off += take;
  }
  // Feed in reverse order, injecting a conflicting duplicate of fragment 1 before fragment 0 arrives.
  for (let i = frags.length - 1; i >= 1; i--) {
    chMax.process(frags[i]);
    if (i === 1) chMax.process(seqPacket(OP.fragment, 1, Buffer.alloc(400, 0xee)));
  }
  assert.equal(receivedMax.length, 0);
  chMax.process(frags[0]);
  assert.equal(receivedMax.length, 1);
  assert.deepEqual(receivedMax[0], fullMax);

  // Full 0xffff -> 0x0000 wraparound spanning a fragmented message + ReliableSender ACK window.
  const session = confirmSession({ mtu: 496, crcBytes: 2, compressed: false });
  const acks = [];
  const received = [];
  const chWrap = new LoginChannel(p => acks.push({ op: p[1], seq: p.readUInt16BE(2) }), m => received.push(m));
  const sender = new ReliableSender(session, () => {});
  for (let i = 0; i < 65534; i++) {
    sender.write(Buffer.of(0x77, 0x01), i);
    sender.ack(i, false);
    chWrap.process(seqPacket(OP.data, i, Buffer.of(0x77, 0x01)));
  }
  acks.length = 0;
  received.length = 0;

  // Fragmented message spanning seq 65534, 65535, 0, 1 delivered out of order: [1, 0, 65535, dup(65535), 65534].
  chWrap.process(seqPacket(OP.fragment, 1, Buffer.from('DDD')));
  chWrap.process(seqPacket(OP.fragment, 0, Buffer.from('CCC')));
  chWrap.process(seqPacket(OP.fragment, 65535, Buffer.from('BBB')));
  chWrap.process(seqPacket(OP.fragment, 65535, Buffer.from('XXX'))); // duplicate must be ignored
  assert.equal(received.length, 0);
  chWrap.process(seqPacket(OP.fragment, 65534, Buffer.concat([lenHdr(12), Buffer.from('AAA')])));
  assert.equal(received.length, 1);
  assert.equal(received[0].toString(), 'AAABBBCCCDDD');
  assert.deepEqual(acks.at(-1), { op: OP.ackAll, seq: 1 });

  // ReliableSender wraparound cumulative ACK: seq 65534..1 pending, ackAll(0xffff) clears 65534..65535 only.
  for (let i = 65534; i <= 65537; i++) sender.write(Buffer.of(i & 0xff), i);
  sender.ack(0xffff, true);
  const retxAfterWrapAck = [];
  sender.send = pkt => retxAfterWrapAck.push(pkt.readUInt16BE(2));
  sender.tick(70000);
  assert.deepEqual(retxAfterWrapAck, [0, 1]);
  // ackAll(0x0001) clears remaining wrapped packets 0 and 1.
  sender.ack(1, true);
  retxAfterWrapAck.length = 0;
  sender.tick(75000);
  assert.deepEqual(retxAfterWrapAck, []);

  // Far-future window boundary: 0x7fff dropped silently; stale 0x8000 before seq 0 suppresses bogus ackAll(0xffff) (F5-657).
  const winAcks = [];
  const chWin = new LoginChannel(p => winAcks.push({ op: p[1], seq: p.readUInt16BE(2) }), () => {});
  chWin.process(seqPacket(OP.data, 0x7fff, Buffer.of(1, 2)));
  assert.equal(winAcks.length, 0);
  chWin.process(seqPacket(OP.data, 0x8000, Buffer.of(1, 2)));
  assert.deepEqual(winAcks, []);
  // Once seq 0 has been received (#next === 1), 0x8000 is far-future (dropped) and 0x8001 is stale -> ackAll(0).
  chWin.process(seqPacket(OP.data, 0, Buffer.of(1, 2)));
  winAcks.length = 0;
  chWin.process(seqPacket(OP.data, 0x8000, Buffer.of(1, 2)));
  assert.deepEqual(winAcks, []);
  chWin.process(seqPacket(OP.data, 0x8001, Buffer.of(1, 2)));
  assert.deepEqual(winAcks, [{ op: OP.ackAll, seq: 0 }]);
});

// ---------------------------------------------------------------------------
// 7. tools/native-browser.mjs & tools/check-native-*.mjs — abrupt EOF & CLI guards
// ---------------------------------------------------------------------------
test('F5-576: native-browser controller fails pending calls immediately on abrupt stdio[4] EOF and oversized stream EOF', async () => {
  // 1. Abrupt EOF before child exit event rejects immediately (does not hang for 10s timeout).
  const { child, readPipe } = makeMockChild();
  const send = controller(child);
  const p = send('Browser.getVersion');
  const t0 = performance.now();
  readPipe.end();
  await assert.rejects(p, /Chromium control pipe closed/);
  assert.ok(performance.now() - t0 < 500, 'EOF rejection must be immediate');

  // 2. Oversized frame without NUL terminator followed by abrupt EOF fails cleanly.
  const { child: c2, readPipe: r2 } = makeMockChild();
  const send2 = controller(c2);
  const p2 = send2('Target.createTarget');
  r2.write('x'.repeat(16 * 1024 * 1024 + 1));
  await assert.rejects(p2, /exceeded limit/);
  const p3 = send2('Browser.close');
  r2.end();
  await assert.rejects(p3, /Chromium control pipe closed/);

  // 3. check-native-refresh.mjs and check-native-viewport.mjs fail cleanly on bad CLI args.
  for (const script of ['tools/check-native-refresh.mjs', 'tools/check-native-viewport.mjs']) {
    const proc = spawn(process.execPath, [join(REPO_ROOT, script)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const [code] = await once(proc, 'exit');
    assert.notEqual(code, 0, `${script} must exit non-zero without --chromium`);
  }
});
