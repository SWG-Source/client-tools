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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const shipSrc = join(repoRoot, 'tools', 'flywheel-ship.mjs');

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

const STUB_EVAL_SOURCE = `import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const logPath = process.env.SWG_CONFLICT_TEST_EVAL_LOG;
const cfgPath = process.env.SWG_CONFLICT_TEST_EVAL_CFG;
const countPath = process.env.SWG_CONFLICT_TEST_EVAL_COUNT;

let runIndex = 1;
if (countPath) {
  if (existsSync(countPath)) {
    runIndex = Number(readFileSync(countPath, 'utf8').trim()) + 1;
  }
  writeFileSync(countPath, String(runIndex), 'utf8');
}

if (logPath) {
  appendFileSync(logPath, JSON.stringify({
    runIndex,
    cwd: process.cwd(),
    env: {
      CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
      HIP_VISIBLE_DEVICES: process.env.HIP_VISIBLE_DEVICES,
      LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE,
      __GLX_VENDOR_LIBRARY_NAME: process.env.__GLX_VENDOR_LIBRARY_NAME,
    },
  }) + '\\n', 'utf8');
}

if (cfgPath && existsSync(cfgPath)) {
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  if (cfg.tamperOnRun === runIndex && Array.isArray(cfg.tamperGitArgs)) {
    for (const args of cfg.tamperGitArgs) {
      const r = spawnSync(cfg.realGit, ['-C', process.cwd(), ...args], {
        encoding: 'utf8',
        env: process.env,
      });
      if (r.status !== 0) {
        process.stderr.write('stub eval tamper failed: ' + (r.stderr || '') + '\\n');
        process.exit(97);
      }
    }
  }
  if (cfg.failOnRun === runIndex) {
    process.stdout.write('stub eval: FAIL on run ' + runIndex + '\\n');
    process.stderr.write('stub eval stderr: simulated failure on run ' + runIndex + '\\n');
    process.exit(1);
  }
}

process.stdout.write('stub eval: PASS (run ' + runIndex + ')\\n');
`;

