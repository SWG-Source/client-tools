import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';
import { visualLoader, priority } from '../public/visual-loader.js';
import { nativeHeaders } from '../lib/native-app.js';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const READ = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

let fixtureSeq = 0;

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'source';
  const source = edition === 'source';
  return {
    ready: true,
    bootId: 'a'.repeat(32),
    edition,
    memory64: source,
    entry: `f5-519-fixture-${++fixtureSeq}.mjs`,
    present: 'canvas',
    cfgs: source ? ['client.cfg'] : ['client.cfg'],
    args: ['--'],
    profileNamespace: `swg-v1-${edition}-0123456789ab`,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: false,
    ...overrides,
  };
}

function makeDom({ hash = '', onModal = null } = {}) {
  const status = { textContent: '', hidden: false, classList: { toggle() {} } };
  const note = { textContent: '' };
  const current = { onclick: null, disabled: false };
  const enhanced = { onclick: null, disabled: false };
  const materials = { onclick: null, disabled: false };
  const graphics = {
    returnValue: '',
    addEventListener(type, fn) { if (type === 'close') this._close = fn; },
    removeEventListener(type, fn) { if (type === 'close' && this._close === fn) this._close = null; },
    showModal() {
      if (onModal) onModal({ graphics, current, enhanced, materials });
      else current.onclick?.();
    },
    close(val) { this.returnValue = val; this._close?.(); },
  };
  const canvas = { focus() {} };
  const draw = { hidden: false };
  const map = {
    status,
    canvas,
    draw,
    graphics,
    'graphics-note': note,
    'terrain-current': current,
    'terrain-extra': enhanced,
    'materials-extra': materials,
  };
  return {
    location: { hash },
    title: '',
    getElementById: id => map[id] ?? null,
  };
}

function installIsoEnv(t) {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  globalThis.crossOriginIsolated = true;
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
}

function makeCancelableResponse(body, { status = 200, headers = {} } = {}) {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      if (body !== null && body !== undefined) {
        controller.enqueue(typeof body === 'string' ? new TextEncoder().encode(body) : body);
      }
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = new Response(stream, { status, headers });
  return { res, get cancelled() { return cancelled; } };
}

function registerEntry(t, entry) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(`
          export default () => ({
            FS: { mkdir() {}, chdir() {}, writeFile() {}, readFile() { return new Uint8Array(); } },
            callMain() {},
            HEAPU8: new Uint8Array(512),
            _malloc: () => 64,
            _free() {},
            _swg_archive_count: () => 0,
            _swg_archive_add: () => 1,
            _swg_archive_seal: () => 1,
          });
        `),
      };
    },
  });
  t.after(() => hooks.deregister());
}

