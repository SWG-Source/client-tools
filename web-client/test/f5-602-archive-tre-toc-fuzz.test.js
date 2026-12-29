import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  Assets,
  chunks,
  crcNames,
  floorTriangles,
  indexToc,
  meshParts,
  portalCells,
} from '../lib/assets.js';
import { GameFiles, installationFolder } from '../lib/game-files.js';
import { archiveKey, readTree } from '../lib/visual-mounts.js';
import { buildCatalog, createNativeApp, parsePins, parseRange } from '../lib/native-app.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTempDir(t, prefix = 'f5-602-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const u32le = n => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
};

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const iffChunk = (tag, body) => {
  const hdr = Buffer.alloc(8);
  hdr.write(tag, 0, 4, 'latin1');
  hdr.writeUInt32BE(body.length, 4);
  return Buffer.concat([hdr, body]);
};

const iffForm = (tag, ...parts) => iffChunk('FORM', Buffer.concat([Buffer.from(tag, 'ascii'), ...parts]));

function buildToc({ archives = ['patch_00.tre'], entries = [], terminateLast = true } = {}) {
  const archiveTable = Buffer.from(archives.map(a => a + '\0').join(''), 'latin1');
  const hdr = Buffer.alloc(36);
  hdr.write(' COT1000', 0, 8, 'latin1');
  hdr.writeUInt32LE(0, 8);
  hdr.writeUInt32LE(entries.length, 12);
  hdr.writeUInt32LE(archiveTable.length, 32);

  const recs = Buffer.alloc(entries.length * 24);
  const nameParts = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const off = i * 24;
    recs[off] = e.method ?? 0;
    recs.writeUInt16LE(e.archiveIndex ?? 0, off + 2);
    recs.writeUInt32LE(e.offset ?? 0, off + 12);
    recs.writeUInt32LE(e.length ?? 16, off + 16);
    recs.writeUInt32LE(e.packed ?? e.length ?? 16, off + 20);
    const addNul = i < entries.length - 1 || terminateLast;
    nameParts.push(Buffer.from(e.name + (addNul ? '\0' : ''), 'latin1'));
  }
  return Buffer.concat([hdr, archiveTable, recs, ...nameParts]);
}

function buildTre(names, entries) {
  const nameBuf = Buffer.from(names.map(s => s + '\0').join(''), 'latin1');
  const rowBuf = Buffer.alloc(entries.length * 24);
  let nameOff = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    rowBuf.writeUInt32LE(e.length ?? 0, i * 24 + 4);
    rowBuf.writeUInt32LE(e.offset ?? 36, i * 24 + 8);
    rowBuf.writeUInt32LE(e.method ?? 0, i * 24 + 12);
    rowBuf.writeUInt32LE(e.packed ?? e.length ?? 0, i * 24 + 16);
    rowBuf.writeUInt32LE(nameOff, i * 24 + 20);
    nameOff += names[i].length + 1;
  }
  const hdr = Buffer.alloc(36);
  hdr.write('EERT5000', 0, 8, 'latin1');
  hdr.writeUInt32LE(entries.length, 8);
  hdr.writeUInt32LE(36, 12);
  hdr.writeUInt32LE(0, 16);
  hdr.writeUInt32LE(rowBuf.length, 20);
  hdr.writeUInt32LE(0, 24);
  hdr.writeUInt32LE(nameBuf.length, 28);
  hdr.writeUInt32LE(nameBuf.length, 32);
  return Buffer.concat([hdr, rowBuf, nameBuf]);
}

