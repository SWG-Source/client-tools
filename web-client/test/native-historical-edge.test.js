import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historicalFiles } from '../lib/native-historical.js';
import { buildCatalog } from '../lib/native-app.js';
import { gateway } from '../server.js';

const sha = b => createHash('sha256').update(b).digest('hex');

function mapOf(entries) {
  return new Map(Object.entries(entries).map(([k, v]) => [k, v === undefined ? undefined : Buffer.from(v, 'latin1')]));
}

function makeNativeFixture(t, { symlinkArchive = false, dirArchive = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-hist-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  const outside = join(root, 'outside');
  mkdirSync(app);
  mkdirSync(game);
  mkdirSync(outside);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  const toc = Buffer.from('TOC stock synthetic\n'.repeat(4));
  const sourceTre = Buffer.alloc(64, 0x22);

  const realOutsideToc = join(outside, 'sku0_client.toc');
  writeFileSync(realOutsideToc, toc);
  if (symlinkArchive) {
    symlinkSync(realOutsideToc, join(game, 'sku0_client.toc'));
  } else if (dirArchive) {
    mkdirSync(join(game, 'sku0_client.toc'));
  } else {
    writeFileSync(join(game, 'sku0_client.toc'), toc);
  }
  writeFileSync(join(game, 'source_only.tre'), sourceTre);

  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    { name: 'source_only.tre', role: 'source', priority: 20, bytes: sourceTre.length, head: 36, sha256: sha(sourceTre.subarray(0, 36)) },
  ];
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));

  return { app, game, outside, pins };
}

async function startServer(t, appDir, folder, edition = 'historical') {
  const state = { ready: true, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  return { origin, get };
}

test('only stock pins with an active priority contribute to the generated mount table', () => {
  const input = () => mapOf({
    'live.cfg': '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\nmaxSearchPriority=9\n',
  });
  for (const pins of [
    undefined,
    [],
    [{ role: 'source', name: 'src.tre', priority: 1 }],
    [{ role: 'stock', name: 'payload.tre', priority: null }],
  ]) {
    const out = historicalFiles(input(), pins);
    assert.equal(out.has('historical.cfg'), false);
    assert.equal(out.get('live.cfg').toString('latin1'), '[SharedFile]\n');
  }

  const zeroOnly = historicalFiles(input(), [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }]);
  assert.equal(
    zeroOnly.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n'
  );
});

test('stock-only filtering: retail TOC bounds, case-insensitivity, and discovery scope', () => {
  const retail = historicalFiles(
    mapOf({ 'live.cfg': '[SharedFile]\nsearchTOC_09_4=sku2_client.toc\n' }),
    [
      { role: 'stock', name: 'sku0.toc', priority: 0 },
      { role: 'stock', name: 'sku00_client.toc', priority: 1 },
      { role: 'stock', name: 'sku31.toc', priority: 2 },
      { role: 'stock', name: 'sku31_client.toc', priority: 3 },
      { role: 'stock', name: 'sku2_client.toc', priority: 4 },
    ]
  );
  assert.equal(
    retail.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=4\n' +
      'searchTOC_00_0=sku0.toc\n' +
      'searchTOC_00_1=sku00_client.toc\n' +
      'searchTOC_31_2=sku31.toc\n' +
      'searchTOC_31_3=sku31_client.toc\n' +
      'searchTOC_02_4=sku2_client.toc\n'
  );

  for (const badName of ['sku32.toc', 'sku32_client.toc']) {
    assert.throws(
      () => historicalFiles(mapOf({}), [{ role: 'stock', name: badName, priority: 0 }]),
      /Invalid stock SKU/
    );
  }
  assert.throws(
    () => historicalFiles(
      mapOf({ 'live.cfg': '[SharedFile]\nsearchTOC_01_0=sku100_client.toc\n' }),
      [{ role: 'stock', name: 'sku100_client.toc', priority: 0 }]
    ),
    /No stock SKU mapping/
  );

  // Case-insensitive mount match & custom.cfg as valid 3rd discovery file.
  const customPins = [{ role: 'stock', name: 'other.tre', priority: 7 }];
  const fromCustom = historicalFiles(
    mapOf({
      'client.cfg': '[SharedFile]\nsearchtree_04_7=OTHER.TRE\n',
      'custom.cfg': '[SharedFile]\nsearchTree_04_7=other.tre\n',
    }),
    customPins
  );
  assert.equal(
    fromCustom.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=7\nsearchTree_04_7=other.tre\n'
  );
  assert.equal(fromCustom.has('custom.cfg'), false);

  assert.throws(
    () => historicalFiles(
      mapOf({
        'live.cfg': '[SharedFile]\nsearchTree_04_7=other.tre\n',
        'custom.cfg': '[SharedFile]\nsearchTree_05_7=other.tre\n',
      }),
      customPins
    ),
    /Conflicting stock mounts/
  );

  // Mount declarations outside client/live/custom or outside plain [SharedFile] are ignored.
  for (const [file, body] of [
    ['login.cfg', '[SharedFile]\nsearchTree_04_7=other.tre\n'],
    ['options.cfg', '[SharedFile]\nsearchTree_04_7=other.tre\n'],
    ['preload.cfg', '[SharedFile]\nsearchTree_04_7=other.tre\n'],
    ['user.cfg', '[SharedFile]\nsearchTree_04_7=other.tre\n'],
    ['live.cfg', '[OtherSection]\nsearchTree_04_7=other.tre\n'],
    ['live.cfg', '[SharedFile] ; trailing comment\nsearchTree_04_7=other.tre\n'],
  ]) {
    assert.throws(
      () => historicalFiles(mapOf({ [file]: body }), customPins),
      /No stock SKU mapping/,
      `${file}: ${body}`
    );
  }
});

