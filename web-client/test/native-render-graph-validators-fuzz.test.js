import test from 'node:test';
import assert from 'node:assert/strict';

import * as slotsMod from '../public/native/render-graph-slots.mjs';
import * as v3Mod from '../public/native/render-graph-v3.mjs';
import * as v4Mod from '../public/native/render-graph-v4.mjs';

const {
  FREE_UBO_SLOTS,
  HARDWARE_LIMITS,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_PASSES,
  RESERVED_UBO_RANGE,
  TEXTURE_UNITS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDINGS,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} = slotsMod;

const {
  HARDWARE_LIMITS_V3,
  RENDER_GRAPH_V3,
  RENDER_GRAPH_V3_PASSES,
  RENDER_GRAPH_V3_PASS_BY_ID,
  TEXTURE_UNITS_V3,
  TEXTURE_UNIT_V3_BY_RESOURCE,
  UBO_BINDINGS_V3,
  UBO_BINDINGS_V3_BY_SLOT,
  UBO_BINDING_V3_BY_NAME,
  VRAM_BUDGETS_V3,
  VRAM_RESERVED_E5_54_V3,
  getVramBudgetV3,
  validateGraphV3,
} = v3Mod;

const {
  HARDWARE_LIMITS_V4,
  RENDER_GRAPH_V4,
  RENDER_GRAPH_V4_PASSES,
  RENDER_GRAPH_V4_PASS_BY_ID,
  TEXTURE_UNITS_V4,
  TEXTURE_UNIT_V4_BY_RESOURCE,
  UBO_BINDINGS_V4,
  UBO_BINDINGS_V4_BY_SLOT,
  UBO_BINDING_V4_BY_NAME,
  VRAM_BUDGETS_V4,
  VRAM_IBL_TIER_NOTES_E5_54_V4,
  getVramBudgetV4,
  validateGraphV4,
} = v4Mod;

const VALID_OPTS = Object.freeze({ checkOrder: true, strictReservedUbos: false, validateVram: true });
const PRESET_KEYS = Object.freeze(['1080p', '1440p', '4k']);
const PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
const BAD_SIZES = Object.freeze([
  -16, -1, -1024, 0, 1, 8, 15, 17, 24, 31, 15.5, 16.5,
  NaN, Infinity, -Infinity, 16n, 0n, -16n, 1n << 64n,
  '16', '256', '0', '', null, undefined, true, false, [], {},
]);
const BAD_DIMS = Object.freeze([
  -16, -1, -1024, 0, 15.5, 16.5,
  NaN, Infinity, -Infinity, 16n, 0n, -16n, 1n << 64n,
  '1920', '0', '', null, undefined, true, false, [], {},
]);
const BAD_TARGET_BYTES = Object.freeze([
  -16, -1, -1024, 15.5, 16.5,
  NaN, Infinity, -Infinity, 16n, -16n, 1n << 64n,
  '16', '0', '', null, undefined, true, false, [], {},
]);
const OVERSIZED_SLOTS_AND_MASKS = Object.freeze([
  16, 24, 31, 32, 63, 64, 128,
  1 << 24, 1 << 30, 0xffffffff, 0x100000000,
  Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2,
  -1, -16, -0x80000000,
  1n << 24n, 1n << 64n,
  NaN, Infinity, -Infinity, 0.5, 1.5, '24', '0xffffffff',
]);
const NON_OBJECTS = Object.freeze([
  null, undefined, true, false, 0, -1, 42, NaN, Infinity, -Infinity,
  0n, 123n, '', 'graph', [], [1, 2, 3], Symbol('x'), () => {},
]);

/**
 * Deterministic 32-bit Mulberry32 PRNG. Zero nondeterministic randomness.
 */
function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      Object.defineProperty(out, k, {
        value: deepClone(v),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

function defineOwnEnumerable(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return obj;
}

function canonicalSerialize(value, seen = new WeakSet()) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') return Object.is(value, -0) ? '-0' : String(value);
  if (t === 'bigint') return `${value}n`;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'boolean' || t === 'undefined') return String(value);
  if (t === 'symbol') return value.toString();
  if (t === 'function') return '[Function]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item, seen)).join(',')}]`;
  }
  const protoTag = Object.getPrototypeOf(value) === null ? 'null' : 'obj';
  const keys = Object.keys(value).sort();
  return `{@${protoTag}:${keys.map((k) => `${JSON.stringify(k)}:${canonicalSerialize(value[k], seen)}`).join(',')}}`;
}

function assertDeepFrozen(value, label, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true, `${label} must remain frozen`);
  for (const key of Object.keys(value)) {
    assertDeepFrozen(value[key], `${label}.${key}`, seen);
  }
}

