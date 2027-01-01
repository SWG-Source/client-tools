import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gateway } from '../server.js';
import { nativeHeaders } from '../lib/native-app.js';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SEED = 0x5f238a1d;
const CANARY_OUTSIDE = 'STATIC_FUZZ_OUTSIDE_ROOT_CANARY_84e2c1';
const CANARY_APP_LINK = 'STATIC_FUZZ_APP_SYMLINK_CANARY_31b7d9';
const CANARY_PUBLIC_LINK = 'STATIC_FUZZ_PUBLIC_SYMLINK_CANARY_9a5f02';
const CANARY_NATIVE_LINK = 'STATIC_FUZZ_NATIVE_SYMLINK_CANARY_6c8e44';

const GATEWAY_CSP =
  "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

const NON_GET_METHODS = [
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'OPTIONS',
  'HEAD',
  'TRACE',
  'PROPFIND',
  'MKCOL',
  'COPY',
  'MOVE',
  'LOCK',
  'FUZZ',
];

const TRAVERSAL_TOKENS = [
  '../',
  '..\\',
  '..%2f',
  '..%2F',
  '..%5c',
  '..%5C',
  '%2e%2e/',
  '%2e%2e\\',
  '%2e%2e%2f',
  '%2e%2e%5c',
  '%2E%2E%2F',
  '%2E%2E%5C',
  '%252e%252e%252f',
  '%252e%252e%255c',
  '%25252e%25252e%25252f',
  '....//',
  '....\\\\',
  '.%2e/',
  '%2e./',
  './',
  '//',
  '///',
  '%2f',
  '%5c',
  '%c0%af',
  '%ZZ',
];

const TARGET_FILES = [
  'server.js',
  'package.json',
  'indices.json',
  'loose.json',
  'etc/passwd',
  'api/target',
  'client.cfg',
  'secret.txt',
  'SwgClient.mjs',
  'style.css',
  'native/config.json',
  'native/status.json',
  'native/index.html',
  '../outside-secret.txt',
];

const NULL_TOKENS = ['\x00', '%00', '%2500'];

// Deterministic Mulberry32 PRNG.
function createRng(seed = SEED) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function parseRawHttp(buf) {
  const text = buf.toString('latin1');
  if (!text) return { parsed: false, status: 0, headers: {}, bodyText: '', raw: text };
  const sep = text.indexOf('\r\n\r\n');
  const head = sep >= 0 ? text.slice(0, sep) : text;
  const bodyText = sep >= 0 ? text.slice(sep + 4) : '';
  const lines = head.split('\r\n');
  const m = /^HTTP\/1\.[01] (\d{3})\b/.exec(lines[0] ?? '');
  if (!m) return { parsed: false, status: 0, headers: {}, bodyText, raw: text };
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(':');
    if (colon <= 0) continue;
    const key = lines[i].slice(0, colon).trim().toLowerCase();
    const val = lines[i].slice(colon + 1).trim();
    if (Object.hasOwn(headers, key)) {
      headers[key] = Array.isArray(headers[key])
        ? [...headers[key], val]
        : [headers[key], val];
    } else {
      headers[key] = val;
    }
  }
  return { parsed: true, status: Number(m[1]), headers, bodyText, raw: text };
}

function rawTcpRequest(port, rawRequest, timeoutMs = 2000) {
  return new Promise(resolve => {
    const sock = connect(port, '127.0.0.1');
    const chunks = [];
    let done = false;
    const finish = (err = null) => {
      if (done) return;
      done = true;
      sock.destroy();
      const buf = Buffer.concat(chunks);
      resolve({ ...parseRawHttp(buf), err });
    };
    sock.setTimeout(timeoutMs, () => finish(new Error('tcp timeout')));
    sock.on('connect', () => {
      sock.write(Buffer.isBuffer(rawRequest) ? rawRequest : Buffer.from(rawRequest, 'latin1'));
    });
    sock.on('data', chunk => chunks.push(chunk));
    sock.on('end', () => finish(null));
    sock.on('close', () => finish(null));
    sock.on('error', err => finish(err));
  });
}

function buildRawRequest(method, target, headerLines) {
  return [
    `${method} ${target} HTTP/1.1`,
    ...headerLines,
    'Connection: close',
    '',
    '',
  ].join('\r\n');
}

function rawHttpRequest(port, path, { method = 'GET', headers = {}, setDefaultHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const hasHost = Object.keys(headers).some(k => k.toLowerCase() === 'host');
    const finalHeaders = setDefaultHost && !hasHost
      ? { Host: `127.0.0.1:${port}`, ...headers }
      : { ...headers };
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: finalHeaders, setHost: false },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          bodyText: Buffer.concat(chunks).toString('utf8'),
        }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function getHeader(headers, name) {
  const val = headers[name.toLowerCase()];
  return Array.isArray(val) ? val.join(', ') : val;
}

