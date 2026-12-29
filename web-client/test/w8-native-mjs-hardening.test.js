import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CULL_INTERSECT,
  CULL_OUTSIDE,
  HiZPyramid,
  extractFrustumPlanes,
  mat4Create,
  mat4LookAtRH,
  mat4Multiply,
  mat4OrthoGL,
  mat4PerspectiveGL,
  projectAabbToScreenRect,
  testAabbFrustum,
  testAabbHiZ,
  testDistanceCull,
  testSphereFrustum,
} from '../public/native/frustum-hiz-cull.mjs';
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
import { validatePassBindings } from '../public/native/render-graph-slots.mjs';
import {
  createFootstepResolver,
  mapEfxToWebAudio,
} from '../public/native/audio-zones.mjs';

function makeOrthoPlanes() {
  const ortho = mat4Create();
  mat4OrthoGL(ortho, -10, 10, -10, 10, 1, 21);
  return extractFrustumPlanes(ortho);
}

function makePerspViewProj() {
  const view = mat4Create();
  const proj = mat4Create();
  const vp = mat4Create();
  mat4LookAtRH(view, [0, 0, 0], [0, 0, -100], [0, 1, 0]);
  mat4PerspectiveGL(proj, Math.PI / 3, 1.0, 1.0, 100.0);
  mat4Multiply(vp, proj, view);
  return vp;
}

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

test('W8 frustum-hiz-cull: queryMaxDepth guards non-numeric UVs and non-finite levelOverride', () => {
  const buf = new Float32Array(16).fill(0.5);
  const hiz = new HiZPyramid(4, 4, buf);
  for (const bad of ['0.2', null, undefined, {}, Symbol('u')]) {
    const q = hiz.queryMaxDepth(bad, bad, bad, bad, bad);
    assert.ok(Number.isInteger(q.level) && q.level >= 0 && q.level < hiz.levelCount);
    assert.equal(q.depth, 0.5);
  }
  const infLevel = hiz.queryMaxDepth(0.1, 0.1, 0.2, 0.2, Infinity);
  assert.ok(Number.isFinite(infLevel.level) && infLevel.level >= 0 && infLevel.level < hiz.levelCount);
});

test('W8 frustum-hiz-cull: projectAabbToScreenRect rejects non-finite NDC even when w is infinite', () => {
  const vp = makePerspViewProj();
  const rect = projectAabbToScreenRect(vp, 0, 0, -Infinity, 1, 1, -20);
  assert.deepEqual(rect, { valid: false, behindNear: true, offscreen: false });

  const hiz = new HiZPyramid(16, 16, new Float32Array(256).fill(0.1));
  const res = testAabbHiZ(hiz, vp, 0, 0, -Infinity, 1, 1, -20);
  assert.equal(res.occluded, false);
  assert.equal(res.reason, 'behind-near');
});

test('W8 frustum-hiz-cull: testSphereFrustum & testAabbFrustum never return CULL_INSIDE for non-finite inputs', () => {
  const planes = makeOrthoPlanes();
  assert.equal(testSphereFrustum(planes, NaN, 0, -10, 1), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, NaN), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, -Infinity), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, 0, 0, -10, Infinity), CULL_INTERSECT);
  assert.equal(testSphereFrustum(planes, Infinity, 0, -10, 1), CULL_OUTSIDE);

  assert.equal(testAabbFrustum(planes, NaN, NaN, NaN, NaN, NaN, NaN), CULL_INTERSECT);
  assert.equal(testAabbFrustum(planes, -Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity), CULL_INTERSECT);
  assert.equal(testAabbFrustum(planes, -5, -1, -12, NaN, 1, -8), CULL_INTERSECT);
  assert.equal(testAabbFrustum(planes, 15, -1, -12, NaN, 1, -8), CULL_OUTSIDE);
});

test('W8 frustum-hiz-cull: testDistanceCull uses Math.hypot on underflow and overflow', () => {
  const sub = testDistanceCull([0, 0, 0], 1e-200, 0, 0, 0, 1);
  assert.equal(sub.distSq, 0);
  assert.equal(sub.distCenter, 1e-200);
  assert.equal(sub.culled, false);

  const huge = testDistanceCull([0, 0, 0], 1e200, 0, 0, 0, 1e199);
  assert.equal(huge.distSq, Infinity);
  assert.equal(huge.distCenter, 1e200);
  assert.equal(huge.culled, true);
});

