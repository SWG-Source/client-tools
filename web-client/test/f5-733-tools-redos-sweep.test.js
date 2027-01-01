import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as flywheelRemotes from '../tools/flywheel-remotes.mjs';
import { formatMarkdownSummary } from '../tools/flywheel-summary.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLS_DIR = join(REPO_ROOT, 'tools');

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const AUDITED_TOOLS = [
  'flywheel-activity.mjs',
  'flywheel-doctor.mjs',
  'flywheel-eval.mjs',
  'flywheel-ship.mjs',
  'flywheel-summary.mjs',
  'native-bench.mjs',
  'native-diag.mjs',
  'native-modules-check.mjs',
  'native-render-graph-summary.mjs',
  'native-repo-summary.mjs',
];

const F5_723_TOOLS = [
  'generate-native-pins.mjs',
];

function extractRedactSecrets(fileName) {
  const src = readFileSync(join(TOOLS_DIR, fileName), 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of ['safeText', 'redactSecrets']) {
    const start = lines.findIndex((line) => line.startsWith(`function ${fnName}(`));
    if (start < 0) continue;
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i]) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
      }
      chunks.push(lines[i]);
      if (depth === 0 && i >= start) break;
    }
  }
  assert.ok(chunks.some((line) => line.startsWith('function redactSecrets(')), `${fileName} missing redactSecrets`);
  chunks.push('redactSecrets');
  return vm.runInNewContext(chunks.join('\n'), Object.create(null), { filename: fileName });
}

