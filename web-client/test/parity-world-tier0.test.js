import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOD_NEIGHBOR_FLAGS,
  TILE_PATTERN_NAMES,
  FEATHER_FUNCTIONS,
  computeChunkLodLevel,
  computeChunkLodFromBox,
  computeNeighborLargerFlags,
  stitchChunkEdges,
  validateStitchedChunk,
  evalFeather,
  ExclusionIndex,
  WorldSpatialIndex,
  EnvironmentClock,
} from '../lib/parity/world-tier0.js';

// ---------------------------------------------------------------------
// 1. LOD selection & chunk edge stitching
// ---------------------------------------------------------------------

test('computeChunkLodLevel matches native historical defaults and rejects out-of-range', () => {
  const near = computeChunkLodLevel(0, 64);
  assert.equal(near.profile, 'historical');
  assert.equal(near.desiredSize, 1);
  assert.equal(near.chunkSize, 1);
  assert.equal(near.lodLevel, 0);
  assert.equal(near.inBuildRange, true);

  // Within forceHighThreshold * chunkWidth = 4.5 * 64 = 288m
  const forceHigh = computeChunkLodLevel(287, 64);
  assert.equal(forceHigh.desiredSize, 1);
  assert.equal(forceHigh.chunkSize, 1);

  // Farther out: distance = 288 + 4*64*3 = 1056 -> lod ~ 3, desiredSize ~ 4 -> chunkSize 4
  const mid = computeChunkLodLevel(1056, 64);
  assert.ok(mid.desiredSize >= 3 && mid.desiredSize <= 4);
  assert.ok(mid.chunkSize === 2 || mid.chunkSize === 4);

  // Outside legacy build radius (4096 * sqrt(2) ~= 5792.6m)
  const outside = computeChunkLodLevel(5800, 64);
  assert.equal(outside, null);

  // The Classic radius and detail stay fixed even with a longer view distance.
  const farSettings = {
    profile: 'historical',
    farTerrainRadius: 8192,
    farPlane: 8192,
    farTerrainDetailPercent: 50,
  };
  assert.equal(computeChunkLodLevel(7000, 64, farSettings), null);
  assert.deepEqual(computeChunkLodLevel(5000, 64, farSettings), computeChunkLodLevel(5000, 64));
  assert.equal(near.buildRadius, Math.fround(4096 * Math.sqrt(2)));

  // Height bias reduces desiredSize (increases detail) only when opted in
  const noBias = computeChunkLodLevel(2000, 64, { useHeightBias: false, minY: 0, maxY: 2048, nodeSize: 8 });
  const withBias = computeChunkLodLevel(2000, 64, { useHeightBias: true, minY: 0, maxY: 2048, nodeSize: 8 });
  assert.ok(withBias.heightBiasApplied > 0);
  assert.ok(withBias.desiredSize < noBias.desiredSize);

  // Input validation
  assert.throws(() => computeChunkLodLevel(-1, 64), RangeError);
  assert.throws(() => computeChunkLodLevel(10, 0), RangeError);
  assert.throws(() => computeChunkLodLevel(NaN, 64), RangeError);
  assert.throws(() => computeChunkLodLevel(10, 64, { farPlane: -1 }), RangeError);
  assert.throws(() => computeChunkLodLevel(10, 64, { profile: 'ultra' }), RangeError);
});

test('computeChunkLodFromBox supports 2D and 3D distances accurately', () => {
  const box = { minX: 100, maxX: 164, minZ: 100, maxZ: 164, minY: 0, maxY: 10 };
  const inside2d = computeChunkLodFromBox([120, 1000, 120], box, { chunkWidth: 64, distance2d: true });
  assert.equal(inside2d.desiredSize, 1);

  const high3d = computeChunkLodFromBox([120, 1000, 120], box, { chunkWidth: 64, distance2d: false });
  assert.ok(high3d.desiredSize > inside2d.desiredSize);

  const far3d = computeChunkLodFromBox([120, 7000, 120], box, { chunkWidth: 64, distance2d: false });
  assert.equal(far3d, null);
});

