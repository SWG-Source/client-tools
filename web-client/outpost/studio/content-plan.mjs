// Compose declarations into a review. All durable state belongs to the galaxy.
import { assertId, compareVersions, stable, validateRef } from '../../public/outpost/model.mjs';
import { check, compare, fingerprint, keyPattern, objectiveTypes } from './content-source.mjs';

const schema = 'outpost-content/1';
const pinKeys = ['issuer', 'project', 'version'];
const namespace = pin => pin.issuer + '/' + pin.project;
const hex = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const id = s => typeof s === 'string' && keyPattern.test(s);
const byId = (a, b) => compare(a.id, b.id);
const effects = {
  'title-decoration': ['item', 'entitlement', 'claim'],
  assembly: ['set', 'parts', 'reward', 'settlement'],
  'chronicler-objective': ['relic', 'objective', 'use']
};

// Each entry identifies the proposed galaxy interfaces the operator must review.
// No build is assumed to expose them.
const contracts = {
  'title-decoration': ['galaxy.template/1', 'galaxy.interaction/1', 'galaxy.grant/1', 'galaxy.progression/1'],
  assembly: ['galaxy.interaction/1', 'galaxy.assembly/1', 'galaxy.grant/1'],
  'chronicler-objective': ['galaxy.interaction/1', 'galaxy.quest/1', 'galaxy.grant/1']
};

function fields(row, keys, path) {
  check(row && typeof row === 'object' && !Array.isArray(row) &&
    Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key)),
  `${path} must contain exactly ${keys.join(', ')}.`);
}

function pin(row, path) {
  check(hex(row.issuer), `${path}.issuer must be a lowercase 32-byte hex publisher ID.`);
  validateRef({ project: row.project, version: row.version });
}

function validateEffect(row, path) {
  check(typeof row?.kind === 'string' && Object.hasOwn(effects, row.kind),
    `${path}.kind must be title-decoration, assembly or chronicler-objective.`);
  fields(row, ['id', 'kind', ...effects[row.kind]], path);
  assertId(row.id);
  switch (row.kind) {
    case 'title-decoration':
      assertId(row.entitlement);
      check(id(row.item) && row.claim === 'owner-once-keep',
        `${path} requires a master item key and the owner-once-keep claim.`);
      break;
    case 'assembly':
      check((row.set === null || id(row.set)) && id(row.reward) &&
        Array.isArray(row.parts) && row.parts.length === 4 && row.parts.every(id) &&
        new Set(row.parts).size === 4 && row.settlement === 'retain-and-mark',
      `${path} requires a set key or null, four distinct item keys, a reward key and retain-and-mark settlement.`);
      break;
    case 'chronicler-objective':
      check(id(row.relic) && objectiveTypes.has(row.objective) && row.use === 'one',
        `${path} requires a relic key, an approved objective family and use set to one.`);
      break;
  }
}

function validate(row, label) {
  fields(row, ['schema', ...pinKeys, 'mappingSha256', 'requires', 'effects'], label);
  check(row.schema === schema, `${label} requires schema ${schema}.`);
  pin(row, label);
  check(hex(row.mappingSha256), `${label}.mappingSha256 must pin the inventory mapping.`);
  check(Array.isArray(row.requires) && row.requires.length <= 16, `${label} accepts up to 16 required releases.`);
  const seen = new Set();
  for (const [i, dependency] of row.requires.entries()) {
    const path = `${label}.requires[${i}]`;
    fields(dependency, [...pinKeys, 'sha256'], path);
    pin(dependency, path);
    const key = namespace(dependency);
    check(hex(dependency.sha256) && key !== namespace(row) && !seen.has(key),
      `${path} must pin a different project once by release SHA-256.`);
    seen.add(key);
  }
  check(Array.isArray(row.effects) && row.effects.length >= 1 && row.effects.length <= 64,
    `${label} requires 1–64 effects.`);
  seen.clear();
  for (const [i, effect] of row.effects.entries()) {
    validateEffect(effect, `${label}.effects[${i}]`);
    check(!seen.has(effect.id), `${label} repeats effect ID ${effect.id}.`);
    seen.add(effect.id);
  }
  return row;
}

