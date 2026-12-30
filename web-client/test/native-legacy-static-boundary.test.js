import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(REPO_ROOT, 'public');
const PUBLIC_NATIVE_DIR = join(PUBLIC_DIR, 'native');
const SERVER_SOURCE = readFileSync(join(REPO_ROOT, 'server.js'), 'utf8');
const PACKAGE_SOURCE = readFileSync(join(REPO_ROOT, 'package.json'), 'utf8');

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const SENTINELS = {
  mjs: 'LEGACY_BOUNDARY_SENTINEL_MJS_153',
  wasm: 'LEGACY_BOUNDARY_SENTINEL_WASM_153',
  js: 'LEGACY_BOUNDARY_SENTINEL_JS_153',
  pin: 'legacy_boundary_pin_153.tre',
  loose: 'LEGACY_BOUNDARY_LOOSE_153',
  shadow: 'LEGACY_BOUNDARY_SHADOW_153',
  extra: 'LEGACY_BOUNDARY_EXTRA_153',
  cfg: 'LEGACY_BOUNDARY_CFG_153',
};

const SOURCE_LEAK_MARKERS = [
  'SWG_NATIVE_APP',
  'createNativeApp',
  'nativeHeaders',
  'parsePins',
  'validateLoose',
  'O_NOFOLLOW',
  'indices.json',
  'loose.json',
  'public/native',
  'LEGACY_BOUNDARY_SENTINEL',
  'LEGACY_BOUNDARY_LOOSE',
  'LEGACY_BOUNDARY_SHADOW',
  'LEGACY_BOUNDARY_EXTRA',
  'LEGACY_BOUNDARY_CFG',
  'legacy_boundary_pin_153',
];

function parseStaticFilesMap() {
  const match = SERVER_SOURCE.match(/const files = new Map\(\[([\s\S]*?)\]\);/);
  assert.ok(match, 'server.js must declare `const files = new Map([...])`');
  const entries = [];
  const entryRe = /\[\s*'([^']+)'\s*,\s*\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]\s*\]/g;
  for (const m of match[1].matchAll(entryRe)) {
    entries.push({ route: m[1], file: m[2], type: m[3] });
  }
  assert.ok(entries.length >= 40, `expected at least 40 static route entries, got ${entries.length}`);
  return entries;
}

function listPublicNativeFiles() {
  return readdirSync(PUBLIC_NATIVE_DIR, { withFileTypes: true })
    .filter(d => d.isFile())
    .map(d => d.name)
    .sort();
}

function nativeOwnedRouteName(file) {
  if (file === 'index.html') return '';
  if (file === 'native.css' || file === 'multi.html') return file;
  return `native-${file}`;
}

function extractNativeSignature(file, buf) {
  const text = buf.toString('utf8');
  const exportMatch = text.match(/export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_][A-Za-z0-9_]{8,})/);
  if (exportMatch) return exportMatch[0];
  const line = text.split('\n').find(l => l.trim().length >= 24 && !l.trim().startsWith('//'));
  return line ? line.trim().slice(0, 48) : `${file}`;
}

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-legacy-static-153-'));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const toc = Buffer.alloc(64, 0x54);
  toc.write('TOCS', 0);
  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: null, bytes: toc.length, head: toc.length, sha256: sha256(toc) },
    { name: SENTINELS.pin, role: 'source', priority: 1, bytes: 64, head: 64, sha256: 'a'.repeat(64) },
  ];

  writeFileSync(join(app, 'SwgClient.mjs'), `export default "${SENTINELS.mjs}";\n`);
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from(`\0asm\x01\0\0\0${SENTINELS.wasm}`));
  writeFileSync(join(app, 'helper.js'), `export const tag = "${SENTINELS.js}";\n`);
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  writeFileSync(join(app, 'loose.json'), JSON.stringify([{ name: `ui/${SENTINELS.loose}.ui`, bytes: 40, sha256: 'b'.repeat(64) }]));
  writeFileSync(join(app, 'extra.txt'), SENTINELS.extra);
  for (const decoy of [
    'native-boot.mjs',
    'native-audio-zones.mjs',
    'native-render-graph-v4.mjs',
    'native.css',
    'config.json',
    'status.json',
    'udp-stats.json',
  ]) {
    writeFileSync(join(app, decoy), SENTINELS.shadow);
  }

  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), `[ClientGame]\nmarker=${SENTINELS.cfg}\n`);

  return { root, app, game };
}

