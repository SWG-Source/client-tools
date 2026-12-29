import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Inspect all effective push targets, including secondary pushurls. A normal
// clone of the fork is valid whether its remote is called origin or fork.
// Only return classifications. Remote URLs may contain local or private data.
const destination = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)Akilleez-QA\/swg-web-client(?:\.git)?\/?$/i;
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
const MAX_GIT_BUFFER = 16 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15_000;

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

function decodeSafe(s) {
  let out = String(s ?? '');
  for (let i = 0; i < 16; i++) {
    const next = out.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === out) break;
    out = next;
  }
  return out;
}

const PROTECTED_ORIGIN_RE = /github\.com\.?(?::\d*)?(?:\/+|:)cekis(?:\/|$|[?#])/i;
const BROAD_OR_SPECIFIC_URL_PREFIX_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|[a-z][a-z0-9+.-]*(?::\/?)?$|[^@:/]+@[^:/]+(?::|$))/i;
const VALID_FORK_BASE_RE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)akilleez-qa(?:\/|$)/i;

function matchesProtectedOrigin(raw) {
  const text = String(raw ?? '').trim();
  return Boolean(text) && (PROTECTED_ORIGIN_RE.test(text) || PROTECTED_ORIGIN_RE.test(decodeSafe(text)));
}

function stripTrailingSlashes(s) {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return end === s.length ? s : s.slice(0, end);
}

function isProtectedUrlRewrite(base, value, protectedUrls) {
  const b = String(base ?? '').trim();
  const v = String(value ?? '').trim();
  if (matchesProtectedOrigin(b) || matchesProtectedOrigin(v)) return true;
  const rawBase = decodeSafe(b).trim().toLowerCase();
  const rawVal = decodeSafe(v).trim().toLowerCase();
  const normBase = stripTrailingSlashes(rawBase);
  const normVal = stripTrailingSlashes(rawVal);
  for (const targetUrl of protectedUrls) {
    const normTarget = stripTrailingSlashes(decodeSafe(String(targetUrl ?? '').trim()).trim()).toLowerCase();
    if (!normTarget || normTarget === 'no_push') continue;
    if (normBase && (normTarget.startsWith(normBase) || normBase.startsWith(normTarget))) {
      if (BROAD_OR_SPECIFIC_URL_PREFIX_RE.test(rawBase) || normBase === normTarget) return true;
    }
    if (normVal && (normTarget.startsWith(normVal) || normVal.startsWith(normTarget))) {
      if (BROAD_OR_SPECIFIC_URL_PREFIX_RE.test(rawVal) || normVal === normTarget) return true;
    }
  }
  return false;
}

function isAkilleezBase(base) {
  const decoded = decodeSafe(String(base ?? '').trim()).trim().toLowerCase();
  return VALID_FORK_BASE_RE.test(decoded);
}

function hasUnsafeForkRewrite(rules, forkTargets) {
  for (const { url: rawTarget, checkPushInsteadOf } of forkTargets) {
    const normTarget = stripTrailingSlashes(decodeSafe(String(rawTarget ?? '').trim()).trim()).toLowerCase();
    if (!normTarget || normTarget === 'no_push') continue;
    const kinds = checkPushInsteadOf ? ['insteadof', 'pushinsteadof'] : ['insteadof'];
    for (const kind of kinds) {
      let bestBadLen = -1;
      let bestGoodLen = -1;
      for (const rule of rules) {
        if (rule.kind !== kind) continue;
        const rawVal = decodeSafe(rule.value).trim().toLowerCase();
        const normVal = stripTrailingSlashes(rawVal);
        if (!normVal) continue;
        if (!normTarget.startsWith(normVal) && !normVal.startsWith(normTarget)) continue;
        if (!BROAD_OR_SPECIFIC_URL_PREFIX_RE.test(rawVal) && normVal !== normTarget) continue;
        if (isAkilleezBase(rule.base)) {
          if (normVal.length > bestGoodLen) bestGoodLen = normVal.length;
        } else {
          if (normVal.length > bestBadLen) bestBadLen = normVal.length;
        }
      }
      if (bestBadLen >= 0 && bestGoodLen <= bestBadLen) return true;
    }
  }
  return false;
}

