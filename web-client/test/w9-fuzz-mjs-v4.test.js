import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CULL_INSIDE,
  CULL_INTERSECT,
  CULL_OUTSIDE,
  HiZPyramid,
  RENDER_PASS,
  BLEND_MODE,
  cullSceneBatch,
  decodeSortKey,
  estimateSpherePixelDiameter,
  extractFrustumCorners,
  extractFrustumPlanes,
  makeSortKey,
  mat4Create,
  mat4Invert,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoGL,
  mat4PerspectiveGL,
  projectAabbToScreenRect,
  quantizeDepth24,
  testAabbFrustum,
  testAabbHiZ,
  testDistanceCull,
  testPointFrustum,
  testSphereFrustum,
} from '../public/native/frustum-hiz-cull.mjs';
import {
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';
import {
  HARDWARE_LIMITS_V3,
  RENDER_GRAPH_V3_PASSES,
  TEXTURE_UNITS_V3,
  UBO_BINDINGS_V3,
  VRAM_BUDGETS_V3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  HARDWARE_LIMITS_V4,
  RENDER_GRAPH_V4_PASSES,
  TEXTURE_UNITS_V4,
  UBO_BINDINGS_V4,
  VRAM_BUDGETS_V4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';
import {
  createFootstepResolver,
  mapEfxToWebAudio,
} from '../public/native/audio-zones.mjs';

// Deterministic Mulberry32 PRNG.
function makeRng(seed = 0x5739f00d) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng, min, max) {
  return min + rng() * (max - min);
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

function formatVal(v) {
  if (typeof v === 'symbol') return v.toString();
  if (Array.isArray(v)) return `[${v.map(formatVal).join(', ')}]`;
  try {
    return String(v);
  } catch {
    return '[unstringifiable]';
  }
}

function makePerspViewProj(eye = [0, 0, 0], target = [0, 0, -100], fov = Math.PI / 3, aspect = 1.6, near = 1.0, far = 200.0) {
  const view = mat4Create();
  const proj = mat4Create();
  const vp = mat4Create();
  mat4LookAtRH(view, eye, target, [0, 1, 0]);
  mat4PerspectiveGL(proj, fov, aspect, near, far);
  mat4Multiply(vp, proj, view);
  return vp;
}

function allPlanesFinite(planes) {
  for (let i = 0; i < planes.length; i++) {
    if (!Number.isFinite(planes[i])) return false;
  }
  return true;
}

// ===========================================================================
// 1. frustum-hiz-cull.mjs
// ===========================================================================

test('W9 fuzz frustum-hiz-cull: NaN, +/-Inf, and subnormal projection matrices remain finite', () => {
  const rng = makeRng(0x1001a11);
  const pathologicalValues = [
    NaN,
    Infinity,
    -Infinity,
    0,
    -0,
    5e-324,
    -5e-324,
    1e-308,
    -1e-308,
    1e-200,
    1e200,
    1e308,
    -1e308,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    1,
    -1,
  ];

  for (let trial = 0; trial < 80; trial++) {
    const m = new Float64Array(16);
    for (let i = 0; i < 16; i++) {
      m[i] = pick(rng, pathologicalValues);
    }

    for (const mode of ['gl', 'd3d']) {
      const planes = extractFrustumPlanes(m, { ndcDepthMode: mode });
      assert.equal(planes.length, 24);
      assert.equal(allPlanesFinite(planes), true, `non-finite plane on trial ${trial} (${mode})`);

      const sRes = testSphereFrustum(planes, 0, 0, -5, 1);
      assert.ok([CULL_OUTSIDE, CULL_INTERSECT, CULL_INSIDE].includes(sRes));

      const aRes = testAabbFrustum(planes, -1, -1, -6, 1, 1, -4);
      assert.ok([CULL_OUTSIDE, CULL_INTERSECT, CULL_INSIDE].includes(aRes));
    }

    const inv = mat4Invert(mat4Create(), m);
    if (inv !== null) {
      for (let i = 0; i < 16; i++) {
        assert.equal(Number.isFinite(inv[i]), true, `mat4Invert returned non-finite element at ${i}`);
      }
    }

    const corners = extractFrustumCorners(m);
    assert.equal(corners.length, 8);
    for (const [cx, cy, cz] of corners) {
      assert.ok(Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz));
    }
  }
});

test('W9 fuzz frustum-hiz-cull: projectAabbToScreenRect rejects w=Infinity with non-finite NDC', () => {
  const vp = makePerspViewProj();
  const cases = [
    [0, 0, -Infinity, 1, 1, -20],
    [0, 0, Infinity, 1, 1, -20],
    [Infinity, 0, -20, 1, 1, -10],
    [0, -Infinity, -20, 1, 1, -10],
    [NaN, 0, -20, 1, 1, -10],
  ];
  const hiz = new HiZPyramid(16, 16, new Float32Array(256).fill(0.05));
  for (const box of cases) {
    const rect = projectAabbToScreenRect(vp, ...box);
    assert.equal(rect.valid, false);
    assert.equal(rect.behindNear, true);
    const hizRes = testAabbHiZ(hiz, vp, ...box);
    assert.equal(hizRes.occluded, false);
    assert.equal(hizRes.reason, 'behind-near');
  }
  // Finite huge box stays finite without throwing.
  const hugeRect = projectAabbToScreenRect(vp, -1e308, -1e308, -1e308, 1e308, 1e308, -10);
  if (hugeRect.valid) {
    assert.ok(Number.isFinite(hugeRect.minU) && Number.isFinite(hugeRect.maxU));
    assert.ok(Number.isFinite(hugeRect.nearestDepth) && Number.isFinite(hugeRect.farthestDepth));
  }
});

test('W9 BUG repro frustum-hiz-cull: projectAabbToScreenRect accepts w=Infinity when clip xyz are finite', () => {
  // Row 3 yields w = Infinity while rows 0..2 stay finite, so invW = 1/Infinity = 0
  // and ndcX = ndcY = ndcZ = 0 (all finite), causing false Hi-Z occlusion.
  const matInfW = new Float64Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -10, Infinity,
  ]);
  const rect = projectAabbToScreenRect(matInfW, 0, 0, 0, 1, 1, 1);
  assert.deepEqual(rect, { valid: false, behindNear: true, offscreen: false });

  const hiz = new HiZPyramid(4, 4, new Float32Array(16).fill(0.1));
  const res = testAabbHiZ(hiz, matInfW, 0, 0, 0, 1, 1, 1);
  assert.equal(res.occluded, false);
  assert.equal(res.reason, 'behind-near');
});