function makeGame(folder, edition = 'historical', ready = true) {
  return {
    status: async () => ({ ready, folder, edition }),
    requireAssets: async () => ({ edition }),
    assets: { resource: async () => null },
  };
}

async function startGateway(t, { defaults = { host: '127.0.0.1', port: 41002 }, game, options } = {}) {
  const server = gateway(defaults, game, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

// Preserves raw un-normalized request paths (.., %2e%2e, //, %5c, %00, #frag)
// and allows omitting or overriding Host.
function rawHttp(port, path, { method = 'GET', headers = {}, body, setDefaultHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const hasHost = Object.keys(headers).some(k => k.toLowerCase() === 'host');
    const finalHeaders = setDefaultHost && !hasHost ? { Host: `127.0.0.1:${port}`, ...headers } : headers;
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: finalHeaders, setHost: false },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// Raw TCP socket for literal backslashes and literal NUL bytes rejected by HTTP client APIs.
function rawTcp(port, requestLine, extraHeaders = []) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1');
    const chunks = [];
    sock.setTimeout(2500, () => sock.destroy(new Error(`tcp probe timeout for ${JSON.stringify(requestLine)}`)));
    sock.on('connect', () => {
      const lines = [requestLine, `Host: 127.0.0.1:${port}`, 'Connection: close', ...extraHeaders, '', ''];
      sock.write(lines.join('\r\n'));
    });
    sock.on('data', c => chunks.push(c));
    sock.on('end', () => {
      const raw = Buffer.concat(chunks).toString('latin1');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(raw);
      resolve({ status: m ? Number(m[1]) : 0, raw });
    });
    sock.on('error', reject);
  });
}

function assertLegacyHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], undefined, `${label}: must not set COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], undefined, `${label}: must not set COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(headers['cache-control'], 'no-store', `${label}: Cache-Control`);
  assert.equal(
    headers['content-security-policy'],
    "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    `${label}: exact legacy CSP`,
  );
  assert.equal(headers.location, undefined, `${label}: must not redirect`);
  for (const name of Object.keys(headers)) {
    assert.equal(name.toLowerCase().startsWith('x-swg-'), false, `${label}: must not emit ${name}`);
  }
}

function assertNativeIsolationHeaders(headers, label) {
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', `${label}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], 'require-corp', `${label}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
  assert.equal(headers['cache-control'], 'private, no-store', `${label}: Cache-Control`);
  assert.match(String(headers['content-security-policy']), /'wasm-unsafe-eval'/, `${label}: native CSP`);
}

function assertNoLeaks(bufOrText, headers, label, extraMarkers = []) {
  const text = Buffer.isBuffer(bufOrText) ? bufOrText.toString('utf8') : String(bufOrText);
  const headerText = JSON.stringify(headers ?? {});
  for (const marker of [...SOURCE_LEAK_MARKERS, ...Object.values(SENTINELS), ...extraMarkers]) {
    if (!marker) continue;
    assert.equal(text.includes(marker), false, `${label} body must not leak ${JSON.stringify(marker)}`);
    assert.equal(headerText.includes(marker), false, `${label} headers must not leak ${JSON.stringify(marker)}`);
  }
}