test('W8 render-graph v3 & v4: stage_disjoint UBO entries require non-empty pass ID string arrays', () => {
  for (const [label, validate, hw, tex, ubos, passes, vram] of [
    ['v3', validateGraphV3, HARDWARE_LIMITS_V3, TEXTURE_UNITS_V3, UBO_BINDINGS_V3, RENDER_GRAPH_V3_PASSES, VRAM_BUDGETS_V3],
    ['v4', validateGraphV4, HARDWARE_LIMITS_V4, TEXTURE_UNITS_V4, UBO_BINDINGS_V4, RENDER_GRAPH_V4_PASSES, VRAM_BUDGETS_V4],
  ]) {
    for (const badPasses of [undefined, null, [], [''], [123], 'P02_CloudShadowMask']) {
      const g = {
        hardwareLimits: cloneJson(hw),
        textureUnits: cloneJson(tex),
        uboBindings: cloneJson(ubos),
        passes: cloneJson(passes),
        vramBudgets: cloneJson(vram),
      };
      const idx = g.uboBindings.findIndex((u) => u.aliasingMode === 'stage_disjoint');
      assert.ok(idx >= 0, `${label}: expected stage_disjoint entry`);
      if (badPasses === undefined) {
        delete g.uboBindings[idx].passes;
      } else {
        g.uboBindings[idx].passes = badPasses;
      }
      const res = validate(g);
      assert.equal(res.ok, false, `${label}: bad passes=${String(badPasses)} must fail`);
      assert.ok(
        res.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'),
        `${label}: expected ubo-stage-disjoint-invalid-passes for ${String(badPasses)}`,
      );
      assert.ok(
        res.errors.some((e) => e.code === 'ubo-stage-disjoint-violation'),
        `${label}: expected ubo-stage-disjoint-violation for ${String(badPasses)}`,
      );
    }
  }
});

test('W8 render-graph-slots: validatePassBindings uses ownProp and ignores inherited fields and sparse holes', () => {
  const inherited = Object.create({
    id: 'ProtoId',
    name: 'ProtoName',
    inputs: { 99: 'bad_proto' },
    textures: [{ unit: 99 }],
    samplers: [{ unit: 99 }],
    ubos: [99],
  });
  const res = validatePassBindings(inherited);
  assert.equal(res.ok, true);
  assert.equal(res.passId, null);
  assert.deepEqual(res.errors, []);

  // Inherited fields on binding entries are also ignored.
  const inheritedTexEntry = Object.create({ unit: 10, samplerType: 'sampler2D', resource: 'env_cube' });
  const entryRes = validatePassBindings({ id: 'OwnEntry', textures: [inheritedTexEntry] });
  assert.equal(entryRes.ok, false);
  assert.equal(entryRes.errors[0].code, 'texture-unit-out-of-range');
  assert.equal(entryRes.errors[0].unit, undefined);
});

test('W8 audio-zones: rawTotalWet stays finite and prefix_lookup requires an own surface class', () => {
  const huge = mapEfxToWebAudio({ reflectionsGain: 1e308, lateReverbGain: 1e308 }, 1.0, 1.0);
  assert.equal(Number.isFinite(huge.rawTotalWet), true);
  assert.equal(huge.rawTotalWet, Number.MAX_VALUE);
  assert.equal(huge.earlyGain, 1.0);
  assert.equal(huge.wetGain, 1.0);
  assert.equal(huge.dryGain, 0.65);

  const hugeNeg = mapEfxToWebAudio({ reflectionsGain: -1e308, lateReverbGain: -1e308 }, 1.0, 1.0);
  assert.equal(Number.isFinite(hugeNeg.rawTotalWet), true);
  assert.equal(hugeNeg.rawTotalWet, -Number.MAX_VALUE);
  assert.equal(hugeNeg.earlyGain, 0.0);
  assert.equal(hugeNeg.wetGain, 0.0);
  assert.equal(hugeNeg.dryGain, 1.0);

  const resolver = createFootstepResolver({
    fallback_surface: 'stone',
    prefix_lookup: { ghost_: 'missing_class', rock_: 'stone' },
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        exclude_substrings: ['ui_'],
        acoustic_material: { impact_gain: 0.9 },
      },
    },
  });
  assert.deepEqual(resolver.resolveTexture('ghost_floor.dds'), { surface: 'stone', matchedBy: 'fallback' });
  assert.deepEqual(resolver.resolveTexture('rock_floor.dds'), { surface: 'stone', matchedBy: 'prefix-fallback:rock_' });
  assert.deepEqual(resolver.resolveTexture('rock_ui_icon.dds'), { surface: 'stone', matchedBy: 'fallback' });
});
