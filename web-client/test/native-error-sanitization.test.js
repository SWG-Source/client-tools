import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  cpSync, mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { LoginError } from '../lib/login.js';
import { createNativeApp, MAX_RANGE, nativeHeaders } from '../lib/native-app.js';

const sha = buf => createHash('sha256').update(buf).digest('hex');

const ARCHIVE_HEADER = { 'X-SWG-Archive': 'range-v1' };
const GATEWAY_CSP =
  "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

const CANARY = 'SWG_ERR_CANARY_9f4e2a1c7b8d';
const CANARY_HOST_HOME = '/home/canary-user/secret-canary-profile/token.txt';
const CANARY_HOST_MNT = '/mnt/canary-volume/secret-canary-dir/creds.cfg';
const CANARY_HOST_WIN = 'C:\\Users\\Operator\\SWG\\secret-canary.key';
const CANARY_STACK_FRAME = 'at secretLoader (/home/canary-user/secret-canary-profile/loader.js:42:13)';

const BASE_SECRETS = [
  CANARY,
  CANARY_HOST_HOME,
  CANARY_HOST_MNT,
  CANARY_HOST_WIN,
  CANARY_STACK_FRAME,
  'secretLoader',
  'loader.js:42:13',
  'token.txt',
  'creds.cfg',
  'secret-canary',
];

function makePoisonedError(detail = 'boom', ErrorCtor = Error, code = 'EACCES') {
  const err = new ErrorCtor(
    `${detail} ${CANARY} ${CANARY_HOST_HOME} ${CANARY_HOST_MNT} ${CANARY_HOST_WIN}`,
  );
  err.code = code;
  err.stack = [
    `${err.name}: ${err.message}`,
    `    ${CANARY_STACK_FRAME}`,
    `    at internalHelper (node:internal/process/task_queues:95:5)`,
  ].join('\n');
  return err;
}

function makePoisonedLoginError(loginCode) {
  const err = new LoginError(loginCode);
  err.message = `${loginCode} ${CANARY} ${CANARY_HOST_HOME} ${CANARY_HOST_WIN}`;
  err.stack = [
    `LoginError: ${err.message}`,
    `    ${CANARY_STACK_FRAME}`,
    `    at serverHandler (/srv/canary-app/server.js:217:19)`,
  ].join('\n');
  return err;
}

function getHeader(headers, name) {
  return headers[name.toLowerCase()];
}

function assertSanitizedText(text, label, extraSecrets = []) {
  assert.doesNotMatch(text, /\n\s+at\s+\S+/, `${label}: leaked stack frame`);
  assert.doesNotMatch(text, /^\s*at\s+\S+\s*\(/m, `${label}: leaked stack line`);
  assert.doesNotMatch(
    text,
    /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|LoginError|Error):\s/,
    `${label}: leaked error class/message`,
  );
  assert.doesNotMatch(
    text,
    /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|EADDRINUSE|EINVAL)\b/,
    `${label}: leaked errno code`,
  );
  assert.doesNotMatch(
    text,
    /\/(?:home|mnt|tmp|etc|var|usr|opt|root|proc)\/[^\s"'<>]*/,
    `${label}: leaked Unix host path`,
  );
  assert.doesNotMatch(text, /[A-Za-z]:\\/, `${label}: leaked Windows host path`);
  assert.doesNotMatch(text, /file:\/\//i, `${label}: leaked file:// URL`);
  assert.doesNotMatch(
    text,
    /node:(?:internal|fs|http|net|path|crypto)|server\.js:\d+|native-app\.js:\d+/,
    `${label}: leaked internal source location`,
  );
  for (const secret of [...BASE_SECRETS, ...extraSecrets]) {
    if (!secret) continue;
    assert.equal(text.includes(secret), false, `${label}: leaked secret ${JSON.stringify(secret)}`);
  }
}

function assertSanitizedHeaders(headers, label, extraSecrets = []) {
  assert.equal(getHeader(headers, 'x-powered-by'), undefined, `${label}: unexpected X-Powered-By`);
  assert.equal(getHeader(headers, 'server'), undefined, `${label}: unexpected Server header`);
  for (const [k, v] of Object.entries(headers)) {
    const val = Array.isArray(v) ? v.join('\n') : String(v);
    assertSanitizedText(val, `${label} header[${k}]`, extraSecrets);
  }
}

function assertGatewayBaselineHeaders(headers, label) {
  assert.equal(getHeader(headers, 'x-content-type-options'), 'nosniff', `${label}: X-Content-Type-Options`);
  assert.equal(getHeader(headers, 'referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(getHeader(headers, 'cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(getHeader(headers, 'cache-control'), 'no-store', `${label}: Cache-Control`);
  assert.equal(getHeader(headers, 'content-security-policy'), GATEWAY_CSP, `${label}: CSP`);
}

function assertFullNativeHeaders(headers, port, label) {
  const expected = nativeHeaders(port);
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(getHeader(headers, key), value, `${label}: ${key}`);
  }
}

function assertJsonError(res, expectedStatus, expectedCode, label, {
  nativePort = null,
  gatewayBaseline = true,
  extraSecrets = [],
} = {}) {
  assert.equal(res.status, expectedStatus, `${label}: status`);
  assert.equal(getHeader(res.headers, 'content-type'), 'application/json', `${label}: Content-Type`);
  const text = res.body.toString('utf8');
  assertSanitizedText(text, label, extraSecrets);
  assertSanitizedHeaders(res.headers, label, extraSecrets);
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed), ['error'], `${label}: JSON keys`);
  assert.equal(parsed.error, expectedCode, `${label}: error code`);
  if (nativePort !== null) {
    assertFullNativeHeaders(res.headers, nativePort, label);
  } else if (gatewayBaseline) {
    assertGatewayBaselineHeaders(res.headers, label);
  }
}

