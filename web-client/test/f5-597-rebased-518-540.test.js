import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { Assets, indexToc } from '../lib/assets.js';
import { clientTarget, dockerTarget } from '../lib/deployment.js';
import { dialogueText } from '../lib/dialogue-text.js';
import { Dialogues } from '../lib/dialogues.js';
import { exchange } from '../lib/exchange.js';
import { GamePeer } from '../lib/game-peer.js';
import { buildCatalog, parsePins } from '../lib/native-app.js';
import { historicalFiles } from '../lib/native-historical.js';
import { mergePool, readPool, statusOf } from '../lib/status.js';
import { Strings } from '../lib/strings.js';
import { buildPage, pageValues } from '../lib/sui.js';
import { VisualAssets } from '../lib/visual-assets.js';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { activityGraphic } from '../tools/activity-graphic.mjs';
import { measure, parseChanges, summarize } from '../tools/flywheel-activity.mjs';

const stockModulePath = fileURLToPath(new URL('../public/native/stock.mjs', import.meta.url));
const hasMkfifo = process.platform !== 'win32';
const sha256 = b => createHash('sha256').update(b).digest('hex');

function makeTmp(t, prefix = 'f5-597-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFifo(path) {
  execFileSync('mkfifo', [path]);
}

function validManifest(dir, port = 44453, gamePort = 44463) {
  writeFileSync(
    join(dir, 'ports.json'),
    JSON.stringify({ public_udp: { login: [port], connection: [gamePort] } }),
  );
}

function put(dir, rel, data) {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
}

function makeToc(archiveName, paths = ['texture/test.dds'], marker = 'payload ') {
  const file = Buffer.from(archiveName + '\0', 'latin1');
  const header = Buffer.alloc(36);
  header.write(' COT1000');
  const rows = [];
  const labels = [];
  const data = [];
  let pos = 1;
  for (const path of paths) {
    const row = Buffer.alloc(24);
    row.writeUInt32LE(path.length, 8);
    row.writeUInt32LE(pos, 12);
    const bytes = Buffer.from(marker + path, 'latin1');
    row.writeUInt32LE(bytes.length, 16);
    rows.push(row);
    labels.push(Buffer.from(path + '\0', 'latin1'));
    data.push(bytes);
    pos += bytes.length;
  }
  const table = Buffer.concat(labels);
  [0, paths.length, 24 * paths.length, table.length, table.length, 1, file.length]
    .forEach((n, i) => header.writeUInt32LE(n, 8 + i * 4));
  return {
    toc: Buffer.concat([header, file, ...rows, table]),
    tre: Buffer.concat([Buffer.alloc(1), ...data]),
  };
}

function writeSku(dir, sku, archiveName, paths, marker) {
  const { toc, tre } = makeToc(archiveName, paths, marker);
  put(dir, `sku${sku}_client.toc`, toc);
  if (/^[a-z0-9_ .-]+\.tre$/i.test(archiveName) && !archiveName.includes('..')) {
    put(dir, archiveName, tre);
  }
}

test('F5-597 deployment: rejects bad dirs, duplicate LoginServer sections, overridden keys, symlinks, invalid UTF-8, and FIFOs while preserving F5-575 sanitized warn', async t => {
  const dir = makeTmp(t, 'f5-597-deploy-');
  for (const bad of [null, undefined, 123, '', Symbol('dir'), dir + '\0bad']) {
    await assert.rejects(() => dockerTarget(bad), /SWG_DEPLOYMENT/);
  }

  for (const badJson of ['null', '[]', '"str"', '123', JSON.stringify({ public_udp: { login: '44453', connection: [44463] } })]) {
    writeFileSync(join(dir, 'ports.json'), badJson);
    writeFileSync(join(dir, 'runtime.cfg'), '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n');
    await assert.rejects(() => dockerTarget(dir), /ports manifest/i);
  }

  validManifest(dir);
  writeFileSync(
    join(dir, 'runtime.cfg'),
    '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n[LoginServer]\nvalidateStationKey=true\n',
  );
  await assert.rejects(() => dockerTarget(dir), /LoginServer/);

  writeFileSync(
    join(dir, 'runtime.cfg'),
    '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\nvalidateStationKey=true\n',
  );
  await assert.rejects(() => dockerTarget(dir), /LoginServer/);

  writeFileSync(
    join(dir, 'runtime.cfg'),
    '[LoginServer]\r\nvalidateStationKey = false\r\ndoSessionLogin = false\r\n',
  );
  assert.deepEqual(await dockerTarget(dir), { host: '127.0.0.1', port: 44453, gamePort: 44463 });

  const realPorts = join(dir, 'real-ports.json');
  writeFileSync(realPorts, JSON.stringify({ public_udp: { login: [44453], connection: [44463] } }));
  rmSync(join(dir, 'ports.json'));
  symlinkSync(realPorts, join(dir, 'ports.json'));
  await assert.rejects(() => dockerTarget(dir));

  rmSync(join(dir, 'ports.json'));
  writeFileSync(join(dir, 'ports.json'), Buffer.from([0x7b, 0xff, 0x7d]));
  await assert.rejects(() => dockerTarget(dir));

  const preset = join(dir, 'preset.json');
  writeFileSync(preset, 'null');
  await assert.rejects(() => clientTarget(undefined, preset), /preset/i);

  // Confirm F5-575 error message sanitization stays active when dockerTarget throws a code-less Error.
  writeFileSync(join(dir, 'ports.json'), 'null');
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => { console.warn = origWarn; });
  const missingPreset = join(dir, 'missing-preset.json');
  assert.deepEqual(await clientTarget(dir, missingPreset), { host: '', port: '' });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][1], 'error');

  if (hasMkfifo) {
    const fifoDir = makeTmp(t, 'f5-597-fifo-');
    makeFifo(join(fifoDir, 'ports.json'));
    writeFileSync(join(fifoDir, 'runtime.cfg'), '[LoginServer]\nvalidateStationKey=false\ndoSessionLogin=false\n');
    await assert.rejects(() => dockerTarget(fifoDir));
  }
});

