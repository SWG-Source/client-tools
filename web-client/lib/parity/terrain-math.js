// Tier-0 procedural terrain math & shader family blending parity helpers.
// Pure, zero-dependency, browser/Node-safe ESM using Math.fround single precision.
//
// Cross-referenced existing JS & native C++ sources:
//   - lib/terrain/index.js (ORIGIN_OFFSET=2, UPPER_PAD=2, Terrain.lotExtent, Terrain.height)
//   - lib/terrain/lod.js (TILE_PATTERNS[0], chunkExtent, chunkMesh)
//   - lib/terrain/surface.js (SFAM shader family weights)
//   - native/source/engine/shared/library/sharedTerrain/src/shared/generator/TerrainGenerator.cpp
//       TerrainGenerator::generatePlaneAndVertexNormals (lines 2000-2069)
//   - native/source/engine/client/library/clientTerrain/src/shared/appearance/
//       ClientProceduralTerrainAppearance_ClientChunk.cpp
//         fanNormal (lines 54-70)
//         constructionIndirectionArray (lines 97-108)
//         m_boxExtent & bounding sphere + 0.001f pad (lines 698-826)
//       ClientProceduralTerrainAppearance_ShaderSet.cpp
//         IBP_center constructionTileIndexArrays (lines 87-96)
//
// Normal calculation defaults to native TerrainGenerator::generatePlaneAndVertexNormals
// (s_fanNormals = false). Setting useFanNormals=true enables ClientChunk fanNormal.

const f = Math.fround;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export const DEFAULT_ORIGIN_OFFSET = 2;
export const DEFAULT_UPPER_PAD = 2;
export const DEFAULT_SPHERE_PAD = f(0.001);
export const DEFAULT_MAX_SPLAT_LAYERS = 4;

