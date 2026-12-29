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
    assert.ok(len < 126, `7-bit length cannot encode ${len}`);
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, maskBit | len]);
  } else if (mode === 16) {
    assert.ok(len < 65536, `16-bit length cannot encode ${len}`);
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, maskBit | 126, len >> 8, len & 0xff]);
  } else if (mode === 64) {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  } else {
    throw new Error(`Unsupported length encoding mode: ${mode}`);
  }
  if (!masked) return Buffer.concat([head, data]);
  const maskedData = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) maskedData[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, maskedData]);
}

function makeRawLengthHeader(opcode, masked, rawLenCode, extBytes = Buffer.alloc(0)) {
  return Buffer.concat([
    Buffer.from([0x80 | opcode, (masked ? 0x80 : 0) | rawLenCode]),
    extBytes,
  ]);
}

function makePrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function patternBuffer(len, seed) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = (seed + i * 31 + (i >> 3) * 17) & 0xff;
  return buf;
}

function pushByteByByte(reader, bytes) {
  const frames = [];
  for (let i = 0; i < bytes.length; i++) {
    const out = reader.push(bytes.subarray(i, i + 1));
    if (i < bytes.length - 1) {
      assert.equal(out.length, 0, `frame emitted prematurely at byte ${i}/${bytes.length}`);
    }
    frames.push(...out);
  }
  return frames;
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
      const masked = b[1] & 0x80;
      assert.equal(masked, 0, 'server frames must be unmasked');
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

async function startRelayServer() {
  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, relay, port: server.address().port };
}

async function startEchoSocket() {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  return { echo, port: echo.address().port };
}

