// Server-side only: reads the directory of one archive.
// The browser never supplies paths or archive offsets.
import { readSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const MiB = 1024 * 1024;
const directoryLimit = 32 * MiB;
const entryLimit = 500000;
const extensions = /\.(?:msh|dds|sht|lod|apt|pob|flr|iff|ws|ilf|cmp|sat|lmg|mgn|skt|ans|cdf|pal|stf|lat|eft|psh|vsh|trn|tga)$/;
const normalized = s => s.replaceAll('\\','/').toLowerCase();

function exact(handle, offset, bytes) {
  const result = Buffer.allocUnsafe(bytes);
  let pos = 0;
  while (pos < bytes) {
    const n = readSync(handle, result, pos, bytes - pos, offset + pos);
    if (!n) throw Error('Truncated archive');
    pos += n;
  }
  return result;
}

function decodeTable(bytes, method, expected) {
  if (method === 2) bytes = inflateSync(bytes, { maxOutputLength: expected });
  else if (method !== 0) throw Error('Unsupported table');
  if (bytes.length !== expected) throw Error('Table size');
  return bytes;
}

// Two stock virtual names have a second dot before the extension. They
// are archive keys only. The separate loose-file path rules still reject them.
export function archiveKey(name) {
  if (typeof name !== 'string' || !name || name.startsWith('/') || /[\x00-\x1f\x7f\\:]/.test(name)) return false;
  return !name.includes('..') || name === 'texture/echo_base_signs..dds' ||
    name === 'texture/frn_all_painting_256x256_temple_blue_leaf..dds';
}

// TREE 0005 has two independently compressed tables, unlike the SKU TOC.
// Offsets in the directory refer to the archive, name offsets to expanded names.
export function readTree(handle, archive, size, priority, maxFile, sku = undefined) {
  const header = exact(handle, 0, 36);
  const [count, start, tableMethod, tableSize, nameMethod, nameSize, expanded] =
    Array.from({ length: 7 }, (_,i) => header.readUInt32LE(8+4*i));
  if (header.toString('latin1',0,8) !== 'EERT5000' || !count || count > entryLimit ||
      !Number.isSafeInteger(size) || size < 36 ||
      start < 36 || !tableSize || !nameSize || !expanded ||
      Math.max(tableSize,nameSize,expanded) > directoryLimit ||
      (tableMethod === 0 && tableSize !== count * 24) ||
      (nameMethod === 0 && nameSize !== expanded) ||
      start + tableSize + nameSize > size) throw Error('Tree header');
  const rows = decodeTable(exact(handle, start, tableSize), tableMethod, count*24);
  const names = decodeTable(exact(handle, start+tableSize, nameSize), nameMethod, expanded);
  const items = new Map();
  const hasSku = sku !== undefined;
  for (let i=0; i<count; i++) {
    const at = i*24;
    const ptr = rows.readUInt32LE(at+20);
    if (ptr >= names.length) throw Error('Tree name offset');
    const limit = Math.min(ptr + 512, names.length);
    let end = ptr;
    while (end < limit && names[end] !== 0) end++;
    if (end === limit) throw Error('Tree name length');
    if (end === ptr || end - ptr > 250) continue;
    const key = normalized(names.toString('latin1', ptr, end));
    if (!extensions.test(key) || !archiveKey(key)) continue;
    const length = rows.readUInt32LE(at+4);
    const offset = rows.readUInt32LE(at+8);
    const method = rows.readUInt32LE(at+12);
    const packed = method === 0 ? length : rows.readUInt32LE(at+16);
    // A direct TRE tombstone explicitly hides a lower priority file.
    if (!length) items.set(key, hasSku ? { archive, priority, deleted:true, sku } : { archive, priority, deleted:true });
    else if (offset < 36 || !packed || offset+packed > start) throw Error('Tree member range');
    else if ((method === 0 || method === 2) && Math.max(length,packed) <= maxFile)
      items.set(key, hasSku ? { archive, priority, method, offset, length, packed, sku } : { archive, priority, method, offset, length, packed });
  }
  return items;
}
