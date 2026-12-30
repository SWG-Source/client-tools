// Standalone, browser-pure user-files helper for P12 Module.SWGUSERFS (/swg).
// Ready to move into public/native/user-files.mjs without modification:
// zero node:* imports, zero Node Buffer usage, zero unsafe DOM sinks.
//
// SWGUSERFS API contract (native/platform/wasm/userfs/library_swg_userfs.js):
//   list(prefix = '', state = SWGUSERFS.mounts[0]) -> [{ path, size, mtime }]
//   readFile(path, state = SWGUSERFS.mounts[0])    -> Uint8Array | Int8Array
//   download(path, state = SWGUSERFS.mounts[0])    -> triggers raw download
//
// This module adds strict path containment, categorization, safe UTF-8/binary
// previewing, hardened detached downloads (following screenshots.mjs patterns),
// and an optional ARIA-labelled DOM view built purely with createElement /
// textContent / replaceChildren.

export const USER_FILES_MOUNT = '/swg';

export const USER_FILE_CATEGORIES = Object.freeze([
  'chat_logs',
  'crash_logs',
  'mail',
  'notepad',
  'exports',
  'screenshots',
  'other',
]);

export const USER_FILE_CATEGORY_LABELS = Object.freeze({
  chat_logs: 'Chat Logs',
  crash_logs: 'Crash Logs',
  mail: 'Mail',
  notepad: 'Notepad',
  exports: 'Exports',
  screenshots: 'Screenshots',
  other: 'Other',
});

export const DEFAULT_PREVIEW_MAX_BYTES = 64 * 1024;
export const DEFAULT_PREVIEW_MAX_CHARS = 32 * 1024;
export const DEFAULT_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULT_REVOKE_DELAY_MS = 1000;

const CATEGORY_SET = new Set(USER_FILE_CATEGORIES);

const SAFE_DOWNLOAD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\.[A-Za-z0-9]{1,16})?$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\s*\..*)?$/i;
const DRIVE_PREFIX_RE = /^[A-Za-z]:/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;

const CHAT_LOG_RE = /^profiles\/(?:[^/]+\/)*[^/]+_chatlog\.txt$/i;
const CRASH_LOG_RE = /(?:crash|\.log$|\.dmp$)/i;
const MAIL_RE = /^(?:.*\/)?mail_[^/]+\/.+/i;
const NOTEPAD_RE = /notepad/i;
const SCREENSHOT_RE = /^screenshots\/.+/i;
const EXPORT_HTML_RE = /^export\/.+\.html?$/i;
const EXPORT_TEXT_RE = /\.(?:txt|csv)$/i;

const BINARY_EXTENSIONS = new Set([
  'tga', 'bmp', 'jpg', 'jpeg', 'png', 'gif', 'webp',
  'dmp', 'iff', 'tre', 'bin', 'dat', 'db', 'exe', 'dll', 'wasm',
  'wav', 'mp3', 'ogg', 'flac', 'dds', 'msh', 'sht', 'ans',
]);

const MIME_TYPES_BY_EXT = Object.freeze({
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  cfg: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  // Keep active markup inert if a downloaded file is opened directly.
  html: 'application/octet-stream',
  htm: 'application/octet-stream',
  svg: 'application/octet-stream',
  xml: 'application/octet-stream',
  tga: 'image/x-tga',
  bmp: 'image/bmp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
});

function normalizeMountpoint(mountpoint = USER_FILES_MOUNT) {
  if (typeof mountpoint !== 'string' || !mountpoint || mountpoint[0] !== '/') {
    return USER_FILES_MOUNT;
  }
  if (
    mountpoint.includes('\0') ||
    mountpoint.includes('\\') ||
    mountpoint.includes('..') ||
    CONTROL_CHAR_RE.test(mountpoint)
  ) {
    return USER_FILES_MOUNT;
  }
  const parts = mountpoint.split('/').filter(Boolean);
  if (parts.some((part) => part === '.')) {
    return USER_FILES_MOUNT;
  }
  return parts.length ? `/${parts.join('/')}` : USER_FILES_MOUNT;
}

function normalizeUserFilePathWithMount(path, mount, lowerMountPrefix) {
  if (typeof path !== 'string' || !path || !path.trim()) return null;
  if (path.includes('\0') || path.includes('\\') || CONTROL_CHAR_RE.test(path)) return null;
  const trimmedStart = path.trimStart();
  if (DRIVE_PREFIX_RE.test(trimmedStart)) return null;
  if (trimmedStart.startsWith('/') && !path.startsWith('/')) return null;

  let raw = path;

  if (raw.startsWith('/')) {
    const lowerRaw = raw.toLowerCase();
    if (!lowerRaw.startsWith(lowerMountPrefix)) return null;
    raw = raw.slice(mount.length + 1);
  }

  if (!raw || !raw.trim() || raw.includes('..')) return null;

  const segments = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' || part.includes('..')) return null;
    segments.push(part);
  }

  if (!segments.length) return null;
  const normalized = segments.join('/');
  // Older game bundles can still list a launch-only sign-in file.
  if (segments.length === 1 && normalized.toLowerCase() === 'start_page_sign_in.cfg') return null;
  if (DRIVE_PREFIX_RE.test(normalized)) return null;
  return normalized;
}

