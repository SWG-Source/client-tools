import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { MAX_RANGE, nativeHeaders } from '../lib/native-app.js';
// MOD-PORT-163: a served client build file (SwgClient.mjs/.wasm, workers) carries a content ETag
// and 'private, no-cache'; every other /native/ response stays 'private, no-store'.
const APP_FILE_LABEL = /SwgClient|\.worker\.js|\bwasm\b|\.m?js\b/;
const nativeCache = (label, etag) => {
  if (etag !== undefined && etag !== null) {
    assert.match(String(label), APP_FILE_LABEL, `${label}: ETag only on client build files`);
    return 'private, no-cache';
  }
  return 'private, no-store';
};


const sha = b => createHash('sha256').update(b).digest('hex');

const ARCHIVE_HEADERS = { 'X-SWG-Archive': 'range-v1' };

// Parse a Content-Security-Policy header into a Map<directive, tokens[]>
// and reject duplicate directives or malformed empty entries.
function parseCsp(header) {
  assert.equal(typeof header, 'string', 'Content-Security-Policy header must be present');
  const map = new Map();
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const directive = tokens[0].toLowerCase();
    assert.equal(map.has(directive), false, `duplicate CSP directive: ${directive}`);
    map.set(directive, tokens.slice(1));
  }
  return map;
}

// Verify strict cross-origin isolation and AudioWorklet/SharedArrayBuffer/WASM_WORKERS CSP
// on every response emitted by the /native/ route.
function assertNativeIsolationHeaders(headers, port, label) {
  const get = name => (headers instanceof Headers ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()]);

  assert.equal(get('cross-origin-opener-policy'), 'same-origin', `${label}: COOP`);
  assert.equal(get('cross-origin-embedder-policy'), 'require-corp', `${label}: COEP`);
  assert.equal(get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(get('x-content-type-options'), 'nosniff', `${label}: X-Content-Type-Options`);
  assert.equal(get('referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(get('cache-control'), nativeCache(label, get('etag')), `${label}: Cache-Control`);

  const rawCsp = get('content-security-policy');
  const csp = parseCsp(rawCsp);
  assert.deepEqual(csp.get('default-src'), ["'none'"], `${label}: default-src`);
  assert.deepEqual(csp.get('script-src'), ["'self'", "'wasm-unsafe-eval'"], `${label}: script-src`);
  assert.deepEqual(csp.get('worker-src'), ["'self'"], `${label}: worker-src`);
  assert.deepEqual(
    csp.get('connect-src'),
    ["'self'", `ws://127.0.0.1:${port}`, `wss://127.0.0.1:${port}`],
    `${label}: connect-src`,
  );
  assert.deepEqual(csp.get('style-src'), ["'self'"], `${label}: style-src`);
  assert.deepEqual(csp.get('base-uri'), ["'none'"], `${label}: base-uri`);
  assert.deepEqual(csp.get('form-action'), ["'none'"], `${label}: form-action`);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"], `${label}: frame-ancestors`);
  assert.deepEqual(csp.get('object-src'), ["'none'"], `${label}: object-src`);

  // No unsafe script execution, wildcards, blob:, or data: schemes allowed.
  assert.doesNotMatch(
    rawCsp,
    /'unsafe-eval'|'unsafe-inline'|unsafe-hashes|\s\*(?:;|$|\s)|\bdata:|\bblob:/i,
    `${label}: forbidden CSP token in ${rawCsp}`,
  );
}

function fixture(t, { withPins = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-aw-headers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(app, 'notes.txt'), 'not allow-listed');

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE + 512);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 29 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(100, 20);
  tre.writeUInt32LE(28, 28);

  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(game, 'secret.txt'), 'outside allow-list');

  if (withPins) {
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
    ];
    writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  }

  return { root, app, game, toc, tre };
}

