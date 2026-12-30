import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { MAX_RANGE } from '../lib/native-app.js';
import {
  CHUNK_COUNT,
  DEFAULT_ARCHIVE_BYTES,
  DEFAULT_FORMAT,
  DEFAULT_ITERATIONS,
  DEFAULT_WARMUP,
  parseArgs,
  percentile,
  runBench,
  summarizeSamples,
} from '../tools/native-bench.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptPath = join(repoRoot, 'tools', 'native-bench.mjs');
const MIN_ARCHIVE_FILE_BYTES = 4352;
const MAX_ITERATIONS = 5000;
const MAX_WARMUP = 500;

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function runCli(args, env = CPU_ENV) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
}

function assertExactKeys(obj, expectedKeys, label) {
  assert.equal(typeof obj, 'object', `${label} must be an object`);
  assert.notEqual(obj, null, `${label} must not be null`);
  assert.equal(Array.isArray(obj), false, `${label} must not be an array`);
  assert.deepEqual(Object.keys(obj).sort(), [...expectedKeys].sort(), `${label} keys mismatch`);
}

function assertExactEndpointSchema(entry, expectedRoute, { isArchive = false } = {}) {
  const baseKeys = [
    'bytesPerRequest',
    'bytesTotal',
    'durationMs',
    'iterations',
    'latencyMs',
    'requestsPerSec',
    'route',
    'throughputMBps',
  ];
  assertExactKeys(entry, isArchive ? [...baseKeys, 'rangeBytes'] : baseKeys, expectedRoute);
  assert.equal(entry.route, expectedRoute);
  assert.ok(Number.isInteger(entry.iterations) && entry.iterations >= 1);
  assert.ok(Number.isInteger(entry.bytesPerRequest) && entry.bytesPerRequest >= 1);
  assert.ok(Number.isInteger(entry.bytesTotal) && entry.bytesTotal >= entry.iterations);
  assert.equal(entry.bytesPerRequest, Math.round(entry.bytesTotal / entry.iterations));
  assert.ok(Number.isFinite(entry.durationMs) && entry.durationMs > 0);
  assert.ok(Number.isFinite(entry.requestsPerSec) && entry.requestsPerSec > 0);
  assert.ok(Number.isFinite(entry.throughputMBps) && entry.throughputMBps > 0);

  const expectedRps = Math.round((entry.iterations / (entry.durationMs / 1000)) * 100) / 100;
  const expectedMBps = Math.round((entry.bytesTotal / 1_000_000 / (entry.durationMs / 1000)) * 1000) / 1000;
  assert.ok(
    Math.abs(entry.requestsPerSec - expectedRps) <= Math.max(0.05, expectedRps * 0.01),
    `${expectedRoute} requestsPerSec mismatch: ${entry.requestsPerSec} vs ${expectedRps}`,
  );
  assert.ok(
    Math.abs(entry.throughputMBps - expectedMBps) <= Math.max(0.005, expectedMBps * 0.01),
    `${expectedRoute} throughputMBps mismatch: ${entry.throughputMBps} vs ${expectedMBps}`,
  );

  assertExactKeys(entry.latencyMs, ['max', 'min', 'p50', 'p95', 'p99'], `${expectedRoute}.latencyMs`);
  const { min, p50, p95, p99, max } = entry.latencyMs;
  for (const [k, v] of Object.entries(entry.latencyMs)) {
    assert.ok(Number.isFinite(v) && v >= 0, `${expectedRoute}.latencyMs.${k} invalid: ${v}`);
  }
  assert.ok(min <= p50, `${expectedRoute}: expected min (${min}) <= p50 (${p50})`);
  assert.ok(p50 <= p95, `${expectedRoute}: expected p50 (${p50}) <= p95 (${p95})`);
  assert.ok(p95 <= p99, `${expectedRoute}: expected p95 (${p95}) <= p99 (${p99})`);
  assert.ok(p99 <= max, `${expectedRoute}: expected p99 (${p99}) <= max (${max})`);
}

