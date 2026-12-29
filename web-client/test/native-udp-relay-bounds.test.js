import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay, encodeFrame, FrameReader, relayAllowed } from '../lib/udp-relay.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_DATAGRAM = 65507;
const MAX_FRAME_BYTES = MAX_DATAGRAM + 6;

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, {
  opcode = 2,
  fin = true,
  masked = true,
  mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]),
  forceLen = null,
} = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const mode = forceLen ?? (len < 126 ? 7 : len < 65536 ? 16 : 64);
  const maskBit = masked ? 0x80 : 0x00;
  let head;
  if (mode === 7) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, maskBit | len]);
  } else if (mode === 16) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, maskBit | 126, len >> 8, len & 0xff]);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([head, data]);
  const maskedData = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) maskedData[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, maskedData]);
}

function patternBuffer(len, seed = 1) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = (seed + i * 37 + (i >> 4) * 13) & 0xff;
  return buf;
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
        assert.ok(big <= BigInt(Number.MAX_SAFE_INTEGER));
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

function countActiveUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPSocketWrap' || name === 'UDPWrap').length;
}

async function startRelayServer(opts) {
  const server = createServer();
  const relay = attachUdpRelay(server, opts);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, relay, port: server.address().port };
}

async function closeServer(server) {
  await new Promise(resolve => server.close(resolve));
}

async function closeEchoSocket(echo) {
  await new Promise(resolve => {
    try { echo.close(resolve); } catch { resolve(); }
  });
}

async function startEchoSocket() {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  // The largest datagram a macOS socket sends is its send buffer size, 9216 bytes by default.
  if (process.platform === 'darwin') echo.setSendBufferSize(MAX_DATAGRAM);
  return { echo, port: echo.address().port };
}

function rawUpgrade(port, {
  path = '/udp',
  host = `127.0.0.1:${port}`,
  origin = `http://127.0.0.1:${port}`,
  includeOrigin = true,
  extraHeaders = [],
  upgrade = 'websocket',
  key = randomBytes(16).toString('base64'),
  includeKey = true,
  includeUpgrade = true,
} = {}) {
  const lines = [
    `GET ${path} HTTP/1.1`,
    ...(host !== null ? [`Host: ${host}`] : []),
    ...(includeOrigin ? [`Origin: ${origin}`] : []),
    ...(includeUpgrade ? [`Upgrade: ${upgrade}`] : []),
    'Connection: Upgrade',
    ...(includeKey ? [`Sec-WebSocket-Key: ${key}`] : []),
    'Sec-WebSocket-Version: 13',
    ...extraHeaders,
  ];
  const reqText = lines.join('\r\n') + '\r\n\r\n';

  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = val => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timed out waiting for upgrade response'));
    }, 3000);
    timer.unref?.();
    socket.on('error', err => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        reject(err);
      }
    });
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      clearTimeout(timer);
      const headerText = buf.subarray(0, idx).toString('latin1');
      const statusLine = headerText.split('\r\n', 1)[0];
      const status = Number(statusLine.split(' ')[1]);
      finish({ status, statusLine, headerText, socket, key });
    });
    socket.on('close', () => {
      clearTimeout(timer);
      finish({ status: null, statusLine: '', headerText: buf.toString('latin1'), socket, key });
    });
    socket.on('connect', () => {
      socket.write(reqText);
    });
  });
}

async function openRawWs(port) {
  const res = await rawUpgrade(port);
  assert.equal(res.status, 101, `expected 101, got ${res.statusLine}`);
  const expectedAccept = createHash('sha1').update(res.key + WS_GUID).digest('base64');
  const match = res.headerText.match(/Sec-WebSocket-Accept:\s*(\S+)/i);
  assert.equal(match?.[1], expectedAccept, 'Sec-WebSocket-Accept mismatch');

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

  socket.on('data', chunk => {
    for (const frame of decoder.push(chunk)) pushFrame(frame);
  });
  socket.once('close', () => {
    closed = true;
    while (waiters.length) waiters.shift().reject(new Error('socket closed'));
  });
  socket.on('error', () => {
    // Allow abrupt RST / teardown tests to observe socket close cleanly.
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
      timer.unref?.();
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
      timer.unref?.();
      socket.once('close', () => { clearTimeout(timer); resolve(); });
    });
  };

  return { socket, nextFrame, waitClose, isClosed: () => closed };
}

function assertMonotonic(prev, next) {
  for (const key of ['packetsIn', 'packetsOut', 'bytesIn', 'bytesOut', 'droppedPackets', 'rejectedOrigins']) {
    assert.ok(next[key] >= prev[key], `${key} decreased from ${prev[key]} to ${next[key]}`);
  }
}

