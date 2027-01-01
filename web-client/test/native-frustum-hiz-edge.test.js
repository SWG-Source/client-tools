import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CULL_OUTSIDE,
  CULL_INTERSECT,
  CULL_INSIDE,
  RENDER_PASS,
  BLEND_MODE,
  PLANE_LEFT,
  PLANE_RIGHT,
  PLANE_BOTTOM,
  PLANE_TOP,
  PLANE_NEAR,
  PLANE_FAR,
  mat4Create,
  mat4Multiply,
  mat4PerspectiveGL,
  mat4OrthoGL,
  mat4LookAtRH,
  mat4Invert,
  transformPoint4,
  extractFrustumCorners,
  extractFrustumPlanes,
  planeSignedDistance,
  testSphereFrustum,
  testAabbFrustum,
  testPointFrustum,
  HiZPyramid,
  projectAabbToScreenRect,
  testAabbHiZ,
  testSphereHiZ,
  testDistanceCull,
  estimateSpherePixelDiameter,
  testSmallObjectCull,
  quantizeDepth24,
  cullSceneBatch,
} from '../public/native/frustum-hiz-cull.mjs';

// Deterministic PRNG (Mulberry32) for reproducible stress sweeps.
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCamera({ eye, target, up = [0, 1, 0], fovDeg = 60, aspect = 16 / 9, near = 0.5, far = 2000 }) {
  const view = mat4Create();
  const proj = mat4Create();
  const vp = mat4Create();
  const invVp = mat4Create();
  mat4LookAtRH(view, eye, target, up);
  mat4PerspectiveGL(proj, (fovDeg * Math.PI) / 180, aspect, near, far);
  mat4Multiply(vp, proj, view);
  assert.ok(mat4Invert(invVp, vp) !== null, 'camera viewProj must be invertible');
  return {
    view,
    proj,
    viewProj: vp,
    invViewProj: invVp,
    eye,
    near,
    far,
    fovYRadians: (fovDeg * Math.PI) / 180,
    aspect,
  };
}

function makeOrthoPlanes(left = -10, right = 10, bottom = -10, top = 10, near = 1, far = 21) {
  const ortho = mat4Create();
  mat4OrthoGL(ortho, left, right, bottom, top, near, far);
  return { ortho, planes: extractFrustumPlanes(ortho) };
}

function isPointStrictlyInsideNdc(vp, x, y, z, eps = 1e-6) {
  const c = new Float64Array(4);
  transformPoint4(c, vp, x, y, z, 1.0);
  if (!(c[3] > 0)) return false;
  const invW = 1.0 / c[3];
  const nx = c[0] * invW;
  const ny = c[1] * invW;
  const nz = c[2] * invW;
  return (
    nx >= -1.0 + eps && nx <= 1.0 - eps &&
    ny >= -1.0 + eps && ny <= 1.0 - eps &&
    nz >= -1.0 + eps && nz <= 1.0 - eps
  );
}

function expectedMipDims(width, height, maxLevels = 16) {
  const dims = [[width, height]];
  let w = width;
  let h = height;
  while ((w > 1 || h > 1) && dims.length < maxLevels) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    dims.push([w, h]);
  }
  return dims;
}

function exactMip0Extrema(buf, w, h, u0, v0, u1, v1, reversedZ = false) {
  const cMinU = Math.max(0.0, Math.min(1.0, u0));
  const cMaxU = Math.max(0.0, Math.min(1.0, u1));
  const cMinV = Math.max(0.0, Math.min(1.0, v0));
  const cMaxV = Math.max(0.0, Math.min(1.0, v1));
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(cMinU * w)));
  const x1 = Math.max(0, Math.min(w - 1, Math.floor(cMaxU * w)));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(cMinV * h)));
  const y1 = Math.max(0, Math.min(h - 1, Math.floor(cMaxV * h)));
  let acc = reversedZ ? Infinity : -Infinity;
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const v = buf[row + x];
      if (reversedZ ? v < acc : v > acc) acc = v;
    }
  }
  return acc;
}

// ---------------------------------------------------------------------------
// 1. Degenerate, Inverted, Zero-Volume, Huge, and NaN/±Infinity AABBs & Spheres
// ---------------------------------------------------------------------------

test('Degenerate spheres and points: negative/zero/huge radius, NaN, and ±Infinity', () => {
  const { planes } = makeOrthoPlanes(-10, 10, -10, 10, 1, 21);

  // Zero radius matches point semantics across inside / boundary / outside.
  assert.equal(testSphereFrustum(planes, 0, 0, -10, 0), CULL_INSIDE);
  assert.equal(testSphereFrustum(planes, 10, 0, -10, 0), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 10.5, 0, -10, 0), CULL_OUTSIDE);

  // Negative radius is clamped to 0 (point semantics).
  assert.equal(testSphereFrustum(planes, 0, 0, -10, -5), CULL_INSIDE);
  assert.equal(testSphereFrustum(planes, 10, 0, -10, -1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 11, 0, -10, -100), CULL_OUTSIDE);

  // Huge and infinite radii always intersect (never falsely culled).
  assert.equal(testSphereFrustum(planes, 0, 0, -10, 1e9), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 1e6, -1e6, -1e6, 1e9), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, Infinity), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 1e30, 0, 0, Infinity), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, -Infinity), CULL_INTERSECT);

  // NaN center or NaN radius never falsely culls and never claims CULL_INSIDE (returns CULL_INTERSECT).
  assert.equal(testSphereFrustum(planes, NaN, 0, -10, 1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, NaN, -10, 1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, NaN, 1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, NaN), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, NaN, NaN, NaN, NaN), CULL_INTERSECT);

  // ±Infinity centers along a non-zero normal axis return CULL_OUTSIDE on the violated plane.
  assert.equal(testSphereFrustum(planes, Infinity, 0, -10, 1), CULL_OUTSIDE);
  assert.equal(testSphereFrustum(planes, -Infinity, 0, -10, 1), CULL_OUTSIDE);
  assert.equal(testSphereFrustum(planes, 0, Infinity, -10, 1), CULL_OUTSIDE);
  assert.equal(testSphereFrustum(planes, 0, 0, -Infinity, 1), CULL_OUTSIDE);
  assert.equal(testSphereFrustum(planes, 0, 0, Infinity, 1), CULL_OUTSIDE);

  // testPointFrustum conservative behavior on NaN vs ±Infinity.
  assert.equal(testPointFrustum(planes, 0, 0, -10), true);
  assert.equal(testPointFrustum(planes, NaN, 0, -10), true);
  assert.equal(testPointFrustum(planes, Infinity, 0, -10), false);
  assert.equal(testPointFrustum(planes, -Infinity, 0, -10), false);
});

