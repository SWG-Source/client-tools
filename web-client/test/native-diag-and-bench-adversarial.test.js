import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STATUS_PATH,
  UDP_STATS_PATH,
  collectDiagnostics,
  fetchLoopbackJson,
  formatSummary,
} from '../tools/native-diag.mjs';
import { CHUNK_COUNT, runBench } from '../tools/native-bench.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIAG_CLI = fileURLToPath(new URL('../tools/native-diag.mjs', import.meta.url));
const BENCH_CLI = fileURLToPath(new URL('../tools/native-bench.mjs', import.meta.url));

const MAX_DIAG_BYTES = 64 * 1024;
const TWO_MIB = 2 * 1024 * 1024;

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const VALID_STATUS = Object.freeze({
  ready: true,
  edition: 'historical',
  entry: 'SwgClient.mjs',
  present: 'draw',
  cfgs: ['client.cfg', 'historical.cfg'],
  args: ['--', '@historical.cfg'],
  profileNamespace: 'swg-v1-historical-0123456789ab',
  archivesConfigured: true,
  udp: 'ws://127.0.0.1:8787/udp',
});

const VALID_UDP_STATS = Object.freeze({
  activeSessions: 2,
  packetsIn: 100,
  packetsOut: 95,
  bytesIn: 4096,
  bytesOut: 3840,
  droppedPackets: 5,
  rejectedOrigins: 1,
});

const STATUS_KEYS = Object.keys(VALID_STATUS).sort();
const UDP_KEYS = Object.keys(VALID_UDP_STATS).sort();

function runDiagCli(args, { timeout = 10_000, env = CPU_ENV } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [DIAG_CLI, ...args],
      { encoding: 'utf8', timeout, env },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        resolve({ status: err ? err.code : 0, stdout, stderr });
      },
    );
  });
}

function runBenchCli(args, { timeout = 30_000, env = CPU_ENV } = {}) {
  return spawnSync(process.execPath, [BENCH_CLI, ...args], {
    encoding: 'utf8',
    timeout,
    env,
  });
}

async function startMockServer(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.closeAllConnections?.();
    if (!server.listening) return resolve();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

function sendJson(res, payload, { status = 200, contentType = 'application/json' } = {}) {
  const body = typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload);
  const headers = {};
  if (contentType !== null) headers['Content-Type'] = contentType;
  res.writeHead(status, headers);
  res.end(body);
}

function statusWith(overrides = {}) {
  return { ...VALID_STATUS, ...overrides };
}

function udpWith(overrides = {}) {
  return { ...VALID_UDP_STATS, ...overrides };
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function schemaShape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.map(schemaShape);
  if (typeof value !== 'object') return typeof value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = schemaShape(value[key]);
  }
  return out;
}

function assertCleanDiagFailure(cliRes, expectedOrigin) {
  assert.equal(cliRes.status, 1, `expected exit 1, got ${cliRes.status} (stderr: ${cliRes.stderr})`);
  assert.equal(cliRes.stderr, '', `expected empty stderr, got: ${cliRes.stderr}`);
  assert.equal(/\n\s+at\s+/.test(cliRes.stdout), false, 'stdout must not leak stack frames');
  assert.equal(cliRes.stdout.includes(REPO_ROOT), false, 'stdout must not leak repo path');
  assert.ok(cliRes.stdout.includes(expectedOrigin), 'stdout should reference the target origin');
}