test('core legacy static routes and every files-map entry serve exact bytes, MIME types, and legacy headers', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const entries = parseStaticFilesMap();
  const byRoute = new Map(entries.map(e => [e.route, e]));

  // Core routes requested by contract plus non-JS MIME diversity.
  for (const [route, expectedFile, expectedType] of [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/client.js', 'client.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
    ['/mark.svg', 'mark.svg', 'image/svg+xml'],
    ['/spaceport.png', 'spaceport.png', 'image/png'],
    ['/three.module.js', '../node_modules/three/build/three.module.js', 'text/javascript'],
    ['/three.core.js', '../node_modules/three/build/three.core.js', 'text/javascript'],
  ]) {
    const entry = byRoute.get(route);
    assert.ok(entry, `server.js static map must include ${route}`);
    assert.equal(entry.file, expectedFile, `${route} target file`);
    assert.equal(entry.type, expectedType, `${route} MIME type`);
  }

  for (const { route, file, type } of entries) {
    // No static entry may ever point into public/native/ or serve .mjs/.wasm.
    assert.equal(file.includes('native/'), false, `${route} must not target public/native/`);
    assert.equal(/\.(mjs|wasm)$/i.test(file), false, `${route} must not serve native module/wasm target ${file}`);

    const res = await rawHttp(port, route);
    assert.equal(res.status, 200, `GET ${route}`);
    assert.equal(res.headers['content-type'], type, `GET ${route} Content-Type`);
    assertLegacyHeaders(res.headers, `GET ${route}`);

    const expectedBytes = readFileSync(join(PUBLIC_DIR, file));
    assert.ok(expectedBytes.length > 0, `${route} fixture must be non-empty`);
    assert.ok(res.body.equals(expectedBytes), `GET ${route} must match public/${file} byte-for-byte`);

    if (!type.startsWith('image/')) {
      const text = res.body.toString('utf8');
      assertNoLeaks(text, res.headers, `GET ${route}`, [f.app, f.game, '/native/']);
    }
  }
});

test('legacy static route matching is exact: queries, slashes, case variants, dot-segments, and non-GET fail closed', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const nonExactPaths = [
    '/?x=1',
    '/?next=../server.js',
    '/client.js?v=1',
    '/client.js?next=/native/config.json',
    '/style.css?file=../package.json',
    '/mark.svg?raw=1',
    '/api/target?x=1',
    '/client.js/',
    '/style.css/',
    '/mark.svg/',
    '/spaceport.png/',
    '//',
    '//client.js',
    '//style.css',
    '/./',
    '/./client.js',
    '/./style.css',
    '/Client.js',
    '/CLIENT.JS',
    '/STYLE.CSS',
    '/Style.Css',
    '/MARK.SVG',
    '/SPACEPORT.PNG',
    '/Three.Module.js',
    '/INDEX.HTML',
    '/style.css#top',
    '/client.js#../server.js',
  ];

  for (const path of nonExactPaths) {
    const res = await rawHttp(port, path);
    assert.equal(res.status, 404, `expected 404 for ${path}`);
    assert.equal(res.headers['content-type'], 'application/json', `${path} Content-Type`);
    assertLegacyHeaders(res.headers, path);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, path);
    assertNoLeaks(res.body, res.headers, path, [f.app, f.game]);
  }

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
    for (const path of ['/', '/client.js', '/style.css', '/mark.svg', '/spaceport.png', '/api/target']) {
      const res = await rawHttp(port, path, { method });
      assert.equal(res.status, 404, `expected 404 for ${method} ${path}`);
      assert.equal(res.headers['content-type'], 'application/json', `${method} ${path} Content-Type`);
      assertLegacyHeaders(res.headers, `${method} ${path}`);
      if (method === 'HEAD') {
        assert.equal(res.body.length, 0, `HEAD ${path} body must be empty`);
      } else {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, `${method} ${path}`);
      }
      assertNoLeaks(res.body, res.headers, `${method} ${path}`, [f.app, f.game]);
    }
  }
});

test('unknown legacy routes and unexposed repo files return 404 JSON without leaking internals', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const unknownPaths = [
    '/index.html',
    '/server.js',
    '/package.json',
    '/package-lock.json',
    '/README.md',
    '/docs/README.md',
    '/docs/performance/README.md',
    '/.gitignore',
    '/lib/native-app.js',
    '/lib/game-files.js',
    '/lib/udp-relay.js',
    '/test/native-legacy-static-boundary.test.js',
    '/node_modules/three/package.json',
    '/public/index.html',
    '/public/client.js',
    '/public/style.css',
    '/public/mark.svg',
    '/public/spaceport.png',
    '/three.module.js.map',
    '/favicon.ico',
    '/robots.txt',
    '/native-status',
    '/natives/',
    '/nativ',
    '/native2/',
    '/api/unknown',
    '/api/config',
    '/api/status',
  ];

  const pkgName = JSON.parse(PACKAGE_SOURCE).name;
  for (const path of unknownPaths) {
    const res = await rawHttp(port, path);
    assert.equal(res.status, 404, `expected 404 for ${path}`);
    assert.equal(res.headers['content-type'], 'application/json', `${path} Content-Type`);
    assertLegacyHeaders(res.headers, path);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, path);
    assertNoLeaks(res.body, res.headers, path, [f.app, f.game, REPO_ROOT, pkgName]);
  }
});

