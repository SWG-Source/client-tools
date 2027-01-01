import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { Socket } from 'node:net';
import { Socket as Datagram } from 'node:dgram';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { smallGame, smallTre } from './fixtures/small-game.mjs';

const ROOT = process.env.CLASSIC_ROOT ? process.env.CLASSIC_ROOT + '/' : fileURLToPath(new URL('../', import.meta.url));
const load = file => import(pathToFileURL(join(ROOT, file)).href);
const { gateway } = await load('server.js');
const { GameFiles } = await load('lib/game-files.js');
const { bindArchives, checkLaunch } = await load('public/native/boot.mjs');

// All gateway requests run on loopback. Catch attempts to fetch, contact another
// host or start an external game session, even if the caller catches the error.
test.beforeEach(t => {
  const attempts = [];
  function block(kind) {
    attempts.push(kind);
    throw Error('Unexpected network request in local fixture');
  }
  t.mock.method(globalThis, 'fetch', async () => block('fetch'));
  t.mock.method(Datagram.prototype, 'send', () => block('UDP'));
  const connect = Socket.prototype.connect;
  t.mock.method(Socket.prototype, 'connect', function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (options?.host !== '127.0.0.1') block('TCP');
    return connect.apply(this, args);
  });
  t.after(() => assert.deepEqual(attempts, []));
});

// Directory timestamps also catch transient writes that leave no files behind.
const picture = dir => Object.fromEntries(['.', ...readdirSync(dir, { recursive: true }).sort()].map(f => {
  const st = statSync(join(dir, f), { bigint: true });
  const hash = st.isFile() ? createHash('sha256').update(readFileSync(join(dir, f))).digest('hex') : null;
  return [f, [hash, st.mtimeNs, st.ctimeNs, st.ino]];
}));
function smallToc(...members) {
  const table = Buffer.from(members.join('\0') + '\0', 'latin1'), head = Buffer.alloc(36);
  head.write(' COT1000');
  head.writeUInt32LE(members.length, 28);
  head.writeUInt32LE(table.length, 32);
  return Buffer.concat([head, table]);
}

const put = (dir, all) => { for (const [f, data] of Object.entries(all)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), data); } };

function player(t) {
  const root = mkdtempSync(join(tmpdir(), 'classic-only-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), game = smallGame(join(root, 'game'));
  put(app, { 'SwgClient.mjs': 'export default async function SwgClient(){}\n', 'SwgClient.wasm': Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) });
  put(root, { 'game-folders.json': JSON.stringify({ client: game }) });
  return { root, app, game, settings: join(root, 'game-folders.json') };
}
async function gatewayFor(t, p) {
  const game = new GameFiles({ file: p.settings, client: '', native: true });
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game,
    { native: { followGame: true, appDir: p.app, present: 'draw', archiveIdSecret: Buffer.alloc(32, 7) } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port, origin = 'http://127.0.0.1:' + port;
  const ask = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port, path, method, agent: false, headers: { Host: '127.0.0.1:' + port, Origin: origin, 'Sec-Fetch-Site': 'same-origin',
      'X-SWG-Archive': 'range-v1', ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }), ...headers } }, res => {
      const parts = []; res.on('data', c => parts.push(c)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(parts).toString('latin1') }));
    });
    r.on('error', bad); r.end(body);
  });
  const start = async () => {
    const response = await ask('/native/config.json');
    assert.equal(response.status, 200);
    const config = JSON.parse(response.text);
    checkLaunch(config);
    assert.equal(config.edition, 'source');
    assert.match(config.profileNamespace, /^swg-v1-source-[0-9a-f]{12}$/);
    assert.deepEqual(config.args, ['--']);
    const headers = { 'X-SWG-Boot': config.bootId };
    const catalog = await ask('/native/archive/manifest', { headers });
    assert.equal(catalog.status, 200, catalog.text);
    const manifest = JSON.parse(catalog.text), cfg = {};
    assert.equal(manifest.edition, config.edition);
    for (const name of config.cfgs) {
      const file = await ask('/native/cfg/' + name, { headers });
      assert.equal(file.status, 200, name);
      cfg[name] = file.text;
    }
    // The browser must register only the files served by this local gateway.
    const heap = new Uint8Array(512), registered = [];
    const text = ptr => Buffer.from(heap.subarray(Number(ptr), heap.indexOf(0, Number(ptr)))).toString();
    bindArchives({
      HEAPU8: heap, _malloc: () => 8n, _free() {}, _swg_archive_count: () => 0,
      _swg_archive_add(name, id, bytes) { registered.push([text(name), text(id), bytes]); return 1; },
      _swg_archive_seal: () => registered.length,
    }, manifest);
    const rows = [...manifest.files, ...(manifest.playerFiles ?? [])];
    assert.deepEqual(registered, rows.map(({ name, id, bytes }) => [name, id, bytes]));
    assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
    delete config.bootId;
    delete config.udp;
    return { config, cfg, manifest };
  };
  return { ask, start };
}

