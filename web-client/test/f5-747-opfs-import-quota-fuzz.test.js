import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { attachArchiveCache, importArchives } from '../public/native/opfs-import.mjs';
import { boot } from '../public/native/boot.mjs';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeBytes(size, seed = 1) {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) out[i] = (seed * 37 + i * 13 + (i >> 8)) & 0xff;
  return out;
}

function makeRow(bytes, { idSeed = 'a', name = 'archive0.tre', shaOverride } = {}) {
  const id = idSeed.repeat(32);
  const sha = shaOverride ?? sha256(bytes);
  return { id, name, bytes: bytes.length, sha256: sha };
}

function makeSource(bytes, opts = {}) {
  const row = makeRow(bytes, opts);
  const key = 'v1-' + row.sha256;
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, range: init.headers.Range });
    const match = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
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
  return { row, key, calls, request };
}

function makeMemoryStore({
  estimate = async () => ({ quota: 1000000, usage: 0 }),
  readStep = 17,
  writeStep = 19,
  failWriteAtBytes = -1,
  failWriteError = null,
  shrinkOnSecondGetSize = false,
  badReadReturn = null,
  badWriteReturn = null,
  getSizeOverride = null,
} = {}) {
  const files = new Map();
  const active = new Set();
  const published = [];
  const createdParts = [];
  const truncated = [];
  const removed = [];

  const dir = {
    async removeEntry(name) {
      assert.equal(active.has(name), false, `removeEntry while handle still open on ${name}`);
      if (!files.delete(name)) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
      removed.push(name);
    },
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) {
        throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      }
      if (!files.has(name)) {
        files.set(name, Buffer.alloc(0));
        if (name.endsWith('.part')) createdParts.push(name);
      }
      let getSizeCalls = 0;
      return {
        async createSyncAccessHandle({ mode } = {}) {
          assert.equal(active.has(name), false, `concurrent handle opened on ${name}`);
          active.add(name);
          const assertWritable = () => {
            assert.notEqual(mode, 'read-only');
            assert.ok(name.endsWith('.part'), `attempted write to non-part file ${name}`);
          };
          return {
            read(out, { at }) {
              assert.ok(active.has(name));
              if (badReadReturn !== null) return badReadReturn;
              const buf = files.get(name);
              const count = Math.min(readStep, out.length, Math.max(0, buf.length - at));
              return buf.copy(out, 0, at, at + count);
            },
            write(data, { at }) {
              assertWritable();
              if (badWriteReturn !== null) return badWriteReturn;
              const cur = files.get(name);
              if (failWriteAtBytes >= 0 && cur.length >= failWriteAtBytes) {
                throw failWriteError ?? Object.assign(Error('disk full'), { name: 'QuotaExceededError' });
              }
              const slice = data.subarray(0, writeStep);
              assert.equal(at, cur.length);
              files.set(name, Buffer.concat([cur, slice]));
              return slice.length;
            },
            getSize() {
              getSizeCalls++;
              if (getSizeOverride !== null && name.endsWith('.part')) return getSizeOverride;
              const len = files.get(name).length;
              if (shrinkOnSecondGetSize && getSizeCalls === 2) return Math.max(0, len - 1);
              return len;
            },
            truncate(n) {
              assertWritable();
              truncated.push([name, n]);
              files.set(name, files.get(name).subarray(0, n));
            },
            flush() {
              assertWritable();
            },
            close() {
              assert.ok(active.delete(name), `double close on ${name}`);
            },
          };
        },
        async move(target) {
          assert.equal(active.has(name), false, 'move while handle still open');
          published.push(target);
          files.set(target, files.get(name));
          files.delete(name);
        },
      };
    },
  };

  const storage = {
    getDirectory: async () => ({
      async getDirectoryHandle(sub, opts) {
        assert.equal(sub, 'swg-archives');
        assert.deepEqual(opts, { create: true });
        return dir;
      },
    }),
  };
  if (estimate !== 'omit') storage.estimate = estimate;

  return { storage, files, active, published, createdParts, truncated, removed };
}

