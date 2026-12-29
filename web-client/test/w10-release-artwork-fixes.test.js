import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = name => join(ROOT, 'tools', name);
function makeTemp(t, prefix = 'w10-pins-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('W10 generate-native-pins: symlink-safe isMain guard skips main on import and runs via symlink', t => {
  const dir = makeTemp(t, 'w10-pins-main-');
  const toolUrl = pathToFileURL(TOOL('generate-native-pins.mjs')).href;
  const imported = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(toolUrl)}); console.log('IMPORTED_OK');`],
    { encoding: 'utf8' },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout.trim(), 'IMPORTED_OK');
  assert.equal(imported.stderr, '');

  const linkPath = join(dir, 'gen-pins-link.mjs');
  symlinkSync(TOOL('generate-native-pins.mjs'), linkPath);
  const viaLink = spawnSync(process.execPath, [linkPath, '--bogus-flag'], { encoding: 'utf8' });
  assert.notEqual(viaLink.status, 0);
  assert.match(viaLink.stderr, /Unknown pin option/);
});
