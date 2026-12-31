import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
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
  formatDuration,
  formatMarkdownSummary,
  parseArgs,
} from '../tools/flywheel-summary.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SUMMARY_SCRIPT = join(REPO_ROOT, 'tools', 'flywheel-summary.mjs');
const SHIP_SCRIPT = join(REPO_ROOT, 'tools', 'flywheel-ship.mjs');
const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'w8-low1-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTempRepo(t, prefix = 'w8-low1-repo-') {
  const dir = makeTempDir(t, prefix);
  const emptyCfg = join(dir, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const env = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd, ...args) =>
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env });
  return { dir, env, git };
}

test('W8 flywheel-summary formatDuration rounds total tenths before dividing by 600', () => {
  assert.equal(formatDuration(119999), '2m 0.0s');
  assert.equal(formatDuration(119950), '2m 0.0s');
  assert.equal(formatDuration(119949), '1m 59.9s');
  assert.equal(formatDuration(60000), '1m 0.0s');
  assert.equal(formatDuration(65400), '1m 5.4s');
  assert.equal(formatDuration(3599999), '60m 0.0s');
});

test('W8 flywheel-summary escapeCell strips OSC (BEL and ST) and C0/DEL control chars', () => {
  const md = formatMarkdownSummary(
    [
      {
        head: 'ab\x1b]8;;https://evil.invalid\x07cd\x1b]0;title\x1b\\ef\x1b]2;c1\x9cgh',
        branch: 'ignored',
        ok: true,
        tests: 1,
        pass: 1,
        fail: 0,
        skipped: 0,
      },
      {
        head: '\x1b]0;only-osc\x07\x07\x7f',
        branch: 'br\x00\x01\x07\x08\x0b\x0c\x0e\x1f\x7fok\x1b[31m!',
        ok: true,
        tests: 1,
        pass: 1,
        fail: 0,
        skipped: 0,
      },
    ],
    { limit: 10, guard: { status: 'no_push', ok: true, remotesOk: true } },
  );
  assert.match(md, /\| `abcdefgh` \|/);
  assert.match(md, /branch `brok!`/);
  assert.match(md, /\| `—` \|/);
  assert.equal(/evil\.invalid|title|only-osc|\x1b|\x07|\x00|\x7f/.test(md), false);
});

test('W8 flywheel-summary --limit rejects non-safe integers including Infinity overflow', () => {
  assert.equal(parseArgs(['--limit', String(Number.MAX_SAFE_INTEGER)]).limit, Number.MAX_SAFE_INTEGER);
  assert.throws(() => parseArgs(['--limit', String(BigInt(Number.MAX_SAFE_INTEGER) + 1n)]), /Invalid --limit/);
  assert.throws(() => parseArgs(['--limit=999999999999999999999']), /Invalid --limit/);
  assert.throws(() => parseArgs(['--limit', '9'.repeat(400)]), /Invalid --limit/);
});