function assertCleanCliFailure(res, pattern, label) {
  assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status} (stderr: ${res.stderr})`);
  assert.equal(res.stdout, '', `${label}: expected empty stdout`);
  assert.match(res.stderr, /^native-bench: /, `${label}: stderr must carry tool prefix`);
  assert.match(res.stderr, pattern, `${label}: stderr mismatch`);
  assert.match(res.stderr, /Usage: node tools\/native-bench\.mjs/, `${label}: stderr must print usage`);
  assert.equal(/\n\s+at\s+/.test(res.stderr), false, `${label}: stderr must not leak stack traces`);
  assert.equal(res.stderr.includes(repoRoot), false, `${label}: stderr must not leak repo path`);
  assert.equal(res.stderr.includes(process.execPath), false, `${label}: stderr must not leak node binary path`);
}

function rawHttpRequest(port, { method = 'GET', path, headers = {} }) {
  return new Promise((resolveReq, rejectReq) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers,
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', rejectReq);
      },
    );
    req.on('error', rejectReq);
    req.end();
  });
}

function createMinimalNativeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-bench-edge-'));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const toc = Buffer.alloc(64, 0x11);
  const sha = buf => createHash('sha256').update(buf).digest('hex');
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(
    join(appDir, 'indices.json'),
    JSON.stringify([
      {
        name: 'sku0_client.toc',
        role: 'stock',
        priority: 0,
        bytes: toc.length,
        head: toc.length,
        sha256: sha(toc),
      },
    ]),
  );
  return { root, appDir, gameDir };
}

test('CLI refuses non-loopback URL flags, host flags, and positional URLs with exit 2', () => {
  const cases = [
    [['--url', 'http://example.com'], /Unknown option: --url/],
    [['--url=http://192.0.2.1:8787'], /Unknown option: --url/],
    [['--url', 'http://127.0.0.1:8787'], /Unknown option: --url/],
    [['--url=https://evil.invalid'], /Unknown option: --url/],
    [['--target', 'http://example.com'], /Unknown option: --target/],
    [['--host', '0.0.0.0'], /Unknown option: --host/],
    [['--host=example.com'], /Unknown option: --host/],
    [['--port', '8787'], /Unknown option: --port/],
    [['http://example.com'], /Unexpected argument: http:\/\/example\.com/],
    [['https://192.0.2.1:8787'], /Unexpected argument: https:\/\/192\.0\.2\.1:8787/],
    [['example.com:8787'], /Unexpected argument: example\.com:8787/],
  ];
  for (const [args, pattern] of cases) {
    assertCleanCliFailure(runCli(args), pattern, args.join(' '));
  }
});

test('native-bench source enforces loopback-only binding without external network imports', () => {
  const src = readFileSync(scriptPath, 'utf8');
  assert.doesNotMatch(src, /from\s+['"]node:(https|tls|dgram|net|dns)['"]/);
  assert.doesNotMatch(src, /\bfetch\s*\(/);
  assert.match(src, /gateway\(\{\s*host:\s*'127\.0\.0\.1'/);
  assert.match(src, /server\.listen\(\s*0,\s*'127\.0\.0\.1'\s*\)/);
  assert.match(src, /host:\s*'127\.0\.0\.1'/);
  assert.match(src, /Host:\s*`127\.0\.0\.1:\$\{port\}`/);
  assert.doesNotMatch(src, /process\.env\.SWG_NATIVE_APP/);
  assert.doesNotMatch(src, /process\.env\.SWG_GAME_DIR/);
});

test('CLI rejects invalid --iterations, --warmup, --archive-bytes, --range-bytes, --format, and unknown flags with exit 2', () => {
  const cases = [
    // --iterations
    [['--iterations'], /Missing value for --iterations/],
    [['--iterations='], /Missing value for --iterations/],
    [['--iterations', '--json'], /Missing value for --iterations/],
    [['--iterations', '0'], /Invalid --iterations/],
    [['--iterations', '-1'], /Invalid --iterations/],
    [['--iterations', String(MAX_ITERATIONS + 1)], /Invalid --iterations/],
    [['--iterations=1.5'], /Invalid --iterations/],
    [['--iterations=1e2'], /Invalid --iterations/],
    [['--iterations=0x10'], /Invalid --iterations/],
    [['--iterations=NaN'], /Invalid --iterations/],
    [['--iterations=Infinity'], /Invalid --iterations/],
    [['--iterations=10ms'], /Invalid --iterations/],
    [['--iterations', ' 10'], /Invalid --iterations/],
    [['--iterations', '10 '], /Invalid --iterations/],
    [['--iterations=+5'], /Invalid --iterations/],
    [['--iterations=99999999999999999999'], /Invalid --iterations/],
    // --warmup
    [['--warmup'], /Missing value for --warmup/],
    [['--warmup='], /Missing value for --warmup/],
    [['--warmup', '--json'], /Missing value for --warmup/],
    [['--warmup', '-1'], /Invalid --warmup/],
    [['--warmup', String(MAX_WARMUP + 1)], /Invalid --warmup/],
    [['--warmup=1.2'], /Invalid --warmup/],
    [['--warmup=1e1'], /Invalid --warmup/],
    [['--warmup=abc'], /Invalid --warmup/],
    [['--warmup=+0'], /Invalid --warmup/],
    [['--warmup', ' 0'], /Invalid --warmup/],
    [['--warmup=99999999999999999999'], /Invalid --warmup/],
    // --archive-bytes
    [['--archive-bytes'], /Missing value for --archive-bytes/],
    [['--archive-bytes='], /Missing value for --archive-bytes/],
    [['--archive-bytes', '--json'], /Missing value for --archive-bytes/],
    [['--archive-bytes', '0'], /Invalid --archive-bytes/],
    [['--archive-bytes', '-1'], /Invalid --archive-bytes/],
    [['--archive-bytes', String(MAX_RANGE + 1)], /Invalid --archive-bytes/],
    [['--archive-bytes=65536.5'], /Invalid --archive-bytes/],
    [['--archive-bytes=1e5'], /Invalid --archive-bytes/],
    [['--archive-bytes=abc'], /Invalid --archive-bytes/],
    [['--archive-bytes=+1024'], /Invalid --archive-bytes/],
    [['--archive-bytes=99999999999999999999'], /Invalid --archive-bytes/],
    // --range-bytes does not exist (canonical flag is --archive-bytes)
    [['--range-bytes', '1024'], /Unknown option: --range-bytes/],
    [['--range-bytes=1024'], /Unknown option: --range-bytes/],
    // --format
    [['--format'], /Missing value for --format/],
    [['--format='], /Missing value for --format/],
    [['--format', '--json'], /Missing value for --format/],
    [['--format', 'csv'], /Invalid --format/],
    [['--format=JSON'], /Invalid --format/],
    [['--format=yaml'], /Invalid --format/],
    [['--format=text'], /Invalid --format/],
    // Unknown, short, separator, and prototype-like flags
    [['--foo'], /Unknown option: --foo/],
    [['--foo=bar'], /Unknown option: --foo/],
    [['--no-json'], /Unknown option: --no-json/],
    [['-x'], /Unexpected argument: -x/],
    [['-j'], /Unexpected argument: -j/],
    [['--'], /Unknown option: --/],
    [['--__proto__=x'], /Unknown option: --__proto__/],
    [['--constructor=x'], /Unknown option: --constructor/],
    [['--toString=x'], /Unknown option: --toString/],
    [['bench'], /Unexpected argument: bench/],
  ];
  for (const [args, pattern] of cases) {
    assertCleanCliFailure(runCli(args), pattern, args.join(' '));
  }

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /--iterations <n>/);
  assert.match(help.stdout, /--warmup <n>/);
  assert.match(help.stdout, /--archive-bytes <n>/);
  assert.doesNotMatch(help.stdout, /--range-bytes/);
});

test('parseArgs accepts exact bounds and applies last-flag-wins precedence', () => {
  assert.deepEqual(
    parseArgs(['--iterations', '1', '--warmup', '0', '--archive-bytes', '1']),
    { iterations: 1, warmup: 0, archiveBytes: 1, format: DEFAULT_FORMAT, help: false },
  );
  assert.deepEqual(
    parseArgs([
      `--iterations=${MAX_ITERATIONS}`,
      `--warmup=${MAX_WARMUP}`,
      `--archive-bytes=${MAX_RANGE}`,
      '--format',
      'json',
    ]),
    {
      iterations: MAX_ITERATIONS,
      warmup: MAX_WARMUP,
      archiveBytes: MAX_RANGE,
      format: 'json',
      help: false,
    },
  );
  assert.equal(parseArgs(['--json', '--format', 'table']).format, 'table');
  assert.equal(parseArgs(['--format', 'table', '--json']).format, 'json');
  assert.equal(parseArgs(['--iterations', '2', '--iterations=3']).iterations, 3);
  assert.equal(parseArgs(['--help', '--iterations', '1']).help, true);
  assert.equal(parseArgs(['--iterations=01', '--warmup=00']).iterations, 1);
  assert.equal(parseArgs(['--iterations=01', '--warmup=00']).warmup, 0);
  assert.equal(DEFAULT_ITERATIONS >= 1 && DEFAULT_WARMUP >= 0 && DEFAULT_ARCHIVE_BYTES >= 1, true);
});

test('runBench validates programmatic bounds independently of parseArgs', async () => {
  for (const bad of [0, -1, MAX_ITERATIONS + 1, 1.5, '10', NaN, Infinity]) {
    await assert.rejects(() => runBench({ iterations: bad }), /Invalid iterations/);
  }
  for (const bad of [-1, MAX_WARMUP + 1, 0.5, '1', NaN, Infinity]) {
    await assert.rejects(() => runBench({ warmup: bad }), /Invalid warmup/);
  }
  for (const bad of [0, -1, MAX_RANGE + 1, 10.2, '1024', NaN, Infinity]) {
    await assert.rejects(() => runBench({ archiveBytes: bad }), /Invalid archiveBytes/);
  }
});

test('percentile and summarizeSamples handle edge cases and preserve quantile monotonicity', () => {
  assert.throws(() => percentile([], 50), /empty sample array/);
  assert.throws(() => summarizeSamples([], 100, 1), /No latency samples/);

  assert.equal(percentile([10, 20, 30], -5), 10);
  assert.equal(percentile([10, 20, 30], 0), 10);
  assert.equal(percentile([10, 20, 30], 100), 30);
  assert.equal(percentile([10, 20, 30], 150), 30);

  const single = summarizeSamples([2.5], 512, 2.5);
  assert.deepEqual(single.latencyMs, { min: 2.5, p50: 2.5, p95: 2.5, p99: 2.5, max: 2.5 });
  assert.equal(single.bytesPerRequest, 512);
  assert.equal(single.bytesTotal, 512);

  for (const n of [1, 2, 3, 5, 19, 20, 100, 1000]) {
    const samples = Array.from({ length: n }, (_, i) => ((i * 73) % n) * 0.01 + 0.1234);
    const s = summarizeSamples(samples, n * 4096, 0);
    const { min, p50, p95, p99, max } = s.latencyMs;
    assert.ok(min <= p50 && p50 <= p95 && p95 <= p99 && p99 <= max, `non-monotonic for n=${n}`);
    assert.ok(Number.isFinite(s.durationMs) && s.durationMs > 0);
    assert.ok(Number.isFinite(s.requestsPerSec) && s.requestsPerSec > 0);
    assert.ok(Number.isFinite(s.throughputMBps) && s.throughputMBps > 0);
  }

  const tinyThroughput = summarizeSamples([1000], 100, 1000);
  assert.equal(tinyThroughput.throughputMBps, 0.0001);
  assert.equal(summarizeSamples([4], 1, 4).throughputMBps, 0.00025);
  assert.equal(summarizeSamples([40], 1, 40).throughputMBps, 0.000025);
  assert.equal(summarizeSamples([1], 0, 1).throughputMBps, 0);
  assert.equal(tinyThroughput.requestsPerSec, 1);

  assert.throws(() => summarizeSamples([0, 0, 0], 300, -5), /Invalid totalDurationMs/);
  const zeroSamples = summarizeSamples([0, 0, 0], 300, 0);
  assert.equal(zeroSamples.durationMs, 0.001);
  assert.ok(Number.isFinite(zeroSamples.requestsPerSec) && zeroSamples.requestsPerSec > 0);
  assert.ok(Number.isFinite(zeroSamples.throughputMBps) && zeroSamples.throughputMBps > 0);
});

test('CLI JSON output matches exact schema and invariants across lower-bound and multi-chunk configs', () => {
  const minRes = runCli(['--iterations=1', '--warmup=0', '--archive-bytes=1', '--json']);
  assert.equal(minRes.status, 0, minRes.stderr);
  assert.equal(minRes.stderr, '');
  const minReport = JSON.parse(minRes.stdout);

  assertExactKeys(minReport, ['config', 'durationMs', 'endpoints', 'environment', 'version'], 'report');
  assert.equal(minReport.version, 1);
  assertExactKeys(minReport.environment, ['arch', 'cpuOnly', 'node', 'platform'], 'environment');
  assert.deepEqual(minReport.environment, {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuOnly: true,
  });
  assertExactKeys(
    minReport.config,
    ['archiveFileBytes', 'archiveRangeBytes', 'chunkCount', 'iterations', 'warmup'],
    'config',
  );
  assert.deepEqual(minReport.config, {
    iterations: 1,
    warmup: 0,
    archiveRangeBytes: 1,
    archiveFileBytes: MIN_ARCHIVE_FILE_BYTES,
    chunkCount: CHUNK_COUNT,
  });
  assert.ok(Number.isFinite(minReport.durationMs) && minReport.durationMs > 0);
  assertExactKeys(minReport.endpoints, ['archiveRange', 'status', 'udpStats'], 'endpoints');
  assertExactEndpointSchema(minReport.endpoints.status, 'GET /native/status.json');
  assertExactEndpointSchema(minReport.endpoints.udpStats, 'GET /native/udp-stats.json');
  assertExactEndpointSchema(minReport.endpoints.archiveRange, 'GET /native/archive/<id>', { isArchive: true });
  assert.equal(minReport.endpoints.archiveRange.rangeBytes, 1);
  assert.equal(minReport.endpoints.archiveRange.bytesPerRequest, 1);
  assert.equal(minReport.endpoints.archiveRange.bytesTotal, 1);

  const midRes = runCli(['--iterations=12', '--warmup=0', '--archive-bytes=4096', '--format', 'json']);
  assert.equal(midRes.status, 0, midRes.stderr);
  assert.equal(midRes.stderr, '');
  const midReport = JSON.parse(midRes.stdout);
  assertExactKeys(midReport, ['config', 'durationMs', 'endpoints', 'environment', 'version'], 'midReport');
  assert.deepEqual(midReport.config, {
    iterations: 12,
    warmup: 0,
    archiveRangeBytes: 4096,
    archiveFileBytes: 4096 * CHUNK_COUNT,
    chunkCount: CHUNK_COUNT,
  });
  assertExactEndpointSchema(midReport.endpoints.status, 'GET /native/status.json');
  assertExactEndpointSchema(midReport.endpoints.udpStats, 'GET /native/udp-stats.json');
  assertExactEndpointSchema(midReport.endpoints.archiveRange, 'GET /native/archive/<id>', { isArchive: true });
  assert.equal(midReport.endpoints.archiveRange.rangeBytes, 4096);
  assert.equal(midReport.endpoints.archiveRange.bytesPerRequest, 4096);
  assert.equal(midReport.endpoints.archiveRange.bytesTotal, 12 * 4096);
  const endpointSum =
    midReport.endpoints.status.durationMs +
    midReport.endpoints.udpStats.durationMs +
    midReport.endpoints.archiveRange.durationMs;
  assert.ok(midReport.durationMs >= endpointSum - 1, 'total durationMs must cover endpoint durations');

  const tableRes = runCli(['--iterations=2', '--warmup=0', '--archive-bytes=512']);
  assert.equal(tableRes.status, 0, tableRes.stderr);
  assert.equal(tableRes.stderr, '');
  assert.throws(() => JSON.parse(tableRes.stdout));
  assert.match(tableRes.stdout, /^native-bench v1 /);
  assert.match(tableRes.stdout, /Endpoint\s+Bytes\/Req\s+Reqs\s+MB\/s\s+p50 ms\s+p95 ms\s+p99 ms/);
});

test('CLI leaks no secrets or host paths and removes temporary fixture directories', () => {
  const scratchTmp = mkdtempSync(join(tmpdir(), 'swg-bench-leak-check-'));
  const canaryToken = 'CANARY_TOKEN_9f8e7d6c5b4a';
  const canaryPwd = 'CANARY_PWD_1a2b3c4d5e6f';
  const canaryAppDir = '/nonexistent/secret-native-app-xyz';
  const canaryGameDir = '/nonexistent/secret-game-dir-xyz';
  const env = {
    ...CPU_ENV,
    TMPDIR: scratchTmp,
    TMP: scratchTmp,
    TEMP: scratchTmp,
    SWG_TOKEN: canaryToken,
    SWG_PASSWORD: canaryPwd,
    SWG_SECRET: 'CANARY_SECRET_0011223344',
    SWG_NATIVE_APP: canaryAppDir,
    SWG_GAME_DIR: canaryGameDir,
  };
  const forbidden = [
    scratchTmp,
    'swg-native-bench-',
    repoRoot,
    process.cwd(),
    homedir(),
    'file://',
    canaryToken,
    canaryPwd,
    'CANARY_SECRET_0011223344',
    canaryAppDir,
    canaryGameDir,
    'sku0_client.toc',
    'data_00.tre',
    'client.cfg',
    'indices.json',
    'loose.json',
    'node:internal/',
    'Authorization',
    'Set-Cookie',
    'X-World-Session',
    'password',
    'secret',
  ];

  try {
    const runs = [
      runCli(['--iterations=2', '--warmup=0', '--archive-bytes=1024', '--json'], env),
      runCli(['--iterations=2', '--warmup=0', '--archive-bytes=1024'], env),
      runCli(['--help'], env),
    ];
    for (const res of runs) {
      assert.equal(res.status, 0, res.stderr);
      const combined = `${res.stdout}\n${res.stderr}`;
      for (const needle of forbidden) {
        assert.equal(combined.includes(needle), false, `unexpected leak of "${needle}"`);
      }
      assert.equal(/[0-9a-f]{32}/.test(combined), false, 'must not leak opaque 32-hex archive ids');
      assert.equal(/\n\s+at\s+/.test(combined), false, 'must not leak stack frames');
    }

    const bad = runCli(['--iterations=0'], env);
    assert.equal(bad.status, 2);
    for (const needle of forbidden) {
      assert.equal(`${bad.stdout}\n${bad.stderr}`.includes(needle), false, `error leak of "${needle}"`);
    }

    assert.deepEqual(readdirSync(scratchTmp), [], 'temporary fixture directories must be cleaned up');
  } finally {
    rmSync(scratchTmp, { recursive: true, force: true });
  }
});

test('gateway() refuses non-loopback Host headers and handles disabled/404 native routes cleanly', async () => {
  const fixture = createMinimalNativeFixture();
  const state = { ready: true, folder: fixture.gameDir, edition: 'historical' };
  const game = {
    requireAssets: async () => ({ edition: state.edition }),
    status: async () => state,
  };
  const servers = [
    { name: 'disabled', server: gateway({ host: '127.0.0.1', port: 41002 }, game) },
    {
      name: 'enabled',
      server: gateway({ host: '127.0.0.1', port: 41002 }, game, {
        native: { appDir: fixture.appDir },
      }),
    },
  ];

  try {
    for (const item of servers) {
      item.server.listen(0, '127.0.0.1');
      await once(item.server, 'listening');
      item.port = item.server.address().port;
    }

    // A disabled gateway must cleanly return 404 for every native route.
    for (const item of servers.slice(0, 1)) {
      const routes = [
        '/native/status.json',
        '/native/udp-stats.json',
        '/native/archive/manifest',
        `/native/archive/${'0'.repeat(32)}`,
      ];
      for (const route of routes) {
        const res = await rawHttpRequest(item.port, {
          path: route,
          headers: { Host: `127.0.0.1:${item.port}`, 'X-SWG-Archive': 'range-v1' },
        });
        assert.equal(res.status, 404, `${item.name} ${route}: expected 404`);
        assert.deepEqual(JSON.parse(res.body), { error: 'missing' });
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.equal(res.body.includes(fixture.root), false);
      }
    }

    // Enabled gateway must refuse non-loopback Host headers with 403 and isolation headers.
    const enabled = servers[1];
    const badHosts = [
      `example.com:${enabled.port}`,
      `0.0.0.0:${enabled.port}`,
      `[::1]:${enabled.port}`,
      `127.0.0.2:${enabled.port}`,
      `localhost:${enabled.port}`,
    ];
    for (const host of badHosts) {
      for (const route of ['/native/status.json', '/native/udp-stats.json', '/native/archive/manifest']) {
        const res = await rawHttpRequest(enabled.port, {
          path: route,
          headers: { Host: host, 'X-SWG-Archive': 'range-v1' },
        });
        assert.equal(res.status, 403, `Host ${host} ${route}: expected 403`);
        assert.deepEqual(JSON.parse(res.body), { error: 'origin' });
        assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
        assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
        assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
      }
    }

    // Unknown/disallowed native routes and methods fail cleanly without leaking paths.
    const localHeaders = { Host: `127.0.0.1:${enabled.port}` };
    for (const missingPath of ['/native/does-not-exist', '/native/indices.json', '/native/loose.json']) {
      const res = await rawHttpRequest(enabled.port, { path: missingPath, headers: localHeaders });
      assert.equal(res.status, 404, `${missingPath}: expected 404`);
      assert.deepEqual(JSON.parse(res.body), { error: 'missing' });
      assert.equal(res.body.includes(fixture.root), false);
    }

    const noArchiveHeader = await rawHttpRequest(enabled.port, {
      path: '/native/archive/manifest',
      headers: localHeaders,
    });
    assert.equal(noArchiveHeader.status, 403);
    assert.equal(noArchiveHeader.body, '');

    const unknownArchive = await rawHttpRequest(enabled.port, {
      path: `/native/archive/${'a'.repeat(32)}`,
      headers: { ...localHeaders, 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-15' },
    });
    assert.equal(unknownArchive.status, 404);
    assert.equal(unknownArchive.body, '');

    const postStatus = await rawHttpRequest(enabled.port, {
      method: 'POST',
      path: '/native/status.json',
      headers: localHeaders,
    });
    assert.equal(postStatus.status, 405);
    assert.deepEqual(JSON.parse(postStatus.body), { error: 'method' });
  } finally {
    for (const item of servers) {
      item.server.closeAllConnections?.();
      if (item.server.listening) {
        await new Promise(resolveClose => item.server.close(() => resolveClose()));
      }
    }
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