async function start(t, { appDir, folder, edition = 'historical', ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (path, headers = {}, init = {}) => fetch(origin + path, { headers, ...init });
  const archive = (id, headers = {}) => get(`/native/archive/${id}`, { ...ARCHIVE_HEADERS, ...headers });
  return { state, port, origin, get, archive };
}

test('nativeHeaders(port) emits exact COOP/COEP/CORP and AudioWorklet/WASM_WORKERS CSP contract', () => {
  for (const port of [8787, 49152]) {
    const raw = nativeHeaders(port);
    const normalized = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
    assertNativeIsolationHeaders(normalized, port, `nativeHeaders(${port})`);
  }
});

test('every 200/206/308 /native/ endpoint emits strict isolation and AudioWorklet CSP headers', async t => {
  const f = fixture(t);
  const { port, get, archive } = await start(t, { appDir: f.app, folder: f.game });

  const moved = await get('/native', {}, { redirect: 'manual' });
  assert.equal(moved.status, 308);
  assert.equal(moved.headers.get('location'), '/native/');
  assertNativeIsolationHeaders(moved.headers, port, 'GET /native (308)');

  const staticRoutes = [
    ['/native/', 200, 'text/html; charset=utf-8', { 'Sec-Fetch-Site': 'none' }],
    ['/native/', 200, 'text/html; charset=utf-8', { 'Sec-Fetch-Site': 'same-origin' }],
    ['/native/native-boot.mjs', 200, 'text/javascript', {}],
    ['/native/native.css', 200, 'text/css', {}],
    ['/native/native-haptics.mjs', 200, 'text/javascript', {}],
    ['/native/native-screenshots.mjs', 200, 'text/javascript', {}],
    ['/native/config.json', 200, 'application/json', {}],
    ['/native/status.json', 200, 'application/json', {}],
    ['/native/SwgClient.mjs', 200, 'text/javascript', {}],
    ['/native/SwgClient.wasm', 200, 'application/wasm', {}],
    ['/native/cfg/client.cfg', 200, 'text/plain; charset=utf-8', {}],
    ['/native/cfg/client.cfg', 206, 'text/plain; charset=utf-8', { Range: 'bytes=0-11' }],
  ];

  for (const [path, expectedStatus, expectedType, reqHeaders] of staticRoutes) {
    const res = await get(path, reqHeaders);
    await res.arrayBuffer();
    assert.equal(res.status, expectedStatus, `${path} status`);
    assert.equal(res.headers.get('content-type'), expectedType, `${path} content-type`);
    assertNativeIsolationHeaders(res.headers, port, `GET ${path} (${expectedStatus})`);
  }

  const manifestRes = await archive('manifest');
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('content-type'), 'application/json');
  assertNativeIsolationHeaders(manifestRes.headers, port, 'GET /native/archive/manifest (200)');
  const manifest = await manifestRes.json();
  assert.ok(manifest.files.length >= 2);

  for (const entry of manifest.files) {
    const end = Math.min(35, entry.bytes - 1);
    const rangeRes = await archive(entry.id, { Range: `bytes=0-${end}` });
    await rangeRes.arrayBuffer();
    assert.equal(rangeRes.status, 206, `/native/archive/${entry.name}`);
    assert.equal(rangeRes.headers.get('content-type'), 'application/octet-stream');
    assertNativeIsolationHeaders(rangeRes.headers, port, `GET /native/archive/<${entry.name}> (206)`);
  }
});

test('all /native/ 404 responses emit strict isolation and AudioWorklet CSP headers', async t => {
  const f = fixture(t);
  const { port, get, archive } = await start(t, { appDir: f.app, folder: f.game });

  const notFoundPaths = [
    ['/native/does-not-exist.mjs', {}],
    ['/native/notes.txt', {}],
    ['/native/indices.json', {}],
    ['/native/cfg/login.cfg', {}],
    ['/native/cfg/secret.txt', {}],
    ['/native/archive/' + '0'.repeat(32), ARCHIVE_HEADERS],
    ['/native/archive/data_00.tre', ARCHIVE_HEADERS],
  ];

  for (const [path, reqHeaders] of notFoundPaths) {
    const res = await get(path, reqHeaders);
    await res.arrayBuffer();
    assert.equal(res.status, 404, `${path} should be 404`);
    assertNativeIsolationHeaders(res.headers, port, `GET ${path} (404)`);
  }

  // Also cover the app file removed after startup (404 path in stream handler).
  rmSync(join(f.app, 'SwgClient.wasm'));
  const vanished = await get('/native/SwgClient.wasm');
  await vanished.arrayBuffer();
  assert.equal(vanished.status, 404);
  assertNativeIsolationHeaders(vanished.headers, port, 'GET /native/SwgClient.wasm removed (404)');

  // Prime catalog check with valid archive id then ensure missing archive id still gets headers.
  const manifest = await (await archive('manifest')).json();
  assert.ok(manifest.files.length > 0);
  const unknownAfterCatalog = await archive('f'.repeat(32), { Range: 'bytes=0-1' });
  await unknownAfterCatalog.arrayBuffer();
  assert.equal(unknownAfterCatalog.status, 404);
  assertNativeIsolationHeaders(unknownAfterCatalog.headers, port, 'GET /native/archive/<unknown> (404)');
});

