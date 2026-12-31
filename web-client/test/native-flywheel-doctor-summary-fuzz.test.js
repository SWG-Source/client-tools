import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkForkRemote,
  checkNodeVersion,
  checkOriginRemote,
  checkOwnFiles,
  findTrackedViolations,
  parseOwnEntries,
  runDoctor,
} from '../tools/flywheel-doctor.mjs';
import {
  buildSummaryRows,
  checkOriginGuard,
  formatDuration,
  formatMarkdownSummary,
  formatTimestamp,
  parseArgs as parseSummaryArgs,
  parseHistory,
} from '../tools/flywheel-summary.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const doctorScript = join(repoRoot, 'tools', 'flywheel-doctor.mjs');
const summaryScript = join(repoRoot, 'tools', 'flywheel-summary.mjs');

const VALID_ORIGIN = 'https://git.invalid/Central/sample-project.git';
const VALID_FORK = 'https://git.invalid/Archive-Team/sample-project.git';
const UNHANDLED_RE = /UnhandledPromiseRejection|unhandled rejection|Unhandled promise rejection/i;

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const REAL_GIT = (() => {
  const res = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: CPU_ENV });
  if (res.status !== 0 || !(res.stdout || '').trim()) {
    throw Error(`Could not locate git binary: ${res.stderr}`);
  }
  return res.stdout.trim();
})();

// Deterministic Mulberry32 PRNG for reproducible fuzz corpora.
function createMulberry32(seed = 0xf5286a17) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function shuffle(rng, list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function makeTempDir(t, prefix = 'swg-fw-fuzz-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const emptyCfg = join(dir, '.empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  return { dir, emptyCfg };
}

function hermeticEnv(emptyCfg, extra = {}) {
  return {
    ...CPU_ENV,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
    ...extra,
  };
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function runCli(scriptPath, args, { cwd = repoRoot, env = CPU_ENV, timeout = 15000 } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env,
    timeout,
  });
}

