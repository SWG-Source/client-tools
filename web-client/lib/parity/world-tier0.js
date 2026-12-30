// Tier-0 World Terrain parity helpers (pure, zero-dependency, browser/Node-safe ESM).
//
// Cross-referenced existing JS & native C++ sources:
//   - lib/terrain/lod.js, lib/terrain/index.js
//     native/source/engine/client/library/clientTerrain/src/shared/appearance/
//       ClientProceduralTerrainAppearance_LevelOfDetail.cpp
//       ClientProceduralTerrainAppearance_ShaderSet.cpp
//     native/source/engine/shared/library/sharedTerrain/src/shared/appearance/
//       TerrainQuadTree.h
//   - lib/terrain/exclusion.js, lib/terrain/generator.js
//     native/source/engine/shared/library/sharedTerrain/src/shared/generator/
//       Boundary.cpp, Feather.h, AffectorExclude.cpp
//   - lib/snapshot.js, lib/buildout.js
//   - lib/world-messages.js, lib/terrain/environment.js
//     native/source/engine/client/library/clientTerrain/src/shared/appearance/
//       GroundEnvironment.h
//     native/source/engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/
//       ServerTimeMessage.h, ServerWeatherMessage.cpp
//
// Classic terrain and rendering use the historical client defaults.

import { TILE_PATTERNS, tilePattern } from '../terrain/lod.js';

const f = Math.fround;
const sqr = (v) => f(v * v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const euclidMod = (value, modulus) => {
  const r = value % modulus;
  const s = r < 0 ? r + modulus : r;
  return s >= modulus ? 0 : s;
};

// TerrainQuadTree::Node neighbour bit flags (TerrainQuadTree.h).
export const LOD_NEIGHBOR_FLAGS = Object.freeze({
  NORTH: 1,
  WEST: 2,
  SOUTH: 4,
  EAST: 8,
});

// ClientProceduralTerrainAppearance_ShaderSet.cpp IndexBufferPattern names.
export const TILE_PATTERN_NAMES = Object.freeze([
  'center',
  'north',
  'northwest',
  'west',
  'southwest',
  'south',
  'southeast',
  'east',
  'northeast',
]);

// Feather.h TerrainGeneratorFeatherFunction enum values.
export const FEATHER_FUNCTIONS = Object.freeze({
  LINEAR: 0,
  EASE_IN: 1,
  EASE_OUT: 2,
  EASE_IN_OUT: 3,
});

// ConfigClientTerrain / LevelOfDetail legacy (Historical) constants.
const HISTORICAL_THRESHOLD = 4;
const HISTORICAL_FORCE_HIGH_THRESHOLD = 4.5;
const HISTORICAL_HEIGHT_BIAS_FACTOR = 8;
const HISTORICAL_HEIGHT_BIAS_MAX = 50;
const HISTORICAL_BUILD_RADIUS = f(4096 * f(Math.sqrt(2)));
const FORCE_HIGH_EPSILON = f(0.012345);

// ClientChunk.cpp constructionIndirectionArray pole offsets [ox, oz].
const FAN_OFFSETS = Object.freeze([
  Object.freeze([1, 1]), // 0: center
  Object.freeze([0, 1]), // 1: west midpoint
  Object.freeze([0, 2]), // 2: north-west corner
  Object.freeze([1, 2]), // 3: north midpoint
  Object.freeze([2, 2]), // 4: north-east corner
  Object.freeze([2, 1]), // 5: east midpoint
  Object.freeze([2, 0]), // 6: south-east corner
  Object.freeze([1, 0]), // 7: south midpoint
  Object.freeze([0, 0]), // 8: south-west corner
]);

// Edge midpoint fan indices keyed by native TerrainQuadTree::Node flag.
const EDGE_MIDPOINT_INDEX = Object.freeze({
  [LOD_NEIGHBOR_FLAGS.NORTH]: 3,
  [LOD_NEIGHBOR_FLAGS.WEST]: 1,
  [LOD_NEIGHBOR_FLAGS.SOUTH]: 7,
  [LOD_NEIGHBOR_FLAGS.EAST]: 5,
});

function assertFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
}

function assertPositiveFinite(value, name) {
  assertFinite(value, name);
  if (value <= 0) throw new RangeError(`${name} must be > 0`);
}

function assertNonNegativeFinite(value, name) {
  assertFinite(value, name);
  if (value < 0) throw new RangeError(`${name} must be >= 0`);
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function largestPowerOfTwoAtMost(value, maxSize) {
  let s = 1;
  while (s * 2 <= value && s * 2 <= maxSize) s *= 2;
  return s;
}

// =====================================================================
// 1. Terrain Chunk LOD & Edge Stitching
// =====================================================================

function normalizeNeighborFlags(larger) {
  if (larger == null) return 0;
  if (typeof larger === 'number') {
    if (!Number.isInteger(larger) || larger < 0 || larger > 15) {
      throw new RangeError('larger flag mask must be an integer in [0, 15]');
    }
    return larger;
  }
  if (Array.isArray(larger)) {
    if (larger.length !== 4) {
      throw new RangeError('larger array must have length 4 in [n, e, s, w] order');
    }
    return (
      (Object.hasOwn(larger, 0) && larger[0] ? LOD_NEIGHBOR_FLAGS.NORTH : 0) |
      (Object.hasOwn(larger, 1) && larger[1] ? LOD_NEIGHBOR_FLAGS.EAST : 0) |
      (Object.hasOwn(larger, 2) && larger[2] ? LOD_NEIGHBOR_FLAGS.SOUTH : 0) |
      (Object.hasOwn(larger, 3) && larger[3] ? LOD_NEIGHBOR_FLAGS.WEST : 0)
    );
  }
  if (typeof larger === 'object') {
    return (
      (larger.north ? LOD_NEIGHBOR_FLAGS.NORTH : 0) |
      (larger.east ? LOD_NEIGHBOR_FLAGS.EAST : 0) |
      (larger.south ? LOD_NEIGHBOR_FLAGS.SOUTH : 0) |
      (larger.west ? LOD_NEIGHBOR_FLAGS.WEST : 0)
    );
  }
  throw new TypeError('larger must be a bitmask, [n, e, s, w] array, or {north,east,south,west} object');
}

function flagsToNesw(flags) {
  return [
    !!(flags & LOD_NEIGHBOR_FLAGS.NORTH),
    !!(flags & LOD_NEIGHBOR_FLAGS.EAST),
    !!(flags & LOD_NEIGHBOR_FLAGS.SOUTH),
    !!(flags & LOD_NEIGHBOR_FLAGS.WEST),
  ];
}

function resolveLodOptions(options = {}) {
  const profile = options.profile ?? 'historical';
  if (profile !== 'historical') {
    throw new RangeError(`Unsupported LOD profile: ${profile}`);
  }
  const threshold = options.threshold ?? HISTORICAL_THRESHOLD;
  const forceHighThreshold = options.forceHighThreshold ?? HISTORICAL_FORCE_HIGH_THRESHOLD;
  const useHeightBias = Boolean(options.useHeightBias ?? false);
  const heightBiasFactor = options.heightBiasFactor ?? HISTORICAL_HEIGHT_BIAS_FACTOR;
  const heightBiasMax = options.heightBiasMax ?? HISTORICAL_HEIGHT_BIAS_MAX;
  const maxSize = options.maxSize ?? 64;

  assertPositiveFinite(threshold, 'threshold');
  assertNonNegativeFinite(forceHighThreshold, 'forceHighThreshold');
  assertNonNegativeFinite(heightBiasFactor, 'heightBiasFactor');
  assertPositiveInteger(maxSize, 'maxSize');
  assertNonNegativeFinite(options.farPlane ?? 8192, 'farPlane');

  if (!Number.isFinite(heightBiasMax) || heightBiasMax < 0) {
    throw new RangeError('heightBiasMax must be a non-negative finite number');
  }

  const nodeSize = options.nodeSize ?? 1;
  assertPositiveFinite(nodeSize, 'nodeSize');

  return {
    profile,
    threshold: f(threshold),
    forceHighThreshold: f(forceHighThreshold),
    useHeightBias,
    heightBiasFactor: f(heightBiasFactor),
    heightBiasMax: Math.trunc(heightBiasMax),
    maxSize,
    nodeSize,
    minY: options.minY,
    maxY: options.maxY,
  };
}

/**
 * Compute desired and rendered chunk LOD level from distance to chunk.
 * Mirrors ClientProceduralTerrainAppearance::LevelOfDetail::computeDesiredLevelOfDetail.
 * Returns null outside the fixed Classic terrain build radius.
 */
export function computeChunkLodLevel(distance, chunkWidth, options = {}) {
  assertNonNegativeFinite(distance, 'distance');
  assertPositiveFinite(chunkWidth, 'chunkWidth');

  const cfg = resolveLodOptions(options);
  const cw = f(chunkWidth);
  const d = f(distance);
  const d2 = f(d * d);

  const buildRadius = HISTORICAL_BUILD_RADIUS;
  const buildRadius2 = f(buildRadius * buildRadius);
  if (f(buildRadius2 - d2) < 0) {
    return null;
  }

  const thresholdInternal = f(1 / f(cfg.threshold * cw));
  const forceHighRange = f(f(cfg.forceHighThreshold * cw) + FORCE_HIGH_EPSILON);
  const forceHighRange2 = f(forceHighRange * forceHighRange);
  const relDist = d2 <= forceHighRange2 ? 0 : f(d - forceHighRange);

  let bias = 0;
  const heightBiasInternal = Math.trunc(f(cfg.heightBiasFactor * cw));
  if (
    cfg.useHeightBias &&
    Number.isFinite(heightBiasInternal) &&
    heightBiasInternal > 0 &&
    Number.isFinite(cfg.minY) &&
    Number.isFinite(cfg.maxY) &&
    cfg.maxY >= cfg.minY
  ) {
    const nodeSize = Math.max(1, Math.trunc(cfg.nodeSize));
    const deltaY = Math.trunc(f(f(cfg.maxY) - f(cfg.minY)));
    if (Number.isFinite(deltaY)) {
      const rawBias = Math.trunc(deltaY / heightBiasInternal);
      const maxBias = Math.trunc((nodeSize * cfg.heightBiasMax) / 100);
      bias = Math.min(rawBias, maxBias) * nodeSize;
    }
  }

  let lod = relDist === 0 ? 0 : f(relDist * thresholdInternal);
  if (!Number.isFinite(lod)) lod = cfg.maxSize;

  const desiredRaw = Math.trunc(lod) + 1 - bias;
  const desiredSize = Number.isFinite(desiredRaw) ? Math.max(1, desiredRaw) : cfg.maxSize;
  const chunkSize = largestPowerOfTwoAtMost(desiredSize, cfg.maxSize);
  const lodLevel = Math.log2(chunkSize);

  return {
    profile: cfg.profile,
    desiredSize,
    chunkSize,
    lodLevel,
    buildRadius,
    inBuildRange: true,
    heightBiasApplied: bias,
  };
}

/**
 * Compute squared distance from reference position to chunk AABB, then evaluate LOD.
 * Mirrors TerrainQuadTree::Node::getDistanceSquared (2D default for free-chase view).
 */
export function computeChunkLodFromBox(position, box, options = {}) {
  if (!Array.isArray(position) || position.length < 3) {
    throw new TypeError('position must be [x, y, z]');
  }
  const coords = [0, 0, 0];
  for (let idx = 0; idx < 3; idx += 1) {
    if (!Object.hasOwn(position, idx)) {
      throw new RangeError(`position[${idx}] must be a finite number`);
    }
    assertFinite(position[idx], `position[${idx}]`);
    coords[idx] = f(position[idx]);
  }
  const [px, py, pz] = coords;
  const chunkWidth = options.chunkWidth;
  assertPositiveFinite(chunkWidth, 'chunkWidth');
  const distance2d = options.distance2d ?? true;

  if (!box || typeof box !== 'object') {
    throw new TypeError('box must be an object');
  }
  assertFinite(box.minX, 'box.minX');
  assertFinite(box.minZ, 'box.minZ');
  assertFinite(box.maxX, 'box.maxX');
  assertFinite(box.maxZ, 'box.maxZ');
  const x0 = f(box.minX);
  const z0 = f(box.minZ);
  const x1 = f(box.maxX);
  const z1 = f(box.maxZ);
  assertFinite(x0, 'box.minX');
  assertFinite(z0, 'box.minZ');
  assertFinite(x1, 'box.maxX');
  assertFinite(z1, 'box.maxZ');
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);

  let d2;
  if (distance2d) {
    if (px >= minX && px <= maxX && pz >= minZ && pz <= maxZ) {
      d2 = 0;
    } else {
      const cx = px < minX ? minX : px > maxX ? maxX : px;
      const cz = pz < minZ ? minZ : pz > maxZ ? maxZ : pz;
      const dx = f(px - cx);
      const dz = f(pz - cz);
      d2 = f(f(dx * dx) + f(dz * dz));
    }
  } else {
    const hasY = Number.isFinite(box.minY) && Number.isFinite(box.maxY);
    const y0 = hasY ? f(Math.min(box.minY, box.maxY)) : 0;
    const y1 = hasY ? f(Math.max(box.minY, box.maxY)) : 0;
    if (px >= minX && px <= maxX && pz >= minZ && pz <= maxZ && (!hasY || (y0 <= py && y1 >= py))) {
      d2 = 0;
    } else {
      const cx = px < minX ? minX : px > maxX ? maxX : px;
      const cy = py < y0 || !hasY ? y0 : py > y1 ? y1 : py;
      const cz = pz < minZ ? minZ : pz > maxZ ? maxZ : pz;
      const dx = f(px - cx);
      const dy = f(py - cy);
      const dz = f(pz - cz);
      d2 = f(f(f(dx * dx) + f(dy * dy)) + f(dz * dz));
    }
  }

  if (!Number.isFinite(d2)) {
    return null;
  }
  return computeChunkLodLevel(f(Math.sqrt(d2)), chunkWidth, {
    ...options,
    minY: box.minY,
    maxY: box.maxY,
  });
}

