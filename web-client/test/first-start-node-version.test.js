// An unsupported Node.js version is named at start, with the version from package.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('an older Node.js stops the start and names both versions', () => {
  const needed = /\d+/.exec(JSON.parse(readFileSync('package.json', 'utf8')).engines.node)[0];
  const old = needed - 1 + '.9.1';
  const hook = 'data:text/javascript,' + encodeURIComponent(
    `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${old}' } })`);
  const run = spawnSync(process.execPath, ['--import', hook, 'server.js'],
    { encoding: 'utf8', timeout: 10000, env: { ...process.env, SWG_WEB_PORT: '18931' } });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.ok(run.stderr.includes(`needs Node.js ${needed} or newer. This is Node.js ${old}.`), run.stderr);
  assert.equal(run.stdout, '');
});
