import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { coverageCLI, nativeCoverage } from '../lib/native-coverage.js';
import { importsSharedMemory64, WIDTH_PREFIX } from '../lib/native-width.js';

const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const COVERAGE_URL = new URL('../lib/native-coverage.js', import.meta.url).href;
function uleb(value) {
  let v = BigInt(value);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function encName(s) {
  const b = Buffer.from(s, 'utf8');
  return [...uleb(b.length), ...b];
}

function wasmWithImports(...entries) {
  const body = [...uleb(entries.length), ...entries.flat()];
  return Uint8Array.from([...HEADER, 2, ...uleb(body.length), ...body]);
}

const mem64 = () => [...encName('env'), ...encName('memory'), 2, 7, 1, 8];
const tblImp = (reftype, flags, min, max = null) => [
  ...encName('env'), ...encName('tbl'), 1, reftype, flags, ...uleb(min), ...(max === null ? [] : uleb(max)),
];
const globalImp = (valtype, mut = 0) => [...encName('env'), ...encName('glb'), 3, valtype, mut];

function makeTemp(t, prefix) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function stampOf(p) {
  const s = statSync(p, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

function makeToc(archive, entries) {
  const names = Buffer.concat(entries.map(e => Buffer.from(e.key + '\0')));
  const archiveBytes = Buffer.from(archive + '\0');
  const start = 36 + archiveBytes.length;
  const toc = Buffer.alloc(start + entries.length * 24 + names.length);
  toc.write(' COT1000', 0, 'latin1');
  toc.writeUInt32LE(entries.length, 12);
  toc.writeUInt32LE(archiveBytes.length, 32);
  archiveBytes.copy(toc, 36);
  let nameAt = start + entries.length * 24;
  entries.forEach((entry, i) => {
    const at = start + i * 24;
    toc.writeUInt32LE(entry.offset, at + 12);
    toc.writeUInt32LE(entry.length, at + 16);
    const n = Buffer.from(entry.key + '\0');
    n.copy(toc, nameAt);
    nameAt += n.length;
  });
  return toc;
}

test('native-width: accepts table imports (0|1|4|5) and exnref globals, rejects shared/invalid tables, preserves WIDTH_PREFIX boundary', () => {
  assert.equal(WIDTH_PREFIX, 128 * 1024);

  // Valid table imports before shared memory64 import.
  for (const rt of [0x70, 0x6f, 0x69]) {
    assert.equal(importsSharedMemory64(wasmWithImports(tblImp(rt, 0, 1), mem64())), true);
    assert.equal(importsSharedMemory64(wasmWithImports(tblImp(rt, 1, 1, 4), mem64())), true);
    assert.equal(importsSharedMemory64(wasmWithImports(tblImp(rt, 4, 1), mem64())), true);
    assert.equal(importsSharedMemory64(wasmWithImports(tblImp(rt, 5, 1, 2n ** 33n), mem64())), true);
  }

  // Reject shared bit (2), unknown flags, invalid reftype, min > max, and 32-bit overflow.
  for (const bad of [
    wasmWithImports(tblImp(0x70, 2, 1), mem64()),
    wasmWithImports(tblImp(0x70, 3, 1, 4), mem64()),
    wasmWithImports(tblImp(0x70, 6, 1), mem64()),
    wasmWithImports(tblImp(0x70, 7, 1, 4), mem64()),
    wasmWithImports(tblImp(0x70, 8, 1), mem64()),
    wasmWithImports(tblImp(0x7f, 0, 1), mem64()),
    wasmWithImports(tblImp(0x70, 1, 5, 4), mem64()),
    wasmWithImports(tblImp(0x70, 5, 9, 8), mem64()),
    wasmWithImports(tblImp(0x70, 0, 2n ** 32n), mem64()),
    wasmWithImports(tblImp(0x70, 1, 0, 2n ** 32n), mem64()),
  ]) {
    assert.equal(importsSharedMemory64(bad), false);
  }

  // exnref (0x69) global imports accepted for mut 0 and 1, rejected for mut 2.
  assert.equal(importsSharedMemory64(wasmWithImports(globalImp(0x69, 0), mem64())), true);
  assert.equal(importsSharedMemory64(wasmWithImports(globalImp(0x69, 1), mem64())), true);
  assert.equal(importsSharedMemory64(wasmWithImports(globalImp(0x69, 2), mem64())), false);

  // Import ending at exact WIDTH_PREFIX succeeds only when length === WIDTH_PREFIX.
  const impSec = wasmWithImports(mem64()).subarray(HEADER.length);
  const customLen = WIDTH_PREFIX - HEADER.length - impSec.length;
  const payloadLen = customLen - 4;
  const custom = new Uint8Array(customLen);
  custom[0] = 0;
  custom.set(uleb(payloadLen), 1);
  custom[4] = 0;
  const exact = new Uint8Array(WIDTH_PREFIX);
  exact.set(HEADER, 0);
  exact.set(custom, HEADER.length);
  exact.set(impSec, WIDTH_PREFIX - impSec.length);
  assert.equal(importsSharedMemory64(exact, WIDTH_PREFIX), true);
  assert.equal(importsSharedMemory64(exact, WIDTH_PREFIX + 1), false);
});

test('native-coverage: rejects duplicate JSON keys and single/double BOM, and deduplicates loose entries', t => {
  const dir = makeTemp(t, 'w8-cov-');

  // 1. Duplicate key in watch list rejected by coverageCLI().
  const dupList = join(dir, 'dup.json');
  writeFileSync(dupList, '[{"a":1,"a":2}]');
  assert.throws(() => coverageCLI(dupList), /--native-coverage requires/);

  // 2. Double BOM rejected by coverageCLI().
  const doubleBom = join(dir, 'double-bom.json');
  writeFileSync(doubleBom, '\uFEFF\uFEFF["texture/surface.dds"]', 'utf8');
  assert.throws(() => coverageCLI(doubleBom), /--native-coverage requires/);

  // 3. Single BOM rejected by coverageCLI() under strict ignoreBOM: true decoding.
  const singleBom = join(dir, 'single-bom.json');
  writeFileSync(singleBom, '\uFEFF["texture/surface.dds"]', 'utf8');
  assert.throws(() => coverageCLI(singleBom), /--native-coverage requires/);

  // 4. Duplicate key in catalog manifest rejected by analyze().
  const key = 'texture/item.dds';
  const toc = makeToc('stock.tre', [{ key, offset: 36, length: 40 }]);
  const tocPath = join(dir, 'sku0_client.toc');
  writeFileSync(tocPath, toc);
  const stockPath = join(dir, 'stock.tre');
  writeFileSync(stockPath, Buffer.alloc(128));
  const loosePath = join(dir, 'item.dds');
  writeFileSync(loosePath, Buffer.alloc(32));

  const tocId = '1'.padStart(32, '0');
  const stockId = '2'.padStart(32, '0');
  const looseId = '3'.padStart(32, '0');
  const lookup = new Map([
    [tocId, { path: tocPath, length: toc.length, stamp: stampOf(tocPath) }],
    [stockId, { path: stockPath, length: 128, stamp: stampOf(stockPath) }],
    [looseId, { path: loosePath, length: 32, stamp: stampOf(loosePath) }],
  ]);
  const files = [
    { name: 'sku0_client.toc', id: tocId, bytes: toc.length },
    { name: 'stock.tre', id: stockId, bytes: 128 },
  ];
  const rows = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha256(toc) },
    { name: 'stock.tre', role: 'stock', priority: null, bytes: 128, head: 36, sha256: sha256(Buffer.alloc(36)) },
  ];

  const dupManifest = `{"files":${JSON.stringify(files)},"playerFiles":[],"playerFiles":[]}`;
  const badCap = nativeCoverage([key]);
  badCap.start({ edition: 'source', files, lookup, manifest: dupManifest }, rows);
  assert.equal(badCap.report(), 'Coverage unavailable: incomplete or changed archive index');

  // 5. Duplicate identical { role: 'loose', state } entries deduplicate cleanly.
  const looseDup = [
    { name: key, id: looseId, bytes: 32 },
    { name: key, id: looseId, bytes: 32 },
  ];
  const dedupManifest = JSON.stringify({ files, playerFiles: looseDup });
  const okCap = nativeCoverage([key]);
  okCap.start({ edition: 'source', files, lookup, manifest: dedupManifest }, rows);
  okCap.read(lookup.get(looseId), 0, 32);
  assert.equal(
    okCap.report(),
    'Native coverage source, completed ranges 1\nTarget 1 loose stock#1=none loose=bounded',
  );
  // Suppress unused helper lint.
  assert.equal(typeof pathToFileURL, 'function');
});
