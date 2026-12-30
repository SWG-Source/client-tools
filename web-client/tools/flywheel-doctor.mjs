#!/usr/bin/env node
// Read-only Web Client health checks.
import { execFile, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sameRealPath } from '../lib/native-cfg-includes.js';
import { runGateRemotes } from './flywheel-remotes.mjs';

const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const MIN_NODE_MAJOR = 24;
const MAX_DOCTOR_READ_BYTES = 8 * 1024 * 1024;

function readBoundedUtf8(fd, maxBytes = MAX_DOCTOR_READ_BYTES) {
  const chunks = [];
  const block = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
  let total = 0;
  while (total <= maxBytes) {
    const got = readSync(fd, block, 0, Math.min(block.length, maxBytes + 1 - total), total);
    if (got <= 0) break;
    total += got;
    if (total > maxBytes) throw Error('file exceeds size limit');
    chunks.push(Buffer.from(block.subarray(0, got)));
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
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
// Only the standalone tests use this reserved address.
const FORK_PUSH_RE = /^(?:https:\/\/git\.invalid\/|git@git\.invalid:|ssh:\/\/git@git\.invalid\/)Archive-Team\/sample-project(?:\.git)?\/?$/i;

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};
for (const key of [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE',
  'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
  'GIT_EXEC_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE', 'GIT_TEMPLATE_DIR',
  'GIT_PAGER', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND',
  'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS',
]) {
  delete CPU_ENV[key];
}
for (const key of Object.keys(CPU_ENV)) {
  if (key.startsWith('GIT_CONFIG_') || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) {
    delete CPU_ENV[key];
  }
}
CPU_ENV.GIT_CONFIG_NOSYSTEM = '1';

export const FORBIDDEN_BOOT_PATTERNS = [
  { name: 'hidden = false', re: /hidden\s*=\s*false/ },
  { name: 'getContext(', re: /getContext\(/ },
  { name: 'transferControlToOffscreen', re: /transferControlToOffscreen/ },
  { name: 'requestAnimationFrame', re: /requestAnimationFrame/ },
];

export const FORBIDDEN_CSS_PATTERNS = [
  { name: 'calc(100vh - 2em)', re: /calc\(100vh\s*-\s*2em\)/ },
  { name: 'z-index', re: /z-index/i },
  { name: '::before', re: /::before/i },
  { name: '::after', re: /::after/i },
];

export const SYNTAX_TARGETS = [
  { dir: 'tools', ext: '.mjs' },
  { dir: 'lib', ext: '.js' },
  { dir: 'public/native', ext: '.mjs' },
  { dir: 'public', ext: '.js' },
];

export const SYNTAX_FILES = ['server.js', 'check.js'];

const TRACKED_FORBIDDEN_RULES = [
  { label: 'archive', re: /\.(?:tre|toc)$/i },
  { label: 'key/cert', re: /\.(?:pem|key|pfx|p12|jks|keystore)$/i },
  { label: 'env', re: /(?:^|\/)\.env(?:\.(?!example$|sample$|template$).+)?$/i },
  { label: 'ssh-key', re: /(?:^|\/)(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:$|\.(?!pub$).+)/i },
  {
    label: 'secret/local-config',
    re: /(?:^|\/)(?:game-folders\.json|[^/]+-library\.json|server-address\.json|credentials\.json|secrets\.json|\.netrc|\.npmrc)$/i,
  },
];

function gitRun(repoRoot, args) {
  return spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    env: CPU_ENV,
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15_000,
  });
}

function getPushUrls(repoRoot, remoteName) {
  const res = gitRun(repoRoot, ['remote', 'get-url', '--push', '--all', '--', remoteName]);
  if (res.status !== 0 || res.error || res.signal || !res.stdout) return null;
  return res.stdout.replace(/\n$/, '').split('\n');
}

