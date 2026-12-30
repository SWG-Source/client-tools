// native/overlay.sh lays platform/ and patches/ over source/. A file kept in both places must be the same in both,
// or a build from this repository uses the older copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../native/', import.meta.url));
for (const layer of ['platform', 'patches']) test(`native/${layer} holds the same files as native/source`, () => {
  let shared = 0; const old = [];
  for (const e of readdirSync(root + layer, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = `${e.parentPath}/${e.name}`, path = file.slice((root + layer).length + 1), source = `${root}source/${path}`;
    if (!existsSync(source)) continue;
    shared++; if (!readFileSync(file).equals(readFileSync(source))) old.push(path);
  }
  assert.ok(shared > 0, 'expected files kept in both places');
  assert.deepEqual(old, []);
});
