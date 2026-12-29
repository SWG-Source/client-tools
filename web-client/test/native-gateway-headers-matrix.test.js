import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { createNativeApp, MAX_RANGE, nativeHeaders } from '../lib/native-app.js';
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


const sha = buf => createHash('sha256').update(buf).digest('hex');

const NATIVE_APP_SOURCE = readFileSync(new URL('../lib/native-app.js', import.meta.url), 'utf8');
const PUBLIC_NATIVE_DIR = new URL('../public/native/', import.meta.url);
const PUBLIC_ROOT = new URL('../public/', import.meta.url);
const ARCHIVE_HEADER = { 'X-SWG-Archive': 'range-v1' };

// Dynamically parse `const OWN = new Map([...]);` from lib/native-app.js so newly
// registered /native/native-*.mjs (and /native/native.css) routes are always covered.
function parseOwnMap(source) {
  const block = /const\s+OWN\s*=\s*new\s+Map\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(source);
  assert.ok(block, 'could not locate const OWN = new Map([...]); in lib/native-app.js');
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
  return entries;
}

const OWN_ENTRIES = parseOwnMap(NATIVE_APP_SOURCE);
const GPU_ROUTES = new Set([
  'multi.html', 'native-multi-host.mjs', 'native-multi.css', 'native-shared-gl.mjs',
  'native-shared-gl-pool.mjs', 'native-shared-gl-state.mjs', 'native-shared-gl-storage.mjs',
]);

const OWN_MJS_ROUTES = OWN_ENTRIES.filter(e => /^native-.+\.mjs$/.test(e.routeName));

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

function getHeader(headers, name) {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  return headers[name.toLowerCase()];
}

