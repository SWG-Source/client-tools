import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { connect } from 'node:net';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp, MAX_RANGE, parsePins, parseRange } from '../lib/native-app.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const MAX_CFG = 1024 * 1024;
const PUBLIC_NATIVE = new URL('../public/native/', import.meta.url);

function assertIsolationHeaders(headers, port) {
  const get = name => (headers instanceof Headers ? headers.get(name) : headers[name.toLowerCase()]);
  assert.equal(get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(get('x-content-type-options'), 'nosniff');
  assert.equal(get('referrer-policy'), 'no-referrer');
  assert.equal(get('cache-control'), 'private, no-store');
  const csp = get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(csp, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${port} wss://127\\.0\\.0\\.1:${port}`));
  assert.doesNotMatch(csp, /unsafe-inline|'unsafe-eval'/);
}

function makeFixture(t, { withLoose = false, withIndices = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-sec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  const external = join(root, 'external');
  mkdirSync(app);
  mkdirSync(game);
  mkdirSync(external);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE + 4096);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 37 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(100, 20);
  tre.writeUInt32LE(28, 28);
  const extra = Buffer.alloc(64, 0x42);

  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  writeFileSync(join(game, 'swgsource_3.0.tre'), extra);
  writeFileSync(join(game, 'client.cfg'), '[Client]\nmaxFps=60\n');
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(game, 'secret.txt'), 'TOP_SECRET_GAME_FILE');
  writeFileSync(join(external, 'secret.txt'), 'EXTERNAL_SECRET');

  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    {
      name: 'data_00.tre',
      role: 'stock',
      priority: null,
      bytes: tre.length,
      head: 36,
      sha256: sha(tre.subarray(0, 36)),
      indexHash: sha(tre.subarray(4096, 4096 + 128)),
    },
    { name: 'swgsource_3.0.tre', role: 'source', priority: 60, bytes: extra.length, head: 36, sha256: sha(extra.subarray(0, 36)) },
  ];
  const pinsText = JSON.stringify(pins);
  if (withIndices) writeFileSync(join(app, 'indices.json'), pinsText);

  let looseRows = [];
  let looseText = '[]';
  if (withLoose) {
    mkdirSync(join(game, 'ui'), { recursive: true });
    const data = Buffer.alloc(128, 0x55);
    writeFileSync(join(game, 'ui/ui_root.ui'), data);
    looseRows = [{ name: 'ui/ui_root.ui', bytes: data.length, sha256: sha(data) }];
    looseText = JSON.stringify(looseRows);
    writeFileSync(join(app, 'loose.json'), looseText);
  }

  return { root, app, game, external, toc, tre, extra, pins, pinsText, looseRows, looseText };
}

