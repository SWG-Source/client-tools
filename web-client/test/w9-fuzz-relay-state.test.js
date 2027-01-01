import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';

const WS_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const MAX_DATAGRAM = 65507;
const MAX_FRAME_BYTES = MAX_DATAGRAM + 6;
const MAX_FRAGMENTS = 128;
const MAX_PEERS = 64;
const MAX_INFLIGHT_UDP = 64;
const MAX_WRITE_BUFFER = 4 * 1024 * 1024;
const UNREACH_COOLDOWN_MS = 250;
const UNREACH_BURST = 2;
const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];
const CUMULATIVE_KEYS = [
  'packetsIn',
  'packetsOut',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'rejectedOrigins',
];
const INVALID_CLOSE_CODES = [0, 999, 1004, 1005, 1006, 1015, 1016, 2999, 5000, 65535];
const RESERVED_DATA_OPCODES = [3, 4, 5, 6, 7];
const CONTROL_OPCODES = [8, 9, 10, 11, 12, 13, 14, 15];
const UNREACH_RE = /^SWG-ICMP\/1 unreach (\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}) (\d{1,5})$/;

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function randBool(rng, p = 0.5) {
  return rng() < p;
}

function pick(rng, arr) {
  return arr[randInt(rng, 0, arr.length - 1)];
}

function randMask(rng) {
  return Buffer.from([
    randInt(rng, 0, 255),
    randInt(rng, 0, 255),
    randInt(rng, 0, 255),
    randInt(rng, 0, 255),
  ]);
}

function patternBuffer(len, seed = 1) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = (seed + i * 37 + (i >> 3) * 17) & 0xff;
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

