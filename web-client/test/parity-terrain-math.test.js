import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ORIGIN_OFFSET,
  DEFAULT_SPHERE_PAD,
  TILE_FAN_OFFSETS,
  computeTileVertexNormals,
  computeChunkBoundingBox,
  blendTerrainLayers,
  selectLodTransitionMorph,
  morphVertexHeight,
  tileFanTriangleIndices,
  sampleTileFanHeight,
} from '../lib/parity/terrain-math.js';

function makePlaneHeights(poles, d, slopeX, slopeZ, base = 0) {
  const h = new Float32Array(poles * poles);
  for (let z = 0; z < poles; z += 1) {
    for (let x = 0; x < poles; x += 1) {
      h[z * poles + x] = Math.fround(base + slopeX * x * d + slopeZ * z * d);
    }
  }
  return h;
}

// ---------------------------------------------------------------------
// 1. computeTileVertexNormals
// ---------------------------------------------------------------------

test('computeTileVertexNormals matches analytical plane normals in both default and fanNormal modes', () => {
  const tiles = 4;
  const poles = 2 * tiles + 4; // 12
  const d = 2;

  // Flat plane -> every pole normal is (0, 1, 0)
  const flat = makePlaneHeights(poles, d, 0, 0, 12.5);
  const nFlat = computeTileVertexNormals(flat, { poles, distanceBetweenPoles: d });
  assert.equal(nFlat.length, poles * poles * 3);
  for (let i = 0; i < poles * poles; i += 1) {
    assert.ok(Math.abs(nFlat[3 * i]) < 1e-6);
    assert.ok(Math.abs(nFlat[3 * i + 1] - 1) < 1e-6);
    assert.ok(Math.abs(nFlat[3 * i + 2]) < 1e-6);
  }

  // Tilted plane h = x + 0.5*z -> analytical normal proportional to (-1, 1, -0.5)
  const tilted = makePlaneHeights(poles, d, 1, 0.5);
  const invLen = 1 / Math.hypot(-1, 1, -0.5);
  const expX = -1 * invLen;
  const expY = 1 * invLen;
  const expZ = -0.5 * invLen;

  const nLegacy = computeTileVertexNormals(tilted, {
    poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    originOffset: DEFAULT_ORIGIN_OFFSET,
    useFanNormals: false,
    stripPad: true,
  });
  const nFan = computeTileVertexNormals(tilted, {
    poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    originOffset: DEFAULT_ORIGIN_OFFSET,
    useFanNormals: true,
    stripPad: true,
  });

  const active = 2 * tiles + 1;
  assert.equal(nLegacy.length, active * active * 3);
  assert.equal(nFan.length, active * active * 3);

  for (let i = 0; i < active * active; i += 1) {
    assert.ok(Math.abs(nLegacy[3 * i] - expX) < 1e-5);
    assert.ok(Math.abs(nLegacy[3 * i + 1] - expY) < 1e-5);
    assert.ok(Math.abs(nLegacy[3 * i + 2] - expZ) < 1e-5);
    assert.ok(Math.abs(nFan[3 * i] - expX) < 1e-5);
    assert.ok(Math.abs(nFan[3 * i + 1] - expY) < 1e-5);
    assert.ok(Math.abs(nFan[3 * i + 2] - expZ) < 1e-5);
  }
});