test('W9 fuzz frustum-hiz-cull: queryMaxDepth guards non-numeric UVs and adversarial levelOverride on odd NPOT pyramids', () => {
  const rng = makeRng(0x2002b22);
  const badValues = [
    '0.2', '', 'abc', 'Infinity', null, undefined, {}, [], Symbol('uv'),
    true, false, NaN, Infinity, -Infinity, -0, 1e308, -1e308, Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER, 5e-324, 999, -999, 1.5, -0.5,
  ];

  for (const [w, h, rev] of [[7, 5, false], [13, 9, true], [1, 1, false], [15, 11, true]]) {
    const data = new Float32Array(w * h);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 17 === 0 ? NaN : (i % 19 === 0 ? Infinity : rng());
    }
    const hiz = new HiZPyramid(w, h, data, { reversedZ: rev });

    for (let i = 0; i < 120; i++) {
      const minU = pick(rng, badValues);
      const minV = pick(rng, badValues);
      const maxU = pick(rng, badValues);
      const maxV = pick(rng, badValues);
      const lvl = pick(rng, badValues);
      const q = hiz.queryMaxDepth(minU, minV, maxU, maxV, lvl);
      assert.equal(Number.isInteger(q.level), true);
      assert.ok(q.level >= 0 && q.level < hiz.levelCount);
      assert.equal(Number.isFinite(q.depth), true);
      assert.ok(q.depth >= 0.0 && q.depth <= 1.0);
      assert.ok(q.samples >= 1);
      assert.ok(q.x0 >= 0 && q.x0 <= q.x1 && q.x1 < hiz.mips[q.level].width);
      assert.ok(q.y0 >= 0 && q.y0 <= q.y1 && q.y1 < hiz.mips[q.level].height);
    }
  }
});

