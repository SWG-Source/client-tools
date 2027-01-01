import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_URL = process.env.SWG_WEB_CLIENT_DIR
  ? pathToFileURL(resolve(process.env.SWG_WEB_CLIENT_DIR) + '/')
  : new URL('../', import.meta.url);

const { gateway } = await import(new URL('server.js', REPO_URL));
const { createNativeApp, MAX_RANGE, nativeHeaders, parseRange } = await import(
  new URL('lib/native-app.js', REPO_URL)
);

const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const ARCHIVE_HDR = 'X-SWG-Archive: range-v1';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeFixture(t, { wasmBytes = 64 * 1024 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'f5-588-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  const clientMjs = Buffer.from('export default function SwgClient() {}\n');
  const wasm = Buffer.alloc(wasmBytes, 0x41);
  Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).copy(wasm, 0);
  for (let i = 8; i < wasm.length; i += 4096) wasm.writeUInt32LE(i >>> 0, i);

  const toc = Buffer.alloc(MAX_RANGE + 256, 0x54);
  toc.write('TOCS', 0);
  for (let i = 4; i < toc.length; i++) toc[i] = (i * 17) & 0xff;

  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  };
  const clientCfg = Buffer.from('[Client]\nmaxFps=60\n');
  const emptyCfg = Buffer.alloc(0);

  writeFileSync(join(appDir, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(appDir, 'SwgClient.wasm'), wasm);
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify([pin]));
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'client.cfg'), clientCfg);
  writeFileSync(join(gameDir, 'user.cfg'), emptyCfg);

  return { root, appDir, gameDir, clientMjs, wasm, toc, clientCfg, emptyCfg };
}

function makeGame(folder, { statusHook } = {}) {
  return {
    status: async () => {
      if (statusHook) await statusHook();
      return { ready: true, folder, edition: 'historical' };
    },
    requireAssets: async () => ({ edition: 'historical' }),
    assets: { resource: async () => null },
  };
}

async function startServer(t, fx, { game } = {}) {
  const srv = gateway(DEFAULT_TARGET, game ?? makeGame(fx.gameDir), {
    native: { appDir: fx.appDir },
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(async () => {
    srv.closeAllConnections();
    if (srv.listening) {
      srv.close();
      await once(srv, 'close');
    }
  });
  const port = srv.address().port;
  return { server: srv, port, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
}

function parseRaw(buf) {
  const sep = buf.indexOf('\r\n\r\n');
  if (sep === -1) return { status: 0, headers: {}, body: Buffer.alloc(0), raw: buf.toString('latin1') };
  const head = buf.subarray(0, sep).toString('latin1').split('\r\n');
  const m = /^HTTP\/1\.[01] (\d{3})\b/.exec(head[0] ?? '');
  const headers = Object.create(null);
  for (let i = 1; i < head.length; i++) {
    const colon = head[i].indexOf(':');
    if (colon <= 0) continue;
    const k = head[i].slice(0, colon).trim().toLowerCase();
    const v = head[i].slice(colon + 1).trim();
    headers[k] = k in headers ? `${headers[k]}, ${v}` : v;
  }
  return { status: m ? Number(m[1]) : 0, headers, body: buf.subarray(sep + 4), raw: buf.toString('latin1') };
}

function rawExchange(port, payload, { timeoutMs = 1500, sendFin = false, allowHalfOpen = false } = {}) {
  return new Promise(resolve => {
    const sock = connect({ host: '127.0.0.1', port, allowHalfOpen });
    const chunks = [];
    let done = false;
    const finish = (err = null) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ ...parseRaw(Buffer.concat(chunks)), err });
    };
    sock.setTimeout(timeoutMs, () => finish(new Error('tcp timeout')));
    sock.on('connect', () => {
      sock.write(Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'latin1'));
      if (sendFin) sock.end();
    });
    sock.on('data', c => chunks.push(c));
    sock.on('end', () => finish(null));
    sock.on('close', () => finish(null));
    sock.on('error', err => finish(err));
  });
}

