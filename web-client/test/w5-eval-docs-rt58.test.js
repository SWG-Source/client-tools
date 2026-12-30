import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const FLYWHEEL_SRC = join(REPO_ROOT, 'tools', 'flywheel-eval.mjs');
const REMOTES_SRC = join(REPO_ROOT, 'tools', 'flywheel-remotes.mjs');
const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'w5-rt58-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runGit(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: CPU_ENV });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
}

function makeFakeRepo(t, { setupTestDir } = {}) {
  const root = makeTempDir(t);
  const repo = join(root, 'repo');
  const out = join(root, 'out');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(out, { recursive: true });

  const script = join(repo, 'tools', 'flywheel-eval.mjs');
  copyFileSync(FLYWHEEL_SRC, script);
  copyFileSync(REMOTES_SRC, join(repo, 'tools', 'flywheel-remotes.mjs'));
  symlinkSync(join(REPO_ROOT, 'package.json'), join(repo, 'package.json'));
  symlinkSync(join(REPO_ROOT, 'server.js'), join(repo, 'server.js'));
  symlinkSync(join(REPO_ROOT, 'lib'), join(repo, 'lib'));
  symlinkSync(join(REPO_ROOT, 'public'), join(repo, 'public'));

  if (setupTestDir) {
    setupTestDir(root, repo);
  } else {
    mkdirSync(join(repo, 'test'), { recursive: true });
    writeFileSync(
      join(repo, 'test', 'smoke.test.js'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('smoke', () => assert.equal(1, 1));\n",
      'utf8',
    );
  }

  runGit(repo, ['init', '-b', 'dev-build']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  runGit(repo, ['config', 'user.email', 'test@example.invalid']);
  runGit(repo, ['commit', '--allow-empty', '-m', 'init synthetic repo']);
  runGit(repo, ['remote', 'add', 'origin', 'https://git.invalid/Central/sample-project.git']);
  runGit(repo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  runGit(repo, ['remote', 'add', 'fork', VALID_FORK_URL]);

  return { root, repo, script, reportPath: join(out, 'latest.json') };
}

function runEval(repo, script, reportPath, extraEnv = {}) {
  return spawnSync(process.execPath, [script, '--report', reportPath], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...CPU_ENV, ...extraEnv },
  });
}

function loadParseSummaryBlock() {
  const src = readFileSync(FLYWHEEL_SRC, 'utf8');
  const start = src.indexOf('function parseSummaryBlockAt(');
  const end = src.indexOf('\nasync function runGateTests(', start);
  assert.ok(start >= 0 && end > start, 'Expected parseSummaryBlock helpers in tools/flywheel-eval.mjs');
  const snippet = src.slice(start, end);
  return new Function(
    `const safeText = v => (typeof v === 'string' ? v : '');\n${snippet}\nreturn parseSummaryBlock;`,
  )();
}

test('flywheel-eval strips NODE_OPTIONS before spawning node --test', (t) => {
  const { root, repo, script, reportPath } = makeFakeRepo(t);
  const preload = join(root, 'guard-preload.cjs');
  writeFileSync(
    preload,
    "if (process.execArgv.includes('--test')) { throw new Error('NODE_OPTIONS leaked'); }\n",
    'utf8',
  );

  const res = runEval(repo, script, reportPath, { NODE_OPTIONS: `--require ${preload}` });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, true);
  assert.equal(sc.gates.tests.ok, true);
  assert.equal(sc.gates.tests.tests, 1);
  assert.equal(sc.gates.tests.pass, 1);
  assert.equal(sc.gates.tests.fail, 0);
  assert.equal(sc.gates.tests.cancelled, 0);
  assert.equal(sc.gates.tests.skipped, 0);
  assert.equal(sc.gates.tests.todo, 0);
});

