import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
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
import {
  checkForkRemote,
  checkOriginRemote,
  checkOwnFiles,
  runDoctor,
} from '../tools/flywheel-doctor.mjs';
import * as flywheelRemotes from '../tools/flywheel-remotes.mjs';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';
import {
  checkOriginGuard,
  formatDuration,
  parseHistory,
} from '../tools/flywheel-summary.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const VALID_FORK_HTTPS = 'https://git.invalid/Archive-Team/sample-project.git';
const VALID_ORIGIN_HTTPS = 'https://git.invalid/Central/sample-project.git';

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  return res.stdout.trim();
})();

function makeTmp(t, prefix = 'w10-cli-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initRepo(t, { forkUrl = VALID_FORK_HTTPS, originUrl = VALID_ORIGIN_HTTPS, branch = 'main' } = {}) {
  const base = makeTmp(t, 'w10-repo-');
  const root = join(base, 'repo');
  const emptyCfg = join(base, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  mkdirSync(root, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    CUDA_VISIBLE_DEVICES: '',
    HIP_VISIBLE_DEVICES: '',
    LIBGL_ALWAYS_SOFTWARE: '1',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
  };
  const git = (...args) =>
    execFileSync(REAL_GIT, ['-C', root, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(root, 'README.md'), 'seed\n', 'utf8');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'seed');
  if (originUrl) {
    git('remote', 'add', 'origin', originUrl);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
  }
  if (forkUrl) {
    git('remote', 'add', 'fork', forkUrl);
  }
  return { base, root, emptyCfg, env, git };
}

function makeFakeGitBin(t, body) {
  const binDir = makeTmp(t, 'w10-gitbin-');
  const shim = join(binDir, 'git');
  writeFileSync(
    shim,
    `#!${process.execPath}
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const realGit = ${JSON.stringify(REAL_GIT)};
${body}
const res = spawnSync(realGit, args, { stdio: 'inherit', env: process.env });
process.exit(res.status ?? 1);
`,
    'utf8',
  );
  chmodSync(shim, 0o755);
  return binDir;
}

// ===========================================================================
// 1. tools/flywheel-doctor.mjs
// ===========================================================================

test('W10 flywheel-doctor: preserves locked invariants and strips all 17 git/loader env vars + NODE_OPTIONS', () => {
  const src = readFileSync(join(repoRoot, 'tools', 'flywheel-doctor.mjs'), 'utf8');
  assert.equal((src.match(/constants\.O_NOFOLLOW/g) ?? []).length, 2, 'O_NOFOLLOW count must stay exactly 2');

  for (const key of [
    'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE',
    'GIT_EXEC_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE', 'GIT_TEMPLATE_DIR',
    'GIT_PAGER', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
    'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND',
    'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS',
  ]) {
    assert.ok(src.includes(`'${key}'`), `flywheel-doctor.mjs missing env deletion for ${key}`);
  }
  assert.match(src, /timeout:\s*15_000/, 'gitRun must set timeout: 15_000');
});

test('a nested Web Client cannot publish the parent repository', t => {
  const { root, env } = initRepo(t);
  const tools = join(root, 'web-client', 'tools');
  mkdirSync(tools, { recursive: true });
  const script = join(tools, 'flywheel-ship.mjs');
  copyFileSync(join(repoRoot, 'tools', 'flywheel-ship.mjs'), script);
  const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Publishing from a nested Web Client directory is disabled/);
});

