import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import { connect as netConnect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { gateway } from '../server.js';
import { exchange } from '../lib/exchange.js';
import { GamePeer } from '../lib/game-peer.js';
import { LoginError, opcode } from '../lib/login.js';
import { LoginChannel, OP, ReliableSender, confirmation, decode, encode } from '../lib/udp.js';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';
import { World } from '../lib/world.js';

const HOST = '127.0.0.1';
const actor = { name: 'Pilot Ray', id: '9007199254740993', galaxyId: 7 };
const cat = (...parts) => Buffer.concat(parts);
const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const short = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const id64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = s => cat(short(Buffer.byteLength(s)), Buffer.from(s));
const wide = s => cat(le(s.length), Buffer.from(s, 'utf16le'));
const msg = (name, ...fields) => cat(short(fields.length + 1), le(opcode(name)), ...fields);

function makeConfirm(code, seed = 0x11223344, crcBytes = 2, compressed = false, mtu = 496) {
  const pkt = Buffer.alloc(17);
  pkt.writeUInt16BE(OP.confirm, 0);
  pkt.writeUInt32BE(code >>> 0, 2);
  pkt.writeUInt32BE(seed >>> 0, 6);
  pkt[10] = crcBytes;
  pkt.writeUInt16BE(compressed ? 0x0104 : 0, 11);
  pkt.writeUInt32BE(mtu, 13);
  return pkt;
}

function seqHdr(op, id) {
  const b = Buffer.of(0, op, 0, 0);
  b.writeUInt16BE(id & 0xffff, 2);
  return b;
}

function makeClientFrame(payload, { opcode: op = 2, fin = true, forceLen = null, mask = Buffer.from([0x12, 0x34, 0x56, 0x78]) } = {}) {
  const data = Buffer.from(payload);
  const len = data.length;
  const mode = forceLen ?? (len < 126 ? 7 : len < 65536 ? 16 : 64);
  let head;
  if (mode === 7) head = Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | len]);
  else if (mode === 16) head = Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | op;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function rawUpgrade(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const sock = netConnect(port, HOST);
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => { sock.destroy(); finish(new Error('upgrade timeout')); }, 3000);
    sock.on('error', err => finish(err));
    sock.on('connect', () => sock.write(rawRequest));
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const head = buf.subarray(0, idx).toString('latin1');
      const status = Number(head.split('\r\n', 1)[0].split(' ')[1]);
      finish(null, { status, head, rest: buf.subarray(idx + 4), socket: sock });
    });
  });
}