test('F5-602 indexToc commits atomically and rejects truncated/traversal/corrupt TOCs without poisoning entries', () => {
  // Truncated second entry must leave existing map untouched.
  const truncated = buildToc({
    entries: [
      { name: 'appearance/first_ok.msh', offset: 0, length: 12, packed: 12 },
      { name: 'appearance/unterminated.msh', offset: 12, length: 12, packed: 12 },
    ],
    terminateLast: false,
  });
  const map = new Map([['appearance/prior.msh', { archive: 'base.tre', method: 0, offset: 0, length: 8, packed: 8 }]]);
  assert.equal(indexToc(truncated, map, 0, true), undefined);
  assert.deepEqual([...map.keys()], ['appearance/prior.msh']);

  // Non-zero byteOffset Uint8Array view with traversal & valid entries.
  const mixed = buildToc({
    archives: ['patch_00.tre', 'Local Server-v3.0.tre', '../evil.tre', 'con.tre'],
    entries: [
      { name: 'appearance/../../etc/passwd.msh', archiveIndex: 0 },
      { name: '/appearance/abs.msh', archiveIndex: 0 },
      { name: 'appearance\\..\\evil.msh', archiveIndex: 0 },
      { name: 'appearance/server.msh', archiveIndex: 1 },
      { name: 'appearance/bad_arch.msh', archiveIndex: 2 },
      { name: 'appearance/reserved.msh', archiveIndex: 3 },
      { name: 'appearance/good.msh', archiveIndex: 0, offset: 0, length: 16, packed: 16 },
    ],
  });
  const backing = Buffer.alloc(mixed.length + 13, 0xaa);
  mixed.copy(backing, 7);
  const view = new Uint8Array(backing.buffer, backing.byteOffset + 7, mixed.length);
  const filtered = new Map();
  assert.equal(indexToc(view, filtered, 0, true), true);
  assert.deepEqual([...filtered].map(([key, entry]) => [key, entry.archive]), [
    ['appearance/server.msh', 'Local Server-v3.0.tre'],
    ['appearance/good.msh', 'patch_00.tre'],
  ]);

  // Deterministic fuzz across malformed TOC binaries.
  const rng = mulberry32(0xf560201);
  for (let i = 0; i < 400; i++) {
    const len = Math.floor(rng() * 512);
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
    if (len >= 8 && i % 2 === 0) buf.write(' COT1000', 0, 8, 'latin1');
    if (len >= 12 && i % 4 === 0) buf.writeUInt32LE(0, 8);
    const out = new Map();
    const ok = indexToc(buf, out, 0, i % 2 === 0);
    if (ok !== true) assert.equal(out.size, 0, `fuzz iter ${i} leaked entries on falsy return`);
    for (const key of out.keys()) {
      assert.equal(archiveKey(key), true, `fuzz iter ${i} admitted bad key ${JSON.stringify(key)}`);
    }
  }
});

test('F5-602 Assets detects sku1 dangling/loop symlinks and catches corrupt zlib in verifyInstallation and environmentTable', t => {
  const root = makeTempDir(t, 'f5-602-assets-');
  const validCstb = iffForm(
    'CSTB',
    iffChunk('CRCT', u32le(1)),
    iffChunk('STRT', u32le(0)),
    iffChunk('STNG', Buffer.from('object/a.iff\0')),
  );

  // 1. Dangling symlink for sku1_client.toc must fail index verification.
  const dangleDir = join(root, 'dangle');
  mkdirSync(dangleDir);
  writeFileSync(join(dangleDir, 'sku0_client.toc'), buildToc({
    entries: [{ name: 'misc/object_template_crc_string_table.iff', offset: 0, length: validCstb.length, packed: validCstb.length }],
  }));
  writeFileSync(join(dangleDir, 'patch_00.tre'), validCstb);
  symlinkSync(join(dangleDir, 'missing.toc'), join(dangleDir, 'sku1_client.toc'));
  const dangleAssets = new Assets(undefined, dangleDir, 'historical');
  assert.deepEqual(dangleAssets.verifyInstallation(), { issue: 'index', detail: 'sku1_client.toc' });

  // 2. Symlink loop for sku1_client.toc must fail index verification.
  const loopDir = join(root, 'loop');
  mkdirSync(loopDir);
  writeFileSync(join(loopDir, 'sku0_client.toc'), buildToc({
    entries: [{ name: 'misc/object_template_crc_string_table.iff', offset: 0, length: validCstb.length, packed: validCstb.length }],
  }));
  writeFileSync(join(loopDir, 'patch_00.tre'), validCstb);
  symlinkSync(join(loopDir, 'sku1_client.toc'), join(loopDir, 'sku1_client.toc'));
  const loopAssets = new Assets(undefined, loopDir, 'historical');
  assert.deepEqual(loopAssets.verifyInstallation(), { issue: 'index', detail: 'sku1_client.toc' });

  // 3. Corrupt zlib template archive entry in a stock archive (with a valid developer table outside it) returns { issue: 'templates' }.
  const tplDir = join(root, 'tpl-client');
  const tplData = join(root, 'tpl-data');
  mkdirSync(tplDir);
  mkdirSync(join(tplData, 'misc'), { recursive: true });
  writeFileSync(join(tplData, 'misc/object_template_crc_string_table.iff'), validCstb);
  writeFileSync(join(tplDir, 'sku0_client.toc'), buildToc({
    entries: [{ name: 'misc/object_template_crc_string_table.iff', method: 2, offset: 0, length: 128, packed: 16 }],
  }));
  writeFileSync(join(tplDir, 'patch_00.tre'), Buffer.alloc(64, 0xff));
  const tplAssets = new Assets(tplData, tplDir);
  assert.deepEqual(tplAssets.verifyInstallation(), { issue: 'templates' });

  // 4. Corrupt zlib / missing archive for environmentTable() returns undefined instead of throwing.
  const envDir = join(root, 'env-client');
  mkdirSync(envDir);
  writeFileSync(join(envDir, 'sku0_client.toc'), buildToc({
    entries: [{ name: 'datatables/environment/tatooine.iff', method: 2, offset: 0, length: 64, packed: 16 }],
  }));
  writeFileSync(join(envDir, 'patch_00.tre'), Buffer.alloc(64, 0xaa));
  const envAssets = new Assets(undefined, envDir, 'historical');
  assert.equal(envAssets.environmentTable('tatooine'), undefined);
  assert.equal(envAssets.environmentTable('../escape'), undefined);
  assert.equal(envAssets.file('appearance/../../etc/passwd.msh'), undefined);
  assert.equal(envAssets.file('/etc/passwd'), undefined);
});