// Tracing + fail-closed git shim.
// - Never permits any push to origin or real GitHub.
// - Redirects fetch/push on `fork` to a local bare repo via url.<bareFork>.insteadOf.
// - Optionally advances the REAL bare fork from a sibling clone right before
//   `git push fork <sha>:refs/heads/main`, so git itself rejects with a real non-fast-forward.
const GIT_SHIM_SOURCE = `import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(process.env.SWG_CONFLICT_TEST_SHIM_CFG, 'utf8'));
const args = process.argv.slice(2);
const sub = args[0];

if (cfg.logFile) {
  appendFileSync(cfg.logFile, JSON.stringify({ args }) + '\\n', 'utf8');
}

// Hard fail-closed guard: block any push to origin or real GitHub.
if (sub === 'push' && (args.includes('origin') || args.some(a => /github\\.com/i.test(a)))) {
  process.stderr.write('SHIM BLOCKED: refusing push to origin or GitHub: ' + args.join(' ') + '\\n');
  process.exit(99);
}

const isForkNetwork = (sub === 'fetch' || sub === 'push') && args[1] === 'fork';

if (sub === 'push' && args[1] === 'fork' && (args[2] || '').endsWith(':refs/heads/main')) {
  if (cfg.raceQueueFile && existsSync(cfg.raceQueueFile)) {
    const queue = JSON.parse(readFileSync(cfg.raceQueueFile, 'utf8'));
    if (queue.length > 0) {
      const next = queue.shift();
      writeFileSync(cfg.raceQueueFile, JSON.stringify(queue), 'utf8');
      const target = join(cfg.siblingClone, next.file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, next.content, 'utf8');
      for (const gargs of [
        ['add', '--', next.file],
        ['commit', '-q', '-m', next.msg],
        ['push', cfg.bareFork, 'HEAD:refs/heads/main'],
      ]) {
        const r = spawnSync(cfg.realGit, ['-C', cfg.siblingClone, ...gargs], {
          encoding: 'utf8',
          env: process.env,
        });
        if (r.status !== 0) {
          process.stderr.write('SHIM sibling advance failed: ' + (r.stderr || r.stdout || '') + '\\n');
          process.exit(98);
        }
      }
      const peerSha = spawnSync(cfg.realGit, ['-C', cfg.siblingClone, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
        env: process.env,
      }).stdout.trim();
      if (cfg.peerLogFile) {
        appendFileSync(cfg.peerLogFile, JSON.stringify({ file: next.file, msg: next.msg, sha: peerSha }) + '\\n', 'utf8');
      }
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

function readJsonLines(path) {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8').trim();
  return text ? text.split(/\r?\n/).map(line => JSON.parse(line)) : [];
}

function assertCleanRepoState(runGit, repo) {
  assert.equal(existsSync(join(repo, '.git', 'rebase-merge')), false, 'rebase-merge directory must not remain');
  assert.equal(existsSync(join(repo, '.git', 'rebase-apply')), false, 'rebase-apply directory must not remain');
  assert.equal(existsSync(join(repo, '.git', 'MERGE_HEAD')), false, 'MERGE_HEAD must not remain');
  assert.equal(runGit(repo, ['status', '--porcelain']), '', 'working tree must be clean');
}

function assertNoOriginPush(gitCalls, bareOrigin, initialHead, runGit) {
  const pushCalls = gitCalls.filter(c => c.args[0] === 'push');
  const originPushes = pushCalls.filter(
    c => c.args.includes('origin') || c.args.some(a => /github\.com/i.test(a)),
  );
  assert.equal(originPushes.length, 0, `unexpected push to origin/GitHub: ${JSON.stringify(originPushes)}`);
  assert.equal(runGit(bareOrigin, ['rev-parse', 'refs/heads/main']), initialHead, 'bare origin must remain untouched');
}

const SIMPLE_CFG_VALUE = /^[A-Za-z0-9._:/@+-]+$/;
let conflictTemplateRoot;
let conflictTemplateOrigin;
let conflictTemplateFork;
let conflictTemplateRepo;
let conflictTemplateSibling;
let conflictTemplateHead;
let conflictTemplateRepoConfig;

before(() => {
  conflictTemplateRoot = mkdtempSync(join(tmpdir(), 'swg-ship-conflicts-tpl-'));
  const emptyCfg = join(conflictTemplateRoot, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  conflictTemplateOrigin = join(conflictTemplateRoot, 'origin.git');
  conflictTemplateFork = join(conflictTemplateRoot, 'fork.git');
  conflictTemplateRepo = join(conflictTemplateRoot, 'repo');
  conflictTemplateSibling = join(conflictTemplateRoot, 'sibling');
  mkdirSync(conflictTemplateOrigin, { recursive: true });
  mkdirSync(conflictTemplateFork, { recursive: true });
  mkdirSync(join(conflictTemplateRepo, 'tools'), { recursive: true });

  const tplEnv = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const runTplGit = (cwd, args) => {
    const res = spawnSync(REAL_GIT, ['-C', cwd, ...args], { encoding: 'utf8', env: tplEnv });
    assert.equal(res.status, 0, `template git ${args.join(' ')} failed:\n${res.stdout}\n${res.stderr}`);
    return (res.stdout || '').trim();
  };

  runTplGit(conflictTemplateOrigin, ['init', '-q', '--bare', '-b', 'main']);
  runTplGit(conflictTemplateFork, ['init', '-q', '--bare', '-b', 'main']);

  copyFileSync(shipSrc, join(conflictTemplateRepo, 'tools', 'flywheel-ship.mjs'));
  writeFileSync(join(conflictTemplateRepo, 'tools', 'flywheel-eval.mjs'), STUB_EVAL_SOURCE, 'utf8');
  writeFileSync(join(conflictTemplateRepo, 'README.md'), 'line 1\nline 2\n', 'utf8');

  runTplGit(conflictTemplateRepo, ['init', '-q', '-b', 'work-branch']);
  runTplGit(conflictTemplateRepo, ['config', 'user.name', 'Conflict Test']);
  runTplGit(conflictTemplateRepo, ['config', 'user.email', 'conflict-test@example.invalid']);
  runTplGit(conflictTemplateRepo, ['config', 'commit.gpgSign', 'false']);
  runTplGit(conflictTemplateRepo, ['config', 'core.hooksPath', '/dev/null']);
  runTplGit(conflictTemplateRepo, ['add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs']);
  runTplGit(conflictTemplateRepo, ['commit', '-q', '-m', 'initial seed']);

  conflictTemplateHead = runTplGit(conflictTemplateRepo, ['rev-parse', 'HEAD']);
  runTplGit(conflictTemplateRepo, ['push', '-q', conflictTemplateOrigin, `${conflictTemplateHead}:refs/heads/main`]);
  runTplGit(conflictTemplateRepo, ['push', '-q', conflictTemplateFork, `${conflictTemplateHead}:refs/heads/main`]);
  runTplGit(conflictTemplateRepo, ['push', '-q', conflictTemplateFork, `${conflictTemplateHead}:refs/heads/work-branch`]);
  conflictTemplateRepoConfig = readFileSync(join(conflictTemplateRepo, '.git', 'config'), 'utf8');

  runTplGit(conflictTemplateRoot, ['clone', '-q', '--branch', 'main', conflictTemplateFork, conflictTemplateSibling]);
  runTplGit(conflictTemplateSibling, ['config', 'user.name', 'Fork Peer']);
  runTplGit(conflictTemplateSibling, ['config', 'user.email', 'peer@example.invalid']);
  runTplGit(conflictTemplateSibling, ['config', 'commit.gpgSign', 'false']);
  runTplGit(conflictTemplateSibling, ['config', 'core.hooksPath', '/dev/null']);
});

after(() => {
  if (conflictTemplateRoot) rmSync(conflictTemplateRoot, { recursive: true, force: true });
});

function createConflictHarness(t, {
  originUrl = VALID_ORIGIN_URL,
  originPushUrl = 'no_push',
  extraOriginPushUrls = [],
  forkUrl = VALID_FORK_URL,
  forkPushUrl = null,
  includeFork = true,
  withSibling = true,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'swg-ship-conflicts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const emptyCfg = join(dir, 'empty.gitconfig');
  const bareOrigin = join(dir, 'origin.git');
  const bareFork = join(dir, 'fork.git');
  const repo = join(dir, 'repo');
  const siblingClone = join(dir, 'sibling');
  const binDir = join(dir, 'bin');
  const evalLog = join(dir, 'eval.jsonl');
  const evalCfg = join(dir, 'eval-cfg.json');
  const evalCount = join(dir, 'eval-count.txt');
  const gitLog = join(dir, 'git.jsonl');
  const peerLog = join(dir, 'peers.jsonl');
  const raceQueueFile = join(dir, 'race-queue.json');
  const shimCfgPath = join(dir, 'shim.json');
  const shimScriptPath = join(dir, 'git-shim.mjs');

  writeFileSync(emptyCfg, '', 'utf8');
  mkdirSync(binDir, { recursive: true });
  cpSync(conflictTemplateOrigin, bareOrigin, { recursive: true });
  cpSync(conflictTemplateFork, bareFork, { recursive: true });
  cpSync(conflictTemplateRepo, repo, { recursive: true });

  const baseEnv = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };

  function runGit(cwd, args) {
    const res = spawnSync(REAL_GIT, ['-C', cwd, ...args], {
      encoding: 'utf8',
      env: baseEnv,
    });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed in ${cwd}:\n${res.stdout}\n${res.stderr}`);
    return (res.stdout || '').trim();
  }

  const initialHead = conflictTemplateHead;

  const canDirectConfig =
    (originUrl === null || SIMPLE_CFG_VALUE.test(originUrl)) &&
    (originPushUrl === null || SIMPLE_CFG_VALUE.test(originPushUrl)) &&
    extraOriginPushUrls.every(u => SIMPLE_CFG_VALUE.test(u)) &&
    (!includeFork || (SIMPLE_CFG_VALUE.test(forkUrl) && (forkPushUrl === null || SIMPLE_CFG_VALUE.test(forkPushUrl))));

  if (canDirectConfig) {
    const blocks = [conflictTemplateRepoConfig.trimEnd()];
    if (originUrl !== null) {
      const pushLines = [];
      if (originPushUrl !== null) pushLines.push(`\tpushurl = ${originPushUrl}`);
      for (const extra of extraOriginPushUrls) pushLines.push(`\tpushurl = ${extra}`);
      blocks.push(`[remote "origin"]\n\turl = ${originUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*${pushLines.length ? `\n${pushLines.join('\n')}` : ''}`);
    }
    if (includeFork) {
      blocks.push(`[remote "fork"]\n\turl = ${forkUrl}\n\tfetch = +refs/heads/*:refs/remotes/fork/*${forkPushUrl !== null ? `\n\tpushurl = ${forkPushUrl}` : ''}`);
      const forkRefsDir = join(repo, '.git', 'refs', 'remotes', 'fork');
      mkdirSync(forkRefsDir, { recursive: true });
      writeFileSync(join(forkRefsDir, 'main'), `${initialHead}\n`, 'utf8');
      writeFileSync(join(forkRefsDir, 'work-branch'), `${initialHead}\n`, 'utf8');
    }
    writeFileSync(join(repo, '.git', 'config'), `${blocks.join('\n')}\n`, 'utf8');
  } else {
    if (originUrl !== null) {
      runGit(repo, ['remote', 'add', 'origin', originUrl]);
      if (originPushUrl !== null) {
        runGit(repo, ['remote', 'set-url', '--push', 'origin', originPushUrl]);
      }
      for (const extra of extraOriginPushUrls) {
        runGit(repo, ['remote', 'set-url', '--add', '--push', 'origin', extra]);
      }
    }
    if (includeFork) {
      runGit(repo, ['remote', 'add', 'fork', forkUrl]);
      if (forkPushUrl !== null) {
        runGit(repo, ['remote', 'set-url', '--push', 'fork', forkPushUrl]);
      }
      runGit(repo, ['update-ref', 'refs/remotes/fork/main', initialHead]);
      runGit(repo, ['update-ref', 'refs/remotes/fork/work-branch', initialHead]);
    }
  }

  if (withSibling) {
    cpSync(conflictTemplateSibling, siblingClone, { recursive: true });
    if (SIMPLE_CFG_VALUE.test(bareFork)) {
      const siblingCfgPath = join(siblingClone, '.git', 'config');
      const siblingCfg = readFileSync(siblingCfgPath, 'utf8');
      writeFileSync(siblingCfgPath, siblingCfg.replace(`url = ${conflictTemplateFork}`, `url = ${bareFork}`), 'utf8');
    } else {
      runGit(siblingClone, ['remote', 'set-url', 'origin', bareFork]);
    }
  }

  writeFileSync(shimCfgPath, JSON.stringify({
    realGit: REAL_GIT,
    bareFork,
    forkUrl,
    logFile: gitLog,
    peerLogFile: peerLog,
    raceQueueFile,
    siblingClone,
  }), 'utf8');
  writeFileSync(shimScriptPath, GIT_SHIM_SOURCE, 'utf8');

  const wrapper = join(binDir, 'git');
  writeFileSync(wrapper, `#!/bin/sh\ncase "$1" in\n  rev-parse|status|diff|symbolic-ref|config|remote|cat-file|ls-files|log|show|branch|check-ignore|update-ref|add|show-ref|rev-list)\n    exec "${REAL_GIT}" "$@" ;;\nesac\nexec "${process.execPath}" "${shimScriptPath}" "$@"\n`, 'utf8');
  chmodSync(wrapper, 0o755);

  function setRaceQueue(items) {
    writeFileSync(raceQueueFile, JSON.stringify(items), 'utf8');
  }

  function setEvalCfg(cfg) {
    writeFileSync(evalCfg, JSON.stringify({ realGit: REAL_GIT, ...cfg }), 'utf8');
  }

  function commitInSibling(file, content, msg) {
    const target = join(siblingClone, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    runGit(siblingClone, ['add', '--', file]);
    runGit(siblingClone, ['commit', '-q', '-m', msg]);
    runGit(siblingClone, ['push', '-q', bareFork, 'HEAD:refs/heads/main']);
    return runGit(siblingClone, ['rev-parse', 'HEAD']);
  }

  function runShip(args = []) {
    return spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...baseEnv,
        PATH: `${binDir}:${process.env.PATH || ''}`,
        SWG_CONFLICT_TEST_SHIM_CFG: shimCfgPath,
        SWG_CONFLICT_TEST_EVAL_LOG: evalLog,
        SWG_CONFLICT_TEST_EVAL_CFG: evalCfg,
        SWG_CONFLICT_TEST_EVAL_COUNT: evalCount,
      },
    });
  }

  return {
    repo,
    bareOrigin,
    bareFork,
    siblingClone,
    initialHead,
    evalLog,
    gitLog,
    peerLog,
    runGit,
    setRaceQueue,
    setEvalCfg,
    commitInSibling,
    runShip,
  };
}

