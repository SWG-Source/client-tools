import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/bench-classic-start.mjs', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
function runner(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'start-bench-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return (...args) => {
    const result = spawnSync(process.execPath, [tool, ...args], {
      cwd, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    });
    assert.ifError(result.error);
    assert.deepEqual(readdirSync(cwd), [], 'no synthetic installation left behind');
    return result;
  };
}

test('Classic startup benchmark runs without a checkout comparison or a game installation', t => {
  const run = runner(t);
  const table = run('--iterations', '1');
  assert.equal(table.status, 0, table.stderr);
  for (const label of ['selection', 'recheck', 'admission', 'p50Ms', 'p95Ms'])
    assert.ok(table.stdout.includes(label), label);
  const result = run('--json');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(report.results), ['current']);
  assert.equal(report.iterations, 15);
  assert.equal(report.results.current.admission.ms.length, 15);
});

test('Classic startup comparison reports separate samples and the real operation counts', t => {
  // Use the current checkout for both columns so the test also works without a Git history.
  const result = runner(t)('--baseline', root, '--iterations', '2', '--json');
  assert.equal(result.status, 0, result.stderr);
  const { results, shape, iterations } = JSON.parse(result.stdout);
  assert.deepEqual(shape, { entries: 32774, treFiles: 64, tocBytes: 1628409 });
  assert.equal(iterations, 2);
  assert.deepEqual(Object.keys(results), ['baseline', 'current']);
  for (const { selection, recheck, admission } of Object.values(results)) {
    assert.equal(selection.visualReader, false);
    assert.deepEqual(selection.mainThreadIO, { cfgOpens: 1, tocOpens: 1, treOpens: 0, folderScans: 1, tocBytes: 804 });
    assert.deepEqual(recheck.mainThreadIO, selection.mainThreadIO);
    assert.deepEqual(admission.mainThreadIO, { cfgOpens: 0, tocOpens: 1, treOpens: 64, folderScans: 0, tocBytes: shape.tocBytes });
    for (const phase of [selection, recheck, admission]) {
      assert.equal(phase.ms.length, iterations);
      assert.ok(phase.ms.every(v => Number.isFinite(v) && v >= 0));
      assert.equal(phase.p50Ms, Math.min(...phase.ms));
      assert.equal(phase.p95Ms, Math.max(...phase.ms));
    }
  }
});

test('Classic startup benchmark validates flags before loading a reference checkout', t => {
  const run = runner(t);
  for (const flag of ['-h', '--help']) {
    const help = run(flag);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /trusted local checkout/);
  }
  for (const args of [['--iterations'], ['--iterations', '-1'], ['--iterations', '0'], ['--iterations', '51'],
    ['--iterations', '1.5'], ['--json', '--json'], ['--baseline'], ['--baseline', '.'], ['--unknown']]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
});
