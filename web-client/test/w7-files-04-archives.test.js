import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  ftruncateSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_MAX_ARCHIVES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_PATH_LEN,
  loadArchivesFromCfgs,
  MAGIC_TOC1,
  MAGIC_TRE5,
  MIN_ARCHIVE_BYTES,
  normalizeArchiveRelPath,
  parseSharedFileCfg,
  resolveArchives,
  validateArchiveMagic,
} from '../lib/native-archives.js';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempRoot(t, prefix = 'swg-files04-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTreBuffer({ validIndex = false, extraBytes = 0, magic = MAGIC_TRE5 } = {}) {
  const head = Buffer.alloc(MIN_ARCHIVE_BYTES);
  magic.copy(head, 0);
  if (validIndex) {
    // offset = 36, tableSize = 24, nameSize = 8 -> total = 68 bytes
    head.writeUInt32LE(36, 12);
    head.writeUInt32LE(24, 20);
    head.writeUInt32LE(8, 28);
    return Buffer.concat([head, Buffer.alloc(32 + extraBytes)]);
  }
  return extraBytes > 0 ? Buffer.concat([head, Buffer.alloc(extraBytes)]) : head;
}

function makeTocBuffer({ validIndex = false, versionFlag = 0, archiveTableSize = 12, extraBytes = 0, magic = MAGIC_TOC1 } = {}) {
  const head = Buffer.alloc(MIN_ARCHIVE_BYTES);
  magic.copy(head, 0);
  if (validIndex) {
    head.writeUInt32LE(versionFlag, 8);
    head.writeUInt32LE(archiveTableSize, 32);
    return Buffer.concat([head, Buffer.alloc(archiveTableSize + extraBytes)]);
  }
  return extraBytes > 0 ? Buffer.concat([head, Buffer.alloc(extraBytes)]) : head;
}

function writeArchive(root, relPath, buf) {
  const full = join(root, relPath);
  const lastSlash = full.lastIndexOf('/');
  if (lastSlash > 0) mkdirSync(full.slice(0, lastSlash), { recursive: true });
  writeFileSync(full, buf);
  return full;
}

function writeSparseArchive(root, relPath, totalSize, magic = MAGIC_TRE5) {
  const full = join(root, relPath);
  const lastSlash = full.lastIndexOf('/');
  if (lastSlash > 0) mkdirSync(full.slice(0, lastSlash), { recursive: true });
  const fd = openSync(full, 'w+');
  try {
    const head = Buffer.alloc(MIN_ARCHIVE_BYTES);
    magic.copy(head, 0);
    writeSync(fd, head, 0, head.length, 0);
    ftruncateSync(fd, totalSize);
  } finally {
    closeSync(fd);
  }
  return full;
}

test('exports expected FILES-04 default caps and magic constants', () => {
  assert.equal(DEFAULT_MAX_ARCHIVES, 512);
  assert.equal(DEFAULT_MAX_PATH_LEN, 260);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 2147483647);
  assert.equal(MIN_ARCHIVE_BYTES, 36);
  assert.equal(MAGIC_TRE5.toString('ascii'), 'EERT5000');
  assert.equal(MAGIC_TOC1.toString('ascii'), ' COT1000');
});