export function draft(index, options) {
  const { issuer, project, version, id: local, title, assembly, objective, entitlement } = options;
  const selectors = [title, assembly, objective].filter(v => v !== undefined);
  check(selectors.length === 1 && id(selectors[0]), 'Choose exactly one inventory key with --title, --assembly or --objective.');
  check(Boolean(title) === (entitlement !== undefined), '--entitlement is required only with --title.');
  let effect;
  if (title) {
    check(index.items.get(title)?.role === 'title-decoration', 'Choose a title-decoration key from inventory.');
    effect = { id: local, kind: 'title-decoration', item: title, entitlement, claim: 'owner-once-keep' };
  } else if (assembly) {
    const recipe = index.recipes.get(assembly);
    check(recipe?.rewardResolved && recipe.parts.every(Boolean),
      'Choose an existing set with four uniquely resolved parts and a known reward.');
    effect = { id: local, kind: 'assembly', set: assembly, parts: recipe.parts,
      reward: recipe.reward, settlement: 'retain-and-mark' };
  } else {
    const relic = index.items.get(objective);
    check(relic?.role === 'chronicler-objective', 'Choose a chronicler-objective relic key from inventory.');
    effect = { id: local, kind: 'chronicler-objective', relic: objective, objective: relic.objective, use: 'one' };
  }
  return validate({ schema, issuer, project, version, mappingSha256: index.source.mappingSha256,
    requires: [], effects: [effect] }, 'Draft');
}

function releases(rows, label) {
  const result = new Map();
  let count = 0;
  for (const [i, row] of rows.entries()) {
    validate(row, `${label} ${i + 1}`);
    const key = namespace(row);
    check(!result.has(key), `${label} repeats project ${key}. Supply one release per namespace.`);
    count += row.effects.length;
    check(count <= 256, `${label} exceeds 256 combined effects.`);
    result.set(key, { ...row, sha256: fingerprint(row) });
  }
  return new Map([...result].sort(([a], [b]) => compare(a, b)));
}

// Record competing writers even when their proposed values match. The operator
// must know which publisher owns durable state before either project can retire.
function owners() {
  const claims = new Map();
  function claim(key, owner) {
    if (!claims.has(key)) claims.set(key, new Set());
    claims.get(key).add(owner);
  }
  return { claim, claims };
}

function findCycles(graph, report) {
  const done = new Set(), trail = [];
  function visit(node) {
    const i = trail.indexOf(node);
    if (i >= 0) { report(trail.slice(i).concat(node)); return; }
    if (done.has(node)) return;
    trail.push(node);
    for (const next of [...(graph.get(node) ?? [])].sort()) visit(next);
    trail.pop();
    done.add(node);
  }
  for (const node of [...graph.keys()].sort()) visit(node);
}

const requirements = {
  REVIEW_SOURCE: 'Verify the source revision, publisher identity, licensing and the client and server build pair.',
  SOURCE_COMPARISON: 'Compare the prior and proposed table snapshots by key. Check templates, handlers and recipe slots before relying on a retained declaration.',
  RUNTIME_SAVE: 'Require an operator-reviewed runtime adapter, atomic settlement, save migration, retry and recovery evidence.',
  TITLE_BINDING: 'Bind the requested entitlement to the approved collection slot and alternate titles. Confirm the object owner can claim in inventory once per instance and retain the decoration.',
  ASSEMBLY_BINDING: 'Verify the combine flag and set mapping on every exact instance. Reserve four eligible items and output capacity, then retain and mark the inputs in the same transaction as the grant.',
  NEW_SET: 'Assign a protected set key, register the four templates and map their eligibility before use.',
  RELIC_BINDING: 'Verify the collection, slot, owner, stack and Quest Builder capacity. Preserve the slot reserve and atomically exchange one eligible relic for one usable credit.',
  RETIREMENT: 'Reconcile existing items, earned rights and accepted quests before retiring or changing any effect.'
};