test('relayAllowed rejects IPv4-mapped IPv6, IPv6 scopes, broadcast, multicast, CGNAT, link-local, and special-purpose boundaries', () => {
  const rejected = [
    // IPv4-mapped IPv6 and IPv4-compatible / scoped IPv6 forms
    '::ffff:127.0.0.1',
    '::FFFF:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:172.16.0.1',
    '::ffff:192.168.1.1',
    '0:0:0:0:0:ffff:127.0.0.1',
    '0000:0000:0000:0000:0000:ffff:127.0.0.1',
    '::ffff:7f00:0001',
    '[::ffff:127.0.0.1]',
    '::127.0.0.1',
    '::1%lo',
    'fe80::1',
    'fe80::1%eth0',
    'fc00::1',
    'fd00::1',
    // CGNAT (RFC 6598: 100.64.0.0/10) and neighbors
    '100.63.255.255',
    '100.64.0.0',
    '100.64.0.1',
    '100.127.255.254',
    '100.127.255.255',
    '100.128.0.0',
    // Link-local (RFC 3927: 169.254.0.0/16), metadata, and neighbors
    '169.253.255.255',
    '169.254.0.0',
    '169.254.0.1',
    '169.254.169.254',
    '169.254.255.254',
    '169.254.255.255',
    '169.255.0.0',
    // Multicast (224.0.0.0/4), Reserved (240.0.0.0/4), and limited broadcast
    '223.255.255.255',
    '224.0.0.0',
    '224.0.0.251',
    '239.255.255.250',
    '239.255.255.255',
    '240.0.0.0',
    '240.0.0.1',
    '255.255.255.254',
    '255.255.255.255',
    // "This network" and RFC 6890 documentation / benchmark ranges
    '0.0.0.1',
    '0.255.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '198.19.255.254',
    '198.51.100.1',
    '203.0.113.1',
    // Exact outer neighbors of allowed loopback/RFC 1918 blocks
    '9.255.255.255',
    '11.0.0.0',
    '126.255.255.255',
    '128.0.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '192.167.255.255',
    '192.169.0.0',
  ];
  for (const ip of rejected) {
    assert.equal(relayAllowed(ip), false, `expected rejected: ${ip}`);
  }
});

test('live relay drops broadcast, multicast, CGNAT, link-local, metadata, and RFC 1918 neighbor datagrams', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  const blocked = [
    '0.0.0.0',
    '100.64.0.0',
    '100.127.255.255',
    '169.254.0.1',
    '169.254.169.254',
    '224.0.0.1',
    '224.0.0.251',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    '126.255.255.255',
    '128.0.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '192.167.255.255',
    '192.169.0.0',
  ];

  try {
    const ws = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);

    const payload = Buffer.from('edge-blocked');
    const frames = blocked.map(ip => makeClientFrame(Buffer.concat([addrHeader(ip, 44453), payload])));
    // Also check uint16 BE max port (65535) is accepted for loopback without overflow or error.
    const sentinel = Buffer.from('still-alive');
    ws.socket.write(Buffer.concat([
      ...frames,
      makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', 65535), Buffer.from('pmax')])),
      makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), sentinel])),
    ]));

    let reply = await ws.nextFrame();
    // NET-05 emits an ICMP unreachable control frame for closed 127.0.0.1:65535.
    if (reply.data.subarray(0, 6).equals(Buffer.alloc(6))) {
      assert.equal(reply.data.subarray(6).toString('ascii'), 'SWG-ICMP/1 unreach 127.0.0.1 65535');
      reply = await ws.nextFrame();
    }
    assert.deepEqual(reply.data.subarray(6), sentinel);
    await waitFor(() => relay.stats().droppedPackets === blocked.length && relay.stats().packetsIn === 2);

    ws.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: 2,
      packetsOut: 1,
      bytesIn: 4 + sentinel.length,
      bytesOut: sentinel.length,
      droppedPackets: blocked.length,
      rejectedOrigins: 0,
    });
  } finally {
    await closeEchoSocket(echo);
    await closeServer(server);
  }
});

