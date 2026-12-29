import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import vm from 'node:vm';
import { attachUserProfile } from '../public/native/boot.mjs';

for (const edition of ['historical', 'source']) {
  test(edition + ' sets the root configuration policy before attaching screenshots', async () => {
    const profileNamespace = 'swg-v1-' + edition + '-0123456789ab';
    const inputs = { 'options.cfg': Uint8Array.of(7), 'user.cfg': Uint8Array.of(3) };
    const calls = [];
    const SWGUSERFS = {
      async attach(options) {
        calls.push('attach');
        assert.equal(options.mountpoint, '/swg');
        assert.equal(options.namespace, profileNamespace);
        assert.equal(options.inputs, inputs);
        assert.equal(options.ignoreRootConfigs, true);
        // No mutation of the launch packet or of the next attachment.
        options.ignoreRootConfigs = false;
      },
    };
    const screenshots = { attachToUserFs(fs) { assert.equal(fs, SWGUSERFS); calls.push('screenshots'); } };
    for (let i = 0; i < 2; i++)
      await attachUserProfile({ SWGUSERFS }, { edition, profileNamespace }, inputs, { screenshots });
    assert.deepEqual(calls, ['attach', 'screenshots', 'attach', 'screenshots']);
    assert.deepEqual(Object.keys(inputs), ['options.cfg', 'user.cfg']);
  });
}

// Exercise the production restoration loop. Only MEMFS and IndexedDB are
// replaced, so the actual input digest and name precedence determine the result.
function userStore() {
  const path = new URL('../native/platform/wasm/userfs/library_swg_userfs.js', import.meta.url);
  const code = readFileSync(path, 'utf8')
    .replaceAll('{{{ cDefs.ENOTEMPTY }}}', '39')
    .replaceAll('{{{ cDefs.EPERM }}}', '1');
  const files = new Map();
  const FS = {
    mkdirTree() {},
    lookupPath() { return { node: {} }; },
    mount(store, _, mountpoint) {
      files.clear();
      store.mounts.push({ mountpoint, ops: [], chunks: new Map(), inputs: new Map(), keys: new Set(), stats: { skipped: 0 } });
    },
    writeFile(key, bytes) { files.set(key.toLowerCase(), [...bytes]); },
  };
  const context = {
    FS, indexedDB: {}, Uint8Array, navigator: {}, setTimeout, clearTimeout, PATH: { join2: posix.join, dirname: posix.dirname },
    addToLibrary(lib) { context.SWGUSERFS = lib.$SWGUSERFS; },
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
  const save = (path, value, original) => saved.set(path.toLowerCase(), {
    kind: 'file', path, contents: Uint8Array.of(value),
    base: original === undefined ? undefined : SWGUSERFS.digest(Uint8Array.of(original)),
  });
  async function reload(edition, inputs) {
    await attachUserProfile({ SWGUSERFS }, {
      edition, profileNamespace: 'swg-v1-' + edition + '-0123456789ab', cfgs: Object.keys(inputs),
    }, inputs);
    return files;
  }
  return { reload, save, saved, SWGUSERFS };
}

for (const edition of ['source', 'historical']) {
  test(edition + ' refresh takes current root configuration and restores character settings', async () => {
    const { reload, save, saved } = userStore();
    save('OPTIONS.CFG', 9, 1);
    save('My.Settings.cFg', 8);
    save('launch.InC', 7);
    save('profiles/u/options.cfg', 6);
    save('profiles/u/toolbar.inc', 5);
    save('profiles/u/layout.uis', 4);
    save('local_machine_options.iff', 3);
    const before = structuredClone(saved);

    for (const value of [1, 2, undefined, 1]) {
      const inputs = value ? { 'options.cfg': Uint8Array.of(value) } : {};
      const files = await reload(edition, inputs);
      assert.deepEqual(files.get('/swg/options.cfg'), value ? [value] : undefined);
      assert.equal(files.has('/swg/my.settings.cfg'), false);
      assert.equal(files.has('/swg/launch.inc'), false);
      assert.deepEqual(files.get('/swg/profiles/u/options.cfg'), [6]);
      assert.deepEqual(files.get('/swg/profiles/u/toolbar.inc'), [5]);
      assert.deepEqual(files.get('/swg/profiles/u/layout.uis'), [4]);
      assert.deepEqual(files.get('/swg/local_machine_options.iff'), [3]);
      assert.deepEqual(saved, before, 'refresh must leave saved rows intact');
    }
  });
}

test('a chunked root include stays in storage while a chunked layout is restored', async () => {
  const { reload, saved } = userStore();
  for (const path of ['setup.inc', 'profiles/u/layout.uis']) {
    saved.set(path, { kind: 'file', path, chunks: 2, size: 4 });
    for (const index of [0, 1]) {
      saved.set(path + '\0' + index, { kind: 'chunk', path, index, bytes: Uint8Array.of(index, 255) });
    }
  }
  const before = structuredClone(saved);
  const files = await reload('source', {});
  assert.deepEqual([...files], [['/swg/profiles/u/layout.uis', [0, 255, 1, 255]]]);
  assert.deepEqual(saved, before);
});

test('an update from another tab may replace a layout but cannot change startup files', async () => {
  const { reload, save, saved, SWGUSERFS } = userStore();
  save('profiles/u/layout.uis', 2);
  const files = await reload('source', { 'user.cfg': Uint8Array.of(1) });
  assert.deepEqual(files.get('/swg/profiles/u/layout.uis'), [2]);
  const state = SWGUSERFS.mounts.at(-1);
  save('user.cfg', 9, 1);
  save('tabs.inc', 8);
  save('profiles/u/layout.uis', 7);
  for (const [name, row] of saved) SWGUSERFS.takeRow(state, name, row);
  assert.deepEqual(files.get('/swg/user.cfg'), [1]);
  assert.equal(files.has('/swg/tabs.inc'), false);
  assert.deepEqual(files.get('/swg/profiles/u/layout.uis'), [7]);
});
