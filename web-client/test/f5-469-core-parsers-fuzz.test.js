import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import {
  crcNames,
  floorTriangles,
  indexToc,
  meshParts,
  portalCells,
} from '../lib/assets.js';
import { DataTable } from '../lib/datatable.js';
import { chunks } from '../lib/iff.js';
import { readSnapshot, Statics } from '../lib/snapshot.js';
import { decodeTable, Strings } from '../lib/strings.js';

const cat = (...parts) =>
  Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
const u32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32le = n => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const f32le = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const u32be = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (tag, ...parts) => { const d = cat(...parts); return cat(tag, u32be(d.length), d); };
const form = (tag, ...parts) => chunk('FORM', tag, ...parts);

function offsetView(buf, pad = 7) {
  const backing = new Uint8Array(pad + buf.length + 5);
  backing.fill(0xee);
  backing.set(buf, pad);
  return backing.subarray(pad, pad + buf.length);
}

// ---------------------------------------------------------------------------
// 1. lib/iff.js: buffer type & bounds guards
// ---------------------------------------------------------------------------
test('F5-469 iff.chunks rejects non-Uint8Array and out-of-range bounds cleanly', () => {
  for (const bad of [null, undefined, 'FORM', 123, {}]) {
    assert.throws(
      () => chunks(bad, () => {}),
      err => !(err instanceof TypeError) && !(err instanceof RangeError) && /Invalid IFF buffer/.test(err.message),
    );
  }
  const small = chunk('TEST', 'abcd');
  for (const [offset, end] of [[-4, small.length], [0, small.length + 10], [NaN, small.length], [0, Infinity]]) {
    assert.throws(
      () => chunks(small, () => {}, [], offset, end),
      err => !(err instanceof RangeError) && /Invalid IFF bounds/.test(err.message),
    );
  }
  const seen = [];
  chunks(offsetView(small, 5), (tag, data) => seen.push([tag, data.toString('latin1')]));
  assert.deepEqual(seen, [['TEST', 'abcd']]);
});

// ---------------------------------------------------------------------------
// 2. lib/snapshot.js: malformed root/OTNL shapes, non-finite floats, Statics DoS
// ---------------------------------------------------------------------------
test('F5-469 readSnapshot rejects non-Uint8Array, chunk WSNP, FORM OTNL, and non-finite nodes', () => {
  for (const bad of [null, undefined, 'WSNP', 42]) {
    assert.throws(
      () => readSnapshot(bad),
      err => !(err instanceof TypeError) && /world snapshot/i.test(err.message),
    );
  }
  assert.throws(
    () => readSnapshot(chunk('WSNP', '0001')),
    err => !(err instanceof TypeError) && /Unsupported world snapshot/.test(err.message),
  );
  assert.throws(
    () => readSnapshot(form('WSNP', form('0001', form('OTNL', chunk('DATA', i32le(0)))))),
    err => !(err instanceof TypeError) && /Truncated world snapshot/.test(err.message),
  );

  const mkNode = (id, nameIdx, quat, pos, radius) => cat(
    i32le(id), i32le(0), i32le(nameIdx), i32le(0),
    ...quat.map(f32le), ...pos.map(f32le), f32le(radius), u32le(0),
  );
  const otnl = cat(i32le(1), 'object/valid.iff\0');
  const ws = form('WSNP', form('0001',
    form('NODS',
      form('NODE', form('0000', chunk('DATA', mkNode(1, 0, [NaN, 0, 0, 1], [0, 0, 0], 1)))),
      form('NODE', form('0000', chunk('DATA', mkNode(2, 0, [1, 0, 0, 0], [Infinity, 0, 0], 1)))),
      form('NODE', form('0000', chunk('DATA', mkNode(3, 0, [1, 0, 0, 0], [0, 0, 0], NaN)))),
      form('NODE', form('0000', chunk('DATA', mkNode(4, 0, [1, 0, 0, 0], [0, 0, 0], Infinity)))),
      form('NODE', form('0000', chunk('DATA', mkNode(5, -1, [1, 0, 0, 0], [1, 2, 3], 4)))),
      form('NODE', form('0000', chunk('DATA', mkNode(6, 0, [1, 0, 0, 0], [1, 2, 3], 4)))),
    ),
    chunk('OTNL', otnl),
  ));
  const nodes = readSnapshot(offsetView(ws, 9));
  assert.deepEqual(nodes.map(n => n.id), [6]);
});

