import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HARDWARE_LIMITS_V4,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  TEXTURE_UNITS_V4,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  VRAM_BUDGETS_V4,
  getVramBudgetV4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

const VALID_OPTS = Object.freeze({ checkOrder: true, strictReservedUbos: false, validateVram: true });
const PRESET_KEYS = Object.freeze(['1080p', '1440p', '4k']);
const TIER_TO_FIELD = Object.freeze({
  core: 'coreHdrBytes',
  optional: 'optionalV2NextgenBytes',
  optional_v3: 'optionalV3RtBytes',
  optional_v3_asset: 'optionalV3AssetBytes',
  optional_v4_ibl_asset: 'optionalV4IblBytes',
});
const VRAM_SUMMARY_FIELDS = Object.freeze([
  'coreHdrBytes',
  'optionalV2NextgenBytes',
  'optionalV3RtBytes',
  'optionalV3AssetBytes',
  'totalV3RtBytes',
  'totalFullV3Bytes',
  'optionalV4IblBytes',
  'totalFullV4Bytes',
]);

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneValue(v);
    }
    return out;
  }
  return value;
}

function cloneGraph() {
  return {
    hardwareLimits: cloneValue(HARDWARE_LIMITS_V4),
    textureUnits: cloneValue(TEXTURE_UNITS_V4),
    uboBindings: cloneValue(UBO_BINDINGS_V4),
    passes: cloneValue(RENDER_GRAPH_V4_PASSES),
    vramBudgets: cloneValue(VRAM_BUDGETS_V4),
  };
}

function makeRawSnakeGraph() {
  return {
    hardware_limits: {
      max_texture_image_units_guaranteed: HARDWARE_LIMITS_V4.maxTextureImageUnitsGuaranteed,
      max_ubo_bindings_webgl2_min: HARDWARE_LIMITS_V4.maxUboBindingsWebgl2Min,
      es3_layout_binding_qualifiers_allowed: HARDWARE_LIMITS_V4.es3LayoutBindingQualifiersAllowed,
    },
    texture_unit_map_0_15: TEXTURE_UNITS_V4.map((t) => ({
      unit: t.unit,
      scope: t.scope,
      canonical_resource: t.canonicalResource,
      sampler_types: [...t.samplerTypes],
    })),
    ubo_binding_map_0_23: UBO_BINDINGS_V4.map((u) => ({
      binding: u.binding,
      block_name: u.blockName,
      owner_module: u.ownerModule,
      status: u.status,
      aliasing_mode: u.aliasingMode,
      layout: u.layout,
      size_bytes: u.sizeBytes,
      vec4_slots: u.vec4Slots,
      ...(u.passes ? { passes: [...u.passes] } : {}),
    })),
    render_graph_dag: RENDER_GRAPH_V4_PASSES.map((p) => ({
      id: p.id,
      order: p.order,
      optional: p.optional,
      modules: [...p.modules],
      depends_on: [...p.dependsOn],
      inputs: { ...p.inputs },
      outputs: [...p.outputs],
      ubos: [...p.ubos],
      ubo_blocks: [...p.uboBlocks],
    })),
    vram_budgets: Object.fromEntries(
      PRESET_KEYS.map((preset) => {
        const b = VRAM_BUDGETS_V4[preset];
        return [
          preset,
          {
            width: b.width,
            height: b.height,
            core_hdr_bytes: b.coreHdrBytes,
            optional_v2_nextgen_bytes: b.optionalV2NextgenBytes,
            optional_v3_rt_bytes: b.optionalV3RtBytes,
            optional_v3_asset_bytes: b.optionalV3AssetBytes,
            total_v3_rt_bytes: b.totalV3RtBytes,
            total_full_v3_bytes: b.totalFullV3Bytes,
            optional_v4_ibl_bytes: b.optionalV4IblBytes,
            total_full_v4_bytes: b.totalFullV4Bytes,
            targets: cloneValue(b.targets),
          },
        ];
      }),
    ),
  };
}

function makePrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function shuffle(items, rng) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function flipFirstChar(str) {
  const code = str.charCodeAt(0) ^ 1;
  return String.fromCharCode(code) + str.slice(1);
}

function assertValidResultShape(res, label) {
  assert.equal(typeof res, 'object', `${label}: result must be object`);
  assert.ok(res !== null, `${label}: result must not be null`);
  assert.equal(typeof res.ok, 'boolean', `${label}: ok must be boolean`);
  assert.ok(Array.isArray(res.errors), `${label}: errors must be array`);
  assert.ok(Array.isArray(res.warnings), `${label}: warnings must be array`);
  assert.ok(Array.isArray(res.topologicalOrder), `${label}: topologicalOrder must be array`);
  assert.equal(res.ok, res.errors.length === 0, `${label}: ok must match errors.length === 0`);
  for (const e of res.errors) {
    assert.equal(typeof e.code, 'string', `${label}: error.code must be string`);
    assert.ok(e.code.length > 0, `${label}: error.code must be non-empty`);
    assert.equal(typeof e.message, 'string', `${label}: error.message must be string`);
  }
  for (const w of res.warnings) {
    assert.equal(typeof w.code, 'string', `${label}: warning.code must be string`);
    assert.ok(w.code.length > 0, `${label}: warning.code must be non-empty`);
    assert.equal(typeof w.message, 'string', `${label}: warning.message must be string`);
  }
  assert.equal(typeof res.stats, 'object', `${label}: stats must be object`);
  for (const k of [
    'passCount',
    'textureUnitCount',
    'uboEntryCount',
    'activeUboBlocks',
    'reservedUboBlocks',
    'vramPresetCount',
  ]) {
    assert.ok(Number.isInteger(res.stats[k]) && res.stats[k] >= 0, `${label}: stats.${k} invalid`);
  }
}

function snapshotObjectProto() {
  return {
    names: Object.getOwnPropertyNames(Object.prototype).sort(),
    symbols: Object.getOwnPropertySymbols(Object.prototype),
  };
}

function assertObjectProtoClean(before, label) {
  const after = snapshotObjectProto();
  assert.deepEqual(after.names, before.names, `${label}: Object.prototype names mutated`);
  assert.deepEqual(after.symbols, before.symbols, `${label}: Object.prototype symbols mutated`);
  assert.equal(({}).polluted, undefined, `${label}: polluted leaked onto Object.prototype`);
  assert.equal(({}).isAdmin, undefined, `${label}: isAdmin leaked onto Object.prototype`);
}

function hasError(res, predicate) {
  return res.errors.some(predicate);
}

function hasWarning(res, predicate) {
  return res.warnings.some(predicate);
}

