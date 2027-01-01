// Exercise the actual attachment and cross-tab restore code without launching a game or browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const source = readFileSync(process.argv[2], 'utf8');
const bytes = s => new TextEncoder().encode(s);
const file = (path, value) => ({ path, kind: 'file', contents: bytes(value) });
const files = new Map();
const FS = {
  mkdirTree() {},
  mount(lib, { namespace }, mountpoint) {
    lib.mounts.push({ namespace, mountpoint, keys: new Set(), chunks: new Map(), inputs: new Map(), ops: [], stats: { skipped: 0 } });
  },
  writeFile(path, contents) { files.set(path, new TextDecoder().decode(contents)); },
  lookupPath() { return { node: {} }; },
};
// Only the unused MEMFS methods refer to these Emscripten constants.
const load = new Function('addToLibrary', 'FS', 'PATH', 'indexedDB', 'globalThis', 'SWGUSERFS',
  source.replace(/\{\{\{ cDefs\.(ENOTEMPTY|EPERM) \}\}\}/g, '0'));
const userfs = {};
load(lib => Object.assign(userfs, lib.$SWGUSERFS), FS, { join2: posix.join, dirname: posix.dirname }, {}, {}, userfs);
Object.assign(userfs, {
  share() {}, useDb() {}, async openDb() {}, async askPersist() {}, bump() {}, takeIn() {},
  async dropRows() { assert.fail('Old settings must remain in storage'); },
});

for (const origin of ['source', 'historical']) {
  files.clear();
  const inputs = { 'client.cfg': bytes('startup'), 'display_fit.cfg': bytes('3840x2160') };
  const rows = [
    { ...file('CLIENT.CFG', 'old'), base: userfs.digest(inputs['client.cfg']) },
    file('Display_Fit.CfG', 'old'), file('User.cfg', 'old'), file('Local.INC', 'old'),
    { path: 'extra.inc', kind: 'file', size: 3, chunks: 1 },
    { path: 'extra.inc', kind: 'chunk', index: 0, bytes: bytes('old') },
    file('profiles/Acct/default.cfg', 'nested'), file('profiles/Acct/123.uis', 'ui'),
    file('local_machine_options.iff', 'graphics'), file('screenshots/screen0001.tga', 'capture'),
  ];
  userfs.readAll = async () => rows;
  const args = { namespace: 'swg-v1-' + origin + '-0123456789ab', inputs, ignoreRootConfigs: true };
  const result = await userfs.attach(args);
  assert.equal(result.skipped, 0);
  assert.equal(result.restored, 4);
  assert.deepEqual(Object.fromEntries(files), {
    '/swg/client.cfg': 'startup', '/swg/display_fit.cfg': '3840x2160',
    '/swg/profiles/Acct/default.cfg': 'nested', '/swg/profiles/Acct/123.uis': 'ui',
    '/swg/local_machine_options.iff': 'graphics', '/swg/screenshots/screen0001.tga': 'capture',
  });
  const state = userfs.mounts.at(-1);
  for (const row of rows.slice(0, 4)) {
    const path = row.path.toLowerCase();
    userfs.takeRow(state, path, row);
    userfs.dropLocal(state, path);
  }
  assert.equal(files.size, 6);
  assert.equal(files.get('/swg/client.cfg'), 'startup');
  userfs.takeRow(state, 'profiles/acct/123.uis', file('profiles/Acct/123.uis', 'updated'));
  assert.equal(files.get('/swg/profiles/Acct/123.uis'), 'updated');
  await assert.rejects(userfs.attach({ ...args, ignoreRootConfigs: 'false' }), /invalid root/);
  console.log('ok   ' + origin + ' launch uses current configs and keeps saved graphics, UI and screenshots');
}