export function checkNodeVersion(versionString = process.versions.node) {
  const raw = safeText(versionString).replace(/^v/, '');
  const match = /^(\d+)/.exec(raw);
  const major = match ? Number(match[1]) : NaN;
  const ok = Number.isInteger(major) && major >= MIN_NODE_MAJOR;
  return {
    ok,
    version: raw,
    major: Number.isInteger(major) ? major : null,
    minMajor: MIN_NODE_MAJOR,
    detail: ok ? `v${raw} (>= ${MIN_NODE_MAJOR})` : `v${raw || 'unknown'} (expected >= ${MIN_NODE_MAJOR})`,
  };
}

function checkExtraPushDestinations(repoRoot) {
  const list = gitRun(repoRoot, ['remote']);
  if (list.status !== 0 || list.error || list.signal) return 'unable to list git remotes';
  const names = list.stdout ? list.stdout.replace(/\n$/, '').split('\n').filter(Boolean) : [];
  const allowed = new Set();
  if (names.includes('origin')) allowed.add('origin');
  if (names.includes('fork')) allowed.add('fork');
  for (const name of names) {
    if (name === 'origin' || name === 'fork') continue;
    const urls = getPushUrls(repoRoot, name);
    if (!urls || urls.length !== 1 || (urls[0] !== 'no_push' && !FORK_PUSH_RE.test(urls[0]))) {
      return 'unapproved remote push destination configured';
    }
    allowed.add(name);
  }
  const checkConfiguredRef = key => {
    const res = gitRun(repoRoot, ['config', '--get-all', '-z', '--', key]);
    if (res.status === 1 && !res.error && !res.signal) return null;
    if (res.status !== 0 || res.error || res.signal) return `unable to verify ${key}`;
    for (const value of res.stdout.replace(/\0$/, '').split('\0')) {
      if (!allowed.has(value)) return `${key} points to an unapproved remote`;
    }
    return null;
  };
  const pushDefaultIssue = checkConfiguredRef('remote.pushDefault');
  if (pushDefaultIssue) return pushDefaultIssue;
  const branchRes = gitRun(repoRoot, ['branch', '--show-current']);
  if (branchRes.status !== 0 || branchRes.error || branchRes.signal) {
    return 'unable to determine current branch';
  }
  const branch = branchRes.stdout.trim();
  if (branch) {
    const branchPushIssue = checkConfiguredRef(`branch.${branch}.pushRemote`);
    if (branchPushIssue) return branchPushIssue;
    const branchRemoteIssue = checkConfiguredRef(`branch.${branch}.remote`);
    if (branchRemoteIssue) return branchRemoteIssue;
  }
  const gate = runGateRemotes(repoRoot);
  if (!gate.ok && gate.targets.some(t => t === 'other' || t === 'invalid')) {
    return 'git url rewrite or remote config targets an unapproved destination';
  }
  const commonRes = gitRun(repoRoot, ['rev-parse', '--git-common-dir']);
  if (commonRes.status !== 0 || commonRes.error || commonRes.signal || !commonRes.stdout.trim()) {
    return 'unable to resolve git common dir';
  }
  const commonDir = resolve(repoRoot, commonRes.stdout.trim());
  for (const legacyDir of ['remotes', 'branches']) {
    const legacyPath = join(commonDir, legacyDir);
    try {
      const st = lstatSync(legacyPath);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return `legacy .git/${legacyDir} must be a regular directory`;
      }
      if (readdirSync(legacyPath).length > 0) {
        return `legacy .git/${legacyDir} entries are not permitted`;
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') return `unable to inspect legacy .git/${legacyDir}`;
    }
  }
  return null;
}

