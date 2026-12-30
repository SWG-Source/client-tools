import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import vm from 'node:vm';
import { parseUniqueJson } from '../lib/unique-json.js';
import { attachUserProfile, checkLaunch, sameLaunch } from '../public/native/boot.mjs';

// Deterministic mulberry32 PRNG.
function makePrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeUserStore() {
  const path = new URL('../native/platform/wasm/userfs/library_swg_userfs.js', import.meta.url);
  const code = readFileSync(path, 'utf8')
    .replaceAll('{{{ cDefs.ENOTEMPTY }}}', '39')
    .replaceAll('{{{ cDefs.EPERM }}}', '1');
  const files = new Map();
  const FS = {
    mkdirTree() {},
    lookupPath() { return { node: {} }; },
    mount(store) {
      files.clear();
      store.mounts.push({ inputs: new Map(), keys: new Set(), stats: { skipped: 0 } });
    },
    writeFile(key, bytes) {
      files.set(key.toLowerCase(), [...bytes]);
    },
  };
  const context = {
    FS,
    indexedDB: {},
    Uint8Array, Map,
    navigator: {},
    setTimeout,
    clearTimeout,
    PATH: { join2: posix.join, dirname: posix.dirname },
    addToLibrary(lib) {
      context.SWGUSERFS = lib.$SWGUSERFS;
    },
  };
  vm.runInNewContext(code, context);
  const { SWGUSERFS } = context;
  const saved = new Map();
  SWGUSERFS.openDb = async () => ({ rows: saved });
  SWGUSERFS.readAll = async db => [...db.rows.values()];
  SWGUSERFS.dropRows = async (db, keys) => keys.forEach(key => db.rows.delete(key));
  SWGUSERFS.bump = () => {};
  // the restoration also tells other tabs and takes in what they stored; neither exists here
  SWGUSERFS.share = () => {};
  SWGUSERFS.takeIn = () => {};
  const save = (filePath, value, original) => saved.set(filePath.toLowerCase(), {
    kind: 'file',
    path: filePath,
    contents: Uint8Array.of(value),
    base: original === undefined ? undefined : SWGUSERFS.digest(Uint8Array.of(original)),
  });
  return { SWGUSERFS, files, saved, save };
}

test('F5-734 refresh ignores arbitrary root configurations across all supported input containers', async () => {
  const config = { edition: 'source', profileNamespace: 'swg-v1-source-0123456789ab', cfgs: ['client.cfg'] };
  const { SWGUSERFS, files, saved, save } = makeUserStore();
  const rng = makePrng(0x734f577a);
  for (let i = 0; i < 64; i++) {
    const suffix = rng() < 0.5 ? '.cfg' : '.inc';
    const name = 'saved.' + i + suffix;
    const mixed = [...name].map(c => rng() < 0.5 ? c.toUpperCase() : c).join('');
    save(mixed, i);
    save('profiles/u/' + mixed, 255 - i);
  }
  save('CLIENT.CFG', 9, 1);
  const before = structuredClone(saved);
  const bytes = Uint8Array.of(1);
  for (const inputs of [
    Object.assign(Object.create(null), { 'CLIENT.CFG': bytes }),
    { './CLIENT.CFG': bytes },
    new Map([['client.cfg', bytes]]),
    [['Client.cfg', bytes]],
  ]) {
    await attachUserProfile({ SWGUSERFS }, config, inputs);
    assert.deepEqual(files.get('/swg/client.cfg'), [1]);
    for (const [path, row] of before) {
      if (path.startsWith('profiles/')) assert.deepEqual(files.get('/swg/' + path), [...row.contents]);
      else if (path !== 'client.cfg') assert.equal(files.has('/swg/' + path), false);
    }
    assert.deepEqual(saved, before);
  }
});

test('F5-734 removes rows with noncanonical paths before restoring the profile', async () => {
  const { SWGUSERFS, files, saved, save } = makeUserStore();
  for (const path of ['./user.cfg', '.\\user.cfg', 'user.cfg\\sub', 'user.cfg\0x', '../startup.inc', '/options.cfg'])
    save(path, 9);
  await attachUserProfile({ SWGUSERFS }, {
    edition: 'source', profileNamespace: 'swg-v1-source-0123456789ab', cfgs: [],
  }, {});
  assert.equal(files.size, 0);
  assert.equal(saved.size, 0);
});

test('F5-734 detects a changed selection and detaches screenshots on profile sync failure', async () => {
  const ns = 'swg-v1-source-0123456789ab';
  const launchA = {
    ready: true,
    bootId: '0123456789abcdef0123456789abcdef',
    edition: 'source',
    profileNamespace: ns,
    cfgs: ['client.cfg'],
    args: ['--'],
  };
  const launchB = { ...launchA, cfgs: ['client.cfg', 'options.cfg'] };
  assert.doesNotThrow(() => checkLaunch(launchA));
  assert.doesNotThrow(() => checkLaunch(launchB));
  assert.equal(sameLaunch(launchA, launchB), false);

  // Rollback: IDBFS syncfs(true) failure detaches screenshot exporter cleanly.
  let detached = 0;
  await assert.rejects(
    () => attachUserProfile(
      {
        SWGUSERFS: { async attach() {} },
        IDBFS: {},
        FS: {
          mkdir() {},
          mount() {},
          syncfs(_pop, cb) { cb(Error('idbfs-down')); },
        },
      },
      { edition: 'source', profileNamespace: ns, cfgs: [] },
      {},
      { screenshots: { attachToUserFs: () => () => { detached++; } } },
    ),
    /idbfs-down/,
  );
  assert.equal(detached, 1);
});

test('F5-734 fuzzes unique JSON keys and malformed values without changing object prototypes', () => {
  const rng = makePrng(0x734f00d1);
  const protoBefore = Object.getOwnPropertyNames(Object.prototype).join(',');

  const dupCases = [
    '{"a":"\\\\","a":1}',
    '{"a":"}","a":2}',
    '{"a":"]","a":2}',
    '{"a":",","a":2}',
    '{"a":1,"\\u0061":2}',
    '{"\\ud800":1,"\\uD800":2}',
    '{"a" : 1, "a": 2}',
    '{"a:b":1,"a:b":2}',
    '{"a":1',
  ];
  for (const text of dupCases) {
    assert.throws(() => parseUniqueJson(text), undefined, text);
  }
  assert.doesNotThrow(() => parseUniqueJson('{"a\\"b":1,"a\\"c":2}'));

  const alphabet = '{}[],:"\\0123456789abcdefutn\n ';
  for (let i = 0; i < 300; i++) {
    const len = 1 + Math.floor(rng() * 80);
    let s = '';
    for (let j = 0; j < len; j++) s += alphabet[Math.floor(rng() * alphabet.length)];
    try { parseUniqueJson(s); } catch (err) { assert.ok(err instanceof Error); }
  }

  assert.equal(Object.getOwnPropertyNames(Object.prototype).join(','), protoBefore);
  assert.equal(({}).polluted, undefined);
});