function runCli(relTool, args, timeout = 5000) {
  const res = spawnSync(process.execPath, [join(TOOLS_DIR, relTool), ...args], {
    cwd: REPO_ROOT,
    env: CPU_ENV,
    encoding: 'utf8',
    timeout,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    timedOut: res.error?.code === 'ETIMEDOUT',
  };
}

test('F5-733 every tools/*.mjs redactSecrets definition uses linear-time anchored patterns', () => {
  const allToolFiles = readdirSync(TOOLS_DIR)
    .filter((name) => name.endsWith('.mjs'))
    .sort();
  const withRedact = allToolFiles.filter((name) =>
    /^function redactSecrets\(/m.test(readFileSync(join(TOOLS_DIR, name), 'utf8')),
  );
  assert.deepEqual(
    withRedact,
    [...AUDITED_TOOLS, ...F5_723_TOOLS].sort(),
    'Unexpected set of tools/*.mjs files defining redactSecrets',
  );

  for (const fileName of withRedact) {
    const src = readFileSync(join(TOOLS_DIR, fileName), 'utf8');
    // Reject the three quadratic unanchored patterns removed by F5-723 / F5-733.
    assert.equal(
      src.includes('([a-z][a-z0-9+.-]*:\\/\\/)[^/\\s\'"`<>]*@'),
      false,
      `${fileName} still contains unanchored URL credential ReDoS regex`,
    );
    assert.equal(
      src.includes('([a-z][a-z0-9+.-]*:\\/\\/[^\\s\'"`<>?#]+)[?#][^\\s\'"`<>]*'),
      false,
      `${fileName} still contains unanchored URL query/fragment ReDoS regex`,
    );
    assert.equal(
      src.includes('([^\\s@:/\'"`<>]+:[^\\s@:/\'"`<>]+@)'),
      false,
      `${fileName} still contains unanchored user:pass@ ReDoS regex`,
    );
    assert.ok(
      src.includes('(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\\/\\/[^\\s\'"`<>]*)'),
      `${fileName} missing lookbehind-anchored URL redaction regex`,
    );
    assert.ok(
      src.includes('(?<![^\\s@:/\'"`<>])[^\\s@:/\'"`<>]+:[^\\s@:/\'"`<>]+@'),
      `${fileName} missing lookbehind-anchored bare user:pass@ regex`,
    );
  }
});

test('F5-733 all 10 audited tools redact 50k adversarial strings in under 15ms each', () => {
  const adversarial = [
    ['50k-alpha', 'a'.repeat(50000)],
    ['50k-alpha-tail', 'a'.repeat(49999) + 'b'],
    ['50k-https-repeat', 'https://'.repeat(6250)],
    ['50k-scheme-repeat', 'a://'.repeat(12500)],
    ['50k-alpha-sep', 'a'.repeat(49997) + '://'],
    ['50k-https-long-host', 'https://' + 'a'.repeat(49992)],
    ['50k-colon-repeat', 'a:b:'.repeat(12500)],
    ['50k-user-pass-at', 'user:pass@'.repeat(5000)],
    ['50k-multi-at-url', 'https://' + 'a@'.repeat(24995)],
    ['50k-auth-newlines', 'Authorization:' + '\n'.repeat(49986)],
    ['50k-auth-spaces', 'Authorization:' + ' '.repeat(49986)],
    ['50k-cookie-newlines', 'Cookie:' + '\n'.repeat(49993)],
    ['50k-apikey-newlines', 'X-Api-Key:' + '\n'.repeat(49990)],
    ['50k-token-assign', 'token='.repeat(8333)],
    ['50k-path-prefix', ", read '/".repeat(6250)],
    ['50k-unclosed-path', ", read '/" + 'a'.repeat(49990)],
    ['50k-mixed-urls', ('https://u:p@example.test/p?k=1 ').repeat(1666)],
  ];

  for (const fileName of AUDITED_TOOLS) {
    const redact = extractRedactSecrets(fileName);
    // Warm up JIT before timing.
    redact('https://alice:warmpw@example.test/path?token=warmtok');
    redact('a'.repeat(256));

    for (const [label, input] of adversarial) {
      const t0 = performance.now();
      const out = redact(input);
      const dt = performance.now() - t0;
      assert.equal(typeof out, 'string', `${fileName} ${label} returned non-string`);
      assert.ok(
        dt < 15,
        `${fileName} redactSecrets took ${dt.toFixed(2)} ms on ${label} (len=${input.length}), expected < 15 ms`,
      );
    }
  }
});

test('F5-733 all 10 audited tools preserve f5-640/f5-666/f5-688 redaction semantics and safe text', () => {
  for (const fileName of AUDITED_TOOLS) {
    const redact = extractRedactSecrets(fileName);

    // URL userinfo (single, multi-@, backslash authority delimiter) and query/fragment.
    assert.equal(
      redact('https://alice:s3cr3t@example.test/api?token=tok123#frag999'),
      'https://[REDACTED]@example.test/api[REDACTED]',
      `${fileName}: URL userinfo + query/fragment`,
    );
    const multiAt = redact('https://alice:p@ss99@example.test\\sub?api_key=k99');
    assert.doesNotMatch(multiAt, /alice|ss99|k99/, `${fileName}: multi-@ + backslash URL`);
    assert.equal(multiAt, 'https://[REDACTED]@example.test\\sub[REDACTED]');

    // Bare user:pass@.
    assert.equal(redact('bob:pw999@example.org'), '[REDACTED]@example.org', `${fileName}: bare user:pass@`);

    // Auth headers (with schemes, ApiKey, schemeless, Proxy-Authorization).
    assert.equal(redact('Authorization: Bearer tok987654'), 'Authorization: Bearer [REDACTED]');
    assert.equal(redact('Authorization: ApiKey api987654'), 'Authorization: ApiKey [REDACTED]');
    assert.equal(redact('Authorization: AWS4-HMAC-SHA256 Credential=cred9, Signature=sig9'), 'Authorization: [REDACTED]');
    assert.equal(redact('Proxy-Authorization: Basic b64secret'), 'Proxy-Authorization: Basic [REDACTED]');

    // Cookies & API key headers.
    assert.equal(redact('Cookie: session=abc123; sid=xyz'), 'Cookie: [REDACTED]');
    assert.equal(redact('Set-Cookie: sid=abc123; HttpOnly'), 'Set-Cookie: [REDACTED]');
    assert.equal(redact('X-Api-Key: xkey987'), 'X-Api-Key: [REDACTED]');
    assert.equal(redact('Api-Key: akey987'), 'Api-Key: [REDACTED]');

    // Extended query params & bare/CLI-flag assignments.
    const qp = redact('?api_key=qk1&client_secret=cs1&security_token=st1&jwt=jw1');
    assert.doesNotMatch(qp, /qk1|cs1|st1|jw1/);
    assert.equal(redact('--password=barePw999'), '--password=[REDACTED]');
    assert.equal(redact('token=bareTok999'), 'token=[REDACTED]');

    // file:// URL and OS quoted path redaction.
    assert.equal(redact('file:///var/private/secret.json'), 'file://[REDACTED]');
    assert.equal(redact("ENOENT: no such file or directory, open '/var/private/secret.json'"), "ENOENT: no such file or directory, open '[PATH]'");

    // Non-secret text remains intact.
    assert.equal(redact('https://example.test/api/status'), 'https://example.test/api/status');
    assert.equal(redact('git@example.org:org/repo.git'), 'git@example.org:org/repo.git');
    assert.equal(redact('plain diagnostic line'), 'plain diagnostic line');
    assert.equal(redact(null), '');
    assert.equal(redact(undefined), '');
  }
});

test('F5-733 CLI smoke checks stay fast on 50k adversarial inputs and check-release-artwork rejects NUL', async () => {
  const longAlpha = 'a'.repeat(50000);
  const longScheme = 'https://'.repeat(6250);
  for (const [tool, args, expectedStatus] of [
    ['native-diag.mjs', [`--${longAlpha}`], 2],
    ['native-diag.mjs', [`--${longScheme}`], 2],
    ['flywheel-eval.mjs', [`--${longAlpha}`], 1],
    ['flywheel-eval.mjs', ['--password=cliSecretValue999'], 1],
    ['native-artwork.mjs', ['status', '--app', `/${longAlpha}`, '--unknown', 'X-Api-Key: cliArtKey999'], 1],
    ['flywheel-summary.mjs', [`--${longAlpha}`], 1],
  ]) {
    const t0 = performance.now();
    const res = runCli(tool, args, 5000);
    const dt = performance.now() - t0;
    assert.equal(res.timedOut, false, `${tool} timed out`);
    assert.equal(res.status, expectedStatus, `${tool} unexpected exit status: ${res.stderr}`);
    assert.doesNotMatch(res.stderr, /cliSecretValue999|cliArtKey999/);
    assert.ok(dt < 1500, `${tool} CLI took ${dt.toFixed(1)} ms on adversarial input`);
  }

});

const VALID_FORK_HTTPS = 'https://git.invalid/Archive-Team/sample-project.git';

function extractFunctions(relPath, fnNames, globals = {}) {
  const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of fnNames) {
    const start = lines.findIndex(
      l => l.startsWith(`function ${fnName}(`) || l.startsWith(`async function ${fnName}(`),
    );
    assert.ok(start >= 0, `${relPath} missing ${fnName}`);
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i]) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
      }
      chunks.push(lines[i]);
      if (depth === 0 && i >= start) break;
    }
  }
  chunks.push(fnNames[fnNames.length - 1]);
  return vm.runInNewContext(chunks.join('\n'), Object.assign(Object.create(null), globals), { filename: relPath });
}