test('real non-fast-forward race against bare fork succeeds on attempt 2 with zero push to origin', t => {
  const h = createConflictHarness(t);
  h.setRaceQueue([
    { file: 'peer-race.txt', content: 'concurrent peer advance\n', msg: 'peer: concurrent advance' },
  ]);

  writeFileSync(join(h.repo, 'local-work.txt'), 'local change\n', 'utf8');
  h.runGit(h.repo, ['add', '--', 'local-work.txt']);

  const res = h.runShip(['-m', 'local: survive non-ff race']);
  assert.equal(res.status, 0, `expected exit 0:\n${res.stdout}\n${res.stderr}`);

  const shippedHead = h.runGit(h.repo, ['rev-parse', 'HEAD']);
  const peers = readJsonLines(h.peerLog);
  assert.equal(peers.length, 1);

  assert.match(
    res.stdout,
    new RegExp(`flywheel:ship: PUSHED ${shippedHead.slice(0, 7)} -> fork/main \\(rebased=true, attempts=2, origin=no_push\\)`),
  );
  assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), shippedHead);
  assert.equal(h.runGit(h.repo, ['rev-parse', 'refs/heads/local/akilleez-flywheel']), shippedHead);
  // Real rebase incorporated the peer commit as an ancestor of shippedHead.
  h.runGit(h.repo, ['merge-base', '--is-ancestor', peers[0].sha, shippedHead]);
  assert.equal(existsSync(join(h.repo, 'peer-race.txt')), true);
  assert.equal(existsSync(join(h.repo, 'local-work.txt')), true);
  assertCleanRepoState(h.runGit, h.repo);

  const evals = readJsonLines(h.evalLog);
  assert.equal(evals.length, 2);
  for (const ev of evals) {
    assert.deepEqual(ev.env, {
      CUDA_VISIBLE_DEVICES: '',
      HIP_VISIBLE_DEVICES: '',
      LIBGL_ALWAYS_SOFTWARE: '1',
      __GLX_VENDOR_LIBRARY_NAME: 'mesa',
    });
  }

  const gitCalls = readJsonLines(h.gitLog);
  assertNoOriginPush(gitCalls, h.bareOrigin, h.initialHead, h.runGit);
  const pushCalls = gitCalls.filter(c => c.args[0] === 'push');
  assert.equal(pushCalls.filter(c => (c.args[2] || '').endsWith(':refs/heads/main')).length, 2);
});

