import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const shipSrc = join(repoRoot, 'tools', 'flywheel-ship.mjs');

const VALID_FORK_URL = 'https://github.com/Akilleez-QA/swg-web-client.git';
const VALID_FORK_URL_NO_EXT = 'https://github.com/Akilleez-QA/swg-web-client';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function resolveRealGit() {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' });
  assert.equal(res.status, 0, `Could not locate git binary:\n${res.stderr}`);
  const bin = (res.stdout || '').trim();
  assert.ok(bin.length > 0, 'Empty path from command -v git');
  return bin;
}

const REAL_GIT = resolveRealGit();

const STUB_EVAL_SOURCE = `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const logPath = process.env.SWG_SHIP_TEST_EVAL_LOG;
const failFile = process.env.SWG_SHIP_TEST_EVAL_FAIL;
if (logPath) {
  appendFileSync(logPath, JSON.stringify({
    cwd: process.cwd(),
    argv: process.argv.slice(2),
    env: {
      CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
      HIP_VISIBLE_DEVICES: process.env.HIP_VISIBLE_DEVICES,
      LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE,
      __GLX_VENDOR_LIBRARY_NAME: process.env.__GLX_VENDOR_LIBRARY_NAME,
    },
  }) + '\\n', 'utf8');
}
if (failFile && existsSync(failFile)) {
  const mode = readFileSync(failFile, 'utf8').trim();
  if (mode === 'commit' || (mode === 'retry-commit' && readFileSync(logPath, 'utf8').trim().split('\\n').length === 2)) {
    execFileSync('git', ['commit', '--allow-empty', '-m', 'concurrent local commit']);
  }
  if (mode === 'edit') appendFileSync('README.md', 'in progress\\n');
  if (mode === 'always') {
    process.stdout.write('stub eval stdout: FAIL\\n');
    process.stderr.write('stub eval stderr: gate failed\\n');
    process.exit(1);
  }
  if (mode === 'once') {
    process.stdout.write('stub eval stdout: FAIL (once)\\n');
    process.stderr.write('stub eval stderr: transient failure\\n');
    process.exit(1);
  }
}
process.stdout.write('stub eval stdout: PASS\\n');
`;

const GIT_SHIM_SOURCE = `import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const cfg = JSON.parse(readFileSync(process.env.SWG_SHIP_TEST_SHIM_CFG, 'utf8'));
const args = process.argv.slice(2);

if (cfg.logFile) {
  appendFileSync(cfg.logFile, JSON.stringify({ args }) + '\\n', 'utf8');
}

const sub = args[0];

// Hard fail-closed guard: never allow any test to push to origin or GitHub.
if (sub === 'push' && (args.includes('origin') || args.some(a => /github\\.com/i.test(a)))) {
  process.stderr.write('SHIM BLOCKED: refusing push to origin or GitHub: ' + args.join(' ') + '\\n');
  process.exit(99);
}

const isForkNetwork = (sub === 'fetch' || sub === 'push') && args[1] === 'fork';

if (sub === 'push' && args[1] === 'fork') {
  const refspec = args[2] || '';
  if (refspec.endsWith(':refs/heads/main')) {
    if (cfg.nonRaceFailFile && existsSync(cfg.nonRaceFailFile)) {
      process.stderr.write('fatal: repository permission denied\\n');
      process.exit(128);
    }
    if (cfg.permanentFailFile && existsSync(cfg.permanentFailFile)) {
      process.stderr.write(' ! [rejected] HEAD -> main (non-fast-forward)\\nerror: failed to push some refs\\n');
      process.exit(1);
    }
    if (cfg.raceFile && existsSync(cfg.raceFile)) {
      rmSync(cfg.raceFile, { force: true });
      const sibling = cfg.siblingClone;
      const raceFile = join(sibling, 'race.txt');
      writeFileSync(raceFile, 'concurrent upstream change\\n', 'utf8');
      for (const gargs of [
        ['add', 'race.txt'],
        ['commit', '-m', 'concurrent fork commit'],
        ['push', cfg.bareFork, 'HEAD:refs/heads/main'],
      ]) {
        const r = spawnSync(cfg.realGit, gargs, { cwd: sibling, encoding: 'utf8' });
        if (r.status !== 0) {
          process.stderr.write('SHIM sibling race setup failed: ' + r.stderr + '\\n');
          process.exit(98);
        }
      }
      process.stderr.write(' ! [rejected] HEAD -> main (non-fast-forward)\\nerror: failed to push some refs\\n');
      process.exit(1);
    }
  }
}

const finalArgs = isForkNetwork
  ? ['-c', \`url.\${cfg.bareFork}.insteadOf=\${cfg.forkUrl}\`, ...args]
  : args;

const res = spawnSync(cfg.realGit, finalArgs, { stdio: 'inherit', env: process.env });
if (res.error) {
  process.stderr.write(String(res.error) + '\\n');
  process.exit(127);
}
process.exit(res.status ?? 1);
`;

