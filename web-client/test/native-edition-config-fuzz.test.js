import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import {
  MAX_RANGE,
  NATIVE_ARGS,
  createNativeApp,
  CFG_NAMES,
  STOCK_CFG_NAMES,
  nativeHeaders,
} from '../lib/native-app.js';

// The fixed Historical gateway ignores mode hints in the saved folder state.
const MODE_HINTS = ['source', 'SOURCE', 'unknown', '', null, undefined];
const SOURCE_ONLY_CONFIGS = ['custom.cfg'];

const ARCHIVE_HEADER = { 'X-SWG-Archive': 'range-v1' };
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// Deterministic Mulberry32 PRNG (no non-deterministic random calls).
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function makePattern(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < length; i += 1) {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    buf[i] = (x + i * 31) & 0xff;
  }
  return buf;
}

function expectedNamespace(folder) {
  const canonical = realpathSync.native(folder);
  return `swg-v1-historical-${sha256(Buffer.from(canonical)).slice(0, 12)}`;
}

function collectForbiddenPaths(root, extras = []) {
  const out = new Set();
  for (const candidate of [root, realpathSync.native(root), tmpdir(), homedir(), process.cwd(), ...extras]) {
    if (typeof candidate === 'string' && candidate.length > 3) {
      out.add(candidate);
      out.add(candidate.replace(/\\/g, '/'));
    }
  }
  return [...out];
}

function assertNoHostPathLeak(text, label, forbidden) {
  for (const token of forbidden) {
    assert.equal(text.includes(token), false, `${label}: leaked host path fragment`);
  }
}

function assertIsolationHeaders(headers, port, label) {
  const expected = nativeHeaders(port);
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(headers.get(key.toLowerCase()), value, `${label}: header ${key}`);
  }
}

function makeArchives(seedBase) {
  const toc = makePattern(192, seedBase + 1);
  const tre = makePattern(MAX_RANGE + 4096, seedBase + 2);
  tre.writeUInt32LE(2048, 12);
  tre.writeUInt32LE(120, 20);
  tre.writeUInt32LE(40, 28);
  const sourceTre = makePattern(96, seedBase + 4);
  return { toc, tre, sourceTre };
}

function makePins(archives) {
  return [
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: archives.toc.length,
      head: archives.toc.length,
      sha256: sha256(archives.toc),
    },
    {
      name: 'data_00.tre',
      role: 'stock',
      priority: null,
      bytes: archives.tre.length,
      head: 36,
      sha256: sha256(archives.tre.subarray(0, 36)),
      indexHash: sha256(archives.tre.subarray(2048, 2048 + 160)),
    },
    {
      name: 'swgsource_3.0.tre',
      role: 'source',
      priority: null,
      bytes: archives.sourceTre.length,
      head: 36,
      sha256: sha256(archives.sourceTre.subarray(0, 36)),
    },
  ];
}

function writeArchives(dir, archives) {
  writeFileSync(join(dir, 'sku0_client.toc'), archives.toc);
  writeFileSync(join(dir, 'data_00.tre'), archives.tre);
  writeFileSync(join(dir, 'swgsource_3.0.tre'), archives.sourceTre);
}

