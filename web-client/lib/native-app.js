// Native client route: serves the SwgClient WebAssembly build at /native/ and
// streams the selected game installation to it.
//
// Files come from two operator-chosen places, never from a client-supplied path:
//   - the app directory (SWG_NATIVE_APP): the Emscripten .mjs/.js/.wasm files,
//     allow-listed by a one-level scan when the gateway starts, plus the
//     archive pin list indices.json (never served);
//   - the game folder GameFiles has selected: a fixed list of loose cfg names,
//     and the archives that the player's own settings files name.
// An optional JAFFM Outpost profile is a small, approved in-memory value.
//
// Archive protocol (matches the native OsFile replacement): GET
// /native/archive/manifest returns {version:1, edition, files:[{name,id,bytes,priority}]}
// with random opaque ids; GET /native/archive/<id> with exactly one explicit
// Range bytes=a-b of at most 512 KiB returns 206. Both require the header
// X-SWG-Archive: range-v1. A changed or replaced file never yields a partial
// success: each read checks the file identity before and after.
import { parseRelayAllowList, relayPolicy } from './udp-relay.js';
import { validHost, validPort } from '../public/endpoint.js';
import { decodeEffects, supportsSettings } from '../public/outpost/adapters/index.mjs';
import { typographyArgs, validatePainting } from '../public/outpost/model.mjs';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync,
  realpathSync, writeFileSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseUniqueJson } from './unique-json.js';
import { createArchiveHandlePool } from './native-archive-handles.js';
import { normalizeArchiveRelPath, validateArchiveMagic } from './native-archives.js';
import { CLASSIC_CONFIGS, STOCK_CONFIGS } from './classic-files.js';
import { LOOSE_NAME, SERVER_TABLE, folderNames, looseFiles, playerArchives, playerSettings } from './player-archives.js';
import { discoverCfgIncludes, sameRealPath } from './native-cfg-includes.js';
import { FIXED_LOOSE_SIZES } from './native-loose.js';
import { historicalFiles } from './native-historical.js';
import { createPerfLog, readJsonBody } from './native-perf-log.js';
import { importsSharedMemory64, WIDTH_PREFIX } from './native-width.js';

export const STOCK_CFG_NAMES = STOCK_CONFIGS;
export const CFG_NAMES = CLASSIC_CONFIGS;
export const NATIVE_ARGS = ['--'];
export const MAX_RANGE = 524288;
const MAX_CFG = 1024 * 1024;
const MAX_HEAD = 16 * 1024 * 1024;
const MAX_INDEX = 8 * 1024 * 1024;
const MAX_MOD_SETTINGS = 4096;
// Up to 15 length-bounded records (at most 128 bytes each in decimal JSON).
const MAX_EXTENDED_SETTINGS = 12288;
const MAX_MOD_PROFILE = 245760;
const PROFILE_CAPABILITY = 'web.profile/1';
// Older launchers must never acknowledge a profile while ignoring a new effect.
const VITALS_PROFILE = 'web.profile.vitals/1';
const ADAPTER_PROFILE = 'web.profile.adapters/1';
const INT_MAX = 2147483647;
const PREFIX = '/native/';
const ARCHIVE = '/native/archive/';
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const REPO_ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
const NOTICE_FILES = new Set(['THIRD-PARTY-NOTICES.txt', 'COPYING.LGPLv2.1']);
const OWN = new Map([
  ['native-audio-zones.mjs', ['native/audio-zones.mjs', 'text/javascript']],
  ['native-boot.mjs', ['native/boot.mjs', 'text/javascript']],
  ['native-stock.mjs', ['native/stock.mjs', 'text/javascript']],
  ['native-frustum-hiz-cull.mjs', ['native/frustum-hiz-cull.mjs', 'text/javascript']],
  ['native-haptics.mjs', ['native/haptics.mjs', 'text/javascript']],
  ['native-opfs-import.mjs', ['native/opfs-import.mjs', 'text/javascript']],
  ['native-perf.mjs', ['native/perf.mjs', 'text/javascript']],
  ['native-profile-import.mjs', ['native/profile-import.mjs', 'text/javascript']],
  ['native-render-graph-slots.mjs', ['native/render-graph-slots.mjs', 'text/javascript']],
  ['native-render-graph-v3.mjs', ['native/render-graph-v3.mjs', 'text/javascript']],
  ['native-render-graph-v4.mjs', ['native/render-graph-v4.mjs', 'text/javascript']],
  ['native-screenshots.mjs', ['native/screenshots.mjs', 'text/javascript']],
  ['native-user-files.mjs', ['native/user-files.mjs', 'text/javascript']],
  ['native.css', ['native/native.css', 'text/css']],
  ['multi.html', ['native/multi.html', 'text/html; charset=utf-8']],
  ['native-multi-host.mjs', ['native/multi-host.mjs', 'text/javascript']],
  ['native-multi.css', ['native/multi.css', 'text/css']],
  ['native-shared-gl.mjs', ['native/shared-gl.mjs', 'text/javascript']],
  ['native-shared-gl-pool.mjs', ['native/shared-gl-pool.mjs', 'text/javascript']],
  ['native-shared-gl-state.mjs', ['native/shared-gl-state.mjs', 'text/javascript']],
  ['native-shared-gl-storage.mjs', ['native/shared-gl-storage.mjs', 'text/javascript']],
]);
// Reserve every route in OWN even while the host is disabled. App-directory
// lookalikes cannot shadow these assets or qualify as native entry modules.
const MULTI_ROUTES = new Set([
  'multi.html', 'native-multi-host.mjs', 'native-multi.css', 'native-shared-gl.mjs',
  'native-shared-gl-pool.mjs', 'native-shared-gl-state.mjs', 'native-shared-gl-storage.mjs',
]);
const APP_TYPES = { mjs: 'text/javascript', js: 'text/javascript', wasm: 'application/wasm' };
const SAFE_ENTRY = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(?:mjs|js)$/;
const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const hash = b => createHash('sha256').update(b).digest('hex');
const EMPTY_BUFFER = Buffer.alloc(0);
const ARCHIVE_ID_RE = /^[0-9a-f]{32}$/;
const ARCHIVE_SLAB_MIN = 16 * 1024;
const ARCHIVE_SLAB_POOL_MAX = 16;
const rangeOut = [0, 0];

function parseArchiveRangeInto(s, out) {
  if (typeof s !== 'string') return false;
  const len = s.length;
  if (len < 9 || len > 27) return false;
  if (s.charCodeAt(0) !== 98 || s.charCodeAt(1) !== 121 || s.charCodeAt(2) !== 116 ||
      s.charCodeAt(3) !== 101 || s.charCodeAt(4) !== 115 || s.charCodeAt(5) !== 61) return false;
  let i = 6;
  let a = 0;
  let digits = 0;
  while (i < len) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) break;
    if (++digits > 10) return false;
    a = a * 10 + d;
    i++;
  }
  if (digits === 0 || i >= len || s.charCodeAt(i) !== 45) return false;
  i++;
  let b = 0;
  digits = 0;
  while (i < len) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (++digits > 10) return false;
    b = b * 10 + d;
    i++;
  }
  if (digits === 0) return false;
  out[0] = a;
  out[1] = b;
  return true;
}

export function hasDuplicateHost(req) {
  const raw = req.rawHeaders;
  if (!Array.isArray(raw)) return false;
  let seen = 0;
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i];
    if (typeof name === 'string' && name.length === 4 &&
        (name === 'Host' || name === 'host' || name.toLowerCase() === 'host') && ++seen > 1) return true;
  }
  return false;
}

export function hasDuplicateHeader(req, target) {
  const raw = req.rawHeaders;
  if (!Array.isArray(raw) || typeof target !== 'string') return false;
  const lower = target.toLowerCase();
  const len = lower.length;
  let seen = 0;
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i];
    if (typeof name === 'string' && name.length === len &&
        (name === lower || name.toLowerCase() === lower) && ++seen > 1) return true;
  }
  return false;
}

// Single-pass duplicate header scan: bit 1 = duplicate Host, bit 2 = duplicate Range/X-SWG-Boot/X-SWG-Archive.
function scanDuplicateHeaders(req) {
  const raw = req.rawHeaders;
  if (!Array.isArray(raw)) return 0;
  let host = 0, boot = 0, archive = 0, range = 0, flags = 0;
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i];
    if (typeof name !== 'string') continue;
    const len = name.length;
    if (len === 4) {
      if ((name === 'Host' || name === 'host' || name.toLowerCase() === 'host') && ++host > 1) {
        flags |= 1;
        if (flags === 3) return 3;
      }
    } else if (len === 5) {
      if ((name === 'Range' || name === 'range' || name.toLowerCase() === 'range') && ++range > 1) {
        flags |= 2;
        if (flags === 3) return 3;
      }
    } else if (len === 10) {
      if ((name === 'X-SWG-Boot' || name === 'x-swg-boot' || name.toLowerCase() === 'x-swg-boot') && ++boot > 1) {
        flags |= 2;
        if (flags === 3) return 3;
      }
    } else if (len === 13) {
      if ((name === 'X-SWG-Archive' || name === 'x-swg-archive' || name.toLowerCase() === 'x-swg-archive') && ++archive > 1) {
        flags |= 2;
        if (flags === 3) return 3;
      }
    }
  }
  return flags;
}

export async function readConfinedFile(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0')) {
    throw Error('static asset outside allowed root');
  }
  const base = await realpath(baseDir);
  const target = resolve(base, relPath);
  const relTarget = relative(base, target);
  if (!relTarget || relTarget.startsWith('..') || isAbsolute(relTarget)) {
    throw Error('static asset outside allowed root');
  }
  const info = await lstat(target, { bigint: true });
  if (!info.isFile()) throw Error('static asset is not a regular file');
  if (info.nlink !== 1n) throw Error('static asset is hard-linked');
  if (info.size > BigInt(MAX_HEAD)) throw Error('static asset exceeds size limit');
  const real = await realpath(target);
  const relReal = relative(base, real);
  if (!relReal || relReal.startsWith('..') || isAbsolute(relReal) || !sameRealPath(target, real)) {
    throw Error('static asset resolves outside allowed root');
  }
  const stamp = identity(info);
  const bytes = Number(info.size);
  const file = await open(target, OPEN_READ);
  try {
    const before = await file.stat({ bigint: true });
    check(before.nlink === 1n && identity(before) === stamp);
    const data = Buffer.allocUnsafe(bytes);
    for (let n = 0; n < bytes;) {
      const { bytesRead } = await file.read(data, n, bytes - n, n);
      check(bytesRead > 0); n += bytesRead;
    }
    const [afterFd, afterPath] = await Promise.allSettled([file.stat({ bigint: true }), lstat(target, { bigint: true })]);
    check(afterFd.status === 'fulfilled' && afterPath.status === 'fulfilled' &&
      afterFd.value.nlink === 1n && afterPath.value.nlink === 1n &&
      identity(afterFd.value) === stamp && identity(afterPath.value) === stamp);
    return data;
  } finally { await file.close(); }
}

