// Browser- and Node-safe canonical codecs for SWG Archive primitives and
// AutoByteStream / AutoDeltaByteStream framing. Uses plain Uint8Array,
// DataView, TextEncoder, and TextDecoder so it runs identically in browsers
// and Node without relying on Node Buffer.
import { Reader, LoginError } from '../login.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const UINT32_MAX = 0xffffffff;
const UINT16_MAX = 0xffff;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const DEFAULT_MAX_ARRAY = 4096;
const DEFAULT_MAX_BIT_ARRAY_BYTES = 4096;

export const AUTO_DELTA_VECTOR_CMD = Object.freeze({
  ERASE: 0,
  INSERT: 1,
  SET: 2,
  SETALL: 3,
  CLEAR: 4,
});

function protocolError() {
  return new LoginError('protocol');
}

function invalidError() {
  return new LoginError('invalid');
}

function asOptions(options) {
  return options && typeof options === 'object' ? options : {};
}

function assertNonNegInt(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalidError();
  return value;
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    try {
      const backing = input.buffer;
      if (!backing || backing.detached) throw protocolError();
      return input;
    } catch {
      throw protocolError();
    }
  }
  if (input instanceof ArrayBuffer) {
    if (input.detached) throw protocolError();
    return new Uint8Array(input);
  }
  throw protocolError();
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export class ArchiveReader {
  #bytes;
  #view;
  #pos = 0;

  constructor(source) {
    this.#bytes = toUint8Array(source);
    this.#view = new DataView(
      this.#bytes.buffer,
      this.#bytes.byteOffset,
      this.#bytes.byteLength,
    );
  }

  get pos() {
    return this.#pos;
  }

  set pos(next) {
    if (!Number.isInteger(next) || next < 0 || next > this.#bytes.length) {
      throw protocolError();
    }
    this.#pos = next;
  }

  get length() {
    return this.#bytes.length;
  }

  get remaining() {
    return this.#bytes.length - this.#pos;
  }

  take(n) {
    if (!Number.isInteger(n) || n < 0 || n > this.remaining) {
      throw protocolError();
    }
    const start = this.#pos;
    this.#pos += n;
    return this.#bytes.subarray(start, this.#pos);
  }

  u8() {
    if (this.remaining < 1) throw protocolError();
    const value = this.#view.getUint8(this.#pos);
    this.#pos += 1;
    return value;
  }

  i8() {
    if (this.remaining < 1) throw protocolError();
    const value = this.#view.getInt8(this.#pos);
    this.#pos += 1;
    return value;
  }

  u16() {
    if (this.remaining < 2) throw protocolError();
    const value = this.#view.getUint16(this.#pos, true);
    this.#pos += 2;
    return value;
  }

  i16() {
    if (this.remaining < 2) throw protocolError();
    const value = this.#view.getInt16(this.#pos, true);
    this.#pos += 2;
    return value;
  }

  u32() {
    if (this.remaining < 4) throw protocolError();
    const value = this.#view.getUint32(this.#pos, true);
    this.#pos += 4;
    return value;
  }

  i32() {
    if (this.remaining < 4) throw protocolError();
    const value = this.#view.getInt32(this.#pos, true);
    this.#pos += 4;
    return value;
  }

  i64() {
    if (this.remaining < 8) throw protocolError();
    const value = this.#view.getBigInt64(this.#pos, true);
    this.#pos += 8;
    return value;
  }

  f32Raw() {
    if (this.remaining < 4) throw protocolError();
    const value = this.#view.getFloat32(this.#pos, true);
    this.#pos += 4;
    return value;
  }

  f32() {
    const value = this.f32Raw();
    if (!Number.isFinite(value)) throw protocolError();
    return value;
  }

  f64() {
    if (this.remaining < 8) throw protocolError();
    const value = this.#view.getFloat64(this.#pos, true);
    this.#pos += 8;
    if (!Number.isFinite(value)) throw protocolError();
    return value;
  }

  assertEnd() {
    if (this.#pos !== this.#bytes.length) throw protocolError();
  }
}

export class ArchiveWriter {
  #chunks = [];
  #total = 0;

