// Tier-0 terrain flora, water surface & WorldSnapshot diff parity helpers.
// Pure, zero-dependency, browser/Node-safe ESM (no DOM or Node-only APIs).
//
// Cross-referenced existing JS & native C++ sources:
//   - lib/terrain/index.js (waterLots WMAP bitmask, Terrain.chunkIndex)
//   - lib/terrain/flora.js (CoordinateHash mix/choose, RandomGenerator seeding, tile border)
//   - lib/terrain/fractal.js (RandomGenerator: Numerical Recipes ran1)
//   - lib/snapshot.js (WorldSnapshot node shape)
//   - lib/buildout.js (BigInt v2 node ids)
//   - native/source/engine/shared/library/sharedTerrain/src/shared/appearance/
//       ProceduralTerrainAppearanceTemplate.cpp (getWaterHeight, lines 500-530)
//   - native/source/engine/shared/library/sharedTerrain/src/shared/core/
//       WaterTypeManager.cpp (water type transparency flag)

import { RandomGenerator } from '../terrain/fractal.js';

const f = Math.fround;
const TWO_PI = f(2 * Math.PI);
const INV_RAND_DENOM = 2147483648;
const CLASSIC_FLORA = Object.freeze({ profile: 'historical', densityMultiplier: 1 });
const DEFAULT_SWIM_THRESHOLD = f(1.25);
const DEFAULT_MAX_WALKABLE_RADIANS = Math.PI / 4; // 45 deg (grade = 1.0)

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

// ProceduralTerrainAppearance::calculateChunkX / lib/terrain/index.js chunkIndex:
// zero is not skipped inconsistently; negative coordinates step down one chunk.
export function swgChunkIndex(coord, chunkWidth) {
  assertFinite(coord, 'coord');
  assertPositiveFinite(chunkWidth, 'chunkWidth');
  const fc = f(coord);
  const fw = f(chunkWidth);
  const q = Number.isFinite(fc) && fw > 0 ? f(fc / fw) : coord / chunkWidth;
  return coord >= 0 ? Math.floor(q) : Math.ceil(q) - 1;
}

// =====================================================================
// 1. Water Surface Evaluation (WMAP lot + global + local overrides)
// =====================================================================

function isSafeArrayView(value) {
  if (!ArrayBuffer.isView(value)) return true;
  try {
    const backing = value.buffer;
    return Boolean(backing && !backing.detached);
  } catch {
    return false;
  }
}

function testBakedWaterLot(bakedWaterLot, cx, cz) {
  if (!bakedWaterLot) return null;
  if (typeof bakedWaterLot === 'function') return Boolean(bakedWaterLot(cx, cz));
  const { bits, stride, rows, half } = bakedWaterLot;
  if (
    !bits ||
    !isSafeArrayView(bits) ||
    !Number.isInteger(stride) ||
    !Number.isInteger(rows) ||
    !Number.isInteger(half) ||
    stride <= 0 ||
    rows <= 0 ||
    half < 0 ||
    typeof bits.length !== 'number' ||
    bits.length < stride * rows
  ) {
    throw new Error('Invalid or truncated bakedWaterLot WMAP descriptor');
  }
  const x = cx + half;
  const z = cz + half;
  if (x < 0 || x >= stride * 8 || z < 0 || z >= rows) return false;
  return (bits[z * stride + (x >> 3)] & (1 << (x & 7))) !== 0;
}

