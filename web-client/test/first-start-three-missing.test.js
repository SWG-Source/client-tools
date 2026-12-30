// A source copy without its dependency must not start: the page would load with no working button.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a missing Three.js file stops the start and names the command', t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-no-three-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['server.js', 'package.json', 'lib', 'public']) cpSync(name, join(root, name), { recursive: true });
  const start = () => spawnSync(process.execPath, ['server.js'],
    { cwd: root, encoding: 'utf8', timeout: 10000, env: { ...process.env, SWG_WEB_PORT: '18932' } });
  const refused = run => {
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /Three\.js is missing\..*npm ci --ignore-scripts/);
    assert.equal(run.stdout, '');
  };
  refused(start());
  const build = join(root, 'node_modules', 'three', 'build');
  mkdirSync(build, { recursive: true });
  writeFileSync(join(build, 'three.module.js'), '');
  refused(start());
});
