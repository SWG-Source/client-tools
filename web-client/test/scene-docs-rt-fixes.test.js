import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as THREE from 'three';
import { decodeDDS } from '../public/dds.js';
import { textureCache } from '../public/materials.js';
import { VisualAssets } from '../lib/visual-assets.js';
import { Terrain } from '../lib/terrain/index.js';
import { lodConfig, selectChunks, chunkMesh } from '../lib/terrain/lod.js';

function makeDds(width, height, size, type = 'DXT1') {
  const b = Buffer.alloc(128 + size);
  b.write('DDS ');
  b.writeUInt32LE(124, 4);
  b.writeUInt32LE(height, 12);
  b.writeUInt32LE(width, 16);
  b.writeUInt32LE(1, 28);
  b.writeUInt32LE(32, 76);
  if (type.startsWith('DXT')) {
    b.writeUInt32LE(4, 80);
    b.write(type, 84);
  } else {
    b.writeUInt32LE(8, 8);
    b.writeUInt32LE(4 * width, 20);
    b.writeUInt32LE(65, 80);
    b.writeUInt32LE(32, 88);
    b.writeUInt32LE(0xff0000, 92);
    b.writeUInt32LE(0xff00, 96);
    b.writeUInt32LE(0xff, 100);
    b.writeUInt32LE(0xff000000, 104);
  }
  return b;
}

test('RT-14-26: DXT1 and DXT5 palette interpolation rounds instead of truncating', () => {
  // DXT1 opaque: c0 = 0xf800 (R=255), c1 = 0x0800 (R=8) => a > b, c2 = round((2*255+8)/3) = 173, c3 = round((255+2*8)/3) = 90
  const bc1 = makeDds(4, 4, 8, 'DXT1');
  bc1.writeUInt16LE(0xf800, 128);
  bc1.writeUInt16LE(0x0800, 130);
  // pixel 0 -> index 2, pixel 1 -> index 3
  bc1.writeUInt32LE(2 | (3 << 2), 132);
  const px1 = decodeDDS(bc1).pixels;
  assert.equal(px1[0], Math.round((2 * 255 + 8) / 3)); // 173 (not 172)
  assert.equal(px1[4], Math.round((255 + 2 * 8) / 3)); // 90

  // DXT5 8-alpha ramp: u=255, v=0 => alpha[2] = round(6*255/7) = 219 (not 218)
  const bc3 = makeDds(4, 4, 16, 'DXT5');
  bc3[128] = 255;
  bc3[129] = 0;
  // pixel 0 -> alpha index 2, pixel 1 -> alpha index 3
  bc3.writeUInt16LE(2 | (3 << 3), 130);
  const px5 = decodeDDS(bc3).pixels;
  assert.equal(px5[3], Math.round((6 * 255) / 7)); // 219 (not 218)
  assert.equal(px5[7], Math.round((5 * 255) / 7)); // 182
});

test('RT-14-13: textureCache does not permanently cache transient load rejections', async () => {
  const valid = makeDds(2, 2, 16, 'BGRA');
  let calls = 0;
  const cache = textureCache(
    THREE,
    async () => {
      calls += 1;
      if (calls === 1) throw Error('transient network failure');
      return valid;
    },
  );
  assert.equal(await cache.texture('retry-key', 1), null);
  const recovered = await cache.texture('retry-key', 1);
  assert.ok(recovered?.isDataTexture);
  assert.equal(calls, 2);

  // CubeMap retries after transient failure as well
  let cubeCalls = 0;
  const cubeCache = textureCache(
    THREE,
    async () => {
      cubeCalls += 1;
      throw Error('cube transient failure');
    },
  );
  assert.equal(await cubeCache.stockEnvironment('retry-cube', 1), null);
  assert.equal(await cubeCache.stockEnvironment('retry-cube', 1), null);
  assert.equal(cubeCalls, 2);

  cache.dispose();
  cubeCache.dispose();
});

test('RT-25-08: viewport.js attaches catch handlers to aborted model promises', () => {
  const src = readFileSync(new URL('../public/viewport.js', import.meta.url), 'utf8');
  const bareThens = src.match(/value\.then\(source=>dispose\(source\?\.group\)\)(?!\.catch)/g) ?? [];
  assert.equal(bareThens.length, 0);
  const caughtThens = src.match(/value\.then\(source=>dispose\(source\?\.group\)\)\.catch\(\(\)=>\{\}\)/g) ?? [];
  assert.equal(caughtThens.length, 1);
});

test('RT-25-09: VisualAssets.prepare() closes worker and returns reader issue on timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const assets = new VisualAssets(undefined, '', 'historical');
  let closed = 0;
  const origClose = assets.close.bind(assets);
  assets.close = () => {
    closed += 1;
    return origClose();
  };
  assets.verifyInstallation = () => ({ model: 'a'.repeat(24), count: 1, archives: 1 });
  assets.resource = () => new Promise(() => {});

  const pending = assets.prepare();
  t.mock.timers.tick(20000);
  const report = await pending;
  assert.deepEqual(report, { issue: 'reader' });
  assert.equal(closed, 1);

  // Normal path preserves ERR_BUFFER_TOO_LARGE rejection
  const bomb = new VisualAssets(undefined, '', 'historical');
  bomb.verifyInstallation = () => ({ model: 'b'.repeat(24), count: 1, archives: 1 });
  bomb.resource = async () => ({ bytes: gzipSync(Buffer.alloc(17 * 1024 * 1024, 0x41)) });
  await assert.rejects(() => bomb.prepare(), { code: 'ERR_BUFFER_TOO_LARGE' });
});

test('RT-25-14: lod.js caps tilesPerChunk <= 1024 in chunkMesh and avoids int32 wrap on height bias', () => {
  assert.throws(
    () => chunkMesh({ info: { tilesPerChunk: 1025 } }, 0, 0, 1, [false, false, false, false]),
    /Invalid terrain/,
  );

  // Huge elevation span that would overflow signed 32-bit int under `| 0`
  const generator = {
    unsupported: [],
    generate(_x0, _z0, n) {
      return new Float32Array(n * n);
    },
  };
  const terrain = new Terrain({ mapWidth: 64, chunkWidth: 8, tilesPerChunk: 2, useGlobalWater: false, waterHeight: 0 }, generator);
  const nodeY = new Map();
  for (let size = 1; size <= 8; size *= 2) {
    for (let z = -4; z < 4; z += size) {
      for (let x = -4; x < 4; x += size) {
        nodeY.set(`${size},${x},${z}`, [0, 1e12]);
      }
    }
  }
  const cfg = {
    ...lodConfig(),
    useHeightBias: true,
    heightBiasFactor: 8,
    heightBiasMax: 50,
    threshold: 1,
    forceHighThreshold: 0,
  };
  const withBias = selectChunks(terrain, [0, 0, 0], { config: cfg, nodeY });
  const withoutBias = selectChunks(terrain, [0, 0, 0], { config: { ...cfg, useHeightBias: false }, nodeY });
  // Height bias must never decrease detail (fewer chunks) due to int32 wrap
  assert.ok(withBias.length >= withoutBias.length);
});

test('RT-30-04: the parity route checks session, request rate and input keys', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const route = server.split("if (req.url === '/api/parity') {")[1].split("\n      }")[0];
  assert.match(route, /req.method !== 'GET' && req.method !== 'POST'/);
  assert.match(route, /req.headers\['x-world-session'\]/);
  assert.match(route, /json\(429, \{ error: 'busy' \}\)/);
  assert.match(route, /hasForbiddenParityKey\(data\)/);
});
