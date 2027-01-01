// Compile proposed data in memory. Nothing in a project is executed and
// inputs are never opened for writing. Only the approved emitter writes files.
import { existsSync, lstatSync, opendirSync, realpathSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check, compare, digest, fingerprint, readBytes } from './content-source.mjs';
import { importDecorations, registerDecorations, templatePair } from './operation-pack.mjs';
import { inspectDecorations, inspectMaster, inspectWithdrawal, masterIff, withdrawnDecorations } from './decoration-artifacts.mjs';
import { master, server, shared, serverText, sharedText, loadPackSource } from './pack-source.mjs';
import { createStf, editStf, nextStfId, readStf, writeStf } from '../../public/outpost/tools/stf-format.mjs';
import { ruleSources, stockFiles, traceBinding } from './operation-install.mjs';
import { checkBridgeDeclarations, extraStockFiles, inspectFeatures } from './operation-feature-sources.mjs';
import { prepareTable } from './operation-tables.mjs';
import { checkSurveyDataset } from './habitat-survey.mjs';
import { pathCrc } from '../../public/outpost/tools/tre-format.mjs';
import { tokenNames } from '../../public/outpost/operations/world.mjs';
import { requiredFiles } from '../../public/outpost/operations/release.mjs';

export const catalogPath = server + 'script/library/outpost_catalogue.java';
const cap = 48 * 1024 * 1024;
const binaryLimit = 16 * 1024 * 1024;
const stringsPath = value => 'string/' + value.locale + '/' + value.table + '.stf';

function folderOf(dir) {
  check(dir, 'Provide a source directory for these operations.');
  const root = resolve(dir);
  check(lstatSync(root).isDirectory() && root === realpathSync.native(root), 'Use a real source directory without links.');
  return root;
}

function filename(root, rel) {
  const parts = rel.split('/');
  check(parts.length <= 32 && parts.every(p => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p) && !p.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)), 'Unsupported source file identity.');
  const path = join(root,...parts);
  // Check even nonexistent destinations against their nearest existing ancestor.
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    let meta;
    // A new file must also be unambiguous on case-insensitive clients.
    if (!existsSync(dir)) {
      check(!readdirSync(join(dir,'..')).some(name => name.toLowerCase() === part.toLowerCase()),
        'An output path conflicts by case or refers to a dangling link.');
      break;
    }
    try { meta = lstatSync(dir); }
    catch (e) { if (e.code === 'ENOENT') break; throw e; }
    check(!meta.isSymbolicLink() && realpathSync.native(dir) === dir, 'A source component is a link or a case alias.');
  }
  return path;
}

function folderSnapshot(dsrc, client) {
  const roots = { dsrc:dsrc ? folderOf(dsrc) : null, client: client ? folderOf(client) : null };
  const files = new Map();
  let total = 0;
  function read(role, rel, { absent = false, limit = binaryLimit } = {}) {
    const root = roots[role];
    check(root, role === 'client' ? 'This release needs the installed string sources. Supply --client.' : 'Supply --dsrc.');
    const path = filename(root,rel);
    const key = role + '/' + rel;
    if (!files.has(key)) {
      let bytes = null;
      if (!absent || existsSync(path)) {
        bytes = readBytes(path, Math.min(limit,cap-total), rel);
        total += bytes.length;
      }
      files.set(key, { role, path:rel, bytes:bytes?.length ?? 0, sha256:bytes ? digest(bytes) : null });
      return bytes;
    }
    const known = files.get(key);
    if (known.sha256 === null) {
      check(absent && !existsSync(path), 'A new file appeared during source review.');
      return null;
    }
    const bytes = readBytes(path,limit,rel);
    check(known.sha256 === digest(bytes), 'A source file changed while reviewing the release.');
    return bytes;
  }
  return { roots,read,inventory:() => [...files.values()].sort((a,b) => compare(a.role+'/'+a.path,b.role+'/'+b.path)) };
}

function scriptPaths(root) {
  let remaining = 8192;
  const scripts = [];
  function walk(rel, library = false) {
    const path = filename(root,rel);
    if (!existsSync(path)) return;
    const dir = opendirSync(path);
    try {
      for (let entry; (entry = dir.readSync());) {
        check(--remaining >= 0, 'Too many script files in this directory.');
        const next = rel + '/' + entry.name;
        if (library && !/^outpost_[a-z0-9_]+\.java$/.test(entry.name)) continue;
        check(!entry.isSymbolicLink(), 'The Outpost server library must use regular files.');
        if (entry.isDirectory() && !library) walk(next);
        if (entry.isFile() && entry.name.endsWith('.java')) scripts.push(next);
      }
    } finally { dir.closeSync(); }
  }
  walk(server+'script/library',true);
  walk(server+'script/outpost');
  const stock = scripts.includes(server+'script/library/outpost_extension.java') ? [...stockFiles,...extraStockFiles] : stockFiles;
  for (const rel of stock)
    if (existsSync(filename(root,rel))) scripts.push(rel);
  return scripts.sort();
}