function snapshotCanonicalExports() {
  return {
    slotsHw: canonicalSerialize(HARDWARE_LIMITS),
    slotsTex: canonicalSerialize(TEXTURE_UNITS),
    slotsTexMap: canonicalSerialize(TEXTURE_UNIT_BY_RESOURCE),
    slotsUbo: canonicalSerialize(UBO_BINDINGS),
    slotsUboMap: canonicalSerialize(UBO_BINDING_BY_NAME),
    slotsPasses: canonicalSerialize(RENDER_GRAPH_PASSES),
    slotsReserved: canonicalSerialize(RESERVED_UBO_RANGE),
    slotsFree: canonicalSerialize(FREE_UBO_SLOTS),
    v3Graph: canonicalSerialize(RENDER_GRAPH_V3),
    v3TexMap: canonicalSerialize(TEXTURE_UNIT_V3_BY_RESOURCE),
    v3UboSlotMap: canonicalSerialize(UBO_BINDINGS_V3_BY_SLOT),
    v3UboNameMap: canonicalSerialize(UBO_BINDING_V3_BY_NAME),
    v3PassMap: canonicalSerialize(RENDER_GRAPH_V3_PASS_BY_ID),
    v3Reserved: canonicalSerialize(VRAM_RESERVED_E5_54_V3),
    v4Graph: canonicalSerialize(RENDER_GRAPH_V4),
    v4TexMap: canonicalSerialize(TEXTURE_UNIT_V4_BY_RESOURCE),
    v4UboSlotMap: canonicalSerialize(UBO_BINDINGS_V4_BY_SLOT),
    v4UboNameMap: canonicalSerialize(UBO_BINDING_V4_BY_NAME),
    v4PassMap: canonicalSerialize(RENDER_GRAPH_V4_PASS_BY_ID),
    v4IblNotes: canonicalSerialize(VRAM_IBL_TIER_NOTES_E5_54_V4),
  };
}

function assertAllExportsFrozen() {
  assertDeepFrozen(HARDWARE_LIMITS, 'HARDWARE_LIMITS');
  assertDeepFrozen(TEXTURE_UNITS, 'TEXTURE_UNITS');
  assertDeepFrozen(TEXTURE_UNIT_BY_RESOURCE, 'TEXTURE_UNIT_BY_RESOURCE');
  assertDeepFrozen(UBO_BINDINGS, 'UBO_BINDINGS');
  assertDeepFrozen(UBO_BINDING_BY_NAME, 'UBO_BINDING_BY_NAME');
  assertDeepFrozen(RENDER_GRAPH_PASSES, 'RENDER_GRAPH_PASSES');
  assertDeepFrozen(RESERVED_UBO_RANGE, 'RESERVED_UBO_RANGE');
  assertDeepFrozen(FREE_UBO_SLOTS, 'FREE_UBO_SLOTS');
  assertDeepFrozen(RENDER_GRAPH_V3, 'RENDER_GRAPH_V3');
  assertDeepFrozen(TEXTURE_UNIT_V3_BY_RESOURCE, 'TEXTURE_UNIT_V3_BY_RESOURCE');
  assertDeepFrozen(UBO_BINDINGS_V3_BY_SLOT, 'UBO_BINDINGS_V3_BY_SLOT');
  assertDeepFrozen(UBO_BINDING_V3_BY_NAME, 'UBO_BINDING_V3_BY_NAME');
  assertDeepFrozen(RENDER_GRAPH_V3_PASS_BY_ID, 'RENDER_GRAPH_V3_PASS_BY_ID');
  assertDeepFrozen(RENDER_GRAPH_V4, 'RENDER_GRAPH_V4');
  assertDeepFrozen(TEXTURE_UNIT_V4_BY_RESOURCE, 'TEXTURE_UNIT_V4_BY_RESOURCE');
  assertDeepFrozen(UBO_BINDINGS_V4_BY_SLOT, 'UBO_BINDINGS_V4_BY_SLOT');
  assertDeepFrozen(UBO_BINDING_V4_BY_NAME, 'UBO_BINDING_V4_BY_NAME');
  assertDeepFrozen(RENDER_GRAPH_V4_PASS_BY_ID, 'RENDER_GRAPH_V4_PASS_BY_ID');
}

function snapshotObjectProto() {
  return {
    names: Object.getOwnPropertyNames(Object.prototype).slice().sort(),
    symbols: Object.getOwnPropertySymbols(Object.prototype),
    toStringRef: Object.prototype.toString,
    hasOwnRef: Object.prototype.hasOwnProperty,
    protoOfEmpty: Object.getPrototypeOf({}),
  };
}

function assertObjectProtoClean(before, context) {
  const afterNames = Object.getOwnPropertyNames(Object.prototype).slice().sort();
  assert.deepEqual(afterNames, before.names, `Object.prototype names mutated in ${context}`);
  assert.deepEqual(Object.getOwnPropertySymbols(Object.prototype), before.symbols, `Object.prototype symbols mutated in ${context}`);
  assert.equal(Object.prototype.toString, before.toStringRef, `Object.prototype.toString mutated in ${context}`);
  assert.equal(Object.prototype.hasOwnProperty, before.hasOwnRef, `Object.prototype.hasOwnProperty mutated in ${context}`);
  assert.equal(Object.getPrototypeOf({}), before.protoOfEmpty, `Object prototype chain mutated in ${context}`);
  assert.equal('polluted' in ({}), false, `polluted key leaked onto Object.prototype in ${context}`);
}

