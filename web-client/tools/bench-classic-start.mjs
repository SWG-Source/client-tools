// A local startup comparison. No server, browser, installed game files or Git history required.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { GameFiles } from '../lib/game-files.js';
import { buildCatalog } from '../lib/native-app.js';
import { START_TABLE, folderNames, playerArchives, playerSettings } from '../lib/player-archives.js';

const usage = `Usage: node tools/bench-classic-start.mjs [--baseline <checkout>] [--iterations <n>] [--json]
       node tools/bench-classic-start.mjs --help

Measure native folder selection, recheck and live archive admission on generated files.
--baseline loads JavaScript from another trusted local checkout and alternates run order.
--iterations sets timed rounds per checkout (1–50, default 15).
--json includes individual samples in milliseconds. Use -h or --help for this message.`;

function options(args) {
  const seen = new Set(), opts = { iterations: 15 };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] === '-h' ? '--help' : args[i];
    if (seen.has(flag)) throw Error('Repeated option. Use --help for usage.');
    seen.add(flag);
    if (flag === '--help') opts.help = true;
    else if (flag === '--json') opts.json = true;
    else if (flag === '--iterations') {
      const n = args[++i];
      if (!/^[1-9][0-9]?$/.test(n) || +n > 50) throw Error('--iterations must be an integer from 1 to 50.');
      opts.iterations = +n;
    } else if (flag === '--baseline') {
      const path = args[++i];
      if (!path || path.startsWith('-')) throw Error('--baseline needs a trusted local checkout.');
      opts.baseline = resolve(path);
    } else throw Error('Unknown option. Use --help for usage.');
  }
  return opts;
}

async function baseline(root) {
  try {
    const load = name => import(pathToFileURL(join(root, 'lib', name)).href);
    const [{ GameFiles }, { buildCatalog }] = await Promise.all([load('game-files.js'), load('native-app.js')]);
    if (typeof GameFiles === 'function' && typeof buildCatalog === 'function')
      return { label: 'baseline', GameFiles, buildCatalog };
  } catch {}
  throw Error('Cannot load --baseline. Supply a trusted checkout with GameFiles and buildCatalog.');
}

const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const cat = (...parts) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p) : p));
const chunk = (id, ...parts) => {
  const body = cat(...parts);
  return cat(id, word(body.length).reverse(), body);
};
const form = (id, ...parts) => chunk('FORM', id, ...parts);

