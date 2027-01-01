// A game folder in which an archive is missing, without which the native client stops: the start page names the file and
// does not open the native client. The browser client is not affected. A folder that the game can start from has nothing
// to remark.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import fs, { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { deflateSync } from 'node:zlib';
import { gateway } from '../server.js';
import { GameFiles } from '../lib/game-files.js';
import { START_TABLE, folderNames, playerArchives, playerSettings } from '../lib/player-archives.js';

const source = readFileSync('public/client.js', 'utf8');
const start = source.indexOf('function fileIssue(');
const fileIssue = runInNewContext('const errors = {};' + source.slice(start, source.indexOf('\n}\n', start) + 3) + 'fileIssue');

const list = names => Buffer.from(names.map(n => n + '\0').join(''), 'latin1');
function tre(names = []) {
  const head = Buffer.alloc(36), text = list(names), table = Buffer.alloc(24 * names.length);
  head.write('EERT5000', 0, 'latin1');
  [names.length, 36, 0, table.length, 0, text.length, text.length].forEach((v, i) => head.writeUInt32LE(v, 8 + 4 * i));
  return Buffer.concat([head, table, text]);
}
// packed: the list of file names compressed, as the format allows.
function toc(archives, names = [], packed = false) {
  const head = Buffer.alloc(36), members = list(archives), text = list(names), table = Buffer.alloc(24 * names.length);
  const stored = packed ? deflateSync(text) : text;
  head.write(' COT1000', 0, 'latin1');
  head[9] = packed ? 2 : 0;
  [names.length, table.length, stored.length, text.length, archives.length, members.length].forEach((v, i) => head.writeUInt32LE(v, 12 + 4 * i));
  return Buffer.concat([head, members, table, stored]);
}
const cfg = (...lines) => '[SharedFile]\n' + lines.join('\n') + '\n';
// Two indexes, as the usual game has: only the first lists the table that the game starts with.
const whole = () => ({
  'client.cfg': cfg('searchTOC_00_0=sku0_client.toc', 'searchTOC_01_1=sku1_client.toc', 'searchTree_00_8=server.tre'),
  'sku0_client.toc': toc(['data_00.tre'], ['appearance/a.apt', START_TABLE]), 'data_00.tre': tre(['appearance/a.apt', START_TABLE]),
  'sku1_client.toc': toc(['data_01.tre'], ['appearance/b.apt']), 'data_01.tre': tre(['appearance/b.apt']),
  'server.tre': tre(['datatables/own.iff']),
});
function folder(t, files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'swg-missing-file-'))), dir = join(root, 'game');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dir);
  for (const [name, data] of Object.entries(files)) {
    if (name.includes('/')) mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), data);
  }
  return { root, dir };
}
function missing(t, files) {
  const { dir } = folder(t, files), names = folderNames(dir);
  return playerArchives(dir, names, playerSettings(dir, names).files).missing;
}
const without = (files, ...names) => Object.fromEntries(Object.entries(files).filter(([name]) => !names.includes(name)));

test('a whole folder has nothing missing: the usual indexes, or one archive for everything', t => {
  assert.deepEqual(missing(t, whole()), []);
  assert.deepEqual(missing(t, { 'client.cfg': cfg('searchTree_00_1=all.tre'), 'all.tre': tre([START_TABLE]) }), []);
});

test('the main index is named when it is not there, also with other upper and lower case', t => {
  assert.deepEqual(missing(t, without(whole(), 'sku0_client.toc')), ['sku0_client.toc']);
  assert.deepEqual(missing(t, { ...without(whole(), 'sku0_client.toc', 'client.cfg'), 'Client.CFG': cfg('searchTOC_00_0=SKU0_Client.TOC', 'searchTree_00_8=Server.TRE') }), ['sku0_client.toc']);
  assert.deepEqual(missing(t, { ...without(whole(), 'sku0_client.toc'), 'SKU0_Client.TOC': whole()['sku0_client.toc'] }), []);
});

