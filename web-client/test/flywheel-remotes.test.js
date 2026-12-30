import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';

const FORK_HTTPS = 'https://git.invalid/Archive-Team/sample-project.git';
const FORK_SSH = 'git@git.invalid:Archive-Team/sample-project.git';
const UPSTREAM_HTTPS = 'https://git.invalid/Central/sample-project.git';
const UPSTREAM_SSH = 'git@git.invalid:Central/sample-project.git';

function createFixture(t, { initGit = true, commit = true, branch = 'main' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'fork-check-'));
  const root = join(base, 'repo');
  const globalConfig = join(base, 'empty.gitconfig');
  writeFileSync(globalConfig, '');
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_TERMINAL_PROMPT: '0',
  };

  const withIsolatedEnv = fn => {
    const prev = {
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT,
    };
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_TERMINAL_PROMPT = '0';
    try {
      return fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', env });

  if (initGit) {
    execFileSync('git', ['init', '-q', '-b', branch, root], { stdio: 'pipe', env });
    if (commit) {
      git(
        '-c', 'user.name=Test',
        '-c', 'user.email=test@example.invalid',
        '-c', 'commit.gpgSign=false',
        '-c', 'core.hooksPath=disabled',
        'commit', '-q', '--allow-empty', '-m', 'fixture',
      );
    }
  } else {
    execFileSync('mkdir', ['-p', root]);
  }

  const check = () => withIsolatedEnv(() => runGateRemotes(root));
  return { root, git, check };
}

function assertRedacted(result, extraForbidden = []) {
  assert.deepEqual(Object.keys(result).sort(), ['branch', 'head', 'ok', 'targets']);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(
    serialized,
    /github|git\.invalid|central|archive-team|sample-project|example\.invalid|second-target|secret-token|evil\.invalid/i,
  );
  for (const token of extraForbidden) {
    assert.equal(serialized.includes(token), false, `result leaked ${token}`);
  }
}

test('flywheel accepts a fresh fork clone and the read-only upstream layout', t => {
  const { git, check } = createFixture(t);
  assert.equal(check().ok, false);
  git('remote', 'add', 'origin', FORK_HTTPS);
  assert.equal(check().ok, true);
  git('remote', 'rename', 'origin', 'fork');
  assert.equal(check().ok, true);
  git('remote', 'add', 'origin', 'https://example.invalid/another-repo');
  assert.equal(check().ok, false);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  assert.equal(check().ok, true);
  git('remote', 'set-url', '--push', 'fork', FORK_SSH);
  assert.equal(check().ok, true);
  git('remote', 'set-url', '--add', '--push', 'fork', 'https://example.invalid/second-target');
  const result = check();
  assert.equal(result.ok, false);
  assertRedacted(result);
});

test('accepts origin=no_push with valid Archive-Team/sample-project fork and upstream fetch URL', t => {
  const { git, check } = createFixture(t);
  git('remote', 'add', 'origin', UPSTREAM_HTTPS);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', FORK_HTTPS);

  const result = check();
  assert.equal(result.ok, true);
  assert.deepEqual(result.targets, ['fork', 'disabled']);
  assert.equal(result.branch, 'main');
  assert.match(result.head, /^[0-9a-f]{7,}$/);
  assertRedacted(result);
});

test('accepts HTTPS, SCP SSH, and ssh:// fork URLs with and without trailing .git and slash', t => {
  const validUrls = [
    'https://git.invalid/Archive-Team/sample-project',
    'https://git.invalid/Archive-Team/sample-project.git',
    'https://git.invalid/Archive-Team/sample-project/',
    'https://git.invalid/Archive-Team/sample-project.git/',
    'git@git.invalid:Archive-Team/sample-project',
    'git@git.invalid:Archive-Team/sample-project.git',
    'git@git.invalid:Archive-Team/sample-project/',
    'git@git.invalid:Archive-Team/sample-project.git/',
    'ssh://git@git.invalid/Archive-Team/sample-project',
    'ssh://git@git.invalid/Archive-Team/sample-project.git',
    'ssh://git@git.invalid/Archive-Team/sample-project/',
    'ssh://git@git.invalid/Archive-Team/sample-project.git/',
    'HTTPS://GIT.INVALID/archive-team/SAMPLE-PROJECT.GIT',
    'GIT@GIT.INVALID:archive-team/sample-project',
    'SSH://GIT@GIT.INVALID/ARCHIVE-TEAM/SAMPLE-PROJECT.git',
  ];

  const { git, check } = createFixture(t);
  git('remote', 'add', 'origin', UPSTREAM_HTTPS);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', FORK_HTTPS);

  for (const url of validUrls) {
    git('remote', 'set-url', 'fork', url);
    git('remote', 'set-url', '--push', 'fork', url);
    const result = check();
    assert.equal(result.ok, true, `expected valid fork URL: ${url}`);
    assert.deepEqual(result.targets, ['fork', 'disabled'], `unexpected targets for ${url}`);
    assertRedacted(result);
  }
});

test('rejects multiple --pushurl entries when a secondary URL leaks to Central or adds extra targets', t => {
  const cases = [
    {
      name: 'fork primary HTTPS + secondary Central HTTPS',
      setup: git => {
        git('remote', 'add', 'origin', UPSTREAM_HTTPS);
        git('remote', 'set-url', '--push', 'origin', 'no_push');
        git('remote', 'add', 'fork', FORK_HTTPS);
        git('remote', 'set-url', '--push', 'fork', FORK_HTTPS);
        git('remote', 'set-url', '--add', '--push', 'fork', UPSTREAM_HTTPS);
      },
      expectedTargets: ['invalid', 'disabled'],
    },
    {
      name: 'fork primary SSH + secondary Central SSH',
      setup: git => {
        git('remote', 'add', 'origin', UPSTREAM_HTTPS);
        git('remote', 'set-url', '--push', 'origin', 'no_push');
        git('remote', 'add', 'fork', FORK_SSH);
        git('remote', 'set-url', '--push', 'fork', FORK_SSH);
        git('remote', 'set-url', '--add', '--push', 'fork', UPSTREAM_SSH);
      },
      expectedTargets: ['invalid', 'disabled'],
    },
    {
      name: 'origin primary no_push + secondary Central HTTPS',
      setup: git => {
        git('remote', 'add', 'origin', UPSTREAM_HTTPS);
        git('remote', 'set-url', '--push', 'origin', 'no_push');
        git('remote', 'set-url', '--add', '--push', 'origin', UPSTREAM_HTTPS);
        git('remote', 'add', 'fork', FORK_HTTPS);
      },
      expectedTargets: ['fork', 'invalid'],
    },
    {
      name: 'fork with two distinct valid fork pushurls (HTTPS + SSH)',
      setup: git => {
        git('remote', 'add', 'fork', FORK_HTTPS);
        git('remote', 'set-url', '--push', 'fork', FORK_HTTPS);
        git('remote', 'set-url', '--add', '--push', 'fork', FORK_SSH);
      },
      expectedTargets: ['invalid'],
    },
    {
      name: 'origin with duplicate no_push entries',
      setup: git => {
        git('remote', 'add', 'origin', UPSTREAM_HTTPS);
        git('remote', 'set-url', '--push', 'origin', 'no_push');
        git('remote', 'set-url', '--add', '--push', 'origin', 'no_push');
        git('remote', 'add', 'fork', FORK_HTTPS);
      },
      expectedTargets: ['fork', 'invalid'],
    },
  ];

  for (const tc of cases) {
    const { git, check } = createFixture(t);
    tc.setup(git);
    const result = check();
    assert.equal(result.ok, false, tc.name);
    assert.deepEqual(result.targets, tc.expectedTargets, tc.name);
    assertRedacted(result);
  }
});

test('handles missing remotes, disabled-only remotes, and additional upstream remotes', t => {
  {
    const { check } = createFixture(t);
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, []);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['disabled']);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['other']);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    git('remote', 'add', 'upstream', UPSTREAM_SSH);
    const blocked = check();
    assert.equal(blocked.ok, false);
    assert.deepEqual(blocked.targets, ['fork', 'disabled', 'other']);
    assertRedacted(blocked);

    git('remote', 'set-url', '--push', 'upstream', 'no_push');
    const allowed = check();
    assert.equal(allowed.ok, true);
    assert.deepEqual(allowed.targets, ['fork', 'disabled', 'disabled']);
    assertRedacted(allowed);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('config', 'remote.origin.pushurl', '');
    git('remote', 'add', 'fork', FORK_HTTPS);
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['fork', 'other']);
    assertRedacted(result);
  }
});

