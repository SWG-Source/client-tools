// Native SearchTree and SearchTOC each use a 36-byte header and 24-byte records,
// apart from names, payloads, optional compression and the TREE 0005 trailer.
// This module never opens member files or reads archive payloads.
const HEADER = 36;
const RECORD = 24;
const MiB = 1024 * 1024;
const MAX_INT = 0x7fffffff;
const MAX_INDEX = 64 * MiB;
const MAX_RECORDS = 500000;
const MAX_PATH = 511;
const encoder = new TextEncoder();
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// Only fixed explanations and numeric fields belong in an index diagnostic.
// A gateway may show one to players without disclosing local paths or names.
export class TreIndexError extends Error {}

function check(condition, message) {
  if (!condition) throw new TreIndexError(message);
}

// Crc::calculate in sharedFoundation uses the high byte first.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i << 24;
  for (let bit = 0; bit < 8; bit++) n = (n << 1) ^ (n < 0 ? 0x04c11db7 : 0);
  return n;
});

export function pathCrc(path) {
  let crc = -1;
  for (let i = 0; i < path.length; i++) {
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ path.charCodeAt(i)];
  }
  return ~crc >>> 0;
}

export function trePath(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH,
    'Use a relative game path with 1 to 511 characters.');
  const path = value.replaceAll('\\', '/').replace(/[A-Z]/g, c => c.toLowerCase());
  check(!/[\x00-\x1f\x7f-\x9f:\u0100-\uffff]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..'),
    'Use a relative game path without empty folders, drive letters or parent directories.');
  return path;
}

function readName(bytes, offset) {
  check(offset >= 0 && offset < bytes.length && (!offset || bytes[offset - 1] === 0),
    'A path starts outside a name boundary.');
  const end = bytes.subarray(offset, offset + MAX_PATH + 1).indexOf(0);
  check(end > 0, 'A path is empty, too long or missing its terminator.');
  return String.fromCharCode(...bytes.subarray(offset, offset + end));
}

function blockRange(file, offset, size) {
  check(offset >= 0 && size >= 0 && offset + size <= file.size,
    'An index block extends outside the selected file.');
  return file.slice(offset, offset + size);
}

async function plainBytes(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  check(bytes.length === blob.size, 'The selected file changed during the read.');
  return bytes;
}

async function readBlock(blob, method, expected, signal) {
  signal?.throwIfAborted();
  if (method === 0) {
    check(blob.size === expected, 'An uncompressed index block has the wrong size.');
    return plainBytes(blob);
  }
  check(method === 2, `Unsupported index compression method ${method}. Choose a stored or zlib index.`);
  check(typeof DecompressionStream === 'function', 'This browser cannot open zlib indexes. Use a browser with DecompressionStream support.');
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const bytes = new Uint8Array(expected);
  let cursor = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      check(cursor + value.length <= expected, 'An index block expanded beyond its declared size.');
      bytes.set(value, cursor);
      cursor += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  check(cursor === expected, 'An index block did not expand to its declared size.');
  return bytes;
}

function header(bytes) {
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  check(magic !== 'EERT6000', 'TREE 0006 has no internal index. Open its matching .toc file here instead.');
  const toc = magic === ' COT1000';
  check(toc || magic === 'EERT4000' || magic === 'EERT5000',
    'Choose a TREE 0004 or 0005 archive, or a TOC 0001 index.');
  const view = new DataView(bytes.buffer);
  const word = at => view.getUint32(at, true);
  const count = word(toc ? 12 : 8);
  const members = toc ? word(28) : 0;
  const memberBytes = toc ? word(32) : 0;
  const tableOffset = toc ? HEADER + memberBytes : word(12);
  const tableCodec = toc ? bytes[8] : word(16);
  const namesCodec = toc ? bytes[9] : word(24);
  // For a stored block SearchTree uses the decoded size. SearchTOC does
  // the same for records, but reads the declared size of the names.
  const declaredTable = word(toc ? 16 : 20);
  const tableBytes = tableCodec ? declaredTable : count * RECORD;
  const decodedNames = word(toc ? 24 : 32);
  const declaredNames = word(toc ? 20 : 28);
  const namesBytes = toc || namesCodec ? declaredNames : decodedNames;
  check(count > 0 && count <= MAX_RECORDS, 'Choose an index with 1 to 500,000 records.');
  check(!toc || (members > 0 && members <= 65536 && memberBytes >= 2 * members),
    'The TOC archive-name table is invalid.');
  check(tableOffset >= HEADER && tableBytes > 0 && namesBytes > 0 && decodedNames >= 2 * count,
    'The archive header has invalid offsets or lengths.');
  check((!declaredTable || declaredTable === tableBytes) && (!declaredNames || declaredNames === namesBytes),
    'The declared and decoded sizes disagree for an uncompressed index block.');
  check(tableBytes + namesBytes + memberBytes <= MAX_INDEX &&
    count * RECORD + decodedNames + memberBytes <= MAX_INDEX,
    'This index exceeds the 64 MiB metadata limit.');
  return {
    format: toc ? 'TOC' : 'TREE', version: magic.slice(4).split('').reverse().join(''),
    count, members, memberBytes, tableOffset, tableCodec, tableBytes, namesCodec, namesBytes, decodedNames
  };
}

