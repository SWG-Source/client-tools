import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importsSharedMemory64, WIDTH_PREFIX } from '../lib/native-width.js';
import { coverageCLI, nativeCoverage } from '../lib/native-coverage.js';

const COVERAGE_URL = new URL('../lib/native-coverage.js', import.meta.url).href;
const CLI_ERR = '--native-coverage requires a local JSON watch list (up to 256 KiB).';
const KEY_ERR = 'Expected 1–512 distinct lower-case virtual asset keys.';
const INDEX_ERR = 'Coverage unavailable: incomplete or changed archive index';

// Deterministic Mulberry32 PRNG only.
function makeRng(seed = 0x51a7c0de) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'w10-post-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileStamp(filePath) {
  const s = statSync(filePath, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

// ============================================================================
// Wasm binary helpers
// ============================================================================

const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const VALID_REFTYPES = [0x70, 0x6f, 0x69]; // funcref, externref, exnref
const VALID_TABLE_FLAGS = [0, 1, 4, 5];

function encodeULEB128(value) {
  let v = BigInt(value);
  if (v < 0n) throw RangeError('negative LEB128 input');
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function encodeOverlongULEB128(value, totalBytes) {
  const canonical = encodeULEB128(value);
  if (canonical.length > totalBytes) throw RangeError('value does not fit');
  const out = canonical.slice();
  if (out.length < totalBytes) {
    out[out.length - 1] |= 0x80;
    while (out.length < totalBytes - 1) out.push(0x80);
    out.push(0x00);
  }
  return out;
}

function encodeName(text) {
  const raw = Buffer.from(text, 'utf8');
  return [...encodeULEB128(raw.length), ...raw];
}

function wasmSection(id, payload) {
  return [id, ...encodeULEB128(payload.length), ...payload];
}

function importEntry(modName, fieldName, desc) {
  const mod = Array.isArray(modName) ? modName : encodeName(modName);
  const field = Array.isArray(fieldName) ? fieldName : encodeName(fieldName);
  return [...mod, ...field, ...desc];
}

function importSection(...entries) {
  return wasmSection(2, [...encodeULEB128(entries.length), ...entries.flat()]);
}

function memDesc(flags = 7, min = 1n, max = 8n) {
  const lo = Array.isArray(min) ? min : encodeULEB128(min);
  const hi = Array.isArray(max) ? max : encodeULEB128(max);
  return [0x02, flags, ...lo, ...hi];
}

function tableDesc(reftype = 0x70, flags = 0, min = 1n, max) {
  const lo = Array.isArray(min) ? min : encodeULEB128(min);
  const hi = max === undefined ? [] : (Array.isArray(max) ? max : encodeULEB128(max));
  return [0x01, reftype, flags, ...lo, ...hi];
}

function globalDesc(valtype = 0x7f, mut = 0) {
  return [0x03, valtype, mut];
}

function tagDesc(attr = 0, typeIdx = 0) {
  const t = Array.isArray(typeIdx) ? typeIdx : encodeULEB128(typeIdx);
  return [0x04, attr, ...t];
}

function buildWasm(...sections) {
  return Uint8Array.from([...WASM_HEADER, ...sections.flat()]);
}

const TYPE_EMPTY_FUNC = wasmSection(1, [1, 0x60, 0, 0]);
const MEM64_IMPORT = importEntry('env', 'memory', memDesc(7, 1n, 8n));
const TABLE_SEC = wasmSection(4, [1, 0x70, 0, 1]);
const MEM_DEF_SEC = wasmSection(5, [1, 0, 1]);
const GLOBAL_SEC = wasmSection(6, [1, 0x7f, 0, 0x41, 0, 0x0b]);
const EXPORT_SEC = wasmSection(7, [0]);
const CUSTOM_SEC = wasmSection(0, [0]);
const TAG_EMPTY_SEC = wasmSection(13, [0]);
const TAG_ONE_SEC = wasmSection(13, [1, 0, 0]);

const INVALID_UTF8_SAMPLES = [
  ['lone continuation 0x80', Buffer.from([0x80])],
  ['overlong 2-byte slash', Buffer.from([0xc0, 0xaf])],
  ['overlong 2-byte nul', Buffer.from([0xc0, 0x80])],
  ['overlong 3-byte', Buffer.from([0xe0, 0x80, 0xaf])],
  ['utf16 high surrogate', Buffer.from([0xed, 0xa0, 0x80])],
  ['utf16 low surrogate', Buffer.from([0xed, 0xbf, 0xbf])],
  ['truncated 2-byte', Buffer.from([0xc2])],
  ['truncated 3-byte', Buffer.from([0xe2, 0x82])],
  ['truncated 4-byte', Buffer.from([0xf0, 0x90, 0x80])],
  ['above U+10FFFF', Buffer.from([0xf4, 0x90, 0x80, 0x80])],
  ['invalid lead 0xfe 0xff', Buffer.from([0xfe, 0xff])],
  ['overlong 4-byte', Buffer.from([0xf0, 0x80, 0x80, 0xaf])],
];

// ============================================================================
// native-coverage fixture helpers
// ============================================================================

function buildToc(archive, entries) {
  const names = Buffer.concat(entries.map(e => Buffer.from(e.key + '\0')));
  const archiveBytes = Buffer.from(archive + '\0');
  const start = 36 + archiveBytes.length;
  const toc = Buffer.alloc(start + entries.length * 24 + names.length);
  toc.write(' COT1000', 0, 'latin1');
  toc.writeUInt32LE(0, 8);
  toc.writeUInt32LE(entries.length, 12);
  toc.writeUInt32LE(archiveBytes.length, 32);
  archiveBytes.copy(toc, 36);
  let nameAt = start + entries.length * 24;
  entries.forEach((entry, i) => {
    const at = start + i * 24;
    toc[at] = entry.method ?? 0;
    toc.writeUInt16LE(0, at + 2);
    toc.writeUInt32LE(entry.offset, at + 12);
    toc.writeUInt32LE(entry.length, at + 16);
    toc.writeUInt32LE(entry.packed ?? 0, at + 20);
    const n = Buffer.from(entry.key + '\0');
    n.copy(toc, nameAt);
    nameAt += n.length;
  });
  return toc;
}

function buildTre(entries, payloadSize = 64) {
  const start = 36 + payloadSize;
  const nameBufs = [];
  const namePtrs = [];
  let cursor = 0;
  for (const e of entries) {
    namePtrs.push(cursor);
    const b = Buffer.from(e.key + '\0');
    nameBufs.push(b);
    cursor += b.length;
  }
  const names = Buffer.concat(nameBufs);
  const tableSize = entries.length * 24;
  const buf = Buffer.alloc(start + tableSize + names.length);
  buf.write('EERT5000', 0, 'latin1');
  [entries.length, start, 0, tableSize, 0, names.length, names.length].forEach((n, i) => {
    buf.writeUInt32LE(n, 8 + i * 4);
  });
  entries.forEach((e, i) => {
    const at = start + i * 24;
    const length = e.length ?? 40;
    const offset = e.offset ?? 36;
    const method = e.method ?? 0;
    const packed = method === 0 ? length : (e.packed ?? length);
    buf.writeUInt32LE(length, at + 4);
    buf.writeUInt32LE(offset, at + 8);
    buf.writeUInt32LE(method, at + 12);
    buf.writeUInt32LE(packed, at + 16);
    buf.writeUInt32LE(namePtrs[i], at + 20);
  });
  names.copy(buf, start + tableSize);
  return { buf, index: buf.subarray(start) };
}

function makeCatalog(folder, {
  key = 'texture/surface.dds',
  looseEntries = [],
  manifestRaw = null,
  archiveBytes = 128,
} = {}) {
  const rows = [];
  const files = [];
  const lookup = new Map();
  let seq = 1;
  const nextId = () => (seq++).toString(16).padStart(32, '0');

  function register(name, role, priority, data, head, indexBytes) {
    const fullPath = join(folder, name);
    writeFileSync(fullPath, data);
    const id = nextId();
    const record = { path: fullPath, length: data.length, stamp: fileStamp(fullPath) };
    lookup.set(id, record);
    files.push({ name, id, bytes: data.length });
    const row = {
      name,
      role,
      priority,
      bytes: data.length,
      head,
      sha256: sha256(data.subarray(0, Math.min(head, data.length))),
    };
    if (indexBytes) row.indexHash = sha256(indexBytes);
    rows.push(row);
    return { id, record, row };
  }

  const toc = buildToc('original.tre', [{ key, offset: 36, length: 40 }]);
  const tocRef = register('sku0_client.toc', 'stock', 0, toc, toc.length);
  const stockRef = register('original.tre', 'stock', null, Buffer.alloc(archiveBytes), 36);
  const built = buildTre([{ key, offset: 36, length: 40 }], 64);
  const sourceRef = register('swgsource_2.0.tre', 'source', 60, built.buf, 36, built.index);

  const loose = [];
  for (const item of looseEntries) {
    const id = nextId();
    const fullPath = join(folder, item.name);
    mkdirSync(join(folder, item.name.split('/').slice(0, -1).join('/')), { recursive: true });
    const data = Buffer.alloc(item.bytes);
    writeFileSync(fullPath, data);
    lookup.set(id, { path: fullPath, length: data.length, stamp: fileStamp(fullPath) });
    loose.push({ name: item.name, id, bytes: item.bytes });
  }

  const catalog = {
    edition: 'source',
    files,
    lookup,
    manifest: manifestRaw !== null ? manifestRaw : JSON.stringify({ files, playerFiles: loose }),
  };
  return { catalog, rows, tocRef, stockRef, sourceRef, loose };
}

function oracleCoverage(ranges, offset, packed, allowEmpty = false) {
  if (packed === 0) return allowEmpty ? 'bounded' : 'none';
  const last = offset + packed;
  let touched = false;
  const sorted = ranges
    .filter(([a, b]) => a < b && a < last && b > offset)
    .sort(([a1, b1], [a2, b2]) => a1 - a2 || b1 - b2);
  if (sorted.length > 0) touched = true;
  let end = offset;
  let inner = offset;
  for (const [a, b] of sorted) {
    if (a <= end) end = Math.max(end, b);
    if (a >= offset && b <= last && a <= inner) inner = Math.max(inner, b);
  }
  if (inner === last) return 'bounded';
  if (end >= last) return 'overlap';
  return touched ? 'partial' : 'none';
}

// ============================================================================
// 1. lib/native-environment.js
// ============================================================================

// ============================================================================
// 2. lib/native-width.js
// ============================================================================

test('native-width: Tag section (id === 13) ordering, prefix boundary, and payload validation gap', () => {
  const orderingCases = [
    ['type + import + empty tag', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_EMPTY_SEC), true],
    ['type + import + one tag', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC), true],
    ['type + import + tag + global', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, GLOBAL_SEC), true],
    ['type + import + custom + tag + custom + global', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), CUSTOM_SEC, TAG_ONE_SEC, CUSTOM_SEC, GLOBAL_SEC), true],
    ['type + import + tag + export', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, EXPORT_SEC), true],
    ['import + tag + memory (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_EMPTY_SEC, MEM_DEF_SEC), false],
    ['import + tag + custom + memory (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, CUSTOM_SEC, MEM_DEF_SEC), false],
    ['import + tag + table (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, TABLE_SEC), false],
    ['import + tag + function (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, wasmSection(3, [0])), false],
    ['import + tag + type (illegal)', buildWasm(importSection(MEM64_IMPORT), TAG_ONE_SEC, TYPE_EMPTY_FUNC), false],
    ['tag before import (illegal)', buildWasm(TYPE_EMPTY_FUNC, TAG_EMPTY_SEC, importSection(MEM64_IMPORT)), false],
    ['duplicate tag sections (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, TAG_EMPTY_SEC), false],
    ['duplicate tag separated by custom (illegal)', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, CUSTOM_SEC, TAG_ONE_SEC), false],
  ];

  for (const [label, bytes, expected] of orderingCases) {
    assert.equal(WebAssembly.validate(bytes), expected, `WebAssembly.validate mismatch: ${label}`);
    assert.equal(importsSharedMemory64(bytes), expected, `importsSharedMemory64 mismatch: ${label}`);
  }

  // Declared length > bytes.length with Tag section extending past WIDTH_PREFIX fails closed.
  {
    const base = buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT));
    const bigTagHeader = Uint8Array.from([13, ...encodeULEB128(WIDTH_PREFIX + 10)]);
    const truncated = new Uint8Array(base.length + bigTagHeader.length);
    truncated.set(base, 0);
    truncated.set(bigTagHeader, base.length);
    assert.equal(importsSharedMemory64(truncated, base.length + bigTagHeader.length + WIDTH_PREFIX + 10), false);
  }

  // Tag section (id === 13) body validation: malformed/truncated Tag payloads fail closed.
  const malformedTagBodies = [
    ['invalid tag attr 0x63', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [1, 99, 0]))],
    ['truncated count=5, 0 entries', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [5]))],
    ['empty 0-byte tag section', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, []))],
    ['truncated tag then global', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [9]), GLOBAL_SEC)],
    ['trailing garbage byte after empty tag', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [0, 0xaa]))],
    ['truncated tag typeidx LEB128', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [1, 0, 0x80]))],
    ['overlong 6-byte tag typeidx LEB128', buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), wasmSection(13, [1, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00]))],
  ];
  for (const [label, bytes] of malformedTagBodies) {
    assert.equal(WebAssembly.validate(bytes), false, `V8 rejects ${label}`);
    assert.equal(importsSharedMemory64(bytes), false, `parser rejects malformed Tag body on ${label}`);
  }
});

