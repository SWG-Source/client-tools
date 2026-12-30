import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createNativeApp } from '../lib/native-app.js';

const PORT = 41008;
const LOCAL = `127.0.0.1:${PORT}`;
const NS_RE = /^swg-v1-(historical|source)-[0-9a-f]{12}$/;
const HEX12_RE = /^[0-9a-f]{12}$/;
const BOOT_ID_RE = /^[0-9a-f]{32}$/;

const sha256 = value => createHash('sha256').update(value).digest('hex');

function expectedNamespace(folder, edition) {
  const canonical = realpathSync.native(folder);
  const normalizedEdition = edition === 'source' ? 'source' : 'historical';
  return `swg-v1-${normalizedEdition}-${sha256(Buffer.from(canonical, 'utf8')).slice(0, 12)}`;
}

function makeWorkspace(t, { withPins = true, entry = 'SwgClient.mjs', appDirName = 'app-canary-f5168' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-ns-edge-f5168-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, appDirName);
  const gameDir = join(root, 'game-canary-f5168');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, entry), 'export default async function Client(){}\n');
  const toc = Buffer.alloc(64, 0x57);
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  const pins = JSON.stringify([
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: toc.length,
      head: toc.length,
      sha256: sha256(toc),
    },
  ]);
  if (withPins) writeFileSync(join(appDir, 'indices.json'), pins);
  return { root, appDir, gameDir, toc, pins };
}

function makeHarness({ appDir, folder, edition = 'historical', ready = true, present, entry, pins, statusFn }) {
  const state = { ready, folder, edition };
  const route = createNativeApp({
    appDir,
    followGame: edition === 'source',
    game: { status: statusFn ?? (async () => state) },
    ...(present !== undefined && { present }),
    ...(entry !== undefined && { entry }),
    ...(pins !== undefined && { pins }),
  });

  async function request(name, { method = 'GET', headers = {} } = {}) {
    const lowerHeaders = { host: LOCAL };
    for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
    const result = { status: 0, headers: {}, body: '' };
    const req = {
      url: `/native/${name}`,
      method,
      headers: lowerHeaders,
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: PORT },
    };
    const res = {
      writeHead(status, hdrs) {
        result.status = status;
        result.headers = hdrs;
      },
      end(chunk = '') {
        result.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      },
    };
    const handled = await route(req, res);
    assert.equal(handled, true, `expected route to handle /native/${name}`);
    return result;
  }

  async function getJson(name, options = {}) {
    const res = await request(name, options);
    return { status: res.status, headers: res.headers, raw: res.body, json: JSON.parse(res.body) };
  }

  return { state, route, request, getJson };
}

function leakNeedles(extra = [], { allowBackslash = false } = {}) {
  const base = new Set([
    '/tmp',
    '/home',
    '/mnt',
    '/var',
    'file://',
    'ENOENT',
    'ELOOP',
    'ENOTDIR',
    'EACCES',
    'realpath',
    tmpdir(),
  ]);
  if (!allowBackslash) base.add('\\');
  if (process.env.HOME && process.env.HOME.length >= 4) base.add(process.env.HOME);
  if (process.cwd() && process.cwd().length >= 4) base.add(process.cwd());

  for (const item of extra) {
    if (typeof item !== 'string' || !item) continue;
    base.add(item);
    const jsonEscaped = JSON.stringify(item).slice(1, -1);
    if (jsonEscaped && jsonEscaped !== item) base.add(jsonEscaped);
    const encoded = encodeURIComponent(item);
    if (encoded && encoded !== item) base.add(encoded);
  }
  return [...base];
}

function assertNoHostLeakage(res, extra = [], { allowBackslash = false } = {}) {
  const headerBlob = JSON.stringify(res.headers);
  const needles = leakNeedles(extra, { allowBackslash });
  for (const needle of needles) {
    assert.equal(
      res.raw.includes(needle),
      false,
      `body leaked host fragment ${JSON.stringify(needle)} in ${res.raw}`,
    );
    assert.equal(
      headerBlob.includes(needle),
      false,
      `headers leaked host fragment ${JSON.stringify(needle)} in ${headerBlob}`,
    );
  }
}

