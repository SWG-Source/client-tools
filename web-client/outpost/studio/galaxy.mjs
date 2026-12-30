// Local packaging only. The operator builds a fresh overlay from a reviewed
// source kit. Nothing in the supplied directories is executed or installed.
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readSync, realpathSync, renameSync, writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { assertId, validateRef } from '../../public/outpost/model.mjs';
import { maxArchiveSize, validateClient } from '../../public/outpost/client.mjs';
import { parseData } from '../../public/outpost/parse.mjs';
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readStf } from '../../public/outpost/tools/stf-format.mjs';
import { createTre, readTreIndex, treLimits } from '../../public/outpost/tools/tre-format.mjs';
import index from '../../public/outpost/resources/kit-index.json' with { type: 'json' };

const usage = `node outpost/studio/galaxy.mjs pack --kit KIT --inputs INPUTS --overlay OVERLAY
    --out NEW_DIRECTORY --galaxy ID --version X.Y.Z --credit "Operator name"
node outpost/studio/galaxy.mjs verify --release DIRECTORY [--receipt-sha256 HEX]

Prepare a local, noncommercial Razor Crest release from your own files.
Use the original Old Flurry kit at ${index.kit}.
Provide the exact 25 inputs and the separate output directory from build.py.
Choose a new folder under an existing parent outside your source and game trees.
Review permissions for all files before packing. The command creates a player
archive and a separate operator package. It never updates a live installation.
Verify reads both folders against host/receipt.json without writing anything.
Use the receipt digest saved at packing time to check the receipt itself.`;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');
const decode = bytes => parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const record = ([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) });
const paths = groups => Object.entries(groups).flatMap(([scope, names]) => names.map(name => scope + '/' + name)).sort();
const check = (condition, message) => { if (!condition) throw new Error(message); };

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function options([command, ...args]) {
  check(command === 'pack' || command === 'verify', usage);
  const names = command === 'verify' ? ['release', 'receipt-sha256']
    : ['kit', 'inputs', 'overlay', 'out', 'galaxy', 'version', 'credit'];
  const { values } = parseArgs({
    args, options: Object.fromEntries(names.map(key => [key, { type: 'string', multiple: true }]))
  });
  for (const key of names) {
    if (key === 'receipt-sha256' && !values[key]) continue;
    check(values[key]?.length === 1 && values[key][0].trim(), `Provide one value for --${key}.`);
    values[key] = values[key][0];
  }
  if (command === 'verify') {
    const pin = values['receipt-sha256']?.toLowerCase();
    check(pin === undefined || digest(pin), 'Use the 64 hex digits printed for host/receipt.json.');
    return { release: values.release, pin };
  }
  assertId(values.galaxy);
  validateRef({ project: index.id, version: values.version });
  check(values.credit === values.credit.trim() && [...values.credit].length <= 80 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(values.credit), 'Use a single line of 1 to 80 characters for credit.');
  return values;
}

function inside(parent, path) {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function directory(name) {
  const path = resolve(name);
  check(lstatSync(path).isDirectory() && !relative(path, realpathSync.native(path)),
    'Use real directories without symbolic links.');
  return path;
}

function destination(name, roots) {
  const out = resolve(name);
  const parent = directory(dirname(out));
  const source = resolve(import.meta.dirname, '../..');
  check(![source, ...roots].some(dir => inside(dir, out)), 'Keep output separate from source, inputs and overlay.');
  for (let dir = parent; ; dir = dirname(dir)) {
    check(!lstatSync(join(dir, '.git'), { throwIfNoEntry: false }), 'Choose a location outside Git checkouts.');
    if (dir === dirname(dir)) break;
  }
  check(!lstatSync(out, { throwIfNoEntry: false }), 'Output already exists. Use a new directory for this version.');
  return out;
}

// Only paths from the reviewed index can become filesystem paths. Neither
// names in an overlay manifest nor user-supplied labels select any files.
function read(root, path, limit = treLimits.perFile, { digestOnly = false } = {}) {
  const name = join(root, path);
  const entry = lstatSync(name);
  check(entry.isFile() && entry.nlink === 1 && inside(root, name) && !relative(name, realpathSync.native(name)),
    `Use a regular, unlinked file for ${path}.`);
  const fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    check(before.dev === entry.dev && before.ino === entry.ino && before.size > 0 && before.size <= limit,
      `Unexpected file or size for ${path}.`);
    const hash = digestOnly ? createHash('sha256') : null;
    const bytes = Buffer.allocUnsafe(hash ? Math.min(before.size, 1024 * 1024) : before.size);
    let offset = 0;
    while (offset < before.size) {
      const size = readSync(fd, bytes, hash ? 0 : offset, Math.min(bytes.length, before.size - offset));
      check(size > 0, `Short read of ${path}.`);
      if (hash) hash.update(bytes.subarray(0, size));
      offset += size;
    }
    const after = fstatSync(fd);
    check(after.size === before.size && after.ctimeMs === before.ctimeMs && after.mtimeMs === before.mtimeMs,
      `Changed while reading ${path}.`);
    return hash ? { bytes: before.size, sha256: hash.digest('hex') } : bytes;
  } finally { closeSync(fd); }
}

