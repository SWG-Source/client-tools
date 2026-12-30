#!/usr/bin/env node
// Generate the verified list of game archives (indices.json),
// strictly validated against lib/native-app.js parsePins().
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classicRole, STOCK_CONFIGS } from '../lib/classic-files.js';
import { classicSearchPriority } from '../lib/player-archives.js';
import { parsePins } from '../lib/native-app.js';
import { parseUniqueJson } from '../lib/unique-json.js';
import { MAX_HEAD_BYTES, normalizeArchiveRelPath, parseSharedFileCfg, validateArchiveMagic } from '../lib/native-archives.js';
import { discoverCfgIncludes, sameRealPath } from '../lib/native-cfg-includes.js';

const INT_MAX = 2147483647;
const MAX_INDEX = 8 * 1024 * 1024;
const MAX_PIN_FILE = 512 * 1024;
const HEAD_BYTES = 36;
const MAGIC_TRE5 = Buffer.from('EERT5000', 'ascii');
const MAGIC_TRE6 = Buffer.from('EERT6000', 'ascii');
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const stamp = s => [s.dev, s.ino, s.mode, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(':');

function redactSecrets(text) {
  return String(text ?? '')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, url => {
      const schemeEnd = url.indexOf('://') + 3;
      let rest = url.slice(schemeEnd);
      const slash = rest.search(/[/\\?#]/);
      const authority = slash >= 0 ? rest.slice(0, slash) : rest;
      const at = authority.lastIndexOf('@');
      if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
      const qf = rest.search(/[?#]/);
      if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
      return url.slice(0, schemeEnd) + rest;
    })
    .replace(/(?<![^\s@:/'"`<>])[^\s@:/'"`<>]+:[^\s@:/'"`<>]+@/g, '[REDACTED]@')
    .replace(/((?:Authorization|Proxy-Authorization)\s*:\s*)(?:(?:Basic|Bearer|Digest|Token|ApiKey)\s+)?[^\r\n]+/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:(?:Set-)?Cookie|X-Api-Key|Api-Key|token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token)"\s*:\s*")(?:\\.|[^\r\n"\\])*/gi, '$1[REDACTED]')
    .replace(/((?:(?:Set-)?Cookie|X-Api-Key|Api-Key|token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token)'\s*:\s*')(?:\\.|[^\r\n'\\])*/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[\x7b<,;]|--)((?:token|access_token|auth|key|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])\x7d]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\r\n'"`<>]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/]|\\\\)(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'")
    .replace(/(^|[\s'"`(\[\x7b<=,:;])(?:(?:\/{3,}|\/(?!\/))[^\r\n/<>]+\/[^\r\n<>]*|[A-Za-z]:[\\/][^\r\n<>]*|\\\\[^\r\n\\<>]+\\[^\r\n<>]*)/g, '$1[PATH]');
}

function parseArgs(argv) {
  const options = new Set(['base-indices', 'stock-dir', 'hash-dir', 'out-indices']);
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (!arg.startsWith('--') || !options.has(key)) throw Error('Unknown pin option: ' + redactSecrets(arg));
    if (!val || val.startsWith('--') || val.includes('\0')) throw Error(`Missing value for --${key}`);
    if (Object.hasOwn(out, key)) throw Error('Duplicate pin option: ' + redactSecrets(arg));
    out[key] = val;
    i++;
  }
  return out;
}

function readRegularBytes(path, maxBytes, label) {
  const abs = resolve(path);
  const before = lstatSync(abs, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || !sameRealPath(abs, realpathSync.native(abs))) {
    throw Error(`${label} is not a regular file: ${basename(path)}`);
  }
  if (before.size > BigInt(maxBytes)) throw Error(`${label} exceeds size limit (${maxBytes} bytes): ${basename(path)}`);
  const fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let hasError = false;
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n) throw Error(`${label} is not a regular file: ${basename(path)}`);
    if (stamp(st) !== stamp(before)) throw Error(`${label} changed during read: ${basename(path)}`);
    if (st.size > BigInt(maxBytes)) throw Error(`${label} exceeds size limit (${maxBytes} bytes): ${basename(path)}`);
    const buf = Buffer.allocUnsafe(Number(st.size) + 1);
    let total = 0;
    while (total < buf.length) {
      const got = readSync(fd, buf, total, buf.length - total, total);
      if (got <= 0) break;
      total += got;
    }
    if (total > maxBytes) throw Error(`${label} exceeds size limit (${maxBytes} bytes): ${basename(path)}`);
    const afterFd = fstatSync(fd, { bigint: true });
    const afterPath = lstatSync(abs, { bigint: true });
    if (stamp(afterFd) !== stamp(before) || stamp(afterPath) !== stamp(before) ||
        BigInt(total) !== before.size || !sameRealPath(abs, realpathSync.native(abs))) {
      throw Error(`${label} changed during read: ${basename(path)}`);
    }
    return buf.subarray(0, total);
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function readRegularText(path, maxBytes, label) {
  return UTF8_FATAL.decode(readRegularBytes(path, maxBytes, label));
}

function readSliceFd(fd, name, offset, length, fileSize) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
    throw Error(`Invalid read bounds for ${name}`);
  }
  if (BigInt(offset) + BigInt(length) > fileSize) {
    throw Error(`Short read on ${name} at offset ${offset}`);
  }
  const buf = Buffer.allocUnsafe(length);
  for (let n = 0; n < length;) {
    const got = readSync(fd, buf, n, length - n, offset + n);
    if (got <= 0) throw Error(`Short read on ${name} at offset ${offset + n}`);
    n += got;
  }
  return buf;
}

// The archive head pin identifies the mount. A persistent local copy needs the
// identity of every byte, including payloads outside the TRE index. Hash only
// the selected flat files, in one pass, without allocating a shard-sized buffer.
function pinFiles(dir, rows, inputs) {
  const root = realpathSync.native(resolve(dir));
  const scratch = Buffer.allocUnsafe(1024 * 1024);
  for (const row of rows) {
    const file = join(root, row.name);
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(row.bytes) || !sameRealPath(file, realpathSync.native(file)))
      throw Error('Invalid archive for whole-file pin: ' + row.name);
    inputs.add(process.platform === 'win32' ? file.toLowerCase() : file);
    inputs.add(`${before.dev}:${before.ino}`);
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let hasError = false;
    try {
      const changed = () => Error('Archive changed during whole-file pinning: ' + row.name);
      if (stamp(fstatSync(fd, { bigint: true })) !== stamp(before)) throw changed();
      const whole = createHash('sha256');
      const head = row.head === row.bytes ? null : createHash('sha256');
      const index = Object.hasOwn(row, 'indexHash') && row.indexHash ? createHash('sha256') : null;
      let start, end;
      for (let pos = 0; pos < row.bytes;) {
        const n = Math.min(scratch.length, row.bytes - pos);
        for (let used = 0; used < n;) {
          const got = readSync(fd, scratch, used, n - used, pos + used);
          if (got <= 0) throw changed();
          used += got;
        }
        const chunk = scratch.subarray(0, n);
        whole.update(chunk);
        if (head && pos < row.head) head.update(chunk.subarray(0, row.head - pos));
        if (index) {
          if (pos === 0) {
            start = chunk.readUInt32LE(12);
            const size = chunk.readUInt32LE(20) + chunk.readUInt32LE(28);
            end = start + size;
            if (row.head < 32 || start < HEAD_BYTES || !size || size > MAX_INDEX || end > row.bytes)
              throw Error('Invalid archive index for whole-file pin: ' + row.name);
          }
          if (pos < end && pos + n > start) index.update(chunk.subarray(Math.max(start - pos, 0), end - pos));
        }
        pos += n;
      }
      if (stamp(fstatSync(fd, { bigint: true })) !== stamp(before) ||
          stamp(lstatSync(file, { bigint: true })) !== stamp(before) || !sameRealPath(file, realpathSync.native(file))) throw changed();
      const digest = whole.digest('hex');
      if ((head ? head.digest('hex') : digest) !== row.sha256 || (index && index.digest('hex') !== row.indexHash) ||
          (Object.hasOwn(row, 'fileSha256') && row.fileSha256 !== undefined && row.fileSha256 !== digest))
        throw Error('Archive differs from existing pin: ' + row.name);
      row.fileSha256 = digest;
    } catch (err) {
      hasError = true;
      throw err;
    } finally {
      try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
    }
  }
}

// One TREE archive: header and index pins, no payload read. An archive reached only through a
// TOC (`member`) is pinned by its header: a TREE 0006 file has no index of its own.
function readTreRow(dir, name, role, inputs, member = false) {
  const full = join(dir, name);
  const stat = lstatSync(full, { bigint: true });
  if (!stat.isFile() || !sameRealPath(full, realpathSync.native(full)) || stat.nlink !== 1n) throw Error(`Not a regular file: ${basename(full)}`);
  inputs?.add(process.platform === 'win32' ? full.toLowerCase() : full);
  inputs?.add(`${stat.dev}:${stat.ino}`);
  const bytes = Number(stat.size);
  if (stat.size !== BigInt(bytes) || bytes < HEAD_BYTES || bytes > INT_MAX) throw Error(`TRE size out of bounds (${bytes}): ${name}`);
  const beforeStamp = stamp(stat);
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let head, indexBuf;
  let hasError = false;
  try {
    const fdBefore = fstatSync(fd, { bigint: true });
    if (!fdBefore.isFile() || fdBefore.nlink !== 1n || stamp(fdBefore) !== beforeStamp) {
      throw Error(`TRE changed during read: ${name}`);
    }
    head = readSliceFd(fd, name, 0, HEAD_BYTES, fdBefore.size);
    if (!head.subarray(0, 8).equals(MAGIC_TRE5) && !(member && head.subarray(0, 8).equals(MAGIC_TRE6))) throw Error(`Invalid TRE magic in ${name}: ${head.subarray(0, 8).toString('latin1').replace(/[^\x20-\x7e]/g, '?')}`);
    if (!member) {
      const indexOffset = head.readUInt32LE(12);
      const indexSize = head.readUInt32LE(20) + head.readUInt32LE(28);
      if (indexOffset < HEAD_BYTES || indexSize <= 0 || indexSize > MAX_INDEX || indexOffset + indexSize > bytes) {
        throw Error(`TRE index out of bounds in ${name}: offset=${indexOffset} size=${indexSize} bytes=${bytes}`);
      }
      indexBuf = readSliceFd(fd, name, indexOffset, indexSize, fdBefore.size);
    }
    const fdAfter = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(full, { bigint: true });
    if (stamp(fdAfter) !== beforeStamp || stamp(pathAfter) !== beforeStamp || !sameRealPath(full, realpathSync.native(full))) {
      throw Error(`TRE changed during read: ${name}`);
    }
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
  return {
    name,
    role,
    priority: null,
    bytes,
    head: HEAD_BYTES,
    sha256: sha256(head),
    ...(indexBuf && { indexHash: sha256(indexBuf) }),
  };
}

// Archives of a SKU TOC with the byte count each must have at least. A 36-byte header (record
// count at 12, archive count at 28, name table size at 32) precedes the NUL-terminated archive
// names and the 24-byte records. Same layout as indexToc() in lib/assets.js.
function tocArchives(toc, label) {
  const malformed = why => Error(`Malformed ${label}: ${why}`);
  const magic = validateArchiveMagic(toc, 'toc', toc.length, { validateIndexBounds: true });
  if (!magic.ok) throw malformed(magic.reason);
  const start = 36 + toc.readUInt32LE(32), end = start + toc.readUInt32LE(12) * 24;
  if (end > toc.length) throw malformed('records run past the end of the file');
  const names = toc.toString('latin1', 36, start).split('\0');
  if (names.pop() !== '' || !names.length || names.length !== toc.readUInt32LE(28))
    throw malformed('archive names do not match their count');
  const archives = names.map(raw => {
    const norm = normalizeArchiveRelPath(raw, { expectedKind: 'tre' });
    if (!norm.ok || norm.parts.length !== 1) throw malformed('invalid archive name');
    return { name: norm.name, minBytes: 0 };
  });
  for (let at = start; at < end; at += 24) {
    const archive = archives[toc.readUInt16LE(at + 2)];
    if (!archive) throw malformed('record without an archive');
    const length = toc.readUInt32LE(at + 16);
    const packed = toc[at] === 0 ? length : toc.readUInt32LE(at + 20) || length;
    if (packed) archive.minBytes = Math.max(archive.minBytes, toc.readUInt32LE(at + 12) + packed);
  }
  return archives;
}

// The stock config chain chooses the mounts. A directly mounted archive with
// a server-specific name belongs to Source. TOC members inherit their table's
// role, with stock taking precedence for files required by both catalogs.
const mountRole = name => classicRole(name) ?? 'source';

function scanStockDir(dir, inputs) {
  let root;
  try {
    root = realpathSync.native(resolve(dir));
    if (!lstatSync(root).isDirectory()) throw Error('not a directory');
  } catch {
    throw Error('--stock-dir is not a readable game folder. Check the path, and put it in quotes if it contains spaces.');
  }
  const onDisk = new Set(readdirSync(root));
  const protect = name => {
    const full = join(root, name);
    const stat = lstatSync(full, { bigint: true });
    inputs.add(process.platform === 'win32' ? full.toLowerCase() : full);
    inputs.add(`${stat.dev}:${stat.ino}`);
  };

  const found = discoverCfgIncludes(root, { seeds: ['client.cfg'], rejectHardlinks: false, includeBuffers: true });
  if (found.missing.some(row => row.relPath === 'client.cfg')) throw Error('No client.cfg in --stock-dir. Choose the folder of the installed game, the one with client.cfg and sku0_client.toc.');
  // Only stock include paths count. A stock file first seen via custom.cfg may
  // also have a direct include from client.cfg, so check the entire chain.
  const settings = new Map(found.files
    .filter(file => STOCK_CONFIGS.includes(file.relPath.toLowerCase()))
    .map(file => [file.relPath, file.buffer]));
  const { maxSearchPriority: max, active } = classicSearchPriority(settings);
  const extraCfgs = new Set(found.files.map(file => file.relPath).filter(name => !active.has(name)));
  const problems = [
    ...found.rejected.map(row => [row.relPath ?? row.raw, row.reason, row.includedBy]),
    ...found.cycles.map(row => [row.relPath, 'include cycle', row.includedBy]),
  ].filter(([, , by]) => !extraCfgs.has(by));
  if (problems.length) {
    const [name, reason, by] = problems[0];
    throw Error(`Cannot read configuration${by ? ` included by ${by}` : ''} (${reason}): ${name}`);
  }
  for (const row of found.missing) {
    if (!extraCfgs.has(row.includedBy)) console.error(`Note: ${row.includedBy} includes ${row.relPath}, which does not exist`);
  }
  if (extraCfgs.size) console.error(`Note: skipped added settings ${[...extraCfgs].join(', ')}`);

  const mounts = new Map();
  for (const file of found.files) {
    protect(file.relPath);
    if (extraCfgs.has(file.relPath)) continue;
    const parsed = parseSharedFileCfg(file.buffer, { source: file.relPath });
    if (parsed.rejected.length) {
      const { rawPath, reason } = parsed.rejected[0];
      throw Error(`Invalid mount in ${file.relPath} (${reason}): ${rawPath}`);
    }
    for (const entry of parsed.entries) {
      const norm = normalizeArchiveRelPath(entry.rawPath, { expectedKind: entry.kind });
      const reason = !norm.ok ? norm.reason : norm.parts.length !== 1 ? 'archives must be directly in the game folder'
        : entry.priority > 99 ? 'priority is above 99' : null;
      if (reason) throw Error(`Invalid mount in ${file.relPath} (${reason}): ${entry.rawPath}`);
      const earlier = mounts.get(norm.name);
      if (earlier) throw Error(`Duplicate mount of ${norm.name}: ${earlier.key} in ${earlier.source} and ${entry.key} in ${file.relPath}`);
      mounts.set(norm.name, entry);
    }
  }
  for (const [name, entry] of mounts) {
    if (entry.priority > max)
      throw Error(`Unreachable mount of ${name} in ${entry.source}: priority ${entry.priority} is above maxSearchPriority ${max}`);
  }

  // Name every missing archive at once, before reading any.
  const requirePresent = entries => {
    const missing = [];
    for (const [name, source] of entries) {
      if (onDisk.has(name)) continue;
      const other = [...onDisk].find(file => file.toLowerCase() === name);
      if (!other) missing.push(`${name} (named in ${source})`);
      else if (process.platform !== 'win32') throw Error(`Archive file names must be lower case: rename ${other} to ${name}`);
    }
    if (missing.length) {
      throw Error('Missing from the game folder: ' + missing.slice(0, 10).join(', ') +
        (missing.length > 10 ? ` and ${missing.length - 10} more` : ''));
    }
  };

  const tocs = [...mounts].filter(([, mount]) => mount.kind === 'toc').sort(([, a], [, b]) => a.priority - b.priority);
  const trees = [...mounts].filter(([, mount]) => mount.kind === 'tre').sort(([, a], [, b]) => b.priority - a.priority);
  if (!tocs.length) throw Error('No searchTOC mount in client.cfg or the files it includes');
  requirePresent([...tocs, ...trees].map(([name, mount]) => [name, mount.source]));

  const rows = [];
  const members = new Map();
  for (const [name, { priority }] of tocs) {
    protect(name);
    const role = mountRole(name);
    const toc = readRegularBytes(join(root, name), MAX_HEAD_BYTES, 'Archive table');
    for (const archive of tocArchives(toc, name)) {
      const known = members.get(archive.name);
      if (known) {
        if (role === 'stock') known.role = 'stock';
        if (known.minBytes < archive.minBytes) {
          known.minBytes = archive.minBytes;
          known.source = name;
        }
      } else members.set(archive.name, { minBytes: archive.minBytes, source: name, role });
    }
    rows.push({ name, role, priority, bytes: toc.length, head: toc.length, sha256: sha256(toc) });
  }
  requirePresent([...members].map(([name, member]) => [name, member.source]));
  for (const [name, { minBytes, source, role }] of members) {
    const mount = mounts.get(name);
    const memberRole = mount && mountRole(name) === 'stock' ? 'stock' : role;
    const row = readTreRow(root, name, memberRole, inputs, !mount);
    if (row.bytes < minBytes) throw Error(`Incomplete archive ${name}: ${source} needs ${minBytes} bytes, found ${row.bytes}`);
    rows.push({ ...row, priority: mount?.priority ?? null });
  }
  for (const [name, { priority }] of trees) {
    if (!members.has(name)) rows.push({ ...readTreRow(root, name, mountRole(name), inputs), priority });
  }
  return rows;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args['out-indices']) {
    throw Error('Usage: generate-native-pins.mjs (--base-indices <file> | --stock-dir <game-dir>) [--hash-dir <game-dir>] --out-indices <file>');
  }

  const archiveInputs = new Set();
  if (args['stock-dir'] && args['base-indices']) throw Error('Use --stock-dir or --base-indices, not both');
  if (!args['stock-dir'] && !args['base-indices']) throw Error('Give the game folder with --stock-dir, or an existing list with --base-indices');
  const outputs = [];
  const indexRows = [];
  if (args['base-indices']) {
    const baseText = readRegularText(args['base-indices'], MAX_PIN_FILE, 'Base indices');
    let rawBase;
    try {
      rawBase = parseUniqueJson(baseText);
    } catch (err) {
      if (err instanceof SyntaxError) throw Error('Base indices contains invalid JSON');
      throw Error('Base indices contains invalid JSON number or duplicate key');
    }
    if (Array.isArray(rawBase)) {
      for (const row of rawBase) {
        if (row && typeof row === 'object' && !Array.isArray(row) &&
            (Object.hasOwn(row, '__proto__') || Object.hasOwn(row, 'constructor') || Object.hasOwn(row, 'prototype'))) {
          throw Error('invalid archive pin');
        }
      }
    }
    // Saved catalogs declare their own roles, including for custom server files.
    indexRows.push(...parsePins(baseText));
  }
  if (args['stock-dir']) {
    indexRows.push(...scanStockDir(args['stock-dir'], archiveInputs));
  }
  let serialized = JSON.stringify(indexRows, null, 2) + '\n';
  if (Buffer.byteLength(serialized) > MAX_PIN_FILE) throw Error('Indices catalog exceeds the size limit');
  const validated = parsePins(serialized);
  if (args['hash-dir']) {
    pinFiles(args['hash-dir'], validated, archiveInputs);
    serialized = JSON.stringify(validated, null, 2) + '\n';
    if (Buffer.byteLength(serialized) > MAX_PIN_FILE) throw Error('Whole-file pins exceed the catalog size limit');
    parsePins(serialized);
  }
  outputs.push(['indices', serialized, validated.length]);

  // Validate all selections and output targets before writing.
  const targets = [];
  const canonicalPaths = new Set();
  const existingIds = new Set();
  for (const [kind, bytes, count] of outputs) {
    const path = args['out-' + kind];
    const abs = resolve(path);
    let realParent;
    try {
      realParent = realpathSync.native(dirname(abs));
    } catch {
      throw Error(`Output directory is invalid or unavailable for --out-${kind}. Choose a folder that exists; ${kind}.json normally goes beside SwgClient.mjs.`);
    }
    const target = join(realParent, basename(abs));
    const targetKey = process.platform === 'win32' ? target.toLowerCase() : target;
    if (archiveInputs.has(targetKey)) throw Error('Refusing to overwrite a pinned archive');
    if (canonicalPaths.has(targetKey)) throw Error('Use separate paths for each pin list');
    canonicalPaths.add(targetKey);
    const existing = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (existing?.isSymbolicLink()) throw Error(`Refusing to write through symlink: ${basename(path)}`);
    if (existing && !existing.isFile()) throw Error(`Refusing to write to non-regular file: ${basename(path)}`);
    if (existing) {
      const id = `${existing.dev}:${existing.ino}`;
      if (archiveInputs.has(id)) throw Error('Refusing to overwrite a pinned archive');
      if (existingIds.has(id)) throw Error('Use separate paths for each pin list');
      existingIds.add(id);
    }
    targets.push({ kind, path, target, realParent, bytes, count });
  }
  for (const { kind, path, target, realParent, bytes, count } of targets) {
    const temp = join(realParent, `.${basename(target)}.pending-${randomUUID()}`);
    const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o644);
    let renamed = false;
    try {
      let writeErr;
      try {
        writeFileSync(fd, bytes, 'utf8');
        fsyncSync(fd);
      } catch (err) {
        writeErr = err;
        throw err;
      } finally {
        try { closeSync(fd); } catch (closeErr) { if (!writeErr) throw closeErr; }
      }
      renameSync(temp, target);
      renamed = true;
    } finally {
      if (!renamed) {
        try { unlinkSync(temp); } catch {}
      }
    }
    console.log(`${kind}: wrote ${count} validated rows -> ${path}`);
  }
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof SyntaxError ? 'Invalid JSON input.' : redactSecrets(err?.message ?? String(err)));
    process.exitCode = 1;
  }
}
