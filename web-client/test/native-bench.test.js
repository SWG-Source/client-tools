import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_RANGE } from '../lib/native-app.js';
import {
  DEFAULT_ARCHIVE_BYTES,
  DEFAULT_FORMAT,
  DEFAULT_ITERATIONS,
  DEFAULT_WARMUP,
  formatTable,
  parseArgs,
  percentile,
  runBench,
  summarizeSamples,
} from '../tools/native-bench.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptPath = join(repoRoot, 'tools', 'native-bench.mjs');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function assertEndpointSchema(entry, expectedRoute) {
  assert.equal(entry.route, expectedRoute);
  assert.ok(Number.isInteger(entry.iterations) && entry.iterations > 0);
  assert.ok(Number.isInteger(entry.bytesPerRequest) && entry.bytesPerRequest > 0);
  assert.ok(Number.isInteger(entry.bytesTotal) && entry.bytesTotal > 0);
  assert.ok(Number.isFinite(entry.durationMs) && entry.durationMs > 0);
  assert.ok(Number.isFinite(entry.requestsPerSec) && entry.requestsPerSec > 0);
  assert.ok(Number.isFinite(entry.throughputMBps) && entry.throughputMBps > 0);
  const { min, p50, p95, p99, max } = entry.latencyMs;
  for (const val of [min, p50, p95, p99, max]) {
    assert.ok(Number.isFinite(val) && val >= 0, `invalid latency value: ${val}`);
  }
  assert.ok(min <= p50 && p50 <= p95 && p95 <= p99 && p99 <= max, 'latency quantiles must be ordered');
}

test('parseArgs parses defaults, flags, and rejects invalid inputs', () => {
  assert.deepEqual(parseArgs([]), {
    iterations: DEFAULT_ITERATIONS,
    warmup: DEFAULT_WARMUP,
    archiveBytes: DEFAULT_ARCHIVE_BYTES,
    format: DEFAULT_FORMAT,
    help: false,
  });
  assert.deepEqual(parseArgs(['--iterations', '12', '--warmup=3', '--archive-bytes=65536', '--json']), {
    iterations: 12,
    warmup: 3,
    archiveBytes: 65536,
    format: 'json',
    help: false,
  });
  assert.equal(parseArgs(['--format', 'table']).format, 'table');
  assert.equal(parseArgs(['-h']).help, true);
  assert.throws(() => parseArgs(['--iterations', '0']), /Invalid --iterations/);
  assert.throws(() => parseArgs(['--warmup', '-1']), /Invalid --warmup/);
  assert.throws(() => parseArgs(['--archive-bytes', String(MAX_RANGE + 1)]), /Invalid --archive-bytes/);
  assert.throws(() => parseArgs(['--format', 'csv']), /Invalid --format/);
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['extra']), /Unexpected argument/);
});

test('percentile and summarizeSamples produce ordered quantiles and positive throughput', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
  assert.equal(percentile([1, 2, 3, 4, 5], 99), 5);
  const s = summarizeSamples([0.4, 0.2, 0.8, 0.6], 4 * MAX_RANGE, 2);
  assert.equal(s.iterations, 4);
  assert.equal(s.bytesPerRequest, MAX_RANGE);
  assert.equal(s.bytesTotal, 4 * MAX_RANGE);
  assert.ok(s.throughputMBps > 0);
  assert.ok(s.latencyMs.min <= s.latencyMs.p50 && s.latencyMs.p50 <= s.latencyMs.p99);
});

test('runBench smoke verifies schema, positive 512 KiB throughput, and table formatting', async () => {
  const report = await runBench({ iterations: 6, warmup: 2, archiveBytes: MAX_RANGE });
  assert.equal(report.version, 1);
  assert.equal(report.environment.cpuOnly, true);
  assert.equal(report.config.iterations, 6);
  assert.equal(report.config.warmup, 2);
  assert.equal(report.config.archiveRangeBytes, MAX_RANGE);
  assert.ok(Number.isFinite(report.durationMs) && report.durationMs > 0);

  assertEndpointSchema(report.endpoints.status, 'GET /native/status.json');
  assertEndpointSchema(report.endpoints.udpStats, 'GET /native/udp-stats.json');
  assertEndpointSchema(report.endpoints.archiveRange, 'GET /native/archive/<id>');
  assert.equal(report.endpoints.archiveRange.rangeBytes, MAX_RANGE);
  assert.equal(report.endpoints.archiveRange.bytesPerRequest, MAX_RANGE);
  assert.equal(report.endpoints.archiveRange.bytesTotal, 6 * MAX_RANGE);

  const table = formatTable(report);
  assert.match(table, /GET \/native\/status\.json/);
  assert.match(table, /GET \/native\/udp-stats\.json/);
  assert.match(table, /GET \/native\/archive\/<id>/);
  assert.match(table, /MB\/s/);
});

test('CLI emits valid JSON with no host path leaks', () => {
  const res = spawnSync(
    process.execPath,
    [scriptPath, '--iterations', '5', '--warmup', '1', '--json'],
    { encoding: 'utf8', env: CPU_ENV },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.includes('/tmp'), false, 'output must not leak /tmp paths');
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.version, 1);
  assertEndpointSchema(parsed.endpoints.status, 'GET /native/status.json');
  assertEndpointSchema(parsed.endpoints.udpStats, 'GET /native/udp-stats.json');
  assertEndpointSchema(parsed.endpoints.archiveRange, 'GET /native/archive/<id>');
});