test('stitchChunkEdges validates all 16 neighbor flag combinations with zero T-junctions', () => {
  assert.equal(TILE_PATTERN_NAMES.length, 9);
  // For tilesPerChunk >= 2, no single tile touches opposite edges simultaneously,
  // so native ShaderSet.cpp's 9 IBP_* patterns collapse every stitched midpoint.
  for (let flags = 0; flags < 16; flags += 1) {
    for (const tilesPerChunk of [2, 4, 8]) {
      const res = stitchChunkEdges({ tilesPerChunk, flags });
      assert.equal(res.validation.ok, true, `flags=${flags}, tiles=${tilesPerChunk}: ${res.validation.errors.join('; ')}`);
      assert.equal(res.validation.outOfRangeIndices, 0);
      assert.equal(res.validation.degenerateTriangles, 0);
      assert.equal(res.validation.uncollapsedEdgeMidpoints, 0);
      assert.equal(res.indices.length, res.triangleCount * 3);
      assert.equal(res.skirtVertexCount, 0);
    }
  }

  // For tilesPerChunk === 1, single-edge and adjacent-corner flags stitch cleanly,
  // while opposite-edge flags exceed native's 9-pattern table and are honestly reported.
  const singleEdgeValid = [
    0,
    LOD_NEIGHBOR_FLAGS.NORTH,
    LOD_NEIGHBOR_FLAGS.WEST,
    LOD_NEIGHBOR_FLAGS.SOUTH,
    LOD_NEIGHBOR_FLAGS.EAST,
    LOD_NEIGHBOR_FLAGS.NORTH | LOD_NEIGHBOR_FLAGS.WEST,
    LOD_NEIGHBOR_FLAGS.NORTH | LOD_NEIGHBOR_FLAGS.EAST,
    LOD_NEIGHBOR_FLAGS.SOUTH | LOD_NEIGHBOR_FLAGS.WEST,
    LOD_NEIGHBOR_FLAGS.SOUTH | LOD_NEIGHBOR_FLAGS.EAST,
  ];
  for (const flags of singleEdgeValid) {
    const res = stitchChunkEdges({ tilesPerChunk: 1, flags });
    assert.equal(res.validation.ok, true, `tiles=1 flags=${flags}: ${res.validation.errors.join('; ')}`);
  }
  const opposite = stitchChunkEdges({
    tilesPerChunk: 1,
    flags: LOD_NEIGHBOR_FLAGS.NORTH | LOD_NEIGHBOR_FLAGS.SOUTH,
  });
  assert.equal(opposite.validation.ok, false);
  assert.ok(opposite.validation.uncollapsedEdgeMidpoints > 0);

  // Verify [n, e, s, w] array and object inputs produce identical results to bitmask
  const byMask = stitchChunkEdges({
    tilesPerChunk: 4,
    flags: LOD_NEIGHBOR_FLAGS.NORTH | LOD_NEIGHBOR_FLAGS.WEST,
  });
  const byArray = stitchChunkEdges({ tilesPerChunk: 4, larger: [true, false, false, true] });
  const byObject = stitchChunkEdges({ tilesPerChunk: 4, larger: { north: true, west: true } });
  assert.deepEqual(byArray.indices, byMask.indices);
  assert.deepEqual(byObject.indices, byMask.indices);
  assert.deepEqual(byArray.patterns, byMask.patterns);
  assert.deepEqual(byArray.larger, [true, false, false, true]);
});

test('validateStitchedChunk catches T-junctions, degenerate and out-of-range triangles', () => {
  const clean = stitchChunkEdges({ tilesPerChunk: 2, flags: LOD_NEIGHBOR_FLAGS.NORTH });
  // Inject a triangle referencing north border midpoint index 21 (row 4 * width 5 + col 1)
  const broken = new Uint16Array([...clean.indices, 0, 20, 21]);
  const res = validateStitchedChunk({
    tilesPerChunk: 2,
    flags: LOD_NEIGHBOR_FLAGS.NORTH,
    indices: broken,
    vertexCount: clean.vertexCount,
  });
  assert.equal(res.ok, false);
  assert.equal(res.uncollapsedEdgeMidpoints, 1);

  const oob = new Uint16Array([0, 1, 999]);
  const oobRes = validateStitchedChunk({
    tilesPerChunk: 2,
    flags: 0,
    indices: oob,
    vertexCount: clean.vertexCount,
  });
  assert.equal(oobRes.ok, false);
  assert.equal(oobRes.outOfRangeIndices, 1);

  const degen = new Uint16Array([0, 0, 1]);
  const degenRes = validateStitchedChunk({
    tilesPerChunk: 2,
    flags: 0,
    indices: degen,
    vertexCount: clean.vertexCount,
  });
  assert.equal(degenRes.ok, false);
  assert.equal(degenRes.degenerateTriangles, 1);
});

