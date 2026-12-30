import test from 'node:test';
import assert from 'node:assert/strict';

import { Noise, MultiFractal } from '../lib/terrain/fractal.js';
import { iffTree, Generator, decodeTga } from '../lib/terrain/generator.js';
import { waterLots, Terrain, loadTerrain } from '../lib/terrain/index.js';
import {
  parseCfg, readLocalMachineOptions, lodConfig,
  selectChunks, chunkHeights, chunkExtent, chunkMesh,
} from '../lib/terrain/lod.js';
import { loadExclusions } from '../lib/terrain/exclusion.js';
import { loadFlora, clearance } from '../lib/terrain/flora.js';
import { worldEnvironment } from '../lib/terrain/environment.js';
import { loadSurface, environmentShaderMap } from '../lib/terrain/surface.js';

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
const parse = buf => iffTree(buf)[0];
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };
const f32 = v => { const b = Buffer.alloc(4); b.writeFloatLE(v, 0); return b; };
const cstr = s => Buffer.from(s + '\0', 'latin1');
const ihdr = (active = 1) => form('IHDR', form('0001', chunk('DATA', i32(active))));
const makeTgen = (layerKids, extra = []) => parse(form('TGEN', form('0000', ...extra, form('LYRS',
  form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), ...layerKids)),
))));

const protoBefore = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());

test('terrain/fractal: rejects non-finite params and stays finite under overflow/bias/gain extremes', () => {
  const noise = new Noise(42);
  assert.equal(noise.value1(NaN), 0);
  assert.equal(noise.value1(Infinity), 0);
  assert.equal(noise.value(NaN, 0), 0);
  assert.equal(noise.value(0, -Infinity), 0);

  for (const bad of [
    { bias: NaN }, { gain: Infinity }, { frequency: NaN },
    { amplitude: Infinity }, { scaleX: NaN }, { scaleY: -Infinity },
    { offsetX: NaN }, { offsetY: Infinity },
  ]) {
    assert.throws(() => new MultiFractal(bad), /Invalid fractal/);
  }

  for (const opts of [
    { useBias: true, bias: 0 },
    { useBias: true, bias: -1 },
    { useBias: true, bias: 1 },
    { useGain: true, gain: 0 },
    { useGain: true, gain: 1 },
    { useGain: true, gain: 2 },
    { amplitude: 1e30, octaves: 64 },
    { frequency: 1e30, octaves: 64 },
  ]) {
    const mf = new MultiFractal(opts);
    assert.ok(Number.isFinite(mf.value(10, 20)));
    assert.ok(Number.isFinite(mf.value1(10)));
  }
});

test('terrain/lod: readLocalMachineOptions caps recursion, rejects fake buffer objects, drops non-finite FLT', () => {
  let deep = chunk('BOOL', Buffer.from([1, 0x61, 0, 0x62, 0]));
  for (let i = 0; i < 1200; i++) deep = form('OPTN', deep);
  assert.deepEqual(readLocalMachineOptions(deep), {});

  assert.deepEqual(readLocalMachineOptions({ buffer: 'secret' }), {});
  const badFlt = form('OPTN',
    chunk('FLT ', Buffer.concat([f32(NaN), cstr('sec'), cstr('nanKey')])),
    chunk('FLT ', Buffer.concat([f32(Infinity), cstr('sec'), cstr('infKey')])),
    chunk('FLT ', Buffer.concat([f32(1.5), cstr('sec'), cstr('okKey')])),
  );
  assert.deepEqual(readLocalMachineOptions(badFlt), { sec: { okKey: 1.5 } });
  assert.deepEqual(parseCfg('[a]\nb=1', null), { a: { b: '1' } });
});

test('terrain/lod: lodConfig guards NaN/Inf on all numeric fields', () => {
  const cfg = lodConfig({
    ClientTerrain: {
      threshold: NaN,
      highLevelOfDetailThreshold: Infinity,
      heightBiasFactor: -Infinity,
      heightBiasMax: NaN,
    },
    ClientGame: { cameraFarPlane: Infinity },
  });
  assert.equal(cfg.threshold, 4);
  assert.equal(cfg.forceHighThreshold, 4.5);
  assert.equal(cfg.heightBiasFactor, 8);
  assert.equal(cfg.heightBiasMax, 50);
  assert.equal(cfg.cameraFarPlane, 8192);
});

