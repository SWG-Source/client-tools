// Standalone, browser-pure native SWG profile importer.
// Ready to move directly into public/native/profile-import.mjs with zero changes.
// Strictly read-only on source inputs: zero node:* imports, zero Buffer, zero DOM sinks.

export const DEFAULT_MAX_FILES = 2048;
export const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_MAX_TOTAL_BYTES = 128 * 1024 * 1024; // 128 MiB
export const DEFAULT_MAX_PATH_LENGTH = 512;
export const DEFAULT_MAX_DEPTH = 12;
export const DEFAULT_MOUNT_POINT = '/swg';
export const DEFAULT_CONFLICT_POLICY = 'skip-newer';

export const CONFLICT_POLICIES = Object.freeze([
  'skip-newer',
  'skip-existing',
  'overwrite',
]);

export const ALLOWED_ROOT_FILES = Object.freeze([
  'local_machine_options.iff',
  'local_machine_options.iff.bak',
]);

export const ALLOWED_PROFILE_EXTENSIONS = Object.freeze([
  '.iff',
  '.cfg',
  '.inp',
  '.opt',
  '.txt',
  '.log',
  '.xml',
  '.ini',
  '.uil',
  '.km',
  '.inc',
  '.mail',
  '.msg',
  '.dat',
  '.bak',
  // Native window layouts (CuiSettings) and chat windows (CuiChatHistory):
  // profiles/<login>/<cluster>/<id>.uis and .cht.
  '.uis',
  '.cht',
]);

export const ALLOWED_MAIL_EXTENSIONS = Object.freeze([
  '.txt',
  '.mail',
  '.msg',
  '.log',
  '.dat',
]);

export const FORBIDDEN_FILENAMES = Object.freeze([
  'client.cfg',
  'login.cfg',
  'live.cfg',
  'preload.cfg',
  'historical.cfg',
  'custom.cfg',
  'terrain.cfg',
  'display_fit.cfg',
  'materials.cfg',
  'server.cfg',
  'registry.dat',
  'autorun.inf',
]);

const ALLOWED_ROOT_FILE_SET = new Set(ALLOWED_ROOT_FILES);
const ALLOWED_PROFILE_EXT_SET = new Set(ALLOWED_PROFILE_EXTENSIONS);
const ALLOWED_MAIL_EXT_SET = new Set(ALLOWED_MAIL_EXTENSIONS);
const FORBIDDEN_FILENAME_SET = new Set(FORBIDDEN_FILENAMES);
const CONFLICT_POLICY_SET = new Set(CONFLICT_POLICIES);

const SYSTEM_BASENAMES = new Set([
  'thumbs.db',
  'desktop.ini',
  'ehthumbs.db',
  'ehthumbs_vista.db',
  'iconcache.db',
  'ntuser.dat',
  'ntuser.ini',
]);

