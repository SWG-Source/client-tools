import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import * as audio from '../public/native/audio-zones.mjs';
import * as bootMod from '../public/native/boot.mjs';
import * as cull from '../public/native/frustum-hiz-cull.mjs';
import * as haptics from '../public/native/haptics.mjs';
import * as rgSlots from '../public/native/render-graph-slots.mjs';
import * as rgV3 from '../public/native/render-graph-v3.mjs';
import * as rgV4 from '../public/native/render-graph-v4.mjs';
import * as shots from '../public/native/screenshots.mjs';
import * as stock from '../public/native/stock.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function referenceTopoSort(passes) {
  const byId = new Map(passes.map((p) => [p.id, p]));
  const indeg = new Map(passes.map((p) => [p.id, 0]));
  const deps = new Map(passes.map((p) => [p.id, []]));
  for (const p of passes) {
    for (const d of new Set(p.dependsOn ?? [])) {
      deps.get(d).push(p.id);
      indeg.set(p.id, indeg.get(p.id) + 1);
    }
  }
  const orderOf = (id) => {
    const p = byId.get(id);
    const o = p && Object.hasOwn(p, 'order') ? p.order : undefined;
    return typeof o === 'number' && Number.isFinite(o) ? o : 0;
  };
  const q = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const sortQ = () => q.sort((a, b) => {
    const oa = orderOf(a);
    const ob = orderOf(b);
    return oa < ob ? -1 : oa > ob ? 1 : a.localeCompare(b);
  });
  sortQ();
  const out = [];
  while (q.length > 0) {
    const cur = q.shift();
    out.push(cur);
    let pushed = false;
    for (const nxt of deps.get(cur)) {
      const nd = indeg.get(nxt) - 1;
      indeg.set(nxt, nd);
      if (nd === 0) {
        q.push(nxt);
        pushed = true;
      }
    }
    if (pushed) sortQ();
  }
  return out;
}

function makeRootsAndChain(n) {
  const half = Math.floor(n / 2);
  const out = [];
  for (let i = 0; i < half; i++) {
    out.push({
      id: `R_${String(i).padStart(5, '0')}`,
      order: 100000 + i,
      dependsOn: [],
      inputs: {},
      ubos: [],
    });
  }
  for (let i = 0; i < half; i++) {
    out.push({
      id: `C_${String(i).padStart(5, '0')}`,
      order: i,
      dependsOn: i === 0 ? [] : [`C_${String(i - 1).padStart(5, '0')}`],
      inputs: {},
      ubos: [],
    });
  }
  return out;
}

function makeWideRoots(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `P_${String(n - i).padStart(5, '0')}`,
    order: n - i,
    dependsOn: [],
    inputs: {},
    ubos: [],
  }));
}

