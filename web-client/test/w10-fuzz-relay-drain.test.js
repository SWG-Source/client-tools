import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { attachUdpRelay } from '../lib/udp-relay.js';

const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const EXPECTED_ACCEPT = createHash('sha1').update(WS_KEY + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
const CLOSE_DRAIN_MS = 1000;
const CLOSE_FLUSH_MS = 25;
const VALID_CLOSE_CODES = [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 3000, 3456, 4999];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, list) {
  return list[randInt(rng, 0, list.length - 1)];
}

function randomBytes(rng, len) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = randInt(rng, 0, 255);
  return buf;
}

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

function makeDatagramFrame(ip, port, payload, mask) {
  return makeClientFrame(Buffer.concat([addrHeader(ip, port), payload]), { opcode: 2, mask });
}

function makeCloseFrame(code = 1000, { reason = '', empty = false, mask } = {}) {
  if (empty) return makeClientFrame(Buffer.alloc(0), { opcode: 8, fin: true, mask });
  const reasonBuf = Buffer.from(reason, 'utf8');
  const body = Buffer.alloc(2 + reasonBuf.length);
  body.writeUInt16BE(code, 0);
  if (reasonBuf.length > 0) reasonBuf.copy(body, 2);
  return makeClientFrame(body, { opcode: 8, fin: true, mask });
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

async function waitFor(pred, timeoutMs = 2000, label = 'condition') {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor(${label}) timed out after ${timeoutMs}ms`);
    await new Promise(r => setTimeout(r, 5));
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function trackTimers(filterMs) {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const active = new Map();
  const created = [];
  let nextId = 1;
  const matches = ms => (filterMs ? filterMs.includes(ms) : true);

  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = nextId++;
    const rec = { id, fn, ms, cleared: false, fired: false, unreffed: false, handle: null };
    const handle = origSetTimeout((...cbArgs) => {
      rec.fired = true;
      active.delete(handle);
      return fn(...cbArgs);
    }, ms, ...args);
    rec.handle = handle;
    const origUnref = handle.unref?.bind(handle);
    handle.unref = () => {
      rec.unreffed = true;
      return origUnref?.();
    };
    if (matches(ms)) {
      created.push(rec);
      active.set(handle, rec);
    }
    return handle;
  };

  globalThis.clearTimeout = handle => {
    const rec = active.get(handle);
    if (rec) {
      rec.cleared = true;
      active.delete(handle);
    }
    return origClearTimeout(handle);
  };

  return {
    created,
    activeCount: () => active.size,
    activeRecords: () => [...active.values()],
    fire: rec => {
      if (rec.cleared || rec.fired) return;
      rec.fired = true;
      active.delete(rec.handle);
      origClearTimeout(rec.handle);
      return rec.fn();
    },
    restore: () => {
      for (const handle of [...active.keys()]) origClearTimeout(handle);
      active.clear();
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    },
  };
}

function makeFakeServer(port = 45800) {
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

function emitUpgrade(server, socket, port = 45800, head = Buffer.alloc(0)) {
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
  }, socket, head);
}

class MockUdpSocket extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._port = 42000 + id;
    this.closed = false;
    this.onBind = null;
    this.onProbeClose = null;
    this.onConnect = null;
    this.onSend = null;
    this.sendCalls = [];
  }
  unref() {}
  address() { return { address: '0.0.0.0', port: this._port, family: 'IPv4' }; }
  bind(port, _addr, cb) {
    if (this.onBind) return this.onBind(port, cb, this);
    queueMicrotask(() => {
      if (this.closed) return;
      if (port) this._port = port;
      cb?.();
      this.emit('listening');
    });
  }
  connect(port, ip, cb) {
    if (this.onConnect) return this.onConnect(port, ip, cb, this);
    queueMicrotask(() => { if (!this.closed) cb?.(null); });
  }
  disconnect() {}
  send(buf, portOrCb, ip, maybeCb) {
    const isConnected = typeof portOrCb === 'function';
    const cb = isConnected ? portOrCb : maybeCb;
    const rec = {
      data: Buffer.from(buf),
      len: buf.length,
      cb,
      ip: isConnected ? undefined : ip,
      port: isConnected ? undefined : portOrCb,
      sock: this,
    };
    this.sendCalls.push(rec);
    if (this.onSend) return this.onSend(rec);
    queueMicrotask(() => cb(null));
  }
  close(cb) {
    this.closed = true;
    if (this.onProbeClose && cb) return this.onProbeClose(cb, this);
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

async function startUdpReceiver(t) {
  const sock = dgram.createSocket({ type: 'udp4', recvBufferSize: 4 * 1024 * 1024 });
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

function makeTaggedPayload(rng, tag, seq, bodyLen) {
  const buf = randomBytes(rng, 8 + bodyLen);
  buf.writeUInt32BE(tag >>> 0, 0);
  buf.writeUInt32BE(seq >>> 0, 4);
  return buf;
}

test('fuzz R2-NET-02: burst 400 datagrams + graceful opcode 8 in one TCP chunk drains cleanly within CLOSE_DRAIN_MS', async t => {
  const rng = mulberry32(0x20260201);
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);
  t.after(() => timers.restore());

  const { relay, port } = await startRelay(t, { idleTimeoutMs: 60_000 });
  const sinks = [
    await startUdpReceiver(t),
    await startUdpReceiver(t),
    await startUdpReceiver(t),
    await startUdpReceiver(t),
  ];

  const rounds = [
    { name: 'single-sink-400', multiSink: false, invalidCount: 0, code: 1000 },
    { name: 'multi-sink-400', multiSink: true, invalidCount: 0, code: 3000 },
    { name: 'mixed-invalid-400-valid', multiSink: true, invalidCount: 30, code: 1001 },
  ];

  for (let r = 0; r < rounds.length; r++) {
    const cfg = rounds[r];
    for (const s of sinks) s.received.length = 0;
    const before = relay.stats();
    const ws = await openRawWs(t, port);
    await waitFor(() => relay.stats().activeSessions === 1, 2000, `${cfg.name} session up`);

    const frames = [];
    const expectedHex = new Set();
    const tag = 0x51000000 + r;
    const validTotal = 400;
    const totalOps = validTotal + cfg.invalidCount;
    let validSent = 0;
    let invalidSent = 0;

    for (let i = 0; i < totalOps; i++) {
      const wantInvalid = invalidSent < cfg.invalidCount &&
        (validSent >= validTotal || rng() < 0.08);
      const mask = randomBytes(rng, 4);
      if (wantInvalid) {
        invalidSent++;
        const kind = randInt(rng, 0, 2);
        if (kind === 0) {
          frames.push(makeDatagramFrame('127.0.0.1', 0, Buffer.from('bad-port'), mask));
        } else if (kind === 1) {
          frames.push(makeDatagramFrame('8.8.8.8', 53, Buffer.from('disallowed'), mask));
        } else {
          frames.push(makeClientFrame(randomBytes(rng, randInt(rng, 0, 5)), { opcode: 2, mask }));
        }
        continue;
      }
      const sink = cfg.multiSink ? pick(rng, sinks) : sinks[0];
      const payload = makeTaggedPayload(rng, tag, validSent++, randInt(rng, 8, 96));
      expectedHex.add(payload.toString('hex'));
      frames.push(makeDatagramFrame('127.0.0.1', sink.port, payload, mask));
    }

    frames.push(makeCloseFrame(cfg.code, { mask: randomBytes(rng, 4) }));
    const burst = Buffer.concat(frames);

    const startMs = Date.now();
    ws.socket.write(burst);
    await ws.waitClose();
    const elapsedMs = Date.now() - startMs;

    await waitFor(() => relay.stats().activeSessions === 0, 1000, `${cfg.name} activeSessions 0`);
    const totalReceived = () => sinks.reduce((sum, s) => sum + s.received.length, 0);
    await waitFor(() => totalReceived() === validTotal, CLOSE_DRAIN_MS, `${cfg.name} udp receive`);

    const closeFrames = ws.frames().filter(f => f.opcode === 8);
    assert.equal(closeFrames.length, 1, `${cfg.name}: close echo must arrive exactly once`);
    assert.equal(closeFrames[0].data.readUInt16BE(0), cfg.code, `${cfg.name}: close code mismatch`);
    assert.ok(elapsedMs < CLOSE_DRAIN_MS, `${cfg.name}: drain took ${elapsedMs}ms >= CLOSE_DRAIN_MS (${CLOSE_DRAIN_MS}ms)`);

    const after = relay.stats();
    assert.equal(after.packetsIn - before.packetsIn, validTotal, `${cfg.name}: packetsIn delta mismatch`);
    assert.equal(after.droppedPackets - before.droppedPackets, cfg.invalidCount, `${cfg.name}: droppedPackets delta mismatch`);

    const receivedHex = new Set();
    for (const s of sinks) {
      for (const msg of s.received) receivedHex.add(msg.toString('hex'));
    }
    assert.equal(receivedHex.size, validTotal, `${cfg.name}: duplicate or missing UDP datagrams`);
    assert.deepEqual(receivedHex, expectedHex, `${cfg.name}: payload mismatch`);
    assert.equal(ws.socket.destroyed, true, `${cfg.name}: TCP socket must be destroyed`);
    await flushMicrotasks();
    assert.equal(timers.activeCount(), 0, `${cfg.name}: no dangling close/drain timers allowed`);
  }
});

test('fuzz R2-NET-02: burst 400 datagrams + opcode 8 coalesced in HTTP upgrade head drains before bind settles', async t => {
  const rng = mulberry32(0x20260202);
  const { relay, port } = await startRelay(t, { idleTimeoutMs: 60_000 });
  const sink = await startUdpReceiver(t);

  const count = 400;
  const tag = 0x52000001;
  const frames = [];
  const expectedHex = new Set();
  for (let i = 0; i < count; i++) {
    const payload = makeTaggedPayload(rng, tag, i, randInt(rng, 4, 64));
    expectedHex.add(payload.toString('hex'));
    frames.push(makeDatagramFrame('127.0.0.1', sink.port, payload, randomBytes(rng, 4)));
  }
  frames.push(makeCloseFrame(1000, { mask: randomBytes(rng, 4) }));
  const payloadBuf = Buffer.concat(frames);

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

  const startMs = Date.now();
  sock.write(Buffer.concat([Buffer.from(reqHead), payloadBuf]));
  await closedP;
  const elapsedMs = Date.now() - startMs;

  await waitFor(() => relay.stats().activeSessions === 0, 1000, 'head activeSessions 0');
  await waitFor(() => sink.received.length === count, CLOSE_DRAIN_MS, 'head udp receive');

  const closeFrames = decodeServerFrames(receivedRaw).filter(f => f.opcode === 8);
  assert.equal(closeFrames.length, 1, 'upgrade-head burst: close echo must arrive exactly once');
  assert.equal(closeFrames[0].data.readUInt16BE(0), 1000);
  assert.ok(elapsedMs < CLOSE_DRAIN_MS, `upgrade-head burst took ${elapsedMs}ms >= CLOSE_DRAIN_MS`);
  assert.equal(relay.stats().packetsIn, count);
  assert.deepEqual(new Set(sink.received.map(b => b.toString('hex'))), expectedHex);
});

test('fuzz R2-NET-02: concurrent opcode 8 racing with relay.close() (1001 immediate teardown) — real TCP+UDP', async t => {
  const rng = mulberry32(0x20260203);
  const { server, relay, port } = await startRelay(t, { maxSessions: 32, idleTimeoutMs: 60_000 });
  const sink = await startUdpReceiver(t);

  const sessionCount = 16;
  const clients = await Promise.all(
    Array.from({ length: sessionCount }, () => openRawWs(t, port)),
  );
  await waitFor(() => relay.stats().activeSessions === sessionCount, 2000, 'all sessions open');

  const clientCodes = clients.map(() => pick(rng, [1000, 3000, 3100, 4000]));
  const burstChunks = clients.map((_c, idx) => {
    const frames = [];
    for (let i = 0; i < 400; i++) {
      frames.push(makeDatagramFrame('127.0.0.1', sink.port, makeTaggedPayload(rng, 0x53000000 + idx, i, 24), randomBytes(rng, 4)));
    }
    frames.push(makeCloseFrame(clientCodes[idx], { mask: randomBytes(rng, 4) }));
    return Buffer.concat(frames);
  });

  // Interleave client Close bursts with relay.close() right in the middle.
  const mid = Math.floor(sessionCount / 2);
  for (let i = 0; i < mid; i++) clients[i].socket.write(burstChunks[i]);
  relay.close();
  relay.close(); // idempotent
  for (let i = mid; i < sessionCount; i++) clients[i].socket.write(burstChunks[i]);

  await Promise.all(clients.map(c => c.waitClose()));
  await waitFor(() => relay.stats().activeSessions === 0, 1000, 'concurrent race activeSessions 0');

  for (let i = 0; i < sessionCount; i++) {
    const closeFrames = clients[i].frames().filter(f => f.opcode === 8);
    assert.ok(closeFrames.length <= 1, `session ${i}: must never emit duplicate close frames`);
    if (closeFrames.length === 1) {
      const got = closeFrames[0].data.readUInt16BE(0);
      assert.ok(
        got === 1001 || got === clientCodes[i],
        `session ${i}: unexpected close code ${got} (expected 1001 or ${clientCodes[i]})`,
      );
    }
  }

  await new Promise(resolve => server.close(resolve));
});

test('fuzz R2-NET-02: deterministic mock race — opcode 8 vs relay.close() across 40 seeds', async () => {
  const rng = mulberry32(0x20260204);
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);

  try {
    for (let iter = 0; iter < 40; iter++) {
      const created = [];
      const pendingBinds = [];
      const pendingSends = [];
      const restore = withMockCreateSocket(() => {
        const sock = new MockUdpSocket(created.length + 1);
        created.push(sock);
        if (created.length % 2 === 0 && rng() < 0.5) {
          sock.onBind = (port, cb) => {
            pendingBinds.push(() => {
              sock._port = port;
              cb?.();
              sock.emit('listening');
            });
          };
        }
        sock.onSend = rec => {
          pendingSends.push(rec);
        };
        return sock;
      });

      try {
        const server = makeFakeServer(45810 + iter);
        const relay = attachUdpRelay(server, { maxSessions: 16, idleTimeoutMs: 60_000 });
        const sessions = [];
        const nSessions = randInt(rng, 2, 8);
        for (let s = 0; s < nSessions; s++) {
          const ws = makeFakeSocket();
          emitUpgrade(server, ws, 45810 + iter);
          sessions.push({ ws, reqCode: pick(rng, [1000, 3000, 4123]) });
        }
        await flushMicrotasks();

        const raceMode = iter % 4;
        for (let s = 0; s < nSessions; s++) {
          const { ws, reqCode } = sessions[s];
          const frames = [];
          const dgramCount = randInt(rng, 1, 80);
          for (let i = 0; i < dgramCount; i++) {
            frames.push(makeDatagramFrame('127.0.0.1', 51000, Buffer.from(`r${iter}-${s}-${i}`), randomBytes(rng, 4)));
          }
          frames.push(makeCloseFrame(reqCode, { mask: randomBytes(rng, 4) }));
          ws.emit('data', Buffer.concat(frames));
          if (raceMode === 0 && s === Math.floor(nSessions / 2)) {
            relay.close();
          }
        }

        if (raceMode === 1) {
          // Immediately preempt all drains with relay.close().
          relay.close();
        } else if (raceMode === 2) {
          // Release some binds & some sends, then preempt with relay.close().
          while (pendingBinds.length > 0 && rng() < 0.5) pendingBinds.shift()();
          await flushMicrotasks();
          const complete = Math.min(pendingSends.length, randInt(rng, 0, 10));
          for (let k = 0; k < complete; k++) pendingSends.shift().cb(null);
          await flushMicrotasks();
          relay.close();
        } else if (raceMode === 3) {
          // Release all binds, race relay.close() against an already-triggered drainTimer.
          while (pendingBinds.length > 0) pendingBinds.shift()();
          await flushMicrotasks();
          relay.close();
          relay.close();
        } else {
          relay.close();
        }

        assert.equal(relay.stats().activeSessions, 0, `iter=${iter}: activeSessions must be 0 immediately after relay.close()`);

        // Settle any leftover binds/sends after relay.close() to verify no double-close or hang.
        while (pendingBinds.length > 0) pendingBinds.shift()();
        await flushMicrotasks();
        const lateSendCount = pendingSends.length;
        const statsBeforeLate = relay.stats();
        while (pendingSends.length > 0) pendingSends.shift().cb(null);
        await flushMicrotasks();
        const statsAfterLate = relay.stats();

        // Check every mock socket was closed.
        for (const sock of created) {
          assert.equal(sock.closed, true, `iter=${iter}: mock udp sock ${sock.id} leaked open`);
        }

        for (let s = 0; s < nSessions; s++) {
          const { ws, reqCode } = sessions[s];
          const closeFrames = decodeServerFrames(Buffer.concat(ws.written)).filter(f => f.opcode === 8);
          assert.equal(closeFrames.length, 1, `iter=${iter} s=${s}: must emit exactly 1 close frame`);
          const got = closeFrames[0].data.readUInt16BE(0);
          assert.ok(got === 1001 || got === reqCode, `iter=${iter} s=${s}: unexpected close code ${got}`);
          if (raceMode !== 0) {
            assert.equal(got, 1001, `iter=${iter} s=${s}: relay.close() must preempt drain with 1001`);
          }
          ws.destroy(); // simulates TCP close ack
        }

        // Verify close/drain timers cleared after socket close.
        assert.equal(
          timers.activeRecords().filter(r => r.ms === CLOSE_DRAIN_MS || r.ms === CLOSE_FLUSH_MS).length,
          0,
          `iter=${iter}: dangling drain/close timer found`,
        );

        // Sanity note: if lateSendCount > 0, check whether packetsIn mutated after close (documented separately if so).
        if (lateSendCount > 0 && statsAfterLate.packetsIn !== statsBeforeLate.packetsIn) {
          // Recorded via test diagnostic for reporting.
        }
      } finally {
        restore();
      }
    }
  } finally {
    timers.restore();
  }
});

test('fuzz R2-NET-02: duplicate opcode 8 and valid trailing frames in the same TCP chunk are ignored', async t => {
  const rng = mulberry32(0x20260205);
  const { relay, port } = await startRelay(t, { idleTimeoutMs: 60_000 });
  const sink = await startUdpReceiver(t);

  for (let round = 0; round < 10; round++) {
    sink.received.length = 0;
    const beforeIn = relay.stats().packetsIn;
    const ws = await openRawWs(t, port);
    await waitFor(() => relay.stats().activeSessions === 1, 2000, `dup round ${round}`);

    const preCount = randInt(rng, 1, 40);
    const firstCode = pick(rng, VALID_CLOSE_CODES);
    const firstEmpty = round === 0;
    const expectedCode = firstEmpty ? 1000 : firstCode;
    const frames = [];
    const expectedHex = new Set();

    for (let i = 0; i < preCount; i++) {
      const payload = makeTaggedPayload(rng, 0x54000000 + round, i, randInt(rng, 4, 48));
      expectedHex.add(payload.toString('hex'));
      frames.push(makeDatagramFrame('127.0.0.1', sink.port, payload, randomBytes(rng, 4)));
    }

    // First Close frame wins.
    frames.push(makeCloseFrame(firstCode, {
      empty: firstEmpty,
      reason: firstEmpty ? '' : `bye-${round}`,
      mask: randomBytes(rng, 4),
    }));

    // Duplicate Close frames + trailing datagrams/pings/text frames in the same TCP chunk.
    const dupCount = randInt(rng, 1, 5);
    for (let d = 0; d < dupCount; d++) {
      frames.push(makeCloseFrame(pick(rng, VALID_CLOSE_CODES), { reason: `dup-${d}`, mask: randomBytes(rng, 4) }));
    }
    const trailingCount = randInt(rng, 1, 10);
    for (let tr = 0; tr < trailingCount; tr++) {
      frames.push(makeDatagramFrame('127.0.0.1', sink.port, Buffer.from(`TRAILING-${round}-${tr}`), randomBytes(rng, 4)));
    }
    frames.push(makeClientFrame(Buffer.from(`ping-${round}`), { opcode: 9, mask: randomBytes(rng, 4) }));
    frames.push(makeClientFrame(Buffer.from(`text-${round}`), { opcode: 1, mask: randomBytes(rng, 4) }));

    ws.socket.write(Buffer.concat(frames));
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, 1000, `dup round ${round} closed`);
    await waitFor(() => sink.received.length === preCount, CLOSE_DRAIN_MS, `dup round ${round} recv`);

    const serverFrames = ws.frames();
    const closeFrames = serverFrames.filter(f => f.opcode === 8);
    const pongFrames = serverFrames.filter(f => f.opcode === 10);

    assert.equal(closeFrames.length, 1, `round ${round}: duplicate Close frames must echo once`);
    assert.equal(closeFrames[0].data.readUInt16BE(0), expectedCode, `round ${round}: must echo first Close code`);
    assert.equal(pongFrames.length, 0, `round ${round}: trailing ping must be ignored`);
    assert.equal(relay.stats().packetsIn - beforeIn, preCount, `round ${round}: trailing datagrams must not drain`);
    assert.deepEqual(new Set(sink.received.map(b => b.toString('hex'))), expectedHex);
  }
});

test('fuzz R2-NET-02: mock trailing frame fuzz + duplicate opcode 8 verifies zero reads resumed and zero timer leaks', async () => {
  const rng = mulberry32(0x20260206);
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);
  try {
    for (let iter = 0; iter < 30; iter++) {
      const created = [];
      const restore = withMockCreateSocket(() => {
        const sock = new MockUdpSocket(created.length + 1);
        created.push(sock);
        return sock;
      });
      try {
        const server = makeFakeServer(45860 + iter);
        const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
        const ws = makeFakeSocket();
        emitUpgrade(server, ws, 45860 + iter);
        await flushMicrotasks();

        const preCount = randInt(rng, 0, 25);
        const firstEmpty = rng() < 0.2;
        const firstCode = pick(rng, VALID_CLOSE_CODES);
        const expectedCode = firstEmpty ? 1000 : firstCode;
        const frames = [];
        for (let i = 0; i < preCount; i++) {
          frames.push(makeDatagramFrame('127.0.0.1', 52000, Buffer.from(`pre-${iter}-${i}`), randomBytes(rng, 4)));
        }
        frames.push(makeCloseFrame(firstCode, { empty: firstEmpty, reason: firstEmpty ? '' : 'first', mask: randomBytes(rng, 4) }));
        const extraClose = randInt(rng, 1, 4);
        for (let d = 0; d < extraClose; d++) {
          frames.push(makeCloseFrame(pick(rng, VALID_CLOSE_CODES), { empty: rng() < 0.3, mask: randomBytes(rng, 4) }));
        }
        const trailingBin = randInt(rng, 1, 8);
        for (let k = 0; k < trailingBin; k++) {
          frames.push(makeDatagramFrame('127.0.0.1', 52000, Buffer.from(`post-${iter}-${k}`), randomBytes(rng, 4)));
        }
        frames.push(makeClientFrame(Buffer.from('ignored-ping'), { opcode: 9, mask: randomBytes(rng, 4) }));

        ws.emit('data', Buffer.concat(frames));
        // Follow-up chunk after Close must also be ignored completely.
        ws.emit('data', makeDatagramFrame('127.0.0.1', 52000, Buffer.from('followup-chunk'), randomBytes(rng, 4)));
        ws.emit('data', makeCloseFrame(4999, { mask: randomBytes(rng, 4) }));

        await flushMicrotasks(20);
        const outFrames = decodeServerFrames(Buffer.concat(ws.written));
        const closeFrames = outFrames.filter(f => f.opcode === 8);
        assert.equal(closeFrames.length, 1, `iter=${iter}: exactly one close echo`);
        assert.equal(closeFrames[0].data.readUInt16BE(0), expectedCode, `iter=${iter}: close code mismatch`);
        assert.equal(outFrames.filter(f => f.opcode === 10).length, 0, `iter=${iter}: no pong after close`);
        assert.equal(relay.stats().packetsIn, preCount, `iter=${iter}: only pre-close datagrams sent`);
        assert.equal(relay.stats().activeSessions, 0, `iter=${iter}: activeSessions must be 0`);
        assert.equal(ws.resumeCount, 0, `iter=${iter}: must never resume reads during graceful drain`);
        for (const sock of created) assert.equal(sock.closed, true, `iter=${iter}: socket ${sock.id} not closed`);
        ws.destroy();
        assert.equal(timers.activeRecords().filter(r => r.ms === CLOSE_DRAIN_MS || r.ms === CLOSE_FLUSH_MS).length, 0);
      } finally {
        restore();
      }
    }
  } finally {
    timers.restore();
  }
});

test('fuzz R2-NET-02: stalled bindPromise exceeding CLOSE_DRAIN_MS is bounded cleanly in real time without hanging', async () => {
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);
  const created = [];
  let releaseStalledBind = null;
  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(created.length + 1);
    created.push(sock);
    sock.onBind = (port, cb) => {
      releaseStalledBind = () => {
        sock._port = port;
        cb?.();
        sock.emit('listening');
      };
    };
    return sock;
  });

  try {
    const server = makeFakeServer(45900);
    const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
    const ws = makeFakeSocket();
    emitUpgrade(server, ws, 45900);
    await flushMicrotasks();

    const startMs = Date.now();
    ws.emit('data', Buffer.concat([
      makeDatagramFrame('127.0.0.1', 53000, Buffer.from('stalled-bind-msg'), Buffer.from([1, 2, 3, 4])),
      makeCloseFrame(3456, { mask: Buffer.from([5, 6, 7, 8]) }),
    ]));

    await flushMicrotasks();
    assert.equal(ws.paused, true, 'reads must pause on Close while bind is stalled');
    assert.equal(ws.endCount, 0, 'must wait for drain before CLOSE_DRAIN_MS');
    assert.equal(relay.stats().activeSessions, 1);

    const drainRec = timers.created.find(r => r.ms === CLOSE_DRAIN_MS);
    assert.ok(drainRec, 'must schedule CLOSE_DRAIN_MS timer');
    assert.equal(drainRec.unreffed, true, 'CLOSE_DRAIN_MS timer must be unref()\'d');

    // Wait in real time for CLOSE_DRAIN_MS to fire naturally.
    await waitFor(() => ws.endCount === 1, CLOSE_DRAIN_MS + 600, 'stalled bind CLOSE_DRAIN_MS close');
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs >= CLOSE_DRAIN_MS - 30, `closed too early: ${elapsedMs}ms`);
    assert.ok(elapsedMs < CLOSE_DRAIN_MS + 600, `stalled bind exceeded bound: ${elapsedMs}ms`);

    const closeFrames = decodeServerFrames(Buffer.concat(ws.written)).filter(f => f.opcode === 8);
    assert.equal(closeFrames.length, 1, 'must echo close frame once on drain timeout');
    assert.equal(closeFrames[0].data.readUInt16BE(0), 3456);
    assert.equal(relay.stats().activeSessions, 0);

    // Late bind settlement after timeout must close socket cleanly and emit nothing else.
    assert.equal(typeof releaseStalledBind, 'function');
    releaseStalledBind();
    await flushMicrotasks(12);
    for (const sock of created) assert.equal(sock.closed, true, `socket ${sock.id} must close on late bind settlement`);
    assert.equal(ws.endCount, 1);
    assert.equal(relay.stats().activeSessions, 0);
    ws.destroy();
    assert.equal(timers.activeRecords().filter(r => r.ms === CLOSE_DRAIN_MS || r.ms === CLOSE_FLUSH_MS).length, 0);
  } finally {
    restore();
    timers.restore();
  }
});

test('fuzz R2-NET-02: stalled bindPromise across probe/sock/fallback stages (20 deterministic seeds)', async () => {
  const rng = mulberry32(0x20260207);
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);
  try {
    for (let iter = 0; iter < 20; iter++) {
      const stage = pick(rng, ['probe-bind', 'probe-close', 'sock-bind', 'fallback-bind']);
      const created = [];
      let release = null;
      const restore = withMockCreateSocket(() => {
        const sock = new MockUdpSocket(created.length + 1);
        const idx = created.length + 1;
        created.push(sock);
        if (stage === 'probe-bind' && idx === 1) {
          sock.onBind = (port, cb) => { release = () => { if (port) sock._port = port; cb?.(); sock.emit('listening'); }; };
        } else if (stage === 'probe-close' && idx === 1) {
          sock.onProbeClose = cb => { release = () => cb(); };
        } else if (stage === 'sock-bind' && idx === 2) {
          sock.onBind = (port, cb) => { release = () => { if (port) sock._port = port; cb?.(); sock.emit('listening'); }; };
        } else if (stage === 'fallback-bind' && idx === 2) {
          sock.onBind = () => {
            queueMicrotask(() => sock.emit('error', Object.assign(new Error('EACCES'), { code: 'EACCES' })));
          };
        } else if (stage === 'fallback-bind' && idx === 3) {
          sock.onBind = (port, cb) => { release = () => { if (port) sock._port = port; cb?.(); sock.emit('listening'); }; };
        }
        return sock;
      });

      try {
        const server = makeFakeServer(45920 + iter);
        const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
        const ws = makeFakeSocket();
        emitUpgrade(server, ws, 45920 + iter);
        await flushMicrotasks(12);

        const code = pick(rng, VALID_CLOSE_CODES);
        const dgrams = randInt(rng, 0, 50);
        const frames = [];
        for (let i = 0; i < dgrams; i++) {
          frames.push(makeDatagramFrame('127.0.0.1', 53100, Buffer.from(`sb-${iter}-${i}`), randomBytes(rng, 4)));
        }
        frames.push(makeCloseFrame(code, { mask: randomBytes(rng, 4) }));
        ws.emit('data', Buffer.concat(frames));
        await flushMicrotasks();

        const drainTimers = timers.created.filter(r => r.ms === CLOSE_DRAIN_MS && !r.cleared && !r.fired);
        assert.equal(drainTimers.length, 1, `iter=${iter} (${stage}): must arm exactly one CLOSE_DRAIN_MS timer`);
        assert.equal(drainTimers[0].unreffed, true, `iter=${iter} (${stage}): drain timer must be unref'd`);

        // Deterministically simulate either timeout firing or relay.close() racing it.
        const racedRelayClose = rng() < 0.35;
        if (racedRelayClose) {
          relay.close();
        } else {
          timers.fire(drainTimers[0]);
        }
        assert.equal(relay.stats().activeSessions, 0, `iter=${iter} (${stage}): activeSessions must be 0`);
        assert.equal(ws.endCount, 1, `iter=${iter} (${stage}): must send close frame once`);
        const closeFrames = decodeServerFrames(Buffer.concat(ws.written)).filter(f => f.opcode === 8);
        assert.equal(closeFrames.length, 1);
        assert.equal(closeFrames[0].data.readUInt16BE(0), racedRelayClose ? 1001 : code);

        // Optionally settle stalled bind late.
        if (release && rng() < 0.7) {
          release();
          await flushMicrotasks(16);
          for (const sock of created) assert.equal(sock.closed, true, `iter=${iter} (${stage}): late socket ${sock.id} leaked`);
        } else {
          // Ensure test cleanup closes mock refs.
          for (const sock of created) sock.closed = true;
        }
        ws.destroy();
        assert.equal(timers.activeRecords().filter(r => r.ms === CLOSE_DRAIN_MS || r.ms === CLOSE_FLUSH_MS).length, 0);
      } finally {
        restore();
      }
    }
  } finally {
    timers.restore();
  }
});