// The client's own files (SwgClient.mjs/.wasm, workers) may be kept by the browser
// but must be revalidated on every start. 'no-cache' plus a strong ETag of the file's bytes lets
// an unchanged build answer 304, so Chrome serves the cached .wasm and reuses its compiled code;
// a new build has new bytes, a new tag and is always fetched. The tag is computed once per file
// identity (device, inode, size, mtime) from the same open handle the response streams.
const APP_TAGS = new Map();
const APP_TAG_INFLIGHT = new Map();
const APP_TAG_LIMIT = 64;
const APP_TAG_CHUNK = 1 << 20;
export async function appEntityTag(handle, stamp, size, shouldCancel) {
  if (!Number.isSafeInteger(size) || size < 0) throw Error('invalid app file size');
  for (;;) {
    const hit = APP_TAGS.get(stamp);
    if (hit && hit.size === size) {
      APP_TAGS.delete(stamp);
      APP_TAGS.set(stamp, hit);
      return hit.tag;
    }
    const pending = APP_TAG_INFLIGHT.get(stamp);
    if (!pending || pending.size !== size) break;
    try { return await pending.work; }
    catch { /* leader failed; retry against cache, next leader, or own handle */ }
  }
  let done = false;
  let entry;
  const work = (async () => {
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(Math.min(APP_TAG_CHUNK, Math.max(1, size)));
      for (let at = 0; at < size;) {
        if (shouldCancel?.()) throw Error('app tag cancelled');
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - at), at);
        if (!(bytesRead > 0)) throw Error('app file shrank while hashing');
        hash.update(buffer.subarray(0, bytesRead));
        at += bytesRead;
      }
      if (shouldCancel?.()) throw Error('app tag cancelled');
      const after = await handle.stat({ bigint: true });
      if (identity(after) !== stamp || BigInt(size) !== after.size) throw Error('app file changed while hashing');
      const tag = '"' + hash.digest('base64url') + '"';
      APP_TAGS.delete(stamp);
      if (APP_TAGS.size >= APP_TAG_LIMIT) APP_TAGS.delete(APP_TAGS.keys().next().value);
      APP_TAGS.set(stamp, { tag, size });
      return tag;
    } finally {
      done = true;
      if (APP_TAG_INFLIGHT.get(stamp) === entry) APP_TAG_INFLIGHT.delete(stamp);
    }
  })();
  entry = { work, size };
  if (!done && !APP_TAG_INFLIGHT.has(stamp)) APP_TAG_INFLIGHT.set(stamp, entry);
  return await work;
}
// RFC 9110 If-None-Match: '*' or a list of (weak or strong) tags; weak comparison applies.
export function matchesEntityTag(header, tag) {
  if (typeof header !== 'string' || header.length > 4096) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some(part => part.trim().replace(/^W\//, '') === tag);
}

export function nativeHeaders(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw RangeError('Invalid native header port.');
  const local = '127.0.0.1:' + port;
  return {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
      `connect-src 'self' ws://${local} wss://${local}; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; ` +
      "frame-ancestors 'none'; object-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'private, no-store',
  };
}

const PIN_NAME = /^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/;

// Pin rows as published with the native archive adapter (indices.json).
export function parsePins(text) {
  return validatePins(JSON.parse(text));
}

function validatePins(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 512) throw Error('invalid archive pins');
  const names = new Set();
  for (const row of rows) {
    const ok = row && typeof row === 'object' && !Array.isArray(row) && typeof row.name === 'string' &&
      PIN_NAME.test(row.name) && !row.name.includes('..') && !names.has(row.name) &&
      ['stock', 'source'].includes(row.role) &&
      (row.priority === null || (Number.isInteger(row.priority) && row.priority >= 0 && row.priority <= 99)) &&
      Number.isInteger(row.bytes) && row.bytes >= 36 && row.bytes <= INT_MAX &&
      Number.isInteger(row.head) && row.head >= 1 && row.head <= row.bytes && row.head <= MAX_HEAD &&
      (!Object.hasOwn(row, 'fileSha256') || row.fileSha256 === undefined ||
        (typeof row.fileSha256 === 'string' && /^[0-9a-f]{64}$/.test(row.fileSha256) &&
          (row.head !== row.bytes || row.fileSha256 === row.sha256))) &&
      typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256) &&
        (!Object.hasOwn(row, 'indexHash') || row.indexHash == null || (typeof row.indexHash === 'string' && /^[0-9a-f]{64}$/.test(row.indexHash)));
    if (!ok) throw Error('invalid archive pin');
    names.add(row.name);
  }
  return rows;
}