test('F5-747 QUOTA: handles NaN, Infinity, -Infinity, -0, negative, 0, BigInt, overflow, negative usage, and malformed estimate()', async () => {
  const payload = makeBytes(120, 3);
  const src = makeSource(payload);

  // Cases that MUST throw QuotaExceededError (and skip cleanly in fit mode without creating .part).
  const rejectEstimates = [
    ['zero quota', () => ({ quota: 0, usage: 0 })],
    ['negative-zero quota', () => ({ quota: -0, usage: 0 })],
    ['negative quota', () => ({ quota: -10, usage: 0 })],
    ['negative infinity quota', () => ({ quota: -Infinity, usage: 0 })],
    ['usage exceeds quota', () => ({ quota: 100, usage: 200 })],
    ['one byte short', () => ({ quota: 119, usage: 0 })],
    ['negative usage must not inflate room', () => ({ quota: 100, usage: -50 })],
    ['finite quota below remaining with NaN usage', () => ({ quota: 50, usage: NaN })],
    ['bigint under budget', () => ({ quota: 119n, usage: 0n })],
    ['bigint usage leaves too little', () => ({ quota: 200n, usage: 100n })],
    ['bigint negative usage clamped to 0', () => ({ quota: 100n, usage: -50n })],
    ['mixed bigint quota and number usage', () => ({ quota: 150n, usage: 30.5 })],
    ['large finite quota equal to large usage', () => ({ quota: 1e308, usage: 1e308 })],
  ];

  for (const [label, fn] of rejectEstimates) {
    const s = makeMemoryStore({ estimate: async () => fn() });
    await assert.rejects(
      importArchives([src.row], s.storage, assert.fail),
      { name: 'QuotaExceededError' },
      label,
    );
    assert.deepEqual(s.createdParts, [], `must not create .part for ${label}`);
    assert.equal(s.active.size, 0, label);

    const sFit = makeMemoryStore({ estimate: async () => fn() });
    assert.equal(await importArchives([src.row], sFit.storage, assert.fail, undefined, { fit: true }), 0, label);
    assert.deepEqual(sFit.createdParts, [], `fit must not create .part for ${label}`);
    assert.equal(sFit.active.size, 0, label);
  }

  // Cases that MUST NOT crash or spuriously reject (unknown/unbounded/exact/garbage estimate).
  const allowEstimates = [
    ['missing estimate method', 'omit'],
    ['truthy non-function estimate', 'not-a-fn'],
    ['estimate returns null', async () => null],
    ['estimate returns undefined', async () => undefined],
    ['estimate returns primitive string', async () => 'garbage'],
    ['estimate returns primitive number', async () => 42],
    ['NaN quota', async () => ({ quota: NaN, usage: 0 })],
    ['Infinity quota', async () => ({ quota: Infinity, usage: 0 })],
    ['Infinity quota and usage', async () => ({ quota: Infinity, usage: Infinity })],
    ['exact fit number', async () => ({ quota: 120, usage: 0 })],
    ['exact fit bigint', async () => ({ quota: 120n, usage: 0n })],
    ['negative usage clamped but quota still fits', async () => ({ quota: 120, usage: -50 })],
    ['MAX_VALUE quota with negative MAX_VALUE usage (no overflow reject)', async () => ({ quota: Number.MAX_VALUE, usage: -Number.MAX_VALUE })],
  ];

  for (const [label, est] of allowEstimates) {
    const s = makeMemoryStore({ estimate: est });
    assert.equal(await importArchives([src.row], s.storage, src.request), 1, label);
    assert.deepEqual(s.files.get(src.key), payload, label);
    assert.equal(s.active.size, 0, label);
  }

  // estimate() throwing QuotaExceededError skips in fit mode; non-quota error aborts even in fit mode.
  {
    const s = makeMemoryStore({
      estimate: async () => { throw Object.assign(Error('quota denied'), { name: 'QuotaExceededError' }); },
    });
    assert.equal(await importArchives([src.row], s.storage, assert.fail, undefined, { fit: true }), 0);
    assert.equal(s.active.size, 0);

    const sErr = makeMemoryStore({
      estimate: async () => { throw Object.assign(Error('storage broken'), { name: 'SecurityError' }); },
    });
    await assert.rejects(
      importArchives([src.row], sErr.storage, assert.fail, undefined, { fit: true }),
      /storage broken/,
    );
    assert.equal(sErr.active.size, 0);
  }

  // Complete .part file bypasses quota check even when quota is 0.
  {
    const s = makeMemoryStore({ estimate: async () => ({ quota: 0, usage: 0 }) });
    s.files.set(src.key + '.part', Buffer.from(payload));
    assert.equal(await importArchives([src.row], s.storage, assert.fail, undefined, { fit: true }), 1);
    assert.deepEqual(s.files.get(src.key), payload);
    assert.equal(s.active.size, 0);
  }
});

