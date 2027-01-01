// Private WebGL2 storage observer. The host supplies *only* successful,
// authorized immutable world allocations and all subsequent writes to them.
// No ownership decisions are inferred from usage flags, filenames or pixels.
const MIB = 1024 * 1024;
const ARRAY = 0x8892, INDEX = 0x8893, STATIC = 0x88e4;
const TEX = 0x0de1, RGBA = 0x1908;
const RGBA8 = 0x8058, RGBA16F = 0x881a, RGBA32F = 0x8814;
const UBYTE = 0x1401, HALF = 0x140b, FLOAT = 0x1406;
const PBO = 0x88ec, PBO_BINDING = 0x88ef;
const MIN = 0x2801, MAG = 0x2800, WRAP_S = 0x2802, WRAP_T = 0x2803;
const BASE = 0x813c, MAX = 0x813d, ALIGN = 0x0cf5, COLORSPACE = 0x9243;
const unpack = [
  [ALIGN, 4], [0x0cf2, 0], [0x0cf3, 0], [0x0cf4, 0], // row length, skip rows/pixels
  [0x806d, 0], [0x806e, 0], // skip images, image height
  [0x9240, false], [0x9241, false], [COLORSPACE, 0x9244],
];
const blocks = new Map([[0x83f1, 8], [0x83f2, 16], [0x83f3, 16], [0x8dbd, 16]]);
const pixel = new Map([[RGBA8, 4], [RGBA16F, 8], [RGBA32F, 16]]);
const sourceType = new Map([[UBYTE, Uint8Array], [HALF, Uint16Array], [FLOAT, Float32Array]]);
const safe = Number.isSafeInteger;
const positive = n => safe(n) && n > 0;
const getter = (p, k) => Object.getOwnPropertyDescriptor(p, k).get;
const typed = Object.getPrototypeOf(Uint8Array.prototype);
const tag = getter(typed, Symbol.toStringTag), length = getter(typed, 'byteLength');
const offset = getter(typed, 'byteOffset'), buffer = getter(typed, 'buffer');
const widths = new Map([['Int8Array',1],['Uint8Array',1],['Uint8ClampedArray',1],
  ['Int16Array',2],['Uint16Array',2],['Float32Array',4],['Int32Array',4],
  ['Uint32Array',4],['Float64Array',8]]);
const rawLength = getter(ArrayBuffer.prototype, 'byteLength');
const sharedLength = typeof SharedArrayBuffer === 'function'
  ? getter(SharedArrayBuffer.prototype, 'byteLength') : null;

// Interpret WebGL2 srcOffset and length in source elements. Always take
// a plain detached snapshot, including cross-realm views and Wasm SAB heaps.
// For texSubImage2D the rectangle, not the entire rest of the heap, sets length.
function snapshot(view, start, count, type, expected, limit, rawAllowed = false, dest = null, at = 0, mayWitness = null) {
  if (!safe(start) || start < 0 || !safe(count) || count < 0) return null;
  let data, base, full, width;
  try {
    if (ArrayBuffer.isView(view)) {
      const name = tag.call(view);
      width = widths.get(name);
      if (!width || (type && name !== type.name)) return null;
      data = buffer.call(view);
      base = offset.call(view);
      full = length.call(view);
    } else {
      if (!rawAllowed || type || !view || typeof view !== 'object') return null;
      data = view; base = 0; width = 1;
      try { full = rawLength.call(data); } catch { full = sharedLength.call(data); }
    }
    const first = start * width, bytes = count ? count * width : full - first;
    if (!positive(bytes) || bytes > limit || !safe(first) || first > full - bytes ||
        (expected && expected !== bytes)) return null;
    if (mayWitness && !mayWitness('buffer', bytes)) return null;
    const source = new Uint8Array(data, base + first, bytes);
    if (!dest) return source.slice();
    dest.set(source, at); // A slice goes directly into its final detached mip.
    return dest;
  } catch { return null; } // detached heap, invalid view, or exhausted CPU budget
}