const check = ok => { if (!ok) throw Error('required local archive is unavailable or changed'); };
const identity = stat => { check(stat.isFile()); return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'); };

async function readAt({ path, stamp }, offset, bytes) {
  check(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_HEAD && Number.isSafeInteger(offset + bytes));
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
    check(identity(await lstat(path, { bigint: true })) === stamp);
  const file = await open(path, OPEN_READ);
  try {
    check(identity(await file.stat({ bigint: true })) === stamp);
    const buf = Buffer.allocUnsafe(bytes);
    for (let n = 0; n < bytes;) {
      const { bytesRead } = await file.read(buf, n, bytes - n, offset + n);
      check(bytesRead > 0); n += bytesRead;
    }
    const [afterFd, afterPath] = await Promise.allSettled([file.stat({ bigint: true }), lstat(path, { bigint: true })]);
    check(afterFd.status === 'fulfilled' && afterPath.status === 'fulfilled' &&
      identity(afterFd.value) === stamp && identity(afterPath.value) === stamp);
    return buf;
  } finally { await file.close(); }
}

// The pin list lives in the trusted native app directory and is not part of the browser's public app allowlist.
function loadPins(dir) {
  const path = join(dir, 'indices.json');
  let info;
  try { info = lstatSync(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  check(info.isFile() && info.nlink === 1n && info.size > 0n && info.size <= 524288n && sameRealPath(path, realpathSync.native(path)));
  return validatePins(parseUniqueJson(utf8Fatal.decode(readHead(path, identity(info), Number(info.size)))));
}
// An archive id names one file version for as long as that file is unchanged.
// HMAC(secret, real path, size, mtime) survives a gateway restart (with a persisted secret),
// a folder switch in another tab, and a catalog rebuild, yet reveals no path and
// cannot be guessed. A changed file gets a new id; the old id never serves the new bytes.
const randomId = () => randomBytes(16).toString('hex');
// Per-install secret for stable ids, kept outside the repo's tracked files (runtime/ is ignored).
// Created once with mode 0600; any failure falls back to per-process random ids.
function readSecretFile(file) {
  const st = lstatSync(file, { bigint: true });
  if (!st.isFile() || st.size !== 32n) return null;
  if (process.platform !== 'win32' && (st.mode & 0o077n) !== 0n) {
    console.warn('Native client: other users of this computer can read the archive id key file ' +
      '(runtime/native-archive-id.key, or SWG_NATIVE_ID_KEY). Restrict it with chmod 600.');
  }
  const fd = openSync(file, OPEN_READ);
  try {
    const fst = fstatSync(fd, { bigint: true });
    if (!fst.isFile() || fst.dev !== st.dev || fst.ino !== st.ino || fst.size !== 32n) return null;
    const buf = Buffer.allocUnsafe(32);
    let n = 0;
    while (n < 32) {
      const got = readSync(fd, buf, n, 32 - n, n);
      if (got <= 0) return null;
      n += got;
    }
    return buf;
  } finally { closeSync(fd); }
}
export function loadArchiveIdSecret(file) {
  try {
    const existing = readSecretFile(file);
    if (existing) return existing;
    console.warn('Native client: the archive id key file (runtime/native-archive-id.key, or SWG_NATIVE_ID_KEY) ' +
      'is not valid, so temporary ids are used until the next restart. Delete the file to create a new one.');
    return undefined;
  } catch (e) { if (e?.code !== 'ENOENT') return undefined; }
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const secret = randomBytes(32);
    writeFileSync(file, secret, { flag: 'wx', mode: 0o600 });
    return secret;
  } catch {
    try { return readSecretFile(file) ?? undefined; } catch { return undefined; }
  }
}
export function archiveIdMinter(secret) {
  if (secret === undefined || secret === null) return randomId;
  if (!(secret instanceof Uint8Array) || secret.length < 16) throw Error('Invalid archive id secret.');
  const key = Buffer.from(secret);
  return (path, info) => createHmac('sha256', key)
    .update(['swg-archive-id-v1', path, String(info.size), String(info.mtimeNs)].join('\0')).digest('hex').slice(0, 32);
}

const RESOLVE_BURST = 20, RESOLVE_REFILL_MS = 500, RESOLVE_TIMEOUT_MS = 3000, RESOLVE_MAX = 8, RESOLVE_MAX_IN_FLIGHT = 2;
const HOST_NAME = /^(?=.{1,253}$)(?!\d+(?:\.\d+)*\.?$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
export function validResolveName(name) {
  return typeof name === 'string' && HOST_NAME.test(name);
}

// Allow the client's own game resources under their virtual paths. The one
// supported root input has an exact name and size.
function bindPlayerFiles(files = [], lookup, mint) {
  const list = [];
  for (const { name, path } of files) {
    const fixed = FIXED_LOOSE_SIZES.get(name);
    if (fixed === undefined && (!LOOSE_NAME.test(name) || name.includes('..'))) continue;
    const info = lstatSync(path, { bigint: true }), bytes = Number(info.size), record = { path, stamp: identity(info), length: bytes };
    if (fixed !== undefined && bytes !== fixed) continue;
    let id = mint(path, info);
    if (lookup.has(id)) id = mint(path + '\0' + name, info);   // a second name for the same file
    check(!lookup.has(id));
    lookup.set(id, record);
    list.push({ name, id, bytes });
  }
  return list;
}
// In pinned mode the catalog, not the archive's spelling, defines its role.
const used = (row, edition) => row.role === 'stock' || (row.role === 'source' && edition === 'source');

// The pinned archives this edition requires that are absent from the folder (file names only, never a
// path; at most 20), so the page can tell the player which files are missing.
export function missingArchives(folder, edition, rows) {
  const missing = [];
  for (const row of rows ?? []) {
    if (!used(row, edition)) continue;
    try { lstatSync(join(folder, row.name)); }
    catch (error) { if (error?.code === 'ENOENT') missing.push(row.name); }
  }
  return missing.sort().slice(0, 20);
}
// historical = stock rows; source adds the server's rows.
// own: what the player's settings files name (playerArchives). It replaces the original and server rows: every readable
// archive is used as it is, and catalog.notes names what differs from the pins.
export function buildCatalog(folder, edition, rows, mint = randomId, own = null) {
  check(['historical', 'source'].includes(edition));
  const base = realpathSync.native(folder), lookup = new Map(), files = [], altered = [];
  for (const row of own?.rows ?? []) {
    try {
      const seen = addArchiveRow(base, row, lookup, files, mint, true);
      const pin = rows.find(r => r.name === row.name);
      if (!pin || pin.bytes !== seen.bytes || (pin.head === seen.head && pin.sha256 !== seen.sha256)) altered.push(row.name);
    } catch (cause) { cause.archive = row.name; throw cause; }
  }
  if (!own) for (const row of rows) if (used(row, edition)) addArchiveRow(base, row, lookup, files, mint);
  check(files.length);
  const playerFiles = own ? bindPlayerFiles(own.loose?.files, lookup, mint) : [];
  return { edition, files, lookup, ...(own && { launch: own.launch, notes: ownNotes(own, rows.length ? altered.sort() : []) }),
    manifest: Buffer.from(JSON.stringify({ version: 1, edition, files, ...(playerFiles.length ? { playerFiles } : {}) })) };
}

// Validate the player's own archive during the same stamped read that measures it.
function checkPlayerHeader(data, kind, bytes) {
  // A TRE listed in a TOC (6000) has its index there, not in its own header.
  const version = data.toString('latin1', 0, 8);
  if (kind === 'toc') check(validateArchiveMagic(data, kind, bytes, { validateIndexBounds: true }).ok);
  else if (version !== 'EERT6000')
    check(['EERT4000', 'EERT5000'].includes(version) && data.readUInt32LE(12) + data.readUInt32LE(20) + data.readUInt32LE(28) <= bytes);
}

// For the page: at most 20 names each. null: nothing worth saying.
function ownNotes(own, altered) {
  const few = list => list.slice(0, 20);
  const clash = [...(own.settings?.clash ?? []), ...own.clash], skipped = [...(own.settings?.skipped ?? []), ...own.skipped, ...(own.loose?.skipped ?? [])];
  const notes = { ...(altered.length && { altered: few(altered), of: altered.length }), ...(clash.length && { clash: few(clash) }),
    ...(skipped.length && { skipped: few(skipped) }), ...(!own.serverTable && { serverTable: SERVER_TABLE }), ...(own.loose?.more && { looseMore: own.loose.more }) };
  return Object.keys(notes).length ? notes : null;
}

// Player archives have a resolved path, may have a second name, and supply no trusted pins.
function addArchiveRow(base, row, lookup, files, mint, player = false) {
  check(typeof row?.name === 'string' && PIN_NAME.test(row.name) && !row.name.includes('..'));
  const norm = normalizeArchiveRelPath(row.name);
  check(norm.ok && norm.diskRelPath === row.name && norm.relPath === row.name);
  if (!player) check(Number.isInteger(row.bytes) && row.bytes >= 36 && row.bytes <= INT_MAX &&
    Number.isInteger(row.head) && row.head >= 1 && row.head <= row.bytes && row.head <= MAX_HEAD);
  const path = player ? row.path : row.path ?? join(base, row.name);
  const info = lstatSync(path, { bigint: true });
  if (player) {
    const bytes = Number(info.size), head = norm.kind === 'toc' ? bytes : 36;
    check(info.isFile() && bytes >= 36 && bytes <= INT_MAX && head <= MAX_HEAD);
    row = { name: row.name, priority: row.priority, bytes, head };
  }
  check((player || info.nlink === 1n) && Number(info.size) === row.bytes && sameRealPath(path, realpathSync.native(path)));
  const record = { path, stamp: identity(info), length: row.bytes };
  // Read only what the pin covers; the TOCs are pinned whole.
  const hasIndex = Object.hasOwn(row, 'indexHash') && Boolean(row.indexHash);
  readPinnedSync(path, record.stamp, fd => {
    const head = readExactSync(fd, row.head, 0);
    if (player) {
      checkPlayerHeader(head, norm.kind, row.bytes);
      row.sha256 = hash(head);
    } else check(hash(head) === row.sha256);
    if (hasIndex) {
      check(head.length >= 32);
      const offset = head.readUInt32LE(12), size = head.readUInt32LE(20) + head.readUInt32LE(28);
      check(offset >= 36 && size > 0 && offset + size <= row.bytes && size <= MAX_INDEX);
      check(hash(readExactSync(fd, size, offset)) === row.indexHash);
    }
  }, true, player);
  const id = mint(path, info);
  check(!lookup.has(id));
  // The head/index pins are insufficient to identify a persistent copy.
  const entry = { name: row.name, id, bytes: row.bytes, priority: row.priority };
  if (Object.hasOwn(row, 'fileSha256') && row.fileSha256 !== undefined) {
    check(typeof row.fileSha256 === 'string' && /^[0-9a-f]{64}$/.test(row.fileSha256) &&
      (row.head !== row.bytes || row.fileSha256 === row.sha256));
    entry.sha256 = row.fileSha256;
  }
  files.push(entry);
  lookup.set(id, record);
  return row;
}

// Admission only: pinned headers and index blocks.
function readExactSync(fd, bytes, offset = 0) {
  const buf = Buffer.allocUnsafe(bytes);
  for (let n = 0; n < bytes;) {
    const got = readSync(fd, buf, n, bytes - n, offset + n);
    check(got > 0); n += got;
  }
  return buf;
}
function readPinnedSync(path, stamp, fn, skipPreLstat = false, links = false) {
  if (!skipPreLstat || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) {
    const pre = lstatSync(path, { bigint: true });
    check((links || pre.nlink === 1n) && identity(pre) === stamp);
  }
  const fd = openSync(path, OPEN_READ);
  try {
    const before = fstatSync(fd, { bigint: true });
    check((links || before.nlink === 1n) && identity(before) === stamp);
    const result = fn(fd);
    const after = fstatSync(fd, { bigint: true });
    const post = lstatSync(path, { bigint: true });
    check((links || after.nlink === 1n) && identity(after) === stamp &&
      (links || post.nlink === 1n) && identity(post) === stamp);
    return result;
  } finally { closeSync(fd); }
}
function readHead(path, stamp, bytes, offset = 0, skipPreLstat = false) {
  return readPinnedSync(path, stamp, fd => readExactSync(fd, bytes, offset), skipPreLstat);
}

// Range for small whole files (cfgs): bytes=a-b, bytes=a-, bytes=-n.
export function parseRange(header, length) {
  if (!Number.isSafeInteger(length) || length < 0) return null;
  if (header == null) return { start: 0, end: length - 1, partial: false };
  if (typeof header !== 'string') return null;
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return null; start = Math.max(0, length - n); end = length - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? length - 1 : Math.min(Number(m[2]), length - 1); }
  if (start > end || start >= length) return null;
  return { start, end, partial: true };
}

function scanApp(dir) {
  const allowed = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const m = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(mjs|js|wasm)$/.exec(entry.name);
    if (!m || entry.name.includes('..') || !entry.isFile() || OWN.has(entry.name)) continue;
    allowed.set(entry.name, { path: join(dir, entry.name), type: APP_TYPES[m[1]] });
  }
  return allowed;
}

function readUdpStats(udpStats) {
  const raw = typeof udpStats === 'function' ? udpStats() : null;
  const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  return {
    activeSessions: count(raw?.activeSessions),
    packetsIn: count(raw?.packetsIn),
    packetsOut: count(raw?.packetsOut),
    bytesIn: count(raw?.bytesIn),
    bytesOut: count(raw?.bytesOut),
    droppedPackets: count(raw?.droppedPackets),
    rejectedOrigins: count(raw?.rejectedOrigins),
  };
}

// Default display contract. The shipped graphics present through PresentBridge, which
// refuses to attach when Module.canvas is the visible #canvas, so the default must be
// draw (offscreen #draw, SWG_CANVAS '#canvas'). canvas stays available for the boot harness.
export const DEFAULT_NATIVE_PRESENT = 'draw';

const LEADING_BOM_RE = /^(?:\xef\xbb\xbf|\ufeff|\xff\xfe|\xfe\xff)+/;
const LOGIN_SERVER_KEY_RE = /^(?:[^\S\r\n]|\xef\xbb\xbf|\/\/)*loginServer(?:Address|Port)\d*[^\S\r\n]*=/i;
const LOGIN_SERVER_SLASH_RE = /(?:^|[^A-Za-z0-9_])loginServer(?:Address|Port)\d*[^\S\r\n]*=/i;
const INCLUDE_LOGIN_CFG_RE = /^(?:[^\S\r\n]|\xef\xbb\xbf|\/\/)*\.include[^\S\r\n]+"login\.cfg"[^\S\r\n]*(?:(?:[#;]|\/\/).*)?$/i;

function normalizeCfgText(text) {
  let clean = text.includes('\0') ? text.replace(/\0/g, '') : text;
  if (LEADING_BOM_RE.test(clean)) clean = clean.replace(LEADING_BOM_RE, '');
  return clean;
}

function stripHashSemicolonComment(line) {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '\\' && i + 1 < line.length) i++;
      else if (ch === '"') inQuote = false;
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === '#' || ch === ';') {
      return line.slice(0, i);
    }
  }
  return line;
}

function hasLoginServerAssignment(line) {
  const active = stripHashSemicolonComment(line);
  if (!active) return false;
  for (const part of active.split('&')) {
    if (LOGIN_SERVER_KEY_RE.test(part)) return true;
    const slash = part.indexOf('//');
    if (slash !== -1 && LOGIN_SERVER_SLASH_RE.test(part.slice(slash + 2))) return true;
  }
  return false;
}

function stripLoginServerKeys(text) {
  const clean = normalizeCfgText(text);
  const lines = clean.split(/\r\n?|\n/);
  let changed = clean !== text;
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (hasLoginServerAssignment(line)) {
      changed = true;
      continue;
    }
    kept.push(line);
  }
  return changed ? kept.join('\n') : text;
}

function moveIncludeLoginCfgToEnd(text) {
  const clean = normalizeCfgText(text);
  const lines = clean.split(/\r\n?|\n/).filter(line => !INCLUDE_LOGIN_CFG_RE.test(line));
  const body = lines.join('\n');
  const sep = body.length > 0 && !body.endsWith('\n') ? '\n' : '';
  return body + sep + '.include "login.cfg"\n';
}

// In-memory login.cfg override for Section D #2 single-target server choice.
// Never mutates the player's game directory on disk.
export function applyLoginTarget(files, selected) {
  if (!selected) return files;
  if (!validHost(selected.ip) || !validPort(selected.port)) throw Error('Invalid selected server.');
  const out = new Map();
  for (const [cfgName, buf] of files) {
    const text = buf.toString('latin1');
    const cleaned = stripLoginServerKeys(text);
    out.set(cfgName, cleaned === text ? buf : Buffer.from(cleaned, 'latin1'));
  }
  const baseLogin = out.has('login.cfg') ? out.get('login.cfg').toString('latin1') : '';
  const sep = baseLogin.length > 0 && !baseLogin.endsWith('\n') ? '\n' : '';
  const loginBlock =
    `[ClientGame]\nloginServerAddress0=${selected.ip}\nloginServerPort0=${selected.port}\n` +
    `loginServerAddress=${selected.ip}\nloginServerPort=${selected.port}\n`;
  const loginBuf = Buffer.from(baseLogin + sep + loginBlock, 'latin1');
  if (loginBuf.length > MAX_CFG) throw Error('login.cfg exceeds MAX_CFG.');
  out.set('login.cfg', loginBuf);
  if (out.has('client.cfg')) {
    const clientText = out.get('client.cfg').toString('latin1');
    const clientBuf = Buffer.from(moveIncludeLoginCfgToEnd(clientText), 'latin1');
    if (clientBuf.length > MAX_CFG) throw Error('client.cfg exceeds MAX_CFG.');
    out.set('client.cfg', clientBuf);
  } else {
    out.set('client.cfg', Buffer.from('.include "login.cfg"\n', 'latin1'));
  }
  return out;
}

