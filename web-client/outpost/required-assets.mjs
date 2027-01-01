// Operator admission reads only the installed data selected by the Web gateway.
// A signed virtual name is a lookup key. It is never a filesystem path.
import { createHash } from 'node:crypto';
import { lstatSync, openAsBlob, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { createInflate } from 'node:zlib';
import { createArchiveHandlePool, formatStamp } from '../lib/native-archive-handles.js';
import { playerSearch } from '../lib/player-search.js';
import { sameRealPath } from '../lib/native-cfg-includes.js';
import { ARCHIVE_NAME, SETTINGS_NAME, folderNames, looseFiles, playerArchives, realFile } from '../lib/player-archives.js';
import { readTreIndex } from '../public/outpost/tools/tre-format.mjs';

const WORK = 'outpost-required-assets-v1';
const MiB = 1024 ** 2;
const MAX_MEMBER = 512 * MiB;
const MAX_TOTAL = 8192 * MiB;
const MAX_ROWS = 1024;
const PATH = /^(?:appearance|object|texture|shader|datatables|string|mesh|skeleton|animation|effect|ui|terrain|cockpit|clientdata|misc|sample)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:iff|stf|dds|tga|msh|apt|lod|sat|skt|mgn|ans|sht|prt|pob|trn|flr|cdf|wav)$/;
const virtual = s => typeof s === 'string' && s.length <= 259 && PATH.test(s);
const hash = data => createHash('sha256').update(data).digest('hex');
const record = (path, state, reason) => ({ path, state, ...(reason && { reason }) });
const unchecked = (members, reason) => ({
  ok: false, records: members.map(({ path }) => record(path, 'unchecked', reason)), reason,
});

class Hold extends Error {}
function requireFact(condition, reason) {
  if (!condition) throw new Hold(reason);
}
const reasonOf = (error, fallback) => error instanceof Hold ? error.message : fallback;

function request({ folder, settings, mounts, members, sku }) {
  requireFact(typeof folder === 'string' && isAbsolute(folder) && !folder.includes('\0'), 'installation');
  requireFact(settings instanceof Map && settings.has('client.cfg') && settings.size <= 33, 'settings');
  const cfg = [];
  for (const [name, bytes] of settings) {
    requireFact(typeof name === 'string' && SETTINGS_NAME.test(name) && !name.includes('..') &&
      Buffer.isBuffer(bytes) && bytes.length <= MiB, 'settings');
    cfg.push([name, bytes]);
  }
  requireFact(Array.isArray(mounts?.rows) && mounts.rows.length > 0 && mounts.rows.length <= 512, 'mounts');
  const rows = mounts.rows.map(({ name, path, priority }) => {
    requireFact(typeof name === 'string' && ARCHIVE_NAME.test(name) && !name.includes('..') &&
      typeof path === 'string' && isAbsolute(path) && path.length <= 4096 &&
      (priority === null || (Number.isInteger(priority) && priority >= 0 && priority <= 99)), 'mounts');
    return { name, path, priority };
  });
  requireFact(Array.isArray(sku) && sku.length > 0 && sku.length <= 4 && new Set(sku).size === sku.length &&
    sku.every(id => Number.isInteger(id) && id >= 0 && id <= 3), 'sku');
  requireFact(Array.isArray(members) && members.length > 0 && members.length <= MAX_ROWS, 'members');
  const keys = new Set();
  let total = 0;
  const pins = Array.from(members, ({ path, bytes, sha256 }) => {
    requireFact(virtual(path) && !keys.has(path) && Number.isSafeInteger(bytes) &&
      bytes >= 1 && bytes <= MAX_MEMBER && (total += bytes) <= MAX_TOTAL &&
      typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256), 'members');
    keys.add(path);
    return { path, bytes, sha256 };
  });
  return { task: WORK, folder, cfg, rows, members: pins, sku: [...sku] };
}

function identity({ folder, cfg, rows, members, sku }) {
  return hash(JSON.stringify([folder, cfg.map(([name, data]) => [name, hash(data)]), rows, members, sku]));
}

function stamp(path) {
  const stat = lstatSync(path, { bigint: true });
  requireFact(stat.isFile() && sameRealPath(path, realpathSync.native(path)), 'source-changed');
  return { length: Number(stat.size), stamp: formatStamp(stat) };
}