test('F5-747 IO-VERIFY: partial readbacks, mid-copy quota failure, stalled handles, mid-verify shrink, and digest mismatch', async () => {
  const payload = makeBytes(250, 7);
  const src = makeSource(payload);

  // Mid-copy QuotaExceededError truncates and removes .part, skipping cleanly in fit mode.
  {
    const s = makeMemoryStore({ failWriteAtBytes: 60, writeStep: 20 });
    let ready;
    assert.equal(
      await importArchives([src.row], s.storage, src.request, undefined, { fit: true, verified: v => { ready = v; } }),
      0,
    );
    assert.deepEqual(ready, []);
    assert.equal(s.files.has(src.key), false);
    assert.equal(s.files.has(src.key + '.part'), false);
    assert.deepEqual(s.truncated, [[src.key + '.part', 0]]);
    assert.deepEqual(s.removed, [src.key + '.part']);
    assert.equal(s.active.size, 0);

    // Pre-existing valid partial .part still resumes from offset 60 to completion.
    const resumed = makeMemoryStore({ readStep: 13, writeStep: 29 });
    resumed.files.set(src.key + '.part', Buffer.from(payload.subarray(0, 60)));
    const resumedCalls = [];
    const req = async (u, init) => { resumedCalls.push(init.headers.Range); return src.request(u, init); };
    assert.equal(await importArchives([src.row], resumed.storage, req, undefined, { fit: true }), 1);
    assert.deepEqual(resumedCalls, ['bytes=60-249']);
    assert.deepEqual(resumed.files.get(src.key), payload);
    assert.equal(resumed.active.size, 0);
  }

  // Bad handle.read() and handle.write() return counts fail closed.
  for (const bad of [0, -1, NaN, 999999, 1.5, Infinity]) {
    const sRead = makeMemoryStore({ badReadReturn: bad });
    sRead.files.set(src.key, Buffer.from(payload));
    await assert.rejects(importArchives([src.row], sRead.storage, assert.fail), /Archive copy stalled/);
    assert.equal(sRead.active.size, 0);

    const sWrite = makeMemoryStore({ badWriteReturn: bad });
    await assert.rejects(importArchives([src.row], sWrite.storage, src.request), /Archive copy stalled/);
    assert.equal(sWrite.active.size, 0);
    assert.equal(sWrite.files.has(src.key), false);
  }

  // Invalid writer.getSize() values reject before any write.
  for (const badSize of [-1, NaN, Infinity, 1.5, 40n]) {
    const s = makeMemoryStore({ getSizeOverride: badSize });
    await assert.rejects(importArchives([src.row], s.storage, assert.fail), /Invalid partial archive length/);
    assert.equal(s.active.size, 0);
  }

  // Size shrinking between start and end of verify() fails closed and truncates .part.
  {
    const s = makeMemoryStore({ shrinkOnSecondGetSize: true });
    await assert.rejects(importArchives([src.row], s.storage, src.request), /did not match/);
    assert.equal(s.files.has(src.key), false);
    assert.equal(s.files.get(src.key + '.part').length, 0);
    assert.equal(s.active.size, 0);
  }

  // Oversized stale .part is truncated to 0 and re-copied cleanly.
  {
    const s = makeMemoryStore();
    s.files.set(src.key + '.part', makeBytes(payload.length + 50, 9));
    assert.equal(await importArchives([src.row], s.storage, src.request), 1);
    assert.deepEqual(s.truncated, [[src.key + '.part', 0]]);
    assert.deepEqual(s.files.get(src.key), payload);
    assert.equal(s.active.size, 0);
  }
});

