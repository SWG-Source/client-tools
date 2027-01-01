// File I/O only for explicit CLI inputs. TRE indexes never name filesystem
// objects to open. A loose provider resolves only requested virtual names.
import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { createArchiveHandlePool, formatStamp } from '../../lib/native-archive-handles.js';
import { readTreIndex, TreIndexError } from '../../public/outpost/tools/tre-format.mjs';
import { members } from './appearance-formats.mjs';

const MiB = 1024 * 1024;
export const limits = {
  sources: 16, records: 500_000, directoryEntries: 200_000,
  memberBytes: 16 * MiB, payloadBytes: 96 * MiB, resources: 192, edges: 512, depth: 10
};
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Historical input fingerprints only. Never use these for stock resources,
// build compatibility, author identity or permission to redistribute assets.
export const legacy = {
  zipSha256: '1f5d1af56546cd07684da85fbb8950af28f46eae05af7359362a95fbea59e38f',
  memberSha256: 'bbda613b6ec5c995b93d07eb36ae632b92f41c62d1ddaf0c63b42b83655e72d4',
  bytes: 81
};

class InputError extends Error {}
function requireInput(ok, message) { if (!ok) throw new InputError(message); }
export function inputIssue(error) {
  if (error instanceof InputError || error instanceof TreIndexError) return error.message;
  return 'Cannot read a stable regular file or directory. Check permissions, links and ongoing changes.';
}

// The 904-byte original is the only ZIP handled here. Check the entire file
// before consulting any ZIP field. No extraction or general ZIP importer.
function legacyZip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  requireInput(end >= 0 && end + 22 <= bytes.length && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length &&
    bytes.readUInt16LE(end + 10) === 4,
    'Unexpected ZIP directory.');
  let pos = bytes.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < 4; i++) {
    requireInput(bytes.readUInt32LE(pos) === 0x02014b50, 'Invalid ZIP entry.');
    const method = bytes.readUInt16LE(pos + 10), packed = bytes.readUInt32LE(pos + 20);
    const length = bytes.readUInt32LE(pos + 24), nameSize = bytes.readUInt16LE(pos + 28);
    const local = bytes.readUInt32LE(pos + 42);
    const name = bytes.toString('latin1', pos + 46, pos + 46 + nameSize).replaceAll('\\', '/');
    pos += 46 + nameSize + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    if (name.endsWith('/')) continue;
    const member = members.find(m => 'EwokHeadSnowballs/' + m.path === name);
    requireInput(member && !files.has(member.path) && length === legacy.bytes &&
      bytes.readUInt32LE(local) === 0x04034b50 && (method === 0 || method === 8),
      'Unexpected ZIP member.');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const raw = bytes.subarray(start, start + packed);
    files.set(member.path, method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: length }));
  }
  requireInput(files.size === 2 && pos === end, 'Missing legacy ZIP members.');
  return files;
}