test('two consecutive real non-fast-forward races succeed on attempt 3 with zero push to origin', t => {
  const h = createConflictHarness(t);
  h.setRaceQueue([
    { file: 'peer-1.txt', content: 'first concurrent advance\n', msg: 'peer: advance 1' },
    { file: 'peer-2.txt', content: 'second concurrent advance\n', msg: 'peer: advance 2' },
  ]);

  writeFileSync(join(h.repo, 'local-3.txt'), 'attempt 3 wins\n', 'utf8');
  h.runGit(h.repo, ['add', '--', 'local-3.txt']);

  const res = h.runShip(['-m', 'local: survive double race']);
  assert.equal(res.status, 0, `expected exit 0:\n${res.stdout}\n${res.stderr}`);

  const shippedHead = h.runGit(h.repo, ['rev-parse', 'HEAD']);
  const peers = readJsonLines(h.peerLog);
  assert.equal(peers.length, 2);
  for (const peer of peers) {
    h.runGit(h.repo, ['merge-base', '--is-ancestor', peer.sha, shippedHead]);
  }
  assert.match(res.stdout, /rebased=true, attempts=3, origin=no_push/);
  assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), shippedHead);
  assert.equal(readJsonLines(h.evalLog).length, 3);
  assertCleanRepoState(h.runGit, h.repo);

  const gitCalls = readJsonLines(h.gitLog);
  assertNoOriginPush(gitCalls, h.bareOrigin, h.initialHead, h.runGit);
  assert.equal(gitCalls.filter(c => c.args[0] === 'push' && (c.args[2] || '').endsWith(':refs/heads/main')).length, 3);
});

