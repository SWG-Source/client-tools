import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import * as gameFiles from '../lib/game-files.js';
import { GameFiles, installationFolder, listFolders } from '../lib/game-files.js';
import { gateway } from '../server.js';

const cat = (...parts) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p) : p));
const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function chunk(tag, ...parts) {
  const data = cat(...parts);
  return cat(tag, word(data.length).reverse(), data);
}
const form = (name, ...parts) => chunk('FORM', name, ...parts);

// Tiny synthetic installation with real TOC offsets, compressed TRE data,
// a template map, meshes and a single 4x4 DXT1 block.
async function install(dir, pixel = 33) {
  await mkdir(dir);
  const dds = Buffer.alloc(136);
  dds.write('DDS '); dds.writeUInt32LE(4, 12); dds.writeUInt32LE(4, 16);
  dds.write('DXT1', 84); dds[128] = pixel;
  const triangle = cat(word(1), word(0), word(1), word(2));
  const files = {
    'misc/object_template_crc_string_table.iff': form('CSTB',
      chunk('CRCT', word(123)), chunk('STRT', word(0)), chunk('STNG', 'object/test.iff\0')),
    'appearance/mesh/demo.msh': form('MESH', form('SPS ', chunk('NAME', 'shader/test.sht\0'),
      form('VTXA', chunk('INFO', word(0), word(3)), chunk('DATA', Buffer.alloc(36))),
      chunk('INDX', word(3), Buffer.of(0,0,1,0,2,0)))),
    'appearance/mesh/demo.mgn': form('SKMG', form('0004', chunk('POSN', Buffer.alloc(36)),
      form('PSDT', chunk('NAME', 'shader/test.sht\0'), chunk('PIDX', word(3), word(0), word(1), word(2)),
        chunk('TCSD', Buffer.alloc(24)), chunk('ITL ', triangle)))),
    'appearance/collision/demo.flr': form('FLOR', chunk('VERT', word(3), Buffer.alloc(36)), chunk('TRIS', triangle)),
    'texture/demo.dds': dds,
  };
  const records = [], payloads = [], names = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const payload = deflateSync(bytes);
    records.push(cat(word(2), word(0), word(0), word(offset), word(bytes.length), word(payload.length)));
    payloads.push(payload);
    names.push(name + '\0');
    offset += payload.length;
  }
  const archive = 'data_00.tre\0';
  await writeFile(join(dir, 'sku0_client.toc'), cat(' COT1000', word(0), word(names.length),
    Buffer.alloc(16), word(archive.length), archive, ...records, ...names));
  await writeFile(join(dir, 'data_00.tre'), cat(...payloads));
  return dir;
}