let suiteRoot;
let emptyGitConfig;
let templateOrigin;
let templateFork;
let templateRepo;
let templateSibling;
let templateHead;
let templateRepoConfig;
let counter = 0;

const SIMPLE_CFG_VALUE = /^[A-Za-z0-9._:/@+-]+$/;

before(() => {
  suiteRoot = mkdtempSync(join(tmpdir(), 'swg-flywheel-ship-test-'));
  emptyGitConfig = join(suiteRoot, 'empty.gitconfig');
  writeFileSync(emptyGitConfig, '', 'utf8');

  const tplRoot = join(suiteRoot, 'template');
  templateOrigin = join(tplRoot, 'origin.git');
  templateFork = join(tplRoot, 'fork.git');
  templateRepo = join(tplRoot, 'repo');
  templateSibling = join(tplRoot, 'sibling');
  mkdirSync(templateOrigin, { recursive: true });
  mkdirSync(templateFork, { recursive: true });
  mkdirSync(join(templateRepo, 'tools'), { recursive: true });

  runRealGit(templateOrigin, ['init', '--bare', '-b', 'main']);
  runRealGit(templateFork, ['init', '--bare', '-b', 'main']);

  copyFileSync(shipSrc, join(templateRepo, 'tools', 'flywheel-ship.mjs'));
  writeFileSync(join(templateRepo, 'tools', 'flywheel-eval.mjs'), STUB_EVAL_SOURCE, 'utf8');
  writeFileSync(join(templateRepo, 'README.md'), 'line 1\nline 2\n', 'utf8');

  runRealGit(templateRepo, ['init', '-b', 'work-branch']);
  runRealGit(templateRepo, ['config', 'user.name', 'Test User']);
  runRealGit(templateRepo, ['config', 'user.email', 'test@example.invalid']);
  runRealGit(templateRepo, ['add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs']);
  runRealGit(templateRepo, ['commit', '-m', 'initial commit']);

  templateHead = runRealGit(templateRepo, ['rev-parse', 'HEAD']);
  runRealGit(templateRepo, ['push', templateOrigin, `${templateHead}:refs/heads/main`]);
  runRealGit(templateRepo, ['push', templateFork, `${templateHead}:refs/heads/main`]);
  runRealGit(templateRepo, ['push', templateFork, `${templateHead}:refs/heads/work-branch`]);
  runRealGit(templateRepo, ['update-ref', 'refs/remotes/fork/main', templateHead]);
  runRealGit(templateRepo, ['update-ref', 'refs/remotes/fork/work-branch', templateHead]);
  templateRepoConfig = readFileSync(join(templateRepo, '.git', 'config'), 'utf8');

  runRealGit(tplRoot, ['clone', '--branch', 'main', templateFork, templateSibling]);
  runRealGit(templateSibling, ['config', 'user.name', 'Fork Peer']);
  runRealGit(templateSibling, ['config', 'user.email', 'peer@example.invalid']);
});

after(() => {
  if (suiteRoot) rmSync(suiteRoot, { recursive: true, force: true });
});

