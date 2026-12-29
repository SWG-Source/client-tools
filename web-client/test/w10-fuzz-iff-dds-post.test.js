import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { Assets, floorTriangles, indexToc, meshParts, portalCells } from '../lib/assets.js';
import { chunks } from '../lib/iff.js';
import {
  decodeDDS,
  decodeDDSCube,
  decodeDDSMipmaps,
} from '../public/dds.js';

// Deterministic Mulberry32 PRNG (no Math.random anywhere).
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

function randBytes(rng, length) {
  const out = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(rng() * 256);
  return out;
}

const cat = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
const u32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u32be = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (tag, ...parts) => {
  const data = cat(...parts);
  return cat(tag, u32be(data.length), data);
};
const form = (name, ...parts) => chunk('FORM', name, ...parts);

function makeNestedForms(depth, leaf = Buffer.alloc(0)) {
  let cur = leaf;
  for (let i = depth - 1; i >= 0; i--) {
    const tag = 'F' + String(i).padStart(3, '0').slice(-3);
    cur = form(tag, cur);
  }
  return cur;
}

function makeFlood(count, tag = 'TEST') {
  const out = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i++) out.write(tag, i * 8, 'latin1');
  return out;
}

function makeDetachedSet(size = 256) {
  const ab = new ArrayBuffer(size);
  const buf = Buffer.from(ab);
  const u8 = new Uint8Array(ab);
  const sub = new Uint8Array(ab, 8, Math.max(0, size - 16));
  const dv = new DataView(ab);
  const dvSub = new DataView(ab, 8, Math.max(0, size - 16));
  const u16 = new Uint16Array(ab);
  const i32 = new Int32Array(ab);
  const f32 = new Float32Array(ab);
  structuredClone(ab, { transfer: [ab] });
  assert.equal(ab.detached, true);
  return { ab, buf, u8, sub, dv, dvSub, u16, i32, f32 };
}

function makeDdsBuffer(width, height, payloadSize, type = 'DXT1', mips = 1, cube = false) {
  const b = Buffer.alloc(128 + payloadSize);
  b.write('DDS ', 0, 'latin1');
  b.writeUInt32LE(124, 4);
  b.writeUInt32LE(height >>> 0, 12);
  b.writeUInt32LE(width >>> 0, 16);
  b.writeUInt32LE(mips >>> 0, 28);
  b.writeUInt32LE(32, 76);
  if (type.startsWith('DXT')) {
    b.writeUInt32LE(4, 80);
    b.write(type, 84, 'latin1');
  } else {
    const alpha = type.endsWith('A');
    const bgr = type.startsWith('B');
    const bpp = type.length;
    b.writeUInt32LE(8, 8);
    b.writeUInt32LE(bpp * width, 20);
    b.writeUInt32LE(alpha ? 0x41 : 0x40, 80);
    b.writeUInt32LE(bpp * 8, 88);
    b.writeUInt32LE(bgr ? 0xff0000 : 0xff, 92);
    b.writeUInt32LE(0xff00, 96);
    b.writeUInt32LE(bgr ? 0xff : 0xff0000, 100);
    if (alpha) b.writeUInt32LE(0xff000000, 104);
  }
  if (cube) b.writeUInt32LE(0xfe00, 112);
  return b;
}

function makeRandomIff(rng, maxDepth = 6, maxSiblings = 5) {
  function build(depth) {
    if (depth >= maxDepth || rng() < 0.45) {
      const tag = String.fromCharCode(
        randInt(rng, 0x20, 0x7e),
        randInt(rng, 0x20, 0x7e),
        randInt(rng, 0x20, 0x7e),
        randInt(rng, 0x20, 0x7e),
      );
      const dataLen = randInt(rng, 0, 64);
      const payload = randBytes(rng, dataLen);
      const buf = chunk(tag === 'FORM' ? 'LEAF' : tag, payload);
      if (rng() < 0.25) {
        buf.writeUInt32BE(pick(rng, [dataLen + 1, dataLen + 100, 0xffffffff, 0]), 4);
      }
      return buf;
    }
    const count = randInt(rng, 0, maxSiblings);
    const children = [];
    for (let i = 0; i < count; i++) children.push(build(depth + 1));
    const formTag = pick(rng, ['PRTO', 'CELL', '0005', 'PRTL', 'MESH', 'SPS ', 'VTXA', 'SSHT', 'TXM ', 'ILF ', 'NODE']);
    const f = form(formTag, ...children);
    if (rng() < 0.2) {
      f.writeUInt32BE(pick(rng, [0, 1, 2, 3, f.length, 0xffffffff]), 4);
    }
    return f;
  }
  return build(0);
}

