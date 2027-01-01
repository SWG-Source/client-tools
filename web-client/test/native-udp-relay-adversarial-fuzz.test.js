import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeApp } from '../lib/native-app.js';
import { attachUdpRelay, encodeFrame, FrameReader } from '../lib/udp-relay.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_DATAGRAM = 65507;
const MAX_FRAME_BYTES = MAX_DATAGRAM + 6;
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
const RESERVED_OPCODES = [3, 4, 5, 6, 7, 11, 12, 13, 14, 15];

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
  for (let i = 0; i < len; i++) buf[i] = (seed + i * 41 + (i >> 3) * 19) & 0xff;
  return buf;
}

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((octet, i) => { head[i] = Number(octet); });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, {
  opcode = 2,
  fin = true,
  rsv = 0,
  masked = true,
  mask = Buffer.from([0x24, 0x68, 0xac, 0xf0]),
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
  const maskedData = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) maskedData[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, maskedData]);
}

function makeRawHeader({ opcode = 2, fin = true, rsv = 0, masked = true, code = 127, ext = Buffer.alloc(0) } = {}) {
  return Buffer.concat([
    Buffer.from([(fin ? 0x80 : 0) | (rsv & 0x70) | (opcode & 0x0f), (masked ? 0x80 : 0) | (code & 0x7f)]),
    ext,
  ]);
}

function encodeCloseCode(code) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(code, 0);
  return b;
}

class UnmaskedFrameDecoder {
  #buf = Buffer.alloc(0);
  push(chunk) {
    this.#buf = Buffer.concat([this.#buf, chunk]);
    const out = [];
    for (;;) {
      const b = this.#buf;
      if (b.length < 2) break;
      const opcode = b[0] & 0x0f;
      assert.equal(b[1] & 0x80, 0, 'server frames must be unmasked');
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) break;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) break;
        const big = b.readBigUInt64BE(2);
        assert.ok(big <= BigInt(Number.MAX_SAFE_INTEGER), 'server frame length overflow');
        len = Number(big);
        off = 10;
      }
      if (b.length < off + len) break;
      out.push({ opcode, data: Buffer.from(b.subarray(off, off + len)) });
      this.#buf = b.subarray(off + len);
    }
    return out;
  }
}

function waitFor(fn, { timeoutMs = 4000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        if (await fn()) return resolve();
      } catch (err) {
        return reject(err);
      }
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function countActiveUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPSocketWrap' || name === 'UDPWrap').length;
}

function countOpenFds() {
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

function assertExactStatsSchema(stats, label = 'stats') {
  assert.equal(typeof stats, 'object', `${label} must be an object`);
  assert.notEqual(stats, null, `${label} must not be null`);
  assert.deepEqual(Object.getOwnPropertyNames(stats).sort(), STAT_KEYS, `${label} keys mismatch`);
  for (const key of STAT_KEYS) {
    assert.equal(Number.isSafeInteger(stats[key]), true, `${label}.${key} must be a safe integer: ${String(stats[key])}`);
    assert.equal(stats[key] >= 0, true, `${label}.${key} must be >= 0: ${stats[key]}`);
    assert.equal(Object.is(stats[key], -0), false, `${label}.${key} must not be -0`);
  }
}

function assertMonotonicStats(prev, next, label = 'stats') {
  assertExactStatsSchema(next, label);
  for (const key of CUMULATIVE_KEYS) {
    assert.ok(next[key] >= prev[key], `${label}: ${key} regressed ${prev[key]} -> ${next[key]}`);
  }
  if (next.packetsIn === prev.packetsIn) {
    assert.equal(next.bytesIn, prev.bytesIn, `${label}: bytesIn changed without packetsIn`);
  }
  if (next.packetsOut === prev.packetsOut) {
    assert.equal(next.bytesOut, prev.bytesOut, `${label}: bytesOut changed without packetsOut`);
  }
}

function assertNoHostPathFragments(body, marker) {
  for (const fragment of [marker, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(body.includes(fragment), false, `unexpected path fragment in response: ${fragment}`);
  }
}

async function startRelayServer(t, opts) {
  const server = createServer();
  const relay = attachUdpRelay(server, opts);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  return { server, relay, port: server.address().port };
}

async function startEchoSocket(t, transform = msg => msg) {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  echo.on('message', (msg, rinfo) => {
    echo.send(transform(msg), rinfo.port, rinfo.address);
  });
  t.after(async () => {
    await new Promise(resolve => {
      try { echo.close(resolve); } catch { resolve(); }
    });
  });
  return { echo, port: echo.address().port };
}

function rawUpgrade(port, {
  path = '/udp',
  host = `127.0.0.1:${port}`,
  origin = `http://127.0.0.1:${port}`,
  includeOrigin = true,
  upgrade = 'websocket',
  key = randomBytes(16).toString('base64'),
  includeKey = true,
  version = '13',
  extraHeaders = [],
} = {}) {
  const lines = [
    `GET ${path} HTTP/1.1`,
    ...(host !== null ? [`Host: ${host}`] : []),
    ...(includeOrigin ? [`Origin: ${origin}`] : []),
    ...(upgrade !== null ? [`Upgrade: ${upgrade}`] : []),
    'Connection: Upgrade',
    ...(includeKey ? [`Sec-WebSocket-Key: ${key}`] : []),
    ...(version !== null ? [`Sec-WebSocket-Version: ${version}`] : []),
    ...extraHeaders,
  ];
  const reqText = lines.join('\r\n') + '\r\n\r\n';
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let done = false;
    const timer = setTimeout(() => {
      socket.destroy();
      if (!done) { done = true; reject(new Error('Timed out waiting for upgrade response')); }
    }, 3000);
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    socket.on('error', err => {
      clearTimeout(timer);
      if (!done) { done = true; reject(err); }
    });
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const head = buf.subarray(0, idx).toString('latin1');
      const rest = buf.subarray(idx + 4);
      const statusLine = head.split('\r\n', 1)[0];
      const status = Number(statusLine.split(' ')[1]);
      finish({ status, statusLine, head, rest, socket, key });
    });
    socket.once('close', () => {
      const head = buf.toString('latin1');
      const statusLine = head.split('\r\n', 1)[0] ?? '';
      finish({ status: Number(statusLine.split(' ')[1]) || null, statusLine, head, rest: Buffer.alloc(0), socket, key });
    });
    socket.on('connect', () => socket.write(reqText));
  });
}

