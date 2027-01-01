import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp } from '../lib/native-app.js';

const sha = buf => createHash('sha256').update(buf).digest('hex');
const escapeRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const NATIVE_APP_SOURCE = readFileSync(new URL('../lib/native-app.js', import.meta.url), 'utf8');
const PUBLIC_ROOT = new URL('../public/', import.meta.url);

// Dynamically parse the OWN map from lib/native-app.js so every newly added
// /native/* module is automatically exercised without editing this test.
function parseOwnMap(source) {
  const block = /const\s+OWN\s*=\s*new\s+Map\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(source);
  assert.ok(block, 'could not locate const OWN = new Map([...]); in lib/native-app.js');
  // Strip JS line/block comments while preserving single- and double-quoted strings.
  const stripped = block[1].replace(
    /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    m => (m.startsWith('/') ? '' : m),
  );
  const entries = [];
  const entryRe = /\[\s*(['"])([^'"]+)\1\s*,\s*\[\s*(['"])([^'"]+)\3\s*,\s*(['"])([^'"]+)\5\s*,?\s*\]\s*,?\s*\]/g;
  const residual = stripped.replace(entryRe, (_, _q1, routeName, _q2, relFile, _q3, mime) => {
    entries.push({ routeName, relFile, mime });
    return '';
  });
  assert.equal(
    residual.replace(/[\s,]/g, ''),
    '',
    `unexpected unparsed syntax in OWN map: ${residual.trim()}`,
  );
  assert.ok(entries.length > 0, 'OWN map must register at least one /native/* asset');
  const seen = new Set();
  for (const { routeName, relFile, mime } of entries) {
    assert.equal(seen.has(routeName), false, `duplicate OWN route name: ${routeName}`);
    seen.add(routeName);
    assert.ok(routeName && !routeName.includes('/') && !routeName.includes('\\') && !routeName.includes('..'),
      `invalid OWN route name: ${routeName}`);
    assert.ok(relFile && !relFile.startsWith('/') && !relFile.includes('\\') && !relFile.includes('..'),
      `invalid OWN file path: ${relFile}`);
    assert.ok(mime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:\s*;\s*charset=[a-z0-9-]+)?$/i.test(mime),
      `invalid OWN MIME type for ${routeName}: ${mime}`);
  }
  return entries;
}

const GPU_ROUTES = new Set([
  'multi.html', 'native-multi-host.mjs', 'native-multi.css', 'native-shared-gl.mjs',
  'native-shared-gl-pool.mjs', 'native-shared-gl-state.mjs', 'native-shared-gl-storage.mjs',
]);
const OWN_ENTRIES = parseOwnMap(NATIVE_APP_SOURCE).map(entry => ({
  ...entry,
  expected: readFileSync(new URL(entry.relFile, PUBLIC_ROOT)),
  sentinel: `SWG_OWN_DECOY_${sha(Buffer.from(entry.routeName)).slice(0, 16).toUpperCase()}`,
}));

function expectedCsp(port) {
  const local = `127.0.0.1:${port}`;
  return "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
    `connect-src 'self' ws://${local} wss://${local}; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; ` +
    "frame-ancestors 'none'; object-src 'none'";
}