function assertEmptyError(res, expectedStatus, expectedType, label, {
  nativePort = null,
  extraSecrets = [],
} = {}) {
  assert.equal(res.status, expectedStatus, `${label}: status`);
  assert.equal(getHeader(res.headers, 'content-type'), expectedType, `${label}: Content-Type`);
  assert.equal(res.body.length, 0, `${label}: expected empty body`);
  assertSanitizedHeaders(res.headers, label, extraSecrets);
  if (nativePort !== null) {
    assertFullNativeHeaders(res.headers, nativePort, label);
  }
}

function makeFixture(t, { withIndices = true, tag = 'fx' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `swg-err-san-${tag}-${CANARY.slice(0, 6)}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'ephemeral.js'), 'export const temp = 1;\n');
  writeFileSync(join(appDir, 'becomes-dir.js'), 'export const dir = 1;\n');

  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  const tre = Buffer.alloc(MAX_RANGE + 1024);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 31 + (i >> 8)) & 255;
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(100, 20);
  tre.writeUInt32LE(28, 28);
  const cfgText = '[Client]\nmaxFps=60\n';

  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'data_00.tre'), tre);
  writeFileSync(join(gameDir, 'client.cfg'), cfgText);
  writeFileSync(join(gameDir, 'secret.txt'), `SECRET_${CANARY}_${CANARY_HOST_HOME}`);

  if (withIndices) {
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

  return {
    root,
    appDir,
    gameDir,
    toc,
    tre,
    cfgLen: Buffer.byteLength(cfgText),
    secrets: [root, appDir, gameDir],
  };
}

async function startGateway(t, { game, native, defaults } = {}) {
  const target = defaults ?? { host: '127.0.0.1', port: 41002 };
  const server = gateway(target, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

function rawHttp(port, path, { method = 'GET', headers = {}, body, setDefaultHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const hasHost = Object.keys(headers).some(k => k.toLowerCase() === 'host');
    const finalHeaders = setDefaultHost && !hasHost
      ? { Host: `127.0.0.1:${port}`, ...headers }
      : { ...headers };
    const payload = body === undefined ? undefined : (Buffer.isBuffer(body) ? body : Buffer.from(body));
    if (payload !== undefined && !Object.keys(finalHeaders).some(k => k.toLowerCase() === 'content-length')) {
      finalHeaders['Content-Length'] = String(payload.length);
    }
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
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function apiPost(port, path, body, { headers = {}, contentType = 'application/json' } = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  return rawHttp(port, path, {
    method: 'POST',
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      ...(contentType !== undefined ? { 'Content-Type': contentType } : {}),
      ...headers,
    },
    body: payload,
  });
}

function rawTcp(port, requestLine) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1');
    const chunks = [];
    sock.setTimeout(2000, () => sock.destroy(new Error('tcp timeout')));
    sock.on('connect', () => {
      sock.write([requestLine, `Host: 127.0.0.1:${port}`, 'Connection: close', '', ''].join('\r\n'));
    });
    sock.on('data', chunk => chunks.push(chunk));
    sock.on('end', () => {
      const text = Buffer.concat(chunks).toString('latin1');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(text);
      resolve({ status: m ? Number(m[1]) : 0, raw: text });
    });
    sock.on('error', reject);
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
  return new Promise((resolve, reject) => {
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
    }, reject);
  });
}

async function fetchArchiveIds(port) {
  const res = await rawHttp(port, '/native/archive/manifest', { headers: ARCHIVE_HEADER });
  assert.equal(res.status, 200, 'fixture archive manifest must return 200');
  const manifest = JSON.parse(res.body.toString('utf8'));
  return { tocId: manifest.files[0].id, treId: manifest.files[1].id };
}

test('HTTP 400 error responses sanitize malformed inputs across gateway() and raw HTTP parser', async t => {
  const f = makeFixture(t, { tag: '400' });
  const game = {
    status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });

  const cases = [
    ['malformed JSON', '/api/game-files', `{bad:${CANARY}:${CANARY_HOST_HOME}`, 'invalid'],
    ['oversized JSON', '/api/game-files', JSON.stringify({ action: 'status', pad: CANARY.repeat(120) }), 'invalid'],
    ['array JSON', '/api/game-files', [CANARY, CANARY_HOST_WIN], 'invalid'],
    ['null JSON', '/api/game-files', 'null', 'invalid'],
    ['unknown action', '/api/game-files', { action: `${CANARY}/${CANARY_HOST_MNT}` }, 'invalid'],
    ['extra key', '/api/game-files', { action: 'status', leak: CANARY }, 'invalid'],
    ['bad edition', '/api/game-files', { action: 'edition', edition: CANARY }, 'invalid'],
    ['unknown preview scene', '/api/preview', { scene: `${CANARY}:${CANARY_HOST_HOME}` }, 'noScene'],
    ['extra check payload', '/api/check', { leak: CANARY_HOST_MNT }, 'invalid'],
    ['server+target conflict', '/api/login', { server: { host: '127.0.0.1', port: 41002 }, target: { host: '127.0.0.1', port: 41002 }, username: CANARY }, 'invalidServer'],
    ['invalid destination host', '/api/login', { target: { host: `${CANARY}.invalid`, port: 41002 } }, 'invalidServer'],
    ['invalid destination extra key', '/api/login', { target: { host: '127.0.0.1', port: 41002, secret: CANARY } }, 'invalidServer'],
  ];

  for (const [label, path, body, expectedCode] of cases) {
    const res = await apiPost(port, path, body);
    assertJsonError(res, 400, expectedCode, `gateway 400 ${label}`, { extraSecrets: f.secrets });
  }

  for (const reqLine of [
    `GET /native/${CANARY}\x00.js HTTP/1.1`,
    `GET /native/cfg/..\\${CANARY} HTTP/1.1`,
  ]) {
    const tcp = await rawTcp(port, reqLine);
    assert.ok(tcp.status === 400 || tcp.status === 404, `raw TCP ${reqLine}: expected 400/404, got ${tcp.status}`);
    assertSanitizedText(tcp.raw, `raw TCP ${JSON.stringify(reqLine)}`, f.secrets);
  }
});

test('HTTP 403 error responses sanitize origin/host/session/archive failures with full nativeHeaders on /native/*', async t => {
  const f = makeFixture(t, { tag: '403' });
  const game = {
    status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });
  const { tocId } = await fetchArchiveIds(port);

  // Non-/native gateway() 403s -> baseline headers, sanitized JSON.
  const badHostNonNative = await rawHttp(port, '/api/target', {
    headers: { Host: `${CANARY}.evil.example:${port}` },
    setDefaultHost: false,
  });
  assertJsonError(badHostNonNative, 403, 'origin', 'gateway 403 bad Host /api/target', { extraSecrets: f.secrets });

  const badOrigin = await apiPost(port, '/api/game-files', { action: 'status' }, {
    headers: { Origin: `http://${CANARY}.evil.example` },
  });
  assertJsonError(badOrigin, 403, 'origin', 'gateway 403 bad Origin', { extraSecrets: f.secrets });

  const badContentType = await apiPost(port, '/api/game-files', { action: 'status' }, {
    contentType: `text/plain; canary=${CANARY}`,
  });
  assertJsonError(badContentType, 403, 'origin', 'gateway 403 bad Content-Type', { extraSecrets: f.secrets });

  const badSession = await apiPost(port, '/api/action', { type: 'noop' }, {
    headers: { 'X-World-Session': `${CANARY}-${CANARY_HOST_HOME}` },
  });
  assertJsonError(badSession, 403, 'session', 'gateway 403 bad session', { extraSecrets: f.secrets });

  const badChar = await apiPost(port, '/api/enter', { id: CANARY, galaxyId: 'not-an-int' });
  assertJsonError(badChar, 403, 'character', 'gateway 403 bad character', { extraSecrets: f.secrets });

  // /native/* via gateway() -> FULL nativeHeaders(port) on every 403 including Host rejection!
  for (const path of ['/native', '/native/', `/native/status.json?q=${CANARY}`, '/native/archive/manifest']) {
    const res = await rawHttp(port, path, {
      headers: { Host: `${CANARY}.evil.example:${port}` },
      setDefaultHost: false,
    });
    assertJsonError(res, 403, 'origin', `gateway 403 bad Host ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  for (const path of ['/native/', '/native/status.json', '/native/cfg/client.cfg']) {
    const origRes = await rawHttp(port, path, { headers: { Origin: `http://${CANARY}.evil` } });
    assertJsonError(origRes, 403, 'origin', `gateway 403 bad Origin ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });

    const siteRes = await rawHttp(port, path, { headers: { 'Sec-Fetch-Site': `cross-site` } });
    assertJsonError(siteRes, 403, 'origin', `gateway 403 Sec-Fetch-Site ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  for (const path of ['/native/archive/manifest', `/native/archive/${tocId}`]) {
    const noHdr = await rawHttp(port, path, { headers: { Range: 'bytes=0-3' } });
    assertEmptyError(noHdr, 403, 'application/octet-stream', `gateway 403 missing X-SWG-Archive ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });

    const badHdr = await rawHttp(port, path, {
      headers: { 'X-SWG-Archive': CANARY, Range: 'bytes=0-3' },
    });
    assertEmptyError(badHdr, 403, 'application/octet-stream', `gateway 403 bad X-SWG-Archive ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  // Direct createNativeApp() 403s -> FULL nativeHeaders(port).
  const direct = createNativeApp({ appDir: f.appDir, game });
  const directCases = [
    ['non-loopback remote', { remoteAddress: '192.168.1.99' }],
    ['non-loopback local', { localAddress: '0.0.0.0' }],
    ['forged host', { headers: { host: `${CANARY}:${port}` }, includeDefaultHost: false }],
    ['missing host', { includeDefaultHost: false }],
    ['foreign origin', { headers: { origin: `http://${CANARY}.invalid` } }],
    ['bad sec-fetch-site', { headers: { 'sec-fetch-site': CANARY } }],
  ];
  for (const [label, opts] of directCases) {
    const dr = await mockNativeCall(direct, { url: '/native/status.json', port, ...opts });
    assertJsonError(dr, 403, 'origin', `direct 403 ${label}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }
  const directBadArch = await mockNativeCall(direct, {
    url: '/native/archive/manifest',
    port,
    headers: { 'x-swg-archive': CANARY },
  });
  assertEmptyError(directBadArch, 403, 'application/octet-stream', 'direct 403 bad X-SWG-Archive', {
    nativePort: port,
    extraSecrets: f.secrets,
  });

  // Without a native client a bad Host on /native/ falls back to gateway baseline headers.
  const preview = await startGateway(t, { game });
  const prev403 = await rawHttp(preview.port, '/native/', {
    headers: { Host: `${CANARY}.evil:${preview.port}` },
    setDefaultHost: false,
  });
  assertJsonError(prev403, 403, 'origin', 'no native client 403 bad Host /native/', { extraSecrets: f.secrets });
});

test('HTTP 404 error responses sanitize missing/traversal/deleted paths with full nativeHeaders on /native/*', async t => {
  const f = makeFixture(t, { tag: '404' });
  const game = {
    status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: { resource: async () => null },
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });

  // Remove ephemeral.js and replace becomes-dir.js with a directory after scanApp().
  unlinkSync(join(f.appDir, 'ephemeral.js'));
  unlinkSync(join(f.appDir, 'becomes-dir.js'));
  mkdirSync(join(f.appDir, 'becomes-dir.js'));

  // Non-/native gateway() 404s.
  for (const [label, method, path, body] of [
    ['unknown GET', 'GET', `/${CANARY}/../../etc/passwd`],
    ['unknown POST', 'POST', `/api/${CANARY}`],
    ['wrong method GET /api/login', 'GET', '/api/login'],
    ['wrong method PUT /api/game-files', 'PUT', '/api/game-files'],
    ['missing visual resource', 'POST', '/api/visual', { key: `${CANARY}/${CANARY_HOST_HOME}` }],
  ]) {
    const res = body
      ? await apiPost(port, path, body)
      : await rawHttp(port, path, { method });
    assertJsonError(res, 404, 'missing', `gateway 404 ${label}`, { extraSecrets: f.secrets });
  }

  // /native/* 404s via gateway() -> FULL nativeHeaders(port).
  const nativeJson404Paths = [
    `/native/${CANARY}.mjs`,
    '/native/indices.json',
    '/native/loose.json',
    '/native/../server.js',
    '/native/cfg/../secret.txt',
    `/native/cfg/${CANARY}.cfg`,
    '/native/cfg/login.cfg',
    '/native/ephemeral.js',
    '/native/becomes-dir.js',
  ];
  for (const path of nativeJson404Paths) {
    const res = await rawHttp(port, path);
    assertJsonError(res, 404, 'missing', `gateway 404 ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  for (const badId of [CANARY, '../manifest', '0'.repeat(32)]) {
    const res = await rawHttp(port, `/native/archive/${badId}`, {
      headers: { ...ARCHIVE_HEADER, Range: 'bytes=0-3' },
    });
    assertEmptyError(res, 404, 'application/octet-stream', `gateway 404 archive/${badId}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  // Direct createNativeApp() 404s -> FULL nativeHeaders(port).
  const direct = createNativeApp({ appDir: f.appDir, game });
  const directJson404 = await mockNativeCall(direct, { url: `/native/${CANARY}.mjs`, port });
  assertJsonError(directJson404, 404, 'missing', 'direct 404 unknown route', {
    nativePort: port,
    extraSecrets: f.secrets,
  });
  const directArch404 = await mockNativeCall(direct, {
    url: `/native/archive/${'f'.repeat(32)}`,
    port,
    headers: { 'x-swg-archive': 'range-v1', range: 'bytes=0-3' },
  });
  assertEmptyError(directArch404, 404, 'application/octet-stream', 'direct 404 unknown archive id', {
    nativePort: port,
    extraSecrets: f.secrets,
  });
});

test('HTTP 405 error responses sanitize non-GET methods with full nativeHeaders on /native/*', async t => {
  const f = makeFixture(t, { tag: '405' });
  const game = {
    status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });
  const { tocId } = await fetchArchiveIds(port);
  const direct = createNativeApp({ appDir: f.appDir, game });

  const methods = ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'];
  const paths = [
    '/native',
    '/native/',
    '/native/config.json',
    '/native/status.json',
    '/native/udp-stats.json',
    '/native/cfg/client.cfg',
    '/native/archive/manifest',
    `/native/archive/${tocId}`,
    '/native/SwgClient.mjs',
  ];

  for (const method of methods) {
    for (const path of paths) {
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? `${CANARY} ${CANARY_HOST_HOME}` : undefined;
      const res = await rawHttp(port, path, { method, headers: ARCHIVE_HEADER, body });
      if (method === 'HEAD') {
        assertEmptyError(res, 405, 'application/json', `gateway 405 HEAD ${path}`, {
          nativePort: port,
          extraSecrets: f.secrets,
        });
      } else {
        assertJsonError(res, 405, 'method', `gateway 405 ${method} ${path}`, {
          nativePort: port,
          extraSecrets: f.secrets,
        });
      }
    }

    const dr = await mockNativeCall(direct, { url: '/native/status.json', method, port });
    assertJsonError(dr, 405, 'method', `direct 405 ${method} /native/status.json`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }
});

test('HTTP 409 error responses sanitize conflict/race/corruption paths with full nativeHeaders on /native/*', async t => {
  const f = makeFixture(t, { tag: '409' });
  let statusImpl = async () => ({ ready: true, folder: f.gameDir, edition: 'historical' });
  let requireAssetsImpl = async () => ({ edition: 'historical' });
  let recheckImpl = async () => ({ ready: true });
  const game = {
    status: (...args) => statusImpl(...args),
    requireAssets: (...args) => requireAssetsImpl(...args),
    recheck: (...args) => recheckImpl(...args),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });

  // Non-/native gateway() 409s: poisoned LoginError messages/stacks must never leak.
  for (const code of ['gameFiles', 'notReady', 'target', 'range', 'expired', 'cooldown', 'clock', 'noFloor']) {
    requireAssetsImpl = async () => { throw makePoisonedLoginError(code); };
    const res = await apiPost(port, '/api/preview', {});
    assertJsonError(res, 409, code, `gateway 409 LoginError(${code})`, { extraSecrets: f.secrets });
  }

  requireAssetsImpl = async () => ({ edition: 'historical' });
  const edMismatch = await apiPost(port, '/api/preview', {}, {
    headers: { 'X-Visual-Edition': CANARY },
  });
  assertJsonError(edMismatch, 400, 'noScene', 'gateway 400 x-visual-edition mismatch', {
    extraSecrets: f.secrets,
  });

  // Busy 409 while choosing (recheck) is in flight.
  const recheckEntered = Promise.withResolvers();
  const recheckGate = Promise.withResolvers();
  recheckImpl = () => {
    recheckEntered.resolve();
    return recheckGate.promise;
  };
  const firstRecheck = apiPost(port, '/api/game-files', { action: 'recheck' });
  await recheckEntered.promise;
  const busyRes = await apiPost(port, '/api/preview', {});
  assertJsonError(busyRes, 409, 'busy', 'gateway 409 busy during recheck', { extraSecrets: f.secrets });
  recheckGate.resolve({ ready: true });
  await firstRecheck;

  // /native/* 409s via gateway() -> FULL nativeHeaders(port).
  statusImpl = async () => ({ ready: false, folder: f.gameDir, edition: 'historical', leak: CANARY });
  assertJsonError(
    await rawHttp(port, '/native/cfg/client.cfg'),
    409,
    'gameFiles',
    'gateway 409 cfg not ready',
    { nativePort: port, extraSecrets: f.secrets },
  );
  assertJsonError(
    await rawHttp(port, '/native/archive/manifest', { headers: ARCHIVE_HEADER }),
    409,
    'gameFiles',
    'gateway 409 manifest not ready',
    { nativePort: port, extraSecrets: f.secrets },
  );
  assertEmptyError(
    await rawHttp(port, `/native/archive/${'a'.repeat(32)}`, { headers: { ...ARCHIVE_HEADER, Range: 'bytes=0-3' } }),
    409,
    'application/octet-stream',
    'gateway 409 archive read not ready',
    { nativePort: port, extraSecrets: f.secrets },
  );

  // game.status() throwing on config.json / status.json -> caught as 409 { error: 'selection' }.
  statusImpl = async () => { throw makePoisonedError('status-fail'); };
  for (const path of ['/native/config.json', '/native/status.json']) {
    const res = await rawHttp(port, path);
    assertJsonError(res, 409, 'selection', `gateway 409 selection throw ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  // Restore ready state, obtain valid archive id, then test stale X-SWG-Boot & tampered archive.
  statusImpl = async () => ({ ready: true, folder: f.gameDir, edition: 'historical' });
  const { tocId } = await fetchArchiveIds(port);
  assertJsonError(
    await rawHttp(port, '/native/cfg/client.cfg', { headers: { 'X-SWG-Boot': CANARY } }),
    409,
    'selection',
    'gateway 409 stale X-SWG-Boot cfg',
    { nativePort: port, extraSecrets: f.secrets },
  );
  assertEmptyError(
    await rawHttp(port, '/native/archive/manifest', { headers: { ...ARCHIVE_HEADER, 'X-SWG-Boot': CANARY } }),
    409,
    'application/octet-stream',
    'gateway 409 stale X-SWG-Boot manifest',
    { nativePort: port, extraSecrets: f.secrets },
  );

  // Mutate bound archive after manifest creation -> 409 binary empty body.
  writeFileSync(join(f.gameDir, 'sku0_client.toc'), Buffer.concat([f.toc, Buffer.from(CANARY)]));
  assertEmptyError(
    await rawHttp(port, `/native/archive/${tocId}`, { headers: { ...ARCHIVE_HEADER, Range: 'bytes=0-3' } }),
    409,
    'application/octet-stream',
    'gateway 409 archive mutated after bind',
    { nativePort: port, extraSecrets: f.secrets },
  );

  // Fresh gateway seeing tampered archive during catalog build -> 409 { error: 'archives' }.
  const badCat = await startGateway(t, { game, native: { appDir: f.appDir } });
  assertJsonError(
    await rawHttp(badCat.port, '/native/archive/manifest', { headers: ARCHIVE_HEADER }),
    409,
    'archives',
    'gateway 409 corrupt catalog pins',
    { nativePort: badCat.port, extraSecrets: f.secrets },
  );

  // Direct createNativeApp() 409 when selection() changes mid-readLaunch.
  let toggle = 0;
  const otherDir = join(f.gameDir, '..', 'other-game');
  cpSync(f.gameDir, otherDir, { recursive: true });
  const racingDirect = createNativeApp({
    appDir: f.appDir,
    game: {
      status: async () => ({
        ready: true,
        folder: ++toggle % 2 === 0 ? otherDir : f.gameDir,
        edition: 'historical',
      }),
    },
  });
  const raceRes = await mockNativeCall(racingDirect, { url: '/native/config.json', port });
  assertJsonError(raceRes, 409, 'selection', 'direct 409 selection race', {
    nativePort: port,
    extraSecrets: f.secrets,
  });
});

test('HTTP 416 error responses sanitize invalid Range headers with full nativeHeaders on /native/*', async t => {
  const f = makeFixture(t, { tag: '416' });
  const game = {
    status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });
  const { treId } = await fetchArchiveIds(port);
  const direct = createNativeApp({ appDir: f.appDir, game });
  const dMan = await mockNativeCall(direct, {
    url: '/native/archive/manifest',
    port,
    headers: { 'x-swg-archive': 'range-v1' },
  });
  const dTreId = JSON.parse(dMan.body.toString('utf8')).files[1].id;

  // /native/cfg/client.cfg invalid Range -> 416 text/plain empty body + Content-Range.
  for (const range of ['bytes=10-5', 'bytes=999999-', 'bytes=0-1,2-3', `${CANARY}=0-1`]) {
    const res = await rawHttp(port, '/native/cfg/client.cfg', { headers: { Range: range } });
    assertEmptyError(res, 416, 'text/plain', `gateway 416 cfg Range=${range}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
    assert.equal(getHeader(res.headers, 'content-range'), `bytes */${f.cfgLen}`);
  }

  // /native/archive/manifest rejects any Range with 416 binary.
  const manRange = await rawHttp(port, '/native/archive/manifest', {
    headers: { ...ARCHIVE_HEADER, Range: `bytes=0-10;${CANARY}` },
  });
  assertEmptyError(manRange, 416, 'application/octet-stream', 'gateway 416 manifest Range', {
    nativePort: port,
    extraSecrets: f.secrets,
  });

  // /native/archive/<id> invalid/missing/oversized Range -> 416 binary + Content-Range.
  for (const range of [undefined, `bytes=0-${MAX_RANGE}`, 'bytes=10-5', 'bytes=0-', CANARY]) {
    const headers = range === undefined ? ARCHIVE_HEADER : { ...ARCHIVE_HEADER, Range: range };
    const res = await rawHttp(port, `/native/archive/${treId}`, { headers });
    assertEmptyError(res, 416, 'application/octet-stream', `gateway 416 archive Range=${String(range)}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
    assert.equal(getHeader(res.headers, 'content-range'), `bytes */${f.tre.length}`);
  }

  const direct416 = await mockNativeCall(direct, {
    url: `/native/archive/${dTreId}`,
    port,
    headers: { 'x-swg-archive': 'range-v1', range: CANARY },
  });
  assertEmptyError(direct416, 416, 'application/octet-stream', 'direct 416 archive Range', {
    nativePort: port,
    extraSecrets: f.secrets,
  });
  assert.equal(getHeader(direct416.headers, 'content-range'), `bytes */${f.tre.length}`);
});

test('HTTP 500 error responses sanitize arbitrary throws across gateway() non-/native and /native/* paths', async t => {
  const f = makeFixture(t, { tag: '500' });
  let statusImpl = async () => ({ ready: true, folder: f.gameDir, edition: 'historical' });
  let requireAssetsImpl = async () => ({ edition: 'historical' });
  let resourceImpl = async () => null;
  let recheckImpl = async () => ({ ready: true });
  const game = {
    status: (...args) => statusImpl(...args),
    requireAssets: (...args) => requireAssetsImpl(...args),
    assets: { resource: (...args) => resourceImpl(...args) },
    recheck: (...args) => recheckImpl(...args),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });
  const { tocId } = await fetchArchiveIds(port);

  // Non-/native gateway() 500s across Error subclasses and non-Error thrown values.
  const thrownValues = [
    ['Error', () => makePoisonedError('db-boom', Error, 'EACCES')],
    ['TypeError', () => makePoisonedError('cannot-read', TypeError, 'EINVAL')],
    ['raw string', () => `${CANARY} ${CANARY_HOST_HOME}\n    ${CANARY_STACK_FRAME}`],
    ['plain object', () => ({ message: CANARY, path: CANARY_HOST_MNT, stack: CANARY_STACK_FRAME })],
    ['null', () => null],
  ];
  for (const [label, makeErr] of thrownValues) {
    statusImpl = async () => { throw makeErr(); };
    const res = await apiPost(port, '/api/game-files', { action: 'status' });
    assertJsonError(res, 500, 'internal', `gateway 500 /api/game-files status (${label})`, {
      extraSecrets: f.secrets,
    });
  }

  statusImpl = async () => ({ ready: true, folder: f.gameDir, edition: 'historical' });
  requireAssetsImpl = async () => { throw makePoisonedError('assets-boom', Error, 'ENOENT'); };
  assertJsonError(
    await apiPost(port, '/api/preview', {}),
    500,
    'internal',
    'gateway 500 /api/preview requireAssets throw',
    { extraSecrets: f.secrets },
  );

  resourceImpl = async () => { throw makePoisonedError('resource-boom', Error, 'EPERM'); };
  assertJsonError(
    await apiPost(port, '/api/visual', { key: 'x' }),
    500,
    'internal',
    'gateway 500 /api/visual resource throw',
    { extraSecrets: f.secrets },
  );

  recheckImpl = async () => { throw makePoisonedError('recheck-boom'); };
  assertJsonError(
    await apiPost(port, '/api/game-files', { action: 'recheck' }),
    500,
    'internal',
    'gateway 500 /api/game-files recheck throw',
    { extraSecrets: f.secrets },
  );

  // /native/* uncaught throw paths (selection() at lib/native-app.js:416,437,444) sanitized by gateway()
  // with full nativeHeaders(port) (COOP/COEP/CORP/strict CSP).
  statusImpl = async () => { throw makePoisonedError('native-selection-boom'); };
  // The native routes answer a failed selection() themselves with 409 {error:'selection'}, as
  // config.json does (fa14f679). None may leak a path or secret.
  for (const [path, headers, status, code] of [
    ['/native/cfg/client.cfg', {}, 409, 'selection'],
    ['/native/archive/manifest', ARCHIVE_HEADER, 409, 'selection'],
  ]) {
    const res = await rawHttp(port, path, { headers });
    assertJsonError(res, status, code, `gateway ${status} uncaught ${path}`, {
      nativePort: port,
      extraSecrets: f.secrets,
    });
  }

  {
    const path = `/native/archive/${tocId}`;
    const res = await rawHttp(port, path, { headers: { ...ARCHIVE_HEADER, Range: 'bytes=0-3' } });
    assert.equal(res.status, 409, `${path}: status`);
    assert.equal(res.body.length, 0, `${path}: empty binary body`);
    assertSanitizedHeaders(res.headers, path, f.secrets);
  }

  // createNativeApp() itself now answers a failed selection() on the cfg route (fa14f679), sanitized.
  const direct = createNativeApp({ appDir: f.appDir, game });
  const dr = await mockNativeCall(direct, { url: '/native/cfg/client.cfg', port });
  assert.equal(dr.status, 409);
  assert.equal(dr.body.toString('utf8').includes(CANARY), false);
  assert.deepEqual(JSON.parse(dr.body.toString('utf8')), { error: 'selection' });
});

test('HTTP 503 error responses sanitize missing catalog across gateway() and createNativeApp() with full nativeHeaders', async t => {
  const f = makeFixture(t, { withIndices: false, tag: '503' });
  const game = {
    status: async () => ({
      ready: true,
      folder: f.gameDir,
      edition: 'historical',
      extraSecret: `${CANARY}:${CANARY_HOST_HOME}`,
      stack: CANARY_STACK_FRAME,
    }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  const { port } = await startGateway(t, { game, native: { appDir: f.appDir } });

  const gwRes = await rawHttp(port, '/native/archive/manifest', { headers: ARCHIVE_HEADER });
  assertJsonError(gwRes, 503, 'noCatalog', 'gateway 503 /native/archive/manifest', {
    nativePort: port,
    extraSecrets: f.secrets,
  });

  const direct = createNativeApp({ appDir: f.appDir, game });
  const dr = await mockNativeCall(direct, {
    url: '/native/archive/manifest',
    port,
    headers: { 'x-swg-archive': 'range-v1' },
  });
  assertJsonError(dr, 503, 'noCatalog', 'direct 503 /native/archive/manifest', {
    nativePort: port,
    extraSecrets: f.secrets,
  });
});
