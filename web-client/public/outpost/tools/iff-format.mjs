// SWG IFF framing, independent of the UI. See sharedFile/src/shared/Iff.cpp.
// Only the framing is big-endian. A chunk's schema belongs to its consumer.
export const IFF_VERSION = 1;
export const IFF_LIMITS = Object.freeze({ maxBytes: 32 * 1024 * 1024, maxNodes: 65536, maxDepth: 64 });

// Keep byte storage private. A parsed document is immutable even if the caller
// later overwrites a Node Buffer, a subarray, or the result of exportIff().
const storage = new WeakMap();

function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input instanceof Uint8Array && input.buffer instanceof ArrayBuffer) return input;
  throw new TypeError('Expected an ArrayBuffer or Uint8Array backed by an ArrayBuffer.');
}

function source(doc) {
  const bytes = storage.get(doc);
  if (!bytes) throw new TypeError('Use a document returned by parseIff().');
  return bytes;
}

function nodeAt(doc, id) {
  source(doc);
  if (!Number.isInteger(id) || !doc.nodes[id]) throw new RangeError('Unknown IFF block.');
  return doc.nodes[id];
}

function checkSize(size) {
  if (!size) throw new Error('The file is empty.');
  if (size > IFF_LIMITS.maxBytes) throw new RangeError('SWG IFF files up to 32 MiB are supported.');
}

function malformed(offset, message) {
  throw new Error(`At file offset 0x${offset.toString(16).toUpperCase()} · ${message}`);
}

function tagAt(data, at) {
  const tag = String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);
  // Tag.h allows space or NUL padding. Reject binary tag encodings instead of
  // treating arbitrary buffers or pad bytes as editable chunk headers.
  if (!/^[ -~]+\0*$/.test(tag) || !/[^ \0]/.test(tag)) malformed(at, 'Unsupported four-byte tag.');
  return tag;
}

function parseOwned(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nodes = [];

  function blocks(start, end, parent, depth) {
    const siblings = [];
    const counts = new Map();
    for (let at = start; at < end;) {
      if (depth > IFF_LIMITS.maxDepth) malformed(at, 'Nesting exceeds 64 levels.');
      if (nodes.length >= IFF_LIMITS.maxNodes) malformed(at, 'More than 65,536 blocks.');
      if (end - at < 8) malformed(at, 'Incomplete block header or unexpected trailing bytes.');
      const header = tagAt(data, at);
      const length = view.getUint32(at + 4, false);
      const next = at + 8 + length;
      if (next > end) malformed(at, 'Block extends past the end of its container.');
      const form = header === 'FORM';
      if (form && length < 4) malformed(at, 'FORM is missing its four-byte type.');
      const tag = form ? tagAt(data, at + 8) : header;
      const dataOffset = at + (form ? 12 : 8);
      const kind = form ? 'form' : 'chunk';
      const key = kind + tag;
      const occurrence = (counts.get(key) || 0) + 1;
      counts.set(key, occurrence);
      const id = nodes.length;
      const node = {
        id, parent, depth, kind, tag, occurrence,
        offset: at, length, dataOffset, end: next
      };
      siblings.push(id);
      nodes.push(node);
      node.children = form ? blocks(dataOffset, next, id, depth + 1) : Object.freeze([]);
      Object.freeze(node);
      at = next; // SWG Iff::exitChunk advances by exactly eight bytes plus length.
    }
    return Object.freeze(siblings);
  }

  const roots = blocks(0, data.length, null, 0);
  const doc = Object.freeze({ version: IFF_VERSION, size: data.length, roots, nodes: Object.freeze(nodes) });
  storage.set(doc, data);
  return doc;
}

export function parseIff(input) {
  const data = bytesOf(input);
  checkSize(data.length);
  return parseOwned(new Uint8Array(data));
}

export function exportIff(doc) {
  return source(doc).slice();
}

export function iffPath(doc, id) {
  const parts = [];
  for (let node = nodeAt(doc, id); node; node = node.parent === null ? null : doc.nodes[node.parent]) {
    const name = encodeURIComponent(node.tag);
    parts.push(`${node.kind === 'form' ? 'FORM' : 'CHUNK'} ${name}[${node.occurrence}]`);
  }
  return parts.reverse().join(' / ');
}

