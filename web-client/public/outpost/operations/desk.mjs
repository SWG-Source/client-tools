// Only unsigned, locally chosen documents cross this boundary. The browser
// never reads an operator key or issues an approval. A policy is a proposal.
import { stable, assertId } from '../model.mjs';
import { exact, digest, id, integer, readField } from './fields.mjs';
import { maximumEntries, releaseIdentity } from './contracts.mjs';
import { projectSet, projectIdentity, createBindings, verifyBindings, createPolicy, resolveEntries, requiredFiles } from './release.mjs';

const encoder = new TextEncoder();
const hash = digest();
const releaseName = id(64);
const decision = id();
const sequence = integer(1,Number.MAX_SAFE_INTEGER);
const check = (ok,message) => { if (!ok) throw new Error(message); };

function serial(value) {
  const bytes = encoder.encode(stable(value));
  check(bytes.length <= 2 * 1024 * 1024, 'Keep each document within 2 MiB.');
  return bytes;
}

async function fingerprint(value) {
  if (!globalThis.crypto?.subtle) throw new Error('Use the local editor in a secure browser context with Web Crypto available.');
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',serial(value)));
  let text = '';
  for (const byte of bytes) text += byte.toString(16).padStart(2,'0');
  return text;
}

export async function makeDesk(available,documents) {
  // Validate the whole collection before starting any digest work.
  const checked = projectSet(available,documents);
  const projects = [];
  let total = 0;
  for (const row of checked.projects) {
    total += serial(row).length;
    check(total <= 8*1024*1024, 'Keep the combined project files within 8 MiB.');
    projects.push(Object.freeze(projectIdentity(row,await fingerprint(row))));
  }
  Object.freeze(projects);
  return Object.freeze({projects,entries:checked.entries,projectsSha256:await fingerprint(projects)});
}

function validatePartial(set,entries,role) {
  exact(entries,[...set.entries.keys()], 'Project entries');
  for (const [key,{contract}] of set.entries) {
    const fields = contract.groups[role];
    exact(entries[key],fields.map(f => f.name),key);
    for (const {name,spec} of fields) {
      const value = entries[key][name];
      if (value !== null) readField(spec,value,key+' · '+name);
    }
  }
}

export function maintenanceDraft(set,source = undefined) {
  const template = createBindings(set,set.projectsSha256);
  if (source === undefined) return template;
  exact(source,Object.keys(template),'Bindings');
  check(source.schema === template.schema && source.projectsSha256 === set.projectsSha256,
    'Choose bindings created for this exact set of projects and versions.');
  validatePartial(set,source.entries,'maintainer');
  serial(source);
  return structuredClone(source);
}

export function checkBindings(set,bindings) {
  verifyBindings(set,bindings,set.projectsSha256);
  serial(bindings);
  return bindings;
}

// Never accept a signed review, a private key or unknown operator fields as
// draft input. Only the CLI can check history against its trusted predecessor.
function checkHistory(data) {
  readField(sequence,data.sequence,'Release sequence');
  const keys = Object.keys(data.changes ?? {});
  exact(data.changes,keys,'Migration decisions');
  check(keys.length <= maximumEntries,'Too many migration decisions.');
  if (data.sequence === 1) {
    check(data.previousSha256 === null && !keys.length, 'A first release cannot import an earlier release or a migration.');
    return;
  }
  readField(hash,data.previousSha256,'Previous review');
  assertId(data.galaxy);
  for (const name of keys) {
    const [project,entry,...rest] = name.split('.');
    assertId(project);
    check(!rest.length && entry && /^[a-z][a-z0-9_-]{0,47}$/.test(entry),'Unknown migration target.');
    const row = exact(data.changes[name],['before','migration','rollback'],name);
    readField(hash,row.before,name+' · prior entry');
    for (const k of ['migration','rollback'])
      if (row[k] !== null) readField(decision,row[k],name+' · '+k);
  }
}

export async function policyDraft(set,bindings,source = undefined) {
  const bound = checkBindings(set,bindings);
  const original = stable(bound);
  const pinned = await fingerprint(bound);
  check(original === stable(bindings),'The bindings changed while preparing the policy. Try again.');
  const template = createPolicy(set,pinned);
  if (source === undefined) return template;
  exact(source,Object.keys(template),'Unsigned policy');
  check(source.schema === template.schema && source.bindingsSha256 === pinned,
    'The policy belongs to different bindings. Generate a new policy template.');
  if (source.galaxy !== null) assertId(source.galaxy);
  if (source.release !== null) readField(releaseName,source.release,'Release name');
  checkHistory(source);
  validatePartial(set,source.entries,'operator');
  serial(source);
  return structuredClone(source);
}

export async function checkPolicy(set,bindings,policy) {
  const start = stable([bindings,policy]);
  const data = await policyDraft(set,bindings,policy);
  const identity = {...releaseIdentity(data),sequence:data.sequence};
  const entries = resolveEntries(set,bindings,data,identity);
  const digests = [];
  requiredFiles(identity,entries.filter(row => row.method === 'prepareAssets'),(members,expected) => {
    digests.push({members,expected});
  });
  for (const {members,expected} of digests)
    check(await fingerprint(members) === expected,'The required files have changed. Refresh the sorted member digest.');
  check(start === stable([bindings,policy]),'The release changed during validation. Check the updated files again.');
  return policy;
}