test('F5-602 readTree handles sparse ~4GiB/5GiB files, traversal names, symlink loops, and fuzzed headers', t => {
  const root = makeTempDir(t, 'f5-602-tre-');

  // Sparse TRE near 4 GiB offset with valid member entry.
  const sp4 = join(root, 'sparse_4g.tre');
  const fd4 = openSync(sp4, 'w+');
  const hdr4 = Buffer.alloc(36);
  hdr4.write('EERT5000', 0, 8, 'latin1');
  hdr4.writeUInt32LE(1, 8);
  hdr4.writeUInt32LE(0xfffff000, 12);
  hdr4.writeUInt32LE(0, 16);
  hdr4.writeUInt32LE(24, 20);
  hdr4.writeUInt32LE(0, 24);
  hdr4.writeUInt32LE(32, 28);
  hdr4.writeUInt32LE(32, 32);
  writeSync(fd4, hdr4, 0, 36, 0);
  const row4 = Buffer.alloc(24);
  row4.writeUInt32LE(16, 4);
  row4.writeUInt32LE(0xffffeff0, 8);
  row4.writeUInt32LE(0, 12);
  row4.writeUInt32LE(0, 20);
  writeSync(fd4, row4, 0, 24, 0xfffff000);
  const name4 = Buffer.alloc(32);
  name4.write('texture/sparse_ok.dds\0', 0, 'latin1');
  writeSync(fd4, name4, 0, 32, 0xfffff000 + 24);
  closeSync(fd4);
  const rfd4 = openSync(sp4, 'r');
  try {
    const items = readTree(rfd4, 'sparse_4g.tre', 0xfffff000 + 56, 10, 32 * 1024 * 1024);
    assert.equal(items.get('texture/sparse_ok.dds')?.offset, 0xffffeff0);
  } finally {
    closeSync(rfd4);
  }

  // Sparse 5 GiB (> 2^32) file with zeroed table rejects compressed header or returns clean empty map.
  const sp5 = join(root, 'sparse_5g.tre');
  const fd5 = openSync(sp5, 'w+');
  writeSync(fd5, hdr4, 0, 36, 0);
  closeSync(fd5);
  truncateSync(sp5, 5 * 1024 * 1024 * 1024);
  const rfd5 = openSync(sp5, 'r');
  try {
    const items = readTree(rfd5, 'sparse_5g.tre', 5 * 1024 * 1024 * 1024, 10, 32 * 1024 * 1024);
    assert.equal(items.size, 0);
  } finally {
    closeSync(rfd5);
  }

  // Invalid sizes and mismatched compressed table lengths throw cleanly.
  const nastyNames = [
    '../texture/a.dds',
    'texture/../../etc/passwd.dds',
    '/texture/abs.dds',
    'texture\\..\\evil.dds',
    'texture/\x01a.dds',
    'texture/\x7fa.dds',
    'texture/a/../b.dds',
    'texture/ok.dds',
  ];
  const treBuf = buildTre(nastyNames, nastyNames.map(() => ({ length: 0 })));
  const trePath = join(root, 'nasty.tre');
  writeFileSync(trePath, treBuf);
  const tfd = openSync(trePath, 'r');
  try {
    const m = readTree(tfd, 'nasty.tre', treBuf.length, 50, 32 * 1024 * 1024);
    assert.deepEqual([...m.keys()], ['texture/ok.dds']);
    for (const badSize of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 36.5]) {
      assert.throws(() => readTree(tfd, 'nasty.tre', badSize, 50, 32 * 1024 * 1024));
    }
  } finally {
    closeSync(tfd);
  }

  // Mismatched deflated table size is rejected.
  const deflated = deflateSync(Buffer.alloc(24));
  const bombHdr = Buffer.alloc(36);
  bombHdr.write('EERT5000', 0, 8, 'latin1');
  bombHdr.writeUInt32LE(2, 8);
  bombHdr.writeUInt32LE(36, 12);
  bombHdr.writeUInt32LE(2, 16);
  bombHdr.writeUInt32LE(deflated.length, 20);
  bombHdr.writeUInt32LE(0, 24);
  bombHdr.writeUInt32LE(15, 28);
  bombHdr.writeUInt32LE(15, 32);
  const bombBuf = Buffer.concat([bombHdr, deflated, Buffer.from('texture/ok.dds\0')]);
  const bombPath = join(root, 'bomb.tre');
  writeFileSync(bombPath, bombBuf);
  const bfd = openSync(bombPath, 'r');
  try {
    assert.throws(() => readTree(bfd, 'bomb.tre', bombBuf.length, 50, 32 * 1024 * 1024));
  } finally {
    closeSync(bfd);
  }

  // Deterministic fuzz across 300 malformed TRE headers.
  const rng = mulberry32(0xf560202);
  const fuzzPath = join(root, 'fuzz.tre');
  for (let i = 0; i < 300; i++) {
    const buf = Buffer.alloc(36 + Math.floor(rng() * 320));
    buf.write('EERT5000', 0, 8, 'latin1');
    for (let j = 8; j < buf.length; j++) buf[j] = Math.floor(rng() * 256);
    if (i % 4 === 0) {
      buf.writeUInt32LE(Math.floor(rng() * 4), 8);
      buf.writeUInt32LE(36 + Math.floor(rng() * 64), 12);
      buf.writeUInt32LE([0, 1, 2, 0xffffffff][i % 4], 16);
      buf.writeUInt32LE(Math.floor(rng() * 128), 20);
      buf.writeUInt32LE([0, 1, 2, 0xffffffff][i % 4], 24);
      buf.writeUInt32LE(Math.floor(rng() * 128), 28);
      buf.writeUInt32LE(Math.floor(rng() * 128), 32);
    }
    writeFileSync(fuzzPath, buf);
    const ffd = openSync(fuzzPath, 'r');
    try {
      readTree(ffd, 'fuzz.tre', buf.length, 50, 32 * 1024 * 1024);
    } catch (err) {
      assert.equal(err instanceof TypeError, false, `unexpected TypeError at iter ${i}: ${err.message}`);
      assert.equal(err instanceof RangeError, false, `unexpected RangeError at iter ${i}: ${err.message}`);
    } finally {
      closeSync(ffd);
    }
  }
});