function makeWorkspace(t, { withPins = true, withLoose = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-edcfg-fuzz-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const appDir = join(root, 'app');
  const folderA = join(root, 'install-a');
  const folderB = join(root, 'install-b');
  const folderC = join(root, 'install-c');
  const missingFolder = join(root, 'install-missing');
  mkdirSync(appDir);
  mkdirSync(folderA);
  mkdirSync(folderB);
  mkdirSync(folderC);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'hidden.txt'), 'never served');

  const archives = makeArchives(0x13572468);
  const pins = makePins(archives);
  if (withPins) {
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  }

  for (const dir of [folderA, folderB, folderC]) {
    writeArchives(dir, archives);
    writeFileSync(join(dir, 'rogue.cfg'), '[Evil]\nsecret=1\n');
    writeFileSync(join(dir, 'historical.cfg'), '; decoy-disk-historical\n');
  }

  // The first installation has all six standard configs and a custom file.
  writeFileSync(join(folderA, 'client.cfg'), '.include "login.cfg"\n[ClientGame]\nfolderTag=alpha\n');
  writeFileSync(join(folderA, 'login.cfg'), '[ClientGame]\nloginServerAddress0=127.0.0.1\n');
  writeFileSync(join(folderA, 'live.cfg'), '[SharedFile]\nmaxSearchPriority=0\n');
  writeFileSync(join(folderA, 'preload.cfg'), '[ClientGraphics]\npreloadFlag=1\n');
  writeFileSync(join(folderA, 'options.cfg'), '[ClientUserInterface]\noptA=1\n');
  writeFileSync(join(folderA, 'user.cfg'), '[ClientGame]\nuserA=1\n');
  writeFileSync(join(folderA, 'custom.cfg'), '[ClientGame]\ncustomOnly=alpha\n');

  writeFileSync(join(folderB, 'client.cfg'), '[ClientGame]\nfolderTag=beta\n');
  writeFileSync(join(folderB, 'options.cfg'), '[ClientUserInterface]\noptB=2\n');

  writeFileSync(join(folderC, 'client.cfg'), '[ClientGame]\nfolderTag=gamma\n');
  writeFileSync(join(folderC, 'custom.cfg'), '[ClientGame]\ncustomOnly=gamma\n');

  if (withLoose) {
    for (const dir of [folderA, folderB, folderC]) {
      writeFileSync(join(dir, 'defaultLights.iff'), makePattern(24, 901));
      writeFileSync(join(dir, 'other.iff'), makePattern(24, 902));
    }
  }

  const forbidden = collectForbiddenPaths(root, [appDir, folderA, folderB, folderC, missingFolder]);
  return { root, appDir, folderA, folderB, folderC, missingFolder, archives, pins, forbidden };
}

async function startGateway(t, { appDir, present = 'canvas', folder, edition = 'historical', ready = true }) {
  const state = { ready, folder, edition };
  const game = {
    status: async () => ({ ready: state.ready, folder: state.folder, edition: state.edition }),
    requireAssets: async () => ({ edition: state.edition }),
  };
  const native = present === undefined ? { appDir } : { appDir, present };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  const archive = (path, headers = {}) => get('/native/archive/' + path, { ...ARCHIVE_HEADER, ...headers });
  const setEditionApi = next =>
    fetch(origin + '/api/game-files', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'edition', edition: next }),
    });
  return {
    state,
    port,
    origin,
    get,
    archive,
    setEditionApi,
  };
}

function listAllManifestIds(manifest) {
  return manifest.files.map(row => row.id);
}

test('the launcher reads six standard configurations and one optional source file', () => {
  const standard = ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg'];
  assert.deepEqual(STOCK_CFG_NAMES, standard);
  assert.deepEqual(CFG_NAMES, [...standard, 'custom.cfg']);
});

