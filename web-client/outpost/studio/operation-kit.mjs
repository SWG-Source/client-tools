// Bridge from the pinned, two-part Old Flurry release to the definition editor.
// Read only registered resources. Never load the Java, SQL or scripts in a kit.
import { join, resolve } from 'node:path';
import { parseData } from '../../public/outpost/parse.mjs';
import { maxArchiveSize, validateClient } from '../../public/outpost/client.mjs';
import kit from '../../public/outpost/resources/kit-index.json' with { type:'json' };
import { readDtii } from '../../public/outpost/tools/table-format.mjs';
import { readTreIndex } from '../../public/outpost/tools/tre-format.mjs';
import { expand, projectFormat, validateDefinitions } from '../../public/outpost/operations/contracts.mjs';
import { readField } from '../../public/outpost/operations/fields.mjs';
import { shipSlot } from '../../public/outpost/operations/world.mjs';
import { check, compare, digest, readBytes } from './content-source.mjs';
import { pairedChassis, verifyRelease } from './galaxy.mjs';
import { available, collectProjects, maintenanceForm, operatorForm } from './operation-plan.mjs';
import { memberRoot } from './operation-sources.mjs';

const parse = bytes => parseData(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
const json = value => Buffer.from(JSON.stringify(value,null,2)+'\n');

function reader(root,pin) {
  check(/^[0-9a-f]{64}$/.test(pin),'Supply a saved SHA-256 from the operator who prepared the pair.');
  verifyRelease(root,pin);
  const bytes = readBytes(join(root,'host/receipt.json'),2*1024**2,'Host receipt');
  check(digest(bytes) === pin,'The host receipt changed.');
  const expected = new Map(parse(bytes).files.map(row => [row.path,row]));
  return (path,limit = 16*1024**2) => {
    const row = expected.get(path);
    check(row && row.bytes <= limit,'Missing or oversized kit file '+path+'.');
    const data = readBytes(join(root,path),row.bytes,path);
    check(data.length === row.bytes && digest(data) === row.sha256,'Changed kit file '+path+'.');
    return data;
  };
}

async function assetPins(client,read) {
  const bytes = read('client/'+client.archive.name,maxArchiveSize);
  const tree = await readTreIndex(new Blob([bytes]));
  check(tree.format === 'TREE' && tree.sorted && !tree.crcErrors && tree.entries.size === client.files.length &&
    tree.count === client.files.length,'The prepared TRE index must contain exactly the reviewed files in lookup order.');
  const members = [];
  let chassis;
  const table = 'datatables/space/ship_chassis.iff';
  for (const {path,sha256} of client.files) {
    const entry = tree.entries.get(path);
    check(entry?.size > 0 && entry.method === 0 && entry.size === entry.stored && entry.crcValid,
      'Prepare a stored member with its correct path CRC for '+path+'.');
    check(digest(bytes.subarray(entry.offset,entry.offset+entry.size)) === sha256,'Changed TRE member '+path+'.');
    if (path === table) chassis = pairedChassis(bytes.subarray(entry.offset,entry.offset+entry.size),
      read('host/shared/'+table));
    members.push({path,bytes:entry.size,sha256});
  }
  members.sort((a,b) => compare(a.path,b.path));
  check(chassis,'Missing native ship chassis.');
  const slots = Object.entries(chassis).filter(([slot,tags]) => shipSlot.test(slot) && typeof tags === 'string' && tags.trim());
  check(['engine','reactor'].every(name => slots.some(([slot]) => slot === name)),'Missing essential ship slots.');
  const compatibility = Object.fromEntries(slots.map(([slot,tags]) => [slot,tags.trim().split(/[,\s]+/)]));
  return {compatibility,pins:{members:members.map(m => [m.path,m.bytes,m.sha256].join(':')),requiredRootSha256:memberRoot(members)}};
}

function records(bytes) {
  const { columns, rows } = readDtii(bytes);
  const names = columns.map(c => c.name);
  check(names.length === new Set(names).size,'Ambiguous table in the paired kit.');
  return rows.map(row => Object.fromEntries(names.map((name,i) => [name,row[i]])));
}

function shipFields(read) {
  const chassisKey = 'player_razor_crest';
  const shipTemplate = 'object/ship/player/'+chassisKey+'.iff';
  const interiorId = 'datatables/ship_interiors/'+chassisKey+'.iff';
  const deviceTemplate = 'object/intangible/ship/razor_crest_pcd.iff';
  const deedTemplate = 'object/tangible/ship/crafted/chassis/razor_crest_deed.iff';
  const server = path => read('host/server/'+path);
  const sharedTemplate = 'object/ship/player/shared_'+chassisKey+'.iff';
  check(server(shipTemplate).includes(Buffer.from(sharedTemplate+'\0')),'The server hull has a different shared template.');
  const hull = read('host/shared/'+sharedTemplate);
  server(deviceTemplate);
  server(deedTemplate);
  const certification = 'cert_starships_yt2400';
  check(hull.includes(Buffer.from(certification+'\0')),'Check the ship certification against the reviewed template.');
  const rows = records(server('datatables/ship/shiptype.iff')).filter(row => row.name === chassisKey);
  check(rows.length === 1,'The merged ship type table needs one registered hull.');
  const donorFittings = Object.entries(rows[0]).filter(([slot,value]) => shipSlot.test(slot) && value)
    .map(([slot,value]) => slot+':'+value);
  const roles = new Map([
    ['object/tangible/shipcontrol/shipcontrol_falcon.iff','pilot'],
    ['object/tangible/terminal/terminal_pob_ship.iff','terminal']
  ]);
  const stations = records(server(interiorId)).map(row => {
    const role = roles.get(row.strTemplate);
    check(role && row.strCellName && Number(row.intNoCreate) === 0,'Check the registered ship stations before importing.');
    roles.delete(row.strTemplate);
    return role+':'+row.strCellName;
  });
  check(!roles.size,'The pilot control and ship terminal must both be present.');
  return {
    // Stock chassis redemption clears the donor fittings. Preserve their
    // provenance but allow flight with other legal components.
    donorFittings,
    author:{chassisKey,shipTemplate,deviceTemplate,deedTemplate,interiorId,stations,fittings:['stock']},
    operator:{hullId:chassisKey,certification,boardingPolicy:'owner-pilot'}
  };
}

export async function importPair(directory,pin) {
  const root = resolve(directory);
  const read = reader(root,pin);
  const client = validateClient(parse(read('client/client.json',2*1024**2)));
  const {compatibility,pins} = await assetPins(client,read);
  const ship = shipFields(read);
  const project = validateDefinitions(available,{
    schema:projectFormat, project:kit.id, version:client.version, credit:kit.credit,
    entries:[
      {name:'ship',capability:'galaxy.ship/1',values:ship.author},
      {name:'files',capability:'galaxy.assets/1',values:{}}
    ]
  });
  const set = collectProjects([project]);
  const maintenance = maintenanceForm(set);
  const proposal = operatorForm(set,maintenance);
  proposal.galaxy = client.galaxy;
  Object.assign(proposal.entries[kit.id+'.ship'],ship.operator);
  const filePins = proposal.entries[kit.id+'.files'];
  Object.assign(filePins,pins,{galaxyId:client.galaxy,sequence:proposal.sequence,capabilities:[],signature:'release-ed25519'});
  const slot = set.entries.get(kit.id+'.ship');
  expand(slot.contract,slot.entry,{},ship.operator);
  const files = set.entries.get(kit.id+'.files').contract;
  for (const [name,value] of Object.entries(filePins))
    if (value !== null) readField(files.fields[name],value,'Imported '+name);
  const metadata = {
    status:'unsigned-draft', project:kit.id, version:client.version, credit:kit.credit, source:kit.source,
    revision:kit.kit, receiptSha256:pin, archiveSha256:client.archive.sha256, playerFiles:client.files.length,
    requiredRootSha256:pins.requiredRootSha256,
    donorFittings:ship.donorFittings,compatibility,
    fittingPolicy:'Use the pilot’s installed components. Redemption removes the donor fittings.',
    remaining:[
      'Retain the Old Flurry credit and noncommercial license. Supply both halves of the original release separately.',
      'Review the owner-pilot policy, credentials, native component fit and installed control scripts.',
      'For an upgrade regenerate policy from the previous signed release. Carry forward these file pins under the new sequence.',
      'Set the release ID, supported client build digests and SKU list. Confirm the galaxy and any required adapters.',
      'Review the source release, deploy through the galaxy operator and verify the actual in-world behavior.'
    ]
  };
  const outputs = new Map([
    ['project.json',json(project)],['bindings.json',json(maintenance)],['policy.draft.json',json(proposal)],
    ['provenance.json',json(metadata)],['LICENSE',read('client/LICENSE',128*1024)]
  ]);
  verifyRelease(root,pin);
  return outputs;
}
