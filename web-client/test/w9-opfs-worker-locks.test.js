import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { attachArchiveCache, importArchives } from '../public/native/opfs-import.mjs';

const WORKER_NAME = 'native-archive-import';
const LOCK_NAME = 'native-archive-import-v1';
const RANGE = 524288;
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeBytes(size, seed = 1) {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) out[i] = (seed * 37 + i * 17 + (i >> 8)) & 0xff;
  return out;
}

function makeRow(bytes, { idSeed = 'a', name = 'archive_00.tre', sha256Override } = {}) {
  return {
    id: idSeed.repeat(32),
    name,
    bytes: bytes.length,
    sha256: sha256Override ?? sha256(bytes),
  };
}

function makeRangeFetch(sourcesById, { onFetch, expectedThis } = {}) {
  const calls = [];
  const fetchFn = async function (url, init) {
    if (expectedThis !== undefined) {
      assert.equal(this, expectedThis, 'worker fetch must stay bound to globalThis');
    }
    const id = url.replace('/native/archive/', '');
    const range = init.headers.Range;
    calls.push({ url, id, range, init });
    if (onFetch) {
      const override = await onFetch({ url, id, range, init, callIndex: calls.length - 1 });
      if (override !== undefined) return override;
    }
    const bytes = sourcesById.get(id);
    assert.ok(bytes, `unexpected archive id: ${id}`);
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    assert.ok(match, `invalid Range header: ${range}`);
    const from = Number(match[1]);
    const to = Number(match[2]);
    const slice = bytes.subarray(from, to + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${from}-${to}/${bytes.length}`,
      },
    });
  };
  return { calls, fetchFn };
}

function makeMemoryStorage({
  estimate = async () => ({ quota: 16_000_000, usage: 0 }),
  onWrite,
  onRead,
  onClose,
  writeStep = RANGE,
  readStep = RANGE,
} = {}) {
  const files = new Map();
  const active = new Set();
  const truncated = [];
  const removed = [];
  const events = [];
  let getDirectoryCalls = 0;

  const dir = {
    async removeEntry(name) {
      assert.equal(active.has(name), false, `removeEntry called while handle open on ${name}`);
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
          assert.equal(active.has(name), false, `concurrent handle opened on ${name}`);
          active.add(name);
          events.push(['open', name, mode ?? 'readwrite']);
          return {
            read(out, { at }) {
              if (onRead) return onRead({ name, mode, out, at, files });
              const buf = files.get(name);
              const count = Math.min(readStep, out.length, Math.max(0, buf.length - at));
              return buf.copy(out, 0, at, at + count);
            },
            write(data, { at }) {
              const cur = files.get(name);
              if (onWrite) {
                const res = onWrite({ name, data, at, cur, files });
                if (res !== undefined) return res;
              }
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
              if (onClose) return onClose({ name, mode });
            },
          };
        },
        async move(target) {
          assert.equal(active.has(name), false, 'move called while handle still open');
          events.push(['move', name, target]);
          files.set(target, files.get(name));
          files.delete(name);
        },
      };
    },
  };

  const storage = {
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
  };

  return {
    storage,
    files,
    active,
    truncated,
    removed,
    events,
    getDirectoryCalls: () => getDirectoryCalls,
  };
}

function makeLockManager() {
  const held = new Set();
  const requests = [];
  const releases = [];
  const locks = {
    held,
    requests,
    releases,
    async request(name, opts, callback) {
      requests.push({ name, opts });
      if (held.has(name)) {
        return callback(null);
      }
      held.add(name);
      const token = { name, mode: 'exclusive' };
      try {
        return await callback(token);
      } finally {
        held.delete(name);
        releases.push(name);
      }
    },
  };
  return locks;
}

class FakeDedicatedWorkerGlobalScope {
  static [Symbol.hasInstance](value) {
    return value === globalThis;
  }
}

let moduleSeq = 0;

async function withWorkerGlobals({
  DedicatedWorkerGlobalScope,
  name = WORKER_NAME,
  navigator,
  fetch,
  now = () => 0,
} = {}, fn) {
  const scopeCtor = arguments[0] && Object.hasOwn(arguments[0], 'DedicatedWorkerGlobalScope')
    ? DedicatedWorkerGlobalScope
    : FakeDedicatedWorkerGlobalScope;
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

  const addEventListener = (type, listener, options) => {
    listeners.push({ type, listener, options, consumed: false });
  };
  const postMessage = msg => {
    messages.push(msg);
  };
  const dispatchMessage = async data => {
    const entry = listeners.find(l => l.type === 'message' && !l.consumed);
    if (!entry) return false;
    if (entry.options?.once) entry.consumed = true;
    await entry.listener({ data });
    return true;
  };

  try {
    setGlobal('DedicatedWorkerGlobalScope', scopeCtor);
    setGlobal('name', name);
    setGlobal('addEventListener', addEventListener);
    setGlobal('postMessage', postMessage);
    if (fetch !== undefined) setGlobal('fetch', fetch);
    if (navigator !== undefined) setGlobal('navigator', navigator);
    setGlobal('performance', { now });

    const url = new URL(`../public/native/opfs-import.mjs?w9=${++moduleSeq}`, import.meta.url);
    await import(url.href);
    return await fn({ listeners, messages, dispatchMessage });
  } finally {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

test('W9 worker guard: registers message listener only inside matching DedicatedWorkerGlobalScope', async () => {
  await withWorkerGlobals({ DedicatedWorkerGlobalScope: undefined }, ({ listeners }) => {
    assert.equal(listeners.length, 0);
  });

  class NonMatchingScope {
    static [Symbol.hasInstance]() {
      return false;
    }
  }
  await withWorkerGlobals({ DedicatedWorkerGlobalScope: NonMatchingScope }, ({ listeners }) => {
    assert.equal(listeners.length, 0);
  });

  await withWorkerGlobals({ name: 'other-worker' }, ({ listeners }) => {
    assert.equal(listeners.length, 0);
  });

  await withWorkerGlobals({}, ({ listeners }) => {
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0].type, 'message');
    assert.deepEqual(listeners[0].options, { once: true });
  });
});

test('W9 worker handler: imports archive, binds fetch, emits ready, and ignores subsequent messages', async () => {
  const payload = makeBytes(1024, 3);
  const row = makeRow(payload, { idSeed: '1', name: 'w9_worker.tre' });
  const store = makeMemoryStorage();
  const locks = makeLockManager();
  const { calls, fetchFn } = makeRangeFetch(new Map([[row.id, payload]]), {
    expectedThis: globalThis,
  });

  let tick = 0;
  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now: () => tick,
  }, async ({ messages, dispatchMessage }) => {
    assert.equal(await dispatchMessage([row]), true);
    assert.equal(await dispatchMessage({ type: 'abort' }), false);

    assert.deepEqual(locks.requests, [{ name: LOCK_NAME, opts: { ifAvailable: true } }]);
    assert.deepEqual(locks.releases, [LOCK_NAME]);
    assert.equal(locks.held.size, 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(store.files.get('v1-' + row.sha256), payload);
    assert.equal(messages.at(-1).type, 'ready');
    assert.deepEqual(messages.at(-1).verified, [row.sha256]);
    assert.ok(messages.some(m => m.type === 'progress' && m.phase === 'copy' && m.at === payload.length));
    assert.ok(messages.some(m => m.type === 'progress' && m.phase === 'verify' && m.at === payload.length));
    tick = 1;
  });
});

test('W9 worker handler: fit mode skips QuotaExceededError and reports only verified archives', async () => {
  const okBytes = makeBytes(128, 5);
  const bigBytes = makeBytes(4096, 7);
  const okRow = makeRow(okBytes, { idSeed: '2', name: 'w9_ok.tre' });
  const bigRow = makeRow(bigBytes, { idSeed: '3', name: 'w9_big.tre' });
  const store = makeMemoryStorage({
    estimate: async () => ({ quota: 1024, usage: 0 }),
  });
  const locks = makeLockManager();
  const { fetchFn } = makeRangeFetch(new Map([
    [okRow.id, okBytes],
    [bigRow.id, bigBytes],
  ]));

  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage({ mode: 'fit', rows: [bigRow, okRow] });
    assert.deepEqual(locks.releases, [LOCK_NAME]);
    assert.equal(store.files.has('v1-' + bigRow.sha256), false);
    assert.equal(store.files.has('v1-' + bigRow.sha256 + '.part'), false);
    assert.deepEqual(store.files.get('v1-' + okRow.sha256), okBytes);
    assert.deepEqual(messages.at(-1), { type: 'ready', verified: [okRow.sha256] });
  });
});

test('W9 worker handler bug check: empty rows in fit mode posts ready with verified undefined', async () => {
  const store = makeMemoryStorage();
  const locks = makeLockManager();
  const { fetchFn } = makeRangeFetch(new Map());

  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage({ mode: 'fit', rows: [] });
    assert.deepEqual(messages, [{ type: 'ready', verified: [] }]);
    assert.deepEqual(locks.releases, [LOCK_NAME]);
  });

  // Confirm attachArchiveCache rejects that exact payload shape in fit mode.
  class FakeWorker {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    postMessage() {
      queueMicrotask(() => this.onmessage?.({ data: { type: 'ready', verified: undefined } }));
    }
    terminate() {}
  }
  const m = {
    _malloc: () => 64,
    _free: () => {},
    _swg_archive_opfs_pin: () => 1,
    _swg_archive_opfs_enable: () => 1,
    HEAPU8: new Uint8Array(256),
  };
  const row = makeRow(makeBytes(64, 9), { idSeed: '4', name: 'w9_fit_check.tre' });
  await assert.rejects(
    attachArchiveCache(m, [row], { mode: 'fit', consent: () => true, WorkerClass: FakeWorker }),
    /Archive copy interrupted/,
  );
});

test('W9 worker handler: invalid payloads, abort message, and missing navigator.locks emit error and release lock', async () => {
  const badPayloads = [
    null,
    undefined,
    'not-an-array',
    {},
    { mode: 'fit' },
    { type: 'abort' },
    { type: 'cancel' },
    [{ id: 'bad', name: 'ok.tre', bytes: 64, sha256: 'a'.repeat(64) }],
    [{ id: 'a'.repeat(32), name: '../evil.tre', bytes: 64, sha256: 'a'.repeat(64) }],
    [{ id: 'a'.repeat(32), name: 'ok.tre', bytes: 10, sha256: 'a'.repeat(64) }],
  ];

  for (const payload of badPayloads) {
    const store = makeMemoryStorage();
    const locks = makeLockManager();
    const { fetchFn, calls } = makeRangeFetch(new Map());
    await withWorkerGlobals({
      navigator: { storage: store.storage, locks },
      fetch: fetchFn,
      now: () => 0,
    }, async ({ messages, dispatchMessage }) => {
      await dispatchMessage(payload);
      assert.deepEqual(messages, [{ type: 'error', code: 'manifest' }]);
      assert.equal(calls.length, 0);
      assert.equal(store.getDirectoryCalls(), 0);
      assert.equal(locks.held.size, 0);
      assert.deepEqual(locks.releases, [LOCK_NAME]);
    });
  }

  // Missing navigator.locks also emits { type: 'error' }.
  const store = makeMemoryStorage();
  const { fetchFn } = makeRangeFetch(new Map());
  await withWorkerGlobals({
    navigator: { storage: store.storage },
    fetch: fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([]);
    assert.deepEqual(messages, [{ type: 'error', code: 'failed' }]);
  });
});

test('W9 worker locks: busy-tab (lock === null) rejects immediately and releases lock on fetch error', async () => {
  const payload = makeBytes(128, 11);
  const row = makeRow(payload, { idSeed: '5', name: 'w9_lock.tre' });
  const store = makeMemoryStorage();
  const locks = makeLockManager();
  locks.held.add(LOCK_NAME);

  const { fetchFn, calls } = makeRangeFetch(new Map([[row.id, payload]]));
  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([row]);
    assert.deepEqual(messages, [{ type: 'error', code: 'busy' }]);
    assert.equal(calls.length, 0);
    assert.equal(store.getDirectoryCalls(), 0);
    assert.deepEqual(locks.requests, [{ name: LOCK_NAME, opts: { ifAvailable: true } }]);
    assert.equal(locks.releases.length, 0);
    assert.equal(locks.held.has(LOCK_NAME), true);
  });

  // Once the first tab releases, a failing fetch must still release the lock cleanly.
  locks.held.clear();
  const failingFetch = makeRangeFetch(new Map([[row.id, payload]]), {
    onFetch: async () => { throw new Error('network reset'); },
  });
  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: failingFetch.fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([row]);
    assert.deepEqual(messages, [{ type: 'error', code: 'failed' }]);
    assert.equal(locks.held.size, 0);
    assert.deepEqual(locks.releases, [LOCK_NAME]);
  });

  // Subsequent tab can now acquire the lock and finish successfully.
  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now: () => 0,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([row]);
    assert.equal(messages.at(-1).type, 'ready');
    assert.deepEqual(messages.at(-1).verified, [row.sha256]);
    assert.equal(locks.held.size, 0);
    assert.deepEqual(locks.releases, [LOCK_NAME, LOCK_NAME]);
  });
});

test('W9 worker locks: AbortSignal terminates worker cleanly on main thread', async () => {
  const controller = new AbortController();
  let terminated = 0;
  let removedAbort = 0;
  const origAdd = controller.signal.addEventListener.bind(controller.signal);
  const origRemove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = (type, fn, opts) => origAdd(type, fn, opts);
  controller.signal.removeEventListener = (type, fn) => {
    if (type === 'abort') removedAbort++;
    return origRemove(type, fn);
  };

  class PendingWorker {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    postMessage() {
      queueMicrotask(() => controller.abort());
    }
    terminate() {
      terminated++;
    }
  }

  const m = {
    _malloc: () => 64,
    _free: () => {},
    _swg_archive_opfs_pin: () => 1,
    _swg_archive_opfs_enable: () => 1,
    HEAPU8: new Uint8Array(256),
  };
  const row = makeRow(makeBytes(64, 13), { idSeed: '6', name: 'w9_abort.tre' });
  await assert.rejects(
    attachArchiveCache(m, [row], {
      mode: 'import',
      signal: controller.signal,
      consent: () => true,
      WorkerClass: PendingWorker,
    }),
    /Archive copy interrupted/,
  );
  assert.equal(terminated, 1);
  assert.equal(removedAbort, 1);

  // Pre-aborted signal never constructs a Worker.
  let constructed = 0;
  class NeverWorker { constructor() { constructed++; } }
  assert.equal(
    await attachArchiveCache(m, [row], {
      mode: 'import',
      signal: controller.signal,
      consent: () => true,
      WorkerClass: NeverWorker,
    }),
    false,
  );
  assert.equal(constructed, 0);
});

test('W9 worker progress throttle: coalesces rapid updates within 250ms and always emits final 100%', async () => {
  const size = RANGE * 4 + 128;
  const payload = makeBytes(size, 15);
  const row = makeRow(payload, { idSeed: '7', name: 'w9_throttle.tre' });
  const store = makeMemoryStorage();
  const locks = makeLockManager();
  const { fetchFn } = makeRangeFetch(new Map([[row.id, payload]]));

  // Sequence of performance.now() values returned per progress() call:
  // copy chunks:   0 (emit), 10 (skip), 249 (skip), 250 (emit), 260 (final, emit!)
  // verify chunks: 300 (skip), 400 (skip), 509 (skip), 510 (emit), 520 (final, emit!)
  const clock = [0, 10, 249, 250, 260, 300, 400, 509, 510, 520];
  let idx = 0;
  const now = () => {
    const v = clock[idx++];
    assert.notEqual(v, undefined, `unexpected extra performance.now() call #${idx}`);
    return v;
  };

  await withWorkerGlobals({
    navigator: { storage: store.storage, locks },
    fetch: fetchFn,
    now,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([row]);
    const progress = messages.filter(m => m.type === 'progress');
    assert.deepEqual(
      progress.map(m => [m.phase, m.at, m.size]),
      [
        ['copy', RANGE, size],
        ['copy', RANGE * 4, size],
        ['copy', size, size],
        ['verify', RANGE * 4, size],
        ['verify', size, size],
      ],
    );
    assert.equal(idx, clock.length);
    assert.equal(messages.at(-1).type, 'ready');
  });

  // NaN from performance.now() must never permanently stall progress reporting.
  const twoChunk = makeBytes(RANGE + 64, 17);
  const row2 = makeRow(twoChunk, { idSeed: '8', name: 'w9_nan_clock.tre' });
  const store2 = makeMemoryStorage();
  const locks2 = makeLockManager();
  const fetch2 = makeRangeFetch(new Map([[row2.id, twoChunk]]));
  await withWorkerGlobals({
    navigator: { storage: store2.storage, locks: locks2 },
    fetch: fetch2.fetchFn,
    now: () => NaN,
  }, async ({ messages, dispatchMessage }) => {
    await dispatchMessage([row2]);
    const progress = messages.filter(m => m.type === 'progress');
    assert.equal(progress.length, 4);
    assert.deepEqual(
      progress.map(m => [m.phase, m.at]),
      [
        ['copy', RANGE],
        ['copy', twoChunk.length],
        ['verify', RANGE],
        ['verify', twoChunk.length],
      ],
    );
  });
});

