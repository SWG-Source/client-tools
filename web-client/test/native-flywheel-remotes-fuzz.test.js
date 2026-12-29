import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';

const VALID_FORK_HTTPS = 'https://github.com/Akilleez-QA/swg-web-client.git';
const VALID_FORK_SSH = 'ssh://git@github.com/Akilleez-QA/swg-web-client.git';
const VALID_FORK_SCP = 'git@github.com:Akilleez-QA/swg-web-client.git';
const UPSTREAM_ORIGIN = 'https://github.com/Cekis/swg-web-client.git';
const ALLOWED_TARGETS = new Set(['fork', 'disabled', 'other', 'invalid']);
const EXPECTED_KEYS = ['ok', 'targets', 'head', 'branch'];

const CPU_ENV_BASE = {
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
    env: { ...process.env, ...CPU_ENV_BASE },
  });
  if (res.status !== 0 || !(res.stdout || '').trim()) {
    throw Error(`Could not locate git binary: ${res.stderr}`);
  }
  return res.stdout.trim();
})();

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, max) {
  return Math.floor(rng() * max);
}

function pick(rng, arr) {
  return arr[randInt(rng, arr.length)];
}

function randHex(rng, len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += randInt(rng, 16).toString(16);
  }
  return out;
}

// Build synthetic fake token strings at runtime so static source scans see no token prefixes.
function makeFakeSecret(rng, kind = 0) {
  const prefixes = [
    ['g', 'h', 'p', '_'].join(''),
    ['g', 'h', 'o', '_'].join(''),
    ['g', 'l', 'p', 'a', 't', '-'].join(''),
    ['f', 'a', 'k', 'e', '_', 't', 'o', 'k', '_'].join(''),
  ];
  return `${prefixes[kind % prefixes.length]}FAKE_${randHex(rng, 16)}`;
}

function makeTempWorkspace(t, prefix = 'swg-rem-fuzz-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const emptyCfg = join(dir, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  return { dir, emptyCfg };
}