test('Origin, Host, path, and upgrade header validation rejects case, whitespace, port, and framing mismatches', async () => {
  const { server, relay, port } = await startRelayServer();
  const otherPort = port === 65535 ? port - 1 : port + 1;
  const validOrigin = `http://127.0.0.1:${port}`;
  const validHost = `127.0.0.1:${port}`;

  const originRejectCases = [
    { name: 'uppercase scheme', origin: `HTTP://127.0.0.1:${port}` },
    { name: 'mixed-case scheme', origin: `Http://127.0.0.1:${port}` },
    { name: 'localhost host', origin: `http://localhost:${port}` },
    { name: 'uppercase LOCALHOST host', origin: `http://LOCALHOST:${port}` },
    { name: 'IPv6 loopback origin', origin: `http://[::1]:${port}` },
    { name: 'internal whitespace after scheme', origin: `http:// 127.0.0.1:${port}` },
    { name: 'internal whitespace before colon', origin: `http://127.0.0.1 :${port}` },
    { name: 'internal whitespace before port', origin: `http://127.0.0.1: ${port}` },
    { name: 'trailing slash', origin: `${validOrigin}/` },
    { name: 'null origin', origin: 'null' },
    { name: 'empty origin', origin: '' },
    { name: 'missing origin header', includeOrigin: false },
    { name: 'missing port', origin: 'http://127.0.0.1' },
    { name: 'default port 80', origin: 'http://127.0.0.1:80' },
    { name: 'off-by-one port', origin: `http://127.0.0.1:${otherPort}` },
    { name: 'leading zero in port', origin: `http://127.0.0.1:0${port}` },
    { name: 'duplicate Origin header', extraHeaders: [`Origin: ${validOrigin}`] },
    { name: 'Host localhost mismatch', host: `localhost:${port}` },
    { name: 'Host port mismatch', host: `127.0.0.1:${otherPort}` },
    { name: 'Host missing port', host: '127.0.0.1' },
  ];

  let expectedRejected = 0;
  try {
    for (const tc of originRejectCases) {
      const res = await rawUpgrade(port, tc);
      try {
        assert.equal(res.status, 403, `${tc.name}: expected 403, got ${res.statusLine}`);
      } finally {
        res.socket.destroy();
      }
      expectedRejected++;
    }
    assert.equal(relay.stats().rejectedOrigins, expectedRejected);
    assert.equal(relay.stats().activeSessions, 0);

    // HTTP/1.1 optional whitespace (OWS) around Origin value is trimmed by Node's HTTP parser per RFC 9110.
    const owsRes = await rawUpgrade(port, { origin: ` \t${validOrigin}\t ` });
    try {
      assert.equal(owsRes.status, 101, `expected OWS-trimmed Origin to upgrade with 101, got ${owsRes.statusLine}`);
      owsRes.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    } finally {
      await waitFor(() => relay.stats().activeSessions === 0).catch(() => {});
      owsRes.socket.resetAndDestroy();
    }
    await waitFor(() => relay.stats().activeSessions === 0);

    // Mixed-case Upgrade header and query string on /udp remain valid.
    const mixedUpgrade = await rawUpgrade(port, { path: '/udp?client=wasm64', upgrade: 'WebSocket' });
    try {
      assert.equal(mixedUpgrade.status, 101, `expected 101 for mixed-case Upgrade, got ${mixedUpgrade.statusLine}`);
      mixedUpgrade.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    } finally {
      await waitFor(() => relay.stats().activeSessions === 0).catch(() => {});
      mixedUpgrade.socket.resetAndDestroy();
    }
    await waitFor(() => relay.stats().activeSessions === 0);

    // Wrong path variants return 404 without incrementing rejectedOrigins.
    for (const badPath of ['/udp/', '/udp2', '/UDP', '/']) {
      const res = await rawUpgrade(port, { path: badPath, host: validHost, origin: validOrigin });
      try {
        assert.equal(res.status, 404, `path ${badPath}: expected 404, got ${res.statusLine}`);
      } finally {
        res.socket.destroy();
      }
    }

    // Missing Sec-WebSocket-Key or wrong Upgrade returns 400 without incrementing rejectedOrigins.
    const noKey = await rawUpgrade(port, { includeKey: false });
    try {
      assert.equal(noKey.status, 400, `missing key: expected 400, got ${noKey.statusLine}`);
    } finally {
      noKey.socket.destroy();
    }

    const wrongUpgrade = await rawUpgrade(port, { upgrade: 'h2c' });
    try {
      assert.equal(wrongUpgrade.status, 400, `wrong upgrade: expected 400, got ${wrongUpgrade.statusLine}`);
    } finally {
      wrongUpgrade.socket.destroy();
    }

    assert.equal(relay.stats().rejectedOrigins, expectedRejected);
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    server.closeAllConnections?.();
    await closeServer(server);
  }
});

