// R2-FILES-08: archive ids stay valid while the file behind them is unchanged, across a gateway
// restart (persisted secret), an edition switch in another tab, and catalog rebuilds. A changed
// file never serves new bytes under an old id. Uses the real gateway routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { smallGame, smallTre } from './fixtures/small-game.mjs';
import { gateway } from '../server.js';
import { archiveIdMinter, loadArchiveIdSecret } from '../lib/native-app.js';

const sha = b => createHash('sha256').update(b).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-r2f08-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app'), game = join(root, 'game');
  mkdirSync(app); mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(4096 + 2000);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 31 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12); tre.writeUInt32LE(100, 20); tre.writeUInt32LE(28, 28);
  const extra = Buffer.alloc(64, 7);
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  writeFileSync(join(game, 'swgsource_3.0.tre'), extra);
  writeFileSync(join(game, 'client.cfg'), '\n');
  writeFileSync(join(app, 'indices.json'), JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    { name: 'data_00.tre', role: 'stock', priority: null, bytes: tre.length, head: 36, sha256: sha(tre.subarray(0, 36)),
      indexHash: sha(tre.subarray(4096, 4096 + 128)) },
    { name: 'swgsource_3.0.tre', role: 'source', priority: 60, bytes: extra.length, head: 36, sha256: sha(extra.subarray(0, 36)) },
  ]));
  return { root, app, game, tre, extra };
}

async function start(t, f, { secret, edition = 'historical', port = 0, followGame = false } = {}) {
  const state = { ready: true, folder: f.game, edition };
  const game = { requireAssets: async () => ({ edition: state.edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app, archiveIdSecret: secret, followGame } });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  };
  t.after(close);
  const p = server.address().port, host = '127.0.0.1:' + p;
  // One connection per request (agent:false): a pooled keep-alive socket would outlive the restart.
  const archive = (id, headers = {}) => new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port: p, path: '/native/archive/' + id, agent: false,
      headers: { Host: host, 'X-SWG-Archive': 'range-v1', ...headers } }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => {
        const body = Buffer.concat(parts);
        ok({ status: res.statusCode, json: async () => JSON.parse(body), arrayBuffer: async () => body });
      });
    });
    r.on('error', bad);
    r.end();
  });
  return { state, archive, close, port: server.address().port };
}
const range = { Range: 'bytes=0-15' };

test('R2-FILES-08 ids survive a gateway restart on the same port while files are unchanged', async t => {
  const f = fixture(t);
  const secret = randomBytes(32);
  const a = await start(t, f, { secret });
  const id = (await (await a.archive('manifest')).json()).files[1].id;
  assert.equal((await a.archive(id, range)).status, 206);
  await a.close();
  // Fresh gateway, same port and persisted secret; the running client asks for no new manifest.
  const b = await start(t, f, { secret, port: a.port });
  const r = await b.archive(id, range);
  assert.equal(r.status, 206);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), f.tre.subarray(0, 16));
});

test('a running source client resumes unchanged ranges without indices.json or a new manifest', async t => {
  const f = fixture(t), secret = randomBytes(32);
  rmSync(join(f.app, 'indices.json'));
  smallGame(f.game);
  const a = await start(t, f, { secret, followGame: true });
  const { files } = await (await a.archive('manifest')).json();
  const id = files.find(row => row.name === 'data_00.tre').id;
  await a.close();
  const b = await start(t, f, { secret, port: a.port, followGame: true });
  for (const r of await Promise.all([b.archive(id, range), b.archive(id, range)])) {
    assert.equal(r.status, 206);
    assert.deepEqual(await r.arrayBuffer(), smallTre().subarray(0, 16));
  }
  await b.close();
  writeFileSync(join(f.game, 'data_00.tre'), Buffer.concat([smallTre(2), Buffer.alloc(1)]));
  const c = await start(t, f, { secret, port: a.port, followGame: true });
  assert.equal((await c.archive(id, range)).status, 404, 'a new file version cannot resume an old id');
});