/**
 * Strictly normalize a user-file path to a canonical relative path inside the
 * mountpoint (default `/swg`). Rejects traversal (`..`), backslashes, NUL bytes,
 * control characters, drive prefixes, and absolute paths outside the mountpoint.
 */
export function normalizeUserFilePath(path, options = {}) {
  const mount = normalizeMountpoint(options?.mountpoint);
  return normalizeUserFilePathWithMount(path, mount, `${mount.toLowerCase()}/`);
}

/**
 * Normalize a path and return its absolute path under the mountpoint (`/swg/...`).
 */
export function toAbsoluteUserFilePath(path, options = {}) {
  const mount = normalizeMountpoint(options?.mountpoint);
  const rel = normalizeUserFilePathWithMount(path, mount, `${mount.toLowerCase()}/`);
  if (!rel) return null;
  return `${mount}/${rel}`;
}

export function isSafeUserFilePath(path, options = {}) {
  return normalizeUserFilePath(path, options) !== null;
}

function getExtension(path) {
  const slash = path.lastIndexOf('/');
  const base = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function categorizeNormalizedPath(rel) {
  if (CHAT_LOG_RE.test(rel)) return 'chat_logs';
  if (CRASH_LOG_RE.test(rel)) return 'crash_logs';
  if (MAIL_RE.test(rel)) return 'mail';
  if (NOTEPAD_RE.test(rel)) return 'notepad';
  if (SCREENSHOT_RE.test(rel)) return 'screenshots';
  if (EXPORT_HTML_RE.test(rel) || EXPORT_TEXT_RE.test(rel)) return 'exports';
  return 'other';
}

function mimeTypeForNormalizedPath(rel) {
  const ext = getExtension(rel);
  return Object.hasOwn(MIME_TYPES_BY_EXT, ext)
    ? MIME_TYPES_BY_EXT[ext]
    : 'application/octet-stream';
}

/**
 * Categorize a client-written file under `/swg`.
 * Returns null if the path fails strict normalization/containment.
 */
export function categorizeUserFile(path, options = {}) {
  const rel = normalizeUserFilePath(path, options);
  if (!rel) return null;
  return categorizeNormalizedPath(rel);
}

export function mimeTypeForUserFile(path, options = {}) {
  const rel = normalizeUserFilePath(path, options);
  if (!rel) return 'application/octet-stream';
  return mimeTypeForNormalizedPath(rel);
}

/**
 * Sanitize a path into a safe single-segment filename suitable for `<a download>`.
 * Returns null if the input cannot yield a safe filename.
 */
export function sanitizeDownloadName(path) {
  if (typeof path !== 'string' || !path || path.includes('\0') || CONTROL_CHAR_RE.test(path)) {
    return null;
  }
  const sep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const base = sep >= 0 ? path.slice(sep + 1) : path;
  if (!base || !base.trim() || base === '.' || base === '..') return null;

  if (
    SAFE_DOWNLOAD_NAME_RE.test(base) &&
    !base.includes('..') &&
    !base.endsWith('.') &&
    !WINDOWS_RESERVED_NAME_RE.test(base)
  ) {
    return base;
  }

  const cleanBase = base.replace(/\.+$/, '');
  if (!cleanBase || !cleanBase.trim() || cleanBase === '.' || cleanBase === '..') return null;

  const dot = cleanBase.lastIndexOf('.');
  let rawStem = cleanBase;
  let rawExt = '';
  if (dot > 0 && dot < cleanBase.length - 1) {
    rawStem = cleanBase.slice(0, dot);
    const candidateExt = cleanBase.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
    if (candidateExt) rawExt = candidateExt;
  }

  const stem = rawStem
    .replace(/\.{2,}/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 128)
    .replace(/[._-]+$/, '');

  if (!stem) return null;
  const safeStem = (WINDOWS_RESERVED_NAME_RE.test(stem)
    ? `file_${stem.slice(0, 123)}`
    : stem
  )
    .replace(/\.{2,}/g, '_')
    .replace(/[._-]+$/, '');
  if (!safeStem) return null;
  return rawExt ? `${safeStem}.${rawExt}` : safeStem;
}

/**
 * Convert a byte container into a Uint8Array view while rejecting detached
 * ArrayBuffers.
 */
export function toSafeBytes(data) {
  try {
    if (data instanceof Uint8Array) {
      return data.buffer?.detached ? null : data;
    }
    if (ArrayBuffer.isView(data)) {
      if (data.buffer?.detached) return null;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (data instanceof ArrayBuffer) {
      if (data.detached) return null;
      return new Uint8Array(data);
    }
    if (typeof SharedArrayBuffer === 'function' && data instanceof SharedArrayBuffer) {
      return new Uint8Array(data);
    }
  } catch {
    return null;
  }
  return null;
}

function normalizePrefixWithMount(prefix, mount, lowerMount, lowerMountPrefix) {
  if (prefix === undefined || prefix === null || prefix === '') return '';
  if (typeof prefix !== 'string') return null;
  if (prefix.includes('\0') || prefix.includes('\\') || CONTROL_CHAR_RE.test(prefix)) return null;
  const trimmed = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === lowerMount) return '';
  const rel = normalizeUserFilePathWithMount(trimmed, mount, lowerMountPrefix);
  if (!rel) return null;
  return prefix.endsWith('/') ? `${rel}/` : rel;
}

/**
 * List and categorize files from a SWGUSERFS-compatible object.
 */
export function listUserFiles(userFs, options = {}) {
  if (!userFs || typeof userFs.list !== 'function') return [];

  const {
    prefix = '',
    state,
    category,
    mountpoint = USER_FILES_MOUNT,
    sortBy = 'path',
  } = options ?? {};

  const mount = normalizeMountpoint(mountpoint);
  const lowerMount = mount.toLowerCase();
  const lowerMountPrefix = `${lowerMount}/`;

  const normPrefix = normalizePrefixWithMount(prefix, mount, lowerMount, lowerMountPrefix);
  if (normPrefix === null) return [];
  const normPrefixLower = normPrefix ? normPrefix.toLowerCase() : '';

  const filterCat = category !== undefined && category !== 'all' ? category : null;
  if (filterCat !== null && !CATEGORY_SET.has(filterCat)) return [];

  let rawEntries;
  try {
    rawEntries = state !== undefined ? userFs.list(normPrefix, state) : userFs.list(normPrefix);
  } catch {
    return [];
  }
  if (!Array.isArray(rawEntries)) return [];

  const keyed = [];
  for (const raw of rawEntries) {
    let rawPath;
    let rawSize;
    let rawMtime;
    try {
      if (!raw || typeof raw !== 'object') continue;
      rawPath = raw.path;
      if (typeof rawPath !== 'string') continue;
      rawSize = raw.size;
      rawMtime = raw.mtime;
    } catch {
      continue;
    }
    const rel = normalizeUserFilePathWithMount(rawPath, mount, lowerMountPrefix);
    if (!rel) continue;

    let sortKey;
    if (normPrefixLower) {
      sortKey = rel.toLowerCase();
      if (!sortKey.startsWith(normPrefixLower)) continue;
    }

    const cat = categorizeNormalizedPath(rel);
    if (filterCat !== null && cat !== filterCat) continue;

    if (sortKey === undefined) sortKey = rel.toLowerCase();

    const size = Number.isFinite(rawSize) && rawSize >= 0 ? Math.floor(rawSize) : 0;
    const mtime = Number.isFinite(rawMtime) && rawMtime >= 0 ? rawMtime : 0;
    const absolutePath = `${mount}/${rel}`;
    const filename = sanitizeDownloadName(rel) ?? 'file';
    const mimeType = mimeTypeForNormalizedPath(rel);

    keyed.push({
      sortKey,
      entry: Object.freeze({
        path: rel,
        absolutePath,
        filename,
        category: cat,
        size,
        mtime,
        mimeType,
      }),
    });
  }

  if (sortBy === 'mtime') {
    keyed.sort((a, b) => (b.entry.mtime - a.entry.mtime) || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  } else if (sortBy === 'size') {
    keyed.sort((a, b) => (b.entry.size - a.entry.size) || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  } else {
    keyed.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  }

  const out = new Array(keyed.length);
  for (let i = 0; i < keyed.length; i++) {
    out[i] = keyed[i].entry;
  }
  return out;
}

/**
 * Group normalized file entries by category.
 */
export function groupUserFiles(entries) {
  const groups = {};
  for (const cat of USER_FILE_CATEGORIES) {
    groups[cat] = [];
  }
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const cat = entry && CATEGORY_SET.has(entry.category) ? entry.category : 'other';
      groups[cat].push(entry);
    }
  }
  return groups;
}

function detectBom(bytes) {
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return { bom: null, encoding: 'utf-8', offset: 0 };
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { bom: 'utf-8', encoding: 'utf-8', offset: 3 };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { bom: 'utf-16le', encoding: 'utf-16le', offset: 2 };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { bom: 'utf-16be', encoding: 'utf-16be', offset: 2 };
  }
  return { bom: null, encoding: 'utf-8', offset: 0 };
}

