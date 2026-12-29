// The page and the dedicated import worker use the same validated record
// format. No imports, handles or storage lookups run at page startup.
const RANGE = 524288;
const MAX_EMPTY_CHUNKS = 1024;
const WORKER = 'native-archive-import';
const HEX = /^[0-9a-f]{64}$/;
const NOOP = () => {};

const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);

function eligible(files) {
  if (!Array.isArray(files) || files.length > 512) throw Error('Bad archive list');
  const rows = [], sizes = new Map(), ids = new Set(), names = new Set();
  for (let index = 0; index < files.length; index++) {
    const file = own(files, index);
    if (!file || typeof file !== 'object') throw Error('Bad archive record');
    const id = own(file, 'id'), name = own(file, 'name'), bytes = own(file, 'bytes'), sha256 = own(file, 'sha256');
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) ||
        typeof name !== 'string' || !/^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/.test(name) || name.includes('..') ||
        !Number.isInteger(bytes) || bytes < 36 || bytes > 2147483647 || ids.has(id) || names.has(name))
      throw Error('Bad archive record');
    names.add(name);
    ids.add(id);
    if (sha256 === undefined) continue;
    if (typeof sha256 !== 'string' || !HEX.test(sha256) || (sizes.has(sha256) && sizes.get(sha256) !== bytes))
      throw Error('Bad archive digest');
    sizes.set(sha256, bytes);
    rows.push({ index, name, id, bytes, sha256 });
  }
  return rows;
}
// Incremental SHA-256 (FIPS 180-4).
const K = new Int32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
class Sha256 {
  constructor() { this.h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]); this.buf = new Uint8Array(64); this.n = 0; this.len = 0; this.w = new Int32Array(64); }
  blocks(b, o, limit) {
    const w = this.w, h = this.h, kTab = K;
    let h0 = h[0] | 0, h1 = h[1] | 0, h2 = h[2] | 0, h3 = h[3] | 0;
    let h4 = h[4] | 0, h5 = h[5] | 0, h6 = h[6] | 0, h7 = h[7] | 0;
    for (; o + 64 <= limit; o += 64) {
      for (let i = 0, j = o; i < 16; ++i, j += 4)
        w[i] = (b[j] << 24) | (b[j + 1] << 16) | (b[j + 2] << 8) | b[j + 3];
      for (let i = 16; i < 64; ++i) {
        const x = w[i - 15], y = w[i - 2];
        const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[i] = (((s0 + w[i - 7]) | 0) + ((s1 + w[i - 16]) | 0)) | 0;
      }
      let a = h0, b2 = h1, c = h2, d = h3, e = h4, f = h5, g = h6, k = h7, t1, t2;
      for (let i = 0; i < 64; i += 8) {
        t1 = ((((k + ((((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))))) | 0) + (g ^ (e & (f ^ g)))) | 0);
        t1 = (t1 + ((kTab[i] + w[i]) | 0)) | 0;
        t2 = (((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)))) + ((a & (b2 | c)) | (b2 & c))) | 0;
        d = (d + t1) | 0; k = (t1 + t2) | 0;
        t1 = ((((g + ((((d >>> 6) | (d << 26)) ^ ((d >>> 11) | (d << 21)) ^ ((d >>> 25) | (d << 7))))) | 0) + (f ^ (d & (e ^ f)))) | 0);
        t1 = (t1 + ((kTab[i + 1] + w[i + 1]) | 0)) | 0;
        t2 = (((((k >>> 2) | (k << 30)) ^ ((k >>> 13) | (k << 19)) ^ ((k >>> 22) | (k << 10)))) + ((k & (a | b2)) | (a & b2))) | 0;
        c = (c + t1) | 0; g = (t1 + t2) | 0;
        t1 = ((((f + ((((c >>> 6) | (c << 26)) ^ ((c >>> 11) | (c << 21)) ^ ((c >>> 25) | (c << 7))))) | 0) + (e ^ (c & (d ^ e)))) | 0);
        t1 = (t1 + ((kTab[i + 2] + w[i + 2]) | 0)) | 0;
        t2 = (((((g >>> 2) | (g << 30)) ^ ((g >>> 13) | (g << 19)) ^ ((g >>> 22) | (g << 10)))) + ((g & (k | a)) | (k & a))) | 0;
        b2 = (b2 + t1) | 0; f = (t1 + t2) | 0;
        t1 = ((((e + ((((b2 >>> 6) | (b2 << 26)) ^ ((b2 >>> 11) | (b2 << 21)) ^ ((b2 >>> 25) | (b2 << 7))))) | 0) + (d ^ (b2 & (c ^ d)))) | 0);
        t1 = (t1 + ((kTab[i + 3] + w[i + 3]) | 0)) | 0;
        t2 = (((((f >>> 2) | (f << 30)) ^ ((f >>> 13) | (f << 19)) ^ ((f >>> 22) | (f << 10)))) + ((f & (g | k)) | (g & k))) | 0;
        a = (a + t1) | 0; e = (t1 + t2) | 0;
        t1 = ((((d + ((((a >>> 6) | (a << 26)) ^ ((a >>> 11) | (a << 21)) ^ ((a >>> 25) | (a << 7))))) | 0) + (c ^ (a & (b2 ^ c)))) | 0);
        t1 = (t1 + ((kTab[i + 4] + w[i + 4]) | 0)) | 0;
        t2 = (((((e >>> 2) | (e << 30)) ^ ((e >>> 13) | (e << 19)) ^ ((e >>> 22) | (e << 10)))) + ((e & (f | g)) | (f & g))) | 0;
        k = (k + t1) | 0; d = (t1 + t2) | 0;
        t1 = ((((c + ((((k >>> 6) | (k << 26)) ^ ((k >>> 11) | (k << 21)) ^ ((k >>> 25) | (k << 7))))) | 0) + (b2 ^ (k & (a ^ b2)))) | 0);
        t1 = (t1 + ((kTab[i + 5] + w[i + 5]) | 0)) | 0;
        t2 = (((((d >>> 2) | (d << 30)) ^ ((d >>> 13) | (d << 19)) ^ ((d >>> 22) | (d << 10)))) + ((d & (e | f)) | (e & f))) | 0;
        g = (g + t1) | 0; c = (t1 + t2) | 0;
        t1 = ((((b2 + ((((g >>> 6) | (g << 26)) ^ ((g >>> 11) | (g << 21)) ^ ((g >>> 25) | (g << 7))))) | 0) + (a ^ (g & (k ^ a)))) | 0);
        t1 = (t1 + ((kTab[i + 6] + w[i + 6]) | 0)) | 0;
        t2 = (((((c >>> 2) | (c << 30)) ^ ((c >>> 13) | (c << 19)) ^ ((c >>> 22) | (c << 10)))) + ((c & (d | e)) | (d & e))) | 0;
        f = (f + t1) | 0; b2 = (t1 + t2) | 0;
        t1 = ((((a + ((((f >>> 6) | (f << 26)) ^ ((f >>> 11) | (f << 21)) ^ ((f >>> 25) | (f << 7))))) | 0) + (k ^ (f & (g ^ k)))) | 0);
        t1 = (t1 + ((kTab[i + 7] + w[i + 7]) | 0)) | 0;
        t2 = (((((b2 >>> 2) | (b2 << 30)) ^ ((b2 >>> 13) | (b2 << 19)) ^ ((b2 >>> 22) | (b2 << 10)))) + ((b2 & (c | d)) | (c & d))) | 0;
        e = (e + t1) | 0; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b2) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + k) | 0;
    }
    h[0] = h0; h[1] = h1; h[2] = h2; h[3] = h3; h[4] = h4; h[5] = h5; h[6] = h6; h[7] = h7;
    return o;
  }
  update(data, len = data.length) {
    const buf = this.buf;
    let o = 0; this.len += len;
    if (this.n) {
      const n = this.n, t = Math.min(64 - n, len);
      for (let i = 0; i < t; ++i) buf[n + i] = data[i];
      this.n = n + t; o = t;
      if (this.n === 64) { this.blocks(buf, 0, 64); this.n = 0; }
    }
    if (o + 64 <= len) o = this.blocks(data, o, len);
    if (o < len) { this.n = len - o; for (let i = 0; o < len; ++i, ++o) buf[i] = data[o]; }
    return this;
  }
  hex() {
    const bits = this.len * 8, pad = new Uint8Array(((this.n < 56) ? 56 : 120) - this.n + 8); pad[0] = 0x80;
    const dv = new DataView(pad.buffer); dv.setUint32(pad.length - 8, Math.floor(bits / 2 ** 32)); dv.setUint32(pad.length - 4, bits >>> 0);
    this.update(pad);
    return [...this.h].map(x => x.toString(16).padStart(8, '0')).join('');
  }
}


