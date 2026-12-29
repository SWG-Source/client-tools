import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_MAX_ARCHIVES,
  DEFAULT_MAX_PATH_DEPTH,
  DEFAULT_MAX_PATH_LEN,
  loadArchivesFromCfgs,
  MAGIC_TOC1,
  MAGIC_TRE5,
  MAX_CFG_BYTES,
  MAX_INDEX_BYTES,
  MIN_ARCHIVE_BYTES,
  normalizeArchiveRelPath,
  parseSharedFileCfg,
  resolveArchives,
  validateArchiveMagic,
} from '../lib/native-archives.js';
import {
  ALLOWED_EXTENSIONS, BLOCKED_EXTENSIONS, DEFAULT_LOOSE_POLICY, indexLooseOverrides, normalizeLoosePolicy,
  parseSearchEntries, validateRelativePath,
} from '../lib/native-loose.js';

// Deterministic Mulberry32 PRNG (no Math.random()).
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

function makeTempRoot(t, prefix = 'w8-fuzz-f0405-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function makeFifo(fifoPath) {
  mkdirSync(dirname(fifoPath), { recursive: true });
  return spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' }).status === 0;
}

function makeTreBuffer(extraBytes = 0) {
  const buf = Buffer.alloc(MIN_ARCHIVE_BYTES + extraBytes);
  MAGIC_TRE5.copy(buf, 0);
  return buf;
}

function makeTocBuffer(extraBytes = 0) {
  const buf = Buffer.alloc(MIN_ARCHIVE_BYTES + extraBytes);
  MAGIC_TOC1.copy(buf, 0);
  return buf;
}

function randBytes(rng, len) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    buf[i] = randInt(rng, 0, 255);
  }
  return buf;
}

function assertPrototypeClean() {
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  assert.equal(typeof ({}).toString, 'function');
  assert.equal(typeof ({}).constructor, 'function');
}

const RESERVED_DEVICES = [
  'aux', 'con', 'prn', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
];

const BIDI_AND_INVISIBLE = [
  '\u200b', '\u200c', '\u200d', '\u200e', '\u200f',
  '\u202a', '\u202b', '\u202c', '\u202d', '\u202e',
  '\u2060', '\u2066', '\u2067', '\u2068', '\u2069',
  '\ufeff',
];

// ---------------------------------------------------------------------------
// FILES-04: lib/native-archives.js fuzz & security tests
// ---------------------------------------------------------------------------

test('FILES-04 fuzz: validateArchiveMagic rejects random/corrupt magics, truncations, and u32 index overflows', () => {
  const rng = makeRng(0x04000001);
  const nearTre = ['EERT4000', 'EERT5001', 'EERT500\0', 'TREE5000', 'eert5000', 'EERT500 ', ' COT1000'];
  const nearToc = [' COT0000', ' COT1001', 'COT1000 ', 'TOC1000 ', ' cot1000', 'EERT5000', ' COT100\0'];

  // Exact truncated lengths 0..35 must fail.
  for (let len = 0; len < MIN_ARCHIVE_BYTES; len++) {
    const buf = randBytes(rng, len);
    for (const kind of ['tre', 'toc']) {
      assert.equal(validateArchiveMagic(buf, kind, len).reason, 'file_too_small');
      assert.equal(validateArchiveMagic(buf, kind, MIN_ARCHIVE_BYTES).reason, 'short_header');
    }
  }

  // Non-Buffer Uint8Array rejected cleanly without throwing.
  const u8 = new Uint8Array(makeTreBuffer());
  assert.equal(validateArchiveMagic(u8, 'tre', MIN_ARCHIVE_BYTES).reason, 'short_header');

  // Near-miss and swapped magics.
  for (const m of nearTre) {
    const buf = makeTreBuffer();
    Buffer.from(m, 'latin1').copy(buf, 0);
    assert.equal(validateArchiveMagic(buf, 'tre', buf.length).reason, 'invalid_magic');
  }
  for (const m of nearToc) {
    const buf = makeTocBuffer();
    Buffer.from(m, 'latin1').copy(buf, 0);
    assert.equal(validateArchiveMagic(buf, 'toc', buf.length).reason, 'invalid_magic');
  }

  // 500 deterministic random/mutated headers.
  for (let i = 0; i < 500; i++) {
    const kind = i % 2 === 0 ? 'tre' : 'toc';
    const validMagic = kind === 'tre' ? MAGIC_TRE5 : MAGIC_TOC1;
    const len = randInt(rng, MIN_ARCHIVE_BYTES, MIN_ARCHIVE_BYTES + 128);
    const buf = randBytes(rng, len);
    const mutateValid = i % 5 === 0;
    if (mutateValid) {
      validMagic.copy(buf, 0);
      // Flip one bit in the 8-byte magic -> must fail invalid_magic.
      const byteIdx = randInt(rng, 0, 7);
      buf[byteIdx] ^= 1 << randInt(rng, 0, 7);
      assert.equal(validateArchiveMagic(buf, kind, len).reason, 'invalid_magic');
    } else {
      const res = validateArchiveMagic(buf, kind, len, { validateIndexBounds: i % 3 === 0 });
      const magicMatches = buf.subarray(0, 8).equals(validMagic);
      if (!magicMatches) {
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'invalid_magic');
      }
    }
  }

  // Overflowed u32 offsets/sizes with validateIndexBounds=true must reject safely.
  const treOverflowCases = [
    [0xffffffff, 16, 16, 1024],
    [35, 16, 16, 1024],
    [36, 0, 0, 1024],
    [36, 0xffffffff, 0xffffffff, 0x100000000n],
    [36, MAX_INDEX_BYTES, 1, 0x100000000n],
    [900, 100, 25, 1024],
  ];
  for (const [offset, tSize, nSize, fSize] of treOverflowCases) {
    const h = makeTreBuffer();
    h.writeUInt32LE(offset, 12);
    h.writeUInt32LE(tSize, 20);
    h.writeUInt32LE(nSize, 28);
    assert.equal(validateArchiveMagic(h, 'tre', fSize, { validateIndexBounds: true }).reason, 'invalid_index_bounds');
  }

  const tocOverflowCases = [
    [1, 0, 1024],
    [0xffffffff, 0, 1024],
    [0, 0xffffffff, 0x100000000n],
    [0, 100, 135],
  ];
  for (const [versionFlag, tableSize, fSize] of tocOverflowCases) {
    const h = makeTocBuffer();
    h.writeUInt32LE(versionFlag, 8);
    h.writeUInt32LE(tableSize, 32);
    assert.equal(validateArchiveMagic(h, 'toc', fSize, { validateIndexBounds: true }).reason, 'invalid_index_bounds');
  }

  // Valid empty TOC table at exact 36 bytes passes.
  const emptyToc = makeTocBuffer();
  emptyToc.writeUInt32LE(0, 8);
  emptyToc.writeUInt32LE(0, 32);
  assert.equal(validateArchiveMagic(emptyToc, 'toc', 36, { validateIndexBounds: true }).ok, true);

  // BigInt fileBytes beyond INT_MAX works without crashing.
  assert.equal(validateArchiveMagic(makeTreBuffer(), 'tre', 0x200000000n).ok, true);
});