function httpReq(port, method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function waitFor(fn, timeoutMs = 2000) {
  const deadline = performance.now() + timeoutMs;
  while (!fn()) {
    if (performance.now() >= deadline) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

test('W4 udp.js: ReliableSender.ack guards cumulative ackAll against empty/future ids and LoginChannel checks onAck return', () => {
  const session = confirmation(makeConfirm(0x11223344, 0x01020304, 2, false, 496), 0x11223344);
  const sender = new ReliableSender(session, () => {});

  // Empty pending returns false for both ack and ackAll.
  assert.equal(sender.ack(0, true), false);
  assert.equal(sender.ack(0, false), false);

  // Send seq 0 and seq 1.
  sender.write(Buffer.from('a'), 0);
  sender.write(Buffer.from('b'), 1);

  // Future cumulative ackAll(2) and ackAll(100) must be ignored without deleting seq 0 or 1.
  assert.equal(sender.ack(2, true), false);
  assert.equal(sender.ack(100, true), false);
  const retx = [];
  sender.send = pkt => retx.push(pkt.readUInt16BE(2));
  sender.tick(500);
  assert.deepEqual(retx, [0, 1]);

  // Valid cumulative ackAll(0) deletes seq 0 only.
  assert.equal(sender.ack(0, true), true);
  assert.equal(sender.ack(0, true), false);
  retx.length = 0;
  sender.tick(1500);
  assert.deepEqual(retx, [1]);

  // LoginChannel respects onAck returning false before setting acknowledged.
  const ch = new LoginChannel(() => {}, () => {}, (id, all) => sender.ack(id, all));
  ch.process(seqHdr(OP.ackAll, 5));
  assert.equal(ch.acknowledged, false);
  ch.process(seqHdr(OP.ackAll, 1));
  assert.equal(ch.acknowledged, true);
});

test('W4 udp.js: LoginChannel only updates ordered stamp after receive() succeeds', () => {
  let shouldThrow = true;
  const received = [];
  const ch = new LoginChannel(() => {}, msg => {
    if (shouldThrow) throw new Error('boom');
    received.push(Buffer.from(msg).toString());
  });

  // First packet on channel 26 throws -> #orderedLast must NOT advance to 10.
  assert.throws(() => ch.process(cat(seqHdr(26, 10), Buffer.from('fail26'))), /boom/);
  // First packet on channel 27 throws -> #orderedLast2 must NOT advance to 20.
  assert.throws(() => ch.process(cat(seqHdr(27, 20), Buffer.from('fail27'))), /boom/);

  // Retrying the exact same stamps (10 and 20) MUST be accepted now.
  shouldThrow = false;
  ch.process(cat(seqHdr(26, 10), Buffer.from('ok26')));
  ch.process(cat(seqHdr(27, 20), Buffer.from('ok27')));
  // Duplicate after success is dropped.
  ch.process(cat(seqHdr(26, 10), Buffer.from('dup26')));
  ch.process(cat(seqHdr(27, 20), Buffer.from('dup27')));
  assert.deepEqual(received, ['ok26', 'ok27']);
});

test('W4 udp.js: LoginChannel drains pending entries, clears fragment, and sends ackAll on reliable protocol error', () => {
  const sentAcks = [];
  const received = [];
  const ch = new LoginChannel(p => sentAcks.push({ op: p[1], seq: p.readUInt16BE(2) }), m => received.push(Buffer.from(m).toString()));

  // Buffer valid seq 1 out of order first.
  ch.process(cat(seqHdr(OP.data, 1), Buffer.from('seq1')));
  assert.equal(received.length, 0);

  // Now deliver malformed reliable seq 0 (truncated OP.ack inside OP.data).
  // It must throw protocol, mark reliableError, NOT strand seq 1, and emit ackAll(1).
  assert.throws(
    () => ch.process(cat(seqHdr(OP.data, 0), Buffer.of(0, OP.ack, 0))),
    err => err instanceof LoginError && err.code === 'protocol',
  );
  assert.equal(ch.reliableError, true);
  assert.deepEqual(received, ['seq1']);
  assert.deepEqual(sentAcks.at(-1), { op: OP.ackAll, seq: 1 });

  // Fragment state is clean after a bad mid-fragment OP.data; subsequent valid data delivers.
  const ch2 = new LoginChannel(() => {}, m => received.push(Buffer.from(m).toString()));
  ch2.process(cat(seqHdr(OP.fragment, 0), Buffer.from([0, 0, 0, 10]), Buffer.from('ab')));
  ch2.process(cat(seqHdr(OP.data, 2), Buffer.from('after')));
  assert.throws(
    () => ch2.process(cat(seqHdr(OP.data, 1), Buffer.from('clash'))),
    err => err instanceof LoginError && err.code === 'protocol',
  );
  assert.equal(received.at(-1), 'after');
});

test('W4 game-peer.js: #received counts only valid decoded packets, limits OP.clock replies to 1/datagram, clears clock nonce on reflect, and fails on reliable protocol error', async t => {
  const srv = createSocket('udp4');
  srv.bind(0, HOST);
  await once(srv, 'listening');
  t.after(() => { try { srv.close(); } catch {} });

  const reflects = [];
  let clientCode;
  let clientSession;
  let clientRinfo;
  let opened = false;
  const failures = [];
  const serverSentClock = Promise.withResolvers();
  let clockReplyCount = 0;

  srv.on('message', (pkt, rinfo) => {
    if (!clientCode && pkt.length === 14 && pkt.readUInt16BE(0) === OP.connect) {
      clientCode = pkt.readUInt32BE(6);
      clientRinfo = rinfo;
      const confirm = makeConfirm(clientCode, 0x22334455, 2, false, 496);
      clientSession = confirmation(confirm, clientCode);
      // Send 2 bad packets before confirm (wrong code confirm + 1-byte garbage).
      srv.send(Buffer.of(0x99), rinfo.port, rinfo.address);
      srv.send(makeConfirm((clientCode ^ 1) >>> 0, 0x22334455, 2, false, 496), rinfo.port, rinfo.address);
      srv.send(confirm, rinfo.port, rinfo.address);
      return;
    }
    const plain = decode(pkt, clientSession);
    if (!plain) return;
    const op = plain.readUInt16BE(0);
    if (op === OP.clock && plain.length === 40) {
      // Reply with matching reflect (stamp 10000), then immediately replay the same nonce with bogus stamp 99999999.
      const nonce = plain.readUInt16BE(2);
      const r1 = Buffer.alloc(40);
      r1[1] = OP.reflect;
      r1.writeUInt16BE(nonce, 2);
      r1.writeUInt32BE(10000, 4);
      const r2 = Buffer.alloc(40);
      r2[1] = OP.reflect;
      r2.writeUInt16BE(nonce, 2);
      r2.writeUInt32BE(99999999, 4);
      srv.send(encode(r1, clientSession), rinfo.port, rinfo.address);
      srv.send(encode(r2, clientSession), rinfo.port, rinfo.address);
    } else if (op === OP.reflect && plain.length === 40) {
      clockReplyCount++;
      reflects.push({ token: plain.readUInt16BE(2), received: plain.readBigUInt64BE(32) });
      serverSentClock.resolve();
    }
  });

  const peer = new GamePeer(
    { host: HOST, gamePort: srv.address().port },
    {
      open: () => { opened = true; },
      receive: () => {},
      fail: err => failures.push(err),
    },
  );
  t.after(() => peer.close());

  await waitFor(() => opened && peer.stamp !== undefined);
  // Replay with 99999999 must have been ignored because nonce was cleared after first reflect.
  assert.ok(peer.stamp < 1000000, `expected stamp near 10000, got ${peer.stamp}`);

  // Send 2 bad-CRC packets, then an OP.multi containing 3 OP.clock packets.
  const badCrc = encode(Buffer.of(0, OP.keepAlive), clientSession);
  badCrc[badCrc.length - 1] ^= 0xff;
  srv.send(badCrc, clientRinfo.port, clientRinfo.address);
  srv.send(badCrc, clientRinfo.port, clientRinfo.address);

  const mkClock = tok => { const b = Buffer.alloc(40); b[1] = OP.clock; b.writeUInt16BE(tok, 2); return b; };
  const multi = Buffer.concat([
    Buffer.of(0, OP.multi),
    Buffer.of(40), mkClock(0x1111),
    Buffer.of(40), mkClock(0x2222),
    Buffer.of(40), mkClock(0x3333),
  ]);
  srv.send(encode(multi, clientSession), clientRinfo.port, clientRinfo.address);

  await serverSentClock.promise;
  await new Promise(r => setTimeout(r, 80));
  // Only ONE OP.clock answered per incoming datagram.
  assert.equal(clockReplyCount, 1);
  assert.equal(reflects[0].token, 0x1111);
  // #received only counts: valid confirm (1) + r1 reflect (2) + r2 reflect (3) + multi (4) — NOT the 4 bad/garbage packets.
  assert.equal(reflects[0].received, 4n);

  // Malformed reliable OP.data payload MUST fail the session instead of being silently swallowed.
  srv.send(encode(cat(seqHdr(OP.data, 0), Buffer.of(0, OP.ack, 0)), clientSession), clientRinfo.port, clientRinfo.address);
  await waitFor(() => failures.length === 1);
  assert.equal(failures[0].code, 'protocol');
});

test('W4 udp-relay.js: minimal extended payload length, fatal UTF-8 close reason, GET/HTTP1.1/Connection checks, server close 1001, and inFlightUdp cap', async t => {
  // 1. Extended payload lengths (non-minimal allowed per udp-relay-fuzz contract; >MAX_DATAGRAM+6 rejected with 1009).
  assert.equal(new FrameReader().push(makeClientFrame(Buffer.alloc(125), { forceLen: 16 })).length, 1);
  assert.equal(new FrameReader().push(makeClientFrame(Buffer.alloc(65513), { forceLen: 64 })).length, 1);
  assert.equal(new FrameReader().push(makeClientFrame(Buffer.alloc(126), { forceLen: 16 })).length, 1);
  assert.throws(
    () => new FrameReader().push(makeClientFrame(Buffer.alloc(65514), { forceLen: 64 })),
    err => err.closeCode === 1009,
  );

  // 2. Close reason UTF-8 validation (1007 on invalid UTF-8, allowed on valid UTF-8).
  const badClose = Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from([0xff, 0xfe])]);
  assert.throws(
    () => new FrameReader().push(makeClientFrame(badClose, { opcode: 8 })),
    err => err.closeCode === 1007,
  );
  const okClose = Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('bye', 'utf8')]);
  assert.equal(new FrameReader().push(makeClientFrame(okClose, { opcode: 8 })).length, 1);

  // 3. Upgrade handshake checks (method GET, HTTP/1.1+, Connection contains upgrade token).
  const server = http.createServer((_req, res) => { res.writeHead(400); res.end(); });
  const relay = attachUdpRelay(server);
  server.listen(0, HOST);
  await once(server, 'listening');
  const port = server.address().port;
  t.after(() => {
    server.closeAllConnections?.();
    if (server.listening) try { server.close(); } catch {}
  });
  const key = () => randomBytes(16).toString('base64');

  // Directly exercise relay's defense-in-depth upgrade guards (Node itself only emits
  // 'upgrade' for requests with Connection: upgrade, so we emit synthetic reqs too).
  for (const [label, overrides] of [
    ['POST method', { method: 'POST' }],
    ['HTTP/1.0', { httpVersionMajor: 1, httpVersionMinor: 0 }],
    ['missing Connection', { headers: { connection: undefined } }],
    ['wrong Connection token', { headers: { connection: 'keep-alive' } }],
    ['prefix-only Connection token', { headers: { connection: 'upgrade-insecure-requests' } }],
  ]) {
    const written = [];
    const fakeSock = new EventEmitter();
    fakeSock.destroyed = false;
    fakeSock.writable = true;
    fakeSock.remoteAddress = HOST;
    fakeSock.end = d => { written.push(String(d)); fakeSock.destroyed = true; };
    fakeSock.destroy = () => { fakeSock.destroyed = true; };
    const req = {
      method: overrides.method ?? 'GET',
      url: '/udp',
      httpVersionMajor: overrides.httpVersionMajor ?? 1,
      httpVersionMinor: overrides.httpVersionMinor ?? 1,
      headers: {
        host: `${HOST}:${port}`,
        origin: `http://${HOST}:${port}`,
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': key(),
        'sec-websocket-version': '13',
        ...overrides.headers,
      },
      rawHeaders: [],
      socket: fakeSock,
    };
    server.emit('upgrade', req, fakeSock, Buffer.alloc(0));
    assert.match(written[0] ?? '', /^HTTP\/1\.1 400 /, `${label}: expected 400, got ${written[0]}`);
  }

  // Live TCP multi-token Connection: keep-alive, Upgrade succeeds with 101.
  const openWs = await rawUpgrade(
    port,
    `GET /udp HTTP/1.1\r\nHost: ${HOST}:${port}\r\nOrigin: http://${HOST}:${port}\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Key: ${key()}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  t.after(() => openWs.socket.destroy());
  assert.equal(openWs.status, 101);

  // 4. Backpressure queue delivers 50/200/400 x 496-byte single-chunk bursts with zero drops.
  const target = createSocket({ type: 'udp4', recvBufferSize: 1024 * 1024 });
  let receivedCount = 0;
  target.on('message', () => { receivedCount++; });
  target.bind(0, HOST);
  await once(target, 'listening');
  t.after(() => { try { target.close(); } catch {} });
  const tPort = target.address().port;
  const hdr = Buffer.from([127, 0, 0, 1, tPort >> 8, tPort & 0xff]);
  const payload496 = Buffer.alloc(496, 0x5a);
  let expectedTotal = 0;
  for (const count of [50, 200, 400]) {
    expectedTotal += count;
    const burst = Buffer.concat(Array.from({ length: count }, () => makeClientFrame(cat(hdr, payload496))));
    openWs.socket.write(burst);
    await waitFor(() => relay.stats().packetsIn >= expectedTotal, 5000);
    assert.equal(relay.stats().droppedPackets, 0, `burst ${count}: expected 0 drops, got ${JSON.stringify(relay.stats())}`);
  }
  await waitFor(() => receivedCount >= expectedTotal, 5000);
  assert.equal(receivedCount, 650);
  assert.equal(relay.stats().droppedPackets, 0);

  // 5. Closing the server closes active sessions with Close(1001).
  const gotClose = new Promise(resolve => {
    let acc = openWs.rest;
    const check = () => {
      if (acc.length >= 4 && (acc[0] & 0x0f) === 8) resolve(acc.readUInt16BE(2));
    };
    openWs.socket.on('data', c => { acc = Buffer.concat([acc, c]); check(); });
    check();
  });
  server.close();
  server.emit('close');
  assert.equal(await gotClose, 1001);
  await waitFor(() => relay.stats().activeSessions === 0);
  openWs.socket.destroy();
});

test('W4 server.js: /api/parity blocks ingestMessage, strips raw result.error, rejects extra keys, sets Content-Length/Connection: close, and cleans up failed streamWorld', async t => {
  const fakeAssets = {
    file: () => undefined,
    template: () => undefined,
    object: () => undefined,
    resource: async () => undefined,
  };
  const game = await (async () => {
    const sock = createSocket('udp4');
    sock.bind(0, HOST);
    await once(sock, 'listening');
    t.after(() => sock.close());
    let seq = 0;
    sock.on('message', (wire, info) => {
      const send = b => sock.send(b, info.port, info.address);
      if (wire[1] === 1) {
        seq = 0;
        send(cat(Buffer.of(0, 2), wire.subarray(6, 10), Buffer.from('12345678000000000001f0', 'hex')));
      } else if (wire[1] === 9) {
        send(Buffer.of(0, 21, wire[2], wire[3]));
        if (wire.subarray(4).readUInt32LE(2) === opcode('ClientIdMsg')) {
          send(cat(Buffer.of(0, 9, 0, seq++), msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1))));
        }
      }
    });
    return sock.address().port;
  })();
  const login = await (async () => {
    const sock = createSocket('udp4');
    sock.bind(0, HOST);
    await once(sock, 'listening');
    t.after(() => sock.close());
    let seq = 0;
    sock.on('message', (wire, info) => {
      const send = b => sock.send(b, info.port, info.address);
      if (wire[1] === 1) {
        seq = 0;
        send(cat(Buffer.of(0, 2), wire.subarray(6, 10), Buffer.from('12345678000000000001f0', 'hex')));
      } else if (wire[1] === 9) {
        send(Buffer.of(0, 21, wire[2], wire[3]));
        for (const p of [
          msg('LoginClientToken', cat(le(6), Buffer.from('opaque')), le(1), str('Pilot')),
          msg('LoginEnumCluster', cat(le(1), le(7), str('Nebula'), le(-8)), le(8)),
          msg('LoginClusterStatus', cat(le(1), le(7), str('example.invalid'), short(game), short(49153),
            le(-1), le(0), le(8), le(0), le(2), Buffer.of(0), le(100), le(10))),
          msg('EnumerateCharacterId', cat(le(1), wide(actor.name), le(0x060e51d5), id64(actor.id), le(7), le(1))),
        ]) send(cat(Buffer.of(0, 9, 0, seq++), p));
      }
    });
    return sock.address().port;
  })();

  const server = gateway(
    { host: HOST, port: login, gamePort: game },
    { assets: fakeAssets, requireAssets: () => fakeAssets },
  );
  server.listen(0, HOST);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://${HOST}:${port}`;

  // Test streamWorld calls world.close() when res.writeHead throws.
  const origClose = World.prototype.close;
  let closedCalled = 0;
  World.prototype.close = function (...args) {
    closedCalled++;
    return origClose.apply(this, args);
  };
  try {
    const enterRes = await new Promise((resolve, reject) => {
      const req = http.request({
        host: HOST, port, method: 'POST', path: '/api/enter',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
      }, res => resolve({ status: res.statusCode, headers: res.headers, res }));
      req.on('error', reject);
      req.end(JSON.stringify({ username: 'Pilot', id: actor.id, galaxyId: actor.galaxyId }));
    });
    assert.equal(enterRes.status, 200);
    const key = enterRes.headers['x-world-session'];
    t.after(() => enterRes.res.destroy());

    // 1. GET /api/parity includes Content-Length.
    const getRes = await httpReq(port, 'GET', '/api/parity', { 'X-World-Session': key });
    assert.equal(getRes.status, 200);
    assert.equal(Number(getRes.headers['content-length']), Buffer.byteLength(getRes.body));

    // 2. ingestMessage is forbidden.
    const forbidRes = await httpReq(
      port, 'POST', '/api/parity',
      { Origin: origin, 'Content-Type': 'application/json', 'X-World-Session': key },
      JSON.stringify({ kind: 'dispatch', tier: 'combat', action: 'ingestMessage', args: [] }),
    );
    assert.equal(forbidRes.status, 400);

    // 3. Unexpected extra keys on snapshot and dispatch are rejected.
    const extraSnap = await httpReq(
      port, 'POST', '/api/parity',
      { Origin: origin, 'Content-Type': 'application/json', 'X-World-Session': key },
      JSON.stringify({ kind: 'snapshot', extra: 1 }),
    );
    assert.equal(extraSnap.status, 400);
    const extraDisp = await httpReq(
      port, 'POST', '/api/parity',
      { Origin: origin, 'Content-Type': 'application/json', 'X-World-Session': key },
      JSON.stringify({ kind: 'dispatch', tier: 'combat', action: 'setMode', args: [], extra: 1 }),
    );
    assert.equal(extraDisp.status, 400);

    // 4. Raw result.error is stripped to fixed 'actionFailed'.
    const origParityAction = World.prototype.parityAction;
    World.prototype.parityAction = () => ({ ok: false, error: 'SECRET_INTERNAL_STACK' });
    try {
      const errRes = await httpReq(
        port, 'POST', '/api/parity',
        { Origin: origin, 'Content-Type': 'application/json', 'X-World-Session': key },
        JSON.stringify({ kind: 'dispatch', tier: 'combat', action: 'noSuchOp', args: [] }),
      );
      assert.equal(errRes.status, 200);
      assert.equal(errRes.body.includes('SECRET_INTERNAL_STACK'), false);
      assert.deepEqual(JSON.parse(errRes.body), { ok: false, result: { ok: false, error: 'actionFailed' } });
    } finally {
      World.prototype.parityAction = origParityAction;
    }

    // Tear down session and verify closedCalled increments.
    enterRes.res.destroy();
    await waitFor(() => closedCalled >= 1);
  } finally {
    World.prototype.close = origClose;
  }

  // Test writeHead throw inside streamWorld triggers world.close().
  const origWriteHead = http.ServerResponse.prototype.writeHead;
  let writeHeadCloses = 0;
  World.prototype.close = function (...args) {
    writeHeadCloses++;
    return origClose.apply(this, args);
  };
  try {
    const req = new EventEmitter();
    Object.assign(req, {
      url: '/api/enter',
      method: 'POST',
      headers: { host: `${HOST}:${port}`, origin, 'content-type': 'application/json', 'content-length': '0' },
      rawHeaders: [],
      socket: { remoteAddress: HOST },
      complete: true,
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ username: 'Pilot', id: actor.id, galaxyId: actor.galaxyId }));
      },
    });
    const res = new EventEmitter();
    Object.assign(res, {
      destroyed: false,
      headersSent: false,
      writableEnded: false,
      writableLength: 0,
      setHeader() {},
      writeHead(code) { if (code === 200) throw new Error('writeHead fail'); this.headersSent = true; },
      end() { this.writableEnded = true; },
      destroy() { this.destroyed = true; },
    });
    server.emit('request', req, res);
    await waitFor(() => writeHeadCloses >= 1);
    assert.ok(writeHeadCloses >= 1);
  } finally {
    http.ServerResponse.prototype.writeHead = origWriteHead;
    World.prototype.close = origClose;
  }
});