test('Classic keeps approved includes, engine preferences, and validated custom display values', () => {
  const inputs = mapOf({
    'client.cfg': [
      '.include "custom.cfg"',
      '.include "historical.cfg"',
      '.include "../login.cfg"',
      '.arbitraryDirective',
      '.include "login.cfg"',
    ].join('\n'),
    'live.cfg': '.include "login.cfg"\n',
    'options.cfg': [
      '[UnknownGroup]',
      'screenWidth=400',
      '[UnknownGroup/Settings]',
      'screenHeight=300',
      '[ClientGraphics]',
      'screenWidth=1024',
      'screenHeight=768',
      'windowed=1',
      'winPath=C:\\swg\\mod',
      'unixPath=/etc/passwd',
      'uncPath=\\\\share\\mod',
      'relParent=..\\mods',
      'safeUrl=http://example.com',
      'nulKey=ok\0evil',
      'quotedNote="A&B" // comment',
      'quotedSlashAssign="A&B" // evil=1',
      'quotedExtra="A"&other=1',
      '[ClientAudio]',
      'providerHost=evil',
      'PROVIDERDLL=evil.dll',
      'streamUploadBudget=999',
      'soundProvider=Miles',
      '[ClientGame]',
      'chatHost=127.0.0.1',
    ].join('\n'),
    'custom.cfg': '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n',
    'unknown.cfg': 'foo=bar\n',
    '../client.cfg': 'escape=1\n',
    'CLIENT.CFG': 'upper=1\n',
  });

  const out = historicalFiles(inputs, [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }]);
  assert.deepEqual([...out.keys()], ['client.cfg', 'live.cfg', 'options.cfg', 'historical.cfg']);
  assert.equal(out.get('client.cfg').toString('latin1'), '.include "login.cfg"\n');
  assert.equal(out.get('live.cfg').toString('latin1'), '');
  assert.equal(
    out.get('options.cfg').toString('latin1'),
    [
      '[ClientGraphics]',
      'windowed=1',
      'safeUrl=http://example.com',
      'quotedNote="A&B" // comment',
      '[ClientAudio]',
      'soundProvider=Miles',
      '[ClientGame]',
      'chatHost=127.0.0.1',
      '',
    ].join('\n')
  );
  assert.equal(
    out.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n' +
      '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n'
  );
});

