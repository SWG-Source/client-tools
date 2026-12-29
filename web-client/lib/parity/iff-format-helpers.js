// Safe, zero-dependency browser/Node-safe IFF & STF format parity helpers.
// Uses only standard Web/ECMAScript APIs (Uint8Array, DataView, TextEncoder, TextDecoder).
//
// Cross-checked against:
//   lib/iff.js
//   lib/strings.js
//   native/source/engine/shared/library/sharedFile/src/shared/Iff.cpp
//     - IffNamespace::isValid (lines 102-134): big-endian tags/lengths, FORM bounds, int32 max
//     - Iff::read_string (lines 1539-1564): bounded NUL-terminated C-string copy (E5-346)
//   native/source/external/ours/library/localization/src/shared/LocalizedStringTable.cpp
//     - FILE_VERSION = 1 (line 72), ms_MAGIC = 0xabcd (line 77)
//   native/source/external/ours/library/localization/src/shared/LocalizedStringTableReaderWriter.cpp
//     - write() / str_write() / writeRW() (lines 121-217, 323-338)

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });
const utf16Decoder = new TextDecoder('utf-16le', { fatal: true });

const DEFAULT_MAX_IFF_DEPTH = 32;
const DEFAULT_MAX_IFF_CHUNKS = 100000;
const DEFAULT_MAX_IFF_BYTES = 64 * 1024 * 1024;
const MAX_SIGNED_INT32 = 0x7fffffff;

const STF_MAGIC = 0x0000abcd;
const STF_VERSION = 1;
const DEFAULT_MAX_STF_ENTRIES = 50000;
const DEFAULT_MAX_STF_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_STF_VALUE_LENGTH = 8192;
const DEFAULT_MAX_STF_KEY_LENGTH = 200;

function isUint8Array(bytes) {
  if (!(bytes instanceof Uint8Array)) return false;
  try {
    const backing = bytes.buffer;
    if (!backing || backing.detached) return false;
    return true;
  } catch {
    return false;
  }
}

function makeView(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function isPrintableTagBytes(bytes, offset) {
  for (let i = 0; i < 4; i += 1) {
    const b = bytes[offset + i];
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
}

function readTag(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function encodeTag(tag) {
  if (typeof tag !== 'string' || tag.length !== 4) {
    throw new TypeError('IFF tag must be a 4-character ASCII string');
  }
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    const code = tag.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new TypeError('IFF tag must contain only printable ASCII characters');
    }
    out[i] = code;
  }
  return out;
}

function concatUint8Arrays(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i += 1) {
    total += parts[i].byteLength;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < parts.length; i += 1) {
    out.set(parts[i], pos);
    pos += parts[i].byteLength;
  }
  return out;
}

