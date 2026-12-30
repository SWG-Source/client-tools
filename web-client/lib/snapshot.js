// Client world snapshot (snapshot/<planet>.ws), as WorldSnapshotReaderWriter
// writes it: FORM WSNP/0001 { FORM NODS { NODE... }, OTNL }. Each NODE/0000
// holds DATA and then its contained children as further NODE forms.
import { iffTree, Reader, child } from './terrain/generator.js';

function node(form, parent, names, out, depth) {
  const body = form.kids?.[0];
  if (body?.tag !== '0000' || depth > 32) return;
  const data = child(body, 'DATA')?.data;
  if (!data || data.length < 52) return;
  const r = new Reader(data);
  const id = r.i32(), container = r.i32(), name = r.i32(), cell = r.i32();
  const w = r.f32(), x = r.f32(), y = r.f32(), z = r.f32();
  const position = [r.f32(), r.f32(), r.f32()];
  const radius = r.f32(), portalLayoutCrc = r.u32();
  const template = name >= 0 && name < names.length ? names[name] : undefined;
  if (typeof template === 'string' && position.every(Number.isFinite) && [w, x, y, z, radius].every(Number.isFinite))
    out.push({ id, parent: container || parent, cell, template, position, rotation: [x, y, z, w], radius, portalLayoutCrc });
  for (const kid of body.kids) if (kid.tag === 'NODE') node(kid, id, names, out, depth + 1);
}

// Returns every node; roots have parent 0 and world-space positions.
export function readSnapshot(bytes) {
  if (!(bytes instanceof Uint8Array)) throw Error('Not a world snapshot');
  let buffer;
  try { buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  catch { throw Error('Not a world snapshot'); }
  const [root] = iffTree(buffer);
  if (root?.tag !== 'WSNP') throw Error('Not a world snapshot');
  const body = root.kids?.[0];
  if (body?.tag !== '0001') throw Error('Unsupported world snapshot ' + body?.tag);
  const list = child(body, 'OTNL');
  const names = [];
  if (list) {
    if (!list.data || list.data.length < 4) throw Error('Truncated world snapshot');
    const r = new Reader(list.data);
    const count = r.i32();
    if (count < 0 || count > 1000000) throw Error('Invalid world snapshot string count');
    for (let n = count; n > 0 && r.o < list.data.length; n--) names.push(r.str().replaceAll('\\', '/').toLowerCase());
  }
  const out = [];
  for (const form of child(body, 'NODS')?.kids ?? []) if (form.tag === 'NODE') node(form, 0, names, out, 0);
  return out;
}

// A coarse spatial index of outdoor roots for range queries.
export class Statics {
  #cells = new Map();
  #size;
  count = 0;
  constructor(nodes, size = 128) {
    if (!Number.isFinite(size) || size <= 0) throw RangeError('Invalid spatial grid size');
    this.#size = size;
    for (const n of nodes) {
      if (n?.parent !== 0 || !Array.isArray(n.position) || n.position.length < 3 || !n.position.every(Number.isFinite)) continue;
      const cx = Math.floor(n.position[0] / size), cz = Math.floor(n.position[2] / size);
      if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cz)) continue;
      const key = cx + ',' + cz;
      if (!this.#cells.has(key)) this.#cells.set(key, []);
      this.#cells.get(key).push(n);
      this.count++;
    }
  }
  near(x, z, range) {
    if (![x, z, range].every(Number.isFinite) || range < 0) return [];
    const s = this.#size, out = [];
    const visit = n => {
      const radius = Number.isFinite(n.radius) && n.radius > 0 ? n.radius : 0;
      if (Math.hypot(n.position[0] - x, n.position[2] - z) <= range + radius) out.push(n);
    };
    const i0 = Math.floor((x - range) / s), i1 = Math.floor((x + range) / s);
    const j0 = Math.floor((z - range) / s), j1 = Math.floor((z + range) / s);
    if (![i0, i1, j0, j1].every(Number.isSafeInteger) || (i1 - i0 + 1) * (j1 - j0 + 1) > this.#cells.size) {
      for (const bucket of this.#cells.values()) for (const n of bucket) visit(n);
      return out;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (const n of this.#cells.get(i + ',' + j) ?? []) visit(n);
    return out;
  }
}