test('FILES-04 fuzz: normalizeArchiveRelPath blocks traversal, reserved names, control/bidi chars, and cap violations', () => {
  const rng = makeRng(0x04000002);

  // Exhaustive Windows reserved names with lowercase/uppercase/extension/subdir.
  for (const dev of RESERVED_DEVICES) {
    assert.equal(normalizeArchiveRelPath(`${dev}.tre`).reason, 'reserved_name');
    assert.equal(normalizeArchiveRelPath(`${dev.toUpperCase()}.TOC`).reason, 'reserved_name');
    assert.equal(normalizeArchiveRelPath(`packs/${dev}/base.tre`).reason, 'reserved_name');
    assert.equal(normalizeArchiveRelPath(`packs/${dev}.sub/base.tre`).reason, 'reserved_name');
  }

  // All ASCII control characters 0x00..0x1f and 0x7f.
  for (let code = 0; code <= 0x1f; code++) {
    const res = normalizeArchiveRelPath(`a${String.fromCharCode(code)}b.tre`);
    assert.equal(res.ok, false);
    assert.equal(res.reason, code === 0 ? 'nul_byte' : 'control_char');
  }
  assert.equal(normalizeArchiveRelPath('a\x7fb.tre').reason, 'control_char');

  // All bidi / zero-width / BOM characters rejected.
  for (const ch of BIDI_AND_INVISIBLE) {
    assert.equal(normalizeArchiveRelPath(`pack${ch}.tre`).ok, false);
    assert.equal(normalizeArchiveRelPath(`${ch}pack.tre`).ok, false);
    assert.equal(normalizeArchiveRelPath(`dir/${ch}a.tre`).ok, false);
  }

  // Exact length and depth boundaries.
  assert.equal(normalizeArchiveRelPath(`${'a'.repeat(DEFAULT_MAX_PATH_LEN - 4)}.tre`).ok, true);
  assert.equal(normalizeArchiveRelPath(`${'a'.repeat(DEFAULT_MAX_PATH_LEN - 3)}.tre`).reason, 'path_too_long');
  const depthOk = `${Array(DEFAULT_MAX_PATH_DEPTH - 1).fill('d').join('/')}/a.tre`;
  const depthBad = `${Array(DEFAULT_MAX_PATH_DEPTH).fill('d').join('/')}/a.tre`;
  assert.equal(normalizeArchiveRelPath(depthOk).ok, true);
  assert.equal(normalizeArchiveRelPath(depthBad).reason, 'path_too_deep');

  // Deterministic fuzz over 500 hostile mixed paths.
  const hostileTokens = [
    '..', '.', '../', '..\\', '/', '\\', '//', '\\\\',
    'C:', 'D:\\', 'nul', 'con', 'aux', 'lpt1', 'com9',
    ':stream', 'bad$name', 'a*b', 'a?b', 'a<b', 'a>b', 'a|b',
    '\x00', '\x01', '\x1b', '\x7f', '\u202e', '\u200f', '\ufeff',
    'trail.', 'trail ', 'pack', 'sub', '__proto__', 'constructor',
    'toString', 'hasOwnProperty',
  ];
  const exts = ['.tre', '.toc', '.TRE', '.TOC', '.txt', '.exe', '.tre.bak', ''];
  for (let i = 0; i < 500; i++) {
    const segCount = randInt(rng, 1, 18);
    const parts = [];
    for (let s = 0; s < segCount; s++) parts.push(pick(rng, hostileTokens));
    const sep = rng() < 0.5 ? '/' : '\\';
    const candidate = parts.join(sep) + pick(rng, exts);
    const res = normalizeArchiveRelPath(candidate, { expectedKind: i % 3 === 0 ? 'tre' : i % 3 === 1 ? 'toc' : undefined });
    if (res.ok) {
      assert.equal(res.relPath.includes('..'), false);
      assert.equal(res.relPath.startsWith('/'), false);
      assert.equal(res.relPath.includes('\\'), false);
      assert.equal(res.relPath.includes('\0'), false);
      assert.equal(res.relPath.length <= DEFAULT_MAX_PATH_LEN, true);
      assert.equal(res.parts.length <= DEFAULT_MAX_PATH_DEPTH, true);
      assert.match(res.relPath, /\.(tre|toc)$/);
    }
  }
  assertPrototypeClean();
});

