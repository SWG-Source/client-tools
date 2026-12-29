// Read-only pinned file-descriptor pool for local archive (.tre/.toc) and loose
// asset reads, used by lib/native-app.js.
//
// Each entry is keyed by (canonicalPath, stamp) and opened once with
// O_RDONLY | O_NOFOLLOW | O_NONBLOCK. At open time we verify the fd refers to
// a regular file with nlink === 1n whose exact dev:ino:size:mtimeNs:ctimeNs
// matches the admission stamp. Subsequent reads operate directly on the pinned
// fd and check only handle.stat({ bigint: true }) — never lstat(path) — so
// unlinking or atomically replacing an archive on disk does not break active
// gameplay sessions with 409 errors.
import { constants, fstatSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export const DEFAULT_MAX_HANDLES = 64;
export const DEFAULT_MAX_READ_BYTES = 16 * 1024 * 1024;
export const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const STAMP_RE = /^(\d+):(\d+):(\d+):(\d+):(\d+)$/;
const STAMP_TEST_RE = /^\d+:\d+:\d+:\d+:\d+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const DEFAULT_READ_OPTIONS = Object.freeze({});
const BIGINT_OPTS = Object.freeze({ bigint: true });
const EMPTY_BUFFER = Buffer.alloc(0);
const ENTRY_KEY_CACHE = new WeakMap();

function archiveError(message, code, cause) {
  const err = new Error(message, cause !== undefined ? { cause } : undefined);
  err.code = code;
  return err;
}

export function formatStamp(stat) {
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) {
    throw archiveError('required local archive is not a regular file', 'ERR_ARCHIVE_NOT_REGULAR');
  }
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

export function parseStamp(stamp) {
  if (typeof stamp !== 'string') {
    throw archiveError('invalid archive stamp', 'ERR_ARCHIVE_STAMP');
  }
  const m = STAMP_RE.exec(stamp);
  if (!m) {
    throw archiveError('invalid archive stamp', 'ERR_ARCHIVE_STAMP');
  }
  return {
    dev: BigInt(m[1]),
    ino: BigInt(m[2]),
    size: BigInt(m[3]),
    mtimeNs: BigInt(m[4]),
    ctimeNs: BigInt(m[5]),
  };
}

function validateCanonicalPath(canonicalPath) {
  if (typeof canonicalPath !== 'string' || !canonicalPath || canonicalPath.includes('\0') || !isAbsolute(canonicalPath)) {
    throw archiveError('invalid canonical archive path', 'ERR_ARCHIVE_PATH');
  }
  return canonicalPath;
}

export function makeHandleKey(canonicalPath, stamp) {
  validateCanonicalPath(canonicalPath);
  if (typeof stamp !== 'string' || !STAMP_TEST_RE.test(stamp)) {
    throw archiveError('invalid archive stamp', 'ERR_ARCHIVE_STAMP');
  }
  return `${stamp}\0${canonicalPath}`;
}

function validateBounds(offset, bytes, maxReadBytes) {
  if (
    !Number.isSafeInteger(offset) || offset < 0 ||
    !Number.isSafeInteger(bytes) || bytes < 0 ||
    bytes > maxReadBytes ||
    !Number.isSafeInteger(offset + bytes)
  ) {
    throw archiveError('archive read bounds are invalid', 'ERR_ARCHIVE_BOUNDS');
  }
}

function verifyPinnedStat(stat, pinned, isOpenCheck, allowLinks = false) {
  if (
    !stat ||
    (typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink()) ||
    typeof stat.isFile !== 'function' ||
    !stat.isFile()
  ) {
    throw archiveError('pinned archive fd is not a regular file', 'ERR_ARCHIVE_NOT_REGULAR');
  }
  if (stat.dev !== pinned.dev || stat.ino !== pinned.ino || stat.size !== pinned.size || stat.mtimeNs !== pinned.mtimeNs) {
    throw archiveError('required local archive is unavailable or changed', 'ERR_ARCHIVE_CHANGED');
  }
  if (isOpenCheck) {
    // At admission/open time reject hard-linked or already-unlinked files and
    // require full stamp equality including ctimeNs.
    if (stat.nlink !== 1n && !(allowLinks && stat.nlink > 1n)) {
      throw archiveError('required local archive must have nlink === 1', 'ERR_ARCHIVE_NLINK');
    }
    if (stat.ctimeNs !== pinned.ctimeNs) {
      throw archiveError('required local archive is unavailable or changed', 'ERR_ARCHIVE_CHANGED');
    }
  } else {
    // On subsequent reads via the pinned fd, unlinking or atomically replacing
    // the directory entry drops nlink to 0n and updates ctimeNs on POSIX.
    // Allow nlink === 0n (unlinked) or 1n (still singly linked); reject > 1n.
    if (stat.nlink !== 1n && stat.nlink !== 0n && !allowLinks) {
      throw archiveError('required local archive link count changed', 'ERR_ARCHIVE_NLINK');
    }
  }
}

function normalizeEntry(entryOrKey) {
  if (typeof entryOrKey === 'string') {
    if (!entryOrKey || entryOrKey.indexOf('\0') === -1) {
      throw archiveError('invalid archive handle key', 'ERR_ARCHIVE_KEY');
    }
    return { key: entryOrKey, path: null, stamp: null, length: undefined, catalogId: undefined };
  }
  if (!entryOrKey || typeof entryOrKey !== 'object') {
    throw archiveError('invalid archive entry', 'ERR_ARCHIVE_ENTRY');
  }
  const path = entryOrKey.canonicalPath ?? entryOrKey.path;
  const { stamp, length, catalogId } = entryOrKey;
  const cached = ENTRY_KEY_CACHE.get(entryOrKey);
  if (cached && cached.path === path && cached.stamp === stamp) {
    if (cached.length === length && cached.catalogId === catalogId) return cached;
    return { key: cached.key, path, stamp, length, catalogId };
  }
  const key = makeHandleKey(path, stamp);
  const spec = { key, path, stamp, length, catalogId };
  ENTRY_KEY_CACHE.set(entryOrKey, spec);
  return spec;
}

function hasCatalogId(catalogId) {
  return catalogId !== undefined && catalogId !== null;
}

export function createArchiveHandlePool(options = {}) {
  const maxHandles = options.maxHandles ?? DEFAULT_MAX_HANDLES;
  const maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  const openFn = options.openFn ?? open;
  const lstatFn = options.lstatFn ?? lstat;
  const needPreLstat = options.needPreLstat ?? (!constants.O_NOFOLLOW || !constants.O_NONBLOCK);
  const verifyPathOnRead = Boolean(options.verifyPathOnRead ?? false);
  const syncStat = Boolean(options.syncStat ?? false);
  const allowLinks = options.allowLinks === true;   // files with more than one name (hard links)
  const canSyncFdStat = syncStat && openFn === open;

  if (!Number.isSafeInteger(maxHandles) || maxHandles < 1) {
    throw new RangeError('maxHandles must be a positive safe integer');
  }
  if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 0) {
    throw new RangeError('maxReadBytes must be a non-negative safe integer');
  }

  // Live LRU map: key -> entry (oldest first, most-recently-used last).
  const entries = new Map();
  // Catalog index: catalogId -> Set<key> for O(catalog files) release.
  const catalogKeys = new Map();
  // Entries removed from `entries` that are still closing or awaiting refCount === 0.
  const retiring = new Set();

  let mruEntry = null;
  let closed = false;
  let closeAllPromise = null;
  let hits = 0;
  let misses = 0;
  let opens = 0;
  let closes = 0;
  let evictions = 0;
  let reads = 0;

  function linkCatalog(entry, catalogId) {
    if (!hasCatalogId(catalogId) || entry.catalogs.has(catalogId)) return;
    entry.catalogs.add(catalogId);
    let keys = catalogKeys.get(catalogId);
    if (!keys) {
      keys = new Set();
      catalogKeys.set(catalogId, keys);
    }
    keys.add(entry.key);
  }

  function unlinkAllCatalogs(entry) {
    for (const cid of entry.catalogs) {
      const keys = catalogKeys.get(cid);
      if (keys) {
        keys.delete(entry.key);
        if (keys.size === 0) catalogKeys.delete(cid);
      }
    }
    entry.catalogs.clear();
  }

  function touch(entry) {
    if (!entry.retired && entry !== mruEntry && entries.get(entry.key) === entry) {
      entries.delete(entry.key);
      entries.set(entry.key, entry);
      mruEntry = entry;
    }
  }

  function closeEntry(entry) {
    if (entry.closePromise) return entry.closePromise;
    entry.retired = true;
    if (entries.get(entry.key) === entry) {
      entries.delete(entry.key);
      if (mruEntry === entry) mruEntry = null;
      unlinkAllCatalogs(entry);
    }
    retiring.add(entry);

    const doClose = async () => {
      // Wait for open to finish if still pending so we never leak the fd.
      if (entry.openPromise) {
        try { await entry.openPromise; } catch { /* open failed; nothing to close */ }
      }
      if (entry.handle && !entry.fdClosed) {
        entry.fdClosed = true;
        const h = entry.handle;
        entry.handle = null;
        try {
          await h.close();
          closes += 1;
        } catch {
          // Keep close idempotent; callers waiting on cleanup must not deadlock.
        }
      }
      entry.fdClosed = true;
      retiring.delete(entry);
      entry.resolveClosed();
    };

    entry.closePromise = doClose();
    return entry.closePromise;
  }

  function retireEntry(entry) {
    if (entry.retired) return entry.closedPromise;
    entry.retired = true;
    if (entries.get(entry.key) === entry) {
      entries.delete(entry.key);
      if (mruEntry === entry) mruEntry = null;
    }
    unlinkAllCatalogs(entry);
    retiring.add(entry);
    if (entry.refCount === 0 && !entry.opening) {
      return closeEntry(entry);
    }
    return entry.closedPromise;
  }

  function maybeFinalizeEntry(entry) {
    if (entry.refCount === 0 && !entry.opening && (entry.retired || entry.ephemeral || closed)) {
      if (entry.fdClosed && !entry.handle) return entry.closePromise ?? undefined;
      return closeEntry(entry);
    }
    return undefined;
  }

  function evictOneIdle() {
    for (const candidate of entries.values()) {
      if (candidate.refCount === 0 && !candidate.opening && !candidate.retired) {
        evictions += 1;
        retireEntry(candidate);
        return true;
      }
    }
    return false;
  }

  function makeCapacityForNewEntry() {
    while (entries.size >= maxHandles) {
      if (!evictOneIdle()) return false;
    }
    return true;
  }

  function createEntryRecord(key, path, stamp, pinned, ephemeral) {
    let resolveClosed;
    const closedPromise = new Promise((resolve) => { resolveClosed = resolve; });
    return {
      key,
      path,
      stamp,
      pinned,
      sizeNum: pinned.size <= MAX_SAFE_BIGINT ? Number(pinned.size) : null,
      handle: null,
      openPromise: null,
      opening: false,
      refCount: 0,
      catalogs: new Set(),
      retired: false,
      ephemeral,
      fdClosed: false,
      closePromise: null,
      closedPromise,
      resolveClosed,
    };
  }

  async function openIntoEntry(entry) {
    let handle = null;
    try {
      if (needPreLstat) {
        const pre = await lstatFn(entry.path, { bigint: true });
        verifyPinnedStat(pre, entry.pinned, true, allowLinks);
      }
      handle = await openFn(entry.path, OPEN_READ);
      const st = await handle.stat({ bigint: true });
      verifyPinnedStat(st, entry.pinned, true, allowLinks);
      entry.handle = handle;
      opens += 1;
      return handle;
    } catch (err) {
      if (handle) {
        try { await handle.close(); } catch { /* ignore secondary close error */ }
      }
      // Failed open: remove from pool so future attempts can retry cleanly.
      if (entries.get(entry.key) === entry) {
        entries.delete(entry.key);
        if (mruEntry === entry) mruEntry = null;
      }
      unlinkAllCatalogs(entry);
      entry.retired = true;
      entry.fdClosed = true;
      retiring.delete(entry);
      entry.resolveClosed();
      throw err;
    } finally {
      entry.opening = false;
    }
  }

  function validateSpecLength(spec, pinned, sizeNum) {
    if (spec.length !== undefined && (!Number.isSafeInteger(spec.length) || spec.length < 0 ||
        (sizeNum !== null ? spec.length !== sizeNum : BigInt(spec.length) !== pinned.size))) {
      throw archiveError('required local archive size mismatch', 'ERR_ARCHIVE_SIZE');
    }
  }

  function validateReadRange(offset, bytes, pinned, sizeNum) {
    if (sizeNum !== null ? offset + bytes > sizeNum : BigInt(offset) + BigInt(bytes) > pinned.size) {
      throw archiveError('archive read exceeds pinned file size', 'ERR_ARCHIVE_BOUNDS');
    }
  }

  function acquireOrCreate(spec, catalogId, holdRef, preParsedPinned = null) {
    if (closed) {
      throw archiveError('archive handle pool is closed', 'ERR_ARCHIVE_POOL_CLOSED');
    }
    const existing = entries.get(spec.key);
    if (existing && !existing.retired) {
      hits += 1;
      touch(existing);
      linkCatalog(existing, catalogId);
      if (holdRef) existing.refCount += 1;
      return existing;
    }
    if (spec.path === null) {
      throw archiveError('archive handle key is not pinned in pool', 'ERR_ARCHIVE_NOT_PINNED');
    }

    misses += 1;
    const pinned = preParsedPinned ?? parseStamp(spec.stamp);
    const hasRoom = makeCapacityForNewEntry();
    // If every slot up to maxHandles has an active in-flight read, do NOT evict
    // an active handle. Open this entry as ephemeral so it is closed as soon as
    // its refCount returns to 0 and never leaks past the burst.
    const ephemeral = !hasRoom;
    const entry = createEntryRecord(spec.key, spec.path, spec.stamp, pinned, ephemeral);
    entry.opening = true;
    if (holdRef) entry.refCount += 1;

    if (!ephemeral) {
      entries.set(entry.key, entry);
      mruEntry = entry;
      linkCatalog(entry, catalogId);
    } else {
      retiring.add(entry);
    }

    entry.openPromise = openIntoEntry(entry);
    return entry;
  }

  async function pin(entryOrKey, catalogId) {
    const spec = normalizeEntry(entryOrKey);
    if (closed) {
      throw archiveError('archive handle pool is closed', 'ERR_ARCHIVE_POOL_CLOSED');
    }
    const existing = entries.get(spec.key);
    let preParsed = null;
    if (existing && !existing.retired) {
      validateSpecLength(spec, existing.pinned, existing.sizeNum);
    } else if (spec.path !== null) {
      preParsed = parseStamp(spec.stamp);
      const sizeNum = preParsed.size <= MAX_SAFE_BIGINT ? Number(preParsed.size) : null;
      validateSpecLength(spec, preParsed, sizeNum);
    }
    const owner = hasCatalogId(catalogId) ? catalogId : spec.catalogId;
    const entry = acquireOrCreate(spec, owner, true, preParsed);
    let failed = false;
    try {
      await entry.openPromise;
      if (closed || entry.retired) {
        throw archiveError('archive handle was retired while pinning', 'ERR_ARCHIVE_CLOSED');
      }
      if (entry.ephemeral) {
        throw archiveError('archive handle pool is saturated with active reads', 'ERR_ARCHIVE_POOL_EXHAUSTED');
      }
      return entry.key;
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      entry.refCount -= 1;
      const closeP = maybeFinalizeEntry(entry);
      if (failed && (entry.ephemeral || entry.retired) && closeP) await closeP;
    }
  }

  function verifyReadHandleSync(handle, entry) {
    const fdStat = fstatSync(handle.fd, BIGINT_OPTS);
    if (!verifyPathOnRead) {
      verifyPinnedStat(fdStat, entry.pinned, false, allowLinks);
      return null;
    }
    verifyPinnedStat(fdStat, entry.pinned, true, allowLinks);
    const pathStat = lstatFn(entry.path, BIGINT_OPTS);
    if (pathStat && typeof pathStat.then === 'function') {
      return pathStat.then(st => { verifyPinnedStat(st, entry.pinned, true, allowLinks); });
    }
    verifyPinnedStat(pathStat, entry.pinned, true, allowLinks);
    return null;
  }

  async function verifyReadHandle(handle, entry) {
    if (!verifyPathOnRead) {
      const st = await handle.stat(BIGINT_OPTS);
      verifyPinnedStat(st, entry.pinned, false, allowLinks);
      return;
    }
    const fdStatP = handle.stat(BIGINT_OPTS);
    let pathStatP;
    try {
      pathStatP = lstatFn(entry.path, BIGINT_OPTS);
    } catch (err) {
      Promise.resolve(fdStatP).catch(() => {});
      throw err;
    }
    const [fdRes, pathRes] = await Promise.allSettled([fdStatP, pathStatP]);
    if (fdRes.status === 'rejected') throw fdRes.reason;
    verifyPinnedStat(fdRes.value, entry.pinned, true, allowLinks);
    if (pathRes.status === 'rejected') throw pathRes.reason;
    verifyPinnedStat(pathRes.value, entry.pinned, true, allowLinks);
  }

  async function readAt(entryOrKey, offset, bytes, readOptions = DEFAULT_READ_OPTIONS) {
    validateBounds(offset, bytes, maxReadBytes);
    const target = readOptions?.target;
    if (target !== undefined && (!Buffer.isBuffer(target) || target.buffer?.detached || target.length < bytes)) {
      throw archiveError('archive read target buffer is invalid or too small', 'ERR_ARCHIVE_BOUNDS');
    }
    const spec = normalizeEntry(entryOrKey);
    if (closed) {
      throw archiveError('archive handle pool is closed', 'ERR_ARCHIVE_POOL_CLOSED');
    }
    const existing = entries.get(spec.key);
    let preParsed = null;
    if (existing && !existing.retired) {
      validateSpecLength(spec, existing.pinned, existing.sizeNum);
      validateReadRange(offset, bytes, existing.pinned, existing.sizeNum);
    } else if (spec.path !== null) {
      preParsed = parseStamp(spec.stamp);
      const sizeNum = preParsed.size <= MAX_SAFE_BIGINT ? Number(preParsed.size) : null;
      validateSpecLength(spec, preParsed, sizeNum);
      if (spec.length !== undefined || preParsed.size > 0n) {
        validateReadRange(offset, bytes, preParsed, sizeNum);
      }
    }
    const owner = hasCatalogId(readOptions?.catalogId) ? readOptions.catalogId : spec.catalogId;
    const entry = acquireOrCreate(spec, owner, true, preParsed);
    let failed = false;
    try {
      const handle = entry.handle ?? await entry.openPromise;
      validateSpecLength(spec, entry.pinned, entry.sizeNum);
      validateReadRange(offset, bytes, entry.pinned, entry.sizeNum);

      const useSyncStat = canSyncFdStat && typeof handle.fd === 'number' && handle.fd >= 0;
      // Check handle.stat() on the pinned fd; when verifyPathOnRead is true,
      // also enforce strict open-time checks and lstat(entry.path) before/after reading.
      if (useSyncStat) {
        const p = verifyReadHandleSync(handle, entry);
        if (p !== null) await p;
      } else {
        await verifyReadHandle(handle, entry);
      }

      reads += 1;
      const buf = bytes === 0
        ? EMPTY_BUFFER
        : target !== undefined
          ? (target.length === bytes ? target : target.subarray(0, bytes))
          : Buffer.allocUnsafe(bytes);
      for (let done = 0; done < bytes;) {
        const { bytesRead } = await handle.read(buf, done, bytes - done, offset + done);
        if (bytesRead <= 0) {
          throw archiveError('unexpected end of archive file', 'ERR_ARCHIVE_EOF');
        }
        done += bytesRead;
      }

      if (useSyncStat) {
        const p = verifyReadHandleSync(handle, entry);
        if (p !== null) await p;
      } else {
        await verifyReadHandle(handle, entry);
      }
      return buf;
    } catch (err) {
      if (err?.code !== 'ERR_ARCHIVE_BOUNDS' && err?.code !== 'ERR_ARCHIVE_SIZE') {
        failed = true;
      }
      throw err;
    } finally {
      entry.refCount -= 1;
      if (failed && verifyPathOnRead) retireEntry(entry);
      const closeP = maybeFinalizeEntry(entry);
      if (failed && (entry.ephemeral || entry.retired) && closeP) await closeP;
    }
  }

  function attachCatalog(catalogId, items) {
    if (closed) {
      throw archiveError('archive handle pool is closed', 'ERR_ARCHIVE_POOL_CLOSED');
    }
    if (!hasCatalogId(catalogId)) {
      throw archiveError('catalogId is required', 'ERR_ARCHIVE_CATALOG');
    }
    for (const item of items) {
      const spec = normalizeEntry(item);
      const existing = entries.get(spec.key);
      if (existing && !existing.retired) {
        linkCatalog(existing, catalogId);
      }
    }
  }

  async function releaseCatalog(catalogId) {
    if (!hasCatalogId(catalogId)) return 0;
    const keys = catalogKeys.get(catalogId);
    if (!keys) return 0;
    catalogKeys.delete(catalogId);

    const pendingCloses = [];
    for (const key of keys) {
      const entry = entries.get(key);
      if (!entry) continue;
      entry.catalogs.delete(catalogId);
      if (entry.catalogs.size === 0) {
        pendingCloses.push(retireEntry(entry));
      }
    }
    if (pendingCloses.length > 0) {
      await Promise.all(pendingCloses);
    }
    return pendingCloses.length;
  }

  async function evictIdle() {
    const pending = [];
    for (const entry of Array.from(entries.values())) {
      if (entry.refCount === 0 && !entry.opening && !entry.retired) {
        evictions += 1;
        pending.push(retireEntry(entry));
      }
    }
    if (pending.length > 0) {
      await Promise.all(pending);
    }
    return pending.length;
  }

  function closeAll() {
    if (closeAllPromise) return closeAllPromise;
    closed = true;
    const pending = [];
    for (const entry of Array.from(entries.values())) {
      pending.push(retireEntry(entry));
    }
    for (const entry of Array.from(retiring)) {
      if (entry.refCount === 0 && !entry.opening) {
        pending.push(closeEntry(entry));
      } else {
        pending.push(entry.closedPromise);
      }
    }
    catalogKeys.clear();
    mruEntry = null;
    closeAllPromise = Promise.all(pending).then(() => undefined);
    return closeAllPromise;
  }

  function stats() {
    let idle = 0;
    let active = 0;
    let deferredClose = 0;
    for (const entry of entries.values()) {
      if (entry.refCount > 0 || entry.opening) active += 1;
      else idle += 1;
    }
    let retiringOpen = 0;
    for (const entry of retiring) {
      if (!entry.fdClosed) {
        retiringOpen += 1;
        if (entry.refCount > 0 || entry.opening) {
          active += 1;
          deferredClose += 1;
        }
      }
    }
    return {
      open: entries.size + retiringOpen,
      poolSize: entries.size,
      idle,
      active,
      deferredClose,
      maxHandles,
      maxReadBytes,
      closed,
      catalogs: catalogKeys.size,
      hits,
      misses,
      opens,
      closes,
      evictions,
      reads,
    };
  }

  return {
    pin,
    readAt,
    attachCatalog,
    releaseCatalog,
    evictIdle,
    closeAll,
    stats,
  };
}
