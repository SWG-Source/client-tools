// The native client gets what the player's own settings files name, like the native program: any server's archives,
// any case, any load order. Only what stops the game anyway is said before the start. Also: the reason after a stop,
// and the reason for a blocked game server address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { SERVER_TABLE, folderNames, playerSettings } from '../lib/player-archives.js';
import { GameFiles, listFolders } from '../lib/game-files.js';
import { bindArchives, checkLaunch, launchText } from '../public/native/boot.mjs';

const { blockedServerText, fatalLine, stopReason, watchBlockedServer } = launchText;

const USUAL = 'server_patch.tre';
const sha = b => createHash('sha256').update(b).digest('hex');
// A .tre whose directory holds these names, uncompressed.
function tre(names = [], fill = 1) {
  const list = Buffer.from(names.map(n => n + '\0').join(''), 'latin1'), table = Buffer.alloc(24 * names.length);
  const head = Buffer.alloc(36);
  head.write('EERT5000', 0, 'latin1');
  [names.length, 100, 0, table.length, 0, list.length, list.length].forEach((v, i) => head.writeUInt32LE(v, 8 + 4 * i));
  return Buffer.concat([head, Buffer.alloc(64, fill), table, list]);
}
function toc(members) {
  const list = Buffer.from(members.map(n => n + '\0').join(''), 'latin1'), head = Buffer.alloc(36);
  head.write(' COT1000', 0, 'latin1');
  head.writeUInt32LE(members.length, 28);
  head.writeUInt32LE(list.length, 32);
  return Buffer.concat([head, list]);
}
const member = () => { const b = tre(['a']); b.write('EERT6000', 0, 'latin1'); return b; };
const mounts = lines => '[SharedFile]\n' + lines.join('\n') + '\n';
const usual = () => ({
  'client.cfg': mounts(['searchTOC_00_0=sku0_client.toc', 'searchTree_00_8=' + USUAL]),
  'sku0_client.toc': toc(['data_00.tre']), 'data_00.tre': member(), [USUAL]: tre([SERVER_TABLE]),
});

async function start(t, files = usual(), { edition = 'historical', savedEdition, pins = usual(), change } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-source-start-'));
  const app = join(root, 'app'), folder = join(root, 'game');
  mkdirSync(app); mkdirSync(folder);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  for (const [name, data] of Object.entries(files)) writeFileSync(join(folder, name), data);
  change?.(folder, root);
  mkdirSync(join(root, 'library'));
  if (pins) writeFileSync(join(app, 'indices.json'), JSON.stringify(Object.entries(pins).filter(([n]) => !n.endsWith('.cfg')).map(([name, b]) => {
    const size = name.endsWith('.toc') ? b.length : 36;
    return { name, role: name === USUAL ? 'source' : 'stock', priority: null, bytes: b.length, head: size, sha256: sha(b.subarray(0, size)) };
  })));
  const state = { ready: true, folder, edition, ...(savedEdition && { savedEdition }) };
  const srv = gateway({ host: '127.0.0.1', port: 41002 }, { status: async () => state, requireAssets: async () => ({ edition }) },
    { native: { appDir: app, present: 'canvas', followGame: true } });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => { srv.closeAllConnections(); srv.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const get = async path => {
    const r = await fetch(origin + path, { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'X-SWG-Archive': 'range-v1' } });
    const text = await r.text(), notes = r.headers.get('X-SWG-Game-Files');
    return { status: r.status, body: /json/.test(r.headers.get('content-type')) ? JSON.parse(text) : text, notes: notes && JSON.parse(decodeURIComponent(notes)) };
  };
  return Object.assign(get, { folder, origin, state, launch: async () => {
    const { body: config } = await get('/native/config.json');
    checkLaunch(config);
    return { config, ...await get('/native/archive/manifest') };
  } });
}
const served = body => Object.fromEntries(body.files.map(f => [f.name, f.priority]));