test('Degenerate AABBs: zero-volume, huge, inverted (min > max), NaN, and ±Infinity', () => {
  const { planes } = makeOrthoPlanes(-10, 10, -10, 10, 1, 21);

  // Zero-volume AABBs: point, flat slab, thin line.
  assert.equal(testAabbFrustum(planes, 0, 0, -10, 0, 0, -10), CULL_INSIDE);
  assert.equal(testAabbFrustum(planes, 10, 0, -10, 10, 0, -10), CULL_INTERSECT);
  assert.equal(testAabbFrustum(planes, 12, 0, -10, 12, 0, -10), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(planes, -5, -5, -10, 5, 5, -10), CULL_INSIDE); // flat XY slab
  assert.equal(testAabbFrustum(planes, -15, 0, -10, 15, 0, -10), CULL_INTERSECT); // thin line straddling X

  // Huge and infinite encompassing AABBs never falsely cull without throwing.
  assert.equal(testAabbFrustum(planes, -1e9, -1e9, -1e9, 1e9, 1e9, 1e9), CULL_INTERSECT);
  // Non-finite ortho-plane products (0 * Infinity = NaN) never claim CULL_INSIDE -> CULL_INTERSECT.
  assert.equal(testAabbFrustum(planes, -Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity), CULL_INTERSECT);
  assert.equal(testAabbFrustum(planes, 1e9, 1e9, 1e9, 2e9, 2e9, 2e9), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(planes, Infinity, 0, -10, Infinity, 1, -9), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(planes, -Infinity, -1, -10, -Infinity, 1, -9), CULL_OUTSIDE);

  // Inverted AABB (min > max): testAabbFrustum does NOT auto-swap min/max.
  // - Fully inside frustum: both p and q corners remain strictly inside -> CULL_INSIDE.
  assert.equal(testAabbFrustum(planes, 2, 2, -8, -2, -2, -12), CULL_INSIDE);
  // - Fully outside frustum: stays CULL_OUTSIDE.
  assert.equal(testAabbFrustum(planes, 30, 2, -8, 20, -2, -12), CULL_OUTSIDE);
  // - Straddling X=+10 plane while inverted (minX=12 > maxX=8): p-vertex for right plane (nx=-1)
  //   selects minX=12 (< -tol), producing CULL_OUTSIDE even though center is at x=10.
  assert.equal(testAabbFrustum(planes, 12, -1, -12, 8, 1, -8), CULL_OUTSIDE);

  // All-NaN AABB stays conservative (CULL_INTERSECT, never CULL_INSIDE, never throws).
  assert.equal(testAabbFrustum(planes, NaN, NaN, NaN, NaN, NaN, NaN), CULL_INTERSECT);

  // Mixed finite/NaN AABB: non-finite dot product forces CULL_INTERSECT instead of CULL_INSIDE.
  assert.equal(testAabbFrustum(planes, -5, -1, -12, NaN, 1, -8), CULL_INTERSECT);
  // With finite minX=15 outside right plane, PLANE_RIGHT (nx=-1) picks minX=15 and culls.
  assert.equal(testAabbFrustum(planes, 15, -1, -12, NaN, 1, -8), CULL_OUTSIDE);
});

test('Hi-Z projection and occlusion handle inverted, zero-volume, huge, NaN, and ±Infinity bounds safely', () => {
  const cam = makeCamera({
    eye: [0, 0, 0],
    target: [0, 0, -100],
    fovDeg: 60,
    aspect: 1.0,
    near: 1.0,
    far: 100.0,
  });

  const wallClip = new Float64Array(4);
  transformPoint4(wallClip, cam.viewProj, 0, 0, -10, 1);
  const wallDepth = 0.5 * (wallClip[2] / wallClip[3]) + 0.5;

  const w = 32;
  const h = 32;
  const buf = new Float32Array(w * h);
  buf.fill(wallDepth);
  const hiz = new HiZPyramid(w, h, buf);

  // Inverted AABB produces the exact same projected rect as sorted bounds (symmetric 8-corner loop).
  const normalRect = projectAabbToScreenRect(cam.viewProj, -2, -2, -30, 2, 2, -20);
  const invertedRect = projectAabbToScreenRect(cam.viewProj, 2, 2, -20, -2, -2, -30);
  assert.deepEqual(invertedRect, normalRect);
  assert.equal(testAabbHiZ(hiz, cam.viewProj, 2, 2, -20, -2, -2, -30).occluded, true);

  // Zero-volume point AABB behind wall vs in front of wall.
  assert.equal(testAabbHiZ(hiz, cam.viewProj, 0, 0, -25, 0, 0, -25).occluded, true);
  assert.equal(testAabbHiZ(hiz, cam.viewProj, 0, 0, -5, 0, 0, -5).occluded, false);

  // Huge AABB straddling camera near plane must never be occluded.
  const huge = testAabbHiZ(hiz, cam.viewProj, -1e6, -1e6, -1e6, 1e6, 1e6, 1e6);
  assert.equal(huge.occluded, false);
  assert.equal(huge.reason, 'behind-near');

  // Negative/zero radius sphere behind wall vs in front.
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -25, 0).occluded, true);
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -25, -3).occluded, true);
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -5, -3).occluded, false);

  // NaN bounds return behind-near and never falsely occlude.
  const nanCases = [
    [NaN, -1, -25, 1, 1, -20],
    [-1, -1, NaN, 1, 1, -20],
    [-1, -1, -25, NaN, NaN, NaN],
  ];
  for (const box of nanCases) {
    const res = testAabbHiZ(hiz, cam.viewProj, ...box);
    assert.equal(res.occluded, false);
    assert.equal(res.reason, 'behind-near');
  }
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -25, NaN).occluded, false);

  // ±Infinity bounds never throw and never falsely occlude (non-finite ndcZ returns behindNear).
  const nonOccludingInfCases = [
    [-Infinity, -1, -25, Infinity, 1, -20],
    [0, 0, Infinity, 1, 1, Infinity],
    [-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity],
  ];
  for (const box of nonOccludingInfCases) {
    const res = testAabbHiZ(hiz, cam.viewProj, ...box);
    assert.equal(res.occluded, false);
  }
  const infZBehindWall = testAabbHiZ(hiz, cam.viewProj, 0, 0, -Infinity, 1, 1, -20);
  assert.equal(infZBehindWall.occluded, false);
  assert.equal(infZBehindWall.reason, 'behind-near');
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -25, Infinity).occluded, false);
  assert.equal(testSphereHiZ(hiz, cam.viewProj, 0, 0, -Infinity, 1).occluded, false);
  assert.equal(testSphereHiZ(hiz, cam.viewProj, Infinity, 0, -25, 1).occluded, false);
});

