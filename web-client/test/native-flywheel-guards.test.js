import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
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
import {
  checkForkRemote,
  checkOriginRemote,
  checkOwnFiles,
  checkSyntax,
  checkTrackedSecretsAndTres,
  runDoctor,
} from '../tools/flywheel-doctor.mjs';
import {
  checkOriginGuard,
  formatDuration,
  formatMarkdownSummary,
  formatTimestamp,
  parseHistory,
} from '../tools/flywheel-summary.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const doctorScript = join(repoRoot, 'tools', 'flywheel-doctor.mjs');
const summaryScript = join(repoRoot, 'tools', 'flywheel-summary.mjs');
const shipScript = join(repoRoot, 'tools', 'flywheel-ship.mjs');

const VALID_ORIGIN = 'https://github.com/Cekis/swg-web-client.git';
const VALID_FORK = 'https://github.com/Akilleez-QA/swg-web-client.git';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: CPU_ENV });
  if (res.status !== 0 || !(res.stdout || '').trim()) {
    throw Error(`Could not locate git binary: ${res.stderr}`);
  }
  return res.stdout.trim();
})();

const STUB_EVAL_SOURCE = `import { appendFileSync } from 'node:fs';
if (process.env.SWG_GUARD_TEST_EVAL_LOG) {
  appendFileSync(process.env.SWG_GUARD_TEST_EVAL_LOG, JSON.stringify({
    cwd: process.cwd(),
    cuda: process.env.CUDA_VISIBLE_DEVICES,
    hip: process.env.HIP_VISIBLE_DEVICES,
    sw: process.env.LIBGL_ALWAYS_SOFTWARE,
    glx: process.env.__GLX_VENDOR_LIBRARY_NAME,
  }) + '\\n', 'utf8');
}
process.stdout.write('stub eval: PASS\\n');
`;

const GIT_SHIM_SOURCE = `import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(process.env.SWG_GUARD_TEST_SHIM_CFG, 'utf8'));
const args = process.argv.slice(2);
if (cfg.logFile) {
  appendFileSync(cfg.logFile, JSON.stringify({ args }) + '\\n', 'utf8');
}
const sub = args[0];
// Hard fail-closed guard: never push to origin or real GitHub.
if (sub === 'push' && (args.includes('origin') || args.some(a => /github\\.com/i.test(a)))) {
  process.stderr.write('SHIM BLOCKED: refusing push to origin or GitHub: ' + args.join(' ') + '\\n');
  process.exit(99);
}
const isForkNetwork = (sub === 'fetch' || sub === 'push') && args[1] === 'fork';
const finalArgs = isForkNetwork
  ? ['-c', \`url.\${cfg.bareFork}.insteadOf=\${cfg.forkUrl}\`, ...args]
  : args;
const res = spawnSync(cfg.realGit, finalArgs, { stdio: 'inherit', env: process.env });
process.exit(res.status ?? 1);
`;

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const emptyCfg = join(dir, '.empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  return { dir, emptyCfg };
}

