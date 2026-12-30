import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkOriginRemote, runDoctor } from '../tools/flywheel-doctor.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';
const VALID_ORIGIN_URL = 'https://example.invalid/upstream.git';
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function cleanGitEnv(extra = {}) {
  const env = { ...CPU_ENV, ...extra };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
  ]) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  return env;
}

function makeTempDir(t, prefix = 'f5-561-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function createDoctorRepo(t, { withOrigin = true, withFork = true, commit = true, branch = 'work-branch' } = {}) {
  const root = makeTempDir(t, 'f5-561-doc-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const repo = join(root, 'repo');
  const env = cleanGitEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  });
  const git = (...args) => {
    const res = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };

  writeRel(repo, 'lib/native-app.js', "const OWN = new Map([['native-boot.mjs', ['native/boot.mjs', 'text/javascript']]]);\nexport { OWN };\n");
  writeRel(repo, 'public/native/boot.mjs', 'export function boot() { return true; }\n');
  writeRel(repo, 'public/native/native.css', '#stage { height: 100vh; }\n');
  writeRel(repo, 'tools/helper.mjs', 'export const ok = true;\n');

  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');
  if (commit) {
    git('add', '-A');
    git('commit', '-q', '-m', 'seed');
  }
  if (withOrigin) {
    git('remote', 'add', 'origin', VALID_ORIGIN_URL);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
  }
  if (withFork) {
    git('remote', 'add', 'fork', VALID_FORK_URL);
  }
  return { root, repo, env, git };
}

function assertDoctorSchema(report) {
  assert.deepEqual(Object.keys(report), ['ok', 'durationMs', 'passCount', 'totalCount', 'checks']);
  assert.deepEqual(Object.keys(report.checks), [
    'node', 'origin', 'fork', 'ownFiles', 'forbiddenTokens', 'trackedFiles', 'syntax',
  ]);
  assert.deepEqual(Object.keys(report.checks.origin), ['ok', 'state', 'detail']);
}