test('a server with its own name for the index', t => {
  const files = { ...without(whole(), 'sku0_client.toc'), 'client.cfg': cfg('searchTOC_00_0=ourserver.toc', 'searchTOC_01_1=sku1_client.toc') };
  assert.deepEqual(missing(t, files), ['ourserver.toc']);
  assert.deepEqual(missing(t, { ...files, 'ourserver.toc': whole()['sku0_client.toc'] }), []);
});

test('an index that the game can do without is skipped, as the game does', t => {
  assert.deepEqual(missing(t, without(whole(), 'sku1_client.toc')), []);
  const files = without(whole(), 'sku0_client.toc'), names = ['datatables/own.iff', START_TABLE];
  assert.deepEqual(missing(t, { ...files, 'server.tre': tre(names) }), [], 'an archive has the table');
  assert.deepEqual(missing(t, { ...files, 'sku1_client.toc': toc(['data_01.tre'], names) }), [], 'another index has it');
  assert.deepEqual(missing(t, { ...files, 'sku1_client.toc': toc(['data_01.tre'], names, true) }), [], 'another index has it, compressed');
  assert.deepEqual(missing(t, { ...files, ['Datatables/Manifest/skufree.iff']: 'x' }), [], 'it lies unpacked in the folder');
  assert.deepEqual(missing(t, { ...files, 'client.cfg': files['client.cfg'] + 'searchPath_00_9=own\n', ['own/' + START_TABLE]: 'x' }), [], 'it lies unpacked in a named folder');
  for (const priority of [7, 21]) {
    const path = 'searchPath_00_' + priority + '=own';
    assert.deepEqual(missing(t, { ...files, 'client.cfg': files['client.cfg'] + path + '\n', ['own/' + START_TABLE]: 'x' }),
      ['sku0_client.toc'], 'an inactive loose search path cannot supply the startup table');
  }
  assert.deepEqual(missing(t, { ...files, 'client.cfg': cfg('maxSearchPriority=5', 'searchTOC_00_9=sku0_client.toc', 'searchTree_00_1=server.tre') }), [], 'the game never looks at that line');
});

test('an archive that cannot be read leaves the decision to the game', t => {
  const files = without(whole(), 'sku0_client.toc');
  assert.deepEqual(missing(t, { ...files, 'server.tre': 'damaged' }), []);
  assert.deepEqual(missing(t, { ...files, 'sku1_client.toc': 'damaged' }), []);
});

// The start page may refuse only what the game page refuses: a folder that plays is never refused.
const cases = () => {
  const all = whole(), own = { 'client.cfg': cfg('searchTree_00_3=OurServer_main.tre', 'searchTree_00_2=ourserver_maps.tre', 'searchTree_00_1=not_shipped.tre'),
    'ourserver_main.tre': tre([START_TABLE]), 'OurServer_Maps.tre': tre(['terrain/x.trn']) };
  return {
    whole: all, 'no main index': without(all, 'sku0_client.toc'), 'no second index': without(all, 'sku1_client.toc'),
    'no archive of the main index': without(all, 'data_00.tre'), 'no archive of the second index': without(all, 'data_01.tre'),
    'no server archive': without(all, 'server.tre'), 'only the settings and the server archive': without(all, 'sku0_client.toc', 'sku1_client.toc'),
    "a server's own archives": own, "a server's own archives, one absent": without(own, 'OurServer_Maps.tre'),
    "a server's own index": { ...own, 'client.cfg': cfg('searchTOC_00_0=ourserver.toc'), 'ourserver.toc': toc(['ourserver_main.tre'], [START_TABLE]) },
    "a server's own index, its archive absent": { 'client.cfg': cfg('searchTOC_00_0=ourserver.toc'), 'ourserver.toc': toc(['ourserver_main.tre'], [START_TABLE]) },
    'an unreadable index': { ...all, 'sku1_client.toc': 'damaged' },
  };
};
test('the start page refuses exactly the folders that the game page refuses', async t => {
  const refused = [];
  for (const [what, list] of Object.entries(cases())) {
    const { root, dir } = folder(t, list), app = join(root, 'app');
    mkdirSync(app);
    writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
    const files = new GameFiles({ file: join(root, 'game-folders.json'), client: dir, native: true });
    const state = await files.status();
    // The game page is asked about the folder as if the start page had no objection.
    const srv = gateway({ host: '127.0.0.1', port: 41002 }, { status: async () => ({ ready: true, folder: dir, edition: 'historical' }) },
      { native: { appDir: app, present: 'canvas', followGame: true } });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    const origin = 'http://127.0.0.1:' + srv.address().port, get = path => fetch(origin + '/native/' + path, { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'X-SWG-Archive': 'range-v1' } });
    await get('config.json');
    const r = await get('archive/manifest'), body = await r.json();
    srv.closeAllConnections(); srv.close(); files.close();
    const named = body.error === 'archives' && body.missing ? body.missing.join(', ') : '';
    assert.equal(state.missing ?? '', named, what);
    if (named) refused.push(what);
  }
  assert.deepEqual(refused, ['no main index', 'no archive of the main index', 'no archive of the second index',
    'only the settings and the server archive', "a server's own index, its archive absent"]);
});

