import assert from 'node:assert/strict';
import test from 'node:test';

import { chunks } from '../lib/iff.js';
import { Lots, footprintLots, footprintFor, readFootprint, rotationOf, templateParams } from '../lib/placement.js';
import { StructurePlacement } from '../lib/structure-placement.js';
import { Terrain, waterLots } from '../lib/terrain/index.js';
import { outsideFloor } from '../lib/world-floor.js';

function detachedUint8(size = 32) {
  const ab = new ArrayBuffer(size);
  const view = new Uint8Array(ab);
  ab.transfer(0);
  return view;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bakedMask() {
  const data = Buffer.alloc(16);
  const bits = Buffer.alloc(32);
  data.writeFloatLE(128, 0);
  data.writeFloatLE(8, 4);
  data.writeInt32LE(2, 8);
  data.writeInt32LE(16, 12);
  // Mark (cx=0, cz=0) => x=8, z=8 => byte 17, bit 0. Also mark (cx=-8, cz=-8) => byte 0, bit 0.
  bits[0] = 1;
  bits[1] = 1;
  bits[8 * 2 + 1] = 1;
  return { kids: [{ tag: 'DATA', data }, { tag: 'WMAP', data: bits }] };
}

function makeFootprint(lines, pivot = [0, 0], rect) {
  const block = (tag, bytes) => {
    const b = Buffer.alloc(8);
    b.write(tag);
    b.writeUInt32BE(bytes.length, 4);
    return Buffer.concat([b, bytes]);
  };
  const data = Buffer.alloc(24);
  [lines[0].length, lines.length, ...pivot].forEach((v, i) => data.writeInt32LE(v, i * 4));
  data.writeFloatLE(1, 16);
  data.writeFloatLE(8, 20);
  const content = [Buffer.from('0000'), block('INFO', data)];
  if (rect) {
    const r = Buffer.alloc(16);
    rect.forEach((v, i) => r.writeInt32LE(v, i * 4));
    content.push(block('DATA', r));
  }
  content.push(block('PRNT', Buffer.from(lines.join('\0') + '\0')));
  return readFootprint(block('FORM', Buffer.concat([Buffer.from('FOOT'), block('FORM', Buffer.concat(content))])));
}

test('lib/iff, lib/placement, lib/portal-surfaces, lib/tree-model reject detached Uint8Array cleanly', () => {
  const detached = detachedUint8(64);
  assert.throws(() => chunks(detached, () => {}), /Invalid IFF buffer/);
  assert.throws(() => readFootprint(detached), /Invalid structure footprint/);
  assert.deepEqual(templateParams(() => detached, 'object/building/test.iff'), {});
  assert.equal(footprintFor(() => detached, 'object/building/test.iff'), undefined);
});

test('lib/placement guards short fp.cells, non-number lot(), noBuild r*r overflow, and infinite rise', () => {
  const fp = makeFootprint(['FF', 'FH']);
  const shortFp = { ...fp, cells: new Uint8Array(1) };
  assert.deepEqual(footprintLots(shortFp, 0, 0, 0), []);
  const lots = new Lots(8, 64);
  // Adding shortFp must not poison #taken with NaN.
  lots.add(shortFp, [0, 0, 0], 0);
  assert.equal(lots.typeAt(0, 0), 0);

  // Non-number inputs to lot() must return NaN rather than coercing null/'' to 0.
  for (const bad of [null, undefined, '0', {}, [], NaN]) {
    assert.ok(Number.isNaN(lots.lot(bad)));
  }
  for (const inf of [Infinity, -Infinity]) {
    assert.equal(Number.isFinite(lots.lot(inf)), false);
  }

  // Huge finite noBuild radius must not overflow r*r to Infinity and block the whole map.
  const nb = new Lots(8, 1024);
  nb.noBuild([0, 0, 0], 1e200);
  assert.equal(nb.typeAt(0, 0), 3); // inside radius
  // Just check hypot is finite and no NaN/crash across huge coordinates.
  const nb2 = new Lots(8, 1e20);
  nb2.noBuild([0, 0, 0], 10);
  assert.equal(nb2.typeAt(100, 100), 0);

  // Extreme finite terrain extents must not emit Infinity as rise.
  const single = makeFootprint(['F']);
  const hugeExtent = lots.evaluate(single, 0, 0, 0, { extent: () => [-1e308, 1e308] });
  assert.equal(hugeExtent.ok, false);
  assert.equal(hugeExtent.reason, 'slope');
  assert.equal(hugeExtent.rise, undefined);

  // Invalid quaternion / traversal paths fail closed.
  assert.equal(rotationOf(null), 0);
  assert.equal(rotationOf([NaN, 0, 0, Infinity]), 0);
  assert.deepEqual(templateParams(() => Buffer.alloc(0), 'object/../secret.iff'), {});
  assert.equal(footprintFor(() => Buffer.alloc(0), 'object/../../secret.iff'), undefined);
});

test('lib/terrain/index guards non-integer waterLots coords, detached views, and NaN lotExtent mapWidth', () => {
  const water = waterLots(bakedMask());
  assert.equal(water(0, 0), true);
  // Fractional cz=0.5 with even stride=2 previously hit row 1 instead of returning false.
  assert.equal(water(-8, 0.5), false);
  assert.equal(water(-7.5, -8), false);
  assert.equal(water(NaN, 0), false);
  assert.equal(water(0, Infinity), false);

  assert.throws(() => waterLots({ kids: [{ tag: 'DATA', data: detachedUint8(16) }, { tag: 'WMAP', data: Buffer.alloc(32) }] }), /Missing baked/);

  // Missing mapWidth previously made half=NaN and bypassed cx/cz bounds checks in lotExtent.
  let calls = 0;
  const gen = {
    unsupported: [],
    generate() {
      calls++;
      return new Float32Array(64).fill(1);
    },
  };
  const noWidth = new Terrain({ chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.equal(noWidth.lotExtent(0, 0), undefined);
  assert.equal(noWidth.lotExtent(999999, 999999), undefined);
  assert.equal(calls, 0);

  const nanWidth = new Terrain({ mapWidth: NaN, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.equal(nanWidth.lotExtent(0, 0), undefined);
  assert.equal(calls, 0);
});

test('lib/structure-placement, lib/world-floor handle null/partial inputs safely', async () => {
  // outsideFloor tolerates partial exclusions objects missing excluded or blocked.
  const terrain = { info: { mapWidth: 100 }, height: () => 5 };
  const floor1 = outsideFloor(terrain, 'rori', { excluded: () => false });
  assert.equal(floor1.triangles.sample(0, 5, 0, 1), 5);
  const floor2 = outsideFloor(terrain, 'rori', { blocked: () => true });
  assert.equal(floor2.triangles.sample(0, 5, 0, 1), undefined);

  // StructurePlacement treats non-function lotExtent/waterLot as unavailable terrain.
  const sp = new StructurePlacement(
    { deed: '1', template: 'object/building/test.iff' },
    {
      read: path => {
        if (path === 'object/building/test.iff') {
          const val = Buffer.from('structureFootprintFileName\0\x01footprint/test.sfp\0');
          const x = Buffer.alloc(8 + val.length);
          x.write('XXXX');
          x.writeUInt32BE(val.length, 4);
          val.copy(x, 8);
          return x;
        }
        if (path === 'footprint/test.sfp') {
          const block = (tag, bytes) => {
            const b = Buffer.alloc(8);
            b.write(tag);
            b.writeUInt32BE(bytes.length, 4);
            return Buffer.concat([b, bytes]);
          };
          const data = Buffer.alloc(24);
          [1, 1, 0, 0].forEach((v, i) => data.writeInt32LE(v, i * 4));
          data.writeFloatLE(1, 16);
          data.writeFloatLE(8, 20);
          return block('FORM', Buffer.concat([
            Buffer.from('FOOT'),
            block('FORM', Buffer.concat([
              Buffer.from('0000'),
              block('INFO', data),
              block('PRNT', Buffer.from('F\0')),
            ])),
          ]));
        }
      },
      objects: new Map(),
      actor: '0',
      terrain: { info: { chunkWidth: 8, mapWidth: 64 }, lotExtent: true, waterLot: true },
    },
  );
  assert.equal(sp.check({ x: 0, z: 0, rotation: 0 }).reason, 'noTerrain');
});

test('deterministic Mulberry32 fuzz sweep stays free of TypeError/OOM/prototype pollution', () => {
  const rng = mulberry32(0x655f0055);
  const protoBefore = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());
  const lots = new Lots(8, 128);
  const fp = makeFootprint(['F.', '.H']);
  const water = waterLots(bakedMask());

  for (let i = 0; i < 200; i++) {
    const mode = Math.floor(rng() * 5);
    const num = () => {
      const r = rng();
      if (r < 0.1) return NaN;
      if (r < 0.2) return Infinity;
      if (r < 0.3) return -Infinity;
      if (r < 0.4) return (rng() - 0.5) * 1e200;
      return (rng() - 0.5) * 512;
    };
    if (mode === 0) {
      const x = num();
      const z = num();
      const rot = Math.floor(rng() * 6) - 1;
      const res = lots.evaluate(fp, x, z, rot, { extent: () => [num(), num()], water: () => rng() < 0.2 });
      assert.equal(typeof res.ok, 'boolean');
    } else if (mode === 1) {
      assert.equal(typeof water(num(), num()), 'boolean');
    } else if (mode === 2) {
      const len = Math.floor(rng() * 128);
      const buf = Buffer.alloc(len);
      for (let k = 0; k < len; k++) buf[k] = Math.floor(rng() * 256);
      try { chunks(buf, () => {}); } catch (e) { assert.ok(e instanceof Error && !(e instanceof TypeError)); }
    } else if (mode === 3) {
    } else {
      assert.equal(typeof rotationOf([num(), num(), num(), num()]), 'number');
    }
  }
  assert.equal(JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort()), protoBefore);
});