test('flywheel-doctor rejects unapproved extra remotes, push refs, and legacy dirs while origin=no_push within 7-key schema', async t => {
  const token = 'SYN_DOC_TOK_771122';
  const cases = [
    ['extra remote with unapproved URL', fx => fx.git('remote', 'add', 'evil', `https://user:${token}@example.invalid/evil.git`)],
    ['extra remote with multiple push URLs', fx => {
      fx.git('remote', 'add', 'mirror', 'no_push');
      fx.git('remote', 'set-url', '--add', '--push', 'mirror', `https://example.invalid/${token}.git`);
    }],
    ['remote.pushDefault to unknown remote', fx => fx.git('config', 'remote.pushDefault', 'evil')],
    ['remote.pushDefault to raw credentialed URL', fx => fx.git('config', 'remote.pushDefault', `https://user:${token}@example.invalid/evil.git`)],
    ['branch.work-branch.pushRemote to evil', fx => fx.git('config', 'branch.work-branch.pushRemote', 'evil')],
    ['branch.work-branch.remote to evil', fx => fx.git('config', 'branch.work-branch.remote', `https://user:${token}@example.invalid/evil.git`)],
    ['populated .git/branches', fx => {
      mkdirSync(join(fx.repo, '.git', 'branches'), { recursive: true });
      writeFileSync(join(fx.repo, '.git', 'branches', 'evil'), `https://user:${token}@example.invalid/e.git\n`, 'utf8');
    }],
    ['populated .git/remotes', fx => {
      mkdirSync(join(fx.repo, '.git', 'remotes'), { recursive: true });
      writeFileSync(join(fx.repo, '.git', 'remotes', 'evil'), `URL: https://user:${token}@example.invalid/e.git\n`, 'utf8');
    }],
    ['symlinked empty .git/branches', fx => {
      const emptyDir = join(fx.root, 'empty-branches');
      mkdirSync(emptyDir, { recursive: true });
      const p = join(fx.repo, '.git', 'branches');
      rmSync(p, { recursive: true, force: true });
      symlinkSync(emptyDir, p);
    }],
    ['dangling symlink .git/remotes', fx => {
      const p = join(fx.repo, '.git', 'remotes');
      rmSync(p, { recursive: true, force: true });
      symlinkSync(join(fx.root, 'nonexistent-remotes'), p);
    }],
    ['regular file .git/branches', fx => {
      const p = join(fx.repo, '.git', 'branches');
      rmSync(p, { recursive: true, force: true });
      writeFileSync(p, 'legacy\n', 'utf8');
    }],
  ];

  for (const [label, mutate] of cases) {
    const fx = createDoctorRepo(t);
    mutate(fx);
    const direct = checkOriginRemote(fx.repo);
    assert.equal(direct.ok, false, `${label}: checkOriginRemote must fail`);
    assert.equal(direct.state, 'other', `${label}: state should remain 'other'`);
    assert.deepEqual(Object.keys(direct), ['ok', 'state', 'detail']);
    assert.equal(JSON.stringify(direct).includes(token), false, `${label}: must not leak token`);

    const report = await runDoctor(fx.repo);
    assertDoctorSchema(report);
    assert.equal(report.ok, false, `${label}: runDoctor must fail`);
    assert.equal(report.checks.origin.ok, false, `${label}: checks.origin must fail`);
    assert.equal(report.passCount, 6, `${label}: only origin check should fail`);
    assert.equal(report.totalCount, 7, `${label}: totalCount must stay 7`);
    assert.equal(JSON.stringify(report).includes(token), false, `${label}: report must not leak token`);
  }

  // Absent origin with symlinked .git/branches also fails closed.
  const absent = createDoctorRepo(t, { withOrigin: false });
  const emptyDir = join(absent.root, 'empty-b');
  mkdirSync(emptyDir, { recursive: true });
  rmSync(join(absent.repo, '.git', 'branches'), { recursive: true, force: true });
  symlinkSync(emptyDir, join(absent.repo, '.git', 'branches'));
  assert.equal(checkOriginRemote(absent.repo).ok, false);
  assert.equal(checkOriginRemote(absent.repo).state, 'missing');

  // Approved extra remote (no_push or valid fork URL) still passes 7/7.
  const okExtra = createDoctorRepo(t);
  okExtra.git('remote', 'add', 'mirror', 'no_push');
  okExtra.git('remote', 'add', 'fork2', VALID_FORK_URL);
  const okReport = await runDoctor(okExtra.repo);
  assertDoctorSchema(okReport);
  assert.equal(okReport.ok, true);
  assert.equal(okReport.passCount, 7);

  // Missing fork with origin=no_push keeps origin passing and fork failing.
  const noFork = createDoctorRepo(t, { withFork: false });
  const nfReport = await runDoctor(noFork.repo);
  assertDoctorSchema(nfReport);
  assert.equal(nfReport.checks.origin.ok, true);
  assert.equal(nfReport.checks.fork.ok, false);
  assert.equal(nfReport.passCount, 6);

  // Unborn repo and detached HEAD keep origin=ok.
  const unborn = createDoctorRepo(t, { commit: false });
  assert.equal(checkOriginRemote(unborn.repo).ok, true);

  const detached = createDoctorRepo(t);
  detached.git('checkout', '-q', '--detach', 'HEAD');
  const dReport = await runDoctor(detached.repo);
  assertDoctorSchema(dReport);
  assert.equal(dReport.ok, true);
  assert.equal(dReport.passCount, 7);
});

