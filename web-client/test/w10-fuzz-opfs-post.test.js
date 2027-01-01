import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { attachArchiveCache, importArchives } from '../public/native/opfs-import.mjs';

const WORKER_NAME = 'native-archive-import';
const LOCK_NAME = 'native-archive-import-v1';
const RANGE = 524288;
const ALLOWED_CODES = Object.freeze([
  'busy',
  'quota',
  'manifest',
  'slice',
  'integrity',
  'stalled',
  'rename',
  'failed',
]);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function makeBytes(size, seed = 1) {
  const rng = mulberry32(seed);
  const out = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i++) out[i] = Math.floor(rng() * 256);
  return out;
}

function makeRow(bytes, { idHex = 'a'.repeat(32), name = 'archive_00.tre', sha256Override } = {}) {
  return {
    id: idHex,
    name,
    bytes: bytes.length,
    sha256: sha256Override ?? sha256(bytes),
  };
}

function makeHeaders(start, end, total, overrides = {}) {
  const headers = new Headers({
    'Content-Range': `bytes ${start}-${end - 1}/${total}`,
    'Content-Length': String(end - start),
  });
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null || v === undefined) headers.delete(k);
    else headers.set(k, v);
  }
  return headers;
}

function makeStreamResponse({
  status = 206,
  headers,
  chunks = [],
  onRead,
  onCancel,
  onReleaseLock,
  getReaderImpl,
  throwOnGetReader,
  returnNullReader = false,
  withCancelOnBody = true,
  onBodyCancel,
} = {}) {
  const events = [];
  let reads = 0;
  let cancels = 0;
  let releases = 0;
  let bodyCancels = 0;
  let index = 0;

  const reader = {
    async read() {
      const idx = reads++;
      events.push(['read', idx]);
      if (onRead) return onRead({ idx, events });
      if (index >= chunks.length) return { done: true, value: undefined };
      const next = chunks[index++];
      if (next && typeof next === 'object' && Object.hasOwn(next, '__throw')) {
        throw next.__throw;
      }
      if (next && typeof next === 'object' && Object.hasOwn(next, '__raw')) {
        return next.__raw;
      }
      return { done: false, value: next };
    },
    async cancel(reason) {
      cancels++;
      events.push(['cancel', cancels]);
      if (onCancel) return onCancel(reason);
    },
    releaseLock() {
      releases++;
      events.push(['releaseLock', releases]);
      if (onReleaseLock) return onReleaseLock();
    },
  };

  const body = {
    getReader() {
      events.push(['getReader']);
      if (throwOnGetReader) throw throwOnGetReader;
      if (returnNullReader) return null;
      if (getReaderImpl) return getReaderImpl(reader);
      return reader;
    },
  };
  if (withCancelOnBody) {
    body.cancel = async reason => {
      bodyCancels++;
      events.push(['body.cancel', bodyCancels]);
      if (onBodyCancel) return onBodyCancel(reason);
    };
  }

  let arrayBufferCalls = 0;
  const response = {
    status,
    headers,
    body,
    async arrayBuffer() {
      arrayBufferCalls++;
      events.push(['arrayBuffer']);
      return new ArrayBuffer(0);
    },
  };

  return {
    response,
    events,
    stats: () => ({ reads, cancels, releases, bodyCancels, arrayBufferCalls }),
  };
}

function makeMemoryStorage({
  estimate = async () => ({ quota: 64_000_000, usage: 0 }),
  writeStep = RANGE,
  readStep = RANGE,
} = {}) {
  const files = new Map();
  const active = new Set();
  const events = [];
  const truncated = [];
  const removed = [];
  let getDirectoryCalls = 0;

  const dir = {
    async removeEntry(name) {
      assert.equal(active.has(name), false, `removeEntry while handle open on ${name}`);
      events.push(['removeEntry', name]);
      removed.push(name);
      if (!files.delete(name)) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
    },
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
      if (!files.has(name)) {
        files.set(name, Buffer.alloc(0));
        events.push(['create', name]);
      }
      return {
        async createSyncAccessHandle({ mode } = {}) {
          assert.equal(active.has(name), false, `concurrent handle open on ${name}`);
          active.add(name);
          events.push(['open', name, mode ?? 'readwrite']);
          return {
            read(out, { at }) {
              const buf = files.get(name);
              const count = Math.min(readStep, out.length, Math.max(0, buf.length - at));
              return buf.copy(out, 0, at, at + count);
            },
            write(data, { at }) {
              const cur = files.get(name);
              const slice = data.subarray(0, writeStep);
              assert.equal(at, cur.length);
              files.set(name, Buffer.concat([cur, slice]));
              return slice.length;
            },
            getSize() {
              return files.get(name).length;
            },
            truncate(n) {
              events.push(['truncate', name, n]);
              truncated.push([name, n]);
              files.set(name, files.get(name).subarray(0, n));
            },
            flush() {},
            close() {
              active.delete(name);
              events.push(['close', name]);
            },
          };
        },
        async move(target) {
          assert.equal(active.has(name), false, 'move while handle open');
          events.push(['move', name, target]);
          files.set(target, files.get(name));
          files.delete(name);
        },
      };
    },
  };

  return {
    storage: {
      estimate,
      async getDirectory() {
        getDirectoryCalls++;
        return {
          async getDirectoryHandle(name) {
            assert.equal(name, 'swg-archives');
            return dir;
          },
        };
      },
    },
    files,
    active,
    events,
    truncated,
    removed,
    getDirectoryCalls: () => getDirectoryCalls,
  };
}

function makeLockManager() {
  const held = new Set();
  const requests = [];
  const releases = [];
  return {
    held,
    requests,
    releases,
    async request(name, opts, callback) {
      requests.push({ name, opts });
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name, mode: 'exclusive' });
      } finally {
        held.delete(name);
        releases.push(name);
      }
    },
  };
}

class FakeDedicatedWorkerGlobalScope {
  static [Symbol.hasInstance](value) {
    return value === globalThis;
  }
}

let moduleSeq = 0;