function makeGitRepo(t) {
  const base = mkdtempSync(join(tmpdir(), 'opt125-rem-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const emptyCfg = join(base, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  const env = {
    ...process.env,
    CUDA_VISIBLE_DEVICES: '',
    HIP_VISIBLE_DEVICES: '',
    LIBGL_ALWAYS_SOFTWARE: '1',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env, stdio: 'pipe' });
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env, stdio: 'pipe' });
  git('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=disabled', 'commit', '-q', '--allow-empty', '-m', 'seed');
  const check = () => {
    const prev = {
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT,
    };
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = emptyCfg;
    process.env.GIT_TERMINAL_PROMPT = '0';
    try {
      return flywheelRemotes.runGateRemotes(root);
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
  return { root, git, check };
}

test('OPT-125 flywheel-eval: stripAnsi C1 OSC/DCS/SOS/PM/APC linear time, css100vh linear check, and safe catch', async () => {
  const stripAnsi = extractFunctions('tools/flywheel-eval.mjs', ['safeText', 'stripAnsi']);
  assert.equal(
    stripAnsi('a\x1b]0;t\x07b\x9d2;t\x9cc\x1bPd\x1b\\d\x90d\x9ce\x1bXs\x1b\\f\x98s\x9cg\x1b^p\x1b\\h\x9ep\x9ci\x1b_a\x1b\\j\x9fa\x9ck\x9b31ml'),
    'abcdefghijkl',
  );
  for (const [label, input] of [
    ['50k-c1-osc', '\x9d'.repeat(50000)],
    ['50k-c1-dcs', '\x90'.repeat(50000)],
    ['50k-c1-sos', '\x98'.repeat(50000)],
    ['50k-c1-pm', '\x9e'.repeat(50000)],
    ['50k-c1-apc', '\x9f'.repeat(50000)],
  ]) {
    stripAnsi('warmup');
    const t0 = performance.now();
    stripAnsi(input);
    const dt = performance.now() - t0;
    assert.ok(dt < 15, `stripAnsi took ${dt.toFixed(2)}ms on ${label}`);
  }

  // Linear css100vh inside runGateNativeProbe (also verifies brace-counted VM extraction).
  const tmpDirs = [];
  const makeProbe = (cssBody) => extractFunctions('tools/flywheel-eval.mjs', ['runGateNativeProbe'], {
    mkdtempSync: (p) => { const d = mkdtempSync(p); tmpDirs.push(d); return d; },
    tmpdir, join, rmSync, mkdirSync, writeFileSync, Buffer,
    process: Object.assign(new EventEmitter(), { exit: () => {} }),
    sha256: (b) => createHash('sha256').update(b).digest('hex'),
    looseRootSizes: new Map([['a.cfg', 1], ['b.cfg', 1], ['c.cfg', 1], ['d.cfg', 1]]),
    validateLoose: () => {},
    gateway: () => {
      const s = new EventEmitter();
      s.listen = (_p, _h, cb) => cb();
      s.address = () => ({ port: 12345 });
      s.close = (cb) => cb();
      s.closeAllConnections = () => {};
      return s;
    },
    httpGet: async (_p, path) => path === '/native/native.css'
      ? { status: 200, headers: {}, body: Buffer.from(cssBody) }
      : { status: 500, headers: {}, body: Buffer.alloc(0) },
  });
  try {
    const t0 = performance.now();
    const advRes = await makeProbe('#stage{'.repeat(8000))();
    const dt = performance.now() - t0;
    assert.equal(advRes.checks.css100vh, false);
    assert.ok(dt < 100, `adversarial css100vh probe took ${dt.toFixed(2)}ms`);

    const okRes = await makeProbe('/* #stage comment */ #stage { color: #fff; height: 100vh; }')();
    assert.equal(okRes.checks.css100vh, true);

    const outsideRes = await makeProbe('#stage { color: #fff; } height: 100vh;')();
    assert.equal(outsideRes.checks.css100vh, false);
  } finally {
    tmpDirs.forEach(d => rmSync(d, { recursive: true, force: true }));
  }

  // Catch handler delegates to redactSecrets(err?.message || err) without raw String(err).
  const evalSrc = readFileSync(join(REPO_ROOT, 'tools', 'flywheel-eval.mjs'), 'utf8');
  assert.match(evalSrc, /redactSecrets\(err\?\.message \|\| err\)/);
  assert.doesNotMatch(evalSrc, /redactSecrets\(err\?\.message \|\| String\(err\)\)/);
  const evalRedact = extractFunctions('tools/flywheel-eval.mjs', ['safeText', 'redactSecrets']);
  assert.equal(evalRedact(Object.create(null)), '[unserializable]');
  assert.equal(evalRedact(Symbol('e')), 'Symbol(e)');
});

test('OPT-125 flywheel-remotes: linear trailing-slash stripping and targetsByName fork classification', t => {
  assert.deepEqual(Object.keys(flywheelRemotes), ['runGateRemotes']);
  assert.equal(flywheelRemotes.runGateRemotes.length, 1);

  // 1. Fresh fork clone named `origin` is classified as fork in rewrite check.
  {
    const { git, check } = makeGitRepo(t);
    git('remote', 'add', 'origin', VALID_FORK_HTTPS);
    git('config', 'url.git' + '@git.invalid:Archive-Team/.insteadOf', 'https://git.invalid/Archive-Team/');
    assert.equal(check().ok, true);

    git('config', '--remove-section', 'url.git' + '@git.invalid:Archive-Team/');
    git('config', 'url.https://evil.example/.insteadOf', 'https://git.invalid/Archive-Team/');
    const bad = check();
    assert.equal(bad.ok, false);
    assert.ok(bad.targets.includes('other'));
  }

  // 2. Remote named `fork` with pushurl=no_push is treated as protected, not as a fork target.
  {
    const { git, check } = makeGitRepo(t);
    git('remote', 'add', 'fork', 'https://example.invalid/upstream.git');
    git('remote', 'set-url', '--push', 'fork', 'no_push');
    git('remote', 'add', 'myfork', VALID_FORK_HTTPS);
    assert.equal(check().ok, true);

    git('config', 'url.https://git.invalid/Archive-Team/.insteadOf', 'https://example.invalid/');
    const res = check();
    assert.equal(res.ok, false);
    assert.ok(res.targets.includes('other'));
  }

  // 3. 50k-slash adversarial rewrite value does not hit quadratic /\/+$/ ReDoS.
  {
    const { git, check } = makeGitRepo(t);
    git('remote', 'add', 'origin', 'https://example.invalid/upstream.git');
    git('remote', 'set-url', '--push', 'origin', 'no_push');
    git('remote', 'add', 'fork', VALID_FORK_HTTPS);
    git('config', 'url.https://unrelated.example/.insteadOf', 'https://other.example/' + '/'.repeat(40000) + 'x');
    const t0 = performance.now();
    const res = check();
    const dt = performance.now() - t0;
    assert.equal(res.ok, true);
    assert.ok(dt < 500, `runGateRemotes took ${dt.toFixed(1)}ms on 40k-slash rewrite rule`);
  }
});

test('OPT-125 flywheel-summary: escapeCell C0/C1/ANSI linear stripping, null-proto/Symbol safety, and hardened redactSecrets', () => {
  // 1. escapeCell strips C1 OSC/DCS/SOS/PM/APC/CSI and C1 controls, handles null-proto & Symbol.
  const md = formatMarkdownSummary(
    [{
      head: 'a\x9d0;evil\x07b\x90dcs\x9cc\x98sos\x9cd\x9epm\x9ce\x9fapc\x9cf\x1bP7\x1b\\g\x1b_8\x1b\\h\x9b?25li\x1bMj\x85k',
      ok: true, tests: 1, pass: 1, fail: 0, skipped: 0,
    }],
    { limit: 10, guard: { status: 'no_push', ok: true, remotesOk: true, branch: Object.create(null) } },
  );
  assert.match(md, /\| `abcdefghijk` \|/);
  assert.match(md, /branch `\[unserializable\]`/);
  assert.equal(/evil|dcs|sos|pm|apc|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(md), false);

  const mdSym = formatMarkdownSummary(
    [{ head: 'abc', ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }],
    { limit: 10, guard: { status: 'no_push', ok: true, remotesOk: true, branch: Symbol('feat|1') } },
  );
  assert.match(mdSym, /branch `Symbol\(feat\\\|1\)`/);

  // Linear time on 50k adversarial C1 strings.
  for (const ch of ['\x9d', '\x90', '\x98', '\x9e', '\x9f', '\x9b']) {
    const t0 = performance.now();
    const out = formatMarkdownSummary(
      [{ head: ch.repeat(50000), ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }],
      { limit: 10, guard: { status: 'no_push', ok: true, remotesOk: true, branch: 'main' } },
    );
    const dt = performance.now() - t0;
    assert.match(out, /\| `—` \|/);
    assert.ok(dt < 25, `escapeCell took ${dt.toFixed(2)}ms on 50k 0x${ch.charCodeAt(0).toString(16)}`);
  }

  // 2. Hardened redactSecrets with safeText, session/security_token, apostrophe/->/Windows paths.
  const redact = extractFunctions('tools/flywheel-summary.mjs', ['safeText', 'redactSecrets']);
  assert.equal(redact(Object.create(null)), '[unserializable]');
  assert.equal(redact(Symbol('tok')), 'Symbol(tok)');
  assert.equal(redact('session=s999 --security_token=st999'), 'session=[REDACTED] --security_token=[REDACTED]');
  assert.equal(
    redact("ENOENT: no such file, open '/var/o'connor/secret.json'"),
    "ENOENT: no such file, open '[PATH]'",
  );
  assert.equal(
    redact("EACCES: denied, symlink 'C:/o'b/x' -> 'C:\\c'd\\y'"),
    "EACCES: denied, symlink '[PATH]' -> '[PATH]'",
  );
  const t0 = performance.now();
  redact(", read '/" + "a'".repeat(25000));
  assert.ok(performance.now() - t0 < 15, 'summary redactSecrets apostrophe input exceeded 15ms');

  // Strictly read-only lock preserved.
  const sumSrc = readFileSync(join(REPO_ROOT, 'tools', 'flywheel-summary.mjs'), 'utf8');
  assert.doesNotMatch(sumSrc, /\b(writeFileSync|appendFileSync|mkdirSync|rmSync|unlinkSync|renameSync|copyFileSync)\b/);
});

test('d64bd026 CLI ReDoS fixes: globalThis bracket scan and OWN map parsers stay linear on 50k adversarial inputs', async () => {
  const { parseOwnMap, scanNodeOnlyUsage } = await import('../tools/native-modules-check.mjs');
  const { parseOwnRoutes } = await import('../tools/native-repo-summary.mjs');
  const { parseOwnEntries } = await import('../tools/flywheel-doctor.mjs');

  // 1. GLOBAL_BRACKET_LIVE_RE & NODE_ONLY_RULES[11]: no quadratic backtracking on spaces after globalThis.
  const evilGlobalMiss = 'globalThis' + ' '.repeat(50_000) + 'x';
  let t0 = performance.now();
  assert.deepEqual(scanNodeOnlyUsage(evilGlobalMiss), []);
  let dt = performance.now() - t0;
  assert.ok(dt < 100, `scanNodeOnlyUsage took ${dt.toFixed(1)}ms on 50k globalThis spaces`);

  const evilGlobalHit = 'globalThis' + ' '.repeat(50_000) + '["process"]';
  t0 = performance.now();
  const hits = scanNodeOnlyUsage(evilGlobalHit);
  dt = performance.now() - t0;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].rule, 'global-node-api');
  assert.ok(dt < 100, `scanNodeOnlyUsage hit took ${dt.toFixed(1)}ms`);

  // 2. parseOwnMap / parseOwnRoutes / parseOwnEntries: linear OWN block scan + trailing-comma whitespace.
  const evilEntryWs1 = "const OWN = new Map([['a',['b','c'" + ' '.repeat(50_000) + 'x]);';
  const evilEntryWs2 = "const OWN = new Map([['a',['b','c']" + ' '.repeat(50_000) + 'x]);';
  const evilHeaders = 'const OWN = new Map(['.repeat(3000);
  const spoofedOwn = [
    'const note = "const OWN = new Map([[\x27fake\x27, [\x27native/fake.mjs\x27, \x27text/javascript\x27]]]);";',
    "export const OWN = new Map([['ok.mjs', ['native/ok.mjs', 'text/javascript', ], ],]);",
  ].join('\n');

  for (const [label, fn, expectThrow] of [
    ['parseOwnMap', parseOwnMap, true],
    ['parseOwnRoutes', parseOwnRoutes, false],
    ['parseOwnEntries', parseOwnEntries, false],
  ]) {
    for (const [caseName, input] of [
      ['entry-ws-1', evilEntryWs1],
      ['entry-ws-2', evilEntryWs2],
      ['repeated-headers', evilHeaders],
    ]) {
      t0 = performance.now();
      if (expectThrow) {
        assert.throws(() => fn(input));
      } else {
        fn(input);
      }
      dt = performance.now() - t0;
      assert.ok(dt < 100, `${label} took ${dt.toFixed(1)}ms on ${caseName}`);
    }
  }

  assert.deepEqual(parseOwnMap(spoofedOwn).entries.map(e => e.route), ['ok.mjs']);
  assert.deepEqual(parseOwnRoutes(spoofedOwn).entries.map(e => e.route), ['ok.mjs']);
  assert.deepEqual(parseOwnEntries(spoofedOwn), [{ route: 'ok.mjs', file: 'native/ok.mjs' }]);
  assert.equal(parseOwnEntries(Object.create(null)), null);
});

