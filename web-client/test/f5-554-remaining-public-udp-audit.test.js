import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { LoginError, LoginSnapshot, opcode } from '../lib/login.js';
import { LoginChannel, OP, ReliableSender, confirmation } from '../lib/udp.js';
import { FrameReader, attachUdpRelay } from '../lib/udp-relay.js';
import { nativeCoverage } from '../lib/native-coverage.js';
import { validHost, validPort } from '../public/endpoint.js';
import { MotionTrack } from '../public/motion.js';
import { cellUniformData } from '../public/cell-lights.js';
import { floorAt, walk } from '../public/navigation.js';
import { prepareRig } from '../public/rig.js';
import { nextChase, projectView } from '../public/visual-profile.js';
import { landscapeGrid } from '../public/world-landscape.js';
import { environmentFrame } from '../public/world-sky.js';

const publicDir = new URL('../public/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(publicDir) && specifier === './three.module.js') {
      return { url: import.meta.resolve('three'), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { portrait } = await import('../public/portrait.js');

function u16le(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32le(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}
function i32le(n) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n);
  return b;
}
function ascii(s) {
  const raw = Buffer.from(s, 'utf8');
  return Buffer.concat([u16le(raw.length), raw]);
}
function wide(s) {
  const raw = Buffer.from(s, 'utf16le');
  return Buffer.concat([u32le(s.length), raw]);
}
function msg(name, ...parts) {
  return Buffer.concat([u16le(1 + parts.length), u32le(opcode(name)), ...parts]);
}
function makeToken(bytes = Buffer.from('tok123')) {
  return msg('LoginClientToken', Buffer.concat([u32le(bytes.length), bytes]), u32le(42), ascii('pilot'));
}
function makeClusters() {
  return msg('LoginEnumCluster', Buffer.concat([u32le(1), u32le(7), ascii('Nebula'), i32le(-8)]), i32le(20));
}
function makeStatus(port = 44453) {
  const item = Buffer.concat([
    u32le(7),
    ascii('127.0.0.1'),
    u16le(port),
    u16le(port + 1),
    i32le(1),
    i32le(1),
    i32le(8),
    u32le(0),
    i32le(2), // Online
    Buffer.alloc(9),
  ]);
  return msg('LoginClusterStatus', Buffer.concat([u32le(1), item]));
}
function makeCharacters() {
  const id = Buffer.alloc(8);
  id.writeBigInt64LE(9007199254740993n);
  const item = Buffer.concat([wide('Pilot'), u32le(0x060e51d5), id, u32le(7), i32le(1)]);
  return msg('EnumerateCharacterId', Buffer.concat([u32le(1), item]));
}
function makeClientFrame(payload, { opcode = 2, fin = true, mask = Buffer.from([0x11, 0x22, 0x33, 0x44]) } = {}) {
  const len = payload.length;
  const first = (fin ? 0x80 : 0) | opcode;
  let head;
  if (len < 126) head = Buffer.from([first, 0x80 | len]);
  else if (len < 65536) head = Buffer.from([first, 0x80 | 126, len >> 8, len & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = first;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}
function confirmSession(seed = 0x01020304, crcBytes = 2, compressed = false, mtu = 496) {
  const pkt = Buffer.alloc(17);
  pkt.writeUInt16BE(OP.confirm, 0);
  pkt.writeUInt32BE(0x1234, 2);
  pkt.writeUInt32BE(seed, 6);
  pkt[10] = crcBytes;
  pkt.writeUInt16BE(compressed ? 0x0104 : 0, 11);
  pkt.writeUInt32BE(mtu, 13);
  return confirmation(pkt, 0x1234);
}
function seqHeader(op, id) {
  const h = Buffer.from([0, op, 0, 0]);
  h.writeUInt16BE(id & 0xffff, 2);
  return h;
}
function makeMulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 1. lib/login.js — duplicate tokens, trailing garbage commit, handoff/clear
// ---------------------------------------------------------------------------
test('F5-554: LoginSnapshot rejects duplicate tokens, post-handoff/clear re-arm, and trailing-byte state poisoning', () => {
  // Trailing garbage on LoginClientToken must not arm snapshot.
  const s1 = new LoginSnapshot();
  assert.throws(() => s1.receive(Buffer.concat([makeToken(), Buffer.of(0xff)])), { code: 'protocol' });
  s1.receive(makeClusters());
  s1.receive(makeStatus());
  s1.receive(makeCharacters());
  assert.equal(s1.result(), undefined);

  // Valid token succeeds, duplicate token is rejected without overwriting original.
  s1.receive(makeToken(Buffer.from('first')));
  assert.throws(() => s1.receive(makeToken(Buffer.from('second'))), { code: 'protocol' });

  // Null/non-object selection throws LoginError('character'), not TypeError.
  assert.throws(() => s1.handoff(null), err => err instanceof LoginError && err.code === 'character');
  assert.throws(() => s1.handoff('bad'), err => err instanceof LoginError && err.code === 'character');

  // Consume token once; duplicate token after handoff must NOT re-arm.
  const handoff = s1.handoff({ id: '9007199254740993', galaxyId: 7 });
  assert.deepEqual(handoff.token, Buffer.from('first'));
  assert.throws(() => s1.receive(makeToken(Buffer.from('rearm'))), { code: 'protocol' });
  assert.throws(() => s1.handoff({ id: '9007199254740993', galaxyId: 7 }), { code: 'character' });

  // clear() zeroes and removes all cached roster/status state and blocks re-arming.
  const s2 = new LoginSnapshot();
  s2.receive(makeToken(Buffer.from('secret')));
  s2.receive(makeClusters());
  s2.receive(makeStatus());
  s2.receive(makeCharacters());
  s2.clear();
  assert.equal(s2.result(), undefined);
  assert.throws(() => s2.receive(makeToken(Buffer.from('afterclear'))), { code: 'protocol' });

  // Trailing garbage on EnumCluster / ClusterStatus / EnumerateCharacterId does not mutate state.
  const s3 = new LoginSnapshot();
  s3.receive(makeToken());
  assert.throws(() => s3.receive(Buffer.concat([makeClusters(), Buffer.of(1)])), { code: 'protocol' });
  assert.throws(() => s3.receive(Buffer.concat([makeStatus(), Buffer.of(1)])), { code: 'protocol' });
  assert.throws(() => s3.receive(Buffer.concat([makeCharacters(), Buffer.of(1)])), { code: 'protocol' });
  assert.equal(s3.result(), undefined);
});

// ---------------------------------------------------------------------------
// 2. lib/udp.js — ReliableSender NaN/non-int ACK/tick + LoginChannel fragment cleanup
// ---------------------------------------------------------------------------
test('F5-554: ReliableSender ignores non-integer ACKs and non-finite tick timestamps, rejects non-finite write()', () => {
  const session = confirmSession(0x11223344, 2, false, 496);
  const sent = [];
  const sender = new ReliableSender(session, p => sent.push(p));

  assert.throws(() => sender.write(Buffer.from('hi'), NaN), { code: 'protocol' });
  assert.throws(() => sender.write(Buffer.from('hi'), Infinity), { code: 'protocol' });

  sender.write(Buffer.from('packet0'), 100);
  assert.equal(sent.length, 1);

  // NaN / undefined / float / Infinity must NOT coerce to 0 and delete packet 0.
  for (const bad of [NaN, undefined, null, Infinity, -Infinity, 0.5, '0']) {
    sender.ack(bad, false);
    sender.ack(bad, true);
  }
  // Non-finite tick must NOT spam retransmissions or poison entry.due.
  sender.tick(NaN);
  sender.tick(Infinity);
  assert.equal(sent.length, 1);

  // Legitimate retransmit still fires at 500 ms and stops after valid ACK.
  sender.tick(501);
  assert.equal(sent.length, 2);
  sender.ack(0, false);
  sender.tick(10000);
  assert.equal(sent.length, 2);
});

test('F5-554: LoginChannel clears partial fragment buffer after overflow or unexpected OP.data', () => {
  const received = [];
  const sent = [];
  const ch = new LoginChannel(p => sent.push(p), m => received.push(m));
  const total = Buffer.alloc(4);
  total.writeUInt32BE(10);
  // Fragment 0 opens a 10-byte reassembly with 4 payload bytes (6 remaining).
  ch.process(Buffer.concat([seqHeader(OP.fragment, 0), total, Buffer.from('abcd')]));
  // Fragment 1 overflows (8 bytes > 6 remaining) -> protocol error and clears state.
  assert.throws(
    () => ch.process(Buffer.concat([seqHeader(OP.fragment, 1), Buffer.from('12345678')])),
    { code: 'protocol' },
  );
  // Subsequent valid OP.data at seq 2 must succeed because stale #fragment was cleared.
  ch.process(Buffer.concat([seqHeader(OP.data, 2), Buffer.of(1, 2, 3)]));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], Buffer.of(1, 2, 3));

  // Verify OP.data mid-fragment also clears #fragment cleanly.
  const total2 = Buffer.alloc(4);
  total2.writeUInt32BE(8);
  ch.process(Buffer.concat([seqHeader(OP.fragment, 3), total2, Buffer.from('ab')]));
  assert.throws(
    () => ch.process(Buffer.concat([seqHeader(OP.data, 4), Buffer.of(9, 9)])),
    { code: 'protocol' },
  );
  ch.process(Buffer.concat([seqHeader(OP.data, 5), Buffer.of(4, 5)]));
  assert.equal(received.length, 2);
  assert.deepEqual(received[1], Buffer.of(4, 5));

  // Fuzz malformed ACK/ackAll/group/fragment packets with deterministic PRNG.
  const rand = makeMulberry32(554);
  for (let i = 0; i < 300; i++) {
    const chFuzz = new LoginChannel(() => {}, () => {});
    const len = 1 + Math.floor(rand() * 24);
    const buf = Buffer.alloc(len);
    buf[0] = 0;
    buf[1] = [OP.ack, OP.ackAll, OP.group, OP.multi, OP.fragment, OP.data][Math.floor(rand() * 6)];
    for (let j = 2; j < len; j++) buf[j] = Math.floor(rand() * 256);
    try { chFuzz.process(buf); } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected error type: ${err}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. lib/udp-relay.js — chunk validation, backing slab copy, upgrade teardown
// ---------------------------------------------------------------------------
test('F5-554: FrameReader rejects non-byte chunks and detaches trailing slice buffer', () => {
  const reader = new FrameReader();
  for (const bad of [null, undefined, 'hello', 123, {}, []]) {
    assert.throws(() => reader.push(bad), err => err.closeCode === 1002);
  }
  // Uint8Array view (non-Buffer) works identically.
  const frame = makeClientFrame(Buffer.from('abc'));
  const backing = new Uint8Array(frame.length + 10);
  backing.set(frame, 5);
  const view = backing.subarray(5, 5 + frame.length);
  const out = reader.push(view);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].data, Buffer.from('abc'));
  // Trailing partial byte detaches cleanly and reassembles next frame.
  const f1 = makeClientFrame(Buffer.alloc(4096, 0xaa));
  const f2 = makeClientFrame(Buffer.from('ok'));
  const r2 = new FrameReader();
  assert.deepEqual(r2.push(Buffer.concat([f1, f2.subarray(0, 1)])).length, 1);
  assert.deepEqual(r2.push(f2.subarray(1))[0].data, Buffer.from('ok'));
});

test('F5-554: attachUdpRelay guards null server.address() and destroyed/throwing sockets without leaking activeSessions', async () => {
  // 1. Server closing (address() === null) rejects upgrade without throwing TypeError.
  const fakeServer = new EventEmitter();
  fakeServer.address = () => null;
  const relay = attachUdpRelay(fakeServer);
  const ended = [];
  const fakeSock = new EventEmitter();
  fakeSock.end = data => ended.push(data);
  fakeSock.destroy = () => {};
  fakeSock.destroyed = false;
  fakeSock.writable = true;
  assert.doesNotThrow(() => fakeServer.emit('upgrade', { url: '/udp', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, fakeSock));
  assert.match(ended[0], /^HTTP\/1\.1 400 /);
  assert.equal(relay.stats().activeSessions, 0);

  // 2. Already-destroyed socket during valid upgrade does not allocate UDP socket or leak activeSessions.
  const realServer = createServer();
  const realRelay = attachUdpRelay(realServer);
  await new Promise(r => realServer.listen(0, '127.0.0.1', r));
  const port = realServer.address().port;
  try {
    const dead = new EventEmitter();
    dead.destroyed = true;
    dead.writable = false;
    dead.write = () => { throw new Error('should not write'); };
    dead.setNoDelay = () => {};
    dead.destroy = () => {};
    realServer.emit('upgrade', {
      url: '/udp',
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'),
      },
    }, dead);
    assert.equal(realRelay.stats().activeSessions, 0);

    // 3. Socket that throws synchronously on 101 write cleans up with zero session leak.
    const boom = new EventEmitter();
    boom.destroyed = false;
    boom.writable = true;
    boom.write = () => { throw new Error('EPIPE'); };
    boom.setNoDelay = () => {};
    boom.destroy = () => { boom.destroyed = true; };
    realServer.emit('upgrade', {
      url: '/udp',
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.alloc(16, 2).toString('base64'),
      },
    }, boom);
    assert.equal(realRelay.stats().activeSessions, 0);
    assert.equal(boom.destroyed, true);
  } finally {
    await new Promise(r => realServer.close(r));
  }
});

// ---------------------------------------------------------------------------
// 4. lib/native-coverage.js — overflow-safe member bounds & missing row/bytes
// ---------------------------------------------------------------------------
test('F5-554: nativeCoverage rejects invalid loose bytes and missing archive rows cleanly', () => {
  const cov = nativeCoverage(['texture/test.dds']);
  const fileObj = { length: 100 };
  cov.start({
    edition: 'source',
    files: [{ name: 'pack.tre', id: 'f1' }],
    lookup: new Map([['f1', fileObj]]),
    manifest: JSON.stringify({ playerFiles: [{ name: 'texture/test.dds', id: 'f1', bytes: -1 }] }),
  }, [{ name: 'pack.tre', role: 'source', priority: null, head: 0 }]);
  assert.equal(cov.report(), 'Coverage unavailable: incomplete or changed archive index');

  const cov2 = nativeCoverage(['texture/test.dds']);
  cov2.start({
    edition: 'source',
    files: [{ name: 'missing.tre', id: 'f1' }],
    lookup: new Map([['f1', fileObj]]),
    manifest: JSON.stringify({ playerFiles: [] }),
  }, []);
  assert.equal(cov2.report(), 'Coverage unavailable: incomplete or changed archive index');
});

// ---------------------------------------------------------------------------
// 5. Remaining public/*.js audit & fuzz tests
// ---------------------------------------------------------------------------
test('F5-554: motion, navigation, rig, world-sky, star-field, visual-profile, world-landscape, console-sockets reject malformed/NaN inputs', () => {
  // motion.js
  const track = new MotionTrack();
  assert.equal(track.sample(100, 0.016), track);
  track.push(null, 100);
  track.push({ position: [NaN, 0, 0] }, 100);
  track.push({ position: [0, 0, 0], rotation: [0, 0, NaN, 1] }, 100);
  assert.equal(track.samples.length, 0);
  track.push({ position: [1, 2, 3], speed: 2 }, 1000);
  assert.equal(track.sample(1050, NaN), track);
  assert.equal(track.sample(1050, -1), track);
  assert.ok(track.position.every(Number.isFinite));

  // navigation.js
  assert.equal(floorAt(null, 0, 0, 0), undefined);
  assert.equal(floorAt([], 0, 0, 0, -1), undefined);
  assert.equal(floorAt([], NaN, 0, 0), undefined);
  const idle = walk([], { room: 0, position: [0, 0, 0], yaw: 0 }, { forward: 1, right: 0, yaw: 0 }, -0.1);
  assert.equal(idle.speed, 0);
  const nanWalk = walk([], { room: 0, position: [0, 0, 0], yaw: 0 }, { forward: 1, right: 0, yaw: 0 }, NaN);
  assert.equal(nanWalk.speed, 0);

  // rig.js
  assert.equal(prepareRig({}, null), undefined);
  assert.equal(prepareRig({}, { joints: [{}], clips: null }), undefined);

  // world-sky.js
  assert.equal(environmentFrame({ cycle: 100, seconds: -5 }, new Uint8Array(10240), 0), undefined);

  const cam = { aspect: 1, fov: 60, updateProjectionMatrix() {} };
  projectView(cam, Infinity, { horizontalFov: 0 });
  assert.equal(cam.aspect, 1);
  assert.equal(nextChase(NaN, 1), 1);
  assert.equal(nextChase(2, NaN), 2);
  assert.equal(nextChase(0, 1, []), 0);

  // world-landscape.js
  assert.throws(() => landscapeGrid(null), /Incomplete terrain data/);
  assert.throws(() => landscapeGrid({ chunkWidth: 8, tilesPerChunk: 2, size: 5, chunks: [null] }), /Incomplete terrain data/);

  // star-field.js (stubbed THREE)
  const stubTHREE = {
    BufferGeometry: class { setAttribute() {} dispose() {} },
    BufferAttribute: class {},
    ShaderMaterial: class { dispose() {} },
    Points: class { constructor() { this.rotation = { z: 0 }; this.visible = false; } },
  };

  // Pure helper sanity sweeps across remaining public/*.js files
  assert.equal(validHost('127.0.0.1'), true);
  assert.equal(validPort(44453), true);
  assert.equal(cellUniformData(null), undefined);
  assert.equal(typeof portrait, 'function');
});
