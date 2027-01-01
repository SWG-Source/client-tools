// Read-only, offline report for the web client. No commit subjects, paths,
// user identities or remote details leave this process.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { activityGraphic } from './activity-graphic.mjs';

export const workBase = '34e5aba08ee16d4a171b108e784f0c3c31c510eb';
const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const threshold = 100_000;

function redactSecrets(text) {
  const safeText = value => {
    if (typeof value === 'string') return value;
    if (value === null || value === undefined) return '';
    try { return String(value); } catch { return '[unserializable]'; }
  };
  const redactUrl = url => {
    const schemeEnd = url.indexOf('://') + 3;
    let rest = url.slice(schemeEnd);
    const slash = rest.search(/[/\\?#]/);
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    const at = authority.lastIndexOf('@');
    if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
    const qf = rest.search(/[?#]/);
    if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
    return url.slice(0, schemeEnd) + rest;
  };
  return safeText(text)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, redactUrl)
    .replace(/(?<=--)([a-z][a-z0-9+.]*(?:-[a-z0-9+.]+)*:\/\/[^\s'"`<>]*)/gi, redactUrl)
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
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[\x7b<,;]|--)((?:token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])\x7d]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/]|\\\\)(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'")
    .replace(/(^|[\s'"`(\[\x7b<=,:;])(?:\/(?!\/)[^\s/'"`<>#,;\])\x7d]+(?:\/[^\s/'"`<>#,;\])\x7d]*)+|[A-Za-z]:[\\/][^\s'"`<>#,;\])\x7d]*|\\\\[^\s\\'"`<>#,;\])\x7d]+\\[^\s'"`<>#,;\])\x7d]*)/g, '$1[PATH]')
    .replace(/[\r\n]+/g, '');
}
const empty = () => ({ commits: 0, added: 0, removed: 0, binaryFiles: 0, bulkCommits: 0,
  bulkLines: 0, testLines: 0, docLines: 0, otherLines: 0 });
function add(sum, item) {
  for (const key of Object.keys(sum)) {
    const next = sum[key] + item[key];
    if (!Number.isSafeInteger(next)) throw Error('Line counts did not reconcile.');
    sum[key] = next;
  }
  return sum;
}

// --numstat -z leaves tabs and newlines inside names intact. Each commit
// starts with an extra NUL, followed by the hash and author timestamp.
export function parseChanges(data) {
  if (typeof data !== 'string') throw Error('Incomplete Git statistics.');
  if (!data) return [];
  if (!data.startsWith('\0') || !data.endsWith('\0')) throw Error('Incomplete Git statistics.');
  const tokens = data.slice(0, -1).split('\0');
  const rows = [];
  for (let i = 0; i < tokens.length;) {
    const start = tokens[i++], hash = tokens[i++], stamp = tokens[i++];
    if (start !== '' || !/^[0-9a-f]{40}$/.test(hash) || !/^[0-9]{1,11}$/.test(stamp))
      throw Error('Invalid commit header.');
    const row = { ...empty(), commits: 1, time: Number(stamp) };
    while (i < tokens.length && tokens[i] !== '') {
      const match = /^\n?(\d+|-)\t(\d+|-)\t(.+)$/s.exec(tokens[i++]);
      if (!match) throw Error('Invalid file statistics.');
      const [, added, removed, path] = match;
      if (added === '-' && removed === '-') { row.binaryFiles++; continue; }
      const addCount = Number(added), remCount = Number(removed);
      const changes = addCount + remCount;
      if (!Number.isSafeInteger(addCount) || !Number.isSafeInteger(remCount) ||
          !Number.isSafeInteger(changes) ||
          !Number.isSafeInteger(row.added + addCount) ||
          !Number.isSafeInteger(row.removed + remCount) ||
          !Number.isSafeInteger(row.added + addCount + row.removed + remCount))
        throw Error('Invalid line count.');
      row.added += addCount;
      row.removed += remCount;
      if (path.startsWith('test/')) row.testLines += changes;
      else if (path.startsWith('docs/') || /\.(md|mdx|rst)$/i.test(path)) row.docLines += changes;
      else row.otherLines += changes;
    }
    if (row.added + row.removed >= threshold) {
      row.bulkCommits = 1;
      row.bulkLines = row.added + row.removed;
      row.testLines = row.docLines = row.otherLines = 0;
    }
    rows.push(row);
  }
  return rows;
}

export function summarize(rows) {
  if (!Array.isArray(rows)) throw Error('Invalid activity rows.');
  if (!rows.length) throw Error('The selected range contains no non-merge commits.');
  const keys = Object.keys(empty());
  const snapshot = [];
  const rowCount = rows.length;
  for (let i = 0; i < rowCount; i++) {
    if (!Object.hasOwn(rows, i)) throw Error('Invalid activity row.');
    const r = rows[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw Error('Invalid activity row.');
    const time = r.time;
    if (!Number.isSafeInteger(time)) throw Error('Invalid activity row.');
    const snap = Object.create(null);
    snap.time = time;
    for (const k of keys) {
      if (!Object.hasOwn(r, k)) throw Error('Invalid activity row.');
      const v = r[k];
      if (!Number.isSafeInteger(v) || v < 0) throw Error('Invalid activity row.');
      snap[k] = v;
    }
    const totalLines = snap.added + snap.removed;
    const categoryLines = snap.testLines + snap.docLines + snap.otherLines;
    if (!Number.isSafeInteger(totalLines) || !Number.isSafeInteger(categoryLines) ||
        !Number.isSafeInteger(categoryLines + snap.bulkLines) ||
        snap.bulkCommits > snap.commits || snap.bulkLines > totalLines ||
        (snap.bulkCommits === 0 && snap.bulkLines > 0) ||
        totalLines !== categoryLines + snap.bulkLines)
      throw Error('Invalid activity row.');
    snapshot.push(snap);
  }
  const times = snapshot.map(r => r.time).sort((a, b) => a - b);
  const first = times[0], last = times.at(-1);
  const duration = last - first;
  if (!Number.isSafeInteger(duration) || duration < 0) throw Error('Invalid activity time range.');
  // Aligned, fixed-duration bins. Preserve empty periods and count the two
  // end bins as observed, even if only a fraction of the interval elapsed.
  const hour = 3600;
  const steps = [0.25, 1, 2, 3, 4, 6, 12, 24, 48, 96, 168, 336, 672].map(v => v * hour);
  const binSeconds = steps.find(n => Math.floor(last / n) - Math.floor(first / n) < 28)
    ?? Math.ceil(duration / (24 * 86400)) * 86400;
  const start = Math.floor(first / binSeconds) * binSeconds;
  const bins = Array.from({ length: 1 + Math.floor((last - start) / binSeconds) }, () => empty());
  for (const row of snapshot) add(bins[Math.floor((row.time - start) / binSeconds)], row);
  const totals = bins.reduce(add, empty());
  if (!Number.isSafeInteger(totals.added + totals.removed) ||
      totals.added + totals.removed !== totals.testLines + totals.docLines + totals.otherLines + totals.bulkLines)
    throw Error('Line counts did not reconcile.');
  const authorRate = duration ? Number((totals.commits * hour / duration).toFixed(2)) : null;
  return { clock: 'author', first, last, binSeconds, start, authorRate, bulkThreshold: threshold, totals, bins };
}

export function measure(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw Error('Invalid report options.');
  const { from = workBase, to = 'HEAD', cwd = defaultRoot } = options;
  if (typeof cwd !== 'string' || !cwd || cwd.includes('\0')) throw Error('Invalid repository directory.');
  const env = {
    ...process.env,
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  };
  for (const k of [
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE',
    'GIT_SHALLOW_FILE', 'GIT_CONFIG', 'GIT_CONFIG_SYSTEM',
    'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
    'GIT_EXEC_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE', 'GIT_TEMPLATE_DIR',
    'GIT_PAGER', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
    'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND',
    'LD_PRELOAD', 'LD_LIBRARY_PATH',
  ]) delete env[k];
  for (const k of Object.keys(env)) {
    if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k) || /^GIT_TRACE/.test(k)) delete env[k];
  }
  const git = (...args) => {
    const r = spawnSync('git', ['--no-pager', '--no-replace-objects', '-c', 'core.fsmonitor=false',
      '-c', 'i18n.logOutputEncoding=UTF-8', ...args], { cwd, encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024, timeout: 60_000, killSignal: 'SIGKILL', env });
    if (r.error || r.status !== 0) throw Error('Cannot read this local Git range. Use reachable commits in a full checkout.');
    return r.stdout;
  };
  function commit(ref) {
    if (typeof ref !== 'string' || (ref !== 'HEAD' && !/^[0-9a-fA-F]{7,40}$/.test(ref)))
      throw Error('Choose HEAD or a hexadecimal commit ID.');
    const hash = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
    if (!/^[0-9a-f]{40}$/.test(hash)) throw Error('Invalid Git revision.');
    return hash;
  }
  const base = commit(from), tip = commit(to);
  git('merge-base', '--is-ancestor', base, tip);
  const data = git('log', '--no-merges', '--no-ext-diff', '--no-textconv', '--no-renames',
    '--no-notes', '--no-show-signature', '--no-color', '--format=%x00%H%x00%at',
    '--numstat', '-z', base + '..' + tip, '--');
  return { base, tip, ...summarize(parseChanges(data)) };
}

const help = `Usage: node tools/flywheel-activity.mjs [--from COMMIT] [--to COMMIT] [--svg]
Read local Git history and print aggregate development activity as JSON.
Use --svg to print a self-contained infographic instead.
The starting commit is excluded. The ending commit is included.
Defaults to the web client baseline through HEAD. Accepts 7–40 hex digits or HEAD.
`;

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  try {
    const { values } = parseArgs({ options: {
      from: { type: 'string' }, to: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      svg: { type: 'boolean' },
    } });
    if (values.help) process.stdout.write(help);
    else {
      const result = measure(values);
      process.stdout.write(values.svg ? activityGraphic(result) : JSON.stringify(result, null, 2) + '\n');
    }
  } catch (error) {
    process.stderr.write('Activity report failed. ' + redactSecrets(error?.message ?? error) + '\n');
    process.exitCode = 1;
  }
}
