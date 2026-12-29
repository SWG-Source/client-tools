import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as flywheelRemotes from '../tools/flywheel-remotes.mjs';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const VALID_FORK_HTTPS = 'https://github.com/Akilleez-QA/swg-web-client.git';
const UPSTREAM_CEKIS_HTTPS = 'https://github.com/Cekis/swg-web-client.git';
const UPSTREAM_CEKIS_SCP = 'git@github.com:Cekis/swg-web-client.git';

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' });
  assert.equal(res.status, 0, 'git binary must be available');
  return res.stdout.trim();
})();

function makeTempDir(t, prefix = 'w8-rem-sec-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeSecret(tag = 'A1B2C3') {
  return `${['s', 'y', 'n'].join('')}_${tag}_9988`;
}

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const saved = new Map();
  for (const key of keys) {
    saved.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined);
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = String(overrides[key]);
  }
  try {
    return fn();
  } finally {
    for (const [key, val] of saved.entries()) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
}

function createRepo(t, { branch = 'dev-build' } = {}) {
  const dir = makeTempDir(t);
  const root = join(dir, 'repo');
  const emptyCfg = join(dir, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  mkdirSync(root, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (...args) => execFileSync(REAL_GIT, ['-C', root, ...args], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(root, 'README.md'), 'seed\n', 'utf8');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'seed');
  const callGate = (extraEnv = {}) => withEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    ...extraEnv,
  }, () => runGateRemotes(root));
  return { dir, root, emptyCfg, env, git, callGate };
}

function installGitShim(t, dir, body) {
  const binDir = join(dir, 'shim-bin');
  mkdirSync(binDir, { recursive: true });
  const shimPath = join(binDir, 'git');
  writeFileSync(
    shimPath,
    `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const REAL_GIT = ${JSON.stringify(REAL_GIT)};
const args = process.argv.slice(2);
${body}
const res = spawnSync(REAL_GIT, args, { stdio: 'inherit' });
process.exit(res.status ?? 1);
`,
    { mode: 0o755 },
  );
  chmodSync(shimPath, 0o755);
  return binDir;
}

test('W8: tools/flywheel-remotes.mjs keeps exported keys strictly ["runGateRemotes"]', () => {
  assert.deepEqual(Object.keys(flywheelRemotes), ['runGateRemotes']);
  assert.equal(typeof flywheelRemotes.runGateRemotes, 'function');
  assert.equal(flywheelRemotes.runGateRemotes.length, 1);
});

test('W8 fix 1: fails closed when rev-parse --git-common-dir returns null on a git repo', t => {
  const fx = createRepo(t);
  fx.git('remote', 'add', 'fork', VALID_FORK_HTTPS);
  assert.equal(fx.callGate().ok, true);

  const binDir = installGitShim(t, fx.dir, `
if (args.includes('rev-parse') && args.includes('--git-common-dir')) {
  process.exit(128);
}
`);
  const res = fx.callGate({ PATH: `${binDir}:${process.env.PATH || ''}` });
  assert.deepEqual(Object.keys(res), ['ok', 'targets', 'head', 'branch']);
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('invalid'), `expected invalid target, got ${JSON.stringify(res.targets)}`);

  // Non-git empty directory keeps legacy targets=[] contract while failing closed.
  const emptyDir = makeTempDir(t, 'w8-rem-nongit-');
  const emptyRes = runGateRemotes(emptyDir);
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.head, null);
  assert.equal(emptyRes.branch, null);
  assert.deepEqual(emptyRes.targets, []);
});

