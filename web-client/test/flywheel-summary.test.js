import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSummaryRows,
  checkOriginGuard,
  formatDelta,
  formatDuration,
  formatMarkdownSummary,
  parseArgs,
  parseHistory,
} from '../tools/flywheel-summary.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptPath = join(repoRoot, 'tools', 'flywheel-summary.mjs');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempRepo(t, { configureOrigin = 'no_push', configureFork = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'flywheel-summary-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', env: CPU_ENV });
  git('init', '-q', '-b', 'work-branch');
  git(
    '-c', 'user.name=Test',
    '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=disabled',
    'commit', '-q', '--allow-empty', '-m', 'seed',
  );
  if (configureFork) {
    git('remote', 'add', 'fork', 'https://git.invalid/Archive-Team/sample-project.git');
  }
  if (configureOrigin !== null) {
    git('remote', 'add', 'origin', 'https://example.invalid/upstream.git');
    git('remote', 'set-url', '--push', 'origin', configureOrigin);
  }
  return { root, git };
}

function sampleEntries() {
  return [
    {
      timestamp: '2026-12-21T17:20:57.525Z',
      ok: true,
      head: 'd6c94dc',
      branch: 'work-branch',
      tests: 589,
      pass: 580,
      fail: 0,
      skipped: 9,
      durationMs: 9909,
      nativeProbeOk: true,
      remotesOk: true,
    },
    {
      timestamp: '2026-12-21T17:22:09.218Z',
      ok: true,
      head: '041e1de',
      branch: 'work-branch',
      tests: 597,
      pass: 588,
      fail: 0,
      skipped: 9,
      durationMs: 13871,
      nativeProbeOk: true,
      remotesOk: true,
    },
    {
      timestamp: '2026-12-21T17:24:14.567Z',
      ok: false,
      head: '06303ae',
      branch: 'work-branch',
      tests: 595,
      pass: 585,
      fail: 1,
      skipped: 9,
      durationMs: 65400,
      nativeProbeOk: true,
      remotesOk: false,
    },
    {
      timestamp: '2026-12-21T17:26:02.565Z',
      ok: true,
      head: '21fd500',
      branch: 'work-branch',
      tests: 610,
      pass: 601,
      fail: 0,
      skipped: 9,
      durationMs: 842,
      nativeProbeOk: true,
      remotesOk: true,
    },
  ];
}

test('parseArgs handles defaults, inline =, --limit 0, and rejects invalid flags', () => {
  assert.deepEqual(parseArgs([]), { history: null, limit: 10, repo: null, help: false });
  assert.deepEqual(
    parseArgs(['--history', '/tmp/h.jsonl', '--limit=5', '--repo=/tmp/r']),
    { history: '/tmp/h.jsonl', limit: 5, repo: '/tmp/r', help: false },
  );
  assert.equal(parseArgs(['--limit', '0']).limit, 0);
  assert.equal(parseArgs(['-h']).help, true);
  assert.throws(() => parseArgs(['--limit', '-1']), /Invalid --limit/);
  assert.throws(() => parseArgs(['--limit', 'abc']), /Invalid --limit/);
  assert.throws(() => parseArgs(['--history']), /Missing value/);
  assert.throws(() => parseArgs(['--history', '--limit', '2']), /Missing value/);
  assert.throws(() => parseArgs(['--unknown', '1']), /Unknown option/);
  assert.throws(() => parseArgs(['positional']), /Unexpected argument/);
});

test('parseHistory ignores blank lines and reports line numbers for invalid JSON', () => {
  const entries = parseHistory('\n{"head":"aaa","tests":10}\r\n   \n{"head":"bbb","tests":12}\n');
  assert.equal(entries.length, 2);
  assert.equal(entries[1].head, 'bbb');
  assert.deepEqual(parseHistory('   \n\n'), []);
  assert.throws(() => parseHistory('{"ok":true}\nnot-json\n'), /line 2/i);
  assert.throws(() => parseHistory('[1,2,3]\n'), /JSON object on line 1/i);
});