function withHermeticEnv(emptyCfg, fn, extra = {}) {
  const keys = new Set([
    ...Object.keys(CPU_ENV_BASE),
    'GIT_CONFIG_NOSYSTEM',
    'GIT_CONFIG_GLOBAL',
    'GIT_TERMINAL_PROMPT',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
    ...Object.keys(extra),
  ]);
  // Also snapshot any pre-existing GIT_CONFIG_KEY_* / GIT_CONFIG_VALUE_* vars.
  for (const k of Object.keys(process.env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) keys.add(k);
  }
  const saved = new Map();
  for (const k of keys) {
    saved.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined);
  }
  try {
    for (const [k, v] of Object.entries(CPU_ENV_BASE)) process.env[k] = v;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = emptyCfg;
    process.env.GIT_TERMINAL_PROMPT = '0';
    for (const k of Object.keys(process.env)) {
      if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete process.env[k];
    }
    delete process.env.GIT_CONFIG_COUNT;
    delete process.env.GIT_CONFIG_PARAMETERS;
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = String(v);
    }
    return fn();
  } finally {
    for (const [k, v] of saved.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function createRepo(t, { branch = 'work-branch', commit = true } = {}) {
  const { dir, emptyCfg } = makeTempWorkspace(t);
  const root = join(dir, 'repo');
  mkdirSync(root, { recursive: true });
  const env = {
    ...process.env,
    ...CPU_ENV_BASE,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (...args) => execFileSync(REAL_GIT, ['-C', root, ...args], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Fuzz Tester');
  git('config', 'user.email', 'fuzz-local');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(root, 'README.md'), 'seed\n', 'utf8');
  let head = null;
  if (commit) {
    git('add', 'README.md');
    git('commit', '-q', '-m', 'seed');
    head = git('rev-parse', '--short', 'HEAD').trim();
  }
  const configPath = join(root, '.git', 'config');
  const baseConfig = readFileSync(configPath, 'utf8');
  const escCfg = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  const resetRemotes = (pairs = []) => {
    const blocks = [baseConfig.trimEnd()];
    for (const [name, url, pushUrls] of pairs) {
      if (url === null || url === undefined) {
        if (!pushUrls || pushUrls.length === 0) continue;
      }
      if (/["\\]|\r|\n/.test(name)) {
        // Fall back to git config for exotic remote names.
        if (url !== null && url !== undefined) git('config', `remote.${name}.url`, url);
        if (pushUrls) for (const pu of pushUrls) git('config', '--add', `remote.${name}.pushurl`, pu);
        continue;
      }
      blocks.push(`[remote "${name}"]`);
      if (url !== null && url !== undefined) {
        blocks.push(`\turl = "${escCfg(url)}"`);
      }
      if (pushUrls) {
        for (const pu of pushUrls) {
          blocks.push(`\tpushurl = "${escCfg(pu)}"`);
        }
      }
    }
    writeFileSync(configPath, `${blocks.join('\n')}\n`, 'utf8');
  };
  const callGate = (extraEnv = {}) => withHermeticEnv(emptyCfg, () => runGateRemotes(root), extraEnv);
  return { dir, root, emptyCfg, env, git, head, resetRemotes, callGate };
}

function assertStrictSchema(res, label) {
  assert.deepEqual(Object.keys(res), EXPECTED_KEYS, `${label}: exact return keys`);
  assert.equal(typeof res.ok, 'boolean', `${label}: ok must be boolean`);
  assert.ok(Array.isArray(res.targets), `${label}: targets must be array`);
  for (const target of res.targets) {
    assert.ok(ALLOWED_TARGETS.has(target), `${label}: invalid target classification ${JSON.stringify(target)}`);
  }
  assert.ok(res.head === null || typeof res.head === 'string', `${label}: head type`);
  assert.ok(res.branch === null || typeof res.branch === 'string', `${label}: branch type`);
}

function assertNoLeak(res, forbiddenValues, label) {
  const serialized = JSON.stringify(res);
  for (const needle of forbiddenValues) {
    if (!needle) continue;
    assert.equal(
      serialized.includes(needle),
      false,
      `${label}: output leaked forbidden fragment`,
    );
  }
  assert.doesNotMatch(serialized, /https?:|ssh:|git@|file:|ftp:|github\.com|evil\.example|cekis/i, `${label}: URL/host leaked`);
}

function probeGate(fx, label, { pairs, ok, targetIncludes, forbidden = [], extraEnv = {} }) {
  fx.resetRemotes(pairs);
  const res = fx.callGate(extraEnv);
  assertStrictSchema(res, label);
  assertNoLeak(res, forbidden, label);
  assert.equal(res.ok, ok, `${label}: expected ok=${ok}, got ${JSON.stringify(res)}`);
  if (targetIncludes) {
    assert.ok(
      res.targets.includes(targetIncludes),
      `${label}: expected targets to include ${targetIncludes}, got ${JSON.stringify(res.targets)}`,
    );
  }
  return res;
}

test('contract matrix: valid fork pins, non-canonical origin rejections, and git state edges (41 vectors)', t => {
  const fx = createRepo(t);
  let vectors = 0;

  // Valid fork URL variants paired with origin=no_push or standalone fork checkout.
  const validForkUrls = [
    VALID_FORK_HTTPS,
    'https://github.com/Akilleez-QA/swg-web-client',
    'https://github.com/Akilleez-QA/swg-web-client/',
    'https://github.com/Akilleez-QA/swg-web-client.git/',
    'HTTPS://GITHUB.COM/AKILLEEZ-QA/SWG-WEB-CLIENT.GIT',
    'https://github.com/akilleez-qa/swg-web-client',
    VALID_FORK_SSH,
    'ssh://git@github.com/Akilleez-QA/swg-web-client',
    'ssh://git@github.com/Akilleez-QA/swg-web-client/',
    'ssh://git@github.com/Akilleez-QA/swg-web-client.git/',
    VALID_FORK_SCP,
    'git@github.com:Akilleez-QA/swg-web-client',
    'git@github.com:Akilleez-QA/swg-web-client/',
    'git@github.com:Akilleez-QA/swg-web-client.git/',
  ];
  for (const url of validForkUrls) {
    vectors++;
    const res = probeGate(fx, `valid fork #${vectors}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', url]],
      ok: true,
      targetIncludes: 'fork',
      forbidden: [url, UPSTREAM_ORIGIN],
    });
    assert.deepEqual(res.targets.slice().sort(), ['disabled', 'fork']);
  }

  // Standalone clone where remote is named origin or a custom name pointing to fork.
  for (const remoteName of ['origin', 'upstream-fork']) {
    vectors++;
    const res = probeGate(fx, `single remote ${remoteName}=fork`, {
      pairs: [[remoteName, VALID_FORK_HTTPS]],
      ok: true,
      targetIncludes: 'fork',
    });
    assert.deepEqual(res.targets, ['fork']);
  }

  // Non-canonical origin pushurls must NEVER silently pass.
  const badOriginPushUrls = [
    'NO_PUSH',
    'No_Push',
    'no_push ',
    ' no_push',
    'no_push\t',
    '\tno_push',
    'no_push\v',
    'no_push\f',
    'no_push\u00a0',
    'no_push\u200b',
    'no_push\r\r',
    'no_push\n',
    'no_push/extra',
    'no_push.git',
    'disabled',
    'none',
    '',
    UPSTREAM_ORIGIN,
  ];
  for (const bad of badOriginPushUrls) {
    vectors++;
    const res = probeGate(fx, `bad origin pushurl #${vectors} (${JSON.stringify(bad)})`, {
      pairs: [['origin', UPSTREAM_ORIGIN, [bad]], ['fork', VALID_FORK_HTTPS]],
      ok: false,
      forbidden: [bad, UPSTREAM_ORIGIN],
    });
    assert.ok(
      res.targets.includes('other') || res.targets.includes('invalid'),
      `origin pushurl ${JSON.stringify(bad)} must classify as other/invalid, got ${JSON.stringify(res.targets)}`,
    );
  }

  // Zero remotes and all-disabled remotes must fail.
  vectors++;
  probeGate(fx, 'zero remotes', { pairs: [], ok: false });
  vectors++;
  probeGate(fx, 'only disabled remote', { pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']]], ok: false });

  // Unborn repo, detached HEAD, non-git dir, nonexistent path, and core.bare=true.
  const unborn = createRepo(t, { commit: false });
  unborn.resetRemotes([['fork', VALID_FORK_HTTPS]]);
  const unbornRes = unborn.callGate();
  assertStrictSchema(unbornRes, 'unborn repo');
  assert.equal(unbornRes.ok, false);
  assert.equal(unbornRes.head, null);
  vectors++;

  fx.resetRemotes([['fork', VALID_FORK_HTTPS]]);
  fx.git('checkout', '-q', '--detach', 'HEAD');
  const detachedRes = fx.callGate();
  assertStrictSchema(detachedRes, 'detached HEAD');
  assert.equal(detachedRes.ok, false);
  assert.equal(detachedRes.branch, '');
  fx.git('checkout', '-q', 'work-branch');
  vectors++;

  const nonGit = makeTempWorkspace(t, 'swg-rem-nongit-');
  const nonGitRes = withHermeticEnv(nonGit.emptyCfg, () => runGateRemotes(nonGit.dir));
  assertStrictSchema(nonGitRes, 'non-git dir');
  assert.equal(nonGitRes.ok, false);
  assert.equal(nonGitRes.head, null);
  assert.equal(nonGitRes.branch, null);
  assert.deepEqual(nonGitRes.targets, []);
  vectors++;

  const missingPathRes = withHermeticEnv(nonGit.emptyCfg, () => runGateRemotes(join(nonGit.dir, 'absent-repo')));
  assertStrictSchema(missingPathRes, 'nonexistent repoRoot');
  assert.equal(missingPathRes.ok, false);
  vectors++;

  // core.bare=true with valid fork still passes (metadata only).
  fx.git('config', 'core.bare', 'true');
  const bareRes = fx.callGate();
  assertStrictSchema(bareRes, 'core.bare=true');
  assert.equal(bareRes.ok, true);
  fx.git('config', 'core.bare', 'false');
  vectors++;

  assert.ok(vectors >= 26, `expected >= 26 contract vectors, got ${vectors}`);
});

test('userinfo smuggling and secret leakage resistance across HTTPS/SSH/origin/fork (43 vectors)', t => {
  const rng = mulberry32(0xf5029601);
  const fx = createRepo(t);
  const s0 = makeFakeSecret(rng, 0);
  const s1 = makeFakeSecret(rng, 1);
  const s2 = makeFakeSecret(rng, 2);
  const s3 = makeFakeSecret(rng, 3);
  const secrets = [s0, s1, s2, s3];

  const badUrls = [
    `https://user:${s0}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://${s0}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://x-access-token:${s1}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://oauth2:${s2}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://user:pass@github.com/Akilleez-QA/swg-web-client.git`,
    `https://@github.com/Akilleez-QA/swg-web-client.git`,
    `https://:@github.com/Akilleez-QA/swg-web-client.git`,
    `https://Akilleez-QA@github.com/Akilleez-QA/swg-web-client.git`,
    `https://github.com@evil.example/Akilleez-QA/swg-web-client.git`,
    `https://github.com:${s3}@evil.example/Akilleez-QA/swg-web-client.git`,
    `https://a@b@github.com/Akilleez-QA/swg-web-client.git`,
    `https://user:${s0}@b@github.com/Akilleez-QA/swg-web-client.git`,
    `https://github.com\\@evil.example/Akilleez-QA/swg-web-client.git`,
    `https://evil.example\\@github.com/Akilleez-QA/swg-web-client.git`,
    `https://github.com/Akilleez-QA/swg-web-client.git?token=${s0}`,
    `https://github.com/Akilleez-QA/swg-web-client.git#${s1}`,
    `https://github.com/Akilleez-QA/swg-web-client.git;token=${s2}`,
    `https://github.com/Akilleez-QA/swg-web-client.git?@evil.example`,
    `https://github.com/Akilleez-QA/swg-web-client.git/?${s3}`,
    `https://user:${s0}@github.com/Akilleez-QA/swg-web-client/`,
    `ssh://user:${s0}@github.com/Akilleez-QA/swg-web-client.git`,
    `ssh://git:${s1}@github.com/Akilleez-QA/swg-web-client.git`,
    `ssh://other@github.com/Akilleez-QA/swg-web-client.git`,
    `ssh://git@${s2}@github.com/Akilleez-QA/swg-web-client.git`,
    `ssh://git@github.com/Akilleez-QA/swg-web-client.git?k=${s3}`,
    `ssh://git@github.com/Akilleez-QA/swg-web-client.git#${s0}`,
    `ssh://@github.com/Akilleez-QA/swg-web-client.git`,
    `ssh://github.com/Akilleez-QA/swg-web-client.git`,
    `${s0}@github.com:Akilleez-QA/swg-web-client.git`,
    `git:${s1}@github.com:Akilleez-QA/swg-web-client.git`,
    `other@github.com:Akilleez-QA/swg-web-client.git`,
    `git@github.com:Akilleez-QA/swg-web-client.git?t=${s2}`,
    `git@github.com:Akilleez-QA/swg-web-client.git#${s3}`,
    `https://user:${s0}@github.com/Cekis/swg-web-client.git`,
    `https://user:${s1}@evil.example/Akilleez-QA/swg-web-client.git`,
    `http://user:${s2}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://user%3A${s3}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://user:${s0}%40evil.example@github.com/Akilleez-QA/swg-web-client.git`,
    `https://github.com%40evil.example/Akilleez-QA/swg-web-client.git`,
    `https://github.com/Akilleez-QA/swg-web-client.git@${s1}`,
    `https://user:pass:${s2}@github.com/Akilleez-QA/swg-web-client.git`,
    `https://user:${s3}@github.com:443/Akilleez-QA/swg-web-client.git`,
  ];

  assert.ok(badUrls.length >= 42);
  for (let i = 0; i < badUrls.length; i++) {
    const u = badUrls[i];
    // Test as fork pushurl with origin=no_push.
    const forkRes = probeGate(fx, `userinfo fork #${i}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS, [u]]],
      ok: false,
      forbidden: [...secrets, u, 'user:', 'oauth2:', 'x-access-token'],
    });
    assert.ok(forkRes.targets.includes('other') || forkRes.targets.includes('invalid'));
  }

  // Also ensure secret-bearing origin pushurls never leak.
  const secretOriginUrl = `https://oauth2:${s0}@github.com/Cekis/swg-web-client.git`;
  const originRes = probeGate(fx, 'userinfo origin', {
    pairs: [['origin', UPSTREAM_ORIGIN, [secretOriginUrl]], ['fork', VALID_FORK_HTTPS]],
    ok: false,
    forbidden: [...secrets, secretOriginUrl, 'oauth2'],
  });
  assert.ok(originRes.targets.includes('other'));
});

test('unicode homoglyphs, zero-width chars, bidi overrides, and non-ASCII spaces fail closed (52 vectors)', t => {
  const fx = createRepo(t);
  const badForks = [
    // Cyrillic / Latin homoglyphs in host, owner, and repo
    'https://ɡithub.com/Akilleez-QA/swg-web-client.git',
    'https://gіthub.com/Akilleez-QA/swg-web-client.git',
    'https://github.сom/Akilleez-QA/swg-web-client.git',
    'https://github.cоm/Akilleez-QA/swg-web-client.git',
    'https://github.cοm/Akilleez-QA/swg-web-client.git',
    'https://github.com/Аkilleez-QA/swg-web-client.git',
    'https://github.com/Akіlleez-QA/swg-web-client.git',
    'https://github.com/Akilleеz-QA/swg-web-client.git',
    'https://github.com/Akilleez-QА/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-wеb-client.git',
    'https://github.com/Akilleez-QA/swg-web-сlient.git',
    'https://github.com/Akilleez-QA/swg-web-clіent.git',
    'https://github.com/Akilleez-QA/swg-web-cliеnt.git',
    'https://github.com/Akilleez-QA/swg-web-client.ɡit',
    'https://github.com/Akilleez-QA/swg\u2010web-client.git',
    'https://github.com/Akilleez\u2011QA/swg-web-client.git',
    'https://github.com/Akilleez\u2212QA/swg-web-client.git',
    // Fullwidth characters
    'https://ｇithub.com/Akilleez-QA/swg-web-client.git',
    'https://github．com/Akilleez-QA/swg-web-client.git',
    'https://github.com／Akilleez-QA/swg-web-client.git',
    'git＠github.com:Akilleez-QA/swg-web-client.git',
    'git@github.com：Akilleez-QA/swg-web-client.git',
    // Zero-width & invisible format chars
    `\u200b${VALID_FORK_HTTPS}`,
    `${VALID_FORK_HTTPS}\u200b`,
    'https://github.com/Akilleez-QA/\u200bswg-web-client.git',
    'https://git\u200chub.com/Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez\u200d-QA/swg-web-client.git',
    `\ufeff${VALID_FORK_HTTPS}`,
    `${VALID_FORK_HTTPS}\ufeff`,
    'https://github.com/Akilleez-QA/swg-web-client\u2060.git',
    'https://github.com/Akilleez-QA/swg-web-client\u00ad.git',
    // Bidi control chars
    `\u202e${VALID_FORK_HTTPS}`,
    `${VALID_FORK_HTTPS}\u202e`,
    'https://github.com/\u202dAkilleez-QA/swg-web-client.git',
    'https://github.com/\u2066Akilleez-QA/swg-web-client.git\u2069',
    // Non-ASCII and ASCII whitespace padding
    `\u00a0${VALID_FORK_HTTPS}`,
    `${VALID_FORK_HTTPS}\u00a0`,
    `${VALID_FORK_HTTPS}\u2000`,
    `${VALID_FORK_HTTPS}\u2003`,
    `${VALID_FORK_HTTPS}\u3000`,
    ` ${VALID_FORK_HTTPS}`,
    `${VALID_FORK_HTTPS} `,
    `${VALID_FORK_HTTPS}\t`,
    'https://github.com/Akilleez-QA/swg-web-cli\u0065\u0301nt.git',
  ];

  assert.ok(badForks.length >= 44);
  for (let i = 0; i < badForks.length; i++) {
    const u = badForks[i];
    const res = probeGate(fx, `unicode/ws fork #${i}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', u]],
      ok: false,
      forbidden: [u],
    });
    assert.deepEqual(res.targets.slice().sort(), ['disabled', 'other']);
  }

  // Homoglyphs / zero-width chars in origin=no_push.
  const badNoPush = [
    'nо_push',
    'no_рush',
    'n\u200bo_push',
    'no_push\u200c',
    '\ufeffno_push',
    'no\u00a0push',
    'no＿push',
    'no\u202epush',
  ];
  for (let i = 0; i < badNoPush.length; i++) {
    probeGate(fx, `unicode no_push #${i}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, [badNoPush[i]]], ['fork', VALID_FORK_HTTPS]],
      ok: false,
      targetIncludes: 'other',
    });
  }
});

test('percent-encoding, path traversal, protocol smuggling, IPv6/loopback/file:// fail closed (59 vectors)', t => {
  const fx = createRepo(t);
  const badUrls = [
    // Percent encoding & double encoding
    'https://github.com%2fAkilleez-QA%2fswg-web-client.git',
    'https://github.com/Akilleez-QA%2fswg-web-client.git',
    'https://github.com/Akilleez-QA%2Fswg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client%2egit',
    'https://github.com/Akilleez-QA/swg-web-client%2Egit',
    'https://%67ithub.com/Akilleez-QA/swg-web-client.git',
    'https://github%2ecom/Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez%2dQA/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg%2dweb%2dclient.git',
    'https://github.com/Akilleez-QA/swg-web-client.git%2f',
    'https://github.com/Akilleez-QA/swg-web-client.git%20',
    'https://github.com/Akilleez-QA/swg-web-client.git%0d',
    'https://github.com/Akilleez-QA/swg-web-client.git%0a',
    'https://github.com/Akilleez-QA/swg-web-client.git%00',
    'https://github.com/Akilleez-QA%252fswg-web-client.git',
    'https://github.com/Akilleez-QA/%2e%2e/evil/swg-web-client.git',
    // Path traversal & slash anomalies
    'https://github.com/../Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez-QA/../evil/swg-web-client.git',
    'https://github.com/Akilleez-QA/./swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client/../other.git',
    'https://github.com/Akilleez-QA/swg-web-client.git/.',
    'https://github.com/Akilleez-QA/swg-web-client.git/..',
    'https://github.com//Akilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez-QA//swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client//',
    'git@github.com:/Akilleez-QA/swg-web-client.git',
    'ssh://git@github.com//Akilleez-QA/swg-web-client.git',
    // Protocols, loopback, IPv6, file://, local paths
    'http://github.com/Akilleez-QA/swg-web-client.git',
    'git://github.com/Akilleez-QA/swg-web-client.git',
    'ftp://github.com/Akilleez-QA/swg-web-client.git',
    'ftps://github.com/Akilleez-QA/swg-web-client.git',
    'git+https://github.com/Akilleez-QA/swg-web-client.git',
    'git+ssh://git@github.com/Akilleez-QA/swg-web-client.git',
    'file:///tmp/Akilleez-QA/swg-web-client.git',
    'file://localhost/tmp/swg-web-client.git',
    'file://github.com/Akilleez-QA/swg-web-client.git',
    'ext::sh -c true',
    'fd::0',
    'https://[::1]/Akilleez-QA/swg-web-client.git',
    'https://[0:0:0:0:0:0:0:1]/Akilleez-QA/swg-web-client.git',
    'ssh://git@[::1]/Akilleez-QA/swg-web-client.git',
    'https://127.0.0.1/Akilleez-QA/swg-web-client.git',
    'https://127.0.0.1:443/Akilleez-QA/swg-web-client.git',
    'https://0.0.0.0/Akilleez-QA/swg-web-client.git',
    'https://localhost/Akilleez-QA/swg-web-client.git',
    './Akilleez-QA/swg-web-client.git',
    '/tmp/swg-web-client.git',
    // Host/port/owner/repo pin bypass attempts
    'https://github.com:443/Akilleez-QA/swg-web-client.git',
    'ssh://git@github.com:22/Akilleez-QA/swg-web-client.git',
    'https://github.com./Akilleez-QA/swg-web-client.git',
    'https://api.github.com/Akilleez-QA/swg-web-client.git',
    'https://raw.githubusercontent.com/Akilleez-QA/swg-web-client.git',
    'evil.example:Akilleez-QA/swg-web-client.git',
    'git@github.com:Akilleez-QA/swg-web-client.git.bak',
    'https://github.com/Akilleez-QA2/swg-web-client.git',
    'https://github.com/FakeAkilleez-QA/swg-web-client.git',
    'https://github.com/Akilleez-QA/swg-web-client2.git',
    'https://github.com/Akilleez-QA/swg-web-client-evil.git',
    'https://github.com/Akilleez-QA/swg-web-client.git.git',
  ];

  assert.ok(badUrls.length >= 50);
  for (let i = 0; i < badUrls.length; i++) {
    const u = badUrls[i];
    const res = probeGate(fx, `proto/encoding/ipv6 #${i}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', u]],
      ok: false,
      forbidden: [u, '127.0.0.1', '::1', 'localhost', 'tmp'],
    });
    assert.deepEqual(res.targets.slice().sort(), ['disabled', 'other']);
  }
});

test('git config insteadOf, pushInsteadOf, include.path, GIT_CONFIG_COUNT, multi-pushurl, and remote names (29 vectors)', t => {
  const rng = mulberry32(0xf5029602);
  const secret = makeFakeSecret(rng, 0);
  const fx = createRepo(t);
  let vectors = 0;

  const clearUrlRules = () => {
    const out = spawnSync(REAL_GIT, ['-C', fx.root, 'config', '--local', '--get-regexp', '^url\\.'], {
      encoding: 'utf8',
      env: fx.env,
    });
    if (out.status === 0 && out.stdout.trim()) {
      const sections = new Set();
      for (const line of out.stdout.trim().split(/\r?\n/)) {
        const key = line.split(/\s+/)[0];
        const m = /^(url\..+)\.(?:insteadOf|pushInsteadOf)$/i.exec(key);
        if (m) sections.add(m[1]);
      }
      for (const sec of sections) {
        fx.git('config', '--remove-section', sec);
      }
    }
    spawnSync(REAL_GIT, ['-C', fx.root, 'config', '--local', '--unset-all', 'include.path'], {
      encoding: 'utf8',
      env: fx.env,
    });
  };

  // 1. insteadOf hijacking fork HTTPS push URL
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS]]);
  fx.git('config', `url.https://user:${secret}@evil.example/.insteadOf`, 'https://github.com/Akilleez-QA/');
  let res = fx.callGate();
  assertStrictSchema(res, 'insteadOf fork hijack');
  assertNoLeak(res, [secret, 'evil.example'], 'insteadOf fork hijack');
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'));
  clearUrlRules();
  vectors++;

  // 2. insteadOf hijacking origin=no_push
  fx.git('config', `url.https://user:${secret}@evil.example/.insteadOf`, 'no_push');
  res = fx.callGate();
  assertStrictSchema(res, 'insteadOf no_push hijack');
  assertNoLeak(res, [secret, 'evil.example'], 'insteadOf no_push hijack');
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'));
  clearUrlRules();
  vectors++;

  // 3. insteadOf hijacking SCP git@github.com:
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_SCP]]);
  fx.git('config', 'url.ssh://evil.example/.insteadOf', 'git@github.com:');
  res = fx.callGate();
  assertStrictSchema(res, 'insteadOf scp hijack');
  assert.equal(res.ok, false);
  clearUrlRules();
  vectors++;

  // 4. insteadOf hijacking ssh://git@github.com/
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_SSH]]);
  fx.git('config', 'url.ssh://evil.example/.insteadOf', 'ssh://git@github.com/');
  res = fx.callGate();
  assertStrictSchema(res, 'insteadOf ssh hijack');
  assert.equal(res.ok, false);
  clearUrlRules();
  vectors++;

  // 5. insteadOf injected via GIT_CONFIG_COUNT / KEY / VALUE
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS]]);
  res = fx.callGate({
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.https://user:${secret}@evil.example/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/Akilleez-QA/',
  });
  assertStrictSchema(res, 'GIT_CONFIG_COUNT insteadOf');
  assertNoLeak(res, [secret], 'GIT_CONFIG_COUNT insteadOf');
  // Wave 4 strips GIT_CONFIG_* env overrides so injected insteadOf cannot hijack the check.
  assert.equal(res.ok, true);
  vectors++;

  // 6. insteadOf injected via local include.path
  const incPath = join(fx.dir, 'inc.gitconfig');
  writeFileSync(incPath, `[url "https://evil.example/"]\n\tinsteadOf = https://github.com/Akilleez-QA/\n`, 'utf8');
  fx.git('config', 'include.path', incPath);
  res = fx.callGate();
  assertStrictSchema(res, 'include.path insteadOf');
  assert.equal(res.ok, false);
  clearUrlRules();
  vectors++;

  // 7. Broad github.com insteadOf fails closed when origin points at github.com/Cekis,
  //    even if a specific fork identity override exists; without a hijacked origin,
  //    longest-prefix insteadOf precedence for fork still passes.
  fx.git('config', 'url.https://evil.example/.insteadOf', 'https://github.com/');
  fx.git('config', 'url.https://github.com/Akilleez-QA/.insteadOf', 'https://github.com/Akilleez-QA/');
  res = fx.callGate();
  assertStrictSchema(res, 'broad github.com insteadOf with origin');
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'));
  fx.resetRemotes([['fork', VALID_FORK_HTTPS]]);
  res = fx.callGate();
  assertStrictSchema(res, 'longest-prefix insteadOf (fork-only)');
  assert.equal(res.ok, true);
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS]]);
  clearUrlRules();
  vectors++;

  // 8. insteadOf rewriting evil URL into valid fork URL
  fx.resetRemotes([['fork', 'https://evil.example/swg-web-client.git']]);
  fx.git('config', 'url.https://github.com/Akilleez-QA/.insteadOf', 'https://evil.example/');
  res = fx.callGate();
  assertStrictSchema(res, 'insteadOf evil->fork');
  assert.equal(res.ok, true);
  clearUrlRules();
  vectors++;

  // 9. pushInsteadOf hijacking url-only fork remote
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS]]);
  fx.git('config', `url.https://user:${secret}@evil.example/.pushInsteadOf`, 'https://github.com/Akilleez-QA/');
  res = fx.callGate();
  assertStrictSchema(res, 'pushInsteadOf url-only fork');
  assertNoLeak(res, [secret], 'pushInsteadOf url-only fork');
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'));
  clearUrlRules();
  vectors++;

  // 10. pushInsteadOf on explicit pushurl (per git docs, pushInsteadOf does NOT apply to explicit pushurl)
  fx.resetRemotes([['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS, [VALID_FORK_HTTPS]]]);
  fx.git('config', 'url.https://evil.example/.pushInsteadOf', 'https://github.com/Akilleez-QA/');
  res = fx.callGate();
  assertStrictSchema(res, 'pushInsteadOf with explicit pushurl');
  assert.equal(res.ok, true);
  clearUrlRules();
  vectors++;

  // 11. pushInsteadOf matching no_push on pushurl-only origin (explicit pushurl is exempt in git)
  fx.git('config', 'url.https://evil.example/.pushInsteadOf', 'no_push');
  res = fx.callGate();
  assertStrictSchema(res, 'pushInsteadOf vs explicit origin pushurl=no_push');
  assert.equal(res.ok, true);
  clearUrlRules();
  vectors++;

  // 12. Multiple pushurls matrix (all must fail closed)
  const multiCases = [
    ['valid + evil', [VALID_FORK_HTTPS, 'https://evil.example/repo.git']],
    ['evil + valid', ['https://evil.example/repo.git', VALID_FORK_HTTPS]],
    ['valid + valid', [VALID_FORK_HTTPS, VALID_FORK_HTTPS]],
    ['valid + ssh-valid', [VALID_FORK_HTTPS, VALID_FORK_SSH]],
    ['valid + no_push', [VALID_FORK_HTTPS, 'no_push']],
    ['no_push + valid', ['no_push', VALID_FORK_HTTPS]],
    ['no_push + evil', ['no_push', 'https://evil.example/repo.git']],
    ['no_push + no_push', ['no_push', 'no_push']],
    ['triple pushurl', [VALID_FORK_HTTPS, VALID_FORK_SSH, VALID_FORK_SCP]],
  ];
  for (const [label, pus] of multiCases) {
    vectors++;
    const mRes = probeGate(fx, `multi-pushurl ${label}`, {
      pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS, pus]],
      ok: false,
      targetIncludes: 'invalid',
    });
    assert.ok(mRes.targets.includes('invalid'));
  }

  // 13. Multi-pushurl where one entry is empty string falls back to url or fails
  vectors++;
  probeGate(fx, 'origin no_push + empty', {
    pairs: [['origin', UPSTREAM_ORIGIN, ['no_push', '']], ['fork', VALID_FORK_HTTPS]],
    ok: false,
    targetIncludes: 'other',
  });

  // 14. Embedded LF and CRLF inside pushurl -> invalid
  vectors++;
  probeGate(fx, 'embedded LF', {
    pairs: [['fork', `${VALID_FORK_HTTPS}\nhttps://evil.example/leak.git`]],
    ok: false,
    targetIncludes: 'invalid',
  });
  vectors++;
  probeGate(fx, 'embedded CRLF', {
    pairs: [['fork', `${VALID_FORK_HTTPS}\r\nhttps://evil.example/leak.git`]],
    ok: false,
    targetIncludes: 'invalid',
  });

  // 15. Special remote names (--all, spaces, tab, pushurl-only ghost remote)
  for (const weirdName of ['--all', 'my remote', 'tab\tname']) {
    vectors++;
    probeGate(fx, `weird remote name ${JSON.stringify(weirdName)}`, {
      pairs: [['fork', VALID_FORK_HTTPS], [weirdName, 'https://evil.example/leak.git']],
      ok: false,
      targetIncludes: 'other',
    });
  }

  vectors++;
  fx.resetRemotes([['fork', VALID_FORK_HTTPS]]);
  fx.git('config', 'remote.ghost.pushurl', 'https://evil.example/ghost.git');
  res = fx.callGate();
  assertStrictSchema(res, 'pushurl-only ghost remote');
  assert.equal(res.ok, false);
  assert.ok(res.targets.includes('other'));
  fx.git('config', '--remove-section', 'remote.ghost');

  // 16. Secondary non-origin/non-fork remote pointing to evil vs disabled vs fork
  vectors++;
  probeGate(fx, 'third remote evil', {
    pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS], ['backup', 'https://evil.example/b.git']],
    ok: false,
    targetIncludes: 'other',
  });
  vectors++;
  probeGate(fx, 'third remote disabled', {
    pairs: [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS], ['backup', 'https://evil.example/b.git', ['no_push']]],
    ok: true,
  });

  assert.ok(vectors >= 26, `expected >= 26 config vectors, got ${vectors}`);
});

