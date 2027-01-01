// This module only resolves installed contracts. It never imports code from a project.
import { createPublicKey, sign, verify } from 'node:crypto';
import { stable, compareVersions, validateRef } from '../../public/outpost/model.mjs';
import { sharedInput, sharedInputPaths } from '../../public/outpost/operations/world.mjs';
import { digest as sha256, exact, id, integer, readField } from '../../public/outpost/operations/fields.mjs';
import { contracts, boundedArray, maximumEntries, policyFormat,
  releaseIdentity } from '../../public/outpost/operations/contracts.mjs';
import { createBindings, createPolicy, projectIdentity, projectSet, resolveEntries,
  verifyBindings } from '../../public/outpost/operations/release.mjs';
import guide from '../../public/outpost/resources/interfaces.json' with { type:'json' };
import { fingerprint as publicId } from '../host/sign.mjs';
import { check, compare, fingerprint } from './content-source.mjs';
import { verifyExtensions } from './operation-extensions.mjs';
import { readerPin } from './operation-install.mjs';

export const available = contracts(guide);
export const schema = 'outpost-galaxy-review/1';
export const maxSignedBytes = 2 * 1024 * 1024;
const idType = id();
const sha = sha256();
const sequence = integer(1, Number.MAX_SAFE_INTEGER);
const domain = 'JAFFM Outpost galaxy review v1\n';

export function retirementSet(previous) {
  check(previous?.entries?.length > 0,'Retirement needs a previously signed release with installed operations.');
  return {projects:[],entries:new Map()};
}

export function collectProjects(documents) {
  const {projects,entries} = projectSet(available,documents);
  return {projects:projects.map(doc => projectIdentity(doc,fingerprint(doc))),entries};
}

export function maintenanceForm(set) {
  return createBindings(set,fingerprint(set.projects));
}

export function checkMaintenance(set,data) {
  return verifyBindings(set,data,fingerprint(set.projects));
}

export function operatorForm(set,maintenance,previous) {
  checkMaintenance(set,maintenance);
  return createPolicy(set,fingerprint(maintenance),previous,previous ? fingerprint(previous) : null);
}

function validatePolicy(set, maintenance, policy, previous) {
  const template = operatorForm(set, maintenance, previous);
  exact(policy,Object.keys(template),'Galaxy policy');
  const context = releaseIdentity(policy);
  check(policy.schema === policyFormat && policy.bindingsSha256 === template.bindingsSha256,
    'The maintainer bindings changed. Refresh the policy.');
  readField(sequence,policy.sequence,'Sequence');
  check(policy.previousSha256 === template.previousSha256 && policy.sequence === template.sequence,
    'The release sequence or previous signed review is out of date.');
  if (previous) {
    check(previous.galaxy === context.galaxy && previous.release !== context.release,
      'Advance the same galaxy under a new release ID.');
    for (const before of previous.projectHistory ?? previous.projects) {
      const after = set.projects.find(p => p.project === before.project);
      if (!after) continue;
      check(after.sha256 === before.sha256 || compareVersions(after.version,before.version) > 0,
        `Advance ${before.project} before changing its published definitions.`);
    }
  }
  exact(policy.entries,[...set.entries.keys()],'Galaxy policy entries');
  return { ...context, sequence:policy.sequence, previousSha256:policy.previousSha256 };
}

