// JAFFM Outpost STF API v1. No UI, filesystem or network dependencies.
// Wire layout from LocalizedStringTableRW::writeRW/write/str_write and
// LocalizedStringTable::load_0001. See docs/outpost/Strings.md.
export const STF_API_VERSION = 1;
export const STF_LIMITS = Object.freeze({
  binaryBytes: 16 * 1024 * 1024,
  exchangeBytes: 48 * 1024 * 1024,
  entries: 100000,
  keyBytes: 1024,
  textUnits: 1024 * 1024
});

const MAGIC = 0xabcd;
const MAX_UINT = 0xffffffff;
const SCHEMA = 'outpost.stf/1';
const COLUMNS = ['id', 'key', 'sourceCrc', 'text', 'translation'];
const FIELDS = COLUMNS.slice(0, -1);
const encoder = new TextEncoder();

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function shape(object, fields, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      Object.keys(object).length !== fields.length || !fields.every(field => Object.hasOwn(object, field)))
    throw new Error(`${label} needs exactly these fields — ${fields.join(', ')}.`);
}

function uint(value, label) {
  check(Number.isInteger(value) && value >= 0 && value <= MAX_UINT,
    `${label} must be an unsigned 32-bit integer.`);
  return value;
}

function checkText(text, label) {
  check(typeof text === 'string' && text.length <= STF_LIMITS.textUnits,
    `${label} must be text up to ${STF_LIMITS.textUnits} UTF-16 units long.`);
  check(!/[\0\p{Cs}]/u.test(text), `${label} contains a null character or an unpaired surrogate.`);
}

export function createStf() {
  return { version: 1, nextId: 1, entries: [] };
}

function sizeOf(table) {
  shape(table, ['version', 'nextId', 'entries'], 'STF table');
  check(table.version === 1, 'Only STF version 1 is supported.');
  uint(table.nextId, 'Next ID');
  check(Array.isArray(table.entries) && table.entries.length <= STF_LIMITS.entries,
    `Use an array of at most ${STF_LIMITS.entries} entries.`);
  const ids = new Set();
  const keys = new Set();
  let bytes = 13;
  for (const entry of table.entries) {
    shape(entry, FIELDS, 'STF entry');
    const { id, key, sourceCrc, text } = entry;
    uint(id, 'Entry ID');
    uint(sourceCrc, `Source CRC for ID ${id}`);
    // Existing tables may have legacy names outside validateStringName().
    check(typeof key === 'string' && key.length > 0 && key.length <= STF_LIMITS.keyBytes &&
      !/[^ -~]/.test(key), `ID ${id} needs a printable ASCII key of 1–${STF_LIMITS.keyBytes} bytes.`);
    checkText(text, `Text for ID ${id}`);
    check(!ids.has(id), `Duplicate string ID ${id}.`);
    check(!keys.has(key), `Duplicate string key at ID ${id}.`);
    ids.add(id);
    keys.add(key);
    bytes += 20 + key.length + text.length * 2;
    check(bytes <= STF_LIMITS.binaryBytes, 'The STF exceeds 16 MiB.');
  }
  return bytes;
}

export function validateStf(table) {
  sizeOf(table);
  return table;
}

export function readStf(input) {
  check(input instanceof ArrayBuffer || ArrayBuffer.isView(input), 'Provide STF bytes.');
  const view = ArrayBuffer.isView(input)
    ? new DataView(input.buffer, input.byteOffset, input.byteLength)
    : new DataView(input);
  check(view.byteLength <= STF_LIMITS.binaryBytes, 'The STF exceeds 16 MiB.');
  let offset = 0;
  function take(count) {
    const start = offset;
    check(start + count <= view.byteLength, `Truncated STF at byte ${start}.`);
    offset += count;
    return start;
  }
  const word = () => view.getUint32(take(4), true);
  const bytes = length => new Uint8Array(view.buffer, view.byteOffset + take(length), length);
  check(word() === MAGIC, 'Missing STF signature. Choose an unpacked string table.');
  const version = view.getUint8(take(1));
  check(version !== 0, 'Legacy STF v0 stores timestamps. Convert to v1 with the native localization tool first.');
  check(version === 1, `Unsupported STF version ${version}. Choose version 1.`);
  const nextId = word();
  const count = word();
  check(count <= STF_LIMITS.entries, `This table exceeds ${STF_LIMITS.entries} entries.`);
  check(count * 20 <= view.byteLength - offset, 'Entry count exceeds the remaining STF bytes.');
  const decoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    const id = word();
    check(!entries.has(id), `Duplicate string ID ${id}.`);
    const sourceCrc = word();
    const length = word();
    check(length <= STF_LIMITS.textUnits, `Text is too long at ID ${id}.`);
    const raw = bytes(length * 2);
    let text;
    try { text = decoder.decode(raw); }
    catch { throw new Error(`Invalid UTF-16 at ID ${id}.`); }
    entries.set(id, { id, key: null, sourceCrc, text });
  }
  // The second index is ordered by name. Join by ID, never by position.
  for (let index = 0; index < count; index++) {
    const id = word();
    const entry = entries.get(id);
    check(entry, `Key refers to missing ID ${id}.`);
    check(entry.key === null, `Multiple keys refer to ID ${id}.`);
    const length = word();
    check(length <= STF_LIMITS.keyBytes, `Key is too long at ID ${id}.`);
    entry.key = String.fromCharCode(...bytes(length));
  }
  check(offset === view.byteLength, `Unexpected data after byte ${offset} of the STF.`);
  return validateStf({ version, nextId, entries: [...entries.values()] });
}