async function fetchChunk(request, row, start, end, scratch) {
  const expected = end - start;
  const res = await request('/native/archive/' + row.id, {
    method: 'GET', mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { 'X-SWG-Archive': 'range-v1', Range: `bytes=${start}-${end - 1}` },
  });
  if (res.status !== 206 || res.headers.get('Content-Range') !== `bytes ${start}-${end - 1}/${row.bytes}` ||
      res.headers.get('Content-Length') !== String(expected) || res.headers.has('Content-Encoding')) {
    try { await res.body?.cancel?.(); } catch {}
    throw Error('Archive slice unavailable');
  }
  if (typeof res.body?.getReader === 'function') {
    let reader;
    try {
      reader = res.body.getReader();
    } catch (error) {
      try { await res.body?.cancel?.(); } catch {}
      throw error;
    }
    let chunk = null, first = null, offset = 0, empty = 0;
    try {
      for (;;) {
        let step;
        try {
          step = await reader.read();
        } catch (error) {
          try { await reader.cancel?.(); } catch {}
          throw error;
        }
        const { done, value } = step;
        if (done) break;
        if (!(value instanceof Uint8Array)) {
          try { await reader.cancel?.(); } catch {}
          throw Error('Short archive slice');
        }
        if (value.byteLength === 0) {
          if (++empty > MAX_EMPTY_CHUNKS) {
            try { await reader.cancel?.(); } catch {}
            throw Error('Short archive slice');
          }
          continue;
        }
        empty = 0;
        if (offset + value.byteLength > expected) {
          try { await reader.cancel?.(); } catch {}
          throw Error('Short archive slice');
        }
        if (offset === 0 && value.byteLength === expected) {
          first = value;
          offset = expected;
          continue;
        }
        if (!chunk) {
          chunk = scratch && scratch.length >= expected ? (expected === scratch.length ? scratch : scratch.subarray(0, expected)) : new Uint8Array(expected);
        }
        chunk.set(value, offset);
        offset += value.byteLength;
      }
      if (offset !== expected) {
        try { await reader.cancel?.(); } catch {}
        throw Error('Short archive slice');
      }
      return first ?? chunk;
    } finally {
      try { reader.releaseLock?.(); } catch {}
    }
  }
  const chunk = new Uint8Array(await res.arrayBuffer());
  if (chunk.length !== expected) {
    try { await res.body?.cancel?.(); } catch {}
    throw Error('Short archive slice');
  }
  return chunk;
}

