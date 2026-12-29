import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCatalog, parsePins } from '../lib/native-app.js';
import { bindArchives } from '../public/native/boot.mjs';

const HEAD_BYTES = 36;
const MAX_HEAD = 16 * 1024 * 1024;
const MAX_INDEX = 8 * 1024 * 1024;
const INT_MAX = 2147483647;

const sha = buf => createHash('sha256').update(buf).digest('hex');
const hexId = n => n.toString(16).padStart(32, '0');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'swg-v29-boundary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre5({ magic = 'EERT5000', indexOffset = 64, sizeA = 24, sizeB = 16, seed = 1, totalBytes } = {}) {
  const indexSize = sizeA + sizeB;
  const bytes = totalBytes ?? Math.max(HEAD_BYTES, indexOffset + indexSize + 16);
  const buf = Buffer.alloc(bytes);
  buf.write(magic, 0, 'latin1');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(sizeB, 28);
  for (let i = HEAD_BYTES; i < bytes; i++) buf[i] = (seed * 37 + i * 13) & 0xff;
  return {
    buf,
    bytes,
    headHash: sha(buf.subarray(0, HEAD_BYTES)),
    indexHash: sha(buf.subarray(indexOffset, indexOffset + indexSize)),
  };
}

function makePinRow(name, { role = 'stock', priority = 60, bytes = 128, head = HEAD_BYTES, sha256 = '0'.repeat(64), indexHash } = {}) {
  const row = { name, role, priority, bytes, head, sha256 };
  if (indexHash !== undefined) row.indexHash = indexHash;
  return row;
}

const twoRows = [0, 1].map(i => makePinRow(`data_${i}.tre`, { priority: 60 + i }));
const ownFiles = [{ name: 'defaultLights.iff', bytes: 24 }, { name: 'texture/any.dds', bytes: 128 }];

function makeMemory64Runtime(p, available, { expectedStaging = 296, onAdd } = {}) {
  const calls = [];
  const freed = [];
  const writes = [];
  const mallocSizes = [];
  const decoder = new TextDecoder();
  let generation = 0;
  return {
    calls,
    freed,
    writes,
    mallocSizes,
    get HEAPU8() {
      const current = generation;
      return {
        byteLength: Number(p) + (onAdd?.availableAt?.(calls.length) ?? available),
        set(bytes, pos) {
          assert.equal(current, generation, 'stale HEAPU8 view used after heap growth');
          writes.push([pos, decoder.decode(bytes)]);
        },
      };
    },
    _malloc(size) {
      mallocSizes.push(size);
      assert.equal(size, expectedStaging);
      return p;
    },
    _free(ptr) {
      freed.push(ptr);
    },
    _swg_archive_count: () => calls.length,
    _swg_archive_add(namePtr, idPtr, bytes) {
      calls.push([namePtr, idPtr, bytes]);
      generation++;
      if (onAdd?.result) return onAdd.result(calls.length - 1, namePtr, idPtr, bytes);
      return 1;
    },
    _swg_archive_seal: () => calls.length,
  };
}

function makeCatalogFromPins(pins, own = undefined, edition = 'source') {
  const files = pins.map((row, idx) => ({
    name: row.name,
    id: hexId(idx + 1),
    bytes: row.bytes,
    priority: row.priority,
  }));
  const catalog = { version: 1, edition, files };
  if (own !== undefined) {
    catalog.playerFiles = own.map((row, idx) => ({
      name: row.name,
      id: hexId(0x10000 + idx),
      bytes: row.bytes,
    }));
  }
  return catalog;
}