// 1. Strict bounded big-endian IFF FORM/chunk validator.
export function validateIffStructure(
  bytes,
  {
    maxDepth = DEFAULT_MAX_IFF_DEPTH,
    maxChunks = DEFAULT_MAX_IFF_CHUNKS,
    maxBytes = DEFAULT_MAX_IFF_BYTES,
    requirePrintableTags = true,
  } = {},
) {
  const result = {
    ok: false,
    rootTag: null,
    formType: null,
    chunkCount: 0,
    maxDepth: 0,
    errors: [],
  };

  if (!isUint8Array(bytes)) {
    result.errors.push('invalid_input');
    return result;
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || !Number.isInteger(maxChunks) || maxChunks < 1 || !Number.isInteger(maxBytes) || maxBytes < 1) {
    result.errors.push('invalid_options');
    return result;
  }
  if (bytes.byteLength === 0) {
    result.errors.push('empty_buffer');
    return result;
  }
  if (bytes.byteLength > maxBytes) {
    result.errors.push('max_bytes_exceeded');
    return result;
  }

  const view = makeView(bytes);
  const stack = [{ offset: 0, end: bytes.byteLength, depth: 1 }];
  let halted = false;

  while (stack.length > 0 && !halted) {
    const frame = stack[stack.length - 1];
    if (frame.offset >= frame.end) {
      stack.pop();
      continue;
    }

    const offset = frame.offset;
    const end = frame.end;
    const depth = frame.depth;

    if (end - offset < 8) {
      result.errors.push(`truncated_header@${offset}`);
      halted = true;
      break;
    }
    if (requirePrintableTags && !isPrintableTagBytes(bytes, offset)) {
      result.errors.push(`invalid_tag@${offset}`);
      halted = true;
      break;
    }
    const tag = readTag(bytes, offset);
    const blockLength = view.getUint32(offset + 4, false);
    const remaining = end - (offset + 8);

    if (blockLength > MAX_SIGNED_INT32) {
      result.errors.push(`invalid_length@${offset}`);
      halted = true;
      break;
    }
    if (blockLength > remaining) {
      result.errors.push(`chunk_overflow@${offset}`);
      halted = true;
      break;
    }

    result.chunkCount += 1;
    if (result.chunkCount > maxChunks) {
      result.errors.push('max_chunks_exceeded');
      halted = true;
      break;
    }
    if (depth > result.maxDepth) {
      result.maxDepth = depth;
    }
    if (result.rootTag === null) {
      result.rootTag = tag;
    }

    const dataStart = offset + 8;
    const dataEnd = dataStart + blockLength;
    frame.offset = dataEnd;

    if (tag === 'FORM') {
      if (blockLength < 4) {
        result.errors.push(`missing_form_type@${offset}`);
        halted = true;
        break;
      }
      if (requirePrintableTags && !isPrintableTagBytes(bytes, dataStart)) {
        result.errors.push(`invalid_form_type@${dataStart}`);
        halted = true;
        break;
      }
      if (depth === 1 && result.formType === null) {
        result.formType = readTag(bytes, dataStart);
      }
      if (blockLength > 4) {
        if (depth >= maxDepth) {
          result.errors.push(`max_depth_exceeded@${offset}`);
          halted = true;
          break;
        }
        stack.push({ offset: dataStart + 4, end: dataEnd, depth: depth + 1 });
      }
    }
  }

  result.ok = result.errors.length === 0;
  return result;
}

// 2. Deterministic big-endian IFF builders.
export function buildIffChunk(tag, payload = new Uint8Array(0)) {
  const tagBytes = encodeTag(tag);
  if (!isUint8Array(payload)) {
    throw new TypeError('IFF chunk payload must be a Uint8Array');
  }
  if (payload.byteLength > MAX_SIGNED_INT32) {
    throw new RangeError('IFF chunk payload exceeds int32 length limit');
  }
  const out = new Uint8Array(8 + payload.byteLength);
  out.set(tagBytes, 0);
  makeView(out).setUint32(4, payload.byteLength, false);
  out.set(payload, 8);
  return out;
}

export function buildIffForm(formType, children = []) {
  const formTag = encodeTag('FORM');
  const typeBytes = encodeTag(formType);
  if (!Array.isArray(children)) {
    throw new TypeError('IFF FORM children must be an array of Uint8Array');
  }
  let bodyLen = 4;
  for (let i = 0; i < children.length; i += 1) {
    if (!Object.hasOwn(children, i)) {
      throw new TypeError('IFF FORM child must be a Uint8Array');
    }
    const child = children[i];
    if (!isUint8Array(child)) {
      throw new TypeError('IFF FORM child must be a Uint8Array');
    }
    bodyLen += child.byteLength;
    if (bodyLen > MAX_SIGNED_INT32) {
      throw new RangeError('IFF FORM payload exceeds int32 length limit');
    }
  }
  const header = new Uint8Array(12);
  header.set(formTag, 0);
  makeView(header).setUint32(4, bodyLen, false);
  header.set(typeBytes, 8);
  const parts = new Array(1 + children.length);
  parts[0] = header;
  for (let i = 0; i < children.length; i += 1) parts[i + 1] = children[i];
  return concatUint8Arrays(parts);
}