async function withWorkerGlobals({
  name = WORKER_NAME,
  navigator,
  fetch,
  now = () => 0,
} = {}, fn) {
  const keys = [
    'DedicatedWorkerGlobalScope',
    'name',
    'addEventListener',
    'postMessage',
    'fetch',
    'navigator',
    'performance',
  ];
  const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const listeners = [];
  const messages = [];

  const setGlobal = (key, value) => {
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  };

  try {
    setGlobal('DedicatedWorkerGlobalScope', FakeDedicatedWorkerGlobalScope);
    setGlobal('name', name);
    setGlobal('addEventListener', (type, listener, options) => {
      listeners.push({ type, listener, options, consumed: false });
    });
    setGlobal('postMessage', msg => messages.push(msg));
    if (fetch !== undefined) setGlobal('fetch', fetch);
    if (navigator !== undefined) setGlobal('navigator', navigator);
    setGlobal('performance', { now });

    const url = new URL(`../public/native/opfs-import.mjs?w10=${++moduleSeq}`, import.meta.url);
    await import(url.href);

    const dispatchMessage = async data => {
      const entry = listeners.find(l => l.type === 'message' && !l.consumed);
      if (!entry) return false;
      if (entry.options?.once) entry.consumed = true;
      await entry.listener({ data });
      return true;
    };

    return await fn({ listeners, messages, dispatchMessage });
  } finally {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

function makeMockModule() {
  const heap = new Uint8Array(256);
  const pins = [];
  let enables = 0;
  return {
    pins,
    enables: () => enables,
    module: {
      _malloc: () => 64,
      _free: () => {},
      _swg_archive_opfs_pin: (index, addr) => {
        pins.push([index, addr]);
        return 1;
      },
      _swg_archive_opfs_enable: () => {
        enables++;
        return 1;
      },
      HEAPU8: heap,
    },
  };
}

function splitDeterministic(bytes, rng, { injectEmpty = true } = {}) {
  const chunks = [];
  let at = 0;
  while (at < bytes.length) {
    if (injectEmpty && rng() < 0.25) {
      chunks.push(new Uint8Array(0));
    }
    const maxStep = Math.min(bytes.length - at, randInt(rng, 1, 64));
    const piece = bytes.subarray(at, at + maxStep);
    // Frequently wrap in a Uint8Array view with a non-zero byteOffset.
    if (rng() < 0.5) {
      const padFront = randInt(rng, 1, 13);
      const padBack = randInt(rng, 0, 11);
      const backing = new Uint8Array(padFront + piece.length + padBack);
      backing.set(piece, padFront);
      chunks.push(backing.subarray(padFront, padFront + piece.length));
    } else {
      chunks.push(new Uint8Array(piece));
    }
    at += maxStep;
  }
  if (injectEmpty && rng() < 0.5) chunks.push(new Uint8Array(0));
  return chunks;
}

function makeFuzzedCode(rng) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./\\:\0\n ';
  const mode = randInt(rng, 0, 4);
  if (mode === 0) {
    const base = ALLOWED_CODES[randInt(rng, 0, ALLOWED_CODES.length - 1)];
    const mut = randInt(rng, 0, 3);
    if (mut === 0) return base.toUpperCase();
    if (mut === 1) return ' ' + base;
    if (mut === 2) return base + ' ';
    return base + '\0';
  }
  if (mode === 1) {
    const base = ALLOWED_CODES[randInt(rng, 0, ALLOWED_CODES.length - 1)];
    return base + '_' + String(randInt(rng, 0, 999));
  }
  if (mode === 2) {
    return '/home/user/.ssh/' + 'x'.repeat(randInt(rng, 1, 32));
  }
  const len = randInt(rng, 0, 128);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[randInt(rng, 0, alphabet.length - 1)];
  return out;
}

// ---------------------------------------------------------------------------
// 1. Streaming fetchChunk() adversarial tests
// ---------------------------------------------------------------------------

test('W10 fetchChunk: missing getReader() falls back to arrayBuffer() and checks exact/short/cap+1', async () => {
  const payload = makeBytes(96, 1001);
  const row = makeRow(payload, { idHex: '1'.repeat(32), name: 'w10_fallback.tre' });
  const key = 'v1-' + row.sha256;

  // Test body shapes lacking a callable getReader(): null, undefined, object without getReader,
  // and object where getReader is a non-function.
  const bodyFactories = [
    { label: 'body:null', make: () => ({ body: null, canceled: () => false }) },
    { label: 'body:undefined', make: () => ({ body: undefined, canceled: () => false }) },
    {
      label: 'body:{cancel}',
      make: () => {
        let canceled = false;
        return { body: { async cancel() { canceled = true; } }, canceled: () => canceled };
      },
    },
    {
      label: 'body:{getReader:"nope",cancel}',
      make: () => {
        let canceled = false;
        return { body: { getReader: 'nope', async cancel() { canceled = true; } }, canceled: () => canceled };
      },
    },
  ];

  // Exact cap succeeds for every body shape without getReader.
  for (const { label, make } of bodyFactories) {
    const store = makeMemoryStorage();
    const b = make();
    const res = {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
      body: b.body,
      async arrayBuffer() {
        return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      },
    };
    assert.equal(await importArchives([row], store.storage, async () => res), 1, label);
    assert.deepEqual(store.files.get(key), payload, label);
    assert.equal(b.canceled(), false, label);
  }

  // Cap+1 byte buffers the entire arrayBuffer before rejecting and calls body.cancel() if present.
  for (const { label, make } of bodyFactories) {
    const store = makeMemoryStorage();
    const b = make();
    const over = makeBytes(payload.length + 1, 1002);
    let buffered = 0;
    const res = {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
      body: b.body,
      async arrayBuffer() {
        buffered = over.length;
        return over.buffer.slice(over.byteOffset, over.byteOffset + over.byteLength);
      },
    };
    await assert.rejects(
      importArchives([row], store.storage, async () => res),
      /Short archive slice/,
      label,
    );
    assert.equal(buffered, payload.length + 1, label);
    assert.equal(store.files.has(key), false, label);
    if (label.includes('cancel')) assert.equal(b.canceled(), true, label);
  }

  // Short body (cap - 1) rejects and cancels body when available.
  {
    const store = makeMemoryStorage();
    let canceled = false;
    const short = payload.subarray(0, payload.length - 1);
    const res = {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
      body: { async cancel() { canceled = true; } },
      async arrayBuffer() {
        return short.buffer.slice(short.byteOffset, short.byteOffset + short.byteLength);
      },
    };
    await assert.rejects(importArchives([row], store.storage, async () => res), /Short archive slice/);
    assert.equal(canceled, true);
  }

  // Throwing body.cancel() in fallback path must not mask 'Short archive slice'.
  {
    const store = makeMemoryStorage();
    const over = makeBytes(payload.length + 5, 1003);
    const res = {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
      body: { async cancel() { throw Error('/secret/cancel/failure'); } },
      async arrayBuffer() {
        return over.buffer.slice(over.byteOffset, over.byteOffset + over.byteLength);
      },
    };
    await assert.rejects(importArchives([row], store.storage, async () => res), /^Error: Short archive slice$/);
  }
});

test('W10 fetchChunk: streaming reader exact cap vs cap+1 vs cap-1 with Mulberry32 splits and real ReadableStream', async () => {
  const rng = mulberry32(0x57415631);

  for (let trial = 0; trial < 25; trial++) {
    const size = randInt(rng, 36, 2048);
    const payload = makeBytes(size, 2000 + trial);
    const row = makeRow(payload, {
      idHex: trial.toString(16).padStart(32, '0'),
      name: `w10_fuzz_${trial}.tre`,
    });
    const key = 'v1-' + row.sha256;

    // Exact cap across randomized chunk splits, zero-byte chunks, and non-zero byteOffset subarrays.
    {
      const store = makeMemoryStorage();
      const chunks = splitDeterministic(payload, rng, { injectEmpty: true });
      const fake = makeStreamResponse({
        headers: makeHeaders(0, size, size),
        chunks,
      });
      assert.equal(await importArchives([row], store.storage, async () => fake.response), 1);
      assert.deepEqual(store.files.get(key), payload);
      const stats = fake.stats();
      assert.equal(stats.cancels, 0);
      assert.equal(stats.releases, 1);
      assert.equal(stats.arrayBufferCalls, 0);
      assert.equal(store.active.size, 0);
    }

    // Exact cap + 1 byte (either appended as extra chunk or tacked onto last chunk) cancels immediately.
    {
      const store = makeMemoryStorage();
      const overByte = new Uint8Array([0x7f]);
      const baseChunks = splitDeterministic(payload, rng, { injectEmpty: false });
      const appendExtraChunk = rng() < 0.5;
      const chunks = appendExtraChunk
        ? [...baseChunks, overByte, new Uint8Array(16)]
        : [...baseChunks.slice(0, -1), Buffer.concat([baseChunks.at(-1), overByte]), new Uint8Array(16)];
      const fake = makeStreamResponse({
        headers: makeHeaders(0, size, size),
        chunks,
      });
      await assert.rejects(
        importArchives([row], store.storage, async () => fake.response),
        /^Error: Short archive slice$/,
      );
      const stats = fake.stats();
      assert.equal(stats.cancels, 1);
      assert.equal(stats.releases, 1);
      assert.equal(stats.reads, chunks.length - 1, 'must stop reading immediately on overflow');
      assert.equal(store.files.has(key), false);
      assert.equal(store.active.size, 0);
      const cancelIdx = fake.events.findIndex(e => e[0] === 'cancel');
      const releaseIdx = fake.events.findIndex(e => e[0] === 'releaseLock');
      assert.ok(cancelIdx !== -1 && releaseIdx > cancelIdx, 'cancel must run before releaseLock');
    }

    // Cap - 1 byte cancels and releases lock.
    {
      const store = makeMemoryStorage();
      const shortChunks = splitDeterministic(payload.subarray(0, size - 1), rng, { injectEmpty: true });
      const fake = makeStreamResponse({
        headers: makeHeaders(0, size, size),
        chunks: shortChunks,
      });
      await assert.rejects(
        importArchives([row], store.storage, async () => fake.response),
        /^Error: Short archive slice$/,
      );
      const stats = fake.stats();
      assert.equal(stats.cancels, 1);
      assert.equal(stats.releases, 1);
      assert.equal(store.files.has(key), false);
    }
  }

  // Exact cap followed by trailing zero-byte chunk then done:true succeeds.
  {
    const payload = makeBytes(64, 2100);
    const row = makeRow(payload, { idHex: '2'.repeat(32), name: 'w10_trail_zero.tre' });
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(payload), new Uint8Array(0)],
    });
    assert.equal(await importArchives([row], store.storage, async () => fake.response), 1);
    assert.equal(fake.stats().cancels, 0);
    assert.equal(fake.stats().releases, 1);
  }

  // Real WHATWG ReadableStream: verify lock is released (body.locked === false) and cancel runs on cap+1.
  for (const mode of ['exact', 'overflow', 'short']) {
    const size = 128;
    const payload = makeBytes(size, 2200);
    const row = makeRow(payload, { idHex: '3'.repeat(32), name: `w10_real_stream_${mode}.tre` });
    const store = makeMemoryStorage();
    let canceled = false;
    let pulled = 0;
    const parts = mode === 'exact'
      ? [payload.subarray(0, 64), payload.subarray(64, 128)]
      : mode === 'overflow'
        ? [payload.subarray(0, 64), payload.subarray(64, 128), new Uint8Array([1]), new Uint8Array([2])]
        : [payload.subarray(0, 64), payload.subarray(64, 127)];
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled < parts.length) controller.enqueue(new Uint8Array(parts[pulled++]));
        else controller.close();
      },
      cancel() {
        canceled = true;
      },
    }, { highWaterMark: 0 });
    const res = new Response(stream, {
      status: 206,
      headers: makeHeaders(0, size, size),
    });

    if (mode === 'exact') {
      assert.equal(await importArchives([row], store.storage, async () => res), 1);
      assert.equal(canceled, false);
    } else {
      await assert.rejects(
        importArchives([row], store.storage, async () => res),
        /^Error: Short archive slice$/,
      );
      if (mode === 'overflow') {
        assert.equal(canceled, true);
        assert.equal(pulled, 3, 'real ReadableStream must cancel before pulling 4th chunk');
      } else {
        // Per WHATWG Streams spec, cancel() on an already-closed stream is a no-op.
        assert.equal(canceled, false);
      }
    }
    assert.equal(res.body.locked, false, `stream lock must be released (${mode})`);
  }

  // Multi-RANGE boundary: exact RANGE (524288) first chunk + exact tail vs tail+1.
  {
    const size = RANGE + 64;
    const payload = makeBytes(size, 2300);
    const row = makeRow(payload, { idHex: '4'.repeat(32), name: 'w10_multirange.tre' });
    const storeOk = makeMemoryStorage();
    const callsOk = [];
    assert.equal(
      await importArchives([row], storeOk.storage, async (_url, init) => {
        callsOk.push(init.headers.Range);
        const [start, endInc] = init.headers.Range.slice(6).split('-').map(Number);
        const end = endInc + 1;
        return new Response(payload.subarray(start, end), {
          status: 206,
          headers: makeHeaders(start, end, size),
        });
      }),
      1,
    );
    assert.deepEqual(callsOk, [`bytes=0-${RANGE - 1}`, `bytes=${RANGE}-${size - 1}`]);
    assert.deepEqual(storeOk.files.get('v1-' + row.sha256), payload);

    const storeBad = makeMemoryStorage();
    const second = makeStreamResponse({
      headers: makeHeaders(RANGE, size, size),
      chunks: [new Uint8Array(64), new Uint8Array([0xff])],
    });
    let callIdx = 0;
    await assert.rejects(
      importArchives([row], storeBad.storage, async () => {
        if (callIdx++ === 0) {
          return new Response(payload.subarray(0, RANGE), {
            status: 206,
            headers: makeHeaders(0, RANGE, size),
          });
        }
        return second.response;
      }),
      /^Error: Short archive slice$/,
    );
    assert.equal(second.stats().cancels, 1);
    assert.equal(second.stats().releases, 1);
    assert.equal(storeBad.files.has('v1-' + row.sha256), false);
    assert.equal(storeBad.active.size, 0);
  }
});

