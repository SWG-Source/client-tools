import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const flywheelSrc = join(repoRoot, 'tools', 'flywheel-eval.mjs');
const sha256 = b => createHash('sha256').update(b).digest('hex');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';

function runGit(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: CPU_ENV });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed:\n${res.stdout}\n${res.stderr}`);
  return (res.stdout || '').trim();
}

function runFlywheel(cwd, script, args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...CPU_ENV, ...extraEnv },
  });
}

function runFlywheelAsync(cwd, script, args = []) {
  return new Promise(resolve => {
    execFile(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: CPU_ENV }, (err, stdout, stderr) => {
      resolve({ status: err ? (err.code ?? 1) : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function readJsonLines(path) {
  const text = readFileSync(path, 'utf8').trim();
  if (!text) return [];
  return text.split('\n').map(line => JSON.parse(line));
}

function makeIndexPins() {
  const stock = Buffer.alloc(64, 1);
  const source = Buffer.alloc(64, 2);
  return [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: stock.length, head: stock.length, sha256: sha256(stock), indexHash: null },
    { name: 'starlance_patch_17.tre', role: 'source', priority: 10, bytes: source.length, head: source.length, sha256: sha256(source), indexHash: null },
  ];
}

let tempRoot;
let fakeRepo;
let fakeScript;
let fixturesDir;
let reportPath;
let historyPath;
let expectedHead;

before(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'swg-flywheel-test-'));
  fakeRepo = join(tempRoot, 'repo');
  fixturesDir = join(tempRoot, 'fixtures');
  const outDir = join(tempRoot, 'out');
  reportPath = join(outDir, 'scorecard.json');
  historyPath = join(outDir, 'history.jsonl');

  mkdirSync(join(fakeRepo, 'tools'), { recursive: true });
  mkdirSync(join(fakeRepo, 'test'), { recursive: true });
  mkdirSync(fixturesDir, { recursive: true });

  // Copy tools/flywheel-eval.mjs so its relative repoRoot resolves to fakeRepo
  // while symlinking shared runtime modules to avoid duplicating the whole repo.
  fakeScript = join(fakeRepo, 'tools', 'flywheel-eval.mjs');
  copyFileSync(flywheelSrc, fakeScript);
  copyFileSync(join(repoRoot, 'tools', 'flywheel-remotes.mjs'), join(fakeRepo, 'tools', 'flywheel-remotes.mjs'));
  symlinkSync(join(repoRoot, 'package.json'), join(fakeRepo, 'package.json'));
  symlinkSync(join(repoRoot, 'server.js'), join(fakeRepo, 'server.js'));
  symlinkSync(join(repoRoot, 'lib'), join(fakeRepo, 'lib'));
  symlinkSync(join(repoRoot, 'public'), join(fakeRepo, 'public'));

  // Minimal single test so runGateTests never recurses into the full suite.
  writeFileSync(
    join(fakeRepo, 'test', 'smoke.test.js'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('synthetic smoke', () => assert.equal(1, 1));\n",
    'utf8',
  );

  // Initialize a synthetic git repo with locked origin=no_push and valid fork.
  runGit(fakeRepo, ['init', '-b', 'work-branch']);
  runGit(fakeRepo, ['config', 'user.name', 'Test User']);
  runGit(fakeRepo, ['config', 'user.email', 'test@example.invalid']);
  runGit(fakeRepo, ['add', 'test/smoke.test.js']);
  runGit(fakeRepo, ['commit', '-m', 'init synthetic repo']);
  runGit(fakeRepo, ['remote', 'add', 'origin', 'https://git.invalid/Central/sample-project.git']);
  runGit(fakeRepo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  runGit(fakeRepo, ['remote', 'add', 'fork', VALID_FORK_URL]);
  expectedHead = runGit(fakeRepo, ['rev-parse', '--short', 'HEAD']);

  // Synthetic sidecar fixtures: --indices, --counts, --reports.
  writeFileSync(join(fixturesDir, 'indices.json'), JSON.stringify(makeIndexPins()), 'utf8');
  writeFileSync(join(fixturesDir, 'counts.json'), JSON.stringify({ owned: 42, unowned: 3, parityPct: 93.3 }), 'utf8');

  const reportsDir = join(fixturesDir, 'reports');
  mkdirSync(join(reportsDir, 'wave2_unowned_tus'), { recursive: true });
  mkdirSync(join(reportsDir, 'wave3', 'sub'), { recursive: true });
  mkdirSync(join(reportsDir, 'wave4'), { recursive: true });
  writeFileSync(join(reportsDir, 'wave2_unowned_tus', 'report.md'), '# w2\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave2_unowned_tus', 'helper.py'), 'pass\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave3', 'a.patch'), '---\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave3', 'sub', 'b.patch'), '---\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave3', 'sub', 'meta.json'), '{}', 'utf8');
  writeFileSync(join(reportsDir, 'wave4', 'c.patch'), '---\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave4', 'check.sh'), 'true\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave4', 'run.mjs'), 'export {};\n', 'utf8');
  writeFileSync(join(reportsDir, 'wave4', 'note.txt'), 'other\n', 'utf8');
});

after(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
});

test('CLI rejects flags missing values or immediately followed by another flag', async () => {
  const flags = ['--indices', '--counts', '--reports', '--report'];
  const checks = await Promise.all(flags.flatMap(flag => [
    runFlywheelAsync(fakeRepo, fakeScript, [flag]).then(res => ({ flag, kind: 'missing', res })),
    runFlywheelAsync(fakeRepo, fakeScript, [flag, '--report', reportPath]).then(res => ({ flag, kind: 'next', res })),
  ]));
  for (const { flag, kind, res } of checks) {
    assert.equal(res.status, 1, `${flag} (${kind}) should exit 1`);
    assert.match(res.stderr, new RegExp(`Missing value for ${flag}`));
  }
});

test('CLI writes valid scorecard JSON, appends history.jsonl, and prints summary', () => {
  const indicesPath = join(fixturesDir, 'indices.json');
  const countsPath = join(fixturesDir, 'counts.json');
  const reportsDir = join(fixturesDir, 'reports');

  const run1 = runFlywheel(fakeRepo, fakeScript, [
    '--indices', indicesPath,
    '--counts', countsPath,
    '--reports', reportsDir,
    '--report', reportPath,
  ]);
  assert.equal(run1.status, 0, run1.stderr || run1.stdout);
  assert.match(
    run1.stdout.trim(),
    new RegExp(
      `^flywheel: PASS head=${expectedHead} branch=work-branch tests=1/1 fail=0 skip=0 ` +
      `nativeProbe=true remotes=true pins=2 report=${reportPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
    ),
  );

  const scorecard = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(typeof scorecard.timestamp, 'string');
  assert.ok(!Number.isNaN(Date.parse(scorecard.timestamp)));
  assert.equal(scorecard.ok, true);
  assert.equal(scorecard.head, expectedHead);
  assert.equal(scorecard.branch, 'work-branch');

  assert.deepEqual(
    {
      ok: scorecard.gates.tests.ok,
      exitCode: scorecard.gates.tests.exitCode,
      tests: scorecard.gates.tests.tests,
      pass: scorecard.gates.tests.pass,
      fail: scorecard.gates.tests.fail,
      skipped: scorecard.gates.tests.skipped,
    },
    { ok: true, exitCode: 0, tests: 1, pass: 1, fail: 0, skipped: 0 },
  );
  assert.equal(typeof scorecard.gates.tests.durationMs, 'number');

  assert.equal(scorecard.gates.nativeProbe.ok, true);
  for (const gate of ['classicManifest', 'archiveRange', 'includedConfig', 'includedMounts', 'otherProfile', 'retiredBoot',
    'otherManifest', 'retiredRange', 'mounts', 'noExtraConfig', 'noExtraArchive', 'restored']) {
    assert.equal(scorecard.gates.nativeProbe.checks[gate], true, gate);
  }
  for (const [k, v] of Object.entries(scorecard.gates.nativeProbe.checks)) {
    assert.equal(v, true, `expected nativeProbe check ${k} to pass`);
  }

  assert.deepEqual(scorecard.gates.remotes, {
    ok: true,
    targets: ['fork', 'disabled'],
    head: expectedHead,
    branch: 'work-branch',
  });

  assert.deepEqual(scorecard.gates.pins, {
    ok: true,
    indices: { path: indicesPath, count: 2 },
  });

  assert.deepEqual(scorecard.parity, { owned: 42, unowned: 3, parityPct: 93.3 });
  assert.deepEqual(scorecard.waves, {
    wave2: { files: 2, patches: 0, scripts: 1, reports: 1 },
    wave3: { files: 3, patches: 2, scripts: 0, reports: 1 },
    wave4: { files: 4, patches: 1, scripts: 2, reports: 0 },
  });

  const hist1 = readJsonLines(historyPath);
  assert.equal(hist1.length, 1);
  assert.deepEqual(
    {
      ok: hist1[0].ok,
      head: hist1[0].head,
      branch: hist1[0].branch,
      tests: hist1[0].tests,
      pass: hist1[0].pass,
      fail: hist1[0].fail,
      skipped: hist1[0].skipped,
      nativeProbeOk: hist1[0].nativeProbeOk,
      remotesOk: hist1[0].remotesOk,
      indicesCount: hist1[0].indicesCount,
      wave3Patches: hist1[0].wave3Patches,
      wave4Patches: hist1[0].wave4Patches,
    },
    {
      ok: true,
      head: expectedHead,
      branch: 'work-branch',
      tests: 1,
      pass: 1,
      fail: 0,
      skipped: 0,
      nativeProbeOk: true,
      remotesOk: true,
      indicesCount: 2,
      wave3Patches: 2,
      wave4Patches: 1,
    },
  );
  assert.equal(typeof hist1[0].timestamp, 'string');
  assert.equal(typeof hist1[0].durationMs, 'number');

  // Second run without optional flags must append a second JSONL row and default counts to 0.
  const run2 = runFlywheel(fakeRepo, fakeScript, ['--report', reportPath]);
  assert.equal(run2.status, 0, run2.stderr || run2.stdout);
  assert.match(run2.stdout.trim(), /pins=0 report=/);

  const scorecard2 = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(scorecard2.gates.pins.indices, null);
  assert.equal(scorecard2.parity, null);
  assert.deepEqual(scorecard2.waves, {});

  const hist2 = readJsonLines(historyPath);
  assert.equal(hist2.length, 2);
  assert.equal(hist2[1].indicesCount, 0);
  assert.equal(hist2[1].wave3Patches, 0);
  assert.equal(hist2[1].wave4Patches, 0);
});

