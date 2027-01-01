import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { Assets } from '../lib/assets.js';
import { buildoutNodes } from '../lib/buildout.js';
import { createNativeApp } from '../lib/native-app.js';
import { nativeCoverage } from '../lib/native-coverage.js';
import { historicalFiles } from '../lib/native-historical.js';
import { worldEnvironment } from '../lib/terrain/environment.js';
import { clearance } from '../lib/terrain/flora.js';
import { Generator, iffTree } from '../lib/terrain/generator.js';
import { Terrain } from '../lib/terrain/index.js';
import { chunkHeights, lodConfig, selectChunks } from '../lib/terrain/lod.js';
import { loadSurface } from '../lib/terrain/surface.js';

function makeTemp(t, prefix = 'w4-rt45-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function chunk(tag, data) {
  const h = Buffer.alloc(8);
  h.write(tag, 0, 'latin1');
  h.writeUInt32BE(data.length, 4);
  return Buffer.concat([h, data]);
}
function form(tag, ...kids) {
  return chunk('FORM', Buffer.concat([Buffer.from(tag, 'latin1'), ...kids]));
}
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };
const f32 = v => { const b = Buffer.alloc(4); b.writeFloatLE(v, 0); return b; };
const cstr = s => Buffer.from(s + '\0', 'latin1');
const ihdr = (active = 1) => form('IHDR', form('0001', chunk('DATA', i32(active))));
const parse = buf => iffTree(buf)[0];

function dds(tint = 1) {
  const b = Buffer.alloc(136);
  b.write('DDS ');
  for (const [offset, value] of [[4, 124], [12, 4], [16, 4], [76, 32], [128, tint]]) {
    b.writeUInt32LE(value, offset);
  }
  return b;
}

function table(columns, types, rows) {
  const cols = Buffer.concat([Buffer.alloc(4), ...columns.map(cstr)]);
  cols.writeInt32LE(columns.length, 0);
  const type = Buffer.concat(types.map(cstr));
  const cells = [Buffer.alloc(4)];
  cells[0].writeInt32LE(rows.length, 0);
  for (const row of rows) row.forEach((v, i) => {
    if (types[i][0] === 's') cells.push(cstr(v));
    else {
      const b = Buffer.alloc(4);
      if (types[i][0] === 'f') b.writeFloatLE(v);
      else b.writeInt32LE(v);
      cells.push(b);
    }
  });
  return form('DTII', form('0001', chunk('COLS', cols), chunk('TYPE', type), chunk('ROWS', Buffer.concat(cells))));
}

function buildArchiveFixture(dir, members) {
  const archiveName = 'data_00.tre';
  const parts = [];
  const entries = [];
  let offset = 0;
  for (const [name, data] of members) {
    parts.push(data);
    entries.push({ name, offset, length: data.length });
    offset += data.length;
  }
  writeFileSync(join(dir, archiveName), Buffer.concat(parts));
  const archiveTable = cstr(archiveName);
  const infoBuf = Buffer.alloc(entries.length * 24);
  entries.forEach((e, i) => {
    infoBuf[i * 24] = 0; // stored
    infoBuf.writeUInt16LE(0, i * 24 + 2);
    infoBuf.writeUInt32LE(e.offset, i * 24 + 12);
    infoBuf.writeUInt32LE(e.length, i * 24 + 16);
    infoBuf.writeUInt32LE(e.length, i * 24 + 20);
  });
  const namesBuf = Buffer.concat(entries.map(e => cstr(e.name)));
  const hdr = Buffer.alloc(36);
  hdr.write(' COT1000', 0, 'latin1');
  hdr.writeUInt32LE(0, 8);
  hdr.writeUInt32LE(entries.length, 12);
  hdr.writeUInt32LE(archiveTable.length, 32);
  const tocBuf = Buffer.concat([hdr, archiveTable, infoBuf, namesBuf]);
  writeFileSync(join(dir, 'sku0_client.toc'), tocBuf);
  return { archiveName, tocBuf };
}