// Earlier reviews attributed even shared file pins to project entries.
// Reclassify only exact required-member identities from the fixed list.
// A dictionary key, numeric ID or template remains an exclusive write.
const commonFileClaims = sharedInputPaths.map(path=>fingerprint(['required-member',path]));
function ownershipFor(entries, previous) {
  const old = new Map((previous?.entries ?? []).map(row => [row.id, row]));
  const now = new Map(entries.map(row => [row.id, row]));
  const tombstones = new Set(previous?.retired ?? []);
  // Names and the individual write identities they owned survive retirement.
  // This also protects slots relinquished by an entry that remains installed.
  const retiredWrites = new Map(previous?.retiredWrites ?? []);
  for (const hash of commonFileClaims)
    if (retiredWrites.has(hash)) retiredWrites.set(hash,'@galaxy');
  // Stock dictionary and appearance pins belong to the whole galaxy.
  // Removing a contributing pack must never retire another pack's inputs.
  const owner = (write,id) => write[0] === 'required-member' && sharedInput(write[1]) ? '@galaxy' : id;
  const owners = new Map(entries.flatMap(e => e.writes.map(w => [fingerprint(w),owner(w,e.id)])));
  for (const row of old.values()) {
    for (const write of row.writes) {
      const hash = fingerprint(write);
      const id = owner(write,row.id);
      if (owners.get(hash) !== id) retiredWrites.set(hash,id);
    }
  }
  for (const [hash,id] of owners) {
    const prior = retiredWrites.get(hash);
    check(!prior || prior === id, `${id} tries to reuse a protected write from ${prior}. Retain its owner or choose a new target.`);
    retiredWrites.delete(hash);
  }
  for (const entry of entries) {
    check(!tombstones.has(entry.id), `Retired identifier ${entry.id} cannot be reused.`);
    const prior = old.get(entry.id);
    if (prior) check(prior.capability === entry.capability, `Use a new ID to change the capability of ${entry.id}.`);
  }
  return {now,retiredWrites,tombstones};
}

// A mandatory string file must be pinned to the bytes after editing. Resolve
// strings first without requiring the still-unknown resource declaration.
export function proposedStrings({documents,maintenance,policy,previous}) {
  const set = collectProjects(documents);
  const identity = validatePolicy(set,maintenance,policy,previous);
  const selected = new Map([...set.entries].filter(([,v]) => v.contract.method === 'prepareStrings'));
  check(selected.size,'Include at least one localized string entry to project its player files.');
  const entries = resolveEntries({entries:selected},maintenance,policy,identity);
  return { entries,retiredWrites:ownershipFor(entries,previous).retiredWrites };
}

function changesFor(entries, changes, previous) {
  const {now,retiredWrites,tombstones} = ownershipFor(entries,previous);
  const changed = (previous?.entries ?? []).filter(row => row.fingerprint !== now.get(row.id)?.fingerprint);
  exact(changes,changed.map(row => row.id),'Migration decisions');
  const migrations = [];
  for (const prior of changed) {
    const decision = exact(changes[prior.id], ['before','migration','rollback'], 'Migration record');
    check(decision.before === prior.fingerprint, `The migration for ${prior.id} refers to an earlier revision.`);
    readField(idType,decision.migration,'Reviewed migration identifier');
    readField(idType,decision.rollback,'Reviewed recovery identifier');
    const after = now.get(prior.id)?.fingerprint ?? null;
    if (!after) tombstones.add(prior.id);
    migrations.push({id:prior.id, ...decision, after});
  }
  check(tombstones.size <= 4096, 'Review retired identity history before adding another release.');
  check(retiredWrites.size <= 16384, 'Review the history of retired write identities.');
  return { migrations, retired:[...tombstones].sort(), retiredWrites:[...retiredWrites].sort(([a],[b]) => compare(a,b)) };
}

function plan(set, maintenance, policy, previous, readers) {
  const identity = validatePolicy(set,maintenance,policy,previous);
  const entries = resolveEntries(set,maintenance,policy,identity,(contract,definition) => {
    const {id,capability,values,writes,method} = definition;
    // A version label alone does not change persistent state. A change to
    // the values, actual reader binding or write targets needs a decision.
    const readerSha256 = readerPin(readers,contract,values);
    const hash = fingerprint({ id, capability, values, writes, method, readerSha256 });
    return { ...definition, fingerprint:hash, readerSha256 };
  });
  return { identity, entries };
}

