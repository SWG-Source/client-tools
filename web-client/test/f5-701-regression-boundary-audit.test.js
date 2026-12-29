import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeCoverage } from '../lib/native-coverage.js';
import { historicalFiles } from '../lib/native-historical.js';
import { importsSharedMemory64, WIDTH_PREFIX } from '../lib/native-width.js';

const INDEX_ERR = 'Coverage unavailable: incomplete or changed archive index';
const KEY_ERR = 'Expected 1–512 distinct lower-case virtual asset keys.';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'f5-701-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileStamp(filePath) {
  const s = statSync(filePath, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

function buildToc(archive, entries) {
  const namesBuf = Buffer.concat(entries.map(e => Buffer.from(e.key + '\0')));
  const archiveBytes = Buffer.from(archive + '\0');
  const start = 36 + archiveBytes.length;
  const toc = Buffer.alloc(start + entries.length * 24 + namesBuf.length);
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

function makeMinimalCatalog(dir, { key = 'texture/alpha.dds', looseBytes = 16 } = {}) {
  const toc = buildToc('original.tre', [{ key, offset: 36, length: 24 }]);
  const tocPath = join(dir, 'sku0_client.toc');
  writeFileSync(tocPath, toc);
  const stockPath = join(dir, 'original.tre');
  const stockData = Buffer.alloc(60);
  writeFileSync(stockPath, stockData);
  const loosePath = join(dir, 'loose.bin');
  const looseData = Buffer.alloc(looseBytes);
  writeFileSync(loosePath, looseData);

  const tocId = '1'.repeat(32);
  const stockId = '2'.repeat(32);
  const looseId = '3'.repeat(32);
  const stockRec = { path: stockPath, length: stockData.length, stamp: fileStamp(stockPath) };
  const looseRec = { path: loosePath, length: looseData.length, stamp: fileStamp(loosePath) };
  const lookup = new Map([
    [tocId, { path: tocPath, length: toc.length, stamp: fileStamp(tocPath) }],
    [stockId, stockRec],
    [looseId, looseRec],
  ]);
  const files = [
    { name: 'sku0_client.toc', id: tocId, bytes: toc.length },
    { name: 'original.tre', id: stockId, bytes: stockData.length },
  ];
  const rows = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha256(toc) },
    { name: 'original.tre', role: 'stock', priority: null, bytes: stockData.length, head: 36, sha256: sha256(stockData.subarray(0, 36)) },
  ];
  return { lookup, files, rows, stockRec, looseRec, looseId };
}

function leb(v) {
  let x = BigInt(v);
  const out = [];
  do {
    let b = Number(x & 0x7fn);
    x >>= 7n;
    if (x > 0n) b |= 0x80;
    out.push(b);
  } while (x > 0n);
  return out;
}

function wasmStr(s) {
  const b = Buffer.from(s, 'utf8');
  return [...leb(b.length), ...b];
}

function wasmSec(id, body) {
  return [id, ...leb(body.length), ...body];
}

function memImport(flags, min, max, mod = 'env', name = 'memory') {
  return wasmSec(2, [1, ...wasmStr(mod), ...wasmStr(name), 2, flags, ...leb(min), ...(max === null ? [] : leb(max))]);
}

const WASM_HDR = [0, 97, 115, 109, 1, 0, 0, 0];

test('F5-701: nativeCoverage ignores empty half-open ranges [a, a) instead of reporting partial/ambiguous', t => {
  const dir = makeTempDir(t);
  const key = 'texture/alpha.dds';
  const looseKey = 'texture/beta.dds';
  const fx = makeMinimalCatalog(dir, { key, looseBytes: 20 });
  const catalog = {
    edition: 'source',
    files: fx.files,
    lookup: fx.lookup,
    manifest: JSON.stringify({ files: fx.files, playerFiles: [{ name: looseKey, id: fx.looseId, bytes: 20 }] }),
  };

  const cap = nativeCoverage([key, looseKey]);
  cap.start(catalog, fx.rows);
  // Empty half-open intervals inside both the archive member and the loose file.
  cap.read(fx.stockRec, 40, 40);
  cap.read(fx.looseRec, 5, 5);
  assert.equal(
    cap.report(),
    [
      'Native coverage source, completed ranges 2',
      'Target 1 unobserved stock#1=none',
      'Target 2 unobserved loose=none',
    ].join('\n'),
  );

  // Real contiguous reads spanning the member still resolve to bounded cleanly.
  cap.read(fx.stockRec, 36, 48);
  cap.read(fx.stockRec, 48, 60);
  cap.read(fx.looseRec, 0, 20);
  assert.equal(
    cap.report(),
    [
      'Native coverage source, completed ranges 5',
      'Target 1 stock stock#1=bounded',
      'Target 2 loose loose=bounded',
    ].join('\n'),
  );
});