test('native-width: case 1 table imports + exnref (0x69), flags, safe-int bounds, and combinations', () => {
  // Exhaustive matrix for table imports including exnref (0x69).
  for (const rt of VALID_REFTYPES) {
    for (const flags of [0, 1, 2, 3, 4, 5, 6, 7, 8, 128, 255]) {
      const hasMax = (flags & 1) === 1;
      const is64 = (flags & 4) === 4;
      const validFlag = VALID_TABLE_FLAGS.includes(flags);
      const wasm = buildWasm(importSection(
        importEntry('env', 'tbl', tableDesc(rt, flags, is64 ? 1n : 1, hasMax ? (is64 ? 4n : 4) : undefined)),
        MEM64_IMPORT,
      ));
      assert.equal(importsSharedMemory64(wasm), validFlag, `rt=0x${rt.toString(16)} flags=${flags}`);
      assert.equal(WebAssembly.validate(wasm), validFlag, `WebAssembly.validate rt=0x${rt.toString(16)} flags=${flags}`);
    }
  }

  // Combined exnref table import + exnref global import (mut 0 and 1) + tag import + shared memory64.
  const combo = buildWasm(
    TYPE_EMPTY_FUNC,
    importSection(
      importEntry('env', 'etbl32', tableDesc(0x69, 1, 0n, 16n)),
      importEntry('env', 'etbl64', tableDesc(0x69, 5, 1n, 64n)),
      importEntry('env', 'eg0', globalDesc(0x69, 0)),
      importEntry('env', 'eg1', globalDesc(0x69, 1)),
      importEntry('env', 'exn', tagDesc(0, 0)),
      MEM64_IMPORT,
    ),
    TAG_ONE_SEC,
    GLOBAL_SEC,
  );
  assert.equal(WebAssembly.validate(combo), true);
  assert.equal(importsSharedMemory64(combo), true);

  // exnref table import with min > max rejected for both 32-bit and 64-bit tables.
  for (const [flags, min, max] of [[1, 5n, 4n], [5, 2n ** 32n + 1n, 2n ** 32n]]) {
    const wasm = buildWasm(importSection(importEntry('env', 't', tableDesc(0x69, flags, min, max)), MEM64_IMPORT));
    assert.equal(importsSharedMemory64(wasm), false);
    assert.equal(WebAssembly.validate(wasm), false);
  }

  // table64 safe-integer boundary: 2^53 - 1 accepted by parser, 2^53 rejected (fail-closed).
  const tblMaxSafe = buildWasm(importSection(importEntry('env', 't', tableDesc(0x69, 4, 2n ** 53n - 1n)), MEM64_IMPORT));
  const tblUnsafe = buildWasm(importSection(importEntry('env', 't', tableDesc(0x69, 4, 2n ** 53n)), MEM64_IMPORT));
  assert.equal(importsSharedMemory64(tblMaxSafe), true);
  assert.equal(importsSharedMemory64(tblUnsafe), false);

  // Invalid tag import attribute (must be 0).
  const badTagAttr = buildWasm(TYPE_EMPTY_FUNC, importSection(importEntry('env', 'e', tagDesc(1, 0)), MEM64_IMPORT));
  assert.equal(importsSharedMemory64(badTagAttr), false);
  assert.equal(WebAssembly.validate(badTagAttr), false);
});

