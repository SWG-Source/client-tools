import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import * as rgV3 from '../public/native/render-graph-v3.mjs';
import * as rgV4 from '../public/native/render-graph-v4.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cmpIdsRef(orderById, a, b) {
  const oa = orderById.get(a);
  const ob = orderById.get(b);
  if (oa !== ob) return oa < ob ? -1 : 1;
  const c = a.localeCompare(b);
  return c !== 0 ? c : (a < b ? -1 : a > b ? 1 : 0);
}

function naiveSortedQueueTopoSort(passes) {
  const byId = new Map();
  const indeg = new Map();
  const dependents = new Map();
  const orderById = new Map();

  for (const p of passes) {
    if (!p || typeof p.id !== 'string' || !p.id || byId.has(p.id)) continue;
    byId.set(p.id, p);
    indeg.set(p.id, 0);
    dependents.set(p.id, []);
    const o = Object.hasOwn(p, 'order') ? p.order : undefined;
    orderById.set(p.id, typeof o === 'number' && Number.isFinite(o) ? o : 0);
  }

  for (const [id, p] of byId.entries()) {
    const seen = new Set();
    const deps = Array.isArray(p.dependsOn) ? p.dependsOn : [];
    for (const d of deps) {
      if (typeof d !== 'string' || !byId.has(d) || d === id || seen.has(d)) continue;
      seen.add(d);
      dependents.get(d).push(id);
      indeg.set(id, indeg.get(id) + 1);
    }
  }

  const queue = [];
  for (const [id, deg] of indeg.entries()) {
    if (deg === 0) queue.push(id);
  }
  const sortQ = () => queue.sort((a, b) => cmpIdsRef(orderById, a, b));
  sortQ();

  const out = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    out.push(cur);
    let pushed = false;
    for (const nxt of dependents.get(cur)) {
      const nd = indeg.get(nxt) - 1;
      indeg.set(nxt, nd);
      if (nd === 0) {
        queue.push(nxt);
        pushed = true;
      }
    }
    if (pushed) sortQ();
  }
  return out;
}

function assertValidTopoOrder(passes, topoOrder, label) {
  const pos = new Map();
  for (let i = 0; i < topoOrder.length; i++) {
    assert.equal(pos.has(topoOrder[i]), false, `${label}: duplicate id ${topoOrder[i]}`);
    pos.set(topoOrder[i], i);
  }
  for (const p of passes) {
    const pi = pos.get(p.id);
    assert.notEqual(pi, undefined, `${label}: missing id ${p.id}`);
    for (const d of p.dependsOn ?? []) {
      const di = pos.get(d);
      assert.ok(di !== undefined && di < pi, `${label}: dep ${d} (${di}) must precede ${p.id} (${pi})`);
    }
  }
}

function withProtoProp(proto, key, descriptor, fn) {
  const prev = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { configurable: true, writable: true, ...descriptor });
  try {
    return fn();
  } finally {
    if (prev) Object.defineProperty(proto, key, prev);
    else delete proto[key];
  }
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function assertBothMatchRef(passes, label, opts = { checkOrder: false }) {
  const expected = naiveSortedQueueTopoSort(passes);
  const r3 = rgV3.validateGraphV3(passes, opts);
  const r4 = rgV4.validateGraphV4(passes, opts);
  assert.deepEqual(r3.topologicalOrder, expected, `v3 ${label}`);
  assert.deepEqual(r4.topologicalOrder, expected, `v4 ${label}`);
  return { r3, r4 };
}

