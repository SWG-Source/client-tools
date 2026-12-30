import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants, cpSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const CLIS = Object.freeze([
  { name: 'native-diag', rel: 'tools/native-diag.mjs' },
  { name: 'native-bench', rel: 'tools/native-bench.mjs' },
  { name: 'native-modules-check', rel: 'tools/native-modules-check.mjs' },
  { name: 'native-render-graph-summary', rel: 'tools/native-render-graph-summary.mjs' },
  { name: 'native-repo-summary', rel: 'tools/native-repo-summary.mjs' },
]);

const UNHANDLED_RE = /UnhandledPromiseRejection|unhandled rejection|Unhandled promise rejection/i;
const IMPORT_SPEC_RE = /(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+)['"]([^'"]+)['"]/g;
const IGNORED_DIRS = new Set(['.git', 'node_modules']);

async function runCli(relPath, args, { root = REPO_ROOT, cwd = root, timeout = 15000 } = {}) {
  const scriptPath = join(root, relPath);
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      cwd,
      env: CPU_ENV,
      encoding: 'utf8',
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { status: 0, signal: null, stdout, stderr };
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

function assertCleanExec(res, label) {
  assert.equal(res.signal, null, `${label}: killed by signal ${res.signal}`);
  assert.doesNotMatch(res.stdout, UNHANDLED_RE, `${label}: unhandled rejection in stdout`);
  assert.doesNotMatch(res.stderr, UNHANDLED_RE, `${label}: unhandled rejection in stderr`);
}

function parseJsonStdout(res, label) {
  assert.equal(res.status, 0, `${label}: expected exit 0, got ${res.status} (stderr: ${res.stderr})`);
  assert.equal(res.stderr, '', `${label}: expected empty stderr, got: ${res.stderr}`);
  assertCleanExec(res, label);
  return JSON.parse(res.stdout);
}

function snapshotTree(rootDir) {
  const entries = [];
  function walk(dir) {
    const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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

async function startMockDiagServer(t) {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (req.method === 'GET' && req.url === '/native/status.json') {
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
    if (req.method === 'GET' && req.url === '/native/udp-stats.json') {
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
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'not_found' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

test('all 5 read-only native CLIs exist and use only node: or local imports', () => {
  for (const cli of CLIS) {
    const src = readFileSync(join(REPO_ROOT, cli.rel), 'utf8');
    const specs = [...src.matchAll(IMPORT_SPEC_RE)].map(m => m[1]);
    assert.ok(specs.length > 0, `${cli.rel}: expected at least one import`);
    for (const spec of specs) {
      assert.ok(
        spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'),
        `${cli.rel}: disallowed external dependency import "${spec}"`,
      );
    }
  }
});

test('all 5 read-only native CLIs exit 0 with deterministic --help and -h output', async () => {
  for (const cli of CLIS) {
    const [h1, h2, short] = await Promise.all([
      runCli(cli.rel, ['--help']),
      runCli(cli.rel, ['--help']),
      runCli(cli.rel, ['-h']),
    ]);
    for (const [flag, res] of [['--help #1', h1], ['--help #2', h2], ['-h', short]]) {
      assertCleanExec(res, `${cli.name} ${flag}`);
      assert.equal(res.status, 0, `${cli.name} ${flag}: expected exit 0, got ${res.status}`);
      assert.equal(res.stderr, '', `${cli.name} ${flag}: expected empty stderr`);
      assert.ok(res.stdout.includes(`Usage: node ${cli.rel}`), `${cli.name} ${flag}: missing usage header`);
    }
    assert.equal(h1.stdout, h2.stdout, `${cli.name}: --help output must be deterministic`);
    assert.equal(h1.stdout, short.stdout, `${cli.name}: -h output must match --help`);
  }
});

test('all 5 read-only native CLIs exit 2 on unknown flags', async () => {
  const flag = '--definitely-unknown-flag';
  for (const cli of CLIS) {
    const res = await runCli(cli.rel, [flag]);
    assertCleanExec(res, `${cli.name} ${flag}`);
    assert.equal(res.status, 2, `${cli.name} ${flag}: expected exit 2, got ${res.status}`);
    assert.ok(res.stderr.includes(flag), `${cli.name} ${flag}: stderr should name the unknown flag`);
  }
});

test('all 5 read-only native CLIs emit clean JSON output and mutate zero repo files', async (t) => {
  // Their own copy of the repository: other tests start the server at the same time, and it writes its files into runtime/.
  const root = mkdtempSync(join(tmpdir(), 'read-only-clis-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const left = new Set(['.git', 'node_modules', 'runtime', 'native-app']);
  for (const name of readdirSync(REPO_ROOT)) if (!left.has(name)) cpSync(join(REPO_ROOT, name), join(root, name), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
  const before = snapshotTree(root);
  const diagOrigin = await startMockDiagServer(t);

  // Also cover help + unknown flag inside the zero-mutation window.
  for (const cli of CLIS) {
    assert.equal((await runCli(cli.rel, ['--help'], { root })).status, 0, `${cli.name} --help`);
    assert.equal((await runCli(cli.rel, ['--unknown-ro-check'], { root })).status, 2, `${cli.name} unknown`);
  }

  // 1. native-diag.mjs
  const diagRes = await runCli('tools/native-diag.mjs', ['--url', diagOrigin, '--json'], { root });
  const diagJson = parseJsonStdout(diagRes, 'native-diag --json');
  assert.equal(diagJson.ok, true);
  assert.equal(diagJson.origin, diagOrigin);
  assert.equal(diagJson.status?.ok, true);
  assert.equal(diagJson.udpStats?.ok, true);

  // 2. native-bench.mjs (CPU-only synthetic loopback gateway in os.tmpdir())
  const benchRes = await runCli('tools/native-bench.mjs', [
    '--iterations', '1',
    '--warmup', '1',
    '--archive-bytes', '64',
    '--json',
  ], { root });
  const benchJson = parseJsonStdout(benchRes, 'native-bench --json');
  assert.equal(benchJson.version, 1);
  assert.equal(benchJson.environment?.cpuOnly, true);
  assert.ok(benchJson.endpoints?.status && benchJson.endpoints?.udpStats && benchJson.endpoints?.archiveRange);

  // 3. native-modules-check.mjs (deterministic JSON)
  const mod1 = await runCli('tools/native-modules-check.mjs', ['--json', '--strict'], { root });
  const mod2 = await runCli('tools/native-modules-check.mjs', ['--json', '--strict'], { root });
  const modJson = parseJsonStdout(mod1, 'native-modules-check --json --strict');
  assert.equal(mod1.stdout, mod2.stdout, 'native-modules-check JSON must be deterministic');
  assert.equal(modJson.ok, true);
  assert.equal(modJson.failedCount, 0);
  assert.ok(modJson.moduleCount > 0 && Array.isArray(modJson.modules));

  // 4. native-render-graph-summary.mjs (deterministic JSON)
  const graph1 = await runCli('tools/native-render-graph-summary.mjs', ['--json', '--check'], { root });
  const graph2 = await runCli('tools/native-render-graph-summary.mjs', ['--json', '--check'], { root });
  const graphJson = parseJsonStdout(graph1, 'native-render-graph-summary --json --check');
  assert.equal(graph1.stdout, graph2.stdout, 'native-render-graph-summary JSON must be deterministic');
  assert.equal(graphJson.validation?.ok, true);
  assert.equal(graphJson.checkPassed, true);
  assert.ok(Array.isArray(graphJson.passes) && graphJson.passes.length > 0);
  assert.ok(Array.isArray(graphJson.vram?.tiers) && graphJson.vram.tiers.length > 0);

  // 5. native-repo-summary.mjs (deterministic JSON)
  const repo1 = await runCli('tools/native-repo-summary.mjs', ['--json', '--check'], { root });
  const repo2 = await runCli('tools/native-repo-summary.mjs', ['--json', '--check'], { root });
  const repoJson = parseJsonStdout(repo1, 'native-repo-summary --json --check');
  assert.equal(repo1.stdout, repo2.stdout, 'native-repo-summary JSON must be deterministic');
  assert.equal(repoJson.schemaVersion, 1);
  assert.equal(repoJson.checkOk, true);
  assert.equal(repoJson.counts?.brokenDocLinks, 0);
  assert.equal(repoJson.mirrorPairs?.valid, true);

  const after = snapshotTree(root);
  assert.equal(after, before, 'repository tree must remain completely unchanged');
});
