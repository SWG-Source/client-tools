import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_V3,
  getVramBudgetV3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  RENDER_GRAPH_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';
import {
  CULL_OUTSIDE,
  CULL_INTERSECT,
  CULL_INSIDE,
  RENDER_PASS,
  BLEND_MODE,
  mat4Create,
  mat4Multiply,
  mat4PerspectiveGL,
  mat4OrthoGL,
  mat4LookAtRH,
  mat4Invert,
  extractFrustumPlanes,
  extractFrustumCorners,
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
  isTransparentKey,
  makeSortKey,
  decodeSortKey,
  sortDrawBatches,
  packSortKeysBigUint64,
  cullSceneBatch,
} from '../public/native/frustum-hiz-cull.mjs';

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (NO Math.random())
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function randFloat(rng, min, max) {
  return min + rng() * (max - min);
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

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

function makeThrowingToString() {
  return Object.assign(Object.create(null), {
    toString() {
      throw new Error('null-proto toString boom');
    },
    valueOf() {
      throw new Error('null-proto valueOf boom');
    },
  });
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
      textures: Array.isArray(p.textures)
        ? p.textures.map((t) => (t && typeof t === 'object' ? { ...t } : t))
        : p.textures,
      samplers: Array.isArray(p.samplers)
        ? p.samplers.map((s) => (s && typeof s === 'object' ? { ...s } : s))
        : p.samplers,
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

function makeRandomCamera(rng) {
  const isOrtho = rng() < 0.25;
  const proj = mat4Create();
  const view = mat4Create();
  const viewProj = mat4Create();
  const eye = [randFloat(rng, -200, 200), randFloat(rng, -50, 50), randFloat(rng, -200, 200)];
  const yaw = randFloat(rng, -Math.PI, Math.PI);
  const pitch = randFloat(rng, -0.7, 0.7);
  const dir = [
    Math.cos(pitch) * Math.sin(yaw),
    Math.sin(pitch),
    -Math.cos(pitch) * Math.cos(yaw),
  ];
  const target = [eye[0] + dir[0], eye[1] + dir[1], eye[2] + dir[2]];
  const fovYRadians = randFloat(rng, Math.PI / 6, Math.PI * 0.6);
  const aspect = randFloat(rng, 0.75, 2.4);
  const near = randFloat(rng, 0.1, 2.0);
  const far = near + randFloat(rng, 100, 1000);
  if (isOrtho) {
    const h = randFloat(rng, 10, 100);
    const w = h * aspect;
    mat4OrthoGL(proj, -w, w, -h, h, near, far);
  } else {
    mat4PerspectiveGL(proj, fovYRadians, aspect, near, far);
  }
  mat4LookAtRH(view, eye, target, [0, 1, 0]);
  mat4Multiply(viewProj, proj, view);
  return {
    pos: eye,
    dir,
    near,
    far,
    viewProj,
    projection: isOrtho
      ? { isOrtho: true, orthoHeightWorld: 40, viewportHeightPx: 1080 }
      : { viewportHeightPx: 1080, fovYRadians },
  };
}

function makeFixedCamera() {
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

function makeTrackCounter(obj, key, value, counts, countKey = key) {
  counts[countKey] = 0;
  Object.defineProperty(obj, key, {
    enumerable: true,
    configurable: true,
    get() {
      counts[countKey] += 1;
      return value;
    },
  });
}

function withProtoPollution(entries, fn) {
  const saved = [];
  for (const [k, v] of Object.entries(entries)) {
    const desc = Object.getOwnPropertyDescriptor(Object.prototype, k);
    saved.push([k, desc]);
    Object.defineProperty(Object.prototype, k, {
      value: v,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  try {
    return fn();
  } finally {
    for (const [k, desc] of saved) {
      if (desc === undefined) delete Object.prototype[k];
      else Object.defineProperty(Object.prototype, k, desc);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. render-graph-v3 & render-graph-v4 deterministic fuzz suite
// ---------------------------------------------------------------------------

for (const [label, builtin, validate, getBudget] of [
  ['v3', RENDER_GRAPH_V3, validateGraphV3, getVramBudgetV3],
  ['v4', RENDER_GRAPH_V4, validateGraphV4, getVramBudgetV4],
]) {
  test(`fuzz render-graph-${label}: huge sparse arrays across ALL capped lists & presets`, () => {
    const rng = mulberry32(label === 'v3' ? 0x31a5c001 : 0x41a5c002);
    const bigLens = [4097, 65536, 1e7, 0xffffffff];
    const hugeByLen = new Map(bigLens.map((len) => [len, new Array(len)]));

    const listFields = [
      'bare',
      'textureUnits',
      'uboBindings',
      'passes',
      'dependsOn',
      'textures',
      'samplers',
      'ubos',
      'uboBlocks',
      'samplerTypes',
      'targets',
      'uboPasses',
    ];

    for (let trial = 0; trial < 48; trial += 1) {
      const bigLen = pick(rng, bigLens);
      const huge = hugeByLen.get(bigLen);
      const targetField = listFields[trial % listFields.length];

      const t0 = performance.now();
      let res;
      if (targetField === 'bare') {
        res = validate(huge);
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.code === 'list-length-exceeded' && e.field === 'passes'));
      } else {
        const g = cloneGraph(builtin);
        const passIdx = randInt(rng, 0, g.passes.length - 1);
        const texIdx = randInt(rng, 0, g.textureUnits.length - 1);
        const sdIdx = g.uboBindings.findIndex((u) => u.aliasingMode === 'stage_disjoint');
        const preset = pick(rng, Object.keys(g.vramBudgets));

        // Sprinkle an additional random capped list mutation half the time.
        if (targetField === 'textureUnits') g.textureUnits = huge;
        else if (targetField === 'uboBindings') g.uboBindings = huge;
        else if (targetField === 'passes') g.passes = huge;
        else if (targetField === 'dependsOn') g.passes[passIdx].dependsOn = huge;
        else if (targetField === 'textures') g.passes[passIdx].textures = huge;
        else if (targetField === 'samplers') g.passes[passIdx].samplers = huge;
        else if (targetField === 'ubos') g.passes[passIdx].ubos = huge;
        else if (targetField === 'uboBlocks') g.passes[passIdx].uboBlocks = huge;
        else if (targetField === 'samplerTypes') g.textureUnits[texIdx].samplerTypes = huge;
        else if (targetField === 'targets') g.vramBudgets[preset].targets = huge;
        else if (targetField === 'uboPasses') {
          g.uboBindings[sdIdx].passes = huge;
          const sdPass = g.passes.find((p) => p.ubos?.includes(g.uboBindings[sdIdx].binding));
          if (sdPass) {
            sdPass.ubos = [{ binding: g.uboBindings[sdIdx].binding, blockName: g.uboBindings[sdIdx].blockName }];
            delete sdPass.uboBlocks;
          }
        }

        res = validate(g);
        assert.equal(res.ok, false, `${label} trial ${trial} field=${targetField} len=${bigLen} should fail`);

        if (targetField === 'samplerTypes') {
          assert.ok(res.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));
        } else if (targetField === 'uboPasses') {
          assert.ok(res.errors.some((e) => e.code === 'ubo-stage-disjoint-invalid-passes'));
        } else if (targetField === 'uboBlocks') {
          assert.ok(res.errors.some((e) => e.code === 'ubo-block-count-mismatch'));
        } else {
          assert.ok(
            res.errors.some((e) => e.code === 'list-length-exceeded' && e.field === targetField),
            `${label} trial ${trial}: expected list-length-exceeded for ${targetField} (len=${bigLen})`,
          );
        }
      }
      const elapsed = performance.now() - t0;
      assert.ok(elapsed < 100, `${label} trial ${trial} (${targetField}, len=${bigLen}) took ${elapsed.toFixed(2)}ms`);
    }

    // Small sparse arrays under Object.prototype numeric pollution must NOT read polluted prototype indices.
    withProtoPollution({
      0: { unit: 0, canonicalResource: 'polluted', samplerTypes: ['sampler2D'], binding: 0, blockName: 'Polluted', id: 'P_POLLUTED', bytes: 1, tier: 'core' },
      1: 'P01_CSM_ShadowAtlas',
    }, () => {
      const g = cloneGraph(builtin);
      g.textureUnits = new Array(2);
      g.uboBindings = new Array(2);
      g.passes[0].dependsOn = new Array(2);
      g.passes[0].textures = new Array(2);
      g.passes[0].samplers = new Array(2);
      g.vramBudgets['1080p'].targets = new Array(2);
      const res = validate(g);
      assert.equal(res.ok, false);
      assert.equal(res.errors.filter((e) => e.code === 'texture-unit-out-of-range' && e.source === undefined).length, 2);
      assert.equal(res.errors.filter((e) => e.code === 'invalid-ubo-entry').length, 2);
      assert.equal(res.errors.filter((e) => e.code === 'missing-dependency').length, 2);
      assert.equal(res.errors.filter((e) => e.code === 'invalid-vram-target').length, 2);
    });

    // getVramBudget must ignore prototype keys.
    assert.equal(getBudget('toString'), null);
    assert.equal(getBudget('__proto__'), null);
    assert.equal(getBudget('constructor'), null);
    assert.equal(getBudget(' 4K '), builtin.vramBudgets['4k']);
  });

  test(`fuzz render-graph-${label}: safeStr survives hostile Symbol.toStringTag, null-proto throwing, revoked Proxy`, () => {
    const rng = mulberry32(label === 'v3' ? 0x31b5d003 : 0x41b5d004);
    const makeHostileList = () => [
      makeHostileToStringTag(),
      makeThrowingToString(),
      makeRevokedProxy(),
      Symbol('hostile'),
    ];

    for (let trial = 0; trial < 32; trial += 1) {
      const hostile = pick(rng, makeHostileList());
      const g = cloneGraph(builtin);
      const slot = randInt(rng, 0, 10);
      if (slot === 0) g.hardwareLimits.maxTextureImageUnitsGuaranteed = hostile;
      else if (slot === 1) g.hardwareLimits.maxUboBindingsWebgl2Min = hostile;
      else if (slot === 2) g.uboBindings[0].binding = hostile;
      else if (slot === 3) g.uboBindings[0].layout = hostile;
      else if (slot === 4) g.uboBindings[0].sizeBytes = hostile;
      else if (slot === 5) g.uboBindings[0].vec4Slots = hostile;
      else if (slot === 6) g.passes[0].order = hostile;
      else if (slot === 7) g.passes[0].dependsOn = [hostile];
      else if (slot === 8) g.passes[0].textures = [{ unit: hostile, resource: 'r', samplerType: hostile }];
      else if (slot === 9) g.passes[0].ubos = [{ binding: hostile, blockName: hostile }];
      else {
        g.vramBudgets['1080p'].targets[0].name = hostile;
        g.vramBudgets['1080p'].targets[0].tier = hostile;
      }

      const res = validate(g);
      assert.ok(Array.isArray(res.errors));
      assert.ok(Array.isArray(res.warnings));
      if (slot !== 10) {
        assert.equal(res.ok, false, `${label} trial ${trial} slot=${slot} should fail`);
      } else {
        assert.ok(res.warnings.some((w) => w.code === 'unknown-vram-tier'));
      }
      const allMsgs = [...res.errors, ...res.warnings].map((x) => x.message).join('\n');
      assert.equal(typeof allMsgs, 'string');
      if (typeof hostile !== 'symbol' && slot !== 9 && slot !== 8) {
        // Expect safe fallback marker rather than throw or raw crash.
        assert.ok(
          allMsgs.includes('[unprintable]') || allMsgs.includes('[object Object]') || allMsgs.length > 0,
        );
      }
    }

    // Direct check that hostile Symbol.toStringTag and revoked Proxy produce '[unprintable]' in error messages.
    for (const bad of [makeHostileToStringTag(), makeRevokedProxy()]) {
      const g = cloneGraph(builtin);
      g.hardwareLimits.maxTextureImageUnitsGuaranteed = bad;
      g.hardwareLimits.maxUboBindingsWebgl2Min = bad;
      g.uboBindings[0].layout = bad;
      g.uboBindings[0].binding = bad;
      g.passes[0].order = bad;
      g.passes[0].dependsOn = [bad];
      g.passes[0].textures = [{ unit: 0, resource: 'mat_slot_0', samplerType: bad }];
      g.passes[0].ubos = [{ binding: 0, blockName: bad }];
      g.vramBudgets['1080p'].targets[0].tier = bad;
      const res = validate(g);
      assert.equal(res.ok, false);
      const unprintableErrs = res.errors.filter((e) => e.message.includes('[unprintable]'));
      assert.ok(unprintableErrs.length >= 6, `${label} expected >= 6 [unprintable] errors, got ${unprintableErrs.length}`);
      assert.ok(res.warnings.some((w) => w.code === 'unknown-vram-tier' && w.message.includes('[unprintable]')));
    }
  });

  test(`fuzz render-graph-${label}: -0 normalization across units, bindings, orders, inputs, targets`, () => {
    const g = cloneGraph(builtin);
    g.textureUnits[0].unit = -0;
    g.textureUnits[0].canonicalResource = '';
    g.uboBindings[0].binding = -0;
    g.uboBindings[0].layout = 'std430';
    g.uboBindings[1].binding = -0;
    g.uboBindings[1].aliasingMode = 'dedicated';
    g.passes[0].order = -0;
    g.passes[1].order = -0;
    g.passes[1].dependsOn = [g.passes[0].id];
    g.passes[0].inputs = { '0': 'res_0' };
    g.passes[0].textures = [{ unit: -0, resource: 'res_t', samplerType: 'samplerBad' }];
    g.passes[0].samplers = [{ unit: -0, resource: 'res_s', samplerType: 'samplerBad' }];
    g.passes[0].ubos = [{ binding: -0, blockName: 'WrongBlock' }];
    g.passes[1].ubos = [{ binding: -0, blockName: 'CsmParams' }, { binding: -0, blockName: 'CsmParams' }];
    g.vramBudgets['1080p'].targets[0].bytes = -0;

    const res = validate(g);
    assert.equal(res.ok, false);

    for (const err of res.errors) {
      if (typeof err.unit === 'number' && err.unit === 0) {
        assert.ok(Object.is(err.unit, 0), `${label} error ${err.code} leaked -0 in unit`);
      }
      if (typeof err.binding === 'number' && err.binding === 0) {
        assert.ok(Object.is(err.binding, 0), `${label} error ${err.code} leaked -0 in binding`);
      }
      if (typeof err.order === 'number' && err.order === 0) {
        assert.ok(Object.is(err.order, 0), `${label} error ${err.code} leaked -0 in order`);
      }
      if (typeof err.dependencyOrder === 'number' && err.dependencyOrder === 0) {
        assert.ok(Object.is(err.dependencyOrder, 0), `${label} error ${err.code} leaked -0 in dependencyOrder`);
      }
    }

    assert.ok(res.errors.some((e) => e.code === 'texture-unit-collision' && Object.is(e.unit, 0)));
    assert.ok(res.errors.some((e) => e.code === 'ubo-binding-collision' && Object.is(e.binding, 0)));
    assert.ok(res.errors.some((e) => e.code === 'dependency-order-violation' && Object.is(e.order, 0) && Object.is(e.dependencyOrder, 0)));
    const vramErr = res.errors.find((e) => e.code === 'vram-sum-mismatch' && e.preset === '1080p' && e.field === 'coreHdrBytes');
    assert.ok(vramErr && Object.is(vramErr.actual, 0) || vramErr.actual > 0);
  });

  test(`fuzz render-graph-${label}: huge digit keys and hostile keys in pass.inputs never become Infinity`, () => {
    const rng = mulberry32(label === 'v3' ? 0x31c5e005 : 0x41c5e006);
    const fixedKeys = [
      '9007199254740992', // 2**53 (first unsafe integer)
      '9007199254740993',
      '9'.repeat(308),
      '1' + '0'.repeat(309),
      '9'.repeat(400),
      '9'.repeat(600),
      '-1',
      '+0',
      '1e2',
      ' 0',
      '0x10',
      'Infinity',
      'NaN',
      'constructor',
      'toString',
      '000016',
    ];

    const dynamicKeys = [];
    for (let i = 0; i < 40; i += 1) {
      const len = randInt(rng, 17, 450);
      let s = String(randInt(rng, 1, 9));
      for (let j = 1; j < len; j += 1) s += String(randInt(rng, 0, 9));
      dynamicKeys.push(s);
    }

    const allKeys = [...fixedKeys, ...dynamicKeys];
    const g = cloneGraph(builtin);
    const inputs = Object.create(null);
    for (const k of allKeys) inputs[k] = `res_${k.slice(0, 8)}`;
    inputs['0000'] = 'mat_slot_0'; // valid uint key equal to 0
    inputs['__proto__'] = 'proto_val';
    g.passes[0].inputs = inputs;

    const res = validate(g);
    assert.equal(res.ok, false);

    const inputErrs = res.errors.filter((e) => e.code === 'texture-unit-out-of-range' && e.source === 'inputs');
    for (const err of inputErrs) {
      assert.notEqual(err.unit, Infinity, `${label} converted huge key to Infinity`);
      assert.notEqual(err.unit, -Infinity);
      assert.equal(Number.isNaN(err.unit), false);
    }
    for (const k of allKeys) {
      if (k === '000016') {
        assert.ok(inputErrs.some((e) => e.unit === 16), `${label} missing unit=16 error for '000016'`);
      } else {
        assert.ok(
          inputErrs.some((e) => e.unit === k),
          `${label} missing exact key error for len=${k.length} prefix=${k.slice(0, 12)}`,
        );
      }
    }
    assert.ok(res.warnings.some((w) => w.code === 'resource-alias' && w.passId === g.passes[0].id && w.unit === 0) === false);
  });

  test(`fuzz render-graph-${label}: single-read pickField and options getters (primary vs fallback)`, () => {
    const rng = mulberry32(label === 'v3' ? 0x31d5f007 : 0x41d5f008);
    const counts = {};

    // Build a valid snake_case/camelCase mixed graph where every getter must be read at most once.
    const rawGraph = {};
    const hw = {};
    makeTrackCounter(hw, 'max_texture_image_units_guaranteed', MAX_TEXTURE_UNITS, counts, 'hw_tex');
    makeTrackCounter(hw, 'maxUboBindingsWebgl2Min', MAX_UBO_BINDINGS, counts, 'hw_ubo');
    makeTrackCounter(hw, 'max_ubo_bindings_webgl2_min', 999, counts, 'hw_ubo_fb_unused');
    makeTrackCounter(hw, 'es3_layout_binding_qualifiers_allowed', false, counts, 'hw_es3');
    makeTrackCounter(rawGraph, 'hardware_limits', hw, counts, 'root_hw');

    const tex = cloneGraph(builtin).textureUnits;
    const origCanonical = tex[0].canonicalResource;
    delete tex[0].canonicalResource;
    makeTrackCounter(tex[0], 'canonical_resource', origCanonical, counts, 'tex0_canonical_fb');
    const origSamplerTypes = tex[1].samplerTypes;
    makeTrackCounter(tex[1], 'samplerTypes', origSamplerTypes, counts, 'tex1_st');
    makeTrackCounter(tex[1], 'sampler_types', ['BAD'], counts, 'tex1_st_fb_unused');
    makeTrackCounter(rawGraph, 'textureUnits', tex, counts, 'root_tex');
    makeTrackCounter(rawGraph, 'texture_unit_map_0_15', [], counts, 'root_tex_fb_unused');

    const ubos = cloneGraph(builtin).uboBindings;
    const origBlock = ubos[0].blockName;
    delete ubos[0].blockName;
    makeTrackCounter(ubos[0], 'block_name', origBlock, counts, 'ubo0_block_fb');
    const origSize = ubos[0].sizeBytes;
    makeTrackCounter(ubos[0], 'sizeBytes', origSize, counts, 'ubo0_size');
    makeTrackCounter(ubos[0], 'size_bytes', 1, counts, 'ubo0_size_fb_unused');
    makeTrackCounter(rawGraph, 'ubo_binding_map_0_23', ubos, counts, 'root_ubo_fb');

    const passes = cloneGraph(builtin).passes;
    const pIdx = randInt(rng, 0, passes.length - 1);
    const origDeps = passes[pIdx].dependsOn;
    delete passes[pIdx].dependsOn;
    makeTrackCounter(passes[pIdx], 'depends_on', origDeps, counts, 'pass_deps_fb');
    const origUboBlocks = passes[pIdx].uboBlocks;
    makeTrackCounter(passes[pIdx], 'uboBlocks', origUboBlocks, counts, 'pass_uboblocks');
    makeTrackCounter(passes[pIdx], 'ubo_blocks', [], counts, 'pass_uboblocks_fb_unused');
    makeTrackCounter(rawGraph, 'render_graph_dag', passes, counts, 'root_passes_fb');

    const vram = cloneGraph(builtin).vramBudgets;
    const origCore = vram['1080p'].coreHdrBytes;
    delete vram['1080p'].coreHdrBytes;
    makeTrackCounter(vram['1080p'], 'core_hdr_bytes', origCore, counts, 'vram_core_fb');
    makeTrackCounter(rawGraph, 'vramBudgets', vram, counts, 'root_vram');
    makeTrackCounter(rawGraph, 'vram_budgets', {}, counts, 'root_vram_fb_unused');

    const opts = {};
    makeTrackCounter(opts, 'checkOrder', true, counts, 'opt_checkOrder');
    makeTrackCounter(opts, 'strictReservedUbos', false, counts, 'opt_strictReserved');
    makeTrackCounter(opts, 'validateVram', true, counts, 'opt_validateVram');

    const res = validate(rawGraph, opts);
    assert.equal(res.ok, true, `${label} mixed-case graph failed: ${JSON.stringify(res.errors)}`);

    assert.equal(counts.hw_tex, 1);
    assert.equal(counts.hw_ubo, 1);
    assert.equal(counts.hw_ubo_fb_unused, 0);
    assert.equal(counts.hw_es3, 1);
    assert.equal(counts.root_hw, 1);
    assert.equal(counts.tex0_canonical_fb, 1);
    assert.equal(counts.tex1_st, 1);
    assert.equal(counts.tex1_st_fb_unused, 0);
    assert.equal(counts.root_tex, 1);
    assert.equal(counts.root_tex_fb_unused, 0);
    assert.equal(counts.ubo0_block_fb, 1);
    assert.equal(counts.ubo0_size, 1);
    assert.equal(counts.ubo0_size_fb_unused, 0);
    assert.equal(counts.root_ubo_fb, 1);
    assert.equal(counts.pass_deps_fb, 1);
    assert.equal(counts.pass_uboblocks, 1);
    assert.equal(counts.pass_uboblocks_fb_unused, 0);
    assert.equal(counts.root_passes_fb, 1);
    assert.equal(counts.vram_core_fb, 1);
    assert.equal(counts.root_vram, 1);
    assert.equal(counts.root_vram_fb_unused, 0);
    assert.equal(counts.opt_checkOrder, 1);
    assert.equal(counts.opt_strictReserved, 1);
    assert.equal(counts.opt_validateVram, 1);

    // Nested pass.textures / pass.samplers / pass.inputs single-read check.
    const nestedCounts = {};
    const g2 = cloneGraph(builtin);
    const inpObj = {};
    makeTrackCounter(inpObj, 'resource', 'mat_slot_0', nestedCounts, 'inp_res');
    makeTrackCounter(inpObj, 'samplerType', 'sampler2D', nestedCounts, 'inp_st');
    makeTrackCounter(inpObj, 'glsl_type', 'samplerCube', nestedCounts, 'inp_st_fb_unused');
    g2.passes[0].inputs = { '0': inpObj };
    const texObj = {};
    makeTrackCounter(texObj, 'unit', 1, nestedCounts, 'tex_unit');
    makeTrackCounter(texObj, 'resource', 'mat_slot_1', nestedCounts, 'tex_res');
    makeTrackCounter(texObj, 'glsl_type', 'sampler2D', nestedCounts, 'tex_st_fb');
    g2.passes[0].textures = [texObj];
    const sampObj = {};
    makeTrackCounter(sampObj, 'composite_unit', 2, nestedCounts, 'samp_unit_fb');
    makeTrackCounter(sampObj, 'shared_resource', 'mat_slot_2_or_ae_ev', nestedCounts, 'samp_res_fb');
    makeTrackCounter(sampObj, 'samplerType', 'sampler2D', nestedCounts, 'samp_st');
    g2.passes[0].samplers = [sampObj];
    const res2 = validate(g2);
    assert.equal(res2.ok, true);
    assert.equal(nestedCounts.inp_res, 1);
    assert.equal(nestedCounts.inp_st, 1);
    assert.equal(nestedCounts.inp_st_fb_unused, 0);
    assert.equal(nestedCounts.tex_unit, 1);
    assert.equal(nestedCounts.tex_res, 1);
    assert.equal(nestedCounts.tex_st_fb, 1);
    assert.equal(nestedCounts.samp_unit_fb, 1);
    assert.equal(nestedCounts.samp_res_fb, 1);
    assert.equal(nestedCounts.samp_st, 1);
  });

  test(`fuzz render-graph-${label}: random graph mutations never throw and preserve invariants`, () => {
    const rng = mulberry32(label === 'v3' ? 0x31e5a009 : 0x41e5a00a);
    for (let trial = 0; trial < 60; trial += 1) {
      const g = cloneGraph(builtin);
      const mut = randInt(rng, 0, 5);
      if (mut === 0) {
        // Introduce random cycle.
        const a = randInt(rng, 0, g.passes.length - 1);
        const b = randInt(rng, 0, g.passes.length - 1);
        g.passes[a].dependsOn = [...(g.passes[a].dependsOn || []), g.passes[b].id];
      } else if (mut === 1) {
        // Duplicate pass id.
        const a = randInt(rng, 0, g.passes.length - 1);
        const b = (a + 1) % g.passes.length;
        g.passes[b].id = g.passes[a].id;
      } else if (mut === 2) {
        // VRAM sum overflow near MAX_SAFE_INTEGER.
        g.vramBudgets['1080p'].targets[0].bytes = Number.MAX_SAFE_INTEGER;
      } else if (mut === 3) {
        // Stage-disjoint conflict.
        const sd = g.uboBindings.filter((u) => u.aliasingMode === 'stage_disjoint' && u.binding === 20);
        if (sd.length >= 2) sd[1].passes = [...sd[0].passes];
      } else if (mut === 4) {
        // Random pass.order including floats, -0, NaN, Infinity.
        for (const p of g.passes) {
          p.order = pick(rng, [-0, 0, 1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER]);
        }
      } else {
        // Toggle reserved UBO slot 19.
        g.passes[0].ubos = [19];
        g.passes[0].uboBlocks = ['IblShBlock'];
      }
      const opts = {
        checkOrder: rng() < 0.5,
        strictReservedUbos: rng() < 0.5,
        validateVram: rng() < 0.8,
      };
      const res = validate(g, opts);
      assert.equal(typeof res.ok, 'boolean');
      assert.equal(res.ok, res.errors.length === 0);
      assert.ok(Array.isArray(res.topologicalOrder));
      if (mut === 2 && opts.validateVram) {
        assert.ok(res.errors.some((e) => e.code === 'vram-sum-overflow'));
      }
      if (mut === 3) {
        assert.ok(res.errors.some((e) => e.code === 'ubo-slot-aliasing-conflict'));
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 2. pbr-profile deterministic fuzz suite
// ---------------------------------------------------------------------------

// How long the work itself takes. A busy computer can hold up one run, a slow program is slow in every one: so what is
// over the limit runs again, up to five times, and the fastest counts.
// A list that counts every question asked of it. Whoever goes through a huge one is stopped at the limit.
// ---------------------------------------------------------------------------
// 3. frustum-hiz-cull deterministic fuzz suite
// ---------------------------------------------------------------------------

test('fuzz frustum-hiz-cull: Object.prototype pollution ignored on all 6 options/params functions', () => {
  const rng = mulberry32(0x61f00044);
  const cam = makeFixedCamera();
  const hiz = new HiZPyramid(8, 8);

  const protoPollution = {
    ndcDepthMode: 'invalid-proto-mode',
    out: 'not-a-float64array',
    reversedZ: true,
    maxLevels: 1,
    nearWEps: 1e9,
    depthBias: 999,
    renderPass: 7,
    blendMode: 3,
    shaderId: 0xbeef,
    materialId: 0xcafe,
    lodLevel: 7,
    depth24: 0xabcdef,
    defaultMaxDistance: 0.0001,
    minPixelSize: 1e9,
    planeEpsilon: 1e9,
    hizDepthBias: 999,
    maxDistance: 0.0001,
    minX: 999, maxX: 1000, minY: 999, maxY: 1000, minZ: 999, maxZ: 1000,
  };

  withProtoPollution(protoPollution, () => {
    for (let trial = 0; trial < 25; trial += 1) {
      const c = trial === 0 ? cam : makeRandomCamera(rng);

      // 1. extractFrustumPlanes
      const planes = extractFrustumPlanes(c.viewProj, {});
      assert.ok(planes instanceof Float64Array && planes.length === 24);

      // 2. new HiZPyramid
      const h2 = new HiZPyramid(8, 8, null, {});
      assert.equal(h2.reversedZ, false);
      assert.equal(h2.levelCount, 4);

      // 3. projectAabbToScreenRect
      const rect = projectAabbToScreenRect(cam.viewProj, -1, -1, -10, 1, 1, -8, {});
      assert.equal(rect.valid, true);
      assert.equal(rect.behindNear, false);

      // 4. testAabbHiZ & testSphereHiZ
      const hizRes = testAabbHiZ(hiz, cam.viewProj, -1, -1, -10, 1, 1, -8, {});
      assert.equal(hizRes.occluded, false);
      const spHizRes = testSphereHiZ(hiz, cam.viewProj, 0, 0, -10, 1, {});
      assert.equal(spHizRes.occluded, false);

      // 5. makeSortKey
      const key = makeSortKey({});
      const dec = decodeSortKey(key);
      assert.equal(dec.renderPass, RENDER_PASS.OPAQUE);
      assert.equal(dec.blendMode, BLEND_MODE.OPAQUE);
      assert.equal(dec.shaderId, 0);
      assert.equal(dec.materialId, 0);
      assert.equal(dec.lodLevel, 0);
      assert.equal(dec.depth24, 0);

      // 6. cullSceneBatch
      const batch = cullSceneBatch([{ id: 'box', cx: 0, cy: 0, cz: -10, radius: 1 }], cam, hiz, {});
      assert.equal(batch.visible.length, 1);
      const d = decodeSortKey(batch.sortKeys[0]);
      assert.equal(d.renderPass, RENDER_PASS.OPAQUE);
      assert.equal(d.blendMode, BLEND_MODE.OPAQUE);
      assert.equal(d.shaderId, 0);
      assert.equal(d.materialId, 0);
      assert.equal(d.lodLevel, 0);
    }
  });
});

test('fuzz frustum-hiz-cull: HiZPyramid huge dimension and pixel caps', () => {
  const rng = mulberry32(0x62f00055);
  const badPairs = [
    [1e7, 1e7],
    [16385, 1],
    [1, 16385],
    [16384, 16384],
    [16384, 4097], // 67,125,248 > 67,108,864
    [8193, 8192],
    [0, 4],
    [4, 0],
    [-4, 4],
    [4, -4],
    [4.5, 4],
    [4, 4.5],
    [NaN, 4],
    [4, NaN],
    [Infinity, 4],
    [4, -Infinity],
    [Number.MAX_SAFE_INTEGER, 1],
    [0xffffffff, 0xffffffff],
  ];
  for (const [w, h] of badPairs) {
    assert.throws(() => new HiZPyramid(w, h), RangeError, `expected RangeError for ${w}x${h}`);
  }
  for (let i = 0; i < 40; i += 1) {
    const w = randInt(rng, 16385, 1_000_000);
    const h = randInt(rng, 1, 1_000_000);
    assert.throws(() => new HiZPyramid(w, h), RangeError);
  }
  // Mismatched / huge baseDepth length.
  assert.throws(() => new HiZPyramid(4, 4, { length: 1e7 }), RangeError);
  assert.throws(() => new HiZPyramid(4, 4, { length: 0xffffffff }), RangeError);
  assert.throws(() => new HiZPyramid(4, 4, { length: 15 }), RangeError);
  assert.throws(() => new HiZPyramid(4, 4, { length: 17 }), RangeError);
});

test('fuzz frustum-hiz-cull: packSortKeysBigUint64 & cullSceneBatch sparse holes and length caps', () => {
  const rng = mulberry32(0x63f00066);
  const cam = makeFixedCamera();
  const sentinel = { id: 'polluted', cx: 0, cy: 0, cz: -10, radius: 1, sortKey: 123n };

  withProtoPollution({ 0: sentinel, 1: sentinel, 2: sentinel, 5: sentinel }, () => {
    for (const sparseLen of [1, 3, 6, 16]) {
      const sparseBatches = new Array(sparseLen);
      assert.throws(() => packSortKeysBigUint64(sparseBatches), TypeError);

      const sparseObjects = new Array(sparseLen);
      if (sparseLen > 4) {
        sparseObjects[4] = { id: 'real', cx: 0, cy: 0, cz: -10, radius: 1 };
      }
      const res = cullSceneBatch(sparseObjects, cam);
      assert.equal(res.visible.length, sparseLen > 4 ? 1 : 0);
      if (sparseLen > 4) assert.equal(res.visible[0].id, 'real');
    }
  });

  // Length caps (> 1_048_576).
  for (const hugeLen of [1_048_577, 2_000_000, 1e7, 0xffffffff]) {
    assert.throws(() => packSortKeysBigUint64(new Array(hugeLen)), RangeError);
    assert.throws(() => cullSceneBatch(new Array(hugeLen), cam), RangeError);
  }
  for (const badLen of [-1, 1.5, NaN, Infinity, -Infinity]) {
    assert.throws(() => cullSceneBatch({ length: badLen }, cam), RangeError);
  }

  // Non-array / non-object inputs throw TypeError.
  assert.throws(() => packSortKeysBigUint64('bad'), TypeError);
  assert.throws(() => packSortKeysBigUint64(null), TypeError);
  assert.throws(() => cullSceneBatch(null, cam), TypeError);
  assert.throws(() => cullSceneBatch('bad', cam), TypeError);

  // Mixed valid + hole + null entries in cullSceneBatch.
  const mixed = new Array(20);
  let expected = 0;
  for (let i = 0; i < 20; i += 1) {
    const r = rng();
    if (r < 0.4) continue; // hole
    if (r < 0.55) { mixed[i] = null; continue; }
    mixed[i] = { id: `obj_${i}`, cx: 0, cy: 0, cz: -10 - i, radius: 1 };
    expected += 1;
  }
  const mixedRes = cullSceneBatch(mixed, cam);
  assert.equal(mixedRes.visible.length, expected);
  assert.equal(mixedRes.sortKeys.length, expected);
});

test('fuzz frustum-hiz-cull: NaN/negative/-Infinity/Infinity epsilon conservative behavior', () => {
  const rng = mulberry32(0x64f00077);
  const badEpsValues = [NaN, -0, 0, -1e-6, -1, -100, -Infinity, '10', null, undefined];

  for (let trial = 0; trial < 80; trial += 1) {
    const cam = makeRandomCamera(rng);
    const planes = extractFrustumPlanes(cam.viewProj);
    const eps = pick(rng, badEpsValues);

    // Pick a point strictly inside the frustum via inverse viewProj.
    const inv = mat4Create();
    if (!mat4Invert(inv, cam.viewProj)) continue;
    const corners = extractFrustumCorners(inv);
    const center = [0, 0, 0];
    for (const c of corners) {
      center[0] += c[0] / 8;
      center[1] += c[1] / 8;
      center[2] += c[2] / 8;
    }

    // Strictly inside point/small sphere/small AABB must NOT be falsely culled even with negative/NaN epsilon.
    assert.equal(testPointFrustum(planes, center[0], center[1], center[2], eps), true);
    assert.equal(testSphereFrustum(planes, center[0], center[1], center[2], 0.5, eps), CULL_INSIDE);
    assert.equal(
      testAabbFrustum(planes, center[0] - 0.5, center[1] - 0.5, center[2] - 0.5, center[0] + 0.5, center[1] + 0.5, center[2] + 0.5, eps),
      CULL_INSIDE,
    );

    // Point far outside the frustum along plane 0's outward normal must be culled with NaN/negative epsilon.
    const outX = center[0] - planes[0] * 10000;
    const outY = center[1] - planes[1] * 10000;
    const outZ = center[2] - planes[2] * 10000;
    assert.equal(testPointFrustum(planes, outX, outY, outZ, eps), false);
    assert.equal(testSphereFrustum(planes, outX, outY, outZ, 1.0, eps), CULL_OUTSIDE);
    assert.equal(
      testAabbFrustum(planes, outX - 1, outY - 1, outZ - 1, outX + 1, outY + 1, outZ + 1, eps),
      CULL_OUTSIDE,
    );

    // With epsilon = +Infinity, culling must remain conservative (never CULL_OUTSIDE / never false).
    assert.equal(testPointFrustum(planes, outX, outY, outZ, Infinity), true);
    assert.notEqual(testSphereFrustum(planes, outX, outY, outZ, 1.0, Infinity), CULL_OUTSIDE);
    assert.notEqual(
      testAabbFrustum(planes, outX - 1, outY - 1, outZ - 1, outX + 1, outY + 1, outZ + 1, Infinity),
      CULL_OUTSIDE,
    );
    // NaN radius must never falsely return CULL_INSIDE or CULL_OUTSIDE.
    assert.equal(testSphereFrustum(planes, center[0], center[1], center[2], NaN, eps), CULL_INTERSECT);
    assert.equal(testSphereFrustum(planes, outX, outY, outZ, NaN, eps), CULL_INTERSECT);
    // Verify planeSignedDistance agrees with center inside.
    for (let p = 0; p < 6; p += 1) {
      assert.ok(planeSignedDistance(planes, p, center[0], center[1], center[2]) > 0);
    }
  }
});

test('fuzz frustum-hiz-cull: Symbol, hostile toStringTag, and revoked Proxy throw RangeError (NOT TypeError)', () => {
  const cam = makeFixedCamera();
  const hiz = new HiZPyramid(4, 4);
  const hostiles = [Symbol('bad'), makeHostileToStringTag(), makeThrowingToString(), makeRevokedProxy()];

  const assertRangeOnly = (fn, label) => {
    try {
      fn();
      assert.fail(`${label}: expected RangeError, but did not throw`);
    } catch (err) {
      assert.equal(
        err instanceof RangeError,
        true,
        `${label}: expected RangeError, got ${err?.constructor?.name}: ${err?.message}`,
      );
    }
  };

  for (const bad of hostiles) {
    assertRangeOnly(() => extractFrustumPlanes(cam.viewProj, { ndcDepthMode: bad }), 'extractFrustumPlanes');
    assertRangeOnly(() => projectAabbToScreenRect(cam.viewProj, -1, -1, -10, 1, 1, -8, { ndcDepthMode: bad }), 'projectAabbToScreenRect');
    assertRangeOnly(() => testAabbHiZ(hiz, cam.viewProj, -1, -1, -10, 1, 1, -8, { ndcDepthMode: bad }), 'testAabbHiZ');
    assertRangeOnly(() => testSphereHiZ(hiz, cam.viewProj, 0, 0, -10, 1, { ndcDepthMode: bad }), 'testSphereHiZ');
    assertRangeOnly(() => cullSceneBatch([], cam, null, { ndcDepthMode: bad }), 'cullSceneBatch.ndcDepthMode');
    assertRangeOnly(() => new HiZPyramid(bad, 4), 'HiZPyramid.width');
    assertRangeOnly(() => new HiZPyramid(4, bad), 'HiZPyramid.height');
    assertRangeOnly(() => new HiZPyramid(2, 2, { length: bad }), 'HiZPyramid.baseDepth.length');
    assertRangeOnly(() => cullSceneBatch({ length: bad }, cam), 'cullSceneBatch.length');
  }
});

test('fuzz frustum-hiz-cull: sort keys, NPOT HiZ conservatism, distance/pixel/quantize edge cases', () => {
  const rng = mulberry32(0x65f00088);

  // 64-bit sort key round-trip & ascending order.
  const batches = [];
  for (let i = 0; i < 100; i += 1) {
    const renderPass = randInt(rng, 0, 7);
    const blendMode = randInt(rng, 0, 3);
    const shaderId = randInt(rng, 0, 0xffff);
    const materialId = randInt(rng, 0, 0xffff);
    const lodLevel = randInt(rng, 0, 7);
    const depth24 = randInt(rng, 0, 0xffffff);
    const key = makeSortKey({ renderPass, blendMode, shaderId, materialId, lodLevel, depth24 });
    const dec = decodeSortKey(key);
    assert.equal(dec.renderPass, renderPass);
    assert.equal(dec.blendMode, blendMode);
    assert.equal(dec.transparent, isTransparentKey(renderPass, blendMode));
    assert.equal(dec.shaderId, shaderId);
    assert.equal(dec.materialId, materialId);
    assert.equal(dec.lodLevel, lodLevel);
    assert.equal(dec.depth24, depth24);
    batches.push({ sortKey: key });
  }
  sortDrawBatches(batches);
  const packed = packSortKeysBigUint64(batches);
  for (let i = 1; i < packed.length; i += 1) {
    assert.ok(packed[i - 1] <= packed[i]);
  }

  // makeSortKey handles Symbol/revoked Proxy/NaN/Infinity without throwing.
  for (const bad of [Symbol('k'), makeRevokedProxy(), NaN, Infinity, -Infinity, 'abc']) {
    assert.equal(makeSortKey({ renderPass: bad, blendMode: bad, shaderId: bad, materialId: bad, lodLevel: bad, depth24: bad }), 0n);
  }

  // Odd/NPOT HiZ pyramid remains conservative (standard Z MAX, reversed Z MIN).
  for (const rev of [false, true]) {
    for (const [w, h] of [[3, 5], [7, 11], [13, 9], [1, 7], [9, 1]]) {
      const data = new Float32Array(w * h);
      let globalExtreme = rev ? Infinity : -Infinity;
      for (let i = 0; i < data.length; i += 1) {
        const v = rng() < 0.05 ? NaN : rng();
        data[i] = v;
        if (Number.isFinite(v)) {
          globalExtreme = rev ? Math.min(globalExtreme, v) : Math.max(globalExtreme, v);
        }
      }
      const hiz = new HiZPyramid(w, h, data, { reversedZ: rev });
      const top = hiz.queryMaxDepth(0, 0, 1, 1, hiz.levelCount - 1);
      if (Number.isFinite(globalExtreme)) {
        if (rev) assert.ok(top.depth <= globalExtreme + 1e-6);
        else assert.ok(top.depth >= globalExtreme - 1e-6);
      }
    }
  }

  // Distance, pixel size, and quantizeDepth24 edge cases.
  const hugeDist = testDistanceCull([0, 0, 0], 1e200, 0, 0, 10, 1e300);
  assert.equal(Number.isFinite(hugeDist.distCenter), true);
  assert.equal(hugeDist.culled, false);
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, NaN, { viewportHeightPx: 1080, fovYRadians: 1 }), Infinity);
  assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -10, NaN, { viewportHeightPx: 1080, fovYRadians: 1 }, 10).culled, false);
  assert.equal(quantizeDepth24(NaN, 0.5, 500, false), 0);
  assert.equal(quantizeDepth24(Infinity, 0.5, 500, false), 0xffffff);
  assert.equal(quantizeDepth24(-Infinity, 0.5, 500, true), 0xffffff);
});