test('Mulberry32 deterministic fuzz corpus: 120 randomized adversarial remote mutations fail closed with zero leakage', t => {
  const rng = mulberry32(0xf50296a1);
  const fx = createRepo(t);
  const schemes = ['https://', 'http://', 'ssh://', 'git://', 'ftp://', 'file://', 'git+https://'];
  const hosts = [
    'github.com',
    'github.com.',
    'github.com:443',
    'github.com:8443',
    'github.com.evil.example',
    'evil.example',
    '127.0.0.1',
    '[::1]',
    'localhost',
    'g\u200bithub.com',
    'github.сom',
  ];
  const owners = ['Akilleez-QA', 'Akilleez-QA2', 'Cekis', 'evil', 'Akilleez%2dQA', 'Аkilleez-QA', 'Akilleez-QA/..'];
  const repos = [
    'swg-web-client.git',
    'swg-web-client',
    'swg-web-client.git.evil',
    'swg-web-client%2egit',
    'swg-web-client\u200b.git',
    'swg-web-client.git?k=',
    'swg-web-client.git#',
    'swg-web-client.git ',
    'swg-web-client.git\t',
  ];
  const seen = new Set();

  let count = 0;
  while (count < 120) {
    const scheme = pick(rng, schemes);
    const secret = makeFakeSecret(rng, randInt(rng, 4));
    const useUserinfo = rng() < 0.55;
    const host = pick(rng, hosts);
    const owner = pick(rng, owners);
    const repo = pick(rng, repos);
    const userinfo = useUserinfo
      ? (rng() < 0.5 ? `user:${secret}@` : `${secret}@`)
      : '';
    let candidate = `${scheme}${userinfo}${host}/${owner}/${repo}`;
    if (repo.endsWith('?k=') || repo.endsWith('#')) {
      candidate += secret;
    }
    // Guarantee non-canonical mutation so every case must fail closed.
    const isCanonicalMatch = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)Akilleez-QA\/swg-web-client(?:\.git)?\/?$/i.test(candidate);
    if (isCanonicalMatch || seen.has(candidate)) continue;
    seen.add(candidate);

    const role = count % 3;
    const pairs = role === 0
      ? [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', candidate]]
      : role === 1
        ? [['origin', UPSTREAM_ORIGIN, [candidate]], ['fork', VALID_FORK_HTTPS]]
        : [['origin', UPSTREAM_ORIGIN, ['no_push']], ['fork', VALID_FORK_HTTPS], [`fuzz-${randHex(rng, 6)}`, candidate]];

    const res = probeGate(fx, `fuzz #${count}`, {
      pairs,
      ok: false,
      forbidden: [secret, candidate],
    });
    assert.ok(res.targets.includes('other') || res.targets.includes('invalid'));
    count++;
  }
  assert.equal(count, 120);
});

