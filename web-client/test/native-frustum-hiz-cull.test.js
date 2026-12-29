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
  makeSortKey,
  decodeSortKey,
  sortDrawBatches,
  packSortKeysBigUint64,
  cullSceneBatch,
} from '../public/native/frustum-hiz-cull.mjs';

// Deterministic PRNG (Mulberry32) so 50k randomized tests are reproducible.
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
  return { view, proj, viewProj: vp, invViewProj: invVp, eye, near, far, fovYRadians: (fovDeg * Math.PI) / 180, aspect };
}

function isPointStrictlyInsideNdc(vp, x, y, z, eps = 1e-6) {
  const c = new Float64Array(4);
  transformPoint4(c, vp, x, y, z, 1.0);
  if (c[3] <= 0) return false;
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

// ---------------------------------------------------------------------------
// 1. Gribb-Hartmann 6-Plane Frustum Extraction (WebGL2 [-1, 1] NDC)
// ---------------------------------------------------------------------------

test('Gribb-Hartmann perspective planes are unit-length, inward-pointing, and fit all 8 frustum corners', () => {
  const cam = makeCamera({
    eye: [4200, 180, -6100],
    target: [4320, 155, -5950],
    fovDeg: 65,
    aspect: 16 / 9,
    near: 0.5,
    far: 1500,
  });

  const planes = extractFrustumPlanes(cam.viewProj, { ndcDepthMode: 'gl' });
  const corners = extractFrustumCorners(cam.invViewProj);

  // All 6 normals must be unit length.
  for (let p = 0; p < 6; p++) {
    const len = Math.hypot(planes[p * 4], planes[p * 4 + 1], planes[p * 4 + 2]);
    assert.ok(Math.abs(len - 1.0) < 1e-12, `plane ${p} normal length=${len}`);
  }

  // Every corner must be >= 0 distance from every plane (within float64 tolerance).
  for (let c = 0; c < 8; c++) {
    const [x, y, z] = corners[c];
    for (let p = 0; p < 6; p++) {
      const d = planeSignedDistance(planes, p, x, y, z);
      assert.ok(d >= -1e-6, `corner ${c} behind plane ${p}: dist=${d}`);
    }
  }

  // Specific boundary checks: corners 0..3 lie on NEAR, 4..7 lie on FAR.
  for (let c = 0; c < 4; c++) {
    const [x, y, z] = corners[c];
    assert.ok(Math.abs(planeSignedDistance(planes, PLANE_NEAR, x, y, z)) < 1e-6);
  }
  for (let c = 4; c < 8; c++) {
    const [x, y, z] = corners[c];
    assert.ok(Math.abs(planeSignedDistance(planes, PLANE_FAR, x, y, z)) < 1e-4);
  }
  // Left (0,3,4,7), Right (1,2,5,6), Bottom (0,1,4,5), Top (2,3,6,7)
  for (const c of [0, 3, 4, 7]) assert.ok(Math.abs(planeSignedDistance(planes, PLANE_LEFT, ...corners[c])) < 1e-4);
  for (const c of [1, 2, 5, 6]) assert.ok(Math.abs(planeSignedDistance(planes, PLANE_RIGHT, ...corners[c])) < 1e-4);
  for (const c of [0, 1, 4, 5]) assert.ok(Math.abs(planeSignedDistance(planes, PLANE_BOTTOM, ...corners[c])) < 1e-4);
  for (const c of [2, 3, 6, 7]) assert.ok(Math.abs(planeSignedDistance(planes, PLANE_TOP, ...corners[c])) < 1e-4);
});

test('Gribb-Hartmann WebGL2 [-1,1] near plane keeps z_ndc in [-1, 0) while D3D9 [0,1] wrongly culls it', () => {
  const cam = makeCamera({
    eye: [0, 0, 0],
    target: [0, 0, -100],
    fovDeg: 60,
    aspect: 1.0,
    near: 1.0,
    far: 100.0,
  });

  // View point at z = -1.25 => WebGL2 NDC z = (101*(-1.25) + 200) / (99*(-1.25))? No:
  // proj[10] = -101/99, proj[14] = -200/99, c_z = (-101/99)*(-1.25) - 200/99 = -73.75/99, c_w = 1.25 => ndc_z ≈ -0.596
  const pt = [0, 0, -1.25];
  assert.ok(isPointStrictlyInsideNdc(cam.viewProj, ...pt), 'point must be inside WebGL2 NDC [-1,1]');

  const glPlanes = extractFrustumPlanes(cam.viewProj, { ndcDepthMode: 'gl' });
  const d3dPlanes = extractFrustumPlanes(cam.viewProj, { ndcDepthMode: 'd3d' });

  assert.equal(testPointFrustum(glPlanes, ...pt), true, 'GL planes must accept z_ndc ≈ -0.60');
  assert.equal(testPointFrustum(d3dPlanes, ...pt), false, 'D3D9 planes wrongly reject z_ndc ≈ -0.60');
});

test('Gribb-Hartmann orthographic CSM cascade matrix produces exact box planes', () => {
  const ortho = mat4Create();
  mat4OrthoGL(ortho, -50, 75, -30, 40, 10, 210);
  const planes = extractFrustumPlanes(ortho);

  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_LEFT, -50, 0, -50)) < 1e-12);
  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_RIGHT, 75, 0, -50)) < 1e-12);
  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_BOTTOM, 0, -30, -50)) < 1e-12);
  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_TOP, 0, 40, -50)) < 1e-12);
  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_NEAR, 0, 0, -10)) < 1e-12);
  assert.ok(Math.abs(planeSignedDistance(planes, PLANE_FAR, 0, 0, -210)) < 1e-12);

  assert.equal(testAabbFrustum(planes, -49, -29, -209, 74, 39, -11), CULL_INSIDE);
  assert.equal(testAabbFrustum(planes, 76, -10, -100, 90, 10, -50), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(planes, 70, -10, -100, 90, 10, -50), CULL_INTERSECT);
});