test('single-field mutations across ALL 23 passes (id, order, dependsOn, inputs, ubos/uboBlocks)', () => {
  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);

  const dependentsById = new Map(RENDER_GRAPH_V4_PASSES.map((p) => [p.id, []]));
  for (const p of RENDER_GRAPH_V4_PASSES) {
    for (const d of p.dependsOn) dependentsById.get(d).push(p.id);
  }

  for (let i = 0; i < RENDER_GRAPH_V4_PASSES.length; i++) {
    const basePass = RENDER_GRAPH_V4_PASSES[i];
    const pid = basePass.id;

    // 1. Invalid id mutations
    for (const badId of ['', null, i]) {
      const g = cloneGraph();
      g.passes[i].id = badId;
      const res = validateGraphV4(g, VALID_OPTS);
      assertValidResultShape(res, `${pid}.id=${String(badId)}`);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'invalid-pass' && e.index === i), `${pid}.id=${String(badId)}`);
    }

    // 2. Duplicate pass id
    {
      const g = cloneGraph();
      const dup = cloneValue(basePass);
      dup.order = basePass.order + 100;
      g.passes.push(dup);
      const res = validateGraphV4(g, VALID_OPTS);
      assertValidResultShape(res, `${pid}.dup`);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'duplicate-pass-id' && e.passId === pid), `${pid}.dup`);
    }

    // 3. Single-bit id mutation breaks dependents and/or stage-disjoint UBO ownership
    {
      const g = cloneGraph();
      const mutatedId = flipFirstChar(pid);
      g.passes[i].id = mutatedId;
      const res = validateGraphV4(g, VALID_OPTS);
      assertValidResultShape(res, `${pid}.idBitFlip`);
      const deps = dependentsById.get(pid);
      const hasDisjointUbo = basePass.uboBlocks.some((name) => {
        const u = UBO_BINDINGS_V4.find((e) => e.blockName === name);
        return u && u.aliasingMode === 'stage_disjoint';
      });
      if (deps.length > 0 || hasDisjointUbo) {
        assert.equal(res.ok, false, `${pid}.idBitFlip must fail`);
      }
      if (deps.length > 0) {
        assert.ok(
          hasError(res, (e) => e.code === 'missing-dependency' && e.dependency === pid),
          `${pid}.idBitFlip should report missing-dependency for ${pid}`,
        );
      }
      if (hasDisjointUbo) {
        assert.ok(
          hasError(res, (e) => e.code === 'ubo-stage-disjoint-violation' && e.passId === mutatedId),
          `${pid}.idBitFlip should report ubo-stage-disjoint-violation`,
        );
      }
    }

    // 4. Self-dependency and missing dependency
    {
      const g = cloneGraph();
      g.passes[i].dependsOn.push(pid);
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'self-dependency' && e.passId === pid), `${pid}.selfDep`);
    }
    {
      const g = cloneGraph();
      g.passes[i].dependsOn.push('P99_Ghost_Pass');
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'missing-dependency' && e.passId === pid && e.dependency === 'P99_Ghost_Pass'),
        `${pid}.missingDep`,
      );
    }

    // 5. Non-array dependsOn (note: null/undefined coerce to [])
    for (const badDeps of ['P01_CSM_ShadowAtlas', 42, {}]) {
      const g = cloneGraph();
      g.passes[i].dependsOn = badDeps;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'invalid-depends-on' && e.passId === pid), `${pid}.badDeps`);
    }

    // 6. Duplicate dependency warning, order boundary violations, and real reverse-edge cycle
    if (basePass.dependsOn.length > 0) {
      const depId = basePass.dependsOn[0];
      const depOrder = RENDER_GRAPH_V4_PASS_BY_ID[depId].order;

      const gDupDep = cloneGraph();
      gDupDep.passes[i].dependsOn.push(depId);
      const dupRes = validateGraphV4(gDupDep, VALID_OPTS);
      assert.equal(dupRes.ok, true, `${pid}.dupDep must remain ok`);
      assert.ok(
        hasWarning(dupRes, (w) => w.code === 'duplicate-dependency' && w.passId === pid && w.dependency === depId),
        `${pid}.dupDep warning`,
      );

      for (const badOrder of [depOrder, depOrder - 1]) {
        const gOrd = cloneGraph();
        gOrd.passes[i].order = badOrder;
        const ordRes = validateGraphV4(gOrd, { checkOrder: true });
        assert.equal(ordRes.ok, false);
        assert.ok(
          hasError(ordRes, (e) => e.code === 'dependency-order-violation' && e.passId === pid),
          `${pid}.order=${badOrder} must fail checkOrder`,
        );
        const relaxedRes = validateGraphV4(gOrd, { checkOrder: false });
        assert.equal(relaxedRes.ok, true, `${pid}.order=${badOrder} must pass checkOrder=false`);
      }

      // Reverse edge introduces a real 2-node cycle even with checkOrder=false
      const gCyc = cloneGraph();
      const depIdx = gCyc.passes.findIndex((p) => p.id === depId);
      gCyc.passes[depIdx].dependsOn.push(pid);
      const cycRes = validateGraphV4(gCyc, { checkOrder: false });
      assert.equal(cycRes.ok, false);
      assert.ok(hasError(cycRes, (e) => e.code === 'cycle-detected' && e.cycleNodes.includes(pid) && e.cycleNodes.includes(depId)));
    }

    // 7. Dependent order boundary violation for passes with downstream dependents
    const deps = dependentsById.get(pid);
    if (deps.length > 0) {
      const minDependentOrder = Math.min(...deps.map((id) => RENDER_GRAPH_V4_PASS_BY_ID[id].order));
      const gDown = cloneGraph();
      gDown.passes[i].order = minDependentOrder;
      const downRes = validateGraphV4(gDown, { checkOrder: true });
      assert.equal(downRes.ok, false);
      assert.ok(
        hasError(downRes, (e) => e.code === 'dependency-order-violation' && e.dependency === pid),
        `${pid}.order bumped to dependent order ${minDependentOrder}`,
      );
    }

    // 8. inputs mutations: non-object, out-of-range keys, alias warning, sampler conflict, collision
    {
      const g = cloneGraph();
      g.passes[i].inputs = ['not-an-object'];
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'invalid-field' && e.passId === pid && e.field === 'inputs'));
    }
    for (const badUnitKey of ['-1', '16', '99', 'bad', ' 0']) {
      const g = cloneGraph();
      g.passes[i].inputs[badUnitKey] = 'mat_slot_0';
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.passId === pid),
        `${pid}.inputs[${badUnitKey}]`,
      );
    }
    const inputEntries = Object.entries(basePass.inputs);
    if (inputEntries.length > 0) {
      const [unitKey, resource] = inputEntries[0];
      const unitNum = Number(unitKey);

      const gAlias = cloneGraph();
      gAlias.passes[i].inputs[unitKey] = `${resource}_alias`;
      const aliasRes = validateGraphV4(gAlias, VALID_OPTS);
      assert.equal(aliasRes.ok, true, `${pid}.alias warning only`);
      assert.ok(
        hasWarning(aliasRes, (w) => w.code === 'resource-alias' && w.passId === pid && w.unit === unitNum),
        `${pid}.alias on unit ${unitNum}`,
      );

      // Object-form input with mismatched samplerType
      const badSampler = unitNum === 10 ? 'sampler2D' : 'samplerCube';
      const gSamp = cloneGraph();
      gSamp.passes[i].inputs[unitKey] = { resource, samplerType: badSampler };
      const sampRes = validateGraphV4(gSamp, VALID_OPTS);
      assert.equal(sampRes.ok, false);
      assert.ok(
        hasError(sampRes, (e) => e.code === 'sampler-type-conflict' && e.passId === pid && e.unit === unitNum),
        `${pid}.samplerType conflict on unit ${unitNum}`,
      );

      // Collision between inputs and textures[]
      const gCol = cloneGraph();
      gCol.passes[i].textures = [{ unit: unitNum, resource, samplerType: TEXTURE_UNITS_V4[unitNum].samplerTypes[0] }];
      const colRes = validateGraphV4(gCol, VALID_OPTS);
      assert.equal(colRes.ok, false);
      assert.ok(
        hasError(colRes, (e) => e.code === 'texture-unit-collision' && e.passId === pid && e.unit === unitNum),
        `${pid}.collision via textures[] on unit ${unitNum}`,
      );
    }

    // 9. ubos/uboBlocks mutations
    {
      const g = cloneGraph();
      g.passes[i].ubos = 'invalid';
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'invalid-field' && e.passId === pid && e.field === 'ubos'));
    }
    {
      const g = cloneGraph();
      g.passes[i].uboBlocks.push('ExtraBlock');
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'ubo-block-count-mismatch' && e.passId === pid));
    }
    for (const badBinding of [-1, 24, 1.5, '0', NaN, null]) {
      const g = cloneGraph();
      g.passes[i].ubos = [...basePass.ubos, badBinding];
      g.passes[i].uboBlocks = [...basePass.uboBlocks, 'Overflow'];
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-binding-out-of-range' && e.passId === pid),
        `${pid}.ubo=${String(badBinding)}`,
      );
    }
    if (basePass.ubos.length > 0) {
      const gDupUbo = cloneGraph();
      gDupUbo.passes[i].ubos.push(basePass.ubos[0]);
      gDupUbo.passes[i].uboBlocks.push(basePass.uboBlocks[0]);
      const res = validateGraphV4(gDupUbo, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-binding-collision' && e.passId === pid && e.binding === basePass.ubos[0]),
        `${pid}.dupUbo`,
      );

      const gMismatch = cloneGraph();
      gMismatch.passes[i].uboBlocks[0] = flipFirstChar(basePass.uboBlocks[0]);
      const mismatchRes = validateGraphV4(gMismatch, VALID_OPTS);
      assert.equal(mismatchRes.ok, false);
      assert.ok(
        hasError(mismatchRes, (e) => e.code === 'ubo-block-mismatch' && e.passId === pid && e.binding === basePass.ubos[0]),
        `${pid}.uboBlockMismatch`,
      );
    }

    // 10. Binding a foreign stage-disjoint block (slot 20..23) triggers ubo-stage-disjoint-violation
    const foreignDisjoint = UBO_BINDINGS_V4.find(
      (u) => u.aliasingMode === 'stage_disjoint' && Array.isArray(u.passes) && !u.passes.includes(pid) && !basePass.ubos.includes(u.binding),
    );
    if (foreignDisjoint) {
      const gDisj = cloneGraph();
      gDisj.passes[i].ubos.push(foreignDisjoint.binding);
      gDisj.passes[i].uboBlocks.push(foreignDisjoint.blockName);
      const res = validateGraphV4(gDisj, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(
          res,
          (e) =>
            e.code === 'ubo-stage-disjoint-violation' &&
            e.passId === pid &&
            e.binding === foreignDisjoint.binding &&
            e.blockName === foreignDisjoint.blockName,
        ),
        `${pid}.foreignDisjoint ${foreignDisjoint.blockName}`,
      );
    }
  }
});

