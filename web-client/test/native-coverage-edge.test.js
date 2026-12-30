import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { coverageCLI, nativeCoverage } from '../lib/native-coverage.js';

const COVERAGE_URL = new URL('../lib/native-coverage.js', import.meta.url).href;
const KEY_ERR = 'Expected 1–512 distinct lower-case virtual asset keys.';
const CLI_ERR = '--native-coverage requires a local JSON watch list (up to 256 KiB).';
const INDEX_ERR = 'Coverage unavailable: incomplete or changed archive index';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'cov-edge-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileStamp(filePath) {
  const s = statSync(filePath, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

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
  // Layout: [0..36) header, [36..36+payloadSize) data area, then table, then names.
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
    if (e.deleted) {
      buf.writeUInt32LE(0, at + 4); // length = 0 tombstone
      buf.writeUInt32LE(0, at + 8);
      buf.writeUInt32LE(0, at + 12);
      buf.writeUInt32LE(0, at + 16);
    } else {
      const length = e.length ?? 40;
      const offset = e.offset ?? 36;
      const method = e.method ?? 0;
      const packed = method === 0 ? length : (e.packed ?? length);
      buf.writeUInt32LE(length, at + 4);
      buf.writeUInt32LE(offset, at + 8);
      buf.writeUInt32LE(method, at + 12);
      buf.writeUInt32LE(packed, at + 16);
    }
    buf.writeUInt32LE(namePtrs[i], at + 20);
  });
  names.copy(buf, start + tableSize);
  return { buf, index: buf.subarray(start) };
}

function makeSyntheticCatalog(folder, {
  edition = 'source',
  stockEntries = [{ key: 'texture/filler.dds', offset: 36, length: 40 }],
  sourceEntries = null,
  looseEntries = [],
  stockArchiveName = 'data_00.tre',
  stockArchiveBytes = 128,
  tocBuffer = null,
  treOverrides = {},
  omitIndexHashFor = new Set(),
  headOverride = {},
  manifestRaw = null,
  payloadFill = null,
} = {}) {
  const rows = [];
  const files = [];
  const lookup = new Map();
  let idSeq = 1;
  const nextId = () => (idSeq++).toString(16).padStart(32, '0');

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
      head: headOverride[name] ?? head,
      sha256: sha256(data.subarray(0, Math.min(head, data.length))),
    };
    if (indexBytes && !omitIndexHashFor.has(name)) {
      row.indexHash = sha256(indexBytes);
    }
    rows.push(row);
    return { id, record, row };
  }

  const toc = tocBuffer ?? buildToc(stockArchiveName, stockEntries);
  const tocRef = register('sku0_client.toc', 'stock', 0, toc, toc.length);
  const archiveData = Buffer.alloc(stockArchiveBytes);
  if (payloadFill) archiveData.write(payloadFill, 0, Math.min(payloadFill.length, archiveData.length));
  const stockRef = register(stockArchiveName, 'stock', null, archiveData, Math.min(36, archiveData.length));

  let sourceRef = null;
  if (sourceEntries) {
    const built = treOverrides['source.tre'] ?? buildTre(sourceEntries, 64);
    sourceRef = register('source.tre', 'source', 8, built.buf, 36, built.index);
  }

  const looseManifest = [];
  for (const item of looseEntries) {
    const id = nextId();
    const fullPath = join(folder, item.name);
    mkdirSync(join(folder, item.name.split('/').slice(0, -1).join('/')), { recursive: true });
    const data = Buffer.alloc(item.bytes);
    if (payloadFill && item.bytes > 0) data.write(payloadFill, 0, Math.min(payloadFill.length, data.length));
    writeFileSync(fullPath, data);
    const record = { path: fullPath, length: data.length, stamp: fileStamp(fullPath) };
    lookup.set(id, record);
    looseManifest.push({ name: item.name, id, bytes: item.bytes });
  }

  const catalog = {
    edition,
    files,
    lookup,
    manifest: manifestRaw ?? JSON.stringify({ files, playerFiles: looseManifest }),
  };

  return { catalog, rows, tocRef, stockRef, sourceRef, looseManifest };
}