function allocation(a, limit) {
  const [target, count, format, width, height] = a;
  if (a.length !== 5 || target !== TEX || !positive(count) ||
      !positive(width) || !positive(height) || width > 16384 || height > 16384 ||
      count > 1 + Math.floor(Math.log2(Math.max(width, height)))) return null;
  const block = blocks.get(format), bpp = pixel.get(format);
  if (!block && !bpp) return null;
  // Match Classic's power-of-two compressed storage. Lower mips still use a whole block.
  if (block && (width % 4 || height % 4 || width & (width - 1) || height & (height - 1))) return null;
  let size = 0;
  for (let i = 0; i < count; ++i) {
    const w = Math.max(1, width >> i), h = Math.max(1, height >> i);
    size += block ? Math.ceil(w / 4) * Math.ceil(h / 4) * block : w * h * bpp;
  }
  return size > limit ? null : { count, format, width, height, block, size,
    stored: 0, masks: 0, params: new Map(), planes: Array(count), received: 0 };
}
function param(s, a) {
  const [target, name, value] = a;
  if (target !== TEX || a.length !== 3 || !safe(value)) return false;
  switch (name) {
    case MIN: if (![0x2600,0x2601,0x2700,0x2701,0x2702,0x2703].includes(value)) return false; break;
    case MAG: if (![0x2600,0x2601].includes(value)) return false; break;
    case WRAP_S: case WRAP_T: if (![0x2901,0x812f,0x8370].includes(value)) return false; break;
    case BASE: if (value !== 0) return false; break;
    case MAX: if (value < 0 || value >= s.count) return false; break;
    default: return false;
  }
  s.params.set(name, value);
  return true;
}
function tightRows(gl, stores, row) {
  if (!stores || typeof stores.has !== 'function' || typeof stores.get !== 'function') return false;
  const binding = stores.has(PBO_BINDING) ? stores.get(PBO_BINDING) : gl.getParameter?.(PBO_BINDING);
  if (binding !== null && binding !== 0) return false;
  for (const [k,d] of unpack) {
    const x = stores.has(k) ? stores.get(k) : d;
    if (k === ALIGN) {
      if (![1,2,4,8].includes(x) || row % x) return false;
    } else if (k === COLORSPACE) {
      // Both are equivalent on typed data. DOM sources never enter this path.
      if (x !== 0 && x !== d) return false;
    } else if (x !== d && !(d === false && x === 0)) return false;
  }
  return true;
}
// Demand.inc writes disjoint full-width slices, sometimes in different
// orders. Merge by actual pixel or BC-block row, never by call count, and
// drop the entire pending image on the first overlap or ambiguous write.
// Row masks are separately bounded across all pending objects.
const MASK_LIMIT = 2 * MIB;
function plane(gl, s, method, a, stores, remaining, maskBudget) {
  const [target, i, x, y, w, h, format, component] = a;
  if (target !== TEX || !safe(i) || i < 0 || i >= s.count || x !== 0 ||
      !safe(y) || y < 0 || !positive(h) || w !== Math.max(1, s.width >> i)) return null;
  const height = Math.max(1, s.height >> i);
  const old = s.planes[i];
  if (y > height - h || old?.complete) return null;
  let row, view, start, count, type, scalar;
  const step = s.block ? 4 : 1;
  if (s.block) {
    if (method !== 'compressedTexSubImage2D' || format !== s.format ||
        a.length < 8 || a.length > 10 || !tightRows(gl, stores, 8) ||
        y % 4 || (h % 4 && y+h !== height)) return null;
    row = Math.ceil(w/4) * s.block;
    view = a[7]; start = a.length > 8 ? a[8] : 0; count = a.length > 9 ? a[9] : 0;
    type = Uint8Array; scalar = 0;
  } else {
    if (method !== 'texSubImage2D' || format !== RGBA || (a.length !== 9 && a.length !== 10) ||
        !(s.format === RGBA8 ? component === UBYTE :
          s.format === RGBA16F ? component === HALF || component === FLOAT : component === FLOAT))
      return null;
    type = sourceType.get(component); row = w * 4 * type.BYTES_PER_ELEMENT;
    if (!tightRows(gl, stores, row)) return null;
    view = a[8]; start = a.length === 10 ? a[9] : 0; count = 4*w*h; scalar = component;
  }
  if (old && old.component !== scalar) return null;
  const first = y / step, n = Math.ceil(h / step), rows = Math.ceil(height / step);
  const total = rows * row, expected = n * row;
  if (!old && total > remaining) return null;
  if (n === rows && !old) {
    // Ordinary one-call mips take the fast path without mask allocation.
    const bytes = snapshot(view, start, count, type, expected, expected);
    return bytes && { bytes, component: scalar, complete: true };
  }
  let part = old;
  if (!part) {
    const maskSize = Math.ceil(rows / 8);
    if (maskSize > maskBudget) return null;
    try {
      part = { bytes: new Uint8Array(total), mask: new Uint8Array(maskSize),
        seen: 0, component: scalar, complete: false };
    } catch { return null; }
  }
  const mask = part.mask;
  for (let r = first; r < first+n; ++r)
    if (mask[r >> 3] & (1 << (r & 7))) return null;
  if (!snapshot(view, start, count, type, expected, expected, false, part.bytes, first*row)) return null;
  for (let r = first; r < first+n; ++r) mask[r >> 3] |= 1 << (r & 7);
  part.seen += n;
  if (part.seen === rows) {
    part.complete = true;
    part.mask = null;
  }
  return part;
}