function decodeServerFrames(chunks) {
  let buf = Buffer.concat(chunks);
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

function extractUnreachMessages(socket) {
  const msgs = [];
  for (const frame of decodeServerFrames(socket.written)) {
    if (frame.opcode !== 2 || frame.data.length < 6) continue;
    const srcIp = `${frame.data[0]}.${frame.data[1]}.${frame.data[2]}.${frame.data[3]}`;
    const srcPort = frame.data.readUInt16BE(4);
    if (srcIp === '0.0.0.0' && srcPort === 0) {
      const text = frame.data.subarray(6).toString('utf8');
      const m = UNREACH_RE.exec(text);
      if (m) msgs.push({ ip: m[1], port: Number(m[2]), text });
    }
  }
  return msgs;
}

function makeFakeServer(port = 44777) {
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
  socket.destroyCount = 0;
  socket.endCount = 0;
  socket.written = [];
  socket.pause = () => {
    socket.pauseCount++;
    socket.paused = true;
  };
  socket.resume = () => {
    socket.resumeCount++;
    socket.paused = false;
  };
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

function emitUpgrade(server, socket, {
  port = 44777,
  url = '/udp',
  method = 'GET',
  remoteAddress = '127.0.0.1',
  host,
  origin,
  connection = 'Upgrade',
  upgrade = 'websocket',
  version = '13',
  key = WS_KEY,
  site = 'same-origin',
  rawHeaders = null,
  httpVersionMajor = 1,
  httpVersionMinor = 1,
  head = Buffer.alloc(0),
} = {}) {
  const headers = {
    host: host ?? `127.0.0.1:${port}`,
    origin: origin ?? `http://127.0.0.1:${port}`,
    connection,
    upgrade,
    'sec-websocket-version': version,
    'sec-websocket-key': key,
  };
  if (site !== undefined) headers['sec-fetch-site'] = site;
  const req = {
    url,
    method,
    httpVersionMajor,
    httpVersionMinor,
    socket: { remoteAddress },
    headers,
    ...(rawHeaders ? { rawHeaders } : {}),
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

function withFakeNow(initial = 10_000) {
  const origNow = Date.now;
  let now = initial;
  Date.now = () => now;
  return {
    get: () => now,
    set: v => { now = v; },
    advance: ms => { now += ms; },
    restore: () => { Date.now = origNow; },
  };
}

function assertBoundedStats(stats, prev = null, maxSessions = 64, label = 'stats') {
  assert.deepEqual(Object.keys(stats).sort(), [...STAT_KEYS].sort(), `${label}: exact keys`);
  for (const k of STAT_KEYS) {
    assert.ok(Number.isSafeInteger(stats[k]) && stats[k] >= 0, `${label}: ${k}=${stats[k]} must be non-negative safe integer`);
  }
  assert.ok(stats.activeSessions <= maxSessions, `${label}: activeSessions=${stats.activeSessions} exceeds ${maxSessions}`);
  if (prev) {
    for (const k of CUMULATIVE_KEYS) {
      assert.ok(stats[k] >= prev[k], `${label}: cumulative ${k} regressed ${prev[k]} -> ${stats[k]}`);
    }
  }
  return stats;
}

function installRejectionTrap(t) {
  const rejections = [];
  const onRej = err => rejections.push(err);
  process.on('unhandledRejection', onRej);
  t.after(() => process.removeListener('unhandledRejection', onRej));
  return rejections;
}

function makeErr(code, msg = code) {
  const err = new Error(msg);
  err.code = code;
  return err;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function peerIpPort(idx) {
  const a = 127;
  const b = (idx >>> 8) & 0xff;
  const c = idx & 0xff;
  const port = 10000 + (idx % 50000);
  return { ip: `${a}.${b}.${c}.1`, port, key: `${a}.${b}.${c}.1:${port}` };
}

class ControllableUdpSocket extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._port = 40000 + (id % 20000);
    this.bound = false;
    this.closed = false;
    this.closeCount = 0;
    this.disconnectCount = 0;
    this.disconnectThrowCount = 0;
    this.connected = null;
    this.bindCalls = [];
    this.connectCalls = [];
    this.sendCalls = [];
    this.onBind = null;
    this.onClose = null;
    this.onConnect = null;
    this.onSend = null;
    this.onDisconnect = null;
  }
  unref() {}
  address() {
    if (this.closed) throw new Error('EBADF');
    return { address: '0.0.0.0', port: this._port, family: 'IPv4' };
  }
  bind(port, addr, cb) {
    this.bindCalls.push({ port, addr, cb });
    if (this.onBind) return this.onBind(port, addr, cb);
    queueMicrotask(() => {
      if (this.closed) return;
      this.bound = true;
      if (port) this._port = port;
      if (cb) cb();
      this.emit('listening');
    });
  }
  connect(port, ip, cb) {
    this.connectCalls.push({ port, ip, cb });
    if (this.onConnect) return this.onConnect(port, ip, cb);
    queueMicrotask(() => {
      if (this.closed) return;
      this.connected = { ip, port };
      if (cb) cb(null);
    });
  }
  disconnect() {
    this.disconnectCount++;
    if (this.onDisconnect) {
      const res = this.onDisconnect();
      if (res === 'throw') {
        this.disconnectThrowCount++;
        throw makeErr('EINVAL', 'disconnect failed');
      }
    }
    this.connected = null;
  }
  send(buf, portOrCb, ip, maybeCb) {
    const isConnected = typeof portOrCb === 'function';
    const cb = isConnected ? portOrCb : maybeCb;
    const port = isConnected ? this.connected?.port : portOrCb;
    const dstIp = isConnected ? this.connected?.ip : ip;
    const rec = { len: buf.length, connected: isConnected, ip: dstIp, port, cb, settled: false };
    this.sendCalls.push(rec);
    if (this.onSend) return this.onSend(rec);
    queueMicrotask(() => {
      if (rec.settled) return;
      rec.settled = true;
      cb(null);
    });
  }
  close(cb) {
    this.closeCount++;
    this.closed = true;
    this.connected = null;
    if (this.onClose) return this.onClose(cb);
    if (cb) queueMicrotask(cb);
  }
}

test('fuzz: mixed primary/secondary connect() sync throws, async errors, and ECONNREFUSED under TCP backpressure', async t => {
  const rejections = installRejectionTrap(t);
  const seeds = [0x1a2b3c4d, 0x5f6e7d8c, 0x99aabbcc, 0xdeadbeef, 0x20261222];

  for (const seed of seeds) {
    const rng = mulberry32(seed);
    const created = [];
    const pendingConnects = [];
    const pendingSends = [];
    let primarySock = null;
    let createSocketThrowBudget = 0;

    const restore = withMockCreateSocket(() => {
      if (createSocketThrowBudget > 0) {
        createSocketThrowBudget--;
        throw makeErr('EMFILE', 'mock createSocket limit');
      }
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) primarySock = sock;

      sock.onConnect = (port, ip, cb) => {
        const isPrimary = sock === primarySock;
        const roll = rng();
        if (roll < 0.16) {
          throw makeErr(randBool(rng, 0.5) ? 'ECONNREFUSED' : 'EINVAL', 'sync connect throw');
        }
        const entry = { sock, isPrimary, port, ip, cb, settled: false };
        pendingConnects.push(entry);
      };

      sock.onSend = rec => {
        const isPrimary = sock === primarySock;
        if (randBool(rng, 0.08)) {
          rec.settled = true;
          throw makeErr(randBool(rng, 0.5) ? 'ECONNREFUSED' : 'EMSGSIZE', 'sync send throw');
        }
        pendingSends.push({ sock, isPrimary, rec });
      };

      return sock;
    });

    try {
      const server = makeFakeServer(44780);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44780 });

      await flushMicrotasks(12);
      assert.ok(primarySock, `seed ${seed}: primary socket must bind`);

      let prevStats = assertBoundedStats(relay.stats(), null, 4, `seed-${seed}-init`);
      let submitted = 0;
      const peers = Array.from({ length: 18 }, (_, i) => peerIpPort(i + 1));

      // Fill past MAX_INFLIGHT_UDP to guarantee TCP backpressure (socketPaused === true).
      const primeFrames = [];
      for (let i = 0; i < MAX_INFLIGHT_UDP + 24; i++) {
        const p = peers[i % peers.length];
        primeFrames.push(makeDatagramFrame(p.ip, p.port, patternBuffer(12 + (i % 16), seed + i), randMask(rng)));
        submitted++;
      }
      ws.emit('data', Buffer.concat(primeFrames));
      assert.equal(ws.paused, true, `seed ${seed}: backpressure must pause TCP socket`);
      assert.ok(ws.pauseCount >= 1);

      let maxCreatedPerStep = 0;
      let inboundAndUnreachDrops = 0;
      for (let step = 0; step < 140; step++) {
        const createdBefore = created.length;
        const op = randInt(rng, 0, 99);

        if (op < 28 && pendingConnects.length > 0) {
          const idx = randInt(rng, 0, pendingConnects.length - 1);
          const [pc] = pendingConnects.splice(idx, 1);
          pc.settled = true;
          const outcome = rng();
          if (outcome < 0.35) {
            pc.sock.connected = { ip: pc.ip, port: pc.port };
            pc.cb(null);
          } else if (outcome < 0.7) {
            pc.cb(makeErr('ECONNREFUSED'));
          } else {
            pc.cb(makeErr('ENETUNREACH'));
          }
        } else if (op < 56 && pendingSends.length > 0) {
          const batch = Math.min(pendingSends.length, randInt(rng, 1, 6));
          for (let b = 0; b < batch; b++) {
            const idx = randInt(rng, 0, pendingSends.length - 1);
            const [ps] = pendingSends.splice(idx, 1);
            if (ps.rec.settled) continue;
            ps.rec.settled = true;
            const outcome = rng();
            if (outcome < 0.55) ps.rec.cb(null);
            else if (outcome < 0.85) ps.rec.cb(makeErr('ECONNREFUSED'));
            else ps.rec.cb(makeErr('EAGAIN'));
          }
        } else if (op < 68 && created.length > 0) {
          // Emit async socket error (ECONNREFUSED or fatal on secondary; keep fatal primary rare).
          const s = pick(rng, created.filter(x => !x.closed && x.listenerCount('error') > 0));
          if (s) {
            const isPrimary = s === primarySock;
            const code = isPrimary
              ? (seed === 0xdeadbeef && step > 100 ? 'EPIPE' : 'ECONNREFUSED')
              : (randBool(rng, 0.7) ? 'ECONNREFUSED' : 'EPIPE');
            s.emit('error', makeErr(code));
          }
        } else if (op < 80 && created.length > 0) {
          // Inbound reply from a known or unknown peer.
          const s = pick(rng, created.filter(x => !x.closed && x.listenerCount('message') > 0));
          if (s) {
            const p = randBool(rng, 0.8) ? pick(rng, peers) : peerIpPort(999);
            const packetsOutBefore = relay.stats().packetsOut;
            const dropsBefore = relay.stats().droppedPackets;
            s.emit('message', patternBuffer(8, step), { address: p.ip, port: p.port });
            const stNow = relay.stats();
            if (stNow.packetsOut === packetsOutBefore) inboundAndUnreachDrops += stNow.droppedPackets - dropsBefore;
          }
        } else if (op < 92) {
          // Submit more datagrams, occasionally toggling createSocket throw budget or write backpressure.
          if (randBool(rng, 0.25)) createSocketThrowBudget = randInt(rng, 1, 2);
          ws.writableLength = randBool(rng, 0.2) ? MAX_WRITE_BUFFER + 1024 : 0;
          const burst = randInt(rng, 1, 4);
          for (let b = 0; b < burst; b++) {
            const p = pick(rng, peers);
            const dropsBefore = relay.stats().droppedPackets;
            ws.emit('data', makeDatagramFrame(p.ip, p.port, patternBuffer(10, step + b), randMask(rng)));
            submitted++;
            if (ws.writableLength > MAX_WRITE_BUFFER) inboundAndUnreachDrops += relay.stats().droppedPackets - dropsBefore;
          }
          ws.writableLength = 0;
        } else {
          // Trigger primary connect retry or benign ping frame.
          ws.emit('data', makeClientFrame(Buffer.from('ok'), { opcode: 9, mask: randMask(rng) }));
        }

        maxCreatedPerStep = Math.max(maxCreatedPerStep, created.length - createdBefore);
        prevStats = assertBoundedStats(relay.stats(), prevStats, 4, `seed-${seed}-step-${step}`);
        // Guard against runaway socket creation / respawn loops.
        assert.ok(created.length - createdBefore <= MAX_PEERS + 16, `seed ${seed}: respawn spike ${created.length - createdBefore}`);
      }

      // Drain remaining pending connects & sends.
      ws.writableLength = 0;
      let drainLoops = 0;
      while ((pendingConnects.length > 0 || pendingSends.length > 0) && drainLoops < 2000) {
        drainLoops++;
        if (pendingConnects.length > 0) {
          const pc = pendingConnects.shift();
          pc.settled = true;
          pc.cb(randBool(rng, 0.5) ? null : makeErr('ECONNREFUSED'));
        }
        if (pendingSends.length > 0) {
          const ps = pendingSends.shift();
          if (!ps.rec.settled) {
            ps.rec.settled = true;
            ps.rec.cb(randBool(rng, 0.5) ? null : makeErr('ECONNREFUSED'));
          }
        }
      }
      assert.ok(drainLoops < 2000, `seed ${seed}: drain must terminate without respawn loop`);

      const afterDrain = assertBoundedStats(relay.stats(), prevStats, 4, `seed-${seed}-drained`);
      if (!ws.destroyed) {
        assert.ok(afterDrain.packetsIn + afterDrain.droppedPackets >= submitted,
          `seed ${seed}: every submitted datagram must be either sent or dropped`);
        assert.ok(afterDrain.packetsIn <= submitted,
          `seed ${seed}: packetsIn must never exceed submitted`);
        // Upper bound accounts for dropped inbound replies and emitUnreach backpressure drops.
        assert.ok(afterDrain.packetsIn + afterDrain.droppedPackets <= submitted + inboundAndUnreachDrops + 128,
          `seed ${seed}: droppedPackets must stay bounded`);
        assert.equal(ws.paused, false, `seed ${seed}: TCP socket must resume after backpressure drains`);
        assert.equal(ws.pauseCount, ws.resumeCount, `seed ${seed}: balanced pause/resume counts`);
      } else {
        assert.ok(afterDrain.packetsIn <= submitted,
          `seed ${seed}: closed session packetsIn must never exceed submitted`);
        assert.equal(afterDrain.activeSessions, 0,
          `seed ${seed}: fatally closed session must decrement activeSessions`);
      }

      // Tear down session cleanly and verify zero leaked sockets.
      ws.emit('close');
      await flushMicrotasks(8);
      const finalStats = assertBoundedStats(relay.stats(), afterDrain, 4, `seed-${seed}-final`);
      assert.equal(finalStats.activeSessions, 0, `seed ${seed}: activeSessions must return to 0`);
      for (const s of created) {
        assert.ok(s.closed, `seed ${seed}: socket #${s.id} must be closed`);
        assert.ok(s.closeCount <= 2, `seed ${seed}: socket #${s.id} closed ${s.closeCount} times`);
      }
      assert.ok(maxCreatedPerStep <= MAX_PEERS + 16);
    } finally {
      restore();
    }
  }

  assert.equal(rejections.length, 0, `Expected zero unhandled rejections, got ${rejections.length}`);
});