test('Distance, small-object pixel size, and cullSceneBatch stay safe on degenerate inputs', () => {
  const cam = makeCamera({
    eye: [0, 0, 0],
    target: [0, 0, -100],
    fovDeg: 60,
    aspect: 1.0,
    near: 1.0,
    far: 300.0,
  });
  const perspProj = { isOrtho: false, fovYRadians: cam.fovYRadians, viewportHeightPx: 720 };

  // Distance cull degenerate limits.
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, -10, 40).culled, true); // negative radius -> 0
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, 10, 40).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, 0, Infinity).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, 0, NaN).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, 0, -1).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], NaN, 0, -50, 1, 100).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, NaN, 100).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -50, Infinity, 100).culled, false);
  assert.equal(testDistanceCull([0, 0, 0], 0, 0, -Infinity, 1, 100).culled, true);

  // Small-object pixel diameter degenerate limits.
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 0, perspProj), 0);
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, -5, perspProj), 0);
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 50, perspProj), Infinity); // touching sphere
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, Infinity, perspProj), Infinity);
  assert.equal(
    estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 1, { isOrtho: true, orthoHeightWorld: 0, viewportHeightPx: 720 }),
    Infinity,
  );
  assert.equal(
    estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 1, { isOrtho: true, orthoHeightWorld: -10, viewportHeightPx: 720 }),
    Infinity,
  );
  assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -50, 0, perspProj, 0).culled, false);
  assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -50, 0, perspProj, -5).culled, false);
  assert.equal(testSmallObjectCull([0, 0, 0], NaN, 0, -50, 1, perspProj, 5).culled, false);

  // NaN center survives distance/pixel/frustum/Hi-Z conservatively; quantizeDepth24()
  // guards NaN/non-finite inputs so cullSceneBatch() keeps the object without throwing.
  const hiz = new HiZPyramid(16, 16, null);
  assert.equal(quantizeDepth24(NaN, cam.near, cam.far, false), 0);
  assert.equal(quantizeDepth24(NaN, cam.near, cam.far, true), 0xFFFFFF);
  assert.equal(quantizeDepth24(Infinity, cam.near, cam.far, false), 0xFFFFFF);
  assert.equal(quantizeDepth24(-Infinity, cam.near, cam.far, false), 0);
  assert.equal(quantizeDepth24(20, NaN, cam.far, false), 0);
  assert.equal(quantizeDepth24(20, cam.near, NaN, true), 0xFFFFFF);
  const nanBatch = cullSceneBatch(
    [
      { id: 'nan-opaque', cx: NaN, cy: 0, cz: -20, radius: 1 },
      { id: 'nan-trans', cx: 0, cy: NaN, cz: -20, radius: 1, renderPass: RENDER_PASS.TRANSPARENT, blendMode: BLEND_MODE.ALPHA_BLEND },
    ],
    { pos: cam.eye, viewProj: cam.viewProj, near: cam.near, far: cam.far, projection: perspProj },
    hiz,
    { defaultMaxDistance: 1000, minPixelSize: 0 },
  );
  assert.equal(nanBatch.visible.length, 2);
  assert.equal(nanBatch.culledCounts.total, 0);
  assert.equal(nanBatch.sortKeys.length, 2);
  assert.equal(typeof nanBatch.sortKeys[0], 'bigint');
  assert.equal(typeof nanBatch.sortKeys[1], 'bigint');

  // cullSceneBatch processes non-NaN degenerate objects without throwing.
  const objects = [
    { id: 'inf-radius', cx: 0, cy: 0, cz: -20, radius: Infinity },
    { id: 'neg-radius-in', cx: 0, cy: 0, cz: -20, radius: -2 },
    { id: 'zero-box-in', cx: 0, cy: 0, cz: -20, radius: 0, minX: 0, minY: 0, minZ: -20, maxX: 0, maxY: 0, maxZ: -20 },
    { id: 'inverted-box-in', cx: 0, cy: 0, cz: -20, radius: 4, minX: 1, minY: 1, minZ: -19, maxX: -1, maxY: -1, maxZ: -21 },
    { id: 'huge-straddle', cx: 0, cy: 0, cz: -10, radius: 1e7 },
    { id: 'inf-far', cx: 0, cy: 0, cz: -Infinity, radius: 1 },
  ];
  const res = cullSceneBatch(
    objects,
    { pos: cam.eye, viewProj: cam.viewProj, near: cam.near, far: cam.far, projection: perspProj },
    hiz,
    { defaultMaxDistance: 1000, minPixelSize: 0 },
  );
  assert.equal(res.visible.length + res.culledCounts.total, objects.length);
  const visibleIds = new Set(res.visible.map((v) => v.id));
  assert.ok(visibleIds.has('inf-radius'));
  assert.ok(visibleIds.has('huge-straddle'));
  assert.ok(!visibleIds.has('inf-far'));
});

// ---------------------------------------------------------------------------
// 2. NPOT / Odd-Dimension Hi-Z Pyramids (1x1, 1x5, 127x63, 333x177, 1921x1081)
// ---------------------------------------------------------------------------

