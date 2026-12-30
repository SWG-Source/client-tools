import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { crc32 } from 'node:zlib';
import { GamePeer } from '../lib/game-peer.js';
import { LoginError, loginMessage } from '../lib/login.js';
import { LoginChannel, OP, ReliableSender, confirmation, decode, encode } from '../lib/udp.js';

function makeConfirm(code, seed = 0x11223344, crcBytes = 2, compressed = true, mtu = 496) {
  const pkt = Buffer.alloc(17);
  pkt.writeUInt16BE(OP.confirm, 0);
  pkt.writeUInt32BE(code >>> 0, 2);
  pkt.writeUInt32BE(seed >>> 0, 6);
  pkt[10] = crcBytes;
  pkt.writeUInt16BE(compressed ? 0x0104 : 0, 11);
  pkt.writeUInt32BE(mtu, 13);
  return pkt;
}

function makeServerWire(raw, session, { compressedFlag = 0, rawPayload } = {}) {
  const skip = raw[0] === 0 ? 2 : 1;
  const payload = rawPayload ?? raw.subarray(skip);
  const body = session.compressed
    ? Buffer.concat([raw.subarray(0, skip), payload, Buffer.of(compressedFlag)])
    : Buffer.from(raw);
  if (session.compressed) {
    let seed = session.seed >>> 0;
    let pos = skip;
    while (pos + 4 <= body.length) {
      const input = body.readUInt32LE(pos);
      const output = (input ^ seed) >>> 0;
      body.writeUInt32LE(output, pos);
      seed = output;
      pos += 4;
    }
    while (pos < body.length) body[pos++] ^= seed & 0xff;
  }
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body, session.initialCrc));
  return Buffer.concat([body, crc.subarray(4 - session.crcBytes)]);
}

function orderedPacket(op, stamp, payload = Buffer.alloc(0)) {
  const hdr = Buffer.of(0, op, 0, 0);
  hdr.writeUInt16BE(stamp & 0xffff, 2);
  return Buffer.concat([hdr, payload]);
}

function terminatePacket(code, reason = 6) {
  const pkt = Buffer.alloc(8);
  pkt[1] = OP.terminate;
  pkt.writeUInt32BE(code >>> 0, 2);
  pkt.writeUInt16BE(reason, 6);
  return pkt;
}

