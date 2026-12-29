import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';
import {
  checkForkRemote,
  checkForbiddenTokens,
  checkOriginRemote,
  checkSyntax,
} from '../tools/flywheel-doctor.mjs';
import {
  checkOriginGuard,
  parseArgs as parseSummaryArgs,
} from '../tools/flywheel-summary.mjs';
import {
  collectDiagnostics,
  fetchLoopbackJson,
  STATUS_PATH,
} from '../tools/native-diag.mjs';
import { percentile, summarizeSamples } from '../tools/native-bench.mjs';
import { nativeCoverage } from '../lib/native-coverage.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const VALID_FORK_URL = 'https://github.com/Akilleez-QA/swg-web-client.git';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function cleanEnv(extra = {}) {
  const env = { ...CPU_ENV, ...extra };
  for (const k of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete env[k];
  }
  return env;
}

function makeTempDir(t, prefix = 'f5-483-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeGitRepo(t, { branch = 'work-branch', prefix = 'f5-483-repo-' } = {}) {
  const dir = makeTempDir(t, prefix);
  const env = cleanEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  });
  const git = (args, allowFail = false) => {
    const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
    if (!allowFail && res.status !== 0) {
      assert.fail(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    }
    return res;
  };
  git(['init', '-q', '-b', branch]);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(dir, 'README.md'), 'init\n', 'utf8');
  git(['add', 'README.md']);
  git(['commit', '-qm', 'init']);
  git(['remote', 'add', 'origin', 'https://example.invalid/upstream.git']);
  git(['remote', 'set-url', '--push', 'origin', 'no_push']);
  git(['remote', 'add', 'fork', VALID_FORK_URL]);
  return { dir, env, git };
}

function makeFifo(fifoPath) {
  const res = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
  return res.status === 0;
}

function linkRuntimeModules(targetRepo) {
  for (const name of ['package.json', 'server.js', 'lib', 'public']) {
    symlinkSync(join(repoRoot, name), join(targetRepo, name));
  }
}

test('flywheel-remotes rejects legacy .git/branches entries and ignores GIT_DIR overrides', t => {
  const good = makeGitRepo(t);
  const evil = makeGitRepo(t);
  evil.git(['remote', 'set-url', '--push', 'origin', 'https://evil.invalid/repo.git']);

  assert.equal(runGateRemotes(good.dir).ok, true);

  // Legacy .git/branches/<name> is invisible to `git remote` but still pushable.
  const branchesDir = join(good.dir, '.git', 'branches');
  mkdirSync(branchesDir, { recursive: true });
  writeFileSync(join(branchesDir, 'legacyevil'), 'https://evil.invalid/leak.git\n', 'utf8');
  const legacyRes = runGateRemotes(good.dir);
  assert.equal(legacyRes.ok, false);
  assert.ok(legacyRes.targets.includes('invalid'));
  assert.doesNotMatch(JSON.stringify(legacyRes), /evil\.invalid/);

  // Removing legacy file restores clean state; empty directory is tolerated.
  rmSync(join(branchesDir, 'legacyevil'));
  assert.equal(runGateRemotes(good.dir).ok, true);

  // Poisoned GIT_DIR pointing at good repo must not mask an unsafe target repo.
  const prevGitDir = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(good.dir, '.git');
    const masked = runGateRemotes(evil.dir);
    assert.equal(masked.ok, false);
    assert.ok(masked.targets.includes('other'));
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
});

test('flywheel-doctor and flywheel-summary reject trailing CR push URLs and GIT_DIR overrides', t => {
  const repo = makeGitRepo(t);
  const good = makeGitRepo(t);

  // Trailing CR on origin pushurl must not pass as no_push.
  repo.git(['config', 'remote.origin.pushurl', 'no_push\r']);
  assert.equal(checkOriginRemote(repo.dir).ok, false);
  assert.equal(checkOriginRemote(repo.dir).state, 'other');
  const guardCr = checkOriginGuard(repo.dir);
  assert.equal(guardCr.ok, false);
  assert.equal(guardCr.status, 'exposed');

  // Trailing CR on fork pushurl must not pass as fork.
  repo.git(['config', 'remote.origin.pushurl', 'no_push']);
  repo.git(['config', 'remote.fork.pushurl', `${VALID_FORK_URL}\r`]);
  assert.equal(checkForkRemote(repo.dir).ok, false);
  assert.equal(checkForkRemote(repo.dir).state, 'other');
  assert.equal(checkOriginRemote(repo.dir).ok, false);

  // Restore clean fork pushurl before verifying GIT_DIR cannot mask origin.
  repo.git(['config', 'remote.fork.pushurl', VALID_FORK_URL]);

  // GIT_DIR pointing at clean repo must not mask broken origin on target repo.
  const prevGitDir = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(good.dir, '.git');
    assert.equal(checkOriginRemote(repo.dir).ok, true);
    repo.git(['config', 'remote.origin.pushurl', 'https://evil.invalid/upstream.git']);
    assert.equal(checkOriginRemote(repo.dir).ok, false);
    assert.equal(checkOriginGuard(repo.dir).status, 'exposed');
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
});