test('stitchChunkEdges supports opt-in skirts without disturbing stitched core', () => {
  const tilesPerChunk = 2;
  const g = 2 * tilesPerChunk + 1;
  const positions = new Float32Array(g * g * 3);
  for (let z = 0; z < g; z += 1) {
    for (let x = 0; x < g; x += 1) {
      const o = 3 * (z * g + x);
      positions[o] = x * 4;
      positions[o + 1] = 10;
      positions[o + 2] = z * 4;
    }
  }
  const res = stitchChunkEdges(
    { tilesPerChunk, flags: LOD_NEIGHBOR_FLAGS.NORTH | LOD_NEIGHBOR_FLAGS.EAST },
    { includeSkirts: true, skirtDepth: 5, positions },
  );
  assert.equal(res.validation.ok, true);
  assert.ok(res.skirtVertexCount > 0);
  assert.ok(res.skirtTriangleCount > 0);
  assert.equal(res.positions.length, (res.baseVertexCount + res.skirtVertexCount) * 3);
  // First skirt vertex must sit at y = 10 - 5 = 5
  assert.equal(res.positions[3 * res.skirtVertexOffset + 1], 5);
});

test('computeNeighborLargerFlags marks adjacent smaller chunks accurately', () => {
  const out = computeNeighborLargerFlags([
    { x: 0, z: 0, size: 1 },
    { x: 1, z: 0, size: 1 },
    { x: 0, z: 1, size: 2 }, // north of both (0,0) and (1,0)
    { x: -2, z: 0, size: 2 }, // west of (0,0)
  ]);
  assert.deepEqual(out[0].larger, [true, false, false, true]); // N and W
  assert.deepEqual(out[1].larger, [true, false, false, false]); // N only
  assert.deepEqual(out[2].larger, [false, false, false, false]);
  assert.deepEqual(out[3].larger, [false, false, false, false]);
});

// ---------------------------------------------------------------------
// 2. ExclusionIndex
// ---------------------------------------------------------------------

test('evalFeather matches Feather.h curves', () => {
  assert.equal(evalFeather(FEATHER_FUNCTIONS.LINEAR, 0.5), 0.5);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.EASE_IN, 0.5), 0.25);
  assert.ok(Math.abs(evalFeather(FEATHER_FUNCTIONS.EASE_OUT, 0.25) - 0.5) < 1e-6);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.EASE_IN_OUT, 0.5), 0.5);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.EASE_IN_OUT, 0), 0);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.EASE_IN_OUT, 1), 1);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.LINEAR, -2), 0);
  assert.equal(evalFeather(FEATHER_FUNCTIONS.LINEAR, 2), 1);
});