test('the game mounts the archives named in client.cfg without a warning', async t => {
  const { config, status, body, notes } = await (await start(t)).launch();
  assert.equal(config.edition, 'source');
  assert.deepEqual(config.args, ['--']);
  assert.deepEqual(config.cfgs, ['client.cfg']);
  assert.equal(status, 200);
  assert.deepEqual(served(body), { 'sku0_client.toc': 0, 'data_00.tre': null, [USUAL]: 8 });
  assert.equal(notes, null);
});

test('a client folder without indices.json starts too', async t => {
  const { config, status, notes } = await (await start(t, usual(), { pins: null })).launch();
  assert.equal(config.archives, true);
  assert.equal(status, 200);
  assert.equal(notes, null);
});

test('a server with its own replacement archive starts', async t => {
  const files = usual();
  delete files[USUAL];
  files['myserver_main.tre'] = tre([SERVER_TABLE]);
  files['client.cfg'] = mounts(['searchTOC_00_0=sku0_client.toc', 'searchTree_00_8=myserver_main.tre']);
  const { status, body, notes } = await (await start(t, files)).launch();
  assert.equal(status, 200);
  assert.equal(served(body)['myserver_main.tre'], 8);
  assert.deepEqual(notes, { altered: ['myserver_main.tre'], of: 1 });
});

test('without the server table the game still starts, and the page knows what is missing', async t => {
  const files = usual();
  files[USUAL] = tre(['datatables/other.iff']);
  const own = await (await start(t, files)).launch();
  assert.equal(own.status, 200);
  assert.equal(own.notes.serverTable, SERVER_TABLE);
  delete files[USUAL];
  const none = await (await start(t, files)).launch();   // the game skips a search entry whose file is absent
  assert.equal(none.status, 200);
  assert.equal(none.notes.serverTable, SERVER_TABLE);
});

test('capital letters in archives, settings files and their names', async t => {
  const files = {
    'Client.CFG': '.include "Login.cfg"\n.include "MyServer.cfg" // ours\n',
    'login.cfg': '[ClientGame]\nloginServerPort0=44453\n',
    'myserver.CFG': mounts(['searchTOC_00_0=SKU0_client.toc', 'searchTree_00_9=MyServer_Main.TRE']),
    'sku0_Client.toc': toc(['Data_00.tre']), 'data_00.TRE': member(), 'MyServer_main.tre': tre([SERVER_TABLE]),
  };
  const get = await start(t, files);
  const { config, status, body } = await get.launch();
  assert.deepEqual(config.cfgs, ['client.cfg', 'login.cfg', 'myserver.cfg']);
  assert.equal((await get('/native/cfg/client.cfg')).body, '.include "login.cfg"\n.include "myserver.cfg" // ours\n');
  assert.equal((await get('/native/cfg/myserver.cfg')).status, 200);
  assert.equal(status, 200);
  assert.deepEqual(served(body), { 'sku0_client.toc': 0, 'data_00.tre': null, 'myserver_main.tre': 9 });
});

test('a named config chain admits a server TOC, its linked member and a patch only', async t => {
  const files = {
    'client.cfg': '.include "./Region.CFG"\r\n',
    'region.CFG': '.include "World.INC" // mounts\r\n',
    'world.inc': mounts(['searchTOC_00_2=Galaxy.toc', 'searchTree_00_9=Local_Patch.tre']),
    'GALAXY.toc': toc(['World_Data.TRE']), 'local_patch.tre': tre([SERVER_TABLE]),
    'unused.cfg': mounts(['searchTree_00_12=unused.tre']), 'unused.tre': tre(['a']),
  };
  const get = await start(t, files, { pins: null, change: (dir, root) => {
    writeFileSync(join(root, 'elsewhere.tre'), member());
    symlinkSync(join(root, 'elsewhere.tre'), join(dir, 'world_data.tre'));
  } });
  const { config, status, body, notes } = await get.launch();
  assert.equal(status, 200);
  assert.deepEqual(config.cfgs, ['client.cfg', 'region.cfg', 'world.inc']);
  assert.equal((await get('/native/cfg/region.cfg')).body, '.include "world.inc" // mounts\r\n');
  assert.equal((await get('/native/cfg/world.inc')).body, files['world.inc']);
  assert.deepEqual(served(body), { 'galaxy.toc': 2, 'world_data.tre': null, 'local_patch.tre': 9 });
  assert.equal(notes, null);
});

