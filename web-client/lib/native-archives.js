// Standalone [SharedFile] archive resolver for the native WASM64 client.
// Safely parses searchTree_<nn>_<prio> / searchTOC_<nn>_<prio> entries from
// cfg files and resolves confined relative and subfolder .tre/.toc archives
// inside a realpathed game root without following symlinks or accepting
// non-regular files, invalid headers, or oversized archives.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { sameRealPath } from './native-cfg-includes.js';

export const DEFAULT_MAX_ARCHIVES = 512;
export const DEFAULT_MAX_PATH_LEN = 260;
export const DEFAULT_MAX_FILE_BYTES = 2147483647;
export const DEFAULT_MAX_PATH_DEPTH = 16;
export const MIN_ARCHIVE_BYTES = 36;
export const MAX_CFG_BYTES = 1024 * 1024;
export const MAX_HEAD_BYTES = 16 * 1024 * 1024;
export const MAX_INDEX_BYTES = 8 * 1024 * 1024;

// Exact 8-byte little-endian archive headers matching tools/generate-native-pins.mjs,
// lib/visual-mounts.js, and lib/assets.js.
export const MAGIC_TRE5 = Buffer.from('EERT5000', 'ascii');
export const MAGIC_TOC1 = Buffer.from(' COT1000', 'ascii');

const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DRIVE_PREFIX_RE = /^[A-Za-z]:/;
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/;
const RESERVED_WIN_NAME_RE = /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\s*\.|\s*$)/i;
const EXT_RE = /\.(tre|toc)$/i;
const SHARED_SECTION_RE = /^\[([^\]]*)\]$/;
const MAX_PRIORITY_RE = /^maxSearchPriority\s*=\s*(-?\d+)\s*$/i;
const SEARCH_KEY_RE = /^search(Tree|TOC)_(\d{2})_(-?\d+)\s*=\s*(.*)$/i;
const SEARCH_PREFIX_RE = /^search(Tree|TOC)_/i;

const identity = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

function toLatin1Text(input) {
  if (typeof input === 'string') return input;
  if (Buffer.isBuffer(input)) return input.toString('latin1');
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('latin1');
  }
  throw TypeError('Expected cfg text as string or Uint8Array');
}

function assertOptions(options = {}) {
  if (!options || typeof options !== 'object') {
    throw TypeError('options must be an object');
  }
  const maxArchives = options.maxArchives ?? DEFAULT_MAX_ARCHIVES;
  const maxPathLen = options.maxPathLen ?? DEFAULT_MAX_PATH_LEN;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxPathDepth = options.maxPathDepth ?? DEFAULT_MAX_PATH_DEPTH;
  const headBytes = options.headBytes ?? MIN_ARCHIVE_BYTES;
  const includeHeadSha256 = options.includeHeadSha256 ?? true;
  const validateIndexBounds = options.validateIndexBounds ?? false;
  const respectMaxSearchPriority = options.respectMaxSearchPriority ?? true;
  const maxSearchPriority = options.maxSearchPriority;

  if (!Number.isSafeInteger(maxArchives) || maxArchives < 0) {
    throw RangeError('Invalid maxArchives');
  }
  if (!Number.isSafeInteger(maxPathLen) || maxPathLen < 5) {
    throw RangeError('Invalid maxPathLen');
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < MIN_ARCHIVE_BYTES) {
    throw RangeError('Invalid maxFileBytes');
  }
  if (!Number.isSafeInteger(maxPathDepth) || maxPathDepth < 1) {
    throw RangeError('Invalid maxPathDepth');
  }
  if (!Number.isSafeInteger(headBytes) || headBytes < MIN_ARCHIVE_BYTES || headBytes > MAX_HEAD_BYTES) {
    throw RangeError('Invalid headBytes');
  }
  if (maxSearchPriority !== undefined && (!Number.isSafeInteger(maxSearchPriority) || maxSearchPriority < 0)) {
    throw RangeError('Invalid maxSearchPriority');
  }

  return {
    maxArchives: maxArchives || 0,
    maxPathLen,
    maxFileBytes,
    maxPathDepth,
    headBytes,
    includeHeadSha256: Boolean(includeHeadSha256),
    validateIndexBounds: Boolean(validateIndexBounds),
    respectMaxSearchPriority: Boolean(respectMaxSearchPriority),
    maxSearchPriority: maxSearchPriority === undefined ? undefined : (maxSearchPriority || 0),
  };
}