test('native-diag handles 500 HTML, poisoned error codes, oversized error bodies, and bad Content-Types', async t => {
  const xssHtml = '<!doctype html><html><body><script>alert(1)</script>\x1b[31mBOOM\x1b[0m /var/empty/synthetic</body></html>';
  let mode = 'html500';
  const mock = await startMockServer(t, (req, res) => {
    if (mode === 'html500') {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(xssHtml);
      return;
    }
    if (mode === 'poisonedJson500') {
      const code = req.url === STATUS_PATH
        ? '<script>evil()</script>'
        : `E_${'A'.repeat(120)}`;
      sendJson(res, { error: code }, { status: 500 });
      return;
    }
    if (mode === 'mixed500') {
      if (req.url === STATUS_PATH) {
        sendJson(res, VALID_STATUS);
      } else {
        sendJson(res, { error: 'gateway_down-1.0' }, { status: 500 });
      }
      return;
    }
    if (mode === 'hugeHtml500') {
      res.writeHead(500, { 'Content-Type': 'text/html' });
      res.end('<html>' + 'X'.repeat(TWO_MIB) + '</html>');
      return;
    }
    if (mode === 'wrongContentType') {
      sendJson(
        res,
        req.url === STATUS_PATH ? VALID_STATUS : VALID_UDP_STATS,
        { contentType: req.url === STATUS_PATH ? 'text/html' : null },
      );
      return;
    }
    if (mode === 'contentTypeCharset') {
      sendJson(
        res,
        req.url === STATUS_PATH ? VALID_STATUS : VALID_UDP_STATS,
        { contentType: 'application/json; charset=utf-8' },
      );
      return;
    }
    if (mode === 'contentTypePrefixQuirk') {
      // Exact media-type check rejects non-exact subtypes like application/jsonx.
      sendJson(
        res,
        req.url === STATUS_PATH ? VALID_STATUS : VALID_UDP_STATS,
        { contentType: 'application/jsonx' },
      );
      return;
    }
    sendJson(res, { error: 'unexpected' }, { status: 404 });
  });

  // 1) 500 HTML body must not leak HTML, script tags, ANSI escapes, or paths.
  mode = 'html500';
  const htmlReport = await collectDiagnostics(mock.origin);
  assert.equal(htmlReport.ok, false);
  assert.deepEqual(htmlReport.status, { ok: false, httpStatus: 500, error: 'http 500' });
  assert.deepEqual(htmlReport.udpStats, { ok: false, httpStatus: 500, error: 'http 500' });
  const htmlCliJson = await runDiagCli(['--url', mock.origin, '--json']);
  assertCleanDiagFailure(htmlCliJson, mock.origin);
  assert.deepEqual(JSON.parse(htmlCliJson.stdout), htmlReport);
  for (const forbidden of ['<script>', 'alert(1)', '\x1b[', '/var/empty/synthetic', 'BOOM']) {
    assert.equal(htmlCliJson.stdout.includes(forbidden), false, `JSON leaked ${JSON.stringify(forbidden)}`);
  }
  const htmlCliText = await runDiagCli(['--port', String(mock.port)]);
  assertCleanDiagFailure(htmlCliText, mock.origin);
  assert.equal(htmlCliText.stdout, formatSummary(htmlReport));
  assert.match(htmlCliText.stdout, /status: ERROR http=500 http 500/);
  assert.match(htmlCliText.stdout, /udp-stats: ERROR http=500 http 500/);

  // 2) Poisoned JSON error codes fall back to generic `http 500`.
  mode = 'poisonedJson500';
  const poisonedReport = await collectDiagnostics(mock.origin);
  assert.equal(poisonedReport.ok, false);
  assert.deepEqual(poisonedReport.status, { ok: false, httpStatus: 500, error: 'http 500' });
  assert.deepEqual(poisonedReport.udpStats, { ok: false, httpStatus: 500, error: 'http 500' });

  // 3) Asymmetric failure: healthy status + safe error code on udp-stats still exits 1.
  mode = 'mixed500';
  const mixedCli = await runDiagCli(['--url', mock.origin, '--json']);
  assertCleanDiagFailure(mixedCli, mock.origin);
  const mixedParsed = JSON.parse(mixedCli.stdout);
  assert.equal(mixedParsed.ok, false);
  assert.equal(mixedParsed.status.ok, true);
  assert.deepEqual(mixedParsed.udpStats, { ok: false, httpStatus: 500, error: 'gateway_down-1.0' });

  // 4) Huge 2 MiB 500 HTML body is capped cleanly.
  mode = 'hugeHtml500';
  const hugeErr = await collectDiagnostics(mock.origin);
  assert.equal(hugeErr.ok, false);
  assert.deepEqual(hugeErr.status, { ok: false, httpStatus: 500, error: 'response too large' });
  assert.deepEqual(hugeErr.udpStats, { ok: false, httpStatus: 500, error: 'response too large' });

  // 5) 200 with text/html or missing Content-Type is rejected.
  mode = 'wrongContentType';
  const badCt = await collectDiagnostics(mock.origin);
  assert.equal(badCt.ok, false);
  assert.deepEqual(badCt.status, { ok: false, httpStatus: 200, error: 'unexpected content-type' });
  assert.deepEqual(badCt.udpStats, { ok: false, httpStatus: 200, error: 'unexpected content-type' });

  // 6) 200 with application/json; charset=utf-8 succeeds.
  mode = 'contentTypeCharset';
  const goodCt = await collectDiagnostics(mock.origin);
  assert.equal(goodCt.ok, true);
  assert.equal(goodCt.status.ok, true);
  assert.equal(goodCt.udpStats.ok, true);

  // 7) Exact media-type match rejects 'application/jsonx'.
  mode = 'contentTypePrefixQuirk';
  const prefixQuirk = await collectDiagnostics(mock.origin);
  assert.equal(prefixQuirk.ok, false);
  assert.deepEqual(prefixQuirk.status, { ok: false, httpStatus: 200, error: 'unexpected content-type' });
  assert.deepEqual(prefixQuirk.udpStats, { ok: false, httpStatus: 200, error: 'unexpected content-type' });
});