test('path traversal, double-encoding, backslashes, null bytes, and prefix confusion on legacy routes are blocked', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const legacyBlocked = [
    // Literal dot-segment traversals from root and static prefixes.
    '/..',
    '/../',
    '/../server.js',
    '/../package.json',
    '/../../etc/passwd',
    '/client.js/../server.js',
    '/style.css/../../package.json',
    '/three.module.js/../../../../etc/passwd',
    '/public/../server.js',
    '/public/index.html',
    '/api/../style.css',
    '/api/../client.js',
    '/./../server.js',
    '/..;/server.js',
    // Encoded dot-segment and slash traversals.
    '/%2e%2e/server.js',
    '/%2E%2E/server.js',
    '/%2e%2e/package.json',
    '/%2e%2e%2fserver.js',
    '/%2e%2e%2Fpackage.json',
    '/..%2fserver.js',
    '/..%2Fserver.js',
    '/%2e./server.js',
    '/.%2e/server.js',
    '/client.js%2f..%2fserver.js',
    '/%252e%252e/server.js',
    '/%252e%252e%252fpackage.json',
    // Encoded backslashes.
    '/..%5cserver.js',
    '/..%5Cpackage.json',
    '/%2e%2e%5cserver.js',
    '/%2e%2e%5Cpackage.json',
    '/client.js%5c..%5cserver.js',
    '/public%5cindex.html',
    '/public%5cnative%5cboot.mjs',
    '/native%5cboot.mjs',
    '/native%5cnative-boot.mjs',
    '/native%5cconfig.json',
    // Encoded null bytes.
    '/%00',
    '/client.js%00',
    '/client.js%00.js',
    '/style.css%00.css',
    '/index.html%00',
    '/%2e%2e%00/server.js',
    '/public/native/boot.mjs%00',
    '/SwgClient.mjs%00.js',
    // Prefix confusion that remains outside raw `/native` / `/native/` matching.
    '/%6eative/',
    '/%6eative/config.json',
    '/nativ%65/config.json',
    '/NATIVE/',
    '/NATIVE/config.json',
    '/native%2f',
    '/native%2fconfig.json',
  ];

  for (const path of legacyBlocked) {
    const res = await rawHttp(port, path);
    assert.equal(res.status, 404, `expected 404 for ${path}`);
    assert.equal(res.headers['content-type'], 'application/json', `${path} Content-Type`);
    assertLegacyHeaders(res.headers, path);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, path);
    assertNoLeaks(res.body, res.headers, path, [f.app, f.game, REPO_ROOT, 'export function gateway']);
  }

  // Raw /native/-prefixed traversals stay trapped inside nativeRoute with isolation headers
  // and never resolve back to legacy static files or /api/target.
  for (const path of [
    '/native/../client.js',
    '/native/../style.css',
    '/native/../public/native/boot.mjs',
    '/native/./config.json',
    '/native/../../server.js',
  ]) {
    const res = await rawHttp(port, path);
    assert.equal(res.status, 404, `expected 404 for ${path}`);
    assertNativeIsolationHeaders(res.headers, path);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, path);
    assertNoLeaks(res.body, res.headers, path, [f.app, f.game, 'export function gateway']);
  }
});