test('F5-747 SLOTS-AND-STALE: skips over-quota archives, preserves unrelated edition v1-<sha>, ignores corrupt existing v1-<sha>, and preserves mount slots', async () => {
  const big = makeSource(makeBytes(500, 1), { idSeed: '1', name: 'extra_big.tre' });
  const corruptSameSize = makeSource(makeBytes(400, 2), { idSeed: '2', name: 'extra_corrupt.tre' });
  const smallOk = makeSource(makeBytes(80, 3), { idSeed: '3', name: 'stock_small.toc' });
  const dupSmall = { ...smallOk.row, id: '4'.repeat(32), name: 'stock_alias.toc' };
  const unpinned = { id: '5'.repeat(32), name: 'unpinned.tre', bytes: 64 };
  const otherEditionHash = 'f'.repeat(64);
  const otherEditionBytes = makeBytes(64, 9);

  const s = makeMemoryStore({ estimate: async () => ({ quota: 120, usage: 0 }) });
  s.files.set('v1-' + otherEditionHash, otherEditionBytes);
  s.files.set(corruptSameSize.key, makeBytes(400, 99)); // same size, wrong bytes

  const rows = [big.row, unpinned, corruptSameSize.row, smallOk.row, dupSmall];
  const req = async (u, init) => {
    assert.ok(u.endsWith('/' + smallOk.row.id), `unexpected fetch for ${u}`);
    return smallOk.request(u, init);
  };

  let verified;
  assert.equal(
    await importArchives(rows, s.storage, req, undefined, { fit: true, verified: v => { verified = v; } }),
    1,
  );
  assert.deepEqual(verified, [smallOk.row.sha256]);
  // Unrelated edition cached file stays intact.
  assert.deepEqual(s.files.get('v1-' + otherEditionHash), otherEditionBytes);
  // Over-quota big archive never created an empty .part.
  assert.equal(s.files.has(big.key + '.part'), false);
  // Corrupt existing archive was NOT treated as verified and did NOT create an empty .part.
  assert.equal(s.files.has(corruptSameSize.key + '.part'), false);
  // Mount-slot mapping preserves [3, 4] for the verified duplicate sha256.
  const pinned = [];
  const m = {
    HEAPU8: new Uint8Array(128),
    _malloc: () => 1n,
    _free() {},
    _swg_archive_opfs_pin(slot) { pinned.push(slot); return 1; },
    _swg_archive_opfs_enable() { pinned.push('enable'); return 1; },
  };
  class FakeWorker {
    postMessage({ mode, rows: wRows }) {
      assert.equal(mode, 'fit');
      assert.deepEqual(wRows.map(r => r.index), [0, 2, 3, 4]);
      this.onmessage({ data: { type: 'ready', verified } });
    }
    terminate() {}
  }
  assert.equal(await attachArchiveCache(m, rows, { mode: 'fit', WorkerClass: FakeWorker, consent: () => true }), true);
  assert.deepEqual(pinned, [3, 4, 'enable']);
});

