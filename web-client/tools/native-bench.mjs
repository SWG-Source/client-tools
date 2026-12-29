#!/usr/bin/env node
// Zero-dependency CPU-only loopback micro-benchmark for native gateway routes.
// Measures GET /native/status.json, GET /native/udp-stats.json, and 512 KiB
// GET /native/archive/<id> range-read throughput (MB/s) and p50/p95/p99 latency
// against a synthetic temporary gateway() instance.
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { MAX_RANGE } from '../lib/native-app.js';

export const DEFAULT_ITERATIONS = 40;
export const DEFAULT_WARMUP = 5;
export const DEFAULT_ARCHIVE_BYTES = MAX_RANGE;
export const DEFAULT_FORMAT = 'table';
export const CHUNK_COUNT = 4;

const MAX_ITERATIONS = 5000;
const MAX_WARMUP = 500;
const NS_PER_MS = 1_000_000;
const BYTES_PER_MB = 1_000_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_EFFECTIVE_MS = 0.001;

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
  return safeText(text)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, url => {
      const schemeEnd = url.indexOf('://') + 3;
      let rest = url.slice(schemeEnd);
      const slash = rest.search(/[/\\?#]/);
      const authority = slash >= 0 ? rest.slice(0, slash) : rest;
      const at = authority.lastIndexOf('@');
      if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
      const qf = rest.search(/[?#]/);
      if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
      return url.slice(0, schemeEnd) + rest;
    })
    .replace(/(?<![^\s@:/'"`<>])[^\s@:/'"`<>]+:[^\s@:/'"`<>]+@/g, '[REDACTED]@')
    .replace(/((?:Authorization|Proxy-Authorization)\s*:\s*)(?:(?:Basic|Bearer|Digest|Token|ApiKey)\s+)?[^\r\n]+/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)"\s*:\s*")(?:\\.|[^\r\n"\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)'\s*:\s*')(?:\\.|[^\r\n'\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:(?:Set-)?Cookie|X-Api-Key|Api-Key|token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token)"\s*:\s*")(?:\\.|[^\r\n"\\])*/gi, '$1[REDACTED]')
    .replace(/((?:(?:Set-)?Cookie|X-Api-Key|Api-Key|token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token)'\s*:\s*')(?:\\.|[^\r\n'\\])*/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[\x7b<,;]|--)((?:token|access_token|auth|key|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])\x7d]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/]|\\\\)(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'")
    .replace(/(^|[\s'"`(\[\x7b<=,:;])(?:(?:\/{3,}|\/(?!\/))[^\s/'"`<>#,;\])\x7d]+(?:\/[^\s/'"`<>#,;\])\x7d]*)+|[A-Za-z]:[\\/][^\s'"`<>#,;\])\x7d]*|\\\\[^\s\\'"`<>#,;\])\x7d]+\\[^\s'"`<>#,;\])\x7d]*)/g, '$1[PATH]')
    .replace(/[\r\n]+/g, '');
}

const USAGE = `Usage: node tools/native-bench.mjs [options]

Zero-dependency CPU-only loopback micro-benchmark for native gateway routes.
Spins up a synthetic temporary gateway() with pinned fixture archives, warms
keep-alive loopback connections, measures latency (p50/p95/p99 ms) and
throughput (decimal MB/s), and removes all temporary files before exiting.

Options:
  --iterations <n>     Timed requests per endpoint (1-${MAX_ITERATIONS}, default: ${DEFAULT_ITERATIONS})
  --warmup <n>         Untimed warmup requests per endpoint (0-${MAX_WARMUP}, default: ${DEFAULT_WARMUP})
  --archive-bytes <n>  Range size in bytes (1-${MAX_RANGE}, default: ${DEFAULT_ARCHIVE_BYTES})
  --format <fmt>       Output format: table or json (default: ${DEFAULT_FORMAT})
  --json               Shorthand for --format json
  -h, --help           Show this help message
`;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const normalizeZero = value => (value === 0 ? 0 : value);
const round = (value, digits = 3) => {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded = Number.isFinite(scaled) ? Math.round(scaled) / factor : value;
  return normalizeZero(rounded);
};

function parseBoundedInt(raw, flag, min, max) {
  if (!/^\d+$/.test(raw)) {
    throw Error(`Invalid ${flag} value: ${redactSecrets(raw)} (expected integer ${min}-${max})`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw Error(`Invalid ${flag} value: ${redactSecrets(raw)} (expected integer ${min}-${max})`);
  }
  return n;
}

export function parseArgs(argv) {
  const out = {
    iterations: DEFAULT_ITERATIONS,
    warmup: DEFAULT_WARMUP,
    archiveBytes: DEFAULT_ARCHIVE_BYTES,
    format: DEFAULT_FORMAT,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      out.help = true;
      continue;
    }
    if (raw === '--json') {
      out.format = 'json';
      continue;
    }
    if (!raw.startsWith('--')) {
      throw Error(`Unexpected argument: ${redactSecrets(raw)}`);
    }
    const eq = raw.indexOf('=');
    const key = eq === -1 ? raw.slice(2) : raw.slice(2, eq);
    if (!['iterations', 'warmup', 'archive-bytes', 'format'].includes(key)) {
      throw Error(`Unknown option: --${redactSecrets(key)}`);
    }
    const hasInline = eq !== -1;
    const value = hasInline ? raw.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || (!hasInline && value.startsWith('--'))) {
      throw Error(`Missing value for --${key}`);
    }
    if (key === 'iterations') {
      out.iterations = parseBoundedInt(value, '--iterations', 1, MAX_ITERATIONS);
    } else if (key === 'warmup') {
      out.warmup = parseBoundedInt(value, '--warmup', 0, MAX_WARMUP);
    } else if (key === 'archive-bytes') {
      out.archiveBytes = parseBoundedInt(value, '--archive-bytes', 1, MAX_RANGE);
    } else {
      if (value !== 'table' && value !== 'json') {
        throw Error(`Invalid --format value: ${redactSecrets(value)} (expected table or json)`);
      }
      out.format = value;
    }
  }
  return out;
}

// Nearest-rank percentile over a pre-sorted non-empty numeric array.
export function percentile(sorted, p) {
  if (!Array.isArray(sorted) || !sorted.length) throw Error('Cannot compute percentile of empty sample array');
  if (!Number.isFinite(p)) throw Error(`Invalid percentile value: ${redactSecrets(p)}`);
  if (p <= 0) return sorted[0];
  if (p >= 100) return sorted[sorted.length - 1];
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function summarizeSamples(samplesMs, bytesTotal, totalDurationMs) {
  if (!Array.isArray(samplesMs) || !samplesMs.length) throw Error('No latency samples recorded');
  for (const v of samplesMs) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw Error(`Invalid latency sample: ${redactSecrets(v)}`);
    }
  }
  if (typeof bytesTotal !== 'number' || !Number.isFinite(bytesTotal) || bytesTotal < 0) {
    throw Error(`Invalid bytesTotal: ${redactSecrets(bytesTotal)}`);
  }
  if (totalDurationMs !== undefined && (typeof totalDurationMs !== 'number' || !Number.isFinite(totalDurationMs) || totalDurationMs < 0)) {
    throw Error(`Invalid totalDurationMs: ${redactSecrets(totalDurationMs)}`);
  }
  const safeBytesTotal = normalizeZero(bytesTotal);
  const sorted = samplesMs.map(normalizeZero).sort((a, b) => a - b);
  const sumMs = sorted.reduce((s, v) => s + v, 0);
  const rawMs = totalDurationMs > 0 ? totalDurationMs : Math.max(sumMs, MIN_EFFECTIVE_MS);
  const effectiveMs = Number.isFinite(rawMs) && rawMs >= MIN_EFFECTIVE_MS ? rawMs : MIN_EFFECTIVE_MS;
  const rawSeconds = effectiveMs / 1000;
  const seconds = Number.isFinite(rawSeconds) && rawSeconds > 0 ? rawSeconds : MIN_EFFECTIVE_MS / 1000;
  // A one-byte range taking more than 2 ms rounds to zero at three
  // decimal places. Retain significant digits for these small samples.
  const rate = normalizeZero(safeBytesTotal / BYTES_PER_MB / seconds);
  const durationMs = round(effectiveMs, 3);
  const requestsPerSec = round(sorted.length / seconds, 2);
  const throughputMBps = rate === 0 ? 0 : (rate < 0.001 ? normalizeZero(Number(rate.toPrecision(3))) : round(rate, 3));
  if (!Number.isFinite(durationMs) || !Number.isFinite(requestsPerSec) || !Number.isFinite(throughputMBps)) {
    throw Error('Computed benchmark metrics are not finite');
  }
  return {
    iterations: sorted.length,
    bytesPerRequest: normalizeZero(Math.round(safeBytesTotal / sorted.length)),
    bytesTotal: safeBytesTotal,
    durationMs,
    requestsPerSec,
    throughputMBps,
    latencyMs: {
      min: round(sorted[0], 3),
      p50: round(percentile(sorted, 50), 3),
      p95: round(percentile(sorted, 95), 3),
      p99: round(percentile(sorted, 99), 3),
      max: round(sorted[sorted.length - 1], 3),
    },
  };
}

// Deterministic pseudo-random pattern for synthetic fixture archives.
function makePattern(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < length; i++) {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    buf[i] = (x + i * 29) & 0xff;
  }
  return buf;
}

function createFixture(archiveBytes, existingRoot = null) {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), 'swg-native-bench-'));
  try {
    const appDir = join(root, 'app');
    const gameDir = join(root, 'game');
    mkdirSync(appDir);
    mkdirSync(gameDir);

    writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
    writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

    const toc = makePattern(4096, 0x10203040);
    const archiveFileBytes = archiveBytes * CHUNK_COUNT;
    const tre = makePattern(Math.max(archiveFileBytes, 4352), 0x51a7c3d9);
    const indexOffset = Math.min(4096, tre.length - 256);
    // Valid TRE index block metadata inside the pinned 36-byte header.
    tre.writeUInt32LE(indexOffset, 12);
    tre.writeUInt32LE(200, 20);
    tre.writeUInt32LE(56, 28);

    writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
    writeFileSync(join(gameDir, 'data_00.tre'), tre);
    writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');

    const pins = [
      {
        name: 'sku0_client.toc',
        role: 'stock',
        priority: 0,
        bytes: toc.length,
        head: toc.length,
        sha256: sha256(toc),
      },
      {
        name: 'data_00.tre',
        role: 'stock',
        priority: null,
        bytes: tre.length,
        head: 36,
        sha256: sha256(tre.subarray(0, 36)),
        indexHash: sha256(tre.subarray(indexOffset, indexOffset + 256)),
      },
    ];
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));

    return { root, appDir, gameDir, tre, archiveFileBytes: tre.length };
  } catch (err) {
    if (!existingRoot) {
      try { rmSync(root, { recursive: true, force: true }); } catch {}
    }
    throw err;
  }
}

