// Pure browser- and Node-safe byte/DataView helpers for SWG Source parity codecs.
// Zero node:* imports, zero Node-specific globals.

const CHUNK = 4096;
const INT8_MIN = -0x80;
const INT8_MAX = 0x7f;
const INT16_MIN = -0x8000;
const INT16_MAX = 0x7fff;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function toView(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array');
  }
  const backing = bytes.buffer;
  if (!backing || backing.detached) {
    throw new TypeError('Detached ArrayBuffer');
  }
  return new DataView(backing, bytes.byteOffset, bytes.byteLength);
}

export function asBytes(input, { copy = false } = {}) {
  if (!(input instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array');
  }
  const backing = input.buffer;
  if (!backing || backing.detached) {
    throw new TypeError('Detached ArrayBuffer');
  }
  const offset = input.byteOffset;
  const length = input.byteLength;
  const plain = new Uint8Array(backing, offset, length);
  if (copy) {
    // Slice the freshly constructed plain Uint8Array so subclass overrides/species
    // never alias backing memory or return a Node-specific subclass.
    return Uint8Array.prototype.slice.call(plain);
  }
  return plain;
}

function checkSpan(bytes, offset, byteLength) {
  const view = toView(bytes);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0 ||
    offset + byteLength > view.byteLength
  ) {
    throw new RangeError('Byte span is outside the bounds of the Uint8Array');
  }
  return view;
}

function resolveSpan(bytes, offset, byteLength) {
  const view = toView(bytes);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > view.byteLength) {
    throw new RangeError('Offset is outside the bounds of the Uint8Array');
  }
  const len = byteLength === undefined ? view.byteLength - offset : byteLength;
  if (!Number.isSafeInteger(len) || len < 0 || offset + len > view.byteLength) {
    throw new RangeError('Length is outside the bounds of the Uint8Array');
  }
  return { view, offset, len };
}

function assertIntRange(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} out of range`);
  }
}

export function readI8(bytes, offset = 0) {
  return checkSpan(bytes, offset, 1).getInt8(offset);
}

export function readU16LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 2).getUint16(offset, true);
}

export function readI16LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 2).getInt16(offset, true);
}

export function readU32LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 4).getUint32(offset, true);
}

export function readI32LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 4).getInt32(offset, true);
}

export function readF32LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 4).getFloat32(offset, true);
}

export function readF64LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 8).getFloat64(offset, true);
}

export function readI64LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 8).getBigInt64(offset, true);
}

export function readU64LE(bytes, offset = 0) {
  return checkSpan(bytes, offset, 8).getBigUint64(offset, true);
}

export function readAscii(bytes, offset = 0, byteLength) {
  const { view, offset: startOffset, len } = resolveSpan(bytes, offset, byteLength);
  if (len === 0) return '';
  const parts = [];
  for (let start = 0; start < len; start += CHUNK) {
    const end = Math.min(start + CHUNK, len);
    const codes = new Array(end - start);
    for (let i = start; i < end; i += 1) {
      codes[i - start] = view.getUint8(startOffset + i);
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join('');
}

export function readUtf8(bytes, offset = 0, byteLength) {
  const { view, offset: startOffset, len } = resolveSpan(bytes, offset, byteLength);
  if (len === 0) return '';
  return utf8Decoder.decode(new Uint8Array(view.buffer, view.byteOffset + startOffset, len));
}

// Chunked DataView.getUint16 decoding preserves lone surrogates identically
// to host UTF-16LE string decoding while avoiding argument-spread limits.
export function readUtf16LE(bytes, offset = 0, byteLength) {
  const { view, offset: startOffset, len } = resolveSpan(bytes, offset, byteLength);
  if ((len & 1) !== 0) {
    throw new RangeError('UTF-16LE byte length must be even');
  }
  const units = len / 2;
  if (units === 0) return '';
  const parts = [];
  for (let start = 0; start < units; start += CHUNK) {
    const end = Math.min(start + CHUNK, units);
    const codes = new Array(end - start);
    for (let i = start; i < end; i += 1) {
      codes[i - start] = view.getUint16(startOffset + i * 2, true);
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join('');
}

export function writeAscii(value) {
  if (typeof value !== 'string') {
    throw new TypeError('Expected string');
  }
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) {
    out[i] = value.charCodeAt(i) & 0xff;
  }
  return out;
}

export function writeUtf8(value) {
  if (typeof value !== 'string') {
    throw new TypeError('Expected string');
  }
  return utf8Encoder.encode(value);
}

export function writeUtf16LE(value) {
  if (typeof value !== 'string') {
    throw new TypeError('Expected string');
  }
  const out = new Uint8Array(value.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < value.length; i += 1) {
    view.setUint16(i * 2, value.charCodeAt(i), true);
  }
  return out;
}

export function concatBytes(parts) {
  if (!Array.isArray(parts)) {
    throw new TypeError('Expected array of Uint8Array');
  }
  const normalized = new Array(parts.length);
  let total = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = asBytes(parts[i]);
    normalized[i] = part;
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const part = normalized[i];
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function encU8(value) {
  assertIntRange(value, 0, 0xff, 'uint8');
  return new Uint8Array([value]);
}

export function encI8(value) {
  assertIntRange(value, INT8_MIN, INT8_MAX, 'int8');
  const out = new Uint8Array(1);
  new DataView(out.buffer).setInt8(0, value);
  return out;
}

export function encU16LE(value) {
  assertIntRange(value, 0, 0xffff, 'uint16');
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

export function encI16LE(value) {
  assertIntRange(value, INT16_MIN, INT16_MAX, 'int16');
  const out = new Uint8Array(2);
  new DataView(out.buffer).setInt16(0, value, true);
  return out;
}

export function encU32LE(value) {
  assertIntRange(value, 0, 0xffffffff, 'uint32');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

export function encI32LE(value) {
  assertIntRange(value, INT32_MIN, INT32_MAX, 'int32');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}

export function encF32LE(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new RangeError('float32 out of range');
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setFloat32(0, value, true);
  return out;
}

export function encF64LE(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError('float64 out of range');
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value, true);
  return out;
}

export function encI64LE(value) {
  let big;
  if (typeof value === 'bigint') {
    big = value;
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    big = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const digits = (value.startsWith('-') ? value.slice(1) : value).replace(/^0+/, '');
    if (digits.length === 0) return new Uint8Array(8);
    if (digits.length > 19) throw new RangeError('int64 out of range');
    big = BigInt(value);
  } else {
    throw new RangeError('int64 out of range');
  }
  if (big < INT64_MIN || big > INT64_MAX) {
    throw new RangeError('int64 out of range');
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, big, true);
  return out;
}