test('F5-747 MANIFEST-FUZZ: rejects malformed, duplicate, non-object, sparse, and prototype-poisoned archive rows', async () => {
  const validSha = 'a'.repeat(64);
  const validId = 'b'.repeat(32);
  const validRow = { id: validId, name: 'ok.tre', bytes: 64, sha256: validSha };

  // Pollute Object.prototype temporarily to ensure own-property checks block inherited fields.
  const origDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'sha256');
  Object.defineProperty(Object.prototype, 'sha256', {
    configurable: true,
    enumerable: false,
    value: validSha,
  });
  try {
    const bareRow = { id: validId, name: 'ok.tre', bytes: 64 };
    assert.equal(await importArchives([bareRow], null, assert.fail), 0);
  } finally {
    if (origDesc) Object.defineProperty(Object.prototype, 'sha256', origDesc);
    else delete Object.prototype.sha256;
  }

  // Prototype-chain object with inherited id/name/bytes/sha256 must be rejected.
  const inherited = Object.create(validRow);
  await assert.rejects(importArchives([inherited], null, assert.fail), /Bad archive record/);

  // Null-prototype valid object works cleanly.
  const nullProto = Object.assign(Object.create(null), { id: validId, name: 'ok.tre', bytes: 64 });
  assert.equal(await importArchives([nullProto], null, assert.fail), 0);

  // Sparse array rejected.
  const sparse = [validRow, , { ...validRow, id: 'c'.repeat(32), name: 'ok2.tre' }];
  await assert.rejects(importArchives(sparse, null, assert.fail), /Bad archive record/);

  // Non-array, > 512 entries, non-object elements, duplicate id/name, mismatched digest size, bad bytes/names/hashes.
  await assert.rejects(importArchives(null, null, assert.fail), /Bad archive list/);
  await assert.rejects(importArchives({}, null, assert.fail), /Bad archive list/);
  await assert.rejects(importArchives(Array.from({ length: 513 }, (_, i) => ({
    id: i.toString(16).padStart(32, '0'), name: `f${i}.tre`, bytes: 64,
  })), null, assert.fail), /Bad archive list/);

  for (const badList of [
    [null],
    [undefined],
    [42],
    ['row'],
    [{ ...validRow, bytes: 35 }],
    [{ ...validRow, bytes: 2147483648 }],
    [{ ...validRow, bytes: -0 }],
    [{ ...validRow, bytes: NaN }],
    [{ ...validRow, bytes: Infinity }],
    [{ ...validRow, bytes: 64n }],
    [{ ...validRow, name: '__proto__' }],
    [{ ...validRow, name: 'constructor' }],
    [{ ...validRow, name: 'a..b.tre' }],
    [{ ...validRow, name: 'sub/a.tre' }],
    [{ ...validRow, name: 'A.tre' }],
    [{ ...validRow, id: 'g'.repeat(32) }],
    [{ ...validRow, sha256: 'A'.repeat(64) }],
    [{ ...validRow, sha256: 'a'.repeat(63) }],
    [{ ...validRow, sha256: 'a'.repeat(65) }],
    [{ ...validRow, sha256: '__proto__' }],
    [validRow, { ...validRow, name: 'dup_id.tre' }],
    [validRow, { ...validRow, id: 'c'.repeat(32) }],
    [validRow, { ...validRow, id: 'c'.repeat(32), name: 'mismatch.tre', bytes: 65 }],
  ]) {
    await assert.rejects(importArchives(badList, null, assert.fail), /Bad archive/);
  }
});