function httpGet(port, agent, path, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolveReq, rejectReq) => {
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        agent,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          done(resolveReq, {
            status: res.statusCode,
            headers: res.headers,
            body: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks),
          });
        });
        res.on('error', err => done(rejectReq, err));
        res.on('close', () => {
          if (!res.complete) done(rejectReq, Error('Connection closed prematurely'));
        });
      },
    );
    const onTimeout = () => {
      const err = Error(`Request timed out after ${timeoutMs}ms`);
      done(rejectReq, err);
      req.destroy(err);
    };
    const timer = setTimeout(onTimeout, timeoutMs);
    timer.unref?.();
    req.setTimeout(timeoutMs, onTimeout);
    req.on('error', err => done(rejectReq, err));
    req.end();
  });
}

async function measureEndpoint(route, { warmup, iterations, exec }) {
  for (let i = 0; i < warmup; i++) {
    await exec(i, true);
  }
  const samplesMs = [];
  let bytesTotal = 0;
  const suiteStart = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) {
    const t0 = process.hrtime.bigint();
    const got = await exec(i, warmup === 0 && i === 0);
    const t1 = process.hrtime.bigint();
    samplesMs.push(Number(t1 - t0) / NS_PER_MS);
    bytesTotal += got;
  }
  const suiteEnd = process.hrtime.bigint();
  const totalDurationMs = Number(suiteEnd - suiteStart) / NS_PER_MS;
  return {
    route,
    ...summarizeSamples(samplesMs, bytesTotal, totalDurationMs),
  };
}