test('F5-602 IFF parsers tolerate deterministic binary fuzz, deep nesting, and zero-length FORM traps', () => {
  // Nesting > 24 throws explicitly.
  let deep = Buffer.alloc(0);
  for (let i = 0; i < 28; i++) {
    const h = Buffer.alloc(12);
    h.write('FORM', 0, 4, 'latin1');
    h.writeUInt32BE(4 + deep.length, 4);
    h.write('AAAA', 8, 4, 'latin1');
    deep = Buffer.concat([h, deep]);
  }
  assert.throws(() => chunks(deep, () => {}), /nesting/i);

  // Zero-length FORM and u32-max chunk length throw cleanly.
  const zeroForm = Buffer.alloc(8);
  zeroForm.write('FORM', 0, 4, 'latin1');
  assert.throws(() => chunks(zeroForm, () => {}), /Missing IFF type/);

  const hugeChunk = Buffer.alloc(8);
  hugeChunk.write('DATA', 0, 4, 'latin1');
  hugeChunk.writeUInt32BE(0xffffffff, 4);
  assert.throws(() => chunks(hugeChunk, () => {}), /Truncated IFF/);

  // Deterministic fuzz across chunks, crcNames, floorTriangles, portalCells, meshParts.
  const rng = mulberry32(0xf560203);
  for (let i = 0; i < 400; i++) {
    const len = Math.floor(rng() * 480);
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
    if (len >= 4 && i % 3 === 0) buf.write('FORM', 0, 4, 'latin1');
    assert.ok(crcNames(buf) instanceof Map);
    for (const fn of [
      () => chunks(buf, () => {}),
      () => floorTriangles(buf),
      () => portalCells(buf),
      () => meshParts(buf, () => null),
    ]) {
      try {
        fn();
      } catch (err) {
        assert.equal(err instanceof TypeError, false, `unexpected TypeError at iter ${i}: ${err.message}`);
        assert.equal(err instanceof RangeError, false, `unexpected RangeError at iter ${i}: ${err.message}`);
      }
    }
  }
});