test('F5-747 WORKER-FUZZ: crash, error, onmessageerror, terminate() throw, double-message, bad progress, and forged verified[]', async () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const rows = [
    { id: '1'.repeat(32), name: 'one.tre', bytes: 64, sha256: a },
    { id: '2'.repeat(32), name: 'two.tre', bytes: 64, sha256: b },
  ];
  const calls = [];
  const m = {
    HEAPU8: new Uint8Array(128),
    _malloc: () => 1n,
    _free() {},
    _swg_archive_opfs_pin(i) { calls.push(i); return 1; },
    _swg_archive_opfs_enable() { calls.push('enable'); return 1; },
  };

  // Worker whose terminate() throws must still settle cleanly (never hang).
  {
    let terminated = 0;
    class ThrowingTerminateWorker {
      postMessage() {
        this.onmessage({ data: { type: 'ready', verified: [a] } });
      }
      terminate() {
        terminated++;
        throw Error('terminate boom');
      }
    }
    assert.equal(
      await attachArchiveCache(m, rows, { mode: 'fit', WorkerClass: ThrowingTerminateWorker, consent: () => true }),
      true,
    );
    assert.equal(terminated, 1);
    assert.deepEqual(calls, [0, 'enable']);
    calls.length = 0;
  }

  // Double message (ready followed by error) only settles once.
  {
    let terminated = 0;
    class DoubleMessageWorker {
      postMessage() {
        this.onmessage({ data: { type: 'ready', verified: [b] } });
        this.onmessage({ data: { type: 'error' } });
        this.onerror(Error('late crash'));
      }
      terminate() { terminated++; }
    }
    assert.equal(
      await attachArchiveCache(m, rows, { mode: 'fit', WorkerClass: DoubleMessageWorker, consent: () => true }),
      true,
    );
    assert.equal(terminated, 1);
    assert.deepEqual(calls, [1, 'enable']);
    calls.length = 0;
  }

  // Invalid progress frames, forged verified arrays, worker errors, and throwing progress callbacks.
  const badMessages = [
    { type: 'error' },
    { type: 'unknown' },
    { type: 'progress', phase: '__proto__', number: 1, total: 1, at: 1, size: 64 },
    { type: 'progress', phase: 'copy', number: 0, total: 1, at: 1, size: 64 },
    { type: 'progress', phase: 'copy', number: 2, total: 1, at: 1, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 3, at: 1, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 1, at: 0, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 1, at: -0, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 1, at: NaN, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 1, at: 65, size: 64 },
    { type: 'progress', phase: 'copy', number: 1, total: 1, at: 1, size: 2147483648 },
    { type: 'ready', verified: ['__proto__'] },
    { type: 'ready', verified: ['constructor'] },
    { type: 'ready', verified: ['c'.repeat(64)] },
    { type: 'ready', verified: [a, a] },
    { type: 'ready', verified: [a, b, 'c'.repeat(64)] },
  ];

  for (const msg of badMessages) {
    let terminated = 0;
    class BadWorker {
      postMessage() { this.onmessage({ data: msg }); }
      terminate() { terminated++; }
    }
    await assert.rejects(
      attachArchiveCache(m, rows, { mode: 'fit', WorkerClass: BadWorker, consent: () => true }),
      /interrupted/,
    );
    assert.equal(terminated, 1);
  }

  // Throwing progress callback terminates worker and rejects cleanly.
  {
    let terminated = 0;
    class ProgressWorker {
      postMessage() {
        this.onmessage({ data: { type: 'progress', phase: 'copy', number: 1, total: 2, at: 10, size: 64 } });
      }
      terminate() { terminated++; }
    }
    await assert.rejects(
      attachArchiveCache(m, rows, {
        mode: 'fit',
        WorkerClass: ProgressWorker,
        consent: () => true,
        progress: () => { throw Error('ui gone'); },
      }),
      /interrupted/,
    );
    assert.equal(terminated, 1);
  }

  // Pointer bounds in enableReader: reject 0, negative, float, unsafe bigint, and undersized heap.
  for (const ptr of [0, -0, 0n, -1, -1n, 1.5, NaN, Infinity, 0x20000000000000n, 9007199254740993n]) {
    let freed = 0;
    const badMem = {
      ...m,
      _malloc: () => ptr,
      _free() { freed++; },
    };
    assert.equal(await attachArchiveCache(badMem, rows, { mode: '1' }), false);
    assert.equal(freed, ptr ? 1 : 0);
  }
  assert.deepEqual(calls, []);
});