function assertNativeSecurityHeaders(headers, port, label) {
  assert.equal(getHeader(headers, 'cross-origin-opener-policy'), 'same-origin', `${label}: COOP`);
  assert.equal(getHeader(headers, 'cross-origin-embedder-policy'), 'require-corp', `${label}: COEP`);
  assert.equal(getHeader(headers, 'cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(getHeader(headers, 'x-content-type-options'), 'nosniff', `${label}: X-Content-Type-Options`);
  assert.equal(getHeader(headers, 'referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(getHeader(headers, 'cache-control'), nativeCache(label, getHeader(headers, 'etag')), `${label}: Cache-Control`);

  const rawCsp = getHeader(headers, 'content-security-policy');
  const csp = parseCsp(rawCsp);
  assert.deepEqual(csp.get('default-src'), ["'none'"], `${label}: default-src`);
  assert.deepEqual(csp.get('script-src'), ["'self'", "'wasm-unsafe-eval'"], `${label}: script-src`);
  assert.ok(csp.get('script-src').includes("'wasm-unsafe-eval'"), `${label}: script-src must include 'wasm-unsafe-eval'`);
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
  assert.doesNotMatch(
    rawCsp,
    /'unsafe-eval'|'unsafe-inline'|unsafe-hashes|\s\*(?:;|$|\s)|\bdata:|\bblob:/i,
    `${label}: forbidden CSP token in ${rawCsp}`,
  );
}

// Baseline headers guaranteed by server.js before nativeRoute() executes.
function assertGatewayBaselineHeaders(headers, label) {
  assert.equal(getHeader(headers, 'x-content-type-options'), 'nosniff', `${label}: X-Content-Type-Options`);
  assert.equal(getHeader(headers, 'referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(getHeader(headers, 'cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  const rawCsp = getHeader(headers, 'content-security-policy');
  const csp = parseCsp(rawCsp);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"], `${label}: frame-ancestors`);
  assert.deepEqual(csp.get('object-src'), ["'none'"], `${label}: object-src`);
  assert.deepEqual(csp.get('base-uri'), ["'none'"], `${label}: base-uri`);
  assert.deepEqual(csp.get('form-action'), ["'none'"], `${label}: form-action`);
  assert.match(String(getHeader(headers, 'cache-control')), /\bno-(?:store|cache)\b/, `${label}: Cache-Control no-store or no-cache`);
}

function makeFixture(t, { withIndices = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-hdr-matrix-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE + 1024);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 41 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(100, 20);
  tre.writeUInt32LE(28, 28);

  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'data_00.tre'), tre);
  writeFileSync(join(gameDir, 'client.cfg'), '[Client]\nmaxFps=60\n[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');

  if (withIndices) {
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
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  }

  return { root, appDir, gameDir, toc, tre };
}

async function startGateway(t, { appDir, gameDir, edition = 'historical', ready = true } = {}) {
  const state = { ready, folder: gameDir, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  return { state, port, origin: `http://127.0.0.1:${port}` };
}

function rawHttp(port, path, { method = 'GET', headers = {}, setDefaultHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const hasHost = Object.keys(headers).some(k => k.toLowerCase() === 'host');
    const finalHeaders = setDefaultHost && !hasHost
      ? { Host: `127.0.0.1:${port}`, ...headers }
      : headers;
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: finalHeaders, setHost: false },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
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

function mockNativeCall(route, {
  url = '/native/status.json',
  method = 'GET',
  port = 8787,
  remoteAddress = '127.0.0.1',
  localAddress = '127.0.0.1',
  headers = {},
  includeDefaultHost = true,
} = {}) {
  return new Promise(resolve => {
    let status = null;
    let resHeaders = {};
    const chunks = [];
    const baseHeaders = includeDefaultHost ? { host: `127.0.0.1:${port}` } : {};
    const req = {
      url,
      method,
      socket: { remoteAddress, localAddress, localPort: port },
      headers: { ...baseHeaders, ...headers },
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

async function discoverEndpointMatrix(port, archiveId, { includeRedirect = true } = {}) {
  const ownRoutes = OWN_ENTRIES.map(({ routeName, mime }) => ({
    path: `/native/${routeName}`,
    expectedStatus: GPU_ROUTES.has(routeName) ? 404 : 200,
    expectedType: GPU_ROUTES.has(routeName) ? 'application/json' : mime,
    headers: {},
    isPage: false,
  }));
  const core = [
    ...(includeRedirect ? [{
      path: '/native',
      expectedStatus: 308,
      expectedType: 'text/plain',
      headers: {},
      isPage: false,
    }] : []),
    {
      path: '/native/',
      expectedStatus: 200,
      expectedType: 'text/html; charset=utf-8',
      headers: {},
      isPage: true,
    },
    {
      path: '/native/config.json',
      expectedStatus: 200,
      expectedType: 'application/json',
      headers: {},
      isPage: false,
    },
    {
      path: '/native/status.json',
      expectedStatus: 200,
      expectedType: 'application/json',
      headers: {},
      isPage: false,
    },
    {
      path: '/native/udp-stats.json',
      expectedStatus: 200,
      expectedType: 'application/json',
      headers: {},
      isPage: false,
    },
    {
      path: '/native/archive/manifest',
      expectedStatus: 200,
      expectedType: 'application/json',
      headers: { ...ARCHIVE_HEADER },
      isPage: false,
    },
    {
      path: `/native/archive/${archiveId}`,
      expectedStatus: 206,
      expectedType: 'application/octet-stream',
      headers: { ...ARCHIVE_HEADER, Range: 'bytes=0-31' },
      isPage: false,
    },
    {
      path: '/native/cfg/client.cfg',
      expectedStatus: 200,
      expectedType: 'text/plain; charset=utf-8',
      headers: {},
      isPage: false,
    },
    {
      path: '/native/SwgClient.mjs',
      expectedStatus: 200,
      expectedType: 'text/javascript',
      headers: {},
      isPage: false,
    },
    {
      path: '/native/SwgClient.wasm',
      expectedStatus: 200,
      expectedType: 'application/wasm',
      headers: {},
      isPage: false,
    },
  ];
  assert.ok(port > 0);
  return [...core, ...ownRoutes];
}

async function fetchArchiveId(port) {
  const manifestRes = await rawHttp(port, '/native/archive/manifest', { headers: ARCHIVE_HEADER });
  assert.equal(manifestRes.status, 200, 'manifest fetch must succeed');
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  assert.ok(Array.isArray(manifest.files) && manifest.files.length >= 2, 'manifest must expose fixture archives');
  return manifest.files[0].id;
}

test('dynamic OWN discovery matches public/native/ 1:1 and nativeHeaders(port) satisfies required security contract', () => {
  const diskFiles = readdirSync(PUBLIC_NATIVE_DIR)
    .filter(name => name !== 'index.html' && !name.startsWith('.'))
    .sort();
  const mappedFiles = OWN_ENTRIES
    .map(e => e.relFile.replace(/^native\//, ''))
    .sort();

  assert.deepEqual(mappedFiles, diskFiles, 'OWN map must match public/native/ non-index.html files 1:1');
  assert.ok(OWN_ENTRIES.some(e => e.routeName === 'native.css'), 'OWN map must include native.css');
  assert.ok(OWN_MJS_ROUTES.length >= 1, 'OWN map must include at least one native-*.mjs route');

  for (const { routeName, relFile } of OWN_ENTRIES) {
    assert.ok(readFileSync(new URL(relFile, PUBLIC_ROOT)).length > 0, `${routeName}: backing file must be non-empty`);
  }

  for (const port of [8787, 49152]) {
    const raw = nativeHeaders(port);
    const normalized = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
    assertNativeSecurityHeaders(normalized, port, `nativeHeaders(${port})`);
  }
});

test('every /native/* endpoint returns expected status, MIME type, and full required security headers', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir });
  const archiveId = await fetchArchiveId(port);
  const endpoints = await discoverEndpointMatrix(port, archiveId);

  for (const ep of endpoints) {
    const res = await rawHttp(port, ep.path, { headers: ep.headers });
    assert.equal(res.status, ep.expectedStatus, `GET ${ep.path} status`);
    assert.equal(res.headers['content-type'], ep.expectedType, `GET ${ep.path} content-type`);
    assertNativeSecurityHeaders(res.headers, port, `GET ${ep.path} (${ep.expectedStatus})`);
    if (ep.path === '/native') {
      assert.equal(res.headers.location, '/native/', 'GET /native redirect Location');
    }
  }

  // Partial-content (206) cfg response also carries full security headers.
  const cfgPartial = await rawHttp(port, '/native/cfg/client.cfg', { headers: { Range: 'bytes=0-15' } });
  assert.equal(cfgPartial.status, 206);
  assert.equal(cfgPartial.headers['content-type'], 'text/plain; charset=utf-8');
  assertNativeSecurityHeaders(cfgPartial.headers, port, 'GET /native/cfg/client.cfg (206)');

  // Error responses (403 missing archive header, 404 unknown route/cfg/id, 416 bad Range) carry full headers.
  const errorCases = [
    ['/native/archive/manifest', {}, 403],
    [`/native/archive/${archiveId}`, { Range: 'bytes=0-15' }, 403],
    ['/native/archive/manifest', { ...ARCHIVE_HEADER, Range: 'bytes=0-10' }, 416],
    [`/native/archive/${archiveId}`, { ...ARCHIVE_HEADER, Range: 'bytes=10-5' }, 416],
    ['/native/cfg/client.cfg', { Range: 'bytes=10-5' }, 416],
    ['/native/does-not-exist.mjs', {}, 404],
    ['/native/cfg/missing.cfg', {}, 404],
    ['/native/archive/' + '0'.repeat(32), { ...ARCHIVE_HEADER, Range: 'bytes=0-15' }, 404],
  ];
  for (const [path, headers, expectedStatus] of errorCases) {
    const res = await rawHttp(port, path, { headers });
    assert.equal(res.status, expectedStatus, `GET ${path} error status`);
    assertNativeSecurityHeaders(res.headers, port, `GET ${path} (${expectedStatus})`);
  }
});

test('Sec-Fetch-Site rejects cross-site, same-site, unknown, and non-page none with 403; allows same-origin across every endpoint', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir });
  const archiveId = await fetchArchiveId(port);
  const endpoints = await discoverEndpointMatrix(port, archiveId);

  for (const ep of endpoints) {
    // same-origin is always accepted with full security headers.
    const sameOrigin = await rawHttp(port, ep.path, {
      headers: { ...ep.headers, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(sameOrigin.status, ep.expectedStatus, `same-origin GET ${ep.path}`);
    assertNativeSecurityHeaders(sameOrigin.headers, port, `same-origin GET ${ep.path}`);

    // cross-site, same-site, empty, and unknown values are always rejected with 403.
    for (const site of ['cross-site', 'same-site', 'evil', '']) {
      const res = await rawHttp(port, ep.path, {
        headers: { ...ep.headers, 'Sec-Fetch-Site': site },
      });
      assert.equal(res.status, 403, `Sec-Fetch-Site=${JSON.stringify(site)} GET ${ep.path}`);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
      assertNativeSecurityHeaders(res.headers, port, `Sec-Fetch-Site=${JSON.stringify(site)} GET ${ep.path}`);
    }

    // Sec-Fetch-Site: none is allowed solely on the /native/ top-level HTML page.
    const noneRes = await rawHttp(port, ep.path, {
      headers: { ...ep.headers, 'Sec-Fetch-Site': 'none' },
    });
    if (ep.isPage) {
      assert.equal(noneRes.status, 200, `Sec-Fetch-Site=none GET ${ep.path} (top-level page)`);
    } else {
      assert.equal(noneRes.status, 403, `Sec-Fetch-Site=none GET ${ep.path} must be rejected`);
      assert.deepEqual(JSON.parse(noneRes.body.toString('utf8')), { error: 'origin' });
    }
    assertNativeSecurityHeaders(noneRes.headers, port, `Sec-Fetch-Site=none GET ${ep.path}`);
  }
});

test('DNS-rebinding Host header rejection holds across every /native/* endpoint via both gateway and direct nativeRoute', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir });
  const archiveId = await fetchArchiveId(port);
  const endpoints = await discoverEndpointMatrix(port, archiveId);

  const direct = createNativeApp({
    appDir: f.appDir,
    game: { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) },
  });
  const directManifest = await mockNativeCall(direct, {
    url: '/native/archive/manifest',
    port,
    headers: { 'x-swg-archive': 'range-v1' },
  });
  assert.equal(directManifest.status, 200);
  const directArchiveId = JSON.parse(directManifest.body.toString('utf8')).files[0].id;
  const directEndpoints = await discoverEndpointMatrix(port, directArchiveId);

  const badHosts = [
    'evil.example',
    `evil.example:${port}`,
    '127.0.0.1.evil.example',
    `127.0.0.1.evil.example:${port}`,
    `127.0.0.1:${port}.evil.example`,
    `127.0.0.1:${port + 1}`,
    `127.0.0.1:${port - 1}`,
    '127.0.0.1',
    `localhost:${port}`,
    `[::1]:${port}`,
    undefined,
  ];

  // Through gateway(): every bad Host must be rejected before serving content.
  // Note: server.js currently rejects bad Host headers before nativeRoute() runs,
  // emitting baseline gateway headers rather than full COOP/COEP/strict CSP.
  for (const ep of endpoints) {
    for (const badHost of badHosts) {
      const headers = badHost === undefined ? { ...ep.headers } : { ...ep.headers, Host: badHost };
      const res = await rawHttp(port, ep.path, { headers, setDefaultHost: false });
      if (badHost === undefined) {
        assert.ok(res.status === 400 || res.status === 403,
          `gateway missing Host GET ${ep.path}: expected 400 or 403, got ${res.status}`);
      } else {
        assert.equal(res.status, 403, `gateway Host=${JSON.stringify(badHost)} GET ${ep.path}`);
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
        assertGatewayBaselineHeaders(res.headers, `gateway Host=${JSON.stringify(badHost)} GET ${ep.path}`);
      }
    }
  }

  // Directly through createNativeApp(): every bad Host returns 403 with full nativeHeaders().
  for (const ep of directEndpoints) {
    const baseReqHeaders = Object.fromEntries(
      Object.entries(ep.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    for (const badHost of [...badHosts, `127.0.0.1:${port} `, ` 127.0.0.1:${port}`]) {
      const reqHeaders = badHost === undefined
        ? { ...baseReqHeaders }
        : { ...baseReqHeaders, host: badHost };
      const dr = await mockNativeCall(direct, {
        url: ep.path,
        port,
        headers: reqHeaders,
        includeDefaultHost: false,
      });
      assert.equal(dr.status, 403, `direct Host=${JSON.stringify(badHost)} GET ${ep.path}`);
      assert.deepEqual(JSON.parse(dr.body.toString('utf8')), { error: 'origin' });
      assertNativeSecurityHeaders(dr.headers, port, `direct Host=${JSON.stringify(badHost)} GET ${ep.path}`);
    }
  }
});

test('foreign Origin values are rejected with 403 across every endpoint while matching Origin succeeds', async t => {
  const f = makeFixture(t);
  const { port, origin } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir });
  const archiveId = await fetchArchiveId(port);
  const endpoints = await discoverEndpointMatrix(port, archiveId);

  const badOrigins = [
    'http://evil.example',
    `https://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${port + 1}`,
    `http://127.0.0.1:${port}.evil.example`,
    'null',
    '',
  ];

  for (const ep of endpoints) {
    const ok = await rawHttp(port, ep.path, { headers: { ...ep.headers, Origin: origin } });
    assert.equal(ok.status, ep.expectedStatus, `same Origin GET ${ep.path}`);
    assertNativeSecurityHeaders(ok.headers, port, `same Origin GET ${ep.path}`);

    for (const badOrigin of badOrigins) {
      const res = await rawHttp(port, ep.path, { headers: { ...ep.headers, Origin: badOrigin } });
      assert.equal(res.status, 403, `Origin=${JSON.stringify(badOrigin)} GET ${ep.path}`);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'origin' });
      assertNativeSecurityHeaders(res.headers, port, `Origin=${JSON.stringify(badOrigin)} GET ${ep.path}`);
    }
  }
});

test('HTTP method guards reject POST, PUT, DELETE, PATCH, OPTIONS, and HEAD with 405 and full security headers across every endpoint', async t => {
  const f = makeFixture(t);
  const { port } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir });
  const archiveId = await fetchArchiveId(port);
  const endpoints = await discoverEndpointMatrix(port, archiveId);
  const forbiddenMethods = ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'];

  for (const ep of endpoints) {
    for (const method of forbiddenMethods) {
      const res = await rawHttp(port, ep.path, { method, headers: ep.headers });
      assert.equal(res.status, 405, `${method} ${ep.path} status`);
      assert.equal(res.headers['content-type'], 'application/json', `${method} ${ep.path} content-type`);
      assertNativeSecurityHeaders(res.headers, port, `${method} ${ep.path} (405)`);
      if (method === 'HEAD') {
        assert.equal(res.body.length, 0, `HEAD ${ep.path} must have empty body`);
      } else {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'method' });
      }
    }

    // Security origin/host/fetch-site guards must run before method guard (403 beats 405).
    const crossSitePost = await rawHttp(port, ep.path, {
      method: 'POST',
      headers: { ...ep.headers, 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSitePost.status, 403, `cross-site POST ${ep.path} must return 403 before 405`);
    assert.deepEqual(JSON.parse(crossSitePost.body.toString('utf8')), { error: 'origin' });
    assertNativeSecurityHeaders(crossSitePost.headers, port, `cross-site POST ${ep.path}`);

    const badHostPost = await rawHttp(port, ep.path, {
      method: 'POST',
      headers: { ...ep.headers, Host: `127.0.0.1.evil.example:${port}` },
    });
    assert.equal(badHostPost.status, 403, `bad-Host POST ${ep.path} must return 403 before 405`);
    assert.deepEqual(JSON.parse(badHostPost.body.toString('utf8')), { error: 'origin' });
  }
});

test('non-loopback sockets, untrimmed Sec-Fetch-Site, and gateway 409/503 error paths preserve strict security boundaries', async t => {
  const f = makeFixture(t, { withIndices: false });
  const { port, state } = await startGateway(t, { appDir: f.appDir, gameDir: f.gameDir, ready: false });

  // 409 when game folder is not ready.
  const notReadyCfg = await rawHttp(port, '/native/cfg/client.cfg');
  assert.equal(notReadyCfg.status, 409);
  assertNativeSecurityHeaders(notReadyCfg.headers, port, 'GET /native/cfg/client.cfg (409)');

  // 503 when indices.json is absent.
  state.ready = true;
  const noCatalog = await rawHttp(port, '/native/archive/manifest', { headers: ARCHIVE_HEADER });
  assert.equal(noCatalog.status, 503);
  assertNativeSecurityHeaders(noCatalog.headers, port, 'GET /native/archive/manifest (503)');

  // Direct nativeRoute checks for non-loopback socket addresses and untrimmed Sec-Fetch-Site.
  const direct = createNativeApp({
    appDir: f.appDir,
    game: { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) },
  });
  for (const [remoteAddress, localAddress] of [
    ['192.168.1.10', '127.0.0.1'],
    ['::1', '127.0.0.1'],
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['127.0.0.1', '0.0.0.0'],
    ['127.0.0.1', '::1'],
  ]) {
    const dr = await mockNativeCall(direct, {
      url: '/native/status.json',
      port,
      remoteAddress,
      localAddress,
    });
    assert.equal(dr.status, 403, `expected 403 for ${remoteAddress}->${localAddress}`);
    assert.deepEqual(JSON.parse(dr.body.toString('utf8')), { error: 'origin' });
    assertNativeSecurityHeaders(dr.headers, port, `${remoteAddress}->${localAddress}`);
  }
  for (const badSite of [' same-origin', 'same-origin ', 'none ', ' none']) {
    const url = badSite.includes('none') ? '/native/' : '/native/status.json';
    const dr = await mockNativeCall(direct, {
      url,
      port,
      headers: { 'sec-fetch-site': badSite },
    });
    assert.equal(dr.status, 403, `expected 403 for untrimmed Sec-Fetch-Site=${JSON.stringify(badSite)}`);
    assertNativeSecurityHeaders(dr.headers, port, `untrimmed Sec-Fetch-Site=${JSON.stringify(badSite)}`);
  }

  // nativeRoute must decline non-/native paths.
  for (const nonNative of ['/', '/api/target', '/native2/', '/nativex']) {
    const dr = await mockNativeCall(direct, { url: nonNative, port });
    assert.equal(dr.handled, false, `nativeRoute must decline ${nonNative}`);
  }
});
