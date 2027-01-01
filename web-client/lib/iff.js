// IFF lengths are big endian. The data carried inside the chunks is little endian.
const MAX_CHUNKS = 200_000;

function walkChunks(buffer, visit, parent, offset, end, budget, depth) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 || offset > end || end > buffer.length) {
    throw new Error('Invalid IFF bounds');
  }
  if (!Array.isArray(parent) || depth > 24) throw new Error('Invalid IFF nesting');
  while (offset + 8 <= end) {
    if (end > buffer.length) throw new Error('Invalid IFF buffer');
    if (--budget.left < 0) throw new Error('IFF chunk limit exceeded');
    const next = offset + 8 + buffer.readUInt32BE(offset + 4);
    if (next > end) throw new Error('Truncated IFF');
    const form = buffer[offset] === 0x46 && buffer[offset + 1] === 0x4f &&
      buffer[offset + 2] === 0x52 && buffer[offset + 3] === 0x4d;
    const at = form ? offset + 8 : offset;
    if (at + 4 > next) throw new Error('Missing IFF type');
    const tag = buffer.toString('latin1', at, at + 4);
    const data = offset + (form ? 12 : 8);
    if (visit(tag, buffer.subarray(data, next), parent, form) !== false && form) {
      walkChunks(buffer, visit, [...parent, tag], data, next, budget, depth + 1);
    }
    offset = next;
  }
}

export function chunks(buffer, visit, parent = [], offset = 0, end) {
  if (!(buffer instanceof Uint8Array)) throw new Error('Invalid IFF buffer');
  try { buffer = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength); }
  catch { throw new Error('Invalid IFF buffer'); }
  end ??= buffer.length;
  walkChunks(buffer, visit, parent, offset, end, { left: MAX_CHUNKS }, Array.isArray(parent) ? parent.length : 0);
}