  #push(chunk) {
    this.#chunks.push(chunk);
    this.#total += chunk.byteLength;
    return this;
  }

  raw(bytes) {
    const arr = toUint8Array(bytes);
    return this.#push(arr.slice());
  }

  u8(value) {
    if (!Number.isInteger(value) || value < 0 || value > 255) throw invalidError();
    return this.#push(new Uint8Array([value]));
  }

  u16(value) {
    if (!Number.isInteger(value) || value < 0 || value > UINT16_MAX) throw invalidError();
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value, true);
    return this.#push(out);
  }

  u32(value) {
    if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) throw invalidError();
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value >>> 0, true);
    return this.#push(out);
  }

  i32(value) {
    if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalidError();
    const out = new Uint8Array(4);
    new DataView(out.buffer).setInt32(0, value, true);
    return this.#push(out);
  }

  i64(value) {
    let big;
    if (typeof value === 'bigint') {
      big = value;
    } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
      big = BigInt(value);
    } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
      const digits = (value.startsWith('-') ? value.slice(1) : value).replace(/^0+/, '');
      if (digits.length > 19) throw invalidError();
      big = digits.length === 0 ? 0n : BigInt(value);
    } else {
      throw invalidError();
    }
    if (big < INT64_MIN || big > INT64_MAX) throw invalidError();
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigInt64(0, big, true);
    return this.#push(out);
  }

  f32(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
      throw invalidError();
    }
    const out = new Uint8Array(4);
    new DataView(out.buffer).setFloat32(0, value, true);
    return this.#push(out);
  }

  toUint8Array() {
    const out = new Uint8Array(this.#total);
    let offset = 0;
    for (const chunk of this.#chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
}

function asReader(source) {
  if (source instanceof ArchiveReader) return { r: source, standalone: false };
  if (source instanceof Reader) {
    const r = new ArchiveReader(source.packet);
    r.pos = source.pos;
    return { r, standalone: false, syncFrom: source };
  }
  return { r: new ArchiveReader(source), standalone: true };
}

function finishReader(ctx, value) {
  if (ctx.syncFrom) ctx.syncFrom.pos = ctx.r.pos;
  else if (ctx.standalone) ctx.r.assertEnd();
  return value;
}

function encodeStandalone(fn, value) {
  const w = new ArchiveWriter();
  fn(w, value);
  return w.toUint8Array();
}

// --- Core scalar & string codecs ---

export function writeBool(writer, value) {
  if (typeof value !== 'boolean') throw invalidError();
  writer.u8(value ? 1 : 0);
}

export function readBool(reader) {
  const b = reader.u8();
  if (b > 1) throw protocolError();
  return b === 1;
}

export function encodeBool(value) {
  return encodeStandalone(writeBool, value);
}

export function decodeBool(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readBool(ctx.r));
}

// Archive.h:108-124, 333-348: u16 length, or u16(65535)+u32 length, then UTF-8 bytes
export function writeArchiveString(writer, value) {
  if (typeof value !== 'string') throw invalidError();
  if (hasLoneSurrogate(value)) throw invalidError();
  const bytes = utf8Encoder.encode(value);
  if (bytes.byteLength < UINT16_MAX) {
    writer.u16(bytes.byteLength);
  } else {
    writer.u16(UINT16_MAX);
    writer.u32(bytes.byteLength);
  }
  writer.raw(bytes);
}

export function readArchiveString(reader) {
  const n = reader.u16();
  const len = n === UINT16_MAX ? reader.u32() : n;
  return utf8Decoder.decode(reader.take(len));
}

export function encodeArchiveString(value) {
  return encodeStandalone(writeArchiveString, value);
}

export function decodeArchiveString(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readArchiveString(ctx.r));
}

// UnicodeArchive.cpp:22-50: u32 code-unit count + UTF-16LE code units
export function writeUnicodeString(writer, value, options) {
  const { strictSurrogates = false } = asOptions(options);
  if (typeof value !== 'string') throw invalidError();
  if (strictSurrogates && hasLoneSurrogate(value)) throw invalidError();
  const units = value.length;
  writer.u32(units);
  if (units > 0) {
    const out = new Uint8Array(units * 2);
    const view = new DataView(out.buffer);
    for (let i = 0; i < units; i++) {
      view.setUint16(i * 2, value.charCodeAt(i), true);
    }
    writer.raw(out);
  }
}