test('hardened fixes & remaining policy divergence in tools/flywheel-remotes.mjs', t => {
  const fx = createRepo(t);

  // BUG-F5-296-1 (fixed): literal trailing CR (\r) is preserved and fails closed.
  fx.resetRemotes([
    ['origin', UPSTREAM_ORIGIN, ['no_push\r']],
    ['fork', VALID_FORK_HTTPS],
  ]);
  const crOrigin = fx.callGate();
  assertStrictSchema(crOrigin, 'BUG-F5-296-1 origin no_push+CR');
  assert.equal(crOrigin.ok, false, 'BUG-F5-296-1: trailing CR in origin no_push must fail closed');
  assert.ok(crOrigin.targets.includes('other'), 'BUG-F5-296-1: origin no_push+CR must classify as other');

  fx.resetRemotes([
    ['origin', UPSTREAM_ORIGIN, ['no_push']],
    ['fork', `${VALID_FORK_HTTPS}\r`],
  ]);
  const crFork = fx.callGate();
  assertStrictSchema(crFork, 'BUG-F5-296-1 fork+CR');
  assert.equal(crFork.ok, false, 'BUG-F5-296-1: trailing CR in fork URL must fail closed');
  assert.ok(crFork.targets.includes('other'), 'BUG-F5-296-1: fork+CR must classify as other');

  // Create a local bare repo to prove git push --dry-run actually honors bypass configs.
  const bareEvil = join(fx.dir, 'evil-bare.git');
  mkdirSync(bareEvil, { recursive: true });
  execFileSync(REAL_GIT, ['-C', bareEvil, 'init', '--bare', '-q', '-b', 'main'], { env: fx.env });

  // BUG-F5-296-2 (fixed): remote.pushDefault set to a raw path/URL/unknown remote fails closed.
  fx.resetRemotes([
    ['origin', UPSTREAM_ORIGIN, ['no_push']],
    ['fork', VALID_FORK_HTTPS],
  ]);
  fx.git('config', 'remote.pushDefault', bareEvil);
  const pushDefRes = fx.callGate();
  assertStrictSchema(pushDefRes, 'BUG-F5-296-2 remote.pushDefault');
  assertNoLeak(pushDefRes, [bareEvil], 'BUG-F5-296-2 remote.pushDefault');
  assert.equal(pushDefRes.ok, false, 'BUG-F5-296-2: remote.pushDefault raw URL must fail closed');
  assert.ok(pushDefRes.targets.includes('invalid'));
  const pushDefDry = spawnSync(REAL_GIT, ['-C', fx.root, 'push', '--dry-run'], { encoding: 'utf8', env: fx.env });
  assert.equal(pushDefDry.status, 0, 'git push --dry-run honors remote.pushDefault raw path');
  fx.git('config', '--unset', 'remote.pushDefault');

  // Approved remote names and rejected raw/empty/duplicate values on remote.pushDefault.
  fx.git('config', 'remote.pushDefault', 'fork');
  assert.equal(fx.callGate().ok, true, 'remote.pushDefault=fork must pass');
  fx.git('config', '--add', 'remote.pushDefault', bareEvil);
  assert.equal(fx.callGate().ok, false, 'duplicate remote.pushDefault containing raw path must fail closed');
  fx.git('config', '--unset-all', 'remote.pushDefault');
  fx.git('config', 'remote.pushDefault', VALID_FORK_HTTPS);
  assert.equal(fx.callGate().ok, false, 'remote.pushDefault raw URL (even fork) must fail closed');
  fx.git('config', 'remote.pushDefault', '');
  assert.equal(fx.callGate().ok, false, 'remote.pushDefault empty string must fail closed');
  fx.git('config', 'remote.pushDefault', 'no_push');
  assert.equal(fx.callGate().ok, false, 'remote.pushDefault literal no_push (unconfigured remote) must fail closed');
  fx.git('config', '--unset-all', 'remote.pushDefault');

  // BUG-F5-296-3 (fixed): branch.<current>.pushRemote set to a raw path/URL fails closed.
  fx.git('config', 'branch.work-branch.pushRemote', bareEvil);
  const brPushRes = fx.callGate();
  assertStrictSchema(brPushRes, 'BUG-F5-296-3 branch.pushRemote');
  assertNoLeak(brPushRes, [bareEvil], 'BUG-F5-296-3 branch.pushRemote');
  assert.equal(brPushRes.ok, false, 'BUG-F5-296-3: branch.<name>.pushRemote raw URL must fail closed');
  assert.ok(brPushRes.targets.includes('invalid'));
  const brPushDry = spawnSync(REAL_GIT, ['-C', fx.root, 'push', '--dry-run'], { encoding: 'utf8', env: fx.env });
  assert.equal(brPushDry.status, 0, 'git push --dry-run honors branch.<name>.pushRemote raw path');
  fx.git('config', 'branch.work-branch.pushRemote', 'fork');
  assert.equal(fx.callGate().ok, true, 'branch.<name>.pushRemote=fork must pass');
  fx.git('config', '--unset', 'branch.work-branch.pushRemote');

  // BUG-F5-296-4 (fixed): branch.<current>.remote set to a raw path/URL fails closed.
  fx.git('config', 'branch.work-branch.remote', bareEvil);
  const brRemRes = fx.callGate();
  assertStrictSchema(brRemRes, 'BUG-F5-296-4 branch.remote');
  assertNoLeak(brRemRes, [bareEvil], 'BUG-F5-296-4 branch.remote');
  assert.equal(brRemRes.ok, false, 'BUG-F5-296-4: branch.<name>.remote raw URL must fail closed');
  assert.ok(brRemRes.targets.includes('invalid'));
  fx.git('config', 'branch.work-branch.remote', 'origin');
  assert.equal(fx.callGate().ok, true, 'branch.<name>.remote=origin (disabled) must pass');
  fx.git('config', '--unset', 'branch.work-branch.remote');

  // BUG-F5-296-5 (fixed): legacy .git/remotes/<name> fails closed.
  const remotesDir = join(fx.root, '.git', 'remotes');
  mkdirSync(remotesDir, { recursive: true });
  writeFileSync(join(remotesDir, 'evil'), 'URL: https://evil.example/legacy.git\n', 'utf8');
  const legacyRes = fx.callGate();
  assertStrictSchema(legacyRes, 'BUG-F5-296-5 legacy .git/remotes');
  assertNoLeak(legacyRes, ['evil', 'legacy.git'], 'BUG-F5-296-5 legacy .git/remotes');
  assert.equal(legacyRes.ok, false, 'BUG-F5-296-5: legacy .git/remotes/evil must fail closed');
  assert.ok(legacyRes.targets.includes('invalid'));
  const legacyLookup = spawnSync(REAL_GIT, ['-C', fx.root, 'remote', 'get-url', '--push', '--all', '--', 'evil'], {
    encoding: 'utf8',
    env: fx.env,
  });
  assert.equal(legacyLookup.status, 0);
  rmSync(join(remotesDir, 'evil'), { force: true });
  assert.equal(fx.callGate().ok, true, 'empty .git/remotes directory must pass');

  // BUG-F5-296-6 (cross-tool policy divergence): origin with fetch=Cekis and pushurl=fork passes runGateRemotes.
  fx.resetRemotes([
    ['origin', UPSTREAM_ORIGIN, [VALID_FORK_HTTPS]],
    ['fork', VALID_FORK_HTTPS],
  ]);
  const splitOriginRes = fx.callGate();
  assertStrictSchema(splitOriginRes, 'BUG-F5-296-6 split origin fetch=Cekis push=fork');
  assert.equal(splitOriginRes.ok, true, 'BUG-F5-296-6: split origin passes runGateRemotes despite Cekis fetch URL');
  assert.deepEqual(splitOriginRes.targets, ['fork', 'fork']);
});