async function start(t, { native, edition = 'historical', folder, ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  const archive = (path, headers = {}) => get('/native/archive/' + path, { 'X-SWG-Archive': 'range-v1', ...headers });
  return { state, port, origin, get, archive };
}

// Raw HTTP request preserves literal '..', double slashes, encoded traversal,
// and forged/missing Host headers without fetch() URL normalization.
function rawHttp(port, path, { method = 'GET', headers = {}, setDefaultHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const finalHeaders = setDefaultHost && !Object.keys(headers).some(k => k.toLowerCase() === 'host')
      ? { Host: `127.0.0.1:${port}`, ...headers }
      : headers;
    const req = request(
      { host: '127.0.0.1', port, path, method, headers: finalHeaders, setHost: false },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

// Raw TCP probe for request lines rejected by Node's HTTP parser or containing
// literal backslashes / NUL bytes.
function rawTcp(port, requestLine, extraHeaders = []) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1');
    const chunks = [];
    sock.setTimeout(2000, () => sock.destroy(new Error('tcp probe timeout')));
    sock.on('connect', () => {
      const lines = [requestLine, `Host: 127.0.0.1:${port}`, 'Connection: close', ...extraHeaders, '', ''];
      sock.write(lines.join('\r\n'));
    });
    sock.on('data', c => chunks.push(c));
    sock.on('end', () => {
      const text = Buffer.concat(chunks).toString('latin1');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(text);
      resolve({ status: m ? Number(m[1]) : 0, raw: text });
    });
    sock.on('error', reject);
  });
}

function mockNativeCall(route, {
  url = '/native/config.json',
  method = 'GET',
  port = 8787,
  remoteAddress = '127.0.0.1',
  localAddress = '127.0.0.1',
  headers = {},
} = {}) {
  return new Promise(resolve => {
    let status = null;
    let resHeaders = {};
    const chunks = [];
    const req = {
      url,
      method,
      socket: { remoteAddress, localAddress, localPort: port },
      headers: { host: `127.0.0.1:${port}`, ...headers },
    };
    const res = {
      writeHead(code, h = {}) {
        status = code;
        resHeaders = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
      },
      end(data) {
        if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        resolve({ handled: true, status, headers: resHeaders, body: Buffer.concat(chunks) });
      },
      destroy() {
        resolve({ handled: true, status, headers: resHeaders, body: Buffer.concat(chunks), destroyed: true });
      },
    };
    Promise.resolve(route(req, res)).then(handled => {
      if (!handled) resolve({ handled: false, status, headers: resHeaders, body: Buffer.concat(chunks) });
    });
  });
}

test('path traversal variants, double slashes, null bytes, backslashes, and mixed-case cfg names are blocked', async t => {
  const f = makeFixture(t, { withLoose: true });
  const { port } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });

  const traversalPaths = [
    '/native/..',
    '/native/../',
    '/native/../server.js',
    '/native/../../etc/passwd',
    '/native/%2e%2e/server.js',
    '/native/%2E%2E/server.js',
    '/native/..%2fserver.js',
    '/native/..%2Fserver.js',
    '/native/%2e%2e%2fserver.js',
    '/native/%2e%2e%5cserver.js',
    '/native/..%5cserver.js',
    '/native/..%5Cserver.js',
    '/native/native-boot.mjs/../SwgClient.mjs',
    '/native//SwgClient.mjs',
    '/native//native-boot.mjs',
    '/native//config.json',
    '/native//etc/passwd',
    '/native/SwgClient.mjs%00',
    '/native/SwgClient.mjs%00.js',
    '/native/native-boot.mjs%00',
    '/native/SwgClient.mjs/',
    '/native/SWGCLIENT.MJS',
    '/native/SWGCLIENT.WASM',
    '/native/Native-Boot.mjs',
    '/native/NATIVE.CSS',
    '/native/CONFIG.JSON',
    '/native/STATUS.JSON',
    '/native/INDICES.JSON',
    '/native/LOOSE.JSON',
    // cfg traversal & mixed case
    '/native/cfg/../client.cfg',
    '/native/cfg/../secret.txt',
    '/native/cfg/../../etc/passwd',
    '/native/cfg/%2e%2e/secret.txt',
    '/native/cfg/%2E%2E%2Fsecret.txt',
    '/native/cfg/..%2fsecret.txt',
    '/native/cfg/..%5csecret.txt',
    '/native/cfg/%2e%2e%5cclient.cfg',
    '/native/cfg//client.cfg',
    '/native/cfg/client.cfg%00',
    '/native/cfg/client.cfg%00.cfg',
    '/native/cfg/client.cfg/',
    '/native/cfg/secret.txt',
    '/native/cfg/CLIENT.CFG',
    '/native/cfg/Client.cfg',
    '/native/cfg/Login.cfg',
    '/native/cfg/LIVE.CFG',
    '/native/cfg/Preload.cfg',
    '/native/cfg/OPTIONS.CFG',
    '/native/cfg/User.cfg',
    '/native/cfg/CUSTOM.CFG',
    '/native/cfg/Custom.Cfg',
    '/native/cfg/Unlisted.cfg',
    '/native/cfg/ALTERNATE.CFG',
    // archive traversal & invalid ids
    '/native/archive/../manifest',
    '/native/archive/../../secret.txt',
    '/native/archive/%2e%2e/manifest',
    '/native/archive/%2e%2e/%2e%2e/secret.txt',
    '/native/archive/..%2fmanifest',
    '/native/archive/..%5cmanifest',
    '/native/archive//manifest',
    '/native/archive/manifest%00',
    '/native/archive/manifest/',
    '/native/archive/sku0_client.toc',
    '/native/archive/data_00.tre',
    '/native/archive/swgsource_3.0.tre',
    '/native/archive/indices.json',
    '/native/archive/loose.json',
    '/native/archive/' + 'A'.repeat(32),
    '/native/archive/' + 'a'.repeat(31),
    '/native/archive/' + 'a'.repeat(33),
    '/native/archive/' + 'g'.repeat(32),
    '/native/archive/' + '0'.repeat(32),
  ];

  for (const path of traversalPaths) {
    const r = await rawHttp(port, path, { headers: { 'X-SWG-Archive': 'range-v1' } });
    assert.equal(r.status, 404, `expected 404 for ${path}, got ${r.status}`);
    assertIsolationHeaders(r.headers, port);
    assert.doesNotMatch(r.body.toString('utf8'), /TOP_SECRET_GAME_FILE|EXTERNAL_SECRET/);
  }

  // Literal backslash and literal NUL bytes via raw TCP socket.
  for (const reqLine of [
    'GET /native/..\\server.js HTTP/1.1',
    'GET /native/cfg/..\\secret.txt HTTP/1.1',
    'GET /native/cfg/client.cfg\\ HTTP/1.1',
    'GET /native/archive/..\\manifest HTTP/1.1',
    'GET /native/SwgClient.mjs\x00.js HTTP/1.1',
    'GET /native/cfg/client.cfg\x00 HTTP/1.1',
    'GET /native/archive/manifest\x00 HTTP/1.1',
  ]) {
    const r = await rawTcp(port, reqLine, ['X-SWG-Archive: range-v1']);
    assert.ok(r.status === 400 || r.status === 404, `expected 400 or 404 for ${JSON.stringify(reqLine)}, got ${r.status}`);
    assert.doesNotMatch(r.raw, /TOP_SECRET_GAME_FILE|EXTERNAL_SECRET|export default/);
  }

  // Query strings with traversal payloads never escape the matched fixed route.
  const pageWithQuery = await rawHttp(port, '/native/?next=../server.js');
  assert.equal(pageWithQuery.status, 200);
  assert.match(pageWithQuery.body.toString('utf8'), /<canvas id="canvas"/);
  const cfgWithQuery = await rawHttp(port, '/native/cfg/client.cfg?file=../secret.txt');
  assert.equal(cfgWithQuery.status, 200);
  assert.equal(cfgWithQuery.body.toString('utf8'), '[Client]\nmaxFps=60\n');
});