test('F5-747 BOOT-INTEGRATION: older builds fall back cleanly, edition isolation holds, and onExit say() contract stays intact', async t => {
  const saved = {
    crossOriginIsolated: globalThis.crossOriginIsolated,
    fetch: globalThis.fetch,
    location: globalThis.location,
    navigator: globalThis.navigator,
    confirm: globalThis.confirm,
    Worker: globalThis.Worker,
    __f5747Factories: globalThis.__f5747Factories,
    __swgBootTelemetry: globalThis.__swgBootTelemetry,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
  });

  const factories = new Map();
  globalThis.__f5747Factories = factories;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith('/native/f5-747-entry-')) return next(specifier, context);
      const entry = specifier.slice('/native/'.length);
      const code = `export default async opts => globalThis.__f5747Factories.get(${JSON.stringify(entry)})(opts);`;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) };
    },
  });
  t.after(() => hooks.deregister());

  const makeBootHarness = ({ edition = 'historical', entry = 'f5-747-entry-old.mjs', manifestFiles }) => {
    const status = {
      textContent: '',
      hidden: false,
      classes: new Set(),
      classList: { toggle(k, v) { v ? status.classes.add(k) : status.classes.delete(k); } },
    };
    const doc = {
      title: 'SWG native client',
      location: { hash: '' },
      getElementById: id => {
        if (id === 'status') return status;
        if (id === 'canvas') return { focus() {} };
        if (id === 'draw') return { hidden: false };
        return null;
      },
    };
    const ns = `swg-v1-${edition}-0123456789ab`;
    const cfg = {
      ready: true,
      bootId: '0'.repeat(32),
      edition,
      profileNamespace: ns,
      entry,
      present: 'canvas',
      udp: 'ws://127.0.0.1:1/udp',
      archives: true,
      memory64: true,
      cfgs: ['client.cfg'],
      args: ['--'],
    };
    const files = manifestFiles ?? [{
      id: 'a'.repeat(32),
      name: edition === 'source' ? 'optional.tre' : 'sku0_client.toc',
      priority: 0,
      bytes: 64,
      sha256: (edition === 'source' ? 'd' : 'e').repeat(64),
    }];
    return { doc, status, cfg, files };
  };

  Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, writable: true, value: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: { storage: { getDirectory: async () => { throw Error('should not touch OPFS'); } } },
  });
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { search: '?opfs=fit' } });

  // 1. Direct attachArchiveCache guard for older builds lacking pin/enable exports.
  {
    const rows = [{ id: 'a'.repeat(32), name: 'sku0_client.toc', bytes: 64, sha256: 'e'.repeat(64) }];
    let workerSpawned = 0;
    class GuardWorker { constructor() { workerSpawned++; } }
    const oldBuild = {
      HEAPU8: new Uint8Array(128),
      _malloc: () => 1n,
      _free() {},
      _swg_archive_count: () => 1,
      _swg_archive_add: () => 1,
      _swg_archive_seal: () => 1,
    };
    assert.equal(await attachArchiveCache(oldBuild, rows, { mode: 'fit', WorkerClass: GuardWorker, consent: () => true }), false);
    assert.equal(await attachArchiveCache({ ...oldBuild, _swg_archive_opfs_pin: () => 1 }, rows, { mode: '1' }), false);
    assert.equal(await attachArchiveCache({ ...oldBuild, _swg_archive_opfs_enable: () => 1 }, rows, { mode: '1' }), false);
    assert.equal(workerSpawned, 0);
  }

  // 2. Full boot() fallback on older build lacking _swg_archive_opfs_pin/_swg_archive_opfs_enable.
  //    Also asserts F5-743's locked onExit say() contract stays intact.
  {
    const h = makeBootHarness({ edition: 'historical', entry: 'f5-747-entry-old.mjs' });
    let capturedOpts = null;
    let mainCalls = 0;
    factories.set(h.cfg.entry, opts => {
      capturedOpts = opts;
      return {
        FS: { mkdir() {}, writeFile() {}, mount() {}, symlink() {}, syncfs(_, cb) { cb(null); }, chdir() {} },
        _malloc: () => 1n,
        _free() {},
        HEAPU8: new Uint8Array(256),
        _swg_archive_count: () => 0,
        _swg_archive_add: () => 1,
        _swg_archive_seal: () => 1,
        callMain() { mainCalls++; },
      };
    });
    globalThis.fetch = async url => {
      const s = String(url);
      if (s.endsWith('config.json')) {
        return new Response(JSON.stringify(h.cfg), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (s.endsWith('archive/manifest')) {
        return new Response(JSON.stringify({ version: 1, edition: 'historical', files: h.files }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (s.endsWith('cfg/client.cfg')) {
        return new Response('', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      throw Error(`unexpected fetch: ${url}`);
    };
    const mod = await boot(h.doc);
    assert.ok(mod);
    assert.equal(mainCalls, 1);
    assert.equal(h.status.hidden, true);
    assert.equal(h.status.textContent, 'Running (historical).');
    capturedOpts.onExit(0);
    assert.equal(h.status.textContent, 'The native client exited (0).');
    assert.equal(h.status.hidden, false);
  }

  // 3. Full boot() with ?opfs=fit when edition flips during confirmSelection() before pin/enable.
  {
    const h = makeBootHarness({ edition: 'source', entry: 'f5-747-entry-flip.mjs' });
    let configCalls = 0;
    let pinCalls = 0;
    let enableCalls = 0;
    let mainCalls = 0;
    let capturedOpts = null;
    factories.set(h.cfg.entry, opts => {
      capturedOpts = opts;
      return {
        FS: { mkdir() {}, writeFile() {}, mount() {}, symlink() {}, syncfs(_, cb) { cb(null); }, chdir() {} },
        _malloc: () => 1n,
        _free() {},
        HEAPU8: new Uint8Array(256),
        _swg_archive_count: () => 0,
        _swg_archive_add: () => 1,
        _swg_archive_seal: () => 1,
        _swg_archive_opfs_pin() { pinCalls++; return 1; },
        _swg_archive_opfs_enable() { enableCalls++; return 1; },
        callMain() { mainCalls++; },
      };
    });
    class ReadyWorker {
      postMessage({ rows }) {
        this.onmessage({ data: { type: 'ready', verified: rows.map(r => r.sha256) } });
      }
      terminate() {}
    }
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: ReadyWorker });
    globalThis.confirm = () => true;
    globalThis.fetch = async url => {
      const s = String(url);
      if (s.endsWith('config.json')) {
        configCalls++;
        const payload = configCalls >= 3 ? { ...h.cfg, edition: 'historical' } : h.cfg;
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (s.endsWith('archive/manifest')) {
        return new Response(JSON.stringify({ version: 1, edition: 'source', files: h.files }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (s.endsWith('cfg/client.cfg')) {
        return new Response('', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      throw Error(`unexpected fetch: ${url}`);
    };
    await assert.rejects(boot(h.doc), /selection changed/);
    assert.equal(pinCalls, 0);
    assert.equal(enableCalls, 0);
    assert.equal(mainCalls, 0);
    assert.ok(capturedOpts);
  }

  // 4. Abort during attachArchiveCache prevents pin/enable.
  {
    const hdRows = [{ id: 'a'.repeat(32), name: 'extra_pack.tre', bytes: 64, sha256: 'd'.repeat(64) }];
    const ctl = new AbortController();
    let pinCalls = 0;
    let enableCalls = 0;
    const mod = {
      HEAPU8: new Uint8Array(128),
      _malloc: () => 1n,
      _free() {},
      _swg_archive_opfs_pin() { pinCalls++; return 1; },
      _swg_archive_opfs_enable() { enableCalls++; return 1; },
    };
    class AbortingWorker {
      postMessage() {
        ctl.abort();
        this.onmessage({ data: { type: 'ready', verified: ['d'.repeat(64)] } });
      }
      terminate() {}
    }
    await assert.rejects(
      attachArchiveCache(mod, hdRows, { mode: 'fit', signal: ctl.signal, WorkerClass: AbortingWorker, consent: () => true }),
      /interrupted/,
    );
    assert.equal(pinCalls, 0);
    assert.equal(enableCalls, 0);
  }

  // 5. Edition-mismatch guard in boot() rejects mismatched manifest edition before any OPFS/archive call.
  {
    const h = makeBootHarness({ edition: 'historical', entry: 'f5-747-entry-mismatch.mjs' });
    globalThis.fetch = async url => {
      if (String(url).endsWith('config.json')) {
        return new Response(JSON.stringify(h.cfg), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('archive/manifest')) {
        return new Response(JSON.stringify({ version: 1, edition: 'source', files: h.files }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw Error(`unexpected fetch: ${url}`);
    };
    await assert.rejects(boot(h.doc), /edition changed/);
  }
});
