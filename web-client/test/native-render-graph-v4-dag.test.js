import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  MODULE_IDS_V4,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  TEXTURE_UNITS_V4,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

const TERMINAL_PASS_ID = 'P23_Bloom_AE_Tonemap_CAS';
const VALID_UBO_MASK = (1 << MAX_UBO_BINDINGS) - 1; // 0x00ffffff (bits 0..23)
const VALID_TEX_MASK = (1 << MAX_TEXTURE_UNITS) - 1; // 0x0000ffff (bits 0..15)
const CANONICAL_UINT_RE = /^(0|[1-9]\d*)$/;

/**
 * Documented required -> optional ordering barriers in Render Graph v4 (E5-91).
 *
 * The v4 DAG has no unskippable hard requirement on any optional pass: each edge
 * below only enforces execution order when the optional pass is enabled. When an
 * optional pass is skipped, its consumer either reads a fallback resource or
 * operates on the target already initialized by an earlier required pass.
 *
 * Any new required -> optional edge MUST be reviewed and explicitly added here
 * with its fallback contract.
 */
const ALLOWED_SKIPPABLE_OPTIONAL_DEPS = Object.freeze({
  'P07_Opaque_World->P02_CloudShadowMask':
    'Optional CSM_USE_CLOUD_TEX mask (unit 12); skipped when cloud shadows are disabled.',
  'P07_Opaque_World->P04_PobProbe_Amortized':
    'Optional amortized interior .pob cubemaps; falls back to outdoor riverCube / global IBL sky cube.',
  'P07_Opaque_World->P06_Clouds_NightSky':
    'Optional cloud/night-sky composite over P05_Sky_Atmosphere scene_hdr_a.',
  'P11_Opacity_Alpha->P08_Character_Hero_PBR':
    'Optional hero PBR additive pass after P07_Opaque_World initializes scene_hdr_a/normal/depth.',
  'P11_Opacity_Alpha->P09_POM_Triplanar_Detail':
    'Optional POM/triplanar detail pass after P07_Opaque_World initializes scene_hdr_a/normal/depth.',
  'P11_Opacity_Alpha->P10_Foliage_Impostors_Grass':
    'Optional foliage/grass pass after P07_Opaque_World initializes scene_hdr_a/depth.',
  'P15_Water_River_Gerstner->P03_PlanarMirror_Prepass':
    'Optional 512x512 planar mirror RT; falls back to env_cube / SSR when disabled.',
  'P15_Water_River_Gerstner->P04_PobProbe_Amortized':
    'Optional amortized interior .pob cubemaps; falls back to outdoor riverCube on unit 10.',
  'P16_CSM_Composite->P02_CloudShadowMask':
    'Optional CSM_USE_CLOUD_TEX mask (unit 12); skipped when cloud shadows are disabled.',
  'P16_CSM_Composite->P14_VFX_Particles_Decals':
    'Optional VFX/decal overlay into scene_hdr_a after P12_SceneSnapshot_Blit.',
  'P17_GTAO->P04_PobProbe_Amortized':
    'Optional amortized interior .pob cubemaps for IBL; falls back to riverCube / global sky cube.',
  'P19_AerialFog_VolFog->P18_SSR_Resolve':
    'Optional SSR resolve into scene_hdr_a; falls back to env_cube/IBL when disabled.',
  'P23_Bloom_AE_Tonemap_CAS->P22_Cine_DoF_MotionBlur_Flare':
    'Optional post chain (P20_GodRays -> P21_AA_Temporal_FXAA -> P22_Cine_DoF_MotionBlur_Flare) between P19 and P23.',
});

/**
 * Optional outputs that are referenced in a required pass's `inputs` table; each
 * must be an explicitly optional feature binding rather than a core target.
 */
const ALLOWED_OPTIONAL_RESOURCE_INPUTS = Object.freeze({
  csm_cloud_mask: 'Optional CSM_USE_CLOUD_TEX mask produced by P02_CloudShadowMask.',
  gtao_scene_normal: 'Also produced by required P07_Opaque_World (MRT1 oNormalRoughness).',
});

function computeTransitiveDeps(startId, passById) {
  const visited = new Set();
  const stack = [startId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const pass = passById.get(id);
    assert.ok(pass, `Missing pass "${id}" during traversal`);
    for (const dep of pass.dependsOn) {
      stack.push(dep);
    }
  }
  return visited;
}