test('raw TCP probes with literal backslashes and NUL bytes fail safely without crashing server', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const probes = [
    'GET /..\\server.js HTTP/1.1',
    'GET /..\\package.json HTTP/1.1',
    'GET /..\\..\\..\\etc\\passwd HTTP/1.1',
    'GET /client.js\\ HTTP/1.1',
    'GET /style.css\\ HTTP/1.1',
    'GET /public\\native\\boot.mjs HTTP/1.1',
    'GET /public\\native\\index.html HTTP/1.1',
    'GET /native\\config.json HTTP/1.1',
    'GET /native\\native-boot.mjs HTTP/1.1',
    'GET /\x00 HTTP/1.1',
    'GET /client.js\x00 HTTP/1.1',
    'GET /client.js\x00.js HTTP/1.1',
    'GET /style.css\x00.css HTTP/1.1',
    'GET /public/native/boot.mjs\x00 HTTP/1.1',
    'GET /SwgClient.mjs\x00 HTTP/1.1',
    'GET /indices.json\x00 HTTP/1.1',
  ];

  for (const reqLine of probes) {
    const res = await rawTcp(port, reqLine);
    assert.ok(
      res.status === 400 || res.status === 404,
      `expected 400 or 404 for ${JSON.stringify(reqLine)}, got ${res.status}`,
    );
    assertNoLeaks(res.raw, {}, JSON.stringify(reqLine), [f.app, f.game, 'export function gateway', '"dependencies"']);
  }

  // Server remains healthy after malformed TCP probes.
  const ok = await rawHttp(port, '/');
  assert.equal(ok.status, 200);
  assertLegacyHeaders(ok.headers, 'post-probe GET /');
});

test('all public/native/*.mjs modules and native assets never leak through legacy paths or /api/visual', async t => {
  const f = makeFixture(t);
  const { port, origin } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app, sharedGpu: true } },
  });

  const nativeFiles = listPublicNativeFiles();
  const mjsFiles = nativeFiles.filter(n => n.endsWith('.mjs'));
  assert.ok(mjsFiles.length >= 9, `expected at least 9 public/native/*.mjs modules, got ${mjsFiles.length}`);

  for (const file of nativeFiles) {
    const diskBytes = readFileSync(join(PUBLIC_NATIVE_DIR, file));
    const sig = extractNativeSignature(file, diskBytes);
    const ownedName = nativeOwnedRouteName(file);
    const nativeRoute = `/native/${ownedName}`;

    // Confirm the file is genuinely served under /native/ (so non-leak checks test live assets).
    const liveNative = await rawHttp(port, nativeRoute);
    assert.equal(liveNative.status, 200, `live native route ${nativeRoute}`);
    assertNativeIsolationHeaders(liveNative.headers, nativeRoute);
    assert.ok(liveNative.body.equals(diskBytes), `${nativeRoute} must match public/native/${file}`);

    // Probe legacy routes that must stay outside /native/ and return 404 JSON with legacy headers.
    const legacyProbes = [
      `/${file}`,
      ...(ownedName && ownedName !== file ? [`/${ownedName}`] : []),
      `/public/native/${file}`,
      `/../public/native/${file}`,
      `/%2e%2e/public/native/${file}`,
      `/%2e%2e%2fpublic%2fnative%2f${file}`,
      `/public%5cnative%5c${file}`,
      `/public/native/${file}%00`,
      `/%6eative/${ownedName || file}`,
      `/NATIVE/${ownedName || file}`,
      `/native%2f${ownedName || file}`,
      `/native%5c${ownedName || file}`,
    ];
    for (const path of legacyProbes) {
      const res = await rawHttp(port, path);
      assert.equal(res.status, 404, `expected 404 for ${path}`);
      assert.equal(res.headers['content-type'], 'application/json', `${path} Content-Type`);
      assertLegacyHeaders(res.headers, path);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'missing' }, path);
      assert.equal(res.body.toString('utf8').includes(sig), false, `${path} must not leak ${file} (${sig})`);
      assertNoLeaks(res.body, res.headers, path, [f.app, f.game]);
    }

    // Traversal starting at /native/ stays trapped in nativeRoute with isolation headers.
    const trapped = await rawHttp(port, `/native/../public/native/${file}`);
    assert.equal(trapped.status, 404, `/native/../public/native/${file}`);
    assertNativeIsolationHeaders(trapped.headers, `/native/../public/native/${file}`);
    assert.equal(trapped.body.toString('utf8').includes(sig), false);

    // /api/visual must never expose public/native/* assets.
    for (const key of [
      `public/native/${file}`,
      `../public/native/${file}`,
      `..\\native\\${file}`,
      `${file}%00`,
      ownedName || file,
    ]) {
      const res = await rawHttp(port, '/api/visual', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      assert.equal(res.status, 404, `POST /api/visual ${key}`);
      assertLegacyHeaders(res.headers, `POST /api/visual ${key}`);
      assert.equal(res.body.toString('utf8').includes(sig), false, `POST /api/visual ${key} must not leak ${file}`);
    }
  }
});