function buildReq(method, target, headers = [], body = '', version = 'HTTP/1.1') {
  const head = [`${method} ${target} ${version}`, ...headers].join('\r\n');
  return `${head}\r\n\r\n${body}`;
}

function encodeChunked(str, size = 128) {
  const buf = Buffer.from(str, 'utf8');
  const out = [];
  for (let i = 0; i < buf.length; i += size) {
    const slice = buf.subarray(i, i + size);
    out.push(`${slice.length.toString(16)}\r\n${slice.toString('latin1')}\r\n`);
  }
  out.push('0\r\n\r\n');
  return out.join('');
}

function trackUnhandled(t) {
  const errs = [];
  const onEx = err => errs.push(['uncaughtException', err]);
  const onRej = err => errs.push(['unhandledRejection', err]);
  process.on('uncaughtException', onEx);
  process.on('unhandledRejection', onRej);
  t.after(() => {
    process.removeListener('uncaughtException', onEx);
    process.removeListener('unhandledRejection', onRej);
  });
  return errs;
}

function countMatchingFds(suffix) {
  try {
    let n = 0;
    for (const fd of readdirSync('/proc/self/fd')) {
      try {
        if (readlinkSync(`/proc/self/fd/${fd}`).endsWith(suffix)) n++;
      } catch {
        // Ignore transient descriptors.
      }
    }
    return n;
  } catch {
    return null;
  }
}

async function waitClose(server, ms = 400) {
  const t0 = performance.now();
  const outcome = await Promise.race([
    new Promise(r => server.close(() => r('closed'))),
    new Promise(r => setTimeout(() => r('timeout'), ms)),
  ]);
  return { outcome, ms: performance.now() - t0 };
}