test('profileNamespace collision resistance, determinism, and format invariants across 64+ directory shapes', async t => {
  const ws = makeWorkspace(t);
  const corpusRoot = join(ws.root, 'corpus-canary-f5168');
  mkdirSync(corpusRoot);

  const relNames = [
    'a',
    'A',
    'a/b',
    'a/b/c',
    'a/bb',
    'ab',
    'a_b',
    'a-b',
    'a.b',
    'a b',
    'a  b',
    'historical',
    'extra',
    'swg-v1-source',
    'swg-v1-historical',
    'swg-v1-historical-000000000000',
    'swg-v1-source-000000000000',
    '.hidden-install',
    '..double-dot-prefix',
    'install..two',
    'install-00',
    'install-01',
    'install-10',
    'install-0a',
    'install-0A',
    'prefix-x'.repeat(20),
    'café',
    'cafe\u0301',
    'naïve',
    'naive\u0308',
    '銀河戦記',
    'ЗвёздныеВойны',
    'Γαλαξίας',
    'المجرة',
    '🚀-swg-⭐',
    'spaces leading',
    'spaces trailing ',
    ' leading space',
    'both spaces ',
    'with#hash',
    'with%20percent',
    'with?query=extra',
    'with&amp=1',
    'with+plus@at',
    'with(1)[extra]{v1}',
    'with,comma;semi',
    "with'single'quote",
    'with"double"quote',
    'with$DOLLAR',
    'with=equals',
    'with~tilde',
    'with!bang',
  ];

  // Fill out to 72 distinct directories with near-identical numeric siblings.
  for (let i = 0; i < 20; i++) relNames.push(`sibling/slot-${String(i).padStart(2, '0')}`);

  const folders = [];
  const seenReal = new Set();
  for (const rel of relNames) {
    const dir = join(corpusRoot, rel);
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    if (!seenReal.has(real)) {
      seenReal.add(real);
      folders.push({ rel, dir, real });
    }
  }
  assert.ok(folders.length >= 64, `expected >= 64 distinct canonical dirs, got ${folders.length}`);

  const allNamespaces = new Set();
  const suffixByReal = new Map();
  const seenSuffixes = new Set();

  const histHarness = makeHarness({ appDir: ws.appDir, folder: folders[0].dir, edition: 'historical' });
  const sourceHarness = makeHarness({ appDir: ws.appDir, folder: folders[0].dir, edition: 'source' });

  for (const { rel, dir, real } of folders) {
    histHarness.state.folder = dir;
    sourceHarness.state.folder = dir;

    const [histCfg, histStatus, sourceCfg, sourceStatus] = await Promise.all([
      histHarness.getJson('config.json'),
      histHarness.getJson('status.json'),
      sourceHarness.getJson('config.json'),
      sourceHarness.getJson('status.json'),
    ]);

    for (const res of [histCfg, histStatus, sourceCfg, sourceStatus]) {
      assert.equal(res.status, 200, `expected 200 for ${rel}`);
      assertNoHostLeakage(res, [ws.root, corpusRoot, dir, real]);
    }

    const expHist = expectedNamespace(dir, 'historical');
    const expSource = expectedNamespace(dir, 'source');

    assert.equal(histCfg.json.profileNamespace, expHist, `hist config mismatch for ${rel}`);
    assert.equal(histStatus.json.profileNamespace, expHist, `hist status mismatch for ${rel}`);
    assert.equal(sourceCfg.json.profileNamespace, expSource, `extra config mismatch for ${rel}`);
    assert.equal(sourceStatus.json.profileNamespace, expSource, `extra status mismatch for ${rel}`);

    assert.match(expHist, NS_RE);
    assert.match(expSource, NS_RE);
    assert.ok(expHist.startsWith('swg-v1-historical-'));
    assert.ok(expSource.startsWith('swg-v1-source-'));

    const histSuffix = expHist.slice('swg-v1-historical-'.length);
    const sourceSuffix = expSource.slice('swg-v1-source-'.length);
    assert.match(histSuffix, HEX12_RE);
    assert.equal(histSuffix, sourceSuffix, `edition suffix must match for same canonical dir ${rel}`);

    assert.equal(seenSuffixes.has(histSuffix), false, `hash suffix collision for ${rel}: ${histSuffix}`);
    seenSuffixes.add(histSuffix);
    suffixByReal.set(real, histSuffix);

    assert.equal(allNamespaces.has(expHist), false, `duplicate historical ns for ${rel}`);
    assert.equal(allNamespaces.has(expSource), false, `duplicate extra ns for ${rel}`);
    allNamespaces.add(expHist);
    allNamespaces.add(expSource);
  }

  assert.equal(allNamespaces.size, folders.length * 2);

  // Confirm NFC vs NFD entries produce distinct namespaces whenever the filesystem keeps them separate.
  const nfcReal = realpathSync.native(join(corpusRoot, 'café'));
  const nfdReal = realpathSync.native(join(corpusRoot, 'cafe\u0301'));
  if (nfcReal !== nfdReal) {
    assert.notEqual(suffixByReal.get(nfcReal), suffixByReal.get(nfdReal));
  }

  // Fresh app instances yield identical namespaces for unicode and punctuated folders.
  const sample = folders.find(f => f.rel === '銀河戦記');
  const freshHist = makeHarness({ appDir: ws.appDir, folder: sample.dir, edition: 'historical' });
  const freshSource = makeHarness({ appDir: ws.appDir, folder: sample.dir, edition: 'source' });
  assert.equal((await freshHist.getJson('config.json')).json.profileNamespace, expectedNamespace(sample.dir, 'historical'));
  assert.equal((await freshSource.getJson('status.json')).json.profileNamespace, expectedNamespace(sample.dir, 'source'));
});

