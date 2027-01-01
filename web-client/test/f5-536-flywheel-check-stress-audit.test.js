import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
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
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';
const VALID_ORIGIN_URL = 'https://example.invalid/upstream.git';

function makeTempDir(t, prefix = 'f5-536-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...extra };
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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

async function waitForPidFile(filePath, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const n = Number(readFileSync(filePath, 'utf8').trim());
      if (Number.isInteger(n) && n > 0) return n;
    } catch {}
    await wait(25);
  }
  throw Error(`Timed out waiting for PID file: ${filePath}`);
}

function initGitRepo(dir, env) {
  mkdirSync(dir, { recursive: true });
  const git = (...args) => {
    const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(dir, 'seed.txt'), 'seed\n', 'utf8');
  git('add', 'seed.txt');
  git('commit', '-q', '-m', 'seed');
  git('remote', 'add', 'origin', VALID_ORIGIN_URL);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', VALID_FORK_URL);
  git('update-ref', 'refs/remotes/fork/main', 'HEAD');
  git('update-ref', 'refs/remotes/fork/work-branch', 'HEAD');
  return git;
}

function makeShipHarness(t) {
  const root = makeTempDir(t, 'f5-536-ship-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(realGit, 'git must be available');

  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const evalMarker = join(root, 'eval-ran');
  const netMarker = join(root, 'net-ran');
  const shimPath = join(binDir, 'git');
  writeFileSync(
    shimPath,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === 'fetch' || args[0] === 'push') {
  appendFileSync(${JSON.stringify(netMarker)}, args.join(' ') + '\\n');
  process.exit(0);
}
const r = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );

  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  writeFileSync(join(repo, 'tools', 'flywheel-ship.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-ship.mjs')));
  writeFileSync(
    join(repo, 'tools', 'flywheel-eval.mjs'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(evalMarker)}, '1'); console.log('stub eval ok');\n`,
  );

  const baseEnv = cleanGitEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  });
  const git = initGitRepo(repo, baseEnv);
  git('add', 'tools');
  git('commit', '-q', '-m', 'add harness tools');
  git('update-ref', 'refs/remotes/fork/main', 'HEAD');
  git('update-ref', 'refs/remotes/fork/work-branch', 'HEAD');
  const env = { ...baseEnv, PATH: `${binDir}:${process.env.PATH || ''}` };
  const runShip = (args = []) =>
    spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
  return { root, repo, git, runShip, evalMarker, netMarker };
}

test('flywheel-remotes rejects symlinked and dangling .git/remotes and .git/branches entries', t => {
  const root = makeTempDir(t, 'f5-536-rem-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const emptyDir = join(root, 'empty-dir');
  mkdirSync(emptyDir);
  const dummyFile = join(root, 'dummy-file');
  writeFileSync(dummyFile, 'legacy\n', 'utf8');
  const env = cleanGitEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyCfg });
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSys = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = emptyCfg;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  t.after(() => {
    if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    if (prevNoSys === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSys;
  });

  // Baseline clean repo passes.
  const baseRepo = join(root, 'base');
  initGitRepo(baseRepo, env);
  assert.equal(runGateRemotes(baseRepo).ok, true);

  for (const legacyDir of ['branches', 'remotes']) {
    const cases = [
      ['symlink-to-empty-dir', p => symlinkSync(emptyDir, p)],
      ['dangling-symlink', p => symlinkSync(join(root, `missing-${legacyDir}`), p)],
      ['symlink-to-file', p => symlinkSync(dummyFile, p)],
      ['regular-file', p => writeFileSync(p, 'x\n', 'utf8')],
      ['populated-dir', p => { mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'evil'), 'https://example.invalid/\n', 'utf8'); }],
    ];
    for (const [label, setup] of cases) {
      const repo = join(root, `${legacyDir}-${label}`);
      initGitRepo(repo, env);
      const target = join(repo, '.git', legacyDir);
      rmSync(target, { recursive: true, force: true });
      setup(target);
      const res = runGateRemotes(repo);
      assert.equal(res.ok, false, `expected ${legacyDir}/${label} to be rejected`);
      assert.ok(res.targets.includes('invalid'), `expected invalid target for ${legacyDir}/${label}`);
    }
  }
});

test('flywheel-ship blocks legacy dirs, symlinks, extra remotes, pushDefault, and branch pushRemote before commit/fetch/eval/push', t => {
  const scenarios = [
    ['populated .git/branches', h => {
      const p = join(h.repo, '.git', 'branches');
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, 'evil'), 'https://example.invalid/\n', 'utf8');
    }],
    ['symlinked empty .git/branches', h => {
      const empty = join(h.root, 'empty-branches');
      mkdirSync(empty, { recursive: true });
      const p = join(h.repo, '.git', 'branches');
      rmSync(p, { recursive: true, force: true });
      symlinkSync(empty, p);
    }],
    ['dangling symlink .git/remotes', h => {
      const p = join(h.repo, '.git', 'remotes');
      rmSync(p, { recursive: true, force: true });
      symlinkSync(join(h.root, 'nonexistent-remotes'), p);
    }],
    ['remote.pushDefault to unapproved remote', h => {
      h.git('config', 'remote.pushDefault', 'evil');
    }],
    ['branch.main.pushRemote to raw URL', h => {
      h.git('config', 'branch.main.pushRemote', 'https://example.invalid/evil.git');
    }],
    ['extra remote with unapproved push URL', h => {
      h.git('remote', 'add', 'evil', 'https://example.invalid/evil.git');
    }],
  ];

  for (const [label, mutate] of scenarios) {
    const h = makeShipHarness(t);
    mutate(h);
    const beforeHead = h.git('rev-parse', 'HEAD');
    writeFileSync(join(h.repo, 'change.txt'), 'staged\n', 'utf8');
    h.git('add', 'change.txt');
    const res = h.runShip(['-m', 'should-abort']);
    assert.notEqual(res.status, 0, `${label}: expected non-zero exit`);
    assert.match(res.stderr, /ABORT:/, `${label}: expected ABORT error`);
    assert.equal(h.git('rev-parse', 'HEAD'), beforeHead, `${label}: must not commit`);
    assert.equal(existsSync(h.netMarker), false, `${label}: must not fetch or push`);
    assert.equal(existsSync(h.evalMarker), false, `${label}: must not run eval`);
  }

  // Healthy repo still ships normally.
  const ok = makeShipHarness(t);
  writeFileSync(join(ok.repo, 'change.txt'), 'ok\n', 'utf8');
  ok.git('add', 'change.txt');
  const okRes = ok.runShip(['-m', 'ship-ok']);
  assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
  assert.match(okRes.stdout, /flywheel:ship: PUSHED /);
  assert.equal(existsSync(ok.evalMarker), true);
  assert.equal(existsSync(ok.netMarker), true);
});

test('flywheel-eval source uses persistent signal forwarding with SIGKILL escalation and O_NOFOLLOW history append', () => {
  const src = readFileSync(join(repoRoot, 'tools', 'flywheel-eval.mjs'), 'utf8');
  assert.match(src, /process\.on\('SIGINT', onSignal\)/);
  assert.match(src, /process\.on\('SIGTERM', onSignal\)/);
  assert.match(src, /sigCount >= 2 \? 'SIGKILL' : sig/);
  assert.match(src, /detached: process\.platform !== 'win32'/);
  assert.match(src, /process\.kill\(-child\.pid, sig\)/);
  assert.match(src, /constants\.O_NOFOLLOW/);
  assert.match(src, /constants\.O_NONBLOCK/);
  assert.match(src, /appendRegularFileUtf8\(historyPath,/);
});

test('flywheel-eval rejects symlinked history.jsonl created at write path and cleans up on double signal', async t => {
  const root = makeTempDir(t, 'f5-536-eval-');
  const fakeRepo = join(root, 'repo');
  mkdirSync(join(fakeRepo, 'tools'), { recursive: true });
  mkdirSync(join(fakeRepo, 'test'), { recursive: true });
  writeFileSync(join(fakeRepo, 'tools', 'flywheel-eval.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-eval.mjs')));
  writeFileSync(join(fakeRepo, 'tools', 'flywheel-remotes.mjs'), readFileSync(join(repoRoot, 'tools', 'flywheel-remotes.mjs')));
  writeFileSync(join(fakeRepo, 'server.js'), readFileSync(join(repoRoot, 'server.js')));
  writeFileSync(join(fakeRepo, 'package.json'), readFileSync(join(repoRoot, 'package.json')));
  symlinkSync(join(repoRoot, 'lib'), join(fakeRepo, 'lib'));
  symlinkSync(join(repoRoot, 'public'), join(fakeRepo, 'public'));

  const pidFile = join(root, 'runner.pid');
  writeFileSync(
    join(fakeRepo, 'test', 'slow.test.js'),
    `import test from 'node:test';
