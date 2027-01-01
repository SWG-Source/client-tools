// Read-only M480 inventory review. No data generation or game access.
// Only the release compiler can authorize the result.
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseDefinition } from '../../public/outpost/operations/contracts.mjs';
import { exact, readField } from '../../public/outpost/operations/fields.mjs';
import { worldOperations } from '../../public/outpost/operations/world.mjs';
import { checkGeography } from '../../public/outpost/operations/extensions/geography/configuration.mjs';
import { check, digest, readBytes } from './content-source.mjs';

const limit = 96 * 1024;
const site = 'station scene phase revision x_cm z_cm moisture_bp altitude_cm';
const product = site + ' primary blend';
const layouts = {
  moisture: site,
  material: product + ' surface',
  vegetation: product + ' radius_cm appearance',
  spawns: product + ' radius_cm region mobile creature',
  resources: product + ' resource minimum_bp maximum_bp'
};
const usage = 'node outpost/studio/habitat-survey.mjs --world FILE --policy FILE --tables DIRECTORY --revision NUMBER';

function integer(raw, low, high, field) {
  const n = Number(raw);
  check(Number.isSafeInteger(n) && String(n) === raw && n >= low && n <= high,
    'Use a canonical integer between ' + low + ' and ' + high + ' for ' + field + '.');
  return n;
}