test('deterministic 160-step sequential edition/folder/cfg fuzz loop (present=canvas)', async t => {
  const ws = makeWorkspace(t, { withPins: true, withLoose: true });
  const folders = [
    { key: 'a', path: ws.folderA, tag: 'alpha' },
    { key: 'b', path: ws.folderB, tag: 'beta' },
    { key: 'c', path: ws.folderC, tag: 'gamma' },
  ];
  const gw = await startGateway(t, {
    appDir: ws.appDir,
    present: 'canvas',
    folder: ws.folderA,
    edition: 'historical',
    ready: true,
  });
  const rng = createRng(0xf5272001);

  let prevKey = null;
  let prevBootId = null;
  let prevArchiveIds = [];
  const everSeenIds = new Set();
  let histChecks = 0;
  let hintChecks = 0, refusedFlips = 0;
  let unreadyChecks = 0;

  for (let step = 0; step < 160; step += 1) {
    const op = pick(rng, [
      'flip-api',
      'flip-direct',
      'switch-folder',
      'flip-and-folder',
      'toggle-ready',
      'weird-edition',
      'mutate-cfg',
    ]);

    if (op === 'flip-api') {
      const before = gw.state.edition;
      const r = await gw.setEditionApi(rng() < 0.5 ? 'historical' : 'source');
      assert.equal(r.status, 400, `step ${step}: /api/game-files has no such action`);
      assert.deepEqual(await r.json(), { error: 'invalid' });
      assert.equal(gw.state.edition, before);
      refusedFlips += 1;
    } else if (op === 'flip-direct') {
      gw.state.edition = gw.state.edition === 'source' ? 'historical' : 'source';
    } else if (op === 'switch-folder') {
      gw.state.folder = pick(rng, folders).path;
      gw.state.ready = true;
    } else if (op === 'flip-and-folder') {
      gw.state.folder = pick(rng, folders).path;
      gw.state.edition = pick(rng, ['historical', 'source']);
      gw.state.ready = true;
    } else if (op === 'toggle-ready') {
      gw.state.ready = !gw.state.ready;
    } else if (op === 'weird-edition') {
      gw.state.edition = pick(rng, MODE_HINTS);
      gw.state.ready = true;
    } else if (op === 'mutate-cfg') {
      const target = pick(rng, folders);
      const action = pick(rng, ['remove-custom', 'update-client', 'update-custom', 'update-options']);
      if (action === 'remove-custom') {
        rmSync(join(target.path, 'custom.cfg'), { force: true });
      } else if (action === 'update-client') {
        writeFileSync(join(target.path, 'client.cfg'), '[ClientGame]\nfolderTag=' + target.tag + '\nstep=' + step + '\n');
      } else if (action === 'update-custom') {
        writeFileSync(join(target.path, 'custom.cfg'), '[ClientGame]\ncustomOnly=' + target.tag + '-' + step + '\n');
      } else {
        writeFileSync(join(target.path, 'options.cfg'), '[ClientGame]\nsetting=' + step + '\n');
      }
    }

    const cfgRes = await gw.get('/native/config.json');
    assert.equal(cfgRes.status, 200, `step ${step}: config.json status`);
    assertIsolationHeaders(cfgRes.headers, gw.port, `step ${step}: config.json`);
    const cfgRaw = await cfgRes.text();
    assertNoHostPathLeak(cfgRaw, `step ${step}: config.json`, ws.forbidden);
    const cfg = JSON.parse(cfgRaw);

    const statusRes = await gw.get('/native/status.json');
    assert.equal(statusRes.status, 200, `step ${step}: status.json status`);
    assertIsolationHeaders(statusRes.headers, gw.port, `step ${step}: status.json`);
    const statusRaw = await statusRes.text();
    assertNoHostPathLeak(statusRaw, `step ${step}: status.json`, ws.forbidden);
    const status = JSON.parse(statusRaw);

    if (!gw.state.ready) {
      unreadyChecks += 1;
      assert.deepEqual(cfg, { ready: false, edition: null, profileNamespace: null });
      assert.equal(status.ready, false);
      assert.equal(status.present, 'canvas');
      assert.equal(status.profileNamespace, null);
      const staleCfg = await gw.get('/native/cfg/client.cfg', prevBootId ? { 'X-SWG-Boot': prevBootId } : {});
      assert.equal(staleCfg.status, 409);
      assertNoHostPathLeak(await staleCfg.text(), `step ${step}: unready cfg`, ws.forbidden);
      const staleMan = await gw.archive('manifest');
      assert.equal(staleMan.status, 409);
      assert.deepEqual(await staleMan.json(), { error: 'gameFiles' });
      if (prevArchiveIds.length) {
        const oldIdRes = await gw.archive(prevArchiveIds[0], { Range: 'bytes=0-1' });
        assert.equal(oldIdRes.status, 409);
      }
      prevKey = null;
      prevBootId = null;
      prevArchiveIds = [];
      continue;
    }

    const curKey = gw.state.folder;
    if (gw.state.edition !== 'historical') hintChecks += 1;
    const switched = prevKey !== null && prevKey !== curKey;

    assert.equal(cfg.ready, true);
    assert.equal(cfg.edition, 'historical');
    assert.equal(cfg.present, 'canvas');
    assert.equal(status.present, 'canvas');
    assert.equal(status.edition, 'historical');
    assert.deepEqual(status.cfgs, cfg.cfgs);
    assert.deepEqual(status.args, cfg.args);
    assert.equal(cfg.profileNamespace, expectedNamespace(gw.state.folder));
    assert.equal(status.profileNamespace, cfg.profileNamespace);
    assert.match(cfg.bootId, /^[0-9a-f]{32}$/);
    assert.equal(cfg.cfgs.includes('rogue.cfg'), false);

    if (switched) {
      assert.notEqual(cfg.bootId, prevBootId, `step ${step}: bootId must rotate on switch`);
      const staleCfgRes = await gw.get('/native/cfg/client.cfg', { 'X-SWG-Boot': prevBootId });
      assert.equal(staleCfgRes.status, 409, `step ${step}: stale bootId cfg must return 409`);
      assert.deepEqual(await staleCfgRes.json(), { error: 'selection' });

      const staleManRes = await gw.archive('manifest', { 'X-SWG-Boot': prevBootId });
      assert.equal(staleManRes.status, 409, `step ${step}: stale bootId manifest must return 409`);

      // R2-FILES-08: retired catalog archive ids stay valid (206) while their files are unchanged.
      for (const oldId of prevArchiveIds.slice(0, 3)) {
        const retiredRes = await gw.archive(oldId, { Range: 'bytes=0-1' });
        assert.equal(retiredRes.status, 206, `step ${step}: retired archive id must return 206`);
      }
    }

    // Check archive manifest and strict ID uniqueness across switches.
    const manRes = await gw.archive('manifest', { 'X-SWG-Boot': cfg.bootId });
    assert.equal(manRes.status, 200, `step ${step}: manifest 200`);
    assertIsolationHeaders(manRes.headers, gw.port, `step ${step}: manifest`);
    const manRaw = await manRes.text();
    assertNoHostPathLeak(manRaw, `step ${step}: manifest`, ws.forbidden);
    const man = JSON.parse(manRaw);
    assert.equal(man.edition, 'historical');

    const curIds = listAllManifestIds(man);
    assert.equal(new Set(curIds).size, curIds.length, `step ${step}: duplicate ids within manifest`);
    if (switched || prevKey === null) {
      for (const id of curIds) {
        assert.match(id, /^[0-9a-f]{32}$/);
        if (switched) {
          assert.equal(everSeenIds.has(id), false, `step ${step}: archive id reused across switch`);
        }
        everSeenIds.add(id);
      }
    }

    // Non-allowlisted cfg is always 404.
    const rogueRes = await gw.get('/native/cfg/rogue.cfg', { 'X-SWG-Boot': cfg.bootId });
    assert.equal(rogueRes.status, 404);

    histChecks += 1;
    for (const added of SOURCE_ONLY_CONFIGS) {
      assert.equal(cfg.cfgs.includes(added), false, `step ${step}: historical leaked ${added} in cfgs`);
      assert.equal(cfg.args.includes(`@${added}`), false, `step ${step}: historical leaked @${added} in args`);
      const r = await gw.get(`/native/cfg/${added}`, { 'X-SWG-Boot': cfg.bootId });
      assert.equal(r.status, 404, `step ${step}: historical must 404 on ${added}`);
    }
    assert.equal(man.files.some(row => row.name === 'swgsource_3.0.tre'), false);
    assert.equal(man.playerFiles, undefined, `step ${step}: historical must omit loose entries`);
    const histRes = await gw.get('/native/cfg/historical.cfg', { 'X-SWG-Boot': cfg.bootId });
    assert.equal(histRes.status, 200);
    const histText = await histRes.text();
    assert.equal(histText.includes('decoy-disk-historical'), false);
    assert.equal(histText.includes('customOnly'), false);
    assertNoHostPathLeak(histText, `step ${step}: historical.cfg`, ws.forbidden);

    // Read a deterministic byte slice from one archive entry.
    const sampleEntry = pick(rng, man.files);
    const endByte = Math.min(sampleEntry.bytes - 1, randInt(rng, 0, 63));
    const sliceRes = await gw.archive(sampleEntry.id, { Range: `bytes=0-${endByte}` });
    assert.equal(sliceRes.status, 206, `step ${step}: archive slice 206`);
    const sliceBuf = Buffer.from(await sliceRes.arrayBuffer());
    assert.equal(sliceBuf.length, endByte + 1);

    prevKey = curKey;
    prevBootId = cfg.bootId;
    prevArchiveIds = curIds;
  }

  assert.ok(histChecks >= 30, `expected >=30 historical checks, got ${histChecks}`);
  assert.ok(hintChecks >= 30, `expected >=30 checks with another saved edition, got ${hintChecks}`);
  assert.ok(unreadyChecks >= 5, `expected >=5 unready checks, got ${unreadyChecks}`);
  assert.ok(refusedFlips >= 5, 'expected /api/game-files edition flips to be exercised');
});