test('SWG_NATIVE_APP internals and bootId never leak on legacy routes, and legacy responses match across modes', async t => {
  const f = makeFixture(t);
  const withNative = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });
  const withoutNative = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: undefined },
  });
  // Obtain real bootId and profileNamespace from the native route to verify zero leakage onto legacy routes.
  const cfgRes = await rawHttp(withNative.port, '/native/config.json');
  assert.equal(cfgRes.status, 200);
  const cfg = JSON.parse(cfgRes.body.toString('utf8'));
  assert.ok(cfg.bootId && cfg.profileNamespace);
  const extraSecrets = [f.app, f.game, cfg.bootId, cfg.profileNamespace];

  // Probe every file inside appDir across direct and encoded legacy paths.
  for (const name of readdirSync(f.app).sort()) {
    for (const path of [`/${name}`, `/../app/${name}`, `/%2e%2e/app/${name}`, `/%2e%2e%5capp%5c${name}`, `/${name}%00`]) {
      const res = await rawHttp(withNative.port, path);
      assert.equal(res.status, 404, `expected 404 for ${path}`);
      assertLegacyHeaders(res.headers, path);
      assertNoLeaks(res.body, res.headers, path, extraSecrets);
    }
  }

  // Legacy static responses and 404s must be byte-for-byte and header-for-header identical in both modes.
  const comparablePaths = ['/', '/client.js', '/style.css', '/mark.svg', '/spaceport.png', '/nonexistent'];
  for (const path of comparablePaths) {
    const rOn = await rawHttp(withNative.port, path);
    const rOff = await rawHttp(withoutNative.port, path);

    assert.equal(rOn.status, rOff.status, `${path} status (native on vs off)`);
    assert.equal(rOn.headers['content-type'], rOff.headers['content-type'], `${path} Content-Type (on vs off)`);
    assert.ok(rOn.body.equals(rOff.body), `${path} body must match with native on vs off`);
    assertLegacyHeaders(rOn.headers, `native-on ${path}`);
    assertLegacyHeaders(rOff.headers, `native-off ${path}`);
    if (!String(rOn.headers['content-type']).startsWith('image/')) {
      assertNoLeaks(rOn.body, rOn.headers, `native-on ${path}`, extraSecrets);
    }
  }
});

test('foreign or missing Host headers on legacy static routes return 403/400 with legacy headers', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, {
    game: makeGame(f.game),
    options: { native: { appDir: f.app } },
  });

  const legacyPaths = ['/', '/client.js', '/style.css', '/%6eative/', '/NATIVE/', '/native%2fconfig.json'];
  const badHosts = [`evil.example:${port}`, `localhost:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `[::1]:${port}`];

  for (const path of legacyPaths) {
    for (const host of badHosts) {
      const res = await rawHttp(port, path, { headers: { Host: host }, setDefaultHost: false });
      assert.equal(res.status, 403, `expected 403 for Host=${host} on ${path}`);
      assert.equal(res.headers['content-type'], 'application/json');
      assertLegacyHeaders(res.headers, `Host=${host} ${path}`);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
      assertNoLeaks(res.body, res.headers, `Host=${host} ${path}`, [f.app, f.game]);
    }

    const noHost = await rawHttp(port, path, { headers: {}, setDefaultHost: false });
    assert.ok(noHost.status === 400 || noHost.status === 403, `expected 400/403 for missing Host on ${path}, got ${noHost.status}`);
    assertNoLeaks(noHost.body, noHost.headers, `missing Host ${path}`, [f.app, f.game]);
  }
});
