import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLS = Object.freeze({
  diag: join(REPO_ROOT, 'tools', 'native-diag.mjs'),
  bench: join(REPO_ROOT, 'tools', 'native-bench.mjs'),
  modules: join(REPO_ROOT, 'tools', 'native-modules-check.mjs'),
  graph: join(REPO_ROOT, 'tools', 'native-render-graph-summary.mjs'),
  repo: join(REPO_ROOT, 'tools', 'native-repo-summary.mjs'),
  flywheelEval: join(REPO_ROOT, 'tools', 'flywheel-eval.mjs'),
});

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const UNHANDLED_RE = /UnhandledPromiseRejection|unhandled rejection|Unhandled promise rejection/i;
const IGNORED_DIRS = new Set(['.git', 'node_modules']);
const BENCH_TMP_PREFIX = 'swg-native-bench-';
const FLYWHEEL_TMP_PREFIX = 'swg-flywheel-';

function runCli(scriptPath, args, { cwd = REPO_ROOT, timeout = 15000, env = CPU_ENV } = {}) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

async function runCliAsync(scriptPath, args, { cwd = REPO_ROOT, timeout = 15000 } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      cwd,
      env: CPU_ENV,
      encoding: 'utf8',
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { status: 0, signal: null, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    if (typeof err.code !== 'number' && err.signal == null) throw err;
    return {
      status: err.code ?? null,
      signal: err.signal ?? null,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

function assertCleanNonZero(res, expectedStatus, label) {
  assert.equal(res.signal, null, `${label}: killed by signal ${res.signal}`);
  assert.equal(
    res.status,
    expectedStatus,
    `${label}: expected exit ${expectedStatus}, got ${res.status} (stdout: ${res.stdout.slice(0, 200)}, stderr: ${res.stderr.slice(0, 200)})`,
  );
  assert.doesNotMatch(res.stdout, UNHANDLED_RE, `${label}: unhandled rejection in stdout`);
  assert.doesNotMatch(res.stderr, UNHANDLED_RE, `${label}: unhandled rejection in stderr`);
  assert.ok(res.stderr.length < 4096, `${label}: stderr unexpectedly verbose (${res.stderr.length} chars)`);
  assert.ok(res.stdout.length < 8192, `${label}: stdout unexpectedly verbose (${res.stdout.length} chars)`);
}

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function snapshotTree(rootDir) {
  const entries = [];
  function walk(dir) {
    const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = join(dir, item.name);
      const rel = relative(rootDir, full).split(sep).join('/');
      const st = lstatSync(full);
      if (st.isDirectory()) {
        entries.push(`D:${rel}`);
        walk(full);
      } else if (st.isSymbolicLink()) {
        entries.push(`L:${rel}->${readlinkSync(full)}`);
      } else if (st.isFile()) {
        const digest = createHash('sha256').update(readFileSync(full)).digest('hex');
        entries.push(`F:${rel}:${st.size}:${digest}`);
      } else {
        entries.push(`O:${rel}:${st.mode}:${st.size}`);
      }
    }
  }
  walk(rootDir);
  return entries.join('\n');
}

function makeValidModulesFixture(t, prefix = 'swg-err-mod-') {
  const root = makeTempDir(t, prefix);
  writeRel(
    root,
    'lib/native-app.js',
    "const OWN = new Map([\n  ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],\n]);\nexport { OWN };\n",
  );
  writeRel(root, 'public/native/alpha.mjs', 'export const alpha = 1;\n');
  return root;
}

function makeValidRepoFixture(t, prefix = 'swg-err-repo-') {
  const root = makeTempDir(t, prefix);
  writeRel(root, 'README.md', '# Fixture\n');
  writeRel(root, 'public/native/alpha.mjs', 'export const a = 1;\n');
  writeRel(root, 'test/sample.test.js', '// test\n');
  writeRel(root, 'tools/tool.mjs', '// tool\n');
  writeRel(root, 'docs/index.md', '# Docs\n[root](../README.md)\n');
  writeRel(
    root,
    'native/platform/engine/client/library/clientAudio/src/win32/GameAudio.h',
    'int audio = 1;\n',
  );
  writeRel(
    root,
    'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/GameAudio.h',
    'int audio = 1;\n',
  );
  writeRel(
    root,
    'lib/native-app.js',
    "const OWN = new Map([\n  ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],\n]);\n",
  );
  return root;
}

function makeValidGraphSource(extra = '') {
  return [
    "export const RENDER_GRAPH_V4_SCHEMA_VERSION = '4.0.0-fixture';",
    'export const MAX_UBO_BINDINGS = 24;',
    'export const TEXTURE_UNITS_V4 = [];',
    'export const UBO_BINDINGS_V4 = [];',
    'export const RENDER_GRAPH_V4_PASSES = [];',
    "export const VRAM_BUDGETS_V4 = { '1080p': { width: 1920, height: 1080, targets: [] } };",
    'export function validateGraphV4() {',
    '  return { ok: true, errors: [], warnings: [], topologicalOrder: [], stats: { passCount: 0 } };',
    '}',
    extra,
  ].join('\n');
}

async function startCustomServer(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('native-diag.mjs: empty/duplicate/leading-zero/bound flags and corrupt JSON payloads', async t => {
  const badArgCases = [
    { args: ['--url='], match: /Missing value for --url/ },
    { args: ['--port='], match: /Missing value for --port/ },
    { args: ['--timeout='], match: /Missing value for --timeout/ },
    { args: ['--timeout', '-1'], match: /Invalid --timeout value/ },
    { args: ['--timeout', '099'], match: /Invalid --timeout value/ },
    { args: ['--timeout', '99'], match: /Invalid --timeout value/ },
    { args: ['--timeout', '60001'], match: /Invalid --timeout value/ },
    { args: ['--port', '08787'], match: /Invalid --port value/ },
    { args: ['--port', '65536'], match: /Invalid --port value/ },
    { args: ['--port', '8787.0'], match: /Invalid --port value/ },
    { args: ['--json=true'], match: /Unknown option: --json/ },
    { args: ['--help=1'], match: /Unknown option: --help/ },
    { args: ['-j'], match: /Unexpected argument: -j/ },
    { args: ['--url', 'http://127.0.0.1:8787', '--port', '8788'], match: /mutually exclusive/ },
  ];
  for (const { args, match } of badArgCases) {
    const label = `native-diag ${args.join(' ')}`;
    const res = runCli(TOOLS.diag, args);
    assertCleanNonZero(res, 2, label);
    assert.equal(res.stdout, '', `${label}: expected empty stdout`);
    assert.match(res.stderr, match, `${label}: unexpected stderr`);
  }
  // RT-91: --help/-h takes precedence over --url/--port/--timeout validation.
  const helpPrecedence = runCli(TOOLS.diag, ['--url', 'http://evil.invalid', '--help']);
  assert.equal(helpPrecedence.status, 0);
  assert.match(helpPrecedence.stdout, /^Usage:/);
  assert.equal(helpPrecedence.stderr, '');

  // Duplicate --url applies last-flag-wins against an ephemeral loopback mock server.
  const okOrigin = await startCustomServer(t, (req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (req.url === '/native/status.json') {
      res.writeHead(200);
      res.end(JSON.stringify({
        ready: true,
        edition: 'historical',
        entry: 'SwgClient.mjs',
        present: 'wasm64',
        cfgs: ['client.cfg'],
        args: [],
        profileNamespace: 'default',
        archivesConfigured: true,
        udp: 'loopback',
      }));
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({
      activeSessions: 0,
      packetsIn: 0,
      packetsOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      droppedPackets: 0,
      rejectedOrigins: 0,
    }));
  });
  const dupRes = await runCliAsync(TOOLS.diag, ['--url', 'http://127.0.0.1:1', '--url', okOrigin, '--json']);
  assert.equal(dupRes.signal, null);
  assert.equal(dupRes.status, 0, dupRes.stderr);
  assert.equal(dupRes.stderr, '');
  const dupJson = JSON.parse(dupRes.stdout);
  assert.equal(dupJson.ok, true);
  assert.equal(dupJson.origin, okOrigin);

  // Corrupt JSON, wrong content-type, schema violation, and HTTP 500 error token.
  const badOrigin = await startCustomServer(t, (req, res) => {
    if (req.url === '/native/status.json') {
      res.setHeader('content-type', 'application/json');
      res.writeHead(200);
      res.end('{not-valid-json');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.writeHead(500);
    res.end(JSON.stringify({ error: 'internal_boom' }));
  });
  const badJsonRes = await runCliAsync(TOOLS.diag, ['--url', badOrigin, '--json']);
  assertCleanNonZero(badJsonRes, 1, 'native-diag corrupt json + 500');
  assert.equal(badJsonRes.stderr, '');
  const badReport = JSON.parse(badJsonRes.stdout);
  assert.equal(badReport.ok, false);
  assert.equal(badReport.status.error, 'invalid json');
  assert.equal(badReport.udpStats.httpStatus, 500);
  assert.equal(badReport.udpStats.error, 'internal_boom');

  // Wrong status type and negative udp-stats counter.
  const badSchemaOrigin = await startCustomServer(t, (req, res) => {
    res.setHeader('content-type', 'application/json');
    res.writeHead(200);
    if (req.url === '/native/status.json') {
      res.end(JSON.stringify({ ready: 'yes', cfgs: [], args: [], archivesConfigured: true }));
    } else {
      res.end(JSON.stringify({ activeSessions: -1, packetsIn: 0, packetsOut: 0, bytesIn: 0, bytesOut: 0, droppedPackets: 0, rejectedOrigins: 0 }));
    }
  });
  const schemaRes = await runCliAsync(TOOLS.diag, ['--url', badSchemaOrigin, '--json']);
  assertCleanNonZero(schemaRes, 1, 'native-diag bad schema');
  assert.equal(schemaRes.stderr, '');
  const schemaReport = JSON.parse(schemaRes.stdout);
  assert.equal(schemaReport.ok, false);
  assert.equal(schemaReport.status.error, 'invalid status.ready');
  assert.equal(schemaReport.udpStats.error, 'invalid udpStats.activeSessions');
});

test('native-bench.mjs: empty/enum/malformed flags exit 2 without leaking temp dirs', t => {
  const isolatedTmp = makeTempDir(t, 'swg-err-bench-tmp-');
  const benchEnv = { ...CPU_ENV, TMPDIR: isolatedTmp, TMP: isolatedTmp, TEMP: isolatedTmp };
  const cases = [
    { args: ['--iterations='], match: /Missing value for --iterations/ },
    { args: ['--warmup='], match: /Missing value for --warmup/ },
    { args: ['--archive-bytes='], match: /Missing value for --archive-bytes/ },
    { args: ['--format='], match: /Missing value for --format/ },
    { args: ['--format=TABLE'], match: /Invalid --format value: TABLE/ },
    { args: ['--format', 'JSON'], match: /Invalid --format value: JSON/ },
    { args: ['--format', 'csv'], match: /Invalid --format value: csv/ },
    { args: ['--format', 'ndjson'], match: /Invalid --format value: ndjson/ },
    { args: ['--format', 'yaml'], match: /Invalid --format value: yaml/ },
    { args: ['--format', 'table '], match: /Invalid --format value/ },
    { args: ['--iterations=01', '--format=bad'], match: /Invalid --format value: bad/ },
    { args: ['--iterations=0', '--help'], match: /Invalid --iterations value: 0/ },
    { args: ['--iterations', '-0'], match: /Invalid --iterations value/ },
    { args: ['--iterations', '1e2'], match: /Invalid --iterations value/ },
    { args: ['--iterations', '1_0'], match: /Invalid --iterations value/ },
    { args: ['--iterations', ' 1'], match: /Invalid --iterations value/ },
    { args: ['--archive-bytes', '0'], match: /Invalid --archive-bytes value/ },
    { args: ['--json=true'], match: /Unknown option: --json/ },
    { args: ['--help=1'], match: /Unknown option: --help/ },
    { args: ['-f', 'json'], match: /Unexpected argument: -f/ },
  ];
  for (const { args, match } of cases) {
    const label = `native-bench ${args.join(' ')}`;
    const res = runCli(TOOLS.bench, args, { env: benchEnv });
    assertCleanNonZero(res, 2, label);
    assert.equal(res.stdout, '', `${label}: expected empty stdout`);
    assert.match(res.stderr, match, `${label}: unexpected stderr`);
  }
  assert.deepEqual(
    readdirSync(isolatedTmp).filter(name => name.startsWith(BENCH_TMP_PREFIX)),
    [],
    'native-bench leaked temporary fixture directories',
  );
});

test('native-modules-check.mjs: invalid --root, symlinks, file/dir swaps, and corrupt modules', t => {
  const work = makeTempDir(t, 'swg-err-mod-work-');
  const dummyFile = writeRel(work, 'not-a-dir.txt', 'hello\n');
  const missingRoot = join(work, 'does-not-exist');
  const brokenLink = join(work, 'broken-link');
  symlinkSync(missingRoot, brokenLink);

  // Usage errors (exit 2).
  for (const { args, match } of [
    { args: ['--root='], match: /Missing value for --root/ },
    { args: ['--json=true'], match: /Unknown option: --json=true/ },
    { args: ['--strict=1'], match: /Unknown option: --strict=1/ },
    { args: ['--help=1'], match: /Unknown option: --help=1/ },
  ]) {
    const res = runCli(TOOLS.modules, args);
    assertCleanNonZero(res, 2, `native-modules-check ${args.join(' ')}`);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, match);
  }

  // Single-dash and whitespace-only --root values are rejected as usage errors (exit 2).
  for (const args of [
    ['--root', '-h'],
    ['--root', '-x'],
    ['--root=   '],
    ['--root', '   '],
  ]) {
    const res = runCli(TOOLS.modules, args);
    assertCleanNonZero(res, 2, `native-modules-check ${args.join(' ')}`);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Missing value for --root/);
  }

  // Missing dir, file-as-dir, broken symlink: exit 1 in text and JSON modes.
  for (const [label, target] of [
    ['missing', missingRoot],
    ['file-as-dir', dummyFile],
    ['broken-symlink', brokenLink],
  ]) {
    const textRes = runCli(TOOLS.modules, ['--root', target]);
    assertCleanNonZero(textRes, 1, `native-modules-check ${label} text`);
    assert.match(textRes.stderr, /Missing lib\/native-app\.js/);

    const jsonRes = runCli(TOOLS.modules, ['--root', target, '--json']);
    assertCleanNonZero(jsonRes, 1, `native-modules-check ${label} json`);
    assert.equal(jsonRes.stderr, '');
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Missing lib\/native-app\.js/);
  }

  // public/native as a regular file (file-as-directory).
  const fileNativeDir = makeTempDir(t, 'swg-err-mod-filenative-');
  writeRel(fileNativeDir, 'lib/native-app.js', "const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
  writeRel(fileNativeDir, 'public/native', 'not a directory\n');
  const snapFileNative = snapshotTree(fileNativeDir);
  const resFileNative = runCli(TOOLS.modules, ['--root', fileNativeDir, '--json']);
  assertCleanNonZero(resFileNative, 1, 'native-modules-check public/native as file');
  assert.match(JSON.parse(resFileNative.stdout).error, /Missing public\/native\/ directory/);
  assert.equal(snapshotTree(fileNativeDir), snapFileNative);

  // lib/native-app.js as a directory (directory-as-file -> EISDIR).
  const eisdirRoot = makeTempDir(t, 'swg-err-mod-eisdir-');
  mkdirSync(join(eisdirRoot, 'lib', 'native-app.js'), { recursive: true });
  mkdirSync(join(eisdirRoot, 'public', 'native'), { recursive: true });
  const snapEisdir = snapshotTree(eisdirRoot);
  const resEisdir = runCli(TOOLS.modules, ['--root', eisdirRoot, '--json']);
  assertCleanNonZero(resEisdir, 1, 'native-modules-check lib/native-app.js EISDIR');
  assert.match(JSON.parse(resEisdir.stdout).error, /EISDIR/);
  assert.equal(snapshotTree(eisdirRoot), snapEisdir);

  // Missing OWN map declaration and empty OWN map.
  for (const [label, src, errRe] of [
    ['missing-own', 'export const x = 1;\n', /Could not locate OWN Map/],
    ['empty-own', 'const OWN = new Map([]);\n', /no parseable entries/],
  ]) {
    const r = makeTempDir(t, `swg-err-mod-${label}-`);
    writeRel(r, 'lib/native-app.js', src);
    mkdirSync(join(r, 'public', 'native'), { recursive: true });
    const res = runCli(TOOLS.modules, ['--root', r, '--json']);
    assertCleanNonZero(res, 1, `native-modules-check ${label}`);
    assert.match(JSON.parse(res.stdout).error, errRe);
  }

  // Symlinked root directory succeeds cleanly.
  const validRoot = makeValidModulesFixture(t);
  const symRoot = join(work, 'sym-valid-root');
  symlinkSync(validRoot, symRoot);
  const snapValid = snapshotTree(validRoot);
  const symOk = runCli(TOOLS.modules, ['--root', symRoot, '--json', '--strict']);
  assert.equal(symOk.signal, null);
  assert.equal(symOk.status, 0, symOk.stderr || symOk.stdout);
  assert.equal(JSON.parse(symOk.stdout).passedCount, 1);
  assert.equal(snapshotTree(validRoot), snapValid);

  // Symlinked public/native directory escaping root fails closed.
  const symNativeRoot = makeTempDir(t, 'swg-err-mod-symnative-');
  const externalNative = makeTempDir(t, 'swg-err-mod-extnative-');
  writeRel(externalNative, 'alpha.mjs', 'export const ok = true;\n');
  writeRel(symNativeRoot, 'lib/native-app.js', "const OWN = new Map([['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']]]);\n");
  mkdirSync(join(symNativeRoot, 'public'), { recursive: true });
  symlinkSync(externalNative, join(symNativeRoot, 'public', 'native'));
  const symNativeFail = runCli(TOOLS.modules, ['--root', symNativeRoot, '--json', '--strict']);
  assertCleanNonZero(symNativeFail, 1, 'native-modules-check symlinked public/native escape');
  assert.match(JSON.parse(symNativeFail.stdout).error, /escapes repository root/);

  // Symlinked .mjs file inside public/native is explicitly detected and fails closed.
  const symFileRoot = makeTempDir(t, 'swg-err-mod-symfile-');
  const outsideMjs = writeRel(work, 'outside.mjs', 'export const x = 1;\n');
  writeRel(symFileRoot, 'lib/native-app.js', "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
  mkdirSync(join(symFileRoot, 'public', 'native'), { recursive: true });
  symlinkSync(outsideMjs, join(symFileRoot, 'public', 'native', 'a.mjs'));
  const snapSymFile = snapshotTree(symFileRoot);
  const symFileStrict = runCli(TOOLS.modules, ['--root', symFileRoot, '--json', '--strict']);
  assertCleanNonZero(symFileStrict, 1, 'native-modules-check symlinked .mjs strict');
  const symFileStrictJson = JSON.parse(symFileStrict.stdout);
  assert.equal(symFileStrictJson.moduleCount, 1);
  assert.equal(symFileStrictJson.failedCount, 1);
  assert.equal(symFileStrictJson.modules[0].imported, false);
  assert.match(symFileStrictJson.modules[0].errors[0], /Symlinked module/);
  const symFileNonStrict = runCli(TOOLS.modules, ['--root', symFileRoot, '--json']);
  assertCleanNonZero(symFileNonStrict, 1, 'native-modules-check symlinked .mjs non-strict');
  assert.equal(JSON.parse(symFileNonStrict.stdout).moduleCount, 1);
  assert.equal(snapshotTree(symFileRoot), snapSymFile);

  // Corrupt .mjs modules: syntax error, top-level throw, throwing validator, contradictory validator.
  const corruptRoot = makeTempDir(t, 'swg-err-mod-corrupt-');
  writeRel(
    corruptRoot,
    'lib/native-app.js',
    [
      'const OWN = new Map([',
      "  ['native-syntax.mjs', ['native/syntax.mjs', 'text/javascript']],",
      "  ['native-throw.mjs', ['native/throw.mjs', 'text/javascript']],",
      "  ['native-gv-throw.mjs', ['native/gv-throw.mjs', 'text/javascript']],",
      "  ['native-gv-lie.mjs', ['native/gv-lie.mjs', 'text/javascript']],",
      ']);',
    ].join('\n'),
  );
  writeRel(corruptRoot, 'public/native/syntax.mjs', 'export const broken = (\n');
  writeRel(corruptRoot, 'public/native/throw.mjs', "throw new Error('top-level boom');\n");
  writeRel(corruptRoot, 'public/native/gv-throw.mjs', "export function validateGraphV3() { throw new Error('gv boom'); }\n");
  writeRel(corruptRoot, 'public/native/gv-lie.mjs', "export function validateGraphV4() { return { ok: true, errors: ['contradiction'], warnings: [] }; }\n");
  const snapCorrupt = snapshotTree(corruptRoot);
  const corruptRes = runCli(TOOLS.modules, ['--root', corruptRoot, '--json', '--strict']);
  assertCleanNonZero(corruptRes, 1, 'native-modules-check corrupt modules');
  const corruptReport = JSON.parse(corruptRes.stdout);
  assert.equal(corruptReport.moduleCount, 4);
  assert.equal(corruptReport.failedCount, 4);
  assert.equal(corruptReport.modules.find(m => m.file === 'syntax.mjs').imported, false);
  assert.match(corruptReport.modules.find(m => m.file === 'throw.mjs').importError, /top-level boom/);
  assert.match(corruptReport.modules.find(m => m.file === 'gv-throw.mjs').importError, /gv boom/);
  assert.equal(corruptReport.modules.find(m => m.file === 'gv-lie.mjs').graphValidation.ok, false);
  assert.equal(snapshotTree(corruptRoot), snapCorrupt);
});

test('native-render-graph-summary.mjs: invalid enums, --root edges, and corrupt graph modules', t => {
  const work = makeTempDir(t, 'swg-err-rg-work-');
  const dummyFile = writeRel(work, 'file.txt', 'x\n');
  const missingRoot = join(work, 'missing');
  const brokenLink = join(work, 'broken-link');
  symlinkSync(missingRoot, brokenLink);

  // Bad enum/empty/flag-form values -> exit 2.
  const usageCases = [
    { args: ['--preset='], match: /Missing value for --preset/ },
    { args: ['--preset=   '], match: /Invalid --preset/ },
    { args: ['--preset', '-x'], match: /Missing value for --preset/ },
    { args: ['--preset', '720p'], match: /Invalid --preset/ },
    { args: ['--preset', 'all'], match: /Invalid --preset/ },
    { args: ['--preset', '__proto__'], match: /Invalid --preset/ },
    { args: ['--preset', 'constructor'], match: /Invalid --preset/ },
    { args: ['--preset', 'toString'], match: /Invalid --preset/ },
    { args: ['--preset', '1080p extra'], match: /Invalid --preset/ },
    { args: ['--preset=1080p', '--preset=bogus'], match: /Invalid --preset/ },
    { args: ['--root='], match: /Missing value for --root/ },
    { args: ['--json=true'], match: /Unknown option: --json=true/ },
    { args: ['--check=true'], match: /Unknown option: --check=true/ },
    { args: ['--help=1'], match: /Unknown option: --help=1/ },
  ];
  for (const { args, match } of usageCases) {
    const label = `native-render-graph-summary ${args.join(' ')}`;
    const res = runCli(TOOLS.graph, args);
    assertCleanNonZero(res, 2, label);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, match);
  }

  // Known quirk: normalizePreset() trims whitespace/newlines, so '1080p\n' is accepted.
  const trimmedPreset = runCli(TOOLS.graph, ['--preset', '1080p\n', '--json']);
  assert.equal(trimmedPreset.signal, null);
  assert.equal(trimmedPreset.status, 0, trimmedPreset.stderr);
  assert.equal(JSON.parse(trimmedPreset.stdout).preset, '1080p');

  // Single-dash and whitespace-only --root values are rejected as usage errors (exit 2).
  for (const args of [
    ['--root', '-x'],
    ['--root', '-h'],
    ['--root=   '],
    ['--root', '   '],
  ]) {
    const res = runCli(TOOLS.graph, args);
    assertCleanNonZero(res, 2, `native-render-graph-summary ${args.join(' ')}`);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Missing value for --root/);
  }

  // File-as-dir, broken symlink, and directory-as-file for render-graph-v4.mjs.
  const dirAsModule = makeTempDir(t, 'swg-err-rg-dirmod-');
  mkdirSync(join(dirAsModule, 'public', 'native', 'render-graph-v4.mjs'), { recursive: true });
  for (const [label, root] of [
    ['file-as-dir', dummyFile],
    ['broken-symlink', brokenLink],
    ['dir-as-module', dirAsModule],
  ]) {
    const res = runCli(TOOLS.graph, ['--root', root, '--json']);
    assertCleanNonZero(res, 1, `native-render-graph-summary ${label}`);
    assert.equal(res.stderr, '');
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.checkPassed, false);
    assert.match(parsed.error, /Missing public\/native\/render-graph-v4\.mjs/);
  }

  // Symlink to valid root succeeds cleanly and does not mutate target.
  const validRoot = makeTempDir(t, 'swg-err-rg-valid-');
  writeRel(validRoot, 'public/native/render-graph-v4.mjs', makeValidGraphSource());
  const symValid = join(work, 'sym-rg');
  symlinkSync(validRoot, symValid);
  const snapValid = snapshotTree(validRoot);
  const symOk = runCli(TOOLS.graph, ['--root', symValid, '--check', '--json']);
  assert.equal(symOk.status, 0, symOk.stderr || symOk.stdout);
  assert.equal(JSON.parse(symOk.stdout).checkPassed, true);
  assert.equal(snapshotTree(validRoot), snapValid);

  // Valid enum preset missing from VRAM_BUDGETS_V4 -> exit 1.
  const missingPresetRes = runCli(TOOLS.graph, ['--root', validRoot, '--preset', '4k', '--json']);
  assertCleanNonZero(missingPresetRes, 1, 'native-render-graph-summary missing preset in module');
  assert.match(JSON.parse(missingPresetRes.stdout).error, /VRAM preset "4k" not found/);

  // Corrupt render-graph-v4.mjs modules -> clean exit 1.
  const corruptCases = [
    ['syntax-error', 'export const bad = {\n', /Unexpected|SyntaxError|end of input/i],
    ['missing-validator', 'export const RENDER_GRAPH_V4_SCHEMA_VERSION = "4.0.0";\n', /does not export validateGraphV4/],
    ['throwing-validator', "export function validateGraphV4() { throw new Error('boom-rg'); }\n", /boom-rg/],
    ['null-pass', 'export const RENDER_GRAPH_V4_PASSES = [null]; export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n', /Invalid pass entry at index 0/],
    ['string-pass', 'export const RENDER_GRAPH_V4_PASSES = ["bad"]; export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n', /Invalid pass entry at index 0/],
    ['array-pass', 'export const RENDER_GRAPH_V4_PASSES = [[]]; export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n', /Invalid pass entry at index 0/],
  ];
  for (const [label, src, errRe] of corruptCases) {
    const r = makeTempDir(t, `swg-err-rg-${label}-`);
    writeRel(r, 'public/native/render-graph-v4.mjs', src);
    const snap = snapshotTree(r);
    const res = runCli(TOOLS.graph, ['--root', r, '--json']);
    assertCleanNonZero(res, 1, `native-render-graph-summary ${label}`);
    assert.equal(res.stderr, '');
    assert.match(JSON.parse(res.stdout).error, errRe);
    assert.equal(snapshotTree(r), snap);
  }

  // Non-boolean truthy ok / null return from validateGraphV4 fail --check.
  for (const [label, ret] of [
    ['truthy-string-ok', "{ ok: 'yes', errors: [], warnings: [] }"],
    ['null-return', 'null'],
  ]) {
    const r = makeTempDir(t, `swg-err-rg-${label}-`);
    writeRel(r, 'public/native/render-graph-v4.mjs', `export function validateGraphV4() { return ${ret}; }\n`);
    const res = runCli(TOOLS.graph, ['--root', r, '--check', '--json']);
    assertCleanNonZero(res, 1, `native-render-graph-summary ${label}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.validation.ok, false);
    assert.equal(parsed.checkPassed, false);
  }
});

test('native-repo-summary.mjs: --root edges, symlinks, file/dir swaps, and invalid UTF-8', t => {
  const work = makeTempDir(t, 'swg-err-repo-work-');
  const dummyFile = writeRel(work, 'not-a-dir.txt', 'hello\n');
  const missingRoot = join(work, 'missing');
  const brokenLink = join(work, 'broken-link');
  symlinkSync(missingRoot, brokenLink);

  // Usage errors (exit 2), including single-dash value after --root.
  for (const { args, match } of [
    { args: ['--root='], match: /Missing value for --root/ },
    { args: ['--root', '-x'], match: /Missing value for --root/ },
    { args: ['--json=true'], match: /Unknown option: --json=true/ },
    { args: ['--check=1'], match: /Unknown option: --check=1/ },
    { args: ['--help=1'], match: /Unknown option: --help=1/ },
  ]) {
    const res = runCli(TOOLS.repo, args);
    assertCleanNonZero(res, 2, `native-repo-summary ${args.join(' ')}`);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, match);
  }

  // Under --json, fatal missing/invalid root errors emit structured JSON on stdout with empty stderr.
  for (const [label, target] of [
    ['missing-root', missingRoot],
    ['file-as-dir', dummyFile],
    ['broken-symlink', brokenLink],
  ]) {
    const res = runCli(TOOLS.repo, ['--root', target, '--json']);
    assertCleanNonZero(res, 1, `native-repo-summary ${label}`);
    assert.equal(res.stderr, '');
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.checkOk, false);
    assert.match(parsed.error, /Repository root directory not found/);
  }
  const wsRes = runCli(TOOLS.repo, ['--root', '   ', '--json']);
  assertCleanNonZero(wsRes, 2, 'native-repo-summary whitespace-root');
  assert.match(wsRes.stderr, /Missing value for --root/);

  // Symlink to valid fixture root succeeds with --check and mutates nothing.
  const validRoot = makeValidRepoFixture(t);
  const symValid = join(work, 'sym-valid');
  symlinkSync(validRoot, symValid);
  const snapValid = snapshotTree(validRoot);
  const symOk = runCli(TOOLS.repo, ['--root', symValid, '--check', '--json']);
  assert.equal(symOk.status, 0, symOk.stderr || symOk.stdout);
  assert.equal(JSON.parse(symOk.stdout).checkOk, true);
  assert.equal(snapshotTree(validRoot), snapValid);

  // Invalid UTF-8 or a directory at lib/native-app.js fail --check cleanly with ownRoutes.present=false.
  const badUtf8Own = makeValidRepoFixture(t, 'swg-err-repo-utf8own-');
  writeFileSync(join(badUtf8Own, 'lib', 'native-app.js'), Buffer.from([0xff, 0xfe, 0x80]));
  const resUtf8Own = runCli(TOOLS.repo, ['--root', badUtf8Own, '--check', '--json']);
  assertCleanNonZero(resUtf8Own, 1, 'native-repo-summary invalid utf8 OWN');
  assert.equal(resUtf8Own.stderr, '');
  const utf8OwnJson = JSON.parse(resUtf8Own.stdout);
  assert.equal(utf8OwnJson.checkOk, false);
  assert.equal(utf8OwnJson.ownRoutes.present, false);
  assert.equal(utf8OwnJson.ownRoutes.error, 'unreadable-or-invalid-utf8');

  const eisdirOwn = makeValidRepoFixture(t, 'swg-err-repo-eisdir-');
  rmSync(join(eisdirOwn, 'lib', 'native-app.js'));
  mkdirSync(join(eisdirOwn, 'lib', 'native-app.js'));
  const resEisdirOwn = runCli(TOOLS.repo, ['--root', eisdirOwn, '--check', '--json']);
  assertCleanNonZero(resEisdirOwn, 1, 'native-repo-summary EISDIR OWN');
  assert.equal(resEisdirOwn.stderr, '');
  const eisdirOwnJson = JSON.parse(resEisdirOwn.stdout);
  assert.equal(eisdirOwnJson.checkOk, false);
  assert.equal(eisdirOwnJson.ownRoutes.present, false);
  assert.equal(eisdirOwnJson.ownRoutes.count, 0);

  // Invalid UTF-8 doc & empty markdown link are reported cleanly as broken links.
  const badDocRoot = makeValidRepoFixture(t, 'swg-err-repo-baddoc-');
  writeFileSync(join(badDocRoot, 'docs', 'bad.md'), Buffer.from([0xff, 0xfe]));
  writeRel(badDocRoot, 'docs/empty-link.md', '[empty]()\n');
  const snapBadDoc = snapshotTree(badDocRoot);
  const resBadDoc = runCli(TOOLS.repo, ['--root', badDocRoot, '--check', '--json']);
  assertCleanNonZero(resBadDoc, 1, 'native-repo-summary bad docs');
  const badDocJson = JSON.parse(resBadDoc.stdout);
  assert.equal(badDocJson.checkOk, false);
  assert.deepEqual(
    badDocJson.docs.brokenLinks.map(item => item.reason).sort(),
    ['empty-target', 'invalid-utf8'],
  );
  assert.equal(snapshotTree(badDocRoot), snapBadDoc);

  // docs or native/platform replaced by regular files fail --check cleanly.
  const docsFileRoot = makeValidRepoFixture(t, 'swg-err-repo-docsfile-');
  rmSync(join(docsFileRoot, 'docs'), { recursive: true, force: true });
  writeRel(docsFileRoot, 'docs', 'file instead of dir\n');
  const resDocsFile = runCli(TOOLS.repo, ['--root', docsFileRoot, '--check', '--json']);
  assertCleanNonZero(resDocsFile, 1, 'native-repo-summary docs as file');
  assert.equal(JSON.parse(resDocsFile.stdout).docs.present, false);

  const platFileRoot = makeValidRepoFixture(t, 'swg-err-repo-platfile-');
  rmSync(join(platFileRoot, 'native', 'platform'), { recursive: true, force: true });
  writeRel(platFileRoot, 'native/platform', 'file instead of dir\n');
  const resPlatFile = runCli(TOOLS.repo, ['--root', platFileRoot, '--check', '--json']);
  assertCleanNonZero(resPlatFile, 1, 'native-repo-summary native/platform as file');
  assert.equal(JSON.parse(resPlatFile.stdout).mirrorPairs.present, false);
});

test('flywheel-eval.mjs: isolated parse and corrupt-pin errors exit 1 with zero writes or temp leaks', t => {
  const work = makeTempDir(t, 'swg-err-eval-');
  const isolatedTmp = join(work, 'tmp');
  mkdirSync(isolatedTmp);
  const reportOut = join(work, 'latest.json');
  const historyOut = join(work, 'history.jsonl');

  const badIndicesJson = writeRel(work, 'bad-indices.json', '{corrupt');
  const emptyIndices = writeRel(work, 'empty-indices.json', '');
  const objIndices = writeRel(work, 'obj-indices.json', '{}');
  const dirAsPin = join(work, 'pin-dir');
  mkdirSync(dirAsPin);
  const brokenPinLink = join(work, 'broken-pin.json');
  symlinkSync(join(work, 'nonexistent.json'), brokenPinLink);

  // Every case fails inside parseArgs() or runGatePins() BEFORE tests/probes/writes execute.
  const cases = [
    { args: ['--report', 'a', '--report', 'b'], match: /Duplicate option --report/ },
    { args: ['--indices', 'a', '--indices', 'b'], match: /Duplicate option --indices/ },
    { args: ['--counts', 'a', '--counts', 'b'], match: /Duplicate option --counts/ },
    { args: ['--reports', 'a', '--reports', 'b'], match: /Duplicate option --reports/ },
    { args: ['--report=x'], match: /Missing value for --report=x/ },
    { args: ['--bogus'], match: /Missing value for --bogus/ },
    { args: ['--bogus', 'value'], match: /Unknown option --bogus/ },
    { args: ['--format', 'json'], match: /Unknown option --format/ },
    { args: ['--root', work], match: /Unknown option --root/ },
    { args: ['-h'], match: /Unexpected positional argument/ },
    { args: ['--report', reportOut, '--indices', join(work, 'missing.json')], match: /Missing --indices file/ },
    { args: ['--report', reportOut, '--indices', brokenPinLink], match: /Missing --indices file/ },
    { args: ['--report', reportOut, '--indices', dirAsPin], match: /EISDIR/ },
    { args: ['--report', reportOut, '--indices', badIndicesJson], match: /JSON|SyntaxError/i },
    { args: ['--report', reportOut, '--indices', emptyIndices], match: /JSON|SyntaxError/i },
    { args: ['--report', reportOut, '--indices', objIndices], match: /array|pins/i },
  ];

  const snapBefore = snapshotTree(work);
  for (const { args, match } of cases) {
    const label = `flywheel-eval ${args.join(' ')}`;
    const res = spawnSync(process.execPath, [TOOLS.flywheelEval, ...args], {
      cwd: REPO_ROOT,
      env: { ...CPU_ENV, TMPDIR: isolatedTmp, TMP: isolatedTmp, TEMP: isolatedTmp },
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (res.error) throw res.error;
    const wrapped = { status: res.status, signal: res.signal, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
    assertCleanNonZero(wrapped, 1, label);
    assert.equal(wrapped.stdout, '', `${label}: expected empty stdout`);
    assert.match(wrapped.stderr, /flywheel error:/, `${label}: expected error prefix`);
    assert.match(wrapped.stderr, match, `${label}: unexpected stderr`);
  }

  assert.equal(existsSync(reportOut), false, 'report.json must not be written on error');
  assert.equal(existsSync(historyOut), false, 'history.jsonl must not be written on error');
  assert.equal(snapshotTree(work), snapBefore, 'temp fixture directory must remain untouched');
  assert.deepEqual(
    readdirSync(isolatedTmp).filter(n => n.startsWith(FLYWHEEL_TMP_PREFIX)),
    [],
    'flywheel-eval leaked temp dirs',
  );
});
