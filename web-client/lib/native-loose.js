// Standalone loose-file override discovery and indexing.
//
// Parses [SharedFile] searchPath_<nn>_<prio> / searchAbsolute_<nn>_<prio>
// entries (and optional explicit relative roots) inside a realpathed game
// installation for both kinds of start ('historical', 'source').
//
// Used by lib/native-app.js.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { sameRealPath } from './native-cfg-includes.js';

export const EDITIONS = Object.freeze(['historical', 'source']);

export const DEFAULT_LOOSE_POLICY = Object.freeze({
  maxFileBytes: 16 * 1024 * 1024,   // 16 MiB
  maxTotalBytes: 256 * 1024 * 1024, // 256 MiB
  maxFiles: 4096,
  maxDepth: 12,
});

// Matches lib/native-app.js STOCK_CFG_NAMES ordering.
const STOCK_CFG_FILES = Object.freeze([
  'client.cfg',
  'login.cfg',
  'live.cfg',
  'preload.cfg',
  'options.cfg',
  'user.cfg',
]);
// Matches public/native/boot.mjs fixedLooseSizes.
export const FIXED_LOOSE_SIZES = new Map([
  ['defaultLights.iff', 24],
]);
const FIXED_LOOSE_CANONICAL = new Map(
  [...FIXED_LOOSE_SIZES.keys()].map(name => [name.toLowerCase(), name]),
);

// Hardcoded secret, script, config, and executable extensions that are
// ALWAYS rejected regardless of caller policy overrides.
export const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.sys', '.drv', '.scr', '.com', '.msi', '.msp',
  '.key', '.pem', '.crt', '.cer', '.der', '.p12', '.pfx', '.jks', '.keystore',
  '.env', '.bat', '.cmd', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.psm1', '.psd1',
  '.vbs', '.vbe', '.wsf', '.wsh', '.hta', '.js', '.mjs', '.cjs', '.ts', '.py', '.pl',
  '.rb', '.php', '.jar', '.war', '.class', '.elf', '.app', '.dmg', '.pkg', '.deb',
  '.rpm', '.reg', '.lnk', '.url', '.cfg', '.ini', '.toml', '.yaml', '.yml', '.secret',
  '.bak', '.swp',
]);

// Standard game override asset extensions admitted across all editions.
// Union of lib/native-app.js looseTypes and lib/visual-mounts.js extensions
// plus common particle/audio/post-processing formats.
export const ALLOWED_EXTENSIONS = new Set([
  '.ui', '.inc', '.iff', '.stf', '.apt', '.flr', '.lod', '.msh', '.swh', '.cdf',
  '.sht', '.dds', '.pob', '.ws', '.ilf', '.cmp', '.sat', '.lmg', '.mgn', '.skt',
  '.ans', '.pal', '.lat', '.eft', '.psh', '.vsh', '.trn', '.tga', '.prt', '.snd',
  '.wav', '.mp3', '.ogg',
]);

const MAX_PATH_LENGTH = 260;
const MAX_CFG_BYTES = 1024 * 1024;
const MAX_MOUNTS = 256;
const HASH_CHUNK_BYTES = 64 * 1024;
const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const RESERVED_DEVICE = /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\s*\.|\s*$)/i;
const SAFE_SEGMENT = /^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*[a-zA-Z0-9_-]$|^[a-zA-Z0-9_-]$/;
const BLOCKED_DOTFILE = /^\.(?:env(?:\.|$)|git(?:ignore|modules|attributes)?$|ssh$|npmrc$|netrc$|htpasswd$|DS_Store$)/i;

const SECTION_HEADER = /^\[([a-zA-Z0-9_/]+)\]$/;
const MAX_SEARCH_PRIORITY = /^maxSearchPriority\s*=\s*(\d{1,4})$/i;
const SEARCH_ENTRY = /^search(Path|Absolute)_(\d{1,2})_(\d{1,4})\s*=\s*(.+)$/i;

const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const cmpCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const fileIdentity = stat =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

function stripBidiAndBom(line) {
  return line
    .replace(/^(?:\uFEFF|\xef\xbb\xbf)+/, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g, '');
}

function trimRightSpaceTab(s) {
  let end = s.length;
  while (end > 0 && (s.charCodeAt(end - 1) === 0x20 || s.charCodeAt(end - 1) === 0x09)) end--;
  return end === s.length ? s : s.slice(0, end);
}

