#!/usr/bin/env node
// Strictly read-only Markdown summary of recent flywheel history runs and origin=no_push guard status.
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUniqueJson } from '../lib/unique-json.js';
import { runGateRemotes } from './flywheel-remotes.mjs';

const thisFile = fileURLToPath(import.meta.url);
const defaultRepoRoot = resolve(dirname(thisFile), '..');
const defaultHistoryRel = join('.local', 'flywheel', 'history.jsonl');
const DEFAULT_LIMIT = 10;

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
  return safeText(text)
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
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[,;]|--)((?:token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/])(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'");
}

const USAGE = `Usage: node tools/flywheel-summary.mjs [options]

Strictly read-only summary of flywheel runs and origin=no_push guard status.

Options:
  --history <path>  Path to history.jsonl (default: .local/flywheel/history.jsonl)
  --limit <n>       Show last N runs (0 = all, default: ${DEFAULT_LIMIT})
  --repo <path>     Git repository to inspect for guard status (default: repo root)
  -h, --help        Show this help message
`;

export function parseArgs(argv) {
  const out = {
    history: null,
    limit: DEFAULT_LIMIT,
    repo: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      out.help = true;
      continue;
    }
    if (!raw.startsWith('--')) {
      throw Error(`Unexpected argument: ${redactSecrets(raw)}`);
    }
    const eq = raw.indexOf('=');
    const key = eq === -1 ? raw.slice(2) : raw.slice(2, eq);
    const hasInline = eq !== -1;
    let value;
    if (hasInline) {
      value = raw.slice(eq + 1);
    } else {
      value = argv[i + 1];
      i++;
    }
    if (value === undefined || value === '' || (!hasInline && value.startsWith('--'))) {
      throw Error(`Missing value for --${redactSecrets(key)}`);
    }
    if (key === 'history') {
      if (value.includes('\0')) throw Error(`Invalid value for --${redactSecrets(key)}`);
      out.history = value;
    } else if (key === 'repo') {
      if (value.includes('\0')) throw Error(`Invalid value for --${redactSecrets(key)}`);
      out.repo = value;
    } else if (key === 'limit') {
      if (!/^\d+$/.test(value)) {
        throw Error(`Invalid --limit value: ${redactSecrets(value)} (expected non-negative integer)`);
      }
      out.limit = Number(value);
      if (!Number.isSafeInteger(out.limit)) {
        throw Error(`Invalid --limit value: ${redactSecrets(value)} (expected non-negative safe integer)`);
      }
    } else {
      throw Error(`Unknown option: --${redactSecrets(key)}`);
    }
  }
  return out;
}