function buildContractedRequiredPasses(passes) {
  const passById = new Map(passes.map((p) => [p.id, p]));
  const memo = new Map();

  function resolveRequiredDeps(id) {
    if (memo.has(id)) return memo.get(id);
    const pass = passById.get(id);
    const resolved = new Set();
    for (const depId of pass.dependsOn) {
      const dep = passById.get(depId);
      if (dep.optional) {
        for (const bridged of resolveRequiredDeps(depId)) {
          resolved.add(bridged);
        }
      } else {
        resolved.add(depId);
      }
    }
    memo.set(id, resolved);
    return resolved;
  }

  return passes
    .filter((p) => !p.optional)
    .map((p) => ({
      ...p,
      dependsOn: [...resolveRequiredDeps(p.id)].sort(
        (a, b) => passById.get(a).order - passById.get(b).order,
      ),
    }));
}

function popcount32(value) {
  let v = value >>> 0;
  let count = 0;
  while (v !== 0) {
    v &= v - 1;
    count++;
  }
  return count;
}

test('every dependsOn edge points strictly backward in execution order (dep.order < pass.order)', () => {
  const seenIds = new Set();
  const seenOrders = new Set();
  let edgeCount = 0;

  assert.equal(RENDER_GRAPH_V4_PASSES.length, 23);

  for (let i = 0; i < RENDER_GRAPH_V4_PASSES.length; i++) {
    const pass = RENDER_GRAPH_V4_PASSES[i];
    assert.equal(seenIds.has(pass.id), false, `Duplicate pass id: ${pass.id}`);
    seenIds.add(pass.id);

    assert.equal(Number.isInteger(pass.order), true, `${pass.id} order must be integer`);
    assert.equal(seenOrders.has(pass.order), false, `Duplicate order: ${pass.order}`);
    seenOrders.add(pass.order);
    assert.equal(pass.order, i + 1, `${pass.id} order must be contiguous 1..23 matching array position`);
    assert.equal(RENDER_GRAPH_V4_PASS_BY_ID[pass.id], pass);

    const seenDeps = new Set();
    for (const depId of pass.dependsOn) {
      assert.notEqual(depId, pass.id, `${pass.id} must not self-depend`);
      assert.equal(seenDeps.has(depId), false, `${pass.id} duplicates dependency ${depId}`);
      seenDeps.add(depId);

      const dep = RENDER_GRAPH_V4_PASS_BY_ID[depId];
      assert.ok(dep, `${pass.id} depends on missing pass ${depId}`);
      assert.ok(
        dep.order < pass.order,
        `Edge ${pass.id} (order ${pass.order}) -> ${dep.id} (order ${dep.order}) is not strictly backward`,
      );
      edgeCount++;
    }
  }

  assert.equal(edgeCount, 39);

  const validation = validateGraphV4(RENDER_GRAPH_V4, { checkOrder: true, validateVram: true });
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.warnings, []);
  assert.deepEqual(
    validation.topologicalOrder,
    RENDER_GRAPH_V4_PASSES.map((p) => p.id),
  );
});

test('all required->optional edges are explicitly documented as safely skippable with fallbacks', () => {
  const requiredPasses = RENDER_GRAPH_V4_PASSES.filter((p) => !p.optional);
  const optionalPasses = RENDER_GRAPH_V4_PASSES.filter((p) => p.optional);
  assert.equal(requiredPasses.length, 10);
  assert.equal(optionalPasses.length, 13);

  const observedReqToOpt = new Set();
  for (const pass of requiredPasses) {
    for (const depId of pass.dependsOn) {
      const dep = RENDER_GRAPH_V4_PASS_BY_ID[depId];
      if (dep.optional) {
        const edgeKey = `${pass.id}->${dep.id}`;
        observedReqToOpt.add(edgeKey);
        assert.ok(
          Object.prototype.hasOwnProperty.call(ALLOWED_SKIPPABLE_OPTIONAL_DEPS, edgeKey),
          `Undocumented required->optional edge "${edgeKey}"`,
        );
      }
    }
  }

  assert.deepEqual(
    [...observedReqToOpt].sort(),
    Object.keys(ALLOWED_SKIPPABLE_OPTIONAL_DEPS).sort(),
    'Documented skippable optional-edge allowlist must stay in exact sync with DAG',
  );

  // Check outputs produced by optional passes that are also named in required inputs.
  const requiredInputs = new Set();
  const requiredOutputs = new Set();
  for (const pass of requiredPasses) {
    for (const resource of Object.values(pass.inputs)) requiredInputs.add(resource);
    for (const resource of pass.outputs) requiredOutputs.add(resource);
  }
  for (const optPass of optionalPasses) {
    for (const out of optPass.outputs) {
      if (requiredInputs.has(out)) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(ALLOWED_OPTIONAL_RESOURCE_INPUTS, out),
          `Required pass reads "${out}" from optional ${optPass.id} without documented fallback`,
        );
        if (out !== 'csm_cloud_mask') {
          assert.ok(
            requiredOutputs.has(out),
            `Non-cloud resource "${out}" must also be produced by a required pass`,
          );
        }
      }
    }
  }
});

