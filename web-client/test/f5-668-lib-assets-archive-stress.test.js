import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { Assets, indexToc, meshParts } from '../lib/assets.js';
import { parseUniqueJson } from '../lib/unique-json.js';
import {
  buildCatalog,
  parsePins,
  readConfinedFile } from '../lib/native-app.js';

const MAX_HEAD = 16 * 1024 * 1024;
const INT_MAX = 2147483647;
const sha256 = data => createHash('sha256').update(data).digest('hex');

function makeTempDir(t, prefix = 'f5-668-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const u32le = (...values) => {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
  return buf;
};

const iffChunk = (tag, body) => {
  const hdr = Buffer.alloc(8);
  hdr.write(tag, 0, 4, 'latin1');
  hdr.writeUInt32BE(body.length, 4);
  return Buffer.concat([hdr, body]);
};

const iffForm = (tag, ...parts) =>
  iffChunk('FORM', Buffer.concat([Buffer.from(tag, 'ascii'), ...parts]));

function buildToc({ archives = ['patch_00.tre'], entries = [], archiveTrailingNul = true, terminateLast = true } = {}) {
  const archiveTable = Buffer.from(
    archives.join('\0') + (archiveTrailingNul ? '\0' : ''),
    'latin1',
  );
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

test('F5-668 indexToc preserves { set } coverage contract, guards invalid targets, and bounds NUL archive tables', () => {
  const toc = buildToc({
    archives: ['patch_00.tre', '../invalid.tre', 'custom_pack_40.tre'],
    entries: [
      { name: 'appearance/coverage_ok.msh', archiveIndex: 0, offset: 4, length: 12, packed: 12 },
      { name: 'appearance/blocked_extra.msh', archiveIndex: 1, offset: 0, length: 12, packed: 12 },
      { name: 'appearance/custom.msh', archiveIndex: 2, offset: 8, length: 12, packed: 12 },
    ],
    archiveTrailingNul: false,
  });

  // native-coverage.js passes { set: member } without .has or .size.
  const captured = [];
  assert.equal(indexToc(toc, { set: (k, v) => captured.push([k, v]) }, 0, true), true);
  assert.deepEqual(captured, [
    ['appearance/coverage_ok.msh', { sku: 0, archive: 'patch_00.tre', method: 0, offset: 4, length: 12, packed: 12 }],
    ['appearance/custom.msh', { sku: 0, archive: 'custom_pack_40.tre', method: 0, offset: 8, length: 12, packed: 12 }],
  ]);

  // Invalid entries targets return cleanly without throwing TypeError.
  for (const badTarget of [null, undefined, {}, { has: () => false }]) {
    assert.equal(indexToc(toc, badTarget, 0, true), undefined);
  }

  // Non-zero byteOffset Uint8Array view still works.
  const backing = Buffer.alloc(toc.length + 11, 0x55);
  toc.copy(backing, 5);
  const view = new Uint8Array(backing.buffer, backing.byteOffset + 5, toc.length);
  const map = new Map();
  assert.equal(indexToc(view, map, 2, true), true);
  assert.deepEqual([...map.keys()], ['appearance/coverage_ok.msh', 'appearance/custom.msh']);

  // 2 MiB NUL-filled archive table must cap parsing at 65536 slots (bounded time & heap).
  const tableLen = 2 * 1024 * 1024;
  const hdr = Buffer.alloc(36);
  hdr.write(' COT1000', 0, 8, 'latin1');
  hdr.writeUInt32LE(0, 8);
  hdr.writeUInt32LE(0, 12);
  hdr.writeUInt32LE(tableLen, 32);
  const nulToc = Buffer.concat([hdr, Buffer.alloc(tableLen)]);
  const t0 = performance.now();
  assert.equal(indexToc(nulToc, new Map(), 0, true), false);
  assert.ok(performance.now() - t0 < 250, 'bounded NUL archive table scan took too long');
});

test('F5-668 meshParts resets SPS and VTXA state across sibling forms so truncated parts cannot inherit stale metadata', () => {
  const verts = Buffer.alloc(3 * 12);
  verts.writeFloatLE(1, 12);
  verts.writeFloatLE(1, 28);
  const indx = Buffer.concat([u32le(3), Buffer.from([0, 0, 1, 0, 2, 0])]);

  const goodSps = iffForm('SPS ', iffForm('0001',
    iffChunk('NAME', Buffer.from('shader/first.sht\0')),
    iffForm('VTXA', iffForm('0003',
      iffChunk('INFO', u32le(1, 3)),
      iffChunk('DATA', verts),
    )),
    iffChunk('INDX', indx),
  ));

  // Second SPS omits NAME and INFO; must not inherit from first SPS.
  const staleSps = iffForm('SPS ', iffForm('0001',
    iffForm('VTXA', iffForm('0003',
      iffChunk('DATA', verts),
    )),
    iffChunk('INDX', indx),
  ));

  // Within one SPS, a second part whose VTXA omits INFO must not inherit flags/count.
  const multiPartWithTruncatedVtxa = iffForm('SPS ',
    iffForm('0001',
      iffChunk('NAME', Buffer.from('shader/ok_a.sht\0')),
      iffForm('VTXA', iffForm('0003',
        iffChunk('INFO', u32le(1, 3)),
        iffChunk('DATA', verts),
      )),
      iffChunk('INDX', indx),
    ),
    iffForm('0002',
      iffChunk('NAME', Buffer.from('shader/bad_b.sht\0')),
      iffForm('VTXA', iffForm('0003',
        iffChunk('DATA', verts),
      )),
      iffChunk('INDX', indx),
    ),
  );

  const seen = [];
  const mesh1 = iffForm('MESH', iffForm('0005', goodSps, staleSps));
  assert.equal(meshParts(mesh1, n => { seen.push(n); return 'tex:' + n; }).length, 1);
  assert.deepEqual(seen, ['shader/first.sht']);

  const seen2 = [];
  const mesh2 = iffForm('MESH', iffForm('0005', multiPartWithTruncatedVtxa));
  assert.equal(meshParts(mesh2, n => { seen2.push(n); return 'tex:' + n; }).length, 1);
  assert.deepEqual(seen2, ['shader/ok_a.sht']);
});

test('F5-668 Assets constructor stamps TOC from verified fd and rejects corrupt data', async t => {
  const root = makeTempDir(t, 'f5-668-assets-');
  const client = join(root, 'client');
  mkdirSync(client);

  const validCstb = iffForm(
    'CSTB',
    iffChunk('CRCT', u32le(1)),
    iffChunk('STRT', u32le(0)),
    iffChunk('STNG', Buffer.from('object/a.iff\0')),
  );
  const patch = Buffer.concat([validCstb, Buffer.alloc(64, 0xff)]);
  writeFileSync(join(client, 'patch_00.tre'), patch);
  writeFileSync(join(client, 'sku0_client.toc'), buildToc({
    entries: [
      { name: 'misc/object_template_crc_string_table.iff', offset: 0, length: validCstb.length, packed: validCstb.length },
      { name: 'shader/corrupt.sht', method: 2, offset: validCstb.length, length: 128, packed: 32 },
    ],
  }));

  const assets = new Assets(undefined, client, 'historical');
  assert.equal(assets.archiveReady, true);
  assert.equal(assets.checkFiles(), undefined);
  assert.equal(assets.file('shader/corrupt.sht'), undefined);

  // Truncating sku0_client.toc after startup is detected immediately by checkFiles().
  writeFileSync(join(client, 'sku0_client.toc'), Buffer.alloc(12));
  assert.deepEqual(assets.checkFiles(), { issue: 'index', detail: 'sku0_client.toc' });

});

test('F5-668 native-app hardens parsePins, readConfinedFile ceilings, and buildCatalog bounds', async t => {
  const root = makeTempDir(t, 'f5-668-native-');
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  const extDir = join(root, 'ext');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  mkdirSync(extDir);

  // parsePins preserves JSON.parse SyntaxError and last-key-wins full-validation contract.
  assert.throws(() => parsePins(undefined), SyntaxError);
  assert.throws(() => parsePins('{bad'), SyntaxError);
  const sha = 'a'.repeat(64);
  assert.equal(
    parsePins(`[{"name":"../evil.tre","name":"safe.tre","role":"stock","priority":0,"bytes":999999999999,"bytes":36,"head":36,"sha256":"${sha}"}]`)[0].name,
    'safe.tre',
  );
  assert.throws(
    () => parsePins(`[{"name":"safe.tre","name":"../evil.tre","role":"stock","priority":0,"bytes":36,"head":36,"sha256":"${sha}"}]`),
    /invalid archive pin/,
  );

  // readConfinedFile rejects invalid relPath, symlinks, traversal, and oversized files (> MAX_HEAD).
  for (const badRel of ['', null, undefined, 'a\0b', '../ext/secret.txt', '/etc/passwd']) {
    await assert.rejects(() => readConfinedFile(appDir, badRel));
  }
  const secretFile = join(extDir, 'secret.txt');
  writeFileSync(secretFile, 'nope');
  symlinkSync(secretFile, join(appDir, 'link.txt'));
  await assert.rejects(() => readConfinedFile(appDir, 'link.txt'));

  const hugeFile = join(appDir, 'huge.bin');
  writeFileSync(hugeFile, '');
  truncateSync(hugeFile, MAX_HEAD + 1);
  await assert.rejects(() => readConfinedFile(appDir, 'huge.bin'), /size limit/);

  // Direct buildCatalog rejects out-of-range head and bytes before allocating.
  const tre = Buffer.alloc(64, 0x33);
  tre.write('EERT5000', 0, 'latin1');
  writeFileSync(join(gameDir, 'sku0_client.tre'), tre);
  for (const bad of [
    { bytes: 64, head: 0 },
    { bytes: 64, head: -1 },
    { bytes: 64, head: 65 },
    { bytes: 64, head: MAX_HEAD + 1 },
    { bytes: 64, head: Number.NaN },
    { bytes: 35, head: 1 },
    { bytes: INT_MAX + 1, head: 36 },
  ]) {
    assert.throws(
      () => buildCatalog(gameDir, 'historical', [{
        name: 'sku0_client.tre',
        role: 'stock',
        priority: 0,
        bytes: bad.bytes,
        head: bad.head,
        sha256: sha256(tre.subarray(0, 36)),
      }]),
      /unavailable or changed/,
    );
  }

});

test('F5-668 parseUniqueJson refuses every kind of repeated key', () => {
  // Duplicate keys including escaped, __proto__, constructor, and nested array object.
  for (const dup of [
    '{"a":1,"a":2}',
    '{"a":1,"\\u0061":2}',
    '{"__proto__":1,"__proto__":2}',
    '{"constructor":1,"constructor":2}',
    '{"a":[1,{"x":1,"x":2}]}',
  ]) {
    assert.throws(() => parseUniqueJson(dup), /Invalid JSON/);
  }
});