function assertIsolationHeaders(headers, port, context, csp = expectedCsp(port)) {
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', `${context}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], 'require-corp', `${context}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${context}: CORP`);
  assert.equal(headers['content-security-policy'], csp, `${context}: CSP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${context}: X-Content-Type-Options`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${context}: Referrer-Policy`);
  assert.equal(headers['cache-control'], 'private, no-store', `${context}: Cache-Control`);
}

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-own-assets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  // Plant a unique decoy in appDir for every OWN route name to prove scanApp()
  // and OWN dispatch never allow appDir files to shadow registered assets.
  for (const { routeName, sentinel } of OWN_ENTRIES) {
    writeFileSync(join(appDir, routeName), `/* ${sentinel} */\nexport const decoy = '${sentinel}';\n`);
  }

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(4));
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  const pins = JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
  ]);
  writeFileSync(join(appDir, 'indices.json'), pins);

  return { root, appDir, gameDir, pins };
}

async function startServer(t, { appDir, gameDir, edition = 'historical' }, sharedGpu = false) {
  const state = { ready: true, folder: gameDir, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir, sharedGpu } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const req = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    r.on('error', reject);
    r.end();
  });
  return { port, req };
}

test('OWN map parses cleanly and every registered public/ file is present and non-empty', () => {
  assert.ok(OWN_ENTRIES.length > 0);
  for (const { routeName, relFile, expected } of OWN_ENTRIES) {
    assert.ok(expected.length > 0, `public/${relFile} (for /native/${routeName}) must not be empty`);
  }
});

test('all enabled OWN assets return 200, exact MIME, exact public/ bytes, and full COOP/COEP/CORP/CSP headers', async t => {
  const fixture = makeFixture(t);
  const ordinary = await startServer(t, fixture);
  const multi = await startServer(t, fixture, true);

  for (const { routeName, relFile, mime, expected, sentinel } of OWN_ENTRIES) {
    const {port,req} = GPU_ROUTES.has(routeName) ? multi : ordinary;
    const urlPath = '/native/' + routeName;
    const host = routeName === 'multi.html';
    const policy = expectedCsp(port) + (host ? "; frame-src 'self'" : '');
    for (const url of host ? [urlPath] : [urlPath, urlPath + '?v=1']) {
      const res = await req(url);
      assert.equal(res.status, 200, `${url}: status`);
      assert.equal(res.headers['content-type'], mime, `${url}: content-type`);
      assert.equal(res.headers['content-length'], String(expected.length), `${url}: content-length`);
      assertIsolationHeaders(res.headers, port, url, policy);
      assert.ok(res.body.equals(expected), `${url}: body must match public/${relFile} byte-for-byte`);
      assert.equal(res.body.includes(sentinel), false, `${url}: must not serve appDir decoy`);
    }

    // Archive/range headers must not divert or truncate OWN assets.
    const ranged = await req(`/native/${routeName}`, {
      headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-31' },
    });
    assert.equal(ranged.status, 200, `/native/${routeName} with Range: status`);
    assert.equal(ranged.headers['content-type'], mime, `/native/${routeName} with Range: content-type`);
    assert.equal(ranged.headers['content-length'], String(expected.length), `/native/${routeName} with Range: content-length`);
    assertIsolationHeaders(ranged.headers, port, urlPath + ' with Range', policy);
    assert.ok(ranged.body.equals(expected), `/native/${routeName} with Range: must serve full public/${relFile}`);
    assert.equal(ranged.body.includes(sentinel), false, `/native/${routeName} with Range: must not serve appDir decoy`);
  }
});

test('appDir decoys matching any OWN route name are rejected as entry and never shadow OWN routes', t => {
  const fixture = makeFixture(t);
  const game = { status: async () => ({ ready: true, folder: fixture.gameDir, edition: 'historical' }) };

  for (const { routeName } of OWN_ENTRIES) {
    assert.throws(
      () => createNativeApp({ appDir: fixture.appDir, entry: routeName, pins: fixture.pins, game }),
      new RegExp(`(?:Invalid native entry module|SWG_NATIVE_APP has no ${escapeRegExp(routeName)})\\.`),
      `scanApp() must exclude OWN entry ${routeName}`,
    );
  }
});

test('every registered OWN /native/* asset rejects POST and PUT with 405 and full isolation headers', async t => {
  const fixture = makeFixture(t);
  const { port, req } = await startServer(t, fixture);

  for (const { routeName } of OWN_ENTRIES) {
    for (const method of ['POST', 'PUT']) {
      const res = await req(`/native/${routeName}`, { method });
      assert.equal(res.status, 405, `${method} /native/${routeName}: status`);
      assert.equal(res.headers['content-type'], 'application/json', `${method} /native/${routeName}: content-type`);
      assertIsolationHeaders(res.headers, port, `${method} /native/${routeName}`);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'method' });
    }
  }
});

test('the default gateway rejects cross-site, same-site and none on all OWN asset URLs', async t => {
  const fixture = makeFixture(t);
  const { port, req } = await startServer(t, fixture);

  for (const { routeName, relFile, mime, expected, sentinel } of OWN_ENTRIES) {
    const ok = await req(`/native/${routeName}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    if (GPU_ROUTES.has(routeName)) {
      assert.equal(ok.status, 404);
      assertIsolationHeaders(ok.headers, port, routeName);
      assert.deepEqual(JSON.parse(ok.body), {error:'missing'});
      assert.equal(ok.body.includes(sentinel), false);
    } else {
      assert.equal(ok.status, 200, `same-origin /native/${routeName}: status`);
      assert.equal(ok.headers['content-type'], mime, `same-origin /native/${routeName}: content-type`);
      assertIsolationHeaders(ok.headers, port, `same-origin /native/${routeName}`);
      assert.ok(ok.body.equals(expected), `same-origin /native/${routeName}: body must match public/${relFile}`);
      assert.equal(ok.body.includes(sentinel), false, `same-origin /native/${routeName}: decoy leaked`);
    }

    for (const site of ['cross-site', 'same-site', 'none']) {
      const rejected = await req(`/native/${routeName}`, { headers: { 'Sec-Fetch-Site': site } });
      assert.equal(rejected.status, 403, `${site} /native/${routeName}: status`);
      assert.equal(rejected.headers['content-type'], 'application/json', `${site} /native/${routeName}: content-type`);
      assertIsolationHeaders(rejected.headers, port, `${site} /native/${routeName}`);
      assert.deepEqual(JSON.parse(rejected.body.toString('utf8')), { error: 'origin' });
    }
  }
});

