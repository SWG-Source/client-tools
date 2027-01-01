import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gateway } from '../server.js';
import {
  buildCatalog,
  createNativeApp,
  hasDuplicateHeader,
  hasDuplicateHost,
  readConfinedFile,
} from '../lib/native-app.js';
import { nativeCoverage } from '../lib/native-coverage.js';

const sha = buf => createHash('sha256').update(buf).digest('hex');

function makeMemory64Wasm() {
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  const item = [3, ...Buffer.from('env'), 6, ...Buffer.from('memory'), 2, 7, 1, 8];
  const section = [2, item.length + 1, 1, ...item];
  return Uint8Array.from([...header, ...section]);
}

function makeFixture(t, { withPins = true, memory64 = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-w10-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(
    join(appDir, 'SwgClient.wasm'),
    memory64 ? makeMemory64Wasm() : Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
  );

  const archive = 'data_000.tre';
  const names = Buffer.from('texture/surface.dds\0');
  const toc = Buffer.alloc(36 + archive.length + 1 + 24 + names.length);
  const at = 36 + archive.length + 1;
  toc.write(' COT1000');
  toc.writeUInt32LE(1, 12);
  toc.writeUInt32LE(at - 36, 32);
  toc.write(archive, 36);
  toc.writeUInt32LE(36, at + 12);
  toc.writeUInt32LE(40, at + 16);
  names.copy(toc, at + 24);
  const tre = Buffer.alloc(76);
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, archive), tre);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=60\n');
  writeFileSync(join(gameDir, 'custom.cfg'), '[ClientGraphics]\nscreenWidth=1280\n');
  writeFileSync(join(gameDir, 'unlisted.cfg'), '[ClientGraphics]\nscreenHeight=720\n');

  const pins = [
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: toc.length,
      head: toc.length,
      sha256: sha(toc),
    },
    {
      name: archive,
      role: 'stock',
      priority: null,
      bytes: tre.length,
      head: 36,
      sha256: sha(tre.subarray(0, 36)),
    },
  ];
  if (withPins) {
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  }
  return { root, appDir, gameDir, toc, pins };
}

function rawHttp(port, path, { method = 'GET', headers = [] } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, setHost: false, headers },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function startServer(t, { appDir, gameDir, edition = 'historical', ready = true, coverage, artworkUrl, artworkFetch } = {}) {
  const state = { ready, folder: gameDir, edition };
  let statusCalls = 0;
  const game = {
    requireAssets: async () => ({ edition: state.edition }),
    status: async () => { statusCalls++; return state; },
  };
  const server = gateway(
    { host: '127.0.0.1', port: 41002 },
    game,
    { native: { appDir, coverage, artworkUrl, artworkFetch } },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  return {
    state,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    getStatusCalls: () => statusCalls,
    resetStatusCalls: () => { statusCalls = 0; },
  };
}

function makeMockReqRes({ url, port = 8787, headers = {}, rawHeaders, method = 'GET', destroyed = false } = {}) {
  let writeHeadCalls = 0;
  let endCalls = 0;
  let status = null;
  let resHeaders = {};
  const chunks = [];
  const res = new EventEmitter();
  res.destroyed = destroyed;
  res.headersSent = false;
  res.writableEnded = false;
  res.writeHead = (code, h = {}) => {
    writeHeadCalls++;
    status = code;
    res.headersSent = true;
    resHeaders = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
  };
  res.end = data => {
    endCalls++;
    res.writableEnded = true;
    if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
    res.emit('finish');
  };
  res.destroy = () => { res.destroyed = true; };
  const req = {
    url,
    method,
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: port },
    headers: { host: `127.0.0.1:${port}`, ...headers },
    rawHeaders: rawHeaders ?? ['Host', `127.0.0.1:${port}`],
    complete: true,
  };
  return {
    req,
    res,
    get writeHeadCalls() { return writeHeadCalls; },
    get endCalls() { return endCalls; },
    get status() { return status; },
    get resHeaders() { return resHeaders; },
    get body() { return Buffer.concat(chunks); },
  };
}

