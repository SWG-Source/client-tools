import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createNativeApp } from '../lib/native-app.js';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'launch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app'), folder = join(root, 'install');
  mkdirSync(appDir);
  mkdirSync(folder);
  const data = Buffer.alloc(64);
  writeFileSync(join(appDir, 'SwgClient.mjs'), '');
  writeFileSync(join(folder, 'sku0.toc'), data);
  const pins = JSON.stringify([{ name: 'sku0.toc', role: 'stock', priority: 0, bytes: 64,
    head: 64, sha256: createHash('sha256').update(data).digest('hex') }]);
  const state = { ready: true, folder, edition: 'historical' };
  const route = createNativeApp({ appDir, pins, game: { status: () => state } });
  t.after(() => route.close());   // it keeps archives open for the next read
  async function get(name, bootId, range) {
    const result = {};
    const headers = { host: '127.0.0.1:99', 'x-swg-archive': 'range-v1', 'x-swg-boot': bootId, range };
    const socket = { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 99 };
    await route({ url: '/native/' + name, method: 'GET', headers, socket }, {
      writeHead: status => { result.status = status; },
      end: data => { result.body = data.toString(); },
    });
    return result;
  }
  const launch = async () => JSON.parse((await get('config.json')).body);
  return { folder, get, state, launch };
}

test('native boot snapshots include cfg contents and keep simultaneous readers consistent', async t => {
  const { folder, launch, get } = setup(t);
  const path = join(folder, 'client.cfg');
  writeFileSync(path, 'first');
  const a = await launch();
  assert.equal((await launch()).bootId, a.bootId);
  writeFileSync(path, 'other');
  assert.equal((await get('cfg/client.cfg', a.bootId)).body, 'first');
  const b = await launch();
  assert.notEqual(b.bootId, a.bootId);
  assert.equal(b.profileNamespace, a.profileNamespace);
  assert.equal((await get('cfg/client.cfg', a.bootId)).status, 409);
  assert.equal((await get('archive/manifest', a.bootId)).status, 409);
  assert.equal((await get('cfg/client.cfg', b.bootId, 'bytes=1-3')).body, 'the');
});

test('a change of folder retires old boot requests and opaque file ids before a new manifest', async t => {
  const { folder, state, get, launch } = setup(t);
  const a = await launch();
  const manifest = await get('archive/manifest', a.bootId);
  assert.equal(manifest.status, 200);
  const name = 'archive/' + JSON.parse(manifest.body).files[0].id;
  assert.equal((await get(name, undefined, 'bytes=0-1')).status, 206);
  state.folder = folder + '-2';
  cpSync(folder, state.folder, { recursive: true });
  // R2-FILES-08 (5407e0bc): a running tab keeps reading its own unchanged file; the boot is retired.
  assert.equal((await get(name, undefined, 'bytes=0-1')).status, 206);
  assert.equal((await get('cfg/client.cfg', a.bootId)).status, 409);
  assert.equal((await get('archive/manifest', a.bootId)).status, 409);
  state.folder = folder;
  const b = await launch();
  assert.notEqual(b.bootId, a.bootId);
  state.ready = false;
  assert.equal((await get('cfg/client.cfg', b.bootId)).status, 409);
});

test('a Historical launch synthesizes stock mounts without serving raw overrides', async t => {
  const { folder, launch, get, state } = setup(t);
  state.edition = 'historical';
  writeFileSync(join(folder, 'historical.cfg'), 'ignored');
  writeFileSync(join(folder, 'custom.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0.toc\n[ClientGraphics]\nwindowed=1\n');
  writeFileSync(join(folder, 'unlisted.cfg'), '[ClientGraphics]\nwindowed=0\n');
  const { bootId, args, cfgs } = await launch();
  assert.deepEqual(args, ['--', '@historical.cfg']);
  assert.deepEqual(cfgs, ['historical.cfg']);
  const generated = await get('cfg/historical.cfg', bootId);
  assert.equal(generated.body, '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0.toc\n[ClientGraphics]\nwindowed=1\n');
  for (const file of ['custom.cfg', 'unlisted.cfg', 'ignored.cfg'])
    assert.equal((await get('cfg/' + file, bootId)).status, 404);
});