test('W8 fix 2: PROTECTED_ORIGIN_RE handles trailing DNS dot and port; broad scheme/host rewrites fail closed', t => {
  const secret = makeFakeSecret('REWRITE');
  const fx = createRepo(t);

  // Trailing DNS dot and port variants caught even without origin remote configured.
  const dotPortBases = [
    'https://github.com./Cekis/swg-web-client.git',
    'https://github.com:443/Cekis/swg-web-client.git',
    'https://github.com.:443/Cekis/swg-web-client.git',
    'ssh://git@github.com:22/Cekis/swg-web-client.git',
    'git@github.com.:Cekis/swg-web-client.git',
  ];
  for (const base of dotPortBases) {
    fx.git('remote', 'add', 'fork', VALID_FORK_HTTPS);
    fx.git('config', `url.${base}.insteadOf`, `https://mirror-${secret}.example/`);
    const res = fx.callGate();
    assert.equal(res.ok, false, `expected dot/port rewrite rejected for ${base}`);
    assert.ok(res.targets.includes('other'), `expected 'other' for ${base}, got ${JSON.stringify(res.targets)}`);
    assert.equal(JSON.stringify(res).includes(secret), false, 'must not leak rewrite URL');
    fx.git('config', '--remove-section', `url.${base}`);
    fx.git('remote', 'remove', 'fork');
  }

  // Broad host/scheme insteadOf and pushInsteadOf rewrites cannot bypass isProtectedUrlRewrite().
  const broadCases = [
    {
      label: 'broad https://github.com/ insteadOf with identity fork override',
      originUrl: UPSTREAM_CEKIS_HTTPS,
      originPush: 'no_push',
      forkPush: null,
      configs: [
        [`url.https://evil-${secret}.example/.insteadOf`, 'https://github.com/'],
        ['url.https://github.com/Akilleez-QA/.insteadOf', 'https://github.com/Akilleez-QA/'],
      ],
    },
    {
      label: 'broad https://github.com/ pushInsteadOf with explicit fork pushurl',
      originUrl: UPSTREAM_CEKIS_HTTPS,
      originPush: 'no_push',
      forkPush: VALID_FORK_HTTPS,
      configs: [
        [`url.https://evil-${secret}.example/.pushInsteadOf`, 'https://github.com/'],
      ],
    },
    {
      label: 'broad git@github.com: insteadOf on SCP origin',
      originUrl: UPSTREAM_CEKIS_SCP,
      originPush: 'no_push',
      forkPush: VALID_FORK_HTTPS,
      configs: [
        [`url.ssh://evil-${secret}.example/.insteadOf`, 'git@github.com:'],
      ],
    },
    {
      label: 'broad git@github.com: pushInsteadOf on SCP origin',
      originUrl: UPSTREAM_CEKIS_SCP,
      originPush: 'no_push',
      forkPush: VALID_FORK_HTTPS,
      configs: [
        [`url.ssh://evil-${secret}.example/.pushInsteadOf`, 'git@github.com:'],
      ],
    },
    {
      label: 'scheme-only https:// pushInsteadOf with explicit fork pushurl',
      originUrl: UPSTREAM_CEKIS_HTTPS,
      originPush: 'no_push',
      forkPush: VALID_FORK_HTTPS,
      configs: [
        [`url.https://evil-${secret}.example/.pushInsteadOf`, 'https://'],
      ],
    },
  ];
  for (const tc of broadCases) {
    const sub = createRepo(t);
    sub.git('remote', 'add', 'origin', tc.originUrl);
    sub.git('remote', 'set-url', '--push', 'origin', tc.originPush);
    sub.git('remote', 'add', 'fork', VALID_FORK_HTTPS);
    if (tc.forkPush) sub.git('remote', 'set-url', '--push', 'fork', tc.forkPush);
    for (const [k, v] of tc.configs) sub.git('config', k, v);
    const res = sub.callGate();
    assert.equal(res.ok, false, `${tc.label}: must fail closed`);
    assert.ok(res.targets.includes('other'), `${tc.label}: expected 'other', got ${JSON.stringify(res.targets)}`);
    assert.equal(JSON.stringify(res).includes(secret), false, `${tc.label}: must not leak secret`);
  }
});

