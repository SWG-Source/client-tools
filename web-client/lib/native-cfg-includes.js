// Recursive, strictly confined `.include` discovery for native client cfg files.
// Follows the same conventions as lib/native-app.js and public/native/stock.mjs.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, parse, relative, sep } from 'node:path';

import { CLASSIC_CONFIGS, STOCK_CONFIGS } from './classic-files.js';
export const STOCK_CFG_NAMES = STOCK_CONFIGS;
export const EXTRA_CFG_NAMES = CLASSIC_CONFIGS.slice(STOCK_CONFIGS.length);
export const CFG_NAMES = CLASSIC_CONFIGS;

export const DEFAULT_ALLOWED_EXTENSIONS = Object.freeze(['.cfg', '.inc']);
export const BLOCKED_EXTENSIONS = new Set([
  '.env', '.pem', '.key', '.crt', '.cer', '.der', '.p12', '.pfx', '.jks', '.keystore', '.secret',
  '.kdbx', '.ppk', '.ssh', '.gpg', '.asc',
  '.exe', '.dll', '.so', '.dylib', '.sys', '.drv', '.scr', '.com', '.msi', '.msp',
  '.bat', '.cmd', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.psm1', '.psd1',
  '.vbs', '.vbe', '.wsf', '.wsh', '.hta', '.js', '.mjs', '.cjs', '.ts', '.py', '.pl',
  '.rb', '.php', '.jar', '.war', '.class', '.elf', '.app', '.dmg', '.pkg', '.deb', '.rpm',
  '.reg', '.lnk', '.url',
]);
const DEFAULT_ALLOWED_EXT_SET = new Set(DEFAULT_ALLOWED_EXTENSIONS);

export const DEFAULT_MAX_DEPTH = 8;
export const DEFAULT_MAX_FILES = 64;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB, matching MAX_CFG in lib/native-app.js
export const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024; // 8 MiB

