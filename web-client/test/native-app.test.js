import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { mkdtempSync, cpSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { parsePins, parseRange, MAX_RANGE } from '../lib/native-app.js';
import { attachUserProfile, bindArchives, displayOptions, hasArchiveExports } from '../public/native/boot.mjs';
import { readFileSync } from 'node:fs';

const sha = b => createHash('sha256').update(b).digest('hex');

// Synthetic install: a whole-pinned TOC, a TRE whose header and index block are
// pinned, and a server TRE. Bytes are deterministic so ranges can be checked.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), game = join(root, 'game');
  mkdirSync(app); mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(app, 'notes.txt'), 'not served');
  writeFileSync(join(app, 'native.css'), 'shadow of our own file');
  mkdirSync(join(app, 'sub.js'));
  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE * 2 + 1000);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 31 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12); tre.writeUInt32LE(100, 20); tre.writeUInt32LE(28, 28);
  const extra = Buffer.alloc(64, 7);
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  writeFileSync(join(game, 'swgsource_3.0.tre'), extra);
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(game, 'client.cfg'), '.include "login.cfg"\n');
  writeFileSync(join(game, 'secret.txt'), 'outside the catalog');
  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    { name: 'data_00.tre', role: 'stock', priority: null, bytes: tre.length, head: 36, sha256: sha(tre.subarray(0, 36)),
      indexHash: sha(tre.subarray(4096, 4096 + 128)) },
    { name: 'swgsource_3.0.tre', role: 'source', priority: 60, bytes: extra.length, head: 36, sha256: sha(extra.subarray(0, 36)) },
  ];
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  return { root, app, game, tre, toc };
}

async function start(t, { native, edition = 'historical', folder, ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port, origin = 'http://127.0.0.1:' + port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  const archive = (path, headers = {}) => get('/native/archive/' + path, { 'X-SWG-Archive': 'range-v1', ...headers });
  return { state, port, origin, get, archive };
}

// fetch() cannot send a forged Host header; use a raw request for that case.
function raw(port, path, headers) {
  return new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port, path, headers }, res => { res.resume(); ok(res.statusCode); });
    r.on('error', bad); r.end();
  });
}

test('without SWG_NATIVE_APP /native is a plain 404 and existing routes are unchanged', async t => {
  const { get } = await start(t);
  for (const path of ['/native/', '/native', '/native/SwgClient.mjs', '/native/archive/manifest']) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.deepEqual(await r.json(), { error: 'missing' });
    assert.equal(r.headers.get('cross-origin-embedder-policy'), null);
  }
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('cross-origin-embedder-policy'), null);
  assert.match(home.headers.get('content-security-policy'), /^default-src 'self'/);
});

test('/native serves the page with isolation headers and a Wasm-capable CSP', async t => {
  const f = fixture(t);
  const { get, port } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const r = await get('/native/', { 'Sec-Fetch-Site': 'none' });
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /<canvas id="canvas" tabindex="0"/);
  assert.match(page, /<canvas id="draw"/);
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(r.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${port} wss://127\\.0\\.0\\.1:${port}`));
  assert.doesNotMatch(csp, /unsafe-inline|'unsafe-eval'/);
  const moved = await fetch(r.url.replace(/\/native\/$/, '/native'), { redirect: 'manual' });
  assert.equal(moved.status, 308);
  assert.equal(moved.headers.get('location'), '/native/');
  const boot = await get('/native/native-boot.mjs');
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get('content-type'), 'text/javascript');
  assert.equal(boot.headers.get('cross-origin-embedder-policy'), 'require-corp');
  const css = await get('/native/native.css');
  assert.doesNotMatch(await css.text(), /shadow of our own file/);
});