export { read as readKitFile };

function inspectLayout(root, names, issue) {
  const expected = new Set(names);
  const dirs = new Set(['']);
  for (const name of names) {
    for (let n = name.indexOf('/'); n >= 0; n = name.indexOf('/', n + 1)) dirs.add(name.slice(0, n));
  }
  for (const dir of dirs) {
    let entries;
    try { entries = readdirSync(directory(join(root, dir)), { withFileTypes: true }); }
    catch (error) {
      if (error.code !== 'ENOENT') issue(`Unreadable directory ${dir || '.'}. ${error.message}`);
      continue;
    }
    for (const entry of entries) {
      const name = dir ? dir + '/' + entry.name : entry.name;
      if (!(entry.isDirectory() ? dirs.has(name) : entry.isFile() && expected.delete(name)))
        issue(`Unexpected entry ${JSON.stringify(name)}. Use a fresh, unmixed directory.`);
    }
  }
  for (const name of expected) issue(`Missing file ${name}.`);
  return expected;
}

function readGroup(root, names) {
  inspectLayout(root, names, message => { throw new Error(message); });
  let remaining = treLimits.total;
  return new Map(names.map(name => {
    const bytes = read(root, name, Math.min(treLimits.perFile, remaining));
    remaining -= bytes.length;
    return [name, bytes];
  }));
}

function readKit(root) {
  const kit = new Map();
  for (const [path, digest] of Object.entries(index.sha256)) {
    const data = read(root, path, 2 * 1024 * 1024);
    check(sha256(data) === digest, `Changed kit file ${path}. Use the original revision ${index.kit}.`);
    kit.set(path, data);
  }
  const { shipFiles } = decode(kit.get('art/resources.json'));
  check(Object.keys(shipFiles).length === 24, 'Incomplete ship resources.');
  for (const [path, asset] of Object.entries(shipFiles)) {
    check(index.outputs.client.includes(path), 'Unknown art path.');
    const data = read(root, 'art/game/' + path);
    check(data.length === asset.bytes && sha256(data) === asset.sha256, `Original art changed at ${path}.`);
  }
  return { kit, shipFiles };
}

function chunks(data, type, tags) {
  const { roots, nodes } = parseIff(data);
  check(roots.length === 1 && nodes[0].kind === 'form' && nodes[0].tag === type, `Expected a ${type} form.`);
  return Object.fromEntries(tags.map(tag => {
    const hits = nodes.filter(n => n.kind === 'chunk' && n.tag === tag);
    check(hits.length === 1, `Expected one ${type} ${tag} chunk.`);
    const { dataOffset, end } = hits[0];
    return [tag, data.subarray(dataOffset, end)];
  }));
}

// A galaxy can have additional templates. Preserve its full registry and
// verify the six new names on both sides, including the unsigned ID order.
function registry(data) {
  const { DATA, CRCT, STRT, STNG } = chunks(data, 'CSTB', ['DATA', 'CRCT', 'STRT', 'STNG']);
  const count = DATA.readUInt32LE();
  check(DATA.length === 4 && count <= 500000 && CRCT.length === count * 4 && STRT.length === count * 4,
    'Invalid object registry sizes.');
  const entries = new Map(), names = new Set();
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const id = CRCT.readUInt32LE(i * 4);
    const offset = STRT.readUInt32LE(i * 4);
    const length = STNG.subarray(offset, offset + 1024).indexOf(0);
    check(length > 0 && id > previous, 'Invalid template name or registry order.');
    const name = STNG.toString('latin1', offset, offset + length);
    check(!names.has(name), 'Duplicate template name.');
    names.add(name);
    entries.set(id, name);
    previous = id;
  }
  return entries;
}