function checkCount(n, length) {
  if (!Number.isInteger(n) || n < 1 || n > length) throw Error('Archive copy stalled');
  return n;
}

// Verify the persisted bytes, including any prefix from an interrupted import.
// No two-gigabyte ArrayBuffer, and no trust in a write completing in one call.
function verify(handle, row, report, scratch) {
  if (handle.getSize() !== row.bytes) return false;
  const digest = new Sha256();
  const minLen = Math.min(RANGE, row.bytes);
  const buf = scratch && scratch.length >= minLen ? scratch : new Uint8Array(minLen);
  for (let at = 0; at < row.bytes;) {
    const rem = row.bytes - at;
    const bytes = rem < buf.length ? buf.subarray(0, rem) : buf;
    const n = checkCount(handle.read(bytes, { at }), bytes.length);
    digest.update(bytes, n);
    at += n;
    report('verify', at);
  }
  return handle.getSize() === row.bytes && digest.hex() === row.sha256;
}

const noSpace = () => Object.assign(Error('Insufficient browser storage'), { name: 'QuotaExceededError' });

async function copyOne(dir, storage, request, row, report, scratch) {
  const key = 'v1-' + row.sha256;
  let existing;
  try { existing = await dir.getFileHandle(key); }
  catch (error) { if (error?.name !== 'NotFoundError') throw error; }
  if (existing) {
    const reader = await existing.createSyncAccessHandle({ mode: 'read-only' });
    let failed = false;
    let validExisting = false;
    let removeExisting = false;
    try {
      validExisting = verify(reader, row, report, scratch);
      if (!validExisting) removeExisting = true;
    } catch (error) {
      failed = true;
      if (error?.message === 'Archive copy stalled') removeExisting = true;
      throw error;
    } finally {
      try { await reader.close?.(); } catch (closeError) { if (!failed) throw closeError; }
      if (removeExisting) {
        try { await dir.removeEntry?.(key); } catch {}
      }
    }
    if (validExisting) {
      try { await dir.removeEntry?.(key + '.part'); } catch {}
      return;
    }
  }

  const checkRoom = async remaining => {
    if (!remaining || typeof storage.estimate !== 'function') return;
    const est = await storage.estimate();
    if (!est || typeof est !== 'object') return;
    const { quota, usage } = est;
    if (typeof quota === 'bigint') {
      if (usage === Infinity) throw noSpace();
      const used = typeof usage === 'bigint' ? (usage > 0n ? usage : 0n)
        : (Number.isFinite(usage) && usage > 0 ? BigInt(Math.ceil(usage)) : 0n);
      if (quota - used < BigInt(remaining)) throw noSpace();
      return;
    }
    if (quota === -Infinity) throw noSpace();
    if (Number.isFinite(quota)) {
      if (usage === Infinity) throw noSpace();
      if (typeof usage === 'bigint') {
        const used = usage > 0n ? usage : 0n;
        if (BigInt(Math.floor(quota)) - used < BigInt(remaining)) throw noSpace();
        return;
      }
      const used = Number.isFinite(usage) && usage > 0 ? usage : 0;
      if (quota - used < remaining) throw noSpace();
    }
  };
  let part;
  let createdPart = false;
  try { part = await dir.getFileHandle(key + '.part'); }
  catch (error) {
    if (error?.name !== 'NotFoundError') throw error;
    // Don't create empty partials for entries that cannot fit.
    await checkRoom(row.bytes);
    part = await dir.getFileHandle(key + '.part', { create: true });
    createdPart = true;
  }
  if (typeof part.move !== 'function') {
    if (createdPart) {
      try { await dir.removeEntry?.(key + '.part'); } catch {}
    }
    throw Error('Atomic archive rename unavailable');
  }
  let writer;
  try {
    writer = await part.createSyncAccessHandle();
  } catch (error) {
    if (createdPart) {
      try { await dir.removeEntry?.(key + '.part'); } catch {}
    }
    throw error;
  }
  let discardPart = false;
  let failed = false;
  try {
    try {
      let at = writer.getSize();
      if (!Number.isSafeInteger(at) || at < 0) throw Error('Invalid partial archive length');
      if (at > row.bytes) {
        writer.truncate(0);
        at = 0;
      }
      let resumed = !createdPart && at > 0;
      let retried = false;
      if (!createdPart || at !== 0) await checkRoom(row.bytes - at);
      for (;;) {
        while (at < row.bytes) {
          const chunk = await fetchChunk(request, row, at, Math.min(at + RANGE, row.bytes), scratch);
          for (let used = 0; used < chunk.length;) {
            let n;
            try {
              const view = used === 0 ? chunk : chunk.subarray(used);
              const written = writer.write(view, { at });
              if (written === 0) await checkRoom(view.length);
              n = checkCount(written, view.length);
            } catch (writeError) {
              if (writeError?.name !== 'InvalidStateError') {
                discardPart = true;
                try { writer.truncate(0); } catch {}
              }
              throw writeError;
            }
            at += n;
            used += n;
          }
          report('copy', at);
        }
        writer.flush();
        if (verify(writer, row, report, scratch)) break;
        writer.truncate(0);
        if (resumed) {
          let hasRoom = true;
          try { await checkRoom(row.bytes); } catch (roomError) {
            if (roomError?.name === 'QuotaExceededError') hasRoom = false;
            else throw roomError;
          }
          if (hasRoom) {
            resumed = false;
            retried = true;
            at = 0;
            continue;
          }
        }
        if (retried) discardPart = true;
        throw Error('Archive copy did not match the catalog');
      }
    } catch (error) {
      failed = true;
      if (!discardPart && error?.name === 'QuotaExceededError') {
        discardPart = true;
        try { writer.truncate(0); } catch {}
      }
      throw error;
    } finally {
      try { await writer.close?.(); } catch (closeError) { if (!failed) throw closeError; }
    }
  } finally {
    if (discardPart) {
      try { await dir.removeEntry?.(key + '.part'); } catch {}
    }
  }
  try {
    await part.move(key);
  } catch (moveError) {
    if (moveError?.name !== 'NoModificationAllowedError') {
      try { await dir.removeEntry?.(key + '.part'); } catch {}
    }
    throw moveError;
  }
}