test('F5-701: nativeCoverage fails closed on malformed manifests, missing loose IDs, and oversized loose bytes', t => {
  const dir = makeTempDir(t);
  const key = 'texture/alpha.dds';
  const looseKey = 'texture/ghost.dds';
  const fx = makeMinimalCatalog(dir, { key, looseBytes: 10 });

  const badManifests = [
    'null',
    '[]',
    '123',
    '"str"',
    JSON.stringify({ files: fx.files, playerFiles: '' }),
    JSON.stringify({ files: fx.files, playerFiles: 42 }),
    JSON.stringify({ files: fx.files, playerFiles: {} }),
    JSON.stringify({ files: fx.files, playerFiles: [null] }),
    JSON.stringify({ files: fx.files, playerFiles: ['not-an-object'] }),
    // Missing ID in catalog.lookup with bytes === 0 previously reported loose=bounded.
    JSON.stringify({ files: fx.files, playerFiles: [{ name: looseKey, id: 'f'.repeat(32), bytes: 0 }] }),
    // Missing ID in catalog.lookup with bytes > 0.
    JSON.stringify({ files: fx.files, playerFiles: [{ name: looseKey, id: 'f'.repeat(32), bytes: 4 }] }),
    // Declared loose byte count exceeding backing record length previously reported loose=bounded.
    JSON.stringify({ files: fx.files, playerFiles: [{ name: looseKey, id: fx.looseId, bytes: 11 }] }),
  ];

  for (const manifest of badManifests) {
    const cap = nativeCoverage([looseKey]);
    cap.start({ edition: 'source', files: fx.files, lookup: fx.lookup, manifest }, fx.rows);
    if (manifest.includes(fx.looseId)) {
      cap.read(fx.looseRec, 0, 11);
    }
    assert.equal(cap.report(), INDEX_ERR, `expected fail-closed for manifest: ${manifest}`);
  }

  // Boundary: exact backing length and zero-byte registered loose file both succeed.
  const zeroDir = makeTempDir(t, 'f5-701-zero-');
  const zeroFx = makeMinimalCatalog(zeroDir, { key, looseBytes: 0 });
  const zeroCap = nativeCoverage([looseKey]);
  zeroCap.start(
    {
      edition: 'source',
      files: zeroFx.files,
      lookup: zeroFx.lookup,
      manifest: JSON.stringify({ files: zeroFx.files, playerFiles: [{ name: looseKey, id: zeroFx.looseId, bytes: 0 }] }),
    },
    zeroFx.rows,
  );
  assert.equal(zeroCap.report(), 'Native coverage source, completed ranges 0\nTarget 1 loose loose=bounded');

  const exactCap = nativeCoverage([looseKey]);
  exactCap.start(
    {
      edition: 'source',
      files: fx.files,
      lookup: fx.lookup,
      manifest: JSON.stringify({ files: fx.files, playerFiles: [{ name: looseKey, id: fx.looseId, bytes: 10 }] }),
    },
    fx.rows,
  );
  exactCap.read(fx.looseRec, 0, 10);
  assert.equal(exactCap.report(), 'Native coverage source, completed ranges 1\nTarget 1 loose loose=bounded');
});