test('Memory64 bindArchives enforces exact staging bounds, heap shrinkage safety, and 132-byte buffer without separate files', () => {
  const catalogWithFiles = makeCatalogFromPins(twoRows, ownFiles, 'source');

  // Exact upper safe integer boundary succeeds: Number(p) + 296 === Number.MAX_SAFE_INTEGER.
  const exactMaxPtr = BigInt(Number.MAX_SAFE_INTEGER) - 296n;
  const okMod = makeMemory64Runtime(exactMaxPtr, 296, { expectedStaging: 296 });
  bindArchives(okMod, catalogWithFiles);
  assert.equal(okMod.calls.length, 4);
  assert.equal(okMod.calls[0][1], exactMaxPtr + 260n);
  assert.deepEqual(okMod.freed, [exactMaxPtr]);

  // One byte past MAX_SAFE_INTEGER rejects before any write or native call.
  const overMaxPtr = BigInt(Number.MAX_SAFE_INTEGER) - 295n;
  const badMod = makeMemory64Runtime(overMaxPtr, 512, { expectedStaging: 296 });
  assert.throws(() => bindArchives(badMod, catalogWithFiles), /invalid native archive staging range/);
  assert.deepEqual(badMod.calls, []);
  assert.deepEqual(badMod.writes, []);
  assert.deepEqual(badMod.freed, [overMaxPtr]);

  // Null and negative BigInt pointers reject safely.
  const zeroMod = makeMemory64Runtime(0n, 512, { expectedStaging: 296 });
  assert.throws(() => bindArchives(zeroMod, catalogWithFiles), /cannot stage native archive catalog/);
  assert.deepEqual(zeroMod.freed, []);

  const negMod = makeMemory64Runtime(-1n, 512, { expectedStaging: 296 });
  assert.throws(() => bindArchives(negMod, catalogWithFiles), /invalid native archive staging range/);
  assert.deepEqual(negMod.freed, [-1n]);

  // Truncated heap after first registration stops without sealing and frees original pointer.
  const ptr = 0x2_0000_0040n;
  const shrinkMod = makeMemory64Runtime(ptr, 296, {
    expectedStaging: 296,
    onAdd: { availableAt: count => (count === 0 ? 296 : 295) },
  });
  shrinkMod._swg_archive_seal = () => assert.fail('must not seal partial catalog');
  assert.throws(() => bindArchives(shrinkMod, catalogWithFiles), /exceeds the current heap/);
  assert.equal(shrinkMod.calls.length, 1);
  assert.deepEqual(shrinkMod.freed, [ptr]);

  // Without separate files, staging buffer shrinks to 96 + 36 = 132 bytes.
  const plainCatalog = makeCatalogFromPins(twoRows, undefined, 'source');
  const plainMod = makeMemory64Runtime(ptr, 132, { expectedStaging: 132 });
  bindArchives(plainMod, plainCatalog);
  assert.deepEqual(plainMod.calls.map(c => c[1]), [ptr + 96n, ptr + 96n]);
  assert.deepEqual(plainMod.freed, [ptr]);
});

test('rejects duplicate IDs across archives and separate game files, and duplicate root names', () => {
  const dupId = hexId(0xdeadbeef);
  const files = [
    { name: 'data_00.tre', id: dupId, bytes: 128, priority: 60 },
    { name: 'data_01.tre', id: dupId, bytes: 128, priority: 61 },
  ];
  const untouched = () => makeMemory64Runtime(0x1_0000_0080n, 296, { expectedStaging: 296 });

  const modDupFiles = untouched();
  assert.throws(() => bindArchives(modDupFiles, { version: 1, edition: 'source', files }), /invalid native archive record/);
  assert.deepEqual(modDupFiles.mallocSizes, []);

  const modFileCollision = untouched();
  assert.throws(
    () => bindArchives(modFileCollision, {
      version: 1,
      edition: 'source',
      files: [{ name: 'data_00.tre', id: dupId, bytes: 128, priority: 60 }],
      playerFiles: [{ name: 'defaultLights.iff', id: dupId, bytes: 24 }],
    }),
    /invalid loose resource identity/,
  );
  assert.deepEqual(modFileCollision.mallocSizes, []);

  for (const second of [
    { ...ownFiles[0], id: hexId(2) }, // duplicate name, distinct ID
    { ...ownFiles[1], id: dupId }, // distinct name, duplicate ID
  ]) {
    const modDupOwn = untouched();
    assert.throws(
      () => bindArchives(modDupOwn, {
        version: 1,
        edition: 'source',
        files: [{ name: 'data_00.tre', id: hexId(1), bytes: 128, priority: 60 }],
        playerFiles: [{ ...ownFiles[0], id: dupId }, second],
      }),
      /invalid loose resource identity/,
    );
    assert.deepEqual(modDupOwn.mallocSizes, []);
  }
});