function runCliAsync(scriptPath, args, { cwd = repoRoot, env = CPU_ENV, timeout = 15000 } = {}) {
  return new Promise(resolve => {
    execFile(process.execPath, [scriptPath, ...args], { cwd, encoding: 'utf8', env, timeout }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        signal: error?.signal ?? null,
        error: error && typeof error.code !== 'number' && !error.signal ? error : undefined,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

function assertCleanProcess(res, label) {
  assert.equal(res.error, undefined, `${label}: spawn error ${res.error?.message}`);
  assert.equal(res.signal, null, `${label}: killed by signal ${res.signal}`);
  assert.doesNotMatch(res.stdout || '', UNHANDLED_RE, `${label}: unhandled rejection in stdout`);
  assert.doesNotMatch(res.stderr || '', UNHANDLED_RE, `${label}: unhandled rejection in stderr`);
}

function assertNoCanaryLeak(text, canaries, label) {
  for (const canary of canaries) {
    assert.equal(
      text.includes(canary),
      false,
      `${label}: leaked synthetic canary (${canary})`,
    );
  }
}

function snapshotTree(root) {
  const entries = [];
  const walk = (abs, rel) => {
    const names = readdirSync(abs).sort();
    for (const name of names) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const st = lstatSync(childAbs);
      if (st.isSymbolicLink()) {
        entries.push(`L:${childRel}`);
      } else if (st.isDirectory()) {
        entries.push(`D:${childRel}`);
        walk(childAbs, childRel);
      } else {
        const buf = readFileSync(childAbs);
        entries.push(`F:${childRel}:${buf.length}:${buf.subarray(0, 64).toString('hex')}`);
      }
    }
  };
  walk(root, '');
  return entries;
}

function createFixtureRepo(t, {
  prefix = 'swg-fw-fuzz-repo-',
  branch = 'work-branch',
  originUrl = VALID_ORIGIN,
  originPush = 'no_push',
  forkUrl = VALID_FORK,
  forkPush = null,
  commit = true,
  withDoctorFiles = true,
} = {}) {
  const { dir, emptyCfg } = makeTempDir(t, prefix);
  const root = join(dir, 'repo');
  mkdirSync(root, { recursive: true });
  const env = hermeticEnv(emptyCfg);

  const git = (...args) =>
    execFileSync(REAL_GIT, ['-C', root, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  if (withDoctorFiles) {
    writeRel(root, 'lib/native-app.js', [
      'const OWN = new Map([',
      "  ['native-audio-zones.mjs', ['native/audio-zones.mjs', 'text/javascript']],",
      "  ['native-boot.mjs', ['native/boot.mjs', 'text/javascript']],",
      "  ['native.css', ['native/native.css', 'text/css']],",
      ']);',
      'export { OWN };',
      '',
    ].join('\n'));
    writeRel(root, 'public/native/audio-zones.mjs', 'export function initAudioZones() { return true; }\n');
    writeRel(root, 'public/native/boot.mjs', 'export function boot() { return { ok: true }; }\n');
    writeRel(root, 'public/native/native.css', '#stage { position: relative; width: 100%; height: 100vh; }\n');
    writeRel(root, 'tools/helper.mjs', 'export const ok = true;\n');
  }

  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Fuzz Harness');
  git('config', 'user.email', 'fuzz-harness.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');

  let initialHead = null;
  if (commit && withDoctorFiles) {
    git('add', '-A');
    git('commit', '-q', '-m', 'seed fuzz repo');
    initialHead = git('rev-parse', 'HEAD').trim();
  }

  if (originUrl !== null) {
    git('remote', 'add', 'origin', originUrl);
    if (originPush !== null) {
      git('remote', 'set-url', '--push', 'origin', originPush);
    }
  }
  if (forkUrl !== null) {
    git('remote', 'add', 'fork', forkUrl);
    if (forkPush !== null) {
      git('remote', 'set-url', '--push', 'fork', forkPush);
    }
  }

  return { dir, root, emptyCfg, env, git, initialHead };
}

function assertDoctorKeyOrder(report, label) {
  assert.deepEqual(
    Object.keys(report),
    ['ok', 'durationMs', 'passCount', 'totalCount', 'checks'],
    `${label}: top-level keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks),
    ['node', 'origin', 'fork', 'ownFiles', 'forbiddenTokens', 'trackedFiles', 'syntax'],
    `${label}: checks keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.node),
    ['ok', 'version', 'major', 'minMajor', 'detail'],
    `${label}: node keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.origin),
    ['ok', 'state', 'detail'],
    `${label}: origin keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.fork),
    ['ok', 'state', 'detail'],
    `${label}: fork keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.ownFiles),
    ['ok', 'count', 'present', 'missing', 'invalid', 'detail'],
    `${label}: ownFiles keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.forbiddenTokens),
    ['ok', 'violations', 'missing', 'detail'],
    `${label}: forbiddenTokens keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.trackedFiles),
    ['ok', 'trackedCount', 'violations', 'detail'],
    `${label}: trackedFiles keys`,
  );
  assert.deepEqual(
    Object.keys(report.checks.syntax),
    ['ok', 'checked', 'passed', 'failed', 'missingDirs', 'failures', 'detail'],
    `${label}: syntax keys`,
  );
  assert.equal(Number.isInteger(report.durationMs) && report.durationMs >= 0, true);
}

const UNICODE_SAMPLES = [
  '🚀🔥🧪',
  'café\u0301',
  '\u202Ereversed\u202C',
  '\u2066bidi\u2069',
  '日本語テスト',
  'Кириллица',
  '\uFEFFbom-head',
  'line\u2028sep\u2029para',
  'nul\u0000byte',
  '\x1b[31mred\x1b[0m',
  'pipe|pipe|end',
  'back`tick`span',
  'cr\rnl\ncombo\r\nend',
  '[md](https://example.invalid)',
];

const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'];

function makeCorruptLine(rng, idx) {
  const templates = [
    '{"head":"trunc',
    '{"ok":true,',
    '{"tests":12,}',
    '{"head":"bad\x00raw"}',
    '{"head":"bad\tctrl\x07"}',
    '{head:"unquoted"}',
    '{"tests":NaN}',
    '{"tests":Infinity}',
    '{"tests":-Infinity}',
    '{"x":undefined}',
    '[1,2,3]',
    '[{"head":"arr"}]',
    'null',
    'true',
    'false',
    String(idx * 17),
    '"just-a-string"',
    '}]{[',
    '{"dup":1,"bad":',
    '\uFEFF{truncated',
    '{"str":"\\uZZZZ"}',
    '{"str":"\\x41"}',
    '{"nested":' + '{'.repeat(80) + '}',
    '{"huge":"' + 'x'.repeat(32768),
    '{"a":1} {"b":2}',
    '/* comment */ {"ok":true}',
    '{"num":01}',
    '{"num":1.}',
    '{"num":.5}',
    '{"esc":"\\"}',
  ];
  const base = templates[idx % templates.length];
  return rng() < 0.35 ? `${base}${' '.repeat(randInt(rng, 1, 4))}` : base;
}

function makeAdversarialEntryRawJson(rng, idx) {
  const headChoices = [
    `${(idx * 2654435761 >>> 0).toString(16).padStart(7, '0').slice(0, 7)}`,
    pick(rng, UNICODE_SAMPLES),
    pick(rng, PROTO_KEYS),
    '',
    null,
    idx,
    true,
    ['a'],
    { nested: 1 },
  ];
  const branchChoices = [
    'work-branch',
    pick(rng, UNICODE_SAMPLES),
    pick(rng, PROTO_KEYS),
    '',
    null,
    42,
  ];
  const numChoices = [
    0,
    -0,
    1,
    -5,
    randInt(rng, 0, 5000),
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    1e308,
    -1e308,
    1e-308,
    59999.9,
    119999,
    NaN,
    Infinity,
    null,
    undefined,
    '100',
    true,
    [],
  ];
  const tsChoices = [
    '2026-12-21T17:00:00.000Z',
    '2026-12-21T19:30:00+02:30',
    '1970-01-01T00:00:00Z',
    '-000001-01-01T00:00:00.000Z',
    '+275760-09-13T00:00:00.000Z',
    '2026-01-01',
    'not-a-timestamp',
    '',
    null,
    1700000000000,
    { iso: '2026-01-01' },
    pick(rng, UNICODE_SAMPLES),
  ];
  const boolChoices = [true, false, null, 'true', 1, 0, {}];

  const obj = {
    timestamp: pick(rng, tsChoices),
    ok: pick(rng, boolChoices),
    head: pick(rng, headChoices),
    branch: pick(rng, branchChoices),
    tests: pick(rng, numChoices),
    pass: pick(rng, numChoices),
    fail: pick(rng, numChoices),
    skipped: pick(rng, numChoices),
    durationMs: pick(rng, numChoices),
    nativeProbeOk: pick(rng, boolChoices),
    remotesOk: pick(rng, boolChoices),
  };

  // Periodically inject huge strings to stress line splitting and escaping.
  if (idx % 37 === 0) {
    obj.head = 'H'.repeat(65536);
    obj.extra = 'E'.repeat(65536);
  } else if (idx % 53 === 0) {
    obj.branch = 'B'.repeat(262144);
  }

  let raw = JSON.stringify(obj);

  // Inject literal __proto__ / constructor / prototype JSON keys (not swallowed by JS object literal).
  if (idx % 3 === 0) {
    const pKey = pick(rng, PROTO_KEYS);
    const payload = `{"${pKey}":{"polluted":true,"isAdmin":true,"fuzzTag":"f5_286"},`;
    raw = payload + raw.slice(1);
  }
  // Inject deeply nested extra field on a slice of entries.
  if (idx % 19 === 0) {
    raw = raw.slice(0, -1) + `,"deep":${'{"d":'.repeat(24)}1${'}'.repeat(24)}}`;
  }
  return raw;
}

test('Mulberry32 fuzz: 110 corrupt/truncated/binary/huge history.jsonl lines always fail closed with exact line numbers', () => {
  const rng = createMulberry32(0x28600001);
  const corruptCount = 110;
  for (let i = 0; i < corruptCount; i++) {
    const prefixBlankCount = randInt(rng, 0, 3);
    const validLeadCount = randInt(rng, 0, 2);
    const lines = [];
    for (let b = 0; b < prefixBlankCount; b++) lines.push(rng() < 0.5 ? '' : '   \t ');
    for (let v = 0; v < validLeadCount; v++) {
      lines.push(JSON.stringify({ head: `ok${v}`, ok: true, tests: v, pass: v, fail: 0, skipped: 0 }));
    }
    const corruptLineNo = lines.length + 1;
    lines.push(makeCorruptLine(rng, i));
    if (rng() < 0.5) lines.push('{"head":"after","ok":true}');
    const sep = rng() < 0.5 ? '\n' : '\r\n';
    const text = lines.join(sep) + sep;

    assert.throws(
      () => parseHistory(text),
      err => {
        assert.ok(err instanceof Error, `case ${i}: expected Error`);
        assert.match(
          err.message,
          new RegExp(`^(?:Invalid JSON|Expected JSON object) on line ${corruptLineNo}(?:\\b|:)`),
          `case ${i}: unexpected error message: ${err.message}`,
        );
        return true;
      },
    );
  }
  // Verify non-string inputs reject cleanly.
  for (const bad of [null, undefined, 123, {}, []]) {
    assert.throws(() => parseHistory(bad), TypeError);
  }
  // Verify Object.prototype was never polluted.
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).isAdmin, undefined);
  assert.equal(({}).fuzzTag, undefined);
});

test('Mulberry32 fuzz: 150 prototype-polluting/Unicode/huge/extreme-value history.jsonl rows render cleanly without prototype pollution', t => {
  const rng = createMulberry32(0x28600002);
  const protoBefore = Object.getOwnPropertyNames(Object.prototype).sort();
  const rowCount = 150;
  const rawLines = [];
  for (let i = 0; i < rowCount; i++) {
    rawLines.push(makeAdversarialEntryRawJson(rng, i));
  }
  // Also append a 1 MiB single line to verify huge-line handling.
  rawLines.push(JSON.stringify({
    timestamp: '2026-12-21T18:00:00.000Z',
    ok: true,
    head: 'megaline',
    branch: 'work-branch',
    tests: 999,
    pass: 999,
    fail: 0,
    skipped: 0,
    durationMs: 1234,
    remotesOk: true,
    blob: 'Z'.repeat(1024 * 1024),
  }));

  const fullText = '\uFEFF' + rawLines.join('\n') + '\n';
  const parsed = parseHistory(fullText);
  assert.equal(parsed.length, rowCount + 1);

  // Prototype pollution invariants across every parsed entry.
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).isAdmin, undefined);
  assert.equal(({}).fuzzTag, undefined);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), protoBefore);

  for (const limit of [0, 1, 25, rowCount + 1]) {
    const md = formatMarkdownSummary(parsed, {
      limit,
      guard: { status: 'no_push', ok: true, remotesOk: true, branch: 'work-branch' },
    });
    assert.ok(md.startsWith('## Flywheel Summary\n'));
    assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
    assert.doesNotMatch(md, /\[object Object\]/);
    const lines = md.trimEnd().split('\n');
    const hdrIdx = lines.findIndex(l => l.startsWith('| Commit |'));
    assert.ok(hdrIdx > 0);
    const dataRows = lines.slice(hdrIdx + 2);
    const expectedVisible = limit === 0 ? rowCount + 1 : Math.min(limit, rowCount + 1);
    assert.equal(dataRows.length, expectedVisible, `limit=${limit}: visible row count`);
    for (const r of dataRows) {
      assert.ok(r.startsWith('| ') && r.endsWith(' |'), `row must start/end with pipe: ${r.slice(0, 60)}`);
      // Count unescaped pipe separators (should be exactly 9 pipes for 8 columns).
      const unescapedPipes = r.match(/(?<!\\)\|/g) || [];
      assert.equal(unescapedPipes.length, 9, `expected 8 unescaped columns in row: ${r.slice(0, 120)}`);
    }
  }

  // CLI subprocess check with the full adversarial file on an isolated repo.
  const fx = createFixtureRepo(t);
  const histPath = join(fx.dir, 'fuzz-history.jsonl');
  writeFileSync(histPath, fullText, 'utf8');
  const before = snapshotTree(fx.root);
  const cli = runCli(summaryScript, ['--repo', fx.root, '--history', histPath, '--limit', '20'], {
    env: fx.env,
    timeout: 20000,
  });
  assertCleanProcess(cli, 'flywheel-summary adversarial 151-row file');
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Window:\*\* 20 of 151 runs/);
  assert.match(cli.stdout, /\| `megaline` \|/);
  assert.deepEqual(snapshotTree(fx.root), before);

  // Confirm extreme timestamp/duration edge cases never throw or return NaN.
  assert.equal(formatTimestamp('-000001-01-01T00:00:00.000Z').length > 0, true);
  assert.equal(formatTimestamp('+275760-09-13T00:00:00.000Z').length > 0, true);
  assert.equal(formatTimestamp(1700000000000), '—');
  assert.equal(formatDuration(-0), '0ms');
  assert.equal(formatDuration(-1), '—');
  assert.equal(formatDuration(Number.MAX_VALUE).includes('NaN'), false);
});

test('Adversarial latest.json payloads inside .local/flywheel/ never crash, mutate, or leak secrets', t => {
  const rng = createMulberry32(0x28600003);
  const canary = 'SYN_LATEST_CANARY_884210';
  const fx = createFixtureRepo(t);
  const fwDir = join(fx.root, '.local', 'flywheel');
  mkdirSync(fwDir, { recursive: true });
  const histPath = join(fwDir, 'history.jsonl');
  const latestPath = join(fwDir, 'latest.json');
  const validHistory = JSON.stringify({
    timestamp: '2026-12-21T18:10:00.000Z',
    ok: true,
    head: 'abc1234',
    branch: 'work-branch',
    tests: 10,
    pass: 10,
    fail: 0,
    skipped: 0,
    durationMs: 250,
    remotesOk: true,
  }) + '\n';
  writeFileSync(histPath, validHistory, 'utf8');

  const latestPayloads = [
    { data: '{"truncated":', expectAsHistExit: 1 },
    { data: `{"__proto__":{"polluted":true},"secret":"${canary}"}`, expectAsHistExit: 0 },
    { data: `{"unicode":"🚀\u202E\u0000","canary":"${canary}"}`, expectAsHistExit: 1 },
    { data: `{"huge":"${'L'.repeat(131072)}","canary":"${canary}"}`, expectAsHistExit: 0 },
    { data: Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x7b, 0x22]), expectAsHistExit: 1 },
    { data: '[]', expectAsHistExit: 1 },
    { data: 'null', expectAsHistExit: 1 },
    { data: '', expectAsHistExit: 0 },
  ];
  for (let i = 0; i < latestPayloads.length; i++) {
    const { data, expectAsHistExit } = latestPayloads[i];
    writeFileSync(latestPath, data);
    const rawBefore = readFileSync(latestPath);
    const docCli = runCli(doctorScript, ['--root', fx.root, '--json'], { env: fx.env });
    assertCleanProcess(docCli, `doctor with corrupt latest.json #${i}`);
    assert.equal(docCli.status, 0, docCli.stdout + docCli.stderr);
    assertDoctorKeyOrder(JSON.parse(docCli.stdout), `latest.json #${i}`);
    assertNoCanaryLeak(docCli.stdout + docCli.stderr, [canary], `doctor latest.json #${i}`);

    const sumCli = runCli(summaryScript, ['--repo', fx.root, '--limit', '5'], { env: fx.env });
    assertCleanProcess(sumCli, `summary with corrupt latest.json #${i}`);
    assert.equal(sumCli.status, 0, sumCli.stderr);
    assertNoCanaryLeak(sumCli.stdout + sumCli.stderr, [canary], `summary latest.json #${i}`);

    // Passing latest.json explicitly as --history must handle both valid objects and corrupt payloads without leaking.
    const asHist = runCli(summaryScript, ['--repo', fx.root, '--history', latestPath], { env: fx.env });
    assertCleanProcess(asHist, `summary --history latest.json #${i}`);
    assert.equal(asHist.status, expectAsHistExit, `latest.json #${i}`);
    assertNoCanaryLeak(asHist.stdout + asHist.stderr, [canary], `summary --history latest.json #${i}`);

    assert.equal(Buffer.compare(readFileSync(latestPath), rawBefore), 0, 'latest.json mutated');
    assert.equal(readFileSync(histPath, 'utf8'), validHistory, 'history.jsonl mutated');
  }

  // Generate 30 additional randomized corrupt latest.json rows and verify --history rejects cleanly.
  for (let i = 0; i < 30; i++) {
    const body = makeCorruptLine(rng, i) + (i % 5 === 0 ? canary : '');
    writeFileSync(latestPath, body, 'utf8');
    const res = runCli(summaryScript, ['--repo', fx.root, '--history', latestPath], { env: fx.env });
    assertCleanProcess(res, `summary --history fuzz latest #${i}`);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /flywheel-summary error:/);
    assertNoCanaryLeak(res.stdout + res.stderr, [canary], `summary --history fuzz latest #${i}`);
  }
});

