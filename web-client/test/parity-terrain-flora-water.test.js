import test from 'node:test';
import assert from 'node:assert/strict';
import {
  swgChunkIndex,
  evaluateWaterSurfaceAt,
  DeterministicFloraSeeder,
  computeChunkEdgeSlope,
  diffWorldSnapshots,
  WorldSnapshotDiff,
} from '../lib/parity/terrain-flora-water.js';

// ---------------------------------------------------------------------
// 1. Water surface evaluation
// ---------------------------------------------------------------------

test('swgChunkIndex matches negative coordinate step-down parity', () => {
  assert.equal(swgChunkIndex(0, 64), 0);
  assert.equal(swgChunkIndex(63.9, 64), 0);
  assert.equal(swgChunkIndex(64, 64), 1);
  assert.equal(swgChunkIndex(-0.1, 64), -1);
  assert.equal(swgChunkIndex(-64.1, 64), -2);
});

test('evaluateWaterSurfaceAt combines WMAP lot bits, global water, and local overrides', () => {
  // Baked WMAP descriptor: 2 bytes stride x 4 rows, half = 2
  const bits = new Uint8Array(8);
  // Mark lot (cx=0, cz=0) -> x=2, z=2 -> byte 2*2 + 0 = 4, bit 2
  bits[4] |= 1 << 2;
  const baked = { bits, stride: 2, rows: 4, half: 2 };

  // Global water, strict baked lot enabled
  const wet = evaluateWaterSurfaceAt(10, 10, -2.0, {
    chunkWidth: 64,
    bakedWaterLot: baked,
    useGlobalWater: true,
    globalWaterHeight: 0,
    requireBakedLotForGlobal: true,
    swimThreshold: 1.25,
  });
  assert.equal(wet.hasWater, true);
  assert.equal(wet.bakedWet, true);
  assert.equal(wet.source, 'global');
  assert.equal(wet.depth, 2);
  assert.equal(wet.submerged, true);
  assert.equal(wet.swimming, true);

  const dryLot = evaluateWaterSurfaceAt(70, 10, -2.0, {
    chunkWidth: 64,
    bakedWaterLot: baked,
    useGlobalWater: true,
    globalWaterHeight: 0,
    requireBakedLotForGlobal: true,
  });
  assert.equal(dryLot.hasWater, false);
  assert.equal(dryLot.bakedWet, false);
  assert.equal(dryLot.submerged, false);

  // Local water table overrides global when higher, respects transparency filter
  const localWaters = [
    { height: 5, rect: [0, 0, 50, 50], waterType: 'river', transparent: true },
    { height: 12, circle: { x: 10, z: 10, radius: 15 }, waterType: 'lava', transparent: false },
  ];
  const lavaHit = evaluateWaterSurfaceAt(10, 10, 4, {
    useGlobalWater: true,
    globalWaterHeight: 0,
    localWaters,
  });
  assert.equal(lavaHit.source, 'local');
  assert.equal(lavaHit.waterType, 'lava');
  assert.equal(lavaHit.waterHeight, 12);
  assert.equal(lavaHit.depth, 8);

  const transparentOnly = evaluateWaterSurfaceAt(10, 10, 4, {
    useGlobalWater: true,
    globalWaterHeight: 0,
    localWaters,
    ignoreNonTransparentWater: true,
  });
  assert.equal(transparentOnly.waterType, 'river');
  assert.equal(transparentOnly.waterHeight, 5);
  assert.equal(transparentOnly.depth, 1);
  assert.equal(transparentOnly.swimming, false); // depth 1 < swimThreshold 1.25

  // Dry land above water
  const above = evaluateWaterSurfaceAt(10, 10, 10, {
    useGlobalWater: true,
    globalWaterHeight: 0,
  });
  assert.equal(above.hasWater, true);
  assert.equal(above.depth, 0);
  assert.equal(above.submerged, false);
  assert.equal(above.swimming, false);
});

// ---------------------------------------------------------------------
// 2. DeterministicFloraSeeder
// ---------------------------------------------------------------------

test('DeterministicFloraSeeder is reproducible and filters by exclusion, slope, elevation, and water', () => {
  const hist = new DeterministicFloraSeeder({ profile: 'historical', densityMultiplier: 3 });
  assert.equal(hist.profile, 'historical');
  assert.equal(hist.densityMultiplier, 1);

  const families = [
    { id: 'grass', weight: 3, minScale: 0.8, maxScale: 1.2 },
    { id: 'bush', weight: 1, minScale: 1.0, maxScale: 1.5 },
  ];
  const input = {
    cx: 2,
    cz: -3,
    chunkWidth: 64,
    worldSeed: 42,
    baseCount: 40,
    border: 2,
    families,
    minSlope: 0,
    maxSlope: 0.5,
    minElevation: 0,
    maxElevation: 50,
    maxWaterDepth: 0,
    allowSubmerged: false,
    exclusionMask: (x) => x < 140,
  };
  const sampler = {
    height: (x, z) => (z < -175 ? -5 : 10),
    slope: (x) => (x > 180 ? 0.9 : 0.2),
    water: (x, z, y) => ({ depth: y < 0 ? -y : 0, submerged: y < 0 }),
  };

  const a = hist.seedChunk(input, sampler);
  const b = hist.seedChunk(input, sampler);
  assert.deepEqual(a, b);
  assert.equal(a.candidateCount, 40);
  assert.ok(a.instances.length > 0);
  assert.ok(a.rejected.excluded > 0);
  assert.ok(a.rejected.elevation > 0);
  assert.ok(a.rejected.slope > 0);

  for (const inst of a.instances) {
    assert.ok(inst.position[0] >= 140 && inst.position[0] <= 180);
    assert.equal(inst.position[1], 10);
    assert.ok(inst.position[2] >= -175);
    assert.ok(inst.yaw >= 0 && inst.yaw < 2 * Math.PI);
  }

  assert.deepEqual(new DeterministicFloraSeeder().seedChunk(input, sampler), a);
  assert.equal(a.profile, 'historical');
  assert.equal(a.densityMultiplier, 1);
  assert.equal(new DeterministicFloraSeeder({ maxInstances: 12 }).seedChunk(input, sampler).candidateCount, 12);
  assert.throws(() => new DeterministicFloraSeeder({ densityMultiplier: NaN }), RangeError);
  assert.throws(() => new DeterministicFloraSeeder({ profile: 'ultra' }), RangeError);
});