test('computeTileVertexNormals uses 2-pole pad seamlessly and fanNormal preserves perimeter', () => {
  const tiles = 2;
  const poles = 2 * tiles + 4; // 8
  const d = 1;
  const h = new Float32Array(poles * poles);
  // Raise a ridge in the pad outside the active tile [2..6]
  for (let z = 0; z < poles; z += 1) h[z * poles + 1] = 20;
  // Add a central bump at active pole (4, 4)
  h[4 * poles + 4] = 10;

  const nLegacy = computeTileVertexNormals(h, {
    poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    useFanNormals: false,
  });
  const nFan = computeTileVertexNormals(h, {
    poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    useFanNormals: true,
  });

  // Perimeter pole (2, 4) must be influenced by pad pole (1, 4) = 20 (nx > 0 points toward +X)
  const perimIdx = (4 * poles + 2) * 3;
  assert.ok(nLegacy[perimIdx] > 0.5, 'pad pole must influence perimeter normal');
  // fanNormal must leave perimeter poles identical to legacy fallback
  assert.equal(nFan[perimIdx], nLegacy[perimIdx]);
  assert.equal(nFan[perimIdx + 1], nLegacy[perimIdx + 1]);
  assert.equal(nFan[perimIdx + 2], nLegacy[perimIdx + 2]);

  // All returned normals are unit length
  for (let i = 0; i < poles * poles; i += 1) {
    const mag = Math.hypot(nFan[3 * i], nFan[3 * i + 1], nFan[3 * i + 2]);
    assert.ok(Math.abs(mag - 1) < 1e-5);
  }

  // Input validation
  assert.throws(() => computeTileVertexNormals(h, { poles, distanceBetweenPoles: 0 }), RangeError);
  assert.throws(() => computeTileVertexNormals(h.subarray(0, 10), { poles, distanceBetweenPoles: 1 }), RangeError);
});

// ---------------------------------------------------------------------
// 2. computeChunkBoundingBox
// ---------------------------------------------------------------------

test('computeChunkBoundingBox excludes 2-pole pad and includes +0.001f sphere pad', () => {
  const tiles = 2;
  const poles = 2 * tiles + 4; // 8
  const h = new Float32Array(poles * poles).fill(5);

  // Poison the pad poles with extreme values — they MUST NOT leak into the box!
  h[0] = -9999;
  h[poles - 1] = 9999;
  h[(poles - 1) * poles] = 5000;
  h[poles * poles - 1] = -5000;
  // Set active extrema inside [2..6]
  h[2 * poles + 2] = -3;
  h[6 * poles + 6] = 17;

  const box = computeChunkBoundingBox(h, {
    tilesPerChunk: tiles,
    chunkWidth: 32,
    originX: 64,
    originZ: -128,
  });
  assert.deepEqual(box.min, [64, -3, -128]);
  assert.deepEqual(box.max, [96, 17, -96]);
  assert.deepEqual(box.center, [80, 7, -112]);
  const expectedRadius = Math.fround(Math.fround(Math.hypot(16, 10, 16)) + DEFAULT_SPHERE_PAD);
  assert.equal(box.radius, expectedRadius);
  assert.deepEqual(box.sphere, { center: [80, 7, -112], radius: expectedRadius });
  assert.deepEqual(box.activePoleSpan, [2, 6]);

  // Non-finite value inside active span throws RangeError
  h[4 * poles + 4] = NaN;
  assert.throws(
    () => computeChunkBoundingBox(h, { tilesPerChunk: tiles, chunkWidth: 32 }),
    RangeError,
  );
});

// ---------------------------------------------------------------------
// 3. blendTerrainLayers
// ---------------------------------------------------------------------

