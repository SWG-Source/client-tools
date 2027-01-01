// Native format references and compatibility limits are in docs/outpost/Datatables.md.
// This module is independent of the DOM, the game, the filesystem and the network.
import { parseIff, chunkBytes } from './iff-format.mjs';

/** @typedef {{ name:string, type:string, raw?:'crc'|'external' }} Column */
/** @typedef {{ columns:Column[], rows:string[][], version?:'tab'|'0000'|'0001', notes?:string[] }} Table */
/** @typedef {{ key?:number|null }} Options */
/** @typedef {{ target:'both'|'tab'|'iff', message:string, column?:number, row?:number }} Issue */
/** @typedef {{ count:number, truncated:boolean, issues:Issue[], tabReady:boolean, iffReady:boolean,
 * tabBytes:number|null, iffBytes:number|null, comments:number }} Validation */
/** @typedef {{ kind:string, from:string|number|null, to:string|number|null,
 * column?:number, row?:number }} Change */
/** @typedef {{ kind:string, storage:'int'|'float'|'string'|'comment', fallback:string,
 * required:boolean, unique:boolean, labels:Map<string,number>, reverse:Map<number,string>,
 * defaultValue?:number|string }} Type */

export const TABLE_LIMITS = Object.freeze({
  bytes: 8 * 1024 * 1024, columns: 256, rows: 50000, cells: 250000,
  name: 255, type: 4096, cell: 16382, issues: 100, changes: 100
});

const limit = TABLE_LIMITS;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const checkSize = size => check(size <= limit.bytes, 'Keep the table under 8 MiB, including expanded text.');
const byteText = text => !/[^\x20-\x7e\x80-\xff]/.test(text);
const validText = 'Use single-byte Latin-1 text without tabs, line breaks or control characters.';
function trimSpaces(text) {
  let start = 0, end = text.length;
  while (text[start] === ' ') start++;
  while (end > start && text[end - 1] === ' ') end--;
  return text.slice(start, end);
}

function checkShape(width, height) {
  check(width >= 0 && width <= limit.columns, 'Use at most 256 columns.');
  check(height >= 0 && height <= limit.rows, 'Use at most 50,000 rows.');
  check(width * height <= limit.cells, 'Use at most 250,000 data cells.');
}

// The release reader needs the full fixed-width item catalogue. Do not
// raise the general editor limit or accept arbitrary larger table shapes.
export const ITEM_MASTER_ROWS = 32768;
const masterShape = expected => (width, height) => {
  check(width === expected && height >= 0 && height <= ITEM_MASTER_ROWS,
    'Expected the native master item layout with at most 32,768 rows.');
};

/** @param {Uint8Array} bytes @returns {Table} */
export function readMasterTab(bytes) {
  return parseTab(bytes, masterShape(16));
}

/** @param {Uint8Array} bytes @returns {Table} */
export function readMasterDtii(bytes) {
  return parseDtii(bytes, masterShape(13));
}

// Use true byte-to-code-point identity, like Buffer.toString('latin1') in lib/datatable.js.
// The browser's TextDecoder("latin1") would translate several bytes to Windows-1252.
function latin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

// DataTableWriter::_getNewCell uses base-zero strtol, including leading-zero octal.
function integer(text) {
  const value = trimSpaces(text);
  check(/^[+-]?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.test(value),
    'Use an integer. Leading zeroes mean octal. Use 0x for hexadecimal.');
  const digits = value.replace(/^[+-]/, '');
  const base = /^0x/i.test(digits) ? 16 : digits.startsWith('0') ? 8 : 10;
  const number = Number.parseInt(digits, base) * (value.startsWith('-') ? -1 : 1);
  check(number >= -2147483648 && number <= 2147483647, 'Use a signed 32-bit integer.');
  return number;
}

function float32(text) {
  const value = trimSpaces(text);
  check(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value), 'Use a decimal number.');
  const result = Math.fround(Number(value));
  check(Number.isFinite(result) && (result !== 0 || !/[1-9]/.test(value.split(/[eE]/)[0])),
    'This value is outside the finite 32-bit float range.');
  return result;
}