test('W10/1: hasDuplicateHeader detects duplicates case-insensitively while preserving hasDuplicateHost', async t => {
  assert.equal(hasDuplicateHeader({ rawHeaders: ['X-SWG-Boot', 'a', 'x-swg-boot', 'b'] }, 'x-swg-boot'), true);
  assert.equal(hasDuplicateHeader({ rawHeaders: ['X-SWG-Boot', 'a'] }, 'x-swg-boot'), false);
  assert.equal(hasDuplicateHeader({ rawHeaders: ['Range', 'bytes=0-1', 'RANGE', 'bytes=2-3'] }, 'range'), true);
  assert.equal(hasDuplicateHeader({ rawHeaders: null }, 'range'), false);
  assert.equal(hasDuplicateHeader({ rawHeaders: ['Host', 'a', 'Host', 'b'] }, null), false);
  assert.equal(hasDuplicateHost({ rawHeaders: ['Host', 'a', 'host', 'b'] }), true);
  assert.equal(hasDuplicateHost({ rawHeaders: ['Host', 'a'] }), false);

  const f = makeFixture(t);
  const { port, host } = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });

  const dupCases = [
    ['/native/config.json', ['Host', host, 'X-SWG-Boot', 'a'.repeat(32), 'x-swg-boot', 'b'.repeat(32)]],
    ['/native/cfg/client.cfg', ['Host', host, 'X-SWG-Boot', 'a'.repeat(32), 'X-SWG-Boot', 'a'.repeat(32)]],
    ['/native/archive/manifest', ['Host', host, 'X-SWG-Archive', 'range-v1', 'x-swg-archive', 'range-v1']],
    ['/native/cfg/client.cfg', ['Host', host, 'Range', 'bytes=0-1', 'range', 'bytes=2-3']],
    ['/native/archive/manifest', ['Host', host, 'X-SWG-Archive', 'range-v1', 'Range', 'bytes=0-1', 'RANGE', 'bytes=0-2']],
  ];
  for (const [path, headers] of dupCases) {
    const res = await rawHttp(port, path, { headers });
    assert.equal(res.status, 400, `${path} should reject duplicate header with 400`);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'invalid' });
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  }

  // Precedence: 403 origin and 405 method still beat duplicate-header 400.
  const crossSiteDup = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'Sec-Fetch-Site', 'cross-site', 'X-SWG-Boot', 'a', 'X-SWG-Boot', 'b'],
  });
  assert.equal(crossSiteDup.status, 403);
  const postDup = await rawHttp(port, '/native/config.json', {
    method: 'POST',
    headers: ['Host', host, 'X-SWG-Boot', 'a', 'X-SWG-Boot', 'b'],
  });
  assert.equal(postDup.status, 405);
});

test('W10/2: archive manifest checks x-swg-boot before calling currentCatalog()', async t => {
  const f = makeFixture(t, { withPins: false });
  const { port, host, getStatusCalls, resetStatusCalls } = await startServer(t, {
    appDir: f.appDir,
    gameDir: f.gameDir,
  });

  // Without indices.json, reaching currentCatalog() would return JSON 503 { error: 'noCatalog' }.
  // With a bogus x-swg-boot, manifest MUST return binary 409 BEFORE calling currentCatalog().
  resetStatusCalls();
  const early = await rawHttp(port, '/native/archive/manifest', {
    headers: ['Host', host, 'X-SWG-Archive', 'range-v1', 'X-SWG-Boot', 'f'.repeat(32)],
  });
  assert.equal(early.status, 409);
  assert.equal(early.headers['content-type'], 'application/octet-stream');
  assert.equal(early.body.length, 0);
  assert.equal(getStatusCalls(), 0, 'currentCatalog() must not be called on mismatched x-swg-boot');

  // Unheadered manifest still reaches currentCatalog() and returns 503 noCatalog.
  const unheadered = await rawHttp(port, '/native/archive/manifest', {
    headers: ['Host', host, 'X-SWG-Archive', 'range-v1'],
  });
  assert.equal(unheadered.status, 503);
  assert.deepEqual(JSON.parse(unheadered.body.toString('utf8')), { error: 'noCatalog' });
  assert.ok(getStatusCalls() >= 1);
});

test('W10/2b: archive manifest rechecks bootId after currentCatalog()', async t => {
  const f = makeFixture(t, { withPins: true, memory64: true });
  const other = f.gameDir + '-other';
  cpSync(f.gameDir, other, { recursive: true });
  t.after(() => rmSync(other, { recursive: true, force: true }));
  let left = Infinity;
  // The player chooses another folder while the catalog is made.
  const route = createNativeApp({ appDir: f.appDir, game: { status: async () => ({ ready: true, folder: left-- > 0 ? f.gameDir : other }) } });
  t.after(() => route.close?.());

  const cfg = makeMockReqRes({ url: '/native/config.json' });
  await route(cfg.req, cfg.res);
  assert.equal(cfg.status, 200);
  const { bootId, memory64 } = JSON.parse(cfg.body.toString('utf8'));
  assert.equal(memory64, true);

  const manifest = async () => {
    const mock = makeMockReqRes({ url: '/native/archive/manifest', headers: { 'x-swg-archive': 'range-v1', 'x-swg-boot': bootId } });
    await route(mock.req, mock.res);
    assert.equal(mock.resHeaders['content-type'], mock.status === 200 ? 'application/json' : 'application/octet-stream');
    return mock.status;
  };
  assert.equal(await manifest(), 200);
  left = 0;
  assert.equal(await manifest(), 409);
});