test('W10 flywheel-doctor: allows ..foo.js inside public/ and fails closed if git branch --show-current fails', async t => {
  // ..foo.js is a legitimate relative filename inside public/, not traversal.
  const fx = makeTmp(t, 'w10-dotdot-');
  mkdirSync(join(fx, 'lib'), { recursive: true });
  mkdirSync(join(fx, 'public'), { recursive: true });
  writeFileSync(
    join(fx, 'lib', 'native-app.js'),
    "const OWN = new Map([['..foo.js', ['..foo.js', 'text/javascript']]]);\n",
    'utf8',
  );
  writeFileSync(join(fx, 'public', '..foo.js'), 'export const ok = true;\n', 'utf8');
  const ownRes = checkOwnFiles(fx);
  assert.equal(ownRes.ok, true, JSON.stringify(ownRes));
  assert.equal(ownRes.present, 1);

  // Actual parent escape must still be rejected.
  writeFileSync(
    join(fx, 'lib', 'native-app.js'),
    "const OWN = new Map([['esc', ['../escape.js', 'text/javascript']]]);\n",
    'utf8',
  );
  assert.equal(checkOwnFiles(fx).ok, false);

  // Non-zero exit from `git branch --show-current` must fail closed.
  const repo = initRepo(t);
  const binDir = makeFakeGitBin(t, `
if (args.includes('branch') && args.includes('--show-current')) {
  process.stderr.write('simulated branch failure\\n');
  process.exit(128);
}
`);
  const r = spawnSync(
    process.execPath,
    ['-e', `import { checkOriginRemote } from ${JSON.stringify(join(repoRoot, 'tools', 'flywheel-doctor.mjs'))}; console.log(JSON.stringify(checkOriginRemote(${JSON.stringify(repo.root)})));`],
    { encoding: 'utf8', env: { ...repo.env, PATH: `${binDir}:${process.env.PATH}` } },
  );
  assert.equal(r.status, 0, r.stderr);
  const originRes = JSON.parse(r.stdout.trim());
  assert.deepEqual(Object.keys(originRes), ['ok', 'state', 'detail']);
  assert.equal(originRes.ok, false);
  assert.match(originRes.detail, /unable to determine current branch/);

  // Symlinked invocation triggers isMain cleanly and preserves the report schema.
  const linkDir = makeTmp(t, 'w10-doclink-');
  const docLink = join(linkDir, 'doctor-link.mjs');
  symlinkSync(join(repoRoot, 'tools', 'flywheel-doctor.mjs'), docLink);
  const linkRes = spawnSync(process.execPath, [docLink, '--json', '--root', repoRoot], {
    encoding: 'utf8',
    env: repo.env,
  });
  // Only standalone checkouts have remote checks. Archives also lack Git metadata.
  const prefix = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--show-prefix'], {
    env: repo.env, encoding: 'utf8',
  });
  const nested = prefix.status === 0 && Boolean(prefix.stdout.trim());
  const cannotPass = [
    ...(nested || checkOriginRemote(repoRoot).ok ? [] : ['origin']),
    ...(nested || checkForkRemote(repoRoot).ok ? [] : ['fork']),
    ...(prefix.status === 0 ? [] : ['trackedFiles']),
  ];
  assert.equal(linkRes.status, cannotPass.length ? 1 : 0, linkRes.stderr || linkRes.stdout);
  const report = JSON.parse(linkRes.stdout);
  assert.deepEqual(Object.keys(report), ['ok', 'durationMs', 'passCount', 'totalCount', 'checks']);
  const remotes = nested ? [] : ['origin', 'fork'];
  assert.deepEqual(Object.keys(report.checks), ['node', ...remotes, 'ownFiles', 'forbiddenTokens', 'trackedFiles', 'syntax']);
  for (const key of remotes) assert.deepEqual(Object.keys(report.checks[key]), ['ok', 'state', 'detail']);
  assert.deepEqual(Object.keys(report.checks).filter(name => !report.checks[name].ok), cannotPass);
  assert.equal(report.ok, cannotPass.length === 0);
});

// ===========================================================================
// 2. tools/flywheel-ship.mjs
// ===========================================================================

function makeShipFixture(t, extraGitBody = '') {
  const fx = initRepo(t, { branch: 'work-branch' });
  mkdirSync(join(fx.root, 'tools'), { recursive: true });
  copyFileSync(join(repoRoot, 'tools', 'flywheel-ship.mjs'), join(fx.root, 'tools', 'flywheel-ship.mjs'));
  writeFileSync(join(fx.root, 'tools', 'flywheel-eval.mjs'), 'console.log("PASS");\n', 'utf8');
  fx.git('add', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs');
  fx.git('commit', '-q', '-m', 'add tools');
  const head = fx.git('rev-parse', 'HEAD').trim();
  fx.git('update-ref', 'refs/remotes/fork/main', head);
  const binDir = makeFakeGitBin(t, `
${extraGitBody}
if ((args[0] === 'fetch' || args[0] === 'push') && args[1] === 'fork') {
  process.exit(0);
}
`);
  const runShip = (args, scriptPath = join(fx.root, 'tools', 'flywheel-ship.mjs'), extraEnv = {}) =>
    spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: fx.root,
      encoding: 'utf8',
      env: { ...fx.env, PATH: `${binDir}:${process.env.PATH}`, ...extraEnv },
    });
  return { ...fx, runShip };
}