function stripInlineComment(line) {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if ((i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') &&
        (ch === ';' || ch === '#' || (ch === '/' && line[i + 1] === '/'))) {
      return trimRightSpaceTab(line.slice(0, i));
    }
  }
  return trimRightSpaceTab(line);
}

function getExtension(segment) {
  const dot = segment.lastIndexOf('.');
  if (dot <= 0) return '';
  return segment.slice(dot).toLowerCase();
}

function isBlockedFileName(name, extraBlocked) {
  const lower = name.toLowerCase();
  if (BLOCKED_DOTFILE.test(name)) return true;
  if (/^\.env$/i.test(lower) || lower.endsWith('.env')) return true;
  if (/(?:^|\.)id_(?:rsa|dsa|ecdsa|ed25519)$/i.test(lower)) return true;
  const ext = getExtension(lower);
  if (ext && (BLOCKED_EXTENSIONS.has(ext) || extraBlocked?.has(ext))) return true;
  // Catch double-extension secret/executable disguises like server.key.txt.
  const parts = lower.split('.');
  if (parts.length > 2) {
    for (let i = 1; i < parts.length - 1; i++) {
      const partExt = '.' + parts[i];
      if (BLOCKED_EXTENSIONS.has(partExt) || extraBlocked?.has(partExt)) return true;
    }
  }
  return false;
}

function validateEdition(edition) {
  if (!EDITIONS.includes(edition)) {
    throw new RangeError(`Invalid edition: ${String(edition)}`);
  }
  return edition;
}

function assertPositiveSafeInt(value, label, { allowZero = false } = {}) {
  const min = allowZero ? 0 : 1;
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`${label} must be a safe integer >= ${min}`);
  }
  return value === 0 ? 0 : value;
}

export function normalizeLoosePolicy(policy = {}) {
  if (policy == null) return { ...DEFAULT_LOOSE_POLICY, extraBlocked: new Set(), allowlist: ALLOWED_EXTENSIONS, minFileBytes: 0, respectMaxSearchPriority: true, enforceFixedSizes: false };
  if (typeof policy !== 'object' || Array.isArray(policy)) {
    throw new TypeError('policy must be an object');
  }
  const maxFileBytes = policy.maxFileBytes === undefined
    ? DEFAULT_LOOSE_POLICY.maxFileBytes
    : assertPositiveSafeInt(policy.maxFileBytes, 'maxFileBytes');
  const maxTotalBytes = policy.maxTotalBytes === undefined
    ? DEFAULT_LOOSE_POLICY.maxTotalBytes
    : assertPositiveSafeInt(policy.maxTotalBytes, 'maxTotalBytes');
  const maxFiles = policy.maxFiles === undefined
    ? DEFAULT_LOOSE_POLICY.maxFiles
    : assertPositiveSafeInt(policy.maxFiles, 'maxFiles');
  const maxDepth = policy.maxDepth === undefined
    ? DEFAULT_LOOSE_POLICY.maxDepth
    : assertPositiveSafeInt(policy.maxDepth, 'maxDepth', { allowZero: true });
  const minFileBytes = policy.minFileBytes === undefined
    ? 0
    : assertPositiveSafeInt(policy.minFileBytes, 'minFileBytes', { allowZero: true });
  const respectMaxSearchPriority = policy.respectMaxSearchPriority === undefined
    ? true
    : Boolean(policy.respectMaxSearchPriority);
  const enforceFixedSizes = policy.enforceFixedSizes === undefined
    ? false
    : Boolean(policy.enforceFixedSizes);

  const extraBlocked = new Set();
  if (policy.blockedExtensions !== undefined) {
    if (!Array.isArray(policy.blockedExtensions) && !(policy.blockedExtensions instanceof Set)) {
      throw new TypeError('blockedExtensions must be an array or Set');
    }
    for (const raw of policy.blockedExtensions) {
      if (typeof raw !== 'string' || !raw.startsWith('.') || raw.length < 2) {
        throw new TypeError(`Invalid blocked extension: ${String(raw)}`);
      }
      extraBlocked.add(raw.toLowerCase());
    }
  }

  let allowlist = ALLOWED_EXTENSIONS;
  if (policy.allowedExtensions !== undefined) {
    if (!Array.isArray(policy.allowedExtensions) && !(policy.allowedExtensions instanceof Set)) {
      throw new TypeError('allowedExtensions must be an array or Set');
    }
    allowlist = new Set();
    for (const raw of policy.allowedExtensions) {
      if (typeof raw !== 'string' || !raw.startsWith('.') || raw.length < 2) {
        throw new TypeError(`Invalid allowed extension: ${String(raw)}`);
      }
      const ext = raw.toLowerCase();
      if (!BLOCKED_EXTENSIONS.has(ext) && !extraBlocked.has(ext)) {
        allowlist.add(ext);
      }
    }
  }

  return {
    maxFileBytes,
    maxTotalBytes,
    maxFiles,
    maxDepth,
    minFileBytes,
    respectMaxSearchPriority,
    enforceFixedSizes,
    extraBlocked,
    allowlist,
  };
}

