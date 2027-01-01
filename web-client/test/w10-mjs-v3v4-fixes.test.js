import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RENDER_GRAPH_V3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  RENDER_GRAPH_V4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';
import {
  CULL_OUTSIDE,
  CULL_INSIDE,
  mat4Create,
  mat4Multiply,
  mat4PerspectiveGL,
  mat4LookAtRH,
  extractFrustumPlanes,
  testSphereFrustum,
  testAabbFrustum,
  testPointFrustum,
  HiZPyramid,
  projectAabbToScreenRect,
  testAabbHiZ,
  makeSortKey,
  decodeSortKey,
  packSortKeysBigUint64,
  cullSceneBatch,
} from '../public/native/frustum-hiz-cull.mjs';

function makeHostileToStringTag() {
  const obj = {
    toString() {
      throw new Error('toString boom');
    },
    valueOf() {
      throw new Error('valueOf boom');
    },
  };
  Object.defineProperty(obj, Symbol.toStringTag, {
    get() {
      throw new Error('toStringTag boom');
    },
  });
  return obj;
}

function makeRevokedProxy() {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function cloneGraph(graph) {
  return {
    hardwareLimits: { ...graph.hardwareLimits },
    textureUnits: graph.textureUnits.map((t) => ({ ...t, samplerTypes: [...t.samplerTypes] })),
    uboBindings: graph.uboBindings.map((u) => ({
      ...u,
      passes: Array.isArray(u.passes) ? [...u.passes] : u.passes,
    })),
    passes: graph.passes.map((p) => ({
      ...p,
      dependsOn: Array.isArray(p.dependsOn) ? [...p.dependsOn] : p.dependsOn,
      inputs: p.inputs ? { ...p.inputs } : undefined,
      textures: Array.isArray(p.textures) ? p.textures.map((t) => (t && typeof t === 'object' ? { ...t } : t)) : p.textures,
      samplers: Array.isArray(p.samplers) ? p.samplers.map((s) => (s && typeof s === 'object' ? { ...s } : s)) : p.samplers,
      ubos: Array.isArray(p.ubos) ? [...p.ubos] : p.ubos,
      uboBlocks: Array.isArray(p.uboBlocks) ? [...p.uboBlocks] : p.uboBlocks,
    })),
    vramBudgets: Object.fromEntries(
      Object.entries(graph.vramBudgets).map(([k, v]) => [
        k,
        { ...v, targets: v.targets.map((t) => ({ ...t })) },
      ]),
    ),
  };
}

function makeCamera() {
  const proj = mat4Create();
  const view = mat4Create();
  const viewProj = mat4Create();
  mat4PerspectiveGL(proj, Math.PI / 3, 16 / 9, 0.5, 500);
  mat4LookAtRH(view, [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  mat4Multiply(viewProj, proj, view);
  return {
    pos: [0, 0, 0],
    near: 0.5,
    far: 500,
    viewProj,
    projection: { viewportHeightPx: 1080, fovYRadians: Math.PI / 3 },
  };
}

// ---------------------------------------------------------------------------
// render-graph-v3 & render-graph-v4
// ---------------------------------------------------------------------------

for (const [label, builtin, validate] of [
  ['v3', RENDER_GRAPH_V3, validateGraphV3],
  ['v4', RENDER_GRAPH_V4, validateGraphV4],
]) {
  test(`render-graph-${label}: locked default validation invariants`, () => {
    const res = validate();
    assert.equal(res.ok, true);
    assert.equal(res.errors.length, 0);
    if (label === 'v3') {
      assert.equal(res.warnings.length, 1);
      assert.equal(res.warnings[0].passId, 'P06_Clouds_NightSky');
    } else {
      assert.equal(res.warnings.length, 0);
    }
  });

  test(`render-graph-${label}: safeStr handles hostile Symbol.toStringTag and revoked Proxy`, () => {
    for (const hostile of [makeHostileToStringTag(), makeRevokedProxy()]) {
      const g = cloneGraph(builtin);
      g.hardwareLimits.maxTextureImageUnitsGuaranteed = hostile;
      g.uboBindings[0].layout = hostile;
      g.passes[0].order = hostile;
      g.passes[0].dependsOn = [hostile];
      const res = validate(g);
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.message.includes('[unprintable]')));
    }
  });

  test(`render-graph-${label}: huge sparse arrays (1e7 / 2**32-1) fail fast without OOM/hang`, () => {
    for (const bigLen of [1e7, 0xffffffff]) {
      const huge = new Array(bigLen);
      const t0 = performance.now();
      const rBare = validate(huge);
      assert.equal(rBare.ok, false);
      assert.ok(rBare.errors.some((e) => e.code === 'list-length-exceeded' && e.field === 'passes'));
      assert.ok(performance.now() - t0 < 200);

      const gTex = cloneGraph(builtin);
      gTex.textureUnits = huge;
      assert.ok(validate(gTex).errors.some((e) => e.code === 'list-length-exceeded' && e.field === 'textureUnits'));

      const gUbo = cloneGraph(builtin);
      gUbo.uboBindings = huge;
      assert.ok(validate(gUbo).errors.some((e) => e.code === 'list-length-exceeded' && e.field === 'uboBindings'));

      const gPass = cloneGraph(builtin);
      gPass.passes = huge;
      assert.ok(validate(gPass).errors.some((e) => e.code === 'list-length-exceeded' && e.field === 'passes'));

      const gNested = cloneGraph(builtin);
      gNested.passes[0].dependsOn = huge;
      gNested.passes[0].textures = huge;
      gNested.passes[0].samplers = huge;
      gNested.passes[0].ubos = huge;
      gNested.textureUnits[0].samplerTypes = huge;
      gNested.vramBudgets['1080p'].targets = huge;
      const sdIdx = gNested.uboBindings.findIndex((u) => u.aliasingMode === 'stage_disjoint');
      assert.ok(sdIdx >= 0);
      gNested.uboBindings[sdIdx].passes = huge;

      const t1 = performance.now();
      const rNested = validate(gNested);
      assert.equal(rNested.ok, false);
      assert.ok(performance.now() - t1 < 200);
      for (const field of ['dependsOn', 'textures', 'samplers', 'ubos', 'targets']) {
        assert.ok(
          rNested.errors.some((e) => e.code === 'list-length-exceeded' && e.field === field),
          `${label} missing list-length-exceeded for ${field} (len=${bigLen})`,
        );
      }
      assert.ok(rNested.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));
      assert.ok(rNested.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'));
    }

    // Small sparse arrays still report errors per hole.
    const gSmall = cloneGraph(builtin);
    gSmall.passes[0].dependsOn = new Array(2);
    gSmall.vramBudgets['1080p'].targets = new Array(2);
    const rSmall = validate(gSmall);
    assert.equal(rSmall.errors.filter((e) => e.code === 'missing-dependency').length, 2);
    assert.equal(rSmall.errors.filter((e) => e.code === 'invalid-vram-target').length, 2);
  });

  test(`render-graph-${label}: pickField and options read each own getter exactly once`, () => {
    const counts = { canonical: 0, checkOrder: 0, strictReserved: 0, validateVram: 0 };
    const g = cloneGraph(builtin);
    Object.defineProperty(g.textureUnits[0], 'canonicalResource', {
      enumerable: true,
      get() {
        counts.canonical += 1;
        return builtin.textureUnits[0].canonicalResource;
      },
    });
    const opts = {};
    Object.defineProperty(opts, 'checkOrder', {
      enumerable: true,
      get() {
        counts.checkOrder += 1;
        return true;
      },
    });
    Object.defineProperty(opts, 'strictReservedUbos', {
      enumerable: true,
      get() {
        counts.strictReserved += 1;
        return false;
      },
    });
    Object.defineProperty(opts, 'validateVram', {
      enumerable: true,
      get() {
        counts.validateVram += 1;
        return true;
      },
    });

    const res = validate(g, opts);
    assert.equal(res.ok, true);
    assert.deepEqual(counts, { canonical: 1, checkOrder: 1, strictReserved: 1, validateVram: 1 });
  });

  test(`render-graph-${label}: -0 normalized to +0 and huge input key does not become Infinity`, () => {
    const g = cloneGraph(builtin);
    g.textureUnits[0].unit = -0;
    g.textureUnits[0].canonicalResource = '';
    g.uboBindings[0].binding = -0;
    g.uboBindings[0].layout = 'std430';
    g.passes[0].order = -0;
    g.passes[1].order = -0;
    g.passes[1].dependsOn = [g.passes[0].id];
    const hugeKey = '9'.repeat(400);
    g.passes[0].inputs = { [hugeKey]: 'res_huge' };
    g.passes[0].textures = [{ unit: -0, resource: 'res_0', samplerType: 'samplerBad' }];
    g.passes[0].ubos = [{ binding: -0, blockName: 'WrongBlock' }];

    const res = validate(g);
    assert.equal(res.ok, false);

    const texErr = res.errors.find((e) => e.code === 'texture-unit-invalid-resource');
    assert.ok(texErr && Object.is(texErr.unit, 0));

    const uboErr = res.errors.find((e) => e.code === 'ubo-invalid-layout');
    assert.ok(uboErr && Object.is(uboErr.binding, 0));

    const ordErr = res.errors.find((e) => e.code === 'dependency-order-violation');
    assert.ok(ordErr && Object.is(ordErr.order, 0) && Object.is(ordErr.dependencyOrder, 0));

    const hugeErr = res.errors.find((e) => e.code === 'texture-unit-out-of-range' && e.source === 'inputs');
    assert.ok(hugeErr);
    assert.equal(hugeErr.unit, hugeKey);
    assert.notEqual(hugeErr.unit, Infinity);

    const sampErr = res.errors.find((e) => e.code === 'sampler-type-conflict');
    assert.ok(sampErr && Object.is(sampErr.unit, 0));

    const blockErr = res.errors.find((e) => e.code === 'ubo-block-mismatch');
    assert.ok(blockErr && Object.is(blockErr.binding, 0));
  });

  test(`render-graph-${label}: unknown VRAM target name getter read once and revoked Proxy never throws`, () => {
    const g = cloneGraph(builtin);
    let nameReads = 0;
    const t0 = { bytes: 0, tier: 'mystery_tier' };
    Object.defineProperty(t0, 'name', {
      enumerable: true,
      get() {
        nameReads += 1;
        return 'custom_rt';
      },
    });
    g.vramBudgets['1080p'].targets.push(t0);
    const res = validate(g);
    assert.equal(nameReads, 1);
    const warn = res.warnings.find((w) => w.code === 'unknown-vram-tier' && w.target === 'custom_rt');
    assert.ok(warn);

    const revoked = makeRevokedProxy();
    assert.doesNotThrow(() => validate(revoked));
    assert.equal(validate(revoked).ok, false);
    assert.doesNotThrow(() => validate(cloneGraph(builtin), revoked));
    const throwingProto = new Proxy({}, {
      getPrototypeOf() {
        throw new Error('proto boom');
      },
    });
    assert.doesNotThrow(() => validate(throwingProto));
    assert.equal(validate(throwingProto).ok, false);
  });
}

// ---------------------------------------------------------------------------
// pbr-profile
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// frustum-hiz-cull
// ---------------------------------------------------------------------------

test('frustum-hiz-cull: ownProp ignores Object.prototype pollution across options/params', () => {
  const cam = makeCamera();
  const hiz = new HiZPyramid(4, 4);
  const protoKeys = {
    ndcDepthMode: 'invalid-proto-mode',
    reversedZ: true,
    maxLevels: 2,
    depthBias: 999,
    renderPass: 7,
    blendMode: 3,
    defaultMaxDistance: 0.001,
  };
  for (const [k, v] of Object.entries(protoKeys)) {
    Object.prototype[k] = v;
  }
  try {
    assert.doesNotThrow(() => extractFrustumPlanes(cam.viewProj, {}));
    const h2 = new HiZPyramid(4, 4, null, {});
    assert.equal(h2.reversedZ, false);
    assert.equal(h2.levelCount, 3);
    assert.doesNotThrow(() => projectAabbToScreenRect(cam.viewProj, -1, -1, -10, 1, 1, -8, {}));
    const hizRes = testAabbHiZ(hiz, cam.viewProj, -1, -1, -10, 1, 1, -8, {});
    assert.equal(hizRes.occluded, false);
    const decoded = decodeSortKey(makeSortKey({}));
    assert.equal(decoded.renderPass, 2);
    assert.equal(decoded.blendMode, 0);
    const batch = cullSceneBatch([{ id: 'box', cx: 0, cy: 0, cz: -10, radius: 1 }], cam, null, {});
    assert.equal(batch.visible.length, 1);
  } finally {
    for (const k of Object.keys(protoKeys)) {
      delete Object.prototype[k];
    }
  }
});

test('frustum-hiz-cull: error interpolation safely throws RangeError on Symbol and revoked Proxy', () => {
  const cam = makeCamera();
  const hostile = [Symbol('bad'), makeRevokedProxy()];
  for (const bad of hostile) {
    assert.throws(() => extractFrustumPlanes(cam.viewProj, { ndcDepthMode: bad }), RangeError);
    assert.throws(() => projectAabbToScreenRect(cam.viewProj, -1, -1, -10, 1, 1, -8, { ndcDepthMode: bad }), RangeError);
    assert.throws(() => new HiZPyramid(bad, 4), RangeError);
    assert.throws(() => new HiZPyramid(4, bad), RangeError);
    assert.throws(() => new HiZPyramid(2, 2, { length: bad }), RangeError);
  }
});

test('frustum-hiz-cull: HiZPyramid enforces max dimension and pixel caps', () => {
  assert.throws(() => new HiZPyramid(1e7, 1e7), RangeError);
  assert.throws(() => new HiZPyramid(16385, 1), RangeError);
  assert.throws(() => new HiZPyramid(1, 16385), RangeError);
  assert.throws(() => new HiZPyramid(16384, 16384), RangeError);
});

test('frustum-hiz-cull: packSortKeysBigUint64 & cullSceneBatch guard sparse holes and huge lengths', () => {
  const cam = makeCamera();
  const sentinel = { id: 'polluted', cx: 0, cy: 0, cz: -10, radius: 1, sortKey: 42n };
  Object.prototype[0] = sentinel;
  try {
    const sparseBatches = new Array(1);
    assert.throws(() => packSortKeysBigUint64(sparseBatches), TypeError);

    const sparseObjects = new Array(1);
    const res = cullSceneBatch(sparseObjects, cam);
    assert.equal(res.visible.length, 0);
  } finally {
    delete Object.prototype[0];
  }

  assert.throws(() => packSortKeysBigUint64(new Array(1e7)), RangeError);
  assert.throws(() => cullSceneBatch(new Array(1e7), cam), RangeError);
});

test('frustum-hiz-cull: NaN and negative epsilon handled conservatively', () => {
  const cam = makeCamera();
  const planes = extractFrustumPlanes(cam.viewProj);

  // Outside object with NaN epsilon must NOT return CULL_INSIDE / true.
  assert.equal(testSphereFrustum(planes, 1000, 0, -10, 1, NaN), CULL_OUTSIDE);
  assert.equal(testAabbFrustum(planes, 999, -1, -11, 1001, 1, -9, NaN), CULL_OUTSIDE);
  assert.equal(testPointFrustum(planes, 1000, 0, -10, NaN), false);

  // Inside object with negative epsilon must NOT be falsely culled.
  assert.equal(testSphereFrustum(planes, 0, 0, -10, 1, -100), CULL_INSIDE);
  assert.equal(testAabbFrustum(planes, -1, -1, -11, 1, 1, -9, -100), CULL_INSIDE);
  assert.equal(testPointFrustum(planes, 0, 0, -10, -100), true);
});