test('fuzz: disconnectPrimary() throwing repeatedly followed by recovery (releases primary on late reply)', async t => {
  const rejections = installRejectionTrap(t);

  // Part A: deterministic eviction while disconnect() throws, followed by late reply when disconnect() succeeds.
  {
    const created = [];
    let primarySock = null;
    let shouldThrowDisconnect = true;

    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) primarySock = sock;
      sock.onDisconnect = () => (shouldThrowDisconnect ? 'throw' : 'ok');
      return sock;
    });

    try {
      const server = makeFakeServer(44781);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44781 });
      await flushMicrotasks(12);
      assert.ok(primarySock);

      // First peer uses primary and connects.
      const p0 = peerIpPort(1);
      ws.emit('data', makeDatagramFrame(p0.ip, p0.port, Buffer.from('hello')));
      await flushMicrotasks(8);
      assert.equal(primarySock.connectCalls.length, 1);
      assert.ok(primarySock.connected);

      // Evict p0 with 64 distinct peers while disconnect() throws.
      // Because drainUdp() halts head-of-line on each secondary connect(), flush in rounds until drained.
      const evictFrames = [];
      for (let i = 2; i <= MAX_PEERS + 1; i++) {
        const p = peerIpPort(i);
        evictFrames.push(makeDatagramFrame(p.ip, p.port, Buffer.from('x')));
      }
      ws.emit('data', Buffer.concat(evictFrames));
      await flushMicrotasks(MAX_PEERS * 4 + 20);
      assert.ok(primarySock.disconnectThrowCount >= 1, 'primary disconnect() must have thrown on eviction');
      assert.ok(primarySock.connected, 'primary stays logically connected after throwing disconnect');

      // Repeated replies from evicted p0 while disconnect() continues throwing.
      for (let r = 0; r < 5; r++) {
        primarySock.emit('message', Buffer.from('late'), { address: p0.ip, port: p0.port });
      }
      assert.ok(primarySock.disconnectThrowCount >= 6);

      // Recovery: disconnect() now succeeds on next late reply from evicted p0.
      const disconnectsBefore = primarySock.disconnectCount;
      shouldThrowDisconnect = false;
      primarySock.emit('message', Buffer.from('recover'), { address: p0.ip, port: p0.port });
      assert.equal(primarySock.disconnectCount, disconnectsBefore + 1);
      assert.equal(primarySock.connected, null, 'primary disconnect() recovered cleanly');

      // Fixed (lib/udp-relay.js:811-814): udp.on('message') calls maybeReleasePrimary() after
      // disconnectPrimary(), so once the evicted primary recovers with udpInFlight === 0,
      // udpPrimaryAssigned resets to false and the next new peer reuses the primary socket.
      const sendCountBefore = primarySock.sendCalls.length;
      const pAfter = peerIpPort(200);
      ws.emit('data', makeDatagramFrame(pAfter.ip, pAfter.port, Buffer.from('after-recover')));
      await flushMicrotasks(6);
      assert.equal(primarySock.sendCalls.length, sendCountBefore + 1,
        'recovered evicted primary must be released back to primary pool');

      const st = assertBoundedStats(relay.stats(), null, 4, 'disconnect-recover');
      // 1 (p0) + 64 (evictFrames) + 1 (pAfter) = 66 outbound + 6 dropped late replies from evicted p0 = 72.
      assert.equal(st.packetsIn + st.droppedPackets, 1 + MAX_PEERS + 1 + 6);

      ws.emit('close');
      await flushMicrotasks(6);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed);
    } finally {
      restore();
    }
  }

  // Part B: Mulberry32 fuzz of repeated throwing disconnect() with in-flight sends & peer evictions.
  for (const seed of [0x11223344, 0x55667788, 0x99887766]) {
    const rng = mulberry32(seed);
    const created = [];
    const pendingSends = [];
    let primarySock = null;
    let throwProb = 0.9;

    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) primarySock = sock;
      sock.onDisconnect = () => (randBool(rng, throwProb) ? 'throw' : 'ok');
      sock.onSend = rec => pendingSends.push(rec);
      return sock;
    });

    try {
      const server = makeFakeServer(44782);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44782 });
      await flushMicrotasks(12);

      let submitted = 0;
      let prev = assertBoundedStats(relay.stats(), null, 4, `disc-fuzz-${seed}-init`);
      const pPrimary = peerIpPort(1);
      ws.emit('data', makeDatagramFrame(pPrimary.ip, pPrimary.port, Buffer.from('p0'), randMask(rng)));
      submitted++;
      await flushMicrotasks(6);

      for (let step = 0; step < 80; step++) {
        if (step === 50) throwProb = 0.0; // switch to recovery phase
        const act = randInt(rng, 0, 5);
        if (act === 0) {
          primarySock.emit('message', Buffer.from('r'), { address: pPrimary.ip, port: pPrimary.port });
        } else if (act === 1) {
          const p = peerIpPort(2 + (step % 70));
          ws.emit('data', makeDatagramFrame(p.ip, p.port, Buffer.from('e'), randMask(rng)));
          submitted++;
        } else if (act === 2 && pendingSends.length > 0) {
          const rec = pendingSends.shift();
          rec.settled = true;
          rec.cb(randBool(rng, 0.25) ? makeErr('ECONNREFUSED') : null);
        } else if (act === 3) {
          // Batch evict to force primary eviction paths.
          const batch = [];
          for (let j = 0; j < 12; j++) {
            const p = peerIpPort(100 + ((step * 12 + j) % 90));
            batch.push(makeDatagramFrame(p.ip, p.port, Buffer.from('b'), randMask(rng)));
            submitted++;
          }
          ws.emit('data', Buffer.concat(batch));
        } else if (act === 4) {
          ws.emit('data', makeDatagramFrame(pPrimary.ip, pPrimary.port, Buffer.from('p'), randMask(rng)));
          submitted++;
        } else {
          await flushMicrotasks(2);
        }
        prev = assertBoundedStats(relay.stats(), prev, 4, `disc-fuzz-${seed}-${step}`);
      }

      let drainGuard = 0;
      while (drainGuard < 500) {
        drainGuard++;
        let progressed = false;
        while (pendingSends.length > 0) {
          const rec = pendingSends.shift();
          if (!rec.settled) { rec.settled = true; rec.cb(null); progressed = true; }
        }
        await flushMicrotasks(4);
        if (!progressed && pendingSends.length === 0) break;
      }
      assert.ok(drainGuard < 500, `disc-fuzz-${seed}: drain must terminate`);

      const drained = assertBoundedStats(relay.stats(), prev, 4, `disc-fuzz-${seed}-drain`);
      // Account for any late replies from evicted primary dropped by forwardInbound().
      assert.ok(drained.packetsIn + drained.droppedPackets >= submitted);
      assert.ok(drained.packetsIn <= submitted);

      ws.emit('close');
      await flushMicrotasks(6);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed);
    } finally {
      restore();
    }
  }

  // Part D (fixed lib/udp-relay.js:798-802):
  // If socket closes synchronously during bindLockedUdp() (before registering session),
  // attachUdpRelay checks `if (closed)` and returns without leaking activeSessions / sessions.
  {
    const created = [];
    let ws = null;
    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      sock.onBind = () => {
        if (ws) ws.emit('close');
      };
      return sock;
    });
    try {
      const server = makeFakeServer(44790);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44790 });
      await flushMicrotasks(8);

      ws.emit('close');
      server.emit('close');
      await flushMicrotasks(8);
      assert.equal(relay.stats().activeSessions, 0,
        'sync close during bindLockedUdp must not leak activeSessions');
    } finally {
      restore();
    }
  }

  assert.equal(rejections.length, 0);
});