function readMembers(bytes, count) {
  const members = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const name = trePath(readName(bytes, at));
    check(name.endsWith('.tre'), 'An archive name in the TOC is invalid.');
    members.push(name);
    at += name.length + 1;
  }
  check(at === bytes.length, 'The TOC archive names do not match their declared count.');
  return members;
}

const hex = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, '0'));
function checksum(bytes, offset) {
  const result = Array.from(bytes.subarray(offset, offset + 16), n => hex[n]).join('');
  return result === '00000000000000000000000000000000' ? null : result;
}

/** Read metadata from a File or Blob. Only installation coverage opts into
 * per-path TOC ambiguity. Archive inspection and packaging remain strict. */
export async function readTreIndex(file, { signal, onProgress, markTocDuplicates = false } = {}) {
  check(file instanceof Blob && file.size >= HEADER && file.size <= MAX_INT,
    'Choose an archive between 36 bytes and 2,147,483,647 bytes.');
  const info = header(await plainBytes(blockRange(file, 0, HEADER)));
  const toc = info.format === 'TOC';
  const namesOffset = info.tableOffset + info.tableBytes;
  const trailerOffset = namesOffset + info.namesBytes;
  check(trailerOffset <= file.size, 'The selected file ends before its index is complete.');
  const memberNames = toc
    ? readMembers(await plainBytes(blockRange(file, HEADER, info.memberBytes)), info.members) : [];
  const table = await readBlock(blockRange(file, info.tableOffset, info.tableBytes),
    info.tableCodec, info.count * RECORD, signal);
  const names = await readBlock(blockRange(file, namesOffset, info.namesBytes),
    info.namesCodec, info.decodedNames, signal);
  const trailerBytes = file.size - trailerOffset;
  const hashes = info.version === '0005' && trailerBytes === 16 * info.count
    ? await plainBytes(blockRange(file, trailerOffset, trailerBytes)) : null;
  const records = new DataView(table.buffer);
  const word = at => records.getUint32(at, true);
  const entries = new Map();
  let nextName = 0, previousCrc = 0, previousPath = '', crcErrors = 0, sorted = true;
  for (let i = 0; i < info.count; i++) {
    if (i % 8192 === 0) {
      onProgress?.(i, info.count);
      if (i) await tick();
      signal?.throwIfAborted();
    }
    const at = i * RECORD;
    const crc = word(at + (toc ? 4 : 0));
    const size = word(at + (toc ? 16 : 4));
    const offset = word(at + (toc ? 12 : 8));
    const method = toc ? table[at] : word(at + 12);
    const stored = method ? word(at + (toc ? 20 : 16)) : size;
    const path = trePath(readName(names, toc ? nextName : word(at + 20)));
    if (toc) {
      // A TOC stores byte lengths in the filename field. TREE stores offsets.
      check(path.length === word(at + 8), `Record ${i + 1} has a mismatched path length.`);
      nextName += path.length + 1;
    }
    // SearchTOC::localExists skips either sentinel before looking up storage.
    // Its fields never authorize a payload read. A TREE tombstone instead
    // hides lower mounts and keeps the original TREE validation below.
    const unavailable = toc && (!size || !offset);
    const member = toc ? memberNames[records.getUint16(at + 2, true)] ?? null : null;
    if (!unavailable) {
      check(!toc || member, `Record ${i + 1} points to an unknown archive.`);
      check(method === 0 || method === 2, `Record ${i + 1} has an unsupported compression method.`);
      check(size <= MAX_INT && (size
        ? stored > 0 && offset >= (toc ? 1 : HEADER) && offset + stored <= (toc ? MAX_INT : info.tableOffset)
        : stored === 0), `Record ${i + 1} has an invalid data range.`);
    }
    const prior = entries.get(path);
    check(!prior || (toc && markTocDuplicates === true), `Record ${i + 1} duplicates another virtual path.`);
    const crcValid = pathCrc(path) === crc;
    if (!crcValid) crcErrors++;
    if (previousCrc > crc || (previousCrc === crc && previousPath > path)) sorted = false;
    previousCrc = crc;
    previousPath = path;
    if (prior) {
      // SearchTOC stops at its first binary-search match. If all copies
      // have a zero length or offset, every match falls through to lower
      // mounts. Otherwise do not guess a winner or expose a payload range.
      const allUnavailable = unavailable && prior.marker === 'unavailable';
      entries.set(path, { path, marker: allUnavailable ? 'unavailable' : 'ambiguous' });
      continue;
    }
    entries.set(path, { path, crc, crcValid, size, stored, offset, method, member,
      marker: unavailable ? 'unavailable' : size ? null : 'deleted',
      storedMd5: hashes && size ? checksum(hashes, i * 16) : null });
  }
  check(!toc || nextName === names.length, 'The TOC path table has unreferenced names.');
  onProgress?.(info.count, info.count);
  return { ...info, bytes: file.size, memberNames, trailerBytes, checksums: Boolean(hashes),
    sorted, crcErrors, entries };
}