test('flywheel-doctor checkSyntax rejects NaN concurrency false-pass and handles FIFO in checkForbiddenTokens', async t => {
  const dir = makeTempDir(t);
  mkdirSync(join(dir, 'tools'), { recursive: true });
  writeFileSync(join(dir, 'tools', 'broken.mjs'), 'export const broken = (((;\n', 'utf8');

  const syn = await checkSyntax(dir, {
    targets: [{ dir: 'tools', ext: '.mjs' }],
    concurrency: NaN,
  });
  assert.equal(syn.ok, false);
  assert.equal(syn.failed, 1);

  mkdirSync(join(dir, 'public', 'native'), { recursive: true });
  const bootFifo = join(dir, 'public', 'native', 'boot.mjs');
  writeFileSync(join(dir, 'public', 'native', 'native.css'), '#stage { height: 100vh; }\n', 'utf8');
  if (makeFifo(bootFifo)) {
    const res = checkForbiddenTokens(dir);
    assert.equal(res.ok, false);
    assert.ok(res.missing.includes('public/native/boot.mjs'));
  }
});

test('flywheel-summary rejects unsafe --limit integers and rejects FIFO, directory (EISDIR), and invalid UTF-8 history', t => {
  assert.throws(() => parseSummaryArgs(['--limit=999999999999999999999']), /Invalid --limit/);

  const repo = makeGitRepo(t);
  const summaryScript = join(repoRoot, 'tools', 'flywheel-summary.mjs');

  // Directory history path must fail with EISDIR.
  const dirHist = join(repo.dir, 'history-dir');
  mkdirSync(dirHist);
  const dirRes = spawnSync(process.execPath, [summaryScript, '--repo', repo.dir, '--history', dirHist], {
    encoding: 'utf8',
    env: repo.env,
    timeout: 5000,
  });
  assert.equal(dirRes.status, 1);
  assert.match(dirRes.stderr, /EISDIR/i);

  // Invalid UTF-8 byte sequence must fail cleanly instead of replacing with U+FFFD.
  const badUtf8 = join(repo.dir, 'bad-utf8.jsonl');
  writeFileSync(badUtf8, Buffer.concat([Buffer.from('{"head":"abc","note":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]));
  const utf8Res = spawnSync(process.execPath, [summaryScript, '--repo', repo.dir, '--history', badUtf8], {
    encoding: 'utf8',
    env: repo.env,
    timeout: 5000,
  });
  assert.equal(utf8Res.status, 1);
  assert.match(utf8Res.stderr, /Invalid JSON on line 1: invalid UTF-8/);

  // FIFO history path must fail immediately without blocking.
  const fifoPath = join(repo.dir, 'history.fifo');
  if (makeFifo(fifoPath)) {
    const fifoRes = spawnSync(process.execPath, [summaryScript, '--repo', repo.dir, '--history', fifoPath], {
      encoding: 'utf8',
      env: repo.env,
      timeout: 3000,
    });
    assert.equal(fifoRes.status, 1);
    assert.match(fifoRes.stderr, /not a regular file/i);
  }
});

test('flywheel-ship rejects trailing CR push URL and avoids partial push when local/akilleez-flywheel is locked in a linked worktree', t => {
  const dir = makeTempDir(t, 'f5-483-ship-');
  const bare = join(dir, 'fork.git');
  const repo = join(dir, 'repo');
  const wt2 = join(dir, 'wt2');
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const env = cleanEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    SWG_REAL_GIT: spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(),
    SWG_TEST_BARE: bare,
    PATH: `${binDir}:${process.env.PATH || ''}`,
  });

  // Minimal git wrapper that redirects pushes/fetches of VALID_FORK_URL to local bare repo
  // while keeping remote name "fork" so refs/remotes/fork/* updates properly.
  const shimPath = join(binDir, 'git');
  writeFileSync(
    shimPath,
    `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const mapped = (args[0] === 'push' || args[0] === 'fetch') && args[1] === 'fork'
  ? ['-c', 'url.' + process.env.SWG_TEST_BARE + '.insteadOf=${VALID_FORK_URL}', ...args]
  : args;
const r = spawnSync(process.env.SWG_REAL_GIT, mapped, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );

  const realGit = (cwd, args) => {
    const r = spawnSync(env.SWG_REAL_GIT, ['-C', cwd, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return r.stdout.trim();
  };

  spawnSync(env.SWG_REAL_GIT, ['init', '--bare', '-q', '-b', 'main', bare], { env });
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  linkRuntimeModules(repo);
  for (const name of ['flywheel-ship.mjs', 'flywheel-eval.mjs', 'flywheel-remotes.mjs']) {
    writeFileSync(join(repo, 'tools', name), readFileSync(join(repoRoot, 'tools', name)));
  }
  writeFileSync(
    join(repo, 'test', 'ok.test.js'),
    "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.ok(true));\n",
  );
  realGit(repo, ['init', '-q', '-b', 'work-branch']);
  realGit(repo, ['config', 'user.name', 'Test User']);
  realGit(repo, ['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'package.json\nserver.js\nlib\npublic\n.local/\n', 'utf8');
  realGit(repo, ['add', 'tools', 'test']);
  realGit(repo, ['commit', '-qm', 'init']);
  realGit(repo, ['remote', 'add', 'origin', 'https://example.invalid/upstream.git']);
  realGit(repo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  realGit(repo, ['remote', 'add', 'fork', VALID_FORK_URL]);
  spawnSync(env.SWG_REAL_GIT, ['-C', repo, 'push', '-q', bare, 'HEAD:refs/heads/main', 'HEAD:refs/heads/work-branch'], { env });

  // 1. Trailing CR on fork pushurl must abort before running eval or pushing.
  realGit(repo, ['config', 'remote.fork.pushurl', `${VALID_FORK_URL}\r`]);
  const crRes = spawnSync(process.execPath, ['tools/flywheel-ship.mjs'], { cwd: repo, encoding: 'utf8', env });
  assert.notEqual(crRes.status, 0);
  assert.match(crRes.stderr, /fork push URL is missing or unexpected/);
  realGit(repo, ['config', 'remote.fork.pushurl', VALID_FORK_URL]);

  // 2. Linked worktree holding local/akilleez-flywheel must not prevent fork/main from updating.
  realGit(repo, ['branch', 'local/akilleez-flywheel']);
  realGit(repo, ['worktree', 'add', '-q', wt2, 'local/akilleez-flywheel']);
  writeFileSync(join(repo, 'change.txt'), 'ship me\n', 'utf8');
  realGit(repo, ['add', 'change.txt']);
  const shipRes = spawnSync(process.execPath, ['tools/flywheel-ship.mjs', '-m', 'update both refs'], {
    cwd: repo,
    encoding: 'utf8',
    env,
    timeout: 20000,
  });
  const head = realGit(repo, ['rev-parse', 'HEAD']);
  assert.notEqual(shipRes.status, 0);
  assert.match(shipRes.stderr, /Remote push complete.*fork\/main\)/);
  assert.equal(realGit(bare, ['rev-parse', 'refs/heads/main']), head);
});

test('flywheel-eval guards FIFOs, directory *.test.js entries, output overflow (ENOBUFS), and Infinity counts', t => {
  const dir = makeTempDir(t, 'f5-483-eval-');
  const repo = join(dir, 'repo');
  const report = join(dir, 'out', 'latest.json');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'test', 'dir.test.js'), { recursive: true });
  mkdirSync(join(dir, 'out'), { recursive: true });
  linkRuntimeModules(repo);
  writeFileSync(join(repo, 'tools', 'flywheel-eval.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-eval.mjs')));
  writeFileSync(join(repo, 'tools', 'flywheel-remotes.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-remotes.mjs')));

  const env = cleanEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  });
  const git = (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr || r.stdout);
  };
  git(['init', '-q', '-b', 'work-branch']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(repo, 'test', 'ok.test.js'), "import test from 'node:test'; test('ok', () => {});\n");
  git(['add', 'test/ok.test.js']);
  git(['commit', '-qm', 'init']);
  git(['remote', 'add', 'origin', 'https://example.invalid/upstream.git']);
  git(['remote', 'set-url', '--push', 'origin', 'no_push']);
  git(['remote', 'add', 'fork', VALID_FORK_URL]);

  // Directory named *.test.js must be skipped cleanly.
  const okRes = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', '--report', report], {
    cwd: repo,
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
  assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
  const { gates } = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(gates.tests.tests, 1);
  assert.equal(gates.nativeProbe.ok, true);

  // Invalid counts must be rejected before replacing the last successful evaluation.
  const counts = join(dir, 'counts.json');
  writeFileSync(counts, '{"files":1e999}');
  const invalid = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', '--counts', counts, '--report', report], {
    cwd: repo, encoding: 'utf8', env, timeout: 5000,
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid JSON/);
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')).gates, gates);

  // FIFO sidecar inputs & history.jsonl must fail promptly instead of hanging.
  const fifoPath = join(dir, 'sidecar.fifo');
  if (makeFifo(fifoPath)) {
    for (const flag of ['--indices', '--counts']) {
      const r = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', flag, fifoPath, '--report', report], {
        cwd: repo,
        encoding: 'utf8',
        env,
        timeout: 3000,
      });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /not a regular file/i);
    }
    const histFifo = join(dir, 'out2', 'history.jsonl');
    mkdirSync(join(dir, 'out2'), { recursive: true });
    if (makeFifo(histFifo)) {
      const r = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', '--report', join(dir, 'out2', 'latest.json')], {
        cwd: repo,
        encoding: 'utf8',
        env,
        timeout: 3000,
      });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /not a regular file/i);
    }
  }

  // Directory --indices must preserve EISDIR error code.
  const pinDir = join(dir, 'pin-dir');
  mkdirSync(pinDir);
  const dirPinRes = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', '--indices', pinDir, '--report', report], {
    cwd: repo,
    encoding: 'utf8',
    env,
    timeout: 5000,
  });
  assert.equal(dirPinRes.status, 1);
  assert.match(dirPinRes.stderr, /EISDIR/);

  // Output exceeding 16 MiB must fail closed with ENOBUFS rather than OOMing.
  writeFileSync(
    join(repo, 'test', 'flood.test.js'),
    "import test from 'node:test'; test('flood', () => { const chunk = 'x'.repeat(65536); for (let i = 0; i < 320; i++) process.stdout.write(chunk); });\n",
  );
  const floodRes = spawnSync(process.execPath, ['tools/flywheel-eval.mjs', '--report', report], {
    cwd: repo,
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
  assert.equal(floodRes.status, 1);
  const floodScore = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(floodScore.ok, false);
  assert.equal(floodScore.gates.tests.ok, false);
  assert.equal(floodScore.gates.tests.error, 'ENOBUFS');
  rmSync(join(repo, 'test', 'flood.test.js'));
});

test('native-diag rejects invalid timeoutMs, invalid UTF-8 JSON, and preserves httpStatus on mid-body error', async t => {
  const srv = createServer((req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(Buffer.concat([Buffer.from('{"ready":true,"extra":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"activeSessions":');
    setTimeout(() => res.socket.destroy(), 20);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  for (const bad of [NaN, -1, 0, 50, Infinity, 60001, 123.5]) {
    await assert.rejects(() => fetchLoopbackJson(origin, STATUS_PATH, { timeoutMs: bad }), { name: 'UsageError' });
    await assert.rejects(() => collectDiagnostics(origin, { timeoutMs: bad }), { name: 'UsageError' });
  }

  const badUtf8 = await fetchLoopbackJson(origin, STATUS_PATH);
  assert.deepEqual(badUtf8, { ok: false, httpStatus: 200, error: 'invalid json' });

  const midReset = await fetchLoopbackJson(origin, '/native/udp-stats.json', { timeoutMs: 500 });
  assert.equal(midReset.ok, false);
  assert.equal(midReset.httpStatus, 200);
});

test('native-bench rejects non-finite percentiles and NaN/Infinity/negative sample metrics', () => {
  assert.throws(() => percentile([1, 2, 3], Infinity), /Invalid percentile/);
  assert.throws(() => percentile([1, 2, 3], -Infinity), /Invalid percentile/);
  assert.throws(() => percentile([1, 2, 3], NaN), /Invalid percentile/);
  assert.equal(percentile([1, 2, 3], -5), 1);
  assert.equal(percentile([1, 2, 3], 150), 3);

  assert.throws(() => summarizeSamples([NaN, 1], 100, 10), /Invalid latency sample/);
  assert.throws(() => summarizeSamples([Infinity, 1], 100, 10), /Invalid latency sample/);
  assert.throws(() => summarizeSamples([-1, 1], 100, 10), /Invalid latency sample/);
  assert.throws(() => summarizeSamples([1, 2], -10, 10), /Invalid bytesTotal/);
  assert.throws(() => summarizeSamples([1, 2], Infinity, 10), /Invalid bytesTotal/);
  assert.throws(() => summarizeSamples([1, 2], 100, NaN), /Invalid totalDurationMs/);
  assert.throws(() => summarizeSamples([1, 2], 100, Infinity), /Invalid totalDurationMs/);
  assert.throws(() => summarizeSamples([0, 0], 100, -5), /Invalid totalDurationMs/);
  assert.equal(summarizeSamples([0, 0], 100, 0).durationMs, 0.001);
});

test('native-coverage snapshots watch targets against post-validation mutation and rejects invalid member bounds', t => {
  const dir = makeTempDir(t, 'f5-483-cov-');
  const key = 'texture/surface.dds';
  const nameBuf = Buffer.from(key + '\0');
  const archive = 'data_00.tre';
  const archBuf = Buffer.from(archive + '\0');
  const at = 36 + archBuf.length;
  const toc = Buffer.alloc(at + 24 + nameBuf.length);
  toc.write(' COT1000', 0, 'latin1');
  toc.writeUInt32LE(1, 12);
  toc.writeUInt32LE(archBuf.length, 32);
  archBuf.copy(toc, 36);
  toc.writeUInt32LE(36, at + 12);
  toc.writeUInt32LE(40, at + 16);
  nameBuf.copy(toc, at + 24);
  const sha = b => createHash('sha256').update(b).digest('hex');

  const tocPath = join(dir, 'sku0_client.toc');
  const archPath = join(dir, archive);
  writeFileSync(tocPath, toc);
  writeFileSync(archPath, Buffer.alloc(76));
  const stamp = p => {
    const s = statSync(p, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
  };
  const tocRec = { path: tocPath, length: toc.length, stamp: stamp(tocPath) };
  const archRec = { path: archPath, length: 76, stamp: stamp(archPath) };
  const catalog = {
    edition: 'historical',
    files: [
      { name: 'sku0_client.toc', id: '0'.repeat(32), bytes: toc.length },
      { name: archive, id: '1'.padStart(32, '0'), bytes: 76 },
    ],
    lookup: new Map([
      ['0'.repeat(32), tocRec],
      ['1'.padStart(32, '0'), archRec],
    ]),
    manifest: JSON.stringify({ files: [], playerFiles: [] }),
  };
  const rows = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    { name: archive, role: 'stock', priority: null, bytes: 76, head: 36, sha256: sha(Buffer.alloc(36)) },
  ];

  // Mutating caller array after construction must not alter validated watch targets.
  const targets = [key];
  const cap = nativeCoverage(targets);
  targets[0] = 'texture/other.dds';
  targets.push('bad');
  cap.start(catalog, rows);
  cap.read(archRec, 36, 76);
  assert.equal(cap.report(), 'Native coverage historical, completed ranges 1\nTarget 1 stock stock#1=bounded');

  // Verify coverageCLI handles closed/broken stderr on SIGTERM without crashing.
  const watchPath = join(dir, 'watch.json');
  writeFileSync(watchPath, JSON.stringify([key]), 'utf8');
  const covUrl = new URL('../lib/native-coverage.js', import.meta.url).href;
  const epRes = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import { coverageCLI } from ${JSON.stringify(covUrl)}; coverageCLI(${JSON.stringify(watchPath)}); process.emit('SIGTERM');`],
    { encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 },
  );
  assert.equal(epRes.status, 0);
});