// Rules from the pinned kit's build.py. These tables extend the operator's
// YT-2400 records. Only the listed fields may differ from the selected donor.
const ship = 'player_razor_crest', donor = 'player_yt2400';
const template = `object/ship/player/${ship}.iff`, originalTemplate = `object/ship/player/${donor}.iff`;
const chassis = 'datatables/space/ship_chassis.iff';
const rowRules = new Map([
  ['datatables/ship/shiptype.iff', [{ name: donor }, { name: ship, HitPoints: 10000, massMax: 5255250 }]],
  ['datatables/ship/chassis_modifiers.iff', [{ strChassis: donor }, { strChassis: ship, fltMaxSpeedModifier: 0.82 }]],
  ['datatables/ship/ship_start_locations.iff', [{ template: originalTemplate },
    { template, slot: '', cell: 'bridge', x: 0, y: 0, z: -4.9 }]],
  ['datatables/space_combat/ship_droid_assignments.iff', [{ droidSpecies: donor + '.iff' },
    { droidSpecies: ship + '.iff' }]],
  ['datatables/structure/cell_height.iff', [{ template: originalTemplate, cell: 'bridge' },
    { template, max_height: 3.15, min_height: -0.2 }]],
  [chassis, [{ name: donor }, { name: ship }]]
]);
const stringRules = new Map([
  ['client/string/en/space_ship.stf', ship],
  ['client/string/en/space_item_n.stf', 'razor_crest_pcd'],
  ['client/string/en/space/space_item.stf', 'razor_crest_deed']
]);

function checkShipRow(path, { COLS, TYPE, ROWS }, appendOffset) {
  const rule = rowRules.get(path.slice(path.indexOf('/') + 1));
  check(rule, `No reviewed ship row for ${path}.`);
  const [selector, changes] = rule;
  const key = Object.keys(selector)[0];
  const width = COLS.readUInt32LE();
  check(width > 0 && width <= 4096, `Invalid column count in ${path}.`);
  const strings = bytes => bytes.toString('latin1').split('\0', width + 2);
  const names = strings(COLS.subarray(4)), types = strings(TYPE);
  check(names.length === width + 1 && names.pop() === '' && types.length === width + 1 && types.pop() === '' &&
    names.every(Boolean) && new Set(names).size === width && types.every(Boolean) &&
    [...Object.keys(selector), ...Object.keys(changes)].every(field => names.includes(field)),
    `Wrong ship table schema in ${path}.`);

  // Match the kit's compiled storage, including strings and paths. Read one
  // record at a time so a wide server table need not be expanded in memory.
  let offset = 4;
  function nextRow() {
    const row = Object.create(null);
    for (let i = 0; i < width; i++) {
      const kind = types[i][0];
      if (kind === 's' || kind === 'p') {
        const end = ROWS.indexOf(0, offset);
        check(end !== -1, `Incomplete string in ${path}.`);
        row[names[i]] = ROWS.toString('latin1', offset, end);
        offset = end + 1;
      } else {
        check(offset + 4 <= ROWS.length, `Incomplete field in ${path}.`);
        row[names[i]] = kind === 'f' ? ROWS.readFloatLE(offset) : ROWS.readInt32LE(offset);
        offset += 4;
      }
    }
    return row;
  }
  let source;
  const criteria = Object.entries(selector);
  const count = ROWS.readUInt32LE();
  check(count * width <= ROWS.length - 4, `Invalid row count in ${path}.`);
  for (let i = 0; i < count - 1; i++) {
    const row = nextRow();
    check(row[key] !== changes[key], `Ship already present in ${path}.`);
    if (criteria.every(([field, value]) => row[field] === value)) {
      check(!source, `Ambiguous donor in ${path}.`);
      source = row;
    }
  }
  check(source && offset === appendOffset, `Missing donor or invalid row boundary in ${path}.`);
  const added = nextRow();
  check(offset === ROWS.length, `Extra row data in ${path}.`);
  for (const [i, field] of names.entries()) {
    const value = Object.hasOwn(changes, field) ? changes[field] : source[field];
    const expected = types[i][0] === 'f' && typeof value === 'number' ? Math.fround(value) : value;
    check(added[field] === expected, `Wrong Razor Crest field ${field} in ${path}.`);
  }
  if (key === 'droidSpecies')
    check(added.usesDroidOrFlightComputer === 'flight_computer', `Missing flight computer in ${path}.`);
  if (key === 'name' && Object.hasOwn(added, 'weapon_0_hitweight'))
    check(added.weapon_0 === 'wpn_0' && added.weapon_1 === 'wpn_0', `Mismatched weapons in ${path}.`);
  return added;
}