test('flywheel-eval runGateNativeProbe cleans up swg-flywheel tmpdir on SIGINT/SIGTERM/double-signal without writing reports', async t => {
  const src = readFileSync(join(repoRoot, 'tools', 'flywheel-eval.mjs'), 'utf8');
  assert.match(src, /async function runGateNativeProbe\(\)[\s\S]*process\.on\('SIGINT', onSignal\)/);
  assert.match(src, /async function runGateNativeProbe\(\)[\s\S]*process\.on\('SIGTERM', onSignal\)/);
  assert.match(src, /async function runGateNativeProbe\(\)[\s\S]*process\.off\('SIGINT', onSignal\)/);
  assert.match(src, /async function runGateNativeProbe\(\)[\s\S]*process\.off\('SIGTERM', onSignal\)/);

  for (const [sig1, sig2, expectedCode] of [
    ['SIGINT', null, 130],
    ['SIGTERM', null, 143],
    ['SIGINT', 'SIGTERM', 130],
  ]) {
    const root = makeTempDir(t, 'f5-561-probe-');
    const evalTmp = join(root, 'tmp');
    const fakeRepo = join(root, 'repo');
    const reportPath = join(root, 'out', 'latest.json');
    const historyPath = join(root, 'out', 'history.jsonl');
    mkdirSync(evalTmp, { recursive: true });
    mkdirSync(join(fakeRepo, 'tools'), { recursive: true });
    mkdirSync(join(fakeRepo, 'test'), { recursive: true });
    mkdirSync(join(root, 'out'), { recursive: true });

    // Inject a brief pause right after gateway listens so the test reliably signals inside runGateNativeProbe().
    const evalSrc = readFileSync(join(repoRoot, 'tools', 'flywheel-eval.mjs'), 'utf8').replace(
      'const port = addr.port;',
      'const port = addr.port;\n    await new Promise(r => setTimeout(r, 1500));',
    );
    assert.notEqual(evalSrc, src, 'expected probe instrumentation point to exist');
    writeFileSync(join(fakeRepo, 'tools', 'flywheel-eval.mjs'), evalSrc, 'utf8');
    writeFileSync(join(fakeRepo, 'tools', 'flywheel-remotes.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-remotes.mjs')));
    for (const f of ['package.json', 'server.js', 'lib', 'public']) {
      symlinkSync(join(repoRoot, f), join(fakeRepo, f));
    }
    writeFileSync(join(fakeRepo, 'test', 'ok.test.js'), "import test from 'node:test'; test('ok', () => {});\n", 'utf8');

    const proc = spawn(process.execPath, [join(fakeRepo, 'tools', 'flywheel-eval.mjs'), '--report', reportPath], {
      env: { ...CPU_ENV, TMPDIR: evalTmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    });
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`flywheel-eval timed out on ${sig1}/${sig2}`)), 6000);
      proc.once('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    });

    const deadline = Date.now() + 4000;
    let sawProbeDir = false;
    while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
      if (readdirSync(evalTmp).some(n => n.startsWith('swg-flywheel-'))) {
        sawProbeDir = true;
        break;
      }
      await new Promise(r => setTimeout(r, 15));
    }
    assert.equal(sawProbeDir, true, `${sig1}/${sig2}: expected swg-flywheel-* tmpdir to be created`);

    proc.kill(sig1);
    if (sig2) {
      await new Promise(r => setTimeout(r, 25));
      if (proc.exitCode === null && proc.signalCode === null) proc.kill(sig2);
    }
    const result = await exited;
    assert.equal(result.sig, null, `${sig1}/${sig2}: parent must exit via handler, not default signal`);
    assert.equal(result.code, expectedCode, `${sig1}/${sig2}: unexpected exit code`);
    assert.deepEqual(readdirSync(evalTmp), [], `${sig1}/${sig2}: leaked swg-flywheel-* tmpdir`);
    assert.equal(existsSync(reportPath), false, `${sig1}/${sig2}: must not write latest.json`);
    assert.equal(existsSync(historyPath), false, `${sig1}/${sig2}: must not write history.jsonl`);
  }
});