export function writeStf(table) {
  const output = new Uint8Array(sizeOf(table));
  const view = new DataView(output.buffer);
  let offset = 0;
  function word(number) {
    view.setUint32(offset, number, true);
    offset += 4;
  }
  word(MAGIC);
  output[offset++] = table.version;
  word(table.nextId);
  word(table.entries.length);
  const rows = table.entries.slice();
  for (const { id, sourceCrc, text } of rows.sort((a, b) => a.id - b.id)) {
    word(id);
    word(sourceCrc);
    word(text.length);
    for (let i = 0; i < text.length; i++, offset += 2) view.setUint16(offset, text.charCodeAt(i), true);
  }
  for (const { id, key } of rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) {
    word(id);
    word(key.length);
    for (let i = 0; i < key.length; i++) output[offset++] = key.charCodeAt(i);
  }
  return output;
}

// LocalizedString::buildCrc uses the bytes of the original UTF-16LE string.
// Its empty-string sentinel differs from a regular zero-length CRC.
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value;
});

export function stringCrc(text) {
  checkText(text, 'Source string');
  if (!text.length) return MAX_UINT;
  let crc = MAX_UINT;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ (unit & 255)];
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ (unit >>> 8)];
  }
  return (crc ^ MAX_UINT) >>> 0;
}

// Preserve a higher on-disk counter, including gaps left by removed entries.
// Native loading also takes the maximum of the counter and each ID plus one.
export function nextStfId(table) {
  validateStf(table);
  let next = Math.max(1, table.nextId);
  for (const { id } of table.entries) next = Math.max(next, id + 1);
  check(next < MAX_UINT, 'No new IDs remain with room for the next ID counter.');
  return next;
}

export function editStf(table, { id, key, text, sourceCrc }) {
  const adding = id === undefined;
  const prior = adding ? null : table.entries.find(entry => entry.id === id);
  check(adding || prior, 'Select an existing ID or omit the ID to add a string.');
  if (key !== prior?.key) {
    check(typeof key === 'string' && /^[a-z][a-z0-9_+]*$/.test(key),
      'Start the key with a lowercase letter. Use only a–z, digits, underscore and plus.');
  }
  const entry = {
    id: adding ? nextStfId(table) : id, key, text,
    sourceCrc: sourceCrc === undefined ? prior?.sourceCrc ?? MAX_UINT : sourceCrc
  };
  const entries = adding ? [...table.entries, entry] : table.entries.map(row => row === prior ? entry : row);
  return validateStf({ ...table, nextId: adding ? entry.id + 1 : table.nextId, entries });
}

export function diffStf(before, after) {
  validateStf(before);
  if (before === after) return { nextIdChanged: false, changes: [] };
  validateStf(after);
  const old = new Map(before.entries.map(row => [row.id, row]));
  const changes = [];
  for (const row of after.entries) {
    const prior = old.get(row.id);
    old.delete(row.id);
    if (prior === row) continue;
    const fields = FIELDS.filter(field => prior?.[field] !== row[field]);
    if (fields.length) changes.push({
      id: row.id, kind: prior ? 'changed' : 'added', before: prior ?? null, after: row, fields
    });
  }
  for (const row of old.values()) {
    changes.push({ id: row.id, kind: 'removed', before: row, after: null, fields: FIELDS.slice() });
  }
  return { nextIdChanged: before.nextId !== after.nextId, changes };
}

function checkExchangeSize(text) {
  check(typeof text === 'string' && text.length <= STF_LIMITS.exchangeBytes &&
    encoder.encode(text).byteLength <= STF_LIMITS.exchangeBytes, 'Use UTF-8 exchange text up to 48 MiB.');
}