test('F5-746: exact tie-breaking parity across varied DAG topologies, mixed IDs, and collation-equal Unicode', () => {
  // Empty graph
  const empty = assertBothMatchRef([], 'empty', { checkOrder: true });
  assert.equal(empty.r3.ok, true);
  assert.equal(empty.r4.ok, true);

  // Chains (forward, reverse, equal order)
  const fwdChain = Array.from({ length: 20 }, (_, i) => ({
    id: `ch_${String(i).padStart(2, '0')}`,
    order: i,
    dependsOn: i === 0 ? [] : [`ch_${String(i - 1).padStart(2, '0')}`],
  }));
  assertBothMatchRef(fwdChain, 'fwd-chain', { checkOrder: true });
  assertBothMatchRef([...fwdChain].reverse(), 'rev-input-chain', { checkOrder: true });

  const revOrderChain = Array.from({ length: 20 }, (_, i) => ({
    id: `rc_${String(19 - i).padStart(2, '0')}`,
    order: 100 - i,
    dependsOn: i === 0 ? [] : [`rc_${String(20 - i).padStart(2, '0')}`],
  }));
  assertBothMatchRef(revOrderChain, 'rev-order-chain', { checkOrder: false });

  // Stacked diamonds with duplicate priorities
  const diamonds = [];
  for (let d = 0; d < 8; d++) {
    const prev = d === 0 ? [] : [`d${d - 1}_join`];
    diamonds.push(
      { id: `d${d}_split`, order: 0, dependsOn: prev },
      { id: `d${d}_b`, order: 1, dependsOn: [`d${d}_split`] },
      { id: `d${d}_a`, order: 1, dependsOn: [`d${d}_split`] },
      { id: `d${d}_c`, order: 1, dependsOn: [`d${d}_split`] },
      { id: `d${d}_join`, order: 2, dependsOn: [`d${d}_a`, `d${d}_b`, `d${d}_c`] },
    );
  }
  assertBothMatchRef(diamonds, 'stacked-diamonds', { checkOrder: false });

  // Bipartite DAG (every right node depends on every left node)
  const left = Array.from({ length: 12 }, (_, i) => ({
    id: `L_${11 - i}`,
    order: i % 3,
    dependsOn: [],
  }));
  const right = Array.from({ length: 12 }, (_, i) => ({
    id: `R_${11 - i}`,
    order: (i + 1) % 3,
    dependsOn: left.map((p) => p.id),
  }));
  assertBothMatchRef([...right, ...left], 'bipartite', { checkOrder: false });

  // Disconnected components with interleaved orders
  const disconnected = [];
  for (let c = 0; c < 6; c++) {
    for (let s = 0; s < 5; s++) {
      disconnected.push({
        id: `comp${c}_step${s}`,
        order: s * 6 + (5 - c),
        dependsOn: s === 0 ? [] : [`comp${c}_step${s - 1}`],
      });
    }
  }
  assertBothMatchRef(disconnected, 'disconnected', { checkOrder: true });

  // Mixed prototype-like and numeric-like string IDs
  const protoAndNumeric = [
    '__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty',
    '0', '1', '2', '10', '02', '-1', '999',
  ].map((id, i) => ({
    id,
    order: i % 2 === 0 ? 5 : 5,
    dependsOn: i >= 3 && i < 6 ? ['__proto__'] : [],
  }));
  const pn = assertBothMatchRef(protoAndNumeric, 'proto-numeric', { checkOrder: false });
  assert.equal(pn.r3.ok, true);
  assert.equal(pn.r4.ok, true);

  // Symbol & numeric pass IDs are rejected without disturbing valid siblings
  const mixedTypes = [
    { id: Symbol('sym-pass'), order: 1, dependsOn: [] },
    { id: 42, order: 2, dependsOn: [] },
    { id: '10', order: 1, dependsOn: [] },
    { id: '2', order: 1, dependsOn: [] },
    { id: '1', order: 1, dependsOn: [] },
    { id: '02', order: 1, dependsOn: [] },
  ];
  const mt = assertBothMatchRef(mixedTypes, 'symbol-numeric-mixed', { checkOrder: false });
  assert.equal(mt.r3.errors.filter((e) => e.code === 'invalid-pass').length, 2);
  assert.equal(mt.r4.errors.filter((e) => e.code === 'invalid-pass').length, 2);

  // Collation-equal distinct Unicode IDs (NFC vs NFD) must have insertion-order-independent total order
  const nfc = 'caf\u00e9';
  const nfd = 'cafe\u0301';
  const zw = 'a\u200b';
  const uniA = [
    { id: 'z', order: 0, dependsOn: [] },
    { id: nfc, order: 0, dependsOn: [] },
    { id: 'a', order: 0, dependsOn: [] },
    { id: nfd, order: 0, dependsOn: [] },
    { id: zw, order: 0, dependsOn: [] },
    { id: 'm', order: 0, dependsOn: [] },
  ];
  const uniB = [...uniA].reverse();
  const rA = assertBothMatchRef(uniA, 'unicode-nfc-nfd-fwd', { checkOrder: false });
  const rB = assertBothMatchRef(uniB, 'unicode-nfc-nfd-rev', { checkOrder: false });
  assert.deepEqual(rA.r3.topologicalOrder, rB.r3.topologicalOrder);
  assert.deepEqual(rA.r4.topologicalOrder, rB.r4.topologicalOrder);

  // Deterministic seeded fuzz across 100 random DAGs with duplicate edges and mixed orders
  const rng = mulberry32(0xf5746);
  for (let trial = 0; trial < 100; trial++) {
    const n = 5 + Math.floor(rng() * 35);
    const passes = [];
    for (let i = 0; i < n; i++) {
      const deps = [];
      for (let j = 0; j < i; j++) {
        if (rng() < 0.22) {
          deps.push(`N_${String(j).padStart(2, '0')}`);
          if (rng() < 0.2) deps.push(`N_${String(j).padStart(2, '0')}`); // duplicate edge
        }
      }
      const mode = Math.floor(rng() * 5);
      const pass = { id: `N_${String(i).padStart(2, '0')}`, dependsOn: deps };
      if (mode === 1) pass.order = Math.floor(rng() * 7) - 3;
      else if (mode === 2) pass.order = 0;
      else if (mode === 3) pass.order = i;
      else if (mode === 4) pass.order = n - i;
      passes.push(pass);
    }
    // Shuffle input order deterministically
    for (let i = passes.length - 1; i > 0; i--) {
      const k = Math.floor(rng() * (i + 1));
      const tmp = passes[i];
      passes[i] = passes[k];
      passes[k] = tmp;
    }
    assertBothMatchRef(passes, `fuzz-trial-${trial}`, { checkOrder: false });
  }
});

