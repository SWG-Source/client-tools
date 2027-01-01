// The contents of a compiled shared leaf must still match the reviewed
// declaration after a rebuild. File names alone cannot detect stale artwork.
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readMasterTab, readMasterDtii, cellValue, parseType } from '../../public/outpost/tools/table-format.mjs';
import { check, compare, digest, fingerprint, masterColumns, masterTypes, masterLimits, masterTextBytes } from './content-source.mjs';
import { readStf } from '../../public/outpost/tools/stf-format.mjs';
import { pathCrc } from '../../public/outpost/tools/tre-format.mjs';
import { registryPath, registry, requireRegistrations } from './object-registry.mjs';

export const masterIff = 'datatables/item/master_item/master_item.iff';

const names = masterColumns.split('\t');
const types = masterTypes.split('\t');
const runtime = types.filter(t=>t!=='c').length;

function compiledMaster(data) {
  const table = readMasterDtii(data);
  check(table.version === '0001' && table.columns.length === runtime &&
    table.columns.every(({name,type},i)=>name === names[i] && type === types[i]),
  'Rebuild master_item.iff with the reviewed runtime layout.');
  return table;
}

// Compare every stored value, including existing items. Compiling only
// the new leaves can leave a valid looking build with a stale lookup table.
export function inspectMaster(source,data) {
  const tab = readMasterTab(masterTextBytes(source));
  const compiled = compiledMaster(data);
  check(tab.columns.length === names.length &&
    tab.columns.every(({name,type},i)=>name === names[i] && type === types[i]) &&
    tab.rows.length > 0 && tab.rows.length === compiled.rows.length && tab.rows.length <= masterLimits.rows,
  'Rebuild master_item.iff from the complete merged master_item.tab.');
  const specs = compiled.columns.map(({type})=>parseType(type));
  let legacyDefaults = 0;
  for (const [row,fields] of tab.rows.entries()) {
    for (const [column,spec] of specs.entries()) {
      const text = fields[column];
      // The stock table puts a human-readable label in this integer cell.
      // DataTableWriter reads it as zero. Preserve the original spelling.
      const legacy = fields[0] === 'rare_loot_chest_quality_1' &&
        names[column] === 'can_reverse_engineer' && text === 'Rare Loot Chest';
      if (legacy) legacyDefaults++;
      check((legacy ? 0 : cellValue(spec,text)) === cellValue(spec,compiled.rows[row][column]),
        'Recompile master_item.iff. The value at source line '+(row+3)+', '+names[column]+' differs.');
    }
  }
  return {path:masterIff,bytes:data.length,sha256:digest(data),rows:tab.rows.length,columns:runtime,legacyDefaults};
}

// Retiring a template source also removes its registration, localization
// and compiled object. Never interpret other approved output paths as files
// to delete. The signed history is used only to check absence.
export function withdrawnDecorations(paths = []) {
  const keys = new Set(), names = new Set(), pairs = new Map();
  for (const path of paths) {
    const match = /^dsrc\/sku\.0\/sys\.(shared|server)\/compiled\/game\/(object\/tangible\/outpost\/op_([a-f0-9]{20})\/(shared_)?deco_([a-z][a-z0-9_]{0,34}))\.tpf$/.exec(path);
    if (!match) continue;
    const [,role,leaf,scope,shared,slug] = match;
    const key = 'item_op_'+scope+'_'+slug;
    const name = leaf+'.iff';
    check((role==='shared') === Boolean(shared) && !names.has(name),'Invalid retired furniture path.');
    keys.add(key);
    names.add(name);
    pairs.set(key,(pairs.get(key) ?? 0)+1);
  }
  check([...pairs.values()].every(count=>count===2),'Retire both halves of each decoration together.');
  return {keys,names};
}