test('native-diag rejects 200 corrupt, truncated, empty, trailing-garbage, and invalid-UTF8 JSON', async t => {
  const cases = [
    ['truncated', '{"ready":true,"edi'],
    ['htmlAsJson', '<html><body>not json</body></html>'],
    ['emptyBody', ''],
    ['trailingGarbage', `${JSON.stringify(VALID_STATUS)}trailing`],
    ['invalidUtf8', Buffer.from([0xff, 0xfe, 0x7b, 0x7d])],
  ];
  let activePayload = '';
  const mock = await startMockServer(t, (_req, res) => {
    sendJson(res, activePayload, { status: 200, contentType: 'application/json' });
  });

  for (const [label, body] of cases) {
    activePayload = body;
    const report = await collectDiagnostics(mock.origin);
    assert.equal(report.ok, false, `${label}: expected ok=false`);
    assert.deepEqual(report.status, { ok: false, httpStatus: 200, error: 'invalid json' }, `${label}: status`);
    assert.deepEqual(report.udpStats, { ok: false, httpStatus: 200, error: 'invalid json' }, `${label}: udpStats`);
  }

  // Verify CLI exit code 1 and clean stderr/stdout on corrupt JSON.
  activePayload = '{"ready":';
  const cli = await runDiagCli(['--url', mock.origin]);
  assertCleanDiagFailure(cli, mock.origin);
  assert.match(cli.stdout, /status: ERROR http=200 invalid json/);
  assert.match(cli.stdout, /udp-stats: ERROR http=200 invalid json/);
});

test('native-diag enforces 64 KiB cap against huge 2 MiB JSON (single-write and chunked)', async t => {
  const hugeJson = JSON.stringify({ ...VALID_STATUS, pad: 'Z'.repeat(TWO_MIB) });
  assert.ok(Buffer.byteLength(hugeJson) > TWO_MIB);

  const exactBase = JSON.stringify({ ...VALID_STATUS, pad: '' });
  const exactFit = JSON.stringify({
    ...VALID_STATUS,
    pad: 'P'.repeat(MAX_DIAG_BYTES - Buffer.byteLength(exactBase)),
  });
  assert.equal(Buffer.byteLength(exactFit), MAX_DIAG_BYTES);
  const oneOver = JSON.stringify({
    ...VALID_STATUS,
    pad: 'P'.repeat(MAX_DIAG_BYTES - Buffer.byteLength(exactBase) + 1),
  });
  assert.equal(Buffer.byteLength(oneOver), MAX_DIAG_BYTES + 1);

  let mode = 'hugeSingle';
  const mock = await startMockServer(t, (req, res) => {
    if (mode === 'hugeSingle') {
      sendJson(res, hugeJson);
      return;
    }
    if (mode === 'hugeChunked') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const chunkSize = 32 * 1024;
      let offset = 0;
      const push = () => {
        if (res.destroyed || offset >= hugeJson.length) {
          if (!res.destroyed) res.end();
          return;
        }
        const slice = hugeJson.slice(offset, offset + chunkSize);
        offset += chunkSize;
        res.write(slice, () => setImmediate(push));
      };
      push();
      return;
    }
    if (mode === 'exactFit') {
      sendJson(res, req.url === STATUS_PATH ? exactFit : VALID_UDP_STATS);
      return;
    }
    if (mode === 'oneOver') {
      sendJson(res, req.url === STATUS_PATH ? oneOver : VALID_UDP_STATS);
      return;
    }
    res.writeHead(404).end();
  });

  mode = 'hugeSingle';
  const singleReport = await collectDiagnostics(mock.origin);
  assert.equal(singleReport.ok, false);
  assert.deepEqual(singleReport.status, { ok: false, httpStatus: 200, error: 'response too large' });
  assert.deepEqual(singleReport.udpStats, { ok: false, httpStatus: 200, error: 'response too large' });

  const cli = await runDiagCli(['--url', mock.origin, '--json']);
  assertCleanDiagFailure(cli, mock.origin);
  assert.ok(cli.stdout.length < 1024, 'CLI output must stay compact when rejecting 2 MiB JSON');
  assert.deepEqual(JSON.parse(cli.stdout), singleReport);

  mode = 'hugeChunked';
  const chunkedReport = await collectDiagnostics(mock.origin);
  assert.equal(chunkedReport.ok, false);
  assert.deepEqual(chunkedReport.status, { ok: false, httpStatus: 200, error: 'response too large' });
  assert.deepEqual(chunkedReport.udpStats, { ok: false, httpStatus: 200, error: 'response too large' });

  mode = 'exactFit';
  const fitReport = await collectDiagnostics(mock.origin);
  assert.equal(fitReport.ok, true);
  assert.equal(fitReport.status.ok, true);

  mode = 'oneOver';
  const overReport = await collectDiagnostics(mock.origin);
  assert.equal(overReport.ok, false);
  assert.deepEqual(overReport.status, { ok: false, httpStatus: 200, error: 'response too large' });
  assert.equal(overReport.udpStats.ok, true);
});