// CrcString::normalize followed by Crc::calculate. TemporaryCrcString has 512 bytes
// including the terminator. Restrict source names to unambiguous ASCII case folding.
function hashName(text) {
  check(text.length < 512 && !/[^ -~]/.test(text), 'Use up to 511 ASCII bytes for a hash source.');
  let crc = -1, slash = true;
  for (let c of text.toLowerCase()) {
    if (c === '/' || c === '\\') {
      if (slash) continue;
      c = '/';
      slash = true;
    } else if (c === '.' && slash) continue;
    else slash = false;
    crc ^= c.charCodeAt(0) << 24;
    for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  }
  return ~crc;
}

/** Parse a DataTableColumnType descriptor. @param {string} spec @returns {Type} */
export function parseType(spec) {
  check(typeof spec === 'string' && spec.length <= limit.type && byteText(spec), 'Invalid type text or length.');
  const match = /^([ifsbchpevz])(?:\(([^()]*)\))?(?:\[(.*)\])?$/i.exec(spec);
  check(match, 'Use a type letter and an optional default in brackets.');
  const kind = match[1].toLowerCase(), members = match[2];
  let fallback = match[3] ?? '';
  check('evz'.includes(kind) === (members !== undefined), 'Only e, v and z take a list in parentheses.');
  const labels = new Map(), reverse = new Map();
  if (kind === 'z') check(members.length > 0, 'Missing external enumeration table.');
  if (kind === 'e' || kind === 'v') {
    check(!/[\[\]]/.test(members) && !/[()]/.test(fallback), 'Ambiguous enumeration delimiters.');
    for (const pair of members.split(',')) {
      const [label, text, extra] = pair.split('=');
      check(label && label === trimSpaces(label) && text && extra === undefined && !labels.has(label),
        'Define distinct labels as name=value pairs without spaces around names.');
      let value = integer(text);
      if (kind === 'v') {
        check(value >= 1 && value <= 32 && label !== 'NONE', 'Use bit positions 1 through 32. NONE is reserved.');
        value = 1 << (value - 1);
      }
      labels.set(label, value);
      if (!reverse.has(value)) reverse.set(value, label);
    }
    check(labels.has(fallback) || (kind === 'v' && fallback === 'NONE'),
      'Choose a declared default label in brackets. Flags also accept [NONE].');
  }
  if ('ifb'.includes(kind) && !fallback) fallback = '0';
  if (kind === 'b') check(fallback === '0' || fallback === '1', 'Boolean defaults must be 0 or 1.');
  const required = fallback === 'required' || fallback === 'unique';
  const storage = kind === 'f' ? 'float' : 'sp'.includes(kind) ? 'string' : kind === 'c' ? 'comment' : 'int';
  /** @type {Type} */
  const type = { kind, storage, fallback, required, unique: fallback === 'unique', labels, reverse };
  if (!required && kind !== 'z') {
    try { type.defaultValue = cellValue(type, ''); }
    catch (error) { throw new Error('Invalid default. ' + error.message); }
  }
  return type;
}

/** Convert a source field to its stored value. @param {Type} type @param {string} text
 * @param {Column['raw']} [raw] @returns {number|string} */