test('W10/3: archive manifest passes the emitted manifest snapshot as 3rd arg to coverage.start()', async t => {
  const f = makeFixture(t, { withPins: true });
  const captured = [];
  const spyCoverage = {
    start(current, rows, manifest) {
      captured.push({ current, rows, manifest });
    },
    read() {},
    report() { return ''; },
  };
  const { port, host } = await startServer(t, {
    appDir: f.appDir,
    gameDir: f.gameDir,
    coverage: spyCoverage,
  });

  const res = await rawHttp(port, '/native/archive/manifest', {
    headers: ['Host', host, 'X-SWG-Archive', 'range-v1'],
  });
  assert.equal(res.status, 200);
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].rows, f.pins);
  assert.ok(Buffer.isBuffer(captured[0].manifest));
  assert.ok(captured[0].manifest.equals(res.body));

  // Verify real nativeCoverage accepts the 3-arg call cleanly.
  const realCoverage = nativeCoverage(['texture/surface.dds']);
  const f2 = makeFixture(t, { withPins: true });
  const s2 = await startServer(t, {
    appDir: f2.appDir,
    gameDir: f2.gameDir,
    coverage: realCoverage,
  });
  const r2 = await rawHttp(s2.port, '/native/archive/manifest', {
    headers: ['Host', s2.host, 'X-SWG-Archive', 'range-v1'],
  });
  assert.equal(r2.status, 200);
  assert.match(realCoverage.report(), /^Native coverage historical, completed ranges 0/);
});

test('W10/4: unheadered GET /native/cfg/* uses readLaunch and never mints or rotates packet.bootId', async t => {
  const f = makeFixture(t, { withPins: true });
  const { port, host } = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });

  // Before any config.json commit, unheadered cfg read succeeds without minting packet.
  const unheadered1 = await rawHttp(port, '/native/cfg/client.cfg', { headers: ['Host', host] });
  assert.equal(unheadered1.status, 200);
  assert.match(unheadered1.body.toString('utf8'), /maxFps=60/);

  // Probing config.json with any x-swg-boot proves packet is still null (no bootId echoed).
  const probeBefore = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', 'a'.repeat(32)],
  });
  assert.equal(probeBefore.status, 200);
  const probeBeforeJson = JSON.parse(probeBefore.body.toString('utf8'));
  assert.equal('bootId' in probeBeforeJson, false);

  // Now commit bootId via unheadered config.json.
  const commit = await rawHttp(port, '/native/config.json', { headers: ['Host', host] });
  const { bootId } = JSON.parse(commit.body.toString('utf8'));
  assert.match(bootId, /^[a-f0-9]{32}$/);

  // Change client.cfg on disk and hit unheadered /native/cfg/client.cfg.
  const updated = '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=120\n';
  writeFileSync(join(f.gameDir, 'client.cfg'), updated);
  const unheadered2 = await rawHttp(port, '/native/cfg/client.cfg', { headers: ['Host', host] });
  assert.equal(unheadered2.status, 200);
  assert.match(unheadered2.body.toString('utf8'), /maxFps=120/);

  // Active packet.bootId must NOT have been rotated: headered read still serves the old snapshot.
  const headered = await rawHttp(port, '/native/cfg/client.cfg', {
    headers: ['Host', host, 'X-SWG-Boot', bootId],
  });
  assert.equal(headered.status, 200);
  assert.match(headered.body.toString('utf8'), /maxFps=60/);
});

test('W10/5: headered GET /native/config.json does not call startup() and echoes bootId/memory64 only on exact match', async t => {
  const f = makeFixture(t, { withPins: true, memory64: true });
  const { port, host } = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir, edition: 'historical' });

  // Before commit: headered config.json must NOT mint bootId or include memory64.
  const preProbe = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', '0'.repeat(32)],
  });
  assert.equal(preProbe.status, 200);
  const preJson = JSON.parse(preProbe.body.toString('utf8'));
  assert.equal(preJson.ready, true);
  assert.equal('bootId' in preJson, false);
  assert.equal('memory64' in preJson, false);

  // Commit launch via unheadered config.json.
  const commit = await rawHttp(port, '/native/config.json', { headers: ['Host', host] });
  const commitJson = JSON.parse(commit.body.toString('utf8'));
  assert.match(commitJson.bootId, /^[a-f0-9]{32}$/);
  assert.equal(commitJson.memory64, true);

  // Exact match: bootId and memory64: true are included.
  const matchProbe = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', commitJson.bootId],
  });
  const matchJson = JSON.parse(matchProbe.body.toString('utf8'));
  assert.equal(matchJson.bootId, commitJson.bootId);
  assert.equal(matchJson.memory64, true);

  // Wrong bootId: omitted, and active bootId is NOT rotated.
  const wrongProbe = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', 'f'.repeat(32)],
  });
  const wrongJson = JSON.parse(wrongProbe.body.toString('utf8'));
  assert.equal('bootId' in wrongJson, false);
  assert.equal('memory64' in wrongJson, false);

  const stillMatches = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', commitJson.bootId],
  });
  assert.equal(JSON.parse(stillMatches.body.toString('utf8')).bootId, commitJson.bootId);

  // Fingerprint mismatch (cfg modified on disk): bootId and memory64 omitted, packet not rotated.
  writeFileSync(join(f.gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n;changed\n');
  const staleProbe = await rawHttp(port, '/native/config.json', {
    headers: ['Host', host, 'X-SWG-Boot', commitJson.bootId],
  });
  const staleJson = JSON.parse(staleProbe.body.toString('utf8'));
  assert.equal('bootId' in staleJson, false);
  assert.equal('memory64' in staleJson, false);

  // Verify packet still holds the original bootId (headered cfg read still succeeds with original contents).
  const oldCfg = await rawHttp(port, '/native/cfg/client.cfg', {
    headers: ['Host', host, 'X-SWG-Boot', commitJson.bootId],
  });
  assert.equal(oldCfg.status, 200);
  assert.doesNotMatch(oldCfg.body.toString('utf8'), /;changed/);
});

