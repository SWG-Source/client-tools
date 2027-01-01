// Admission evidence for the installed Old Flurry pair. A project name alone
// cannot identify a ship, and shared stock tables are common to many ships.
import { join, resolve } from 'node:path';
import { parseData } from '../../public/outpost/parse.mjs';
import { assetMember, sharedInput } from '../../public/outpost/operations/world.mjs';
import kit from '../../public/outpost/resources/kit-index.json' with { type:'json' };
import { check, compare, digest, fingerprint, readBytes } from './content-source.mjs';
import { server } from './pack-source.mjs';
import { memberRoot } from './operation-sources.mjs';

const crest = {
  chassisKey:'player_razor_crest',
  shipTemplate:'object/ship/player/player_razor_crest.iff',
  deviceTemplate:'object/intangible/ship/razor_crest_pcd.iff',
  deedTemplate:'object/tangible/ship/crafted/chassis/razor_crest_deed.iff',
  interiorId:'datatables/ship_interiors/player_razor_crest.iff'
};
const dedicated = new Set(kit.outputs.client.filter(path => path.includes('razor_crest')));
const deed = 'old_flurry/razor_crest_deed.java';
const patches = new Map([
  ['library/space_utils.java',1],
  ['library/space_transition.java',3],
  ['space/terminal/terminal_space.java',1],
  ['space/combat/combat_ship_player.java',1]
]);
const decode = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const parse = bytes => parseData(decode(bytes));

function checkShip(row, project, policy, metadata) {
  const installed = project.entries.find(e => e.capability === 'galaxy.ship/1').values;
  const actual = row.values;
  for (const name of Object.keys(crest))
    check(actual[name] === installed[name], 'The Razor Crest '+name+' differs from the paired ship.');
  check(actual.certification === policy.certification, 'Use the certification on the paired Razor Crest hull.');
  check(fingerprint([...actual.stations].sort()) === fingerprint([...installed.stations].sort()),
    'Use the pilot chair and ship terminal in the paired Razor Crest interior.');
  // The native deed clears donor fittings. Leave equipment selection and
  // boarding policy to the operator. The kit still enforces a solo roster.
  if (actual.fittings[0] !== 'stock') {
    for (const pin of actual.fittings) {
      const [slot,component] = pin.split(':');
      check(component === 'empty' || Object.hasOwn(metadata.compatibility,slot),
        'The paired Razor Crest chassis has no usable '+slot+' slot.');
    }
  }
}

function checkResources(entries, required, galaxy) {
  const pins = new Map();
  for (const {values} of entries) {
    check(values.galaxyId === galaxy, 'Required client files name a different galaxy.');
    const members = values.members.map(assetMember);
    check(memberRoot(members) === values.requiredRootSha256, 'Refresh the client member digest before pairing.');
    for (const [i,{path}] of members.entries()) {
      check(!pins.has(path) || (sharedInput(path) && pins.get(path) === values.members[i]),
        'Resolve competing paired resources for '+path+'.');
      pins.set(path,values.members[i]);
    }
  }
  // A collection may split its mandatory pins across entries and include
  // additional resources. Every original member must still match exactly.
  for (const row of required.members) {
    const {path} = assetMember(row);
    check(pins.get(path) === row, 'Missing or changed Razor Crest client resource. Restore the paired pin for '+path+'.');
  }
}

// Treat comments as whitespace and preserve string and character literals.
// These are source witnesses for known Java 8 edits, never a compilation or
// an assertion that the selected entry points were reached in a running game.
function javaTokens(source) {
  const tokens = source.match(/"(?:\\.|[^"\\\n\r])*"|'(?:\\.|[^'\\\n\r])*'|\/\/[^\n\r]*|\/\*[\s\S]*?\*\/|[\w$]+|\S/g) ?? [];
  return ' '+tokens.filter(t => !t.startsWith('//') && !t.startsWith('/*')).join(' ')+' ';
}

