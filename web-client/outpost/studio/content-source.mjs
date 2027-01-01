// The legacy content index supplies only fixed source paths to this reader.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { stable } from '../../public/outpost/model.mjs';
import { ITEM_MASTER_ROWS } from '../../public/outpost/tools/table-format.mjs';
import { parseData } from '../../public/outpost/parse.mjs';

export const check = (ok, message) => { if (!ok) throw new Error(message); };
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const fingerprint = value => digest(stable(value));
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const keyPattern = /^[a-z][a-z0-9_]{0,127}$/;
const templatePattern = /^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/;
const handlerPattern = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const game = 'sku.0/sys.server/compiled/game/datatables/';
export const master = game + 'item/master_item/master_item.tab';
export const masterColumns = 'name\ttemplate_name\ttype\tunique\trequired_level\trequired_skill\tcreation_objvars\tcharges\ttier\tvalue\tscripts\tversion\tcan_reverse_engineer\tstring_name\tstring_detail\tcomments';
export const masterTypes = 's[unique]\ts\te(weapon=1,armor=2,item=3,storyteller=4,object=5)[item]\ti[0]\ti\ts\ts\ti\ti\ti[0]\ts\ti[1]\ti[0]\tc\tc\tc';
export const masterLimits = Object.freeze({ bytes: 8 * 1024 * 1024, rows: ITEM_MASTER_ROWS });

export function masterTextBytes(data) {
  check(data?.length > 0 && data.length <= masterLimits.bytes,'Missing or oversized master item source.');
  return data[0]===0xef && data[1]===0xbb && data[2]===0xbf ? data.subarray(3) : data;
}
const sets = game + 'tcg/combine_item.tab';
const objectives = new Map([
  ['destroy', 'destroy'], ['destroy_loot', 'destroy-loot'], ['craft', 'craft'],
  ['goto', 'goto'], ['perform', 'perform'], ['comm', 'comm'], ['retrieve', 'retrieve']
]);
export const objectiveTypes = new Set(objectives.values());

function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs && a.nlink === 1n && b.nlink === 1n && a.isFile() && b.isFile();
}

export { read as readSource };