function looksBinaryBytes(bytes) {
  if (bytes.byteLength === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b === 0x00) return true;
    // Allow tab (9), LF (10), CR (13), FF (12), BS (8).
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x08) {
      suspicious++;
    }
  }
  return suspicious / bytes.byteLength > 0.3;
}

function looksBinaryUtf16(bytes, littleEndian) {
  const unitCount = bytes.byteLength >>> 1;
  if (unitCount === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < unitCount; i++) {
    const unit = littleEndian
      ? (bytes[i * 2] | (bytes[i * 2 + 1] << 8))
      : ((bytes[i * 2] << 8) | bytes[i * 2 + 1]);
    if (unit === 0x0000) return true;
    // Allow tab (9), LF (10), CR (13), FF (12), BS (8); flag C0/DEL/C1 controls.
    if (
      (unit < 0x20 && unit !== 0x09 && unit !== 0x0a && unit !== 0x0d && unit !== 0x0c && unit !== 0x08) ||
      (unit >= 0x7f && unit <= 0x9f)
    ) {
      suspicious++;
    }
  }
  return suspicious / unitCount > 0.3;
}

function trimTrailingIncompleteUtf8(bytes) {
  const len = bytes.byteLength;
  if (len === 0) return bytes;
  let i = len - 1;
  let cont = 0;
  while (i >= 0 && cont < 4 && (bytes[i] & 0xc0) === 0x80) {
    cont++;
    i--;
  }
  if (i < 0) return bytes;
  const lead = bytes[i];
  let expected = 1;
  if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else if ((lead & 0x80) !== 0) return bytes;

  const actual = len - i;
  if (actual < expected) {
    return bytes.subarray(0, i);
  }
  return bytes;
}

