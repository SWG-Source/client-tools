#!/usr/bin/env node
// Zero-dependency, strictly read-only loopback diagnostic CLI for the SWG gateway.
// Queries GET /native/status.json and GET /native/udp-stats.json on http://127.0.0.1:<port>
// and prints either a concise text summary or structured JSON.
import { realpathSync } from 'node:fs';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ORIGIN = 'http://127.0.0.1:8787';
export const DEFAULT_TIMEOUT_MS = 3000;
export const STATUS_PATH = '/native/status.json';
export const UDP_STATS_PATH = '/native/udp-stats.json';

const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 60000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ALLOWED_PATHS = new Set([STATUS_PATH, UDP_STATS_PATH]);
const LOOPBACK_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/;
const SAFE_ERROR_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_TOKEN_RE = /^[A-Za-z0-9_./:@=-]{1,128}$/;

const UDP_STAT_KEYS = [
  'activeSessions',
  'packetsIn',
  'packetsOut',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'rejectedOrigins',
];

const USAGE = `Usage: node tools/native-diag.mjs [options]

Strictly read-only diagnostic CLI for a loopback SWG gateway.
Queries GET ${STATUS_PATH} and GET ${UDP_STATS_PATH} on http://127.0.0.1:<port>.

Options:
  --url <origin>    Loopback gateway origin (default: ${DEFAULT_ORIGIN})
  --port <port>     Loopback gateway port on 127.0.0.1 (mutually exclusive with --url)
  --json            Print structured JSON instead of text summary
  --timeout <ms>    Per-request timeout in ms (${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}, default: ${DEFAULT_TIMEOUT_MS})
  -h, --help        Show this help message
`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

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

function redactUrlInput(input) {
  return redactSecrets(input);
}

export function parseLoopbackOrigin(input) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new UsageError('Gateway URL must be a non-empty http://127.0.0.1:<port> origin.');
  }
  // Check the raw string before URL parsing so shorthand forms like http://127.1:<port>,
  // decimal/hex IPs, credentials, extra paths, query strings, and non-http schemes are rejected.
  const match = LOOPBACK_ORIGIN_RE.exec(input);
  if (!match) {
    throw new UsageError(`Refusing non-loopback or invalid gateway URL: ${redactUrlInput(input)} (expected http://127.0.0.1:<port>).`);
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UsageError(`Invalid loopback gateway port: ${match[1]} (expected 1-65535).`);
  }
  const canonical = `http://127.0.0.1:${port}`;
  const parsed = new URL(canonical);
  if (
    parsed.protocol !== 'http:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.port !== String(port) ||
    parsed.host !== `127.0.0.1:${port}` ||
    parsed.origin !== canonical ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new UsageError(`Refusing non-loopback gateway URL: ${redactUrlInput(input)}`);
  }
  return { origin: canonical, port };
}

export function parseArgs(argv) {
  const out = {
    url: null,
    port: null,
    json: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      out.help = true;
      continue;
    }
    if (raw === '--json') {
      out.json = true;
      continue;
    }
    if (!raw.startsWith('--')) {
      throw new UsageError(`Unexpected argument: ${redactUrlInput(raw)}`);
    }
    const eq = raw.indexOf('=');
    const key = eq === -1 ? raw.slice(2) : raw.slice(2, eq);
    if (key !== 'url' && key !== 'port' && key !== 'timeout') {
      throw new UsageError(`Unknown option: --${redactUrlInput(key)}`);
    }
    const hasInline = eq !== -1;
    let value;
    if (hasInline) {
      value = raw.slice(eq + 1);
    } else {
      value = argv[i + 1];
      i++;
    }
    if (value === undefined || value === '' || (!hasInline && value.startsWith('--'))) {
      throw new UsageError(`Missing value for --${key}`);
    }
    if (key === 'url') {
      out.url = value;
    } else if (key === 'port') {
      out.port = value;
    } else if (key === 'timeout') {
      out.timeoutMs = value;
    }
  }
  if (out.help) {
    return { origin: DEFAULT_ORIGIN, port: 8787, json: out.json, timeoutMs: DEFAULT_TIMEOUT_MS, help: true };
  }
  if (out.url !== null && out.port !== null) {
    throw new UsageError('Options --url and --port are mutually exclusive.');
  }
  let parsedPort = null;
  if (out.port !== null) {
    if (!/^[1-9][0-9]{0,4}$/.test(out.port)) {
      throw new UsageError(`Invalid --port value: ${redactSecrets(out.port)} (expected 1-65535).`);
    }
    parsedPort = Number(out.port);
    if (parsedPort < 1 || parsedPort > 65535) {
      throw new UsageError(`Invalid --port value: ${redactSecrets(out.port)} (expected 1-65535).`);
    }
  }
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (typeof out.timeoutMs === 'string') {
    if (!/^[1-9][0-9]{0,5}$/.test(out.timeoutMs)) {
      throw new UsageError(`Invalid --timeout value: ${redactSecrets(out.timeoutMs)} (expected ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}).`);
    }
    const ms = Number(out.timeoutMs);
    if (ms < MIN_TIMEOUT_MS || ms > MAX_TIMEOUT_MS) {
      throw new UsageError(`Invalid --timeout value: ${redactSecrets(out.timeoutMs)} (expected ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}).`);
    }
    timeoutMs = ms;
  }
  const target = out.url !== null ? out.url : parsedPort !== null ? `http://127.0.0.1:${parsedPort}` : DEFAULT_ORIGIN;
  const { origin, port } = parseLoopbackOrigin(target);
  return { origin, port, json: out.json, timeoutMs, help: out.help };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateTimeoutMs(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new UsageError(`Invalid timeoutMs value: ${redactSecrets(timeoutMs)} (expected ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}).`);
  }
}