test('retry-path rebase conflict after real non-fast-forward aborts cleanly and leaves origin untouched', t => {
  const h = createConflictHarness(t);
  h.setRaceQueue([
    { file: 'README.md', content: 'PEER RETRY CONFLICT\nline 2\n', msg: 'peer: conflicting edit' },
  ]);

  writeFileSync(join(h.repo, 'README.md'), 'LOCAL RETRY EDIT\nline 2\n', 'utf8');
  h.runGit(h.repo, ['add', '--', 'README.md']);

  const res = h.runShip(['-m', 'local: conflicting retry edit']);
  assert.notEqual(res.status, 0, 'retry rebase conflict must exit non-zero');
  assert.match(res.stderr, /Retry rebase onto fork\/main failed/);
  assert.match(res.stderr, /CONFLICT \(content\): Merge conflict in README\.md/);

  const peers = readJsonLines(h.peerLog);
  assert.equal(peers.length, 1);

  assertCleanRepoState(h.runGit, h.repo);
  assert.equal(h.runGit(h.repo, ['branch', '--show-current']), 'work-branch');
  const localContent = readFileSync(join(h.repo, 'README.md'), 'utf8');
  assert.equal(localContent, 'LOCAL RETRY EDIT\nline 2\n');
  assert.doesNotMatch(localContent, /<<<<<<<|=======|>>>>>>>/);

  // Only the initial eval ran; eval must not rerun after a failed retry rebase.
  assert.equal(readJsonLines(h.evalLog).length, 1);

  const gitCalls = readJsonLines(h.gitLog);
  assertNoOriginPush(gitCalls, h.bareOrigin, h.initialHead, h.runGit);
  assert.equal(gitCalls.some(c => c.args[0] === 'rebase' && c.args[1] === '--abort'), true);
  // Exactly one push attempted (the rejected fork/main push on attempt 1); no work-branch push.
  const pushCalls = gitCalls.filter(c => c.args[0] === 'push');
  assert.equal(pushCalls.length, 1);
  assert.match(pushCalls[0].args[2], /:refs\/heads\/main$/);

  assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), peers[0].sha);
});

