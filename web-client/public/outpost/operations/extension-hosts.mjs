import { integer, oneOf } from './fields.mjs';

// A declaration names just one feature. It contributes reviewed data to the
// catalogue, has no world action and cannot satisfy another capability check.
// Reuse the original field definitions (including who supplies each value).
const references = new Map();
function define(ids, fields = []) {
  for (const id of ids.split(' ')) {
    if (references.has(id)) throw new Error('Repeated declaration for '+id+'.');
    references.set(id,fields);
  }
}
define('M005 M033 M035 M036 M040 M062 M064 M072 M087 M098 M124 M134 M164 M187 M188 M190 M198 M204 M271 M272 M404 M408 M430 M468');
define('M008 M049 M059 M082 M244 M275 M279 M359 M488');
define('M095 M114 M133 M148 M186 M495 M498');
define('M109',['action','skill','range','cooldown']);
define('M229 M231 M393',['organization']);
define('M463 M477 M490',['world']);
define('M420 M433 M434',['shipTemplate','chassisKey']);
define('M431 M442',['guidance','collision','lifetime']);
define('M432',['guidance','lifetime']);
define('M491 M492',['lifetime']);

export const declarationId = feature => references.has(feature) ? 'galaxy.host-'+feature.toLowerCase()+'/1' : null;
export function declaredFeature(capability) {
  if (typeof capability !== 'string') return null;
  const feature = /^galaxy\.host-(m\d{3})\/1$/.exec(capability)?.[1].toUpperCase();
  return references.has(feature) ? feature : null;
}
export const isDeclaration = capability => declaredFeature(capability) !== null;

export function addDeclarations(available, categories) {
  const rows = new Map(categories.map(r=>[r.id,r]));
  for (const [feature,names] of references) {
    const row = rows.get(feature);
    const original = available.get(row?.review?.owner);
    const capability = declarationId(feature);
    if (!original || !row.resolution || available.has(capability))
      throw new Error('A matching feature decision is required for '+feature+'.');
    const wanted = new Set(names);
    const groups = {author:[],maintainer:[],operator:[],live:[]};
    for (const role of ['author','maintainer','operator'])
      groups[role] = original.groups[role].filter(f=>wanted.has(f.name));
    // Reticles are location commands. The ordinary attack operation is
    // deliberately limited to hostile object targets. Reuse field ownership
    // without enabling an attack or treating a location as an actor.
    if (feature==='M109') {
      const command = {
        action:oneOf('of_rally_point_off','of_rally_point_def'),range:integer(1,100),
        cooldown:oneOf('of_rally_point')
      };
      for (const group of Object.values(groups)) for (const [i,f] of group.entries())
        if (Object.hasOwn(command,f.name)) group[i]={...f,spec:command[f.name]};
    }
    const fields = Object.fromEntries(Object.values(groups).flat().map(f=>[f.name,f.spec]));
    if (Object.keys(fields).length!==names.length)
      throw new Error('Check the declared inputs for '+feature+'.');
    available.set(capability,Object.freeze({
      capability,feature,family:original.capability,groups,fields,writes:[],destination:'server',
      method:'outpost_extension.require',title:row.name+' · '+feature,operation:'Declare '+row.name,
      detail:row.example+' This entry reserves a name for '+feature+'. The galaxy operator binds its policy before use.',
      diagnostic:'Check the feature declaration',remedy:'Use its original feature ID and required fields.',
      evidence:row.review.evidence
    }));
  }
}

// The family describes the field grammar. A ground command has a location
// target, so a normal actor-targeted ability cannot supply its binding.
export function bindingCapabilities(row) {
  const declaration = declarationId(row.id);
  if (row.id === 'M109') return declaration ? [declaration] : [];
  return declaration ? [declaration,row.review.owner] : [row.review.owner];
}

export function acceptsOwner(row, entry) {
  return typeof entry?.capability==='string' && bindingCapabilities(row).includes(entry.capability);
}

// The existing field readers validate the operation family. This view is
// confined to reading policy text. Keep the actual capability, ID and
// fingerprint on the release, in the catalogue and at every call site.
export function policyFields(row,entry) {
  if (!acceptsOwner(row,entry)) throw new Error('Choose an entry approved for '+row.id+'.');
  return {id:entry.id,capability:row.review.owner,values:entry.values};
}
