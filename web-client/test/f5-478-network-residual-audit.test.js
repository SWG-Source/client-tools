import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { LoginError, LoginSnapshot, loginMessage, opcode } from '../lib/login.js';
import { LoginChannel, OP, ReliableSender, confirmation, decode, encode } from '../lib/udp.js';
import { FrameReader } from '../lib/udp-relay.js';

const cat = (...parts) => Buffer.concat(parts);
const u32le = (...vals) => {
  const b = Buffer.alloc(4 * vals.length);
  vals.forEach((v, i) => b.writeUInt32LE(v >>> 0, 4 * i));
  return b;
};
const u16le = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const str = s => cat(u16le(Buffer.byteLength(s)), Buffer.from(s));
const wide = s => cat(u32le(s.length), Buffer.from(s, 'utf16le'));
const i64le = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };

function makeClientFrame(payload, { opcode: op = 2, fin = true, mask = Buffer.from([0x12, 0x34, 0x56, 0x78]) } = {}) {
  const data = Buffer.from(payload);
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | len]);
  } else if (len < 65536) {
    head = Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | 126, len >> 8, len & 0xff]);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | op;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function makeSession({ seed = 0x12345678, crcBytes = 2, compressed = true, mtu = 496 } = {}) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(seed >>> 0);
  return { seed, crcBytes, initialCrc: crc32(prefix), compressed, mtu };
}

function encodeServerPacket(body, session, { compress = false, rawPayload = null } = {}) {
  const skip = body[0] === 0 ? 2 : 1;
  let plain;
  if (session.compressed) {
    const inner = rawPayload !== null ? rawPayload : (compress ? deflateSync(body.subarray(skip)) : body.subarray(skip));
    plain = Buffer.concat([body.subarray(0, skip), inner, Buffer.of(compress || rawPayload !== null ? 1 : 0)]);
    let seed = session.seed;
    let pos = skip;
    while (pos + 4 <= plain.length) {
      const inp = plain.readUInt32LE(pos);
      const out = (inp ^ seed) >>> 0;
      plain.writeUInt32LE(out, pos);
      seed = out;
      pos += 4;
    }
    while (pos < plain.length) plain[pos++] ^= seed & 0xff;
  } else {
    plain = Buffer.from(body);
  }
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(plain, session.initialCrc));
  return Buffer.concat([plain, crc.subarray(4 - session.crcBytes)]);
}

test('F5-478: FrameReader rejects non-continuation frame smuggling after unstarted continuation (fin=0)', () => {
  const reader = new FrameReader();
  const smuggledHeader = Buffer.from([127, 0, 0, 1, 0x10, 0x00]);
  assert.throws(
    () => reader.push(makeClientFrame(smuggledHeader, { opcode: 0, fin: false })),
    err => err.closeCode === 1002,
  );

  // Text frame following unstarted continuation must also be rejected.
  const reader2 = new FrameReader();
  assert.throws(
    () => reader2.push(makeClientFrame(Buffer.from('pre'), { opcode: 0, fin: false })),
    err => err.closeCode === 1002,
  );

  // Single unstarted continuation (opcode=0, fin=1) is rejected per RFC 6455 §5.4 (RT-09-10).
  const reader3 = new FrameReader();
  assert.throws(
    () => reader3.push(makeClientFrame(Buffer.alloc(0), { opcode: 0, fin: true })),
    err => err.closeCode === 1002,
  );

  // Normal fragmented binary frame still reassembles intact.
  const reader4 = new FrameReader();
  assert.deepEqual(reader4.push(makeClientFrame(Buffer.from('abc'), { opcode: 2, fin: false })), []);
  const reassembled = reader4.push(makeClientFrame(Buffer.from('def'), { opcode: 0, fin: true }));
  assert.equal(reassembled.length, 1);
  assert.equal(reassembled[0].opcode, 2);
  assert.deepEqual(reassembled[0].data, Buffer.from('abcdef'));
});

test('F5-478: udp.decode rejects compression bombs, corrupt zlib, and empty zlib with LoginError(protocol)', () => {
  const session = makeSession();
  const bomb = deflateSync(Buffer.alloc(64 * 1024, 0));
  const bombWire = encodeServerPacket(Buffer.from([0, OP.data, 0, 0]), session, { rawPayload: bomb });
  assert.throws(() => decode(bombWire, session), err => err instanceof LoginError && err.code === 'protocol');

  const corruptWire = encodeServerPacket(Buffer.from([0, OP.data, 0, 0]), session, { rawPayload: Buffer.from([0x78, 0x9c, 0xff, 0xff]) });
  assert.throws(() => decode(corruptWire, session), err => err instanceof LoginError && err.code === 'protocol');

  const emptyWire = encodeServerPacket(Buffer.from([0, OP.data, 0, 0]), session, { rawPayload: Buffer.alloc(0) });
  assert.throws(() => decode(emptyWire, session), err => err instanceof LoginError && err.code === 'protocol');

  // Valid compressed frame still round-trips.
  const valid = Buffer.concat([Buffer.from([0, OP.data, 0, 0]), Buffer.alloc(200, 7)]);
  const validWire = encodeServerPacket(valid, session, { compress: true });
  assert.deepEqual(decode(validWire, session), valid);
});