function trimLeftSpaceTab(s) {
  let start = 0;
  while (start < s.length && (s.charCodeAt(start) === 0x20 || s.charCodeAt(start) === 0x09)) start++;
  return start === 0 ? s : s.slice(start);
}

function trimRightSpaceTab(s) {
  let end = s.length;
  while (end > 0 && (s.charCodeAt(end - 1) === 0x20 || s.charCodeAt(end - 1) === 0x09)) end--;
  return end === s.length ? s : s.slice(0, end);
}

function stripUnquotedComment(line) {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '#' || ch === ';' || (ch === '/' && line[i + 1] === '/')) {
      return trimRightSpaceTab(line.slice(0, i));
    }
  }
  return trimRightSpaceTab(line);
}

// Strip unquoted inline comments (#, ;, //) while preserving quotes so control
// chars inside values remain intact for explicit rejection.
function parseCfgAssignmentValue(rawRhs) {
  const startTrimmed = trimLeftSpaceTab(rawRhs);
  if (!startTrimmed) return { ok: false, reason: 'empty_path' };

  if (startTrimmed[0] === '"') {
    const closeIdx = startTrimmed.indexOf('"', 1);
    if (closeIdx < 0) return { ok: false, reason: 'malformed_quote' };
    const value = startTrimmed.slice(1, closeIdx);
    const tail = trimLeftSpaceTab(startTrimmed.slice(closeIdx + 1));
    if (tail && !tail.startsWith('#') && !tail.startsWith(';') && !tail.startsWith('//')) {
      return { ok: false, reason: 'malformed_value' };
    }
    if (!value) return { ok: false, reason: 'empty_path' };
    return { ok: true, value };
  }

  let cut = startTrimmed.length;
  for (let i = 0; i < startTrimmed.length; i++) {
    const ch = startTrimmed[i];
    if (ch === '#' || ch === ';') {
      cut = i;
      break;
    }
    if (ch === '/' && startTrimmed[i + 1] === '/') {
      cut = i;
      break;
    }
  }
  const value = trimRightSpaceTab(startTrimmed.slice(0, cut));
  if (!value) return { ok: false, reason: 'empty_path' };
  return { ok: true, value };
}

function isCommentLine(trimmedLeft) {
  return !trimmedLeft || trimmedLeft.startsWith('#') || trimmedLeft.startsWith(';') || trimmedLeft.startsWith('//');
}

export function normalizeArchiveRelPath(rawPath, { maxPathLen = DEFAULT_MAX_PATH_LEN, maxPathDepth = DEFAULT_MAX_PATH_DEPTH, expectedKind } = {}) {
  if (typeof rawPath !== 'string' || !rawPath) {
    return { ok: false, reason: 'empty_path' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, reason: 'nul_byte' };
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    return { ok: false, reason: 'control_char' };
  }
  if (rawPath.length > maxPathLen) {
    return { ok: false, reason: 'path_too_long' };
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || DRIVE_PREFIX_RE.test(rawPath)) {
    return { ok: false, reason: 'absolute_path' };
  }

  const slashPath = rawPath.replaceAll('\\', '/');
  if (slashPath.length > maxPathLen) {
    return { ok: false, reason: 'path_too_long' };
  }

  const parts = slashPath.split('/');
  if (parts.length > maxPathDepth) {
    return { ok: false, reason: 'path_too_deep' };
  }

  for (const part of parts) {
    if (!part) return { ok: false, reason: 'empty_segment' };
    if (part === '.' || part === '..') return { ok: false, reason: 'traversal' };
    if (part.includes('..')) return { ok: false, reason: 'traversal' };
    if (part.includes(':')) return { ok: false, reason: 'invalid_char' };
    if (part.endsWith(' ') || part.endsWith('.')) return { ok: false, reason: 'invalid_segment' };
    if (!SEGMENT_RE.test(part)) return { ok: false, reason: 'invalid_segment' };
    if (RESERVED_WIN_NAME_RE.test(part)) return { ok: false, reason: 'reserved_name' };
  }

  const leaf = parts[parts.length - 1];
  const extMatch = EXT_RE.exec(leaf);
  if (!extMatch) {
    return { ok: false, reason: 'invalid_extension' };
  }
  const kind = extMatch[1].toLowerCase();
  if (expectedKind && kind !== expectedKind) {
    return { ok: false, reason: 'kind_mismatch' };
  }

  const diskRelPath = parts.join('/');
  const relPath = diskRelPath.toLowerCase();
  const name = leaf.toLowerCase();
  return { ok: true, parts, diskRelPath, relPath, name, kind };
}