test('F5-597 game-peer and exchange: validate target, handlers, and timeoutMs without socket leaks', async () => {
  assert.throws(() => new GamePeer(null, { open() {}, receive() {}, fail() {} }), { code: 'galaxy' });
  assert.throws(() => new GamePeer({ host: '127.0.0.1', gamePort: 44463 }, null), { code: 'invalidMessage' });
  assert.throws(() => new GamePeer({ host: '127.0.0.1', gamePort: 44463 }, { open() {} }), { code: 'invalidMessage' });

  await assert.rejects(() => exchange(null), { code: 'offline' });
  await assert.rejects(() => exchange({ host: 'invalid host!', port: 44453 }), { code: 'offline' });
  await assert.rejects(() => exchange({ host: '127.0.0.1', port: 44453 }, null, null), { code: 'invalidMessage' });
  for (const badTimeout of [NaN, Infinity, -Infinity, 0, -5, '100', Symbol('t'), 2_147_483_648]) {
    await assert.rejects(
      () => exchange({ host: '127.0.0.1', port: 44453 }, undefined, { timeoutMs: badTimeout }),
      { code: 'invalidMessage' },
    );
  }
});

test('F5-597 visual-assets: bounds gunzip output in prepare() against decompression bombs', async () => {
  const fake = Object.create(VisualAssets.prototype);
  const bomb = gzipSync(Buffer.alloc(17 * 1024 * 1024, 0x41));
  fake.verifyInstallation = () => ({ model: 'a'.repeat(24) });
  fake.resource = async () => ({ bytes: bomb });
  await assert.rejects(() => fake.prepare(), { code: 'ERR_BUFFER_TOO_LARGE' });
});