test('native-width: truncated LEB128, overlong LEB128, huge counts, and malformed magic/version', () => {
  // Truncated LEB128 in every parsed field.
  const truncatedCases = [
    ['section size 0x80', buildWasm([2, 0x80])],
    ['section size 0x81 0x80', buildWasm([2, 0x81, 0x80])],
    ['custom section size 0x80', buildWasm([0, 0x80])],
    ['custom section nameLen 0x80', buildWasm(wasmSection(0, [0x80]))],
    ['import count 0x80', buildWasm(wasmSection(2, [0x80]))],
    ['module nameLen 0x80', buildWasm(wasmSection(2, [1, 0x80]))],
    ['field nameLen 0x80', buildWasm(wasmSection(2, [1, ...encodeName('env'), 0x80]))],
    ['func typeIdx 0x80', buildWasm(wasmSection(2, [1, ...encodeName('e'), ...encodeName('f'), 0, 0x80]))],
    ['table32 min 0x80', buildWasm(wasmSection(2, [1, ...encodeName('e'), ...encodeName('t'), 1, 0x69, 0, 0x80]))],
    ['table64 max 0x80', buildWasm(wasmSection(2, [1, ...encodeName('e'), ...encodeName('t'), 1, 0x69, 5, 1, 0x80]))],
    ['memory64 min 0x80', buildWasm(wasmSection(2, [1, ...encodeName('env'), ...encodeName('memory'), 2, 7, 0x80]))],
    ['memory64 max 0x80', buildWasm(wasmSection(2, [1, ...encodeName('env'), ...encodeName('memory'), 2, 7, 1, 0x80]))],
    ['tag typeIdx 0x80', buildWasm(wasmSection(2, [1, ...encodeName('e'), ...encodeName('x'), 4, 0, 0x80]))],
  ];
  for (const [label, wasm] of truncatedCases) {
    assert.equal(importsSharedMemory64(wasm), false, `truncated LEB128 must fail: ${label}`);
    assert.equal(WebAssembly.validate(wasm), false, `V8 must reject: ${label}`);
  }

  // Valid overlong (5-byte u32, 10-byte u64) vs illegal 6-byte u32 / 11-byte u64 LEB128.
  const overlongOk = buildWasm(importSection(
    importEntry('env', 'memory', memDesc(
      7,
      encodeOverlongULEB128(1n, 10),
      encodeOverlongULEB128(8n, 10),
    )),
  ));
  assert.equal(importsSharedMemory64(overlongOk), true);
  assert.equal(WebAssembly.validate(overlongOk), true);

  const overlong6ByteU32 = buildWasm(wasmSection(2, [0x81, 0x80, 0x80, 0x80, 0x80, 0x00, ...MEM64_IMPORT]));
  assert.equal(importsSharedMemory64(overlong6ByteU32), false);
  assert.equal(WebAssembly.validate(overlong6ByteU32), false);

  const overlong11ByteU64 = buildWasm(importSection(
    importEntry('env', 'memory', memDesc(7, [0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00], 8n)),
  ));
  assert.equal(importsSharedMemory64(overlong11ByteU64), false);
  assert.equal(WebAssembly.validate(overlong11ByteU64), false);

  // u32 overflow (2^32) and u64 >= 2^53 / 2^64-1 / huge counts terminate instantaneously.
  const t0 = Date.now();
  const hugeCases = [
    ['import count 0xffffffff', buildWasm(wasmSection(2, encodeULEB128(0xffffffffn)))],
    ['import count 0xffffffff + 1 entry', buildWasm(wasmSection(2, [...encodeULEB128(0xffffffffn), ...MEM64_IMPORT]))],
    ['custom section nameLen 0xffffffff', buildWasm(wasmSection(0, encodeULEB128(0xffffffffn)))],
    ['section size 0xffffffff', buildWasm([2, ...encodeULEB128(0xffffffffn), 0])],
    ['table32 min = 2^32', buildWasm(importSection(importEntry('e', 't', tableDesc(0x69, 0, [0x80, 0x80, 0x80, 0x80, 0x10])), MEM64_IMPORT))],
    ['table64 min = 2^64 - 1', buildWasm(importSection(importEntry('e', 't', tableDesc(0x69, 4, 2n ** 64n - 1n)), MEM64_IMPORT))],
    ['memory64 max = 2^48 + 1', buildWasm(importSection(importEntry('env', 'memory', memDesc(7, 1n, 2n ** 48n + 1n))))],
    ['memory64 max = 2^64 - 1', buildWasm(importSection(importEntry('env', 'memory', memDesc(7, 1n, 2n ** 64n - 1n))))],
    ['section id 0xff', buildWasm([0xff, 0])],
    ['section id 14', buildWasm([14, 0])],
  ];
  for (const [label, wasm] of hugeCases) {
    assert.equal(importsSharedMemory64(wasm), false, `huge case must fail closed: ${label}`);
  }
  assert.ok(Date.now() - t0 < 1000, 'huge counts must fail closed without hanging');

  // Memory64 exact max bound 2^48 accepted by parser; 2^48 + 1 rejected.
  assert.equal(importsSharedMemory64(buildWasm(importSection(importEntry('env', 'memory', memDesc(7, 0n, 2n ** 48n))))), true);
  assert.equal(importsSharedMemory64(buildWasm(importSection(importEntry('env', 'memory', memDesc(7, 2n ** 48n, 2n ** 48n))))), true);
  assert.equal(importsSharedMemory64(buildWasm(importSection(importEntry('env', 'memory', memDesc(7, 0n, 2n ** 48n + 1n))))), false);

  // Malformed magic/version: all truncated lengths 0..7, every single-byte flip, bad versions.
  const validMod = buildWasm(importSection(MEM64_IMPORT));
  for (let len = 0; len < 8; len++) {
    assert.equal(importsSharedMemory64(validMod.subarray(0, len)), false, `header len=${len}`);
  }
  for (let idx = 0; idx < 8; idx++) {
    for (const delta of [0x01, 0x20, 0x80, 0xff]) {
      const mut = validMod.slice();
      mut[idx] ^= delta;
      assert.equal(importsSharedMemory64(mut), false, `header flip idx=${idx} delta=0x${delta.toString(16)}`);
      assert.equal(WebAssembly.validate(mut), false);
    }
  }
  for (const ver of [[0, 0, 0, 0], [2, 0, 0, 0], [1, 1, 0, 0], [1, 0, 1, 0], [1, 0, 0, 1], [0xff, 0xff, 0xff, 0xff]]) {
    const mut = validMod.slice();
    mut.set(ver, 4);
    assert.equal(importsSharedMemory64(mut), false, `bad version ${ver.join('.')}`);
  }

  // Non-Uint8Array and invalid length arguments.
  for (const bad of [null, undefined, '', [], {}, new ArrayBuffer(16), new Int8Array(validMod), 42]) {
    assert.equal(importsSharedMemory64(bad), false);
  }
  for (const badLen of [-1, validMod.length - 1, NaN, Infinity, -Infinity, 2 ** 53, '100', null]) {
    assert.equal(importsSharedMemory64(validMod, badLen), false);
  }
});