test('W10/6: nativeRoute(req, res, signal) short-circuits on aborted signal and destroyed response', async t => {
  const f = makeFixture(t, { withPins: true });
  let statusCalls = 0;
  let releaseStatus;
  let holdStatus = false;
  const route = createNativeApp({
    appDir: f.appDir,
    game: {
      status: async () => {
        statusCalls++;
        if (holdStatus) await new Promise(resolve => { releaseStatus = resolve; });
        return { ready: true, folder: f.gameDir, edition: 'historical' };
      },
    },
  });

  // Pre-aborted signal short-circuits before any I/O or writeHead/end.
  const preAborted = new AbortController();
  preAborted.abort();
  for (const [url, headers] of [
    ['/native/', {}],
    ['/native/native.css', {}],
    ['/native/config.json', {}],
    ['/native/SwgClient.mjs', {}],
    ['/native/cfg/client.cfg', {}],
    ['/native/archive/manifest', { 'x-swg-archive': 'range-v1' }],
    ['/native/archive/' + '0'.repeat(32), { 'x-swg-archive': 'range-v1', range: 'bytes=0-1' }],
  ]) {
    const m = makeMockReqRes({ url, headers });
    const handled = await route(m.req, m.res, preAborted.signal);
    assert.equal(handled, true, url);
    assert.equal(m.writeHeadCalls, 0, `${url}: writeHead must not be called`);
    assert.equal(m.endCalls, 0, `${url}: end must not be called`);
  }
  assert.equal(statusCalls, 0, 'game.status must not be called when signal is pre-aborted');

  // Pre-destroyed response also short-circuits cleanly.
  const destroyedMock = makeMockReqRes({ url: '/native/config.json', destroyed: true });
  assert.equal(await route(destroyedMock.req, destroyedMock.res), true);
  assert.equal(destroyedMock.writeHeadCalls, 0);
  assert.equal(statusCalls, 0);

  // Mid-flight abort during async selection() short-circuits without sending.
  const mid = new AbortController();
  holdStatus = true;
  const midMock = makeMockReqRes({ url: '/native/config.json' });
  const pending = route(midMock.req, midMock.res, mid.signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(statusCalls, 1);
  mid.abort();
  releaseStatus();
  assert.equal(await pending, true);
  assert.equal(statusCalls, 1, 'must not call readLaunch/startup after mid-flight abort');
  assert.equal(midMock.writeHeadCalls, 0);
  assert.equal(midMock.endCalls, 0);

  // Omitting optional 3rd argument preserves normal behavior.
  holdStatus = false;
  const normal = makeMockReqRes({ url: '/native/config.json' });
  assert.equal(await route(normal.req, normal.res), true);
  assert.equal(normal.status, 200);
});

test('Commit 11a: selection() throws map to 409, missing req.socket does not throw, and appEntityTag coalesces', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-11a-app-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const appDir = join(dir, 'app');
  mkdirSync(appDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));

  const game = {
    status: async () => { throw new Error('status boom'); },
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const route = createNativeApp({ appDir, game });
  t.after(() => route?.close?.());

  // 1. Throwing game.status() returns 409 (never 502/uncaught) on all 3 routes.
  for (const [url, headers, expectedStatus] of [
    ['/native/archive/manifest', { 'x-swg-archive': 'range-v1' }, 409],
    ['/native/cfg/client.cfg', {}, 409],
    ['/native/archive/' + '0'.repeat(32), { 'x-swg-archive': 'range-v1', range: 'bytes=0-1' }, 409],
  ]) {
    const m = makeMockReqRes({ url, headers });
    assert.equal(await route(m.req, m.res), true, url);
    assert.equal(m.status, expectedStatus, url);
  }

  // 2. Undefined req.socket does not throw TypeError.
  const noSock = makeMockReqRes({ url: '/native/config.json' });
  noSock.req.socket = undefined;
  let destroyed = false;
  noSock.res.destroy = () => { destroyed = true; noSock.res.destroyed = true; };
  assert.equal(await route(noSock.req, noSock.res), true);
  assert.equal(destroyed, true);

  // 3. appEntityTag coalesces concurrent calls for identical stamp and rejects mid-hash identity change.
  const { appEntityTag } = await import('../lib/native-app.js');
  const data = Buffer.from('hello-coalesce-1234');
  let readCalls = 0;
  let statSeq = 0;
  let flipAfter = false;
  const fakeHandle = {
    async read(buf, offset, len, pos) {
      readCalls += 1;
      await new Promise(r => setTimeout(r, 15));
      const slice = data.subarray(pos, pos + len);
      slice.copy(buf, offset);
      return { bytesRead: slice.length };
    },
    async stat() {
      statSeq += 1;
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        dev: 1n,
        ino: flipAfter ? 99n : 42n,
        nlink: 1n,
        size: BigInt(data.length),
        mtimeNs: 1n,
        ctimeNs: 1n,
      };
    },
  };
  const stampOk = '1:42:19:1:1';
  const [tagA, tagB] = await Promise.all([
    appEntityTag(fakeHandle, stampOk, data.length),
    appEntityTag(fakeHandle, stampOk, data.length),
  ]);
  assert.equal(tagA, tagB);
  assert.equal(readCalls, 1, 'concurrent appEntityTag calls must share one read pass');
  assert.equal(statSeq, 1);

  flipAfter = true;
  await assert.rejects(
    () => appEntityTag(fakeHandle, '1:43:19:1:1', data.length),
    /changed while hashing/,
  );
});