function localWaterContains(entry, x, z) {
  if (typeof entry.contains === 'function') return Boolean(entry.contains(x, z));
  if (Array.isArray(entry.rect) && entry.rect.length >= 4) {
    for (let i = 0; i < 4; i += 1) {
      if (!Object.hasOwn(entry.rect, i) || typeof entry.rect[i] !== 'number' || !Number.isFinite(entry.rect[i])) {
        return false;
      }
    }
    const x0 = Math.min(entry.rect[0], entry.rect[2]);
    const x1 = Math.max(entry.rect[0], entry.rect[2]);
    const z0 = Math.min(entry.rect[1], entry.rect[3]);
    const z1 = Math.max(entry.rect[1], entry.rect[3]);
    return x >= x0 && x <= x1 && z >= z0 && z <= z1;
  }
  if (entry.circle && typeof entry.circle === 'object') {
    if (
      typeof entry.circle.x !== 'number' || !Number.isFinite(entry.circle.x) ||
      typeof entry.circle.z !== 'number' || !Number.isFinite(entry.circle.z) ||
      typeof entry.circle.radius !== 'number' || !Number.isFinite(entry.circle.radius)
    ) {
      return false;
    }
    const dx = x - entry.circle.x;
    const dz = z - entry.circle.z;
    const r = Math.max(0, entry.circle.radius);
    return dx * dx + dz * dz <= r * r;
  }
  return false;
}

/**
 * Evaluate water surface height, depth, submerged, and swimming flags at (x, z, groundY).
 * Combines:
 *   1. Baked WMAP lot lookup (exact bit ordering from lib/terrain/index.js waterLots).
 *   2. Global water table (useGlobalWater + globalWaterHeight).
 *   3. Local water table overrides (highest matching surface wins, matching
 *      ProceduralTerrainAppearanceTemplate::getWaterHeight lines 500-530).
 */
export function evaluateWaterSurfaceAt(x, z, groundY, {
  chunkWidth = 64,
  bakedWaterLot = null,
  useGlobalWater = false,
  globalWaterHeight = 0,
  requireBakedLotForGlobal = false,
  localWaters = [],
  ignoreNonTransparentWater = false,
  swimThreshold = DEFAULT_SWIM_THRESHOLD,
} = {}) {
  assertFinite(x, 'x');
  assertFinite(z, 'z');
  assertFinite(groundY, 'groundY');
  assertPositiveFinite(chunkWidth, 'chunkWidth');
  assertFinite(globalWaterHeight, 'globalWaterHeight');
  assertNonNegativeFinite(swimThreshold, 'swimThreshold');
  if (!Array.isArray(localWaters)) throw new TypeError('localWaters must be an array');

  const fx = f(x);
  const fz = f(z);
  const fy = f(groundY);
  const lotX = swgChunkIndex(Number.isFinite(fx) ? fx : x, chunkWidth);
  const lotZ = swgChunkIndex(Number.isFinite(fz) ? fz : z, chunkWidth);
  const bakedWet = testBakedWaterLot(bakedWaterLot, lotX, lotZ);

  let hasWater = false;
  let waterHeight = -Infinity;
  let source = 'none';
  let waterType = 'invalid';

  if (useGlobalWater && (!requireBakedLotForGlobal || bakedWet === true)) {
    waterHeight = f(globalWaterHeight);
    hasWater = true;
    source = 'global';
    waterType = 'water';
  }

  for (let i = 0; i < localWaters.length; i += 1) {
    if (!Object.hasOwn(localWaters, i)) continue;
    const entry = localWaters[i];
    if (!entry || typeof entry !== 'object') continue;
    if (ignoreNonTransparentWater && entry.transparent === false) continue;
    if (!localWaterContains(entry, fx, fz)) continue;
    assertFinite(entry.height, `localWaters[${i}].height`);
    const h = f(entry.height);
    if (!hasWater || h > waterHeight) {
      waterHeight = h;
      hasWater = true;
      source = 'local';
      waterType = entry.waterType ?? 'water';
    }
  }

  if (!hasWater) {
    return {
      hasWater: false,
      waterHeight: null,
      depth: 0,
      submerged: false,
      swimming: false,
      lotX,
      lotZ,
      bakedWet,
      source: 'none',
      waterType: 'invalid',
    };
  }

  const depth = fy < waterHeight ? f(waterHeight - fy) : 0;
  const submerged = fy < waterHeight;
  const swimming = submerged && depth >= f(swimThreshold);

  return {
    hasWater: true,
    waterHeight,
    depth,
    submerged,
    swimming,
    lotX,
    lotZ,
    bakedWet,
    source,
    waterType,
  };
}