async function startGatewayFixture(t, {
  edition = 'source',
  key = 'texture/surface.dds',
  looseKey = 'texture/gear.dds',
  archiveName = 'data_00.tre',
  topArchiveName = 'top.tre',
  sourceArchiveName = 'middle.tre',
  payloadCanary = '',
  dirPrefix = 'cov-gw-',
} = {}) {
  const folder = makeTempDir(t, dirPrefix);
  writeFileSync(join(folder, 'SwgClient.mjs'), '');
  const rows = [];
  function pin(name, role, priority, data, head, index) {
    writeFileSync(join(folder, name), data);
    rows.push({
      name,
      role,
      priority,
      bytes: data.length,
      head,
      sha256: sha256(data.subarray(0, head)),
      ...(index && { indexHash: sha256(index) }),
    });
  }
  const toc = buildToc(archiveName, [{ key, offset: 36, length: 40 }]);
  pin('sku0_client.toc', 'stock', 0, toc, toc.length);
  const stockBuf = Buffer.alloc(76);
  stockBuf.write('EERT5000', 0, 'latin1');
  if (payloadCanary) stockBuf.write(payloadCanary, 36, Math.min(payloadCanary.length, 40));
  pin(archiveName, 'stock', null, stockBuf, 36);

  const built = buildTre([{ key, offset: 36, length: 40 }], 40);
  if (payloadCanary) built.buf.write(payloadCanary, 36, Math.min(payloadCanary.length, 40));
  for (const [name, role, p] of [[sourceArchiveName, 'source', 8], [topArchiveName, 'source', 60]]) {
    pin(name, role, p, built.buf, 36, built.index);
  }

  const looseDir = looseKey.split('/').slice(0, -1).join('/');
  mkdirSync(join(folder, looseDir), { recursive: true });
  const looseData = Buffer.alloc(64);
  if (payloadCanary) looseData.write(payloadCanary, 0, Math.min(payloadCanary.length, 64));
  writeFileSync(join(folder, looseKey), looseData);
  writeFileSync(join(folder, 'defaultLights.iff'), looseData.subarray(0, 24));
  writeFileSync(join(folder, 'client.cfg'), `[SharedFile]
maxSearchPriority=60
searchTOC_00_0=sku0_client.toc
searchTree_00_8=${sourceArchiveName}
searchTree_00_60=${topArchiveName}
`);

  const pins = JSON.stringify(rows);
  const game = { status: () => ({ folder, ready: true }) };
  const coverage = nativeCoverage([key, looseKey, 'shader/unknown.sht']);
  const server = gateway({ host: '', port: '' }, game, {
    native: { appDir: folder, pins, coverage, followGame: edition === 'source' },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const getRaw = (path, headers = {}) => fetch(base + path, { headers });
  const getNative = (path, range, extraHeaders = {}) =>
    getRaw('/native/' + path, { 'X-SWG-Archive': 'range-v1', ...(range && { Range: 'bytes=' + range }), ...extraHeaders });
  return { folder, base, getRaw, getNative, coverage, report: coverage.report };
}

function runCoverageCliScript(cwd, script) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    encoding: 'utf8',
    timeout: 5000,
  });
}

test('nativeCoverage enforces exact count/length bounds, rejects traversal/injection, and leaks no keys', () => {
  // Exact max count: 512 distinct valid keys accepted, 513 rejected.
  const keys512 = Array.from({ length: 512 }, (_, i) => `texture/item_${i}.dds`);
  assert.equal(nativeCoverage(keys512).report(), 'Coverage unavailable: no manifest');
  assert.throws(() => nativeCoverage([...keys512, 'texture/item_512.dds']), { message: KEY_ERR });

  // Exact max key length: 250 chars accepted, 251 rejected.
  const prefix = 'texture/';
  const suffix = '.dds';
  const key250 = prefix + 'a'.repeat(250 - prefix.length - suffix.length) + suffix;
  const key251 = prefix + 'a'.repeat(251 - prefix.length - suffix.length) + suffix;
  assert.equal(key250.length, 250);
  assert.equal(key251.length, 251);
  assert.equal(nativeCoverage([key250]).report(), 'Coverage unavailable: no manifest');
  assert.throws(() => nativeCoverage([key251]), { message: KEY_ERR });

  // Allowed character set: hyphen, underscore, spaces, internal dots, nested dirs.
  assert.equal(
    nativeCoverage(['dir_1-2/sub/my file-1.v2.dds', 'a/b.c']).report(),
    'Coverage unavailable: no manifest',
  );

  const secret = 'secret_canary_991';
  const badInputs = [
    undefined,
    '',
    'texture/surface.dds',
    {},
    42,
    true,
    [123],
    [{}],
    [null],
    ['texture/surface.dds', undefined],
    [`texture/../${secret}.dds`],
    [`texture/a..${secret}.dds`],
    [`texture\\${secret}.dds`],
    [`texture/${secret}.dds\0`],
    [`texture/${secret}.dds\n`],
    [`texture/${secret}.dds `],
    [` texture/${secret}.dds`],
    [`TEXTURE/${secret}.dds`],
    [`texture/${secret}.DDS`],
    [`${secret}.dds`],
    [`texture/${secret}`],
    [`texture/${secret}.`],
    [`texture/${secret}.dds?token=${secret}`],
    [`texture/${secret}.dds#frag`],
    [`c:/texture/${secret}.dds`],
    [`texture/${secret}.dds%2e%2e`],
  ];
  for (const input of badInputs) {
    assert.throws(
      () => nativeCoverage(input),
      err => {
        assert.equal(err.message, KEY_ERR);
        assert.ok(!err.message.includes(secret));
        return true;
      },
    );
  }
});