const FORBIDDEN_DIR_SEGMENTS = new Set([
  '__macosx',
  '$recycle.bin',
  'system volume information',
  'node_modules',
]);

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\s*\..*)?$/i;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;
const CONTROL_OR_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
const CONTROL_OR_BIDI_GLOBAL_RE = new RegExp(CONTROL_OR_BIDI_RE.source, 'g');
const CONFLICT_POLICY_STRICTNESS = Object.freeze({
  overwrite: 0,
  'skip-newer': 1,
  'skip-existing': 2,
});
const FORBIDDEN_SEGMENT_CHAR_RE = /[<>:"|?*]/;
const MAIL_DIR_RE = /^mail_([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/i;
const SAFE_LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,127}$/;
const NUMERIC_MAIL_NAME_RE = /^[0-9]{1,20}$/;
const EMPTY_PREFIX_PARTS = Object.freeze([]);
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get ?? null;
const SHARED_ARRAY_BUFFER_BYTE_LENGTH = typeof SharedArrayBuffer === 'function'
  ? (Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')?.get ?? null)
  : null;
const TEXT_ENCODER = new TextEncoder();

function createAbortError(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
  if (typeof DOMException === 'function') {
    return new DOMException('Profile import aborted', 'AbortError');
  }
  const err = new Error('Profile import aborted');
  err.name = 'AbortError';
  return err;
}

function checkAbort(signal) {
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }
}

async function awaitWithAbort(promise, signal) {
  const target = Promise.resolve(promise);
  target.catch(() => {});
  checkAbort(signal);
  if (!signal || typeof signal.addEventListener !== 'function') {
    const value = await target;
    checkAbort(signal);
    return value;
  }
  let onAbort;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => reject(createAbortError(signal));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const value = await Promise.race([target, abortPromise]);
    checkAbort(signal);
    return value;
  } finally {
    if (typeof signal.removeEventListener === 'function') {
      try {
        signal.removeEventListener('abort', onAbort);
      } catch {
        // Best-effort cleanup for non-standard AbortSignal shims.
      }
    }
  }
}

function validatePositiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function safeErrorMessage(error, fallback = 'Unexpected error') {
  let msg = '';
  try {
    if (error && typeof error === 'object') {
      const m = error.message;
      if (typeof m === 'string' && m.length > 0) {
        msg = m;
      } else if (typeof error.name === 'string' && error.name.length > 0) {
        msg = error.name;
      }
    } else if (typeof error === 'string') {
      msg = error;
    }
  } catch {
    return fallback;
  }
  if (!msg) return fallback;
  const cleaned = msg
    .replace(CONTROL_OR_BIDI_GLOBAL_RE, ' ')
    .replace(/file:\/\/[^\s'"]+/gi, '[path]')
    .replace(/[A-Za-z]:\\(?:[^\s'"]+\\)*[^\s'"]*/g, '[path]')
    .replace(/[A-Za-z]:\/(?:[^\s'"]+\/)*[^\s'"]*/g, '[path]')
    .replace(/\\\\[^\s'"]+/g, '[path]')
    .replace(/(?:^|(?<=[\s:'"([{<,;=`]))\/[^\s:'"/)]+(?:\/[^\s:'")]+)+/g, '[path]')
    .trim();
  if (!cleaned) return fallback;
  return truncateRawPath(cleaned, 256);
}

function truncateRawPath(rawPath, maxPathLength) {
  if (typeof rawPath !== 'string') return null;
  if (rawPath.length <= maxPathLength) return rawPath;
  let end = maxPathLength;
  if (end > 0) {
    const code = rawPath.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return rawPath.slice(0, end);
}

function normalizeMountPoint(mountPoint = DEFAULT_MOUNT_POINT) {
  if (typeof mountPoint !== 'string' || !mountPoint.startsWith('/')) {
    throw new RangeError('mountPoint must be an absolute POSIX path');
  }
  if (CONTROL_OR_BIDI_RE.test(mountPoint) || mountPoint.includes('\\')) {
    throw new RangeError('mountPoint contains invalid characters');
  }
  const trimmed = mountPoint.length > 1 && mountPoint.endsWith('/')
    ? mountPoint.slice(0, -1)
    : mountPoint;
  if (trimmed === '/') {
    throw new RangeError('mountPoint must not be root "/"');
  }
  const parts = trimmed.slice(1).split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || FORBIDDEN_SEGMENT_CHAR_RE.test(part)) {
      throw new RangeError('mountPoint contains invalid path segment');
    }
  }
  return '/' + parts.join('/');
}

function readOwnOption(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normalizeLimits(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxFiles = validatePositiveInt(readOwnOption(opts, 'maxFiles') ?? DEFAULT_MAX_FILES, 'maxFiles');
  const maxFileBytes = validatePositiveInt(readOwnOption(opts, 'maxFileBytes') ?? DEFAULT_MAX_FILE_BYTES, 'maxFileBytes');
  const maxTotalBytes = validatePositiveInt(readOwnOption(opts, 'maxTotalBytes') ?? DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes');
  const maxPathLength = validatePositiveInt(readOwnOption(opts, 'maxPathLength') ?? DEFAULT_MAX_PATH_LENGTH, 'maxPathLength');
  const maxDepth = validatePositiveInt(readOwnOption(opts, 'maxDepth') ?? DEFAULT_MAX_DEPTH, 'maxDepth');
  const defaultMaxScanned = Math.max(maxFiles * 8, 16384);
  const maxScanned = validatePositiveInt(readOwnOption(opts, 'maxScanned') ?? defaultMaxScanned, 'maxScanned');
  return Object.freeze({ maxFiles, maxFileBytes, maxTotalBytes, maxPathLength, maxDepth, maxScanned });
}

function normalizeConflictPolicy(policy = DEFAULT_CONFLICT_POLICY) {
  if (typeof policy !== 'string' || !CONFLICT_POLICY_SET.has(policy)) {
    throw new RangeError(`conflictPolicy must be one of: ${CONFLICT_POLICIES.join(', ')}`);
  }
  return policy;
}

function normalizeMtimeMs(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) && t >= 0 ? t : null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return null;
}

function getExtension(filename) {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  return filename.slice(dot).toLowerCase();
}

const PROP_READ_FAILED = Symbol('PROP_READ_FAILED');

function safeReadProp(obj, key, fallback = undefined) {
  try {
    return obj[key];
  } catch {
    return fallback;
  }
}

function isFlaggedSymlink(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const isSymlink = safeReadProp(entry, 'isSymlink', PROP_READ_FAILED);
  const symlink = safeReadProp(entry, 'symlink', PROP_READ_FAILED);
  const isSymbolicLink = safeReadProp(entry, 'isSymbolicLink', PROP_READ_FAILED);
  if (
    isSymlink === PROP_READ_FAILED || isSymlink === true ||
    symlink === PROP_READ_FAILED || symlink === true ||
    isSymbolicLink === PROP_READ_FAILED || isSymbolicLink === true
  ) {
    return true;
  }
  const type = safeReadProp(entry, 'type', PROP_READ_FAILED);
  const kind = safeReadProp(entry, 'kind', PROP_READ_FAILED);
  if (
    type === PROP_READ_FAILED || type === 'symlink' ||
    kind === PROP_READ_FAILED || kind === 'symlink'
  ) {
    return true;
  }
  if (typeof isSymbolicLink === 'function') {
    try {
      return isSymbolicLink.call(entry) === true;
    } catch {
      return true;
    }
  }
  return false;
}

function isFlaggedDirectory(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const isDirectory = safeReadProp(entry, 'isDirectory', PROP_READ_FAILED);
  if (isDirectory === PROP_READ_FAILED || isDirectory === true) return true;
  const type = safeReadProp(entry, 'type', PROP_READ_FAILED);
  const kind = safeReadProp(entry, 'kind', PROP_READ_FAILED);
  if (
    type === PROP_READ_FAILED || type === 'directory' ||
    kind === PROP_READ_FAILED || kind === 'directory'
  ) {
    return true;
  }
  if (typeof isDirectory === 'function') {
    try {
      return isDirectory.call(entry) === true;
    } catch {
      return true;
    }
  }
  return false;
}

function extractRawPath(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rel = safeReadProp(entry, 'webkitRelativePath');
  if (typeof rel === 'string' && rel.length > 0) return rel;
  const relAlt = safeReadProp(entry, 'relativePath');
  if (typeof relAlt === 'string' && relAlt.length > 0) return relAlt;
  const path = safeReadProp(entry, 'path');
  if (typeof path === 'string' && path.length > 0) return path;
  const name = safeReadProp(entry, 'name');
  if (typeof name === 'string' && name.length > 0) return name;
  return null;
}

function normalizePrefixSegments(prefix) {
  if (prefix == null || prefix === '') return EMPTY_PREFIX_PARTS;
  if (typeof prefix !== 'string') throw new TypeError('sourcePrefix must be a string');
  if (CONTROL_OR_BIDI_RE.test(prefix) || WINDOWS_DRIVE_RE.test(prefix)) {
    throw new RangeError('sourcePrefix contains invalid characters');
  }
  const cleaned = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return EMPTY_PREFIX_PARTS;
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || FORBIDDEN_SEGMENT_CHAR_RE.test(part)) {
      throw new RangeError('sourcePrefix contains invalid segment');
    }
  }
  return parts.map(p => p.toLowerCase());
}

function normalizeProfilePathValidated(rawPath, mountPoint, maxPathLength, maxDepth, stripTopDirectory, sourcePrefixParts) {
  const reject = (reason, detail = '', relativePath = null) =>
    Object.freeze({ ok: false, reason, detail, relativePath });

  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return reject('invalid-path', 'Path must be a non-empty string');
  }
  if (rawPath.length > maxPathLength) {
    return reject('path-too-long', `Path exceeds ${maxPathLength} characters`);
  }
  if (rawPath.includes('\0')) {
    return reject('nul-byte', 'Path contains NUL byte');
  }
  if (CONTROL_OR_BIDI_RE.test(rawPath)) {
    return reject('control-char', 'Path contains control or invisible format character');
  }
  if (WINDOWS_DRIVE_RE.test(rawPath)) {
    return reject('absolute-path', 'Windows drive prefix is not allowed');
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) {
    return reject('absolute-path', 'Absolute and root-anchored paths are not allowed');
  }
  if (rawPath.endsWith('/') || rawPath.endsWith('\\')) {
    return reject('directory-path', 'Trailing slash is not allowed for file entries');
  }

  // Split on both POSIX and Windows separators so backslash escapes are caught immediately.
  const rawSegments = rawPath.split(/[\\/]/);
  if (rawSegments.length === 0) {
    return reject('invalid-path', 'Path has no segments');
  }

  for (const seg of rawSegments) {
    if (seg.length === 0) {
      return reject('empty-segment', 'Consecutive path separators are not allowed');
    }
    if (seg === '..') {
      return reject('path-traversal', 'Parent directory traversal ("..") is not allowed');
    }
    if (seg === '.') {
      return reject('dot-segment', 'Current directory segment (".") is not allowed');
    }
    if (seg.startsWith('.')) {
      return reject('hidden-file', `Hidden file or directory "${seg}" is not allowed`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      return reject('invalid-segment', `Trailing dot or space in "${seg}" is not allowed`);
    }
    if (seg.length > 128) {
      return reject('segment-too-long', `Segment "${seg.slice(0, 24)}..." exceeds 128 characters`);
    }
    if (FORBIDDEN_SEGMENT_CHAR_RE.test(seg)) {
      return reject('invalid-char', `Forbidden character in segment "${seg}"`);
    }
    const lowerSeg = seg.toLowerCase();
    if (WINDOWS_RESERVED_NAME_RE.test(lowerSeg)) {
      return reject('reserved-name', `Reserved device name "${seg}" is not allowed`);
    }
    if (FORBIDDEN_DIR_SEGMENTS.has(lowerSeg)) {
      return reject('system-file', `System directory "${seg}" is not allowed`);
    }
  }

  const basenameLower = rawSegments[rawSegments.length - 1].toLowerCase();
  if (SYSTEM_BASENAMES.has(basenameLower)) {
    return reject('system-file', `System file "${rawSegments[rawSegments.length - 1]}" is not allowed`);
  }

  let segments = rawSegments;
  if (sourcePrefixParts.length > 0) {
    if (segments.length <= sourcePrefixParts.length) {
      return reject('outside-allowed-root', 'Path does not match sourcePrefix');
    }
    for (let i = 0; i < sourcePrefixParts.length; i++) {
      if (segments[i].toLowerCase() !== sourcePrefixParts[i]) {
        return reject('outside-allowed-root', 'Path does not match sourcePrefix');
      }
    }
    segments = segments.slice(sourcePrefixParts.length);
  } else if (stripTopDirectory && segments.length > 1) {
    const firstLower = segments[0].toLowerCase();
    const isAlreadyAllowedRoot = firstLower === 'profiles' || MAIL_DIR_RE.test(segments[0]);
    if (!isAlreadyAllowedRoot) {
      segments = segments.slice(1);
    }
  }

  if (segments.length > maxDepth) {
    return reject('max-depth-exceeded', `Path depth ${segments.length} exceeds ${maxDepth}`);
  }

  const leaf = segments[segments.length - 1];
  const leafLower = leaf.toLowerCase();
  if (FORBIDDEN_FILENAME_SET.has(leafLower) || (segments.length === 1 && /\.(?:cfg|inc)$/i.test(leafLower))) {
    return reject('forbidden-name', `Forbidden file "${leaf}" is not allowed`, segments.join('/'));
  }

  // Case 1: Allowed profile root files.
  if (segments.length === 1) {
    if (!ALLOWED_ROOT_FILE_SET.has(leafLower)) {
      return reject('outside-allowed-root', `Root file "${leaf}" is not an allowed profile file`, leaf);
    }
    const relativePath = leafLower;
    const targetPath = `${mountPoint}/${relativePath}`;
    return Object.freeze({
      ok: true,
      relativePath,
      targetPath,
      category: 'root-option',
      mountPoint,
    });
  }

  const top = segments[0];
  const topLower = top.toLowerCase();

  // Case 2: profiles/<login>/...
  if (topLower === 'profiles') {
    if (segments.length < 3) {
      return reject(
        'outside-allowed-root',
        'Profile files must live under profiles/<login>/',
        segments.join('/'),
      );
    }
    const login = segments[1];
    if (!SAFE_LOGIN_RE.test(login)) {
      return reject('invalid-profile-login', `Invalid profile folder "${login}"`, segments.join('/'));
    }
    const parentLower = segments[segments.length - 2].toLowerCase();
    const inMailSubdir = MAIL_DIR_RE.test(parentLower);
    const ext = getExtension(leaf);
    const allowedExt = ALLOWED_PROFILE_EXT_SET.has(ext) || (inMailSubdir && !ext && NUMERIC_MAIL_NAME_RE.test(leaf));
    if (!allowedExt) {
      return reject('disallowed-extension', `Extension "${ext || '(none)'}" is not allowed in profiles/`, segments.join('/'));
    }
    const normalized = ['profiles', ...segments.slice(1)];
    const relativePath = normalized.join('/');
    const targetPath = `${mountPoint}/${relativePath}`;
    if (!targetPath.startsWith(mountPoint + '/')) {
      return reject('path-confinement', 'Normalized path escaped mountPoint', relativePath);
    }
    return Object.freeze({
      ok: true,
      relativePath,
      targetPath,
      category: inMailSubdir ? 'profile-mail' : 'profile',
      mountPoint,
    });
  }

  // Case 3: mail_<cluster>_<char>/...
  const mailMatch = MAIL_DIR_RE.exec(top);
  if (mailMatch) {
    const ext = getExtension(leaf);
    const allowedExt = ALLOWED_MAIL_EXT_SET.has(ext) || (!ext && NUMERIC_MAIL_NAME_RE.test(leaf));
    if (!allowedExt) {
      return reject('disallowed-extension', `Extension "${ext || '(none)'}" is not allowed in mail folder`, segments.join('/'));
    }
    const normalized = ['mail_' + mailMatch[1], ...segments.slice(1)];
    const relativePath = normalized.join('/');
    const targetPath = `${mountPoint}/${relativePath}`;
    if (!targetPath.startsWith(mountPoint + '/')) {
      return reject('path-confinement', 'Normalized path escaped mountPoint', relativePath);
    }
    return Object.freeze({
      ok: true,
      relativePath,
      targetPath,
      category: 'mail',
      mountPoint,
    });
  }

  return reject(
    'outside-allowed-root',
    `Top-level folder "${top}" is outside allowed profile roots`,
    segments.join('/'),
  );
}

/**
 * Strictly normalize and confine a candidate profile relative path.
 * Never performs URL decoding or filesystem writes.
 */
export function normalizeProfilePath(rawPath, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const mountPoint = normalizeMountPoint(readOwnOption(opts, 'mountPoint') ?? DEFAULT_MOUNT_POINT);
  const maxPathLength = validatePositiveInt(readOwnOption(opts, 'maxPathLength') ?? DEFAULT_MAX_PATH_LENGTH, 'maxPathLength');
  const maxDepth = validatePositiveInt(readOwnOption(opts, 'maxDepth') ?? DEFAULT_MAX_DEPTH, 'maxDepth');
  const stripTopDirectory = readOwnOption(opts, 'stripTopDirectory') === true;
  const sourcePrefixParts = normalizePrefixSegments(readOwnOption(opts, 'sourcePrefix'));
  return normalizeProfilePathValidated(
    rawPath,
    mountPoint,
    maxPathLength,
    maxDepth,
    stripTopDirectory,
    sourcePrefixParts,
  );
}

function getArrayBufferByteLength(value) {
  if (!value || typeof value !== 'object') return -1;
  if (ARRAY_BUFFER_BYTE_LENGTH) {
    try {
      return ARRAY_BUFFER_BYTE_LENGTH.call(value);
    } catch {
      return -1;
    }
  }
  return value instanceof ArrayBuffer ? value.byteLength : -1;
}

function getSharedArrayBufferByteLength(value) {
  if (!value || typeof value !== 'object') return -1;
  if (SHARED_ARRAY_BUFFER_BYTE_LENGTH) {
    try {
      return SHARED_ARRAY_BUFFER_BYTE_LENGTH.call(value);
    } catch {
      return -1;
    }
  }
  return typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer ? value.byteLength : -1;
}

/**
 * Copy binary input into a fresh, owned ArrayBuffer-backed Uint8Array.
 * Rejects detached buffers and safely handles SharedArrayBuffer / offset views.
 */
export function copyToOwnedArrayBuffer(input) {
  try {
    if (input instanceof Uint8Array) {
      if (input.buffer && input.buffer.detached) {
        throw new TypeError('Source buffer is detached');
      }
      const copy = new Uint8Array(input.byteLength);
      copy.set(input);
      return copy;
    }
    if (ArrayBuffer.isView(input)) {
      if (input.buffer && input.buffer.detached) {
        throw new TypeError('Source buffer is detached');
      }
      const view = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy;
    }
    if (getArrayBufferByteLength(input) >= 0) {
      if (input.detached) {
        throw new TypeError('Source buffer is detached');
      }
      const view = new Uint8Array(input);
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy;
    }
    if (getSharedArrayBufferByteLength(input) >= 0) {
      const view = new Uint8Array(input);
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy;
    }
  } catch (error) {
    if (error instanceof TypeError && safeErrorMessage(error, '') === 'Source buffer is detached') {
      throw error;
    }
    throw new TypeError(`Failed to copy source buffer: ${safeErrorMessage(error, 'detached or invalid buffer')}`);
  }
  throw new TypeError('Expected ArrayBuffer, SharedArrayBuffer, or TypedArray view');
}

function isNotFoundError(error) {
  if (!error || typeof error !== 'object') return false;
  return error.code === 'ENOENT' || error.errno === 44 || error.name === 'NotFoundError';
}

function isAlreadyExistsError(error) {
  if (!error || typeof error !== 'object') return false;
  return error.code === 'EEXIST' || error.errno === 20 || error.name === 'EEXIST';
}

function normalizeExistingMap(existing) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return null;
  const map = new Map();
  const entries = existing instanceof Map ? existing.entries() : Object.entries(existing);
  for (const [key, value] of entries) {
    if (typeof key !== 'string') continue;
    const normKey = key.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (value == null) {
      map.set(normKey, { mtimeMs: null, size: null });
      continue;
    }
    if (typeof value === 'number' || value instanceof Date) {
      map.set(normKey, { mtimeMs: normalizeMtimeMs(value), size: null });
    } else if (typeof value === 'object') {
      const mtimeMs = normalizeMtimeMs(
        safeReadProp(value, 'mtimeMs') ?? safeReadProp(value, 'mtime') ?? safeReadProp(value, 'lastModified'),
      );
      const rawSize = safeReadProp(value, 'size');
      const size = Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : null;
      map.set(normKey, { mtimeMs, size });
    } else {
      map.set(normKey, { mtimeMs: null, size: null });
    }
  }
  return map;
}

function probeExisting(targetPath, relativePath, mountPoint, targetFs, existingMap) {
  if (existingMap) {
    const relKey = relativePath.toLowerCase();
    const absKey = targetPath.replace(/^\/+/, '').toLowerCase();
    const hit = existingMap.get(relKey) ?? existingMap.get(absKey);
    if (hit) {
      return { exists: true, mtimeMs: hit.mtimeMs, size: hit.size, error: null };
    }
    if (!targetFs) {
      return { exists: false, mtimeMs: null, size: null, error: null };
    }
  }
  if (!targetFs || typeof targetFs !== 'object') {
    return { exists: false, mtimeMs: null, size: null, error: null };
  }
  if (typeof targetFs.analyzePath === 'function') {
    try {
      const info = targetFs.analyzePath(targetPath);
      if (!info || !info.exists) {
        return { exists: false, mtimeMs: null, size: null, error: null };
      }
      const statObj = info.object;
      if (statObj && (statObj.timestamp != null || statObj.mtime != null || statObj.contents != null)) {
        const size = Number.isSafeInteger(statObj.usedBytes) && statObj.usedBytes >= 0
          ? statObj.usedBytes
          : (statObj.contents && !statObj.contents.buffer?.detached && Number.isSafeInteger(statObj.contents.byteLength) ? statObj.contents.byteLength : null);
        const mtimeMs = normalizeMtimeMs(statObj.mtime ?? statObj.timestamp);
        if (typeof targetFs.stat !== 'function') {
          return { exists: true, mtimeMs, size, error: null };
        }
      }
      if (typeof targetFs.stat !== 'function') {
        return { exists: true, mtimeMs: null, size: null, error: null };
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return { exists: false, mtimeMs: null, size: null, error: null };
      }
      return { exists: true, mtimeMs: null, size: null, error };
    }
  }
  if (typeof targetFs.stat === 'function') {
    try {
      const st = targetFs.stat(targetPath);
      if (!st || typeof st !== 'object') {
        return { exists: true, mtimeMs: null, size: null, error: null };
      }
      return {
        exists: true,
        mtimeMs: normalizeMtimeMs(st.mtimeMs ?? st.mtime ?? st.lastModified),
        size: Number.isSafeInteger(st.size) && st.size >= 0 ? st.size : null,
        error: null,
      };
    } catch (error) {
      if (isNotFoundError(error)) {
        return { exists: false, mtimeMs: null, size: null, error: null };
      }
      return { exists: true, mtimeMs: null, size: null, error };
    }
  }
  if (typeof targetFs.exists === 'function') {
    try {
      return { exists: Boolean(targetFs.exists(targetPath)), mtimeMs: null, size: null, error: null };
    } catch (error) {
      return { exists: true, mtimeMs: null, size: null, error };
    }
  }
  // If mountPoint was passed as non-default and no stat/analyzePath/exists exists,
  // we cannot prove absence or presence. Treat as non-existing for write-only FS adapters.
  void mountPoint;
  return { exists: false, mtimeMs: null, size: null, error: null };
}

function evaluateConflict(conflictPolicy, sourceMtimeMs, probe) {
  if (!probe.exists) {
    return { action: 'import', conflict: 'none', reason: null };
  }
  if (probe.error) {
    return { action: 'skip', conflict: 'probe-error', reason: 'existing-check-failed' };
  }
  if (conflictPolicy === 'overwrite') {
    return { action: 'import', conflict: 'overwrite', reason: null };
  }
  if (conflictPolicy === 'skip-existing') {
    return { action: 'skip', conflict: 'existing', reason: 'existing-file' };
  }
  // Default: skip-newer (never silently overwrite when existing is newer or mtime is unknown).
  const normSourceMtime = normalizeMtimeMs(sourceMtimeMs);
  if (probe.mtimeMs === null || normSourceMtime === null) {
    return { action: 'skip', conflict: 'existing-unknown-mtime', reason: 'existing-newer-or-unknown' };
  }
  if (normSourceMtime <= probe.mtimeMs) {
    return { action: 'skip', conflict: 'existing-newer', reason: 'existing-newer' };
  }
  return { action: 'import', conflict: 'replace-older', reason: null };
}

function toIterable(source) {
  if (source == null) {
    throw new TypeError('source must be a File[], FileList, or iterable of descriptors');
  }
  if (typeof source[Symbol.iterator] === 'function') {
    return source;
  }
  if (typeof source.length === 'number' && Number.isSafeInteger(source.length) && source.length >= 0) {
    return {
      *[Symbol.iterator]() {
        for (let i = 0; i < source.length; i++) {
          yield source[i];
        }
      },
    };
  }
  throw new TypeError('source must be a File[], FileList, or iterable of descriptors');
}

/**
 * Dry-run planner for importing an existing native SWG profile.
 * Never reads file payloads and never writes to source or target.
 */
export function planProfileImport(source, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const signal = readOwnOption(opts, 'signal');
  checkAbort(signal);

  const limits = normalizeLimits(opts);
  const mountPoint = normalizeMountPoint(readOwnOption(opts, 'mountPoint') ?? DEFAULT_MOUNT_POINT);
  const conflictPolicy = normalizeConflictPolicy(readOwnOption(opts, 'conflictPolicy') ?? DEFAULT_CONFLICT_POLICY);
  const targetFs = readOwnOption(opts, 'targetFs') ?? null;
  const existingMap = normalizeExistingMap(readOwnOption(opts, 'existing'));
  const stripTopDirectory = readOwnOption(opts, 'stripTopDirectory') === true;
  const sourcePrefixParts = normalizePrefixSegments(readOwnOption(opts, 'sourcePrefix'));

  const iterable = toIterable(source);
  const toImport = [];
  const skipped = [];
  const rejected = [];
  const seenPaths = new Set();
  let totalBytes = 0;
  let scanned = 0;

  for (const entry of iterable) {
    checkAbort(signal);
    scanned++;
    if (scanned > limits.maxScanned) {
      rejected.push(Object.freeze({
        rawPath: null,
        relativePath: null,
        reason: 'max-scanned-exceeded',
        detail: `Exceeded scan cap of ${limits.maxScanned} entries`,
        size: null,
      }));
      break;
    }

    if (!entry || typeof entry !== 'object') {
      rejected.push(Object.freeze({
        rawPath: null,
        relativePath: null,
        reason: 'invalid-entry',
        detail: 'Entry must be a File or descriptor object',
        size: null,
      }));
      continue;
    }

    const rawPath = extractRawPath(entry);
    const safeRawPath = truncateRawPath(rawPath, limits.maxPathLength);

    if (isFlaggedSymlink(entry)) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: null,
        reason: 'symlink',
        detail: 'Symbolic links are not allowed',
        size: null,
      }));
      continue;
    }

    if (isFlaggedDirectory(entry)) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: null,
        reason: 'directory',
        detail: 'Directory entries cannot be imported as files',
        size: null,
      }));
      continue;
    }

    const pathResult = normalizeProfilePathValidated(
      rawPath,
      mountPoint,
      limits.maxPathLength,
      limits.maxDepth,
      stripTopDirectory,
      sourcePrefixParts,
    );
    if (!pathResult.ok) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: pathResult.reason,
        detail: pathResult.detail,
        size: null,
      }));
      continue;
    }

    const dedupeKey = pathResult.relativePath.toLowerCase();
    if (seenPaths.has(dedupeKey)) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: 'duplicate-path',
        detail: `Duplicate path "${pathResult.relativePath}" in import batch`,
        size: null,
      }));
      continue;
    }
    seenPaths.add(dedupeKey);

    const rawSize = safeReadProp(entry, 'size');
    if (!Number.isSafeInteger(rawSize) || rawSize < 0) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: 'invalid-size',
        detail: 'Entry size must be a non-negative safe integer',
        size: null,
      }));
      continue;
    }
    if (rawSize > limits.maxFileBytes) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: 'file-too-large',
        detail: `File size ${rawSize} exceeds per-file limit ${limits.maxFileBytes}`,
        size: rawSize,
      }));
      continue;
    }

    const sourceMtimeMs = normalizeMtimeMs(
      safeReadProp(entry, 'lastModified') ?? safeReadProp(entry, 'mtimeMs') ?? safeReadProp(entry, 'mtime'),
    );

    const probe = probeExisting(pathResult.targetPath, pathResult.relativePath, mountPoint, targetFs, existingMap);
    const conflict = evaluateConflict(conflictPolicy, sourceMtimeMs, probe);
    if (conflict.action === 'skip') {
      skipped.push(Object.freeze({
        rawPath,
        relativePath: pathResult.relativePath,
        targetPath: pathResult.targetPath,
        size: rawSize,
        mtimeMs: sourceMtimeMs,
        reason: conflict.reason,
        existingSize: probe.size,
        existingMtimeMs: probe.mtimeMs,
      }));
      continue;
    }

    if (toImport.length >= limits.maxFiles) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: 'max-files-exceeded',
        detail: `Exceeded max file count cap of ${limits.maxFiles}`,
        size: rawSize,
      }));
      continue;
    }

    if (totalBytes + rawSize > limits.maxTotalBytes) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathResult.relativePath,
        reason: 'total-bytes-exceeded',
        detail: `Adding ${rawSize} bytes exceeds total limit ${limits.maxTotalBytes}`,
        size: rawSize,
      }));
      continue;
    }

    totalBytes += rawSize;
    toImport.push(Object.freeze({
      source: entry,
      rawPath,
      relativePath: pathResult.relativePath,
      targetPath: pathResult.targetPath,
      size: rawSize,
      mtimeMs: sourceMtimeMs,
      category: pathResult.category,
      conflict: conflict.conflict,
      existingSize: probe.size,
      existingMtimeMs: probe.mtimeMs,
    }));
  }

  return Object.freeze({
    toImport,
    skipped,
    rejected,
    totalBytes,
    conflictPolicy,
    mountPoint,
    limits,
  });
}