test('terrain/lod: selectChunks/chunkHeights/chunkExtent/chunkMesh reject hang & crash inputs', () => {
  const gen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) };
  const nonPow2 = new Terrain({ mapWidth: 48, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.throws(() => selectChunks(nonPow2, [0, 0, 0]), /quadtree size/);

  const zeroTop = new Terrain({ mapWidth: 4, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.throws(() => selectChunks(zeroTop, [0, 0, 0], { distance2d: false }), /quadtree size/);

  const ok = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, gen);
  assert.throws(() => selectChunks(ok, null), /Invalid LOD query/);
  assert.deepEqual(selectChunks(ok, [NaN, 0, 0]), []);
  assert.ok(selectChunks(ok, [0, 0, 0], { farPlane: NaN }).length > 0);
  assert.ok(selectChunks(ok, [0, 0, 0], { config: lodConfig({ ClientTerrain: { threshold: 0 } }) }).length > 0);

  assert.throws(() => chunkHeights(ok, 0, 0, 0), /Invalid chunk/);
  assert.throws(() => chunkHeights(ok, 0, 0, NaN), /Invalid chunk/);
  assert.throws(() => chunkHeights(ok, 1.5, 0, 1), /Invalid chunk/);
  assert.throws(() => chunkMesh(null, 0, 0, 1), /Invalid terrain/);

  const nanGen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n).fill(NaN) };
  const nanTerrain = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, nanGen);
  assert.deepEqual(chunkExtent(nanTerrain, 0, 0, 1), [0, 0]);
});

test('terrain/generator: iffTree, decodeTga, generate, malformed forms fail closed', () => {
  assert.throws(() => iffTree(null), /Invalid terrain IFF/);
  assert.throws(() => iffTree(Buffer.alloc(4), -1, 4), /Truncated/);
  assert.throws(() => iffTree(Buffer.alloc(4), 0, 99), /Truncated/);

  const tga = new Uint8Array(18 + 4);
  tga[2] = 2; tga[12] = 1; tga[14] = 1; tga[16] = 32;
  const decoded = decodeTga(tga.subarray(0));
  assert.equal(decoded?.width, 1);
  assert.equal(decoded?.height, 1);

  assert.deepEqual(Generator.bitmapNames(parse(form('TGEN', form('0000', form('MGRP'), form('MGRP'))))), []);
  assert.throws(() => new Generator(parse(form('TGEN', form('0000', form('LYRS', form('LAYR', form('0004'))))))), /header/);
  assert.throws(() => new Generator(parse(form('TGEN', form('0000', form('MGRP', form('0000', form('MFAM', chunk('DATA', i32(1))))))))), /fractal family/);

  const empty = new Generator(parse(form('TGEN', form('0000'))));
  for (const n of [0, -1, NaN, 4097]) {
    assert.throws(() => empty.generate(0, 0, n, 1), /Invalid terrain grid/);
  }
  assert.throws(() => empty.generate(NaN, 0, 4, 1), /Invalid terrain grid/);

  // Deeply nested LAYR should throw cleanly instead of overflowing stack.
  let layer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)]))));
  for (let i = 0; i < 140; i++) {
    layer = form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), layer));
  }
  assert.throws(() => new Generator(parse(form('TGEN', form('0000', form('LYRS', layer))))), /layer depth/);
});

test('terrain/generator: boundaries, roads, and AHTR resist empty SGMT, negative fd, and div-by-zero', () => {
  // Empty SGMT used to throw TypeError inside segmentHeight().
  const roadData = Buffer.concat([i32(2), f32(0), f32(0), f32(10), f32(0), f32(4), i32(0), i32(0), f32(0), i32(0), f32(0)]);
  const hdta = form('HDTA', form('0001', chunk('SGMT', Buffer.alloc(0))));
  const road = form('AROA', form('0005', ihdr(1), form('DATA', hdta, chunk('DATA', roadData))));
  const hRoad = new Generator(makeTgen([road])).generate(0, 0, 8, 1);
  assert.ok(hRoad.every(Number.isFinite));

  // Negative Polygon feather distance must not invert/amplify > 1.
  const polyData = Buffer.concat([i32(4), f32(0), f32(0), f32(10), f32(0), f32(10), f32(10), f32(0), f32(10), i32(1), f32(-0.5)]);
  const poly = form('BPOL', form('0005', ihdr(1), chunk('DATA', polyData)));
  const ahcn = form('AHCN', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(0), f32(5)]))));
  const hPoly = new Generator(makeTgen([poly, ahcn])).generate(0.25, 0.25, 4, 1);
  assert.ok(hPoly.every(v => Number.isFinite(v) && v >= 0 && v <= 5));

  // Negative/huge Polyline fd and NaN Circle/Rect boundaries stay finite.
  const lineData = Buffer.concat([i32(2), f32(0), f32(0), f32(10), f32(0), i32(2), f32(2), f32(5)]);
  const line = form('BPLN', form('0001', ihdr(1), chunk('DATA', lineData)));
  const hLine = new Generator(makeTgen([line, ahcn])).generate(0, 0, 6, 1);
  assert.ok(hLine.every(v => Number.isFinite(v) && v >= 0 && v <= 5));

  const nanCircle = form('BCIR', form('0002', ihdr(1), chunk('DATA', Buffer.concat([f32(NaN), f32(0), f32(5), i32(1), f32(NaN)]))));
  const hCircle = new Generator(makeTgen([nanCircle, ahcn])).generate(0, 0, 6, 1);
  assert.ok(hCircle.every(v => v === 0));

  // AHTR with non-finite/boundary fraction stays finite.
  const ahtr = form('AHTR', form('0004', ihdr(1), chunk('DATA', Buffer.concat([f32(1), f32(2)]))));
  assert.ok(new Generator(makeTgen([ahcn, ahtr])).generate(0, 0, 4, 1).every(Number.isFinite));

  // Hostile point count fails closed without iterating.
  const badPoly = form('BPOL', form('0005', ihdr(1), chunk('DATA', i32(-5))));
  assert.throws(() => new Generator(makeTgen([badPoly])), /point count/);
});

