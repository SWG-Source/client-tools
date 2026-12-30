import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mat4Create,
  mat4PerspectiveGL,
  mat4LookAtRH,
  mat4Multiply,
  mat4Invert,
  HiZPyramid,
  projectAabbToScreenRect,
  testAabbHiZ,
  estimateSpherePixelDiameter,
  quantizeDepth24,
  cullSceneBatch,
  RENDER_PASS,
  BLEND_MODE,
} from '../public/native/frustum-hiz-cull.mjs';

import {
  createFootstepResolver,
  mapEfxToWebAudio,
  FOOTSTEP_BUS_HEADROOM,
} from '../public/native/audio-zones.mjs';


import {
  RENDER_GRAPH_V4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function withPollutedPrototype(proto, entries, fn) {
  const keys = Object.keys(entries);
  const previous = new Map();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(proto, key));
    Object.defineProperty(proto, key, {
      value: entries[key],
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
  try {
    return fn();
  } finally {
    for (const key of keys) {
      const desc = previous.get(key);
      if (desc === undefined) delete proto[key];
      else Object.defineProperty(proto, key, desc);
    }
  }
}

function makeCamera() {
  const proj = mat4Create();
  mat4PerspectiveGL(proj, Math.PI / 3, 16 / 9, 0.5, 1000);
  const view = mat4Create();
  mat4LookAtRH(view, [0, 0, 10], [0, 0, 0], [0, 1, 0]);
  const viewProj = mat4Create();
  mat4Multiply(viewProj, proj, view);
  return { pos: [0, 0, 10], viewProj, near: 0.5, far: 1000 };
}

test('frustum-hiz-cull: mat4LookAtRH stays orthonormal and invertible for colinear/zero/non-finite up', () => {
  const cases = [
    [[0, 5, 0], [0, 0, 0], [0, 1, 0]],
    [[0, -5, 0], [0, 0, 0], [0, 1, 0]],
    [[0, 0, 5], [0, 0, 0], [0, 0, 1]],
    [[0, 0, 5], [0, 0, 0], [0, 0, 0]],
    [[0, 0, 5], [0, 0, 0], [NaN, Infinity, -Infinity]],
    [[0, 0, 0], [0, 0, 0], [0, 0, 1]],
  ];

  for (const [eye, target, up] of cases) {
    const view = mat4Create();
    mat4LookAtRH(view, eye, target, up);
    assert.ok([...view].every(Number.isFinite), `non-finite view matrix for up=${String(up)}`);

    const inv = mat4Create();
    const res = mat4Invert(inv, view);
    assert.ok(res !== null, `view matrix must remain invertible for up=${String(up)}`);

    const prod = mat4Create();
    mat4Multiply(prod, view, inv);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const expected = r === c ? 1 : 0;
        assert.ok(Math.abs(prod[c * 4 + r] - expected) < 1e-12);
      }
    }
  }
});

test('frustum-hiz-cull: mat4Invert returns null without mutating out on cofactor overflow', () => {
  const sentinel = new Float64Array(16).fill(42);
  const bad = new Float64Array([
    1e250, 0, 0, 0,
    0, 1e-250, 0, 0,
    0, 0, 1e-10, 0,
    0, 0, 0, 1e-10,
  ]);
  const res = mat4Invert(sentinel, bad);
  assert.equal(res, null);
  assert.ok([...sentinel].every((v) => v === 42), 'out must not be partially mutated on overflow');
});

