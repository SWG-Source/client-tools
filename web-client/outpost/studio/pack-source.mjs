// Read-only source review. All file names come from fixed bindings or typed
// generated identities. A path in a declaration or master cell never selects a file.
import { decorationCatalogue } from '../../public/outpost/operations/table.mjs';
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { check, compare, digest, fingerprint, keyPattern, master, masterCells, masterColumns, masterLimits, masterTypes,
  readSource } from './content-source.mjs';

export const server = 'sku.0/sys.server/compiled/game/';
export const shared = 'sku.0/sys.shared/compiled/game/';
export { master };
const revision = 'f3f61875ba44492c96968c6f361b8c8e589a627a';

// Reviewed furniture ancestry at the reference revision. LF-normalized text
// digests allow CRLF checkouts. Record raw digests separately for review.
const bases = [
  [server + 'object/object/base/base_object.tpf', '9a39f0f07416ab4e6fe3ce55849b19a8d0e62be766f3b1341d2e18e7730c81b2'],
  [server + 'object/tangible/base/tangible_base.tpf', '84e19fe93490477d4abfad847fca73743c9270e2451c2cc6773b6f835bfc198d'],
  [server + 'object/tangible/furniture/base/furniture_base.tpf', 'c2034a2db9f85762b9f3dac975f0b7158aaded1819a8fd33155b94e27d9424de'],
  [shared + 'object/object/base/shared_base_object.tpf', '2dc465b0dc9ef2a050fdb9e76ee0780d331969df5b2ec53b2d6d3ed98df89f18'],
  [shared + 'object/tangible/base/shared_tangible_base.tpf', 'dd836a86abb73b97e8edf19e0b2a0eec9e43f88f278432076182ec139b12b543'],
  [shared + 'object/tangible/base/shared_tangible_craftable.tpf', '9b3e58cdc79f700b82f2688c2145dab0531a61e8176f863c8f44fc917eaa59c1'],
  [shared + 'object/tangible/furniture/base/shared_furniture_base.tpf', '32aa7a819be8c9ecac326f954a2bf4adb4f84b258951cbb570625f6499a5733d'],
];

export function serverText(template) {
  return [
    '@base object/tangible/furniture/base/furniture_base.iff',
    '@class tangible_object_template 1', '@class object_template 2',
    'sharedTemplate = "' + template + '"', ''
  ].join('\n');
}

export function sharedText(key, appearance) {
  return [
    '@base object/tangible/furniture/base/shared_furniture_base.iff',
    '@class tangible_object_template 6', '@class object_template 5',
    'objectName = "static_item_n" "' + key + '"',
    'detailedDescription = "static_item_d" "' + key + '"',
    'appearanceFilename = "' + appearance + '"', ''
  ].join('\n');
}

function linesOf(text) {
  check(!/[^\x09\x0a\x0d\x20-\x7e]/.test(text), 'Unexpected characters in the leaf template.');
  return text.split(/\r?\n/).map(s => s.trim().replace(/[ \t]+/g, ' ')).filter(Boolean);
}

function checkLeaves(key, serverFile, sharedFile, sharedIff, appearance) {
  const a = linesOf(serverFile);
  const b = linesOf(sharedFile);
  const expected = linesOf(sharedText(key, appearance));
  check(a.join('\n') === serverText(sharedIff).trimEnd(), 'Unexpected server inheritance, classes or shared template.');
  // Older leaf templates have empty localization tables. Their legacy string
  // fields are checked structurally and never carried into a generated item.
  const earlyDescription = key === 'item_tcg_loot_reward_series4_leia_and_r2_diorama_02_01' &&
    b[4] === 'detailedDescription = "static_item_n" "decorative_leia_r2_diorama_d"';
  check(b.length === 6 && b.slice(0, 3).every((s, i) => s === expected[i]) &&
    /^objectName = "(?:static_item_n)?" "[a-z0-9_]+"$/.test(b[3]) &&
    (earlyDescription || /^detailedDescription = "(?:static_item_d)?" "[a-z0-9_]+"$/.test(b[4])) &&
    b[5] === expected[5],
  'Unexpected shared inheritance, classes, fields or appearance.');
}

function masterIndex(text, bom) {
  const lines = text.split(/\r?\n/, masterLimits.rows + 4);
  if (lines.at(-1) === '') lines.pop();
  check(lines.length >= 3 && lines.length <= masterLimits.rows + 2 && lines[0] === masterColumns && lines[1] === masterTypes,
    'Expected the reviewed 16-column master_item.tab schema and 1–32768 data rows.');
  const keys = new Map(), templates = new Map();
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    const cells = masterCells(line.split('\t', 17),i+1);
    const [name, template] = cells;
    const folded = name.toLowerCase();
    check(line.length <= 16384 &&
      keyPattern.test(folded) && !keys.has(folded) && template.length < 260 &&
      /^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/.test(template),
      'Unexpected or duplicated master record on line ' + (i + 1) + '.');
    check(!cells[10].includes('"'), 'Quoted scripts on master line ' + (i + 1) +
      '. Use the reviewed modern UTF-8 layout with unquoted handler lists.');
    keys.set(folded, { line: i + 1, cells });
    templates.set(template, (templates.get(template) || 0) + 1);
  }
  // Preserve both header terminators and a UTF-8 BOM verbatim. A checkout
  // may have mixed line endings, so append using its last complete line.
  const end = text.indexOf('\n', text.indexOf('\n') + 1);
  const header = (bom ? '\uFEFF' : '') + text.slice(0, end + 1);
  const eol = text[text.lastIndexOf('\n') - 1] === '\r' ? '\r\n' : '\n';
  return { keys, templates, header, separator: !text.endsWith('\n'), eol };
}