test('Hi-Z constructor validates dimensions, baseDepth length, defaults, and maxLevels', () => {
  for (const [w, h] of [[0, 4], [4, 0], [-1, 4], [1.5, 4], [NaN, 4], [4, Infinity]]) {
    assert.throws(() => new HiZPyramid(w, h), RangeError, `expected RangeError for ${w}x${h}`);
  }
  assert.throws(() => new HiZPyramid(4, 4, new Float32Array(15)), RangeError);
  assert.throws(() => new HiZPyramid(4, 4, new Float32Array(17)), RangeError);

  const emptyStd = new HiZPyramid(127, 63, null);
  assert.equal(emptyStd.width, 127);
  assert.equal(emptyStd.height, 63);
  assert.equal(emptyStd.mips[0].data[0], 1.0);
  assert.equal(emptyStd.mips[emptyStd.levelCount - 1].data[0], 1.0);

  const emptyRev = new HiZPyramid(127, 63, null, { reversedZ: true });
  assert.equal(emptyRev.mips[0].data[0], 0.0);
  assert.equal(emptyRev.mips[emptyRev.levelCount - 1].data[0], 0.0);

  const capped = new HiZPyramid(127, 63, null, { maxLevels: 2 });
  assert.equal(capped.levelCount, 2);
  assert.deepEqual(
    capped.mips.map((m) => [m.width, m.height]),
    [[127, 63], [63, 31]],
  );
});

test('NPOT odd-dimension Hi-Z pyramids (1x1, 1x5, 127x63, 333x177, 1921x1081) preserve all odd border occluders/holes', () => {
  const sizes = [
    [1, 1],
    [1, 5],
    [127, 63],
    [333, 177],
    [1921, 1081],
  ];

  for (const reversedZ of [false, true]) {
    const wallVal = reversedZ ? 0.85 : 0.15;
    const holeVal = reversedZ ? 0.02 : 0.98;

    for (const [w, h] of sizes) {
      const hiz = new HiZPyramid(w, h, null, { reversedZ });
      const expected = expectedMipDims(w, h);
      assert.deepEqual(
        hiz.mips.map((m) => [m.width, m.height]),
        expected,
        `mip dims mismatch for ${w}x${h}`,
      );

      // Candidate critical odd-border / corner / interior texels.
      const pts = [
        [w - 1, h - 1],
        [w - 1, 0],
        [0, h - 1],
        [w >> 1, h >> 1],
      ];
      if (w > 1) pts.push([w - 2, h - 1]);
      if (h > 1) pts.push([w - 1, h - 2]);

      const mip0 = hiz.mips[0].data;
      if (w * h > 200_000) {
        // For 1921x1081, test distinct holes in one fast pass (unique sentinels verify exact survival).
        mip0.fill(wallVal);
        const sentinels = pts.map(([px, py], i) => {
          const val = reversedZ ? 0.05 - i * 0.005 : 0.95 + i * 0.005;
          mip0[py * w + px] = val;
          return { px, py, val };
        });
        hiz.rebuild();

        // Top mip must retain the global extremum.
        const globalExtreme = reversedZ
          ? Math.min(...sentinels.map((s) => s.val))
          : Math.max(...sentinels.map((s) => s.val));
        const top = hiz.mips[hiz.levelCount - 1].data[0];
        assert.ok(
          Math.abs(top - globalExtreme) < 1e-6,
          `${w}x${h} (rev=${reversedZ}) top mip=${top}, expected ${globalExtreme}`,
        );

        // Individual tiny UV queries over each odd-border hole must see that hole across ALL mip levels.
        for (const s of sentinels) {
          const u0 = (s.px + 0.1) / w;
          const u1 = (s.px + 0.9) / w;
          const v0 = (s.py + 0.1) / h;
          const v1 = (s.py + 0.9) / h;
          for (let lv = 0; lv < hiz.levelCount; lv++) {
            const q = hiz.queryMaxDepth(u0, v0, u1, v1, lv);
            assert.ok(
              reversedZ ? q.depth <= s.val + 1e-6 : q.depth >= s.val - 1e-6,
              `${w}x${h} (rev=${reversedZ}) level=${lv} missed hole (${s.px},${s.py})=${s.val}, got ${q.depth}`,
            );
          }
        }
      } else {
        for (const [px, py] of pts) {
          mip0.fill(wallVal);
          mip0[py * w + px] = holeVal;
          hiz.rebuild();

          const top = hiz.mips[hiz.levelCount - 1].data[0];
          assert.ok(
            Math.abs(top - holeVal) < 1e-6,
            `${w}x${h} (rev=${reversedZ}) hole (${px},${py}) lost in top mip: ${top}`,
          );

          const qFull = hiz.queryMaxDepth(0, 0, 1, 1);
          assert.ok(
            reversedZ ? qFull.depth <= holeVal + 1e-6 : qFull.depth >= holeVal - 1e-6,
            `${w}x${h} (rev=${reversedZ}) full query missed (${px},${py}): ${qFull.depth}`,
          );

          const u0 = (px + 0.1) / w;
          const u1 = (px + 0.9) / w;
          const v0 = (py + 0.1) / h;
          const v1 = (py + 0.9) / h;
          for (let lv = 0; lv < hiz.levelCount; lv++) {
            const q = hiz.queryMaxDepth(u0, v0, u1, v1, lv);
            assert.ok(
              reversedZ ? q.depth <= holeVal + 1e-6 : q.depth >= holeVal - 1e-6,
              `${w}x${h} (rev=${reversedZ}) lv=${lv} missed (${px},${py}): ${q.depth}`,
            );
          }
        }
      }
    }
  }
});