test('resolves flat and subfolder .tre/.toc archives with normalized relPath, stamp, and headSha256', t => {
  const root = makeTempRoot(t);
  const tocBuf = makeTocBuffer({ validIndex: true });
  const treBuf = makeTreBuffer({ validIndex: true });
  const subTreBuf = makeTreBuffer({ extraBytes: 12 });
  const mixedTreBuf = makeTreBuffer({ extraBytes: 24 });

  writeArchive(root, 'sku0_client.toc', tocBuf);
  writeArchive(root, 'base.tre', treBuf);
  writeArchive(root, 'Packs/EXTRA_01.TRE', subTreBuf);
  writeArchive(root, 'Custom/Mixed V3.0.TRE', mixedTreBuf);

  writeFileSync(join(root, 'client.cfg'), [
    '[Other]',
    'searchTree_00_99=ignored.tre',
    '[SharedFile]',
    'maxSearchPriority=80',
    'searchTree_00_10=base.tre # inline hash comment',
    'searchTOC_00_0=sku0_client.toc ; semicolon comment',
    'searchTree_00_60=Packs\\EXTRA_01.TRE // slash comment',
    'searchTree_00_70="Custom/Mixed V3.0.TRE" # quoted space',
    'searchTree_00_85=over_max.tre',
  ].join('\r\n'));

  const res = loadArchivesFromCfgs(root, ['client.cfg']);
  assert.equal(res.missing.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].reason, 'priority_exceeds_max');
  assert.equal(res.rejected[0].relPath, 'over_max.tre');

  assert.equal(res.archives.length, 4);
  assert.deepEqual(res.archives.map(a => [a.relPath, a.name, a.priority, a.kind, a.bytes]), [
    ['sku0_client.toc', 'sku0_client.toc', 0, 'toc', tocBuf.length],
    ['base.tre', 'base.tre', 10, 'tre', treBuf.length],
    ['packs/extra_01.tre', 'extra_01.tre', 60, 'tre', subTreBuf.length],
    ['custom/mixed v3.0.tre', 'mixed v3.0.tre', 70, 'tre', mixedTreBuf.length],
  ]);

  assert.equal(res.archives[0].headSha256, sha256(tocBuf.subarray(0, MIN_ARCHIVE_BYTES)));
  assert.equal(res.archives[1].headSha256, sha256(treBuf.subarray(0, MIN_ARCHIVE_BYTES)));
  for (const a of res.archives) {
    assert.match(a.stamp, /^\d+:\d+:\d+:\d+:\d+$/);
  }

  const noHash = loadArchivesFromCfgs(root, ['client.cfg'], { includeHeadSha256: false });
  assert.equal(noHash.archives.length, 4);
  for (const a of noHash.archives) {
    assert.equal(Object.hasOwn(a, 'headSha256'), false);
  }
});

test('preserves priority order, SKU/kind tie-breaking, and multi-cfg maxSearchPriority override', t => {
  const root = makeTempRoot(t);
  writeArchive(root, 'a_toc.toc', makeTocBuffer());
  writeArchive(root, 'b_tre.tre', makeTreBuffer());
  writeArchive(root, 'c_sku1.tre', makeTreBuffer({ extraBytes: 1 }));
  writeArchive(root, 'd_high.tre', makeTreBuffer({ extraBytes: 2 }));

  writeFileSync(join(root, 'client.cfg'), [
    '[SharedFile]',
    'searchTree_00_20=b_tre.tre',
    'searchTOC_00_20=a_toc.toc',
    'searchTree_01_20=c_sku1.tre',
    'maxSearchPriority=30',
  ].join('\n'));
  writeFileSync(join(root, 'custom.cfg'), [
    '[SharedFile]',
    'searchTree_00_90=d_high.tre',
    'maxSearchPriority=95',
  ].join('\n'));

  const res = loadArchivesFromCfgs(root, ['client.cfg', 'missing.cfg', 'custom.cfg']);
  assert.equal(res.missing.length, 0);
  assert.equal(res.rejected.length, 0);
  assert.deepEqual(
    res.archives.map(a => [a.name, a.priority, a.kind]),
    [
      ['a_toc.toc', 20, 'toc'],
      ['b_tre.tre', 20, 'tre'],
      ['c_sku1.tre', 20, 'tre'],
      ['d_high.tre', 90, 'tre'],
    ],
  );
});

test('deduplicates canonical paths and rejects hardlinks', t => {
  const root = makeTempRoot(t);
  const full = writeArchive(root, 'packs/shared.tre', makeTreBuffer());
  linkSync(full, join(root, 'hardlink_copy.tre'));
  writeArchive(root, 'unique.tre', makeTreBuffer({ extraBytes: 4 }));

  const cfg = [
    '[SharedFile]',
    'searchTree_00_10=packs/shared.tre',
    'searchTree_00_25=packs\\shared.tre',
    'searchTree_00_50=hardlink_copy.tre',
    'searchTree_00_15=unique.tre',
    'searchTree_00_15=unique.tre',
  ].join('\n');

  const parsed = parseSharedFileCfg(cfg);
  const res = resolveArchives(root, parsed.entries);
  assert.equal(res.missing.length, 0);
  assert.ok(res.rejected.some(r => r.rawPath === 'hardlink_copy.tre' && r.reason === 'hardlink'));
  assert.ok(res.rejected.some(r => r.reason === 'hardlink'));
  assert.equal(res.archives.length, 1);
  assert.deepEqual(
    res.archives.map(a => [a.relPath, a.priority]),
    [
      ['unique.tre', 15],
    ],
  );
});

