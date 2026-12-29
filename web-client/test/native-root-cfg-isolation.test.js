import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historicalFiles } from '../lib/native-historical.js';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { boot, checkLaunch, sameLaunch } from '../public/native/boot.mjs';
import { CFG_NAMES, STOCK_CFG_NAMES, createNativeApp } from '../lib/native-app.js';

for (const edition of ['source', 'historical']) {
  test(edition + ' launch enforces the edition’s settings and startup arguments', () => {
    const bootId = 'a'.repeat(32);
    const profileNamespace = 'swg-v1-' + edition + '-0123456789ab';
    const custom = ['user-selected.cfg', 'settings.inc'];
    const cfgs = edition === 'source' ? [...CFG_NAMES, ...custom] : [...STOCK_CFG_NAMES, 'historical.cfg'];
    const args = edition === 'source' ? ['--'] : ['--', '@historical.cfg'];
    const base = { ready: true, bootId, edition, profileNamespace, cfgs, args };
    assert.doesNotThrow(() => checkLaunch(base));
    assert.equal(sameLaunch(base, structuredClone(base)), true);
    const invalid = ['profiles/u/user.cfg', 'settings..inc', 'display_fit.cfg', 'start_page_sign_in.cfg'];
    if (edition === 'source') {
      const mixed = { ...base, cfgs: [...cfgs, 'historical.cfg'], args: ['--', '@historical.cfg'] };
      assert.throws(() => checkLaunch(mixed), /Invalid native selection/);
      assert.equal(sameLaunch(base, mixed), false);
      for (const name of custom) {
        assert.throws(() => checkLaunch({ ...base, args: [...args, '@' + name] }), /Invalid native selection/);
      }
    } else invalid.push(...custom);
    for (const path of invalid) {
      for (const extra of [{ cfgs: [...cfgs, path] }, { args: [...args, '@' + path] }]) {
        const changed = { ...base, ...extra };
        assert.throws(() => checkLaunch(changed), /Invalid native selection/);
        assert.equal(sameLaunch(base, changed), false);
      }
    }
  });
}

test('stock.mjs blocks multi-value paths, double-quote adjacency, traversal segments, and repeated/slash BOMs', () => {
  const pathBypasses = [
    '[ClientGame]\npath=safe /abs/path\n',
    '[ClientGame]\npath=safe "C:\\win\\secret"\n',
    '[ClientGame]\npath=safe ../escape\n',
    '[ClientGame]\npath=""/abs/path\n',
    '[ClientGame]\npath=sub/../user.cfg\n',
    '[ClientGame]\npath=sub\\..\\user.cfg\n',
    '[ClientGame]\npath=safe \\\\server\\share\n',
    '[ClientGame]\npath=safe " /abs/path"\n',
    '[ClientGame]\npath=safe // /abs/path\n',
    '[ClientGame]\npath=safe //server/share\n',
    '[ClientGame]\npath="a # b" /abs/path\n',
    '[ClientGame]\npath=a "b" /abs/path\n',
  ];
  for (const input of pathBypasses) {
    assert.equal(filterStockConfig('user.cfg', input), '[ClientGame]\n', `expected unsafe path line to be stripped: ${JSON.stringify(input)}`);
  }

  const benign = [
    '[ClientGame]\nlabel="a&b" // note\n',
    '[ClientGame]\nlabel="saved&#;value"\n',
    '[ClientGame]\nurl="http://example.com"\n',
    '[ClientGame]\nlabel="hello...world"\n',
    '[ClientGame]\npath="a" # /abs/path\n',
  ];
  for (const input of benign) {
    assert.equal(filterStockConfig('user.cfg', input), input, `benign line must survive: ${JSON.stringify(input)}`);
  }

  for (const prefix of ['\xef\xbb\xbf\xef\xbb\xbf', '\ufeff\xef\xbb\xbf', '//\xef\xbb\xbf']) {
    assert.equal(filterStockConfig('client.cfg', prefix + '.include "profiles/u/settings.inc"\n'), '');
  }
  assert.deepEqual(stockLines('\xef\xbb\xbf\xef\xbb\xbf[ClientGame]\nlabel=ok\n'), ['[ClientGame]', 'label=ok']);
  assert.equal(filterStockConfig('client.cfg', '.include "options.cfg"\n'), '.include "options.cfg"\n');
});

test('Historical filters root mount directives while preserving nested files and Latin-1 values', () => {
  const text = '[ClientGame]\nlabel="caf\xe9"\n[SharedFile]\n';
  const input = Uint8Array.from(Buffer.from(text + 'searchTree_00_0=bottom.tre\n', 'latin1'));
  const before = input.slice();
  for (const name of ['user.cfg', 'USER.CFG', './user.cfg', '.\\user.cfg', '\\user.cfg', '.\\USER.CFG', '/client.cfg']) {
    assert.equal(Buffer.from(mapStockRestore(name, input)).toString('latin1'), text, name);
  }
  assert.equal(mapStockRestore('profiles/user.cfg', input), input);
  assert.equal(mapStockRestore('characters\\user.cfg', input), input);
  assert.deepEqual(input, before);
});

test('Historical preserves 4K display and interface settings and strips unrelated files', () => {
  const display = '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n[ClientUserInterface]\nuiScalingFactor=2\n';
  const audio = Buffer.from('[ClientAudio]\nmusic=0\n');
  const inputs = new Map([
    ['custom.cfg', Uint8Array.from(Buffer.from(display))],
    ['options.cfg', audio],
    ['profiles/u/layout.uis', Uint8Array.of(1, 2)],
    ['settings.inc', Uint8Array.of(3, 4)],
  ]);
  const output = historicalFiles(inputs);
  assert.deepEqual([...output.keys()], ['options.cfg', 'historical.cfg']);
  assert.equal(output.get('options.cfg'), audio);
  assert.equal(output.get('historical.cfg').toString('latin1'), display);
});