test('native-diag rejects missing/poisoned fields and strips prototype-pollution keys', async t => {
  let statusBody = VALID_STATUS;
  let udpBody = VALID_UDP_STATS;
  const mock = await startMockServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      sendJson(res, statusBody);
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      sendJson(res, udpBody);
      return;
    }
    res.writeHead(404).end();
  });

  // Top-level non-object JSON payloads.
  for (const badTop of ['null', '[]', '"str"', '42', 'true']) {
    statusBody = badTop;
    udpBody = badTop;
    const report = await collectDiagnostics(mock.origin);
    assert.equal(report.ok, false);
    assert.deepEqual(report.status, { ok: false, httpStatus: 200, error: 'invalid status payload' });
    assert.deepEqual(report.udpStats, { ok: false, httpStatus: 200, error: 'invalid udp-stats payload' });
  }

  // Empty objects fail on first required field.
  statusBody = {};
  udpBody = {};
  const emptyReport = await collectDiagnostics(mock.origin);
  assert.deepEqual(emptyReport.status, { ok: false, httpStatus: 200, error: 'invalid status.ready' });
  assert.deepEqual(emptyReport.udpStats, { ok: false, httpStatus: 200, error: 'invalid udpStats.activeSessions' });

  // Every status field missing individually.
  for (const key of STATUS_KEYS) {
    const partial = { ...VALID_STATUS };
    delete partial[key];
    statusBody = partial;
    udpBody = VALID_UDP_STATS;
    const r = await collectDiagnostics(mock.origin);
    assert.equal(r.ok, false, `missing status.${key}`);
    assert.deepEqual(r.status, { ok: false, httpStatus: 200, error: `invalid status.${key}` });
  }

  // Poisoned cfgs / args lists fail validation.
  const badLists = [
    ['\x1b[31mred\x1b[0m'],
    ['client.cfg\r\ninjected'],
    ['bad space'],
    ['<script>'],
    ['a'.repeat(129)],
    Array.from({ length: 65 }, (_, i) => `c${i}.cfg`),
    'not-an-array',
    [123],
  ];
  udpBody = VALID_UDP_STATS;
  for (const list of badLists) {
    statusBody = statusWith({ cfgs: list });
    assert.deepEqual(
      (await collectDiagnostics(mock.origin)).status,
      { ok: false, httpStatus: 200, error: 'invalid status.cfgs' },
    );
    statusBody = statusWith({ args: list });
    assert.deepEqual(
      (await collectDiagnostics(mock.origin)).status,
      { ok: false, httpStatus: 200, error: 'invalid status.args' },
    );
  }

  // Boundary valid list: 64 entries of 128-char tokens.
  statusBody = statusWith({
    cfgs: Array.from({ length: 64 }, (_, i) => `f${String(i).padStart(2, '0')}.cfg`),
    args: ['x'.repeat(128)],
  });
  assert.equal((await collectDiagnostics(mock.origin)).status.ok, true);

  // Poisoned scalar string fields are strictly rejected (consistent with cfgs/args).
  const badScalars = [
    ['edition', '\x1b[31mevil\x1b[0m'],
    ['entry', 'entry\r\ninject'],
    ['present', '<img src=x>'],
    ['profileNamespace', 'a'.repeat(200)],
    ['udp', 'http://evil.invalid/with space'],
  ];
  for (const [key, val] of badScalars) {
    statusBody = statusWith({ [key]: val });
    const rejected = await collectDiagnostics(mock.origin);
    assert.equal(rejected.ok, false, `expected rejection for status.${key}`);
    assert.deepEqual(
      rejected.status,
      { ok: false, httpStatus: 200, error: `invalid status.${key}` },
      `unexpected result for status.${key}`,
    );
  }

  // Every udp-stats field missing or poisoned individually.
  statusBody = VALID_STATUS;
  for (const key of UDP_KEYS) {
    const partial = { ...VALID_UDP_STATS };
    delete partial[key];
    udpBody = partial;
    assert.deepEqual(
      (await collectDiagnostics(mock.origin)).udpStats,
      { ok: false, httpStatus: 200, error: `invalid udpStats.${key}` },
    );
  }
  const badNumbers = [-1, 1.5, '0', null, true, Number.MAX_SAFE_INTEGER + 1];
  for (const val of badNumbers) {
    udpBody = udpWith({ packetsIn: val });
    assert.deepEqual(
      (await collectDiagnostics(mock.origin)).udpStats,
      { ok: false, httpStatus: 200, error: 'invalid udpStats.packetsIn' },
      `expected rejection for packetsIn=${JSON.stringify(val)}`,
    );
  }
  // Overflowing JSON literal (1e309 -> Infinity) must be rejected.
  udpBody = '{"activeSessions":1e309,"packetsIn":0,"packetsOut":0,"bytesIn":0,"bytesOut":0,"droppedPackets":0,"rejectedOrigins":0}';
  assert.deepEqual(
    (await collectDiagnostics(mock.origin)).udpStats,
    { ok: false, httpStatus: 200, error: 'invalid udpStats.activeSessions' },
  );
  // Boundary MAX_SAFE_INTEGER is accepted.
  udpBody = udpWith({ bytesIn: Number.MAX_SAFE_INTEGER });
  assert.equal((await collectDiagnostics(mock.origin)).udpStats.data.bytesIn, Number.MAX_SAFE_INTEGER);

  // JSON `-0` is strictly rejected by Object.is(value, -0).
  udpBody = '{"activeSessions":-0,"packetsIn":0,"packetsOut":0,"bytesIn":0,"bytesOut":0,"droppedPackets":0,"rejectedOrigins":0}';
  const negZero = await collectDiagnostics(mock.origin);
  assert.equal(negZero.ok, false);
  assert.deepEqual(
    negZero.udpStats,
    { ok: false, httpStatus: 200, error: 'invalid udpStats.activeSessions' },
  );

  // Prototype-pollution payloads must not pollute Object.prototype or leak extra keys.
  statusBody = `{"__proto__":{"pollutedStatus":true},"constructor":{"prototype":{"pollutedCtor":true}},"extra":"drop",${JSON.stringify(VALID_STATUS).slice(1)}`;
  udpBody = `{"__proto__":{"pollutedUdp":true},"extra":"drop",${JSON.stringify(VALID_UDP_STATS).slice(1)}`;
  const polluted = await collectDiagnostics(mock.origin);
  assert.equal(polluted.ok, true);
  assert.equal(({}).pollutedStatus, undefined);
  assert.equal(({}).pollutedCtor, undefined);
  assert.equal(({}).pollutedUdp, undefined);
  assert.deepEqual(Object.keys(polluted.status.data).sort(), STATUS_KEYS);
  assert.deepEqual(Object.keys(polluted.udpStats.data).sort(), UDP_KEYS);
});

