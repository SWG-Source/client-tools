import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp } from '../lib/native-app.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const PUBLIC_FRUSTUM_HIZ = readFileSync(new URL('../public/native/frustum-hiz-cull.mjs', import.meta.url));
const DECOY_SENTINEL = 'APPDIR_FRUSTUM_HIZ_DECOY_DO_NOT_SERVE';

function assertStrictIsolationHeaders(headers, port) {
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
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${port} wss://127\\.0\\.0\\.1:${port}`));
  assert.match(csp, /style-src 'self'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|'unsafe-eval'/);
}

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-frustum-hiz-route-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  // Decoy in appDir must be ignored by scanApp() and never shadow the OWN route.
  writeFileSync(join(appDir, 'native-frustum-hiz-cull.mjs'), `export const decoy = '${DECOY_SENTINEL}';\n`);

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(4));
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  const pins = JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
  ]);
  writeFileSync(join(appDir, 'indices.json'), pins);

  return { root, appDir, gameDir, pins };
}

async function startServer(t, { appDir, gameDir, edition = 'historical' }) {
  const state = { ready: true, folder: gameDir, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const req = (path, init = {}) => fetch(origin + path, init);
  return { port, origin, req };
}

test('GET /native/native-frustum-hiz-cull.mjs serves public/native/frustum-hiz-cull.mjs with 200 text/javascript and strict isolation headers', async t => {
  const f = makeFixture(t);
  const { port, req } = await startServer(t, f);

  for (const path of ['/native/native-frustum-hiz-cull.mjs', '/native/native-frustum-hiz-cull.mjs?v=1']) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('content-type'), 'text/javascript', path);
    assertStrictIsolationHeaders(r.headers, port);
    const body = Buffer.from(await r.arrayBuffer());
    assert.equal(r.headers.get('content-length'), String(PUBLIC_FRUSTUM_HIZ.length), path);
    assert.ok(body.equals(PUBLIC_FRUSTUM_HIZ), `${path} must match public/native/frustum-hiz-cull.mjs byte-for-byte`);
    assert.equal(body.toString('utf8').includes(DECOY_SENTINEL), false, `${path} must not serve appDir decoy`);
    assert.match(body.toString('utf8'), /export function extractFrustumPlanes/);
    assert.match(body.toString('utf8'), /export class HiZPyramid/);
    assert.match(body.toString('utf8'), /export function cullSceneBatch/);
  }
});

test('anti-shadowing: decoy appDir/native-frustum-hiz-cull.mjs cannot be selected as entry or served via alternate paths', async t => {
  const f = makeFixture(t);
  assert.throws(
    () => createNativeApp({
      appDir: f.appDir,
      entry: 'native-frustum-hiz-cull.mjs',
      pins: f.pins,
      game: { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) },
    }),
    /SWG_NATIVE_APP has no native-frustum-hiz-cull\.mjs\./,
  );

  const { port, req } = await startServer(t, f);

  // Unprefixed name is not in OWN and must not fall through to appDir.
  const unprefixed = await req('/native/frustum-hiz-cull.mjs');
  assert.equal(unprefixed.status, 404);
  assertStrictIsolationHeaders(unprefixed.headers, port);
  assert.deepEqual(await unprefixed.json(), { error: 'missing' });

  // Malformed, traversal, double-slash, null-byte, and mixed-case variants
  // sent unnormalized over raw HTTP must return 404 and never serve the decoy.
  const rawGet = path => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
  for (const badPath of [
    '/native/native-frustum-hiz-cull.mjs/../SwgClient.mjs',
    '/native//native-frustum-hiz-cull.mjs',
    '/native/native-frustum-hiz-cull.mjs%00',
    '/native/Native-Frustum-Hiz-Cull.mjs',
  ]) {
    const res = await rawGet(badPath);
    assert.equal(res.status, 404, badPath);
    assertStrictIsolationHeaders(res.headers, port);
    assert.equal(res.text.includes(DECOY_SENTINEL), false, badPath);
  }

  // Non-GET method is rejected with 405 and strict headers.
  const post = await req('/native/native-frustum-hiz-cull.mjs', { method: 'POST' });
  assert.equal(post.status, 405);
  assertStrictIsolationHeaders(post.headers, port);
  assert.deepEqual(await post.json(), { error: 'method' });

  // Decoy with archive headers still serves ONLY the OWN public file.
  const withArchiveHeaders = await req('/native/native-frustum-hiz-cull.mjs', {
    headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-31' },
  });
  assert.equal(withArchiveHeaders.status, 200);
  assert.equal(withArchiveHeaders.headers.get('content-type'), 'text/javascript');
  assertStrictIsolationHeaders(withArchiveHeaders.headers, port);
  const body = Buffer.from(await withArchiveHeaders.arrayBuffer());
  assert.ok(body.equals(PUBLIC_FRUSTUM_HIZ));
  assert.equal(body.toString('utf8').includes(DECOY_SENTINEL), false);
});

test('direct createNativeApp serves /native/native-frustum-hiz-cull.mjs and rejects cross-origin Fetch metadata', async t => {
  const f = makeFixture(t);
  const route = createNativeApp({
    appDir: f.appDir,
    pins: f.pins,
    game: { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) },
  });

  const call = (url, headers = {}) => new Promise(resolve => {
    let status = null;
    let resHeaders = {};
    const chunks = [];
    const req = {
      url,
      method: 'GET',
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41099 },
      headers: { host: '127.0.0.1:41099', ...headers },
    };
    const res = {
      writeHead(code, h = {}) {
        status = code;
        resHeaders = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
      },
      end(data) {
        if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        resolve({ status, headers: resHeaders, body: Buffer.concat(chunks) });
      },
    };
    Promise.resolve(route(req, res));
  });

  const ok = await call('/native/native-frustum-hiz-cull.mjs', { 'sec-fetch-site': 'same-origin' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'text/javascript');
  assertStrictIsolationHeaders(ok.headers, 41099);
  assert.ok(ok.body.equals(PUBLIC_FRUSTUM_HIZ));
  assert.equal(ok.body.toString('utf8').includes(DECOY_SENTINEL), false);

  const crossSite = await call('/native/native-frustum-hiz-cull.mjs', { 'sec-fetch-site': 'cross-site' });
  assert.equal(crossSite.status, 403);
  assertStrictIsolationHeaders(crossSite.headers, 41099);
  assert.deepEqual(JSON.parse(crossSite.body.toString('utf8')), { error: 'origin' });
});