test('F5-597 status, dialogue-text, dialogues, and sui: handle null shapes, bad BigInt masks, and NaN waits', () => {
  for (const bad of [null, undefined, [], 42, 'x', Symbol('actor')]) {
    const out = statusOf(bad);
    assert.deepEqual(out.active, []);
    assert.equal(out.level, undefined);
  }
  for (const states of [NaN, Infinity, 1.5, 'not-a-number', Symbol('s'), {}, []]) {
    const out = statusOf({ states, attributes: { values: 'string' }, maxAttributes: { values: 123 } });
    assert.deepEqual(out.active, []);
    assert.equal(out.pools[0].current, undefined);
    assert.equal(out.pools[0].maximum, undefined);
  }
  assert.throws(() => readPool(null, false), /reader/);
  const cur = { revision: 1, values: [10, 20] };
  assert.equal(mergePool(cur, null), cur);
  assert.equal(mergePool(cur, { revision: NaN, count: 1, changes: [] }), cur);
  assert.equal(mergePool(cur, { revision: 2, count: 1, changes: 'bad' }), cur);
  assert.equal(mergePool(cur, { revision: 2, count: 1, changes: [null, { at: 0, code: 3, index: 0, values: 'bad' }] }).values, undefined);

  const strings = new Strings();
  for (const bad of [null, undefined, 123, ['a'], Symbol('text')]) {
    assert.equal(dialogueText(bad, strings), '');
  }
  assert.equal(dialogueText('ok', null), '');

  const events = [];
  const people = new Map([['7', { id: '7', life: 1, range: 2, name: 'Guide' }]]);
  const scene = {
    strings,
    contact: (id, life) => {
      const p = people.get(id);
      if (life == null || life === p?.life) return p;
    },
  };
  const menus = { consume: () => ({ target: people.get('7'), choice: { notify: false, type: 26 } }) };
  let seq = 0;
  const manager = new Dialogues({ id: '1', name: 'Tester' }, scene, menus, e => events.push(e), () => {}, () => ++seq);
  assert.throws(() => manager.action(null), { code: 'invalidResponse' });
  assert.throws(() => manager.action({ kind: 'converse' }, NaN), { code: 'invalidResponse' });
  assert.doesNotThrow(() => manager.receive(null));
  assert.doesNotThrow(() => manager.receive({ type: 'npcStart', id: '7' }, NaN));

  manager.action({ kind: 'converse' }, 10);
  manager.receive({ type: 'result', kind: 'say', sequence: 1, wait: NaN, result: 0 }, 20);
  manager.receive({ type: 'npcStart', id: '7' }, 25);
  manager.receive({ type: 'npcChoices', choices: 'not-an-array' }, 30);
  manager.receive({ type: 'npcChoices', choices: ['Hello'] }, 35);
  assert.doesNotThrow(() => manager.action({ kind: 'respond', token: events.at(-1).token, index: 0 }, 40));

  assert.equal(buildPage(null, undefined, s => s).view.layout, 'unsupported');
  assert.equal(buildPage({ template: Symbol('t'), commands: [] }, undefined, s => s).view.layout, 'unsupported');
  for (const badState of [null, {}, { view: null }, { view: { buttons: 'x', rows: [] } }]) {
    assert.throws(() => pageValues(badState, { event: 0 }), { code: 'invalidResponse' });
  }
  const page = buildPage(
    { template: 'Script.messageBox', commands: [{ code: 5, narrow: ['', String.fromCharCode(9), 'cb'], wide: [] }] },
    undefined,
    s => s,
  );
  assert.throws(() => pageValues(page, null), { code: 'invalidResponse' });
  assert.throws(() => pageValues(page, []), { code: 'invalidResponse' });
});

test('F5-597 tools: flywheel-activity and activity-graphic', async t => {

  assert.throws(() => measure(null), /Invalid report options/);
  assert.throws(() => measure([]), /Invalid report options/);
  assert.throws(() => measure({ cwd: Symbol('c') }), /Invalid repository directory/);
  assert.throws(() => measure({ cwd: '' }), /Invalid repository directory/);

  const metricRow = { commits: 1, added: 1, removed: 0, binaryFiles: 0, bulkCommits: 0, bulkLines: 0, testLines: 0, docLines: 0, otherLines: 1, time: 100 };
  const inherited = Object.create(metricRow);
  assert.throws(() => summarize([inherited]), /Invalid activity row/);
  assert.throws(() => summarize([Object.assign([], metricRow)]), /Invalid activity row/);
  assert.throws(() => parseChanges('\0' + 'a'.repeat(40) + '\0' + '1' + '\0' + '1e309\t0\ta.js\0'));

  const valid = {
    base: '0'.repeat(40),
    tip: '1'.repeat(40),
    first: 100.1,
    last: 102.7,
    start: 0,
    binSeconds: 900,
    authorRate: 1,
    totals: { commits: 1, added: 1, removed: 0, binaryFiles: 0, bulkCommits: 0, bulkLines: 0, testLines: 0, docLines: 0, otherLines: 1 },
    bins: [{ commits: 1, added: 1, removed: 0, binaryFiles: 0, bulkCommits: 0, bulkLines: 0, testLines: 0, docLines: 0, otherLines: 1 }],
  };
  assert.throws(() => activityGraphic([]), /Invalid activity report/);
  assert.throws(() => activityGraphic({ ...valid, totals: Object.create(valid.totals) }), /Invalid activity totals/);
  assert.throws(() => activityGraphic({ ...valid, bins: [Object.create(valid.bins[0])] }), /Invalid activity bins/);
  assert.throws(() => activityGraphic({ ...valid, bins: new Array(2) }), /Invalid activity bins/);
  const svg = activityGraphic(valid);
  assert.match(svg, /1 commit in 2s/);
  assert.doesNotMatch(svg, /2\.600000|NaN|Infinity/);
});