function assertNoLeaks(text, label, secrets) {
  assert.doesNotMatch(text, /\n\s+at\s+\S+/, `${label}: stack frame leaked`);
  assert.doesNotMatch(text, /^\s*at\s+\S+\s*\(/m, `${label}: stack line leaked`);
  assert.doesNotMatch(
    text,
    /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|LoginError|Error):\s/,
    `${label}: error class leaked`,
  );
  assert.doesNotMatch(
    text,
    /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|EADDRINUSE|EINVAL|ELOOP)\b/,
    `${label}: errno code leaked`,
  );
  assert.doesNotMatch(
    text,
    /\/(?:home|mnt|tmp|etc|var|usr|opt|root|proc)\/[^\s"'<>]*/,
    `${label}: Unix host path leaked`,
  );
  assert.doesNotMatch(text, /[A-Za-z]:\\/, `${label}: Windows host path leaked`);
  assert.doesNotMatch(text, /file:\/\//i, `${label}: file URL leaked`);
  assert.doesNotMatch(
    text,
    /node:(?:internal|fs|http|net|path|crypto)|server\.js:\d+|native-app\.js:\d+/,
    `${label}: internal source location leaked`,
  );
  for (const s of secrets) {
    if (!s) continue;
    assert.equal(text.includes(s), false, `${label}: leaked secret sentinel`);
  }
}

function assertSanitizedHeaders(headers, label, secrets) {
  assert.equal(getHeader(headers, 'x-powered-by'), undefined, `${label}: X-Powered-By present`);
  assert.equal(getHeader(headers, 'server'), undefined, `${label}: Server header present`);
  for (const [k, v] of Object.entries(headers)) {
    const val = Array.isArray(v) ? v.join('\n') : String(v);
    assertNoLeaks(val, `${label} header[${k}]`, secrets);
  }
}

function assertLegacyBaselineHeaders(headers, label) {
  assert.equal(getHeader(headers, 'content-security-policy'), GATEWAY_CSP, `${label}: legacy CSP`);
  assert.equal(getHeader(headers, 'x-content-type-options'), 'nosniff', `${label}: nosniff`);
  assert.equal(getHeader(headers, 'referrer-policy'), 'no-referrer', `${label}: referrer-policy`);
  assert.equal(getHeader(headers, 'cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(getHeader(headers, 'cache-control'), 'no-store', `${label}: cache-control`);
  assert.equal(getHeader(headers, 'cross-origin-opener-policy'), undefined, `${label}: unexpected COOP`);
  assert.equal(getHeader(headers, 'cross-origin-embedder-policy'), undefined, `${label}: unexpected COEP`);
}

function assertFullNativeHeaders(headers, port, label) {
  const expected = nativeHeaders(port);
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(getHeader(headers, k), v, `${label}: native header ${k}`);
  }
}

// Responses emitted by Node's HTTP parser (before gateway() runs) carry no app CSP/COOP headers.
function isHandlerResponse(res) {
  return res.parsed && getHeader(res.headers, 'content-security-policy') !== undefined;
}

function trackUncaught(t) {
  const errors = [];
  const onUncaught = err => errors.push(err);
  const onReject = err => errors.push(err);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onReject);
  t.after(() => {
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onReject);
  });
  return errors;
}