// These factories close over layout and physical GL only. Never capture a
// descriptor, upload array, source view, handle, or a particular virtual client.
function bufferPlan(owner, target) {
  return function replay(gl, regions = this?.bytes) {
    if (owner !== gl || regions?.length !== 1) throw Error('Invalid buffer replay context or witness');
    gl.bufferData(target, regions[0], STATIC);
  };
}
function texturePlan(owner, format, width, height, params, types) {
  return function replay(gl, regions = this?.bytes) {
    if (owner !== gl || regions?.length !== types.length) throw Error('Invalid texture replay context or witness');
    // Restore the caller's current unpack state, even when a GL call throws.
    const prior = [], pbo = gl.getParameter(PBO_BINDING);
    try {
      if (pbo) gl.bindBuffer(PBO, null);
      for (const [k, v] of unpack) {
        const old = gl.getParameter(k);
        if (old !== v) {
          prior.push([k, old]);
          gl.pixelStorei(k, v);
        }
      }
      gl.texStorage2D(TEX, types.length, format, width, height);
      for (const [k,v] of params) gl.texParameteri(TEX, k, v);
      for (let i = 0; i < types.length; ++i) {
        const w = Math.max(1, width >> i), h = Math.max(1, height >> i);
        const b = regions[i], type = types[i];
        if (!type) gl.compressedTexSubImage2D(TEX, i, 0, 0, w, h, format, b);
        else {
          const View = sourceType.get(type);
          const pixels = new View(b.buffer, b.byteOffset, b.byteLength / View.BYTES_PER_ELEMENT);
          gl.texSubImage2D(TEX, i, 0, 0, w, h, RGBA, type, pixels);
        }
      }
    } finally {
      if (!gl.isContextLost?.()) {
        for (const [k, v] of prior) gl.pixelStorei(k, v);
        if (pbo) gl.bindBuffer(PBO, pbo);
      }
    }
  };
}