test('Poison origin, fork, and extra remote URLs never leak synthetic tokens or passwords in doctor or summary', async t => {
  const rng = createMulberry32(0x28600004);
  const cases = [];
  for (let i = 0; i < 20; i++) {
    const tok = `SYN_TOK_${(rng() * 0xffffffff >>> 0).toString(16).padStart(8, '0')}`;
    const pw = `SYN_PASS_${(rng() * 0xffffffff >>> 0).toString(16).padStart(8, '0')}`;
    const usr = `SYN_USER_${i}`;
    const vectors = [
      { label: 'https userinfo origin', originPush: `https://${usr}:${pw}@git.invalid/Central/sample-project.git`, forkPush: null, extra: null },
      { label: 'https userinfo fork', originPush: 'no_push', forkPush: `https://${usr}:${pw}@git.invalid/Archive-Team/sample-project.git`, extra: null },
      { label: 'ssh userinfo fork', originPush: 'no_push', forkPush: `ssh://${usr}:${pw}@git.invalid/Archive-Team/sample-project.git`, extra: null },
      { label: 'scp token fork', originPush: 'no_push', forkPush: `${tok}@git.invalid:Archive-Team/sample-project.git`, extra: null },
      { label: 'query token fork', originPush: 'no_push', forkPush: `https://git.invalid/Archive-Team/sample-project.git?token=${tok}`, extra: null },
      { label: 'fragment token fork', originPush: 'no_push', forkPush: `https://git.invalid/Archive-Team/sample-project.git#${tok}`, extra: null },
      { label: 'path token origin', originPush: `https://example.invalid/${tok}/${pw}/repo.git`, forkPush: null, extra: null },
      { label: 'secondary pushurl origin', originPush: 'no_push', addOriginPush: `https://${usr}:${pw}@example.invalid/${tok}.git`, forkPush: null, extra: null },
      { label: 'secondary pushurl fork', originPush: 'no_push', forkPush: VALID_FORK, addForkPush: `https://${usr}:${pw}@example.invalid/${tok}.git`, extra: null },
      { label: 'extra remote poisoned (no origin)', originUrl: null, originPush: null, forkPush: null, extra: `https://${usr}:${pw}@example.invalid/${tok}.git` },
    ];
    cases.push({ ...vectors[i % vectors.length], tok, pw, usr });
  }
  // Additional edge vectors: poisoned fetch URL with clean push URL, embedded whitespace, percent-encoded token.
  cases.push(
    {
      label: 'poisoned origin fetch + no_push',
      originUrl: 'https://SYN_FUSER_A:SYN_FPASS_A@example.invalid/SYN_FTOK_A.git',
      originPush: 'no_push',
      forkPush: null,
      extra: null,
      tok: 'SYN_FTOK_A',
      pw: 'SYN_FPASS_A',
      usr: 'SYN_FUSER_A',
      expectDoctorOk: true,
      expectSummaryStatus: 'no_push',
    },
    {
      label: 'poisoned fork fetch + clean push',
      originPush: 'no_push',
      forkUrl: 'https://SYN_FUSER_B:SYN_FPASS_B@example.invalid/SYN_FTOK_B.git',
      forkPush: VALID_FORK,
      extra: null,
      tok: 'SYN_FTOK_B',
      pw: 'SYN_FPASS_B',
      usr: 'SYN_FUSER_B',
      expectDoctorOk: true,
      expectSummaryStatus: 'no_push',
    },
    {
      label: 'tab-suffixed no_push with token',
      originPush: 'no_push\tSYN_TAB_TOK',
      forkPush: null,
      extra: null,
      tok: 'SYN_TAB_TOK',
      pw: 'SYN_TAB_TOK',
      usr: 'SYN_TAB_TOK',
    },
    {
      label: 'newline-injected pushurl',
      originPush: 'no_push\nhttps://SYN_NL_USER:SYN_NL_PASS@example.invalid/SYN_NL_TOK.git',
      forkPush: null,
      extra: null,
      tok: 'SYN_NL_TOK',
      pw: 'SYN_NL_PASS',
      usr: 'SYN_NL_USER',
    },
  );

  for (const c of cases) {
    const fx = createFixtureRepo(t, {
      originUrl: c.originUrl !== undefined ? c.originUrl : VALID_ORIGIN,
      originPush: c.originPush,
      forkUrl: c.forkUrl !== undefined ? c.forkUrl : VALID_FORK,
      forkPush: c.forkPush,
    });
    if (c.addOriginPush) {
      fx.git('remote', 'set-url', '--add', '--push', 'origin', c.addOriginPush);
    }
    if (c.addForkPush) {
      fx.git('remote', 'set-url', '--add', '--push', 'fork', c.addForkPush);
    }
    if (c.extra) {
      fx.git('remote', 'add', 'mirror', c.extra);
    }
    const histPath = join(fx.dir, 'h.jsonl');
    writeFileSync(histPath, JSON.stringify({ head: '1111111', ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }) + '\n', 'utf8');

    const canaries = [c.tok, c.pw, c.usr, 'example.invalid'];

    const [docReport, docJson, docText, sumCli] = await Promise.all([
      runDoctor(fx.root),
      runCliAsync(doctorScript, ['--root', fx.root, '--json'], { env: fx.env }),
      runCliAsync(doctorScript, ['--root', fx.root], { env: fx.env }),
      runCliAsync(summaryScript, ['--repo', fx.root, '--history', histPath], { env: fx.env }),
    ]);

    assertDoctorKeyOrder(docReport, c.label);
    assertNoCanaryLeak(JSON.stringify(docReport), canaries, `runDoctor ${c.label}`);
    assert.equal(docReport.ok, Boolean(c.expectDoctorOk), `${c.label}: doctor ok`);

    assertCleanProcess(docJson, `doctor --json ${c.label}`);
    assert.equal(docJson.status, c.expectDoctorOk ? 0 : 1, c.label);
    assertNoCanaryLeak(docJson.stdout + docJson.stderr, canaries, `doctor --json ${c.label}`);

    assertCleanProcess(docText, `doctor text ${c.label}`);
    assert.equal(docText.status, c.expectDoctorOk ? 0 : 1, c.label);
    assertNoCanaryLeak(docText.stdout + docText.stderr, canaries, `doctor text ${c.label}`);

    const guard = checkOriginGuard(fx.root);
    assertNoCanaryLeak(JSON.stringify(guard), canaries, `checkOriginGuard ${c.label}`);
    if (c.expectSummaryStatus) {
      assert.equal(guard.status, c.expectSummaryStatus, c.label);
    } else {
      assert.equal(guard.ok, false, `${c.label}: summary guard must fail closed`);
    }

    assertCleanProcess(sumCli, `summary ${c.label}`);
    assert.equal(sumCli.status, 0, sumCli.stderr);
    assertNoCanaryLeak(sumCli.stdout + sumCli.stderr, canaries, `summary ${c.label}`);
  }
});