async function openRawWs(port, opts = {}) {
  const res = await rawUpgrade(port, opts);
  assert.equal(res.status, 101, `expected 101 upgrade, got ${res.statusLine}`);
  const expectedAccept = createHash('sha1').update(res.key + WS_GUID).digest('base64');
  const acceptMatch = res.head.match(/Sec-WebSocket-Accept:\s*(\S+)/i);
  assert.equal(acceptMatch?.[1], expectedAccept, 'Sec-WebSocket-Accept mismatch');

  const socket = res.socket;
  socket.setNoDelay(true);
  const decoder = new UnmaskedFrameDecoder();
  const queue = [];
  const waiters = [];
  let closed = false;

  const pushFrame = frame => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(frame);
    else queue.push(frame);
  };

  if (res.rest.length > 0) {
    for (const frame of decoder.push(res.rest)) pushFrame(frame);
  }
  socket.on('data', chunk => {
    for (const frame of decoder.push(chunk)) pushFrame(frame);
  });
  socket.once('close', () => {
    closed = true;
    while (waiters.length) waiters.shift().reject(new Error('socket closed'));
  });
  socket.on('error', () => {
    // Allow abrupt RST teardown assertions to settle cleanly.
  });

  const nextFrame = (timeoutMs = 3000) => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.reject(new Error('socket closed'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WebSocket frame'));
      }, timeoutMs);
      const entry = {
        resolve: frame => { clearTimeout(timer); resolve(frame); },
        reject: err => { clearTimeout(timer); reject(err); },
      };
      waiters.push(entry);
    });
  };

  const waitClose = (timeoutMs = 3000) => {
    if (closed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for socket close')), timeoutMs);
      socket.once('close', () => { clearTimeout(timer); resolve(); });
    });
  };

  return { socket, nextFrame, waitClose, isClosed: () => closed, queuedCount: () => queue.length };
}

function makeNativeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-f5-258-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(game, 'client.cfg'), '.include "login.cfg"\n');
  return { root, app, game };
}

function runSubprocessProbe(script, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('..', import.meta.url),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('subprocess probe timed out'));
    }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

