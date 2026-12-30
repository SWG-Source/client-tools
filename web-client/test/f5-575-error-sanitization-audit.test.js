import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { clientTarget } from '../lib/deployment.js';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const CANARY_DIR_TOKEN = 'SYN_HOSTDIR_575_7788';
const CANARY_PASS = 'SYN_PASS_575_4411';
const CANARY_QUERY = 'SYN_QRY_575_6622';
const CANARY_AUTH = 'SYN_BEARER_575_3300';
const CANARY_COOKIE = 'SYN_COOKIE_575_2299';
const CRED_URL = `https://alice:${CANARY_PASS}@example.invalid/hook?token=${CANARY_QUERY}`;
const AUTH_STR = `Authorization: Bearer ${CANARY_AUTH}`;
const COOKIE_STR = `Cookie: session=${CANARY_COOKIE}; theme=dark`;
const QUERY_ARG = `https://example.invalid/api?token=${CANARY_QUERY}&mode=check`;

function makeTemp(t, tag = 'f5-575-') {
  const dir = mkdtempSync(join(tmpdir(), `${tag}${CANARY_DIR_TOKEN}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runTool(relPath, args, env = CPU_ENV, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [join(REPO_ROOT, relPath), ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
}

function assertNoCanary(text, label, extraSecrets = []) {
  for (const s of [CANARY_DIR_TOKEN, CANARY_PASS, CANARY_QUERY, CANARY_AUTH, CANARY_COOKIE, ...extraSecrets]) {
    assert.equal(text.includes(s), false, `${label}: leaked canary "${s}" in:\n${text}`);
  }
}

test('lib/deployment.js suppresses raw error.message', async t => {
  const root = makeTemp(t, 'f5-575-lib-');
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(format(...args));
  try {
    // Missing server-address.json + invalid JSON in ports.json (no error.code on SyntaxError).
    const depDir = join(root, 'dep');
    mkdirSync(depDir, { recursive: true });
    writeFileSync(join(depDir, 'ports.json'), `{bad ${CANARY_PASS}`, 'utf8');
    await clientTarget(depDir, join(root, 'no-server-address.json'));
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Local Docker preset unavailable \(error\)/);
  assertNoCanary(warnings[0], 'deployment.js warn');
});

test('flywheel-eval.mjs never prints err.stack or host paths to stderr on failure', t => {
  const root = makeTemp(t, 'f5-575-eval-');
  const reportDir = join(root, 'report-as-dir');
  const historyDir = join(root, 'history.jsonl');
  mkdirSync(reportDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });

  const dirRes = runTool('tools/flywheel-eval.mjs', ['--report', reportDir]);
  assert.equal(dirRes.status, 1);
  assert.match(dirRes.stderr, /flywheel error:/);
  assert.equal(/\bat\s+\S+:\d+:\d+/.test(dirRes.stderr), false, `stack frame leaked:\n${dirRes.stderr}`);
  assertNoCanary(dirRes.stderr, 'flywheel-eval --report dir', [reportDir]);

  const histRes = runTool('tools/flywheel-eval.mjs', ['--report', join(root, 'latest.json')]);
  assert.equal(histRes.status, 1);
  assert.match(histRes.stderr, /history\.jsonl path is not a regular file/);
  assert.equal(/\bat\s+\S+:\d+:\d+/.test(histRes.stderr), false, `stack frame leaked:\n${histRes.stderr}`);
  assertNoCanary(histRes.stderr, 'flywheel-eval history dir', [historyDir]);

  const optRes = runTool('tools/flywheel-eval.mjs', [`--${CRED_URL}`, 'val']);
  assert.equal(optRes.status, 1);
  assertNoCanary(optRes.stderr, 'flywheel-eval credentialed option');

  const missRes = runTool('tools/flywheel-eval.mjs', [`--${QUERY_ARG}`]);
  assert.equal(missRes.status, 1);
  assertNoCanary(missRes.stderr, 'flywheel-eval query option');
});

test('flywheel-summary.mjs redacts secrets and omits host paths in thrown errors and stderr', t => {
  const root = makeTemp(t, 'f5-575-sum-');
  const missing = join(root, 'missing.jsonl');
  const histDir = join(root, 'dir.jsonl');
  mkdirSync(histDir, { recursive: true });

  const r1 = runTool('tools/flywheel-summary.mjs', ['--history', missing, '--repo', root]);
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /History file not found/);
  assertNoCanary(r1.stderr, 'flywheel-summary missing', [missing]);

  const r2 = runTool('tools/flywheel-summary.mjs', ['--history', histDir, '--repo', root]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /EISDIR/);
  assertNoCanary(r2.stderr, 'flywheel-summary EISDIR', [histDir]);

  const r3 = runTool('tools/flywheel-summary.mjs', [CRED_URL]);
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /Unexpected argument:/);
  assertNoCanary(r3.stderr, 'flywheel-summary cred positional');

  const r4 = runTool('tools/flywheel-summary.mjs', [`--${AUTH_STR}`]);
  assert.equal(r4.status, 1);
  assertNoCanary(r4.stderr, 'flywheel-summary auth header');

  const r5 = runTool('tools/flywheel-summary.mjs', [`--${COOKIE_STR}`]);
  assert.equal(r5.status, 1);
  assertNoCanary(r5.stderr, 'flywheel-summary cookie header');
});

test('flywheel-doctor.mjs strips host path from syntax failure JSON report and redacts CLI args', async t => {
  const root = makeTemp(t, 'f5-575-doc-');
  const badRepo = join(root, 'repo');
  mkdirSync(join(badRepo, 'lib'), { recursive: true });
  mkdirSync(join(badRepo, 'public', 'native'), { recursive: true });
  mkdirSync(join(badRepo, 'tools'), { recursive: true });
  writeFileSync(join(badRepo, 'tools', 'broken.mjs'), 'export const x = (;\n', 'utf8');

  const rDoc = runTool('tools/flywheel-doctor.mjs', ['--json', '--root', badRepo]);
  assert.equal(rDoc.status, 1);
  const parsed = JSON.parse(rDoc.stdout);
  assert.equal(parsed.checks.syntax.ok, false);
  assert.equal(parsed.checks.syntax.failures.length, 1);
  assertNoCanary(JSON.stringify(parsed.checks.syntax.failures), 'flywheel-doctor syntax JSON report', [badRepo]);
  assert.match(parsed.checks.syntax.failures[0].error, /broken\.mjs/);

  const rArg = runTool('tools/flywheel-doctor.mjs', [CRED_URL]);
  assert.equal(rArg.status, 1);
  assertNoCanary(rArg.stderr, 'flywheel-doctor cred arg');

  const rCookie = runTool('tools/flywheel-doctor.mjs', [COOKIE_STR]);
  assert.equal(rCookie.status, 1);
  assertNoCanary(rCookie.stderr, 'flywheel-doctor cookie arg');
});

test('flywheel-activity.mjs and native-bench.mjs redact URL credentials, queries, and headers', () => {
  const rAct = runTool('tools/flywheel-activity.mjs', [CRED_URL]);
  assert.equal(rAct.status, 1);
  assertNoCanary(rAct.stderr, 'flywheel-activity cred arg');

  const rBench = runTool('tools/native-bench.mjs', [CRED_URL]);
  assert.equal(rBench.status, 2);
  assert.match(rBench.stderr, /Unexpected argument:/);
  assertNoCanary(rBench.stderr, 'native-bench cred arg');

  const rBenchOpt = runTool('tools/native-bench.mjs', [`--${QUERY_ARG}`]);
  assert.equal(rBenchOpt.status, 2);
  assertNoCanary(rBenchOpt.stderr, 'native-bench query option');
});

test('native-diag.mjs redacts positional and unknown-option URL credentials without changing F5-561 lines', () => {
  const rPos = runTool('tools/native-diag.mjs', [CRED_URL]);
  assert.equal(rPos.status, 2);
  assert.match(rPos.stderr, /Unexpected argument:/);
  assertNoCanary(rPos.stderr, 'native-diag positional cred URL');

  const rOpt = runTool('tools/native-diag.mjs', [`--${CRED_URL}`]);
  assert.equal(rOpt.status, 2);
  assert.match(rOpt.stderr, /Unknown option:/);
  assertNoCanary(rOpt.stderr, 'native-diag unknown option cred URL');
});

test('native-modules-check.mjs, native-render-graph-summary.mjs, and native-repo-summary.mjs strip host paths and secrets', t => {
  const root = makeTemp(t, 'f5-575-nm-');
  const fakeRepo = join(root, 'repo');
  mkdirSync(join(fakeRepo, 'public', 'native'), { recursive: true });
  mkdirSync(join(fakeRepo, 'lib', 'native-app.js'), { recursive: true }); // directory -> EISDIR
  mkdirSync(join(fakeRepo, 'public', 'native', 'render-graph-v4.mjs'), { recursive: true }); // directory -> EISDIR

  const nm = runTool('tools/native-modules-check.mjs', ['--root', fakeRepo, '--json']);
  assert.equal(nm.status, 1);
  const nmJson = JSON.parse(nm.stdout);
  assert.match(nmJson.error, /EISDIR/);
  assertNoCanary(nm.stdout, 'native-modules-check EISDIR JSON', [fakeRepo]);

  const nmCred = runTool('tools/native-modules-check.mjs', [CRED_URL]);
  assert.equal(nmCred.status, 2);
  assertNoCanary(nmCred.stderr, 'native-modules-check cred arg');

  const nmAuth = runTool('tools/native-modules-check.mjs', [`--${AUTH_STR}`]);
  assert.equal(nmAuth.status, 2);
  assertNoCanary(nmAuth.stderr, 'native-modules-check auth option');

  const nmMissing = join(root, 'no-such-repo');
  const rgMissing = runTool('tools/native-render-graph-summary.mjs', ['--root', nmMissing, '--json']);
  assert.equal(rgMissing.status, 1);
  assertNoCanary(rgMissing.stdout, 'native-render-graph-summary missing JSON', [nmMissing]);

  const rgEisdir = runTool('tools/native-render-graph-summary.mjs', ['--root', fakeRepo, '--json']);
  assert.equal(rgEisdir.status, 1);
  assertNoCanary(rgEisdir.stdout, 'native-render-graph-summary missing/dir JSON', [fakeRepo]);

  const rgCred = runTool('tools/native-render-graph-summary.mjs', [CRED_URL]);
  assert.equal(rgCred.status, 2);
  assertNoCanary(rgCred.stderr, 'native-render-graph-summary cred arg');

  const rsMissing = runTool('tools/native-repo-summary.mjs', ['--root', nmMissing, '--json']);
  assert.equal(rsMissing.status, 1);
  assert.match(JSON.parse(rsMissing.stdout).error, /Repository root directory not found/);
  assertNoCanary(rsMissing.stdout, 'native-repo-summary missing root JSON', [nmMissing]);

  const rsEisdir = runTool('tools/native-repo-summary.mjs', ['--root', fakeRepo, '--json', '--check']);
  assert.equal(rsEisdir.status, 1);
  const rsEisdirJson = JSON.parse(rsEisdir.stdout);
  assert.equal(rsEisdirJson.checkOk, false);
  assert.equal(rsEisdirJson.ownRoutes.present, false);
  assertNoCanary(rsEisdir.stdout, 'native-repo-summary dir native-app.js JSON', [fakeRepo]);
  assertNoCanary(rsEisdir.stderr, 'native-repo-summary dir native-app.js stderr', [fakeRepo]);

  const rsCred = runTool('tools/native-repo-summary.mjs', [CRED_URL]);
  assert.equal(rsCred.status, 2);
  assertNoCanary(rsCred.stderr, 'native-repo-summary cred arg');

  // Verify dynamic import error in native-modules-check redacts file:// paths.
  const dynRepo = join(root, 'dyn');
  mkdirSync(join(dynRepo, 'lib'), { recursive: true });
  mkdirSync(join(dynRepo, 'public', 'native'), { recursive: true });
  writeFileSync(
    join(dynRepo, 'lib', 'native-app.js'),
    "const OWN = new Map([['bad.mjs', ['native/bad.mjs', 'text/javascript']]]);\nexport { OWN };\n",
    'utf8',
  );
  writeFileSync(join(dynRepo, 'public', 'native', 'bad.mjs'), "import './does-not-exist-575.mjs';\n", 'utf8');
  const dyn = runTool('tools/native-modules-check.mjs', ['--root', dynRepo, '--json']);
  assert.equal(dyn.status, 1);
  const dynJson = JSON.parse(dyn.stdout);
  assert.equal(dynJson.modules.length, 1);
  assertNoCanary(dynJson.modules[0].importError ?? '', 'native-modules-check importError file://', [dynRepo]);
  assertNoCanary(JSON.stringify(dynJson.modules[0].errors), 'native-modules-check errors file://', [dynRepo]);
});

test('generate-native-pins.mjs uses basename instead of host directory path in errors', t => {
  const root = makeTemp(t, 'f5-575-pins-');
  const game = smallGame(join(root, 'game'));
  const linkPath = join(root, 'out-link.json');
  symlinkSync(join(root, 'target.json'), linkPath);

  const symRes = runTool('tools/generate-native-pins.mjs', [
    '--stock-dir', game,
    '--out-indices', linkPath,
  ]);
  assert.equal(symRes.status, 1);
  assert.match(symRes.stderr, /Refusing to write through symlink/);
  assertNoCanary(symRes.stderr, 'generate-native-pins symlink error', [root]);

  const dirAsBase = join(root, 'base-dir.json');
  mkdirSync(dirAsBase, { recursive: true });
  const dirRes = runTool('tools/generate-native-pins.mjs', [
    '--base-indices', dirAsBase,
    '--out-indices', join(root, 'out.json'),
  ]);
  assert.equal(dirRes.status, 1);
  assertNoCanary(dirRes.stderr, 'generate-native-pins non-regular error', [root]);
});