// 3. Safe bounded NUL-terminated C-string reader (E5-346 Iff::read_string contract).
// `maxLength` is the caller destination buffer capacity INCLUDING the trailing NUL byte.
export function readSafeCString(
  bytes,
  offset = 0,
  maxLength = 0,
  { end, requireNull = true } = {},
) {
  const fail = (error) => ({ ok: false, value: null, nextOffset: offset, length: 0, error });

  if (!isUint8Array(bytes)) return fail('invalid_input');
  const limit = end === undefined ? bytes.byteLength : end;
  if (
    !Number.isInteger(offset) || offset < 0 ||
    !Number.isInteger(limit) || limit < offset || limit > bytes.byteLength
  ) {
    return fail('invalid_bounds');
  }
  if (!Number.isInteger(maxLength) || maxLength <= 0) {
    return fail('invalid_max_length');
  }

  const maxChars = maxLength - 1;
  let pos = offset;
  let foundNull = false;

  while (pos < limit) {
    if (bytes[pos] === 0) {
      foundNull = true;
      break;
    }
    if (pos - offset >= maxChars) {
      return fail('max_length_exceeded');
    }
    pos += 1;
  }

  if (!foundNull && requireNull) {
    return fail('missing_null_terminator');
  }

  const slice = bytes.subarray(offset, pos);
  return {
    ok: true,
    value: textDecoder.decode(slice),
    nextOffset: foundNull ? pos + 1 : pos,
    length: slice.byteLength,
    error: null,
  };
}

// 4. SWG .stf string table parser and encoder.
export function parseStfTable(
  bytes,
  {
    maxEntries = DEFAULT_MAX_STF_ENTRIES,
    maxBytes = DEFAULT_MAX_STF_BYTES,
    maxValueLength = DEFAULT_MAX_STF_VALUE_LENGTH,
    maxKeyLength = DEFAULT_MAX_STF_KEY_LENGTH,
    duplicateKeyPolicy = 'last-wins',
  } = {},
) {
  const fail = (error) => ({
    ok: false,
    version: null,
    nextUid: null,
    count: 0,
    entries: new Map(),
    rawEntries: [],
    error,
  });

  if (!isUint8Array(bytes)) return fail('invalid_input');
  if (
    !Number.isInteger(maxEntries) || maxEntries < 1 ||
    !Number.isInteger(maxBytes) || maxBytes < 1 ||
    !Number.isInteger(maxValueLength) || maxValueLength < 0 ||
    !Number.isInteger(maxKeyLength) || maxKeyLength < 0 ||
    (duplicateKeyPolicy !== 'last-wins' && duplicateKeyPolicy !== 'error')
  ) {
    return fail('invalid_options');
  }
  if (bytes.byteLength === 0) return fail('empty_buffer');
  if (bytes.byteLength > maxBytes) return fail('max_bytes_exceeded');
  if (bytes.byteLength < 13) return fail('truncated_header');

  const view = makeView(bytes);
  const magic = view.getUint32(0, true);
  if (magic !== STF_MAGIC) return fail('invalid_magic');
  const version = bytes[4];
  if (version !== STF_VERSION) return fail('unsupported_version');
  const nextUid = view.getUint32(5, true);
  const count = view.getUint32(9, true);

  if (count > maxEntries || count > Math.floor((bytes.byteLength - 13) / 20)) {
    return fail('invalid_count');
  }

  let pos = 13;
  const valuesById = new Map();
  const valueOrder = [];

  for (let i = 0; i < count; i += 1) {
    if (bytes.byteLength - pos < 12) return fail('truncated_value_entry');
    const id = view.getUint32(pos, true);
    const crc = view.getUint32(pos + 4, true);
    const charLen = view.getUint32(pos + 8, true);
    pos += 12;

    if (charLen > maxValueLength) return fail('value_too_long');
    const byteLen = charLen * 2;
    if (byteLen > bytes.byteLength - pos) return fail('truncated_value_data');
    if (valuesById.has(id)) return fail('duplicate_id');

    let value;
    try {
      value = utf16Decoder.decode(bytes.subarray(pos, pos + byteLen));
    } catch {
      return fail('invalid_utf16');
    }
    pos += byteLen;
    valuesById.set(id, { id, crc, value });
    valueOrder.push(id);
  }

  const entries = new Map();
  const rawEntries = [];
  const seenKeyIds = new Set();

  for (let i = 0; i < count; i += 1) {
    if (bytes.byteLength - pos < 8) return fail('truncated_key_entry');
    const id = view.getUint32(pos, true);
    const keyLen = view.getUint32(pos + 4, true);
    pos += 8;

    if (keyLen > maxKeyLength) return fail('key_too_long');
    if (keyLen > bytes.byteLength - pos) return fail('truncated_key_data');

    const key = textDecoder.decode(bytes.subarray(pos, pos + keyLen));
    pos += keyLen;

    const record = valuesById.get(id);
    if (!record) return fail('unknown_key_id');
    if (seenKeyIds.has(id)) return fail('duplicate_key_id');
    seenKeyIds.add(id);

    const lowerKey = key.toLowerCase();
    if (duplicateKeyPolicy === 'error' && entries.has(lowerKey)) {
      return fail('duplicate_key');
    }
    entries.set(lowerKey, record.value);
    rawEntries.push({
      id: record.id,
      crc: record.crc,
      key,
      value: record.value,
    });
  }

  if (pos !== bytes.byteLength) return fail('trailing_bytes');

  return {
    ok: true,
    version,
    nextUid,
    count,
    entries,
    rawEntries,
    error: null,
  };
}