test('symlink canonicalization handles multi-hop chains, relative links, parent links, retargeting, and loops', async t => {
  const ws = makeWorkspace(t);
  const targetA = join(ws.root, 'target-a-canary-f5168');
  const targetB = join(ws.root, 'target-b-canary-f5168');
  const targetUnicode = join(ws.root, '対象フォルダ with spaces');
  const realParent = join(ws.root, 'real-parent-canary-f5168');
  const nestedTarget = join(realParent, 'nested-install-f5168');
  mkdirSync(targetA);
  mkdirSync(targetB);
  mkdirSync(targetUnicode);
  mkdirSync(nestedTarget, { recursive: true });
  writeFileSync(join(targetA, 'client.cfg'), '; targetA\n');
  writeFileSync(join(targetB, 'client.cfg'), '; targetB\n');
  writeFileSync(join(targetUnicode, 'client.cfg'), '; unicode\n');
  writeFileSync(join(nestedTarget, 'client.cfg'), '; nested\n');

  const hop1 = join(ws.root, 'hop1-link');
  const hop2 = join(ws.root, 'hop2-link');
  const hop3 = join(ws.root, 'hop3-link');
  const relLink = join(ws.root, 'rel-link');
  const parentLink = join(ws.root, 'parent-link');
  const unicodeLink = join(ws.root, 'unicode-link');
  const viaParent = join(parentLink, 'nested-install-f5168');
  const viaParentAndDot = join(parentLink, 'nested-install-f5168', '..', 'nested-install-f5168', '/');
  symlinkSync(targetA, hop1);
  symlinkSync(hop1, hop2);
  symlinkSync(hop2, hop3);
  symlinkSync(join('..', basename(ws.root), 'target-a-canary-f5168'), relLink);
  symlinkSync(realParent, parentLink);
  symlinkSync(targetUnicode, unicodeLink);

  const expA = expectedNamespace(targetA, 'historical');
  const expB = expectedNamespace(targetB, 'historical');
  const expUnicode = expectedNamespace(targetUnicode, 'source');
  const expNested = expectedNamespace(nestedTarget, 'historical');
  assert.equal(new Set([expA, expB, expUnicode, expNested]).size, 4);

  // Chained and relative symlinks all match targetA on both config.json and status.json.
  for (const alias of [targetA, hop1, hop2, hop3, relLink]) {
    const h = makeHarness({ appDir: ws.appDir, folder: alias, edition: 'historical' });
    const cfg = await h.getJson('config.json');
    const status = await h.getJson('status.json');
    assert.equal(cfg.status, 200);
    assert.equal(status.status, 200);
    assert.equal(cfg.json.profileNamespace, expA);
    assert.equal(status.json.profileNamespace, expA);
    assertNoHostLeakage(cfg, [ws.root, targetA, alias, 'hop1-link', 'hop2-link', 'hop3-link', 'rel-link']);
    assertNoHostLeakage(status, [ws.root, targetA, alias, 'hop1-link', 'hop2-link', 'hop3-link', 'rel-link']);
  }

  // Symlinked parent directory + dot traversal canonicalize identically to nestedTarget.
  for (const alias of [nestedTarget, viaParent, viaParentAndDot]) {
    const h = makeHarness({ appDir: ws.appDir, folder: alias, edition: 'historical' });
    const cfg = await h.getJson('config.json');
    const status = await h.getJson('status.json');
    assert.equal(cfg.json.profileNamespace, expNested);
    assert.equal(status.json.profileNamespace, expNested);
    assertNoHostLeakage(cfg, [ws.root, realParent, nestedTarget, parentLink, alias]);
    assertNoHostLeakage(status, [ws.root, realParent, nestedTarget, parentLink, alias]);
  }

  // Symlink pointing to unicode + space folder canonicalizes identically in extra edition.
  const uReal = await makeHarness({ appDir: ws.appDir, folder: targetUnicode, edition: 'source' }).getJson('config.json');
  const uLink = await makeHarness({ appDir: ws.appDir, folder: unicodeLink, edition: 'source' }).getJson('status.json');
  assert.equal(uReal.json.profileNamespace, expUnicode);
  assert.equal(uLink.json.profileNamespace, expUnicode);
  assertNoHostLeakage(uReal, [ws.root, targetUnicode, '対象フォルダ']);
  assertNoHostLeakage(uLink, [ws.root, targetUnicode, unicodeLink, '対象フォルダ']);

  // Live symlink retargeting with identical state.folder string switches namespace and invalidates old bootId.
  const mutableLink = join(ws.root, 'mutable-link-canary-f5168');
  symlinkSync(targetA, mutableLink);
  const hMut = makeHarness({ appDir: ws.appDir, folder: mutableLink, edition: 'historical' });
  const bootA = (await hMut.getJson('config.json')).json;
  assert.equal(bootA.profileNamespace, expA);
  assert.match(bootA.bootId, BOOT_ID_RE);
  assert.equal((await hMut.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': bootA.bootId } })).body, '; targetA\n');

  unlinkSync(mutableLink);
  symlinkSync(targetB, mutableLink);
  const statusB = await hMut.getJson('status.json');
  assert.equal(statusB.status, 200);
  assert.equal(statusB.json.profileNamespace, expB);
  assertNoHostLeakage(statusB, [ws.root, targetA, targetB, mutableLink]);

  const cfgB = await hMut.getJson('config.json');
  assert.equal(cfgB.status, 200);
  assert.equal(cfgB.json.profileNamespace, expB);
  assert.notEqual(cfgB.json.bootId, bootA.bootId);
  assertNoHostLeakage(cfgB, [ws.root, targetA, targetB, mutableLink]);
  assert.equal((await hMut.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': bootA.bootId } })).status, 409);
  assert.equal((await hMut.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': cfgB.json.bootId } })).body, '; targetB\n');

  // Retargeting back to targetA restores expA and mints a fresh bootId distinct from both bootA and cfgB.bootId.
  unlinkSync(mutableLink);
  symlinkSync(targetA, mutableLink);
  const cfgBack = await hMut.getJson('config.json');
  assert.equal(cfgBack.json.profileNamespace, expA);
  assert.notEqual(cfgBack.json.bootId, cfgB.json.bootId);
  assert.notEqual(cfgBack.json.bootId, bootA.bootId);

  // Dangling symlink, self-loop, and two-node cycle all fail closed with 409 and zero host path leakage.
  const dangling = join(ws.root, 'dangling-canary-f5168');
  const selfLoop = join(ws.root, 'self-loop-canary-f5168');
  const cycleA = join(ws.root, 'cycle-a-canary-f5168');
  const cycleB = join(ws.root, 'cycle-b-canary-f5168');
  symlinkSync(join(ws.root, 'nonexistent-canary-f5168'), dangling);
  symlinkSync(selfLoop, selfLoop);
  symlinkSync(cycleB, cycleA);
  symlinkSync(cycleA, cycleB);

  for (const broken of [dangling, selfLoop, cycleA]) {
    const hBroken = makeHarness({ appDir: ws.appDir, folder: broken, edition: 'source' });
    const cfgErr = await hBroken.getJson('config.json');
    const statusErr = await hBroken.getJson('status.json');
    assert.equal(cfgErr.status, 409);
    assert.equal(statusErr.status, 409);
    assert.deepEqual(cfgErr.json, { error: 'selection' });
    assert.deepEqual(statusErr.json, { error: 'selection' });
    assertNoHostLeakage(cfgErr, [ws.root, broken, 'nonexistent-canary-f5168', 'cycle-a-canary-f5168', 'cycle-b-canary-f5168']);
    assertNoHostLeakage(statusErr, [ws.root, broken, 'nonexistent-canary-f5168', 'cycle-a-canary-f5168', 'cycle-b-canary-f5168']);
  }

  // Passing a regular file instead of a directory fails closed with 409 and zero path leakage.
  const filePath = join(ws.root, 'not-a-dir-canary-f5168.txt');
  writeFileSync(filePath, 'plain file');
  const hFile = makeHarness({ appDir: ws.appDir, folder: filePath, edition: 'historical' });
  const fileCfg = await hFile.getJson('config.json');
  const fileStatus = await hFile.getJson('status.json');
  assert.equal(fileCfg.status, 409);
  assert.equal(fileStatus.status, 409);
  assert.deepEqual(fileCfg.json, { error: 'selection' });
  assert.deepEqual(fileStatus.json, { error: 'selection' });
  assertNoHostLeakage(fileCfg, [ws.root, filePath]);
  assertNoHostLeakage(fileStatus, [ws.root, filePath]);
});

test('the two ways to start keep their own stores, whatever edition the saved state names', async t => {
  const ws = makeWorkspace(t);
  writeFileSync(join(ws.gameDir, 'client.cfg'), '; stock client\n');
  writeFileSync(join(ws.gameDir, 'custom.cfg'), '; extra custom\n');
  writeFileSync(join(ws.gameDir, 'unlisted.cfg'), '; extra external\n');
  writeFileSync(join(ws.gameDir, 'ignored.cfg'), '; extra nextgen\n');

  const histNs = expectedNamespace(ws.gameDir, 'historical');
  const sourceNs = expectedNamespace(ws.gameDir, 'source');
  assert.notEqual(histNs, sourceNs);
  assert.equal(histNs.slice('swg-v1-historical-'.length), sourceNs.slice('swg-v1-source-'.length));

  // What the game folder's state says about an edition is not asked: the way the page was started decides, and a saved
  // choice of an earlier version changes neither the settings files nor the name of the store.
  for (const [started, ns, cfgs, args] of [['source', sourceNs, ['client.cfg'], ['--']], ['historical', histNs, ['client.cfg', 'historical.cfg'], ['--', '@historical.cfg']]]) {
    for (const saved of ['historical', 'extra', 'EXTRA', 'extra\n', 'external', ['extra'], { toString: () => 'extra' }, true, 1, undefined]) {
      const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: started });
      h.state.edition = saved;
      const cfg = await h.getJson('config.json'), status = await h.getJson('status.json');
      for (const { json } of [cfg, status]) assert.deepEqual([json.edition, json.profileNamespace, json.cfgs, json.args], [started, ns, cfgs, args], `${started} ${JSON.stringify(saved)}`);
      const get = async name => (await h.request('cfg/' + name, { headers: { 'X-SWG-Boot': cfg.json.bootId } })).status;
      assert.deepEqual([await get('ignored.cfg'), await get('custom.cfg'), await get('historical.cfg')], [404, 404, started === 'historical' ? 200 : 404]);
      assertNoHostLeakage(cfg, [ws.root, ws.appDir, ws.gameDir]);
      assertNoHostLeakage(status, [ws.root, ws.appDir, ws.gameDir]);
      h.state.ready = false;
      assert.deepEqual((await h.getJson('config.json')).json, { ready: false, edition: null, profileNamespace: null });
      assert.equal((await h.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': cfg.json.bootId } })).status, 409);
    }
  }

  // Parallel independent instances on the same folder remain isolated per edition.
  const hHist = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
  const hSource = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'source' });
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? hHist : hSource).getJson(i % 4 < 2 ? 'config.json' : 'status.json')),
  );
  for (let i = 0; i < results.length; i++) {
    const expected = i % 2 === 0 ? histNs : sourceNs;
    assert.equal(results[i].json.profileNamespace, expected);
    assert.equal(results[i].json.edition, i % 2 === 0 ? 'historical' : 'source');
  }
});

test('trailing slashes, redundant separators, spaces, and unicode directory names canonicalize identically', async t => {
  const ws = makeWorkspace(t);
  const specialNames = [
    'Star Wars Galaxies',
    '  leading-and-trailing  ',
    'café naïve résumé',
    '銀河戦記 EXTRA',
    'Звёздные Войны',
    '🚀 SWG #1?a=b&c=d %20',
  ];

  for (const name of specialNames) {
    const dir = join(ws.root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'client.cfg'), `; ${name}\n`);
    writeFileSync(join(dir, 'ignored.cfg'), '; nextgen\n');

    const variants = [
      dir,
      `${dir}/`,
      `${dir}///`,
      `${dir}/./`,
      join(ws.root, '.', name) + '/',
      join(ws.root, basename(ws.gameDir), '..', name) + '///',
      dir.replaceAll('/', '//'),
    ];

    for (const edition of ['historical', 'source']) {
      const expected = expectedNamespace(dir, edition);
      const h = makeHarness({ appDir: ws.appDir, folder: variants[0], edition });
      const firstBoot = (await h.getJson('config.json')).json;
      assert.equal(firstBoot.profileNamespace, expected);

      for (const variant of variants) {
        h.state.folder = variant;
        const cfg = await h.getJson('config.json');
        const status = await h.getJson('status.json');
        assert.equal(cfg.status, 200, `config 200 for ${JSON.stringify(variant)}`);
        assert.equal(status.status, 200, `status 200 for ${JSON.stringify(variant)}`);
        assert.equal(cfg.json.profileNamespace, expected, `config ns mismatch for ${JSON.stringify(variant)}`);
        assert.equal(status.json.profileNamespace, expected, `status ns mismatch for ${JSON.stringify(variant)}`);
        assertNoHostLeakage(cfg, [ws.root, ws.appDir, dir, name, variant]);
        assertNoHostLeakage(status, [ws.root, ws.appDir, dir, name, variant]);
      }

      // Config and generated historical.cfg serve cleanly from unicode/space/trailing-slash paths without leaking paths.
      h.state.folder = `${dir}///`;
      const active = (await h.getJson('config.json')).json;
      const clientCfg = await h.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': active.bootId } });
      assert.equal(clientCfg.status, 200);
      assert.equal(clientCfg.body, `; ${name}\n`);
      if (edition === 'historical') {
        const histCfg = await h.request('cfg/historical.cfg', { headers: { 'X-SWG-Boot': active.bootId } });
        assert.equal(histCfg.status, 200);
        assert.equal(histCfg.body, '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n');
        assertNoHostLeakage({ headers: histCfg.headers, raw: histCfg.body }, [ws.root, ws.appDir, dir, name]);
      }
    }
  }
});