test('custom.cfg accepts display boundaries and matching stock mounts as a single validated file', () => {
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  const hist = entries => historicalFiles(mapOf(entries), pins).get('historical.cfg').toString('latin1');

  // Matching mount declarations are emitted once, in catalog order.
  const merged = hist({
    'custom.cfg': [
      '[SharedFile]',
      'maxSearchPriority = 0',
      'searchTOC_00_0 = sku0_client.toc',
      '[ClientGraphics]',
      'screenWidth=10',
      'screenHeight=32768',
      'windowed=TRUE',
      'useHardwareMouseCursor=False',
      '[ClientUserInterface]',
      'uiScalingFactor=1.12345678',
    ].join('\n'),
  });
  assert.equal(
    merged,
    [
      '[SharedFile]',
      'maxSearchPriority=0',
      'searchTOC_00_0=sku0_client.toc',
      '[ClientGraphics]',
      'screenWidth=10',
      'screenHeight=32768',
      'windowed=TRUE',
      'useHardwareMouseCursor=False',
      '[ClientUserInterface]',
      'uiScalingFactor=1.12345678',
      '',
    ].join('\n')
  );

  for (const scale of [1, 3]) {
    const display = `[ClientUserInterface]\nuiScalingFactor=${scale}\n`;
    assert.equal(hist({ 'custom.cfg': display }), hist({}) + display);
  }

  // A malformed value or extra group rejects the entire display file.
  const rejected = [
    '[ClientGraphics]\nscreenWidth=9\n',
    '[ClientGraphics]\nscreenWidth=0\n',
    '[ClientGraphics]\nscreenWidth=0800\n',
    '[ClientGraphics]\nscreenHeight=32769\n',
    '[ClientGraphics]\nscreenWidth=1920px\n',
    '[ClientGraphics]\nwindowed=2\n',
    '[ClientGraphics]\nuseHardwareMouseCursor=yes\n',
    '[ClientUserInterface]\nuiScalingFactor=0.99\n',
    '[ClientUserInterface]\nuiScalingFactor=3.00000001\n',
    '[ClientUserInterface]\nuiScalingFactor=1.123456789\n',
    '[ClientGraphics]\nscreenWidth=1280\nscreenWidth=1920\n',
    '[SharedFile]\nmaxSearchPriority=9\n[ClientGraphics]\nscreenWidth=1920\n',
    '[ClientGame]\ncameraFarPlane=512\n[ClientGraphics]\nscreenWidth=1920\n',
    '[SharedFile]\nsearchTOC_00_9=sku0_client.toc\n[ClientGraphics]\nscreenWidth=1920\n',
  ];
  for (const body of rejected) {
    const cfg = hist({ 'custom.cfg': body });
    assert.equal(cfg, '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n', body);
  }
});

test('missing and undefined cfg entries are handled cleanly in historicalFiles', () => {
  const out = historicalFiles(
    new Map([
      ['client.cfg', undefined],
      ['custom.cfg', undefined],
    ]),
    [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }]
  );
  assert.deepEqual([...out.keys()], ['client.cfg', 'historical.cfg']);
  assert.equal(out.get('client.cfg'), undefined);
  assert.equal(
    out.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n'
  );
  assert.equal(historicalFiles(new Map(), []).size, 0);
});

test('the Historical gateway serves regular startup files and the generated stock catalog', async t => {
  const f = makeNativeFixture(t);

  // The fixture omits live.cfg and preload.cfg and supplies a directory for user.cfg.
  const secretCfg = join(f.outside, 'secret_options.cfg');
  const secretCustom = join(f.outside, 'secret_custom.cfg');
  writeFileSync(secretCfg, '[ClientGraphics]\nscreenWidth=2560\n');
  writeFileSync(secretCustom, '[ClientGraphics]\nscreenHeight=1440\n');
  symlinkSync(secretCfg, join(f.game, 'options.cfg'));
  symlinkSync(secretCustom, join(f.game, 'custom.cfg'));
  mkdirSync(join(f.game, 'user.cfg'));
  writeFileSync(join(f.game, 'client.cfg'), '.include "options.cfg"\n');

  const { get } = await startServer(t, f.app, f.game, 'historical');
  const cfg = await (await get('/native/config.json')).json();
  assert.equal(cfg.ready, true);
  assert.equal(cfg.edition, 'historical');
  assert.deepEqual(cfg.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(cfg.args, ['--', '@historical.cfg']);

  const histCfg = await (await get('/native/cfg/historical.cfg')).text();
  assert.equal(histCfg, '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n');
  assert.equal((await get('/native/cfg/options.cfg')).status, 404);
  assert.equal((await get('/native/cfg/custom.cfg')).status, 404);
  assert.equal((await get('/native/cfg/user.cfg')).status, 404);

  const manifestRes = await get('/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': cfg.bootId,
  });
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.edition, 'historical');
  assert.deepEqual(manifest.files.map(row => row.name), ['sku0_client.toc']);
  assert.equal('playerFiles' in manifest, false);
});

test('Historical mounts require regular stock archives and omit server-only files', async t => {
  const sym = makeNativeFixture(t, { symlinkArchive: true });
  assert.throws(() => buildCatalog(sym.game, 'historical', sym.pins, undefined));

  const { get } = await startServer(t, sym.app, sym.game, 'historical');
  const cfg = await (await get('/native/config.json')).json();
  assert.equal(cfg.ready, true);
  const res = await get('/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': cfg.bootId,
  });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'archives' });

  const dir = makeNativeFixture(t, { dirArchive: true });
  assert.throws(() => buildCatalog(dir.game, 'historical', dir.pins, undefined));

  // A regular stock pin is enough for the Historical manifest.
  const ok = makeNativeFixture(t);
  const okSrv = await startServer(t, ok.app, ok.game, 'historical');
  const okCfg = await (await okSrv.get('/native/config.json')).json();
  const okManifestRes = await okSrv.get('/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': okCfg.bootId,
  });
  assert.equal(okManifestRes.status, 200);
  const okManifest = await okManifestRes.json();
  assert.equal('playerFiles' in okManifest, false);
  assert.deepEqual(okManifest.files.map(row => row.name), ['sku0_client.toc']);
});