export function cellValue(type, text, raw) {
  check(typeof text === 'string' && text.length <= limit.cell && byteText(text), validText);
  check(text !== '' || !type.required, 'Enter a value for this required column.');
  if (text === '' && type.defaultValue !== undefined) return type.defaultValue;
  const value = text === '' ? type.fallback : text;
  switch (type.kind) {
    case 'i': return integer(value);
    case 'f': return float32(value);
    case 'b':
      check(value === '0' || value === '1', 'Use 0 or 1.');
      return Number(value);
    case 'h': return raw === 'crc' && text !== '' ? integer(text) : hashName(value);
    case 'e': {
      const key = trimSpaces(value);
      check(type.labels.has(key), 'Choose a label declared by this enumeration.');
      return type.labels.get(key);
    }
    case 'v': {
      if (value === 'NONE') return 0;
      let bits = 0;
      for (const flag of value.split(',')) {
        const label = trimSpaces(flag);
        check(type.labels.has(label), 'Use declared flag names separated by commas, or NONE.');
        bits |= type.labels.get(label);
      }
      return bits;
    }
    case 'p': {
      const fields = value.split('|');
      check(fields.pop() === '', 'End each packed field with a pipe.');
      if (fields.at(-1) === '$' && fields.length % 3 === 1) fields.pop();
      check(fields.length % 3 === 0, 'Use packed name|type|value| groups with an optional final $|.');
      for (let i = 1; i < fields.length; i += 3) check(/^-?\d+$/.test(fields[i]), 'Use an integer packed field type.');
      return value;
    }
    case 'z': throw new Error('External enumerations require the referenced table and native tools.');
    case 's': case 'c': return value;
    default: throw new Error('Unsupported column type.');
  }
}

// DataTableWriter unquotes types and data, but leaves column headings untouched.
function unquote(text) {
  if (!text.includes('"')) return text;
  if (text.length >= 2) text = text.slice(text.startsWith('"') ? 1 : 0, text.endsWith('"') ? -1 : undefined);
  return text.replace(/""|"/g, q => q.length === 2 ? '"' : '');
}

function quote(text) {
  return text.includes('"') ? '"' + text.replaceAll('"', '""') + '"' : text;
}

/** Guard structural limits and return the expanded source size. @param {Table} table */
export function checkTableBounds(table) {
  return tableBounds(table, checkShape);
}

function tableBounds(table, shape) {
  check(Array.isArray(table?.columns) && Array.isArray(table.rows), 'Expected columns and rows.');
  const { columns, rows } = table;
  shape(columns.length, rows.length);
  let size = columns.length * (rows.length + 2);
  function field(value, max) {
    check(typeof value === 'string' && value.length <= max, 'Fields must be text within the editor limits.');
    size += value.length;
    checkSize(size);
  }
  for (const column of columns) {
    field(column?.name, limit.name);
    field(column.type, limit.type);
  }
  for (const row of rows) {
    check(Array.isArray(row) && row.length === columns.length, 'Every row must match the column count.');
    for (const value of row) field(value, limit.cell);
  }
  return size;
}

/** Update the size of a bounded, unchanged table shape after a single field edit. */
export function editedTableSize(size, previous, value, maximum) {
  check(typeof value === 'string' && value.length <= maximum, 'Fields must be text within the editor limits.');
  const next = size - previous.length + value.length;
  checkSize(next);
  return next;
}

/** Read a SWG spreadsheet without invoking an external compiler. @param {string|Uint8Array} input @returns {Table} */
export function readTab(input) {
  return parseTab(input, checkShape);
}

function parseTab(input, shape) {
  check(typeof input === 'string' || input instanceof Uint8Array, 'Expected .tab text or bytes.');
  checkSize(input.length);
  const text = typeof input === 'string' ? input : latin1(input);
  check(!text.startsWith('\xef\xbb\xbf') && !text.startsWith('\ufeff'), 'Save the file without a byte order mark.');
  check(!/[^\t\r\n\x20-\x7e\x80-\xff]/.test(text), validText);
  let pos = 0, padded = 0, changedQuotes = 0;
  const notes = [];
  function line() {
    check(pos < text.length, 'The first two lines must contain column names and types.');
    const lf = text.indexOf('\n', pos), end = lf < 0 ? text.length : lf;
    const source = text.slice(pos, lf >= 0 && text[end - 1] === '\r' ? end - 1 : end);
    check(!source.includes('\r'), 'Use LF or CRLF line endings.');
    pos = end + 1;
    return source.split('\t', limit.columns + 1);
  }
  function decode(value) {
    const field = unquote(value);
    if (value.includes('"') && value !== quote(field)) changedQuotes++;
    return field;
  }
  const names = line();
  shape(names.length, 0);
  check(names.every(s => s.length <= limit.name), 'Column names must fit in 255 bytes.');
  const types = line();
  check(names.length === types.length, 'The type line must match the number of column names.');
  check(types.every(s => s.length <= 2 * limit.type + 2), 'A type descriptor is too long.');
  const columns = names.map((name, i) => ({ name, type: decode(types[i]) }));
  const rows = [];
  while (pos < text.length) {
    shape(columns.length, rows.length + 1);
    const row = line();
    check(row.length <= names.length, 'Too many fields on line ' + (rows.length + 3) + '.');
    check(row.every(value => value.length <= 16383), 'A quoted field exceeds 16,383 bytes on line ' + (rows.length + 3) + '.');
    if (row.length < names.length) padded++;
    while (row.length < names.length) row.push('');
    rows.push(row.map(decode));
  }
  if (!text.endsWith('\n')) notes.push('Export adds the final newline required by the native writer.');
  if (padded) notes.push(padded + ' short rows were filled with trailing empty fields.');
  if (changedQuotes) notes.push(changedQuotes + ' fields had quotes removed under native spreadsheet rules.');
  /** @type {Table} */
  const table = { columns, rows, version: 'tab', notes };
  tableBounds(table, shape);
  return table;
}

function reader(bytes, tag) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  return {
    number(float = false) {
      check(at + 4 <= bytes.length, 'Truncated number in ' + tag + '.');
      const n = float ? view.getFloat32(at, true) : view.getInt32(at, true);
      check(Number.isFinite(n), 'Non-finite float in ' + tag + '.');
      at += 4;
      return n;
    },
    string(max) {
      const end = bytes.indexOf(0, at);
      check(end >= 0 && end - at <= max, 'Unterminated or oversized string in ' + tag + '.');
      const text = latin1(bytes.subarray(at, end));
      check(byteText(text), validText);
      at = end + 1;
      return text;
    },
    done() { check(at === bytes.length, 'Unexpected bytes at the end of ' + tag + '.'); }
  };
}