function trimTrailingIncompleteUtf16(bytes, littleEndian, byteTruncated) {
  let end = bytes.byteLength & ~1;
  if (byteTruncated && end >= 2) {
    const unit = littleEndian
      ? (bytes[end - 2] | (bytes[end - 1] << 8))
      : ((bytes[end - 2] << 8) | bytes[end - 1]);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      end -= 2;
    }
  }
  return end === bytes.byteLength ? bytes : bytes.subarray(0, end);
}

function toHexHeader(bytes, maxLen = 16) {
  const n = Math.min(bytes.byteLength, maxLen);
  if (n === 0) return '';
  const parts = [];
  for (let i = 0; i < n; i++) {
    parts.push(bytes[i].toString(16).padStart(2, '0'));
  }
  return parts.join(' ');
}

function truncateCharsSafely(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false };
  let end = maxChars;
  // Avoid splitting a UTF-16 surrogate pair.
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return { text: text.slice(0, end), truncated: true };
}

function assertPositiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function createDecoder(encoding) {
  if (typeof TextDecoder !== 'function') return null;
  try {
    return new TextDecoder(encoding, { fatal: false });
  } catch {
    return null;
  }
}

// Stateless decoders (never invoked with { stream: true }).
const TEXT_DECODERS = Object.freeze({
  'utf-8': createDecoder('utf-8'),
  'utf-16le': createDecoder('utf-16le'),
  'utf-16be': createDecoder('utf-16be'),
});

/**
 * Produce a safe UTF-8 (or BOM-detected UTF-16) text preview with byte/char caps,
 * or a binary metadata preview for binary files.
 */
