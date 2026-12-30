// Compiled datatables, as DataTable::load reads them: FORM DTII with version
// 0000 (integer column types) or 0001 (type format strings), then COLS, TYPE
// and ROWS. Cells hold the column's basic type: int, float or string.
import { iffTree, child } from './terrain/generator.js';

const INT = 0, FLOAT = 1, STRING = 2;
// DataTableColumnType: i, h, b, e and v are ints; f is float; s and p are
// strings. Comment and unknown columns cannot be read, as in the native code.
function basic(format) {
  const t = format[0];
  if ('ihbev'.includes(t)) return INT;
  if (t === 'f') return FLOAT;
  if ('sp'.includes(t)) return STRING;
  throw Error('Unsupported datatable column type ' + format);
}
// load_0000 stores the DataType enum: DT_Int, DT_Float, DT_String, then
// specialisations whose basic types follow the same rules.
const legacy = [INT, FLOAT, STRING, undefined, undefined, INT, INT, INT, STRING, INT];

const maxColumns = 10000;
const maxRows = 1000000;

export class DataTable {
  constructor(bytes) {
    if (!(bytes instanceof Uint8Array)) throw Error('Not a datatable');
    let buffer;
    try { buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
    catch { throw Error('Not a datatable'); }
    const [root] = iffTree(buffer);
    if (root?.tag !== 'DTII') throw Error('Not a datatable');
    const body = root.kids?.[0];
    if (body?.tag !== '0000' && body?.tag !== '0001') throw Error('Unsupported datatable ' + body?.tag);
    const cols = child(body, 'COLS')?.data, type = child(body, 'TYPE')?.data, rows = child(body, 'ROWS')?.data;
    if (!cols || !type || !rows || cols.length < 4 || rows.length < 4) throw Error('Truncated datatable');
    let o = 4;
    const n = cols.readInt32LE(0);
    if (n < 0 || n > maxColumns || n > cols.length - 4) throw Error('Invalid datatable column count');
    const str = b => { const e = b.indexOf(0, o); if (e < 0) throw Error('Truncated datatable'); const s = b.toString('latin1', o, e); o = e + 1; return s; };
    this.columns = new Array(n);
    this.index = new Map();
    for (let i = 0; i < n; i++) {
      const name = str(cols);
      this.columns[i] = name;
      this.index.set(name, i);
    }
    o = 0;
    this.types = new Uint8Array(n);
    let minRowBytes = 0;
    for (let i = 0; i < n; i++) {
      let t;
      if (body.tag === '0001') t = basic(str(type));
      else {
        if (o + 4 > type.length) throw Error('Truncated datatable');
        t = legacy[type.readInt32LE(o)]; o += 4;
        if (t === undefined) throw Error('Unsupported datatable column type');
      }
      this.types[i] = t;
      minRowBytes += t === STRING ? 1 : 4;
    }
    o = 4;
    const count = rows.readInt32LE(0);
    if (count < 0 || count > maxRows || (n === 0 && count > 0) ||
        count * minRowBytes > rows.length - 4) {
      throw Error('Invalid datatable row count');
    }
    this.rows = new Array(count);
    for (let r = 0; r < count; r++) {
      const row = new Array(n);
      for (let c = 0; c < n; c++) {
        if (this.types[c] === INT) {
          if (o + 4 > rows.length) throw Error('Truncated datatable');
          row[c] = rows.readInt32LE(o); o += 4;
        } else if (this.types[c] === FLOAT) {
          if (o + 4 > rows.length) throw Error('Truncated datatable');
          row[c] = rows.readFloatLE(o); o += 4;
        } else row[c] = str(rows);
      }
      this.rows[r] = row;
    }
  }
  column(name) { const c = this.index.get(name); return c === undefined ? -1 : c; }
  value(name, row) {
    const c = this.column(name);
    if (c < 0) throw Error('Missing datatable column ' + String(name));
    if (!Number.isInteger(row) || row < 0 || row >= this.rows.length) throw Error('Datatable row out of range');
    return this.rows[row][c];
  }
}