// The same real decoding probes used by the synthetic installation in test/missing-game-file.test.js.
// Keeping them valid exercises the model worker on versions that start it during native selection.
function fixture(folder) {
  const dds = Buffer.alloc(136), triangle = cat(word(1), word(0), word(1), word(2));
  dds.write('DDS '); dds.writeUInt32LE(4, 12); dds.writeUInt32LE(4, 16); dds.write('DXT1', 84);
  const files = {
    'misc/object_template_crc_string_table.iff': form('CSTB', chunk('CRCT', word(123)), chunk('STRT', word(0)), chunk('STNG', 'object/test.iff\0')),
    'appearance/mesh/demo.msh': form('MESH', form('SPS ', chunk('NAME', 'shader/test.sht\0'), form('VTXA', chunk('INFO', word(0), word(3)),
      chunk('DATA', Buffer.alloc(36))), chunk('INDX', word(3), Buffer.of(0, 0, 1, 0, 2, 0)))),
    'appearance/mesh/demo.mgn': form('SKMG', form('0004', chunk('POSN', Buffer.alloc(36)), form('PSDT', chunk('NAME', 'shader/test.sht\0'),
      chunk('PIDX', word(3), word(0), word(1), word(2)), chunk('TCSD', Buffer.alloc(24)), chunk('ITL ', triangle)))),
    'appearance/collision/demo.flr': form('FLOR', chunk('VERT', word(3), Buffer.alloc(36)), chunk('TRIS', triangle)),
    'texture/demo.dds': dds, [START_TABLE]: Buffer.from('table'),
  };
  const members = Array.from({ length: 64 }, (_, i) => 'data_' + String(i).padStart(2, '0') + '.tre');
  const records = [], payloads = [], names = [];
  let offset = 36, texture;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    const record = cat(word(2), word(0), word(0), word(offset), word(bytes.length), word(payload.length));
    if (name === 'texture/demo.dds') texture = record;
    records.push(record);
    names.push(name + '\0');
    payloads.push(payload);
    offset += payload.length;
  }
  const tree = cat('EERT6000', Buffer.alloc(28), ...payloads);
  for (const name of members) fs.writeFileSync(join(folder, name), tree);

  // Many unique paths share one tiny texture per archive. Index size grows independently of disk usage.
  const extra = Buffer.alloc(32768 * 24);
  for (let i = 0; i < 32768; ++i) {
    texture.copy(extra, i * 24);
    extra.writeUInt16LE(i % members.length, i * 24 + 2);
    names.push('texture/fixture_' + i + '.dds\0');
  }
  const strings = Buffer.from(names.join('')), archives = Buffer.from(members.join('\0') + '\0');
  const toc = cat(' COT1000', word(0), word(names.length), word(24 * names.length), word(strings.length),
    word(strings.length), word(members.length), word(archives.length), archives, ...records, extra, strings);
  fs.writeFileSync(join(folder, 'sku0_client.toc'), toc);
  fs.writeFileSync(join(folder, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  return { entries: names.length, treFiles: members.length, tocBytes: toc.length };
}

// Count just the fixture's main-thread I/O, in one separate untimed run. Restore the built-ins
// before any warm-up or timed sample. The visual worker has its own isolate and file descriptors.
async function countIO(folder, run) {
  const { openSync, closeSync, readSync, readdirSync } = fs;
  const cfg = join(folder, 'client.cfg'), toc = join(folder, 'sku0_client.toc');
  const tables = new Set();
  let io;
  try {
    fs.openSync = (file, ...args) => {
      const fd = openSync(file, ...args);
      if (file === cfg) io.cfgOpens++;
      if (file === toc) { io.tocOpens++; tables.add(fd); }
      if (typeof file === 'string' && file.startsWith(folder) && file.endsWith('.tre')) io.treOpens++;
      return fd;
    };
    fs.closeSync = fd => { tables.delete(fd); return closeSync(fd); };
    fs.readSync = (fd, ...args) => {
      const bytes = readSync(fd, ...args);
      if (tables.has(fd)) io.tocBytes += bytes;
      return bytes;
    };
    fs.readdirSync = (file, ...args) => {
      if (file === folder) io.folderScans++;
      return readdirSync(file, ...args);
    };
    syncBuiltinESMExports();
    await run(() => (io = { cfgOpens: 0, tocOpens: 0, treOpens: 0, folderScans: 0, tocBytes: 0 }));
  } finally {
    Object.assign(fs, { openSync, closeSync, readSync, readdirSync });
    syncBuiltinESMExports();
  }
}

async function benchmark(opts) {
  const trees = [{ label: 'current', GameFiles, buildCatalog }];
  if (opts.baseline) trees.unshift(await baseline(opts.baseline));
  const root = fs.mkdtempSync(join(tmpdir(), 'classic-start-'));
  // The optional decoding worker is unreferenced and needs a live event loop.
  const keepAlive = setInterval(() => {}, 30000);
  try {
    const folder = fs.realpathSync.native(root);
    const shape = fixture(folder);
    const names = folderNames(folder);
    const own = playerArchives(folder, names, playerSettings(folder, names).files);
    const results = Object.fromEntries(trees.map(t => [t.label, {}]));
    async function sample(tree, reset, timed) {
      const result = results[tree.label];
      const game = new tree.GameFiles({ native: true, file: join(folder, 'unused.json'), client: folder });
      const begin = phase => {
        const io = reset?.();
        const info = result[phase] ??= { mainThreadIO: io, ms: [] };
        const start = performance.now();
        return () => { if (timed) info.ms.push(performance.now() - start); };
      };
      try {
        let finish = begin('selection');
        const state = await game.status();
        finish();
        if (!state.ready || (game.assets && state.count !== shape.entries)) throw Error('Selection failed on the fixture.');
        result.selection.visualReader = Boolean(game.assets);
        finish = begin('recheck');
        const checked = await game.status(true);
        finish();
        if (!checked.ready) throw Error('Recheck failed on the fixture.');
      } finally {
        game.close();
      }
      const finish = begin('admission');
      const catalog = tree.buildCatalog(folder, 'source', [], undefined, own);
      finish();
      if (catalog.files.length !== shape.treFiles + 1) throw Error('Incomplete fixture catalog.');
    }
    await countIO(folder, async reset => {
      for (const tree of trees) await sample(tree, reset, false);
    });
    for (let round = 0; round <= opts.iterations; round++) {
      // Round zero warms each implementation. The first measured pair starts with the baseline.
      if (trees.length > 1) trees.reverse();
      for (const tree of trees) await sample(tree, null, round > 0);
      await new Promise(resolve => setImmediate(resolve));
    }
    for (const tree of Object.values(results)) for (const phase of Object.values(tree)) {
      const sorted = phase.ms.toSorted((a, b) => a - b);
      phase.p50Ms = sorted[Math.ceil(sorted.length * .50) - 1];
      phase.p95Ms = sorted[Math.ceil(sorted.length * .95) - 1];
    }
    return { node: process.version, platform: process.platform, arch: process.arch, iterations: opts.iterations, shape, results };
  } finally {
    clearInterval(keepAlive);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function print(report) {
  const { node, platform, arch, iterations, shape, results } = report;
  console.log(`Node ${node} ${platform}/${arch}, ${iterations} timed rounds, ${shape.entries} entries, ${shape.treFiles} TREs, ${shape.tocBytes} TOC bytes`);
  const rows = [];
  for (const [checkout, phases] of Object.entries(results))
    for (const [phase, data] of Object.entries(phases))
      rows.push({ checkout, phase, p50Ms: data.p50Ms.toFixed(3), p95Ms: data.p95Ms.toFixed(3), ...data.mainThreadIO });
  console.table(rows);
  console.log('Main-thread file operations come from a separate untimed pass.');
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    const opts = options(process.argv.slice(2));
    if (opts.help) console.log(usage);
    else {
      const report = await benchmark(opts);
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else print(report);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