export function previewUserFile(data, options = {}) {
  const {
    path = '',
    maxBytes = DEFAULT_PREVIEW_MAX_BYTES,
    maxChars = DEFAULT_PREVIEW_MAX_CHARS,
    mountpoint = USER_FILES_MOUNT,
  } = options ?? {};

  assertPositiveInt(maxBytes, 'maxBytes');
  assertPositiveInt(maxChars, 'maxChars');

  const rel = path ? normalizeUserFilePath(path, { mountpoint }) : null;
  const displayPath = rel ?? '';
  const category = rel ? categorizeNormalizedPath(rel) : null;
  const ext = rel ? getExtension(rel) : '';
  const mimeType = ext && Object.hasOwn(MIME_TYPES_BY_EXT, ext)
    ? MIME_TYPES_BY_EXT[ext]
    : 'application/octet-stream';

  const bytes = toSafeBytes(data);
  if (!bytes) {
    return Object.freeze({
      kind: 'unavailable',
      path: displayPath,
      category,
      mimeType,
      totalBytes: 0,
      inspectedBytes: 0,
      truncated: false,
      bom: null,
      encoding: null,
      text: '',
      charCount: 0,
      summary: 'File data unavailable',
      headerHex: '',
    });
  }

  const totalBytes = bytes.byteLength;
  const byteTruncated = totalBytes > maxBytes;
  const slice = byteTruncated ? bytes.subarray(0, maxBytes) : bytes;
  const isShared = typeof SharedArrayBuffer === 'function' && slice.buffer instanceof SharedArrayBuffer;
  const isKnownBinary = ext ? BINARY_EXTENSIONS.has(ext) : false;

  if (isKnownBinary) {
    const headerSlice = slice.byteLength > 16 ? slice.subarray(0, 16) : slice;
    const headerBytes = isShared ? new Uint8Array(headerSlice) : headerSlice;
    return Object.freeze({
      kind: 'binary',
      path: displayPath,
      category,
      mimeType,
      totalBytes,
      inspectedBytes: slice.byteLength,
      truncated: byteTruncated,
      bom: null,
      encoding: null,
      text: '',
      charCount: 0,
      summary: `Binary file (${formatBytes(totalBytes)})`,
      headerHex: toHexHeader(headerBytes, 16),
    });
  }

  // Copy if backed by a SharedArrayBuffer so TextDecoder works uniformly.
  const work = isShared ? new Uint8Array(slice) : slice;

  const { bom, encoding, offset } = detectBom(work);
  const payloadRaw = work.subarray(offset);
  const isBinary = bom === 'utf-16le'
    ? looksBinaryUtf16(payloadRaw, true)
    : bom === 'utf-16be'
      ? looksBinaryUtf16(payloadRaw, false)
      : looksBinaryBytes(payloadRaw);

  if (isBinary) {
    return Object.freeze({
      kind: 'binary',
      path: displayPath,
      category,
      mimeType,
      totalBytes,
      inspectedBytes: work.byteLength,
      truncated: byteTruncated,
      bom: null,
      encoding: null,
      text: '',
      charCount: 0,
      summary: `Binary file (${formatBytes(totalBytes)})`,
      headerHex: toHexHeader(work, 16),
    });
  }

  let payload = payloadRaw;
  if (encoding === 'utf-8' && byteTruncated) {
    payload = trimTrailingIncompleteUtf8(payload);
  } else if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    payload = trimTrailingIncompleteUtf16(payload, encoding === 'utf-16le', byteTruncated);
  }

  let decoded;
  try {
    const decoder = TEXT_DECODERS[encoding] ?? TEXT_DECODERS['utf-8'];
    decoded = (decoder ?? new TextDecoder(encoding, { fatal: false })).decode(payload);
  } catch {
    decoded = (TEXT_DECODERS['utf-8'] ?? new TextDecoder('utf-8', { fatal: false })).decode(payload);
  }

  const charResult = truncateCharsSafely(decoded, maxChars);

  return Object.freeze({
    kind: 'text',
    path: displayPath,
    category,
    mimeType,
    totalBytes,
    inspectedBytes: work.byteLength,
    truncated: byteTruncated || charResult.truncated,
    bom,
    encoding,
    text: charResult.text,
    charCount: charResult.text.length,
    summary: charResult.truncated || byteTruncated
      ? `Text preview truncated (${formatBytes(totalBytes)})`
      : `Text file (${formatBytes(totalBytes)})`,
    headerHex: '',
  });
}

/**
 * Read a file from a SWGUSERFS-compatible object (with strict path validation)
 * and return its safe preview.
 */
export function readUserFilePreview(userFs, path, options = {}) {
  if (!userFs || typeof userFs.readFile !== 'function') return null;
  const { state, mountpoint = USER_FILES_MOUNT } = options ?? {};
  const rel = normalizeUserFilePath(path, { mountpoint });
  if (!rel) return null;

  let data;
  try {
    data = state !== undefined ? userFs.readFile(rel, state) : userFs.readFile(rel);
  } catch {
    return null;
  }

  return previewUserFile(data, { ...options, path: rel, mountpoint });
}

function sanitizeRevokeDelayMs(value) {
  let n;
  try {
    n = Number(value);
  } catch {
    return 0;
  }
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, 0x7fffffff);
}

/**
 * Trigger a detached download for raw bytes without inserting any DOM element
 * or overlay over `#canvas`. Copies out of HEAP / SharedArrayBuffer views and
 * rejects detached ArrayBuffers.
 */
