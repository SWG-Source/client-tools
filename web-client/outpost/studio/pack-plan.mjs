// Pack identity belongs to the issuer and project. Neither a localized name
// nor the order of files on the command line determines a physical target.
import { validateItems } from '../../public/outpost/operations/decoration-items.mjs';
import { compareVersions, stable, validateRef } from '../../public/outpost/model.mjs';
import { check, compare, fingerprint, masterLimits } from './content-source.mjs';
import { master, masterAppend, shared, server } from './pack-source.mjs';

const schema = 'outpost-pack/1';
const hex = text => typeof text === 'string' && /^[0-9a-f]{64}$/.test(text);
const owner = row => row.issuer + '/' + row.project;
const byOwner = (a, b) => compare(owner(a), owner(b));
const pin = ['issuer', 'project', 'version'];

function fields(row, expected, label) {
  check(row && typeof row === 'object' && !Array.isArray(row) &&
    expected.length === Object.keys(row).length && expected.every(key => Object.hasOwn(row, key)),
    label + ' must contain exactly ' + expected.join(', ') + '.');
}

function identity(row) {
  check(hex(row.issuer), 'The issuer must be a lowercase 32-byte hex publisher ID.');
  validateRef({ project: row.project, version: row.version });
}

function validate(row, label) {
  fields(row, ['schema', ...pin, 'mappingSha256', 'requires', 'items'], label);
  check(row.schema === schema && hex(row.mappingSha256), label + ' must pin the ' + schema + ' source mapping.');
  identity(row);
  check(Array.isArray(row.requires) && row.requires.length <= 16, label + ' supports up to 16 dependencies.');
  const seen = new Set([owner(row)]);
  for (const dependency of row.requires) {
    fields(dependency, [...pin, 'sha256'], 'Required project');
    identity(dependency);
    check(hex(dependency.sha256) && !seen.has(owner(dependency)), 'Pin each other project once by exact release and SHA-256.');
    seen.add(owner(dependency));
  }
  validateItems(row.items,label);
  return row;
}

export function draft(index, { issuer, project, version }, items) {
  check(!index.inventory.baseIssues.length, 'Review the missing or changed furniture templates in inventory before drafting.');
  const row = validate({ schema, issuer, project, version, mappingSha256: index.inventory.source.mappingSha256,
    requires: [], items }, 'Draft');
  for (const item of row.items)
    check(index.approved.has(item.archetype), 'Choose a reviewed inventory key for ' + item.id + '.');
  check(Buffer.byteLength(stable(row)) <= 65536, 'Draft exceeds the 64 KiB declaration limit. Reduce the batch.');
  return row;
}

function packagesOf(rows, label) {
  check(rows.length <= 32, 'Supply at most 32 declarations per side.');
  let total = 0;
  const map = new Map();
  for (const [i, input] of rows.entries()) {
    const row = validate(input, label + ' ' + (i + 1));
    total += row.items.length;
    check(total <= 256, label + ' exceeds 256 items across projects.');
    check(!map.has(owner(row)), 'Choose one release per publisher and project on each side.');
    map.set(owner(row), { ...row, sha256: fingerprint(row) });
  }
  return new Map([...map.entries()].sort(([a], [b]) => compare(a, b)));
}

function binding({ issuer, project }, id) {
  const scope = fingerprint({ issuer, project }).slice(0, 20);
  const slug = id.replaceAll('-', '_');
  const key = 'item_op_' + scope + '_' + slug;
  const path = 'object/tangible/outpost/op_' + scope + '/';
  const leaf = 'deco_' + slug;
  const serverName = path + leaf, sharedName = path + 'shared_' + leaf;
  return {
    key, serverPath: server + serverName + '.tpf', sharedPath: shared + sharedName + '.tpf',
    serverTemplate: serverName + '.iff', sharedTemplate: sharedName + '.iff'
  };
}

const holds = [
  { code: 'AUTHORITY', message: 'Verify publisher enrollment, release identity, source revision, artwork rights and redistribution permission.' },
  { code: 'ASSETS', message: 'Resolve each APT through the actual client mounts. Review every LOD, shader, texture, bound, collision surface and existing user.' },
  { code: 'CATALOG', message: 'Check all object and item registries, CRC collisions, supplemental stats, no-trade tables and item behavior across the complete galaxy.' },
  { code: 'LOCALIZATION', message: 'Allocate each new key in the real static_item_n and static_item_d tables. Preserve existing IDs and counters. The additions have provisional IDs. Import translations only handles matching rows.' },
  { code: 'BUILD', message: 'Compile the merged master table and both template roles. Rebuild server and client template registries and string tables with the matching tools.' },
  { code: 'DELIVERY', donorNoTradeCopied: false, transferPolicy: 'unresolved', grants: false, travel: false,
    message: 'The donor’s item.special.nomove and noTrade restrictions are absent from the new row. Review script/library/utils.java isItemNoDrop and require an explicit transfer, grant, storage and placement policy. No redemption, distribution or travel is supplied.' },
  { code: 'PERSISTENCE', message: 'Review old item versions, save migration, recovery and rollback. Verify actual placement, behavior and persistence in the authorized live galaxy.' }
];