test('W9 fuzz frustum-hiz-cull: testDistanceCull handles subnormal underflow and huge overflow', () => {
  const rng = makeRng(0x3003c33);
  const sub = testDistanceCull([0, 0, 0], 5e-324, 0, 0, 0, 1);
  assert.equal(sub.distSq, 0);
  assert.equal(sub.distCenter, 5e-324);
  assert.equal(sub.culled, false);

  const sub3 = testDistanceCull([0, 0, 0], 1e-200, 1e-200, 1e-200, 0, 1e-201);
  assert.equal(sub3.distSq, 0);
  assert.ok(sub3.distCenter > 1e-200 && Number.isFinite(sub3.distCenter));
  assert.equal(sub3.culled, true);

  const huge = testDistanceCull([0, 0, 0], 1e200, 1e200, 1e200, 1e199, 1e200);
  assert.equal(huge.distSq, Infinity);
  assert.ok(Number.isFinite(huge.distCenter));
  assert.equal(huge.culled, true);

  const hugeSub = testDistanceCull([0, 0, 0], 1e308, 1e308, 1e308, 1e307, 1e308);
  assert.equal(hugeSub.distSq, Infinity);
  assert.ok(Number.isFinite(hugeSub.distCenter) && hugeSub.distCenter > 1e308);
  assert.equal(hugeSub.culled, true);

  // Randomized extreme scales
  const scales = [0, 5e-324, 1e-220, 1e-160, 1, 1e4, 1e160, 1e220, 1e307];
  for (let i = 0; i < 100; i++) {
    const s = pick(rng, scales);
    const dx = randRange(rng, -s, s);
    const dy = randRange(rng, -s, s);
    const dz = randRange(rng, -s, s);
    const r = randRange(rng, 0, s);
    const maxD = randRange(rng, 0, s * 2);
    const res = testDistanceCull([0, 0, 0], dx, dy, dz, r, maxD);
    assert.ok(Number.isFinite(res.distCenter) || res.distCenter === Infinity);
    assert.ok(res.nearestDist >= 0);
    if (res.culled) {
      assert.ok(res.nearestDist > maxD);
    }
    const px = estimateSpherePixelDiameter([0, 0, 0], dx, dy, dz, r, {
      viewportHeightPx: 1080,
      fovYRadians: Math.PI / 3,
    });
    assert.ok(px >= 0 || px === Infinity);
    assert.equal(Number.isNaN(px), false);
  }
});