test('nativeRoute send() guards destroyed, headersSent, and writableEnded across sync and async paths', async t => {
  const fx = makeFixture(t);
  let gate = Promise.resolve();
  const route = createNativeApp({
    appDir: fx.appDir,
    game: makeGame(fx.gameDir, { statusHook: () => gate }),
  });
  t.after(() => route.close());   // it keeps archives open for the next read

  // Prime catalog to grab a valid opaque archive id.
  let manifestText = '';
  await route(
    {
      url: '/native/archive/manifest',
      method: 'GET',
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
      headers: { host: '127.0.0.1:41234', 'x-swg-archive': 'range-v1' },
      rawHeaders: ['Host', '127.0.0.1:41234'],
    },
    {
      writeHead() {},
      end(b) { manifestText = b.toString('utf8'); },
    },
  );
  const archiveId = JSON.parse(manifestText).files[0].id;

  const asyncRoutes = [
    ['/native/', {}],
    ['/native/native-boot.mjs', {}],
    ['/native/config.json', {}],
    ['/native/status.json', {}],
    ['/native/cfg/client.cfg', {}],
    ['/native/archive/manifest', { 'x-swg-archive': 'range-v1' }],
    [`/native/archive/${archiveId}`, { 'x-swg-archive': 'range-v1', range: 'bytes=0-15' }],
  ];

  // State flips AFTER entering route (during async await).
  for (const [url, extra] of asyncRoutes) {
    for (const flag of ['destroyed', 'headersSent', 'writableEnded']) {
      let release;
      gate = new Promise(r => { release = r; });
      let writeHeadCalls = 0;
      let endCalls = 0;
      const res = {
        destroyed: false,
        headersSent: false,
        writableEnded: false,
        writeHead() {
          writeHeadCalls++;
          if (this.headersSent) throw new Error('ERR_HTTP_HEADERS_SENT');
        },
        end() {
          endCalls++;
          if (this.writableEnded) throw new Error('ERR_STREAM_WRITE_AFTER_END');
        },
      };
      const pending = route(
        {
          url,
          method: 'GET',
          socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
          headers: { host: '127.0.0.1:41234', ...extra },
          rawHeaders: ['Host', '127.0.0.1:41234'],
        },
        res,
      );
      res[flag] = true;
      release();
      const handled = await pending;
      assert.equal(handled, true, `${url} (${flag}) handled`);
      assert.equal(writeHeadCalls, 0, `${url} (${flag}) must not call writeHead`);
      assert.equal(endCalls, 0, `${url} (${flag}) must not call end`);
    }
  }

  // Sync rejection paths with pre-set flags.
  gate = Promise.resolve();
  for (const [url, method, headers] of [
    ['/native/status.json', 'GET', { host: 'evil.example:41234' }],
    ['/native/status.json', 'POST', { host: '127.0.0.1:41234' }],
    ['/native', 'GET', { host: '127.0.0.1:41234' }],
    ['/native/missing.js', 'GET', { host: '127.0.0.1:41234' }],
  ]) {
    for (const flag of ['destroyed', 'headersSent', 'writableEnded']) {
      let writeHeadCalls = 0;
      let endCalls = 0;
      const res = {
        destroyed: flag === 'destroyed',
        headersSent: flag === 'headersSent',
        writableEnded: flag === 'writableEnded',
        writeHead() {
          writeHeadCalls++;
          throw new Error('should not writeHead');
        },
        end() {
          endCalls++;
          throw new Error('should not end');
        },
      };
      await route(
        {
          url,
          method,
          socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
          headers,
          rawHeaders: [],
        },
        res,
      );
      assert.equal(writeHeadCalls, 0, `sync ${method} ${url} (${flag})`);
      assert.equal(endCalls, 0, `sync ${method} ${url} (${flag})`);
    }
  }

  // Streaming app asset (/native/SwgClient.wasm) with headersSent=true must close handle and not throw.
  const beforeFds = countMatchingFds('SwgClient.wasm');
  let streamWriteHead = 0;
  await route(
    {
      url: '/native/SwgClient.wasm',
      method: 'GET',
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
      headers: { host: '127.0.0.1:41234' },
      rawHeaders: ['Host', '127.0.0.1:41234'],
    },
    {
      destroyed: false,
      headersSent: true,
      writableEnded: false,
      writeHead() { streamWriteHead++; throw new Error('ERR_HTTP_HEADERS_SENT'); },
      end() { throw new Error('should not end'); },
    },
  );
  assert.equal(streamWriteHead, 0, 'wasm stream must not call writeHead when headersSent=true');
  if (beforeFds !== null) {
    assert.equal(countMatchingFds('SwgClient.wasm') - beforeFds, 0, 'wasm FileHandle closed when headersSent=true');
  }
});