export function plan(index, declarations, previous) {
  const current = packagesOf(declarations, 'Declaration'), prior = packagesOf(previous, 'Previous release');
  check(current.size > 0, 'Supply at least one declaration.');
  for (const key of prior.keys()) check(current.has(key), 'A previous project has no replacement. Review whole-project retirement separately.');
  const conflicts = [], changes = [], packages = [], reservations = new Map();
  const conflict = (code, key, message) => conflicts.push({ code, key, message });
  const { source, baseIssues } = index.inventory;
  for (const issue of baseIssues) conflict('INHERITANCE', issue.path, issue.message);
  const active = new Set(), visited = new Set();
  function visit(key) {
    if (active.has(key)) return conflict('CYCLE', key, 'A required project depends on itself through the release graph.');
    if (!current.has(key) || visited.has(key)) return;
    active.add(key);
    for (const dep of [...current.get(key).requires].sort(byOwner)) visit(owner(dep));
    active.delete(key);
    visited.add(key);
  }

  for (const [key, row] of current) {
    visit(key);
    const old = prior.get(key);
    const { issuer, project, version, mappingSha256, sha256 } = row;
    const requires = [...row.requires].sort(byOwner);
    const sourceComparisonRequired = Boolean(old && old.mappingSha256 !== mappingSha256);
    packages.push({ issuer, project, version, mappingSha256, sha256, requires, sourceComparisonRequired,
      previous: old ? { version: old.version, sha256: old.sha256, mappingSha256: old.mappingSha256 } : null });
    if (source.mappingSha256 !== mappingSha256)
      conflict('SOURCE_CHANGED', key, 'Recheck the source inventory and advance the release after reviewing any changes.');
    if (old) {
      const order = compareVersions(version, old.version);
      if (order < 0 || (!order && sha256 !== old.sha256))
        conflict('REVISION', key, 'Keep a released declaration intact or increase its version.');
    }
    for (const dep of requires) {
      const selected = current.get(owner(dep));
      if (selected?.sha256 !== dep.sha256 || selected.version !== dep.version)
        conflict('DEPENDENCY', key, 'Supply the pinned revision and digest for ' + owner(dep) + '.');
    }
    const priorItems = new Map((old?.items ?? []).map(item => [item.id, item]));
    const items = new Map(row.items.map(item => [item.id, item]));
    for (const id of [...new Set([...priorItems.keys(), ...items.keys()])].sort(compare)) {
      const before = priorItems.get(id) ?? null, after = items.get(id) ?? null;
      const target = key + '/' + id;
      // A previous declaration pins a mapping but does not include its source.
      // Identical author text cannot establish an unchanged binding after drift.
      const action = !before ? 'add' : !after ? 'retire' : stable(before) !== stable(after) ? 'change' :
        sourceComparisonRequired ? 'compare' : 'keep';
      const needs = sourceComparisonRequired ? ['SOURCE_COMPARISON'] : [];
      if (action === 'change' || action === 'retire') needs.push('RETIREMENT');
      const names = binding(row, id);
      const archetype = after ? index.approved.get(after.archetype) ?? null : null;
      changes.push({ target, action, before, after, ...names, archetype, needs });
      for (const slot of [names.key, names.serverTemplate, names.sharedTemplate]) {
        const writer = reservations.get(slot);
        if (writer) conflict('COLLISION', slot, writer + ' and ' + target + ' require the same identity.');
        else reservations.set(slot, target);
      }
      if (!after) {
        conflict('RETIREMENT', target, 'A removed item needs an explicit migration. This compiler only proposes new source files.');
        continue;
      }
      if (!archetype) conflict('ARCHETYPE', target, 'No approved pair of leaf templates for ' + after.archetype + '.');
      if (index.table.keys.has(names.key)) conflict('MASTER_KEY', target, 'The generated master key already exists.');
      for (const name of [names.serverTemplate, names.sharedTemplate])
        if (index.table.templates.has(name)) conflict('TEMPLATE', target, 'Already referenced by the master table · ' + name);
      for (const path of [names.serverPath, names.sharedPath])
        if (index.occupied(path)) conflict('FILE', target, 'Existing file, folded alias or unsafe directory · ' + path);
    }
  }
  if (index.table.keys.size + changes.filter(row => row.after).length > masterLimits.rows)
    conflict('CAPACITY', master, 'The combined master table exceeds 32,768 data rows. Reduce the pack.');
  if (!conflicts.length && masterAppend(index, changes).bytes > masterLimits.bytes)
    conflict('CAPACITY', master, 'The combined master table exceeds 8 MiB. Reduce the pack.');
  const review = [...holds];
  if (packages.some(row => row.sourceComparisonRequired))
    review.push({ code: 'SOURCE_COMPARISON', message: 'Compare the old and current source inventories. The mapping changed and the earlier item bindings remain unverified.' });
  if (changes.some(row => row.needs.includes('RETIREMENT')))
    review.push({ code: 'RETIREMENT', message: 'Reconcile existing instances, ownership and saved references before changing or retiring an item.' });
  const result = {
    schema: 'outpost-pack-plan/1', status: conflicts.length ? 'conflict' : 'held', deployable: false,
    source, packages, changes, conflicts, holds: review
  };
  return { ...result, planSha256: fingerprint(result) };
}