test('W9 fuzz frustum-hiz-cull: 200 randomized AABBs and spheres respect conservative invariants', () => {
  const rng = makeRng(0x4004d44);
  const vp = makePerspViewProj([12, 8, 24], [-40, 2, -120], Math.PI / 3, 16 / 9, 1.0, 400.0);
  const planes = extractFrustumPlanes(vp, { ndcDepthMode: 'gl' });
  const hizData = new Float32Array(17 * 13);
  for (let i = 0; i < hizData.length; i++) hizData[i] = randRange(rng, 0.2, 0.99);
  const hiz = new HiZPyramid(17, 13, hizData);

  const batch = [];
  for (let i = 0; i < 200; i++) {
    const cx = randRange(rng, -250, 250);
    const cy = randRange(rng, -80, 120);
    const cz = randRange(rng, -450, 80);
    const hx = randRange(rng, 0.1, 25);
    const hy = randRange(rng, 0.1, 25);
    const hz = randRange(rng, 0.1, 25);
    const minX = cx - hx;
    const maxX = cx + hx;
    const minY = cy - hy;
    const maxY = cy + hy;
    const minZ = cz - hz;
    const maxZ = cz + hz;
    const radius = Math.hypot(hx, hy, hz);

    const sRes = testSphereFrustum(planes, cx, cy, cz, radius);
    const aRes = testAabbFrustum(planes, minX, minY, minZ, maxX, maxY, maxZ);
    assert.ok([CULL_OUTSIDE, CULL_INTERSECT, CULL_INSIDE].includes(sRes));
    assert.ok([CULL_OUTSIDE, CULL_INTERSECT, CULL_INSIDE].includes(aRes));

    // Zero false negatives: if any AABB corner is strictly inside, AABB must not be CULL_OUTSIDE.
    let anyCornerInside = false;
    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) {
          if (testPointFrustum(planes, x, y, z, 0)) {
            anyCornerInside = true;
          }
        }
      }
    }
    if (anyCornerInside) {
      assert.notEqual(aRes, CULL_OUTSIDE, `false negative AABB cull on object ${i}`);
      assert.notEqual(sRes, CULL_OUTSIDE, `false negative sphere cull on object ${i}`);
    }

    // If AABB is CULL_INSIDE, all 8 corners must be inside.
    if (aRes === CULL_INSIDE) {
      for (const x of [minX, maxX]) {
        for (const y of [minY, maxY]) {
          for (const z of [minZ, maxZ]) {
            assert.equal(testPointFrustum(planes, x, y, z, 1e-4), true, `corner outside CULL_INSIDE AABB ${i}`);
          }
        }
      }
    }

    // Hi-Z test must never report occluded on behindNear or offscreen boxes.
    const hizRes = testAabbHiZ(hiz, vp, minX, minY, minZ, maxX, maxY, maxZ);
    assert.equal(typeof hizRes.occluded, 'boolean');
    if (hizRes.reason === 'behind-near' || hizRes.reason === 'offscreen') {
      assert.equal(hizRes.occluded, false);
    }

    // Sort key round-trip check.
    const renderPass = randInt(rng, 0, 7);
    const blendMode = randInt(rng, 0, 3);
    const shaderId = randInt(rng, 0, 0xffff);
    const materialId = randInt(rng, 0, 0xffff);
    const lodLevel = randInt(rng, 0, 7);
    const depth24 = quantizeDepth24(randRange(rng, -50, 500), 1.0, 400.0);
    const key = makeSortKey({ renderPass, blendMode, shaderId, materialId, lodLevel, depth24 });
    const dec = decodeSortKey(key);
    assert.equal(dec.renderPass, renderPass);
    assert.equal(dec.blendMode, blendMode);
    assert.equal(dec.shaderId, shaderId);
    assert.equal(dec.materialId, materialId);
    assert.equal(dec.lodLevel, lodLevel);
    assert.equal(dec.depth24, depth24);

    batch.push({
      id: `obj_${i}`,
      cx, cy, cz, radius,
      minX, minY, minZ, maxX, maxY, maxZ,
      renderPass: i % 5 === 0 ? RENDER_PASS.TRANSPARENT : RENDER_PASS.OPAQUE,
      blendMode: i % 5 === 0 ? BLEND_MODE.ALPHA_BLEND : BLEND_MODE.OPAQUE,
      shaderId, materialId, lodLevel,
    });
  }

  const out = cullSceneBatch(batch, {
    pos: [12, 8, 24],
    viewProj: vp,
    near: 1.0,
    far: 400.0,
    projection: { viewportHeightPx: 1080, fovYRadians: Math.PI / 3 },
  }, hiz, { defaultMaxDistance: 380, minPixelSize: 1.0 });
  assert.equal(out.visible.length + out.culledCounts.total, 200);
  assert.equal(out.sortKeys.length, out.visible.length);
  for (let i = 1; i < out.sortKeys.length; i++) {
    assert.ok(out.sortKeys[i - 1] <= out.sortKeys[i], 'sortKeys must be non-decreasing');
  }
});

// ===========================================================================
// 2. pbr-profile.mjs
// ===========================================================================

// ===========================================================================
// 3. render-graph-slots.mjs, render-graph-v3.mjs, render-graph-v4.mjs
// ===========================================================================

const GRAPH_TARGETS = [
  ['v3', validateGraphV3, HARDWARE_LIMITS_V3, TEXTURE_UNITS_V3, UBO_BINDINGS_V3, RENDER_GRAPH_V3_PASSES, VRAM_BUDGETS_V3],
  ['v4', validateGraphV4, HARDWARE_LIMITS_V4, TEXTURE_UNITS_V4, UBO_BINDINGS_V4, RENDER_GRAPH_V4_PASSES, VRAM_BUDGETS_V4],
];

