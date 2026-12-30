import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync,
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
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';
import { parseHistory } from '../tools/flywheel-summary.mjs';
import { buildSummaryFromModule, summarizeRenderGraph } from '../tools/native-render-graph-summary.mjs';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);
const sha = buf => createHash('sha256').update(buf).digest('hex');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const VALID_FORK_URL = 'https://git.invalid/Archive-Team/sample-project.git';

function makeTemp(t, prefix = 'w6-rt91-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre5({ indexOffset = 64, sizeA = 24, sizeB = 16, seed = 1 } = {}) {
  const bytes = indexOffset + sizeA + sizeB + 16;
  const buf = Buffer.alloc(bytes);
  buf.write('EERT5000', 0, 'latin1');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(sizeB, 28);
  for (let i = 36; i < bytes; i++) buf[i] = (seed * 37 + i * 13) & 0xff;
  return buf;
}

function makeShipRepo(t, { shimExtra = '' } = {}) {
  const root = makeTemp(t, 'w6-rt91-ship-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const repo = join(root, 'repo');
  const bareFork = join(root, 'fork.git');
  const binDir = join(root, 'bin');
  const gitLog = join(root, 'git.jsonl');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(bareFork, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const baseEnv = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd, args) => {
    const res = spawnSync(realGit, ['-C', cwd, ...args], { encoding: 'utf8', env: baseEnv });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };

  git(bareFork, ['init', '-q', '--bare', '-b', 'main']);
  copyFileSync(TOOL('flywheel-ship.mjs'), join(repo, 'tools', 'flywheel-ship.mjs'));
  writeFileSync(join(repo, 'tools', 'flywheel-eval.mjs'), "console.log('stub eval ok');\n", 'utf8');
  writeFileSync(join(repo, 'README.md'), 'seed\n', 'utf8');

  git(repo, ['init', '-q', '-b', 'dev-build']);
  git(repo, ['config', 'user.name', 'Test User']);
  git(repo, ['config', 'user.email', 'test@example.invalid']);
  git(repo, ['config', 'commit.gpgSign', 'false']);
  git(repo, ['config', 'core.hooksPath', '/dev/null']);
  git(repo, ['add', 'README.md', 'tools/flywheel-ship.mjs', 'tools/flywheel-eval.mjs']);
  git(repo, ['commit', '-q', '-m', 'seed']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['push', '-q', bareFork, `${head}:refs/heads/main`, `${head}:refs/heads/dev-build`]);
  git(repo, ['remote', 'add', 'origin', 'https://git.invalid/Central/sample-project.git']);
  git(repo, ['remote', 'set-url', '--push', 'origin', 'no_push']);
  git(repo, ['remote', 'add', 'fork', VALID_FORK_URL]);
  git(repo, ['update-ref', 'refs/remotes/fork/main', head]);
  git(repo, ['update-ref', 'refs/remotes/fork/dev-build', head]);

  const shim = join(binDir, 'git');
  writeFileSync(
    shim,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(gitLog)}, JSON.stringify({ args, envKeys: Object.keys(process.env) }) + '\\n');
${shimExtra}
const isForkNet = (args[0] === 'fetch' || args[0] === 'push') && args[1] === 'fork';
const mapped = isForkNet
  ? ['-c', 'url.' + ${JSON.stringify(bareFork)} + '.insteadOf=' + ${JSON.stringify(VALID_FORK_URL)}, ...args]
  : args;
const r = spawnSync(${JSON.stringify(realGit)}, mapped, { stdio: 'inherit', env: process.env });
process.exit(r.status ?? 1);
`,
    'utf8',
  );
  chmodSync(shim, 0o755);

  const runShip = (args = [], extraEnv = {}) =>
    spawnSync(process.execPath, [join(repo, 'tools', 'flywheel-ship.mjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...baseEnv, PATH: `${binDir}:${process.env.PATH || ''}`, ...extraEnv },
    });

  return { root, repo, bareFork, gitLog, head, git, runShip };
}

function makeGitRepo(t) {
  const root = makeTemp(t, 'w6-rt91-git-');
  const emptyCfg = join(root, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const env = {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (...args) => {
    const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  };
  git('init', '-q', '-b', 'dev-build');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('remote', 'add', 'origin', 'https://example.invalid/upstream.git');
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', VALID_FORK_URL);
  return { root, env };
}

// ---------------------------------------------------------------------------
// 1. tools/generate-native-pins.mjs
// ---------------------------------------------------------------------------

test('RT-91 generate-native-pins rejects .tre symlinks and keeps the order of the mounts', t => {
  const root = makeTemp(t, 'w6-rt91-pins-');
  const outsideTre = join(makeTemp(t, 'w6-rt91-pins-out-'), 'data_01.tre');
  writeFileSync(outsideTre, makeTre5({ seed: 9 }));
  const game = smallGame(join(root, 'game'), {
    'swgsource_3.0.tre': makeTre5({ seed: 1 }),
    'swgsource_1.0.tre': makeTre5({ seed: 2 }),
    'swgsource_2.0.tre': null,
  });
  const outPath = join(root, 'indices.json'), env = { ...CPU_ENV, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
  const scan = () => spawnSync(process.execPath, [TOOL('generate-native-pins.mjs'), '--stock-dir', game, '--out-indices', outPath], { encoding: 'utf8', env });

  // A symlink among regular archives is refused loudly instead of silently followed or left out.
  symlinkSync(outsideTre, join(game, 'swgsource_2.0.tre'));
  const linked = scan();
  assert.equal(linked.status, 1);
  assert.match(linked.stderr, /Not a regular file: swgsource_2\.0\.tre/);
  assert.equal(existsSync(outPath), false);

  rmSync(join(game, 'swgsource_2.0.tre'));
  writeFileSync(join(game, 'swgsource_2.0.tre'), makeTre5({ seed: 3 }));
  const clean = scan();
  assert.equal(clean.status, 0, clean.stderr);
  const rows = JSON.parse(readFileSync(outPath, 'utf8')).filter(row => row.role === 'source');
  assert.deepEqual(rows.map(row => [row.name, row.priority]), [
    ['swgsource_2.0.tre', 3], ['swgsource_1.0.tre', 2], ['swgsource_3.0.tre', 1],
  ]);
  for (const row of rows) {
    const bytes = readFileSync(join(game, row.name));
    const offset = bytes.readUInt32LE(12), length = bytes.readUInt32LE(20) + bytes.readUInt32LE(28);
    assert.equal(row.sha256, sha(bytes.subarray(0, 36)));
    assert.equal(row.indexHash, sha(bytes.subarray(offset, offset + length)));
  }
});

// ---------------------------------------------------------------------------
// 2. tools/native-render-graph-summary.mjs
// ---------------------------------------------------------------------------

test('RT-91 native-render-graph-summary rejects non-array errors/warnings on --check', () => {
  for (const [label, ret, expectOk] of [
    ['missing both', { ok: true }, false],
    ['string errors', { ok: true, errors: 'oops', warnings: [] }, false],
    ['object errors', { ok: true, errors: { length: 0 }, warnings: [] }, false],
    ['null warnings', { ok: true, errors: [], warnings: null }, true],
    ['string warnings', { ok: true, errors: [], warnings: 'warn' }, true],
    ['object warnings', { ok: true, errors: [], warnings: { 0: 'warn' } }, true],
  ]) {
    const summary = buildSummaryFromModule({ validateGraphV4: () => ret }, {}, { check: true });
    assert.equal(summary.validation.ok, expectOk, label);
    assert.equal(summary.checkPassed, false, `${label}: checkPassed must be false`);
  }
});

test('RT-91 native-render-graph-summary rejects symlinked components and preserves relative imports', async t => {
  const outside = makeTemp(t, 'w6-rt91-rg-outside-');
  const validMod = 'export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n';
  writeFileSync(join(outside, 'render-graph-v4.mjs'), validMod);

  // Symlinked file
  const rootFileSym = makeTemp(t, 'w6-rt91-rg-file-');
  mkdirSync(join(rootFileSym, 'public', 'native'), { recursive: true });
  symlinkSync(join(outside, 'render-graph-v4.mjs'), join(rootFileSym, 'public', 'native', 'render-graph-v4.mjs'));
  await assert.rejects(() => summarizeRenderGraph({ root: rootFileSym, check: true }), /must not traverse symlinks/);

  // Symlinked intermediate directory (public/native)
  const rootDirSym = makeTemp(t, 'w6-rt91-rg-dir-');
  mkdirSync(join(rootDirSym, 'public'), { recursive: true });
  symlinkSync(outside, join(rootDirSym, 'public', 'native'));
  await assert.rejects(() => summarizeRenderGraph({ root: rootDirSym, check: true }), /must not traverse symlinks/);

  // Symlinked top directory (public)
  const outsidePub = makeTemp(t, 'w6-rt91-rg-pub-');
  mkdirSync(join(outsidePub, 'native'), { recursive: true });
  writeFileSync(join(outsidePub, 'native', 'render-graph-v4.mjs'), validMod);
  const rootPubSym = makeTemp(t, 'w6-rt91-rg-pubsym-');
  symlinkSync(outsidePub, join(rootPubSym, 'public'));
  await assert.rejects(() => summarizeRenderGraph({ root: rootPubSym, check: true }), /must not traverse symlinks/);

  // Relative import inside render-graph-v4.mjs still works.
  const relRoot = makeTemp(t, 'w6-rt91-rg-rel-');
  mkdirSync(join(relRoot, 'public', 'native'), { recursive: true });
  writeFileSync(join(relRoot, 'public', 'native', 'helper.mjs'), 'export const OK = true;\n');
  writeFileSync(
    join(relRoot, 'public', 'native', 'render-graph-v4.mjs'),
    "import { OK } from './helper.mjs';\nexport function validateGraphV4() { return { ok: OK, errors: [], warnings: [] }; }\n",
  );
  const relSummary = await summarizeRenderGraph({ root: relRoot, check: true });
  assert.equal(relSummary.checkPassed, true);
  assert.equal(relSummary.moduleSha256, sha(readFileSync(join(relRoot, 'public', 'native', 'render-graph-v4.mjs'))));
});

// ---------------------------------------------------------------------------
// 3. tools/flywheel-ship.mjs
// ---------------------------------------------------------------------------

test('RT-91 flywheel-ship strips extra git/loader env vars, fetches --no-tags, uses refs/remotes/fork/main, and blocks URL bypasses', t => {
  const h = makeShipRepo(t);
  // Create a conflicting local branch literally named "fork/main" pointing to a bogus commit
  // to prove flywheel-ship resolves refs/remotes/fork/main instead of unqualified fork/main.
  h.git(h.repo, ['commit', '--allow-empty', '-q', '-m', 'bogus local fork/main']);
  const bogus = h.git(h.repo, ['rev-parse', 'HEAD']);
  h.git(h.repo, ['branch', 'fork/main', bogus]);
  h.git(h.repo, ['reset', '--hard', '-q', h.head]);

  const poisonedEnv = {
    GIT_NAMESPACE: 'evil',
    GIT_REPLACE_REF_BASE: 'refs/evil/',
    GIT_SHALLOW_FILE: '/nonexistent-shallow',
    GIT_EXEC_PATH: '/nonexistent-exec',
    GIT_EXTERNAL_DIFF: 'false',
    GIT_ATTR_SOURCE: 'HEAD',
    GIT_TEMPLATE_DIR: '/nonexistent-tpl',
    GIT_PAGER: 'false',
    GIT_CEILING_DIRECTORIES: '/',
    GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
    GIT_SSH: 'false',
    GIT_SSH_COMMAND: 'false',
    GIT_ASKPASS: 'false',
    SSH_ASKPASS: 'false',
    GIT_PROXY_COMMAND: 'false',
    LD_PRELOAD: '/nonexistent.so',
    LD_LIBRARY_PATH: '/nonexistent-lib',
  };

  const res = h.runShip([], poisonedEnv);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const calls = readFileSync(h.gitLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const fetchCall = calls.find(c => c.args[0] === 'fetch');
  assert.deepEqual(fetchCall.args, ['fetch', 'fork', '--no-tags']);
  const revParseForkMain = calls.find(c => c.args[0] === 'rev-parse' && c.args.includes('refs/remotes/fork/main'));
  assert.ok(revParseForkMain, 'expected git rev-parse refs/remotes/fork/main');
  assert.equal(calls.some(c => c.args[0] === 'rev-parse' && c.args.includes('fork/main')), false);
  for (const key of Object.keys(poisonedEnv)) {
    assert.equal(fetchCall.envKeys.includes(key), false, `expected ${key} to be stripped`);
  }

  // Protected origin rewrite edge cases: :443, trailing dot, percent encoding, double encoding, malformed %ZZ, //, ?
  const bypassUrls = [
    'https://git.invalid:443/Central/sample-project.git',
    'https://git.invalid./Central/sample-project.git',
    'https://git.invalid.:443/Central/sample-project.git',
    'https://git.invalid/%43entral/sample-project.git',
    'https://%67it.invalid/%43%65ntral/sample-project.git',
    'https://git.invalid/%2543entral/sample-project.git',
    'https://git.invalid/%43entral/%ZZ',
    'https://git.invalid//central/sample-project.git',
    'https://git.invalid/central?ref=main',
  ];
  for (const url of bypassUrls) {
    const b = makeShipRepo(t);
    b.git(b.repo, ['config', `url.${url}.insteadOf`, 'https://example.invalid/proxy/']);
    const r = b.runShip([]);
    assert.notEqual(r.status, 0, `expected rewrite bypass blocked for ${url}`);
    assert.match(r.stderr, /ABORT: git url rewrite targets protected origin URL/, url);
  }
});

// ---------------------------------------------------------------------------
// 4. tools/flywheel-summary.mjs
// ---------------------------------------------------------------------------

test('RT-91 flywheel-summary strips extra env vars, rejects duplicate JSON keys, and rejects symlinked parent dirs / ELOOP', t => {
  // Duplicate keys (plain and unicode-escaped) and non-finite numbers rejected.
  assert.throws(() => parseHistory('{"ok":false,"ok":true}\n'), /Invalid JSON on line 1/);
  assert.throws(() => parseHistory('{"tests":1,"\\u0074ests":99}\n'), /Invalid JSON on line 1/);
  assert.throws(() => parseHistory('{"durationMs":1e309}\n'), /Invalid JSON on line 1/);

  // Extra env vars match flywheel-activity.mjs.
  const src = readFileSync(TOOL('flywheel-summary.mjs'), 'utf8');
  for (const key of [
    'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE',
    'GIT_EXEC_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE', 'GIT_TEMPLATE_DIR',
    'GIT_PAGER', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
    'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND',
    'LD_PRELOAD', 'LD_LIBRARY_PATH',
  ]) {
    assert.match(src, new RegExp(`'${key}'`), `flywheel-summary must strip ${key}`);
  }

  const repo = makeGitRepo(t);
  const outside = makeTemp(t, 'w6-rt91-sum-out-');
  const histFile = join(outside, 'history.jsonl');
  writeFileSync(histFile, '{"head":"abc123","tests":1,"pass":1,"fail":0,"skipped":0,"ok":true}\n');

  // Symlinked parent directory for explicit --history.
  const symParent = join(repo.root, 'sym-parent');
  symlinkSync(outside, symParent);
  const rParent = spawnSync(
    process.execPath,
    [TOOL('flywheel-summary.mjs'), '--repo', repo.root, '--history', join(symParent, 'history.jsonl')],
    { encoding: 'utf8', env: repo.env },
  );
  assert.equal(rParent.status, 1);
  assert.match(rParent.stderr, /History path must not be a symlink/);
  assert.equal(rParent.stderr.includes('sym-parent'), false);

  // Symlinked default .local directory.
  const localLinkRepo = makeGitRepo(t);
  mkdirSync(join(outside, 'flywheel'), { recursive: true });
  writeFileSync(join(outside, 'flywheel', 'history.jsonl'), '{"head":"abc","ok":true}\n');
  symlinkSync(outside, join(localLinkRepo.root, '.local'));
  const rLocal = spawnSync(
    process.execPath,
    [TOOL('flywheel-summary.mjs'), '--repo', localLinkRepo.root],
    { encoding: 'utf8', env: localLinkRepo.env },
  );
  assert.equal(rLocal.status, 1);
  assert.match(rLocal.stderr, /History path must not be a symlink/);

  // Symlink loop (ELOOP) returns clean error without leaking path.
  const loopA = join(repo.root, 'loop-a.jsonl');
  const loopB = join(repo.root, 'loop-b.jsonl');
  symlinkSync(loopB, loopA);
  symlinkSync(loopA, loopB);
  const rLoop = spawnSync(
    process.execPath,
    [TOOL('flywheel-summary.mjs'), '--repo', repo.root, '--history', loopA],
    { encoding: 'utf8', env: repo.env },
  );
  assert.equal(rLoop.status, 1);
  assert.match(rLoop.stderr, /History path must not be a symlink/);
  assert.equal(rLoop.stderr.includes('loop-a'), false);
});

// ---------------------------------------------------------------------------
// 5. tools/check-native-presentation.mjs
// ---------------------------------------------------------------------------

test('RT-91 check-native-presentation catches hidden >10s stall windows ending with a frame advance', () => {
  const sample = (ms, shown) => [ms, {
    id: 2, active: true, shown, failed: 0, width: 1920, height: 1080, displayMs: 123,
  }];

  for (const [label, rows] of [
    ['[0:1, 7500:1, 15000:2]', [sample(0, 1), sample(7500, 1), sample(15_000, 2)]],
    ['[0:1, 2500:2, 10000:2, 17500:3]', [sample(0, 1), sample(2500, 2), sample(10_000, 2), sample(17_500, 3)]],
    ['[0:1, 5000:1, 10001:2, 15000:3]', [sample(0, 1), sample(5000, 1), sample(10_001, 2), sample(15_000, 3)]],
  ]) {
    const res = evaluatePresentation(rows);
    assert.equal(res.ok, false, label);
    assert.equal(res.reason, 'stalled', label);
  }

  // Continuously advancing samples keep exact legacy behavior.
  const good = evaluatePresentation([sample(0, 208), sample(5000, 217), sample(10_000, 222), sample(15_000, 230)]);
  assert.equal(good.ok, true);
  assert.equal(good.reason, 'advancing');
  assert.equal(good.longestFlatMs, 0);

  const sparseAdv = evaluatePresentation([sample(0, 1), sample(7500, 2), sample(15_000, 3)]);
  assert.equal(sparseAdv.ok, true);
  assert.equal(sparseAdv.reason, 'advancing');
});