export function checkOriginRemote(repoRoot) {
  const urls = getPushUrls(repoRoot, 'origin');
  if (!urls) {
    // A clone created with -o fork has no upstream to disable. Treat it as
    // such only when every effective push target is approved.
    const list = gitRun(repoRoot, ['remote']);
    const names = list.status === 0 && !list.error && !list.signal && list.stdout
      ? list.stdout.replace(/\n$/, '').split('\n')
      : [];
    if (list.status === 0 && !list.error && !list.signal && !names.includes('origin') &&
        checkForkRemote(repoRoot).ok && runGateRemotes(repoRoot).ok && !checkExtraPushDestinations(repoRoot))
      return { ok: true, state: 'absent', detail: 'absent (fork checkout)' };
    return { ok: false, state: 'missing', detail: 'origin remote not configured' };
  }
  if (urls.length !== 1) return { ok: false, state: 'multiple', detail: `origin has ${urls.length} push URLs (expected no_push)` };
  const ok = urls[0] === 'no_push';
  if (!ok) {
    return {
      ok: false,
      state: 'other',
      detail: 'origin push URL is not locked to no_push',
    };
  }
  const extraIssue = checkExtraPushDestinations(repoRoot);
  if (extraIssue) {
    return {
      ok: false,
      state: 'other',
      detail: `origin is no_push, but ${extraIssue}`,
    };
  }
  return {
    ok: true,
    state: 'no_push',
    detail: 'no_push',
  };
}

export function checkForkRemote(repoRoot) {
  const urls = getPushUrls(repoRoot, 'fork');
  if (!urls) return { ok: false, state: 'missing', detail: 'fork remote not configured' };
  if (urls.length !== 1) return { ok: false, state: 'multiple', detail: `fork has ${urls.length} push URLs (expected 1)` };
  const ok = FORK_PUSH_RE.test(urls[0]);
  return {
    ok,
    state: ok ? 'fork' : 'other',
    detail: ok ? 'test fixture' : 'fork push URL does not match the test fixture',
  };
}

function stripOwnComments(source) {
  const len = source.length;
  let out = '';
  let i = 0;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r' && source[i] !== '\u2028' && source[i] !== '\u2029') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        const sc = source[i];
        out += (sc === '\n' || sc === '\r' || sc === '\u2028' || sc === '\u2029') ? sc : ' ';
        i += 1;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const sc = source[i];
        out += sc;
        i += 1;
        if (sc === '\\' && i < len) {
          out += source[i];
          i += 1;
          continue;
        }
        if (sc === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractOwnMapBody(stripped) {
  const len = stripped.length;
  const closeAt = new Int32Array(len).fill(-1);
  const stack = [];
  for (let i = 0; i < len; i += 1) {
    const ch = stripped[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < len) {
        const c = stripped[i];
        if (c === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === quote) break;
        i += 1;
      }
      continue;
    }
    if (ch === '[') {
      stack.push(i);
    } else if (ch === ']' && stack.length > 0) {
      closeAt[stack.pop()] = i;
    }
  }
  const headerRe = /(?<![\w$.])(?:export\s+)?const\s+OWN\s*=\s*new\s+Map\s*\(\s*\[/g;
  const tailRe = /\s*\)\s*;/y;
  let headerMatch;
  while ((headerMatch = headerRe.exec(stripped)) !== null) {
    const openIdx = headerMatch.index + headerMatch[0].length - 1;
    const closeIdx = closeAt[openIdx];
    if (closeIdx === -1) continue;
    tailRe.lastIndex = closeIdx + 1;
    if (tailRe.test(stripped)) {
      return stripped.slice(openIdx + 1, closeIdx);
    }
  }
  return null;
}

export function parseOwnEntries(nativeAppSource) {
  const body = extractOwnMapBody(stripOwnComments(safeText(nativeAppSource)));
  if (body === null) return null;
  const entryRe = /\[\s*(['"])([^'"]+)\1\s*,\s*\[\s*(['"])([^'"]+)\3\s*,\s*(['"])[^'"]+\5\s*(?:,\s*)?\]\s*(?:,\s*)?\]/g;
  const entries = [];
  let m;
  while ((m = entryRe.exec(body)) !== null) {
    entries.push({ route: m[2], file: m[4] });
  }
  return entries.length ? entries : null;
}

function isSafeRelativeFile(rel) {
  return typeof rel === 'string' && rel.length > 0 && !rel.startsWith('/') && !rel.startsWith('\\') &&
    !rel.includes('\0') && !rel.split(/[\\/]/).includes('..');
}

export function hasUnsafeDirAncestor(repoRoot, relPath, { includeLeaf = false } = {}) {
  if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath) || relPath.includes('\0')) {
    return true;
  }
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes('..') || parts.includes('.')) return true;
  const limit = includeLeaf ? parts.length : parts.length - 1;
  let cursor = repoRoot;
  for (let i = 0; i < limit; i++) {
    cursor = join(cursor, parts[i]);
    let st;
    try {
      st = lstatSync(cursor);
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      return true;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return true;
  }
  return false;
}

