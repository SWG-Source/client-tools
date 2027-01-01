import { chunks } from './iff.js';

const u8Proto = Object.getPrototypeOf(Uint8Array.prototype);
const u8Tag = Object.getOwnPropertyDescriptor(u8Proto, Symbol.toStringTag).get;
const u8Buf = Object.getOwnPropertyDescriptor(u8Proto, 'buffer').get;
const u8Off = Object.getOwnPropertyDescriptor(u8Proto, 'byteOffset').get;
const u8Len = Object.getOwnPropertyDescriptor(u8Proto, 'byteLength').get;
const asBuffer = v => {
  if (Buffer.isBuffer(v)) return v;
  if (!ArrayBuffer.isView(v) || u8Tag.call(v) !== 'Uint8Array') return undefined;
  try { return Buffer.from(u8Buf.call(v), u8Off.call(v), u8Len.call(v)); }
  catch { return undefined; }
};

// Structure placement as the native client does it: StructureFootprint (.sfp),
// LotManager::canPlace and StructurePlacementCamera. The server repeats every
// check; this only lets a player see a valid lot before asking for it.

export const LOT = { nothing:0, hard:1, structure:2, illegal:3 };

// Shared object template parameters: name, NUL, a set flag, then the value.
// Strings are NUL terminated; single ints and floats are tagged with a space.
export function templateParams(read, path, depth = 0, out = {}, seen = new Set()) {
  if (!out || typeof out !== 'object') out = {};
  if (typeof read !== 'function' || !Number.isInteger(depth) || depth < 0 || depth >= 12 ||
      typeof path !== 'string' || !/^object\/[\w./-]+\.iff$/i.test(path) || path.includes('..') ||
      seen.has(path)) return out;
  seen.add(path);
  const bytes = asBuffer(read(path));
  if (!bytes || bytes.length > 1024 * 1024) return out;
  const own = Object.create(null);
  let base;
  try {
    chunks(bytes, (tag, b, parents) => {
      if (tag !== 'XXXX' || b.length > 1024) return;
      if (parents.at(-1) === 'DERV') { base ??= b.toString('latin1').split('\0')[0]; return; }
      const end = b.indexOf(0);
      if (end < 1 || b[end + 1] !== 1) return;
      const name = b.toString('latin1', 0, end);
      if (name === 'structureFootprintFileName' || name === 'clientDataFile' || name === 'portalLayoutFilename' ||
          name === 'appearanceFilename') own[name] ??= b.toString('latin1', end + 2).split('\0')[0];
      else if (name === 'noBuildRadius' && b[end + 2] === 32 && b.length >= end + 7) {
        const radius = b.readFloatLE(end + 3);
        if (Number.isFinite(radius)) own[name] ??= radius;
      }
    });
  } catch { return out; }
  // Derived values override the base; read the base first.
  if (typeof base === 'string' && base !== path) templateParams(read, base, depth + 1, out, seen);
  return Object.assign(out, own);
}

// FORM FOOT / FORM 0000 / INFO, optional DATA box rect, PRNT rows of F H . characters.
export function readFootprint(bytes) {
  bytes = asBuffer(bytes);
  if (!bytes || bytes.length > 65536) throw new Error('Invalid structure footprint');
  let info, box, rows = [];
  chunks(bytes, (tag, b) => {
    if (tag === 'INFO' && b.length >= 24) info = [0,4,8,12].map(o => b.readInt32LE(o)).concat([b.readFloatLE(16), b.readFloatLE(20)]);
    else if (tag === 'DATA' && b.length >= 16) box = [0,4,8,12].map(o => b.readInt32LE(o));
    else if (tag === 'PRNT') {
      if (b.length > 8192) throw new Error('Invalid structure footprint');
      rows = b.toString('latin1').split('\0').slice(0, -1);
    }
  });
  if (!info) throw new Error('Invalid structure footprint');
  const [width, height, pivotX, pivotZ, hardTolerance, structureTolerance] = info;
  if (!(width > 0 && height > 0 && width <= 64 && height <= 64) || rows.length !== height || rows.some(r => r.length !== width))
    throw new Error('Invalid structure footprint');
  // StructureFootprint loads PRNT straight into its cells; canPlace reverses Z itself.
  const cells = new Uint8Array(width * height);
  for (let z = 0; z < height; z++) for (let x = 0; x < width; x++) {
    const c = rows[z][x].toUpperCase();
    cells[z * width + x] = c === 'F' ? LOT.structure : c === '.' ? LOT.nothing : LOT.hard;
  }
  return { width, height, pivotX, pivotZ, hardTolerance, structureTolerance,
    box: box ? [Math.min(box[0],box[2]), Math.min(box[1],box[3]),
      Math.max(box[0],box[2]), Math.max(box[1],box[3])] : [0, 0, width, height], cells };
}

