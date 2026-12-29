import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const shipSrc = join(repoRoot, 'tools', 'flywheel-ship.mjs');
const evalSrc = join(repoRoot, 'tools', 'flywheel-eval.mjs');
const remotesSrc = join(repoRoot, 'tools', 'flywheel-remotes.mjs');

const VALID_FORK_URL = 'https://github.com/Akilleez-QA/swg-web-client.git';
const VALID_ORIGIN_URL = 'https://github.com/Cekis/swg-web-client.git';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(res.status, 0, `Could not locate git binary:\n${res.stderr}`);
  const bin = (res.stdout || '').trim();
  assert.ok(bin.length > 0, 'Empty path from command -v git');
  return bin;
})();

const GIT_SHIM_SOURCE = `import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(process.env.SWG_FUZZ_SHIM_CFG, 'utf8'));
const args = process.argv.slice(2);
const sub = args[0];

if (cfg.logFile) {
  appendFileSync(cfg.logFile, JSON.stringify({ args }) + '\\n', 'utf8');
}

// Fail-closed guard: never allow any test push to origin or GitHub.
if (sub === 'push' && (args.includes('origin') || args.some(a => /github\\.com/i.test(a)))) {
  process.stderr.write('SHIM BLOCKED: refusing push to origin or GitHub\\n');
  process.exit(99);
}

if (cfg.failMergeBaseFile && existsSync(cfg.failMergeBaseFile) && sub === 'merge-base') {
  const code = Number(readFileSync(cfg.failMergeBaseFile, 'utf8').trim() || '128');
  process.stderr.write('fatal: simulated merge-base failure\\n');
  process.exit(code);
}

if (cfg.persistentPushFail && sub === 'push' && args[1] === 'fork' && (args[2] || '').endsWith(':refs/heads/main')) {
  process.stderr.write(cfg.persistentPushFail + '\\n');
  process.exit(1);
}

if (cfg.signalOnPushFile && existsSync(cfg.signalOnPushFile) && sub === 'push' && args[1] === 'fork') {
  rmSync(cfg.signalOnPushFile, { force: true });
  process.kill(process.pid, 'SIGTERM');
}

const isForkNetwork = (sub === 'fetch' || sub === 'push') && args[1] === 'fork';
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

const DEFAULT_EVAL_SOURCE = 'console.log("stub eval: PASS");\n';
const SIMPLE_CFG_VALUE = /^[A-Za-z0-9._:/@+-]+$/;
let shipTemplateRoot;
let shipTemplateOrigin;
let shipTemplateFork;
let shipTemplateRepo;
let shipTemplateHead;
let shipTemplateRepoConfig;

before(() => {
  shipTemplateRoot = mkdtempSync(join(tmpdir(), 'swg-f337-ship-tpl-'));
  const emptyCfg = join(shipTemplateRoot, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  shipTemplateOrigin = join(shipTemplateRoot, 'origin.git');
  shipTemplateFork = join(shipTemplateRoot, 'fork.git');
  shipTemplateRepo = join(shipTemplateRoot, 'repo');
  mkdirSync(shipTemplateOrigin, { recursive: true });
  mkdirSync(shipTemplateFork, { recursive: true });
  mkdirSync(join(shipTemplateRepo, 'tools'), { recursive: true });

  const tplEnv = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const tplGit = (cwd, args) => {
    const res = spawnSync(REAL_GIT, ['-C', cwd, ...args], { encoding: 'utf8', env: tplEnv });
    assert.equal(res.status, 0, `template git ${args.join(' ')} failed:\n${res.stdout}\n${res.stderr}`);
    return res;
  };

  tplGit(shipTemplateOrigin, ['init', '-q', '--bare', '-b', 'main']);
  tplGit(shipTemplateFork, ['init', '-q', '--bare', '-b', 'main']);

  copyFileSync(shipSrc, join(shipTemplateRepo, 'tools', 'flywheel-ship.mjs'));
  writeFileSync(join(shipTemplateRepo, 'tools', 'flywheel-eval.mjs'), DEFAULT_EVAL_SOURCE, 'utf8');
  writeFileSync(join(shipTemplateRepo, 'README.md'), 'line 1\nline 2\n', 'utf8');

  tplGit(shipTemplateRepo, ['init', '-q', '-b', 'work-branch']);
  tplGit(shipTemplateRepo, ['config', 'user.name', 'Test User']);
  tplGit(shipTemplateRepo, ['config', 'user.email', 'test@example.invalid']);
  tplGit(shipTemplateRepo, ['config', 'commit.gpgSign', 'false']);
  tplGit(shipTemplateRepo, ['config', 'core.hooksPath', '/dev/null']);
  tplGit(shipTemplateRepo, ['add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs']);
  tplGit(shipTemplateRepo, ['commit', '-q', '-m', 'initial seed']);
  shipTemplateHead = tplGit(shipTemplateRepo, ['rev-parse', 'HEAD']).stdout.trim();

  tplGit(shipTemplateRepo, ['push', '-q', shipTemplateOrigin, `${shipTemplateHead}:refs/heads/main`]);
  tplGit(shipTemplateRepo, ['push', '-q', shipTemplateFork, `${shipTemplateHead}:refs/heads/main`]);
  tplGit(shipTemplateRepo, ['push', '-q', shipTemplateFork, `${shipTemplateHead}:refs/heads/work-branch`]);
  tplGit(shipTemplateRepo, ['update-ref', 'refs/remotes/fork/main', shipTemplateHead]);
  tplGit(shipTemplateRepo, ['update-ref', 'refs/remotes/fork/work-branch', shipTemplateHead]);
  shipTemplateRepoConfig = readFileSync(join(shipTemplateRepo, '.git', 'config'), 'utf8');
});

after(() => {
  if (shipTemplateRoot) rmSync(shipTemplateRoot, { recursive: true, force: true });
});

function createShipHarness(t, {
  branch = 'work-branch',
  originPushUrl = 'no_push',
  forkUrl = VALID_FORK_URL,
  forkPushUrl = null,
  evalSource = DEFAULT_EVAL_SOURCE,
  preReceiveHook = null,
  shimExtra = {},
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-f337-ship-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const emptyCfg = join(root, 'empty.gitconfig');
  const bareOrigin = join(root, 'origin.git');
  const bareFork = join(root, 'fork.git');
  const repo = join(root, 'repo');
  const binDir = join(root, 'bin');
  const gitLog = join(root, 'git.jsonl');
  const evalLog = join(root, 'eval.jsonl');
  const shimCfgPath = join(root, 'shim.json');
  const shimScriptPath = join(root, 'git-shim.mjs');
  const failMergeBaseFile = join(root, 'fail-merge-base');
  const signalOnPushFile = join(root, 'signal-push');

  writeFileSync(emptyCfg, '', 'utf8');
  writeFileSync(emptyCfg, '', 'utf8');
  mkdirSync(binDir, { recursive: true });

  const baseEnv = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    SWG_FUZZ_EVAL_LOG: evalLog,
  };

  const git = (cwd, args, allowFail = false) => {
    const res = spawnSync(REAL_GIT, ['-C', cwd, ...args], { encoding: 'utf8', env: baseEnv });
    if (!allowFail) {
      assert.equal(res.status, 0, `git ${args.join(' ')} failed:\n${res.stdout}\n${res.stderr}`);
    }
    return res;
  };

  let initialHead;
  if (branch === 'work-branch' && evalSource === DEFAULT_EVAL_SOURCE) {
    cpSync(shipTemplateOrigin, bareOrigin, { recursive: true });
    cpSync(shipTemplateFork, bareFork, { recursive: true });
    cpSync(shipTemplateRepo, repo, { recursive: true });
    initialHead = shipTemplateHead;

    const canDirectConfig =
      SIMPLE_CFG_VALUE.test(VALID_ORIGIN_URL) &&
      (originPushUrl === null || SIMPLE_CFG_VALUE.test(originPushUrl)) &&
      SIMPLE_CFG_VALUE.test(forkUrl) &&
      (forkPushUrl === null || SIMPLE_CFG_VALUE.test(forkPushUrl));

    if (canDirectConfig) {
      const blocks = [
        shipTemplateRepoConfig.trimEnd(),
        `[remote "origin"]\n\turl = ${VALID_ORIGIN_URL}\n\tfetch = +refs/heads/*:refs/remotes/origin/*${originPushUrl !== null ? `\n\tpushurl = ${originPushUrl}` : ''}`,
        `[remote "fork"]\n\turl = ${forkUrl}\n\tfetch = +refs/heads/*:refs/remotes/fork/*${forkPushUrl !== null ? `\n\tpushurl = ${forkPushUrl}` : ''}`,
      ];
      writeFileSync(join(repo, '.git', 'config'), `${blocks.join('\n')}\n`, 'utf8');
    } else {
      git(repo, ['remote', 'add', 'origin', VALID_ORIGIN_URL]);
      if (originPushUrl !== null) git(repo, ['remote', 'set-url', '--push', 'origin', originPushUrl]);
      git(repo, ['remote', 'add', 'fork', forkUrl]);
      if (forkPushUrl !== null) git(repo, ['remote', 'set-url', '--push', 'fork', forkPushUrl]);
    }
  } else {
    mkdirSync(bareOrigin, { recursive: true });
    mkdirSync(bareFork, { recursive: true });
    mkdirSync(join(repo, 'tools'), { recursive: true });

    git(bareOrigin, ['init', '-q', '--bare', '-b', 'main']);
    git(bareFork, ['init', '-q', '--bare', '-b', 'main']);

    copyFileSync(shipSrc, join(repo, 'tools', 'flywheel-ship.mjs'));
    writeFileSync(join(repo, 'tools', 'flywheel-eval.mjs'), evalSource, 'utf8');
    writeFileSync(join(repo, 'README.md'), 'line 1\nline 2\n', 'utf8');

    git(repo, ['init', '-q', '-b', branch]);
    git(repo, ['config', 'user.name', 'Test User']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    git(repo, ['config', 'commit.gpgSign', 'false']);
    git(repo, ['config', 'core.hooksPath', '/dev/null']);
    git(repo, ['add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs']);
    git(repo, ['commit', '-q', '-m', 'initial seed']);
    initialHead = git(repo, ['rev-parse', 'HEAD']).stdout.trim();

    git(repo, ['push', '-q', bareOrigin, `${initialHead}:refs/heads/main`]);
    git(repo, ['push', '-q', bareFork, `${initialHead}:refs/heads/main`]);
    git(repo, ['push', '-q', bareFork, `${initialHead}:refs/heads/work-branch`]);

    git(repo, ['remote', 'add', 'origin', VALID_ORIGIN_URL]);
    if (originPushUrl !== null) git(repo, ['remote', 'set-url', '--push', 'origin', originPushUrl]);
    git(repo, ['remote', 'add', 'fork', forkUrl]);
    if (forkPushUrl !== null) git(repo, ['remote', 'set-url', '--push', 'fork', forkPushUrl]);
    git(repo, ['update-ref', 'refs/remotes/fork/main', initialHead]);
    git(repo, ['update-ref', 'refs/remotes/fork/work-branch', initialHead]);
  }

  if (preReceiveHook) {
    const hook = join(bareFork, 'hooks', 'pre-receive');
    writeFileSync(hook, preReceiveHook, 'utf8');
    chmodSync(hook, 0o755);
  }

  writeFileSync(shimCfgPath, JSON.stringify({
    realGit: REAL_GIT,
    bareFork,
    forkUrl,
    logFile: gitLog,
    failMergeBaseFile,
    signalOnPushFile,
    ...shimExtra,
  }), 'utf8');
  writeFileSync(shimScriptPath, GIT_SHIM_SOURCE, 'utf8');

  const wrap = join(binDir, 'git');
  writeFileSync(wrap, `#!/bin/sh\ncase "$1" in\n  rev-parse|status|diff|symbolic-ref|config|remote|cat-file|ls-files|log|show|branch|check-ignore|update-ref|add|show-ref|rev-list)\n    exec "${REAL_GIT}" "$@" ;;\nesac\nexec "${process.execPath}" "${shimScriptPath}" "$@"\n`, 'utf8');
  chmodSync(wrap, 0o755);

  const runShip = (args = [], { useShim = true } = {}) =>
    spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: useShim
        ? { ...baseEnv, PATH: `${binDir}:${process.env.PATH || ''}`, SWG_FUZZ_SHIM_CFG: shimCfgPath }
        : baseEnv,
    });

  const readLines = p =>
    existsSync(p) && readFileSync(p, 'utf8').trim()
      ? readFileSync(p, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l))
      : [];

  return {
    root,
    repo,
    bareOrigin,
    bareFork,
    initialHead,
    gitLog,
    evalLog,
    failMergeBaseFile,
    signalOnPushFile,
    git,
    runShip,
    readLines,
  };
}

function createEvalHarness(t, testFiles) {
  const root = mkdtempSync(join(tmpdir(), 'swg-f337-eval-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const repo = join(root, 'repo');
  const outDir = join(root, 'out');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  mkdirSync(outDir, { recursive: true });

  copyFileSync(evalSrc, join(repo, 'tools', 'flywheel-eval.mjs'));
  copyFileSync(remotesSrc, join(repo, 'tools', 'flywheel-remotes.mjs'));
  for (const name of ['package.json', 'server.js', 'lib', 'public']) {
    symlinkSync(join(repoRoot, name), join(repo, name));
  }
  for (const [name, src] of Object.entries(testFiles)) {
    writeFileSync(join(repo, 'test', name), src, 'utf8');
  }

  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const env = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  for (const args of [
    ['init', '-q', '-b', 'work-branch'],
    ['config', 'user.name', 'Eval Test'],
    ['config', 'user.email', 'eval@example.invalid'],
    ['add', '.'],
    ['commit', '-q', '-m', 'seed eval fixture'],
    ['remote', 'add', 'fork', VALID_FORK_URL],
  ]) {
    const r = spawnSync(REAL_GIT, ['-C', repo, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
  }

  const reportPath = join(outDir, 'latest.json');
  const runEval = (args = ['--report', reportPath]) =>
    spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-eval.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });

  return { root, repo, outDir, reportPath, env, runEval };
}

test('flywheel-ship stays fail-closed on origin case/whitespace and fork URL variations plus pushInsteadOf', t => {
  const hOrigin = createShipHarness(t);
  for (const bad of ['NO_PUSH', 'No_Push', ' no_push', 'no_push ', 'no_push\t', 'https://github.com/Cekis/swg-web-client.git']) {
    hOrigin.git(hOrigin.repo, ['remote', 'set-url', '--push', 'origin', bad]);
    const res = hOrigin.runShip([], { useShim: false });
    assert.notEqual(res.status, 0, `expected origin=${JSON.stringify(bad)} to be rejected`);
    assert.match(res.stderr, /ABORT: origin push URL is unexpected, expected no_push/);
  }
  assert.equal(hOrigin.readLines(hOrigin.evalLog).length, 0);

  const hFork = createShipHarness(t);
  for (const bad of [
    'https://github.com/Akilleez-QA/swg-web-client.git ',
    ' https://github.com/Akilleez-QA/swg-web-client.git',
    'https://user:token@github.com/Akilleez-QA/swg-web-client.git',
    'https://github.com/akilleez-qa/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client.git/',
    'https://github.com/Akilleez-QA/swg-web-client.git?ref=main',
    'https://github.com/Akilleez-QA/swg-web-client.git#frag',
  ]) {
    hFork.git(hFork.repo, ['remote', 'set-url', '--push', 'fork', bad]);
    const res = hFork.runShip([], { useShim: false });
    assert.notEqual(res.status, 0, `expected fork=${JSON.stringify(bad)} to be rejected`);
    assert.match(res.stderr, /ABORT: fork push URL is missing or unexpected/);
  }

  // url.<evil>.pushInsteadOf rewriting fork is caught by git remote get-url --push --all.
  const hInstead = createShipHarness(t);
  hInstead.git(hInstead.repo, ['config', 'url.https://evil.invalid/.pushInsteadOf', 'https://github.com/Akilleez-QA/']);
  const insteadRes = hInstead.runShip([], { useShim: false });
  assert.notEqual(insteadRes.status, 0);
  assert.match(insteadRes.stderr, /ABORT: fork push URL is missing or unexpected/);
  assert.doesNotMatch(insteadRes.stderr, /evil\.invalid/);
});

test('flywheel-ship succeeds when checked out directly on local/akilleez-flywheel', t => {
  const h = createShipHarness(t, { branch: 'local/akilleez-flywheel' });
  writeFileSync(join(h.repo, 'work.txt'), 'from flywheel branch\n', 'utf8');
  h.git(h.repo, ['add', 'work.txt']);
  const res = h.runShip(['-m', 'commit on local/akilleez-flywheel']);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const head = h.git(h.repo, ['rev-parse', 'HEAD']).stdout.trim();
  assert.equal(h.git(h.bareFork, ['rev-parse', 'refs/heads/main']).stdout.trim(), head);
  assert.equal(h.git(h.bareOrigin, ['rev-parse', 'refs/heads/main']).stdout.trim(), h.initialHead);
});

test('flywheel-ship does not move local/akilleez-flywheel when TOCTOU guard or push fails', t => {
  const hHook = createShipHarness(t, {
    evalSource: 'import { appendFileSync } from "node:fs"; appendFileSync(process.env.SWG_FUZZ_EVAL_LOG, "{}\\n"); console.log("PASS");\n',
    preReceiveHook: '#!/bin/sh\necho "protected branch hook declined" >&2\nexit 1\n',
  });
  writeFileSync(join(hHook.repo, 'a.txt'), 'blocked\n', 'utf8');
  hHook.git(hHook.repo, ['add', 'a.txt']);
  const rHook = hHook.runShip(['-m', 'blocked by pre-receive hook']);
  assert.notEqual(rHook.status, 0);
  // Pre-receive `remote rejected` is NOT a fast-forward race: must stop on attempt 1.
  assert.equal(hHook.readLines(hHook.evalLog).length, 1);
  assert.equal(hHook.readLines(hHook.gitLog).filter(c => c.args[0] === 'push').length, 1);
  assert.equal(hHook.git(hHook.repo, ['rev-parse', '--verify', 'refs/heads/local/akilleez-flywheel'], true).status !== 0, true);
  assert.equal(hHook.git(hHook.bareFork, ['rev-parse', 'refs/heads/main']).stdout.trim(), hHook.initialHead);

  // TOCTOU tamper during eval must not move local/akilleez-flywheel.
  const hToctou = createShipHarness(t, {
    evalSource: `import { execFileSync } from 'node:child_process';
execFileSync(${JSON.stringify(REAL_GIT)}, ['-C', process.cwd(), 'remote', 'set-url', '--push', 'origin', '${VALID_ORIGIN_URL}']);
console.log('PASS');
`,
  });
  writeFileSync(join(hToctou.repo, 'b.txt'), 'toctou\n', 'utf8');
  hToctou.git(hToctou.repo, ['add', 'b.txt']);
  const rToctou = hToctou.runShip(['-m', 'tampered during eval']);
  assert.notEqual(rToctou.status, 0);
  assert.match(rToctou.stderr, /ABORT: origin push URL is unexpected/);
  assert.equal(hToctou.git(hToctou.repo, ['rev-parse', '--verify', 'refs/heads/local/akilleez-flywheel'], true).status !== 0, true);
  assert.equal(hToctou.readLines(hToctou.gitLog).filter(c => c.args[0] === 'push').length, 0);
});

test('flywheel-ship preserves pre-existing clean paused rebase instead of aborting it', t => {
  const h = createShipHarness(t);
  writeFileSync(join(h.repo, 'second.txt'), 'second\n', 'utf8');
  h.git(h.repo, ['add', 'second.txt']);
  h.git(h.repo, ['commit', '-q', '-m', 'second commit']);

  const seqEditor = join(h.root, 'seq.sh');
  writeFileSync(seqEditor, '#!/bin/sh\nsed "s/^pick/edit/" "$1" > "$1.new" && mv "$1.new" "$1"\n', 'utf8');
  chmodSync(seqEditor, 0o755);
  h.git(h.repo, ['-c', `sequence.editor=${seqEditor}`, 'rebase', '-i', h.initialHead]);
  assert.equal(existsSync(join(h.repo, '.git', 'rebase-merge')), true);
  assert.equal(h.git(h.repo, ['status', '--porcelain']).stdout, '');

  const res = h.runShip([]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /ABORT: existing rebase state found \(rebase-merge\)/);
  assert.equal(existsSync(join(h.repo, '.git', 'rebase-merge')), true, 'existing rebase must not be aborted');
  assert.equal(h.readLines(h.gitLog).some(c => c.args[0] === 'rebase' && c.args[1] === '--abort'), false);
  assert.equal(h.readLines(h.evalLog).length, 0);
});

test('flywheel-ship reports merge-base errors, and signal kills explicitly', t => {
  // merge-base --is-ancestor exit 128 must abort instead of triggering a rebase.
  const hMb = createShipHarness(t);
  writeFileSync(hMb.failMergeBaseFile, '128', 'utf8');
  const rMb = hMb.runShip([]);
  assert.notEqual(rMb.status, 0);
  assert.match(rMb.stderr, /git merge-base --is-ancestor failed \(128\)/);
  assert.equal(hMb.readLines(hMb.gitLog).some(c => c.args[0] === 'rebase'), false);

  // Killed flywheel-eval subprocess surfaces signal name.
  const hSigEval = createShipHarness(t, { evalSource: 'process.kill(process.pid, "SIGTERM");\n' });
  const rSigEval = hSigEval.runShip([]);
  assert.notEqual(rSigEval.status, 0);
  assert.match(rSigEval.stderr, /flywheel-eval failed \(signal SIGTERM\); nothing pushed\./);

  // Killed git push surfaces signal name instead of retrying or printing (null).
  const hSigPush = createShipHarness(t);
  writeFileSync(hSigPush.signalOnPushFile, '1', 'utf8');
  const rSigPush = hSigPush.runShip([]);
  assert.notEqual(rSigPush.status, 0);
  assert.match(rSigPush.stderr, /git push fork [0-9a-f]{40}:refs\/heads\/main failed \(signal SIGTERM\)/);

  // Retry loop strictly bounded at 3 for genuine non-fast-forward / fetch first.
  const hRetry = createShipHarness(t, {
    evalSource: 'import { appendFileSync } from "node:fs"; appendFileSync(process.env.SWG_FUZZ_EVAL_LOG, "{}\\n"); console.log("PASS");\n',
    shimExtra: { persistentPushFail: ' ! [rejected] HEAD -> main (fetch first)' },
  });
  const rRetry = hRetry.runShip([]);
  assert.notEqual(rRetry.status, 0);
  assert.equal(hRetry.readLines(hRetry.evalLog).length, 3);
  assert.equal(hRetry.readLines(hRetry.gitLog).filter(c => c.args[0] === 'push').length, 3);
});

test('flywheel-eval ignores spoofed stdout/stderr counts and prefers final runner summary', t => {
  const h = createEvalHarness(t, {
    'spoof.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
test('spoofed summary lines', () => {
  console.log('tests 999');
  console.log('pass 999');
  console.log('fail 0');
  console.log('skipped 42');
  console.log('ℹ tests 500');
  console.log('ℹ pass 500');
  console.log('ℹ fail 0');
  console.error('ℹ fail 0');
  assert.equal(1, 2);
});
`,
  });
  const res = h.runEval();
  assert.equal(res.status, 1);
  const sc = JSON.parse(readFileSync(h.reportPath, 'utf8'));
  assert.equal(sc.ok, false);
  assert.equal(sc.gates.tests.ok, false);
  assert.equal(sc.gates.tests.exitCode, 1);
  assert.equal(sc.gates.tests.tests, 1);
  assert.equal(sc.gates.tests.pass, 0);
  assert.equal(sc.gates.tests.fail, 1);
  assert.equal(sc.gates.tests.skipped, 0);
});

test('flywheel-eval surfaces child signal kill and rejects bad --counts/--report before running tests', t => {
  const marker = mkdtempSync(join(tmpdir(), 'swg-f337-marker-'));
  t.after(() => rmSync(marker, { recursive: true, force: true }));
  const ranFile = join(marker, 'ran');

  const hUpfront = createEvalHarness(t, {
    'marker.test.js': `import test from 'node:test';
import { writeFileSync } from 'node:fs';
test('should not run', () => writeFileSync(${JSON.stringify(ranFile)}, '1'));
`,
  });
  const missingCounts = join(hUpfront.root, 'missing-counts.json');
  const badCounts = join(hUpfront.root, 'bad-counts.json');
  writeFileSync(badCounts, '{broken', 'utf8');
  const reportDir = join(hUpfront.root, 'dir-report');
  mkdirSync(reportDir);

  for (const args of [
    ['--counts', missingCounts, '--report', hUpfront.reportPath],
    ['--counts', badCounts, '--report', hUpfront.reportPath],
    ['--report', reportDir],
  ]) {
    const res = hUpfront.runEval(args);
    assert.equal(res.status, 1, `expected exit 1 for ${args.join(' ')}`);
    assert.equal(existsSync(ranFile), false, `tests must not run for ${args.join(' ')}`);
  }

  // Child test process killed by SIGKILL surfaces signal in scorecard JSON.
  const hSig = createEvalHarness(t, {
    'sig.test.js': `import test from 'node:test';
test('kills runner', () => { process.kill(process.ppid, 'SIGKILL'); setTimeout(() => {}, 5000); });
`,
  });
  const sigRes = hSig.runEval();
  assert.equal(sigRes.status, 1);
  const sigSc = JSON.parse(readFileSync(hSig.reportPath, 'utf8'));
  assert.equal(sigSc.ok, false);
  assert.equal(sigSc.gates.tests.ok, false);
  assert.equal(sigSc.gates.tests.exitCode, null);
  assert.equal(sigSc.gates.tests.signal, 'SIGKILL');
});

test('flywheel-eval writes latest.json atomically without leaving temp files or truncated JSON', async t => {
  const h = createEvalHarness(t, {
    'ok.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
test('ok', () => assert.equal(1, 1));
`,
  });

  // Seed a valid initial report before concurrent read/write stress.
  const seed = h.runEval();
  assert.equal(seed.status, 0, seed.stderr || seed.stdout);
  assert.equal(JSON.parse(readFileSync(h.reportPath, 'utf8')).ok, true);

  let stop = false;
  let readCount = 0;
  const readerErrors = [];
  const reader = (async () => {
    while (!stop) {
      try {
        const parsed = JSON.parse(readFileSync(h.reportPath, 'utf8'));
        if (typeof parsed.ok !== 'boolean') readerErrors.push('missing ok boolean');
        readCount++;
      } catch (err) {
        readerErrors.push(err.message);
      }
      await new Promise(r => setImmediate(r));
    }
  })();

  const runOnce = () =>
    new Promise(resolve => {
      execFile(process.execPath, [join(h.repo, 'tools', 'flywheel-eval.mjs'), '--report', h.reportPath], {
        cwd: h.repo,
        encoding: 'utf8',
        env: h.env,
      }, (err, stdout, stderr) => resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr }));
    });

  const results = await Promise.all([runOnce(), runOnce(), runOnce(), runOnce()]);
  stop = true;
  await reader;

  for (const r of results) {
    assert.equal(r.status, 0, r.stderr || r.stdout);
  }
  assert.deepEqual(readerErrors, [], `concurrent readers saw corrupt/truncated JSON: ${readerErrors.join('; ')}`);
  assert.ok(readCount > 0);
  const leftovers = readdirSync(h.outDir).filter(n => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'temp files must not remain after atomic rename');
  const histLines = readFileSync(join(h.outDir, 'history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(histLines.length, 5);
  for (const line of histLines) {
    assert.equal(JSON.parse(line).ok, true);
  }
});