test('single-field mutations across pass textures[]/samplers[] object and non-object forms', () => {
  const gBadTexEntry = cloneGraph();
  gBadTexEntry.passes[0].textures = [16, null];
  gBadTexEntry.passes[0].samplers = ['bad', { composite_unit: 11, shared_resource: 'csm_atlas', glsl_type: 'sampler3D' }];
  const res = validateGraphV4(gBadTexEntry, VALID_OPTS);
  assert.equal(res.ok, false);
  assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.source === 'textures[0]'));
  assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.source === 'textures[1]'));
  assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.source === 'samplers[0]'));
  assert.ok(hasError(res, (e) => e.code === 'sampler-type-conflict' && e.source === 'samplers[1]' && e.unit === 11));

  // Valid object-form input, textures[], and samplers[] with non-overlapping units
  const gValidForms = cloneGraph();
  const p = gValidForms.passes.find((x) => x.id === 'P12_SceneSnapshot_Blit');
  p.inputs = { 0: { resource: 'mat_slot_0', samplerType: 'sampler2D' } };
  p.textures = [{ unit: 10, resource: 'env_cube', samplerType: 'samplerCube' }];
  p.samplers = [{ composite_unit: 11, shared_resource: 'csm_atlas', glsl_type: 'sampler2DShadow' }];
  const okRes = validateGraphV4(gValidForms, VALID_OPTS);
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.errors, []);
  assert.deepEqual(okRes.warnings, []);
});

test('single-bit/single-field mutations across ALL 16 texture units', () => {
  assert.equal(TEXTURE_UNITS_V4.length, MAX_TEXTURE_UNITS);

  for (let u = 0; u < MAX_TEXTURE_UNITS; u++) {
    const slot = TEXTURE_UNITS_V4[u];

    // Out-of-range unit values
    for (const badUnit of [-1, 16, u + 0.5, String(u), NaN]) {
      const g = cloneGraph();
      g.textureUnits[u].unit = badUnit;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.index === u), `tex[${u}].unit=${String(badUnit)}`);
    }

    // Single-bit XOR on unit collides with neighbor
    {
      const g = cloneGraph();
      g.textureUnits[u].unit = u ^ 1;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-duplicate' && e.unit === (u ^ 1)), `tex[${u}].xor1`);
    }

    // Delete single unit -> count mismatch
    {
      const g = cloneGraph();
      g.textureUnits.splice(u, 1);
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-count-mismatch' && e.count === 15 && e.expected === 16));
    }

    // Invalid canonicalResource
    for (const badRes of ['', null, 123]) {
      const g = cloneGraph();
      g.textureUnits[u].canonicalResource = badRes;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-invalid-resource' && e.unit === u), `tex[${u}].res=${String(badRes)}`);
    }

    // Duplicate canonicalResource across units
    {
      const g = cloneGraph();
      const dupResource = TEXTURE_UNITS_V4[(u + 1) % MAX_TEXTURE_UNITS].canonicalResource;
      g.textureUnits[u].canonicalResource = dupResource;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'texture-unit-duplicate-resource' && e.resource === dupResource),
        `tex[${u}].dupRes`,
      );
    }

    // Single-char canonicalResource mutation triggers resource-alias warning on referencing passes
    {
      const g = cloneGraph();
      g.textureUnits[u].canonicalResource = flipFirstChar(slot.canonicalResource);
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, true, `tex[${u}].resBitFlip should warn, not error`);
      const refCount = RENDER_GRAPH_V4_PASSES.filter((p) => Object.prototype.hasOwnProperty.call(p.inputs, String(u))).length;
      assert.ok(refCount > 0, `unit ${u} must be referenced by at least one pass`);
      const aliasWarnings = res.warnings.filter((w) => w.code === 'resource-alias' && w.unit === u);
      assert.equal(aliasWarnings.length, refCount, `tex[${u}].resBitFlip warning count`);
    }

    // Invalid samplerTypes
    for (const badTypes of [[], null, 'sampler2D']) {
      const g = cloneGraph();
      g.textureUnits[u].samplerTypes = badTypes;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-invalid-sampler-types' && e.unit === u), `tex[${u}].samplerTypes`);
    }

    // Non-object entry
    {
      const g = cloneGraph();
      g.textureUnits[u] = null;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.index === u));
    }
  }

  // Non-array textureUnits table
  const gBadArr = cloneGraph();
  gBadArr.textureUnits = {};
  assert.ok(hasError(validateGraphV4(gBadArr, VALID_OPTS), (e) => e.code === 'invalid-texture-units'));
});