// Only the optional fit mode may skip storage failures. A changed selection,
// an invalid response or an integrity error still stops the entire import.
export async function importArchives(files, storage, request, progress = NOOP, { fit = false, verified } = {}) {
  const rows = eligible(files);
  if (!rows.length) {
    verified?.([]);
    return 0;
  }
  const root = await storage.getDirectory();
  const dir = await root.getDirectoryHandle('swg-archives', { create: true });
  const seen = new Set();
  const unique = rows.filter(r => !seen.has(r.sha256) && seen.add(r.sha256));
  let maxBytes = 0;
  for (const row of unique) if (row.bytes > maxBytes) maxBytes = row.bytes;
  const scratch = unique.length ? new Uint8Array(Math.min(RANGE, maxBytes)) : null;
  const ready = [];
  for (const [i, row] of unique.entries()) {
    try {
      const report = progress === NOOP ? NOOP : (phase, at) =>
        progress({ phase, number: i + 1, total: unique.length, at, size: row.bytes });
      await copyOne(dir, storage, request, row, report, scratch);
    } catch (error) {
      if (fit !== true || (error?.name !== 'QuotaExceededError' && error?.name !== 'NoModificationAllowedError')) throw error;
      continue;
    }
    ready.push(row.sha256);
  }
  verified?.(ready.slice());
  return ready.length;
}