test('app files are allow-listed by name and type', async t => {
  const f = fixture(t);
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const wasm = await get('/native/SwgClient.wasm');
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  assert.deepEqual([...new Uint8Array(await wasm.arrayBuffer())], [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  assert.equal((await get('/native/SwgClient.mjs')).headers.get('content-type'), 'text/javascript');
  for (const path of ['/native/notes.txt', '/native/indices.json', '/native/sub.js', '/native/../server.js',
    '/native/%2e%2e/server.js', '/native/..%2fserver.js', '/native/cfg/../secret.txt', '/native/cfg/secret.txt',
    '/native/cfg/%2e%2e%2fsecret.txt', '/native//etc/passwd', '/native/archive/../../secret.txt'])
    assert.equal((await get(path, { 'X-SWG-Archive': 'range-v1' })).status, 404, path);
});

test('MOD-PORT-163: app files are cached by content tag and revalidated each start', async t => {
  const f = fixture(t);
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const first = await get('/native/SwgClient.wasm');
  assert.equal(first.status, 200);
  await first.arrayBuffer();
  assert.equal(first.headers.get('cache-control'), 'private, no-cache');
  const tag = first.headers.get('etag');
  const expected = '"' + createHash('sha256').update(Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])).digest('base64url') + '"';
  assert.equal(tag, expected);
  // Unchanged build: 304 with no body and the isolation headers kept.
  const again = await get('/native/SwgClient.wasm', { 'If-None-Match': tag });
  assert.equal(again.status, 304);
  assert.equal(again.headers.get('etag'), tag);
  assert.equal(again.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal((await again.arrayBuffer()).byteLength, 0);
  assert.equal((await get('/native/SwgClient.wasm', { 'If-None-Match': 'W/"x", ' + tag })).status, 304);
  // New build in place: new bytes, new tag, full body.
  writeFileSync(join(f.app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0]));
  const fresh = await get('/native/SwgClient.wasm', { 'If-None-Match': tag });
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.headers.get('etag'), tag);
  assert.equal((await fresh.arrayBuffer()).byteLength, 9);
  // The entry module gets the same treatment; API and page responses stay no-store.
  assert.equal((await get('/native/SwgClient.mjs')).headers.get('cache-control'), 'private, no-cache');
  assert.equal((await get('/native/config.json')).headers.get('cache-control'), 'private, no-store');
});

test('the client\'s script asked for by its tag is good for one start, so its threads need not ask again', async t => {
  const f = fixture(t);
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const tagNow = async () => (await get('/native/config.json')).headers.get('x-swg-entry-tag'), entryTag = await tagNow();
  assert.match(entryTag, /^[\w-]{43}$/);
  const cache = async (query, headers) => { const r = await get('/native/SwgClient.mjs' + query, headers); await r.arrayBuffer(); return [r.status, r.headers.get('cache-control')]; };
  const kept = 'private, max-age=300', asks = 'private, no-cache';
  assert.deepEqual(await cache('?v=' + entryTag), [200, kept]);
  assert.deepEqual(await cache('?v=' + entryTag, { 'If-None-Match': '"' + entryTag + '"' }), [304, kept]);
  for (const query of ['', '?again', '?v=', '?v=' + 'A'.repeat(43), '?v=' + entryTag + '&x', '?x&v=' + entryTag]) assert.deepEqual(await cache(query), [200, asks], query);
  const wasm = await get('/native/SwgClient.wasm?v=' + entryTag); await wasm.arrayBuffer();
  assert.equal(wasm.headers.get('cache-control'), asks);
  // Another build in place: the old tag is no longer good.
  writeFileSync(join(f.app, 'SwgClient.mjs'), 'export default 2;');
  assert.deepEqual(await cache('?v=' + entryTag), [200, asks]);
  assert.notEqual(await tagNow(), entryTag);
});