// =====================================================================
// 2. DeterministicFloraSeeder (SWG RandomGenerator chunk-local PRNG)
// =====================================================================

function hashChunkSeed(cx, cz, worldSeed) {
  // Deterministic 31-bit integer mix consistent with SWG integer mixing.
  let h = (Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 19349663) ^ Math.imul(worldSeed | 0, 83492791)) | 0;
  h = (h + (h << 12)) | 0;
  h ^= h >>> 22;
  h = (h + (h << 4)) | 0;
  h ^= h >>> 9;
  return (h & 0x7fffffff) || 1;
}

function chooseWeightedFamily(families, unitDraw) {
  if (!families.length) return null;
  let total = 0;
  let maxW = 0;
  for (let i = 0; i < families.length; i += 1) {
    const w = families[i].weight ?? 1;
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
      if (w > maxW) maxW = w;
      total += w;
    }
  }
  if (maxW <= 0) return families[0];
  const useScaled = !Number.isFinite(total);
  const effectiveTotal = useScaled
    ? families.reduce((s, fam) => {
      const w = fam.weight ?? 1;
      return typeof w === 'number' && Number.isFinite(w) && w > 0 ? s + w / maxW : s;
    }, 0)
    : total;
  let target = f(unitDraw) * effectiveTotal;
  for (let i = 0; i < families.length; i += 1) {
    const rawW = families[i].weight ?? 1;
    const w = typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0 ? (useScaled ? rawW / maxW : rawW) : 0;
    if (target <= w) return families[i];
    target -= w;
  }
  return families[families.length - 1];
}

function isExcludedPoint(mask, x, z) {
  if (!mask) return false;
  if (typeof mask === 'function') return Boolean(mask(x, z));
  if (typeof mask.isExcluded === 'function') return Boolean(mask.isExcluded(x, z));
  if (typeof mask.excluded === 'function') return Boolean(mask.excluded(x, z));
  return false;
}

/**
 * Deterministic chunk-local flora seeder using SWG's Numerical Recipes ran1
 * RandomGenerator (lib/terrain/fractal.js).
 *
 * Classic uses the original candidate count so the RNG sequence is stable.
 */
export class DeterministicFloraSeeder {
  #maxInstances;

  constructor({
    profile = CLASSIC_FLORA.profile,
    densityMultiplier = CLASSIC_FLORA.densityMultiplier,
    maxInstances = 512,
  } = {}) {
    if (profile !== CLASSIC_FLORA.profile) {
      throw new RangeError(`Unsupported flora profile: ${profile}`);
    }
    assertNonNegativeFinite(densityMultiplier, 'densityMultiplier');
    assertPositiveInteger(maxInstances, 'maxInstances');
    this.#maxInstances = maxInstances;
  }

  get profile() {
    return CLASSIC_FLORA.profile;
  }

  get densityMultiplier() {
    return CLASSIC_FLORA.densityMultiplier;
  }

