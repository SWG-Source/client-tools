// Optional local diagnostic. No HTTP report or capture of paths, IDs or payloads.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeSync } from 'node:fs';
import { indexToc } from './assets.js';
import { parseUniqueJson } from './unique-json.js';
import { readTree } from './visual-mounts.js';

const MAX_TOC_BYTES = 32 * 1024 * 1024;
const EMPTY_RANGES = Object.freeze([]);
const VALID_EDITIONS = new Set(['historical', 'source']);
// The list may have been made for another version: rows of other kinds are read and never served.
const VALID_ROLES = new Set(['stock', 'source']);

// A block contained in the member supports targeted transfer. A block
// crossing either boundary can only establish overlapping transfer.
function coverage(ranges, { offset, packed }, allowEmpty = false) {
  if (packed === 0) return allowEmpty ? 'bounded' : 'none';
  let end = offset, inner = offset, touched = false;
  const last = offset + packed;
  for (const [a, b] of ranges) {
    if (a >= last) break;
    if (a >= b || b <= offset) continue;
    touched = true;
    if (a <= end) end = Math.max(end, b);
    if (a >= offset && b <= last && a <= inner) inner = Math.max(inner, b);
  }
  return inner === last ? 'bounded' : end >= last ? 'overlap' : touched ? 'partial' : 'none';
}

function readExactSync(fd, bytes) {
  const buf = Buffer.allocUnsafe(bytes);
  for (let n = 0; n < bytes;) {
    const got = readSync(fd, buf, n, bytes - n, n);
    if (got <= 0) throw Error('Changed index');
    n += got;
  }
  return buf;
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const fileStamp = s => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
const IGNORED_STATES = new Set(['deleted', 'none']);
const STOCK_ROLES = new Set(['stock', 'source']);

// Work on the already verified launch records. Parse directories only at
// report time, off the archive read path. Refuse changed inputs.
function directory(record, inspect) {
  if (!Number.isSafeInteger(record.length) || record.length < 0) throw Error('Changed index');
  function verify(s) {
    if (!s.isFile() || s.nlink !== 1n || s.size !== BigInt(record.length) ||
        fileStamp(s) !== record.stamp)
      throw Error('Changed index');
  }
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) verify(lstatSync(record.path, { bigint: true }));
  const fd = openSync(record.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const check = () => verify(fstatSync(fd, { bigint: true }));
  let hasError = false;
  try {
    check();
    inspect(fd);
    check();
    verify(lstatSync(record.path, { bigint: true }));
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function analyze(targets, catalog, rows, ranges, manifest) {
  const edition = catalog.edition;
  if (!VALID_EDITIONS.has(edition)) throw Error('Invalid edition');
  const watch = new Map(targets.map(key => [key, []]));
  const index = new Map();
  for (let slot = 0; slot < rows.length; slot++) {
    const row = rows[slot];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid archive index');
    const copy = { ...row, slot };
    if (!Object.hasOwn(copy, 'role') || !VALID_ROLES.has(copy.role)) throw Error('Invalid archive role');
    index.set(copy.name, copy);
  }
  const bound = new Map(catalog.files.map(file => [file.name, catalog.lookup.get(file.id)]));
  const sortedRanges = new Map();
  for (const [file, flat] of ranges) {
    const pairs = new Array(flat.length >>> 1);
    for (let i = 0; i < flat.length; i += 2) pairs[i >>> 1] = [flat[i], flat[i + 1]];
    pairs.sort((a, b) => a[0] - b[0]);
    sortedRanges.set(file, pairs);
  }
  function member(key, item) {
    const candidates = watch.get(key), file = bound.get(item.archive);
    if (!candidates || !file) return;
    if (!Number.isSafeInteger(file.length) || file.length < 0) throw Error('Invalid member');
    if (!item.deleted && (!Number.isSafeInteger(item.offset) || !Number.isSafeInteger(item.packed) ||
        item.offset < 0 || item.packed < 0 || item.offset > file.length || item.packed > file.length - item.offset)) {
      throw Error('Invalid member');
    }
    const entry = index.get(item.archive);
    if (!entry) throw Error('Missing archive index');
    const { slot, role } = entry;
    const state = item.deleted ? 'deleted' : coverage(sortedRanges.get(file) ?? EMPTY_RANGES, item);
    if (!candidates.some(row => row.slot === slot && row.state === state))
      candidates.push({ slot, role, state });
  }
  for (const [name, file] of bound) {
    const row = index.get(name);
    if (!row) throw Error('Missing archive index');
    if (!file || !Number.isSafeInteger(file.length) || file.length < 0) throw Error('Invalid archive');
    if (row.priority === null) continue; // stock TRE data uses the TOC
    directory(file, fd => {
      if (name.endsWith('.toc')) {
        if (row.head !== file.length || !Number.isSafeInteger(file.length) || file.length < 0 || file.length > MAX_TOC_BYTES || !indexToc(readExactSync(fd, file.length), { set: member }))
          throw Error('Incomplete TOC');
      } else {
        if (!row.indexHash) throw Error('Unpinned index');
        const tree = readTree(fd, name, file.length, row.priority, 0x7fffffff);
        for (const key of targets) if (tree.has(key)) member(key, tree.get(key));
      }
    });
  }
  const rawManifest = manifest !== undefined ? manifest : catalog.manifest;
  const manifestText = typeof rawManifest === 'string'
    ? rawManifest
    : rawManifest instanceof Uint8Array
      ? UTF8_FATAL.decode(rawManifest)
      : null;
  const parsed = parseUniqueJson(manifestText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed.playerFiles != null && !Array.isArray(parsed.playerFiles)))
    throw Error('Invalid manifest');
  for (const entry of parsed.playerFiles ?? []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('Invalid loose member');
    const { name, id, bytes } = entry;
    const file = catalog.lookup.get(id);
    if (!file || !Number.isSafeInteger(file.length) || file.length < 0 ||
        !Number.isSafeInteger(bytes) || bytes < 0 || bytes > file.length)
      throw Error('Invalid loose member');
    const candidates = watch.get(name);
    if (!candidates) continue;
    const blocks = sortedRanges.get(file) ?? EMPTY_RANGES;
    const state = coverage(blocks, { offset: 0, packed: bytes }, true);
    if (!candidates.some(row => row.role === 'loose' && row.state === state))
      candidates.push({ role: 'loose', state });
  }
  const observations = Array.from(watch.values(), candidates => {
    const touched = candidates.filter(row => !IGNORED_STATES.has(row.state));
    const single = touched.length === 1 && touched[0].state === 'bounded' ? touched[0] : null;
    const status = single ? single.role : touched.length ? 'ambiguous' : candidates.length ? 'unobserved' : 'unindexed';
    const review = STOCK_ROLES.has(status) &&
      candidates.some(row => row.role === 'loose' && row.state !== 'deleted');
    const detail = candidates.map(r => r.role + (r.slot == null ? '' : '#' + r.slot) + '=' + r.state);
    return [status, ...(review ? ['review'] : []), ...detail].join(' ');
  });
  return { edition, observations };
}

export function nativeCoverage(targets) {
  const errMsg = 'Expected 1–512 distinct lower-case virtual asset keys.';
  if (!Array.isArray(targets)) throw Error(errMsg);
  const len = targets.length;
  if (!len || len > 512) throw Error(errMsg);
  const watchTargets = [];
  const seen = new Set();
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(targets, i)) throw Error(errMsg);
    const key = targets[i];
    if (typeof key !== 'string' || key.length > 250 || key.includes('..') ||
        !/^[a-z0-9_-]+\/[a-z0-9_./ -]+\.[a-z0-9]+$/.test(key) || seen.has(key))
      throw Error(errMsg);
    seen.add(key);
    watchTargets.push(key);
  }
  const ranges = new Map();
  let catalog, rows, manifestSnapshot, count = 0, invalid;
  const invalidate = reason => {
    invalid = reason;
    ranges.clear();
    catalog = undefined;
    rows = undefined;
    manifestSnapshot = undefined;
  };
  return {
    start(current, pins, manifest) {
      if (invalid) return;
      if (!current || typeof current !== 'object' || Array.isArray(current) ||
          !(current.lookup instanceof Map) || !Array.isArray(current.files) || !Array.isArray(pins)) return;
      if (catalog) invalidate('multiple manifests');
      else {
        catalog = current;
        rows = pins;
        manifestSnapshot = manifest;
      }
    },
    read(entry, start, end) {
      if (invalid) return;
      if (!catalog || count === 65536) { invalidate('missing manifest or range limit'); return; }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
        invalidate('invalid range');
        return;
      }
      let list = ranges.get(entry);
      if (!list) {
        list = [];
        ranges.set(entry, list);
      }
      list.push(start, end);
      count++;
    },
    report() {
      if (invalid || !catalog) return 'Coverage unavailable: ' + (invalid || 'no manifest');
      try {
        const bound = new Set(catalog.lookup.values());
        for (const file of ranges.keys()) if (!bound.has(file)) return 'Coverage unavailable: selection changed';
        const { edition, observations } = analyze(watchTargets, catalog, rows, ranges, manifestSnapshot);
        return ['Native coverage ' + edition + ', completed ranges ' + count,
          ...observations.map((line, i) => 'Target ' + (i + 1) + ' ' + line)].join('\n');
      } catch { return 'Coverage unavailable: incomplete or changed archive index'; }
    },
  };
}