test('PERF-REC: POST /native/perf appends cleaned records to the private folder only', async t => {
  const f = fixture(t);
  const perfDir = join(f.root, 'perf');
  const { get, origin } = await start(t, { native: { appDir: f.app, perfDir }, folder: f.game });
  await (await get('/native/SwgClient.wasm')).arrayBuffer();
  const post = (body, headers = {}) => fetch(origin + '/native/perf', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
  });
  const id = '0123456789abcdef';
  const ok = await post({ id, lines: [
    { type: 'session', v: 1, browser: 'Chrome 159', renderer: 'ANGLE (NVIDIA, test)', canvas: [3840, 2160], screen: [3840, 2160], dpr: 2.4, jspi: true,
      options: { edition: 'historical', render: '3840x2160', note: 'free text is dropped' }, character: 'Somebody', server: 'example.invalid' },
    { type: 's', t: 1, src: 'engine', frames: 60, med: 16.6, p99: 20, max: 25, over33: 0, over100: 0, vis: 'visible',
      act: 'walking', area: 'town', planet: 'tatooine', chat: 'hello', game: { med: 9, p99: 12, max: 14 }, selfUs: 0.4 },
    { type: 's', planet: 'Mos Eisley!', act: 'dancing' },
    { type: 'chat', text: 'never stored' },
  ] });
  assert.equal(ok.status, 204);
  const files = readdirSync(perfDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^perf-\d{8}T\d{6}-0123456789abcdef\.jsonl$/);
  const lines = readFileSync(join(perfDir, files[0]), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].type, 'session');
  assert.equal(lines[0].character, undefined);
  assert.equal(lines[0].server, undefined);
  assert.equal(lines[0].options.note, undefined);
  assert.equal(lines[0].options.render, '3840x2160');
  assert.match(lines[0].build, /^[A-Za-z0-9_-]{12}$/);
  assert.equal(lines[1].chat, undefined);
  assert.equal(lines[1].planet, 'tatooine');
  assert.deepEqual(lines[2], { type: 's' });
  assert.ok(!readFileSync(join(perfDir, files[0]), 'utf8').includes('Somebody'));
  // Wrong type, method, size and origin are refused.
  assert.equal((await post({ id, lines: [] }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await get('/native/perf')).status, 405);
  assert.equal((await post('{"id":"' + id + '","lines":["' + 'x'.repeat(300 * 1024) + '"]}')).status, 400);
  assert.equal((await post({ id: 'nothex', lines: [] })).status, 400);
  assert.equal((await post({ id, lines: [] }, { Origin: 'http://evil.invalid' })).status, 403);
});

test('PERF-REC: without a perf folder the endpoint is absent', async t => {
  const f = fixture(t);
  const { origin } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const r = await fetch(origin + '/native/perf', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', Origin: origin } });
  assert.equal(r.status, 404);
});

test('config names the allowed cfgs, the launcher arguments and the same-origin relay', async t => {
  const f = fixture(t);
  const { get, port, state } = await start(t, { native: { appDir: f.app, present: 'draw' }, folder: f.game });
  const config = await (await get('/native/config.json')).json();
  assert.match(config.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.equal(config.profileNamespace.includes(f.root), false);
  assert.match(config.bootId, /^[a-f0-9]{32}$/);
  assert.deepEqual(config, { ready: true, bootId: config.bootId, edition: 'historical', entry: 'SwgClient.mjs', present: 'draw',
    cfgs: ['client.cfg', 'historical.cfg'], args: ['--', '@historical.cfg'],
    profileNamespace: config.profileNamespace,
    udp: `ws://127.0.0.1:${port}/udp`, archives: true });
  state.ready = false;
  const unready = await (await get('/native/config.json')).json();
  assert.equal(unready.profileNamespace, null);
});

test('the historical edition serves no added settings files', async t => {
  const f = fixture(t);
  writeFileSync(join(f.game, 'unlisted.cfg'), '[ClientGraphics]\n');
  writeFileSync(join(f.game, 'ignored.cfg'), '[Unused]\n');
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });
  const histCfg = await (await get('/native/config.json')).json();
  assert.deepEqual(histCfg.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(histCfg.args, ['--', '@historical.cfg']);
  assert.match(histCfg.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.equal(histCfg.profileNamespace.includes(f.root), false);
  const generated = await get('/native/cfg/historical.cfg');
  assert.equal(generated.status, 200);
  assert.equal(await generated.text(), '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n');
  assert.equal((await get('/native/cfg/custom.cfg')).status, 404);
  assert.equal((await get('/native/cfg/unlisted.cfg')).status, 404);
  assert.equal((await get('/native/cfg/ignored.cfg')).status, 404);
});

test('cfgs come from the selected game folder with Range support', async t => {
  const f = fixture(t);
  const { get, state } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });
  const whole = await get('/native/cfg/historical.cfg');
  assert.equal(whole.status, 200);
  assert.equal(await whole.text(), '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n');
  const part = await get('/native/cfg/historical.cfg', { Range: 'bytes=1-10' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 1-10/64');
  assert.equal(await part.text(), 'SharedFile');
  assert.equal((await get('/native/cfg/historical.cfg', { Range: 'bytes=999-' })).status, 416);
  assert.equal((await get('/native/cfg/login.cfg')).status, 404);
  state.ready = false;
  assert.equal((await get('/native/cfg/historical.cfg')).status, 409);
});

test('symlinked cfgs and archives are refused', async t => {
  const f = fixture(t);
  symlinkSync(join(f.game, 'secret.txt'), join(f.game, 'user.cfg'));
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game });
  assert.equal((await get('/native/cfg/user.cfg')).status, 404);
  assert.deepEqual((await (await get('/native/config.json')).json()).cfgs, ['client.cfg', 'historical.cfg']);
});