test('config discovery keeps flat names, skips generated files and bounds cycles and sizes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const invalid = ['../outside.cfg', 'sub/inside.inc', 'bad..cfg', 'other.txt', 'historical.cfg', 'display_fit.cfg', 'start_page_sign_in.cfg'];
  const includes = [...invalid, 'huge.cfg', 'route.inc', ...Array.from({ length: 33 }, (_, i) => 'region-' + i + '.cfg')];
  writeFileSync(join(dir, 'client.cfg'), includes.map(name => '.include "' + name + '"').join('\n'));
  for (const name of includes) {
    if (!name.includes('/')) writeFileSync(join(dir, name), '.include "client.cfg"\n');
  }
  writeFileSync(join(dir, 'huge.cfg'), Buffer.alloc(1024 * 1024 + 1));
  const { files, skipped } = playerSettings(dir, folderNames(dir));
  assert.deepEqual(skipped, [...invalid, 'huge.cfg']);
  assert.equal(files.size, 32);
  assert.ok(files.has('route.inc') && files.has('region-29.cfg') && !files.has('region-30.cfg'));
});

test('two files that differ only in case are named', async t => {
  const get = await start(t, { ...usual(), 'Server_Patch.tre': tre(['x']) });
  const { status, body, notes } = await get.launch();
  assert.equal(status, 200);
  assert.equal(body.files.length, 3);
  assert.deepEqual(notes, { clash: [USUAL] });
});

test('extra archives and another load order', async t => {
  const files = usual();
  Object.assign(files, { 'extra_a.tre': tre(['b']), 'extra_b.tre': tre(['c']), 'too_high.tre': tre(['d']), 'my archive.tre': tre(['e']) });
  files['client.cfg'] = mounts(['maxSearchPriority=30', 'searchTree_00_30=extra_b.tre', 'searchTree_00_2=' + USUAL, 'searchTree_00_31=too_high.tre',
    'searchTree_00_12=extra_a.tre', 'searchTree_00_13=not_there.tre', 'searchTree_00_14=my archive.tre', 'searchTree_00_15=../outside.tre', 'searchTOC_00_25=sku0_client.toc']);
  const { status, body, notes } = await (await start(t, files)).launch();
  assert.equal(status, 200);
  assert.deepEqual(served(body), { 'extra_b.tre': 30, [USUAL]: 2, 'extra_a.tre': 12, 'sku0_client.toc': 25, 'data_00.tre': null });
  assert.deepEqual(notes.altered, ['extra_a.tre', 'extra_b.tre']);
  assert.deepEqual(notes.skipped, ['my archive.tre', '../outside.tre']);
});

test('changed settings files make a new archive list', async t => {
  const get = await start(t);
  await get.launch();
  writeFileSync(join(get.folder, 'other.tre'), tre(['z']));
  writeFileSync(join(get.folder, 'client.cfg'), mounts(['searchTOC_00_0=sku0_client.toc', 'searchTree_00_8=' + USUAL, 'searchTree_00_9=other.tre']));
  const { body } = await get.launch();
  assert.equal(served(body)['other.tre'], 9);
});

test('said before the start, because the game would stop: a missing .toc member, a damaged archive, no mounts', async t => {
  const missing = usual();
  delete missing['data_00.tre'];
  const gone = await (await start(t, missing)).launch();
  assert.deepEqual([gone.status, gone.body], [409, { error: 'archives', missing: ['data_00.tre'] }]);
  const bad = await (await start(t, { ...usual(), [USUAL]: Buffer.alloc(4096, 7) })).launch();
  assert.deepEqual([bad.status, bad.body], [409, { error: 'damaged', missing: [USUAL] }]);
  const none = await (await start(t, { ...usual(), 'client.cfg': '[ClientGame]\na=1\n' })).launch();
  assert.deepEqual([none.status, none.body], [409, { error: 'noMounts' }]);
});

