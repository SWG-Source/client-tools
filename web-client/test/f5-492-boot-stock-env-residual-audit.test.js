import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { bindArchives, boot, checkLaunch, screenSnapshot } from '../public/native/boot.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { historicalFiles } from '../lib/native-historical.js';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const toBytes = str => Uint8Array.from(str, ch => ch.charCodeAt(0) & 0xff);
const fromBytes = bytes => {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

const VALID_HEX32 = 'a'.repeat(32);
const HIST_NS = 'swg-v1-historical-0123456789ab';
const SOURCE_NS = 'swg-v1-source-0123456789ab';

function makeBaseLaunch(edition = 'historical', overrides = {}) {
  const source = edition === 'source';
  return {
    ready: true,
    bootId: VALID_HEX32,
    edition,
    profileNamespace: source ? SOURCE_NS : HIST_NS,
    cfgs: source ? ['client.cfg', 'custom.cfg', 'unlisted.cfg'] : ['client.cfg'],
    args: ['--'],
    entry: 'client-fixture.mjs',
    present: 'canvas',
    archives: false,
    udp: 'ws://127.0.0.1:41002/udp',
    ...overrides,
  };
}

function installBootGlobals(t) {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot', 'addEventListener', 'removeEventListener']
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const listeners = new Map();
  t.after(() => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true, writable: true });
  delete globalThis.__swgBootTelemetry;
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    writable: true,
    value(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    configurable: true,
    writable: true,
    value(type, fn) {
      const list = listeners.get(type);
      if (list) listeners.set(type, list.filter(item => item !== fn));
    },
  });
  return { listeners };
}