function checkOriginUrlRewrites(repoRoot, remoteNames, targetsByName, env = cleanGitEnv()) {
  const protectedUrls = [];
  const forkTargets = [];
  for (const name of remoteNames) {
    const fetched = [];
    const pushFetched = [];
    for (const key of [`remote.${name}.url`, `remote.${name}.pushurl`]) {
      const res = spawnSync('git', ['-C', repoRoot, 'config', '--get-all', '-z', '--', key], {
        encoding: 'utf8',
        env,
        maxBuffer: MAX_GIT_BUFFER,
        timeout: GIT_TIMEOUT_MS,
      });
      if (res.status === 1 && !res.error && !res.signal) continue;
      if (res.status !== 0 || res.error || res.signal) {
        return { ok: false, state: 'invalid', reason: 'unable to verify remote URL config' };
      }
      for (const val of res.stdout.replace(/\0$/, '').split('\0')) {
        if (val && val !== 'no_push') {
          if (key.endsWith('.pushurl')) pushFetched.push(val);
          else fetched.push(val);
        }
      }
    }
    if (targetsByName.get(name) === 'fork') {
      const hasExplicitPushUrl = pushFetched.length > 0;
      for (const url of fetched) forkTargets.push({ url, checkPushInsteadOf: !hasExplicitPushUrl });
      for (const url of pushFetched) forkTargets.push({ url, checkPushInsteadOf: false });
    } else {
      protectedUrls.push(...fetched, ...pushFetched);
    }
  }
  const rewrites = spawnSync('git', ['-C', repoRoot, 'config', '--get-regexp', '-z', '^url\\..*\\.(push)?insteadof$'], {
    encoding: 'utf8',
    env,
    maxBuffer: MAX_GIT_BUFFER,
    timeout: GIT_TIMEOUT_MS,
  });
  if (rewrites.status === 1 && !rewrites.error && !rewrites.signal) {
    return { ok: true, state: 'ok', reason: null };
  }
  if (rewrites.status !== 0 || rewrites.error || rewrites.signal) {
    return { ok: false, state: 'invalid', reason: 'unable to verify git url rewrite rules' };
  }
  const parsedRules = [];
  const raw = rewrites.stdout ? rewrites.stdout.replace(/\0$/, '').split('\0') : [];
  for (const entry of raw) {
    if (!entry) continue;
    const nl = entry.indexOf('\n');
    const key = nl >= 0 ? entry.slice(0, nl) : entry;
    const value = nl >= 0 ? entry.slice(nl + 1) : '';
    const match = /^url\.(.+)\.(push)?insteadof$/i.exec(key);
    if (!match) {
      return { ok: false, state: 'invalid', reason: 'unable to parse git url rewrite rule' };
    }
    if (isProtectedUrlRewrite(match[1], value, protectedUrls)) {
      return { ok: false, state: 'other', reason: 'git url rewrite targets protected origin URL' };
    }
    parsedRules.push({ base: match[1].trim(), value: value.trim(), kind: match[2] ? 'pushinsteadof' : 'insteadof' });
  }
  if (hasUnsafeForkRewrite(parsedRules, forkTargets)) {
    return { ok: false, state: 'other', reason: 'git url rewrite targets fork URL' };
  }
  return { ok: true, state: 'ok', reason: null };
}

export function runGateRemotes(repoRoot) {
  if (typeof repoRoot !== 'string' || !repoRoot || repoRoot.includes('\0')) {
    return { ok: false, targets: ['invalid'], head: null, branch: null };
  }
  const env = cleanGitEnv();
  const git = (...args) => {
    const res = spawnSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      env,
      maxBuffer: MAX_GIT_BUFFER,
      timeout: GIT_TIMEOUT_MS,
    });
    return res.status === 0 && !res.error && !res.signal ? res.stdout.replace(/\n$/, '') : null;
  };
  const head = git('rev-parse', '--short', 'HEAD');
  const branch = git('branch', '--show-current');
  const gitCommonDir = git('rev-parse', '--git-common-dir');
  const names = git('remote')?.split('\n').filter(Boolean) ?? [];
  const targetsByName = new Map();
  const targets = names.map(name => {
    const urls = git('remote', 'get-url', '--push', '--all', '--', name)?.split('\n');
    let cls;
    if (!urls || urls.length !== 1) cls = 'invalid';
    else if (urls[0] === 'no_push') cls = 'disabled';
    else cls = destination.test(urls[0]) ? 'fork' : 'other';
    targetsByName.set(name, cls);
    return cls;
  });

  if (gitCommonDir !== null) {
    // Reject remote.pushDefault and current branch remote/pushRemote if any
    // configured value does not resolve to an approved configured remote.
    const checkConfiguredRef = key => {
      const res = spawnSync('git', ['-C', repoRoot, 'config', '--get-all', '-z', '--', key], {
        encoding: 'utf8',
        env,
        maxBuffer: MAX_GIT_BUFFER,
        timeout: GIT_TIMEOUT_MS,
      });
      if (res.status === 1 && !res.error && !res.signal) return;
      if (res.status !== 0 || res.error || res.signal) {
        targets.push('invalid');
        return;
      }
      for (const value of res.stdout.replace(/\0$/, '').split('\0')) {
        const cls = targetsByName.get(value) ?? 'invalid';
        if (cls !== 'fork' && cls !== 'disabled') targets.push(cls);
      }
    };
    checkConfiguredRef('remote.pushDefault');
    if (branch === null) {
      targets.push('invalid');
    } else if (branch) {
      checkConfiguredRef(`branch.${branch}.pushRemote`);
      checkConfiguredRef(`branch.${branch}.remote`);
    }

    const rewriteCheck = checkOriginUrlRewrites(repoRoot, names, targetsByName, env);
    if (!rewriteCheck.ok && !targets.some(t => t === 'other' || t === 'invalid')) {
      targets.push(rewriteCheck.state === 'other' ? 'other' : 'invalid');
    }

    // Reject legacy .git/remotes/* and .git/branches/* files and any symlink/non-directory replacement.
    if (!gitCommonDir) {
      targets.push('invalid');
    } else {
      const commonDir = resolve(repoRoot, gitCommonDir);
      for (const legacyDir of ['remotes', 'branches']) {
        const legacyPath = join(commonDir, legacyDir);
        try {
          const st = lstatSync(legacyPath);
          if (st.isSymbolicLink() || !st.isDirectory()) {
            targets.push('invalid');
            continue;
          }
          if (readdirSync(legacyPath).length > 0) {
            targets.push('invalid');
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') targets.push('invalid');
        }
      }
    }
  } else if (head !== null || branch !== null || names.length > 0) {
    targets.push('invalid');
  }

  return {
    ok: Boolean(head && branch && targets.includes('fork') && targets.every(t => t === 'fork' || t === 'disabled')),
    targets, head, branch,
  };
}