test('rejects traversal, absolute, NUL, control chars, reserved names, bad extensions, and kind mismatches', t => {
  const root = makeTempRoot(t);
  writeArchive(root, 'ok.tre', makeTreBuffer());

  const badEntries = [
    { rawPath: '../outside.tre', priority: 1, kind: 'tre', expect: 'traversal' },
    { rawPath: 'sub/../../outside.tre', priority: 2, kind: 'tre', expect: 'traversal' },
    { rawPath: 'sub/..evil.tre', priority: 3, kind: 'tre', expect: 'traversal' },
    { rawPath: './ok.tre', priority: 4, kind: 'tre', expect: 'traversal' },
    { rawPath: '/etc/passwd', priority: 5, kind: 'tre', expect: 'absolute_path' },
    { rawPath: '\\windows\\system32\\a.tre', priority: 6, kind: 'tre', expect: 'absolute_path' },
    { rawPath: 'C:\\game\\ok.tre', priority: 7, kind: 'tre', expect: 'absolute_path' },
    { rawPath: 'ok\0.tre', priority: 8, kind: 'tre', expect: 'nul_byte' },
    { rawPath: 'ok\x07.tre', priority: 9, kind: 'tre', expect: 'control_char' },
    { rawPath: 'ok\x1b.tre', priority: 10, kind: 'tre', expect: 'control_char' },
    { rawPath: 'ok\x7f.tre', priority: 11, kind: 'tre', expect: 'control_char' },
    { rawPath: 'sub//ok.tre', priority: 12, kind: 'tre', expect: 'empty_segment' },
    { rawPath: 'ok.tre/', priority: 13, kind: 'tre', expect: 'empty_segment' },
    { rawPath: 'con.tre', priority: 14, kind: 'tre', expect: 'reserved_name' },
    { rawPath: 'aux/ok.tre', priority: 15, kind: 'tre', expect: 'reserved_name' },
    { rawPath: 'notes.txt', priority: 16, kind: 'tre', expect: 'invalid_extension' },
    { rawPath: 'ok.tre.bak', priority: 17, kind: 'tre', expect: 'invalid_extension' },
    { rawPath: 'ok.toc', priority: 18, kind: 'tre', expect: 'kind_mismatch' },
    { rawPath: 'ok.tre', priority: 19, kind: 'toc', expect: 'kind_mismatch' },
    { rawPath: 'bad:name.tre', priority: 20, kind: 'tre', expect: 'invalid_char' },
    { rawPath: 'trailing_dot./ok.tre', priority: 21, kind: 'tre', expect: 'invalid_segment' },
    { rawPath: 'trailing_space /ok.tre', priority: 22, kind: 'tre', expect: 'invalid_segment' },
  ];

  const entries = [
    { rawPath: 'ok.tre', priority: 0, kind: 'tre' },
    ...badEntries.map(({ rawPath, priority, kind }) => ({ rawPath, priority, kind })),
  ];

  const res = resolveArchives(root, entries);
  assert.equal(res.archives.length, 1);
  assert.equal(res.archives[0].name, 'ok.tre');
  assert.equal(res.missing.length, 0);
  assert.equal(res.rejected.length, badEntries.length);

  for (let i = 0; i < badEntries.length; i++) {
    const got = res.rejected.find(r => r.priority === badEntries[i].priority);
    assert.ok(got, `expected rejection for priority ${badEntries[i].priority}`);
    assert.equal(got.reason, badEntries[i].expect, `unexpected reason for ${JSON.stringify(badEntries[i].rawPath)}`);
  }
});

