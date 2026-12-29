import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { smallGame, smallTre } from './fixtures/small-game.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const toolsDir = join(repoRoot, 'tools');

// These checks compare the repository before and after each tool runs, so they need its Git data.
const needsClone = {
  skip: !existsSync(join(repoRoot, '.git')) && 'needs a Git clone; this copy has no .git (downloaded as an archive?)',
};

const SCRIPTS = {
  eval: join(toolsDir, 'flywheel-eval.mjs'),
  ship: join(toolsDir, 'flywheel-ship.mjs'),
  doctor: join(toolsDir, 'flywheel-doctor.mjs'),
  summary: join(toolsDir, 'flywheel-summary.mjs'),
  pins: join(toolsDir, 'generate-native-pins.mjs'),
};

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const VALID_ORIGIN = 'https://github.com/Cekis/swg-web-client.git';
const VALID_FORK = 'https://github.com/Akilleez-QA/swg-web-client.git';
const UNHANDLED_RE = /UnhandledPromiseRejection|unhandled rejection|Unhandled promise rejection/i;

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function runCli(scriptPath, args, { cwd = repoRoot, env = CPU_ENV, timeout = 15000 } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env,
    timeout,
  });
}

function assertNoUnhandled(res, label) {
  assert.equal(res.error, undefined, `${label}: spawn error ${res.error?.message}`);
  assert.equal(res.signal, null, `${label}: killed by signal ${res.signal}`);
  assert.doesNotMatch(res.stdout || '', UNHANDLED_RE, `${label}: unhandled rejection in stdout`);
  assert.doesNotMatch(res.stderr || '', UNHANDLED_RE, `${label}: unhandled rejection in stderr`);
}