export function validateArchiveMagic(head, kind, fileBytes, { validateIndexBounds = false } = {}) {
  let sizeBig;
  if (typeof fileBytes === 'bigint') {
    if (fileBytes < 0n) return { ok: false, reason: 'invalid_size' };
    sizeBig = fileBytes;
  } else if (typeof fileBytes === 'number' && Number.isSafeInteger(fileBytes) && fileBytes >= 0) {
    sizeBig = BigInt(fileBytes);
  } else {
    return { ok: false, reason: 'invalid_size' };
  }
  if (sizeBig < BigInt(MIN_ARCHIVE_BYTES)) {
    return { ok: false, reason: 'file_too_small' };
  }
  if (!Buffer.isBuffer(head) || head.length < MIN_ARCHIVE_BYTES) {
    return { ok: false, reason: 'short_header' };
  }

  if (kind === 'tre') {
    if (!head.subarray(0, 8).equals(MAGIC_TRE5)) {
      return { ok: false, reason: 'invalid_magic' };
    }
    if (validateIndexBounds) {
      const indexOffset = head.readUInt32LE(12);
      const tableSize = head.readUInt32LE(20);
      const nameSize = head.readUInt32LE(28);
      const indexSize = tableSize + nameSize;
      if (
        indexOffset < MIN_ARCHIVE_BYTES ||
        tableSize <= 0 ||
        nameSize <= 0 ||
        indexSize > MAX_INDEX_BYTES ||
        BigInt(indexOffset) + BigInt(indexSize) > sizeBig
      ) {
        return { ok: false, reason: 'invalid_index_bounds' };
      }
    }
    return { ok: true, kind: 'tre', magic: 'EERT5000' };
  }

  if (kind === 'toc') {
    if (!head.subarray(0, 8).equals(MAGIC_TOC1)) {
      return { ok: false, reason: 'invalid_magic' };
    }
    if (validateIndexBounds) {
      const versionFlag = head.readUInt32LE(8);
      const archiveTableSize = head.readUInt32LE(32);
      if (versionFlag !== 0 || BigInt(MIN_ARCHIVE_BYTES) + BigInt(archiveTableSize) > sizeBig) {
        return { ok: false, reason: 'invalid_index_bounds' };
      }
    }
    return { ok: true, kind: 'toc', magic: ' COT1000' };
  }

  return { ok: false, reason: 'invalid_kind' };
}