test('rejects duplicate archive names and pin/catalog cardinality violations', () => {
  const dupPins = [
    makePinRow('data_00.tre', { priority: 60 }),
    makePinRow('data_00.tre', { priority: 61 }),
  ];
  assert.throws(() => parsePins(JSON.stringify(dupPins)), /invalid archive pin/);

  // Traversal, empty list, >512 rows, and bad priorities/roles.
  assert.throws(() => parsePins(JSON.stringify([makePinRow('a..b.tre')])), /invalid archive pin/);
  assert.throws(() => parsePins('[]'), /invalid archive pins/);
  const tooMany = Array.from({ length: 513 }, (_, i) => makePinRow(`data_${String(i).padStart(3, '0')}.tre`, { priority: null }));
  assert.throws(() => parsePins(JSON.stringify(tooMany)), /invalid archive pins/);
  assert.throws(() => parsePins(JSON.stringify([makePinRow('data_00.tre', { priority: 100 })])), /invalid archive pin/);
  assert.throws(() => parsePins(JSON.stringify([makePinRow('data_00.tre', { priority: -1 })])), /invalid archive pin/);
  assert.throws(() => parsePins(JSON.stringify([makePinRow('data_00.tre', { role: 'custom' })])), /invalid archive pin/);

  // bindArchives rejects duplicate names and >512 files without allocating.
  const mod = makeMemory64Runtime(0x1_0000_0080n, 132, { expectedStaging: 132 });
  assert.throws(
    () => bindArchives(mod, {
      version: 1,
      edition: 'source',
      files: [
        { name: 'data_00.tre', id: hexId(1), bytes: 128, priority: 60 },
        { name: 'data_00.tre', id: hexId(2), bytes: 128, priority: 61 },
      ],
    }),
    /invalid native archive record/,
  );
  assert.throws(
    () => bindArchives(mod, {
      version: 1,
      edition: 'source',
      files: tooMany.map((r, i) => ({ name: r.name, id: hexId(i + 1), bytes: r.bytes, priority: r.priority })),
    }),
    /invalid native archive catalog/,
  );
  assert.throws(
    () => bindArchives(mod, { version: 1, edition: 'source', files: [] }),
    /invalid native archive catalog/,
  );
  assert.throws(
    () => bindArchives(mod, {
      version: 1,
      edition: 'source',
      files: [{ name: 'data_00.tre', id: 'NOT_HEX', bytes: 128, priority: 60 }],
    }),
    /invalid native archive record/,
  );
  assert.deepEqual(mod.mallocSizes, []);

  // Rejects non-zero pre-existing archive count.
  const sealedMod = makeMemory64Runtime(0x1_0000_0080n, 132, { expectedStaging: 132 });
  sealedMod._swg_archive_count = () => 1;
  assert.throws(
    () => bindArchives(sealedMod, {
      version: 1,
      edition: 'source',
      files: [{ name: 'data_00.tre', id: hexId(1), bytes: 128, priority: 60 }],
    }),
    /invalid native archive catalog/,
  );
});

test('enforces archive bytes bounds (36..INT_MAX) in parsePins and bindArchives', () => {
  // Exact accepted boundaries.
  for (const bytes of [36, INT_MAX]) {
    const row = makePinRow('data_00.tre', { bytes, head: HEAD_BYTES });
    const parsed = parsePins(JSON.stringify([row]));
    assert.equal(parsed[0].bytes, bytes);
    const mod = makeMemory64Runtime(0x1_0000_0080n, 132, { expectedStaging: 132 });
    bindArchives(mod, makeCatalogFromPins(parsed, undefined, 'source'));
    assert.equal(mod.calls[0][2], bytes);
  }

  // Exact rejected boundaries.
  for (const bytes of [35, INT_MAX + 1]) {
    const row = makePinRow('data_00.tre', { bytes, head: HEAD_BYTES });
    assert.throws(() => parsePins(JSON.stringify([row])), /invalid archive pin/);
    const mod = makeMemory64Runtime(0x1_0000_0080n, 132, { expectedStaging: 132 });
    assert.throws(
      () => bindArchives(mod, {
        version: 1,
        edition: 'source',
        files: [{ name: 'data_00.tre', id: hexId(1), bytes, priority: 60 }],
      }),
      /invalid native archive record/,
    );
    assert.deepEqual(mod.mallocSizes, []);
  }
});