/**
 * Derive [north, east, south, west] larger-neighbor flags for a set of
 * selected terrain chunks { x, z, size } in leaf-chunk coordinates.
 * Mirrors the TerrainQuadTree neighbor adjacency checks.
 */
export function computeNeighborLargerFlags(chunks) {
  if (!Array.isArray(chunks)) throw new TypeError('chunks must be an array');
  for (let i = 0; i < chunks.length; i += 1) {
    if (!Object.hasOwn(chunks, i) || !chunks[i] || typeof chunks[i] !== 'object') {
      throw new TypeError(`chunks[${i}] must be an object`);
    }
    assertFinite(chunks[i].x, `chunks[${i}].x`);
    assertFinite(chunks[i].z, `chunks[${i}].z`);
    assertPositiveFinite(chunks[i].size, `chunks[${i}].size`);
  }
  return chunks.map((a, i) => {
    const ax0 = a.x;
    const az0 = a.z;
    const ax1 = a.x + a.size;
    const az1 = a.z + a.size;
    let north = false;
    let east = false;
    let south = false;
    let west = false;
    for (let j = 0; j < chunks.length; j += 1) {
      if (i === j) continue;
      const b = chunks[j];
      if (b.size <= a.size) continue;
      const bx0 = b.x;
      const bz0 = b.z;
      const bx1 = b.x + b.size;
      const bz1 = b.z + b.size;
      const overlapX = Math.min(ax1, bx1) > Math.max(ax0, bx0);
      const overlapZ = Math.min(az1, bz1) > Math.max(az0, bz0);
      if (bz0 === az1 && overlapX) north = true;
      if (bz1 === az0 && overlapX) south = true;
      if (bx0 === ax1 && overlapZ) east = true;
      if (bx1 === ax0 && overlapZ) west = true;
    }
    return {
      ...a,
      larger: [north, east, south, west],
      flags: normalizeNeighborFlags([north, east, south, west]),
    };
  });
}

function isDetachedView(value) {
  if (!value || !ArrayBuffer.isView(value)) return false;
  try {
    const backing = value.buffer;
    return !backing || Boolean(backing.detached);
  } catch {
    return true;
  }
}

/**
 * Validate stitched chunk indices for bounds, degenerate triangles, and
 * uncollapsed T-junction edge midpoints on sides adjacent to coarser chunks.
 */
export function validateStitchedChunk({
  tilesPerChunk,
  flags,
  larger,
  indices,
  patterns,
  vertexCount,
  skirtVertexOffset,
}) {
  assertPositiveInteger(tilesPerChunk, 'tilesPerChunk');
  const normFlags = flags !== undefined ? normalizeNeighborFlags(flags) : normalizeNeighborFlags(larger);
  const g = 2 * tilesPerChunk + 1;
  const baseVertices = g * g;
  const maxVertex = vertexCount ?? baseVertices;
  const coreVertexLimit = skirtVertexOffset ?? baseVertices;
  assertPositiveInteger(maxVertex, 'vertexCount');
  assertPositiveInteger(coreVertexLimit, 'skirtVertexOffset');
  const errors = [];
  let outOfRangeIndices = 0;
  let degenerateTriangles = 0;
  let uncollapsedEdgeMidpoints = 0;

  if (!indices || isDetachedView(indices) || !Number.isInteger(indices.length) || indices.length % 3 !== 0) {
    errors.push(isDetachedView(indices) ? 'indices buffer is detached' : 'indices length must be a multiple of 3');
    return {
      ok: false,
      outOfRangeIndices,
      degenerateTriangles,
      uncollapsedEdgeMidpoints,
      errors,
    };
  }

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (
      !Number.isInteger(a) || a < 0 || a >= maxVertex ||
      !Number.isInteger(b) || b < 0 || b >= maxVertex ||
      !Number.isInteger(c) || c < 0 || c >= maxVertex
    ) {
      outOfRangeIndices += 1;
    }
    if (a === b || b === c || a === c) {
      degenerateTriangles += 1;
    }
  }

  // Check every border edge midpoint vertex for stitched sides.
  // Any triangle touching the core grid that references an odd edge midpoint
  // on a stitched border creates a T-junction crack against the coarser neighbor.
  const forbiddenMidpoints = new Set();
  if (normFlags & LOD_NEIGHBOR_FLAGS.SOUTH) {
    for (let tx = 0; tx < tilesPerChunk; tx += 1) forbiddenMidpoints.add(2 * tx + 1);
  }
  if (normFlags & LOD_NEIGHBOR_FLAGS.NORTH) {
    const row = (g - 1) * g;
    for (let tx = 0; tx < tilesPerChunk; tx += 1) forbiddenMidpoints.add(row + 2 * tx + 1);
  }
  if (normFlags & LOD_NEIGHBOR_FLAGS.WEST) {
    for (let tz = 0; tz < tilesPerChunk; tz += 1) forbiddenMidpoints.add((2 * tz + 1) * g);
  }
  if (normFlags & LOD_NEIGHBOR_FLAGS.EAST) {
    for (let tz = 0; tz < tilesPerChunk; tz += 1) forbiddenMidpoints.add((2 * tz + 1) * g + (g - 1));
  }

  if (forbiddenMidpoints.size > 0) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      // Skirt triangles reference vertices >= coreVertexLimit and are exempt.
      if (a >= coreVertexLimit || b >= coreVertexLimit || c >= coreVertexLimit) continue;
      if (forbiddenMidpoints.has(a)) uncollapsedEdgeMidpoints += 1;
      if (forbiddenMidpoints.has(b)) uncollapsedEdgeMidpoints += 1;
      if (forbiddenMidpoints.has(c)) uncollapsedEdgeMidpoints += 1;
    }
  }

  if (patterns) {
    if (isDetachedView(patterns)) {
      errors.push('patterns buffer is detached');
    } else if (patterns.length !== tilesPerChunk * tilesPerChunk) {
      errors.push('patterns length must equal tilesPerChunk * tilesPerChunk');
    } else {
      const top = tilesPerChunk - 1;
      for (let tz = 0; tz < tilesPerChunk; tz += 1) {
        for (let tx = 0; tx < tilesPerChunk; tx += 1) {
          const p = patterns[tz * tilesPerChunk + tx];
          if (!Number.isInteger(p) || p < 0 || p >= TILE_PATTERNS.length) {
            errors.push(`invalid pattern ${p} at tile (${tx},${tz})`);
            continue;
          }
          const expected = tilePattern(tx, tz, top, normFlags);
          if (p !== expected) {
            errors.push(`pattern mismatch at tile (${tx},${tz}): got ${p}, expected ${expected}`);
          }
        }
      }
    }
  }

  if (outOfRangeIndices > 0) errors.push(`${outOfRangeIndices} triangles contain out-of-range indices`);
  if (degenerateTriangles > 0) errors.push(`${degenerateTriangles} degenerate triangles found`);
  if (uncollapsedEdgeMidpoints > 0) {
    errors.push(`${uncollapsedEdgeMidpoints} uncollapsed edge midpoint references on stitched borders`);
  }

  return {
    ok: errors.length === 0,
    outOfRangeIndices,
    degenerateTriangles,
    uncollapsedEdgeMidpoints,
    errors,
  };
}