const ERROR_CODES = new Set(['busy', 'quota', 'manifest', 'slice', 'integrity', 'stalled', 'rename', 'failed']);
function errorCode(error) {
  try {
    if (error?.name === 'QuotaExceededError') return 'quota';
    if (error?.name === 'NoModificationAllowedError') return 'busy';
    switch (error?.message) {
      case 'Archive import busy': return 'busy';
      case 'Bad archive list':
      case 'Bad archive record':
      case 'Bad archive digest': return 'manifest';
      case 'Archive slice unavailable':
      case 'Short archive slice': return 'slice';
      case 'Archive copy did not match the catalog': return 'integrity';
      case 'Archive copy stalled':
      case 'Invalid partial archive length': return 'stalled';
      case 'Atomic archive rename unavailable': return 'rename';
      default: return 'failed';
    }
  } catch {
    return 'failed';
  }
}

if (typeof DedicatedWorkerGlobalScope === 'function' && globalThis instanceof DedicatedWorkerGlobalScope &&
    globalThis.name === WORKER) {
  globalThis.addEventListener('message', async ({ data }) => {
    let last = -Infinity;
    const progress = info => {
      const now = performance.now();
      if (now - last < 250 && info.at !== info.size) return;
      last = now;
      globalThis.postMessage({ type: 'progress', ...info });
    };
    try {
      const fit = data?.mode === 'fit';
      let verified;
      const copy = () => importArchives(fit ? data.rows : data, navigator.storage,
        globalThis.fetch.bind(globalThis), progress, { fit, verified: values => { verified = values; } });
      // Keep a second tab from reopening a closed part before publication.
      await navigator.locks.request('native-archive-import-v1', { ifAvailable: true }, async lock => {
        if (!lock) throw Error('Archive import busy');
        await copy();
      });
      globalThis.postMessage({ type: 'ready', verified });
    } catch (error) {
      globalThis.postMessage({ type: 'error', code: errorCode(error) });
    }
  }, { once: true });
}