test('single-bit/single-field mutations across ALL 36 UBO blocks', () => {
  assert.equal(UBO_BINDINGS_V4.length, 36);

  for (let i = 0; i < UBO_BINDINGS_V4.length; i++) {
    const entry = UBO_BINDINGS_V4[i];
    const tag = `ubo[${i}:${entry.blockName}]`;

    // Out-of-range bindings
    for (const badBinding of [-1, MAX_UBO_BINDINGS, entry.binding + 0.5, String(entry.binding), NaN]) {
      const g = cloneGraph();
      g.uboBindings[i].binding = badBinding;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'ubo-binding-out-of-range'), `${tag}.binding=${String(badBinding)}`);
    }

    // Single-bit XOR on binding slot breaks referencing passes
    {
      const g = cloneGraph();
      g.uboBindings[i].binding = entry.binding ^ 1;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false, `${tag}.bindingXor1 must fail`);
      const refPasses = RENDER_GRAPH_V4_PASSES.filter((p) => p.uboBlocks.includes(entry.blockName));
      assert.ok(refPasses.length > 0, `${tag} must be referenced by at least one pass`);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-block-mismatch' && e.blockName === entry.blockName),
        `${tag}.bindingXor1 should trigger ubo-block-mismatch`,
      );
    }

    // Invalid blockName
    for (const badName of ['', null, 42]) {
      const g = cloneGraph();
      g.uboBindings[i].blockName = badName;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'ubo-invalid-name' && e.binding === entry.binding), `${tag}.name=${String(badName)}`);
    }

    // Duplicate blockName
    {
      const g = cloneGraph();
      const otherName = UBO_BINDINGS_V4[(i + 1) % UBO_BINDINGS_V4.length].blockName;
      g.uboBindings[i].blockName = otherName;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'ubo-duplicate-block' && e.blockName === otherName), `${tag}.dupName`);
    }

    // Single-char blockName mutation triggers ubo-block-mismatch on referencing passes
    {
      const g = cloneGraph();
      g.uboBindings[i].blockName = flipFirstChar(entry.blockName);
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-block-mismatch' && e.blockName === entry.blockName),
        `${tag}.nameBitFlip`,
      );
    }

    // Invalid layout (note: normalizeUboEntry coalesces null/undefined to 'std140')
    for (const badLayout of ['std430', 'shared', 'packed', '']) {
      const g = cloneGraph();
      g.uboBindings[i].layout = badLayout;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-invalid-layout' && e.blockName === entry.blockName),
        `${tag}.layout=${String(badLayout)}`,
      );
    }
    if (i === 0) {
      const gNullLayout = cloneGraph();
      gNullLayout.uboBindings[i].layout = null;
      assert.equal(validateGraphV4(gNullLayout, VALID_OPTS).ok, true, 'null layout coalesces to std140');
    }

    // Single-bit flips on sizeBytes: bits 0..3 -> ubo-invalid-size; bit 4 (+16) -> ubo-size-mismatch
    for (const bit of [0, 1, 2, 3]) {
      const g = cloneGraph();
      g.uboBindings[i].sizeBytes = entry.sizeBytes ^ (1 << bit);
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-invalid-size' && e.blockName === entry.blockName),
        `${tag}.sizeBytes^(1<<${bit})`,
      );
    }
    for (const badSize of [0, -16, 16.5, '64', NaN]) {
      const g = cloneGraph();
      g.uboBindings[i].sizeBytes = badSize;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-invalid-size' && e.blockName === entry.blockName),
        `${tag}.sizeBytes=${String(badSize)}`,
      );
    }
    {
      const g = cloneGraph();
      g.uboBindings[i].sizeBytes = entry.sizeBytes + 16;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-size-mismatch' && e.blockName === entry.blockName),
        `${tag}.sizeBytes+16`,
      );
    }
    {
      const g = cloneGraph();
      g.uboBindings[i].vec4Slots = entry.vec4Slots ^ 1;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-size-mismatch' && e.blockName === entry.blockName),
        `${tag}.vec4Slots^1`,
      );
    }

    // Flip status active -> reserved reflects in stats
    {
      const g = cloneGraph();
      g.uboBindings[i].status = 'reserved';
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, true, `${tag}.status=reserved`);
      assert.equal(res.stats.activeUboBlocks, 35);
      assert.equal(res.stats.reservedUboBlocks, 1);
    }

    // Non-object entry
    {
      const g = cloneGraph();
      g.uboBindings[i] = null;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      assert.ok(hasError(res, (e) => e.code === 'invalid-ubo-entry' && e.index === i));
    }
  }

  const gBadArr = cloneGraph();
  gBadArr.uboBindings = {};
  assert.ok(hasError(validateGraphV4(gBadArr, VALID_OPTS), (e) => e.code === 'invalid-ubo-bindings'));
});