test('flywheel-eval rejects symlinked test/ directory', (t) => {
  const { repo, script, reportPath } = makeFakeRepo(t, {
    setupTestDir(root, r) {
      const realTestDir = join(root, 'real-tests');
      mkdirSync(realTestDir, { recursive: true });
      writeFileSync(
        join(realTestDir, 'smoke.test.js'),
        "import test from 'node:test';\ntest('smoke', () => {});\n",
        'utf8',
      );
      symlinkSync(realTestDir, join(r, 'test'), 'dir');
    },
  });

  const res = runEval(repo, script, reportPath);
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.tests, 0);
  assert.equal(sc.gates.tests.pass, 0);
  assert.equal(sc.gates.tests.fail, 0);
  assert.equal(sc.gates.tests.cancelled, 0);
  assert.equal(sc.gates.tests.skipped, 0);
  assert.equal(sc.gates.tests.todo, 0);
  assert.match(sc.gates.tests.error ?? '', /symlink/i);
});

test('flywheel-eval rejects symlinked *.test.js entries', (t) => {
  const { repo, script, reportPath } = makeFakeRepo(t, {
    setupTestDir(root, r) {
      const externalTest = join(root, 'outside.test.js');
      writeFileSync(externalTest, "import test from 'node:test';\ntest('ext', () => {});\n", 'utf8');
      mkdirSync(join(r, 'test'), { recursive: true });
      symlinkSync(externalTest, join(r, 'test', 'linked.test.js'));
    },
  });

  const res = runEval(repo, script, reportPath);
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.cancelled, 0);
  assert.equal(sc.gates.tests.todo, 0);
  assert.match(sc.gates.tests.error ?? '', /symlink/i);
});

test('flywheel-eval returns cancelled=0 and todo=0 for empty test/ directory', (t) => {
  const { repo, script, reportPath } = makeFakeRepo(t, {
    setupTestDir(_root, r) {
      mkdirSync(join(r, 'test'), { recursive: true });
    },
  });

  const res = runEval(repo, script, reportPath);
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.deepEqual(
    {
      ok: sc.gates.tests.ok,
      exitCode: sc.gates.tests.exitCode,
      tests: sc.gates.tests.tests,
      pass: sc.gates.tests.pass,
      fail: sc.gates.tests.fail,
      cancelled: sc.gates.tests.cancelled,
      skipped: sc.gates.tests.skipped,
      todo: sc.gates.tests.todo,
    },
    {
      ok: false,
      exitCode: 1,
      tests: 0,
      pass: 0,
      fail: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
    },
  );
});

