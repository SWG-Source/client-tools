import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { MAX_RANGE } from '../lib/native-app.js';

const sha = b => createHash('sha256').update(b).digest('hex');

const STATUS_KEYS = [
  'archivesConfigured',
  'args',
  'cfgs',
  'edition',
  'entry',
  'present',
  'profileNamespace',
  'ready',
  'udp',
];

function fixture(t, { withPins = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE + 1024);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 17 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(100, 20);
  tre.writeUInt32LE(28, 28);
  const extra = Buffer.alloc(64, 7);
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  writeFileSync(join(game, 'swgsource_3.0.tre'), extra);
  writeFileSync(join(game, 'client.cfg'), '.include "login.cfg"\n');
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(game, 'unlisted.cfg'), '[ClientGraphics]\n');
  writeFileSync(join(game, 'ignored.cfg'), '[NextGen]\n');
  writeFileSync(join(game, 'secret.txt'), 'outside the catalog');
  if (withPins) {
    const pins = [
      { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
      {
        name: 'data_00.tre', role: 'stock', priority: null, bytes: tre.length, head: 36,
        sha256: sha(tre.subarray(0, 36)), indexHash: sha(tre.subarray(4096, 4096 + 128)),
      },
      { name: 'swgsource_3.0.tre', role: 'source', priority: 60, bytes: extra.length, head: 36, sha256: sha(extra.subarray(0, 36)) },
    ];
    writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  }
  return { root, app, game };
}

async function start(t, { native, edition = 'historical', folder, ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  return { state, port, origin, get };
}

function raw(port, path, headers, method = 'GET') {
  return new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, res => {
      res.resume();
      ok(res.statusCode);
    });
    r.on('error', bad);
    r.end();
  });
}

function assertNoHostPaths(body, f) {
  for (const leaked of [f.root, f.app, f.game, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(body.includes(leaked), false, `status leaked host path fragment: ${leaked}`);
  }
  assert.doesNotMatch(body, new RegExp(f.root.replace(/[/\\]/g, '.')));
}

test('without SWG_NATIVE_APP /native/status.json is a plain 404', async t => {
  const { get } = await start(t);
  const r = await get('/native/status.json');
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: 'missing' });
  assert.equal(r.headers.get('cross-origin-embedder-policy'), null);
});