function isPlanObject(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(readOwnOption(value, 'toImport')) &&
    Array.isArray(readOwnOption(value, 'skipped')) &&
    Array.isArray(readOwnOption(value, 'rejected')) &&
    typeof readOwnOption(value, 'totalBytes') === 'number',
  );
}

function parentDirectory(absPath) {
  const idx = absPath.lastIndexOf('/');
  return idx > 0 ? absPath.slice(0, idx) : '/';
}

function ensureDirectory(targetFs, dirPath, mountPoint, createdDirs) {
  if (createdDirs.has(dirPath)) return;
  if (dirPath !== mountPoint && !dirPath.startsWith(mountPoint + '/')) {
    throw new RangeError(`Directory "${dirPath}" escaped mountPoint "${mountPoint}"`);
  }

  if (typeof targetFs.mkdir !== 'function') {
    if (typeof targetFs.mkdirTree === 'function') {
      targetFs.mkdirTree(dirPath);
      createdDirs.add(dirPath);
      return;
    }
    throw new TypeError('targetFs must implement mkdir() or mkdirTree()');
  }

  const parts = dirPath.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current += '/' + part;
    if (createdDirs.has(current)) continue;
    try {
      targetFs.mkdir(current);
    } catch (error) {
      if (!isAlreadyExistsError(error)) {
        throw error;
      }
      if (typeof targetFs.stat === 'function') {
        const st = targetFs.stat(current);
        if (st && typeof targetFs.isDir === 'function' && st.mode !== undefined && !targetFs.isDir(st.mode)) {
          const notDir = new Error(`Path "${current}" exists and is not a directory`);
          notDir.code = 'ENOTDIR';
          throw notDir;
        }
      }
    }
    createdDirs.add(current);
  }
}