test('foreign Origin, foreign Host, cross-site Sec-Fetch-Site, non-loopback sockets, and non-GET methods are refused', async t => {
  const f = makeFixture(t);
  const { get, archive, port, origin } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const manifest = await (await archive('manifest')).json();
  const id = manifest.files[0].id;
  const targets = [
    '/native/',
    '/native/native-boot.mjs',
    '/native/SwgClient.mjs',
    '/native/SwgClient.wasm',
    '/native/config.json',
    '/native/status.json',
    '/native/cfg/client.cfg',
    '/native/archive/manifest',
    '/native/archive/' + id,
  ];

  // Foreign Origin values.
  const badOrigins = [
    'http://evil.example',
    `https://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${port + 1}`,
    `http://127.0.0.1:${port}.evil.example`,
    'null',
    '',
  ];
  for (const badOrigin of badOrigins) {
    for (const path of ['/native/', '/native/SwgClient.mjs', '/native/config.json', '/native/archive/manifest', '/native/archive/' + id]) {
      const r = await rawHttp(port, path, { headers: { Origin: badOrigin, 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-1' } });
      assert.equal(r.status, 403, `expected 403 for Origin=${JSON.stringify(badOrigin)} on ${path}`);
      assert.deepEqual(JSON.parse(r.body.toString('utf8')), { error: 'origin' });
      assertIsolationHeaders(r.headers, port);
    }
  }
  assert.equal((await get('/native/config.json', { Origin: origin })).status, 200);

  // Foreign or missing Host values via gateway and directly via createNativeApp.
  const badHosts = [
    `evil.example:${port}`,
    `localhost:${port}`,
    `127.0.0.1:${port + 1}`,
    '127.0.0.1',
    `[::1]:${port}`,
    `127.0.0.1:${port}.evil.example`,
    undefined,
  ];
  const direct = createNativeApp({ appDir: f.app, game: { status: async () => ({ ready: true, folder: f.game, edition: 'historical' }) } });
  for (const badHost of badHosts) {
    const hdrs = badHost === undefined ? {} : { Host: badHost };
    const r = await rawHttp(port, '/native/', { headers: hdrs, setDefaultHost: false });
    if (badHost === undefined) {
      assert.ok(r.status === 400 || r.status === 403, `gateway expected 400 or 403 for missing Host, got ${r.status}`);
    } else {
      assert.equal(r.status, 403, `gateway expected 403 for Host=${String(badHost)}`);
    }
    const dr = await mockNativeCall(direct, {
      url: '/native/config.json',
      port,
      headers: badHost === undefined ? { host: undefined } : { host: badHost },
    });
    assert.equal(dr.status, 403, `nativeRoute expected 403 for Host=${String(badHost)}`);
    assert.deepEqual(JSON.parse(dr.body.toString('utf8')), { error: 'origin' });
    assertIsolationHeaders(dr.headers, port);
  }

  // Non-loopback remoteAddress / localAddress directly against createNativeApp.
  for (const [remoteAddress, localAddress] of [
    ['192.168.1.10', '127.0.0.1'],
    ['::1', '127.0.0.1'],
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['127.0.0.1', '0.0.0.0'],
    ['127.0.0.1', '::1'],
  ]) {
    const dr = await mockNativeCall(direct, { url: '/native/', port, remoteAddress, localAddress });
    assert.equal(dr.status, 403, `expected 403 for ${remoteAddress}->${localAddress}`);
    assert.deepEqual(JSON.parse(dr.body.toString('utf8')), { error: 'origin' });
  }

  // Sec-Fetch-Site matrix.
  for (const site of ['cross-site', 'same-site', 'evil', '']) {
    for (const path of ['/native/', '/native/SwgClient.mjs', '/native/config.json', '/native/cfg/client.cfg', '/native/archive/manifest']) {
      const r = await rawHttp(port, path, { headers: { 'Sec-Fetch-Site': site, 'X-SWG-Archive': 'range-v1' } });
      assert.equal(r.status, 403, `expected 403 for Sec-Fetch-Site=${JSON.stringify(site)} on ${path}`);
      assertIsolationHeaders(r.headers, port);
    }
  }
  assert.equal((await rawHttp(port, '/native/', { headers: { 'Sec-Fetch-Site': 'none' } })).status, 200);
  for (const path of targets.slice(1)) {
    const r = await rawHttp(port, path, { headers: { 'Sec-Fetch-Site': 'none', 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-1' } });
    assert.equal(r.status, 403, `expected 403 for Sec-Fetch-Site=none on subresource ${path}`);
  }
  assert.equal((await rawHttp(port, '/native/', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
  assert.equal((await rawHttp(port, '/native/config.json', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);

  // Non-GET methods: POST, PUT, DELETE, PATCH, OPTIONS, HEAD.
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
    for (const path of ['/native', ...targets]) {
      const r = await rawHttp(port, path, { method, headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-1' } });
      assert.equal(r.status, 405, `expected 405 for ${method} ${path}, got ${r.status}`);
      assertIsolationHeaders(r.headers, port);
      if (method !== 'HEAD') {
        assert.deepEqual(JSON.parse(r.body.toString('utf8')), { error: 'method' });
      }
    }
  }

  // Origin check precedes method check.
  const postForeign = await rawHttp(port, '/native/config.json', {
    method: 'POST',
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(postForeign.status, 403);
  assert.deepEqual(JSON.parse(postForeign.body.toString('utf8')), { error: 'origin' });
});

test('symlinked loose.json, game assets, cfgs, app files, and indices.json boundaries', async t => {
  const f = makeFixture(t, { withLoose: false, withIndices: true });

  // A loose.json of another version is neither read nor served, whatever stands in its place.
  const { get, archive } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });
  symlinkSync(join(f.external, 'does-not-exist.json'), join(f.app, 'loose.json'));
  assert.equal((await archive('manifest')).status, 200);
  assert.equal((await get('/native/loose.json')).status, 404);
  rmSync(join(f.app, 'loose.json'));

  // Symlinked cfg and directory-as-cfg in gameDir -> excluded from config and 404.
  symlinkSync(join(f.external, 'secret.txt'), join(f.game, 'user.cfg'));
  mkdirSync(join(f.game, 'options.cfg'));
  const cfgInfo = await (await get('/native/config.json')).json();
  assert.equal(cfgInfo.cfgs.includes('user.cfg'), false);
  assert.equal(cfgInfo.cfgs.includes('options.cfg'), false);
  assert.equal((await get('/native/cfg/user.cfg')).status, 404);
  assert.equal((await get('/native/cfg/options.cfg')).status, 404);

  // Symlinked archive inside gameDir -> rejected with 409.
  const target = join(f.external, 'sku0_client.toc');
  cpSync(join(f.game, 'sku0_client.toc'), target);
  rmSync(join(f.game, 'sku0_client.toc'));
  symlinkSync(target, join(f.game, 'sku0_client.toc'));
  const relinked = await start(t, { native: { appDir: f.app }, folder: f.game });
  assert.equal((await relinked.archive('manifest')).status, 409);

  // Symlinked app file in appDir -> never admitted by scanApp.
  const appSym = makeFixture(t);
  symlinkSync(join(appSym.external, 'secret.txt'), join(appSym.app, 'linked.js'));
  mkdirSync(join(appSym.app, 'nested'));
  writeFileSync(join(appSym.app, 'nested/mod.js'), 'export const x = 1;');
  const srvSym = await start(t, { native: { appDir: appSym.app }, folder: appSym.game });
  assert.equal((await srvSym.get('/native/linked.js')).status, 404);
  assert.equal((await srvSym.get('/native/nested/mod.js')).status, 404);

  // Missing indices.json -> treated as noCatalog (503), never served.
  const missingIdxApp = makeFixture(t, { withIndices: false });
  const srvMissing = await start(t, { native: { appDir: missingIdxApp.app }, folder: missingIdxApp.game });
  const missingCfg = await (await srvMissing.get('/native/config.json')).json();
  assert.equal(missingCfg.archives, false);
  const missingMan = await srvMissing.archive('manifest');
  assert.equal(missingMan.status, 503);
  assert.deepEqual(await missingMan.json(), { error: 'noCatalog' });
  assert.equal((await srvMissing.get('/native/indices.json')).status, 404);

  // Dangling symlinked indices.json -> rejected at startup (never treated as missing).
  const dangApp = makeFixture(t, { withIndices: false });
  symlinkSync(join(dangApp.external, 'missing-indices.json'), join(dangApp.app, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: dangApp.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );

  // Empty, oversized (> 512 KiB), and directory-as-indices.json -> rejected at startup.
  const badShapeApp = makeFixture(t, { withIndices: false });
  writeFileSync(join(badShapeApp.app, 'indices.json'), '');
  assert.throws(
    () => createNativeApp({ appDir: badShapeApp.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );
  writeFileSync(join(badShapeApp.app, 'indices.json'), ' '.repeat(524289));
  assert.throws(
    () => createNativeApp({ appDir: badShapeApp.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );
  rmSync(join(badShapeApp.app, 'indices.json'));
  mkdirSync(join(badShapeApp.app, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: badShapeApp.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );

  // Symlinked indices.json pointing to invalid JSON -> createNativeApp throws.
  const badIdxApp = makeFixture(t, { withIndices: false });
  writeFileSync(join(badIdxApp.external, 'bad.json'), 'not valid json');
  symlinkSync(join(badIdxApp.external, 'bad.json'), join(badIdxApp.app, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: badIdxApp.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );

  // Valid regular indices.json is still never served over HTTP.
  const validIdxApp = makeFixture(t, { withIndices: true });
  const srvValid = await start(t, { native: { appDir: validIdxApp.app }, folder: validIdxApp.game });
  assert.equal((await srvValid.get('/native/indices.json')).status, 404);
  assert.equal((await srvValid.get('/native/indices.json', { 'X-SWG-Archive': 'range-v1' })).status, 404);
});

test('symlinked indices.json pointing to valid external pins is rejected at startup', t => {
  const f = makeFixture(t, { withIndices: false });
  const extIdx = join(f.external, 'indices.json');
  writeFileSync(extIdx, f.pinsText);
  symlinkSync(extIdx, join(f.app, 'indices.json'));
  assert.throws(
    () => createNativeApp({ appDir: f.app, game: { status: async () => ({ ready: false }) } }),
    /SWG_NATIVE_APP indices\.json is invalid\./,
  );
});

test('oversized cfgs (> 1 MiB) are excluded from config, args, and /native/cfg/', async t => {
  const f = makeFixture(t);
  writeFileSync(join(f.game, 'client.cfg'), Buffer.alloc(MAX_CFG, 0x61)); // exact 1 MiB: allowed
  writeFileSync(join(f.game, 'login.cfg'), Buffer.alloc(MAX_CFG + 1, 0x62)); // 1 MiB + 1: rejected
  writeFileSync(join(f.game, 'custom.cfg'), Buffer.alloc(MAX_CFG + 16, 0x63)); // never served
  writeFileSync(join(f.game, 'ignored.cfg'), Buffer.alloc(MAX_CFG + 1, 0x64)); // never served
  const { get } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });

  const cfg = await (await get('/native/config.json')).json();
  assert.deepEqual(cfg.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(cfg.args, ['--', '@historical.cfg']);
  assert.equal(cfg.args.includes('@ignored.cfg'), false);

  const exact = await get('/native/cfg/client.cfg');
  assert.equal(exact.status, 200);
  assert.equal((await exact.arrayBuffer()).byteLength, MAX_CFG);

  for (const name of ['login.cfg', 'custom.cfg', 'ignored.cfg']) {
    const r = await get('/native/cfg/' + name);
    assert.equal(r.status, 404, `expected 404 for oversized ${name}`);
    assert.deepEqual(await r.json(), { error: 'missing' });
  }
});

test('invalid Range headers, missing X-SWG-Archive, and stale X-SWG-Boot are rejected', async t => {
  const f = makeFixture(t);
  const { get, archive, port } = await start(t, { native: { appDir: f.app }, folder: f.game });
  const cfg = await (await get('/native/config.json')).json();
  const manifestRes = await archive('manifest');
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  const id = manifest.files[1].id;
  const treLen = f.tre.length;

  // Missing or invalid X-SWG-Archive header -> 403 binary.
  // Note: HTTP/1.1 parsers trim OWS around field values, so test untrimmed whitespace directly below.
  for (const headerVal of [undefined, '', 'range-v2', 'RANGE-V1', 'range-v1;extra', 'range-v1,range-v1', '1']) {
    const headers = headerVal === undefined ? { Range: 'bytes=0-15' } : { 'X-SWG-Archive': headerVal, Range: 'bytes=0-15' };
    const r = await rawHttp(port, '/native/archive/' + id, { headers });
    assert.equal(r.status, 403, `expected 403 for X-SWG-Archive=${JSON.stringify(headerVal)}`);
    assert.equal(r.headers['content-type'], 'application/octet-stream');
    assert.equal(r.body.length, 0);
    assertIsolationHeaders(r.headers, port);
    const mr = await rawHttp(port, '/native/archive/manifest', {
      headers: headerVal === undefined ? {} : { 'X-SWG-Archive': headerVal },
    });
    assert.equal(mr.status, 403);
  }
  const directArchive = createNativeApp({ appDir: f.app, game: { status: async () => ({ ready: true, folder: f.game, edition: 'historical' }) } });
  for (const rawVal of ['range-v1 ', ' range-v1', 'range-v1\t']) {
    const dr = await mockNativeCall(directArchive, { url: '/native/archive/manifest', port, headers: { 'x-swg-archive': rawVal } });
    assert.equal(dr.status, 403, `direct expected 403 for raw X-SWG-Archive=${JSON.stringify(rawVal)}`);
  }

  // Range on manifest is refused with 416.
  assert.equal((await archive('manifest', { Range: 'bytes=0-10' })).status, 416);

  // Exact MAX_RANGE succeeds with 206.
  const fullChunk = await archive(id, { Range: `bytes=0-${MAX_RANGE - 1}` });
  assert.equal(fullChunk.status, 206);
  assert.equal(fullChunk.headers.get('content-range'), `bytes 0-${MAX_RANGE - 1}/${treLen}`);
  assert.ok(Buffer.from(await fullChunk.arrayBuffer()).equals(f.tre.subarray(0, MAX_RANGE)));

  // Invalid archive Range headers -> 416 with Content-Range: bytes */<len>.
  const badArchiveRanges = [
    undefined,
    '',
    'bytes=10-5',
    'bytes=0-9999999',
    `bytes=0-${MAX_RANGE}`,
    'bytes=0-1,4-5',
    'bytes=0-1, 4-5',
    'bytes=0-',
    'bytes=-10',
    'bytes=-',
    'bytes=-5-10',
    'items=0-5',
    'bytes= 0-5',
    'bytes=0- 5',
    'bytes=0-5;ext',
    'bytes=abc-def',
    'bytes=00000000000-1',
    `bytes=${treLen}-${treLen}`,
  ];
  for (const range of badArchiveRanges) {
    const r = await archive(id, range === undefined ? {} : { Range: range });
    assert.equal(r.status, 416, `expected 416 for archive Range=${JSON.stringify(range)}`);
    assert.equal(r.headers.get('content-range'), `bytes */${treLen}`);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assertIsolationHeaders(r.headers, port);
  }

  // Direct check that trailing OWS (trimmed by HTTP parsers) is rejected by strict route equality.
  const directMan = await mockNativeCall(directArchive, {
    url: '/native/archive/manifest',
    port,
    headers: { 'x-swg-archive': 'range-v1' },
  });
  assert.equal(directMan.status, 200);
  const directId = JSON.parse(directMan.body.toString('utf8')).files[1].id;
  const directTrailerRange = await mockNativeCall(directArchive, {
    url: '/native/archive/' + directId,
    port,
    headers: { 'x-swg-archive': 'range-v1', range: 'bytes=0-5 ' },
  });
  assert.equal(directTrailerRange.status, 416);

  // Invalid cfg Range headers -> 416; bytes=0-9999999 clamps to EOF (206).
  const cfgLen = Buffer.byteLength('[Client]\nmaxFps=60\n');
  for (const range of ['bytes=10-5', 'bytes=0-1,4-5', 'bytes=0-1, 4-5', 'bytes=-', 'bytes=-0',
    'bytes=9999999-', `bytes=${cfgLen}-`, 'items=0-5', 'bytes=0000000000000000-1', 'bytes=abc-def']) {
    const r = await get('/native/cfg/client.cfg', { Range: range });
    assert.equal(r.status, 416, `expected 416 for cfg Range=${JSON.stringify(range)}`);
    assert.equal(r.headers.get('content-range'), `bytes */${cfgLen}`);
  }
  const clamped = await get('/native/cfg/client.cfg', { Range: 'bytes=0-9999999' });
  assert.equal(clamped.status, 206);
  assert.equal(clamped.headers.get('content-range'), `bytes 0-${cfgLen - 1}/${cfgLen}`);
  assert.equal(await clamped.text(), '[Client]\nmaxFps=60\n');

  // Stale X-SWG-Boot returns 409 on both cfg and archive manifest.
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': '0'.repeat(32) })).status, 409);
  assert.equal((await archive('manifest', { 'X-SWG-Boot': '0'.repeat(32) })).status, 409);
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': cfg.bootId })).status, 200);
});

test('anti-shadowing: appDir copies of owned routes and sidecars are never served as raw app files', async t => {
  const f = makeFixture(t, { withLoose: true });
  const sentinel = 'APPDIR_SHADOW_SENTINEL_DO_NOT_SERVE';
  writeFileSync(join(f.app, 'native-boot.mjs'), `// ${sentinel}`);
  writeFileSync(join(f.app, 'native-screenshots.mjs'), `// ${sentinel}`);
  writeFileSync(join(f.app, 'native.css'), `/* ${sentinel} */`);
  writeFileSync(join(f.app, 'config.json'), JSON.stringify({ shadow: sentinel }));
  writeFileSync(join(f.app, 'status.json'), JSON.stringify({ shadow: sentinel }));
  writeFileSync(join(f.app, 'notes.txt'), sentinel);
  writeFileSync(join(f.app, 'SwgClient.mjs.bak'), sentinel);
  writeFileSync(join(f.app, 'SwgClient.json'), sentinel);
  writeFileSync(join(f.app, '.hidden.js'), sentinel);

  const { get, archive } = await start(t, { native: { appDir: f.app }, folder: f.game, edition: 'historical' });

  for (const [route, publicFile, type] of [
    ['/native/native-boot.mjs', 'boot.mjs', 'text/javascript'],
    ['/native/native-screenshots.mjs', 'screenshots.mjs', 'text/javascript'],
    ['/native/native.css', 'native.css', 'text/css'],
  ]) {
    const r = await get(route);
    assert.equal(r.status, 200, route);
    assert.equal(r.headers.get('content-type'), type);
    const body = Buffer.from(await r.arrayBuffer());
    assert.ok(body.equals(readFileSync(new URL(publicFile, PUBLIC_NATIVE))), `${route} must match public/native/${publicFile}`);
    assert.equal(body.toString('utf8').includes(sentinel), false);
  }

  for (const blocked of [
    '/native/indices.json',
    '/native/loose.json',
    '/native/notes.txt',
    '/native/SwgClient.mjs.bak',
    '/native/SwgClient.json',
    '/native/.hidden.js',
  ]) {
    const r = await get(blocked);
    assert.equal(r.status, 404, `expected 404 for ${blocked}`);
    assert.deepEqual(await r.json(), { error: 'missing' });
    const rArch = await get(blocked, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-10' });
    assert.equal(rArch.status, 404, `expected 404 for ${blocked} even with archive headers`);
  }

  for (const metaPath of ['/native/config.json', '/native/status.json']) {
    const r = await get(metaPath);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.equal(text.includes(sentinel), false);
    assert.equal(text.includes(f.root), false);
  }

  const manifestText = await (await archive('manifest')).text();
  assert.equal(manifestText.includes(f.root), false);
});

test('parsePins, validateLoose, and parseRange reject malformed inputs', () => {
  const validSha = '0'.repeat(64);
  for (const bad of [
    [],
    [{ name: '../a.tre', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: validSha }],
    [{ name: 'A.tre', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: validSha }],
    [{ name: 'a..b.tre', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: validSha }],
    [{ name: 'a.zip', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: validSha }],
    [{ name: 'a.tre', role: 'stock', priority: 100, bytes: 40, head: 36, sha256: validSha }],
    [{ name: 'a.tre', role: 'stock', priority: 0, bytes: 35, head: 35, sha256: validSha }],
    [{ name: 'a.tre', role: 'stock', priority: 0, bytes: 40, head: 41, sha256: validSha }],
    [{ name: 'a.tre', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: 'bad' }],
    [
      { name: 'a.tre', role: 'stock', priority: 0, bytes: 40, head: 36, sha256: validSha },
      { name: 'a.tre', role: 'stock', priority: 1, bytes: 40, head: 36, sha256: validSha },
    ],
  ]) {
    assert.throws(() => parsePins(JSON.stringify(bad)));
  }


  assert.equal(parseRange('bytes=10-5', 20), null);
  assert.equal(parseRange('bytes=0-1, 2-3', 20), null);
  assert.equal(parseRange('bytes=0000000000000000-1', 20), null);
  assert.deepEqual(parseRange('bytes=0-9999999', 20), { start: 0, end: 19, partial: true });
});