test('rejects symlinked files, symlinked parent directories, and symlinked cfg files', t => {
  const root = makeTempRoot(t);
  const outside = makeTempRoot(t, 'swg-files04-out-');

  const valid = writeArchive(root, 'real.tre', makeTreBuffer());
  const outsideTre = writeArchive(outside, 'ext.tre', makeTreBuffer());
  mkdirSync(join(root, 'real_sub'), { recursive: true });
  writeArchive(root, 'real_sub/inner.tre', makeTreBuffer());
  writeFileSync(join(outside, 'evil.cfg'), '[SharedFile]\nsearchTree_00_1=real.tre\n');

  symlinkSync(valid, join(root, 'sym_inside.tre'));
  symlinkSync(outsideTre, join(root, 'sym_outside.tre'));
  symlinkSync(join(root, 'real_sub'), join(root, 'sym_dir'));
  symlinkSync(outside, join(root, 'sym_ext_dir'));
  symlinkSync(join(outside, 'evil.cfg'), join(root, 'symlink.cfg'));

  const res = resolveArchives(root, [
    { rawPath: 'real.tre', priority: 0, kind: 'tre' },
    { rawPath: 'sym_inside.tre', priority: 1, kind: 'tre' },
    { rawPath: 'sym_outside.tre', priority: 2, kind: 'tre' },
    { rawPath: 'sym_dir/inner.tre', priority: 3, kind: 'tre' },
    { rawPath: 'sym_ext_dir/ext.tre', priority: 4, kind: 'tre' },
  ]);

  assert.deepEqual(res.archives.map(a => a.relPath), ['real.tre']);
  assert.equal(res.rejected.length, 4);
  for (const r of res.rejected) {
    assert.equal(r.reason, 'symlink');
  }

  const cfgRes = loadArchivesFromCfgs(root, ['symlink.cfg']);
  assert.equal(cfgRes.archives.length, 0);
  assert.equal(cfgRes.rejected.length, 1);
  assert.equal(cfgRes.rejected[0].reason, 'symlink');
});

test('rejects FIFOs without blocking and directories masquerading as archives', t => {
  const root = makeTempRoot(t);
  writeArchive(root, 'valid.tre', makeTreBuffer());
  mkdirSync(join(root, 'dir_as_file.tre'), { recursive: true });
  const fifoPath = join(root, 'pipe.tre');
  execFileSync('mkfifo', [fifoPath]);

  const res = resolveArchives(root, [
    { rawPath: 'valid.tre', priority: 0, kind: 'tre' },
    { rawPath: 'pipe.tre', priority: 1, kind: 'tre' },
    { rawPath: 'dir_as_file.tre', priority: 2, kind: 'tre' },
  ]);

  assert.deepEqual(res.archives.map(a => a.relPath), ['valid.tre']);
  assert.equal(res.rejected.length, 2);
  assert.equal(res.rejected.find(r => r.relPath === 'pipe.tre')?.reason, 'not_regular_file');
  assert.equal(res.rejected.find(r => r.relPath === 'dir_as_file.tre')?.reason, 'not_regular_file');
});