test('present=draw validation, 120-step fuzz with missing folder, 403 archive gate, and 503 noCatalog', async t => {
  const wsWithPins = makeWorkspace(t, { withPins: true, withLoose: false });
  const wsNoPins = makeWorkspace(t, { withPins: false, withLoose: false });

  // Invalid SWG_NATIVE_PRESENT values throw cleanly.
  for (const badPresent of ['webgl', 'DRAW', 'Canvas', '', null, 123, {}]) {
    assert.throws(
      () => createNativeApp({ appDir: wsWithPins.appDir, game: { status: async () => ({}) }, present: badPresent }),
      /SWG_NATIVE_PRESENT/,
      `expected rejection for present=${String(badPresent)}`,
    );
  }

  const gwPins = await startGateway(t, {
    appDir: wsWithPins.appDir,
    present: 'draw',
    folder: wsWithPins.folderA,
    edition: 'source',
    ready: true,
  });
  const gwNoPins = await startGateway(t, {
    appDir: wsNoPins.appDir,
    present: 'draw',
    folder: wsNoPins.folderA,
    edition: 'historical',
    ready: true,
  });
  const rng = createRng(0xf5272002);

  for (let step = 0; step < 120; step += 1) {
    const edition = pick(rng, ['historical', 'source']);
    const folderChoice = pick(rng, ['a', 'b', 'missing']);
    const ready = rng() > 0.15;
    const folder = folderChoice === 'a'
      ? wsWithPins.folderA
      : folderChoice === 'b'
        ? wsWithPins.folderB
        : wsWithPins.missingFolder;

    gwPins.state.edition = edition;
    gwPins.state.folder = folder;
    gwPins.state.ready = ready;

    const noPinFolder = folderChoice === 'a'
      ? wsNoPins.folderA
      : folderChoice === 'b'
        ? wsNoPins.folderB
        : wsNoPins.missingFolder;
    gwNoPins.state.edition = edition;
    gwNoPins.state.folder = noPinFolder;
    gwNoPins.state.ready = ready;

    // Missing or invalid X-SWG-Archive header yields clean 403.
    const badArchHdr = pick(rng, [{}, { 'X-SWG-Archive': 'range-v0' }, { 'X-SWG-Archive': 'RANGE-V1' }, { 'X-SWG-Archive': '' }]);
    const denied = await gwPins.get('/native/archive/manifest', badArchHdr);
    assert.equal(denied.status, 403, `step ${step}: missing/wrong X-SWG-Archive must 403`);
    assertIsolationHeaders(denied.headers, gwPins.port, `step ${step}: archive 403`);

    const cfgRes = await gwPins.get('/native/config.json');
    const manRes = await gwPins.archive('manifest');
    const cfgRaw = await cfgRes.text();
    const manRaw = await manRes.text();
    assertNoHostPathLeak(cfgRaw, `step ${step}: draw config`, wsWithPins.forbidden);
    assertNoHostPathLeak(manRaw, `step ${step}: draw manifest`, wsWithPins.forbidden);

    if (!ready) {
      assert.equal(cfgRes.status, 200);
      assert.equal(JSON.parse(cfgRaw).ready, false);
      assert.equal(manRes.status, 409);
      assert.deepEqual(JSON.parse(manRaw), { error: 'gameFiles' });
    } else if (folderChoice === 'missing') {
      assert.equal(cfgRes.status, 409);
      assert.deepEqual(JSON.parse(cfgRaw), { error: 'selection' });
      assert.equal(manRes.status, 409);
      { const { missing, ...rest } = JSON.parse(manRaw); assert.deepEqual(rest, { error: 'archives' }); assert.ok(missing === undefined || missing.every(n => /^[\w.-]+\.(tre|toc)$/.test(n))); }
    } else {
      assert.equal(cfgRes.status, 200);
      const cfg = JSON.parse(cfgRaw);
      assert.equal(cfg.present, 'draw');
      assert.equal(cfg.edition, 'historical');
      assert.equal(manRes.status, 200);
      assert.equal(JSON.parse(manRaw).edition, 'historical');
    }

    // noCatalog gateway checks: 503 when ready + valid folder, 409 when unready/missing.
    const npMan = await gwNoPins.archive('manifest');
    const npManRaw = await npMan.text();
    assertNoHostPathLeak(npManRaw, `step ${step}: noCatalog manifest`, wsNoPins.forbidden);
    if (!ready) {
      assert.equal(npMan.status, 409);
      assert.deepEqual(JSON.parse(npManRaw), { error: 'gameFiles' });
    } else {
      assert.equal(npMan.status, 503, `step ${step}: noCatalog must return 503`);
      assert.deepEqual(JSON.parse(npManRaw), { error: 'noCatalog' });
    }

    if (step % 4 === 0) {
      const npStatus = await gwNoPins.get('/native/status.json');
      const npStatusRaw = await npStatus.text();
      assertNoHostPathLeak(npStatusRaw, `step ${step}: noCatalog status`, wsNoPins.forbidden);
      if (ready && folderChoice === 'missing') {
        assert.equal(npStatus.status, 409);
        assert.deepEqual(JSON.parse(npStatusRaw), { error: 'selection' });
      } else {
        assert.equal(npStatus.status, 200);
        const parsed = JSON.parse(npStatusRaw);
        assert.equal(parsed.present, 'draw');
        assert.equal(parsed.archivesConfigured, false);
        if (ready) assert.deepEqual(parsed.args, NATIVE_ARGS);
      }
    }
  }
});

