import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import {
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  closeSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_MAX_HANDLES,
  DEFAULT_MAX_READ_BYTES,
  OPEN_READ,
  createArchiveHandlePool,
  formatStamp,
  makeHandleKey,
  parseStamp,
} from '../lib/native-archive-handles.js';

function makeTempDir(t, prefix = 'w7-files28-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeArchiveFile(dir, name, content) {
  const path = join(dir, name);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  writeFileSync(path, buf);
  const stat = lstatSync(path, { bigint: true });
  return {
    path,
    bytes: buf,
    stat,
    stamp: formatStamp(stat),
    length: buf.length,
  };
}

function makeFifo(fifoPath) {
  return spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' }).status === 0;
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

test('FILES-28: exports match contract and use O_RDONLY | O_NOFOLLOW | O_NONBLOCK', () => {
  assert.equal(DEFAULT_MAX_HANDLES, 64);
  assert.equal(DEFAULT_MAX_READ_BYTES, 16 * 1024 * 1024);
  assert.equal(
    OPEN_READ,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  assert.throws(() => createArchiveHandlePool({ maxHandles: 0 }), RangeError);
  assert.throws(() => createArchiveHandlePool({ maxHandles: -1 }), RangeError);
  assert.throws(() => createArchiveHandlePool({ maxHandles: 1.5 }), RangeError);
  assert.throws(() => createArchiveHandlePool({ maxReadBytes: -1 }), RangeError);
  assert.throws(() => parseStamp('bad-stamp'), { code: 'ERR_ARCHIVE_STAMP' });
  assert.throws(() => makeHandleKey('relative/path.tre', '1:2:3:4:5'), { code: 'ERR_ARCHIVE_PATH' });
  assert.throws(() => makeHandleKey('/tmp/a\0b.tre', '1:2:3:4:5'), { code: 'ERR_ARCHIVE_PATH' });
});

test('FILES-28: real temp-file unlink + replace keeps pinned reads coherent while new catalog reads replacement', async (t) => {
  const dir = makeTempDir(t);
  const originalBytes = Buffer.from('ORIGINAL-ARCHIVE-PAYLOAD-0123456789ABCDEF');
  const replacementBytes = Buffer.from('REPLACEMENT-DATA-PAYLOAD-ZYXWVUTSRQPONMLK');
  assert.equal(originalBytes.length, replacementBytes.length);

  const original = makeArchiveFile(dir, 'sample.tre', originalBytes);
  const stagingPath = join(dir, 'sample.tre.new');
  writeFileSync(stagingPath, replacementBytes);

  let lstatCalls = 0;
  const pool = createArchiveHandlePool({
    lstatFn: async () => {
      lstatCalls += 1;
      throw new Error('lstat should not be called on pinned reads');
    },
  });
  t.after(() => pool.closeAll());

  // Pin and read from catalog 1 before replacement.
  const keyV1 = await pool.pin({ path: original.path, stamp: original.stamp, length: original.length }, 'cat-1');
  const firstRead = await pool.readAt(keyV1, 0, 16);
  assert.deepEqual(firstRead, originalBytes.subarray(0, 16));

  // Atomically replace sample.tre on disk (original inode is unlinked: nlink 1n -> 0n, ctimeNs updated).
  renameSync(stagingPath, original.path);
  const replacementStat = lstatSync(original.path, { bigint: true });
  const replacementStamp = formatStamp(replacementStat);
  assert.notEqual(replacementStamp, original.stamp);

  // Subsequent read on the pinned key MUST return original bytes and never call lstat(path).
  const secondRead = await pool.readAt(keyV1, 16, originalBytes.length - 16);
  assert.deepEqual(secondRead, originalBytes.subarray(16));
  const fullPinnedRead = await pool.readAt(keyV1, 0, originalBytes.length);
  assert.deepEqual(fullPinnedRead, originalBytes);

  // Unlink the replacement file too — pinned fd v1 must STILL read coherently.
  unlinkSync(original.path);
  assert.deepEqual(await pool.readAt(keyV1, 0, 8), originalBytes.subarray(0, 8));

  // Recreate at the same path with replacement content for catalog 2.
  writeFileSync(original.path, replacementBytes);
  const v2Stat = lstatSync(original.path, { bigint: true });
  const v2Entry = { path: original.path, stamp: formatStamp(v2Stat), length: replacementBytes.length };
  const v2Read = await pool.readAt(v2Entry, 0, replacementBytes.length, { catalogId: 'cat-2' });
  assert.deepEqual(v2Read, replacementBytes);

  // Verify cat-1 STILL returns original bytes while cat-2 returns replacement bytes.
  assert.deepEqual(await pool.readAt(keyV1, 0, originalBytes.length), originalBytes);
  assert.deepEqual(await pool.readAt(v2Entry, 0, replacementBytes.length, { catalogId: 'cat-2' }), replacementBytes);
  assert.equal(lstatCalls, 0);

  // Release cat-1: v1 closes cleanly, cat-2 stays open and readable.
  const closedCount = await pool.releaseCatalog('cat-1');
  assert.equal(closedCount, 1);
  await assert.rejects(() => pool.readAt(keyV1, 0, 4), { code: 'ERR_ARCHIVE_NOT_PINNED' });
  assert.deepEqual(await pool.readAt(v2Entry, 0, replacementBytes.length, { catalogId: 'cat-2' }), replacementBytes);

  await pool.closeAll();
  const s = pool.stats();
  assert.equal(s.open, 0);
  assert.equal(s.poolSize, 0);
  assert.equal(s.active, 0);
  assert.equal(s.closes, s.opens);
});

test('FILES-28: after atomic swap, fresh open with old stamp is refused while pinned running handle keeps serving original bytes', async (t) => {
  const dir = makeTempDir(t);
  const originalBytes = Buffer.from('ORIGINAL-V1-ARCHIVE-BYTES-0123456789');
  const replacementBytes = Buffer.from('SWAPPED!-V2-ARCHIVE-BYTES-9876543210');
  const original = makeArchiveFile(dir, 'sample.tre', originalBytes);
  const staging = makeArchiveFile(dir, 'sample.tre.new', replacementBytes);

  const runningPool = createArchiveHandlePool();
  const freshPool = createArchiveHandlePool();
  t.after(async () => {
    await runningPool.closeAll();
    await freshPool.closeAll();
  });

  const keyV1 = await runningPool.pin({ path: original.path, stamp: original.stamp, length: originalBytes.length }, 'cat-run');
  assert.deepEqual(await runningPool.readAt(keyV1, 0, 12), originalBytes.subarray(0, 12));

  renameSync(staging.path, original.path);

  await assert.rejects(
    () => freshPool.readAt({ path: original.path, stamp: original.stamp, length: originalBytes.length }, 0, 12),
    { code: 'ERR_ARCHIVE_CHANGED' },
  );
  assert.equal(freshPool.stats().opens, 0);
  assert.equal(freshPool.stats().open, 0);

  assert.deepEqual(await runningPool.readAt(keyV1, 12, originalBytes.length - 12), originalBytes.subarray(12));
});

test('FILES-28: rejects symlinks, FIFOs, directories, hard links, and wrong stamps without leaking FDs', async (t) => {
  const dir = makeTempDir(t);
  const target = makeArchiveFile(dir, 'real.tre', 'REAL-DATA-0123456789');

  const pool = createArchiveHandlePool();
  t.after(() => pool.closeAll());

  // 1. Symlink rejected via O_NOFOLLOW (ELOOP).
  const symPath = join(dir, 'link.tre');
  symlinkSync(target.path, symPath);
  await assert.rejects(
    () => pool.readAt({ path: symPath, stamp: target.stamp }, 0, 4),
    (err) => err && (err.code === 'ELOOP' || err.code === 'ERR_ARCHIVE_NOT_REGULAR'),
  );

  // 2. FIFO rejected immediately (non-blocking via O_NONBLOCK).
  const fifoPath = join(dir, 'pipe.tre');
  if (makeFifo(fifoPath)) {
    const fifoStat = lstatSync(fifoPath, { bigint: true });
    const fifoStamp = [fifoStat.dev, fifoStat.ino, fifoStat.size, fifoStat.mtimeNs, fifoStat.ctimeNs].join(':');
    await assert.rejects(
      () => pool.readAt({ path: fifoPath, stamp: fifoStamp }, 0, 1),
      { code: 'ERR_ARCHIVE_NOT_REGULAR' },
    );
  }

  // 3. Directory rejected.
  const subDir = join(dir, 'subdir.tre');
  mkdirSync(subDir);
  const dirStat = lstatSync(subDir, { bigint: true });
  const dirStamp = [dirStat.dev, dirStat.ino, dirStat.size, dirStat.mtimeNs, dirStat.ctimeNs].join(':');
  await assert.rejects(
    () => pool.readAt({ path: subDir, stamp: dirStamp }, 0, 1),
    { code: 'ERR_ARCHIVE_NOT_REGULAR' },
  );

  // 4. Hard-linked file (nlink === 2n) rejected at open time.
  const hardPath = join(dir, 'hardlink.tre');
  const originalHard = makeArchiveFile(dir, 'hardorig.tre', 'HARDLINK-DATA');
  linkSync(originalHard.path, hardPath);
  const hardStat = lstatSync(originalHard.path, { bigint: true });
  assert.equal(hardStat.nlink, 2n);
  await assert.rejects(
    () => pool.readAt({ path: originalHard.path, stamp: formatStamp(hardStat) }, 0, 4),
    { code: 'ERR_ARCHIVE_NLINK' },
  );

  // 5. Stamp mismatch rejected at open time.
  const badStamp = `${target.stat.dev}:${target.stat.ino}:${target.stat.size}:${target.stat.mtimeNs + 1n}:${target.stat.ctimeNs}`;
  await assert.rejects(
    () => pool.readAt({ path: target.path, stamp: badStamp }, 0, 4),
    { code: 'ERR_ARCHIVE_CHANGED' },
  );

  // 6. Entry length mismatch rejected.
  await assert.rejects(
    () => pool.readAt({ path: target.path, stamp: target.stamp, length: target.length + 1 }, 0, 4),
    { code: 'ERR_ARCHIVE_SIZE' },
  );

  // 7. Adding a hard link AFTER pinning causes subsequent readAt to reject.
  const key = await pool.pin({ path: target.path, stamp: target.stamp, length: target.length }, 'cat-hard');
  assert.deepEqual(await pool.readAt(key, 0, 4), Buffer.from('REAL'));
  const extraLink = join(dir, 'extra.tre');
  linkSync(target.path, extraLink);
  await assert.rejects(
    () => pool.readAt(key, 0, 4),
    { code: 'ERR_ARCHIVE_NLINK' },
  );
  unlinkSync(extraLink);
  // Once back to nlink === 1n, pinned read succeeds again.
  assert.deepEqual(await pool.readAt(key, 0, 4), Buffer.from('REAL'));

  // 8. In-place mutation changes mtimeNs/size and is detected via handle.stat().
  const mutable = makeArchiveFile(dir, 'mutable.tre', 'ABCDEFGH');
  const mKey = await pool.pin({ path: mutable.path, stamp: mutable.stamp }, 'cat-mut');
  const wfd = openSync(mutable.path, 'r+');
  writeFileSync(wfd, Buffer.from('XXXXXXXXXX'));
  closeSync(wfd);
  await assert.rejects(
    () => pool.readAt(mKey, 0, 4),
    { code: 'ERR_ARCHIVE_CHANGED' },
  );

  // Zero leaked opens from rejected attempts.
  assert.equal(pool.stats().open, 2);
  await pool.closeAll();
  assert.equal(pool.stats().open, 0);
  assert.equal(pool.stats().closes, pool.stats().opens);
});

test('FILES-28: strict bounds validation for offset, bytes, overflow, zero-length, and EOF', async (t) => {
  const dir = makeTempDir(t);
  const file = makeArchiveFile(dir, 'bounds.tre', '0123456789');
  const pool = createArchiveHandlePool({ maxReadBytes: 8 });
  t.after(() => pool.closeAll());

  const entry = { path: file.path, stamp: file.stamp, length: file.length };
  const badRanges = [
    [-1, 1],
    [0, -1],
    [1.5, 1],
    [0, 1.5],
    [NaN, 1],
    [0, NaN],
    [Infinity, 1],
    [0, Infinity],
    ['0', 1],
    [0, '1'],
    [Number.MAX_SAFE_INTEGER, 1],
    [Number.MAX_SAFE_INTEGER + 1, 0],
    [0, 9], // exceeds maxReadBytes = 8
    [6, 5], // exceeds file size = 10
    [11, 0], // offset past EOF
  ];
  for (const [offset, bytes] of badRanges) {
    await assert.rejects(
      () => pool.readAt(entry, offset, bytes),
      { code: 'ERR_ARCHIVE_BOUNDS' },
      `expected ERR_ARCHIVE_BOUNDS for offset=${String(offset)} bytes=${String(bytes)}`,
    );
  }

  // Zero-byte read at start and exactly at EOF succeed.
  assert.deepEqual(await pool.readAt(entry, 0, 0), Buffer.alloc(0));
  assert.deepEqual(await pool.readAt(entry, file.length, 0), Buffer.alloc(0));

  // Valid bounded read succeeds.
  assert.deepEqual(await pool.readAt(entry, 2, 8), Buffer.from('23456789'));

  // Non-integer length on cached hit rejected with ERR_ARCHIVE_SIZE.
  await assert.rejects(
    () => pool.readAt({ path: file.path, stamp: file.stamp, length: 1.5 }, 0, 1),
    { code: 'ERR_ARCHIVE_SIZE' },
  );

  assert.equal(pool.stats().opens, 1);
  assert.equal(pool.stats().reads, 3);
  await pool.closeAll();
});

test('FILES-28: LRU eviction skips active in-flight reads and handles burst overflow without EBADF or leaks', async (t) => {
  const dir = makeTempDir(t);
  const fA = makeArchiveFile(dir, 'a.tre', 'AAAAAAAA');
  const fB = makeArchiveFile(dir, 'b.tre', 'BBBBBBBB');
  const fC = makeArchiveFile(dir, 'c.tre', 'CCCCCCCC');
  const fD = makeArchiveFile(dir, 'd.tre', 'DDDDDDDD');

  const gates = new Map();
  let closedHandles = 0;

  const pool = createArchiveHandlePool({
    maxHandles: 2,
    openFn: async (path, flags) => {
      assert.equal(flags, OPEN_READ);
      const real = await open(path, flags);
      const origRead = real.read.bind(real);
      const origClose = real.close.bind(real);
      return {
        stat: (opts) => real.stat(opts),
        read: async (buf, offset, length, position) => {
          const gate = gates.get(path);
          if (gate) await gate.promise;
          return origRead(buf, offset, length, position);
        },
        close: async () => {
          closedHandles += 1;
          return origClose();
        },
      };
    },
  });

  // Prime LRU order: [A (oldest), B (newest)].
  const keyA = await pool.pin({ path: fA.path, stamp: fA.stamp }, 'cat-1');
  const keyB = await pool.pin({ path: fB.path, stamp: fB.stamp }, 'cat-1');
  assert.equal(pool.stats().poolSize, 2);

  // Start an in-flight read on A (the oldest entry!).
  const gateA = deferred();
  gates.set(fA.path, gateA);
  const readA = pool.readAt(keyA, 0, 8);
  await Promise.resolve();
  assert.equal(pool.stats().active, 1);
  assert.equal(pool.stats().idle, 1);

  // Opening C must NOT evict active A — it must evict idle B instead!
  const keyC = await pool.pin({ path: fC.path, stamp: fC.stamp }, 'cat-1');
  assert.equal(pool.stats().poolSize, 2);
  assert.equal(pool.stats().evictions, 1);
  await assert.rejects(() => pool.readAt(keyB, 0, 4), { code: 'ERR_ARCHIVE_NOT_PINNED' });

  // Now hold C active as well so ALL maxHandles (2) slots are active.
  const gateC = deferred();
  gates.set(fC.path, gateC);
  const readC = pool.readAt(keyC, 0, 8);
  await Promise.resolve();
  assert.equal(pool.stats().active, 2);
  assert.equal(pool.stats().idle, 0);

  // Opening D via readAt during saturation succeeds as an ephemeral handle without
  // evicting A or C, and closes immediately once its read finishes.
  const dataD = await pool.readAt({ path: fD.path, stamp: fD.stamp }, 0, 8);
  assert.deepEqual(dataD, Buffer.from('DDDDDDDD'));
  // Wait microtask for ephemeral close.
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.stats().poolSize, 2);
  assert.equal(pool.stats().active, 2);

  // pin() during total saturation rejects cleanly and closes the ephemeral fd.
  await assert.rejects(
    () => pool.pin({ path: fD.path, stamp: fD.stamp }, 'cat-1'),
    { code: 'ERR_ARCHIVE_POOL_EXHAUSTED' },
  );

  // Unblock in-flight reads on A and C: both complete cleanly with zero EBADF.
  gateA.resolve();
  gateC.resolve();
  const [dataA, dataC] = await Promise.all([readA, readC]);
  assert.deepEqual(dataA, Buffer.from('AAAAAAAA'));
  assert.deepEqual(dataC, Buffer.from('CCCCCCCC'));

  // Release idle handles and closeAll: every opened handle was closed once.
  const evicted = await pool.evictIdle();
  assert.equal(evicted, 2);
  await pool.closeAll();
  const s = pool.stats();
  assert.equal(s.open, 0);
  assert.equal(s.active, 0);
  assert.equal(s.deferredClose, 0);
  assert.equal(s.closes, s.opens);
  assert.equal(closedHandles, s.opens);
});

test('FILES-28: releaseCatalog shares live entries across catalogs and closeAll awaits deferred in-flight reads', async (t) => {
  const dir = makeTempDir(t);
  const f1 = makeArchiveFile(dir, 'shared.tre', 'SHARED-PAYLOAD');
  const f2 = makeArchiveFile(dir, 'only1.tre', 'ONLY-CAT1-DATA');

  const gate = deferred();
  let closeCalledForOnly1 = false;
  let readFinishedForOnly1 = false;

  const pool = createArchiveHandlePool({
    openFn: async (path, flags) => {
      const real = await open(path, flags);
      const origRead = real.read.bind(real);
      const origClose = real.close.bind(real);
      return {
        stat: (opts) => real.stat(opts),
        read: async (buf, offset, length, position) => {
          if (path === f2.path) {
            await gate.promise;
            const res = await origRead(buf, offset, length, position);
            readFinishedForOnly1 = true;
            return res;
          }
          return origRead(buf, offset, length, position);
        },
        close: async () => {
          if (path === f2.path) {
            assert.equal(readFinishedForOnly1, true, 'must not close fd before in-flight read completes');
            closeCalledForOnly1 = true;
          }
          return origClose();
        },
      };
    },
  });

  const sharedEntry = { path: f1.path, stamp: f1.stamp, length: f1.length };
  const only1Entry = { path: f2.path, stamp: f2.stamp, length: f2.length };

  const sharedKey = await pool.pin(sharedEntry, 'cat-1');
  pool.attachCatalog('cat-2', [sharedEntry]);
  await pool.pin(only1Entry, 'cat-1');

  // Start slow read on only1Entry, then call releaseCatalog('cat-1').
  const slowRead = pool.readAt(only1Entry, 0, only1Entry.length, { catalogId: 'cat-1' });
  await Promise.resolve();
  let releaseDone = false;
  const releasePromise = pool.releaseCatalog('cat-1').then((n) => {
    releaseDone = true;
    return n;
  });

  await new Promise((r) => setImmediate(r));
  assert.equal(releaseDone, false, 'releaseCatalog must wait for in-flight read');
  assert.equal(closeCalledForOnly1, false, 'fd must remain open while read is in flight');
  assert.equal(pool.stats().deferredClose, 1);

  // Shared entry is still live for cat-2.
  assert.deepEqual(await pool.readAt(sharedKey, 0, sharedEntry.length), Buffer.from('SHARED-PAYLOAD'));

  // Finish the slow read; releaseCatalog should then close only1 and resolve with 1.
  gate.resolve();
  const [only1Data, releasedCount] = await Promise.all([slowRead, releasePromise]);
  assert.deepEqual(only1Data, Buffer.from('ONLY-CAT1-DATA'));
  assert.equal(releasedCount, 1);
  assert.equal(closeCalledForOnly1, true);
  assert.equal(pool.stats().open, 1);

  // Now verify closeAll() also awaits an in-flight read and is idempotent.
  const gate2 = deferred();
  let closedAfterRead2 = false;
  const pool2 = createArchiveHandlePool({
    openFn: async (path, flags) => {
      const real = await open(path, flags);
      const origRead = real.read.bind(real);
      const origClose = real.close.bind(real);
      return {
        stat: (opts) => real.stat(opts),
        read: async (buf, offset, length, position) => {
          await gate2.promise;
          return origRead(buf, offset, length, position);
        },
        close: async () => {
          closedAfterRead2 = true;
          return origClose();
        },
      };
    },
  });

  const pendingRead = pool2.readAt(sharedEntry, 0, 6, { catalogId: 'cat-x' });
  await Promise.resolve();
  let closeAllDone = false;
  const closeAllP1 = pool2.closeAll().then(() => { closeAllDone = true; });
  const closeAllP2 = pool2.closeAll();

  await new Promise((r) => setImmediate(r));
  assert.equal(closeAllDone, false);
  assert.equal(closedAfterRead2, false);

  // New calls after closeAll() reject immediately.
  await assert.rejects(() => pool2.pin(sharedEntry, 'cat-y'), { code: 'ERR_ARCHIVE_POOL_CLOSED' });
  await assert.rejects(() => pool2.readAt(sharedEntry, 0, 1), { code: 'ERR_ARCHIVE_POOL_CLOSED' });

  gate2.resolve();
  const [readRes] = await Promise.all([pendingRead, closeAllP1, closeAllP2]);
  assert.deepEqual(readRes, Buffer.from('SHARED'));
  assert.equal(closedAfterRead2, true);
  assert.equal(pool2.stats().open, 0);
  assert.equal(pool2.stats().closes, pool2.stats().opens);

  await pool.closeAll();
  assert.equal(pool.stats().open, 0);
  assert.equal(pool.stats().closes, pool.stats().opens);
});

test('FILES-28: handles short reads, rejects premature EOF, and cleans up failed open', async (t) => {
  const dir = makeTempDir(t);
  const file = makeArchiveFile(dir, 'chunked.tre', '0123456789ABCDEF');

  let eofMode = false;
  let openAttempts = 0;
  const pool = createArchiveHandlePool({
    openFn: async (path, flags) => {
      openAttempts += 1;
      const real = await open(path, flags);
      const origRead = real.read.bind(real);
      return {
        stat: (opts) => real.stat(opts),
        read: async (buf, offset, length, position) => {
          if (eofMode) return { bytesRead: 0, buffer: buf };
          // Return at most 3 bytes per syscall to exercise the read loop.
          return origRead(buf, offset, Math.min(length, 3), position);
        },
        close: () => real.close(),
      };
    },
  });
  t.after(() => pool.closeAll());

  const entry = { path: file.path, stamp: file.stamp, length: file.length };
  assert.deepEqual(await pool.readAt(entry, 0, file.length), file.bytes);

  eofMode = true;
  await assert.rejects(() => pool.readAt(entry, 0, 4), { code: 'ERR_ARCHIVE_EOF' });

  // Failed open for missing path does not pollute pool or leak counts.
  const beforeOpens = pool.stats().opens;
  await assert.rejects(() => pool.readAt({ path: join(dir, 'missing.tre'), stamp: file.stamp }, 0, 1));
  assert.equal(pool.stats().opens, beforeOpens);
  assert.equal(pool.stats().poolSize, 1);
  assert.equal(openAttempts, 2);

  await pool.closeAll();
  assert.equal(pool.stats().open, 0);
  assert.equal(pool.stats().closes, pool.stats().opens);
});

test('FILES-28: verifyPathOnRead rejects post-pin unlink, symlink swap, and hardlink change and retires the entry', async (t) => {
  const dir = makeTempDir(t, 'w7-files28-verify-');
  const target = makeArchiveFile(dir, 'other.tre', 'OTHER-DATA-0123456789');
  const payload = Buffer.from('PINNED-VERIFY-0123456789');

  // 1. Default (verifyPathOnRead: false) preserves pinned-fd behavior after unlink.
  const fDefault = makeArchiveFile(dir, 'default.tre', payload);
  let defaultLstatCalls = 0;
  const defaultPool = createArchiveHandlePool({
    lstatFn: async () => {
      defaultLstatCalls += 1;
      throw new Error('default pool must not lstat on readAt');
    },
  });
  t.after(() => defaultPool.closeAll());
  const defaultKey = await defaultPool.pin({ path: fDefault.path, stamp: fDefault.stamp, length: fDefault.length }, 'cat-default');
  unlinkSync(fDefault.path);
  assert.deepEqual(await defaultPool.readAt(defaultKey, 0, payload.length), payload);
  assert.equal(defaultLstatCalls, 0);
  await defaultPool.closeAll();

  // 2. verifyPathOnRead: true calls lstatFn before/after reading on success.
  const fOk = makeArchiveFile(dir, 'ok.tre', payload);
  let lstatCalls = 0;
  let onDuringRead = null;
  const pool = createArchiveHandlePool({
    verifyPathOnRead: true,
    lstatFn: async (path, opts) => {
      lstatCalls += 1;
      return lstatSync(path, opts);
    },
    openFn: async (path, flags) => {
      const real = await open(path, flags);
      const origRead = real.read.bind(real);
      return {
        stat: (opts) => real.stat(opts),
        read: async (buf, offset, length, position) => {
          const res = await origRead(buf, offset, length, position);
          if (onDuringRead) {
            const fn = onDuringRead;
            onDuringRead = null;
            fn();
          }
          return res;
        },
        close: () => real.close(),
      };
    },
  });
  t.after(() => pool.closeAll());

  const okKey = await pool.pin({ path: fOk.path, stamp: fOk.stamp, length: fOk.length }, 'cat-ok');
  assert.deepEqual(await pool.readAt(okKey, 0, 6), Buffer.from('PINNED'));
  assert.equal(lstatCalls, 2);

  // 3. Post-pin unlink fails (nlink 0n rejected when verifyPathOnRead=true) and retires entry immediately.
  unlinkSync(fOk.path);
  await assert.rejects(() => pool.readAt(okKey, 0, 6), { code: 'ERR_ARCHIVE_NLINK' });
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.stats().poolSize, 0);
  assert.equal(pool.stats().open, 0);
  await assert.rejects(() => pool.readAt(okKey, 0, 6), { code: 'ERR_ARCHIVE_NOT_PINNED' });

  // 4. Post-pin symlink swap (before read) fails and retires entry.
  const fSym = makeArchiveFile(dir, 'sym.tre', payload);
  const symKey = await pool.pin({ path: fSym.path, stamp: fSym.stamp, length: fSym.length }, 'cat-sym');
  unlinkSync(fSym.path);
  symlinkSync(target.path, fSym.path);
  await assert.rejects(
    () => pool.readAt(symKey, 0, 6),
    (err) => err && (err.code === 'ERR_ARCHIVE_NLINK' || err.code === 'ERR_ARCHIVE_NOT_REGULAR'),
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.stats().poolSize, 0);
  assert.equal(pool.stats().open, 0);

  // 4b. Verify lstatFn path-swap symlink guard directly even when fd stat still looks healthy.
  const fSymMock = makeArchiveFile(dir, 'sym-mock.tre', payload);
  let returnSymlink = false;
  const mockPool = createArchiveHandlePool({
    verifyPathOnRead: true,
    lstatFn: async (path, opts) => {
      const st = lstatSync(path, opts);
      if (returnSymlink && path === fSymMock.path) {
        return {
          dev: st.dev,
          ino: st.ino,
          size: st.size,
          mtimeNs: st.mtimeNs,
          ctimeNs: st.ctimeNs,
          nlink: st.nlink,
          isFile: () => true,
          isSymbolicLink: () => true,
        };
      }
      return st;
    },
  });
  t.after(() => mockPool.closeAll());
  const symMockKey = await mockPool.pin({ path: fSymMock.path, stamp: fSymMock.stamp, length: fSymMock.length }, 'cat-sym-mock');
  returnSymlink = true;
  await assert.rejects(() => mockPool.readAt(symMockKey, 0, 6), { code: 'ERR_ARCHIVE_NOT_REGULAR' });
  await new Promise((r) => setImmediate(r));
  assert.equal(mockPool.stats().poolSize, 0);
  assert.equal(mockPool.stats().open, 0);
  await mockPool.closeAll();

  // 5. Post-pin hardlink addition fails with ERR_ARCHIVE_NLINK and retires entry (even if unlinked afterward).
  const fHard = makeArchiveFile(dir, 'hard.tre', payload);
  const hardKey = await pool.pin({ path: fHard.path, stamp: fHard.stamp, length: fHard.length }, 'cat-hard');
  const extraLink = join(dir, 'hard-extra.tre');
  linkSync(fHard.path, extraLink);
  await assert.rejects(() => pool.readAt(hardKey, 0, 6), { code: 'ERR_ARCHIVE_NLINK' });
  unlinkSync(extraLink);
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.stats().poolSize, 0);
  assert.equal(pool.stats().open, 0);
  await assert.rejects(() => pool.readAt(hardKey, 0, 6), { code: 'ERR_ARCHIVE_NOT_PINNED' });

  // 6. Mid-read symlink swap (detected post-read) fails and retires entry.
  const fMid = makeArchiveFile(dir, 'mid.tre', payload);
  const midKey = await pool.pin({ path: fMid.path, stamp: fMid.stamp, length: fMid.length }, 'cat-mid');
  onDuringRead = () => {
    unlinkSync(fMid.path);
    symlinkSync(target.path, fMid.path);
  };
  await assert.rejects(
    () => pool.readAt(midKey, 0, 6),
    (err) => err && (err.code === 'ERR_ARCHIVE_NLINK' || err.code === 'ERR_ARCHIVE_NOT_REGULAR'),
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.stats().poolSize, 0);
  await pool.closeAll();
  assert.equal(pool.stats().open, 0);
  assert.equal(pool.stats().closes, pool.stats().opens);
});