test('single-slot mutations across ALL 24 UBO slots including dedicated slot 19 IblShBlock', () => {
  for (let slot = 0; slot < MAX_UBO_BINDINGS; slot++) {
    const entries = UBO_BINDINGS_V4_BY_SLOT[slot];
    assert.ok(entries.length >= 1, `slot ${slot} must have >= 1 UBO entry`);

    // Adding an extra dedicated block collides on every single slot 0..23
    const gDed = cloneGraph();
    gDed.uboBindings.push({
      binding: slot,
      blockName: `ExtraDedicatedSlot${slot}`,
      ownerModule: 'test_fuzz',
      status: 'active',
      aliasingMode: 'dedicated',
      layout: 'std140',
      sizeBytes: 16,
      vec4Slots: 1,
      passes: null,
    });
    const dedRes = validateGraphV4(gDed, VALID_OPTS);
    assert.equal(dedRes.ok, false);
    assert.ok(
      hasError(dedRes, (e) => e.code === 'ubo-dedicated-collision' && e.binding === slot),
      `slot ${slot} extra dedicated must report ubo-dedicated-collision`,
    );
    assert.ok(
      hasError(dedRes, (e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === slot),
      `slot ${slot} extra dedicated must report ubo-slot-aliasing-conflict`,
    );

    if (slot < 20) {
      // Dedicated slots 0..19 reject even a second stage_disjoint block
      const gMix = cloneGraph();
      gMix.uboBindings.push({
        binding: slot,
        blockName: `ExtraDisjointSlot${slot}`,
        ownerModule: 'test_fuzz',
        status: 'active',
        aliasingMode: 'stage_disjoint',
        layout: 'std140',
        sizeBytes: 16,
        vec4Slots: 1,
        passes: ['P01_CSM_ShadowAtlas'],
      });
      const mixRes = validateGraphV4(gMix, VALID_OPTS);
      assert.equal(mixRes.ok, false);
      assert.ok(
        hasError(mixRes, (e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === slot),
        `dedicated slot ${slot} rejects mixed stage_disjoint block`,
      );
    } else if (slot < 23) {
      // Multi-block stage-disjoint slots 20..22 reject flipping any member to dedicated
      const gFlip = cloneGraph();
      const idx = gFlip.uboBindings.findIndex((u) => u.binding === slot);
      gFlip.uboBindings[idx].aliasingMode = 'dedicated';
      const flipRes = validateGraphV4(gFlip, VALID_OPTS);
      assert.equal(flipRes.ok, false);
      assert.ok(
        hasError(flipRes, (e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === slot),
        `stage-disjoint slot ${slot} rejects dedicated member`,
      );
    } else {
      // Slot 23 has 1 block (CanopyBlock); adding a second stage_disjoint block stays valid
      const gAdd = cloneGraph();
      gAdd.uboBindings.push({
        binding: 23,
        blockName: 'ExtraDisjointSlot23',
        ownerModule: 'test_fuzz',
        status: 'active',
        aliasingMode: 'stage_disjoint',
        layout: 'std140',
        sizeBytes: 16,
        vec4Slots: 1,
        passes: ['P02_CloudShadowMask'],
      });
      const addRes = validateGraphV4(gAdd, VALID_OPTS);
      assert.equal(addRes.ok, true, 'slot 23 accepts a second stage_disjoint block');
    }
  }

  // Slot 19 (IblShBlock) deep single-bit sweep on sizeBytes (bits 0..8)
  const iblIdx = UBO_BINDINGS_V4.findIndex((u) => u.binding === 19 && u.blockName === 'IblShBlock');
  assert.ok(iblIdx >= 0);
  const iblBase = UBO_BINDINGS_V4[iblIdx];
  assert.equal(iblBase.sizeBytes, 256);
  assert.equal(iblBase.vec4Slots, 16);
  assert.equal(iblBase.aliasingMode, 'dedicated');

  for (let bit = 0; bit <= 8; bit++) {
    const g = cloneGraph();
    const mutated = iblBase.sizeBytes ^ (1 << bit);
    g.uboBindings[iblIdx].sizeBytes = mutated;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false, `IblShBlock sizeBytes bit ${bit}`);
    // Bits 0..3 break % 16 alignment; bit 8 flips 256 -> 0 (non-positive); bits 4..7 mismatch vec4Slots
    const expectedCode = (mutated === 0 || mutated % 16 !== 0) ? 'ubo-invalid-size' : 'ubo-size-mismatch';
    assert.ok(
      hasError(res, (e) => e.code === expectedCode && e.binding === 19 && e.blockName === 'IblShBlock'),
      `IblShBlock sizeBytes bit ${bit} (=${mutated}) expected ${expectedCode}`,
    );
  }

  // Moving IblShBlock to slot 18 or 20 breaks all 4 consumer passes
  for (const movedSlot of [18, 20]) {
    const g = cloneGraph();
    g.uboBindings[iblIdx].binding = movedSlot;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    for (const pid of iblBase.passes) {
      assert.ok(
        hasError(res, (e) => e.code === 'ubo-block-mismatch' && e.passId === pid && e.binding === 19),
        `IblShBlock moved to ${movedSlot} must fail ${pid}`,
      );
    }
  }

  // If IblShBlock is marked stage_disjoint, removing any single consumer pass triggers ubo-stage-disjoint-violation
  for (const removedPass of iblBase.passes) {
    const g = cloneGraph();
    g.uboBindings[iblIdx].aliasingMode = 'stage_disjoint';
    g.uboBindings[iblIdx].passes = iblBase.passes.filter((p) => p !== removedPass);
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(
      hasError(
        res,
        (e) =>
          e.code === 'ubo-stage-disjoint-violation' &&
          e.binding === 19 &&
          e.blockName === 'IblShBlock' &&
          e.passId === removedPass,
      ),
      `IblShBlock stage_disjoint missing ${removedPass}`,
    );
  }
});

test('single-bit/single-field mutations across ALL 32 VRAM targets x 3 presets (96 targets)', () => {
  for (const preset of PRESET_KEYS) {
    const baseBudget = VRAM_BUDGETS_V4[preset];
    assert.equal(baseBudget.targets.length, 32, `${preset} must have 32 targets`);

    // Every target name unique within preset and tier recognized
    const seenNames = new Set();
    for (const t of baseBudget.targets) {
      assert.ok(!seenNames.has(t.name), `${preset} duplicate target ${t.name}`);
      seenNames.add(t.name);
      assert.ok(Object.prototype.hasOwnProperty.call(TIER_TO_FIELD, t.tier), `${preset}.${t.name} unknown tier ${t.tier}`);
    }

    // Mutate every single target (0..31)
    for (let idx = 0; idx < baseBudget.targets.length; idx++) {
      const target = baseBudget.targets[idx];
      const tag = `vram.${preset}[${idx}:${target.name}]`;
      const tierField = TIER_TO_FIELD[target.tier];

      // 1. LSB single-bit flip on bytes
      {
        const g = cloneGraph();
        g.vramBudgets[preset].targets[idx].bytes = target.bytes ^ 1;
        const res = validateGraphV4(g, VALID_OPTS);
        assert.equal(res.ok, false, `${tag}.bytes^1`);
        assert.ok(
          hasError(res, (e) => e.code === 'vram-sum-mismatch' && e.preset === preset && e.field === tierField),
          `${tag}.bytes^1 must mismatch ${tierField}`,
        );
        assert.ok(
          hasError(res, (e) => e.code === 'vram-sum-mismatch' && e.preset === preset && e.field === 'totalFullV4Bytes'),
          `${tag}.bytes^1 must mismatch totalFullV4Bytes`,
        );
      }

      // 2. Invalid byte values
      for (const badBytes of [-1, 1.5, NaN, '16', null]) {
        const g = cloneGraph();
        g.vramBudgets[preset].targets[idx].bytes = badBytes;
        const res = validateGraphV4(g, VALID_OPTS);
        assert.equal(res.ok, false);
        assert.ok(
          hasError(res, (e) => e.code === 'invalid-vram-target' && e.preset === preset && e.target === target.name),
          `${tag}.bytes=${String(badBytes)}`,
        );
      }

      // 3. Single-field tier mutation
      {
        const altTier = target.tier === 'core' ? 'optional' : 'core';
        const g = cloneGraph();
        g.vramBudgets[preset].targets[idx].tier = altTier;
        const res = validateGraphV4(g, VALID_OPTS);
        assert.equal(res.ok, false);
        assert.ok(hasError(res, (e) => e.code === 'vram-sum-mismatch' && e.preset === preset && e.field === tierField));
        assert.ok(hasError(res, (e) => e.code === 'vram-sum-mismatch' && e.preset === preset && e.field === TIER_TO_FIELD[altTier]));
      }
    }

    // Mutate every single summary field by LSB flip (^ 1)
    for (const field of VRAM_SUMMARY_FIELDS) {
      const g = cloneGraph();
      g.vramBudgets[preset][field] = baseBudget[field] ^ 1;
      const res = validateGraphV4(g, VALID_OPTS);
      assert.equal(res.ok, false);
      const mismatches = res.errors.filter((e) => e.code === 'vram-sum-mismatch' && e.preset === preset);
      assert.equal(mismatches.length, 1, `${preset}.${field}^1 should produce exactly 1 mismatch`);
      assert.equal(mismatches[0].field, field);
    }

    // Preset dimensions, targets, and preset container mutations
    for (const badDim of [0, -1920, 1920.5, '1920', NaN, null]) {
      const g = cloneGraph();
      g.vramBudgets[preset].width = badDim;
      assert.ok(hasError(validateGraphV4(g, VALID_OPTS), (e) => e.code === 'invalid-vram-dimensions' && e.preset === preset));
      const g2 = cloneGraph();
      g2.vramBudgets[preset].height = badDim;
      assert.ok(hasError(validateGraphV4(g2, VALID_OPTS), (e) => e.code === 'invalid-vram-dimensions' && e.preset === preset));
    }
    for (const badTargets of [null, {}, 'bad']) {
      const g = cloneGraph();
      g.vramBudgets[preset].targets = badTargets;
      assert.ok(hasError(validateGraphV4(g, VALID_OPTS), (e) => e.code === 'invalid-vram-targets' && e.preset === preset));
    }
    for (const badPreset of [null, [], 'bad']) {
      const g = cloneGraph();
      g.vramBudgets[preset] = badPreset;
      assert.ok(hasError(validateGraphV4(g, VALID_OPTS), (e) => e.code === 'invalid-vram-preset' && e.preset === preset));
    }
  }

  // Non-object vramBudgets and validateVram: false bypass
  const gBad = cloneGraph();
  gBad.vramBudgets = [];
  assert.ok(hasError(validateGraphV4(gBad, VALID_OPTS), (e) => e.code === 'invalid-vram-budgets'));
  const gBypass = validateGraphV4(gBad, { validateVram: false });
  assert.equal(gBypass.ok, true);
  assert.equal(gBypass.stats.vramPresetCount, 0);
});

test('hardware limit boundary mutations', () => {
  // Non-object hardwareLimits (including null; F5-277 B14) fail invalid-hardware-limits
  for (const badHw of [null, [], 'bad', 42]) {
    const g = cloneGraph();
    g.hardwareLimits = badHw;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, (e) => e.code === 'invalid-hardware-limits'));
  }

  for (const badTexLimit of [0, -1, 17, 16.5, '16', NaN, null]) {
    const g = cloneGraph();
    g.hardwareLimits.maxTextureImageUnitsGuaranteed = badTexLimit;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, (e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxTextureImageUnitsGuaranteed'));
  }

  // Shrinking maxTextureImageUnitsGuaranteed to 15 fails count & unit 15 range checks
  {
    const g = cloneGraph();
    g.hardwareLimits.maxTextureImageUnitsGuaranteed = 15;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, (e) => e.code === 'texture-unit-count-mismatch' && e.expected === 15));
    assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.unit === 15));
  }

  for (const badUboLimit of [0, -1, 25, 24.5, '24', NaN, null]) {
    const g = cloneGraph();
    g.hardwareLimits.maxUboBindingsWebgl2Min = badUboLimit;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, (e) => e.code === 'hardware-limit-exceeded' && e.field === 'maxUboBindingsWebgl2Min'));
  }

  // Shrinking maxUboBindingsWebgl2Min to 23 flags slot 23 CanopyBlock
  {
    const g = cloneGraph();
    g.hardwareLimits.maxUboBindingsWebgl2Min = 23;
    const res = validateGraphV4(g, VALID_OPTS);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, (e) => e.code === 'ubo-binding-out-of-range' && e.binding === 23));
  }

  // es3LayoutBindingQualifiersAllowed uses strict === true
  {
    const g = cloneGraph();
    g.hardwareLimits.es3LayoutBindingQualifiersAllowed = true;
    assert.ok(hasError(validateGraphV4(g, VALID_OPTS), (e) => e.code === 'invalid-es3-layout-binding'));
    g.hardwareLimits.es3LayoutBindingQualifiersAllowed = 1;
    assert.equal(validateGraphV4(g, VALID_OPTS).ok, true);
  }
});