test('nativeRoute rejects invalid/missing localPort and non-string Range headers safely', async t => {
  const fx = makeFixture(t);
  const route = createNativeApp({ appDir: fx.appDir, game: makeGame(fx.gameDir) });
  t.after(() => route.close());

  for (const badPort of [undefined, null, 0, -1, 65536, 1.5, NaN, '41234', '41234\r\nX-Inject: 1']) {
    let destroyed = false;
    let writeHeadCalls = 0;
    await route(
      {
        url: '/native/status.json',
        method: 'GET',
        socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: badPort },
        headers: { host: `127.0.0.1:${badPort}` },
        rawHeaders: [],
      },
      {
        destroyed: false,
        destroy() { destroyed = true; },
        writeHead() { writeHeadCalls++; },
        end() {},
      },
    );
    assert.equal(destroyed, true, `expected destroy() for localPort=${JSON.stringify(badPort)}`);
    assert.equal(writeHeadCalls, 0, `must not write headers for localPort=${JSON.stringify(badPort)}`);
  }

  // Verify array Range coercion is blocked on /native/archive/<id>.
  let manifestText = '';
  await route(
    {
      url: '/native/archive/manifest',
      method: 'GET',
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
      headers: { host: '127.0.0.1:41234', 'x-swg-archive': 'range-v1' },
      rawHeaders: ['Host', '127.0.0.1:41234'],
    },
    {
      writeHead() {},
      end(b) { manifestText = b.toString('utf8'); },
    },
  );
  const id = JSON.parse(manifestText).files[0].id;
  for (const badRange of [['bytes=0-3'], { toString: () => 'bytes=0-3' }, 123, null, undefined]) {
    let status = 0;
    await route(
      {
        url: `/native/archive/${id}`,
        method: 'GET',
        socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41234 },
        headers: { host: '127.0.0.1:41234', 'x-swg-archive': 'range-v1', range: badRange },
        rawHeaders: ['Host', '127.0.0.1:41234'],
      },
      {
        writeHead(c) { status = c; },
        end() {},
      },
    );
    assert.equal(status, 416, `expected 416 for non-string archive Range`);
  }

  // Exhaustive parseRange edge cases.
  for (const bad of [
    '',
    'bytes=',
    'bytes=-',
    'bytes=-0',
    'bytes=-00',
    'bytes=10-5',
    'bytes=0-1,2-3',
    'bytes=0-1, 2-3',
    'bytes=0-9999999999999999',
    'bytes=9999999999999999-0',
    'bytes=NaN-1',
    'bytes=0-NaN',
    'bytes=0-Infinity',
    'bytes=0-1e5',
    'bytes=+0-1',
    'bytes=-1-5',
    ' bytes=0-1',
    'bytes=0-1 ',
    'bytes=0-1\r\nX-Evil: 1',
    'bytes=0-1\n',
    'items=0-1',
    ['bytes=0-1'],
  ]) {
    assert.equal(parseRange(bad, 100), null, `parseRange(${JSON.stringify(bad)}) must be null`);
  }
  assert.equal(parseRange('bytes=0-0', 0), null);
  assert.equal(parseRange('bytes=-1', 0), null);
  assert.equal(parseRange('bytes=0-1', -1), null);
  assert.equal(parseRange('bytes=0-1', NaN), null);
  assert.equal(parseRange('bytes=0-1', Number.MAX_SAFE_INTEGER + 1), null);
  assert.deepEqual(parseRange(null, 0), { start: 0, end: -1, partial: false });
  assert.deepEqual(parseRange('bytes=0-999999999999999', 10), { start: 0, end: 9, partial: true });
});