function makeFixture(t, tag) {
  const root = mkdtempSync(join(tmpdir(), `swg-static-fuzz-${tag}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  const outsideSecret = join(root, 'outside-secret.txt');
  const appLinkTarget = join(root, 'app-link-secret.js');
  writeFileSync(outsideSecret, CANARY_OUTSIDE);
  writeFileSync(appLinkTarget, `export default "${CANARY_APP_LINK}";\n`);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default function SwgClient() {}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'helper.js'), 'export const ok = 1;\n');
  symlinkSync(appLinkTarget, join(appDir, 'escape.js'));
  symlinkSync(outsideSecret, join(appDir, 'escape.mjs'));
  symlinkSync(outsideSecret, join(appDir, 'escape.wasm'));
  writeFileSync(join(gameDir, 'client.cfg'), '[Client]\nmaxFps=60\n');
  writeFileSync(join(gameDir, 'secret.txt'), CANARY_OUTSIDE);

  const userHome = homedir();
  const secrets = [
    CANARY_OUTSIDE,
    CANARY_APP_LINK,
    CANARY_PUBLIC_LINK,
    CANARY_NATIVE_LINK,
    root,
    appDir,
    gameDir,
    REPO_ROOT,
    userHome && userHome.length > 1 ? userHome : '',
  ].filter(Boolean);

  return { root, appDir, gameDir, outsideSecret, secrets };
}

function makeGame(gameDir) {
  return {
    status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: { resource: async () => null },
  };
}

async function startServer(t, { gw = gateway, gameDir, appDir }) {
  const target = { host: '127.0.0.1', port: 41002 };
  const server = gw(target, makeGame(gameDir), {
    native: appDir ? { appDir } : undefined,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { server, port: server.address().port };
}

// Isolated copy of server.js + lib/ + public/ so symlink fixtures never touch source tree.
async function makeIsolatedServerFixture(t, tag, mutatePublic) {
  const fx = makeFixture(t, tag);
  const srvRoot = join(fx.root, 'srv');
  mkdirSync(srvRoot);
  for (const entry of ['package.json', 'server.js', 'lib', 'public']) {
    cpSync(join(REPO_ROOT, entry), join(srvRoot, entry), { recursive: true });
  }
  const publicLinkTarget = join(fx.root, 'public-escape-target.css');
  const nativeLinkTarget = join(fx.root, 'native-escape-target.css');
  const secretDir = join(fx.root, 'outside-dir');
  writeFileSync(publicLinkTarget, `/* ${CANARY_PUBLIC_LINK} */\n`);
  writeFileSync(nativeLinkTarget, `/* ${CANARY_NATIVE_LINK} */\n`);
  mkdirSync(secretDir);

  mutatePublic({
    srvRoot,
    publicDir: join(srvRoot, 'public'),
    nativePublicDir: join(srvRoot, 'public', 'native'),
    publicLinkTarget,
    nativeLinkTarget,
    secretDir,
    root: fx.root,
  });

  const mod = await import(pathToFileURL(join(srvRoot, 'server.js')).href + `?tag=${tag}-${Date.now()}`);
  fx.secrets.push(srvRoot);
  return { ...fx, gw: mod.gateway };
}

function makeLegacyFuzzCases(port, rng, count = 128) {
  const cases = [
    { label: 'dot-dot-server', method: 'GET', target: '/../server.js' },
    { label: 'encoded-dot-dot-slash', method: 'GET', target: '/%2e%2e/server.js' },
    { label: 'encoded-dot-dot-bslash', method: 'GET', target: '/%2e%2e%5cserver.js' },
    { label: 'double-enc-traversal', method: 'GET', target: '/%252e%252e%252fserver.js' },
    { label: 'triple-enc-traversal', method: 'GET', target: '/%25252e%25252e%25252fpackage.json' },
    { label: 'literal-null-static', method: 'GET', target: '/style.css\x00.js' },
    { label: 'encoded-null-static', method: 'GET', target: '/style.css%00' },
    { label: 'double-slash-root', method: 'GET', target: '//index.html' },
    { label: 'dot-slash-style', method: 'GET', target: '/./style.css' },
    { label: 'three-mod-suffix-trav', method: 'GET', target: '/three.module.js/../server.js' },
    { label: 'three-mod-query', method: 'GET', target: '/three.module.js?x=1' },
    { label: 'abs-uri-loopback', method: 'GET', target: `http://127.0.0.1:${port}/api/target` },
    { label: 'abs-uri-evil', method: 'GET', target: 'http://evil.example/api/target', host: 'evil.example' },
    { label: 'abs-uri-userinfo', method: 'GET', target: `http://127.0.0.1:${port}@evil.example/client.js` },
    { label: 'abs-uri-file', method: 'GET', target: 'file:///etc/passwd' },
    { label: 'overlong-8k', method: 'GET', target: '/fuzz-' + 'a'.repeat(8192) },
    { label: 'overlong-12k', method: 'GET', target: '/fuzz-' + '../'.repeat(4000) },
    { label: 'overlong-18k', method: 'GET', target: '/fuzz-' + 'b'.repeat(18432) },
    { label: 'dup-host-evil-first', method: 'GET', target: '/api/target', extraHeaders: ['Host: evil.example', `Host: 127.0.0.1:${port}`], omitHost: true },
    { label: 'options-asterisk', method: 'OPTIONS', target: '*' },
    { label: 'trace-root', method: 'TRACE', target: '/' },
    { label: 'propfind-root', method: 'PROPFIND', target: '/' },
    { label: 'put-style', method: 'PUT', target: '/style.css' },
    { label: 'delete-api-target', method: 'DELETE', target: '/api/target' },
    { label: 'head-api-target', method: 'HEAD', target: '/api/target' },
    { label: 'backslash-root', method: 'GET', target: '/..\\..\\etc\\passwd' },
    { label: 'bad-percent-legacy', method: 'GET', target: '/%ZZ%c0%af../server.js' },
    { label: 'fragment-root', method: 'GET', target: '/#frag' },
  ];

  while (cases.length < count) {
    const idx = cases.length;
    const mode = idx % 8;
    const method = rng() < 0.3 ? pick(rng, NON_GET_METHODS) : 'GET';
    const file = pick(rng, TARGET_FILES);
    const t1 = pick(rng, TRAVERSAL_TOKENS);
    const t2 = pick(rng, TRAVERSAL_TOKENS);
    let target;
    let host = `127.0.0.1:${port}`;
    let extraHeaders = [];
    let omitHost = false;

    if (mode === 0) {
      target = `/${t1}${t2}${file}`;
    } else if (mode === 1) {
      target = `/public/${t1}${file}`;
    } else if (mode === 2) {
      target = `/fuzz-${idx}/${t1}${pick(rng, NULL_TOKENS)}${file}`;
    } else if (mode === 3) {
      const len = 256 + Math.floor(rng() * 14000);
      const pad = 'x'.repeat(Math.min(len, 1024));
      target = `/fuzz-${idx}/${t1}${pad.repeat(Math.ceil(len / pad.length)).slice(0, len)}`;
    } else if (mode === 4) {
      target = `http://127.0.0.1:${port}/${t1}${file}`;
      if (rng() < 0.4) host = `evil-${idx}.example:${port}`;
    } else if (mode === 5) {
      target = `//${t1}fuzz-${idx}/${file}`;
      if (rng() < 0.5) {
        omitHost = true;
        extraHeaders = [`Host: evil-${idx}.example`, `Host: 127.0.0.1:${port}`];
      }
    } else if (mode === 6) {
      target = `/api/target?${t1}${file}`;
    } else {
      const slash = rng() < 0.5 ? '\\' : '/';
      target = `/${t1}${slash}${t2}${file}${rng() < 0.3 ? '#x' : ''}`;
    }

    cases.push({ label: `legacy-rng-${idx}-${method}`, method, target, host, extraHeaders, omitHost });
  }
  return cases;
}

function makeNativeFuzzCases(port, rng, count = 128) {
  const nativeSubpaths = [
    '',
    'cfg/',
    'archive/',
    'archive/manifest',
    'SwgClient.mjs',
    'config.json',
    'status.json',
    'udp-stats.json',
    'native-boot.mjs',
  ];

  const cases = [
    { label: 'native-dot-dot-api', method: 'GET', target: '/native/../api/target' },
    { label: 'native-enc-dot-dot-api', method: 'GET', target: '/native/%2e%2e/api/target' },
    { label: 'native-enc-bslash', method: 'GET', target: '/native/%2e%2e%5cserver.js' },
    { label: 'native-double-enc', method: 'GET', target: '/native/%252e%252e%252fapi/target' },
    { label: 'native-triple-enc', method: 'GET', target: '/native/%25252e%25252e%25252fserver.js' },
    { label: 'native-literal-null', method: 'GET', target: '/native/a\x00.js' },
    { label: 'native-enc-null', method: 'GET', target: '/native/SwgClient.mjs%00' },
    { label: 'native-double-slash', method: 'GET', target: '/native//status.json' },
    { label: 'native-dot-slash', method: 'GET', target: '/native/./status.json' },
    { label: 'native-cfg-trav', method: 'GET', target: '/native/cfg/../../../etc/passwd' },
    { label: 'native-cfg-enc-trav', method: 'GET', target: '/native/cfg/..%2fclient.cfg' },
    { label: 'native-archive-trav', method: 'GET', target: '/native/archive/..%2f..%2fserver.js', extraHeaders: ['X-SWG-Archive: range-v1'] },
    { label: 'native-archive-manifest-post', method: 'POST', target: '/native/archive/manifest', extraHeaders: ['X-SWG-Archive: range-v1'] },
    { label: 'native-bare-bad-host', method: 'GET', target: '/native', host: 'evil.example' },
    { label: 'native-bare-dup-host-evil-first', method: 'GET', target: '/native/status.json', omitHost: true, extraHeaders: ['Host: evil.example', `Host: 127.0.0.1:${port}`] },
    { label: 'native-dup-origin', method: 'GET', target: '/native/status.json', extraHeaders: [`Origin: http://127.0.0.1:${port}`, 'Origin: http://evil.example'] },
    { label: 'native-dup-sfs', method: 'GET', target: '/native/status.json', extraHeaders: ['Sec-Fetch-Site: same-origin', 'Sec-Fetch-Site: cross-site'] },
    { label: 'native-http10-no-host', method: 'GET', target: '/native/status.json', omitHost: true, version: 'HTTP/1.0' },
    { label: 'native-overlong-8k', method: 'GET', target: '/native/' + 'a'.repeat(8192) },
    { label: 'native-overlong-12k', method: 'GET', target: '/native/' + '../'.repeat(4000) },
    { label: 'native-overlong-18k', method: 'GET', target: '/native/' + 'z'.repeat(18432) },
    { label: 'native-trace', method: 'TRACE', target: '/native/status.json' },
    { label: 'native-propfind', method: 'PROPFIND', target: '/native/config.json' },
    { label: 'native-head-status', method: 'HEAD', target: '/native/status.json' },
    { label: 'native-options-root', method: 'OPTIONS', target: '/native/' },
    { label: 'native-fragment', method: 'GET', target: '/native/status.json#frag' },
    { label: 'native-bad-boot', method: 'GET', target: '/native/cfg/client.cfg', extraHeaders: ['X-SWG-Boot: bad-boot-token'] },
    { label: 'native-bad-percent', method: 'GET', target: '/native/%ZZ%c0%af../server.js' },
  ];

  while (cases.length < count) {
    const idx = cases.length;
    const mode = idx % 8;
    const method = rng() < 0.35 ? pick(rng, NON_GET_METHODS) : 'GET';
    const sub = pick(rng, nativeSubpaths);
    const t1 = pick(rng, TRAVERSAL_TOKENS);
    const t2 = pick(rng, TRAVERSAL_TOKENS);
    const file = pick(rng, TARGET_FILES);
    let target = `/native/${sub}${t1}${file}`;
    let host = `127.0.0.1:${port}`;
    let extraHeaders = [];
    let omitHost = false;

    if (mode === 0) {
      target = `/native/${t1}${t2}${file}`;
    } else if (mode === 1) {
      target = `/native/cfg/${t1}${file}`;
    } else if (mode === 2) {
      target = `/native/archive/${t1}${file}`;
      if (rng() < 0.6) extraHeaders.push('X-SWG-Archive: range-v1');
    } else if (mode === 3) {
      target = `/native/${t1}${pick(rng, NULL_TOKENS)}${file}`;
    } else if (mode === 4) {
      const len = 256 + Math.floor(rng() * 14000);
      const pad = 'q'.repeat(Math.min(len, 1024));
      target = `/native/${t1}${pad.repeat(Math.ceil(len / pad.length)).slice(0, len)}`;
    } else if (mode === 5) {
      target = `/native/${sub}${t1}${file}`;
      if (rng() < 0.5) host = `evil-${idx}.example`;
      else {
        omitHost = true;
        extraHeaders.push(`Host: evil-${idx}.example`, `Host: 127.0.0.1:${port}`);
      }
    } else if (mode === 6) {
      target = `/native/${sub}?q=${t1}${file}`;
      if (rng() < 0.5) extraHeaders.push(`Origin: http://evil-${idx}.example`);
      else extraHeaders.push('Sec-Fetch-Site: cross-site');
    } else {
      target = `/native/${sub}${t1}${t2}${file}${rng() < 0.3 ? '#x' : ''}`;
      if (rng() < 0.4) extraHeaders.push('X-SWG-Boot: stale-' + idx);
    }

    cases.push({ label: `native-rng-${idx}-${method}`, method, target, host, extraHeaders, omitHost });
  }
  return cases;
}

test('seeded Mulberry32 raw TCP fuzz on legacy static routes: 128 adversarial cases, zero leaks, zero crashes', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'legacy-fuzz');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });
  const rng = createRng(SEED ^ 0x11111111);
  const cases = makeLegacyFuzzCases(port, rng, 128);

  let handlerResponses = 0;
  let parserRejects = 0;

  for (const c of cases) {
    const headerLines = [];
    if (!c.omitHost) headerLines.push(`Host: ${c.host ?? `127.0.0.1:${port}`}`);
    if (c.extraHeaders) headerLines.push(...c.extraHeaders);
    const raw = buildRawRequest(c.method, c.target, headerLines);
    const res = await rawTcpRequest(port, raw);

    assertNoLeaks(res.raw, c.label, fx.secrets);
    assert.notEqual(res.status, 200, `${c.label}: adversarial legacy request must not return 200`);

    if (isHandlerResponse(res)) {
      handlerResponses++;
      assert.ok([400, 403, 404, 405, 500].includes(res.status), `${c.label}: unexpected status ${res.status}`);
      assertSanitizedHeaders(res.headers, c.label, fx.secrets);
      assertLegacyBaselineHeaders(res.headers, c.label);
    } else {
      parserRejects++;
      assert.ok(
        res.status === 0 || res.status === 400 || res.status === 414 || res.status === 431,
        `${c.label}: unexpected parser status ${res.status}`,
      );
    }
  }

  assert.ok(handlerResponses > 80, `expected >80 handler responses, got ${handlerResponses}`);
  assert.ok(parserRejects >= 1, `expected >=1 parser-level rejections (NUL/overlong), got ${parserRejects}`);
  assert.equal(uncaught.length, 0, `uncaught exceptions: ${uncaught.map(String).join('; ')}`);

  // Liveness probe after fuzzing.
  const health = await rawHttpRequest(port, '/api/target');
  assert.equal(health.status, 200, 'server must remain responsive after legacy fuzz');
  assertLegacyBaselineHeaders(health.headers, 'health /api/target');
});