export function inspectReaders(available, dsrc) {
  const root = folderOf(dsrc);
  const scripts = new Map();
  const inventory = [];
  let bytes = 0;
  for (const path of scriptPaths(root)) {
    // The generated catalogue has its own bound. Budget the stock command
    // dispatcher and native declaration file separately from mod libraries.
    const limit = path === catalogPath ? 3*1024**2 : path === server+'script/base_class.java' ? 2*1024**2 :
      path === server+'script/systems/combat/combat_actions.java' ? 1024**2 : 256*1024;
    const data = readBytes(filename(root,path),limit,path);
    if (path !== catalogPath) bytes += data.byteLength;
    check(bytes <= 8 * 1024 * 1024,'Server library is too large.');
    scripts.set(path, new TextDecoder('utf-8',{fatal:true}).decode(data));
    inventory.push({path,bytes:data.length,sha256:digest(data)});
  }
  check(scripts.has(catalogPath) && scripts.has(server+'script/library/outpost_release.java'),
    'Install the matching Outpost server library in a source checkout first.');
  checkBridgeDeclarations(scripts);
  if (scripts.has(server+'script/library/outpost_extension.java')) {
    const loader = scripts.get(server+'script/script_class_loader.java') ?? '';
    check(['outpostCode.loadOutpost(name, resolve)','name.startsWith("script.library.outpost_")',
      'name.startsWith("script.outpost.")'].every(marker=>loader.includes(marker)),
      'Install and compile the matching Outpost script loader before preparing a release.');
  }
  const methods = [];
  let launch = null;
  for (const def of available.values()) {
    if (def.feature || def.destination !== 'server') continue;
    const [cls,method] = def.method.split('.');
    const path = server+'script/library/'+cls+'.java';
    const source = scripts.get(path) ?? '';
    const declared = /^[a-zA-Z][a-zA-Z0-9_]*$/.test(method) &&
      new RegExp('public\\s+static\\s+[^(){};]+\\s+'+method+'\\s*\\(').test(source);
    const { classes,missing } = traceBinding(def,scripts);
    const binding = source.includes('"'+def.capability+'"') && missing.length === 0;
    if (def.capability === 'galaxy.reservation/1') {
      const route = traceBinding(def,scripts,true);
      launch = {...route,binding:declared && binding && !route.missing.length};
    }
    methods.push({capability:def.capability,method:def.method,path,declared,binding,classes,missing});
  }
  return { inventory, methods, launch, rules:ruleSources(inventory), features:inspectFeatures(scripts,inventory,launch),
    sourceSha256:fingerprint(inventory) };
}

export function memberRoot(members) {
  return fingerprint(members.slice().sort((a,b) => compare(a.path,b.path)));
}

function prepareAssets(program,inputs) {
  const assets = requiredFiles(program,inputs,(members,expected) => {
    check(memberRoot(members) === expected,'Resource declaration does not match its sorted member digest.');
  });
  return assets && { ...assets, rootSha256:memberRoot(assets.members) };
}

function groupBy(inputs, select) {
  const groups = new Map();
  for (const {values:v} of inputs) {
    const key = select(v);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(v);
  }
  return groups;
}

function prepareStrings(source, writes, inputs, retiredWrites) {
  const retired = new Map(retiredWrites);
  for (const entry of inputs)
    check(entry.values.namespace === entry.project, 'Use the owning project as the string namespace.');
  for (const [rel, rows] of groupBy(inputs, stringsPath)) {
    const original = source.read('client',rel,{absent:true});
    const baseline = original ? digest(original) : 'new';
    let table = original ? readStf(original) : createStf();
    for (const v of rows.sort((a,b) => a.numericId-b.numericId)) {
      check(v.baseline === baseline,'A string table changed. Review its new contents.');
      const existing = table.entries.find(row => row.key === v.key);
      check(!existing || existing.id === v.numericId,'An existing key cannot change numeric identity.');
      if (existing) {
        check(JSON.stringify(tokenNames(existing.text)) === JSON.stringify(v.tokens),
          'This translation changes a substitution token in the installed string.');
        table = editStf(table,{id:v.numericId,key:v.key,text:v.text});
      } else {
        let next = nextStfId(table);
        // Rebuilding from clean data can leave protected holes between live
        // additions. Only skip retired IDs in this exact table and locale.
        while (retired.has(fingerprint(['string-number',v.table,v.locale,String(next)]))) next++;
        check(v.numericId === next,'Allocate the next free STF identity, retaining retired IDs.');
        table = {...table,nextId:next};
        table = editStf(table,{key:v.key,text:v.text});
      }
    }
    writes.add('client/'+rel,writeStf(table));
  }
}