test('enforces archive head bounds (1..MAX_HEAD and head <= bytes) in parsePins', () => {
  assert.equal(parsePins(JSON.stringify([makePinRow('data_00.tre', { bytes: 36, head: 1 })]))[0].head, 1);
  assert.equal(parsePins(JSON.stringify([makePinRow('data_00.tre', { bytes: MAX_HEAD, head: MAX_HEAD })]))[0].head, MAX_HEAD);
  assert.equal(parsePins(JSON.stringify([makePinRow('data_00.tre', { bytes: INT_MAX, head: MAX_HEAD })]))[0].head, MAX_HEAD);

  for (const [bytes, head] of [
    [36, 0],
    [36, 37],
    [MAX_HEAD + 1, MAX_HEAD + 1],
    [INT_MAX, MAX_HEAD + 1],
  ]) {
    assert.throws(() => parsePins(JSON.stringify([makePinRow('data_00.tre', { bytes, head })])), /invalid archive pin/);
  }
});

test('buildCatalog rejects indexHash mismatch, header sha256 mismatch, and invalid index blocks', t => {
  const dir = tempDir(t);
  const tre = makeTre5({ indexOffset: 64, sizeA: 24, sizeB: 16, seed: 5 });
  const trePath = join(dir, 'data_00.tre');
  writeFileSync(trePath, tre.buf);

  const validPin = makePinRow('data_00.tre', {
    bytes: tre.bytes,
    head: HEAD_BYTES,
    sha256: tre.headHash,
    indexHash: tre.indexHash,
  });
  assert.equal(buildCatalog(dir, 'source', parsePins(JSON.stringify([validPin]))).files.length, 1);

  // Tamper one byte inside the index block while keeping the header hash valid.
  const tamperedIndex = Buffer.from(tre.buf);
  tamperedIndex[64] ^= 0x01;
  writeFileSync(trePath, tamperedIndex);
  assert.throws(
    () => buildCatalog(dir, 'source', [validPin]),
    /required local archive is unavailable or changed/,
  );

  // Tamper one byte inside the header while keeping the index intact.
  const tamperedHead = Buffer.from(tre.buf);
  tamperedHead[8] ^= 0x01;
  writeFileSync(trePath, tamperedHead);
  assert.throws(
    () => buildCatalog(dir, 'source', [validPin]),
    /required local archive is unavailable or changed/,
  );

  // Exact MAX_INDEX succeeds; MAX_INDEX + 1 rejects.
  const okMaxIdx = makeTre5({ indexOffset: 64, sizeA: MAX_INDEX, sizeB: 0, seed: 3 });
  const maxIdxPath = join(dir, 'data_01.tre');
  writeFileSync(maxIdxPath, okMaxIdx.buf);
  const okMaxIdxPin = makePinRow('data_01.tre', {
    bytes: okMaxIdx.bytes,
    head: HEAD_BYTES,
    sha256: okMaxIdx.headHash,
    indexHash: okMaxIdx.indexHash,
  });
  assert.equal(buildCatalog(dir, 'source', [okMaxIdxPin]).files.length, 1);

  const overMaxIdx = makeTre5({ indexOffset: 64, sizeA: MAX_INDEX, sizeB: 1, seed: 4 });
  const overIdxPath = join(dir, 'data_02.tre');
  writeFileSync(overIdxPath, overMaxIdx.buf);
  const overIdxPin = makePinRow('data_02.tre', {
    bytes: overMaxIdx.bytes,
    head: HEAD_BYTES,
    sha256: overMaxIdx.headHash,
    indexHash: overMaxIdx.indexHash,
  });
  assert.throws(
    () => buildCatalog(dir, 'source', [overIdxPin]),
    /required local archive is unavailable or changed/,
  );

  // Index extending past EOF rejects.
  const eofTre = makeTre5({ indexOffset: 64, sizeA: 48, sizeB: 32, seed: 6, totalBytes: 120 });
  const eofPath = join(dir, 'data_03.tre');
  writeFileSync(eofPath, eofTre.buf);
  const eofPin = makePinRow('data_03.tre', {
    bytes: eofTre.bytes,
    head: HEAD_BYTES,
    sha256: eofTre.headHash,
    indexHash: sha(Buffer.alloc(1)),
  });
  assert.throws(
    () => buildCatalog(dir, 'source', [eofPin]),
    /required local archive is unavailable or changed/,
  );

  // head < 32 cannot carry indexHash.
  const shortPin = makePinRow('data_00.tre', {
    bytes: tre.bytes,
    head: 31,
    sha256: sha(tre.buf.subarray(0, 31)),
    indexHash: tre.indexHash,
  });
  writeFileSync(trePath, tre.buf);
  assert.throws(
    () => buildCatalog(dir, 'source', [shortPin]),
    /required local archive is unavailable or changed/,
  );

  // Malformed indexHash rejected by parsePins.
  assert.throws(
    () => parsePins(JSON.stringify([makePinRow('data_00.tre', { indexHash: 'abc123' })])),
    /invalid archive pin/,
  );
  assert.throws(
    () => parsePins(JSON.stringify([makePinRow('data_00.tre', { indexHash: 'G'.repeat(64) })])),
    /invalid archive pin/,
  );
});