test('Mulberry32 adversarial FrameReader fuzz: malformed, truncated, oversized, unmasked, fragmented, and control streams', () => {
  const rng = mulberry32(0xf5258a11);

  // 1. 240 randomized valid multi-fragment streams with interleaved control frames and arbitrary chunk cuts.
  for (let iter = 0; iter < 240; iter++) {
    const reader = new FrameReader();
    const expected = [];
    const wireParts = [];
    const messageCount = randInt(rng, 1, 5);

    for (let m = 0; m < messageCount; m++) {
      const totalLen = rng() < 0.2 ? 0 : rng() < 0.7 ? randInt(rng, 1, 400) : randInt(rng, 401, 3000);
      const full = patternBuffer(totalLen, iter * 97 + m * 17);
      const fragCount = rng() < 0.45 ? 1 : randInt(rng, 2, 5);
      let cursor = 0;

      for (let f = 0; f < fragCount; f++) {
        const remaining = totalLen - cursor;
        const take = f === fragCount - 1 ? remaining : randInt(rng, 0, remaining);
        const slice = full.subarray(cursor, cursor + take);
        cursor += take;
        const forceLen = take < 126 && rng() < 0.25 ? (rng() < 0.5 ? 16 : 64) : null;
        wireParts.push(makeClientFrame(slice, {
          opcode: f === 0 ? 2 : 0,
          fin: f === fragCount - 1,
          mask: randMask(rng),
          forceLen,
        }));

        if (rng() < 0.35 && f < fragCount - 1) {
          const ctrlOp = rng() < 0.5 ? 9 : rng() < 0.85 ? 10 : 8;
          const ctrlLen = ctrlOp === 8 ? (rng() < 0.5 ? 0 : 2) : randInt(rng, 0, 125);
          const ctrlPayload = ctrlOp === 8 && ctrlLen === 2 ? encodeCloseCode(1000) : patternBuffer(ctrlLen, iter + f);
          expected.push({ opcode: ctrlOp, data: ctrlPayload });
          wireParts.push(makeClientFrame(ctrlPayload, { opcode: ctrlOp, fin: true, mask: randMask(rng) }));
        }
      }
      expected.push({ opcode: 2, data: full });
    }

    const wire = Buffer.concat(wireParts);
    const actual = [];
    let pos = 0;
    while (pos < wire.length) {
      const step = randInt(rng, 1, 41);
      actual.push(...reader.push(wire.subarray(pos, pos + step)));
      pos += step;
    }

    assert.equal(actual.length, expected.length, `iter ${iter} frame count mismatch`);
    for (let i = 0; i < expected.length; i++) {
      assert.equal(actual[i].opcode, expected[i].opcode, `iter ${iter} frame ${i} opcode`);
      assert.deepEqual(actual[i].data, expected[i].data, `iter ${iter} frame ${i} payload`);
    }
  }

  // 2. 120 randomized invalid/adversarial mutations verifying bounded error classes.
  const oversizeLengths = [
    BigInt(MAX_FRAME_BYTES + 1),
    BigInt(MAX_FRAME_BYTES + 1024),
    0x100000000n,
    0x7fffffffffffffffn,
    0x8000000000000000n,
    0xffffffffffffffffn,
  ];
  for (let i = 0; i < 120; i++) {
    const kind = i % 4;
    const reader = new FrameReader();
    if (kind === 0) {
      // Unmasked frame across opcodes 0..15 and 7/16/64-bit encodings.
      const opcode = randInt(rng, 0, 15);
      const len = opcode >= 8 ? randInt(rng, 0, 125) : randInt(rng, 0, 200);
      const forceLen = len < 126 ? [7, 16, 64][randInt(rng, 0, 2)] : [16, 64][randInt(rng, 0, 1)];
      const raw = makeClientFrame(patternBuffer(len, i), { opcode, masked: false, forceLen });
      assert.throws(() => reader.push(raw), /unmasked/, `mutation unmasked #${i} op=${opcode}`);
    } else if (kind === 1) {
      // Oversized 64-bit header (including reserved MSB set) split at random boundary before byte 10.
      const ext = Buffer.alloc(8);
      ext.writeBigUInt64BE(oversizeLengths[i % oversizeLengths.length], 0);
      const opcode = randInt(rng, 0, 15);
      const rsv = (i & 7) << 4;
      const hdr = makeRawHeader({ opcode, fin: rng() < 0.5, rsv, masked: true, code: 127, ext });
      const cut = randInt(rng, 1, 9);
      const expectProtocol = rsv !== 0 || (opcode >= 3 && opcode <= 7) || opcode >= 8;
      if (cut >= 2 && expectProtocol) {
        assert.throws(
          () => reader.push(hdr.subarray(0, cut)),
          err => err?.closeCode === 1002,
          `mutation oversize #${i}`,
        );
      } else {
        assert.deepEqual(reader.push(hdr.subarray(0, cut)), []);
        assert.throws(
          () => reader.push(hdr.subarray(cut)),
          err => (expectProtocol ? err?.closeCode === 1002 : /frame/.test(err?.message) && err?.closeCode === 1009),
          `mutation oversize #${i}`,
        );
      }
    } else if (kind === 2) {
      // Cumulative multi-fragment overflow (> MAX_FRAME_BYTES) split across 3..5 chunks.
      const parts = randInt(rng, 3, 5);
      let remaining = MAX_FRAME_BYTES + randInt(rng, 1, 500);
      const frames = [];
      for (let p = 0; p < parts; p++) {
        const size = p === parts - 1 ? remaining : Math.min(remaining, randInt(rng, 8000, 22000));
        remaining -= size;
        frames.push(makeClientFrame(Buffer.alloc(size), {
          opcode: p === 0 ? 2 : 0,
          fin: p === parts - 1,
          mask: randMask(rng),
        }));
      }
      assert.throws(() => {
        for (const frame of frames) reader.push(frame);
      }, /frame/, `mutation frag-overflow #${i}`);
    } else {
      // Truncated valid masked frame cut at every non-complete offset never throws and never emits early.
      const len = randInt(rng, 1, 180);
      const full = makeClientFrame(patternBuffer(len, i), { mask: randMask(rng) });
      const cut = randInt(rng, 1, full.length - 1);
      assert.deepEqual(reader.push(full.subarray(0, cut)), [], `mutation truncated #${i}`);
      const done = reader.push(full.subarray(cut));
      assert.equal(done.length, 1);
      assert.equal(done[0].data.length, len);
    }
  }

  // 3. encodeFrame stays well-formed at boundary lengths and control opcodes.
  assert.deepEqual([...encodeFrame(Buffer.alloc(0), 2)], [0x82, 0x00]);
  assert.equal(encodeFrame(Buffer.alloc(125), 9)[0], 0x89);
  assert.equal(encodeFrame(Buffer.alloc(125), 9)[1], 125);
  assert.equal(encodeFrame(Buffer.alloc(126), 10)[1], 126);
  assert.equal(encodeFrame(Buffer.alloc(65536), 2)[1], 127);
  assert.equal(encodeFrame(Buffer.alloc(65536), 2).readBigUInt64BE(2), 65536n);
});