export function parseSharedFileCfg(cfgText, { maxEntries = 4096, source } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 0) {
    throw RangeError('Invalid maxEntries');
  }
  const text = toLatin1Text(cfgText).replace(/^(?:\ufeff|\xef\xbb\xbf)+/, '');

  const entries = [];
  const rejected = [];
  let inSharedFile = false;
  let maxSearchPriority;
  let order = 0;

  const lines = text.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const lineLeft = trimLeftSpaceTab(rawLine);
    if (isCommentLine(lineLeft)) continue;

    if (lineLeft.startsWith('[')) {
      const noComment = stripUnquotedComment(lineLeft);
      const secMatch = SHARED_SECTION_RE.exec(noComment);
      inSharedFile = Boolean(secMatch && secMatch[1].trim().toLowerCase() === 'sharedfile');
      continue;
    }
    if (!inSharedFile) continue;

    const maxMatch = MAX_PRIORITY_RE.exec(stripUnquotedComment(lineLeft));
    if (maxMatch) {
      const parsedMax = Number(maxMatch[1]);
      if (Number.isSafeInteger(parsedMax) && parsedMax >= 0) {
        maxSearchPriority = parsedMax || 0;
      } else {
        rejected.push({ rawPath: maxMatch[1], reason: 'invalid_max_priority', ...(source ? { source } : {}) });
      }
      continue;
    }

    const eqIdx = lineLeft.indexOf('=');
    const keyPart = eqIdx >= 0 ? lineLeft.slice(0, eqIdx).trim() : '';
    if (!SEARCH_PREFIX_RE.test(keyPart)) continue;

    const match = SEARCH_KEY_RE.exec(lineLeft);
    if (!match) {
      rejected.push({ rawPath: rawLine.trim(), reason: 'invalid_search_key', ...(source ? { source } : {}) });
      continue;
    }

    const [, rawKind, rawSku, rawPrio, rawRhs] = match;
    const kind = rawKind.toLowerCase() === 'toc' ? 'toc' : 'tre';
    const sku = Number(rawSku) || 0;
    const priority = Number(rawPrio) || 0;
    const valueResult = parseCfgAssignmentValue(rawRhs);
    if (!valueResult.ok) {
      rejected.push({
        rawPath: rawRhs,
        priority: Number.isSafeInteger(priority) ? priority : undefined,
        kind,
        reason: valueResult.reason,
        ...(source ? { source } : {}),
      });
      continue;
    }

    if (sku > 31) {
      rejected.push({
        rawPath: valueResult.value,
        priority: Number.isSafeInteger(priority) ? priority : undefined,
        kind,
        reason: 'invalid_sku',
        ...(source ? { source } : {}),
      });
      continue;
    }

    if (!Number.isSafeInteger(priority) || priority < 0) {
      rejected.push({
        rawPath: valueResult.value,
        priority: Number.isSafeInteger(priority) ? priority : undefined,
        kind,
        reason: 'invalid_priority',
        ...(source ? { source } : {}),
      });
      continue;
    }

    if (entries.length >= maxEntries) {
      rejected.push({
        rawPath: valueResult.value,
        priority,
        kind,
        reason: 'max_entries_exceeded',
        ...(source ? { source } : {}),
      });
      continue;
    }

    entries.push({
      key: `search${kind === 'toc' ? 'TOC' : 'Tree'}_${rawSku}_${priority}`,
      kind,
      sku,
      priority,
      rawPath: valueResult.value,
      order: order++,
      ...(source ? { source } : {}),
    });
  }

  return { maxSearchPriority, entries, rejected };
}

function resolveConfinedEntry(root, parts) {
  let cur = root;
  let stat;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    try {
      stat = lstatSync(cur, { bigint: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return { status: 'missing', reason: 'missing' };
      if (err?.code === 'ENOTDIR') return { status: 'rejected', reason: 'parent_not_directory' };
      return { status: 'rejected', reason: 'stat_failed' };
    }
    if (stat.isSymbolicLink()) return { status: 'rejected', reason: 'symlink' };

    const isLeaf = i === parts.length - 1;
    if (isLeaf ? !stat.isFile() : !stat.isDirectory()) {
      return { status: 'rejected', reason: isLeaf ? 'not_regular_file' : 'not_a_directory' };
    }
    if (isLeaf && stat.nlink !== 1n) {
      return { status: 'rejected', reason: 'hardlink' };
    }

    let real;
    try {
      real = realpathSync.native(cur);
    } catch {
      return { status: 'rejected', reason: 'realpath_failed' };
    }
    const rel = relative(root, real);
    if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel) || !sameRealPath(real, cur)) {
      return { status: 'rejected', reason: 'escapes_root' };
    }
    cur = real;
  }
  return { status: 'ok', path: cur, stat };
}

function readHeaderAndVerify(filePath, initialStat, opts) {
  const stamp = identity(initialStat);
  let fd;
  try {
    fd = openSync(filePath, OPEN_READ);
  } catch (err) {
    if (err?.code === 'ELOOP') return { ok: false, reason: 'symlink' };
    if (err?.code === 'ENOENT') return { ok: false, reason: 'missing', missing: true };
    return { ok: false, reason: 'open_failed' };
  }
  let hasError = false;
  try {
    const fdBefore = fstatSync(fd, { bigint: true });
    if (!fdBefore.isFile()) return { ok: false, reason: 'not_regular_file' };
    if (fdBefore.nlink !== 1n) return { ok: false, reason: 'hardlink' };
    if (identity(fdBefore) !== stamp) return { ok: false, reason: 'file_changed' };

    const toRead = Number(fdBefore.size < BigInt(opts.headBytes) ? fdBefore.size : BigInt(opts.headBytes));
    const buf = Buffer.allocUnsafe(toRead);
    for (let pos = 0; pos < toRead;) {
      const got = readSync(fd, buf, pos, toRead - pos, pos);
      if (got <= 0) return { ok: false, reason: 'file_changed' };
      pos += got;
    }

    const fdAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(filePath, { bigint: true });
    if (
      !fdAfter.isFile() ||
      fdAfter.nlink !== 1n ||
      pathAfter.isSymbolicLink() ||
      !pathAfter.isFile() ||
      pathAfter.nlink !== 1n ||
      identity(fdAfter) !== stamp ||
      identity(pathAfter) !== stamp ||
      !sameRealPath(realpathSync.native(filePath), filePath)
    ) {
      return { ok: false, reason: 'file_changed' };
    }

    return { ok: true, head: buf, stamp };
  } catch {
    hasError = true;
    return { ok: false, reason: 'read_failed' };
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function compareOverrideDesc(a, b) {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.sku !== b.sku) return b.sku - a.sku;
  if (a.kind !== b.kind) return a.kind === 'tre' ? -1 : 1;
  return b.order - a.order;
}

function compareMountAsc(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.sku !== b.sku) return a.sku - b.sku;
  if (a.kind !== b.kind) return a.kind === 'toc' ? -1 : 1;
  return a.order - b.order;
}

