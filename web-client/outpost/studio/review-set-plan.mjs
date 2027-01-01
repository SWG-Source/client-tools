// A local comparison of declarations. No child output can authorize deployment.
import { resolve } from 'node:path';
import { validateRef } from '../../public/outpost/model.mjs';
import { check, compare, fingerprint, loadDeclaration, recheckSource, sourceIndex } from './content-source.mjs';
import { plan as contentPlan } from './content-plan.mjs';
import { loadPackSource, masterAppend } from './pack-source.mjs';
import { plan as packPlan } from './pack-plan.mjs';

const pack = 'outpost-pack/1';
const kinds = [
  { schema: pack, field: 'items', load: loadPackSource, plan: packPlan },
  { schema: 'outpost-content/1', field: 'effects', load: sourceIndex, plan: contentPlan }
];
const owner = row => row.issuer + '/' + row.project;
const byOwner = (a, b) => compare(owner(a), owner(b));
const dependencyCodes = new Set(['DEPENDENCY', 'CYCLE', 'DEPENDENCY_CYCLE']);

// Only inspect the dispatch key, namespace and aggregate limits here. Each
// original, ordered declaration goes intact through its native planner.
function selection(files, side) {
  check(files.length <= 32, 'Choose at most 32 projects per side.');
  const seen = new Map();
  let total = 0;
  const rows = files.map((file, i) => {
    const label = side + ' declaration ' + (i + 1);
    const row = loadDeclaration(file, label);
    const kind = kinds.find(k => k.schema === row?.schema);
    check(kind && Array.isArray(row[kind.field]), label + ' must be an original pack or content declaration.');
    check(typeof row.issuer === 'string' && /^[a-f0-9]{64}$/.test(row.issuer), label + ' has an invalid issuer.');
    validateRef({ project: row.project, version: row.version });
    const id = owner(row);
    check(!seen.has(id), label + ' repeats project ' + id + ' from input ' + seen.get(id) + '. Choose one release and format.');
    seen.set(id, i + 1);
    total += row[kind.field].length;
    check(total <= 256, side + ' selection exceeds 256 combined items and effects.');
    return row;
  });
  return new Map(rows.sort(byOwner).map(row => [owner(row), row]));
}

// Follow exact child pins across the entire selection to explain broken
// chains, including edges that cannot be expressed by either planner alone.
function dependencies(projects, fail) {
  const reached = new Set(), required = new Set();
  for (const row of projects.values()) for (const pin of row.requires) required.add(owner(pin));
  function visit(key, path) {
    if (path.includes(key)) {
      fail('DEPENDENCY_CYCLE', key, 'Break the circular requirement.', [...path, key]);
      return;
    }
    if (reached.has(key)) return;
    reached.add(key);
    const row = projects.get(key);
    for (const pin of row.requires) {
      const id = owner(pin), target = projects.get(id);
      const chain = [...path, key, id];
      if (!target) fail('DEPENDENCY', id, 'Supply the missing pinned project.', chain);
      else {
        if (row.schema !== target.schema)
          fail('CROSS_FORMAT', id, 'Pack and content projects can coexist but cannot require each other.', chain);
        if (pin.version !== target.version || pin.sha256 !== target.sha256)
          fail('DEPENDENCY', id, 'Select the exact required version and declaration digest.', chain);
        visit(id, [...path, key]);
      }
    }
  }
  for (const key of projects.keys()) if (!required.has(key)) visit(key, []);
  for (const key of projects.keys()) visit(key, []);
}

function writes(change) {
  if (change.writes) return change.writes;
  return [
    'master/' + change.key, 'template/' + change.serverTemplate, 'template/' + change.sharedTemplate,
    'file/' + change.serverPath, 'file/' + change.sharedPath,
    'static_item_n/' + change.key, 'static_item_d/' + change.key
  ];
}