export function checkOwnFiles(repoRoot) {
  const nativeAppPath = join(repoRoot, 'lib', 'native-app.js');
  if (hasUnsafeDirAncestor(repoRoot, 'lib/native-app.js')) {
    return { ok: false, count: 0, present: 0, missing: [], invalid: [], detail: 'missing lib/native-app.js' };
  }
  let source;
  let fd;
  let hasError = false;
  try {
    fd = openSync(nativeAppPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_DOCTOR_READ_BYTES) {
      return { ok: false, count: 0, present: 0, missing: [], invalid: [], detail: 'missing lib/native-app.js' };
    }
    source = readBoundedUtf8(fd);
  } catch {
    hasError = true;
    return { ok: false, count: 0, present: 0, missing: [], invalid: [], detail: 'missing lib/native-app.js' };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; } }
  }
  const entries = parseOwnEntries(source);
  if (!entries) {
    return { ok: false, count: 0, present: 0, missing: [], invalid: [], detail: 'could not parse OWN map in lib/native-app.js' };
  }
  const missing = [];
  const invalid = [];
  let present = 0;
  let publicBase = null;
  let publicUnsafeReason = null;
  try {
    const publicDir = join(repoRoot, 'public');
    const pubSt = lstatSync(publicDir);
    if (pubSt.isSymbolicLink() || !pubSt.isDirectory()) {
      publicUnsafeReason = pubSt.isSymbolicLink() ? 'symlink' : 'not a regular file';
    } else {
      publicBase = realpathSync.native(publicDir);
    }
  } catch {
    publicBase = null;
  }
  for (const { route, file } of entries) {
    if (!isSafeRelativeFile(file)) {
      invalid.push({ route, file, reason: 'unsafe path' });
      continue;
    }
    if (publicUnsafeReason) {
      invalid.push({ route, file, reason: publicUnsafeReason });
      continue;
    }
    if (!publicBase) {
      missing.push(file);
      continue;
    }
    try {
      const target = resolve(publicBase, file);
      const relTarget = relative(publicBase, target);
      if (!relTarget || relTarget === '..' || relTarget.startsWith('..' + sep) || isAbsolute(relTarget)) {
        invalid.push({ route, file, reason: 'unsafe path' });
        continue;
      }
      const parts = relTarget.split(sep);
      let cursor = publicBase;
      let symlinkParent = false;
      for (let i = 0; i < parts.length - 1; i++) {
        cursor = join(cursor, parts[i]);
        if (lstatSync(cursor).isSymbolicLink()) {
          symlinkParent = true;
          break;
        }
      }
      if (symlinkParent) {
        invalid.push({ route, file, reason: 'symlink' });
        continue;
      }
      const st = lstatSync(target);
      if (st.isSymbolicLink() || !st.isFile()) {
        invalid.push({ route, file, reason: st.isSymbolicLink() ? 'symlink' : 'not a regular file' });
        continue;
      }
      const real = realpathSync.native(target);
      const relReal = relative(publicBase, real);
      if (!relReal || relReal === '..' || relReal.startsWith('..' + sep) || isAbsolute(relReal) || !sameRealPath(target, real)) {
        invalid.push({ route, file, reason: 'symlink' });
        continue;
      }
      present++;
    } catch {
      missing.push(file);
    }
  }
  const ok = missing.length === 0 && invalid.length === 0;
  const problems = [];
  if (missing.length) problems.push(`missing: ${missing.join(', ')}`);
  if (invalid.length) problems.push(`invalid: ${invalid.map(i => `${i.file} (${i.reason})`).join(', ')}`);
  return {
    ok,
    count: entries.length,
    present,
    missing,
    invalid,
    detail: ok ? `${present}/${entries.length} present in public/` : `${present}/${entries.length} valid (${problems.join('; ')})`,
  };
}