test('flywheel-eval parses contiguous single-stream trailing summary blocks and resists spoofed noise', (t) => {
  const parseSummaryBlock = loadParseSummaryBlock();

  assert.deepEqual(
    parseSummaryBlock([
      '✔ ok (1.2ms)',
      'ℹ tests 3',
      'ℹ suites 0',
      'ℹ pass 2',
      'ℹ fail 0',
      'ℹ cancelled 0',
      'ℹ skipped 1',
      'ℹ todo 0',
      'ℹ duration_ms 12.345',
      '',
    ].join('\n')),
    { tests: 3, pass: 2, fail: 0, cancelled: 0, skipped: 1, todo: 0 },
  );

  assert.deepEqual(
    parseSummaryBlock([
      'ok 1 - tap',
      '# tests 2',
      '# suites 0',
      '# pass 2',
      '# fail 0',
      '# cancelled 0',
      '# skipped 0',
      '# todo 0',
      '# duration_ms 5.0',
    ].join('\n')),
    { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
  );

  // Split counters across two fragments / non-contiguous lines must be rejected.
  assert.equal(
    parseSummaryBlock([
      'ℹ tests 2',
      'ℹ pass 2',
      'ℹ fail 0',
      'noise line breaking contiguity',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 4.0',
    ].join('\n')),
    null,
  );

  // Duplicate keys in the contiguous block must be rejected.
  assert.equal(
    parseSummaryBlock([
      'ℹ tests 2',
      'ℹ pass 2',
      'ℹ fail 1',
      'ℹ fail 0',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 4.0',
    ].join('\n')),
    null,
  );

  // Prefix mismatch breaks contiguity so partial trailing block is rejected.
  assert.equal(
    parseSummaryBlock([
      '# tests 2',
      '# pass 2',
      'ℹ fail 0',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 4.0',
    ].join('\n')),
    null,
  );

  // Node 24 spec reporter trailing "✖ failing tests:" section after summary block is parsed cleanly.
  assert.deepEqual(
    parseSummaryBlock([
      '✖ boom (1.2ms)',
      'ℹ tests 2',
      'ℹ suites 0',
      'ℹ pass 1',
      'ℹ fail 1',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 8.5',
      '',
      '✖ failing tests:',
      '',
      'test at test/b.test.js:1:1',
      '✖ boom (1.2ms)',
    ].join('\n')),
    { tests: 2, pass: 1, fail: 1, cancelled: 0, skipped: 0, todo: 0 },
  );

  // Passing summary followed by a fake "✖ failing tests:" tail must NOT be accepted.
  assert.equal(
    parseSummaryBlock([
      'ℹ tests 2',
      'ℹ pass 2',
      'ℹ fail 0',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 4.0',
      '',
      '✖ failing tests:',
    ].join('\n')),
    null,
  );

  // Mismatched total must be rejected.
  assert.equal(
    parseSummaryBlock([
      'ℹ tests 5',
      'ℹ pass 2',
      'ℹ fail 0',
      'ℹ cancelled 0',
      'ℹ skipped 0',
      'ℹ todo 0',
      'ℹ duration_ms 4.0',
    ].join('\n')),
    null,
  );

  // End-to-end: fake summary lines emitted to stderr/stdout inside a test must not corrupt real counts.
  const { repo, script, reportPath } = makeFakeRepo(t, {
    setupTestDir(_root, r) {
      mkdirSync(join(r, 'test'), { recursive: true });
      writeFileSync(
        join(r, 'test', 'noisy.test.js'),
        [
          "import test from 'node:test';",
          "test('noisy', () => {",
          "  process.stdout.write('ℹ tests 99\\nℹ pass 99\\nℹ fail 0\\nℹ cancelled 0\\nℹ skipped 0\\nℹ todo 0\\n');",
          "  process.stderr.write('# tests 42\\n# pass 0\\n# fail 42\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n');",
          '});',
        ].join('\n') + '\n',
        'utf8',
      );
    },
  });

  const res = runEval(repo, script, reportPath);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const sc = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(sc.ok, true);
  assert.equal(sc.gates.tests.tests, 1);
  assert.equal(sc.gates.tests.pass, 1);
  assert.equal(sc.gates.tests.fail, 0);
  assert.equal(sc.gates.tests.cancelled, 0);
  assert.equal(sc.gates.tests.skipped, 0);
  assert.equal(sc.gates.tests.todo, 0);
});

test('state decoding preserves all 41 bits and the two active vital pools', async () => {
  const { ALL_CREATURE_STATES, decodeAllStates } = await import('../lib/status.js');
  const { VITAL_POOL_INDICES, ATTRIBUTES } = await import('../lib/parity/combat-state-rules.js');
  assert.equal(Object.keys(ALL_CREATURE_STATES).length, 41);
  assert.deepEqual(decodeAllStates((1n << 41n) - 1n).names, Object.values(ALL_CREATURE_STATES));
  assert.deepEqual(VITAL_POOL_INDICES, [ATTRIBUTES.Health, ATTRIBUTES.Action]);
});

test('the test guide describes the public test command', () => {
  const bench = readFileSync(join(REPO_ROOT, 'docs', 'TESTING-AND-BENCH.md'), 'utf8');
  assert.match(bench, /--test-isolation=process/);
  assert.match(bench, /executes all `test\/\*\.test\.js` files/);
});

test('the syntax check includes root scripts and public JavaScript', async () => {
  const { SYNTAX_TARGETS, SYNTAX_FILES } = await import('../tools/flywheel-doctor.mjs');
  assert.ok(SYNTAX_TARGETS.some(({ dir, ext }) => dir === 'public' && ext === '.js'));
  for (const file of ['server.js', 'check.js']) assert.ok(SYNTAX_FILES.includes(file));
});