function checkMerge(path, original, updated) {
  if (path.endsWith('/object_template_crc_string_table.iff')) {
    const old = registry(original), next = registry(updated);
    check(next.size === old.size + 6, `Expected six new registrations in ${path}.`);
    for (const [id, name] of old) check(next.get(id) === name, `Existing registration changed in ${path}.`);
    for (const { unsignedId, path: name } of index.registrations)
      check(!old.has(unsignedId) && next.get(unsignedId) === name, `Missing or conflicting registration for ${name}.`);
  } else if (path.endsWith('.stf')) {
    const old = readStf(original).entries, next = readStf(updated).entries;
    const byId = new Map(next.map(entry => [entry.id, entry]));
    check(next.length === old.length + 2 && old.every(row => {
      const entry = byId.get(row.id);
      return entry?.key === row.key && entry.text === row.text && entry.sourceCrc === row.sourceCrc;
    }), `Expected two new strings and all existing translations in ${path}.`);
    const key = stringRules.get(path);
    check(key, `No reviewed string keys for ${path}.`);
    for (const name of [key, key + '_d'])
      check(!old.some(entry => entry.key === name) && next.some(entry => entry.key === name && entry.text.trim()),
        `Expected a new, nonempty string for ${name} in ${path}.`);
  } else {
    const table = bytes => chunks(bytes, 'DTII', ['COLS', 'TYPE', 'ROWS']);
    const old = table(original), next = table(updated);
    check(old.COLS.equals(next.COLS) && old.TYPE.equals(next.TYPE) &&
      next.ROWS.readUInt32LE() === old.ROWS.readUInt32LE() + 1 && next.ROWS.length > old.ROWS.length &&
      old.ROWS.subarray(4).equals(next.ROWS.subarray(4, old.ROWS.length)),
      `Expected a single appended row and unchanged existing rows in ${path}.`);
    return checkShipRow(path, next, old.ROWS.length);
  }
}

function verifyOverlay(inputs, overlay, shipFiles) {
  const report = decode(overlay.get('manifest.json'));
  const targets = paths(index.outputs);
  const paired = new Map();
  check(report && !Array.isArray(report) && Object.keys(report).length === targets.length,
    'Use the unmodified 51-file overlay manifest.');
  for (const path of targets) {
    const before = inputs.get(path), data = overlay.get(path), row = report[path];
    check(row && Object.keys(row).length === 2 && row.original === (before ? sha256(before) : null) &&
      row.new === sha256(data), `The input or output digest differs at ${path}. Rebuild both sides together.`);
    if (before) {
      const added = checkMerge(path, before, data);
      if (path.endsWith('/' + chassis)) paired.set(path, added);
    } else if (path.endsWith('.iff')) parseIff(data);
  }
  const client = paired.get('client/' + chassis), shared = paired.get('shared/' + chassis);
  check(client && shared && Object.keys(client).length === Object.keys(shared).length &&
    Object.keys(client).every(field => client[field] === shared[field]),
    'The client and shared Razor Crest chassis rows differ.');
  for (const [path, asset] of Object.entries(shipFiles))
    check(report['client/' + path].new === asset.sha256, `Ship artwork changed at ${path}.`);
  for (const path of index.matching)
    check(overlay.get('shared/' + path).equals(overlay.get('client/' + path)), `The two sides differ at ${path}.`);
}