test('native-width: Mulberry32 adversarial fuzz (Tag 13, table+exnref, UTF-8, LEB128)', () => {
  const rng = makeRng(0x64b17a55);
  let validHits = 0;
  let falseHits = 0;
  for (let i = 0; i < 200; i++) {
    const mode = i % 5;
    const sections = [];
    let expectValid = true;
    let skipV8Compare = false;

    if (mode === 0) {
      // Type + Import (table with exnref + memory64) + Tag(13) + optional trailing section.
      const rt = pick(rng, VALID_REFTYPES);
      const flags = rng() < 0.75 ? pick(rng, VALID_TABLE_FLAGS) : pick(rng, [2, 3, 6, 7]);
      const hasMax = (flags & 1) === 1;
      const min = BigInt(randInt(rng, 0, 32));
      const max = hasMax ? (rng() < 0.8 ? min + BigInt(randInt(rng, 0, 32)) : (min > 0n ? min - 1n : 0n)) : undefined;
      if (!VALID_TABLE_FLAGS.includes(flags) || (hasMax && min > max)) expectValid = false;
      sections.push(TYPE_EMPTY_FUNC, importSection(importEntry('env', 't', tableDesc(rt, flags, min, max)), MEM64_IMPORT));
      const tail = pick(rng, ['tag', 'tag+global', 'tag+mem', 'tag+table', 'tag+tag', 'none']);
      if (tail === 'tag') sections.push(TAG_ONE_SEC);
      else if (tail === 'tag+global') sections.push(TAG_ONE_SEC, GLOBAL_SEC);
      else if (tail === 'tag+mem') { sections.push(TAG_ONE_SEC, MEM_DEF_SEC); expectValid = false; }
      else if (tail === 'tag+table') { sections.push(TAG_ONE_SEC, TABLE_SEC); expectValid = false; }
      else if (tail === 'tag+tag') { sections.push(TAG_ONE_SEC, TAG_EMPTY_SEC); expectValid = false; }
    } else if (mode === 1) {
      // Custom section with valid vs invalid UTF-8 name.
      const useBadUtf8 = rng() < 0.5;
      const nameBytes = useBadUtf8 ? Array.from(pick(rng, INVALID_UTF8_SAMPLES)[1]) : Array.from(Buffer.from('name'));
      sections.push(wasmSection(0, [nameBytes.length, ...nameBytes, 0xaa]), importSection(MEM64_IMPORT));
      if (useBadUtf8) expectValid = false;
    } else if (mode === 2) {
      // Invalid UTF-8 in import module and/or field name.
      const bad = Array.from(pick(rng, INVALID_UTF8_SAMPLES)[1]);
      const encoded = [bad.length, ...bad];
      const badMod = rng() < 0.5;
      const badField = !badMod || rng() < 0.5;
      sections.push(importSection(importEntry(badMod ? encoded : 'env', badField ? encoded : 'f', globalDesc(0x69, 0)), MEM64_IMPORT));
      expectValid = false;
    } else if (mode === 3) {
      // Truncated valid module at random cut point (valid only on exact section boundaries >= importSection).
      const sec1End = WASM_HEADER.length + TYPE_EMPTY_FUNC.length;
      const impEnd = sec1End + importSection(MEM64_IMPORT).length;
      const tagEnd = impEnd + TAG_ONE_SEC.length;
      const full = buildWasm(TYPE_EMPTY_FUNC, importSection(MEM64_IMPORT), TAG_ONE_SEC, GLOBAL_SEC);
      const cut = randInt(rng, 0, full.length - 1);
      const bytes = full.subarray(0, cut);
      const expectCutOk = cut === impEnd || cut === tagEnd;
      const w = importsSharedMemory64(bytes);
      const v = WebAssembly.validate(bytes);
      assert.equal(w, expectCutOk, `fuzz cut #${i} len=${cut}`);
      assert.equal(v, cut === WASM_HEADER.length || cut === sec1End || expectCutOk, `V8 fuzz cut #${i} len=${cut}`);
      if (w) validHits++; else falseHits++;
      continue;
    } else {
      // Mutated random bytes after valid header.
      const len = randInt(rng, 0, 32);
      const body = Array.from({ length: len }, () => randInt(rng, 0, 255));
      const bytes = buildWasm(body);
      const w = importsSharedMemory64(bytes);
      const v = WebAssembly.validate(bytes);
      assert.equal(typeof w, 'boolean');
      assert.equal(typeof v, 'boolean');
      if (w) validHits++; else falseHits++;
      continue;
    }

    const bytes = buildWasm(...sections);
    const w = importsSharedMemory64(bytes);
    const v = WebAssembly.validate(bytes);
    assert.equal(w, expectValid, `fuzz mode=${mode} #${i} expected ${expectValid}`);
    if (!skipV8Compare) {
      assert.equal(v, expectValid, `V8 mismatch mode=${mode} #${i}`);
    }
    if (w) validHits++; else falseHits++;
  }
  assert.ok(validHits >= 15, `expected >= 15 valid fuzz hits, got ${validHits}`);
  assert.ok(falseHits >= 60, `expected >= 60 rejected fuzz hits, got ${falseHits}`);
});