test('Missing and corrupt .local/flywheel/ layouts degrade cleanly without mutations', t => {
  const fx = createFixtureRepo(t);
  const dotLocal = join(fx.root, '.local');
  const fwDir = join(dotLocal, 'flywheel');
  const histPath = join(fwDir, 'history.jsonl');

  // Case 1: .local/flywheel/ completely absent.
  {
    const doc = runCli(doctorScript, ['--root', fx.root, '--json'], { env: fx.env });
    assertCleanProcess(doc, 'doctor absent .local/flywheel');
    assert.equal(doc.status, 0);
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary absent .local/flywheel');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /History file not found/);
    assert.equal(existsSync(dotLocal), false);
  }

  // Case 2: .local/flywheel is a regular file instead of a directory.
  {
    mkdirSync(dotLocal, { recursive: true });
    writeFileSync(fwDir, 'not-a-directory', 'utf8');
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary .local/flywheel file');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /flywheel-summary error:/);
    rmSync(fwDir, { force: true });
  }

  // Case 3: history.jsonl is a directory.
  {
    mkdirSync(histPath, { recursive: true });
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary history.jsonl is dir');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /flywheel-summary error:.*EISDIR/i);
    rmSync(histPath, { recursive: true, force: true });
  }

  // Case 4: history.jsonl is a broken symlink.
  {
    symlinkSync(join(fx.dir, 'missing-target.jsonl'), histPath);
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary broken symlink');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /History file not found/);
    rmSync(histPath, { force: true });
  }

  // Case 5: history.jsonl contains invalid UTF-8 bytes.
  {
    writeFileSync(histPath, Buffer.from([0x7b, 0xff, 0xfe, 0x80, 0x7d, 0x0a]));
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary invalid utf8');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /Invalid JSON on line 1/);
  }

  // Case 6: empty (0 bytes) and BOM-only history.jsonl succeed with 0 recorded runs.
  for (const [label, buf] of [
    ['0 bytes', Buffer.alloc(0)],
    ['BOM only', Buffer.from('\uFEFF\r\n  \n', 'utf8')],
  ]) {
    writeFileSync(histPath, buf);
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, `summary ${label}`);
    assert.equal(sum.status, 0, sum.stderr);
    assert.match(sum.stdout, /- \*\*Runs:\*\* 0 recorded/);
  }

  // Case 7: unreadable history.jsonl (skip when running as root).
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    chmodSync(histPath, 0o000);
    t.after(() => {
      try { chmodSync(histPath, 0o600); } catch { /* ignore */ }
    });
    const sum = runCli(summaryScript, ['--repo', fx.root], { env: fx.env });
    assertCleanProcess(sum, 'summary chmod 0000');
    assert.equal(sum.status, 1);
    assert.match(sum.stderr, /flywheel-summary error:/);
    chmodSync(histPath, 0o600);
  }
});