test('F5-602 GameFiles and installationFolder reject symlink loops, dangling dirs, sparse settings, and control chars', async t => {
  const root = makeTempDir(t, 'f5-602-gf-');

  for (const bad of ['', 'C:', '\\\\server\\share', 'C:\\con\\swg', 'C:\\SWG.', 'C:\\SWG \\sub', 'C:\\SWG\0x', 'C:\\SWG\x7f', 123, null]) {
    assert.equal(installationFolder(bad), undefined, `should reject ${JSON.stringify(bad)}`);
  }

  const dangling = join(root, 'dangling_dir');
  symlinkSync(join(root, 'missing_dir'), dangling);
  const gf1 = new GameFiles({ file: join(root, 'gf1.json'), client: '' });
  t.after(() => gf1.close());
  assert.equal((await gf1.choose(undefined, dangling)).issue, 'folder');

  const loopDir = join(root, 'loop_dir');
  symlinkSync(loopDir, loopDir);
  assert.equal((await gf1.choose(undefined, loopDir)).issue, 'folder');

  const loopSettings = join(root, 'loop_settings.json');
  symlinkSync(loopSettings, loopSettings);
  const gf2 = new GameFiles({ file: loopSettings, client: '' });
  t.after(() => gf2.close());
  assert.equal((await gf2.status()).issue, 'settings');

  const sparseBig = join(root, 'sparse_big.json');
  writeFileSync(sparseBig, '');
  truncateSync(sparseBig, 1024 * 1024);
  const gf3 = new GameFiles({ file: sparseBig, client: '' });
  t.after(() => gf3.close());
  assert.equal((await gf3.status()).issue, 'settings');

  const sparseSmall = join(root, 'sparse_small.json');
  writeFileSync(sparseSmall, '');
  truncateSync(sparseSmall, 1024);
  const gf4 = new GameFiles({ file: sparseSmall, client: '' });
  t.after(() => gf4.close());
  assert.equal((await gf4.status()).issue, 'settings');
});