// ---------------------------------------------------------------------
// 3. computeChunkEdgeSlope
// ---------------------------------------------------------------------

test('computeChunkEdgeSlope measures axial and diagonal fan slopes without pad leakage', () => {
  const tiles = 2;
  const poles = 2 * tiles + 4; // 8
  const flat = new Float32Array(poles * poles).fill(10);
  // Poison pad with cliff — must be ignored
  flat[0] = 9999;

  const flatRes = computeChunkEdgeSlope(flat, { tilesPerChunk: tiles, chunkWidth: 32 });
  assert.equal(flatRes.maxGrade, 0);
  assert.equal(flatRes.maxRadians, 0);
  assert.equal(flatRes.walkable, true);

  // Set a 45-degree step across one axial edge (spacing d = 32/2*0.5 = 8m)
  const cliff = new Float32Array(poles * poles).fill(0);
  cliff[4 * poles + 5] = 8; // dy=8 over run=8 -> grade=1, 45 deg
  const cliffRes = computeChunkEdgeSlope(cliff, {
    tilesPerChunk: tiles,
    chunkWidth: 32,
    maxWalkableRadians: 0.7, // ~40 deg
  });
  assert.equal(cliffRes.maxGrade, 1);
  assert.ok(Math.abs(cliffRes.maxDegrees - 45) < 1e-5);
  assert.equal(cliffRes.walkable, false);
  assert.equal(cliffRes.maxEdge.dy, 8);
  assert.equal(cliffRes.maxEdge.run, 8);
});

// ---------------------------------------------------------------------
// 4. WorldSnapshotDiff
// ---------------------------------------------------------------------

test('WorldSnapshotDiff computes deterministic add/remove/move diffs including BigInt ids', () => {
  const before = [
    { id: 1, parent: 0, cell: 0, template: 'a.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1], radius: 5 },
    { id: 2, parent: 0, cell: 0, template: 'b.iff', position: [10, 0, 10], rotation: [0, 0, 0, 1], radius: 2 },
    { id: 3, parent: 0, cell: 0, template: 'c.iff', position: [20, 0, 20], rotation: [0, 0, 0, 1], radius: 1 },
    { id: -30000n, parent: 0, cell: 0, template: 'd.iff', position: [5, 0, 5], rotation: [0, 0, 0, 1], radius: 3 },
  ];
  const after = [
    { id: 1, parent: 0, cell: 0, template: 'a.iff', position: [0, 0, 0], rotation: [0, 0, 0, 1], radius: 5 },
    { id: 2, parent: 0, cell: 0, template: 'b.iff', position: [13, 0, 14], rotation: [0, 0, 0, 1], radius: 2 },
    { id: 4, parent: 0, cell: 0, template: 'e.iff', position: [30, 0, 30], rotation: [0, 0, 0, 1], radius: 4 },
    // Quaternion double-cover (-q === q) must NOT report false rotation change
    { id: -30000n, parent: 0, cell: 0, template: 'd.iff', position: [5, 0, 5], rotation: [0, 0, 0, -1], radius: 3 },
  ];

  const diff = new WorldSnapshotDiff(before, after);
  assert.equal(diff.hasChanges, true);
  assert.deepEqual(diff.summary(), {
    added: 1,
    removed: 1,
    moved: 1,
    unchanged: 2,
    hasChanges: true,
  });
  assert.deepEqual(diff.added.map((n) => n.id), [4]);
  assert.deepEqual(diff.removed.map((n) => n.id), [3]);
  assert.equal(diff.moved[0].id, 2);
  assert.equal(diff.moved[0].distance, 5);
  assert.deepEqual(diff.moved[0].deltaPosition, [3, 0, 4]);
  assert.deepEqual(diff.moved[0].changedFields, ['position']);

  // Static helper matches class output
  assert.deepEqual(WorldSnapshotDiff.compute(before, after), diffWorldSnapshots(before, after));

  // Identical snapshots -> hasChanges false
  const same = diffWorldSnapshots(before, before);
  assert.equal(same.hasChanges, false);
  assert.equal(same.unchangedCount, 4);
});

test('evaluateWaterSurfaceAt rejects invalid or truncated bakedWaterLot WMAP descriptors', () => {
  const cases = [
    { bits: new Uint8Array(7), stride: 2, rows: 4, half: 2 }, // truncated (7 < 8)
    { bits: new Uint8Array(8), stride: 0, rows: 4, half: 2 }, // non-positive stride
    { bits: new Uint8Array(8), stride: 2, rows: 0, half: 2 }, // non-positive rows
    { bits: new Uint8Array(8), stride: 2, rows: 4, half: -1 }, // negative half
  ];
  for (const bakedWaterLot of cases) {
    assert.throws(
      () => evaluateWaterSurfaceAt(0, 0, 0, { bakedWaterLot }),
      /WMAP/i,
    );
  }
});
