// Read-only inventory of the client data a local Web gateway can serve.
// The caller selects the virtual names from a reviewed recipe. No browser
// input can supply a filesystem path, container, byte offset or size.
import { createHash } from 'node:crypto';
import { lstatSync, openAsBlob, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';
import { createArchiveHandlePool, formatStamp } from '../lib/native-archive-handles.js';
import { sameRealPath } from '../lib/native-cfg-includes.js';
import { classicSearchPriority, folderNames, LOOSE_NAME, looseFiles, playerArchives, playerSettings } from '../lib/player-archives.js';
import { parseSharedFileCfg } from '../lib/native-archives.js';
import { parseSearchEntries } from '../lib/native-loose.js';
import { readTreIndex, TreIndexError } from '../public/outpost/tools/tre-format.mjs';

const MiB = 1024 * 1024;
const MAX_FILE = 32 * MiB;
const MAX_PAYLOAD = 128 * MiB;
const WORK = 'outpost-client-coverage';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const unknown = (paths, note) => ({ files: paths.map(path => ({ path, status: 'unknown' })), notes: [note] });
const incomplete = 'The selected installation changed or could not be read completely. Finish patching and check again.';

function pin(folder, row) {
  const { path } = row;
  const rel = relative(folder, path);
  const outside = !rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
  const stat = lstatSync(path, { bigint: true });
  const length = Number(stat.size);
  if (!Number.isSafeInteger(length) || length < 1 || length > 0x7fffffff ||
      !sameRealPath(path, realpathSync.native(path))) throw Error();
  return { ...row, length, stamp: formatStamp(stat), outside };
}

function inventory({ folder, dataFingerprint, paths }) {
  const names = folderNames(folder);
  const settings = playerSettings(folder, names);
  if (!settings.files.has('client.cfg') || settings.unstable || settings.clash.length || settings.skipped.length)
    throw Error();
  const { active, maxSearchPriority } = classicSearchPriority(settings.files);
  for (const [name, cfg] of settings.files) {
    if (!active.has(name)) continue;
    const parsed = parseSharedFileCfg(cfg);
    // Non-default paths and absolute priorities can change the precedence
    // of a loose file. Avoid guessing which virtual name wins in that case.
    const text = cfg.toString('latin1');
    const search = parseSearchEntries(text);
    if (parsed.rejected.length || search.rejected.length ||
        search.entries.some(row => row.priority <= maxSearchPriority) ||
        parsed.entries.some(row => row.priority <= maxSearchPriority && (row.priority > 99 || row.sku > 3)) ||
        /(?:^|&)\s*(?:searchAbsolute|searchCache|searchPath|search(?:Tree|TOC)_\d\d_0\d+)\s*=/im.test(text))
      return null;
  }
  const mounted = playerArchives(folder, names, settings.files);
  if (mounted.missing.length || mounted.clash.length || mounted.skipped.length || !mounted.rows.length) throw Error();
  const rows = mounted.rows.map(row => pin(folder, row));
  if (rows.some(row => row.length < 36 || (row.name.endsWith('.toc') && row.length > 16 * MiB))) throw Error();
  // Match native-app's ordered manifest identity. A header hash alone
  // cannot identify an archive member or establish its installed version.
  const cfgKey = [...settings.files].map(([name, data]) => name + ':' + hash(data)).join('\0');
  const fingerprint = hash(JSON.stringify([cfgKey, rows.map(row => [row.name, row.priority, row.stamp])]));
  if (fingerprint !== dataFingerprint) throw Error();
  const loose = looseFiles(folder, settings.files, rows);
  if (loose.more || loose.skipped.length) throw Error();
  const overrides = loose.files.filter(row => paths.includes(row.name)).map(row => pin(folder, row));
  return { rows, overrides, absent: mounted.absent.length };
}

// Keep one index at a time. A TOC maps virtual paths to a different file
// in this same pinned catalog. Never open a path taken from a TOC directly.
async function candidates(paths, inventory, notes) {
  const { rows, overrides } = inventory;
  const containers = new Map(rows.map(row => [row.name, row]));
  const matches = new Map(paths.map(path => [path, []]));
  const roots = rows.filter(row => row.priority !== null).sort((a, b) => b.priority - a.priority);
  if (!roots.length || roots.length > 128) throw Error();
  let records = 0;
  const failures = new Set();
  for (const row of overrides) {
    matches.get(row.name).push({
      priority: Infinity, container: row, offset: 0, method: 0, size: row.length, stored: row.length,
    });
  }
  for (const row of roots) {
    const { priority } = row;
    const wanted = paths.filter(path => (matches.get(path)[0]?.priority ?? -1) <= priority);
    if (!wanted.length) break;
    try {
      if (row.outside) throw new TreIndexError('The index is outside the selected installation.');
      const file = await openAsBlob(row.path);
      const index = await readTreIndex(file, { markTocDuplicates: true, onProgress(done, count) {
        if (!done) records += count;
        if (records > 1_500_000) throw new TreIndexError('The combined index limit is 1,500,000 records.');
      } });
      // Both native search nodes support stored and zlib directory blocks.
      // readTreIndex bounds each block and verifies the exact decoded size.
      if (!index.sorted) throw new TreIndexError('The index is not in native lookup order.');
      if ((index.format === 'TOC') !== row.name.endsWith('.toc'))
        throw new TreIndexError('The index format does not match the file type.');
      if (formatStamp(lstatSync(row.path, { bigint: true })) !== row.stamp)
        throw new TreIndexError('The index changed during the check.');
      for (const path of wanted) {
        const entry = index.entries.get(path);
        // A zero length or offset in a TOC is skipped. A TREE deletion hides lower mounts.
        if (!entry || entry.marker === 'unavailable') continue;
        if (entry.marker === 'ambiguous') {
          matches.get(path).push({ priority, marker: 'ambiguous' });
          continue;
        }
        const container = entry.member === null ? row : containers.get(entry.member);
        matches.get(path).push({ ...entry, priority, container, uncertain: !entry.crcValid });
      }
    } catch (error) {
      for (const path of wanted) matches.get(path).push({ priority, uncertain: true });
      // Filesystem and decoder errors can contain local paths. Report only
      // bounded format diagnostics and never reveal the selected filenames.
      const reason = error instanceof TreIndexError ? error.message.slice(0, 140) : 'The index could not be read or decoded.';
      const type = row.name.endsWith('.toc') ? 'TOC' : 'TRE';
      failures.add(`${type} at priority ${priority} · ${reason}`);
    }
  }
  for (const message of [...failures].slice(0, 4)) notes.add(message);
  if (failures.size > 4) notes.add('Other archive indexes also could not be checked.');
  return matches;
}

async function inspect(request) {
  const { paths } = request;
  const start = inventory(request);
  if (!start) return unknown(paths, 'Custom file search settings need a manual check in the Web Client.');
  const notes = new Set([
    'Checks installed client files only. Browser overrides, expansion access and the running galaxy can affect play.',
  ]);
  if (start.absent) notes.add('Some configured archives are absent. Run your galaxy’s patcher before playing.');
  const matches = await candidates(paths, start, notes);
  const files = [];
  let budget = MAX_PAYLOAD;
  const pool = createArchiveHandlePool({
    maxHandles: 4, maxReadBytes: MAX_FILE, verifyPathOnRead: true, allowLinks: true,
  });
  try {
    for (const [path, hits] of matches) {
      const [first, second] = hits;
      if (!first) { files.push({ path, status: 'missing' }); continue; }
      if (first.marker === 'ambiguous') {
        files.push({ path, status: 'ambiguous' });
        notes.add('A highest-priority TOC lists the same path more than once. Check the archive with your operator.');
        continue;
      }
      if (second?.priority === first.priority) {
        files.push({ path, status: 'ambiguous' });
        notes.add('Multiple providers share the highest priority. Resolve the tie and check again.');
        continue;
      }
      if (first.uncertain) {
        files.push({ path, status: 'unknown' });
        notes.add('Some index entries could not be confirmed.');
        continue;
      }
      if (first.marker === 'deleted') { files.push({ path, status: 'deleted' }); continue; }
      const { container, offset, stored, size, method } = first;
      try {
        const cost = Math.max(size, stored);
        if (!container || container.outside || cost > MAX_FILE || cost > budget ||
            offset + stored > container.length) throw Error();
        budget -= cost;
        const raw = await pool.readAt(container, offset, stored);
        const bytes = method === 0 ? raw : inflateSync(raw, { maxOutputLength: size });
        if (bytes.length !== size) throw Error();
        files.push({ path, status: 'present', sha256: hash(bytes) });
      } catch {
        files.push({ path, status: 'unknown' });
        notes.add('Some client files could not be read inside the installation or exceeded the size limits.');
      }
    }
  } finally { await pool.closeAll(); }
  // Include the loose winners, which are not part of the gateway fingerprint.
  if (JSON.stringify(inventory(request)) !== JSON.stringify(start)) throw Error();
  return { files, notes: [...notes] };
}

if (!isMainThread && workerData?.task === WORK) {
  try { parentPort.postMessage(await inspect(workerData)); }
  catch { parentPort.postMessage(unknown(workerData.paths, incomplete)); }
}

// Directory enumeration and index decompression never compete with game
// packet handling on the gateway event loop. Keep at most one scan in flight.
let busy = false;
export async function inspectCoverage(context, paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 128 || new Set(paths).size !== paths.length ||
      [...paths].some(path => typeof path !== 'string' || path.length >= 260 || path.includes('..') || !LOOSE_NAME.test(path)))
    throw Error('Choose a supported client file list.');
  if (context?.edition !== 'source' || typeof context.folder !== 'string' || !isAbsolute(context.folder) ||
      !/^[0-9a-f]{64}$/.test(context.dataFingerprint))
    return unknown(paths, 'Select a patched game folder in the local Web Client first.');
  if (busy) return unknown(paths, 'A client file check is already running. Try again when it finishes.');
  busy = true;
  try {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { task: WORK, folder: context.folder, dataFingerprint: context.dataFingerprint, paths },
      env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 24 },
    });
    return await new Promise(resolve => {
      let result;
      const timer = setTimeout(() => {
        result = unknown(paths, 'Checking the installation took too long. Finish patching and retry.');
        resolve(result);
        void worker.terminate();
      }, 30_000);
      worker.once('message', message => { result = message; });
      worker.once('error', () => { result = unknown(paths, incomplete); });
      worker.once('exit', code => {
        clearTimeout(timer);
        busy = false;
        resolve(!code && result ? result : unknown(paths, incomplete));
      });
    });
  } catch {
    busy = false;
    return unknown(paths, incomplete);
  }
}