/**
 * Validate and normalize a relative POSIX/Windows-separated asset or directory
 * path inside a realpathed game root. Strictly rejects absolute paths, drive
 * letters, UNC paths, NUL/control characters, `..` traversal, escaping
 * backslashes, reserved device names, and double-dot segments.
 */
export function validateRelativePath(raw, { allowTrailingSlash = false } = {}) {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid_path' };
  if (raw.includes('\0')) return { ok: false, reason: 'nul_byte' };
  if (CONTROL_CHARS.test(raw)) return { ok: false, reason: 'control_char' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'empty_path' };
  if (trimmed.length >= MAX_PATH_LENGTH) return { ok: false, reason: 'path_too_long' };
  if (URL_SCHEME.test(trimmed)) return { ok: false, reason: 'absolute_path' };
  if (WINDOWS_DRIVE.test(trimmed)) return { ok: false, reason: 'absolute_path' };
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    return { ok: false, reason: 'absolute_path' };
  }
  if (trimmed.includes(':')) return { ok: false, reason: 'invalid_path' };
  if (trimmed.includes('\\\\') || trimmed.includes('//')) {
    return { ok: false, reason: 'invalid_path' };
  }

  let candidate = trimmed;
  if (allowTrailingSlash && (candidate.endsWith('/') || candidate.endsWith('\\'))) {
    candidate = candidate.slice(0, -1);
    if (!candidate) return { ok: false, reason: 'empty_path' };
  }

  const rawParts = candidate.split(/[\\/]/);
  const parts = [];
  for (const part of rawParts) {
    if (!part) return { ok: false, reason: 'invalid_path' };
    if (part === '..') return { ok: false, reason: 'traversal' };
    if (part === '.') return { ok: false, reason: 'invalid_path' };
    if (part.includes('..')) return { ok: false, reason: 'traversal' };
    if (BLOCKED_DOTFILE.test(part)) return { ok: false, reason: 'blocked_dotfile' };
    if (RESERVED_DEVICE.test(part)) return { ok: false, reason: 'reserved_name' };
    if (!SAFE_SEGMENT.test(part)) return { ok: false, reason: 'invalid_segment' };
    parts.push(part);
  }
  return { ok: true, relPath: parts.join('/'), parts };
}

/**
 * Parse [SharedFile] searchPath_<nn>_<prio> and searchAbsolute_<nn>_<prio>
 * directives (plus maxSearchPriority) from cfg text.
 */