test('initial rebase conflict aborts cleanly, preserves local commit without markers, and never pushes', t => {
  const h = createConflictHarness(t);
  const peerHead = h.commitInSibling('README.md', 'PEER INITIAL CONFLICT\nline 2\n', 'peer: initial conflict');

  writeFileSync(join(h.repo, 'README.md'), 'LOCAL INITIAL EDIT\nline 2\n', 'utf8');
  h.runGit(h.repo, ['add', '--', 'README.md']);

  const res = h.runShip(['-m', 'local: initial conflict']);
  assert.notEqual(res.status, 0, 'initial rebase conflict must exit non-zero');
  assert.match(res.stderr, /Rebase onto fork\/main failed/);
  assert.match(res.stderr, /CONFLICT \(content\): Merge conflict in README\.md/);

  assertCleanRepoState(h.runGit, h.repo);
  assert.equal(h.runGit(h.repo, ['branch', '--show-current']), 'work-branch');
  const localContent = readFileSync(join(h.repo, 'README.md'), 'utf8');
  assert.equal(localContent, 'LOCAL INITIAL EDIT\nline 2\n');
  assert.doesNotMatch(localContent, /<<<<<<<|=======|>>>>>>>/);

  assert.equal(readJsonLines(h.evalLog).length, 0);

  const gitCalls = readJsonLines(h.gitLog);
  assert.equal(gitCalls.some(c => c.args[0] === 'rebase' && c.args[1] === '--abort'), true);
  assert.equal(gitCalls.filter(c => c.args[0] === 'push').length, 0, 'zero git push calls expected on initial rebase conflict');
  assertNoOriginPush(gitCalls, h.bareOrigin, h.initialHead, h.runGit);

  assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), peerHead);
});

test('retry-path eval failure after clean race rebase stops without pushing again', t => {
  const h = createConflictHarness(t);
  h.setRaceQueue([
    { file: 'peer-eval.txt', content: 'peer ok\n', msg: 'peer: advance before retry eval fail' },
  ]);
  h.setEvalCfg({ failOnRun: 2 });

  writeFileSync(join(h.repo, 'local-eval.txt'), 'fails retry eval\n', 'utf8');
  h.runGit(h.repo, ['add', '--', 'local-eval.txt']);

  const res = h.runShip(['-m', 'local: retry eval failure']);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /flywheel-eval failed on retry \(1\); nothing pushed\./);
  assert.match(res.stdout, /stub eval: FAIL on run 2/);

  const peers = readJsonLines(h.peerLog);
  assert.equal(peers.length, 1);
  assert.equal(readJsonLines(h.evalLog).length, 2);
  assertCleanRepoState(h.runGit, h.repo);
  assert.equal(existsSync(join(h.repo, 'peer-eval.txt')), true);

  const gitCalls = readJsonLines(h.gitLog);
  assertNoOriginPush(gitCalls, h.bareOrigin, h.initialHead, h.runGit);
  const pushCalls = gitCalls.filter(c => c.args[0] === 'push');
  assert.equal(pushCalls.length, 1, 'must not push again after retry eval fails');
  assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), peers[0].sha);
});

