// One instance per real WebGL context and approved resolver. In-memory only.
// Only pass immutable world uploads here. The caller owns object virtualization,
// texture/sampler layout keys, filtering out UI/personal data and copy-on-write.
// Keys are local to this closure. There is no registry across pools or devices.

const MiB = 1024 * 1024;
const MAX_REGIONS = 256, MAX_PROBES = 8;
const typed = Object.getPrototypeOf(Uint8Array.prototype);
const getter = (p, k) => Object.getOwnPropertyDescriptor(p, k).get;
const arrayTag = getter(typed, Symbol.toStringTag), bufferOf = getter(typed, 'buffer');
const lengthOf = getter(typed, 'byteLength'), offsetOf = getter(typed, 'byteOffset');
const ordinaryBufferSize = getter(ArrayBuffer.prototype, 'byteLength');
const safe = Number.isSafeInteger;
const validText = (x, n) => typeof x === 'string' && x.length <= n &&
  x.length > 0 && x === x.trim() && !/[\u0000-\u001f\u007f]/.test(x);

function budget(value, max) {
  if (!safe(value) || value < 0 || value > max) throw RangeError('Invalid GL pool budget');
  return value;
}

// Use intrinsic accessors, not instanceof, sliced Buffer views or user tags.
// A SharedArrayBuffer is readable but cannot be a stable equality witness.
function inspect(bytes) {
  if (!Array.isArray(bytes)) throw TypeError('Expected ordered upload regions');
  const regions = [];
  let total = 0, stable = bytes.length > 0 && bytes.length <= MAX_REGIONS;
  for (let i = 0; i < bytes.length; ++i) {
    const view = bytes[i];
    if (!ArrayBuffer.isView(view) || arrayTag.call(view) !== 'Uint8Array')
      throw TypeError('Each upload region must be a Uint8Array');
    const b = bufferOf.call(view), n = lengthOf.call(view);
    total += n;
    if (!safe(total)) throw RangeError('Upload size overflow');
    if (!stable) continue;
    try { ordinaryBufferSize.call(b); } catch { stable = false; continue; }
    regions.push(new Uint8Array(b, offsetOf.call(view), n));
  }
  return { regions, total, stable: stable && total > 0 };
}

// A cheap shortlist only. A sampled collision must still compare every byte.
function fingerprint(kind, zone, key, regions, size) {
  let h = 2166136261;
  const mix = x => { h = Math.imul(h ^ x, 16777619); };
  for (const text of [kind, zone, key]) {
    mix(text.length);
    for (let i = 0; i < text.length; ++i) mix(text.charCodeAt(i));
  }
  mix(size); mix(Math.floor(size / 4294967296)); mix(regions.length);
  for (const r of regions) {
    const n = r.length, stride = Math.max(1, Math.ceil(n / 32));
    mix(n);
    for (let i = 0; i < n; i += stride) mix(r[i]);
    if (n) mix(r[n - 1]);
  }
  return h >>> 0;
}
function snapshot(regions, total) {
  const data = new Uint8Array(total), sizes = new Uint32Array(regions.length);
  for (let i = 0, p = 0; i < regions.length; ++i) {
    const r = regions[i];
    sizes[i] = r.length;
    data.set(r, p);
    p += r.length;
  }
  return { data, sizes };
}
function exact(w, regions, total) {
  if (w.data.length !== total || w.sizes.length !== regions.length) return false;
  for (let i = 0, p = 0; i < regions.length; ++i) {
    const r = regions[i], n = r.length;
    if (w.sizes[i] !== n) return false;
    // Compare aligned interiors in words. Region boundaries are significant.
    let j = 0;
    if (n >= 64 && ((p ^ r.byteOffset) & 3) === 0) {
      while ((p + j) & 3) { if (r[j] !== w.data[p+j]) return false; ++j; }
      const count = Math.floor((n-j) / 4);
      const a = new Uint32Array(r.buffer, r.byteOffset+j, count);
      const b = new Uint32Array(w.data.buffer, p+j, count);
      for (let k = 0; k < count; ++k) if (a[k] !== b[k]) return false;
      j += count * 4;
    }
    for (; j < n; ++j) if (r[j] !== w.data[p+j]) return false;
    p += n;
  }
  return true;
}

function stillExact(w, bytes, regions, total) {
  // A synchronous create callback could replace a list entry, not only
  // mutate the original view. Refuse to index either ambiguous case.
  if (!Array.isArray(bytes) || bytes.length !== regions.length) return false;
  try {
    for (let i = 0; i < regions.length; ++i) {
      const v = bytes[i], r = regions[i];
      if (arrayTag.call(v) !== 'Uint8Array' || bufferOf.call(v) !== r.buffer ||
          offsetOf.call(v) !== r.byteOffset || lengthOf.call(v) !== r.byteLength) return false;
    }
    return exact(w, regions, total);
  } catch { return false; }
}