test('native-diag refuses 301/302/303/307/308 redirects without hitting foreign or loopback canary targets', async t => {
  let canaryHits = 0;
  const canary = await startMockServer(t, (_req, res) => {
    canaryHits++;
    sendJson(res, VALID_STATUS);
  });

  let redirectStatus = 302;
  let redirectLocation = `${canary.origin}/steal`;
  const seenPaths = [];
  const primary = await startMockServer(t, (req, res) => {
    seenPaths.push(req.url);
    res.writeHead(redirectStatus, {
      Location: redirectLocation,
      'Content-Type': 'application/json',
    });
    // Include decoy valid JSON body to prove redirects are rejected before parsing.
    res.end(JSON.stringify(req.url === STATUS_PATH ? VALID_STATUS : VALID_UDP_STATS));
  });

  const redirectCases = [
    [301, 'http://foreign.invalid:9999/exfil'],
    [302, `${canary.origin}/steal-token`],
    [303, 'https://foreign.invalid/other'],
    [307, '/unexpected-loopback-redirect'],
    [308, `${canary.origin}/permanent`],
  ];

  for (const [code, loc] of redirectCases) {
    redirectStatus = code;
    redirectLocation = loc;
    const before = seenPaths.length;
    const report = await collectDiagnostics(primary.origin);
    assert.equal(report.ok, false, `HTTP ${code}`);
    assert.deepEqual(report.status, { ok: false, httpStatus: code, error: 'redirect' });
    assert.deepEqual(report.udpStats, { ok: false, httpStatus: code, error: 'redirect' });
    assert.deepEqual(seenPaths.slice(before).sort(), [STATUS_PATH, UDP_STATS_PATH]);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(loc), false, `redirect location leaked in JSON for ${code}`);
  }

  redirectStatus = 302;
  redirectLocation = `${canary.origin}/cli-steal`;
  const cli = await runDiagCli(['--url', primary.origin]);
  assertCleanDiagFailure(cli, primary.origin);
  assert.match(cli.stdout, /status: ERROR http=302 redirect/);
  assert.match(cli.stdout, /udp-stats: ERROR http=302 redirect/);
  assert.equal(cli.stdout.includes('cli-steal'), false);
  assert.equal(canaryHits, 0, 'redirect canary server must never be contacted');
});