test('rejects wrong-owner, non-TLS, credentialed, spoofed-host, and suffixed URLs', t => {
  const invalidUrls = [
    UPSTREAM_HTTPS,
    UPSTREAM_SSH,
    'ssh://git@git.invalid/Central/sample-project.git',
    'http://git.invalid/Archive-Team/sample-project.git',
    'git://git.invalid/Archive-Team/sample-project.git',
    'ssh://other@git.invalid/Archive-Team/sample-project.git',
    'https://user:secret-token@git.invalid/Archive-Team/sample-project.git',
    'https://git.invalid/Archive-Team/sample-project-copy.git',
    'https://git.invalid/Archive-Team/sample-project.git.bak',
    'https://git.invalid/Archive-Team/sample-project/extra',
    'https://git.invalid/Archive-Team/sample-project.git/extra',
    'https://git.invalid/Archive-Team/sample-project?ref=main',
    'https://git.invalid/Archive-Team/sample-project#main',
    'https://evil.invalid/Archive-Team/sample-project.git',
    'https://git.invalid.evil.invalid/Archive-Team/sample-project.git',
    'https://evil.invalid/git.invalid/Archive-Team/sample-project.git',
    'NO_PUSH',
    '/mnt/fake/local/sample-project.git',
    'file:///mnt/fake/Archive-Team/sample-project.git',
  ];

  const { git, check } = createFixture(t);
  git('remote', 'add', 'origin', UPSTREAM_HTTPS);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', FORK_HTTPS);

  for (const url of invalidUrls) {
    git('remote', 'set-url', '--push', 'fork', url);
    const result = check();
    assert.equal(result.ok, false, `expected invalid fork push URL: ${url}`);
    assert.deepEqual(result.targets, ['other', 'disabled'], `unexpected targets for ${url}`);
    assertRedacted(result, ['/mnt/fake', 'NO_PUSH', 'ref=main']);
  }
});