// sizeBytes is the caller's backing-store estimate, not driver-reported VRAM.
// No object or byte witness is retained after its last live reference.
export function createPool(gl, { maxWitnessBytes = 128 * MiB, maxEntries = 16384,
                                maxMetadataBytes = 8 * MiB } = {}) {
  if (!gl || typeof gl.isTexture !== 'function' || typeof gl.isBuffer !== 'function')
    throw TypeError('A physical GL context with object checks is required');
  const witnessLimitBytes = budget(maxWitnessBytes, 512 * MiB);
  const entryLimit = budget(maxEntries, 65536);
  const metadataLimitBytes = budget(maxMetadataBytes, 32 * MiB);
  const buckets = new Map(), owned = new Map();
  // Advisory only. A retained same-size candidate still requires exact
  // byte and layout checks. Never hold a client, lease or upload in this index.
  const sizes = {texture:new Map(), buffer:new Map()};
  let budgetSkipped = 0;
  function mayWitness(kind, size) {
    if (!lost && (sizes[kind].has(size) || (witnessEntries < entryLimit &&
        witnessBytes + size <= witnessLimitBytes && metadataBytes < metadataLimitBytes)))
      return true;
    ++budgetSkipped;
    return false;
  }
  let busy = false, lost = false, generation = 1;
  let logicalBytes = 0, uniqueBytes = 0, peakSavedBytes = 0, activeRefs = 0;
  let hits = 0, misses = 0, bypasses = 0, failures = 0, collisions = 0, invalidations = 0;
  let witnessBytes = 0, witnessEntries = 0, peakWitnessBytes = 0, metadataBytes = 0;
  function stats() {
    return Object.freeze({ logicalBytes, uniqueBytes, savedBytes: logicalBytes - uniqueBytes,
      peakSavedBytes, activeRefs, activeObjects: owned.size, hits, misses, bypasses,
      failures, collisions, invalidations, budgetSkipped, witnessBytes, peakWitnessBytes, witnessEntries,
      witnessLimitBytes, entryLimit, metadataBytes, metadataLimitBytes, generation, lost });
  }
  function unindex(e) {
    const w = e.w;
    if (!w) return;
    const bucket = buckets.get(w.hash);
    bucket.splice(bucket.indexOf(e), 1);
    if (!bucket.length) buckets.delete(w.hash);
    witnessBytes -= w.data.length;
    metadataBytes -= w.meta;
    --witnessEntries;
    const count = sizes[e.kind].get(e.size);
    if (count === 1) sizes[e.kind].delete(e.size);
    else sizes[e.kind].set(e.size, count - 1);
    e.w = null;
  }
  function remove(e, invalid) {
    unindex(e);
    owned.delete(e.value);
    uniqueBytes -= e.size;
    logicalBytes -= e.size * e.refs;
    activeRefs -= e.refs;
    if (invalid) ++invalidations;
    e.owners.clear();
    e.refs = 0; e.destroy = null; e.replay = null; e.value = null;
  }
  // Loss is terminal for all outstanding leases. No GL calls during purge,
  // including isTexture, isBuffer and deletion of stale/recycled objects.
  function purge() {
    if (lost) return;
    lost = true;
    ++generation;
    for (const e of owned.values()) remove(e, true);
  }
  function restored() {
    if (!lost) purge();
    lost = false;
  }
  gl.canvas?.addEventListener?.('webglcontextlost', purge);
  gl.canvas?.addEventListener?.('webglcontextrestored', restored);
  // A disposed host may be restarted on a still-live physical canvas.
  // Keep purge() reversible for real loss/restoration, dispose() terminal.
  function dispose() {
    gl.canvas?.removeEventListener?.('webglcontextlost', purge);
    gl.canvas?.removeEventListener?.('webglcontextrestored', restored);
    purge();
  }
  function unavailable() {
    if (!lost && gl.isContextLost?.()) purge();
    return lost;
  }
  const valid = (kind, value) => kind === 'texture' ? gl.isTexture(value) : gl.isBuffer(value);
  function lease(entry, reused, owner) {
    // Keep owner tokens only in the active physical entry. No stale lease
    // closure can retain a departed session after release or context loss.
    const id = owner === undefined ? undefined : Symbol();
    if (id) entry.owners.set(owner, id);
    owner = undefined;
    ++entry.refs; ++activeRefs;
    logicalBytes += entry.size;
    peakSavedBytes = Math.max(peakSavedBytes, logicalBytes - uniqueBytes);
    let held = entry;
    return Object.freeze({
      get value() { return held?.value ?? null; },
      reused,
      get replayable() { return Boolean(held?.w && held.replay && !lost); },
      // The trusted upload tracker supplies a plan containing layout only.
      // Pass temporary views of our canonical witness, never a per-alt copy.
      replay(context = gl) {
        if (context !== gl) throw Error('Foreign GL replay context');
        const e = held;
        if (!e?.w || !e.replay || unavailable()) return false;
        const { data, sizes } = e.w;
        const regions = [];
        let offset = 0;
        for (const n of sizes) {
          regions.push(data.subarray(offset, offset + n));
          offset += n;
        }
        e.replay(gl, regions);
        return Boolean(held?.w && !unavailable());
      },
      // Transfer a sole physical allocation to the dispatcher before its
      // first private write. A shared lease stays intact for copy-on-write.
      takeExclusive() {
        const e = held;
        if (!e?.refs || unavailable() || e.refs !== 1) return null;
        const value = e.value;
        const live = valid(e.kind, value);
        if (unavailable() || held !== e || !e.refs || e.refs !== 1) return null;
        held = null;
        remove(e, !live);
        return live ? value : null;
      },
      release() {
        const e = held;
        held = null;
        if (!e?.refs || unavailable()) return false;
        if (id) {
          for (const [token, current] of e.owners) {
            if (current === id) { e.owners.delete(token); break; }
          }
        }
        if (e.refs > 1) {
          --e.refs; --activeRefs; logicalBytes -= e.size;
          return true;
        }
        const value = e.value, destroy = e.destroy;
        // Retire before running client code, even if the destructor throws.
        remove(e, false);
        if (!lost && valid(e.kind, value) && !unavailable()) destroy(value);
        return true;
      },
    });
  }
  function acquire(request) {
    if (busy) throw Error('Reentrant GL pool acquisition');
    busy = true;
    try {
      if (unavailable()) throw Error('GL context lost');
      const { kind, zone, key, bytes, create, destroy, owner, replay = null } = request;
      if (replay !== null && typeof replay !== 'function') throw TypeError('Invalid replay plan');
      if (kind !== 'texture' && kind !== 'buffer') throw TypeError('Unsupported GL object kind');
      if (typeof create !== 'function' || typeof destroy !== 'function')
        throw TypeError('Missing GL create or destroy callback');
      const { regions, stable, total } = inspect(bytes);
      const size = request.sizeBytes === undefined ? total : request.sizeBytes;
      if (!safe(size) || size < 0 || (total && !size) || !safe(logicalBytes + size))
        throw RangeError('Invalid GL backing size');
      const share = stable && validText(zone, 256) && validText(key, 8192) &&
        request.immutable !== false && request.shareable !== false &&
        !request.dynamic && !request.personal && !request.ui && !request.private && !request.mutable &&
        (request.scope === undefined || request.scope === 'world') && total <= witnessLimitBytes;
      let w = null;
      if (share) {
        const hash = fingerprint(kind, zone, key, regions, size);
        const candidates = buckets.get(hash);
        if (candidates) {
          for (let i = candidates.length - 1; i >= 0; --i) {
            const e = candidates[i], prior = e.w;
            if (owner !== undefined && e.owners.has(owner)) continue;
            if (e.kind !== kind || e.size !== size || !!e.replay !== !!replay || prior.zone !== zone ||
                prior.key !== key || !exact(prior, regions, total)) { ++collisions; continue; }
            if (!valid(kind, e.value)) {
              if (unavailable()) throw Error('GL context lost');
              remove(e, true);
              continue;
            }
            if (lost) throw Error('GL context lost');
            ++hits;
            return lease(e, true, owner);
          }
        }
        const meta = 2 * (zone.length + key.length) + 4 * regions.length;
        if (witnessEntries < entryLimit && witnessBytes + total <= witnessLimitBytes &&
            metadataBytes + meta <= metadataLimitBytes && (candidates?.length ?? 0) < MAX_PROBES)
          w = { hash, zone, key, meta, ...snapshot(regions, total) };
      }
      const started = generation;
      const value = create();
      if (unavailable() || generation !== started) throw Error('GL context changed during allocation');
      if (!value || owned.has(value) || !valid(kind, value) || unavailable() || generation !== started)
        throw Error('GL allocation failed, reused a live handle or belongs to another context');
      // A callback that changed or detached the upload source cannot prove
      // equality with the pre-upload witness. Keep that object private.
      if (w && !stillExact(w, request.bytes, regions, total)) w = null;
      const e = { kind, value, size, destroy, replay: w ? replay : null, w, refs: 0, owners: new Map() };
      owned.set(value, e);
      uniqueBytes += size;
      if (w) {
        let bucket = buckets.get(w.hash);
        if (!bucket) buckets.set(w.hash, bucket = []);
        bucket.push(e);
        sizes[kind].set(size, 1 + (sizes[kind].get(size) ?? 0));
        ++witnessEntries; ++misses;
        witnessBytes += total; metadataBytes += w.meta;
        peakWitnessBytes = Math.max(peakWitnessBytes, witnessBytes);
      } else ++bypasses;
      return lease(e, false, owner);
    } catch (error) {
      ++failures;
      throw error;
    } finally { busy = false; }
  }
  return Object.freeze({ acquire, stats, purge, dispose, mayWitness });
}