test('adversarial Host, Origin, Sec-Fetch-Site, Range, CRLF, and encoding/traversal probes fail closed', async t => {
  const uncaught = trackUnhandled(t);
  const fx = makeFixture(t);
  const { port, host, origin } = await startServer(t, fx);

  // Prime archive id.
  const man = await rawExchange(port, buildReq('GET', '/native/archive/manifest', [`Host: ${host}`, ARCHIVE_HDR, 'Connection: close']));
  assert.equal(man.status, 200);
  const archiveId = JSON.parse(man.body.toString('utf8')).files[0].id;

  // Duplicate / malformed Host headers.
  const dupHost = await rawExchange(port, buildReq('GET', '/native/status.json', [`Host: ${host}`, `hOsT: ${host}`, 'Connection: close']));
  assert.equal(dupHost.status, 400);
  const noHost10 = await rawExchange(port, buildReq('GET', '/api/target', ['Connection: close'], '', 'HTTP/1.0'));
  assert.equal(noHost10.status, 403);
  for (const badHost of [
    '',
    '127.0.0.1',
    `127.0.0.1:0${port}`,
    `127.0.0.1:${port}.evil.example`,
    `user@127.0.0.1:${port}`,
    `[::1]:${port}`,
    `[::ffff:127.0.0.1]:${port}`,
    `localhost:${port}`,
  ]) {
    const r = await rawExchange(port, buildReq('GET', '/native/status.json', [`Host: ${badHost}`, 'Connection: close']));
    assert.equal(r.status, 403, `Host=${JSON.stringify(badHost)}`);
  }

  // Adversarial Origin & Sec-Fetch-Site.
  for (const [hdrs, expected] of [
    [[`Origin: http://evil.example`, 'Sec-Fetch-Site: same-origin'], 403],
    [[`Origin: https://${host}`], 403],
    [[`Origin: ${origin}`, `Origin: ${origin}`], 403],
    [[`Origin: null`], 403],
    [[`Origin: ${origin}/`], 403],
    [['Sec-Fetch-Site: cross-site'], 403],
    [['Sec-Fetch-Site: same-site'], 403],
    [['Sec-Fetch-Site: none'], 403],
    [['Sec-Fetch-Site: same-origin', 'Sec-Fetch-Site: same-origin'], 403],
  ]) {
    const r = await rawExchange(port, buildReq('GET', '/native/config.json', [`Host: ${host}`, ...hdrs, 'Connection: close']));
    assert.equal(r.status, expected, `GET /native/config.json ${JSON.stringify(hdrs)}`);
  }
  assert.equal(
    (await rawExchange(port, buildReq('GET', '/native/', [`Host: ${host}`, 'Sec-Fetch-Site: none', 'Connection: close']))).status,
    200,
  );

  // Archive Range edge matrix over live TCP.
  for (const badRange of [
    'bytes=0-1, 2-3',
    'bytes=10-5',
    `bytes=0-${MAX_RANGE}`,
    'bytes=0-999999999999999999',
    'bytes=0-',
    'bytes=-10',
    'bytes=NaN-5',
    'bytes=0-NaN',
    'bytes=0-1e4',
  ]) {
    const r = await rawExchange(
      port,
      buildReq('GET', `/native/archive/${archiveId}`, [`Host: ${host}`, ARCHIVE_HDR, `Range: ${badRange}`, 'Connection: close']),
    );
    assert.equal(r.status, 416, `archive Range=${badRange}`);
    assert.equal(r.headers['content-range'], `bytes */${fx.toc.length}`);
  }
  const exactMax = await rawExchange(
    port,
    buildReq('GET', `/native/archive/${archiveId}`, [`Host: ${host}`, ARCHIVE_HDR, `Range: bytes=0-${MAX_RANGE - 1}`, 'Connection: close']),
  );
  assert.equal(exactMax.status, 206);
  assert.equal(exactMax.body.length, MAX_RANGE);

  // CRLF / bare CR injection attempts must never inject response headers.
  for (const rawPayload of [
    `GET /api/target\rX-Evil: 1 HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
    `GET /native/cfg/client.cfg HTTP/1.1\r\nHost: ${host}\r\nRange: bytes=0-1\rX-Evil: 1\r\nConnection: close\r\n\r\n`,
    `POST /api/game-files HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\nX-Evil: 1\r\nContent-Type: application/json\r\nContent-Length: 19\r\nConnection: close\r\n\r\n{"action":"status"}`,
    `GET /native/status.json\x00 HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
  ]) {
    const r = await rawExchange(port, rawPayload);
    assert.equal(/x-evil/i.test(r.raw), false, 'no header injection reflected');
    assert.ok([0, 400, 403, 404].includes(r.status), `unexpected status ${r.status}`);
  }

  // Percent-encoding, double-encoding, fragment, double-slash, and traversal.
  for (const path of [
    '/%2e%2e/server.js',
    '/%252e%252e/server.js',
    '/..%2fserver.js',
    '/%2fapi/target',
    '/api/%74arget',
    '/api/target%20',
    '/api/target#frag',
    '//api/target',
    '//native/status.json',
    '/native/%2e%2e/server.js',
    '/native/%252e%252e/server.js',
    '/native/cfg/%2563lient.cfg',
    '/native/cfg/client.cfg%23x',
    '/native/cfg/client.cfg%00',
    '/native/archive/%6danifest',
    '/native/SwgClient%2emjs',
    '/native/native-boot%2emjs',
  ]) {
    const r = await rawExchange(port, buildReq('GET', path, [`Host: ${host}`, ARCHIVE_HDR, 'Connection: close']));
    assert.equal(r.status, 404, `expected 404 for ${path}, got ${r.status}`);
    if (path.startsWith('/native/')) {
      assert.equal(r.headers['cross-origin-opener-policy'], nativeHeaders(port)['Cross-Origin-Opener-Policy']);
    }
  }

  assert.deepEqual(uncaught, []);
});