export function parseHistory(text) {
  if (typeof text !== 'string') {
    throw TypeError('History input must be a string');
  }
  const entries = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = parseUniqueJson(trimmed);
    } catch (err) {
      const detail = err?.message === 'Invalid JSON.'
        ? 'duplicate JSON key or non-finite number'
        : 'Invalid JSON line.';
      throw Error(`Invalid JSON on line ${i + 1}: ${detail}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Error(`Expected JSON object on line ${i + 1}`);
    }
    entries.push(parsed);
  }
  return entries;
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 59950) return `${(ms / 1000).toFixed(1)}s`;
  const totalTenths = Math.round(ms / 100);
  const mins = Math.floor(totalTenths / 600);
  const secs = ((totalTenths % 600) / 10).toFixed(1);
  return `${mins}m ${secs}s`;
}

export function formatTimestamp(ts) {
  if (typeof ts !== 'string' || !ts.trim()) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
}

export function formatDelta(delta) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '—';
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

function escapeCell(value) {
  if (value === null || value === undefined || value === '') return '—';
  return safeText(value)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/\r?\n|\r|\u2028|\u2029/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .trim() || '—';
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const GIT_REDIRECT_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_REPLACE_REF_BASE',
  'GIT_SHALLOW_FILE',
  'GIT_CONFIG',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_EXEC_PATH',
  'GIT_EXTERNAL_DIFF',
  'GIT_ATTR_SOURCE',
  'GIT_TEMPLATE_DIR',
  'GIT_PAGER',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_PROXY_COMMAND',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
];
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of GIT_REDIRECT_VARS) delete env[key];
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_CONFIG_') || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) {
      delete env[key];
    }
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
}

export function checkOriginGuard(repoDir) {
  const env = cleanGitEnv();
  const res = spawnSync(
    'git',
    ['-C', repoDir, 'remote', 'get-url', '--push', '--all', '--', 'origin'],
    { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 },
  );
  const remotes = runGateRemotes(repoDir);
  if (res.status !== 0 || res.error || res.signal) {
    // Match flywheel:ship on -o fork checkouts. A failed lookup is only
    // acceptable if origin really is absent and the fork is verified.
    const list = spawnSync('git', ['-C', repoDir, 'remote'], { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 });
    const names = list.status === 0 && !list.error && !list.signal && list.stdout
      ? list.stdout.replace(/\n$/, '').split('\n')
      : [];
    const direct = Boolean(remotes.ok && names.includes('fork') && !names.includes('origin'));
    return {
      status: direct ? 'absent' : 'missing',
      ok: direct,
      remotesOk: Boolean(remotes.ok),
      multiple: false,
      head: remotes.head ?? null,
      branch: remotes.branch ?? null,
    };
  }
  const urls = res.stdout ? res.stdout.replace(/\n$/, '').split('\n') : [];
  const originNoPush = urls.length === 1 && urls[0] === 'no_push';
  return {
    status: originNoPush ? 'no_push' : 'exposed',
    ok: originNoPush && Boolean(remotes.ok),
    remotesOk: Boolean(remotes.ok),
    multiple: urls.length > 1,
    head: remotes.head ?? null,
    branch: remotes.branch ?? null,
  };
}

export function buildSummaryRows(entries, limit = DEFAULT_LIMIT) {
  const allRows = entries.map((entry, idx) => {
    const prev = idx > 0 ? entries[idx - 1] : null;
    const tests = finiteNumber(entry.tests);
    const prevTests = prev ? finiteNumber(prev.tests) : null;
    const delta = tests !== null && prevTests !== null ? tests - prevTests : null;
    return {
      index: idx,
      head: typeof entry.head === 'string' && entry.head ? entry.head : '—',
      branch: typeof entry.branch === 'string' && entry.branch ? entry.branch : '—',
      timestamp: entry.timestamp ?? null,
      ok: typeof entry.ok === 'boolean' ? entry.ok : null,
      tests,
      delta,
      pass: finiteNumber(entry.pass),
      fail: finiteNumber(entry.fail),
      skipped: finiteNumber(entry.skipped),
      durationMs: finiteNumber(entry.durationMs),
      nativeProbeOk: typeof entry.nativeProbeOk === 'boolean' ? entry.nativeProbeOk : null,
      remotesOk: typeof entry.remotesOk === 'boolean' ? entry.remotesOk : null,
    };
  });
  const start = limit > 0 && allRows.length > limit ? allRows.length - limit : 0;
  return {
    totalRuns: allRows.length,
    rows: allRows.slice(start),
    firstEntry: allRows[0] ?? null,
    lastEntry: allRows[allRows.length - 1] ?? null,
  };
}

function formatGuardLine(guard) {
  if (!guard) return '**Guard:** `origin=unknown`';
  const label = `origin=${guard.status}`;
  if (guard.remotesOk && (guard.status === 'no_push' || (guard.status === 'absent' && guard.ok))) {
    return `**Guard:** \`${label}\` (ok, remotesOk=true)`;
  }
  if (guard.status === 'no_push') {
    return `**Guard:** \`${label}\` (warn, remotesOk=${guard.remotesOk})`;
  }
  if (guard.status === 'exposed') {
    const extra = guard.multiple ? ', multiple push URLs' : '';
    return `**Guard:** \`${label}\` (ALERT${extra}, remotesOk=${guard.remotesOk})`;
  }
  return `**Guard:** \`${label}\` (warn, remotesOk=${guard.remotesOk})`;
}