const mounted = view => Object.fromEntries(view.manifest.files.map(f => [f.name, f.priority]));

test('unreferenced archives, application files and private player files stay out of the game', async t => {
  const p = player(t);
  const before = await (await gatewayFor(t, p)).start();
  assert.deepEqual(mounted(before), { 'sku0_client.toc': 0, 'data_00.tre': null });
  assert.deepEqual(before.config.cfgs, ['client.cfg']);
  assert.equal(before.manifest.playerFiles, undefined);
  put(p.game, {
    'unused.cfg': '[SharedFile]\nsearchTree_00_5=unused.tre\n', 'unused.tre': smallTre(7),
    'unused.toc': smallToc('unused.tre'), 'notes/private.txt': 'private', 'texture/editor.exe': 'tool',
    'profiles/pilot/saved.iff': 'saved', 'screenshots/picture.tga': 'image', 'top.iff': 'unknown',
  });
  put(p.app, {
    'client.cfg': '[SharedFile]\nsearchTree_00_5=unused.tre\n', 'unused.tre': smallTre(8),
    'texture/unused.dds': 'application', 'loose.json': JSON.stringify([{ name: 'texture/unused.dds', bytes: 11 }]),
  });
  const seen = picture(p.root), { ask, start } = await gatewayFor(t, p);
  assert.deepEqual(await start(), before);
  for (const name of ['unused.cfg', 'unused.tre', 'unused.toc', 'texture/unused.dds'])
    assert.equal((await ask('/native/cfg/' + name)).status, 404, name);
  assert.deepEqual(picture(p.root), seen);
});

test('a custom configuration chain keeps 4K settings, mounted archives and loose game resources', async t => {
  const p = player(t);
  const original = readFileSync(join(p.game, 'client.cfg'), 'latin1');
  const graphics = '[ClientGraphics]\r\nscreenWidth=3840\r\nscreenHeight=2160\r\n[ClientUserInterface]\r\nuiScalingFactor=2\r\n' +
    '[ClientGame]\r\ncameraFarPlane=2048\r\n[ClientTerrain]\r\ndynamicNearFloraDistance=54\r\n';
  const mounts = '[SharedFile]\nsearchTree_00_8=lantern_patch.tre\nsearchTOC_00_10=sky_chart.toc\n';
  const patch = smallTre(6), data = smallTre(7), table = smallToc('Orbital_11.TRE');
  put(p.game, {
    'client.cfg': original + '.include "Lantern.CFG"\r\n',
    'lantern.cfg': graphics + '.include "Charts.inc" // server files\r\n',
    'charts.inc': mounts, 'lantern_patch.tre': patch, 'sky_chart.toc': table, 'orbital_11.tre': data,
    'ui/overlay.ui': 'panel', 'texture/star.dds': 'tile', 'defaultLights.iff': Buffer.alloc(24),
  });
  const seen = picture(p.root), { start, ask } = await gatewayFor(t, p);
  const view = await start();
  assert.deepEqual(view.config.cfgs, ['client.cfg', 'lantern.cfg', 'charts.inc']);
  assert.deepEqual(view.cfg, {
    'client.cfg': original + '.include "lantern.cfg"\r\n',
    'lantern.cfg': graphics + '.include "charts.inc" // server files\r\n',
    'charts.inc': mounts,
  });
  assert.deepEqual(mounted(view), {
    'sku0_client.toc': 0, 'data_00.tre': null, 'lantern_patch.tre': 8, 'sky_chart.toc': 10, 'orbital_11.tre': null,
  });
  assert.deepEqual(Object.fromEntries(view.manifest.playerFiles.map(row => [row.name, row.bytes])),
    { 'defaultLights.iff': 24, 'texture/star.dds': 4, 'ui/overlay.ui': 5 });
  for (const row of [...view.manifest.files, ...view.manifest.playerFiles]) {
    const response = await ask('/native/archive/' + row.id, { headers: { Range: 'bytes=0-' + (row.bytes - 1) } });
    assert.equal(response.status, 206, row.name);
    assert.deepEqual(Buffer.from(response.text, 'latin1'), readFileSync(join(p.game, row.name)), row.name);
  }
  assert.deepEqual(await start(), view);
  assert.deepEqual(picture(p.root), seen);
});