export function downloadUserFileBytes(data, path, options = {}) {
  const {
    document: doc = globalThis.document,
    url: urlApi = globalThis.URL,
    Blob: BlobCtor = globalThis.Blob,
    maxBytes = DEFAULT_DOWNLOAD_MAX_BYTES,
    revokeDelayMs = DEFAULT_REVOKE_DELAY_MS,
    mimeType,
    mountpoint = USER_FILES_MOUNT,
  } = options ?? {};

  assertPositiveInt(maxBytes, 'maxBytes');

  const rel = normalizeUserFilePath(path, { mountpoint });
  if (!rel) return Object.freeze({ ok: false, reason: 'invalid_path' });

  const filename = sanitizeDownloadName(rel);
  if (!filename) return Object.freeze({ ok: false, reason: 'invalid_filename' });

  const bytes = toSafeBytes(data);
  if (!bytes) return Object.freeze({ ok: false, reason: 'invalid_data' });

  if (bytes.byteLength > maxBytes) {
    return Object.freeze({ ok: false, reason: 'too_large', bytes: bytes.byteLength });
  }

  if (!doc?.createElement || !urlApi?.createObjectURL || !BlobCtor) {
    return Object.freeze({ ok: false, reason: 'unavailable' });
  }

  const resolvedMime = typeof mimeType === 'string' && mimeType
    ? mimeType
    : mimeTypeForUserFile(rel, { mountpoint });

  let objectUrl;
  let ok = false;
  try {
    const anchor = doc.createElement('a');
    if (!anchor || typeof anchor.click !== 'function') {
      return Object.freeze({ ok: false, reason: 'unavailable' });
    }
    // Copy out of Emscripten HEAP / SharedArrayBuffer views before constructing Blob.
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new BlobCtor([copy], { type: resolvedMime });
    objectUrl = urlApi.createObjectURL(blob);
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener noreferrer';
    anchor.hidden = true;
    if (anchor.style) anchor.style.display = 'none';
    // Detached anchor click avoids inserting any DOM overlay over #canvas.
    anchor.click();
    ok = true;
    return Object.freeze({
      ok: true,
      path: rel,
      filename,
      mimeType: resolvedMime,
      bytes: bytes.byteLength,
    });
  } catch {
    return Object.freeze({ ok: false, reason: 'download_failed' });
  } finally {
    if (objectUrl && typeof urlApi.revokeObjectURL === 'function') {
      if (!ok) {
        try { urlApi.revokeObjectURL(objectUrl); } catch {}
      } else {
        const safeDelay = sanitizeRevokeDelayMs(revokeDelayMs);
        let scheduled = false;
        try {
          const timer = setTimeout(() => {
            try { urlApi.revokeObjectURL(objectUrl); } catch {}
          }, safeDelay);
          scheduled = true;
          try { timer?.unref?.(); } catch {}
        } catch {
          if (!scheduled) {
            try { urlApi.revokeObjectURL(objectUrl); } catch {}
          }
        }
      }
    }
  }
}

/**
 * Read a file from a SWGUSERFS-compatible object and trigger a hardened
 * detached download.
 */
