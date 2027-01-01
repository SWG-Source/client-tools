import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { Assets, floorTriangles, indexToc } from '../lib/assets.js';
import { DataTable } from '../lib/datatable.js';
import { installationFolder, listFolders } from '../lib/game-files.js';
import { LoginError } from '../lib/login.js';
import { readSnapshot, Statics } from '../lib/snapshot.js';
import { Strings } from '../lib/strings.js';
import { iffTree, Reader as TerrainReader } from '../lib/terrain/generator.js';
import { LoginChannel, OP } from '../lib/udp.js';

const cat = (...parts) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p, 'latin1') : p));
const u32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32le = n => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const u32be = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (tag, ...parts) => {
  const data = cat(...parts);
  return cat(tag, u32be(data.length), data);
};
const form = (tag, ...parts) => chunk('FORM', tag, ...parts);

function withTempDir(t, prefix = 'f5-356-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// 1. lib/terrain/generator.js: iffTree nesting + short FORM + Reader.str()
// ---------------------------------------------------------------------------
test('iffTree rejects excessive nesting depth without crashing the call stack', () => {
  let buf = chunk('DATA', Buffer.alloc(0));
  for (let i = 0; i < 4000; i++) buf = form('NEST', buf);
  assert.throws(
    () => iffTree(buf),
    err => !(err instanceof RangeError) && /nesting/i.test(err.message),
    'deeply nested IFF must fail with nesting error, not RangeError stack overflow'
  );
});

test('iffTree rejects FORM chunks shorter than 4 bytes (missing form type)', () => {
  const malformed = cat('FORM', u32be(2), Buffer.from('AB'));
  assert.throws(
    () => iffTree(malformed),
    err => !(err instanceof RangeError) && /type/i.test(err.message)
  );
});

test('TerrainReader.str throws on unterminated string instead of resetting cursor to 0', () => {
  const r = new TerrainReader(Buffer.from('xx\0no-null-terminator'));
  r.str(); // advance past first terminated string so r.o === 3
  assert.equal(r.o, 3);
  assert.throws(
    () => r.str(),
    err => /unterminated/i.test(err.message)
  );
  assert.equal(r.o, 3, 'cursor must never wrap back to 0 on unterminated string');
});

// ---------------------------------------------------------------------------
// 2. lib/datatable.js: crafted counts, missing chunks, truncated reads
// ---------------------------------------------------------------------------
test('DataTable rejects negative and huge row/column counts without OOM or RangeError', () => {
  const makeDtii = (colsData, typeData, rowsData, version = '0001') =>
    form('DTII', form(version, chunk('COLS', colsData), chunk('TYPE', typeData), chunk('ROWS', rowsData)));

  // Negative row count -> used to throw RangeError: Invalid array length
  const negRows = makeDtii(cat(i32le(1), 'col\0'), Buffer.from('i\0'), i32le(-5));
  assert.throws(
    () => new DataTable(negRows),
    err => !(err instanceof RangeError) && /datatable/i.test(err.message)
  );

  // Huge row count (OOM attempt in ~60 bytes)
  const hugeRows = makeDtii(cat(i32le(1), 'col\0'), Buffer.from('i\0'), i32le(0x7fffffff));
  assert.throws(
    () => new DataTable(hugeRows),
    err => !(err instanceof RangeError) && /datatable/i.test(err.message)
  );

  // Negative column count
  const negCols = makeDtii(i32le(-1), Buffer.alloc(0), i32le(0));
  assert.throws(
    () => new DataTable(negCols),
    err => !(err instanceof RangeError) && /datatable/i.test(err.message)
  );

  // Huge column count
  const hugeCols = makeDtii(i32le(0x7fffffff), Buffer.alloc(0), i32le(0));
  assert.throws(
    () => new DataTable(hugeCols),
    err => !(err instanceof RangeError) && /datatable/i.test(err.message)
  );

  // Short COLS / ROWS chunks (< 4 bytes)
  const shortCols = makeDtii(Buffer.alloc(2), Buffer.alloc(0), i32le(0));
  assert.throws(() => new DataTable(shortCols), err => !(err instanceof RangeError));

  const shortRows = makeDtii(cat(i32le(0)), Buffer.alloc(0), Buffer.alloc(2));
  assert.throws(() => new DataTable(shortRows), err => !(err instanceof RangeError));

  // Missing COLS/TYPE/ROWS chunks
  const missingChunks = form('DTII', form('0001'));
  assert.throws(() => new DataTable(missingChunks), err => !(err instanceof TypeError));

  // Legacy 0000 with truncated TYPE chunk
  const truncType = makeDtii(cat(i32le(1), 'a\0'), Buffer.alloc(2), i32le(0), '0000');
  assert.throws(() => new DataTable(truncType), err => !(err instanceof RangeError));

  // Truncated cell value in ROWS
  const truncCell = makeDtii(cat(i32le(1), 'a\0'), Buffer.from('i\0'), cat(i32le(1), Buffer.alloc(2)));
  assert.throws(() => new DataTable(truncCell), err => !(err instanceof RangeError));

  // Valid minimal table still parses cleanly
  const valid = makeDtii(cat(i32le(2), 'id\0name\0'), Buffer.from('i\0s\0'), cat(i32le(1), i32le(42), 'ok\0'));
  const table = new DataTable(valid);
  assert.equal(table.value('id', 0), 42);
  assert.equal(table.value('name', 0), 'ok');
});

// ---------------------------------------------------------------------------
// 3. lib/snapshot.js: OTNL unterminated string loop, count cap, Statics guards
// ---------------------------------------------------------------------------
test('readSnapshot rejects unterminated OTNL string and excessive counts', () => {
  // Without fix, Reader.str() resets r.o=0 every iteration, looping 10000 times
  const unterminated = form('WSNP', form('0001',
    chunk('OTNL', cat(i32le(10000), 'abc')),
    form('NODS')
  ));
  assert.throws(
    () => readSnapshot(unterminated),
    err => /unterminated/i.test(err.message)
  );

  // Excessive OTNL entry count
  const hugeCount = form('WSNP', form('0001',
    chunk('OTNL', cat(i32le(0x7fffffff), 'a\0')),
    form('NODS')
  ));
  assert.throws(
    () => readSnapshot(hugeCount),
    err => /snapshot/i.test(err.message)
  );

  // Short OTNL chunk (< 4 bytes)
  const shortOtnl = form('WSNP', form('0001',
    chunk('OTNL', Buffer.alloc(2)),
    form('NODS')
  ));
  assert.throws(
    () => readSnapshot(shortOtnl),
    err => !(err instanceof RangeError)
  );

  // Statics rejects non-positive / non-finite cell sizes
  for (const badSize of [0, -1, NaN, Infinity]) {
    assert.throws(() => new Statics([], badSize), RangeError);
  }

  // Statics.near returns [] on non-finite or negative range instead of hanging
  const statics = new Statics([{ parent: 0, position: [0, 0, 0], radius: 1 }]);
  assert.deepEqual(statics.near(0, 0, Infinity), []);
  assert.deepEqual(statics.near(0, 0, NaN), []);
  assert.deepEqual(statics.near(NaN, 0, 10), []);
  assert.deepEqual(statics.near(0, 0, -5), []);
  assert.equal(statics.near(0, 0, 10).length, 1);
});

// ---------------------------------------------------------------------------
// 4. lib/udp.js: LoginChannel protocol errors instead of raw RangeError
// ---------------------------------------------------------------------------
test('LoginChannel throws LoginError("protocol") on truncated ack, group, and fragment packets', () => {
  const makeChannel = () => new LoginChannel(() => {}, () => {});

  // Truncated OP.ack (length 2 and 3)
  for (const pkt of [Buffer.of(0, OP.ack), Buffer.of(0, OP.ack, 0), Buffer.of(0, OP.ackAll), Buffer.of(0, OP.ackAll, 1)]) {
    assert.throws(
      () => makeChannel().process(pkt),
      err => err instanceof LoginError && err.code === 'protocol'
    );
  }

  // Truncated OP.group extended length headers
  for (const pkt of [
    Buffer.of(0, OP.group, 255),
    Buffer.of(0, OP.group, 255, 0),
    Buffer.of(0, OP.group, 255, 255, 255),
    Buffer.of(0, OP.group, 255, 255, 255, 0, 0),
  ]) {
    assert.throws(
      () => makeChannel().process(pkt),
      err => err instanceof LoginError && err.code === 'protocol'
    );
  }

  // Short first OP.fragment (lengths 5, 6, 7 -> payload 1, 2, 3 bytes < 4-byte total length)
  for (const len of [5, 6, 7]) {
    const pkt = Buffer.alloc(len);
    pkt[1] = OP.fragment;
    assert.throws(
      () => makeChannel().process(pkt),
      err => err instanceof LoginError && err.code === 'protocol'
    );
  }
});

// ---------------------------------------------------------------------------
// 5. lib/assets.js: floorTriangles short INDX, indexToc unknown method, symlinked loose read
// ---------------------------------------------------------------------------
test('floorTriangles returns [] on short INDX chunk without throwing RangeError', () => {
  for (const len of [0, 1, 2, 3]) {
    const flr = form('FLOR',
      chunk('VERT', Buffer.alloc(36)),
      chunk('TRIS', Buffer.alloc(len))
    );
    assert.deepEqual(floorTriangles(flr), []);
  }
});

test('indexToc ignores entries with unknown compression methods', () => {
  const archive = 'demo.tre\0';
  const name = 'texture/test.dds\0';
  const buildToc = method => cat(
    ' COT1000', u32le(0), u32le(1), Buffer.alloc(16), u32le(archive.length), archive,
    Buffer.of(method, 0, 0, 0), u32le(0), u32le(0), u32le(36), u32le(10), u32le(10),
    name
  );
  const badEntries = new Map();
  indexToc(buildToc(99), badEntries, 0);
  assert.equal(badEntries.size, 0, 'unknown compression method must be rejected');

  const okEntries = new Map();
  indexToc(buildToc(0), okEntries, 0);
  assert.equal(okEntries.size, 1);

  const zEntries = new Map();
  indexToc(buildToc(2), zEntries, 0);
  assert.equal(zEntries.size, 1);
});

test('Assets in EXTRA mode refuses to follow symlinked loose files outside client/data roots', t => {
  const root = withTempDir(t, 'f5-356-assets-');
  const client = join(root, 'client');
  const data = join(root, 'data');
  const secret = join(root, 'secret.stf');
  mkdirSync(join(client, 'string', 'en'), { recursive: true });
  mkdirSync(join(data, 'string', 'en'), { recursive: true });
  writeFileSync(secret, 'SENSITIVE_MARKER');
  symlinkSync(secret, join(client, 'string', 'en', 'leak.stf'));
  symlinkSync(secret, join(data, 'string', 'en', 'leak2.stf'));

  const assets = new Assets(data, client, 'extra');
  assert.equal(assets.file('string/en/leak.stf'), undefined, 'symlinked client loose file must be rejected');
  assert.equal(assets.file('string/en/leak2.stf'), undefined, 'symlinked clientdata loose file must be rejected');
});

test('Assets refuses to open symlinked TRE archive referenced by SKU TOC', t => {
  const root = withTempDir(t, 'f5-356-tre-link-');
  const client = join(root, 'client');
  mkdirSync(client);
  const outside = join(root, 'outside.tre');
  const payload = Buffer.from('hello world');
  const packed = deflateSync(payload);
  writeFileSync(outside, packed);
  symlinkSync(outside, join(client, 'demo.tre'));

  const archive = 'demo.tre\0';
  const name = 'misc/object_template_crc_string_table.iff\0';
  const toc = cat(
    ' COT1000', u32le(0), u32le(1), Buffer.alloc(16), u32le(archive.length), archive,
    Buffer.of(2, 0, 0, 0), u32le(0), u32le(0), u32le(0), u32le(payload.length), u32le(packed.length),
    name
  );
  writeFileSync(join(client, 'sku0_client.toc'), toc);

  const assets = new Assets(undefined, client, 'historical');
  assert.equal(assets.file('misc/object_template_crc_string_table.iff'), undefined);
});

// ---------------------------------------------------------------------------
// 7. lib/strings.js: non-string ref properties must not throw TypeError
// ---------------------------------------------------------------------------
test('Strings.lookup returns empty string for non-string table or key fields', () => {
  const strings = new Strings({ file: () => undefined });
  for (const ref of [
    null,
    undefined,
    { table: 123, key: 'foo' },
    { table: 'foo', key: 456 },
    { table: {}, key: [] },
    { table: '../escape', key: 'x' },
  ]) {
    assert.equal(strings.lookup(ref), '');
  }
});

// ---------------------------------------------------------------------------
// 9. lib/game-files.js: installationFolder traversal & prototype keys
// ---------------------------------------------------------------------------
test('installationFolder rejects traversal, device, and control-char inputs', () => {
  for (const bad of [
    'C:\\..\\Windows',
    'C:\\Games\\..\\..\\Users',
    'C:\\Games\\.',
    'C:\\Games\\COM1',
    'C:\\Games\\LPT9.txt',
    'C:\\Games\\foo\x00bar',
    'C:\\Games\\foo:bar',
    '\\\\?\\C:\\Games',
    '/etc/passwd',
  ]) {
    assert.equal(installationFolder(bad), undefined, String(bad));
  }
});

test('listFolders lists linked folders and leaves out dotfiles', async t => {
  const root = withTempDir(t, 'f5-356-list-');
  const target = join(root, 'outside');
  const base = join(root, 'base');
  mkdirSync(target);
  mkdirSync(join(base, 'Real'), { recursive: true });
  mkdirSync(join(base, '.hidden'), { recursive: true });
  symlinkSync(target, join(base, 'LinkedDir'));
  const res = await listFolders(base);
  assert.deepEqual(res.folders, ['LinkedDir', 'Real']);
});