test('F5-602 parsePins, buildCatalog, parseRange, and live HTTP Range enforce bounds and reject traversal', async t => {
  const root = makeTempDir(t, 'f5-602-pins-');

  // Direct buildCatalog call with ../ traversal name must fail closed.
  const gameDir = join(root, 'game');
  const appDir = join(root, 'app');
  mkdirSync(gameDir);
  mkdirSync(appDir);
  const secret = Buffer.alloc(36, 0x42);
  writeFileSync(join(root, 'secret.tre'), secret);
  assert.throws(
    () => buildCatalog(gameDir, 'historical', [{
      name: '../secret.tre',
      role: 'stock',
      priority: 0,
      bytes: 36,
      head: 36,
      sha256: sha256(secret),
    }]),
    /unavailable or changed/,
  );

  // Pin names, byte counts, roles and optional index hashes must be valid.
  for (const badPin of [
    '[]',
    JSON.stringify([{ name: '../a.tre', role: 'stock', priority: 0, bytes: 36, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'a.tre', role: 'stock', priority: 0, bytes: 2147483648, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'a.tre', role: 'stock', priority: 0, bytes: 36, head: 36, sha256: '0'.repeat(64), indexHash: '' }]),
  ]) {
    assert.throws(() => parsePins(badPin));
  }
  const pin = { name: 'sample.tre', role: 'stock', priority: 1, bytes: 36, head: 36, sha256: sha256(secret) };
  for (const role of ['stock', 'source']) {
    assert.deepEqual(parsePins(JSON.stringify([{ ...pin, role }])), [{ ...pin, role }]);
  }
  assert.throws(() => parsePins(JSON.stringify([{ ...pin, role: 'historical' }])));

  // parseRange adversarial matrix.
  const badHeaders = [
    '', 'bytes=', 'bytes=-', 'bytes=-0', 'bytes=-000000000000000',
    'bytes=0-9999999999999999', 'bytes=5-4', 'bytes=0-1,2-3',
    'BYTES=0-1', 'bytes=+0-1', 'bytes=--1', 'bytes=0-1\r\n', 'bytes=0-1\0',
    'bytes=18446744073709551615-18446744073709551615', ['bytes=0-1'],
  ];
  for (const h of badHeaders) {
    assert.equal(parseRange(h, 100), null, `expected null for ${JSON.stringify(h)}`);
  }
  for (const badLen of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 1.5]) {
    assert.equal(parseRange('bytes=0-1', badLen), null);
  }
  assert.deepEqual(parseRange('bytes=-999999999999999', 100), { start: 0, end: 99, partial: true });

  // Live ephemeral-port HTTP Range fuzz on /native/archive/<id>.
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default 1;\n');
  const tre = Buffer.alloc(64);
  tre.write('EERT5000', 0, 8, 'latin1');
  tre.writeUInt32LE(36, 12);
  tre.writeUInt32LE(16, 20);
  tre.writeUInt32LE(12, 28);
  writeFileSync(join(gameDir, 'patch_00.tre'), tre);
  const pins = JSON.stringify([{
    name: 'patch_00.tre',
    role: 'stock',
    priority: 0,
    bytes: tre.length,
    head: 36,
    sha256: sha256(tre.subarray(0, 36)),
    indexHash: sha256(tre.subarray(36, 64)),
  }]);
  const route = createNativeApp({
    appDir,
    game: { status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }) },
    pins,
  });
  t.after(() => route.close());   // it keeps archives open for the next read
  const server = http.createServer(async (req, res) => {
    if (!await route(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const rawGet = (path, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });

  const manifestRes = await rawGet('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(manifestRes.status, 200);
  const id = JSON.parse(manifestRes.body.toString('utf8')).files[0].id;

  const okSlice = await rawGet('/native/archive/' + id, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-63' });
  assert.equal(okSlice.status, 206);
  assert.equal(okSlice.body.length, 64);

  for (const rng of [
    '', 'bytes=0-64', 'bytes=64-64', 'bytes=10-5', 'bytes=0-', 'bytes=-10',
    'bytes=0-1,2-3', 'bytes=0-524288', 'bytes=0-99999999999', 'bytes=-0', 'BYTES=0-1',
  ]) {
    const res = await rawGet('/native/archive/' + id, { 'X-SWG-Archive': 'range-v1', Range: rng });
    assert.equal(res.status, 416, `expected 416 for Range=${JSON.stringify(rng)}`);
  }

  for (const p of ['/native/archive/../config.json', '/native/archive/%2e%2e/config.json']) {
    const res = await rawGet(p, { 'X-SWG-Archive': 'range-v1' });
    assert.equal(res.status, 404);
  }
});