test('frustum-hiz-cull: HiZPyramid dimension overflow, NaN mip-0 queries, non-finite NDC, and negative depthBias', () => {
  assert.throws(() => new HiZPyramid(1e9, 1e9), /Invalid Hi-Z dimensions/);

  const allNan = new Float32Array(16).fill(NaN);
  const hizStd = new HiZPyramid(4, 4, allNan, { reversedZ: false });
  assert.equal(hizStd.queryMaxDepth(0, 0, 1, 1, 0).depth, 1.0);
  assert.equal(hizStd.queryMaxDepth(0, 0, 1, 1, 1).depth, 1.0);

  const hizRev = new HiZPyramid(4, 4, allNan, { reversedZ: true });
  assert.equal(hizRev.queryMaxDepth(0, 0, 1, 1, 0).depth, 0.0);
  assert.equal(hizRev.queryMaxDepth(0, 0, 1, 1, 1).depth, 0.0);

  const mixed = new Float32Array(16).fill(NaN);
  mixed[0] = 0.25;
  mixed[5] = 0.75;
  const hizMixed = new HiZPyramid(4, 4, mixed, { reversedZ: false });
  assert.equal(hizMixed.queryMaxDepth(0, 0, 1, 1, 0).depth, 0.75);

  const cam = makeCamera();
  // Matrix yielding finite w > nearWEps but NaN z component.
  const nanZMat = new Float64Array(cam.viewProj);
  nanZMat[14] = NaN;
  const rect = projectAabbToScreenRect(nanZMat, -1, -1, -1, 1, 1, 1);
  assert.equal(rect.valid, false);
  assert.equal(rect.behindNear, true);
  assert.equal(rect.offscreen, false);

  // Tiny w with ultra-small nearWEps causing invW overflow must return behindNear conservatively.
  const tinyWMat = new Float64Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1e-320,
  ]);
  const tinyRect = projectAabbToScreenRect(tinyWMat, 0, 0, 0, 1, 1, 1, { nearWEps: 0 });
  assert.equal(tinyRect.valid, false);
  assert.equal(tinyRect.behindNear, true);

  // Negative or -Infinity depthBias must never falsely occlude visible geometry.
  const emptyHiz = new HiZPyramid(4, 4);
  const resNegBias = testAabbHiZ(emptyHiz, cam.viewProj, -1, -1, -1, 1, 1, 1, { depthBias: -Infinity });
  assert.equal(resNegBias.occluded, false);
  const resNegSmall = testAabbHiZ(emptyHiz, cam.viewProj, -1, -1, -1, 1, 1, 1, { depthBias: -0.5 });
  assert.equal(resNegSmall.occluded, false);
});

test('frustum-hiz-cull: estimateSpherePixelDiameter underflow/margin/ortho and quantizeDepth24 huge spans', () => {
  const persp = { fovYRadians: Math.PI / 3, viewportHeightPx: 1080 };

  // Tiny non-zero coordinates that underflow distSq/rSq must still compute exact apparent size.
  const dTiny = estimateSpherePixelDiameter([0, 0, 0], 1e-200, 0, 0, 1e-201, persp);
  const focalPx = 540 / Math.tan(Math.PI / 6);
  const expectedTiny = 2 * focalPx * (0.1 / Math.sqrt(0.99));
  assert.ok(Number.isFinite(dTiny));
  assert.ok(Math.abs(dTiny - expectedTiny) < 1e-6);

  // offAxisMargin <= 0, < 1, or NaN must clamp to >= 1.0 (never shrink/falsely cull).
  const dBase = estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, 1, persp);
  for (const badMargin of [0, -2, 0.25, NaN, Infinity, -Infinity]) {
    const dBad = estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, 1, { ...persp, offAxisMargin: badMargin });
    assert.equal(dBad, dBase, `offAxisMargin=${String(badMargin)}`);
  }

  // Ortho Infinity/Infinity must return Infinity, never NaN.
  assert.equal(
    estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, Infinity, { isOrtho: true, orthoHeightWorld: Infinity, viewportHeightPx: 1080 }),
    Infinity,
  );
  assert.equal(
    estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, 1, { isOrtho: true, orthoHeightWorld: Infinity, viewportHeightPx: 1080 }),
    Infinity,
  );

  // quantizeDepth24 across huge spans spanning [-1e308, +1e308] must not collapse to 0.
  const mid = quantizeDepth24(0, -1e308, 1e308);
  assert.ok(Math.abs(mid - 0x800000) <= 1, `expected midpoint near 0x800000, got ${mid}`);
  assert.equal(quantizeDepth24(1e308, -1e308, 1e308), 0xFFFFFF);
  assert.equal(quantizeDepth24(-1e308, -1e308, 1e308), 0);
  assert.equal(quantizeDepth24(5, NaN, 10), 0);
  assert.equal(quantizeDepth24(5, NaN, 10, true), 0xFFFFFF);
});