function makeShipHarness(t, shimBody = '') {
  const root = makeTempDir(t, 'f5-561-ship-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const shimPath = join(binDir, 'git');
  writeFileSync(
    shimPath,
    `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
${shimBody}
if (args[0] === 'fetch' || args[0] === 'push') {
  process.exit(0);
}
const r = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );
  chmodSync(shimPath, 0o755);

  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  writeFileSync(join(repo, 'tools', 'flywheel-ship.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-ship.mjs')));
  writeFileSync(join(repo, 'tools', 'flywheel-eval.mjs'), "console.log('stub eval ok');\n");
  const baseEnv = cleanGitEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  });
  const git = (...args) => {
    const res = spawnSync(realGit, ['-C', repo, ...args], { encoding: 'utf8', env: baseEnv });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(repo, 'seed.txt'), 'seed\n', 'utf8');
  git('add', 'seed.txt', 'tools');
  git('commit', '-q', '-m', 'seed');
  git('remote', 'add', 'origin', VALID_ORIGIN_URL);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', VALID_FORK_URL);
  git('update-ref', 'refs/remotes/fork/main', 'HEAD');
  git('update-ref', 'refs/remotes/fork/work-branch', 'HEAD');

  const env = { ...baseEnv, PATH: `${binDir}:${process.env.PATH || ''}` };
  const runShip = args =>
    spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
  return { root, repo, git, runShip };
}

test('flywheel-ship supports --message=<msg>, rejects empty/whitespace messages, and redacts secret URLs from git errors', t => {
  // 1. Empty and whitespace-only messages abort before commit.
  const emptyFx = makeShipHarness(t);
  writeFileSync(join(emptyFx.repo, 'change.txt'), 'x\n', 'utf8');
  emptyFx.git('add', 'change.txt');
  const seedHead = emptyFx.git('rev-parse', 'HEAD');
  for (const argv of [['-m', ''], ['--message', ''], ['--message='], ['-m', '   '], ['--message=   ']]) {
    const res = emptyFx.runShip(argv);
    assert.notEqual(res.status, 0, `expected refusal for ${JSON.stringify(argv)}`);
    assert.match(res.stderr, /Working tree is dirty; pass -m "<message>" to commit or clean first\./);
    assert.equal(emptyFx.git('rev-parse', 'HEAD'), seedHead);
  }

  // 2. --message=<msg> commits staged change and preserves embedded '='.
  const eq1 = makeShipHarness(t);
  writeFileSync(join(eq1.repo, 'eq.txt'), '1\n', 'utf8');
  eq1.git('add', 'eq.txt');
  const rEq1 = eq1.runShip(['--message=feat: k=v=1']);
  assert.equal(rEq1.status, 0, rEq1.stderr || rEq1.stdout);
  assert.equal(eq1.git('log', '-1', '--format=%s'), 'feat: k=v=1');

  // 3. --message=<msg> wins over -m in both orders.
  for (const argv of [
    ['-m', 'short-loses', '--message=inline-wins'],
    ['--message=inline-wins', '-m', 'short-loses'],
  ]) {
    const fx = makeShipHarness(t);
    writeFileSync(join(fx.repo, 'ord.txt'), '1\n', 'utf8');
    fx.git('add', 'ord.txt');
    const res = fx.runShip(argv);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(fx.git('log', '-1', '--format=%s'), 'inline-wins');
  }

  // 4. Secret URLs in git fetch, push, and rebase errors are redacted.
  const secrets = ['SYN_SHIP_PW_111', 'SYN_SHIP_AT_PASS', 'SYN_SHIP_QTOK_222', 'SYN_SHIP_BEARER_333'];
  const scenarios = [
    ['fetch error', `
if (args[0] === 'fetch') {
  process.stderr.write("fatal: unable to access 'https://oauth2:SYN_SHIP_PW_111@example.com/Archive-Team/sample-project.git/?token=SYN_SHIP_QTOK_222': 403\\n");
  process.exit(128);
}`],
    ['push main error with @ in password and Authorization header', `
if (args[0] === 'push' && String(args[2]).endsWith(':refs/heads/main')) {
  process.stderr.write("fatal: unable to access 'https://user:SYN_SHIP_AT_PASS@secret@example.com/Archive-Team/sample-project.git/'\\nAuthorization: Bearer SYN_SHIP_BEARER_333\\n");
  process.exit(128);
}`],
 ];

  for (const [label, body] of scenarios) {
    const fx = makeShipHarness(t, body);
    const res = fx.runShip([]);
    assert.notEqual(res.status, 0, `${label}: expected failure`);
    assert.match(res.stderr, /\[REDACTED\]/, `${label}: expected redaction marker`);
    for (const s of secrets) {
      assert.equal(res.stderr.includes(s), false, `${label}: leaked secret ${s}`);
    }
  }
});

test('native-bench cleans up swg-native-bench tmpdir on SIGINT, SIGTERM, and double-signal', async t => {
  for (const [sig1, sig2, expectedCode] of [
    ['SIGINT', null, 130],
    ['SIGTERM', null, 143],
    ['SIGINT', 'SIGTERM', 130],
  ]) {
    const tmp = makeTempDir(t, 'f5-561-bench-');
    const proc = spawn(
      process.execPath,
      [join(repoRoot, 'tools', 'native-bench.mjs'), '--iterations', '5000', '--warmup', '500'],
      { env: { ...CPU_ENV, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    t.after(() => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    });
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`native-bench timed out on ${sig1}/${sig2}`)), 6000);
      proc.once('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    });

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
      if (readdirSync(tmp).some(n => n.startsWith('swg-native-bench-'))) break;
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(readdirSync(tmp).some(n => n.startsWith('swg-native-bench-')), true, `${sig1}/${sig2}: expected fixture dir`);

    proc.kill(sig1);
    if (sig2) {
      await new Promise(r => setTimeout(r, 20));
      if (proc.exitCode === null && proc.signalCode === null) proc.kill(sig2);
    }
    const result = await exited;
    assert.equal(result.sig, null, `${sig1}/${sig2}: parent died by signal`);
    assert.equal(result.code, expectedCode, `${sig1}/${sig2}: unexpected exit code`);
    assert.deepEqual(readdirSync(tmp), [], `${sig1}/${sig2}: leaked swg-native-bench-* tmpdir`);
  }
});

test('native-diag refuses credentialed and query-secret --url values without leaking secrets', () => {
  const cases = [
    ['http://user:SYN_DIAG_PASS@example.invalid:8787', 'SYN_DIAG_PASS'],
    ['https://SYN_DIAG_TOK@example.invalid:8787', 'SYN_DIAG_TOK'],
    ['http://127.0.0.1:8787/?token=SYN_DIAG_QTOK', 'SYN_DIAG_QTOK'],
  ];
  for (const [url, secret] of cases) {
    const res = spawnSync(
      process.execPath,
      [join(repoRoot, 'tools', 'native-diag.mjs'), '--url', url],
      { encoding: 'utf8', env: CPU_ENV },
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /Refusing non-loopback/);
    assert.equal(res.stderr.includes(secret), false, `leaked secret for ${url}`);
    assert.match(res.stderr, /\[REDACTED\]/);
  }
});
