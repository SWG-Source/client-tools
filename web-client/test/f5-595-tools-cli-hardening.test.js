import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'f5-595-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(script, args, env = CPU_ENV, timeout = 5000) {
  const res = spawnSync(process.execPath, [TOOL(script), ...args], {
    env,
    encoding: 'utf8',
    timeout,
  });
  return {
    status: res.status,
    signal: res.signal,
    timedOut: res.error?.code === 'ETIMEDOUT',
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

test('generate-native-pins rejects FIFO output, non-regular outputs, links and a missing folder, and leaves nothing behind', (t) => {
  const work = makeTempDir(t);
  const game = smallGame(join(work, 'game'));
  const run = (out, timeout) => runCli('generate-native-pins.mjs', ['--stock-dir', game, '--out-indices', out], CPU_ENV, timeout);

  // FIFO output must fail immediately rather than hanging on open().
  const fifoPath = join(work, 'out.fifo');
  if (spawnSync('mkfifo', [fifoPath]).status === 0) {
    const fifoRes = run(fifoPath, 2000);
    assert.equal(fifoRes.timedOut, false, 'FIFO output must not hang');
    assert.equal(fifoRes.status, 1);
    assert.match(fifoRes.stderr, /non-regular file/);
  }

  const folder = join(work, 'folder');
  mkdirSync(folder);
  assert.match(run(folder).stderr, /non-regular file/);

  const symTarget = join(work, 'victim.json'), symLink = join(work, 'sym.json');
  writeFileSync(symTarget, 'KEEP');
  symlinkSync(symTarget, symLink);
  assert.match(run(symLink).stderr, /Refusing to write through symlink/);
  assert.equal(readFileSync(symTarget, 'utf8'), 'KEEP');

  // A second name of one of the inputs, and an input reached through a linked folder.
  const cfg = readFileSync(join(game, 'client.cfg')), second = join(work, 'second.json'), linked = join(work, 'linked');
  linkSync(join(game, 'client.cfg'), second);
  symlinkSync(game, linked);
  for (const out of [second, join(linked, 'client.cfg')]) assert.match(run(out).stderr, /Refusing to overwrite a pinned archive/);
  assert.deepEqual(readFileSync(join(game, 'client.cfg')), cfg);

  assert.match(run(join(work, 'no-such-dir', 'indices.json')).stderr, /Output directory is invalid or unavailable/);

  assert.deepEqual(readdirSync(folder), []);
  const ok = run(join(folder, 'indices.json'));
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(readdirSync(folder), ['indices.json']);
});