test('F5-469 Statics avoids O(range^2) DoS, infinite loops, and Infinity radius bypass', () => {
  const s = new Statics([
    { id: 1, parent: 0, position: [0, 0, 0], radius: 2 },
    { id: 2, parent: 0, position: [10, 0, 10], radius: Infinity },
    { id: 3, parent: 0, position: [20, 0, 20], radius: NaN },
    { id: 4, parent: 0, position: null, radius: 1 },
  ]);
  assert.equal(s.count, 3);
  assert.deepEqual(s.near(0, 0, 5).map(n => n.id), [1]);

  const t0 = performance.now();
  assert.equal(s.near(0, 0, 1e6).length, 3);
  assert.equal(s.near(0, 0, 1e308).length, 3);
  assert.equal(s.near(1e20, 0, 1).length, 0);
  assert.ok(performance.now() - t0 < 200, 'Statics.near must not hang or blow up on extreme finite ranges');

  const tiny = new Statics([{ id: 1, parent: 0, position: [1, 0, 1], radius: 1 }], 1e-308);
  assert.equal(tiny.count, 0);
});

// ---------------------------------------------------------------------------
// 3. lib/strings.js: prototype keys, non-string inputs, #bytes NaN poisoning
// ---------------------------------------------------------------------------
test('F5-469 Strings handles prototype keys, non-string values, and NaN file lengths', () => {
  const strings = new Strings({ file: () => undefined });
  for (const proto of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(strings.radial(proto), 'Action ' + proto);
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(strings.radial(1, 123), 'Combat Target');
  assert.equal(strings.text(123), '');
  assert.equal(strings.text({}), '');
  assert.deepEqual(strings.attributes(null), []);
  assert.deepEqual(strings.attributes([[123, 'x'], null, ['ok', 'val']]), [['Ok', 'val']]);
  assert.equal(strings.describe(null).name, 'Unknown object');
  assert.equal(strings.describe({ template: 123, customName: 456 }).name, 'Unknown object');

  // Non-Uint8Array fake file with NaN length must not poison #bytes eviction counter
  let reads = 0;
  const poison = new Strings({
    file: () => {
      reads++;
      return { length: NaN };
    },
  });
  for (let i = 0; i < 60; i++) assert.equal(poison.lookup({ table: 't' + i, key: 'k' }), '');
  assert.equal(reads, 60);

  // Valid STF via non-zero byteOffset Uint8Array
  const k = Buffer.from('greet', 'utf8');
  const v = Buffer.from('hello', 'utf16le');
  const stf = cat(
    u32le(0xabcd), Buffer.of(1), u32le(0), u32le(1),
    u32le(1), u32le(0), u32le(v.length / 2), v,
    u32le(1), u32le(k.length), k,
  );
  assert.equal(decodeTable(offsetView(stf, 3)).get('greet'), 'hello');
});

// ---------------------------------------------------------------------------
// 4. lib/datatable.js: non-Uint8Array & row bounds / prototype-key guard
// ---------------------------------------------------------------------------
test('F5-469 DataTable rejects non-Uint8Array input and out-of-range/prototype row indices', () => {
  for (const bad of [null, undefined, 'DTII', 99]) {
    assert.throws(
      () => new DataTable(bad),
      err => !(err instanceof TypeError) && /Not a datatable/.test(err.message),
    );
  }
  const dtii = form('DTII', form('0001',
    chunk('COLS', cat(i32le(1), '__proto__\0')),
    chunk('TYPE', Buffer.from('i\0')),
    chunk('ROWS', cat(i32le(1), i32le(77))),
  ));
  const table = new DataTable(offsetView(dtii, 5));
  assert.equal(table.value('__proto__', 0), 77);
  assert.equal(({}).polluted, undefined);
  for (const badRow of [-1, 1, 999, NaN, Infinity, 0.5, 'constructor', '__proto__']) {
    assert.throws(
      () => table.value('__proto__', badRow),
      err => !(err instanceof TypeError) && /row out of range/i.test(err.message),
    );
  }
});

// ---------------------------------------------------------------------------
// 5. lib/assets.js: Uint8Array TOC, bounds, FORM traps, ReDoS, .FLR case, vertex cap
// ---------------------------------------------------------------------------
test('F5-469 assets helpers harden indexToc, crcNames, floorTriangles, portalCells, and meshParts', () => {
  // indexToc accepts non-zero byteOffset Uint8Array
  const archive = 'demo.tre\0';
  const entryName = 'texture/test.dds\0';
  const toc = cat(
    ' COT1000', u32le(0), u32le(1), Buffer.alloc(16), u32le(archive.length), archive,
    Buffer.of(0, 0, 0, 0), u32le(0), u32le(0), u32le(0), u32le(12), u32le(12),
    entryName,
  );
  const entries = new Map();
  assert.equal(indexToc(offsetView(toc, 5), entries, 0), true);
  assert.equal(entries.size, 1);

  // indexToc rejects huge start offset without splitting whole buffer
  const bigBad = Buffer.alloc(256 * 1024);
  bigBad.write(' COT1000', 0, 'latin1');
  bigBad.writeUInt32LE(0, 8);
  bigBad.writeUInt32LE(0, 12);
  bigBad.writeUInt32LE(0xffffffff, 32);
  const t0 = performance.now();
  assert.equal(indexToc(bigBad, new Map(), 0), undefined);
  assert.ok(performance.now() - t0 < 200);

  // crcNames ignores out-of-bounds STRT offsets
  const cstb = form('CSTB', chunk('CRCT', u32le(1), u32le(2)), chunk('STRT', u32le(0), u32le(0xffffffff)), chunk('STNG', 'ok\0'));
  assert.deepEqual([...crcNames(offsetView(cstb, 4)).entries()], [[1, 'ok']]);

  // floorTriangles ignores FORM VERT / FORM TRIS
  const fakeFloor = form('FLOR', form('VERT', chunk('DATA', Buffer.alloc(36))), form('TRIS', chunk('DATA', Buffer.alloc(16))));
  assert.deepEqual(floorTriangles(fakeFloor), []);

  // portalCells: ignores FORM DATA, handles uppercase .FLR, avoids O(N^2) ReDoS
  const formDataPob = form('PRTO', form('CELL', form('0000', form('DATA', chunk('XXXX', Buffer.alloc(16))))));
  assert.deepEqual(portalCells(formDataPob), [{ index: 0, links: [] }]);

  const upperFlrPob = form('PRTO', form('CELL', form('0000',
    chunk('DATA', cat(Buffer.alloc(5), 'room\0appearance/foo.FLR\0appearance/bar.MSH\0')),
  )));
  const cells = portalCells(upperFlrPob);
  assert.equal(cells[0].floor, 'appearance/foo.FLR');
  assert.equal(cells[0].mesh, 'appearance/bar.MSH');

  const redosPob = form('PRTO', form('CELL', form('0000',
    chunk('DATA', cat(Buffer.alloc(5), 'room\0', 'appearance/'.repeat(20000), 'x\0')),
  )));
  const t1 = performance.now();
  assert.equal(portalCells(redosPob).length, 1);
  assert.ok(performance.now() - t1 < 200, 'portalCells regex must stay linear on repeated appearance/ prefixes');

  // meshParts rejects non-function texture callback and count > 65536 allocation bomb
  const count = 70000;
  const vtx = Buffer.alloc(count * 12);
  const indx = cat(u32le(3), Buffer.from([0, 0, 1, 0, 2, 0]));
  const bigMsh = form('MESH', form('0005', form('SPS ', form('0001',
    chunk('NAME', 'shader/a.sht\0'),
    form('VTXA', form('0003', chunk('INFO', cat(u32le(1), u32le(count))), chunk('DATA', vtx))),
    chunk('INDX', indx),
  ))));
  assert.deepEqual(meshParts(bigMsh, null), []);
  assert.deepEqual(meshParts(bigMsh, () => null), []);
});

// ---------------------------------------------------------------------------
// 6. lib/radial.js: non-array origin & plain Uint8Array view support
// ---------------------------------------------------------------------------