// ---------------------------------------------------------------------------
// 2. assets: bounded #names/#characters caches, cloned values, TXM reset,
//    full identity stamp on checkFiles, fromArchive symlink guard
// ---------------------------------------------------------------------------
test('assets: bounds caches, clones character values, resets TXM tag, guards fromArchive, and checks full TOC identity', t => {
  const client = makeTemp(t, 'rt45-assets-');
  const outside = makeTemp(t, 'rt45-outside-');

  // Build real TOC + archive with TXM stages where TXM 1 sets NIAM without NAME,
  // TXM 2 has NAME (wrong.dds) without DATA, and TXM 3 sets NIAM + NAME (right.dds).
  const txm1 = form('TXM ', chunk('DATA', Buffer.from('NIAM')));
  const txm2 = form('TXM ', chunk('NAME', cstr('texture/wrong.dds')));
  const txm3 = form('TXM ', chunk('DATA', Buffer.from('NIAM')), chunk('NAME', cstr('texture/right.dds')));
  const shader = form('SSHT', form('0000', form('TCSS', txm1, txm2, txm3)));
  const wrongDds = dds(11);
  const rightDds = dds(22);
  const mesh = form('MESH', form('0005', form('SPS ', form('0001',
    chunk('NAME', cstr('shader/test.sht')),
    form('VTXA', form('0003',
      chunk('INFO', Buffer.from([0x01, 0x00, 0x00, 0x00, 3, 0, 0, 0])),
      chunk('DATA', Buffer.alloc(3 * 12)),
    )),
    chunk('INDX', Buffer.concat([i32(3), Buffer.from([0, 0, 1, 0, 2, 0])])),
  ))));
  const { archiveName, tocBuf } = buildArchiveFixture(client, [
    ['shader/test.sht', shader],
    ['texture/wrong.dds', wrongDds],
    ['texture/right.dds', rightDds],
    ['appearance/test.msh', mesh],
  ]);

  const tocPath = join(client, 'sku0_client.toc');
  const fixedDate = new Date(1700000000000);
  utimesSync(tocPath, fixedDate, fixedDate);

  const assets = new Assets(undefined, client, 'historical');

  // Verify TXM tag reset picked texture/right.dds (not texture/wrong.dds).
  const meshKey = assets.register('appearance/test.msh');
  const res = assets.resource(meshKey);
  const parts = JSON.parse(gunzipSync(res.bytes).toString('utf8'));
  assert.equal(parts.length, 1);
  assert.equal(assets.sourceFor(parts[0].texture), 'texture/right.dds');

  // Clone values passed to character().
  const vals = [1, 2, { nested: 3 }];
  const key = assets.character('object/creature/player/shared_human_male.iff', ['w1'], vals);
  vals[0] = 999;
  vals[2].nested = 888;
  assert.deepEqual(assets.sourceFor(key).values, [1, 2, { nested: 3 }]);

  // Bounded #characters and #names caches handle >1024 unique entries cleanly.
  for (let i = 0; i < 1100; i++) {
    const ck = assets.character(`object/creature/player/shared_npc_${i}.iff`, [], [i]);
    assert.equal(typeof ck, 'string');
    assert.equal(assets.object(`object/static/shared_item_${i}.iff`), undefined);
  }

  // checkFiles detects replaced TOC inode even when mtimeMs is preserved.
  assert.equal(assets.checkFiles(), undefined);
  const tocCopy = join(client, 'sku0_client.toc.new');
  writeFileSync(tocCopy, tocBuf);
  utimesSync(tocCopy, fixedDate, fixedDate);
  unlinkSync(tocPath);
  writeFileSync(tocPath, readFileSync(tocCopy));
  utimesSync(tocPath, fixedDate, fixedDate);
  assert.deepEqual(assets.checkFiles(), { issue: 'index', detail: 'sku0_client.toc' });

  // fromArchive rejects archive swapped to a symlink.
  const trePath = join(client, archiveName);
  const outsideTre = join(outside, archiveName);
  writeFileSync(outsideTre, readFileSync(trePath));
  unlinkSync(trePath);
  symlinkSync(outsideTre, trePath);
  assert.equal(assets.file('texture/right.dds'), undefined);
});

