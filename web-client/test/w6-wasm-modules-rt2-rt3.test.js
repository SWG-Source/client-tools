import test from 'node:test';
import assert from 'node:assert/strict';

import { createFootstepResolver } from '../public/native/audio-zones.mjs';
import {
  BLEND_MODE,
  HiZPyramid,
  RENDER_PASS,
  cullSceneBatch,
  decodeSortKey,
  makeSortKey,
  mat4Create,
  projectAabbToScreenRect,
  quantizeDepth24,
  testAabbHiZ,
} from '../public/native/frustum-hiz-cull.mjs';
import {
  VRAM_BUDGETS_V3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  VRAM_BUDGETS_V4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

function makeD3dOrtho(left, right, bottom, top, near, far) {
  const m = mat4Create();
  m.fill(0);
  m[0] = 2 / (right - left);
  m[5] = 2 / (top - bottom);
  m[10] = -1 / (far - near);
  m[12] = -(right + left) / (right - left);
  m[13] = -(top + bottom) / (top - bottom);
  m[14] = -near / (far - near);
  m[15] = 1;
  return m;
}

// ---------------------------------------------------------------------------
// 1. audio-zones.mjs (WASM-RT3 #10-11)
// ---------------------------------------------------------------------------

test('audio-zones lowercases exclude_substrings, prefix_lookup targets, interior aliases, and fallback_surface', () => {
  const resolver = createFootstepResolver({
    match_priority: ['Metal', 'Stone'],
    fallback_surface: 'STONE',
    interior_iff_surface_aliases: {
      ROCK_FLOOR: 'STONE',
      DECK_PLATE: 'METAL',
    },
    prefix_lookup: {
      ALLOY_: 'METAL',
      FLAGSTONE_: 'STONE',
    },
    surface_classes: {
      Metal: {
        acoustic_class: 'metal',
        swg_sample_token: 'metal',
        swg_sample_wav_count: 2,
        texture_prefixes: ['METAL_'],
        token_patterns: ['METAL'],
        exclude_substrings: ['ARMOR_', 'ICON_'],
        acoustic_material: { impact_gain: 0.9, pitch_jitter: 0.0, lowpass_hz: 12000 },
      },
      Stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'rock',
        swg_sample_wav_count: 1,
        texture_prefixes: ['STONE_'],
        token_patterns: [],
        exclude_substrings: ['UI_'],
        acoustic_material: { impact_gain: 0.7, pitch_jitter: 0.0, lowpass_hz: 10000 },
      },
    },
  });

  // fallback_surface preserves verbatim casing on resolver/resolveTexture (per locked native-remaining-modules-fuzz contract),
  // while sampleFootstep lowercases when matching classes map.
  assert.equal(resolver.fallback, 'STONE');
  assert.deepEqual(resolver.resolveTexture(''), { surface: 'STONE', matchedBy: 'empty-fallback' });
  assert.deepEqual(resolver.resolveTexture('texture/unmatched.dds'), { surface: 'STONE', matchedBy: 'fallback' });

  // Uppercase exclude_substrings block matches against lowercased basenames.
  assert.deepEqual(resolver.resolveTexture('texture/metal_armor_01.dds'), {
    surface: 'STONE',
    matchedBy: 'fallback',
  });
  assert.deepEqual(resolver.resolveTexture('texture/ICON_metal_plate.dds'), {
    surface: 'STONE',
    matchedBy: 'fallback',
  });

  // prefix_lookup fallback returns lowercased class key.
  assert.deepEqual(resolver.resolveTexture('texture/alloy_hull_02.dds'), {
    surface: 'metal',
    matchedBy: 'prefix-fallback:alloy_',
  });
  assert.deepEqual(resolver.resolveTexture('texture/flagstone_path.dds'), {
    surface: 'stone',
    matchedBy: 'prefix-fallback:flagstone_',
  });

  // resolveInteriorAlias returns lowercased alias target and verbatim fallback.
  assert.deepEqual(resolver.resolveInteriorAlias('rock_floor'), {
    surface: 'stone',
    matchedBy: 'alias:rock_floor',
  });
  assert.deepEqual(resolver.resolveInteriorAlias('DECK_PLATE'), {
    surface: 'metal',
    matchedBy: 'alias:deck_plate',
  });
  assert.deepEqual(resolver.resolveInteriorAlias('nonexistent'), {
    surface: 'STONE',
    matchedBy: 'alias-fallback',
  });

  // sampleFootstep resolves lowercased fallback_surface in classes map.
  const sampled = resolver.sampleFootstep('missing_surface', () => 0.5, 1.0, 0.8);
  assert.equal(sampled.surface, 'stone');
});

// ---------------------------------------------------------------------------
// 2. pbr-profile.mjs (WASM-RT2 #5)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 3. frustum-hiz-cull.mjs (WASM-RT2 #2, #6)
// ---------------------------------------------------------------------------