test('blendTerrainLayers normalizes weights deterministically, handles zero-weight and top-K splat reduction', () => {
  const res = blendTerrainLayers([
    { id: 'rock', weight: 1, color: [0.5, 0.5, 0.5] },
    { id: 'sand', weight: 3, color: [1, 0.8, 0.4] },
    { id: 'zero', weight: 0, color: [1, 0, 0] },
    { id: 'grass', weight: 2, color: [0.2, 0.8, 0.2] },
    { id: 'snow', weight: 2, color: [1, 1, 1] },
    { id: 'mud', weight: 0.5, color: [0.3, 0.2, 0.1] },
  ], { maxLayers: 4 });

  assert.equal(res.layers.length, 4);
  assert.equal(res.droppedCount, 1); // 'mud' dropped (zero was ignored first)
  assert.equal(res.normalizedSum, 1);
  // Deterministic order: sand(3), grass(2), snow(2) (lex before snow), rock(1)
  assert.deepEqual(res.layers.map((l) => l.id), ['sand', 'grass', 'snow', 'rock']);
  assert.ok(Math.abs(res.layers[0].weight - 3 / 8) < 1e-6);
  assert.ok(res.blendedColor.every(Number.isFinite));

  // Reversed input order must yield identical result
  const resRev = blendTerrainLayers([
    { id: 'mud', weight: 0.5, color: [0.3, 0.2, 0.1] },
    { id: 'snow', weight: 2, color: [1, 1, 1] },
    { id: 'grass', weight: 2, color: [0.2, 0.8, 0.2] },
    { id: 'zero', weight: 0, color: [1, 0, 0] },
    { id: 'sand', weight: 3, color: [1, 0.8, 0.4] },
    { id: 'rock', weight: 1, color: [0.5, 0.5, 0.5] },
  ], { maxLayers: 4 });
  assert.deepEqual(resRev, res);

  // Zero-weight guard
  const empty = blendTerrainLayers([{ id: 'a', weight: 0 }, { id: 'b', weight: 0 }]);
  assert.equal(empty.layers.length, 0);
  assert.equal(empty.normalizedSum, 0);
  assert.deepEqual(empty.blendedColor, [0, 0, 0, 0]);

  // Fallback when all weights are zero
  const withFallback = blendTerrainLayers([{ id: 'a', weight: 0 }], {
    fallbackLayer: { id: 'base', color: [0.2, 0.3, 0.4, 1] },
  });
  assert.equal(withFallback.layers[0].id, 'base');
  assert.equal(withFallback.layers[0].weight, 1);

  // Negative weights rejected by default, clamped when opted in
  assert.throws(() => blendTerrainLayers([{ id: 'bad', weight: -1 }]), RangeError);
  const clamped = blendTerrainLayers(
    [{ id: 'bad', weight: -1 }, { id: 'good', weight: 2 }],
    { clampNegative: true },
  );
  assert.deepEqual(clamped.layers.map((l) => l.id), ['good']);
  assert.equal(clamped.layers[0].weight, 1);
});

// ---------------------------------------------------------------------
// 4. selectLodTransitionMorph
// ---------------------------------------------------------------------

test('selectLodTransitionMorph uses discrete Classic LOD steps throughout the transition range', () => {
  const snap = { profile: 'historical', enabled: false, morph: 0, rawT: 0 };
  for (const distance of [400, 500, 625, 750, 1000, 1200]) {
    assert.deepEqual(selectLodTransitionMorph(distance, 500, 1000), snap);
    assert.deepEqual(selectLodTransitionMorph(distance, 500, 1000, {
      profile: 'historical', curve: 'linear',
    }), snap);
  }

  assert.equal(morphVertexHeight(10, 20, 0), 10);
  assert.equal(morphVertexHeight(10, 20, 0.5), 15);
  assert.equal(morphVertexHeight(10, 20, 1), 20);

  // Validation
  assert.throws(() => selectLodTransitionMorph(100, 500, 500), RangeError);
  assert.throws(() => selectLodTransitionMorph(-1, 0, 10), RangeError);
  assert.throws(() => selectLodTransitionMorph(5, 0, 10, { profile: 'custom' }), RangeError);
  assert.throws(() => selectLodTransitionMorph(5, 0, 10, { curve: 'unknown' }), RangeError);
});

// ---------------------------------------------------------------------
// 5. tileFanTriangleIndices & exact barycentric consistency across all 8 octants
// ---------------------------------------------------------------------