function range(doc, id, offset, length) {
  const node = nodeAt(doc, id);
  if (node.kind !== 'chunk') throw new Error('Select a chunk. FORM headers are read-only.');
  if (length === undefined) length = node.length - offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > node.length ||
      !Number.isSafeInteger(length) || length < 0 || length > node.length - offset) {
    throw new RangeError(`Keep the byte range inside this ${node.length}-byte chunk.`);
  }
  return { node, at: node.dataOffset + offset, length };
}

export function chunkBytes(doc, id, offset = 0, length) {
  const r = range(doc, id, offset, length);
  return source(doc).slice(r.at, r.at + r.length);
}

export function replaceIffRange(doc, id, offset, length, replacement) {
  if (length === undefined) throw new TypeError('Specify the number of bytes to replace.');
  const { node, at } = range(doc, id, offset, length);
  const bytes = bytesOf(replacement);
  const delta = bytes.length - length;
  checkSize(doc.size + delta);
  const original = source(doc);
  const output = new Uint8Array(doc.size + delta);
  output.set(original.subarray(0, at));
  output.set(bytes, at);
  output.set(original.subarray(at + length), at + bytes.length);

  // Every affected header precedes the edit. Like Iff::adjustDataAsNeeded,
  // preserve the FORM type in its declared size and leave all siblings alone.
  if (delta) {
    const view = new DataView(output.buffer);
    for (let block = node; block; block = block.parent === null ? null : doc.nodes[block.parent]) {
      view.setUint32(block.offset + 4, block.length + delta, false);
    }
  }
  return parseOwned(output);
}

// Match within each parent, so two DATA chunks in different forms never
// replace each other. Number repeated sibling tags in file order.
export function compareIff(before, after) {
  const left = source(before);
  const right = source(after);
  const changes = [];
  const key = node => node.kind + node.tag + node.occurrence;

  function unmatched(doc, id, added) {
    changes.push({
      status: added ? 'added' : 'removed',
      before: added ? null : id, after: added ? id : null,
      moved: false, firstDifference: null
    });
    for (const child of doc.nodes[id].children) unmatched(doc, child, added);
  }

  function compareSiblings(oldIds, newIds) {
    // Compare ranks among common keys. An inserted or removed sibling alone
    // must not flag all the following blocks as moves.
    const newKeys = new Set(newIds.map(id => key(after.nodes[id])));
    const ranks = new Map();
    for (const id of oldIds) {
      const name = key(before.nodes[id]);
      if (newKeys.has(name)) ranks.set(name, { id, rank: ranks.size });
      else unmatched(before, id, false);
    }
    let rank = 0;
    for (const id of newIds) {
      const b = after.nodes[id];
      const match = ranks.get(key(b));
      if (!match) {
        unmatched(after, id, true);
        continue;
      }
      const a = before.nodes[match.id];
      const moved = match.rank !== rank++;
      let firstDifference = null;
      if (b.kind === 'chunk') {
        const common = Math.min(a.length, b.length);
        let i = 0;
        while (i < common && left[a.dataOffset + i] === right[b.dataOffset + i]) ++i;
        if (i !== common || a.length !== b.length) firstDifference = i;
      }
      if (moved || firstDifference !== null) {
        changes.push({
          status: firstDifference === null ? 'moved' : 'changed',
          before: a.id, after: b.id, moved, firstDifference
        });
      }
      if (b.kind === 'form') compareSiblings(a.children, b.children);
    }
  }

  compareSiblings(before.roots, after.roots);
  return changes;
}