// ============================================================================
// 3. lib/native-coverage.js
// ============================================================================

test('native-coverage: symlink, dangling symlink, FIFO, directory, and /dev/null fail closed without blocking', t => {
  const dir = makeTempDir(t);
  const secret = 'secret_cov_w10_canary';
  const validJson = join(dir, 'valid.json');
  writeFileSync(validJson, JSON.stringify(['texture/surface.dds']));

  const symValid = join(dir, 'sym-valid.json');
  symlinkSync(validJson, symValid);
  const symDangling = join(dir, 'sym-dangling.json');
  symlinkSync(join(dir, secret + '_gone.json'), symDangling);
  const subdir = join(dir, 'dir.json');
  mkdirSync(subdir);
  const missing = join(dir, secret + '_missing.json');

  const fifo = join(dir, 'watch.fifo');
  const hasFifo = spawnSync('mkfifo', [fifo], { encoding: 'utf8' }).status === 0;

  const badPaths = [
    missing,
    symValid,
    symDangling,
    subdir,
    '/dev/null',
    '',
    null,
    undefined,
    123,
    ...(hasFifo ? [fifo] : []),
  ];
  for (const p of badPaths) {
    const t0 = Date.now();
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, CLI_ERR, `path=${String(p)}`);
        assert.ok(!err.message.includes(secret));
        assert.ok(!err.message.includes(dir));
        return true;
      },
    );
    assert.ok(Date.now() - t0 < 1000, `coverageCLI blocked on ${String(p)}`);
  }

  // Post-start() FIFO replacement of pinned .tre and .toc must not block (O_NONBLOCK + fstatSync).
  if (hasFifo) {
    for (const targetFile of ['swgsource_2.0.tre', 'sku0_client.toc']) {
      const sub = mkdtempSync(join(dir, 'fifo-idx-'));
      const fx = makeCatalog(sub);
      const cap = nativeCoverage(['texture/surface.dds']);
      cap.start(fx.catalog, fx.rows);
      const idxPath = join(sub, targetFile);
      renameSync(idxPath, idxPath + '.orig');
      assert.equal(spawnSync('mkfifo', [idxPath], { encoding: 'utf8' }).status, 0);
      const t0 = Date.now();
      assert.equal(cap.report(), INDEX_ERR, `FIFO replacement of ${targetFile}`);
      assert.ok(Date.now() - t0 < 1000, `report() blocked on FIFO ${targetFile}`);
    }
  }
});