test('native-diag handles closed port (ECONNREFUSED) and abrupt mid-stream socket resets', async t => {
  // Closed ephemeral loopback port.
  const dead = createServer();
  dead.listen(0, '127.0.0.1');
  await once(dead, 'listening');
  const deadPort = dead.address().port;
  await new Promise(resolve => dead.close(resolve));

  const deadReport = await collectDiagnostics(`http://127.0.0.1:${deadPort}`, { timeoutMs: 300 });
  assert.equal(deadReport.ok, false);
  assert.equal(deadReport.status.ok, false);
  assert.equal(deadReport.status.httpStatus, null);
  assert.equal(deadReport.status.error, 'ECONNREFUSED');
  assert.equal(deadReport.udpStats.error, 'ECONNREFUSED');

  const deadCli = await runDiagCli(['--port', String(deadPort), '--timeout', '300', '--json']);
  assertCleanDiagFailure(deadCli, `http://127.0.0.1:${deadPort}`);
  assert.deepEqual(JSON.parse(deadCli.stdout), deadReport);

  // Abrupt destroy before headers and mid-body.
  let mode = 'beforeHeaders';
  const resetServer = await startMockServer(t, (_req, res) => {
    if (mode === 'beforeHeaders') {
      res.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '512' });
    res.write('{"ready":true');
    setImmediate(() => res.socket.destroy());
  });

  mode = 'beforeHeaders';
  const beforeReport = await collectDiagnostics(resetServer.origin, { timeoutMs: 500 });
  assert.equal(beforeReport.ok, false);
  assert.equal(beforeReport.status.httpStatus, null);
  assert.match(beforeReport.status.error, /ECONNRESET|socket hang up/);

  mode = 'midBody';
  const midReport = await collectDiagnostics(resetServer.origin, { timeoutMs: 500 });
  assert.equal(midReport.ok, false);
  assert.equal(midReport.status.ok, false);
  assert.equal(midReport.udpStats.ok, false);
});