test('W10 fetchChunk: non-Uint8Array chunks cancel reader, release lock, and reject cleanly', async () => {
  const payload = makeBytes(64, 3001);
  const row = makeRow(payload, { idHex: '5'.repeat(32), name: 'w10_non_u8.tre' });
  const key = 'v1-' + row.sha256;

  const badChunks = [
    null,
    undefined,
    'abcd',
    42,
    true,
    {},
    { byteLength: 64 },
    new ArrayBuffer(64),
    new Int8Array(64),
    new Uint16Array(32),
    new DataView(new ArrayBuffer(64)),
    [1, 2, 3, 4],
  ];

  for (const bad of badChunks) {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(payload.subarray(0, 8)), bad, new Uint8Array(8)],
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      /^Error: Short archive slice$/,
    );
    const stats = fake.stats();
    assert.equal(stats.cancels, 1);
    assert.equal(stats.releases, 1);
    assert.equal(stats.reads, 2, 'must stop reading after non-Uint8Array chunk');
    assert.equal(store.files.has(key), false);
    const cancelIdx = fake.events.findIndex(e => e[0] === 'cancel');
    const releaseIdx = fake.events.findIndex(e => e[0] === 'releaseLock');
    assert.ok(cancelIdx < releaseIdx);
  }

  // Node Buffer is an instance of Uint8Array and must be accepted.
  {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [Buffer.from(payload)],
    });
    assert.equal(await importArchives([row], store.storage, async () => fake.response), 1);
    assert.equal(fake.stats().cancels, 0);
    assert.equal(fake.stats().releases, 1);
  }
});