async function playerArchive(overlay) {
  const items = [...index.outputs.client].sort().map(path => ({
    path, file: new File([overlay.get('client/' + path)], basename(path))
  }));
  const archive = await createTre(items, { approved: true });
  const tree = await readTreIndex(archive);
  check(tree.sorted && !tree.crcErrors && tree.entries.size === items.length, 'Cannot verify the new TRE index.');
  const bytes = Buffer.from(await archive.arrayBuffer());
  const files = items.map(({ path }) => {
    const entry = tree.entries.get(path);
    const data = overlay.get('client/' + path);
    check(entry?.method === 0 && bytes.subarray(entry.offset, entry.offset + entry.size).equals(data),
      `Archive member differs from the release at ${path}.`);
    return { path, sha256: sha256(data) };
  });
  return { bytes, files };
}

export function notes(release) {
  const label = `${release.galaxy} ${release.version} · Razor Crest POB`;
  const notice = `${label}
Original ship, deed and integration by ${index.credit}.
${index.source}

Packaged for this galaxy by ${release.credit}.
Changes include a galaxy-specific merge of registry, tables and strings,
a client TRE, separate host resources, review notes and file digests.
The original art, supplied patches and license keep their original bytes.

Free noncommercial use only. Keep the LICENSE and credit with both parts,
identify any additional changes and respect third-party rights. No sales,
paid perks, advertising, sponsorship or donations tied to this work.
`;
  const player = `${label} · Player files

Confirm the galaxy and release with your operator. Compare the SHA-256
of client.json with the value supplied directly by the operator.
Use client.json and ${release.archive.name} together for this galaxy.
Keep the matching patched client files and use your operator's load order.
Only one copy of each merged registry, table and string resource should win.

The current Outpost Web Client includes the pilot-only launch UI. The
native/client.patch reference is for maintainers of older sources only.
Do not apply it twice. Use the matching Web Client build in Solo or Multi.

If anything differs, keep your original installation and ask the operator
for the correct release. Keep LICENSE and NOTICE.txt with the archive.
`;
  const host = `${label} · Operator files

Keep this folder private. This package does not deploy, grant a deed,
change your database or establish gameplay compatibility.

1. Compare receipt.json with both folders and review manifest.json against
   your current effective mounts. Back up the world, database, scripts,
   binaries, resource roots and the corresponding player release together.
   Rebuild against changed inputs or any existing names at new paths.
2. Stage server/ and shared/ at their matching game roots. Preserve local
   edits in every layer. Keep the server's template registry separate from
   the player's. Inspect the effective startup overrides before use.
3. Review java/razor-crest.patch and java/script/old_flurry/razor_crest_deed.java.
   Merge the four script edits and build all five scripts against the same
   galaxy libraries. Review native/seat.patch, then rebuild your game server.
   The optional bridge exception is excluded. See the pinned original
   documentation for source integration and compatibility notes.
4. Check all six mappings in database/registrations.json with the supported
   registration process for your database. The two .sql.txt files preserve
   Oracle reference scripts only. Never apply them to PostgreSQL.
5. Plan a saved maintenance stop. Require matching host and player releases
   and a working recovery set. Compare host/client.json with client/client.json
   before offering the player files. Publish the descriptor digest separately
   to players through your trusted channel. Preserve the original credits,
   license and notices. Confirm permission for any files you distribute.
6. Verify the deployment in game with a real character before opening access.
   Check deed redemption, pilot-only travel, chair release, relaunch, persistence
   and an ordinary passenger ship. If recovery is needed, stop new grants.
   Keep existing ship, deed and device definitions available for saved objects
   until migration or restoration of the complete matching backup.

${index.source.replace('/tree/', '/blob/')}/INSTALL.md
`;
  return { player, host, notice };
}

// The allowed release tree is defined locally. A path listed in a receipt
// never determines which file gets opened.
const playerArchivePath = 'client/' + index.id + '.tre';
const kitCopies = new Map([
  ['client/LICENSE', 'LICENSE'], ['host/LICENSE', 'LICENSE'],
  ['client/native/client.patch', 'native/client.patch']
]);
for (const path of ['java/razor-crest.patch', 'java/script/old_flurry/razor_crest_deed.java',
  'native/seat.patch', 'database/register.sql', 'database/verify.sql'])
  kitCopies.set('host/' + path + (path.endsWith('.sql') ? '.txt' : ''), path);
