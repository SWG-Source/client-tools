import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';
import {
  percentile,
  runBench,
  summarizeSamples,
} from '../tools/native-bench.mjs';
import {
  collectDiagnostics,
  fetchLoopbackJson,
  parseArgs as parseDiagArgs,
  STATUS_PATH,
} from '../tools/native-diag.mjs';
import {
  auditNativeModules,
  main as mainModules,
  parseArgs as parseModulesArgs,
} from '../tools/native-modules-check.mjs';
import {
  buildSummaryFromModule,
  formatMarkdown,
  main as mainGraph,
  parseArgs as parseGraphArgs,
  summarizeRenderGraph,
} from '../tools/native-render-graph-summary.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix = 'f5-688-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  return full;
}

function tryMkfifo(fifoPath) {
  const res = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
  return res.status === 0;
}

function runCli(relPath, args, { cwd = REPO_ROOT, input = undefined, env = CPU_ENV, timeout = 10_000 } = {}) {
  const res = spawnSync(process.execPath, [join(REPO_ROOT, relPath), ...args], {
    cwd,
    env,
    input,
    encoding: 'utf8',
    timeout,
  });
  if (res.error) throw res.error;
  return res;
}

function cleanGitEnv(extra = {}) {
  const env = { ...CPU_ENV, ...extra };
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

function initMinimalRepo(t, branch = 'main') {
  const dir = makeTempDir(t, 'f5-688-git-');
  const env = cleanGitEnv({
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  });
  const git = (...args) => {
    const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(dir, 'README.md'), 'seed\n', 'utf8');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'seed');
  git('remote', 'add', 'origin', 'https://example.invalid/upstream.git');
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', 'https://git.invalid/Archive-Team/sample-project.git');
  return { dir, env, git };
}

