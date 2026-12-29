import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProfileImport, normalizeProfilePath } from '../public/native/profile-import.mjs';

const optionsFile = 'local_machine_options.iff';
const target = '/swg/' + optionsFile;

// OptionManager writes FORM OPTN, version 0003. A BOOL stores its value,
// section, name and a four-byte version. The importer must treat it as binary.
function shadowOptions(enabled) {
  function block(tag, ...parts) {
    const body = Buffer.concat(parts);
    const header = Buffer.alloc(8);
    header.write(tag);
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
  }
  const option = block('BOOL', Buffer.of(Number(enabled)), Buffer.from('ClientObject\0renderShadows\0'), Buffer.alloc(4));
  return Uint8Array.from(block('FORM', Buffer.from('OPTN'), block('FORM', Buffer.from('0003'), option)));
}

function descriptor(path, bytes, lastModified) {
  return { path, bytes, size: bytes.byteLength, lastModified };
}

function profile() {
  const files = new Map(), writes = [];
  const fs = {
    mkdirTree() {},
    analyzePath(path) {
      const file = files.get(path);
      return { exists: !!file, object: file };
    },
    writeFile(path, bytes) {
      writes.push(path);
      files.set(path, { contents: Uint8Array.from(bytes) });
    },
    utime(path, _, timestamp) { files.get(path).timestamp = timestamp; },
  };
  return { fs, writes, files };
}

test('profile import preserves machine settings and character layout bytes', async () => {
  const { fs, files, writes } = profile();
  const layout = 'profiles/u/cluster/1.uis';
  assert.equal(normalizeProfilePath(optionsFile).targetPath, target);
  const settings = shadowOptions(true);
  const result = await applyProfileImport([
    descriptor(optionsFile, settings),
    descriptor(layout, Uint8Array.of(0, 127, 255)),
  ], fs);
  assert.equal(result.imported.length, 2);
  assert.deepEqual(writes, [target, '/swg/' + layout]);
  settings.fill(0);
  assert.deepEqual(files.get(target).contents, shadowOptions(true));
  assert.deepEqual(files.get('/swg/' + layout).contents, Uint8Array.of(0, 127, 255));
});

test('an older import preserves current graphics settings and a newer import updates one IFF', async () => {
  const { fs, files, writes } = profile();
  const restore = (enabled, lastModified) =>
    applyProfileImport([descriptor(optionsFile, shadowOptions(enabled), lastModified)], fs);
  assert.equal((await restore(true, 2000)).imported.length, 1);
  assert.equal((await restore(false, 1000)).skipped.length, 1);
  assert.deepEqual(files.get(target).contents, shadowOptions(true));
  assert.equal((await restore(false, 3000)).imported.length, 1);
  assert.deepEqual(files.get(target).contents, shadowOptions(false));
  assert.deepEqual(writes, [target, target]);
  assert.deepEqual([...files.keys()], [target]);
});

test('importing a layout and root configs cannot create or overwrite machine settings', async () => {
  const layout = 'profiles/u/window.uis';
  for (const existing of [false, true]) {
    const { fs, files, writes } = profile();
    if (existing) files.set(target, { contents: shadowOptions(true) });
    const result = await applyProfileImport([layout, 'options.cfg', 'startup.inc']
      .map(path => descriptor(path, Uint8Array.of(1))), fs);
    assert.deepEqual(writes, ['/swg/' + layout]);
    assert.deepEqual(files.get(target)?.contents, existing ? shadowOptions(true) : undefined);
    assert.deepEqual(result.rejected.map(entry => entry.rawPath), ['options.cfg', 'startup.inc']);
  }
});