/**
 * Build and validate edge-stitched tile-fan index buffers for a terrain chunk,
 * preventing T-junction cracks against larger adjacent chunks.
 * Uses TILE_PATTERNS & tilePattern from lib/terrain/lod.js (native ShaderSet.cpp).
 * Optional skirts are strictly opt-in (includeSkirts: false by default).
 */
export function stitchChunkEdges(chunk, options = {}) {
  const tilesPerChunk = chunk?.tilesPerChunk;
  assertPositiveInteger(tilesPerChunk, 'chunk.tilesPerChunk');
  const flags = normalizeNeighborFlags(chunk.larger ?? chunk.flags ?? 0);
  const g = 2 * tilesPerChunk + 1;
  const baseVertexCount = g * g;
  const topTile = tilesPerChunk - 1;
  const patterns = new Uint8Array(tilesPerChunk * tilesPerChunk);
  const out = [];

  for (let tz = 0; tz < tilesPerChunk; tz += 1) {
    for (let tx = 0; tx < tilesPerChunk; tx += 1) {
      const p = tilePattern(tx, tz, topTile, flags);
      patterns[tz * tilesPerChunk + tx] = p;
      const fan = TILE_PATTERNS[p];
      const baseX = 2 * tx;
      const baseZ = 2 * tz;
      for (let k = 0; k < fan.length; k += 1) {
        const [ox, oz] = FAN_OFFSETS[fan[k]];
        out.push((baseZ + oz) * g + baseX + ox);
      }
    }
  }

  const coreTriangleCount = out.length / 3;
  const includeSkirts = Boolean(options.includeSkirts ?? false);
  const skirtDepth = options.skirtDepth ?? 0;
  let positions = options.positions ?? null;
  if (positions && ArrayBuffer.isView(positions)) {
    try {
      const backing = positions.buffer;
      if (!backing || backing.detached) positions = null;
    } catch {
      positions = null;
    }
  }
  let skirtVertexOffset = baseVertexCount;
  let skirtVertexCount = 0;
  let skirtTriangleCount = 0;

  if (includeSkirts) {
    assertPositiveFinite(skirtDepth, 'skirtDepth');
    const stepForSide = (flag) => ((flags & flag) ? 2 : 1);
    const sides = [
      { flag: LOD_NEIGHBOR_FLAGS.SOUTH, step: stepForSide(LOD_NEIGHBOR_FLAGS.SOUTH), idx: (k) => k },
      { flag: LOD_NEIGHBOR_FLAGS.EAST, step: stepForSide(LOD_NEIGHBOR_FLAGS.EAST), idx: (k) => k * g + (g - 1) },
      { flag: LOD_NEIGHBOR_FLAGS.NORTH, step: stepForSide(LOD_NEIGHBOR_FLAGS.NORTH), idx: (k) => (g - 1) * g + (g - 1 - k) },
      { flag: LOD_NEIGHBOR_FLAGS.WEST, step: stepForSide(LOD_NEIGHBOR_FLAGS.WEST), idx: (k) => (g - 1 - k) * g },
    ];
    const hasPositions = positions && positions.length >= baseVertexCount * 3;
    const extraPositions = hasPositions ? [] : null;
    for (const side of sides) {
      const borderVerts = [];
      for (let k = 0; k < g; k += side.step) borderVerts.push(side.idx(k));
      const baseSkirt = baseVertexCount + skirtVertexCount;
      for (let i = 0; i < borderVerts.length; i += 1) {
        const src = borderVerts[i];
        if (extraPositions) {
          extraPositions.push(positions[3 * src], positions[3 * src + 1] - skirtDepth, positions[3 * src + 2]);
        }
        skirtVertexCount += 1;
      }
      for (let i = 0; i < borderVerts.length - 1; i += 1) {
        const t0 = borderVerts[i];
        const t1 = borderVerts[i + 1];
        const b0 = baseSkirt + i;
        const b1 = baseSkirt + i + 1;
        out.push(t0, b0, t1, t1, b0, b1);
        skirtTriangleCount += 2;
      }
    }
    if (hasPositions) {
      const merged = new Float32Array(positions.length + extraPositions.length);
      merged.set(positions, 0);
      merged.set(extraPositions, positions.length);
      positions = merged;
    }
  }

  const totalVertices = baseVertexCount + skirtVertexCount;
  const indices = totalVertices > 65535 ? Uint32Array.from(out) : Uint16Array.from(out);
  const validation = validateStitchedChunk({
    tilesPerChunk,
    flags,
    indices,
    patterns,
    vertexCount: totalVertices,
    skirtVertexOffset,
  });

  // Expose helper metadata showing which fan midpoint index was removed per stitched edge.
  const collapsedMidpointFanIndices = [];
  for (const flag of [
    LOD_NEIGHBOR_FLAGS.NORTH,
    LOD_NEIGHBOR_FLAGS.WEST,
    LOD_NEIGHBOR_FLAGS.SOUTH,
    LOD_NEIGHBOR_FLAGS.EAST,
  ]) {
    if (flags & flag) collapsedMidpointFanIndices.push(EDGE_MIDPOINT_INDEX[flag]);
  }

  return {
    tilesPerChunk,
    flags,
    larger: flagsToNesw(flags),
    gridWidth: g,
    vertexCount: totalVertices,
    baseVertexCount,
    skirtVertexOffset,
    skirtVertexCount,
    skirtTriangleCount,
    coreTriangleCount,
    triangleCount: out.length / 3,
    patterns,
    indices,
    positions,
    collapsedMidpointFanIndices,
    validation,
  };
}

// =====================================================================
// 2. ExclusionIndex (circle / rect / polygon masks with native feather)
// =====================================================================

/**
 * Feather.h Feather::feather(0.f, 1.f, t).
 */
export function evalFeather(fn, t) {
  const ft = f(t);
  const x = Number.isNaN(ft) ? 0 : clamp01(ft);
  switch (fn) {
    case FEATHER_FUNCTIONS.EASE_IN:
      return f(x * x);
    case FEATHER_FUNCTIONS.EASE_OUT:
      return f(Math.sqrt(x));
    case FEATHER_FUNCTIONS.EASE_IN_OUT:
      return f(f(f(3 - f(2 * x)) * x) * x);
    case FEATHER_FUNCTIONS.LINEAR:
    default:
      return x;
  }
}