test('W9 checkRoom: non-finite estimate().usage coerces to 0 (fail-open) and QuotaExceededError cleans up .part', async () => {
  const payload = makeBytes(128, 21);
  const row = makeRow(payload, { idSeed: '9', name: 'w9_quota.tre' });
  const key = 'v1-' + row.sha256;
  const { fetchFn } = makeRangeFetch(new Map([[row.id, payload]]));

  // Non-finite usage (except Infinity with finite/bigint quota, which now rejects) with sufficient quota.
  for (const est of [
    { quota: 1000, usage: NaN },
    { quota: 1000, usage: -Infinity },
    { quota: 1000n, usage: NaN },
    { quota: 1000n, usage: -Infinity },
    { quota: Infinity, usage: Infinity },
    { quota: NaN, usage: NaN },
  ]) {
    const store = makeMemoryStorage({ estimate: async () => est });
    assert.equal(await importArchives([row], store.storage, fetchFn), 1);
    assert.deepEqual(store.files.get(key), payload);
  }

  // Infinity usage with finite/bigint quota, and non-finite usage with insufficient quota, reject before creating .part.
  for (const est of [
    { quota: 1000, usage: Infinity },
    { quota: 1000n, usage: Infinity },
    { quota: 64, usage: NaN },
    { quota: 64, usage: Infinity },
    { quota: 64n, usage: NaN },
    { quota: 64n, usage: Infinity },
    { quota: -Infinity, usage: 0 },
  ]) {
    const store = makeMemoryStorage({ estimate: async () => est });
    await assert.rejects(
      importArchives([row], store.storage, fetchFn),
      { name: 'QuotaExceededError' },
    );
    assert.equal(store.files.has(key + '.part'), false);
    assert.deepEqual(store.removed, []);
  }

  // When estimate() allows the write (e.g. NaN usage) and writer.write hits QuotaExceededError,
  // .part must be truncated, closed, and removed in that exact order.
  const store = makeMemoryStorage({
    estimate: async () => ({ quota: 1000, usage: NaN }),
    writeStep: 32,
    onWrite({ cur }) {
      if (cur.length >= 64) {
        throw Object.assign(Error('storage full'), { name: 'QuotaExceededError' });
      }
    },
  });
  await assert.rejects(
    importArchives([row], store.storage, fetchFn),
    { name: 'QuotaExceededError' },
  );
  assert.equal(store.active.size, 0);
  assert.equal(store.files.has(key + '.part'), false);
  assert.equal(store.files.has(key), false);
  assert.deepEqual(store.truncated, [[key + '.part', 0]]);
  assert.deepEqual(store.removed, [key + '.part']);
  const truncIdx = store.events.findIndex(e => e[0] === 'truncate');
  const closeIdx = store.events.findIndex(e => e[0] === 'close');
  const removeIdx = store.events.findIndex(e => e[0] === 'removeEntry');
  assert.ok(truncIdx < closeIdx && closeIdx < removeIdx);
});