function unpackNumber(type, n) {
  if (type.kind === 'e') {
    check(type.reverse.has(n), 'Stored integer has no enumeration label.');
    return type.reverse.get(n);
  }
  if (type.kind === 'v') {
    if (!n) return 'NONE';
    const names = [];
    for (let bit = 0; bit < 32; bit++) {
      const mask = 1 << bit;
      if (!(n & mask)) continue;
      check(type.reverse.has(mask), 'Stored bit has no flag label.');
      names.push(type.reverse.get(mask));
    }
    return names.join(',');
  }
  return Object.is(n, -0) ? '-0' : String(n);
}

/** Decode a complete FORM DTII, retaining non-invertible integers explicitly.
 * @param {Uint8Array|ArrayBuffer} bytes @returns {Table} */
export function readDtii(bytes) {
  return parseDtii(bytes, checkShape);
}

function parseDtii(bytes, shape) {
  checkSize(bytes?.byteLength);
  const doc = parseIff(bytes), [root, body, names, types, data] = doc.nodes;
  check(doc.roots.length === 1 && root?.kind === 'form' && root.tag === 'DTII', 'Choose a single FORM DTII table.');
  check(root.children.length === 1 && body?.kind === 'form' && ['0000', '0001'].includes(body.tag),
    'Only DTII versions 0000 and 0001 are supported.');
  check(body.children.length === 3 && [names, types, data].every((node, index) =>
    node?.kind === 'chunk' && node.tag === ['COLS', 'TYPE', 'ROWS'][index]), 'Expected COLS, TYPE and ROWS in order.');
  const get = node => reader(chunkBytes(doc, node.id), node.tag);
  const cols = get(names), formats = get(types), cells = get(data);
  const width = cols.number(), height = cells.number();
  shape(width, height);
  check(width > 0, 'Missing DTII columns.');
  let expanded = width * (height + 2), aliases = false;
  const parsed = [], columns = [], notes = [];
  for (let c = 0; c < width; c++) {
    const name = cols.string(limit.name);
    // DataTable::load_0000 explicitly permits only the first three enum entries.
    const type = body.tag === '0000' ? ['i', 'f', 's'][formats.number()] : formats.string(limit.type);
    check(type, 'Unknown or empty DTII column type.');
    const spec = parseType(type);
    check(spec.kind !== 'c', 'Comment columns are omitted from compiled tables.');
    if (spec.reverse.size < spec.labels.size) aliases = true;
    /** @type {Column} */
    const column = { name, type };
    if (spec.kind === 'h') column.raw = 'crc';
    if (spec.kind === 'z') column.raw = 'external';
    columns.push(column);
    parsed.push(spec);
    expanded += name.length + type.length;
  }
  cols.done();
  formats.done();
  const rows = [];
  for (let r = 0; r < height; r++) {
    const row = [];
    for (const spec of parsed) {
      const value = spec.storage === 'string' ? cells.string(limit.cell) :
        unpackNumber(spec, cells.number(spec.storage === 'float'));
      check(value || !spec.fallback, 'A stored empty string conflicts with its declared default.');
      expanded += value.length;
      checkSize(expanded);
      row.push(value);
    }
    rows.push(row);
  }
  cells.done();
  if (aliases) notes.push('Equivalent enum or flag names use the first declared label for each value.');
  if (body.tag === '0000') notes.push('The next IFF export upgrades this legacy table to DTII 0001.');
  notes.push('Compiled fields show stored values. Original blank fields and comments cannot be recovered.');
  return { columns, rows, version: body.tag, notes };
}