function snapshotGitRepo(dir) {
  const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    env: CPU_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const status = execFileSync('git', ['-C', dir, 'status', '--porcelain=v1', '-uall'], {
    encoding: 'utf8',
    env: CPU_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const flywheelDir = join(dir, '.local', 'flywheel');
  const flywheelEntries = existsSync(flywheelDir) ? readdirSync(flywheelDir).sort() : null;
  return { head, status, flywheelEntries };
}

function initTempGitRepo(t, prefix, { originUrl = VALID_ORIGIN, originPush = 'no_push', forkUrl = VALID_FORK } = {}) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: CPU_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  git('init', '-q', '-b', 'work-branch');
  git('config', 'user.name', 'CLI Smoke Test');
  git('config', 'user.email', 'smoke@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  writeRel(root, 'README.md', 'fixture\n');
  git('add', '-A');
  git('-c', 'core.hooksPath=disabled', 'commit', '-q', '-m', 'seed fixture');
  if (originUrl !== null) {
    git('remote', 'add', 'origin', originUrl);
    if (originPush !== null) {
      git('remote', 'set-url', '--push', 'origin', originPush);
    }
  }
  if (forkUrl !== null) {
    git('remote', 'add', 'fork', forkUrl);
  }
  return { root, git };
}

function createDoctorFixture(t, { originPush = 'no_push', forkUrl = VALID_FORK } = {}) {
  const { root, git } = initTempGitRepo(t, 'swg-cli-doctor-', { originPush, forkUrl });
  writeRel(root, 'lib/native-app.js', `
const OWN = new Map([
  ['native-boot.mjs', ['native/boot.mjs', 'text/javascript']],
  ['native.css', ['native/native.css', 'text/css']],
]);
export { OWN };
`);
  writeRel(root, 'public/native/boot.mjs', 'export function boot() { return { ok: true }; }\n');
  writeRel(root, 'public/native/native.css', '#stage { position: relative; width: 100%; height: 100vh; }\n');
  writeRel(root, 'tools/helper.mjs', 'export const ok = true;\n');
  git('add', '-A');
  git('-c', 'core.hooksPath=disabled', 'commit', '-q', '-m', 'add doctor fixture');
  return { root, git };
}

test('all 5 target CLI scripts exist under tools/', () => {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    assert.equal(existsSync(script), true, `missing CLI script ${name}: ${script}`);
  }
});

test('flywheel-eval.mjs: --help and missing option values exit 1 without mutations or unhandled rejections', needsClone, () => {
  const before = snapshotGitRepo(repoRoot);
  const cases = [
    { args: ['--help'], match: /Missing value for --help/ },
    { args: ['--report'], match: /Missing value for --report/ },
    { args: ['--report', '--counts'], match: /Missing value for --report/ },
    { args: ['--counts'], match: /Missing value for --counts/ },
  ];
  // Never invoke flywheel-eval.mjs without a parseArgs error against the repo root:
  // doing so would recursively run all test/*.test.js and write .local/flywheel/.
  for (const { args, match } of cases) {
    const label = `flywheel-eval ${args.join(' ')}`;
    const res = runCli(SCRIPTS.eval, args);
    assertNoUnhandled(res, label);
    assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status}`);
    assert.match(res.stderr, /flywheel error:/, `${label}: expected formatted error`);
    assert.match(res.stderr, match, `${label}: unexpected stderr ${res.stderr}`);
  }
  assert.deepEqual(snapshotGitRepo(repoRoot), before, 'repo mutated by flywheel-eval CLI checks');
});

test('flywheel-ship.mjs: isolated temp-repo guard checks reject unsafe remotes and dirty trees', needsClone, t => {
  const repoBefore = snapshotGitRepo(repoRoot);

  // Case 1: origin push URL not locked to no_push (even with --help).
  {
    const { root } = initTempGitRepo(t, 'swg-cli-ship-origin-', {
      originPush: 'https://example.invalid/upstream.git',
    });
    const shipCopy = join(root, 'tools', 'flywheel-ship.mjs');
    mkdirSync(dirname(shipCopy), { recursive: true });
    copyFileSync(SCRIPTS.ship, shipCopy);
    const snap = snapshotGitRepo(root);
    const res = runCli(shipCopy, [], { cwd: root });
    assertNoUnhandled(res, 'flywheel-ship bad origin');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /ABORT: origin push URL.*expected no_push/);
    assert.deepEqual(snapshotGitRepo(root), snap);
  }

  // Case 2: fork push URL does not match Akilleez-QA/swg-web-client.
  {
    const { root } = initTempGitRepo(t, 'swg-cli-ship-fork-', {
      originPush: 'no_push',
      forkUrl: 'https://example.invalid/other/swg-web-client.git',
    });
    const shipCopy = join(root, 'tools', 'flywheel-ship.mjs');
    mkdirSync(dirname(shipCopy), { recursive: true });
    copyFileSync(SCRIPTS.ship, shipCopy);
    const snap = snapshotGitRepo(root);
    const res = runCli(shipCopy, [], { cwd: root });
    assertNoUnhandled(res, 'flywheel-ship bad fork');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /ABORT: fork push URL.*expected Akilleez-QA\/swg-web-client/);
    assert.deepEqual(snapshotGitRepo(root), snap);
  }

  // Case 3: a fork-only clone must still have a valid publishing remote.
  {
    const { root } = initTempGitRepo(t, 'swg-cli-ship-missing-', {
      originUrl: null,
      originPush: null,
      forkUrl: null,
    });
    const shipCopy = join(root, 'tools', 'flywheel-ship.mjs');
    mkdirSync(dirname(shipCopy), { recursive: true });
    copyFileSync(SCRIPTS.ship, shipCopy);
    const snap = snapshotGitRepo(root);
    const res = runCli(shipCopy, [], { cwd: root });
    assertNoUnhandled(res, 'flywheel-ship missing fork');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /ABORT: fork push URL is missing or unexpected/);
    assert.deepEqual(snapshotGitRepo(root), snap);
  }

  // Case 4: dirty working tree without -m/--message refuses to commit or push.
  {
    const { root, git } = initTempGitRepo(t, 'swg-cli-ship-dirty-');
    const shipCopy = join(root, 'tools', 'flywheel-ship.mjs');
    mkdirSync(dirname(shipCopy), { recursive: true });
    copyFileSync(SCRIPTS.ship, shipCopy);
    git('add', 'tools/flywheel-ship.mjs');
    const snap = snapshotGitRepo(root);
    const res = runCli(shipCopy, [], { cwd: root });
    assertNoUnhandled(res, 'flywheel-ship dirty without -m');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Working tree is dirty; pass -m/);
    assert.deepEqual(snapshotGitRepo(root), snap);
  }

  // Case 5: unstaged file refuses commit even when -m is supplied.
  {
    const { root, git } = initTempGitRepo(t, 'swg-cli-ship-unstaged-');
    const shipCopy = join(root, 'tools', 'flywheel-ship.mjs');
    mkdirSync(dirname(shipCopy), { recursive: true });
    copyFileSync(SCRIPTS.ship, shipCopy);
    writeRel(root, 'README.md', 'modified unstaged\n');
    const snap = snapshotGitRepo(root);
    const res = runCli(shipCopy, ['-m', 'should not commit'], { cwd: root });
    assertNoUnhandled(res, 'flywheel-ship unstaged with -m');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Unstaged or untracked files remain/);
    assert.deepEqual(snapshotGitRepo(root), snap);
    assert.equal(git('log', '--oneline').trim().split('\n').length, 1);
  }

  assert.deepEqual(snapshotGitRepo(repoRoot), repoBefore, 'repo mutated by flywheel-ship CLI checks');
});

test('flywheel-doctor.mjs: read-only health check and CLI error exits without mutations', needsClone, t => {
  const repoBefore = snapshotGitRepo(repoRoot);

  // Unknown flags (including --help/-h) and missing --root values exit 1.
  const errorCases = [
    { args: ['--help'], match: /Unknown argument: --help/ },
    { args: ['-h'], match: /Unknown argument: -h/ },
    { args: ['--bogus'], match: /Unknown argument: --bogus/ },
    { args: ['--root'], match: /Missing value for --root/ },
    { args: ['--root', '--json'], match: /Missing value for --root/ },
  ];
  for (const { args, match } of errorCases) {
    const label = `flywheel-doctor ${args.join(' ')}`;
    const res = runCli(SCRIPTS.doctor, args);
    assertNoUnhandled(res, label);
    assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status}`);
    assert.match(res.stderr, /flywheel:doctor error:/, `${label}: expected formatted error`);
    assert.match(res.stderr, match, `${label}: unexpected stderr ${res.stderr}`);
  }

  // Healthy fixture: text and JSON modes pass read-only with exit 0.
  const healthy = createDoctorFixture(t, { originPush: 'no_push' });
  const healthySnap = snapshotGitRepo(healthy.root);
  const textRes = runCli(SCRIPTS.doctor, ['--root', healthy.root]);
  assertNoUnhandled(textRes, 'flywheel-doctor healthy text');
  assert.equal(textRes.status, 0, textRes.stdout + textRes.stderr);
  assert.match(textRes.stdout, /^flywheel:doctor: PASS/m);
  assert.equal(textRes.stderr, '');
  assert.deepEqual(snapshotGitRepo(healthy.root), healthySnap);

  const jsonRes = runCli(SCRIPTS.doctor, ['--json', '--root', healthy.root]);
  assertNoUnhandled(jsonRes, 'flywheel-doctor healthy json');
  assert.equal(jsonRes.status, 0, jsonRes.stdout + jsonRes.stderr);
  const healthyReport = JSON.parse(jsonRes.stdout);
  assert.equal(healthyReport.ok, true);
  assert.equal(healthyReport.passCount, healthyReport.totalCount);
  assert.equal(jsonRes.stderr, '');
  assert.deepEqual(snapshotGitRepo(healthy.root), healthySnap);

  // Unhealthy fixture (exposed origin): exits 1 with structured JSON and zero mutations.
  const unhealthy = createDoctorFixture(t, { originPush: 'https://example.invalid/upstream.git' });
  const unhealthySnap = snapshotGitRepo(unhealthy.root);
  const failRes = runCli(SCRIPTS.doctor, ['--json', '--root', unhealthy.root]);
  assertNoUnhandled(failRes, 'flywheel-doctor unhealthy json');
  assert.equal(failRes.status, 1);
  const failReport = JSON.parse(failRes.stdout);
  assert.equal(failReport.ok, false);
  assert.equal(failReport.checks.origin.ok, false);
  assert.equal(failRes.stderr, '');
  assert.deepEqual(snapshotGitRepo(unhealthy.root), unhealthySnap);

  assert.deepEqual(snapshotGitRepo(repoRoot), repoBefore, 'repo mutated by flywheel-doctor CLI checks');
});