test('ExclusionIndex handles circle, rect (including rotated), and polygon with feather rules', () => {
  const idx = new ExclusionIndex({ cellSize: 64 });

  // Circle: center (0,0), radius 10, featherDistance 0.5 -> inner radius 5
  idx.add({ id: 'c1', type: 'circle', x: 0, z: 0, radius: 10, featherDistance: 0.5, featherFunction: FEATHER_FUNCTIONS.LINEAR });
  assert.equal(idx.isExcluded(0, 0), true);
  assert.equal(idx.sampleAmount(4, 0), 1);
  const midFeather = idx.sampleAmount(8, 0);
  assert.ok(midFeather > 0 && midFeather < 1);
  assert.equal(idx.isExcluded(8, 0), true); // AffectorExclude sets bit for any amount > 0
  assert.equal(idx.isExcluded(10.01, 0), false);
  assert.equal(idx.sampleAmount(10, 0), 0);

  // Rectangle with inverted coordinates & feather
  idx.add({ id: 'r1', type: 'rect', x0: 120, z0: 40, x1: 100, z1: 20, featherDistance: 0.5 });
  assert.equal(idx.sampleAmount(110, 30), 1);
  assert.ok(idx.sampleAmount(102, 30) > 0 && idx.sampleAmount(102, 30) < 1);
  assert.equal(idx.isExcluded(99, 30), false);

  // Rotated rectangle (45 deg around origin)
  idx.add({ id: 'rrot', type: 'rect', x0: 200, z0: -5, x1: 220, z1: 5, centerX: 210, centerZ: 0, rotation: Math.PI / 4 });
  assert.equal(idx.isExcluded(210, 0), true);
  assert.equal(idx.isExcluded(216, 6), true); // lies along rotated axis
  assert.equal(idx.isExcluded(224, 0), false);

  // Polygon (L-shaped concave polygon, world-space featherDistance = 4)
  idx.add({
    id: 'p1',
    type: 'polygon',
    points: [
      [300, 0],
      [320, 0],
      [320, 10],
      [310, 10],
      [310, 20],
      [300, 20],
    ],
    featherDistance: 4,
  });
  assert.equal(idx.isExcluded(305, 5), true);
  assert.equal(idx.sampleAmount(305, 5), 1);
  assert.equal(idx.isExcluded(315, 15), false); // inside concave cutout
  const edgeVal = idx.sampleAmount(301, 10);
  assert.ok(edgeVal > 0 && edgeVal < 1);

  // Passability override ordering (AffectorPassable applies when amount >= threshold)
  idx.add({ id: 'blk', type: 'circle', kind: 'blocked', x: -100, z: 0, radius: 20, threshold: 0.5 });
  assert.equal(idx.isBlocked(-100, 0), true);
  idx.add({ id: 'pas', type: 'circle', kind: 'passable', x: -100, z: 0, radius: 10, featherDistance: 0.5, threshold: 0.8 });
  assert.equal(idx.isBlocked(-100, 0), false); // amount 1 >= 0.8
  assert.equal(idx.isBlocked(-91, 0), true); // inside feather where amount < 0.8

  // Oversized shape across > maxSpanCells still queries accurately
  idx.add({ id: 'huge', type: 'rect', x0: -2000, z0: -2000, x1: 2000, z1: 2000, kind: 'exclude' });
  assert.equal(idx.stats().oversizedCount, 1);
  assert.equal(idx.isExcluded(1500, 1500), true);
  assert.equal(idx.queryRect(1400, 1400, 1600, 1600).length, 1);

  // Removal restores state
  assert.equal(idx.remove('huge'), true);
  assert.equal(idx.remove('nonexistent'), false);
  assert.equal(idx.isExcluded(1500, 1500), false);

  // Invalid inputs
  assert.throws(() => idx.add({ type: 'circle', x: 0, z: 0, radius: -5 }), RangeError);
  assert.throws(() => idx.add({ type: 'polygon', points: [[0, 0], [1, 1]] }), RangeError);
  assert.throws(() => idx.add({ type: 'triangle' }), RangeError);
});

// ---------------------------------------------------------------------
// 3. WorldSpatialIndex
// ---------------------------------------------------------------------