/** Validate native types, byte sizes and an optional stricter editor key.
 * @param {Table} table @param {Options} [options] @returns {Validation} */
export function validateTable(table, { key = null } = {}) {
  checkTableBounds(table);
  const { columns, rows } = table;
  /** @type {Issue[]} */
  const issues = [];
  let count = 0, tabReady = true, iffReady = true, truncated = false;
  let comments = 0, tabBytes = columns.length * (rows.length + 2), iffBytes = 56;
  /** @param {string} message @param {number} [column] @param {number} [row] @param {Issue['target']} [target] */
  function issue(message, column, row, target = 'both') {
    count++;
    if (target !== 'iff') tabReady = false;
    if (target !== 'tab') iffReady = false;
    if (issues.length < limit.issues) issues.push({ message, column, row, target });
  }
  if (!columns.length) issue('Add a column.');
  if (!rows.length) issue('Add at least one data row.');
  if (key !== null && (!Number.isInteger(key) || !columns[key])) issue('Choose a valid key column.');
  const names = new Set();
  for (let c = 0; c < columns.length; c++) {
    const { name, type, raw } = columns[c];
    if (!name.trim() || !byteText(name)) issue('Give the column a nonblank Latin-1 name.', c);
    if (!c && name.startsWith('\xef\xbb\xbf')) issue('Remove the leading byte order mark.', c, undefined, 'tab');
    if (names.has(name)) issue('This column name is already in use.', c);
    names.add(name);
    let spec;
    try { spec = parseType(type); }
    catch (error) { issue(error.message, c); continue; }
    if (spec.kind === 'z') {
      issue('External enumeration lookup unavailable. Use the referenced table and native tools.', c);
      continue;
    }
    if (raw !== undefined && !(raw === 'crc' && spec.kind === 'h')) {
      issue('Stored integers require an explicit conversion before changing their type.', c);
      continue;
    }
    if (raw === 'crc') issue('Stored CRCs have no source names. Convert this column to integers for .tab export.', c, undefined, 'tab');
    tabBytes += name.length + quote(type).length;
    if (spec.kind === 'c') {
      comments++;
      if (key === c) issue('A comment is omitted when compiled. Choose a different key.', c);
    } else iffBytes += name.length + type.length + 2;
    const seen = spec.unique || c === key ? new Map() : null;
    for (let r = 0; r < rows.length; r++) {
      if (!tabReady && !iffReady && count >= limit.issues) { truncated = true; break; }
      const text = rows[r][c];
      const length = quote(text).length;
      if (length > 16383) issue('The quoted field exceeds 16,383 bytes.', c, r, 'tab');
      tabBytes += length;
      try {
        const value = cellValue(spec, text, raw);
        if (seen) {
          if (key === c && !text.trim()) issue('The selected key needs an explicit value.', c, r);
          else if (seen.has(value)) issue('Duplicate stored value. First used in row ' + (seen.get(value) + 1) + '.', c, r);
          else seen.set(value, r);
        }
        if (spec.storage !== 'comment') iffBytes += typeof value === 'string' ? value.length + 1 : 4;
      } catch (error) { issue(error.message, c, r); }
    }
  }
  if (columns.length && comments === columns.length) issue('Keep a non-comment column for compilation.', undefined, undefined, 'iff');
  if (tabBytes > limit.bytes) issue('Quoted .tab output exceeds 8 MiB.', undefined, undefined, 'tab');
  if (iffBytes > limit.bytes) issue('Compiled .iff output exceeds 8 MiB.', undefined, undefined, 'iff');
  return { issues, count, truncated, tabReady, iffReady, tabBytes: tabReady ? tabBytes : null, iffBytes: iffReady ? iffBytes : null, comments };
}