test('archive manifest and byte ranges match a synthetic archive', async t => {
  const f = fixture(t);
  const { archive } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const m = await archive('manifest');
  assert.equal(m.status, 200);
  assert.equal(m.headers.get('cross-origin-embedder-policy'), 'require-corp');
  const manifest = await m.json();
  assert.equal(manifest.version, 1);
  assert.equal(manifest.edition, 'historical');
  assert.deepEqual(manifest.files.map(x => [x.name, x.bytes, x.priority]),
    [['sku0_client.toc', f.toc.length, 0], ['data_00.tre', f.tre.length, null]]);
  assert.ok(manifest.files.every(x => /^[0-9a-f]{32}$/.test(x.id)));
  assert.doesNotMatch(JSON.stringify(manifest), new RegExp(f.root.replace(/[/\\]/g, '.')));
  const id = manifest.files[1].id;
  for (const [a, b] of [[0, 35], [7337, 7337 + MAX_RANGE - 1], [f.tre.length - 37, f.tre.length - 1]]) {
    const r = await archive(id, { Range: `bytes=${a}-${b}` });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), `bytes ${a}-${b}/${f.tre.length}`);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(f.tre.subarray(a, b + 1)));
  }
  for (const range of [undefined, 'bytes=0-', 'bytes=-10', `bytes=0-${MAX_RANGE}`, 'bytes=10-5',
    `bytes=0-${f.tre.length}`, 'bytes=0-1,4-5']) {
    const r = await archive(id, range ? { Range: range } : {});
    assert.equal(r.status, 416, String(range));
    assert.equal(r.headers.get('content-range'), 'bytes */' + f.tre.length);
  }
  assert.equal((await archive('0'.repeat(32), { Range: 'bytes=0-1' })).status, 404);
  assert.equal((await archive('data_00.tre', { Range: 'bytes=0-1' })).status, 404);
  const bare = await fetch(new URL('/native/archive/' + id, m.url), { headers: { Range: 'bytes=0-1' } });
  assert.equal(bare.status, 403);
});