export function readUnicodeString(reader, options) {
  const { strictSurrogates = false } = asOptions(options);
  const units = reader.u32();
  const byteLen = units * 2;
  if (byteLen > reader.remaining) throw protocolError();
  const slice = reader.take(byteLen);
  if (units === 0) return '';
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  const parts = [];
  const CHUNK = 4096;
  for (let start = 0; start < units; start += CHUNK) {
    const end = Math.min(start + CHUNK, units);
    const codes = new Array(end - start);
    for (let i = start; i < end; i++) {
      codes[i - start] = view.getUint16(i * 2, true);
    }
    parts.push(String.fromCharCode(...codes));
  }
  const result = parts.join('');
  if (strictSurrogates && hasLoneSurrogate(result)) throw protocolError();
  return result;
}

export function encodeUnicodeString(value, options) {
  return encodeStandalone((w, v) => writeUnicodeString(w, v, options), value);
}

export function decodeUnicodeString(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readUnicodeString(ctx.r, options));
}

// NetworkIdArchive.cpp:49-64: signed int64 LE
export function writeNetworkId(writer, value) {
  if (typeof value === 'string') {
    if (!/^-?\d+$/.test(value)) throw invalidError();
  } else if (typeof value !== 'bigint') {
    throw invalidError();
  }
  writer.i64(value);
}

export function readNetworkId(reader) {
  return reader.i64().toString();
}

export function encodeNetworkId(value) {
  return encodeStandalone(writeNetworkId, value);
}

export function decodeNetworkId(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readNetworkId(ctx.r));
}

// --- Domain composite codecs ---

// StringIdArchive.cpp:24-54: table (string), textIndex (u32), text (string)
// Wire decode intentionally resets textIndex to 0 per StringIdArchive.cpp:37-38.
export function writeStringId(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeArchiveString(writer, value.table ?? '');
  writer.u32(value.textIndex ?? 0);
  writeArchiveString(writer, value.text ?? '');
}

export function readStringId(reader) {
  const table = readArchiveString(reader);
  const wireTextIndex = reader.u32();
  const text = readArchiveString(reader);
  return { table, textIndex: 0, wireTextIndex, text };
}

export function encodeStringId(value) {
  return encodeStandalone(writeStringId, value);
}

export function decodeStringId(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readStringId(ctx.r));
}

// ProsePackageParticipantArchive.cpp:23-37: id (NetworkId), stringId, str (Unicode)
export function writeProsePackageParticipant(writer, value, options) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeNetworkId(writer, value.id ?? '0');
  writeStringId(writer, value.stringId ?? { table: '', textIndex: 0, text: '' });
  writeUnicodeString(writer, value.str ?? '', options);
}

export function readProsePackageParticipant(reader, options) {
  const id = readNetworkId(reader);
  const stringId = readStringId(reader);
  const str = readUnicodeString(reader, options);
  return { id, stringId, str };
}

export function encodeProsePackageParticipant(value, options) {
  return encodeStandalone((w, v) => writeProsePackageParticipant(w, v, options), value);
}

export function decodeProsePackageParticipant(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readProsePackageParticipant(ctx.r, options));
}

// ProsePackageArchive.cpp:24-52: stringId, actor, target, other, digitInteger (i32),
// digitFloat (f32), complexGrammar (bool)
export function writeProsePackage(writer, value, options) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeStringId(writer, value.stringId ?? { table: '', textIndex: 0, text: '' });
  writeProsePackageParticipant(writer, value.actor ?? {}, options);
  writeProsePackageParticipant(writer, value.target ?? {}, options);
  writeProsePackageParticipant(writer, value.other ?? {}, options);
  writer.i32(value.digitInteger ?? 0);
  writer.f32(value.digitFloat ?? 0);
  writeBool(writer, Boolean(value.complexGrammar));
}

export function readProsePackage(reader, options) {
  const stringId = readStringId(reader);
  const actor = readProsePackageParticipant(reader, options);
  const target = readProsePackageParticipant(reader, options);
  const other = readProsePackageParticipant(reader, options);
  const digitInteger = reader.i32();
  const digitFloat = reader.f32();
  const complexGrammar = readBool(reader);
  return { stringId, actor, target, other, digitInteger, digitFloat, complexGrammar };
}

export function encodeProsePackage(value, options) {
  return encodeStandalone((w, v) => writeProsePackage(w, v, options), value);
}

export function decodeProsePackage(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readProsePackage(ctx.r, options));
}