function makeDom() {
  const classes = new Set();
  const status = {
    hidden: false,
    textContent: '',
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  const controls = {
    status,
    canvas: { focus() {} },
    draw: { hidden: false },
    'graphics-note': { textContent: '' },
    'terrain-current': {},
    'terrain-extra': {},
    'materials-extra': {},
    graphics: {
      returnValue: '',
      addEventListener(name, fn) { if (name === 'close') this._close = fn; },
      removeEventListener(name, fn) { if (name === 'close' && this._close === fn) this._close = null; },
      showModal() { this._close?.(); },
      close(val) { this.returnValue = val; this._close?.(); },
    },
  };
  return {
    status,
    controls,
    doc: { title: '', location: { hash: '' }, getElementById: id => controls[id] ?? null },
  };
}

test('STOCK-1: whitespace-, blank-line-, or comment-preceded raw UTF-8 BOMs cannot bypass stock.mjs', () => {
  const cases = [
    ['user.cfg', ' \xef\xbb\xbf[NextGen]\nwaterMirror=1\n', ''],
    ['user.cfg', '\t\xef\xbb\xbf\xef\xbb\xbf[ThirdParty]\nmode=1\n', ''],
    ['client.cfg', '\n\xef\xbb\xbf.include "ignored.cfg"\n', ''],
    ['client.cfg', '# header\n  \xef\xbb\xbf.include "unexpected.cfg"\n', ''],
    ['user.cfg', '[ClientGame]\n\xef\xbb\xbf// [NextGen]\nwaterMirror=1\n', '[ClientGame]\n'],
    ['user.cfg', '[ClientGame]\n  \xef\xbb\xbfsceneGrade=1\nkeep=2\n', '[ClientGame]\nkeep=2\n'],
    ['user.cfg', '\n\xef\xbb\xbf   \n[ClientGame]\nkeep=1\n', '[ClientGame]\nkeep=1\n'],
    ['user.cfg', '[ClientGame]\n\xef\xbb\xbf# note\nkeep=1\n', '[ClientGame]\nkeep=1\n'],
  ];
  for (const [name, input, expected] of cases) {
    assert.equal(filterStockConfig(name, input), expected, `${name}: ${JSON.stringify(input)}`);
    const mapped = mapStockRestore(name, toBytes(input));
    assert.equal(fromBytes(mapped), expected, `mapStockRestore ${name}: ${JSON.stringify(input)}`);
  }
  // Mixed UTF-16 U+FEFF + raw UTF-8 BOM decoded as Latin-1 in filterStockConfig / stockLines.
  assert.equal(filterStockConfig('user.cfg', '\t\xef\xbb\xbf\ufeff\xef\xbb\xbf[ThirdParty]\nmode=1\n'), '');
  assert.equal(filterStockConfig('user.cfg', '[ClientGame]\n  \ufeff\xef\xbb\xbfsceneGrade=1\nkeep=2\n'), '[ClientGame]\nkeep=2\n');
  assert.deepEqual(stockLines(' \xef\xbb\xbf[ClientGame]\n\t\xef\xbb\xbf\ufefflabel=ok\n'), ['[ClientGame]', 'label=ok']);
});

test('STOCK-2: .include with NUL byte in trailing comment is stripped', () => {
  const input = '.include "login.cfg" # ok\0hidden\n';
  assert.equal(filterStockConfig('client.cfg', input), '.include "login.cfg"\n');
  assert.equal(fromBytes(mapStockRestore('client.cfg', toBytes(input))), '.include "login.cfg"\n');
});

test('STOCK-3: unclosed [ section header resets active section and is dropped', () => {
  const input = '[ClientGame]\nkeepBefore=1\n[NextGen\nwaterMirror=1\n[ClientAudio]\nmusic=1\n';
  assert.equal(filterStockConfig('user.cfg', input), '[ClientGame]\nkeepBefore=1\n[ClientAudio]\nmusic=1\n');
  const terrainLeak = '[ClientGame]\n[ClientTerrain\nterrainHexBlend=1\n';
  assert.equal(filterStockConfig('user.cfg', terrainLeak), '[ClientGame]\n');
  const trailingUnclosed = '[ClientGame]\nkeep=1\n[\n';
  assert.equal(filterStockConfig('user.cfg', trailingUnclosed), '[ClientGame]\nkeep=1\n');
});

test('STOCK-4: mapStockRestore normalizes nested dot/dot-dot aliases resolving to root startup cfgs', () => {
  const dirty = toBytes('[NextGen]\nwaterMirror=1\n');
  for (const path of ['sub/../user.cfg', 'a/b/../../client.cfg', 'dir\\..\\OPTIONS.CFG', './a/.././live.cfg']) {
    const out = mapStockRestore(path, dirty);
    assert.equal(fromBytes(out), '', `expected filtered output for ${path}`);
  }
  // Subdirectory files and escaping parent-relative paths remain untouched.
  for (const path of ['profiles/user.cfg', '../user.cfg', 'sub/../../user.cfg', 'sub/../custom.cfg']) {
    assert.equal(mapStockRestore(path, dirty), dirty, `expected passthrough for ${path}`);
  }
});

test('HIST-1: historicalFiles handles non-zero-offset plain Uint8Array inputs consistently', () => {
  const raw = Buffer.from('[NextGen]\nwaterMirror=1\n[ClientGame]\nkeep=1\n', 'latin1');
  const backing = new Uint8Array(raw.length + 12);
  backing.fill(0x5a);
  backing.set(raw, 6);
  const view = backing.subarray(6, 6 + raw.length);
  const out = historicalFiles(new Map([['user.cfg', view]]), []);
  assert.equal(out.get('user.cfg').toString('latin1'), '[ClientGame]\nkeep=1\n');
});

test('BOOT-1: readProfileBytes cancels streams on malformed/detached/oversized chunks, avoids aliasing, and checks Content-Length', async t => {
  installBootGlobals(t);
  t.mock.method(console, 'warn', () => {});
  const entry = 'f5492-stream-fixture.mjs';
  const hook = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier !== '/native/' + entry) return next(specifier, ctx);
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent('export default () => ({ FS: { mkdir() {}, chdir() {}, writeFile() {}, readFile() { return new Uint8Array(); } }, callMain() {} })'),
      };
    },
  });
  t.after(() => hook.deregister());

  const makeStreamResponse = (steps, headers = {}, onCancel = () => {}) => ({
    status: 200,
    ok: true,
    headers: new Headers(headers),
    body: {
      getReader() {
        let i = 0;
        let locked = true;
        return {
          async read() {
            if (i >= steps.length) return { done: true, value: undefined };
            return steps[i++]();
          },
          async cancel() { onCancel(); },
          releaseLock() { locked = false; },
          get locked() { return locked; },
        };
      },
    },
  });

  // 1. Non-Uint8Array chunk cancels reader.
  {
    let cancelled = 0;
    const cfg = makeBaseLaunch('historical', { entry, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return makeStreamResponse([() => ({ done: false, value: 'bad-chunk' })], {}, () => { cancelled++; });
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), /invalid size/);
    fetchMock.mock.restore();
    assert.equal(cancelled, 1);
  }

  // 2. Null step object from reader.read() cancels reader.
  {
    let cancelled = 0;
    const cfg = makeBaseLaunch('historical', { entry, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return makeStreamResponse([() => null], {}, () => { cancelled++; });
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), /invalid size/);
    fetchMock.mock.restore();
    assert.equal(cancelled, 1);
  }

  // 3. Reused scratch buffer chunk is copied immediately (no aliasing corruption).
  {
    const scratch = new Uint8Array(8);
    const written = new Map();
    const entry2 = 'f5492-alias-fixture.mjs';
    const hook2 = registerHooks({
      resolve(specifier, ctx, next) {
        if (specifier !== '/native/' + entry2) return next(specifier, ctx);
        globalThis.__f5492Written = written;
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export default () => ({ FS: { mkdir() {}, chdir() {}, writeFile(p, d) { globalThis.__f5492Written.set(p, d); } }, callMain() {} })'),
        };
      },
    });
    const cfg = makeBaseLaunch('historical', { entry: entry2, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return makeStreamResponse([
        () => { scratch.set(toBytes('[Client]')); return { done: false, value: scratch }; },
        () => { scratch.set(toBytes('\nkeep=42')); return { done: false, value: scratch }; },
      ]);
    });
    try {
      const { doc } = makeDom();
      await boot(doc);
      assert.equal(fromBytes(written.get('/swg/client.cfg')), '[Client]\nkeep=42');
    } finally {
      fetchMock.mock.restore();
      hook2.deregister();
      delete globalThis.__f5492Written;
    }
  }

  // 4. Truncated stream vs Content-Length fails closed (when no content-encoding).
  {
    const cfg = makeBaseLaunch('historical', { entry, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return makeStreamResponse([() => ({ done: false, value: toBytes('short') })], { 'content-length': '20' });
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), /invalid size/);
    fetchMock.mock.restore();
  }

  // 5. Non-200 status (e.g. 206 Partial Content) on cfg fetch cancels body and rejects.
  {
    let cancelled = 0;
    const cfg = makeBaseLaunch('historical', { entry, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return { status: 206, ok: true, body: { async cancel() { cancelled++; } } };
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), /206/);
    fetchMock.mock.restore();
    assert.equal(cancelled, 1);
  }

  // 6. Oversized cfg (> 1 MiB) cancels stream and rejects.
  {
    let cancelled = 0;
    const cfg = makeBaseLaunch('historical', { entry, cfgs: ['client.cfg'], args: ['--'] });
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      return makeStreamResponse([() => ({ done: false, value: new Uint8Array(1024 * 1024 + 1) })], {}, () => { cancelled++; });
    });
    const { doc } = makeDom();
    await assert.rejects(() => boot(doc), /invalid size/);
    fetchMock.mock.restore();
    assert.equal(cancelled, 1);
  }
});