function makeMockDoc() {
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    return {
      id,
      textContent: '',
      hidden: false,
      disabled: false,
      returnValue: '',
      onclick: null,
      classList: {
        toggle: (name, force) => {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
        contains: (name) => classes.has(name),
      },
      focus: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  };
  for (const id of ['status', 'canvas', 'draw']) {
    elements.set(id, makeEl(id));
  }
  return {
    title: 'SWG native client',
    location: { hash: '' },
    getElementById: (id) => elements.get(id) ?? null,
    _elements: elements,
  };
}

test('F5-724: render-graph v3/v4 binary min-heap matches reference Kahn order and scales near-linearly', () => {
  const builtInV3 = rgV3.validateGraphV3();
  const builtInV4 = rgV4.validateGraphV4();
  assert.equal(builtInV3.ok, true);
  assert.equal(builtInV4.ok, true);
  assert.deepEqual(builtInV3.topologicalOrder, referenceTopoSort(rgV3.RENDER_GRAPH_V3_PASSES));
  assert.deepEqual(builtInV4.topologicalOrder, referenceTopoSort(rgV4.RENDER_GRAPH_V4_PASSES));

  // Locked v2 render-graph-slots.mjs remains healthy (read-only verification).
  assert.equal(rgSlots.RENDER_GRAPH_PASSES.length, 16);
  for (const pass of rgSlots.RENDER_GRAPH_PASSES) {
    assert.equal(rgSlots.validatePassBindings(pass).ok, true);
  }

  // Deterministic random DAGs with tied, negative, and missing orders.
  const rng = mulberry32(0x5f724);
  for (let trial = 0; trial < 20; trial++) {
    const count = 40 + Math.floor(rng() * 30);
    const passes = [];
    for (let i = 0; i < count; i++) {
      const deps = [];
      for (let j = 0; j < i; j++) {
        if (rng() < 0.18) deps.push(`N_${String(j).padStart(3, '0')}`);
      }
      const mode = Math.floor(rng() * 4);
      const pass = {
        id: `N_${String(i).padStart(3, '0')}`,
        dependsOn: deps,
        inputs: {},
        ubos: [],
      };
      if (mode !== 0) pass.order = mode === 1 ? Math.floor(rng() * 5) - 2 : i;
      passes.push(pass);
    }
    const expected = referenceTopoSort(passes);
    const opts = { checkOrder: false };
    assert.deepEqual(rgV3.validateGraphV3(passes, opts).topologicalOrder, expected);
    assert.deepEqual(rgV4.validateGraphV4(passes, opts).topologicalOrder, expected);
  }

  // Cycle detection still reports all nodes remaining in the cycle.
  const cycle = [
    { id: 'A', order: 1, dependsOn: ['C'], inputs: {}, ubos: [] },
    { id: 'B', order: 2, dependsOn: ['A'], inputs: {}, ubos: [] },
    { id: 'C', order: 3, dependsOn: ['B'], inputs: {}, ubos: [] },
  ];
  for (const res of [rgV3.validateGraphV3(cycle, { checkOrder: false }), rgV4.validateGraphV4(cycle, { checkOrder: false })]) {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'cycle-detected'));
  }

  // Adversarial scaling: previously O(V^2 log V) (~132-186 ms at N=4000, ~562-835 ms at N=8000).
  const alt = makeRootsAndChain(4000);
  const roots = makeWideRoots(4000);
  let t0 = performance.now();
  const rV3Alt = rgV3.validateGraphV3(alt);
  const dV3Alt = performance.now() - t0;
  t0 = performance.now();
  const rV4Alt = rgV4.validateGraphV4(alt);
  const dV4Alt = performance.now() - t0;
  t0 = performance.now();
  const rV3Roots = rgV3.validateGraphV3(roots);
  const dV3Roots = performance.now() - t0;

  assert.equal(rV3Alt.ok, true);
  assert.equal(rV3Alt.topologicalOrder.length, 4000);
  assert.equal(rV4Alt.ok, true);
  assert.equal(rV4Alt.topologicalOrder.length, 4000);
  assert.equal(rV3Roots.ok, true);
  assert.equal(rV3Roots.topologicalOrder.length, 4000);
  assert.ok(dV3Alt < 250, `v3 roots+chain N=4000 took ${dV3Alt.toFixed(1)} ms`);
  assert.ok(dV4Alt < 250, `v4 roots+chain N=4000 took ${dV4Alt.toFixed(1)} ms`);
  assert.ok(dV3Roots < 250, `v3 roots N=4000 took ${dV3Roots.toFixed(1)} ms`);
});

test('F5-724: render-graph-v3 rejects sparse samplerTypes and resists prototype pollution', () => {
  const sparseSampler = [];
  sparseSampler[0] = 'sampler2D';
  sparseSampler[2] = 'sampler2D';
  const graph = {
    hardwareLimits: rgV3.HARDWARE_LIMITS_V3,
    textureUnits: Array.from({ length: 16 }, (_, i) => ({
      unit: i,
      scope: i < 8 ? 'pass_local' : 'global_bus',
      canonicalResource: `res_${i}`,
      samplerTypes: i === 0 ? sparseSampler : ['sampler2D'],
    })),
    uboBindings: [],
    passes: [],
    vramBudgets: {},
  };
  const sparseRes = rgV3.validateGraphV3(graph);
  assert.equal(sparseRes.ok, false);
  assert.ok(sparseRes.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));

  const origArr0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
  const origOrder = Object.getOwnPropertyDescriptor(Object.prototype, 'order');
  try {
    Object.defineProperty(Array.prototype, '0', { value: 'WrongBlock', writable: true, configurable: true });
    Object.defineProperty(Object.prototype, 'order', { value: 99, writable: true, configurable: true });
    const sparseUbo = new Array(1);
    const passes = [
      { id: 'P1', dependsOn: [], inputs: {}, ubos: [0], uboBlocks: sparseUbo },
      { id: 'P2', dependsOn: ['P1'], inputs: {}, ubos: [] },
    ];
    const res = rgV3.validateGraphV3(passes);
    assert.equal(res.ok, true);
    assert.deepEqual(res.topologicalOrder, ['P1', 'P2']);
  } finally {
    if (origArr0) Object.defineProperty(Array.prototype, '0', origArr0);
    else delete Array.prototype[0];
    if (origOrder) Object.defineProperty(Object.prototype, 'order', origOrder);
    else delete Object.prototype.order;
  }
});