export function footprintFor(read, template) {
  if (typeof read !== 'function') return;
  const params = templateParams(read, template);
  const file = params.structureFootprintFileName;
  if (typeof file !== 'string' || !/^footprint\/[\w/.-]+\.sfp$/i.test(file) || file.includes('..')) return;
  const bytes = asBuffer(read(file));
  return bytes && { ...readFootprint(bytes), file };
}

const type = (fp, sx, sz, cells = fp.cells) => sx < 0 || sz < 0 || sx >= fp.width || sz >= fp.height ? LOT.nothing : cells[sz * fp.width + sx];

// LotManager::canPlace walks the same four layouts. Returns world lot
// coordinates paired with the footprint cell they receive.
export function footprintLots(fp, x, z, rotation) {
  const out = [];
  if (!fp || typeof fp !== 'object' || !Number.isFinite(x) || !Number.isFinite(z)) return out;
  const { width:w, height:h } = fp;
  const cells = asBuffer(fp.cells);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || w > 64 || h > 64 ||
      !Number.isFinite(fp.pivotX) || !Number.isFinite(fp.pivotZ) || !cells || cells.length < w * h) return out;
  if (rotation === 1) {
    const px = fp.pivotZ, pz = fp.pivotX;
    for (let j = 0, sj = w - 1; j < w; j++, sj--) for (let i = 0, si = h - 1; i < h; i++, si--)
      out.push({ x:x - px + i, z:z - (w - 1 - pz) + j, sx:sj, sz:si });
  } else if (rotation === 2) {
    const px = fp.pivotX, pz = h - 1 - fp.pivotZ;
    for (let j = 0, sj = 0; j < h; j++, sj++) for (let i = 0, si = w - 1; i < w; i++, si--)
      out.push({ x:x - (w - 1 - px) + i, z:z - pz + j, sx:si, sz:sj });
  } else if (rotation === 3) {
    const px = h - 1 - fp.pivotZ, pz = fp.pivotX;
    for (let j = 0, sj = 0; j < w; j++, sj++) for (let i = 0, si = 0; i < h; i++, si++)
      out.push({ x:x - px + i, z:z - pz + j, sx:sj, sz:si });
  } else {
    const px = fp.pivotX, pz = fp.pivotZ;
    for (let j = 0, sj = h - 1; j < h; j++, sj--) for (let i = 0, si = 0; i < w; i++, si++)
      out.push({ x:x - px + i, z:z - pz + j, sx:si, sz:sj });
  }
  for (const lot of out) lot.type = type(fp, lot.sx, lot.sz, cells);
  return out;
}

// LotManagerNotification::addToWorld derives the quarter turn from the frame K vector.
export function rotationOf(q) {
  if (!q || !(Array.isArray(q) || ArrayBuffer.isView(q)) || q.length < 4) return 0;
  const [qx, qy, qz, qw] = q;
  const kx = 2 * (qx * qz + qw * qy), kz = 1 - 2 * (qx * qx + qy * qy);
  return kx > 0.95 ? 1 : kz < -0.95 ? 2 : kx < -0.95 ? 3 : 0;
}