test('fuzz: SWG-ICMP/1 unreach burst throttle & unreachState cap across 100 distinct peers', async t => {
  const rejections = installRejectionTrap(t);
  const clock = withFakeNow(50_000);

  // Part A: 100 distinct peers routed via primary sock.on('error') / onSent(ECONNREFUSED)
  // so peers are NOT prematurely cleared by evictPeer on connect failure.
  {
    const created = [];
    const peerSocks = new Map();
    const pendingSends = [];
    let primarySock = null;

    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      if (created.length === 2) primarySock = sock;
      sock.onConnect = (port, ip, cb) => {
        peerSocks.set(`${ip}:${port}`, sock);
        queueMicrotask(() => {
          if (sock.closed) return;
          sock.connected = { ip, port };
          cb(null);
        });
      };
      sock.onSend = rec => {
        pendingSends.push(rec);
      };
      return sock;
    });

    try {
      const server = makeFakeServer(44783);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44783 });
      await flushMicrotasks(12);
      assert.ok(primarySock);

      // Register 100 distinct peers sequentially; because MAX_PEERS=64, older peers get evicted.
      // Emit ECONNREFUSED directly via onSent callbacks for each peer's sends while active!
      const rng = mulberry32(0x73776701);
      const allPeers = Array.from({ length: 100 }, (_, i) => peerIpPort(1 + i));

      // First: burst 64 live peers with 5 ECONNREFUSED each in same millisecond.
      // Drain head-of-line connects after every peer so all 64 peers are registered and live.
      for (let i = 0; i < MAX_PEERS; i++) {
        const p = allPeers[i];
        ws.emit('data', makeDatagramFrame(p.ip, p.port, Buffer.from('probe'), randMask(rng)));
        await flushMicrotasks(6);
      }

      for (let i = 0; i < MAX_PEERS; i++) {
        const p = allPeers[i];
        const sock = peerSocks.get(p.key);
        assert.ok(sock, `peer ${p.key} socket must exist`);
        for (let b = 0; b < 5; b++) {
          sock.emit('error', makeErr('ECONNREFUSED'));
        }
      }

      const countsAfterFirst = new Map();
      for (const m of extractUnreachMessages(ws)) {
        const k = `${m.ip}:${m.port}`;
        countsAfterFirst.set(k, (countsAfterFirst.get(k) ?? 0) + 1);
      }
      assert.equal(countsAfterFirst.size, MAX_PEERS);
      for (const [k, c] of countsAfterFirst) {
        assert.equal(c, UNREACH_BURST, `peer ${k} must be burst-capped at ${UNREACH_BURST} per cooldown window`);
      }

      // Within cooldown window, additional ECONNREFUSED emits zero new unreach frames.
      clock.advance(UNREACH_COOLDOWN_MS - 1);
      const beforeExtra = extractUnreachMessages(ws).length;
      for (let i = 0; i < MAX_PEERS; i++) {
        const sock = peerSocks.get(allPeers[i].key);
        sock.emit('error', makeErr('ECONNREFUSED'));
      }
      assert.equal(extractUnreachMessages(ws).length, beforeExtra,
        'no extra unreach frames allowed inside cooldown window');

      // Advance past cooldown: each peer can emit up to UNREACH_BURST again.
      clock.advance(1);
      for (let i = 0; i < MAX_PEERS; i++) {
        const sock = peerSocks.get(allPeers[i].key);
        for (let b = 0; b < 4; b++) sock.emit('error', makeErr('ECONNREFUSED'));
      }
      assert.equal(extractUnreachMessages(ws).length, beforeExtra + MAX_PEERS * UNREACH_BURST);

      // Save peer #0's pending send, then settle peers 1..63 so inFlightUdp drops below MAX_INFLIGHT_UDP (64)
      // and peers 64..99 can drain and connect normally.
      const baseCount = extractUnreachMessages(ws).length;
      const savedFirstPeerSend = pendingSends.find(r => r.ip === allPeers[0].ip && r.port === allPeers[0].port);
      assert.ok(savedFirstPeerSend, 'need saved pending send for peer #1');
      for (const rec of pendingSends) {
        if (rec !== savedFirstPeerSend && !rec.settled) {
          rec.settled = true;
          rec.cb(null);
        }
      }
      await flushMicrotasks(6);

      // Add peers 64..99 (36 new distinct peers), triggering eviction of peers 0..35 from peers & unreachState.
      for (let i = MAX_PEERS; i < 100; i++) {
        const p = allPeers[i];
        ws.emit('data', makeDatagramFrame(p.ip, p.port, Buffer.from('cap'), randMask(rng)));
        await flushMicrotasks(6);
      }

      // Each new peer 64..99 emits ECONNREFUSED 4 times -> capped at 2 each (72 frames).
      for (let i = MAX_PEERS; i < 100; i++) {
        const p = allPeers[i];
        const s = peerSocks.get(p.key);
        assert.ok(s, `peer ${p.key} socket must exist`);
        for (let b = 0; b < 4; b++) s.emit('error', makeErr('ECONNREFUSED'));
      }
      const after100 = extractUnreachMessages(ws).length;
      assert.equal(after100 - baseCount, 36 * UNREACH_BURST,
        'peers 64..99 must each emit at most UNREACH_BURST frames');

      // Peer #0 was evicted from unreachState by cap=64, so firing its stale send callback with
      // ECONNREFUSED emits immediately even within the same millisecond.
      savedFirstPeerSend.settled = true;
      savedFirstPeerSend.cb(makeErr('ECONNREFUSED'));
      assert.equal(extractUnreachMessages(ws).length, after100 + 1,
        'evicted peer #0 must be allowed to emit again after unreachState cap eviction');

      // Under socket write-buffer pressure, emitUnreach must drop cleanly and count droppedPackets.
      const dropsBefore = relay.stats().droppedPackets;
      ws.writableLength = MAX_WRITE_BUFFER + 1;
      peerSocks.get(allPeers[99].key).emit('error', makeErr('ECONNREFUSED'));
      ws.writableLength = 0;
      assert.equal(relay.stats().droppedPackets, dropsBefore + 1);

      // Settle remaining sends cleanly.
      for (const rec of pendingSends) {
        if (!rec.settled) { rec.settled = true; rec.cb(null); }
      }
      await flushMicrotasks(6);
      assertBoundedStats(relay.stats(), null, 4, 'unreach-cap');

      ws.emit('close');
      await flushMicrotasks(6);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed);
    } finally {
      restore();
    }
  }

  // Part B (fixed lib/udp-relay.js:436 + 507-510):
  // evictPeer() no longer clears unreachState, so repeated secondary connect() ECONNREFUSED
  // retries stay burst-capped at UNREACH_BURST within UNREACH_COOLDOWN_MS.
  {
    const created = [];
    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      sock.onConnect = (_port, _ip, cb) => {
        queueMicrotask(() => {
          if (!sock.closed) cb(makeErr('ECONNREFUSED'));
        });
      };
      return sock;
    });

    try {
      const server = makeFakeServer(44784);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44784 });
      await flushMicrotasks(12);

      // Occupy primary with peer 1 so peer 2 uses a secondary socket.
      const p1 = peerIpPort(1);
      const p2 = peerIpPort(2);
      ws.emit('data', makeDatagramFrame(p1.ip, p1.port, Buffer.from('primary')));
      await flushMicrotasks(6);

      // Send 6 sequential retries to p2 within the exact same millisecond.
      for (let i = 0; i < 6; i++) {
        ws.emit('data', makeDatagramFrame(p2.ip, p2.port, Buffer.from('retry')));
        await flushMicrotasks(8);
      }

      const p2Unreach = extractUnreachMessages(ws).filter(m => m.ip === p2.ip && m.port === p2.port);
      assert.equal(p2Unreach.length, UNREACH_BURST,
        'repeated secondary connect ECONNREFUSED retries must respect UNREACH_BURST');

      ws.emit('close');
      await flushMicrotasks(6);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed);
    } finally {
      restore();
      clock.restore();
    }
  }

  // Part D (fixed lib/udp-relay.js:798-802):
  // If socket closes synchronously during bindLockedUdp() (before registering session),
  // attachUdpRelay checks `if (closed)` and returns without leaking activeSessions / sessions.
  {
    const created = [];
    let ws = null;
    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      sock.onBind = () => {
        if (ws) ws.emit('close');
      };
      return sock;
    });
    try {
      const server = makeFakeServer(44790);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44790 });
      await flushMicrotasks(8);

      ws.emit('close');
      server.emit('close');
      await flushMicrotasks(8);
      assert.equal(relay.stats().activeSessions, 0,
        'sync close during bindLockedUdp must not leak activeSessions');
    } finally {
      restore();
    }
  }

  assert.equal(rejections.length, 0);
});