test('only the opted-in host and exact child may frame Classic within the gateway', async t => {
  const fixture = makeFixture(t);
  const ordinary = await startServer(t, fixture);
  const {port,req} = await startServer(t, fixture, true);
  const host = '/native/multi.html', child = '/native/?sharedGpu=1';
  const csp = expectedCsp(port);
  const frame = { 'Sec-Fetch-Site':'same-origin', 'Sec-Fetch-Mode':'navigate', 'Sec-Fetch-Dest':'iframe' };
  const visit = { 'Sec-Fetch-Site':'none', 'Sec-Fetch-Mode':'navigate', 'Sec-Fetch-Dest':'document' };
  for (const path of [child, ...Array.from(GPU_ROUTES, name => '/native/' + name)]) {
    const off = await ordinary.req(path);
    assert.equal(off.status, 404, path);
    assertIsolationHeaders(off.headers, ordinary.port, path);
  }
  for (const [path, headers, status, policy] of [
    [host, visit, 200, csp + "; frame-src 'self'"],
    [child, frame, 200, csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'")],
    ['/native/', frame, 200, csp],
    [child + '&sharedGpu=1', frame, 200, csp],
    [child + '&other=1', frame, 200, csp],
    ['/native/?sharedGpu=%31', frame, 200, csp],
    [host + '?v=1', frame, 404, csp],
    [child, { ...frame, 'Sec-Fetch-Site':'cross-site' }, 403, csp],
    [child, { ...frame, Origin:'https://other.invalid' }, 403, csp],
    ['/native/native-boot.mjs', {}, 200, csp],
    ['/native/', visit, 200, csp],
  ]) {
    const response = await req(path,{headers});
    assert.equal(response.status,status,path);
    assertIsolationHeaders(response.headers,port,path,policy);
  }
  const cfg = JSON.parse((await req('/native/config.json')).body);
  assert.equal(cfg.sharedGpu, true);
  const recheck = JSON.parse((await req('/native/config.json', {headers:{'X-SWG-Boot':cfg.bootId}})).body);
  assert.equal(recheck.sharedGpu, true);
  assert.equal(recheck.bootId, cfg.bootId);
  assert.equal(JSON.parse((await ordinary.req('/native/config.json')).body).sharedGpu, undefined);
});
