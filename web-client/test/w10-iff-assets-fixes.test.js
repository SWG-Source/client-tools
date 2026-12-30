import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { Assets, floorTriangles, indexToc, meshParts, portalCells } from '../lib/assets.js';
import { chunks } from '../lib/iff.js';
import {
  decodeDDS,
  decodeDDSCube,
  decodeDDSMipmaps,
} from '../public/dds.js';

const cat = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p) : p)));
const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const wordBig = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (tag, ...parts) => {
  const data = cat(...parts);
  return cat(tag, wordBig(data.length), data);
};
const form = (name, ...parts) => chunk('FORM', name, ...parts);

function detachedPair() {
  const ab = new ArrayBuffer(16);
  const buf = Buffer.from(ab);
  const u8 = new Uint8Array(ab);
  const dv = new DataView(ab);
  structuredClone(ab, { transfer: [ab] });
  assert.equal(ab.detached, true);
  assert.equal(Buffer.isBuffer(buf), true);
  return { ab, buf, u8, dv };
}

function makeFlood(count) {
  const out = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i++) out.write('TEST', i * 8, 'latin1');
  return out;
}

function makeInstall(dir, files) {
  const records = [], payloads = [], names = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(word(2), word(0), word(0), word(offset), word(bytes.length), word(payload.length)));
    payloads.push(payload);
    names.push(name + '\0');
    offset += payload.length;
  }
  const archive = 'demo.tre\0';
  writeFileSync(join(dir, 'sku0_client.toc'), cat(
    ' COT1000',
    word(0),
    word(names.length),
    Buffer.alloc(16),
    word(archive.length),
    archive,
    ...records,
    ...names,
  ));
  writeFileSync(join(dir, 'demo.tre'), cat(...payloads));
}

test('W10 lib/iff.js: enforces chunk budget, bounds order, parent array, and detached buffer guards', () => {
  const exactLimit = makeFlood(200_000);
  let visited = 0;
  chunks(exactLimit, () => { visited++; });
  assert.equal(visited, 200_000);

  const overLimit = makeFlood(200_001);
  assert.throws(() => chunks(overLimit, () => {}), { name: 'Error', message: 'IFF chunk limit exceeded' });

  const sample = chunk('DATA', 'hello');
  assert.throws(() => chunks(sample, () => {}, [], 10, 5), { name: 'Error', message: 'Invalid IFF bounds' });
  assert.throws(() => chunks(sample, () => {}, [], 1, 0), { name: 'Error', message: 'Invalid IFF bounds' });

  for (const badParent of [{ length: 0 }, 'abc', null, 123, { length: 1 }]) {
    assert.throws(() => chunks(sample, () => {}, badParent), { name: 'Error', message: 'Invalid IFF nesting' });
  }

  const { buf, u8 } = detachedPair();
  assert.throws(() => chunks(buf, () => {}), { name: 'Error', message: 'Invalid IFF buffer' });
  assert.throws(() => chunks(u8, () => {}), { name: 'Error', message: 'Invalid IFF buffer' });
});

test('W10 lib/assets.js: catches malformed IFF across parsers and detached buffers in indexToc', t => {
  const truncated = Buffer.from('FORM\x00\x00\x00\xffMESH', 'latin1');
  const malformedCell = form('PRTO', form('CELL', truncated));
  const { buf, u8 } = detachedPair();

  assert.deepEqual(floorTriangles(truncated), []);
  assert.deepEqual(floorTriangles(buf), []);
  assert.deepEqual(portalCells(truncated), []);
  assert.deepEqual(portalCells(malformedCell), []);
  assert.deepEqual(portalCells(buf), []);
  assert.deepEqual(meshParts(truncated, () => null), []);
  assert.deepEqual(meshParts(buf, () => null), []);

  const flood = makeFlood(200_001);
  assert.deepEqual(floorTriangles(flood), []);
  assert.deepEqual(portalCells(flood), []);
  assert.deepEqual(meshParts(flood, () => null), []);

  const entries = new Map();
  assert.equal(indexToc(buf, entries, 0, true), undefined);
  assert.equal(indexToc(u8, entries, 0, true), undefined);
  assert.equal(entries.size, 0);

  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'w10-iff-assets-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cellData = cat(Buffer.of(0, 0, 0, 0, 0), 'room1\0', 'appearance/mesh/bad_shader.msh\0');
  const validPob = form('PRTO', form('CELL', form('0005', chunk('DATA', cellData))));
  const badIlf = Buffer.from('FORM\x00\x00\x00\xffILF ', 'latin1');
  const badSht = Buffer.from('FORM\x00\x00\x00\xffSSHT', 'latin1');
  const badShaderMesh = form('MESH', form('SPS ',
    chunk('NAME', 'shader/bad.sht\0'),
    form('VTXA', chunk('INFO', word(0), word(3)), chunk('DATA', Buffer.alloc(36))),
    chunk('INDX', word(3), Buffer.of(0, 0, 1, 0, 2, 0)),
  ));
  makeInstall(dir, {
    'misc/object_template_crc_string_table.iff': form('CSTB',
      chunk('CRCT', word(1)), chunk('STRT', word(0)), chunk('STNG', 'object/test.iff\0')),
    'object/building/test/shared_bldg.iff': Buffer.from('appearance/test.pob\0interiorlayout/test.ilf\0', 'latin1'),
    'appearance/test.pob': validPob,
    'interiorlayout/test.ilf': badIlf,
    'appearance/mesh/bad_shader.msh': badShaderMesh,
    'shader/bad.sht': badSht,
  });

  const assets = new Assets(undefined, dir, 'historical');
  const cells = assets.building('object/building/test/shared_bldg.iff');
  assert.equal(cells.length, 1);
  assert.equal(cells[0].name, 'room1');
  assert.equal(cells[0].props, undefined);

  const meshKey = assets.register('appearance/mesh/bad_shader.msh');
  const resource = assets.resource(meshKey);
  assert.equal(resource?.type, 'application/json');
});

test('W10 public/dds.js: throws clean Invalid DDS on detached ArrayBuffer and views', () => {
  const { ab, buf, u8, dv } = detachedPair();
  for (const input of [ab, buf, u8, dv]) {
    assert.throws(() => decodeDDS(input), { name: 'Error', message: 'Invalid DDS' });
    assert.throws(() => decodeDDSMipmaps(input), { name: 'Error', message: 'Invalid DDS' });
    assert.throws(() => decodeDDSCube(input), { name: 'Error', message: 'Invalid DDS' });
  }
});