function makeInstall(dir, files) {
  const records = [], payloads = [], names = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(u32le(2), u32le(0), u32le(0), u32le(offset), u32le(bytes.length), u32le(payload.length)));
    payloads.push(payload);
    names.push(name + '\0');
    offset += payload.length;
  }
  const archive = 'demo.tre\0';
  writeFileSync(join(dir, 'sku0_client.toc'), cat(
    ' COT1000',
    u32le(0),
    u32le(names.length),
    Buffer.alloc(16),
    u32le(archive.length),
    archive,
    ...records,
    ...names,
  ));
  writeFileSync(join(dir, 'demo.tre'), cat(...payloads));
}

const IFF_ALLOWED_ERRORS = new Set([
  'Invalid IFF buffer',
  'Invalid IFF bounds',
  'Invalid IFF nesting',
  'IFF chunk limit exceeded',
  'Truncated IFF',
  'Missing IFF type',
]);

describe('W10 fuzz: lib/iff.js', () => {
  it('enforces exact nesting depth boundary 24/25/26 and visit===false short-circuit', () => {
    const leaf = chunk('DATA', 'ok');

    // 24 nested FORMs around a leaf: leaf parent length is 24 (allowed).
    const depth24 = makeNestedForms(24, leaf);
    let maxParentLen = -1;
    let leafSeen = false;
    chunks(depth24, (tag, _data, parent, isForm) => {
      if (parent.length > maxParentLen) maxParentLen = parent.length;
      if (!isForm && tag === 'DATA') {
        assert.equal(parent.length, 24);
        leafSeen = true;
      }
    });
    assert.equal(maxParentLen, 24);
    assert.equal(leafSeen, true);

    // 25 nested FORMs (even without a leaf): throws Invalid IFF nesting on entering FORM 25.
    const depth25 = makeNestedForms(25);
    assert.throws(() => chunks(depth25, () => {}), { name: 'Error', message: 'Invalid IFF nesting' });

    // Returning false at parent.length === 24 avoids recursing into depth 25.
    let stoppedAt24 = false;
    chunks(depth25, (_tag, _data, parent, isForm) => {
      if (isForm && parent.length === 24) {
        stoppedAt24 = true;
        return false;
      }
    });
    assert.equal(stoppedAt24, true);

    // 26 nested FORMs: throws Invalid IFF nesting.
    const depth26 = makeNestedForms(26, leaf);
    assert.throws(() => chunks(depth26, () => {}), { name: 'Error', message: 'Invalid IFF nesting' });

    // Direct parent argument boundaries 24 vs 25 vs 26.
    let directVisited = 0;
    chunks(leaf, () => { directVisited++; }, Array(24).fill('X'));
    assert.equal(directVisited, 1);
    assert.throws(() => chunks(leaf, () => {}, Array(25).fill('X')), { name: 'Error', message: 'Invalid IFF nesting' });
    assert.throws(() => chunks(leaf, () => {}, Array(26).fill('X')), { name: 'Error', message: 'Invalid IFF nesting' });
  });

  it('enforces exact chunk count boundary 199_999 / 200_000 / 200_001 (flat and nested)', () => {
    for (const count of [199_999, 200_000]) {
      const buf = makeFlood(count);
      let seen = 0;
      chunks(buf, () => { seen++; });
      assert.equal(seen, count);
    }
    const over = makeFlood(200_001);
    let overSeen = 0;
    assert.throws(() => chunks(over, () => { overSeen++; }), { name: 'Error', message: 'IFF chunk limit exceeded' });
    assert.equal(overSeen, 200_000);

    // Nested FORM shares budget with sibling/child chunks: 1 FORM + 199_999 leaves = 200_000 (allowed).
    const exactNested = form('ROOT', makeFlood(199_999));
    let nestedSeen = 0;
    chunks(exactNested, () => { nestedSeen++; });
    assert.equal(nestedSeen, 200_000);

    // 1 FORM + 200_000 leaves = 200_001 (rejected).
    const overNested = form('ROOT', makeFlood(200_000));
    assert.throws(() => chunks(overNested, () => {}), { name: 'Error', message: 'IFF chunk limit exceeded' });
  });

  it('rejects inverted bounds, invalid integers, non-array parents, and detached views', () => {
    const sample = cat(chunk('AAAA', '1234'), chunk('BBBB', '5678'));
    const badBounds = [
      [1, 0],
      [sample.length, sample.length - 1],
      [10, 5],
      [-1, 4],
      [-5, -1],
      [0, sample.length + 1],
      [0, 0xffffffff],
      [NaN, 4],
      [0, NaN],
      [Infinity, 4],
      [0, Infinity],
      [-Infinity, 4],
      [0.5, 4],
      [0, 4.5],
      [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 2],
      ['0', 4],
      [0, '4'],
      [null, 4],
    ];
    for (const [offset, end] of badBounds) {
      assert.throws(() => chunks(sample, () => {}, [], offset, end), { name: 'Error', message: 'Invalid IFF bounds' });
    }

    // Valid equal bounds offset === end visits 0 chunks.
    let zeroVisited = 0;
    chunks(sample, () => { zeroVisited++; }, [], 8, 8);
    assert.equal(zeroVisited, 0);

    // Subarray with non-zero byteOffset is handled cleanly.
    const wrapped = cat(Buffer.alloc(13, 0xff), sample, Buffer.alloc(7, 0xaa));
    const slice = wrapped.subarray(13, 13 + sample.length);
    const tags = [];
    chunks(slice, tag => { tags.push(tag); });
    assert.deepEqual(tags, ['AAAA', 'BBBB']);

    // Non-array parent values.
    const badParents = [
      null,
      false,
      true,
      0,
      123,
      'FORM',
      '',
      {},
      { length: 0 },
      { length: 1 },
      { length: 24 },
      new Uint8Array(0),
      new Set(),
      new Map(),
      () => {},
    ];
    for (const badParent of badParents) {
      assert.throws(() => chunks(sample, () => {}, badParent), { name: 'Error', message: 'Invalid IFF nesting' });
    }

    // Sparse array of length 25 must still be rejected as nesting overflow.
    assert.throws(() => chunks(sample, () => {}, new Array(25)), { name: 'Error', message: 'Invalid IFF nesting' });

    // Detached Buffer/Uint8Array/subarray and non-Uint8Array inputs.
    const d = makeDetachedSet(64);
    for (const badBuf of [d.buf, d.u8, d.sub, d.ab, d.dv, null, undefined, 'FORM', 42, {}, []]) {
      assert.throws(() => chunks(badBuf, () => {}), { name: 'Error', message: 'Invalid IFF buffer' });
    }

    // Uint8Array whose .buffer getter throws.
    const evil = new Uint8Array(16);
    Object.defineProperty(evil, 'buffer', { get() { throw new RangeError('boom'); } });
    assert.throws(() => chunks(evil, () => {}), { name: 'Error', message: 'Invalid IFF buffer' });
  });

  it('survives 600 Mulberry32-randomized truncated and malformed IFF streams', () => {
    const rng = mulberry32(0x1ff2026a);
    let okCount = 0;
    let errCount = 0;
    for (let i = 0; i < 600; i++) {
      let buf;
      const mode = i % 3;
      if (mode === 0) {
        buf = makeRandomIff(rng, randInt(rng, 1, 8), randInt(rng, 0, 5));
        if (rng() < 0.7 && buf.length > 0) {
          buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
        }
      } else if (mode === 1) {
        buf = randBytes(rng, randInt(rng, 0, 192));
      } else {
        buf = makeNestedForms(randInt(rng, 22, 28), chunk('DATA', randBytes(rng, randInt(rng, 0, 16))));
        if (rng() < 0.5) buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
      }
      if (rng() < 0.3 && buf.length > 0) {
        // Wrap inside a larger buffer with non-zero byteOffset as plain Uint8Array.
        const pad = randInt(rng, 1, 15);
        const backing = new Uint8Array(pad + buf.length + 5);
        backing.set(buf, pad);
        buf = backing.subarray(pad, pad + buf.length);
      }
      let visited = 0;
      try {
        chunks(buf, () => { visited++; });
        assert.ok(visited <= 200_000);
        okCount++;
      } catch (err) {
        assert.equal(err?.constructor, Error);
        assert.ok(IFF_ALLOWED_ERRORS.has(err.message), `unexpected IFF error: ${err.message}`);
        errCount++;
      }
    }
    assert.ok(okCount > 0 && errCount > 0, `expected mix of ok (${okCount}) and err (${errCount})`);
  });
});