test('TOC membership never adds another direct mount or duplicate file registration', async t => {
  const p = player(t);
  put(p.game, {
    'client.cfg': '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\nsearchTOC_00_4=orbit.toc\nsearchTree_00_9=beacon.tre\n',
    'orbit.toc': smallToc('Data_00.tre', 'BEACON.TRE', 'beacon.tre', 'stones.tre'),
    'beacon.tre': smallTre(3), 'stones.tre': smallTre(4), 'stray.tre': smallTre(5),
  });
  const seen = picture(p.root);
  const view = await (await gatewayFor(t, p)).start();
  assert.deepEqual(mounted(view), {
    'sku0_client.toc': 0, 'data_00.tre': null, 'orbit.toc': 4, 'beacon.tre': 9, 'stones.tre': null,
  });
  assert.deepEqual(picture(p.root), seen);
});

test('two running gateways keep their profiles, config files and resource handles separate', async t => {
  const left = player(t), right = player(t);
  put(left.game, { 'client.cfg': '.include "left.inc"\n', 'left.inc': '[SharedFile]\nsearchTree_00_1=local.tre\n', 'local.tre': smallTre(1) });
  put(right.game, { 'client.cfg': '.include "right.inc"\n', 'right.inc': '[SharedFile]\nsearchTree_00_1=local.tre\n', 'local.tre': smallTre(2) });
  const seen = [picture(left.root), picture(right.root)];
  const a = await gatewayFor(t, left), b = await gatewayFor(t, right);
  const [first, second] = await Promise.all([a.start(), b.start()]);
  assert.notEqual(first.config.profileNamespace, second.config.profileNamespace);
  for (const [gateway, own, other, foreign] of [[a, first, second, 'right.inc'], [b, second, first, 'left.inc']]) {
    assert.deepEqual(mounted(own), { 'local.tre': 1 });
    assert.equal((await gateway.ask('/native/cfg/' + foreign)).status, 404);
    const path = '/native/archive/' + other.manifest.files[0].id;
    assert.equal((await gateway.ask(path, { headers: { Range: 'bytes=0-7' } })).status, 404);
    assert.equal((await gateway.ask('/native/config.json', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  }
  assert.deepEqual([picture(left.root), picture(right.root)], seen);
});

test('requests for unlisted routes cannot write, download, or change the selected installation', async t => {
  const p = player(t);
  const { ask, start } = await gatewayFor(t, p), before = await start(), seen = picture(p.root);
  const boot = JSON.parse((await ask('/native/config.json')).text).bootId;
  const routes = ['edition.json','download/start','download/status.json','overrides/', 'bonus.tre','indices.json','loose.json','cfg/other.cfg','archive/other.tre'];
  for (const route of routes) for (const method of ['GET','HEAD','POST','PUT','DELETE']) for (const headers of [{}, { 'X-SWG-Boot': boot }]) {
    const r = await ask('/native/' + route, { method, headers, ...(!['GET','HEAD'].includes(method) && { body: '{"enabled":true}' }) });
    assert.ok(r.status >= 400 && r.status < 500, `${method} ${route}: ${r.status}`);
  }
  for (const edition of ['other','historical','source'])
    assert.equal((await ask('/api/game-files', { method: 'POST', body: JSON.stringify({ action: 'edition', edition }) })).status, 400);
  assert.deepEqual(await start(), before);
  assert.deepEqual(picture(p.root), seen);
});

test('the splash and browser modules use the local client without a remote file service', () => {
  const html = readFileSync(join(ROOT, 'public/native/index.html'), 'utf8') + readFileSync(join(ROOT, 'public/index.html'), 'utf8');
  assert.doesNotMatch(html, /visual-edition|edition-options|id="graphics"|(?:href|src)="https?:\/\//i);
  const scripts = ['public/client.js', ...readdirSync(join(ROOT, 'public/native')).filter(f => /\.mjs$/.test(f)).map(f => 'public/native/' + f)];
  for (const f of scripts) {
    // An XML namespace identifies markup and does not issue a request.
    const text = readFileSync(join(ROOT, f), 'utf8').replace(/\bcreateElementNS\(\s*['"][^'"]+['"]/g, 'createElementNS(');
    assert.doesNotMatch(text, /https?:\/\/(?!127\.0\.0\.1\b|localhost\b)[a-z0-9.-]+/i, f);
  }
});
