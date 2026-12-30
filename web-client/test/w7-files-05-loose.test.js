import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ALLOWED_EXTENSIONS, BLOCKED_EXTENSIONS, DEFAULT_LOOSE_POLICY, EDITIONS, FIXED_LOOSE_SIZES, indexLooseOverrides, normalizeLoosePolicy, parseSearchEntries,
  validateRelativePath,
} from '../lib/native-loose.js';

const sha256 = data => createHash('sha256').update(data).digest('hex');

function makeTempDir(t, prefix = 'w7-files-05-') {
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

test('FILES-05: exports editions, default caps, and rejects invalid policy/edition inputs', () => {
  assert.deepEqual(EDITIONS, ['historical', 'source']);
  assert.equal(DEFAULT_LOOSE_POLICY.maxFileBytes, 16 * 1024 * 1024);
  assert.equal(DEFAULT_LOOSE_POLICY.maxTotalBytes, 256 * 1024 * 1024);
  assert.equal(DEFAULT_LOOSE_POLICY.maxFiles, 4096);
  assert.equal(DEFAULT_LOOSE_POLICY.maxDepth, 12);
  assert.deepEqual([...FIXED_LOOSE_SIZES], [['defaultLights.iff', 24]]);

  for (const ext of ['.exe', '.dll', '.key', '.pem', '.env', '.bat', '.sh', '.ps1']) {
    assert.equal(BLOCKED_EXTENSIONS.has(ext), true, `expected blocked extension ${ext}`);
  }
  for (const ext of ['.dds', '.msh', '.sht', '.iff', '.stf', '.ui', '.inc', '.lod', '.apt', '.cdf']) {
    assert.equal(ALLOWED_EXTENSIONS.has(ext), true, `expected allowed extension ${ext}`);
  }

  // Caller cannot unblock hardcoded extensions via allowedExtensions.
  const policy = normalizeLoosePolicy({
    allowedExtensions: ['.dds', '.exe', '.key', '.env', '.sh'],
    blockedExtensions: ['.ogg'],
  });
  assert.equal(policy.allowlist.has('.dds'), true);
  assert.equal(policy.allowlist.has('.exe'), false);
  assert.equal(policy.allowlist.has('.key'), false);
  assert.equal(policy.allowlist.has('.env'), false);
  assert.equal(policy.allowlist.has('.sh'), false);
  assert.equal(policy.extraBlocked.has('.ogg'), true);

  assert.throws(() => normalizeLoosePolicy({ maxFileBytes: 0 }), RangeError);
  assert.throws(() => normalizeLoosePolicy({ maxTotalBytes: -1 }), RangeError);
  assert.throws(() => normalizeLoosePolicy({ maxFiles: 1.5 }), RangeError);
  assert.throws(() => normalizeLoosePolicy({ maxDepth: -1 }), RangeError);
  assert.throws(() => normalizeLoosePolicy('bad'), TypeError);
  assert.throws(() => indexLooseOverrides('/tmp', 'retail'), RangeError);
});

test('FILES-05: parseSearchEntries parses [SharedFile] searchPath/searchAbsolute and rejects unsafe paths', () => {
  const cfg = [
    '\uFEFF[Other]',
    'searchPath_00_99=ignored_section',
    '[SharedFile]',
    '# comment line',
    '; semicolon comment',
    '// slash comment',
    'maxSearchPriority = 95',
    'searchPath_00_80 = override_base',
    'searchPath_01_80="mods\\textures"',
    'searchAbsolute_02_90=defaultLights.iff',
    'searchPath_00_50=/etc/passwd',
    'searchPath_00_50=\\windows\\system32',
    'searchPath_00_50=\\\\server\\share\\mods',
    'searchPath_00_50=C:\\games\\mods',
    'searchPath_00_50=file:///etc/passwd',
    'searchPath_00_50=..\\outside',
    'searchPath_00_50=mods\\..\\..\\outside',
    'searchPath_00_50=mods/../outside',
    'searchPath_00_50=mods//double',
    'searchPath_00_50=mods\\\\double',
    'searchPath_00_50=bad\x07dir',
    'searchPath_00_50=bad\tdir',
    'searchPath_00_50=nul',
    'searchPath_00_50=.env',
    'searchPath_32_50=bad_sku',
    'searchPath_bad_key=nope',
  ].join('\r\n');

  const parsed = parseSearchEntries(cfg, { source: 'custom.cfg' });
  assert.equal(parsed.maxSearchPriority, 95);
  assert.equal(parsed.entries.length, 3);
  assert.deepEqual(
    parsed.entries.map(e => ({ kind: e.kind, sku: e.sku, priority: e.priority, relPath: e.relPath })),
    [
      { kind: 'path', sku: 0, priority: 80, relPath: 'override_base' },
      { kind: 'path', sku: 1, priority: 80, relPath: 'mods/textures' },
      { kind: 'absolute', sku: 2, priority: 90, relPath: 'defaultLights.iff' },
    ],
  );
  assert.equal(parsed.rejected.length, 16);

  const reasons = new Set(parsed.rejected.map(r => r.reason));
  assert.equal(reasons.has('absolute_path'), true);
  assert.equal(reasons.has('traversal'), true);
  assert.equal(reasons.has('invalid_path'), true);
  assert.equal(reasons.has('control_char'), true);
  assert.equal(reasons.has('reserved_name'), true);
  assert.equal(reasons.has('blocked_dotfile'), true);
  assert.equal(reasons.has('invalid_sku'), true);
  assert.equal(reasons.has('invalid_entry'), true);

  // NUL byte fails closed on config and direct path validation.
  const nulParsed = parseSearchEntries('[SharedFile]\nsearchPath_00_10=ok\0evil\n');
  assert.equal(nulParsed.entries.length, 0);
  assert.equal(nulParsed.rejected[0].reason, 'nul_byte');
  assert.deepEqual(validateRelativePath('a/b\0c'), { ok: false, reason: 'nul_byte' });
});

test('FILES-05: supports both editions (historical, source) with correct cfg isolation', t => {
  const root = makeTempDir(t);
  const stockBytes = Buffer.from('DDS-stock-override-payload-0123456789abcdef');
  const customBytes = Buffer.from('DDS-custom-override-payload-0123456789');

  writeRel(root, 'client.cfg', '[SharedFile]\nmaxSearchPriority=99\nsearchPath_00_50=stock_ov\n');
  writeRel(root, 'custom.cfg', '[SharedFile]\nmaxSearchPriority=99\nsearchPath_00_90=custom_ov\n');
  writeRel(root, 'stock_ov/texture/sky.dds', stockBytes);
  writeRel(root, 'custom_ov/texture/sky.dds', customBytes);
  writeRel(root, 'custom_ov/appearance/hero.msh', Buffer.from('MSH-hero-data-012345678901234567890123456'));

  const hist = indexLooseOverrides(root, 'historical');
  assert.equal(hist.edition, 'historical');
  assert.equal(hist.truncated, false);
  assert.equal(hist.files.length, 1);
  assert.equal(hist.files[0].relPath, 'stock_ov/texture/sky.dds');
  assert.equal(hist.files[0].name, 'texture/sky.dds');
  assert.equal(hist.files[0].priority, 50);
  assert.equal(hist.files[0].bytes, stockBytes.length);
  assert.equal(hist.files[0].sha256, sha256(stockBytes));
  assert.match(hist.files[0].stamp, /^\d+:\d+:\d+:\d+:\d+$/);

  const src = indexLooseOverrides(root, 'source');
  assert.equal(src.edition, 'source');
  assert.equal(src.truncated, false);
  assert.deepEqual(src.files, hist.files);

  const custom = indexLooseOverrides(root, 'source', { configFiles: ['client.cfg', 'custom.cfg'] });
  assert.equal(custom.files.find(f => f.name === 'texture/sky.dds').sha256, sha256(customBytes));

  // Explicit roots take precedence over lower priority entries.
  const extraHist = indexLooseOverrides(root, 'historical', {
    roots: [{ path: 'custom_ov', priority: 95 }],
  });
  assert.equal(extraHist.files.length, 2);
  assert.equal(extraHist.files.find(f => f.name === 'texture/sky.dds').priority, 95);
});

test('FILES-05: priority, SKU, searchAbsolute, declaration order, and maxSearchPriority', t => {
  const root = makeTempDir(t);
  writeRel(root, 'p50/texture/a.dds', 'from-p50');
  writeRel(root, 'p80_s0_first/texture/a.dds', 'from-p80-s0-first');
  writeRel(root, 'p80_s0_second/texture/a.dds', 'from-p80-s0-second');
  writeRel(root, 'p80_s1/texture/a.dds', 'from-p80-s1');
  writeRel(root, 'p90/texture/a.dds', 'from-p90');
  writeRel(root, 'p99_blocked/texture/a.dds', 'from-p99-blocked');
  writeRel(root, 'p50/texture/only_low.dds', 'only-low');
  writeRel(root, 'abs_dir/texture/only_abs.dds', 'only-abs');

  const cfg = [
    '[SharedFile]',
    'maxSearchPriority=90',
    'searchPath_00_50=p50',
    'searchPath_00_80=p80_s0_first',
    'searchPath_00_80=p80_s0_second',
    'searchPath_01_80=p80_s1',
    'searchPath_00_90=p90',
    'searchPath_00_99=p99_blocked',
    'searchAbsolute_00_85=abs_dir',
  ].join('\n');

  const res = indexLooseOverrides(root, 'source', { configText: cfg });
  assert.equal(res.truncated, false);
  const byName = new Map(res.files.map(f => [f.name, f]));
  assert.equal(byName.get('texture/a.dds').relPath, 'p90/texture/a.dds');
  assert.equal(byName.get('texture/a.dds').priority, 90);
  assert.equal(byName.get('texture/only_low.dds').relPath, 'p50/texture/only_low.dds');
  assert.equal(byName.get('texture/only_abs.dds').relPath, 'abs_dir/texture/only_abs.dds');
  assert.equal(
    res.rejected.some(r => r.relPath === 'p99_blocked' && r.reason === 'above_max_priority'),
    true,
  );

  // Equal priority: higher SKU wins.
  const skuRes = indexLooseOverrides(root, 'source', {
    configText: '[SharedFile]\nsearchPath_00_80=p80_s0_first\nsearchPath_01_80=p80_s1\n',
  });
  assert.equal(skuRes.files[0].relPath, 'p80_s1/texture/a.dds');

  // Equal priority & SKU: later declaration wins.
  const orderRes = indexLooseOverrides(root, 'source', {
    configText: '[SharedFile]\nsearchPath_00_80=p80_s0_first\nsearchPath_00_80=p80_s0_second\n',
  });
  assert.equal(orderRes.files[0].relPath, 'p80_s0_second/texture/a.dds');

  // Shadowed lower-priority duplicate must NOT consume maxFiles quota.
  const quotaRes = indexLooseOverrides(root, 'source', {
    configText: '[SharedFile]\nsearchPath_00_50=p50\nsearchPath_00_90=p90\n',
    policy: { maxFiles: 2 },
  });
  assert.equal(quotaRes.truncated, false);
  assert.equal(quotaRes.files.length, 2);
});

test('FILES-05: rejects symlinks, FIFOs, masquerading dirs, blocked/secret extensions, and unsupported types', t => {
  const root = makeTempDir(t);
  const outside = makeTempDir(t, 'w7-files-05-out-');
  const outsideSecret = writeRel(outside, 'secret.dds', 'outside-secret');

  writeRel(root, 'ov/texture/good.dds', 'valid-dds-data');
  writeRel(root, 'ov/defaultLights.iff', Buffer.alloc(24, 1));

  // Blocked secret / executable / config / dotfile / double-extension files.
  for (const rel of [
    'ov/bin/run.exe',
    'ov/bin/lib.dll',
    'ov/certs/priv.key',
    'ov/certs/cert.pem',
    'ov/app.env',
    'ov/.env',
    'ov/.env.local',
    'ov/id_rsa',
    'ov/scripts/a.bat',
    'ov/scripts/a.sh',
    'ov/scripts/a.ps1',
    'ov/config/server.cfg',
    'ov/config/app.ini',
    'ov/texture/server.key.dds',
    'ov/notes.txt',
    'ov/secrets.json',
  ]) {
    writeRel(root, rel, 'blocked-payload');
  }

  // Symlink file, symlink dir, symlinked search root, symlinked cfg.
  symlinkSync(outsideSecret, join(root, 'ov/texture/sym_file.dds'));
  symlinkSync(outside, join(root, 'ov/sym_dir'));
  symlinkSync(outside, join(root, 'sym_root'));
  symlinkSync(outsideSecret, join(root, 'client.cfg'));

  // Directory masquerading as a file for searchAbsolute.
  mkdirSync(join(root, 'fake_asset.dds'), { recursive: true });
  writeRel(root, 'fake_asset.dds/inside.dds', 'should-not-index');

  // Regular file targeted by searchPath (expects directory).
  writeRel(root, 'file_as_path.dds', 'not-a-dir');

  // FIFO inside search root.
  const fifoPath = join(root, 'ov/texture/pipe.dds');
  const hasFifo = makeFifo(fifoPath);

  const res = indexLooseOverrides(root, 'source', {
    roots: [
      { path: 'ov', priority: 90 },
      { path: 'sym_root', priority: 85 },
      { path: 'fake_asset.dds', priority: 80, kind: 'absolute' },
      { path: 'file_as_path.dds', priority: 75, kind: 'path' },
    ],
  });

  assert.deepEqual(
    res.files.map(f => f.name),
    [
      'defaultLights.iff',
      'texture/good.dds',
    ],
  );

  const reasonByPath = new Map(res.rejected.map(r => [r.relPath, r.reason]));
  assert.equal(reasonByPath.get('client.cfg'), 'symlink');
  assert.equal(reasonByPath.get('sym_root'), 'symlink');
  assert.equal(reasonByPath.get('ov/texture/sym_file.dds'), 'symlink');
  assert.equal(reasonByPath.get('ov/sym_dir'), 'symlink');
  assert.equal(reasonByPath.get('fake_asset.dds'), 'not_regular_file');
  assert.equal(reasonByPath.get('file_as_path.dds'), 'not_directory');
  if (hasFifo) {
    assert.equal(reasonByPath.get('ov/texture/pipe.dds'), 'fifo');
  }

  for (const blocked of [
    'ov/bin/run.exe',
    'ov/bin/lib.dll',
    'ov/certs/priv.key',
    'ov/certs/cert.pem',
    'ov/app.env',
    'ov/.env',
    'ov/.env.local',
    'ov/id_rsa',
    'ov/scripts/a.bat',
    'ov/scripts/a.sh',
    'ov/scripts/a.ps1',
    'ov/config/server.cfg',
    'ov/config/app.ini',
    'ov/texture/server.key.dds',
  ]) {
    assert.equal(reasonByPath.get(blocked), 'blocked_extension', `expected blocked_extension for ${blocked}`);
  }
  assert.equal(reasonByPath.get('ov/notes.txt'), 'unsupported_extension');
  assert.equal(reasonByPath.get('ov/secrets.json'), 'unsupported_extension');

  // The fixed root file is optional, but when present must have its exact layout.
  for (const size of [23, 24, 25]) {
    writeRel(root, 'ov/defaultLights.iff', Buffer.alloc(size));
    const fixed = indexLooseOverrides(root, 'source', {
      roots: [{ path: 'ov', priority: 90 }],
      policy: { enforceFixedSizes: true },
    });
    assert.equal(fixed.files.some(f => f.name === 'defaultLights.iff'), size === 24);
    assert.equal(fixed.rejected.some(r => r.relPath === 'ov/defaultLights.iff' && r.reason === 'fixed_size_mismatch'), size !== 24);
  }
});

test('FILES-05: enforces maxFileBytes, maxTotalBytes, maxFiles, maxDepth, minFileBytes, and deterministic order', t => {
  const root = makeTempDir(t);
  writeRel(root, 'ov/a.dds', Buffer.alloc(10, 0x41));
  writeRel(root, 'ov/b.dds', Buffer.alloc(10, 0x42));
  writeRel(root, 'ov/c.dds', Buffer.alloc(10, 0x43));
  writeRel(root, 'ov/big.dds', Buffer.alloc(11, 0x44));
  writeRel(root, 'ov/d1/x.dds', Buffer.alloc(5, 0x45));
  writeRel(root, 'ov/d1/d2/y.dds', Buffer.alloc(5, 0x46));

  // maxFileBytes: exact 10 allowed, 11 rejected without truncating.
  const fileCap = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { maxFileBytes: 10 },
  });
  assert.equal(fileCap.truncated, false);
  assert.equal(fileCap.files.some(f => f.name === 'a.dds'), true);
  assert.equal(fileCap.files.some(f => f.name === 'big.dds'), false);
  assert.equal(
    fileCap.rejected.some(r => r.relPath === 'ov/big.dds' && r.reason === 'max_file_bytes'),
    true,
  );

  // maxTotalBytes: 20 fits a.dds + b.dds, then c.dds triggers truncation.
  const totalCap = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { maxFileBytes: 10, maxTotalBytes: 20 },
  });
  assert.equal(totalCap.truncated, true);
  assert.deepEqual(totalCap.files.map(f => f.name), ['a.dds', 'b.dds']);
  assert.equal(
    totalCap.rejected.some(r => r.relPath === 'ov/c.dds' && r.reason === 'max_total_bytes'),
    true,
  );

  // maxFiles: 2 files admitted, third triggers truncation.
  const countCap = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { maxFiles: 2 },
  });
  assert.equal(countCap.truncated, true);
  assert.equal(countCap.files.length, 2);
  assert.equal(
    countCap.rejected.some(r => r.reason === 'max_files'),
    true,
  );

  // maxDepth: 0 admits root children only; 1 admits d1/x.dds but rejects d1/d2.
  const depth0 = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { maxDepth: 0 },
  });
  assert.deepEqual(depth0.files.map(f => f.name), ['a.dds', 'b.dds', 'big.dds', 'c.dds']);
  assert.equal(
    depth0.rejected.some(r => r.relPath === 'ov/d1' && r.reason === 'max_depth'),
    true,
  );

  const depth1 = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { maxDepth: 1 },
  });
  assert.equal(depth1.files.some(f => f.name === 'd1/x.dds'), true);
  assert.equal(depth1.files.some(f => f.name === 'd1/d2/y.dds'), false);
  assert.equal(
    depth1.rejected.some(r => r.relPath === 'ov/d1/d2' && r.reason === 'max_depth'),
    true,
  );

  // minFileBytes filters undersized assets.
  const minCap = indexLooseOverrides(root, 'source', {
    roots: ['ov'],
    policy: { minFileBytes: 10 },
  });
  assert.equal(minCap.files.some(f => f.name === 'd1/x.dds'), false);
  assert.equal(
    minCap.rejected.some(r => r.relPath === 'ov/d1/x.dds' && r.reason === 'min_file_bytes'),
    true,
  );

  // Repeated runs return identical deterministic ordering and digests.
  const run1 = indexLooseOverrides(root, 'source', { roots: ['ov'] });
  const run2 = indexLooseOverrides(root, 'source', { roots: ['ov'] });
  assert.deepEqual(run1, run2);
  const names = run1.files.map(f => f.name);
  assert.deepEqual(names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
});