test('catches git pushInsteadOf/insteadOf rewrites and pushurl=no_push on fork', t => {
  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    git('config', `url.${UPSTREAM_HTTPS}.pushInsteadOf`, FORK_HTTPS);
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['other', 'disabled']);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    git('config', `url.${UPSTREAM_HTTPS}.insteadOf`, FORK_HTTPS);
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['other', 'disabled']);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'fork', FORK_HTTPS);
    git('remote', 'set-url', '--push', 'fork', 'no_push');
    const result = check();
    assert.equal(result.ok, false);
    assert.deepEqual(result.targets, ['disabled']);
    assertRedacted(result);
  }
});

test('rejects unborn repos, detached HEAD, and non-git directories; accepts feature branches', t => {
  {
    const { git, check } = createFixture(t, { commit: false });
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    const result = check();
    assert.equal(result.ok, false);
    assert.equal(result.head, null);
    assert.equal(result.branch, 'main');
    assert.deepEqual(result.targets, ['fork', 'disabled']);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t);
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    git('checkout', '-q', '--detach');
    const result = check();
    assert.equal(result.ok, false);
    assert.match(result.head, /^[0-9a-f]{7,}$/);
    assert.equal(result.branch, '');
    assert.deepEqual(result.targets, ['fork', 'disabled']);
    assertRedacted(result);
  }

  {
    const { check } = createFixture(t, { initGit: false });
    const result = check();
    assert.equal(result.ok, false);
    assert.equal(result.head, null);
    assert.equal(result.branch, null);
    assert.deepEqual(result.targets, []);
    assertRedacted(result);
  }

  {
    const { git, check } = createFixture(t, { branch: 'work-branch' });
    git('remote', 'add', 'origin', UPSTREAM_HTTPS);
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', FORK_HTTPS);
    const result = check();
    assert.equal(result.ok, true);
    assert.equal(result.branch, 'work-branch');
    assert.match(result.head, /^[0-9a-f]{7,}$/);
    assert.deepEqual(result.targets, ['fork', 'disabled']);
    assertRedacted(result);
  }
});