function makeSizeLimitError(reason, detail, size) {
  const err = new RangeError(detail);
  err.code = reason;
  err.size = size;
  return err;
}

function checkByteBudget(byteLength, maxFileBytes, remainingBytes, label = 'Actual payload') {
  if (byteLength > maxFileBytes) {
    throw makeSizeLimitError(
      'file-too-large',
      `${label} ${byteLength} exceeds per-file limit ${maxFileBytes}`,
      byteLength,
    );
  }
  if (byteLength > remainingBytes) {
    throw makeSizeLimitError(
      'total-bytes-exceeded',
      `${label} ${byteLength} exceeds remaining total limit ${remainingBytes}`,
      byteLength,
    );
  }
}

function getUndetachedByteLength(input) {
  try {
    if (ArrayBuffer.isView(input)) {
      if (input.buffer && input.buffer.detached) return null;
      return Number.isSafeInteger(input.byteLength) && input.byteLength >= 0 ? input.byteLength : null;
    }
    const abLen = getArrayBufferByteLength(input);
    if (abLen >= 0) {
      if (input.detached) return null;
      return Number.isSafeInteger(abLen) ? abLen : null;
    }
    const sabLen = getSharedArrayBufferByteLength(input);
    if (sabLen >= 0) {
      return Number.isSafeInteger(sabLen) ? sabLen : null;
    }
  } catch {
    return null;
  }
  return null;
}