function inventory(input, settings, paths) {
  const root = realpathSync.native(input.folder);
  const names = folderNames(root);
  const mounted = playerArchives(root, names, settings);
  requireFact(!mounted.missing.length && !mounted.skipped.length, 'mounts-incomplete');
  requireFact(mounted.rows.length === input.rows.length, 'mounts-changed');
  const rows = mounted.rows.map((row, i) => {
    // Use the freshly discovered gateway path, never the supplied row.path
    // nor a path from a TOC. An archive alias can point at a stock library.
    const expected = input.rows[i];
    requireFact(row.path === expected.path && row.name === expected.name && row.priority === expected.priority, 'mounts-changed');
    const seen = stamp(row.path);
    requireFact(seen.length >= 36 && seen.length <= 0x7fffffff &&
      (!row.name.endsWith('.toc') || seen.length <= 16 * MiB), 'archive-size');
    return { ...row, ...seen, clash: mounted.clash.includes(row.name) };
  });
  const loose = looseFiles(root, settings, rows);
  requireFact(!loose.more && !loose.skipped.length, 'loose-incomplete');
  const overrides = loose.files.filter(row => paths.has(row.name)).map(row => {
    const rel = relative(root, row.path);
    const outside = !rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
    return outside ? { name: row.name, outside: true } : { ...row, ...stamp(row.path) };
  });
  const config = [...settings.keys()].map(key => {
    const disk = names.get(key);
    if (!disk) return null; // An in-memory launch file can be absent on disk.
    requireFact(disk.length === 1, 'settings-ambiguous');
    return stamp(realFile(root, disk[0]));
  });
  return { root, rows, overrides, config, absent: mounted.absent };
}

// Consume one header and directory at a time. The browser's index reader
// bounds tables, decompression, record lengths and names before lookup.
async function resolve(input, snapshot, pool, layout) {
  const roots = new Map(snapshot.rows.map(row => [row.name, row]));
  const pending = new Set(input.members.map(m => m.path)), found = new Map();
  function finish(path, value) {
    if (pending.delete(path)) found.set(path, value);
  }
  for (const path of layout.preloaded)
    finish(path, record(path, 'unchecked', 'preload'));
  for (const row of snapshot.overrides) {
    finish(row.name, row.outside ? record(row.name, 'unchecked', 'loose-outside') :
      { provider: 'loose', file: row, method: 0, size: row.length, stored: row.length, offset: 0 });
  }

  let records = 0, indexes = 0, metadata = 0, encoded = 0;
  for (const name of layout.order) {
    if (!pending.size) break;
    const row = roots.get(name);
    if (!row && snapshot.absent.includes(name)) continue;
    const toc = name.endsWith('.toc');
    try {
      requireFact(row && row.priority !== null && ++indexes <= 128, 'index-limit');
      requireFact(!row.clash, 'archive-alias');
      const header = await pool.readAt(row, 0, 36);
      records += header.readUInt32LE(toc ? 12 : 8);
      metadata += header.readUInt32LE(toc ? 24 : 32) + (toc ? header.readUInt32LE(32) : 0);
      encoded += header.readUInt32LE(toc ? 16 : 20) + header.readUInt32LE(toc ? 20 : 28) +
        (toc ? header.readUInt32LE(32) : 0);
      requireFact(records <= 1_500_000 && Math.max(encoded, metadata + 24 * records) <= 256 * MiB, 'index-limit');
      const file = await openAsBlob(row.path);
      const index = await readTreIndex(file, { markTocDuplicates: true });
      requireFact(file.size === row.length && stamp(row.path).stamp === row.stamp, 'source-changed');
      requireFact(index.sorted && index.format === (toc ? 'TOC' : 'TREE'), 'index-layout');
      if (toc) {
        requireFact(index.memberNames.every(child => ARCHIVE_NAME.test(child) &&
          child.endsWith('.tre') && roots.has(child)), 'toc-members');
      }
      for (const path of pending) {
        const entry = index.entries.get(path);
        if (!entry || entry.marker === 'unavailable') continue;
        const provider = toc ? 'toc' : 'tre';
        if (entry.marker === 'ambiguous') {
          finish(path, record(path, 'ambiguous', 'duplicate-name'));
        } else if (!entry.crcValid) {
          finish(path, record(path, 'unchecked', 'name-checksum'));
        } else if (entry.marker === 'deleted') {
          // A TREE tombstone is conclusive. Zero size or offset in a TOC
          // instead falls through to the next provider above.
          finish(path, { ...record(path, 'missing', 'deleted'), provider });
        } else {
          const container = toc ? roots.get(entry.member) : row;
          if (!container) finish(path, record(path, 'unchecked', 'toc-members'));
          else if (container.clash) finish(path, record(path, 'ambiguous', 'archive-alias'));
          else finish(path, { ...entry, file: container, provider });
        }
      }
    } catch (error) {
      // A failed higher layer can shadow any still unresolved request. Do
      // not retry against a lower provider, even if its digest would match.
      const reason = reasonOf(error, 'index-unreadable');
      const state = reason === 'archive-alias' ? 'ambiguous' : 'unchecked';
      for (const path of pending) finish(path, record(path, state, reason));
      break;
    }
  }
  for (const path of pending) finish(path, record(path, 'missing'));
  return found;
}

