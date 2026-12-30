import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  asBytes,
  toView,
  readI8,
  readU16LE,
  readI16LE,
  readU32LE,
  readI32LE,
  readF32LE,
  readF64LE,
  readI64LE,
  readU64LE,
  readAscii,
  readUtf8,
  readUtf16LE,
  writeAscii,
  writeUtf8,
  writeUtf16LE,
  concatBytes,
  encU8,
  encI8,
  encU16LE,
  encI16LE,
  encU32LE,
  encI32LE,
  encF32LE,
  encF64LE,
  encI64LE,
} from '../lib/parity/_bytes.js';

function makeDetachedBytes(len = 8) {
  const backing = new ArrayBuffer(len);
  const view = new Uint8Array(backing);
  structuredClone(backing, { transfer: [backing] });
  return view;
}

function makePooledView(payload, prefixLen = 13, suffixLen = 11) {
  const pool = new Uint8Array(prefixLen + payload.byteLength + suffixLen);
  pool.fill(0xee);
  pool.set(payload, prefixLen);
  return new Uint8Array(pool.buffer, prefixLen, payload.byteLength);
}

test('_bytes.js has zero node:* imports and zero Buffer references', () => {
  const src = readFileSync(new URL('../lib/parity/_bytes.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /from\s+['"]node:/);
  assert.doesNotMatch(src, /\bBuffer\b/);
  assert.doesNotMatch(src, /\bprocess\b/);
});

test('asBytes normalizes plain Uint8Array, pooled views, subclasses, and non-aliasing copy', () => {
  const raw = new Uint8Array([1, 2, 3, 4]);
  const rawView = asBytes(raw);
  assert.equal(rawView.buffer, raw.buffer);
  assert.equal(rawView.byteOffset, 0);
  assert.equal(rawView.byteLength, 4);
  assert.equal(Object.getPrototypeOf(rawView), Uint8Array.prototype);

  // Hostile own getters are captured once and stripped from the returned view.
  const hostile = new Uint8Array([9, 8, 7, 6]);
  let bufferReads = 0;
  const realBuf = hostile.buffer;
  Object.defineProperty(hostile, 'buffer', {
    get() {
      bufferReads += 1;
      if (bufferReads > 1) throw new Error('TOCTOU double read');
      return realBuf;
    },
  });
  Object.defineProperty(hostile, 'byteLength', {
    get() {
      return 4;
    },
  });
  const captured = asBytes(hostile);
  assert.equal(bufferReads, 1);
  assert.equal(captured.byteLength, 4);
  assert.equal(captured.buffer, realBuf);
  assert.deepEqual([...captured], [9, 8, 7, 6]);

  const pooled = makePooledView(raw, 7, 5);
  assert.equal(pooled.byteOffset, 7);
  const same = asBytes(pooled);
  assert.equal(same.byteOffset, 7);
  assert.equal(same.byteLength, 4);
  assert.deepEqual([...same], [1, 2, 3, 4]);

  const copied = asBytes(pooled, { copy: true });
  assert.notEqual(copied.buffer, pooled.buffer);
  assert.equal(copied.byteOffset, 0);
  copied[0] = 99;
  assert.equal(pooled[0], 1);

  // Node Buffer.prototype.slice aliases backing memory; asBytes({ copy: true }) must NOT.
  const nodeBuf = Buffer.from([10, 20, 30, 40, 50]).subarray(1, 4);
  assert.equal(Buffer.isBuffer(nodeBuf), true);
  const normalized = asBytes(nodeBuf);
  assert.equal(Buffer.isBuffer(normalized), false);
  assert.equal(Object.getPrototypeOf(normalized), Uint8Array.prototype);
  assert.deepEqual([...normalized], [20, 30, 40]);

  const safeCopy = asBytes(nodeBuf, { copy: true });
  assert.equal(Buffer.isBuffer(safeCopy), false);
  assert.notEqual(safeCopy.buffer, nodeBuf.buffer);
  assert.equal(safeCopy.byteOffset, 0);
  safeCopy[1] = 0xff;
  assert.equal(nodeBuf[1], 30);

  // Non-Uint8Array inputs are rejected.
  for (const bad of [null, undefined, 'abc', [1, 2], new ArrayBuffer(4), new DataView(new ArrayBuffer(4))]) {
    assert.throws(() => asBytes(bad), TypeError);
    assert.throws(() => toView(bad), TypeError);
  }
});

test('toView and every reader/concat helper reject detached ArrayBuffers', () => {
  const detached = makeDetachedBytes(16);
  assert.throws(() => asBytes(detached), TypeError);
  assert.throws(() => asBytes(detached, { copy: true }), TypeError);
  assert.throws(() => toView(detached), TypeError);
  assert.throws(() => readI8(detached, 0), TypeError);
  assert.throws(() => readU16LE(detached, 0), TypeError);
  assert.throws(() => readI16LE(detached, 0), TypeError);
  assert.throws(() => readU32LE(detached, 0), TypeError);
  assert.throws(() => readI32LE(detached, 0), TypeError);
  assert.throws(() => readF32LE(detached, 0), TypeError);
  assert.throws(() => readF64LE(detached, 0), TypeError);
  assert.throws(() => readI64LE(detached, 0), TypeError);
  assert.throws(() => readU64LE(detached, 0), TypeError);
  assert.throws(() => readAscii(detached, 0, 0), TypeError);
  assert.throws(() => readUtf8(detached, 0, 0), TypeError);
  assert.throws(() => readUtf16LE(detached, 0, 0), TypeError);
  assert.throws(() => concatBytes([new Uint8Array([1]), detached]), TypeError);
});

test('numeric encoders and readers round-trip including pooled non-zero byteOffset views', () => {
  const frame = concatBytes([
    encU8(0xfe),
    encI8(-42),
    encU16LE(0xcafe),
    encI16LE(-12345),
    encU32LE(0xdeadbeef),
    encI32LE(-0x12345678),
    encF32LE(3.25),
    encF64LE(-12345.6789),
    encI64LE(-9223372036854775808n),
    encI64LE('9223372036854775807'),
    encI64LE('000000000000000000000000'),
  ]);
  const pooled = makePooledView(frame, 17, 19);
  assert.equal(pooled.byteOffset, 17);
  assert.equal(Buffer.isBuffer(frame), false);

  let off = 0;
  assert.equal(pooled[off], 0xfe); off += 1;
  assert.equal(readI8(pooled, off), -42); off += 1;
  assert.equal(readU16LE(pooled, off), 0xcafe); off += 2;
  assert.equal(readI16LE(pooled, off), -12345); off += 2;
  assert.equal(readU32LE(pooled, off), 0xdeadbeef); off += 4;
  assert.equal(readI32LE(pooled, off), -0x12345678); off += 4;
  assert.equal(readF32LE(pooled, off), 3.25); off += 4;
  assert.equal(readF64LE(pooled, off), -12345.6789); off += 8;
  assert.equal(readI64LE(pooled, off), -9223372036854775808n); off += 8;
  assert.equal(readI64LE(pooled, off), 9223372036854775807n); off += 8;
  assert.equal(readU64LE(pooled, off), 0n); off += 8;
  assert.equal(off, pooled.byteLength);

  // readU64LE high-bit check
  const maxU64 = new Uint8Array(8).fill(0xff);
  assert.equal(readU64LE(makePooledView(maxU64, 3, 2)), 0xffffffffffffffffn);
  assert.equal(readI64LE(makePooledView(maxU64, 3, 2)), -1n);

  // Bounds errors
  assert.throws(() => readU32LE(pooled, pooled.byteLength - 3), RangeError);
  assert.throws(() => readI8(pooled, -1), RangeError);
  assert.throws(() => readU16LE(new Uint8Array(1), 0), RangeError);
});

test('numeric encoder range and type checks', () => {
  assert.throws(() => encU8(-1), RangeError);
  assert.throws(() => encU8(256), RangeError);
  assert.throws(() => encI8(-129), RangeError);
  assert.throws(() => encI8(128), RangeError);
  assert.throws(() => encU16LE(65536), RangeError);
  assert.throws(() => encI16LE(-32769), RangeError);
  assert.throws(() => encU32LE(0x100000000), RangeError);
  assert.throws(() => encI32LE(0x80000000), RangeError);
  assert.throws(() => encF32LE(Number.NaN), RangeError);
  assert.throws(() => encF32LE(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => encF32LE(1e40), RangeError);
  assert.throws(() => encF64LE(Number.NaN), RangeError);
  assert.throws(() => encF64LE(Number.NEGATIVE_INFINITY), RangeError);
  assert.throws(() => encI64LE(1.5), RangeError);
  assert.throws(() => encI64LE('9223372036854775808'), RangeError);
  assert.throws(() => encI64LE('-9223372036854775809'), RangeError);
  assert.throws(() => encI64LE('12abc'), RangeError);
  assert.deepEqual([...encI64LE('0'.repeat(65))], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...encI64LE(0)], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...encI64LE('-0')], [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('ASCII and UTF-8 helpers match Node Buffer semantics including pooled views and chunk boundaries', () => {
  const asciiBytes = writeAscii('Hello\x80\xff!');
  assert.deepEqual([...asciiBytes], [...Buffer.from('Hello\x80\xff!', 'ascii')]);
  const pooledAscii = makePooledView(asciiBytes, 5, 9);
  assert.equal(readAscii(pooledAscii), 'Hello\x80\xff!');
  assert.equal(readAscii(pooledAscii, 1, 4), 'ello');
  assert.equal(readAscii(makePooledView(new Uint8Array([0x41, 0xc2]), 2, 2)), 'A\xc2');

  const longAscii = 'A'.repeat(10000);
  assert.equal(readAscii(writeAscii(longAscii)), longAscii);

  const utf8Sample = 'SWG Source \u00e9 \u4e2d\u6587 \u{1f680}';
  const utf8Bytes = writeUtf8(utf8Sample);
  assert.deepEqual([...utf8Bytes], [...Buffer.from(utf8Sample, 'utf8')]);
  const pooledUtf8 = makePooledView(utf8Bytes, 9, 4);
  assert.equal(readUtf8(pooledUtf8), utf8Sample);
  assert.equal(readUtf8(pooledUtf8, 0, 10), 'SWG Source');

  // Invalid UTF-8 replaces with U+FFFD just like Node Buffer.toString('utf8').
  const invalidUtf8 = new Uint8Array([0x41, 0xff, 0xfe, 0x42]);
  assert.equal(readUtf8(makePooledView(invalidUtf8, 3, 3)), Buffer.from(invalidUtf8).toString('utf8'));
  assert.equal(readAscii(new Uint8Array(0)), '');
  assert.equal(readUtf8(new Uint8Array(0)), '');

  assert.throws(() => writeAscii(123), TypeError);
  assert.throws(() => writeUtf8(123), TypeError);
  assert.throws(() => writeUtf16LE(123), TypeError);
});

test('UTF-16LE helpers preserve lone surrogates identically to Node Buffer and handle >4096 chunks', () => {
  const cases = [
    '',
    'Tatooine',
    '\uD800',
    '\uDC00',
    'A\uD800B\uDC00C\uDFFF\uDC01\uD802',
    'Hi \u{1F680} \uD83D end',
    `${'x'.repeat(4095)}\uD800${'y'.repeat(4097)}\uDC00z`,
  ];
  for (const input of cases) {
    const encoded = writeUtf16LE(input);
    const nodeEncoded = Buffer.from(input, 'utf16le');
    assert.deepEqual([...encoded], [...nodeEncoded]);

    const pooled = makePooledView(encoded, 11, 7);
    const decoded = readUtf16LE(pooled);
    const nodeDecoded = nodeEncoded.toString('utf16le');
    assert.equal(decoded, nodeDecoded);
    assert.equal(decoded.length, input.length);
    for (let i = 0; i < input.length; i += 1) {
      assert.equal(decoded.charCodeAt(i), input.charCodeAt(i));
    }
  }

  // Trailing odd byte is rejected to prevent silent truncation (RT-15-04).
  const odd = makePooledView(new Uint8Array([0x41, 0x00, 0x42]), 4, 4);
  assert.throws(() => readUtf16LE(odd), RangeError);
  assert.throws(() => readUtf16LE(odd, 0, 1), RangeError);

  // Slice read with non-zero offset inside pooled view.
  const pair = makePooledView(writeUtf16LE('abcd'), 6, 3);
  assert.equal(readUtf16LE(pair, 2, 4), 'bc');
});

test('concatBytes preserves pooled view boundaries and works when Buffer is undefined', () => {
  const a = makePooledView(new Uint8Array([1, 2]), 5, 5);
  const b = makePooledView(new Uint8Array([3, 4, 5]), 2, 8);
  const c = new Uint8Array(0);
  const joined = concatBytes([a, c, b]);
  assert.deepEqual([...joined], [1, 2, 3, 4, 5]);
  assert.equal(Object.getPrototypeOf(joined), Uint8Array.prototype);

  const savedBuffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;
    const enc = concatBytes([encU16LE(0x1234), writeUtf16LE('X\uD800')]);
    assert.equal(readU16LE(enc, 0), 0x1234);
    assert.equal(readUtf16LE(enc, 2, 4), 'X\uD800');
  } finally {
    globalThis.Buffer = savedBuffer;
  }

  assert.throws(() => concatBytes('not-an-array'), TypeError);
  assert.throws(() => concatBytes([new Uint8Array([1]), 2]), TypeError);
});
