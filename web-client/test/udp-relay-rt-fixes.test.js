import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay, FrameReader } from '../lib/udp-relay.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, {
  opcode = 2,
  fin = true,
  mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]),
} = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const head = len < 126
    ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len])
    : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 0xff]);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function waitFor(fn, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function countUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPWrap' || name === 'UDPSocketWrap').length;
}

async function startRelay(t, opts) {
  const server = createServer();
  const upgraded = new Set();
  server.on('upgrade', (_req, sock) => {
    upgraded.add(sock);
    sock.once?.('close', () => upgraded.delete(sock));
  });
  const relay = attachUdpRelay(server, opts);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const sock of upgraded) {
      if (!sock.destroyed) sock.destroy();
    }
    server.closeAllConnections?.();
    if (server.listening) await new Promise(r => server.close(r));
  });
  return { server, relay, port: server.address().port };
}

async function startUdp(t) {
  const sock = createSocket('udp4');
  await new Promise(r => sock.bind(0, '127.0.0.1', r));
  t.after(() => { try { sock.close(); } catch {} });
  return { sock, port: sock.address().port };
}

function rawUpgrade(port, { path = '/udp', key = randomBytes(16).toString('base64') } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let done = false;
    const timer = setTimeout(() => {
      socket.destroy();
      if (!done) { done = true; reject(new Error('upgrade timeout')); }
    }, 3000);
    timer.unref?.();
    socket.on('error', err => {
      clearTimeout(timer);
      if (!done) { done = true; reject(err); }
    });
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      clearTimeout(timer);
      done = true;
      const head = buf.subarray(0, idx).toString('latin1');
      const rest = buf.subarray(idx + 4);
      const statusLine = head.split('\r\n', 1)[0];
      resolve({ status: Number(statusLine.split(' ')[1]), statusLine, head, rest, socket, key });
    });
    socket.on('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Origin: http://127.0.0.1:${port}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
  });
}

async function openRawWs(t, port) {
  const res = await rawUpgrade(port);
  assert.equal(res.status, 101, `expected 101, got ${res.statusLine}`);
  const expectedAccept = createHash('sha1').update(res.key + WS_GUID).digest('base64');
  assert.match(res.head, new RegExp(`Sec-WebSocket-Accept: ${expectedAccept.replace(/[+/=]/g, '\\$&')}`));

  const socket = res.socket;
  t.after(() => { if (!socket.destroyed) socket.destroy(); });
  socket.setNoDelay(true);
  socket.on('error', () => {});

  let buf = res.rest;
  const frames = [];
  const waiters = [];
  let closed = false;
  const drain = () => {
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (buf.length < off + len) return;
      const frame = { opcode, data: Buffer.from(buf.subarray(off, off + len)) };
      buf = buf.subarray(off + len);
      const w = waiters.shift();
      if (w) w.resolve(frame);
      else frames.push(frame);
    }
  };
  drain();
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    drain();
  });
  socket.once('close', () => {
    closed = true;
    while (waiters.length) waiters.shift().reject(new Error('socket closed'));
  });

  return {
    socket,
    isClosed: () => closed,
    nextFrame: (timeoutMs = 2000) => {
      if (frames.length) return Promise.resolve(frames.shift());
      if (closed) return Promise.reject(new Error('socket closed'));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.indexOf(entry);
          if (i !== -1) waiters.splice(i, 1);
          reject(new Error('Timed out waiting for WS frame'));
        }, timeoutMs);
        timer.unref?.();
        const entry = {
          resolve: f => { clearTimeout(timer); resolve(f); },
          reject: e => { clearTimeout(timer); reject(e); },
        };
        waiters.push(entry);
      });
    },
    waitClose: (timeoutMs = 2000) => closed ? Promise.resolve() : new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for close')), timeoutMs);
      timer.unref?.();
      socket.once('close', () => { clearTimeout(timer); resolve(); });
    }),
  };
}

