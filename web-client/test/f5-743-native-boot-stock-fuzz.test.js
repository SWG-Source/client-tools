import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  attachUserProfile, bindArchives, boot, checkLaunch, createBootTelemetry, displayOptions, sameLaunch,
  screenSnapshot,
} from '../public/native/boot.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VALID_HEX32 = 'a'.repeat(32);
const HIST_NS = 'swg-v1-historical-0123456789ab';
const SOURCE_NS = 'swg-v1-source-0123456789ab';

const toLatin1Bytes = s => Uint8Array.from(s, ch => ch.charCodeAt(0) & 0xff);
const fromLatin1Bytes = b => {
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return out;
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLaunch(edition = 'historical', overrides = {}) {
  const source = edition === 'source';
  return {
    ready: true,
    bootId: source ? 'b'.repeat(32) : 'a'.repeat(32),
    edition,
    profileNamespace: source ? SOURCE_NS : HIST_NS,
    cfgs: source ? ['client.cfg', 'custom.cfg', 'options.cfg'] : ['client.cfg'],
    args: ['--'],
    entry: 'f5743-client.mjs',
    present: 'canvas',
    archives: false,
    memory64: source,
    udp: 'ws://127.0.0.1:0/udp',
    ...overrides,
  };
}

function installBootGlobals(t) {
  const keys = [
    'crossOriginIsolated',
    '__swgBootTelemetry',
    '__swgScreenSnapshot',
    'addEventListener',
    'removeEventListener',
  ];
  const saved = keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const listeners = new Map();
  t.after(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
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

function makeDom(hash = '') {
  const classes = new Set();
  const status = {
    hidden: false,
    textContent: '',
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      has(name) {
        return classes.has(name);
      },
    },
  };
  const els = {
    status,
    canvas: { id: 'canvas', focus() {} },
    draw: { id: 'draw', hidden: false },
  };
  return {
    status,
    classes,
    doc: {
      title: 'SWG native client',
      location: { hash },
      getElementById: id => els[id] ?? null,
    },
  };
}

function registerFixtureClient(t, entry, sourceFactory) {
  const hook = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier !== '/native/' + entry) return next(specifier, ctx);
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(sourceFactory()),
      };
    },
  });
  t.after(() => hook.deregister());
}