async function fixture(t, pick) {
  const dir = await mkdtemp(join(tmpdir(), 'swg-files-'));
  const file = join(dir, 'game-folders.json');
  const game = new GameFiles({ file, client: '', pick });
  t.after(async () => {
    game.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, file, game };
}

test('setup verifies the selected archives, persists the folder, and switches the visual worker without restarting', async t => {
  let next;
  const { dir, file, game } = await fixture(t, () => next);
  const clientdata = join(dir, 'optional data');
  await writeFile(file, '\uFEFF' + JSON.stringify({ clientdata }));
  assert.equal((await game.status()).ready, false);
  next = await install(join(dir, 'SWG A'));
  const first = await game.choose();
  assert.deepEqual(first, { ready: true, folder: next, count: 5, archives: 1 });
  assert.deepEqual(JSON.parse(await readFile(file)), { clientdata, client: next });
  const pixel = async () => {
    const assets = await game.requireAssets();
    return (await assets.resource(assets.register('texture/demo.dds'))).bytes[128];
  };
  // Keep the event loop alive while the unreferenced visual worker starts.
  const guard = setTimeout(() => {}, 10000);
  t.after(() => clearTimeout(guard));
  assert.equal(await pixel(), 33);
  next = await install(join(dir, 'SWG B'), 91);
  assert.equal((await game.choose()).ready, true);
  assert.equal(await pixel(), 91);
  assert.equal((await game.reload()).folder, next);
  assert.equal(await pixel(), 91);
});

test('retry verifies a repaired selection and saves it only after it passes', async t => {
  const { dir, file, game } = await fixture(t);
  const candidate = join(dir, 'detached');
  assert.equal((await game.choose(undefined, candidate)).issue, 'folder');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await install(candidate);
  assert.equal((await game.recheck()).ready, true);
  assert.equal(JSON.parse(await readFile(file)).client, candidate);
});

test('cancel, invalid replacement, and a missing drive never erase a good selection', async t => {
  let next;
  const { dir, file, game } = await fixture(t, () => next);
  const working = next = await install(join(dir, 'working'));
  assert.equal((await game.choose()).ready, true);
  next = '';
  assert.equal((await game.choose()).folder, working);
  next = join(dir, 'incomplete');
  await mkdir(next);
  await writeFile(join(next, 'sku0_client.toc'), ' COT1000');
  await writeFile(join(next, 'data_01.tre'), 'empty');
  const invalid = await game.choose();
  assert.equal(invalid.issue, 'index');
  assert.equal(invalid.folder, working);
  assert.equal((await game.status()).ready, true);
  assert.equal(JSON.parse(await readFile(file)).client, working);
  await rename(working, join(dir, 'disconnected'));
  await assert.rejects(game.requireAssets(), { code: 'gameFiles' });
  assert.equal((await game.status()).ready, false);
  await rename(join(dir, 'disconnected'), working);
  assert.equal((await game.reload()).ready, true);
});

test('a missing, truncated or unreadable archive fails even with loose files in another folder', async t => {
  const { dir, file, game } = await fixture(t);
  const client = await install(join(dir, 'broken'));
  await writeFile(file, JSON.stringify({ client, clientdata: dir }));
  const archive = join(client, 'data_00.tre');
  const raw = await readFile(archive);
  await rename(archive, join(dir, 'data_00.tre'));
  assert.equal((await game.status()).issue, 'archive');
  assert.equal((await game.status()).detail, 'data_00.tre');
  await writeFile(archive, raw.subarray(0, -1));
  assert.equal((await game.reload()).issue, 'archive');
  await writeFile(archive, Buffer.alloc(raw.length));
  assert.equal((await game.reload()).ready, false);
  await writeFile(archive, raw);
  assert.equal((await game.reload()).ready, true);
  await writeFile(archive, 'short');
  await assert.rejects(game.requireAssets(), { code: 'gameFiles' });
});

test('the native client also takes a game folder in a Windows share', () => {
  const share = '\\\\Game-PC\\Games\\SWG';
  for (const value of [share, '"' + share + '"', share + '\\', '//Game-PC/Games/SWG', share + '\\sku0_client.toc'])
    assert.equal(installationFolder(value, 'win32', true), share, value);
  for (const value of ['\\\\?\\C:\\SWG', '\\\\.\\pipe\\SWG', '\\\\Game-PC', '\\\\Game-PC\\', share + '\\..\\x', '\\\\\\Game-PC\\Games'])
    assert.equal(installationFolder(value, 'win32', true), undefined, value);
  assert.equal(installationFolder('X:\\SWG', 'win32', true), 'X:\\SWG');
  assert.equal(gameFiles.allowedRoot(share, 'win32', true), true);
  assert.equal(gameFiles.allowedRoot(share, 'win32', false), false);
  assert.equal(gameFiles.allowedRoot('\\\\?\\C:\\SWG', 'win32', true), false);
  assert.equal(gameFiles.allowedRoot('X:\\SWG', 'win32', false), true);
  assert.equal(gameFiles.allowedRoot('//server/share', 'linux', true), false);
});

test('paste accepts Explorer paths and rejects relative, UNC, device and stream names', () => {
  const client = 'X:\\Test Games\\Install 2';
  assert.equal(installationFolder('  "' + client + '"  '), client);
  assert.equal(installationFolder('X:/Test Games/Install 2/'), client);
  assert.equal(installationFolder('"' + client + '\\SKU0_client.toc"'), client);
  for (const value of [null, {}, [], '', 'SWG', 'X:SWG', '/tmp', '\\\\server\\share', '//server/share',
    '\\\\?\\C:\\SWG', '\\\\.\\pipe\\SWG', 'C:\\..\\SWG', 'C:/nul.txt', 'D:/client:meta',
    'C:/Dir\0', 'C:/Dir\n', 'C:/Bad*', 'C:/Bad.', 'C:/' + 'x'.repeat(1024)]) {
    assert.equal(installationFolder(value), undefined, String(value));
  }
});

test('the local API gates play, rejects extra path fields and serializes native folder picks', async t => {
  const selected = Promise.withResolvers(), opened = Promise.withResolvers();
  const { dir, game } = await fixture(t, () => { opened.resolve(); return selected.promise; });
  const client = await install(join(dir, 'verified'));
  const server = gateway({ host: '127.0.0.1', port: 49153 }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (endpoint, data, origin = base) => fetch(base + '/api/' + endpoint, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const choose = { action: 'choose' };
  assert.equal((await post('game-files', choose, 'https://example.invalid')).status, 403);
  assert.equal((await post('game-files', { ...choose, path: client })).status, 400);
  assert.equal((await (await post('game-files', { action: 'status' })).json()).ready, false);
  for (const route of ['login', 'enter', 'preview']) {
    const res = await post(route, { username: 'Pilot' });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: 'gameFiles' });
  }
  const pending = post('game-files', choose);
  await opened.promise;
  assert.equal((await post('game-files', choose)).status, 409);
  assert.equal((await post('login', { username: 'Pilot' })).status, 409);
  selected.resolve(client);
  assert.equal((await (await pending).json()).ready, true);
  assert.equal((await (await post('game-files', { action: 'recheck' })).json()).folder, client);
});

test('local navigation only returns subfolders, flags the game index and handles a disconnected directory', async t => {
  const { dir } = await fixture(t);
  await mkdir(join(dir, 'Install 10'));
  await mkdir(join(dir, 'Install 2'));
  await writeFile(join(dir, 'private.txt'), 'not shown');
  const result = await listFolders(dir);
  assert.deepEqual(result.folders, ['Install 2', 'Install 10']);
  assert.equal(result.index, false);
  assert.equal((await listFolders(join(dir, 'missing'))).issue, 'folder');
  const installation = await install(join(dir, 'game'));
  assert.equal((await listFolders(installation)).index, true);
});

test('cancelling a legacy picker releases setup and the in-app picker runs without Windows dialogs', { timeout: 15000 }, async t => {
  const opened = Promise.withResolvers(), stopped = Promise.withResolvers();
  let calls = 0;
  const { dir, file, game } = await fixture(t, signal => {
    calls++;
    if (calls !== 1) return client;
    opened.resolve();
    return new Promise(resolve => signal.addEventListener('abort', () => {
      resolve('');
      stopped.resolve();
    }, { once: true }));
  });
  const client = await install(join(dir, 'SWG Files'));
  const server = gateway({ host: '127.0.0.1', port: 49153 }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (data, signal, origin = base) => fetch(base + '/api/game-files', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(data), signal,
  });
  const browse = { action: 'choose' };
  const use = { action: 'use', folder: 'D:\\Games\\SWG' };
  assert.equal((await post(use, undefined, 'https://example.invalid')).status, 403);
  for (const data of [{ ...browse, folder: use.folder }, { ...use, path: 'extra' }, { action: 'use' },
    { ...use, folder: '../bad' }, { ...use, folder: '\\\\server\\share' }]) {
    assert.equal((await post(data)).status, 400);
  }
  const controller = new AbortController();
  const pending = post(browse, controller.signal);
  await opened.promise;
  assert.equal((await post({ action: 'recheck' })).status, 409);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await stopped.promise;
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  if (process.platform === 'win32') {
    const listing = { action: 'browse', folder: dir };
    assert.equal((await post(listing, undefined, 'https://example.invalid')).status, 403);
    assert.equal((await post({ ...listing, folder: '//server/share' })).status, 400);
    assert.equal((await post({ ...listing, path: dir })).status, 400);
    const drives = await (await post({ ...listing, folder: '' })).json();
    assert.ok(drives.folders.includes(client.slice(0, 3)));
    assert.deepEqual((await (await post(listing)).json()).folders, ['SWG Files']);
    const view = await (await post({ ...listing, folder: client })).json();
    assert.deepEqual(view, { folder: client, parent: dir, index: true, folders: [] });
    await assert.rejects(readFile(file), { code: 'ENOENT' });
    const folder = '"' + join(client, 'sku0_client.toc') + '"';
    const result = await (await post({ action: 'use', folder })).json();
    assert.equal(result.ready, true);
    assert.equal(result.folder, client);
    const bad = await (await post({ action: 'use', folder: dir })).json();
    assert.equal(bad.issue, 'index');
    assert.equal(bad.folder, client);
    assert.equal(JSON.parse(await readFile(file)).client, client);
    assert.equal(calls, 1);
  }
});

// Runs one block as if the gateway were on another system. Only this package's own
// process.platform checks see it; Node's fs keeps the real platform.
async function onPlatform(platform, run) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  try { return await run(); }
  finally { Object.defineProperty(process, 'platform', real); }
}