test('Non-git, nonexistent, corrupt .git, and empty repos fail gracefully without leaking config secrets', async t => {
  const canary = 'SYN_GITCFG_CANARY_440129';
  const { dir, emptyCfg } = makeTempDir(t, 'swg-fw-fuzz-git-');
  const env = hermeticEnv(emptyCfg);
  const histPath = join(dir, 'h.jsonl');
  writeFileSync(histPath, JSON.stringify({ head: 'aaaaaaa', ok: true, tests: 1, pass: 1, fail: 0, skipped: 0 }) + '\n', 'utf8');

  const scenarios = [];

  // 1. Nonexistent directory
  scenarios.push({ name: 'nonexistent', path: join(dir, 'does-not-exist'), expectOrigin: 'missing' });

  // 2. Plain non-git directory
  const plain = join(dir, 'plain');
  mkdirSync(plain);
  scenarios.push({ name: 'plain-nongit', path: plain, expectOrigin: 'missing' });

  // 3. .git is a broken gitfile
  const brokenGitfile = join(dir, 'broken-gitfile');
  mkdirSync(brokenGitfile);
  writeFileSync(join(brokenGitfile, '.git'), 'gitdir: ./no-such-gitdir\n', 'utf8');
  scenarios.push({ name: 'broken-gitfile', path: brokenGitfile, expectOrigin: 'missing' });

  // 4. .git is binary garbage
  const garbageGit = join(dir, 'garbage-git');
  mkdirSync(garbageGit);
  writeFileSync(join(garbageGit, '.git'), Buffer.from([0x00, 0xff, 0x80, 0x42, 0x0a]));
  scenarios.push({ name: 'garbage-gitfile', path: garbageGit, expectOrigin: 'missing' });

  // 5. .git directory with corrupt HEAD, corrupt config holding canary, no objects/
  const corruptGitDir = join(dir, 'corrupt-gitdir');
  mkdirSync(join(corruptGitDir, '.git'), { recursive: true });
  writeFileSync(join(corruptGitDir, '.git', 'HEAD'), Buffer.from([0xff, 0x00, 0x67, 0x61]));
  writeFileSync(
    join(corruptGitDir, '.git', 'config'),
    `[remote "origin"\n\turl = https://SYN_CFG_USER:${canary}@example.invalid/repo.git\n\tpushurl = https://SYN_CFG_USER:${canary}@example.invalid/repo.git\n`,
    'utf8',
  );
  scenarios.push({ name: 'corrupt-gitdir-config', path: corruptGitDir, expectOrigin: 'missing' });

  // 6. Empty initialized repo (zero commits, no remotes, no files)
  const emptyRepo = join(dir, 'empty-repo');
  mkdirSync(emptyRepo);
  execFileSync(REAL_GIT, ['-C', emptyRepo, 'init', '-q', '-b', 'work-branch'], { env });
  scenarios.push({ name: 'empty-repo', path: emptyRepo, expectOrigin: 'missing' });

  // 7. Truncated index inside otherwise valid repo
  const badIndex = createFixtureRepo(t, { prefix: 'swg-fw-fuzz-idx-' });
  writeFileSync(join(badIndex.root, '.git', 'index'), Buffer.from('DIRC\x00\x00\x00\x02\xff\xff'));
  scenarios.push({ name: 'corrupt-index', path: badIndex.root, expectOrigin: 'no_push' });

  for (const s of scenarios) {
    const docJson = runCli(doctorScript, ['--root', s.path, '--json'], { env });
    assertCleanProcess(docJson, `doctor json ${s.name}`);
    assert.equal(docJson.status, 1, `${s.name}: doctor must fail`);
    const parsed = JSON.parse(docJson.stdout);
    assertDoctorKeyOrder(parsed, s.name);
    assert.equal(parsed.ok, false, s.name);
    assert.equal(parsed.checks.origin.state, s.expectOrigin, s.name);
    assertNoCanaryLeak(docJson.stdout + docJson.stderr, [canary, 'SYN_CFG_USER'], `doctor json ${s.name}`);

    const docText = runCli(doctorScript, ['--root', s.path], { env });
    assertCleanProcess(docText, `doctor text ${s.name}`);
    assert.equal(docText.status, 1, s.name);
    assertNoCanaryLeak(docText.stdout + docText.stderr, [canary, 'SYN_CFG_USER'], `doctor text ${s.name}`);

    const sumCli = runCli(summaryScript, ['--repo', s.path, '--history', histPath], { env });
    assertCleanProcess(sumCli, `summary ${s.name}`);
    assert.equal(sumCli.status, 0, `${s.name}: ${sumCli.stderr}`);
    assert.match(sumCli.stdout, new RegExp(`\`origin=${s.expectOrigin}\``), s.name);
    assertNoCanaryLeak(sumCli.stdout + sumCli.stderr, [canary, 'SYN_CFG_USER'], `summary ${s.name}`);

    // Direct API parity check.
    assert.equal(checkOriginRemote(s.path).state, s.expectOrigin, s.name);
    assert.equal(checkForkRemote(s.path).ok, s.name === 'corrupt-index', s.name);
  }
});