test('range algebra handles half-open edges, unsorted/overlapping chunks, 1-byte gaps, overruns, 1-byte members, and 0-byte loose', t => {
  const folder = makeTempDir(t);
  const key = 'texture/range.dds';
  const looseZero = 'texture/zero.dds';
  const makeCase = (entries = [{ key, offset: 36, length: 40 }], looseEntries = []) => {
    const sub = mkdtempSync(join(folder, 'case-'));
    const f = makeSyntheticCatalog(sub, { sourceEntries: entries, looseEntries });
    return f;
  };

  // Half-open excluded edges stay unobserved (none).
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 0, 36);   // ends exactly at offset
    cap.read(f.sourceRef.record, 76, 100); // starts exactly at last
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 unobserved source#2=none');
  }

  // Unsorted contiguous chunks -> bounded.
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 56, 76);
    cap.read(f.sourceRef.record, 36, 56);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 source source#2=bounded');
  }

  // Overlapping inner chunks -> bounded.
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 36, 60);
    cap.read(f.sourceRef.record, 50, 76);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 source source#2=bounded');
  }

  // 1-byte inner gap -> partial (ambiguous).
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 36, 55);
    cap.read(f.sourceRef.record, 56, 76);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 ambiguous source#2=partial');
  }

  // 1-byte trailing overrun -> overlap (ambiguous).
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 36, 77);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 1\nTarget 1 ambiguous source#2=overlap');
  }

  // 1-byte leading overrun -> overlap (ambiguous).
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 35, 76);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 1\nTarget 1 ambiguous source#2=overlap');
  }

  // Overlap bridging inner boundary -> stays overlap (never bounded).
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 35, 56);
    cap.read(f.sourceRef.record, 56, 76);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 ambiguous source#2=overlap');
  }

  // Outer overlap plus exact inner range -> bounded.
  {
    const f = makeCase();
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.sourceRef.record, 35, 77);
    cap.read(f.sourceRef.record, 36, 76);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 2\nTarget 1 source source#2=bounded');
  }

  // Single-byte member (packed === 1).
  {
    const f = makeCase([{ key, offset: 40, length: 1 }]);
    const exact = nativeCoverage([key]);
    exact.start(f.catalog, f.rows);
    exact.read(f.sourceRef.record, 40, 41);
    assert.equal(exact.report(), 'Native coverage source, completed ranges 1\nTarget 1 source source#2=bounded');

    const over = nativeCoverage([key]);
    over.start(f.catalog, f.rows);
    over.read(f.sourceRef.record, 40, 42);
    assert.equal(over.report(), 'Native coverage source, completed ranges 1\nTarget 1 ambiguous source#2=overlap');
  }

  // Zero-byte loose file resolves as bounded immediately (inner === last === 0).
  {
    const f = makeCase([{ key: 'texture/filler_source.dds', offset: 36, length: 40 }], [{ name: looseZero, bytes: 0 }]);
    const cap = nativeCoverage([looseZero]);
    cap.start(f.catalog, f.rows);
    assert.equal(cap.report(), 'Native coverage source, completed ranges 0\nTarget 1 loose loose=bounded');
  }
});