export function stringMembers(client,{entries,retiredWrites}) {
  const files = new Map();
  const writes = {
    add(path,bytes) {
      check(path.startsWith('client/string/') && path.endsWith('.stf'), 'Expected a client string table.');
      const name = path.slice('client/'.length);
      files.set(name,{path:name,bytes:bytes.length,sha256:digest(bytes)});
    }
  };
  prepareStrings(folderSnapshot(null,client),writes,entries,retiredWrites);
  return files;
}

// Check all object names, including legacy templates outside Outpost, before
// proposing either half of a new server/shared pair.
function templateNames(root, installed = new Set()) {
  const seen = new Map();
  let left = 450000;
  function walk(path,rel,prefix) {
    const dir = opendirSync(path);
    try {
      for (let item; (item = dir.readSync());) {
        check(--left >= 0 && !item.isSymbolicLink() && rel.length <= 512,'Unexpected object tree layout.');
        const name = rel+'/'+item.name;
        if (item.isDirectory()) walk(join(path,item.name),name,prefix);
        if (!item.isFile() || !/\.tpf$/i.test(name) || installed.has('dsrc/'+prefix+name)) continue;
        const iff = name.replace(/\.tpf$/i,'.iff').toLowerCase();
        const crc = pathCrc(iff);
        // Directory iteration order differs between the review and install hosts.
        // Use a deterministic representative for any existing CRC aliases.
        if (!seen.has(crc) || iff < seen.get(crc)) seen.set(crc,iff);
      }
    } finally { dir.closeSync(); }
  }
  for (const base of [server,shared]) walk(filename(root,base+'object'),'object',base);
  return seen;
}

export function importPacks(dsrc,client,declarations,credits,previous) {
  const source = folderSnapshot(dsrc,client);
  return importDecorations(loadPackSource(source.roots.dsrc),declarations,credits,previous,source);
}

function prepareTemplate(source,writes,inputs,index,changes) {
  if (!inputs.length) return;
  // The common furniture template resolves these keys directly. Never emit a
  // reference to text that the same plan and the installed client both lack.
  const strings = ['static_item_n','static_item_d'].map(name => {
    const path = 'string/en/' + name + '.stf';
    const data = writes.get('client/'+path) ?? source.read('client',path);
    return new Set(readStf(data).entries.map(e => e.key));
  });
  check(!index.inventory.baseIssues.length,'Furniture ancestry changed. Review the new templates.');
  const names = templateNames(source.roots.dsrc);
  const occupied = [...names].sort(([a],[b]) => a-b);
  for (const {values:v} of inputs) {
    check(strings.every(set => set.has(v.identity)), 'Provide both English furniture name and description keys.');
    check([...index.approved.values()].some(row => row.appearance === v.appearance),
      'This appearance is outside the verified furniture sources.');
    const folder = 'object/tangible/furniture/outpost/';
    const sharedIff = folder+'shared_'+v.identity+'.iff';
    const pack = changes.get(v.identity);
    check(pack || !v.identity.startsWith('item_op_'),'The item_op_ namespace belongs to registered decorations.');
    const pair = pack ? templatePair(pack) : [
      [server+folder+v.identity+'.tpf',serverText(sharedIff)],
      [shared+folder+'shared_'+v.identity+'.tpf',sharedText(v.identity,v.appearance)]
    ];
    for (const [rel,body] of pair) {
      const name = rel.slice((rel.startsWith(server) ? server : shared).length,-4)+'.iff';
      const crc = pathCrc(name);
      check(!names.has(crc),'A template name or CRC is already in use. Reserve a new name.');
      names.set(crc,name);
      check(source.read('dsrc',rel,{absent:true}) === null,'Template destination is occupied.');
      writes.add('dsrc/'+rel,Buffer.from(body,'utf8'));
    }
  }
  return {mapping:index.inventory.source.mappingSha256,occupied:fingerprint(occupied)};
}