test('WorldSpatialIndex indexes WorldSnapshot nodes and BuildoutAreas deterministically', () => {
  const index = new WorldSpatialIndex({ cellSize: 128, maxNodes: 100, maxAreas: 20 });

  const added = index.addNodes([
    { id: 30, parent: 0, position: [10, 0, 10], radius: 5, template: 'a.iff' },
    { id: 10, parent: 0, position: [15, 0, 10], radius: 2, template: 'b.iff' },
    { id: 20, parent: 0, position: [130, 0, 10], radius: 10, template: 'c.iff' },
    // Contained interior node ignored by default
    { id: 99, parent: 10, position: [15, 0, 10], radius: 1, template: 'interior.iff' },
    // Non-finite position ignored
    { id: 98, parent: 0, position: [NaN, 0, 0], radius: 1, template: 'bad.iff' },
    // Buildout v2 BigInt id node
    { id: -30000n, parent: 0, position: [20, 0, 20], radius: 4, template: 'buildout.iff', requiredEvent: 'lifeday' },
  ]);
  assert.equal(added, 4);
  assert.equal(index.stats().nodeCount, 4);

  // Deterministic ID ordering (numbers ascending, then BigInt)
  const nearNoEvent = index.queryRadius(10, 10, 10);
  assert.deepEqual(nearNoEvent.map((n) => n.id), [10, 30]);

  const nearWithEvent = index.queryRadius(10, 10, 20, { activeEvents: new Set(['lifeday']) });
  assert.deepEqual(nearWithEvent.map((n) => n.id), [10, 30, -30000n]);

  // Exact radius including object's own radius: node 20 at x=130, radius=10 hits range=110 from x=10
  assert.deepEqual(index.queryRadius(10, 10, 109.9).map((n) => n.id), [10, 30]);
  assert.deepEqual(index.queryRadius(10, 10, 110).map((n) => n.id), [10, 20, 30]);

  // Distance sort mode with deterministic tie break
  const byDist = index.queryRadius(12.5, 10, 10, { sortBy: 'distance' });
  assert.deepEqual(byDist.map((n) => n.id), [10, 30]);

  // Cell & visible-cell queries
  assert.deepEqual(index.queryCell(0, 0).map((n) => n.id), [10, 30]);
  assert.deepEqual(index.queryCell(1, 0).map((n) => n.id), [20]);

  index.addAreas([
    { areaIndex: 2, areaName: 'b_area', rect: [0, 0, 256, 256], requiredEvent: '' },
    { areaIndex: 1, areaName: 'a_area', rect: [100, 0, 300, 100], requiredEvent: 'empireday' },
    // Oversized area spanning many cells
    { areaIndex: 3, areaName: 'planet_wide', rect: [-2000, -2000, 2000, 2000], requiredEvent: '' },
  ]);
  assert.equal(index.stats().oversizedAreaCount, 1);
  assert.deepEqual(index.queryAreasAt(150, 50).map((a) => a.areaName), ['b_area', 'planet_wide']);
  assert.deepEqual(
    index.queryAreasAt(150, 50, { activeEvents: ['empireday'] }).map((a) => a.areaName),
    ['a_area', 'b_area', 'planet_wide'],
  );

  const visible = index.queryVisibleCells(0, 0, 1, { activeEvents: ['lifeday'] });
  assert.equal(visible.cells.length, 9);
  assert.deepEqual(visible.nodes.map((n) => n.id), [10, 20, 30, -30000n]);
  assert.deepEqual(visible.areas.map((a) => a.areaName), ['b_area', 'planet_wide']);

  // Oversized node memory safety + exact hit
  index.addNode({ id: 500, parent: 0, position: [0, 0, 0], radius: 5000, template: 'huge.iff' });
  assert.equal(index.stats().oversizedNodeCount, 1);
  assert.ok(index.queryRadius(4900, 0, 10).some((n) => n.id === 500));
});

test('WorldSpatialIndex enforces bounded memory limits (throw and lru)', () => {
  const strict = new WorldSpatialIndex({ maxNodes: 2, maxAreas: 1 });
  strict.addNode({ id: 1, parent: 0, position: [0, 0, 0], radius: 1 });
  strict.addNode({ id: 2, parent: 0, position: [10, 0, 0], radius: 1 });
  assert.throws(() => strict.addNode({ id: 3, parent: 0, position: [20, 0, 0], radius: 1 }), RangeError);
  strict.addArea({ areaIndex: 0, areaName: 'a', rect: [0, 0, 10, 10] });
  assert.throws(() => strict.addArea({ areaIndex: 1, areaName: 'b', rect: [0, 0, 10, 10] }), RangeError);

  const lru = new WorldSpatialIndex({ maxNodes: 2, eviction: 'lru' });
  lru.addNode({ id: 1, parent: 0, position: [0, 0, 0], radius: 1 });
  lru.addNode({ id: 2, parent: 0, position: [0, 0, 0], radius: 1 });
  lru.addNode({ id: 3, parent: 0, position: [0, 0, 0], radius: 1 });
  assert.deepEqual(lru.queryCell(0, 0).map((n) => n.id), [2, 3]);
});

// ---------------------------------------------------------------------
// 4. EnvironmentClock
// ---------------------------------------------------------------------