test('F5-701: nativeCoverage reads each targets element and length exactly once (no getter TOCTOU)', () => {
  let elementReads = 0;
  let lengthReads = 0;
  const targets = new Proxy(['texture/safe.dds'], {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lengthReads++;
        return lengthReads === 1 ? 1 : 2;
      }
      if (prop === '0') {
        elementReads++;
        return elementReads === 1 ? 'texture/safe.dds' : '../escape/secret.dds';
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const cap = nativeCoverage(targets);
  assert.equal(lengthReads, 1);
  assert.equal(elementReads, 1);
  assert.equal(cap.report(), 'Coverage unavailable: no manifest');

  // Duplicate rejection still triggers cleanly under single-pass validation.
  assert.throws(() => nativeCoverage(['texture/a.dds', 'texture/a.dds']), { message: KEY_ERR });
  // Sparse array rejected.
  const sparse = ['texture/a.dds'];
  sparse.length = 2;
  assert.throws(() => nativeCoverage(sparse), { message: KEY_ERR });
});

test('F5-701: native-historical boundary checks (CR-only, tabs, raw BOM, Uint8Array slice, retail TOC SKU)', () => {
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  const big = Buffer.from('XXXXXX[ClientGraphics]\rscreenWidth=1920\rYYYYYY');
  const slice = new Uint8Array(big.buffer, big.byteOffset + 6, 33);
  const fromSlice = historicalFiles(new Map([['custom.cfg', slice]]), pins);
  assert.equal(
    fromSlice.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n[ClientGraphics]\nscreenWidth=1920\n',
  );

  // Raw UTF-8 BOM at file start and tab-spaced SharedFile line stay clean.
  const fromBom = historicalFiles(
    new Map([['custom.cfg', Buffer.from('\xef\xbb\xbf[SharedFile]\nmaxSearchPriority\t=\t0\n[ClientGraphics]\nscreenWidth=1280\n', 'latin1')]]),
    pins,
  );
  assert.equal(
    fromBom.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n[ClientGraphics]\nscreenWidth=1280\n',
  );

  // Display keys remain case-sensitive in custom.cfg.
  const wrongCase = historicalFiles(
    new Map([['custom.cfg', Buffer.from('[ClientGraphics]\nScreenWidth=1920\n')]]),
    pins,
  );
  assert.equal(
    wrongCase.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
  );

  // Retail TOC ignores conflicting declared SKU in cfg and enforces its own number.
  const retail = historicalFiles(
    new Map([['client.cfg', Buffer.from('[SharedFile]\nsearchTOC_05_0=sku0_client.toc\n')]]),
    pins,
  );
  assert.equal(
    retail.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
  );

  // Non-retail archive rejects invalid slash-prefixed section reset with raw UTF-8 NEL.
  assert.throws(
    () => historicalFiles(
      new Map([['client.cfg', Buffer.from('[SharedFile]\n\xc2\x85//\xc2\x85[ClientGame]\nsearchTree_02_3=extra.tre\n', 'latin1')]]),
      [{ role: 'stock', name: 'extra.tre', priority: 3 }],
    ),
    /No stock SKU mapping/,
  );
});

test('F5-701: native-width boundary checks (LEB128 width, 2**48 limits, DataCount/Tag order, UTF-8, WIDTH_PREFIX)', () => {
  // Valid non-minimal 5-byte LEB32 section size and 10-byte LEB64 min=0.
  assert.equal(
    importsSharedMemory64(Buffer.from([...WASM_HDR, 0, 0x81, 0x80, 0x80, 0x80, 0x00, 0, ...memImport(7, 0, 0)])),
    true,
  );
  assert.equal(
    importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(2, [1, ...wasmStr('env'), ...wasmStr('memory'), 2, 7, ...Array(9).fill(0x80), 0x00, 1])])),
    true,
  );
  // 6-byte LEB32 and 11-byte LEB64 rejected.
  assert.equal(
    importsSharedMemory64(Buffer.from([...WASM_HDR, 0, 0x81, 0x80, 0x80, 0x80, 0x80, 0x00, 0, ...memImport(7, 1, 2)])),
    false,
  );
  assert.equal(
    importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(2, [1, ...wasmStr('env'), ...wasmStr('memory'), 2, 7, ...Array(10).fill(0x80), 0x00, 1])])),
    false,
  );
  // Exact 2**48 max accepted; 2**48 + 1 rejected.
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...memImport(7, 0, 2n ** 48n)])), true);
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...memImport(7, 0, 2n ** 48n + 1n)])), false);
  // DataCount (12) after import allowed; Tag (13) before import rejected.
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...memImport(7, 1, 2), ...wasmSec(12, [0])])), true);
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(13, [0]), ...memImport(7, 1, 2)])), false);
  // Empty custom section (0 bytes) rejected; valid empty-name custom section (1 byte: 0x00) accepted.
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...memImport(7, 1, 2), ...wasmSec(0, [])])), false);
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...memImport(7, 1, 2), ...wasmSec(0, [0])])), true);
  // UTF-8 boundaries in custom section name.
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(0, [4, 0xf4, 0x8f, 0xbf, 0xbf]), ...memImport(7, 1, 2)])), true);
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(0, [4, 0xf4, 0x90, 0x80, 0x80]), ...memImport(7, 1, 2)])), false);
  assert.equal(importsSharedMemory64(Buffer.from([...WASM_HDR, ...wasmSec(0, [3, 0xed, 0xa0, 0x80]), ...memImport(7, 1, 2)])), false);

  // Section 6 header landing exactly at WIDTH_PREFIX - 2 with payload past WIDTH_PREFIX.
  const buf = Buffer.alloc(WIDTH_PREFIX + 10);
  const head = Buffer.from([...WASM_HDR, ...memImport(7, 1, 2)]);
  head.copy(buf, 0);
  const cpLen = (WIDTH_PREFIX - 2) - head.length - 4;
  buf[head.length] = 0;
  buf[head.length + 1] = (cpLen & 0x7f) | 0x80;
  buf[head.length + 2] = ((cpLen >> 7) & 0x7f) | 0x80;
  buf[head.length + 3] = (cpLen >> 14) & 0x7f;
  buf[head.length + 4] = 0;
  buf[WIDTH_PREFIX - 2] = 6;
  buf[WIDTH_PREFIX - 1] = 10;
  assert.equal(importsSharedMemory64(buf), true);
});