// A decoration set appends to the registered master sheet. Verify the
// reviewed prefix separately, then compare the inherited furniture mapping
// using exactly the original master record. The complete post-edit bytes were
// already compared to the approved output before this inspection.
function installedMapping(review,root,index) {
  const current = index.inventory.source;
  if (!review.decorations) return current.mappingSha256;
  const prior = review.inputs.find(row=>row.role==='dsrc' && row.path===master);
  const path = filename(root,master);
  const merged = readBytes(path,cap,master);
  check(prior?.bytes > 0 && prior.bytes < merged.length &&
    digest(merged.subarray(0,prior.bytes)) === prior.sha256,
    'Existing master item records changed. Restore the approved baseline.');
  const files = current.files.map(row=>row.path === master
    ? {path:master,bytes:prior.bytes,sha256:prior.sha256} : row);
  return fingerprint({schema:'outpost-pack-source/1',referenceRevision:current.referenceRevision,
    files,archetypes:index.inventory.archetypes});
}

// Generated destinations are compared with their signed outputs instead of
// their pre-edit bytes. Every other file the builders consulted must still
// match, including referenced rows in sheets that receive no edits.
export function verifyInstalledInputs(review,roots,installed) {
  const source = folderSnapshot(roots.dsrc,roots.client);
  const retained = [];
  const outstanding = new Set(review.withdrawn ?? []);
  check(Array.isArray(review.inputs),'Missing source input inventory.');
  for (const row of review.inputs) {
    check((row.role === 'client' || row.role === 'dsrc') && typeof row.path === 'string',
      'Unexpected source input identity.');
    const id = row.role+'/'+row.path;
    if (installed.has(id)) continue;
    const bytes = source.read(row.role,row.path,{absent:row.sha256 === null,limit:cap});
    check((bytes?.length ?? 0) === row.bytes && (bytes ? digest(bytes) : null) === row.sha256,
      'An installed dependency differs from approval for '+id+'.');
    retained.push(row);
    outstanding.delete(id);
  }
  check(!outstanding.size,'Missing baseline for a withdrawn source file.');
  check(fingerprint(source.inventory()) === fingerprint(retained),'Inconsistent installed input inventory.');
  if (review.templates) {
    const index = loadPackSource(roots.dsrc);
    check(!index.inventory.baseIssues.length && installedMapping(review,roots.dsrc,index) === review.templates.mapping,
      'The approved master item registrations, source appearances or furniture ancestry changed.');
    const names = templateNames(roots.dsrc,installed);
    check(fingerprint([...names].sort(([a],[b]) => a-b)) === review.templates.occupied,
      'The installed template registry changed. Review names and CRCs on a clean base.');
  }
  return retained.length;
}

// A retired overlay must not survive unnoticed over a freshly emitted
// catalogue. Retain its original input (including an expected absence) until
// this release line owns the destination again. No file is ever removed here.
function restorationInputs(source,previous,outputs) {
  if (!previous) return [];
  const original = new Map(previous.inputs.map(row => [row.role+'/'+row.path,row]));
  const names = new Set(previous.withdrawn ?? []);
  for (const row of previous.files)
    if (row.path !== 'dsrc/'+catalogPath) names.add(row.path);
  const withdrawn = [];
  for (const name of [...names].sort(compare)) {
    if (outputs.has(name)) continue;
    const prior = original.get(name);
    check(prior && (prior.role === 'client' || prior.role === 'dsrc'),
      'Review the clean base for the retired file '+name+'.');
    const bytes = source.read(prior.role,prior.path,{absent:true,limit:cap});
    check((bytes?.length ?? 0) === prior.bytes && (bytes ? digest(bytes) : null) === prior.sha256,
      'Restore the reviewed base or expected absence for '+name+' before retiring this overlay.');
    withdrawn.push(name);
  }
  return withdrawn;
}

// Read only the effective expanded trees. A missing source alone cannot
// establish that the build and both registries dropped a retired template.
export function verifyWithdrawals(withdrawn,player,host,dsrc) {
  const result = {retiredPlayerItemsChecked:0,retiredHostItemsChecked:0};
  const retired = withdrawnDecorations(withdrawn);
  if (!retired.keys.size) return result;
  function inspect(role,folder,source) {
    const root = folderOf(folder);
    const read = path=>readBytes(filename(root,path),binaryLimit,path);
    const absent = path=>!lstatSync(filename(root,path),{throwIfNoEntry:false});
    return inspectWithdrawal(retired,role,read,absent,source);
  }
  if (player) result.retiredPlayerItemsChecked = inspect('player',player);
  if (host) {
    const source = dsrc ? readBytes(filename(folderOf(dsrc),master),binaryLimit,master) : null;
    result.retiredHostItemsChecked = inspect('host',host,source);
  }
  return result;
}