function normalizeExclusionShape(raw, autoId) {
  if (!raw || typeof raw !== 'object') throw new TypeError('Exclusion shape must be an object');
  const id = raw.id ?? autoId;
  const kind = raw.kind ?? 'exclude';
  if (kind !== 'exclude' && kind !== 'blocked' && kind !== 'passable') {
    throw new RangeError(`Unsupported exclusion kind: ${kind}`);
  }
  const featherFunction = raw.featherFunction ?? FEATHER_FUNCTIONS.LINEAR;
  if (![0, 1, 2, 3].includes(featherFunction)) {
    throw new RangeError(`Unsupported featherFunction: ${featherFunction}`);
  }
  const threshold = raw.threshold ?? 0;
  assertFinite(threshold, 'threshold');

  if (raw.type === 'circle') {
    assertFinite(raw.x, 'circle.x');
    assertFinite(raw.z, 'circle.z');
    assertNonNegativeFinite(raw.radius, 'circle.radius');
    const rawFd = raw.featherDistance ?? 0;
    assertFinite(rawFd, 'circle.featherDistance');
    const fd = clamp01(rawFd);
    const cx = f(raw.x);
    const cz = f(raw.z);
    const r = f(raw.radius);
    assertFinite(cx, 'circle.x');
    assertFinite(cz, 'circle.z');
    assertNonNegativeFinite(r, 'circle.radius');
    const r2 = sqr(r);
    const innerR2 = sqr(f(r * f(1 - fd)));
    return {
      id,
      order: autoId,
      kind,
      type: 'circle',
      cx,
      cz,
      r,
      r2,
      innerR2,
      featherDistance: fd,
      featherFunction,
      threshold: f(threshold),
      bounds: { minX: cx - r, minZ: cz - r, maxX: cx + r, maxZ: cz + r },
    };
  }

  if (raw.type === 'rect') {
    assertFinite(raw.x0, 'rect.x0');
    assertFinite(raw.z0, 'rect.z0');
    assertFinite(raw.x1, 'rect.x1');
    assertFinite(raw.z1, 'rect.z1');
    let x0 = f(raw.x0);
    let z0 = f(raw.z0);
    let x1 = f(raw.x1);
    let z1 = f(raw.z1);
    assertFinite(x0, 'rect.x0');
    assertFinite(z0, 'rect.z0');
    assertFinite(x1, 'rect.x1');
    assertFinite(z1, 'rect.z1');
    if (x0 > x1) [x0, x1] = [x1, x0];
    if (z0 > z1) [z0, z1] = [z1, z0];
    const rawFd = raw.featherDistance ?? 0;
    assertFinite(rawFd, 'rect.featherDistance');
    const fd = clamp01(rawFd);
    const width = f(x1 - x0);
    const height = f(z1 - z0);
    const feather = f(f(0.5 * Math.min(width, height)) * fd);
    const rotation = raw.rotation ?? 0;
    assertFinite(rotation, 'rect.rotation');
    const useTransform = rotation !== 0;
    const rawCenterX = raw.centerX ?? f(f(x0 + x1) * 0.5);
    const rawCenterZ = raw.centerZ ?? f(f(z0 + z1) * 0.5);
    assertFinite(rawCenterX, 'rect.centerX');
    assertFinite(rawCenterZ, 'rect.centerZ');
    const centerX = f(rawCenterX);
    const centerZ = f(rawCenterZ);
    assertFinite(centerX, 'rect.centerX');
    assertFinite(centerZ, 'rect.centerZ');
    let bounds;
    if (useTransform) {
      const lx = Math.max(Math.abs(x0 - centerX), Math.abs(x1 - centerX));
      const lz = Math.max(Math.abs(z0 - centerZ), Math.abs(z1 - centerZ));
      const mag = Math.hypot(lx, lz);
      bounds = { minX: centerX - mag, minZ: centerZ - mag, maxX: centerX + mag, maxZ: centerZ + mag };
    } else {
      bounds = { minX: x0, minZ: z0, maxX: x1, maxZ: z1 };
    }
    return {
      id,
      order: autoId,
      kind,
      type: 'rect',
      x0,
      z0,
      x1,
      z1,
      innerX0: f(x0 + feather),
      innerZ0: f(z0 + feather),
      innerX1: f(x1 - feather),
      innerZ1: f(z1 - feather),
      feather,
      featherDistance: fd,
      featherFunction,
      useTransform,
      cosNeg: Math.cos(-rotation),
      sinNeg: Math.sin(-rotation),
      centerX,
      centerZ,
      threshold: f(threshold),
      bounds,
    };
  }

  if (raw.type === 'polygon') {
    if (!Array.isArray(raw.points) || raw.points.length < 3) {
      throw new RangeError('polygon.points must be an array of at least 3 [x, z] points');
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    const points = new Array(raw.points.length);
    for (let idx = 0; idx < raw.points.length; idx += 1) {
      if (!Object.hasOwn(raw.points, idx)) {
        throw new TypeError(`polygon.points[${idx}] must be [x, z]`);
      }
      const pt = raw.points[idx];
      if (!Array.isArray(pt) || pt.length < 2 || !Object.hasOwn(pt, 0) || !Object.hasOwn(pt, 1)) {
        throw new TypeError(`polygon.points[${idx}] must be [x, z]`);
      }
      assertFinite(pt[0], `polygon.points[${idx}][0]`);
      assertFinite(pt[1], `polygon.points[${idx}][1]`);
      const x = f(pt[0]);
      const z = f(pt[1]);
      assertFinite(x, `polygon.points[${idx}][0]`);
      assertFinite(z, `polygon.points[${idx}][1]`);
      if (x < minX) minX = x;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (z > maxZ) maxZ = z;
      points[idx] = [x, z];
    }
    // BoundaryPolygon::isWithin treats featherDistance in world meters (>= 0).
    const fd = raw.featherDistance ?? 0;
    assertNonNegativeFinite(fd, 'polygon.featherDistance');
    return {
      id,
      order: autoId,
      kind,
      type: 'polygon',
      points,
      featherDistance: f(fd),
      featherDistanceSquared: sqr(f(fd)),
      featherFunction,
      threshold: f(threshold),
      bounds: { minX, minZ, maxX, maxZ },
    };
  }

  throw new RangeError(`Unsupported exclusion shape type: ${raw.type}`);
}

function evalShapeAmount(shape, worldX, worldZ) {
  const b = shape.bounds;
  if (worldX < b.minX || worldX > b.maxX || worldZ < b.minZ || worldZ > b.maxZ) return 0;

  if (shape.type === 'circle') {
    const dx = f(shape.cx - worldX);
    const dz = f(shape.cz - worldZ);
    const d2 = f(sqr(dx) + sqr(dz));
    if (d2 > shape.r2) return 0;
    if (d2 <= shape.innerR2) return 1;
    const denom = f(shape.r2 - shape.innerR2);
    if (denom <= 0) return 1;
    const raw = f(1 - f(f(d2 - shape.innerR2) / denom));
    return evalFeather(shape.featherFunction, raw);
  }

  if (shape.type === 'rect') {
    let x = worldX;
    let z = worldZ;
    if (shape.useTransform) {
      const rx = x - shape.centerX;
      const rz = z - shape.centerZ;
      x = f(shape.centerX + rx * shape.cosNeg - rz * shape.sinNeg);
      z = f(shape.centerZ + rx * shape.sinNeg + rz * shape.cosNeg);
    }
    if (x < shape.x0 || x > shape.x1 || z < shape.z0 || z > shape.z1) return 0;
    if (shape.feather === 0) return 1;
    if (x >= shape.innerX0 && x <= shape.innerX1 && z >= shape.innerZ0 && z <= shape.innerZ1) {
      return 1;
    }
    const dist = Math.min(
      f(x - shape.x0),
      f(shape.x1 - x),
      f(z - shape.z0),
      f(shape.z1 - z),
      shape.feather,
    );
    return evalFeather(shape.featherFunction, f(dist / shape.feather));
  }

  // polygon: BoundaryPolygon::isWithin
  const pts = shape.points;
  const n = pts.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    if (((zi <= worldZ && worldZ < zj) || (zj <= worldZ && worldZ < zi)) &&
        worldX < ((xj - xi) * (worldZ - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  if (!inside) return 0;
  if (shape.featherDistance === 0) return 1;

  const fd2 = shape.featherDistanceSquared;
  let minD2 = fd2 === 0 || !Number.isFinite(fd2) ? Infinity : fd2;
  for (let i = 0; i < n; i += 1) {
    const dx = f(worldX - pts[i][0]);
    const dz = f(worldZ - pts[i][1]);
    const d2 = f(sqr(dx) + sqr(dz));
    if (d2 < minD2) minD2 = d2;
  }
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x1 = pts[j][0];
    const z1 = pts[j][1];
    const x2 = pts[i][0];
    const z2 = pts[i][1];
    const ex = f(x2 - x1);
    const ez = f(z2 - z1);
    const len2 = f(sqr(ex) + sqr(ez));
    if (len2 <= 0) continue;
    const u = f(f(f(worldX - x1) * ex) + f(f(worldZ - z1) * ez)) / len2;
    if (u >= 0 && u <= 1) {
      const px = f(x1 + f(u * ex));
      const pz = f(z1 + f(u * ez));
      const d2 = f(sqr(f(worldX - px)) + sqr(f(worldZ - pz)));
      if (d2 < minD2) minD2 = d2;
    }
  }
  if (fd2 === 0 || !Number.isFinite(fd2)) {
    if (Math.sqrt(minD2) >= shape.featherDistance) {
      return 1;
    }
  } else {
    const featherEps = Math.max(1e-12, fd2 * 1e-4);
    if (Math.abs(fd2 - minD2) <= featherEps) {
      return 1;
    }
  }
  const raw = Math.min(1, f(Math.sqrt(minD2) / shape.featherDistance));
  return evalFeather(shape.featherFunction, raw);
}

function rectsOverlap(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxZ < b.minZ || a.minZ > b.maxZ);
}

/**
 * Spatial containment query index for circle, rectangle, and polygon
 * terrain exclusion / passability masks. Respects native Boundary.cpp
 * feather rules, AffectorExclude (amount > 0), and AffectorPassable
 * (amount >= threshold).
 */
export class ExclusionIndex {
  #cellSize;
  #maxSpanCells;
  #nextOrder = 0;
  #shapes = new Map();
  #cells = new Map();
  #oversized = new Set();

  constructor({ cellSize = 128, maxSpanCells = 8 } = {}) {
    assertPositiveFinite(cellSize, 'cellSize');
    assertPositiveInteger(maxSpanCells, 'maxSpanCells');
    this.#cellSize = cellSize;
    this.#maxSpanCells = maxSpanCells;
  }

  #cellKey(cx, cz) {
    return `${cx},${cz}`;
  }

  #cellRange(bounds) {
    const s = this.#cellSize;
    return {
      minCx: Math.floor(bounds.minX / s),
      maxCx: Math.floor(bounds.maxX / s),
      minCz: Math.floor(bounds.minZ / s),
      maxCz: Math.floor(bounds.maxZ / s),
    };
  }

  add(rawShape) {
    const order = this.#nextOrder++;
    const shape = normalizeExclusionShape(rawShape, order);
    if (this.#shapes.has(shape.id)) this.remove(shape.id);
    this.#shapes.set(shape.id, shape);

    const { minCx, maxCx, minCz, maxCz } = this.#cellRange(shape.bounds);
    const finiteRange =
      Number.isSafeInteger(minCx) &&
      Number.isSafeInteger(maxCx) &&
      Number.isSafeInteger(minCz) &&
      Number.isSafeInteger(maxCz);
    if (!finiteRange || maxCx - minCx + 1 > this.#maxSpanCells || maxCz - minCz + 1 > this.#maxSpanCells) {
      this.#oversized.add(shape.id);
      shape._oversized = true;
    } else {
      shape._oversized = false;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const key = this.#cellKey(cx, cz);
          let bucket = this.#cells.get(key);
          if (!bucket) this.#cells.set(key, (bucket = []));
          bucket.push(shape);
        }
      }
    }
    return shape.id;
  }

  remove(id) {
    const shape = this.#shapes.get(id);
    if (!shape) return false;
    this.#shapes.delete(id);
    if (shape._oversized) {
      this.#oversized.delete(id);
      return true;
    }
    const { minCx, maxCx, minCz, maxCz } = this.#cellRange(shape.bounds);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const key = this.#cellKey(cx, cz);
        const bucket = this.#cells.get(key);
        if (!bucket) continue;
        const idx = bucket.indexOf(shape);
        if (idx >= 0) bucket.splice(idx, 1);
        if (bucket.length === 0) this.#cells.delete(key);
      }
    }
    return true;
  }

  clear() {
    this.#shapes.clear();
    this.#cells.clear();
    this.#oversized.clear();
  }

  #candidatesAt(x, z) {
    const cx = Math.floor(x / this.#cellSize);
    const cz = Math.floor(z / this.#cellSize);
    const bucket = this.#cells.get(this.#cellKey(cx, cz));
    const list = bucket ? [...bucket] : [];
    for (const id of this.#oversized) {
      const shape = this.#shapes.get(id);
      if (shape) list.push(shape);
    }
    list.sort((a, b) => a.order - b.order);
    return list;
  }

  query(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      return { excluded: false, blocked: false, amount: 0, matches: [] };
    }
    const fx = f(x);
    const fz = f(z);
    let excluded = false;
    let blocked = false;
    let maxAmount = 0;
    const matches = [];

    for (const shape of this.#candidatesAt(fx, fz)) {
      const amount = evalShapeAmount(shape, fx, fz);
      if (amount <= 0) continue;
      if (amount > maxAmount) maxAmount = amount;
      matches.push({ id: shape.id, type: shape.type, kind: shape.kind, amount });
      if (shape.kind === 'exclude') {
        // AffectorExclude::affect sets exclude flag for any amount > 0.
        excluded = true;
      } else if (amount >= shape.threshold) {
        // AffectorPassable overwrites at or above its feather threshold.
        blocked = shape.kind === 'blocked';
      }
    }

    return { excluded, blocked, amount: maxAmount, matches };
  }

  isExcluded(x, z) {
    return this.query(x, z).excluded;
  }

  isBlocked(x, z) {
    return this.query(x, z).blocked;
  }

  sampleAmount(x, z) {
    return this.query(x, z).amount;
  }

  queryRect(x0, z0, x1, z1) {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);
    const target = { minX, minZ, maxX, maxZ };
    if (![minX, minZ, maxX, maxZ].every(Number.isFinite)) return [];
    const seen = new Set();
    const out = [];
    const { minCx, maxCx, minCz, maxCz } = this.#cellRange(target);
    const spanX = maxCx - minCx + 1;
    const spanZ = maxCz - minCz + 1;
    const finiteSpan =
      Number.isSafeInteger(minCx) &&
      Number.isSafeInteger(maxCx) &&
      Number.isSafeInteger(minCz) &&
      Number.isSafeInteger(maxCz);
    if (!finiteSpan || spanX * spanZ > this.#cells.size) {
      for (const shape of this.#shapes.values()) {
        if (!seen.has(shape.id) && rectsOverlap(shape.bounds, target)) {
          seen.add(shape.id);
          out.push(shape);
        }
      }
    } else {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          for (const shape of this.#cells.get(this.#cellKey(cx, cz)) ?? []) {
            if (seen.has(shape.id) || !rectsOverlap(shape.bounds, target)) continue;
            seen.add(shape.id);
            out.push(shape);
          }
        }
      }
      for (const id of this.#oversized) {
        const shape = this.#shapes.get(id);
        if (shape && !seen.has(shape.id) && rectsOverlap(shape.bounds, target)) {
          seen.add(shape.id);
          out.push(shape);
        }
      }
    }
    out.sort((a, b) => a.order - b.order);
    return out.map((s) => ({ id: s.id, type: s.type, kind: s.kind, bounds: { ...s.bounds } }));
  }

  stats() {
    return {
      shapeCount: this.#shapes.size,
      cellCount: this.#cells.size,
      oversizedCount: this.#oversized.size,
      cellSize: this.#cellSize,
    };
  }
}