test('rejects bad magic, swapped TRE/TOC headers, tiny files, and out-of-bounds indices when requested', t => {
  const root = makeTempRoot(t);
  writeArchive(root, 'good.tre', makeTreBuffer({ validIndex: true }));
  writeArchive(root, 'good.toc', makeTocBuffer({ validIndex: true }));
  writeArchive(root, 'bad_magic.tre', makeTreBuffer({ magic: Buffer.from('NOPE0000', 'ascii') }));
  writeArchive(root, 'wrong_endian_tre.tre', makeTreBuffer({ magic: Buffer.from('TREE0005', 'ascii') }));
  writeArchive(root, 'wrong_endian_toc.toc', makeTocBuffer({ magic: Buffer.from('COT 1000', 'ascii') }));
  writeArchive(root, 'toc_in_tre.tre', makeTocBuffer());
  writeArchive(root, 'tre_in_toc.toc', makeTreBuffer());
  writeArchive(root, 'tiny.tre', Buffer.from('EERT5000', 'ascii'));
  writeArchive(root, 'bad_index.tre', makeTreBuffer({ validIndex: false }));
  const badIndexToc = Buffer.alloc(MIN_ARCHIVE_BYTES);
  MAGIC_TOC1.copy(badIndexToc, 0);
  badIndexToc.writeUInt32LE(0, 8);
  badIndexToc.writeUInt32LE(9999, 32);
  writeArchive(root, 'bad_index.toc', badIndexToc);

  const entries = [
    { rawPath: 'good.tre', priority: 0, kind: 'tre' },
    { rawPath: 'good.toc', priority: 1, kind: 'toc' },
    { rawPath: 'bad_magic.tre', priority: 2, kind: 'tre' },
    { rawPath: 'wrong_endian_tre.tre', priority: 3, kind: 'tre' },
    { rawPath: 'wrong_endian_toc.toc', priority: 4, kind: 'toc' },
    { rawPath: 'toc_in_tre.tre', priority: 5, kind: 'tre' },
    { rawPath: 'tre_in_toc.toc', priority: 6, kind: 'toc' },
    { rawPath: 'tiny.tre', priority: 7, kind: 'tre' },
    { rawPath: 'bad_index.tre', priority: 8, kind: 'tre' },
    { rawPath: 'bad_index.toc', priority: 9, kind: 'toc' },
  ];

  const defaultRes = resolveArchives(root, entries);
  assert.deepEqual(defaultRes.archives.map(a => a.name), ['good.tre', 'good.toc', 'bad_index.tre', 'bad_index.toc']);
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'bad_magic.tre')?.reason, 'invalid_magic');
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'wrong_endian_tre.tre')?.reason, 'invalid_magic');
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'wrong_endian_toc.toc')?.reason, 'invalid_magic');
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'toc_in_tre.tre')?.reason, 'invalid_magic');
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'tre_in_toc.toc')?.reason, 'invalid_magic');
  assert.equal(defaultRes.rejected.find(r => r.relPath === 'tiny.tre')?.reason, 'file_too_small');

  const strictRes = resolveArchives(root, entries, { validateIndexBounds: true });
  assert.deepEqual(strictRes.archives.map(a => a.name), ['good.tre', 'good.toc']);
  assert.equal(strictRes.rejected.find(r => r.relPath === 'bad_index.tre')?.reason, 'invalid_index_bounds');
  assert.equal(strictRes.rejected.find(r => r.relPath === 'bad_index.toc')?.reason, 'invalid_index_bounds');

  assert.equal(validateArchiveMagic(Buffer.alloc(10), 'tre', 10).reason, 'file_too_small');
  assert.equal(validateArchiveMagic(Buffer.alloc(10), 'tre', 36).reason, 'short_header');
  assert.equal(validateArchiveMagic(Buffer.alloc(36), 'zip', 36).reason, 'invalid_kind');
});

test('enforces >2 GiB maxFileBytes cap (accepts INT_MAX, rejects INT_MAX + 1) and custom file caps', t => {
  const root = makeTempRoot(t);
  writeSparseArchive(root, 'at_limit.tre', DEFAULT_MAX_FILE_BYTES, MAGIC_TRE5);
  writeSparseArchive(root, 'over_limit.tre', DEFAULT_MAX_FILE_BYTES + 1, MAGIC_TRE5);
  writeArchive(root, 'small.tre', makeTreBuffer({ extraBytes: 10 }));

  const res = resolveArchives(root, [
    { rawPath: 'small.tre', priority: 0, kind: 'tre' },
    { rawPath: 'at_limit.tre', priority: 1, kind: 'tre' },
    { rawPath: 'over_limit.tre', priority: 2, kind: 'tre' },
  ]);

  assert.deepEqual(res.archives.map(a => [a.name, a.bytes]), [
    ['small.tre', 46],
    ['at_limit.tre', DEFAULT_MAX_FILE_BYTES],
  ]);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].relPath, 'over_limit.tre');
  assert.equal(res.rejected[0].reason, 'exceeds_max_file_bytes');
  assert.equal(res.rejected[0].bytes, DEFAULT_MAX_FILE_BYTES + 1);

  const tightCap = resolveArchives(root, [{ rawPath: 'small.tre', priority: 0, kind: 'tre' }], { maxFileBytes: 40 });
  assert.equal(tightCap.archives.length, 0);
  assert.equal(tightCap.rejected[0].reason, 'exceeds_max_file_bytes');
});