test('deep prototype-pollution payloads and Object.create(null) inputs never pollute Object.prototype', () => {
  const before = snapshotObjectProto();

  // Build genuine literal "__proto__" own properties via JSON.parse at every nesting depth
  // (JS object literals treat __proto__ as prototype assignment, so inject via raw JSON strings).
  const baseObj = cloneGraph();
  const rawBase = JSON.stringify(baseObj);
  const poisonedJson = rawBase
    .replace(
      '{',
      '{"__proto__":{"polluted":"root","isAdmin":true},"constructor":{"prototype":{"polluted":"ctor"}},"prototype":{"polluted":"proto"},',
    )
    .replace(
      '"hardwareLimits":{',
      '"hardwareLimits":{"__proto__":{"polluted":"hw"},',
    )
    .replace(
      '"textureUnits":[{',
      '"textureUnits":[{"__proto__":{"polluted":"tex"},',
    )
    .replace(
      '"blockName":"IblShBlock",',
      '"__proto__":{"polluted":"ubo19"},"constructor":{"prototype":{"polluted":"ubo19ctor"}},"blockName":"IblShBlock",',
    )
    .replace(
      '"id":"P07_Opaque_World",',
      '"__proto__":{"polluted":"pass"},"id":"P07_Opaque_World",',
    )
    .replace(
      '"12":"csm_cloud_mask"}',
      '"12":"csm_cloud_mask","__proto__":"bad_proto_unit","constructor":"bad_ctor_unit"}',
    )
    .replace(
      '"vramBudgets":{',
      '"vramBudgets":{"__proto__":{"polluted":"vram_proto"},"constructor":{"prototype":{"polluted":"vram_ctor"}},"toString":{"polluted":"vram_toString"},',
    );

  const parsed = JSON.parse(poisonedJson);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.passes[6].inputs, '__proto__'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.vramBudgets, '__proto__'), true);

  const res = validateGraphV4(parsed, VALID_OPTS);
  assertValidResultShape(res, 'deep-proto-pollution');
  assert.equal(res.ok, false);
  // Own "__proto__" / "constructor" keys on pass.inputs are rejected as texture-unit-out-of-range.
  // Object-valued "constructor"/"toString" presets fail dimension/targets checks.
  // Note: normalizeGraphInput copies vramBudgets into {} so "__proto__" triggers the local
  // __proto__ setter on that temp object without polluting Object.prototype.
  assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.unit === '__proto__'));
  assert.ok(hasError(res, (e) => e.code === 'texture-unit-out-of-range' && e.unit === 'constructor'));
  assert.ok(hasError(res, (e) => e.code === 'invalid-vram-dimensions' && e.preset === 'constructor'));
  assert.ok(hasError(res, (e) => e.code === 'invalid-vram-targets' && e.preset === 'constructor'));
  assert.ok(hasError(res, (e) => e.code === 'invalid-vram-dimensions' && e.preset === 'toString'));
  assert.ok(hasError(res, (e) => e.code === 'invalid-vram-targets' && e.preset === 'toString'));
  assertObjectProtoClean(before, 'deep-proto-json');

  // Poisoned targets entry inside 1080p preset
  const poisonedTargetGraph = JSON.parse(JSON.stringify(cloneGraph()));
  poisonedTargetGraph.vramBudgets['1080p'].targets.push(JSON.parse('{"__proto__":{"polluted":"target"},"name":"x","tier":"core","bytes":0}'));
  const tRes = validateGraphV4(poisonedTargetGraph, VALID_OPTS);
  assertValidResultShape(tRes, 'poisoned-target');
  assert.equal(tRes.ok, true);
  assertObjectProtoClean(before, 'poisoned-target');

  // Null-prototype objects at every level
  const nullProtoGraph = Object.create(null);
  nullProtoGraph.hardwareLimits = Object.assign(Object.create(null), HARDWARE_LIMITS_V4);
  nullProtoGraph.textureUnits = TEXTURE_UNITS_V4.map((t) => Object.assign(Object.create(null), t));
  nullProtoGraph.uboBindings = UBO_BINDINGS_V4.map((u) => Object.assign(Object.create(null), u));
  nullProtoGraph.passes = RENDER_GRAPH_V4_PASSES.map((p) => {
    const np = Object.assign(Object.create(null), p);
    np.inputs = Object.assign(Object.create(null), p.inputs);
    return np;
  });
  nullProtoGraph.vramBudgets = Object.create(null);
  for (const preset of PRESET_KEYS) {
    const nb = Object.assign(Object.create(null), VRAM_BUDGETS_V4[preset]);
    nb.targets = VRAM_BUDGETS_V4[preset].targets.map((t) => Object.assign(Object.create(null), t));
    nullProtoGraph.vramBudgets[preset] = nb;
  }
  const npRes = validateGraphV4(nullProtoGraph, VALID_OPTS);
  assert.equal(npRes.ok, true);
  assert.deepEqual(npRes.errors, []);
  assert.deepEqual(npRes.warnings, []);
  assertObjectProtoClean(before, 'null-proto-graph');
});