function encodeUtf16LE(str) {
  const out = new Uint8Array(str.length * 2);
  const view = makeView(out);
  for (let i = 0; i < str.length; i += 1) {
    view.setUint16(i * 2, str.charCodeAt(i), true);
  }
  return out;
}

export function encodeStfTable(input, { version = STF_VERSION, nextUid, duplicateKeyPolicy = 'last-wins' } = {}) {
  if (version !== STF_VERSION) {
    throw new RangeError('Only STF version 1 is supported');
  }
  if (duplicateKeyPolicy !== 'last-wins' && duplicateKeyPolicy !== 'error') {
    throw new RangeError('duplicateKeyPolicy must be "last-wins" or "error"');
  }

  let normalized;
  if (input instanceof Map) {
    normalized = [];
    let autoId = 1;
    for (const [key, value] of input.entries()) {
      normalized.push({ id: autoId, crc: 0, key, value });
      autoId += 1;
    }
  } else if (Array.isArray(input)) {
    normalized = [];
    let autoId = 1;
    for (let i = 0; i < input.length; i += 1) {
      if (!Object.hasOwn(input, i)) {
        throw new TypeError('STF entry must be an object');
      }
      const item = input[i];
      if (!item || typeof item !== 'object') {
        throw new TypeError('STF entry must be an object');
      }
      if (item.id !== undefined && (!Number.isInteger(item.id) || item.id < 0 || item.id > 0xffffffff)) {
        throw new RangeError('STF entry id must be a uint32');
      }
      const id = item.id === undefined ? autoId : item.id;
      autoId = Math.max(autoId, id + 1);
      normalized.push({
        id,
        crc: item.crc === undefined ? 0 : item.crc,
        key: item.key,
        value: item.value,
      });
    }
  } else if (input && typeof input === 'object') {
    normalized = [];
    let autoId = 1;
    for (const [key, value] of Object.entries(input)) {
      normalized.push({ id: autoId, crc: 0, key, value });
      autoId += 1;
    }
  } else {
    throw new TypeError('STF entries must be an array, Map, or plain object');
  }

  const seenIds = new Set();
  const seenKeys = new Set();
  let maxId = 0;
  const parts = [];
  const header = new Uint8Array(13);
  parts.push(header);

  const valueParts = [];
  const keyParts = [];

  for (let i = 0; i < normalized.length; i += 1) {
    const entry = normalized[i];
    if (!Number.isInteger(entry.id) || entry.id < 0 || entry.id > 0xffffffff) {
      throw new RangeError('STF entry id must be a uint32');
    }
    if (!Number.isInteger(entry.crc) || entry.crc < 0 || entry.crc > 0xffffffff) {
      throw new RangeError('STF entry crc must be a uint32');
    }
    if (typeof entry.key !== 'string' || typeof entry.value !== 'string') {
      throw new TypeError('STF entry key and value must be strings');
    }
    if (typeof entry.value.isWellFormed === 'function' && !entry.value.isWellFormed()) {
      throw new TypeError('STF entry value must be well-formed UTF-16');
    }
    if (typeof entry.key.isWellFormed === 'function' && !entry.key.isWellFormed()) {
      throw new TypeError('STF entry key must be well-formed UTF-16');
    }
    if (seenIds.has(entry.id)) {
      throw new RangeError('Duplicate STF entry id');
    }
    seenIds.add(entry.id);
    if (duplicateKeyPolicy === 'error') {
      const lowerKey = entry.key.toLowerCase();
      if (seenKeys.has(lowerKey)) {
        throw new RangeError('Duplicate STF entry key');
      }
      seenKeys.add(lowerKey);
    }
    if (entry.id > maxId) maxId = entry.id;

    const valBytes = encodeUtf16LE(entry.value);
    const valHeader = new Uint8Array(12);
    const vhView = makeView(valHeader);
    vhView.setUint32(0, entry.id, true);
    vhView.setUint32(4, entry.crc, true);
    vhView.setUint32(8, entry.value.length, true);
    valueParts.push(valHeader, valBytes);

    const keyBytes = textEncoder.encode(entry.key);
    const keyHeader = new Uint8Array(8);
    const khView = makeView(keyHeader);
    khView.setUint32(0, entry.id, true);
    khView.setUint32(4, keyBytes.byteLength, true);
    keyParts.push(keyHeader, keyBytes);
  }

  const computedNextUid = nextUid === undefined ? (normalized.length > 0 ? maxId + 1 : 1) : nextUid;
  if (!Number.isInteger(computedNextUid) || computedNextUid < 0 || computedNextUid > 0xffffffff) {
    throw new RangeError('STF nextUid must be a uint32');
  }

  const hView = makeView(header);
  hView.setUint32(0, STF_MAGIC, true);
  header[4] = version;
  hView.setUint32(5, computedNextUid, true);
  hView.setUint32(9, normalized.length, true);

  const allParts = [header];
  for (let i = 0; i < valueParts.length; i += 1) allParts.push(valueParts[i]);
  for (let i = 0; i < keyParts.length; i += 1) allParts.push(keyParts[i]);
  return concatUint8Arrays(allParts);
}