export function resolveArchives(gameRoot, entries, options = {}) {
  const opts = assertOptions(options);
  if (typeof gameRoot !== 'string' || !gameRoot || gameRoot.includes('\0')) {
    throw Error('Invalid gameRoot');
  }
  const root = realpathSync.native(resolve(gameRoot));
  const rootStat = lstatSync(root, { bigint: true });
  if (!rootStat.isDirectory()) {
    throw Error('gameRoot is not a directory');
  }
  if (!Array.isArray(entries)) {
    throw TypeError('entries must be an array');
  }

  const missing = [];
  const rejected = [];
  const candidates = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') {
      rejected.push({ rawPath: String(entry), reason: 'invalid_entry' });
      continue;
    }
    const rawPath = entry.rawPath;
    const priority = entry.priority === 0 ? 0 : entry.priority;
    const sku = Number.isSafeInteger(entry.sku) && entry.sku >= 0 ? (entry.sku || 0) : 0;
    const order = Number.isSafeInteger(entry.order) && entry.order >= 0 ? (entry.order || 0) : i;
    const declaredKind = entry.kind === 'tre' || entry.kind === 'toc' ? entry.kind : undefined;

    if (!Number.isSafeInteger(priority) || priority < 0) {
      rejected.push({ rawPath, priority, ...(declaredKind ? { kind: declaredKind } : {}), reason: 'invalid_priority' });
      continue;
    }

    const norm = normalizeArchiveRelPath(rawPath, {
      maxPathLen: opts.maxPathLen,
      maxPathDepth: opts.maxPathDepth,
      expectedKind: declaredKind,
    });
    if (!norm.ok) {
      rejected.push({
        rawPath,
        priority,
        ...(declaredKind ? { kind: declaredKind } : {}),
        reason: norm.reason,
      });
      continue;
    }

    if (opts.respectMaxSearchPriority && opts.maxSearchPriority !== undefined && priority > opts.maxSearchPriority) {
      rejected.push({
        rawPath,
        relPath: norm.relPath,
        priority,
        kind: norm.kind,
        reason: 'priority_exceeds_max',
      });
      continue;
    }

    candidates.push({
      rawPath,
      parts: norm.parts,
      relPath: norm.relPath,
      name: norm.name,
      kind: norm.kind,
      priority,
      sku,
      order,
    });
  }

  // Deduplicate canonical paths keeping the highest-priority / latest-declared
  // winner (matching TreeFile::addSearchNode override precedence).
  candidates.sort(compareOverrideDesc);

  const seenCanonical = new Set();
  const seenRelPath = new Set();
  const seenInode = new Set();
  const seenMissing = new Set();
  const accepted = [];

  for (const cand of candidates) {
    const located = resolveConfinedEntry(root, cand.parts);
    if (located.status === 'missing') {
      if (!seenMissing.has(cand.relPath)) {
        seenMissing.add(cand.relPath);
        missing.push({
          relPath: cand.relPath,
          name: cand.name,
          priority: cand.priority,
          kind: cand.kind,
          rawPath: cand.rawPath,
          reason: located.reason,
        });
      }
      continue;
    }
    if (located.status !== 'ok') {
      rejected.push({
        rawPath: cand.rawPath,
        relPath: cand.relPath,
        priority: cand.priority,
        kind: cand.kind,
        reason: located.reason,
      });
      continue;
    }

    const { path: realPath, stat } = located;
    const inodeKey = `${stat.dev}:${stat.ino}`;
    if (seenCanonical.has(realPath) || seenRelPath.has(cand.relPath) || seenInode.has(inodeKey)) {
      continue;
    }

    if (stat.size > BigInt(opts.maxFileBytes)) {
      rejected.push({
        rawPath: cand.rawPath,
        relPath: cand.relPath,
        priority: cand.priority,
        kind: cand.kind,
        bytes: stat.size <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(stat.size) : stat.size.toString(),
        reason: 'exceeds_max_file_bytes',
      });
      continue;
    }

    if (stat.size < BigInt(MIN_ARCHIVE_BYTES)) {
      rejected.push({
        rawPath: cand.rawPath,
        relPath: cand.relPath,
        priority: cand.priority,
        kind: cand.kind,
        bytes: Number(stat.size),
        reason: 'file_too_small',
      });
      continue;
    }

    const headResult = readHeaderAndVerify(realPath, stat, opts);
    if (!headResult.ok) {
      if (headResult.missing) {
        if (!seenMissing.has(cand.relPath)) {
          seenMissing.add(cand.relPath);
          missing.push({
            relPath: cand.relPath,
            name: cand.name,
            priority: cand.priority,
            kind: cand.kind,
            rawPath: cand.rawPath,
            reason: 'missing',
          });
        }
      } else {
        rejected.push({
          rawPath: cand.rawPath,
          relPath: cand.relPath,
          priority: cand.priority,
          kind: cand.kind,
          reason: headResult.reason,
        });
      }
      continue;
    }

    const magicCheck = validateArchiveMagic(headResult.head, cand.kind, stat.size, {
      validateIndexBounds: opts.validateIndexBounds,
    });
    if (!magicCheck.ok) {
      rejected.push({
        rawPath: cand.rawPath,
        relPath: cand.relPath,
        priority: cand.priority,
        kind: cand.kind,
        reason: magicCheck.reason,
      });
      continue;
    }

    seenCanonical.add(realPath);
    seenRelPath.add(cand.relPath);
    seenInode.add(inodeKey);

    const record = {
      relPath: cand.relPath,
      name: cand.name,
      priority: cand.priority,
      sku: cand.sku,
      order: cand.order,
      kind: cand.kind,
      bytes: Number(stat.size),
      stamp: headResult.stamp,
      ...(opts.includeHeadSha256 ? { headSha256: sha256Hex(headResult.head) } : {}),
    };
    accepted.push(record);
  }

  // Restore ascending priority order before enforcing maxArchives so base
  // mounts are preserved ahead of overflow overlays.
  accepted.sort(compareMountAsc);

  const archives = [];
  for (let i = 0; i < accepted.length; i++) {
    const item = accepted[i];
    if (i >= opts.maxArchives) {
      rejected.push({
        rawPath: item.relPath,
        relPath: item.relPath,
        priority: item.priority,
        kind: item.kind,
        reason: 'max_archives_exceeded',
      });
      continue;
    }
    const { sku: _sku, order: _order, ...publicItem } = item;
    archives.push(publicItem);
  }

  return { archives, missing, rejected };
}

