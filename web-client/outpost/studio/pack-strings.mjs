// A decoration always appends to the clean English tables. Each table owns
// its own native ID sequence, including holes left by removed definitions.
import { assertId } from '../../public/outpost/model.mjs';
import { boundedArray, maximumEntries } from '../../public/outpost/operations/contracts.mjs';
import { readField } from '../../public/outpost/operations/fields.mjs';
import { worldOperations } from '../../public/outpost/operations/world.mjs';
import { nextStfId, readStf, validateStf } from '../../public/outpost/tools/stf-format.mjs';
import { check, compare, digest, fingerprint } from './content-source.mjs';

const tables = ['static_item_n','static_item_d'];
const decorationKey = /^item_op_[0-9a-f]{20}_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const capability = 'galaxy.strings/1';
const fields = worldOperations[capability].fields;
const keyPin = (table,key) => fingerprint(['string-key',table,'en',key]);
const numberPin = (table,id) => fingerprint(['string-number',table,'en',String(id)]);

// The caller authenticates the review. Keep the two ownership records in
// agreement with the effective values used by the native string writer.
function reservations(previous) {
  const active = new Map(), protectedWrites = new Map(), retired = new Set();
  if (previous == null) return {active,protectedWrites,retired};
  check(previous.schema === 'outpost-galaxy-review/1','Use the verified previous galaxy review.');
  for (const id of boundedArray(previous.retired,0,4096,'Retired definitions')) retired.add(id);
  for (const pair of boundedArray(previous.retiredWrites,0,16384,'Retired writes')) {
    const [hash,id] = boundedArray(pair,2,2,'Retired write');
    check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && typeof id === 'string' &&
      !protectedWrites.has(hash),'Invalid or repeated retired write in the previous review.');
    protectedWrites.set(hash,id);
  }
  for (const entry of boundedArray(previous.entries,0,maximumEntries,'Previous definitions')) {
    const {id,project,values:v} = entry;
    check(!active.has(id) && !retired.has(id),'Conflicting prior entry identity for '+id+'.');
    active.set(id,entry);
    if (entry.capability !== capability || v.locale !== 'en' || !tables.includes(v.table)) continue;
    check(v.namespace === project && id.startsWith(project+'.'),'Invalid string namespace for '+id+'.');
    readField(fields.numericId,v.numericId,'Previous string number for '+id);
    readField(fields.key,v.key,'Previous string key for '+id);
    const pins = new Set(boundedArray(entry.writes,2,2,'Previous string writes').map(fingerprint));
    for (const claim of [keyPin(v.table,v.key),numberPin(v.table,v.numericId)]) {
      check(pins.has(claim) && !protectedWrites.has(claim),'Conflicting prior string ownership for '+id+'.');
      protectedWrites.set(claim,id);
    }
  }
  return {active,protectedWrites,retired};
}

function allocateTable(table,rows,{active,protectedWrites,retired},bytes,result) {
  check(Buffer.isBuffer(bytes),'Supply the original English '+table+'.stf bytes.');
  const base = readStf(bytes), baseline = digest(bytes);
  const keys = new Set(base.entries.map(row => row.key.toLowerCase()));
  let cursor = nextStfId(base);
  const retained = new Map(), fresh = [];
  for (const row of rows) {
    const {id,project,key} = row;
    check(!retired.has(id),'The entry '+id+' was retired. Use a new decoration identity.');
    check(!keys.has(key),'The key '+key+' already exists in the clean '+table+' table or this batch.');
    keys.add(key);
    const prior = active.get(id);
    const claim = keyPin(table,key);
    if (prior) {
      const v = prior.values;
      check(prior.capability === capability && prior.project === project && v.namespace === project &&
        v.table === table && v.locale === 'en' && v.key === key && protectedWrites.get(claim) === id,
        'Keep the original project, English table and permanent key for '+id+'.');
      check(v.numericId >= cursor,'The clean '+table+' counter has overtaken '+id+'. Review the installed base.');
      retained.set(v.numericId,row);
    } else {
      check(!protectedWrites.has(claim),'The key '+key+' belongs to an existing or retired definition in '+table+'.');
      fresh.push(row);
    }
  }

  // Omitted entries become retired writes during release resolution. Reserve
  // their numbers here too. Never advance past an unclaimed slot unless this
  // batch supplies its actual row, just as prepareStrings requires.
  const additions = [];
  let index = 0;
  while (retained.size || index < fresh.length) {
    check(cursor <= fields.numericId.max,'No new native IDs remain in '+table+'.');
    const number = cursor++;
    let row = retained.get(number);
    if (row) retained.delete(number);
    else {
      if (protectedWrites.has(numberPin(table,number))) continue;
      check(index < fresh.length,'An unreserved gap precedes an existing '+table+' ID. Review the clean base and history.');
      row = fresh[index++];
    }
    result.set(row.id,{namespace:row.project,numericId:number,baseline});
    additions.push({id:number,key:row.key,text:row.text,sourceCrc:0xffffffff});
  }
  validateStf({...base,nextId:cursor,entries:[...base.entries,...additions]});
}

export function allocateDecorations(records,previous,readSource) {
  const groups = new Map(tables.map(table => [table,[]]));
  const ids = new Set(), result = new Map();
  for (const row of boundedArray(records,0,maximumEntries,'Decoration strings')) {
    const {id,project,key,table} = row;
    assertId(project);
    check(typeof id === 'string' && id.startsWith(project+'.') && /^[a-z][a-z0-9_-]{0,47}$/.test(id.slice(project.length+1)) &&
      !ids.has(id),'Use a unique, project-qualified decoration entry ID.');
    ids.add(id);
    check(groups.has(table) && decorationKey.test(readField(fields.key,key,'Decoration key')),
      'Use an English static item table and the permanent item_op_ key.');
    groups.get(table).push(row);
  }
  const history = reservations(previous);
  for (const [table,rows] of groups) {
    if (!rows.length) continue;
    rows.sort((a,b) => compare(a.id,b.id));
    allocateTable(table,rows,history,readSource('string/en/'+table+'.stf'),result);
  }
  return result;
}
