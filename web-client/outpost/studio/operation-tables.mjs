import { check, digest, keyPattern, master, masterCells, masterColumns, masterLimits, masterTypes, masterTextBytes } from './content-source.mjs';
import { server, shared } from './pack-source.mjs';
import { exact } from '../../public/outpost/operations/fields.mjs';
import { tableChanges, tableOperation, tableProfiles } from '../../public/outpost/operations/table.mjs';
import { TABLE_LIMITS, cellValue, parseType, readDtii, readTab, readMasterTab, validateTable, writeDtii, writeTab }
  from '../../public/outpost/tools/table-format.mjs';

const beasts = tableProfiles['beast/beasts#beasttype'];
const catalogue = {
  kind: 'catalogue', name: 'item/master_item/master_item', role: 'server',
  columns: masterColumns.split('\t'), types: masterTypes.split('\t')
};
const links = { beasts, master_item: catalogue };
const mutations = ['mutated_template_1', 'mutated_template_2', 'mutated_template_3'];
const hashSource = parseType('h');
const idColumn = { key: 0 };

function validateNative(name, table) {
  const review = validateTable(table, idColumn);
  if (review.tabReady && review.iffReady) return;
  const issue = review.issues[0];
  const column = table.columns[issue?.column]?.name;
  throw new Error(name + (issue?.row == null ? '' : ' row ' + table.rows[issue.row][0]) +
    (column ? ' column ' + column : '') + ' cannot be compiled. ' + (issue?.message ?? 'Check the native table.'));
}

function load(source, writes, profile) {
  const { name, role, columns, types } = profile;
  const rel = profile === catalogue ? master : (role === 'server' ? server : shared) + 'datatables/' + name + '.tab';
  check(!writes.get('dsrc/' + rel), 'Another source step already owns ' + rel + '.');
  const original = source.read('dsrc', rel, { limit: profile === catalogue ? masterLimits.bytes : TABLE_LIMITS.bytes });
  // Bound source dimensions before materializing the raw lines used for splicing.
  const body = profile === catalogue ? masterTextBytes(original) : original;
  const table = profile === catalogue ? readMasterTab(body) : readTab(body);
  const lines = body.toString('latin1').split('\n', table.rows.length + 3);
  check(lines[0]?.replace(/\r$/, '') === columns.join('\t') && lines[1]?.replace(/\r$/, '') === types.join('\t'),
    name + ' needs the reviewed native column order, spellings and type defaults.');
  check(table.columns.length === columns.length &&
    table.columns.every((c, i) => c.name === columns[i] && c.type === types[i]), name + ' has ambiguous header quoting.');
  const index = new Map();
  for (const [i, row] of table.rows.entries()) {
    const key = row[0].toLowerCase();
    check(key && key.trim() === key && !index.has(key), 'Missing or ambiguous ' + name + ' key on line ' + (i + 3) + '.');
    index.set(key, i);
    if (profile === catalogue) {
      // Historical master_item rows can omit trailing columns. The live key,
      // template and handler columns must still occupy their native positions.
      const raw = masterCells(lines[i + 2].replace(/\r$/, '').split('\t'),i+3);
      check(keyPattern.test(key) && [0, 1, 10].every(c => row[c] === raw[c]),
        'Ambiguous master item binding on line ' + (i + 3) + '.');
    }
  }
  if (profile === catalogue) {
    check(index.size > 0 && index.size <= masterLimits.rows, 'Invalid master item catalogue size.');
  } else validateNative(name, table);
  const specs = types.map(parseType);
  const cell = (row, id) => {
    const c = profile.ids.indexOf(id);
    check(c >= 0, 'Missing installed ' + name + ' column ' + id + '.');
    return cellValue(specs[c], row[c]);
  };
  return { profile, rel, lines, table, index, specs, cell, before: digest(original), edits: new Map() };
}

function apply(sheet, v, changes) {
  const { profile, table, index, edits, specs } = sheet;
  const at = index.get(v.key);
  const row = table.rows[at];
  check(row && row[0] === v.key, 'Missing exact ' + profile.name + ' key ' + v.key + '.');
  const columns = edits.get(at) ?? new Set();
  for (const [name, value] of changes) {
    const c = profile.ids.indexOf(name);
    check(c > 0 && !columns.has(c), 'Conflicting edit to ' + v.key + ' column ' + name + '.');
    if (profile.fields[name] === 'mutation' || name.startsWith('hash_mutated_template_'))
      check(!row[c], 'A populated mutation can be in use. Keep ' + v.key + ' column ' + name + ' unchanged.');
    check(!Object.is(cellValue(specs[c], row[c]), cellValue(specs[c], value)),
      v.key + ' column ' + name + ' already compiles to this value. Remove the redundant edit.');
    columns.add(c);
    row[c] = value;
  }
  edits.set(at, columns);
}