test('loopback same-origin GET /native/status.json returns exact historical fields with zero host path leaks', async t => {
  const f = fixture(t);
  symlinkSync(join(f.game, 'secret.txt'), join(f.game, 'user.cfg'));
  const { get, port, origin } = await start(t, {
    native: { appDir: f.app, present: 'draw' },
    folder: f.game,
    edition: 'historical',
  });
  const r = await get('/native/status.json', { Origin: origin, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(r.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(r.headers.get('cache-control'), 'private, no-store');

  const rawBody = await r.text();
  assertNoHostPaths(rawBody, f);

  const status = JSON.parse(rawBody);
  assert.deepEqual(Object.keys(status).sort(), STATUS_KEYS);
  assert.equal('bootId' in status, false);
  assert.equal('archives' in status, false);
  assert.match(status.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.deepEqual(status, {
    ready: true,
    edition: 'historical',
    entry: 'SwgClient.mjs',
    present: 'draw',
    cfgs: ['client.cfg', 'historical.cfg'],
    args: ['--', '@historical.cfg'],
    profileNamespace: status.profileNamespace,
    archivesConfigured: true,
    udp: `ws://127.0.0.1:${port}/udp`,
  });
});

test('GET /native/status.json has the same fields as config.json, without path leaks, whatever the saved edition says', async t => {
  const f = fixture(t);
  const { get, port, state } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
    edition: 'historical',
  });

  const hist = await (await get('/native/status.json')).json();
  state.edition = 'extra';

  const r = await get('/native/status.json');
  assert.equal(r.status, 200);
  const rawBody = await r.text();
  assertNoHostPaths(rawBody, f);

  const now = JSON.parse(rawBody);
  assert.deepEqual(Object.keys(now).sort(), STATUS_KEYS);
  assert.match(now.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.deepEqual(now, hist);
  assert.deepEqual(now, {
    ready: true,
    edition: 'historical',
    entry: 'SwgClient.mjs',
    present: 'draw',
    cfgs: ['client.cfg', 'historical.cfg'],
    args: ['--', '@historical.cfg'],
    profileNamespace: now.profileNamespace,
    archivesConfigured: true,
    udp: `ws://127.0.0.1:${port}/udp`,
  });

  const cfg = await (await get('/native/config.json')).json();
  assert.equal(now.ready, cfg.ready);
  assert.equal(now.edition, cfg.edition);
  assert.equal(now.entry, cfg.entry);
  assert.equal(now.present, cfg.present);
  assert.deepEqual(now.cfgs, cfg.cfgs);
  assert.deepEqual(now.args, cfg.args);
  assert.equal(now.profileNamespace, cfg.profileNamespace);
  assert.equal(now.archivesConfigured, cfg.archives);
  assert.equal(now.udp, cfg.udp);
});

test('GET /native/status.json handles unready game files and missing indices.json', async t => {
  const f = fixture(t, { withPins: false });
  const { get, port, state } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
    edition: 'historical',
  });

  const readyNoPins = await (await get('/native/status.json')).json();
  assert.deepEqual(Object.keys(readyNoPins).sort(), STATUS_KEYS);
  assert.equal(readyNoPins.ready, true);
  assert.equal(readyNoPins.archivesConfigured, false);

  state.ready = false;
  const r = await get('/native/status.json');
  assert.equal(r.status, 200);
  const rawBody = await r.text();
  assertNoHostPaths(rawBody, f);

  const unready = JSON.parse(rawBody);
  assert.deepEqual(Object.keys(unready).sort(), STATUS_KEYS);
  assert.deepEqual(unready, {
    ready: false,
    edition: null,
    entry: 'SwgClient.mjs',
    present: 'draw',
    cfgs: [],
    args: [],
    profileNamespace: null,
    archivesConfigured: false,
    udp: `ws://127.0.0.1:${port}/udp`,
  });
});

test('GET /native/status.json enforces loopback same-origin and GET-only access', async t => {
  const f = fixture(t);
  const { get, port, origin } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
  });

  for (const headers of [
    { Origin: 'http://evil.example' },
    { Origin: 'http://localhost:' + port },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'none' },
  ]) {
    const r = await get('/native/status.json', headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.deepEqual(await r.json(), { error: 'origin' });
  }

  assert.equal(await raw(port, '/native/status.json', { Host: 'evil.example:' + port }), 403);
  assert.equal(await raw(port, '/native/status.json', { Host: 'localhost:' + port }), 403);

  const post = await fetch(origin + '/native/status.json', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.deepEqual(await post.json(), { error: 'method' });

  const put = await fetch(origin + '/native/status.json', { method: 'PUT' });
  assert.equal(put.status, 405);
});

test('GET /native/status.json is read-only and does not rotate an active config.json bootId', async t => {
  const f = fixture(t);
  const { get } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
    edition: 'historical',
  });

  writeFileSync(join(f.game, 'client.cfg'), 'first');
  const launchA = await (await get('/native/config.json')).json();

  writeFileSync(join(f.game, 'client.cfg'), 'second');
  const statusRes = await get('/native/status.json');
  assert.equal(statusRes.status, 200);

  const activeCfg = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchA.bootId });
  assert.equal(activeCfg.status, 200);
  assert.equal(await activeCfg.text(), 'first');

  const launchB = await (await get('/native/config.json')).json();
  assert.notEqual(launchB.bootId, launchA.bootId);
  const nextCfg = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchB.bootId });
  assert.equal(nextCfg.status, 200);
  assert.equal(await nextCfg.text(), 'second');
});

test('GET /native/status.json returns 409 when the selected game folder disappears', async t => {
  const f = fixture(t);
  const { get, state } = await start(t, {
    native: { appDir: f.app },
    folder: f.game,
  });
  state.folder = join(f.root, 'missing');
  const r = await get('/native/status.json');
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'selection' });
});