test('flywheel-summary.mjs: --help, read-only markdown report, and error exits without mutations', needsClone, t => {
  const repoBefore = snapshotGitRepo(repoRoot);

  // -h and --help exit 0 with usage on stdout.
  for (const flag of ['--help', '-h']) {
    const res = runCli(SCRIPTS.summary, [flag]);
    assertNoUnhandled(res, `flywheel-summary ${flag}`);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /^Usage: node tools\/flywheel-summary\.mjs/);
    assert.match(res.stdout, /--history/);
    assert.match(res.stdout, /--limit/);
    assert.match(res.stdout, /--repo/);
    assert.equal(res.stderr, '');
  }

  // Read-only summary against temp repo and history.jsonl.
  const { root } = initTempGitRepo(t, 'swg-cli-summary-');
  const historyPath = join(root, 'history.jsonl');
  const lines = [
    { timestamp: '2026-12-21T17:00:00.000Z', ok: true, head: 'aaaaaaa', branch: 'work-branch', tests: 10, pass: 10, fail: 0, skipped: 0, durationMs: 500, remotesOk: true },
    { timestamp: '2026-12-21T17:05:00.000Z', ok: true, head: 'bbbbbbb', branch: 'work-branch', tests: 12, pass: 12, fail: 0, skipped: 0, durationMs: 650, remotesOk: true },
  ];
  writeFileSync(historyPath, lines.map(l => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  const historyBefore = readFileSync(historyPath, 'utf8');
  const tempSnap = snapshotGitRepo(root);

  const okRes = runCli(SCRIPTS.summary, ['--history', historyPath, '--repo', root, '--limit', '2']);
  assertNoUnhandled(okRes, 'flywheel-summary ok');
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /^## Flywheel Summary/m);
  assert.match(okRes.stdout, /origin=no_push/);
  assert.match(okRes.stdout, /aaaaaaa/);
  assert.match(okRes.stdout, /bbbbbbb/);
  assert.equal(okRes.stderr, '');

  const limitRes = runCli(SCRIPTS.summary, ['--history', historyPath, '--repo', root, '--limit=1']);
  assertNoUnhandled(limitRes, 'flywheel-summary limit=1');
  assert.equal(limitRes.status, 0, limitRes.stderr);
  assert.match(limitRes.stdout, /1 of 2 runs/);
  assert.equal(limitRes.stderr, '');

  assert.equal(readFileSync(historyPath, 'utf8'), historyBefore);
  assert.deepEqual(snapshotGitRepo(root), tempSnap);

  // Error exits.
  const badHistory = join(root, 'bad.jsonl');
  writeFileSync(badHistory, '{not valid json}\n', 'utf8');
  const missingHistory = join(root, 'does-not-exist.jsonl');
  const errorCases = [
    { args: ['--bogus'], match: /Missing value for --bogus/ },
    { args: ['--bogus', 'value'], match: /Unknown option: --bogus/ },
    { args: ['--bogus=1'], match: /Unknown option: --bogus/ },
    { args: ['positional'], match: /Unexpected argument: positional/ },
    { args: ['--history'], match: /Missing value for --history/ },
    { args: ['--limit'], match: /Missing value for --limit/ },
    { args: ['--repo'], match: /Missing value for --repo/ },
    { args: ['--limit', '-1'], match: /Invalid --limit value/ },
    { args: ['--limit', 'abc'], match: /Invalid --limit value/ },
    { args: ['--limit', '1.5'], match: /Invalid --limit value/ },
    { args: ['--history', missingHistory, '--repo', root], match: /History file not found/ },
    { args: ['--history', badHistory, '--repo', root], match: /Invalid JSON on line 1/ },
  ];
  for (const { args, match } of errorCases) {
    const label = `flywheel-summary ${args.join(' ')}`;
    const res = runCli(SCRIPTS.summary, args);
    assertNoUnhandled(res, label);
    assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status}`);
    assert.match(res.stderr, /flywheel-summary error:/, `${label}: expected formatted error`);
    assert.match(res.stderr, match, `${label}: unexpected stderr ${res.stderr}`);
  }

  assert.deepEqual(snapshotGitRepo(repoRoot), repoBefore, 'repo mutated by flywheel-summary CLI checks');
});

test('generate-native-pins.mjs: usage/error exits and temp indices.json generation without repo mutations', needsClone, t => {
  const repoBefore = snapshotGitRepo(repoRoot);
  const work = mkdtempSync(join(tmpdir(), 'swg-cli-pins-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const outIndicesMissing = join(work, 'should-not-exist-indices.json');

  const errorCases = [
    { args: [], match: /Usage: generate-native-pins\.mjs/ },
    { args: ['--help'], match: /Unknown pin option: --help/ },
    { args: ['--out-indices'], match: /Missing value for --out-indices/ },
    { args: ['--stock-dir', '--out-indices'], match: /Missing value for --stock-dir/ },
    { args: ['--stock-dir', work], match: /Usage: generate-native-pins\.mjs/ },
    { args: ['--out-indices', outIndicesMissing], match: /Give the game folder with --stock-dir/ },
    { args: ['--out-indices', outIndicesMissing, '--stock-dir', work], match: /No client\.cfg in --stock-dir/ },
  ];
  for (const { args, match } of errorCases) {
    const label = `generate-native-pins ${args.join(' ')}`;
    const res = runCli(SCRIPTS.pins, args);
    assertNoUnhandled(res, label);
    assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status}`);
    assert.match(res.stderr, match, `${label}: unexpected stderr ${res.stderr}`);
  }
  assert.equal(existsSync(outIndicesMissing), false);

  // Positive read-only-on-repo smoke: write a checked list into the temp dir.
  const out = join(work, 'indices.json');
  const game = smallGame(join(work, 'game'), { 'swgsource_3.0.tre': smallTre(2) });
  const okRes = runCli(SCRIPTS.pins, ['--stock-dir', game, '--out-indices', out]);
  assertNoUnhandled(okRes, 'generate-native-pins valid --out-indices');
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /indices: wrote 3 validated rows/);
  const rows = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(rows.map(row => [row.name, row.role, row.priority]), [
    ['sku0_client.toc', 'stock', 0],
    ['data_00.tre', 'stock', null],
    ['swgsource_3.0.tre', 'source', 1],
  ]);

  assert.deepEqual(snapshotGitRepo(repoRoot), repoBefore, 'repo mutated by generate-native-pins CLI checks');
});