export function downloadUserFile(userFs, path, options = {}) {
  const { state, mountpoint = USER_FILES_MOUNT } = options ?? {};
  const rel = normalizeUserFilePath(path, { mountpoint });
  if (!rel) return Object.freeze({ ok: false, reason: 'invalid_path' });
  if (!userFs || typeof userFs.readFile !== 'function') {
    return Object.freeze({ ok: false, reason: 'unavailable' });
  }

  let data;
  try {
    data = state !== undefined ? userFs.readFile(rel, state) : userFs.readFile(rel);
  } catch {
    return Object.freeze({ ok: false, reason: 'read_failed' });
  }

  return downloadUserFileBytes(data, rel, options);
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

function setAttr(el, name, value) {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function replaceChildrenSafe(parent, children) {
  if (typeof parent.replaceChildren === 'function') {
    parent.replaceChildren(...children);
    return;
  }
  while (parent.firstChild) {
    parent.removeChild(parent.firstChild);
  }
  for (const child of children) {
    parent.appendChild(child);
  }
}

/**
 * Optional lightweight DOM view builder using strictly createElement,
 * textContent, and replaceChildren (zero unsafe DOM sinks),
 * with ARIA labels and clean destroy().
 */
export function createUserFilesView(options = {}) {
  const {
    userFs,
    state,
    document: doc = globalThis.document,
    url: urlApi = globalThis.URL,
    Blob: BlobCtor = globalThis.Blob,
    container,
    mountpoint = USER_FILES_MOUNT,
    maxPreviewBytes = DEFAULT_PREVIEW_MAX_BYTES,
    maxPreviewChars = DEFAULT_PREVIEW_MAX_CHARS,
    maxDownloadBytes = DEFAULT_DOWNLOAD_MAX_BYTES,
    revokeDelayMs = DEFAULT_REVOKE_DELAY_MS,
    onSelect,
    onDownload,
    onError,
  } = options ?? {};

  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('document.createElement is required for createUserFilesView');
  }
  assertPositiveInt(maxPreviewBytes, 'maxPreviewBytes');
  assertPositiveInt(maxPreviewChars, 'maxPreviewChars');
  assertPositiveInt(maxDownloadBytes, 'maxDownloadBytes');

  let destroyed = false;
  let activeCategory = 'all';
  let entries = [];
  let selectedPath = null;
  let currentPreview = null;
  const listeners = [];

  function listen(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  }

  function clearListeners() {
    while (listeners.length) {
      const [target, type, handler] = listeners.pop();
      try {
        target.removeEventListener?.(type, handler);
      } catch {}
    }
  }

  const root = doc.createElement('section');
  root.className = 'swg-user-files';
  setAttr(root, 'role', 'region');
  setAttr(root, 'aria-label', 'Client user files');

  const header = doc.createElement('div');
  header.className = 'swg-user-files-header';

  const heading = doc.createElement('h2');
  heading.textContent = 'User Files';
  header.appendChild(heading);

  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.textContent = 'Refresh';
  setAttr(refreshBtn, 'aria-label', 'Refresh user files');
  header.appendChild(refreshBtn);

  const filterNav = doc.createElement('nav');
  filterNav.className = 'swg-user-files-categories';
  setAttr(filterNav, 'aria-label', 'User file categories');

  const statusEl = doc.createElement('p');
  statusEl.className = 'swg-user-files-status';
  setAttr(statusEl, 'role', 'status');
  setAttr(statusEl, 'aria-live', 'polite');

  const listEl = doc.createElement('ul');
  listEl.className = 'swg-user-files-list';
  setAttr(listEl, 'role', 'list');
  setAttr(listEl, 'aria-label', 'User files list');

  const previewSection = doc.createElement('div');
  previewSection.className = 'swg-user-files-preview';
  setAttr(previewSection, 'role', 'region');
  setAttr(previewSection, 'aria-label', 'File preview');

  const previewMeta = doc.createElement('p');
  previewMeta.className = 'swg-user-files-preview-meta';
  previewMeta.textContent = 'Select a file to preview.';
  setAttr(previewMeta, 'aria-live', 'polite');

  const downloadBtn = doc.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.textContent = 'Download';
  downloadBtn.disabled = true;
  setAttr(downloadBtn, 'aria-label', 'Download selected file');

  const previewPre = doc.createElement('pre');
  previewPre.className = 'swg-user-files-preview-content';
  setAttr(previewPre, 'tabindex', '0');
  setAttr(previewPre, 'role', 'region');
  setAttr(previewPre, 'aria-label', 'File preview content');

  previewSection.appendChild(previewMeta);
  previewSection.appendChild(downloadBtn);
  previewSection.appendChild(previewPre);

  root.appendChild(header);
  root.appendChild(filterNav);
  root.appendChild(statusEl);
  root.appendChild(listEl);
  root.appendChild(previewSection);

  const categoryButtons = new Map();
  const filterItems = [['all', 'All'], ...USER_FILE_CATEGORIES.map((c) => [c, USER_FILE_CATEGORY_LABELS[c]])];
  for (const [key, label] of filterItems) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    setAttr(btn, 'aria-pressed', key === activeCategory ? 'true' : 'false');
    setAttr(btn, 'aria-label', `Show ${label} files`);
    listen(btn, 'click', () => setCategory(key));
    filterNav.appendChild(btn);
    categoryButtons.set(key, btn);
  }

  let listListeners = [];
  const listButtonPaths = new Map();
  const pathToButton = new Map();
  let selectedButton = null;
  function clearListListeners() {
    listButtonPaths.clear();
    pathToButton.clear();
    selectedButton = null;
    while (listListeners.length) {
      const [target, type, handler] = listListeners.pop();
      try {
        target.removeEventListener?.(type, handler);
      } catch {}
    }
  }

  function syncSelectedButton() {
    const nextButton = selectedPath ? (pathToButton.get(selectedPath) ?? null) : null;
    if (selectedButton === nextButton) return;
    if (selectedButton) setAttr(selectedButton, 'aria-current', 'false');
    if (nextButton) setAttr(nextButton, 'aria-current', 'true');
    selectedButton = nextButton;
  }

  function renderCategoryButtons() {
    for (const [key, btn] of categoryButtons) {
      setAttr(btn, 'aria-pressed', key === activeCategory ? 'true' : 'false');
    }
  }

  function renderPreview() {
    if (!selectedPath || !currentPreview) {
      previewMeta.textContent = 'Select a file to preview.';
      previewPre.textContent = '';
      downloadBtn.disabled = true;
      return;
    }

    downloadBtn.disabled = currentPreview.kind === 'unavailable';
    if (currentPreview.kind === 'binary') {
      previewMeta.textContent = `${currentPreview.path} — ${currentPreview.summary}`;
      previewPre.textContent = currentPreview.headerHex
        ? `Header (hex): ${currentPreview.headerHex}`
        : 'Binary content cannot be previewed as text.';
      return;
    }

    if (currentPreview.kind === 'unavailable') {
      previewMeta.textContent = `${selectedPath} — Unavailable`;
      previewPre.textContent = '';
      return;
    }

    const bomLabel = currentPreview.bom ? `, BOM: ${currentPreview.bom}` : '';
    const truncLabel = currentPreview.truncated ? ' (truncated)' : '';
    previewMeta.textContent = `${currentPreview.path} — ${formatBytes(currentPreview.totalBytes)}${bomLabel}${truncLabel}`;
    previewPre.textContent = currentPreview.text;
  }

  function renderList() {
    let activeEl = null;
    try {
      activeEl = doc.activeElement ?? null;
    } catch {}
    const focusedEntry = activeEl ? (listButtonPaths.get(activeEl) ?? null) : null;
    const focusedPath = focusedEntry ? focusedEntry.path : null;
    const focusedIndex = focusedEntry ? focusedEntry.index : -1;

    clearListListeners();
    const visible = activeCategory === 'all'
      ? entries
      : entries.filter((e) => e.category === activeCategory);

    statusEl.textContent = visible.length === 1
      ? '1 file'
      : `${visible.length} files`;

    const nodes = [];
    const renderedButtons = [];
    let refocusBtn = null;
    for (const entry of visible) {
      const li = doc.createElement('li');
      const btn = doc.createElement('button');
      btn.type = 'button';
      const sizeText = formatBytes(entry.size);
      btn.textContent = `${entry.path} (${sizeText})`;
      const isSelected = selectedButton === null && entry.path === selectedPath;
      setAttr(btn, 'aria-current', isSelected ? 'true' : 'false');
      setAttr(btn, 'aria-label', `${entry.path}, ${USER_FILE_CATEGORY_LABELS[entry.category]}, ${sizeText}`);
      listButtonPaths.set(btn, { path: entry.path, index: renderedButtons.length });
      renderedButtons.push(btn);
      if (!pathToButton.has(entry.path)) pathToButton.set(entry.path, btn);
      if (isSelected) selectedButton = btn;
      if (entry.path === focusedPath) refocusBtn = btn;
      const onClick = () => selectFile(entry.path);
      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', onClick);
        listListeners.push([btn, 'click', onClick]);
      }
      li.appendChild(btn);
      nodes.push(li);
    }
    replaceChildrenSafe(listEl, nodes);
    let refocusTarget = refocusBtn;
    if (!refocusTarget && focusedPath !== null) {
      if (renderedButtons.length > 0) {
        const fallbackIndex = focusedIndex >= 0
          ? Math.min(focusedIndex, renderedButtons.length - 1)
          : 0;
        refocusTarget = renderedButtons[fallbackIndex];
      } else {
        refocusTarget = categoryButtons.get(activeCategory) ?? refreshBtn;
      }
    }
    if (refocusTarget && typeof refocusTarget.focus === 'function') {
      try {
        refocusTarget.focus({ preventScroll: true });
      } catch {
        try { refocusTarget.focus(); } catch {}
      }
    }
  }

  function readPreviewOrUnavailable(rel) {
    const preview = readUserFilePreview(userFs, rel, {
      state,
      mountpoint,
      maxBytes: maxPreviewBytes,
      maxChars: maxPreviewChars,
    });
    return preview ?? Object.freeze({
      kind: 'unavailable',
      path: rel,
      category: categorizeNormalizedPath(rel),
      mimeType: mimeTypeForNormalizedPath(rel),
      totalBytes: 0,
      inspectedBytes: 0,
      truncated: false,
      bom: null,
      encoding: null,
      text: '',
      charCount: 0,
      summary: 'File data unavailable',
      headerHex: '',
    });
  }

  function refresh() {
    if (destroyed) return [];
    entries = listUserFiles(userFs, { state, mountpoint });
    if (selectedPath) {
      if (entries.some((e) => e.path === selectedPath)) {
        currentPreview = readPreviewOrUnavailable(selectedPath);
      } else {
        selectedPath = null;
        currentPreview = null;
      }
    }
    renderCategoryButtons();
    renderList();
    renderPreview();
    return entries.slice();
  }

  function setCategory(category) {
    if (destroyed) return;
    if (category !== 'all' && !CATEGORY_SET.has(category)) return;
    activeCategory = category;
    renderCategoryButtons();
    renderList();
  }

  function selectFile(path) {
    if (destroyed) return null;
    const rel = normalizeUserFilePath(path, { mountpoint });
    if (!rel) {
      onError?.({ reason: 'invalid_path', path });
      return null;
    }
    const preview = readPreviewOrUnavailable(rel);
    selectedPath = rel;
    currentPreview = preview;
    syncSelectedButton();
    renderPreview();
    onSelect?.(currentPreview);
    return currentPreview;
  }

  function downloadSelected() {
    if (destroyed || !selectedPath) return null;
    const result = downloadUserFile(userFs, selectedPath, {
      state,
      mountpoint,
      document: doc,
      url: urlApi,
      Blob: BlobCtor,
      maxBytes: maxDownloadBytes,
      revokeDelayMs,
    });
    if (result.ok) {
      onDownload?.(result);
    } else {
      onError?.(result);
    }
    return result;
  }

  function getState() {
    return Object.freeze({
      category: activeCategory,
      selectedPath,
      count: entries.length,
      destroyed,
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearListListeners();
    clearListeners();
    entries = [];
    selectedPath = null;
    currentPreview = null;
    categoryButtons.clear();
    replaceChildrenSafe(listEl, []);
    previewPre.textContent = '';
    previewMeta.textContent = '';
    statusEl.textContent = '';
    if (typeof root.remove === 'function') {
      root.remove();
    } else if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    }
  }

  listen(refreshBtn, 'click', () => refresh());
  listen(downloadBtn, 'click', () => downloadSelected());

  if (container && typeof container.appendChild === 'function') {
    container.appendChild(root);
  }

  refresh();

  return {
    element: root,
    refresh,
    setCategory,
    selectFile,
    downloadSelected,
    getState,
    destroy,
  };
}