const hostOverlay = paths({ server: index.outputs.server, shared: index.outputs.shared });
const releasePaths = [
  ...kitCopies.keys(), ...hostOverlay.map(name => 'host/' + name),
  ...paths({ client: ['NOTICE.txt', 'README.txt', 'client.json'],
    host: ['NOTICE.txt', 'README.txt', 'client.json', 'database/registrations.json', 'manifest.json'] }),
  playerArchivePath
];

async function prepare({ galaxy, version, credit }, kit, inputs, overlay) {
  const { bytes, files } = await playerArchive(overlay);
  const archive = { name: basename(playerArchivePath), bytes: bytes.length, sha256: sha256(bytes) };
  const release = { format: 'outpost.client/1', id: index.id, galaxy, version, credit, kit: index.kit, archive, files };
  const descriptor = json(release);
  const { player, host, notice } = notes(release);
  const output = new Map();
  for (const role of ['client', 'host']) {
    output.set(role + '/NOTICE.txt', Buffer.from(notice));
    output.set(role + '/README.txt', Buffer.from(role === 'client' ? player : host));
    output.set(role + '/client.json', descriptor);
  }
  output.set(playerArchivePath, bytes);
  for (const path of hostOverlay) output.set('host/' + path, overlay.get(path));
  for (const [path, original] of kitCopies) output.set(path, kit.get(original));
  output.set('host/database/registrations.json', json(index.registrations));
  output.set('host/manifest.json', overlay.get('manifest.json'));
  // Last file written. Its digest is reported separately to the operator.
  output.set('host/receipt.json', json({
    format: 'outpost.host/1', id: index.id, galaxy, version, credit, kit: index.kit,
    source: index.source, clientSha256: sha256(descriptor), archive,
    inputs: [...inputs].map(record), files: [...output].map(record),
    status: 'prepared', gameplay: 'untested'
  }));
  return output;
}

function receiptRecords(records, names, label) {
  const allowed = new Set(names);
  check(Array.isArray(records) && records.length === allowed.size, `Incomplete ${label} list on host/receipt.json.`);
  const rows = new Map();
  for (const row of records) {
    check(allowed.delete(row?.path) && digest(row.sha256) && Number.isSafeInteger(row.bytes) && row.bytes > 0,
      `Invalid or repeated ${label} record on host/receipt.json.`);
    rows.set(row.path, row);
  }
  return rows;
}