test('FrameReader handles empty chunks, truncated headers/masks/payloads, and multi-fragment overflow bounds', () => {
  const reader = new FrameReader();
  assert.deepEqual(reader.push(Buffer.alloc(0)), []);

  // Incomplete 2-byte header, incomplete 16-bit length, incomplete 4-byte mask, incomplete payload.
  const payload = patternBuffer(200, 9);
  const full16 = makeClientFrame(payload, { forceLen: 16, mask: Buffer.from([0x11, 0x22, 0x33, 0x44]) });
  const splitPoints = [1, 2, 3, 4, 5, 7, 8, 50, 199];
  let pos = 0;
  for (const next of splitPoints) {
    assert.deepEqual(reader.push(full16.subarray(pos, next)), [], `premature frame at ${next}`);
    assert.deepEqual(reader.push(Buffer.alloc(0)), [], `empty chunk emitted frame at ${next}`);
    pos = next;
  }
  const done = reader.push(full16.subarray(pos));
  assert.equal(done.length, 1);
  assert.deepEqual(done[0].data, payload);

  // 64-bit length with MSB set (RFC 6455 forbidden reserved bit) throws 'frame'.
  const msbReader = new FrameReader();
  const msbHeader = Buffer.alloc(10);
  msbHeader[0] = 0x82;
  msbHeader[1] = 0x80 | 127;
  msbHeader.writeBigUInt64BE(0x8000000000000000n, 2);
  assert.throws(() => msbReader.push(msbHeader), /frame/);

  // 3-fragment cumulative overflow: 20000 + 20000 + 25514 === MAX_FRAME_BYTES + 1 throws 'frame'.
  const fragReader = new FrameReader();
  assert.deepEqual(fragReader.push(makeClientFrame(Buffer.alloc(20000), { fin: false, opcode: 2 })), []);
  assert.deepEqual(fragReader.push(makeClientFrame(Buffer.alloc(20000), { fin: false, opcode: 0 })), []);
  assert.throws(
    () => fragReader.push(makeClientFrame(Buffer.alloc(MAX_FRAME_BYTES - 40000 + 1), { fin: true, opcode: 0 })),
    /frame/,
  );

  // encodeFrame bounds at 0 and MAX_FRAME_BYTES.
  assert.deepEqual([...encodeFrame(Buffer.alloc(0))], [0x82, 0x00]);
  const maxEncoded = encodeFrame(Buffer.alloc(MAX_FRAME_BYTES));
  assert.equal(maxEncoded[0], 0x82);
  assert.equal(maxEncoded[1], 126);
  assert.equal(maxEncoded.readUInt16BE(2), MAX_FRAME_BYTES);
  assert.equal(maxEncoded.length, MAX_FRAME_BYTES + 4);
});

test('live relay enforces empty, non-binary, max-datagram, and oversized fragmented frame bounds', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));
  let ws, wsCont;

  try {
    ws = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);

    // Empty ping yields empty pong.
    ws.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 9 }));
    const emptyPong = await ws.nextFrame();
    assert.equal(emptyPong.opcode, 10);
    assert.equal(emptyPong.data.length, 0);

    // Empty pong, empty text, and text with valid-looking 6-byte header+payload are ignored without drops.
    ws.socket.write(Buffer.concat([
      makeClientFrame(Buffer.alloc(0), { opcode: 10 }),
      makeClientFrame(Buffer.alloc(0), { opcode: 1 }),
      makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), Buffer.from('txt')]), { opcode: 1 }),
    ]));

    // Exact maximum UDP payload (65507 bytes -> 65513-byte WS frame) round-trips cleanly over loopback.
    const maxUdpPayload = patternBuffer(MAX_DATAGRAM, 53);
    const maxFrame = Buffer.concat([addrHeader('127.0.0.1', echoPort), maxUdpPayload]);
    assert.equal(maxFrame.length, MAX_FRAME_BYTES);
    ws.socket.write(makeClientFrame(maxFrame, { forceLen: 16 }));
    const maxReply = await ws.nextFrame(5000);
    assert.equal(maxReply.opcode, 2);
    assert.equal(maxReply.data.length, MAX_FRAME_BYTES);
    assert.deepEqual(maxReply.data.subarray(6), maxUdpPayload);

    // Oversized fragmented binary frame (MAX_FRAME_BYTES + 1) closes the socket cleanly with zero extra drops/packets.
    ws.socket.write(Buffer.concat([
      makeClientFrame(Buffer.alloc(40000), { fin: false, opcode: 2 }),
      makeClientFrame(Buffer.alloc(MAX_FRAME_BYTES - 40000 + 1), { fin: true, opcode: 0 }),
    ]));
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    // Unstarted continuation frame (opcode 0, FIN=1, 0 bytes) triggers RFC 6455 Close 1002.
    wsCont = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    wsCont.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 0, fin: true }));
    const closeFrame = await wsCont.nextFrame();
    assert.equal(closeFrame.opcode, 8);
    assert.equal(closeFrame.data.readUInt16BE(0), 1002);
    await wsCont.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: 1,
      packetsOut: 1,
      bytesIn: MAX_DATAGRAM,
      bytesOut: MAX_DATAGRAM,
      droppedPackets: 0,
      rejectedOrigins: 0,
    });
  } finally {
    // server.close() waits for open sessions, so a failure above would hang here.
    ws?.socket.destroy();
    wsCont?.socket.destroy();
    await closeEchoSocket(echo);
    await closeServer(server);
  }
});