test('terrain/index: waterLots handles plain Uint8Array; Terrain validates dimensions and avoids NaN cache poisoning', async () => {
  const data = new Uint8Array(16);
  const wmap = new Uint8Array(0);
  assert.equal(waterLots({ kids: [{ tag: 'DATA', data }, { tag: 'WMAP', data: wmap }] }), undefined);

  const validBuf = Buffer.alloc(16);
  validBuf.writeFloatLE(16, 0); validBuf.writeFloatLE(8, 4);
  validBuf.writeInt32LE(1, 8); validBuf.writeInt32LE(2, 12);
  const lotFn = waterLots({ kids: [{ tag: 'DATA', data: new Uint8Array(validBuf) }, { tag: 'WMAP', data: new Uint8Array([0b11, 0b00]) }] });
  assert.equal(typeof lotFn, 'function');
  assert.equal(lotFn(-1, -1), true);
  assert.equal(lotFn(0, 0), false);

  const gen = { unsupported: new Set(), generate: (x0, z0, n) => new Float32Array(n * n) };
  assert.throws(() => new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 0 }, gen), /Invalid terrain info/);
  assert.throws(() => new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: NaN }, gen), /Invalid terrain info/);
  assert.throws(() => new Terrain({ mapWidth: 64, chunkWidth: 0, tilesPerChunk: 2 }, gen), /Invalid terrain info/);

  let calls = 0;
  const counting = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, {
    unsupported: new Set(),
    generate: (x0, z0, n) => { calls++; return new Float32Array(n * n); },
  });
  assert.ok(Number.isNaN(counting.height(NaN, 0)));
  assert.ok(Number.isNaN(counting.height(Infinity, 0)));
  assert.equal(calls, 0);
  assert.throws(() => counting.chunk(NaN, 0), /Invalid chunk coordinates/);

  await assert.rejects(() => loadTerrain(async () => 'not-bytes', 'terrain/x.trn'), /Missing terrain/);
});

test('terrain/surface: empty shader, negative spline count, and odd-n sync OOB fixed', () => {
  const sgrp = form('SGRP', form('0006', chunk('SFAM', Buffer.concat([i32(1), cstr('g'), cstr('s'), Buffer.from([0, 0, 0]), f32(4), f32(0), i32(1), cstr('empty'), f32(1)]))));
  const ascn = form('ASCN', form('0000', ihdr(1), chunk('DATA', i32(1))));
  const tgenBuf = form('TGEN', form('0000', sgrp, form('LYRS', form('LAYR', form('0004', ihdr(1), chunk('ADTA', Buffer.concat([i32(0), i32(0)])), ascn)))));
  const ptat = form('PTAT', form('0015', chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2), i32(0), f32(0)])), tgenBuf));
  const assets = {
    file: p => p.endsWith('.trn') ? ptat : p === 'shader/empty.sht' ? Buffer.alloc(0) : undefined,
    register: () => 1,
  };
  const terrain = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, new Generator(parse(tgenBuf)));
  const surf = loadSurface(assets, 'terrain/test.trn', terrain);
  assert.equal(surf.at(1, 1), undefined);

  // Negative spline points count must throw Invalid terrain point count (in Generator)
  // and Invalid terrain surface (in surface.spline directly), never rewind r.o.
  const badRoadData = Buffer.concat([i32(-1), f32(0), f32(0), f32(4), i32(1), i32(0), f32(0), i32(0), f32(0)]);
  const badRoad = form('AROA', form('0005', ihdr(1), form('DATA', chunk('DATA', badRoadData))));
  const badTgen = makeTgen([badRoad], [sgrp]);
  assert.throws(() => new Generator(badTgen), /point count/);
  const okRoadData = Buffer.concat([i32(0), f32(4), i32(0), i32(0), f32(0), i32(0), f32(0)]);
  const okRoad = form('AROA', form('0005', ihdr(1), form('DATA', chunk('DATA', okRoadData))));
  const okTgen = makeTgen([okRoad], [sgrp]);
  const okGen = new Generator(okTgen);
  const roadItem = okTgen.kids[0].kids[1].kids[0].kids[0].kids.find(k => k.tag === 'AROA');
  roadItem.kids[0].kids.find(k => k.tag === 'DATA').kids[0].data = badRoadData;
  assert.throws(() => environmentShaderMap(okTgen.kids[0], okGen, 8), /spline points/);

  // Odd n=6 in environmentShaderMap must not read past map length and clobber row 4.
  const fshd = form('FSHD', form('0000', ihdr(1), chunk('DATA', i32(1))));
  const aenv = form('AENV', form('0000', ihdr(1), chunk('DATA', Buffer.concat([i32(1), i32(0), f32(0)]))));
  const oddTgen = makeTgen([fshd, aenv], [sgrp]);
  const oddGen = new Generator(oddTgen);
  const map = environmentShaderMap(oddTgen.kids[0], oddGen, 6);
  map.fill(1);
  oddGen.layers[0].affectors.push({ affect() {} });
  oddGen.generate(0, 0, 6, 1);
  assert.equal(map[26], 1);
});