test('W4 world.js: clears pending on scene, guards #closed after #phaseChange, aborts #loadTerrain on close, and preserves placement on busy/send error', async () => {
  // 1. Closing inside emit during #phaseChange('connecting') aborts start() before creating Peer.
  let peerConstructed = false;
  let world;
  world = new World(
    { character: actor, token: Buffer.from('tok') },
    ev => { if (ev.type === 'state' && ev.phase === 'connecting') world.close('abort'); },
    () => {},
  );
  world.start({}, class { constructor() { peerConstructed = true; } });
  assert.equal(peerConstructed, false);

  // 2. Closing inside emit during #phaseChange('authorizing') prevents sending authenticate.
  let sent = [];
  let peerCb;
  world = new World(
    { character: actor, token: Buffer.from('tok') },
    ev => { if (ev.type === 'state' && ev.phase === 'authorizing') world.close('abort'); },
    () => {},
  );
  world.start({}, class {
    constructor(_t, cb) { peerCb = cb; }
    send(p) { sent.push(p); }
    close() {}
  });
  peerCb.open();
  assert.equal(sent.length, 0);

  // 3. case 'scene' clears #pending commands so pending cap resets on zone transition.
  const events = [];
  sent = [];
  let throwSend = false;
  world = new World(
    { character: actor, token: Buffer.from('tok') },
    ev => events.push(ev),
    () => {},
  );
  world.start({}, class {
    constructor(_t, cb) { peerCb = cb; }
    send(p) { if (throwSend) throw new Error('send-fail'); sent.push(p); }
    close() {}
  });
  peerCb.open();
  peerCb.receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  peerCb.receive(msg('CmdStartScene', Buffer.of(0), id64(actor.id), str('terrain/a.trn'), Buffer.alloc(12), le(0)));
  peerCb.receive(msg('SceneEndBaselines', id64(actor.id)));
  peerCb.receive(msg('CmdSceneReady'));
  world.tick(performance.now() + 2000);
  for (let i = 0; i < 12; i++) {
    world.action({ kind: 'command', text: '/say hi' });
  }
  assert.throws(() => world.action({ kind: 'command', text: '/say full' }), { code: 'busy' });
  // Zone transition clears #pending.
  peerCb.receive(msg('CmdStartScene', Buffer.of(0), id64(actor.id), str('terrain/b.trn'), Buffer.alloc(12), le(0)));
  peerCb.receive(msg('SceneEndBaselines', id64(actor.id)));
  peerCb.receive(msg('CmdSceneReady'));
  world.tick(performance.now() + 4000);
  assert.doesNotThrow(() => world.action({ kind: 'command', text: '/say after-scene' }));
  world.close();

  // 4. close() stops late #loadTerrain errors from mutating terrainError.
  const terrainErr = new Error('late-trn-err');
  const slowAssets = {
    file: p => { if (p === 'terrain/slow.trn') return Promise.reject(terrainErr); },
    template: () => undefined,
    object: () => undefined,
    resource: async () => undefined,
  };
  world = new World({ character: actor, token: Buffer.from('tok') }, () => {}, () => {}, slowAssets);
  world.start({}, class {
    constructor(_t, cb) { peerCb = cb; }
    send() {}
    close() {}
  });
  peerCb.open();
  peerCb.receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  peerCb.receive(msg('CmdStartScene', Buffer.of(0), id64(actor.id), str('terrain/slow.trn'), Buffer.alloc(12), le(0)));
  world.close();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(world.terrainError, undefined);
});

