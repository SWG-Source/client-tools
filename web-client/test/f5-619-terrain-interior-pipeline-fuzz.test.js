import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { RandomGenerator, Noise, MultiFractal } from '../lib/terrain/fractal.js';
import { iffTree, Generator, decodeTga } from '../lib/terrain/generator.js';
import { Terrain, waterLots } from '../lib/terrain/index.js';
import {
  parseCfg,
  readLocalMachineOptions,
  lodConfig,
  selectChunks,
  chunkMesh,
} from '../lib/terrain/lod.js';
import { loadExclusions } from '../lib/terrain/exclusion.js';
import { clearance } from '../lib/terrain/flora.js';
import { worldEnvironment } from '../lib/terrain/environment.js';
import { loadSurface, environmentShaderMap } from '../lib/terrain/surface.js';
import { readInteriorFog } from '../lib/interior-fog.js';
import { terrainBlend } from '../public/terrain-blend.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chunk(tag, data) {
  const b = Buffer.alloc(8 + data.length);
  b.write(tag, 0, 'latin1');
  b.writeUInt32BE(data.length, 4);
  data.copy(b, 8);
  return b;
}

function form(tag, ...kids) {
  const body = Buffer.concat([Buffer.from(tag, 'latin1'), ...kids]);
  const b = Buffer.alloc(8 + body.length);
  b.write('FORM', 0, 'latin1');
  b.writeUInt32BE(body.length, 4);
  body.copy(b, 8);
  return b;
}

const i32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v, 0);
  return b;
};
const f32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(v, 0);
  return b;
};
const cstr = (s) => Buffer.from(s + '\0', 'latin1');
const ihdr = (active = 1) => form('IHDR', form('0001', chunk('DATA', i32(active))));
const parse = (buf) => iffTree(buf)[0];
const makeTgen = (layerKids, extra = []) =>
  parse(
    form(
      'TGEN',
      form(
        '0000',
        ...extra,
        form(
          'LYRS',
          form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), ...layerKids)),
        ),
      ),
    ),
  );

function detachedUint8(size = 32) {
  const ab = new ArrayBuffer(size);
  const view = new Uint8Array(ab);
  ab.transfer(0);
  return view;
}

test('lib/terrain/generator guards detached IFF, FBIT NaN gain, non-finite affectors, and OOB lo/hi', () => {
  assert.throws(() => iffTree(detachedUint8(32)), /Invalid terrain IFF/);

  // FBIT with gain=NaN must return 0 rather than NaN.
  const tga = Buffer.alloc(18 + 4);
  tga[2] = 2;
  tga[12] = 1;
  tga[14] = 1;
  tga[16] = 32;
  tga[18] = 128;
  const img = decodeTga(tga);
  const rect = form('BREC', form('0002', ihdr(1), chunk('DATA', Buffer.concat([f32(0), f32(0), f32(10), f32(10), i32(0), f32(0)]))));
  const fbit = form(
    'FBIT',
    form('0001', ihdr(1), form('DATA', chunk('PARM', Buffer.concat([i32(1), i32(0), f32(0), f32(0), f32(1), f32(NaN)])))),
  );
  const fbitGen = new Generator(makeTgen([rect, fbit]), new Map([[1, img]]));
  assert.equal(fbitGen.layers[0].filters[0].within(1, 1, 0, {}), 0);

  // AHCN with NaN height or op=3 0*Infinity must not poison heightmap with NaN.
  for (const op of [0, 1, 2, 3]) {
    const ahcn = form('AHCN', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(op), f32(NaN)]))));
    const h = new Generator(makeTgen([ahcn])).generate(0, 0, 4, 1);
    assert.equal(h.every(Number.isFinite), true, `AHCN op=${op} NaN poisoned heightmap`);
  }
  const ahcnInf = form('AHCN', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(3), f32(Infinity)]))));
  assert.equal(new Generator(makeTgen([ahcnInf])).generate(0, 0, 4, 1).every(Number.isFinite), true);

  // AHFR with scale=NaN must not poison heightmap.
  const mfam = form(
    'MFAM',
    chunk('DATA', i32(1)),
    form(
      'MFRC',
      form(
        '0001',
        chunk(
          'DATA',
          Buffer.concat([
            i32(1),
            i32(0),
            f32(0.5),
            i32(0),
            f32(0.7),
            i32(2),
            f32(2),
            f32(0.5),
            f32(0.1),
            f32(0.1),
            f32(0),
            f32(0),
            i32(0),
          ]),
        ),
      ),
    ),
  );
  const ahfr = form('AHFR', form('0003', ihdr(1), form('DATA', chunk('PARM', Buffer.concat([i32(1), i32(0), f32(NaN)])))));
  const hAhfr = new Generator(makeTgen([ahfr], [form('MGRP', form('0000', mfam))])).generate(0, 0, 4, 1);
  assert.equal(hAhfr.every(Number.isFinite), true);

  // AHTR with pre-existing Infinity height must not turn into NaN.
  const ahcnSetInf = form('AHCN', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(0), f32(Infinity)]))));
  const ahtr = form('AHTR', form('0004', ihdr(1), chunk('DATA', Buffer.concat([f32(0.5), f32(2)]))));
  const hAhtr = new Generator(makeTgen([ahcnSetInf, ahtr])).generate(0, 0, 4, 1);
  assert.equal(hAhtr.some(Number.isNaN), false);

  // Out-of-bounds or inverted [lo, hi] must fail closed instead of looping/reading OOB.
  const empty = new Generator(parse(form('TGEN', form('0000'))));
  for (const [lo, hi] of [
    [-1, 3],
    [0, 4],
    [3, 1],
    [0, NaN],
    [1.5, 2],
  ]) {
    assert.throws(() => empty.generate(0, 0, 4, 1, lo, hi), /Invalid terrain grid/);
  }
});