test('state machine enforces manifest-first, single manifest, 65536 range cap, and selection ownership', t => {
  const folder = makeTempDir(t);
  const key = 'texture/state.dds';
  const f = makeSyntheticCatalog(folder, { sourceEntries: [{ key, offset: 36, length: 40 }] });

  // read() before start() permanently invalidates.
  const beforeStart = nativeCoverage([key]);
  assert.equal(beforeStart.report(), 'Coverage unavailable: no manifest');
  beforeStart.read(f.sourceRef.record, 36, 76);
  beforeStart.start(f.catalog, f.rows);
  assert.equal(beforeStart.report(), 'Coverage unavailable: missing manifest or range limit');

  // Multiple start() calls invalidate and ignore further read() calls.
  const multi = nativeCoverage([key]);
  multi.start(f.catalog, f.rows);
  multi.start(f.catalog, f.rows);
  multi.read(f.sourceRef.record, 36, 76);
  assert.equal(multi.report(), 'Coverage unavailable: multiple manifests');

  // Exact range cap: 65536 succeeds; 65537th invalidates.
  const capped = nativeCoverage([key]);
  capped.start(f.catalog, f.rows);
  for (let i = 0; i < 65536; i++) capped.read(f.sourceRef.record, 36, 76);
  assert.equal(capped.report(), 'Native coverage source, completed ranges 65536\nTarget 1 source source#2=bounded');
  capped.read(f.sourceRef.record, 36, 76);
  assert.equal(capped.report(), 'Coverage unavailable: missing manifest or range limit');
  // Further reads remain ignored after invalidation.
  capped.read(f.sourceRef.record, 0, 1);
  assert.equal(capped.report(), 'Coverage unavailable: missing manifest or range limit');

  // Foreign entry not present in catalog.lookup.values() fails closed.
  const foreign = nativeCoverage([key]);
  foreign.start(f.catalog, f.rows);
  foreign.read({ path: join(folder, 'foreign.tre'), length: 100, stamp: '0:0:0:0:0' }, 0, 10);
  assert.equal(foreign.report(), 'Coverage unavailable: selection changed');
});

test('only explicit stock and source roles are valid for archive rows', t => {
  const key = 'texture/role.dds';
  const f = makeSyntheticCatalog(makeTempDir(t), {
    sourceEntries: [{ key, offset: 36, length: 40 }],
  });
  const { role, ...row } = f.sourceRef.row;
  const report = candidate => {
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, [...f.rows.slice(0, -1), candidate]);
    cap.read(f.sourceRef.record, 36, 76);
    return cap.report();
  };
  assert.equal(report(f.sourceRef.row), 'Native coverage source, completed ranges 1\nTarget 1 source source#2=bounded');
  assert.equal(report(row), INDEX_ERR);
  assert.equal(report(Object.assign(Object.create({ role }), row)), INDEX_ERR);
  for (const invalid of ['loose', 'other', 'Source', '', null, 1]) {
    assert.equal(report({ ...row, role: invalid }), INDEX_ERR, String(invalid));
  }
});