test('formatDuration and formatDelta handle edge cases cleanly', () => {
  assert.equal(formatDuration(null), '—');
  assert.equal(formatDuration(-5), '—');
  assert.equal(formatDuration(842), '842ms');
  assert.equal(formatDuration(9909), '9.9s');
  assert.equal(formatDuration(65400), '1m 5.4s');
  assert.equal(formatDelta(null), '—');
  assert.equal(formatDelta(8), '+8');
  assert.equal(formatDelta(0), '0');
  assert.equal(formatDelta(-2), '-2');
});

test('buildSummaryRows preserves delta against preceding entry when sliced with limit', () => {
  const entries = sampleEntries();
  const res = buildSummaryRows(entries, 2);
  assert.equal(res.totalRuns, 4);
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[0].head, '06303ae');
  assert.equal(res.rows[0].delta, -2); // 595 - 597 from preceding hidden row
  assert.equal(res.rows[1].head, '21fd500');
  assert.equal(res.rows[1].delta, 15); // 610 - 595
});

test('formatMarkdownSummary renders table, growth deltas, pass/fail, durations, and escapes cells', () => {
  const md = formatMarkdownSummary(sampleEntries(), {
    limit: 3,
    guard: { status: 'no_push', ok: true, remotesOk: true, branch: 'work-branch' },
  });
  assert.match(md, /`origin=no_push` \(ok, remotesOk=true\)/);
  assert.match(md, /Window:\*\* 3 of 4 runs \(`041e1de` → `21fd500`/);
  assert.match(md, /window \+13 \(597 → 610\)/);
  assert.match(md, /overall \+21 \(589 → 610\)/);
  assert.match(md, /\| `041e1de` \| 2026-12-21 17:22:09 \| PASS \| 597 \| \+8 \| 588 \/ 0 \/ 9 \| 13\.9s \| ok \|/);
  assert.match(md, /\| `06303ae` \| 2026-12-21 17:24:14 \| FAIL \| 595 \| -2 \| 585 \/ 1 \/ 9 \| 1m 5\.4s \| FAIL \|/);
  assert.match(md, /\| `21fd500` \| 2026-12-21 17:26:02 \| PASS \| 610 \| \+15 \| 601 \/ 0 \/ 9 \| 842ms \| ok \|/);

  const tricky = formatMarkdownSummary(
    [{ head: 'abc|def\nghi', branch: 'feat|1', ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }],
    { limit: 10, guard: { status: 'no_push', ok: true, remotesOk: true } },
  );
  assert.match(tricky, /`abc\\\|def ghi`/);
  assert.match(tricky, /branch `feat\\\|1`/);

  const empty = formatMarkdownSummary([], {
    guard: { status: 'no_push', ok: true, remotesOk: true },
  });
  assert.match(empty, /No flywheel runs recorded\./);
  assert.match(empty, /`origin=no_push`/);
});

test('checkOriginGuard classifies no_push, exposed, secondary pushurl, and missing without leaking URLs', t => {
  const safe = makeTempRepo(t, { configureOrigin: 'no_push', configureFork: true });
  const safeRes = checkOriginGuard(safe.root);
  assert.equal(safeRes.status, 'no_push');
  assert.equal(safeRes.ok, true);
  assert.equal(safeRes.remotesOk, true);
  assert.doesNotMatch(JSON.stringify(safeRes), /example\.invalid|github|git\.invalid/);

  const exposed = makeTempRepo(t, { configureOrigin: 'https://example.invalid/leaked.git', configureFork: true });
  const expRes = checkOriginGuard(exposed.root);
  assert.equal(expRes.status, 'exposed');
  assert.equal(expRes.ok, false);
  assert.equal(expRes.multiple, false);
  assert.doesNotMatch(JSON.stringify(expRes), /leaked|example\.invalid|github|git\.invalid/);

  const multi = makeTempRepo(t, { configureOrigin: 'no_push', configureFork: true });
  multi.git('remote', 'set-url', '--add', '--push', 'origin', 'https://example.invalid/second-push.git');
  const multiRes = checkOriginGuard(multi.root);
  assert.equal(multiRes.status, 'exposed');
  assert.equal(multiRes.ok, false);
  assert.equal(multiRes.multiple, true);
  assert.doesNotMatch(JSON.stringify(multiRes), /second-push|example\.invalid/);

  const missing = makeTempRepo(t, { configureOrigin: null, configureFork: true });
  const missRes = checkOriginGuard(missing.root);
  assert.equal(missRes.status, 'absent');
  assert.equal(missRes.ok, true);
  assert.equal(missRes.remotesOk, true);

  missing.git('remote', 'add', 'archive', 'https://example.invalid/unsafe');
  const other = checkOriginGuard(missing.root);
  assert.equal(other.ok, false);
  assert.equal(other.status, 'missing');
  assert.doesNotMatch(JSON.stringify(other), /unsafe/);
  const none = makeTempRepo(t, { configureOrigin: null, configureFork: false });
  assert.equal(checkOriginGuard(none.root).ok, false);
});

test('CLI reads default .local/flywheel/history.jsonl and --history without modifying anything', t => {
  const { root } = makeTempRepo(t, { configureOrigin: 'no_push', configureFork: true });
  const fwDir = join(root, '.local', 'flywheel');
  mkdirSync(fwDir, { recursive: true });
  const defaultHistory = join(fwDir, 'history.jsonl');
  const content = sampleEntries().map(e => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(defaultHistory, content, 'utf8');

  const resDefault = spawnSync(process.execPath, [scriptPath, '--repo', root, '--limit', '2'], {
    cwd: root,
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(resDefault.status, 0, resDefault.stderr);
  assert.match(resDefault.stdout, /`origin=no_push` \(ok, remotesOk=true\)/);
  assert.match(resDefault.stdout, /Window:\*\* 2 of 4 runs/);
  assert.match(resDefault.stdout, /\| `21fd500` \|/);
  assert.doesNotMatch(resDefault.stdout, /\| `d6c94dc` \|/);
  assert.equal(readFileSync(defaultHistory, 'utf8'), content);

  const customHistory = join(root, 'custom.jsonl');
  writeFileSync(customHistory, JSON.stringify(sampleEntries()[0]) + '\n', 'utf8');
  const resCustom = spawnSync(process.execPath, [scriptPath, '--repo', root, '--history', customHistory], {
    cwd: root,
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(resCustom.status, 0, resCustom.stderr);
  assert.match(resCustom.stdout, /\| `d6c94dc` \|/);
  assert.match(resCustom.stdout, /\| 589 \| — \|/);

  // Confirm strictly read-only git working tree check (only our 2 fixture files exist)
  const src = readFileSync(scriptPath, 'utf8');
  assert.doesNotMatch(src, /\b(writeFileSync|appendFileSync|mkdirSync|rmSync|unlinkSync|renameSync|copyFileSync)\b/);

  // Missing history exits non-zero without creating the file
  const missingPath = join(root, 'does-not-exist.jsonl');
  const resMissing = spawnSync(process.execPath, [scriptPath, '--repo', root, '--history', missingPath], {
    cwd: root,
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(resMissing.status, 1);
  assert.match(resMissing.stderr, /History file not found/);
});

test('CLI prints usage on --help and handles exposed origin alert', t => {
  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage: node tools\/flywheel-summary\.mjs/);

  const { root } = makeTempRepo(t, { configureOrigin: 'https://example.invalid/secret.git', configureFork: true });
  const hist = join(root, 'h.jsonl');
  writeFileSync(hist, JSON.stringify(sampleEntries()[0]) + '\n', 'utf8');
  const res = spawnSync(process.execPath, [scriptPath, '--repo', root, '--history', hist], {
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /`origin=exposed` \(ALERT/);
  assert.doesNotMatch(res.stdout, /secret\.git|example\.invalid/);
});