// =====================================================================
// 3. WorldSpatialIndex (WorldSnapshot static nodes + ClientBuildoutArea)
// =====================================================================

const MAX_SPATIAL_CLONE_DEPTH = 16;

function cloneSpatialRecord(value, depth = 0, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > MAX_SPATIAL_CLONE_DEPTH || seen.has(value)) return null;
  if (value instanceof Uint8Array) {
    try {
      const backing = value.buffer;
      if (!backing || backing.detached) return null;
      return Uint8Array.from(value);
    } catch {
      return null;
    }
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        if (Object.hasOwn(value, i)) {
          out[i] = cloneSpatialRecord(value[i], depth + 1, seen);
        }
      }
      return out;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      Object.defineProperty(out, key, {
        value: cloneSpatialRecord(value[key], depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function idTypeRank(id) {
  if (typeof id === 'number') return 0;
  if (typeof id === 'bigint') return 1;
  return 2;
}

function compareIds(a, b) {
  const ra = idTypeRank(a);
  const rb = idTypeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 1) return a < b ? -1 : a > b ? 1 : 0;
  return String(a).localeCompare(String(b));
}

function compareAreaIndex(a, b) {
  if (a.areaIndex !== b.areaIndex) return a.areaIndex - b.areaIndex;
  return String(a.areaName ?? '').localeCompare(String(b.areaName ?? ''));
}

function normalizeRect(rect) {
  if (!Array.isArray(rect) || rect.length < 4) {
    throw new RangeError('area.rect must be 4 finite numbers [x1, z1, x2, z2]');
  }
  for (let i = 0; i < 4; i += 1) {
    if (!Object.hasOwn(rect, i) || !Number.isFinite(rect[i])) {
      throw new RangeError('area.rect must be 4 finite numbers [x1, z1, x2, z2]');
    }
  }
  return {
    minX: Math.min(rect[0], rect[2]),
    minZ: Math.min(rect[1], rect[3]),
    maxX: Math.max(rect[0], rect[2]),
    maxZ: Math.max(rect[1], rect[3]),
  };
}

function matchesEvent(requiredEvent, activeEvents) {
  if (!requiredEvent) return true;
  if (!activeEvents) return false;
  if (typeof activeEvents === 'function') return Boolean(activeEvents(requiredEvent));
  if (activeEvents instanceof Set) return activeEvents.has(requiredEvent);
  if (Array.isArray(activeEvents)) {
    for (let i = 0; i < activeEvents.length; i += 1) {
      if (Object.hasOwn(activeEvents, i) && activeEvents[i] === requiredEvent) return true;
    }
    return false;
  }
  return false;
}

/**
 * Bounded, deterministic grid spatial index over WorldSnapshot static nodes
 * and ClientBuildoutArea records.
 */
export class WorldSpatialIndex {
  #cellSize;
  #maxNodes;
  #maxAreas;
  #maxSpanCells;
  #maxQueryCells;
  #includeContained;
  #eviction;
  #nodes = new Map();
  #nodeCells = new Map();
  #nodeHomeCells = new Map();
  #oversizedNodes = new Set();
  #areas = new Map();
  #areaCells = new Map();
  #oversizedAreas = new Set();

  constructor({
    cellSize = 128,
    maxNodes = 65536,
    maxAreas = 4096,
    maxSpanCells = 8,
    maxQueryCells = 4096,
    includeContained = false,
    eviction = 'throw',
  } = {}) {
    assertPositiveFinite(cellSize, 'cellSize');
    assertPositiveInteger(maxNodes, 'maxNodes');
    assertPositiveInteger(maxAreas, 'maxAreas');
    assertPositiveInteger(maxSpanCells, 'maxSpanCells');
    assertPositiveInteger(maxQueryCells, 'maxQueryCells');
    if (eviction !== 'throw' && eviction !== 'lru') {
      throw new RangeError(`Unsupported eviction policy: ${eviction}`);
    }
    this.#cellSize = cellSize;
    this.#maxNodes = maxNodes;
    this.#maxAreas = maxAreas;
    this.#maxSpanCells = maxSpanCells;
    this.#maxQueryCells = maxQueryCells;
    this.#includeContained = Boolean(includeContained);
    this.#eviction = eviction;
  }

  #cellKey(cx, cz) {
    return `${cx},${cz}`;
  }

  addNode(node) {
    if (!node || !Array.isArray(node.position) || node.position.length < 3) return false;
    for (let i = 0; i < 3; i += 1) {
      if (!Object.hasOwn(node.position, i) || !Number.isFinite(node.position[i])) return false;
    }
    const isRoot = node.parent === 0 || node.parent === 0n || node.parent == null;
    if (!this.#includeContained && !isRoot) return false;

    const id = node.id;
    if (this.#nodes.has(id)) {
      this.removeNode(id);
    } else if (this.#nodes.size >= this.#maxNodes) {
      if (this.#eviction === 'lru') {
        const oldestKey = this.#nodes.keys().next().value;
        this.removeNode(oldestKey);
      } else {
        throw new RangeError(`WorldSpatialIndex maxNodes (${this.#maxNodes}) exceeded`);
      }
    }

    const x = node.position[0];
    const z = node.position[2];
    const radius = Math.max(0, Number.isFinite(node.radius) ? node.radius : 0);
    const s = this.#cellSize;
    const homeCx = Math.floor(x / s);
    const homeCz = Math.floor(z / s);
    const homeKey = this.#cellKey(homeCx, homeCz);
    const minCx = Math.floor((x - radius) / s);
    const maxCx = Math.floor((x + radius) / s);
    const minCz = Math.floor((z - radius) / s);
    const maxCz = Math.floor((z + radius) / s);
    const oversized =
      !Number.isSafeInteger(minCx) ||
      !Number.isSafeInteger(maxCx) ||
      !Number.isSafeInteger(minCz) ||
      !Number.isSafeInteger(maxCz) ||
      maxCx - minCx + 1 > this.#maxSpanCells ||
      maxCz - minCz + 1 > this.#maxSpanCells;

    const entry = { node: cloneSpatialRecord(node), x, z, radius, homeCx, homeCz, homeKey, minCx, maxCx, minCz, maxCz, oversized };
    this.#nodes.set(id, entry);

    let homeBucket = this.#nodeHomeCells.get(homeKey);
    if (!homeBucket) this.#nodeHomeCells.set(homeKey, (homeBucket = new Set()));
    homeBucket.add(id);

    if (oversized) {
      this.#oversizedNodes.add(id);
    } else {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const key = this.#cellKey(cx, cz);
          let bucket = this.#nodeCells.get(key);
          if (!bucket) this.#nodeCells.set(key, (bucket = new Set()));
          bucket.add(id);
        }
      }
    }
    return true;
  }

  addNodes(nodes) {
    let added = 0;
    if (Array.isArray(nodes)) {
      for (let i = 0; i < nodes.length; i += 1) {
        if (Object.hasOwn(nodes, i) && this.addNode(nodes[i])) added += 1;
      }
      return added;
    }
    for (const node of nodes) {
      if (this.addNode(node)) added += 1;
    }
    return added;
  }

  removeNode(id) {
    const entry = this.#nodes.get(id);
    if (!entry) return false;
    this.#nodes.delete(id);

    const homeBucket = this.#nodeHomeCells.get(entry.homeKey);
    if (homeBucket) {
      homeBucket.delete(id);
      if (homeBucket.size === 0) this.#nodeHomeCells.delete(entry.homeKey);
    }

    if (entry.oversized) {
      this.#oversizedNodes.delete(id);
    } else {
      for (let cx = entry.minCx; cx <= entry.maxCx; cx += 1) {
        for (let cz = entry.minCz; cz <= entry.maxCz; cz += 1) {
          const key = this.#cellKey(cx, cz);
          const bucket = this.#nodeCells.get(key);
          if (!bucket) continue;
          bucket.delete(id);
          if (bucket.size === 0) this.#nodeCells.delete(key);
        }
      }
    }
    return true;
  }

  addArea(area) {
    if (!area || typeof area !== 'object') throw new TypeError('area must be an object');
    const bounds = normalizeRect(area.rect);
    const key = area.areaIndex ?? area.areaName;
    if (key === undefined || key === null) {
      throw new TypeError('area must specify areaIndex or areaName');
    }
    if (this.#areas.has(key)) {
      this.removeArea(key);
    } else if (this.#areas.size >= this.#maxAreas) {
      if (this.#eviction === 'lru') {
        const oldestKey = this.#areas.keys().next().value;
        this.removeArea(oldestKey);
      } else {
        throw new RangeError(`WorldSpatialIndex maxAreas (${this.#maxAreas}) exceeded`);
      }
    }
    const s = this.#cellSize;
    const minCx = Math.floor(bounds.minX / s);
    const maxCx = Math.floor(bounds.maxX / s);
    const minCz = Math.floor(bounds.minZ / s);
    const maxCz = Math.floor(bounds.maxZ / s);
    const oversized =
      !Number.isSafeInteger(minCx) ||
      !Number.isSafeInteger(maxCx) ||
      !Number.isSafeInteger(minCz) ||
      !Number.isSafeInteger(maxCz) ||
      maxCx - minCx + 1 > this.#maxSpanCells ||
      maxCz - minCz + 1 > this.#maxSpanCells;

    const entry = { area: cloneSpatialRecord(area), bounds, minCx, maxCx, minCz, maxCz, oversized };
    this.#areas.set(key, entry);

    if (oversized) {
      this.#oversizedAreas.add(key);
    } else {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const cellKey = this.#cellKey(cx, cz);
          let bucket = this.#areaCells.get(cellKey);
          if (!bucket) this.#areaCells.set(cellKey, (bucket = new Set()));
          bucket.add(key);
        }
      }
    }
    return true;
  }

  addAreas(areas) {
    let added = 0;
    if (Array.isArray(areas)) {
      for (let i = 0; i < areas.length; i += 1) {
        if (Object.hasOwn(areas, i) && this.addArea(areas[i])) added += 1;
      }
      return added;
    }
    for (const area of areas) {
      if (this.addArea(area)) added += 1;
    }
    return added;
  }

  removeArea(key) {
    const entry = this.#areas.get(key);
    if (!entry) return false;
    this.#areas.delete(key);
    if (entry.oversized) {
      this.#oversizedAreas.delete(key);
    } else {
      for (let cx = entry.minCx; cx <= entry.maxCx; cx += 1) {
        for (let cz = entry.minCz; cz <= entry.maxCz; cz += 1) {
          const cellKey = this.#cellKey(cx, cz);
          const bucket = this.#areaCells.get(cellKey);
          if (!bucket) continue;
          bucket.delete(key);
          if (bucket.size === 0) this.#areaCells.delete(cellKey);
        }
      }
    }
    return true;
  }

  clear() {
    this.#nodes.clear();
    this.#nodeCells.clear();
    this.#nodeHomeCells.clear();
    this.#oversizedNodes.clear();
    this.#areas.clear();
    this.#areaCells.clear();
    this.#oversizedAreas.clear();
  }

  queryCell(cx, cz, { activeEvents } = {}) {
    const bucket = this.#nodeHomeCells.get(this.#cellKey(cx, cz));
    if (!bucket) return [];
    const out = [];
    for (const id of bucket) {
      const entry = this.#nodes.get(id);
      if (entry && matchesEvent(entry.node.requiredEvent, activeEvents)) {
        out.push(cloneSpatialRecord(entry.node));
      }
    }
    out.sort((a, b) => compareIds(a.id, b.id));
    return out;
  }

  queryRadius(x, z, range, { activeEvents, sortBy = 'id' } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(range) || range < 0) {
      return [];
    }
    const s = this.#cellSize;
    const minCx = Math.floor((x - range) / s);
    const maxCx = Math.floor((x + range) / s);
    const minCz = Math.floor((z - range) / s);
    const maxCz = Math.floor((z + range) / s);
    const seen = new Set();
    const hits = [];

    const checkId = (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      const entry = this.#nodes.get(id);
      if (!entry) return;
      if (!matchesEvent(entry.node.requiredEvent, activeEvents)) return;
      const dist = Math.hypot(entry.x - x, entry.z - z);
      if (dist <= range + entry.radius) {
        hits.push({ node: entry.node, dist });
      }
    };

    const finiteSpan =
      Number.isSafeInteger(minCx) &&
      Number.isSafeInteger(maxCx) &&
      Number.isSafeInteger(minCz) &&
      Number.isSafeInteger(maxCz);
    if (!finiteSpan || (maxCx - minCx + 1) * (maxCz - minCz + 1) > this.#nodeCells.size) {
      for (const id of this.#nodes.keys()) checkId(id);
    } else {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const bucket = this.#nodeCells.get(this.#cellKey(cx, cz));
          if (!bucket) continue;
          for (const id of bucket) checkId(id);
        }
      }
      for (const id of this.#oversizedNodes) checkId(id);
    }

    if (sortBy === 'distance') {
      hits.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : compareIds(a.node.id, b.node.id)));
    } else {
      hits.sort((a, b) => compareIds(a.node.id, b.node.id));
    }
    return hits.map((h) => cloneSpatialRecord(h.node));
  }

  queryAreasAt(x, z, { activeEvents } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return [];
    const cellKey = this.#cellKey(Math.floor(x / this.#cellSize), Math.floor(z / this.#cellSize));
    const out = [];
    const checkKey = (key) => {
      const entry = this.#areas.get(key);
      if (!entry) return;
      if (!matchesEvent(entry.area.requiredEvent, activeEvents)) return;
      const b = entry.bounds;
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        out.push(cloneSpatialRecord(entry.area));
      }
    };
    const bucket = this.#areaCells.get(cellKey);
    if (bucket) for (const k of bucket) checkKey(k);
    for (const k of this.#oversizedAreas) checkKey(k);
    out.sort(compareAreaIndex);
    return out;
  }

  queryAreasInRect(x0, z0, x1, z1, { activeEvents } = {}) {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);
    if (![minX, minZ, maxX, maxZ].every(Number.isFinite)) return [];
    const target = { minX, minZ, maxX, maxZ };
    const s = this.#cellSize;
    const minCx = Math.floor(minX / s);
    const maxCx = Math.floor(maxX / s);
    const minCz = Math.floor(minZ / s);
    const maxCz = Math.floor(maxZ / s);
    const seen = new Set();
    const out = [];
    const checkKey = (key) => {
      if (seen.has(key)) return;
      seen.add(key);
      const entry = this.#areas.get(key);
      if (!entry) return;
      if (!matchesEvent(entry.area.requiredEvent, activeEvents)) return;
      if (rectsOverlap(entry.bounds, target)) out.push(cloneSpatialRecord(entry.area));
    };
    const finiteSpan =
      Number.isSafeInteger(minCx) &&
      Number.isSafeInteger(maxCx) &&
      Number.isSafeInteger(minCz) &&
      Number.isSafeInteger(maxCz);
    if (!finiteSpan || (maxCx - minCx + 1) * (maxCz - minCz + 1) > this.#areaCells.size) {
      for (const k of this.#areas.keys()) checkKey(k);
    } else {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const bucket = this.#areaCells.get(this.#cellKey(cx, cz));
          if (!bucket) continue;
          for (const k of bucket) checkKey(k);
        }
      }
      for (const k of this.#oversizedAreas) checkKey(k);
    }
    out.sort(compareAreaIndex);
    return out;
  }

  queryVisibleCells(cx, cz, cellRadius, { activeEvents } = {}) {
    if (
      !Number.isSafeInteger(cx) ||
      !Number.isSafeInteger(cz) ||
      !Number.isSafeInteger(cellRadius) ||
      cellRadius < 0
    ) {
      throw new RangeError('cx, cz must be safe integers and cellRadius must be a non-negative safe integer');
    }
    const minCx = cx - cellRadius;
    const maxCx = cx + cellRadius;
    const minCz = cz - cellRadius;
    const maxCz = cz + cellRadius;
    if (
      !Number.isSafeInteger(minCx) ||
      !Number.isSafeInteger(maxCx) ||
      !Number.isSafeInteger(minCz) ||
      !Number.isSafeInteger(maxCz)
    ) {
      throw new RangeError('queryVisibleCells range overflows safe integer bounds');
    }
    return this.queryCellsInRect(minCx, minCz, maxCx, maxCz, {
      activeEvents,
    });
  }

  queryCellsInRect(minCx, minCz, maxCx, maxCz, { activeEvents } = {}) {
    if (
      !Number.isSafeInteger(minCx) ||
      !Number.isSafeInteger(minCz) ||
      !Number.isSafeInteger(maxCx) ||
      !Number.isSafeInteger(maxCz)
    ) {
      throw new RangeError('cell rectangle coordinates must be safe integers');
    }
    const loX = Math.min(minCx, maxCx);
    const hiX = Math.max(minCx, maxCx);
    const loZ = Math.min(minCz, maxCz);
    const hiZ = Math.max(minCz, maxCz);
    const spanX = hiX - loX + 1;
    const spanZ = hiZ - loZ + 1;
    if (
      !Number.isSafeInteger(spanX) ||
      !Number.isSafeInteger(spanZ) ||
      spanX <= 0 ||
      spanZ <= 0 ||
      spanX > this.#maxQueryCells ||
      spanZ > this.#maxQueryCells ||
      !Number.isSafeInteger(spanX * spanZ) ||
      spanX * spanZ > this.#maxQueryCells
    ) {
      throw new RangeError(`queryCellsInRect span exceeds maxQueryCells (${this.#maxQueryCells})`);
    }
    if (!Number.isSafeInteger(hiX + 1) || !Number.isSafeInteger(hiZ + 1)) {
      throw new RangeError('queryCellsInRect upper bounds overflow safe integer bounds');
    }
    const worldBounds = {
      minX: loX * this.#cellSize,
      minZ: loZ * this.#cellSize,
      maxX: (hiX + 1) * this.#cellSize,
      maxZ: (hiZ + 1) * this.#cellSize,
    };
    if (
      !Number.isFinite(worldBounds.minX) ||
      !Number.isFinite(worldBounds.minZ) ||
      !Number.isFinite(worldBounds.maxX) ||
      !Number.isFinite(worldBounds.maxZ)
    ) {
      throw new RangeError('queryCellsInRect worldBounds must be finite');
    }
    const cells = [];
    const nodeIds = new Set();
    const areaKeys = new Set();

    for (let cx = loX; cx <= hiX; cx += 1) {
      for (let cz = loZ; cz <= hiZ; cz += 1) {
        cells.push({ cx, cz });
        const key = this.#cellKey(cx, cz);
        const nb = this.#nodeCells.get(key);
        if (nb) for (const id of nb) nodeIds.add(id);
        const ab = this.#areaCells.get(key);
        if (ab) for (const ak of ab) areaKeys.add(ak);
      }
    }

    const nodes = [];
    for (const id of nodeIds) {
      const entry = this.#nodes.get(id);
      if (entry && matchesEvent(entry.node.requiredEvent, activeEvents)) nodes.push(cloneSpatialRecord(entry.node));
    }
    for (const id of this.#oversizedNodes) {
      if (nodeIds.has(id)) continue;
      const entry = this.#nodes.get(id);
      if (!entry || !matchesEvent(entry.node.requiredEvent, activeEvents)) continue;
      const nBounds = {
        minX: entry.x - entry.radius,
        minZ: entry.z - entry.radius,
        maxX: entry.x + entry.radius,
        maxZ: entry.z + entry.radius,
      };
      if (rectsOverlap(nBounds, worldBounds)) nodes.push(cloneSpatialRecord(entry.node));
    }
    nodes.sort((a, b) => compareIds(a.id, b.id));

    const areas = [];
    for (const ak of areaKeys) {
      const entry = this.#areas.get(ak);
      if (entry && matchesEvent(entry.area.requiredEvent, activeEvents)) areas.push(cloneSpatialRecord(entry.area));
    }
    for (const ak of this.#oversizedAreas) {
      if (areaKeys.has(ak)) continue;
      const entry = this.#areas.get(ak);
      if (entry && matchesEvent(entry.area.requiredEvent, activeEvents) && rectsOverlap(entry.bounds, worldBounds)) {
        areas.push(cloneSpatialRecord(entry.area));
      }
    }
    areas.sort(compareAreaIndex);

    return { cells, nodes, areas };
  }

  stats() {
    return {
      nodeCount: this.#nodes.size,
      areaCount: this.#areas.size,
      cellCount: this.#nodeCells.size,
      homeCellCount: this.#nodeHomeCells.size,
      areaCellCount: this.#areaCells.size,
      oversizedNodeCount: this.#oversizedNodes.size,
      oversizedAreaCount: this.#oversizedAreas.size,
      cellSize: this.#cellSize,
      maxNodes: this.#maxNodes,
      maxAreas: this.#maxAreas,
    };
  }
}

