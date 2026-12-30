import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTmp(t, prefix = 'w10-pins-') {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('W10 generate-native-pins distinguishes syntax errors from duplicate-key/non-finite-number errors', t => {
  const work = makeTmp(t, 'w10-pins-json-');

  const runPins = (args) => spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), ...args],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );

  const nonFiniteIdx = join(work, 'non-finite-idx.json');
  writeFileSync(nonFiniteIdx, '[1e309]\n');
  const nonFiniteIdxRes = runPins(['--base-indices', nonFiniteIdx, '--out-indices', join(work, 'out-idx-1.json')]);
  assert.equal(nonFiniteIdxRes.status, 1);
  assert.equal(nonFiniteIdxRes.stderr.trim(), 'Base indices contains invalid JSON number or duplicate key');

  const dupIdx = join(work, 'dup-idx.json');
  writeFileSync(dupIdx, '[{"name":"a.tre","name":"b.tre"}]\n');
  const dupIdxRes = runPins(['--base-indices', dupIdx, '--out-indices', join(work, 'out-idx-2.json')]);
  assert.equal(dupIdxRes.status, 1);
  assert.equal(dupIdxRes.stderr.trim(), 'Base indices contains invalid JSON number or duplicate key');

  const badIdx = join(work, 'bad-idx.json');
  writeFileSync(badIdx, '[{"broken":');
  const badIdxRes = runPins(['--base-indices', badIdx, '--out-indices', join(work, 'out-idx-3.json')]);
  assert.equal(badIdxRes.status, 1);
  assert.equal(badIdxRes.stderr.trim(), 'Base indices contains invalid JSON');
});