test('F5-746: binary min-heap boundary cases (sizes 1, 2, 3, even/odd, duplicate & alternating priorities)', () => {
  const sizes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 16, 17, 31, 32, 63, 64, 65];
  for (const size of sizes) {
    const asc = Array.from({ length: size }, (_, i) => ({ id: `P_${String(i).padStart(3, '0')}`, order: i, dependsOn: [] }));
    const desc = Array.from({ length: size }, (_, i) => ({ id: `P_${String(i).padStart(3, '0')}`, order: size - i, dependsOn: [] }));
    const dup = Array.from({ length: size }, (_, i) => ({ id: `P_${String(size - 1 - i).padStart(3, '0')}`, order: 7, dependsOn: [] }));
    const alt = Array.from({ length: size }, (_, i) => ({
      id: `P_${String(i).padStart(3, '0')}`,
      order: i % 2 === 0 ? -100 : 100,
      dependsOn: [],
    }));
    const twoTier = Array.from({ length: size }, (_, i) => ({
      id: `P_${String(i).padStart(3, '0')}`,
      order: i % 3 === 0 ? 1 : 2,
      dependsOn: [],
    }));
    assertBothMatchRef(asc, `heap-asc-${size}`, { checkOrder: true });
    assertBothMatchRef(desc, `heap-desc-${size}`, { checkOrder: true });
    assertBothMatchRef(dup, `heap-dup-${size}`, { checkOrder: true });
    assertBothMatchRef(alt, `heap-alt-${size}`, { checkOrder: true });
    assertBothMatchRef(twoTier, `heap-two-tier-${size}`, { checkOrder: true });
  }

  // All 6 permutations of a 3-node root set (exercises every sift-up/sift-down branch)
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const perm of perms) {
    const passes = perm.map((v) => ({ id: `X_${v}`, order: v, dependsOn: [] }));
    assertBothMatchRef(passes, `perm3-${perm.join('')}`, { checkOrder: true });
  }
});