test('upgrade refusals cover non-loopback remoteAddress, foreign origins, host mismatches, wrong paths, and custom options', async t => {
  const { server, relay, port } = await startRelayServer(t);
  const validHost = `127.0.0.1:${port}`;
  const validOrigin = `http://127.0.0.1:${port}`;
  let expectedRejected = 0;

  // Non-loopback remoteAddress values checked directly against upgrade handler.
  const nonLoopbackAddrs = [
    '::1',
    '::ffff:127.0.0.1',
    '127.0.0.2',
    '10.0.0.5',
    '172.16.0.9',
    '192.168.1.10',
    '8.8.8.8',
    '',
    undefined,
  ];
  for (const remoteAddress of nonLoopbackAddrs) {
    let written = '';
    const fakeReq = {
      url: '/udp',
      socket: { remoteAddress },
      headers: {
        host: validHost,
        origin: validOrigin,
        upgrade: 'websocket',
        'sec-websocket-key': randomBytes(16).toString('base64'),
      },
    };
    const fakeSocket = {
      end(chunk) { written += String(chunk); },
      on() {},
      destroy() {},
    };
    server.emit('upgrade', fakeReq, fakeSocket);
    assert.ok(written.startsWith('HTTP/1.1 403 '), `remoteAddress ${String(remoteAddress)}: got ${JSON.stringify(written)}`);
    expectedRejected++;
  }

  // Foreign origins and Host mismatches over live loopback TCP.
  const forbiddenCases = [
    { name: '127.0.0.2 origin', origin: `http://127.0.0.2:${port}` },
    { name: 'prefix-spoof origin', origin: `http://127.0.0.1.evil.invalid:${port}` },
    { name: 'https origin', origin: `https://127.0.0.1:${port}` },
    { name: 'foreign origin', origin: 'http://attacker.invalid' },
    { name: 'null origin', origin: 'null' },
    { name: 'missing origin', includeOrigin: false },
    { name: '127.0.0.2 host', host: `127.0.0.2:${port}` },
    { name: 'foreign host', host: `attacker.invalid:${port}` },
    { name: 'missing host', host: null },
  ];
  for (const tc of forbiddenCases) {
    const res = await rawUpgrade(port, tc);
    try {
      assert.equal(res.status, 403, `${tc.name}: expected 403, got ${res.statusLine}`);
    } finally {
      res.socket.destroy();
    }
    expectedRejected++;
  }

  // Wrong paths return 404 without incrementing rejectedOrigins.
  for (const badPath of ['/udp/extra', '/api/udp', '/udp/ws', '/nope', '/%75dp']) {
    const res = await rawUpgrade(port, { path: badPath });
    try {
      assert.equal(res.status, 404, `path ${badPath}: expected 404, got ${res.statusLine}`);
    } finally {
      res.socket.destroy();
    }
  }

  // Missing Upgrade header checked directly against the upgrade handler (HTTP parser routes
  // headerless Upgrade requests to 'request' instead of 'upgrade').
  {
    let written = '';
    server.emit('upgrade', {
      url: '/udp',
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: validHost,
        origin: validOrigin,
        'sec-websocket-key': randomBytes(16).toString('base64'),
      },
    }, {
      end(chunk) { written += String(chunk); },
      on() {},
      destroy() {},
    });
    assert.ok(written.startsWith('HTTP/1.1 400 '), `missing upgrade header: got ${JSON.stringify(written)}`);
  }

  // Wrong Upgrade token, missing key, and empty key over live loopback TCP.
  for (const tc of [
    { name: 'wrong upgrade token', upgrade: 'tls' },
    { name: 'missing ws key', includeKey: false },
    { name: 'empty ws key', key: '' },
  ]) {
    const res = await rawUpgrade(port, tc);
    try {
      assert.equal(res.status, 400, `${tc.name}: expected 400, got ${res.statusLine}`);
    } finally {
      res.socket.destroy();
    }
  }

  assert.equal(relay.stats().rejectedOrigins, expectedRejected);
  assert.equal(relay.stats().activeSessions, 0);

  // Custom { path, allow } relay honors configured path and allow predicate.
  const allowedTargets = new Set();
  const custom = await startRelayServer(t, {
    path: '/relay-custom',
    allow: ip => ip === '127.0.0.1' && allowedTargets.has(ip),
  });
  const defaultPathRes = await rawUpgrade(custom.port, { path: '/udp' });
  assert.equal(defaultPathRes.status, 404);
  defaultPathRes.socket.destroy();

  const echo = await startEchoSocket(t);
  const ws = await openRawWs(custom.port, { path: '/relay-custom' });
  await waitFor(() => custom.relay.stats().activeSessions === 1);
  ws.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echo.port), Buffer.from('blocked')])));
  await waitFor(() => custom.relay.stats().droppedPackets === 1);
  assert.equal(custom.relay.stats().packetsIn, 0);

  allowedTargets.add('127.0.0.1');
  const sentinel = Buffer.from('allowed-now');
  ws.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echo.port), sentinel])));
  const reply = await ws.nextFrame();
  assert.deepEqual(reply.data.subarray(6), sentinel);
  ws.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
  await ws.waitClose();
  await waitFor(() => custom.relay.stats().activeSessions === 0);
  assert.deepEqual(custom.relay.stats(), {
    activeSessions: 0,
    packetsIn: 1,
    packetsOut: 1,
    bytesIn: sentinel.length,
    bytesOut: sentinel.length,
    droppedPackets: 1,
    rejectedOrigins: 0,
  });
});