test('source tombstones, loose file review, ambiguous reads, and duplicate TOC entries', t => {
  const folder = makeTempDir(t);
  const key = 'texture/layer.dds';
  const looseKey = 'texture/loose.dds';

  // A source tombstone leaves a bounded stock read unambiguous.
  {
    const sub = mkdtempSync(join(folder, 'tomb-'));
    const f = makeSyntheticCatalog(sub, {
      stockEntries: [{ key, offset: 36, length: 40 }],
      sourceEntries: [{ key, deleted: true }],
    });
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.stockRef.record, 36, 76);
    assert.equal(
      cap.report(),
      'Native coverage source, completed ranges 1\nTarget 1 stock stock#1=bounded source#2=deleted',
    );
  }

  // Only an available loose file prompts review of an archive read.
  {
    const sub = mkdtempSync(join(folder, 'review-'));
    const f = makeSyntheticCatalog(sub, {
      stockEntries: [{ key, offset: 36, length: 40 }],
      sourceEntries: [{ key, offset: 36, length: 40 }],
      looseEntries: [{ name: key, bytes: 32 }],
    });
    for (const [record, expected] of [
      [f.stockRef.record, 'stock review stock#1=bounded source#2=none loose=none'],
      [f.sourceRef.record, 'source review stock#1=none source#2=bounded loose=none'],
    ]) {
      const cap = nativeCoverage([key]);
      cap.start(f.catalog, f.rows);
      cap.read(record, 36, 76);
      assert.equal(cap.report(), 'Native coverage source, completed ranges 1\nTarget 1 ' + expected);
    }
  }

  // A bounded loose read needs no review even with both archive candidates.
  {
    const sub = mkdtempSync(join(folder, 'loose-'));
    const f = makeSyntheticCatalog(sub, {
      stockEntries: [{ key: looseKey, offset: 36, length: 40 }],
      sourceEntries: [{ key: looseKey, offset: 36, length: 40 }],
      looseEntries: [{ name: looseKey, bytes: 32 }],
    });
    const cap = nativeCoverage([looseKey]);
    cap.start(f.catalog, f.rows);
    const looseRecord = f.catalog.lookup.get(f.looseManifest[0].id);
    cap.read(looseRecord, 0, 32);
    assert.equal(
      cap.report(),
      'Native coverage source, completed ranges 1\nTarget 1 loose stock#1=none source#2=none loose=bounded',
    );

    // Reading the source archive alongside the loose file flips status to ambiguous.
    cap.read(f.sourceRef.record, 36, 76);
    assert.equal(
      cap.report(),
      'Native coverage source, completed ranges 2\nTarget 1 ambiguous stock#1=none source#2=bounded loose=bounded',
    );
  }

  // Duplicate TOC records for the same key and slot deduplicate cleanly.
  {
    const sub = mkdtempSync(join(folder, 'dedup-'));
    const f = makeSyntheticCatalog(sub, {
      stockEntries: [
        { key, offset: 36, length: 40 },
        { key, offset: 36, length: 40 },
      ],
    });
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    cap.read(f.stockRef.record, 36, 76);
    assert.equal(
      cap.report(),
      'Native coverage source, completed ranges 1\nTarget 1 stock stock#1=bounded',
    );
  }
});

test('non-206 HTTP archive responses do not increment coverage counts or alter target state', async t => {
  const { getNative, report } = await startGatewayFixture(t);
  const manifestRes = await getNative('archive/manifest');
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  const topId = manifest.files[3].id;

  // 403 missing X-SWG-Archive header.
  assert.equal((await fetch(manifestRes.url.replace('manifest', topId), { headers: { Range: 'bytes=36-75' } })).status, 403);
  // 404 unknown valid hex ID.
  assert.equal((await getNative('archive/' + 'f'.repeat(32), '36-75')).status, 404);
  // 404 invalid/traversal ID.
  assert.equal((await getNative('archive/../../etc/passwd', '0-10')).status, 404);
  // 416 bad / inverted / out-of-bounds ranges.
  assert.equal((await getNative('archive/' + topId, '75-36')).status, 416);
  assert.equal((await getNative('archive/' + topId, '0-9999')).status, 416);
  assert.equal((await getNative('archive/' + topId, 'abc-def')).status, 416);

  assert.equal(report(), [
    'Native coverage source, completed ranges 0',
    'Target 1 unobserved stock#1=none source#2=none source#3=none',
    'Target 2 unobserved loose=none',
    'Target 3 unindexed',
  ].join('\n'));

  // One valid 206 transfer increments count to 1.
  const ok = await getNative('archive/' + topId, '36-75');
  assert.equal(ok.status, 206);
  await ok.arrayBuffer();
  assert.match(report(), /^Native coverage source, completed ranges 1\nTarget 1 source /);
});