test('F5-746: cycle detection covers self-loop, 2-node, multi-node, valid-prefix-to-cycle, and duplicate edges', () => {
  // Self-loop emits self-dependency and marks ok=false
  const selfLoop = [{ id: 'S', order: 1, dependsOn: ['S'] }];
  for (const res of [rgV3.validateGraphV3(selfLoop), rgV4.validateGraphV4(selfLoop)]) {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'self-dependency' && e.passId === 'S'));
  }

  // 2-node cycle
  const cycle2 = [
    { id: 'A', order: 1, dependsOn: ['B'] },
    { id: 'B', order: 2, dependsOn: ['A'] },
  ];
  for (const res of [rgV3.validateGraphV3(cycle2, { checkOrder: false }), rgV4.validateGraphV4(cycle2, { checkOrder: false })]) {
    assert.equal(res.ok, false);
    const err = res.errors.find((e) => e.code === 'cycle-detected');
    assert.ok(err);
    assert.deepEqual([...err.cycleNodes].sort(), ['A', 'B']);
    assert.deepEqual(res.topologicalOrder, []);
  }

  // 6-node cycle reachable from a valid prefix
  const prefixToCycle = [
    { id: 'root', order: 0, dependsOn: [] },
    { id: 'pre1', order: 1, dependsOn: ['root'] },
    { id: 'pre2', order: 2, dependsOn: ['pre1'] },
    { id: 'c0', order: 3, dependsOn: ['pre2', 'c5'] },
    { id: 'c1', order: 4, dependsOn: ['c0'] },
    { id: 'c2', order: 5, dependsOn: ['c1'] },
    { id: 'c3', order: 6, dependsOn: ['c2'] },
    { id: 'c4', order: 7, dependsOn: ['c3'] },
    { id: 'c5', order: 8, dependsOn: ['c4'] },
  ];
  for (const res of [rgV3.validateGraphV3(prefixToCycle, { checkOrder: false }), rgV4.validateGraphV4(prefixToCycle, { checkOrder: false })]) {
    assert.equal(res.ok, false);
    assert.deepEqual(res.topologicalOrder, ['root', 'pre1', 'pre2']);
    const err = res.errors.find((e) => e.code === 'cycle-detected');
    assert.ok(err);
    assert.deepEqual([...err.cycleNodes].sort(), ['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
  }

  // Duplicate edges in cycle and in valid DAG
  const dupCycle = [
    { id: 'X', order: 1, dependsOn: ['Y', 'Y', 'Y'] },
    { id: 'Y', order: 2, dependsOn: ['X', 'X'] },
  ];
  for (const res of [rgV3.validateGraphV3(dupCycle, { checkOrder: false }), rgV4.validateGraphV4(dupCycle, { checkOrder: false })]) {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'cycle-detected'));
    assert.equal(res.warnings.filter((w) => w.code === 'duplicate-dependency').length, 3);
  }

  const dupDag = [
    { id: 'A', order: 1, dependsOn: [] },
    { id: 'B', order: 2, dependsOn: ['A', 'A', 'A'] },
    { id: 'C', order: 3, dependsOn: ['B', 'B', 'A', 'A'] },
  ];
  for (const res of [rgV3.validateGraphV3(dupDag), rgV4.validateGraphV4(dupDag)]) {
    assert.equal(res.ok, true);
    assert.deepEqual(res.topologicalOrder, ['A', 'B', 'C']);
    assert.equal(res.warnings.filter((w) => w.code === 'duplicate-dependency').length, 4);
  }
});