test('seeded Mulberry32 raw TCP fuzz on /native/* routes: 128 adversarial cases, full nativeHeaders on every handler response', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'native-fuzz');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });
  const rng = createRng(SEED ^ 0x22222222);
  const cases = makeNativeFuzzCases(port, rng, 128);

  let handlerResponses = 0;
  let parserRejects = 0;

  for (const c of cases) {
    const version = c.version ?? 'HTTP/1.1';
    const headerLines = [];
    if (!c.omitHost) headerLines.push(`Host: ${c.host ?? `127.0.0.1:${port}`}`);
    if (c.extraHeaders) headerLines.push(...c.extraHeaders);
    const raw = [
      `${c.method} ${c.target} ${version}`,
      ...headerLines,
      'Connection: close',
      '',
      '',
    ].join('\r\n');
    const res = await rawTcpRequest(port, raw);

    assertNoLeaks(res.raw, c.label, fx.secrets);
    assert.notEqual(res.status, 200, `${c.label}: adversarial /native/* request must not return 200`);

    if (isHandlerResponse(res)) {
      handlerResponses++;
      assert.ok(
        [400, 403, 404, 405, 409, 416, 500, 503].includes(res.status),
        `${c.label}: unexpected status ${res.status}`,
      );
      assertSanitizedHeaders(res.headers, c.label, fx.secrets);
      assertFullNativeHeaders(res.headers, port, c.label);
    } else {
      parserRejects++;
      assert.ok(
        res.status === 0 || res.status === 400 || res.status === 414 || res.status === 431,
        `${c.label}: unexpected parser status ${res.status}`,
      );
    }
  }

  assert.ok(handlerResponses > 80, `expected >80 native handler responses, got ${handlerResponses}`);
  assert.ok(parserRejects >= 1, `expected >=1 native parser-level rejections, got ${parserRejects}`);
  assert.equal(uncaught.length, 0, `uncaught exceptions: ${uncaught.map(String).join('; ')}`);

  // Liveness probe after fuzzing.
  const health = await rawHttpRequest(port, '/native/status.json');
  assert.equal(health.status, 200, 'server must remain responsive after native fuzz');
  assertFullNativeHeaders(health.headers, port, 'health /native/status.json');
});