test('W9 fuzz render-graph v3 & v4: stage_disjoint rejects missing, null, empty, and non-string passes', () => {
  const rng = makeRng(0x6006f66);
  const badPassesList = [
    undefined,
    null,
    [],
    [''],
    ['', 'P02_CloudShadowMask'],
    [123],
    [null],
    [undefined],
    [{}],
    [Symbol('p')],
    ['P02_CloudShadowMask', 42],
    'P02_CloudShadowMask',
    123,
    {},
    true,
    false,
  ];

  for (const [label, validate, hw, tex, ubos, passes, vram] of GRAPH_TARGETS) {
    for (const badPasses of badPassesList) {
      const g = {
        hardwareLimits: cloneJson(hw),
        textureUnits: cloneJson(tex),
        uboBindings: cloneJson(ubos),
        passes: cloneJson(passes),
        vramBudgets: cloneJson(vram),
      };
      const disjointIndices = g.uboBindings
        .map((u, i) => (u.aliasingMode === 'stage_disjoint' ? i : -1))
        .filter((i) => i >= 0);
      const idx = pick(rng, disjointIndices);
      if (badPasses === undefined) {
        delete g.uboBindings[idx].passes;
      } else {
        g.uboBindings[idx].passes = badPasses;
      }
      const res = validate(g);
      assert.equal(res.ok, false, `${label}: expected failure for ${formatVal(badPasses)}`);
      assert.ok(
        res.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'),
        `${label}: missing ubo-stage-disjoint-invalid-passes for ${formatVal(badPasses)}`,
      );
    }
  }
});

test('W9 BUG repro render-graph v3 & v4: sparse holes in stage_disjoint passes bypass Array.prototype.every()', () => {
  for (const [label, validate, hw, tex, ubos, passes, vram] of GRAPH_TARGETS) {
    const gPartial = {
      hardwareLimits: cloneJson(hw),
      textureUnits: cloneJson(tex),
      uboBindings: cloneJson(ubos),
      passes: cloneJson(passes),
      vramBudgets: cloneJson(vram),
    };
    const idx = gPartial.uboBindings.findIndex((u) => u.aliasingMode === 'stage_disjoint');
    const sparseWithHole = new Array(2);
    sparseWithHole[1] = gPartial.uboBindings[idx].passes[0];
    gPartial.uboBindings[idx].passes = sparseWithHole;
    const rPartial = validate(gPartial);
    assert.equal(rPartial.ok, false, `${label}: sparse [,<pass>] must fail validation`);
    assert.ok(
      rPartial.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'),
      `${label}: sparse [,<pass>] must emit ubo-stage-disjoint-invalid-passes`,
    );

    const gAllHoles = {
      hardwareLimits: cloneJson(hw),
      textureUnits: cloneJson(tex),
      uboBindings: cloneJson(ubos),
      passes: cloneJson(passes),
      vramBudgets: cloneJson(vram),
    };
    gAllHoles.uboBindings[idx].passes = new Array(3);
    const rAllHoles = validate(gAllHoles);
    assert.equal(rAllHoles.ok, false, `${label}: new Array(3) must fail validation`);
    assert.ok(
      rAllHoles.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'),
      `${label}: new Array(3) must emit ubo-stage-disjoint-invalid-passes`,
    );
  }
});