test('all /native/ 409 responses (unready, stale bootId, changed archive) emit strict headers', async t => {
  const f = fixture(t);
  const { state, port, get, archive } = await start(t, { appDir: f.app, folder: f.game });

  // Prime config.json (bootId) and archive catalog while ready.
  const cfg = await (await get('/native/config.json')).json();
  assert.equal(cfg.ready, true);
  assert.match(cfg.bootId, /^[a-f0-9]{32}$/);
  const manifest = await (await archive('manifest')).json();
  const treEntry = manifest.files.find(x => x.name === 'data_00.tre');
  assert.ok(treEntry);

  // Stale X-SWG-Boot on cfg and archive manifest -> 409.
  const staleCfg = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': '0'.repeat(32) });
  await staleCfg.arrayBuffer();
  assert.equal(staleCfg.status, 409);
  assertNativeIsolationHeaders(staleCfg.headers, port, 'GET /native/cfg/client.cfg stale boot (409)');

  const staleManifest = await archive('manifest', { 'X-SWG-Boot': '0'.repeat(32) });
  await staleManifest.arrayBuffer();
  assert.equal(staleManifest.status, 409);
  assertNativeIsolationHeaders(staleManifest.headers, port, 'GET /native/archive/manifest stale boot (409)');

  // Mutate archive on disk -> 409 on range read.
  writeFileSync(join(f.game, 'data_00.tre'), Buffer.alloc(f.tre.length, 0xaa));
  const changedArchive = await archive(treEntry.id, { Range: 'bytes=0-35' });
  await changedArchive.arrayBuffer();
  assert.equal(changedArchive.status, 409);
  assertNativeIsolationHeaders(changedArchive.headers, port, 'GET /native/archive/<id> changed file (409)');

  // Missing game folder -> 409 on manifest rebuild.
  state.folder = join(f.root, 'missing-folder');
  const badFolderManifest = await archive('manifest');
  await badFolderManifest.arrayBuffer();
  assert.equal(badFolderManifest.status, 409);
  assertNativeIsolationHeaders(badFolderManifest.headers, port, 'GET /native/archive/manifest bad folder (409)');

  // Game not ready -> 409 on cfg, manifest, and archive/<id>, while config.json/status.json stay 200.
  state.ready = false;
  for (const [label, resPromise] of [
    ['GET /native/cfg/client.cfg unready (409)', get('/native/cfg/client.cfg')],
    ['GET /native/archive/manifest unready (409)', archive('manifest')],
    ['GET /native/archive/<id> unready (409)', archive(treEntry.id, { Range: 'bytes=0-15' })],
  ]) {
    const res = await resPromise;
    await res.arrayBuffer();
    assert.equal(res.status, 409, label);
    assertNativeIsolationHeaders(res.headers, port, label);
  }

  for (const path of ['/native/config.json', '/native/status.json']) {
    const res = await get(path);
    const body = await res.json();
    assert.equal(res.status, 200, path);
    assert.equal(body.ready, false, path);
    assertNativeIsolationHeaders(res.headers, port, `GET ${path} unready (200)`);
  }
});

test('/native/ 403, 405, 416, and 503 responses emit strict headers; non-/native/ routes stay unisolated', async t => {
  const f = fixture(t, { withPins: false });
  const { port, get, archive } = await start(t, { appDir: f.app, folder: f.game });

  const errorCases = [
    ['GET /native/ foreign Origin (403)', get('/native/', { Origin: 'http://evil.example' }), 403],
    ['GET /native/SwgClient.wasm cross-site (403)', get('/native/SwgClient.wasm', { 'Sec-Fetch-Site': 'cross-site' }), 403],
    ['GET /native/archive/manifest no header (403)', get('/native/archive/manifest'), 403],
    ['POST /native/config.json (405)', get('/native/config.json', {}, { method: 'POST' }), 405],
    ['GET /native/cfg/client.cfg bad Range (416)', get('/native/cfg/client.cfg', { Range: 'bytes=99999-' }), 416],
    ['GET /native/archive/manifest with Range (416)', archive('manifest', { Range: 'bytes=0-10' }), 416],
    ['GET /native/archive/manifest noCatalog (503)', archive('manifest'), 503],
  ];

  for (const [label, resPromise, expectedStatus] of errorCases) {
    const res = await resPromise;
    await res.arrayBuffer();
    assert.equal(res.status, expectedStatus, label);
    assertNativeIsolationHeaders(res.headers, port, label);
  }

  // Non-/native/ routes must not inherit COOP/COEP.
  for (const path of ['/', '/api/target']) {
    const res = await get(path);
    await res.arrayBuffer();
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cross-origin-opener-policy'), null, `${path} should not emit COOP`);
    assert.equal(res.headers.get('cross-origin-embedder-policy'), null, `${path} should not emit COEP`);
  }
});