test('NPOT Hi-Z queryMaxDepth safely clamps out-of-range UVs, inverted rects, and levelOverride', () => {
  const sizes = [[1, 1], [1, 5], [127, 63], [333, 177], [1921, 1081]];
  const uvTests = [
    [-5, -5, 10, 10],
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [-2, -2, -0.1, -0.1],
    [1.5, 1.5, 3.0, 3.0],
    [0.8, 0.8, 0.2, 0.2], // inverted UV rect: loop runs 0 times, returns clamped [x0, y0]
  ];

  for (const [w, h] of sizes) {
    const hiz = new HiZPyramid(w, h, null);
    hiz.mips[0].data.fill(0.42);
    hiz.rebuild();

    for (const [u0, v0, u1, v1] of uvTests) {
      for (const lv of [-10, -1, 0, hiz.levelCount - 1, hiz.levelCount, 999]) {
        const q = hiz.queryMaxDepth(u0, v0, u1, v1, lv);
        const mip = hiz.mips[q.level];
        assert.ok(q.level >= 0 && q.level < hiz.levelCount);
        assert.ok(q.x0 >= 0 && q.x0 < mip.width);
        assert.ok(q.x1 >= 0 && q.x1 < mip.width);
        assert.ok(q.y0 >= 0 && q.y0 < mip.height);
        assert.ok(q.y1 >= 0 && q.y1 < mip.height);
        assert.ok(Number.isFinite(q.depth));
        assert.ok(Math.abs(q.depth - 0.42) < 1e-6);
      }
    }
  }
});