test('Historical manifests are independent of loose files and retain validated archive pins', async t => {
  const ws = makeWorkspace(t, { withPins: true, withLoose: true });
  const gw = await startGateway(t, {
    appDir: ws.appDir,
    present: 'draw',
    folder: ws.folderA,
    edition: 'source',
    ready: true,
  });

  const first = await gw.archive('manifest');
  assert.equal(first.status, 200);
  const firstText = await first.text();
  const firstNames = JSON.parse(firstText).files.map(row => row.name);
  assert.deepEqual(firstNames, ['sku0_client.toc', 'data_00.tre']);
  for (const size of [0, 23, 24, 25, 512]) {
    writeFileSync(join(ws.folderA, 'defaultLights.iff'), makePattern(size, size + 1));
    const fresh = await startGateway(t, { appDir: ws.appDir, present: 'draw', folder: ws.folderA, edition: 'source' });
    for (const server of [gw, fresh]) {
      const res = await server.archive('manifest');
      assert.equal(res.status, 200);
      const list = await res.json();
      assert.equal(list.edition, 'historical');
      assert.equal(list.playerFiles, undefined);
      assert.deepEqual(list.files.map(row => row.name), firstNames);
    }
  }

  // Tampering indices.json at runtime does NOT crash or alter the already-started gateway.
  const indicesPath = join(ws.appDir, 'indices.json');
  const badIndicesVectors = [
    '{corrupt',
    '[]',
    JSON.stringify([{ name: '../evil.tre', role: 'stock', priority: 0, bytes: 64, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'dup.tre', role: 'stock', priority: 0, bytes: 64, head: 36, sha256: '0'.repeat(64) },
      { name: 'dup.tre', role: 'stock', priority: 1, bytes: 64, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'bad_role.tre', role: 'beta', priority: 0, bytes: 64, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'bad_prio.tre', role: 'stock', priority: 100, bytes: 64, head: 36, sha256: '0'.repeat(64) }]),
    JSON.stringify([{ name: 'bad_idx.tre', role: 'stock', priority: 0, bytes: 64, head: 36, sha256: '0'.repeat(64), indexHash: 'xyz' }]),
  ];
  for (const bad of badIndicesVectors) {
    writeFileSync(indicesPath, bad);
    // Already-running gateway keeps its startup-pinned catalog.
    assert.equal((await gw.archive('manifest')).status, 200);
    // Fresh gateway startup MUST reject tampered indices.json cleanly.
    assert.throws(
      () => createNativeApp({ appDir: ws.appDir, game: { status: async () => ({}) } }),
      /indices\.json is invalid/,
    );
  }

  // Symlinked indices.json rejected on fresh startup.
  const extPins = join(ws.root, 'ext-indices.json');
  writeFileSync(extPins, JSON.stringify(ws.pins));
  rmSync(indicesPath, { force: true });
  symlinkSync(extPins, indicesPath);
  assert.throws(
    () => createNativeApp({ appDir: ws.appDir, game: { status: async () => ({}) } }),
    /indices\.json is invalid/,
  );
});