  seedChunk({
    cx,
    cz,
    chunkWidth = 64,
    worldSeed = 0,
    baseCount = 16,
    border = 0,
    families = [],
    minSlope = 0,
    maxSlope = Math.PI / 3,
    minElevation = -Infinity,
    maxElevation = Infinity,
    maxWaterDepth = 0,
    allowSubmerged = false,
    exclusionMask = null,
  }, sampler = {}) {
    if (!Number.isInteger(cx) || !Number.isInteger(cz)) {
      throw new RangeError('cx and cz must be integers');
    }
    assertPositiveFinite(chunkWidth, 'chunkWidth');
    assertNonNegativeFinite(baseCount, 'baseCount');
    assertNonNegativeFinite(border, 'border');
    if (border * 2 >= chunkWidth) {
      throw new RangeError('border * 2 must be < chunkWidth');
    }
    assertNonNegativeFinite(minSlope, 'minSlope');
    assertNonNegativeFinite(maxSlope, 'maxSlope');
    assertNonNegativeFinite(maxWaterDepth, 'maxWaterDepth');
    if (!Array.isArray(families)) throw new TypeError('families must be an array');
    for (let i = 0; i < families.length; i += 1) {
      if (!Object.hasOwn(families, i) || !families[i] || typeof families[i] !== 'object') {
        throw new TypeError(`families[${i}] must be an object`);
      }
    }

    const chunkSeed = hashChunkSeed(cx, cz, worldSeed);
    const rng = new RandomGenerator(chunkSeed);
    const draw = () => f(f(rng.random()) / INV_RAND_DENOM);

    const candidateCount = Math.min(
      this.#maxInstances,
      Math.max(0, Math.round(baseCount)),
    );
    const cw = f(chunkWidth);
    const x0 = f(cx * cw);
    const z0 = f(cz * cw);
    const span = f(cw - f(2 * f(border)));
    const b = f(border);

    const instances = [];
    const rejected = { excluded: 0, elevation: 0, slope: 0, water: 0 };

    for (let i = 0; i < candidateCount; i += 1) {
      // Consume fixed RNG draws per candidate so downstream placements stay deterministic.
      const rx = draw();
      const rz = draw();
      const rf = draw();
      const rYaw = draw();
      const rScale = draw();

      const x = f(x0 + f(b + f(rx * span)));
      const z = f(z0 + f(b + f(rz * span)));

      if (isExcludedPoint(exclusionMask, x, z)) {
        rejected.excluded += 1;
        continue;
      }

      const y = typeof sampler.height === 'function' ? f(sampler.height(x, z)) : 0;
      if (!Number.isFinite(y) || y < minElevation || y > maxElevation) {
        rejected.elevation += 1;
        continue;
      }

      const slope = typeof sampler.slope === 'function' ? f(sampler.slope(x, z)) : 0;
      if (!Number.isFinite(slope) || slope < minSlope || slope > maxSlope) {
        rejected.slope += 1;
        continue;
      }

      let waterDepth = 0;
      let submerged = false;
      if (typeof sampler.water === 'function') {
        const w = sampler.water(x, z, y);
        waterDepth = w?.depth ?? 0;
        submerged = Boolean(w?.submerged);
      } else {
        if (typeof sampler.waterDepth === 'function') waterDepth = sampler.waterDepth(x, z, y);
        if (typeof sampler.waterSubmerged === 'function') submerged = Boolean(sampler.waterSubmerged(x, z, y));
        else submerged = waterDepth > 0;
      }

      if ((submerged && !allowSubmerged) || !Number.isFinite(waterDepth) || waterDepth > maxWaterDepth) {
        rejected.water += 1;
        continue;
      }

      const family = chooseWeightedFamily(families, rf);
      const scaleLo = family?.minScale ?? 1;
      const scaleHi = family?.maxScale ?? scaleLo;
      const scale = scaleHi > scaleLo ? f(scaleLo + f(rScale * f(scaleHi - scaleLo))) : f(scaleLo);
      const yaw = f(rYaw * TWO_PI);

      instances.push({
        index: i,
        familyId: family?.id ?? 'default',
        position: [x, y, z],
        yaw,
        scale,
        slope,
        waterDepth: f(waterDepth),
      });
    }

    return {
      cx,
      cz,
      ...CLASSIC_FLORA,
      seed: chunkSeed,
      candidateCount,
      rejected,
      instances,
    };
  }
}

// =====================================================================
// 3. Chunk Edge Slope (radians + grade across axial & diagonal fan edges)
// =====================================================================

/**
 * Compute maximum and mean surface slope (radians + grade) across a chunk's
 * active pole grid (excluding the 2-pole border pad). Checks both axial
 * steps and diagonal tile-fan edges so steep ridges are never missed.
 */