// An installation as the browser client checks it: one archive with a model, a mesh, a floor, a texture and the templates.
const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const size = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const cat = (...parts) => Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
const chunk = (id, ...data) => { const body = cat(...data); return cat(id, size(body.length), body); };
const form = (id, ...data) => chunk('FORM', id, ...data);
function browserFiles() {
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
  const records = [], payloads = [], names = Object.keys(files).map(name => name + '\0').join('');
  let at = 0;
  for (const bytes of Object.values(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(word(2), word(0), word(0), word(at), word(bytes.length), word(payload.length)));
    payloads.push(payload);
    at += payload.length;
  }
  return { 'demo.tre': cat(...payloads), 'sku0_client.toc': cat(' COT1000', word(0), word(records.length), word(24 * records.length),
    word(names.length), word(names.length), word(1), word(9), 'demo.tre\0', ...records, names) };
}

test('a native selection reads the winning configuration once and only checks again on request', async t => {
  const { root, dir } = folder(t, whole());
  const files = new GameFiles({ file: join(root, 'folders.json'), client: dir, native: true });
  t.after(() => files.close());
  const original = fs.openSync;
  let reads = 0;
  fs.openSync = (path, ...args) => {
    if (path === join(dir, 'client.cfg')) reads++;
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.equal((await files.status()).ready, true);
    assert.equal((await files.status()).folder, dir);
    assert.equal(reads, 1);
    assert.equal((await files.status(true)).ready, true);
    assert.equal(reads, 2);
    assert.equal((await files.choose(undefined, root)).folder, dir);
    assert.equal(reads, 4, 'one current-folder check and one child probe');
  } finally {
    fs.openSync = original;
    syncBuiltinESMExports();
  }
});

test('the browser client keeps working in a folder where only the native client would stop', async t => {
  const guard = setTimeout(() => {}, 20000);   // the model reader does not keep the process alive
  t.after(() => clearTimeout(guard));
  const list = { ...browserFiles(), 'client.cfg': cfg('searchTOC_00_0=sku0_client.toc', 'searchTOC_01_1=ourserver.toc'), 'ourserver.toc': toc(['gone.tre'], ['a/b.iff']) };
  const { root, dir } = folder(t, list), states = {};
  for (const native of [false, true]) {
    const files = new GameFiles({ file: join(root, `folders-${native}.json`), client: '', native });
    t.after(() => files.close());
    states[native] = await files.choose(undefined, dir);
    assert.equal(states[native].ready, true);
    if (native) assert.equal(files.assets, undefined, 'native selection leaves the browser reader idle');
    const [assets, other] = await Promise.all([files.requireAssets(), files.requireAssets()]);
    assert.equal(assets, other, 'concurrent requests share a verified reader');
    assert.equal(assets.verifyInstallation().count, 6);
    assert.ok((await assets.resource(assets.register('texture/demo.dds'))).bytes.length > 0, 'it still reads the archives');
    assert.deepEqual(await files.status(true), states[native], 'and the next check changes nothing');
  }
  assert.deepEqual(states.false, { ready: true, folder: dir, count: 6, archives: 1 }, 'alone it hears nothing about the native client');
  assert.deepEqual(states.true, { ready: true, folder: dir, archives: 3, missing: 'gone.tre' });
});