test('boot.mjs getJson enforces AbortSignal, status === 200, Content-Type, body cancel, and strict JSON parse', async t => {
  installIsoEnv(t);
  const cfg = makeConfig();

  // 1. Verifies fetch hygiene flags including AbortSignal on config.json
  let seenInit = null;
  const mockFetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    seenInit = init;
    return Response.json({ ...cfg, ready: false });
  });
  await assert.rejects(() => boot(makeDom()), /Choose a game folder/);
  assert.equal(seenInit?.mode, 'same-origin');
  assert.equal(seenInit?.credentials, 'omit');
  assert.equal(seenInit?.cache, 'no-store');
  assert.equal(seenInit?.redirect, 'error');
  assert.ok(seenInit?.signal instanceof AbortSignal, 'getJson must pass an AbortSignal');

  // 2. Non-200 2xx statuses (201, 206) must be rejected and cancel body
  for (const status of [201, 206]) {
    const tracked = makeCancelableResponse(JSON.stringify(cfg), {
      status,
      headers: { 'content-type': 'application/json' },
    });
    mockFetch.mock.mockImplementation(async () => tracked.res);
    await assert.rejects(() => boot(makeDom()), new RegExp(`^Error: ${status}$`));
  }

  // 3. 200 with non-JSON Content-Type cancels body and rejects
  {
    const tracked = makeCancelableResponse('<html>portal</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    mockFetch.mock.mockImplementation(async () => tracked.res);
    await assert.rejects(() => boot(makeDom()), /Invalid native response\./);
    assert.equal(tracked.cancelled, true, 'non-JSON 200 body must be cancelled');
  }

  // 4. Error status with non-JSON Content-Type cancels body and throws status
  {
    const tracked = makeCancelableResponse('<html>bad gateway</html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });
    mockFetch.mock.mockImplementation(async () => tracked.res);
    await assert.rejects(() => boot(makeDom()), /^Error: 502$/);
    assert.equal(tracked.cancelled, true, 'non-JSON 502 body must be cancelled');
  }

  // 5. Corrupt JSON on 200 rejects instead of silently returning {}
  {
    const res = new Response('{not valid json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    mockFetch.mock.mockImplementation(async () => res);
    await assert.rejects(() => boot(makeDom()), SyntaxError);
  }

  // 6. Non-string error field falls back to status code
  {
    const res = Response.json({ error: 12345 }, { status: 409 });
    mockFetch.mock.mockImplementation(async () => res);
    await assert.rejects(() => boot(makeDom()), /^Error: The game folder could not be read/);  // config.json 409 becomes a sentence (MAC review 5)
  }
});

test('boot.mjs cfg/* enforces AbortSignal, Content-Type, and body cancel', async t => {
  installIsoEnv(t);
  t.mock.method(console, 'warn', () => {});
  const cfg = makeConfig({ archives: true });
  registerEntry(t, cfg.entry);
  // cfg/* wrong MIME cancels body and passes AbortSignal
  {
    const badCfg = makeCancelableResponse('{"not":"cfg"}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    let cfgSignal = false;
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === '/native/config.json') return Response.json({ ...cfg, archives: false });
      if (url === '/native/cfg/client.cfg') {
        cfgSignal = init?.signal instanceof AbortSignal;
        return badCfg.res;
      }
      throw Error('unexpected ' + url);
    });
    try {
      await assert.rejects(() => boot(makeDom()), /Cannot read client\.cfg \(invalid type\)\./);
    } finally {
      fetchMock.mock.restore();
    }
    assert.equal(cfgSignal, true, 'cfg fetch must pass AbortSignal');
    assert.equal(badCfg.cancelled, true, 'bad MIME cfg body must be cancelled');
  }
});