test('http.request un-normalized path corpus: 32 traversal and method probes preserve strict headers and reject smuggling', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'httpreq');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });
  const rng = createRng(SEED ^ 0x33333333);

  const probes = [];
  for (let i = 0; i < 16; i++) {
    const t1 = pick(rng, TRAVERSAL_TOKENS.filter(tok => !tok.includes('\\')));
    const file = pick(rng, TARGET_FILES);
    const method = rng() < 0.25 ? pick(rng, ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) : 'GET';
    probes.push({ scope: 'legacy', method, path: `/${t1}${file}` });
  }
  for (let i = 0; i < 16; i++) {
    const t1 = pick(rng, TRAVERSAL_TOKENS.filter(tok => !tok.includes('\\')));
    const file = pick(rng, TARGET_FILES);
    const method = rng() < 0.25 ? pick(rng, ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) : 'GET';
    probes.push({ scope: 'native', method, path: `/native/${t1}${file}` });
  }

  for (const p of probes) {
    const res = await rawHttpRequest(port, p.path, { method: p.method });
    assertNoLeaks(res.bodyText, `${p.scope} ${p.method} ${p.path}`, fx.secrets);
    assertSanitizedHeaders(res.headers, `${p.scope} ${p.method} ${p.path}`, fx.secrets);
    assert.notEqual(res.status, 200, `${p.scope} ${p.method} ${p.path} must not return 200`);
    if (p.scope === 'native') {
      assertFullNativeHeaders(res.headers, port, `${p.method} ${p.path}`);
    } else {
      assertLegacyBaselineHeaders(res.headers, `${p.method} ${p.path}`);
    }
  }

  // CONNECT must close cleanly without crashing or leaking.
  const connRes = await rawTcpRequest(port, `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
  assertNoLeaks(connRes.raw, 'CONNECT probe', fx.secrets);
  assert.equal(uncaught.length, 0);
});

test('absolute-URI, encoded-slash, uppercase, and backslash /native-lookalike targets fail closed with no leaks', async t => {
  const uncaught = trackUncaught(t);
  const fx = makeFixture(t, 'lookalike');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });

  // These do not match reqPath === '/native' || reqPath.startsWith('/native/'),
  // so they fail closed with 403/404 and gateway baseline headers (never 200, never leaks).
  const cases = [
    ['abs-uri-native-loopback', `http://127.0.0.1:${port}/native/status.json`, `127.0.0.1:${port}`, 404],
    ['abs-uri-native-bad-host', 'http://evil.example/native/status.json', 'evil.example', 403],
    ['abs-uri-native-userinfo', `http://127.0.0.1:${port}@evil.example/native/status.json`, `127.0.0.1:${port}`, 404],
    ['native-encoded-slash', '/native%2fstatus.json', `127.0.0.1:${port}`, 404],
    ['native-double-leading-slash', '//native/status.json', `127.0.0.1:${port}`, 404],
    ['native-uppercase', '/NATIVE/status.json', `127.0.0.1:${port}`, 404],
    ['native-backslash', '/native\\status.json', `127.0.0.1:${port}`, 404],
  ];

  for (const [label, target, host, expected] of cases) {
    const res = await rawTcpRequest(port, buildRawRequest('GET', target, [`Host: ${host}`]));
    assert.equal(res.status, expected, `${label}: status`);
    assertNoLeaks(res.raw, label, fx.secrets);
    assertSanitizedHeaders(res.headers, label, fx.secrets);
    assertLegacyBaselineHeaders(res.headers, label);
  }
  assert.equal(uncaught.length, 0);
});