test('getVramBudgetV4() handles case/whitespace variants and rejects invalid & prototype presets', () => {
  const before = snapshotObjectProto();

  assert.equal(getVramBudgetV4('1080p'), VRAM_BUDGETS_V4['1080p']);
  assert.equal(getVramBudgetV4('1080P'), VRAM_BUDGETS_V4['1080p']);
  assert.equal(getVramBudgetV4('  1080p\t\n'), VRAM_BUDGETS_V4['1080p']);
  assert.equal(getVramBudgetV4(' 1440P '), VRAM_BUDGETS_V4['1440p']);
  assert.equal(getVramBudgetV4(' 4K '), VRAM_BUDGETS_V4['4k']);
  assert.equal(Object.isFrozen(getVramBudgetV4('1080p')), true);

  const invalidPresets = [
    undefined,
    null,
    '',
    '   ',
    '\t\n',
    '720p',
    '2k',
    '5k',
    '8k',
    '8K',
    ' 8k ',
    '1080',
    '1080p\0',
    '1080px',
    '1440',
    '2160p',
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    'valueOf',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    '__defineGetter__',
    '__lookupGetter__',
    'prototype',
    1080,
    1440,
    NaN,
    Infinity,
    true,
    false,
    [],
    ['1080p'],
    {},
    { toString: () => '1080p' },
    Object.create(null),
    Symbol('1080p'),
    () => '1080p',
  ];

  for (const preset of invalidPresets) {
    assert.equal(getVramBudgetV4(preset), null, `expected null for invalid preset ${typeof preset === 'symbol' ? preset.toString() : Object.prototype.toString.call(preset)}`);
  }

  assertObjectProtoClean(before, 'getVramBudgetV4-invalid');
});

test('deterministic topological pass ordering under reverse, tie-breaking, and 64 seeded shuffles', () => {
  const canonicalOrder = RENDER_GRAPH_V4_PASSES.map((p) => p.id);
  const posById = new Map(canonicalOrder.map((id, idx) => [id, idx]));

  // Verify every dependency strictly precedes its dependent
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    for (const dep of pass.dependsOn) {
      assert.ok(posById.get(dep) < posById.get(pass.id), `${dep} must precede ${pass.id}`);
    }
  }

  // Reversed pass list
  const reversed = cloneGraph();
  reversed.passes.reverse();
  const revRes = validateGraphV4(reversed, { checkOrder: true });
  assert.equal(revRes.ok, true);
  assert.deepEqual(revRes.errors, []);
  assert.deepEqual(revRes.warnings, []);
  assert.deepEqual(revRes.topologicalOrder, canonicalOrder);

  // 64 deterministic seeded Fisher-Yates shuffles produce identical topologicalOrder
  const rng = makePrng(0x5f3759df);
  for (let round = 0; round < 64; round++) {
    const g = cloneGraph();
    g.passes = shuffle(g.passes, rng);
    const res = validateGraphV4(g, { checkOrder: false });
    assert.equal(res.ok, true, `shuffle ${round} failed`);
    assert.deepEqual(res.warnings, [], `shuffle ${round} warnings`);
    assert.deepEqual(res.topologicalOrder, canonicalOrder, `shuffle ${round} order mismatch`);
  }

  // Equal-order tie breaking is strictly lexicographical by id regardless of input order
  const tieA = [
    { id: 'Z_Pass', order: 1, dependsOn: [], inputs: {}, ubos: [] },
    { id: 'A_Pass', order: 1, dependsOn: [], inputs: {}, ubos: [] },
    { id: 'M_Pass', order: 1, dependsOn: [], inputs: {}, ubos: [] },
    { id: 'Tail', order: 2, dependsOn: ['Z_Pass', 'A_Pass', 'M_Pass'], inputs: {}, ubos: [] },
  ];
  const tieB = [tieA[3], tieA[2], tieA[0], tieA[1]];
  const resTieA = validateGraphV4(tieA, VALID_OPTS);
  const resTieB = validateGraphV4(tieB, VALID_OPTS);
  assert.equal(resTieA.ok, true);
  assert.deepEqual(resTieA.topologicalOrder, ['A_Pass', 'M_Pass', 'Z_Pass', 'Tail']);
  assert.deepEqual(resTieB.topologicalOrder, resTieA.topologicalOrder);
});