test('live relay rejects reserved opcodes, RSV bits, invalid close codes, unmasked frames, and oversized headers without leaking sessions', async t => {
  const echo = await startEchoSocket(t);
  const { relay, port } = await startRelayServer(t);
  const baselineUdp = countActiveUdpHandles();

  // 1. Reserved opcodes (3..7, 11..15) and non-zero RSV bits close with 1002 without leaking UDP packets.
  const head = addrHeader('127.0.0.1', echo.port);
  for (const op of RESERVED_OPCODES) {
    const c = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    c.socket.write(makeClientFrame(Buffer.concat([head, Buffer.from(`op-${op}`)]), { opcode: op, fin: true }));
    const closeFrame = await c.nextFrame();
    assert.equal(closeFrame.opcode, 8, `reserved opcode ${op}: expected Close frame`);
    assert.equal(closeFrame.data.readUInt16BE(0), 1002, `reserved opcode ${op}: expected 1002`);
    await c.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }
  for (const rsv of [0x10, 0x20, 0x40, 0x70]) {
    const c = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    c.socket.write(makeClientFrame(Buffer.from('ignored-rsv'), { opcode: 1, rsv, fin: true }));
    const closeFrame = await c.nextFrame();
    assert.equal(closeFrame.opcode, 8, `rsv 0x${rsv.toString(16)}: expected Close frame`);
    assert.equal(closeFrame.data.readUInt16BE(0), 1002, `rsv 0x${rsv.toString(16)}: expected 1002`);
    await c.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }
  assert.equal(relay.stats().packetsIn, 0);
  assert.equal(relay.stats().droppedPackets, 0);

  // Fresh binary session confirms relay remains healthy after reserved/RSV rejections.
  const ws = await openRawWs(port);
  await waitFor(() => relay.stats().activeSessions === 1);
  const okPayload = Buffer.from('post-junk-ok');
  ws.socket.write(makeClientFrame(Buffer.concat([head, okPayload]), { opcode: 2 }));

  const reply = await ws.nextFrame();
  assert.equal(reply.opcode, 2);
  assert.deepEqual(reply.data.subarray(6), okPayload);
  assert.equal(relay.stats().packetsIn, 1);
  assert.equal(relay.stats().droppedPackets, 0);

  ws.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
  await ws.waitClose();
  await waitFor(() => relay.stats().activeSessions === 0);

  // 2. Invalid close codes and 1-byte close payload always terminate cleanly without leaking sessions.
  const badClosePayloads = [
    Buffer.from([0x03]),
    ...INVALID_CLOSE_CODES.map(encodeCloseCode),
    Buffer.concat([encodeCloseCode(1000), Buffer.from('reason')]),
  ];
  for (const payload of badClosePayloads) {
    const c = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    c.socket.write(makeClientFrame(payload, { opcode: 8, fin: true }));
    await c.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }

  // 3. Unmasked frames across control/data opcodes and extended lengths terminate cleanly.
  const unmaskedSamples = [
    makeClientFrame(Buffer.from('a'), { opcode: 2, masked: false, forceLen: 7 }),
    makeClientFrame(patternBuffer(126, 2), { opcode: 2, masked: false, forceLen: 16 }),
    makeClientFrame(Buffer.from('u64'), { opcode: 2, masked: false, forceLen: 64 }),
    makeClientFrame(Buffer.from('uping'), { opcode: 9, masked: false }),
    makeClientFrame(encodeCloseCode(1000), { opcode: 8, masked: false }),
  ];
  for (const sample of unmaskedSamples) {
    const c = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    c.socket.write(sample);
    await c.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }

  // 4. Oversized 64-bit headers (including MSB-set) and 4-fragment overflow terminate cleanly.
  for (const bigLen of [BigInt(MAX_FRAME_BYTES + 1), 0x8000000000000000n, 0xffffffffffffffffn]) {
    const c = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    const ext = Buffer.alloc(8);
    ext.writeBigUInt64BE(bigLen, 0);
    c.socket.write(makeRawHeader({ opcode: 2, masked: true, code: 127, ext }));
    await c.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }

  const fragClient = await openRawWs(port);
  await waitFor(() => relay.stats().activeSessions === 1);
  fragClient.socket.write(Buffer.concat([
    makeClientFrame(Buffer.alloc(16384), { opcode: 2, fin: false }),
    makeClientFrame(Buffer.alloc(16384), { opcode: 0, fin: false }),
    makeClientFrame(Buffer.alloc(16384), { opcode: 0, fin: false }),
    makeClientFrame(Buffer.alloc(MAX_FRAME_BYTES - 49152 + 1), { opcode: 0, fin: true }),
  ]));
  await fragClient.waitClose();
  await waitFor(() => relay.stats().activeSessions === 0);

  assert.deepEqual(relay.stats(), {
    activeSessions: 0,
    packetsIn: 1,
    packetsOut: 1,
    bytesIn: okPayload.length,
    bytesOut: okPayload.length,
    droppedPackets: 0,
    rejectedOrigins: 0,
  });

  if (baselineUdp !== null) {
    await waitFor(() => countActiveUdpHandles() <= baselineUdp);
    assert.ok(countActiveUdpHandles() <= baselineUdp, `UDP handle leak: ${countActiveUdpHandles()} > ${baselineUdp}`);
  }
});