test('W9 fuzz render-graph-slots: validatePassBindings ignores inherited prototype fields and rejects sparse holes', () => {
  const rng = makeRng(0x7007077);

  // 1. Inherited passDef fields and options must be completely ignored.
  const protoPass = {
    id: 'InheritedPass',
    name: 'InheritedName',
    inputs: { 0: 'bad_proto', 99: 'oob_proto' },
    textures: [{ unit: 99, samplerType: 'sampler2D' }],
    samplers: [{ composite_unit: 99, glsl_type: 'samplerCube' }],
    ubos: [99, { binding: 0, blockName: 'WrongBlock' }],
  };
  const childPass = Object.create(protoPass);
  const protoOpts = { strictReservedUbos: true };
  const childOpts = Object.create(protoOpts);
  const rInherited = validatePassBindings(childPass, childOpts);
  assert.equal(rInherited.ok, true);
  assert.equal(rInherited.passId, null);
  assert.deepEqual(rInherited.errors, []);

  // Inherited strictReservedUbos=true must NOT turn free UBO binding 20 into an error.
  const rOpt = validatePassBindings({ id: 'FreeUbo', ubos: [20] }, Object.create({ strictReservedUbos: true }));
  assert.equal(rOpt.ok, true);
  assert.ok(rOpt.warnings.some((w) => w.code === 'ubo-binding-unregistered'));

  // 2. Inherited fields on binding entries inside own arrays must be ignored.
  const texEntry = Object.create({ unit: 0, samplerType: 'sampler2D', resource: 'mat_slot_0', name: 'proto_tex' });
  const sampEntry = Object.create({ composite_unit: 1, glsl_type: 'sampler2D', shared_resource: 'mat_slot_1' });
  const uboEntry = Object.create({ binding: 0, blockName: 'CsmParams', block_name: 'CsmParams' });
  const rEntries = validatePassBindings({
    id: 'InheritedEntries',
    textures: [texEntry],
    samplers: [sampEntry],
    ubos: [uboEntry],
  });
  assert.equal(rEntries.ok, false);
  assert.equal(rEntries.errors.length, 3);
  assert.equal(rEntries.errors[0].code, 'texture-unit-out-of-range');
  assert.equal(rEntries.errors[1].code, 'texture-unit-out-of-range');
  assert.equal(rEntries.errors[2].code, 'ubo-binding-out-of-range');

  // 3. Sparse holes in textures, samplers, and ubos arrays must fail explicitly.
  const sparseTex = new Array(3);
  sparseTex[1] = { unit: 0, samplerType: 'sampler2D', resource: 'mat_slot_0' };
  const sparseSamp = new Array(2);
  const sparseUbo = new Array(2);
  sparseUbo[1] = 0;
  const rSparse = validatePassBindings({
    id: 'SparseArrays',
    textures: sparseTex,
    samplers: sparseSamp,
    ubos: sparseUbo,
  });
  assert.equal(rSparse.ok, false);
  assert.equal(rSparse.errors.length, 5);
  assert.ok(rSparse.errors.some((e) => e.source === 'textures[0]' && e.code === 'texture-unit-out-of-range'));
  assert.ok(rSparse.errors.some((e) => e.source === 'textures[2]' && e.code === 'texture-unit-out-of-range'));
  assert.ok(rSparse.errors.some((e) => e.source === 'samplers[0]' && e.code === 'texture-unit-out-of-range'));
  assert.ok(rSparse.errors.some((e) => e.source === 'samplers[1]' && e.code === 'texture-unit-out-of-range'));
  assert.ok(rSparse.errors.some((e) => e.source === 'ubos[0]' && e.code === 'ubo-binding-out-of-range'));

  // 4. Randomized validatePassBindings fuzz (never throws, respects hardware bounds).
  const keyPool = ['0', '00', '10', '15', '16', '-1', 'toString', '__proto__', 'constructor', '1e2'];
  const unitPool = [-1, 0, -0, 10, 15, 16, 1.5, NaN, Infinity, '0', null, undefined, Symbol('u')];
  const samplerPool = ['sampler2D', 'samplerCube', 'sampler2D|sampler2DShadow', '', '|', null, undefined, 42, Symbol('s')];
  for (let i = 0; i < 80; i++) {
    const inputs = Object.create(null);
    const nIn = randInt(rng, 0, 4);
    for (let j = 0; j < nIn; j++) {
      inputs[pick(rng, keyPool)] = rng() < 0.5
        ? pick(rng, ['mat_slot_0', null, 123])
        : { resource: 'mat_slot_0', samplerType: pick(rng, samplerPool) };
    }
    const textures = Array.from({ length: randInt(rng, 0, 4) }, () => ({
      unit: pick(rng, unitPool),
      samplerType: pick(rng, samplerPool),
    }));
    if (textures.length > 0 && rng() < 0.5) delete textures[randInt(rng, 0, textures.length - 1)];
    const ubos = Array.from({ length: randInt(rng, 0, 4) }, () => (
      rng() < 0.5
        ? pick(rng, [-1, 0, 18, 19, 23, 24, NaN, null, '0'])
        : { binding: pick(rng, [-1, 0, 19, 24, null]), blockName: pick(rng, ['CsmParams', 'Wrong', null, 42]) }
    ));
    if (ubos.length > 0 && rng() < 0.5) delete ubos[randInt(rng, 0, ubos.length - 1)];

    const r = validatePassBindings({ id: `Fuzz_${i}`, inputs, textures, ubos });
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(r.ok, r.errors.length === 0);
    for (const e of r.errors) {
      if (e.code === 'texture-unit-out-of-range' && typeof e.unit === 'number') {
        assert.ok(!Number.isInteger(e.unit) || e.unit < 0 || e.unit >= MAX_TEXTURE_UNITS);
      }
      if (e.code === 'ubo-binding-out-of-range' && typeof e.binding === 'number') {
        assert.ok(!Number.isInteger(e.binding) || e.binding < 0 || e.binding >= MAX_UBO_BINDINGS);
      }
    }
  }
});

