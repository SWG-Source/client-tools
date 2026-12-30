import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { crc32 } from 'node:zlib';
import test from 'node:test';
import { GamePeer } from '../lib/game-peer.js';
import { OP, decode, encode } from '../lib/udp.js';

function makeSession({ seed = 0x12345678, crcBytes = 2, compressed = true, mtu = 496 } = {}) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(seed);
  return { seed, crcBytes, initialCrc: crc32(prefix), compressed, mtu };
}

function makeConfirm(code, session) {
  const pkt = Buffer.alloc(17);
  pkt.writeUInt16BE(OP.confirm, 0);
  pkt.writeUInt32BE(code, 2);
  pkt.writeUInt32BE(session.seed, 6);
  pkt[10] = session.crcBytes;
  pkt.writeUInt16BE(session.compressed ? 0x0104 : 0, 11);
  pkt.writeUInt32BE(session.mtu, 13);
  return pkt;
}

function makeReliableData(seq, payload) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16BE(OP.data, 0);
  hdr.writeUInt16BE(seq & 0xffff, 2);
  return Buffer.concat([hdr, payload]);
}

function makeAckAll(seq) {
  const pkt = Buffer.alloc(4);
  pkt.writeUInt16BE(OP.ackAll, 0);
  pkt.writeUInt16BE(seq & 0xffff, 2);
  return pkt;
}

async function mockServer(t) {
  const socket = createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  t.after(() => { try { socket.close(); } catch {} });
  return { socket, port: socket.address().port };
}

test('GamePeer rejects invalid targets and missing handlers', () => {
  const noop = () => {};
  for (const target of [null, undefined, {}, { host: '', gamePort: 44463 }, { host: '127.0.0.1', gamePort: 0 }]) {
    assert.throws(() => new GamePeer(target, { open: noop, receive: noop, fail: noop }), { code: 'galaxy' });
  }
  for (const handlers of [null, undefined, {}, { open: noop, receive: noop }]) {
    assert.throws(() => new GamePeer({ host: '127.0.0.1', gamePort: 44463 }, handlers), { code: 'invalidMessage' });
  }
});