test('the client registers a 24-byte root file and long names of separate game assets beside archives', () => {
  const id = n => n.toString(16).padStart(32, '0');
  const files = [{ name: 'sku0_client.toc', id: id(1), bytes: 64, priority: 0 }, { name: 'data_00.tre', id: id(2), bytes: 64, priority: null }];
  const own = [
    { name: 'defaultLights.iff', id: id(3), bytes: 24 },
    ...['datatables/data/sample.iff', 'object/' + 's'.repeat(112) + '.iff', 'string/en/table.stf',
      'ui/ui_hud_space.inc', 'ui/ui_root.ui', 'texture/any.dds']
      .map((name, index) => ({ name, id: id(index + 4), bytes: 128 + index })),
  ];
  const catalog = { version: 1, edition: 'source', files, playerFiles: own }, added = [];
  const heap = new Uint8Array(1024);
  const ascii = offset => String.fromCharCode(...heap.subarray(offset, heap.indexOf(0, offset)));
  const m = { HEAPU8: heap, _malloc: n => { assert.ok(n >= 293); return 64; }, _free: () => {},
    _swg_archive_add: (p, i, bytes) => { added.push({ name: ascii(p), id: ascii(i), bytes }); return 1; },
    _swg_archive_count: () => 0, _swg_archive_seal: () => added.length };
  assert.throws(() => bindArchives(m, { ...catalog, edition: 'historical' }), /invalid game file list/);
  assert.throws(() => bindArchives(m, { ...catalog, playerFiles: [{ ...own[0], id: files[0].id }] }), /invalid loose resource identity/);
  assert.throws(() => bindArchives(m, { ...catalog, playerFiles: [own[0], own[0]] }), /invalid loose resource identity/);
  assert.throws(() => bindArchives(m, { ...catalog, playerFiles: [] }), /invalid game file list/);
  for (const row of [
    { ...own[0], bytes: 23 }, { ...own[0], bytes: 25 }, { ...own[0], name: 'other.iff' },
    { ...own[1], name: 'ui/../ui_root.ui' }, { ...own[1], name: 'object/' + 's'.repeat(249) + '.iff' },
  ]) {
    assert.throws(() => bindArchives(m, { ...catalog, playerFiles: [row] }), /invalid game file$/);
  }
  assert.equal(added.length, 0);
  assert.deepEqual(bindArchives(m, catalog), [{ name: 'sku0_client.toc', priority: 0 }]);
  assert.deepEqual(added.slice(files.length), own);
});

test('the catalog follows the folder and refuses a changed install', async t => {
  const f = fixture(t);
  const { archive, state } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });
  const first = await (await archive('manifest')).json();
  assert.deepEqual(first.files.map(x => x.name), ['sku0_client.toc', 'data_00.tre']);
  state.folder = join(f.root, 'second');
  cpSync(f.game, state.folder, { recursive: true });
  const historical = await (await archive('manifest')).json();
  assert.equal(historical.files.length, 2);
  // R2-FILES-08: a running client keeps reading its unchanged files after another tab switches.
  assert.equal((await archive(first.files[1].id, { Range: 'bytes=0-1' })).status, 206);
  const id = historical.files[1].id;
  writeFileSync(join(state.folder, 'data_00.tre'), Buffer.alloc(f.tre.length));
  assert.equal((await archive(id, { Range: 'bytes=0-1' })).status, 409);
  state.folder = join(f.root, 'missing');
  // Names only (never a path): the page tells the player which files are missing.
  assert.deepEqual(await (await archive('manifest')).json(), { error: 'archives', missing: ['data_00.tre', 'sku0_client.toc'] });
  state.ready = false;
  const r = await archive('manifest');
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'gameFiles' });
});