// VectorArchive.h:38-69: x, y, z (float32 LE)
export function writeVector(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writer.f32(value.x).f32(value.y).f32(value.z);
}

export function readVector(reader) {
  return { x: reader.f32(), y: reader.f32(), z: reader.f32() };
}

export function encodeVector(value) {
  return encodeStandalone(writeVector, value);
}

export function decodeVector(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readVector(ctx.r));
}

// QuaternionArchive.h:39-83: x, y, z, w (w-last float32 LE).
// When sanitizeNaN is true, matches QuaternionArchive.h:49-56 by returning identity
// when any component is NaN.
export function writeQuaternion(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writer.f32(value.x).f32(value.y).f32(value.z).f32(value.w);
}

export function readQuaternion(reader, options) {
  const { sanitizeNaN = false } = asOptions(options);
  const x = reader.f32Raw();
  const y = reader.f32Raw();
  const z = reader.f32Raw();
  const w = reader.f32Raw();
  if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(z) || Number.isNaN(w)) {
    if (sanitizeNaN) return { x: 0, y: 0, z: 0, w: 1 };
    throw protocolError();
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
    throw protocolError();
  }
  return { x, y, z, w };
}

export function encodeQuaternion(value) {
  return encodeStandalone(writeQuaternion, value);
}

export function decodeQuaternion(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readQuaternion(ctx.r, options));
}

// TransformArchive.h:44-94: rotation (Quaternion w-last), position (Vector)
export function writeTransform(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeQuaternion(writer, value.rotation);
  writeVector(writer, value.position);
}

export function readTransform(reader, options) {
  const rotation = readQuaternion(reader, options);
  const position = readVector(reader);
  return { rotation, position };
}

export function encodeTransform(value) {
  return encodeStandalone(writeTransform, value);
}

export function decodeTransform(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readTransform(ctx.r, options));
}

// LocationArchive.cpp:20-32: coordinates (Vector), cell (NetworkId), sceneIdCrc (u32)
export function writeLocation(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeVector(writer, value.coordinates);
  writeNetworkId(writer, value.cell ?? '0');
  if (!Number.isInteger(value.sceneIdCrc) || value.sceneIdCrc < 0 || value.sceneIdCrc > UINT32_MAX) {
    throw invalidError();
  }
  writer.u32(value.sceneIdCrc);
}

export function readLocation(reader) {
  const coordinates = readVector(reader);
  const cell = readNetworkId(reader);
  const sceneIdCrc = reader.u32();
  return { coordinates, cell, sceneIdCrc };
}

export function encodeLocation(value) {
  return encodeStandalone(writeLocation, value);
}

export function decodeLocation(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readLocation(ctx.r));
}

// ChatAvatarIdArchive.cpp:17-29: gameCode, cluster, name
export function writeChatAvatarId(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  writeArchiveString(writer, value.gameCode ?? '');
  writeArchiveString(writer, value.cluster ?? '');
  writeArchiveString(writer, value.name ?? '');
}

export function readChatAvatarId(reader) {
  const gameCode = readArchiveString(reader);
  const cluster = readArchiveString(reader);
  const name = readArchiveString(reader);
  return { gameCode, cluster, name };
}

export function encodeChatAvatarId(value) {
  return encodeStandalone(writeChatAvatarId, value);
}

export function decodeChatAvatarId(source) {
  const ctx = asReader(source);
  return finishReader(ctx, readChatAvatarId(ctx.r));
}

// BitArray.cpp:344-392: numInUseBytes (i32), numInUseBits (i32), raw bytes if both > 0
export function writeBitArray(writer, value) {
  if (!value || typeof value !== 'object') throw invalidError();
  const bytes = toUint8Array(value.bytes ?? new Uint8Array(0));
  const numBits = value.numBits ?? bytes.byteLength * 8;
  if (!Number.isInteger(numBits) || numBits < 0) throw invalidError();
  if (numBits === 0) {
    writer.i32(0).i32(0);
    return;
  }
  const minBytes = Math.ceil(numBits / 8);
  if (bytes.byteLength < minBytes) throw invalidError();
  writer.i32(bytes.byteLength).i32(numBits).raw(bytes);
}