test('F5-746: large DAG stress (2,500+ passes) stays valid and bounded in latency', () => {
  const N = 2600;
  // Layered diamond lattice: 650 layers x 4 passes
  const lattice = [];
  const layers = N / 4;
  for (let l = 0; l < layers; l++) {
    const base = l * 4;
    const prevJoin = l === 0 ? [] : [`L_${String(l - 1).padStart(4, '0')}_3`];
    lattice.push(
      { id: `L_${String(l).padStart(4, '0')}_0`, order: base, dependsOn: prevJoin },
      { id: `L_${String(l).padStart(4, '0')}_1`, order: base + 1, dependsOn: [`L_${String(l).padStart(4, '0')}_0`] },
      { id: `L_${String(l).padStart(4, '0')}_2`, order: base + 1, dependsOn: [`L_${String(l).padStart(4, '0')}_0`] },
      { id: `L_${String(l).padStart(4, '0')}_3`, order: base + 2, dependsOn: [`L_${String(l).padStart(4, '0')}_1`, `L_${String(l).padStart(4, '0')}_2`] },
    );
  }

  // Adversarial roots + low-order chain (previously triggered O(V^2 log V))
  const half = N / 2;
  const rootsAndChain = [];
  for (let i = 0; i < half; i++) {
    rootsAndChain.push({ id: `R_${String(i).padStart(4, '0')}`, order: 100000 + i, dependsOn: [] });
  }
  for (let i = 0; i < half; i++) {
    rootsAndChain.push({
      id: `C_${String(i).padStart(4, '0')}`,
      order: i,
      dependsOn: i === 0 ? [] : [`C_${String(i - 1).padStart(4, '0')}`],
    });
  }

  // Reverse-ordered wide roots
  const wideRev = Array.from({ length: N }, (_, i) => ({
    id: `W_${String(N - 1 - i).padStart(4, '0')}`,
    order: N - 1 - i,
    dependsOn: [],
  }));

  for (const [label, passes] of [['lattice', lattice], ['roots+chain', rootsAndChain], ['wide-rev', wideRev]]) {
    let t0 = performance.now();
    const r3 = rgV3.validateGraphV3(passes);
    const d3 = performance.now() - t0;
    t0 = performance.now();
    const r4 = rgV4.validateGraphV4(passes);
    const d4 = performance.now() - t0;

    assert.equal(r3.ok, true, `v3 ${label}`);
    assert.equal(r4.ok, true, `v4 ${label}`);
    assert.equal(r3.topologicalOrder.length, N);
    assert.deepEqual(r4.topologicalOrder, r3.topologicalOrder);
    assertValidTopoOrder(passes, r3.topologicalOrder, `v3 ${label}`);
    assert.ok(d3 < 500, `v3 ${label} N=${N} took ${d3.toFixed(1)} ms`);
    assert.ok(d4 < 500, `v4 ${label} N=${N} took ${d4.toFixed(1)} ms`);
  }
});