test('frustum-hiz-cull: cullSceneBatch resists Object.prototype pollution and null AABB bounds', () => {
  const cam = makeCamera();
  withPollutedPrototype(
    Object.prototype,
    {
      maxDistance: 0.01,
      minX: 1000,
      maxX: 1001,
      minY: 1000,
      maxY: 1001,
      minZ: 1000,
      maxZ: 1001,
      renderPass: RENDER_PASS.OVERLAY,
      blendMode: BLEND_MODE.ADDITIVE,
      shaderId: 999,
      materialId: 888,
      lodLevel: 7,
    },
    () => {
      const objects = [
        { id: 'plain', cx: 0, cy: 0, cz: 0, radius: 1 },
        { id: 'null-aabb', cx: 0, cy: 0, cz: 0, radius: 1, minX: null, maxX: null, minY: null, maxY: null, minZ: null, maxZ: null },
      ];
      const res = cullSceneBatch(objects, cam);
      assert.equal(res.visible.length, 2);
      assert.equal(res.culledCounts.total, 0);
      assert.equal(res.sortKeys.length, 2);
    },
  );
});

test('audio-zones: non-string prefix_lookup, empty exclude_substrings, and extreme pitch/lowpass guards', () => {
  const resolver = createFootstepResolver({
    fallback_surface: 'stone',
    match_priority: ['metal', 'stone'],
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'rock',
        steam_audio_material: 'stone',
        swg_sample_wav_count: 3,
        texture_prefixes: ['st_'],
        exclude_substrings: ['', 'ui_'],
        acoustic_material: { pitch_jitter: 2.5, impact_gain: 1.0, lowpass_hz: -500 },
      },
      metal: {
        acoustic_class: 'metal',
        swg_sample_token: 'metal',
        steam_audio_material: 'metal',
        swg_sample_wav_count: 2,
        texture_prefixes: ['mt_'],
        acoustic_material: { pitch_jitter: 1e308, impact_gain: 1e308, lowpass_hz: 0 },
      },
    },
    prefix_lookup: {
      bad_num_: 123,
      bad_sym_: Symbol('bad'),
      bad_empty_: '',
      ok_: 'stone',
    },
  });

  // Empty exclude_substrings entry must not disable matching.
  assert.equal(resolver.resolveTexture('st_floor.dds').surface, 'stone');
  assert.equal(resolver.resolveTexture('ui_st_floor.dds').matchedBy, 'fallback');

  // Non-string/empty prefix_lookup values must fall through to fallback.
  assert.equal(resolver.resolveTexture('bad_num_tile.dds').surface, 'stone');
  assert.equal(resolver.resolveTexture('bad_num_tile.dds').matchedBy, 'fallback');
  assert.equal(resolver.resolveTexture('bad_sym_tile.dds').matchedBy, 'fallback');
  assert.equal(resolver.resolveTexture('bad_empty_tile.dds').matchedBy, 'fallback');
  assert.equal(resolver.resolveTexture('ok_tile.dds').matchedBy, 'prefix-fallback:ok_');

  // Extreme pitch jitter and invalid lowpass_hz stay positive and finite.
  const sStone = resolver.sampleFootstep('stone', () => 0);
  assert.ok(Number.isFinite(sStone.pitch) && sStone.pitch >= 0.01);
  assert.equal(sStone.lowpassHz, 20000.0);

  const sMetalLow = resolver.sampleFootstep('metal', () => 0);
  assert.ok(Number.isFinite(sMetalLow.pitch) && sMetalLow.pitch >= 0.01);
  assert.equal(sMetalLow.lowpassHz, 20000.0);
  assert.equal(sMetalLow.volume, 1.0);

  const sMetalHigh = resolver.sampleFootstep('metal', () => 1);
  assert.ok(Number.isFinite(sMetalHigh.pitch) && sMetalHigh.pitch > 0);
  assert.equal(sMetalHigh.lowpassHz, 20000.0);

  // Stress sweep of mapEfxToWebAudio with deterministic PRNG.
  const rng = makeRng(0xf5656a01);
  for (let i = 0; i < 500; i++) {
    const mapped = mapEfxToWebAudio(
      {
        reflectionsGain: (rng() - 0.5) * 20,
        lateReverbGain: (rng() - 0.5) * 20,
        gainHF: rng() * 2 - 0.5,
        decayTime: rng() * 40 - 10,
      },
      rng() * 2 - 0.5,
      rng() * 2 - 0.5,
    );
    assert.ok(Number.isFinite(mapped.wetGain) && mapped.wetGain >= 0);
    assert.ok(Number.isFinite(mapped.dryGain) && mapped.dryGain >= 0.35 && mapped.dryGain <= 1.0);
    assert.ok(Number.isFinite(mapped.lowpassHz) && mapped.lowpassHz >= 800 && mapped.lowpassHz <= 20000);
  }
  assert.equal(FOOTSTEP_BUS_HEADROOM, 0.8);
});