test('foreign origins, hosts and cross-site fetches are refused', async t => {
  const f = fixture(t);
  const { get, port } = await start(t, { native: { appDir: f.app }, folder: f.game });
  assert.equal((await get('/native/', { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await get('/native/SwgClient.wasm', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await get('/native/SwgClient.wasm', { 'Sec-Fetch-Site': 'none' })).status, 403);
  assert.equal((await get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', Origin: 'http://localhost:' + port })).status, 403);
  assert.equal(await raw(port, '/native/', { Host: 'evil.example:' + port }), 403);
  assert.equal(await raw(port, '/native/', { Host: 'localhost:' + port }), 403);
  const post = await fetch(`http://127.0.0.1:${port}/native/config.json`, { method: 'POST' });
  assert.equal(post.status, 405);
});

test('an app directory needs the entry module and valid pins', async t => {
  const f = fixture(t);
  assert.throws(() => gateway({ host: '', port: '' }, { status: async () => ({}) }, { native: { appDir: f.game } }), /SwgClient\.mjs/);
  writeFileSync(join(f.app, 'indices.json'), '[{"name":"../x.tre"}]');
  assert.throws(() => gateway({ host: '', port: '' }, { status: async () => ({}) }, { native: { appDir: f.app } }), /indices/);
  assert.throws(() => parsePins('[]'));
  assert.throws(() => parsePins(JSON.stringify([{ name: 'a.tre', role: 'stock', priority: 100, bytes: 40, head: 36, sha256: '0'.repeat(64) }])));
});

test('parseRange handles explicit, open and suffix ranges', () => {
  assert.deepEqual(parseRange(undefined, 10), { start: 0, end: 9, partial: false });
  assert.deepEqual(parseRange('bytes=2-4', 10), { start: 2, end: 4, partial: true });
  assert.deepEqual(parseRange('bytes=8-', 10), { start: 8, end: 9, partial: true });
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9, partial: true });
  assert.deepEqual(parseRange('bytes=5-99', 10), { start: 5, end: 9, partial: true });
  for (const bad of ['bytes=10-', 'bytes=4-2', 'bytes=-0', 'bytes=-', 'items=1-2', 'bytes=1-2,3-4']) assert.equal(parseRange(bad, 10), null, bad);
});

test('parseRange rejects non-safe-integer and negative lengths while preserving length 0', () => {
  const headers = [undefined, null, 'bytes=0-10', 'bytes=0-', 'bytes=-5'];
  const invalidLengths = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    -100,
    1.5,
    0.1,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MIN_SAFE_INTEGER,
    undefined,
    null,
    '10',
    10n,
    {},
  ];
  for (const length of invalidLengths) {
    for (const header of headers) {
      assert.equal(parseRange(header, length), null, `header=${String(header)} length=${String(length)}`);
    }
  }
  assert.deepEqual(parseRange(undefined, 0), { start: 0, end: -1, partial: false });
  assert.deepEqual(parseRange(null, 0), { start: 0, end: -1, partial: false });
  assert.equal(parseRange('bytes=0-0', 0), null);
  assert.equal(parseRange('bytes=0-', 0), null);
  assert.equal(parseRange('bytes=-1', 0), null);
  assert.deepEqual(parseRange(null, Number.MAX_SAFE_INTEGER), { start: 0, end: Number.MAX_SAFE_INTEGER - 1, partial: false });
  assert.deepEqual(parseRange('bytes=0-10', Number.MAX_SAFE_INTEGER), { start: 0, end: 10, partial: true });
  assert.deepEqual(parseRange('bytes=-5', Number.MAX_SAFE_INTEGER), {
    start: Number.MAX_SAFE_INTEGER - 5,
    end: Number.MAX_SAFE_INTEGER - 1,
    partial: true,
  });
});

test('boot binds a sealed catalog exactly once before main', () => {
  const heap = new Uint8Array(4096), added = [];
  let sealed = false;
  const read = p => { let s = ''; while (heap[p]) s += String.fromCharCode(heap[p++]); return s; };
  const m = {
    HEAPU8: heap, _malloc: () => 1024, _free: () => {},
    _swg_archive_count: () => added.length,
    _swg_archive_add: (n, i, b) => sealed ? 0 : (added.push([read(n), read(i), b]), 1),
    _swg_archive_seal: () => (sealed = true, added.length),
  };
  assert.equal(hasArchiveExports(m), true);
  assert.equal(hasArchiveExports({}), false);
  const catalog = { version: 1, edition: 'historical', files: [
    { name: 'sku0_client.toc', id: 'a'.repeat(32), bytes: 100, priority: 0 },
    { name: 'swgsource_3.0.tre', id: 'b'.repeat(32), bytes: 64, priority: 60 },
    { name: 'data_00.tre', id: 'c'.repeat(32), bytes: 64, priority: null }] };
  assert.deepEqual(bindArchives(m, catalog), [{ name: 'sku0_client.toc', priority: 0 }, { name: 'swgsource_3.0.tre', priority: 60 }]);
  assert.deepEqual(added.map(x => x[0]), ['sku0_client.toc', 'swgsource_3.0.tre', 'data_00.tre']);
  assert.equal(added[1][1], 'b'.repeat(32));
  assert.throws(() => bindArchives(m, catalog), /catalog/);
  const fresh = { ...m, _swg_archive_count: () => 0 };
  assert.throws(() => bindArchives(fresh, { ...catalog, files: [{ name: '../x.tre', id: 'a'.repeat(32), bytes: 64, priority: null }] }), /record/);
});

test('bindArchives supports Memory64 BigInt pointers', () => {
  const heap = new Uint8Array(65536 + 512), added = [];
  let freed;
  const read = p => { let s = ''; for (let i = Number(p); heap[i]; i++) s += String.fromCharCode(heap[i]); return s; };
  const m = {
    HEAPU8: heap,
    _malloc: () => 65536n,
    _free: p => { freed = p; },
    _swg_archive_count: () => added.length,
    _swg_archive_add: (n, i, b) => {
      assert.equal(typeof n, 'bigint');
      assert.equal(typeof i, 'bigint');
      added.push([read(n), read(i), b]);
      return 1;
    },
    _swg_archive_seal: () => added.length,
  };
  const catalog = {
    version: 1, edition: 'historical',
    files: [
      { name: 'sku0_client.toc', id: 'a'.repeat(32), bytes: 100, priority: 0 },
      { name: 'data_00.tre', id: 'b'.repeat(32), bytes: 64, priority: null },
    ],
  };
  assert.deepEqual(bindArchives(m, catalog), [{ name: 'sku0_client.toc', priority: 0 }]);
  assert.deepEqual(added, [
    ['sku0_client.toc', 'a'.repeat(32), 100],
    ['data_00.tre', 'b'.repeat(32), 64],
  ]);
  assert.equal(freed, 65536n);
});

test('present=draw follows the offscreen display contract; canvas keeps the harness options', () => {
  const input = { id: 'canvas' }, draw = { id: 'draw' };
  assert.deepEqual(displayOptions({ present: 'draw', entry: 'SwgClient.mjs' }, input, draw), { canvas: draw, SWG_CANVAS: '#canvas', SWG_FULLSCREEN: ':root' });
  assert.deepEqual(displayOptions({ present: 'canvas', entry: 'SwgClient.mjs' }, input, draw),
    { canvas: input, SWG_CANVAS: '#canvas', SWG_FULLSCREEN: ':root', mainScriptUrlOrBlob: '/native/SwgClient.mjs' });
  const dir = new URL('../public/native/', import.meta.url);
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  const boot = readFileSync(new URL('boot.mjs', dir), 'utf8');
  const css = readFileSync(new URL('native.css', dir), 'utf8');
  // #canvas is the only focusable canvas; #draw ships hidden and is never shown.
  assert.match(page, /<canvas id="draw"[^>]* hidden>/);
  assert.equal((page.match(/tabindex/g) || []).length, 1);
  assert.match(page, /<canvas id="canvas" tabindex="0"/);
  assert.doesNotMatch(boot, /hidden\s*=\s*false|getContext\(|transferControlToOffscreen|requestAnimationFrame/);
  assert.match(css, /#stage \{[^}]*height: 100vh;/);
  assert.doesNotMatch(css, /calc\(100vh - 2em\)/);
  assert.match(css, /#draw, #draw\[hidden\] \{ display: none; \}/);
  assert.doesNotMatch(css, /z-index|::before|::after/);
});

test('attachUserProfile mounts SWGUSERFS at /swg and per-edition IDBFS /profile together when available', async () => {
  let attached = null;
  let flushed = 0;
  const calls = [];
  const IDBFS = { kind: 'idbfs' };
  const inputs = { 'client.cfg': new Uint8Array([1, 2]), 'ignored.cfg': new Uint8Array([3, 4]) };
  const ns = 'swg-v1-source-abcdef012345';
  const Module = {
    IDBFS,
    SWGUSERFS: {
      attach: async opts => { attached = opts; },
      flush: () => { flushed++; },
    },
    FS: {
      mkdir: dir => calls.push(['mkdir', dir]),
      mount: (fs, opts, dir) => calls.push(['mount', fs, opts, dir]),
      symlink: (target, link) => calls.push(['symlink', target, link]),
      syncfs: (populate, cb) => { calls.push(['syncfs', populate]); cb?.(null); },
    },
  };
  const profile = await attachUserProfile(Module, { profileNamespace: ns }, inputs);
  assert.equal(profile.mode, 'userfs+idbfs');
  assert.deepEqual(attached, { mountpoint: '/swg', namespace: ns, inputs, ignoreRootConfigs: true });
  assert.equal('ignored.cfg' in attached.inputs, true);
  assert.deepEqual(calls, [
    ['mkdir', '/profile-' + ns],
    ['mount', IDBFS, {}, '/profile-' + ns],
    ['symlink', '/profile-' + ns, '/profile'],
    ['syncfs', true],
  ]);
  profile.flush();
  assert.equal(flushed, 1);
  assert.deepEqual(calls.at(-1), ['syncfs', false]);

  const userfsOnly = await attachUserProfile(
    { SWGUSERFS: { attach: async () => {} } },
    { profileNamespace: 'swg-v1-source-000000000000' },
    inputs
  );
  assert.equal(userfsOnly.mode, 'userfs');
  assert.doesNotThrow(() => userfsOnly.flush());
});

test('attachUserProfile falls back to per-edition or plain IDBFS /profile when SWGUSERFS is absent', async () => {
  const calls = [];
  const IDBFS = { kind: 'idbfs' };
  const ns = 'swg-v1-historical-abcdef012345';
  const ModuleWithSymlink = {
    IDBFS,
    FS: {
      mkdir: dir => calls.push(['mkdir', dir]),
      mount: (fs, opts, dir) => calls.push(['mount', fs, opts, dir]),
      symlink: (target, link) => calls.push(['symlink', target, link]),
      syncfs: (populate, cb) => { calls.push(['syncfs', populate]); cb?.(null); },
    },
  };
  const namespaced = await attachUserProfile(ModuleWithSymlink, { profileNamespace: ns }, {});
  assert.equal(namespaced.mode, 'idbfs');
  assert.deepEqual(calls, [
    ['mkdir', '/profile-' + ns],
    ['mount', IDBFS, {}, '/profile-' + ns],
    ['symlink', '/profile-' + ns, '/profile'],
    ['syncfs', true],
  ]);
  namespaced.flush();
  assert.deepEqual(calls.at(-1), ['syncfs', false]);

  calls.length = 0;
  const ModuleNoSymlink = {
    IDBFS,
    FS: {
      mkdir: dir => calls.push(['mkdir', dir]),
      mount: (fs, opts, dir) => calls.push(['mount', fs, opts, dir]),
      syncfs: (populate, cb) => { calls.push(['syncfs', populate]); cb?.(null); },
    },
  };
  const plainNoSymlink = await attachUserProfile(ModuleNoSymlink, { profileNamespace: ns }, {});
  assert.equal(plainNoSymlink.mode, 'idbfs');
  assert.deepEqual(calls, [
    ['mkdir', '/profile'],
    ['mount', IDBFS, {}, '/profile'],
    ['syncfs', true],
  ]);

  calls.length = 0;
  let userfsAttached = false;
  const fallbackNoNamespace = await attachUserProfile(
    { ...ModuleWithSymlink, SWGUSERFS: { attach: async () => { userfsAttached = true; } } },
    { profileNamespace: null },
    {}
  );
  assert.equal(userfsAttached, false);
  assert.equal(fallbackNoNamespace.mode, 'idbfs');
  assert.deepEqual(calls, [
    ['mkdir', '/profile'],
    ['mount', IDBFS, {}, '/profile'],
    ['syncfs', true],
  ]);
});