test('Deterministic JSON/Markdown ordering across key permutations, line endings, and flag orders', t => {
  const rng = createMulberry32(0x28600005);
  const fx = createFixtureRepo(t);
  const baseEntries = Array.from({ length: 12 }, (_, i) => ({
    timestamp: `2026-12-21T18:${String(i).padStart(2, '0')}:00.000Z`,
    ok: i % 3 !== 0,
    head: `${i.toString(16).padStart(7, 'a')}`,
    branch: 'work-branch',
    tests: 100 + i * 2,
    pass: 98 + i * 2,
    fail: i % 3 === 0 ? 1 : 0,
    skipped: i % 3 === 0 ? 1 : 2,
    durationMs: 500 + i * 111,
    nativeProbeOk: i % 4 !== 0,
    remotesOk: i % 5 !== 0,
  }));

  const buildHistoryText = (entries, eol, permuteKeys) =>
    entries
      .map(entry => {
        const keys = permuteKeys ? shuffle(rng, Object.keys(entry)) : Object.keys(entry);
        const obj = {};
        for (const k of keys) obj[k] = entry[k];
        return JSON.stringify(obj);
      })
      .join(eol) + eol;

  const hA = join(fx.dir, 'a.jsonl');
  const hB = join(fx.dir, 'b.jsonl');
  const hC = join(fx.dir, 'c.jsonl');
  writeFileSync(hA, buildHistoryText(baseEntries, '\n', false), 'utf8');
  writeFileSync(hB, '\r\n' + buildHistoryText(baseEntries, '\r\n\r\n', true), 'utf8');
  writeFileSync(hC, '\uFEFF' + buildHistoryText(baseEntries, '\n   \n', true), 'utf8');

  const mdA = runCli(summaryScript, ['--repo', fx.root, '--history', hA, '--limit', '7'], { env: fx.env });
  const mdB = runCli(summaryScript, ['--limit=7', `--history=${hB}`, `--repo=${fx.root}`], { env: fx.env });
  const mdC = runCli(summaryScript, [`--history=${hC}`, '--limit', '7', '--repo', fx.root], { env: fx.env });
  assert.equal(mdA.status, 0, mdA.stderr);
  assert.equal(mdB.status, 0, mdB.stderr);
  assert.equal(mdC.status, 0, mdC.stderr);
  assert.equal(mdA.stdout, mdB.stdout);
  assert.equal(mdA.stdout, mdC.stdout);

  // Confirm flywheel-doctor JSON key order and normalized output across repeated runs.
  const normDoctor = raw => {
    const obj = JSON.parse(raw);
    assertDoctorKeyOrder(obj, 'determinism');
    return JSON.stringify({ ...obj, durationMs: 0 }, null, 2);
  };
  const d1 = runCli(doctorScript, ['--json', '--root', fx.root], { env: fx.env });
  const d2 = runCli(doctorScript, ['--root', fx.root, '--json'], { env: fx.env });
  assert.equal(d1.status, 0);
  assert.equal(d2.status, 0);
  assert.equal(normDoctor(d1.stdout), normDoctor(d2.stdout));
});