async function payload(pool, pin, winner, budget) {
  const { provider, file, size, offset, stored, method } = winner;
  const { path } = pin;
  try {
    requireFact(stored > 0 && size > 0 && offset >= 0 && offset + stored <= file.length &&
      (method === 0 || method === 2), 'member-range');
    if (provider === 'toc') {
      const header = await pool.readAt(file, 0, 36);
      const magic = header.toString('latin1', 0, 8);
      const end = magic === 'EERT6000' ? file.length : header.readUInt32LE(12);
      requireFact(['EERT4000', 'EERT5000', 'EERT6000'].includes(magic) &&
        offset >= 36 && end <= file.length && offset + stored <= end, 'toc-range');
    }
    if (size !== pin.bytes)
      return { ...record(path, 'different', 'size'), provider, bytes: size };
    const cost = Math.max(stored, size);
    requireFact(cost <= MAX_MEMBER && cost <= budget.left, 'payload-limit');
    budget.left -= cost;
    async function* chunks() {
      for (let cursor = 0; cursor < stored; cursor += MiB)
        yield await pool.readAt(file, offset + cursor, Math.min(MiB, stored - cursor));
    }
    const hash = createHash('sha256');
    let expanded = 0;
    const sink = new Writable({
      write(bytes, _encoding, done) {
        expanded += bytes.length;
        if (expanded > size) return done(new Hold('member-size'));
        hash.update(bytes);
        done();
      },
    });
    if (method === 2) {
      const decoder = createInflate();
      await pipeline(Readable.from(chunks(), { objectMode: false }), decoder, sink);
      requireFact(decoder.bytesWritten === stored, 'compressed-size');
    } else {
      await pipeline(Readable.from(chunks(), { objectMode: false }), sink);
    }
    requireFact(expanded === size, 'member-size');
    const sha256 = hash.digest('hex');
    const state = sha256 === pin.sha256 ? 'matching' : 'different';
    return { path, state, provider, bytes: expanded, sha256 };
  } catch (error) {
    return { ...record(path, 'unchecked', reasonOf(error, 'member-unreadable')), provider };
  }
}

async function inspect(input) {
  const settings = new Map(input.cfg.map(([name, bytes]) => [name, Buffer.from(bytes)]));
  const paths = new Set(input.members.map(m => m.path));
  const layout = playerSearch(settings, input.sku, requireFact);
  const snapshot = inventory(input, settings, paths);
  const pool = createArchiveHandlePool({
    maxHandles: 4, maxReadBytes: MiB, verifyPathOnRead: true, allowLinks: true,
  });
  const records = [], budget = { left: MAX_TOTAL };
  try {
    const matches = await resolve(input, snapshot, pool, layout);
    for (const pin of input.members) {
      const winner = matches.get(pin.path);
      records.push(winner.state ? winner : await payload(pool, pin, winner, budget));
    }
  } finally {
    await pool.closeAll();
  }
  requireFact(JSON.stringify(snapshot) === JSON.stringify(inventory(input, settings, paths)), 'source-changed');
  return { ok: records.every(r => r.state === 'matching'), records };
}

if (!isMainThread && workerData?.task === WORK) {
  try { parentPort.postMessage(await inspect(workerData)); }
  catch (error) { parentPort.postMessage(unchecked(workerData.members, reasonOf(error, 'installation-changed'))); }
}

// Keep directory traversal, decoding and hashing away from the gateway's
// packet loop. A worker receives a private snapshot and no process environment.
let busy = false;
export async function inspectRequiredAssets(options) {
  let input;
  try { input = request(options); }
  catch (error) {
    const members = Array.isArray(options?.members) ? Array.from(options.members.slice(0, MAX_ROWS),
      row => ({ path: virtual(row?.path) ? row.path : '' })) : [];
    return unchecked(members, reasonOf(error, 'invalid-request'));
  }
  if (busy) return unchecked(input.members, 'busy');
  busy = true;
  try {
    const started = identity(input);
    const worker = new Worker(new URL(import.meta.url), {
      workerData: input, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 24 },
    });
    const report = await new Promise(resolve => {
      let result;
      const timer = setTimeout(() => {
        result = unchecked(input.members, 'timeout');
        void worker.terminate();
      }, 300_000);
      worker.once('message', message => { result = message; });
      worker.once('error', () => { result ??= unchecked(input.members, 'reader-failed'); });
      worker.once('exit', code => {
        clearTimeout(timer);
        resolve(result && (!code || result.reason === 'timeout') ? result : unchecked(input.members, 'reader-failed'));
      });
    });
    if (started !== identity(request(options))) return unchecked(input.members, 'request-changed');
    return report;
  } catch {
    return unchecked(input.members, 'reader-failed');
  } finally {
    busy = false;
  }
}