test('fuzz: idle primary eviction and reuse across multiple eviction cycles', async t => {
  const rejections = installRejectionTrap(t);
  const rng = mulberry32(0xc0ffee42);
  const created = [];
  const pendingConnects = [];
  const pendingSends = [];
  let primarySock = null;

  const restore = withMockCreateSocket(() => {
    const sock = new ControllableUdpSocket(created.length + 1);
    created.push(sock);
    if (created.length === 2) primarySock = sock;
    sock.onConnect = (port, ip, cb) => pendingConnects.push({ sock, isPrimary: sock === primarySock, ip, port, cb });
    sock.onSend = rec => pendingSends.push({ sock, isPrimary: sock === primarySock, rec });
    return sock;
  });

  try {
    const server = makeFakeServer(44785);
    const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
    const ws = makeFakeSocket();
    emitUpgrade(server, ws, { port: 44785 });
    await flushMicrotasks(12);
    assert.ok(primarySock);

    let submitted = 0;
    let prev = assertBoundedStats(relay.stats(), null, 4, 'evict-cycle-init');
    const drainAll = () => {
      let guard = 0;
      while ((pendingConnects.length > 0 || pendingSends.length > 0) && guard < 2000) {
        guard++;
        if (pendingConnects.length > 0) {
          const pc = pendingConnects.shift();
          pc.sock.connected = { ip: pc.ip, port: pc.port };
          pc.cb(null);
        }
        if (pendingSends.length > 0) {
          const ps = pendingSends.shift();
          if (!ps.rec.settled) { ps.rec.settled = true; ps.rec.cb(null); }
        }
      }
      assert.ok(guard < 2000, 'drainAll must terminate');
    };

    // Cycle 1: connect primary c1, keep its send in flight (udpInFlight === 1),
    // then evict c1 with 64 distinct peers (defers disconnect until last primary send completes).
    const c1Primary = peerIpPort(1);
    ws.emit('data', makeDatagramFrame(c1Primary.ip, c1Primary.port, Buffer.from('c1'), randMask(rng)));
    submitted++;
    assert.equal(primarySock.connectCalls.length, 1);
    const c1Conn = pendingConnects.shift();
    assert.equal(c1Conn.isPrimary, true);
    c1Conn.sock.connected = { ip: c1Conn.ip, port: c1Conn.port };
    c1Conn.cb(null);
    assert.ok(pendingSends.some(s => s.isPrimary && !s.rec.settled), 'c1 send must be in flight');

    for (let i = 2; i <= MAX_PEERS + 1; i++) {
      const p = peerIpPort(i);
      ws.emit('data', makeDatagramFrame(p.ip, p.port, Buffer.from('e1'), randMask(rng)));
      submitted++;
    }
    // Resolve secondary connects and secondary sends without resolving c1's in-flight primary send yet,
    // so p65 truly evicts c1 while udpInFlight === 1 (setting udpDisconnectPending = true).
    let guard1 = 0;
    while (guard1 < 400) {
      guard1++;
      let progressed = false;
      if (pendingConnects.length > 0) {
        const pc = pendingConnects.shift();
        pc.sock.connected = { ip: pc.ip, port: pc.port };
        pc.cb(null);
        progressed = true;
      }
      const secIdx = pendingSends.findIndex(s => !s.isPrimary && !s.rec.settled);
      if (secIdx !== -1) {
        const [ps] = pendingSends.splice(secIdx, 1);
        ps.rec.settled = true;
        ps.rec.cb(null);
        progressed = true;
      }
      if (!progressed) break;
    }
    assert.ok(guard1 < 400);
    assert.equal(primarySock.disconnectCount, 0, 'disconnect must defer while primary send is in flight');
    assert.ok(primarySock.connected, 'primary must stay connected while send is in flight');
    // Now finish c1's send + drain remaining -> deferred disconnect runs and primary is released.
    drainAll();
    assert.ok(primarySock.disconnectCount >= 1, 'deferred disconnect must run once udpInFlight hits 0');

    // Cycle 2: emit a fresh peer wave to evict whoever holds primary while forcing a reply.
    // First send a reply if primary is connected (sets udpPrimaryReplied = true permanently).
    if (primarySock.connected) {
      primarySock.emit('message', Buffer.from('pre-c2'), { address: primarySock.connected.ip, port: primarySock.connected.port });
      drainAll();
    } else {
      const c2 = peerIpPort(199);
      ws.emit('data', makeDatagramFrame(c2.ip, c2.port, Buffer.from('c2'), randMask(rng)));
      submitted++;
      drainAll();
      assert.ok(primarySock.connected, 'reused primary must connect before first reply');
      primarySock.emit('message', Buffer.from('pre-c2'), { address: primarySock.connected.ip, port: primarySock.connected.port });
      drainAll();
    }
    const base2 = 200;
    const c2EvictWave = [];
    for (let i = 0; i < MAX_PEERS; i++) {
      const p = peerIpPort(base2 + i);
      c2EvictWave.push(makeDatagramFrame(p.ip, p.port, Buffer.from('e2'), randMask(rng)));
      submitted++;
    }
    ws.emit('data', Buffer.concat(c2EvictWave));
    drainAll();

    // Cycles 3-7: after eviction resets udpPrimaryReplied = false, each new peer reclaiming primary
    // reconnects so ICMP ECONNREFUSED detection works for the new primary peer.
    let prevConnectCalls = primarySock.connectCalls.length;
    for (let cycle = 3; cycle <= 7; cycle++) {
      const base = cycle * 200;
      const evictCount = MAX_PEERS + randInt(rng, 1, 8);
      for (let i = 0; i < evictCount; i++) {
        const p = peerIpPort(base + i);
        ws.emit('data', makeDatagramFrame(p.ip, p.port, Buffer.from(`c${cycle}`), randMask(rng)));
        submitted++;
        if (randBool(rng, 0.35)) drainAll();
      }
      drainAll();
      assert.ok(primarySock.connectCalls.length >= prevConnectCalls,
        `cycle ${cycle}: primary connectCalls must not regress after eviction`);
      prevConnectCalls = primarySock.connectCalls.length;
      prev = assertBoundedStats(relay.stats(), prev, 4, `evict-cycle-${cycle}`);
    }
    assert.ok(prevConnectCalls > 3, 'reclaiming primary after eviction must re-run connect()');

    assert.ok(primarySock.sendCalls.some(sc => sc.connected), 'reused primary must use connected send()');
    assert.equal(prev.packetsIn + prev.droppedPackets, submitted, 'exact accounting across all eviction cycles');
    assert.ok(prev.packetsOut >= 1, 'reply must have been forwarded');

    ws.emit('close');
    await flushMicrotasks(6);
    assert.equal(relay.stats().activeSessions, 0);
    for (const s of created) assert.ok(s.closed);
    assert.equal(rejections.length, 0);
  } finally {
    restore();
  }
});