async function openRawWs(port) {
  const key = randomBytes(16).toString('base64');
  const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64');
  const socket = connect(port, '127.0.0.1');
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

  let handshakeBuf = Buffer.alloc(0);
  let upgraded = false;

  await new Promise((resolve, reject) => {
    const onError = err => reject(err);
    const onData = chunk => {
      if (upgraded) {
        for (const frame of decoder.push(chunk)) pushFrame(frame);
        return;
      }
      handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
      const idx = handshakeBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const headText = handshakeBuf.subarray(0, idx).toString('latin1');
      const rest = handshakeBuf.subarray(idx + 4);
      if (!headText.startsWith('HTTP/1.1 101')) {
        socket.removeListener('error', onError);
        return reject(new Error(`Unexpected handshake response: ${headText}`));
      }
      const match = headText.match(/Sec-WebSocket-Accept:\s*(\S+)/i);
      assert.equal(match?.[1], expectedAccept, 'Sec-WebSocket-Accept mismatch');
      upgraded = true;
      socket.removeListener('error', onError);
      if (rest.length > 0) {
        for (const frame of decoder.push(rest)) pushFrame(frame);
      }
      resolve();
    };
    socket.on('error', onError);
    socket.on('data', onData);
    socket.once('close', () => {
      closed = true;
      while (waiters.length) waiters.shift().reject(new Error('socket closed'));
    });
    socket.on('connect', () => {
      socket.write(
        'GET /udp HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${port}\r\n` +
        `Origin: http://127.0.0.1:${port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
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

test('relayAllowed enforces loopback and RFC 1918 IPv4 allow-list boundaries', () => {
  const allowed = [
    '127.0.0.0', '127.0.0.1', '127.0.0.255', '127.255.255.255',
    '10.0.0.0', '10.12.34.56', '10.255.255.255',
    '172.16.0.0', '172.16.0.1', '172.24.10.20', '172.31.255.255',
    '192.168.0.0', '192.168.1.1', '192.168.255.255',
  ];
  for (const ip of allowed) {
    assert.equal(relayAllowed(ip), true, `expected allowed: ${ip}`);
  }

  const disallowed = [
    '8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '11.0.0.1',
    '9.255.255.255', '126.255.255.255', '128.0.0.0',
    '172.15.255.255', '192.167.255.255',
    '0.0.0.0', '100.64.0.1', '169.254.1.1', '224.0.0.1', '255.255.255.255',
    '256.0.0.1', '-1.0.0.1', '127.0.0.256',
    '127.0.0', '127.0.0.1.1', '127.0.0.a', '127.0.0.1x', '::1', '',
    '127.0.0.1.0', '1.2.3', '1.2.3.4.5', '127.0.0.NaN',
  ];
  for (const ip of disallowed) {
    assert.equal(relayAllowed(ip), false, `expected disallowed: ${ip}`);
  }
});

test('FrameReader reassembles 1-byte-at-a-time frames across 7-bit, 16-bit, and 64-bit lengths', () => {
  const cases = [
    { name: 'empty 7-bit', payload: Buffer.alloc(0), mode: 7, mask: [0x00, 0x00, 0x00, 0x00] },
    { name: 'tiny 7-bit', payload: Buffer.from([0xde]), mode: 7, mask: [0xff, 0x00, 0xaa, 0x55] },
    { name: 'max 7-bit (125)', payload: patternBuffer(125, 3), mode: 7, mask: [1, 2, 3, 4] },
    { name: 'min 16-bit (126)', payload: patternBuffer(126, 7), mode: 16, mask: [0x12, 0x34, 0x56, 0x78] },
    { name: 'mid 16-bit (1024)', payload: patternBuffer(1024, 11), mode: 16, mask: [0xfe, 0xdc, 0xba, 0x98] },
    { name: 'non-minimal 64-bit (0)', payload: Buffer.alloc(0), mode: 64, mask: [9, 8, 7, 6] },
    { name: 'non-minimal 64-bit (42)', payload: patternBuffer(42, 19), mode: 64, mask: [0xaa, 0xbb, 0xcc, 0xdd] },
    { name: 'non-minimal 64-bit (300)', payload: patternBuffer(300, 23), mode: 64, mask: [0x0f, 0xf0, 0x55, 0xaa] },
  ];

  const reader = new FrameReader();
  for (const tc of cases) {
    const raw = makeClientFrame(tc.payload, { forceLen: tc.mode, mask: Buffer.from(tc.mask) });
    const frames = pushByteByByte(reader, raw);
    assert.equal(frames.length, 1, tc.name);
    assert.equal(frames[0].opcode, 2, tc.name);
    assert.deepEqual(frames[0].data, tc.payload, tc.name);
  }
});

test('FrameReader enforces 64-bit and fragmented MAX_DATAGRAM+6 size bounds', () => {
  // Exact max boundary via 16-bit and 64-bit encodings succeeds.
  const maxPayload = patternBuffer(MAX_FRAME_BYTES, 41);
  for (const mode of [16, 64]) {
    const reader = new FrameReader();
    const raw = makeClientFrame(maxPayload, { forceLen: mode, mask: Buffer.from([0x13, 0x57, 0x9b, 0xdf]) });
    const out = reader.push(raw);
    assert.equal(out.length, 1, `mode ${mode} max payload`);
    assert.deepEqual(out[0].data, maxPayload, `mode ${mode} max payload bytes`);
  }

  // 64-bit length encodings exceeding MAX_DATAGRAM + 6 throw 'frame'.
  for (const tooBig of [BigInt(MAX_FRAME_BYTES + 1), 0x100000000n, 0xffffffffffffffffn]) {
    const reader = new FrameReader();
    const ext = Buffer.alloc(8);
    ext.writeBigUInt64BE(tooBig, 0);
    const hdr = makeRawLengthHeader(2, true, 127, ext);
    // Partial header (< 10 bytes) waits cleanly without throwing.
    assert.deepEqual(reader.push(hdr.subarray(0, 9)), []);
    assert.throws(() => reader.push(hdr.subarray(9)), /frame/);
  }

  // Partial 16-bit header (< 4 bytes) waits cleanly.
  const partial16 = new FrameReader();
  const frame16 = makeClientFrame(patternBuffer(200, 5), { forceLen: 16 });
  assert.deepEqual(partial16.push(frame16.subarray(0, 1)), []);
  assert.deepEqual(partial16.push(frame16.subarray(1, 2)), []);
  assert.deepEqual(partial16.push(frame16.subarray(2, 3)), []);
  const done16 = partial16.push(frame16.subarray(3));
  assert.equal(done16.length, 1);
  assert.equal(done16[0].data.length, 200);

  // Fragmented sum === MAX_FRAME_BYTES succeeds; +1 throws 'frame'.
  const exactReader = new FrameReader();
  const partA = patternBuffer(40000, 1);
  const partB = patternBuffer(MAX_FRAME_BYTES - 40000, 2);
  assert.deepEqual(exactReader.push(makeClientFrame(partA, { fin: false, opcode: 2 })), []);
  const exactOut = exactReader.push(makeClientFrame(partB, { fin: true, opcode: 0 }));
  assert.equal(exactOut.length, 1);
  assert.deepEqual(exactOut[0].data, Buffer.concat([partA, partB]));

  const overReader = new FrameReader();
  assert.deepEqual(overReader.push(makeClientFrame(partA, { fin: false, opcode: 2 })), []);
  assert.throws(
    () => overReader.push(makeClientFrame(Buffer.alloc(MAX_FRAME_BYTES - 40000 + 1), { fin: true, opcode: 0 })),
    /frame/,
  );
});

test('FrameReader rejects unmasked frames and handles mask key edge cases', () => {
  // Unmasked 7-bit, 16-bit, 64-bit, and control frames must throw 'unmasked'.
  const unmaskedCases = [
    { name: '7-bit empty', buf: makeClientFrame(Buffer.alloc(0), { masked: false, forceLen: 7 }) },
    { name: '7-bit data', buf: makeClientFrame(Buffer.from('abc'), { masked: false, forceLen: 7 }) },
    { name: '16-bit data', buf: makeClientFrame(patternBuffer(126, 9), { masked: false, forceLen: 16 }) },
    { name: '64-bit valid len', buf: makeClientFrame(Buffer.from('xyz'), { masked: false, forceLen: 64 }) },
    { name: 'ping unmasked', buf: makeClientFrame(Buffer.from('p'), { opcode: 9, masked: false }) },
    { name: 'pong unmasked', buf: makeClientFrame(Buffer.from('q'), { opcode: 10, masked: false }) },
    { name: 'close unmasked', buf: makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8, masked: false }) },
  ];
  for (const tc of unmaskedCases) {
    const reader = new FrameReader();
    assert.throws(() => reader.push(tc.buf), /unmasked/, tc.name);
  }

  // Unmasked frame arriving immediately after a valid masked frame still throws.
  const combined = Buffer.concat([
    makeClientFrame(Buffer.from('ok')),
    makeClientFrame(Buffer.from('bad'), { masked: false }),
  ]);
  assert.throws(() => new FrameReader().push(combined), /unmasked/);

  // Zero, all-FF, and arbitrary masks across non-aligned lengths (0..13).
  const masks = [
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([0xde, 0xad, 0xbe, 0xef]),
  ];
  for (const mask of masks) {
    const reader = new FrameReader();
    for (let len = 0; len <= 13; len++) {
      const payload = patternBuffer(len, len + mask[0]);
      const out = reader.push(makeClientFrame(payload, { mask }));
      assert.equal(out.length, 1);
      assert.deepEqual(out[0].data, payload);
    }
  }
});

test('FrameReader emits ping, pong, and close interleaved inside fragmented messages', () => {
  const reader = new FrameReader();
  const frag1 = Buffer.from([1, 2, 3, 4, 5]);
  const frag2 = Buffer.from([6, 7, 8]);
  const frag3 = Buffer.from([9, 10, 11, 12]);
  const pingData = Buffer.from('ping-payload');
  const pongData = Buffer.from('pong-payload');
  const closeData = Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('normal')]);

  const stream = Buffer.concat([
    makeClientFrame(frag1, { fin: false, opcode: 2, mask: Buffer.from([1, 3, 5, 7]) }),
    makeClientFrame(pingData, { fin: true, opcode: 9, mask: Buffer.from([2, 4, 6, 8]) }),
    makeClientFrame(frag2, { fin: false, opcode: 0, mask: Buffer.from([9, 8, 7, 6]) }),
    makeClientFrame(pongData, { fin: true, opcode: 10, mask: Buffer.from([5, 5, 5, 5]) }),
    makeClientFrame(frag3, { fin: true, opcode: 0, mask: Buffer.from([0xaa, 0x55, 0xaa, 0x55]) }),
    makeClientFrame(closeData, { fin: true, opcode: 8, mask: Buffer.from([0x11, 0x22, 0x33, 0x44]) }),
  ]);

  const got = [];
  for (let i = 0; i < stream.length; i++) {
    got.push(...reader.push(stream.subarray(i, i + 1)));
  }

  assert.equal(got.length, 4);
  assert.deepEqual(got.map(f => f.opcode), [9, 10, 2, 8]);
  assert.deepEqual(got[0].data, pingData);
  assert.deepEqual(got[1].data, pongData);
  assert.deepEqual(got[2].data, Buffer.concat([frag1, frag2, frag3]));
  assert.deepEqual(got[3].data, closeData);
});

test('FrameReader deterministic PRNG fuzz round-trip with arbitrary chunk splits', () => {
  const rng = makePrng(0x5747_60);
  const expected = [];
  const chunks = [];
  const totalFrames = 120;

  for (let i = 0; i < totalFrames; i++) {
    const opcode = [2, 2, 2, 9, 10, 8][Math.floor(rng() * 6)];
    const mask = Buffer.from([rng() * 256, rng() * 256, rng() * 256, rng() * 256]);
    let len;
    let forceLen = null;
    if (opcode >= 8) {
      len = Math.floor(rng() * 126);
    } else {
      const bucket = rng();
      if (bucket < 0.45) len = Math.floor(rng() * 126);
      else if (bucket < 0.8) len = 126 + Math.floor(rng() * 1400);
      else { len = Math.floor(rng() * 512); forceLen = 64; }
    }
    let payload = patternBuffer(len, i * 13);
    if (opcode === 8) {
      if (payload.length === 1) payload = Buffer.alloc(0);
      else if (payload.length >= 2) {
        const validCodes = [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 3000, 4999];
        payload.writeUInt16BE(validCodes[i % validCodes.length], 0);
        for (let j = 2; j < payload.length; j++) payload[j] = 0x41 + ((j + i) % 26);
      }
    }
    expected.push({ opcode, data: payload });
    chunks.push(makeClientFrame(payload, { opcode, mask, forceLen }));
  }

  const wire = Buffer.concat(chunks);
  const reader = new FrameReader();
  const actual = [];
  let pos = 0;
  while (pos < wire.length) {
    const step = 1 + Math.floor(rng() * 37);
    actual.push(...reader.push(wire.subarray(pos, pos + step)));
    pos += step;
  }

  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.equal(actual[i].opcode, expected[i].opcode, `frame ${i} opcode`);
    assert.deepEqual(actual[i].data, expected[i].data, `frame ${i} payload`);
  }

  // Verify encodeFrame header encoding boundaries match RFC 6455.
  assert.equal(encodeFrame(Buffer.alloc(125))[1], 125);
  assert.equal(encodeFrame(Buffer.alloc(126))[1], 126);
  assert.equal(encodeFrame(Buffer.alloc(65535))[1], 126);
  assert.equal(encodeFrame(Buffer.alloc(65536))[1], 127);
  assert.equal(encodeFrame(Buffer.alloc(65536)).readBigUInt64BE(2), 65536n);
  assert.equal(encodeFrame(Buffer.from('ok'), 10)[0], 0x8a);
});

test('live relay handles control frames, 1-byte-at-a-time datagrams, and unmasked/oversized disconnects', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  const prefix = Buffer.from('R:');
  echo.on('message', (msg, rinfo) => {
    echo.send(Buffer.concat([prefix, msg]), rinfo.port, rinfo.address);
  });

  try {
    // 1. Ping/pong, interleaved ping inside fragmented 1-byte-at-a-time datagram, text frame, and close.
    const ws = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);

    const pingPayload = Buffer.from('hb-01');
    ws.socket.write(makeClientFrame(pingPayload, { opcode: 9 }));
    const pong1 = await ws.nextFrame();
    assert.equal(pong1.opcode, 10);
    assert.deepEqual(pong1.data, pingPayload);

    // Unsolicited pong and text frame are ignored without dropping packets.
    ws.socket.write(makeClientFrame(Buffer.from('ignored-pong'), { opcode: 10 }));
    ws.socket.write(makeClientFrame(Buffer.from('ignored-text'), { opcode: 1 }));

    // Fragmented datagram with interleaved ping fed 1 byte at a time.
    const udpPayload = patternBuffer(180, 77);
    const fullDatagram = Buffer.concat([addrHeader('127.0.0.1', echoPort), udpPayload]);
    const ping2Payload = Buffer.from('mid-frag');
    const fragWire = Buffer.concat([
      makeClientFrame(fullDatagram.subarray(0, 50), { fin: false, opcode: 2 }),
      makeClientFrame(ping2Payload, { fin: true, opcode: 9 }),
      makeClientFrame(fullDatagram.subarray(50), { fin: true, opcode: 0 }),
    ]);
    for (let i = 0; i < fragWire.length; i++) {
      ws.socket.write(fragWire.subarray(i, i + 1));
    }

    const gotFrames = [await ws.nextFrame(), await ws.nextFrame()];
    const pong2 = gotFrames.find(f => f.opcode === 10);
    const echoed = gotFrames.find(f => f.opcode === 2);
    assert.ok(pong2, 'expected interleaved pong');
    assert.ok(echoed, 'expected echoed binary datagram');
    assert.deepEqual(pong2.data, ping2Payload);
    assert.equal(echoed.data.subarray(0, 4).join('.'), '127.0.0.1');
    assert.equal(echoed.data.readUInt16BE(4), echoPort);
    assert.deepEqual(echoed.data.subarray(6), Buffer.concat([prefix, udpPayload]));

    // Close frame terminates session cleanly.
    ws.socket.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    // 2. Unmasked client frame disconnects cleanly without incrementing packetsIn/droppedPackets.
    const wsUnmasked = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    wsUnmasked.socket.write(makeClientFrame(Buffer.from([127, 0, 0, 1, 0, 80, 1]), { masked: false }));
    await wsUnmasked.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    // 3. Oversized 64-bit header disconnects cleanly.
    const wsHuge = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);
    const ext = Buffer.alloc(8);
    ext.writeBigUInt64BE(BigInt(MAX_FRAME_BYTES + 1), 0);
    wsHuge.socket.write(makeRawLengthHeader(2, true, 127, ext));
    await wsHuge.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: 1,
      packetsOut: 1,
      bytesIn: udpPayload.length,
      bytesOut: prefix.length + udpPayload.length,
      droppedPackets: 0,
      rejectedOrigins: 0,
    });
  } finally {
    echo.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('live relay drops disallowed public IPs, port 0, and truncated frames', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  try {
    const ws = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1);

    const disallowedIps = ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '11.0.0.1'];
    const zeroPortIps = ['127.0.0.1', '10.0.0.1', '192.168.1.1'];
    const truncatedLengths = [0, 1, 2, 3, 4, 5];

    const frames = [];
    for (const ip of disallowedIps) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader(ip, 44453), Buffer.from('blocked')])));
    }
    for (const ip of zeroPortIps) {
      frames.push(makeClientFrame(Buffer.concat([addrHeader(ip, 0), Buffer.from('port0')])));
    }
    for (const len of truncatedLengths) {
      frames.push(makeClientFrame(patternBuffer(len, 99), { opcode: 2 }));
    }

    const expectedDrops = disallowedIps.length + zeroPortIps.length + truncatedLengths.length;
    ws.socket.write(Buffer.concat(frames));

    await waitFor(() => relay.stats().droppedPackets === expectedDrops);

    // Session stays healthy after drops; relay a valid 0-byte payload and a normal payload.
    const validPayload = Buffer.from('after-drops');
    ws.socket.write(Buffer.concat([
      makeClientFrame(addrHeader('127.0.0.1', echoPort)),
      makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), validPayload])),
    ]));

    const replies = [await ws.nextFrame(), await ws.nextFrame()];
    const lengths = replies.map(r => r.data.subarray(6).length).sort((a, b) => a - b);
    assert.deepEqual(lengths, [0, validPayload.length]);
    assert.deepEqual(replies.find(r => r.data.length > 6).data.subarray(6), validPayload);

    ws.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    await ws.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: 2,
      packetsOut: 2,
      bytesIn: validPayload.length,
      bytesOut: validPayload.length,
      droppedPackets: expectedDrops,
      rejectedOrigins: 0,
    });
  } finally {
    echo.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('concurrent back-to-back datagrams preserve byte integrity and bytesIn/bytesOut accounting', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port } = await startRelayServer();
  const echoTag = Buffer.from('EC:');
  echo.on('message', (msg, rinfo) => {
    echo.send(Buffer.concat([echoTag, msg]), rinfo.port, rinfo.address);
  });

  const sessionCount = 4;
  const perSession = 16;
  const totalPackets = sessionCount * perSession;
  let expectedBytesIn = 0;
  let expectedBytesOut = 0;

  try {
    const clients = await Promise.all(Array.from({ length: sessionCount }, () => openRawWs(port)));
    await waitFor(() => relay.stats().activeSessions === sessionCount);

    const expectedById = new Map();
    const head = addrHeader('127.0.0.1', echoPort);

    const receiveAll = clients.map(async (client, sIdx) => {
      const seen = [];
      for (let i = 0; i < perSession; i++) {
        const frame = await client.nextFrame(5000);
        assert.equal(frame.opcode, 2);
        assert.equal(frame.data.subarray(0, 4).join('.'), '127.0.0.1');
        assert.equal(frame.data.readUInt16BE(4), echoPort);
        const body = frame.data.subarray(6);
        assert.deepEqual(body.subarray(0, echoTag.length), echoTag, `session ${sIdx} echo tag`);
        const inner = body.subarray(echoTag.length);
        const id = inner.readUInt32BE(0);
        assert.ok(expectedById.has(id), `unexpected sequence id ${id}`);
        assert.deepEqual(inner, expectedById.get(id), `payload mismatch for id ${id}`);
        seen.push(id);
      }
      return seen;
    });

    // Fire all 16 back-to-back datagrams per session in a single coalesced write.
    for (let s = 0; s < sessionCount; s++) {
      const wireFrames = [];
      for (let i = 0; i < perSession; i++) {
        const id = (s << 16) | i;
        const size = i === 0 ? 4 : i % 5 === 0 ? 126 : i % 7 === 0 ? 1400 : 12 + (i * 19);
        const payload = patternBuffer(size, id);
        payload.writeUInt32BE(id, 0);
        expectedById.set(id, payload);
        expectedBytesIn += payload.length;
        expectedBytesOut += echoTag.length + payload.length;
        const mask = Buffer.from([s + 1, i + 1, (s ^ i) + 3, 0xa5]);
        wireFrames.push(makeClientFrame(Buffer.concat([head, payload]), { mask }));
      }
      clients[s].socket.write(Buffer.concat(wireFrames));
    }

    const receivedLists = await Promise.all(receiveAll);
    const allIds = receivedLists.flat();
    assert.equal(allIds.length, totalPackets);
    assert.equal(new Set(allIds).size, totalPackets, 'duplicate or missing datagram id');

    for (const client of clients) {
      client.socket.write(makeClientFrame(Buffer.alloc(0), { opcode: 8 }));
    }
    await Promise.all(clients.map(c => c.waitClose()));
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: totalPackets,
      packetsOut: totalPackets,
      bytesIn: expectedBytesIn,
      bytesOut: expectedBytesOut,
      droppedPackets: 0,
      rejectedOrigins: 0,
    });
  } finally {
    echo.close();
    await new Promise(resolve => server.close(resolve));
  }
});