function assertStructuredFailure(result, label) {
  assert.equal(typeof result, 'object', `${label}: result must be object`);
  assert.notEqual(result, null, `${label}: result must not be null`);
  assert.equal(result.ok, false, result.ok === false ? '' : `${label}: mutated input must return ok=false (got ${canonicalSerialize(result)})`);
  assert.equal(Array.isArray(result.errors), true, `${label}: errors must be array`);
  assert.equal(Array.isArray(result.warnings), true, `${label}: warnings must be array`);
  assert.ok(result.errors.length >= 1, `${label}: expected at least 1 structured error`);
  for (let i = 0; i < result.errors.length; i++) {
    const err = result.errors[i];
    assert.equal(typeof err, 'object', `${label}: errors[${i}] must be object`);
    assert.notEqual(err, null, `${label}: errors[${i}] must not be null`);
    assert.equal(typeof err.code, 'string', `${label}: errors[${i}].code must be string`);
    assert.ok(err.code.length > 0, `${label}: errors[${i}].code must be non-empty`);
    assert.equal(typeof err.message, 'string', `${label}: errors[${i}].message must be string`);
    assert.ok(err.message.length > 0, `${label}: errors[${i}].message must be non-empty`);
  }
}

function cloneGraphV3() {
  return {
    hardwareLimits: deepClone(HARDWARE_LIMITS_V3),
    textureUnits: deepClone(TEXTURE_UNITS_V3),
    uboBindings: deepClone(UBO_BINDINGS_V3),
    passes: deepClone(RENDER_GRAPH_V3_PASSES),
    vramBudgets: deepClone(VRAM_BUDGETS_V3),
  };
}

function cloneGraphV4() {
  return {
    hardwareLimits: deepClone(HARDWARE_LIMITS_V4),
    textureUnits: deepClone(TEXTURE_UNITS_V4),
    uboBindings: deepClone(UBO_BINDINGS_V4),
    passes: deepClone(RENDER_GRAPH_V4_PASSES),
    vramBudgets: deepClone(VRAM_BUDGETS_V4),
  };
}

function applyPassBindingsMutation(passDef, kind, rng) {
  let opts = { strictReservedUbos: false };
  switch (kind) {
    case 0: {
      // Oversized / out-of-range / BigInt / non-integer texture unit
      passDef.textures = [{ unit: pick(OVERSIZED_SLOTS_AND_MASKS, rng), resource: 'mat_slot_0' }];
      break;
    }
    case 1: {
      // Oversized / out-of-range / BigInt / non-integer UBO binding
      passDef.ubos = [pick(OVERSIZED_SLOTS_AND_MASKS, rng)];
      break;
    }
    case 2: {
      // Invalid or oversized mask / key in inputs{}
      const badKeys = ['-1', '-0', '16', '24', '4294967295', '1e5', '0x10', '18446744073709551616', 'NaN', 'Infinity', 'foo'];
      const inputs = {};
      defineOwnEnumerable(inputs, pick(badKeys, rng), 'mat_slot_0');
      passDef.inputs = inputs;
      break;
    }
    case 3: {
      // Duplicate texture unit collisions (including leading-zero alias "0" vs "00")
      if (rng() < 0.35) {
        passDef.inputs = { '0': 'mat_slot_0', '00': 'mat_slot_0' };
      } else {
        const unit = Math.floor(rng() * MAX_TEXTURE_UNITS);
        passDef.textures = [{ unit }, { unit }];
      }
      break;
    }
    case 4: {
      // Duplicate UBO binding collisions across raw/object entries
      const binding = Math.floor(rng() * (RESERVED_UBO_RANGE[1] + 1));
      passDef.ubos = [binding, { binding, blockName: UBO_BINDINGS[binding].blockName }];
      break;
    }
    case 5: {
      // Sampler-type conflict
      const unit = Math.floor(rng() * MAX_TEXTURE_UNITS);
      const badType = unit === 10
        ? pick(['sampler2D', 'sampler3D', '', '   ', 123, 1n, []], rng)
        : pick(['samplerCube', 'sampler3D', 'usampler2D', '', '|', false, 1n], rng);
      passDef.textures = [{ unit, samplerType: badType }];
      break;
    }
    case 6: {
      // UBO blockName mismatch (including prototype-key names)
      const binding = Math.floor(rng() * (RESERVED_UBO_RANGE[1] + 1));
      const wrong = rng() < 0.5
        ? pick(PROTO_KEYS, rng)
        : UBO_BINDINGS[(binding + 1) % UBO_BINDINGS.length].blockName;
      passDef.ubos = [{ binding, blockName: wrong }];
      break;
    }
    case 7: {
      // Prototype-polluting keys as inputs{} keys
      const inputs = {};
      defineOwnEnumerable(inputs, pick(PROTO_KEYS, rng), { resource: 'mat_slot_0', polluted: true });
      passDef.inputs = inputs;
      break;
    }
    case 8: {
      // Non-object / null / array / primitive passDef or nested entries
      if (rng() < 0.5) return { passDef: pick(NON_OBJECTS, rng), opts };
      passDef.samplers = [pick(NON_OBJECTS, rng)];
      break;
    }
    case 9: {
      // Wrong-type container fields
      const field = pick(['inputs', 'textures', 'samplers', 'ubos'], rng);
      passDef[field] = field === 'inputs'
        ? pick([[], 'bad', 42, null, 1n], rng)
        : pick([{}, 'bad', 42, null, 1n], rng);
      break;
    }
    case 10: {
      // Free/reserved UBO slot 19..23 under strictReservedUbos=true
      passDef.ubos = [pick(FREE_UBO_SLOTS, rng)];
      opts = { strictReservedUbos: true };
      break;
    }
    case 11: {
      // Multi-fault combination
      const count = 2 + Math.floor(rng() * 3);
      for (let i = 0; i < count; i++) {
        const subKind = Math.floor(rng() * 11);
        if (subKind === 8) continue;
        const next = applyPassBindingsMutation(passDef, subKind, rng);
        opts = { strictReservedUbos: opts.strictReservedUbos || next.opts.strictReservedUbos };
      }
      break;
    }
  }
  return { passDef, opts };
}