test('fuzz: FrameReader control vs data oversized frames (1002 vs 1009) and fragmented streams', () => {
  const rng = mulberry32(0xf4a3e109);

  // 1. Randomized control vs data oversized declared lengths (16-bit and 64-bit).
  const bigLengths64 = [
    BigInt(MAX_FRAME_BYTES + 1),
    BigInt(MAX_FRAME_BYTES + 100),
    65536n,
    0x1_0000_0000n,
    BigInt(Number.MAX_SAFE_INTEGER) + 1n,
    0x7fff_ffff_ffff_ffffn,
    0xffff_ffff_ffff_ffffn,
  ];
  for (let i = 0; i < 240; i++) {
    const reader = new FrameReader();
    const isControl = randBool(rng, 0.5);
    const opcode = isControl ? pick(rng, CONTROL_OPCODES) : pick(rng, [0, 1, 2]);
    const mode = randBool(rng, 0.5) ? 16 : 64;
    const declaredLen = mode === 16
      ? randInt(rng, MAX_FRAME_BYTES + 1, 65535)
      : pick(rng, bigLengths64);
    const fin = isControl ? randBool(rng, 0.7) : randBool(rng, 0.5);
    const raw = makeDeclaredHeaderFrame({
      opcode,
      fin,
      mode,
      declaredLen,
      extraBytes: randInt(rng, 0, 8),
      mask: randMask(rng),
    });

    // Feed either in one chunk or split byte-by-byte / random small slices.
    const split = randBool(rng, 0.6);
    let thrown = null;
    try {
      if (!split) {
        reader.push(raw);
      } else {
        for (let off = 0; off < raw.length;) {
          const step = randInt(rng, 1, 3);
          reader.push(raw.subarray(off, off + step));
          off += step;
        }
      }
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, `iter ${i}: opcode=${opcode} mode=${mode} len=${declaredLen} must throw`);
    assert.equal(thrown.closeCode, isControl ? 1002 : 1009,
      `iter ${i}: opcode=${opcode} expected ${isControl ? 1002 : 1009}, got ${thrown.closeCode}`);
  }

  // 2. Control opcodes with 126..MAX_FRAME_BYTES must still throw 1002.
  for (let i = 0; i < 60; i++) {
    const reader = new FrameReader();
    const opcode = pick(rng, CONTROL_OPCODES);
    const declaredLen = randInt(rng, 126, MAX_FRAME_BYTES);
    const mode = randBool(rng, 0.5) ? 16 : 64;
    const raw = makeDeclaredHeaderFrame({ opcode, mode, declaredLen, mask: randMask(rng) });
    assert.throws(() => reader.push(raw), err => err?.closeCode === 1002,
      `control opcode=${opcode} len=${declaredLen} must throw 1002`);
  }

  // 3. Reserved non-control opcodes (3..7): valid len and oversized len both throw 1002.
  for (const opcode of RESERVED_DATA_OPCODES) {
    {
      const reader = new FrameReader();
      const raw = makeClientFrame(Buffer.from('abc'), { opcode, mask: randMask(rng) });
      assert.throws(() => reader.push(raw), err => err?.closeCode === 1002);
    }
    {
      const reader = new FrameReader();
      const raw = makeDeclaredHeaderFrame({ opcode, mode: 16, declaredLen: MAX_FRAME_BYTES + 1, mask: randMask(rng) });
      assert.throws(() => reader.push(raw), err => err?.closeCode === 1002);
    }
  }

  // 4. Close frame validation (len=1, invalid codes, invalid UTF-8 reason).
  {
    const reader = new FrameReader();
    assert.throws(() => reader.push(makeClientFrame(Buffer.from([0x03]), { opcode: 8, mask: randMask(rng) })),
      err => err?.closeCode === 1002);
  }
  for (const code of INVALID_CLOSE_CODES) {
    const reader = new FrameReader();
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code, 0);
    assert.throws(() => reader.push(makeClientFrame(body, { opcode: 8, mask: randMask(rng) })),
      err => err?.closeCode === 1002, `invalid close code ${code}`);
  }
  {
    const reader = new FrameReader();
    const badUtf8 = Buffer.from([0x03, 0xe8, 0xff, 0xfe]);
    assert.throws(() => reader.push(makeClientFrame(badUtf8, { opcode: 8, mask: randMask(rng) })),
      err => err?.closeCode === 1007);
  }

  // 5. Randomized valid fragmented streams with interleaved control frames & arbitrary chunk splits.
  for (let i = 0; i < 80; i++) {
    const reader = new FrameReader();
    const totalLen = i === 0 ? MAX_FRAME_BYTES : i === 1 ? 0 : randInt(rng, 1, 9000);
    const fragCount = totalLen === 0 ? randInt(rng, 1, 5) : randInt(rng, 1, Math.min(20, MAX_FRAGMENTS));
    const full = patternBuffer(totalLen, i + 7);
    const wire = [];
    const expectedPings = [];
    let offset = 0;
    const baseOpcode = randBool(rng, 0.85) ? 2 : 1;

    for (let f = 0; f < fragCount; f++) {
      const remaining = totalLen - offset;
      const isLast = f === fragCount - 1;
      const take = isLast ? remaining : randInt(rng, 0, Math.min(remaining, Math.max(1, Math.ceil(totalLen / fragCount) * 2)));
      const slice = full.subarray(offset, offset + take);
      offset += take;
      wire.push(makeClientFrame(slice, {
        opcode: f === 0 ? baseOpcode : 0,
        fin: isLast,
        mask: randMask(rng),
      }));
      if (!isLast && randBool(rng, 0.35)) {
        const pingPayload = patternBuffer(randInt(rng, 0, 16), i * 13 + f);
        expectedPings.push(pingPayload);
        wire.push(makeClientFrame(pingPayload, { opcode: 9, fin: true, mask: randMask(rng) }));
      }
    }

    const stream = Buffer.concat(wire);
    const out = [];
    for (let pos = 0; pos < stream.length;) {
      const chunkLen = randBool(rng, 0.2) ? 1 : randInt(rng, 1, 37);
      out.push(...reader.push(stream.subarray(pos, pos + chunkLen)));
      pos += chunkLen;
    }

    const pings = out.filter(m => m.opcode === 9);
    const msgs = out.filter(m => m.opcode === baseOpcode);
    assert.equal(pings.length, expectedPings.length);
    for (let p = 0; p < pings.length; p++) {
      assert.deepEqual(pings[p].data, expectedPings[p]);
    }
    assert.equal(msgs.length, 1);
    assert.deepEqual(msgs[0].data, full);
  }

  // 6. Fragmented stream overflow (> MAX_FRAME_BYTES -> 1009) & > MAX_FRAGMENTS -> 1002.
  {
    const reader = new FrameReader();
    const f1 = makeClientFrame(patternBuffer(40000, 1), { opcode: 2, fin: false, mask: randMask(rng) });
    const f2 = makeClientFrame(patternBuffer(MAX_FRAME_BYTES - 40000 + 1, 2), { opcode: 0, fin: true, mask: randMask(rng) });
    assert.equal(reader.push(f1).length, 0);
    assert.throws(() => reader.push(f2), err => err?.closeCode === 1009);
  }
  {
    const reader = new FrameReader();
    for (let f = 0; f < MAX_FRAGMENTS; f++) {
      assert.equal(reader.push(makeClientFrame(Buffer.from([f & 0xff]), { opcode: f === 0 ? 2 : 0, fin: false, mask: randMask(rng) })).length, 0);
    }
    assert.throws(() => reader.push(makeClientFrame(Buffer.from([0x7f]), { opcode: 0, fin: true, mask: randMask(rng) })),
      err => err?.closeCode === 1002);
  }
  // Unexpected continuation & nested start-of-fragment.
  {
    const reader = new FrameReader();
    assert.throws(() => reader.push(makeClientFrame(Buffer.from('x'), { opcode: 0, fin: true, mask: randMask(rng) })),
      err => err?.closeCode === 1002);
  }
  {
    const reader = new FrameReader();
    assert.equal(reader.push(makeClientFrame(Buffer.from('a'), { opcode: 2, fin: false, mask: randMask(rng) })).length, 0);
    assert.throws(() => reader.push(makeClientFrame(Buffer.from('b'), { opcode: 2, fin: true, mask: randMask(rng) })),
      err => err?.closeCode === 1002);
  }
});