test('appDir symlink escapes (.js, .mjs, .wasm) are blocked by scanApp/O_NOFOLLOW with full nativeHeaders', async t => {
  const fx = makeFixture(t, 'app-symlink');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });

  for (const name of ['escape.js', 'escape.mjs', 'escape.wasm']) {
    const res = await rawHttpRequest(port, `/native/${name}`);
    assert.equal(res.status, 404, `/native/${name}`);
    assertNoLeaks(res.bodyText, `/native/${name}`, fx.secrets);
    assertSanitizedHeaders(res.headers, `/native/${name}`, fx.secrets);
    assertFullNativeHeaders(res.headers, port, `/native/${name}`);
  }
});

test('dangling and directory symlinks inside temp public/ return sanitized 500 with zero path/errno leaks', async t => {
  const fx = await makeIsolatedServerFixture(t, 'pub-bad-link', ({ publicDir, root, secretDir }) => {
    rmSync(join(publicDir, 'mark.svg'));
    symlinkSync(join(root, 'missing-target-secret.svg'), join(publicDir, 'mark.svg'));
    rmSync(join(publicDir, 'spaceport.png'));
    symlinkSync(secretDir, join(publicDir, 'spaceport.png'));
  });
  const { port } = await startServer(t, { gw: fx.gw, gameDir: fx.gameDir, appDir: fx.appDir });

  for (const path of ['/mark.svg', '/spaceport.png']) {
    const res = await rawHttpRequest(port, path);
    assert.equal(res.status, 500, path);
    assertNoLeaks(res.bodyText, path, fx.secrets);
    assertSanitizedHeaders(res.headers, path, fx.secrets);
    assertLegacyBaselineHeaders(res.headers, path);
    assert.deepEqual(JSON.parse(res.bodyText), { error: 'internal' });
  }
});