test('F5-478: ReliableSender rejects degenerate MTU, non-Uint8Array, and 16-bit sequence-wrap collision', () => {
  // Degenerate MTU (room <= 4, here room = -1) would loop forever without guard.
  const tinySession = makeSession({ mtu: 8, crcBytes: 4, compressed: true });
  const tinySender = new ReliableSender(tinySession, () => {});
  assert.throws(() => tinySender.write(Buffer.from('hello'), 0), err => err instanceof LoginError && err.code === 'protocol');

  const okSession = makeSession({ mtu: 496, crcBytes: 2, compressed: false });
  const sent = [];
  const sender = new ReliableSender(okSession, pkt => sent.push(pkt));
  assert.throws(() => sender.write('not-bytes', 0), err => err instanceof LoginError && err.code === 'protocol');
  assert.throws(() => sender.write(null, 0), err => err instanceof LoginError && err.code === 'protocol');

  // Plain Uint8Array message works.
  sender.write(new Uint8Array([1, 2, 3, 4]), 0); // seq 0 (intentionally left unacked)
  assert.equal(sent.length, 1);

  // Advance sequence by 65535 while selectively ACKing seq 1..65535 within timeout window.
  for (let i = 1; i <= 65535; i++) {
    sender.write(Buffer.from([i & 0xff]), i);
    sender.ack(i, false);
  }
  // seq 65536 wraps to 0, which is still unacked in #pending; must fail with busy instead of overwriting seq 0.
  const before = sent.length;
  assert.throws(() => sender.write(Buffer.from([0xaa]), 65536), err => err instanceof LoginError && err.code === 'busy');
  assert.equal(sent.length, before);

  // ACKing with unmasked 0x10000 clears seq 0 cleanly, allowing wrap to proceed.
  sender.ack(0x10000, false);
  sender.write(Buffer.from([0xbb]), 65537);
  assert.equal(sent.length, before + 1);
});

test('F5-478: LoginChannel.process accepts plain offset Uint8Array views and rejects non-Uint8Array with LoginError', () => {
  const received = [];
  const sent = [];
  const channel = new LoginChannel(b => sent.push(b), b => received.push(b));
  const backing = new Uint8Array(64);
  const asView = buf => {
    const start = 5;
    backing.set(buf, start);
    return new Uint8Array(backing.buffer, start, buf.length);
  };

  // OP.ack on plain offset Uint8Array
  channel.process(asView(Buffer.from([0, OP.ack, 0, 0])));
  assert.equal(channel.acknowledged, true);

  // OP.group extended length + OP.fragment reassembly across offset Uint8Array views
  const full = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const frag0 = Buffer.concat([Buffer.from([0, OP.fragment, 0, 0]), Buffer.from([0, 0, 0, 10]), full.subarray(0, 4)]);
  const frag1 = Buffer.concat([Buffer.from([0, OP.fragment, 0, 1]), full.subarray(4)]);
  const group = Buffer.concat([Buffer.from([0, OP.group, 255, 0, frag0.length]), frag0]);
  channel.process(asView(group));
  channel.process(asView(frag1));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], full);

  // Non-Uint8Array inputs fail with LoginError('protocol') rather than raw TypeError.
  for (const bad of [null, undefined, 'abc', 42, {}]) {
    assert.throws(() => channel.process(bad), err => err instanceof LoginError && err.code === 'protocol');
  }
});

test('F5-478: LoginSnapshot.clear drops token reference and loginMessage rejects null/non-objects cleanly', () => {
  for (const bad of [null, undefined, 'Pilot', 123, []]) {
    assert.throws(() => loginMessage(bad), err => err instanceof LoginError && err.code === 'invalid');
  }
  const snap = new LoginSnapshot();
  const makeMsg = (name, ...fields) => cat(u16le(fields.length + 1), u32le(opcode(name)), ...fields);
  snap.receive(makeMsg('LoginClientToken', cat(u32le(6), Buffer.from('opaque')), u32le(1), str('Pilot')));
  snap.receive(makeMsg('LoginEnumCluster', cat(u32le(1), u32le(7), str('Nebula'), u32le(0)), u32le(8)));
  snap.receive(makeMsg('LoginClusterStatus', cat(
    u32le(1), u32le(7), str('example.invalid'), u16le(49154), u16le(49153),
    u32le(0xffffffff), u32le(0), u32le(8), u32le(0), u32le(2), Buffer.of(0), u32le(100), u32le(10),
  )));
  snap.receive(makeMsg('EnumerateCharacterId', cat(u32le(1), wide('Alex'), u32le(0x060e51d5), i64le(42n), u32le(7), u32le(1))));

  snap.clear();
  assert.throws(
    () => snap.handoff({ id: '42', galaxyId: 7 }, 49154),
    err => err instanceof LoginError && err.code === 'character',
  );
});