const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const LEAD_BOM = /^(?:\ufeff|\xef\xbb\xbf)+/;
const LEAD_INVISIBLE = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u0085\u00ad\u034f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069]|\xe2\x80[\x8b-\x8f\xaa-\xae]|\xe2\x81[\xa0-\xa9]|\xc2[\x85\xa0])+/;
const INVISIBLE_FORMAT_CHARS = /(?:\xef\xbb\xbf|\xe2\x80[\x8b-\x8f\xaa-\xae]|\xe2\x81[\xa0-\xa9]|\xc2[\x85\xa0]|[\p{Cf}\u034f\u180e\u0085])/gu;
const PART_STRIP_CHARS = /(?:\s|\xef\xbb\xbf|\xe2\x80[\x8b-\x8f\xaa-\xae]|\xe2\x81[\xa0-\xa9]|\xc2[\x85\xa0]|[\p{Cf}\u034f\u180e\u0085])/gu;
const COMMENT_LINE = /^(?:;|#|\/\/)/;
const TRAILER_OK = /^(?:[ \t]*(?:(?:[#;]|\/\/).*)?)?$/;
const INCLUDE_PREFIX = /^\.include(?:[ \t]+|$)/;
const DRIVE_PREFIX = /^[A-Za-z]:/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
const SECRET_BASENAME = /^id_(?:rsa|dsa|ecdsa|ed25519)$/i;
const VALID_EXTENSION = /^\.[a-z0-9_-]+$/i;

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');
const statIdentity = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');

// Compare expected path against OS realpath. On POSIX require exact equality;
// on Windows NTFS allow same-length case differences only after verifying no
// path segment below the root is a symlink or junction.
export function sameRealPath(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected || !actual ||
      expected.includes('\0') || actual.includes('\0')) return false;
  if (expected === actual) return true;
  if (process.platform !== 'win32') return false;
  if (expected.length !== actual.length || expected.toLowerCase() !== actual.toLowerCase()) return false;
  if (!isAbsolute(expected)) return false;
  const { root } = parse(expected);
  if (!root || !expected.startsWith(root)) return false;
  const rest = expected.slice(root.length);
  if (rest) {
    let cur = root;
    for (const seg of rest.split(sep)) {
      if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')) return false;
      cur = join(cur, seg);
      let st;
      try { st = lstatSync(cur, { bigint: true }); }
      catch { return false; }
      if (st.isSymbolicLink()) return false;
    }
  }
  return true;
}

function decodeCfgText(input) {
  if (typeof input === 'string') return input.replace(LEAD_BOM, '');
  let buf;
  if (Buffer.isBuffer(input)) {
    buf = input;
  } else if (ArrayBuffer.isView(input)) {
    buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  } else {
    throw new TypeError('cfg input must be a Buffer, TypedArray, or string');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    const body = buf.subarray(2);
    return body.subarray(0, body.length - (body.length & 1)).toString('utf16le').replace(LEAD_BOM, '');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const evenLen = (buf.length - 2) & ~1;
    const swapped = Buffer.allocUnsafe(evenLen);
    buf.subarray(2, 2 + evenLen).copy(swapped);
    swapped.swap16();
    return swapped.toString('utf16le').replace(LEAD_BOM, '');
  }
  return buf.toString('latin1').replace(LEAD_BOM, '');
}

function formatInvalidExtension(entry) {
  if (typeof entry === 'string') return entry;
  try {
    return String(entry);
  } catch {
    return `<${typeof entry}>`;
  }
}

function normalizeAllowedExtensions(allowedExtensions) {
  if (allowedExtensions === DEFAULT_ALLOWED_EXTENSIONS) return DEFAULT_ALLOWED_EXT_SET;
  if (!(allowedExtensions instanceof Set) && !Array.isArray(allowedExtensions)) {
    throw new TypeError('allowedExtensions must be an Array or Set of extensions starting with "."');
  }
  const normalized = new Set();
  for (const entry of allowedExtensions) {
    if (typeof entry !== 'string' || !VALID_EXTENSION.test(entry)) {
      throw new TypeError(`Invalid extension in allowedExtensions: ${formatInvalidExtension(entry)}`);
    }
    normalized.add(entry.toLowerCase());
  }
  return normalized;
}

function getExtension(segment) {
  const dot = segment.lastIndexOf('.');
  if (dot <= 0) return '';
  return segment.slice(dot).toLowerCase();
}

function isWindowsReservedName(segment, hasSpace = true) {
  if (segment.includes(':')) return true;
  const firstDot = segment.indexOf('.');
  const stem = firstDot >= 0 ? segment.slice(0, firstDot) : segment;
  return WINDOWS_RESERVED_NAME.test(hasSpace ? stem.trimEnd() : stem);
}

function hasBlockedExtensionOrName(segment, nonAscii = true, hasSpace = true, hasInvisible = true) {
  const lower = (hasInvisible ? segment.replace(INVISIBLE_FORMAT_CHARS, '') : segment).toLowerCase();
  // Catch secret basenames and double-extension disguises like id_rsa .cfg, secret.pem .cfg, or a.env\u200b.cfg.
  const parts = lower.split('.');
  for (let i = 0; i < parts.length; i++) {
    const cleanedPart = (nonAscii || hasSpace) ? parts[i].replace(PART_STRIP_CHARS, '') : parts[i];
    if (!cleanedPart) continue;
    if (SECRET_BASENAME.test(cleanedPart)) return true;
    if (i > 0 && BLOCKED_EXTENSIONS.has('.' + cleanedPart)) return true;
  }
  return false;
}

function scanPathChars(str) {
  let nonAscii = false;
  let hasSpace = false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return 1;
    if (code >= 0x80) nonAscii = true;
    else if (code === 0x20) hasSpace = true;
  }
  return (nonAscii ? 2 : 0) | (hasSpace ? 4 : 0);
}

function normalizeIncludePathWithSet(raw, allowedSet) {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid-path' };
  if (raw.length === 0) return { ok: false, reason: 'empty' };
  const flags = scanPathChars(raw);
  if (flags & 1) return { ok: false, reason: raw.includes('\0') ? 'nul-byte' : 'control-char' };
  const nonAscii = (flags & 2) !== 0;
  const hasSpace = (flags & 4) !== 0;

  const cleanedRaw = nonAscii ? raw.replace(INVISIBLE_FORMAT_CHARS, '') : raw;
  const hasInvisible = nonAscii && cleanedRaw !== raw;
  if (cleanedRaw.length === 0) return { ok: false, reason: 'empty' };

  if (cleanedRaw.startsWith('/') || cleanedRaw.startsWith('\\') || DRIVE_PREFIX.test(cleanedRaw)) {
    return { ok: false, reason: 'absolute' };
  }
  if (cleanedRaw.endsWith('/') || cleanedRaw.endsWith('\\')) {
    return { ok: false, reason: 'invalid-path' };
  }

  const unified = cleanedRaw.includes('\\') ? cleanedRaw.replaceAll('\\', '/') : cleanedRaw;
  if (unified.startsWith('/') || DRIVE_PREFIX.test(unified)) {
    return { ok: false, reason: 'absolute' };
  }

  const segments = [];
  for (const part of unified.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return { ok: false, reason: 'traversal' };
    if (part.startsWith('.')) return { ok: false, reason: 'dotfile' };
    if (isWindowsReservedName(part, hasSpace || nonAscii)) return { ok: false, reason: 'reserved-name' };
    segments.push(part);
  }
  if (segments.length === 0) return { ok: false, reason: 'empty' };

  for (const segment of segments) {
    if (hasBlockedExtensionOrName(segment, nonAscii, hasSpace, hasInvisible)) return { ok: false, reason: 'blocked-extension' };
  }
  const leaf = segments[segments.length - 1];
  const ext = getExtension(leaf);
  if (!allowedSet.has(ext)) return { ok: false, reason: 'disallowed-extension' };
  if (hasInvisible) return { ok: false, reason: 'control-char' };

  return { ok: true, relPath: segments.join('/'), segments };
}

/**
 * Validate and normalize a cfg path relative to the game root.
 * Returns `{ ok: true, relPath, segments }` or `{ ok: false, reason }`.
 */
export function normalizeIncludePath(raw, { allowedExtensions = DEFAULT_ALLOWED_EXTENSIONS } = {}) {
  const allowedSet = normalizeAllowedExtensions(allowedExtensions);
  return normalizeIncludePathWithSet(raw, allowedSet);
}

/**
 * Parse `.include` directives from raw cfg bytes or text.
 * Supports `.include "..."`, `.include '...'`, and unquoted `.include <file>`.
 * Ignores `//`, `#`, and `;` comments (leading and trailing).
 * Handles UTF-16LE/BE and UTF-8 BOM, CRLF/CR/LF endings, and Latin-1 bytes cleanly.
 */
export function extractCfgIncludes(input) {
  if (typeof input === 'string') {
    if (input.indexOf('.include') === -1) return { includes: [], rejected: [] };
  } else if (Buffer.isBuffer(input)) {
    const isUtf16 = input.length >= 2 && (
      (input[0] === 0xff && input[1] === 0xfe) ||
      (input[0] === 0xfe && input[1] === 0xff)
    );
    if (!isUtf16 && input.indexOf('.include') === -1) return { includes: [], rejected: [] };
  } else if (ArrayBuffer.isView(input)) {
    const view = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    const isUtf16 = view.length >= 2 && (
      (view[0] === 0xff && view[1] === 0xfe) ||
      (view[0] === 0xfe && view[1] === 0xff)
    );
    if (!isUtf16 && view.indexOf('.include') === -1) return { includes: [], rejected: [] };
  }
  const body = decodeCfgText(input);
  if (body.indexOf('.include') === -1) return { includes: [], rejected: [] };
  const includes = [];
  const rejected = [];
  const lines = body.split(/\r\n?|\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine || rawLine.indexOf('.include') === -1) continue;
    const lineNo = i + 1;
    const c0 = rawLine.charCodeAt(0);
    if (c0 === 0x23 || c0 === 0x3b || (c0 === 0x2f && rawLine.charCodeAt(1) === 0x2f)) continue;
    const line = (c0 > 0x20 && c0 < 0x7f) ? rawLine : rawLine.replace(LEAD_INVISIBLE, '');
    if (!line || COMMENT_LINE.test(line)) continue;
    if ((c0 > 0x20 && c0 < 0x7f && c0 !== 0x2e) || !INCLUDE_PREFIX.test(line)) continue;

    const rest = line.slice('.include'.length).replace(LEAD_INVISIBLE, '');
    if (rest.includes('\0')) {
      rejected.push({ raw: rest, line: lineNo, reason: 'nul-byte' });
      continue;
    }
    if (!rest || COMMENT_LINE.test(rest)) {
      rejected.push({ raw: '', line: lineNo, reason: 'empty' });
      continue;
    }

    const first = rest[0];
    if (first === '"' || first === "'") {
      const closeIdx = rest.indexOf(first, 1);
      if (closeIdx < 0) {
        rejected.push({ raw: rest, line: lineNo, reason: 'unterminated-quote' });
        continue;
      }
      const raw = rest.slice(1, closeIdx);
      const trailer = rest.slice(closeIdx + 1);
      if (!TRAILER_OK.test(trailer)) {
        rejected.push({ raw, line: lineNo, reason: 'malformed-directive' });
        continue;
      }
      if (!raw) {
        rejected.push({ raw: '', line: lineNo, reason: 'empty' });
        continue;
      }
      includes.push({ raw, line: lineNo });
      continue;
    }

    // Unquoted include: read up to whitespace or comment delimiter (#, ;, //).
    let end = 0;
    while (end < rest.length) {
      const ch = rest[end];
      if (ch === ' ' || ch === '\t' || ch === '#' || ch === ';') break;
      if (ch === '/' && rest[end + 1] === '/') break;
      end++;
    }
    const raw = rest.slice(0, end);
    const trailer = rest.slice(end);
    if (!TRAILER_OK.test(trailer)) {
      rejected.push({ raw, line: lineNo, reason: 'malformed-directive' });
      continue;
    }
    if (!raw) {
      rejected.push({ raw: '', line: lineNo, reason: 'empty' });
      continue;
    }
    includes.push({ raw, line: lineNo });
  }

  return { includes, rejected };
}

function readConfinedFile(rootReal, segments, { maxFileBytes, remainingBytes, rejectHardlinks, activeRealSet, visitedReal }) {
  let current = rootReal;
  let leafStat;

  for (let i = 0; i < segments.length; i++) {
    current = join(current, segments[i]);
    let info;
    try {
      info = lstatSync(current, { bigint: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') return { status: 'missing' };
      if (err && err.code === 'ENOTDIR') return { status: 'rejected', reason: 'not-directory' };
      return { status: 'rejected', reason: 'io-error' };
    }

    if (info.isSymbolicLink()) return { status: 'rejected', reason: 'symlink' };

    if (i < segments.length - 1) {
      if (!info.isDirectory()) return { status: 'rejected', reason: 'not-directory' };
    } else {
      if (info.isDirectory()) return { status: 'rejected', reason: 'directory' };
      if (info.isFIFO()) return { status: 'rejected', reason: 'fifo' };
      if (!info.isFile()) return { status: 'rejected', reason: 'not-regular-file' };
      if (rejectHardlinks && info.nlink !== 1n) return { status: 'rejected', reason: 'hardlink' };
      if (info.size > BigInt(maxFileBytes)) return { status: 'rejected', reason: 'max-file-bytes' };
      leafStat = info;
    }
  }

  let realLeaf;
  try {
    realLeaf = realpathSync.native(current);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 'missing' };
    return { status: 'rejected', reason: 'outside-root' };
  }

  const relFromRoot = relative(rootReal, realLeaf);
  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  if (!relFromRoot || relFromRoot.startsWith('..') || isAbsolute(relFromRoot) ||
      (process.platform === 'win32'
        ? !realLeaf.toLowerCase().startsWith(rootPrefix.toLowerCase())
        : !realLeaf.startsWith(rootPrefix)) ||
      !sameRealPath(current, realLeaf)) {
    return { status: 'rejected', reason: 'symlink' };
  }

  if (activeRealSet?.has(realLeaf)) return { status: 'cycle', realPath: realLeaf };
  if (visitedReal?.has(realLeaf)) return { status: 'duplicate', realPath: realLeaf };
  if (leafStat.size > BigInt(remainingBytes)) return { status: 'rejected', reason: 'max-total-bytes' };

  const expectedStamp = statIdentity(leafStat);
  let fd;
  try {
    fd = openSync(current, OPEN_READ);
  } catch (err) {
    if (err && err.code === 'ELOOP') return { status: 'rejected', reason: 'symlink' };
    if (err && err.code === 'ENOENT') return { status: 'missing' };
    return { status: 'rejected', reason: 'io-error' };
  }

  try {
    const fdBefore = fstatSync(fd, { bigint: true });
    if (!fdBefore.isFile()) return { status: 'rejected', reason: fdBefore.isFIFO() ? 'fifo' : 'not-regular-file' };
    if (rejectHardlinks && fdBefore.nlink !== 1n) return { status: 'rejected', reason: 'hardlink' };
    if (statIdentity(fdBefore) !== expectedStamp) return { status: 'rejected', reason: 'changed' };
    if (fdBefore.size > BigInt(maxFileBytes)) return { status: 'rejected', reason: 'max-file-bytes' };
    if (fdBefore.size > BigInt(remainingBytes)) return { status: 'rejected', reason: 'max-total-bytes' };

    const length = Number(fdBefore.size);
    const buf = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      const got = readSync(fd, buf, offset, length - offset, offset);
      if (got <= 0) return { status: 'rejected', reason: 'changed' };
      offset += got;
    }

    const fdAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(current, { bigint: true });
    if (
      !fdAfter.isFile() ||
      pathAfter.isSymbolicLink() ||
      !pathAfter.isFile() ||
      (rejectHardlinks && (fdAfter.nlink !== 1n || pathAfter.nlink !== 1n)) ||
      statIdentity(fdAfter) !== expectedStamp ||
      statIdentity(pathAfter) !== expectedStamp ||
      realpathSync.native(current) !== realLeaf
    ) {
      return { status: 'rejected', reason: 'changed' };
    }

    return {
      status: 'ok',
      realPath: realLeaf,
      buffer: buf,
      bytes: length,
      sha256: sha256Hex(buf),
    };
  } catch {
    return { status: 'rejected', reason: 'changed' };
  } finally {
    closeSync(fd);
  }
}

function validateNonNegativeInt(name, value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Recursively discover `.include` dependencies starting from seed cfg files
 * inside `rootDir`. Returns a deterministic ordered manifest:
 *   `{ files: [{ relPath, bytes, sha256, includedBy }], missing: [...], cycles: [...], rejected: [...] }`
 */
export function discoverCfgIncludes(rootDir, {
  seeds = CFG_NAMES,
  maxDepth = DEFAULT_MAX_DEPTH,
  maxFiles = DEFAULT_MAX_FILES,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  rejectHardlinks = true,
  allowedExtensions = DEFAULT_ALLOWED_EXTENSIONS,
  includeBuffers = false,
} = {}) {
  if (typeof rootDir !== 'string' || !rootDir || rootDir.includes('\0')) {
    throw new TypeError('rootDir must be a non-empty string without NUL bytes');
  }
  if (!Array.isArray(seeds)) {
    throw new TypeError('seeds must be an array of relative cfg paths');
  }
  validateNonNegativeInt('maxDepth', maxDepth);
  validateNonNegativeInt('maxFiles', maxFiles);
  validateNonNegativeInt('maxFileBytes', maxFileBytes);
  validateNonNegativeInt('maxTotalBytes', maxTotalBytes);
  if (typeof rejectHardlinks !== 'boolean') {
    throw new TypeError('rejectHardlinks must be a boolean');
  }
  if (typeof includeBuffers !== 'boolean') {
    throw new TypeError('includeBuffers must be a boolean');
  }
  const allowedSet = normalizeAllowedExtensions(allowedExtensions);

  const rootReal = realpathSync.native(rootDir);
  const rootStat = lstatSync(rootReal, { bigint: true });
  if (!rootStat.isDirectory()) {
    throw new Error('rootDir must be a directory');
  }

  const files = [];
  const missing = [];
  const cycles = [];
  const rejected = [];

  const visited = new Map(); // canonical relPath -> true
  const visitedReal = new Set();
  const missingSeen = new Set();
  const activeStack = [];
  const activeSet = new Set();
  const activeRealSet = new Set();
  let totalBytes = 0;

  function recordMissing(relPath, includedBy) {
    if (missingSeen.has(relPath)) return;
    missingSeen.add(relPath);
    missing.push({ relPath, includedBy });
  }

  function visit(rawTarget, includedBy, depth) {
    const normalized = normalizeIncludePathWithSet(rawTarget, allowedSet);
    if (!normalized.ok) {
      rejected.push({ raw: rawTarget, relPath: null, includedBy, reason: normalized.reason });
      return;
    }

    const { relPath, segments } = normalized;

    if (activeSet.has(relPath)) {
      cycles.push({ relPath, includedBy, stack: [...activeStack, relPath] });
      return;
    }

    if (visited.has(relPath)) return;

    if (depth > maxDepth) {
      rejected.push({ raw: rawTarget, relPath, includedBy, reason: 'max-depth' });
      return;
    }

    if (files.length >= maxFiles) {
      rejected.push({ raw: rawTarget, relPath, includedBy, reason: 'max-files' });
      return;
    }

    if (missingSeen.has(relPath)) return;

    const read = readConfinedFile(rootReal, segments, {
      maxFileBytes,
      remainingBytes: Math.max(0, maxTotalBytes - totalBytes),
      rejectHardlinks,
      activeRealSet,
      visitedReal,
    });

    if (read.status === 'missing') {
      recordMissing(relPath, includedBy);
      return;
    }

    if (read.status === 'cycle') {
      cycles.push({ relPath, includedBy, stack: [...activeStack, relPath] });
      return;
    }

    if (read.status === 'duplicate') return;

    if (read.status !== 'ok') {
      rejected.push({ raw: rawTarget, relPath, includedBy, reason: read.reason });
      return;
    }

    if (activeRealSet.has(read.realPath)) {
      cycles.push({ relPath, includedBy, stack: [...activeStack, relPath] });
      return;
    }

    if (visitedReal.has(read.realPath)) return;

    visited.set(relPath, true);
    visitedReal.add(read.realPath);
    totalBytes += read.bytes;
    files.push({
      relPath,
      bytes: read.bytes,
      sha256: read.sha256,
      includedBy,
      ...(includeBuffers ? { buffer: read.buffer } : {}),
    });

    const parsed = extractCfgIncludes(read.buffer);
    if (parsed.includes.length === 0 && parsed.rejected.length === 0) return;

    activeStack.push(relPath);
    activeSet.add(relPath);
    activeRealSet.add(read.realPath);
    try {
      let incIdx = 0;
      let rejIdx = 0;
      while (incIdx < parsed.includes.length || rejIdx < parsed.rejected.length) {
        const nextInc = parsed.includes[incIdx];
        const nextRej = parsed.rejected[rejIdx];
        if (nextRej && (!nextInc || nextRej.line < nextInc.line)) {
          rejected.push({ raw: nextRej.raw, relPath: null, includedBy: relPath, reason: nextRej.reason });
          rejIdx++;
        } else {
          visit(nextInc.raw, relPath, depth + 1);
          incIdx++;
        }
      }
    } finally {
      activeStack.pop();
      activeSet.delete(relPath);
      activeRealSet.delete(read.realPath);
    }
  }

  for (const seed of seeds) {
    visit(seed, null, 0);
  }

  return { files, missing, cycles, rejected };
}