export async function runBench(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw Error('Options must be an object');
  }
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const warmup = options.warmup ?? DEFAULT_WARMUP;
  const archiveBytes = options.archiveBytes ?? DEFAULT_ARCHIVE_BYTES;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    throw Error(`Invalid iterations: ${redactSecrets(iterations)}`);
  }
  if (!Number.isInteger(warmup) || warmup < 0 || warmup > MAX_WARMUP) {
    throw Error(`Invalid warmup: ${redactSecrets(warmup)}`);
  }
  if (!Number.isInteger(archiveBytes) || archiveBytes < 1 || archiveBytes > MAX_RANGE) {
    throw Error(`Invalid archiveBytes: ${redactSecrets(archiveBytes)}`);
  }

  const totalStart = process.hrtime.bigint();
  const root = mkdtempSync(join(tmpdir(), 'swg-native-bench-'));
  let server, agent;
  let closePromise = null;
  let interruptedSignal = null;
  const cleanupTmp = () => {
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  };
  const closeServer = () => {
    if (closePromise) return closePromise;
    agent?.destroy();
    agent = undefined;
    if (!server) return Promise.resolve();
    const s = server;
    server = undefined;
    closePromise = new Promise(resolveClose => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        s.off('close', done);
        resolveClose();
      };
      s.once('close', done);
      try { s.close(() => done()); } catch { done(); }
      try { s.closeAllConnections?.(); } catch {}
    });
    return closePromise;
  };
  const exitIfInterrupted = () => {
    if (!interruptedSignal) return;
    process.exit(interruptedSignal === 'SIGINT' ? 130 : 143);
  };
  const onSignal = sig => {
    const first = !interruptedSignal;
    if (first) interruptedSignal = sig;
    if (!first) {
      cleanupTmp();
      process.exit(interruptedSignal === 'SIGINT' ? 130 : 143);
    }
    closeServer().finally(() => {
      cleanupTmp();
      exitIfInterrupted();
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const fixture = createFixture(archiveBytes, root);
    if (interruptedSignal) return null;
    const state = { ready: true, folder: fixture.gameDir, edition: 'historical' };
    const game = {
      requireAssets: async () => ({ edition: state.edition }),
      status: async () => state,
    };
    server = gateway({ host: '127.0.0.1', port: 41002 }, game, {
      native: { appDir: fixture.appDir },
    });
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    if (interruptedSignal) return null;
    const srv = server;
    server.listen(0, '127.0.0.1');
    await new Promise((resolveListen, rejectListen) => {
      const cleanupListen = () => {
        srv.off('listening', onListen);
        srv.off('error', onError);
        srv.off('close', onClose);
      };
      const onListen = () => { cleanupListen(); resolveListen(); };
      const onError = err => { cleanupListen(); rejectListen(err); };
      const onClose = () => { cleanupListen(); resolveListen(); };
      srv.once('listening', onListen);
      srv.once('error', onError);
      srv.once('close', onClose);
    });
    if (interruptedSignal || !server?.listening) return null;
    const port = server.address().port;

    const status = await measureEndpoint('GET /native/status.json', {
      warmup,
      iterations,
      exec: async (_i, verify) => {
        const res = await httpGet(port, agent, '/native/status.json');
        if (res.status !== 200) throw Error(`status.json returned HTTP ${res.status}`);
        if (verify) {
          const parsed = JSON.parse(res.body.toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.ready !== true || parsed.edition !== 'historical') {
            throw Error('status.json returned unexpected payload');
          }
        }
        return res.body.length;
      },
    });

    const udpStats = await measureEndpoint('GET /native/udp-stats.json', {
      warmup,
      iterations,
      exec: async (_i, verify) => {
        const res = await httpGet(port, agent, '/native/udp-stats.json');
        if (res.status !== 200) throw Error(`udp-stats.json returned HTTP ${res.status}`);
        if (verify) {
          const parsed = JSON.parse(res.body.toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.activeSessions !== 'number') {
            throw Error('udp-stats.json returned unexpected payload');
          }
        }
        return res.body.length;
      },
    });

    const manifestRes = await httpGet(port, agent, '/native/archive/manifest', {
      'X-SWG-Archive': 'range-v1',
    });
    if (manifestRes.status !== 200) {
      throw Error(`archive/manifest returned HTTP ${manifestRes.status}`);
    }
    const manifest = JSON.parse(manifestRes.body.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !Array.isArray(manifest.files)) {
      throw Error('archive/manifest returned unexpected payload');
    }
    const archiveEntry = manifest.files.find(file => file && typeof file === 'object' && !Array.isArray(file) && file.name === 'data_00.tre');
    if (!archiveEntry?.id) {
      throw Error('archive/manifest missing data_00.tre entry');
    }

    const archiveRange = await measureEndpoint('GET /native/archive/<id>', {
      warmup,
      iterations,
      exec: async (i, verify) => {
        const chunk = i % CHUNK_COUNT;
        const start = chunk * archiveBytes;
        const end = start + archiveBytes - 1;
        const res = await httpGet(port, agent, `/native/archive/${archiveEntry.id}`, {
          'X-SWG-Archive': 'range-v1',
          Range: `bytes=${start}-${end}`,
        });
        if (res.status !== 206) {
          throw Error(`archive/<id> returned HTTP ${res.status}`);
        }
        if (res.body.length !== archiveBytes) {
          throw Error(`archive/<id> returned ${res.body.length} bytes (expected ${archiveBytes})`);
        }
        if (verify) {
          const expectedRange = `bytes ${start}-${end}/${fixture.archiveFileBytes}`;
          if (res.headers['content-range'] !== expectedRange) {
            throw Error(`archive/<id> Content-Range mismatch: ${redactSecrets(res.headers['content-range'])}`);
          }
          if (!res.body.equals(fixture.tre.subarray(start, end + 1))) {
            throw Error('archive/<id> payload bytes did not match synthetic fixture');
          }
        }
        return res.body.length;
      },
    });
    archiveRange.rangeBytes = archiveBytes;

    const totalDurationMs = Number(process.hrtime.bigint() - totalStart) / NS_PER_MS;
    return {
      version: 1,
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuOnly: true,
      },
      config: {
        iterations,
        warmup,
        archiveRangeBytes: archiveBytes,
        archiveFileBytes: fixture.archiveFileBytes,
        chunkCount: CHUNK_COUNT,
      },
      durationMs: round(totalDurationMs, 3),
      endpoints: {
        status,
        udpStats,
        archiveRange,
      },
    };
  } finally {
    await closeServer();
    cleanupTmp();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    exitIfInterrupted();
  }
}