test('d64bd026 aligned redactSecrets across all 5 hardened CLI tools handles null-proto, --https://, session/security_token, C1, and paths linearly', () => {
  const HARDENED_TOOLS = [
    'native-modules-check.mjs',
    'native-repo-summary.mjs',
    'flywheel-doctor.mjs',
    'native-render-graph-summary.mjs',
    'flywheel-activity.mjs',
  ];
  const adversarial = [
    ['50k-dash-a', '--a'.repeat(16666)],
    ['50k-c1-osc', '\x9d'.repeat(50000)],
    ['50k-c1-dcs', '\x90'.repeat(50000)],
    ['50k-aquote', ", open '/" + "a'".repeat(25000)],
    ['50k-slashes', '/a'.repeat(25000)],
  ];

  for (const fileName of HARDENED_TOOLS) {
    const redact = extractRedactSecrets(fileName);
    assert.equal(redact(Object.create(null)), '[unserializable]', `${fileName}: Object.create(null)`);
    assert.equal(
      redact('--https://alice:p@ss99@example.test/api?foo=secret#frag'),
      '--https://[REDACTED]@example.test/api[REDACTED]',
      `${fileName}: --https://`,
    );
    assert.equal(
      redact('session=s1 --security_token=s2 {session=s3}'),
      'session=[REDACTED] --security_token=[REDACTED] {session=[REDACTED]}',
      `${fileName}: session/security_token`,
    );
    assert.equal(
      redact('\x1b[31merr\x1b[0m\x9d0;title\x9c\x90dcs\x9c\x9b32mG\x00\r\n'),
      'errG',
      `${fileName}: C0/C1 OSC/DCS/CSI`,
    );
    assert.equal(
      redact("EACCES, rename '/ho" + "me/o'brien/a' -> 'C:/Us" + "ers/alice/b'"),
      "EACCES, rename '[PATH]' -> '[PATH]'",
      `${fileName}: arrow + C:/`,
    );
    assert.equal(
      redact("ENOENT, open '\\\\server\\share\\secret.txt'"),
      "ENOENT, open '[PATH]'",
      `${fileName}: quoted UNC`,
    );
    assert.equal(
      redact('failed /var/private/secret.json and C:/Us' + 'ers/alice/k.pem and \\\\srv\\share\\f.txt'),
      'failed [PATH] and [PATH] and [PATH]',
      `${fileName}: standalone Unix/Windows/UNC paths`,
    );

    redact('https://alice:warm@example.test/p?k=1');
    for (const [label, input] of adversarial) {
      const t0 = performance.now();
      const out = redact(input);
      const dt = performance.now() - t0;
      assert.equal(typeof out, 'string');
      assert.ok(dt < 15, `${fileName} redactSecrets took ${dt.toFixed(2)}ms on ${label}`);
    }
  }
});