test('FILES-04 fuzz: parseSharedFileCfg handles malformed [SharedFile] directives, priority overflows, and binary cfg', () => {
  const rng = makeRng(0x04000003);
  const lines = [
    '\xef\xbb\xbf[Other]',
    'searchTree_00_0=wrong_section.tre',
    '[SharedFile2]',
    'searchTree_00_0=prefix_section.tre',
    '[SharedFile',
    'searchTree_00_0=unclosed_section.tre',
    '[ SharedFile ] # inline comment',
    'maxSearchPriority=9007199254740992',
    'maxSearchPriority=-1',
    'maxSearchPriority=999999999999999999999',
    'searchTree_00_-1=neg.tre',
    'searchTree_00_-999999=neg_big.tre',
    'searchTree_00_9007199254740992=unsafe_prio.tre',
    'searchTree_00_999999999999999999999=huge_prio.tre',
    'searchTree_0_10=short_sku.tre',
    'searchTree_000_10=long_sku.tre',
    'searchTree_xx_10=alpha_sku.tre',
    'searchTOC_00_abc=alpha_prio.toc',
    'searchTree_00_10=',
    'searchTree_00_10=   # comment only',
    'searchTree_00_10="unterminated.tre',
    'searchTree_00_10="ok.tre" trailing',
    'searchTree_00_10=ok_leading_zeros.tre',
    'searchTree_00_9007199254740991=max_safe.tre',
    'searchTree_00_00042=padded_prio.tre',
    'searchTree_00_10=bad\x00nul.tre',
    'searchTree_00_10=bad\x07ctrl.tre',
    'searchTree_00_10=bad\u202ebidi.tre',
    'searchTree_00_10="a#b.tre" ; comment',
    'searchTree_00_10=a.tre // slash comment',
  ];

  // Add 350 deterministic fuzzed lines.
  const keys = [
    'searchTree_00_10', 'searchTOC_01_20', 'searchTree_00_-5',
    'searchTree_9_1', 'searchTree_00_99999999999999999', 'searchTree_',
    'maxSearchPriority', 'SearchTree_02_0', 'searchtoc_00_3',
    '[SharedFile]', '[Other]', '[sharedfile] ; x', '# comment', '; comment', '// comment',
  ];
  const vals = [
    'a.tre', 'b.toc', '../x.tre', 'C:\\a.tre', '"quoted space.tre"',
    '"unclosed.tre', '"x.tre" extra', 'nul.tre', 'a\x00b.tre', 'a\x1fb.tre',
    'a\u202eb.tre', '__proto__.tre', 'constructor.tre', 'toString.tre',
    '999999999999999999999', '-42', '', '   ', 'a//c.tre', 'a#c.tre',
  ];
  const seps = ['\n', '\r\n', '\r'];
  for (let i = 0; i < 350; i++) {
    const k = pick(rng, keys);
    if (k.startsWith('[') || k.startsWith('#') || k.startsWith(';') || k.startsWith('//')) {
      lines.push(k);
    } else {
      lines.push(`${k}=${pick(rng, vals)}`);
    }
  }
  const cfgText = lines.map(l => l + pick(rng, seps)).join('');
  const parsed = parseSharedFileCfg(cfgText, { maxEntries: 50, source: 'fuzz.cfg' });
  assert.equal(parsed.entries.length <= 50, true);
  assert.equal(parsed.maxSearchPriority === undefined || (Number.isSafeInteger(parsed.maxSearchPriority) && parsed.maxSearchPriority >= 0), true);
  for (const e of parsed.entries) {
    assert.equal(Number.isSafeInteger(e.priority) && e.priority >= 0, true);
    assert.equal(e.kind === 'tre' || e.kind === 'toc', true);
  }
  assert.equal(parsed.rejected.some(r => r.reason === 'max_entries_exceeded'), true);

  // Invalid UTF-8 binary Buffer & Uint8Array decoded cleanly as latin1.
  const binaryCfg = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('[SharedFile]\n# ', 'latin1'),
    Buffer.from([0xff, 0xfe, 0x80, 0xc0, 0xaf]),
    Buffer.from('\nsearchTree_00_5=valid_after_latin1.tre\n', 'latin1'),
  ]);
  const fromBuf = parseSharedFileCfg(binaryCfg);
  const fromU8 = parseSharedFileCfg(new Uint8Array(binaryCfg));
  assert.equal(fromBuf.entries.length, 1);
  assert.equal(fromBuf.entries[0].rawPath, 'valid_after_latin1.tre');
  assert.deepEqual(fromU8.entries, fromBuf.entries);

  assert.throws(() => parseSharedFileCfg('', { maxEntries: -1 }), RangeError);
  assert.throws(() => parseSharedFileCfg(123), TypeError);
  assertPrototypeClean();
});

