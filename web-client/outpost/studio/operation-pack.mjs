// Turn a reviewed set of inert decorations into ordinary release entries.
// The installed TCG inventory and the original declarations supply all
// paths and tiers. Imported values cannot introduce scripts or template text.
import { compareVersions } from '../../public/outpost/model.mjs';
import { expand, maximumEntries, projectFormat, validateDefinitions } from '../../public/outpost/operations/contracts.mjs';
import { assetMember } from '../../public/outpost/operations/world.mjs';
import { decorationSchema } from '../../public/outpost/operations/table.mjs';
import { check, compare, digest, fingerprint, masterLimits } from './content-source.mjs';
import { master, masterAppend, serverText, sharedText } from './pack-source.mjs';
import { plan } from './pack-plan.mjs';
import { allocateDecorations } from './pack-strings.mjs';
import { available, collectProjects, maintenanceForm, operatorForm } from './operation-plan.mjs';

const stf = ['static_item_n','static_item_d'];
const tableKey = c => c.target.slice(0,c.target.lastIndexOf('/'));
const owner = row => row.issuer+'/'+row.project;
const byKey = (a,b) => compare(a.key,b.key);
const locale = 'en';
const asset = 'galaxy.assets/1';
const filesEntry = project => project+'.files';
const parent = 'object/tangible/furniture/base/furniture_base.iff';

function rowsOf(change) {
  const {key,archetype,after} = change;
  return [
    {name:'record-'+after.id,capability:'galaxy.table/1',
      values:{key,operation:'insert',fields:['archetype='+after.archetype]}},
    {name:'object-'+after.id,capability:'galaxy.template/1',values:{
      parent, fields:['objectName','detailedDescription','appearanceFilename'],
      strings:[key],appearance:archetype.appearance,recipes:[]
    }},
    ...stf.map((table,i) => ({name:(i ? 'detail-' : 'name-')+after.id,
      capability:'galaxy.strings/1',values:{table,locale,key,text:i ? after.description : after.name}}))
  ];
}

export function templatePair(change) {
  const {key,serverPath,sharedPath,sharedTemplate,archetype} = change;
  return [[serverPath, serverText(sharedTemplate)],[sharedPath,sharedText(key,archetype.appearance)]];
}

function batch(index,declarations,credits) {
  const review = plan(index,declarations,[]);
  check(!review.conflicts.length,review.conflicts.slice(0,5).map(r=>r.key+' · '+r.message).join(' '));
  const projects = [], rows = new Map(), names = new Set();
  const required = new Map();
  const reserve = (id,path) => required.get(id).add(path);
  check(review.changes.length*4+review.packages.length <= maximumEntries,
    'Split the pack. Each item uses four entries and each project uses one required-file entry.');
  const baseline = review.source.files.find(f=>f.path===master);
  for (const p of review.packages) {
    check(!names.has(p.project),'Use distinct project IDs across publishers in one galaxy release.');
    names.add(p.project);
    const fileId = filesEntry(p.project);
    required.set(fileId,new Set());
    for (const name of stf) reserve(fileId,'string/en/'+name+'.stf');
    reserve(fileId,'misc/object_template_crc_string_table.iff');
    const group = review.changes.filter(c=>tableKey(c)===owner(p)).sort(byKey);
    check(group.length,'No decoration changes found for '+p.project+'.');
    const entries = [];
    for (const change of group) {
      const {key,after,archetype,sharedTemplate} = change;
      const resolved = index.approved.get(after.archetype);
      check(resolved && resolved.appearance === archetype.appearance &&
        resolved.tier === archetype.tier,'Use a reviewed furniture appearance from the current server source.');
      const item = rowsOf(change);
      entries.push(...item);
      rows.set(key,{change,project:p.project,pack:p.sha256,entryIds:item.map(e=>p.project+'.'+e.name)});
      reserve(fileId,sharedTemplate);
      reserve(fileId,archetype.appearance);
    }
    entries.push({name:'files',capability:asset,values:{}});
    projects.push(validateDefinitions(available,{schema:projectFormat,project:p.project,version:p.version,
      credit:credits.get(p.project),entries}));
  }
  for (const [id,group] of required) required.set(id,[...group].sort(compare));
  return {review,projects,rows,required,baseline};
}

function history(previous,current,projects) {
  const prior = new Map((previous?.decorationHistory ?? []).map(p=>[p.project,p]));
  const original = new Set((previous?.projectHistory ?? previous?.projects ?? []).map(p=>p.project));
  const active = new Set(current.map(p=>p.project));
  for (const p of projects) check(!prior.has(p.project) || active.has(p.project),
    'Project '+p.project+' belongs to a reviewed decoration pack. Supply the matching declaration.');
  for (const {project,version,issuer,sha256} of current) {
    const before = prior.get(project);
    check(before ? before.issuer === issuer : !original.has(project),
      'Retain the original publisher of '+project+' or choose an unused project ID.');
    check(!before || sha256 === before.sha256 || compareVersions(version,before.version) > 0,
      'Advance '+project+' when changing its pack declaration.');
    prior.set(project,{project,issuer,version,sha256});
  }
  return [...prior.values()].sort((a,b)=>compare(a.project,b.project));
}

function mergeMaster(index,review,baseline,source) {
  const original = source.read('dsrc',master,{limit:masterLimits.bytes});
  check(digest(original)===baseline.sha256,'The master item file changed while resolving furniture.');
  const {additions,bytes} = masterAppend(index,review.changes);
  const merged = Buffer.concat([original,Buffer.from(additions,'utf8')]);
  check(merged.length === bytes && bytes <= masterLimits.bytes,'Invalid merged master table size.');
  return merged;
}