test('extractFrustumPlanes validates inputs', () => {
  assert.throws(() => extractFrustumPlanes(null), TypeError);
  assert.throws(() => extractFrustumPlanes(new Float32Array(8)), TypeError);
  assert.throws(() => extractFrustumPlanes(mat4Create(), { ndcDepthMode: 'vulkan' }), RangeError);
});

// ---------------------------------------------------------------------------
// 2. Sphere & AABB Frustum Culling — 50,000 Random Bounding Volumes (0 False Negatives!)
// ---------------------------------------------------------------------------

test('Sphere frustum culling: 0 false negatives across 50,000 random spheres (perspective + SWG-scale + float32 VP + ortho)', () => {
  const rng = makeRng(0x5F3759DF);
  const ortho = mat4Create();
  mat4OrthoGL(ortho, -120, 120, -80, 80, 1, 400);
  const orthoInv = mat4Create();
  mat4Invert(orthoInv, ortho);

  const perspOrigin = makeCamera({ eye: [0, 2, 0], target: [0, 2, -100], fovDeg: 60, aspect: 16 / 9, near: 0.5, far: 500 });
  const perspSwg = makeCamera({ eye: [4200, 180, -6100], target: [4120, 140, -6220], fovDeg: 75, aspect: 16 / 10, near: 0.25, far: 1200 });
  const perspF32 = new Float32Array(perspSwg.viewProj);

  const scenarios = [
    { name: 'persp-origin', vp: perspOrigin.viewProj, inv: perspOrigin.invViewProj, origin: [0, 2, 0], spread: 600, rMax: 45, eps: 1e-5 },
    { name: 'persp-swg-f64', vp: perspSwg.viewProj, inv: perspSwg.invViewProj, origin: [4200, 180, -6100], spread: 1400, rMax: 60, eps: 1e-5 },
    { name: 'persp-swg-f32', vp: perspF32, inv: perspSwg.invViewProj, origin: [4200, 180, -6100], spread: 1400, rMax: 60, eps: 1e-5 },
    { name: 'ortho-csm', vp: ortho, inv: orthoInv, origin: [0, 0, -200], spread: 350, rMax: 30, eps: 1e-5 },
  ];

  // 26 unit sphere direction samples (6 cardinal + 12 edge + 8 corner)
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

  const TOTAL = 50_000;
  let culled = 0;
  let inside = 0;
  let intersect = 0;
  let falseNegatives = 0;
  let insideSoundnessFails = 0;

  // Precompute frustum corners per scenario for exact "is corner inside sphere" check.
  const cornersByScenario = scenarios.map((s) => extractFrustumCorners(s.inv));
  const planesByScenario = scenarios.map((s) => extractFrustumPlanes(s.vp));

  for (let i = 0; i < TOTAL; i++) {
    const si = i % scenarios.length;
    const sc = scenarios[si];
    const planes = planesByScenario[si];
    const corners = cornersByScenario[si];

    const cx = sc.origin[0] + (rng() * 2 - 1) * sc.spread;
    const cy = sc.origin[1] + (rng() * 2 - 1) * sc.spread * 0.6;
    const cz = sc.origin[2] + (rng() * 2 - 1) * sc.spread;
    // Mix tiny, medium, and huge spheres including near-plane straddlers.
    const r = i % 20 === 0 ? rng() * sc.rMax * 4 : rng() * sc.rMax;

    const res = testSphereFrustum(planes, cx, cy, cz, r, sc.eps);

    if (res === CULL_OUTSIDE) {
      culled++;
      // Verify NO sampled point in the sphere lies strictly inside the WebGL2 frustum!
      let hit = isPointStrictlyInsideNdc(sc.vp, cx, cy, cz, 1e-3);
      if (!hit) {
        for (let k = 0; k < dirs.length; k++) {
          const [dx, dy, dz] = dirs[k];
          if (
            isPointStrictlyInsideNdc(sc.vp, cx + dx * r * 0.999, cy + dy * r * 0.999, cz + dz * r * 0.999, 1e-3) ||
            isPointStrictlyInsideNdc(sc.vp, cx + dx * r * 0.5, cy + dy * r * 0.5, cz + dz * r * 0.5, 1e-3)
          ) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) {
        // Check if any frustum corner lies inside the sphere.
        for (let c = 0; c < 8; c++) {
          const [fx, fy, fz] = corners[c];
          if (Math.hypot(fx - cx, fy - cy, fz - cz) < r * 0.999) {
            hit = true;
            break;
          }
        }
      }
      if (hit) falseNegatives++;
    } else if (res === CULL_INSIDE) {
      inside++;
      // Soundness: center and surface points must all be inside NDC (with tiny float32 slack).
      const ndcTol = sc.vp instanceof Float32Array ? -1e-2 : -1e-4;
      const checkPt = (px, py, pz) => {
        const c = new Float64Array(4);
        transformPoint4(c, sc.vp, px, py, pz, 1.0);
        if (c[3] <= 0) return false;
        const iw = 1.0 / c[3];
        const nx = c[0] * iw, ny = c[1] * iw, nz = c[2] * iw;
        return nx >= -1 + ndcTol && nx <= 1 - ndcTol && ny >= -1 + ndcTol && ny <= 1 - ndcTol && nz >= -1 + ndcTol && nz <= 1 - ndcTol;
      };
      if (!checkPt(cx, cy, cz)) insideSoundnessFails++;
      for (let k = 0; k < 6; k++) {
        const [dx, dy, dz] = dirs[k];
        if (!checkPt(cx + dx * r, cy + dy * r, cz + dz * r)) insideSoundnessFails++;
      }
    } else {
      intersect++;
    }
  }

  assert.equal(falseNegatives, 0, `Sphere culling had ${falseNegatives} false negatives out of ${TOTAL}`);
  assert.equal(insideSoundnessFails, 0, `Sphere CULL_INSIDE soundness failures: ${insideSoundnessFails}`);
  assert.ok(culled > 10_000, `expected substantial culling, got culled=${culled}`);
  assert.ok(inside > 100 && intersect > 1_000, `expected all 3 classifications, got inside=${inside} intersect=${intersect}`);
});

test('AABB frustum culling: 0 false negatives across 50,000 random AABBs (perspective + SWG-scale + float32 VP + ortho)', () => {
  const rng = makeRng(0x1337C0DE);
  const ortho = mat4Create();
  mat4OrthoGL(ortho, -120, 120, -80, 80, 1, 400);
  const orthoInv = mat4Create();
  mat4Invert(orthoInv, ortho);

  const perspOrigin = makeCamera({ eye: [0, 2, 0], target: [0, 2, -100], fovDeg: 60, aspect: 16 / 9, near: 0.5, far: 500 });
  const perspSwg = makeCamera({ eye: [-5500, 95, 7200], target: [-5400, 110, 7100], fovDeg: 70, aspect: 16 / 9, near: 0.5, far: 1500 });
  const perspF32 = new Float32Array(perspSwg.viewProj);

  const scenarios = [
    { vp: perspOrigin.viewProj, inv: perspOrigin.invViewProj, origin: [0, 2, 0], spread: 600, hMax: 40, eps: 1e-5 },
    { vp: perspSwg.viewProj, inv: perspSwg.invViewProj, origin: [-5500, 95, 7200], spread: 1600, hMax: 70, eps: 1e-5 },
    { vp: perspF32, inv: perspSwg.invViewProj, origin: [-5500, 95, 7200], spread: 1600, hMax: 70, eps: 1e-5 },
    { vp: ortho, inv: orthoInv, origin: [0, 0, -200], spread: 350, hMax: 30, eps: 1e-5 },
  ];

  const cornersByScenario = scenarios.map((s) => extractFrustumCorners(s.inv));
  const planesByScenario = scenarios.map((s) => extractFrustumPlanes(s.vp));

  const TOTAL = 50_000;
  let culled = 0;
  let inside = 0;
  let intersect = 0;
  let falseNegatives = 0;
  let insideSoundnessFails = 0;

  for (let i = 0; i < TOTAL; i++) {
    const si = i % scenarios.length;
    const sc = scenarios[si];
    const planes = planesByScenario[si];
    const frustumCorners = cornersByScenario[si];

    const cx = sc.origin[0] + (rng() * 2 - 1) * sc.spread;
    const cy = sc.origin[1] + (rng() * 2 - 1) * sc.spread * 0.6;
    const cz = sc.origin[2] + (rng() * 2 - 1) * sc.spread;
    const hx = (i % 25 === 0 ? 4 : 1) * rng() * sc.hMax;
    const hy = (i % 25 === 0 ? 4 : 1) * rng() * sc.hMax;
    const hz = (i % 25 === 0 ? 4 : 1) * rng() * sc.hMax;
    const minX = cx - hx, maxX = cx + hx;
    const minY = cy - hy, maxY = cy + hy;
    const minZ = cz - hz, maxZ = cz + hz;

    const res = testAabbFrustum(planes, minX, minY, minZ, maxX, maxY, maxZ, sc.eps);

    if (res === CULL_OUTSIDE) {
      culled++;
      let hit = false;
      // Check all 8 box corners + center + 6 face centers.
      for (const x of [minX, maxX]) {
        for (const y of [minY, maxY]) {
          for (const z of [minZ, maxZ]) {
            if (isPointStrictlyInsideNdc(sc.vp, x, y, z, 1e-3)) {
              hit = true;
              break;
            }
          }
          if (hit) break;
        }
        if (hit) break;
      }
      if (!hit) {
        const samples = [
          [cx, cy, cz],
          [minX, cy, cz], [maxX, cy, cz],
          [cx, minY, cz], [cx, maxY, cz],
          [cx, cy, minZ], [cx, cy, maxZ],
        ];
        for (const [sx, sy, sz] of samples) {
          if (isPointStrictlyInsideNdc(sc.vp, sx, sy, sz, 1e-3)) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) {
        // Check if any frustum corner lies strictly inside the AABB.
        for (let c = 0; c < 8; c++) {
          const [fx, fy, fz] = frustumCorners[c];
          if (fx > minX && fx < maxX && fy > minY && fy < maxY && fz > minZ && fz < maxZ) {
            hit = true;
            break;
          }
        }
      }
      if (hit) falseNegatives++;
    } else if (res === CULL_INSIDE) {
      inside++;
      const ndcTol = sc.vp instanceof Float32Array ? -1e-2 : -1e-4;
      for (const x of [minX, maxX]) {
        for (const y of [minY, maxY]) {
          for (const z of [minZ, maxZ]) {
            const c = new Float64Array(4);
            transformPoint4(c, sc.vp, x, y, z, 1.0);
            if (c[3] <= 0) {
              insideSoundnessFails++;
              continue;
            }
            const iw = 1.0 / c[3];
            const nx = c[0] * iw, ny = c[1] * iw, nz = c[2] * iw;
            if (!(nx >= -1 + ndcTol && nx <= 1 - ndcTol && ny >= -1 + ndcTol && ny <= 1 - ndcTol && nz >= -1 + ndcTol && nz <= 1 - ndcTol)) {
              insideSoundnessFails++;
            }
          }
        }
      }
    } else {
      intersect++;
    }
  }

  assert.equal(falseNegatives, 0, `AABB culling had ${falseNegatives} false negatives out of ${TOTAL}`);
  assert.equal(insideSoundnessFails, 0, `AABB CULL_INSIDE soundness failures: ${insideSoundnessFails}`);
  assert.ok(culled > 10_000, `expected substantial culling, got culled=${culled}`);
  assert.ok(inside > 100 && intersect > 1_000, `expected all 3 classifications, got inside=${inside} intersect=${intersect}`);
});

// ---------------------------------------------------------------------------
// 3. Conservative Hi-Z Depth Pyramid Occlusion Check
// ---------------------------------------------------------------------------

test('Hi-Z pyramid conservatively preserves NPOT odd border columns and rows', () => {
  const sizes = [
    [64, 64],
    [127, 73],
    [13, 9],
    [1, 17],
    [19, 1],
  ];

  for (const [w, h] of sizes) {
    // Fill with close occluder 0.2 except a single far hole (0.99) in the very last corner texel!
    const base = new Float32Array(w * h);
    base.fill(0.2);
    base[(h - 1) * w + (w - 1)] = 0.99;

    const hiz = new HiZPyramid(w, h, base);
    const topMip = hiz.mips[hiz.levelCount - 1];
    assert.equal(topMip.width, 1);
    assert.equal(topMip.height, 1);
    assert.ok(
      Math.abs(topMip.data[0] - 0.99) < 1e-6,
      `NPOT ${w}x${h} top mip lost far hole! got ${topMip.data[0]}`,
    );

    // Query covering the entire screen must see the hole and NOT cull at depth 0.5.
    const q = hiz.queryMaxDepth(0, 0, 1, 1);
    assert.ok(q.depth >= 0.99 - 1e-6, `NPOT ${w}x${h} queryMaxDepth missed border hole: ${q.depth}`);
  }
});

test('Hi-Z occlusion culls behind solid wall, preserves in-front/peeking/behind-near/offscreen boxes', () => {
  const cam = makeCamera({
    eye: [0, 0, 0],
    target: [0, 0, -100],
    fovDeg: 60,
    aspect: 1.0,
    near: 1.0,
    far: 100.0,
  });

  // Compute exact GL depth buffer value for a wall plane at z = -10.
  const wallClip = new Float64Array(4);
  transformPoint4(wallClip, cam.viewProj, 0, 0, -10, 1);
  const wallDepth = 0.5 * (wallClip[2] / wallClip[3]) + 0.5;

  // Build 64x64 depth buffer: central wall [16..47] x [16..47] at z=-10, sky elsewhere (1.0).
  const w = 64, h = 64;
  const buf = new Float32Array(w * h);
  buf.fill(1.0);
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) {
      buf[y * w + x] = wallDepth;
    }
  }
  const hiz = new HiZPyramid(w, h, buf);

  // 1. Small box strictly behind the center of the wall (z in [-30, -20]).
  const occluded = testAabbHiZ(hiz, cam.viewProj, -2, -2, -30, 2, 2, -20);
  assert.equal(occluded.occluded, true);
  assert.equal(occluded.reason, 'hiz-occluded');

  // 2. Box strictly in front of the wall (z in [-8, -5]).
  const inFront = testAabbHiZ(hiz, cam.viewProj, -1, -1, -8, 1, 1, -5);
  assert.equal(inFront.occluded, false);
  assert.equal(inFront.reason, 'visible');

  // 3. Box behind wall z, but wide enough to peek past the wall edge into sky depth 1.0.
  const peeking = testAabbHiZ(hiz, cam.viewProj, -12, -1, -25, 12, 1, -20);
  assert.equal(peeking.occluded, false);

  // 4. Box straddling camera near plane must NEVER be occluded.
  const straddling = testAabbHiZ(hiz, cam.viewProj, -1, -1, -5, 1, 1, 2);
  assert.equal(straddling.occluded, false);
  assert.equal(straddling.reason, 'behind-near');

  // 5. Completely off-screen box returns offscreen / not occluded.
  const offscreen = testAabbHiZ(hiz, cam.viewProj, 200, 200, -30, 205, 205, -20);
  assert.equal(offscreen.occluded, false);
  assert.equal(offscreen.reason, 'offscreen');

  // 6. Sphere behind wall via testSphereHiZ.
  const sphereBehind = testSphereHiZ(hiz, cam.viewProj, 0, 0, -25, 1.5);
  assert.equal(sphereBehind.occluded, true);

  // 7. Coplanar box sitting at exact wall depth must NOT self-occlude (depthBias guard).
  const coplanar = testAabbHiZ(hiz, cam.viewProj, -1, -1, -12, 1, 1, -10);
  assert.equal(coplanar.occluded, false);
});