function validateRanges({ profile, table, edits, cell }) {
  if (profile.kind === 'hair') {
    // utils.java finds a hair row by SERVER_TEMPLATE, independently of the
    // shared key the creator selected.
    const servers = new Set();
    for (const row of table.rows) {
      const serverKey = cell(row, 'server_template').toLowerCase();
      check(serverKey && !servers.has(serverKey), 'Missing or ambiguous hair server template for ' + row[0] + '.');
      servers.add(serverKey);
    }
  }
  for (const at of edits.keys()) {
    const row = table.rows[at];
    const get = name => cell(row, name);
    switch (profile.kind) {
      case 'beasts':
        check(get('minscale') > 0 && get('minscale') <= get('maxscale'),
          row[0] + ' needs positive growth scales in ascending order.');
        break;
      case 'fish': {
        // minigame.java computes the first upper bound before clamping the catch.
        const min = get('lengthmin'), norm = get('lengthnorm'), max = get('lengthmax');
        const step = Math.fround(norm - min);
        check(min > 0 && min < norm && norm <= max && Number.isFinite(Math.fround(max + step)) &&
          Number.isFinite(Math.fround(90 * Math.fround(max / norm))),
          row[0] + ' needs positive fish lengths with minimum below normal, normal at or below maximum and finite growth.');
        break;
      }
      case 'hair': {
        const player = get('player_template');
        check(/^object\/creature\/player\/shared_[a-z0-9_]+\.iff$/.test(player) &&
          row[0].replace('/shared_', '/') === get('server_template') &&
          player.replace('/shared_', '/') === get('server_player_template'),
          'Resolve the native shared and server template pair before editing ' + row[0] + '.');
        break;
      }
      case 'incubator': {
        const chance = get('harvestchance');
        check(chance >= 0 && chance <= 100, row[0] + ' needs a harvest chance from 0 to 100.');
        break;
      }
    }
  }
}

function recordHash(hashes, name) {
  const value = cellValue(hashSource, name);
  check(value !== 0 && (!hashes.has(value) || hashes.get(value) === name),
    'Ambiguous native hash for ' + name + '. Review both template names before publishing.');
  hashes.set(value, name);
}

function beastRegistry(sheet) {
  const registry = new Map(), hashes = new Map();
  for (const row of sheet.table.rows) {
    const name = row[0];
    check(beasts.keyPattern.test(name) && row[1] === name && row[2] === name + '.iff',
      'Broken name, hash or template binding in beast row ' + name + '.');
    recordHash(hashes, name);
    registry.set('object/mobile/beast_master/' + row[2], row);
  }
  return registry;
}

function validateIncubator({ table, profile, edits }, registry) {
  const names = ['initial_template', ...mutations];
  const columns = names.map(name => profile.ids.indexOf(name));
  const counts = columns.map(() => new Map());
  const hashes = new Map();
  for (const row of table.rows) {
    for (const [stage, c] of columns.entries()) {
      const target = row[c];
      check(target === row[profile.ids.indexOf('hash_' + names[stage])] && (stage > 0 || target),
        'Missing initial template or inconsistent mutation hash source for ' + row[0] + '.');
      if (!target) continue;
      check(registry.has(target), 'Missing beast template ' + target + ' referenced by ' + row[0] + '.');
      recordHash(hashes, target);
      counts[stage].set(target, (counts[stage].get(target) ?? 0) + 1);
    }
  }
  for (const row of table.rows) {
    check(counts[0].get(row[columns[0]]) === 1, 'Ambiguous initial beast template in ' + row[0] + '.');
    for (const c of columns.slice(1)) {
      check(!row[c] || counts[0].has(row[c]), 'Mutation target has no initial incubator record for ' + row[0] + '.');
    }
  }
  // Native incubation looks up the last completed session by name or CRC.
  // Preserve old shared targets, but never add to or depend on an ambiguous
  // branch when extending a chain. All participating projects are merged now.
  for (const [at, changed] of edits) {
    if (!columns.some(c => changed.has(c))) continue;
    const row = table.rows[at];
    let ended = false, extending = false;
    for (const [stage, c] of columns.entries()) {
      if (!row[c]) { ended = true; continue; }
      check(!ended && (!extending || changed.has(c)) && counts[stage].get(row[c]) === 1,
        row[0] + ' needs an unbroken, unambiguous mutation chain at ' + names[stage] + '.');
      extending = changed.has(c);
    }
  }
}