/** Metadata lookup includes deletion markers and malformed-CRC records for inspection. */
export function lookupTre(index, path) {
  return index.entries.get(trePath(path)) ?? null;
}

function comparison(a, b) {
  if (!a) return 'b';
  if (!b) return 'a';
  if (a.marker || b.marker) return 'marker';
  if (a.size !== b.size) return 'size';
  if (a.storedMd5 && b.storedMd5) {
    if (a.storedMd5 !== b.storedMd5) return 'checksumDiff';
    if (a.method === b.method && a.stored === b.stored) return 'checksum';
  }
  return 'shared';
}

/** Yield each distinct path once, in index order. Neither side has load priority. */
export function* compareTre(left, right) {
  if (left) for (const [path, a] of left.entries) {
    const b = right?.entries.get(path) ?? null;
    yield { path, a, b, status: comparison(a, b) };
  }
  if (right) for (const [path, b] of right.entries) {
    if (!left?.entries.has(path)) yield { path, a: null, b, status: 'b' };
  }
}

// Keep originals separate from the read-only archive indexes. These extensions
// cover loose art, model, palette, table and localization data, never scripts.
export const treIffExtensions = Object.freeze([
  '.iff', '.sht', '.pal', '.msh', '.lod', '.apt', '.pob',
  '.flr', '.ilf', '.cmp', '.sat', '.lmg', '.mgn', '.skt', '.ans', '.cdf', '.lat',
  '.eft', '.trn', '.sfp', '.ws'
]);
export const treExtensions = Object.freeze(['.dds', '.tga', '.stf', ...treIffExtensions]);
export const treLimits = Object.freeze({ files: 128, perFile: 32 * MiB, total: 128 * MiB });

function checkInput(condition, message) {
  if (!condition) throw new Error(message);
}

export function creatorPath(file, target) {
  checkInput(typeof File === 'function' && file instanceof File, 'Choose a loose file from this device.');
  checkInput(file.size > 0 && file.size <= treLimits.perFile, 'Each file must contain data and be at most 32 MiB.');
  const ext = treExtensions.find(suffix => file.name.toLowerCase().endsWith(suffix));
  checkInput(ext, 'Choose an allowed data format. Archives and scripts cannot be packed.');
  const path = trePath(target);
  checkInput(path.endsWith(ext), `Keep the original ${ext} extension on the target path.`);
  checkInput(path.split('/').every(part => /^[a-z0-9_-][a-z0-9_. -]*$/.test(part) &&
    !/[ .]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(part)),
    'Use ordinary game folders and filenames with letters, numbers, dots, spaces, underscores or hyphens.');
  return path;
}