test('W10 fetchChunk: throwing read(), throwing cancel(), throwing releaseLock(), and null reader behavior', async () => {
  const payload = makeBytes(64, 4001);
  const row = makeRow(payload, { idHex: '6'.repeat(32), name: 'w10_throws.tre' });
  const key = 'v1-' + row.sha256;

  // 1. Throwing reader.read() on first read and mid-stream:
  //    cancels locked reader before releaseLock, closes OPFS handle, propagates original error.
  for (const afterPartial of [false, true]) {
    const store = makeMemoryStorage();
    const readErr = Error('stream reset at /home/secret/archive.tre');
    const chunks = afterPartial
      ? [new Uint8Array(payload.subarray(0, 16)), { __throw: readErr }]
      : [{ __throw: readErr }];
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks,
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      err => err === readErr,
    );
    assert.equal(fake.stats().releases, 1);
    assert.equal(fake.stats().cancels, 1);
    assert.equal(fake.stats().bodyCancels, 0);
    assert.equal(store.active.size, 0);
    assert.equal(store.files.has(key), false);
  }

  // 2. Throwing reader.read() inside worker sanitizes host path to code:'failed'.
  {
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [{ __throw: Error('ENOENT /var/private/node/keys.pem') }],
    });
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async () => fake.response,
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage([row]);
      assert.deepEqual(messages, [{ type: 'error', code: 'failed' }]);
      assert.equal(locks.held.size, 0);
      assert.deepEqual(locks.releases, [LOCK_NAME]);
      assert.equal(fake.stats().releases, 1);
    });
  }

  // 3. Throwing reader.cancel() must be swallowed on non-Uint8Array, cap+1, and short EOF,
  //    and releaseLock() must still run.
  const cancelCases = [
    { name: 'non-u8', chunks: ['bad'] },
    { name: 'cap+1', chunks: [new Uint8Array(65)] },
    { name: 'short', chunks: [new Uint8Array(32)] },
  ];
  for (const tc of cancelCases) {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: tc.chunks,
      onCancel: async () => { throw Error(`cancel exploded (${tc.name})`); },
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      /^Error: Short archive slice$/,
      tc.name,
    );
    assert.equal(fake.stats().cancels, 1, tc.name);
    assert.equal(fake.stats().releases, 1, tc.name);
    assert.equal(store.active.size, 0, tc.name);
  }

  // 4. Throwing reader.releaseLock() must be swallowed both on success and on error.
  {
    const store = makeMemoryStorage();
    const fakeOk = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(payload)],
      onReleaseLock: () => { throw Error('release failed ok'); },
    });
    assert.equal(await importArchives([row], store.storage, async () => fakeOk.response), 1);
    assert.equal(fakeOk.stats().releases, 1);

    const store2 = makeMemoryStorage();
    const fakeErr = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(65)],
      onReleaseLock: () => { throw Error('release failed err'); },
    });
    await assert.rejects(
      importArchives([row], store2.storage, async () => fakeErr.response),
      /^Error: Short archive slice$/,
    );
    assert.equal(fakeErr.stats().cancels, 1);
    assert.equal(fakeErr.stats().releases, 1);
  }

  // 5. reader.read() resolving to null triggers TypeError destructuring, still releases lock.
  {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      onRead: async () => null,
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      TypeError,
    );
    assert.equal(fake.stats().releases, 1);
    assert.equal(store.active.size, 0);
  }

  // 6. res.body.getReader() returning null fails cleanly without crashing on releaseLock?.().
  {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      returnNullReader: true,
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      TypeError,
    );
    assert.equal(store.active.size, 0);
  }

  // 7. Throwing getReader() cancels unlocked res.body cleanly, and throwing read() cancels
  //    the locked reader via reader.cancel() (swallowing errors) before releaseLock().
  {
    const store = makeMemoryStorage();
    const getReaderErr = Error('getReader failed');
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      throwOnGetReader: getReaderErr,
      onBodyCancel: async () => { throw Error('body cancel boom'); },
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      err => err === getReaderErr,
    );
    assert.equal(fake.stats().bodyCancels, 1);
    assert.equal(fake.stats().releases, 0);
    assert.equal(store.active.size, 0);
  }
  {
    const store = makeMemoryStorage();
    const readErr = Error('mid-stream read failed');
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(payload.subarray(0, 16)), { __throw: readErr }],
      onCancel: async () => { throw Error('reader cancel boom'); },
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      err => err === readErr,
    );
    assert.equal(fake.stats().cancels, 1);
    assert.equal(fake.stats().bodyCancels, 0);
    assert.equal(fake.stats().releases, 1);
    const cancelIdx = fake.events.findIndex(e => e[0] === 'cancel');
    const releaseIdx = fake.events.findIndex(e => e[0] === 'releaseLock');
    assert.ok(cancelIdx !== -1 && releaseIdx > cancelIdx, 'reader.cancel must run before releaseLock');
    assert.equal(store.active.size, 0);
  }

  // 8. Infinite consecutive zero-byte chunks cap cleanly instead of spinning until watchdog.
  {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      onRead: async () => ({ done: false, value: new Uint8Array(0) }),
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      /^Error: Short archive slice$/,
    );
    assert.equal(fake.stats().reads, 1025);
    assert.equal(fake.stats().cancels, 1);
    assert.equal(fake.stats().releases, 1);
    assert.equal(store.active.size, 0);
    assert.equal(store.files.has(key), false);
  }
});

test('W10 fetchChunk: Content-Length absent/lying, Content-Encoding, and Range/Content-Range mismatches', async () => {
  const payload = makeBytes(64, 5001);
  const row = makeRow(payload, { idHex: '7'.repeat(32), name: 'w10_headers.tre' });

  const badResponses = [
    // Content-Length absent / empty / lying / non-canonical
    { label: 'CL absent', status: 206, overrides: { 'Content-Length': null } },
    { label: 'CL empty', status: 206, overrides: { 'Content-Length': '' } },
    { label: 'CL too small', status: 206, overrides: { 'Content-Length': '63' } },
    { label: 'CL too big', status: 206, overrides: { 'Content-Length': '65' } },
    { label: 'CL leading zero', status: 206, overrides: { 'Content-Length': '064' } },
    { label: 'CL zero', status: 206, overrides: { 'Content-Length': '0' } },
    // Content-Encoding present
    { label: 'CE gzip', status: 206, overrides: { 'Content-Encoding': 'gzip' } },
    { label: 'CE identity', status: 206, overrides: { 'Content-Encoding': 'identity' } },
    // Content-Range absent / mismatched
    { label: 'CR absent', status: 206, overrides: { 'Content-Range': null } },
    { label: 'CR wrong start', status: 206, overrides: { 'Content-Range': 'bytes 1-63/64' } },
    { label: 'CR wrong end small', status: 206, overrides: { 'Content-Range': 'bytes 0-62/64' } },
    { label: 'CR wrong end big', status: 206, overrides: { 'Content-Range': 'bytes 0-64/64' } },
    { label: 'CR wrong total big', status: 206, overrides: { 'Content-Range': 'bytes 0-63/65' } },
    { label: 'CR wrong total small', status: 206, overrides: { 'Content-Range': 'bytes 0-63/63' } },
    { label: 'CR wildcard total', status: 206, overrides: { 'Content-Range': 'bytes 0-63/*' } },
    { label: 'CR unsatisfied', status: 206, overrides: { 'Content-Range': 'bytes */64' } },
    { label: 'CR wrong unit', status: 206, overrides: { 'Content-Range': 'Bytes 0-63/64' } },
    { label: 'CR double space', status: 206, overrides: { 'Content-Range': 'bytes  0-63/64' } },
    // Status mismatches
    { label: 'status 200', status: 200, overrides: {} },
    { label: 'status 204', status: 204, overrides: {} },
    { label: 'status 416', status: 416, overrides: {} },
    { label: 'status 500', status: 500, overrides: {} },
  ];

  for (const tc of badResponses) {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      status: tc.status,
      headers: makeHeaders(0, 64, 64, tc.overrides),
      chunks: [new Uint8Array(payload)],
      onBodyCancel: async () => { throw Error('body cancel boom'); },
    });
    let seenInit;
    await assert.rejects(
      importArchives([row], store.storage, async (url, init) => {
        seenInit = { url, init };
        return fake.response;
      }),
      /^Error: Archive slice unavailable$/,
      tc.label,
    );
    assert.equal(seenInit.url, '/native/archive/' + row.id, tc.label);
    assert.equal(seenInit.init.method, 'GET', tc.label);
    assert.equal(seenInit.init.mode, 'same-origin', tc.label);
    assert.equal(seenInit.init.credentials, 'omit', tc.label);
    assert.equal(seenInit.init.cache, 'no-store', tc.label);
    assert.equal(seenInit.init.redirect, 'error', tc.label);
    assert.equal(seenInit.init.headers['X-SWG-Archive'], 'range-v1', tc.label);
    assert.equal(seenInit.init.headers.Range, 'bytes=0-63', tc.label);
    assert.equal(fake.stats().bodyCancels, 1, tc.label);
    assert.equal(fake.stats().reads, 0, tc.label);
    assert.equal(fake.stats().arrayBufferCalls, 0, tc.label);
    assert.equal(store.active.size, 0, tc.label);
  }

  // Raw untrimmed Content-Length (' 64') using a minimal headers shim since Fetch Headers trims whitespace.
  {
    const store = makeMemoryStorage();
    const rawHeaders = new Map([
      ['Content-Range', 'bytes 0-63/64'],
      ['Content-Length', ' 64'],
    ]);
    const fake = makeStreamResponse({
      status: 206,
      headers: {
        get: k => rawHeaders.get(k) ?? null,
        has: k => rawHeaders.has(k),
      },
      chunks: [new Uint8Array(payload)],
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      /^Error: Archive slice unavailable$/,
      'raw CL leading space',
    );
    assert.equal(fake.stats().bodyCancels, 1, 'raw CL leading space');
    assert.equal(fake.stats().reads, 0, 'raw CL leading space');
  }

  // Truthful headers + lying body length (too small / too big) caught by stream cap.
  for (const actualLen of [63, 65]) {
    const store = makeMemoryStorage();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 64, 64),
      chunks: [new Uint8Array(actualLen)],
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => fake.response),
      /^Error: Short archive slice$/,
    );
    assert.equal(fake.stats().cancels, 1);
    assert.equal(fake.stats().releases, 1);
  }

  // Multi-range where second slice echoes range 0's Content-Range header.
  {
    const big = makeBytes(RANGE + 64, 5002);
    const bigRow = makeRow(big, { idHex: '8'.repeat(32), name: 'w10_range2.tre' });
    const store = makeMemoryStorage();
    const second = makeStreamResponse({
      headers: makeHeaders(0, 64, big.length), // wrong start/end!
      chunks: [new Uint8Array(64)],
    });
    let idx = 0;
    await assert.rejects(
      importArchives([bigRow], store.storage, async () => {
        if (idx++ === 0) {
          return new Response(big.subarray(0, RANGE), {
            status: 206,
            headers: makeHeaders(0, RANGE, big.length),
          });
        }
        return second.response;
      }),
      /^Error: Archive slice unavailable$/,
    );
    assert.equal(second.stats().bodyCancels, 1);
    assert.equal(second.stats().reads, 0);
    assert.equal(store.files.has('v1-' + bigRow.sha256), false);
  }
});