test('Fuzzed doctor/summary pure helpers and CLI arg parsers never throw unexpectedly', t => {
  const rng = createMulberry32(0x28600006);

  // checkNodeVersion fuzz
  const versions = ['v24.0.0', 'vv26.1.0', '23.9.9', '0.0.0', '-1.0.0', '999999.0.0', '٢٦.٠.٠', '', null, undefined, {}, 'alpha'];
  for (const v of versions) {
    const res = checkNodeVersion(v);
    assert.equal(typeof res.ok, 'boolean');
    assert.equal(typeof res.detail, 'string');
  }

  // parseOwnEntries fuzz
  const ownInputs = [
    '',
    'const OWN = new Map([',
    'const OWN = new Map([]);',
    "const OWN = new Map([['a', ['native/a.mjs', 'text/javascript']]]);",
    "const OWN = new Map([['a', ['../esc.mjs', 'text/javascript']]]);",
    `const OWN = new Map([${' '.repeat(4096)}]);`,
    "const OWN = new Map([['k', ['native/x\0y.mjs', 'text/javascript']]]);",
  ];
  for (const src of ownInputs) {
    const out = parseOwnEntries(src);
    assert.ok(out === null || Array.isArray(out));
  }

  // checkOwnFiles symlinked parent directory / broken symlink behavior check
  const fx = createFixtureRepo(t);
  const outside = join(fx.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'boot.mjs'), 'export const x = 1;\n', 'utf8');
  writeRel(fx.root, 'lib/native-app.js', "const OWN = new Map([['b', ['native/boot.mjs', 'text/javascript']]]);\nexport { OWN };\n");
  rmSync(join(fx.root, 'public', 'native', 'boot.mjs'));
  symlinkSync(join(outside, 'boot.mjs'), join(fx.root, 'public', 'native', 'boot.mjs'));
  assert.equal(checkOwnFiles(fx.root).ok, false);
  assert.equal(checkOwnFiles(fx.root).invalid[0].reason, 'symlink');

  // findTrackedViolations fuzz
  const pathList = [
    '',
    'dir\\sub\\FILE.TRE',
    'a/b/.ENV.PROD',
    'a/b/.env.template',
    'keys/id_rsa.backup',
    'keys/id_ecdsa.pub',
    'nested/secrets.json',
    'nested/.npmrc',
    'docs/🚀.md',
  ];
  const violations = findTrackedViolations(pathList);
  assert.deepEqual(
    violations.map(v => v.file),
    ['dir/sub/FILE.TRE', 'a/b/.ENV.PROD', 'keys/id_rsa.backup', 'nested/secrets.json', 'nested/.npmrc'],
  );

  // parseSummaryArgs fuzz
  assert.equal(parseSummaryArgs(['--limit=0000']).limit, 0);
  assert.throws(() => parseSummaryArgs(['--limit=999999999999999999999']), /Invalid --limit/);
  assert.equal(parseSummaryArgs(['--history=a=b=c.jsonl']).history, 'a=b=c.jsonl');
  assert.equal(parseSummaryArgs(['--history', '-dash.jsonl']).history, '-dash.jsonl');
  for (const badArgs of [
    ['--limit='],
    ['--history='],
    ['--repo='],
    ['--limit', '1e3'],
    ['--limit', '+5'],
    ['--limit', ' 5'],
  ]) {
    assert.throws(() => parseSummaryArgs(badArgs));
  }

  // Doctor CLI inline --root= and empty --root reject cleanly.
  for (const args of [['--root='], ['--root', ''], [`--root=${fx.root}`]]) {
    const res = runCli(doctorScript, args, { env: fx.env });
    assertCleanProcess(res, `doctor args ${args.join(' ')}`);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /flywheel:doctor error:/);
  }

  // buildSummaryRows handles negative limit without slicing errors.
  const rows = buildSummaryRows(
    Array.from({ length: 5 }, (_, i) => ({ head: `h${i}`, tests: randInt(rng, 0, 100) })),
    -3,
  );
  assert.equal(rows.rows.length, 5);
});