// ClientChunk.cpp constructionIndirectionArray pole offsets [ox, oz] from tile SW pole.
export const TILE_FAN_OFFSETS = Object.freeze([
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

// ShaderSet.cpp IBP_center 8-triangle fan index order (24 indices).
const CENTER_FAN_TRIANGLES = Object.freeze([
  0, 1, 2,
  0, 2, 3,
  0, 3, 4,
  0, 4, 5,
  0, 5, 6,
  0, 6, 7,
  0, 7, 8,
  0, 8, 1,
]);

function assertFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
}

function assertPositiveFinite(value, name) {
  assertFinite(value, name);
  if (value <= 0) throw new RangeError(`${name} must be > 0`);
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function assertHeightsGrid(heights, poles) {
  assertPositiveInteger(poles, 'poles');
  if (!heights) {
    throw new RangeError(`heights must contain at least ${poles * poles} entries`);
  }
  if (ArrayBuffer.isView(heights)) {
    try {
      const backing = heights.buffer;
      if (!backing || backing.detached) {
        throw new RangeError('heights must not use a detached ArrayBuffer');
      }
    } catch {
      throw new RangeError('heights must not use a detached ArrayBuffer');
    }
  }
  if (heights.length < poles * poles) {
    throw new RangeError(`heights must contain at least ${poles * poles} entries`);
  }
}

// =====================================================================
// 1. Vertex normals (TerrainGenerator.cpp + optional ClientChunk fanNormal)
// =====================================================================

/**
 * Compute normalized per-pole vertex normals for a procedural chunk height grid
 * (including its 2-pole border pad).
 *
 * Historical default matches TerrainGenerator::generatePlaneAndVertexNormals
 * (TerrainGenerator.cpp:2000-2069).
 * When options.useFanNormals === true, interior poles inside the active tile
 * region [originOffset+1 .. originOffset+2*tilesPerChunk-1] use ClientChunk.cpp's
 * fanNormal (lines 54-70), leaving perimeter poles untouched for LOD stitching.
 *
 * Returns Float32Array(poles * poles * 3) of unit normals [nx, ny, nz].
 * If options.stripPad === true, returns only the active (2*tilesPerChunk+1)^2 region.
 */
export function computeTileVertexNormals(heights, {
  poles,
  distanceBetweenPoles,
  originOffset = DEFAULT_ORIGIN_OFFSET,
  tilesPerChunk,
  useFanNormals = false,
  stripPad = false,
} = {}) {
  assertPositiveInteger(poles, 'poles');
  assertHeightsGrid(heights, poles);
  assertPositiveFinite(distanceBetweenPoles, 'distanceBetweenPoles');
  if (!Number.isInteger(originOffset) || originOffset < 0) {
    throw new RangeError('originOffset must be a non-negative integer');
  }
  if (stripPad || useFanNormals) {
    assertPositiveInteger(tilesPerChunk, 'tilesPerChunk');
    const lastRequired = originOffset + 2 * tilesPerChunk;
    if (lastRequired >= poles) {
      throw new RangeError('tilesPerChunk and originOffset exceed height grid dimensions');
    }
  }

  const d = f(distanceBetweenPoles);
  const negD = f(-d);
  const total = poles * poles;
  if (poles === 1) {
    assertFinite(f(heights[0]), 'heights[0]');
  }
  const normals = new Float32Array(total * 3);

  // TerrainGenerator::generatePlaneAndVertexNormals (lines 2020-2050).
  for (let z = 0; z < poles - 1; z += 1) {
    const row0 = z * poles;
    const row1 = (z + 1) * poles;
    for (let x = 0; x < poles - 1; x += 1) {
      const h00 = f(heights[row0 + x]);
      const h10 = f(heights[row0 + x + 1]);
      const h01 = f(heights[row1 + x]);
      const h11 = f(heights[row1 + x + 1]);
      if (!Number.isFinite(h00) || !Number.isFinite(h10) || !Number.isFinite(h01) || !Number.isFinite(h11)) {
        throw new RangeError('heights must contain only finite numbers');
      }

      // v20 = (-d, h01 - h10, d)
      // v01 = ( d, h11 - h01, 0)
      // v32 = ( d, h10 - h00, 0)
      const v20y = f(h01 - h10);
      const v01y = f(h11 - h01);
      const v32y = f(h10 - h00);

      // normal_ur = v20 x v01 = (-d * v01y, d * d, -d * v01y - d * v20y)
      const urX = f(negD * v01y);
      const urY = f(d * d);
      const urZ = f(f(negD * v01y) - f(v20y * d));

      // normal_ll = v20 x v32 = (-d * v32y, d * d, -d * v32y - d * v20y)
      const llX = f(negD * v32y);
      const llY = f(d * d);
      const llZ = f(f(negD * v32y) - f(v20y * d));

      // Add normal_ur to (x, z+1), (x+1, z+1), (x+1, z).
      const i01 = (row1 + x) * 3;
      const i11 = (row1 + x + 1) * 3;
      const i10 = (row0 + x + 1) * 3;
      const i00 = (row0 + x) * 3;

      normals[i01] = f(normals[i01] + urX);
      normals[i01 + 1] = f(normals[i01 + 1] + urY);
      normals[i01 + 2] = f(normals[i01 + 2] + urZ);

      normals[i11] = f(normals[i11] + urX);
      normals[i11 + 1] = f(normals[i11 + 1] + urY);
      normals[i11 + 2] = f(normals[i11 + 2] + urZ);

      normals[i10] = f(normals[i10] + urX);
      normals[i10 + 1] = f(normals[i10 + 1] + urY);
      normals[i10 + 2] = f(normals[i10 + 2] + urZ);

      // Add normal_ll to (x+1, z), (x, z), (x, z+1).
      normals[i10] = f(normals[i10] + llX);
      normals[i10 + 1] = f(normals[i10 + 1] + llY);
      normals[i10 + 2] = f(normals[i10 + 2] + llZ);

      normals[i00] = f(normals[i00] + llX);
      normals[i00 + 1] = f(normals[i00 + 1] + llY);
      normals[i00 + 2] = f(normals[i00 + 2] + llZ);

      normals[i01] = f(normals[i01] + llX);
      normals[i01 + 1] = f(normals[i01 + 1] + llY);
      normals[i01 + 2] = f(normals[i01 + 2] + llZ);
    }
  }

  // Normalize all poles (safe fallback to +Y on degenerate zero-length sum).
  for (let i = 0; i < total; i += 1) {
    const o = i * 3;
    const nx = normals[o];
    const ny = normals[o + 1];
    const nz = normals[o + 2];
    const mag = Math.hypot(nx, ny, nz);
    if (Number.isFinite(mag) && mag > 0) {
      normals[o] = f(nx / mag);
      normals[o + 1] = f(ny / mag);
      normals[o + 2] = f(nz / mag);
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  }

  // Optional ClientChunk.cpp fanNormal refinement (strictly opt-in; perimeter preserved).
  if (useFanNormals) {
    const first = originOffset;
    const last = originOffset + 2 * tilesPerChunk;
    const twoD = f(2 * d);
    const eightD = f(8 * d);
    for (let z = first + 1; z < last; z += 1) {
      for (let x = first + 1; x < last; x += 1) {
        const dx = f(f(heights[z * poles + (x - 1)]) - f(heights[z * poles + (x + 1)]));
        const dz = f(f(heights[(z - 1) * poles + x]) - f(heights[(z + 1) * poles + x]));
        let sx = dx;
        let sy = twoD;
        let sz = dz;
        if ((((x - originOffset) ^ (z - originOffset)) & 1) === 0) {
          const a = f(f(heights[(z - 1) * poles + (x - 1)]) - f(heights[(z + 1) * poles + (x + 1)]));
          const b = f(f(heights[(z + 1) * poles + (x - 1)]) - f(heights[(z - 1) * poles + (x + 1)]));
          sx = f(f(f(2 * dx) + a) + b);
          sy = eightD;
          sz = f(f(f(2 * dz) + a) - b);
        }
        const mag = Math.hypot(sx, sy, sz);
        if (Number.isFinite(mag) && mag > 0) {
          const o = (z * poles + x) * 3;
          normals[o] = f(sx / mag);
          normals[o + 1] = f(sy / mag);
          normals[o + 2] = f(sz / mag);
        }
      }
    }
  }

  if (!stripPad) return normals;

  const activeWidth = 2 * tilesPerChunk + 1;
  const out = new Float32Array(activeWidth * activeWidth * 3);
  for (let j = 0; j < activeWidth; j += 1) {
    const srcZ = j + originOffset;
    for (let i = 0; i < activeWidth; i += 1) {
      const srcX = i + originOffset;
      const srcO = (srcZ * poles + srcX) * 3;
      const dstO = (j * activeWidth + i) * 3;
      out[dstO] = normals[srcO];
      out[dstO + 1] = normals[srcO + 1];
      out[dstO + 2] = normals[srcO + 2];
    }
  }
  return out;
}

// =====================================================================
// 2. Chunk Bounding Box & Sphere (tile poles only, no pad leakage)
// =====================================================================

/**
 * Compute exact AABB and bounding sphere for a terrain chunk over its active
 * tile poles [originOffset .. originOffset + 2*tilesPerChunk], strictly
 * excluding the 2-pole normal calculation pad.
 *
 * Mirrors ClientProceduralTerrainAppearance_ClientChunk.cpp:698-826
 * (including +0.001f sphere radius pad) and lib/terrain/index.js lotExtent.
 */
export function computeChunkBoundingBox(heights, {
  tilesPerChunk,
  chunkWidth,
  originX = 0,
  originZ = 0,
  originOffset = DEFAULT_ORIGIN_OFFSET,
  upperPad = DEFAULT_UPPER_PAD,
  poles,
  spherePad = DEFAULT_SPHERE_PAD,
} = {}) {
  assertPositiveInteger(tilesPerChunk, 'tilesPerChunk');
  assertPositiveFinite(chunkWidth, 'chunkWidth');
  assertFinite(originX, 'originX');
  assertFinite(originZ, 'originZ');
  if (!Number.isInteger(originOffset) || originOffset < 0) {
    throw new RangeError('originOffset must be a non-negative integer');
  }
  if (!Number.isInteger(upperPad) || upperPad < 0) {
    throw new RangeError('upperPad must be a non-negative integer');
  }
  if (!Number.isFinite(spherePad) || spherePad < 0) {
    throw new RangeError('spherePad must be a non-negative finite number');
  }

  const expectedPoles = poles ?? (2 * tilesPerChunk + originOffset + upperPad);
  assertHeightsGrid(heights, expectedPoles);
  const end = originOffset + 2 * tilesPerChunk;
  if (end >= expectedPoles) {
    throw new RangeError('active tile span exceeds grid poles');
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (let j = originOffset; j <= end; j += 1) {
    const row = j * expectedPoles;
    for (let i = originOffset; i <= end; i += 1) {
      const y = f(heights[row + i]);
      if (!Number.isFinite(y)) {
        throw new RangeError('heights must contain only finite numbers in active tile span');
      }
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const cw = f(chunkWidth);
  const minX = f(originX);
  const minZ = f(originZ);
  const maxX = f(minX + cw);
  const maxZ = f(minZ + cw);

  const cx = f(minX + f(cw * f(0.5)));
  const cy = f(minY + f((maxY - minY) * 0.5));
  const cz = f(minZ + f(cw * f(0.5)));
  const ex = f(cw * f(0.5));
  const ey = (maxY - minY) * 0.5;
  const ez = f(cw * f(0.5));
  const baseRadius = f(Math.hypot(ex, ey, ez));
  const radius = f(baseRadius + f(spherePad));

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [cx, cy, cz],
    radius,
    sphere: {
      center: [cx, cy, cz],
      radius,
    },
    activePoleSpan: [originOffset, end],
  };
}

// =====================================================================
// 3. Deterministic Shader / Color Family Blending
// =====================================================================

/**
 * Normalize weighted terrain shader/color family layers with deterministic
 * ordering, zero-weight guard, exact sum-to-1 normalization, and top-K splat
 * reduction matching WebGL2 texture-unit limits.
 */
export function blendTerrainLayers(rawLayers, {
  maxLayers = DEFAULT_MAX_SPLAT_LAYERS,
  clampNegative = false,
  fallbackLayer = null,
} = {}) {
  if (!Array.isArray(rawLayers)) {
    throw new TypeError('layers must be an array');
  }
  assertPositiveInteger(maxLayers, 'maxLayers');

  const positive = [];
  let maxWeight = 0;

  for (let i = 0; i < rawLayers.length; i += 1) {
    if (!Object.hasOwn(rawLayers, i)) {
      throw new TypeError(`layers[${i}] must be an object`);
    }
    const item = rawLayers[i];
    if (!item || typeof item !== 'object') {
      throw new TypeError(`layers[${i}] must be an object`);
    }
    const rawWeight = item.weight;
    assertFinite(rawWeight, `layers[${i}].weight`);
    if (rawWeight < 0 && !clampNegative) {
      throw new RangeError(`layers[${i}].weight must be >= 0`);
    }
    const weight = rawWeight > 0 ? f(rawWeight) : 0;
    if (weight === 0) continue;
    assertFinite(weight, `layers[${i}].weight`);

    if (weight > maxWeight) maxWeight = weight;
    const id = item.id ?? item.family ?? i;
    const priority = item.priority ?? 0;
    assertFinite(priority, `layers[${i}].priority`);

    let color = null;
    if (item.color != null) {
      if (!Array.isArray(item.color) || item.color.length < 3) {
        throw new TypeError(`layers[${i}].color must be [r, g, b] or [r, g, b, a]`);
      }
      if (!Object.hasOwn(item.color, 0) || !Object.hasOwn(item.color, 1) || !Object.hasOwn(item.color, 2)) {
        throw new TypeError(`layers[${i}].color must be [r, g, b] or [r, g, b, a]`);
      }
      if (item.color.length >= 4 && !Object.hasOwn(item.color, 3)) {
        throw new TypeError(`layers[${i}].color must be [r, g, b] or [r, g, b, a]`);
      }
      color = [
        f(item.color[0]),
        f(item.color[1]),
        f(item.color[2]),
        f(item.color.length >= 4 ? item.color[3] : 1),
      ];
      for (let cIdx = 0; cIdx < 4; cIdx += 1) {
        assertFinite(color[cIdx], `layers[${i}].color[${cIdx}]`);
      }
    }

    positive.push({
      id,
      family: item.family ?? null,
      priority,
      rawWeight: weight,
      color,
    });
  }

  if (positive.length === 0 || maxWeight <= 0) {
    if (fallbackLayer) {
      let fbColor = null;
      if (fallbackLayer.color != null) {
        if (!Array.isArray(fallbackLayer.color) || fallbackLayer.color.length < 3) {
          throw new TypeError('fallbackLayer.color must be [r, g, b] or [r, g, b, a]');
        }
        if (!Object.hasOwn(fallbackLayer.color, 0) || !Object.hasOwn(fallbackLayer.color, 1) || !Object.hasOwn(fallbackLayer.color, 2)) {
          throw new TypeError('fallbackLayer.color must be [r, g, b] or [r, g, b, a]');
        }
        if (fallbackLayer.color.length >= 4 && !Object.hasOwn(fallbackLayer.color, 3)) {
          throw new TypeError('fallbackLayer.color must be [r, g, b] or [r, g, b, a]');
        }
        fbColor = [
          f(fallbackLayer.color[0]),
          f(fallbackLayer.color[1]),
          f(fallbackLayer.color[2]),
          f(fallbackLayer.color.length >= 4 ? fallbackLayer.color[3] : 1),
        ];
        for (let cIdx = 0; cIdx < 4; cIdx += 1) {
          assertFinite(fbColor[cIdx], `fallbackLayer.color[${cIdx}]`);
        }
      }
      return {
        layers: [{
          id: fallbackLayer.id ?? fallbackLayer.family ?? 'fallback',
          family: fallbackLayer.family ?? null,
          weight: 1,
          rawWeight: 0,
          color: fbColor,
        }],
        droppedCount: 0,
        totalWeight: 0,
        normalizedSum: 1,
        blendedColor: fbColor ? [...fbColor] : null,
      };
    }
    return {
      layers: [],
      droppedCount: 0,
      totalWeight: 0,
      normalizedSum: 0,
      blendedColor: [0, 0, 0, 0],
    };
  }

  // Deterministic tie-breaking: weight desc, priority asc, id/family lexicographic asc.
  const idStr = (id) => {
    if (typeof id === 'string') return id;
    if (typeof id === 'number' || typeof id === 'bigint' || typeof id === 'boolean') return String(id);
    return '';
  };
  positive.sort((a, b) => {
    if (b.rawWeight !== a.rawWeight) return b.rawWeight - a.rawWeight;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return idStr(a.id).localeCompare(idStr(b.id));
  });

  const kept = positive.slice(0, maxLayers);
  const droppedCount = Math.max(0, positive.length - kept.length);

  let keptMax = 0;
  let keptTotal = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const rw = kept[i].rawWeight;
    if (rw > keptMax) keptMax = rw;
    keptTotal += rw;
  }
  const scaledTotal = Number.isFinite(keptTotal)
    ? keptTotal
    : kept.reduce((sum, entry) => sum + entry.rawWeight / keptMax, 0);

  const normalized = [];
  let weightSum = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const ratio = Number.isFinite(keptTotal)
      ? kept[i].rawWeight / keptTotal
      : (kept[i].rawWeight / keptMax) / scaledTotal;
    const w = f(ratio);
    weightSum = f(weightSum + w);
    normalized.push({
      id: kept[i].id,
      family: kept[i].family,
      weight: w,
      rawWeight: kept[i].rawWeight,
      color: kept[i].color,
    });
  }

  // Correct float32 rounding residual on dominant layer so sum === 1 cleanly.
  if (normalized.length > 0 && weightSum !== 1) {
    const adjusted = clamp01(f(normalized[0].weight + f(1 - weightSum)));
    normalized[0].weight = adjusted;
    weightSum = 0;
    for (let i = 0; i < normalized.length; i += 1) weightSum = f(weightSum + normalized[i].weight);
  }

  let hasColor = false;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const c = normalized[i].color;
    if (!c) continue;
    hasColor = true;
    const w = normalized[i].weight;
    r = f(r + f(c[0] * w));
    g = f(g + f(c[1] * w));
    b = f(b + f(c[2] * w));
    a = f(a + f(c[3] * w));
  }

  return {
    layers: normalized,
    droppedCount,
    totalWeight: keptTotal,
    normalizedSum: weightSum,
    blendedColor: hasColor ? [r, g, b, a] : null,
  };
}

// =====================================================================
// 4. Classic LOD transitions
// =====================================================================

/**
 * Classic switches LOD in discrete steps, matching
 * ClientProceduralTerrainAppearance_LevelOfDetail.cpp.
 */
export function selectLodTransitionMorph(distance, lodStart, lodEnd, {
  profile = 'historical',
  curve = 'smoothstep',
} = {}) {
  assertFinite(distance, 'distance');
  assertFinite(lodStart, 'lodStart');
  assertFinite(lodEnd, 'lodEnd');
  if (distance < 0) throw new RangeError('distance must be >= 0');
  if (lodStart < 0) throw new RangeError('lodStart must be >= 0');
  if (lodEnd <= lodStart) throw new RangeError('lodEnd must be > lodStart');
  if (profile !== 'historical') {
    throw new RangeError(`Unsupported LOD morph profile: ${profile}`);
  }
  if (curve !== 'linear' && curve !== 'smoothstep') {
    throw new RangeError(`Unsupported morph curve: ${curve}`);
  }

  return {
    profile,
    enabled: false,
    morph: 0,
    rawT: 0,
  };
}

/**
 * Interpolate fine vertex height toward coarse LOD height by morph factor [0, 1].
 */
export function morphVertexHeight(fineHeight, coarseHeight, morph) {
  assertFinite(fineHeight, 'fineHeight');
  assertFinite(coarseHeight, 'coarseHeight');
  assertFinite(morph, 'morph');
  const t = clamp01(f(morph));
  const fine = f(fineHeight);
  const coarse = f(coarseHeight);
  return f(fine + f(f(coarse - fine) * t));
}

// =====================================================================
// 5. Exact 8-Triangle Center-Pole Tile Fan Indices
// =====================================================================

/**
 * Generate the exact 8-triangle center-pole fan indices (24 elements) for a
 * terrain tile, matching lib/terrain/index.js Terrain.height(x, z),
 * ClientChunk.cpp constructionIndirectionArray, and ShaderSet.cpp IBP_center.
 *
 * - Without gridWidth: returns local fan-relative indices (0..8).
 * - With gridWidth: maps indices into the row-major pole grid at tile (tileX, tileZ)
 *   with optional originOffset (default 0 for unpadded mesh grids, 2 for padded grids).
 */
export function tileFanTriangleIndices(tileX = 0, tileZ = 0, gridWidth, { originOffset = 0 } = {}) {
  if (!Number.isInteger(tileX) || tileX < 0 || !Number.isInteger(tileZ) || tileZ < 0) {
    throw new RangeError('tileX and tileZ must be non-negative integers');
  }
  if (!Number.isInteger(originOffset) || originOffset < 0) {
    throw new RangeError('originOffset must be a non-negative integer');
  }

  if (gridWidth === undefined) {
    return Uint16Array.from(CENTER_FAN_TRIANGLES);
  }

  assertPositiveInteger(gridWidth, 'gridWidth');
  const baseX = originOffset + 2 * tileX;
  const baseZ = originOffset + 2 * tileZ;
  if (baseX + 2 >= gridWidth || baseZ + 2 >= gridWidth) {
    throw new RangeError('tile coordinates exceed gridWidth');
  }

  const out = gridWidth * gridWidth > 65535 ? new Uint32Array(24) : new Uint16Array(24);
  for (let i = 0; i < 24; i += 1) {
    const [ox, oz] = TILE_FAN_OFFSETS[CENTER_FAN_TRIANGLES[i]];
    out[i] = (baseZ + oz) * gridWidth + baseX + ox;
  }
  return out;
}

/**
 * Evaluate barycentric height inside a tile's exact 8-triangle center-pole fan
 * using normalized local coordinates u, v in [-1, 1], matching Terrain.height(x, z)
 * in lib/terrain/index.js lines 114-120.
 */
export function sampleTileFanHeight(heights, poleStride, tileX, tileZ, u, v, originOffset = DEFAULT_ORIGIN_OFFSET) {
  assertHeightsGrid(heights, poleStride);
  if (!Number.isInteger(tileX) || tileX < 0 || !Number.isInteger(tileZ) || tileZ < 0) {
    throw new RangeError('tileX and tileZ must be non-negative integers');
  }
  if (!Number.isInteger(originOffset) || originOffset < 0) {
    throw new RangeError('originOffset must be a non-negative integer');
  }
  assertFinite(u, 'u');
  assertFinite(v, 'v');
  const ci = originOffset + 2 * tileX + 1;
  const cj = originOffset + 2 * tileZ + 1;
  if (ci - 1 < 0 || cj - 1 < 0 || ci + 1 >= poleStride || cj + 1 >= poleStride) {
    throw new RangeError('tile coordinates exceed poleStride');
  }
  const si = u < 0 ? -1 : 1;
  const sj = v < 0 ? -1 : 1;
  const a = Math.min(1, Math.abs(u));
  const b = Math.min(1, Math.abs(v));
  const at = (i, j) => {
    const h = f(heights[j * poleStride + i]);
    assertFinite(h, `heights[${j * poleStride + i}]`);
    return h;
  };
  const c = at(ci, cj);
  const k = at(ci + si, cj + sj);
  if (a >= b) {
    return (1 - a) * c + (a - b) * at(ci + si, cj) + b * k;
  }
  return (1 - b) * c + (b - a) * at(ci, cj + sj) + a * k;
}