test('enforces default maxArchives=512, custom maxArchives, maxPathLen=260, and maxPathDepth', t => {
  const root = makeTempRoot(t);
  const sharedBuf = makeTreBuffer();
  const entries = [];
  for (let i = 0; i < 516; i++) {
    const name = `arch_${String(i).padStart(4, '0')}.tre`;
    writeArchive(root, name, sharedBuf);
    entries.push({ rawPath: name, priority: i, kind: 'tre' });
  }

  const defaultRes = resolveArchives(root, entries);
  assert.equal(defaultRes.archives.length, 512);
  assert.equal(defaultRes.rejected.length, 4);
  assert.equal(defaultRes.archives[0].priority, 0);
  assert.equal(defaultRes.archives[511].priority, 511);
  for (const r of defaultRes.rejected) {
    assert.equal(r.reason, 'max_archives_exceeded');
  }

  const smallCap = resolveArchives(root, entries.slice(0, 5), { maxArchives: 2 });
  assert.deepEqual(smallCap.archives.map(a => a.priority), [0, 1]);
  assert.equal(smallCap.rejected.length, 3);

  const exact260 = 'a'.repeat(256) + '.tre';
  const over260 = 'b'.repeat(257) + '.tre';
  assert.equal(exact260.length, 260);
  assert.equal(over260.length, 261);
  assert.equal(normalizeArchiveRelPath(exact260).ok, true);
  assert.equal(normalizeArchiveRelPath(over260).reason, 'path_too_long');
  assert.equal(normalizeArchiveRelPath('x'.repeat(20) + '.tre', { maxPathLen: 20 }).reason, 'path_too_long');
  assert.equal(normalizeArchiveRelPath('a/b/c/d.tre', { maxPathDepth: 3 }).reason, 'path_too_deep');
});

test('tracks missing flat and subfolder archives separately and handles malformed cfg lines/options', t => {
  const root = makeTempRoot(t);
  writeArchive(root, 'present.tre', makeTreBuffer());

  const cfg = [
    '[SharedFile]',
    'searchTree_00_1=present.tre',
    'searchTree_00_2=missing_flat.tre',
    'searchTree_00_3=missing_dir/pack.tre',
    'searchTree_00_4=missing_dir\\pack.tre',
    'searchTree_00_5="unterminated.tre',
    'searchTree_00_6="quoted.tre" extra',
    'searchTree_00_-1=neg.tre',
    'searchTree_bad=oops.tre',
    'maxSearchPriority=-5',
  ].join('\n');

  const parsed = parseSharedFileCfg(cfg);
  assert.equal(parsed.maxSearchPriority, undefined);
  assert.equal(parsed.entries.length, 4);
  assert.deepEqual(parsed.rejected.map(r => r.reason), [
    'malformed_quote',
    'malformed_value',
    'invalid_priority',
    'invalid_search_key',
    'invalid_max_priority',
  ]);

  const res = resolveArchives(root, parsed.entries);
  assert.deepEqual(res.archives.map(a => a.relPath), ['present.tre']);
  assert.deepEqual(res.missing.map(m => m.relPath), ['missing_dir/pack.tre', 'missing_flat.tre']);

  assert.throws(() => resolveArchives(root, [], { maxArchives: -1 }), RangeError);
  assert.throws(() => resolveArchives(root, [], { maxPathLen: 4 }), RangeError);
  assert.throws(() => resolveArchives(root, [], { maxFileBytes: 10 }), RangeError);
  assert.throws(() => resolveArchives(join(root, 'present.tre'), []), /not a directory/);

  writeFileSync(join(root, 'huge.cfg'), 'x'.repeat(200));
  const hugeCfgRes = loadArchivesFromCfgs(root, ['huge.cfg'], { maxCfgBytes: 100 });
  assert.equal(hugeCfgRes.archives.length, 0);
  assert.equal(hugeCfgRes.rejected[0].reason, 'cfg_too_large');
});