function safeErrorCode(text) {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (isPlainObject(parsed) && typeof parsed.error === 'string' && SAFE_ERROR_RE.test(parsed.error)) {
      return parsed.error;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return null;
}

function isSafeStringList(value) {
  return Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === 'string' && SAFE_TOKEN_RE.test(item));
}

function isSafeNullableToken(value) {
  return value === null || (typeof value === 'string' && SAFE_TOKEN_RE.test(value));
}

function validateStatus(payload) {
  if (!isPlainObject(payload)) return { ok: false, error: 'invalid status payload' };
  if (typeof payload.ready !== 'boolean') return { ok: false, error: 'invalid status.ready' };
  if (!isSafeNullableToken(payload.edition)) return { ok: false, error: 'invalid status.edition' };
  if (!isSafeNullableToken(payload.entry)) return { ok: false, error: 'invalid status.entry' };
  if (!isSafeNullableToken(payload.present)) return { ok: false, error: 'invalid status.present' };
  if (!isSafeStringList(payload.cfgs)) return { ok: false, error: 'invalid status.cfgs' };
  if (!isSafeStringList(payload.args)) return { ok: false, error: 'invalid status.args' };
  if (!isSafeNullableToken(payload.profileNamespace)) {
    return { ok: false, error: 'invalid status.profileNamespace' };
  }
  if (typeof payload.archivesConfigured !== 'boolean') return { ok: false, error: 'invalid status.archivesConfigured' };
  if (!isSafeNullableToken(payload.udp)) return { ok: false, error: 'invalid status.udp' };
  return {
    ok: true,
    data: {
      ready: payload.ready,
      edition: payload.edition,
      entry: payload.entry,
      present: payload.present,
      cfgs: [...payload.cfgs],
      args: [...payload.args],
      profileNamespace: payload.profileNamespace,
      archivesConfigured: payload.archivesConfigured,
      udp: payload.udp,
    },
  };
}

function validateUdpStats(payload) {
  if (!isPlainObject(payload)) return { ok: false, error: 'invalid udp-stats payload' };
  const data = {};
  for (const key of UDP_STAT_KEYS) {
    const value = Object.hasOwn(payload, key) ? payload[key] : undefined;
    if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
      return { ok: false, error: `invalid udpStats.${key}` };
    }
    data[key] = value;
  }
  return { ok: true, data };
}

