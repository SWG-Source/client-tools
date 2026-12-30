// Local packaging only. The operator builds a fresh overlay from a reviewed
// source kit. Nothing in the supplied directories is executed or installed.
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readSync, realpathSync, writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { assertId, validateRef } from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readStf } from '../../public/outpost/tools/stf-format.mjs';
import { createTre, readTreIndex, treLimits } from '../../public/outpost/tools/tre-format.mjs';
import index from '../../public/outpost/resources/kit-index.json' with { type: 'json' };

const usage = `node outpost/studio/galaxy.mjs pack --kit KIT --inputs INPUTS --overlay OVERLAY
    --out NEW_DIRECTORY --galaxy ID --version X.Y.Z --credit "Operator name"

Prepare a local, noncommercial Razor Crest release from your own files.
Use the original Old Flurry kit at ${index.kit}.
Provide the exact 25 inputs and the separate output directory from build.py.
Choose a new folder under an existing parent outside your source and game trees.
Review permissions for all files before packing. The command creates a player
archive and a separate operator package. It never updates a live installation.`;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');
const decode = bytes => parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const record = ([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) });
const paths = groups => Object.entries(groups).flatMap(([scope, names]) => names.map(name => scope + '/' + name)).sort();
const check = (condition, message) => { if (!condition) throw new Error(message); };

function options([command, ...args]) {
  check(command === 'pack', usage);
  const names = ['kit', 'inputs', 'overlay', 'out', 'galaxy', 'version', 'credit'];
  const { values } = parseArgs({
    args, options: Object.fromEntries(names.map(key => [key, { type: 'string', multiple: true }]))
  });
  for (const key of names) {
    check(values[key]?.length === 1 && values[key][0].trim(), `Provide one value for --${key}.`);
    values[key] = values[key][0];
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
function read(root, path, limit = treLimits.perFile) {
  const name = join(root, path);
  const entry = lstatSync(name);
  check(entry.isFile() && entry.nlink === 1 && inside(root, name) && !relative(name, realpathSync.native(name)),
    `Use a regular, unlinked file for ${path}.`);
  const fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    check(before.dev === entry.dev && before.ino === entry.ino && before.size > 0 && before.size <= limit,
      `Unexpected file or size for ${path}.`);
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const size = readSync(fd, bytes, offset, bytes.length - offset);
      check(size > 0, `Short read of ${path}.`);
      offset += size;
    }
    const after = fstatSync(fd);
    check(after.size === before.size && after.ctimeMs === before.ctimeMs && after.mtimeMs === before.mtimeMs,
      `Changed while reading ${path}.`);
    return bytes;
  } finally { closeSync(fd); }
}

export { read as readKitFile };

function readGroup(root, names) {
  const expected = new Set(names);
  const dirs = new Set(['']);
  for (const name of names) {
    for (let n = name.indexOf('/'); n >= 0; n = name.indexOf('/', n + 1)) dirs.add(name.slice(0, n));
  }
  for (const dir of dirs) {
    for (const entry of readdirSync(directory(join(root, dir)), { withFileTypes: true })) {
      const name = dir ? dir + '/' + entry.name : entry.name;
      check(entry.isDirectory() ? dirs.has(name) : entry.isFile() && expected.delete(name),
        `Unexpected entry ${name}. Use a fresh, unmixed directory.`);
    }
  }
  check(!expected.size, `Missing file ${expected.values().next().value}.`);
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
  } else {
    const table = bytes => chunks(bytes, 'DTII', ['COLS', 'TYPE', 'ROWS']);
    const old = table(original), next = table(updated);
    check(old.COLS.equals(next.COLS) && old.TYPE.equals(next.TYPE) &&
      next.ROWS.readUInt32LE() === old.ROWS.readUInt32LE() + 1 && next.ROWS.length > old.ROWS.length &&
      old.ROWS.subarray(4).equals(next.ROWS.subarray(4, old.ROWS.length)),
      `Expected a single appended row and unchanged existing rows in ${path}.`);
  }
}

function verifyOverlay(inputs, overlay, shipFiles) {
  const report = decode(overlay.get('manifest.json'));
  const targets = paths(index.outputs);
  check(report && !Array.isArray(report) && Object.keys(report).length === targets.length,
    'Use the unmodified 51-file overlay manifest.');
  for (const path of targets) {
    const before = inputs.get(path), data = overlay.get(path), row = report[path];
    check(row && Object.keys(row).length === 2 && row.original === (before ? sha256(before) : null) &&
      row.new === sha256(data), `The input or output digest differs at ${path}. Rebuild both sides together.`);
    if (before) checkMerge(path, before, data);
    else if (path.endsWith('.iff')) parseIff(data);
  }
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

async function prepare({ galaxy, version, credit }, kit, inputs, overlay) {
  const { bytes, files } = await playerArchive(overlay);
  const archive = { name: 'razor-crest-pob.tre', bytes: bytes.length, sha256: sha256(bytes) };
  const release = { format: 'outpost.client/1', id: index.id, galaxy, version, credit, kit: index.kit, archive, files };
  const descriptor = json(release);
  const { player, host, notice } = notes(release);
  const output = new Map();
  for (const role of ['client', 'host']) {
    output.set(role + '/LICENSE', kit.get('LICENSE'));
    output.set(role + '/NOTICE.txt', Buffer.from(notice));
    output.set(role + '/README.txt', Buffer.from(role === 'client' ? player : host));
    output.set(role + '/client.json', descriptor);
  }
  output.set('client/' + archive.name, bytes);
  output.set('client/native/client.patch', kit.get('native/client.patch'));
  for (const group of ['server', 'shared']) {
    for (const path of index.outputs[group])
      output.set('host/' + group + '/' + path, overlay.get(group + '/' + path));
  }
  for (const path of ['java/razor-crest.patch', 'java/script/old_flurry/razor_crest_deed.java',
    'native/seat.patch', 'database/register.sql', 'database/verify.sql']) {
    output.set('host/' + path + (path.endsWith('.sql') ? '.txt' : ''), kit.get(path));
  }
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

function writeRelease(root, output) {
  // Reserve a fresh location. No existing directory or file can be replaced.
  mkdirSync(root, { mode: 0o700 });
  try {
    for (const [path, bytes] of output) {
      const name = join(root, path);
      mkdirSync(dirname(name), { mode: 0o700, recursive: true });
      directory(dirname(name));
      const fd = openSync(name, 'wx', 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      check(read(root, path, bytes.length).equals(bytes), `Write verification failed at ${path}.`);
    }
  } catch (error) {
    throw new Error(`Incomplete output. Discard this directory before retrying. ${error.message}`);
  }
}

async function main(args) {
  if (!args.length || args[0] === '--help' || args[0] === '-h') return console.log(usage);
  const opts = options(args);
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