test('oversized bodies, CL mismatch, duplicate Content-Type, and rejected POSTs with unread bodies close cleanly', async t => {
  const uncaught = trackUnhandled(t);
  const fx = makeFixture(t);
  const { server, port, host, origin } = await startServer(t, fx);
  const jsonHdrs = [`Host: ${host}`, `Origin: ${origin}`, 'Content-Type: application/json'];

  // Duplicate Content-Type -> 400.
  const dupCt = await rawExchange(
    port,
    buildReq('POST', '/api/game-files', [...jsonHdrs, 'Content-Type: application/json', 'Content-Length: 19', 'Connection: close'], '{"action":"status"}'),
  );
  assert.equal(dupCt.status, 400);
  assert.deepEqual(JSON.parse(dupCt.body.toString('utf8')), { error: 'invalid' });

  // Oversized declared CL and huge integer CL -> 400 + Connection: close.
  for (const cl of ['2049', '9999999999999999999999999']) {
    const r = await rawExchange(
      port,
      buildReq('POST', '/api/game-files', [...jsonHdrs, `Content-Length: ${cl}`, 'Connection: keep-alive'], '{}'),
    );
    assert.equal(r.status, 400, `CL=${cl}`);
    assert.equal(r.headers.connection, 'close', `CL=${cl} must close connection`);
  }

  // CL > actual + premature FIN -> 400 + Connection: close.
  const mismatch = await rawExchange(
    port,
    buildReq('POST', '/api/game-files', [...jsonHdrs, 'Content-Length: 100', 'Connection: close'], '{"action":"status"}'),
    { sendFin: true },
  );
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.headers.connection, 'close');

  // Half-open rejected POSTs (403 bad Origin with unread CL=500, 400 oversized chunked, 400 oversized CL)
  // MUST return Connection: close and MUST NOT hang server.close().
  const halfOpenSockets = [];
  t.after(() => { for (const s of halfOpenSockets) if (!s.destroyed) s.destroy(); });

  const openHalf = async payload => {
    const s = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
    halfOpenSockets.push(s);
    let data = '';
    s.on('data', c => { data += c.toString('latin1'); });
    s.on('error', () => {});
    await once(s, 'connect');
    s.write(payload);
    const deadline = Date.now() + 800;
    while (!data.includes('\r\n\r\n') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    return parseRaw(Buffer.from(data, 'latin1'));
  };

  const r403 = await openHalf(
    buildReq('POST', '/api/game-files', [`Host: ${host}`, 'Origin: http://evil.example', 'Content-Type: application/json', 'Content-Length: 500', 'Connection: keep-alive']),
  );
  assert.equal(r403.status, 403);
  assert.equal(r403.headers.connection, 'close', '403 POST with unread body must send Connection: close');

  const r403Chunked = await openHalf(
    buildReq('POST', '/api/game-files', [`Host: ${host}`, 'Origin: http://evil.example', 'Content-Type: application/json', 'Transfer-Encoding: chunked', 'Connection: keep-alive'], 'a\r\n{"a":1'),
  );
  assert.equal(r403Chunked.status, 403);
  assert.equal(r403Chunked.headers.connection, 'close', '403 chunked POST with unread body must send Connection: close');

  const bigChunk = 'x'.repeat(2500);
  const rChunkOver = await openHalf(
    buildReq('POST', '/api/game-files', [...jsonHdrs, 'Transfer-Encoding: chunked', 'Connection: keep-alive'], `${bigChunk.length.toString(16)}\r\n${bigChunk}\r\n`),
  );
  assert.equal(rChunkOver.status, 400);
  assert.equal(rChunkOver.headers.connection, 'close');

  const rClOver = await openHalf(
    buildReq('POST', '/api/game-files', [...jsonHdrs, 'Content-Length: 5000', 'Connection: keep-alive'], '{'),
  );
  assert.equal(rClOver.status, 400);
  assert.equal(rClOver.headers.connection, 'close');

  // Verify valid chunked POST under limit still succeeds cleanly.
  const validChunked = await rawExchange(
    port,
    buildReq('POST', '/api/game-files', [...jsonHdrs, 'Transfer-Encoding: chunked', 'Connection: close'], encodeChunked('{"action":"status"}', 6)),
  );
  assert.equal(validChunked.status, 200);
  assert.equal(JSON.parse(validChunked.body.toString('utf8')).ready, true);

  // server.close() must drain cleanly without closeAllConnections() despite allowHalfOpen rejected POST sockets.
  const closed = await waitClose(server, 400);
  assert.equal(closed.outcome, 'closed', `server.close() hung (${closed.ms.toFixed(1)}ms)`);
  assert.deepEqual(uncaught, []);
});