test('visual-loader enforces same-origin fetch hygiene, status === 200, MIME check, and body cancel on error', async () => {
  const seen = [];
  const errResp = makeCancelableResponse('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
  const partialResp = makeCancelableResponse('{"partial":true}', { status: 206, headers: { 'content-type': 'application/json' } });
  const htmlModelResp = makeCancelableResponse('<html>err</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const okModelResp = Response.json({ mesh: 'ok' });

  const responses = new Map([
    ['err', errResp.res],
    ['partial', partialResp.res],
    ['html', htmlModelResp.res],
    ['ok', okModelResp],
  ]);

  const load = visualLoader(new AbortController().signal, async (url, init) => {
    seen.push({ url, init });
    const { key } = JSON.parse(init.body);
    return responses.get(key);
  });

  await assert.rejects(() => load('err', 'model', priority.prop), /Asset unavailable/);
  await assert.rejects(() => load('partial', 'model', priority.prop), /Asset unavailable/);
  await assert.rejects(() => load('html', 'model', priority.prop), /Asset unavailable/);
  assert.deepEqual(await load('ok', 'model', priority.prop), { mesh: 'ok' });

  for (const { url, init } of seen) {
    assert.equal(url, '/api/visual');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
  }
  assert.equal(errResp.cancelled, true, '404 body must be cancelled');
  assert.equal(partialResp.cancelled, true, '206 body must be cancelled');
  assert.equal(htmlModelResp.cancelled, true, 'non-JSON model body must be cancelled');
});

test('client.js api() executes with same-origin hygiene, status === 200, MIME check, cancel, and object-only check', async t => {
  t.after(() => { delete globalThis.__f5519ClientFetch; });
  const src = READ('public/client.js');
  const match = src.match(/async function api\(path, data, signal\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, 'api() must exist in public/client.js');
  const api = new Function('fetch', `return (${match[0]});`)(async (url, init) => globalThis.__f5519ClientFetch(url, init));

  // 1. Verifies options and rejects array JSON payload
  let seenInit = null;
  globalThis.__f5519ClientFetch = async (_url, init) => {
    seenInit = init;
    return Response.json([1, 2, 3]);
  };
  await assert.rejects(() => api('target'), /^Error: internal$/);
  assert.equal(seenInit?.mode, 'same-origin');
  assert.equal(seenInit?.credentials, 'same-origin');
  assert.equal(seenInit?.cache, 'no-store');
  assert.equal(seenInit?.redirect, 'error');
  assert.ok(seenInit?.signal instanceof AbortSignal);

  // 2. Rejects 206 status and cancels body
  const p206 = makeCancelableResponse('{}', { status: 206, headers: { 'content-type': 'application/json' } });
  globalThis.__f5519ClientFetch = async () => p206.res;
  await assert.rejects(() => api('target'), /^Error: internal$/);
  assert.equal(p206.cancelled, true);

  // 3. Rejects non-JSON content-type and cancels body
  const html = makeCancelableResponse('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  globalThis.__f5519ClientFetch = async () => html.res;
  await assert.rejects(() => api('target'), /^Error: internal$/);
  assert.equal(html.cancelled, true);

  // 4. Accepts valid 200 JSON object
  globalThis.__f5519ClientFetch = async () => Response.json({ ready: true });
  assert.deepEqual(await api('target'), { ready: true });
  delete globalThis.__f5519ClientFetch;
});

test('world.js post() and viewport.js preview fetch enforce timeout, same-origin hygiene, status, MIME, and cancel', async t => {
  t.after(() => { delete globalThis.__f5519WorldFetch; });
  const worldSrc = READ('public/world.js');
  const postMatch = worldSrc.match(/async function post\(path, data, signal, key\)\s*\{[\s\S]*?\n\}/);
  assert.ok(postMatch, 'post() must exist in public/world.js');
  const docStub = { documentElement: { dataset: { edition: 'source' } } };
  const post = new Function('fetch', 'document', `return (${postMatch[0]});`)(
    async (url, init) => globalThis.__f5519WorldFetch(url, init),
    docStub,
  );

  let seenInit = null;
  const htmlErr = makeCancelableResponse('<html>err</html>', { status: 500, headers: { 'content-type': 'text/html' } });
  globalThis.__f5519WorldFetch = async (_url, init) => { seenInit = init; return htmlErr.res; };
  await assert.rejects(() => post('preview', {}, new AbortController().signal), /^Error: internal$/);
  assert.equal(seenInit?.mode, 'same-origin');
  assert.equal(seenInit?.credentials, 'same-origin');
  assert.equal(seenInit?.cache, 'no-store');
  assert.equal(seenInit?.redirect, 'error');
  assert.equal(htmlErr.cancelled, true);

  const wrongStream = makeCancelableResponse('<html>nope</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  globalThis.__f5519WorldFetch = async () => wrongStream.res;
  await assert.rejects(() => post('enter', {}, new AbortController().signal), /^Error: invalidStream$/);
  assert.equal(wrongStream.cancelled, true);

  delete globalThis.__f5519WorldFetch;

  assert.match(worldSrc, /post\('preview', \{\}, AbortSignal\.any\(\[signal, AbortSignal\.timeout\(15000\)\]\)\)/);

  const vpSrc = READ('public/viewport.js');
  assert.match(vpSrc, /fetch\('\/api\/preview',\{[\s\S]*?mode:'same-origin'[\s\S]*?credentials:'same-origin'[\s\S]*?cache:'no-store'[\s\S]*?redirect:'error'[\s\S]*?AbortSignal\.timeout\(15000\)/);
  assert.match(vpSrc, /res\.status!==200/);
  assert.match(vpSrc, /res\.body\?\.cancel\?\.\(\)/);
});

test('HTML, headers, links, and public JS obey CSP / noopener / no-unsafe-sink hygiene', () => {
  for (const rel of ['public/index.html', 'public/native/index.html']) {
    const html = READ(rel);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${rel} must not contain inline scripts`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${rel} must not contain inline event handlers`);
    assert.doesNotMatch(html, /<a\b[^>]*target\s*=\s*["']?_blank/i, `${rel} must not open unguarded _blank links`);
  }

  const screenshots = READ('public/native/screenshots.mjs');
  assert.match(screenshots, /anchor\.rel\s*=\s*'noopener noreferrer'/);

  const serverSrc = READ('server.js');
  assert.match(serverSrc, /Content-Security-Policy.*frame-ancestors 'none'.*object-src 'none'/);
  assert.match(serverSrc, /X-Content-Type-Options', 'nosniff'/);
  assert.match(serverSrc, /Referrer-Policy', 'no-referrer'/);
  assert.match(serverSrc, /Cache-Control', 'no-store'/);

  const nh = nativeHeaders(41002);
  assert.equal(nh['X-Content-Type-Options'], 'nosniff');
  assert.equal(nh['Referrer-Policy'], 'no-referrer');
  assert.equal(nh['Cache-Control'], 'private, no-store');
  assert.match(nh['Content-Security-Policy'], /default-src 'none'/);
  assert.match(nh['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.match(nh['Content-Security-Policy'], /object-src 'none'/);
});