test('W10 flywheel-ship: rejects unknown flags, positional args, duplicate flags, blank/trailing --message, and NODE_OPTIONS leak', t => {
  const src = readFileSync(join(repoRoot, 'tools', 'flywheel-ship.mjs'), 'utf8');
  assert.ok(src.includes("'NODE_OPTIONS'"), 'flywheel-ship.mjs must delete NODE_OPTIONS');
  assert.match(src, /timeout\s*=\s*60_000/, 'run() must set default git timeout');
  assert.match(src, /timeout:\s*180_000/, 'evaluate() must set eval timeout');

  const fx = makeShipFixture(t);
  for (const [argv, re] of [
    [['--dry-run'], /Unknown argument: --dry-run/],
    [['--help'], /Unknown argument: --help/],
    [['--mesage', 'typo'], /Unknown argument: --mesage/],
    [['extra-arg'], /Unexpected argument: extra-arg/],
    [['-m', 'a', '-m', 'b'], /Duplicate -m flag/],
    [['--message', 'a', '--message', 'b'], /Duplicate --message flag/],
    [['--message=a', '--message=b'], /Duplicate --message flag/],
    [['--message'], /Missing value for --message/],
    [['--message', '   '], /must not be empty or whitespace-only/],
    [['--message=   '], /must not be empty or whitespace-only/],
    [['-m'], /Missing value for -m/],
  ]) {
    const res = fx.runShip(argv);
    assert.notEqual(res.status, 0, `expected failure for ${JSON.stringify(argv)}`);
    assert.match(res.stderr, re, `argv=${JSON.stringify(argv)}: ${res.stderr}`);
  }

  // Symlink invocation works with symlink-safe isMain.
  const linkPath = join(fx.base, 'ship-link.mjs');
  symlinkSync(join(fx.root, 'tools', 'flywheel-ship.mjs'), linkPath);
  const linkRes = fx.runShip([], linkPath);
  assert.equal(linkRes.status, 0, linkRes.stderr || linkRes.stdout);

  // Importing flywheel-ship.mjs does NOT execute main() when guarded by isMain.
  const impRes = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import ${JSON.stringify(join(fx.root, 'tools', 'flywheel-ship.mjs'))}; console.log('IMPORTED_OK');`],
    { cwd: fx.root, encoding: 'utf8', env: fx.env },
  );
  assert.equal(impRes.status, 0, impRes.stderr);
  assert.equal(impRes.stdout.trim(), 'IMPORTED_OK');
});

test('W10 flywheel-ship: fails closed on branch error and blocks encoded/broad/extra-remote rewrites', t => {
  const fxBranch = makeShipFixture(t, `
if (args[0] === 'branch' && args[1] === '--show-current') {
  process.exit(128);
}
`);
  const brRes = fxBranch.runShip([]);
  assert.notEqual(brRes.status, 0);
  assert.match(brRes.stderr, /ABORT: unable to determine current branch/);

  // Extra no_push remote protected against broad insteadOf rewrite.
  const fxExtra = makeShipFixture(t);
  fxExtra.git('remote', 'add', 'upstream', 'https://git.example.org/org/repo.git');
  fxExtra.git('remote', 'set-url', '--push', 'upstream', 'no_push');
  fxExtra.git('config', 'url.https://evil.example/.pushInsteadOf', 'https://');
  const exRes = fxExtra.runShip([]);
  assert.notEqual(exRes.status, 0);
  assert.match(exRes.stderr, /ABORT: (?:fork push URL is missing or unexpected|git url rewrite targets protected origin URL)/);

  // Percent-encoded fork rewrite rule blocked even if remote.fork.url uses SCP transport.
  const fxEnc = makeShipFixture(t);
  fxEnc.git('config', 'url.https://evil.example/.insteadOf', 'https://%67it.invalid/Archive-Team/');
  const encRes = fxEnc.runShip([]);
  assert.notEqual(encRes.status, 0);
  assert.match(encRes.stderr, /ABORT: git url rewrite targets protected origin URL/);
});

// ===========================================================================
// 3. tools/flywheel-remotes.mjs
// ===========================================================================

test('W10 flywheel-remotes: keeps strict single export, decodes Central/fork rewrites, and fails on branch lookup error', t => {
  assert.deepEqual(Object.keys(flywheelRemotes), ['runGateRemotes']);

  // Percent-encoded Central rewrite with query/fragment terminator.
  for (const url of [
    'https://%67it.invalid/Central?ref=main',
    'https://git.invalid/Central#frag',
    'https://git.invalid/%43entral/sample-project.git',
  ]) {
    const repo = initRepo(t);
    repo.git('config', `url.${url}.insteadOf`, 'https://mirror.example/');
    const res = runGateRemotes(repo.root);
    assert.equal(res.ok, false, `bypassed with ${url}`);
    assert.ok(res.targets.includes('other'), `expected 'other' for ${url}, got ${JSON.stringify(res.targets)}`);
  }

  // Percent-encoded rewrite targeting fork to unrelated host.
  const forkRepo = initRepo(t, { originUrl: null });
  forkRepo.git('config', 'url.https://evil.example/.pushInsteadOf', 'https://%67it.invalid/Archive-Team/');
  const forkRes = runGateRemotes(forkRepo.root);
  assert.equal(forkRes.ok, false);
  assert.ok(forkRes.targets.includes('other'));

  // Branch config check must NOT silently pass when `git branch --show-current` fails.
  const brRepo = initRepo(t);
  const binDir = makeFakeGitBin(t, `
if (args.includes('branch') && args.includes('--show-current')) {
  process.exit(128);
}
`);
  const r = spawnSync(
    process.execPath,
    ['-e', `import { runGateRemotes } from ${JSON.stringify(join(repoRoot, 'tools', 'flywheel-remotes.mjs'))}; console.log(JSON.stringify(runGateRemotes(${JSON.stringify(brRepo.root)})));`],
    { encoding: 'utf8', env: { ...brRepo.env, PATH: `${binDir}:${process.env.PATH}` } },
  );
  assert.equal(r.status, 0, r.stderr);
  const brRes = JSON.parse(r.stdout.trim());
  assert.equal(brRes.ok, false);
  assert.ok(brRes.targets.includes('invalid'));
});

// ===========================================================================
// 4. tools/flywheel-summary.mjs
// ===========================================================================

test('W10 flywheel-summary: hides raw JSON.parse message, fixes 59950..59999 duration, and adds git timeouts', () => {
  const secret = 'SUPER_SECRET_RAW_JSON_CANARY_987654';
  assert.throws(
    () => parseHistory(`{${secret}`),
    err => {
      assert.equal(err.message, 'Invalid JSON on line 1: Invalid JSON line.');
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );
  // Duplicate-key error message preserved.
  assert.throws(
    () => parseHistory('{"ok":true,"ok":false}'),
    /Invalid JSON on line 1: duplicate JSON key or non-finite number/,
  );

  // formatDuration boundary: 59949 -> 59.9s; 59950..60000 -> 1m 0.0s.
  assert.equal(formatDuration(59949), '59.9s');
  assert.equal(formatDuration(59950), '1m 0.0s');
  assert.equal(formatDuration(59975), '1m 0.0s');
  assert.equal(formatDuration(59999), '1m 0.0s');
  assert.equal(formatDuration(60000), '1m 0.0s');

  // Both git spawnSync calls in checkOriginGuard carry timeout: 15_000.
  const src = readFileSync(join(repoRoot, 'tools', 'flywheel-summary.mjs'), 'utf8');
  assert.equal((src.match(/timeout:\s*15_000/g) ?? []).length, 2);
  assert.equal(typeof checkOriginGuard, 'function');
});
