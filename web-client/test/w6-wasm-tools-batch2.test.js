import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBench } from '../tools/native-bench.mjs';
import { parseArgs as parseDiagArgs } from '../tools/native-diag.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

test('native-bench verifies payloads on iteration 0 even when warmup is 0', async () => {
  const src = readFileSync(TOOL('native-bench.mjs'), 'utf8');
  assert.match(src, /exec\(i,\s*warmup === 0 && i === 0\)/);

  const report = await runBench({ iterations: 1, warmup: 0, archiveBytes: 64 });
  assert.equal(report.config.iterations, 1);
  assert.equal(report.config.warmup, 0);
  assert.equal(report.endpoints.archiveRange.bytesTotal, 64);
});

test('native-diag checks --help/-h before validating --url/--port/--timeout', () => {
  for (const args of [
    ['--url', 'bad', '--help'],
    ['--url', 'bad', '-h'],
    ['--port', 'bad', '--help'],
    ['--timeout', '1', '--help'],
    ['--url', 'http://127.0.0.1:8787', '--port', '9000', '--help'],
  ]) {
    const parsed = parseDiagArgs(args);
    assert.equal(parsed.help, true);
    const res = spawnSync(process.execPath, [TOOL('native-diag.mjs'), ...args], {
      encoding: 'utf8',
      env: CPU_ENV,
      timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.match(res.stdout, /Usage: node tools\/native-diag\.mjs/);
  }

  // Without --help, invalid URL still fails with exit code 2.
  const bad = spawnSync(process.execPath, [TOOL('native-diag.mjs'), '--url', 'bad'], {
    encoding: 'utf8',
    env: CPU_ENV,
    timeout: 10000,
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Refusing non-loopback/);
});

test('check-native-viewport unrefs killTimer, avoids server TDZ, and guards browser.kill', () => {
  for (const file of ['check-native-viewport.mjs']) {
    const src = readFileSync(TOOL(file), 'utf8');
    assert.match(src, /killTimer\.unref\?\.\(\)/, `${file} must unref killTimer`);

    const serverDeclIdx = src.indexOf('const server = createServer(');
    const sigRegIdx = src.search(/for\s*\(const signal of \['SIGINT', 'SIGTERM'\]\)\s*process\.(?:on|once)\(signal,\s*onSignal\)/);
    assert.ok(serverDeclIdx > 0, `${file} missing server declaration`);
    assert.ok(sigRegIdx > serverDeclIdx, `${file} registers signal handlers before const server`);

    const killMatches = [...src.matchAll(/browser\.kill\(/g)];
    assert.ok(killMatches.length >= 3, `${file} expected guarded browser.kill calls`);
    const hasGuardedHelper = /const sendBrowserSignal\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]*?try\s*\{\s*fallback\(\);\s*\}\s*catch\s*\{\s*\}/.test(src);
    for (const m of killMatches) {
      const before = src.slice(Math.max(0, m.index - 48), m.index);
      const directTry = /try\s*\{\s*$/.test(before);
      const viaHelper = hasGuardedHelper && /sendBrowserSignal\([^)]+,\s*\(\)\s*=>\s*$/.test(before);
      assert.ok(directTry || viaHelper, `${file} has unguarded browser.kill call`);
    }
  }
});