test('native-diag redacts secrets in --port, --timeout, validateTimeoutMs, path, and custom auth headers', async () => {
  const secretUrl = 'https://alice:pw_f5688_port@example.test/api?token=tok_f5688_port';
  const authHeader = 'Authorization: AWS4-HMAC-SHA256 Credential=cred_f5688_id/20261221, Signature=sig_f5688_val';
  const apiKeyHeader = 'X-Api-Key: xkey_f5688_secret';
  const bareSecret = 'api_key=bare_f5688_key password=bare_f5688_pw';
  const nullProto = Object.create(null);

  for (const fn of [
    () => parseDiagArgs([`--port=${secretUrl}`]),
    () => parseDiagArgs([`--timeout=${secretUrl}`]),
    () => parseDiagArgs([`--port=${authHeader}`]),
    () => parseDiagArgs([`--timeout=${apiKeyHeader}`]),
    () => parseDiagArgs([`--url=${bareSecret}`]),
  ]) {
    assert.throws(fn, (err) => {
      assert.doesNotMatch(
        err.message,
        /pw_f5688_port|tok_f5688_port|cred_f5688_id|sig_f5688_val|xkey_f5688_secret|bare_f5688_key|bare_f5688_pw/,
      );
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    });
  }

  await assert.rejects(
    () => fetchLoopbackJson('http://127.0.0.1:8787', `/bad?token=tok_f5688_path`),
    (err) => {
      assert.doesNotMatch(err.message, /tok_f5688_path/);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );
  await assert.rejects(
    () => fetchLoopbackJson('http://127.0.0.1:8787', STATUS_PATH, { timeoutMs: 'password=tok_f5688_to' }),
    (err) => {
      assert.doesNotMatch(err.message, /tok_f5688_to/);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );
  await assert.rejects(
    () => fetchLoopbackJson('http://127.0.0.1:8787', STATUS_PATH, { timeoutMs: nullProto }),
    (err) => {
      assert.match(err.message, /\[unserializable\]/);
      return true;
    },
  );
});

test('native-diag tears down streaming 302 redirect sockets immediately without hanging', async (t) => {
  let reqDestroyed = false;
  const server = createServer((req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:1/evil', 'Content-Type': 'text/plain' });
    res.write('x'.repeat(1024));
    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer);
        return;
      }
      res.write('y'.repeat(1024));
    }, 20);
    req.on('close', () => {
      reqDestroyed = true;
      clearInterval(timer);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const t0 = performance.now();
  const report = await collectDiagnostics(origin, { timeoutMs: 2000 });
  const elapsed = performance.now() - t0;

  assert.equal(report.ok, false);
  assert.equal(report.status.error, 'redirect');
  assert.equal(report.udpStats.error, 'redirect');
  assert.ok(elapsed < 1000, `redirect handling took too long: ${elapsed.toFixed(1)} ms`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(reqDestroyed, true, 'expected server request socket to close after 302 redirect');
});

test('native-bench guards non-object options, non-array inputs, and redacts secrets in thrown errors', async () => {
  const nullProto = Object.create(null);

  for (const bad of [null, 'str', 123, []]) {
    await assert.rejects(() => runBench(bad), /Options must be an object/);
  }
  await assert.rejects(
    () => runBench({ iterations: 'api_key=bench_f5688_iter' }),
    (err) => {
      assert.doesNotMatch(err.message, /bench_f5688_iter/);
      assert.match(err.message, /Invalid iterations:.*\[REDACTED\]/);
      return true;
    },
  );
  await assert.rejects(
    () => runBench({ warmup: 'X-Api-Key: bench_f5688_warm' }),
    (err) => {
      assert.doesNotMatch(err.message, /bench_f5688_warm/);
      assert.match(err.message, /Invalid warmup:.*\[REDACTED\]/);
      return true;
    },
  );
  await assert.rejects(
    () => runBench({ archiveBytes: nullProto }),
    /Invalid archiveBytes: \[unserializable\]/,
  );

  assert.throws(() => percentile(null, 50), /empty sample array/);
  assert.throws(() => percentile('123', 50), /empty sample array/);
  assert.throws(
    () => percentile([1, 2], 'password=pct_f5688_pw'),
    (err) => {
      assert.doesNotMatch(err.message, /pct_f5688_pw/);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );
  assert.throws(() => summarizeSamples(null, 0, 1), /No latency samples recorded/);
  assert.throws(
    () => summarizeSamples(['token=sum_f5688_tok'], 0, 1),
    (err) => {
      assert.doesNotMatch(err.message, /sum_f5688_tok/);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );
});

test('native-modules-check rejects NUL --root, symlinked lib/native-app.js escape, redacts validator warnings, and survives circular null-proto issues', async (t) => {
  assert.throws(() => parseModulesArgs(['--root=/tmp/a\0b']), /Missing value for --root/);
  let modErr = '';
  const nulCode = await mainModules(['--root=/tmp/a\0b'], {
    stdout: { write() {} },
    stderr: { write(chunk) { modErr += chunk; } },
  });
  assert.equal(nulCode, 2);
  assert.match(modErr, /Missing value for --root/);

  await assert.rejects(() => auditNativeModules({ root: '/tmp/a\0b' }), /Invalid root directory/);

  // Symlinked lib/native-app.js escaping root must fail closed (symlinked public/native dir is allowed by native-cli-error-paths).
  const repo = makeTempDir(t, 'f5-688-mod-repo-');
  const outside = makeTempDir(t, 'f5-688-mod-out-');
  const extApp = writeRel(
    outside,
    'native-app.js',
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  mkdirSync(join(repo, 'lib'), { recursive: true });
  mkdirSync(join(repo, 'public/native'), { recursive: true });
  symlinkSync(extApp, join(repo, 'lib/native-app.js'));
  await assert.rejects(() => auditNativeModules({ root: repo }), /escapes repository root/);

  // Redact secrets in validateGraphV3/V4 warnings and survive circular null-proto warning objects.
  const repo2 = makeTempDir(t, 'f5-688-mod-warn-');
  writeRel(
    repo2,
    'lib/native-app.js',
    "const OWN = new Map([['native-g.mjs', ['native/g.mjs', 'text/javascript']]]);\n",
  );
  writeRel(
    repo2,
    'public/native/g.mjs',
    `export function validateGraphV4() {
      const circ = Object.create(null);
      circ.self = circ;
      return {
        ok: true,
        errors: [],
        warnings: [
          'Authorization: AWS4-HMAC-SHA256 Credential=mod_f5688_cred, Signature=mod_f5688_sig',
          'X-Api-Key: mod_f5688_xkey',
          circ,
        ],
      };
    }\n`,
  );
  const report = await auditNativeModules({ root: repo2 });
  assert.equal(report.ok, true);
  assert.equal(report.modules.length, 1);
  const joinedWarnings = report.modules[0].warnings.join('\n');
  assert.doesNotMatch(joinedWarnings, /mod_f5688_cred|mod_f5688_sig|mod_f5688_xkey/);
  assert.match(joinedWarnings, /\[REDACTED\]/);
  assert.match(joinedWarnings, /\[unserializable\]/);

  // FIFO at lib/native-app.js must fail cleanly without hanging.
  const fifoRepo = makeTempDir(t, 'f5-688-mod-fifo-');
  mkdirSync(join(fifoRepo, 'lib'), { recursive: true });
  mkdirSync(join(fifoRepo, 'public/native'), { recursive: true });
  const ownFifo = join(fifoRepo, 'lib/native-app.js');
  if (tryMkfifo(ownFifo)) {
    const res = runCli('tools/native-modules-check.mjs', ['--root', fifoRepo], { timeout: 5000 });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Not a regular file/);
  }
});

test('native-render-graph-summary rejects NUL --root, runaway MAX_UBO_BINDINGS, symlink escape, and circular issues', async (t) => {
  assert.throws(() => parseGraphArgs(['--root=/tmp/a\0b']), /Missing value for --root/);
  let graphErr = '';
  const nulCode = await mainGraph(['--root=/tmp/a\0b'], {
    stdout: { write() {} },
    stderr: { write(chunk) { graphErr += chunk; } },
  });
  assert.equal(nulCode, 2);
  assert.match(graphErr, /Missing value for --root/);

  await assert.rejects(() => summarizeRenderGraph({ root: '/tmp/a\0b' }), /Invalid root directory/);

  const repo = makeTempDir(t, 'f5-688-graph-repo-');
  const outside = makeTempDir(t, 'f5-688-graph-out-');
  writeRel(outside, 'render-graph-v4.mjs', 'export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n');
  mkdirSync(join(repo, 'public/native'), { recursive: true });
  symlinkSync(join(outside, 'render-graph-v4.mjs'), join(repo, 'public/native/render-graph-v4.mjs'));
  await assert.rejects(() => summarizeRenderGraph({ root: repo }), /must not traverse symlinks/);

  // Runaway MAX_UBO_BINDINGS must fail cleanly instead of OOMing.
  assert.throws(
    () => buildSummaryFromModule({
      MAX_UBO_BINDINGS: 1_000_000_000,
      validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
    }),
    /Invalid UBO slot limit/,
  );

  // formatMarkdown must not throw on circular issues (normalized or raw null-proto).
  const circ = Object.create(null);
  circ.self = circ;
  const summary = buildSummaryFromModule({
    validateGraphV4: () => ({ ok: false, errors: [circ], warnings: [] }),
  });
  const md = formatMarkdown(summary);
  assert.match(md, /## Validation Issues/);
  const rawMd = formatMarkdown({
    ...summary,
    validation: { ...summary.validation, errors: [circ] },
  });
  assert.match(rawMd, /\[unserializable\]/);
});

test('flywheel-remotes handles invalid repoRoot inputs and legacy FIFO/symlink entries safely', (t) => {
  for (const badRoot of [null, undefined, '', '/tmp/a\0b', 42]) {
    const res = runGateRemotes(badRoot);
    assert.equal(res.ok, false);
    assert.deepEqual(res.targets, ['invalid']);
    assert.equal(res.head, null);
    assert.equal(res.branch, null);
  }

  const repo = initMinimalRepo(t);
  const branchesPath = join(repo.dir, '.git', 'branches');
  rmSync(branchesPath, { recursive: true, force: true });
  if (tryMkfifo(branchesPath)) {
    const res = runGateRemotes(repo.dir);
    assert.equal(res.ok, false);
    assert.ok(res.targets.includes('invalid'));
  }
});

test('flywheel-ship detects dangling symlink rebase-merge state and redacts extended secrets', (t) => {
  const repo = initMinimalRepo(t);
  const toolsDir = join(repo.dir, 'tools');
  mkdirSync(toolsDir, { recursive: true });
  const shipCopy = join(toolsDir, 'flywheel-ship.mjs');
  writeFileSync(shipCopy, readFileSync(join(REPO_ROOT, 'tools/flywheel-ship.mjs')));
  repo.git('add', 'tools/flywheel-ship.mjs');
  repo.git('commit', '-q', '-m', 'add ship copy');

  // Create a dangling symlink at .git/rebase-merge — existsSync() misses this, lstatSync() catches it.
  symlinkSync(join(repo.dir, 'does-not-exist-rebase'), join(repo.dir, '.git', 'rebase-merge'));
  const res = spawnSync(process.execPath, [shipCopy], {
    cwd: repo.dir,
    env: repo.env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 1);
  assert.match(res.stderr, /existing rebase state found \(rebase-merge\)/);
  assert.doesNotMatch(res.stderr, /\n\s+at\s+/);

  const shipSrc = readFileSync(join(REPO_ROOT, 'tools/flywheel-ship.mjs'), 'utf8');
  assert.match(shipSrc, /lstatSync\(p,\s*\{\s*throwIfNoEntry:\s*false\s*\}\)/);
  assert.match(shipSrc, /if \(!commonOut\) throw Error/);
});

test('flywheel-eval redacts extended secret formats and handles non-directory reports/wave3 safely', (t) => {
  const badArgs = [
    [['--unknown', 'X-Api-Key: eval_f5688_xkey'], false],
    [['--api_key=eval_f5688_bare'], true],
    [['--Authorization: AWS4-HMAC-SHA256 Credential=eval_f5688_cred, Signature=eval_f5688_sig'], true],
    [['--password=eval_f5688_pw'], true],
  ];
  for (const [args, expectMarker] of badArgs) {
    const res = runCli('tools/flywheel-eval.mjs', args);
    assert.equal(res.status, 1);
    assert.doesNotMatch(res.stderr, /eval_f5688_xkey|eval_f5688_bare|eval_f5688_cred|eval_f5688_sig|eval_f5688_pw/);
    if (expectMarker) assert.match(res.stderr, /\[REDACTED\]/);
  }

  const evalSrc = readFileSync(join(REPO_ROOT, 'tools/flywheel-eval.mjs'), 'utf8');
  assert.match(evalSrc, /res\.on\('error',\s*bad\)/);
  assert.match(evalSrc, /res\.on\('close',[\s\S]*Connection closed prematurely/);
  assert.match(evalSrc, /child\.stdout\.on\('error'/);
  assert.match(evalSrc, /child\.stderr\.on\('error'/);
  assert.match(evalSrc, /openSync\(tmp,\s*'wx'/);
  assert.match(evalSrc, /lstatSync\(dir,\s*\{\s*throwIfNoEntry:\s*false\s*\}\)/);

  // Also ensure a FIFO at history.jsonl is rejected before running any tests.
  const dir = makeTempDir(t, 'f5-688-eval-fifo-');
  const hist = join(dir, 'history.jsonl');
  if (tryMkfifo(hist)) {
    const res = runCli('tools/flywheel-eval.mjs', ['--report', join(dir, 'latest.json')], { timeout: 5000 });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /history\.jsonl path is not a regular file/);
  }
});

test('check-native-presentation, check-native-viewport, and redaction handle adversarial inputs quickly', (t) => {
  // Sparse array and -0 timestamp behavior.
  const sparse = [];
  sparse.length = 2;
  assert.deepEqual(evaluatePresentation(sparse), { ok: false, reason: 'shape' });
  const resBadArg = runCli('tools/check-native-presentation.mjs', ['--token=pres_f5688_tok'], {
    input: '[]',
  });
  assert.equal(resBadArg.status, 2);
  assert.doesNotMatch(resBadArg.stderr, /pres_f5688_tok/);

  // check-native-viewport leaves no temp dirs on bad CLI args.
  const vpTmp = makeTempDir(t, 'f5-688-vp-');
  const vpRes = runCli('tools/check-native-viewport.mjs', ['--chromium', 'relative/path'], {
    env: { ...CPU_ENV, TMPDIR: vpTmp },
  });
  assert.notEqual(vpRes.status, 0);
  assert.deepEqual(readdirSync(vpTmp), []);

  // Adversarial large secret-like argument must redact linearly (no ReDoS).
  const huge = 'a:a'.repeat(16_000);
  const t0 = performance.now();
  const benchRes = runCli('tools/native-bench.mjs', [`--format=${huge}`]);
  const elapsed = performance.now() - t0;
  assert.equal(benchRes.status, 2);
  assert.ok(elapsed < 2000, `native-bench redaction took ${elapsed.toFixed(1)} ms`);
});