import { writeFileSync } from 'node:fs';
test('ignores signals', async () => {
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => {});
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  await new Promise(() => {});
});
`,
    'utf8',
  );

  // Double-SIGINT escalates to SIGKILL without killing flywheel-eval abruptly.
  const reportDir = join(root, 'reports');
  mkdirSync(reportDir, { recursive: true });
  const reportPath = join(reportDir, 'latest.json');
  const proc = spawn(process.execPath, [join(fakeRepo, 'tools', 'flywheel-eval.mjs'), '--report', reportPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childPid = 0;
  t.after(() => {
    if (childPid > 0 && isPidAlive(childPid)) try { process.kill(childPid, 'SIGKILL'); } catch {}
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  });
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('flywheel-eval timed out on double SIGINT')), 6000);
    proc.once('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
  });
  childPid = await waitForPidFile(pidFile);
  proc.kill('SIGINT');
  await wait(120);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGINT');
  const result = await exited;
  assert.equal(result.sig, null, 'parent must handle double SIGINT instead of dying by signal');
  assert.equal(result.code, 130);
  assert.equal(existsSync(reportPath), false, 'interrupted eval must not overwrite report');
  assert.equal(isPidAlive(childPid), false, 'test runner child must not be orphaned');

  // Symlinked history.jsonl is rejected before writing.
  const symDir = join(root, 'sym-reports');
  mkdirSync(symDir, { recursive: true });
  const victim = join(root, 'victim.txt');
  writeFileSync(victim, 'untouched\n', 'utf8');
  symlinkSync(victim, join(symDir, 'history.jsonl'));
  assert.equal(lstatSync(join(symDir, 'history.jsonl')).isSymbolicLink(), true);
  const symRes = spawnSync(
    process.execPath,
    [join(fakeRepo, 'tools', 'flywheel-eval.mjs'), '--report', join(symDir, 'latest.json')],
    { encoding: 'utf8' },
  );
  assert.notEqual(symRes.status, 0);
  assert.match(symRes.stderr, /history\.jsonl path is not a regular file/);
  assert.equal(readFileSync(victim, 'utf8'), 'untouched\n');
});

for (const [script, prefix] of [
  ['check-native-viewport.mjs', 'native-viewport-'],
]) {
  for (const [sig1, sig2, expectedCode] of [
    ['SIGINT', 'SIGINT', 130],
    ['SIGTERM', 'SIGTERM', 143],
    ['SIGINT', 'SIGTERM', 130],
  ]) {
    test(`${script} cleans child and tmpdir on ${sig1}+${sig2} without parent signal death`, async t => {
      const tmp = makeTempDir(t, `f5-536-${prefix}`);
      const stubs = makeTempDir(t, 'f5-536-stub-');
      const pidFile = join(stubs, 'child.pid');
      const stub = join(stubs, 'ignore-signals.mjs');
      writeFileSync(
        stub,
        `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