test('rapid Mulberry32 connect/disconnect bursts preserve bounded readUdpStats() invariants and handle cleanup', async t => {
  const rng = mulberry32(0x258b0057);
  const f = makeNativeFixture(t);
  const echoTag = Buffer.from('E:');
  const echo = await startEchoSocket(t, msg => Buffer.concat([echoTag, msg]));
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };

  let relay = null;
  const nativeRoute = createNativeApp({
    appDir: f.app,
    game,
    udpStats: () => relay?.stats() ?? null,
  });
  const server = createServer(async (req, res) => {
    if (await nativeRoute(req, res)) return;
    res.writeHead(404).end();
  });
  relay = attachUdpRelay(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const reqHeaders = { Origin: origin, 'Sec-Fetch-Site': 'same-origin' };
  const baselineUdp = countActiveUdpHandles();
  const baselineFds = countOpenFds();

  const waves = 6;
  const batchSize = 10;
  let expectedPacketsIn = 0;
  let expectedBytesIn = 0;
  let expectedDropped = 0;
  let expectedRejected = 0;
  let upperPacketsSent = 0;
  let upperBytesSent = 0;

  const pollOnce = async () => {
    const res = await fetch(`${origin}/native/udp-stats.json`, { headers: reqHeaders });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const body = await res.text();
    assertNoHostPathFragments(body, f.root);
    const data = JSON.parse(body);
    assertExactStatsSchema(data, 'live-readUdpStats');
    assert.ok(data.activeSessions <= batchSize, `activeSessions ${data.activeSessions} exceeded batch ${batchSize}`);
    assert.ok(data.packetsIn <= upperPacketsSent, `packetsIn ${data.packetsIn} > upperPacketsSent ${upperPacketsSent}`);
    assert.ok(data.packetsOut <= data.packetsIn, `packetsOut ${data.packetsOut} > packetsIn ${data.packetsIn}`);
    assert.ok(data.bytesIn <= upperBytesSent, `bytesIn ${data.bytesIn} > upperBytesSent ${upperBytesSent}`);
    assert.ok(
      data.bytesOut <= data.bytesIn + data.packetsOut * echoTag.length,
      `bytesOut ${data.bytesOut} exceeded upper bound`,
    );
    return data;
  };

  let polling = true;
  const seqSamples = [];
  const parallelSamples = [];
  const seqPoller = (async () => {
    while (polling) {
      seqSamples.push(await pollOnce());
      await new Promise(resolve => setImmediate(resolve));
    }
  })();
  const burstPoller = (async () => {
    while (polling) {
      const batch = await Promise.all(Array.from({ length: 6 }, () => pollOnce()));
      parallelSamples.push(...batch);
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  })();

  const head = addrHeader('127.0.0.1', echo.port);
  const blockedIps = ['8.8.8.8', '169.254.169.254', '172.32.0.1', '192.169.0.1', '224.0.0.1'];

  for (let w = 0; w < waves; w++) {
    // Inject foreign-origin and wrong-path upgrade refusals concurrently with each wave.
    const refusalPromise = (async () => {
      const bad = await rawUpgrade(port, { origin: `http://evil-${w}.invalid` });
      assert.equal(bad.status, 403);
      bad.socket.destroy();
      expectedRejected++;
      const miss = await rawUpgrade(port, { path: `/missing-${w}` });
      assert.equal(miss.status, 404);
      miss.socket.destroy();
    })();

    const sessions = await Promise.all(Array.from({ length: batchSize }, () => openRawWs(port)));
    await waitFor(() => relay.stats().activeSessions === batchSize);

    await Promise.all(sessions.map(async (ws, idx) => {
      const mode = (w + idx) % 4;
      if (mode === 0) {
        // Valid echo round-trip + dropped packets + interleaved ping + graceful close.
        const pktCount = randInt(rng, 2, 4);
        const sentPayloads = [];
        const wire = [];
        for (let p = 0; p < pktCount; p++) {
          const size = p === 0 ? 0 : [1, 16, 125, 126, 512, 1024][randInt(rng, 0, 5)];
          const payload = patternBuffer(size, w * 31 + idx * 13 + p);
          sentPayloads.push(payload);
          expectedPacketsIn++;
          upperPacketsSent++;
          expectedBytesIn += payload.length;
          upperBytesSent += payload.length;
          wire.push(makeClientFrame(Buffer.concat([head, payload]), { mask: randMask(rng) }));
        }
        const badIp = blockedIps[randInt(rng, 0, blockedIps.length - 1)];
        wire.push(makeClientFrame(Buffer.concat([addrHeader(badIp, 44453), Buffer.from('drop')]), { mask: randMask(rng) }));
        wire.push(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('z')]), { mask: randMask(rng) }));
        wire.push(makeClientFrame(Buffer.from([127, 0, 1]), { mask: randMask(rng) }));
        expectedDropped += 3;

        const pingBody = Buffer.from(`w${w}-i${idx}`);
        wire.push(makeClientFrame(pingBody, { opcode: 9, mask: randMask(rng) }));
        ws.socket.write(Buffer.concat(wire));

        let gotEchoes = 0;
        let gotPong = false;
        while (gotEchoes < pktCount || !gotPong) {
          const frame = await ws.nextFrame(4000);
          if (frame.opcode === 10) {
            assert.deepEqual(frame.data, pingBody);
            gotPong = true;
          } else {
            assert.equal(frame.opcode, 2);
            assert.equal(frame.data.subarray(0, 4).join('.'), '127.0.0.1');
            assert.equal(frame.data.readUInt16BE(4), echo.port);
            assert.deepEqual(frame.data.subarray(6, 6 + echoTag.length), echoTag);
            gotEchoes++;
          }
        }
        ws.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
        await ws.waitClose();
      } else if (mode === 1) {
        // Immediate unmasked frame disconnect.
        ws.socket.write(makeClientFrame(Buffer.from('bad'), { masked: false }));
        await ws.waitClose();
      } else if (mode === 2) {
        // Oversized 64-bit length disconnect.
        const ext = Buffer.alloc(8);
        ext.writeBigUInt64BE(BigInt(MAX_FRAME_BYTES + 1), 0);
        ws.socket.write(makeRawHeader({ opcode: 2, masked: true, code: 127, ext }));
        await ws.waitClose();
      } else {
        // Partial truncated frame header followed immediately by TCP RST.
        ws.socket.write(Buffer.from([0x82, 0x92, 0xaa, 0xbb]));
        ws.socket.resetAndDestroy();
        await ws.waitClose();
      }
    }));

    await refusalPromise;
    await waitFor(() => relay.stats().activeSessions === 0);
  }

  polling = false;
  await Promise.all([seqPoller, burstPoller]);

  assert.ok(seqSamples.length >= 4, `expected >= 4 sequential samples, got ${seqSamples.length}`);
  assert.ok(parallelSamples.length >= 6, `expected >= 6 parallel samples, got ${parallelSamples.length}`);
  for (let i = 1; i < seqSamples.length; i++) {
    assertMonotonicStats(seqSamples[i - 1], seqSamples[i], `seq-${i - 1}->${i}`);
  }

  const finalStats = await pollOnce();
  assertMonotonicStats(seqSamples[seqSamples.length - 1], finalStats, 'final');
  assert.equal(finalStats.activeSessions, 0);
  assert.equal(finalStats.packetsIn, expectedPacketsIn);
  assert.equal(finalStats.bytesIn, expectedBytesIn);
  assert.equal(finalStats.droppedPackets, expectedDropped);
  assert.equal(finalStats.rejectedOrigins, expectedRejected);
  assert.equal(finalStats.packetsOut, expectedPacketsIn);
  assert.equal(finalStats.bytesOut, expectedBytesIn + expectedPacketsIn * echoTag.length);

  if (baselineUdp !== null) {
    await waitFor(() => countActiveUdpHandles() <= baselineUdp);
    assert.ok(countActiveUdpHandles() <= baselineUdp, `UDP handle leak: ${countActiveUdpHandles()} > ${baselineUdp}`);
  }
  if (baselineFds !== null) {
    await waitFor(() => countOpenFds() <= baselineFds + 4);
    assert.ok(countOpenFds() <= baselineFds + 4, `FD count grew excessively: ${baselineFds} -> ${countOpenFds()}`);
  }
});