export function openInputs() {
  const pool = createArchiveHandlePool({ maxHandles: 4, maxReadBytes: limits.memberBytes, verifyPathOnRead: true });
  let entries = 0, records = 0, remaining = limits.payloadBytes;
  const directories = new Map(), stamps = new Map();

  async function inspect(path) {
    const stat = await lstat(path, { bigint: true });
    requireInput((stat.isDirectory() || (stat.isFile() && stat.nlink === 1n)) && await realpath(path) === path,
      'Use a real directory or regular file without links or filesystem aliases.');
    const stamp = stat.isFile() ? formatStamp(stat) : [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
    requireInput(!stamps.has(path) || stamps.get(path) === stamp, 'The source changed during inspection.');
    stamps.set(path, stamp);
    return { path, stamp, length: Number(stat.size), directory: stat.isDirectory() };
  }

  // Resolve the enclosing directory once (for example /tmp on macOS).
  // The chosen root itself and every resource beneath it must be direct.
  async function inputRoot(input) {
    const path = resolve(input);
    return inspect(join(await realpath(dirname(path)), basename(path)));
  }

  async function names(path) {
    if (directories.has(path)) return directories.get(path);
    requireInput((await inspect(path)).directory, 'Expected a directory.');
    const result = new Map();
    for await (const entry of await opendir(path)) {
      requireInput(++entries <= limits.directoryEntries, 'The directory scan exceeded 200,000 entries.');
      const key = entry.name.replace(/[A-Z]/g, c => c.toLowerCase());
      result.set(key, result.has(key) ? null : entry.name);
    }
    directories.set(path, result);
    return result;
  }

  async function lookup(folder, path) {
    let physical = folder;
    for (const part of path.split('/')) {
      const name = (await names(physical)).get(part);
      if (name === undefined) return null;
      requireInput(name !== null, 'Two directory entries share a folded name.');
      physical = join(physical, name);
    }
    const file = await inspect(physical);
    requireInput(!file.directory, 'Expected a regular resource file.');
    return file;
  }

  async function read(file, entry = { offset: 0, stored: file.length, size: file.length, method: 0 }) {
    const { offset, stored, size, method } = entry;
    const cost = Math.max(stored, size);
    requireInput(cost > 0 && cost <= limits.memberBytes && offset + stored <= file.length,
      'Resource is empty, outside its container or over 16 MiB.');
    requireInput(cost <= remaining, 'The 96 MiB resource budget is exhausted.');
    remaining -= cost;
    const bytes = await pool.readAt(file, offset, stored);
    const result = method === 0 ? bytes : inflateSync(bytes, { maxOutputLength: size });
    requireInput(result.length === size, 'Decoded resource size differs from the index.');
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  }

  async function pair(input) {
    const root = await inputRoot(input);
    if (!root.directory) {
      requireInput(root.length === 904, 'Supply the original 904-byte EwokHeadSnowballs.zip or a folder.');
      const bytes = await read(root);
      const sha256 = digest(bytes);
      requireInput(sha256 === legacy.zipSha256, 'Unrecognized ZIP digest. Supply the reviewed archive or a folder.');
      return { kind: 'original ZIP', sha256, files: legacyZip(bytes), extra: false };
    }

    let dir = root.path, extra = false;
    // Support either the archive's wrapper or its unpacked content root.
    for (const key of ['ewokheadsnowballs', 'appearance']) {
      const list = await names(dir);
      if (!list.has(key)) continue;
      requireInput(list.get(key), 'Ambiguous pair directory.');
      extra ||= list.size !== 1;
      dir = join(dir, list.get(key));
    }
    const contents = await names(dir);
    const files = new Map(), issues = new Map();
    for (const { path } of members) {
      try {
        const file = await lookup(dir, path.slice('appearance/'.length));
        if (!file) continue;
        requireInput(file.length <= 4096, 'Expected a small APT redirect, up to 4 KiB.');
        files.set(path, await read(file));
      } catch (error) {
        issues.set(path, inputIssue(error));
      }
    }
    const expected = new Set(members.map(row => basename(row.path)));
    return { kind: 'folder', files, issues, extra: extra || [...contents.keys()].some(name => !expected.has(name)) };
  }

  async function source(input, id) {
    const root = await inputRoot(input);
    if (root.directory) {
      return {
        info: { id, kind: 'loose root' },
        async get(path) {
          const file = await lookup(root.path, path);
          return file && { bytes: await read(file) };
        }
      };
    }

    requireInput(root.length >= 36 && root.length <= 0x7fffffff, 'Expected a TREE archive up to 2 GiB minus one byte.');
    const file = await openAsBlob(root.path);
    const header = Buffer.from(await file.slice(0, 36).arrayBuffer());
    const magic = header.toString('latin1', 0, 8);
    requireInput(magic === 'EERT4000' || magic === 'EERT5000',
      'Use a TREE 0004 or 0005 archive. Supply TOC or TREE 0006 resources as a loose root.');
    records += header.readUInt32LE(8);
    requireInput(records <= limits.records, 'The selected archives exceed 500,000 index entries in total.');
    const index = await readTreIndex(file);
    await inspect(root.path);
    requireInput(index.sorted && !index.crcErrors, 'Unsorted TREE index or inconsistent path CRCs.');
    return {
      info: { id, kind: 'TREE ' + index.version, entries: index.count },
      async get(path) {
        const row = index.entries.get(path);
        if (!row) return null;
        if (row.marker) return { marker: row.marker };
        return { bytes: await read(root, row) };
      }
    };
  }

  return {
    pair, source,
    async confirm() { for (const path of stamps.keys()) await inspect(path); },
    close: () => pool.closeAll()
  };
}