async function waitFor(fn, timeoutMs = 1500) {
  const deadline = performance.now() + timeoutMs;
  while (!fn()) {
    if (performance.now() >= deadline) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

test('RT-09-07: LoginChannel filters duplicate/stale/out-of-order packets on ops 26 and 27 independently', () => {
  const received = [];
  const ch = new LoginChannel(() => {}, msg => received.push(Buffer.from(msg)));

  // Truncated and empty-payload ordered packets are dropped cleanly without advancing state.
  ch.process(Buffer.of(0, 26));
  ch.process(Buffer.of(0, 26, 0));
  ch.process(orderedPacket(26, 10));
  ch.process(orderedPacket(27, 5));
  assert.deepEqual(received, []);

  // Channel 26 accepts first packet (stamp 0), then drops duplicate (0) and stale (65535), accepts newer (1).
  ch.process(orderedPacket(26, 0, Buffer.from('a0')));
  ch.process(orderedPacket(26, 0, Buffer.from('dup0')));
  ch.process(orderedPacket(26, 0xffff, Buffer.from('stale')));
  ch.process(orderedPacket(26, 1, Buffer.from('a1')));

  // Channel 27 maintains independent sequence state.
  ch.process(orderedPacket(27, 0xfffe, Buffer.from('b0')));
  ch.process(orderedPacket(27, 0xfffd, Buffer.from('b-stale')));
  ch.process(orderedPacket(27, 0x0002, Buffer.from('b1'))); // wraparound: diff = 4
  ch.process(orderedPacket(27, 0xfffe, Buffer.from('b-old'))); // diff = 0xfffc >= 30000
  ch.process(orderedPacket(27, 0x0002, Buffer.from('b-dup')));
  ch.process(orderedPacket(27, 0x0003, Buffer.from('b2')));

  // Boundary check: diff === 30000 rejected; diff === 29999 accepted.
  ch.process(orderedPacket(26, (1 + 30000) & 0xffff, Buffer.from('too-far')));
  ch.process(orderedPacket(26, (1 + 29999) & 0xffff, Buffer.from('edge-ok')));

  assert.deepEqual(
    received.map(b => b.toString()),
    ['a0', 'a1', 'b0', 'b1', 'b2', 'edge-ok'],
  );
});

test('RT-09-08: LoginChannel validates connectCode on OP.terminate when option is supplied', () => {
  const chDefault = new LoginChannel(() => {}, () => {});
  assert.throws(() => chDefault.process(terminatePacket(0x12345678)), { code: 'closed' });
  assert.throws(() => chDefault.process(Buffer.of(0, OP.terminate)), { code: 'closed' });

  const chChecked = new LoginChannel(() => {}, () => {}, () => {}, () => {}, { connectCode: 0xdeadbeef });
  // Truncated and wrong-code terminates must be ignored cleanly.
  chChecked.process(Buffer.of(0, OP.terminate));
  chChecked.process(Buffer.of(0, OP.terminate, 0xde, 0xad, 0xbe));
  chChecked.process(terminatePacket(0x12345678));
  chChecked.process(terminatePacket(0xdeadbeee));
  // Matching connectCode terminates cleanly.
  assert.throws(() => chChecked.process(terminatePacket(0xdeadbeef)), { code: 'closed' });
});

test('RT-09-12: ReliableSender.write() only rolls back when zero fragments were sent', () => {
  const session = confirmation(makeConfirm(0x12345678, 0x01020304, 2, false, 100), 0x12345678);

  // Case 1: Failure on very first fragment (sentCount === 0) rolls back cleanly.
  let calls = 0;
  const sender0 = new ReliableSender(session, () => {
    calls++;
    if (calls === 1) throw new Error('ENOBUFS');
  });
  assert.throws(() => sender0.write(Buffer.alloc(250, 0x11), 100), /ENOBUFS/);
  const retx0 = [];
  sender0.send = pkt => retx0.push(pkt);
  sender0.tick(5000);
  assert.equal(retx0.length, 0);
  const after0 = [];
  sender0.send = pkt => after0.push(pkt);
  sender0.write(Buffer.from('ok0'), 200);
  assert.equal(after0.length, 1);
  assert.equal(after0[0].readUInt16BE(2), 0);

  // Case 2: Failure on fragment 1 (sentCount === 1) MUST NOT roll back #next or delete pending entries.
  let attempt = 0;
  const sentOnWire = [];
  const sender1 = new ReliableSender(session, pkt => {
    attempt++;
    if (attempt === 2) throw new Error('EAGAIN');
    sentOnWire.push(pkt);
  });
  assert.throws(() => sender1.write(Buffer.alloc(250, 0xaa), 100), /EAGAIN/);
  assert.equal(sentOnWire.length, 1); // fragment 0 already hit the wire!
  assert.equal(sentOnWire[0].readUInt16BE(2), 0);

  // Subsequent write must advance past all 3 fragments (seq 3, never reusing seq 0).
  const nextWrite = [];
  sender1.send = pkt => nextWrite.push(pkt);
  sender1.write(Buffer.from('next'), 200);
  assert.equal(nextWrite.length, 1);
  assert.equal(nextWrite[0].readUInt16BE(2), 3);

  // Retransmit must retry the original 3 fragments (0, 1, 2) plus seq 3.
  const retx1 = [];
  sender1.send = pkt => retx1.push(pkt.readUInt16BE(2));
  sender1.tick(600);
  assert.deepEqual(retx1, [0, 1, 2, 3]);
});

test('RT-09-03: decode keeps throwing protocol error for direct callers while GamePeer survives corrupt packets', async t => {
  const session = confirmation(makeConfirm(0x11223344, 0x22334455, 2, true, 496), 0x11223344);
  const badZlib = makeServerWire(Buffer.from([0, OP.data, 0, 0]), session, {
    compressedFlag: 1,
    rawPayload: Buffer.from([0x78, 0x9c, 0xff, 0xff]),
  });
  assert.throws(() => decode(badZlib, session), err => err instanceof LoginError && err.code === 'protocol');
  const badFlag = makeServerWire(Buffer.from([0, OP.data, 0, 0]), session, {
    compressedFlag: 2,
    rawPayload: Buffer.from([1, 2, 3]),
  });
  assert.throws(() => decode(badFlag, session), err => err instanceof LoginError && err.code === 'protocol');

  const server = createSocket('udp4');
  server.bind(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { try { server.close(resolve); } catch { resolve(); } }));

  const received = [];
  const failures = [];
  let opened = false;
  let clientCode;
  let clientSession;
  let peer;

  server.on('message', (msg, rinfo) => {
    if (msg.length >= 10 && msg.readUInt16BE(0) === OP.connect) {
      clientCode = msg.readUInt32BE(6);
      const confirm = makeConfirm(clientCode, 0x33445566, 2, true, 496);
      clientSession = confirmation(confirm, clientCode);
      server.send(confirm, rinfo.port, rinfo.address);
      // Send: (1) corrupt zlib with valid CRC, (2) truncated OP.ack with valid CRC,
      // (3) oversized OP.unreachable (spoofed), (4) wrong-code OP.terminate, (5) valid data packet.
      const corruptZlib = makeServerWire(Buffer.from([0, OP.data, 0, 0]), clientSession, {
        compressedFlag: 1,
        rawPayload: Buffer.from([0x78, 0x9c, 0xff, 0xff]),
      });
      const corruptAck = encode(Buffer.of(0, OP.ack, 0), clientSession);
      const fakeUnreachable = Buffer.from([0, OP.unreachable, 0xaa, 0xbb]);
      const wrongTerminate = encode(terminatePacket((clientCode ^ 1) >>> 0), clientSession);
      const valid = encode(Buffer.concat([Buffer.of(0, OP.data, 0, 0), Buffer.from('alive')]), clientSession);
      setTimeout(() => {
        server.send(corruptZlib, rinfo.port, rinfo.address);
        server.send(corruptAck, rinfo.port, rinfo.address);
        server.send(fakeUnreachable, rinfo.port, rinfo.address);
        server.send(wrongTerminate, rinfo.port, rinfo.address);
        server.send(valid, rinfo.port, rinfo.address);
      }, 20);
    }
  });

  peer = new GamePeer(
    { host: '127.0.0.1', gamePort: server.address().port },
    {
      open: () => { opened = true; },
      receive: msg => received.push(Buffer.from(msg)),
      fail: err => failures.push(err),
    },
  );
  t.after(() => peer.close());

  await waitFor(() => opened && received.length === 1);
  assert.equal(failures.length, 0);
  assert.equal(received[0].toString(), 'alive');
});

test('RT-09-13 / RT-09-17: GamePeer handles synchronous connect() error and genuine 2-byte OP.unreachable', async t => {
  // Genuine 2-byte OP.unreachable closes session cleanly.
  const server = createSocket('udp4');
  server.bind(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { try { server.close(resolve); } catch { resolve(); } }));

  let opened = false;
  const failures = [];
  server.on('message', (msg, rinfo) => {
    if (msg.length >= 10 && msg.readUInt16BE(0) === OP.connect) {
      const code = msg.readUInt32BE(6);
      server.send(makeConfirm(code, 0x44556677, 2, false, 496), rinfo.port, rinfo.address);
      setTimeout(() => server.send(Buffer.of(0, OP.unreachable), rinfo.port, rinfo.address), 20);
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: server.address().port },
    {
      open: () => { opened = true; },
      receive: () => {},
      fail: err => failures.push(err),
    },
  );
  t.after(() => peer.close());
  await waitFor(() => opened && failures.length === 1);
  assert.equal(failures[0].code, 'closed');

  // Synchronous socket.connect() failure reports gameOffline without crashing or leaking.
  const { Socket } = await import('node:dgram');
  const origConnect = Socket.prototype.connect;
  let closed = false;
  const origClose = Socket.prototype.close;
  Socket.prototype.connect = function () { throw new Error('sync connect failure'); };
  Socket.prototype.close = function (...args) { closed = true; return origClose.apply(this, args); };
  t.after(() => {
    Socket.prototype.connect = origConnect;
    Socket.prototype.close = origClose;
  });

  const connectFailures = [];
  const badPeer = new GamePeer(
    { host: '127.0.0.1', gamePort: 44463 },
    { open: () => {}, receive: () => {}, fail: err => connectFailures.push(err) },
  );
  badPeer.close();
  assert.equal(connectFailures.length, 1);
  assert.equal(connectFailures[0].code, 'gameOffline');
  assert.equal(closed, true);
});

test('RT-09-03: GamePeer still forwards LoginError(protocol) thrown by receive() callback', async t => {
  const server = createSocket('udp4');
  server.bind(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { try { server.close(resolve); } catch { resolve(); } }));

  const failures = [];
  server.on('message', (msg, rinfo) => {
    if (msg.length >= 10 && msg.readUInt16BE(0) === OP.connect) {
      const code = msg.readUInt32BE(6);
      const confirm = makeConfirm(code, 0x55667788, 2, false, 496);
      const session = confirmation(confirm, code);
      server.send(confirm, rinfo.port, rinfo.address);
      const valid = encode(Buffer.concat([Buffer.of(0, OP.data, 0, 0), Buffer.from('bad-app')]), session);
      setTimeout(() => server.send(valid, rinfo.port, rinfo.address), 20);
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: server.address().port },
    {
      open: () => {},
      receive: () => { throw new LoginError('protocol'); },
      fail: err => failures.push(err),
    },
  );
  t.after(() => peer.close());
  await waitFor(() => failures.length === 1);
  assert.equal(failures[0].code, 'protocol');
});

test('RT-15-02: loginMessage sends memberCount 4 (no guid)', () => {
  const pkt = loginMessage({ username: 'pilot' });
  assert.equal(pkt.readUInt16LE(0), 4);
});