test('W10/7: sameRealPath accepts win32 NTFS case diffs in loadPins, buildCatalog, readConfinedFile and rejects symlinks', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'swg-w10-win-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = makeFixture(t, { withPins: true });
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify(f.pins));
  writeFileSync(join(gameDir, 'sku0_client.toc'), f.toc);
  writeFileSync(join(gameDir, 'data_000.tre'), Buffer.alloc(76));
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  const symDir = join(gameDir, 'symSub');
  const realSub = join(gameDir, 'realSub');
  mkdirSync(realSub);
  writeFileSync(join(realSub, 'sub.cfg'), 'ok=1\n');
  symlinkSync(realSub, symDir, 'dir');

  const require = createRequire(import.meta.url);
  const cjsFsp = require('node:fs/promises');
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const origNative = realpathSync.native;
  const origFspRealpath = cjsFsp.realpath;
  const upperBase = p => join(dirname(p), basename(p).toUpperCase());
  const caseTargets = new Set([
    join(appDir, 'indices.json'),
    join(gameDir, 'sku0_client.toc'),
    join(gameDir, 'data_000.tre'),
  ]);

  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  Object.defineProperty(realpathSync, 'native', {
    value(p) { return caseTargets.has(p) ? upperBase(p) : origNative.call(this, p); },
    configurable: true,
  });
  cjsFsp.realpath = async p => (p === join(gameDir, 'client.cfg') || p === join(symDir, 'sub.cfg') ? upperBase(p) : origFspRealpath(p));
  syncBuiltinESMExports();
  try {
    const route = createNativeApp({ appDir, game: { status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }) } });
    t.after(() => route?.close?.());
    const m = makeMockReqRes({ url: '/native/archive/manifest', headers: { 'x-swg-archive': 'range-v1' } });
    assert.equal(await route(m.req, m.res), true);
    assert.equal(m.status, 200);
    const manifest = JSON.parse(m.body.toString('utf8'));
    assert.deepEqual(manifest.files.map(x => x.name), f.pins.map(x => x.name));

    const cfgBytes = await readConfinedFile(gameDir, 'client.cfg');
    assert.match(cfgBytes.toString('utf8'), /sku0_client\.toc/);
    // Symlinked subdir with case-only realpath MUST fail closed even on win32.
    await assert.rejects(() => readConfinedFile(gameDir, 'symSub/sub.cfg'), /static asset resolves outside allowed root/);
  } finally {
    cjsFsp.realpath = origFspRealpath;
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', origPlatform);
    // On POSIX, case-only realpath mismatch in buildCatalog must still fail closed.
    if (process.platform !== 'win32') {
      assert.throws(() => buildCatalog(gameDir, 'historical', f.pins), /unavailable or changed/);
    }
    Object.defineProperty(realpathSync, 'native', { value: origNative, configurable: true });
  }
});