export function computeChunkEdgeSlope(heights, {
  tilesPerChunk,
  chunkWidth,
  originOffset = 2,
  upperPad = 2,
  poles,
  maxWalkableRadians = DEFAULT_MAX_WALKABLE_RADIANS,
} = {}) {
  assertPositiveInteger(tilesPerChunk, 'tilesPerChunk');
  assertPositiveFinite(chunkWidth, 'chunkWidth');
  if (!Number.isInteger(originOffset) || originOffset < 0) {
    throw new RangeError('originOffset must be a non-negative integer');
  }
  if (!Number.isInteger(upperPad) || upperPad < 0) {
    throw new RangeError('upperPad must be a non-negative integer');
  }
  assertNonNegativeFinite(maxWalkableRadians, 'maxWalkableRadians');

  const expectedPoles = poles ?? (2 * tilesPerChunk + originOffset + upperPad);
  if (!heights || !isSafeArrayView(heights) || heights.length < expectedPoles * expectedPoles) {
    throw new RangeError(`heights must contain at least ${expectedPoles * expectedPoles} entries`);
  }
  const end = originOffset + 2 * tilesPerChunk;
  if (end >= expectedPoles) {
    throw new RangeError('active tile span exceeds grid poles');
  }

  const dRaw = f(f(f(chunkWidth) / tilesPerChunk) * f(0.5));
  const d = dRaw > 0 && Number.isFinite(dRaw) ? dRaw : (chunkWidth / tilesPerChunk) * 0.5;
  const diagRaw = f(d * f(Math.SQRT2));
  const diagD = diagRaw > 0 && Number.isFinite(diagRaw) ? diagRaw : d * Math.SQRT2;
  let maxGrade = 0;
  let maxRadians = 0;
  let sumRadians = 0;
  let edgeCount = 0;
  let maxEdge = null;

  const record = (x0, z0, x1, z1, run) => {
    const h0 = f(heights[z0 * expectedPoles + x0]);
    const h1 = f(heights[z1 * expectedPoles + x1]);
    if (!Number.isFinite(h0) || !Number.isFinite(h1)) {
      throw new RangeError('heights must contain only finite numbers in active tile span');
    }
    const dy = f(Math.abs(f(h1 - h0)));
    const grade = f(dy / run);
    const radians = Math.atan(grade);
    sumRadians += radians;
    edgeCount += 1;
    if (grade > maxGrade || maxEdge === null) {
      maxGrade = grade;
      maxRadians = radians;
      maxEdge = { x0, z0, x1, z1, dy, run, grade, radians };
    }
  };

  for (let z = originOffset; z <= end; z += 1) {
    for (let x = originOffset; x <= end; x += 1) {
      if (x < end) record(x, z, x + 1, z, d);
      if (z < end) record(x, z, x, z + 1, d);
      if (x < end && z < end) {
        record(x, z, x + 1, z + 1, diagD);
        record(x + 1, z, x, z + 1, diagD);
      }
    }
  }

  return {
    maxRadians,
    maxDegrees: (maxRadians * 180) / Math.PI,
    maxGrade,
    meanRadians: edgeCount > 0 ? sumRadians / edgeCount : 0,
    edgeCount,
    maxEdge,
    walkable: maxRadians <= maxWalkableRadians,
  };
}

// =====================================================================
// 4. WorldSnapshotDiff (deterministic add/remove/move diffing)
// =====================================================================

function canonicalNodeKey(id) {
  return `${typeof id}:${String(id)}`;
}

function idTypeRank(id) {
  if (typeof id === 'number') return 0;
  if (typeof id === 'bigint') return 1;
  return 2;
}

function compareNodeIds(a, b) {
  const ra = idTypeRank(a);
  const rb = idTypeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 1) return a < b ? -1 : a > b ? 1 : 0;
  return String(a).localeCompare(String(b));
}

function canonicalRefKey(ref) {
  if (ref === 0 || ref === 0n || ref == null) return 'root:0';
  return `${typeof ref}:${String(ref)}`;
}

function isRootNode(node) {
  return canonicalRefKey(node.parent) === 'root:0';
}

function quaternionAngularDelta(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4) return 0;
  for (let i = 0; i < 4; i += 1) {
    if (!Object.hasOwn(a, i) || !Object.hasOwn(b, i)) return 0;
  }
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  if (!Number.isFinite(dot)) return 1;
  return Math.max(0, 1 - dot);
}