test('Classic gateway serves selected settings and a source archive from a game folder', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-classic-'));
  const appDir = join(dir, 'app'), folder = join(dir, 'game');
  mkdirSync(appDir);
  mkdirSync(folder);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default () => ({});');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  const display = '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n';
  writeFileSync(join(folder, 'options.cfg'), display);
  writeFileSync(join(folder, 'client.cfg'), '[SharedFile]\nsearchTree_00_8=local-patch.tre\n.include "options.cfg"\n.include "user-selected.cfg"\n');
  const chosen = '.include "settings.inc"\n';
  const included = '[ClientAudio]\nmusic=0\n';
  writeFileSync(join(folder, 'user-selected.cfg'), chosen);
  writeFileSync(join(folder, 'settings.inc'), included);
  writeFileSync(join(folder, 'local.inc'), '[ClientGraphics]\nscreenWidth=800\n');
  const names = Buffer.from('datatables/commodity/advanced_search_attribute.iff\0');
  const head = Buffer.alloc(36);
  head.write('EERT5000');
  [1, 100, 0, 24, 0, names.length, names.length].forEach((value, i) => head.writeUInt32LE(value, 8 + 4 * i));
  writeFileSync(join(folder, 'local-patch.tre'), Buffer.concat([head, Buffer.alloc(64), Buffer.alloc(24), names]));
  const route = createNativeApp({
    appDir, followGame: true,
    game: { async status() { return { ready: true, folder, edition: 'source' }; } },
  });
  const server = http.createServer((req, res) => { route(req, res); });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
    await route.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = 'http://127.0.0.1:' + server.address().port + '/native/';
  const config = await (await fetch(base + 'config.json')).json();
  assert.doesNotThrow(() => checkLaunch(config));
  assert.match(config.profileNamespace, /^swg-v1-source-[0-9a-f]{12}$/);
  assert.deepEqual(config.cfgs.sort(), ['client.cfg', 'options.cfg', 'settings.inc', 'user-selected.cfg']);
  const headers = { 'X-SWG-Boot': config.bootId };
  for (const [name, expected] of [['options.cfg', display], ['user-selected.cfg', chosen], ['settings.inc', included]]) {
    const response = await fetch(base + 'cfg/' + name, { headers });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expected);
  }
  assert.equal((await fetch(base + 'cfg/local.inc', { headers })).status, 404);
  const response = await fetch(base + 'archive/manifest', { headers: { ...headers, 'X-SWG-Archive': 'range-v1' } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).files.map(row => row.name), ['local-patch.tre']);
});

test('boot stages only the Historical launch inputs and passes their arguments to the client', async t => {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot', '__f5444Module']
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  globalThis.crossOriginIsolated = true;
  const hook = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier !== '/native/f5444-test.mjs') return next(specifier, ctx);
      return { shortCircuit: true, url: 'data:text/javascript,export default () => globalThis.__f5444Module' };
    },
  });
  t.after(() => hook.deregister());
  const config = {
    ready: true,
    edition: 'historical',
    memory64: true,
    bootId: 'c'.repeat(32),
    entry: 'f5444-test.mjs',
    profileNamespace: 'swg-v1-historical-abcdef012345',
    cfgs: ['options.cfg', 'historical.cfg'],
    args: ['--', '@historical.cfg'],
    archives: true,
    present: 'canvas',
    udp: 'ws://127.0.0.1:41121/udp',
  };
  const fetched = [];
  t.mock.method(globalThis, 'fetch', async url => {
    fetched.push(url);
    if (url.endsWith('/config.json')) return Response.json(config);
    if (url.endsWith('/archive/manifest')) return Response.json({ version: 1, edition: 'historical', files: [{ name: 'sku0_client.toc', id: 'd'.repeat(32), bytes: 48, priority: 0 }] });
    if (url.endsWith('/cfg/options.cfg')) return new Response('[ClientAudio]\nmusic=0\n');
    if (url.endsWith('/cfg/historical.cfg')) return new Response('[ClientUserInterface]\nuiScalingFactor=2\n');
    throw Error('unexpected fetch: ' + url);
  });
  const staged = new Map();
  let invoked = null;
  globalThis.__f5444Module = {
    FS: { mkdir() {}, chdir() {}, writeFile(k, v) { staged.set(k, v); }, readFile(k) { return staged.get(k); } },
    callMain(args) { invoked = args; },
    HEAPU8: new Uint8Array(512),
    _malloc: () => 64,
    _free() {},
    _swg_archive_count: () => 0,
    _swg_archive_seal: () => 1,
    _swg_archive_add: () => 1,
  };
  const status = { classList: { toggle() {} } };
  await boot({ getElementById: id => id === 'status' ? status : { focus() {} } });
  assert.deepEqual(fetched.filter(url => url.includes('/cfg/')), config.cfgs.map(name => '/native/cfg/' + name));
  assert.deepEqual([...staged.keys()], config.cfgs.map(name => '/swg/' + name));
  assert.equal(new TextDecoder().decode(staged.get('/swg/historical.cfg')), '[ClientUserInterface]\nuiScalingFactor=2\n');
  assert.deepEqual(invoked, config.args);
});