test('F5-724: stock.mjs has zero stateful regexes and stays linear on adversarial inputs', () => {
  const src = readFileSync(`${REPO_ROOT}/public/native/stock.mjs`, 'utf8');
  assert.equal(/\bnew\s+RegExp\b/.test(src), false, 'stock.mjs should not construct dynamic RegExp');
  const regexRe = /\/(?:\\.|\[(?:\\.|[^\]])*\]|[^/\n*])[^/\n]*\/([gimsuvy]*)/g;
  const stateful = [];
  for (const m of src.matchAll(regexRe)) {
    if (/[gy]/.test(m[1])) stateful.push(m[0]);
  }
  assert.deepEqual(stateful, [], `stock.mjs must have zero /g or /y regexes, found: ${stateful.join(', ')}`);

  const l1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
  const dirty = l1('[UnknownGroup]\nsearchPath=foo\n');
  assert.equal(stock.mapStockRestore('client.cfg\u200b.\xef\xbb\xbf.\xc2\xa0.\xe2\x80\x8b.', dirty).length, 0);
  // Leading dot is not a trailing-dot alias for client.cfg.
  assert.deepEqual(stock.mapStockRestore('\u200b.\xef\xbb\xbf.client.cfg.\u200b.', dirty), dirty);

  const probes = [
    () => stock.mapStockRestore('client.cfg' + '.\u200b'.repeat(50_000), l1('x=1\n')),
    () => stock.mapStockRestore('client.cfg' + '\xe2\x80\x8b.'.repeat(50_000), l1('x=1\n')),
    () => stock.filterStockConfig('client.cfg', 'a="' + '\\"'.repeat(20_000) + '"\n'),
    () => stock.filterStockConfig('client.cfg', 'a="' + '\u200b\\"'.repeat(15_000) + '"\n'),
    () => stock.filterStockConfig('client.cfg', 'a="x"' + ' '.repeat(100_000) + '&\n'),
    () => stock.filterStockConfig('client.cfg', '//' + '\u200b'.repeat(100_000) + '[UnknownGroup]\n'),
    () => stock.filterStockConfig('client.cfg', 'searchPath' + '.\u200b'.repeat(50_000) + '=1\n'),
    () => stock.filterStockConfig('client.cfg', '.include "options.cfg"' + ' '.repeat(100_000) + '#x\n'),
    () => stock.filterStockConfig('client.cfg', 'a=1\r\n'.repeat(25_000)),
    () => stock.stockLines('\u200b'.repeat(50_000) + 'x' + '\u200b'.repeat(50_000)),
  ];
  const t0 = performance.now();
  for (const run of probes) run();
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `stock.mjs adversarial batch took ${elapsed.toFixed(1)} ms`);
});