function checkStringUtf8Budget(str, maxFileBytes, remainingBytes) {
  const len = str.length;
  if (len > maxFileBytes) {
    throw makeSizeLimitError('file-too-large', `Actual payload exceeds per-file limit ${maxFileBytes}`, len);
  }
  if (len > remainingBytes) {
    throw makeSizeLimitError('total-bytes-exceeded', `Actual payload exceeds remaining total limit ${remainingBytes}`, len);
  }
  const maxAllowed = Math.min(maxFileBytes, remainingBytes);
  if (len * 3 <= maxAllowed) return;
  let byteCount = 0;
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      byteCount += 1;
    } else if (code < 0x800) {
      byteCount += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        byteCount += 4;
        i++;
      } else {
        byteCount += 3;
      }
    } else {
      byteCount += 3;
    }
    if (byteCount > maxAllowed) {
      checkByteBudget(byteCount, maxFileBytes, remainingBytes, 'Actual payload');
    }
  }
}

async function readEntryBytes(entry, signal, maxFileBytes, remainingBytes) {
  checkAbort(signal);
  const src = entry.source;
  if (!src || typeof src !== 'object') {
    throw new TypeError('Plan entry is missing source descriptor');
  }
  const arrayBufferFn = src.arrayBuffer;
  if (typeof arrayBufferFn === 'function') {
    const declaredSize = safeReadProp(src, 'size');
    if (Number.isSafeInteger(declaredSize) && declaredSize >= 0) {
      checkByteBudget(declaredSize, maxFileBytes, remainingBytes, 'Declared payload');
    }
    const ab = await awaitWithAbort(arrayBufferFn.call(src), signal);
    const actualLen = getUndetachedByteLength(ab);
    if (actualLen !== null) {
      checkByteBudget(actualLen, maxFileBytes, remainingBytes, 'Actual payload');
    }
    return copyToOwnedArrayBuffer(ab);
  }
  const getBytesFn = src.getBytes;
  if (typeof getBytesFn === 'function') {
    const declaredSize = safeReadProp(src, 'size');
    if (Number.isSafeInteger(declaredSize) && declaredSize >= 0) {
      checkByteBudget(declaredSize, maxFileBytes, remainingBytes, 'Declared payload');
    }
    const raw = await awaitWithAbort(getBytesFn.call(src), signal);
    const actualLen = getUndetachedByteLength(raw);
    if (actualLen !== null) {
      checkByteBudget(actualLen, maxFileBytes, remainingBytes, 'Actual payload');
    }
    return copyToOwnedArrayBuffer(raw);
  }
  const rawBytes = src.bytes;
  const payload = rawBytes !== undefined ? rawBytes : src.data;
  if (payload !== undefined) {
    if (typeof payload === 'string') {
      checkStringUtf8Budget(payload, maxFileBytes, remainingBytes);
      const encoded = TEXT_ENCODER.encode(payload);
      checkByteBudget(encoded.byteLength, maxFileBytes, remainingBytes, 'Actual payload');
      return encoded;
    }
    const rawLen = getUndetachedByteLength(payload);
    if (rawLen !== null) {
      checkByteBudget(rawLen, maxFileBytes, remainingBytes, 'Actual payload');
    }
    return copyToOwnedArrayBuffer(payload);
  }
  throw new TypeError('Unsupported profile entry source (expected File/Blob or bytes/data)');
}