test('FILES-04 security: rejects hardlinks, symlinks, dirs, FIFOs, corrupt files, and enforces maxArchives/maxCfgBytes', t => {
  const rng = makeRng(0x04000004);
  const root = makeTempRoot(t);
  const outside = makeTempRoot(t, 'w8-fuzz-f04-out-');

  const realTre = writeRel(root, 'good.tre', makeTreBuffer());
  const outsideTre = writeRel(outside, 'ext.tre', makeTreBuffer());
  writeRel(root, 'sub/inner.tre', makeTreBuffer(8));
  linkSync(realTre, join(root, 'hardlinked_archive.tre'));
  symlinkSync(realTre, join(root, 'sym_archive.tre'));
  symlinkSync(outsideTre, join(root, 'sym_escape.tre'));
  symlinkSync(join(root, 'sub'), join(root, 'sym_dir'));
  mkdirSync(join(root, 'dir_archive.tre'), { recursive: true });
  const fifoArchive = join(root, 'fifo_archive.tre');
  const hasFifo = makeFifo(fifoArchive);

  // Clean, hardlinked, symlinked, dir, and FIFO cfg files.
  writeRel(root, 'clean.cfg', '[SharedFile]\nsearchTree_00_0=sub/inner.tre\n');
  const cfgReal = writeRel(root, 'real.cfg', '[SharedFile]\nsearchTree_00_1=sub/inner.tre\n');
  linkSync(cfgReal, join(root, 'hardlink.cfg'));
  symlinkSync(writeRel(outside, 'ext.cfg', '[SharedFile]\nsearchTree_00_0=sub/inner.tre\n'), join(root, 'sym.cfg'));
  mkdirSync(join(root, 'dir.cfg'), { recursive: true });
  const fifoCfg = join(root, 'fifo.cfg');
  const hasFifoCfg = makeFifo(fifoCfg);

  // Corrupt random on-disk .tre/.toc files.
  const corruptEntries = [];
  for (let i = 0; i < 20; i++) {
    const ext = i % 2 === 0 ? 'tre' : 'toc';
    const rel = `corrupt/c_${i}.${ext}`;
    const size = i < 5 ? randInt(rng, 0, MIN_ARCHIVE_BYTES - 1) : randInt(rng, MIN_ARCHIVE_BYTES, 96);
    const data = randBytes(rng, size);
    writeRel(root, rel, data);
    corruptEntries.push({ rawPath: rel, priority: 100 + i, kind: ext });
  }

  // Prototype-pollution-like entries.
  const protoEntries = [
    { rawPath: '__proto__', priority: 200, kind: 'tre' },
    { rawPath: 'constructor.tre', priority: 201, kind: 'tre' },
    { rawPath: 'toString.tre', priority: 202, kind: 'tre' },
    { rawPath: '__proto__/hasOwnProperty.tre', priority: 203, kind: 'tre' },
  ];

  const entries = [
    { rawPath: 'sub/inner.tre', priority: 0, kind: 'tre' },
    { rawPath: 'SUB\\INNER.tre', priority: 5, kind: 'tre' },
    { rawPath: 'good.tre', priority: 1, kind: 'tre' },
    { rawPath: 'hardlinked_archive.tre', priority: 2, kind: 'tre' },
    { rawPath: 'sym_archive.tre', priority: 3, kind: 'tre' },
    { rawPath: 'sym_escape.tre', priority: 4, kind: 'tre' },
    { rawPath: 'sym_dir/inner.tre', priority: 6, kind: 'tre' },
    { rawPath: 'dir_archive.tre', priority: 7, kind: 'tre' },
    { rawPath: 'good.tre', priority: -1, kind: 'tre' },
    { rawPath: 'good.tre', priority: Number.MAX_SAFE_INTEGER + 1, kind: 'tre' },
    ...(hasFifo ? [{ rawPath: 'fifo_archive.tre', priority: 8, kind: 'tre' }] : []),
    ...corruptEntries,
    ...protoEntries,
  ];

  const res = resolveArchives(root, entries);
  // good.tre has nlink===2 because of hardlinked_archive.tre -> rejected as hardlink too!
  assert.deepEqual(res.archives.map(a => a.relPath), ['sub/inner.tre']);
  assert.equal(res.rejected.some(r => r.relPath === 'hardlinked_archive.tre' && r.reason === 'hardlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'good.tre' && r.reason === 'hardlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'sym_archive.tre' && r.reason === 'symlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'sym_escape.tre' && r.reason === 'symlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'sym_dir/inner.tre' && r.reason === 'symlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'dir_archive.tre' && r.reason === 'not_regular_file'), true);
  if (hasFifo) {
    assert.equal(res.rejected.some(r => r.relPath === 'fifo_archive.tre' && r.reason === 'not_regular_file'), true);
  }
  assert.equal(res.rejected.some(r => r.reason === 'invalid_priority'), true);
  assert.equal(res.rejected.some(r => r.reason === 'invalid_magic' || r.reason === 'file_too_small'), true);

  // Confined cfg checks (hardlink, symlink, dir, FIFO, traversal, reserved name, maxCfgBytes).
  const cfgFiles = [
    'clean.cfg', 'real.cfg', 'hardlink.cfg', 'sym.cfg', 'dir.cfg',
    '../outside.cfg', '/etc/passwd', 'con.cfg', 'bad\x00.cfg',
    ...(hasFifoCfg ? ['fifo.cfg'] : []),
  ];
  const cfgRes = loadArchivesFromCfgs(root, cfgFiles);
  assert.deepEqual(cfgRes.archives.map(a => a.relPath), ['sub/inner.tre']);
  assert.equal(cfgRes.rejected.some(r => r.source === 'real.cfg' && r.reason === 'hardlink'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === 'hardlink.cfg' && r.reason === 'hardlink'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === 'sym.cfg' && r.reason === 'symlink'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === 'dir.cfg' && r.reason === 'not_regular_file'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === '../outside.cfg' && r.reason === 'invalid_cfg_name'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === '/etc/passwd' && r.reason === 'absolute_cfg_path'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === 'con.cfg' && r.reason === 'invalid_cfg_name'), true);
  assert.equal(cfgRes.rejected.some(r => r.source === 'bad\x00.cfg' && r.reason === 'invalid_cfg_name'), true);
  if (hasFifoCfg) {
    assert.equal(cfgRes.rejected.some(r => r.source === 'fifo.cfg' && r.reason === 'not_regular_file'), true);
  }

  // maxCfgBytes exact limit vs limit + 1 (default MAX_CFG_BYTES constant + tight cap).
  const exactBuf = Buffer.alloc(64, 0x20);
  writeRel(root, 'exact.cfg', exactBuf);
  writeRel(root, 'over.cfg', Buffer.alloc(65, 0x20));
  const capRes = loadArchivesFromCfgs(root, ['exact.cfg', 'over.cfg'], { maxCfgBytes: 64 });
  assert.equal(capRes.rejected.length, 1);
  assert.equal(capRes.rejected[0].source, 'over.cfg');
  assert.equal(capRes.rejected[0].reason, 'cfg_too_large');
  assert.equal(MAX_CFG_BYTES, 1024 * 1024);

  // maxArchives = 0 rejects all accepted archives cleanly.
  const zeroCap = resolveArchives(root, [{ rawPath: 'sub/inner.tre', priority: 0, kind: 'tre' }], { maxArchives: 0 });
  assert.equal(zeroCap.archives.length, 0);
  assert.equal(zeroCap.rejected[0].reason, 'max_archives_exceeded');
  assert.equal(DEFAULT_MAX_ARCHIVES, 512);
  assertPrototypeClean();
});

test('FILES-04 BUG repro: resolveArchives allows case-colliding archives on Linux with duplicate relPath', t => {
  const root = makeTempRoot(t);
  writeRel(root, 'Packs/A.TRE', makeTreBuffer());
  writeRel(root, 'packs/a.tre', makeTreBuffer(4));
  const res = resolveArchives(root, [
    { rawPath: 'Packs/A.TRE', priority: 10, kind: 'tre' },
    { rawPath: 'packs/a.tre', priority: 20, kind: 'tre' },
  ]);
  const relPaths = res.archives.map(a => a.relPath);
  assert.equal(new Set(relPaths).size, relPaths.length);
  assert.equal(res.archives.length, 1);
});

test('FILES-04 BUG repro: parseCfgAssignmentValue emits empty rawPath entry for empty quoted value ""', () => {
  const parsed = parseSharedFileCfg('[SharedFile]\nsearchTree_00_10=""\n');
  assert.equal(parsed.entries.length, 0);
  assert.equal(parsed.rejected[0]?.reason, 'empty_path');
});

test('FILES-04 BUG repro: normalizeArchiveRelPath allows Windows reserved device with space before extension', () => {
  assert.equal(normalizeArchiveRelPath('con .tre').reason, 'reserved_name');
  assert.equal(normalizeArchiveRelPath('nul .tre').reason, 'reserved_name');
});

test('FILES-04 BUG repro: validateArchiveMagic throws unhandled error on non-integer fileBytes', () => {
  const tre = makeTreBuffer();
  for (const badSize of [NaN, 1.5, Infinity, undefined]) {
    assert.doesNotThrow(() => validateArchiveMagic(tre, 'tre', badSize));
  }
});

// ---------------------------------------------------------------------------
// FILES-05: lib/native-loose.js fuzz & security tests
// ---------------------------------------------------------------------------

test('FILES-05 fuzz: parseSearchEntries & validateRelativePath block traversal, schemes, reserved names, control/bidi chars', () => {
  const rng = makeRng(0x05000001);

  for (const dev of RESERVED_DEVICES) {
    assert.equal(validateRelativePath(`${dev}.dds`).reason, 'reserved_name');
    assert.equal(validateRelativePath(`${dev.toUpperCase()}/sky.dds`).reason, 'reserved_name');
  }

  for (const dot of ['.env', '.env.local', '.git', '.gitignore', '.gitmodules', '.ssh', '.npmrc', '.netrc', '.htpasswd', '.DS_Store']) {
    assert.equal(validateRelativePath(dot).reason, 'blocked_dotfile');
    assert.equal(validateRelativePath(`ov/${dot}`).reason, 'blocked_dotfile');
  }

  for (let code = 0; code <= 0x1f; code++) {
    const res = validateRelativePath(`ov${String.fromCharCode(code)}dir`);
    assert.equal(res.ok, false);
    assert.equal(res.reason, code === 0 ? 'nul_byte' : 'control_char');
  }
  assert.equal(validateRelativePath('ov\x7fdir').reason, 'control_char');

  for (const ch of BIDI_AND_INVISIBLE) {
    assert.equal(validateRelativePath(`ov${ch}dir`).ok, false);
  }

  for (const abs of [
    '/etc/shadow', '\\windows\\win.ini', '\\\\host\\share\\a',
    'C:\\game\\ov', 'd:/game/ov', 'file:///etc/passwd',
    'http://example.invalid/a.dds', 'data:text/plain,abc',
  ]) {
    const res = validateRelativePath(abs);
    assert.equal(res.ok, false);
  }

  // Exact length boundary (rejects >= 260, accepts 259).
  assert.equal(validateRelativePath('a'.repeat(259)).ok, true);
  assert.equal(validateRelativePath('a'.repeat(260)).reason, 'path_too_long');

  // Non-string inputs fail closed.
  for (const bad of [null, undefined, 42, {}, [], Buffer.from('[SharedFile]\nsearchPath_00_1=ov\n')]) {
    const parsed = parseSearchEntries(bad);
    assert.deepEqual(parsed.entries, []);
    assert.deepEqual(parsed.rejected, []);
  }

  // Deterministic fuzz over 500 hostile cfg lines.
  const cfgLines = [
    '\uFEFF[SharedFile]',
    'maxSearchPriority=9999',
    'searchPath_00_0=ok_zero',
    'searchPath_31_9999=ok_max',
    'searchPath_32_10=bad_sku_32',
    'searchPath_99_10=bad_sku_99',
    'searchPath_00_-1=neg_prio',
    'searchPath_00_10000=overflow_prio',
    'searchPath_00_10=',
    'searchPath_00_10=""',
    'searchPath_00_10="unclosed',
    'searchPath_00_10=ov // slash comment',
    'searchPath_00_10=ov\x07bell',
    'searchPath_00_10=ov\u202ebidi',
    'searchAbsolute_00_50=texture/a.dds',
    'searchPath_00_50=ov/a.dds # hash comment',
    'searchPath_00_50=ov/b.dds ; semi comment',
  ];
  const segs = [
    '..', '.', '../x', '..\\x', '/abs', '\\abs', '\\\\unc', 'C:\\win',
    'file:///etc/passwd', 'nul', 'con', 'com1', 'lpt9', '.env', '.git',
    'a:b', 'a//b', 'a\\\\b', '\x01', '\x7f', '\u202e', '\u200b',
    '__proto__', 'constructor', 'toString', 'ov', 'texture', 'a.dds',
  ];
  for (let i = 0; i < 480; i++) {
    const kind = rng() < 0.5 ? 'searchPath' : 'searchAbsolute';
    const sku = String(randInt(rng, -2, 40)).padStart(2, '0');
    const prio = String(randInt(rng, -10, 10050));
    const val = Array.from({ length: randInt(rng, 1, 5) }, () => pick(rng, segs)).join(rng() < 0.5 ? '/' : '\\');
    cfgLines.push(`${kind}_${sku}_${prio}=${rng() < 0.25 ? `"${val}"` : val}`);
  }
  const parsed = parseSearchEntries(cfgLines.join('\r\n'), { source: 'fuzz.cfg' });
  assert.equal(parsed.maxSearchPriority, 9999);
  for (const e of parsed.entries) {
    assert.equal(e.sku >= 0 && e.sku <= 31, true);
    assert.equal(e.priority >= 0 && e.priority <= 9999, true);
    assert.equal(e.relPath.includes('..'), false);
    assert.equal(e.relPath.startsWith('/'), false);
    assert.equal(e.relPath.includes('\0'), false);
    assert.equal(e.relPath.length < 260, true);
  }
  // NUL anywhere in config fails closed.
  const nulCfg = parseSearchEntries('[SharedFile]\nsearchPath_00_1=ov\n# \0 tail\n');
  assert.equal(nulCfg.entries.length, 0);
  assert.equal(nulCfg.rejected[0].reason, 'nul_byte');
  assertPrototypeClean();
});

test('FILES-05 security: hardlinks, symlinks, FIFOs, case collisions, depth cap, size caps, latin1 cfg, and prototype keys', t => {
  const root = makeTempRoot(t);
  const outside = makeTempRoot(t, 'w8-fuzz-f05-out-');

  const outsideAsset = writeRel(outside, 'secret.dds', 'outside-secret');
  const realAsset = writeRel(root, 'ov/texture/base.dds', Buffer.alloc(16, 0x31));
  linkSync(realAsset, join(root, 'ov/texture/hardlink.dds'));
  linkSync(writeRel(root, 'abs_target.dds', 'abs-data'), join(root, 'abs_target_link.dds'));
  symlinkSync(outsideAsset, join(root, 'ov/texture/sym_out.dds'));
  symlinkSync(outside, join(root, 'ov/sym_sub'));
  symlinkSync(outside, join(root, 'sym_root'));
  const fifoAsset = join(root, 'ov/texture/pipe.dds');
  const hasFifo = makeFifo(fifoAsset);

  // Case collision within same directory -> deterministic single winner.
  writeRel(root, 'ov/texture/Sky.dds', Buffer.alloc(12, 0x41));
  writeRel(root, 'ov/texture/sky.dds', Buffer.alloc(14, 0x42));

  // Case collision across priorities -> higher priority wins regardless of case.
  writeRel(root, 'low/texture/Panel.dds', Buffer.alloc(10, 0x50));
  writeRel(root, 'high/texture/panel.dds', Buffer.alloc(10, 0x51));

  // Prototype-pollution-named directories and files.
  writeRel(root, 'proto/__proto__/constructor.dds', Buffer.alloc(8, 0x61));
  writeRel(root, 'proto/toString.dds', Buffer.alloc(8, 0x62));
  writeRel(root, 'proto/valueOf.dds', Buffer.alloc(8, 0x63));
  writeRel(root, 'proto/hasOwnProperty.dds', Buffer.alloc(8, 0x64));

  // Deep directory tree beyond DEFAULT_LOOSE_POLICY.maxDepth (12).
  const deepOkParts = Array.from({ length: DEFAULT_LOOSE_POLICY.maxDepth }, (_, i) => `d${i}`);
  const deepOkRel = `deep/${deepOkParts.join('/')}/leaf.dds`;
  const deepTooDeepRel = `deep/${deepOkParts.join('/')}/d12/too_deep.dds`;
  writeRel(root, deepOkRel, Buffer.alloc(5, 0x71));
  writeRel(root, deepTooDeepRel, Buffer.alloc(5, 0x72));
  // Symlink placed right at depth === maxDepth must still be rejected as symlink.
  symlinkSync(outside, join(root, `deep/${deepOkParts.join('/')}/sym_at_cap`));

  // Invalid UTF-8 / Latin-1 cfg file on disk (still parsed via latin1 fallback).
  const latin1Cfg = Buffer.concat([
    Buffer.from('[SharedFile]\n# comment with bad utf8: ', 'latin1'),
    Buffer.from([0xff, 0xfe, 0x80, 0xc0, 0xaf]),
    Buffer.from('\nmaxSearchPriority=100\nsearchPath_00_50=ov\nsearchPath_00_40=low\nsearchPath_00_90=high\n', 'latin1'),
    Buffer.from('searchAbsolute_00_80=abs_target.dds\nsearchPath_00_70=sym_root\n', 'latin1'),
    Buffer.from('searchPath_00_60=proto\nsearchPath_00_55=deep\n', 'latin1'),
  ]);
  writeRel(root, 'client.cfg', latin1Cfg);

  const res = indexLooseOverrides(root, 'historical');
  assert.equal(res.truncated, false);

  const names = res.files.map(f => f.name);
  assert.equal(new Set(names).size, names.length, 'virtual names must be unique');
  assert.deepEqual(names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

  // Hardlinked files (both copies!) rejected.
  assert.equal(res.rejected.some(r => r.relPath === 'ov/texture/hardlink.dds' && r.reason === 'hardlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'ov/texture/base.dds' && r.reason === 'hardlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'abs_target.dds' && r.reason === 'hardlink'), true);

  // Symlinks & FIFOs rejected without escaping or blocking.
  assert.equal(res.rejected.some(r => r.relPath === 'ov/texture/sym_out.dds' && r.reason === 'symlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'ov/sym_sub' && r.reason === 'symlink'), true);
  assert.equal(res.rejected.some(r => r.relPath === 'sym_root' && r.reason === 'symlink'), true);
  if (hasFifo) {
    assert.equal(res.rejected.some(r => r.relPath === 'ov/texture/pipe.dds' && r.reason === 'fifo'), true);
  }

  // Case collisions deduplicated deterministically.
  const sky = res.files.find(f => f.name === 'texture/sky.dds');
  assert.ok(sky);
  assert.equal(sky.relPath, 'ov/texture/Sky.dds');
  const panel = res.files.find(f => f.name === 'texture/panel.dds');
  assert.ok(panel);
  assert.equal(panel.relPath, 'high/texture/panel.dds');
  assert.equal(panel.priority, 90);

  // Depth cap: depth 12 admitted, depth 13 dir rejected with max_depth, symlink at depth 12 rejected as symlink.
  assert.equal(names.includes(`${deepOkParts.join('/')}/leaf.dds`), true);
  assert.equal(names.some(n => n.includes('too_deep.dds')), false);
  assert.equal(
    res.rejected.some(r => r.relPath === `deep/${deepOkParts.join('/')}/d12` && r.reason === 'max_depth'),
    true,
  );
  assert.equal(
    res.rejected.some(r => r.relPath === `deep/${deepOkParts.join('/')}/sym_at_cap` && r.reason === 'symlink'),
    true,
  );

  // Prototype-pollution-named files indexed safely without polluting Object.prototype.
  assert.equal(names.includes('__proto__/constructor.dds'), true);
  assert.equal(names.includes('tostring.dds'), true);
  assert.equal(names.includes('valueof.dds'), true);
  assert.equal(names.includes('hasownproperty.dds'), true);


  // Hardlinked and FIFO cfg files rejected cleanly.
  const cfgRoot = makeTempRoot(t, 'w8-fuzz-f05-cfg-');
  const cfgFile = writeRel(cfgRoot, 'client.cfg', '[SharedFile]\nsearchPath_00_1=ov\n');
  linkSync(cfgFile, join(cfgRoot, 'live.cfg'));
  const fifoCfg = join(cfgRoot, 'preload.cfg');
  const hasFifoCfg = makeFifo(fifoCfg);
  const cfgRes = indexLooseOverrides(cfgRoot, 'historical');
  assert.equal(cfgRes.rejected.some(r => r.relPath === 'client.cfg' && r.reason === 'hardlink'), true);
  assert.equal(cfgRes.rejected.some(r => r.relPath === 'live.cfg' && r.reason === 'hardlink'), true);
  if (hasFifoCfg) {
    assert.equal(cfgRes.rejected.some(r => r.relPath === 'preload.cfg' && r.reason === 'fifo'), true);
  }

  // Prototype-pollution keys in options.policy / options.roots never pollute Object.prototype.
  const evilPolicy = JSON.parse('{"__proto__":{"polluted":true},"maxFiles":10}');
  const norm = normalizeLoosePolicy(evilPolicy);
  assert.equal(norm.maxFiles, 10);
  const evilRootObj = JSON.parse('{"__proto__":{"polluted":true},"path":"proto","priority":50}');
  const rootRes = indexLooseOverrides(root, 'source', { roots: [evilRootObj, null, 42, { path: 'proto', sku: 32 }, { path: 'proto', priority: 10000 }], policy: evilPolicy });
  assert.equal(rootRes.rejected.some(r => r.reason === 'invalid_sku'), true);
  assert.equal(rootRes.rejected.some(r => r.reason === 'invalid_priority'), true);
  assertPrototypeClean();
});

test('FILES-05 fuzz: enforces MAX_MOUNTS (256), blocked/double extensions, and size/file caps under random cfg', t => {
  const rng = makeRng(0x05000002);
  const root = makeTempRoot(t);

  // Create 265 valid search roots -> top 256 admitted, remaining 9 rejected with max_mounts.
  const cfgLines = ['[SharedFile]', 'maxSearchPriority=9999'];
  for (let i = 0; i < 265; i++) {
    const dirName = `m${String(i).padStart(3, '0')}`;
    writeRel(root, `${dirName}/a.dds`, Buffer.alloc(4, i & 0xff));
    cfgLines.push(`searchPath_00_${i}=${dirName}`);
  }
  const mountRes = indexLooseOverrides(root, 'source', { configText: cfgLines.join('\n') });
  const maxMountRejects = mountRes.rejected.filter(r => r.reason === 'max_mounts');
  assert.equal(maxMountRejects.length, 9);
  assert.equal(mountRes.files.length, 1);
  assert.equal(mountRes.files[0].relPath, 'm264/a.dds');

  // Randomized blocked & double-extension disguises.
  const blockedArr = [...BLOCKED_EXTENSIONS];
  const allowedArr = [...ALLOWED_EXTENSIONS];
  const extRoot = makeTempRoot(t, 'w8-fuzz-f05-ext-');
  for (let i = 0; i < 40; i++) {
    const blk = pick(rng, blockedArr);
    const alw = pick(rng, allowedArr);
    writeRel(extRoot, `ov/bad_${i}${blk}`, 'bad');
    writeRel(extRoot, `ov/disguise_${i}${blk}${alw}`, 'bad');
  }
  writeRel(extRoot, 'ov/ok.dds', Buffer.alloc(10, 1));
  writeRel(extRoot, 'ov/big.dds', Buffer.alloc(25, 2));
  writeRel(extRoot, 'ov/ok2.msh', Buffer.alloc(10, 3));
  writeRel(extRoot, 'ov/ok3.sht', Buffer.alloc(10, 4));

  const extRes = indexLooseOverrides(extRoot, 'source', {
    roots: ['ov'],
    policy: { maxFileBytes: 15, maxTotalBytes: 20 },
  });
  assert.equal(extRes.truncated, true);
  assert.deepEqual(extRes.files.map(f => f.name), ['ok.dds', 'ok2.msh']);
  assert.equal(extRes.rejected.some(r => r.relPath === 'ov/big.dds' && r.reason === 'max_file_bytes'), true);
  assert.equal(extRes.rejected.some(r => r.relPath === 'ov/ok3.sht' && r.reason === 'max_total_bytes'), true);
  const badRejected = extRes.rejected.filter(r => r.relPath.startsWith('ov/bad_') || r.relPath.startsWith('ov/disguise_'));
  assert.equal(badRejected.length, 80);
  for (const r of badRejected) {
    assert.equal(r.reason, 'blocked_extension');
  }
});

test('FILES-05 BUG repro: validateRelativePath allows Windows reserved device with space before extension', () => {
  assert.equal(validateRelativePath('con .dds').reason, 'reserved_name');
  assert.equal(validateRelativePath('nul .dds').reason, 'reserved_name');
});

test('FILES-05 BUG repro: parseSearchEntries trims VT/FF control chars before validation', () => {
  const parsed = parseSearchEntries('[SharedFile]\nsearchPath_00_10=ov\x0b\nsearchPath_00_11=ov2\x0c\n');
  assert.equal(parsed.entries.length, 0);
  assert.equal(parsed.rejected.length, 2);
});

test('FILES-05 BUG repro: isBlockedFileName double-extension check ignores policy.extraBlocked', t => {
  const root = makeTempRoot(t);
  writeRel(root, 'ov/a.custom.dds', 'payload');
  const res = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { blockedExtensions: ['.custom'] },
  });
  assert.equal(res.files.length, 0);
  assert.equal(res.rejected[0]?.reason, 'blocked_extension');
});