// =====================================================================
// 4. EnvironmentClock (ServerTime / ServerEpoch / ServerWeather)
// =====================================================================

function buildRenderSettings(mode = 'historical') {
  if (mode !== 'historical') {
    throw new RangeError(`Unsupported renderProfile: ${mode}`);
  }
  return Object.freeze({
    mode,
    useColorRampOnly: true,
    allowVolumetricClouds: false,
    allowAtmosphericScattering: false,
    shadowCascadeCount: 1,
  });
}

function normalizeWind(wind) {
  if (!Array.isArray(wind) || wind.length !== 3) {
    throw new TypeError('wind must be a 3-element [x, y, z] array');
  }
  const out = new Array(3);
  for (let i = 0; i < 3; i += 1) {
    if (!Object.hasOwn(wind, i)) {
      throw new TypeError('wind must be a 3-element [x, y, z] array');
    }
    assertFinite(wind[i], `wind[${i}]`);
    out[i] = wind[i];
  }
  return out;
}

function computeSolarState(timeRatio) {
  // 0.00 = midnight (-Y), 0.25 = sunrise (+X), 0.50 = noon (+Y), 0.75 = sunset (-X)
  const angle = (timeRatio - 0.25) * 2 * Math.PI;
  const x = Math.cos(angle);
  const y = Math.sin(angle);
  const z = 0;
  const elevation = Math.asin(Math.max(-1, Math.min(1, y)));
  const azimuth = Math.atan2(z, x);
  const intensity = Math.max(0, y);
  return {
    elevation,
    azimuth,
    direction: [x, y, z],
    intensity,
  };
}