test('bypassing optional passes contracts cleanly to a valid 10-pass core DAG', () => {
  const contracted = buildContractedRequiredPasses(RENDER_GRAPH_V4_PASSES);
  assert.equal(contracted.length, 10);

  const byId = new Map(contracted.map((p) => [p.id, p]));
  for (const pass of contracted) {
    assert.equal(pass.optional, false);
    for (const depId of pass.dependsOn) {
      const dep = byId.get(depId);
      assert.ok(dep, `Contracted ${pass.id} references missing required dep ${depId}`);
      assert.ok(dep.order < pass.order, `Contracted edge ${pass.id} -> ${depId} violates order`);
    }
  }

  const res = validateGraphV4(contracted, { checkOrder: true, validateVram: false });
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.topologicalOrder.length, 10);

  const coreClosure = computeTransitiveDeps(TERMINAL_PASS_ID, byId);
  assert.deepEqual(
    [...coreClosure].sort((a, b) => byId.get(a).order - byId.get(b).order),
    contracted.map((p) => p.id),
    'P23 must reach all 10 required core passes once optional bridges are contracted',
  );
});

test('transitive closure of P23_Bloom_AE_Tonemap_CAS covers the full core pipeline and DAG', () => {
  const passById = new Map(RENDER_GRAPH_V4_PASSES.map((p) => [p.id, p]));
  const hasDependent = new Set();
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    for (const depId of pass.dependsOn) hasDependent.add(depId);
  }
  const sinks = RENDER_GRAPH_V4_PASSES.filter((p) => !hasDependent.has(p.id)).map((p) => p.id);
  assert.deepEqual(sinks, [TERMINAL_PASS_ID], 'P23 must be the unique sink of the DAG');

  const closure = computeTransitiveDeps(TERMINAL_PASS_ID, passById);
  assert.equal(closure.size, RENDER_GRAPH_V4_PASSES.length);
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    assert.ok(closure.has(pass.id), `Pass "${pass.id}" is unreachable from ${TERMINAL_PASS_ID}`);
  }

  const coveredModules = new Set();
  const coveredUboBlocks = new Set();
  for (const id of closure) {
    const pass = passById.get(id);
    for (const mod of pass.modules) coveredModules.add(mod);
    for (const block of pass.uboBlocks) coveredUboBlocks.add(block);
  }

  assert.deepEqual(
    [...coveredModules].sort(),
    [...MODULE_IDS_V4].sort(),
    'P23 transitive closure must cover all 20 MODULE_IDS_V4 modules',
  );
  assert.deepEqual(
    [...coveredUboBlocks].sort(),
    UBO_BINDINGS_V4.map((u) => u.blockName).sort(),
    'P23 transitive closure must cover all 36 active std140 UBO blocks',
  );
});