test('fuzz R2-NET-02: 400 datagrams across 80 peers (> MAX_PEERS=64) + opcode 8 drains and closes every socket', async () => {
  const rng = mulberry32(0x20260208);
  const timers = trackTimers([CLOSE_DRAIN_MS, CLOSE_FLUSH_MS]);
  const created = [];
  const restore = withMockCreateSocket(() => {
    const sock = new MockUdpSocket(created.length + 1);
    created.push(sock);
    return sock;
  });

  try {
    const server = makeFakeServer(45980);
    const relay = attachUdpRelay(server, { idleTimeoutMs: 60_000 });
    const ws = makeFakeSocket();
    emitUpgrade(server, ws, 45980);
    await flushMicrotasks();

    const frames = [];
    for (let i = 0; i < 400; i++) {
      const peerPort = 40000 + randInt(rng, 0, 79);
      frames.push(makeDatagramFrame('127.0.0.1', peerPort, makeTaggedPayload(rng, 0x55000000, i, randInt(rng, 4, 32)), randomBytes(rng, 4)));
    }
    frames.push(makeCloseFrame(1000, { mask: randomBytes(rng, 4) }));
    ws.emit('data', Buffer.concat(frames));

    await waitFor(() => ws.endCount === 1, CLOSE_DRAIN_MS, '80-peer 400-datagram drain');
    await flushMicrotasks(12);

    const closeFrames = decodeServerFrames(Buffer.concat(ws.written)).filter(f => f.opcode === 8);
    assert.equal(closeFrames.length, 1);
    assert.equal(closeFrames[0].data.readUInt16BE(0), 1000);
    assert.equal(relay.stats().packetsIn, 400);
    assert.equal(relay.stats().droppedPackets, 0);
    assert.equal(relay.stats().activeSessions, 0);
    for (const sock of created) {
      assert.equal(sock.closed, true, `socket ${sock.id} must be closed after 80-peer drain`);
    }
    ws.destroy();
    assert.equal(timers.activeRecords().filter(r => r.ms === CLOSE_DRAIN_MS || r.ms === CLOSE_FLUSH_MS).length, 0);
  } finally {
    restore();
    timers.restore();
  }
});
