// Shared data planning for local authoring and the operator's compiler.
// This module does no I/O and accepts no executable instructions from a mod.
import { stable } from '../model.mjs';
import { adapters } from '../adapters/index.mjs';
import { assetMember, sharedInput } from './world.mjs';
import { exact } from './fields.mjs';
import { boundedArray, expand, maintenanceFormat, maximumEntries, policyFormat,
  roleFields, validateDefinitions } from './contracts.mjs';

const check = (ok,message) => { if (!ok) throw new Error(message); };
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const encoder = new TextEncoder();
const base = ['web.hud/1','web.palette/1','web.accent/1','web.painting/1','web.typography/1'];
const webIds = new Set([...base,...Object.keys(adapters)]);

export function projectIdentity({project,version,credit},sha256) {
  return {project,version,credit,sha256};
}

export function projectSet(available, documents) {
  const unique = new Set();
  const projects = [];
  const entries = new Map();
  for (const raw of boundedArray(documents, 1, 64, 'Project files')) {
    const checked = validateDefinitions(available, raw);
    const { project, version } = checked;
    check(!unique.has(project), `Choose one version of ${project} in this release.`);
    unique.add(project);
    projects.push(checked);
    for (const entry of checked.entries) {
      const name = project + '.' + entry.name;
      check(!entries.has(name) && entries.size < maximumEntries, 'Duplicate entry or too many operations.');
      entries.set(name, { entry, project, version, contract:available.get(entry.capability) });
    }
  }
  projects.sort((a,b) => compare(a.project,b.project));
  return { projects, entries:new Map([...entries].sort(([a],[b]) => compare(a,b))) };
}

function blankFields(set, role) {
  return Object.fromEntries([...set.entries].map(([name,{contract}]) =>
    [name,Object.fromEntries(contract.groups[role].map(f => [f.name,null]))]));
}

export function createBindings(set, projectsSha256) {
  return { schema:maintenanceFormat, projectsSha256, entries:blankFields(set,'maintainer') };
}

export function verifyBindings(set, data, projectsSha256) {
  exact(data, ['schema','projectsSha256','entries'], 'Maintainer bindings');
  check(data.schema === maintenanceFormat && data.projectsSha256 === projectsSha256,
    'Project content or version changed. Refresh maintainer bindings.');
  exact(data.entries, [...set.entries.keys()], 'Maintainer entries');
  for (const [name,{contract}] of set.entries) roleFields(contract,'maintainer',data.entries[name],name);
  return data;
}

export function createPolicy(set, bindingsSha256, previous = null, previousSha256 = null) {
  return { schema:policyFormat, galaxy:previous?.galaxy ?? null, release:null,
    sequence:previous ? previous.sequence + 1 : 1, previousSha256,
    bindingsSha256, entries:blankFields(set,'operator'), changes:{} };
}

function assertScopeConflicts(entries) {
  const owners = new Map(), rows = new Map(), regions = [], seams = new Map(), cycles = new Map();
  for (const entry of entries) {
    const { id, capability, values } = entry;
    for (const write of entry.writes) {
      const key = stable(write);
      const previous = owners.get(key);
      // The union below requires identical byte counts and hashes even for
      // inputs that a second project must also pin.
      if (previous && write[0] === 'required-member' && sharedInput(write[1])) continue;
      check(!previous, `${id} and ${previous} both own ${key}. Choose one writer.`);
      owners.set(key, id);
      if (write[0] === 'table') {
        const row = stable(write.slice(0,4));
        const info = rows.get(row);
        const insert = write[4] === '*';
        check(!info || (!insert && !info.insert), 'An inserted table row cannot also be edited.');
        rows.set(row,{insert});
      }
      check(owners.size <= 16384, 'The release exceeds 16,384 distinct write identities.');
    }
    if (capability === 'galaxy.world/1') {
      const [w,s,e,n] = values.bounds;
      for (const prior of regions) {
        if (prior.world !== values.world || prior.phase !== values.phase) continue;
        const [pw,ps,pe,pn] = prior.bounds;
        check(w >= pe || pw >= e || s >= pn || ps >= n,
          `${id} overlaps ${prior.id} in the same world phase. Split or reconcile the regions.`);
      }
      regions.push({id,...values});
    }
    if (capability === 'galaxy.terrain/1') {
      for (const seam of values.seams) {
        const [edge,hash] = seam.split(':');
        const k = stable([values.world,edge]);
        const prior = seams.get(k);
        check(!prior || (prior.hash === hash && prior.deployment === values.deployment),
          `${id} disagrees with a neighboring terrain seam.`);
        seams.set(k,{hash, deployment:values.deployment});
      }
    }
    if (capability === 'galaxy.atmosphere/1') {
      const prior = cycles.get(values.world);
      check(!prior || (prior.dayLength === values.dayLength && prior.deployment === values.deployment),
        'All regions on a planet must agree on its deployment and day length.');
      cycles.set(values.world,values);
    }
  }
}