test('W9 fetchChunk: truncated, oversized (unbounded arrayBuffer buffering), header-mismatch, and corrupt bodies', async () => {
  const payload = makeBytes(64, 23);
  const row = makeRow(payload, { idSeed: 'b', name: 'w9_body.tre' });
  const key = 'v1-' + row.sha256;

  // 1. Truncated body (Content-Length claims 64, actual body is 32).
  {
    const store = makeMemoryStorage();
    const { fetchFn } = makeRangeFetch(new Map(), {
      onFetch: async () => new Response(payload.subarray(0, 32), {
        status: 206,
        headers: {
          'Content-Length': '64',
          'Content-Range': 'bytes 0-63/64',
        },
      }),
    });
    await assert.rejects(importArchives([row], store.storage, fetchFn), /Short archive slice/);
    assert.equal(store.files.has(key), false);
    assert.equal(store.files.get(key + '.part').length, 0);
  }

  // 2. Empty body (Content-Length claims 64, actual body is 0).
  {
    const store = makeMemoryStorage();
    const { fetchFn } = makeRangeFetch(new Map(), {
      onFetch: async () => new Response(new Uint8Array(0), {
        status: 206,
        headers: {
          'Content-Length': '64',
          'Content-Range': 'bytes 0-63/64',
        },
      }),
    });
    await assert.rejects(importArchives([row], store.storage, fetchFn), /Short archive slice/);
  }

  // 3. Oversized body: demonstrates real buffering behavior — res.arrayBuffer() buffers
  // the entire oversized body BEFORE checking chunk.length !== end - start, and does not
  // cancel the stream early.
  {
    const store = makeMemoryStorage();
    let bufferedBytes = 0;
    let bodyCanceled = false;
    const oversized = makeBytes(4096, 25);
    const fakeResponse = {
      status: 206,
      headers: new Headers({
        'Content-Length': '64',
        'Content-Range': 'bytes 0-63/64',
      }),
      body: {
        async cancel() { bodyCanceled = true; },
      },
      async arrayBuffer() {
        bufferedBytes = oversized.length;
        return oversized.buffer.slice(oversized.byteOffset, oversized.byteOffset + oversized.byteLength);
      },
    };
    const { fetchFn } = makeRangeFetch(new Map(), { onFetch: async () => fakeResponse });
    await assert.rejects(importArchives([row], store.storage, fetchFn), /Short archive slice/);
    assert.equal(bufferedBytes, 4096);
    assert.equal(bodyCanceled, true);
  }

  // 4. Header mismatches cancel response body WITHOUT calling arrayBuffer().
  for (const badRes of [
    { status: 200, headers: { 'Content-Length': '64', 'Content-Range': 'bytes 0-63/64' } },
    { status: 206, headers: { 'Content-Length': '63', 'Content-Range': 'bytes 0-63/64' } },
    { status: 206, headers: { 'Content-Length': '64', 'Content-Range': 'bytes 0-62/64' } },
    { status: 206, headers: { 'Content-Length': '64', 'Content-Range': 'bytes 0-63/64', 'Content-Encoding': 'gzip' } },
  ]) {
    const store = makeMemoryStorage();
    let bodyCanceled = false;
    let readArrayBuffer = false;
    const fakeResponse = {
      status: badRes.status,
      headers: new Headers(badRes.headers),
      body: {
        async cancel() { bodyCanceled = true; },
      },
      async arrayBuffer() {
        readArrayBuffer = true;
        return new ArrayBuffer(0);
      },
    };
    const { fetchFn } = makeRangeFetch(new Map(), { onFetch: async () => fakeResponse });
    await assert.rejects(importArchives([row], store.storage, fetchFn), /Archive slice unavailable/);
    assert.equal(bodyCanceled, true);
    assert.equal(readArrayBuffer, false);
  }

  // 5. Corrupt body with matching length fails SHA-256 verification and truncates .part.
  {
    const store = makeMemoryStorage();
    const corrupt = Buffer.from(payload);
    corrupt[0] ^= 0xff;
    const { fetchFn } = makeRangeFetch(new Map([[row.id, corrupt]]));
    await assert.rejects(
      importArchives([row], store.storage, fetchFn),
      /Archive copy did not match the catalog/,
    );
    assert.equal(store.files.has(key), false);
    assert.deepEqual(store.truncated, [[key + '.part', 0]]);
    assert.equal(store.files.get(key + '.part').length, 0);
  }
});