export function createUploadTracker(gl, { onReady, mayWitness, maxPendingBytes = 64*MIB,
                                      maxObjectBytes = 64*MIB, maxPending = 1024 } = {}) {
  if (!gl || typeof onReady !== 'function') throw TypeError('Physical GL context and onReady required');
  if (![maxPendingBytes, maxObjectBytes, maxPending].every(n => safe(n) && n >= 0) ||
      maxPendingBytes > 512*MIB || maxObjectBytes > 512*MIB || maxPending > 65536)
    throw RangeError('Invalid upload tracker budget');
  const pending = new Map();
  let held = 0, masks = 0, disposed = false;
  let retired = new WeakSet();
  const numbers = new Set();
  const setFor = h => typeof h === 'number' ? numbers : retired;
  function forget(handle) {
    const s = pending.get(handle);
    if (s) { held -= s.stored; masks -= s.masks; pending.delete(handle); }
    setFor(handle).delete(handle);
  }
  function retire(handle) {
    forget(handle);
    setFor(handle).add(handle);
    return false;
  }
  function purge() {
    pending.clear(); numbers.clear(); retired = new WeakSet(); held = masks = 0;
  }
  gl.canvas?.addEventListener?.('webglcontextlost', purge);
  function dispose() {
    if (disposed) return;
    disposed = true;
    gl.canvas?.removeEventListener?.('webglcontextlost', purge);
    purge();
    onReady = mayWitness = null;
  }
  function record(handle, method, args, pixelStore) {
    if (disposed) return false;
    if (!((handle && typeof handle === 'object') || positive(handle)) ||
        setFor(handle).has(handle)) return false;
    if (!Array.isArray(args) || gl.isContextLost?.()) return retire(handle);
    const s = pending.get(handle);
    if (!s && method === 'bufferData') {
      const [target, data, usage] = args;
      retire(handle);
      if (args.length < 3 || args.length > 5 || usage !== STATIC ||
          (target !== ARRAY && target !== INDEX)) return false;
      const b = snapshot(data, args.length >= 4 ? args[3] : 0, args.length === 5 ? args[4] : 0,
        null, 0, maxObjectBytes, args.length === 3, null, 0, mayWitness);
      if (!b) return false;
      onReady(handle, { kind: 'buffer', key: JSON.stringify(['static-1', target, STATIC]),
        bytes: [b], sizeBytes: b.length, replay: bufferPlan(gl, target) });
      return true;
    }
    if (!s && method === 'texStorage2D' && pending.size < maxPending) {
      const first = allocation(args, maxObjectBytes);
      if (!first || (mayWitness && !mayWitness('texture', first.size))) return retire(handle);
      pending.set(handle, first);
      return false;
    }
    if (!s) return retire(handle);
    if (method === 'texParameteri') return param(s, args) ? false : retire(handle);
    const old = safe(args[1]) ? s.planes[args[1]] : null;
    const priorMask = old?.mask?.length ?? 0;
    const part = plane(gl, s, method, args, pixelStore,
      Math.min(maxPendingBytes - held, maxObjectBytes - s.stored), MASK_LIMIT - masks);
    if (!part) return retire(handle);
    if (!old) {
      s.planes[args[1]] = part;
      held += part.bytes.length;
      s.stored += part.bytes.length;
    }
    const maskChange = (part.mask?.length ?? 0) - priorMask;
    masks += maskChange; s.masks += maskChange;
    if (!part.complete || ++s.received !== s.count) return false;
    const params = [...s.params].sort(([a],[b]) => a-b);
    const types = s.planes.map(p => p.component);
    retire(handle);
    onReady(handle, { kind: 'texture',
      key: JSON.stringify(['storage2D-1', TEX, s.format, s.width, s.height, params, types]),
      bytes: s.planes.map(p => p.bytes), sizeBytes: s.size,
      replay: texturePlan(gl, s.format, s.width, s.height, params, types) });
    return true;
  }
  return Object.freeze({ record, forget, purge, dispose, tracking:handle => pending.has(handle),
    stats: () => Object.freeze({ pending: pending.size, pendingBytes: held }) });
}