test('Commit 15f: readLaunch stat-keyed cache hits, invalidates on cfg/selectedServer changes, and handles win32 mixed-case paths', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'swg-15f-launch-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=60\n');
  writeFileSync(join(gameDir, 'custom.cfg'), '[ClientGraphics]\nscreenWidth=1280\n');
  writeFileSync(join(gameDir, 'options.cfg'), '[ClientGraphics]\nscreenHeight=720\n');
  writeFileSync(join(root, 'outside.cfg'), '[ClientGraphics]\nscreenHeight=1080\n');

  let selected = { host: 'srv1.example', ip: '127.0.0.1', port: 44453 };
  const route = createNativeApp({
    appDir,
    game: { status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }) },
    selectedServer: () => selected,
  });
  t.after(() => route.close());

  const require = createRequire(import.meta.url);
  const cjsFs = require('node:fs');
  const origOpenSync = cjsFs.openSync;
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const origNative = realpathSync.native;
  let cfgOpens = 0;
  cjsFs.openSync = function wrappedOpenSync(p, ...rest) {
    if (typeof p === 'string' && p.startsWith(gameDir) && p.endsWith('.cfg')) cfgOpens++;
    return origOpenSync.call(this, p, ...rest);
  };
  syncBuiltinESMExports();

  const getConfig = async () => {
    const m = makeMockReqRes({ url: '/native/config.json' });
    assert.equal(await route(m.req, m.res), true);
    assert.equal(m.status, 200);
    return JSON.parse(m.body.toString('utf8'));
  };
  const getCfg = async name => {
    const m = makeMockReqRes({ url: `/native/cfg/${name}` });
    assert.equal(await route(m.req, m.res), true);
    assert.equal(m.status, 200);
    return m.body.toString('utf8');
  };

  try {
    // Initial read populates launchCache; repeat read hits cache with zero cfg re-opens.
    const c1 = await getConfig();
    assert.ok(cfgOpens >= 3, 'initial readLaunch must read cfg files');
    const opensAfterC1 = cfgOpens;
    const c2 = await getConfig();
    assert.equal(cfgOpens, opensAfterC1, 'repeat readLaunch must hit stat-keyed cache');
    assert.equal(c2.bootId, c1.bootId);
    assert.match(await getCfg('client.cfg'), /maxFps=60/);
    assert.equal(cfgOpens, opensAfterC1, 'unheadered cfg read must also hit readLaunch cache');

    // Overwrite client.cfg (size change) -> immediate cache invalidation.
    writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=1440\n');
    const c3 = await getConfig();
    assert.ok(cfgOpens > opensAfterC1, 'cfg overwrite must invalidate readLaunch cache');
    assert.notEqual(c3.bootId, c1.bootId);
    assert.match(await getCfg('client.cfg'), /maxFps=1440/);

    // Delete custom.cfg -> immediate cache invalidation.
    const opensBeforeDel = cfgOpens;
    cjsFs.unlinkSync(join(gameDir, 'custom.cfg'));
    const c4 = await getConfig();
    assert.ok(cfgOpens > opensBeforeDel, 'cfg delete must invalidate readLaunch cache');
    assert.notEqual(c4.bootId, c3.bootId);
    assert.equal(c4.cfgs.includes('custom.cfg'), false);

    // Replace options.cfg with symlink -> immediate cache invalidation and rejection.
    const opensBeforeSym = cfgOpens;
    cjsFs.unlinkSync(join(gameDir, 'options.cfg'));
    symlinkSync(join(root, 'outside.cfg'), join(gameDir, 'options.cfg'));
    const c5 = await getConfig();
    assert.ok(cfgOpens > opensBeforeSym, 'cfg symlink replacement must invalidate readLaunch cache');
    assert.notEqual(c5.bootId, c4.bootId);
    assert.equal(c5.cfgs.includes('options.cfg'), false);

    // Change selectedServer -> immediate cache invalidation.
    const opensBeforeSel = cfgOpens;
    selected = { host: 'srv2.example', ip: '127.0.0.2', port: 44454 };
    const c6 = await getConfig();
    assert.ok(cfgOpens > opensBeforeSel, 'selectedServer change must invalidate readLaunch cache');
    assert.notEqual(c6.bootId, c5.bootId);
    assert.deepEqual(c6.selectedServer, { host: '127.0.0.2', port: 44454 });
    assert.deepEqual(c6.udpAllow, ['127.0.0.2/32']);

    // Windows mixed-case realpath in probeLaunchCfgStamps: must store real stat identity (not 'x')
    // so hits work and subsequent overwrites still invalidate the cache.
    const clientCfg = join(gameDir, 'client.cfg');
    const upperClientCfg = join(gameDir, 'CLIENT.CFG');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    Object.defineProperty(realpathSync, 'native', {
      value(p) { return p === clientCfg ? upperClientCfg : origNative.call(this, p); },
      configurable: true,
    });

    writeFileSync(clientCfg, '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=24000\n');
    const w1 = await getConfig();
    const opensAfterW1 = cfgOpens;
    const w2 = await getConfig();
    assert.equal(cfgOpens, opensAfterW1, 'win32 mixed-case cfg must hit readLaunch cache');
    assert.equal(w2.bootId, w1.bootId);
    assert.equal(w2.cfgs.includes('client.cfg'), true);

    writeFileSync(clientCfg, '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=360000\n');
    const w3 = await getConfig();
    assert.ok(cfgOpens > opensAfterW1, 'win32 mixed-case cfg overwrite must invalidate cache');
    assert.notEqual(w3.bootId, w1.bootId);
    assert.match(await getCfg('client.cfg'), /maxFps=360000/);
  } finally {
    Object.defineProperty(realpathSync, 'native', { value: origNative, configurable: true });
    Object.defineProperty(process, 'platform', origPlatform);
    cjsFs.openSync = origOpenSync;
    syncBuiltinESMExports();
  }
});

