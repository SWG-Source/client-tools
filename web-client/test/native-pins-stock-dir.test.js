// generate-native-pins --stock-dir: first stock and source rows from a game folder.
// Synthetic archives only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, parsePins } from '../lib/native-app.js';

const TOOL = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const posix = { skip: process.platform === 'win32' };
const sha = buf => createHash('sha256').update(buf).digest('hex');

function tre(seed, version = 5) {
  const buf = Buffer.alloc(160, seed);
  buf.fill(0, 0, 36);
  buf.write(`EERT${version}000`, 0, 'latin1');
  if (version === 5) {
    buf.writeUInt32LE(seed, 8);
    buf.writeUInt32LE(64, 12);
    buf.writeUInt32LE(24, 20);
    buf.writeUInt32LE(16, 28);
  }
  return buf;
}

// One stored record per archive: 40 bytes at offset 100.
function toc(names) {
  const table = Buffer.from(names.map(name => name + '\0').join(''), 'latin1');
  const records = Buffer.alloc(24 * names.length);
  names.forEach((_, i) => {
    records.writeUInt16LE(i, 24 * i + 2);
    records.writeUInt32LE(100, 24 * i + 12);
    records.writeUInt32LE(40, 24 * i + 16);
  });
  const head = Buffer.alloc(36);
  head.write(' COT1000', 0, 'latin1');
  head.writeUInt32LE(names.length, 12);
  head.writeUInt32LE(records.length, 16);
  head.writeUInt32LE(names.length, 28);
  head.writeUInt32LE(table.length, 32);
  return Buffer.concat([head, table, records, Buffer.from('a\0'.repeat(names.length))]);
}

const CLIENT = '[SharedFile]\r\n\tsearchTree_00_8=swgsource_3.0.tre\r\n\r\n.include "live.cfg"\r\n';
const LIVE = '# comment\n[SharedFile]\n\tmaxSearchPriority=12\n\tsearchTree_00_7=disable_wayfar_dearic_snow.tre\n' +
  '\t#searchTree_00_6=Swgsource_2.tre\n\tsearchTOC_01_1=sku1_client.toc\n\tsearchTOC_00_0=sku0_client.toc\n';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'swg-stock-pins-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const game = join(root, 'game'), out = join(root, 'indices.json');
  mkdirSync(game);
  const files = {
    'client.cfg': CLIENT, 'live.cfg': LIVE,
    'sku0_client.toc': toc(['patch_01.tre', 'patch_00.tre']), 'sku1_client.toc': toc(['patch_sku1_00.tre']),
    'patch_00.tre': tre(1), 'patch_01.tre': tre(2, 6), 'patch_sku1_00.tre': tre(3),
    'swgsource_3.0.tre': tre(4), 'disable_wayfar_dearic_snow.tre': tre(5),
    // Present but not named by the configuration.
    'Swgsource_2.tre': tre(6), 'patch_99.tre': tre(7), 'custom_pack_92.tre': tre(8),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(game, name), data);
  const run = (...more) => spawnSync(process.execPath, [TOOL, '--stock-dir', game, '--out-indices', out, ...more], { encoding: 'utf8' });
  const refused = (pattern, ...more) => {
    writeFileSync(out, 'previous');
    const result = run(...more);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
    assert.equal(result.stderr.includes(root), false, 'no host path in the message');
    assert.equal(readFileSync(out, 'utf8'), 'previous', 'the earlier list is untouched');
    assert.deepEqual(readdirSync(root).sort(), ['game', 'indices.json'], 'no temporary file is left');
  };
  return { root, game, out, files, run, refused, rows: () => parsePins(readFileSync(out, 'utf8')) };
}

test('--stock-dir builds the stock and source rows the gateway accepts', t => {
  const { game, files, run, rows } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const whole = (name, priority) => ({ name, role: 'stock', priority, bytes: files[name].length, head: files[name].length, sha256: sha(files[name]) });
  const member = (name, priority = null, role = 'stock') => ({ name, role, priority, bytes: 160, head: 36, sha256: sha(files[name].subarray(0, 36)) });
  const source = (name, priority) => ({ ...member(name, priority, 'source'), indexHash: sha(files[name].subarray(64, 104)) });
  assert.deepEqual(rows(), [
    whole('sku0_client.toc', 0), whole('sku1_client.toc', 1),
    member('patch_01.tre'), member('patch_00.tre'), member('patch_sku1_00.tre'),
    source('swgsource_3.0.tre', 8), source('disable_wayfar_dearic_snow.tre', 7),
  ]);
  assert.equal(buildCatalog(game, 'historical', rows()).files.length, 5);
  assert.equal(buildCatalog(game, 'source', rows()).files.length, 7);
});