test('Hi-Z reversed-Z mode uses min reduction and reversed occlusion comparison', () => {
  const w = 33, h = 25;
  const buf = new Float32Array(w * h);
  buf.fill(0.8); // near=1, far=0 -> 0.8 is close wall
  buf[12 * w + 32] = 0.05; // odd right border far hole

  const hiz = new HiZPyramid(w, h, buf, { reversedZ: true });
  const top = hiz.mips[hiz.levelCount - 1];
  assert.ok(Math.abs(top.data[0] - 0.05) < 1e-6);

  // Query inside solid wall region only -> sees 0.8
  const qWall = hiz.queryMaxDepth(0.1, 0.1, 0.3, 0.3);
  assert.ok(Math.abs(qWall.depth - 0.8) < 1e-6);

  // Query full screen -> sees 0.05 hole
  const qFull = hiz.queryMaxDepth(0.0, 0.0, 1.0, 1.0);
  assert.ok(Math.abs(qFull.depth - 0.05) < 1e-6);
});

test('Hi-Z fuzz: 2,000 random rects over NPOT depth buffer have 0 false occlusions vs brute-force mip-0 scan', () => {
  const rng = makeRng(0xCAFEBABE);
  const w = 67, h = 43;
  const buf = new Float32Array(w * h);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = 0.2 + rng() * 0.7;
  }
  const hiz = new HiZPyramid(w, h, buf);

  let falseOcclusions = 0;
  for (let i = 0; i < 2000; i++) {
    const u0 = rng() * 0.95;
    const v0 = rng() * 0.95;
    const u1 = u0 + rng() * (1 - u0);
    const v1 = v0 + rng() * (1 - v0);

    const hizMax = hiz.queryMaxDepth(u0, v0, u1, v1).depth;

    const x0 = Math.max(0, Math.min(w - 1, Math.floor(u0 * w)));
    const x1 = Math.max(0, Math.min(w - 1, Math.floor(u1 * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(v0 * h)));
    const y1 = Math.max(0, Math.min(h - 1, Math.floor(v1 * h)));
    let exactMax = -Infinity;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const v = buf[y * w + x];
        if (v > exactMax) exactMax = v;
      }
    }
    if (hizMax + 1e-6 < exactMax) {
      falseOcclusions++;
    }
  }
  assert.equal(falseOcclusions, 0, `Hi-Z underestimated exact max depth ${falseOcclusions} times`);
});