test('remotes check rejects unexpected push URLs without storing their values', () => {
  try {
    runGit(fakeRepo, ['remote', 'set-url', '--push', 'origin', 'https://example.invalid/upstream.git']);
    const badOrigin = runFlywheel(fakeRepo, fakeScript, ['--report', reportPath]);
    assert.equal(badOrigin.status, 1);
    assert.match(badOrigin.stdout.trim(), /^flywheel: FAIL .* remotes=false /);
    const sc1 = JSON.parse(readFileSync(reportPath, 'utf8'));
    assert.equal(sc1.ok, false);
    assert.equal(sc1.gates.remotes.ok, false);
    assert.deepEqual(sc1.gates.remotes.targets, ['fork', 'other']);
    assert.doesNotMatch(JSON.stringify(sc1), /example\.invalid/);

    runGit(fakeRepo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
    runGit(fakeRepo, ['remote', 'set-url', '--push', 'fork', 'https://example.invalid/other/fork.git']);
    const badFork = runFlywheel(fakeRepo, fakeScript, ['--report', reportPath]);
    assert.equal(badFork.status, 1);
    assert.match(badFork.stdout.trim(), /^flywheel: FAIL .* remotes=false /);
    const sc2 = JSON.parse(readFileSync(reportPath, 'utf8'));
    assert.equal(sc2.ok, false);
    assert.equal(sc2.gates.remotes.ok, false);
    assert.deepEqual(sc2.gates.remotes.targets, ['other', 'disabled']);
    assert.doesNotMatch(JSON.stringify(sc2), /example\.invalid/);

    const hist = readJsonLines(historyPath);
    assert.equal(hist.at(-1).remotesOk, false);
    assert.equal(hist.at(-1).ok, false);
  } finally {
    runGit(fakeRepo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
    runGit(fakeRepo, ['remote', 'set-url', '--push', 'fork', VALID_FORK_URL]);
  }
});

test('requested pin checks cannot silently disappear from a passing report', () => {
  const missing = join(fixturesDir, 'absent.json');
  const report = join(fixturesDir, 'guarded.json');
  writeFileSync(report, 'previous');
  for (const [args, expected] of [
    [['--indices', missing], /Missing --indices file/],
    [['--loose', missing], /Unknown option --loose/],
    [['--indexes', missing], /Unknown option --indexes/],
    [['--counts', missing, '--counts', missing], /Duplicate option --counts/],
    [['indices', missing], /Unexpected positional argument/],
  ]) {
    const run = runFlywheel(fakeRepo, fakeScript, [...args, '--report', report]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, expected);
    assert.doesNotMatch(run.stdout, /PASS/);
    assert.equal(readFileSync(report, 'utf8'), 'previous');
  }
});

test('CLI fails with exit 1 on a malformed --indices sidecar', () => {
  const bad = join(fixturesDir, 'bad-indices.json');
  writeFileSync(bad, JSON.stringify([{ name: 'invalid.bin', bytes: 10 }]), 'utf8');
  const res = runFlywheel(fakeRepo, fakeScript, ['--indices', bad, '--report', reportPath]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /invalid archive pin/);
});

test('CLI parses test counts when caller env has NODE_TEST_CONTEXT=child-v8', () => {
  const report = join(tempRoot, 'nested-context', 'scorecard.json');
  const res = runFlywheel(fakeRepo, fakeScript, ['--report', report], { NODE_TEST_CONTEXT: 'child-v8' });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(
    res.stdout.trim(),
    new RegExp(`^flywheel: PASS head=${expectedHead} branch=work-branch tests=1/1 fail=0 skip=0 `),
  );
  const scorecard = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(scorecard.ok, true);
  assert.deepEqual(
    {
      ok: scorecard.gates.tests.ok,
      exitCode: scorecard.gates.tests.exitCode,
      tests: scorecard.gates.tests.tests,
      pass: scorecard.gates.tests.pass,
      fail: scorecard.gates.tests.fail,
      skipped: scorecard.gates.tests.skipped,
    },
    { ok: true, exitCode: 0, tests: 1, pass: 1, fail: 0, skipped: 0 },
  );
});

function createIsolatedEvalRepo(testFiles) {
  const dir = join(tempRoot, `eval-case-${Math.random().toString(16).slice(2)}`);
  const repo = join(dir, 'repo');
  const outDir = join(dir, 'out');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const script = join(repo, 'tools', 'flywheel-eval.mjs');
  copyFileSync(flywheelSrc, script);
  copyFileSync(join(repoRoot, 'tools', 'flywheel-remotes.mjs'), join(repo, 'tools', 'flywheel-remotes.mjs'));
  symlinkSync(join(repoRoot, 'package.json'), join(repo, 'package.json'));
  symlinkSync(join(repoRoot, 'server.js'), join(repo, 'server.js'));
  symlinkSync(join(repoRoot, 'lib'), join(repo, 'lib'));
  symlinkSync(join(repoRoot, 'public'), join(repo, 'public'));
  for (const [name, src] of Object.entries(testFiles)) {
    writeFileSync(join(repo, 'test', name), src, 'utf8');
  }
  runGit(repo, ['init', '-b', 'work-branch']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  runGit(repo, ['config', 'user.email', 'test@example.invalid']);
  runGit(repo, ['add', 'test']);
  runGit(repo, ['commit', '-m', 'init isolated repo']);
  runGit(repo, ['remote', 'add', 'origin', 'https://git.invalid/Central/sample-project.git']);
  runGit(repo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  runGit(repo, ['remote', 'add', 'fork', VALID_FORK_URL]);
  return { repo, script, latestPath: join(outDir, 'latest.json') };
}

test('concurrent runner aggregates counts across >8 files and writes latest.json atomically', () => {
  const files = {};
  for (let i = 0; i < 10; i++) {
    files[`suite-${String(i).padStart(2, '0')}.test.js`] = [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      `test('pass ${i}', () => assert.equal(${i}, ${i}));`,
      i < 2 ? `test('skip ${i}', { skip: true }, () => {});` : '',
    ].join('\n') + '\n';
  }
  const { repo, script, latestPath } = createIsolatedEvalRepo(files);
  const res = runFlywheel(repo, script, ['--report', latestPath]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.deepEqual(readdirSync(dirname(latestPath)).sort(), ['history.jsonl', 'latest.json']);
  const sc = JSON.parse(readFileSync(latestPath, 'utf8'));
  assert.equal(sc.ok, true);
  assert.equal(sc.gates.tests.ok, true);
  assert.equal(sc.gates.tests.exitCode, 0);
  assert.equal('signal' in sc.gates.tests, false);
  assert.equal(sc.gates.tests.tests, 12);
  assert.equal(sc.gates.tests.pass, 10);
  assert.equal(sc.gates.tests.fail, 0);
  assert.equal(sc.gates.tests.skipped, 2);
});

test('failing test suite records exitCode=1, exact counts, failure excerpt, and atomic latest.json', () => {
  const { repo, script, latestPath } = createIsolatedEvalRepo({
    'a-pass.test.js': "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.ok(true));\n",
    'b-fail.test.js': "import test from 'node:test'; import assert from 'node:assert/strict'; test('boom-marker', () => assert.equal(1, 2));\n",
  });
  writeFileSync(latestPath, JSON.stringify({ sentinel: true }), 'utf8');
  const res = runFlywheel(repo, script, ['--report', latestPath]);
  assert.equal(res.status, 1);
  assert.match(res.stdout.trim(), /^flywheel: FAIL .* tests=1\/2 fail=1 skip=0 /);
  assert.match(res.stderr, /boom-marker/);
  assert.deepEqual(readdirSync(dirname(latestPath)).sort(), ['history.jsonl', 'latest.json']);
  const sc = JSON.parse(readFileSync(latestPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.exitCode, 1);
  assert.equal('signal' in sc.gates.tests, false);
  assert.equal(sc.gates.tests.tests, 2);
  assert.equal(sc.gates.tests.pass, 1);
  assert.equal(sc.gates.tests.fail, 1);
  assert.equal(sc.gates.tests.skipped, 0);
});

test('signal-terminated test runner records exitCode=null, signal, null counts, and atomic latest.json', () => {
  const { repo, script, latestPath } = createIsolatedEvalRepo({
    'sigkill.test.js': "import test from 'node:test'; test('kill-parent', () => { process.kill(process.ppid, 'SIGKILL'); setTimeout(() => {}, 5000); });\n",
  });
  writeFileSync(latestPath, JSON.stringify({ sentinel: true }), 'utf8');
  const res = runFlywheel(repo, script, ['--report', latestPath]);
  assert.equal(res.status, 1);
  assert.match(res.stdout.trim(), /^flywheel: FAIL .* tests=null\/null fail=null skip=null /);
  assert.deepEqual(readdirSync(dirname(latestPath)).sort(), ['history.jsonl', 'latest.json']);
  const sc = JSON.parse(readFileSync(latestPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.exitCode, null);
  assert.equal(sc.gates.tests.signal, 'SIGKILL');
  assert.equal(sc.gates.tests.tests, null);
  assert.equal(sc.gates.tests.pass, null);
  assert.equal(sc.gates.tests.fail, null);
  assert.equal(sc.gates.tests.skipped, null);
});