/**
 * Pure deterministic solar & wind interpolation clock driven by SWG server
 * network messages:
 *   - ServerTimeMessage    ({ timeSeconds })
 *   - ServerNowEpochTime   ({ epoch })
 *   - ServerWeatherMessage ({ index, wind: [wx, wy, wz] })
 *
 * Clock and weather depend only on server updates and explicit time steps.
 */
export class EnvironmentClock {
  #dayCycleSeconds;
  #lockedRatio;
  #windTransitionSeconds;
  #timeSeconds = 0;
  #hasServerTime = false;
  #epochSeconds = null;
  #epochAnchorLocal = null;
  #localSeconds = 0;
  #weatherIndex = 0;
  #previousWeatherIndex = 0;
  #windStart = [0, 0, 0];
  #windTarget = [0, 0, 0];
  #weatherElapsed = 0;
  #weatherDuration = 0;
  #renderSettings;

  constructor({
    dayCycleSeconds = 3600,
    lockedRatio = null,
    windTransitionSeconds = 0,
    renderProfile = 'historical',
  } = {}) {
    assertPositiveFinite(dayCycleSeconds, 'dayCycleSeconds');
    if (lockedRatio !== null && lockedRatio !== undefined) {
      assertFinite(lockedRatio, 'lockedRatio');
      if (lockedRatio < 0 || lockedRatio > 1) {
        throw new RangeError('lockedRatio must be in [0, 1]');
      }
    }
    assertNonNegativeFinite(windTransitionSeconds, 'windTransitionSeconds');

    this.#dayCycleSeconds = dayCycleSeconds;
    this.#lockedRatio = lockedRatio ?? null;
    this.#windTransitionSeconds = windTransitionSeconds;
    this.#renderSettings = buildRenderSettings(renderProfile);
  }