export function readBytes(path, maxBytes, label) {
  let fd;
  try {
    const before = lstatSync(path, { bigint: true });
    check(before.isFile() && before.nlink === 1n && !relative(path, realpathSync.native(path)),
      'Expected a regular file with no links in its path.');
    check(before.size > 0n && before.size <= BigInt(maxBytes), `Expected 1–${maxBytes} bytes.`);
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    check(same(before, fstatSync(fd, { bigint: true })), 'File changed before opening.');
    const data = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < data.length;) {
      const count = readSync(fd, data, offset, data.length - offset, offset);
      check(count > 0, 'File ended early.');
      offset += count;
    }
    check(same(before, fstatSync(fd, { bigint: true })) &&
      same(before, lstatSync(path, { bigint: true })) && !relative(path, realpathSync.native(path)),
    'File changed while reading.');
    return data;
  } catch (e) {
    const reason = e.code ? 'Cannot read this file. Check the path and permissions.' : e.message;
    throw new Error(`${label} — ${reason}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function read(path, maxBytes, label) {
  const data = readBytes(path, maxBytes, label);
  try {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch {
      throw new Error(label === master ? 'Use the current UTF-8 master table. Historical encodings are unsupported.' : 'Expected UTF-8 text.');
    }
    check(!text.includes('\0'), 'Unexpected NUL in text.');
    const bom = data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf;
    return { text, sha256: digest(data), bytes: data.length, bom };
  } catch (e) {
    const reason = e.code ? 'Cannot read this file. Check the path and permissions.' : e.message;
    throw new Error(`${label} — ${reason}`);
  }
}

export function loadDeclaration(file, label) {
  const { text } = read(resolve(file), 64 * 1024, label);
  try { return parseData(text); }
  catch (e) { throw new Error(`${label} — ${e.message}`); }
}

// File descriptor checks cover a single read. This second pass also catches
// changes between files and occupied destinations that appeared during planning.
// It does not lock a checkout. The final merge must check its own inputs.
export function recheckSource(load, root, index) {
  const fresh = load(root);
  const identity = obj => obj.inventory ?? obj.source;
  check(fingerprint(identity(index)) === fingerprint(identity(fresh)),
    'Source changed during review. Retry with a stable snapshot.');
  for (const [path, occupied] of index.outputs ?? [])
    check(fresh.occupied(path) === occupied, 'Output occupancy changed during review. Recheck the source tree.');
}

export function reviewInputs(load, root) {
  const index = load(root);
  const inputs = [];
  function declaration(path, label) {
    const row = loadDeclaration(path, label);
    inputs.push({ path, label, digest: fingerprint(row) });
    return row;
  }
  function verify() {
    recheckSource(load, root, index);
    for (const input of inputs) {
      const fresh = loadDeclaration(input.path, input.label);
      check(fingerprint(fresh) === input.digest, 'Declaration changed during review. Retry with stable inputs.');
    }
  }
  return { index, declaration, verify };
}

// DataTableWriter::_loadRow supplies empty text for every omitted trailing
// column. Require explicit item and template identities. Padding is used
// only for interpretation and never rewrites the original file.
const masterWidth = masterColumns.split('\t').length;
export function masterCells(fields,line) {
  check(fields.length >= 2 && fields.length <= masterWidth && fields[0] && fields[1],
    'Unexpected master item columns on line '+line+'.');
  while (fields.length < masterWidth) fields.push('');
  return fields;
}

function table(root, path, maxBytes, maxRows, columns, source, row) {
  const { text, sha256, bytes } = read(join(root, path), maxBytes, path);
  const lines = text.split(/\r?\n/, maxRows + 4);
  if (lines.at(-1) === '') lines.pop();
  check(lines.length >= 3 && lines.length <= maxRows + 2, `${path} requires 1–${maxRows} rows.`);
  check(lines[0] === columns.join('\t'), `${path} has a different column layout. Review the source version.`);
  const expected = path === sets ? columns.map(() => 's').join('\t') : masterTypes;
  check(lines[1] === expected, `${path} uses unsupported column types.`);
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    check(line.length <= 16384, `${path} line ${i + 1} exceeds 16384 characters.`);
    const fields = line.split('\t', columns.length + 1);
    if (path === master) masterCells(fields,i+1);
    else check(fields.length === columns.length, `${path} line ${i + 1} has an unexpected column count.`);
    row(fields, i + 1);
  }
  source.push({ path, bytes, sha256, rows: lines.length - 2 });
}

function isTemplate(name) {
  return name.length < 260 && templatePattern.test(name);
}

// The role is a source hint. No handler code is opened or evaluated.
function identify(key, template, scripts) {
  const tags = new Set(scripts);
  const family = /^object\/tangible\/saga_system\/saga_relic_([a-z_]+)\.iff$/.exec(template)?.[1];
  const kinds = [];
  if (tags.has('systems.collections.no_consume_title_grant')) kinds.push({ role: 'title-decoration' });
  if (tags.has('systems.tcg.tcg_combine_tcg_items_generic')) kinds.push({ role: 'assembly-part' });
  if (tags.has('systems.player_quest.consume_relic') && key.startsWith('saga_relic_') &&
      !key.startsWith('saga_relic_test_') && objectives.has(family)) {
    kinds.push({ role: 'chronicler-objective', objective: objectives.get(family) });
  }
  return kinds.length === 1 ? kinds[0] : { role: kinds.length ? 'ambiguous' : 'unmapped' };
}

export function sourceIndex(dir) {
  const root = resolve(dir);
  let physical = false;
  try { physical = lstatSync(root).isDirectory() && !relative(root, realpathSync.native(root)); } catch {}
  check(physical, 'Use a real dsrc directory containing sku.0, with no links in the path.');
  const files = [], items = new Map(), recipes = new Map(), aliases = new Map();
  const names = new Set();
  table(root, master, masterLimits.bytes, masterLimits.rows, masterColumns.split('\t'),
    files, (cells, line) => {
      const [key, template] = cells;
      const folded = key.toLowerCase();
      check(keyPattern.test(folded) && !names.has(folded), `master_item.tab line ${line} has an invalid or repeated key.`);
      names.add(folded);
      // The current table uses plain comma-separated identifiers. Reading
      // quoted historical cells literally would silently drop some bindings.
      const handlers = cells[10] === '' ? [] : cells[10].split(',');
      check(handlers.every(name => handlerPattern.test(name)),
        `master_item.tab line ${line} requires unquoted, comma-separated script names without spaces. Use the current dsrc layout.`);
      // Keep aliases even when the concrete master key itself cannot be offered to creators.
      check(isTemplate(template), `master_item.tab line ${line} has an unsupported object template.`);
      const bucket = aliases.get(template) ?? [];
      bucket.push(key);
      aliases.set(template, bucket);
      if (keyPattern.test(key) && !key.startsWith('saga_relic_test_')) items.set(key, { key, template, line, ...identify(key, template, handlers) });
    });
  table(root, sets, 1024 * 1024, 2048,
    ['setNames', 'template_1', 'template_2', 'template_3', 'template_4', 'reward_item'],
    files, ([key, a, b, c, d, reward], line) => {
      const templates = [a, b, c, d];
      check(keyPattern.test(key) && !recipes.has(key) && keyPattern.test(reward) &&
        templates.every(isTemplate) && new Set(templates).size === 4,
      `combine_item.tab line ${line} has an invalid or repeated set key, template or reward.`);
      const parts = templates.map(t => {
        const keys = aliases.get(t);
        return keys?.length === 1 && items.get(keys[0])?.role === 'assembly-part' ? keys[0] : null;
      });
      recipes.set(key, { key, line, templates, parts, reward, rewardResolved: items.has(reward) });
    });
  const source = { files, mappingSha256: fingerprint({ schema: 'outpost-content-source/1', files }) };
  return { source, items, aliases, recipes };
}

export function inventory({ source, items, recipes }) {
  const byKey = (a, b) => compare(a.key, b.key);
  return {
    schema: 'outpost-content-inventory/1', source,
    items: [...items.values()].filter(row => row.role !== 'unmapped').sort(byKey),
    assemblies: [...recipes.values()].sort(byKey)
  };
}