export function plan(index, declarations, previous = []) {
  check(declarations.length >= 1 && declarations.length <= 32 && previous.length <= 32,
    'Supply 1–32 declarations and at most 32 previous releases.');
  const current = releases(declarations, 'Declaration'), prior = releases(previous, 'Previous release');
  const conflicts = [], changes = [], packages = [];
  const needs = new Set(['REVIEW_SOURCE', 'RUNTIME_SAVE']);
  const { claims, claim: register } = owners();
  const dependencies = new Map(), conversions = new Map();
  const byTemplate = new Map();
  for (const recipe of index.recipes.values()) {
    for (const template of recipe.templates) {
      if (!byTemplate.has(template)) byTemplate.set(template, new Set());
      byTemplate.get(template).add(recipe.key);
    }
  }
  const conflict = (code, key, message) => conflicts.push({ code, key, message });

  for (const key of prior.keys()) {
    check(current.has(key), `Previous release ${key} has no replacement. Plan whole-project retirement separately.`);
  }
  for (const [key, row] of current) {
    const priorRow = prior.get(key);
    const { issuer, project, version, mappingSha256, sha256, requires } = row;
    // A package digest identifies its declarations. Matching effect text cannot
    // establish that an external source key still resolves to the same object.
    const sourceComparisonRequired = Boolean(priorRow && priorRow.mappingSha256 !== mappingSha256);
    if (sourceComparisonRequired) needs.add('SOURCE_COMPARISON');
    const pins = [...requires].sort((a, b) => compare(namespace(a), namespace(b)));
    packages.push({ issuer, project, version, sha256, mappingSha256, sourceComparisonRequired, requires: pins,
      previous: priorRow ? { version: priorRow.version, sha256: priorRow.sha256, mappingSha256: priorRow.mappingSha256 } : null });
    if (mappingSha256 !== index.source.mappingSha256)
      conflict('SOURCE_CHANGED', key, 'Source tables differ from the declared inventory. Review the changes and issue a fresh release.');
    if (priorRow) {
      const order = compareVersions(version, priorRow.version);
      if (order < 0 || (!order && sha256 !== priorRow.sha256))
        conflict('REVISION', key, 'The new declaration must preserve an existing revision exactly or advance its version.');
    }
    dependencies.set(key, pins.map(namespace));
    for (const dep of pins) {
      const other = current.get(namespace(dep));
      if (!other || other.version !== dep.version || other.sha256 !== dep.sha256)
        conflict('DEPENDENCY', key, `Supply the exact declared revision and digest for ${namespace(dep)}.`);
    }

    const old = new Map((priorRow?.effects ?? []).map(e => [e.id, e]));
    for (const effect of [...row.effects].sort(byId)) {
      const target = key + '/' + effect.id;
      const before = old.get(effect.id) ?? null;
      old.delete(effect.id);
      const action = !before ? 'add' : stable(before) !== stable(effect) ? 'change'
        : sourceComparisonRequired ? 'compare' : 'keep';
      if (before && before.kind !== effect.kind)
        conflict('KIND_CHANGED', target, 'Use a new effect ID when changing the durable behavior type.');
      const entry = { target, action, before, after: effect, contracts: contracts[effect.kind],
        sourceItems: [], sourceSet: null, writes: [], needs: [] };
      changes.push(entry);
      const claim = slot => {
        register(slot, target);
        if (!entry.writes.includes(slot)) entry.writes.push(slot);
      };
      const need = code => { needs.add(code); entry.needs.push(code); };
      if (sourceComparisonRequired) need('SOURCE_COMPARISON');
      if (action === 'change') need('RETIREMENT');
      const lookup = (itemKey, role) => {
        const item = index.items.get(itemKey);
        if (!item) {
          conflict('ITEM_MISSING', target, `No supported master item mapping for ${itemKey}.`);
          return null;
        }
        entry.sourceItems.push(item);
        if (role && item.role !== role)
          conflict('ITEM_ROLE', target, `${itemKey} does not have the required ${role} binding.`);
        return item;
      };

      if (effect.kind === 'title-decoration') {
        need('TITLE_BINDING');
        const item = lookup(effect.item, 'title-decoration');
        entry.entitlement = key + '/entitlements/' + effect.entitlement;
        claim('entitlement/' + entry.entitlement);
        claim('title-item/' + effect.item);
        if (item) claim('title-template/' + item.template);
      } else if (effect.kind === 'chronicler-objective') {
        need('RELIC_BINDING');
        const item = lookup(effect.relic, 'chronicler-objective');
        if (item?.role === 'chronicler-objective' && item.objective !== effect.objective)
          conflict('OBJECTIVE_FAMILY', target, `${item.key} is mapped to ${item.objective}.`);
        // Many relic keys legitimately share one generic server template.
        claim('relic/' + effect.relic);
      } else {
        need('ASSEMBLY_BINDING');
        const recipe = index.recipes.get(effect.set);
        claim('assembly/' + (effect.set ?? target));
        if (effect.set === null) need('NEW_SET');
        else {
          if (!recipe) conflict('SET_MISSING', target, `Set ${effect.set} is absent from combine_item.tab.`);
          else {
            entry.sourceSet = recipe;
            if (!recipe.rewardResolved || recipe.reward !== effect.reward)
              conflict('SET_REWARD', target, `Expected existing reward ${recipe.reward} for ${recipe.key}.`);
          }
        }
        const reward = lookup(effect.reward);
        const slots = new Set();
        for (const [slot, part] of effect.parts.entries()) {
          const item = lookup(part, 'assembly-part');
          if (!item) continue;
          if (index.aliases.get(item.template).length !== 1)
            conflict('PART_ALIAS', target, `More than one master item maps to the template for ${part}.`);
          if (slots.has(item.template)) conflict('PART_REPEATED', target, `Repeated variant for ${part}.`);
          slots.add(item.template);
          if (recipe && recipe.parts[slot] !== part)
            conflict('SET_SLOT', target, `${part} cannot resolve uniquely to template_${slot + 1} of ${recipe.key}.`);
          const bound = byTemplate.get(item.template);
          if (bound && (bound.size > 1 || !bound.has(effect.set)))
            conflict('PART_RESERVED', target, `${part} already participates in another source set. Require an explicit operator selection rule.`);
          claim('part-template/' + item.template);
          if (reward) {
            if (!conversions.has(item.template)) conversions.set(item.template, new Set());
            conversions.get(item.template).add(reward.template);
          }
        }
      }
    }

    for (const retired of [...old.values()].sort(byId)) {
      needs.add('RETIREMENT');
      changes.push({ target: key + '/' + retired.id, action: 'retire', before: retired, after: null,
        contracts: contracts[retired.kind], sourceItems: [], sourceSet: null, writes: [],
        needs: sourceComparisonRequired ? ['SOURCE_COMPARISON', 'RETIREMENT'] : ['RETIREMENT'] });
    }
  }
  for (const [key, writers] of claims) {
    if (writers.size > 1)
      conflict('WRITER_COLLISION', key, `Resolve competing declarations from ${[...writers].sort().join(', ')}.`);
  }
  findCycles(dependencies, cycle => conflict('DEPENDENCY_CYCLE', cycle[0], `Circular release dependency through ${cycle[1]}.`));
  findCycles(conversions, cycle => conflict('ASSEMBLY_CYCLE', cycle[0], `Circular assembly through ${cycle[1]}.`));
  changes.sort((a, b) => compare(a.target, b.target));
  conflicts.sort((a, b) => compare(a.key, b.key) || compare(a.code, b.code) || compare(a.message, b.message));
  const result = {
    schema: 'outpost-content-plan/1', status: conflicts.length ? 'conflict' : 'held', deployable: false,
    source: index.source, packages, changes, conflicts,
    holds: [...needs].sort().map(code => ({ code, message: requirements[code] }))
  };
  return { ...result, planSha256: fingerprint(result) };
}