function verifyRelease(root, pin) {
  const receiptName = 'host/receipt.json';
  const errors = [];
  const missing = inspectLayout(root, [...releasePaths, receiptName], message => errors.push(message));
  check(!missing.has(receiptName), errors.join('\n') + '\nCannot compare this release without host/receipt.json.');
  const bytes = read(root, receiptName, 2 * 1024 * 1024);
  const receiptHash = sha256(bytes);
  if (pin && pin !== receiptHash) errors.push('Changed host/receipt.json. The saved digest differs.');
  const receipt = decode(bytes);
  check(receipt?.format === 'outpost.host/1' && receipt.id === index.id && receipt.kit === index.kit &&
    receipt.source === index.source && receipt.status === 'prepared' && digest(receipt.clientSha256),
    'Use the original host/receipt.json for this kit.');
  const inputs = receiptRecords(receipt.inputs, paths(index.inputs), 'input');
  const records = receiptRecords(receipt.files, releasePaths, 'output');
  const descriptors = new Map();
  let manifest, matched = 0;
  for (const path of releasePaths) {
    if (missing.has(path)) continue;
    const expected = records.get(path);
    try {
      const descriptor = path === 'client/client.json' || path === 'host/client.json';
      const structured = descriptor || path === 'host/manifest.json';
      const limit = structured ? 2 * 1024 * 1024 : path === playerArchivePath ? maxArchiveSize : treLimits.perFile;
      const data = read(root, path, limit, { digestOnly: !structured });
      const actual = structured ? record([path, data]) : data;
      if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256)
        errors.push(`Changed file ${path}.`);
      else matched++;
      if (kitCopies.has(path) && actual.sha256 !== index.sha256[kitCopies.get(path)])
        errors.push(`Kit mismatch at ${path}.`);
      if (descriptor) descriptors.set(path, { hash: actual.sha256, release: validateClient(decode(data)) });
      if (path === 'host/manifest.json') manifest = decode(data);
    } catch (error) {
      errors.push(`Cannot verify ${path}. ${error.message}`);
    }
  }
  const client = descriptors.get('client/client.json'), host = descriptors.get('host/client.json');
  const archive = records.get(playerArchivePath);
  const paired = !!(client && host && client.hash === host.hash && client.hash === receipt.clientSha256 &&
    ['galaxy', 'version', 'credit', 'id', 'kit'].every(key => client.release[key] === receipt[key]) &&
    ['name', 'bytes', 'sha256'].every(key => client.release.archive[key] === receipt.archive?.[key]) &&
    client.release.archive.bytes === archive.bytes && client.release.archive.sha256 === archive.sha256);
  if (!paired) errors.push('Cannot confirm matching client/client.json, host/client.json and host receipt.');
  if (manifest && client) {
    const overlay = new Map(client.release.files.map(row => ['client/' + row.path, row.sha256]));
    for (const path of hostOverlay) overlay.set(path, records.get('host/' + path).sha256);
    for (const [path, hash] of overlay) {
      if (manifest[path]?.new !== hash || manifest[path]?.original !== (inputs.get(path)?.sha256 ?? null))
        errors.push(`Manifest mismatch at ${path}.`);
    }
  } else if (!manifest && !missing.has('host/manifest.json')) errors.push('Missing overlay manifest data.');
  const summary = [
    `${matched} of ${releasePaths.length} files match host/receipt.json.`,
    paired ? `Both descriptors identify ${client.release.galaxy} ${client.release.version} and match the receipt.`
      : 'The descriptor pair is unconfirmed.',
    `${receiptHash} host/receipt.json${pin ? '' : ' (no saved digest supplied)'}`
  ];
  check(!errors.length, [...summary, ...errors].join('\n'));
  return summary.join('\n');
}

function writeRelease(root, output) {
  // Both names share a parent and filesystem. Until the final rename, even
  // a process interruption leaves the requested release name unavailable.
  const staging = mkdtempSync(join(dirname(root), '.outpost-incomplete-'));
  try {
    for (const [path, bytes] of output) {
      const name = join(staging, path);
      mkdirSync(dirname(name), { mode: 0o700, recursive: true });
      directory(dirname(name));
      const fd = openSync(name, 'wx', 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally { closeSync(fd); }
    }
    verifyRelease(staging, sha256(output.get('host/receipt.json')));
    check(!lstatSync(root, { throwIfNoEntry: false }), 'Output already exists. Choose a new name.');
    renameSync(staging, root);
  } catch (error) {
    throw new Error(`Release unpublished. Discard the incomplete folder ${staging} before retrying.\n${error.message}`);
  }
}

async function main(args) {
  if (!args.length || args[0] === '--help' || args[0] === '-h') return console.log(usage);
  const opts = options(args);
  if (opts.release) {
    console.log(verifyRelease(directory(opts.release), opts.pin));
    console.log('Files verified locally. Deployment and gameplay still require review.');
    return;
  }
  const roots = [opts.kit, opts.inputs, opts.overlay].map(directory);
  const out = destination(opts.out, roots);
  const { kit, shipFiles } = readKit(roots[0]);
  const inputs = readGroup(roots[1], paths(index.inputs));
  const overlay = readGroup(roots[2], ['manifest.json', ...paths(index.outputs)]);
  verifyOverlay(inputs, overlay, shipFiles);
  const output = await prepare(opts, kit, inputs, overlay);
  writeRelease(out, output);
  console.log(`Prepared ${opts.galaxy} ${opts.version} locally. Keep host/ private.`);
  for (const name of ['client/client.json', 'client/razor-crest-pob.tre', 'host/receipt.json'])
    console.log(sha256(output.get(name)), name);
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(`JAFFM Outpost packaging failed. ${error.message}`);
    process.exitCode = 1;
  }
}