test('native-coverage: invalid UTF-8, BOM asymmetry, oversized reports, duplicate keys, and CLI error paths', t => {
  const dir = makeTempDir(t);
  const secret = 'secret_json_canary_w10';

  // Invalid UTF-8 watch-list files are rejected by coverageCLI without leaking content or path.
  for (const [label, bad] of INVALID_UTF8_SAMPLES) {
    const p = join(dir, `utf8_${label.replace(/\W+/g, '_')}.json`);
    writeFileSync(p, Buffer.concat([Buffer.from('["texture/a.dds"]'), bad]));
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, CLI_ERR, `CLI invalid UTF-8: ${label}`);
        assert.ok(!err.message.includes(dir));
        return true;
      },
    );

    // Invalid UTF-8 Uint8Array manifest is rejected cleanly by report().
    const sub = mkdtempSync(join(dir, 'matf-'));
    const fx = makeCatalog(sub, { manifestRaw: Buffer.concat([Buffer.from('{"files":[],"playerFiles":[]}'), bad]) });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    assert.equal(cap.report(), INDEX_ERR, `manifest invalid UTF-8: ${label}`);
  }

  // BOM rejected in both coverageCLI and Uint8Array manifest (ignoreBOM: true, Wave 10c-1k).
  {
    const bomPath = join(dir, 'bom.json');
    writeFileSync(bomPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('["texture/surface.dds"]')]));
    const res = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)}; coverageCLI(${JSON.stringify(bomPath)}); process.emit('SIGINT');`],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--native-coverage requires a local JSON watch list/);

    const sub = mkdtempSync(join(dir, 'bom-man-'));
    const bomManifest = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"files":[],"playerFiles":[]}')]);
    const fx = makeCatalog(sub, { manifestRaw: bomManifest });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    assert.equal(cap.report(), INDEX_ERR, 'Uint8Array manifest with BOM rejected due to ignoreBOM: true');
  }

  // Duplicate keys & non-finite numbers rejected in both CLI watch lists and manifests.
  const badJsonPayloads = [
    ['dup root key', '{"files":[],"files":[]}'],
    ['unicode-escaped dup key', '{"playerFiles":[],"\\u0070layerFiles":[]}'],
    ['dup __proto__ key', '{"__proto__":1,"__proto__":2}'],
    ['dup loose item key', '{"files":[],"playerFiles":[{"name":"texture/a.dds","id":"0","bytes":0,"bytes":1}]}'],
    ['number overflow 1e309', '[1e309]'],
    ['number underflow? no -1e309', '{"x":-1e309}'],
    ['empty file', ''],
    ['trailing comma', '["texture/a.dds",]'],
    ['secret token', secret],
  ];
  for (const [label, body] of badJsonPayloads) {
    const p = join(dir, `bad_${label.replace(/\W+/g, '_')}.json`);
    writeFileSync(p, body);
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, CLI_ERR, `CLI bad JSON: ${label}`);
        assert.ok(!err.message.includes(secret));
        assert.ok(!err.message.includes(dir));
        return true;
      },
    );
  }
  for (const [label, body] of badJsonPayloads.slice(0, 6)) {
    const sub = mkdtempSync(join(dir, 'dup-man-'));
    const fx = makeCatalog(sub, { manifestRaw: body });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    assert.equal(cap.report(), INDEX_ERR, `manifest bad JSON: ${label}`);
  }

  // Schema errors on valid JSON throw KEY_ERR without leaking key contents.
  for (const body of ['{}', '[]', JSON.stringify([`../${secret}.dds`]), JSON.stringify(Array.from({ length: 513 }, (_, i) => `texture/k_${i}.dds`))]) {
    const p = join(dir, 'schema.json');
    writeFileSync(p, body);
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, KEY_ERR);
        assert.ok(!err.message.includes(secret));
        return true;
      },
    );
  }

  // Oversized CLI watch list: exact 256 KiB passes; 256 KiB + 1 byte fails.
  const base = JSON.stringify(['texture/surface.dds']);
  const exact256 = Buffer.alloc(256 * 1024, 0x20);
  exact256.write(base, 0, 'utf8');
  const exactPath = join(dir, 'exact256.json');
  writeFileSync(exactPath, exact256);
  const okRes = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)}; coverageCLI(${JSON.stringify(exactPath)}); process.emit('SIGTERM');`],
    { encoding: 'utf8', timeout: 5000 },
  );
  assert.equal(okRes.status, 0);
  assert.equal(okRes.stderr.trim(), 'Coverage unavailable: no manifest');

  const over256 = Buffer.alloc(256 * 1024 + 1, 0x20);
  over256.write(base, 0, 'utf8');
  const overPath = join(dir, 'over256.json');
  writeFileSync(overPath, over256);
  assert.throws(() => coverageCLI(overPath), { message: CLI_ERR });

  // Oversized range report (65536 allowed, 65537 invalidates) and oversized 512-key watch list.
  {
    const sub = mkdtempSync(join(dir, 'cap-'));
    const fx = makeCatalog(sub);
    const keys512 = Array.from({ length: 512 }, (_, i) => `texture/k_${i}.dds`);
    keys512[0] = 'texture/surface.dds';
    const cap = nativeCoverage(keys512);
    cap.start(fx.catalog, fx.rows);
    for (let i = 0; i < 65536; i++) cap.read(fx.sourceRef.record, 36, 76);
    const report = cap.report();
    assert.ok(report.startsWith('Native coverage source, completed ranges 65536\n'));
    assert.equal(report.split('\n').length, 513);
    cap.read(fx.sourceRef.record, 36, 76);
    assert.equal(cap.report(), 'Coverage unavailable: missing manifest or range limit');
  }

  // Signal handler deduplication: real signal arg ('SIGINT') with existing listener reports once and does not exit(0).
  {
    const watchPath = join(dir, 'sig.json');
    writeFileSync(watchPath, base);
    const script = [
      `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)};`,
      `process.on('SIGINT', () => {});`,
      `coverageCLI(${JSON.stringify(watchPath)});`,
      `process.emit('SIGINT', 'SIGINT');`,
      `process.emit('SIGTERM', 'SIGTERM');`,
      `process.stdout.write('STILL_ALIVE');`,
    ].join(' ');
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, 'STILL_ALIVE');
    assert.equal(res.stderr.trim(), 'Coverage unavailable: no manifest');
  }

  // KNOWN SUBTLE EDGE (lib/native-coverage.js:197): synthetic process.emit('SIGINT') without
  // the 2nd signal-name argument passes sig=undefined, bypassing hadOther[sig] and calling process.exit(0).
  {
    const watchPath = join(dir, 'sig-noarg.json');
    writeFileSync(watchPath, base);
    const script = [
      `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)};`,
      `process.on('SIGINT', () => {});`,
      `coverageCLI(${JSON.stringify(watchPath)});`,
      `process.emit('SIGINT');`,
      `process.stdout.write('STILL_ALIVE');`,
    ].join(' ');
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr.trim(), 'Coverage unavailable: no manifest');
  }

  // start({}, []) is rejected by the lookup/files guard and reports no manifest without throwing.
  {
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start({}, []);
    assert.equal(cap.report(), 'Coverage unavailable: no manifest');
  }
});