export function readBitArray(reader, options) {
  const { maxBytes = DEFAULT_MAX_BIT_ARRAY_BYTES } = asOptions(options);
  assertNonNegInt(maxBytes);
  const numBytes = reader.i32();
  const numBits = reader.i32();
  if (numBytes < 0 || numBits < 0) throw protocolError();
  if (numBytes === 0 || numBits === 0) {
    if (numBytes !== 0 || numBits !== 0) throw protocolError();
    return { numBytes: 0, numBits: 0, bytes: new Uint8Array(0) };
  }
  const minBytes = Math.ceil(numBits / 8);
  if (numBytes > maxBytes || numBytes < minBytes) throw protocolError();
  const bytes = reader.take(numBytes).slice();
  return { numBytes, numBits, bytes };
}

export function encodeBitArray(value) {
  return encodeStandalone(writeBitArray, value);
}

export function decodeBitArray(source, options) {
  const ctx = asReader(source);
  return finishReader(ctx, readBitArray(ctx.r, options));
}

// --- AutoByteStream / AutoDeltaByteStream generic framing helpers ---

export function encodeAutoVariable(writeValue, value) {
  return encodeStandalone(writeValue, value);
}

export function decodeAutoVariable(source, readValue) {
  const ctx = asReader(source);
  return finishReader(ctx, readValue(ctx.r));
}

function assertDenseArray(items) {
  if (!Array.isArray(items)) throw invalidError();
  for (let i = 0; i < items.length; i++) {
    if (!Object.hasOwn(items, i)) throw invalidError();
  }
}

// AutoByteStream.h:458-503 & 632-677: u32 count + count * item
export function encodeAutoArray(writeItem, items) {
  assertDenseArray(items);
  const w = new ArchiveWriter();
  w.u32(items.length);
  for (let i = 0; i < items.length; i++) writeItem(w, items[i]);
  return w.toUint8Array();
}

export function decodeAutoArray(source, readItem, options) {
  const { minItemBytes = 0, maxCount = DEFAULT_MAX_ARRAY } = asOptions(options);
  assertNonNegInt(minItemBytes);
  assertNonNegInt(maxCount);
  const ctx = asReader(source);
  const count = ctx.r.u32();
  if (count > maxCount || count * minItemBytes > ctx.r.remaining) throw protocolError();
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = readItem(ctx.r);
  return finishReader(ctx, out);
}

export const encodeAutoList = encodeAutoArray;
export const decodeAutoList = decodeAutoArray;

// AutoByteStream.cpp:96-136: u16 memberCount + members in exact registration order
export function encodeAutoByteStream(memberCodecs, values) {
  assertDenseArray(memberCodecs);
  assertDenseArray(values);
  if (memberCodecs.length !== values.length) {
    throw invalidError();
  }
  const w = new ArchiveWriter();
  w.u16(memberCodecs.length);
  for (let i = 0; i < memberCodecs.length; i++) {
    memberCodecs[i].write(w, values[i]);
  }
  return w.toUint8Array();
}

export function decodeAutoByteStream(source, memberCodecs) {
  assertDenseArray(memberCodecs);
  const ctx = asReader(source);
  const count = ctx.r.u16();
  if (count !== memberCodecs.length) throw protocolError();
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = memberCodecs[i].read(ctx.r);
  }
  return finishReader(ctx, out);
}

// AutoDeltaByteStream.cpp:122-188: u16 dirtyCount + dirtyCount * (u16 index, delta)
export function encodeAutoDeltaByteStream(memberCodecs, entries) {
  assertDenseArray(memberCodecs);
  assertDenseArray(entries);
  const w = new ArchiveWriter();
  w.u16(entries.length);
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || !Number.isInteger(entry.index) || entry.index < 0 || entry.index >= memberCodecs.length) {
      throw invalidError();
    }
    if (seen.has(entry.index)) throw invalidError();
    seen.add(entry.index);
    w.u16(entry.index);
    memberCodecs[entry.index].write(w, entry.value);
  }
  return w.toUint8Array();
}

export function decodeAutoDeltaByteStream(source, memberCodecs) {
  assertDenseArray(memberCodecs);
  const ctx = asReader(source);
  const count = ctx.r.u16();
  if (count > memberCodecs.length) throw protocolError();
  const entries = new Array(count);
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const index = ctx.r.u16();
    if (index >= memberCodecs.length || seen.has(index)) throw protocolError();
    seen.add(index);
    const value = memberCodecs[index].read(ctx.r);
    entries[i] = { index, value };
  }
  return finishReader(ctx, entries);
}