test('FILES-05: stripBidiAndBom handles UTF-8 BOM under Latin-1 fallback and hashScratch reuses cleanly across sizes', t => {
  const root = makeTempDir(t);

  // Direct parseSearchEntries with single/repeated Latin-1-decoded UTF-8 BOM and mixed UTF-16 BOM.
  const direct = parseSearchEntries(
    '\xef\xbb\xbf[SharedFile]\n\xef\xbb\xbf\uFEFF\xef\xbb\xbfsearchPath_00_10=ov\n',
    { source: 'client.cfg' },
  );
  assert.equal(direct.rejected.length, 0);
  assert.deepEqual(direct.entries.map(e => e.relPath), ['ov']);

  // On-disk cfg with raw UTF-8 BOM + invalid UTF-8 high byte (0xff) forcing Latin-1 fallback in readRegularUtf8.
  const bomLatinCfg = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]),
    Buffer.from('[SharedFile]\n# latin1 '),
    Buffer.from([0xff, 0xfe, 0x0a]),
    Buffer.from('searchPath_00_20=ov\n'),
  ]);
  writeRel(root, 'client.cfg', bomLatinCfg);

  // Varying file sizes around 64 KiB scratch boundary to confirm zero cross-file hash bleed.
  const samples = [
    ['ov/00_empty.dds', Buffer.alloc(0)],
    ['ov/01_small.dds', Buffer.from('hello')],
    ['ov/02_exact64k.dds', Buffer.alloc(64 * 1024, 0xab)],
    ['ov/03_over150k.dds', Buffer.alloc(150 * 1024, 0xcd)],
    ['ov/04_tiny_after_big.dds', Buffer.from('xyz')],
  ];
  for (const [rel, buf] of samples) writeRel(root, rel, buf);

  const indexed = indexLooseOverrides(root, 'source', { configFiles: ['client.cfg'] });
  assert.equal(indexed.rejected.length, 0);
  assert.equal(indexed.files.length, samples.length);
  const byRel = new Map(indexed.files.map(f => [f.relPath, f]));
  for (const [rel, buf] of samples) {
    const row = byRel.get(rel);
    assert.ok(row, `missing indexed file ${rel}`);
    assert.equal(row.bytes, buf.length);
    assert.equal(row.sha256, sha256(buf), `sha256 mismatch for ${rel}`);
  }
});