test('lib/terrain/index rejects float32-underflowing spacing and returns NaN for overflowing coordinates', () => {
  const gen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) };
  assert.throws(() => new Terrain({ mapWidth: 1e-300, chunkWidth: 1e-300, tilesPerChunk: 2 }, gen), /Invalid terrain info/);

  const t = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.equal(Number.isNaN(t.height(1e40, 0)), true);
  assert.equal(Number.isNaN(t.height(0, -1e40)), true);
  assert.equal(waterLots(null), undefined);
});

test('lib/terrain/lod handles detached buffer and NaN chunkMesh heights without poisoning bounds', () => {
  assert.deepEqual(readLocalMachineOptions(detachedUint8(32)), {});

  const nanTerrain = new Terrain(
    { mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 },
    { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n).fill(NaN) },
  );
  const mesh = chunkMesh(nanTerrain, 0, 0, 1);
  assert.equal(mesh.extent.min[1], 0);
  assert.equal(mesh.extent.max[1], 0);

  // Prototype pollution resistance in parseCfg and readLocalMachineOptions.
  const protoBefore = Object.getOwnPropertyNames(Object.prototype).sort().join(',');
  parseCfg('[__proto__]\npolluted=1\n[constructor]\nprototype=2\n[ok]\n__proto__=3\nval=4');
  const protoIff = form('OPTN', chunk('INT ', Buffer.concat([i32(99), cstr('__proto__'), cstr('polluted')])));
  readLocalMachineOptions(protoIff);
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(','), protoBefore);

  const okTerrain = new Terrain(
    { mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 },
    { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) },
  );
  const list = selectChunks(okTerrain, [0, 0, 0], {
    config: { ...lodConfig(), threshold: 0, farTerrainRadius: 1e38 },
    distance2d: false,
  });
  assert.ok(list.length > 0);
});

test('lib/terrain/flora clearance ignores non-iterable positions cleanly', () => {
  const clear = clearance({ file: () => undefined });
  assert.doesNotThrow(() => {
    const fn = clear([
      { template: 'object/a.iff', position: { x: 0, y: 0, z: 0 } },
      { template: 'object/b.iff', position: '123' },
      { template: 'object/c.iff', position: 42 },
    ]);
    assert.equal(fn(0, 0, 0), false);
  });
});