export function formatMarkdownSummary(entries, { limit = DEFAULT_LIMIT, guard = null } = {}) {
  const { totalRuns, rows, firstEntry, lastEntry } = buildSummaryRows(entries, limit);
  const lines = ['## Flywheel Summary', '', `- ${formatGuardLine(guard)}`];

  if (totalRuns === 0) {
    lines.push('- **Runs:** 0 recorded');
    lines.push('');
    lines.push('No flywheel runs recorded.');
    return lines.join('\n') + '\n';
  }

  const firstVisible = rows[0];
  const lastVisible = rows[rows.length - 1];
  const branch = escapeCell(lastVisible.branch !== '—' ? lastVisible.branch : guard?.branch);
  lines.push(
    `- **Window:** ${rows.length} of ${totalRuns} runs (\`${escapeCell(firstVisible.head)}\` → \`${escapeCell(lastVisible.head)}\`, branch \`${branch}\`)`,
  );

  const growthParts = [];
  if (firstVisible.tests !== null && lastVisible.tests !== null) {
    growthParts.push(
      `window ${formatDelta(lastVisible.tests - firstVisible.tests)} (${firstVisible.tests} → ${lastVisible.tests})`,
    );
  }
  if (totalRuns > rows.length && firstEntry?.tests !== null && lastEntry?.tests !== null) {
    growthParts.push(
      `overall ${formatDelta(lastEntry.tests - firstEntry.tests)} (${firstEntry.tests} → ${lastEntry.tests})`,
    );
  }
  if (growthParts.length > 0) {
    lines.push(`- **Test growth:** ${growthParts.join(' | ')}`);
  }

  const latestStatus = lastEntry.ok === true ? 'PASS' : lastEntry.ok === false ? 'FAIL' : '—';
  const latestPass = lastEntry.pass ?? '—';
  const latestTests = lastEntry.tests ?? '—';
  const latestFail = lastEntry.fail ?? '—';
  const latestSkip = lastEntry.skipped ?? '—';
  lines.push(
    `- **Latest:** ${latestStatus} (\`${escapeCell(lastEntry.head)}\`, ${latestPass}/${latestTests} pass, ${latestFail} fail, ${latestSkip} skip, ${formatDuration(lastEntry.durationMs)})`,
  );

  lines.push('');
  lines.push('| Commit | Timestamp (UTC) | Status | Tests | Δ | Pass / Fail / Skip | Duration | Guard (remotes) |');
  lines.push('| --- | --- | --- | ---: | ---: | --- | ---: | --- |');

  for (const row of rows) {
    const status = row.ok === true ? 'PASS' : row.ok === false ? 'FAIL' : '—';
    const tests = row.tests === null ? '—' : String(row.tests);
    const pfs = `${row.pass ?? '—'} / ${row.fail ?? '—'} / ${row.skipped ?? '—'}`;
    const rem = row.remotesOk === true ? 'ok' : row.remotesOk === false ? 'FAIL' : '—';
    lines.push(
      `| \`${escapeCell(row.head)}\` | ${formatTimestamp(row.timestamp)} | ${status} | ${tests} | ${formatDelta(row.delta)} | ${pfs} | ${formatDuration(row.durationMs)} | ${rem} |`,
    );
  }

  return lines.join('\n') + '\n';
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  const repoDir = args.repo ? resolve(args.repo) : defaultRepoRoot;
  const historyPath = args.history ? resolve(args.history) : join(repoDir, defaultHistoryRel);
  let openPath = historyPath;
  if (args.history) {
    let cur = dirname(historyPath);
    while (true) {
      let st;
      try {
        st = lstatSync(cur);
      } catch (err) {
        if (err?.code === 'ENOENT') throw Error('History file not found');
        if (err?.code === 'ELOOP') throw Error('History path must not be a symlink');
        throw err;
      }
      if (st.isSymbolicLink()) throw Error('History path must not be a symlink');
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } else {
    let cur;
    try {
      cur = realpathSync(repoDir);
    } catch {
      throw Error('History file not found');
    }
    for (const part of ['.local', 'flywheel']) {
      cur = join(cur, part);
      let st;
      try {
        st = lstatSync(cur);
      } catch (err) {
        if (err?.code === 'ENOENT') throw Error('History file not found');
        if (err?.code === 'ELOOP') throw Error('History path must not be a symlink');
        throw err;
      }
      if (st.isSymbolicLink()) throw Error('History path must not be a symlink');
    }
    openPath = join(cur, 'history.jsonl');
  }
  let fd;
  try {
    fd = openSync(openPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (err?.code === 'ENOENT') throw Error('History file not found');
    if (err?.code === 'ELOOP') {
      let st;
      try { st = lstatSync(openPath); } catch {}
      if (st?.isSymbolicLink()) {
        try { statSync(historyPath); } catch (e) {
          if (e?.code === 'ENOENT') throw Error('History file not found');
          if (e?.code === 'ELOOP') throw Error('History path must not be a symlink');
        }
        throw Error('History path must not be a symlink');
      }
      throw Error('History path must not traverse symlinks');
    }
    throw err;
  }
  let text;
  let hasError = false;
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) {
      throw Object.assign(Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
    }
    if (!st.isFile()) throw Error('History path is not a regular file');
    if (st.size > MAX_HISTORY_BYTES) throw Error(`History file exceeds ${MAX_HISTORY_BYTES} bytes`);
    const chunks = [];
    const block = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_HISTORY_BYTES + 1));
    let total = 0;
    while (total <= MAX_HISTORY_BYTES) {
      const got = readSync(fd, block, 0, Math.min(block.length, MAX_HISTORY_BYTES + 1 - total), total);
      if (got <= 0) break;
      total += got;
      if (total > MAX_HISTORY_BYTES) throw Error(`History file exceeds ${MAX_HISTORY_BYTES} bytes`);
      chunks.push(Buffer.from(block.subarray(0, got)));
    }
    const raw = Buffer.concat(chunks, total);
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      let badLine = 1;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let offset = 0;
      for (let lineNo = 1; offset <= raw.length; lineNo++) {
        const nl = raw.indexOf(0x0a, offset);
        const end = nl === -1 ? raw.length : nl;
        try { decoder.decode(raw.subarray(offset, end)); }
        catch { badLine = lineNo; break; }
        if (nl === -1) break;
        offset = nl + 1;
      }
      throw Error(`Invalid JSON on line ${badLine}: invalid UTF-8`);
    }
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
  const entries = parseHistory(text);
  const guard = checkOriginGuard(repoDir);
  process.stdout.write(formatMarkdownSummary(entries, { limit: args.limit, guard }));
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(thisFile);
  } catch {
    return resolve(process.argv[1]) === thisFile;
  }
})();
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`flywheel-summary error: ${redactSecrets(err?.message || err)}`);
    process.exit(1);
  }
}