// The native login screen auto-connects on Station.sessionId even when
// ClientGame.autoConnectToLoginServer is false. Central and game auto-join
// also bypass the player's choice. Apply this to every included config in
// the in-memory packet only, before the operator's chosen server is added.
const AUTOMATIC_LOGIN = /\b(?:loginClientID|loginClientPassword|sessionId|stationId|autoConnectTo(?:Login|Central|Game)Server|nextAutoConnectToGameServer|avatarName)\s*=/i;

function manualSignInLine(line) {
  if (!AUTOMATIC_LOGIN.test(line)) return line;
  // ConfigFile::processKeys separates assignments with '&'. Quoted values
  // can themselves contain &, ; and #. Keep ordinary sibling assignments,
  // particularly the player's login address. Discard ambiguous lines.
  const keep = [];
  let start = 0, quoted = false;
  for (let i = 0; i <= line.length; ++i) {
    const ch = line[i];
    if (ch === '"') {
      if (!quoted && i > 0 && !/[\s=]/.test(line[i - 1])) return '#';
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (ch && ch !== '&' && ch !== ';' && ch !== '#') continue;
    const item = line.slice(start, i);
    if (!AUTOMATIC_LOGIN.test(item) && item.trim()) {
      if (!/^\s*(?:[\w.-]+\s*=|\[[^\]]+\]|\s*\.include\s+")/i.test(item)) return '#';
      keep.push(item);
    }
    if (ch !== '&') break;
    start = i + 1;
  }
  return !quoted && keep.length ? keep.join('&') : '#';
}

function manualSignInFiles(files) {
  const result = new Map();
  for (const [name, bytes] of files) {
    // applyLoginTarget normalizes NUL and BOM bytes. Check the same keys
    // here so it cannot reconstruct a saved credential after filtering.
    const text = normalizeCfgText(bytes.toString('latin1'));
    if (!AUTOMATIC_LOGIN.test(text)) { result.set(name, bytes); continue; }
    const safe = text.replace(/[^\r\n]+/g, manualSignInLine);
    result.set(name, Buffer.from(safe, 'latin1'));
  }
  return result;
}

// Both the launch and the file inspection worker must visit login.cfg
// at the same point. It can contain ordinary SharedFile directives too.
export function launchSettings(files, selected, sharedGpu) {
  return applyLoginTarget(sharedGpu ? manualSignInFiles(files) : files, selected);
}

// appDir: trusted operator directory. game: GameFiles (status() -> {ready, folder}).
// Optional outpost.pin(context) returns an approved {generation, payload} or
// null for stock. outpost.ready acknowledges registration for the same boot.
export function createNativeApp({ appDir, game, entry = 'SwgClient.mjs', present = DEFAULT_NATIVE_PRESENT, pins, udpStats, coverage, udpAllow = [], archiveIdSecret, resolveHost = dnsLookup, perfDir, selectedServer = null, relayAllow = null, onBlockedResolve = null, followGame = false,
  sharedGpu = process.env.SWG_NATIVE_SHARED_GPU === '1', outpost = null, admission = null } = {}) {
  if (!appDir) return null;
  if (typeof sharedGpu !== 'boolean' || (sharedGpu && present !== 'draw'))
    throw Error('Shared GPU requires an explicit opt-in and the draw display.');
  // followGame: the client gets what the player's own settings files name, as the native client does (source).
  // Historical leaves out the server archives, which this client does not start without.
  const edition = followGame ? 'source' : 'historical';
  const outpostEnabled = followGame && outpost?.enabled === true;
  if (admission && (!followGame || present !== 'draw'))
    throw Error('Galaxy requirements need a Source game folder and the draw display.');
  const galaxyError = code => Object.assign(Error('Galaxy launch unavailable'), { galaxyError:code });
  let pinnedGeneration, profileBuild;
  const folderOf = state => state?.ready && typeof state.folder === 'string' && state.folder;
  // Frame records from ?perf=1 pages, kept in a private local folder only.
  let servedBuild = null;
  const perfLog = perfDir ? createPerfLog({ dir: perfDir, build: () => servedBuild }) : null;
  // Stable ids (see archiveIdMinter) plus retired catalogs' entries, so a running
  // client keeps reading after another tab switches the folder, or after a rebuild.
  const mint = archiveIdMinter(archiveIdSecret);
  const retired = new Map();
  const RETIRED_MAX = 16384;
  let warming;
  const retire = old => {
    if (!old?.lookup) return;
    for (const [id, record] of old.lookup) {
      retired.delete(id);
      retired.set(id, record);
      if (retired.size > RETIRED_MAX) retired.delete(retired.keys().next().value);
    }
  };
  // The relay's operator allow-list, mirrored to the page as SWG_UDP_ALLOW for the shim.
  const allowList = Object.freeze(parseRelayAllowList(udpAllow));
  // GET /native/resolve?name= backs the page's SWG_UDP_RESOLVE hook. It returns only
  // addresses the relay would accept (the relay re-checks every datagram's address, never the
  // name, so a rebinding answer cannot widen the policy). Bounded name and rate: not an open
  // DNS oracle.
  const baseRelayAccepts = relayPolicy(allowList);
  const relayAccepts = typeof relayAllow === 'function' ? relayAllow : baseRelayAccepts;
  const readSelected = () => {
    const sel = typeof selectedServer === 'function' ? selectedServer() : null;
    if (!sel || !validHost(sel.ip) || !validPort(sel.port)) return null;
    const connectionIp = typeof sel.connectionIp === 'string' && validHost(sel.connectionIp) ? sel.connectionIp : null;
    return { host: sel.host, ip: sel.ip, port: sel.port, connectionIp };
  };
  const effectiveUdpAllow = sel => (sel
    ? [sel.ip + '/32', ...(sel.connectionIp ? [sel.connectionIp + '/32'] : [])]
    : allowList);
  const selectedKey = sel => (sel ? `${sel.ip}:${sel.port}:${sel.connectionIp ?? ''}` : '');
  const resolveBucket = { tokens: RESOLVE_BURST, at: 0 };
  let resolveInFlight = 0;
  if (!['canvas', 'draw'].includes(present)) throw Error('Invalid SWG_NATIVE_PRESENT (canvas or draw).');
  const dir = realpathSync.native(appDir);
  const app = scanApp(dir);
  if (typeof entry !== 'string' || !SAFE_ENTRY.test(entry) || entry.includes('..'))
    throw Error('Invalid native entry module.');
  if (!app.has(entry)) throw Error(`SWG_NATIVE_APP has no ${entry}. Choose the folder that contains the built client (SwgClient.mjs and SwgClient.wasm).`);
  let rows;
  if (pins !== undefined) rows = parsePins(pins);
  else {
    try { rows = loadPins(dir); }
    catch { throw Error('SWG_NATIVE_APP indices.json is invalid. ' +
      'Create it again with: npm run pins -- --stock-dir <game folder> --out-indices <native app folder>/indices.json'); }
  }
  let catalog, current, packet;
  let launchCache = null;
  let warmTask = null;
  let nextCatalogId = 0;
  let handlePool;
  let poolClosed = false;
  let cachedPort = null, cachedLocal = '', cachedOrigin = '', cachedHeaders = null, cachedCsp = '';
  let currentRawFolder = null;
  let lastProfileFolder = null, lastProfileNamespace = '';
  const slabPool = [];
  const getHandlePool = () => {
    if (poolClosed) throw Error('archive handle pool is closed');
    return (handlePool ??= createArchiveHandlePool({ openFn: open, lstatFn: lstatSync, verifyPathOnRead: true, syncStat: true, allowLinks: followGame }));
  };
  function prewarmAppTags() {
    if (poolClosed || warmTask) return;
    const targets = [];
    const wasm = app.get('SwgClient.wasm');
    if (wasm) targets.push(wasm.path);
    const entryFile = app.get(entry);
    if (entryFile && entryFile.path !== wasm?.path) targets.push(entryFile.path);
    if (!targets.length) return;
    warmTask = (async () => {
      for (const file of targets) {
        if (poolClosed) return;
        let handle;
        try {
          const info = await lstat(file, { bigint: true });
          if (poolClosed || !info.isFile()) continue;
          const stamp = identity(info);
          const size = Number(info.size);
          if (!Number.isSafeInteger(size) || size < 0) continue;
          const hit = APP_TAGS.get(stamp);
          if ((hit && hit.size === size) || APP_TAG_INFLIGHT.get(stamp)?.size === size) continue;
          handle = await open(file, OPEN_READ);
          if (poolClosed) continue;
          if (identity(await handle.stat({ bigint: true })) !== stamp) continue;
          await appEntityTag(handle, stamp, size, () => poolClosed);
        } catch {
          // Best-effort pre-warm; real requests re-validate and report errors.
        } finally {
          await handle?.close().catch(() => {});
        }
      }
    })().finally(() => {
      warmTask = null;
    });
  }
  const setCatalog = next => {
    const prev = catalog;
    if (next?.catalogId !== undefined) {
      next.readOpts = { catalogId: next.catalogId };
      // Link matching path + stamp pairs before retiring the old catalog. No files are opened here.
      if (prev && handlePool && !poolClosed) handlePool.attachCatalog(next.catalogId, next.lookup.values());
    }
    catalog = next;
    if (prev?.catalogId !== undefined && handlePool) {
      handlePool.releaseCatalog(prev.catalogId).catch(() => {});
    }
  };
  let width;
  // Match only the standard Emscripten launcher and its companion binary.
  // A custom launcher may load a completely different module.
  function hasMemory64() {
    const path = entry === 'SwgClient.mjs' && app.get('SwgClient.wasm')?.path;
    if (!path) return false;
    try {
      const info = lstatSync(path, { bigint: true });
      const stamp = identity(info);
      if (width?.stamp !== stamp) {
        const length = Number(info.size);
        const prefix = readHead(path, stamp, Math.min(length, WIDTH_PREFIX));
        width = { stamp, shared64: importsSharedMemory64(prefix, length) };
      }
      return width.shared64;
    } catch {
      // Width is optional. Failure to inspect the app must never promote it.
      return false;
    }
  }

  let savedHistorical = false;   // the player saved Historical; the page explains why the client differs
  function applySelectionState(state, resolveRealpath = true) {
    let folder = folderOf(state);
    const rawFolder = folder || null;
    if (folder && resolveRealpath) {
      try { folder = realpathSync.native(folder); } catch {}
    }
    if (!folder || current?.folder !== folder) {
      current = folder ? { folder, edition } : null;
      currentRawFolder = current ? rawFolder : null;
      retire(catalog);
      setCatalog(undefined);
      packet = undefined;
      launchCache = null;
    } else {
      currentRawFolder = rawFolder;
    }
    return current;
  }

  async function selection() {
    const state = await game.status();
    savedHistorical = edition === 'source' && state?.savedEdition === 'historical';
    return applySelectionState(state, true);
  }

  async function fastSelection() {
    const state = await game.status();
    const raw = folderOf(state);
    if (current && raw && raw === currentRawFolder) {
      return current;
    }
    return applySelectionState(state, Boolean(raw));
  }

  function probeLaunchCfgStamps(folder, seeds) {
    const rootStat = lstatSync(folder, { bigint: true });
    if (!rootStat.isDirectory()) throw Error('selection changed');
    const stamps = new Array(seeds.length);
    for (let i = 0; i < seeds.length; i++) {
      const path = join(folder, seeds[i]);
      let info;
      try {
        info = lstatSync(path, { bigint: true });
      } catch (err) {
        stamps[i] = err?.code === 'ENOENT' ? '-' : 'x';
        continue;
      }
      if (info.isSymbolicLink() || !info.isFile() || info.size > BigInt(MAX_CFG)) {
        stamps[i] = 'x';
        continue;
      }
      let real;
      try { real = realpathSync.native(path); }
      catch (err) {
        stamps[i] = err?.code === 'ENOENT' ? '-' : 'x';
        continue;
      }
      stamps[i] = sameRealPath(path, real) ? identity(info) : 'x';
    }
    return stamps.join('\0');
  }

  function namespaceFor(folder) {
    if (folder !== lastProfileFolder) {
      lastProfileNamespace = 'swg-v1-' + edition + '-' + hash(Buffer.from(folder)).slice(0, 12);
      lastProfileFolder = folder;
    }
    return lastProfileNamespace;
  }

  const tagDigest = tag => Buffer.from(tag, 'base64url').toString('hex');

  // Reuse the server's byte digests. Inspect the generated loader once per
  // build, without importing it. The browser also checks the actual exports.
  async function inspectProfileBuild(memory64) {
    const loader = app.get(entry).path;
    const wasm = app.get('SwgClient.wasm')?.path;
    if (!wasm || entry !== 'SwgClient.mjs')
      return { loaderSha256: null, wasmSha256: null, supportsPalette: false, supportsHud: false, supportsTypography: false, supportsPainting: false,
        supportsPresentation: false, supportsResources: false, supportsPresentationV2: false, supportsResourcesV2: false, supportsAdmission: false };
    const script = lstatSync(loader, { bigint: true });
    const scriptStamp = identity(script);
    const wasmStamp = identity(lstatSync(wasm, { bigint: true }));
    if (memory64 && width?.stamp !== wasmStamp) throw Error('selection changed');
    if (profileBuild?.scriptStamp === scriptStamp && profileBuild.wasmStamp === wasmStamp &&
        profileBuild.memory64 === memory64)
      return profileBuild.info;
    const [loaderTag, wasmTag] = await Promise.all([appTag(entry), appTag('SwgClient.wasm')]);
    if (!loaderTag || !wasmTag || identity(lstatSync(wasm, { bigint: true })) !== wasmStamp ||
        identity(lstatSync(loader, { bigint: true })) !== scriptStamp) throw Error('selection changed');
    const source = readHead(loader, scriptStamp, Math.min(Number(script.size), MAX_HEAD));
    const compatible = memory64 && source.includes('_swg_shared_gpu_abi') === sharedGpu;
    const info = {
      loaderSha256: tagDigest(loaderTag),
      wasmSha256: tagDigest(wasmTag),
      supportsPalette: compatible && source.includes('_swg_palette_set_v1') && source.includes('_swg_palette_status_v1'),
      supportsHud: compatible && source.includes('_swg_hud_set_v1') && source.includes('_swg_hud_status_v1'),
      supportsTypography: compatible && source.includes('_swg_hud_set_v1') && source.includes('_swg_hud_status_v1') &&
        source.includes('_swg_typography_set_v1') && source.includes('_swg_typography_status_v1'),
      supportsPresentationV2: compatible && source.includes('_swg_presentation_revision_v1'),
      supportsResourcesV2: compatible && source.includes('_swg_resources_revision_v1'),
      supportsAdmission: compatible && source.includes('_swg_admission_set_v1') && source.includes('_swg_admission_status_v1'),
      supportsPresentation: compatible && source.includes('_swg_presentation_set_v1') && source.includes('_swg_presentation_status_v1'),
      supportsResources: compatible && source.includes('_swg_resources_set_v1') && source.includes('_swg_resources_status_v1'),
      supportsPainting: compatible && source.includes('_swg_painting_set_v1') && source.includes('_swg_painting_status_v1'),
    };
    profileBuild = { scriptStamp, wasmStamp, memory64, info };
    return info;
  }

  const settingsKey = own => [...own.files].map(([name, data]) => name + ':' + hash(data)).join('\0');
  const mountIdentity = row => [row.name, row.priority, identity(lstatSync(row.path, { bigint: true }))];

  // Local approval is specific to the resolved installation and ordered mounts.
  // Archive identities detect a changed file. The game separately checks
  // the effective painting texture against the reviewed base digest.
  async function outpostContext(chosen, selected, own, cfgKey, memory64) {
    if (!own?.files.has('client.cfg') || own.unstable) return null;
    const { folder } = chosen;
    const build = await inspectProfileBuild(memory64);
    const settings = launchSettings(own.files, selected, sharedGpu);
    const mounts = playerArchives(folder, folderNames(folder), settings);
    if (mounts.missing.length || !mounts.rows.length) return null;
    const dataFingerprint = hash(JSON.stringify([cfgKey, mounts.rows.map(mountIdentity)]));
    if (chosen !== await selection() || selectedKey(readSelected()) !== selectedKey(selected))
      throw Error('selection changed');
    return Object.freeze({ folder, profileNamespace: namespaceFor(folder), dataFingerprint, ...build,
      selectedServer: selected && Object.freeze(selected), mode: sharedGpu ? 'multi' : 'solo', edition, memory64 });
  }

  // Each requested interface must be available in this build. Omitting artwork
  // keeps existing approvals byte-for-byte identical and at the smaller limit.
  function supportsProfile(profile, context, bytes, capability) {
    if (!profile || typeof profile !== 'object' ||
        !Object.hasOwn(profile, 'palette') || !Object.hasOwn(profile, 'hud')) return false;
    const hasPainting = Object.hasOwn(profile, 'painting');
    const hasTypography = Object.hasOwn(profile, 'typography');
    const hasEffects = Object.hasOwn(profile, 'effects');
    if (hasEffects !== (capability === ADAPTER_PROFILE) ||
        (!hasEffects && hasTypography !== (capability === VITALS_PROFILE)) ||
        Object.keys(profile).length !== 2 + Number(hasPainting) + Number(hasTypography) + Number(hasEffects)) return false;
    if (hasEffects && !supportsSettings(context, decodeEffects(profile.effects))) return false;
    if (hasTypography) {
      if (!context.supportsTypography) return false;
      typographyArgs(profile.typography, profile.hud);
    }
    if (hasPainting) {
      if (!context.supportsPainting || profile.painting === null) return false;
      validatePainting(profile.painting);
    } else if (bytes > (hasEffects ? MAX_EXTENDED_SETTINGS : MAX_MOD_SETTINGS)) return false;
    const { palette, hud } = profile;
    if (!Number.isInteger(hud) || hud < 0 || hud > 7 || (hud !== 0 && !context.supportsHud)) return false;
    if (palette === null) return hud !== 0 || hasPainting || hasEffects;
    return context.supportsPalette && typeof palette === 'object' && Object.keys(palette).length === 4 &&
      ['key', 'label', 'ground', 'space'].every(key => Object.hasOwn(palette, key));
  }

  async function bindOutpost(context) {
    if (!context) throw Error('JAFFM Outpost installation unavailable');
    const approved = await outpost.pin(context);
    if (approved === null) return null;
    if (typeof outpost.ready !== 'function' ||
        !(typeof approved.payload === 'string' || Buffer.isBuffer(approved.payload)) ||
        Buffer.byteLength(approved.payload) > MAX_MOD_PROFILE) throw Error('invalid JAFFM Outpost profile');
    // Keep an independent copy so later staging cannot change a running tab.
    const payload = Buffer.from(approved.payload);
    const generation = hash(payload);
    if (generation !== approved.generation) throw Error('invalid JAFFM Outpost generation');
    const capability = approved.effects?.length ? ADAPTER_PROFILE : approved.typography === true ? VITALS_PROFILE : PROFILE_CAPABILITY;
    const descriptor = { generation, capability, bytes: payload.length };
    const key = hash(JSON.stringify([descriptor, context]));
    // Probes must still recheck approval, bytes and build. Avoid decoding
    // the same mip chain again for each probe or additional child.
    if (packet?.mods?.key === key) return packet.mods;
    const text = utf8Fatal.decode(payload);
    const profile = parseUniqueJson(text, { maxDepth: 3 });
    if (JSON.stringify(profile) !== text || !supportsProfile(profile, context, payload.length, capability))
      throw Error('invalid JAFFM Outpost profile');
    const smaller = profile.typography?.step === 'largest' && profile.typography.overflow === 'step-down';
    return { descriptor, payload, context, key, smaller, hasTypography: !!profile.typography, hasPainting: !!profile.painting,
      effectCount: profile.effects?.length ?? 0 };
  }

  // Read the current launch snapshot without advancing the active bootId.
  // Only opaque ids and the profile namespace leave the gateway, never the local path.
  async function readLaunch(chosen, managed = outpostEnabled || !!admission) {
    const selected = readSelected();
    const selKey = selectedKey(selected);
    const folder = realpathSync.native(chosen.folder);
    const own = followGame ? playerSettings(folder, folderNames(folder)) : null;
    const seeds = CFG_NAMES;
    const memory64 = hasMemory64();
    const wasmStamp = memory64 ? width.stamp : null;
    const cfgStamps = () => own ? settingsKey(own) : probeLaunchCfgStamps(folder, seeds);
    const cfgKey = cfgStamps();
    let mods = null, galaxy = null;
    if (managed) {
      try {
        const context = await outpostContext(chosen, selected, own, cfgKey, memory64);
        if (admission) {
          const issue = admission.checkClient(context);
          if (issue) throw galaxyError(issue);
          const key = hash(JSON.stringify([admission.key,context]));
          galaxy = { key,context,descriptor:admission.descriptor };
        }
        if (outpostEnabled) mods = await bindOutpost(context);
      } catch (cause) {
        if (cause?.galaxyError) throw cause;
        if (admission && !galaxy) throw galaxyError('galaxy-unverified');
        throw Object.assign(Error('JAFFM Outpost profile unavailable', { cause }), { code: 'outpost' });
      }
    }
    if (managed && pinnedGeneration !== undefined && pinnedGeneration !== (mods?.descriptor.generation ?? null))
      throw Error('selection changed');
    const cached = launchCache;
    if (cached &&
        cached.galaxyKey === galaxy?.key && cached.outpostKey === mods?.key &&
        cached.folder === folder &&
        cached.selectedKey === selKey &&
        cached.wasmStamp === wasmStamp &&
        cached.memory64 === memory64 &&
        cached.cfgKey === cfgKey) {
      if (chosen !== await selection() || realpathSync.native(chosen.folder) !== folder ||
          selectedKey(readSelected()) !== selKey) throw Error('selection changed');
      return cached.snapshot;
    }
    const profileNamespace = namespaceFor(folder);
    const source = new Map();
    const sourceSha = new Map();
    const discovered = own ? { files: [], rejected: own.unstable ? [{ reason: 'changed' }] : [] } : discoverCfgIncludes(folder, {
      seeds,
      maxDepth: 0,
      maxFileBytes: MAX_CFG,
      maxTotalBytes: seeds.length * MAX_CFG,
      rejectHardlinks: false,
      includeBuffers: true,
    });
    for (const file of discovered.files) {
      source.set(file.relPath, file.buffer);
      sourceSha.set(file.relPath, file.sha256);
    }
    for (const [name, data] of own?.files ?? []) { source.set(name, data); sourceSha.set(name, hash(data)); }
    const baseFiles = chosen.edition === 'historical' ? historicalFiles(source, rows) : source;
    const files = launchSettings(baseFiles, selected, sharedGpu);
    const udpAllowEntries = effectiveUdpAllow(selected);
    const cfgs = [...files.keys()];
    const args = [...NATIVE_ARGS];
    if (files.has('historical.cfg')) args.push('@historical.cfg');
    const selPublic = selected ? { host: selected.ip, port: selected.port } : null;
    const fingerprint = hash(JSON.stringify([profileNamespace, args, wasmStamp,
      ...(mods ? [mods.key] : []),
      ...(galaxy ? [galaxy.key] : []),
      ...(selected ? [udpAllowEntries, selKey] : []),
      cfgs.map(k => {
        const buf = files.get(k);
        return [k, buf === source.get(k) ? sourceSha.get(k) : hash(buf)];
      })]));
    if (chosen !== await selection() || realpathSync.native(chosen.folder) !== folder ||
        selectedKey(readSelected()) !== selKey) throw Error('selection changed');
    const snapshot = { fingerprint, settings: own, files, args, cfgs, profileNamespace, memory64, wasmStamp, udpAllow: udpAllowEntries, selectedServer: selPublic, mods, galaxy };
    const stableRead = !discovered.rejected.some(r => r.reason === 'changed' || r.reason === 'io-error');
    let postCfgKey = null;
    if (stableRead) {
      try { postCfgKey = cfgStamps(); } catch {}
    }
    if (postCfgKey === cfgKey) {
      launchCache = { folder, selectedKey: selKey, wasmStamp, memory64, cfgKey, outpostKey: mods?.key, galaxyKey: galaxy?.key, snapshot };
    } else {
      launchCache = null;
    }
    return snapshot;
  }

  // Keep reads for a single launch together, minting a new bootId only when the snapshot changes.
  async function startup(chosen, aborted) {
    const next = await readLaunch(chosen);
    if (aborted?.()) return null;
    if (chosen !== current) throw Error('selection changed');
    if (outpostEnabled) {
      const generation = next.mods?.descriptor.generation ?? null;
      if (pinnedGeneration !== undefined && pinnedGeneration !== generation) throw Error('selection changed');
      pinnedGeneration = generation;
    }
    if (packet?.fingerprint !== next.fingerprint)
      packet = { ...next, bootId: randomBytes(16).toString('hex') };
    return packet;
  }

  // A tag of the app file's bytes. Without it the page asks as before.
  async function appTag(name) {
    let handle;
    try {
      handle = await open(app.get(name).path, OPEN_READ);
      const info = await handle.stat({ bigint: true });
      return info.isFile() ? (await appEntityTag(handle, identity(info), Number(info.size))).slice(1, -1) : undefined;
    } catch { return undefined; }
    finally { await handle?.close().catch(() => {}); }
  }

  // Public launch metadata shared by config.json and read-only status.json.
  async function launchConfig(local, { commit = true, aborted } = {}) {
    const chosen = await selection();
    if (aborted?.()) return null;
    const udp = 'ws://' + local + '/udp';
    const archives = followGame || !!rows;
    if (!chosen) return { ready: false, edition: null, entry, present, cfgs: [], args: [], profileNamespace: null, udp, archives };
    const launch = commit ? await startup(chosen, aborted) : await readLaunch(chosen, false);
    if (!launch || aborted?.()) return null;
    const { cfgs, args, profileNamespace, bootId } = launch;
    return { ready: true, edition: chosen.edition, entry, present, cfgs, args, profileNamespace, udp, archives,
      ...(savedHistorical && { historicalNotUsed: true }),
      ...(launch.udpAllow.length && { udpAllow: [...launch.udpAllow] }),
      ...(commit && launch.selectedServer && { selectedServer: launch.selectedServer }),
      ...(commit && launch.mods && { outpost: launch.mods.descriptor }),
      ...(commit && launch.galaxy && { admission: launch.galaxy.descriptor }),
      ...(commit && { bootId }), ...(commit && launch.memory64 && { memory64: true }) };
  }

  function projectPlayerFiles(chosen, launch) {
    const names = folderNames(chosen.folder);
    const own = playerArchives(chosen.folder, names, launch.files);
    own.loose = looseFiles(chosen.folder, launch.files, own.rows);
    // Mount stamps also catch loose overrides that never appear in an
    // archive header. No file paths or stamps leave the gateway.
    own.launch = hash(JSON.stringify([launch.fingerprint, [...own.rows, ...own.loose.files].map(mountIdentity)]));
    own.settings = launch.settings;
    return own;
  }

  async function currentCatalog() {
    let chosen;
    try { chosen = await selection(); } catch { return { error: 'selection' }; }
    if (!chosen) return { error: 'gameFiles' };
    if (!rows && !followGame) return { error: 'noCatalog' };
    const pinned = rows ?? [];
    if (chosen !== current) return { error: 'selection' };
    let own = null;
    if (followGame) {
      try {
        const launch = packet ?? await readLaunch(chosen);
        own = projectPlayerFiles(chosen, launch);
      } catch { return { error: 'selection' }; }
      if (chosen !== current) return { error: 'selection' };
      if (own.missing.length) return { error: 'archives', missing: own.missing.slice(0, 20) };
      if (!own.rows.length) return { error: 'noMounts' };
    }
    if (!catalog || (own && catalog.launch !== own.launch) || catalog.folder !== chosen.folder) {
      let built;
      try { built = buildCatalog(chosen.folder, edition, pinned, mint, own); }
      catch (cause) {
        let missing = [];
        if (!own) try { missing = missingArchives(chosen.folder, edition, pinned); } catch {}
        if (!missing.length && typeof cause?.archive === 'string') return { error: 'damaged', missing: [cause.archive] };
        return { error: 'archives', ...(missing.length && { missing }) };
      }
      if (chosen !== current) return { error: 'selection' };
      retire(catalog);
      setCatalog({ ...built, folder: chosen.folder, catalogId: ++nextCatalogId });
    }
    return { catalog };
  }

  const nativeRoute = async function nativeRoute(req, res, signal) {
    const rawUrl = req.url ?? '';
    const qIdx = rawUrl.indexOf('?');
    const path = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    if (path !== '/native' && !path.startsWith(PREFIX)) return false;
    const aborted = () => Boolean(signal?.aborted || res.destroyed);
    const port = req.socket?.localPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      if (!res.destroyed) res.destroy?.();
      return true;
    }
    if (port !== cachedPort) {
      cachedLocal = '127.0.0.1:' + port;
      cachedOrigin = 'http://' + cachedLocal;
      cachedHeaders = nativeHeaders(port);
      cachedCsp = cachedHeaders['Content-Security-Policy'];
      cachedPort = port;
    }
    if (aborted()) return true;
    const local = cachedLocal;
    const headers = cachedHeaders;
    const send = (status, body = '', type = 'text/plain; charset=utf-8', extra = {}) => {
      if (aborted() || res.headersSent || res.writableEnded) return true;
      const closeUnread = status >= 400 && !req.complete &&
        (req.headers['transfer-encoding'] !== undefined ||
         (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0'));
      const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      res.writeHead(status, {
        ...headers,
        ...(closeUnread && { Connection: 'close' }),
        'Content-Type': type,
        'Content-Length': data.length,
        ...extra,
      });
      res.end(data);
      return true;
    };
    const json = (status, data) => send(status, data, 'application/json');
    const site = req.headers['sec-fetch-site'];
    const isPage = path === PREFIX;
    const multiHost = sharedGpu && rawUrl === PREFIX + 'multi.html';
    const multiFrame = sharedGpu && rawUrl === PREFIX + '?sharedGpu=1';
    // Somebody comes to the start page itself, in a tab of their own: the Reload button of the browser's error page and a link on
    // another site say cross-site. The page alone, nothing it loads; a frame, a fetch or a form of another site is none of these.
    const isVisit = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' && req.headers.origin === undefined;
    if (req.socket?.remoteAddress !== '127.0.0.1' || req.socket?.localAddress !== '127.0.0.1') return json(403, { error: 'origin' });
    const dupFlags = scanDuplicateHeaders(req);
    if (dupFlags & 1) return json(400, { error: 'invalid' });
    if (req.headers.host !== local ||
        (req.headers.origin !== undefined && req.headers.origin !== cachedOrigin) ||
        (site !== undefined && site !== 'same-origin' && !((isPage || multiHost) && (site === 'none' || isVisit)))) return json(403, { error: 'origin' });
    if (path === PREFIX + 'galaxy-requirements') {
      const launch = packet;
      if (!admission || !launch?.galaxy) return json(404, { error:'missing' });
      if (req.method !== 'GET') return send(405, { error:'method' }, 'application/json', { Allow:'GET' });
      if (qIdx !== -1 || (dupFlags & 2) || req.headers.range !== undefined ||
          hasDuplicateHeader(req,'origin') || hasDuplicateHeader(req,'sec-fetch-site'))
        return json(400, { error:'invalid' });
      const mounted = req.headers['x-swg-catalog'];
      if (req.headers['x-swg-boot'] !== launch.bootId || !mounted || mounted !== catalog?.launch ||
          hasDuplicateHeader(req, 'x-swg-catalog')) return json(409, { error:'selection' });
      try {
        const chosen = await selection();
        const stillCurrent = async () => chosen && !poolClosed && !aborted() && launch === packet &&
          (await readLaunch(chosen)).fingerprint === launch.fingerprint && launch === packet &&
          mounted === catalog?.launch && !poolClosed && !aborted();
        if (!await stillCurrent()) return json(409, { error:'selection' });
        const { context } = launch.galaxy;
        const mounts = playerArchives(context.folder,folderNames(context.folder),launch.files);
        const issue = await admission.inspect(context,launch.files,mounts);
        // Re-obtain config, SKU inputs, approved profile, build and selected
        // destination after the worker finishes. Expose only the file pins.
        if (!await stillCurrent()) return json(409, { error:'selection' });
        if (issue) return json(409, { error:issue });
        return send(200,admission.copy(),'application/octet-stream');
      } catch (cause) {
        return json(409, { error: cause?.galaxyError ?? (cause?.code === 'outpost' ? 'outpost' : 'galaxy-unverified') });
      }
    }
    if (path === PREFIX + 'mod-profile' || path === PREFIX + 'mod-ready' || path === PREFIX + 'mod-observe') {
      const launch = packet;
      if (!launch?.mods) return json(404, { error: 'missing' });
      const observation = path === PREFIX + 'mod-observe';
      const report = path !== PREFIX + 'mod-profile';
      const method = report ? 'POST' : 'GET';
      if (req.method !== method) return send(405, { error: 'method' }, 'application/json', { Allow: method });
      if (qIdx !== -1 || (dupFlags & 2) || req.headers.range !== undefined) return json(400, { error: 'invalid' });
      if (hasDuplicateHeader(req, 'origin') || hasDuplicateHeader(req, 'sec-fetch-site') ||
          (report && req.headers.origin !== cachedOrigin)) return json(403, { error: 'origin' });
      const { bootId, mods } = launch;
      if (req.headers['x-swg-boot'] !== bootId) return json(409, { error: 'selection' });
      const { generation } = mods.descriptor;
      let typography, effects, failed, paintingFailed;
      const isCurrent = () => launch === packet && !poolClosed && !aborted();
      try {
        if (report) {
          if (hasDuplicateHeader(req, 'content-type') ||
              String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json')
            return json(415, { error: 'type' });
          // Registration is the only route allowed to promote a profile.
          // Observations include every slot in that same immutable order.
          if (observation && (typeof outpost.observe !== 'function' || (!mods.effectCount && !mods.hasPainting)))
            return json(404, { error: 'missing' });
          const vitals = !observation && mods.hasTypography;
          const expected = { generation, ...(vitals && { typography: 2 }),
            ...((observation || mods.effectCount) && { effects: Array(mods.effectCount).fill(3) }),
            ...(observation && { failed: Array(mods.effectCount).fill(false), paintingFailed: false }) };
          const body = await readJsonBody(req, Buffer.byteLength(JSON.stringify(expected)));
          if (!body || body.generation !== generation || Object.keys(body).length !== Object.keys(expected).length ||
              (vitals && ![2, 3, 4].includes(body.typography)) || (body.typography === 4 && !mods.smaller) ||
              ((observation || mods.effectCount) && (!Array.isArray(body.effects) || body.effects.length !== mods.effectCount ||
                body.effects.some(state => state !== 2 && state !== 3))) ||
              (observation && (!Array.isArray(body.failed) || body.failed.length !== mods.effectCount ||
                body.failed.some(value => typeof value !== 'boolean') || typeof body.paintingFailed !== 'boolean' ||
                (body.paintingFailed && !mods.hasPainting))))
            return json(400, { error: 'invalid' });
          if (vitals) typography = body.typography;
          if (observation || mods.effectCount) effects = body.effects;
          if (observation) ({ failed, paintingFailed } = body);
        }
        // A different tab may have switched the folder, build or server while
        // this request was in flight. Never mint a new boot for a receipt.
        const chosen = await selection();
        if (!chosen || !isCurrent()) return json(409, { error: 'selection' });
        const latest = await readLaunch(chosen);
        if (!isCurrent() || launch.fingerprint !== latest.fingerprint) return json(409, { error: 'selection' });
        if (!report) return send(200, mods.payload, 'application/json');
        const receipt = { generation, bootId, context: mods.context, isCurrent, effects };
        const saved = observation ? await outpost.observe({ ...receipt, failed, paintingFailed }) :
          await outpost.ready({ ...receipt, typography });
        if (!isCurrent() || saved !== true) return json(409, { error: 'outpost' });
        return send(204);
      } catch { return json(409, { error: 'outpost' }); }
    }
    if (path === PREFIX + 'perf') {
      if (!perfLog) return json(404, { error: 'missing' });
      if (req.method !== 'POST') return send(405, { error: 'method' }, 'application/json', { Allow: 'POST' });
      if (String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') return json(415, { error: 'type' });
      const body = await readJsonBody(req);
      if (aborted()) return true;
      if (body === undefined) return json(400, { error: 'invalid' });
      try {
        const [status, data] = await perfLog.write(body);
        return status === 204 ? send(204, '') : json(status, data);
      } catch { return json(500, { error: 'write' }); }
    }
    if (req.method !== 'GET') return send(405, { error: 'method' }, 'application/json', { Allow: 'GET' });
    if (dupFlags & 2) return json(400, { error: 'invalid' });
    if (path === '/native') return send(308, '', 'text/plain', { Location: PREFIX });
    if (!sharedGpu && rawUrl === PREFIX + '?sharedGpu=1') return json(404, { error: 'missing' });
    if (isPage || multiHost) {
      if (aborted()) return true;
      let page;
      try { page = await readConfinedFile(PUBLIC_DIR, multiHost ? OWN.get('multi.html')[0] : 'native/index.html'); }
      catch { return json(404, { error: 'missing' }); }
      if (aborted()) return true;
      // Alter only the two successful HTML responses. The cached headers are
      // shared with ordinary pages, scripts, archive reads and error responses.
      const policy = multiHost ? cachedCsp + "; frame-src 'self'" :
        multiFrame ? cachedCsp.replace("frame-ancestors 'none'", "frame-ancestors 'self'") : null;
      send(200, page, 'text/html; charset=utf-8', policy ? { 'Content-Security-Policy': policy } : {});
      if (!multiHost) prewarmAppTags();
      return true;
    }
    const name = path.slice(PREFIX.length);
    if (OWN.has(name)) {
      if (name === 'multi.html' || (!sharedGpu && MULTI_ROUTES.has(name)))
        return json(404, { error: 'missing' });
      if (aborted()) return true;
      const [file, type] = OWN.get(name);
      let data;
      try { data = await readConfinedFile(PUBLIC_DIR, file); }
      catch { return json(404, { error: 'missing' }); }
      return send(200, data, type);
    }
    if (NOTICE_FILES.has(name)) {
      if (aborted()) return true;
      let data;
      try {
        data = await readConfinedFile(dir, name);
      } catch (err) {
        if (err?.code !== 'ENOENT') return json(404, { error: 'missing' });
        if (aborted()) return true;
        try { data = await readConfinedFile(REPO_ROOT_DIR, name); }
        catch { return json(404, { error: 'missing' }); }
      }
      return send(200, data, 'text/plain; charset=utf-8');
    }
    if (name === 'config.json' || name === 'status.json') {
      const isStatus = name === 'status.json';
      const probeId = !isStatus ? req.headers['x-swg-boot'] : undefined;
      if (aborted()) return true;
      let info;
      try {
        if (probeId !== undefined) {
          const chosen = await selection();
          if (aborted()) return true;
          if (!chosen) {
            info = { ready: false, edition: null, profileNamespace: null };
          } else {
            const snap = await readLaunch(chosen);
            if (aborted()) return true;
            const matched = Boolean(packet && packet.bootId === probeId && packet.fingerprint === snap.fingerprint);
            // The enrolled browser echoes its original catalog on the last
            // probe. Recheck the winners after any optional OPFS copy or
            // sign-in delay, without retiring another tab's live catalog.
            const mounted = req.headers['x-swg-catalog'];
            if (snap.galaxy && mounted !== undefined && (!matched || hasDuplicateHeader(req, 'x-swg-catalog') ||
                mounted !== catalog?.launch || projectPlayerFiles(chosen, snap).launch !== mounted))
              return json(409, { error:'selection' });
            const { cfgs, args, profileNamespace } = snap;
            info = {
              ready: true,
              edition: chosen.edition,
              entry,
              present,
              cfgs,
              args,
              profileNamespace,
              udp: 'ws://' + local + '/udp',
              archives: followGame || !!rows,
              ...(snap.udpAllow.length && { udpAllow: [...snap.udpAllow] }),
              ...(matched && snap.selectedServer && { selectedServer: snap.selectedServer }),
              ...(matched && { bootId: packet.bootId }),
              ...(matched && snap.memory64 && { memory64: true }),
              ...(matched && snap.mods && { outpost: snap.mods.descriptor }),
              ...(matched && snap.galaxy && { admission: snap.galaxy.descriptor }),
            };
          }
        } else {
          info = await launchConfig(local, { commit: !isStatus, aborted });
        }
      } catch (cause) { return json(409, { error: cause?.galaxyError ?? (cause?.code === 'outpost' ? 'outpost' : 'selection') }); }
      if (aborted() || !info) return true;
      if (isStatus) {
        const { ready, edition, cfgs, args, profileNamespace, archives, udp } = info;
        return json(200, { ready, edition, entry, present, cfgs, args, profileNamespace, archivesConfigured: archives, udp, ...(sharedGpu && { sharedGpu: true }) });
      }
      if (!info.ready) return json(200, { ready: false, edition: null, profileNamespace: null });
      let scriptTag;
      if (probeId === undefined) {
        if ((info.outpost || info.admission) && packet?.bootId !== info.bootId) return json(409, { error: 'selection' });
        scriptTag = info.outpost || info.admission ?
          Buffer.from((packet.mods ?? packet.galaxy).context.loaderSha256, 'hex').toString('base64url') : await appTag(entry);
      }
      return send(200, sharedGpu ? { ...info, sharedGpu: true } : info, 'application/json', scriptTag ? { 'X-SWG-Entry-Tag': scriptTag } : {});
    }
    if (name === 'udp-stats.json') return json(200, readUdpStats(udpStats));
    if (name === 'resolve') {
      const query = (req.url ?? '').slice(path.length);
      let params;
      try { params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : ''); } catch { return json(400, { error: 'invalid' }); }
      const host = params.getAll('name');
      if (host.length !== 1 || [...params.keys()].length !== 1 || !validResolveName(host[0])) return json(400, { error: 'invalid' });
      const now = performance.now();
      resolveBucket.tokens = Math.min(RESOLVE_BURST, resolveBucket.tokens + (now - resolveBucket.at) / RESOLVE_REFILL_MS);
      resolveBucket.at = now;
      if (resolveBucket.tokens < 1 || resolveInFlight >= RESOLVE_MAX_IN_FLIGHT) return json(429, { error: 'busy' });
      resolveBucket.tokens -= 1;
      const sel = readSelected();
      const normHost = host[0].toLowerCase().replace(/\.$/, '');
      if (sel && typeof sel.host === 'string' && normHost === sel.host.toLowerCase().replace(/\.$/, '')) {
        if (!relayAccepts(sel.ip)) return json(404, { error: 'unresolved' });
        return json(200, [sel.ip]);
      }
      resolveInFlight += 1;
      let found;
      try {
        let timer;
        const pending = Promise.resolve(resolveHost(normHost, { family: 4, all: true }));
        pending.catch(() => {});
        found = await Promise.race([
          pending,
          new Promise((_, bad) => { timer = setTimeout(() => bad(Error('timeout')), RESOLVE_TIMEOUT_MS); timer.unref?.(); }),
        ]).finally(() => clearTimeout(timer));
      } catch { return json(404, { error: 'unresolved' }); }
      finally { resolveInFlight -= 1; }
      const list = Array.isArray(found)
        ? found.filter(a => a && (a.family === undefined || a.family === 4)).map(a => a.address)
        : [];
      const ok = [...new Set(list.filter(ip => relayAccepts(ip)))].slice(0, RESOLVE_MAX);
      if (!ok.length) {
        const curSel = readSelected();
        if (curSel && typeof onBlockedResolve === 'function') {
          const blockedIp = list.find(ip => typeof ip === 'string' && validHost(ip));
          if (blockedIp) { try { onBlockedResolve(blockedIp); } catch {} }
        }
        return json(404, { error: 'unresolved' });
      }
      return json(200, ok);
    }
    if (app.has(name)) {
      if (aborted()) return true;
      const { path: file, type } = app.get(name);
      let info, handle;
      try {
        info = await lstat(file, { bigint: true });
        if (!info.isFile()) return json(404, { error: 'missing' });
        if (aborted()) return true;
        handle = await open(file, OPEN_READ);
        if (identity(await handle.stat({ bigint: true })) !== identity(info)) {
          await handle.close().catch(() => {});
          return json(409, { error: 'changed' });
        }
      } catch {
        await handle?.close().catch(() => {});
        return json(404, { error: 'missing' });
      }
      if (aborted() || res.headersSent || res.writableEnded) { await handle.close().catch(() => {}); return true; }
      const size = Number(info.size);
      let tag;
      try { tag = await appEntityTag(handle, identity(info), size); }
      catch { await handle.close().catch(() => {}); return json(409, { error: 'changed' }); }
      if (aborted() || res.headersSent || res.writableEnded) { await handle.close().catch(() => {}); return true; }
      // Do not serve a replacement loader or Wasm under an approved launch.
      const build = (packet?.mods ?? packet?.galaxy)?.context;
      const expected = name === entry ? build?.loaderSha256 : name === 'SwgClient.wasm' ? build?.wasmSha256 : null;
      if (expected && tagDigest(tag.slice(1, -1)) !== expected) {
        await handle.close().catch(() => {});
        return json(409, { error: 'changed' });
      }
      if (name === 'SwgClient.wasm') servedBuild = tag.slice(1, 13);
      // Asked for by the tag of its bytes (config.json, X-SWG-Entry-Tag): good for five minutes, so the page's helper threads
      // take the script the page has just loaded instead of asking again, once each. No longer: the headers carry the policy of this server.
      const known = name === entry && qIdx !== -1 && rawUrl.slice(qIdx) === '?v=' + tag.slice(1, -1);
      const cache = { 'Cache-Control': known ? 'private, max-age=300' : 'private, no-cache', ETag: tag };
      if (matchesEntityTag(req.headers['if-none-match'], tag)) {
        await handle.close().catch(() => {});
        if (aborted() || res.headersSent || res.writableEnded) return true;
        res.writeHead(304, { ...headers, ...cache });
        res.end();
        return true;
      }
      let stream;
      try {
        res.writeHead(200, { ...headers, ...cache, 'Content-Type': type, 'Content-Length': size });
        if (size === 0) { await handle.close().catch(() => {}); if (!res.destroyed && !res.writableEnded) res.end(); return true; }
        stream = handle.createReadStream({ start: 0, end: size - 1, autoClose: true });
      } catch (err) {
        await handle.close().catch(() => {});
        throw err;
      }
      const closeStream = () => { if (!stream.destroyed) stream.destroy(); };
      res.once('close', closeStream);
      pipeline(stream, res, err => {
        res.off('close', closeStream);
        closeStream();
        if (err && !res.destroyed) res.destroy();
      });
      return true;
    }
    if (name.startsWith('cfg/')) {
      const cfg = name.slice(4);
      if (cfg !== 'historical.cfg' && !CFG_NAMES.includes(cfg) && !packet?.files.has(cfg)) return json(404, { error: 'missing' });
      if (aborted()) return true;
      let chosen;
      try { chosen = await selection(); } catch { return json(409, { error: 'selection' }); }
      if (aborted()) return true;
      if (!chosen) return json(409, { error: 'gameFiles' });
      const id = req.headers['x-swg-boot'];
      let launch;
      try { launch = id === undefined ? await readLaunch(chosen) : packet; }
      catch { return json(409, { error: 'selection' }); }
      if (aborted()) return true;
      if (!launch || (id !== undefined && launch.bootId !== id)) return json(409, { error: 'selection' });
      const data = launch.files.get(cfg);
      if (!data) return json(404, { error: 'missing' });
      const range = parseRange(req.headers.range, data.length);
      if (!range) return send(416, '', 'text/plain', { 'Content-Range': 'bytes */' + data.length });
      const body = data.subarray(range.start, range.end + 1);
      return send(range.partial ? 206 : 200, body, 'text/plain; charset=utf-8', {
        'Accept-Ranges': 'bytes', ...(range.partial && { 'Content-Range': `bytes ${range.start}-${range.end}/${data.length}` }) });
    }
    if (path.startsWith(ARCHIVE)) {
      const binary = (status, body = EMPTY_BUFFER, extra = {}) => send(status, body, 'application/octet-stream', extra);
      if (req.headers['x-swg-archive'] !== 'range-v1') return binary(403);
      const id = path.slice(ARCHIVE.length);
      if (id === 'manifest') {
        if (req.headers.range !== undefined) return binary(416);
        const expected = req.headers['x-swg-boot'];
        if (expected !== undefined && expected !== packet?.bootId) return binary(409);
        if (aborted()) return true;
        const { catalog: current, error, missing } = await currentCatalog();
        if (aborted()) return true;
        if (error) return json(error === 'noCatalog' ? 503 : 409, { error, ...(missing && { missing }) });
        if (expected !== undefined && expected !== packet?.bootId) return binary(409);
        const { manifest } = current, headers = {};
        if (packet?.galaxy && expected === packet.bootId) headers['X-SWG-Catalog'] = current.launch;
        // What differs from the usual game, for the page's messages (file names only, never a path).
        if (current.notes) headers['X-SWG-Game-Files'] = encodeURIComponent(JSON.stringify(current.notes));
        if (coverage) res.once('finish', () => coverage.start(current, rows, manifest));
        return send(200, manifest, 'application/json', headers);
      }
      if (aborted()) return true;
      let chosen;
      try { chosen = await fastSelection(); } catch { return binary(409); }
      if (aborted()) return true;
      if (!chosen) return binary(409);
      let entry = catalog?.lookup.get(id);
      let readCatalogId = entry ? catalog.catalogId : undefined;
      let readOpts = entry ? catalog.readOpts : undefined;
      if (!entry && ARCHIVE_ID_RE.test(id)) {
        entry = retired.get(id);
        // After a gateway restart nothing is built yet: with stable ids, build the selected
        // folder's catalog once so a running client's ids resolve again.
        if (!entry && !catalog && mint !== randomId && (rows || followGame)) {
          if (warming?.chosen !== chosen) {
            const work = currentCatalog().finally(() => { if (warming?.work === work) warming = undefined; });
            warming = { chosen, work };
          }
          await warming.work;
          entry = catalog?.lookup.get(id);
          readCatalogId = entry ? catalog.catalogId : undefined;
          readOpts = entry ? catalog.readOpts : undefined;
          if (!entry) entry = retired.get(id);
        }
      }
      if (!entry) return binary(404);
      const validRange = parseArchiveRangeInto(req.headers.range, rangeOut);
      const a = rangeOut[0], b = rangeOut[1];
      if (!validRange || b < a || b >= entry.length || b - a >= MAX_RANGE) return binary(416, undefined, { 'Content-Range': 'bytes */' + entry.length });
      if (aborted()) return true;
      if (entry.data) return binary(206, entry.data.subarray(a, b + 1), { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${a}-${b}/${entry.length}` });
      const readLen = b - a + 1;
      let slab = null;
      if (readLen >= ARCHIVE_SLAB_MIN && !poolClosed && res.socket) {
        slab = slabPool.length > 0 ? slabPool.pop() : Buffer.allocUnsafe(MAX_RANGE);
      }
      let slabReleased = false;
      const releaseSlab = () => {
        if (slabReleased || slab === null) return;
        slabReleased = true;
        res.off?.('close', releaseSlab);
        res.off?.('error', releaseSlab);
        const s = slab;
        slab = null;
        if (!poolClosed && slabPool.length < ARCHIVE_SLAB_POOL_MAX) {
          slabPool.push(s);
        }
      };
      let bytes;
      try {
        bytes = await getHandlePool().readAt(entry, a, readLen, slab ? { catalogId: readCatalogId, target: slab } : readOpts);
      } catch {
        releaseSlab();
        return binary(409);
      }
      if (aborted()) { releaseSlab(); return true; }
      // The bytes are valid whatever the current selection: readAt checked the file identity
      // before and after, and the id names exactly that file version.
      try {
        const post = await game.status();
        const postRaw = folderOf(post);
        if (!postRaw) {
          if (!applySelectionState(post, false)) { releaseSlab(); return binary(409); }
        } else if (postRaw !== currentRawFolder) {
          if (!applySelectionState(post, true)) { releaseSlab(); return binary(409); }
        }
      } catch { releaseSlab(); return binary(409); }
      if (coverage) res.once('finish', () => coverage.read(entry, a, b + 1));
      if (aborted() || res.headersSent || res.writableEnded) { releaseSlab(); return true; }
      try {
        if (slab) {
          res.once?.('close', releaseSlab);
          res.once?.('error', releaseSlab);
        }
        res.writeHead(206, {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Security-Policy': cachedCsp,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'private, no-store',
          'Content-Type': 'application/octet-stream',
          'Content-Length': bytes.length,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${a}-${b}/${entry.length}`,
        });
        if (slab) res.end(bytes, releaseSlab);
        else res.end(bytes);
      } catch (err) {
        releaseSlab();
        throw err;
      }
      return true;
    }
    return json(404, { error: 'missing' });
  };
  // The public launcher must use the same decision as the framing policy.
  Object.defineProperty(nativeRoute, 'sharedGpu', { value: sharedGpu });
  // For local approval only. Never include this private context in a response.
  nativeRoute.outpostContext = async () => {
    const chosen = await selection();
    if (!followGame || !chosen) return null;
    const own = playerSettings(chosen.folder, folderNames(chosen.folder));
    return outpostContext(chosen, readSelected(), own, settingsKey(own), hasMemory64());
  };
  nativeRoute.invalidateSelection = () => {
    packet = undefined;
    launchCache = null;
  };
  nativeRoute.close = () => {
    poolClosed = true;
    slabPool.length = 0;
    launchCache = null;
    const closing = [];
    if (handlePool) closing.push(handlePool.closeAll());
    if (warmTask) closing.push(warmTask);
    return closing.length ? Promise.all(closing).then(() => undefined) : Promise.resolve();
  };
  return nativeRoute;
}