// These are independent operator inputs. Review and installation must
// resolve the same files, without generating any of the observations.
function prepareSurveys(source, program, previous, surveys) {
  if (!surveys.length) return;
  check(source.roots.dsrc,'Supply --dsrc to inspect the habitat survey tables.');
  const prior = new Map((previous?.inputs ?? []).filter(file => file.role === 'dsrc').map(file => [file.path,file]));
  const stations = new Set();
  const datasets = new Set();
  for (const {parent,item} of surveys) {
    const binding = program.entries.find(entry => entry.id === item.binding);
    check(item.feature === 'M480' && binding && binding.id === parent.id && binding.fingerprint === parent.fingerprint,
      'Review each survey against its current world binding.');
    const dataset = item.configuration.slice(0,-1).split('\n').at(-1).split(' ')[1];
    check(/^[a-z][a-z0-9_-]{0,63}$/.test(dataset) && !datasets.has(dataset),
      'Use a distinct portable dataset directory for each M480 survey.');
    datasets.add(dataset);
    const prefix = server + 'datatables/outpost/habitat/' + dataset + '/';
    const files = checkSurveyDataset(binding,item.configuration,item.revision,
      filename(source.roots.dsrc,prefix.slice(0,-1)),stations);
    for (const file of files) {
      const path = prefix + file.name;
      const bytes = source.read('dsrc',path,{limit:96*1024});
      check(bytes.length === file.bytes && digest(bytes) === file.sha256,
        'The inventory changed while reviewing ' + path + '. Read all five tables together.');
      check(!prior.has(path) || prior.get(path).sha256 === file.sha256,
        'Keep the prior survey intact. Give changed M480 tables a new dataset directory and revision.');
    }
  }
}

export function prepareSources(program, folders, previous, packs = [], surveys = []) {
  const source = folderSnapshot(folders.dsrc,folders.client);
  prepareSurveys(source,program,previous,surveys);
  const outputs = new Map();
  let total = 0;
  const writes = {
    get:name => outputs.get(name),
    add(name,bytes) {
      check(!outputs.has(name),'A release tries to emit a file twice.');
      total += bytes.length;
      check(total <= cap,'Proposed source files exceed 48 MiB. Separate this release.');
      outputs.set(name,Buffer.from(bytes));
    }
  };
  const members = kind => program.entries.filter(row => row.method === kind);
  const assets = prepareAssets(program,members('prepareAssets'));
  prepareStrings(source,writes,members('prepareStrings'),program.retiredWrites);
  const tables = members('prepareTable');
  prepareTable(source,writes,tables.filter(e=>e.values.operation === 'update'));
  const objects = members('prepareTemplate');
  const index = objects.length || packs.length ? loadPackSource(source.roots.dsrc) : null;
  const {changes,decorations,decorationHistory} =
    registerDecorations(index,packs,program,assets,previous,source,writes);
  const templates = prepareTemplate(source,writes,objects,index,changes) ?? null;
  check(Boolean(folders.host) === Boolean(decorations),
    'Use --host-files with the compiled host tree for a release containing decoration packs.');
  if (decorations) {
    const host = folderSnapshot(null,folders.host);
    decorations.master = inspectMaster(writes.get('dsrc/'+master),host.read('client',masterIff));
    decorations.compiledHost = inspectDecorations(changes,assets,
      path=>source.read('client',path),path=>host.read('client',path));
    const {path,bytes,sha256} = decorations.master;
    decorations.compiledHost.push({path,bytes,sha256});
    decorations.compiledHost.sort((a,b)=>compare(a.path,b.path));
  }
  for (const required of assets?.members ?? []) {
    const file = outputs.get('client/'+required.path);
    if (file) check(required.bytes === file.length && required.sha256 === digest(file),
      'The proposed data and mandatory client bytes disagree for '+required.path+'.');
  }
  const withdrawn = restorationInputs(source,previous,outputs);
  const retired = withdrawnDecorations(withdrawn);
  for (const file of assets?.members ?? []) check(!retired.names.has(file.path),
    'A required player file references a retired decoration.');
  if (decorations && retired.keys.size) verifyWithdrawals(withdrawn,folders.client,folders.host);
  return {inputs:source.inventory(),withdrawn,assets,templates,decorations,decorationHistory,outputs};
}