function scanPatterns(text, patterns) {
  const hits = [];
  for (const { name, re } of patterns) {
    if (re.test(text)) hits.push(name);
  }
  return hits;
}

export function checkForbiddenTokens(repoRoot) {
  const targets = [
    { file: 'public/native/boot.mjs', patterns: FORBIDDEN_BOOT_PATTERNS },
    { file: 'public/native/native.css', patterns: FORBIDDEN_CSS_PATTERNS },
  ];
  const violations = [];
  const missing = [];
  for (const { file, patterns } of targets) {
    if (hasUnsafeDirAncestor(repoRoot, file)) {
      missing.push(file);
      continue;
    }
    let text;
    let fd;
    let hasError = false;
    try {
      fd = openSync(join(repoRoot, file), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > MAX_DOCTOR_READ_BYTES) {
        missing.push(file);
        continue;
      }
      text = readBoundedUtf8(fd);
    } catch {
      hasError = true;
      missing.push(file);
      continue;
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; } }
    }
    for (const token of scanPatterns(text, patterns)) {
      violations.push({ file, token });
    }
  }
  const ok = violations.length === 0 && missing.length === 0;
  const parts = [];
  if (missing.length) parts.push(`missing: ${missing.join(', ')}`);
  if (violations.length) parts.push(`hits: ${violations.map(v => `${v.file}:${v.token}`).join(', ')}`);
  return {
    ok,
    violations,
    missing,
    detail: ok ? '0 matches (boot.mjs, native.css)' : parts.join('; '),
  };
}

export function findTrackedViolations(trackedPaths) {
  const violations = [];
  for (const file of trackedPaths) {
    if (!file) continue;
    const normalized = file.replace(/\\/g, '/');
    for (const { label, re } of TRACKED_FORBIDDEN_RULES) {
      if (re.test(normalized)) {
        violations.push({ file: normalized, reason: label });
        break;
      }
    }
  }
  return violations;
}

export function checkTrackedSecretsAndTres(repoRoot) {
  const res = gitRun(repoRoot, ['ls-files', '-z']);
  if (res.status !== 0 || res.error || res.signal) {
    return { ok: false, trackedCount: 0, violations: [], detail: 'git ls-files failed' };
  }
  const tracked = (res.stdout || '').split('\0').filter(Boolean);
  const violations = findTrackedViolations(tracked);
  const ok = violations.length === 0;
  return {
    ok,
    trackedCount: tracked.length,
    violations,
    detail: ok
      ? `0 secrets/TREs (${tracked.length} tracked)`
      : `${violations.length} violation(s): ${violations.slice(0, 10).map(v => `${v.file} (${v.reason})`).join(', ')}`,
  };
}