test('--stock-dir keeps directly mounted retail trees in the historical catalog', t => {
  const { game, run, rows } = fixture(t);
  writeFileSync(join(game, 'live.cfg'), LIVE + 'searchTree_00_9=patch_99.tre\n');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const pins = rows();
  const direct = pins.find(row => row.name === 'patch_99.tre');
  assert.equal(direct.role, 'stock');
  assert.equal(direct.priority, 9);
  assert.ok(buildCatalog(game, 'historical', pins).files.some(row => row.name === direct.name));
});

test('--stock-dir names every missing archive', t => {
  const { game, refused } = fixture(t);
  unlinkSync(join(game, 'patch_00.tre'));
  unlinkSync(join(game, 'patch_sku1_00.tre'));
  refused(/Missing from the game folder: patch_00\.tre \(named in sku0_client\.toc\), patch_sku1_00\.tre \(named in sku1_client\.toc\)/);
  unlinkSync(join(game, 'swgsource_3.0.tre'));
  refused(/Missing from the game folder: swgsource_3\.0\.tre \(named in client\.cfg\)/);
});

test('--stock-dir ignores commented mounts and honors them once enabled', posix, t => {
  const { game, run, rows, refused } = fixture(t);
  writeFileSync(join(game, 'live.cfg'), LIVE.replace('\tsearchTree_00_7', '\t; searchTree_00_7'));
  assert.equal(run().status, 0);
  assert.deepEqual(rows().filter(row => row.role === 'source').map(row => row.name), ['swgsource_3.0.tre']);
  // The pin list only holds lower-case names.
  writeFileSync(join(game, 'live.cfg'), LIVE.replace('#searchTree_00_6', 'searchTree_00_6'));
  refused(/must be lower case: rename Swgsource_2\.tre to swgsource_2\.tre/);
  renameSync(join(game, 'Swgsource_2.tre'), join(game, 'swgsource_2.tre'));
  assert.equal(run().status, 0);
  assert.deepEqual(rows().filter(row => row.role === 'source').map(row => row.priority), [8, 7, 6]);
});

test('--stock-dir refuses ambiguous, unreachable and unsafe mounts', t => {
  const { game, refused } = fixture(t);
  const cases = [
    ['searchTree_00_9=disable_wayfar_dearic_snow.tre', /Duplicate mount of disable_wayfar_dearic_snow\.tre: searchTree_00_7 in live\.cfg and searchTree_00_9 in live\.cfg/],
    ['searchTree_00_9=SWGSOURCE_3.0.tre', /Duplicate mount of swgsource_3\.0\.tre: searchTree_00_8 in client\.cfg/],
    ['searchTree_00_13=patch_99.tre', /Unreachable mount of patch_99\.tre in live\.cfg/],
    ['searchTree_00_9=../outside.tre', /Invalid mount in live\.cfg \(traversal\): \.\.[/\\]outside\.tre/],
    ['searchTree_00_9=..\\outside.tre', /Invalid mount in live\.cfg \(traversal\): \.\.[/\\]outside\.tre/],
    ['searchTree_00_9=/tmp/x/outside.tre', /Invalid mount in live\.cfg \(absolute_path\)/],
    ['searchTree_00_9=sub/patch_99.tre', /directly in the game folder/],
    ['searchTree_00_9=sku1_client.toc', /kind_mismatch/],
    ['searchTree_0_9=patch_99.tre', /invalid_search_key/],
  ];
  for (const [line, pattern] of cases) {
    writeFileSync(join(game, 'live.cfg'), LIVE + line + '\n');
    refused(pattern);
  }
  writeFileSync(join(game, 'live.cfg'), LIVE.replaceAll('searchTOC', '#searchTOC'));
  refused(/No searchTOC mount/);
  writeFileSync(join(game, 'live.cfg'), LIVE + '.include "../other.cfg"\n');
  refused(/Cannot read configuration included by live\.cfg \(traversal\)/);
  unlinkSync(join(game, 'client.cfg'));
  refused(/No client\.cfg/);
});