setInterval(() => {}, 1000);
`,
        { mode: 0o755 },
      );

      const proc = spawn(process.execPath, [join(repoRoot, 'tools', script), '--chromium', stub], {
        env: { ...process.env, TMPDIR: tmp },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let childPid = 0;
      t.after(() => {
        if (childPid > 0 && isPidAlive(childPid)) try { process.kill(childPid, 'SIGKILL'); } catch {}
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      });

      const exited = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`${script} timed out on ${sig1}+${sig2}`)), 6000);
        proc.once('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
      });

      childPid = await waitForPidFile(pidFile);
      const t0 = Date.now();
      proc.kill(sig1);
      await wait(120);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill(sig2);
      const result = await exited;
      const elapsed = Date.now() - t0;

      assert.equal(result.sig, null, `${script} died by signal on ${sig1}+${sig2}`);
      assert.equal(result.code, expectedCode, `${script} should preserve first signal exit code`);
      assert.ok(elapsed < 1800, `${script} should escalate to SIGKILL immediately on 2nd signal (took ${elapsed}ms)`);
      assert.equal(isPidAlive(childPid), false, `${script} leaked child PID ${childPid}`);
      assert.deepEqual(readdirSync(tmp), [], `${script} leaked tmpdir`);
    });
  }
}

test('check-native-viewport preserves process.once registration contract while re-arming and guarding cleanup', () => {
  const viewportSrc = readFileSync(join(repoRoot, 'tools', 'check-native-viewport.mjs'), 'utf8');
  assert.match(viewportSrc, /for \(const signal of \['SIGINT', 'SIGTERM'\]\) process\.once\(signal, onSignal\);/);
  assert.match(viewportSrc, /process\.once\(signal, onSignal\);\n\s*const first = !exitSignal;/);
  for (const src of [viewportSrc]) {
    assert.match(src, /once\(browser, 'exit'\)\.catch\(\(\) => \{\}\)/);
    assert.match(src, /finally \{\s*server\.closeAllConnections\(\);/);
  }
});