test('native-diag times out cleanly on hanging servers and exposes idle-vs-total timeout behavior', async t => {
  const heldResponses = new Set();
  t.after(() => {
    for (const res of heldResponses) {
      if (!res.destroyed) res.destroy();
    }
    heldResponses.clear();
  });

  let mode = 'headerHang';
  const slow = await startMockServer(t, (_req, res) => {
    heldResponses.add(res);
    res.on('close', () => heldResponses.delete(res));
    if (mode === 'headerHang') {
      // Never write headers.
      return;
    }
    if (mode === 'midBodyHang') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"ready":');
      // Stall indefinitely before finishing JSON.
      return;
    }
    if (mode === 'drip') {
      // Drip valid JSON slower than total timeoutMs (120ms), faster than idle timeout (every 40ms).
      const payload = JSON.stringify(_req.url === STATUS_PATH ? VALID_STATUS : VALID_UDP_STATS);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      let idx = 0;
      const chunk = 20;
      const timer = setInterval(() => {
        if (res.destroyed || idx >= payload.length) {
          clearInterval(timer);
          if (!res.destroyed) res.end();
          return;
        }
        res.write(payload.slice(idx, idx + chunk));
        idx += chunk;
      }, 40);
      res.on('close', () => clearInterval(timer));
    }
  });

  // 1) Hanging before headers times out promptly via API and CLI.
  mode = 'headerHang';
  const t0 = Date.now();
  const hangReport = await collectDiagnostics(slow.origin, { timeoutMs: 150 });
  const hangElapsed = Date.now() - t0;
  assert.equal(hangReport.ok, false);
  assert.deepEqual(hangReport.status, { ok: false, httpStatus: null, error: 'timeout' });
  assert.deepEqual(hangReport.udpStats, { ok: false, httpStatus: null, error: 'timeout' });
  assert.ok(hangElapsed < 1500, `header-hang took too long: ${hangElapsed}ms`);

  const cliHang = await runDiagCli(['--url', slow.origin, '--timeout', '150', '--json']);
  assertCleanDiagFailure(cliHang, slow.origin);
  assert.deepEqual(JSON.parse(cliHang.stdout), hangReport);

  // 2) Hanging mid-body after headers times out promptly and preserves httpStatus.
  mode = 'midBodyHang';
  const t1 = Date.now();
  const bodyHang = await fetchLoopbackJson(slow.origin, STATUS_PATH, { timeoutMs: 150 });
  const bodyHangElapsed = Date.now() - t1;
  assert.deepEqual(bodyHang, { ok: false, httpStatus: 200, error: 'timeout' });
  assert.ok(bodyHangElapsed < 1500, `mid-body-hang took too long: ${bodyHangElapsed}ms`);

  // 3) Total wall-clock deadline aborts slow-drip responses that defeat idle timeouts.
  mode = 'drip';
  const t2 = Date.now();
  const dripReport = await collectDiagnostics(slow.origin, { timeoutMs: 120 });
  const dripElapsed = Date.now() - t2;
  assert.equal(dripReport.ok, false, 'total deadline must abort slow-drip response');
  assert.deepEqual(dripReport.status, { ok: false, httpStatus: 200, error: 'timeout' });
  assert.deepEqual(dripReport.udpStats, { ok: false, httpStatus: 200, error: 'timeout' });
  assert.ok(dripElapsed < 1500, `slow-drip took too long: ${dripElapsed}ms`);
});