function nodeSyntaxCheck(fullPath) {
  let resolvedPath;
  let realPath = null;
  try {
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink()) return Promise.resolve({ ok: false, error: 'symlink not permitted' });
    if (!st.isFile()) return Promise.resolve({ ok: false, error: 'not a regular file' });
    resolvedPath = resolve(fullPath);
    realPath = realpathSync.native(fullPath);
  } catch (err) {
    return Promise.resolve({ ok: false, error: redactSecrets(err?.code || err?.message || 'stat failed') });
  }
  const baseName = basename(fullPath);
  const pathVariants = [...new Set([realPath, resolvedPath, fullPath].filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  return new Promise(resolveCheck => {
    execFile(
      process.execPath,
      ['--check', fullPath],
      { encoding: 'utf8', env: CPU_ENV, timeout: 30000 },
      (err, _stdout, stderr) => {
        if (!err) {
          resolveCheck({ ok: true, error: null });
          return;
        }
        let scrubbed = safeText(stderr || err?.message || 'syntax error')
          .split(/\r?\n/)
          .map(s => s.trim())
          .find(Boolean) || 'syntax error';
        for (const variant of pathVariants) {
          scrubbed = scrubbed.split(variant).join(baseName);
        }
        const firstLine = redactSecrets(scrubbed);
        resolveCheck({ ok: false, error: firstLine });
      },
    );
  });
}

function collectSyntaxFiles(absDir, relDir, ext, out, failures) {
  let entries;
  try {
    entries = readdirSync(absDir, { withFileTypes: true });
  } catch (err) {
    return err?.code || 'read error';
  }
  for (const entry of entries) {
    const nextRel = `${relDir}/${entry.name}`;
    const nextAbs = join(absDir, entry.name);
    if (entry.isSymbolicLink()) {
      if (entry.name.endsWith(ext)) {
        failures.push({ file: nextRel, error: 'symlink not permitted' });
        continue;
      }
      try {
        if (statSync(nextAbs).isDirectory()) {
          failures.push({ file: nextRel, error: 'symlinked directory not permitted' });
        }
      } catch (err) {
        if (err?.code === 'ELOOP') {
          failures.push({ file: nextRel, error: 'symlink loop not permitted' });
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      const subErr = collectSyntaxFiles(nextAbs, nextRel, ext, out, failures);
      if (subErr) {
        failures.push({ file: nextRel, error: `unable to read directory (${redactSecrets(subErr)})` });
      }
    } else if (entry.isFile()) {
      if (entry.name.endsWith(ext)) {
        out.push(nextRel);
      }
    } else if (entry.name.endsWith(ext)) {
      failures.push({ file: nextRel, error: 'not a regular file' });
    }
  }
  return null;
}

export async function checkSyntax(
  repoRoot,
  { targets = SYNTAX_TARGETS, rootFiles, concurrency = 8 } = {},
) {
  const hasExplicitRootFiles = rootFiles !== undefined;
  const effectiveRootFiles = hasExplicitRootFiles
    ? rootFiles
    : (targets === SYNTAX_TARGETS ? SYNTAX_FILES : []);

  const files = [];
  const seenFiles = new Set();
  const missingDirs = [];
  const failures = [];
  const checkedRootFiles = [];

  for (const { dir, ext } of targets) {
    if (hasUnsafeDirAncestor(repoRoot, dir, { includeLeaf: true })) {
      failures.push({ file: dir, error: 'symlink or unsafe directory' });
      continue;
    }
    const absDir = join(repoRoot, dir);
    const matched = [];
    const readErr = collectSyntaxFiles(absDir, dir, ext, matched, failures);
    if (readErr) {
      if (readErr === 'ENOENT') {
        missingDirs.push(dir);
      } else {
        failures.push({ file: dir, error: `unable to read directory (${redactSecrets(readErr)})` });
      }
      continue;
    }
    matched.sort();
    for (const rel of matched) {
      if (!seenFiles.has(rel)) {
        seenFiles.add(rel);
        files.push(rel);
      }
    }
  }

  for (const rel of effectiveRootFiles) {
    if (hasUnsafeDirAncestor(repoRoot, rel)) {
      failures.push({ file: rel, error: 'unsafe path' });
      continue;
    }
    let st;
    try {
      st = lstatSync(join(repoRoot, rel));
    } catch (err) {
      if (err?.code === 'ENOENT' && !hasExplicitRootFiles) continue;
      failures.push({ file: rel, error: redactSecrets(err?.code || 'missing file') });
      continue;
    }
    if (st.isSymbolicLink()) {
      failures.push({ file: rel, error: 'symlink not permitted' });
      continue;
    }
    if (!st.isFile()) {
      failures.push({ file: rel, error: 'not a regular file' });
      continue;
    }
    if (!seenFiles.has(rel)) {
      seenFiles.add(rel);
      files.push(rel);
      checkedRootFiles.push(rel);
    }
  }

  let cursor = 0;
  const safeConcurrency = Number.isFinite(concurrency) ? Math.trunc(concurrency) : 8;
  const workerCount = Math.max(1, Math.min(safeConcurrency, files.length || 1));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < files.length) {
        const idx = cursor++;
        const rel = files[idx];
        const result = await nodeSyntaxCheck(join(repoRoot, rel));
        if (!result.ok) failures.push({ file: rel, error: result.error });
      }
    }),
  );

  failures.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.error < b.error ? -1 : a.error > b.error ? 1 : 0));
  const uniqueFailures = [];
  const seenFailureFiles = new Set();
  for (const f of failures) {
    if (!seenFailureFiles.has(f.file)) {
      seenFailureFiles.add(f.file);
      uniqueFailures.push(f);
    }
  }

  const failedFileSet = new Set(uniqueFailures.map(f => f.file));
  const passed = files.filter(f => !failedFileSet.has(f)).length;
  const ok = missingDirs.length === 0 && uniqueFailures.length === 0 && files.length > 0;
  const parts = [];
  if (missingDirs.length) parts.push(`missing dirs: ${missingDirs.join(', ')}`);
  if (files.length === 0) parts.push('no files checked');
  if (uniqueFailures.length) parts.push(`failed: ${uniqueFailures.map(f => f.file).join(', ')}`);
  const targetLabels = [
    ...targets.map(t => `${t.dir}/*${t.ext}`),
    ...checkedRootFiles,
  ];
  return {
    ok,
    checked: files.length,
    passed,
    failed: uniqueFailures.length,
    missingDirs,
    failures: uniqueFailures,
    detail: ok
      ? `${passed}/${files.length} OK (${targetLabels.join(', ')})`
      : `${passed}/${files.length} OK (${parts.join('; ')})`,
  };
}