test('linked archives and settings files are used; a link to nothing is an absent file', async t => {
  for (const link of [symlinkSync, linkSync]) {
    const files = usual(), main = files['client.cfg'];
    delete files[USUAL];
    delete files['client.cfg'];
    const get = await start(t, files, { change: (folder, root) => {
      writeFileSync(join(root, 'elsewhere.tre'), tre([SERVER_TABLE]));
      writeFileSync(join(root, 'elsewhere.cfg'), main + 'searchTree_00_9=gone.tre\n');
      link(join(root, 'elsewhere.tre'), join(folder, USUAL));
      link(join(root, 'elsewhere.cfg'), join(folder, 'client.cfg'));
      if (link === symlinkSync) symlinkSync(join(root, 'nothing.tre'), join(folder, 'gone.tre'));
    } });
    const { status, body, notes } = await get.launch();
    assert.equal(status, 200);
    assert.equal(notes, null);
    assert.equal(served(body)['gone.tre'], undefined);
    const { id, bytes } = body.files.find(f => f.name === USUAL);
    const r = await fetch(get.origin + '/native/archive/' + id, { headers: { Origin: get.origin, 'Sec-Fetch-Site': 'same-origin',
      'X-SWG-Archive': 'range-v1', Range: `bytes=0-${bytes - 1}` } });
    assert.equal(r.status, 206);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), tre([SERVER_TABLE]));
  }
});

const files = (t, root) => { const g = new GameFiles({ file: join(root, 'settings.json'), client: '', native: true }); t.after(() => g.close()); return g; };

const put = (folder, list) => { for (const [name, data] of Object.entries(list)) { mkdirSync(join(folder, name, '..'), { recursive: true }); writeFileSync(join(folder, name), data); } };