test('snake_case raw schema mutations propagate identically through normalizeGraphInput()', () => {
  const base = makeRawSnakeGraph();
  const okRes = validateGraphV4(base, VALID_OPTS);
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.errors, []);
  assert.deepEqual(okRes.warnings, []);

  // Mutate each of the 5 snake_case top-level sections independently
  {
    const raw = makeRawSnakeGraph();
    raw.hardware_limits.es3_layout_binding_qualifiers_allowed = true;
    assert.ok(hasError(validateGraphV4(raw, VALID_OPTS), (e) => e.code === 'invalid-es3-layout-binding'));
  }
  {
    const raw = makeRawSnakeGraph();
    raw.texture_unit_map_0_15[10].canonical_resource = '';
    assert.ok(hasError(validateGraphV4(raw, VALID_OPTS), (e) => e.code === 'texture-unit-invalid-resource' && e.unit === 10));
  }
  {
    const raw = makeRawSnakeGraph();
    const ibl = raw.ubo_binding_map_0_23.find((u) => u.block_name === 'IblShBlock');
    ibl.size_bytes += 16;
    assert.ok(hasError(validateGraphV4(raw, VALID_OPTS), (e) => e.code === 'ubo-size-mismatch' && e.blockName === 'IblShBlock'));
  }
  {
    const raw = makeRawSnakeGraph();
    raw.render_graph_dag[6].depends_on.push('P23_Bloom_AE_Tonemap_CAS');
    assert.ok(hasError(validateGraphV4(raw, VALID_OPTS), (e) => e.code === 'dependency-order-violation'));
  }
  {
    const raw = makeRawSnakeGraph();
    raw.vram_budgets['4k'].optional_v4_ibl_bytes ^= 1;
    assert.ok(hasError(validateGraphV4(raw, VALID_OPTS), (e) => e.code === 'vram-sum-mismatch' && e.preset === '4k' && e.field === 'optionalV4IblBytes'));
  }
});

test('seeded PRNG mutation fuzzing (300 iterations) never throws and preserves invariants', () => {
  const before = snapshotObjectProto();
  const rng = makePrng(0xcafebabe);
  const garbageValues = [null, undefined, '', 0, -1, 1.5, NaN, Infinity, true, false, [], {}, 'bad'];
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  let rejectedCount = 0;
  for (let iter = 0; iter < 300; iter++) {
    const g = cloneGraph();
    const mutations = 1 + Math.floor(rng() * 3);
    for (let m = 0; m < mutations; m++) {
      const kind = Math.floor(rng() * 6);
      if (kind === 0 && Array.isArray(g.passes) && g.passes.length > 0) {
        // Pass mutation
        const p = pick(g.passes);
        const field = pick(['id', 'order', 'dependsOn', 'inputs', 'ubos', 'uboBlocks']);
        if (field === 'dependsOn' && Array.isArray(p.dependsOn) && rng() < 0.5) p.dependsOn.push(pick(g.passes).id);
        else if (field === 'inputs' && p.inputs && typeof p.inputs === 'object' && !Array.isArray(p.inputs) && rng() < 0.5) {
          p.inputs[String(Math.floor(rng() * 20) - 2)] = pick(['env_cube', 'ghost', null]);
        } else if (field === 'ubos' && Array.isArray(p.ubos) && rng() < 0.5) p.ubos.push(Math.floor(rng() * 28) - 2);
        else p[field] = pick(garbageValues);
      } else if (kind === 1 && Array.isArray(g.textureUnits) && g.textureUnits.length > 0) {
        // Texture unit mutation
        const idx = Math.floor(rng() * g.textureUnits.length);
        const field = pick(['unit', 'canonicalResource', 'samplerTypes']);
        g.textureUnits[idx][field] = pick(garbageValues);
      } else if (kind === 2 && Array.isArray(g.uboBindings) && g.uboBindings.length > 0) {
        // UBO binding mutation
        const idx = Math.floor(rng() * g.uboBindings.length);
        const field = pick(['binding', 'blockName', 'layout', 'sizeBytes', 'vec4Slots', 'aliasingMode', 'status']);
        const curSize = Number.isInteger(g.uboBindings[idx].sizeBytes) ? g.uboBindings[idx].sizeBytes : 16;
        g.uboBindings[idx][field] = field === 'sizeBytes'
          ? curSize ^ (1 << Math.floor(rng() * 6))
          : pick(garbageValues);
      } else if (kind === 3 && g.vramBudgets && typeof g.vramBudgets === 'object' && !Array.isArray(g.vramBudgets)) {
        // VRAM target mutation
        const preset = pick(PRESET_KEYS);
        const tIdx = Math.floor(rng() * g.vramBudgets[preset].targets.length);
        if (rng() < 0.6) g.vramBudgets[preset].targets[tIdx].bytes ^= 1 << Math.floor(rng() * 8);
        else g.vramBudgets[preset].targets[tIdx].tier = pick(['core', 'optional', 'optional_v3', 'bad_tier', null]);
      } else if (kind === 4 && g.hardwareLimits && typeof g.hardwareLimits === 'object' && !Array.isArray(g.hardwareLimits)) {
        // Hardware limits mutation
        const field = pick(['maxTextureImageUnitsGuaranteed', 'maxUboBindingsWebgl2Min', 'es3LayoutBindingQualifiersAllowed']);
        g.hardwareLimits[field] = pick(garbageValues);
      } else {
        // Replace nested container with garbage
        const section = pick(['hardwareLimits', 'textureUnits', 'uboBindings', 'passes', 'vramBudgets']);
        g[section] = pick(garbageValues);
      }
    }

    const res = validateGraphV4(g, {
      checkOrder: rng() < 0.7,
      strictReservedUbos: rng() < 0.3,
      validateVram: rng() < 0.85,
    });
    assertValidResultShape(res, `fuzz#${iter}`);
    if (!res.ok) rejectedCount++;
  }

  assert.ok(rejectedCount > 200, `expected >200/300 mutated graphs rejected, got ${rejectedCount}`);
  assertObjectProtoClean(before, 'prng-fuzz');

  // Built-in immutable graph must remain completely intact and valid
  const finalCheck = validateGraphV4();
  assert.equal(finalCheck.ok, true);
  assert.deepEqual(finalCheck.errors, []);
  assert.deepEqual(finalCheck.warnings, []);
  assert.deepEqual(finalCheck.stats, {
    passCount: 23,
    textureUnitCount: 16,
    uboEntryCount: 36,
    activeUboBlocks: 36,
    reservedUboBlocks: 0,
    vramPresetCount: 3,
  });
});