function applyGraphMutation(graph, kind, rng, isV4) {
  let opts = { ...VALID_OPTS };
  const passes = graph.passes;
  const uboBindings = graph.uboBindings;
  const textureUnits = graph.textureUnits;
  const vramBudgets = graph.vramBudgets;

  switch (kind) {
    case 0: {
      // Cyclic dependency of length 2, 3, or 4 (plus optional non-cycle node)
      const len = 2 + Math.floor(rng() * 3);
      const start = Math.floor(rng() * (passes.length - len));
      const slice = passes.slice(start, start + len);
      for (let i = 0; i < len; i++) {
        const target = slice[(i + 1) % len].id;
        if (!slice[i].dependsOn.includes(target)) slice[i].dependsOn.push(target);
      }
      opts.checkOrder = rng() < 0.5;
      break;
    }
    case 1: {
      // Self-edge or missing / prototype-key / BigInt dependency
      const p = pick(passes, rng);
      const dep = rng() < 0.4
        ? p.id
        : pick([...PROTO_KEYS, 'missing_pass_xyz', 123, 1n, null, undefined, []], rng);
      p.dependsOn.push(dep);
      break;
    }
    case 2: {
      // Duplicate pass ID
      const idx = Math.floor(rng() * passes.length);
      passes.push(deepClone(passes[idx]));
      break;
    }
    case 3: {
      // Duplicate UBO block name, dedicated slot collision, or duplicate texture unit/resource
      const sub = Math.floor(rng() * 3);
      if (sub === 0) {
        uboBindings.push(deepClone(pick(uboBindings, rng)));
      } else if (sub === 1) {
        const maxDedicated = isV4 ? 19 : 18;
        const slot = Math.floor(rng() * (maxDedicated + 1));
        uboBindings.push({
          binding: slot,
          blockName: `CollidingBlock_${slot}_${Math.floor(rng() * 1000)}`,
          ownerModule: 'fuzz',
          status: 'active',
          aliasingMode: 'dedicated',
          layout: 'std140',
          sizeBytes: 16,
          vec4Slots: 1,
          passes: null,
        });
      } else {
        const tex = deepClone(pick(textureUnits, rng));
        if (rng() < 0.5) tex.unit = (tex.unit + 1) % MAX_TEXTURE_UNITS;
        textureUnits.push(tex);
      }
      break;
    }
    case 4: {
      // Negative / zero / unaligned / NaN / Infinity / BigInt / string UBO sizeBytes
      const u = pick(uboBindings, rng);
      u.sizeBytes = pick(BAD_SIZES, rng);
      break;
    }
    case 5: {
      // Negative / NaN / Infinity / BigInt / string VRAM target bytes or dimensions
      const preset = pick(PRESET_KEYS, rng);
      const budget = vramBudgets[preset];
      if (rng() < 0.35) {
        if (rng() < 0.5) budget.width = pick(BAD_DIMS, rng);
        else budget.height = pick(BAD_DIMS, rng);
      } else {
        const t = pick(budget.targets, rng);
        t.bytes = pick(BAD_TARGET_BYTES, rng);
      }
      break;
    }
    case 6: {
      // Oversized masks / out-of-range hardware limits, texture units, or UBO bindings
      const sub = Math.floor(rng() * 3);
      if (sub === 0) {
        const field = pick(['maxTextureImageUnitsGuaranteed', 'maxUboBindingsWebgl2Min'], rng);
        graph.hardwareLimits[field] = pick(OVERSIZED_SLOTS_AND_MASKS, rng);
      } else if (sub === 1) {
        const p = pick(passes, rng);
        p.textures = [{ unit: pick(OVERSIZED_SLOTS_AND_MASKS, rng), resource: 'mat_slot_0' }];
      } else {
        const p = pick(passes, rng);
        p.ubos = [pick(OVERSIZED_SLOTS_AND_MASKS, rng)];
      }
      break;
    }
    case 7: {
      // Prototype-polluting keys in pass inputs{}, duplicate proto-named UBOs, or proto preset name
      const sub = Math.floor(rng() * 3);
      if (sub === 0) {
        const p = pick(passes, rng);
        const inputs = {};
        defineOwnEnumerable(inputs, pick(PROTO_KEYS, rng), 'mat_slot_0');
        p.inputs = inputs;
      } else if (sub === 1) {
        const p = pick(passes, rng);
        p.dependsOn.push(pick(PROTO_KEYS, rng));
      } else {
        const badKey = pick(['constructor', 'prototype', 'toString', 'hasOwnProperty'], rng);
        defineOwnEnumerable(vramBudgets, badKey, { width: -1, height: -1, targets: [] });
      }
      break;
    }
    case 8: {
      // Non-object / null / array / primitive top-level graph, container, or entry
      const sub = Math.floor(rng() * 4);
      if (sub === 0) return { graph: pick(NON_OBJECTS.filter((v) => v !== undefined && !Array.isArray(v)), rng), opts };
      if (sub === 1) {
        const sec = pick(['hardwareLimits', 'textureUnits', 'uboBindings', 'passes', 'vramBudgets'], rng);
        graph[sec] = pick(['bad', 123, 1n, true, sec === 'passes' ? {} : []], rng);
      } else if (sub === 2) {
        const arr = pick([passes, textureUnits, uboBindings], rng);
        arr[Math.floor(rng() * arr.length)] = pick(NON_OBJECTS, rng);
      } else {
        const budget = vramBudgets[pick(PRESET_KEYS, rng)];
        budget.targets[Math.floor(rng() * budget.targets.length)] = pick(NON_OBJECTS, rng);
      }
      break;
    }
    case 9: {
      // Missing required fields
      const sub = Math.floor(rng() * 5);
      if (sub === 0) delete pick(passes, rng).id;
      else if (sub === 1) delete pick(textureUnits, rng)[pick(['unit', 'canonicalResource', 'samplerTypes'], rng)];
      else if (sub === 2) delete pick(uboBindings, rng)[pick(['binding', 'blockName', 'sizeBytes'], rng)];
      else if (sub === 3) {
        const b = vramBudgets[pick(PRESET_KEYS, rng)];
        const fields = isV4
          ? ['width', 'height', 'targets', 'coreHdrBytes', 'optionalV4IblBytes', 'totalFullV4Bytes']
          : ['width', 'height', 'targets', 'coreHdrBytes', 'optionalV3RtBytes', 'totalFullV3Bytes'];
        delete b[pick(fields, rng)];
      } else {
        delete graph.hardwareLimits[pick(['maxTextureImageUnitsGuaranteed', 'maxUboBindingsWebgl2Min'], rng)];
      }
      break;
    }
    case 10: {
      // Order inversion, stage-disjoint violation, or uboBlocks length mismatch
      const sub = Math.floor(rng() * 3);
      if (sub === 0) {
        const later = passes[passes.length - 1];
        const earlier = passes[0];
        if (!earlier.dependsOn.includes(later.id)) earlier.dependsOn.push(later.id);
        opts.checkOrder = true;
      } else if (sub === 1) {
        const disjoint = uboBindings.find((u) => u.aliasingMode === 'stage_disjoint' && Array.isArray(u.passes));
        const wrongPass = passes.find((p) => !disjoint.passes.includes(p.id));
        wrongPass.ubos = [disjoint.binding];
        wrongPass.uboBlocks = [disjoint.blockName];
      } else {
        const p = passes.find((x) => Array.isArray(x.uboBlocks));
        p.uboBlocks.push('ExtraUnmatchedBlock');
      }
      break;
    }
    case 11: {
      // Multi-fault combination (2..4 distinct valid-rejecting mutations)
      const count = 2 + Math.floor(rng() * 3);
      for (let i = 0; i < count; i++) {
        const subKind = Math.floor(rng() * 11);
        if (subKind === 8) continue;
        applyGraphMutation(graph, subKind, rng, isV4);
      }
      break;
    }
  }
  return { graph, opts };
}