test('render-graph-v4: sparse arrays, Array.prototype/Object.prototype pollution, and large DAG stress', () => {
  // Sparse samplerTypes must fail validation instead of skipping holes.
  const texUnits = RENDER_GRAPH_V4.textureUnits.map((u) => ({ ...u }));
  const holeySamplers = new Array(2);
  holeySamplers[1] = 'sampler2D';
  texUnits[0] = { ...texUnits[0], samplerTypes: holeySamplers };
  const sparseRes = validateGraphV4({ ...RENDER_GRAPH_V4, textureUnits: texUnits });
  assert.equal(sparseRes.ok, false);
  assert.ok(sparseRes.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));

  // Polluted Array.prototype must not inject dependencies, UBO block names, or VRAM targets.
  const holeyDeps = new Array(1);
  const holeyUboBlocks = new Array(1);
  const holeyTargets = new Array(1);
  const pollutedCheck = withPollutedPrototype(
    Array.prototype,
    {
      0: 'P02_CloudShadowMask',
    },
    () =>
      validateGraphV4(
        [
          { id: 'P01', order: 1, dependsOn: holeyDeps, ubos: [0], uboBlocks: holeyUboBlocks, inputs: {}, outputs: [] },
        ],
        { validateVram: false },
      ),
  );
  assert.equal(pollutedCheck.ok, false);
  assert.ok(pollutedCheck.errors.some((e) => e.code === 'missing-dependency'));

  const pollutedTargets = withPollutedPrototype(
    Array.prototype,
    { 0: { name: 'evil', tier: 'core', bytes: 100 } },
    () =>
      validateGraphV4({
        ...RENDER_GRAPH_V4,
        vramBudgets: {
          tiny: {
            width: 16,
            height: 16,
            coreHdrBytes: 100,
            optionalV2NextgenBytes: 0,
            optionalV3RtBytes: 0,
            optionalV3AssetBytes: 0,
            totalV3RtBytes: 100,
            totalFullV3Bytes: 100,
            optionalV4IblBytes: 0,
            totalFullV4Bytes: 100,
            targets: holeyTargets,
          },
        },
      }),
  );
  assert.equal(pollutedTargets.ok, false);
  assert.ok(pollutedTargets.errors.some((e) => e.code === 'invalid-vram-target'));

  // Polluted Object.prototype.order must not affect tie-breaking of unordered passes.
  const unorderedRes = withPollutedPrototype(Object.prototype, { order: 999 }, () =>
    validateGraphV4(
      [
        { id: 'B', dependsOn: [], inputs: {}, outputs: [], ubos: [] },
        { id: 'A', dependsOn: [], inputs: {}, outputs: [], ubos: [] },
      ],
      { validateVram: false },
    ),
  );
  assert.equal(unorderedRes.ok, true);
  assert.deepEqual(unorderedRes.topologicalOrder, ['A', 'B']);

  // Stress: 2,000-pass DAG chain validates cleanly and quickly with exact order.
  const count = 2000;
  const bigPasses = Array.from({ length: count }, (_, i) => ({
    id: `P${String(i).padStart(4, '0')}`,
    order: i,
    dependsOn: i > 0 ? [`P${String(i - 1).padStart(4, '0')}`] : [],
    inputs: {},
    outputs: [],
    ubos: [],
  }));
  const bigRes = validateGraphV4(bigPasses, { validateVram: false });
  assert.equal(bigRes.ok, true);
  assert.equal(bigRes.topologicalOrder.length, count);
  assert.equal(bigRes.topologicalOrder[0], 'P0000');
  assert.equal(bigRes.topologicalOrder[count - 1], `P${String(count - 1).padStart(4, '0')}`);
});