function importInWorker(rows, signal, progress, WorkerClass, fit) {
  return new Promise((resolve, reject) => {
    const worker = new WorkerClass(import.meta.url, { type: 'module', name: WORKER });
    let timer, settled = false;
    const finish = (ok, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { signal?.removeEventListener('abort', fail); } catch {}
      try { worker.terminate(); } catch {}
      if (ok) resolve(ok);
      else reject(Error(code ? `Archive copy interrupted (${code})` : 'Archive copy interrupted'));
    };
    const fail = code => finish(false, ERROR_CODES.has(code) ? code : undefined);
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 60000);
    };
    try {
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => {
        if (settled) return;
        if (data?.type === 'error') return fail(data.code);
        if (data?.type === 'ready') {
          if (!fit) return finish(rows);
          const hashes = data.verified;
          if (!Array.isArray(hashes) || hashes.length > rows.length) return fail();
          const expected = new Set(rows.map(row => row.sha256));
          const active = new Set(hashes);
          if (active.size !== hashes.length || [...active].some(hash => !expected.has(hash))) return fail();
          return finish(rows.filter(row => active.has(row.sha256)));
        }
        if (data?.type !== 'progress' || !['copy', 'verify'].includes(data.phase) ||
            ![data.number, data.total, data.at, data.size].every(Number.isSafeInteger) ||
            data.number < 1 || data.number > data.total || data.total > rows.length ||
            data.at < 1 || data.at > data.size || data.size > 2147483647) return fail();
        watch();
        try { progress?.(data); } catch { fail(); }
      };
      signal?.addEventListener('abort', fail, { once: true });
      if (signal?.aborted) return fail();
      watch();
      worker.postMessage(fit ? { mode: 'fit', rows } : rows);
    } catch { fail(); }
  });
}

// Called after _swg_archive_seal. The engine copies the hex strings in
// catalog order, skipping unpinned rows. Never remap a mount by priority.
const hasReaderExports = m =>
  typeof m?._malloc === 'function' && typeof m?._free === 'function' &&
  typeof m?._swg_archive_opfs_pin === 'function' && typeof m?._swg_archive_opfs_enable === 'function';

function enableReader(m, rows) {
  if (!hasReaderExports(m)) return false;
  const encoder = new TextEncoder();
  const staging = new Uint8Array(65);
  const p = m._malloc(65);
  if (!p) return false;
  try {
    if (typeof p !== 'number' && typeof p !== 'bigint') return false;
    const base = Number(p);
    if (!Number.isSafeInteger(base) || base < 1 || base > Number.MAX_SAFE_INTEGER - 65) return false;
    // Emscripten may wrap malloc/free as Number pointers but leave pin's
    // i64 argument unwrapped. Keep the original value for free.
    const address = BigInt(base);
    for (const row of rows) {
      const heap = m.HEAPU8;
      if (!(heap?.byteLength >= base + 65)) return false;
      encoder.encodeInto(row.sha256, staging);
      staging[64] = 0;
      heap.set(staging, base);
      if (m._swg_archive_opfs_pin(row.index, address) !== 1) return false;
    }
  } finally {
    m._free(p);
  }
  return m._swg_archive_opfs_enable() === 1;
}

// A true result means the reader was started. Individual missing or evicted
// copies still fall back to the existing local Range adapter inside the VFS.
export async function attachArchiveCache(m, files, {
  mode, signal, progress, beforeEnable, consent, onSelection, WorkerClass = globalThis.Worker,
} = {}) {
  if ((mode !== '1' && mode !== 'import' && mode !== 'fit') || signal?.aborted || !hasReaderExports(m))
    return false;
  const rows = eligible(files);
  if (!rows.length) return false;
  let selected = rows;
  if (mode === 'import' || mode === 'fit') {
    const sizes = new Map(rows.map(r => [r.sha256, r.bytes]));
    const bytes = [...sizes.values()].reduce((sum, n) => sum + n, 0);
    if (!WorkerClass || consent?.(bytes) !== true) return false;
    selected = await importInWorker(rows, signal, progress, WorkerClass, mode === 'fit');
  }
  if (signal?.aborted) return false;
  await beforeEnable?.();
  if (signal?.aborted) return false;
  const enabled = selected.length > 0 && enableReader(m, selected);
  onSelection?.({ eligible: rows.length, selected: enabled ? selected.length : 0 });
  return enabled;
}