const INITIAL_CANONICAL_SNAPSHOT = snapshotCanonicalExports();
const INITIAL_PROTO_SNAPSHOT = snapshotObjectProto();

test('export surface audit: actual validators/helpers exist and getPassById/getUboBlock are absent', () => {
  assert.equal(typeof slotsMod.validatePassBindings, 'function');
  assert.equal(typeof v3Mod.validateGraphV3, 'function');
  assert.equal(typeof v3Mod.getVramBudgetV3, 'function');
  assert.equal(typeof v4Mod.validateGraphV4, 'function');
  assert.equal(typeof v4Mod.getVramBudgetV4, 'function');

  // Documented real gap: none of the three modules export getPassById() or getUboBlock() functions.
  for (const mod of [slotsMod, v3Mod, v4Mod]) {
    assert.equal('getPassById' in mod, false);
    assert.equal('getUboBlock' in mod, false);
  }

  // Canonical baselines start clean.
  assert.equal(validateGraphV3().ok, true);
  assert.equal(validateGraphV4().ok, true);
  assertAllExportsFrozen();
});

test('Mulberry32 adversarial fuzzing: validatePassBindings() rejects 300/300 mutations cleanly', () => {
  const rng = mulberry32(0x268a0001);
  const protoBefore = snapshotObjectProto();

  for (let i = 0; i < 300; i++) {
    const base = deepClone(RENDER_GRAPH_PASSES[i % RENDER_GRAPH_PASSES.length]);
    const kind = i % 12;
    const { passDef, opts } = applyPassBindingsMutation(base, kind, rng);
    const res = validatePassBindings(passDef, opts);
    assertStructuredFailure(res, `slots-fuzz#${i}/kind=${kind}`);
  }

  assertObjectProtoClean(protoBefore, 'slots-fuzz');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('Mulberry32 adversarial fuzzing: validateGraphV3() rejects 300/300 mutations cleanly', () => {
  const rng = mulberry32(0x268b0002);
  const protoBefore = snapshotObjectProto();

  for (let i = 0; i < 300; i++) {
    const kind = i % 12;
    const { graph, opts } = applyGraphMutation(cloneGraphV3(), kind, rng, false);
    const res = validateGraphV3(graph, opts);
    assertStructuredFailure(res, `v3-fuzz#${i}/kind=${kind}`);
  }

  assertObjectProtoClean(protoBefore, 'v3-fuzz');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('Mulberry32 adversarial fuzzing: validateGraphV4() rejects 300/300 mutations cleanly', () => {
  const rng = mulberry32(0x268c0003);
  const protoBefore = snapshotObjectProto();

  for (let i = 0; i < 300; i++) {
    const kind = i % 12;
    const { graph, opts } = applyGraphMutation(cloneGraphV4(), kind, rng, true);
    const res = validateGraphV4(graph, opts);
    assertStructuredFailure(res, `v4-fuzz#${i}/kind=${kind}`);
  }

  assertObjectProtoClean(protoBefore, 'v4-fuzz');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('Mulberry32 adversarial fuzzing: getVramBudgetV3() and getVramBudgetV4() resist 260+ adversarial keys', () => {
  const rng = mulberry32(0x268d0004);
  const protoBefore = snapshotObjectProto();
  const alphabet = '0123456789pkPK \t\n\r\0_-/\\.$[]{}()';

  const fixedInvalid = [
    ...NON_OBJECTS,
    ...PROTO_KEYS,
    '720p', '1080', '1080p\0', '1440P!', '4k\0', '4k4k', '2160p', '8k',
    Object.create(null),
    { toString: () => '1080p' },
    { valueOf: () => '4k' },
    '__PROTO__', 'CONSTRUCTOR', 'PROTOTYPE',
  ];

  // Canonical hits remain exact frozen references.
  for (const [input, key] of [
    ['1080p', '1080p'], [' 1080P\t', '1080p'],
    ['1440p', '1440p'], ['\n1440P ', '1440p'],
    ['4k', '4k'], ['4k ', '4k'], ['  4K  ', '4k'],
  ]) {
    assert.equal(getVramBudgetV3(input), VRAM_BUDGETS_V3[key]);
    assert.equal(getVramBudgetV4(input), VRAM_BUDGETS_V4[key]);
  }

  for (const bad of fixedInvalid) {
    assert.equal(getVramBudgetV3(bad), null);
    assert.equal(getVramBudgetV4(bad), null);
  }

  for (let i = 0; i < 260; i++) {
    const len = 1 + Math.floor(rng() * 14);
    let s = '';
    for (let j = 0; j < len; j++) s += alphabet[Math.floor(rng() * alphabet.length)];
    const norm = s.trim().toLowerCase();
    const expectedV3 = Object.prototype.hasOwnProperty.call(VRAM_BUDGETS_V3, norm) ? VRAM_BUDGETS_V3[norm] : null;
    const expectedV4 = Object.prototype.hasOwnProperty.call(VRAM_BUDGETS_V4, norm) ? VRAM_BUDGETS_V4[norm] : null;
    assert.equal(getVramBudgetV3(s), expectedV3, `v3 budget mismatch for ${JSON.stringify(s)}`);
    assert.equal(getVramBudgetV4(s), expectedV4, `v4 budget mismatch for ${JSON.stringify(s)}`);
  }

  assertObjectProtoClean(protoBefore, 'vram-budget-fuzz');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('lookup map own-property audit across slots, v3, and v4 (incl. null-proto vs Object.prototype)', () => {
  const rng = mulberry32(0x268e0005);
  const protoBefore = snapshotObjectProto();

  // Null-prototype maps: prototype keys strictly yield undefined.
  for (const slotMap of [UBO_BINDINGS_V3_BY_SLOT, UBO_BINDINGS_V4_BY_SLOT]) {
    assert.equal(Object.getPrototypeOf(slotMap), null);
    for (const k of PROTO_KEYS) {
      assert.equal(slotMap[k], undefined);
    }
    for (const bad of OVERSIZED_SLOTS_AND_MASKS) {
      if (typeof bad === 'number' && Number.isInteger(bad) && bad >= 0 && bad < MAX_UBO_BINDINGS) continue;
      assert.equal(slotMap[String(bad)], undefined);
    }
  }

  // Object.fromEntries maps: own-key lookups are exact; inherited Object.prototype keys leak (documented finding B9).
  const fromEntriesMaps = [
    TEXTURE_UNIT_BY_RESOURCE,
    UBO_BINDING_BY_NAME,
    TEXTURE_UNIT_V3_BY_RESOURCE,
    UBO_BINDING_V3_BY_NAME,
    RENDER_GRAPH_V3_PASS_BY_ID,
    TEXTURE_UNIT_V4_BY_RESOURCE,
    UBO_BINDING_V4_BY_NAME,
    RENDER_GRAPH_V4_PASS_BY_ID,
  ];
  for (const map of fromEntriesMaps) {
    assert.equal(Object.getPrototypeOf(map), Object.prototype);
    for (const k of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      assert.equal(Object.prototype.hasOwnProperty.call(map, k), false);
      assert.notEqual(map[k], undefined, 'current Object.fromEntries map inherits Object.prototype member');
    }
    assert.equal(map['__proto__'], Object.prototype);
    assert.equal(Object.prototype.hasOwnProperty.call(map, '__proto__'), false);
  }

  // Deterministic valid pass/UBO/resource round-trip lookups.
  for (let i = 0; i < 64; i++) {
    const p3 = pick(RENDER_GRAPH_V3_PASSES, rng);
    const p4 = pick(RENDER_GRAPH_V4_PASSES, rng);
    const u3 = pick(UBO_BINDINGS_V3, rng);
    const u4 = pick(UBO_BINDINGS_V4, rng);
    assert.equal(RENDER_GRAPH_V3_PASS_BY_ID[p3.id], p3);
    assert.equal(RENDER_GRAPH_V4_PASS_BY_ID[p4.id], p4);
    assert.equal(UBO_BINDING_V3_BY_NAME[u3.blockName], u3);
    assert.equal(UBO_BINDING_V4_BY_NAME[u4.blockName], u4);
    assert.ok(UBO_BINDINGS_V3_BY_SLOT[u3.binding].includes(u3));
    assert.ok(UBO_BINDINGS_V4_BY_SLOT[u4.binding].includes(u4));
  }

  assertObjectProtoClean(protoBefore, 'lookup-maps');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('fixed validator bugs regression checks (B1-B7, B14) & remaining characterizations (B8, B11-B13)', () => {
  const protoBefore = snapshotObjectProto();

  // B1 (fixed): Symbol or Object.create(null) blockName/block_name in pass.ubos object entry returns ok=false without throwing.
  assertStructuredFailure(validateGraphV3({ passes: [{ id: 'P1', ubos: [{ binding: 0, blockName: Symbol('s') }] }] }), 'B1-v3-sym');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'P1', ubos: [{ binding: 0, blockName: Symbol('s') }] }] }), 'B1-v4-sym');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'P1', ubos: [{ binding: 0, block_name: Symbol('s') }] }] }), 'B1-v4-snake-sym');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'P1', ubos: [{ binding: 0, blockName: Object.create(null) }] }] }), 'B1-v4-nullproto');

  // B2 (fixed): Non-number pass.order (BigInt, Symbol, Object.create(null)) returns ok=false without throwing inside sortQueue().
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'A', order: 1n }, { id: 'B', order: 2 }] }), 'B2-v4-bigint-num');
  assertStructuredFailure(validateGraphV3({ passes: [{ id: 'A', order: 1n }, { id: 'B', order: 2n }] }), 'B2-v3-bigint-bigint');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'A', order: Symbol('o') }, { id: 'B', order: 2 }] }), 'B2-v4-sym');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'A', order: Object.create(null) }, { id: 'B', order: 1 }] }), 'B2-v4-nullproto');

  // B3 (fixed): Object.create(null) passed to diagnostic formatting returns ok=false cleanly across all three modules.
  assertStructuredFailure(validatePassBindings({ textures: [{ unit: Object.create(null) }] }), 'B3-slots-tex-unit');
  assertStructuredFailure(validatePassBindings({ ubos: [{ binding: Object.create(null) }] }), 'B3-slots-ubo-binding');
  assertStructuredFailure(validatePassBindings({ inputs: { '0': { samplerType: Object.create(null) } } }), 'B3-slots-sampler-type');
  assertStructuredFailure(validateGraphV4({ uboBindings: [{ binding: Object.create(null) }] }), 'B3-v4-ubo-binding');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'P1', dependsOn: [Object.create(null)] }] }), 'B3-v4-dep');
  assertStructuredFailure(validateGraphV4({ hardwareLimits: { maxTextureImageUnitsGuaranteed: Object.create(null), maxUboBindingsWebgl2Min: MAX_UBO_BINDINGS } }), 'B3-v4-hw-limit');

  // B4 (fixed): Own enumerable "__proto__" key in vramBudgets is preserved via null-prototype copy and rejected as invalid preset.
  const evilVram = JSON.parse('{"__proto__":{"width":-1,"height":-1,"targets":[]}}');
  const b4v3 = validateGraphV3({ vramBudgets: evilVram });
  const b4v4 = validateGraphV4({ vramBudgets: evilVram });
  assertStructuredFailure(b4v3, 'B4-v3-proto-vram');
  assert.equal(b4v3.stats.vramPresetCount, 1);
  assert.ok(b4v3.errors.some((e) => e.code === 'invalid-vram-dimensions' && e.preset === '__proto__'));
  assertStructuredFailure(b4v4, 'B4-v4-proto-vram');
  assert.equal(b4v4.stats.vramPresetCount, 1);
  assert.ok(b4v4.errors.some((e) => e.code === 'invalid-vram-dimensions' && e.preset === '__proto__'));

  // B5 (fixed): options=null defaults cleanly to {} across all three modules without throwing.
  assert.equal(validatePassBindings({ id: 'P1' }, null).ok, true);
  assert.equal(validateGraphV3(RENDER_GRAPH_V3, null).ok, true);
  assert.equal(validateGraphV4(RENDER_GRAPH_V4, null).ok, true);

  // B6 (fixed): v3/v4 reject non-array textures/samplers and sparse array holes (matching slots.mjs).
  assert.equal(validatePassBindings({ id: 'P1', textures: 'not-an-array' }).ok, false);
  assertStructuredFailure(validateGraphV3({ passes: [{ id: 'P1', samplers: 42 }] }), 'B6-v3-samplers-nonarray');
  assertStructuredFailure(validateGraphV4({ passes: [{ id: 'P1', textures: 'not-an-array' }] }), 'B6-v4-textures-nonarray');
  const b6Sparse = validateGraphV4({ passes: [{ id: 'P1', textures: new Array(3) }] });
  assertStructuredFailure(b6Sparse, 'B6-v4-textures-sparse');
  assert.equal(b6Sparse.errors.filter((e) => e.code === 'texture-unit-out-of-range').length, 3);

  // B7 (fixed): Non-integer pass.order is rejected with invalid-pass-order across v3/v4.
  for (const badOrder of [NaN, 1.5, '1', Infinity, -Infinity]) {
    const r3 = validateGraphV3({ passes: [{ id: 'A', order: badOrder, dependsOn: ['B'] }, { id: 'B', order: 10 }] });
    const r4 = validateGraphV4({ passes: [{ id: 'A', order: badOrder, dependsOn: ['B'] }, { id: 'B', order: 10 }] });
    assertStructuredFailure(r3, `B7-v3-order-${String(badOrder)}`);
    assert.ok(r3.errors.some((e) => e.code === 'invalid-pass-order' && e.passId === 'A'));
    assertStructuredFailure(r4, `B7-v4-order-${String(badOrder)}`);
    assert.ok(r4.errors.some((e) => e.code === 'invalid-pass-order' && e.passId === 'A'));
  }

  // B8: Unknown VRAM target tier is silently ignored when known tier sums match.
  const vramUnknownTier = deepClone(VRAM_BUDGETS_V4);
  vramUnknownTier['1080p'].targets.push({ name: 'rogue', tier: 'unknown_tier', bytes: 999999999 });
  assert.equal(validateGraphV4({ vramBudgets: vramUnknownTier }).ok, true);

  // B11: Non-string uboBlocks entries silently become null.
  assert.equal(validateGraphV4({ passes: [{ id: 'P1', ubos: [0], uboBlocks: [Symbol('u')] }] }).ok, true);

  // B12: Non-string object-form input resource silently ignored.
  assert.equal(validateGraphV4({ passes: [{ id: 'P1', inputs: { '0': { resource: Symbol('r') } } }] }).ok, true);

  // B13: Missing UBO layout field silently defaults to 'std140' inside normalizeUboEntry().
  const missingLayout = cloneGraphV3();
  delete missingLayout.uboBindings[0].layout;
  assert.equal(validateGraphV3(missingLayout).ok, true);

  // B14 (fixed): Explicit null on any top-level section fails ok=false instead of falling back to built-in registry.
  for (const field of ['hardwareLimits', 'textureUnits', 'uboBindings', 'passes', 'vramBudgets']) {
    assertStructuredFailure(validateGraphV3({ [field]: null }), `B14-v3-${field}`);
    assertStructuredFailure(validateGraphV4({ [field]: null }), `B14-v4-${field}`);
  }

  assertObjectProtoClean(protoBefore, 'known-bugs');
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
});

test('final invariant: canonical exports remain byte-for-byte identical and deeply frozen after all fuzzing', () => {
  assert.deepEqual(snapshotCanonicalExports(), INITIAL_CANONICAL_SNAPSHOT);
  assertAllExportsFrozen();
  assertObjectProtoClean(INITIAL_PROTO_SNAPSHOT, 'final');
});