// ---------------------------------------------------------------------------
// 4. Distance Culling, Small-Object Pixel-Size Culling & 64-bit Sort Keys
// ---------------------------------------------------------------------------

test('Distance culling uses nearest sphere surface point conservatively', () => {
  const cam = [0, 0, 0];
  // Center at 110, radius 20 => nearest point 90 <= maxDistance 100 => NOT culled.
  const touching = testDistanceCull(cam, 0, 0, -110, 20, 100);
  assert.equal(touching.culled, false);
  assert.ok(Math.abs(touching.nearestDist - 90) < 1e-12);

  // Center at 125, radius 20 => nearest point 105 > 100 => culled.
  const far = testDistanceCull(cam, 0, 0, -125, 20, 100);
  assert.equal(far.culled, true);
  assert.ok(Math.abs(far.nearestDist - 105) < 1e-12);
});

test('Small-object screen-space pixel-size culling matches analytical perspective & ortho projection', () => {
  const cam = [0, 0, 0];
  const proj = {
    isOrtho: false,
    fovYRadians: Math.PI / 2, // tan(45°) = 1 => focalPx = H / 2
    viewportHeightPx: 1000,
  };

  // At distance 100m, radius 1m: 2 * 500 * (1 / sqrt(9999)) ≈ 10.0005 px
  const px = estimateSpherePixelDiameter(cam, 0, 0, -100, 1.0, proj);
  assert.ok(Math.abs(px - 10.0005) < 0.01, `unexpected px=${px}`);

  assert.equal(testSmallObjectCull(cam, 0, 0, -100, 1.0, proj, 12.0).culled, true);
  assert.equal(testSmallObjectCull(cam, 0, 0, -100, 1.0, proj, 8.0).culled, false);

  // Camera inside sphere -> Infinity, never culled.
  assert.equal(estimateSpherePixelDiameter(cam, 0, 0, -0.5, 1.0, proj), Infinity);
  assert.equal(testSmallObjectCull(cam, 0, 0, -0.5, 1.0, proj, 10000).culled, false);

  // Orthographic projection: diameter 2m in 20m ortho height on 1000px viewport = 100px.
  const orthoProj = { isOrtho: true, orthoHeightWorld: 20, viewportHeightPx: 1000 };
  assert.ok(Math.abs(estimateSpherePixelDiameter(cam, 0, 0, -50, 1.0, orthoProj) - 100.0) < 1e-12);
});