export function parseSearchEntries(text, { source = 'cfg', startOrder = 0 } = {}) {
  const entries = [];
  const rejected = [];
  let maxSearchPriority = null;
  let order = startOrder;

  if (typeof text !== 'string') {
    return { entries, maxSearchPriority, rejected, nextOrder: order };
  }
  if (text.includes('\0')) {
    rejected.push({ relPath: source, reason: 'nul_byte', detail: 'config contains NUL byte' });
    return { entries, maxSearchPriority, rejected, nextOrder: order };
  }

  let inSharedFile = false;
  for (const rawLine of text.split(/\r\n?|\n/)) {
    const cleaned = trimRightSpaceTab(stripBidiAndBom(rawLine).replace(/^[ \t]+/, ''));
    if (!cleaned || cleaned.startsWith('#') || cleaned.startsWith(';') || cleaned.startsWith('//')) {
      continue;
    }
    // Strip inline comments only outside quoted values; keep raw control checks on value.
    const noComment = stripInlineComment(cleaned);
    if (!noComment) continue;

    if (noComment.startsWith('[')) {
      const hdr = SECTION_HEADER.exec(noComment);
      inSharedFile = Boolean(hdr && hdr[1].toLowerCase() === 'sharedfile');
      continue;
    }
    if (!inSharedFile) continue;

    const maxHit = MAX_SEARCH_PRIORITY.exec(noComment);
    if (maxHit) {
      maxSearchPriority = Number(maxHit[1]);
      continue;
    }

    const eqIdx = noComment.indexOf('=');
    if (eqIdx < 0) continue;
    const key = noComment.slice(0, eqIdx).trim();
    const rawKeyHit = /^search(Path|Absolute)_/i.exec(key);
    if (!rawKeyHit) continue;

    const m = SEARCH_ENTRY.exec(noComment);
    if (!m) {
      rejected.push({ relPath: noComment.slice(eqIdx + 1).trim() || key, reason: 'invalid_entry', detail: key });
      continue;
    }
    const [, kindRaw, skuRaw, prioRaw, valueRaw] = m;
    const kind = kindRaw.toLowerCase() === 'absolute' ? 'absolute' : 'path';
    const sku = Number(skuRaw);
    const priority = Number(prioRaw);
    const unquoted = valueRaw.replace(/^"(.*)"$/, '$1');

    if (sku > 31) {
      rejected.push({ relPath: unquoted, reason: 'invalid_sku', detail: key });
      continue;
    }

    const check = validateRelativePath(unquoted, { allowTrailingSlash: kind === 'path' });
    if (!check.ok) {
      rejected.push({ relPath: unquoted, reason: check.reason, detail: key });
      continue;
    }

    entries.push({
      kind,
      sku,
      priority,
      relPath: check.relPath,
      parts: check.parts,
      source,
      order: order++,
    });
  }

  return { entries, maxSearchPriority, rejected, nextOrder: order };
}