test('every activeUboSlotMask bit stays strictly inside [0..23] across passes and UBO table', () => {
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.equal(VALID_UBO_MASK, 0x00ffffff);

  for (const entry of UBO_BINDINGS_V4) {
    assert.equal(Number.isInteger(entry.binding), true);
    assert.ok(
      entry.binding >= 0 && entry.binding < MAX_UBO_BINDINGS,
      `UBO block "${entry.blockName}" binding ${entry.binding} outside [0..23]`,
    );
  }

  let unionMask = 0;
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    assert.equal(Array.isArray(pass.ubos), true, `${pass.id} ubos must be an array`);
    assert.equal(
      pass.uboBlocks.length,
      pass.ubos.length,
      `${pass.id} ubos/uboBlocks length mismatch`,
    );

    // render-graph-v4.mjs represents active bindings as `pass.ubos`; derive the 24-bit mask.
    let activeUboSlotMaskBig = 0n;
    for (let i = 0; i < pass.ubos.length; i++) {
      const slot = pass.ubos[i];
      const blockName = pass.uboBlocks[i];
      assert.equal(Number.isInteger(slot), true, `${pass.id} UBO slot must be integer`);
      assert.ok(
        slot >= 0 && slot < MAX_UBO_BINDINGS,
        `${pass.id} UBO slot ${slot} outside [0..23]`,
      );
      const bit = 1n << BigInt(slot);
      assert.equal(activeUboSlotMaskBig & bit, 0n, `${pass.id} binds UBO slot ${slot} twice`);
      activeUboSlotMaskBig |= bit;

      const allowed = UBO_BINDINGS_V4_BY_SLOT[slot];
      const match = allowed.find((e) => e.blockName === blockName);
      assert.ok(match, `${pass.id} binds unknown block "${blockName}" on slot ${slot}`);
      if (match.aliasingMode === 'stage_disjoint' && Array.isArray(match.passes)) {
        assert.ok(
          match.passes.includes(pass.id),
          `${pass.id} violates stage-disjoint ownership for "${blockName}" (slot ${slot})`,
        );
      }
    }

    assert.equal(
      activeUboSlotMaskBig & ~BigInt(VALID_UBO_MASK),
      0n,
      `${pass.id} derived activeUboSlotMask has bits outside [0..23]`,
    );
    const activeUboSlotMask = Number(activeUboSlotMaskBig);
    assert.equal(popcount32(activeUboSlotMask), pass.ubos.length);
    if (pass.activeUboSlotMask !== undefined) {
      assert.equal(pass.activeUboSlotMask, activeUboSlotMask);
    }
    unionMask |= activeUboSlotMask;
  }

  assert.equal(unionMask >>> 0, VALID_UBO_MASK, 'DAG must exercise every UBO slot [0..23]');
});

test('every texture-unit reference stays strictly inside [0..15] and validator rejects OOB/forward edges', () => {
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(VALID_TEX_MASK, 0x0000ffff);
  assert.equal(TEXTURE_UNITS_V4.length, MAX_TEXTURE_UNITS);

  let unionTexMask = 0;
  for (const pass of RENDER_GRAPH_V4_PASSES) {
    let passTexMask = 0;
    for (const [rawKey, resource] of Object.entries(pass.inputs)) {
      assert.match(rawKey, CANONICAL_UINT_RE, `${pass.id} input key "${rawKey}" must be canonical uint`);
      const unit = Number(rawKey);
      assert.ok(
        unit >= 0 && unit < MAX_TEXTURE_UNITS,
        `${pass.id} texture unit ${unit} outside [0..15]`,
      );
      const slotDef = TEXTURE_UNITS_V4[unit];
      assert.ok(slotDef, `${pass.id} references missing TEXTURE_UNITS_V4[${unit}]`);
      assert.equal(slotDef.unit, unit);
      assert.equal(
        resource,
        slotDef.canonicalResource,
        `${pass.id} unit ${unit} binds non-canonical resource "${resource}"`,
      );
      passTexMask |= 1 << unit;
    }
    assert.equal(passTexMask & ~VALID_TEX_MASK, 0);
    unionTexMask |= passTexMask;
  }

  assert.equal(unionTexMask >>> 0, VALID_TEX_MASK, 'DAG must exercise every texture unit [0..15]');

  // Confirm validateGraphV4 guards catch synthetic violations of the same invariants.
  const bad = validateGraphV4(
    [
      {
        id: 'BadA',
        order: 1,
        dependsOn: ['BadB'],
        inputs: { 16: 'oob_tex' },
        ubos: [24],
        uboBlocks: ['OobBlock'],
      },
      {
        id: 'BadB',
        order: 2,
        dependsOn: [],
        inputs: {},
        ubos: [],
        uboBlocks: [],
      },
    ],
    { checkOrder: true, validateVram: false },
  );
  assert.equal(bad.ok, false);
  const codes = new Set(bad.errors.map((e) => e.code));
  assert.ok(codes.has('dependency-order-violation'));
  assert.ok(codes.has('texture-unit-out-of-range'));
  assert.ok(codes.has('ubo-binding-out-of-range'));
});