test('64-bit BigInt sort keys round-trip cleanly and order opaque vs transparent passes properly', () => {
  // Opaque round-trip at max bit boundaries.
  const opaqueOrig = {
    renderPass: RENDER_PASS.OPAQUE,
    blendMode: BLEND_MODE.OPAQUE,
    shaderId: 0xABCD,
    materialId: 0x1234,
    lodLevel: 7,
    depth24: 0xFEDCBA,
  };
  const opaqueKey = makeSortKey(opaqueOrig);
  assert.equal(typeof opaqueKey, 'bigint');
  const opaqueDec = decodeSortKey(opaqueKey);
  assert.deepEqual(opaqueDec, { ...opaqueOrig, transparent: false });

  // Transparent round-trip at max bit boundaries.
  const transOrig = {
    renderPass: RENDER_PASS.TRANSPARENT,
    blendMode: BLEND_MODE.ALPHA_BLEND,
    shaderId: 0xFFFF,
    materialId: 0x8001,
    lodLevel: 5,
    depth24: 0xABCDEF,
  };
  const transKey = makeSortKey(transOrig);
  const transDec = decodeSortKey(transKey);
  assert.deepEqual(transDec, { ...transOrig, transparent: true });

  // Verify sorting order:
  // - Opaque sorts by shader -> material -> lod -> F2B depth
  // - Transparent sorts strictly B2F depth BEFORE shader/material
  const batches = [
    { id: 'trans-near-s1', sortKey: makeSortKey({ renderPass: RENDER_PASS.TRANSPARENT, blendMode: BLEND_MODE.ALPHA_BLEND, shaderId: 1, materialId: 1, depth24: quantizeDepth24(10, 0, 100, true) }) },
    { id: 'opaque-s2-far', sortKey: makeSortKey({ renderPass: RENDER_PASS.OPAQUE, blendMode: BLEND_MODE.OPAQUE, shaderId: 2, materialId: 1, depth24: quantizeDepth24(80, 0, 100, false) }) },
    { id: 'opaque-s1-far', sortKey: makeSortKey({ renderPass: RENDER_PASS.OPAQUE, blendMode: BLEND_MODE.OPAQUE, shaderId: 1, materialId: 5, depth24: quantizeDepth24(90, 0, 100, false) }) },
    { id: 'opaque-s1-near', sortKey: makeSortKey({ renderPass: RENDER_PASS.OPAQUE, blendMode: BLEND_MODE.OPAQUE, shaderId: 1, materialId: 5, depth24: quantizeDepth24(10, 0, 100, false) }) },
    { id: 'trans-far-s99', sortKey: makeSortKey({ renderPass: RENDER_PASS.TRANSPARENT, blendMode: BLEND_MODE.ALPHA_BLEND, shaderId: 99, materialId: 99, depth24: quantizeDepth24(85, 0, 100, true) }) },
  ];

  sortDrawBatches(batches);
  assert.deepEqual(
    batches.map((b) => b.id),
    [
      'opaque-s1-near',
      'opaque-s1-far',
      'opaque-s2-far',
      'trans-far-s99',
      'trans-near-s1',
    ],
  );

  // BigUint64Array packing preserves full 64-bit precision (unlike float64 Number).
  const packed = packSortKeysBigUint64(batches);
  assert.ok(packed instanceof BigUint64Array);
  assert.equal(packed.length, batches.length);
  for (let i = 0; i < batches.length; i++) {
    assert.equal(packed[i], batches[i].sortKey);
  }
});