export function inspectWithdrawal(retired,role,read,absent,source) {
  const {keys,names} = retired;
  check(keys.size && (role==='player' || role==='host'),'Expected a decoration retirement and an expanded tree.');
  const entries = registry(read(registryPath));
  for (const path of names) {
    check(!entries.has(pathCrc(path)),'A retired object CRC remains in the '+role+' registry for '+path+'.');
    check(absent(path),'A retired object remains in the '+role+' build at '+path+'.');
  }
  if (role === 'player') {
    for (const table of ['static_item_n','static_item_d']) {
      const rows = readStf(read('string/en/'+table+'.stf')).entries;
      check(!rows.some(row=>keys.has(row.key.toLowerCase())),
        'Rebuild '+table+'.stf without the retired decorations.');
    }
  } else {
    const data = read(masterIff);
    if (source) inspectMaster(source,data);
    for (const [key,name] of compiledMaster(data).rows) {
      check(!keys.has(key.toLowerCase()) && !names.has(name.toLowerCase().replaceAll('\\','/')),
        'A retired decoration remains in the compiled host item table.');
    }
  }
  return keys.size;
}

// All 30 reviewed furniture pairs have one compiled layout per role. Keep
// form versions, base references, parameter order and every fixed field.
// Only the four values supplied by serverText and sharedText can vary.
const layouts = {
  server:'16f8b4b059d00d7a1bc26ddc356bfbb64889a7ec6258408f67eb62a90dd192fa',
  shared:'3d227cf223ed90bb9d45bfb101ec8e992e71247add8e9b6848cadc076518b1a1'
};

export function inspectCompiledLeaf(data,role,fields) {
  check(data.length > 0 && data.length <= 65536,'A furniture leaf exceeds its compiled size limit.');
  const {nodes} = parseIff(data);
  const remaining = new Map(Object.entries(fields));
  const layout = nodes.map(({kind,parent,tag,dataOffset,end}) => {
    const line = [kind,parent,tag];
    if (kind === 'form') return line;
    const bytes = data.subarray(dataOffset,end);
    const key = bytes.toString('latin1',0,bytes.indexOf(0));
    if (!remaining.has(key)) return [...line,digest(bytes)];
    // SINGLE followed by a nul-terminated string, or SINGLE followed
    // by a pair of SINGLE string parameters for a localized StringId.
    const value = remaining.get(key);
    const expected = key+'\0\x01'+(Array.isArray(value)
      ? '\x01'+value[0]+'\0\x01'+value[1] : value)+'\0';
    check(bytes.equals(Buffer.from(expected,'latin1')),
      'Recompile the '+role+' furniture template. Its '+key+' differs from the approved declaration.');
    remaining.delete(key);
    return [...line,key];
  });
  check(remaining.size === 0 && fingerprint(layout) === layouts[role],
    'Unrecognized compiled '+role+' furniture layout. Review the compiler and inherited template definitions.');
}

// Read the expanded object trees. Neither the host build nor player files
// are copied into the release. The client dictionaries are checked against
// the projected STF edits separately by prepareSources.
export function inspectDecorations(changes,assets,readClient,readHost) {
  const members = new Map(assets.members.map(m=>[m.path,m]));
  const host = [];
  function player(path) {
    const file = members.get(path);
    const data = readClient(path);
    check(file && file.bytes === data.length && file.sha256 === digest(data),
      'The expanded client file differs from its required pin for '+path+'.');
    return data;
  }
  function built(path) {
    const data = readHost(path);
    host.push({path,bytes:data.length,sha256:digest(data)});
    return data;
  }
  const leaves = [...changes.values()];
  requireRegistrations(player(registryPath),leaves.map(r=>r.sharedTemplate),'player');
  requireRegistrations(built(registryPath),leaves.flatMap(r=>[r.serverTemplate,r.sharedTemplate]),'host');
  const appearances = new Set();
  for (const {key,serverTemplate,sharedTemplate,archetype} of leaves) {
    const data = player(sharedTemplate);
    inspectCompiledLeaf(data,'shared',{
      objectName:['static_item_n',key],detailedDescription:['static_item_d',key],
      appearanceFilename:archetype.appearance
    });
    check(data.equals(built(sharedTemplate)),'Host and player use different builds of '+sharedTemplate+'.');
    inspectCompiledLeaf(built(serverTemplate),'server',{sharedTemplate});
    appearances.add(archetype.appearance);
  }
  for (const path of appearances) player(path);
  return host.sort((a,b)=>compare(a.path,b.path));
}