test('deterministic ordering across repeated calls, shuffled display keys, and shuffled input maps', () => {
  const pins = [
    { role: 'stock', name: 'sku9_client.toc', priority: 1 },
    { role: 'stock', name: 'sku0_client.toc', priority: 5 },
    { role: 'stock', name: 'sku2_client.toc', priority: 2 },
  ];
  const displayA = [
    '[ClientUserInterface]',
    'uiScalingFactor=1.5',
    '[ClientGraphics]',
    'useHardwareMouseCursor=1',
    'windowed=0',
    'screenHeight=1080',
    'screenWidth=1920',
  ].join('\n');
  const displayB = [
    '[ClientGraphics]',
    'screenWidth=1920',
    'screenHeight=1080',
    'windowed=0',
    'useHardwareMouseCursor=1',
    '[ClientUserInterface]',
    'uiScalingFactor=1.5',
  ].join('\n');

  const outA = historicalFiles(mapOf({
    'options.cfg': '[ClientGraphics]\nscreenWidth=800\n',
    'client.cfg': '.include "options.cfg"\n',
    'custom.cfg': displayA,
  }), pins);
  const outB = historicalFiles(mapOf({
    'client.cfg': '.include "options.cfg"\n',
    'options.cfg': '[ClientGraphics]\nscreenWidth=800\n',
    'custom.cfg': displayB,
  }), pins);

  // Kept input keys preserve insertion order, with historical.cfg always appended last.
  assert.deepEqual([...outA.keys()], ['options.cfg', 'client.cfg', 'historical.cfg']);
  assert.deepEqual([...outB.keys()], ['client.cfg', 'options.cfg', 'historical.cfg']);

  const expectedHist = [
    '[SharedFile]',
    'maxSearchPriority=5',
    'searchTOC_09_1=sku9_client.toc',
    'searchTOC_00_5=sku0_client.toc',
    'searchTOC_02_2=sku2_client.toc',
    '[ClientGraphics]',
    'screenWidth=1920',
    'screenHeight=1080',
    'windowed=0',
    'useHardwareMouseCursor=1',
    '[ClientUserInterface]',
    'uiScalingFactor=1.5',
    '',
  ].join('\n');
  assert.equal(outA.get('historical.cfg').toString('latin1'), expectedHist);
  assert.equal(outB.get('historical.cfg').toString('latin1'), expectedHist);
  assert.deepEqual(outA.get('options.cfg'), outB.get('options.cfg'));
  assert.deepEqual(outA.get('client.cfg'), outB.get('client.cfg'));
});

test('immutability and isolation: frozen pins accepted, mutations do not cross call boundaries', () => {
  const row0 = Object.freeze({ role: 'stock', name: 'sku0_client.toc', priority: 2 });
  const row1 = Object.freeze({ role: 'stock', name: 'payload.tre', priority: null });
  const frozenPins = Object.freeze([row0, row1]);

  const mutablePins = [{ role: 'stock', name: 'sku0_client.toc', priority: 2 }];
  const optionsBuf = Buffer.from('[ClientGraphics]\nscreenWidth=800\nkeep=1\n');
  const optionsSnapshot = Buffer.from(optionsBuf);
  const clientBuf = Buffer.from('.include "options.cfg"\n');
  const customBuf = Buffer.from('[ClientGraphics]\nscreenWidth=1920\n');
  const inputs = new Map([
    ['options.cfg', optionsBuf],
    ['client.cfg', clientBuf],
    ['custom.cfg', customBuf],
  ]);

  // Frozen pins work without attempting mutation.
  const frozenOut = historicalFiles(inputs, frozenPins);
  assert.ok(frozenOut.has('historical.cfg'));

  const out1 = historicalFiles(inputs, mutablePins);
  // Inputs map and input buffers are untouched.
  assert.deepEqual([...inputs.keys()], ['options.cfg', 'client.cfg', 'custom.cfg']);
  assert.deepEqual(inputs.get('options.cfg'), optionsSnapshot);

  // Post-call mutation of inputs & pins does not alter returned Map or fresh buffers.
  const hist1Before = Buffer.from(out1.get('historical.cfg'));
  const opts1Before = Buffer.from(out1.get('options.cfg'));
  inputs.set('client.cfg', Buffer.from('.include "live.cfg"\n'));
  inputs.delete('options.cfg');
  mutablePins[0].priority = 99;
  mutablePins.push({ role: 'stock', name: 'sku1_client.toc', priority: 100 });
  assert.deepEqual(out1.get('historical.cfg'), hist1Before);
  assert.deepEqual(out1.get('options.cfg'), opts1Before);
  assert.equal(out1.has('options.cfg'), true);

  // Mutating returned Map or freshly allocated Buffers does not affect original inputs or subsequent calls.
  assert.equal(Object.isFrozen(out1), false);
  assert.notEqual(out1.get('options.cfg'), optionsBuf);
  out1.get('options.cfg').fill(0x58);
  out1.get('historical.cfg').fill(0x59);
  out1.set('injected.cfg', Buffer.from('bad'));
  out1.clear();
  assert.deepEqual(optionsBuf, optionsSnapshot);

  const out2 = historicalFiles(
    new Map([
      ['options.cfg', optionsBuf],
      ['client.cfg', clientBuf],
      ['custom.cfg', customBuf],
    ]),
    frozenPins
  );
  assert.deepEqual(out2.get('historical.cfg'), hist1Before);
  assert.deepEqual(out2.get('options.cfg'), opts1Before);
  assert.equal(out2.get('client.cfg'), clientBuf); // Unmodified cfg shares input Buffer by contract.
});