function readConfinedCfg(root, cfgName, maxCfgBytes, maxPathLen = DEFAULT_MAX_PATH_LEN, maxPathDepth = DEFAULT_MAX_PATH_DEPTH) {
  if (typeof cfgName !== 'string' || !cfgName || cfgName.includes('\0') || CONTROL_CHAR_RE.test(cfgName)) {
    return { status: 'rejected', reason: 'invalid_cfg_name' };
  }
  if (cfgName.length > maxPathLen) {
    return { status: 'rejected', reason: 'path_too_long' };
  }
  if (cfgName.startsWith('/') || cfgName.startsWith('\\') || DRIVE_PREFIX_RE.test(cfgName)) {
    return { status: 'rejected', reason: 'absolute_cfg_path' };
  }
  const parts = cfgName.replaceAll('\\', '/').split('/');
  if (parts.length > maxPathDepth) {
    return { status: 'rejected', reason: 'path_too_deep' };
  }
  if (parts.some(p => !p || p === '.' || p === '..' || p.includes('..') || p.includes(':') || p.endsWith(' ') || p.endsWith('.') || !SEGMENT_RE.test(p) || RESERVED_WIN_NAME_RE.test(p))) {
    return { status: 'rejected', reason: 'invalid_cfg_name' };
  }

  const located = resolveConfinedEntry(root, parts);
  if (located.status !== 'ok') return located;

  const { path: filePath, stat } = located;
  if (stat.size > BigInt(maxCfgBytes)) {
    return { status: 'rejected', reason: 'cfg_too_large' };
  }

  const stamp = identity(stat);
  let fd;
  try {
    fd = openSync(filePath, OPEN_READ);
  } catch (err) {
    if (err?.code === 'ELOOP') return { status: 'rejected', reason: 'symlink' };
    if (err?.code === 'ENOENT') return { status: 'missing', reason: 'missing' };
    return { status: 'rejected', reason: 'cfg_open_failed' };
  }
  let hasError = false;
  try {
    const fdBefore = fstatSync(fd, { bigint: true });
    if (!fdBefore.isFile() || identity(fdBefore) !== stamp) {
      return { status: 'rejected', reason: 'cfg_changed' };
    }
    if (fdBefore.nlink !== 1n) {
      return { status: 'rejected', reason: 'hardlink' };
    }
    const length = Number(fdBefore.size);
    const buf = Buffer.allocUnsafe(length);
    for (let pos = 0; pos < length;) {
      const got = readSync(fd, buf, pos, length - pos, pos);
      if (got <= 0) return { status: 'rejected', reason: 'cfg_changed' };
      pos += got;
    }
    const fdAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(filePath, { bigint: true });
    if (
      !fdAfter.isFile() ||
      fdAfter.nlink !== 1n ||
      pathAfter.isSymbolicLink() ||
      !pathAfter.isFile() ||
      pathAfter.nlink !== 1n ||
      identity(fdAfter) !== stamp ||
      identity(pathAfter) !== stamp ||
      !sameRealPath(realpathSync.native(filePath), filePath)
    ) {
      return { status: 'rejected', reason: 'cfg_changed' };
    }
    return { status: 'ok', text: buf.toString('latin1') };
  } catch {
    hasError = true;
    return { status: 'rejected', reason: 'cfg_read_failed' };
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

export function loadArchivesFromCfgs(gameRoot, cfgFiles = ['client.cfg', 'live.cfg', 'custom.cfg'], options = {}) {
  const opts = assertOptions(options);
  const maxCfgBytes = options.maxCfgBytes ?? MAX_CFG_BYTES;
  if (!Number.isSafeInteger(maxCfgBytes) || maxCfgBytes < 0) {
    throw RangeError('Invalid maxCfgBytes');
  }
  if (!Array.isArray(cfgFiles)) {
    throw TypeError('cfgFiles must be an array');
  }
  if (typeof gameRoot !== 'string' || !gameRoot || gameRoot.includes('\0')) {
    throw Error('Invalid gameRoot');
  }
  const root = realpathSync.native(resolve(gameRoot));
  const rootStat = lstatSync(root, { bigint: true });
  if (!rootStat.isDirectory()) {
    throw Error('gameRoot is not a directory');
  }

  const defaultMaxEntries = Number.isSafeInteger(opts.maxArchives * 8) ? Math.max(opts.maxArchives * 8, 4096) : Number.MAX_SAFE_INTEGER;
  const maxEntries = options.maxEntries ?? defaultMaxEntries;
  const mergedEntries = [];
  const preRejected = [];
  let maxSearchPriority = opts.maxSearchPriority;
  let globalOrder = 0;

  for (const cfgName of cfgFiles) {
    const read = readConfinedCfg(root, cfgName, maxCfgBytes, opts.maxPathLen, opts.maxPathDepth);
    if (read.status === 'missing') continue;
    if (read.status !== 'ok') {
      preRejected.push({ rawPath: cfgName, reason: read.reason, source: cfgName });
      continue;
    }
    const parsed = parseSharedFileCfg(read.text, { maxEntries: Math.max(0, maxEntries - mergedEntries.length), source: cfgName });
    if (parsed.maxSearchPriority !== undefined && opts.maxSearchPriority === undefined) {
      maxSearchPriority = parsed.maxSearchPriority;
    }
    for (const r of parsed.rejected) preRejected.push(r);
    for (const e of parsed.entries) {
      mergedEntries.push({ ...e, order: globalOrder++ });
    }
  }

  const result = resolveArchives(root, mergedEntries, {
    ...options,
    maxSearchPriority,
  });
  if (preRejected.length) {
    result.rejected = preRejected.concat(result.rejected);
  }
  return result;
}