test('Commit 11a: readAt accepts null options, bounds errors keep healthy fd cached, and saturated pin fails fast', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-11a-pool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const payload = Buffer.from('0123456789abcdef');
  const f1 = makeArchiveFile(dir, 'one.tre', payload);
  const f2 = makeArchiveFile(dir, 'two.tre', payload);

  let opens = 0;
  let releaseRead;
  let readEntered;
  const entered = new Promise((r) => { readEntered = r; });
  const gate = new Promise((r) => { releaseRead = r; });
  const pool = createArchiveHandlePool({
    maxHandles: 1,
    verifyPathOnRead: true,
    openFn: async (p, flags) => {
      opens += 1;
      const fh = await open(p, flags);
      const origRead = fh.read.bind(fh);
      return new Proxy(fh, {
        get(target, prop) {
          if (prop === 'read') {
            return async (...args) => {
              if (p === f1.path && readEntered) {
                const notify = readEntered;
                readEntered = null;
                notify();
                await gate;
              }
              return origRead(...args);
            };
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    },
  });
  t.after(() => pool.closeAll());

  const k1 = await pool.pin({ path: f1.path, stamp: f1.stamp, length: f1.length }, 'cat-1');
  assert.equal(opens, 1);

  // 1. readAt with null options does not throw TypeError.
  const inflight = pool.readAt(k1, 0, 4, null);
  await entered;

  // 2. Saturated pin rejects with ERR_ARCHIVE_POOL_EXHAUSTED without evicting active read.
  await assert.rejects(
    () => pool.pin({ path: f2.path, stamp: f2.stamp, length: f2.length }, 'cat-2'),
    { code: 'ERR_ARCHIVE_POOL_EXHAUSTED' },
  );

  releaseRead();
  assert.equal((await inflight).toString('ascii'), '0123');
  const opensAfterBurst = opens;

  // 3. ERR_ARCHIVE_BOUNDS and ERR_ARCHIVE_SIZE must not retire the healthy cached fd.
  await assert.rejects(() => pool.readAt(k1, 100, 4), { code: 'ERR_ARCHIVE_BOUNDS' });
  await assert.rejects(
    () => pool.readAt({ path: f1.path, stamp: f1.stamp, length: f1.length + 1 }, 0, 4),
    { code: 'ERR_ARCHIVE_SIZE' },
  );
  assert.equal(pool.stats().poolSize, 1);
  assert.equal(opens, opensAfterBurst);
  assert.equal((await pool.readAt(k1, 4, 4)).toString('ascii'), '4567');
  assert.equal(opens, opensAfterBurst, 'healthy fd must remain reused after caller bounds/size error');
});