export function formatTable(report) {
  const rows = [
    report.endpoints.status,
    report.endpoints.udpStats,
    report.endpoints.archiveRange,
  ];
  const lines = [
    `native-bench v${report.version} (${report.environment.node}, ${report.environment.platform}/${report.environment.arch}, cpu-only)`,
    `config: iterations=${report.config.iterations}, warmup=${report.config.warmup}, archiveRange=${report.config.archiveRangeBytes} B, total=${report.durationMs.toFixed(1)} ms`,
    '',
    'Endpoint                     Bytes/Req  Reqs       MB/s   p50 ms   p95 ms   p99 ms',
    '---------------------------  ---------  ----  ---------  -------  -------  -------',
  ];
  for (const row of rows) {
    lines.push(
      [
        row.route.padEnd(27),
        String(row.bytesPerRequest).padStart(9),
        String(row.iterations).padStart(4),
        (row.throughputMBps > 0 && row.throughputMBps < 0.001
          ? '<0.001' : row.throughputMBps.toFixed(3)).padStart(9),
        row.latencyMs.p50.toFixed(3).padStart(7),
        row.latencyMs.p95.toFixed(3).padStart(7),
        row.latencyMs.p99.toFixed(3).padStart(7),
      ].join('  '),
    );
  }
  return lines.join('\n') + '\n';
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`native-bench: ${redactSecrets(err?.message ?? err)}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }
  const report = await runBench(opts);
  if (!report) return;
  if (opts.format === 'json') {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatTable(report));
  }
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().catch(err => {
    process.stderr.write(`native-bench: ${redactSecrets(err?.message ?? err)}\n`);
    process.exitCode = 1;
  });
}