function validateVendor({ table, profile, cell }, items, referenced) {
  for (const row of table.rows) {
    const name = row[0];
    check(profile.keyPattern.test(name) && cell(row, 'cash') > 0 && !cell(row, 'script') &&
      ['token0', 'token1', 'token2', 'token3', 'token4', 'class'].every(id => cell(row, id) === 0),
      profile.name + ' requires existing credit-only stock without scripts or class restrictions.');
    const item = items.table.rows[items.index.get(name)];
    check(item && item[0] === name, 'No exact master item for ' + name + ' in ' + profile.name + '.');
    check(/^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/.test(item[1]) && item[1].length < 260 &&
      (!item[10] || item[10].split(',').every(h => /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(h))),
      'Review the master template and handler names for ' + name + '.');
    referenced.add(item);
  }
}

function checkCells(expected, actual, name) {
  check(expected.columns.length === actual.columns.length && expected.rows.length === actual.rows.length &&
    expected.columns.every((c, i) => c.name === actual.columns[i].name && c.type === actual.columns[i].type) &&
    expected.rows.every((row, i) => row.every((value, c) => actual.rows[i][c] === value)),
    'Native spreadsheet quoting or row layout changed the intended values in ' + name + '.');
}

function verifyCompiled(table, name) {
  const compiled = readDtii(writeDtii(table, idColumn));
  const included = table.columns.map(({ type }, c) => ({ c, spec: parseType(type) }))
    .filter(({ spec }) => spec.kind !== 'c');
  check(included.length === compiled.columns.length && table.rows.length === compiled.rows.length,
    'Compiled field or row count changed in ' + name + '.');
  for (const [i, { c, spec }] of included.entries()) {
    const column = compiled.columns[i];
    check(column.name === table.columns[c].name && column.type === table.columns[c].type,
      'Unexpected compiled column ' + column.name + ' in ' + name + '.');
    for (const [at, row] of table.rows.entries()) {
      check(Object.is(cellValue(spec, row[c]), cellValue(spec, compiled.rows[at][i], column.raw)),
        'Conversion changed ' + name + ' row ' + row[0] + ' column ' + column.name + '.');
    }
  }
}

function emit({ profile, table, lines, edits }) {
  validateNative(profile.name, table);
  checkCells(table, readTab(writeTab(table, idColumn)), profile.name);
  // Keep untouched cells, sparse tails, native line endings and existing quotes
  // byte-for-byte. Every replacement is a single unquoted ASCII token.
  for (const [at, fields] of edits) {
    const line = lines[at + 2];
    const end = line.endsWith('\r') ? '\r' : '';
    const raw = line.replace(/\r$/, '').split('\t');
    for (const c of fields) {
      while (raw.length <= c) raw.push('');
      raw[c] = table.rows[at][c];
    }
    lines[at + 2] = raw.join('\t') + end;
  }
  const bytes = Buffer.from(lines.join('\n'), 'latin1');
  const proposed = readTab(bytes);
  checkCells(table, proposed, profile.name);
  verifyCompiled(proposed, profile.name);
  return bytes;
}

export function prepareTable(source, writes, inputs) {
  const sheets = new Map();
  function get(profile) {
    if (!sheets.has(profile)) sheets.set(profile, load(source, writes, profile));
    return sheets.get(profile);
  }
  for (const { values } of inputs) {
    exact(values, Object.keys(tableOperation.fields), 'Table update');
    const { profile, changes } = tableChanges(values);
    const sheet = get(profile);
    check(sheet.before === values.before, 'Review the changed baseline for ' + profile.name + '.');
    if (profile.reference) {
      const target = get(links[profile.reference]);
      check(values.references[0] === profile.reference + '=' + target.before,
        'Review the linked ' + profile.reference + ' baseline for ' + profile.name + '.');
    }
    apply(sheet, values, changes);
  }
  const registry = sheets.has(beasts) ? beastRegistry(sheets.get(beasts)) : null;
  const referenced = new Set();
  for (const [profile, sheet] of sheets) {
    if (!sheet.edits.size) continue;
    validateRanges(sheet);
    if (profile.kind === 'incubator') validateIncubator(sheet, registry);
    if (profile.kind === 'vendor') validateVendor(sheet, sheets.get(catalogue), referenced);
  }
  if (referenced.size) {
    // The catalogue is read-only. Check all keys for ambiguity and type-check
    // the full rows reached by this plan without rewriting unrelated legacy rows.
    const items = sheets.get(catalogue).table;
    validateNative(catalogue.name, { ...items, rows: [...referenced] });
  }
  const pending = [];
  for (const sheet of sheets.values()) {
    if (sheet.edits.size) pending.push(['dsrc/' + sheet.rel, emit(sheet)]);
  }
  for (const [path, bytes] of pending) writes.add(path, bytes);
}