// The client-side lot map: every known structure footprint plus no-build circles.
export class Lots {
  #chunk;
  #taken = new Map();
  #noBuild = [];
  #half;
  constructor(chunk = 8, mapWidth) {
    if (!Number.isFinite(chunk) || chunk <= 0) throw new Error('Invalid lot size');
    this.#chunk = chunk;
    this.#half = mapWidth === undefined ? Infinity : Math.floor(mapWidth / chunk / 2);
    if (!(this.#half > 0)) throw new Error('Invalid map width');
  }
  get chunk() { return this.#chunk; }
  // ProceduralTerrainAppearance::calculateChunkX: exact negative boundaries
  // belong to the lower chunk (-8 m is chunk -2 at 8 m).
  // Match the float input and signed boundary rule of calculateChunkX/Z.
  lot(value) {
    if (typeof value !== 'number') return NaN;
    const v = Math.fround(value), q = Math.fround(v / this.#chunk);
    return v < 0 ? Math.ceil(q) - 1 : v === 0 ? 0 : Math.floor(q);
  }

  add(fp, position, rotation) {
    if (!position || typeof position[0] !== 'number' || typeof position[2] !== 'number') return;
    const x = this.lot(position[0]), z = this.lot(position[2]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    for (const l of footprintLots(fp, x, z, rotation)) {
      if (l.type !== LOT.nothing) this.#taken.set(l.x + ',' + l.z, Math.max(l.type, this.#taken.get(l.x + ',' + l.z) ?? 0));
    }
  }
  // Claimed lots and no-build circles near a point, for the overhead view.
  near(x, z, range) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(range) || range < 0) {
      return { lots: [], circles: [] };
    }
    const lots = [];
    for (const [key, type] of this.#taken) {
      const [lx, lz] = key.split(',').map(Number);
      if (Math.hypot((lx + 0.5) * this.#chunk - x, (lz + 0.5) * this.#chunk - z) <= range + this.#chunk) lots.push([lx, lz, type]);
    }
    const circles = this.#noBuild.filter(([nx, nz, r]) => Math.hypot(nx - x, nz - z) <= range + r);
    return { lots, circles };
  }
  noBuild(position, radius) {
    if (position && typeof position[0] === 'number' && typeof position[2] === 'number' &&
        Number.isFinite(position[0]) && Number.isFinite(position[2]) &&
        Number.isFinite(radius) && radius > 0) {
      this.#noBuild.push([position[0], position[2], radius]);
    }
  }

  typeAt(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z) ||
        x < -this.#half || z < -this.#half || x >= this.#half || z >= this.#half) return LOT.illegal;
    const cx = (x + 0.5) * this.#chunk, cz = (z + 0.5) * this.#chunk;
    if (this.#noBuild.some(([nx, nz, r]) => Math.hypot(cx - nx, cz - nz) <= r)) return LOT.illegal;
    return this.#taken.get(x + ',' + z) ?? LOT.nothing;
  }

  // extent(x, z) gives the terrain chunk's [low, high] heights, water(x, z) a flag.
  evaluate(fp, worldX, worldZ, rotation, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const { extent, water } = opts;
    const x = this.lot(worldX), z = this.lot(worldZ);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !fp || typeof fp !== 'object' ||
        !Array.isArray(fp.box) || fp.box.length < 4) {
      return { ok:false, reason:'noTerrain', lot:[x, z], at:[(x + 0.51) * this.#chunk, undefined, (z + 0.49) * this.#chunk], lots:[], rise:undefined };
    }
    const lots = footprintLots(fp, x, z, rotation);
    let low = Infinity, high = -Infinity, reason = '';
    const [bx0, bz0, bx1, bz1] = fp.box;
    for (const l of lots) {
      const there = this.typeAt(l.x, l.z);
      // Water and missing terrain invalidate even empty footprint squares.
      // Only reservations inside the test rectangle contribute to height.
      const wet = typeof water === 'function' ? water(l.x, l.z) : false;
      const conflict = l.type !== LOT.nothing && there !== LOT.nothing;
      const e = !wet && !conflict && typeof extent === 'function' ? extent(l.x, l.z) : undefined;
      const valid = e && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[0] <= e[1];
      l.blocked = !!(wet || conflict || !valid);
      if (l.blocked) {
        reason ||= wet ? 'water' : !conflict ? 'noTerrain' : there === LOT.illegal ? 'noBuild' : 'occupied';
      } else if (l.type !== LOT.nothing && l.sx >= bx0 && l.sx <= bx1 && l.sz >= bz0 && l.sz <= bz1) {
        low = Math.min(low, e[0]); high = Math.max(high, e[1]);
      }
    }
    if (!reason && (!Number.isFinite(low) || !Number.isFinite(fp.structureTolerance))) reason = 'noTerrain';
    if (!reason && high - low > fp.structureTolerance) reason = 'slope';
    // StructurePlacementCamera centres the request slightly off the lot middle.
    const at = [(x + 0.51) * this.#chunk, Number.isFinite(high) ? high : undefined, (z + 0.49) * this.#chunk];
    return { ok:!reason, reason, lot:[x, z], at, lots, rise:Number.isFinite(low) && Number.isFinite(high - low) ? high - low : undefined };
  }
}