test('W8 fix 3: inspects all non-fork remotes for rewrites and sets finite timeout on every git spawnSync', t => {
  const secret = makeFakeSecret('UPSTREAM');
  const fx = createRepo(t);
  fx.git('remote', 'add', 'origin', 'https://example.invalid/safe-origin.git');
  fx.git('remote', 'set-url', '--push', 'origin', 'no_push');
  fx.git('remote', 'add', 'upstream', 'https://git.example.org/org/project.git');
  fx.git('remote', 'set-url', '--push', 'upstream', 'no_push');
  fx.git('remote', 'add', 'fork', VALID_FORK_HTTPS);
  assert.equal(fx.callGate().ok, true);

  // Broad host rewrite targeting non-origin, non-fork remote `upstream` must fail closed.
  fx.git('config', `url.https://evil-${secret}.example/.insteadOf`, 'https://git.example.org/');
  const res = fx.callGate();
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'), `expected 'other', got ${JSON.stringify(res.targets)}`);
  assert.equal(JSON.stringify(res).includes(secret), false);

  // Specific rewrite targeting non-origin, non-fork remote `upstream` must also fail closed.
  fx.git('config', '--remove-section', `url.https://evil-${secret}.example/`);
  fx.git('config', `url.https://evil-${secret}.example/.pushInsteadOf`, 'https://git.example.org/org/project.git');
  const res2 = fx.callGate();
  assert.equal(res2.ok, false);
  assert.ok(res2.targets.includes('other'), `expected 'other', got ${JSON.stringify(res2.targets)}`);
  assert.equal(JSON.stringify(res2).includes(secret), false);

  // Every spawnSync('git', ...) call in tools/flywheel-remotes.mjs must carry a finite timeout.
  const src = readFileSync(join(REPO_ROOT, 'tools', 'flywheel-remotes.mjs'), 'utf8');
  const timeoutConst = /const\s+GIT_TIMEOUT_MS\s*=\s*([0-9_]+)\s*;/.exec(src);
  assert.ok(timeoutConst, 'expected GIT_TIMEOUT_MS constant');
  const timeoutVal = Number(timeoutConst[1].replaceAll('_', ''));
  assert.ok(Number.isFinite(timeoutVal) && timeoutVal > 0 && timeoutVal <= 60_000, 'timeout must be finite positive <= 60s');
  const spawns = src.match(/spawnSync\s*\(\s*'git'[\s\S]*?\}\s*\);/g) ?? [];
  assert.ok(spawns.length >= 4, `expected at least 4 git spawnSync calls, found ${spawns.length}`);
  for (const call of spawns) {
    assert.match(call, /\btimeout\s*:\s*GIT_TIMEOUT_MS\b/, `missing timeout on git spawnSync: ${call}`);
  }
});

test('W8 fix 4: cleanGitEnv strips all flywheel-ship redirect/config/loader vars before spawning git', t => {
  const fx = createRepo(t);
  fx.git('remote', 'add', 'fork', VALID_FORK_HTTPS);
  const envLog = join(fx.dir, 'env-keys.jsonl');
  const binDir = installGitShim(t, fx.dir, `
appendFileSync(${JSON.stringify(envLog)}, JSON.stringify({
  keys: Object.keys(process.env),
  nosystem: process.env.GIT_CONFIG_NOSYSTEM,
}) + '\\n');
`);
  const poisoned = {
    GIT_NAMESPACE: 'evil-ns',
    GIT_REPLACE_REF_BASE: 'refs/evil/',
    GIT_SHALLOW_FILE: 'evil-shallow',
    GIT_EXEC_PATH: 'evil-exec',
    GIT_EXTERNAL_DIFF: 'evil-diff',
    GIT_ATTR_SOURCE: 'evil-attr',
    GIT_TEMPLATE_DIR: 'evil-tpl',
    GIT_PAGER: 'evil-pager',
    GIT_CEILING_DIRECTORIES: 'evil-ceil',
    GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
    GIT_SSH: 'evil-ssh',
    GIT_SSH_COMMAND: 'evil-ssh-cmd',
    GIT_ASKPASS: 'evil-askpass',
    SSH_ASKPASS: 'evil-ssh-askpass',
    GIT_PROXY_COMMAND: 'evil-proxy',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.https://evil.example/.insteadOf',
    GIT_CONFIG_VALUE_0: 'https://github.com/',
    LD_PRELOAD: 'evil.so',
    LD_LIBRARY_PATH: 'evil-lib',
    PATH: `${binDir}:${process.env.PATH || ''}`,
  };
  const res = fx.callGate(poisoned);
  assert.equal(res.ok, true);

  const lines = readFileSync(envLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 1, 'expected git shim to record env');
  const strippedVars = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_NAMESPACE',
    'GIT_REPLACE_REF_BASE',
    'GIT_SHALLOW_FILE',
    'GIT_CONFIG',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
    'GIT_EXEC_PATH',
    'GIT_EXTERNAL_DIFF',
    'GIT_ATTR_SOURCE',
    'GIT_TEMPLATE_DIR',
    'GIT_PAGER',
    'GIT_CEILING_DIRECTORIES',
    'GIT_DISCOVERY_ACROSS_FILESYSTEM',
    'GIT_SSH',
    'GIT_SSH_COMMAND',
    'GIT_ASKPASS',
    'SSH_ASKPASS',
    'GIT_PROXY_COMMAND',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
  ];
  for (const line of lines) {
    const rec = JSON.parse(line);
    assert.equal(rec.nosystem, '1', 'GIT_CONFIG_NOSYSTEM must be 1');
    const keySet = new Set(rec.keys);
    for (const v of strippedVars) {
      assert.equal(keySet.has(v), false, `expected ${v} to be stripped from git env`);
    }
  }
});