test('remote-guard refusals (initial and pre-push TOCTOU) never invoke git push', t => {
  // Note: tools/flywheel-ship.mjs does not implement a --dry-run flag;
  // remote-guard checks must still refuse before any push even when --dry-run is passed.
  const initialCases = [
    {
      label: 'unlocked origin push URL',
      opts: { originPushUrl: VALID_ORIGIN_URL },
      args: [],
      errRe: /ABORT: origin push URL is unexpected, expected no_push/,
    },
    {
      label: 'unlocked origin push URL with --dry-run',
      opts: { originPushUrl: VALID_ORIGIN_URL },
      args: ['--dry-run'],
      errRe: /ABORT: origin push URL is unexpected, expected no_push/,
    },
    {
      label: 'multiple origin push URLs',
      opts: { originPushUrl: 'no_push', extraOriginPushUrls: ['https://example.invalid/extra.git'] },
      args: [],
      errRe: /ABORT: origin push URL is unexpected, expected no_push/,
    },
    {
      label: 'missing fork remote',
      opts: { includeFork: false },
      args: [],
      errRe: /ABORT: fork push URL is missing or unexpected/,
    },
    {
      label: 'unexpected fork push URL',
      opts: { forkPushUrl: 'https://github.com/Akilleez-QA/other-repo.git' },
      args: [],
      errRe: /ABORT: fork push URL is missing or unexpected/,
    },
  ];

  for (const c of initialCases) {
    const h = createConflictHarness(t, { ...c.opts, withSibling: false });
    const res = h.runShip(c.args);
    assert.notEqual(res.status, 0, `${c.label}: expected non-zero exit`);
    assert.match(res.stderr, c.errRe, c.label);
    assert.equal(readJsonLines(h.evalLog).length, 0, `${c.label}: eval must not run`);

    const gitCalls = readJsonLines(h.gitLog);
    assert.equal(
      gitCalls.filter(g => g.args[0] === 'push' || g.args[0] === 'fetch' || g.args[0] === 'commit').length,
      0,
      `${c.label}: must not invoke push, fetch, or commit`,
    );
    assert.equal(h.runGit(h.repo, ['rev-parse', 'HEAD']), h.initialHead);
    assert.equal(h.runGit(h.bareOrigin, ['rev-parse', 'refs/heads/main']), h.initialHead);
    assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), h.initialHead);
  }

  // Pre-push TOCTOU guard: remote tampered during flywheel-eval.mjs before git push fork executes.
  const toctouCases = [
    {
      label: 'origin unlocked during eval',
      tamperGitArgs: [['remote', 'set-url', '--push', 'origin', VALID_ORIGIN_URL]],
      errRe: /ABORT: origin push URL is unexpected, expected no_push/,
    },
    {
      label: 'fork push URL redirected during eval',
      tamperGitArgs: [['remote', 'set-url', '--push', 'fork', 'https://github.com/Akilleez-QA/other-repo.git']],
      errRe: /ABORT: fork push URL is missing or unexpected/,
    },
  ];

  for (const c of toctouCases) {
    const h = createConflictHarness(t, { withSibling: false });
    h.setEvalCfg({ tamperOnRun: 1, tamperGitArgs: c.tamperGitArgs });

    const res = h.runShip([]);
    assert.notEqual(res.status, 0, `${c.label}: expected non-zero exit`);
    assert.match(res.stderr, c.errRe, c.label);
    assert.equal(readJsonLines(h.evalLog).length, 1, `${c.label}: expected single eval run`);

    const gitCalls = readJsonLines(h.gitLog);
    assert.equal(gitCalls.filter(g => g.args[0] === 'push').length, 0, `${c.label}: TOCTOU guard must block git push`);
    assert.equal(h.runGit(h.bareOrigin, ['rev-parse', 'refs/heads/main']), h.initialHead);
    assert.equal(h.runGit(h.bareFork, ['rev-parse', 'refs/heads/main']), h.initialHead);
  }
});