test('RT-09-02: drops unsolicited inbound UDP datagrams and bounds peer table to 64 LRU entries', async t => {
  const legit = await startUdp(t);
  const attacker = await startUdp(t);
  const { relay, port } = await startRelay(t);

  let relayPort = 0;
  legit.sock.on('message', (msg, rinfo) => {
    relayPort = rinfo.port;
    legit.sock.send(Buffer.concat([Buffer.from('ok:'), msg]), rinfo.port, rinfo.address);
  });

  const ws = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);

  // Send one packet to legit so we learn relay's ephemeral UDP port and whitelist legit.
  ws.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', legit.port), Buffer.from('ping')])));
  const reply1 = await ws.nextFrame();
  assert.deepEqual(reply1.data.subarray(6), Buffer.from('ok:ping'));
  assert.ok(relayPort > 0);

  // Unsolicited datagram from attacker (different port, never contacted) must be dropped.
  attacker.sock.send(Buffer.from('spoofed-1'), relayPort, '127.0.0.1');
  attacker.sock.send(Buffer.from('spoofed-2'), relayPort, '127.0.0.1');
  await waitFor(() => relay.stats().droppedPackets === 2);
  assert.equal(relay.stats().packetsOut, 1);

  // Fill 64 other peer slots to evict legit (LRU cap = 64).
  const others = [];
  for (let i = 0; i < 64; i++) {
    others.push(await startUdp(t));
  }
  const lastOther = others[others.length - 1];
  lastOther.sock.on('message', (msg, rinfo) => {
    lastOther.sock.send(Buffer.concat([Buffer.from('last:'), msg]), rinfo.port, rinfo.address);
  });

  const fillFrames = others.map((o, i) => makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', o.port), Buffer.from([i])])));
  ws.socket.write(Buffer.concat(fillFrames));
  const lastReply = await ws.nextFrame();
  assert.equal(lastReply.data.readUInt16BE(4), lastOther.port);
  assert.deepEqual(lastReply.data.subarray(6), Buffer.concat([Buffer.from('last:'), Buffer.from([63])]));

  // Evicted legit peer can no longer inject unsolicited datagrams.
  const dropsBefore = relay.stats().droppedPackets;
  legit.sock.send(Buffer.from('after-evict'), relayPort, '127.0.0.1');
  await waitFor(() => relay.stats().droppedPackets === dropsBefore + 1);
  assert.equal(relay.stats().packetsOut, 2);

  // Dynamic allow revocation check uses exact 7-key stats contract.
  assert.deepEqual(Object.keys(relay.stats()).sort(), STAT_KEYS);
  ws.socket.destroy();
  await ws.waitClose();
});

test('RT-09-02: drops inbound datagrams when custom allow predicate revokes previously contacted IP', async t => {
  let allowed = true;
  const echo = await startUdp(t);
  let relayPort = 0;
  echo.sock.on('message', (msg, rinfo) => {
    relayPort = rinfo.port;
    echo.sock.send(msg, rinfo.port, rinfo.address);
  });
  const { relay, port } = await startRelay(t, { allow: ip => allowed && ip === '127.0.0.1' });

  const ws = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);
  ws.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echo.port), Buffer.from('first')])));
  assert.deepEqual((await ws.nextFrame()).data.subarray(6), Buffer.from('first'));

  allowed = false;
  echo.sock.send(Buffer.from('revoked'), relayPort, '127.0.0.1');
  await waitFor(() => relay.stats().droppedPackets === 1);
  assert.equal(relay.stats().packetsOut, 1);
  ws.socket.destroy();
  await ws.waitClose();
});

test('RT-09-04: enforces maxSessions cap with 503 and zero leaked UDP handles', async t => {
  const { relay, port } = await startRelay(t, { maxSessions: 3 });
  const baseUdp = countUdpHandles();

  const s1 = await openRawWs(t, port);
  const s2 = await openRawWs(t, port);
  const s3 = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 3);

  const rejected = await rawUpgrade(port);
  try {
    assert.equal(rejected.status, 503);
    assert.equal(rejected.statusLine, 'HTTP/1.1 503 Service Unavailable');
  } finally {
    rejected.socket.destroy();
  }
  assert.equal(relay.stats().activeSessions, 3);
  assert.equal(relay.stats().rejectedOrigins, 0);

  // Closing one session frees a slot for a new upgrade.
  s1.socket.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
  await s1.waitClose();
  await waitFor(() => relay.stats().activeSessions === 2);

  const s4 = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 3);

  for (const s of [s2, s3, s4]) {
    s.socket.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
    await s.waitClose();
  }
  await waitFor(() => relay.stats().activeSessions === 0);
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp);
    assert.ok(countUdpHandles() <= baseUdp);
  }
});