test('frustum-hiz-cull masks renderPass/blendMode before isTransparentKey and supports d3d ndcDepthMode', () => {
  // Unmasked renderPass=13 (13 & 7 = 5 = TRANSPARENT) and blendMode=6 (6 & 3 = 2 = ALPHA_BLEND)
  // must quantize depth back-to-front to match decoded sort key transparency.
  const vp = makeD3dOrtho(-10, 10, -10, 10, 1, 101);
  const cam = { pos: [0, 0, 0], viewProj: vp, near: 1, far: 101 };
  const objects = [
    {
      id: 'masked-trans-near',
      cx: 0,
      cy: 0,
      cz: -11,
      radius: 0.5,
      renderPass: 13,
      blendMode: 6,
      shaderId: 1,
      materialId: 1,
    },
    {
      id: 'masked-trans-far',
      cx: 0,
      cy: 0,
      cz: -91,
      radius: 0.5,
      renderPass: 13,
      blendMode: 6,
      shaderId: 99,
      materialId: 99,
    },
  ];
  const res = cullSceneBatch(objects, cam, null, { ndcDepthMode: 'd3d' });
  assert.deepEqual(res.visible.map((v) => v.id), ['masked-trans-far', 'masked-trans-near']);
  const decFar = decodeSortKey(res.visible[0].sortKey);
  const decNear = decodeSortKey(res.visible[1].sortKey);
  assert.equal(decFar.renderPass, RENDER_PASS.TRANSPARENT);
  assert.equal(decFar.blendMode, BLEND_MODE.ALPHA_BLEND);
  assert.equal(decFar.transparent, true);
  assert.equal(decFar.depth24, quantizeDepth24(91, 1, 101, true));
  assert.equal(decNear.depth24, quantizeDepth24(11, 1, 101, true));

  // Verify exact equivalence with explicit makeSortKey call using masked fields.
  assert.equal(
    res.visible[0].sortKey,
    makeSortKey({
      renderPass: RENDER_PASS.TRANSPARENT,
      blendMode: BLEND_MODE.ALPHA_BLEND,
      shaderId: 99,
      materialId: 99,
      depth24: quantizeDepth24(91, 1, 101, true),
    }),
  );

  // projectAabbToScreenRect D3D NDC depth [0, 1] mode
  const rectMid = projectAabbToScreenRect(vp, -1, -1, -51, 1, 1, -51, { ndcDepthMode: 'd3d' });
  assert.equal(rectMid.valid, true);
  assert.ok(Math.abs(rectMid.nearestDepth - 0.5) < 1e-12);
  assert.ok(Math.abs(rectMid.farthestDepth - 0.5) < 1e-12);

  // Near-plane rejection in D3D mode rejects ndcZ < 0 (z = -0.5 with near=1).
  const rectBeforeNear = projectAabbToScreenRect(vp, -1, -1, -0.5, 1, 1, -0.5, { ndcDepthMode: 'd3d' });
  assert.equal(rectBeforeNear.valid, false);
  assert.equal(rectBeforeNear.behindNear, true);

  // Invalid ndcDepthMode throws RangeError.
  assert.throws(() => projectAabbToScreenRect(vp, -1, -1, -10, 1, 1, -5, { ndcDepthMode: 'vulkan' }), RangeError);

  // testAabbHiZ forwards ndcDepthMode: 'd3d'.
  const hiz = new HiZPyramid(8, 8, new Float32Array(64).fill(0.4));
  assert.equal(testAabbHiZ(hiz, vp, -1, -1, -51, 1, 1, -51, { ndcDepthMode: 'd3d' }).occluded, true);
  assert.equal(testAabbHiZ(hiz, vp, -1, -1, -21, 1, 1, -21, { ndcDepthMode: 'd3d' }).occluded, false);
});

// ---------------------------------------------------------------------------
// 4. render-graph-v3.mjs / render-graph-v4.mjs validator gaps
// ---------------------------------------------------------------------------

test('render-graph v3/v4 check bare stage-disjoint UBOs and warn on unknown VRAM tier', () => {
  // Bare integer stage-disjoint UBO slot (20) on an unassigned pass fails.
  for (const validate of [validateGraphV3, validateGraphV4]) {
    const bareDisjoint = validate([{ id: 'UnassignedPass', order: 1, dependsOn: [], inputs: {}, ubos: [20] }], { validateVram: false });
    assert.equal(bareDisjoint.ok, false);
    assert.ok(bareDisjoint.errors.some((e) => e.code === 'ubo-stage-disjoint-violation' && e.binding === 20));
  }

  // Unknown VRAM target tier emits unknown-vram-tier warning while keeping ok=true (locked B8 contract).
  const vram3 = structuredClone(VRAM_BUDGETS_V3);
  vram3['1080p'].targets.push({ name: 'rogue3', tier: 'bogus_tier', bytes: 123 });
  const r3 = validateGraphV3({ vramBudgets: vram3 });
  assert.equal(r3.ok, true);
  assert.ok(r3.warnings.some((w) => w.code === 'unknown-vram-tier' && w.tier === 'bogus_tier'));

  const vram4 = structuredClone(VRAM_BUDGETS_V4);
  vram4['1080p'].targets.push({ name: 'rogue4', tier: 'bogus_tier', bytes: 456 });
  const r4 = validateGraphV4({ vramBudgets: vram4 });
  assert.equal(r4.ok, true);
  assert.ok(r4.warnings.some((w) => w.code === 'unknown-vram-tier' && w.tier === 'bogus_tier'));
});