test('fuzz: bindLockedUdp() error-listener handoff and rapid close mid-bind', async t => {
  const rejections = installRejectionTrap(t);
  const rng = mulberry32(0xb1ad10c9);

  // Part A: verify exact error-listener handoff before and after bindPromise.then() settles.
  for (const mode of ['locked', 'fallback']) {
    const created = [];
    let targetSock = null;

    const restore = withMockCreateSocket(() => {
      const idx = created.length + 1;
      const sock = new ControllableUdpSocket(idx);
      created.push(sock);
      if (mode === 'locked' && idx === 2) {
        targetSock = sock;
        sock.onBind = (port, _addr, cb) => {
          queueMicrotask(() => {
            sock.bound = true;
            sock._port = port;
            if (cb) cb();
            sock.emit('listening');
            // Check right before .then() runs: tempErr is active (count === 1).
            assert.equal(sock.listenerCount('error'), 1, 'tempErr must guard resolved locked socket before .then()');
          });
        };
      } else if (mode === 'fallback' && idx === 2) {
        sock.onBind = () => {
          queueMicrotask(() => sock.emit('error', makeErr('EACCES')));
        };
      } else if (mode === 'fallback' && idx === 3) {
        targetSock = sock;
        sock.onBind = (_port, _addr, cb) => {
          queueMicrotask(() => {
            sock.bound = true;
            if (cb) cb();
            // Right before .then() runs: tempErr is active (count === 1).
            assert.equal(sock.listenerCount('error'), 1, 'tempErr must guard resolved fallback socket before .then()');
          });
        };
      }
      return sock;
    });

    try {
      const server = makeFakeServer(44786);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44786 });
      await flushMicrotasks(16);

      assert.ok(targetSock, `${mode}: expected resolved socket`);
      assert.equal(targetSock.listenerCount('error'), 1,
        `${mode}: after .then(), exactly one permanent error listener must remain`);

      // Non-ECONNREFUSED error must close session cleanly with zero leaks.
      targetSock.emit('error', makeErr('EIO'));
      await flushMicrotasks(6);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed, `${mode}: socket #${s.id} must be closed`);
    } finally {
      restore();
    }
  }

  // Part B: emitting an error in the microtask gap (resolved socket, tempErr active, before .then()).
  {
    const created = [];
    let resolvedSock = null;
    const restore = withMockCreateSocket(() => {
      const idx = created.length + 1;
      const sock = new ControllableUdpSocket(idx);
      created.push(sock);
      if (idx === 2) {
        resolvedSock = sock;
        sock.onBind = (port, _addr, cb) => {
          queueMicrotask(() => {
            sock.bound = true;
            sock._port = port;
            if (cb) cb();
            sock.emit('listening');
            // Inject synchronous error before bindPromise.then() runs.
            sock.emit('error', makeErr('EIO'));
          });
        };
      }
      return sock;
    });
    try {
      const server = makeFakeServer(44787);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      const ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44787 });
      await flushMicrotasks(16);
      assert.ok(resolvedSock);
      assert.ok(resolvedSock.closed);
      assert.equal(relay.stats().activeSessions, 0);
      for (const s of created) assert.ok(s.closed);
    } finally {
      restore();
    }
  }

  // Part C: 150 randomized bindLockedUdp() failure & rapid close mid-bind permutations.
  for (let i = 0; i < 150; i++) {
    const created = [];
    const deferred = [];
    const closeAtStage = pick(rng, ['none', 'probe-bind', 'probe-close', 'sock-bind', 'fallback-bind']);
    const failCreateAt = randBool(rng, 0.2) ? randInt(rng, 1, 3) : -1;
    const probeFault = pick(rng, ['none', 'sync-bind', 'async-err', 'addr-throw', 'close-throw']);
    const sockEaddrInUseCount = randBool(rng, 0.4) ? randInt(rng, 1, 6) : 0;
    const sockOtherErr = randBool(rng, 0.25);
    const fallbackFault = pick(rng, ['none', 'sync-bind', 'async-err']);
    let sockAttempts = 0;
    let ws = null;
    let closedMidBind = false;
    const triggerClose = () => {
      if (!closedMidBind && ws) {
        closedMidBind = true;
        ws.emit('close');
      }
    };

    const restore = withMockCreateSocket(() => {
      const idx = created.length + 1;
      if (idx === failCreateAt) throw makeErr('ENFILE', 'createSocket failed');
      const sock = new ControllableUdpSocket(idx);
      created.push(sock);
      const isProbe = idx === 1 || (sockEaddrInUseCount > 0 && idx % 2 === 1 && sockAttempts < 5);

      if (isProbe && idx === 1) {
        sock.onBind = (_port, _addr, cb) => {
          if (probeFault === 'sync-bind') throw makeErr('EPERM');
          deferred.push(() => {
            if (closeAtStage === 'probe-bind') triggerClose();
            if (probeFault === 'async-err') return sock.emit('error', makeErr('EPERM'));
            if (probeFault === 'addr-throw') sock.address = () => { throw makeErr('EBADF'); };
            if (cb) cb();
          });
        };
        sock.onClose = cb => {
          if (probeFault === 'close-throw') throw makeErr('EBADF');
          if (closeAtStage === 'probe-close') queueMicrotask(triggerClose);
          if (cb) deferred.push(cb);
        };
      } else {
        sock.onBind = (port, _addr, cb) => {
          const isFallback = port === 0;
          if (isFallback) {
            if (fallbackFault === 'sync-bind') throw makeErr('EPERM');
            deferred.push(() => {
              if (closeAtStage === 'fallback-bind') triggerClose();
              if (fallbackFault === 'async-err') return sock.emit('error', makeErr('EPERM'));
              sock.bound = true;
              if (cb) cb();
            });
            return;
          }
          sockAttempts++;
          deferred.push(() => {
            if (closeAtStage === 'sock-bind') triggerClose();
            if (sockAttempts <= sockEaddrInUseCount) {
              return sock.emit('error', makeErr('EADDRINUSE'));
            }
            if (sockOtherErr) {
              return sock.emit('error', makeErr('EACCES'));
            }
            sock.bound = true;
            sock._port = port;
            if (cb) cb();
            sock.emit('listening');
          });
        };
      }
      return sock;
    });

    try {
      const server = makeFakeServer(44788);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44788 });

      // Drain all deferred bind/close callbacks in randomized order.
      let guard = 0;
      while (deferred.length > 0 && guard < 100) {
        guard++;
        const fn = deferred.shift();
        try { fn(); } catch {}
        await flushMicrotasks(2);
      }
      assert.ok(guard < 100, `iter ${i}: bindLockedUdp must terminate without looping`);

      // Force close if session stayed alive.
      ws.emit('close');
      await flushMicrotasks(8);

      const st = assertBoundedStats(relay.stats(), null, 4, `bind-fuzz-${i}`);
      assert.equal(st.activeSessions, 0, `iter ${i}: activeSessions must be 0 after close`);
      for (const s of created) {
        assert.ok(s.closed || s.bindCalls.length === 0,
          `iter ${i}: socket #${s.id} leaked (closed=${s.closed}, binds=${s.bindCalls.length})`);
      }
    } finally {
      restore();
    }
  }

  // Part D (fixed lib/udp-relay.js:798-802):
  // If socket closes synchronously during bindLockedUdp() (before registering session),
  // attachUdpRelay checks `if (closed)` and returns without leaking activeSessions / sessions.
  {
    const created = [];
    let ws = null;
    const restore = withMockCreateSocket(() => {
      const sock = new ControllableUdpSocket(created.length + 1);
      created.push(sock);
      sock.onBind = () => {
        if (ws) ws.emit('close');
      };
      return sock;
    });
    try {
      const server = makeFakeServer(44790);
      const relay = attachUdpRelay(server, { maxSessions: 4, idleTimeoutMs: 0 });
      ws = makeFakeSocket();
      emitUpgrade(server, ws, { port: 44790 });
      await flushMicrotasks(8);

      ws.emit('close');
      server.emit('close');
      await flushMicrotasks(8);
      assert.equal(relay.stats().activeSessions, 0,
        'sync close during bindLockedUdp must not leak activeSessions');
    } finally {
      restore();
    }
  }

  assert.equal(rejections.length, 0);
});