test('NPOT Hi-Z multi-level brute-force scan verifies 0 false occlusions across 1x1, 1x5, 127x63, and 333x177', () => {
  const rng = makeRng(0xA1B2C3D4);
  const sizes = [[1, 1], [1, 5], [127, 63], [333, 177]];

  for (const [w, h] of sizes) {
    const buf = new Float32Array(w * h);
    for (let i = 0; i < buf.length; i++) {
      buf[i] = 0.05 + rng() * 0.9;
    }

    for (const reversedZ of [false, true]) {
      const hiz = new HiZPyramid(w, h, buf, { reversedZ });
      let violations = 0;

      for (let i = 0; i < 300; i++) {
        const u0 = rng() * 0.98;
        const v0 = rng() * 0.98;
        const u1 = u0 + rng() * (1.0 - u0);
        const v1 = v0 + rng() * (1.0 - v0);
        const exact = exactMip0Extrema(buf, w, h, u0, v0, u1, v1, reversedZ);

        // Auto-selected mip level.
        const qAuto = hiz.queryMaxDepth(u0, v0, u1, v1);
        if (reversedZ ? qAuto.depth > exact + 1e-6 : qAuto.depth + 1e-6 < exact) {
          violations++;
        }

        // Explicit sweep across every mip level.
        for (let lv = 0; lv < hiz.levelCount; lv++) {
          const q = hiz.queryMaxDepth(u0, v0, u1, v1, lv);
          if (reversedZ ? q.depth > exact + 1e-6 : q.depth + 1e-6 < exact) {
            violations++;
          }
        }
      }

      assert.equal(
        violations,
        0,
        `NPOT ${w}x${h} (rev=${reversedZ}) had ${violations} conservative Hi-Z violations`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Frustum Plane Normalization & Degenerate Near-Zero Planes
// ---------------------------------------------------------------------------

test('Frustum plane normalization holds under extreme matrix scales, FOV/aspect ratios, and out reuse', () => {
  const cam = makeCamera({
    eye: [4200, 180, -6100],
    target: [4320, 155, -5950],
    fovDeg: 65,
    aspect: 16 / 9,
    near: 0.5,
    far: 1500,
  });

  const basePlanes = extractFrustumPlanes(cam.viewProj);

  // Math.hypot normalization preserves exact unit normals and plane distances across 1e-100 .. 1e100.
  for (const scale of [1e-100, 1e-20, 1e20, 1e100]) {
    const scaled = new Float64Array(16);
    for (let i = 0; i < 16; i++) scaled[i] = cam.viewProj[i] * scale;
    const p = extractFrustumPlanes(scaled);
    for (let idx = 0; idx < 6; idx++) {
      const o = idx * 4;
      const len = Math.hypot(p[o], p[o + 1], p[o + 2]);
      assert.ok(Math.abs(len - 1.0) < 1e-12, `scale=${scale} plane=${idx} len=${len}`);
      for (let k = 0; k < 4; k++) {
        assert.ok(
          Math.abs(p[o + k] - basePlanes[o + k]) <= 1e-12 * (1 + Math.abs(basePlanes[o + k])),
          `scale=${scale} plane=${idx} comp=${k} mismatch`,
        );
      }
    }
  }

  // Extreme FOV, ultrawide aspect, and high far/near ratio keep unit-length normals.
  const configs = [
    { fovDeg: 1, aspect: 32 / 9, near: 0.01, far: 1e6 },
    { fovDeg: 150, aspect: 0.25, near: 0.05, far: 5e5 },
  ];
  for (const cfg of configs) {
    const c = makeCamera({ eye: [0, 5, 0], target: [0, 5, -100], ...cfg });
    const p = extractFrustumPlanes(c.viewProj);
    for (let idx = 0; idx < 6; idx++) {
      const len = Math.hypot(p[idx * 4], p[idx * 4 + 1], p[idx * 4 + 2]);
      assert.ok(Math.abs(len - 1.0) < 1e-12, `cfg=${JSON.stringify(cfg)} plane=${idx} len=${len}`);
    }
  }

  // Pre-allocated `out` buffer is returned in-place and completely overwritten.
  const out = new Float64Array(24);
  out.fill(999);
  const ret = extractFrustumPlanes(cam.viewProj, { out });
  assert.equal(ret, out);
  for (let i = 0; i < 24; i++) {
    assert.ok(Math.abs(out[i] - basePlanes[i]) < 1e-15);
  }
});

test('Degenerate, zero-length, infinite-far, and subnormal frustum planes behave deterministically', () => {
  // 1. All-zero matrix -> all 6 planes become (0, 0, 0, +1e30) (conservatively keep everything inside).
  const zeroPlanes = extractFrustumPlanes(new Float64Array(16));
  for (let p = 0; p < 6; p++) {
    assert.deepEqual(Array.from(zeroPlanes.slice(p * 4, p * 4 + 4)), [0, 0, 0, 1e30]);
  }
  assert.equal(testSphereFrustum(zeroPlanes, 1e6, -1e6, 1e6, 5), CULL_INSIDE);
  assert.equal(testAabbFrustum(zeroPlanes, -1e6, -1e6, -1e6, 1e6, 1e6, 1e6), CULL_INSIDE);
  assert.equal(testPointFrustum(zeroPlanes, 1e6, 0, 0), true);

  // 2. Degenerate negative-d plane (r3 === (0,0,0,-1), r0=r1=r2=0) -> (0, 0, 0, -1e30) rejects all.
  const negD = new Float64Array(16);
  negD[15] = -1;
  const negPlanes = extractFrustumPlanes(negD);
  for (let p = 0; p < 6; p++) {
    assert.deepEqual(Array.from(negPlanes.slice(p * 4, p * 4 + 4)), [0, 0, 0, -1e30]);
  }
  assert.equal(testSphereFrustum(negPlanes, 0, 0, 0, 1), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(negPlanes, -1, -1, -1, 1, 1, 1), CULL_OUTSIDE);
  assert.equal(testPointFrustum(negPlanes, 0, 0, 0), false);

  // 3. Infinite far-plane perspective matrix: r3 - r2 has zero normal and positive d = 2*near.
  const infProj = mat4Create();
  const f = 1.0 / Math.tan(Math.PI / 6);
  const near = 0.5;
  infProj.fill(0);
  infProj[0] = f;
  infProj[5] = f;
  infProj[10] = -1.0;
  infProj[11] = -1.0;
  infProj[14] = -2.0 * near;
  const infPlanes = extractFrustumPlanes(infProj);
  assert.deepEqual(Array.from(infPlanes.slice(PLANE_FAR * 4, PLANE_FAR * 4 + 4)), [0, 0, 0, 1e30]);
  for (const p of [PLANE_LEFT, PLANE_RIGHT, PLANE_BOTTOM, PLANE_TOP, PLANE_NEAR]) {
    const len = Math.hypot(infPlanes[p * 4], infPlanes[p * 4 + 1], infPlanes[p * 4 + 2]);
    assert.ok(Math.abs(len - 1.0) < 1e-12);
  }
  assert.equal(testPointFrustum(infPlanes, 0, 0, -1e8), true);
  assert.equal(testPointFrustum(infPlanes, 0, 0, -0.1), false); // in front of near=0.5

  // 4. Singular matrix with row3 === row0 -> RIGHT plane degenerates cleanly.
  const sing = mat4Create();
  sing[0] = 0; sing[4] = 0; sing[8] = 0; sing[12] = 0;
  sing[3] = 0; sing[7] = 0; sing[11] = 0; sing[15] = 0;
  const singPlanes = extractFrustumPlanes(sing);
  assert.deepEqual(Array.from(singPlanes.slice(PLANE_RIGHT * 4, PLANE_RIGHT * 4 + 4)), [0, 0, 0, 1e30]);
  assert.deepEqual(Array.from(singPlanes.slice(PLANE_LEFT * 4, PLANE_LEFT * 4 + 4)), [0, 0, 0, 1e30]);

  // 5. D3D mode with zero row2 degenerates NEAR plane safely.
  const d3dZeroNear = extractFrustumPlanes(new Float64Array(16), { ndcDepthMode: 'd3d' });
  assert.deepEqual(Array.from(d3dZeroNear.slice(PLANE_NEAR * 4, PLANE_NEAR * 4 + 4)), [0, 0, 0, 1e30]);

  // 6. Subnormal plane normal (len = 1e-320) would overflow 1/len to Infinity;
  //    extractFrustumPlanes() falls back cleanly to (0, 0, 0, ±1e30).
  const subnormal = new Float64Array(16);
  subnormal[0] = 1e-320;
  const subPlanes = extractFrustumPlanes(subnormal);
  assert.deepEqual(Array.from(subPlanes.slice(PLANE_LEFT * 4, PLANE_LEFT * 4 + 4)), [0, 0, 0, 1e30]);
  assert.deepEqual(Array.from(subPlanes.slice(PLANE_RIGHT * 4, PLANE_RIGHT * 4 + 4)), [0, 0, 0, 1e30]);
  assert.equal(testSphereFrustum(subPlanes, 0, 0, 0, 1), CULL_INSIDE);
  assert.equal(testAabbFrustum(subPlanes, -1, -1, -1, 1, 1, 1), CULL_INSIDE);
  for (let i = 0; i < subPlanes.length; i++) {
    assert.ok(Number.isFinite(subPlanes[i]), `subPlanes[${i}] must be finite`);
  }
  const subnormalNeg = new Float64Array(16);
  subnormalNeg[0] = 1e-320;
  subnormalNeg[12] = -1;
  const subNegPlanes = extractFrustumPlanes(subnormalNeg);
  assert.deepEqual(Array.from(subNegPlanes.slice(PLANE_LEFT * 4, PLANE_LEFT * 4 + 4)), [0, 0, 0, -1e30]);
  assert.deepEqual(Array.from(subNegPlanes.slice(PLANE_RIGHT * 4, PLANE_RIGHT * 4 + 4)), [0, 0, 0, 1e30]);
  const infNormal = new Float64Array(16);
  infNormal[0] = Infinity;
  const infNormPlanes = extractFrustumPlanes(infNormal);
  assert.deepEqual(Array.from(infNormPlanes.slice(PLANE_LEFT * 4, PLANE_LEFT * 4 + 4)), [0, 0, 0, 1e30]);
});

test('Direct degenerate plane tuples passed to frustum query helpers', () => {
  const mkPlanes = (nx, ny, nz, d) => {
    const out = new Float64Array(24);
    for (let i = 0; i < 6; i++) {
      out[i * 4] = nx;
      out[i * 4 + 1] = ny;
      out[i * 4 + 2] = nz;
      out[i * 4 + 3] = d;
    }
    return out;
  };

  // All-inside zero normal with huge positive d.
  const allIn = mkPlanes(0, 0, 0, 1e30);
  assert.equal(planeSignedDistance(allIn, 0, 10, 20, 30), 1e30);
  assert.equal(testSphereFrustum(allIn, 0, 0, 0, 1), CULL_INSIDE);
  assert.equal(testAabbFrustum(allIn, -1, -1, -1, 1, 1, 1), CULL_INSIDE);

  // Zero normal with d=0 lies exactly on plane boundary (within tol -> CULL_INTERSECT).
  const onPlane = mkPlanes(0, 0, 0, 0);
  assert.equal(testSphereFrustum(onPlane, 0, 0, 0, 0), CULL_INTERSECT);
  assert.equal(testAabbFrustum(onPlane, -1, -1, -1, 1, 1, 1), CULL_INTERSECT);
  assert.equal(testPointFrustum(onPlane, 0, 0, 0), true);

  // Very small non-zero normal (1e-12) still stays finite; radius=1 at d=1 touches boundary within tol.
  const tiny = mkPlanes(1e-12, 0, 0, 1);
  assert.equal(testSphereFrustum(tiny, 0, 0, 0, 1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(tiny, 0, 0, 0, 0.5), CULL_INSIDE);
  assert.equal(testAabbFrustum(tiny, -1, -1, -1, 1, 1, 1), CULL_INSIDE);
});

// ---------------------------------------------------------------------------
// 4. Deterministic 10k-Object Full-Pipeline Stress Sweep (0 False Negatives)
// ---------------------------------------------------------------------------

test('Deterministic 10k-object stress sweep: 0 false negatives against exact brute-force visibility', () => {
  const rng = makeRng(0xD00DFEED);
  const eye = [4200, 180, -6100];
  const cam = makeCamera({
    eye,
    target: [4200, 180, -6200],
    fovDeg: 60,
    aspect: 16 / 9,
    near: 0.5,
    far: 500,
  });

  // Build NPOT 127x63 depth buffer with solid occluder walls, a pillar, and sky gaps.
  const hizW = 127;
  const hizH = 63;
  const depthBuf = new Float32Array(hizW * hizH);
  depthBuf.fill(1.0);

  const depthAtZ = (worldZ) => {
    const c = new Float64Array(4);
    transformPoint4(c, cam.viewProj, eye[0], eye[1], worldZ, 1.0);
    return Math.max(0.0, Math.min(1.0, 0.5 * (c[2] / c[3]) + 0.5));
  };
  const wallDepth = depthAtZ(eye[2] - 25); // solid wall 25m ahead
  const pillarDepth = depthAtZ(eye[2] - 12); // closer pillar 12m ahead

  for (let y = 12; y < 52; y++) {
    for (let x = 18; x < 58; x++) depthBuf[y * hizW + x] = wallDepth;
    for (let x = 74; x < 112; x++) depthBuf[y * hizW + x] = wallDepth;
  }
  for (let y = 18; y < 44; y++) {
    for (let x = 60; x < 71; x++) depthBuf[y * hizW + x] = pillarDepth;
  }
  // Punch odd-border sky holes so peeking objects must remain visible.
  depthBuf[25 * hizW + 35] = 1.0;
  depthBuf[62 * hizW + 126] = 1.0;

  const hiz = new HiZPyramid(hizW, hizH, depthBuf);
  const frustumCorners = extractFrustumCorners(cam.invViewProj);

  const TOTAL = 10_000;
  const maxDistance = 320;
  const minPixelSize = 2.0;
  const hizDepthBias = 1e-5;
  const nearWEps = 1e-5;
  const projection = {
    isOrtho: false,
    fovYRadians: cam.fovYRadians,
    viewportHeightPx: 720,
  };

  // 26 unit sphere direction samples (6 cardinal + 12 edge + 8 corner).
  const dirs = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const l = Math.hypot(dx, dy, dz);
        dirs.push([dx / l, dy / l, dz / l]);
      }
    }
  }

  const objects = [];
  for (let i = 0; i < TOTAL; i++) {
    // Mix close wall-straddlers/behind-wall items, mid-range, far-culled, tiny pixel-culled, and behind-camera.
    let cx;
    let cy;
    let cz;
    let hx;
    let hy;
    let hz;
    let isAabb = (i & 1) === 0;

    if (i < 2500) {
      // Behind / in front of walls & pillar to exercise Hi-Z heavily.
      cx = eye[0] + (rng() * 2 - 1) * 45;
      cy = eye[1] + (rng() * 2 - 1) * 25;
      cz = eye[2] - (4 + rng() * 90);
      hx = 0.4 + rng() * 3.5;
      hy = 0.4 + rng() * 3.5;
      hz = 0.4 + rng() * 3.5;
    } else if (i < 4500) {
      // Distant objects to trigger distance culling + small-object culling.
      cx = eye[0] + (rng() * 2 - 1) * 420;
      cy = eye[1] + (rng() * 2 - 1) * 180;
      cz = eye[2] - (100 + rng() * 380);
      const tiny = i % 3 === 0;
      hx = tiny ? 0.02 + rng() * 0.08 : 0.5 + rng() * 8;
      hy = tiny ? 0.02 + rng() * 0.08 : 0.5 + rng() * 8;
      hz = tiny ? 0.02 + rng() * 0.08 : 0.5 + rng() * 8;
    } else {
      // General 360-degree sweep including near-plane straddlers and behind-camera items.
      cx = eye[0] + (rng() * 2 - 1) * 260;
      cy = eye[1] + (rng() * 2 - 1) * 140;
      cz = eye[2] + (rng() * 2 - 1) * 260;
      const huge = i % 40 === 0;
      hx = (huge ? 20 : 1) * (0.2 + rng() * 4.5);
      hy = (huge ? 20 : 1) * (0.2 + rng() * 4.5);
      hz = (huge ? 20 : 1) * (0.2 + rng() * 4.5);
    }

    const radius = isAabb ? Math.hypot(hx, hy, hz) : Math.max(hx, hy, hz);
    const obj = {
      id: `obj-${i}`,
      cx,
      cy,
      cz,
      radius,
      renderPass: i % 5 === 0 ? RENDER_PASS.TRANSPARENT : RENDER_PASS.OPAQUE,
      blendMode: i % 5 === 0 ? BLEND_MODE.ALPHA_BLEND : BLEND_MODE.OPAQUE,
      shaderId: (i * 13) & 0xFFFF,
      materialId: (i * 29) & 0xFFFF,
      lodLevel: i & 7,
    };
    if (isAabb) {
      obj.minX = cx - hx;
      obj.maxX = cx + hx;
      obj.minY = cy - hy;
      obj.maxY = cy + hy;
      obj.minZ = cz - hz;
      obj.maxZ = cz + hz;
    }
    objects.push(obj);
  }

  const cameraArg = {
    pos: eye,
    viewProj: cam.viewProj,
    near: cam.near,
    far: cam.far,
    projection,
  };
  const opts = { defaultMaxDistance: maxDistance, minPixelSize, hizDepthBias, nearWEps };

  const run1 = cullSceneBatch(objects, cameraArg, hiz, opts);
  const run2 = cullSceneBatch(objects, cameraArg, hiz, opts);

  // Determinism check.
  assert.deepEqual(run2.culledCounts, run1.culledCounts);
  assert.deepEqual(Array.from(run2.sortKeys), Array.from(run1.sortKeys));

  // Accounting & sort-key monotonicity check.
  const { visible, culledCounts, sortKeys } = run1;
  assert.equal(
    culledCounts.distance + culledCounts.pixelSize + culledCounts.frustum + culledCounts.hiz,
    culledCounts.total,
  );
  assert.equal(visible.length + culledCounts.total, TOTAL);
  assert.equal(sortKeys.length, visible.length);
  for (let i = 0; i < sortKeys.length; i++) {
    assert.equal(sortKeys[i], visible[i].sortKey);
    if (i > 0) assert.ok(sortKeys[i - 1] <= sortKeys[i], `sortKeys unsorted at ${i}`);
  }

  // Verify every single culled object against exact brute-force visibility oracle.
  const visibleIds = new Set(visible.map((v) => v.id));
  let falseNegatives = 0;

  const isSampleInFrustum = (obj) => {
    if (isPointStrictlyInsideNdc(cam.viewProj, obj.cx, obj.cy, obj.cz, 1e-3)) return true;
    const hasAabb = obj.minX !== undefined;
    if (hasAabb) {
      for (const x of [obj.minX, obj.maxX]) {
        for (const y of [obj.minY, obj.maxY]) {
          for (const z of [obj.minZ, obj.maxZ]) {
            if (isPointStrictlyInsideNdc(cam.viewProj, x, y, z, 1e-3)) return true;
          }
        }
      }
      const faceCenters = [
        [obj.minX, obj.cy, obj.cz], [obj.maxX, obj.cy, obj.cz],
        [obj.cx, obj.minY, obj.cz], [obj.cx, obj.maxY, obj.cz],
        [obj.cx, obj.cy, obj.minZ], [obj.cx, obj.cy, obj.maxZ],
      ];
      for (const [fx, fy, fz] of faceCenters) {
        if (isPointStrictlyInsideNdc(cam.viewProj, fx, fy, fz, 1e-3)) return true;
      }
      for (let c = 0; c < 8; c++) {
        const [fx, fy, fz] = frustumCorners[c];
        if (fx > obj.minX && fx < obj.maxX && fy > obj.minY && fy < obj.maxY && fz > obj.minZ && fz < obj.maxZ) {
          return true;
        }
      }
      return false;
    }

    for (let k = 0; k < dirs.length; k++) {
      const [dx, dy, dz] = dirs[k];
      if (
        isPointStrictlyInsideNdc(cam.viewProj, obj.cx + dx * obj.radius * 0.999, obj.cy + dy * obj.radius * 0.999, obj.cz + dz * obj.radius * 0.999, 1e-3) ||
        isPointStrictlyInsideNdc(cam.viewProj, obj.cx + dx * obj.radius * 0.5, obj.cy + dy * obj.radius * 0.5, obj.cz + dz * obj.radius * 0.5, 1e-3)
      ) {
        return true;
      }
    }
    for (let c = 0; c < 8; c++) {
      const [fx, fy, fz] = frustumCorners[c];
      if (Math.hypot(fx - obj.cx, fy - obj.cy, fz - obj.cz) < obj.radius * 0.999) {
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < TOTAL; i++) {
    const obj = objects[i];
    if (visibleIds.has(obj.id)) continue;

    // 1. Legitimately distance-culled?
    const dist = Math.hypot(obj.cx - eye[0], obj.cy - eye[1], obj.cz - eye[2]);
    if (Math.max(0, dist - obj.radius) > maxDistance) continue;

    // 2. Legitimately pixel-size-culled?
    if (estimateSpherePixelDiameter(eye, obj.cx, obj.cy, obj.cz, obj.radius, projection) < minPixelSize) continue;

    // 3. Legitimately frustum-culled? (No sampled point inside NDC and no frustum corner inside bound.)
    if (!isSampleInFrustum(obj)) continue;

    // 4. Must be legitimately Hi-Z occluded against exact brute-force mip-0 scan!
    const hasAabb = obj.minX !== undefined;
    const minX = hasAabb ? obj.minX : obj.cx - obj.radius;
    const maxX = hasAabb ? obj.maxX : obj.cx + obj.radius;
    const minY = hasAabb ? obj.minY : obj.cy - obj.radius;
    const maxY = hasAabb ? obj.maxY : obj.cy + obj.radius;
    const minZ = hasAabb ? obj.minZ : obj.cz - obj.radius;
    const maxZ = hasAabb ? obj.maxZ : obj.cz + obj.radius;

    const rect = projectAabbToScreenRect(cam.viewProj, minX, minY, minZ, maxX, maxY, maxZ, { nearWEps });
    if (rect.behindNear || rect.offscreen) {
      falseNegatives++;
      continue;
    }

    const exactMip0Max = exactMip0Extrema(depthBuf, hizW, hizH, rect.minU, rect.minV, rect.maxU, rect.maxV, false);
    if (!(rect.nearestDepth > exactMip0Max + hizDepthBias - 1e-6)) {
      falseNegatives++;
    }
  }

  assert.equal(falseNegatives, 0, `10k stress sweep had ${falseNegatives} false negatives`);
  assert.ok(culledCounts.distance > 100, `expected distance culls, got ${culledCounts.distance}`);
  assert.ok(culledCounts.pixelSize > 100, `expected pixel-size culls, got ${culledCounts.pixelSize}`);
  assert.ok(culledCounts.frustum > 1000, `expected frustum culls, got ${culledCounts.frustum}`);
  assert.ok(culledCounts.hiz > 100, `expected Hi-Z culls, got ${culledCounts.hiz}`);
  assert.ok(visible.length > 500, `expected visible objects, got ${visible.length}`);
});