test('native-bench boundary iterations (1, 5), format matrix (json, table, markdown), schema stability, TMPDIR hygiene, and repo immutability', async () => {
  const watchedFiles = [
    join(REPO_ROOT, 'tools', 'native-diag.mjs'),
    join(REPO_ROOT, 'tools', 'native-bench.mjs'),
    join(REPO_ROOT, 'server.js'),
    join(REPO_ROOT, 'lib', 'native-app.js'),
  ];
  const beforeHashes = new Map(watchedFiles.map(p => [p, sha256File(p)]));
  const beforeRootEntries = readdirSync(REPO_ROOT).sort();
  const beforeToolsEntries = readdirSync(join(REPO_ROOT, 'tools')).sort();

  const isolatedTmp = mkdtempSync(join(tmpdir(), 'swg-adv-bench-tmp-'));
  const benchEnv = {
    ...CPU_ENV,
    TMPDIR: isolatedTmp,
    TMP: isolatedTmp,
    TEMP: isolatedTmp,
  };

  try {
    // iterations=1, --format json
    const oneRes = runBenchCli(
      ['--iterations', '1', '--warmup', '0', '--archive-bytes', '4096', '--format', 'json'],
      { env: benchEnv },
    );
    assert.equal(oneRes.status, 0, oneRes.stderr);
    assert.equal(oneRes.stderr, '');
    const oneReport = JSON.parse(oneRes.stdout);
    assert.equal(oneReport.version, 1);
    assert.equal(oneReport.config.iterations, 1);
    assert.equal(oneReport.config.warmup, 0);
    assert.equal(oneReport.config.archiveRangeBytes, 4096);
    assert.equal(oneReport.config.archiveFileBytes, 4096 * CHUNK_COUNT);
    assert.equal(oneReport.config.chunkCount, CHUNK_COUNT);
    for (const ep of [oneReport.endpoints.status, oneReport.endpoints.udpStats, oneReport.endpoints.archiveRange]) {
      assert.equal(ep.iterations, 1);
      assert.equal(ep.bytesTotal, ep.bytesPerRequest);
      const { min, p50, p95, p99, max } = ep.latencyMs;
      assert.equal(min, p50);
      assert.equal(p50, p95);
      assert.equal(p95, p99);
      assert.equal(p99, max);
    }

    // iterations=5 run twice: verify deterministic schema and non-timing invariants.
    const fiveA = runBenchCli(
      ['--iterations', '5', '--warmup', '0', '--archive-bytes', '4096', '--format', 'json'],
      { env: benchEnv },
    );
    const fiveB = runBenchCli(
      ['--iterations', '5', '--warmup', '0', '--archive-bytes', '4096', '--json'],
      { env: benchEnv },
    );
    assert.equal(fiveA.status, 0, fiveA.stderr);
    assert.equal(fiveB.status, 0, fiveB.stderr);
    const repA = JSON.parse(fiveA.stdout);
    const repB = JSON.parse(fiveB.stdout);
    assert.deepEqual(schemaShape(repA), schemaShape(repB), 'JSON schema must be identical across runs');
    assert.deepEqual(schemaShape(oneReport), schemaShape(repA), 'JSON schema must stay identical across iterations=1 and iterations=5');
    assert.deepEqual(repA.environment, repB.environment);
    assert.deepEqual(repA.config, repB.config);
    for (const key of ['status', 'udpStats', 'archiveRange']) {
      assert.equal(repA.endpoints[key].route, repB.endpoints[key].route);
      assert.equal(repA.endpoints[key].iterations, 5);
      assert.equal(repA.endpoints[key].bytesPerRequest, repB.endpoints[key].bytesPerRequest);
      assert.equal(repA.endpoints[key].bytesTotal, repB.endpoints[key].bytesTotal);
      assert.equal(repA.endpoints[key].bytesTotal, 5 * repA.endpoints[key].bytesPerRequest);
      const { min, p50, p95, p99, max } = repA.endpoints[key].latencyMs;
      assert.ok(min <= p50 && p50 <= p95 && p95 <= p99 && p99 <= max);
    }

    // --format table for iterations=1 and iterations=5
    for (const iters of ['1', '5']) {
      const tableRes = runBenchCli(
        ['--iterations', iters, '--warmup', '0', '--archive-bytes', '2048', '--format', 'table'],
        { env: benchEnv },
      );
      assert.equal(tableRes.status, 0, tableRes.stderr);
      assert.equal(tableRes.stderr, '');
      assert.throws(() => JSON.parse(tableRes.stdout));
      assert.match(tableRes.stdout, /^native-bench v1 /);
      assert.match(tableRes.stdout, new RegExp(`iterations=${iters}, warmup=0, archiveRange=2048 B`));
      assert.match(tableRes.stdout, /GET \/native\/status\.json/);
      assert.match(tableRes.stdout, /GET \/native\/udp-stats\.json/);
      assert.match(tableRes.stdout, /GET \/native\/archive\/<id>/);
    }

    // --format markdown is currently unsupported by native-bench.mjs and must fail cleanly with exit 2.
    for (const args of [
      ['--iterations', '1', '--format', 'markdown'],
      ['--iterations', '5', '--format=markdown'],
    ]) {
      const mdRes = runBenchCli(args, { env: benchEnv });
      assert.equal(mdRes.status, 2, `expected exit 2 for ${args.join(' ')}`);
      assert.equal(mdRes.stdout, '');
      assert.match(mdRes.stderr, /Invalid --format value: markdown \(expected table or json\)/);
      assert.match(mdRes.stderr, /Usage: node tools\/native-bench\.mjs/);
    }

    // Programmatic runBench smoke check with boundary iterations=1.
    const prog = await runBench({ iterations: 1, warmup: 0, archiveBytes: 1024 });
    assert.deepEqual(schemaShape(prog), schemaShape(oneReport));
    assert.equal(prog.endpoints.archiveRange.bytesTotal, 1024);

    // Zero leftover swg-native-bench-* temp dirs in isolated TMPDIR.
    const leftovers = readdirSync(isolatedTmp);
    assert.deepEqual(
      leftovers.filter(name => name.startsWith('swg-native-bench-')),
      [],
      `found leftover temp dirs: ${leftovers.join(', ')}`,
    );
    assert.deepEqual(leftovers, [], `isolated TMPDIR not empty: ${leftovers.join(', ')}`);
  } finally {
    rmSync(isolatedTmp, { recursive: true, force: true });
  }

  // Verify zero mutations to the repository tree or watched source files.
  assert.deepEqual(readdirSync(REPO_ROOT).sort(), beforeRootEntries, 'repo root directory changed');
  assert.deepEqual(readdirSync(join(REPO_ROOT, 'tools')).sort(), beforeToolsEntries, 'tools directory changed');
  for (const filePath of watchedFiles) {
    assert.equal(sha256File(filePath), beforeHashes.get(filePath), `file mutated: ${filePath}`);
  }
});