// ===========================================================================
// 4. audio-zones.mjs
// ===========================================================================

test('W9 fuzz audio-zones: mapEfxToWebAudio keeps rawTotalWet and all derived gains strictly finite', () => {
  const rng = makeRng(0x8008188);
  const gainPool = [
    0, -0, 1e-308, 5e-324, 0.32, 1.0, 10.0, 1e100, 1e307, 1e308, Number.MAX_VALUE,
    -1e100, -1e307, -1e308, -Number.MAX_VALUE, NaN, Infinity, -Infinity, '10', null,
  ];
  const capPool = [0, 0.5, 1.0, 10.0, 1e308, Number.MAX_VALUE, -1, NaN, Infinity, -Infinity];
  const presetPool = [0, 0.32, 0.5, 1.0, 2.0, -5.0, 1e-300, NaN, Infinity, -Infinity];

  // Explicit overflow checks
  const posInf = mapEfxToWebAudio({ reflectionsGain: 1e308, lateReverbGain: 1e308 }, 1.0, 1.0);
  assert.equal(Number.isFinite(posInf.rawTotalWet), true);
  assert.equal(posInf.rawTotalWet, Number.MAX_VALUE);
  assert.equal(posInf.earlyGain, 1.0);
  assert.equal(posInf.wetGain, 1.0);

  const negInf = mapEfxToWebAudio({ reflectionsGain: -1e308, lateReverbGain: -1e308 }, 1.0, 1.0);
  assert.equal(Number.isFinite(negInf.rawTotalWet), true);
  assert.equal(negInf.rawTotalWet, -Number.MAX_VALUE);
  assert.equal(negInf.earlyGain, 0.0);
  assert.equal(negInf.wetGain, 0.0);

  const cancel = mapEfxToWebAudio({ reflectionsGain: 1e308, lateReverbGain: -1e308 }, 1.0, 1.0);
  assert.equal(Number.isFinite(cancel.rawTotalWet), true);
  assert.equal(cancel.rawTotalWet, 0.0);

  for (let i = 0; i < 150; i++) {
    const efx = {
      reflectionsGain: pick(rng, gainPool),
      lateReverbGain: pick(rng, gainPool),
      gainHF: pick(rng, gainPool),
      decayTime: pick(rng, gainPool),
      density: pick(rng, gainPool),
      diffusion: pick(rng, gainPool),
      airAbsorptionGainHF: pick(rng, gainPool),
      roomRolloffFactor: pick(rng, gainPool),
    };
    const res = mapEfxToWebAudio(efx, pick(rng, presetPool), pick(rng, capPool));
    for (const [k, v] of Object.entries(res)) {
      if (typeof v === 'number') {
        assert.equal(Number.isFinite(v), true, `non-finite ${k}=${v} on trial ${i}`);
      }
    }
    assert.ok(res.dryGain >= 0.35 && res.dryGain <= 1.0);
    assert.ok(res.lowpassHz >= 800 && res.lowpassHz <= 20000);
    assert.ok(res.decayTime >= 0.1 && res.decayTime <= 20.0);
  }
});