test('separate game files in the folder are used, and nothing else in it is', async t => {
  let folder;
  const get = await start(t, usual(), { change: (dir, root) => {
    folder = dir;
    put(dir, { 'Texture/My_Wall.DDS': 'wall', 'object/a/b.iff': 'object', 'ui/ui_root.ui': 'ui', 'notes/private.txt': 'x', 'texture/tool.exe': 'x', 'texture/two words.dds': 'x',
      'profiles/name/galaxy/a.iff': 'x', 'screenshots/a.tga': 'x', 'top.iff': 'x', 'tools/private/preview.cso': 'x', 'defaultLights.iff': Buffer.alloc(24) });
    put(root, { 'elsewhere/hum.wav': 'hum' });
    symlinkSync(join(root, 'elsewhere'), join(dir, 'sample'));
    symlinkSync(dir, join(dir, 'again'));
  } });
  const { body, notes } = await get.launch();
  assert.deepEqual(Object.fromEntries(body.playerFiles.map(f => [f.name, f.bytes])), { 'texture/my_wall.dds': 4, 'object/a/b.iff': 6, 'ui/ui_root.ui': 2, 'sample/hum.wav': 3, 'defaultLights.iff': 24 });
  assert.equal(notes, null);
  const { id } = body.playerFiles.find(f => f.name === 'texture/my_wall.dds');
  const read = () => fetch(get.origin + '/native/archive/' + id, { headers: { Origin: get.origin, 'Sec-Fetch-Site': 'same-origin', 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-3' } });
  assert.equal(await (await read()).text(), 'wall');

  const added = [], memory = new Uint8Array(4096), text = at => Buffer.from(memory.subarray(at, memory.indexOf(0, at))).toString();
  bindArchives({ HEAPU8: memory, _malloc: () => 8, _free() {}, _swg_archive_count: () => 0, _swg_archive_seal: () => added.length,
    _swg_archive_add: name => added.push(text(name)) && 1 }, body);
  assert.ok(added.includes('texture/my_wall.dds') && added.includes('sku0_client.toc'));

  writeFileSync(join(folder, 'Texture/My_Wall.DDS'), 'new wall');
  writeFileSync(join(folder, 'defaultLights.iff'), Buffer.alloc(23));
  const changed = (await get.launch()).body.playerFiles;
  assert.equal(changed.find(f => f.name === 'texture/my_wall.dds').bytes, 8);
  assert.ok(!changed.some(f => f.name === 'defaultLights.iff'));
});

test('folders of searchPath lines are used like the game folder', async t => {
  const files = usual();
  files['client.cfg'] = mounts(['searchTree_00_8=' + USUAL, 'searchPath_00_20=Override', 'searchPath_00_3=low', 'searchPath_00_9=not_there', 'searchPath_00_19=../outside']);
  const get = await start(t, files, { change: (dir, root) => {
    put(dir, { 'override/texture/a.dds': 'over', 'texture/a.dds': 'own', 'override/texture/b.dds': 'b', 'low/texture/c.dds': 'c' });
    put(root, { 'outside/texture/d.dds': 'd' });
  } });
  const { body, notes } = await get.launch();
  const at = Object.fromEntries(body.playerFiles.map(f => [f.name, f.bytes]));
  assert.equal(at['texture/a.dds'], 3);
  assert.equal(at['texture/b.dds'], 1);
  assert.ok(!at['texture/c.dds'] && !at['texture/d.dds']);
  assert.deepEqual(notes.skipped.sort(), ['../outside', 'low']);
});

test('included settings set the same priority ceiling for archives and loose search folders', async t => {
  const files = usual();
  files['client.cfg'] += 'maxSearchPriority=8\n.include "server.inc"\n';
  files['server.inc'] = mounts(['maxSearchPriority=11', 'searchPath_00_11=local', 'searchPath_00_12=absent',
    'searchTree_00_11=enabled.tre', 'searchTree_00_12=disabled.tre']);
  files['enabled.tre'] = tre(['z']);
  files['disabled.tre'] = tre(['x']);
  const get = await start(t, files, { pins: null, change: dir => {
    put(dir, { 'local/texture/in.dds': 'in', 'absent/texture/out.dds': 'out' });
  } });
  const { status, body } = await get.launch();
  assert.equal(status, 200);
  assert.equal(served(body)['enabled.tre'], 11);
  assert.equal(served(body)['disabled.tre'], undefined);
  const names = body.playerFiles.map(row => row.name);
  assert.ok(names.includes('texture/in.dds'));
  assert.ok(!names.includes('texture/out.dds'));
});

test('more separate game files than the client can hold', async t => {
  const get = await start(t, usual(), { change: dir => put(dir, Object.fromEntries(Array.from({ length: 3590 }, (_, i) => [`texture/t${i}.dds`, 'x']))) });
  const { body, notes } = await get.launch();
  assert.equal(body.playerFiles.length, 3584);
  assert.equal(notes.looseMore, 6);
});

test('with the native client, any folder it can start from is accepted, also through a link', async t => {
  const plain = { [USUAL]: tre([SERVER_TABLE]), 'client.cfg': mounts(['searchTree_00_8=' + USUAL, 'searchTree_00_9=optional.tre']) };
  const { folder } = await start(t, plain, { change: (folder, root) => symlinkSync(folder, join(root, 'link'), 'junction') });
  const root = join(folder, '..');
  for (const path of [folder, join(root, 'link')]) {
    const state = await files(t, root).choose(undefined, path);
    assert.equal(state.ready, true);
    assert.equal(state.folder, realpathSync.native(folder));
    assert.equal(state.issue, undefined);
    assert.equal(state.note, 'index');   // only the browser view would need sku0_client.toc
  }
  const listed = await listFolders(root);
  assert.deepEqual(listed.folders, ['app', 'game', 'library', 'link']);
  assert.equal((await listFolders(join(root, 'link'))).folder, realpathSync.native(folder));
});

test('a folder one level too high or too low leads to the game folder', async t => {
  const { folder } = await start(t, usual(), { change: folder => mkdirSync(join(folder, 'texture')) });
  const root = join(folder, '..');
  for (const path of [root, join(folder, 'texture')])
    assert.equal((await files(t, root).choose(undefined, path)).folder, realpathSync.native(folder));
});

test('a damaged or unwritable game-folders.json does not block a new choice', async t => {
  const { folder } = await start(t);
  const root = join(folder, '..');
  writeFileSync(join(root, 'settings.json'), '{ broken');
  assert.equal((await files(t, root).choose(undefined, folder)).ready, true);
  rmSync(join(root, 'settings.json'));
  mkdirSync(join(root, 'settings.json'));
  assert.equal((await files(t, root).choose(undefined, folder)).ready, true);
});

test('a folder the game cannot start from is refused with the missing file', async t => {
  const { folder } = await start(t, { 'client.cfg': mounts(['searchTree_00_8=theirs.tre']) });
  const root = join(folder, '..');
  const state = await files(t, root).choose(undefined, folder);
  assert.deepEqual([state.ready, state.issue, state.detail], [false, 'startup', 'theirs.tre']);
  const empty = await files(t, root).choose(undefined, join(root, 'library'));
  assert.deepEqual([empty.ready, empty.issue, empty.detail], [false, 'startup', 'client.cfg']);
});

test('a saved Historical choice does not reach the client, and the page is told', async t => {
  const { config } = await (await start(t, usual(), { savedEdition: 'historical' })).launch();
  assert.equal(config.edition, 'source');
  assert.equal(config.historicalNotUsed, true);
});

test('source launches are checked as strictly as the others', () => {
  const base = { ready: true, bootId: '1'.repeat(32), edition: 'source', profileNamespace: 'swg-v1-source-123456789abc',
    cfgs: ['client.cfg'], args: ['--'], entry: 'client.mjs', present: 'canvas' };
  checkLaunch(base);
  for (const change of [{ profileNamespace: 'swg-v1-historical-123456789abc' }, { cfgs: ['historical.cfg'] }, { cfgs: ['display_fit.cfg'] }, { cfgs: ['../a.cfg'] },
    { args: ['--', '@custom.cfg'] }]) assert.throws(() => checkLaunch({ ...base, ...change }), /selection/);
});

test('a stopped client gives its reason', () => {
  const line = 'unknown(0x000B21D9) : FATAL 9ac80da4: datatables/x.iff, row 1953: invalid game object type (beastmaster_misc)\n  unknown(0x1) : caller 1';
  const cause = 'datatables/x.iff, row 1953: invalid game object type (beastmaster_misc)';
  assert.equal(fatalLine(line), cause);
  assert.equal(fatalLine('unknown(0x0082715B) : FATAL be5fbc55: ExceptionHandler invoked'), '');
  assert.equal(fatalLine('WARNING f7d861fd: something'), '');
  assert.equal(stopReason(undefined, cause), cause);
  assert.equal(stopReason('unreachable', cause), cause);
  assert.equal(stopReason('out of memory', ''), 'out of memory');
  assert.match(stopReason('', ''), /no reason was given.*console/);
});

test('a blocked game server address is explained once', async () => {
  const selected = { ip: '10.0.0.3', port: 44453 };
  assert.equal(blockedServerText({ selected, blocked: null }), '');
  assert.equal(blockedServerText({ selected: null, refused: { ip: '127.0.0.2', port: 44462, reason: 'loopback' } }), '');
  assert.match(blockedServerText({ selected, refused: { ip: '127.0.0.2', port: 44462, reason: 'loopback' } }), /127\.0\.0\.2:44462.*loopback.*SWG_UDP_ALLOW/);
  assert.match(blockedServerText({ selected, blocked: { ip: '198.51.100.20', port: 44463 } }), /198\.51\.100\.20:44463.*start page/);
  assert.equal(blockedServerText({ selected, blocked: { ip: '<b>', port: 1 } }), '');
  const told = [];
  let n = 0;
  await watchBlockedServer(() => n < 4, text => told.push(text),
    { every: 1, get: async () => { n++; return { selected, blocked: { ip: '198.51.100.20', port: 44463 } }; } });
  assert.equal(told.length, 1);
});