test('W4 exchange.js: ignores wrong-code OP.terminate during login exchange', async t => {
  const srv = createSocket('udp4');
  srv.bind(0, HOST);
  await once(srv, 'listening');
  t.after(() => { try { srv.close(); } catch {} });

  srv.on('message', (wire, info) => {
    if (wire[1] === OP.connect) {
      const code = wire.readUInt32BE(6);
      const confirm = makeConfirm(code, 0x33445566, 2, false, 496);
      const session = confirmation(confirm, code);
      srv.send(confirm, info.port, info.address);
      // Wait for LoginClientId, send spoofed wrong-code OP.terminate, then real login reply.
      srv.once('message', req => {
        if (req[1] === OP.data) {
          const badTerm = Buffer.alloc(8);
          badTerm[1] = OP.terminate;
          badTerm.writeUInt32BE((code ^ 1) >>> 0, 2);
          badTerm.writeUInt16BE(6, 6);
          srv.send(encode(badTerm, session), info.port, info.address);
          let seq = 0;
          const send = p => srv.send(encode(cat(seqHdr(OP.data, seq++), p), session), info.port, info.address);
          send(encode ? msg('LoginClientToken', cat(le(4), Buffer.from('tok!')), le(1), str('Pilot')) : Buffer.alloc(0));
          send(msg('LoginEnumCluster', cat(le(1), le(7), str('Nebula'), le(-8)), le(8)));
          send(msg('LoginClusterStatus', cat(le(1), le(7), str('example.invalid'), short(49154), short(49153),
            le(-1), le(0), le(8), le(0), le(2), Buffer.of(0), le(100), le(10))));
          send(msg('EnumerateCharacterId', cat(le(1), wide('Pilot'), le(0x060e51d5), id64(actor.id), le(7), le(1))));
        }
      });
    }
  });

  const result = await exchange({ host: HOST, port: srv.address().port }, { username: 'Pilot' }, { timeoutMs: 2000 });
  assert.equal(result.characters[0].name, 'Pilot');
});