function runRealGit(cwd, args, env = {}) {
  const res = spawnSync(REAL_GIT, args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...CPU_ENV,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_TERMINAL_PROMPT: '0',
      ...env,
    },
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed in ${cwd}:\n${res.stdout}\n${res.stderr}`);
  return (res.stdout || '').trim();
}

function readJsonLines(path) {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8').trim();
  if (!text) return [];
  return text.split('\n').map(line => JSON.parse(line));
}

function createHarness({
  originPushUrl = 'no_push',
  forkUrl = VALID_FORK_URL,
  forkPushUrl = null,
  withSibling = false,
} = {}) {
  const id = String(++counter);
  const root = join(suiteRoot, `case-${id}`);
  const bareOrigin = join(root, 'origin.git');
  const bareFork = join(root, 'fork.git');
  const repo = join(root, 'repo');
  const binDir = join(root, 'bin');
  const evalLog = join(root, 'eval.jsonl');
  const evalFail = join(root, 'eval.fail');
  const gitLog = join(root, 'git.jsonl');
  const shimCfgPath = join(root, 'shim.json');
  const shimScriptPath = join(root, 'git-shim.mjs');
  const raceFile = join(root, 'trigger-race');
  const permanentFailFile = join(root, 'permanent-fail');
  const nonRaceFailFile = join(root, 'non-race-fail');
  const siblingClone = join(root, 'sibling');

  mkdirSync(binDir, { recursive: true });
  cpSync(templateOrigin, bareOrigin, { recursive: true });
  cpSync(templateFork, bareFork, { recursive: true });
  cpSync(templateRepo, repo, { recursive: true });

  const initialHead = templateHead;

  const canDirectConfig =
    SIMPLE_CFG_VALUE.test(bareOrigin) &&
    SIMPLE_CFG_VALUE.test(originPushUrl) &&
    SIMPLE_CFG_VALUE.test(forkUrl) &&
    (forkPushUrl === null || SIMPLE_CFG_VALUE.test(forkPushUrl));

  if (canDirectConfig) {
    const blocks = [
      templateRepoConfig.trimEnd(),
      `[remote "origin"]\n\turl = ${bareOrigin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n\tpushurl = ${originPushUrl}`,
      `[remote "fork"]\n\turl = ${forkUrl}\n\tfetch = +refs/heads/*:refs/remotes/fork/*${forkPushUrl !== null ? `\n\tpushurl = ${forkPushUrl}` : ''}`,
    ];
    writeFileSync(join(repo, '.git', 'config'), `${blocks.join('\n')}\n`, 'utf8');
  } else {
    runRealGit(repo, ['remote', 'add', 'origin', bareOrigin]);
    runRealGit(repo, ['remote', 'set-url', '--push', 'origin', originPushUrl]);
    runRealGit(repo, ['remote', 'add', 'fork', forkUrl]);
    if (forkPushUrl !== null) {
      runRealGit(repo, ['remote', 'set-url', '--push', 'fork', forkPushUrl]);
    }
  }

  if (withSibling) {
    cpSync(templateSibling, siblingClone, { recursive: true });
    if (SIMPLE_CFG_VALUE.test(bareFork)) {
      const siblingCfgPath = join(siblingClone, '.git', 'config');
      const siblingCfg = readFileSync(siblingCfgPath, 'utf8');
      writeFileSync(siblingCfgPath, siblingCfg.replace(`url = ${templateFork}`, `url = ${bareFork}`), 'utf8');
    } else {
      runRealGit(siblingClone, ['remote', 'set-url', 'origin', bareFork]);
    }
  }

  const shimCfg = {
    realGit: REAL_GIT,
    bareFork,
    forkUrl,
    logFile: gitLog,
    raceFile,
    permanentFailFile,
    nonRaceFailFile,
    siblingClone,
  };
  writeFileSync(shimCfgPath, JSON.stringify(shimCfg), 'utf8');
  writeFileSync(shimScriptPath, GIT_SHIM_SOURCE, 'utf8');

  const gitWrapper = join(binDir, 'git');
  writeFileSync(gitWrapper, `#!/bin/sh\ncase "$1" in\n  rev-parse|status|diff|symbolic-ref|config|remote|cat-file|ls-files|log|show|branch|check-ignore|update-ref|add|show-ref|rev-list)\n    exec "${REAL_GIT}" "$@" ;;\nesac\nexec "${process.execPath}" "${shimScriptPath}" "$@"\n`, 'utf8');
  chmodSync(gitWrapper, 0o755);

  const env = {
    ...CPU_ENV,
    PATH: `${binDir}:${process.env.PATH || ''}`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyGitConfig,
    GIT_TERMINAL_PROMPT: '0',
    SWG_SHIP_TEST_SHIM_CFG: shimCfgPath,
    SWG_SHIP_TEST_EVAL_LOG: evalLog,
    SWG_SHIP_TEST_EVAL_FAIL: evalFail,
  };

  function runShip(args = [], { useShim = true } = {}) {
    const runEnv = useShim
      ? env
      : {
          ...CPU_ENV,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: emptyGitConfig,
          GIT_TERMINAL_PROMPT: '0',
          SWG_SHIP_TEST_EVAL_LOG: evalLog,
          SWG_SHIP_TEST_EVAL_FAIL: evalFail,
        };
    return spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: runEnv,
    });
  }

  return {
    root,
    repo,
    bareOrigin,
    bareFork,
    siblingClone,
    initialHead,
    evalLog,
    evalFail,
    gitLog,
    raceFile,
    permanentFailFile,
    nonRaceFailFile,
    runShip,
  };
}

function getRef(bareRepo, ref) {
  return runRealGit(bareRepo, ['rev-parse', ref]);
}

function commitInSibling(harness, file, content, msg) {
  writeFileSync(join(harness.siblingClone, file), content, 'utf8');
  runRealGit(harness.siblingClone, ['add', file]);
  runRealGit(harness.siblingClone, ['commit', '-m', msg]);
  runRealGit(harness.siblingClone, ['push', harness.bareFork, 'HEAD:refs/heads/main']);
  return runRealGit(harness.siblingClone, ['rev-parse', 'HEAD']);
}

test('aborts when origin push URL is not no_push (without running eval or pushing)', () => {
  const badUrls = [
    'https://github.com/Cekis/swg-web-client.git',
    'file:///tmp/unlocked-origin.git',
    '',
  ];
  for (const badUrl of badUrls) {
    const h = createHarness({ originPushUrl: badUrl });
    const res = h.runShip([], { useShim: false });
    assert.notEqual(res.status, 0, `expected non-zero exit for origin push URL "${badUrl}"`);
    assert.match(res.stderr, /ABORT: origin push URL is .*, expected no_push/);
    assert.equal(runRealGit(h.repo, ['rev-parse', 'HEAD']), h.initialHead);
    assert.equal(getRef(h.bareOrigin, 'refs/heads/main'), h.initialHead);
    assert.equal(getRef(h.bareFork, 'refs/heads/main'), h.initialHead);
    assert.equal(readJsonLines(h.evalLog).length, 0);
  }
});

test('aborts when fork push URL is not Akilleez-QA/swg-web-client', () => {
  const badUrls = [
    'https://github.com/Cekis/swg-web-client.git',
    'https://github.com/Akilleez-QA/other-repo.git',
    'git@github.com:Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client.git/extra',
    'https://evil.example/Akilleez-QA/swg-web-client.git',
    'no_push',
  ];
  for (const badUrl of badUrls) {
    const h = createHarness({ forkPushUrl: badUrl });
    const res = h.runShip([], { useShim: false });
    assert.notEqual(res.status, 0, `expected non-zero exit for fork push URL "${badUrl}"`);
    assert.match(res.stderr, /ABORT: fork push URL is .*, expected Akilleez-QA\/swg-web-client/);
    assert.equal(runRealGit(h.repo, ['rev-parse', 'HEAD']), h.initialHead);
    assert.equal(getRef(h.bareOrigin, 'refs/heads/main'), h.initialHead);
    assert.equal(getRef(h.bareFork, 'refs/heads/main'), h.initialHead);
    assert.equal(readJsonLines(h.evalLog).length, 0);
  }
});

test('aborts when working tree is dirty without a commit message', () => {
  // Unstaged modification
  const hUnstaged = createHarness();
  writeFileSync(join(hUnstaged.repo, 'README.md'), 'modified\n', 'utf8');
  for (const argv of [[], ['-m'], ['--message'], ['-m', ''], ['--message', '']]) {
    const res = hUnstaged.runShip(argv, { useShim: false });
    assert.notEqual(res.status, 0, `expected abort for dirty unstaged tree with argv=${JSON.stringify(argv)}`);
    assert.match(res.stderr, /Working tree is dirty; pass -m "<message>" to commit or clean first\./);
  }
  assert.equal(runRealGit(hUnstaged.repo, ['rev-parse', 'HEAD']), hUnstaged.initialHead);
  assert.notEqual(runRealGit(hUnstaged.repo, ['status', '--porcelain']), '');
  assert.equal(readJsonLines(hUnstaged.evalLog).length, 0);

  // Untracked file
  const hUntracked = createHarness();
  writeFileSync(join(hUntracked.repo, 'new-file.txt'), 'hello\n', 'utf8');
  const rUntracked = hUntracked.runShip([], { useShim: false });
  assert.notEqual(rUntracked.status, 0);
  assert.match(rUntracked.stderr, /Working tree is dirty; pass -m "<message>" to commit or clean first\./);
  assert.equal(runRealGit(hUntracked.repo, ['rev-parse', 'HEAD']), hUntracked.initialHead);
  assert.equal(readJsonLines(hUntracked.evalLog).length, 0);

  // Staged change
  const hStaged = createHarness();
  writeFileSync(join(hStaged.repo, 'staged.txt'), 'staged\n', 'utf8');
  runRealGit(hStaged.repo, ['add', 'staged.txt']);
  const rStaged = hStaged.runShip([], { useShim: false });
  assert.notEqual(rStaged.status, 0);
  assert.match(rStaged.stderr, /Working tree is dirty; pass -m "<message>" to commit or clean first\./);
  assert.equal(runRealGit(hStaged.repo, ['rev-parse', 'HEAD']), hStaged.initialHead);
  assert.equal(readJsonLines(hStaged.evalLog).length, 0);
});

test('commits staged changes with -m and --message (--message takes precedence), runs CPU-only eval, and pushes to fork', () => {
  // Short -m flag with tracked edit + untracked file
  const h1 = createHarness();
  writeFileSync(join(h1.repo, 'README.md'), 'line 1\nline 2 updated\n', 'utf8');
  writeFileSync(join(h1.repo, 'added.txt'), 'new file\n', 'utf8');
  runRealGit(h1.repo, ['add', '--', 'README.md', 'added.txt']);
  const r1 = h1.runShip(['-m', 'feat: short flag commit']);
  assert.equal(r1.status, 0, `expected success:\n${r1.stdout}\n${r1.stderr}`);

  const head1 = runRealGit(h1.repo, ['rev-parse', 'HEAD']);
  assert.notEqual(head1, h1.initialHead);
  assert.equal(runRealGit(h1.repo, ['log', '-1', '--format=%s']), 'feat: short flag commit');
  assert.equal(runRealGit(h1.repo, ['status', '--porcelain']), '');
  assert.equal(runRealGit(h1.repo, ['rev-parse', 'refs/heads/local/akilleez-flywheel']), head1);
  assert.equal(getRef(h1.bareFork, 'refs/heads/main'), head1);
  assert.equal(getRef(h1.bareOrigin, 'refs/heads/main'), h1.initialHead);
  assert.match(r1.stdout, /stub eval stdout: PASS/);
  assert.match(
    r1.stdout,
    new RegExp(`flywheel:ship: PUSHED ${head1.slice(0, 7)} -> fork/main \\(rebased=false, attempts=1, origin=no_push\\)`),
  );

  const evals1 = readJsonLines(h1.evalLog);
  assert.equal(evals1.length, 1);
  assert.deepEqual(evals1[0].env, {
    CUDA_VISIBLE_DEVICES: '',
    HIP_VISIBLE_DEVICES: '',
    LIBGL_ALWAYS_SOFTWARE: '1',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
  });

  // Ensure git shim never saw a push to origin
  const gitCalls = readJsonLines(h1.gitLog);
  assert.ok(!gitCalls.some(c => c.args[0] === 'push' && c.args.includes('origin')));

  // Long --message flag takes precedence over -m
  const h2 = createHarness();
  writeFileSync(join(h2.repo, 'long.txt'), 'long flag\n', 'utf8');
  runRealGit(h2.repo, ['add', '--', 'long.txt']);
  const r2 = h2.runShip(['-m', 'ignored short msg', '--message', 'feat: long flag wins']);
  assert.equal(r2.status, 0, `expected success:\n${r2.stdout}\n${r2.stderr}`);
  assert.equal(runRealGit(h2.repo, ['log', '-1', '--format=%s']), 'feat: long flag wins');
  const head2 = runRealGit(h2.repo, ['rev-parse', 'HEAD']);
  assert.equal(getRef(h2.bareFork, 'refs/heads/main'), head2);
  assert.equal(getRef(h2.bareOrigin, 'refs/heads/main'), h2.initialHead);
});

test('ships clean working tree without creating empty commit and accepts fork URL without .git suffix', () => {
  const h = createHarness({ forkUrl: VALID_FORK_URL_NO_EXT });
  writeFileSync(join(h.repo, 'clean.txt'), 'committed ahead of time\n', 'utf8');
  runRealGit(h.repo, ['add', 'clean.txt']);
  runRealGit(h.repo, ['commit', '-m', 'pre-existing commit']);
  const localHead = runRealGit(h.repo, ['rev-parse', 'HEAD']);

  const res = h.runShip([]);
  assert.equal(res.status, 0, `expected success:\n${res.stdout}\n${res.stderr}`);
  assert.equal(runRealGit(h.repo, ['rev-parse', 'HEAD']), localHead);
  assert.equal(getRef(h.bareFork, 'refs/heads/main'), localHead);
  assert.equal(getRef(h.bareOrigin, 'refs/heads/main'), h.initialHead);
  assert.match(res.stdout, /rebased=false, attempts=1, origin=no_push/);
});

test('rebases cleanly when fork/main moves forward and aborts cleanly on rebase conflict', () => {
  // Non-conflicting rebase
  const hOk = createHarness({ withSibling: true });
  const peerHead = commitInSibling(hOk, 'peer.txt', 'from fork peer\n', 'peer commit');

  writeFileSync(join(hOk.repo, 'local.txt'), 'from local\n', 'utf8');
  runRealGit(hOk.repo, ['add', '--', 'local.txt']);
  const rOk = hOk.runShip(['-m', 'local commit']);
  assert.equal(rOk.status, 0, `expected clean rebase success:\n${rOk.stdout}\n${rOk.stderr}`);

  const pushedHead = runRealGit(hOk.repo, ['rev-parse', 'HEAD']);
  assert.equal(getRef(hOk.bareFork, 'refs/heads/main'), pushedHead);
  assert.equal(getRef(hOk.bareOrigin, 'refs/heads/main'), hOk.initialHead);
  // peerHead must be an ancestor of pushedHead
  runRealGit(hOk.repo, ['merge-base', '--is-ancestor', peerHead, pushedHead]);
  assert.match(rOk.stdout, /rebased=true, attempts=1, origin=no_push/);

  // Conflicting rebase aborts and leaves repo out of rebase state
  const hBad = createHarness({ withSibling: true });
  const conflictHead = commitInSibling(hBad, 'README.md', 'PEER CONFLICT\nline 2\n', 'peer conflicting edit');

  writeFileSync(join(hBad.repo, 'README.md'), 'LOCAL CONFLICT\nline 2\n', 'utf8');
  runRealGit(hBad.repo, ['add', '--', 'README.md']);
  const rBad = hBad.runShip(['-m', 'local conflicting edit']);
  assert.notEqual(rBad.status, 0);
  assert.match(rBad.stderr, /Rebase onto fork\/main failed/);
  assert.equal(existsSync(join(hBad.repo, '.git', 'rebase-merge')), false);
  assert.equal(existsSync(join(hBad.repo, '.git', 'rebase-apply')), false);
  assert.equal(getRef(hBad.bareFork, 'refs/heads/main'), conflictHead);
  assert.equal(readJsonLines(hBad.evalLog).length, 0);
});

test('aborts without pushing when flywheel-eval fails and forwards eval output', () => {
  const h = createHarness();
  writeFileSync(h.evalFail, 'always', 'utf8');
  writeFileSync(join(h.repo, 'change.txt'), 'would fail eval\n', 'utf8');
  runRealGit(h.repo, ['add', '--', 'change.txt']);

  const res = h.runShip(['-m', 'commit blocked by eval']);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout, /stub eval stdout: FAIL/);
  assert.match(res.stderr, /stub eval stderr: gate failed/);
  assert.match(res.stderr, /flywheel-eval failed \(1\); nothing pushed\./);
  assert.equal(getRef(h.bareFork, 'refs/heads/main'), h.initialHead);
  assert.equal(getRef(h.bareOrigin, 'refs/heads/main'), h.initialHead);
  const localBranchCheck = spawnSync(REAL_GIT, ['rev-parse', '--verify', 'refs/heads/local/akilleez-flywheel'], {
    cwd: h.repo,
    encoding: 'utf8',
  });
  assert.notEqual(localBranchCheck.status, 0);
});

test('retries non-fast-forward race, stops immediately on non-race error, and caps retries at 3', () => {
  // Single concurrent push race succeeds on attempt 2
  const hRace = createHarness({ withSibling: true });
  writeFileSync(hRace.raceFile, '1', 'utf8');
  writeFileSync(join(hRace.repo, 'work.txt'), 'my change\n', 'utf8');
  runRealGit(hRace.repo, ['add', '--', 'work.txt']);

  const rRace = hRace.runShip(['-m', 'race retry commit']);
  assert.equal(rRace.status, 0, `expected retry success:\n${rRace.stdout}\n${rRace.stderr}`);
  const headRace = runRealGit(hRace.repo, ['rev-parse', 'HEAD']);
  assert.equal(getRef(hRace.bareFork, 'refs/heads/main'), headRace);
  assert.equal(getRef(hRace.bareOrigin, 'refs/heads/main'), hRace.initialHead);
  assert.equal(existsSync(join(hRace.repo, 'race.txt')), true);
  assert.equal(readJsonLines(hRace.evalLog).length, 2);
  assert.match(rRace.stdout, /rebased=true, attempts=2, origin=no_push/);

  // Non-race failure aborts on attempt 1 without retrying
  const hNonRace = createHarness();
  writeFileSync(hNonRace.nonRaceFailFile, '1', 'utf8');
  writeFileSync(join(hNonRace.repo, 'perm.txt'), 'denied\n', 'utf8');
  runRealGit(hNonRace.repo, ['add', '--', 'perm.txt']);

  const rNonRace = hNonRace.runShip(['-m', 'non-race failure']);
  assert.notEqual(rNonRace.status, 0);
  assert.match(rNonRace.stderr, /git push fork [0-9a-f]{40}:refs\/heads\/main failed \(128\)/);
  assert.equal(readJsonLines(hNonRace.evalLog).length, 1);
  assert.equal(
    readJsonLines(hNonRace.gitLog).filter(c => c.args[0] === 'push').length,
    1,
  );

  // Persistent non-fast-forward stops after 3 attempts
  const hCap = createHarness();
  writeFileSync(hCap.permanentFailFile, '1', 'utf8');
  writeFileSync(join(hCap.repo, 'cap.txt'), 'always rejected\n', 'utf8');
  runRealGit(hCap.repo, ['add', '--', 'cap.txt']);

  const rCap = hCap.runShip(['-m', 'retry cap test']);
  assert.notEqual(rCap.status, 0);
  assert.match(rCap.stderr, /git push fork [0-9a-f]{40}:refs\/heads\/main failed \(1\)/);
  assert.equal(readJsonLines(hCap.evalLog).length, 3);
  assert.equal(
    readJsonLines(hCap.gitLog).filter(c => c.args[0] === 'push').length,
    3,
  );
  assert.equal(getRef(hCap.bareFork, 'refs/heads/main'), hCap.initialHead);
});

test('a message never selects unrelated files or unstaged hunks for publication', () => {
  for (const file of ['notes.txt', 'README.md']) {
    const h = createHarness();
    writeFileSync(join(h.repo, 'README.md'), 'selected\n');
    runRealGit(h.repo, ['add', '--', 'README.md']);
    writeFileSync(join(h.repo, file), 'not selected\n');
    const res = h.runShip(['-m', 'selected edits only']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Unstaged or untracked files/);
    assert.equal(runRealGit(h.repo, ['rev-parse', 'HEAD']), h.initialHead);
    assert.equal(runRealGit(h.repo, ['show', ':README.md']), 'selected');
    assert.equal(readFileSync(join(h.repo, file), 'utf8'), 'not selected\n');
    assert.equal(getRef(h.bareFork, 'refs/heads/main'), h.initialHead);
    assert.equal(readJsonLines(h.evalLog).length, 0);
  }
});

test('a direct -o fork clone can publish without adding an upstream remote', () => {
  const h = createHarness();
  runRealGit(h.repo, ['remote', 'remove', 'origin']);
  const result = h.runShip([]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /origin=absent/);
  assert.equal(runRealGit(h.repo, ['remote']), 'fork');
  assert.equal(readJsonLines(h.evalLog).length, 1);
});

test('secondary push URLs stop publication before a commit or evaluation', () => {
  for (const remote of ['origin', 'fork']) {
    const h = createHarness();
    if (remote === 'fork') runRealGit(h.repo, ['remote', 'set-url', '--push', 'fork', VALID_FORK_URL]);
    runRealGit(h.repo, ['remote', 'set-url', '--push', '--add', remote, 'https://example.invalid/unexpected']);
    writeFileSync(join(h.repo, 'README.md'), 'selected\n');
    runRealGit(h.repo, ['add', '--', 'README.md']);
    const result = h.runShip(['-m', 'should stop']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ABORT:/);
    assert.doesNotMatch(result.stderr, /example\.invalid/);
    assert.equal(runRealGit(h.repo, ['rev-parse', 'HEAD']), h.initialHead);
    assert.equal(readJsonLines(h.evalLog).length, 0);
  }
});

test('an edit or a new local HEAD during evaluation never rides along on a push', () => {
  for (const mode of ['edit', 'commit', 'retry-commit']) {
    const retry = mode === 'retry-commit';
    const h = createHarness({ withSibling: retry });
    if (retry) writeFileSync(h.raceFile, '1');
    writeFileSync(h.evalFail, mode);
    writeFileSync(join(h.repo, 'feature.txt'), 'ready\n');
    runRealGit(h.repo, ['add', '--', 'feature.txt']);
    const result = h.runShip(['-m', 'ready change']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, mode === 'edit' ? /Local edits appeared/ : /HEAD changed during evaluation/);
    assert.equal(readJsonLines(h.evalLog).length, retry ? 2 : 1);
    assert.equal(readJsonLines(h.gitLog).filter(c => c.args[0] === 'push').length, retry ? 1 : 0);
    if (!retry) assert.equal(getRef(h.bareFork, 'refs/heads/main'), h.initialHead);
    if (mode === 'edit') assert.match(readFileSync(join(h.repo, 'README.md'), 'utf8'), /in progress/);
  }
});