describe('W10 fuzz: lib/assets.js', () => {
  it('handles malformed, truncated, flooded, deep, and detached inputs across parsers', t => {
    const rng = mulberry32(0xa55e7501);
    const d = makeDetachedSet(128);
    const flood = makeFlood(200_001);
    const deep25 = makeNestedForms(25);
    const deep26 = makeNestedForms(26);
    const truncated = Buffer.from('FORM\x00\x00\x00\xffMESH', 'latin1');
    const nestedBadCell = form('PRTO', form('CELL', form('0005', truncated)));
    const nestedFloodCell = form('PRTO', form('CELL', flood));
    const nestedDeepCell = form('PRTO', form('CELL', makeNestedForms(25)));

    const badInputs = [
      null,
      undefined,
      truncated,
      flood,
      deep25,
      deep26,
      d.buf,
      d.u8,
      d.sub,
      Buffer.alloc(0),
      Buffer.from('FORM\x00\x00\x00\x00', 'latin1'),
      Buffer.from('FORM\x00\x00\x00\x03ABC', 'latin1'),
    ];

    for (const bad of badInputs) {
      assert.deepEqual(floorTriangles(bad), []);
      assert.deepEqual(portalCells(bad), []);
      assert.deepEqual(meshParts(bad, () => null), []);
    }
    assert.deepEqual(portalCells(nestedBadCell), []);
    assert.deepEqual(portalCells(nestedFloodCell), []);
    assert.deepEqual(portalCells(nestedDeepCell), []);

    // Edge-case valid IFFs with corrupt VERT/TRIS for floorTriangles.
    const floorCases = [
      form('FLR ', chunk('VERT', Buffer.alloc(12)), chunk('TRIS', u32le(0))),
      form('FLR ', chunk('VERT', Buffer.alloc(36)), chunk('TRIS', u32le(64001), Buffer.alloc(64001 * 12))),
      form('FLR ', chunk('VERT', Buffer.alloc(36)), chunk('TRIS', u32le(1), Buffer.alloc(8))),
      form('FLR ', chunk('VERT', Buffer.alloc(36)), chunk('TRIS', u32le(2), Buffer.alloc(25))),
      form('FLR ', chunk('VERT', Buffer.alloc(36)), chunk('TRIS', u32le(1), u32le(0), u32le(1), u32le(99))),
      form('FLR ', chunk('VERT', Buffer.alloc(36)), chunk('TRIS', u32le(1), u32le(0), u32le(1), u32le(0xffffffff))),
      form('FLR ', chunk('VERT', Buffer.alloc(36).fill(0xff)), chunk('TRIS', u32le(1), u32le(0), u32le(1), u32le(2))),
    ];
    for (const flr of floorCases) {
      assert.deepEqual(floorTriangles(flr), []);
    }

    // Edge-case valid IFFs with corrupt SPS/VTXA/INFO/DATA/INDX for meshParts.
    const meshCases = [
      form('MESH', form('SPS ', chunk('NAME', 'shader/a.sht\0'), form('VTXA', chunk('INFO', u32le(0), u32le(0)), chunk('DATA', Buffer.alloc(36))), chunk('INDX', u32le(3), Buffer.alloc(6)))),
      form('MESH', form('SPS ', chunk('NAME', 'shader/a.sht\0'), form('VTXA', chunk('INFO', u32le(0), u32le(3)), chunk('DATA', Buffer.alloc(35))), chunk('INDX', u32le(3), Buffer.alloc(6)))),
      form('MESH', form('SPS ', chunk('NAME', 'shader/a.sht\0'), form('VTXA', chunk('INFO', u32le(8), u32le(1)), chunk('DATA', Buffer.alloc(12))), chunk('INDX', u32le(3), Buffer.alloc(6)))),
      form('MESH', form('SPS ', chunk('NAME', 'shader/a.sht\0'), form('VTXA', chunk('INFO', u32le(0), u32le(3)), chunk('DATA', Buffer.alloc(36))), form('0000', chunk('INDX', u32le(3), u32le(0), u32le(1), u32le(3))))),
      form('MESH', form('SPS ', chunk('NAME', 'shader/a.sht\0'), form('VTXA', chunk('INFO', u32le(0), u32le(65537)), chunk('DATA', Buffer.alloc(65537 * 12))), chunk('INDX', u32le(3), Buffer.alloc(6)))),
    ];
    for (const msh of meshCases) {
      assert.deepEqual(meshParts(msh, () => null), []);
    }
    assert.deepEqual(meshParts(meshCases[0], null), []);

    // 400 Mulberry32 randomized IFF streams through floorTriangles/portalCells/meshParts.
    for (let i = 0; i < 400; i++) {
      let buf = i % 2 === 0 ? makeRandomIff(rng, 5, 4) : randBytes(rng, randInt(rng, 0, 160));
      if (rng() < 0.5 && buf.length > 0) buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
      assert.ok(Array.isArray(floorTriangles(buf)));
      assert.ok(Array.isArray(portalCells(buf)));
      assert.ok(Array.isArray(meshParts(buf, () => 'tex-key')));
    }

    // Detached/malformed buffers in indexToc.
    const entries = new Map();
    for (const badToc of [d.buf, d.u8, d.sub, null, undefined, ' COT1000', Buffer.alloc(12), randBytes(rng, 64)]) {
      assert.equal(indexToc(badToc, entries, 0, true), undefined);
    }
    const evilToc = new Uint8Array(64);
    Object.defineProperty(evilToc, 'buffer', { get() { throw new RangeError('detached'); } });
    assert.equal(indexToc(evilToc, entries, 0, true), undefined);
    assert.equal(indexToc(Buffer.alloc(64), {}, 0, true), undefined);
    assert.equal(entries.size, 0);

    // One entry from a sound table. Damaged tables must leave it alone.
    const soundHead = Buffer.alloc(36);
    soundHead.write(' COT1000', 0, 'latin1');
    soundHead.writeUInt32LE(1, 12);
    const soundArchive = Buffer.from('data_sku0_00.tre\0', 'latin1');
    soundHead.writeUInt32LE(soundArchive.length, 32);
    const soundRow = Buffer.alloc(24);
    soundRow.writeUInt32LE(64, 12);
    soundRow.writeUInt32LE(10, 16);
    const soundToc = Buffer.concat([soundHead, soundArchive, soundRow, Buffer.from('texture/sound.dds\0', 'latin1')]);
    assert.equal(indexToc(soundToc, entries, 0, true), true);
    const sound = [['texture/sound.dds',
      { sku: 0, archive: 'data_sku0_00.tre', method: 0, offset: 64, length: 10, packed: 10 }]];
    assert.deepEqual([...entries], sound);

    for (let i = 0; i < 200; i++) {
      const tocLen = randInt(rng, 0, 128);
      const raw = randBytes(rng, tocLen);
      if (tocLen >= 8 && rng() < 0.7) raw.write(' COT1000', 0, 'latin1');
      if (tocLen >= 12 && rng() < 0.7) raw.writeUInt32LE(0, 8);
      if (tocLen >= 16 && rng() < 0.5) raw.writeUInt32LE(randInt(rng, 0, 10), 12);
      indexToc(raw, entries, 0, true);
    }
    // Random corrupt TOCs with garbage names must not pollute valid archive entries.
    assert.deepEqual([...entries], sound);
    // Nor may a table that ends inside its last name add the names before it.
    const cut = Buffer.concat([soundHead, soundArchive, soundRow, soundRow, Buffer.from('texture/other.dds\0texture/cut', 'latin1')]);
    cut.writeUInt32LE(2, 12);
    indexToc(cut, entries, 0, true);
    assert.deepEqual([...entries], sound);

    // Exercise unexported textureName and furnishings via Assets.resource / Assets.building.
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'w10-fuzz-assets-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const makeCell = name => form('CELL', form('0005', chunk('DATA', cat(Buffer.alloc(5), name + '\0', 'appearance/mesh/' + name + '.msh\0'))));
    const makeMesh = sht => form('MESH', form('SPS ',
      chunk('NAME', sht + '\0'),
      form('VTXA', chunk('INFO', u32le(0), u32le(3)), chunk('DATA', Buffer.alloc(36))),
      chunk('INDX', u32le(3), Buffer.of(0, 0, 1, 0, 2, 0)),
    ));
    const badNodeNaN = (() => {
      const mat = Buffer.alloc(48);
      mat.writeFloatLE(NaN, 0);
      return chunk('NODE', 'object/static/test.iff\0', 'r_bad_nan\0', mat);
    })();
    const badNodeShort = chunk('NODE', 'object/static/test.iff\0', 'r_bad_nan\0', Buffer.alloc(12));
    const badNodeParticle = chunk('NODE', 'object/static/particle/fx.iff\0', 'r_bad_nan\0', Buffer.alloc(48));

    makeInstall(dir, {
      'misc/object_template_crc_string_table.iff': form('CSTB',
        chunk('CRCT', u32le(1)), chunk('STRT', u32le(0)), chunk('STNG', 'object/test.iff\0')),
      'object/building/test/b_trunc.iff': Buffer.from('appearance/p.pob\0interiorlayout/trunc.ilf\0', 'latin1'),
      'object/building/test/b_flood.iff': Buffer.from('appearance/p.pob\0interiorlayout/flood.ilf\0', 'latin1'),
      'object/building/test/b_deep.iff': Buffer.from('appearance/p.pob\0interiorlayout/deep.ilf\0', 'latin1'),
      'object/building/test/b_nodes.iff': Buffer.from('appearance/p.pob\0interiorlayout/nodes.ilf\0', 'latin1'),
      'appearance/p.pob': form('PRTO', makeCell('r_bad_nan')),
      'interiorlayout/trunc.ilf': Buffer.from('FORM\x00\x00\x00\xffILF ', 'latin1'),
      'interiorlayout/flood.ilf': flood,
      'interiorlayout/deep.ilf': deep25,
      'interiorlayout/nodes.ilf': form('ILF ', badNodeNaN, badNodeShort, badNodeParticle),
      'appearance/mesh/m_trunc.msh': makeMesh('shader/trunc.sht'),
      'appearance/mesh/m_flood.msh': makeMesh('shader/flood.sht'),
      'appearance/mesh/m_deep.msh': makeMesh('shader/deep.sht'),
      'appearance/mesh/m_rand.msh': makeMesh('shader/rand.sht'),
      'shader/trunc.sht': Buffer.from('FORM\x00\x00\x00\xffSSHT', 'latin1'),
      'shader/flood.sht': flood,
      'shader/deep.sht': deep25,
      'shader/rand.sht': makeRandomIff(rng, 5, 4).subarray(0, 12),
    });

    const assets = new Assets(undefined, dir, 'historical');
    for (const bldg of ['b_trunc.iff', 'b_flood.iff', 'b_deep.iff', 'b_nodes.iff']) {
      const cells = assets.building('object/building/test/' + bldg);
      assert.equal(cells.length, 1);
      assert.equal(cells[0].name, 'r_bad_nan');
      assert.equal(cells[0].props, undefined);
    }
    for (const msh of ['m_trunc.msh', 'm_flood.msh', 'm_deep.msh', 'm_rand.msh']) {
      const key = assets.register('appearance/mesh/' + msh);
      const res = assets.resource(key);
      assert.equal(res?.type, 'application/json');
    }
  });
});