export function parseHex(text) {
  if (typeof text !== 'string' || /[^0-9a-fA-F \t\r\n]/.test(text)) {
    throw new Error('Use hexadecimal byte pairs separated by optional spaces.');
  }
  const compact = text.replace(/\s/g, '');
  if (compact.length % 2) throw new Error('Each hexadecimal byte needs two digits.');
  const bytes = new Uint8Array(compact.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

// One result per matching block. Keep search linear even for long runs of
// identical bytes. Text is a literal, case-sensitive sequence of ASCII bytes.
export function findIff(doc, query, mode = 'tag', scope) {
  const data = source(doc);
  if (typeof query !== 'string' || !query || query.length > 256) {
    throw new Error('Enter between 1 and 256 characters to search.');
  }
  if (mode === 'tag') {
    if (scope !== undefined) throw new Error('A chunk range can only be used with text or hex search.');
    const term = query.toLowerCase();
    return doc.nodes.filter(node => node.tag.toLowerCase().includes(term))
      .map(node => ({ id: node.id, offset: null }));
  }
  if (!['text', 'hex'].includes(mode)) throw new Error('Unknown search mode.');
  if (mode === 'text' && /[^ -~]/.test(query)) throw new Error('Search for printable ASCII text or use hex bytes.');
  const needle = mode === 'hex' ? parseHex(query) : new TextEncoder().encode(query);
  if (!needle.length) throw new Error('Enter at least one byte to search.');
  const prefix = new Uint16Array(needle.length);
  for (let i = 1, j = 0; i < needle.length; i++) {
    while (j && needle[i] !== needle[j]) j = prefix[j - 1];
    if (needle[i] === needle[j]) j++;
    prefix[i] = j;
  }
  const matches = [];
  const within = scope === undefined ? null : range(doc, scope.id, scope.offset ?? 0);
  for (const node of within ? [within.node] : doc.nodes) {
    if (node.kind !== 'chunk' || node.length < needle.length) continue;
    for (let i = within?.at ?? node.dataOffset, j = 0; i < node.end; i++) {
      while (j && data[i] !== needle[j]) j = prefix[j - 1];
      if (data[i] === needle[j]) j++;
      if (j === needle.length) {
        matches.push({ id: node.id, offset: i + 1 - j - node.dataOffset });
        break;
      }
    }
  }
  return matches;
}

// Interpretations offered by the native reader, not inferred field types.
// Iff::read_misc copies the scalar bytes directly on little-endian targets.
const scalars = {
  u8: 'Uint8', i8: 'Int8', u16: 'Uint16', i16: 'Int16',
  u32: 'Uint32', i32: 'Int32', f32: 'Float32'
};
export const IFF_FIELDS = Object.freeze([...Object.keys(scalars), 'ascii']);
const maxString = 16384;

function scalar(type) {
  if (typeof type !== 'string' || !Object.hasOwn(scalars, type)) throw new Error('Unknown scalar type.');
  return { width: Number(type.slice(1)) / 8, method: scalars[type] };
}

export function readIffField(doc, id, offset, type) {
  if (type === 'ascii') {
    const { node, at } = range(doc, id, offset, 0);
    const data = source(doc);
    const limit = Math.min(node.end, at + maxString + 1);
    for (let i = at; i < limit; ++i) {
      if (!data[i]) {
        const value = new TextDecoder().decode(data.subarray(at, i));
        return { value, length: i - at + 1 };
      }
      if (data[i] < 32 || data[i] > 126) break;
    }
    throw new Error('No printable, NUL-terminated ASCII string of up to 16,384 characters here.');
  }
  const { width, method } = scalar(type);
  const { at } = range(doc, id, offset, width);
  return { value: new DataView(source(doc).buffer)['get' + method](at, true), length: width };
}

export function encodeIffField(type, value) {
  if (type === 'ascii') {
    if (typeof value !== 'string' || value.length > maxString || /[^ -~]/.test(value)) {
      throw new Error('Use up to 16,384 printable ASCII characters. The editor adds the NUL terminator.');
    }
    return new TextEncoder().encode(value + '\0');
  }
  const { width, method } = scalar(type);
  if (typeof value !== 'number' && typeof value !== 'string') throw new TypeError('Enter a number.');
  const raw = typeof value === 'number' && Object.is(value, -0) ? '-0' : String(value).trim();
  const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i;
  const integer = /^(?:[+-]?[0-9]+|0x[\da-f]+)$/i;
  const number = Number(raw);
  if (type === 'f32') {
    const rounded = Math.fround(number);
    // Extremely small decimal strings can underflow in Number() itself.
    if (!decimal.test(raw) || !Number.isFinite(rounded) ||
        (rounded === 0 && /[1-9]/.test(raw.split(/e/i)[0]))) {
      throw new RangeError('Enter a finite number in the Float32 range.');
    }
  } else {
    const signed = type.startsWith('i');
    const limit = 2 ** (width * 8 - Number(signed));
    const min = signed ? -limit : 0;
    if (!integer.test(raw) || !Number.isInteger(number) || number < min || number >= limit) {
      throw new RangeError(`Enter an integer from ${min} to ${limit - 1}.`);
    }
  }
  const bytes = new Uint8Array(width);
  new DataView(bytes.buffer)['set' + method](0, number, true);
  return bytes;
}