test('BOOT-2: getJson tolerates valid JSON null error bodies without TypeError', async t => {
  installBootGlobals(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    new Response('null', { status: 503, headers: { 'content-type': 'application/json' } }));
  t.after(() => fetchMock.mock.restore());
  const { doc } = makeDom();
  await assert.rejects(() => boot(doc), /^Error: 503$/);
});

test('BOOT-3: checkLaunch enforces string types for bootId/profileNamespace and validates entry/present', () => {
  const base = makeBaseLaunch('historical');
  checkLaunch(base);
  const withoutOptional = { ...base };
  delete withoutOptional.entry;
  delete withoutOptional.present;
  checkLaunch(withoutOptional);

  const badOverrides = [
    { bootId: { toString: () => VALID_HEX32 } },
    { profileNamespace: { toString: () => HIST_NS } },
    { entry: '../../evil.mjs' },
    { entry: '//attacker.example/x.mjs' },
    { entry: 'client.mjs?x=1' },
    { entry: 'client.wasm' },
    { entry: 'a..b.mjs' },
    { entry: '' },
    { entry: 123 },
    { present: 'iframe' },
    { present: null },
  ];
  for (const override of badOverrides) {
    assert.throws(() => checkLaunch({ ...base, ...override }), /Invalid native selection/, JSON.stringify(override));
  }
});