function worldFor(bytes, owner) {
  const body = parseDefinition(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  const candidates = Array.isArray(body?.entries) ? body.entries : [body];
  const matches = candidates.filter(entry => entry?.id === owner);
  check(matches.length === 1 && matches[0].capability === 'galaxy.world/1',
    'Provide the one resolved world entry named in the policy header, or its complete operation review.');
  return matches[0];
}

function checkWorld(binding) {
  check(binding?.capability === 'galaxy.world/1', 'Resolve the world entry before checking the survey.');
  const contract = worldOperations[binding.capability];
  exact(binding.values, Object.keys(contract.fields), 'World values');
  for (const [name, field] of Object.entries(contract.fields)) readField(field, binding.values[name], name);
  contract.validate(binding.values);
}

function records(bytes, name) {
  const fields = layouts[name].split(' ');
  for (const value of bytes) check(value === 9 || value === 10 || (value >= 33 && value <= 126),
    name + '.tab needs visible ASCII cells separated by tabs and LF line endings.');
  const [header, types, ...lines] = bytes.toString('ascii').split('\n');
  check(header === fields.join('\t') && types === fields.map(() => 's').join('\t'),
    'Check the column names, order and string column types in ' + name + '.tab.');
  check(lines.pop() === '' && lines.length >= 1 && lines.length <= 64,
    name + '.tab needs 1 to 64 station rows and a final LF.');
  return lines.map((line, index) => {
    const cells = line.split('\t');
    check(cells.length === fields.length && cells.every(cell => cell.length > 0 && cell.length <= 2048),
      'Check the required columns and 2048-byte cell limit in ' + name + '.tab line ' + (index + 3) + '.');
    return Object.fromEntries(fields.map((key,i) => [key,cells[i]]));
  });
}

// Mirror the installed reader's integer interpolation. All products are
// exact at these bounds, including multiplication before the final division.
function membership(n, lo, peak, hi) {
  if (n <= lo || n >= hi) return 0;
  return Math.floor(n <= peak ? (n - lo) * 10000 / (peak - lo) : (hi - n) * 10000 / (hi - peak));
}

function checkProduct(ranges, altitude, moisture, row) {
  let best = 0;
  let total = 0;
  const factors = [];
  for (const [,lo,peak,hi,dry,ideal,wet] of ranges) {
    const weight = membership(altitude,lo,peak,hi) * membership(moisture,dry,ideal,wet);
    factors.push(weight);
    if (weight > factors[best]) best = factors.length - 1;
    total += weight;
  }
  check(total > 0, 'The recorded altitude and moisture fall outside all supported habitat ranges.');
  const parts = factors.map(factor => Math.floor(factor * 10000 / total));
  parts[best] += 10000 - parts.reduce((a,b) => a + b, 0);
  const expected = ranges.map(([name],i) => name + '=' + parts[i]).join(',');
  check(row.primary === ranges[best][0] && row.blend === expected,
    'The recorded primary habitat or complete ordered blend disagrees with the measured site and approved thresholds.');
}

function checkRows(tables, world, revision, ranges) {
  const occupied = new Set();
  const [west,south,east,north] = world.bounds;
  const count = tables.moisture.length;
  for (const [name,rows] of Object.entries(tables))
    check(rows.length === count, name + '.tab has a different number of stations.');
  let prior = 0n;
  for (let i = 0; i < count; ++i) {
    try {
      const row = tables.moisture[i];
      const material = tables.material[i];
      for (const name of ['material','vegetation','spawns','resources']) {
        const supplied = tables[name][i];
        const expected = name === 'material' ? row : material;
        for (const field of (name === 'material' ? site : product).split(' '))
          check(supplied[field] === expected[field], name + '.tab disagrees on ' + field + '.');
      }
      check(/^[1-9][0-9]{0,18}$/.test(row.station) && BigInt(row.station) > prior &&
        BigInt(row.station) <= 9223372036854775807n, 'Use increasing positive signed 64-bit marker IDs.');
      prior = BigInt(row.station);
      check(row.scene === world.world && row.phase === world.phase && row.revision === revision,
        'Check the scene, active phase and extension revision.');
      const cm = field => integer(row[field], -100000000, 100000000, field);
      const x = cm('x_cm'), z = cm('z_cm');
      check([x,z].every(n => Math.round(Math.fround(Math.fround(n) / 100) * 100) === n),
        'The marker loses centimetre precision at native coordinates.');
      const key = x + '/' + z;
      check(!occupied.has(key), 'Two markers occupy the same survey point.');
      occupied.add(key);
      checkProduct(ranges, cm('altitude_cm'), integer(row.moisture_bp, 0, 10000, 'moisture_bp'), material);
      check(material.surface.length <= 259 && /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.iff$/.test(material.surface),
        'Record the exact installed terrain surface template in material.tab.');
      const {appearance, radius_cm: plantRadius} = tables.vegetation[i];
      check(appearance.length <= 259 && /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.[A-Za-z0-9_]+$/.test(appearance),
        'Record the loaded collidable flora appearance in vegetation.tab.');
      const {radius_cm: spawnRadius,region,mobile,creature} = tables.spawns[i];
      check(/^[A-Za-z0-9_:@.-]{1,128}$/.test(region) && world.spawns.includes(mobile) &&
        /^[A-Za-z0-9_-]{1,128}$/.test(creature),
        'Check the spawnable region, approved mobile template and creature name in spawns.tab.');
      const reach = Math.max(integer(plantRadius,1,6400,'vegetation radius_cm'), integer(spawnRadius,1,6400,'spawns radius_cm'));
      check(x - reach >= west && z - reach >= south && x + reach < east && z + reach < north,
        'Keep both sample radii entirely inside the world bounds.');
      const {resource,minimum_bp,maximum_bp} = tables.resources[i];
      check(/^[A-Za-z0-9_-]{1,128}$/.test(resource), 'Check the immediate resource class in resources.tab.');
      integer(maximum_bp, integer(minimum_bp,1,10000,'minimum_bp'), 10000, 'maximum_bp');
    } catch (error) {
      throw new Error('Survey line ' + (i + 3) + '. ' + error.message);
    }
  }
  return count;
}

function inventory() {
  const snapshots = [];
  const read = (file, label, max = limit) => {
    const parameters = [resolve(file),max,label];
    const bytes = readBytes(...parameters);
    snapshots.push({parameters,bytes});
    return bytes;
  };
  function confirm() {
    for (const {parameters,bytes:initial} of snapshots)
      check(readBytes(...parameters).equals(initial), parameters[2] + ' changed during review. Read the complete set again.');
  }
  return {read,confirm};
}

function inspect(binding, bytes, revision, folder, inputs, requireManifest) {
  integer(revision,1,2147483647,'extension revision');
  const dataset = basename(folder);
  check(/^[a-z][a-z0-9_-]{0,63}$/.test(dataset), 'Use the deployed lowercase dataset name as the directory name.');
  checkWorld(binding);
  checkGeography('M480',bytes,binding);
  const text = bytes.toString('utf8');
  const lines = text.slice(0,-1).split('\n');
  if (requireManifest) check(lines.at(-1).startsWith('survey ' + dataset + ' '),
    'Use the exact installed dataset directory named by the complete M480 survey record.');
  const ranges = lines.slice(2).filter(line => line.startsWith('habitat ')).map(line => {
    const [,name,...values] = line.split(' ');
    return [name,...values.map(Number)];
  });
  const data = {};
  const files = [];
  for (const name of Object.keys(layouts)) {
    const file = name + '.tab';
    const contents = inputs.read(join(folder,file), file);
    data[name] = records(contents, name);
    files.push({name:file,bytes:contents.length,sha256:digest(contents)});
  }
  const count = checkRows(data, binding.values, revision, ranges);
  const manifest = ['survey',dataset,count,...files.map(file => file.sha256)].join(' ');
  if (lines.at(-1).startsWith('survey ')) {
    check(lines.at(-1) === manifest,
      'Survey data differs from this manifest. Review a new dataset and revision using the threshold-only draft.');
  } else checkGeography('M480', Buffer.from(text + manifest + '\n'), binding);
  inputs.confirm();
  return {manifest,files,stations:data.moisture.map(row => row.station)};
}

// For the release compiler. Require a complete, exact policy and inventory.
// The caller supplies the already resolved binding and local dataset directory.
export function checkSurveyDataset(binding, policyBytes, revision, folder, claimedStations = new Set()) {
  check((typeof policyBytes === 'string' || policyBytes instanceof Uint8Array) && policyBytes.length <= limit,
    'Supply the complete M480 policy as UTF-8 bytes or text.');
  check(typeof revision === 'string' || Number.isSafeInteger(revision), 'Supply the extension revision.');
  const {files,stations} = inspect(binding, Buffer.from(policyBytes), String(revision), resolve(folder), inventory(), true);
  check(!stations.some(id => claimedStations.has(id)),
    'A survey marker can serve only one active M480 assignment. Check the station IDs across the datasets.');
  for (const id of stations) claimedStations.add(id);
  return files;
}

export function surveyManifest({world, policy, tables, revision}) {
  check([world,policy,tables,revision].every(v => typeof v === 'string' && v.length > 0), usage);
  const inputs = inventory();
  const bytes = inputs.read(policy, 'Habitat policy');
  const owner = bytes.toString('utf8').split('\n',1)[0].split(' ')[2];
  const binding = worldFor(inputs.read(world,'World entry',2 * 1024 * 1024),owner);
  return inspect(binding, bytes, revision, resolve(tables), inputs, false).manifest;
}

function main() {
  const options = Object.fromEntries(['world','policy','tables','revision'].map(key => [key,{type:'string'}]));
  const {values,tokens} = parseArgs({options, tokens:true, allowPositionals:false, strict:true});
  check(tokens.length === 4 && Object.keys(values).length === 4 && tokens.every(t => t.kind === 'option'), usage);
  process.stdout.write(surveyManifest(values) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? usage : error.message);
    process.exitCode = 1;
  }
}