test('EnvironmentClock drives solar cycle and wind interpolation deterministically', () => {
  const clock = new EnvironmentClock({ dayCycleSeconds: 3600, windTransitionSeconds: 10 });

  // ServerTimeMessage: 900s = 0.25 ratio = 06:00 sunrise
  let s = clock.applyServerTime({ timeSeconds: 900 }, 100);
  assert.equal(s.hasServerTime, true);
  assert.equal(s.timeRatio, 0.25);
  assert.equal(s.hour, 6);
  assert.equal(s.minute, 0);
  assert.equal(s.isDay, true);
  assert.ok(Math.abs(s.solar.direction[0] - 1) < 1e-12);
  assert.ok(Math.abs(s.solar.direction[1]) < 1e-12);

  // ServerNowEpochTime
  s = clock.applyServerEpoch({ epoch: 1700000000 }, 100);
  assert.equal(s.epochSeconds, 1700000000);

  // ServerWeatherMessage smooth wind interpolation
  clock.applyServerWeather({ index: 2, wind: [10, 0, 0] });
  s = clock.advance(5);
  assert.equal(s.weather.index, 2);
  assert.equal(s.weather.transitionProgress, 0.5);
  assert.deepEqual(s.weather.wind, [5, 0, 0]);
  assert.equal(s.weather.windSpeed, 5);
  assert.deepEqual(s.weather.windDirection, [1, 0, 0]);
  assert.equal(s.epochSeconds, 1700000005);

  s = clock.advance(5);
  assert.equal(s.weather.transitionProgress, 1);
  assert.deepEqual(s.weather.wind, [10, 0, 0]);

  // Noon: 1800s -> +Y sun, intensity 1
  s = clock.applyServerTime({ timeSeconds: 1800 }, 110);
  assert.equal(s.hour, 12);
  assert.ok(Math.abs(s.solar.direction[1] - 1) < 1e-12);
  assert.equal(s.solar.intensity, 1);

  // Negative timeSeconds wraps cleanly via Euclidean modulo
  s = clock.applyServerTime({ timeSeconds: -900 }, 110);
  assert.equal(s.timeRatio, 0.75);
  assert.equal(s.hour, 18);
  assert.equal(s.isNight, true);

  // Snapshot round-trip preserves exact state
  const restored = EnvironmentClock.fromSnapshot(clock.snapshot());
  assert.deepEqual(restored.sample(), clock.sample());
});

test('EnvironmentClock respects lockedRatio and preserves Classic settings across profile requests', () => {
  const clock = new EnvironmentClock({ dayCycleSeconds: 1000, lockedRatio: 0.5 });
  clock.applyServerTime({ timeSeconds: 0 }, 0);
  clock.applyServerWeather({ index: 1, wind: [3, 0, 4] }, 0);
  clock.advance(250);

  const hist = clock.sample();
  assert.equal(hist.locked, true);
  assert.equal(hist.timeRatio, 0.5);
  assert.equal(hist.hour, 12);
  assert.deepEqual(hist.renderSettings, {
    mode: 'historical',
    useColorRampOnly: true,
    allowVolumetricClouds: false,
    allowAtmosphericScattering: false,
    shadowCascadeCount: 1,
  });
  assert.ok(Object.isFrozen(hist.renderSettings));
  assert.equal(hist.weather.windSpeed, 5);

  clock.setRenderProfile('historical', { allowVolumetricClouds: true, shadowCascadeCount: 4 });
  assert.deepEqual(clock.sample(), hist);
  assert.throws(() => new EnvironmentClock({ renderProfile: 'unknown' }), RangeError);
  assert.throws(() => clock.setRenderProfile('unknown'), RangeError);
  assert.deepEqual(clock.sample(), hist);

  // Input validation
  assert.throws(() => new EnvironmentClock({ dayCycleSeconds: 0 }), RangeError);
  assert.throws(() => new EnvironmentClock({ lockedRatio: 1.5 }), RangeError);
  assert.throws(() => clock.applyServerTime({ timeSeconds: NaN }), RangeError);
  assert.throws(() => clock.applyServerWeather({ index: -1, wind: [0, 0, 0] }), RangeError);
  assert.throws(() => clock.applyServerWeather({ index: 0, wind: [0, NaN, 0] }), RangeError);
});