test('W9 fuzz audio-zones: prefix_lookup rejects unknown and inherited Object.prototype class keys', () => {
  const rng = makeRng(0x9009299);
  const inheritedPrefixes = Object.create({ proto_pfx_: 'stone' });
  const inheritedClasses = Object.create({
    proto_class: {
      acoustic_class: 'proto_class',
      texture_prefixes: ['pcls_'],
      acoustic_material: { impact_gain: 0.9 },
    },
  });
  inheritedClasses.stone = {
    acoustic_class: 'stone',
    exclude_substrings: ['ui_'],
    texture_prefixes: ['st_'],
    acoustic_material: { impact_gain: 0.85, pitch_jitter: 0.05, lowpass_hz: 16000 },
  };
  inheritedClasses.sand = {
    acoustic_class: 'sand',
    texture_prefixes: ['sd_'],
    acoustic_material: { impact_gain: 0.65, pitch_jitter: 0.08, lowpass_hz: 6000 },
  };

  const prefixLookup = Object.create(inheritedPrefixes);
  prefixLookup.ghost_ = 'nonexistent_class';
  prefixLookup.tostr_ = 'toString';
  prefixLookup.ctor_ = 'constructor';
  prefixLookup.proto_ = '__proto__';
  prefixLookup.val_ = 'valueOf';
  prefixLookup.hasown_ = 'hasOwnProperty';
  prefixLookup.pcls_ = 'proto_class';
  prefixLookup.badnum_ = 123;
  prefixLookup.badnull_ = null;
  prefixLookup.dirt_sand_ = 'sand';
  prefixLookup.stone_ = 'stone';

  const sparsePriority = new Array(4);
  sparsePriority[1] = 'proto_class';
  sparsePriority[2] = 'toString';
  sparsePriority[3] = 'stone';

  const resolver = createFootstepResolver({
    fallback_surface: 'stone',
    match_priority: sparsePriority,
    surface_classes: inheritedClasses,
    prefix_lookup: prefixLookup,
  });

  const rejectedTextures = [
    'ghost_floor.dds',
    'tostr_floor.dds',
    'ctor_floor.dds',
    'proto_floor.dds',
    'val_floor.dds',
    'hasown_floor.dds',
    'pcls_floor.dds',
    'proto_pfx_floor.dds',
    'badnum_floor.dds',
    'badnull_floor.dds',
    'stone_ui_button.dds',
  ];
  for (const tex of rejectedTextures) {
    assert.deepEqual(
      resolver.resolveTexture(tex),
      { surface: 'stone', matchedBy: 'fallback' },
      `expected fallback for ${tex}`,
    );
  }
  assert.deepEqual(resolver.resolveTexture('dirt_sand_cracked.dds'), {
    surface: 'sand',
    matchedBy: 'prefix-fallback:dirt_sand_',
  });
  assert.deepEqual(resolver.resolveTexture('stone_slab.dds'), {
    surface: 'stone',
    matchedBy: 'prefix-fallback:stone_',
  });

  // sampleFootstep with deterministic Mulberry32 PRNG and unknown/inherited surface names.
  for (const name of ['toString', 'constructor', '__proto__', 'valueOf', 'proto_class', 'missing', 'sand', 'stone']) {
    const sample = resolver.sampleFootstep(name, rng, randRange(rng, 0, 1.5), 0.8);
    assert.ok(sample.surface === 'stone' || sample.surface === 'sand');
    assert.equal(Number.isFinite(sample.volume), true);
    assert.ok(sample.volume >= 0.0 && sample.volume <= 1.0);
    assert.equal(Number.isFinite(sample.pitch), true);
    assert.ok(sample.pitch >= 0.01);
  }
});