test('W10 fetchChunk: AbortSignal mid-stream terminates worker cleanly and direct AbortError releases lock', async () => {
  const row = makeRow(makeBytes(128, 6001), { idHex: '9'.repeat(32), name: 'w10_abort.tre' });

  // Main-thread attachArchiveCache abort mid-stream for both import and fit modes.
  for (const mode of ['import', 'fit']) {
    const controller = new AbortController();
    let terminated = 0;
    let removedAbort = 0;
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.removeEventListener = (type, fn) => {
      if (type === 'abort') removedAbort++;
      return origRemove(type, fn);
    };

    class StreamingWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage() {
        queueMicrotask(() => {
          this.onmessage?.({
            data: { type: 'progress', phase: 'copy', number: 1, total: 1, at: 64, size: 128 },
          });
          // Abort mid-stream, then attempt to deliver late forged error and ready messages.
          controller.abort();
          this.onmessage?.({ data: { type: 'error', code: 'evil_leak' } });
          this.onmessage?.({ data: { type: 'ready', verified: [row.sha256] } });
        });
      }
      terminate() {
        terminated++;
      }
    }

    const mock = makeMockModule();
    let progressCalls = 0;
    await assert.rejects(
      attachArchiveCache(mock.module, [row], {
        mode,
        signal: controller.signal,
        progress: () => { progressCalls++; },
        consent: () => true,
        WorkerClass: StreamingWorker,
      }),
      /^Error: Archive copy interrupted$/,
    );
    assert.equal(progressCalls, 1, mode);
    assert.equal(terminated, 1, mode);
    assert.equal(removedAbort, 1, mode);
    assert.equal(mock.pins.length, 0, mode);
    assert.equal(mock.enables(), 0, mode);
  }

  // Direct importArchives() with request reacting to an external AbortController mid-stream:
  // note importArchives/fetchChunk do not accept a signal parameter, so caller must abort request().
  {
    const controller = new AbortController();
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    const fake = makeStreamResponse({
      headers: makeHeaders(0, 128, 128),
      async onRead({ idx }) {
        if (idx === 0) return { done: false, value: new Uint8Array(32) };
        controller.abort();
        throw Object.assign(Error('aborted /home/ds9/stream'), { name: 'AbortError' });
      },
    });
    let sawSignalOnRequest = false;
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async (_url, init) => {
        sawSignalOnRequest = Object.hasOwn(init, 'signal');
        return fake.response;
      },
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage([row]);
      assert.equal(sawSignalOnRequest, false, 'documents that fetchChunk does not forward an AbortSignal');
      assert.deepEqual(messages, [{ type: 'error', code: 'failed' }]);
      assert.equal(fake.stats().releases, 1);
      assert.equal(fake.stats().cancels, 1);
      assert.equal(fake.stats().bodyCancels, 0);
      assert.equal(store.active.size, 0);
      assert.equal(locks.held.size, 0);
    });
  }
});

// ---------------------------------------------------------------------------
// 2. Empty rows -> verified is always [] (never undefined)
// ---------------------------------------------------------------------------

test('W10 empty rows: verified is always an Array [] in fit:true and fit:false modes', async () => {
  const noDigestRow = { id: 'a'.repeat(32), name: 'nodigest.tre', bytes: 64 };
  const inputs = [
    { label: 'empty array', files: [] },
    { label: 'only rows without sha256', files: [noDigestRow] },
  ];

  for (const { label, files } of inputs) {
    for (const fit of [true, false]) {
      // Direct importArchives()
      const store = makeMemoryStorage();
      let fetchCalls = 0;
      let received;
      let callCount = 0;
      const count = await importArchives(
        files,
        store.storage,
        async () => { fetchCalls++; throw Error('unexpected fetch'); },
        () => { throw Error('unexpected progress'); },
        {
          fit,
          verified(values) {
            callCount++;
            received = values;
          },
        },
      );
      assert.equal(count, 0, `${label} fit=${fit}`);
      assert.equal(callCount, 1, `${label} fit=${fit}`);
      assert.equal(Array.isArray(received), true, `${label} fit=${fit}`);
      assert.deepEqual(received, [], `${label} fit=${fit}`);
      assert.equal(store.getDirectoryCalls(), 0, `${label} fit=${fit}`);
      assert.equal(fetchCalls, 0, `${label} fit=${fit}`);

      // Worker handler path
      const wStore = makeMemoryStorage();
      const locks = makeLockManager();
      await withWorkerGlobals({
        navigator: { storage: wStore.storage, locks },
        fetch: async () => { throw Error('unexpected worker fetch'); },
      }, async ({ messages, dispatchMessage }) => {
        await dispatchMessage(fit ? { mode: 'fit', rows: files } : files);
        assert.equal(messages.length, 1, `${label} worker fit=${fit}`);
        assert.equal(messages[0].type, 'ready', `${label} worker fit=${fit}`);
        assert.equal(Array.isArray(messages[0].verified), true, `${label} worker fit=${fit}`);
        assert.deepEqual(messages[0].verified, [], `${label} worker fit=${fit}`);
        assert.deepEqual(locks.releases, [LOCK_NAME], `${label} worker fit=${fit}`);
        assert.equal(locks.held.size, 0, `${label} worker fit=${fit}`);
      });

      // attachArchiveCache skips Worker creation when eligible(files) is empty.
      const mock = makeMockModule();
      let constructed = 0;
      class NeverWorker { constructor() { constructed++; } }
      assert.equal(
        await attachArchiveCache(mock.module, files, {
          mode: fit ? 'fit' : 'import',
          consent: () => true,
          WorkerClass: NeverWorker,
        }),
        false,
        `${label} attach fit=${fit}`,
      );
      assert.equal(constructed, 0, `${label} attach fit=${fit}`);
    }
  }

  // Fit mode when all rows fail QuotaExceededError also emits verified: [].
  {
    const row = makeRow(makeBytes(256, 7001), { idHex: 'c'.repeat(32), name: 'w10_all_quota.tre' });
    const store = makeMemoryStorage({ estimate: async () => ({ quota: 64, usage: 0 }) });
    const locks = makeLockManager();
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async () => { throw Error('should not fetch'); },
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage({ mode: 'fit', rows: [row] });
      assert.deepEqual(messages, [{ type: 'ready', verified: [] }]);
      assert.equal(Array.isArray(messages[0].verified), true);
    });
  }

  // Main-thread attachArchiveCache accepts { type: 'ready', verified: [] } in fit mode and reports selected: 0.
  {
    const row = makeRow(makeBytes(64, 7002), { idHex: 'd'.repeat(32), name: 'w10_empty_ready.tre' });
    const mock = makeMockModule();
    let selection;
    class EmptyReadyWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage() {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'ready', verified: [] } }));
      }
      terminate() {}
    }
    const ok = await attachArchiveCache(mock.module, [row], {
      mode: 'fit',
      consent: () => true,
      onSelection: s => { selection = s; },
      WorkerClass: EmptyReadyWorker,
    });
    assert.equal(ok, false);
    assert.deepEqual(selection, { eligible: 1, selected: 0 });
    assert.equal(mock.pins.length, 0);
    assert.equal(mock.enables(), 0);
  }
});