test('F5-746: sparse arrays, prototype pollution, NaN/Infinity weights & budgets, __proto__ keys, and frozen inputs', () => {
  // Sparse dependsOn under Array.prototype[0] pollution (v3/v4 parity)
  withProtoProp(Array.prototype, '0', { value: 'P1' }, () => {
    const sparseDeps = new Array(1);
    const passes = [
      { id: 'P1', order: 1, dependsOn: [] },
      { id: 'P2', order: 2, dependsOn: sparseDeps },
    ];
    for (const res of [rgV3.validateGraphV3(passes), rgV4.validateGraphV4(passes)]) {
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === 'missing-dependency'));
    }

    // Sparse stage_disjoint UBO match.passes must not match polluted Array.prototype[0]
    const sparseAllowed = new Array(1);
    const gDisjoint = {
      uboBindings: [{ binding: 20, blockName: 'Blk', layout: 'std140', sizeBytes: 16, aliasingMode: 'stage_disjoint', passes: sparseAllowed }],
      passes: [{ id: 'P1', order: 1, dependsOn: [], ubos: [20], uboBlocks: ['Blk'] }],
      vramBudgets: {},
    };
    for (const res of [rgV3.validateGraphV3(gDisjoint), rgV4.validateGraphV4(gDisjoint)]) {
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === 'ubo-stage-disjoint-violation'));
    }
  });

  // Sparse budget.targets under Array.prototype[0] pollution (v3/v4 parity)
  withProtoProp(Array.prototype, '0', { value: { name: 'polluted', tier: 'core', bytes: 16 } }, () => {
    const sparseTargets = new Array(1);
    const g3 = {
      hardwareLimits: rgV3.HARDWARE_LIMITS_V3,
      textureUnits: rgV3.TEXTURE_UNITS_V3,
      uboBindings: rgV3.UBO_BINDINGS_V3,
      passes: [],
      vramBudgets: {
        t: { width: 1, height: 1, coreHdrBytes: 16, optionalV2NextgenBytes: 0, optionalV3RtBytes: 0, optionalV3AssetBytes: 0, totalV3RtBytes: 16, totalFullV3Bytes: 16, targets: sparseTargets },
      },
    };
    const g4 = {
      hardwareLimits: rgV4.HARDWARE_LIMITS_V4,
      textureUnits: rgV4.TEXTURE_UNITS_V4,
      uboBindings: rgV4.UBO_BINDINGS_V4,
      passes: [],
      vramBudgets: {
        t: { width: 1, height: 1, coreHdrBytes: 16, optionalV2NextgenBytes: 0, optionalV3RtBytes: 0, optionalV3AssetBytes: 0, totalV3RtBytes: 16, totalFullV3Bytes: 16, optionalV4IblBytes: 0, totalFullV4Bytes: 16, targets: sparseTargets },
      },
    };
    for (const res of [rgV3.validateGraphV3(g3), rgV4.validateGraphV4(g4)]) {
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === 'invalid-vram-target'));
      assert.ok(res.errors.some((e) => e.code === 'vram-sum-mismatch' && e.field === 'coreHdrBytes'));
    }
  });

  // Sparse top-level passes array must not materialize polluted Array.prototype[0]
  withProtoProp(Array.prototype, '0', { value: { id: 'POLLUTED', order: 1, dependsOn: [] } }, () => {
    const sparsePasses = new Array(1);
    for (const res of [rgV3.validateGraphV3(sparsePasses), rgV4.validateGraphV4(sparsePasses)]) {
      assert.equal(res.ok, false);
      assert.deepEqual(res.topologicalOrder, []);
      assert.ok(res.errors.some((e) => e.code === 'invalid-pass'));
    }
  });

  // Sparse textureUnits, uboBindings, pass.ubos/textures/samplers must ignore polluted Array.prototype[0]
  withProtoProp(Array.prototype, '0', { value: 99 }, () => {
    const sparseTex = new Array(1);
    const sparseUbo = new Array(1);
    const sparseSamp = new Array(1);
    const pass = [{ id: 'P1', order: 1, dependsOn: [], ubos: sparseUbo, textures: sparseTex, samplers: sparseSamp }];
    for (const res of [rgV3.validateGraphV3(pass), rgV4.validateGraphV4(pass)]) {
      assert.equal(res.ok, false);
      for (const e of res.errors) {
        assert.notEqual(e.unit, 99);
        assert.notEqual(e.binding, 99);
      }
    }
  });

  // Sparse slotDef.samplerTypes must not allow polluted Array.prototype[1] to silence sampler-type-conflict
  withProtoProp(Array.prototype, '1', { value: 'samplerCube' }, () => {
    const st = new Array(2);
    st[0] = 'sampler2D';
    const g = {
      textureUnits: [{ unit: 0, scope: 'pass_local', canonicalResource: 'r0', samplerTypes: st }],
      passes: [{ id: 'P1', order: 1, inputs: { 0: { resource: 'r0', samplerType: 'samplerCube' } } }],
      vramBudgets: {},
    };
    for (const res of [rgV3.validateGraphV3(g), rgV4.validateGraphV4(g)]) {
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));
      assert.ok(res.errors.some((e) => e.code === 'sampler-type-conflict'));
    }
  });

  // Inherited Object.prototype properties are ignored
  withProtoProp(Object.prototype, 'order', { value: 999 }, () => {
    withProtoProp(Object.prototype, 'dependsOn', { value: ['NONEXISTENT'] }, () => {
      const passes = [
        { id: 'B' },
        { id: 'A' },
      ];
      const res3 = rgV3.validateGraphV3(passes);
      const res4 = rgV4.validateGraphV4(passes);
      assert.equal(res3.ok, true);
      assert.equal(res4.ok, true);
      assert.deepEqual(res3.topologicalOrder, ['A', 'B']);
      assert.deepEqual(res4.topologicalOrder, ['A', 'B']);
    });
  });

  // __proto__ own property in vramBudgets + getVramBudget lookups
  assert.equal(rgV3.getVramBudgetV3('__proto__'), null);
  assert.equal(rgV3.getVramBudgetV3('constructor'), null);
  assert.equal(rgV3.getVramBudgetV3('toString'), null);
  assert.equal(rgV4.getVramBudgetV4('__proto__'), null);
  assert.equal(rgV4.getVramBudgetV4('constructor'), null);
  assert.equal(rgV4.getVramBudgetV4('toString'), null);

  const protoVram = JSON.parse(
    '{"__proto__":{"width":1,"height":1,"coreHdrBytes":0,"optionalV2NextgenBytes":0,"optionalV3RtBytes":0,"optionalV3AssetBytes":0,"totalV3RtBytes":0,"totalFullV3Bytes":0,"optionalV4IblBytes":0,"totalFullV4Bytes":0,"targets":[]}}',
  );
  assert.equal(rgV3.validateGraphV3({ passes: [], vramBudgets: protoVram }).ok, true);
  assert.equal(rgV4.validateGraphV4({ passes: [], vramBudgets: protoVram }).ok, true);

  // NaN / Infinity / -Infinity / -0 / float / unsafe integer orders, UBO sizes, and VRAM budgets
  const weirdOrder = [
    { id: 'A', order: NaN, dependsOn: [] },
    { id: 'B', order: Infinity, dependsOn: [] },
    { id: 'C', order: -Infinity, dependsOn: [] },
    { id: 'D', order: -0, dependsOn: [] },
    { id: 'E', order: 0, dependsOn: [] },
    { id: 'F', order: 1.5, dependsOn: [] },
    { id: 'G', order: -1.5, dependsOn: [] },
    { id: 'H', order: Number.MAX_SAFE_INTEGER + 10, dependsOn: [] },
  ];
  const wo = assertBothMatchRef(weirdOrder, 'weird-order', { checkOrder: false });
  assert.equal(wo.r3.errors.filter((e) => e.code === 'invalid-pass-order').length, 6);
  assert.equal(wo.r4.errors.filter((e) => e.code === 'invalid-pass-order').length, 6);

  const badBudget = {
    bad: {
      width: NaN,
      height: Infinity,
      coreHdrBytes: NaN,
      optionalV2NextgenBytes: 0,
      optionalV3RtBytes: 0,
      optionalV3AssetBytes: 0,
      totalV3RtBytes: Infinity,
      totalFullV3Bytes: -Infinity,
      optionalV4IblBytes: 0,
      totalFullV4Bytes: NaN,
      targets: [
        { name: 't1', tier: 'core', bytes: NaN },
        { name: 't2', tier: 'core', bytes: Infinity },
        { name: 't3', tier: 'core', bytes: Number.MAX_SAFE_INTEGER },
        { name: 't4', tier: 'core', bytes: 1 },
      ],
    },
  };
  for (const res of [rgV3.validateGraphV3({ passes: [], vramBudgets: badBudget }), rgV4.validateGraphV4({ passes: [], vramBudgets: badBudget })]) {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'invalid-vram-dimensions'));
    assert.ok(res.errors.some((e) => e.code === 'invalid-vram-target'));
    assert.ok(res.errors.some((e) => e.code === 'vram-sum-overflow'));
  }

  // Deeply frozen graph + null-prototype pass objects must succeed without mutation
  const nullPass = Object.create(null);
  nullPass.id = 'NP_1';
  nullPass.order = 1;
  nullPass.dependsOn = [];
  const frozenGraph = deepFreeze({
    hardwareLimits: { maxTextureImageUnitsGuaranteed: 16, maxUboBindingsWebgl2Min: 24, es3LayoutBindingQualifiersAllowed: false },
    textureUnits: rgV3.TEXTURE_UNITS_V3.map((x) => ({ ...x, samplerTypes: [...x.samplerTypes] })),
    uboBindings: rgV3.UBO_BINDINGS_V3.map((x) => ({ ...x, passes: Array.isArray(x.passes) ? [...x.passes] : x.passes })),
    passes: [
      nullPass,
      { id: 'NP_2', order: 2, dependsOn: ['NP_1'], inputs: {}, ubos: [] },
    ],
    vramBudgets: {},
  });
  const f3 = rgV3.validateGraphV3(frozenGraph);
  const f4 = rgV4.validateGraphV4(frozenGraph);
  assert.equal(f3.ok, true);
  assert.equal(f4.ok, true);
  assert.deepEqual(f3.topologicalOrder, ['NP_1', 'NP_2']);
  assert.deepEqual(f4.topologicalOrder, ['NP_1', 'NP_2']);
});