// ---------------------------------------------------------------------------
// 5. End-to-End Scene Batch Culling Pipeline
// ---------------------------------------------------------------------------

test('cullSceneBatch executes distance -> pixelSize -> frustum -> Hi-Z -> 64-bit sort cleanly', () => {
  const cam = makeCamera({
    eye: [0, 0, 0],
    target: [0, 0, -100],
    fovDeg: 60,
    aspect: 1.0,
    near: 1.0,
    far: 300.0,
  });

  // Solid wall at z=-10 across full center screen.
  const wallClip = new Float64Array(4);
  transformPoint4(wallClip, cam.viewProj, 0, 0, -10, 1);
  const wallDepth = 0.5 * (wallClip[2] / wallClip[3]) + 0.5;
  const buf = new Float32Array(64 * 64);
  buf.fill(1.0);
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) {
      buf[y * 64 + x] = wallDepth;
    }
  }
  const hiz = new HiZPyramid(64, 64, buf);

  const objects = [
    { id: 'far-away', cx: 0, cy: 0, cz: -500, radius: 2 },
    { id: 'tiny-dot', cx: 0, cy: 0, cz: -120, radius: 0.02 },
    { id: 'behind-camera', cx: 0, cy: 0, cz: 30, radius: 2 },
    { id: 'behind-wall', cx: 0, cy: 0, cz: -25, radius: 1.5, minX: -1, minY: -1, minZ: -26, maxX: 1, maxY: 1, maxZ: -24 },
    { id: 'visible-opaque-s2', cx: -1, cy: 0, cz: -6, radius: 0.8, shaderId: 2, materialId: 10 },
    { id: 'visible-opaque-s1', cx: 1, cy: 0, cz: -7, radius: 0.8, shaderId: 1, materialId: 4 },
    { id: 'visible-glass', cx: 0, cy: 0, cz: -5, radius: 0.6, renderPass: RENDER_PASS.TRANSPARENT, blendMode: BLEND_MODE.ALPHA_BLEND, shaderId: 9, materialId: 1 },
  ];

  const result = cullSceneBatch(
    objects,
    {
      pos: cam.eye,
      viewProj: cam.viewProj,
      near: cam.near,
      far: cam.far,
      projection: {
        isOrtho: false,
        fovYRadians: cam.fovYRadians,
        viewportHeightPx: 720,
      },
    },
    hiz,
    { defaultMaxDistance: 250, minPixelSize: 1.5 },
  );

  assert.deepEqual(result.culledCounts, {
    distance: 1,
    pixelSize: 1,
    frustum: 1,
    hiz: 1,
    total: 4,
  });

  assert.deepEqual(
    result.visible.map((v) => v.id),
    ['visible-opaque-s1', 'visible-opaque-s2', 'visible-glass'],
  );
  assert.equal(result.sortKeys.length, 3);
  assert.ok(result.sortKeys[0] < result.sortKeys[1] && result.sortKeys[1] < result.sortKeys[2]);
});