test('Mulberry32 fuzz of readUdpStats() via /native/udp-stats.json always yields bounded non-negative safe integers', async t => {
  const rng = mulberry32(0x13370258);
  const f = makeNativeFixture(t);
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };
  let hookValue = null;

  const route = createNativeApp({ appDir: f.app, game, udpStats: () => hookValue });
  const server = createServer(async (req, res) => {
    if (await route(req, res)) return;
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: origin, 'Sec-Fetch-Site': 'same-origin' };

  const poisonedValues = [
    0, 1, 42, -0, -1, -99999, 0.25, 1.5, Number.NaN,
    Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER,
    '123', 'bad', null, undefined, true, false, {}, [], 10n,
  ];

  for (let i = 0; i < 64; i++) {
    if (i % 8 === 0) {
      hookValue = poisonedValues[randInt(rng, 0, poisonedValues.length - 1)];
    } else {
      const obj = { extraLeak: f.root, host: 'internal' };
      for (const key of STAT_KEYS) {
        obj[key] = poisonedValues[randInt(rng, 0, poisonedValues.length - 1)];
      }
      hookValue = obj;
    }
    const res = await fetch(`${origin}/native/udp-stats.json`, { headers });
    assert.equal(res.status, 200);
    const body = await res.text();
    assertNoHostPathFragments(body, f.root);
    const data = JSON.parse(body);
    assertExactStatsSchema(data, `fuzz-readUdpStats-${i}`);
  }
});

test(
  'malformed upgrade req.url must respond 400 without throwing uncaught TypeError',
  async () => {
    const script = `
      import { createServer } from 'node:http';
      import { connect } from 'node:net';
      import { attachUdpRelay } from './lib/udp-relay.js';
      const server = createServer();
      attachUdpRelay(server);
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      let uncaught = null;
      process.once('uncaughtException', err => { uncaught = err.name + ': ' + err.message; });
      const s = connect(port, '127.0.0.1');
      s.on('error', () => {});
      let data = '';
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('malformed upgrade probe timeout')), 2000);
        timer.unref?.();
        const done = () => { clearTimeout(timer); resolve(); };
        s.on('data', chunk => {
          data += chunk;
          if (data.includes('\\r\\n')) done();
        });
        s.once('close', done);
        s.on('connect', () => {
          s.write('GET http://[::bad HTTP/1.1\\r\\nHost: 127.0.0.1:' + port + '\\r\\nOrigin: http://127.0.0.1:' + port + '\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n');
        });
      });
      await new Promise(r => setImmediate(r));
      console.log(JSON.stringify({ uncaught, statusLine: data.split('\\r\\n')[0] ?? '' }));
      s.destroy();
      server.close();
      process.exit(0);
    `;
    const res = await runSubprocessProbe(script);
    assert.equal(res.code, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.uncaught, null);
    assert.ok(parsed.statusLine.startsWith('HTTP/1.1 400'), parsed.statusLine);
  },
);

test(
  'pre-upgrade TCP RST after 403/404/400 must not trigger uncaught ECONNRESET',
  async () => {
    const script = `
      import { createServer } from 'node:http';
      import { connect } from 'node:net';
      import { attachUdpRelay } from './lib/udp-relay.js';
      const server = createServer();
      attachUdpRelay(server);
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      let uncaught = null;
      process.once('uncaughtException', err => { uncaught = err.code || err.message; });
      const onServerSockClosed = new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        timer.unref?.();
        server.once('upgrade', (_req, sock) => {
          if (sock.closed) { clearTimeout(timer); resolve(); return; }
          sock.once('close', () => { clearTimeout(timer); resolve(); });
        });
      });
      const s = connect(port, '127.0.0.1');
      s.on('error', () => {});
      const clientClosed = new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        timer.unref?.();
        s.once('close', () => { clearTimeout(timer); resolve(); });
      });
      s.once('data', () => s.resetAndDestroy());
      s.on('connect', () => {
        s.write('GET /udp HTTP/1.1\\r\\nHost: 127.0.0.1:' + port + '\\r\\nOrigin: http://evil.invalid\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n');
      });
      await Promise.all([clientClosed, onServerSockClosed]);
      await new Promise(r => setImmediate(r));
      console.log(JSON.stringify({ uncaught }));
      server.close();
      process.exit(0);
    `;
    const res = await runSubprocessProbe(script);
    assert.equal(res.code, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.uncaught, null);
  },
);