// Backslash escaping keeps multiline strings in one cell. Escape leading
// spreadsheet operators, quotes and whitespace so keys/text are literal.
function cell(text) {
  const unicode = c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
  return text.replace(/[\\\x00-\x1f\x7f]/g, c => {
    if (c === '\\') return '\\\\';
    if (c === '\n') return '\\n';
    if (c === '\r') return '\\r';
    if (c === '\t') return '\\t';
    return unicode(c);
  }).replace(/^[\s=+@"'\-]/, unicode);
}

function uncell(value, line) {
  return value.replace(/\\(u[\da-fA-F]{4}|[\\nrt]|[\s\S]|$)/g, (_, code) => {
    if (code === '\\') return '\\';
    if (code === 'n') return '\n';
    if (code === 'r') return '\r';
    if (code === 't') return '\t';
    if (code.length === 5 && code[0] === 'u') return String.fromCharCode(parseInt(code.slice(1), 16));
    throw new Error(`Unknown escape on line ${line}. Double each literal backslash.`);
  });
}

export function writeExchange(table, format) {
  validateStf(table);
  check(format === 'tsv' || format === 'json', 'Choose tsv or json for exchange.');
  let text;
  if (format === 'json') {
    text = JSON.stringify({
      schema: SCHEMA, version: table.version, nextId: table.nextId,
      entries: table.entries.map(row => ({ ...row, translation: '' }))
    }, null, 2) + '\n';
  } else {
    const lines = [[SCHEMA, table.version, table.nextId].join('\t'), COLUMNS.join('\t')];
    for (const row of table.entries)
      lines.push([row.id, cell(row.key), row.sourceCrc, cell(row.text), ''].join('\t'));
    text = lines.join('\n') + '\n';
  }
  checkExchangeSize(text);
  return text;
}

function fromTsv(text) {
  // Limit line allocation even if the input is all line breaks.
  const lines = text.split(/\r?\n/, STF_LIMITS.entries + 4);
  if (lines.at(-1) === '') lines.pop();
  check(lines.length <= STF_LIMITS.entries + 2, 'Too many TSV rows.');
  const [header, columns] = lines;
  check(columns === COLUMNS.join('\t'), 'Use the original five TSV column headings.');
  const [schema, version, nextId, ...extra] = header.split('\t', 4);
  check(schema === SCHEMA && version === '1' && !extra.length, 'Unsupported STF exchange header.');
  function decimal(value, line) {
    check(/^(0|[1-9]\d{0,9})$/.test(value), `Expected a decimal integer on line ${line}.`);
    return uint(Number(value), `Number on line ${line}`);
  }
  const entries = [];
  for (let i = 2; i < lines.length; i++) {
    const fields = lines[i].split('\t', 6);
    const line = i + 1;
    check(fields.length === 4 || fields.length === 5, `Check the TSV columns on line ${line}.`);
    const [id, key, sourceCrc, original, translation = ''] = fields;
    entries.push({
      id: decimal(id, line), key: uncell(key, line), sourceCrc: decimal(sourceCrc, line),
      text: uncell(original, line), translation: uncell(translation, line)
    });
  }
  return { schema, version: 1, nextId: decimal(nextId, 1), entries };
}

function fromJson(text) {
  // The exchange has only three container levels. Count object members
  // outside strings so JSON.parse cannot silently replace duplicate fields.
  const maxMembers = 4 + COLUMNS.length * STF_LIMITS.entries;
  let quoted = false, depth = 0, members = 0, separators = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ':' && ++members > maxMembers) throw new Error('Too many fields in STF exchange.');
    else if (c === ',' && ++separators > maxMembers) throw new Error('Too many values in STF exchange.');
    else if (c === '}' || c === ']') depth--;
    else if ((c === '{' || c === '[') && ++depth > 3) throw new Error('Unexpected nesting in STF exchange.');
  }
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('Invalid exchange JSON. Check quotes, commas and escapes.'); }
  shape(data, ['schema', 'version', 'nextId', 'entries'], 'STF exchange');
  check(Array.isArray(data.entries) && members === 4 + COLUMNS.length * data.entries.length,
    'Check for missing or repeated JSON fields.');
  return data;
}

// With a base, import only translations and verify their exact source rows.
// Without a base, open the exchange as a complete, independent document.
export function readExchange(input, format, base) {
  checkExchangeSize(input);
  check(format === 'tsv' || format === 'json', 'Choose tsv or json for exchange.');
  const text = input.replace(/^\ufeff/, '');
  const data = format === 'json' ? fromJson(text) : fromTsv(text);
  check(data.schema === SCHEMA && data.version === 1, 'Unsupported STF exchange version.');
  check(data.entries.length <= STF_LIMITS.entries, 'Too many exchange entries.');
  const translations = new Map();
  const entries = data.entries.map((row, i) => {
    shape(row, COLUMNS, `Exchange entry ${i + 1}`);
    const { translation, ...entry } = row;
    checkText(translation, `Translation in entry ${i + 1}`);
    if (translation !== '') translations.set(entry.id, translation);
    return entry;
  });
  const source = validateStf({ version: data.version, nextId: data.nextId, entries });
  if (base !== undefined) {
    validateStf(base);
    const byId = new Map(base.entries.map(row => [row.id, row]));
    for (const entry of entries) {
      const prior = byId.get(entry.id);
      check(prior && FIELDS.every(field => prior[field] === entry[field]),
        `ID ${entry.id} differs from the open source. Export a fresh sheet or compare the files.`);
    }
  }
  const target = base ?? source;
  return validateStf({ ...target, entries: target.entries.map(row => translations.has(row.id)
    ? { ...row, sourceCrc: stringCrc(row.text), text: translations.get(row.id) }
    : row) });
}