test('Commit 15f: GET /native/ pre-warms appEntityTag and nativeRoute.close() cancels in-flight pre-warm cleanly', async t => {
  const { appEntityTag } = await import('../lib/native-app.js');
  const require = createRequire(import.meta.url);
  const cjsFs = require('node:fs');
  const cjsFsp = require('node:fs/promises');
  const origOpen = cjsFsp.open;
  const stampOf = p => {
    const st = cjsFs.lstatSync(p, { bigint: true });
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
  };
  const neverReadHandle = {
    async read() { throw new Error('expected APP_TAGS cache hit'); },
    async stat() { throw new Error('expected APP_TAGS cache hit'); },
  };

  try {
    // Part A: GET /native/ best-effort pre-warms SwgClient.wasm and entry SwgClient.mjs.
    const f1 = makeFixture(t);
    const appDir1 = realpathSync.native(f1.appDir);
    const wasmPath1 = join(appDir1, 'SwgClient.wasm');
    const mjsPath1 = join(appDir1, 'SwgClient.mjs');
    const wasmBytes1 = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0x15, 0xf0]);
    const mjsBytes1 = Buffer.from('export default async function SwgClient(){ return 15; }\n');
    writeFileSync(wasmPath1, wasmBytes1);
    writeFileSync(mjsPath1, mjsBytes1);

    const warmedPaths = new Set();
    let resolveWarmed;
    const bothWarmed = new Promise(resolve => { resolveWarmed = resolve; });
    cjsFsp.open = async function wrappedOpenA(p, ...rest) {
      const h = await origOpen.call(this, p, ...rest);
      if (p !== wasmPath1 && p !== mjsPath1) return h;
      const origClose = h.close.bind(h);
      h.close = async () => {
        try { return await origClose(); }
        finally {
          warmedPaths.add(p);
          if (warmedPaths.has(wasmPath1) && warmedPaths.has(mjsPath1)) resolveWarmed();
        }
      };
      return h;
    };
    syncBuiltinESMExports();

    const route1 = createNativeApp({
      appDir: appDir1,
      game: { status: async () => ({ ready: true, folder: f1.gameDir, edition: 'historical' }) },
    });
    t.after(() => route1.close());
    const page1 = makeMockReqRes({ url: '/native/' });
    assert.equal(await route1(page1.req, page1.res), true);
    assert.equal(page1.status, 200);
    await bothWarmed;

    const expectedWasmTag = '"' + createHash('sha256').update(wasmBytes1).digest('base64url') + '"';
    const expectedMjsTag = '"' + createHash('sha256').update(mjsBytes1).digest('base64url') + '"';
    assert.equal(await appEntityTag(neverReadHandle, stampOf(wasmPath1), wasmBytes1.length), expectedWasmTag);
    assert.equal(await appEntityTag(neverReadHandle, stampOf(mjsPath1), mjsBytes1.length), expectedMjsTag);

    // Part B: nativeRoute.close() cancels in-flight pre-warm, closes its handle, and resolves cleanly.
    const f2 = makeFixture(t);
    const appDir2 = realpathSync.native(f2.appDir);
    const wasmPath2 = join(appDir2, 'SwgClient.wasm');
    const mjsPath2 = join(appDir2, 'SwgClient.mjs');
    const wasmBytes2 = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0xca, 0xfe]);
    writeFileSync(wasmPath2, wasmBytes2);

    let markReadStarted;
    let releaseRead;
    const readStarted = new Promise(resolve => { markReadStarted = resolve; });
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    let wasmClosed = false;
    let mjsOpened = false;

    cjsFsp.open = async function wrappedOpenB(p, ...rest) {
      if (p === mjsPath2) mjsOpened = true;
      const h = await origOpen.call(this, p, ...rest);
      if (p !== wasmPath2) return h;
      const origRead = h.read.bind(h);
      const origClose = h.close.bind(h);
      h.read = async (...args) => {
        markReadStarted();
        await readGate;
        return origRead(...args);
      };
      h.close = async () => {
        wasmClosed = true;
        return origClose();
      };
      return h;
    };
    syncBuiltinESMExports();

    const route2 = createNativeApp({
      appDir: appDir2,
      game: { status: async () => ({ ready: true, folder: f2.gameDir, edition: 'historical' }) },
    });
    const page2 = makeMockReqRes({ url: '/native/' });
    assert.equal(await route2(page2.req, page2.res), true);
    assert.equal(page2.status, 200);
    await readStarted;

    let closeSettled = false;
    const closePromise = route2.close().then(() => { closeSettled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closeSettled, false, 'route.close() must await in-flight warmTask');

    releaseRead();
    await closePromise;
    assert.equal(closeSettled, true);
    assert.equal(wasmClosed, true, 'cancelled pre-warm must close its open FileHandle');
    assert.equal(mjsOpened, false, 'cancelled pre-warm must stop before opening subsequent targets');
    await assert.rejects(
      () => appEntityTag(neverReadHandle, stampOf(wasmPath2), wasmBytes2.length),
      /expected APP_TAGS cache hit/,
    );
  } finally {
    cjsFsp.open = origOpen;
    syncBuiltinESMExports();
  }
});