/**
 * Deterministic diff between two WorldSnapshot node sets (supporting both
 * numeric snapshot ids and BigInt buildout v2 ids).
 */
export function diffWorldSnapshots(beforeNodes, afterNodes, {
  positionEpsilon = 1e-4,
  rotationEpsilon = 1e-5,
  ignoreContained = false,
} = {}) {
  if (!Array.isArray(beforeNodes) || !Array.isArray(afterNodes)) {
    throw new TypeError('beforeNodes and afterNodes must be arrays');
  }
  assertNonNegativeFinite(positionEpsilon, 'positionEpsilon');
  assertNonNegativeFinite(rotationEpsilon, 'rotationEpsilon');

  const beforeMap = new Map();
  for (let i = 0; i < beforeNodes.length; i += 1) {
    if (!Object.hasOwn(beforeNodes, i)) continue;
    const n = beforeNodes[i];
    if (!n || (ignoreContained && !isRootNode(n))) continue;
    beforeMap.set(canonicalNodeKey(n.id), n);
  }
  const afterMap = new Map();
  for (let i = 0; i < afterNodes.length; i += 1) {
    if (!Object.hasOwn(afterNodes, i)) continue;
    const n = afterNodes[i];
    if (!n || (ignoreContained && !isRootNode(n))) continue;
    afterMap.set(canonicalNodeKey(n.id), n);
  }

  const added = [];
  const removed = [];
  const moved = [];
  let unchangedCount = 0;

  for (const [key, before] of beforeMap) {
    const after = afterMap.get(key);
    if (!after) {
      removed.push(before);
      continue;
    }
    const changedFields = [];
    const bp = before.position ?? [0, 0, 0];
    const ap = after.position ?? [0, 0, 0];
    const dx = ap[0] - bp[0];
    const dy = ap[1] - bp[1];
    const dz = ap[2] - bp[2];
    const dist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dist) || dist > positionEpsilon) changedFields.push('position');

    const rotDelta = quaternionAngularDelta(before.rotation, after.rotation);
    if (rotDelta > rotationEpsilon) changedFields.push('rotation');

    if (canonicalRefKey(before.parent) !== canonicalRefKey(after.parent)) changedFields.push('parent');
    if (canonicalRefKey(before.cell) !== canonicalRefKey(after.cell)) changedFields.push('cell');
    if (before.template !== after.template) changedFields.push('template');
    if ((before.radius ?? 0) !== (after.radius ?? 0)) changedFields.push('radius');

    if (changedFields.length > 0) {
      moved.push({
        id: after.id,
        before,
        after,
        deltaPosition: [dx, dy, dz],
        distance: dist,
        rotationDelta: rotDelta,
        changedFields,
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const [key, after] of afterMap) {
    if (!beforeMap.has(key)) added.push(after);
  }

  added.sort((a, b) => compareNodeIds(a.id, b.id));
  removed.sort((a, b) => compareNodeIds(a.id, b.id));
  moved.sort((a, b) => compareNodeIds(a.id, b.id));

  return {
    added,
    removed,
    moved,
    unchangedCount,
    hasChanges: added.length > 0 || removed.length > 0 || moved.length > 0,
  };
}

export class WorldSnapshotDiff {
  #diff;

  constructor(beforeNodes, afterNodes, options = {}) {
    this.#diff = diffWorldSnapshots(beforeNodes, afterNodes, options);
  }

  static compute(beforeNodes, afterNodes, options = {}) {
    return diffWorldSnapshots(beforeNodes, afterNodes, options);
  }

  get added() {
    return this.#diff.added;
  }

  get removed() {
    return this.#diff.removed;
  }

  get moved() {
    return this.#diff.moved;
  }

  get unchangedCount() {
    return this.#diff.unchangedCount;
  }

  get hasChanges() {
    return this.#diff.hasChanges;
  }

  summary() {
    return {
      added: this.#diff.added.length,
      removed: this.#diff.removed.length,
      moved: this.#diff.moved.length,
      unchanged: this.#diff.unchangedCount,
      hasChanges: this.#diff.hasChanges,
    };
  }
}