export function migrationForm(set,maintenance,policy,previous,readers) {
  const { entries } = plan(set,maintenance,policy,previous,readers);
  const now = new Map(entries.map(e => [e.id,e.fingerprint]));
  const changed = (previous?.entries ?? []).filter(e => now.get(e.id) !== e.fingerprint);
  return { ...policy, changes:Object.fromEntries(changed.map(e =>
    [e.id,{before:e.fingerprint, migration:null, rollback:null}])) };
}

export function resolveRelease(set, maintenance, policy, previous, readers) {
  const {identity,entries} = plan(set, maintenance, policy, previous, readers);
  const history = changesFor(entries,policy.changes,previous);
  const prior = previous?.projectHistory ?? previous?.projects ?? [];
  const retained = new Map([...prior,...set.projects].map(({project,version,sha256}) =>
    [project,{project,version,sha256}]));
  check(retained.size <= 4096,'Review project history before extending this release.');
  const projectHistory = [...retained.values()].sort((a,b) => compare(a.project,b.project));
  return { ...identity, ...history, projectHistory, projects:set.projects, entries, bindingsSha256:fingerprint(maintenance),
    policySha256:fingerprint(policy) };
}

// Approval covers both sets of files and every effective definition. Keep the
// signed form distinct from catalog signatures so neither verifier accepts the other.
function signingBytes(review) {
  const bytes = Buffer.from(domain + stable(review), 'utf8');
  check(bytes.length <= maxSignedBytes - 1024, 'Release review exceeds the signed document limit.');
  return bytes;
}

export function signReview(review, key, expected) {
  check(review.schema === schema && review.sha256 === undefined && fingerprint(review) === expected,
    'Compare the exact review digest before signing.');
  check(publicId(createPublicKey(key)) === review.issuer, 'The requested signing key does not match this galaxy.');
  return { review, signature:sign(null, signingBytes(review), key).toString('base64') };
}

export function verifyReview(envelope, key) {
  exact(envelope, ['review','signature'], 'Signed review');
  const { review, signature } = envelope;
  check(review?.schema === schema && review.issuer === publicId(key), 'The release belongs to another authority or format.');
  check(typeof signature === 'string' && /^[a-zA-Z0-9+/]{86}==$/.test(signature), 'Invalid Ed25519 signature encoding.');
  const bytes = Buffer.from(signature, 'base64');
  check(bytes.length === 64 && bytes.toString('base64') === signature && verify(null,signingBytes(review),key,bytes),
    'The signed galaxy release could not be verified.');
  releaseIdentity(review);
  readField(sequence,review.sequence,'Sequence');
  readField(sha,review.rootSha256,'Release digest');
  boundedArray(review.entries,0,maximumEntries,'Reviewed operations');
  const retired = review.entries.length === 0;
  if (retired) {
    readField(sha,review.previousSha256,'Prior release digest');
    boundedArray(review.migrations,1,maximumEntries,'Retirement decisions');
    check(review.sequence > 1 && review.migrations.every(m => m.after === null && review.retired.includes(m.id))
      && !review.assets && review.files.length === 1,'Incomplete retirement record.');
  }
  for (const row of review.entries) {
    readField(sha,row.fingerprint,'Reviewed entry digest');
    check(typeof row.id === 'string' && available.has(row.capability),'Invalid history entry.');
  }
  boundedArray(review.projects,retired ? 0 : 1,retired ? 0 : 64,'Reviewed projects');
  const history = boundedArray(review.projectHistory ?? review.projects,1,4096,'Project history');
  const versions = new Map(history.map(p => [p.project,p]));
  check(versions.size === history.length && review.projects.every(p => {
    const recorded = versions.get(p.project);
    return recorded && recorded.sha256 === p.sha256 && recorded.version === p.version;
  }),'Inconsistent project history.');
  for (const project of history) {
    validateRef({ project:project.project,version:project.version });
    readField(sha,project.sha256,'Project digest');
  }
  verifyExtensions(review);
  return review;
}