test('F5-743 STOCK: bidi/format invisibles, quote-interleaved keys, single-quoted paths, and trailing-dot restore bypasses are blocked', () => {
  const src = readFileSync(join(ROOT, 'public/native/stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use /g or /y regexes');

  const bidiAndFormat = [
    '\u00ad', '\u034f', '\u061c', '\u180e',
    '\u200e', '\u200f',
    '\u202a', '\u202b', '\u202c', '\u202d', '\u202e',
    '\u2061', '\u2062', '\u2063', '\u2064',
    '\u2066', '\u2067', '\u2068', '\u2069',
    // Raw UTF-8 equivalents decoded as Latin-1
    '\xc2\xad', '\xcd\x8f', '\xd8\x9c', '\xe1\xa0\x8e',
    '\xe2\x80\x8e', '\xe2\x80\x8f',
    '\xe2\x80\xaa', '\xe2\x80\xae',
    '\xe2\x81\xa1', '\xe2\x81\xa4',
    '\xe2\x81\xa6', '\xe2\x81\xa9',
  ];
  const dirtyCfg = toLatin1Bytes('[UnknownGroup]\nscreenHeight=2160\n');

  for (const ch of bidiAndFormat) {
    const cases = [
      ['options.cfg', `${ch}[UnknownGroup]\nscreenWidth=3840\n`],
      ['options.cfg', `[Unknown${ch}Group]\nscreenWidth=3840\n`],
      ['options.cfg', `[ClientGraphics/${ch}PostProcessing]\nwindowed=1\n`],
      ['user.cfg', `//${ch}[UnknownGroup]\nscreenHeight=2160\n`],
      ['user.cfg', `// ${ch}[UnknownGroup]\nscreenHeight=2160\n`],
      ['user.cfg', `[SharedFile]\nsearch${ch}Tree_00_9=bad.tre\n`, '[SharedFile]\n'],
      ['user.cfg', `[SharedFile]\n"${ch}"searchTree_00_9=bad.tre\n`, '[SharedFile]\n'],
      ['user.cfg', `[ClientGame]\npath="${ch}../secret"\n`, '[ClientGame]\n'],
      ['user.cfg', `[ClientGame]\npath='${ch}../secret'\n`, '[ClientGame]\n'],
      ['client.cfg', `${ch}.include "custom.cfg"\n`],
    ];
    for (const [file, input, expected = ''] of cases) {
      assert.equal(filterStockConfig(file, input), expected, `${file} filtering ${JSON.stringify(input)}`);
    }

    // mapStockRestore must also block root startup aliases carrying bidi/format/trailing dots.
    for (const p of [
      `client.cfg${ch}`,
      `${ch}client.cfg`,
      `client.cfg.${ch}.`,
      `sub/../client.cfg.${ch}. `,
    ]) {
      const out = fromLatin1Bytes(mapStockRestore(p, dirtyCfg));
      assert.equal(out, '', `mapStockRestore bypassed for ${JSON.stringify(p)}`);
    }
  }

  // Quote-interleaved invisible prefixes on forbidden keys (previously bypassed line 199).
  for (const qk of [
    '""\u200bsearchTree_00_9=bad.tre\n',
    '"\u200b"searchTree_00_9=bad.tre\n',
    '"\xe2\x80\x8b"searchTree_00_9=bad.tre\n',
    '"\xef\xbb\xbf"searchTree_00_9=bad.tre\n',
    "'\u200b'\"searchTree_00_9.\"=bad.tre\n",
    '".\u200b"searchTree_00_9=bad.tre\n',
  ]) {
    const out = filterStockConfig('user.cfg', `[SharedFile]\n${qk}`);
    assert.equal(out, '[SharedFile]\n', `forbidden key bypassed: ${JSON.stringify(qk)}`);
  }

  // Single-quoted path traversal & Windows absolute path values.
  for (const badPath of [
    "[ClientGame]\npath='../secret'\nkeep=1\n",
    "[ClientGame]\npath='C:\\secret'\nkeep=1\n",
    `[ClientGame]\npath="a\\"'../secret'"\nkeep=1\n`,
    "[ClientGame]\npath='''../secret'\nkeep=1\n",
  ]) {
    assert.equal(filterStockConfig('user.cfg', badPath), '[ClientGame]\nkeep=1\n', JSON.stringify(badPath));
  }

  // Safe Latin-1 lines remain unchanged (byte identity preserved).
  const safe = '[ClientGame]\r\npath="relative/sample.dds"\r\nkeep=1\n';
  const safeBytes = toLatin1Bytes(safe);
  assert.equal(filterStockConfig('user.cfg', safe), safe);
  assert.equal(mapStockRestore('user.cfg', safeBytes), safeBytes);
  assert.equal(stockLines('[ClientGame]\nkeep=1\n')[0], '[ClientGame]');
});

test('F5-743 STOCK-PERF: 50k adversarial inputs stay linear and deterministic fuzz enforces idempotence', () => {
  const dirty = toLatin1Bytes('[UnknownGroup]\nsecret=1\n');
  const cases = [
    ['50k spaces + a', ' '.repeat(50_000) + 'a', 'filter'],
    ['50k zwsp + a', '\u200b'.repeat(50_000) + 'a', 'filter'],
    ['50k bidi + a', '\u200e'.repeat(50_000) + 'a', 'filter'],
    ['50k raw bidi + a', '\xe2\x80\x8e'.repeat(16_667) + 'a', 'filter'],
    ['50k u3000 trailing', 'a' + '\u3000'.repeat(50_000), 'filter'],
    ['50k raw nbsp trailing', 'a' + '\xc2\xa0'.repeat(25_000), 'filter'],
    ['50k quotes+dots+zwsp =', '"' + '.\u200b"'.repeat(12_500) + '=1', 'filter'],
    ['50k = signs', 'a' + '=x'.repeat(25_000), 'filter'],
    ['50k escaped quotes', 'a="' + '\\"'.repeat(25_000) + '"', 'filter'],
    ['50k backslashes in quote', 'a="' + '\\'.repeat(50_000) + '"', 'filter'],
    ['50k ClientGraphics spaces', '[ClientGraphics' + ' '.repeat(50_000) + '/PostProcessing]', 'filter'],
    ['50k spaces before &', 'a="x"' + ' '.repeat(50_000) + '&', 'filter'],
    ['50k unclosed [', '['.repeat(50_000), 'filter'],
    ['50k nested //', '//'.repeat(25_000) + '[UnknownGroup]', 'filter'],
    ['50k mapStockRestore dots', '.'.repeat(50_000), 'restore'],
    ['50k mapStockRestore bidi+dots', 'client.cfg' + '.\u200e'.repeat(25_000), 'restore'],
    ['50k mapStockRestore segs', 'a/'.repeat(25_000) + 'client.cfg', 'restore'],
    ['50k mapStockRestore a/..', 'a/../'.repeat(10_000) + 'client.cfg', 'restore'],
  ];

  // Warm up once before timing.
  filterStockConfig('user.cfg', 'a=1\n');
  mapStockRestore('client.cfg', dirty);

  for (const [label, input, kind] of cases) {
    const t0 = performance.now();
    if (kind === 'restore') {
      mapStockRestore(input, dirty);
    } else {
      filterStockConfig('user.cfg', input);
      stockLines(input);
    }
    const dt = performance.now() - t0;
    assert.ok(dt < 250, `${label} exceeded linear budget: ${dt.toFixed(1)} ms`);
  }

  // Deterministic fuzz over bidi/format/invisible/quote/dot combinations.
  const rng = mulberry32(0x7430001);
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const inv = ['', ' ', '\t', '\ufeff', '\xef\xbb\xbf', '\u200b', '\xe2\x80\x8b', '\u200e', '\xe2\x80\x8e', '\u202e', '\u2066', '\u00ad', '\xc2\xa0'];
  const midInv = ['', '\ufeff', '\xef\xbb\xbf', '\u200b', '\xe2\x80\x8b', '\u200e', '\xe2\x80\x8e', '\u202e', '\u2066', '\u00ad', '\xc2\xa0'];
  const latin1Inv = ['', ' ', '\t', '\x85', '\xa0', '\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8e', '\xe2\x80\xae', '\xe2\x81\xa6', '\xc2\xad', '\xc2\xa0'];
  const latin1MidInv = ['', '\x85', '\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8e', '\xe2\x80\xae', '\xe2\x81\xa6', '\xc2\xad', '\xc2\xa0'];
  const punct = ['', '"', "'", '.'];
  for (let i = 0; i < 400; i++) {
    const pre = pick(inv) + pick(punct) + pick(inv) + pick(punct) + pick(inv);
    const mid = pick(midInv);
    const suf = pick(inv) + pick(punct) + pick(inv);
    const line = `${pre}search${mid}Tree_00_9${suf}=evil.tre\n`;
    const input = `[SharedFile]\n${line}[ClientGame]\nkeep=1\n`;
    const out = filterStockConfig('user.cfg', input);
    assert.equal(/evil\.tre|search.*Tree/i.test(out), false, `fuzz #${i} leaked: ${JSON.stringify(input)} => ${JSON.stringify(out)}`);
    assert.equal(filterStockConfig('user.cfg', out), out, `fuzz #${i} not idempotent`);

    const lPre = pick(latin1Inv) + pick(punct) + pick(latin1Inv) + pick(punct) + pick(latin1Inv);
    const lMid = pick(latin1MidInv);
    const lSuf = pick(latin1Inv) + pick(punct) + pick(latin1Inv);
    const lInput = `[SharedFile]\n${lPre}search${lMid}Tree_00_9${lSuf}=evil.tre\n[ClientGame]\nkeep=1\n`;
    const restored = fromLatin1Bytes(mapStockRestore(`client.cfg${pick(['', '.', '. '])}${pick(latin1Inv)}`, toLatin1Bytes(lInput)));
    assert.equal(/evil\.tre|search.*Tree/i.test(restored), false, `restore fuzz #${i} leaked`);
  }
});

test('F5-743 BOOT-PARSE: checkLaunch, sameLaunch, bindArchives, screenSnapshot, and telemetry resist adversarial inputs', () => {
  const base = makeLaunch('source');
  checkLaunch(base);
  assert.equal(sameLaunch(base, { ...base }), true);
  assert.equal(sameLaunch(base, { ...base, edition: 'historical' }), false);

  // __proto__, duplicate keys, oversized strings, control/NUL chars, sparse arrays.
  const sparseCfgs = ['client.cfg', , 'custom.cfg']; // eslint-disable-line no-sparse-arrays
  const badConfigs = [
    null,
    Object.create(null),
    { ...base, edition: '__proto__' },
    { ...base, edition: 'unknown' },
    { ...base, bootId: VALID_HEX32 + '\x00' },
    { ...base, bootId: 'A'.repeat(32) },
    { ...base, profileNamespace: SOURCE_NS + '\x00' },
    { ...base, profileNamespace: HIST_NS },
    { ...base, entry: 'a'.repeat(120) + '.mjs' },
    { ...base, entry: 'cli\x00ent.mjs' },
    { ...base, entry: '__proto__/x.mjs' },
    { ...base, present: '__proto__' },
    { ...base, cfgs: ['__proto__'] },
    { ...base, cfgs: ['client.cfg', 'client.cfg'] },
    { ...base, cfgs: sparseCfgs },
    { ...base, args: ['--', '@custom.cfg', , '@options.cfg'] }, // eslint-disable-line no-sparse-arrays
  ];
  for (const cfg of badConfigs) {
    assert.throws(() => checkLaunch(cfg), /Invalid native selection/);
  }

  // bindArchives: corrupt catalogs, duplicates, bad player files, bad _malloc pointers.
  const makeMod = (ptr = 64) => {
    const state = { freed: 0, added: 0 };
    return {
      state,
      HEAPU8: new Uint8Array(4096),
      _malloc: () => ptr,
      _free: () => { state.freed++; },
      _swg_archive_count: () => 0,
      _swg_archive_add: () => { state.added++; return 1; },
      _swg_archive_seal: () => state.added,
    };
  };
  const validFile = { name: 'sku0_client.toc', id: '1'.repeat(32), bytes: 64, priority: 0 };
  const lights = { name: 'defaultLights.iff', id: '2'.repeat(32), bytes: 24 };
  const catalog = { version: 1, edition: 'source', files: [validFile], playerFiles: [lights] };
  const sourceMod = makeMod();
  assert.deepEqual(bindArchives(sourceMod, catalog), [{ name: validFile.name, priority: 0 }]);
  assert.deepEqual(sourceMod.state, { added: 2, freed: 1 });
  const asset = { name: 'texture/any.dds', id: '3'.repeat(32), bytes: 128 };
  const maxPath = 'x/'.concat('a'.repeat(253), '.dds');
  const fullList = Array.from({ length: 3584 }, (_, i) => ({
    name: i === 0 ? maxPath : 'texture/' + i + '.dds',
    bytes: i === 0 ? 2147483647 : 1,
    id: i.toString(16).padStart(32, '0'),
  }));
  const fullMod = makeMod(64n);
  bindArchives(fullMod, { ...catalog, playerFiles: fullList });
  assert.deepEqual(fullMod.state, { added: 3585, freed: 1 });
  for (const badCat of [
    null,
    { version: 2, edition: 'source', files: [validFile] },
    { version: 1, edition: '__proto__', files: [validFile] },
    { version: 1, edition: 'source', files: [] },
    { version: 1, edition: 'source', files: [validFile, { ...validFile, id: '2'.repeat(32) }] },
    { version: 1, edition: 'source', files: [validFile, { ...validFile, name: 'b.tre' }] },
    { version: 1, edition: 'source', files: [{ name: '../evil.tre', id: '1'.repeat(32), bytes: 64, priority: 0 }] },
    { version: 1, edition: 'source', files: [{ name: 'a\x00.tre', id: '1'.repeat(32), bytes: 64, priority: 0 }] },
    { version: 1, edition: 'source', files: [{ name: 'a.tre', id: '1'.repeat(32), bytes: 64, priority: 100 }] },
    { ...catalog, playerFiles: [] },
    { ...catalog, playerFiles: [...fullList, asset] },
    { ...catalog, playerFiles: [null] },
    { ...catalog, playerFiles: [lights, { ...asset, id: lights.id }] },
    { ...catalog, playerFiles: [asset, { ...asset, id: lights.id }] },
    { ...catalog, edition: 'historical', playerFiles: [asset] },
    ...['any.dds', '/texture/any.dds', 'texture//any.dds', 'texture/../any.dds', 'texture/x..y.dds',
      'texture/any.cfg', 'texture/any.exe', 'a' + maxPath].map(name => ({ ...catalog, playerFiles: [{ ...asset, name }] })),
    ...[0, -1, 1.5, 2147483648, '1'].map(bytes => ({ ...catalog, playerFiles: [{ ...asset, bytes }] })),
    { ...catalog, playerFiles: [{ ...lights, bytes: 23 }] },
    { ...catalog, playerFiles: [{ ...lights, bytes: 25 }] },
    { ...catalog, playerFiles: [{ ...lights, name: 'other.iff' }] },
    { ...catalog, playerFiles: [{ ...lights, name: 'defaultlights.iff' }] },
    { ...catalog, playerFiles: [lights, { ...lights, id: '3'.repeat(32) }] },
    { ...catalog, edition: 'historical' },
    { ...catalog, playerFiles: [{ ...lights, id: validFile.id }] },
  ]) {
    const badMod = makeMod();
    assert.throws(() => bindArchives(badMod, badCat));
    assert.deepEqual(badMod.state, { added: 0, freed: 0 });
  }
  for (const badPtr of [NaN, Infinity, -1, -1n, 0, 0n, 1.5, '64', BigInt(Number.MAX_SAFE_INTEGER) + 2n]) {
    const mod = makeMod(badPtr);
    assert.throws(() => bindArchives(mod, { version: 1, edition: 'source', files: [validFile] }));
    if (badPtr && !Number.isNaN(badPtr)) assert.equal(mod.state.freed, 1);
  }
  // Valid Memory64 BigInt + __proto__.tre name does not pollute Object.prototype.
  const protoMod = makeMod(64n);
  const mounts = bindArchives(protoMod, {
    version: 1,
    edition: 'source',
    files: [
      { name: '__proto__.tre', id: '1'.repeat(32), bytes: 64, priority: 2 },
      { name: 'alpha.toc', id: '2'.repeat(32), bytes: 64, priority: 0 },
    ],
  });
  assert.deepEqual(mounts.map(m => m.name), ['alpha.toc', '__proto__.tre']);
  assert.equal(({}).polluted, undefined);

  // screenSnapshot ignores getters and handles throwing Proxy safely.
  let getterRan = false;
  assert.equal(screenSnapshot({ get swgScreen() { getterRan = true; return {}; } }), null);
  assert.equal(getterRan, false);
  assert.equal(screenSnapshot(new Proxy({}, { getOwnPropertyDescriptor() { throw Error('trap'); } })), null);

  // createBootTelemetry ignores unknown stages and non-allowlisted editions.
  const tel = createBootTelemetry(() => 10);
  tel.setConfig({ edition: '__proto__', present: 'iframe', cfgs: [1, 2] });
  const snap = tel.record('__proto__', 999);
  assert.equal(snap.edition, null);
  assert.equal(snap.present, null);
  assert.equal(Object.hasOwn(snap.stages, '__proto__'), false);
  assert.deepEqual(displayOptions({ present: 'canvas', entry: 'c.mjs' }, 'IN', 'DR'), {
    canvas: 'IN',
    SWG_CANVAS: '#canvas',
    SWG_FULLSCREEN: ':root',
    mainScriptUrlOrBlob: '/native/c.mjs',
  });
  assert.deepEqual(displayOptions({ present: 'draw', entry: 'c.mjs' }, 'IN', 'DR'), {
    canvas: 'DR',
    SWG_CANVAS: '#canvas',
    SWG_FULLSCREEN: ':root',
  });
});

test('F5-743 BOOT-ISOLATION: source -> Historical -> source switch isolates mounts, profile, and fails closed on corrupt/mismatched manifest', async t => {
  installBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const entry = 'f5743-isolation-client.mjs';
  const stateKey = '__f5743IsolationState';
  const state = { seq: 0, attaches: [], runs: [] };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  registerFixtureClient(t, entry, () => `
    export default opts => {
      const s = globalThis.${stateKey};
      const id = ++s.seq;
      const fs = new Map();
      const mod = {
        id,
        opts,
        memory64: true,
        swgScreen: { active: true, displayMs: 12, id, shown: id, failed: 0, width: 1024, height: 768 },
        FS: {
          mkdir() {},
          chdir() {},
          writeFile(p, d) { fs.set(p, d); },
          readFile(p) { return fs.get(p) ?? new Uint8Array(); },
          mount() {},
          symlink() {},
          syncfs(_pop, cb) { cb(null); },
        },
        IDBFS: {},
        SWGUSERFS: {
          async attach(o) { s.attaches.push({ id, o }); },
          flush() { return Promise.resolve(); },
        },
        HEAPU8: new Uint8Array(4096),
        _malloc: () => 64n,
        _free() {},
        _swg_archive_count: () => 0,
        _swg_archive_add: () => 1,
        _swg_archive_seal: () => 1,
        callMain(args) { s.runs.push({ id, args, files: [...fs.keys()] }); },
      };
      return mod;
    };
  `);

  let handler = () => Response.json({ ready: false });
  const fetchMock = t.mock.method(globalThis, 'fetch', (url, init) => handler(url, init));
  t.after(() => fetchMock.mock.restore());

  const makeHandler = (cfg, manifestResp) => (url) => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url === '/native/archive/manifest') return manifestResp();
    if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    throw Error('unexpected fetch: ' + url);
  };

  const dom = makeDom('');

  // 1. A start from the player's own settings.
  const sourceCfg1 = makeLaunch('source', { entry, archives: true, present: 'draw' });
  handler = makeHandler(sourceCfg1, () => new Response(JSON.stringify({
    version: 1,
    edition: 'source',
    files: [{ name: 'sku0_client.toc', id: '1'.repeat(32), bytes: 64, priority: 0 }],
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }));
  await boot(dom.doc);
  assert.equal(state.attaches[0].o.namespace, SOURCE_NS);
  assert.equal(state.attaches[0].o.mapRestoredFile, undefined);
  assert.equal(state.attaches[0].o.ignoreRootConfigs, true);
  assert.deepEqual(Object.keys(state.attaches[0].o.inputs), sourceCfg1.cfgs);
  assert.deepEqual(state.runs[0].files, ['/swg/client.cfg', '/swg/custom.cfg', '/swg/options.cfg']);
  assert.equal(globalThis.__swgScreenSnapshot()?.id, 1);

  // 2. Switch to Historical: Historical namespace + mapStockRestore applied, no other cfg leaks.
  const histCfg = makeLaunch('historical', { entry, archives: true, present: 'canvas' });
  handler = makeHandler(histCfg, () => Response.json({
    version: 1,
    edition: 'historical',
    files: [{ name: 'sku0_client.toc', id: '1'.repeat(32), bytes: 64, priority: 0 }],
  }));
  await boot(dom.doc);
  assert.equal(state.attaches[1].o.namespace, HIST_NS);
  assert.equal(typeof state.attaches[1].o.mapRestoredFile, 'function');
  assert.equal(state.attaches[1].o.ignoreRootConfigs, true);
  assert.deepEqual(Object.keys(state.attaches[1].o.inputs), histCfg.cfgs);
  assert.equal(globalThis.__swgScreenSnapshot(), null);
  assert.deepEqual(state.runs[1].files, ['/swg/client.cfg']);

  // 3. Returning to source stages only the current selection, even after removing custom.cfg.
  const sourceCfg2 = makeLaunch('source', { entry, archives: true, present: 'draw', bootId: 'c'.repeat(32), cfgs: ['client.cfg', 'options.cfg'] });
  handler = makeHandler(sourceCfg2, () => Response.json({
    version: 1,
    edition: 'source',
    files: [{ name: 'sku0_client.toc', id: '1'.repeat(32), bytes: 64, priority: 0 }],
  }));
  await boot(dom.doc);
  assert.equal(state.attaches[2].o.namespace, SOURCE_NS);
  assert.equal(state.attaches[2].o.mapRestoredFile, undefined);
  assert.equal(state.attaches[2].o.ignoreRootConfigs, true);
  assert.deepEqual(Object.keys(state.attaches[2].o.inputs), sourceCfg2.cfgs);
  assert.deepEqual(state.runs[2].files, ['/swg/client.cfg', '/swg/options.cfg']);
  assert.deepEqual(Object.keys(state.attaches[0].o.inputs), sourceCfg1.cfgs);
  assert.equal(globalThis.__swgScreenSnapshot()?.id, 3);

  // 4. Corrupt manifest / edition mismatch / empty manifest fail closed.
  handler = makeHandler(sourceCfg2, () => new Response('{not-json', { status: 200, headers: { 'content-type': 'application/json' } }));
  await assert.rejects(() => boot(dom.doc));

  handler = makeHandler(sourceCfg2, () => Response.json(null));
  await assert.rejects(() => boot(dom.doc), /catalog is empty/);

  handler = makeHandler(sourceCfg2, () => Response.json({ version: 1, edition: 'historical', files: [{ name: 'a.tre', id: '1'.repeat(32), bytes: 64, priority: 0 }] }));
  await assert.rejects(() => boot(dom.doc), /edition changed/);

  handler = makeHandler(sourceCfg2, () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(() => boot(dom.doc), /Invalid native response/);

  // Direct profile attachment also excludes persisted root configs.
  const optsSeen = [];
  await attachUserProfile({
    SWGUSERFS: { async attach(o) { optsSeen.push(o); } },
  }, makeLaunch('historical', { entry }), {});
  assert.equal(optsSeen[0].namespace, HIST_NS);
  assert.equal(optsSeen[0].ignoreRootConfigs, true);
  assert.equal(typeof optsSeen[0].mapRestoredFile, 'function');
});

test('F5-743 BOOT-RACES: onAbort->onExit preserves locked exit contract and callMain throw clears screen reader', async t => {
  installBootGlobals(t);
  t.mock.method(console, 'warn', () => {});

  const entry = 'f5743-race-client.mjs';
  const stateKey = '__f5743RaceState';
  const state = { opts: null, throwCallMain: false };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  registerFixtureClient(t, entry, () => `
    export default opts => {
      const s = globalThis.${stateKey};
      s.opts = opts;
      return {
        swgScreen: { active: true, displayMs: 5, id: 7, shown: 7, failed: 0, width: 800, height: 600 },
        FS: { mkdir() {}, chdir() {}, writeFile() {} },
        callMain() { if (s.throwCallMain) throw new Error('callMain boom'); },
      };
    };
  `);

  let activeBootId = '1'.repeat(32);
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') {
      return Response.json(makeLaunch('historical', {
        entry,
        archives: false,
        cfgs: [],
        present: state.throwCallMain ? 'draw' : 'canvas',
        bootId: activeBootId,
      }));
    }
    throw Error('unexpected fetch: ' + url);
  });
  t.after(() => fetchMock.mock.restore());

  // 1. Existing contract (native-boot-errors / native-boot-lifecycle-edge):
  //    onExit after onAbort always emits exit status without throwing.
  const dom1 = makeDom('');
  await boot(dom1.doc);
  state.opts.onAbort('fatal oom');
  assert.match(dom1.status.textContent, /The native client stopped: fatal oom/);
  assert.equal(dom1.classes.has('error'), true);
  state.opts.onExit(1);
  assert.match(dom1.status.textContent, /The native client exited \(1\)\./);
  assert.equal(dom1.classes.has('error'), false);

  // Double onAbort still updates cleanly without throwing.
  state.opts.onAbort(Symbol('second'));
  assert.match(dom1.status.textContent, /Symbol\(second\)/);
  assert.equal(dom1.classes.has('error'), true);

  // 2. Synchronous callMain throw on present='draw' clears __swgScreenSnapshot.
  activeBootId = '2'.repeat(32);
  state.throwCallMain = true;
  const dom2 = makeDom('');
  await assert.rejects(() => boot(dom2.doc), /callMain boom/);
  assert.equal(globalThis.__swgScreenSnapshot(), null);
  state.throwCallMain = false;

});