test('GamePeer completes handshake, syncs clock, exchanges reliable data, ignores keepalive, and closes cleanly', async t => {
  const { socket: server, port } = await mockServer(t);
  const session = makeSession();
  const opened = Promise.withResolvers();
  const receivedMsg = Promise.withResolvers();
  const serverGotData = Promise.withResolvers();
  const serverGotReflect = Promise.withResolvers();
  const serverGotTerminate = Promise.withResolvers();
  const failures = [];
  let clientCode;
  let clientRinfo;
  let serverReflectToken;
  let serverReflectStamp;

  server.on('message', (packet, rinfo) => {
    if (!clientCode) {
      assert.equal(packet.length, 14);
      assert.equal(packet.readUInt16BE(0), OP.connect);
      clientCode = packet.readUInt32BE(6);
      clientRinfo = rinfo;
      // Wrong code and short packet must be ignored before confirmation.
      server.send(Buffer.from([0]), rinfo.port, rinfo.address);
      server.send(makeConfirm((clientCode ^ 1) >>> 0, session), rinfo.port, rinfo.address);
      // Real confirmation establishes session.
      server.send(makeConfirm(clientCode, session), rinfo.port, rinfo.address);
      return;
    }

    const plain = decode(packet, session);
    if (!plain) return;
    const op = plain.readUInt16BE(0);
    if (op === OP.clock && plain.length === 40) {
      const reply = Buffer.alloc(40);
      reply[1] = OP.reflect;
      plain.copy(reply, 2, 2, 4);
      reply.writeUInt32BE(50000, 4);
      server.send(encode(reply, session), rinfo.port, rinfo.address);
    } else if (op === OP.reflect && plain.length === 40) {
      serverReflectToken = plain.readUInt16BE(2);
      serverReflectStamp = plain.readUInt32BE(4);
      serverGotReflect.resolve();
    } else if (op === OP.data) {
      const seq = plain.readUInt16BE(2);
      server.send(encode(makeAckAll(seq), session), rinfo.port, rinfo.address);
      serverGotData.resolve(plain.subarray(4));
    } else if (op === OP.terminate) {
      assert.equal(plain.readUInt32BE(2), clientCode);
      serverGotTerminate.resolve();
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: port },
    {
      open: () => opened.resolve(),
      receive: msg => receivedMsg.resolve(Buffer.from(msg)),
      fail: err => failures.push(err),
    },
  );
  t.after(() => peer.close());

  // Before handshake, send() fails closed.
  assert.throws(() => peer.send(Buffer.of(1, 2, 3)), { code: 'closed' });

  await opened.promise;
  // Wait briefly for OP.clock -> OP.reflect exchange to populate stamp.
  const deadline = Date.now() + 2000;
  while (peer.stamp === undefined && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(typeof peer.stamp, 'number');
  assert.ok(peer.stamp > 0);

  // Non-Uint8Array payload is rejected after session open.
  assert.throws(() => peer.send('not-bytes'), { code: 'invalidMessage' });

  // Client -> server reliable send.
  const outbound = Buffer.from([0x01, 0x02, 0x03, 0x04, 0xaa]);
  peer.send(outbound);
  const echoed = await serverGotData.promise;
  assert.deepEqual(echoed, outbound);

  // Duplicate confirm and keepalive must not trigger receive() or fail().
  server.send(makeConfirm(clientCode, session), clientRinfo.port, clientRinfo.address);
  server.send(encode(Buffer.of(0, OP.keepAlive), session), clientRinfo.port, clientRinfo.address);

  // Corrupt CRC packet must be ignored silently.
  const bad = encode(makeReliableData(0, Buffer.from([0x55, 0x66])), session);
  bad[bad.length - 1] ^= 0xff;
  server.send(bad, clientRinfo.port, clientRinfo.address);

  // Server -> client OP.clock triggers OP.reflect reply.
  const serverClock = Buffer.alloc(40);
  serverClock[1] = OP.clock;
  serverClock.writeUInt16BE(0x1234, 2);
  server.send(encode(serverClock, session), clientRinfo.port, clientRinfo.address);
  await serverGotReflect.promise;
  assert.equal(serverReflectToken, 0x1234);
  assert.equal(typeof serverReflectStamp, 'number');

  // Server -> client reliable receive.
  const inbound = Buffer.from([0x09, 0x08, 0x07, 0x06]);
  server.send(encode(makeReliableData(0, inbound), session), clientRinfo.port, clientRinfo.address);
  assert.deepEqual(await receivedMsg.promise, inbound);

  // Close sends OP.terminate, is idempotent, and rejects further sends.
  peer.close();
  await serverGotTerminate.promise;
  assert.doesNotThrow(() => peer.close());
  assert.throws(() => peer.send(Buffer.of(1)), { code: 'closed' });
  assert.deepEqual(failures, []);
});

test('GamePeer reports closed on OP.unreachable and suppresses callbacks after close', async t => {
  const { socket: server, port } = await mockServer(t);
  const session = makeSession({ compressed: false, crcBytes: 2 });
  const opened = Promise.withResolvers();
  const failed = Promise.withResolvers();
  let clientRinfo;

  server.on('message', (packet, rinfo) => {
    if (!clientRinfo && packet.length === 14 && packet.readUInt16BE(0) === OP.connect) {
      clientRinfo = rinfo;
      server.send(makeConfirm(packet.readUInt32BE(6), session), rinfo.port, rinfo.address);
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: port },
    {
      open: () => opened.resolve(),
      receive: () => assert.fail('unexpected message'),
      fail: err => failed.resolve(err),
    },
  );
  t.after(() => peer.close());

  await opened.promise;
  const unreach = Buffer.alloc(2);
  unreach.writeUInt16BE(OP.unreachable, 0);
  server.send(unreach, clientRinfo.port, clientRinfo.address);

  const err = await failed.promise;
  assert.equal(err.code, 'closed');
  peer.close();
});

test('GamePeer reports protocol error on malformed OP.confirm', async t => {
  const { socket: server, port } = await mockServer(t);
  const failed = Promise.withResolvers();

  server.on('message', (packet, rinfo) => {
    if (packet.length === 14 && packet.readUInt16BE(0) === OP.connect) {
      const badConfirm = makeConfirm(packet.readUInt32BE(6), makeSession({ crcBytes: 9 }));
      server.send(badConfirm, rinfo.port, rinfo.address);
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: port },
    {
      open: () => assert.fail('must not open on invalid confirm'),
      receive: () => assert.fail('unexpected message'),
      fail: err => failed.resolve(err),
    },
  );
  t.after(() => peer.close());

  const err = await failed.promise;
  assert.equal(err.code, 'protocol');
});

test('GamePeer reports closed on server OP.terminate', async t => {
  const { socket: server, port } = await mockServer(t);
  const session = makeSession({ compressed: false, crcBytes: 2 });
  const opened = Promise.withResolvers();
  const failed = Promise.withResolvers();
  let clientCode;
  let clientRinfo;

  server.on('message', (packet, rinfo) => {
    if (!clientRinfo && packet.length === 14 && packet.readUInt16BE(0) === OP.connect) {
      clientCode = packet.readUInt32BE(6);
      clientRinfo = rinfo;
      server.send(makeConfirm(clientCode, session), rinfo.port, rinfo.address);
    }
  });

  const peer = new GamePeer(
    { host: '127.0.0.1', gamePort: port },
    {
      open: () => opened.resolve(),
      receive: () => assert.fail('unexpected message'),
      fail: err => failed.resolve(err),
    },
  );
  t.after(() => peer.close());

  await opened.promise;
  const term = Buffer.alloc(8);
  term.writeUInt16BE(OP.terminate, 0);
  term.writeUInt32BE(clientCode, 2);
  server.send(encode(term, session), clientRinfo.port, clientRinfo.address);

  const err = await failed.promise;
  assert.equal(err.code, 'closed');
});