test('lib/terrain/surface ignores negative road widths and out-of-range ASCN/ASRP targets', () => {
  const sgrp = form(
    'SGRP',
    form('0006', chunk('SFAM', Buffer.concat([i32(1), cstr('g'), cstr('s'), Buffer.from([0, 0, 0]), f32(4), f32(0), i32(0)]))),
  );

  // Double-negative road (width=-4, feather=2) must not paint any cell.
  const negRoad = Buffer.concat([i32(2), f32(0), f32(0), f32(10), f32(10), f32(-4), i32(1), i32(0), f32(2), i32(0), f32(2)]);
  const road = form('AROA', form('0005', ihdr(1), form('DATA', chunk('DATA', negRoad))));
  const tgenRoad = makeTgen([road], [sgrp]);
  const genRoad = new Generator(tgenRoad);
  const roadMap = environmentShaderMap(tgenRoad.kids[0], genRoad, 8);
  genRoad.generate(0, 0, 8, 1);
  assert.equal(roadMap.some((v) => v !== 0), false);

  // ASCN target=257 must not wrap mod 256 to impersonate family 1.
  const ascnWrap = form('ASCN', form('0001', ihdr(1), chunk('DATA', Buffer.concat([i32(257), i32(1), f32(0)]))));
  const tgenWrap = makeTgen([ascnWrap], [sgrp]);
  const genWrap = new Generator(tgenWrap);
  const wrapMap = environmentShaderMap(tgenWrap.kids[0], genWrap, 8);
  genWrap.generate(0, 0, 8, 1);
  assert.equal(wrapMap.some((v) => v !== 0), false);

  // ASCN target=-1 must not wrap to 255.
  const ascnNeg = form('ASCN', form('0001', ihdr(1), chunk('DATA', Buffer.concat([i32(-1), i32(1), f32(0)]))));
  const tgenNeg = makeTgen([ascnNeg], [sgrp]);
  const genNeg = new Generator(tgenNeg);
  const negMap = environmentShaderMap(tgenNeg.kids[0], genNeg, 8);
  genNeg.generate(0, 0, 8, 1);
  assert.equal(negMap.some((v) => v !== 0), false);

  // Detached buffer passed to loadSurface fails with domain error, not TypeError.
  const terrain = new Terrain(
    { mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 },
    { unsupported: new Set(), layers: [], bitmaps: new Map(), generate: (x, z, n) => new Float32Array(n * n) },
  );
  assert.throws(() => loadSurface({ file: () => detachedUint8(32) }, 'terrain/a.trn', terrain), /Invalid terrain IFF/);
});

test('public/terrain-blend returns undefined when its masks cannot be read', async () => {
  const badBlend = await terrainBlend({
    THREE,
    surface: {
      blend: { v: 1, masks: ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)], cells: 'AAAA' },
      step: 4,
      nx: 1,
      nz: 1,
      x0: 0,
      z0: 0,
      tiles: [0],
      materials: [{ texture: 'd'.repeat(24) }],
    },
    resource: async () => null,
  });
  assert.equal(badBlend, undefined);
});

test('deterministic Mulberry32 fuzz sweep stays free of crashes, NaN, and stack overflows', async () => {
  const rng = mulberry32(0xf5619);
  const rngSeed = new RandomGenerator(-2147483648);
  assert.ok(Number.isFinite(rngSeed.random()));
  const noise = new Noise(-2147483648);
  assert.equal(new Set(noise.p.slice(0, 256)).size, 256);
  assert.ok(Number.isFinite(noise.value1(Math.fround(3.4028234663852886e38))));
  assert.ok(Number.isFinite(noise.value(Math.fround(3.4028234663852886e38), 0)));
  const mf = new MultiFractal({ octaves: 4, rule: 0, useBias: true, bias: 0.2, useGain: true, gain: 0.8 });
  assert.ok(Number.isFinite(mf.value(10, 20)));

  // Deep LAYR tree in environment.js must not overflow stack.
  let deepLayer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)]))));
  for (let i = 0; i < 400; i++) {
    deepLayer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), deepLayer));
  }
  const envPtat = form(
    'PTAT',
    form(
      '0015',
      chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2), i32(0), f32(0), i32(0), cstr('x'), f32(100)])),
      form('TGEN', form('0000', form('EGRP', form('0002')), form('LYRS', deepLayer))),
    ),
  );
  const envm = form('ENVM', form('0000', chunk('TLOK', Buffer.from([1, 0]))));
  const terrain = new Terrain(
    { mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 },
    { unsupported: new Set(), layers: [], bitmaps: new Map(), generate: (x, z, n) => new Float32Array(n * n) },
  );
  assert.equal(
    worldEnvironment({ file: (p) => (p.endsWith('.trn') ? envPtat : envm), environmentTable: () => Buffer.alloc(0) }, 'test', terrain),
    undefined,
  );
  await assert.rejects(() => loadExclusions(async () => detachedUint8(32), 'terrain/a.trn', terrain), /Invalid terrain exclusion/);

  // 600 deterministic random binary payloads across parsers.
  for (let i = 0; i < 600; i++) {
    const len = Math.floor(rng() * 140);
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
    if (rng() < 0.35 && len >= 12) {
      buf.write('FORM', 0, 'latin1');
      buf.writeUInt32BE(len - 8, 4);
      buf.write(rng() < 0.5 ? 'TGEN' : 'OPTN', 8, 'latin1');
    }
    try {
      const tree = iffTree(buf);
      if (tree[0]?.tag === 'TGEN') {
        const g = new Generator(tree[0]);
        const h = g.generate(0, 0, 4, 1);
        assert.equal(h.every(Number.isFinite), true);
      }
    } catch (e) {
      assert.equal(e instanceof TypeError, false);
      assert.equal(e instanceof RangeError, false);
    }
    decodeTga(buf);
    readLocalMachineOptions(buf);
    readInteriorFog(buf);
  }
});