// The CLI gives the operator the original project inputs and two role
// documents. No database, compiled object or installed file is written.
export function importDecorations(index,declarations,credits,previous,source) {
  check(credits.length === declarations.length,'Provide one --credit per --pack in declaration order.');
  const labeled = new Map(declarations.map((r,i)=>[r.project,credits[i]]));
  const {review,projects,rows,required,baseline} = batch(index,declarations,labeled);
  history(previous,review.packages,projects);
  const set = collectProjects(projects);
  const bindings = maintenanceForm(set);
  const records = [];
  for (const {project,change,pack,entryIds:[table,,name,detail]} of rows.values()) {
    bindings.entries[table].references = ['pack='+pack];
    for (const id of [name,detail]) {
      bindings.entries[id].tokens = [];
      const {key,text,table:which} = set.entries.get(id).entry.values;
      check(key===change.key,'The translation moved to another item.');
      records.push({id,project,table:which,key,text});
    }
  }
  const policy = operatorForm(set,bindings,previous);
  const strings = allocateDecorations(records,previous,path=>source.read('client',path));
  for (const {change,entryIds:[table,template,name,detail]} of rows.values()) {
    policy.entries[table] = {schema:decorationSchema,before:baseline.sha256,roles:['server']};
    policy.entries[template] = {identity:change.key,roles:['server','shared']};
    for (const id of [name,detail]) policy.entries[id] = strings.get(id);
    for (const id of [table,template,name,detail]) {
      const {entry,contract} = set.entries.get(id);
      expand(contract,entry,bindings.entries[id],policy.entries[id]);
    }
  }
  const files = new Map();
  for (const doc of projects) {
    const id = filesEntry(doc.project);
    Object.assign(policy.entries[id],{galaxyId:policy.galaxy,sequence:policy.sequence,signature:'release-ed25519'});
    files.set('pack-'+doc.project+'.project.json',doc);
    files.set('pack-'+doc.project+'.paths.json',required.get(id));
  }
  files.set('bindings.json',bindings);
  files.set('policy.draft.json',policy);
  files.set('inventory.json',{
    status:'unsigned-draft',source:review.source,packages:review.packages,holds:review.holds,
    items:review.changes.map(({target,key,serverTemplate,sharedTemplate,archetype}) =>
      ({target,key,serverTemplate,sharedTemplate,appearance:archetype.appearance})),
    compile:review.changes.flatMap(templatePair).map(([path,source])=>({path,source})),
    clientFiles:Object.fromEntries(required)
  });
  return {files,masterBytes:mergeMaster(index,review,baseline,source)};
}

// Resolve this after the ordinary role checks. The immutable pack declaration
// remains part of review, authorization and emission. Rebuilding from the
// whole selection makes installation independent of command-line order.
export function registerDecorations(index,declarations,program,assets,previous,source,writes) {
  const registers = program.entries.filter(e=>e.capability === 'galaxy.table/1' && e.values.operation === 'insert');
  const changes = new Map();
  if (!registers.length) {
    check(!declarations.length,'No master registrations use the supplied decoration declarations.');
    return {changes,decorationHistory:history(previous,[],program.projects),decorations:null};
  }
  check(declarations.length,'Supply the original --pack files for every master registration.');
  const credits = new Map(program.projects.map(p=>[p.project,p.credit]));
  const batchData = batch(index,declarations,credits);
  const {review,projects,rows,required,baseline} = batchData;
  const decorationHistory = history(previous,review.packages,program.projects);
  check(rows.size === registers.length,'Supply every decoration project and its original declaration together.');
  for (const doc of projects) {
    const actual = program.projects.find(p=>p.project === doc.project);
    check(actual?.sha256 === fingerprint(doc),
      'Import the current declaration again for '+doc.project+'. Keep all item and file entries together.');
  }
  const ids = new Map(program.entries.map(e=>[e.id,e.values]));
  const records = [];
  const paths = new Set(assets?.members.map(f=>f.path));
  for (const [id,group] of required) {
    const pins = new Set(ids.get(id).members.map(row=>assetMember(row).path));
    for (const p of group) check(paths.has(p) && pins.has(p),'Include '+p+' in the player files for '+id+'.');
  }
  for (const [key,{change,project,pack,entryIds:[tableId,templateId,name,detail]}] of rows) {
    const table = ids.get(tableId), template = ids.get(templateId);
    check(table?.schema === decorationSchema && table.key === key && table.before === baseline.sha256 &&
      table.references[0] === 'pack='+pack && template?.identity === key,
      'The approved item, template, original master or pack reference changed for '+key+'.');
    for (const id of [name,detail]) {
      const {table:which,text} = ids.get(id);
      records.push({id,project,table:which,key,text});
    }
    changes.set(key,change);
  }
  const expected = allocateDecorations(records,previous,path=>source.read('client',path));
  for (const [id,slot] of expected) {
    const value = ids.get(id);
    check(value.numericId === slot.numericId && value.baseline === slot.baseline,
      'Keep the assigned string number and approved baseline for '+id+'. Reimport the complete selection.');
  }
  const merged = mergeMaster(index,review,baseline,source);
  writes.add('dsrc/'+master,merged);
  const decorations = {mappingSha256:review.source.mappingSha256,planSha256:review.planSha256,
    packages:review.packages,required:[...new Set([...required.values()].flat())].sort(compare)};
  return {changes,decorationHistory,decorations};
}
