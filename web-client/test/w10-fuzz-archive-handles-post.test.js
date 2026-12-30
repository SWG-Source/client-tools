import assert from 'node:assert/strict';
import {
  linkSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  OPEN_READ,
  createArchiveHandlePool,
  formatStamp,
  makeHandleKey,
} from '../lib/native-archive-handles.js';

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

function makePayload(rng, size) {
  const buf = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 1) {
    buf[i] = Math.floor(rng() * 256);
  }
  return buf;
}

function makeTempDir(t, prefix = 'w10-fuzz-ah-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeArchiveFile(dir, name, content) {
  const path = join(dir, name);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  writeFileSync(path, bytes);
  const stat = lstatSync(path, { bigint: true });
  return {
    path,
    bytes,
    stat,
    stamp: formatStamp(stat),
    length: bytes.length,
    key: makeHandleKey(path, formatStamp(stat)),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function yieldMicrotasks(count = 1) {
  let p = Promise.resolve();
  for (let i = 0; i < count; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function yieldTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`DEADLOCK/HANG TIMEOUT after ${ms}ms: ${label}`));
    }, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function makeTrackedOpen({
  onBeforeRead,
  onAfterRead,
  onBeforeStat,
  onBeforeClose,
  shortReadMax = 0,
  eofFn,
  delayRng,
  throwOnOpenFn,
} = {}) {
  let opened = 0;
  let closed = 0;
  let live = 0;
  let maxLive = 0;
  let doubleCloses = 0;
  let readsAfterClose = 0;
  let statsAfterClose = 0;
  let nextId = 1;

  const openFn = async (path, flags) => {
    assert.equal(flags, OPEN_READ, 'openFn must always receive OPEN_READ');
    if (throwOnOpenFn) {
      const err = throwOnOpenFn(path);
      if (err !== undefined) throw err;
    }
    const real = await open(path, flags);
    const id = nextId++;
    opened += 1;
    live += 1;
    if (live > maxLive) maxLive = live;

    let isClosed = false;
    const origRead = real.read.bind(real);
    const origStat = real.stat.bind(real);
    const origClose = real.close.bind(real);

    return {
      stat: async (opts) => {
        if (isClosed) statsAfterClose += 1;
        if (onBeforeStat) {
          const override = await onBeforeStat({ id, path, opts });
          if (override !== undefined) return override;
        }
        return origStat(opts);
      },
      read: async (buf, offset, length, position) => {
        if (isClosed) readsAfterClose += 1;
        if (delayRng && delayRng() < 0.35) {
          await yieldMicrotasks(randInt(delayRng, 1, 3));
        }
        if (onBeforeRead) {
          await onBeforeRead({ id, path, offset, length, position });
        }
        if (eofFn && eofFn({ id, path, offset, length, position })) {
          return { bytesRead: 0, buffer: buf };
        }
        const readLen = shortReadMax > 0 ? Math.min(length, shortReadMax) : length;
        const res = await origRead(buf, offset, readLen, position);
        if (onAfterRead) {
          await onAfterRead({ id, path, offset, length, position, bytesRead: res.bytesRead });
        }
        return res;
      },
      close: async () => {
        if (isClosed) {
          doubleCloses += 1;
          return;
        }
        isClosed = true;
        if (onBeforeClose) {
          await onBeforeClose({ id, path });
        }
        try {
          return await origClose();
        } finally {
          closed += 1;
          live -= 1;
        }
      },
    };
  };

  return {
    openFn,
    snapshot() {
      return { opened, closed, live, maxLive, doubleCloses, readsAfterClose, statsAfterClose };
    },
  };
}

function makeFakeStat(base, overrides = {}) {
  return {
    dev: base.dev,
    ino: base.ino,
    size: base.size,
    mtimeNs: base.mtimeNs,
    ctimeNs: base.ctimeNs,
    nlink: base.nlink,
    isFile: () => true,
    isSymbolicLink: () => false,
    ...overrides,
  };
}

function assertPoolDrained(pool, tracker, label) {
  const s = pool.stats();
  assert.equal(s.closed, true, `${label}: pool must be marked closed`);
  assert.equal(s.open, 0, `${label}: leaked open handles (${s.open})`);
  assert.equal(s.poolSize, 0, `${label}: poolSize must be 0 (${s.poolSize})`);
  assert.equal(s.active, 0, `${label}: active must be 0 (${s.active})`);
  assert.equal(s.idle, 0, `${label}: idle must be 0 (${s.idle})`);
  assert.equal(s.deferredClose, 0, `${label}: deferredClose must be 0 (${s.deferredClose})`);
  assert.equal(s.catalogs, 0, `${label}: catalogs must be 0 (${s.catalogs})`);
  assert.equal(s.closes, s.opens, `${label}: closes (${s.closes}) !== opens (${s.opens})`);
  if (tracker) {
    const t = tracker.snapshot();
    assert.equal(t.doubleCloses, 0, `${label}: doubleCloses detected (${t.doubleCloses})`);
    assert.equal(t.readsAfterClose, 0, `${label}: readsAfterClose detected (${t.readsAfterClose})`);
    assert.equal(t.statsAfterClose, 0, `${label}: statsAfterClose detected (${t.statsAfterClose})`);
    assert.equal(t.live, 0, `${label}: live real FDs leaked (${t.live})`);
    assert.equal(t.closed, t.opened, `${label}: real closed (${t.closed}) !== real opened (${t.opened})`);
  }
}

const ALLOWED_ARCHIVE_CODES = new Set([
  'ERR_ARCHIVE_NOT_REGULAR',
  'ERR_ARCHIVE_CHANGED',
  'ERR_ARCHIVE_NLINK',
  'ERR_ARCHIVE_SIZE',
  'ERR_ARCHIVE_BOUNDS',
  'ERR_ARCHIVE_EOF',
  'ERR_ARCHIVE_NOT_PINNED',
  'ERR_ARCHIVE_CLOSED',
  'ERR_ARCHIVE_POOL_CLOSED',
  'ERR_ARCHIVE_POOL_EXHAUSTED',
  'ENOENT',
  'ELOOP',
  'EACCES',
  'EIO',
  'EFAULT',
]);

describe('W10 fuzz post: native-archive-handles verifyPathOnRead concurrency', () => {
  it('verifyPathOnRead: false (default and explicit) makes zero lstatFn calls on concurrent readAt() despite unlink/replace', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-default-');

    for (const [modeLabel, verifyOpt] of [['omitted', undefined], ['false', false]]) {
      const rng = mulberry32(verifyOpt === false ? 0x10c3a002 : 0x10c3a001);
      const files = [];
      for (let i = 0; i < 6; i += 1) {
        const size = randInt(rng, 32, 256);
        files.push(makeArchiveFile(dir, `def-${modeLabel}-${i}.tre`, makePayload(rng, size)));
      }
      const replacementTarget = join(dir, `def-${modeLabel}-replacement.tmp`);

      let readPhaseStarted = false;
      let lstatCallsDuringRead = 0;
      let lstatCallsTotal = 0;
      const tracker = makeTrackedOpen({ delayRng: rng });

      const options = {
        maxHandles: 8,
        needPreLstat: false,
        openFn: tracker.openFn,
        lstatFn: async () => {
          lstatCallsTotal += 1;
          if (readPhaseStarted) {
            lstatCallsDuringRead += 1;
            throw new Error(`lstatFn must never be called on readAt() when verifyPathOnRead=${String(verifyOpt)}`);
          }
          throw new Error('lstatFn must not be called when needPreLstat=false');
        },
      };
      if (verifyOpt !== undefined) options.verifyPathOnRead = verifyOpt;
      const pool = createArchiveHandlePool(options);
      t.after(() => pool.closeAll());

      // Pin every file into catalogs 0..2.
      const pinned = [];
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        const cid = `cat-${i % 3}`;
        const key = await pool.pin({ path: f.path, stamp: f.stamp, length: f.length }, cid);
        pinned.push({ ...f, key, cid });
      }

      // Now unlink half and atomically replace the other half on disk.
      for (let i = 0; i < pinned.length; i += 1) {
        const f = pinned[i];
        if (i % 2 === 0) {
          unlinkSync(f.path);
        } else {
          writeFileSync(replacementTarget, makePayload(rng, f.length));
          renameSync(replacementTarget, f.path);
        }
      }

      readPhaseStarted = true;
      const jobs = [];
      for (let op = 0; op < 120; op += 1) {
        const f = pick(rng, pinned);
        const offset = randInt(rng, 0, f.length);
        const len = randInt(rng, 0, f.length - offset);
        const expected = f.bytes.subarray(offset, offset + len);
        const action = rng();
        if (action < 0.78) {
          jobs.push(
            pool.readAt(f.key, offset, len).then((buf) => {
              assert.deepEqual(buf, expected, `${modeLabel}: pinned fd bytes must remain coherent after unlink/replace`);
            }),
          );
        } else if (action < 0.88) {
          jobs.push(pool.evictIdle().then(() => undefined));
        } else {
          jobs.push(pool.releaseCatalog(`cat-${randInt(rng, 0, 2)}`).then(() => undefined));
        }
      }

      // Accept only ERR_ARCHIVE_NOT_PINNED after concurrent evictIdle/releaseCatalog retired a key.
      const results = await withTimeout(Promise.allSettled(jobs), 5000, `default-${modeLabel} burst`);
      for (const r of results) {
        if (r.status === 'rejected') {
          assert.equal(r.reason?.code, 'ERR_ARCHIVE_NOT_PINNED', `${modeLabel}: unexpected error ${r.reason}`);
        }
      }

      assert.equal(lstatCallsTotal, 0, `${modeLabel}: expected 0 total lstat calls`);
      assert.equal(lstatCallsDuringRead, 0, `${modeLabel}: expected 0 readAt lstat calls`);

      await withTimeout(pool.closeAll(), 5000, `default-${modeLabel} closeAll`);
      assertPoolDrained(pool, tracker, `default-${modeLabel}`);
    }
  });

  it('adversarial concurrent fuzz with real unlink/replace/symlink-swap/hardlink under verifyPathOnRead: true', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-fsfuzz-');
    const seeds = [0x13579bdf, 0x2468ace0, 0xdeadbeef, 0xc0ffee42, 0x51a7b3c9, 0x99887766];
    let totalOps = 0;
    let totalReadOk = 0;
    let totalReadErr = 0;
    let totalLstatCalls = 0;
    let totalMutations = 0;

    for (let sIdx = 0; sIdx < seeds.length; sIdx += 1) {
      const seed = seeds[sIdx];
      const rng = mulberry32(seed);
      const maxHandles = randInt(rng, 1, 4);
      const fileCount = randInt(rng, 4, 7);
      const seedDir = join(dir, `seed-${sIdx}`);
      const decoy = makeArchiveFile(dir, `decoy-${sIdx}.tre`, makePayload(rng, 192));
      const stagingPath = join(dir, `staging-${sIdx}.tmp`);

      // Seed files live in their own namespace inside dir.
      const files = [];
      for (let i = 0; i < fileCount; i += 1) {
        const size = randInt(rng, 24, 192);
        const f = makeArchiveFile(dir, `s${sIdx}-f${i}.tre`, makePayload(rng, size));
        files.push({
          ...f,
          hardlinks: [],
          state: 'clean', // clean | unlinked | replaced | symlink | hardlink
        });
      }

      const cleanupExtra = () => {
        for (const f of files) {
          while (f.hardlinks.length > 0) {
            const hl = f.hardlinks.pop();
            try { unlinkSync(hl); } catch { /* already gone */ }
          }
        }
        try { unlinkSync(stagingPath); } catch { /* already gone */ }
      };

      const mutateFile = (f, kind) => {
        totalMutations += 1;
        try {
          if (kind === 'unlink') {
            unlinkSync(f.path);
            f.state = 'unlinked';
          } else if (kind === 'replace') {
            writeFileSync(stagingPath, makePayload(rng, f.length));
            renameSync(stagingPath, f.path);
            f.state = 'replaced';
          } else if (kind === 'symlink') {
            try { unlinkSync(f.path); } catch { /* may not exist */ }
            symlinkSync(rng() < 0.8 ? decoy.path : join(dir, `dangling-${seedDir.length}.tre`), f.path);
            f.state = 'symlink';
          } else if (kind === 'hardlink') {
            const hl = join(dir, `s${sIdx}-hl-${totalMutations}.tre`);
            linkSync(f.path, hl);
            f.hardlinks.push(hl);
            f.state = 'hardlink';
          } else if (kind === 'unlink-hardlink') {
            const hl = f.hardlinks.pop();
            if (hl) unlinkSync(hl);
            if (f.hardlinks.length === 0 && f.state === 'hardlink') f.state = 'clean';
          }
        } catch {
          // Concurrent mutations on the same path can legitimately hit ENOENT/EEXIST.
        }
      };

      let midReadMutationArmed = false;
      const tracker = makeTrackedOpen({
        delayRng: rng,
        shortReadMax: rng() < 0.5 ? randInt(rng, 3, 17) : 0,
        onAfterRead: async () => {
          if (midReadMutationArmed) {
            midReadMutationArmed = false;
            const target = pick(rng, files);
            mutateFile(target, pick(rng, ['unlink', 'replace', 'symlink', 'hardlink']));
          }
        },
      });

      let seedLstatCalls = 0;
      let seedReadOk = 0;
      const pool = createArchiveHandlePool({
        maxHandles,
        maxReadBytes: 256,
        verifyPathOnRead: true,
        openFn: tracker.openFn,
        lstatFn: async (path, opts) => {
          seedLstatCalls += 1;
          totalLstatCalls += 1;
          if (rng() < 0.2) await yieldMicrotasks(randInt(rng, 1, 2));
          return lstatSync(path, opts);
        },
      });

      const pending = [];
      let closeTriggered = false;
      const catalogs = ['cat-a', 'cat-b', 'cat-c'];
      const opsCount = 130;

      for (let op = 0; op < opsCount; op += 1) {
        totalOps += 1;
        const f = pick(rng, files);
        const r = rng();

        if (r < 0.48) {
          // Concurrent readAt by entry object or pinned key.
          const useKey = rng() < 0.4;
          const badBounds = rng() < 0.05;
          const offset = badBounds ? f.length + 5 : randInt(rng, 0, f.length);
          const len = badBounds ? 4 : randInt(rng, 0, f.length - offset);
          const expected = badBounds ? null : f.bytes.subarray(offset, offset + len);
          const spec = useKey
            ? f.key
            : {
                path: f.path,
                stamp: f.stamp,
                length: rng() < 0.05 ? f.length + 1 : f.length,
              };
          const readOpts = rng() < 0.6 ? { catalogId: pick(rng, catalogs) } : {};
          if (rng() < 0.12) midReadMutationArmed = true;

          pending.push(
            withTimeout(pool.readAt(spec, offset, len, readOpts), 5000, `seed=${seed} op=${op} readAt`).then(
              (buf) => {
                totalReadOk += 1;
                seedReadOk += 1;
                assert.equal(badBounds, false, `seed=${seed}: bad bounds must not succeed`);
                assert.deepEqual(buf, expected, `seed=${seed}: corrupted/swapped bytes returned`);
              },
              (err) => {
                totalReadErr += 1;
                assert.ok(
                  err && ALLOWED_ARCHIVE_CODES.has(err.code),
                  `seed=${seed}: unexpected error code ${String(err?.code)} (${err?.message})`,
                );
                if (closeTriggered) {
                  // No requirement that it MUST be pool-closed because already-acquired ops can finish/fail.
                }
              },
            ),
          );
        } else if (r < 0.60) {
          const cid = pick(rng, catalogs);
          pending.push(
            withTimeout(
              pool.pin({ path: f.path, stamp: f.stamp, length: f.length }, cid),
              5000,
              `seed=${seed} op=${op} pin`,
            ).catch((err) => {
              assert.ok(
                err && ALLOWED_ARCHIVE_CODES.has(err.code),
                `seed=${seed}: unexpected pin error code ${String(err?.code)}`,
              );
            }),
          );
        } else if (r < 0.66) {
          try {
            pool.attachCatalog(pick(rng, catalogs), [{ path: f.path, stamp: f.stamp }]);
          } catch (err) {
            assert.equal(err?.code, 'ERR_ARCHIVE_POOL_CLOSED');
          }
        } else if (r < 0.74) {
          pending.push(
            withTimeout(pool.releaseCatalog(pick(rng, catalogs)), 5000, `seed=${seed} op=${op} releaseCatalog`),
          );
        } else if (r < 0.80) {
          pending.push(
            withTimeout(pool.evictIdle(), 5000, `seed=${seed} op=${op} evictIdle`),
          );
        } else if (r < 0.97) {
          const mutKind = f.hardlinks.length > 0 && rng() < 0.4
            ? 'unlink-hardlink'
            : pick(rng, ['unlink', 'replace', 'symlink', 'hardlink']);
          mutateFile(f, mutKind);
        } else if (!closeTriggered && op > 70) {
          closeTriggered = true;
          pending.push(withTimeout(pool.closeAll(), 5000, `seed=${seed} mid closeAll`));
          pending.push(withTimeout(pool.closeAll(), 5000, `seed=${seed} mid closeAll #2`));
        }

        if (op % 7 === 0) {
          await yieldMicrotasks(1);
        }
      }

      // Always converge via concurrent idempotent closeAll() calls.
      const c1 = withTimeout(pool.closeAll(), 5000, `seed=${seed} final closeAll #1`);
      const c2 = withTimeout(pool.closeAll(), 5000, `seed=${seed} final closeAll #2`);
      await withTimeout(Promise.all([...pending, c1, c2]), 5000, `seed=${seed} converge`);

      // Post-close operations must reject cleanly.
      const sample = files[0];
      await assert.rejects(() => pool.readAt({ path: sample.path, stamp: sample.stamp }, 0, 1), {
        code: 'ERR_ARCHIVE_POOL_CLOSED',
      });
      await assert.rejects(() => pool.pin({ path: sample.path, stamp: sample.stamp }, 'cat-post'), {
        code: 'ERR_ARCHIVE_POOL_CLOSED',
      });

      assertPoolDrained(pool, tracker, `fsfuzz seed=${seed}`);
      assert.ok(seedLstatCalls > 0 || seedReadOk === 0, `seed=${seed}: verifyPathOnRead must invoke lstatFn before returning data`);
      cleanupExtra();
    }

    assert.ok(totalOps >= 780);
    assert.ok(totalReadOk > 0, `expected some successful reads, got ${totalReadOk}`);
    assert.ok(totalReadErr > 0, `expected injected faults to reject reads, got ${totalReadErr}`);
    assert.ok(totalLstatCalls > 0, `expected lstatFn calls under verifyPathOnRead: true`);
    assert.ok(totalMutations > 0, `expected real FS mutations`);
  });

  it('mocked throwing & adversarial lstatFn fuzz under concurrent readAt/releaseCatalog/evictIdle/closeAll', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-mocklstat-');
    const seeds = [0x01234567, 0x89abcdef, 0x11223344, 0x55667788, 0xaabbccdd, 0x0f1e2d3c, 0x77777777, 0x42424242];
    let syncThrows = 0;
    let asyncRejects = 0;
    let spoofedStats = 0;
    let nonErrorThrows = 0;
    let okReads = 0;
    let retiredVerified = 0;

    for (let sIdx = 0; sIdx < seeds.length; sIdx += 1) {
      const seed = seeds[sIdx];
      const rng = mulberry32(seed);
      const maxHandles = randInt(rng, 1, 3);
      const files = [];
      for (let i = 0; i < 5; i += 1) {
        files.push(makeArchiveFile(dir, `m${sIdx}-f${i}.tre`, makePayload(rng, randInt(rng, 32, 128))));
      }

      // Per-path deterministic fault mode.
      const faultByPath = new Map();
      const setFault = (path, mode) => faultByPath.set(path, mode);
      const clearFaults = () => faultByPath.clear();

      const customErr = (code, msg) => {
        const e = new Error(msg);
        e.code = code;
        return e;
      };

      const maybeInjectFault = (path, phase) => {
        const mode = faultByPath.get(path) ?? 'healthy';
        if (mode === 'healthy') return { action: 'real' };
        if (mode === 'before-only' && phase !== 'before') return { action: 'real' };
        if (mode === 'after-only' && phase !== 'after') return { action: 'real' };

        const kind = mode === 'before-only' || mode === 'after-only' ? 'async-eio' : mode;
        if (kind === 'sync-throw') {
          syncThrows += 1;
          throw customErr('EIO', `sync lstat throw on ${phase}`);
        }
        if (kind === 'sync-non-error') {
          syncThrows += 1;
          nonErrorThrows += 1;
          throw 'SYNC_RAW_STRING_THROW';
        }
        if (kind === 'async-enoent') {
          asyncRejects += 1;
          return { action: 'reject', err: customErr('ENOENT', 'mock enoent') };
        }
        if (kind === 'async-eloop') {
          asyncRejects += 1;
          return { action: 'reject', err: customErr('ELOOP', 'mock eloop') };
        }
        if (kind === 'async-eio') {
          asyncRejects += 1;
          return { action: 'reject', err: customErr('EIO', 'mock eio') };
        }
        if (kind === 'async-non-error') {
          asyncRejects += 1;
          nonErrorThrows += 1;
          return { action: 'reject', err: { code: 'EFAULT', raw: true } };
        }
        if (kind === 'null-stat') {
          spoofedStats += 1;
          return { action: 'return', value: null };
        }
        if (kind === 'symlink-spoof') {
          spoofedStats += 1;
          const real = lstatSync(path, { bigint: true });
          return { action: 'return', value: makeFakeStat(real, { isFile: () => true, isSymbolicLink: () => true }) };
        }
        if (kind === 'hardlink-spoof') {
          spoofedStats += 1;
          const real = lstatSync(path, { bigint: true });
          return { action: 'return', value: makeFakeStat(real, { nlink: 2n }) };
        }
        if (kind === 'unlinked-spoof') {
          spoofedStats += 1;
          const real = lstatSync(path, { bigint: true });
          return { action: 'return', value: makeFakeStat(real, { nlink: 0n }) };
        }
        if (kind === 'ctime-spoof') {
          spoofedStats += 1;
          const real = lstatSync(path, { bigint: true });
          return { action: 'return', value: makeFakeStat(real, { ctimeNs: real.ctimeNs + 1n }) };
        }
        if (kind === 'ino-spoof') {
          spoofedStats += 1;
          const real = lstatSync(path, { bigint: true });
          return { action: 'return', value: makeFakeStat(real, { ino: real.ino + 1n }) };
        }
        if (kind === 'empty-obj') {
          spoofedStats += 1;
          return { action: 'return', value: {} };
        }
        return { action: 'real' };
      };

      const callSeq = new Map();
      const lstatFn = (path, opts) => {
        const seq = (callSeq.get(path) ?? 0) + 1;
        callSeq.set(path, seq);
        const phase = seq % 2 === 1 ? 'before' : 'after';

        // Synchronous throws happen BEFORE returning a Promise!
        const decision = maybeInjectFault(path, phase);
        if (decision.action === 'reject') {
          return Promise.resolve().then(() => Promise.reject(decision.err));
        }
        if (decision.action === 'return') {
          return rng() < 0.5
            ? Promise.resolve(decision.value)
            : Promise.resolve().then(() => decision.value);
        }
        const real = lstatSync(path, opts);
        return rng() < 0.4 ? Promise.resolve().then(() => real) : Promise.resolve(real);
      };

      const tracker = makeTrackedOpen({ delayRng: rng });
      const pool = createArchiveHandlePool({
        maxHandles,
        verifyPathOnRead: true,
        needPreLstat: sIdx % 2 === 1,
        openFn: tracker.openFn,
        lstatFn,
      });

      const faultModes = [
        'healthy',
        'sync-throw',
        'sync-non-error',
        'async-enoent',
        'async-eloop',
        'async-eio',
        'async-non-error',
        'null-stat',
        'symlink-spoof',
        'hardlink-spoof',
        'unlinked-spoof',
        'ctime-spoof',
        'ino-spoof',
        'empty-obj',
        'before-only',
        'after-only',
      ];

      // Run 50 concurrent waves per seed.
      const wavePromises = [];
      for (let w = 0; w < 50; w += 1) {
        const batchSize = randInt(rng, 2, 6);
        // Occasionally configure deterministic fault on a random file.
        if (rng() < 0.65) {
          setFault(pick(rng, files).path, pick(rng, faultModes));
        } else {
          clearFaults();
        }
        callSeq.clear();

        for (let b = 0; b < batchSize; b += 1) {
          const f = pick(rng, files);
          const action = rng();
          if (action < 0.68) {
            const offset = randInt(rng, 0, f.length - 1);
            const len = randInt(rng, 1, f.length - offset);
            const expected = f.bytes.subarray(offset, offset + len);
            const spec = rng() < 0.35 ? f.key : { path: f.path, stamp: f.stamp, length: f.length };
            wavePromises.push(
              withTimeout(
                pool.readAt(spec, offset, len, { catalogId: `c-${randInt(rng, 0, 2)}` }),
                5000,
                `mock seed=${seed} w=${w} b=${b} readAt`,
              ).then(
                (buf) => {
                  okReads += 1;
                  assert.deepEqual(buf, expected, `mock seed=${seed}: unexpected payload bytes`);
                },
                (err) => {
                  // Sync/async non-Error throws pass straight through.
                  if (err === 'SYNC_RAW_STRING_THROW') return;
                  assert.ok(
                    err && ALLOWED_ARCHIVE_CODES.has(err.code),
                    `mock seed=${seed}: unexpected error ${String(err?.code ?? err)}`,
                  );
                },
              ),
            );
          } else if (action < 0.80) {
            wavePromises.push(
              withTimeout(
                pool.releaseCatalog(`c-${randInt(rng, 0, 2)}`),
                5000,
                `mock seed=${seed} w=${w} releaseCatalog`,
              ),
            );
          } else if (action < 0.92) {
            wavePromises.push(
              withTimeout(pool.evictIdle(), 5000, `mock seed=${seed} w=${w} evictIdle`),
            );
          } else {
            wavePromises.push(
              withTimeout(
                pool.pin({ path: f.path, stamp: f.stamp, length: f.length }, `c-${randInt(rng, 0, 2)}`),
                5000,
                `mock seed=${seed} w=${w} pin`,
              ).catch((err) => {
                if (err === 'SYNC_RAW_STRING_THROW') return;
                assert.ok(err && ALLOWED_ARCHIVE_CODES.has(err.code));
              }),
            );
          }
        }
        await yieldMicrotasks(1);
      }

      await withTimeout(Promise.all(wavePromises), 5000, `mock seed=${seed} waves`);
      await yieldTurn();

      // Verify a single failing read retires the entry cleanly so key lookup rejects.
      const probe = files[0];
      clearFaults();
      const probeKey = await withTimeout(
        pool.pin({ path: probe.path, stamp: probe.stamp, length: probe.length }, 'c-probe'),
        5000,
        `mock seed=${seed} probe pin`,
      );
      setFault(probe.path, 'sync-throw');
      await withTimeout(
        assert.rejects(() => pool.readAt(probeKey, 0, 4), { code: 'EIO' }),
        5000,
        `mock seed=${seed} probe failing read`,
      );
      await yieldTurn();
      await withTimeout(
        assert.rejects(() => pool.readAt(probeKey, 0, 4), { code: 'ERR_ARCHIVE_NOT_PINNED' }),
        5000,
        `mock seed=${seed} probe retired check`,
      );
      retiredVerified += 1;

      await withTimeout(pool.closeAll(), 5000, `mock seed=${seed} closeAll`);
      assertPoolDrained(pool, tracker, `mocklstat seed=${seed}`);
    }

    assert.ok(syncThrows > 0, `expected sync throws, got ${syncThrows}`);
    assert.ok(asyncRejects > 0, `expected async rejections, got ${asyncRejects}`);
    assert.ok(spoofedStats > 0, `expected spoofed stats, got ${spoofedStats}`);
    assert.ok(nonErrorThrows > 0, `expected non-Error throws, got ${nonErrorThrows}`);
    assert.ok(okReads > 0, `expected successful reads, got ${okReads}`);
    assert.equal(retiredVerified, seeds.length);
  });

  it('finally refCount-before-retireEntry deadlock check: single & shared in-flight readers with before/after failures and closeAll()', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-deadlock-');
    const rng = mulberry32(0x5f3759df);
    const f1 = makeArchiveFile(dir, 'shared.tre', makePayload(rng, 128));

    // Case A: Single reader failing on beforePath / afterPath / sync throw never hangs.
    for (const failMode of ['before-reject', 'before-sync', 'after-reject', 'after-sync']) {
      let calls = 0;
      const tracker = makeTrackedOpen();
      const pool = createArchiveHandlePool({
        verifyPathOnRead: true,
        openFn: tracker.openFn,
        lstatFn: (path, opts) => {
          calls += 1;
          const isTarget =
            (failMode.startsWith('before') && calls === 1) ||
            (failMode.startsWith('after') && calls === 2);
          if (isTarget) {
            const err = new Error(`injected ${failMode}`);
            err.code = 'EIO';
            if (failMode.endsWith('sync')) throw err;
            return Promise.reject(err);
          }
          return Promise.resolve(lstatSync(path, opts));
        },
      });

      const key = await pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'cat-1');
      await withTimeout(
        assert.rejects(() => pool.readAt(key, 0, 32), { code: 'EIO' }),
        3000,
        `case A ${failMode} readAt`,
      );
      await yieldTurn();
      assert.equal(pool.stats().open, 0, `case A ${failMode}: entry must close immediately after refCount drops to 0`);
      await withTimeout(pool.closeAll(), 3000, `case A ${failMode} closeAll`);
      assert.equal(pool.stats().closes, pool.stats().opens, `case A ${failMode}: closes === opens after closeAll`);
      assertPoolDrained(pool, tracker, `case A ${failMode}`);
    }

    // Case B: Two concurrent readers share one entry (refCount === 2).
    // Reader 1 fails beforePath while Reader 2 is paused inside handle.read().
    // Reader 1 must reject without deadlocking; fd MUST stay open until Reader 2 finishes.
    const readGate = deferred();
    const lstatGate = deferred();
    let readEntered = deferred();
    let reader1Done = false;
    let closeStarted = false;
    let lstatIdx = 0;

    const trackerB = makeTrackedOpen({
      onBeforeRead: async () => {
        readEntered.resolve();
        await readGate.promise;
      },
      onBeforeClose: async () => {
        closeStarted = true;
      },
    });
    const poolB = createArchiveHandlePool({
      verifyPathOnRead: true,
      openFn: trackerB.openFn,
      lstatFn: async (path, opts) => {
        lstatIdx += 1;
        const idx = lstatIdx;
        // Reader 2 enters lstat first (idx 1) and succeeds; Reader 1 (idx 2) blocks then throws.
        if (idx === 2) {
          await lstatGate.promise;
          const err = new Error('reader1 lstat failed');
          err.code = 'ELOOP';
          throw err;
        }
        return lstatSync(path, opts);
      },
    });

    const keyB = await poolB.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'cat-shared');
    const r2 = poolB.readAt(keyB, 0, 64);
    await withTimeout(readEntered.promise, 3000, 'case B reader2 entered read');
    const r1 = poolB.readAt(keyB, 0, 64).then(
      () => {
        throw new Error('reader1 must fail');
      },
      (err) => {
        reader1Done = true;
        return err;
      },
    );

    // Let reader1 hit lstatGate, then fail reader1 while reader2 is still inside handle.read().
    await yieldMicrotasks(4);
    lstatGate.resolve();
    const r1Err = await withTimeout(r1, 3000, 'case B reader1 rejects immediately');
    assert.equal(reader1Done, true);
    assert.equal(r1Err.code, 'ELOOP');

    // While reader2 is still active, fd MUST NOT be closed yet and must show deferredClose === 1.
    await yieldTurn();
    assert.equal(closeStarted, false, 'case B: fd must not close while reader2 is still active');
    assert.equal(poolB.stats().poolSize, 0, 'case B: retired entry must be removed from live map');
    assert.equal(poolB.stats().deferredClose, 1, 'case B: retired entry with active reader2 must be deferredClose');
    assert.equal(poolB.stats().open, 1, 'case B: fd remains open until reader2 finishes');

    // Concurrent releaseCatalog, evictIdle, and closeAll must not deadlock.
    const relP = poolB.releaseCatalog('cat-shared');
    const evictP = poolB.evictIdle();
    const closeP = poolB.closeAll();
    await yieldTurn();
    assert.equal(closeStarted, false, 'case B: closeAll must await reader2');

    // Unblock reader2 -> it finishes cleanly, then fd closes exactly once.
    readGate.resolve();
    const [r2Buf, relCount, evictCount] = await withTimeout(
      Promise.all([r2, relP, evictP, closeP]),
      3000,
      'case B converge',
    );
    assert.deepEqual(r2Buf, f1.bytes.subarray(0, 64));
    assert.equal(relCount, 0);
    assert.equal(evictCount, 0);
    assert.equal(closeStarted, true);
    assertPoolDrained(poolB, trackerB, 'case B');
  });

  it('saturated ephemeral burst under verifyPathOnRead: true with handle.stat() & lstatFn failures closes every FD', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-ephemeral-');
    const rng = mulberry32(0xabcdef01);
    const files = [];
    for (let i = 0; i < 10; i += 1) {
      files.push(makeArchiveFile(dir, `eph-${i}.tre`, makePayload(rng, 96)));
    }

    const startGate = deferred();
    let activeOpens = 0;
    let maxSeenOpens = 0;
    const tracker = makeTrackedOpen({
      onBeforeRead: async () => {
        activeOpens += 1;
        if (activeOpens > maxSeenOpens) maxSeenOpens = activeOpens;
        await startGate.promise;
        activeOpens -= 1;
      },
      onBeforeStat: async ({ path }) => {
        const idx = files.findIndex((f) => f.path === path);
        // Inject strict-check failures on pinned fd stat for selected entries.
        if (idx === 2) return makeFakeStat(files[idx].stat, { ctimeNs: files[idx].stat.ctimeNs + 5n });
        if (idx === 5) return makeFakeStat(files[idx].stat, { nlink: 0n });
        if (idx === 8) return makeFakeStat(files[idx].stat, { isFile: () => true, isSymbolicLink: () => true });
        return undefined;
      },
    });

    const pool = createArchiveHandlePool({
      maxHandles: 1,
      verifyPathOnRead: true,
      openFn: tracker.openFn,
      lstatFn: async (path, opts) => {
        const idx = files.findIndex((f) => f.path === path);
        if (idx === 3) {
          const e = new Error('mock lstat fail');
          e.code = 'EACCES';
          throw e;
        }
        if (idx === 6) {
          return makeFakeStat(files[idx].stat, { nlink: 2n });
        }
        return lstatSync(path, opts);
      },
    });

    const jobs = files.map((f, idx) =>
      withTimeout(
        pool.readAt({ path: f.path, stamp: f.stamp, length: f.length }, 0, f.length, { catalogId: `eph-${idx % 3}` }),
        5000,
        `eph read ${idx}`,
      ).then(
        (buf) => ({ ok: true, idx, buf }),
        (err) => ({ ok: false, idx, code: err?.code }),
      ),
    );

    await yieldTurn();
    const closeP = withTimeout(pool.closeAll(), 5000, 'eph closeAll');
    startGate.resolve();
    const results = await withTimeout(Promise.all(jobs), 5000, 'eph jobs');
    await closeP;

    const byIdx = new Map(results.map((r) => [r.idx, r]));
    // Failed entries must reject with strict verifyPathOnRead codes.
    assert.equal(byIdx.get(2).ok, false);
    assert.equal(byIdx.get(2).code, 'ERR_ARCHIVE_CHANGED');
    assert.equal(byIdx.get(3).ok, false);
    assert.equal(byIdx.get(3).code, 'EACCES');
    assert.equal(byIdx.get(5).ok, false);
    assert.equal(byIdx.get(5).code, 'ERR_ARCHIVE_NLINK');
    assert.equal(byIdx.get(6).ok, false);
    assert.equal(byIdx.get(6).code, 'ERR_ARCHIVE_NLINK');
    assert.equal(byIdx.get(8).ok, false);
    assert.equal(byIdx.get(8).code, 'ERR_ARCHIVE_NOT_REGULAR');

    // Healthy entries must return exact payload bytes.
    for (const okIdx of [0, 1, 4, 7, 9]) {
      assert.equal(byIdx.get(okIdx).ok, true, `expected idx ${okIdx} to succeed`);
      assert.deepEqual(byIdx.get(okIdx).buf, files[okIdx].bytes);
    }

    assertPoolDrained(pool, tracker, 'ephemeral burst');
  });

  it('verifyPathOnRead: true enforces ctimeNs and nlink===0n on handle.stat() unlike default false', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-strict-');
    const f = makeArchiveFile(dir, 'strict.tre', 'STRICT-CHECK-PAYLOAD-0123456789');

    for (const mode of ['ctime', 'nlink0', 'stat-throw', 'eof']) {
      let mutateStat = false;
      let eof = false;
      const tracker = makeTrackedOpen({
        onBeforeStat: async () => {
          if (!mutateStat) return undefined;
          if (mode === 'ctime') return makeFakeStat(f.stat, { ctimeNs: f.stat.ctimeNs + 1n });
          if (mode === 'nlink0') return makeFakeStat(f.stat, { nlink: 0n });
          if (mode === 'stat-throw') {
            const err = new Error('fstat boom');
            err.code = 'EIO';
            throw err;
          }
          return undefined;
        },
        eofFn: () => eof,
      });
      const pool = createArchiveHandlePool({
        verifyPathOnRead: true,
        openFn: tracker.openFn,
        lstatFn: async (p, opts) => lstatSync(p, opts),
      });

      const key = await pool.pin({ path: f.path, stamp: f.stamp, length: f.length }, 'c-strict');
      assert.deepEqual(await pool.readAt(key, 0, 6), Buffer.from('STRICT'));

      if (mode === 'eof') eof = true;
      else mutateStat = true;

      const expectedCode =
        mode === 'ctime' ? 'ERR_ARCHIVE_CHANGED'
        : mode === 'nlink0' ? 'ERR_ARCHIVE_NLINK'
        : mode === 'stat-throw' ? 'EIO'
        : 'ERR_ARCHIVE_EOF';
      await assert.rejects(() => pool.readAt(key, 0, 6), { code: expectedCode });
      await yieldTurn();
      assert.equal(pool.stats().open, 0, `strict mode=${mode}: entry must retire and close`);
      await assert.rejects(() => pool.readAt(key, 0, 6), { code: 'ERR_ARCHIVE_NOT_PINNED' });
      await pool.closeAll();
      assertPoolDrained(pool, tracker, `strict mode=${mode}`);
    }
  });

  it('verifyPathOnRead: true with needPreLstat: true and atomic replace during beforePath never leaks or returns replacement bytes', async (t) => {
    const dir = makeTempDir(t, 'w10-ah-prelstat-');
    const origBytes = Buffer.from('ORIG-INODE-CONTENT-0123456789ABCDEF');
    const replBytes = Buffer.from('REPL-INODE-CONTENT-ZYXWVUTSRQPONMLK');
    const f = makeArchiveFile(dir, 'swap.tre', origBytes);
    const staging = join(dir, 'swap.tre.tmp');

    // 1. Throwing pre-open lstatFn (sync & async) with needPreLstat: true + verifyPathOnRead: true.
    for (const isSync of [true, false]) {
      const tracker = makeTrackedOpen();
      const pool = createArchiveHandlePool({
        verifyPathOnRead: true,
        needPreLstat: true,
        openFn: tracker.openFn,
        lstatFn: () => {
          const err = new Error(`pre-lstat ${isSync ? 'sync' : 'async'} fail`);
          err.code = 'EACCES';
          if (isSync) throw err;
          return Promise.reject(err);
        },
      });
      await withTimeout(
        assert.rejects(() => pool.readAt({ path: f.path, stamp: f.stamp }, 0, 8), { code: 'EACCES' }),
        3000,
        `pre-lstat ${isSync ? 'sync' : 'async'}`,
      );
      await withTimeout(pool.closeAll(), 3000, `pre-lstat closeAll ${isSync ? 'sync' : 'async'}`);
      assertPoolDrained(pool, tracker, `pre-lstat ${isSync ? 'sync' : 'async'}`);
    }

    // 2. Atomic replace paused inside beforePath lstatFn rejects and never returns replacement bytes.
    const gate = deferred();
    const entered = deferred();
    let lstatCalls = 0;
    const tracker = makeTrackedOpen();
    const pool = createArchiveHandlePool({
      verifyPathOnRead: true,
      openFn: tracker.openFn,
      lstatFn: async (path, opts) => {
        lstatCalls += 1;
        if (lstatCalls === 1) {
          entered.resolve();
          await gate.promise;
        }
        return lstatSync(path, opts);
      },
    });
    const key = await pool.pin({ path: f.path, stamp: f.stamp, length: f.length }, 'cat-swap');
    const readP = pool.readAt(key, 0, origBytes.length);
    await withTimeout(entered.promise, 3000, 'beforePath entered');
    writeFileSync(staging, replBytes);
    renameSync(staging, f.path);
    gate.resolve();
    await withTimeout(
      assert.rejects(
        () => readP,
        (err) => err && (err.code === 'ERR_ARCHIVE_CHANGED' || err.code === 'ERR_ARCHIVE_NLINK'),
      ),
      3000,
      'beforePath replace rejection',
    );
    await yieldTurn();
    assert.equal(pool.stats().poolSize, 0);
    await withTimeout(pool.closeAll(), 3000, 'beforePath replace closeAll');
    assertPoolDrained(pool, tracker, 'beforePath atomic replace');
  });
});