test('edition historical ignores other roles and refuses separate files strictly', t => {
  const dir = tempDir(t);
  const stockToc = Buffer.from('stock sku0 toc payload\n'.repeat(4));
  writeFileSync(join(dir, 'sku0_client.toc'), stockToc);
  const stockRow = makePinRow('sku0_client.toc', {
    role: 'stock',
    priority: 0,
    bytes: stockToc.length,
    head: stockToc.length,
    sha256: sha(stockToc),
  });

  // Leave the server archive off disk until the historical catalog has loaded.
  const sourceTre = makeTre5({ seed: 9 });
  const sourceRow = makePinRow('swgsource_3.0.tre', {
    role: 'source',
    priority: 50,
    bytes: sourceTre.bytes,
    head: HEAD_BYTES,
    sha256: sourceTre.headHash,
    indexHash: sourceTre.indexHash,
  });
  const allPins = parsePins(JSON.stringify([stockRow, sourceRow]));
  assert.equal(allPins.length, 2);

  // historical includes only stock and has no separate files.
  const histCatalog = buildCatalog(dir, 'historical', allPins);
  assert.equal(histCatalog.edition, 'historical');
  assert.deepEqual(histCatalog.files.map(f => f.name), ['sku0_client.toc']);
  const histManifest = JSON.parse(histCatalog.manifest.toString('utf8'));
  assert.equal(histManifest.playerFiles, undefined);
  assert.equal(histManifest.files.length, 1);

  // historical binds cleanly without them using the 132-byte staging buffer.
  const histMod = makeMemory64Runtime(0x1_0000_0080n, 132, { expectedStaging: 132 });
  assert.deepEqual(bindArchives(histMod, histManifest), [{ name: 'sku0_client.toc', priority: 0 }]);

  // A source launch requires the pinned server archive.
  assert.throws(() => buildCatalog(dir, 'source', allPins), { code: 'ENOENT' });
  writeFileSync(join(dir, 'swgsource_3.0.tre'), sourceTre.buf);
  const sourceCatalog = buildCatalog(dir, 'source', allPins);
  assert.deepEqual(sourceCatalog.files.map(f => f.name), ['sku0_client.toc', 'swgsource_3.0.tre']);

  // A list for the historical start never has separate files.
  for (const bad of [[], ...ownFiles.map(row => [{ ...row, id: hexId(0x4000) }])]) {
    const mod = makeMemory64Runtime(0x1_0000_0080n, 296, { expectedStaging: 296 });
    assert.throws(() => bindArchives(mod, { version: 1, edition: 'historical', files: histManifest.files, playerFiles: bad }), /invalid game file list/);
    assert.deepEqual(mod.mallocSizes, []);
  }
});