test('symlink replacement, stamp tampering, unpinned index, corrupt TOC/TRE, and malformed manifest fail closed without leaks', async t => {
  const secretTarget = 'secret_symlink_target_canary_771';

  // Symlink replacement of pinned .tre after manifest fetch (gateway integration).
  {
    const fx = await startGatewayFixture(t);
    const res = await fx.getNative('archive/manifest');
    assert.equal(res.status, 200);
    await res.json();
    const realCopy = join(fx.folder, secretTarget + '.tre');
    renameSync(join(fx.folder, 'top.tre'), realCopy);
    symlinkSync(realCopy, join(fx.folder, 'top.tre'));
    const out = fx.report();
    assert.equal(out, INDEX_ERR);
    assert.ok(!out.includes(secretTarget));
    assert.ok(!out.includes(fx.folder));
  }

  // Symlink replacement of pinned .toc after manifest fetch (gateway integration).
  {
    const fx = await startGatewayFixture(t);
    const res = await fx.getNative('archive/manifest');
    assert.equal(res.status, 200);
    await res.json();
    const realCopy = join(fx.folder, secretTarget + '.toc');
    renameSync(join(fx.folder, 'sku0_client.toc'), realCopy);
    symlinkSync(realCopy, join(fx.folder, 'sku0_client.toc'));
    const out = fx.report();
    assert.equal(out, INDEX_ERR);
    assert.ok(!out.includes(secretTarget));
    assert.ok(!out.includes(fx.folder));
  }

  const root = makeTempDir(t);
  const key = 'texture/check.dds';
  const failCases = [
    ['unpinned index', sub => makeSyntheticCatalog(sub, {
      sourceEntries: [{ key, offset: 36, length: 40 }],
      omitIndexHashFor: new Set(['source.tre']),
    })],
    ['incomplete TOC head mismatch', sub => makeSyntheticCatalog(sub, {
      stockEntries: [{ key, offset: 36, length: 40 }],
      headOverride: { 'sku0_client.toc': 12 },
    })],
    ['empty TOC count === 0', sub => makeSyntheticCatalog(sub, {
      stockEntries: [],
    })],
    ['corrupt TOC magic', sub => makeSyntheticCatalog(sub, {
      tocBuffer: Buffer.from('BADMAGIC'.padEnd(64, '\0')),
    })],
    ['corrupt TRE magic', sub => makeSyntheticCatalog(sub, {
      sourceEntries: [{ key, offset: 36, length: 40 }],
      treOverrides: { 'source.tre': { buf: Buffer.from('BADMAGIC'.padEnd(100, '\0')), index: Buffer.alloc(24) } },
    })],
    ['invalid member past EOF', sub => makeSyntheticCatalog(sub, {
      stockEntries: [{ key, offset: 100, length: 80 }],
      stockArchiveBytes: 120,
    })],
    ['malformed catalog manifest JSON', sub => makeSyntheticCatalog(sub, {
      sourceEntries: [{ key, offset: 36, length: 40 }],
      manifestRaw: '{not-valid-json',
    })],
    ['replaced directory path', sub => {
      const f = makeSyntheticCatalog(sub, { sourceEntries: [{ key, offset: 36, length: 40 }] });
      const dirPath = join(sub, secretTarget + '_dir');
      mkdirSync(dirPath);
      f.sourceRef.record.path = dirPath;
      return f;
    }],
    ['stale stamp mismatch', sub => {
      const f = makeSyntheticCatalog(sub, { sourceEntries: [{ key, offset: 36, length: 40 }] });
      f.sourceRef.record.stamp = '0:0:0:0:0';
      return f;
    }],
  ];

  for (const [label, setup] of failCases) {
    const sub = mkdtempSync(join(root, 'fail-'));
    const f = setup(sub);
    const cap = nativeCoverage([key]);
    cap.start(f.catalog, f.rows);
    const out = cap.report();
    assert.equal(out, INDEX_ERR, label);
    assert.ok(!out.includes(sub), `${label} leaked path`);
    assert.ok(!out.includes(secretTarget), `${label} leaked secret`);
  }
});