// ---------------------------------------------------------------------------
// 4. native-coverage: optional manifest snapshot parameter
// ---------------------------------------------------------------------------
test('native-coverage: start() accepts optional manifest snapshot without breaking 2-arg callers', () => {
  const looseRec = { path: '/dev/null', length: 10, stamp: '0:0:0:0:0' };
  const catalog = {
    edition: 'historical',
    files: [],
    lookup: new Map([['id1', looseRec]]),
    manifest: JSON.stringify({ playerFiles: [{ name: 'texture/a.dds', id: 'id1', bytes: 10 }] }),
  };
  const snap = JSON.stringify({ playerFiles: [{ name: 'texture/a.dds', id: 'id1', bytes: 10 }] });
  const cov1 = nativeCoverage(['texture/a.dds']);
  cov1.start(catalog, [], snap);
  // Mutate catalog.manifest after start; snapshot must remain intact.
  catalog.manifest = 'not valid json';
  cov1.read(looseRec, 0, 10);
  assert.match(cov1.report(), /^Native coverage historical, completed ranges 1\nTarget 1 loose loose=bounded$/);

  // 2-arg call remains backwards compatible.
  catalog.manifest = snap;
  const cov2 = nativeCoverage(['texture/a.dds']);
  cov2.start(catalog, []);
  cov2.read(looseRec, 0, 10);
  assert.match(cov2.report(), /^Native coverage historical, completed ranges 1\nTarget 1 loose loose=bounded$/);
});

// ---------------------------------------------------------------------------
// 7. native-historical: bidi stripping and // directive behavior in stockMounts
// ---------------------------------------------------------------------------
test('native-historical: stockMounts strips bidi format chars and fails closed on // section directives', () => {
  const cfg = Buffer.from(
    '//\xe2\x80\x8e[SharedFile]\n' +
    '\xe2\x80\xae\xc2\xadsearchTree_02_3 = custom_stock.tre\n' +
    '//[OtherSection]\n' +
    'searchTree_09_3 = custom_stock.tre\n',
    'latin1',
  );
  const inputs = new Map([['client.cfg', cfg]]);
  const pins = [{ name: 'custom_stock.tre', role: 'stock', priority: 3 }];
  // Per locked f5-641 contract, commented // [SharedFile] must NOT activate SharedFile.
  assert.throws(() => historicalFiles(inputs, pins), /No stock SKU mapping/);
});

// ---------------------------------------------------------------------------
// 8. terrain/index: safe-integer & finite f(cx*w) guards
// ---------------------------------------------------------------------------
test('terrain/index: height returns NaN and chunk throws on unsafe or overflowing chunk origins', () => {
  const gen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) };
  const t = new Terrain({ mapWidth: 64, chunkWidth: 2e38, tilesPerChunk: 2 }, gen);
  assert.ok(Number.isNaN(t.height(-3e38, 0)));
  assert.throws(() => t.chunk(4, 0), /Invalid chunk coordinates/);
  assert.throws(() => t.chunk(Number.MAX_SAFE_INTEGER + 1, 0), /Invalid chunk coordinates/);
});

// ---------------------------------------------------------------------------
// 9. terrain/lod: chunkHeights safe integer, top>=2, forceHighRange clamp, non-finite lod
// ---------------------------------------------------------------------------
test('terrain/lod: guards chunkHeights, top>=2, negative forceHighThreshold, and non-finite lod', () => {
  const gen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) };
  const t = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.throws(() => chunkHeights(t, Number.MAX_SAFE_INTEGER + 1, 0, 2), /Invalid chunk coordinates/);

  const single = new Terrain({ mapWidth: 8, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.throws(() => selectChunks(single, [0, 0, 0]), /quadtree size/);

  const negForce = selectChunks(t, [0, 0, 0], {
    config: { ...lodConfig(), forceHighThreshold: -100, threshold: 0 },
  });
  assert.equal(negForce.length, 1);
});