test('--stock-dir accepts custom server archives from stock configs and skips other config chains', t => {
  const { game, run, rows } = fixture(t);
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nmaxSearchPriority=2\n.include "options.cfg"\n');
  writeFileSync(join(game, 'options.cfg'), '[SharedFile]\nsearchTree_00_9=patch_99.tre\n');
  writeFileSync(join(game, 'live.cfg'), LIVE + 'searchTree_00_10=custom_pack_92.tre\n.include "custom.cfg"\n.include "absent.cfg"\n');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /skipped added settings custom\.cfg, options\.cfg/);
  assert.match(result.stderr, /live\.cfg includes absent\.cfg, which does not exist/);
  const pins = rows();
  assert.equal(pins.length, 8);
  assert.equal(pins.some(row => row.name === 'patch_99.tre'), false);
  const custom = pins.find(row => row.name === 'custom_pack_92.tre');
  assert.equal(custom.role, 'source');
  assert.equal(custom.priority, 10);
  assert.ok(custom.indexHash);
  assert.equal(buildCatalog(game, 'historical', pins).files.some(row => row.name === custom.name), false);
  assert.ok(buildCatalog(game, 'source', pins).files.some(row => row.name === custom.name));
});

test('--stock-dir honors the last active priority in textual include order', t => {
  const { game, run, rows, refused } = fixture(t);
  writeFileSync(join(game, 'client.cfg'), CLIENT + '[SharedFile]\nmaxSearchPriority=7\n');
  refused(/Unreachable mount of swgsource_3\.0\.tre in client\.cfg.*maxSearchPriority 7/);
  writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nmaxSearchPriority=7\n' + CLIENT);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(rows().some(row => row.priority === 8));
  writeFileSync(join(game, 'live.cfg'), LIVE.replace('maxSearchPriority=12', '') + 'searchTree_00_21=custom_pack_92.tre\n');
  writeFileSync(join(game, 'client.cfg'), CLIENT);
  refused(/Unreachable mount of custom_pack_92\.tre.*maxSearchPriority 20/);
});

test('--stock-dir includes custom TOCs and their members with one row for each shared file', t => {
  const { game, run, rows, refused } = fixture(t);
  writeFileSync(join(game, 'live.cfg'), LIVE + 'searchTOC_00_2=galaxy.2.toc\nsearchTree_00_9=patch_99.tre\n');
  writeFileSync(join(game, 'sku0_client.toc'), toc(['shared-world.tre', 'patch_00.tre']));
  writeFileSync(join(game, 'galaxy.2.toc'), toc(['galaxy-data.tre', 'shared-world.tre', 'patch_99.tre']));
  writeFileSync(join(game, 'shared-world.tre'), tre(11, 6));
  refused(/Missing from the game folder: galaxy-data\.tre \(named in galaxy\.2\.toc\)/);
  writeFileSync(join(game, 'galaxy-data.tre'), tre(12, 6));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const pins = rows();
  const selected = pins.filter(row => ['galaxy.2.toc', 'shared-world.tre', 'galaxy-data.tre', 'patch_99.tre'].includes(row.name));
  assert.deepEqual(selected.map(({ name, role, priority }) => [name, role, priority]), [
    ['galaxy.2.toc', 'source', 2],
    ['shared-world.tre', 'stock', null],
    ['galaxy-data.tre', 'source', null],
    ['patch_99.tre', 'stock', 9],
  ]);
  const historical = buildCatalog(game, 'historical', pins).files.map(row => row.name);
  assert.ok(historical.includes('shared-world.tre'));
  assert.equal(historical.some(name => name.startsWith('galaxy')), false);
  assert.equal(buildCatalog(game, 'source', pins).files.length, pins.length);
});