export async function fetchLoopbackJson(originInput, path, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const { origin, port } = parseLoopbackOrigin(originInput);
  validateTimeoutMs(timeoutMs);
  if (!ALLOWED_PATHS.has(path)) {
    return Promise.reject(new UsageError(`Refusing unexpected diagnostic path: ${redactSecrets(path)}`));
  }
  const hostHeader = `127.0.0.1:${port}`;
  return new Promise(resolveResult => {
    let settled = false;
    let responseStatus = null;
    let deadlineTimer = null;
    const clearDeadline = () => {
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
    };
    const finish = result => {
      if (settled) return;
      settled = true;
      clearDeadline();
      resolveResult(result);
    };
    const req = request(
      {
        protocol: 'http:',
        hostname: '127.0.0.1',
        port,
        family: 4,
        path,
        method: 'GET',
        agent: false,
        headers: {
          Host: hostHeader,
          Origin: origin,
          'Sec-Fetch-Site': 'same-origin',
          Accept: 'application/json',
        },
      },
      res => {
        const httpStatus = res.statusCode ?? null;
        responseStatus = httpStatus;
        res.on('error', err => {
          finish({ ok: false, httpStatus, error: typeof err?.code === 'string' && SAFE_ERROR_RE.test(err.code) ? err.code : 'response error' });
        });
        res.on('close', () => {
          clearDeadline();
          if (!res.complete) {
            finish({ ok: false, httpStatus, error: 'connection closed' });
          }
        });
        if (httpStatus !== null && httpStatus >= 300 && httpStatus < 400) {
          finish({ ok: false, httpStatus, error: 'redirect' });
          req.destroy();
          return;
        }
        const chunks = [];
        let total = 0;
        let overflow = false;
        res.on('data', chunk => {
          if (overflow) return;
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            overflow = true;
            req.destroy();
            finish({ ok: false, httpStatus, error: 'response too large' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (overflow) return;
          let text;
          try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
          } catch {
            finish({ ok: false, httpStatus, error: httpStatus === 200 ? 'invalid json' : `http ${httpStatus}` });
            return;
          }
          if (httpStatus !== 200) {
            const code = safeErrorCode(text);
            finish({ ok: false, httpStatus, error: code ?? `http ${httpStatus}` });
            return;
          }
          const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
          const mediaType = contentType.split(';', 1)[0].trim();
          if (mediaType !== 'application/json') {
            finish({ ok: false, httpStatus, error: 'unexpected content-type' });
            return;
          }
          try {
            const data = JSON.parse(text);
            finish({ ok: true, httpStatus, data });
          } catch {
            finish({ ok: false, httpStatus, error: 'invalid json' });
          }
        });
      },
    );
    const onTimeout = () => {
      finish({ ok: false, httpStatus: responseStatus, error: 'timeout' });
      req.destroy();
    };
    deadlineTimer = setTimeout(onTimeout, timeoutMs);
    deadlineTimer.unref?.();
    req.setTimeout(timeoutMs, onTimeout);
    req.on('error', err => {
      finish({ ok: false, httpStatus: responseStatus, error: typeof err?.code === 'string' && SAFE_ERROR_RE.test(err.code) ? err.code : 'request error' });
    });
    req.end();
  });
}

export async function collectDiagnostics(originInput = DEFAULT_ORIGIN, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const { origin } = parseLoopbackOrigin(originInput);
  validateTimeoutMs(timeoutMs);
  const [rawStatus, rawUdp] = await Promise.all([
    fetchLoopbackJson(origin, STATUS_PATH, { timeoutMs }),
    fetchLoopbackJson(origin, UDP_STATS_PATH, { timeoutMs }),
  ]);

  let status;
  if (!rawStatus.ok) {
    status = rawStatus;
  } else {
    const checked = validateStatus(rawStatus.data);
    status = checked.ok
      ? { ok: true, httpStatus: rawStatus.httpStatus, data: checked.data }
      : { ok: false, httpStatus: rawStatus.httpStatus, error: checked.error };
  }

  let udpStats;
  if (!rawUdp.ok) {
    udpStats = rawUdp;
  } else {
    const checked = validateUdpStats(rawUdp.data);
    udpStats = checked.ok
      ? { ok: true, httpStatus: rawUdp.httpStatus, data: checked.data }
      : { ok: false, httpStatus: rawUdp.httpStatus, error: checked.error };
  }

  return {
    ok: status.ok && udpStats.ok,
    origin,
    status,
    udpStats,
  };
}

function formatEndpointError(label, entry) {
  const prefix = entry.httpStatus !== null ? `http=${entry.httpStatus}` : 'unreachable';
  return `${label}: ERROR ${prefix} ${entry.error}`;
}

export function formatSummary(report) {
  const lines = [`native-diag ${report.origin}`];
  if (report.status.ok) {
    const s = report.status.data;
    lines.push(
      `status: ready=${s.ready} edition=${s.edition ?? 'none'} present=${s.present ?? 'none'} ` +
        `entry=${s.entry ?? 'none'} archives=${s.archivesConfigured}`,
    );
    lines.push(
      `  cfgs=${s.cfgs.length ? s.cfgs.join(',') : '(none)'} args=${s.args.length ? s.args.join(',') : '(none)'}`,
    );
    lines.push(`  profile=${s.profileNamespace ?? 'none'} udp=${s.udp ?? 'none'}`);
  } else {
    lines.push(formatEndpointError('status', report.status));
  }

  if (report.udpStats.ok) {
    const u = report.udpStats.data;
    lines.push(
      `udp-stats: sessions=${u.activeSessions} in=${u.packetsIn}pkts/${u.bytesIn}B ` +
        `out=${u.packetsOut}pkts/${u.bytesOut}B dropped=${u.droppedPackets} rejectedOrigins=${u.rejectedOrigins}`,
    );
  } else {
    lines.push(formatEndpointError('udp-stats', report.udpStats));
  }

  lines.push(`result: ${report.ok ? 'ok' : 'failed'}`);
  return lines.join('\n') + '\n';
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.stderr.write(`${redactSecrets(err?.message ?? err)}\n`);
    return err instanceof UsageError ? 2 : 1;
  }
  if (opts.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  let report;
  try {
    report = await collectDiagnostics(opts.origin, { timeoutMs: opts.timeoutMs });
  } catch (err) {
    io.stderr.write(`${redactSecrets(err?.message ?? err)}\n`);
    return err instanceof UsageError ? 2 : 1;
  }
  if (opts.json) {
    io.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    io.stdout.write(formatSummary(report));
  }
  return report.ok ? 0 : 1;
}

const isEntrypoint = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntrypoint) {
  main().then(
    code => {
      process.exitCode = code;
    },
    err => {
      process.stderr.write(`ERROR: ${redactSecrets(err instanceof Error ? err.message : err)}\n`);
      process.exitCode = 1;
    },
  );
}
