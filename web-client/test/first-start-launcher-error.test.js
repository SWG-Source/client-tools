// Start Web Client.cmd hides the gateway window, so the launcher must show why a start failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the launcher shows the error of a gateway that did not start', t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-launcher-error-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tools'));
  cpSync('tools/launcher.mjs', join(root, 'tools', 'launcher.mjs'));
  cpSync('package.json', join(root, 'package.json'));
  // The launcher only runs on Windows; nothing before the browser opens depends on it.
  const windows = 'data:text/javascript,' + encodeURIComponent(
    "Object.defineProperty(process, 'platform', { value: 'win32' })");
  const start = server => {
    writeFileSync(join(root, 'server.js'), server);
    return spawnSync(process.execPath, ['--import', windows, join('tools', 'launcher.mjs'), 'start'],
      { cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env, SWG_WEB_PORT: '18933' } });
  };
  const failed = start("console.error('Sample reason: run this command.'); process.exitCode = 1;");
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /The web client did not start:\s+Sample reason: run this command\./);
  // A silent failure keeps the older advice, and never repeats the reason of an earlier start.
  const silent = start('process.exitCode = 1;');
  assert.equal(silent.status, 1);
  assert.match(silent.stderr, /Unable to open the client\. Run /);
  assert.doesNotMatch(silent.stderr, /Sample reason/);
});