test('close, RST, truncated trailing frame, and post-close coalesced frames leave zero leaked handles and monotonic stats', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  const baselineUdpHandles = countActiveUdpHandles();
  let prev = relay.stats();

  try {
    // 1. Coalesced Close frame followed by a valid datagram in the same TCP write: trailing datagram MUST be ignored.
    const ws1 = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    const p1 = Buffer.from('before-close');
    ws1.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), p1])));
    const r1 = await ws1.nextFrame();
    assert.deepEqual(r1.data.subarray(6), p1);
    ws1.socket.write(Buffer.concat([
      makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }),
      makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), Buffer.from('after-close')])),
    ]));
    await ws1.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
    let snap = relay.stats();
    assertMonotonic(prev, snap);
    assert.equal(snap.packetsIn, 1);
    assert.equal(snap.packetsOut, 1);
    assert.equal(snap.bytesIn, p1.length);
    assert.equal(snap.bytesOut, p1.length);
    prev = snap;

    // 2. Truncated frame header followed by abrupt TCP RST closes cleanly with no leaked handles or counter drift.
    // Note: HTTP server sockets have allowHalfOpen=true, so lib/udp-relay.js needs socket.on('end', close) to also
    // reclaim sessions closed by a bare TCP FIN without a WebSocket Close frame (tracked separately).
    const ws2 = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    ws2.socket.write(Buffer.from([0x82, 0x90, 0x01, 0x02])); // declares masked 16-byte frame, truncated mid-mask
    ws2.socket.resetAndDestroy();
    await ws2.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);
    snap = relay.stats();
    assertMonotonic(prev, snap);
    assert.equal(snap.packetsIn, prev.packetsIn);
    assert.equal(snap.droppedPackets, prev.droppedPackets);
    prev = snap;

    // 3. Abrupt TCP RST across multiple concurrent sessions keeps activeSessions >= 0 and returns to 0.
    const burst = await Promise.all([openRawWs(port), openRawWs(port), openRawWs(port)]);
    await waitFor(() => relay.stats().activeSessions === 3);
    const p2 = Buffer.from('rst-msg');
    burst[0].socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), p2])));
    const r2 = await burst[0].nextFrame();
    assert.deepEqual(r2.data.subarray(6), p2);

    // Send a bad origin concurrently while sessions are active.
    // Note: use destroy() (not resetAndDestroy()) against unpatched HEAD because reject() does not attach an
    // error listener on pre-upgrade sockets, so a client RST after 403/404/400 triggers uncaught ECONNRESET.
    const badOrigin = await rawUpgrade(port, { origin: 'http://evil.example' });
    assert.equal(badOrigin.status, 403);
    badOrigin.socket.destroy();

    // Trigger rapid close + RST on each session to verify idempotent close() never drives activeSessions negative.
    for (const c of burst) {
      c.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
      c.socket.resetAndDestroy();
    }
    await Promise.all(burst.map(c => c.waitClose()));
    await waitFor(() => relay.stats().activeSessions === 0);
    snap = relay.stats();
    assertMonotonic(prev, snap);
    assert.deepEqual(snap, {
      activeSessions: 0,
      packetsIn: 2,
      packetsOut: 2,
      bytesIn: p1.length + p2.length,
      bytesOut: p1.length + p2.length,
      droppedPackets: 0,
      rejectedOrigins: 1,
    });

    if (baselineUdpHandles !== null) {
      await waitFor(() => countActiveUdpHandles() <= baselineUdpHandles);
      assert.ok(countActiveUdpHandles() <= baselineUdpHandles, `UDP socket handle leak detected: ${countActiveUdpHandles()} > ${baselineUdpHandles}`);
    }
  } finally {
    await closeEchoSocket(echo);
    await closeServer(server);
  }
});
