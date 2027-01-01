import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { GameFiles } from '../lib/game-files.js';
import { VisualAssets } from '../lib/visual-assets.js';
import { START_TABLE } from '../lib/player-archives.js';
import { smallGame } from './fixtures/small-game.mjs';

// A single textured triangle in a synthetic TOC. No browser login assets.
function triangleGame(dir) {
  smallGame(dir);
  const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const cat = (...items) => Buffer.concat(items.map(x => Buffer.from(x)));
  const chunk = (tag, ...items) => { const b = cat(...items); return cat(tag, word(b.length).reverse(), b); };
  const form = (tag, ...items) => chunk('FORM', tag, ...items);
  const vertices = Buffer.alloc(36);
  vertices.writeFloatLE(1, 12);
  vertices.writeFloatLE(1, 28);
  const tex = Buffer.alloc(136);
  tex.write('DDS '); tex.writeUInt32LE(4, 12); tex.writeUInt32LE(4, 16);
  tex.write('DXT1', 84); tex.writeUInt16LE(0xffff, 128);
  const files = {
    [START_TABLE]: Buffer.from('table'),
    'appearance/mesh/tie_fighter_l0.msh': form('MESH', form('SPS ', chunk('NAME', 'shader/test.sht\0'),
      form('VTXA', chunk('INFO', word(0), word(3)), chunk('DATA', vertices)),
      chunk('INDX', word(3), Buffer.of(0, 0, 1, 0, 2, 0)))),
    'shader/test.sht': form('TXM ', chunk('NAME', 'texture/test.dds\0')),
    'texture/test.dds': tex,
  };
  const names = Object.keys(files).join('\0') + '\0', records = [], archive = 'data_00.tre\0';
  let offset = 0;
  for (const { length } of Object.values(files)) {
    records.push(cat(Buffer.alloc(12), word(offset), word(length), word(length)));
    offset += length;
  }
  writeFileSync(join(dir, 'sku0_client.toc'), cat(' COT1000', word(0), word(records.length), word(24 * records.length),
    word(names.length), word(names.length), word(1), word(archive.length), archive, ...records, names));
  writeFileSync(join(dir, 'data_00.tre'), cat(...Object.values(files)));
  return dir;
}

test('native splash images use one optional worker for the selected folder without preparing the browser', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-splash-')));
  const game = new GameFiles({ native: true, file: join(root, 'settings.json'), client: '' });
  writeFileSync(join(root, 'SwgClient.mjs'), 'export default function stub() {}');
  const server = gateway(undefined, game, {native: {appDir: root, sharedGpu: true}});
  t.after(() => { if (server.listening) server.close(); rmSync(root, { recursive: true, force: true }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const img = {'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'image'};
  const get = (file = 'tie.png', headers = img) => fetch(origin + '/fighters/' + file, {headers});
  const readers = t.mock.method(VisualAssets, 'forSplashes');
  assert.equal((await get()).status, 404);
  const initial = await game.choose(undefined, triangleGame(join(root, 'first')));
  assert.equal(initial.ready, true);
  const status = t.mock.method(game, 'status');
  for (const headers of [{}, {...img, 'Sec-Fetch-Site': 'cross-site'}, {...img, 'Sec-Fetch-Dest': 'document'},
    {...img, Origin: 'http://example.invalid'}]) assert.equal((await get('tie.png', headers)).status, 404);
  for (const file of ['unknown.png', 'tie.png?v=1']) assert.equal((await get(file)).status, 404);
  assert.equal(readers.mock.callCount(), 0);
  const results = await Promise.all(Array.from({length: 8}, () => get()));
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
  }
  assert.equal((await get('xwing.png')).status, 404);
  assert.equal(status.mock.callCount(), 0);
  assert.equal(await game.status(), initial);
  assert.equal(game.assets, undefined);
  assert.equal(readers.mock.callCount(), 1);
  const old = readers.mock.calls[0].result;
  assert.equal(old.archiveReady, false, 'the gateway never indexed the TOC');
  await game.choose(undefined, smallGame(join(root, 'second')));
  assert.equal(old.fighter('tie'), undefined, 'switching folders closes the old reader');
  assert.equal((await get()).status, 404);
  assert.equal(readers.mock.callCount(), 2);
  t.mock.method(game, 'splashModel', () => { throw Error('worker unavailable'); });
  assert.equal((await get()).status, 404);
  server.close();
  await once(server, 'close');
  assert.equal(readers.mock.calls[1].result.fighter('tie'), undefined);
});

test('the last splash request renews the one-minute limit and closing resolves pending renders', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-splash-idle-')));
  const game = new GameFiles({ native: true, file: join(root, 'settings.json'), client: smallGame(join(root, 'game')) });
  t.after(() => { game.close(); rmSync(root, {recursive: true, force: true}); });
  await game.status();
  const readers = t.mock.method(VisualAssets, 'forSplashes');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = game.splashModel('tie');
  const reader = readers.mock.calls[0].result;
  t.mock.timers.tick(59_999);
  assert.equal(game.splashModel('tie'), pending);
  t.mock.timers.tick(1);
  assert.equal(reader.fighter('tie'), pending);
  t.mock.timers.tick(59_999);
  assert.equal(reader.fighter('tie'), undefined);
  assert.equal(await pending, undefined);
});