test('coverageCLI rejects malformed JSON, symlinks, non-files, >256 KiB, and BOM; accepts exact 256 KiB; reports on SIGTERM', t => {
  const dir = makeTempDir(t);
  const secret = 'secret_watch_canary_552';
  const validPath = join(dir, 'valid.json');
  writeFileSync(validPath, JSON.stringify(['texture/surface.dds']));

  // Missing file, directory, symlink to valid JSON.
  const linkPath = join(dir, 'link.json');
  symlinkSync(validPath, linkPath);
  const subdir = join(dir, 'subdir');
  mkdirSync(subdir);
  const missingPath = join(dir, secret + '_missing.json');

  for (const badPath of [missingPath, subdir, linkPath]) {
    assert.throws(
      () => coverageCLI(badPath),
      err => {
        assert.equal(err.message, CLI_ERR);
        assert.ok(!err.message.includes(dir));
        assert.ok(!err.message.includes(secret));
        return true;
      },
    );
  }

  // Named pipe (FIFO) must be rejected without blocking via lstatSync().isFile().
  const fifoPath = join(dir, 'watch.fifo');
  const mkfifo = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
  if (mkfifo.status === 0) {
    assert.throws(() => coverageCLI(fifoPath), { message: CLI_ERR });
  }

  // Malformed JSON payloads fail closed with generic error and no content/path leak.
  const malformed = [
    ['empty', ''],
    ['truncated', '["texture/a.dds"'],
    ['trailing comma', '["texture/a.dds",]'],
    ['comment', `// ${secret}\n["texture/a.dds"]`],
    ['binary', Buffer.from([0x00, 0xff, 0xfe, 0x80])],
    ['invalid token', secret],
  ];
  for (const [label, content] of malformed) {
    const p = join(dir, `bad_${label.replace(/\s+/g, '_')}.json`);
    writeFileSync(p, content);
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, CLI_ERR, label);
        assert.ok(!err.message.includes(secret), `${label} leaked content`);
        assert.ok(!err.message.includes(dir), `${label} leaked path`);
        return true;
      },
    );
  }

  // Valid JSON with invalid target schema throws key validation error without leaking key/path.
  const schemaBad = [
    '{}',
    '[]',
    JSON.stringify([`../${secret}.dds`]),
  ];
  for (let i = 0; i < schemaBad.length; i++) {
    const p = join(dir, `schema_${i}.json`);
    writeFileSync(p, schemaBad[i]);
    assert.throws(
      () => coverageCLI(p),
      err => {
        assert.equal(err.message, KEY_ERR);
        assert.ok(!err.message.includes(secret));
        assert.ok(!err.message.includes(dir));
        return true;
      },
    );
  }

  // Exact 256 KiB accepted (tested in child process to avoid installing SIGINT/SIGTERM on runner).
  const baseJson = JSON.stringify(['texture/surface.dds']);
  const exactBytes = Buffer.alloc(256 * 1024, 0x20);
  exactBytes.write(baseJson, 0, 'utf8');
  writeFileSync(join(dir, 'exact256k.json'), exactBytes);
  const exactRes = runCoverageCliScript(
    dir,
    `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)}; coverageCLI('exact256k.json'); process.emit('SIGTERM');`,
  );
  assert.equal(exactRes.status, 0, exactRes.stderr);
  assert.equal(exactRes.stderr.trim(), 'Coverage unavailable: no manifest');
  assert.equal(exactRes.stdout, '');

  // 256 KiB + 1 byte rejected.
  const overBytes = Buffer.alloc(256 * 1024 + 1, 0x20);
  overBytes.write(baseJson, 0, 'utf8');
  writeFileSync(join(dir, 'over256k.json'), overBytes);
  assert.throws(() => coverageCLI(join(dir, 'over256k.json')), { message: CLI_ERR });

  // UTF-8 BOM prefixed JSON must be rejected under strict ignoreBOM decoding.
  writeFileSync(join(dir, 'bom.json'), '\uFEFF' + baseJson, 'utf8');
  assert.throws(() => coverageCLI(join(dir, 'bom.json')), { message: CLI_ERR });
});