// Don't clone a donor row. Only the reviewed tier is reused. Empty fields
// select the native defaults. The last two text fields are source comments.
function masterRow(change) {
  const { key, serverTemplate, archetype, after } = change;
  return [key, serverTemplate, 'item', '', '', '', '', '', String(archetype.tier), '',
    '', '', '', after.name, after.description, ''].join('\t');
}

// Planning and emission must count exactly the same UTF-8 byte sequence.
export function masterAppend(index, changes) {
  const base = index.inventory.source.files.find(entry => entry.path === master);
  const { header, eol, separator } = index.table;
  const rows = [...changes].sort((a, b) => compare(a.key, b.key));
  const additions = (separator ? eol : '') + rows.map(masterRow).join(eol) + eol;
  return { rows, additions, header, base, bytes: base.bytes + Buffer.byteLength(additions) };
}

// Check names case-insensitively even on a case-sensitive source host. Never
// follow an existing link or a differently spelled intermediate directory.
function outputGuard(root) {
  const cache = new Map();
  let budget = 100000;
  return path => {
    let folder = root;
    for (const part of path.split('/')) {
      if (!cache.has(folder)) {
        const names = new Map();
        const dir = opendirSync(folder);
        try {
          for (let entry; (entry = dir.readSync());) {
            check(--budget >= 0, 'Output collision review exceeded 100,000 directory entries.');
            const key = entry.name.toLowerCase();
            names.set(key, names.has(key) ? null : entry.name);
          }
        } finally { dir.closeSync(); }
        cache.set(folder, names);
      }
      const actual = cache.get(folder).get(part);
      if (actual === undefined) return false;
      if (actual !== part) return true;
      folder = join(folder, actual);
      if (!lstatSync(folder).isDirectory() || relative(folder, realpathSync.native(folder))) return true;
    }
    return true;
  };
}

export function loadPackSource(dir) {
  const root = resolve(dir);
  let valid = false;
  try { valid = lstatSync(root).isDirectory() && !relative(root, realpathSync.native(root)); } catch {}
  check(valid, 'Choose a direct dsrc root containing sku.0 without filesystem links.');
  const files = [], baseIssues = [], rejected = [];
  let masterBom = false;
  function read(path, max = 16384) {
    const { text, bytes, sha256, bom } = readSource(join(root, path), max, path);
    if (path === master) masterBom = bom;
    files.push({ path, bytes, sha256 });
    return text;
  }
  const masterText = read(master, masterLimits.bytes);
  const table = masterIndex(masterText, masterBom);
  for (const [path, pinned] of bases) {
    try {
      const contents = read(path);
      check(digest(contents.replaceAll('\r\n', '\n')) === pinned, 'Inherited template differs from the reviewed revision.');
    } catch (error) { baseIssues.push({ path, message: error.message }); }
  }
  const approved = new Map();
  for (const [series, suffix, leaf, stem, tier] of decorationCatalogue) {
    const key = 'item_tcg_loot_reward_series' + series + '_' + suffix;
    const prefix = 'object/tangible/tcg/series' + series + '/';
    const serverIff = prefix + leaf + '.iff';
    const sharedIff = prefix + 'shared_' + leaf + '.iff';
    const appearance = 'appearance/' + stem + '.apt';
    try {
      const row = table.keys.get(key);
      check(row && row.cells[0] === key && row.cells[1] === serverIff && table.templates.get(serverIff) === 1,
        'Missing, changed or aliased master template.');
      const expected = ['', '', '', '', '', '', String(tier), '', 'item.special.nomove', '', ''];
      check(expected.every((value, i) => row.cells[i + 2] === value), 'Unexpected master fields or behavior.');
      const serverPath = server + prefix + leaf + '.tpf';
      const sharedPath = shared + prefix + 'shared_' + leaf + '.tpf';
      checkLeaves(key, read(serverPath), read(sharedPath), sharedIff, appearance);
      approved.set(key, { key, line: row.line, tier, appearance, serverPath, sharedPath });
    } catch (error) { rejected.push({ key, message: error.message }); }
  }

  files.sort((a, b) => compare(a.path, b.path));
  const archetypes = [...approved.values()].sort((a, b) => compare(a.key, b.key));
  const source = { referenceRevision: revision, files };
  source.mappingSha256 = fingerprint({ schema: 'outpost-pack-source/1', ...source, archetypes });
  const inventory = { schema: 'outpost-pack-inventory/1', source, baseIssues, archetypes, rejected };
  const inspect = outputGuard(root), outputs = new Map();
  function occupied(path) {
    if (!outputs.has(path)) outputs.set(path, inspect(path));
    return outputs.get(path);
  }
  return { table, inventory, approved, occupied, outputs };
}