export async function runDoctor(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const t0 = Date.now();
  // The standalone publishing checks do not apply to a nested package.
  const prefix = gitRun(repoRoot, ['rev-parse', '--show-prefix']);
  const nested = prefix.status === 0 && !prefix.error && !prefix.signal && Boolean(prefix.stdout.trim());
  const checks = {
    node: checkNodeVersion(options.nodeVersion),
    ...(!nested && { origin: checkOriginRemote(repoRoot), fork: checkForkRemote(repoRoot) }),
    ownFiles: checkOwnFiles(repoRoot),
    forbiddenTokens: checkForbiddenTokens(repoRoot),
    trackedFiles: checkTrackedSecretsAndTres(repoRoot),
    syntax: await checkSyntax(repoRoot, options.syntax),
  };
  const entries = Object.entries(checks);
  const passCount = entries.filter(([, c]) => c.ok).length;
  const ok = passCount === entries.length;
  return {
    ok,
    durationMs: Date.now() - t0,
    passCount,
    totalCount: entries.length,
    checks,
  };
}

function parseArgs(argv) {
  const out = { json: false, root: DEFAULT_REPO_ROOT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') {
      out.json = true;
    } else if (a === '--root') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--') || val.includes('\0')) throw Error('Missing value for --root');
      out.root = resolve(val);
      i++;
    } else {
      throw Error(`Unknown argument: ${redactSecrets(a)}`);
    }
  }
  return out;
}

function formatReport(report) {
  const lines = [
    `flywheel:doctor: ${report.ok ? 'PASS' : 'FAIL'} (${report.passCount}/${report.totalCount} checks, ${report.durationMs}ms)`,
  ];
  for (const [name, check] of Object.entries(report.checks)) {
    lines.push(`  [${check.ok ? 'PASS' : 'FAIL'}] ${name}: ${check.detail}`);
  }
  return lines.join('\n') + '\n';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = await runDoctor(args.root);
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatReport(report));
  }
  process.exit(report.ok ? 0 : 1);
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return sameRealPath(realpathSync.native(resolve(process.argv[1])), realpathSync.native(selfPath));
  } catch {
    return resolve(process.argv[1]) === selfPath;
  }
})();
if (isMain) {
  main().catch(err => {
    console.error('flywheel:doctor error:', redactSecrets(err?.message || err));
    process.exit(1);
  });
}