describe('W10 fuzz: public/dds.js', () => {
  const allExports = [
    ['decodeDDS', x => decodeDDS(x)],
    ['decodeDDSMipmaps', x => decodeDDSMipmaps(x)],
    ['decodeDDSCube', x => decodeDDSCube(x)],
  ];

  const DDS_ALLOWED_ERRORS = /^(?:Invalid DDS|Invalid texture size|Invalid DDS cubemap|Expected a 2D texture|Unsupported texture|Invalid DDS pitch|Invalid mip count|Unexpected DDS mip chain size|Invalid starting mip|Unsupported DDS cubemap|Unexpected DDS cubemap size|Truncated DDS)$/;

  it('rejects detached ArrayBuffer, views, non-zero-offset subarrays, and non-buffers across all exports', () => {
    const d = makeDetachedSet(256);
    const evilView = new Uint8Array(128);
    Object.defineProperty(evilView, 'buffer', { get() { throw new RangeError('boom'); } });
    const inputs = [
      d.ab,
      d.buf,
      d.u8,
      d.sub,
      d.dv,
      d.dvSub,
      d.u16,
      d.i32,
      d.f32,
      evilView,
      null,
      undefined,
      'DDS ',
      123,
      {},
      [],
    ];
    for (const input of inputs) {
      for (const [name, fn] of allExports) {
        assert.throws(() => fn(input), { name: 'Error', message: 'Invalid DDS' }, `${name} did not throw Invalid DDS`);
      }
    }
  });

  it('survives 800 Mulberry32-randomized corrupt DDS headers across all exports', () => {
    const rng = mulberry32(0xdd52026b);
    let okCount = 0;
    let errCount = 0;
    for (let i = 0; i < 800; i++) {
      let buf;
      const mode = i % 5;
      if (mode === 0) {
        buf = randBytes(rng, randInt(rng, 0, 200));
      } else if (mode === 1) {
        // Valid DDS magic with randomized header fields.
        buf = randBytes(rng, randInt(rng, 128, 256));
        buf.write('DDS ', 0, 'latin1');
        if (rng() < 0.6) buf.writeUInt32LE(124, 4);
        if (rng() < 0.6) buf.writeUInt32LE(32, 76);
        if (rng() < 0.5) {
          buf.writeUInt32LE(pick(rng, [0, 1, 2, 4, 8, 512, 4096, 4097, 0xffffffff]), 16);
          buf.writeUInt32LE(pick(rng, [0, 1, 2, 4, 8, 512, 4096, 4097, 0xffffffff]), 12);
        }
        if (rng() < 0.5) buf.write(pick(rng, ['DXT1', 'DXT3', 'DXT5', 'DXT7', 'BC7 ', '\0\0\0\0']), 84, 'latin1');
        if (rng() < 0.5) buf.writeUInt32LE(pick(rng, [0, 1, 2, 4, 0x40, 0x41, 0xffffffff]), 80);
        if (rng() < 0.4) buf.writeUInt32LE(pick(rng, [0, 1, 2, 3, 12, 32, 0xffffffff]), 28);
        if (rng() < 0.4) buf.writeUInt32LE(pick(rng, [0, 0xfe00, 0x200000, 0xffffffff]), 112);
      } else if (mode === 2) {
        // Small valid-ish DXT texture with random bit-flips and truncation.
        const fmt = pick(rng, ['DXT1', 'DXT3', 'DXT5']);
        const w = pick(rng, [1, 2, 3, 4, 5, 8]);
        const h = pick(rng, [1, 2, 3, 4, 5, 8]);
        const sz = Math.ceil(w / 4) * Math.ceil(h / 4) * (fmt === 'DXT1' ? 8 : 16);
        buf = makeDdsBuffer(w, h, sz, fmt, randInt(rng, 0, 4));
        randBytes(rng, sz).copy(buf, 128);
        const flips = randInt(rng, 0, 4);
        for (let f = 0; f < flips; f++) buf[randInt(rng, 0, buf.length - 1)] ^= 1 << randInt(rng, 0, 7);
        if (rng() < 0.5) buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
      } else if (mode === 3) {
        // Uncompressed RGBA/BGRA/RGB/BGR with mutated pitch/bpp/masks/flags.
        const fmt = pick(rng, ['BGRA', 'RGBA', 'BGRX', 'RGBX', 'BGR', 'RGB']);
        const w = pick(rng, [1, 2, 4]);
        const h = pick(rng, [1, 2, 4]);
        buf = makeDdsBuffer(w, h, w * h * fmt.length, fmt, randInt(rng, 0, 3));
        if (rng() < 0.5) buf.writeUInt32LE(pick(rng, [0, 1, 2, 8, 0xffffffff]), 20);
        if (rng() < 0.5) buf.writeUInt32LE(pick(rng, [0, 16, 24, 32, 64]), 88);
        if (rng() < 0.4) buf.writeUInt32LE(pick(rng, [0, 0xff, 0xff00, 0xff0000, 0xff000000]), 92);
        if (rng() < 0.4) buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
      } else {
        // Cubemap header with randomized mutations.
        buf = makeDdsBuffer(4, 4, 6 * (8 + 8 + 8), 'DXT1', 3, true);
        if (rng() < 0.5) buf.writeUInt32LE(pick(rng, [0, 1, 2, 3, 4, 10]), 28);
        if (rng() < 0.5) buf.writeUInt32LE(pick(rng, [0, 0xfe00, 0xfc00, 0x20fe00]), 112);
        if (rng() < 0.5) buf = buf.subarray(0, randInt(rng, 0, buf.length - 1));
      }

      // Randomly wrap in ArrayBuffer, Uint8Array subarray, or DataView subarray.
      const pad = randInt(rng, 1, 13);
      const backing = new Uint8Array(pad + buf.length + 7);
      backing.set(buf, pad);
      const viewMode = i % 3;
      const input = viewMode === 0
        ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        : viewMode === 1
          ? backing.subarray(pad, pad + buf.length)
          : new DataView(backing.buffer, pad, buf.length);

      for (const [name, fn] of allExports) {
        try {
          const out = fn(input);
          assert.ok(out === undefined || typeof out === 'object', `${name} returned unexpected type`);
          okCount++;
        } catch (err) {
          assert.equal(err?.constructor, Error, `${name} threw non-Error: ${err}`);
          assert.match(err.message, DDS_ALLOWED_ERRORS, `${name} threw unexpected message: ${err.message}`);
          errCount++;
        }
      }
      // Also fuzz decodeDDSMipmaps firstMip parameter.
      try {
        decodeDDSMipmaps(input, pick(rng, [-1, 0, 1, 2, 100, NaN, Infinity, 1.5, '0']));
        okCount++;
      } catch (err) {
        assert.equal(err?.constructor, Error);
        assert.match(err.message, DDS_ALLOWED_ERRORS);
        errCount++;
      }
    }
    assert.ok(okCount > 0 && errCount > 0, `expected mix of ok (${okCount}) and err (${errCount})`);
  });
});