// 5. Prototype-safe, HTML-escaped STF token lookup and prose formatter.
function escapeHtml(str) {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function stripControls(str) {
  return str.replace(/[\x00-\x1f\x7f]+/g, ' ');
}

const FORBIDDEN_STF_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeLookup(container, key) {
  if (!container || typeof key !== 'string' || key.length === 0) return undefined;
  if (container instanceof Map) {
    if (container.has(key)) return container.get(key);
    const lower = key.toLowerCase();
    if (container.has(lower)) return container.get(lower);
    return undefined;
  }
  if (typeof container === 'object') {
    const lower = key.toLowerCase();
    if (!FORBIDDEN_STF_KEYS.has(lower) && Object.prototype.hasOwnProperty.call(container, key)) return container[key];
    if (!FORBIDDEN_STF_KEYS.has(lower) && Object.prototype.hasOwnProperty.call(container, lower)) return container[lower];
    return undefined;
  }
  return undefined;
}

export function formatStfToken(table, key, proseArgs) {
  const rawTemplate = safeLookup(table, key);
  if (typeof rawTemplate !== 'string') return '';

  const sanitized = stripControls(rawTemplate);
  const replaced = sanitized.replace(/%([A-Z]{2})|\{([a-zA-Z0-9_]+)\}/g, (match, code, name) => {
    const token = code || name;
    const arg = safeLookup(proseArgs, token);
    if (arg === undefined || arg === null) return match;
    if (typeof arg === 'symbol') return match;
    let text;
    try {
      text = String(arg);
    } catch {
      return match;
    }
    return stripControls(text);
  });

  // Escape the entire composed string so neither template text nor substituted
  // arguments can inject HTML or script markup.
  return escapeHtml(replaced);
}