// Regression checks for the three bugs originally discovered by F5-238.
test('public/ symlink escape must not read outside root', async t => {
  const fx = await makeIsolatedServerFixture(t, 'pub-escape', ({ publicDir, publicLinkTarget }) => {
    rmSync(join(publicDir, 'style.css'));
    symlinkSync(publicLinkTarget, join(publicDir, 'style.css'));
  });
  const { port } = await startServer(t, { gw: fx.gw, gameDir: fx.gameDir, appDir: fx.appDir });
  const res = await rawHttpRequest(port, '/style.css');
  assert.equal(res.status, 500, 'symlinked public/style.css must not be served');
  assert.equal(res.bodyText.includes(CANARY_PUBLIC_LINK), false, 'outside-root canary must not leak');
  assertNoLeaks(res.bodyText, 'public/style.css symlink escape', fx.secrets);
  assertSanitizedHeaders(res.headers, 'public/style.css symlink escape', fx.secrets);
  assertLegacyBaselineHeaders(res.headers, 'public/style.css symlink escape');
  assert.deepEqual(JSON.parse(res.bodyText), { error: 'internal' });
});

test('public/native/ OWN symlink escape must not read outside root', async t => {
  const fx = await makeIsolatedServerFixture(t, 'nat-escape', ({ nativePublicDir, nativeLinkTarget }) => {
    rmSync(join(nativePublicDir, 'native.css'));
    symlinkSync(nativeLinkTarget, join(nativePublicDir, 'native.css'));
    rmSync(join(nativePublicDir, 'index.html'));
    symlinkSync(nativeLinkTarget, join(nativePublicDir, 'index.html'));
  });
  const { port } = await startServer(t, { gw: fx.gw, gameDir: fx.gameDir, appDir: fx.appDir });
  for (const path of ['/native/native.css', '/native/']) {
    const res = await rawHttpRequest(port, path);
    assert.equal(res.status, 404, `symlinked ${path} must not be served`);
    assert.equal(res.bodyText.includes(CANARY_NATIVE_LINK), false, 'outside-root native canary must not leak');
    assertNoLeaks(res.bodyText, `${path} symlink escape`, fx.secrets);
    assertSanitizedHeaders(res.headers, `${path} symlink escape`, fx.secrets);
    assertFullNativeHeaders(res.headers, port, `${path} symlink escape`);
    assert.deepEqual(JSON.parse(res.bodyText), { error: 'missing' });
  }

  const fxDir = await makeIsolatedServerFixture(t, 'nat-dir-escape', ({ publicDir, nativeLinkTarget, root }) => {
    const outsideNative = join(root, 'outside-native');
    mkdirSync(outsideNative);
    symlinkSync(nativeLinkTarget, join(outsideNative, 'native.css'));
    writeFileSync(join(outsideNative, 'index.html'), CANARY_NATIVE_LINK);
    if (existsSync(join(publicDir, 'native', 'stock.mjs'))) {
      writeFileSync(join(outsideNative, 'stock.mjs'), readFileSync(join(publicDir, 'native', 'stock.mjs')));
    }
    rmSync(join(publicDir, 'native'), { recursive: true, force: true });
    symlinkSync(outsideNative, join(publicDir, 'native'));
  });
  const dirSrv = await startServer(t, { gw: fxDir.gw, gameDir: fxDir.gameDir, appDir: fxDir.appDir });
  for (const path of ['/native/native.css', '/native/']) {
    const res = await rawHttpRequest(dirSrv.port, path);
    assert.equal(res.status, 404, `symlinked dir ${path} must not be served`);
    assert.equal(res.bodyText.includes(CANARY_NATIVE_LINK), false, 'outside-root native dir canary must not leak');
    assertNoLeaks(res.bodyText, `${path} dir symlink escape`, fxDir.secrets);
    assertSanitizedHeaders(res.headers, `${path} dir symlink escape`, fxDir.secrets);
    assertFullNativeHeaders(res.headers, dirSrv.port, `${path} dir symlink escape`);
    assert.deepEqual(JSON.parse(res.bodyText), { error: 'missing' });
  }
});