// Even without the original tree, the author reserved these exact names.
// Never infer a title or part template from a different release's inventory.
function declaredClaims(change) {
  const keys = change.writes
    ? change.writes.filter(key => /^(entitlement|relic|title-item|assembly)\//.test(key))
    : writes(change); // Pack output names depend only on issuer, project and local ID.
  return { target: change.target, writes: keys };
}

function compareOwnership(previous, current, unresolved, fail) {
  const slots = new Map(), partial = new Set();
  const previousIssue = fail('previous'), currentIssue = fail('current');
  function reserve(side, { target, writes }) {
    for (const key of writes) {
      if (!slots.has(key)) slots.set(key, { key, previous: [], current: [] });
      slots.get(key)[side].push(target);
    }
  }
  for (const group of unresolved) for (const claim of group.claims) {
    reserve('previous', claim);
    for (const key of claim.writes) partial.add(key);
  }
  for (const [side, plans] of [['previous', previous], ['current', current]]) {
    for (const plan of plans) for (const change of plan.changes) {
      if (change.after) reserve(side, { target: change.target, writes: writes(change) });
    }
  }
  const reservations = [...slots.values()].sort((a, b) => compare(a.key, b.key));
  for (const slot of reservations) {
    slot.previous.sort(compare);
    if (slot.previous.length > 1 && partial.has(slot.key))
      previousIssue('WRITER_COLLISION', slot.key, 'Resolve competing prior declarations from ' + slot.previous.join(', ') + '.');
    if (slot.previous.length && slot.current.some(writer => !slot.previous.includes(writer)))
      currentIssue('OWNER_CHANGED', slot.key, 'Reconcile the prior owner before assigning this resource to another writer.');
  }
  for (const plan of current) for (const change of plan.changes) {
    if (!change.writes || !change.after) continue;
    const { item, relic, parts, reward } = change.after;
    for (const key of parts ? [...parts, reward] : [item ?? relic]) {
      if (slots.get('master/' + key)?.current.length)
        currentIssue('UNMERGED_ITEM', change.target, 'Resolve ' + key + ' in an approved merged inventory before using it in an effect.');
    }
  }
  return reservations;
}

export function reviewSet({ dsrc, declaration, previous = [], previousDsrc }) {
  check(declaration.length > 0, 'Choose at least one current declaration.');
  check(!previousDsrc || previous.length, 'Use --previous-dsrc with at least one --previous declaration.');
  const now = selection(declaration, 'Current'), then = selection(previous, 'Previous');
  const conflicts = [], holds = [], plans = [], priorPlans = [], sources = new Map();
  const missingHistory = [...now.keys()].filter(key => !then.has(key)), unresolvedHistory = [];
  const fail = side => (code, key, message, via = []) => conflicts.push({ side, code, key, message, via });
  const block = fail('current');
  let proposedMasterBytes = null;
  holds.push({ code: 'OPERATOR_REVIEW', message: 'An operator must verify history, ownership, compiled outputs, deployment and recovery.' });
  for (const [key, old] of then) {
    const replacement = now.get(key);
    if (!replacement) block('PROJECT_REMOVED', key, 'Review whole-project retirement and saved references separately.');
    else if (replacement.schema !== old.schema)
      block('FORMAT_CHANGED', key, 'A project changing its declaration format needs an explicit migration.');
  }

  function inspect(side, rows, root) {
    const historical = side === 'previous', files = new Map(), projects = new Map();
    const issue = fail(side);
    for (const kind of kinds) {
      const selected = [...rows.values()].filter(row => row.schema === kind.schema);
      if (!selected.length) continue;
      const prior = historical ? [] : selected.map(row => then.get(owner(row))).filter(row => row?.schema === kind.schema);
      const sourceKey = kind.schema + '/' + resolve(root);
      if (!sources.has(sourceKey)) sources.set(sourceKey, { index: kind.load(root), kind, root });
      const { index } = sources.get(sourceKey);
      let plan = kind.plan(index, selected, prior);
      check(plan.deployable === false && ['held', 'conflict'].includes(plan.status), 'Unexpected child review status.');
      for (const row of plan.packages) projects.set(owner(row), { ...row, schema: kind.schema });
      for (const file of plan.source.files) {
        const existing = files.get(file.path);
        if (existing && (existing.bytes !== file.bytes || existing.sha256 !== file.sha256))
          issue('SOURCE_DISAGREEMENT', file.path, 'Both reviews must see the same bytes at this path.');
        files.set(file.path, file);
      }
      if (kind.schema === pack && !historical && plan.status === 'held')
        proposedMasterBytes = masterAppend(index, plan.changes).bytes;
      const stale = historical ? plan.packages.filter(row => row.mappingSha256 !== plan.source.mappingSha256) : [];
      if (stale.length) {
        const message = 'Supply the matching prior source tree for the unresolved releases. Their source-derived bindings remain unknown.';
        holds.push({ code: 'PREVIOUS_SOURCE', side, schema: kind.schema, message });
        if (previousDsrc) issue('PREVIOUS_SOURCE_CHANGED', kind.schema, message);
        const unknown = new Set(stale.map(owner));
        const claims = plan.changes.filter(change => change.after &&
          unknown.has(change.target.slice(0, change.target.lastIndexOf('/')))).map(declaredClaims);
        unresolvedHistory.push({ schema: kind.schema, packages: stale, claims, examinedMappingSha256: plan.source.mappingSha256 });
        const matched = selected.filter(row => !unknown.has(owner(row)));
        if (!matched.length) continue;
        // Recompute source-dependent checks from the supported subset only.
        // The full set of pins is checked once, across all projects, below.
        plan = kind.plan(index, matched, []);
      }
      (historical ? priorPlans : plans).push(plan);
      for (const row of plan.conflicts)
        if (!dependencyCodes.has(row.code)) issue(row.code, row.key, row.message);
      for (const hold of plan.holds) holds.push({ ...hold, side, schema: kind.schema });
    }
    dependencies(projects, issue);
  }

  inspect('previous', then, previousDsrc ?? dsrc);
  inspect('current', now, dsrc);
  const reservations = compareOwnership(priorPlans, plans, unresolvedHistory, fail);
  // Individual reads pin one file at a time. Recheck selection, mappings
  // and output occupancy before returning a review spanning multiple inputs.
  for (const { index, kind, root } of sources.values()) recheckSource(kind.load, root, index);
  const same = (map, files, side) => fingerprint([...map]) === fingerprint([...selection(files, side)]);
  check(same(now, declaration, 'Current') && same(then, previous, 'Previous'), 'Declarations changed during review. Retry.');
  const result = {
    schema: 'outpost-review-set/1', status: conflicts.length ? 'conflict' : 'held', deployable: false,
    plans, priorPlans, missingHistory, unresolvedHistory, proposedMasterBytes, reservations, conflicts, holds
  };
  return { ...result, reviewSha256: fingerprint(result) };
}