async function folderApi(t, game) {
  const server = gateway({ host: '127.0.0.1', port: 49153 }, game);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  return (data, origin = base) => fetch(base + '/api/game-files', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
}

test('POSIX paste accepts absolute paths and rejects relative, traversal, network and control forms', () => {
  const posix = value => installationFolder(value, 'linux');
  for (const [value, expected] of [
    ['/games/SWG', '/games/SWG'], ['  "/games/My SWG/"  ', '/games/My SWG'], ["'/games/My SWG'", '/games/My SWG'],
    ['/games//SWG///', '/games/SWG'], ['/games/SWG/SKU0_client.toc', '/games/SWG'], ['/', '/'],
    ['/games/SWG: old?', '/games/SWG: old?'],
  ]) {
    assert.equal(posix(value), expected, value);
    assert.equal(installationFolder(value, 'darwin'), expected, value);
    assert.equal(installationFolder(value, 'win32'), undefined, value);
    assert.equal(installationFolder(value), undefined, value);
  }
  for (const value of [undefined, null, {}, [], 7, '', ' ', 'SWG', './SWG', '~/SWG', '../SWG', '/games/../etc', '/games/..',
    '/games/./SWG', '"/games/../etc"', '//server/share', '///server/share', '\\\\server\\share', 'smb://server/share',
    'file:///games/SWG', 'C:\\SWG', 'C:/SWG', '/games\\..\\etc', '/games/SWG\0', '/games/SWG\n', '/games/\x7f',
    '/' + 'x'.repeat(1024)]) {
    assert.equal(posix(value), undefined, String(value));
  }
});

test('the folder API takes the path form of its own platform and only Windows lists drives', async t => {
  const chosen = [];
  const post = await folderApi(t, {
    close() {},
    choose: async (_signal, folder) => { chosen.push(folder); return { ready: false, issue: 'folder' }; },
  });
  const windows = 'C:/Games/SWG', posix = '/games/SWG';
  for (const [platform, good, saved, foreign] of [
    ['win32', windows, 'C:\\Games\\SWG', posix], ['darwin', posix, posix, windows], ['linux', posix, posix, windows],
  ]) await onPlatform(platform, async () => {
    chosen.length = 0;
    assert.equal((await post({ action: 'use', folder: good })).status, 200, platform);
    assert.deepEqual(chosen, [saved], platform);
    assert.equal((await post({ action: 'use', folder: good }, 'https://example.invalid')).status, 403);
    for (const action of ['use', 'browse']) {
      for (const data of [{ action, folder: foreign }, { action, folder: good + '/../x' }, { action, folder: '//server/share' },
        { action, folder: good + '\0' }, { action, folder: good, path: 'extra' }, { action }]) {
        const res = await post(data);
        assert.equal(res.status, 400, platform + ' ' + JSON.stringify(data));
        assert.deepEqual(await res.json(), { error: 'invalid' });
      }
    }
    assert.equal((await post({ action: 'use', folder: '' })).status, 400);
    // Windows answers with its drives (or, off Windows, an honest failure to list them).
    assert.equal((await post({ action: 'browse', folder: '' })).status, platform === 'win32' ? 200 : 400, platform);
    assert.deepEqual(chosen, [saved], platform);
  });
});

test('a pasted path is browsed, verified and saved on Mac and Linux',
  { skip: process.platform === 'win32' && 'needs POSIX paths on disk' }, async t => {
    const { dir, file, game } = await fixture(t, () => assert.fail('no native picker'));
    const client = await install(join(dir, 'SWG Files'));
    await symlink(client, join(dir, 'link'));
    const post = await folderApi(t, game);
    const send = async data => (await post(data)).json();
    assert.deepEqual((await send({ action: 'browse', folder: dir })).folders, ['link', 'SWG Files']);
    assert.equal((await send({ action: 'browse', folder: join(dir, 'link') })).folder, client);
    assert.deepEqual(await send({ action: 'browse', folder: client }), { folder: client, parent: dir, folders: [], index: true });
    for (const name of ['missing', 'game-folders.json', 'SWG Files/data_00.tre']) {
      assert.deepEqual(await send({ action: 'browse', folder: join(dir, name) }),
        { issue: 'folder' }, name);
      const res = await send({ action: 'use', folder: join(dir, name) });
      assert.equal(res.ready, false, name);
      assert.equal(res.issue, 'folder', name);
    }
    await assert.rejects(readFile(file), { code: 'ENOENT' });
    const result = await send({ action: 'use', folder: '"' + join(client, 'sku0_client.toc') + '"' });
    assert.equal(result.ready, true);
    assert.equal(result.folder, client);
    assert.equal(JSON.parse(await readFile(file)).client, client);
    const bad = await send({ action: 'use', folder: dir });
    assert.equal(bad.issue, 'index');
    assert.equal(bad.folder, client);
    assert.equal(JSON.parse(await readFile(file)).client, client);
  });