test('W8 flywheel-summary invalid UTF-8 locator scans raw Buffer line slices without latin1 copy', t => {
  const { dir, env, git } = makeTempRepo(t, 'w8-low1-utf8-');
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'dev-build');
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/upstream.git');
  git(repo, 'remote', 'set-url', '--push', 'origin', 'no_push');
  git(repo, 'remote', 'add', 'fork', VALID_FORK_URL);

  const hist = join(dir, 'bad-line3.jsonl');
  writeFileSync(
    hist,
    Buffer.concat([
      Buffer.from('{"head":"a1","ok":true}\n'),
      Buffer.from('{"head":"b2","note":"café"}\r\n'),
      Buffer.from('{"head":"c3","bad":"'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('"}\n'),
    ]),
  );
  const res = spawnSync(process.execPath, [SUMMARY_SCRIPT, '--repo', repo, '--history', hist], {
    encoding: 'utf8',
    env,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Invalid JSON on line 3: invalid UTF-8/);

  // Also test invalid UTF-8 on final line without trailing newline.
  const histNoNl = join(dir, 'bad-last-no-nl.jsonl');
  writeFileSync(
    histNoNl,
    Buffer.concat([
      Buffer.from('{"head":"a1","ok":true}\n'),
      Buffer.from('{"head":"b2","bad":"'),
      Buffer.from([0x80]),
    ]),
  );
  const resNoNl = spawnSync(process.execPath, [SUMMARY_SCRIPT, '--repo', repo, '--history', histNoNl], {
    encoding: 'utf8',
    env,
  });
  assert.equal(resNoNl.status, 1);
  assert.match(resNoNl.stderr, /Invalid JSON on line 2: invalid UTF-8/);

  const src = readFileSync(SUMMARY_SCRIPT, 'utf8');
  assert.doesNotMatch(src, /toString\(['"]latin1['"]\)/);
  assert.match(src, /raw\.indexOf\(0x0a/);
});

test('W8 flywheel-summary runs main when invoked through a symlink', t => {
  const linkDir = makeTempDir(t, 'w8-low1-sym-');
  const linkPath = join(linkDir, 'summary-link.mjs');
  symlinkSync(SUMMARY_SCRIPT, linkPath);
  const res = spawnSync(process.execPath, [linkPath, '--help'], {
    encoding: 'utf8',
    env: CPU_ENV,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Usage: node tools\/flywheel-summary\.mjs/);

  const src = readFileSync(SUMMARY_SCRIPT, 'utf8');
  assert.match(src, /realpathSync\(process\.argv\[1\]\)/);
});

test('W8 flywheel-ship rejects MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD, and BISECT_LOG states', t => {
  const cases = [
    ['MERGE_HEAD', 'merge', 'file'],
    ['CHERRY_PICK_HEAD', 'cherry-pick', 'file'],
    ['REVERT_HEAD', 'revert', 'file'],
    ['BISECT_LOG', 'bisect', 'file'],
    ['MERGE_HEAD', 'merge', 'dangling-symlink'],
  ];
  for (const [entry, label, kind] of cases) {
    const { dir, env, git } = makeTempRepo(t, 'w8-low1-ship-');
    const repo = join(dir, 'repo');
    const evalLog = join(dir, 'eval.log');
    mkdirSync(join(repo, 'tools'), { recursive: true });
    copyFileSync(SHIP_SCRIPT, join(repo, 'tools', 'flywheel-ship.mjs'));
    writeFileSync(
      join(repo, 'tools', 'flywheel-eval.mjs'),
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(evalLog)}, 'ran');\n`,
      'utf8',
    );
    writeFileSync(join(repo, 'README.md'), 'seed\n', 'utf8');
    git(repo, 'init', '-q', '-b', 'dev-build');
    git(repo, 'config', 'user.name', 'Test User');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'commit.gpgSign', 'false');
    git(repo, 'config', 'core.hooksPath', '/dev/null');
    git(repo, 'add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs');
    git(repo, 'commit', '-q', '-m', 'seed');
    git(repo, 'remote', 'add', 'origin', 'https://example.invalid/upstream.git');
    git(repo, 'remote', 'set-url', '--push', 'origin', 'no_push');
    git(repo, 'remote', 'add', 'fork', VALID_FORK_URL);

    const statePath = join(repo, '.git', entry);
    if (kind === 'file') {
      writeFileSync(statePath, 'deadbeef\n', 'utf8');
    } else {
      symlinkSync(join(dir, 'missing-target'), statePath);
    }

    const res = spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs')], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
    assert.notEqual(res.status, 0, `${entry} (${kind}) must abort`);
    assert.match(res.stderr, new RegExp(`ABORT: existing ${label} state found \\(${entry}\\)`));
    assert.throws(() => readFileSync(evalLog, 'utf8'), { code: 'ENOENT' });
  }
});