// ---------------------------------------------------------------------------
// 10. terrain/flora: clearance rejects DataView and short arrays
// ---------------------------------------------------------------------------
test('terrain/flora: clearance skips DataView and short positions', () => {
  const assets = { file: () => undefined };
  const fn = clearance(assets);
  const dv = new DataView(new ArrayBuffer(16));
  const check = fn([
    { position: dv, template: 'object/static/test.iff' },
    { position: [1, 2], template: 'object/static/test.iff' },
  ]);
  assert.equal(check(0, 0, 0), false);
});

// ---------------------------------------------------------------------------
// 11. terrain/environment & terrain/surface: recursion depth guards
// ---------------------------------------------------------------------------
test('terrain/environment & surface: reject excessively nested LAYR trees cleanly', () => {
  let layer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)]))));
  for (let i = 0; i < 130; i++) {
    layer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), layer));
  }
  const sgrp = form('SGRP', form('0006'));
  const egrp = form('EGRP', form('0002'));
  const tgen = form('TGEN', form('0000', sgrp, egrp, form('LYRS', layer)));
  const data = Buffer.concat([cstr('test'), f32(64), f32(8), i32(2), i32(0), f32(0), i32(0), i32(0), i32(0), cstr(''), f32(100)]);
  const ptat = form('PTAT', form('0015', chunk('DATA', data), tgen));
  const envIff = form('ENVM', form('0000'));
  const assets = {
    file: name => name === 'terrain/test.trn' ? ptat : name === 'terrain/environment/test.iff' ? envIff : undefined,
    environmentTable: () => undefined,
  };
  const terrain = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, { unsupported: new Set(), bitmaps: new Map() });
  assert.equal(worldEnvironment(assets, 'test', terrain), undefined);
  assert.throws(() => loadSurface(assets, 'terrain/test.trn', terrain), /layer depth/);
});

// ---------------------------------------------------------------------------
// 12. terrain/generator: AHTR exact negative multiple (-0 quirk)
// ---------------------------------------------------------------------------
test('terrain/generator: AHTR handles exact negative multiples without shifting down one terrace', () => {
  const ahcn = form('AHCN', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(0), f32(-10)]))));
  const ahtr = form('AHTR', form('0004', ihdr(1), chunk('DATA', Buffer.concat([f32(0.5), f32(5)]))));
  const tgen = parse(form('TGEN', form('0000', form('LYRS',
    form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), ahcn, ahtr)),
  ))));
  const h = new Generator(tgen).generate(0, 0, 2, 1);
  assert.equal(h[0], -10);
});

// ---------------------------------------------------------------------------
// 13. buildout: negative cell_index and non-finite world position
// ---------------------------------------------------------------------------
test('buildout: rejects negative cell_index and non-finite world positions', () => {
  const cols = ['shared_template_crc', 'cell_index', 'px', 'py', 'pz', 'qw', 'qx', 'qy', 'qz', 'radius', 'portal_layout_crc'];
  const types = ['h', 'i', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'i'];
  const negCell = table(cols, types, [[1, -1, 0, 0, 0, 1, 0, 0, 0, 1, 0]]);
  assert.throws(
    () => buildoutNodes(() => negCell, 'corellia', { areaName: 'a1', areaIndex: 0, rect: [0, 0], sharedBaseId: -30000n }, () => 'object/static/x.iff'),
    /invalid cell index/,
  );

  const overflowPos = table(cols, types, [[1, 0, 1e308, 0, 0, 1, 0, 0, 0, 1, 0]]);
  assert.throws(
    () => buildoutNodes(() => overflowPos, 'corellia', { areaName: 'a1', areaIndex: 0, rect: [1e308, 0], sharedBaseId: -30000n }, () => 'object/static/x.iff'),
    /non-finite transform/,
  );
});