function checkComponentChain(rootReal, parts, { expect } = {}) {
  let cur = rootReal;
  let info = null;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    try {
      info = lstatSync(cur, { bigint: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing' };
      return { ok: false, reason: 'stat_error', detail: err?.code ?? 'error' };
    }
    if (info.isSymbolicLink()) return { ok: false, reason: 'symlink' };
    const isLast = i === parts.length - 1;
    if (!isLast) {
      if (!info.isDirectory()) return { ok: false, reason: 'not_directory' };
      continue;
    }
    if (info.isFIFO()) return { ok: false, reason: 'fifo' };
    if (expect === 'file' && !info.isFile()) return { ok: false, reason: 'not_regular_file' };
    if (expect === 'dir' && !info.isDirectory()) return { ok: false, reason: 'not_directory' };
    if (!info.isFile() && !info.isDirectory()) return { ok: false, reason: 'not_regular_file' };
    if (info.isFile() && info.nlink !== 1n) return { ok: false, reason: 'hardlink' };
  }

  let real;
  try {
    real = realpathSync.native(cur);
  } catch (err) {
    return { ok: false, reason: 'realpath_error', detail: err?.code ?? 'error' };
  }
  const rel = relative(rootReal, real);
  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  if (
    !rel || rel.startsWith('..') || isAbsolute(rel) ||
    (process.platform === 'win32'
      ? !real.toLowerCase().startsWith(rootPrefix.toLowerCase())
      : !real.startsWith(rootPrefix)) ||
    !sameRealPath(cur, real)
  ) {
    return { ok: false, reason: 'escape' };
  }
  return { ok: true, path: cur, realPath: real, info };
}

function readRegularUtf8(path, expectedRealPath, stamp, maxBytes) {
  if (!sameRealPath(path, expectedRealPath)) return { ok: false, reason: 'changed' };
  let fd;
  try {
    fd = openSync(path, OPEN_READ);
  } catch (err) {
    if (err && err.code === 'ELOOP') return { ok: false, reason: 'symlink' };
    return { ok: false, reason: 'open_error', detail: err?.code ?? 'error' };
  }
  try {
    const before = fstatSync(fd, { bigint: true });
    if (before.isFIFO()) return { ok: false, reason: 'fifo' };
    if (!before.isFile()) return { ok: false, reason: 'not_regular_file' };
    if (before.nlink !== 1n) return { ok: false, reason: 'hardlink' };
    if (fileIdentity(before) !== stamp) return { ok: false, reason: 'changed' };
    if (before.size > BigInt(maxBytes)) return { ok: false, reason: 'max_file_bytes' };

    const length = Number(before.size);
    const buf = Buffer.allocUnsafe(length);
    for (let pos = 0; pos < length;) {
      const n = readSync(fd, buf, pos, length - pos, pos);
      if (n <= 0) return { ok: false, reason: 'changed' };
      pos += n;
    }

    const afterFd = fstatSync(fd, { bigint: true });
    const afterPath = lstatSync(path, { bigint: true });
    if (
      !afterFd.isFile() ||
      afterFd.nlink !== 1n ||
      afterPath.isSymbolicLink() ||
      !afterPath.isFile() ||
      afterPath.nlink !== 1n ||
      fileIdentity(afterFd) !== stamp ||
      fileIdentity(afterPath) !== stamp ||
      realpathSync.native(path) !== expectedRealPath
    ) {
      return { ok: false, reason: 'changed' };
    }
    try {
      return { ok: true, text: utf8Fatal.decode(buf) };
    } catch {
      return { ok: true, text: buf.toString('latin1') };
    }
  } catch (err) {
    return { ok: false, reason: 'read_error', detail: err?.code ?? 'error' };
  } finally {
    closeSync(fd);
  }
}

function hashRegularFile(path, expectedRealPath, expectedStamp, policy, scratch) {
  if (!sameRealPath(path, expectedRealPath)) return { ok: false, reason: 'changed' };
  let fd;
  try {
    fd = openSync(path, OPEN_READ);
  } catch (err) {
    if (err && err.code === 'ELOOP') return { ok: false, reason: 'symlink' };
    return { ok: false, reason: 'open_error', detail: err?.code ?? 'error' };
  }
  try {
    const before = fstatSync(fd, { bigint: true });
    if (before.isFIFO()) return { ok: false, reason: 'fifo' };
    if (!before.isFile()) return { ok: false, reason: 'not_regular_file' };
    if (before.nlink !== 1n) return { ok: false, reason: 'hardlink' };
    if (fileIdentity(before) !== expectedStamp) return { ok: false, reason: 'changed' };
    if (before.size > BigInt(policy.maxFileBytes)) return { ok: false, reason: 'max_file_bytes' };
    if (before.size < BigInt(policy.minFileBytes)) return { ok: false, reason: 'min_file_bytes' };

    const bytes = Number(before.size);
    const hasher = createHash('sha256');
    const chunk = scratch ?? Buffer.allocUnsafe(Math.min(Math.max(bytes, 1), HASH_CHUNK_BYTES));
    let totalRead = 0;
    while (totalRead < bytes) {
      const want = Math.min(chunk.length, bytes - totalRead);
      const n = readSync(fd, chunk, 0, want, totalRead);
      if (n <= 0) return { ok: false, reason: 'changed' };
      totalRead += n;
      hasher.update(chunk.subarray(0, n));
    }
    // Ensure file did not grow past recorded size during read.
    const extra = readSync(fd, chunk, 0, 1, totalRead);
    if (extra > 0) return { ok: false, reason: 'changed' };

    const afterFd = fstatSync(fd, { bigint: true });
    const afterPath = lstatSync(path, { bigint: true });
    if (
      !afterFd.isFile() ||
      afterFd.nlink !== 1n ||
      afterPath.isSymbolicLink() ||
      !afterPath.isFile() ||
      afterPath.nlink !== 1n ||
      fileIdentity(afterFd) !== expectedStamp ||
      fileIdentity(afterPath) !== expectedStamp ||
      realpathSync.native(path) !== expectedRealPath
    ) {
      return { ok: false, reason: 'changed' };
    }
    return { ok: true, bytes, sha256: hasher.digest('hex'), stamp: expectedStamp };
  } catch (err) {
    return { ok: false, reason: 'read_error', detail: err?.code ?? 'error' };
  } finally {
    closeSync(fd);
  }
}

function classifyVirtualName(virtualRelPath, policy) {
  const lower = virtualRelPath.toLowerCase();
  const lastSlash = virtualRelPath.lastIndexOf('/');
  const baseName = lastSlash >= 0 ? virtualRelPath.slice(lastSlash + 1) : virtualRelPath;

  if (isBlockedFileName(baseName, policy.extraBlocked)) {
    return { ok: false, reason: 'blocked_extension' };
  }
  const ext = getExtension(baseName);
  if (ext && (BLOCKED_EXTENSIONS.has(ext) || policy.extraBlocked.has(ext))) {
    return { ok: false, reason: 'blocked_extension' };
  }

  const fixedCanonical = FIXED_LOOSE_CANONICAL.get(lower);
  if (fixedCanonical) {
    return { ok: true, name: fixedCanonical, fixedSize: FIXED_LOOSE_SIZES.get(fixedCanonical) };
  }

  if (!ext || !policy.allowlist.has(ext)) {
    return { ok: false, reason: 'unsupported_extension' };
  }
  return { ok: true, name: lower, fixedSize: null };
}

function editionConfigFiles(options) {
  if (options.configFiles !== undefined) {
    if (!Array.isArray(options.configFiles)) {
      throw new TypeError('configFiles must be an array');
    }
    return options.configFiles;
  }
  return [...STOCK_CFG_FILES];
}

function sortEntriesByPrecedence(entries) {
  // Higher priority wins; on tie higher SKU wins; on tie 'absolute' beats 'path';
  // on tie later declaration order wins; final tie-break on relPath for determinism.
  return [...entries].sort((a, b) =>
    b.priority - a.priority ||
    b.sku - a.sku ||
    Number(b.kind === 'absolute') - Number(a.kind === 'absolute') ||
    b.order - a.order ||
    cmpCodeUnits(b.relPath, a.relPath),
  );
}

/**
 * Discover, confine, hash, and index loose-file overrides inside `gameRoot`.
 *
 * Returns:
 *   { edition, files: [{ relPath, name, priority, bytes, sha256, stamp }], rejected: [...], truncated: boolean }
 */
export function indexLooseOverrides(gameRoot, edition, options = {}) {
  validateEdition(edition);
  if (typeof gameRoot !== 'string' || !gameRoot || gameRoot.includes('\0') || CONTROL_CHARS.test(gameRoot)) {
    throw new TypeError('gameRoot must be a valid directory path');
  }
  if (options == null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object');
  }

  const policy = normalizeLoosePolicy(options.policy ?? options);
  const rootReal = realpathSync.native(gameRoot);
  const rootStat = lstatSync(rootReal, { bigint: true });
  if (!rootStat.isDirectory()) {
    throw new TypeError('gameRoot must be a directory');
  }

  const rejected = [];
  const rawMounts = [];
  let nextOrder = 0;
  let effectiveMaxPriority = null;

  // 1. Parse [SharedFile] searchPath / searchAbsolute from edition cfg files.
  if (options.configText !== undefined) {
    const parsed = parseSearchEntries(options.configText, { source: 'configText', startOrder: nextOrder });
    nextOrder = parsed.nextOrder;
    if (parsed.maxSearchPriority !== null) effectiveMaxPriority = parsed.maxSearchPriority;
    rejected.push(...parsed.rejected);
    rawMounts.push(...parsed.entries);
  } else {
    for (const cfgName of editionConfigFiles(options)) {
      const checkCfg = validateRelativePath(cfgName);
      if (!checkCfg.ok) {
        rejected.push({ relPath: String(cfgName), reason: checkCfg.reason, detail: 'config_file' });
        continue;
      }
      const cfgChain = checkComponentChain(rootReal, checkCfg.parts, { expect: 'file' });
      if (!cfgChain.ok) {
        if (cfgChain.reason !== 'missing') {
          rejected.push({ relPath: checkCfg.relPath, reason: cfgChain.reason, detail: 'config_file' });
        }
        continue;
      }
      const read = readRegularUtf8(cfgChain.path, cfgChain.realPath, fileIdentity(cfgChain.info), MAX_CFG_BYTES);
      if (!read.ok) {
        rejected.push({ relPath: checkCfg.relPath, reason: read.reason, detail: 'config_file' });
        continue;
      }
      const parsed = parseSearchEntries(read.text, { source: checkCfg.relPath, startOrder: nextOrder });
      nextOrder = parsed.nextOrder;
      if (parsed.maxSearchPriority !== null) effectiveMaxPriority = parsed.maxSearchPriority;
      rejected.push(...parsed.rejected);
      rawMounts.push(...parsed.entries);
    }
  }

  // 2. Append optional explicit directory/file roots provided by the caller.
  if (options.roots !== undefined) {
    if (!Array.isArray(options.roots)) {
      throw new TypeError('roots must be an array');
    }
    for (const item of options.roots) {
      const rawPath = typeof item === 'string' ? item : item?.path;
      const priority = typeof item === 'string' ? 100 : (item?.priority ?? 100);
      const sku = typeof item === 'string' ? 0 : (item?.sku ?? 0);
      const kind = typeof item === 'string' ? 'path' : (item?.kind === 'absolute' ? 'absolute' : 'path');
      if (!Number.isInteger(priority) || priority < 0 || priority > 9999) {
        rejected.push({ relPath: String(rawPath ?? ''), reason: 'invalid_priority', detail: 'explicit_root' });
        continue;
      }
      if (!Number.isInteger(sku) || sku < 0 || sku > 31) {
        rejected.push({ relPath: String(rawPath ?? ''), reason: 'invalid_sku', detail: 'explicit_root' });
        continue;
      }
      const checkRoot = validateRelativePath(rawPath, { allowTrailingSlash: true });
      if (!checkRoot.ok) {
        rejected.push({ relPath: String(rawPath ?? ''), reason: checkRoot.reason, detail: 'explicit_root' });
        continue;
      }
      rawMounts.push({
        kind,
        sku: sku === 0 ? 0 : sku,
        priority: priority === 0 ? 0 : priority,
        relPath: checkRoot.relPath,
        parts: checkRoot.parts,
        source: 'explicit',
        order: nextOrder++,
      });
    }
  }

  // 3. Apply maxSearchPriority to cfg-derived entries and enforce mount cap.
  const eligibleMounts = [];
  for (const mount of sortEntriesByPrecedence(rawMounts)) {
    if (
      policy.respectMaxSearchPriority &&
      mount.source !== 'explicit' &&
      effectiveMaxPriority !== null &&
      mount.priority > effectiveMaxPriority
    ) {
      rejected.push({ relPath: mount.relPath, reason: 'above_max_priority', detail: `${mount.priority}>${effectiveMaxPriority}` });
      continue;
    }
    if (eligibleMounts.length >= MAX_MOUNTS) {
      rejected.push({ relPath: mount.relPath, reason: 'max_mounts' });
      continue;
    }
    eligibleMounts.push(mount);
  }

  // 4. Discover & hash files in precedence order (highest override wins on name collision).
  const seenNames = new Set();
  const files = [];
  let totalBytes = 0;
  let truncated = false;
  let hashScratch = null;

  const admitCandidate = (mount, fileParts, fullRelPath, virtualRelPath) => {
    if (truncated) return;
    if (fullRelPath.length >= MAX_PATH_LENGTH) {
      rejected.push({ relPath: fullRelPath, reason: 'path_too_long' });
      return;
    }

    const chain = checkComponentChain(rootReal, fileParts, { expect: 'file' });
    if (!chain.ok) {
      if (chain.reason !== 'missing') {
        rejected.push({ relPath: fullRelPath, reason: chain.reason });
      }
      return;
    }

    const cls = classifyVirtualName(virtualRelPath, policy);
    if (!cls.ok) {
      rejected.push({ relPath: fullRelPath, reason: cls.reason });
      return;
    }

    if (policy.enforceFixedSizes && cls.fixedSize !== null &&
        chain.info.size !== BigInt(cls.fixedSize)) {
      rejected.push({ relPath: fullRelPath, reason: 'fixed_size_mismatch' });
      return;
    }

    // Higher-priority override already claimed this virtual resource name.
    if (seenNames.has(cls.name)) return;

    // Enforce maxFileBytes before opening/hashing.
    if (chain.info.size > BigInt(policy.maxFileBytes)) {
      rejected.push({ relPath: fullRelPath, reason: 'max_file_bytes' });
      return;
    }
    if (chain.info.size < BigInt(policy.minFileBytes)) {
      rejected.push({ relPath: fullRelPath, reason: 'min_file_bytes' });
      return;
    }

    if (files.length >= policy.maxFiles) {
      rejected.push({ relPath: fullRelPath, reason: 'max_files' });
      truncated = true;
      return;
    }
    if (totalBytes + Number(chain.info.size) > policy.maxTotalBytes) {
      rejected.push({ relPath: fullRelPath, reason: 'max_total_bytes' });
      truncated = true;
      return;
    }

    const stamp = fileIdentity(chain.info);
    if (hashScratch === null) hashScratch = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    const hashed = hashRegularFile(chain.path, chain.realPath, stamp, policy, hashScratch);
    if (!hashed.ok) {
      rejected.push({ relPath: fullRelPath, reason: hashed.reason });
      return;
    }

    // Re-check totalBytes after verified read.
    if (totalBytes + hashed.bytes > policy.maxTotalBytes) {
      rejected.push({ relPath: fullRelPath, reason: 'max_total_bytes' });
      truncated = true;
      return;
    }

    seenNames.add(cls.name);
    totalBytes += hashed.bytes;
    files.push({
      relPath: fullRelPath,
      name: cls.name,
      priority: mount.priority,
      bytes: hashed.bytes,
      sha256: hashed.sha256,
      stamp: hashed.stamp,
    });
  };

  const walkDirectory = (mount, rootParts, dirPath, subParts, depth) => {
    if (truncated) return;
    let names;
    try {
      names = readdirSync(dirPath).sort(cmpCodeUnits);
    } catch (err) {
      const rel = [...rootParts, ...subParts].join('/');
      rejected.push({ relPath: rel, reason: 'readdir_error', detail: err?.code ?? 'error' });
      return;
    }

    for (const entryName of names) {
      if (truncated) return;
      const fullParts = [...rootParts, ...subParts, entryName];
      const fullRelPath = fullParts.join('/');
      const virtualParts = [...subParts, entryName];
      const virtualRelPath = virtualParts.join('/');

      if (CONTROL_CHARS.test(entryName) || entryName.includes('\0')) {
        rejected.push({ relPath: fullRelPath, reason: 'control_char' });
        continue;
      }
      if (entryName === '..' || entryName.includes('..') || entryName === '.') {
        rejected.push({ relPath: fullRelPath, reason: 'traversal' });
        continue;
      }
      if (BLOCKED_DOTFILE.test(entryName)) {
        rejected.push({ relPath: fullRelPath, reason: 'blocked_extension' });
        continue;
      }
      if (RESERVED_DEVICE.test(entryName)) {
        rejected.push({ relPath: fullRelPath, reason: 'reserved_name' });
        continue;
      }
      if (!SAFE_SEGMENT.test(entryName)) {
        rejected.push({ relPath: fullRelPath, reason: 'invalid_segment' });
        continue;
      }

      const childPath = join(dirPath, entryName);
      let info;
      try {
        info = lstatSync(childPath, { bigint: true });
      } catch (err) {
        rejected.push({ relPath: fullRelPath, reason: 'stat_error', detail: err?.code ?? 'error' });
        continue;
      }

      if (info.isSymbolicLink()) {
        rejected.push({ relPath: fullRelPath, reason: 'symlink' });
        continue;
      }
      if (info.isFIFO()) {
        rejected.push({ relPath: fullRelPath, reason: 'fifo' });
        continue;
      }
      if (info.isDirectory()) {
        if (depth >= policy.maxDepth) {
          rejected.push({ relPath: fullRelPath, reason: 'max_depth' });
          continue;
        }
        const dirCheck = checkComponentChain(rootReal, fullParts, { expect: 'dir' });
        if (!dirCheck.ok) {
          rejected.push({ relPath: fullRelPath, reason: dirCheck.reason });
          continue;
        }
        walkDirectory(mount, rootParts, dirCheck.path, virtualParts, depth + 1);
        continue;
      }
      if (!info.isFile()) {
        rejected.push({ relPath: fullRelPath, reason: 'not_regular_file' });
        continue;
      }

      admitCandidate(mount, fullParts, fullRelPath, virtualRelPath);
    }
  };

  for (const mount of eligibleMounts) {
    if (truncated) break;
    const mountCheck = checkComponentChain(rootReal, mount.parts);
    if (!mountCheck.ok) {
      if (mountCheck.reason !== 'missing') {
        rejected.push({ relPath: mount.relPath, reason: mountCheck.reason });
      }
      continue;
    }

    if (mount.kind === 'absolute') {
      if (mountCheck.info.isFile()) {
        // For searchAbsolute pointing to a single file, virtual name matches its
        // canonical fixed root name or its path relative to root.
        admitCandidate(mount, mount.parts, mount.relPath, mount.relPath);
        continue;
      }
      const lastSegment = mount.parts[mount.parts.length - 1];
      const ext = getExtension(lastSegment);
      if (ext && (ALLOWED_EXTENSIONS.has(ext) || BLOCKED_EXTENSIONS.has(ext))) {
        // A directory masquerading as a file path is rejected.
        rejected.push({ relPath: mount.relPath, reason: 'not_regular_file' });
        continue;
      }
      walkDirectory(mount, mount.parts, mountCheck.path, [], 0);
      continue;
    }

    if (!mountCheck.info.isDirectory()) {
      rejected.push({ relPath: mount.relPath, reason: 'not_directory' });
      continue;
    }
    walkDirectory(mount, mount.parts, mountCheck.path, [], 0);
  }

  // Deterministic code-unit ascending sort matching lib/native-app.js validateLoose.
  files.sort((a, b) => cmpCodeUnits(a.name, b.name));

  return {
    edition,
    files,
    rejected,
    truncated,
  };
}