// ---------------------------------------------------------------------------
// 3. Worker error code allowlist tests
// ---------------------------------------------------------------------------

test('W10 worker error code allowlist: main thread accepts only exact allowlisted codes and leaks nothing', async () => {
  const row = makeRow(makeBytes(64, 8001), { idHex: 'e'.repeat(32), name: 'w10_err_allow.tre' });

  const runWithWorkerMsg = async data => {
    const mock = makeMockModule();
    class MsgWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage() {
        queueMicrotask(() => this.onmessage?.({ data }));
      }
      terminate() {}
    }
    let caught;
    try {
      await attachArchiveCache(mock.module, [row], {
        mode: 'import',
        consent: () => true,
        WorkerClass: MsgWorker,
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, `expected rejection for ${String(data?.code)}`);
    assert.equal(mock.pins.length, 0);
    assert.equal(mock.enables(), 0);
    return caught.message;
  };

  // Every allowlisted code is surfaced verbatim in the fixed message template.
  for (const code of ALLOWED_CODES) {
    const msg = await runWithWorkerMsg({
      type: 'error',
      code,
      message: '/home/ds9/.ssh/id_rsa',
      stack: 'Error at /srv/secret.js:42',
    });
    assert.equal(msg, `Archive copy interrupted (${code})`);
    assert.equal(msg.includes('/home/ds9'), false);
    assert.equal(msg.includes('/srv/secret'), false);
  }

  // Prototype-polluting, forged, whitespace, case-variant, oversized, and sensitive codes are rejected.
  const forgedCodes = [
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    'QUOTA',
    'Quota',
    ' quota',
    'quota ',
    'quota\0',
    'quota\n',
    'evil',
    'internal',
    'timeout',
    'abort',
    '',
    '/etc/passwd',
    'C:\\Users\\admin\\.env',
    'a'.repeat(100000),
    'quota' + ' '.repeat(10000),
    null,
    undefined,
    0,
    1,
    -1,
    NaN,
    Infinity,
    true,
    false,
    {},
    [],
    ['quota'],
    new String('quota'),
    { toString: () => 'quota' },
    { valueOf: () => 'quota' },
    Symbol('quota'),
    1n,
    () => 'quota',
  ];

  for (const bad of forgedCodes) {
    const msg = await runWithWorkerMsg({
      type: 'error',
      code: bad,
      message: '/etc/shadow',
      stack: 'secret stack',
    });
    assert.equal(msg, 'Archive copy interrupted', `forged code leaked: ${String(bad).slice(0, 64)}`);
  }

  // Deterministic Mulberry32 fuzzing over forged code strings.
  const rng = mulberry32(0x45525243);
  for (let i = 0; i < 64; i++) {
    const code = makeFuzzedCode(rng);
    const msg = await runWithWorkerMsg({ type: 'error', code });
    assert.equal(msg, 'Archive copy interrupted', `fuzzed code #${i} leaked: ${JSON.stringify(code)}`);
  }

  // Null-prototype error payload with valid code still works; forged code is dropped.
  const nullProtoOk = Object.assign(Object.create(null), { type: 'error', code: 'slice' });
  assert.equal(await runWithWorkerMsg(nullProtoOk), 'Archive copy interrupted (slice)');
  const nullProtoBad = Object.assign(Object.create(null), { type: 'error', code: '__proto__' });
  assert.equal(await runWithWorkerMsg(nullProtoBad), 'Archive copy interrupted');
});

test('W10 worker error code allowlist: worker maps internal errors to allowlisted codes and never leaks host paths', async () => {
  const payload = makeBytes(64, 9001);
  const row = makeRow(payload, { idHex: 'f'.repeat(32), name: 'w10_worker_err.tre' });

  const runWorkerError = async thrown => {
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    let posted;
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async () => { throw thrown; },
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage([row]);
      posted = messages;
      assert.equal(locks.held.size, 0);
      assert.deepEqual(locks.releases, [LOCK_NAME]);
    });
    assert.equal(posted.length, 1);
    assert.deepEqual(Object.keys(posted[0]).sort(), ['code', 'type']);
    assert.equal(posted[0].type, 'error');
    assert.ok(ALLOWED_CODES.includes(posted[0].code), `unexpected code: ${posted[0].code}`);
    return posted[0].code;
  };

  // Exact mapping checks.
  assert.equal(await runWorkerError(Object.assign(Error('/home/ds9/.ssh/id_rsa'), { name: 'QuotaExceededError' })), 'quota');
  assert.equal(await runWorkerError(Error('Archive import busy')), 'busy');
  assert.equal(await runWorkerError(Error('Bad archive list')), 'manifest');
  assert.equal(await runWorkerError(Error('Bad archive record')), 'manifest');
  assert.equal(await runWorkerError(Error('Bad archive digest')), 'manifest');
  assert.equal(await runWorkerError(Error('Archive slice unavailable')), 'slice');
  assert.equal(await runWorkerError(Error('Short archive slice')), 'slice');
  assert.equal(await runWorkerError(Error('Archive copy did not match the catalog')), 'integrity');
  assert.equal(await runWorkerError(Error('Archive copy stalled')), 'stalled');
  assert.equal(await runWorkerError(Error('Invalid partial archive length')), 'stalled');
  assert.equal(await runWorkerError(Error('Atomic archive rename unavailable')), 'rename');

  // Sensitive host-path errors, spoofed prefixes/suffixes, prototype keys, oversized strings, and non-Errors all collapse to 'failed'.
  const untrustedErrors = [
    Error('ENOENT: open /etc/shadow'),
    Error('EACCES: C:\\Windows\\System32\\config\\SAM'),
    Error('Archive slice unavailable: /var/lib/swg/secret.tre'),
    Error('Archive slice unavailable '),
    Error(' Archive slice unavailable'),
    Error('__proto__'),
    Error('toString'),
    Error('constructor'),
    Error('quota'),
    Error('manifest'),
    Error('x'.repeat(100000)),
    null,
    undefined,
    'Archive slice unavailable',
    42,
    { toString: () => '/etc/passwd' },
    Object.create(null),
  ];

  for (const err of untrustedErrors) {
    assert.equal(await runWorkerError(err), 'failed');
  }

  // An error object with throwing .name or .message getters must not escape the worker's
  // catch block; errorCode(error) collapses it to { type: 'error', code: 'failed' }.
  for (const prop of ['message', 'name']) {
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    const trickyError = {};
    Object.defineProperty(trickyError, prop, {
      get() { throw Error('/secret/getter-path'); },
    });
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async () => { throw trickyError; },
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage([row]);
      assert.deepEqual(messages, [{ type: 'error', code: 'failed' }]);
      assert.equal(locks.held.size, 0);
      assert.deepEqual(locks.releases, [LOCK_NAME]);
    });
  }
});