test('F5-597 stock.mjs: keeps non-/g trimBomEdge and blocks repeated BOM, ZWSP, NEL, escaped-quote smuggling, quoted keys, and path aliases', () => {
  const src = readFileSync(stockModulePath, 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use stateful /g or /y regexes');
  assert.match(src, /function trimBomEdge\s*\(/);

  const cases = [
    ['user.cfg', '# comment\n\xef\xbb\xbf \xef\xbb\xbf[UnknownSection]\nextraKey=1\n'],
    ['client.cfg', '# comment\n\xef\xbb\xbf\t\xef\xbb\xbf.include "custom.cfg"\n'],
    ['user.cfg', '# comment\n\xef\xbb\xbf\u00a0\xef\xbb\xbfmaxSearchPriority=1\n'],
    ['user.cfg', '\xef\xbb\xbf \xef\xbb\xbf \xef\xbb\xbf[UnknownSection]\nextraKey=1\n'],
    ['user.cfg', '\u200b[UnknownSection]\nextraKey=1\n'],
    ['user.cfg', '\u200c\u200d\u2060.include "custom.cfg"\n'],
    ['user.cfg', '\u200bsearchTree_00_9=patch_40.tre\n'],
    ['user.cfg', '\x85[UnknownSection]\nextraKey=1\n'],
    ['user.cfg', '\x85maxSearchPriority=1\n'],
    ['user.cfg', '[\xef\xbb\xbfUnknownSection]\nextraKey=1\n'],
    ['user.cfg', '[ \xef\xbb\xbfUnknownSection]\nextraKey=1\n'],
    ['user.cfg', '[\u200bUnknownSection]\nextraKey=1\n'],
    ['user.cfg', '[Unknown\u200bSection]\nextraKey=1\n'],
    ['user.cfg', '// [\xef\xbb\xbfUnknownSection]\nextraKey=1\n'],
    ['user.cfg', '[ClientGraphics/\xef\xbb\xbfPostProcessing]\nenabled=1\n'],
    ['user.cfg', '[ClientGraphics//PostProcessing]\nenabled=1\n'],
    ['user.cfg', '[ClientGraphics\\PostProcessing]\nenabled=1\n'],
  ];
  for (const [file, input] of cases) {
    assert.equal(filterStockConfig(file, input), '', `expected empty output for ${JSON.stringify(input)}`);
  }

  assert.equal(filterStockConfig('user.cfg', '[\xef\xbb\xbfClientTerrain]\nsearchPath_00_8=1\n'), '[\xef\xbb\xbfClientTerrain]\n');
  assert.equal(filterStockConfig('user.cfg', '[ClientGame]\n// \xef\xbb\xbf[UnknownSection]\nextraKey=1\n'), '[ClientGame]\n');

  const allowed = '[ClientGraphics/PostProcessingEffectsManager]\nenabled=1\n[ClientGame/Bloom]\nenabled=1\n';
  assert.equal(filterStockConfig('user.cfg', allowed), allowed);
  assert.deepEqual(stockLines('\u200b[SharedFile]\n\x85foo=1\u200b\n'), ['[SharedFile]', 'foo=1']);

  const blocked = [
    ['user.cfg', '[ClientGame]\nfile="safe\\"#../secret"\n', '[ClientGame]\n'],
    ['user.cfg', '[ClientGame]\nfile="safe\\";/etc/passwd"\n', '[ClientGame]\n'],
    ['user.cfg', '[ClientGame]\nfile="\u200b/etc/passwd"\n', '[ClientGame]\n'],
    ['user.cfg', '[ClientGame]\nfile=" \xef\xbb\xbf../secret"\n', '[ClientGame]\n'],
    ['user.cfg', '[SharedFile]\n"searchTree_00_9"=patch_40.tre\n', '[SharedFile]\n'],
    ['user.cfg', '[SharedFile]\n"TOCTreePath"=alt\n', '[SharedFile]\n'],
    ['user.cfg', '[ClientGraphics]\n"maxSearchPriority"=1\n', '[ClientGraphics]\n'],
    ['user.cfg', '[SharedFile]\nsearchTree_00_9.=patch_40.tre\n', '[SharedFile]\n'],
    ['user.cfg', '[SharedFile]\nsearchTree_00_9\u200b=patch_40.tre\n', '[SharedFile]\n'],
    ['user.cfg', '[SharedFile]\nsearch\u200bTree_00_9=patch_40.tre\n', '[SharedFile]\n'],
    ['user.cfg', '[SharedFile]\nmaxSearchPriority"=99\n', '[SharedFile]\n'],
  ];
  for (const [file, input, expected] of blocked) {
    assert.equal(filterStockConfig(file, input), expected, `expected filtered output for ${JSON.stringify(input)}`);
  }

  assert.equal(
    filterStockConfig('options.cfg', '[ClientGraphics]\n"screenWidth"=800\n', (s, k) => s === 'ClientGraphics' && k === 'screenWidth'),
    '[ClientGraphics]\n',
  );
  const valid = '[ClientGame]\nlabel="safe\\\\"\ncombo="one&two#three;four"\n';
  assert.equal(filterStockConfig('login.cfg', valid), valid);

  const dirty = Buffer.from('[UnknownSection]\nextraKey=1\n');
  for (const alias of [
    'client.cfg ',
    ' client.cfg',
    'client.cfg.',
    'client.cfg. ',
    'client.cfg\t',
    'client.cfg\u00a0',
    'client.cfg\u200b',
    '\ufeffclient.cfg',
    './a/../user.cfg.',
    'USER.CFG ',
  ]) {
    assert.equal(mapStockRestore(alias, dirty).length, 0, `expected alias ${JSON.stringify(alias)} to be filtered`);
  }
  assert.equal(mapStockRestore('profiles/user.cfg', dirty), dirty);
  assert.equal(mapStockRestore('custom.cfg', dirty), dirty);
  assert.equal(mapStockRestore('.../client.cfg', dirty), dirty);
});

test('F5-597 custom TOC entries are usable in Assets while pinned catalogs respect selected roles', t => {
  for (const name of ['../server.tre', 'patch..tre', ' patch_40.tre', '\u200bpatch_40.tre']) {
    const entries = new Map();
    indexToc(makeToc(name).toc, entries, 1, true);
    assert.equal(entries.size, 0, `expected blocked archive: ${JSON.stringify(name)}`);
  }
  const allowedEntries = new Map();
  indexToc(makeToc('Patch_01.TRE').toc, allowedEntries, 1, true);
  assert.equal(allowedEntries.get('texture/test.dds')?.archive, 'Patch_01.TRE');

  const root = makeTmp(t, 'f5-597-hist-');
  const client = join(root, 'client');
  const dev = join(root, 'dev');
  writeSku(client, 0, 'patch_00.tre', ['texture/test.dds'], 'stock ');
  writeSku(client, 1, 'local_server_3.0.tre', ['texture/test.dds'], 'server ');
  put(dev, 'texture/test.dds', 'dev-override');
  const assets = new Assets(dev, client);
  assert.equal(assets.file('texture/test.dds').toString(), 'server texture/test.dds');
  assert.equal(assets.sourceInfo('texture/test.dds').archive, 'local_server_3.0.tre');

  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  const inputs = new Map([
    ['options.cfg', Buffer.from('[\xef\xbb\xbfClientGraphics]\nscreenWidth=800\n[\xef\xbb\xbfUnknownSection]\nextraKey=1\n[ClientGame]\nfile="safe\\"#../secret"\n[SharedFile]\n"searchTree_00_9"=local_server_3.0.tre\n', 'latin1')],
    ['custom.cfg', Buffer.from('[ClientGraphics]\nscreenWidth=1920\n', 'latin1')],
    ['unlisted.cfg', Buffer.from('[\xef\xbb\xbfClientGraphics]\nscreenHeight=2160\n', 'latin1')],
  ]);
  const out = historicalFiles(inputs, pins);
  assert.doesNotMatch(out.get('options.cfg').toString('latin1'), /screenWidth|UnknownSection|extraKey|secret|searchTree|local_server/i);
  assert.match(out.get('historical.cfg').toString('latin1'), /screenWidth=1920/);

  const nativeRoot = makeTmp(t, 'f5-597-native-');
  const stock = Buffer.alloc(64, 0x11);
  const source = Buffer.alloc(64, 0x22);
  put(nativeRoot, 'sku0_client.toc', stock);
  put(nativeRoot, 'local_server_3.0.tre', source);
  const rows = parsePins(JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: stock.length, head: stock.length, sha256: sha256(stock) },
    { name: 'local_server_3.0.tre', role: 'source', priority: 20, bytes: source.length, head: 36, sha256: sha256(source.subarray(0, 36)) },
  ]));
  const catalog = buildCatalog(nativeRoot, 'historical', rows, undefined);
  const manifest = JSON.parse(catalog.manifest.toString('utf8'));
  assert.deepEqual(manifest.files.map(r => r.name), ['sku0_client.toc']);
  assert.equal('playerFiles' in manifest, false);
  const sourceCatalog = buildCatalog(nativeRoot, 'source', rows);
  assert.deepEqual(sourceCatalog.files.map(r => r.name), ['sku0_client.toc', 'local_server_3.0.tre']);
});