test('concurrent server.close() drain races with aborted delayed requests and wasm streams leave zero leaks', async t => {
  const uncaught = trackUnhandled(t);
  const fx = makeFixture(t, { wasmBytes: 256 * 1024 });

  let gate = Promise.resolve();
  const game = makeGame(fx.gameDir, { statusHook: () => gate });
  const { server, port, host } = await startServer(t, fx, { game });

  const beforeFds = countMatchingFds('SwgClient.wasm');

  // Hold a batch of /native/config.json requests inside async game.status().
  let release;
  gate = new Promise(r => { release = r; });

  const sockets = [];
  t.after(() => { for (const s of sockets) if (!s.destroyed) s.destroy(); });

  for (let i = 0; i < 12; i++) {
    const s = connect({ host: '127.0.0.1', port });
    sockets.push(s);
    s.on('error', () => {});
    await once(s, 'connect');
    const path = i % 3 === 0 ? '/native/config.json' : i % 3 === 1 ? '/native/status.json' : '/native/SwgClient.wasm';
    s.write(buildReq('GET', path, [`Host: ${host}`, 'Connection: close']));
  }

  // Also send an aborted static asset request.
  const staticSock = connect({ host: '127.0.0.1', port });
  sockets.push(staticSock);
  staticSock.on('error', () => {});
  await once(staticSock, 'connect');
  staticSock.write(buildReq('GET', '/style.css', [`Host: ${host}`, 'Connection: close']));

  await new Promise(r => setTimeout(r, 30));

  // Trigger concurrent server.close() calls while aborting half the sockets and releasing the gate.
  const closeA = new Promise(r => server.close(() => r('a')));
  const closeB = new Promise(r => server.close(() => r('b')));
  for (let i = 0; i < sockets.length; i++) {
    if (i % 2 === 0) sockets[i].resetAndDestroy();
  }
  await new Promise(r => setTimeout(r, 20));
  release();

  const drained = await Promise.race([
    Promise.all([closeA, closeB]),
    new Promise(r => setTimeout(() => r('timeout'), 800)),
  ]);
  assert.notEqual(drained, 'timeout', 'concurrent server.close() must drain cleanly');

  // Emitting a late request after close (server.address() === null) must destroy without throwing.
  let lateDestroyed = false;
  server.emit(
    'request',
    { url: '/native/status.json', method: 'GET', headers: { host }, socket: { remoteAddress: '127.0.0.1' } },
    {
      destroyed: false,
      setHeader() {},
      writeHead() { throw new Error('must not writeHead after close'); },
      end() { throw new Error('must not end after close'); },
      destroy() { lateDestroyed = true; },
    },
  );
  assert.equal(lateDestroyed, true, 'late request after server.close() must destroy cleanly');

  await new Promise(r => setTimeout(r, 100));
  if (beforeFds !== null) {
    assert.equal(countMatchingFds('SwgClient.wasm') - beforeFds, 0, 'no leaked SwgClient.wasm fds');
  }
  assert.deepEqual(uncaught, []);
});