test('terrain/flora, environment, exclusion: malformed headers fail with domain errors and huge radius blocked', async () => {
  // Huge clearFloraRadius overflows r*r to Infinity and must not wipe the planet.
  const floraAssets = {
    file(name) {
      if (name === 'object/huge.iff') {
        const param = Buffer.concat([Buffer.from('clearFloraRadius\0\x01 ', 'latin1'), f32(1e30)]);
        return form('SHOT', form('0001', chunk('XXXX', param)));
      }
    },
  };
  const clear = clearance(floraAssets)([{ template: 'object/huge.iff', position: [0, 0, 0] }]);
  assert.equal(clear(1e10, 0, 1e10), false);

  const ptatShortHeader = form('PTAT', form('0015',
    chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2), i32(0), f32(0), i32(0), cstr('x'), f32(0), f32(0), f32(0), f32(1)])),
    form('TGEN', form('0000', form('FGRP', form('0008')))),
    form('PFPM', form('0000', chunk('CNTL', f32(1))), form('PIMP', form('0000', chunk('CNTL', Buffer.alloc(16)), chunk('DATA', Buffer.alloc(1))))),
    form('PIMP', form('0000', chunk('CNTL', Buffer.alloc(4)), chunk('DATA', Buffer.alloc(1)))),
  ));
  const terrain = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2 }, { unsupported: new Set(), layers: [{}], generate: (x, z, n) => new Float32Array(n * n) });
  await assert.rejects(() => loadFlora(async () => ptatShortHeader, 'terrain/t.trn', terrain), /Invalid collidable flora header/);

  const ptatShortCntl = form('PTAT', form('0015',
    chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2), i32(0), f32(0), f32(0), cstr('x'), f32(0), f32(0), f32(0), f32(0), f32(1)])),
    form('TGEN', form('0000', form('FGRP', form('0008')))),
    form('PFPM', form('0000', chunk('CNTL', f32(1))), form('PIMP', form('0000', chunk('CNTL', Buffer.alloc(16)), chunk('DATA', Buffer.alloc(1))))),
    form('PIMP', form('0000', chunk('CNTL', Buffer.alloc(4)), chunk('DATA', Buffer.alloc(1)))),
  ));
  await assert.rejects(() => loadFlora(async () => ptatShortCntl, 'terrain/t.trn', terrain), /Invalid collidable flora PIMP/);

  const ptatBadLayr = form('PTAT', form('0015',
    chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2)])),
    form('TGEN', form('0000', form('LYRS', form('LAYR', form('0004'))))),
  ));
  await assert.rejects(() => loadExclusions(async () => ptatBadLayr, 'terrain/t.trn', terrain), /Invalid terrain exclusion IHDR/);

  const envPtat = form('PTAT', form('0015',
    chunk('DATA', Buffer.concat([cstr('x'), f32(64), f32(8), i32(2), i32(0), f32(0), i32(0), cstr('x'), f32(100)])),
    form('TGEN', form('0000', form('EGRP', form('0002')), form('LYRS'))),
  ));
  const envm = form('ENVM', form('0000', chunk('TLOK', Buffer.from([1, 0]))));
  assert.equal(worldEnvironment({
    file: p => p.endsWith('.trn') ? envPtat : envm,
    environmentTable: () => Buffer.alloc(0),
  }, 'test', terrain), undefined);
});

test('Object.prototype remains clean after all adversarial terrain tests', () => {
  assert.equal(JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort()), protoBefore);
});