test('switching native folders discards an in-flight browser reader and preserves the new selection', async t => {
  const { root, dir } = folder(t, { ...browserFiles(), 'client.cfg': cfg('searchTOC_00_0=sku0_client.toc') });
  const next = folder(t, { 'only.tre': tre([START_TABLE]), 'client.cfg': cfg('searchTree_00_1=only.tre') }).dir;
  const files = new GameFiles({ file: join(root, 'folders.json'), client: dir, native: true });
  t.after(() => files.close());
  assert.equal((await files.status()).ready, true);
  assert.equal(files.assets, undefined);
  const previous = assert.rejects(files.requireAssets(), { code: 'gameFiles' });
  const selected = await files.choose(undefined, next);
  await previous;
  assert.equal(selected.folder, next);
  assert.equal(files.assets, undefined);
  await assert.rejects(files.requireAssets(), { code: 'gameFiles' });
  assert.equal((await files.status()).ready, true, 'a failed browser verification leaves the native folder usable');
  assert.equal((await files.status()).folder, next);
});

function page(preset) {
  const nodes = {}, names = ['displayFiles', 'fileIssue'];
  const node = () => ({ classList: { toggle() {} }, setAttribute() {}, querySelector: node });
  const $ = id => nodes[id] ??= node(), submit = $('submit');
  const code = names.map(name => { const at = source.indexOf(`function ${name}(`); return source.slice(at, source.indexOf('\n}\n', at) + 3); }).join('');
  const show = runInNewContext('let filesReady, nativeStops; const errors = {};' + code + 'displayFiles', { $, submit, preset, checking: false, showNativeSignIn() {} });
  return { $, submit, show };
}

test('"Sign in" is off for the native client only', () => {
  const state = { ready: true, folder: '/game', count: 6, archives: 1, missing: 'gone.tre' };
  const native = page({ native: '/native/' });
  native.show(state);
  assert.equal(native.submit.disabled, true);
  assert.equal(native.$('files-label').textContent, 'Game files missing');
  assert.equal(native.$('recheck-folder').hidden, false);
  assert.match(native.$('folder-error').textContent, /^This game file is missing from the folder: gone\.tre\./);
  native.show({ ...state, missing: undefined });
  assert.deepEqual([native.submit.disabled, native.$('files-label').textContent, native.$('folder-error').hidden], [false, 'Game files ready', true]);
  const browser = page({});
  browser.show(state);
  assert.deepEqual([browser.submit.disabled, browser.$('files-label').textContent, browser.$('folder-error').hidden], [false, 'Game files ready', true]);
});

for (const [what, name] of [['index', 'sku0_client.toc'], ['archive', 'data_00.tre']]) {
  test(`a missing ${what} is named until it is back`, async t => {
    const { root, dir } = folder(t, whole());
    const files = new GameFiles({ file: join(root, 'game-folders.json'), client: '', native: true });
    t.after(() => files.close());
    symlinkSync(dir, join(root, 'link'), 'junction');
    renameSync(join(dir, name), join(root, name));
    for (const path of [dir, join(root, 'link')]) {
      const state = await files.choose(undefined, path);
      assert.deepEqual([state.ready, state.missing, state.folder], [true, name, dir]);
    }
    renameSync(join(root, name), join(dir, name));
    assert.equal('missing' in await files.recheck(), false, '"Check again" after the file is back');
    renameSync(join(dir, name), join(root, name));
    assert.equal((await files.status(true)).missing, name, 'a file that goes away later');
  });
}