test('a changed manifest retains only handles whose paths and file versions still match', async t => {
  const f = fixture(t), path = join(f.game, 'data_00.tre');
  rmSync(join(f.app, 'indices.json'));
  smallGame(f.game);
  const server = await start(t, f, { secret: randomBytes(32), followGame: true });
  const manifest = async () => (await server.archive('manifest')).json();
  const old = (await manifest()).files.find(row => row.name === 'data_00.tre').id;
  const realOpen = fsp.open;
  let opens = 0;
  fsp.open = (file, ...rest) => {
    if (file === path) opens++;
    return realOpen(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    assert.equal((await server.archive(old, range)).status, 206);
    assert.equal(opens, 1);
    writeFileSync(join(f.game, 'client.cfg'), '[SharedFile]\nsearchTOC_00_1=sku0_client.toc\n');
    const changed = await manifest();
    assert.equal(changed.files.find(row => row.name === 'sku0_client.toc').priority, 1);
    assert.equal((await server.archive(old, range)).status, 206);
    assert.equal(opens, 1, 'a priority change keeps the open archive');
    writeFileSync(path, Buffer.concat([smallTre(3), Buffer.alloc(1)]));
    const next = (await manifest()).files.find(row => row.name === 'data_00.tre').id;
    assert.notEqual(next, old);
    assert.equal((await server.archive(old, range)).status, 409);
    assert.equal((await server.archive(next, range)).status, 206);
    assert.ok(opens > 1, 'the replacement requires a fresh handle');
  } finally {
    fsp.open = realOpen;
    syncBuiltinESMExports();
  }
});

test('R2-FILES-08 a running client keeps its files after another tab switches to another folder and back', async t => {
  const f = fixture(t);
  const s = await start(t, f, { secret: randomBytes(32) });
  const first = await (await s.archive('manifest')).json();
  const id = first.files.find(x => x.name === 'data_00.tre').id;
  s.state.folder = f.game + '-2';
  cpSync(f.game, s.state.folder, { recursive: true });
  const second = await (await s.archive('manifest')).json();
  assert.equal(second.files.some(x => x.id === id), false);
  assert.equal((await s.archive(id, range)).status, 206);
  s.state.folder = f.game;
  const again = await (await s.archive('manifest')).json();
  assert.equal((await s.archive(second.files[1].id, range)).status, 206);
  // An unchanged file keeps one id.
  assert.equal(again.files.find(x => x.name === 'data_00.tre').id, id);
});

test('R2-FILES-08 a changed file never serves new bytes under its old id', async t => {
  const f = fixture(t);
  const secret = randomBytes(32);
  const s = await start(t, f, { secret });
  const id = (await (await s.archive('manifest')).json()).files[1].id;
  const changed = Buffer.from(f.tre);
  changed[0] ^= 0xff;
  writeFileSync(join(f.game, 'data_00.tre'), changed);
  const r = await s.archive(id, range);
  assert.notEqual(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 0);
  await s.close();
  const again = await start(t, f, { secret, port: s.port });
  assert.equal((await again.archive(id, range)).status, 404);
});

test('R2-FILES-08 ids are opaque and depend on the secret and the file version', () => {
  const info = { size: 10n, mtimeNs: 5n };
  const a = archiveIdMinter(Buffer.alloc(32, 1))('/x/data.tre', info);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, archiveIdMinter(Buffer.alloc(32, 2))('/x/data.tre', info));
  assert.notEqual(a, archiveIdMinter(Buffer.alloc(32, 1))('/x/data.tre', { size: 10n, mtimeNs: 6n }));
  assert.throws(() => archiveIdMinter(Buffer.alloc(8)), /secret/);
});

test('R2-FILES-08 the id secret is created once with mode 0600 and reused', t => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-r2f08-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'runtime', 'native-archive-id.key');
  const a = loadArchiveIdSecret(file);
  assert.equal(a.length, 32);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(loadArchiveIdSecret(file), a);
  writeFileSync(file, 'short');
  assert.equal(loadArchiveIdSecret(file), undefined);
  assert.equal(readFileSync(file, 'utf8'), 'short');
});