// Evaluate the same typed data, release budget, physical identities and
// geometric conflicts in the editor and compiler. Only the compiler attaches
// source digests, enforces history and verifies signed release decisions.
export function resolveEntries(set,maintenance,policy,identity,bind = (_contract,row) => row) {
  const entries = [];
  let words = 0, bytes = 0;
  for (const [key,{entry,project,version,contract}] of set.entries) {
    try {
      const {values,writes} = expand(contract,entry,maintenance.entries[key],policy.entries[key]);
      if (entry.capability === 'galaxy.transit/1')
        check(values.deployment === identity.sequence,'Bind transit to this deployment sequence.');
      if (entry.capability === 'galaxy.strings/1')
        check(values.namespace === project, 'Use the owning project as the string namespace.');
      // Bound Java class initializers, per-method code and UTF constant pools.
      const size = Object.values(values).reduce((n,v) => n + (Array.isArray(v) ? v.length : 1),0);
      words += size;
      bytes += encoder.encode(stable(values)).length;
      check(size <= 2048 && words <= 12000 && bytes <= 512 * 1024, 'Split this release into smaller definitions.');
      entries.push(bind(contract,{ id:key, capability:entry.capability, project, version, values,
        writes, method:contract.method, destination:contract.destination }));
    } catch (e) {
      throw new Error(`${key} · ${contract.diagnostic} · ${e.message} ${contract.remedy}`);
    }
  }
  assertScopeConflicts(entries);
  return entries;
}

export function requiredFiles(program, inputs, inspect) {
  const required = [];
  const names = new Map(), approvedBuilds = new Set();
  const sku = new Set(), capabilities = new Set();
  for (const {values:v} of inputs) {
    check(v.galaxyId === program.galaxy && v.releaseId === program.release && v.sequence === program.sequence,
      'Client resource requirements belong to a different release.');
    const members = v.members.map(assetMember);
    inspect(members.slice().sort((a,b) => compare(a.path,b.path)),v.requiredRootSha256);
    if (!required.length) for (const build of v.clientBuilds) approvedBuilds.add(build);
    else for (const build of approvedBuilds) if (!v.clientBuilds.includes(build)) approvedBuilds.delete(build);
    for (const id of v.sku) sku.add(id);
    for (const key of v.capabilities) {
      check(webIds.has(key), 'A requested client capability is not supported.');
      capabilities.add(key);
    }
    for (const file of members) {
      const prior = names.get(file.path);
      if (prior) {
        check(sharedInput(file.path) && file.bytes === prior.bytes && file.sha256 === prior.sha256,
          'Resolve competing client files for '+file.path+'. All shared dependencies need identical final bytes.');
        continue;
      }
      check(required.length < 1024, 'The release exceeds 1,024 distinct client requirements.');
      names.set(file.path,file);
      required.push(file);
    }
  }
  if (!required.length) return null;
  check(approvedBuilds.size && required.reduce((n,r) => n+r.bytes,0) <= 8*1024**3,
    'Required files exceed the release budget or have no common client build.');
  required.sort((a,b) => compare(a.path,b.path));
  return { members:required, sku:[...sku].sort(), clientBuilds:[...approvedBuilds].sort(),
    capabilities:[...capabilities].sort() };
}