test('displayFile normalizeFirstEq linear time, single-pass slash reject, and stockMounts activeIndex/priority validation', () => {
  const retailPins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];

  // Linear-time behavior on 100k spaces without '=' (previously O(N^2) under /\s*=\s*/)
  // and 50k spaces around '=' matching mountSet.
  const t0 = performance.now();
  const noEqCustom = '[SharedFile]\na' + ' '.repeat(100_000) + 'b\n[ClientGraphics]\nscreenWidth=1920\n';
  const noEqOut = historicalFiles(mapOf({ 'custom.cfg': noEqCustom }), retailPins);
  assert.equal(
    noEqOut.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
  );

  const wideEqCustom = [
    '[SharedFile]',
    'maxSearchPriority' + '\t \u00a0'.repeat(100) + '=' + ' '.repeat(10_000) + '0',
    'searchTOC_00_0' + ' '.repeat(50_000) + '=' + ' '.repeat(50_000) + 'sku0_client.toc',
    '[ClientGraphics]',
    'screenWidth=1920',
  ].join('\n');
  const wideEqOut = historicalFiles(mapOf({ 'custom.cfg': wideEqCustom }), retailPins);
  assert.equal(
    wideEqOut.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n[ClientGraphics]\nscreenWidth=1920\n',
  );
  assert.ok(performance.now() - t0 < 500, 'displayFile normalizeFirstEq must stay linear');

  // Single-pass displayFile still rejects entire file if '//' appears after valid display keys.
  for (const prefix of ['', '\xe2\x80\x8e']) {
    const text = '[ClientGraphics]\nscreenWidth=1920\n' + prefix + '// trailing comment\n';
    const lateSlash = historicalFiles(mapOf({ 'custom.cfg': text }), retailPins);
    assert.equal(
      lateSlash.get('historical.cfg').toString('latin1'),
      '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n',
    );
  }

  // Priority validation still runs when all active pins are retail TOCs (activeIndex.size === 0).
  for (const badPriority of [-1, 1.5, Number.NaN, '0']) {
    assert.throws(
      () => historicalFiles(mapOf({}), [{ role: 'stock', name: 'sku0_client.toc', priority: badPriority }]),
      /Invalid stock priority/,
    );
  }

  // Non-retail activeIndex lookup preserves case-insensitivity, priority matching, and conflict checks.
  const nonRetailPins = [
    { role: 'stock', name: 'sku0_client.toc', priority: 0 },
    { role: 'stock', name: 'custom_stock.tre', priority: 4 },
  ];
  const clientBuf = Buffer.from('[SharedFile]\nsearchTree_07_4=CUSTOM_STOCK.TRE\n', 'latin1');
  const resolved = historicalFiles(new Map([['client.cfg', clientBuf]]), nonRetailPins);
  assert.equal(
    resolved.get('historical.cfg').toString('latin1'),
    '[SharedFile]\nmaxSearchPriority=4\nsearchTOC_00_0=sku0_client.toc\nsearchTree_07_4=custom_stock.tre\n',
  );
  assert.equal(resolved.get('client.cfg').toString('latin1'), '[SharedFile]\n');
});