test(
  'bare TCP FIN without WebSocket Close frame must reclaim activeSession and UDP socket',
  async () => {
    const script = `
      import { createServer } from 'node:http';
      import { connect } from 'node:net';
      import { randomBytes } from 'node:crypto';
      import { attachUdpRelay } from './lib/udp-relay.js';
      const server = createServer();
      const relay = attachUdpRelay(server);
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      const s = connect(port, '127.0.0.1');
      await new Promise(r => s.once('connect', r));
      const key = randomBytes(16).toString('base64');
      s.write('GET /udp HTTP/1.1\\r\\nHost: 127.0.0.1:' + port + '\\r\\nOrigin: http://127.0.0.1:' + port + '\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: ' + key + '\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n');
      await new Promise(r => s.once('data', r));
      const pollFor = async (pred, timeoutMs = 2000, intervalMs = 10) => {
        const deadline = Date.now() + timeoutMs;
        while (!pred() && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, intervalMs));
        }
      };
      await pollFor(() => relay.stats().activeSessions === 1);
      const before = relay.stats().activeSessions;
      s.end();
      await pollFor(() => relay.stats().activeSessions === 0);
      const after = relay.stats().activeSessions;
      console.log(JSON.stringify({ before, after }));
      s.destroy();
      server.close();
      process.exit(0);
    `;
    const res = await runSubprocessProbe(script);
    assert.equal(res.code, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.before, 1);
    assert.equal(parsed.after, 0);
  },
);

test(
  'fragmented text and reserved non-control frames must not be coerced to binary UDP datagrams',
  async t => {
    const echo = await startEchoSocket(t);
    let receivedUdp = 0;
    echo.echo.on('message', () => { receivedUdp++; });
    const { relay, port } = await startRelayServer(t);
    const ws = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    const head = addrHeader('127.0.0.1', echo.port);
    ws.socket.write(Buffer.concat([
      makeClientFrame(head, { opcode: 1, fin: false }),
      makeClientFrame(Buffer.from('text-not-udp'), { opcode: 0, fin: true }),
    ]));
    await new Promise(resolve => setTimeout(resolve, 100));
    ws.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
    await ws.waitClose();
    assert.equal(receivedUdp, 0);
    assert.equal(relay.stats().packetsIn, 0);
  },
);

test(
  'FrameReader must reject RSV bits, reserved opcodes, fragmented/oversized control frames, invalid close codes, and zero-byte continuation floods',
  () => {
    assert.throws(() => new FrameReader().push(makeClientFrame(Buffer.from([1]), { rsv: 0x40 })));
    for (const op of RESERVED_OPCODES) {
      assert.throws(() => new FrameReader().push(makeClientFrame(Buffer.from([1]), { opcode: op })));
    }
    assert.throws(() => new FrameReader().push(makeClientFrame(Buffer.from('p'), { opcode: 9, fin: false })));
    assert.throws(() => new FrameReader().push(makeClientFrame(Buffer.alloc(126, 0x41), { opcode: 9, fin: true })));
    assert.throws(() => new FrameReader().push(makeClientFrame(Buffer.from([0x03]), { opcode: 8, fin: true })));
    for (const code of INVALID_CLOSE_CODES) {
      assert.throws(() => new FrameReader().push(makeClientFrame(encodeCloseCode(code), { opcode: 8, fin: true })));
    }
    const zeroFlood = new FrameReader();
    assert.throws(() => {
      for (let i = 0; i < 1024; i++) zeroFlood.push(makeClientFrame(Buffer.alloc(0), { opcode: 0, fin: false }));
    });
  },
);

test(
  'upgrade rejections use accurate HTTP reason phrases and validate Sec-WebSocket-Version, key length, and unnormalized paths',
  async t => {
    const { relay, port } = await startRelayServer(t);
    const r404 = await rawUpgrade(port, { path: '/nope' });
    r404.socket.destroy();
    const r400 = await rawUpgrade(port, { includeKey: false });
    r400.socket.destroy();
    const rWeakKey = await rawUpgrade(port, { key: 'x', version: '8' });
    if (rWeakKey.status === 101) rWeakKey.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
    rWeakKey.socket.resetAndDestroy();
    const rDotSeg = await rawUpgrade(port, { path: '/x/../udp' });
    if (rDotSeg.status === 101) rDotSeg.socket.write(makeClientFrame(encodeCloseCode(1000), { opcode: 8 }));
    rDotSeg.socket.resetAndDestroy();
    await waitFor(() => relay.stats().activeSessions === 0);
    assert.equal(r404.statusLine, 'HTTP/1.1 404 Not Found');
    assert.equal(r400.statusLine, 'HTTP/1.1 400 Bad Request');
    assert.equal(rWeakKey.status, 400);
    assert.equal(rDotSeg.status, 404);
  },
);