test('RT-09-04: default maxSessions caps concurrent sessions at 64', async t => {
  const { relay, port } = await startRelay(t);
  const sessions = [];
  for (let i = 0; i < 64; i++) {
    sessions.push(await openRawWs(t, port));
  }
  await waitFor(() => relay.stats().activeSessions === 64);

  const over = await rawUpgrade(port);
  try {
    assert.equal(over.status, 503);
  } finally {
    over.socket.destroy();
  }
  assert.equal(relay.stats().activeSessions, 64);

  for (const s of sessions) s.socket.destroy();
  await waitFor(() => relay.stats().activeSessions === 0);
});

test('RT-09-04: idleTimeoutMs closes idle sessions cleanly and traffic refreshes timer', async t => {
  const { relay, port } = await startRelay(t, { idleTimeoutMs: 400 });

  // 1. Completely idle session closes with 1000 after timeout.
  const idle = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);
  const closeFrame = await idle.nextFrame(1500);
  assert.equal(closeFrame.opcode, 8);
  assert.equal(closeFrame.data.readUInt16BE(0), 1000);
  await idle.waitClose(1500);
  await waitFor(() => relay.stats().activeSessions === 0);

  // 2. Active session kept alive by ping refreshes the idle timer.
  const active = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, 100));
    active.socket.write(makeClientFrame(Buffer.from([i]), { opcode: 9 }));
    const pong = await active.nextFrame(500);
    assert.equal(pong.opcode, 10);
    assert.deepEqual(pong.data, Buffer.from([i]));
  }
  assert.equal(relay.stats().activeSessions, 1);

  // Stop sending; session now expires cleanly.
  const lateClose = await active.nextFrame(1500);
  assert.equal(lateClose.opcode, 8);
  assert.equal(lateClose.data.readUInt16BE(0), 1000);
  await active.waitClose(1500);
  await waitFor(() => relay.stats().activeSessions === 0);
});

test('RT-09-10: FrameReader rejects unexpected continuation frames with 1002 per RFC 6455 §5.4', async t => {
  for (const fin of [true, false]) {
    for (const payload of [Buffer.alloc(0), Buffer.from('unexpected')]) {
      const r = new FrameReader();
      assert.throws(
        () => r.push(makeClientFrame(payload, { opcode: 0, fin })),
        err => err.closeCode === 1002 && /fragment/.test(err.message),
      );
    }
  }

  // Valid fragmented message succeeds, then a trailing unexpected continuation frame throws 1002.
  const r = new FrameReader();
  assert.deepEqual(r.push(makeClientFrame(Buffer.from('ab'), { opcode: 2, fin: false })), []);
  assert.deepEqual(r.push(makeClientFrame(Buffer.from('cd'), { opcode: 0, fin: false })), []);
  const done = r.push(makeClientFrame(Buffer.from('ef'), { opcode: 0, fin: true }));
  assert.equal(done.length, 1);
  assert.equal(done[0].opcode, 2);
  assert.deepEqual(done[0].data, Buffer.from('abcdef'));
  assert.throws(
    () => r.push(makeClientFrame(Buffer.from('extra'), { opcode: 0, fin: true })),
    err => err.closeCode === 1002 && /fragment/.test(err.message),
  );

  // Live relay responds with Close(1002) and does not relay or count as droppedPacket.
  const { relay, port } = await startRelay(t);
  const ws = await openRawWs(t, port);
  await waitFor(() => relay.stats().activeSessions === 1);
  ws.socket.write(makeClientFrame(Buffer.from('rogue'), { opcode: 0, fin: true }));
  const closeFrame = await ws.nextFrame();
  assert.equal(closeFrame.opcode, 8);
  assert.equal(closeFrame.data.readUInt16BE(0), 1002);
  await ws.waitClose();
  await waitFor(() => relay.stats().activeSessions === 0);
  assert.equal(relay.stats().packetsIn, 0);
  assert.equal(relay.stats().droppedPackets, 0);
});

test('RT-09-16: echoes Close frame with 1000 or peer valid close code', async t => {
  // Live relay echoes Close frame with code 1000 when client sends empty Close, and code 1001 for 1001.
  const { relay, port } = await startRelay(t);
  for (const [payload, expectCode] of [
    [Buffer.alloc(0), 1000],
    [Buffer.from([0x03, 0xe9]), 1001],
  ]) {
    const ws = await openRawWs(t, port);
    await waitFor(() => relay.stats().activeSessions === 1);
    ws.socket.write(makeClientFrame(payload, { opcode: 8, fin: true }));
    const echoed = await ws.nextFrame();
    assert.equal(echoed.opcode, 8);
    assert.equal(echoed.data.readUInt16BE(0), expectCode);
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
  }
});