// ---------------------------------------------------------------------------
// 4. Hardening regressions: corrupt existing/orphan cleanup, concurrent busy
//    locks, resumed .part self-heal, zero-byte quota write, zero-copy fast path
// ---------------------------------------------------------------------------

test('W10 copyOne: corrupt existing v1-<sha> is closed and removed before checkRoom; valid existing removes orphaned .part', async () => {
  const payload = makeBytes(128, 9101);
  const row = makeRow(payload, { idHex: '1'.repeat(32), name: 'w10_corrupt_existing.tre' });
  const key = 'v1-' + row.sha256;

  // 1. Corrupt existing file occupies all quota: closing & removing it BEFORE checkRoom frees room to re-copy.
  {
    const store = makeMemoryStorage({
      estimate: async () => ({
        quota: 128,
        usage: [...store.files.values()].reduce((sum, b) => sum + b.length, 0),
      }),
    });
    store.files.set(key, makeBytes(128, 9199));
    const req = async () => new Response(payload, {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
    });
    assert.equal(await importArchives([row], store.storage, req), 1);
    assert.deepEqual(store.files.get(key), payload);
    assert.equal(store.active.size, 0);
    const closeIdx = store.events.findIndex(e => e[0] === 'close' && e[1] === key);
    const removeIdx = store.events.findIndex(e => e[0] === 'removeEntry' && e[1] === key);
    const createPartIdx = store.events.findIndex(e => e[0] === 'create' && e[1] === key + '.part');
    assert.ok(closeIdx !== -1 && removeIdx > closeIdx && createPartIdx > removeIdx);
  }

  // 2. Valid existing v1-<sha> reclaims an orphaned .part file without fetching.
  {
    const store = makeMemoryStorage();
    store.files.set(key, Buffer.from(payload));
    store.files.set(key + '.part', makeBytes(64, 9102));
    assert.equal(
      await importArchives([row], store.storage, async () => { throw Error('unexpected fetch'); }),
      1,
    );
    assert.deepEqual(store.files.get(key), payload);
    assert.equal(store.files.has(key + '.part'), false);
    assert.deepEqual(store.removed, [key + '.part']);
    assert.equal(store.active.size, 0);
  }

  // 3. Stalled read on existing v1-<sha> closes reader, evicts corrupt key, and still rejects stalled.
  {
    const files = new Map([[key, Buffer.from(payload)]]);
    const events = [];
    const active = new Set();
    const dir = {
      async getFileHandle(name) {
        if (!files.has(name)) throw Object.assign(Error('missing'), { name: 'NotFoundError' });
        return {
          async createSyncAccessHandle() {
            active.add(name);
            return {
              getSize: () => files.get(name).length,
              read: () => 0,
              async close() {
                await Promise.resolve();
                active.delete(name);
                events.push(['close', name]);
              },
            };
          },
        };
      },
      async removeEntry(name) {
        assert.equal(active.has(name), false, 'reader.close() must settle before removeEntry');
        events.push(['removeEntry', name]);
        files.delete(name);
      },
    };
    const storage = {
      estimate: async () => ({ quota: 1e6, usage: 0 }),
      getDirectory: async () => ({ getDirectoryHandle: async () => dir }),
    };
    await assert.rejects(
      importArchives([row], storage, async () => { throw Error('should not fetch'); }),
      /^Error: Archive copy stalled$/,
    );
    assert.equal(files.has(key), false);
    assert.deepEqual(events, [['close', key], ['removeEntry', key]]);
  }
});

test('W10 concurrent NoModificationAllowedError: maps to busy, preserves verified .part on move, awaits close, and skips in fit mode', async () => {
  const payloadA = makeBytes(96, 9201);
  const payloadB = makeBytes(96, 9202);
  const rowA = makeRow(payloadA, { idHex: '2'.repeat(32), name: 'w10_busy_a.tre' });
  const rowB = makeRow(payloadB, { idHex: '3'.repeat(32), name: 'w10_busy_b.tre' });
  const keyA = 'v1-' + rowA.sha256;
  const keyB = 'v1-' + rowB.sha256;

  // 1. Worker errorCode maps NoModificationAllowedError -> 'busy' without leaking paths.
  {
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: async () => {
        throw Object.assign(Error('locked /home/ds9/opfs/v1'), { name: 'NoModificationAllowedError' });
      },
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage([rowA]);
      assert.deepEqual(messages, [{ type: 'error', code: 'busy' }]);
      assert.equal(locks.held.size, 0);
    });
  }

  // 2. part.move() throwing NoModificationAllowedError preserves verified .part, awaits async writer.close(),
  //    and skips cleanly in fit mode so rowB still succeeds.
  {
    const files = new Map();
    const active = new Set();
    const removed = [];
    const events = [];
    const dir = {
      async removeEntry(name) {
        removed.push(name);
        files.delete(name);
      },
      async getFileHandle(name, { create = false } = {}) {
        if (!files.has(name) && !create) throw Object.assign(Error('missing'), { name: 'NotFoundError' });
        if (!files.has(name)) files.set(name, Buffer.alloc(0));
        return {
          async createSyncAccessHandle() {
            active.add(name);
            return {
              getSize: () => files.get(name).length,
              read(out, { at }) {
                const buf = files.get(name);
                return buf.copy(out, 0, at, Math.min(buf.length, at + out.length));
              },
              write(data, { at }) {
                const cur = files.get(name);
                files.set(name, Buffer.concat([cur.subarray(0, at), Buffer.from(data)]));
                return data.length;
              },
              truncate(n) { files.set(name, files.get(name).subarray(0, n)); },
              flush() {},
              async close() {
                await Promise.resolve();
                active.delete(name);
                events.push(['close', name]);
              },
            };
          },
          async move(target) {
            assert.equal(active.has(name), false, 'writer.close() must be awaited before move');
            events.push(['move', name, target]);
            if (target === keyA) {
              throw Object.assign(Error('target open in another tab'), { name: 'NoModificationAllowedError' });
            }
            files.set(target, files.get(name));
            files.delete(name);
          },
        };
      },
    };
    const storage = {
      estimate: async () => ({ quota: 1e6, usage: 0 }),
      getDirectory: async () => ({ getDirectoryHandle: async () => dir }),
    };
    const byId = new Map([[rowA.id, payloadA], [rowB.id, payloadB]]);
    const req = async (url, init) => {
      const id = url.slice('/native/archive/'.length);
      const buf = byId.get(id);
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      const slice = buf.subarray(Number(from), Number(to) + 1);
      return new Response(slice, {
        status: 206,
        headers: makeHeaders(Number(from), Number(to) + 1, buf.length),
      });
    };

    let verified;
    assert.equal(
      await importArchives([rowA, rowB], storage, req, undefined, { fit: true, verified: v => { verified = v; } }),
      1,
    );
    assert.deepEqual(verified, [rowB.sha256]);
    assert.deepEqual(files.get(keyA + '.part'), payloadA, 'verified .part must be preserved on NoModificationAllowedError');
    assert.equal(files.has(keyA), false);
    assert.deepEqual(files.get(keyB), payloadB);
    assert.deepEqual(removed, []);
    assert.equal(active.size, 0);
    const closeA = events.findIndex(e => e[0] === 'close' && e[1] === keyA + '.part');
    const moveA = events.findIndex(e => e[0] === 'move' && e[1] === keyA + '.part');
    assert.ok(closeA !== -1 && moveA > closeA);
  }
});