// AutoDeltaVector.h:369-435
export function encodeAutoDeltaVectorBaseline(writeItem, items, baselineCommandCount = 0) {
  assertDenseArray(items);
  const w = new ArchiveWriter();
  w.u32(items.length).u32(baselineCommandCount);
  for (let i = 0; i < items.length; i++) writeItem(w, items[i]);
  return w.toUint8Array();
}

export function decodeAutoDeltaVectorBaseline(source, readItem, options) {
  const { minItemBytes = 0, maxCount = DEFAULT_MAX_ARRAY } = asOptions(options);
  assertNonNegInt(minItemBytes);
  assertNonNegInt(maxCount);
  const ctx = asReader(source);
  const size = ctx.r.u32();
  const baselineCommandCount = ctx.r.u32();
  if (size > maxCount || size * minItemBytes > ctx.r.remaining) throw protocolError();
  const items = new Array(size);
  for (let i = 0; i < size; i++) items[i] = readItem(ctx.r);
  return finishReader(ctx, { baselineCommandCount, items });
}

// AutoDeltaVector.h:399,420-429,716,762-775:
// SETALL occupies (1 + values.length) entries in the wire commandCount.
export function encodeAutoDeltaVectorDelta(writeItem, commands, baselineCommandCount = 0) {
  assertDenseArray(commands);
  let commandCount = 0;
  for (let i = 0; i < commands.length; i++) {
    const command = commands[i];
    if (!command || typeof command !== 'object') throw invalidError();
    if (command.cmd === AUTO_DELTA_VECTOR_CMD.SETALL) {
      assertDenseArray(command.values);
      commandCount += 1 + command.values.length;
    } else {
      commandCount += 1;
    }
  }
  const w = new ArchiveWriter();
  w.u32(commandCount).u32(baselineCommandCount);
  for (let i = 0; i < commands.length; i++) {
    const command = commands[i];
    w.u8(command.cmd);
    switch (command.cmd) {
      case AUTO_DELTA_VECTOR_CMD.ERASE:
        w.u16(command.index);
        break;
      case AUTO_DELTA_VECTOR_CMD.INSERT:
      case AUTO_DELTA_VECTOR_CMD.SET:
        w.u16(command.index);
        writeItem(w, command.value);
        break;
      case AUTO_DELTA_VECTOR_CMD.SETALL:
        w.u16(command.values.length);
        for (let j = 0; j < command.values.length; j++) writeItem(w, command.values[j]);
        break;
      case AUTO_DELTA_VECTOR_CMD.CLEAR:
        break;
      default:
        throw invalidError();
    }
  }
  return w.toUint8Array();
}

export function decodeAutoDeltaVectorDelta(source, readItem, options) {
  const { minItemBytes = 0, maxCount = DEFAULT_MAX_ARRAY } = asOptions(options);
  assertNonNegInt(minItemBytes);
  assertNonNegInt(maxCount);
  const ctx = asReader(source);
  const cmdCount = ctx.r.u32();
  const baselineCommandCount = ctx.r.u32();
  if (cmdCount > maxCount) throw protocolError();
  const commands = [];
  for (let i = 0; i < cmdCount; i++) {
    const cmd = ctx.r.u8();
    switch (cmd) {
      case AUTO_DELTA_VECTOR_CMD.ERASE:
        commands.push({ cmd, index: ctx.r.u16() });
        break;
      case AUTO_DELTA_VECTOR_CMD.INSERT:
      case AUTO_DELTA_VECTOR_CMD.SET:
        commands.push({ cmd, index: ctx.r.u16(), value: readItem(ctx.r) });
        break;
      case AUTO_DELTA_VECTOR_CMD.SETALL: {
        const len = ctx.r.u16();
        if (len > maxCount || i + len >= cmdCount || len * minItemBytes > ctx.r.remaining) {
          throw protocolError();
        }
        const values = new Array(len);
        for (let j = 0; j < len; j++) {
          i += 1;
          values[j] = readItem(ctx.r);
        }
        commands.push({ cmd, values });
        break;
      }
      case AUTO_DELTA_VECTOR_CMD.CLEAR:
        commands.push({ cmd });
        break;
      default:
        throw protocolError();
    }
  }
  return finishReader(ctx, { baselineCommandCount, commands });
}