function writer(table, options, target) {
  const report = validateTable(table, options);
  const failure = report.issues.find(i => i.target === 'both' || i.target === target);
  const size = target === 'tab' ? report.tabBytes : report.iffBytes;
  if (size === null) throw new Error(failure?.message ?? 'Resolve the validation issues before exporting.');
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  let at = 0;
  function text(value) {
    for (let i = 0; i < value.length; i++) bytes[at++] = value.charCodeAt(i);
  }
  return {
    text,
    string(value) { text(value); bytes[at++] = 0; },
    number(value, float = false) {
      if (float) view.setFloat32(at, value, true);
      else view.setInt32(at, value, true);
      at += 4;
    },
    block(tag, write) {
      text(tag);
      const offset = at;
      at += 4;
      write();
      view.setUint32(offset, at - offset - 4, false);
    },
    finish() {
      check(at === bytes.length, 'Output length mismatch. No file was written.');
      return bytes;
    }
  };
}

/** Encode a validated SWG spreadsheet, with LF including the final newline.
 * @param {Table} table @param {Options} [options] @returns {Uint8Array} */
export function writeTab(table, options) {
  const out = writer(table, options, 'tab');
  function line(fields, quoted) {
    for (let c = 0; c < fields.length; c++) {
      out.text(quoted ? quote(fields[c]) : fields[c]);
      out.text(c + 1 === fields.length ? '\n' : '\t');
    }
  }
  line(table.columns.map(col => col.name), false);
  line(table.columns.map(col => col.type), true);
  for (const row of table.rows) line(row, true);
  return out.finish();
}

/** Compile FORM DTII / FORM 0001, omitting comment columns as DataTableWriter does.
 * @param {Table} table @param {Options} [options] @returns {Uint8Array} */
export function writeDtii(table, options) {
  const out = writer(table, options, 'iff');
  const included = table.columns.map((column, index) => ({ column, index, spec: parseType(column.type) }))
    .filter(({ spec }) => spec.kind !== 'c');
  out.block('FORM', () => {
    out.text('DTII');
    out.block('FORM', () => {
      out.text('0001');
      out.block('COLS', () => {
        out.number(included.length);
        for (const { column } of included) out.string(column.name);
      });
      out.block('TYPE', () => {
        for (const { column } of included) out.string(column.type);
      });
      out.block('ROWS', () => {
        out.number(table.rows.length);
        for (const row of table.rows) {
          for (const { column, spec, index } of included) {
            const value = cellValue(spec, row[index], column.raw);
            if (typeof value === 'string') out.string(value);
            else out.number(value, spec.storage === 'float');
          }
        }
      });
    });
  });
  return out.finish();
}

/** Explicitly change stored integer metadata, without rehashing or guessing a label.
 * @param {Table} table @param {number} index @returns {Table} */