function hermeticEnv(emptyCfg, extra = {}) {
  return {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    ...extra,
  };
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function readJsonLines(path) {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8').trim();
  return text ? text.split(/\r?\n/).map(line => JSON.parse(line)) : [];
}

function createRepo(t, {
  prefix = 'swg-guards-',
  branch = 'work-branch',
  originUrl = VALID_ORIGIN,
  originPush = 'no_push',
  forkUrl = VALID_FORK,
  forkPush = null,
  commit = true,
  withDoctorFiles = true,
  withShipCopy = false,
} = {}) {
  const { dir, emptyCfg } = makeTempDir(t, prefix);
  const root = join(dir, 'repo');
  mkdirSync(root, { recursive: true });
  const env = hermeticEnv(emptyCfg);

  const git = (...args) =>
    execFileSync(REAL_GIT, ['-C', root, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  if (withDoctorFiles) {
    writeRel(root, 'lib/native-app.js', `
const OWN = new Map([
  ['native-audio-zones.mjs', ['native/audio-zones.mjs', 'text/javascript']],
  ['native-boot.mjs', ['native/boot.mjs', 'text/javascript']],
  ['native.css', ['native/native.css', 'text/css']],
]);
export { OWN };
`);
    writeRel(root, 'public/native/audio-zones.mjs', 'export function initAudioZones() { return true; }\n');
    writeRel(root, 'public/native/boot.mjs', 'export function boot() { return { ok: true }; }\n');
    writeRel(root, 'public/native/native.css', '#stage { position: relative; width: 100%; height: 100vh; }\n');
    writeRel(root, 'tools/helper.mjs', 'export const ok = true;\n');
  } else {
    writeRel(root, 'README.md', 'seed line 1\nseed line 2\n');
  }

  if (withShipCopy) {
    mkdirSync(join(root, 'tools'), { recursive: true });
    copyFileSync(shipScript, join(root, 'tools', 'flywheel-ship.mjs'));
    writeRel(root, 'tools/flywheel-eval.mjs', STUB_EVAL_SOURCE);
  }

  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Guard Test');
  git('config', 'user.email', 'guards@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');

  let initialHead = null;
  if (commit) {
    git('add', '-A');
    git('commit', '-q', '-m', 'seed fixture');
    initialHead = git('rev-parse', 'HEAD').trim();
  }

  if (originUrl !== null) {
    git('remote', 'add', 'origin', originUrl);
    if (originPush !== null) {
      git('remote', 'set-url', '--push', 'origin', originPush);
    }
  }
  if (forkUrl !== null) {
    git('remote', 'add', 'fork', forkUrl);
    if (forkPush !== null) {
      git('remote', 'set-url', '--push', 'fork', forkPush);
    }
  }

  const evalLog = join(dir, 'eval.jsonl');
  const runShip = (args = [], extraEnv = {}) =>
    spawnSync(process.execPath, [join(root, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: hermeticEnv(emptyCfg, { SWG_GUARD_TEST_EVAL_LOG: evalLog, ...extraEnv }),
    });

  return { dir, root, emptyCfg, env, git, initialHead, evalLog, runShip };
}

function createBareForkHarness(t, opts = {}) {
  const fx = createRepo(t, { withDoctorFiles: false, withShipCopy: true, ...opts });
  const bareFork = join(fx.dir, 'fork.git');
  const sibling = join(fx.dir, 'sibling');
  const binDir = join(fx.dir, 'bin');
  const gitLog = join(fx.dir, 'git.jsonl');
  const shimCfgPath = join(fx.dir, 'shim.json');
  const shimScriptPath = join(fx.dir, 'git-shim.mjs');
  mkdirSync(bareFork, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const runGit = (cwd, ...args) =>
    execFileSync(REAL_GIT, ['-C', cwd, ...args], {
      encoding: 'utf8',
      env: fx.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  runGit(bareFork, 'init', '--bare', '-b', 'main');
  fx.git('push', bareFork, `${fx.initialHead}:refs/heads/main`);
  fx.git('push', bareFork, `${fx.initialHead}:refs/heads/work-branch`);
  fx.git('update-ref', 'refs/remotes/fork/main', fx.initialHead);
  fx.git('update-ref', 'refs/remotes/fork/work-branch', fx.initialHead);

  runGit(fx.dir, 'clone', '--branch', 'main', bareFork, sibling);
  runGit(sibling, 'config', 'user.name', 'Peer');
  runGit(sibling, 'config', 'user.email', 'peer@example.invalid');
  runGit(sibling, 'config', 'commit.gpgSign', 'false');

  writeFileSync(shimCfgPath, JSON.stringify({
    realGit: REAL_GIT,
    bareFork,
    forkUrl: opts.forkUrl ?? VALID_FORK,
    logFile: gitLog,
  }), 'utf8');
  writeFileSync(shimScriptPath, GIT_SHIM_SOURCE, 'utf8');
  const wrapper = join(binDir, 'git');
  writeFileSync(wrapper, `#!/bin/sh\ncase "$1" in\n  rev-parse|status|diff|symbolic-ref|config|remote|cat-file|ls-files|log|show|branch|check-ignore|update-ref|add|show-ref|rev-list)\n    exec "${REAL_GIT}" "$@" ;;\nesac\nexec "${process.execPath}" "${shimScriptPath}" "$@"\n`, 'utf8');
  chmodSync(wrapper, 0o755);

  const runShipShimmed = (args = []) =>
    fx.runShip(args, {
      PATH: `${binDir}:${process.env.PATH || ''}`,
      SWG_GUARD_TEST_SHIM_CFG: shimCfgPath,
    });

  return { ...fx, bareFork, sibling, gitLog, runGit, runShipShimmed };
}

function sampleHistory() {
  return [
    {
      timestamp: '2026-12-21T17:00:00.000Z',
      ok: true,
      head: '1111111',
      branch: 'work-branch',
      tests: 100,
      pass: 98,
      fail: 0,
      skipped: 2,
      durationMs: 1200,
      nativeProbeOk: true,
      remotesOk: true,
    },
    {
      timestamp: '2026-12-21T17:05:00.000Z',
      ok: true,
      head: '2222222',
      branch: 'work-branch',
      tests: 105,
      pass: 103,
      fail: 0,
      skipped: 2,
      durationMs: 2450,
      nativeProbeOk: true,
      remotesOk: true,
    },
    {
      timestamp: '2026-12-21T17:10:00.000Z',
      ok: false,
      head: '3333333',
      branch: 'work-branch',
      tests: 104,
      pass: 101,
      fail: 1,
      skipped: 2,
      durationMs: 61500,
      nativeProbeOk: false,
      remotesOk: false,
    },
  ];
}

test('origin != no_push rejects case variance, whitespace, duplicate no_push, and fork URL on origin', t => {
  const cases = [
    { label: 'uppercase NO_PUSH', pushUrls: ['NO_PUSH'], docState: 'other', sumMulti: false, remotesOk: false },
    { label: 'trailing space', pushUrls: ['no_push '], docState: 'other', sumMulti: false, remotesOk: false },
    { label: 'leading space', pushUrls: [' no_push'], docState: 'other', sumMulti: false, remotesOk: false },
    { label: 'duplicate no_push', pushUrls: ['no_push', 'no_push'], docState: 'multiple', sumMulti: true, remotesOk: false },
    // Valid fork URL assigned to origin: origin guard MUST still refuse, even though runGateRemotes permits fork-named origin.
    { label: 'fork URL on origin', pushUrls: [VALID_FORK], docState: 'other', sumMulti: false, remotesOk: true },
  ];

  for (const c of cases) {
    const fx = createRepo(t, { withShipCopy: true, originPush: c.pushUrls[0] });
    for (let i = 1; i < c.pushUrls.length; i++) {
      fx.git('remote', 'set-url', '--add', '--push', 'origin', c.pushUrls[i]);
    }

    const doc = checkOriginRemote(fx.root);
    assert.equal(doc.ok, false, `${c.label}: doctor must fail origin`);
    assert.equal(doc.state, c.docState, `${c.label}: doctor state`);

    const sum = checkOriginGuard(fx.root);
    assert.equal(sum.status, 'exposed', `${c.label}: summary status`);
    assert.equal(sum.ok, false, `${c.label}: summary ok`);
    assert.equal(sum.multiple, c.sumMulti, `${c.label}: summary multiple`);
    assert.equal(sum.remotesOk, c.remotesOk, `${c.label}: summary remotesOk`);

    const ship = fx.runShip([]);
    assert.notEqual(ship.status, 0, `${c.label}: ship must abort`);
    assert.match(ship.stderr, /ABORT: origin push URL is unexpected, expected no_push/, c.label);
    assert.equal(fx.git('rev-parse', 'HEAD').trim(), fx.initialHead);
    assert.equal(readJsonLines(fx.evalLog).length, 0);
  }
});

test('credentialed origin and fork push URLs never leak tokens in doctor, summary, or ship output', t => {
  const token = 'glpat-SUPER_SECRET_GUARD_TOKEN_98765';
  const badOrigin = `https://oauth2:${token}@github.com/Cekis/swg-web-client.git`;
  const badFork = `https://user:${token}@github.com/Akilleez-QA/swg-web-client.git`;

  const fx = createRepo(t, { withShipCopy: true, originPush: badOrigin, forkPush: badFork });
  const hist = join(fx.dir, 'h.jsonl');
  writeFileSync(hist, JSON.stringify(sampleHistory()[0]) + '\n', 'utf8');

  const docJson = spawnSync(process.execPath, [doctorScript, '--root', fx.root, '--json'], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(docJson.status, 1);
  assert.doesNotMatch(docJson.stdout + docJson.stderr, new RegExp(token));
  assert.doesNotMatch(docJson.stdout + docJson.stderr, /github\.com\/Cekis|oauth2:/);

  const docText = spawnSync(process.execPath, [doctorScript, '--root', fx.root], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(docText.status, 1);
  assert.doesNotMatch(docText.stdout + docText.stderr, new RegExp(token));

  const sumCli = spawnSync(process.execPath, [summaryScript, '--repo', fx.root, '--history', hist], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(sumCli.status, 0);
  assert.match(sumCli.stdout, /`origin=exposed` \(ALERT, remotesOk=false\)/);
  assert.doesNotMatch(sumCli.stdout + sumCli.stderr, new RegExp(token));

  const ship = fx.runShip([]);
  assert.notEqual(ship.status, 0);
  assert.match(ship.stderr, /ABORT: origin push URL is unexpected, expected no_push/);
  assert.doesNotMatch(ship.stdout + ship.stderr, new RegExp(token));
  assert.equal(readJsonLines(fx.evalLog).length, 0);
});

test('doctor and summary agree on a valid direct fork checkout', async t => {
  const fx = createRepo(t, { originUrl: null, originPush: null, forkUrl: VALID_FORK });
  const report = await runDoctor(fx.root);
  assert.equal(report.ok, true);
  assert.equal(report.checks.origin.ok, true);
  assert.equal(report.checks.origin.state, 'absent');
  assert.equal(report.checks.fork.ok, true);
  assert.equal(report.passCount, 7);
  assert.equal(report.totalCount, 7);

  const guard = checkOriginGuard(fx.root);
  assert.equal(guard.status, 'absent');
  assert.equal(guard.ok, true);
  assert.equal(guard.remotesOk, true);

  const md = formatMarkdownSummary(sampleHistory().slice(0, 1), { guard });
  assert.match(md, /- \*\*Guard:\*\* `origin=absent` \(ok, remotesOk=true\)/);
});

test('missing fork remote with origin=no_push refuses in doctor, summary, and ship', async t => {
  const fx = createRepo(t, { originPush: 'no_push', forkUrl: null, withShipCopy: true });
  writeRel(fx.root, 'staged.txt', 'must not commit\n');
  fx.git('add', 'staged.txt');

  const report = await runDoctor(fx.root);
  assert.equal(report.ok, false);
  assert.equal(report.checks.origin.ok, true);
  assert.equal(report.checks.fork.ok, false);
  assert.equal(report.checks.fork.state, 'missing');
  assert.equal(report.passCount, 6);

  const guard = checkOriginGuard(fx.root);
  assert.equal(guard.status, 'no_push');
  assert.equal(guard.remotesOk, false);
  assert.equal(guard.ok, false);
  const md = formatMarkdownSummary(sampleHistory().slice(0, 1), { guard });
  assert.match(md, /- \*\*Guard:\*\* `origin=no_push` \(warn, remotesOk=false\)/);

  const ship = fx.runShip(['-m', 'should abort before commit']);
  assert.notEqual(ship.status, 0);
  assert.match(ship.stderr, /ABORT: fork push URL is missing or unexpected, expected Akilleez-QA\/swg-web-client/);
  assert.equal(fx.git('rev-parse', 'HEAD').trim(), fx.initialHead);
  assert.equal(fx.git('diff', '--cached', '--name-only').trim(), 'staged.txt');
  assert.equal(readJsonLines(fx.evalLog).length, 0);
});

test('fork push URL spoofing, plaintext HTTP, valid-fetch/bad-push, and duplicate identical URLs are refused', t => {
  const badPushUrls = [
    'https://github.com/Akilleez-QA/swg-web-client.git.evil.example',
    'https://github.com.evil.example/Akilleez-QA/swg-web-client.git',
    'http://github.com/Akilleez-QA/swg-web-client.git',
    'no_push',
  ];

  for (const badPush of badPushUrls) {
    const fx = createRepo(t, { forkUrl: VALID_FORK, forkPush: badPush, withShipCopy: true });
    assert.equal(checkForkRemote(fx.root).ok, false, `doctor must reject fork pushurl ${badPush}`);
    const guard = checkOriginGuard(fx.root);
    assert.equal(guard.status, 'no_push');
    assert.equal(guard.remotesOk, false, `summary must flag remotesOk=false for ${badPush}`);
    assert.equal(guard.ok, false);
    const ship = fx.runShip([]);
    assert.notEqual(ship.status, 0, `ship must reject fork pushurl ${badPush}`);
    assert.match(ship.stderr, /ABORT: fork push URL is missing or unexpected/);
    assert.doesNotMatch(ship.stderr, /evil\.example/);
    assert.equal(readJsonLines(fx.evalLog).length, 0);
  }

  // Duplicate identical valid fork push URLs must still fail all three guards.
  const dup = createRepo(t, { forkUrl: VALID_FORK, forkPush: VALID_FORK, withShipCopy: true });
  dup.git('remote', 'set-url', '--add', '--push', 'fork', VALID_FORK);
  assert.equal(checkForkRemote(dup.root).state, 'multiple');
  assert.equal(checkForkRemote(dup.root).ok, false);
  assert.equal(checkOriginGuard(dup.root).remotesOk, false);
  assert.equal(checkOriginGuard(dup.root).ok, false);
  const dupShip = dup.runShip([]);
  assert.notEqual(dupShip.status, 0);
  assert.match(dupShip.stderr, /ABORT: fork push URL is missing or unexpected/);
  assert.equal(readJsonLines(dup.evalLog).length, 0);
});

test('cross-tool fork URL policy: SSH, trailing slash, and case variants pass doctor/summary but abort in ship', t => {
  const variants = [
    'ssh://git@github.com/Akilleez-QA/swg-web-client.git',
    'ssh://git@github.com/Akilleez-QA/swg-web-client',
    'git@github.com:Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client/',
    'https://github.com/akilleez-qa/swg-web-client.git',
  ];

  for (const url of variants) {
    const fx = createRepo(t, { forkUrl: VALID_FORK, forkPush: url, withShipCopy: true });
    const doc = checkForkRemote(fx.root);
    assert.equal(doc.ok, true, `doctor accepts ${url}`);
    assert.equal(doc.state, 'fork');

    const guard = checkOriginGuard(fx.root);
    assert.equal(guard.ok, true, `summary accepts ${url}`);
    assert.equal(guard.remotesOk, true);

    const ship = fx.runShip([]);
    assert.notEqual(ship.status, 0, `ship rejects non-canonical HTTPS fork URL ${url}`);
    assert.match(ship.stderr, /ABORT: fork push URL is missing or unexpected/);
    assert.equal(readJsonLines(fx.evalLog).length, 0);
  }
});

test('non-git directory and unborn repo degrade cleanly without crashing', async t => {
  const { dir, emptyCfg } = makeTempDir(t, 'swg-guards-nongit-');
  const env = hermeticEnv(emptyCfg);
  const hist = join(dir, 'h.jsonl');
  writeFileSync(hist, JSON.stringify(sampleHistory()[0]) + '\n', 'utf8');

  const docCli = spawnSync(process.execPath, [doctorScript, '--root', dir, '--json'], {
    encoding: 'utf8',
    env,
  });
  assert.equal(docCli.status, 1);
  const parsed = JSON.parse(docCli.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.checks.origin.state, 'missing');
  assert.equal(parsed.checks.fork.state, 'missing');
  assert.equal(parsed.checks.trackedFiles.ok, false);
  assert.equal(parsed.checks.trackedFiles.detail, 'git ls-files failed');

  const sumCli = spawnSync(process.execPath, [summaryScript, '--repo', dir, '--history', hist], {
    encoding: 'utf8',
    env,
  });
  assert.equal(sumCli.status, 0);
  assert.match(sumCli.stdout, /`origin=missing` \(warn, remotesOk=false\)/);
  const ngGuard = checkOriginGuard(dir);
  assert.equal(ngGuard.head, null);
  assert.equal(ngGuard.branch, null);
  assert.equal(ngGuard.remotesOk, false);

  const shipCopy = join(dir, 'tools', 'flywheel-ship.mjs');
  mkdirSync(dirname(shipCopy), { recursive: true });
  copyFileSync(shipScript, shipCopy);
  const shipRes = spawnSync(process.execPath, [shipCopy], { cwd: dir, encoding: 'utf8', env });
  assert.notEqual(shipRes.status, 0);
  assert.doesNotMatch(shipRes.stderr, /UnhandledPromiseRejection/i);

  // Unborn repo (git init, zero commits, valid remotes configured)
  const unborn = createRepo(t, { commit: false });
  const unbornDoc = await runDoctor(unborn.root);
  assert.equal(unbornDoc.checks.origin.ok, true);
  assert.equal(unbornDoc.checks.fork.ok, true);
  assert.equal(unbornDoc.checks.trackedFiles.ok, true);
  assert.equal(unbornDoc.checks.trackedFiles.trackedCount, 0);

  const unbornGuard = checkOriginGuard(unborn.root);
  assert.equal(unbornGuard.status, 'no_push');
  assert.equal(unbornGuard.head, null);
  assert.equal(unbornGuard.remotesOk, false);
  assert.equal(unbornGuard.ok, false);
});

test('flywheel-ship checks remote destinations before dirty-tree refusal', t => {
  const badOrigin = createRepo(t, { originPush: 'https://example.invalid/up.git', withShipCopy: true });
  writeRel(badOrigin.root, 'dirty.txt', 'untracked\n');
  const r1 = badOrigin.runShip([]);
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /ABORT: origin push URL is unexpected, expected no_push/);
  assert.doesNotMatch(r1.stderr, /Working tree is dirty/);

  const missingFork = createRepo(t, { originPush: 'no_push', forkUrl: null, withShipCopy: true });
  writeRel(missingFork.root, 'README.md', 'modified\n');
  const r2 = missingFork.runShip([]);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /ABORT: fork push URL is missing or unexpected/);
  assert.doesNotMatch(r2.stderr, /Working tree is dirty/);
});

test('flywheel-ship refuses staged whitespace errors, staged deletions, and unstaged deletions cleanly', t => {
  // Staged trailing whitespace fails `git diff --cached --check` before commit or eval.
  const ws = createRepo(t, { withDoctorFiles: false, withShipCopy: true });
  writeRel(ws.root, 'ws.txt', 'trailing spaces   \n');
  ws.git('add', 'ws.txt');
  const wsRes = ws.runShip(['-m', 'has trailing whitespace']);
  assert.notEqual(wsRes.status, 0);
  assert.match(wsRes.stderr, /diff --cached --check failed/);
  assert.equal(ws.git('rev-parse', 'HEAD').trim(), ws.initialHead);
  assert.equal(ws.git('diff', '--cached', '--name-only').trim(), 'ws.txt');
  assert.equal(readJsonLines(ws.evalLog).length, 0);

  // Staged deletion without -m refuses.
  const del = createRepo(t, { withDoctorFiles: false, withShipCopy: true });
  del.git('rm', '-q', 'README.md');
  const delRes = del.runShip([]);
  assert.notEqual(delRes.status, 0);
  assert.match(delRes.stderr, /Working tree is dirty; pass -m "<message>" to commit or clean first\./);
  assert.equal(del.git('rev-parse', 'HEAD').trim(), del.initialHead);
  assert.equal(existsSync(join(del.root, 'README.md')), false);
  assert.equal(readJsonLines(del.evalLog).length, 0);

  // Staged edit + separate unstaged deletion with -m refuses.
  const mix = createRepo(t, { withDoctorFiles: false, withShipCopy: true });
  writeRel(mix.root, 'keep.txt', 'staged\n');
  mix.git('add', 'keep.txt');
  rmSync(join(mix.root, 'README.md'));
  const mixRes = mix.runShip(['-m', 'partial stage']);
  assert.notEqual(mixRes.status, 0);
  assert.match(mixRes.stderr, /Unstaged or untracked files remain/);
  assert.equal(mix.git('rev-parse', 'HEAD').trim(), mix.initialHead);
  assert.equal(mix.git('diff', '--cached', '--name-only').trim(), 'keep.txt');
  assert.equal(readJsonLines(mix.evalLog).length, 0);
});

test('flywheel-ship ignores .gitignored files during clean-tree check', t => {
  const h = createBareForkHarness(t);
  writeRel(h.root, '.gitignore', 'ignored.log\n');
  h.git('add', '.gitignore');
  h.git('commit', '-q', '-m', 'add gitignore');
  const head = h.git('rev-parse', 'HEAD').trim();
  writeRel(h.root, 'ignored.log', 'ephemeral runtime artifact\n');

  const res = h.runShipShimmed([]);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /PUSHED [0-9a-f]{7} -> fork\/main/);
  assert.equal(h.runGit(h.bareFork, 'rev-parse', 'refs/heads/main'), head);
  assert.equal(readFileSync(join(h.root, 'ignored.log'), 'utf8'), 'ephemeral runtime artifact\n');
});

test('doctor and summary remain read-only on dirty trees; untracked vs staged secret boundary', t => {
  const fx = createRepo(t);
  const hist = join(fx.dir, 'h.jsonl');
  writeFileSync(hist, sampleHistory().map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');

  const cleanSum = spawnSync(process.execPath, [summaryScript, '--repo', fx.root, '--history', hist], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(cleanSum.status, 0);

  // Add untracked secret-like files + unstaged edit.
  writeRel(fx.root, '.env', 'SECRET=1\n');
  writeRel(fx.root, 'untracked.tre', 'EERT5000');
  writeRel(fx.root, 'tools/helper.mjs', 'export const ok = "dirty";\n');

  // Untracked files do NOT trigger trackedFiles failure.
  assert.equal(checkTrackedSecretsAndTres(fx.root).ok, true);

  // Staging .env triggers trackedFiles failure.
  fx.git('add', '.env');
  const trackedAfterStage = checkTrackedSecretsAndTres(fx.root);
  assert.equal(trackedAfterStage.ok, false);
  assert.deepEqual(trackedAfterStage.violations, [{ file: '.env', reason: 'env' }]);

  const statusBefore = fx.git('status', '--porcelain=v1', '-uall');
  const dirtySum = spawnSync(process.execPath, [summaryScript, '--repo', fx.root, '--history', hist], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(dirtySum.status, 0);
  assert.equal(dirtySum.stdout, cleanSum.stdout);
  assert.equal(fx.git('status', '--porcelain=v1', '-uall'), statusBefore);
});

test('detached HEAD: doctor passes 7/7, summary reports remotesOk=false and branch fallback —', async t => {
  const fx = createRepo(t);
  fx.git('checkout', '-q', '--detach', 'HEAD');

  const report = await runDoctor(fx.root);
  assert.equal(report.ok, true);
  assert.equal(report.passCount, 7);
  assert.equal(report.totalCount, 7);

  const guard = checkOriginGuard(fx.root);
  assert.equal(guard.status, 'no_push');
  assert.equal(guard.ok, false);
  assert.equal(guard.remotesOk, false);
  assert.equal(guard.branch, '');
  assert.equal(guard.head, fx.initialHead.slice(0, 7));

  const noBranchMd = formatMarkdownSummary([{ head: 'aaaaaaa', ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }], { guard });
  assert.match(noBranchMd, /- \*\*Guard:\*\* `origin=no_push` \(warn, remotesOk=false\)/);
  assert.match(noBranchMd, /branch `—`/);

  const withBranchMd = formatMarkdownSummary(sampleHistory().slice(0, 1), { guard });
  assert.match(withBranchMd, /branch `work-branch`/);
});

test('detached HEAD in flywheel-ship: refuses dirty/bad-origin and ships clean rebased detached commit', t => {
  // Dirty detached HEAD refuses without -m
  const dirty = createRepo(t, { withDoctorFiles: false, withShipCopy: true });
  dirty.git('checkout', '-q', '--detach', 'HEAD');
  writeRel(dirty.root, 'README.md', 'detached dirty\n');
  const dRes = dirty.runShip([]);
  assert.notEqual(dRes.status, 0);
  assert.match(dRes.stderr, /Working tree is dirty/);
  assert.equal(readJsonLines(dirty.evalLog).length, 0);

  // Detached HEAD with unlocked origin aborts before dirty check
  const bad = createRepo(t, { withDoctorFiles: false, withShipCopy: true, originPush: 'https://example.invalid/x.git' });
  bad.git('checkout', '-q', '--detach', 'HEAD');
  const bRes = bad.runShip([]);
  assert.notEqual(bRes.status, 0);
  assert.match(bRes.stderr, /ABORT: origin push URL is unexpected, expected no_push/);
  assert.equal(readJsonLines(bad.evalLog).length, 0);

  // Clean detached HEAD behind fork/main rebases, updates local/akilleez-flywheel, and pushes exact SHA.
  const h = createBareForkHarness(t);
  writeRel(h.sibling, 'peer.txt', 'peer advance\n');
  h.runGit(h.sibling, 'add', 'peer.txt');
  h.runGit(h.sibling, 'commit', '-q', '-m', 'peer advance');
  h.runGit(h.sibling, 'push', h.bareFork, 'HEAD:refs/heads/main');
  const peerHead = h.runGit(h.sibling, 'rev-parse', 'HEAD');

  h.git('checkout', '-q', '--detach', 'HEAD');
  writeRel(h.root, 'detached.txt', 'local detached commit\n');
  h.git('add', 'detached.txt');
  h.git('commit', '-q', '-m', 'detached work');

  const res = h.runShipShimmed([]);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const shippedHead = h.git('rev-parse', 'HEAD').trim();
  assert.equal(h.git('branch', '--show-current').trim(), '');
  assert.equal(h.git('rev-parse', 'refs/heads/local/akilleez-flywheel').trim(), shippedHead);
  assert.equal(h.runGit(h.bareFork, 'rev-parse', 'refs/heads/main'), shippedHead);
  h.git('merge-base', '--is-ancestor', peerHead, shippedHead);
  assert.match(res.stdout, /rebased=true, attempts=1, origin=no_push/);
  assert.equal(readJsonLines(h.gitLog).some(c => c.args[0] === 'push' && c.args.includes('origin')), false);
});

test('flywheel-doctor JSON and text schemas are key-order deterministic and handle OWN edge errors', async t => {
  const fx = createRepo(t);
  const runJson = args => {
    const res = spawnSync(process.execPath, [doctorScript, ...args], { encoding: 'utf8', env: fx.env });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.ok(res.stdout.endsWith('\n') && !res.stdout.endsWith('\n\n'));
    return res.stdout;
  };
  const normJson = s => JSON.stringify({ ...JSON.parse(s), durationMs: 0 }, null, 2);

  const j1 = runJson(['--json', '--root', fx.root]);
  const j2 = runJson(['--root', fx.root, '--json']);
  assert.equal(normJson(j1), normJson(j2));

  const parsed = JSON.parse(j1);
  assert.deepEqual(Object.keys(parsed), ['ok', 'durationMs', 'passCount', 'totalCount', 'checks']);
  assert.deepEqual(Object.keys(parsed.checks), [
    'node', 'origin', 'fork', 'ownFiles', 'forbiddenTokens', 'trackedFiles', 'syntax',
  ]);
  assert.equal(Number.isInteger(parsed.durationMs) && parsed.durationMs >= 0, true);
  assert.deepEqual(Object.keys(parsed.checks.node), ['ok', 'version', 'major', 'minMajor', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.origin), ['ok', 'state', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.fork), ['ok', 'state', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.ownFiles), ['ok', 'count', 'present', 'missing', 'invalid', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.forbiddenTokens), ['ok', 'violations', 'missing', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.trackedFiles), ['ok', 'trackedCount', 'violations', 'detail']);
  assert.deepEqual(Object.keys(parsed.checks.syntax), ['ok', 'checked', 'passed', 'failed', 'missingDirs', 'failures', 'detail']);

  const t1 = spawnSync(process.execPath, [doctorScript, '--root', fx.root], { encoding: 'utf8', env: fx.env });
  const t2 = spawnSync(process.execPath, [doctorScript, '--root', fx.root], { encoding: 'utf8', env: fx.env });
  assert.equal(t1.status, 0);
  assert.equal(
    t1.stdout.replace(/\d+ms\)/, '0ms)'),
    t2.stdout.replace(/\d+ms\)/, '0ms)'),
  );

  // checkOwnFiles edge cases: unsafe traversal path, directory instead of regular file, missing native-app.js.
  const badOwn = createRepo(t);
  writeRel(badOwn.root, 'lib/native-app.js', `
const OWN = new Map([
  ['escape', ['../escape.mjs', 'text/javascript']],
  ['dir', ['native/as-dir', 'text/javascript']],
  ['ok', ['native/boot.mjs', 'text/javascript']],
]);
export { OWN };
`);
  mkdirSync(join(badOwn.root, 'public', 'native', 'as-dir'), { recursive: true });
  const ownRes = checkOwnFiles(badOwn.root);
  assert.equal(ownRes.ok, false);
  assert.equal(ownRes.present, 1);
  assert.deepEqual(ownRes.invalid, [
    { route: 'escape', file: '../escape.mjs', reason: 'unsafe path' },
    { route: 'dir', file: 'native/as-dir', reason: 'not a regular file' },
  ]);

  rmSync(join(badOwn.root, 'lib', 'native-app.js'));
  assert.equal(checkOwnFiles(badOwn.root).detail, 'missing lib/native-app.js');

  // checkSyntax missing dir / empty target determinism.
  const synRes = await checkSyntax(badOwn.root, { targets: [{ dir: 'nope', ext: '.mjs' }] });
  assert.equal(synRes.ok, false);
  assert.deepEqual(synRes.missingDirs, ['nope']);
  assert.match(synRes.detail, /missing dirs: nope; no files checked/);
});

test('flywheel-summary Markdown output is deterministic across runs, flags, CRLF/LF, blank lines, and limits', t => {
  const fx = createRepo(t);
  const entries = sampleHistory();
  const hLf = join(fx.dir, 'lf.jsonl');
  const hCrlf = join(fx.dir, 'crlf.jsonl');
  const hEmpty = join(fx.dir, 'empty.jsonl');
  writeFileSync(hLf, entries.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  writeFileSync(hCrlf, '\r\n' + entries.map(e => JSON.stringify(e)).join('\r\n   \r\n') + '\r\n\r\n', 'utf8');
  writeFileSync(hEmpty, '\n   \r\n', 'utf8');

  const runSum = args => {
    const res = spawnSync(process.execPath, [summaryScript, ...args], { encoding: 'utf8', env: fx.env });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.ok(res.stdout.endsWith('\n') && !res.stdout.endsWith('\n\n'));
    return res.stdout;
  };

  const out1 = runSum(['--repo', fx.root, '--history', hLf, '--limit', '2']);
  const out2 = runSum(['--limit=2', `--history=${hLf}`, `--repo=${fx.root}`]);
  const outCrlf = runSum(['--repo', fx.root, '--history', hCrlf, '--limit', '2']);
  assert.equal(out1, out2);
  assert.equal(out1, outCrlf);

  const lines = out1.trimEnd().split('\n');
  const headerIdx = lines.findIndex(l => l.startsWith('| Commit |'));
  assert.ok(headerIdx > 0);
  assert.equal(
    lines[headerIdx],
    '| Commit | Timestamp (UTC) | Status | Tests | Δ | Pass / Fail / Skip | Duration | Guard (remotes) |',
  );
  assert.equal(
    lines[headerIdx + 1],
    '| --- | --- | --- | ---: | ---: | --- | ---: | --- |',
  );
  for (const dataRow of lines.slice(headerIdx + 2)) {
    assert.equal(dataRow.split('|').length - 2, 8, `expected 8 columns in: ${dataRow}`);
  }

  // --limit 0 == --limit total == --limit huge, with no overall growth clause.
  const lim0 = runSum(['--repo', fx.root, '--history', hLf, '--limit', '0']);
  const limExact = runSum(['--repo', fx.root, '--history', hLf, '--limit', String(entries.length)]);
  const limHuge = runSum(['--repo', fx.root, '--history', hLf, '--limit', '999']);
  assert.equal(lim0, limExact);
  assert.equal(lim0, limHuge);
  assert.doesNotMatch(lim0, /overall /);

  // Empty history produces exact deterministic Markdown without table.
  const emptyMd = runSum(['--repo', fx.root, '--history', hEmpty]);
  assert.equal(
    emptyMd,
    [
      '## Flywheel Summary',
      '',
      '- **Guard:** `origin=no_push` (ok, remotesOk=true)',
      '- **Runs:** 0 recorded',
      '',
      'No flywheel runs recorded.',
      '',
    ].join('\n'),
  );
});

test('flywheel-summary normalizes malformed fields, timezones, duration edges, and parseHistory errors', () => {
  // null guard fallback
  assert.match(formatMarkdownSummary([], { guard: null }), /- \*\*Guard:\*\* `origin=unknown`/);

  // Malformed optional fields gracefully emit '—' and never NaN/undefined/null.
  const md = formatMarkdownSummary([
    {
      timestamp: 'not-a-date',
      ok: 'true',
      tests: '10',
      pass: null,
      fail: undefined,
      skipped: '0',
      durationMs: 'fast',
      remotesOk: 1,
      nativeProbeOk: 1,
    },
    {
      head: 'abc1234',
      timestamp: '',
      ok: true,
      tests: 5,
      pass: 5,
      fail: 0,
      skipped: 0,
      durationMs: 0,
      remotesOk: true,
    },
  ], { guard: { status: 'no_push', ok: true, remotesOk: true } });

  assert.doesNotMatch(md, /\b(NaN|undefined|null)\b/);
  assert.match(md, /\| `—` \| — \| — \| — \| — \| — \/ — \/ — \| — \| — \|/);
  assert.match(md, /\| `abc1234` \| — \| PASS \| 5 \| — \| 5 \/ 0 \/ 0 \| 0ms \| ok \|/);

  // Timezone normalization to UTC.
  assert.equal(formatTimestamp('2026-12-21T19:00:00+02:00'), '2026-12-21 17:00:00');
  assert.equal(formatTimestamp('2026-12-21T17:00:00Z'), '2026-12-21 17:00:00');
  assert.equal(formatTimestamp('invalid'), '—');
  assert.equal(formatTimestamp('   '), '—');

  // Duration boundaries.
  assert.equal(formatDuration(0), '0ms');
  assert.equal(formatDuration(999), '999ms');
  assert.equal(formatDuration(1000), '1.0s');
  assert.equal(formatDuration(59949), '59.9s');
  assert.equal(formatDuration(59950), '1m 0.0s');
  assert.equal(formatDuration(59999), '1m 0.0s');
  assert.equal(formatDuration(60000), '1m 0.0s');
  assert.equal(formatDuration(Infinity), '—');
  assert.equal(formatDuration(NaN), '—');

  // parseHistory rejects non-object JSON values with accurate 1-based line numbers.
  assert.throws(() => parseHistory('\r\n\nnull\n'), /JSON object on line 3/);
  assert.throws(() => parseHistory('{"head":"a"}\n42\n'), /JSON object on line 2/);
  assert.throws(() => parseHistory('"hello"\n'), /JSON object on line 1/);
  assert.throws(() => parseHistory('true\n'), /JSON object on line 1/);
  assert.throws(() => parseHistory('{"head":"a"}\n\n{bad\n'), /Invalid JSON on line 3/);
});