test('backslash-containing directory names hash accurately and never leak raw path segments', async t => {
  const ws = makeWorkspace(t);
  const name = 'swg\\win\\style\\canary-f5168';
  const dir = join(ws.root, name);
  mkdirSync(dir);
  const h = makeHarness({ appDir: ws.appDir, folder: dir, edition: 'source' });
  const cfg = await h.getJson('config.json');
  const status = await h.getJson('status.json');
  const expected = expectedNamespace(dir, 'source');
  assert.equal(cfg.json.profileNamespace, expected);
  assert.equal(status.json.profileNamespace, expected);
  assertNoHostLeakage(cfg, [ws.root, ws.appDir, dir, name, 'canary-f5168'], { allowBackslash: false });
  assertNoHostLeakage(status, [ws.root, ws.appDir, dir, name, 'canary-f5168'], { allowBackslash: false });
});

test('zero host path leakage across error, unready, symlinked appDir, and mid-flight selection-change paths', async t => {
  const ws = makeWorkspace(t, { appDirName: 'secret-appdir-canary-f5168' });
  const appLink = join(ws.root, 'app-symlink-canary-f5168');
  symlinkSync(ws.appDir, appLink);
  const canaryGame = join(ws.root, 'secret-gamedir-canary-f5168');
  mkdirSync(canaryGame);
  writeFileSync(join(canaryGame, 'client.cfg'), '; ok\n');

  const needles = [
    ws.root,
    ws.appDir,
    appLink,
    canaryGame,
    'secret-appdir-canary-f5168',
    'app-symlink-canary-f5168',
    'secret-gamedir-canary-f5168',
  ];

  // Symlinked + trailing-slash appDir works cleanly and never leaks either path.
  const h = makeHarness({ appDir: `${appLink}/`, folder: `${canaryGame}/`, edition: 'historical' });
  for (const endpoint of ['config.json', 'status.json']) {
    const ok = await h.getJson(endpoint);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.profileNamespace, expectedNamespace(canaryGame, 'historical'));
    assertNoHostLeakage(ok, needles);
  }

  // Unready & malformed folder values never leak paths or emit stale profileNamespace.
  for (const badState of [
    { ready: false, folder: canaryGame, edition: 'source' },
    { ready: true, folder: '', edition: 'source' },
    { ready: true, folder: null, edition: 'source' },
    { ready: true, folder: 12345, edition: 'source' },
    { ready: true, folder: { path: canaryGame }, edition: 'source' },
    { ready: true, folder: [canaryGame], edition: 'source' },
  ]) {
    Object.assign(h.state, badState);
    const cfg = await h.getJson('config.json');
    const status = await h.getJson('status.json');
    assert.equal(cfg.status, 200);
    assert.equal(status.status, 200);
    assert.equal(cfg.json.ready, false);
    assert.equal(status.json.ready, false);
    assert.equal(cfg.json.profileNamespace, null);
    assert.equal(status.json.profileNamespace, null);
    assertNoHostLeakage(cfg, needles);
    assertNoHostLeakage(status, needles);
  }

  // Missing folder returns 409 without leaking paths.
  h.state.ready = true;
  h.state.folder = join(ws.root, 'missing-canary-f5168');
  for (const endpoint of ['config.json', 'status.json']) {
    const res = await h.getJson(endpoint);
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: 'selection' });
    assertNoHostLeakage(res, [...needles, 'missing-canary-f5168']);
  }

  // Origin (403), method (405), and unknown route (404) never leak paths.
  h.state.folder = canaryGame;
  for (const endpoint of ['config.json', 'status.json']) {
    const badOrigin = await h.getJson(endpoint, { headers: { origin: 'http://evil.example' } });
    assert.equal(badOrigin.status, 403);
    assertNoHostLeakage(badOrigin, needles);
    const badMethod = await h.getJson(endpoint, { method: 'POST' });
    assert.equal(badMethod.status, 405);
    assertNoHostLeakage(badMethod, needles);
  }
  const notFound = await h.getJson('does-not-exist.json');
  assert.equal(notFound.status, 404);
  assertNoHostLeakage(notFound, needles);

  // Mid-flight selection flip inside readLaunch() returns 409 on both endpoints without leaking paths.
  const otherGame = join(ws.root, 'other-canary-f5168');
  mkdirSync(otherGame);
  let calls = 0;
  const hRace = makeHarness({
    appDir: appLink,
    folder: canaryGame,
    edition: 'historical',
    statusFn: async () => {
      calls += 1;
      return calls % 2 === 1
        ? { ready: true, folder: canaryGame, edition: 'historical' }
        : { ready: true, folder: otherGame, edition: 'source' };
    },
  });
  for (const endpoint of ['config.json', 'status.json']) {
    calls = 0;
    const race = await hRace.getJson(endpoint);
    assert.equal(race.status, 409);
    assert.deepEqual(race.json, { error: 'selection' });
    assertNoHostLeakage(race, [...needles, otherGame, 'other-canary-f5168']);
  }

  // Read-only status.json never seeds or rotates bootId across folder/edition switches.
  const hReadOnly = makeHarness({ appDir: ws.appDir, folder: canaryGame, edition: 'historical' });
  const preStatus = await hReadOnly.getJson('status.json');
  assert.equal(preStatus.json.profileNamespace, expectedNamespace(canaryGame, 'historical'));
  assert.equal((await hReadOnly.request('cfg/client.cfg', { headers: { 'X-SWG-Boot': '0'.repeat(32) } })).status, 409);
  const committed = (await hReadOnly.getJson('config.json')).json;
  assert.equal(committed.profileNamespace, preStatus.json.profileNamespace);
  assert.match(committed.bootId, BOOT_ID_RE);
});