export function asIntegerColumn(table, index) {
  checkTableBounds(table);
  const column = table.columns[index];
  check(column?.raw === 'crc' || column?.raw === 'external', 'Select a stored integer column.');
  const spec = parseType(column.type);
  check(spec.kind === (column.raw === 'crc' ? 'h' : 'z'), 'Stored integer metadata does not match the type.');
  let type = 'i';
  if (column.raw === 'crc') {
    const fallback = spec.required ? spec.fallback : hashName(spec.fallback);
    type += '[' + fallback + ']';
  }
  const columns = table.columns.slice();
  columns[index] = { name: column.name, type };
  return { ...table, columns };
}

function columnMap(table) {
  const map = new Map();
  table.columns.forEach((column, index) => {
    check(column.name.trim() && !map.has(column.name), 'Use unique column names in both tables to compare.');
    map.set(column.name, index);
  });
  return map;
}

function rowMap(table, key, names) {
  const indices = new Map();
  const index = key === null ? null : names.get(key);
  check(index !== undefined, 'The key column must exist in both tables.');
  const column = index === null ? null : table.columns[index];
  const spec = column && parseType(column.type);
  if (spec) check(spec.kind !== 'c', 'A comment cannot serve as a comparison key.');
  table.rows.forEach((row, i) => {
    const value = column ? cellValue(spec, row[index], column.raw) : i;
    check(!column || row[index].trim(), 'The comparison key must be filled in on every row.');
    check(!indices.has(value), 'Use a unique key in both tables to compare.');
    indices.set(value, i);
  });
  return indices;
}

/** Compare authoring text by exact column name and either position or stored key.
 * @param {Table} before @param {Table} after @param {Options & {offset?:number}} [options]
 * @returns {{count:number, changes:Change[]}} */
export function compareTables(before, after, { key = null, offset = 0 } = {}) {
  check(Number.isSafeInteger(offset) && offset >= 0, 'Choose a valid change offset.');
  checkTableBounds(before);
  checkTableBounds(after);
  check(key === null || (Number.isInteger(key) && after.columns[key]), 'Choose a valid comparison key.');
  const left = columnMap(before), right = columnMap(after);
  const keyName = key === null ? null : after.columns[key].name;
  const oldRows = before.rows.length ? rowMap(before, keyName, left) : new Map();
  const newRows = rowMap(after, keyName, right);
  /** @type {Change[]} */
  const changes = [];
  let count = 0;
  const add = (kind, from, to, row, column) => {
    count++;
    if (count > offset && changes.length < limit.changes) changes.push({ kind, from, to, row, column });
  };
  // Compare relative order only among surviving entries, so insertions do not
  // turn every subsequent unchanged field into a move.
  const sharedOrder = (a, b) => [...a.keys()].filter(id => b.has(id));
  const oldNames = sharedOrder(left, right), newNames = sharedOrder(right, left);
  const pairs = [];
  for (const [name] of left) if (!right.has(name)) add('Removed column', name, null);
  for (const [name, c] of right) {
    if (!left.has(name)) { add('Added column', null, name, undefined, c); continue; }
    const old = left.get(name), prev = before.columns[old], next = after.columns[c];
    const describe = col => col.type + (col.raw ? ' (stored integers)' : '');
    if (prev.type !== next.type || prev.raw !== next.raw) add('Changed type', describe(prev), describe(next), undefined, c);
    if (oldNames[pairs.length] !== newNames[pairs.length]) add('Moved column', old + 1, c + 1, undefined, c);
    pairs.push([old, c]);
  }
  const oldIds = sharedOrder(oldRows, newRows);
  let shared = 0;
  for (const [id, old] of oldRows) {
    if (!newRows.has(id)) add('Removed row', key === null ? old + 1 : before.rows[old][left.get(keyName)], null);
  }
  for (const [id, r] of newRows) {
    if (!oldRows.has(id)) { add('Added row', null, key === null ? r + 1 : after.rows[r][key], r); continue; }
    const old = oldRows.get(id);
    if (oldIds[shared++] !== id) add('Moved row', old + 1, r + 1, r);
    for (const [a, b] of pairs) {
      const x = before.rows[old][a], y = after.rows[r][b];
      if (x !== y) add('Edited cell', x, y, r, b);
    }
  }
  return { count, changes };
}