test('F5-724: boot.mjs preserves silent superseded null return and fast max-catalog binding', async (t) => {
  const prevIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const prevTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
  t.after(() => {
    if (prevIso) Object.defineProperty(globalThis, 'crossOriginIsolated', prevIso);
    else delete globalThis.crossOriginIsolated;
    if (prevTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', prevTelemetry);
    else delete globalThis.__swgBootTelemetry;
  });

  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) {
      await firstGate;
      return new Response(JSON.stringify({ ready: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ready: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const doc1 = makeMockDoc();
  const doc2 = makeMockDoc();
  const p1 = bootMod.boot(doc1);
  const p2 = bootMod.boot(doc2);
  await assert.rejects(p2, /Choose a game folder/);
  const statusAfterSecond = doc2._elements.get('status').textContent;
  const telemetryAfterSecond = globalThis.__swgBootTelemetry;

  releaseFirst();
  const r1 = await p1;
  assert.equal(r1, null, 'superseded boot() must silently return null');
  assert.equal(doc2._elements.get('status').textContent, statusAfterSecond);
  assert.deepEqual(globalThis.__swgBootTelemetry, telemetryAfterSecond);

  // A full catalog of 512 archives and the retail lighting file frees its staging buffer.
  let freed = 0;
  let added = 0;
  const mockMod = {
    HEAPU8: new Uint8Array(4096),
    _malloc: () => 16,
    _free: () => { freed++; },
    _swg_archive_count: () => 0,
    _swg_archive_add: () => { added++; return 1; },
    _swg_archive_seal: () => added,
  };
  const catalog = {
    version: 1,
    edition: 'source',
    files: Array.from({ length: 512 }, (_, i) => ({
      name: `arc_${String(i).padStart(3, '0')}.tre`,
      id: i.toString(16).padStart(32, '0'),
      bytes: 1024,
      priority: i < 100 ? i : null,
    })),
    playerFiles: [{ name: 'defaultLights.iff', id: 'f'.repeat(32), bytes: 24 }],
  };
  const t0 = performance.now();
  const mounts = bootMod.bindArchives(mockMod, catalog);
  const dt = performance.now() - t0;
  assert.equal(mounts.length, 100);
  assert.equal(added, 513);
  assert.equal(freed, 1);
  assert.ok(dt < 500, `bindArchives max catalog took ${dt.toFixed(1)} ms`);

  // Adversarial screenSnapshot stays safe.
  assert.equal(
    bootMod.screenSnapshot({
      get swgScreen() { throw new Error('boom'); },
    }),
    null,
  );
});

test('F5-724: audio-zones, frustum-hiz-cull, haptics, pbr-profile, and screenshots stay fast under adversarial inputs', () => {
  const t0 = performance.now();

  // audio-zones
  assert.equal(audio.normalizeTextureBasename('\\/'.repeat(50_000) + 'Sand.dds'), 'sand');
  assert.equal(audio.normalizeTextureBasename('.'.repeat(50_000) + 'dds').length, 49_999);
  const fm = {
    match_priority: Array.from({ length: 100 }, (_, i) => `cls${i}`),
    fallback_surface: 'cls0',
    surface_classes: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`cls${i}`, {
      acoustic_class: `cls${i}`,
      swg_sample_token: 'tok',
      steam_audio_material: 'mat',
      swg_sample_wav_count: 4,
      exclude_substrings: ['ex_a'],
      texture_prefixes: [`p${i}_`],
      token_patterns: [`_t${i}_`],
      acoustic_material: { pitch_jitter: 0.05, impact_gain: 1.0, lowpass_hz: 12000 },
    }])),
    prefix_lookup: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`pfx_${i}_`, `cls${i % 100}`])),
  };
  const footstep = audio.createFootstepResolver(fm);
  for (let i = 0; i < 2000; i++) {
    const step = footstep.sampleFootstep('cls0', () => 0.5, 1.0);
    assert.ok(step.volume >= 0 && step.volume <= 1);
  }

  // frustum-hiz-cull
  const hz = new cull.HiZPyramid(513, 257, new Float32Array(513 * 257).fill(0.5));
  assert.equal(hz.queryMaxDepth(0, 0, 1, 1).depth, 0.5);
  const vp = cull.mat4Create();
  cull.mat4PerspectiveGL(vp, Math.PI / 3, 16 / 9, 0.1, 10000);
  const objs = Array.from({ length: 2000 }, (_, i) => ({
    id: i,
    cx: (i % 50) - 25,
    cy: 0,
    cz: -10 - (i / 50),
    radius: 1,
  }));
  const batch = cull.cullSceneBatch(objs, { pos: [0, 0, 0], viewProj: vp, near: 0.1, far: 10000 });
  assert.equal(batch.sortKeys.length, batch.visible.length);
  assert.equal(typeof cull.makeSortKey({ shaderId: '1'.repeat(50_000) }), 'bigint');

  // haptics
  let stops = 0;
  let ctrl;
  const pad = {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect: () => {
        if (stops === 0) {
          stops++;
          ctrl.stopAll();
        }
        return Promise.resolve();
      },
      reset: () => Promise.resolve(),
    },
  };
  const fakePads = new Proxy({ 0: pad }, { get: (target, key) => (key === 'length' ? 1e9 : target[key]) });
  ctrl = haptics.createHapticsController({ getGamepads: () => fakePads });
  for (let i = 0; i < 1000; i++) ctrl.rumble(undefined, 0.5, 0.5, 100);
  assert.equal(ctrl.stopAll().stopped, 1);

  const sidecar = {
    families: { default_dielectric: { roughness: 0.68, metallic: 0, F0: 0.04, blendModeHint: 'opaque' } },
    curated_overrides: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`ovr_${i}_k`, { family: 'default_dielectric', roughness: 0.4 }])),
    pattern_rules: Array.from({ length: 100 }, (_, i) => ({ priority: i, family: 'default_dielectric', regex: `pat_${i}_[a-z]+` })),
    pixel_program_rules: Array.from({ length: 50 }, (_, i) => ({ contains: `ps_rule_${i}`, roughness_delta: 0.01 })),
  };
  const pp = 'x'.repeat(50_000);

  // screenshots
  assert.equal(shots.sanitizeDownloadName('a' + '._-'.repeat(50_000) + '.tga'), 'a.tga');
  assert.equal(shots.sanitizeDownloadName('.'.repeat(50_000) + 'a' + '.'.repeat(50_000) + '.tga'), 'a.tga');
  assert.equal(shots.sanitizeDownloadName('a' + '\\'.repeat(50_000) + 'b.tga'), 'b.tga');
  assert.equal(shots.isScreenshotPath('/swg/screenshots/' + 'a'.repeat(50_000) + '.tga'), false);
  assert.equal(shots.screenshotMimeType('/swg/screenshots/' + 'a'.repeat(50_000) + '.tga'), null);

  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1500, `combined adversarial audit took ${elapsed.toFixed(1)} ms`);
});