function decodeRawBody(res) {
  if ((getHeader(res.headers, 'transfer-encoding') ?? '').toLowerCase() !== 'chunked') {
    return res.bodyText;
  }
  let out = '';
  let pos = 0;
  while (pos < res.bodyText.length) {
    const end = res.bodyText.indexOf('\r\n', pos);
    if (end < 0) break;
    const size = parseInt(res.bodyText.slice(pos, end), 16);
    if (!Number.isFinite(size) || size === 0) break;
    out += res.bodyText.slice(end + 2, end + 2 + size);
    pos = end + 2 + size + 2;
  }
  return out;
}

test('duplicate Host headers must be rejected per RFC 9110 §7.2', async t => {
  const fx = makeFixture(t, 'dup-host');
  const { port } = await startServer(t, { gameDir: fx.gameDir, appDir: fx.appDir });
  const headerSets = [
    ['loopback-first', [`Host: 127.0.0.1:${port}`, 'Host: evil.example']],
    ['evil-first', ['Host: evil.example', `Host: 127.0.0.1:${port}`]],
    ['identical-dup', [`Host: 127.0.0.1:${port}`, `Host: 127.0.0.1:${port}`]],
    ['mixed-case', [`Host: 127.0.0.1:${port}`, 'HOST: evil.example']],
  ];
  for (const [label, hdrs] of headerSets) {
    for (const target of ['/api/target', '/native/status.json']) {
      const raw = buildRawRequest('GET', target, hdrs);
      const res = await rawTcpRequest(port, raw);
      assert.equal(res.status, 400, `${target} (${label}): duplicate Host must return 400, got ${res.status}`);
      assertNoLeaks(res.raw, `${target} (${label})`, fx.secrets);
      assertSanitizedHeaders(res.headers, `${target} (${label})`, fx.secrets);
      if (target.startsWith('/native/')) {
        assertFullNativeHeaders(res.headers, port, `${target} (${label})`);
      } else {
        assertLegacyBaselineHeaders(res.headers, `${target} (${label})`);
      }
      assert.deepEqual(JSON.parse(decodeRawBody(res)), { error: 'invalid' });
    }
  }
});