test('Commit 15f: archive handle pool rejects detached target ArrayBuffer before acquisition and falls back to async verify on handle.fd = -1', async t => {
  const { createArchiveHandlePool, formatStamp } = await import('../lib/native-archive-handles.js');
  const require = createRequire(import.meta.url);
  const cjsFs = require('node:fs');
  const cjsFsp = require('node:fs/promises');
  const origOpen = cjsFsp.open;

  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'swg-15f-handles-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archivePath = join(root, 'archive.tre');
  const payload = Buffer.from('0123456789abcdef');
  writeFileSync(archivePath, payload);
  const st = cjsFs.lstatSync(archivePath, { bigint: true });
  const entry = { canonicalPath: archivePath, stamp: formatStamp(st), length: payload.length };

  // Part A: detached ArrayBuffer target rejects with ERR_ARCHIVE_BOUNDS before acquiring/opening any handle.
  let openCalls = 0;
  const poolA = createArchiveHandlePool({
    openFn: async (...args) => { openCalls++; return origOpen(...args); },
  });
  t.after(() => poolA.closeAll());

  const ab = new ArrayBuffer(16);
  const detached = Buffer.from(ab);
  ab.transfer();
  assert.equal(detached.buffer.detached, true);

  await assert.rejects(
    () => poolA.readAt(entry, 0, 8, { target: detached }),
    err => err?.code === 'ERR_ARCHIVE_BOUNDS',
  );
  await assert.rejects(
    () => poolA.readAt(entry, 0, 8, { target: Buffer.alloc(4) }),
    err => err?.code === 'ERR_ARCHIVE_BOUNDS',
  );
  assert.equal(openCalls, 0, 'invalid/detached target must reject before calling openFn');
  assert.equal(poolA.stats().misses, 0, 'invalid/detached target must reject before pool acquisition');
  assert.equal(poolA.stats().opens, 0);
  assert.equal(poolA.stats().reads, 0);

  // Part B: with syncStat: true and default open, real fd uses sync stat while handle.fd = -1 falls back to async verifyReadHandle.
  let asyncStatCalls = 0;
  let exposeNegFd = false;
  cjsFsp.open = async function wrappedOpenFdMode(p, flags) {
    const real = await origOpen.call(this, p, flags);
    if (p !== archivePath) return real;
    return {
      fd: exposeNegFd ? -1 : real.fd,
      stat(opts) { asyncStatCalls++; return real.stat(opts); },
      read(...args) { return real.read(...args); },
      close() { return real.close(); },
    };
  };
  syncBuiltinESMExports();
  let poolSyncOk;
  let poolNegFd;
  try {
    // Baseline: fd >= 0 uses sync fstatSync (only 1 open-time handle.stat, 0 during readAt).
    poolSyncOk = createArchiveHandlePool({ syncStat: true, verifyPathOnRead: true, lstatFn: cjsFs.lstatSync });
    assert.deepEqual(await poolSyncOk.readAt(entry, 0, 4), Buffer.from('0123'));
    assert.equal(asyncStatCalls, 1, 'real fd >= 0 with syncStat: true must use fstatSync during readAt');

    // Fallback: handle.fd = -1 must skip fstatSync(-1) and fall back to async handle.stat before/after read.
    asyncStatCalls = 0;
    exposeNegFd = true;
    poolNegFd = createArchiveHandlePool({ syncStat: true, verifyPathOnRead: true, lstatFn: cjsFs.lstatSync });
    const slice1 = await poolNegFd.readAt(entry, 2, 6, { target: Buffer.alloc(8) });
    assert.deepEqual(slice1, Buffer.from('234567'));
    assert.equal(asyncStatCalls, 3, 'open stat (1) + pre/post async verify (2) when handle.fd === -1');

    const slice2 = await poolNegFd.readAt(entry, 8, 4);
    assert.deepEqual(slice2, Buffer.from('89ab'));
    assert.equal(asyncStatCalls, 5, 'cached handle with fd === -1 must continue using async verify');
  } finally {
    await poolSyncOk?.closeAll();
    await poolNegFd?.closeAll();
    cjsFsp.open = origOpen;
    syncBuiltinESMExports();
  }
});