test('W9 enableReader BigInt(base) safety: bounds, types, falsy, and heap checks always free non-falsy p', async () => {
  const row = makeRow(makeBytes(64, 29), { idSeed: 'e', name: 'w9_abi.tre' });

  // Valid number pointer and exact max safe boundary (Number.MAX_SAFE_INTEGER - 65).
  for (const ptr of [64, 4096n]) {
    const pins = [];
    const frees = [];
    let enabled = 0;
    const heap = new Uint8Array(8192);
    const m = {
      _malloc: () => ptr,
      _free: p => frees.push(p),
      _swg_archive_opfs_pin: (index, addr) => {
        pins.push([index, addr]);
        return 1;
      },
      _swg_archive_opfs_enable: () => {
        enabled++;
        return 1;
      },
      HEAPU8: heap,
    };
    assert.equal(await attachArchiveCache(m, [row], { mode: '1' }), true);
    assert.deepEqual(pins, [[0, BigInt(ptr)]]);
    assert.equal(typeof pins[0][1], 'bigint');
    assert.deepEqual(frees, [ptr]);
    assert.equal(typeof frees[0], typeof ptr);
    assert.equal(enabled, 1);
    const decoded = new TextDecoder().decode(heap.subarray(Number(ptr), Number(ptr) + 65));
    assert.equal(decoded, row.sha256 + '\0');
  }

  // Exact upper boundary (Number.MAX_SAFE_INTEGER - 65) succeeds with sparse byteLength mock.
  for (const ptr of [Number.MAX_SAFE_INTEGER - 65, BigInt(Number.MAX_SAFE_INTEGER - 65)]) {
    const pins = [];
    const frees = [];
    const written = [];
    const m = {
      _malloc: () => ptr,
      _free: p => frees.push(p),
      _swg_archive_opfs_pin: (index, addr) => {
        pins.push([index, addr]);
        return 1;
      },
      _swg_archive_opfs_enable: () => 1,
      HEAPU8: {
        byteLength: Number.MAX_SAFE_INTEGER,
        set(bytes, offset) { written.push([bytes.length, offset]); },
      },
    };
    assert.equal(await attachArchiveCache(m, [row], { mode: '1' }), true);
    assert.deepEqual(pins, [[0, BigInt(Number.MAX_SAFE_INTEGER - 65)]]);
    assert.deepEqual(frees, [ptr]);
    assert.deepEqual(written, [[65, Number.MAX_SAFE_INTEGER - 65]]);
  }

  // Out-of-bounds, non-integer, non-finite, and non-numeric truthy pointers never call pin or throw.
  const badTruthyPointers = [
    Number.MAX_SAFE_INTEGER - 64,
    BigInt(Number.MAX_SAFE_INTEGER - 64),
    BigInt(Number.MAX_SAFE_INTEGER) + 1n,
    2n ** 64n,
    -1,
    -1n,
    1.5,
    Infinity,
    -Infinity,
    '64',
    true,
    {},
    Symbol('ptr'),
  ];
  for (const bad of badTruthyPointers) {
    let pinned = 0;
    const frees = [];
    const m = {
      _malloc: () => bad,
      _free: p => frees.push(p),
      _swg_archive_opfs_pin: () => {
        pinned++;
        return 1;
      },
      _swg_archive_opfs_enable: () => 1,
      HEAPU8: new Uint8Array(256),
    };
    assert.equal(await attachArchiveCache(m, [row], { mode: '1' }), false);
    assert.equal(pinned, 0);
    assert.equal(frees.length, 1);
    assert.ok(Object.is(frees[0], bad));
  }

  // Falsy pointers (including NaN) exit at `if (!p) return false` before try/finally and do not call _free.
  for (const falsy of [0, 0n, NaN, null, undefined]) {
    let freed = 0;
    let pinned = 0;
    const m = {
      _malloc: () => falsy,
      _free: () => { freed++; },
      _swg_archive_opfs_pin: () => {
        pinned++;
        return 1;
      },
      _swg_archive_opfs_enable: () => 1,
      HEAPU8: new Uint8Array(256),
    };
    assert.equal(await attachArchiveCache(m, [row], { mode: '1' }), false);
    assert.equal(pinned, 0);
    assert.equal(freed, 0);
  }

  // Missing or undersized HEAPU8 returns false and still calls _free.
  for (const heap of [undefined, null, new Uint8Array(128)]) {
    let freed = 0;
    let pinned = 0;
    const m = {
      _malloc: () => 64,
      _free: () => { freed++; },
      _swg_archive_opfs_pin: () => {
        pinned++;
        return 1;
      },
      _swg_archive_opfs_enable: () => 1,
      HEAPU8: heap,
    };
    assert.equal(await attachArchiveCache(m, [row], { mode: '1' }), false);
    assert.equal(pinned, 0);
    assert.equal(freed, 1);
  }
});