test('fuzz: multi-session chaos with upgrades, errors, pings, and server close preserves bounded stats', async t => {
  const rejections = installRejectionTrap(t);
  const rng = mulberry32(0xdead0007);
  const created = [];

  const restore = withMockCreateSocket(() => {
    const sock = new ControllableUdpSocket(created.length + 1);
    created.push(sock);
    sock.onConnect = (port, ip, cb) => {
      queueMicrotask(() => {
        if (sock.closed) return;
        if (randBool(rng, 0.2)) return cb(makeErr('ECONNREFUSED'));
        sock.connected = { ip, port };
        cb(null);
      });
    };
    sock.onSend = rec => {
      queueMicrotask(() => {
        if (rec.settled) return;
        rec.settled = true;
        rec.cb(randBool(rng, 0.15) ? makeErr('ECONNREFUSED') : null);
      });
    };
    return sock;
  });

  try {
    const maxSessions = 6;
    const server = makeFakeServer(44789);
    const relay = attachUdpRelay(server, { maxSessions, idleTimeoutMs: 0 });
    const sockets = [];
    let prev = assertBoundedStats(relay.stats(), null, maxSessions, 'chaos-init');
    let expectedRejectedOrigins = 0;

    for (let step = 0; step < 120; step++) {
      const act = randInt(rng, 0, 99);
      if (act < 30) {
        const ws = makeFakeSocket();
        sockets.push(ws);
        emitUpgrade(server, ws, { port: 44789 });
      } else if (act < 40) {
        const ws = makeFakeSocket();
        emitUpgrade(server, ws, { port: 44789, origin: 'http://evil.invalid' });
        expectedRejectedOrigins++;
      } else if (act < 48) {
        const ws = makeFakeSocket();
        emitUpgrade(server, ws, { port: 44789, url: '/other' });
      } else if (act < 54) {
        const ws = makeFakeSocket();
        emitUpgrade(server, ws, { port: 44789, version: '12' });
      } else if (act < 78 && sockets.length > 0) {
        const ws = pick(rng, sockets);
        if (!ws.destroyed && ws.writable) {
          const p = peerIpPort(randInt(rng, 1, 12));
          ws.emit('data', makeDatagramFrame(p.ip, p.port, patternBuffer(randInt(rng, 0, 64), step), randMask(rng)));
        }
      } else if (act < 86 && sockets.length > 0) {
        const ws = pick(rng, sockets);
        if (!ws.destroyed && ws.writable) {
          ws.emit('data', makeClientFrame(Buffer.from('p'), { opcode: 9, mask: randMask(rng) }));
        }
      } else if (act < 93 && sockets.length > 0) {
        const ws = pick(rng, sockets);
        if (!ws.destroyed && ws.writable) {
          const bad = randBool(rng, 0.5)
            ? makeDeclaredHeaderFrame({ opcode: 2, mode: 16, declaredLen: MAX_FRAME_BYTES + 5, mask: randMask(rng) })
            : makeDeclaredHeaderFrame({ opcode: 9, mode: 16, declaredLen: MAX_FRAME_BYTES + 5, mask: randMask(rng) });
          ws.emit('data', bad);
        }
      } else if (sockets.length > 0) {
        const ws = pick(rng, sockets);
        ws.emit('close');
      }

      if (step % 4 === 0) await flushMicrotasks(4);
      prev = assertBoundedStats(relay.stats(), prev, maxSessions, `chaos-step-${step}`);
      assert.equal(prev.rejectedOrigins, expectedRejectedOrigins);
    }

    server.emit('close');
    await flushMicrotasks(12);
    const finalStats = assertBoundedStats(relay.stats(), prev, maxSessions, 'chaos-final');
    assert.equal(finalStats.activeSessions, 0, 'server close must close every active session');
    for (const s of created) assert.ok(s.closed, `socket #${s.id} leaked after server close`);
    assert.equal(rejections.length, 0);
  } finally {
    restore();
  }
});