/**
 * Apply an import plan (or raw File[] / FileList / descriptor iterable) into targetFs.
 * Matches Emscripten MEMFS / SWGUSERFS ({ mkdir, writeFile, stat?, analyzePath?, onFileWritten?, flush? }).
 * Isolates per-file read/write/hook errors cleanly while honoring AbortSignal and byte caps.
 */
export async function applyProfileImport(planOrSource, targetFs, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const signal = readOwnOption(opts, 'signal');
  checkAbort(signal);

  if (!targetFs || typeof targetFs !== 'object' || typeof targetFs.writeFile !== 'function') {
    throw new TypeError('targetFs must be an object implementing writeFile()');
  }

  const plan = isPlanObject(planOrSource)
    ? planOrSource
    : planProfileImport(planOrSource, { ...opts, targetFs });

  const callerLimits = normalizeLimits(opts);
  const planLimits = readOwnOption(plan, 'limits');
  const limits = planLimits && typeof planLimits === 'object'
    ? (() => {
        const p = normalizeLimits({ ...opts, ...planLimits });
        return Object.freeze({
          maxFiles: Math.min(p.maxFiles, callerLimits.maxFiles),
          maxFileBytes: Math.min(p.maxFileBytes, callerLimits.maxFileBytes),
          maxTotalBytes: Math.min(p.maxTotalBytes, callerLimits.maxTotalBytes),
          maxPathLength: Math.min(p.maxPathLength, callerLimits.maxPathLength),
          maxDepth: Math.min(p.maxDepth, callerLimits.maxDepth),
          maxScanned: Math.min(p.maxScanned, callerLimits.maxScanned),
        });
      })()
    : callerLimits;
  const rawCallerMount = readOwnOption(opts, 'mountPoint');
  const rawPlanMount = readOwnOption(plan, 'mountPoint');
  const hasCallerMount = rawCallerMount !== undefined;
  const hasPlanMount = rawPlanMount !== undefined;
  const callerMount = hasCallerMount ? normalizeMountPoint(rawCallerMount) : null;
  const planMount = hasPlanMount ? normalizeMountPoint(rawPlanMount) : null;
  if (hasCallerMount && hasPlanMount && planMount !== callerMount) {
    throw new RangeError(
      `Plan mountPoint "${planMount}" does not match caller mountPoint "${callerMount}"`,
    );
  }
  const mountPoint = callerMount ?? planMount ?? DEFAULT_MOUNT_POINT;

  const rawCallerPolicy = readOwnOption(opts, 'conflictPolicy');
  const rawPlanPolicy = readOwnOption(plan, 'conflictPolicy');
  const hasCallerPolicy = rawCallerPolicy !== undefined;
  const hasPlanPolicy = rawPlanPolicy !== undefined;
  const callerPolicy = hasCallerPolicy ? normalizeConflictPolicy(rawCallerPolicy) : null;
  const planPolicy = hasPlanPolicy ? normalizeConflictPolicy(rawPlanPolicy) : null;
  const conflictPolicy = hasCallerPolicy && hasPlanPolicy
    ? (CONFLICT_POLICY_STRICTNESS[planPolicy] > CONFLICT_POLICY_STRICTNESS[callerPolicy] ? planPolicy : callerPolicy)
    : (callerPolicy ?? planPolicy ?? DEFAULT_CONFLICT_POLICY);
  const onFileWritten = readOwnOption(opts, 'onFileWritten');
  if (onFileWritten !== undefined && typeof onFileWritten !== 'function') {
    throw new TypeError('onFileWritten must be a function');
  }
  const notifyTargetFs = readOwnOption(opts, 'notifyTargetFs') !== false;
  const preserveMtime = readOwnOption(opts, 'preserveMtime') !== false;
  const flushOpt = readOwnOption(opts, 'flush');
  const shouldFlush = flushOpt !== false;

  const imported = [];
  const skipped = [];
  const skippedLimit = Math.min(plan.skipped.length, limits.maxScanned);
  for (let i = 0; i < skippedLimit; i++) {
    const s = plan.skipped[i];
    const sRawPath = s && typeof s === 'object' ? safeReadProp(s, 'rawPath') : undefined;
    if (typeof sRawPath === 'string' && sRawPath.length > limits.maxPathLength) {
      skipped.push(Object.freeze({ ...s, rawPath: truncateRawPath(sRawPath, limits.maxPathLength) }));
    } else {
      skipped.push(s);
    }
  }
  const rejected = [];
  const rejectedLimit = Math.min(plan.rejected.length, limits.maxScanned);
  for (let i = 0; i < rejectedLimit; i++) {
    const r = plan.rejected[i];
    const rRawPath = r && typeof r === 'object' ? safeReadProp(r, 'rawPath') : undefined;
    if (typeof rRawPath === 'string' && rRawPath.length > limits.maxPathLength) {
      rejected.push(Object.freeze({ ...r, rawPath: truncateRawPath(rRawPath, limits.maxPathLength) }));
    } else {
      rejected.push(r);
    }
  }
  if (plan.skipped.length > skippedLimit) {
    rejected.push(Object.freeze({
      rawPath: null,
      relativePath: null,
      reason: 'max-scanned-exceeded',
      detail: `Truncated plan.skipped at scan cap of ${limits.maxScanned} entries`,
      size: null,
    }));
  }
  if (plan.rejected.length > rejectedLimit) {
    rejected.push(Object.freeze({
      rawPath: null,
      relativePath: null,
      reason: 'max-scanned-exceeded',
      detail: `Truncated plan.rejected at scan cap of ${limits.maxScanned} entries`,
      size: null,
    }));
  }
  const failed = [];
  const createdDirs = new Set();
  const seenTargets = new Set();
  let writtenBytes = 0;
  let scanned = 0;

  for (const entry of plan.toImport) {
    checkAbort(signal);
    scanned++;
    if (scanned > limits.maxScanned) {
      rejected.push(Object.freeze({
        rawPath: null,
        relativePath: null,
        reason: 'max-scanned-exceeded',
        detail: `Exceeded scan cap of ${limits.maxScanned} entries`,
        size: null,
      }));
      break;
    }

    if (!entry || typeof entry !== 'object') {
      rejected.push(Object.freeze({
        rawPath: null,
        relativePath: null,
        reason: 'invalid-entry',
        detail: 'Plan entry must be an object',
        size: null,
      }));
      continue;
    }

    const entryRawPath = safeReadProp(entry, 'rawPath');
    const entryRelativePath = safeReadProp(entry, 'relativePath');
    const entryTargetPath = safeReadProp(entry, 'targetPath');
    const entrySize = safeReadProp(entry, 'size');
    const entryMtimeMs = normalizeMtimeMs(safeReadProp(entry, 'mtimeMs'));
    const entryConflict = safeReadProp(entry, 'conflict');
    const safeRawPath = truncateRawPath(entryRawPath, limits.maxPathLength);

    // Re-validate entry target confinement in case a caller constructed a custom plan.
    const pathCheck = normalizeProfilePathValidated(
      entryRelativePath,
      mountPoint,
      limits.maxPathLength,
      limits.maxDepth,
      false,
      EMPTY_PREFIX_PARTS,
    );
    if (!pathCheck.ok || pathCheck.targetPath !== entryTargetPath) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: truncateRawPath(entryRelativePath, limits.maxPathLength),
        reason: pathCheck.ok ? 'path-confinement' : pathCheck.reason,
        detail: pathCheck.ok ? 'Plan targetPath does not match normalized relativePath' : pathCheck.detail,
        size: entrySize ?? null,
      }));
      continue;
    }

    const dedupeKey = pathCheck.relativePath.toLowerCase();
    if (seenTargets.has(dedupeKey)) {
      skipped.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        targetPath: pathCheck.targetPath,
        size: entrySize ?? null,
        mtimeMs: entryMtimeMs ?? null,
        reason: 'duplicate-path',
        existingSize: null,
        existingMtimeMs: null,
      }));
      continue;
    }
    if (imported.length >= limits.maxFiles) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        reason: 'max-files-exceeded',
        detail: `Import count exceeds maxFiles limit ${limits.maxFiles}`,
        size: entrySize ?? null,
      }));
      continue;
    }

    if (Number.isSafeInteger(entrySize) && entrySize >= 0) {
      if (entrySize > limits.maxFileBytes) {
        rejected.push(Object.freeze({
          rawPath: safeRawPath,
          relativePath: pathCheck.relativePath,
          reason: 'file-too-large',
          detail: `Declared payload ${entrySize} exceeds per-file limit ${limits.maxFileBytes}`,
          size: entrySize,
        }));
        continue;
      }
      if (writtenBytes + entrySize > limits.maxTotalBytes) {
        rejected.push(Object.freeze({
          rawPath: safeRawPath,
          relativePath: pathCheck.relativePath,
          reason: 'total-bytes-exceeded',
          detail: `Declared payload ${entrySize} exceeds total limit ${limits.maxTotalBytes}`,
          size: entrySize,
        }));
        continue;
      }
    }

    // Re-check conflict immediately prior to writing to prevent TOCTOU clobbers.
    if (conflictPolicy !== 'overwrite') {
      const probe = probeExisting(pathCheck.targetPath, pathCheck.relativePath, mountPoint, targetFs, null);
      const conflict = evaluateConflict(conflictPolicy, entryMtimeMs ?? null, probe);
      if (conflict.action === 'skip') {
        skipped.push(Object.freeze({
          rawPath: safeRawPath,
          relativePath: pathCheck.relativePath,
          targetPath: pathCheck.targetPath,
          size: entrySize ?? null,
          mtimeMs: entryMtimeMs ?? null,
          reason: conflict.reason,
          existingSize: probe.size,
          existingMtimeMs: probe.mtimeMs,
        }));
        continue;
      }
    }

    const remainingBytes = limits.maxTotalBytes - writtenBytes;
    let bytes;
    try {
      bytes = await readEntryBytes(entry, signal, limits.maxFileBytes, remainingBytes);
    } catch (error) {
      if (signal?.aborted) throw createAbortError(signal);
      const errorCode = error && typeof error === 'object' ? safeReadProp(error, 'code') : undefined;
      if (errorCode === 'file-too-large' || errorCode === 'total-bytes-exceeded') {
        const errorSize = safeReadProp(error, 'size');
        rejected.push(Object.freeze({
          rawPath: safeRawPath,
          relativePath: pathCheck.relativePath,
          reason: errorCode,
          detail: safeErrorMessage(error, 'Payload exceeds size limit'),
          size: Number.isSafeInteger(errorSize) ? errorSize : null,
        }));
        continue;
      }
      failed.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        targetPath: pathCheck.targetPath,
        stage: 'read',
        error: safeErrorMessage(error, 'Read failed'),
      }));
      continue;
    }

    const byteLength = bytes.byteLength;
    if (byteLength > limits.maxFileBytes) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        reason: 'file-too-large',
        detail: `Actual payload ${byteLength} exceeds per-file limit ${limits.maxFileBytes}`,
        size: byteLength,
      }));
      continue;
    }

    if (writtenBytes + byteLength > limits.maxTotalBytes) {
      rejected.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        reason: 'total-bytes-exceeded',
        detail: `Actual payload ${byteLength} exceeds total limit ${limits.maxTotalBytes}`,
        size: byteLength,
      }));
      continue;
    }

    // Re-check conflict immediately after async read to close the TOCTOU window.
    if (conflictPolicy !== 'overwrite') {
      const postReadProbe = probeExisting(pathCheck.targetPath, pathCheck.relativePath, mountPoint, targetFs, null);
      const postReadConflict = evaluateConflict(conflictPolicy, entryMtimeMs ?? null, postReadProbe);
      if (postReadConflict.action === 'skip') {
        skipped.push(Object.freeze({
          rawPath: safeRawPath,
          relativePath: pathCheck.relativePath,
          targetPath: pathCheck.targetPath,
          size: byteLength,
          mtimeMs: entryMtimeMs ?? null,
          reason: postReadConflict.reason,
          existingSize: postReadProbe.size,
          existingMtimeMs: postReadProbe.mtimeMs,
        }));
        continue;
      }
    }

    const dir = parentDirectory(pathCheck.targetPath);
    const hasTargetHook = notifyTargetFs && typeof targetFs.onFileWritten === 'function';
    // Pre-slice separate owned copies before writeFile / hooks so detachment in one cannot corrupt another.
    const targetHookBytes = hasTargetHook ? bytes.slice() : null;
    const optionHookBytes = onFileWritten ? bytes.slice() : null;

    try {
      ensureDirectory(targetFs, dir, mountPoint, createdDirs);
      targetFs.writeFile(pathCheck.targetPath, bytes);
    } catch (error) {
      failed.push(Object.freeze({
        rawPath: safeRawPath,
        relativePath: pathCheck.relativePath,
        targetPath: pathCheck.targetPath,
        stage: 'write',
        error: safeErrorMessage(error, 'Write failed'),
      }));
      continue;
    }

    if (preserveMtime && entryMtimeMs != null && typeof targetFs.utime === 'function') {
      try {
        targetFs.utime(pathCheck.targetPath, entryMtimeMs, entryMtimeMs);
      } catch {
        // Best-effort mtime preservation.
      }
    }

    let hookError = null;
    if (hasTargetHook) {
      try {
        targetFs.onFileWritten(pathCheck.targetPath, targetHookBytes);
      } catch (error) {
        hookError = safeErrorMessage(error, 'Hook failed');
      }
    }
    if (onFileWritten) {
      try {
        onFileWritten(pathCheck.targetPath, optionHookBytes, entry);
      } catch (error) {
        const msg = safeErrorMessage(error, 'Hook failed');
        hookError = hookError ? `${hookError}; ${msg}` : msg;
      }
    }

    seenTargets.add(dedupeKey);
    writtenBytes += byteLength;
    imported.push(Object.freeze({
      rawPath: safeRawPath,
      relativePath: pathCheck.relativePath,
      targetPath: pathCheck.targetPath,
      bytes: byteLength,
      mtimeMs: entryMtimeMs ?? null,
      category: pathCheck.category,
      conflict: entryConflict ?? 'none',
      hookError,
    }));
  }

  checkAbort(signal);

  let flushed = false;
  let flushError = null;
  if (shouldFlush && imported.length > 0) {
    const flushFn = typeof flushOpt === 'function'
      ? flushOpt
      : (typeof targetFs.flush === 'function' ? () => targetFs.flush() : null);
    if (flushFn) {
      checkAbort(signal);
      try {
        await awaitWithAbort(flushFn(), signal);
        flushed = true;
      } catch (error) {
        if (signal?.aborted) throw createAbortError(signal);
        flushError = safeErrorMessage(error, 'Flush failed');
      }
      checkAbort(signal);
    }
  }

  return Object.freeze({
    imported,
    skipped,
    rejected,
    failed,
    writtenBytes,
    flushed,
    flushError,
  });
}