  get renderSettings() {
    return this.#renderSettings;
  }

  setRenderProfile(mode) {
    this.#renderSettings = buildRenderSettings(mode);
    return this.#renderSettings;
  }

  /**
   * Apply ServerTimeMessage payload ({ timeSeconds }).
   */
  applyServerTime(msg, localSeconds = this.#localSeconds) {
    const raw = typeof msg?.timeSeconds === 'bigint' ? Number(msg.timeSeconds) : msg?.timeSeconds;
    assertFinite(raw, 'timeSeconds');
    assertFinite(localSeconds, 'localSeconds');
    this.#timeSeconds = raw;
    this.#localSeconds = localSeconds;
    this.#hasServerTime = true;
    return this.sample();
  }

  /**
   * Apply ServerNowEpochTime payload ({ epoch }).
   */
  applyServerEpoch(msg, localSeconds = this.#localSeconds) {
    const raw = typeof msg?.epoch === 'bigint' ? Number(msg.epoch) : msg?.epoch;
    assertFinite(raw, 'epoch');
    assertFinite(localSeconds, 'localSeconds');
    this.#epochSeconds = raw;
    this.#epochAnchorLocal = localSeconds;
    this.#localSeconds = localSeconds;
    return this.sample();
  }

  /**
   * Apply ServerWeatherMessage payload ({ index, wind: [x, y, z] }).
   */
  applyServerWeather(msg, transitionSeconds = this.#windTransitionSeconds) {
    const index = msg?.index;
    if (!Number.isInteger(index) || index < 0 || index > 65535) {
      throw new RangeError('weather index must be an integer in [0, 65535]');
    }
    const targetWind = normalizeWind(msg?.wind);
    assertNonNegativeFinite(transitionSeconds, 'transitionSeconds');

    const currentWind = this.#interpolatedWind();
    this.#previousWeatherIndex = this.#weatherIndex;
    this.#weatherIndex = index;
    this.#windStart = currentWind;
    this.#windTarget = targetWind;
    this.#weatherElapsed = 0;
    this.#weatherDuration = transitionSeconds;
    return this.sample();
  }

  /**
   * Advance the clock deterministically by deltaSeconds.
   */
  advance(deltaSeconds) {
    assertFinite(deltaSeconds, 'deltaSeconds');
    const nextLocal = this.#localSeconds + deltaSeconds;
    const nextTime = this.#hasServerTime || deltaSeconds !== 0 ? this.#timeSeconds + deltaSeconds : this.#timeSeconds;
    assertFinite(nextLocal, 'localSeconds');
    assertFinite(nextTime, 'timeSeconds');
    this.#localSeconds = nextLocal;
    this.#timeSeconds = nextTime;
    if (this.#weatherDuration > 0) {
      this.#weatherElapsed = Math.max(0, Math.min(this.#weatherDuration, this.#weatherElapsed + deltaSeconds));
    }
    return this.sample();
  }

  #transitionProgress() {
    if (this.#weatherDuration <= 0) return 1;
    return clamp01(this.#weatherElapsed / this.#weatherDuration);
  }

  #interpolatedWind() {
    const t = this.#transitionProgress();
    const lerp = (a, b) => {
      const diff = b - a;
      return Number.isFinite(diff) ? a + diff * t : a * (1 - t) + b * t;
    };
    return [
      lerp(this.#windStart[0], this.#windTarget[0]),
      lerp(this.#windStart[1], this.#windTarget[1]),
      lerp(this.#windStart[2], this.#windTarget[2]),
    ];
  }

  sample() {
    const cycle = this.#dayCycleSeconds;
    const locked = this.#lockedRatio !== null;
    const secondsInCycle = locked ? this.#lockedRatio * cycle : euclidMod(this.#timeSeconds, cycle);
    const timeRatio = secondsInCycle / cycle;
    const totalHours = timeRatio * 24;
    const hour = Math.floor(totalHours) % 24;
    const minute = Math.floor((totalHours - hour) * 60);
    const isDay = timeRatio >= 0.25 && timeRatio < 0.75;
    const epochSeconds =
      this.#epochSeconds === null
        ? null
        : this.#epochSeconds + (this.#localSeconds - this.#epochAnchorLocal);

    const wind = this.#interpolatedWind();
    const windSpeed = Math.hypot(wind[0], wind[1], wind[2]);
    const windDirection =
      windSpeed > 0 ? [wind[0] / windSpeed, wind[1] / windSpeed, wind[2] / windSpeed] : [0, 0, 0];

    return {
      timeSeconds: this.#timeSeconds,
      hasServerTime: this.#hasServerTime,
      epochSeconds,
      cycleSeconds: cycle,
      secondsInCycle,
      timeRatio,
      locked,
      hour,
      minute,
      isDay,
      isNight: !isDay,
      solar: computeSolarState(timeRatio),
      weather: {
        index: this.#weatherIndex,
        previousIndex: this.#previousWeatherIndex,
        transitionProgress: this.#transitionProgress(),
        wind,
        targetWind: [...this.#windTarget],
        windSpeed,
        windDirection,
      },
      renderSettings: this.#renderSettings,
    };
  }

  snapshot() {
    return {
      dayCycleSeconds: this.#dayCycleSeconds,
      lockedRatio: this.#lockedRatio,
      windTransitionSeconds: this.#windTransitionSeconds,
      timeSeconds: this.#timeSeconds,
      hasServerTime: this.#hasServerTime,
      epochSeconds: this.#epochSeconds,
      epochAnchorLocal: this.#epochAnchorLocal,
      localSeconds: this.#localSeconds,
      weatherIndex: this.#weatherIndex,
      previousWeatherIndex: this.#previousWeatherIndex,
      windStart: [...this.#windStart],
      windTarget: [...this.#windTarget],
      weatherElapsed: this.#weatherElapsed,
      weatherDuration: this.#weatherDuration,
      renderSettings: { ...this.#renderSettings },
    };
  }

  static fromSnapshot(state) {
    if (!state || typeof state !== 'object') throw new TypeError('state must be an object');
    const clock = new EnvironmentClock({
      dayCycleSeconds: state.dayCycleSeconds,
      lockedRatio: state.lockedRatio,
      windTransitionSeconds: state.windTransitionSeconds,
      renderProfile: state.renderSettings?.mode ?? 'historical',
    });
    assertFinite(state.timeSeconds, 'timeSeconds');
    assertFinite(state.localSeconds ?? 0, 'localSeconds');
    assertNonNegativeFinite(state.weatherElapsed ?? 0, 'weatherElapsed');
    assertNonNegativeFinite(state.weatherDuration ?? 0, 'weatherDuration');
    const epochSeconds = state.epochSeconds ?? null;
    if (epochSeconds !== null) assertFinite(epochSeconds, 'epochSeconds');
    const epochAnchorLocal = state.epochAnchorLocal ?? null;
    if (epochAnchorLocal !== null) assertFinite(epochAnchorLocal, 'epochAnchorLocal');
    if (epochSeconds !== null && epochAnchorLocal === null) {
      throw new RangeError('epochAnchorLocal must be finite when epochSeconds is set');
    }
    const weatherIndex = state.weatherIndex ?? 0;
    if (!Number.isInteger(weatherIndex) || weatherIndex < 0 || weatherIndex > 65535) {
      throw new RangeError('weatherIndex must be an integer in [0, 65535]');
    }
    const previousWeatherIndex = state.previousWeatherIndex ?? 0;
    if (!Number.isInteger(previousWeatherIndex) || previousWeatherIndex < 0 || previousWeatherIndex > 65535) {
      throw new RangeError('previousWeatherIndex must be an integer in [0, 65535]');
    }
    clock.#timeSeconds = state.timeSeconds;
    clock.#hasServerTime = Boolean(state.hasServerTime);
    clock.#epochSeconds = epochSeconds;
    clock.#epochAnchorLocal = epochAnchorLocal;
    clock.#localSeconds = state.localSeconds ?? 0;
    clock.#weatherIndex = weatherIndex;
    clock.#previousWeatherIndex = previousWeatherIndex;
    clock.#windStart = normalizeWind(state.windStart ?? [0, 0, 0]);
    clock.#windTarget = normalizeWind(state.windTarget ?? [0, 0, 0]);
    clock.#weatherElapsed = state.weatherElapsed ?? 0;
    clock.#weatherDuration = state.weatherDuration ?? 0;
    return clock;
  }
}