test('positive and failure reports never leak watch keys, archive names, paths, manifest IDs, or payloads', async t => {
  const key = 'texture/canary_key_771.dds';
  const looseKey = 'texture/canary_loose_882.dds';
  const archiveName = 'canary_archive_553.tre';
  const topArchiveName = 'canary_top_554.tre';
  const sourceArchiveName = 'canary_source_555.tre';
  const dirCanary = 'canary_dir_444';
  const payloadCanary = 'CANARY_PAYLOAD_665';

  const fx = await startGatewayFixture(t, {
    key,
    looseKey,
    archiveName,
    topArchiveName,
    sourceArchiveName,
    dirPrefix: dirCanary + '-',
    payloadCanary,
  });

  const manifestRes = await fx.getNative('archive/manifest');
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.deepEqual(manifest.files.map(f => f.name), ['sku0_client.toc', archiveName, sourceArchiveName, topArchiveName]);
  assert.deepEqual(manifest.playerFiles.map(f => [f.name, f.bytes]), [['defaultLights.iff', 24], [looseKey, 64]]);
  const ids = [...manifest.files.map(f => f.id), ...manifest.playerFiles.map(f => f.id)];

  const readId = async (id, range) => {
    const r = await fx.getNative('archive/' + id, range);
    assert.equal(r.status, 206);
    await r.arrayBuffer();
  };
  await readId(manifest.files[3].id, '36-75');
  await readId(manifest.playerFiles[0].id, '0-23');
  assert.match(fx.report(), /Target 2 unobserved loose=none/);
  await readId(manifest.playerFiles[1].id, '0-63');

  const okReport = fx.report();
  assert.equal(okReport, [
    'Native coverage source, completed ranges 3',
    'Target 1 source stock#1=none source#2=none source#3=bounded',
    'Target 2 loose loose=bounded',
    'Target 3 unindexed',
  ].join('\n'));

  const forbidden = [
    key,
    looseKey,
    'defaultLights.iff',
    'canary_key_771',
    'canary_loose_882',
    archiveName,
    topArchiveName,
    sourceArchiveName,
    dirCanary,
    fx.folder,
    payloadCanary,
    ...ids,
  ];
  for (const token of forbidden) {
    assert.ok(!okReport.includes(token), `positive report leaked ${token}`);
  }

  // After tampering, failure report remains generic and leak-free.
  unlinkSync(join(fx.folder, topArchiveName));
  symlinkSync(join(fx.folder, sourceArchiveName), join(fx.folder, topArchiveName));
  const badReport = fx.report();
  assert.equal(badReport, INDEX_ERR);
  for (const token of forbidden) {
    assert.ok(!badReport.includes(token), `failure report leaked ${token}`);
  }
});

test('nativeCoverage hardening: start() schema guard, hard-link rejection, invalidation clear, inverted range, null-proto hadOther', t => {
  // 1. start() rejects missing Map lookup / Array files without throwing in report().
  for (const bad of [{}, [], { lookup: {}, files: [] }, { lookup: new Map(), files: 'bad' }]) {
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(bad, []);
    assert.equal(cap.report(), 'Coverage unavailable: no manifest');
  }
  // Mutating lookup after valid start() still fails closed inside report() try/catch.
  {
    const dir = makeTempDir(t);
    const fx = makeSyntheticCatalog(dir, { sourceEntries: [{ key: 'texture/surface.dds', offset: 36, length: 40 }] });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    fx.catalog.lookup = null;
    assert.equal(cap.report(), INDEX_ERR);
  }

  // 2. Hard-linked .toc and .tre files (nlink !== 1n) are rejected by directory().
  for (const target of ['sku0_client.toc', 'source.tre']) {
    const dir = makeTempDir(t);
    const fx = makeSyntheticCatalog(dir, { sourceEntries: [{ key: 'texture/surface.dds', offset: 36, length: 40 }] });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    linkSync(join(dir, target), join(dir, target + '.hardlink'));
    assert.equal(cap.report(), INDEX_ERR, `hardlink ${target}`);
  }

  // 3. Inverted range (end < start) invalidates and clears retained state so subsequent start() cannot re-arm.
  {
    const dir = makeTempDir(t);
    const fx = makeSyntheticCatalog(dir, { sourceEntries: [{ key: 'texture/surface.dds', offset: 36, length: 40 }] });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    cap.read(fx.sourceRef.record, 40, 36);
    cap.start(fx.catalog, fx.rows);
    assert.equal(cap.report(), 'Coverage unavailable: invalid range');
  }
  {
    const dir = makeTempDir(t);
    const fx = makeSyntheticCatalog(dir, { sourceEntries: [{ key: 'texture/surface.dds', offset: 36, length: 40 }] });
    const cap = nativeCoverage(['texture/surface.dds']);
    cap.start(fx.catalog, fx.rows);
    cap.start(fx.catalog, fx.rows);
    cap.start(fx.catalog, fx.rows);
    assert.equal(cap.report(), 'Coverage unavailable: multiple manifests');
  }

  // 4. coverageCLI uses Object.create(null) for hadOther so prototype keys ('toString') do not suppress exit(0).
  {
    const dir = makeTempDir(t);
    writeFileSync(join(dir, 'watch.json'), JSON.stringify(['texture/surface.dds']));
    const res = runCoverageCliScript(
      dir,
      `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)}; coverageCLI('watch.json'); process.emit('SIGINT', 'toString'); process.stdout.write('STILL_ALIVE');`,
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr.trim(), 'Coverage unavailable: no manifest');
  }
});