export function coverageCLI(file) {
  let targets;
  try {
    const info = lstatSync(file, { bigint: true });
    if (!info.isFile() || info.size > 256n * 1024n) throw Error();
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let raw;
    let hasError = false;
    try {
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile() || fileStamp(before) !== fileStamp(info)) throw Error();
      const maxBytes = 256 * 1024;
      const chunks = [];
      let total = 0;
      const chunk = Buffer.allocUnsafe(16384);
      while (true) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, maxBytes + 1 - total), null);
        if (n === 0) break;
        total += n;
        if (total > maxBytes) throw Error();
        chunks.push(Buffer.from(chunk.subarray(0, n)));
      }
      raw = Buffer.concat(chunks, total);
      const after = fstatSync(fd, { bigint: true });
      if (!after.isFile() || fileStamp(after) !== fileStamp(info)) throw Error();
    } catch (err) {
      hasError = true;
      throw err;
    } finally {
      try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
    }
    targets = parseUniqueJson(UTF8_FATAL.decode(raw));
  } catch { throw Error('--native-coverage requires a local JSON watch list (up to 256 KiB).'); }
  const capture = nativeCoverage(targets);
  const hadOther = Object.assign(Object.create(null), {
    SIGINT: process.listenerCount('SIGINT') > 0,
    SIGTERM: process.listenerCount('SIGTERM') > 0,
  });
  let reported = false;
  const finish = (sig) => {
    process.off('SIGINT', finish);
    process.off('SIGTERM', finish);
    if (!reported) {
      reported = true;
      try {
        const buf = Buffer.from(capture.report() + '\n', 'utf8');
        for (let off = 0; off < buf.length;) {
          const n = writeSync(2, buf, off, buf.length - off);
          if (n <= 0) break;
          off += n;
        }
      } catch {}
    }
    if (sig && (hadOther[sig] || process.listenerCount(sig) > 0)) return;
    process.exit(0);
  };
  process.once('SIGINT', finish);
  process.once('SIGTERM', finish);
  return capture;
}