test('W10 copyOne: corrupt resumed .part retries once from 0 (and discards on second mismatch); zero-byte write checks quota', async () => {
  const payload = makeBytes(160, 9301);
  const row = makeRow(payload, { idHex: '4'.repeat(32), name: 'w10_resume_retry.tre' });
  const key = 'v1-' + row.sha256;

  // 1. Corrupt resumed .part self-heals by truncating to 0 and retrying once from offset 0.
  {
    const store = makeMemoryStorage();
    store.files.set(key + '.part', makeBytes(64, 9399)); // wrong prefix bytes
    const ranges = [];
    const req = async (_url, init) => {
      ranges.push(init.headers.Range);
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      const slice = payload.subarray(Number(from), Number(to) + 1);
      return new Response(slice, {
        status: 206,
        headers: makeHeaders(Number(from), Number(to) + 1, payload.length),
      });
    };
    assert.equal(await importArchives([row], store.storage, req), 1);
    assert.deepEqual(ranges, ['bytes=64-159', 'bytes=0-159']);
    assert.deepEqual(store.truncated, [[key + '.part', 0]]);
    assert.deepEqual(store.files.get(key), payload);
    assert.equal(store.files.has(key + '.part'), false);
    assert.equal(store.active.size, 0);
  }

  // 2. Corrupt resumed .part where retry ALSO fails verify() stops after one retry, discards .part, and throws integrity error.
  {
    const store = makeMemoryStorage();
    store.files.set(key + '.part', makeBytes(64, 9398));
    const corrupt = makeBytes(160, 9397);
    const ranges = [];
    const req = async (_url, init) => {
      ranges.push(init.headers.Range);
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      const slice = corrupt.subarray(Number(from), Number(to) + 1);
      return new Response(slice, {
        status: 206,
        headers: makeHeaders(Number(from), Number(to) + 1, corrupt.length),
      });
    };
    await assert.rejects(
      importArchives([row], store.storage, req),
      /^Error: Archive copy did not match the catalog$/,
    );
    assert.deepEqual(ranges, ['bytes=64-159', 'bytes=0-159']);
    assert.deepEqual(store.truncated, [[key + '.part', 0], [key + '.part', 0]]);
    assert.equal(store.files.has(key + '.part'), false);
    assert.deepEqual(store.removed, [key + '.part']);
    assert.equal(store.active.size, 0);
  }

  // 3. writer.write() returning 0 when quota is now exhausted converts to QuotaExceededError (skippable in fit mode).
  {
    let quota = 1000;
    const files = new Map();
    const removed = [];
    const dir = {
      async removeEntry(name) { removed.push(name); files.delete(name); },
      async getFileHandle(name, { create = false } = {}) {
        if (!files.has(name) && !create) throw Object.assign(Error('missing'), { name: 'NotFoundError' });
        if (!files.has(name)) files.set(name, Buffer.alloc(0));
        return {
          async createSyncAccessHandle() {
            return {
              getSize: () => files.get(name).length,
              read: () => 0,
              write() { quota = 0; return 0; },
              truncate(n) { files.set(name, files.get(name).subarray(0, n)); },
              flush() {},
              close() {},
            };
          },
          async move() {},
        };
      },
    };
    const storage = {
      estimate: async () => ({ quota, usage: 0 }),
      getDirectory: async () => ({ getDirectoryHandle: async () => dir }),
    };
    const req = async () => new Response(payload, {
      status: 206,
      headers: makeHeaders(0, payload.length, payload.length),
    });
    assert.equal(await importArchives([row], storage, req, undefined, { fit: true }), 0);
    assert.deepEqual(removed, [key + '.part']);
    assert.equal(files.has(key + '.part'), false);
  }
});

test('W10 fetchChunk & Sha256: zero-copy single-chunk fast path, locked ReadableStream read-throw cancel, and SHA-256 block boundaries', async () => {
  // 1. Single-chunk zero-copy fast path with exact chunk + done, and overflow rejection after exact chunk.
  {
    const payload = makeBytes(96, 9401);
    const row = makeRow(payload, { idHex: '5'.repeat(32), name: 'w10_zerocopy.tre' });
    const store = makeMemoryStorage();
    const backing = new Uint8Array(payload.length + 10);
    backing.set(payload, 5);
    const single = backing.subarray(5, 5 + payload.length);
    const fake = makeStreamResponse({
      headers: makeHeaders(0, payload.length, payload.length),
      chunks: [single],
    });
    assert.equal(await importArchives([row], store.storage, async () => fake.response), 1);
    assert.deepEqual(store.files.get('v1-' + row.sha256), payload);
    assert.equal(fake.stats().reads, 2);
    assert.equal(fake.stats().cancels, 0);
    assert.equal(fake.stats().releases, 1);

    // Exact first chunk followed by 1 extra byte must still reject and cancel.
    const storeOver = makeMemoryStorage();
    const fakeOver = makeStreamResponse({
      headers: makeHeaders(0, payload.length, payload.length),
      chunks: [new Uint8Array(payload), new Uint8Array([0x01])],
    });
    await assert.rejects(
      importArchives([row], storeOver.storage, async () => fakeOver.response),
      /^Error: Short archive slice$/,
    );
    assert.equal(fakeOver.stats().cancels, 1);
    assert.equal(fakeOver.stats().releases, 1);
  }

  // 2. Real WHATWG ReadableStream: throwing pull() triggers reader.cancel() cleanly and unlocks stream.
  {
    const payload = makeBytes(64, 9402);
    const row = makeRow(payload, { idHex: '6'.repeat(32), name: 'w10_real_cancel.tre' });
    const store = makeMemoryStorage();
    const pullErr = Error('underlying source failed');
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled++ === 0) controller.enqueue(new Uint8Array(payload.subarray(0, 16)));
        else throw pullErr;
      },
    });
    const res = new Response(stream, {
      status: 206,
      headers: makeHeaders(0, 64, 64),
    });
    await assert.rejects(
      importArchives([row], store.storage, async () => res),
      err => err === pullErr,
    );
    assert.equal(res.body.locked, false);
  }

  // 3. Unrolled Sha256.blocks() matches Node crypto across padding & multi-block boundaries.
  for (const size of [55, 56, 57, 63, 64, 65, 119, 120, 128, 129, RANGE + 56]) {
    const payload = makeBytes(size, 9500 + size);
    const row = makeRow(payload, { idHex: size.toString(16).padStart(32, '0'), name: `w10_sha_${size}.tre` });
    const store = makeMemoryStorage();
    const req = async (_url, init) => {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      const slice = payload.subarray(Number(from), Number(to) + 1);
      return new Response(slice, {
        status: 206,
        headers: makeHeaders(Number(from), Number(to) + 1, payload.length),
      });
    };
    assert.equal(await importArchives([row], store.storage, req), 1, `size=${size}`);
    assert.deepEqual(store.files.get('v1-' + row.sha256), payload, `size=${size}`);
  }
});