/** Validate the entire draft without opening any of its files. */
export function planTre(items) {
  checkInput(Array.isArray(items) && items.length && items.length <= treLimits.files,
    'Choose between 1 and 128 loose files.');
  const paths = new Set();
  let namesBytes = 0, tableOffset = HEADER;
  const records = items.map(({ file, path: target }) => {
    const path = creatorPath(file, target);
    checkInput(!paths.has(path), `More than one file targets ${path}. Give each file a unique path.`);
    paths.add(path);
    namesBytes += path.length + 1;
    tableOffset += file.size;
    checkInput(tableOffset - HEADER <= treLimits.total, 'Keep the combined file contents at or below 128 MiB.');
    return { file, path, crc: pathCrc(path) };
  });
  records.sort((a, b) => a.crc - b.crc || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const tableBytes = RECORD * records.length;
  return { records, namesBytes, tableOffset, tableBytes,
    bytes: tableOffset + tableBytes + namesBytes + 16 * records.length };
}

// TREE 0005 places a 16-byte MD5 value for each stored file after the names.
// This legacy format field is for interoperability only. Web Crypto omits MD5.
const shifts = [7,12,17,22, 5,9,14,20, 4,11,16,23, 6,10,15,21];
const constants = Uint32Array.from({ length: 64 }, (_, i) => Math.abs(Math.sin(i + 1)) * 2 ** 32);

async function storedChecksum(bytes, signal) {
  const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  const full = bytes.length - bytes.length % 64;
  const body = new DataView(bytes.buffer, bytes.byteOffset, full);
  const padding = new Uint8Array(bytes.length - full < 56 ? 64 : 128);
  padding.set(bytes.subarray(full));
  padding[bytes.length - full] = 0x80;
  const end = new DataView(padding.buffer);
  end.setBigUint64(padding.length - 8, BigInt(bytes.length) * 8n, true);
  for (let block = 0; block < full + padding.length; block += 64) {
    if (block && block % MiB === 0) {
      await tick();
      signal?.throwIfAborted();
    }
    const data = block < full ? body : end;
    const at = block < full ? block : block - full;
    let a = state[0], b = state[1], c = state[2], d = state[3];
    for (let i = 0; i < 64; i++) {
      let mix, word;
      if (i < 16) {
        mix = (b & c) | (~b & d);
        word = i;
      } else if (i < 32) {
        mix = (d & b) | (~d & c);
        word = (5 * i + 1) & 15;
      } else if (i < 48) {
        mix = b ^ c ^ d;
        word = (3 * i + 5) & 15;
      } else {
        mix = c ^ (b | ~d);
        word = (7 * i) & 15;
      }
      const x = (a + mix + data.getUint32(at + word * 4, true) + constants[i]) | 0;
      const s = shifts[(i >>> 4) * 4 + (i & 3)];
      const next = b + ((x << s) | (x >>> (32 - s)));
      a = d;
      d = c;
      c = b;
      b = next | 0;
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
  }
  const digest = new DataView(new ArrayBuffer(16));
  state.forEach((word, i) => digest.setUint32(i * 4, word, true));
  return new Uint8Array(digest.buffer);
}

/** Create an uncompressed TREE 0005 from explicitly approved, independent files. */
export async function createTre(items, { approved, onProgress, signal } = {}) {
  checkInput(approved === true, 'Confirm that you created these files or have permission to package them.');
  const { records, namesBytes, tableOffset, tableBytes } = planTre(items);
  const header = new DataView(new ArrayBuffer(HEADER));
  new Uint8Array(header.buffer).set(encoder.encode('EERT5000'));
  header.setUint32(8, records.length, true);
  header.setUint32(12, tableOffset, true);
  header.setUint32(20, tableBytes, true);
  header.setUint32(28, namesBytes, true);
  header.setUint32(32, namesBytes, true);
  const table = new DataView(new ArrayBuffer(tableBytes));
  const names = new Uint8Array(namesBytes);
  const checksums = new Uint8Array(records.length * 16);
  const parts = [header];
  let offset = HEADER, nameOffset = 0;
  for (const [i, { file, path, crc }] of records.entries()) {
    signal?.throwIfAborted();
    onProgress?.(i, records.length);
    const bytes = await plainBytes(file);
    const prefix = String.fromCharCode(...bytes.subarray(0, 4));
    checkInput(prefix !== 'EERT' && prefix !== ' COT' && !prefix.startsWith('MZ'),
      'An input looks like an archive or program. Choose only loose data files.');
    checksums.set(await storedChecksum(bytes, signal), i * 16);
    parts.push(new Blob([bytes]));
    const at = i * RECORD;
    table.setUint32(at, crc, true);
    table.setUint32(at + 4, file.size, true);
    table.setUint32(at + 8, offset, true);
    // Stored files have zero compressor and zero compressed length.
    table.setUint32(at + 20, nameOffset, true);
    names.set(encoder.encode(path), nameOffset);
    nameOffset += path.length + 1;
    offset += file.size;
  }
  signal?.throwIfAborted();
  onProgress?.(records.length, records.length);
  return new Blob([...parts, table, names, checksums], { type: 'application/octet-stream' });
}