test('concurrent mid-switch HTTP stress across 60 deterministic waves', async t => {
  const ws = makeWorkspace(t, { withPins: true, withLoose: true });
  const gw = await startGateway(t, {
    appDir: ws.appDir,
    present: 'canvas',
    folder: ws.folderA,
    edition: 'historical',
    ready: true,
  });
  const rng = createRng(0xf5272004);
  const folders = [ws.folderA, ws.folderB, ws.folderC];
  const allowedStatuses = new Set([200, 206, 400, 403, 404, 409, 416]);

  let lastBootId = '0'.repeat(32);
  let lastIds = ['1'.repeat(32)];

  for (let wave = 0; wave < 60; wave += 1) {
    const targetEdition = wave % 2 === 0 ? 'source' : 'historical';
    const targetFolder = pick(rng, folders);
    const prevBoot = lastBootId;
    const prevId = pick(rng, lastIds);

    const tasks = [];
    // Mix concurrent reads, stale tokens, archive slices, and an edition/folder flip mid-wave.
    for (let i = 0; i < 6; i += 1) {
      tasks.push(gw.get('/native/config.json').then(res => ({ kind: 'native', res })));
      tasks.push(gw.get('/native/status.json').then(res => ({ kind: 'native', res })));
      tasks.push(gw.archive('manifest').then(res => ({ kind: 'native', res })));
      tasks.push(gw.archive('manifest', { 'X-SWG-Boot': prevBoot }).then(res => ({ kind: 'native', res })));
      tasks.push(gw.get('/native/cfg/client.cfg', { 'X-SWG-Boot': prevBoot }).then(res => ({ kind: 'native', res })));
      tasks.push(gw.get('/native/cfg/custom.cfg', { 'X-SWG-Boot': prevBoot }).then(res => ({ kind: 'native', res })));
      tasks.push(gw.get('/native/cfg/historical.cfg', { 'X-SWG-Boot': prevBoot }).then(res => ({ kind: 'native', res })));
      tasks.push(gw.archive(prevId, { Range: 'bytes=0-15' }).then(res => ({ kind: 'native', res })));
      if (i === 2) {
        tasks.push(
          Promise.resolve().then(async () => {
            gw.state.folder = targetFolder;
            gw.state.edition = targetEdition;
            const res = await gw.setEditionApi(targetEdition);
            return { kind: 'api', res };
          }),
        );
      }
    }

    const responses = await Promise.all(tasks);
    for (const { kind, res } of responses) {
      assert.equal(allowedStatuses.has(res.status), true, `wave ${wave}: unexpected status ${res.status}`);
      const contentType = res.headers.get('content-type') ?? '';
      const raw = contentType.includes('octet-stream')
        ? Buffer.from(await res.arrayBuffer()).toString('latin1')
        : await res.text();
      if (kind === 'native') {
        assertNoHostPathLeak(raw, `wave ${wave}: concurrent /native response`, ws.forbidden);
      }

      // Verify internal consistency of every 200 JSON payload.
      if (res.status === 200 && contentType.includes('application/json') && raw.startsWith('{')) {
        const obj = JSON.parse(raw);
        if (Array.isArray(obj.cfgs)) {
          for (const added of SOURCE_ONLY_CONFIGS) {
            assert.equal(obj.cfgs.includes(added), false, `wave ${wave}: historical cfgs leaked ${added}`);
            assert.equal(obj.args.includes(`@${added}`), false, `wave ${wave}: historical args leaked @${added}`);
          }
          assert.match(obj.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
        }
        if (Array.isArray(obj.files)) {
          assert.equal(obj.playerFiles, undefined, `wave ${wave}: historical manifest leaked loose`);
          assert.equal(obj.files.some(row => row.name === 'swgsource_3.0.tre'), false);
        }
        if (obj.ready === true && obj.bootId) {
          assert.equal(obj.present, 'canvas');
        }
      }
    }

    // Settled post-wave verification: config/status/manifest agree cleanly.
    const settledCfg = await (await gw.get('/native/config.json')).json();
    const settledMan = await (await gw.archive('manifest', { 'X-SWG-Boot': settledCfg.bootId })).json();
    assert.equal(settledCfg.edition, 'historical');
    assert.equal(settledMan.edition, 'historical');
    assert.equal(settledCfg.profileNamespace, expectedNamespace(targetFolder));
    assert.equal(settledMan.playerFiles, undefined);
    assert.equal(settledMan.files.some(row => row.name === 'swgsource_3.0.tre'), false);

    lastBootId = settledCfg.bootId;
    lastIds = listAllManifestIds(settledMan);
  }
});

test(
  'concurrent currentCatalog() race must not serve the list of one folder for another',
  async t => {
    const ws = makeWorkspace(t, { withPins: true, withLoose: true });
    const resolvers = [];
    const route = createNativeApp({
      appDir: ws.appDir,
      present: 'canvas',
      game: { status: () => new Promise(resolve => resolvers.push(resolve)) },
    });

    const invoke = (url, headers = {}) => {
      const lower = { host: '127.0.0.1:41002', 'x-swg-archive': 'range-v1', ...headers };
      const out = { status: 0, body: '' };
      const req = {
        url,
        method: 'GET',
        headers: lower,
        socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41002 },
      };
      const res = {
        writeHead(status) {
          out.status = status;
        },
        end(chunk = '') {
          out.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        },
      };
      return route(req, res).then(() => out);
    };

    // p1 enters currentCatalog() and resolves folder A; p2 enters and switches to folder B
    // in the same microtask turn, clearing catalog before p1 resumes to write the shared catalog.
    const p1 = invoke('/native/archive/manifest');
    const p2 = invoke('/native/archive/00000000000000000000000000000000');
    resolvers[0]({ ready: true, folder: ws.folderA, edition: 'source' });
    resolvers[1]({ ready: true, folder: ws.folderB, edition: 'historical' });
    const [r1] = await Promise.all([p1, p2]);
    assert.equal(r1.status, 409);
    assert.deepEqual(JSON.parse(r1.body), { error: 'selection' });

    // A subsequent historical manifest request (with a valid bootId)
    // must receive the list of folder B, never the one of folder A.
    let autoMode = true;
    let settledState = { ready: true, folder: ws.folderB, edition: 'historical' };
    let cursor = resolvers.length;
    const pump = async promise => {
      let done = false;
      let result;
      promise.then(r => { result = r; done = true; });
      while (!done) {
        while (resolvers.length > cursor) {
          const fn = resolvers[cursor++];
          if (autoMode) fn(settledState);
        }
        await new Promise(r => setImmediate(r));
      }
      return result;
    };
    const histCfg = JSON.parse((await pump(invoke('/native/config.json'))).body);
    assert.equal(histCfg.edition, 'historical');

    const r3 = await pump(invoke('/native/archive/manifest', { 'x-swg-boot': histCfg.bootId }));
    assert.equal(r3.status, 200);
    const man3 = JSON.parse(r3.body);
    assert.equal(man3.edition, 'historical');
    assert.equal(man3.playerFiles, undefined);
    assert.equal(man3.files.some(row => row.name === 'swgsource_3.0.tre'), false);

    // And back, with another saved edition at the same time.
    autoMode = false;
    const rFldIdx = resolvers.length;
    const p7 = invoke('/native/archive/manifest');
    const p8 = invoke('/native/archive/00000000000000000000000000000000');
    resolvers[rFldIdx]({ ready: true, folder: ws.folderB, edition: 'historical' });
    resolvers[rFldIdx + 1]({ ready: true, folder: ws.folderA, edition: 'source' });
    const [r7] = await Promise.all([p7, p8]);
    assert.equal(r7.status, 409);
    assert.deepEqual(JSON.parse(r7.body), { error: 'selection' });

    autoMode = true;
    settledState = { ready: true, folder: ws.folderA, edition: 'source' };
    cursor = resolvers.length;
    const fldCfg = JSON.parse((await pump(invoke('/native/config.json'))).body);
    assert.equal(fldCfg.profileNamespace, expectedNamespace(ws.folderA));
    const r9 = await pump(invoke('/native/archive/manifest', { 'x-swg-boot': fldCfg.bootId }));
    assert.equal(r9.status, 200);
    const man9 = JSON.parse(r9.body);
    assert.equal(man9.edition, 'historical');
    const idsA = new Set(listAllManifestIds(man3));
    assert.equal(listAllManifestIds(man9).some(id => idsA.has(id)), false);
  },
);