test('--stock-dir refuses linked archives and configuration', posix, t => {
  const { root, game, files, refused } = fixture(t);
  const relink = (name, make) => {
    const path = join(game, name), target = join(game, 'real-' + name);
    renameSync(path, target);
    make(target, path);
    refused(/not a regular file|symlink/i);
    unlinkSync(path);
    renameSync(target, path);
  };
  for (const name of ['patch_00.tre', 'disable_wayfar_dearic_snow.tre', 'sku0_client.toc', 'live.cfg']) relink(name, symlinkSync);
  for (const name of ['patch_00.tre', 'sku0_client.toc']) relink(name, linkSync);
  assert.equal(existsSync(join(root, 'game', 'patch_00.tre')), true);
  assert.deepEqual(readFileSync(join(game, 'patch_00.tre')), files['patch_00.tre']);
});

test('--stock-dir refuses malformed tables and incomplete archives', t => {
  const { game, files, refused } = fixture(t);
  const good = files['sku0_client.toc'];
  const broken = edit => { const copy = Buffer.from(good); return edit(copy) ?? copy; };
  const start = 36 + good.readUInt32LE(32);
  const cases = [
    [broken(b => { b.write('EERT5000', 0); }), /invalid_magic/],
    [broken(b => { b.writeUInt32LE(1, 8); }), /invalid_index_bounds/],
    [broken(b => { b.writeUInt32LE(0xffffffff, 32); }), /invalid_index_bounds/],
    [broken(b => { b.writeUInt32LE(0xffffffff, 12); }), /records run past the end/],
    [broken(b => { b.writeUInt32LE(3, 28); }), /do not match their count/],
    [broken(b => { b.writeUInt16LE(9, start + 2); }), /record without an archive/],
    [toc(['patch_00.tre', '../patch_01.tre']), /invalid archive name/],
    [broken(b => b.subarray(0, start + 10)), /records run past the end/],
    [broken(b => b.subarray(0, 20)), /file_too_small/],
  ];
  for (const [data, reason] of cases) {
    writeFileSync(join(game, 'sku0_client.toc'), data);
    refused(new RegExp('Malformed sku0_client\\.toc: .*' + reason.source));
  }
  writeFileSync(join(game, 'sku0_client.toc'), good);
  truncateSync(join(game, 'patch_01.tre'), 139);
  refused(/Incomplete archive patch_01\.tre: sku0_client\.toc needs 140 bytes, found 139/);
  writeFileSync(join(game, 'patch_01.tre'), Buffer.alloc(160));
  refused(/Invalid TRE magic in patch_01\.tre/);
});

test('--stock-dir never writes over its own inputs and rejects unclear options', t => {
  const { root, game, out, files } = fixture(t);
  const call = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
  for (const name of ['client.cfg', 'live.cfg', 'sku0_client.toc', 'patch_00.tre', 'disable_wayfar_dearic_snow.tre']) {
    const result = call('--stock-dir', game, '--out-indices', join(game, name));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing to overwrite/);
    assert.deepEqual(readFileSync(join(game, name)), Buffer.from(files[name]));
  }
  writeFileSync(join(root, 'base.json'), '[]');
  for (const [args, pattern] of [
    [['--stock-dir', game], /Usage: /],
    [['--stock-dir', game, '--output', out], /Unknown pin option: --output/],
    [['--game-dir', game, '--out-indices', out], /Unknown pin option: --game-dir/],
    [['--out-indices', out], /Give the game folder with --stock-dir/],
    [['--stock-dir', game, '--base-indices', join(root, 'base.json'), '--out-indices', out], /not both/],
    [['--stock-dir', join(root, 'none'), '--out-indices', out], /not a readable game folder/],
  ]) {
    const result = call(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
    assert.equal(existsSync(out), false);
  }
});

test('--stock-dir errors say what to do next, and the guide shows the command', t => {
  const { root, game, out } = fixture(t);
  const call = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' }).stderr;
  assert.match(call('--stock-dir', join(root, 'none'), '--out-indices', out), /Check the path, and put it in quotes if it contains spaces\./);
  assert.match(call('--stock-dir', root, '--out-indices', out), /No client\.cfg in --stock-dir\. Choose the folder of the installed game/);
  assert.match(call('--stock-dir', game, '--out-indices', join(root, 'none', 'indices.json')), /Choose a folder that exists; indices\.json normally goes beside SwgClient\.mjs\./);
  assert.match(readFileSync(new URL('../docs/NATIVE.md', import.meta.url), 'utf8'), /npm run pins -- --stock-dir "[^"]+" --out-indices "[^"]+\/indices\.json"/);
});