// Compare the post-image of each pinned hunk with the actual merged source.
// Include surrounding context so a call name or an isolated helper cannot
// stand in for its guard, return path or invocation. Never apply the patch.
function edits(root) {
  const path = 'java/razor-crest.patch';
  const bytes = readBytes(join(root,'host',path),128*1024,'Old Flurry Java patch');
  check(digest(bytes) === kit.sha256[path], 'The pinned Old Flurry Java patch changed.');
  const result = new Map();
  for (const file of decode(bytes).split(/^--- a\/script\//m).slice(1)) {
    const [header,...hunks] = file.split(/^@@ [^\n]*\n/m);
    const name = header.split('\n')[0];
    check(patches.get(name) === hunks.length && !result.has(name), 'Unexpected Old Flurry Java edit set.');
    result.set(name,hunks.map(h => javaTokens(h.split('\n').filter(line => /^[ +]/.test(line))
      .map(line => line.slice(1)).join('\n'))));
  }
  check(result.size === patches.size, 'The paired Java patch is incomplete.');
  return result;
}

function javaSources(root,dsrc) {
  const added = edits(root);
  return [...patches.keys(),deed].sort().map(name => {
    const path = server+'script/'+name;
    const bytes = readBytes(resolve(dsrc,path),512*1024,'Merged Razor Crest source '+name);
    const source = decode(bytes).replaceAll('\r\n','\n');
    if (name === deed) {
      check(digest(Buffer.from(source)) === kit.sha256['java/script/'+deed],
        'Install the matching Old Flurry deed script in the server source.');
    } else {
      const tokens = javaTokens(source);
      const parts = name.slice(0,-5).split('/');
      const type = parts.pop();
      check(tokens.startsWith(javaTokens('package script.'+parts.join('.')+';')) &&
        tokens.includes(javaTokens('class '+type+' extends')),
        'The merged Razor Crest script has a different package or class in '+name+'.');
      let start = 0;
      for (const hunk of added.get(name)) {
        const at = tokens.indexOf(hunk);
        check(at >= start && at === tokens.lastIndexOf(hunk),
          'Review the Old Flurry Java merge in '+name+'. A required edit is missing, repeated or changed.');
        start = at+hunk.length-1;
      }
    }
    return {path,bytes:bytes.length,sha256:digest(bytes)};
  });
}

export async function pairedSource({entries,galaxy},directory,receiptSha256,dsrc) {
  const hulls = entries.filter(({capability,values:v}) => capability === 'galaxy.ship/1' &&
    (v.hullId === crest.chassisKey || Object.keys(crest).some(k => v[k] === crest[k])));
  const assets = entries.filter(row => row.capability === 'galaxy.assets/1');
  const indicated = hulls.length || entries.some(row => row.project === kit.id) ||
    assets.some(row => row.values.members.some(pin => dedicated.has(assetMember(pin).path)));
  if (!indicated) {
    check(directory == null && receiptSha256 == null, 'Remove the unrelated Old Flurry pair from this release.');
    return null;
  }
  check(typeof directory === 'string' && directory.trim() && typeof receiptSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(receiptSha256), 'The Razor Crest requires both --paired and its saved --receipt-sha256.');
  check(hulls.length === 1, 'A paired release needs exactly one matching Razor Crest ship definition.');
  check(assets.length, 'Add the paired Razor Crest client resources to this release.');
  const root = resolve(directory);
  // The importer rechecks the entire original pair, including both descriptors,
  // the host overlay, the merged chassis and each stored client TRE member.
  const {importPair} = await import('./operation-kit.mjs');
  const files = await importPair(root,receiptSha256);
  const draft = parse(files.get('policy.draft.json'));
  check(draft.galaxy === galaxy, 'The paired Razor Crest kit belongs to a different galaxy.');
  const metadata = parse(files.get('provenance.json'));
  checkShip(hulls[0],parse(files.get('project.json')),draft.entries[kit.id+'.ship'],metadata);
  checkResources(assets,draft.entries[kit.id+'.files'],galaxy);
  return {...inspectPairSources(files,root,receiptSha256,dsrc),ship:hulls[0].id};
}

// A receipt-bound inventory of the source kit and optional integrated Java
// edits is useful even before an operator has selected a release identity.
export function inspectPairSources(files,root,receiptSha256,dsrc) {
  const metadata = parse(files.get('provenance.json'));
  check(metadata.receiptSha256 === receiptSha256,'The imported ship came from another receipt.');
  const java = dsrc == null ? null : javaSources(root,dsrc);
  const bytes = readBytes(join(root,'host/receipt.json'),2*1024**2,'Paired host receipt');
  check(digest(bytes) === receiptSha256, 'The paired host receipt changed during verification.');
  const receipt = parse(bytes);
  const host = receipt.files.filter(f => f.path.startsWith('host/'))
    .map(({path,bytes,sha256}) => ({path,bytes,sha256})).sort((a,b) => compare(a.path,b.path));
  return {
    id:kit.id, revision:kit.kit, version:receipt.version, receiptSha256,
    clientSha256:receipt.clientSha256, archiveSha256:receipt.archive.sha256,
    requiredRootSha256:metadata.requiredRootSha256, serverSha256:fingerprint(host),
    java
  };
}