test('BOOT-4: bindArchives rejects non-numeric _malloc returns and handles Memory64 BigInt safely', () => {
  const catalog = {
    version: 1,
    edition: 'historical',
    files: [{ name: 'sku0_client.toc', id: VALID_HEX32, bytes: 48, priority: 0 }],
  };
  let freed = 0;
  const badMod = {
    HEAPU8: new Uint8Array(512),
    _malloc: () => '100',
    _free: () => { freed++; },
    _swg_archive_count: () => 0,
    _swg_archive_add: () => 1,
    _swg_archive_seal: () => 1,
  };
  assert.throws(() => bindArchives(badMod, catalog), /invalid native archive staging range/);
  assert.equal(freed, 1);

  const seen = [];
  const bigMod = {
    HEAPU8: new Uint8Array(512),
    _malloc: () => 64n,
    _free: () => {},
    _swg_archive_count: () => 0,
    _swg_archive_add: (p, idPtr) => { seen.push([p, idPtr]); return 1; },
    _swg_archive_seal: () => 1,
  };
  const telemetry = [];
  bindArchives(bigMod, catalog, info => telemetry.push(info));
  assert.deepEqual(seen, [[64n, 160n]]);
  assert.deepEqual(telemetry, [{ memory64: true, archiveCount: 1 }]);
});

test('BOOT-5: artworkNotice null guard, screenSnapshot -0 normalization, onAbort Symbol, and no pagehide leak on bindArchives failure', async t => {

  const snap = screenSnapshot({
    swgScreen: { active: true, displayMs: -0, id: -0, shown: -0, failed: -0, width: 1024, height: 768 },
  });
  assert.equal(Object.is(snap.displayMs, 0), true);
  assert.equal(Object.is(snap.id, 0), true);
  assert.equal(Object.is(snap.shown, 0), true);
  assert.equal(Object.is(snap.failed, 0), true);

  const { listeners } = installBootGlobals(t);
  t.mock.method(console, 'warn', () => {});
  let capturedOpts = null;
  globalThis.__f5492Capture = opts => { capturedOpts = opts; };
  t.after(() => { delete globalThis.__f5492Capture; });

  const entry = 'f5492-lifecycle-fixture.mjs';
  const hook = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier !== '/native/' + entry) return next(specifier, ctx);
      const src = `
        export default opts => {
          globalThis.__f5492Capture(opts);
          return {
            FS: { mkdir() {}, chdir() {}, writeFile() {} },
            HEAPU8: new Uint8Array(512),
            _malloc: () => 64,
            _free() {},
            _swg_archive_count: () => 0,
            _swg_archive_add: () => 0,
            _swg_archive_seal: () => 0,
            callMain() {},
          };
        };
      `;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src) };
    },
  });
  t.after(() => hook.deregister());

  const cfg = makeBaseLaunch('historical', { entry, archives: true, cfgs: [], args: ['--'] });
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url === '/native/archive/manifest') {
      return Response.json({
        version: 1,
        edition: 'historical',
        files: [{ name: 'sku0_client.toc', id: VALID_HEX32, bytes: 48, priority: 0 }],
      });
    }
    throw new Error('unexpected fetch: ' + url);
  });
  t.after(() => fetchMock.mock.restore());

  const { doc, status } = makeDom();
  await assert.rejects(() => boot(doc), /cannot register archive/);
  assert.equal((listeners.get('pagehide') ?? []).length, 0, 'pagehide listener must not leak on failed boot');

  // Symbol and null-prototype onAbort arguments must not throw.
  assert.doesNotThrow(() => capturedOpts.onAbort(Symbol('fatal')));
  assert.match(status.textContent, /Symbol\(fatal\)/);
  assert.doesNotThrow(() => capturedOpts.onAbort(Object.create(null)));
  assert.match(status.textContent, /unknown error/);
});

test('HTML & CSS: strict CSP compliance with zero inline scripts/styles or external subresources', () => {
  const html = readFileSync(new URL('../public/native/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');

  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc="\/native\/)/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(css, /url\s*\(/i);
  assert.doesNotMatch(css, /@import\b/i);
  assert.doesNotMatch(css, /https?:\/\//i);
});