test('native-coverage: Mulberry32 range-algebra fuzz matches reference interval oracle', t => {
  const dir = makeTempDir(t);
  const key = 'texture/fuzz.dds';
  const offset = 36;
  const packed = 40;
  const fx = makeCatalog(dir, { key, archiveBytes: 200 });
  // Replace extra.tre with matching fuzz key entry.
  const built = buildTre([{ key, offset, length: packed }], 80);
  writeFileSync(join(dir, 'swgsource_2.0.tre'), built.buf);
  fx.sourceRef.record.length = built.buf.length;
  fx.sourceRef.record.stamp = fileStamp(join(dir, 'swgsource_2.0.tre'));
  fx.sourceRef.row.bytes = built.buf.length;
  fx.sourceRef.row.sha256 = sha256(built.buf.subarray(0, 36));
  fx.sourceRef.row.indexHash = sha256(built.index);
  fx.catalog.files[2].bytes = built.buf.length;
  fx.catalog.manifest = JSON.stringify({ files: fx.catalog.files, playerFiles: [] });

  const rng = makeRng(0xc07e9a6e);
  for (let i = 0; i < 120; i++) {
    const cap = nativeCoverage([key]);
    cap.start(fx.catalog, fx.rows);
    const n = randInt(rng, 0, 10);
    const ranges = [];
    for (let j = 0; j < n; j++) {
      const a = randInt(rng, 25, 85);
      const b = randInt(rng, a, 90);
      ranges.push([a, b]);
      cap.read(fx.sourceRef.record, a, b);
    }
    const expectedState = oracleCoverage(ranges, offset, packed);
    const expectedStatus = expectedState === 'bounded' ? 'source' : expectedState === 'none' ? 'unobserved' : 'ambiguous';
    const report = cap.report();
    assert.equal(
      report,
      `Native coverage source, completed ranges ${n}\nTarget 1 ${expectedStatus} stock#1=none source#2=${expectedState}`,
      `range fuzz #${i} ranges=${JSON.stringify(ranges)}`,
    );
  }
});