test('tileFanTriangleIndices matches Terrain.height barycentric planes across all 8 octants', () => {
  const local = tileFanTriangleIndices();
  assert.equal(local.length, 24);

  const tiles = 2;
  const originOffset = DEFAULT_ORIGIN_OFFSET;
  const poles = 2 * tiles + 4; // 8
  const h = new Float32Array(poles * poles);
  // Populate distinct non-planar heights so every triangle plane is unique
  for (let z = 0; z < poles; z += 1) {
    for (let x = 0; x < poles; x += 1) {
      h[z * poles + x] = Math.fround(
        Math.sin(x * 1.13 + z * 0.71) * 8 + Math.cos(x * 0.43 - z * 1.37) * 5 + x * 0.6 - z * 0.4,
      );
    }
  }

  // Test every tile in the chunk using mapped grid indices
  for (let tz = 0; tz < tiles; tz += 1) {
    for (let tx = 0; tx < tiles; tx += 1) {
      const idx = tileFanTriangleIndices(tx, tz, poles, { originOffset });
      assert.equal(idx.length, 24);

      const baseX = originOffset + 2 * tx;
      const baseZ = originOffset + 2 * tz;
      const triangles = [];
      for (let t = 0; t < 8; t += 1) {
        const i0 = idx[3 * t];
        const i1 = idx[3 * t + 1];
        const i2 = idx[3 * t + 2];
        const coord = (pi) => [(pi % poles) - (baseX + 1), Math.floor(pi / poles) - (baseZ + 1), h[pi]];
        triangles.push([coord(i0), coord(i1), coord(i2)]);
      }

      // Sample points strictly inside each of the 8 octants
      const probes = [
        [-0.7, 0.25], // W-NW
        [-0.25, 0.7], // NW-N
        [0.25, 0.7],  // N-NE
        [0.7, 0.25],  // NE-E
        [0.7, -0.25], // E-SE
        [0.25, -0.7], // SE-S
        [-0.25, -0.7],// S-SW
        [-0.7, -0.25],// SW-W
      ];

      for (let o = 0; o < probes.length; o += 1) {
        const [u, v] = probes[o];
        const refY = sampleTileFanHeight(h, poles, tx, tz, u, v, originOffset);

        // Compute barycentric interpolation inside the corresponding fan triangle [o]
        const [p0, p1, p2] = triangles[o];
        const d1u = p1[0] - p0[0];
        const d1v = p1[1] - p0[1];
        const d2u = p2[0] - p0[0];
        const d2v = p2[1] - p0[1];
        const det = d1u * d2v - d2u * d1v;
        assert.notEqual(det, 0);
        const w1 = ((u - p0[0]) * d2v - d2u * (v - p0[1])) / det;
        const w2 = (d1u * (v - p0[1]) - (u - p0[0]) * d1v) / det;
        const w0 = 1 - w1 - w2;
        assert.ok(w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6, `probe (${u},${v}) outside triangle ${o}`);
        const triY = w0 * p0[2] + w1 * p1[2] + w2 * p2[2];
        assert.ok(Math.abs(triY - refY) < 1e-5, `tile (${tx},${tz}) octant ${o}: triY=${triY} vs refY=${refY}`);
      }
    }
  }

  assert.equal(TILE_FAN_OFFSETS.length, 9);
  assert.throws(() => tileFanTriangleIndices(2, 0, poles, { originOffset: 2 }), RangeError);
});

test('computeTileVertexNormals fanNormal parity uses chunk-local coordinates for odd originOffset', () => {
  const tiles = 2;
  const d = 1;
  // Build identical interior tile heights under even (originOffset=2) and odd (originOffset=1) pads.
  const active = 2 * tiles + 1; // 5
  const hActive = new Float32Array(active * active);
  hActive[0 * active + 0] = 6; // diagonal pole contributes only to 8-triangle fan parity
  hActive[2 * active + 2] = 0;
  hActive[4 * active + 4] = -4;
  hActive[1 * active + 2] = 2;
  hActive[2 * active + 1] = -1;

  const makePadded = (originOffset) => {
    const poles = active + originOffset + 2;
    const grid = new Float32Array(poles * poles);
    for (let j = 0; j < active; j += 1) {
      for (let i = 0; i < active; i += 1) {
        grid[(j + originOffset) * poles + (i + originOffset)] = hActive[j * active + i];
      }
    }
    return { grid, poles };
  };

  const even = makePadded(2);
  const odd = makePadded(1);
  const nEven = computeTileVertexNormals(even.grid, {
    poles: even.poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    originOffset: 2,
    useFanNormals: true,
    stripPad: true,
  });
  const nOdd = computeTileVertexNormals(odd.grid, {
    poles: odd.poles,
    distanceBetweenPoles: d,
    tilesPerChunk: tiles,
    originOffset: 1,
    useFanNormals: true,
    stripPad: true,
  });

  // Interior pole (local 1,1) must match identically between even and odd originOffset.
  const idx = (1 * active + 1) * 3;
  assert.ok(Math.abs(nOdd[idx] - nEven[idx]) < 1e-6);
  assert.ok(Math.abs(nOdd[idx + 1] - nEven[idx + 1]) < 1e-6);
  assert.ok(Math.abs(nOdd[idx + 2] - nEven[idx + 2]) < 1e-6);
});
