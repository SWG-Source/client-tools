import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  auditNativeModules,
  scanNodeOnlyUsage,
  stripComments,
} from '../tools/native-modules-check.mjs';
import {
  scanDocs,
  scanMirrorPairs,
  scanOwnRoutes,
  summarizeRepo,
} from '../tools/native-repo-summary.mjs';
import * as flywheelRemotes from '../tools/flywheel-remotes.mjs';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';

const VALID_FORK_HTTPS = 'https://git.invalid/Archive-Team/sample-project.git';
const VALID_FORK_SSH = 'git@git.invalid:Archive-Team/sample-project.git';
const ALLOWLISTED_MIRROR_REL = 'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h';

// Deterministic Mulberry32 PRNG (no Math.random anywhere).
function makeRng(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    chance(p) {
      return next() < p;
    },
  };
}

function makeTmp(t, prefix = 'w9-fuzz-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function countLineBreaks(text) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      count += 1;
    } else if (ch === '\n' || ch === '\u2028' || ch === '\u2029') {
      count += 1;
    }
  }
  return count;
}

function makeModuleFixture(t, ownEntries, modules) {
  const root = makeTmp(t, 'w9-mod-fx-');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  const lines = ownEntries.map(
    ([route, target, mime = 'text/javascript']) => `  ['${route}', ['${target}', '${mime}']],`,
  );
  writeFileSync(
    join(root, 'lib', 'native-app.js'),
    `const OWN = new Map([\n${lines.join('\n')}\n]);\nexport { OWN };\n`,
  );
  for (const [name, content] of Object.entries(modules)) {
    writeFileSync(join(root, 'public', 'native', name), content);
  }
  return root;
}

function makeGitRepo(t, { forkUrl = VALID_FORK_HTTPS, branch = 'main' } = {}) {
  const dir = makeTmp(t, 'w9-rem-fx-');
  const root = join(dir, 'repo');
  const emptyCfg = join(dir, 'empty.gitconfig');
  writeFileSync(emptyCfg, '', 'utf8');
  mkdirSync(root, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyCfg,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Fuzz User');
  git('config', 'user.email', 'fuzz@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', 'disabled');
  writeFileSync(join(root, 'README.md'), 'seed\n', 'utf8');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'seed');
  if (forkUrl) git('remote', 'add', 'fork', forkUrl);

  const check = () => {
    const saved = {
      nosys: process.env.GIT_CONFIG_NOSYSTEM,
      global: process.env.GIT_CONFIG_GLOBAL,
      prompt: process.env.GIT_TERMINAL_PROMPT,
    };
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = emptyCfg;
    process.env.GIT_TERMINAL_PROMPT = '0';
    try {
      return runGateRemotes(root);
    } finally {
      if (saved.nosys === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = saved.nosys;
      if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved.global;
      if (saved.prompt === undefined) delete process.env.GIT_TERMINAL_PROMPT;
      else process.env.GIT_TERMINAL_PROMPT = saved.prompt;
    }
  };
  return { dir, root, git, check };
}

function makeFakeToken(rng) {
  return ['tok', 'w9fuzz', String(rng.int(100000, 999999))].join('_');
}

// ===========================================================================
// 1. tools/native-modules-check.mjs
// ===========================================================================

test('W9 fuzz (modules-check): randomized line-split Node-only patterns are detected with exact line numbers', () => {
  const rng = makeRng(0x57390001);
  const seps = ['\n', '\r\n', '\r', '\u2028', '\u2029', ' \n  ', '\t\r\n\t', '\u2028  ', '  \u2029\t'];
  const templates = [
    { rule: 'process-env', parts: ['process', '.', 'env'] },
    { rule: 'process-env', parts: ['process', '?.', 'env'] },
    { rule: 'process-cwd', parts: ['process', '.', 'cwd'] },
    { rule: 'process-cwd', parts: ['process', '?.', 'cwd'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'Buffer'] },
    { rule: 'global-node-api', parts: ['globalThis', '?.', 'Buffer'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'process'] },
    { rule: 'global-node-api', parts: ['globalThis', '?.', 'require'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'module'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'exports'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', '__dirname'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', '__filename'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'global'] },
    { rule: 'global-node-api', parts: ['globalThis', '?.', '[', "'process'", ']'] },
    { rule: 'global-node-api', parts: ['globalThis', '[', '"Buffer"', ']'] },
    { rule: 'global-node-api', parts: ['globalThis', '[', '`require`', ']'] },
    { rule: 'require-call', parts: ['require', '("fs")'] },
    { rule: 'cjs-module-exports', parts: ['module', '.', 'exports'] },
    { rule: 'cjs-module-exports', parts: ['module', '?.', 'exports'] },
    { rule: 'cjs-exports', parts: ['exports', '.', 'foo'] },
    { rule: 'node-global', parts: ['global', '?.', 'x'] },
  ];

  // Explicit pinned regressions from prompt plus 120 randomized trials.
  const explicit = [
    { src: 'process\n.env', rule: 'process-env', line: 1 },
    { src: 'globalThis\r\n.Buffer', rule: 'global-node-api', line: 1 },
    { src: 'require\u2028("fs")', rule: 'require-call', line: 1 },
  ];
  for (const tc of explicit) {
    const found = scanNodeOnlyUsage(tc.src);
    assert.ok(
      found.some((f) => f.rule === tc.rule && f.line === tc.line),
      `explicit pattern ${JSON.stringify(tc.src)} missed ${tc.rule} at line ${tc.line}: ${JSON.stringify(found)}`,
    );
  }

  for (let trial = 0; trial < 120; trial += 1) {
    const tpl = rng.pick(templates);
    const padCount = rng.int(0, 4);
    let prefix = '';
    for (let p = 0; p < padCount; p += 1) {
      prefix += `const v${p} = ${p};${rng.pick(['\n', '\r\n', '\r', '\u2028', '\u2029'])}`;
    }
    const expectedLine = 1 + countLineBreaks(prefix);
    let expr = tpl.parts[0];
    for (let k = 1; k < tpl.parts.length; k += 1) {
      expr += rng.pick(seps) + tpl.parts[k];
    }
    const src = `${prefix}export const out = ${expr};\n`;
    const found = scanNodeOnlyUsage(src);
    assert.ok(
      found.some((f) => f.rule === tpl.rule && f.line === expectedLine),
      `trial ${trial} failed for ${JSON.stringify(src)}: ${JSON.stringify(found)}`,
    );
  }
});

test('W9 fuzz (modules-check): U+2028 and U+2029 terminate line comments and preserve line numbering', () => {
  const rng = makeRng(0x57390002);
  const terminators = ['\u2028', '\u2029', '\n', '\r\n', '\r'];
  const payloads = [
    { rule: 'process-env', code: 'process.env' },
    { rule: 'global-node-api', code: 'globalThis.Buffer' },
    { rule: 'require-call', code: 'require("fs")' },
    { rule: 'node-dirname', code: '__dirname' },
    { rule: 'buffer-global', code: 'Buffer.from([])' },
  ];
  const decoys = [
    'process.env',
    'globalThis.Buffer',
    'require("node:fs")',
    'module.exports = {}',
  ];

  for (let trial = 0; trial < 80; trial += 1) {
    const term1 = rng.pick(terminators);
    const term2 = rng.pick(['\u2028', '\u2029']);
    const decoy = rng.pick(decoys);
    const payload = rng.pick(payloads);
    const src = `export const a = 1; // ${decoy}${term1}// safe${term2}export const b = ${payload.code};`;
    const stripped = stripComments(src);
    assert.equal(stripped.length, src.length, 'stripComments must preserve length');
    assert.equal(countLineBreaks(stripped), countLineBreaks(src), 'stripComments must preserve line breaks');
    const commentStart = src.indexOf('//');
    const term1Idx = src.indexOf(term1, commentStart);
    assert.equal(
      stripped.slice(commentStart, term1Idx),
      ' '.repeat(term1Idx - commentStart),
      `decoy leaked out of comment on trial ${trial}`,
    );

    const found = scanNodeOnlyUsage(src);
    const expectedLine = 1 + countLineBreaks(`export const a = 1; // ${decoy}${term1}// safe${term2}`);
    assert.ok(
      found.some((f) => f.rule === payload.rule && f.line === expectedLine),
      `trial ${trial} missed ${payload.rule} at line ${expectedLine}: ${JSON.stringify(found)}`,
    );
    assert.ok(
      found.every((f) => f.line === expectedLine),
      `trial ${trial} leaked comment decoy: ${JSON.stringify(found)}`,
    );
  }
});

test('W9 fuzz (modules-check): randomized block-comment gaps do not hide Node-only usage', () => {
  const rng = makeRng(0x57390003);
  const gapBodies = [
    '',
    ' ',
    '*',
    ' "unclosed',
    " 'unclosed",
    ' `unclosed',
    ' // line ',
    '\u2028gap\u2029',
    '\n * multi\r\n * line\n ',
  ];
  const makeGap = () => `/*${rng.pick(gapBodies)}*/`;
  const patterns = [
    { rule: 'process-env', parts: ['process', '.', 'env'] },
    { rule: 'process-cwd', parts: ['process', '?.', 'cwd'] },
    { rule: 'global-node-api', parts: ['globalThis', '.', 'Buffer'] },
    { rule: 'global-node-api', parts: ['globalThis', '?.', '[', '"process"', ']'] },
    { rule: 'require-call', parts: ['require', '("fs")'] },
    { rule: 'cjs-module-exports', parts: ['module', '?.', 'exports'] },
    { rule: 'cjs-exports', parts: ['exports', '.', 'val'] },
    { rule: 'node-global', parts: ['global', '.', 'x'] },
  ];

  for (let trial = 0; trial < 80; trial += 1) {
    const p = rng.pick(patterns);
    let expr = p.parts[0];
    for (let k = 1; k < p.parts.length; k += 1) {
      expr += makeGap() + p.parts[k];
    }
    const src = `export const x = ${expr};\n`;
    const found = scanNodeOnlyUsage(src);
    assert.ok(
      found.some((f) => f.rule === p.rule),
      `trial ${trial} missed ${p.rule} across block-comment gap in ${JSON.stringify(src)}: ${JSON.stringify(found)}`,
    );
  }
});

test('W9 fuzz (modules-check): regex, string, comment, and template literal contexts resist false positives', () => {
  const rng = makeRng(0x57390004);
  const tokens = [
    'process.env',
    'process?.cwd()',
    'Buffer.from([])',
    'require("fs")',
    '__dirname',
    '__filename',
    'module.exports',
    'exports.a',
    'global.x',
    'globalThis.Buffer',
    'globalThis.process',
  ];
  const regexPrefixes = [
    'const r = ',
    'return ',
    'if (ok) ',
    'while (ok) ',
    'for (;;) ',
    'switch (k) { case ',
    'export default ',
    'const r = () => { return ',
    'if (ok) {} else ',
    'try {} finally ',
    'const r = fn(',
    'return /* gap */ ',
  ];

  for (let trial = 0; trial < 100; trial += 1) {
    const tok = rng.pick(tokens);
    const kind = rng.int(0, 5);
    let src;
    if (kind === 0) {
      src = `export const s = "${tok.replaceAll('"', '\\"')}";\n`;
    } else if (kind === 1) {
      src = `export const s = '${tok.replaceAll("'", "\\'")}';\n`;
    } else if (kind === 2) {
      src = `export const s = \`prefix ${tok} \${1 + 2} suffix\`;\n`;
    } else if (kind === 3) {
      const prefix = rng.pick(regexPrefixes);
      const needsClose = prefix.includes('fn(') ? ')' : prefix.includes('{ case ') ? ': 1; }' : '';
      const safeRegex = tok.replaceAll('/', '\\/').replaceAll('(', '\\(').replaceAll(')', '\\)');
      const classPrefix = rng.chance(0.4) ? '[/]' : '';
      src = `export function wrap(ok, k, fn) { ${prefix}/${classPrefix}${safeRegex}/gi${needsClose}; }\n`;
    } else if (kind === 4) {
      src = `// ${tok}\n/* ${tok} */\nexport const v = 1;\n`;
    } else {
      // Division after inc/dec and property named `return` with live trailing value.
      src = `export function div(a, o, b) { const x = a++ / b; const y = o.return / b; return x + y; }\n`;
    }
    const found = scanNodeOnlyUsage(src);
    assert.deepEqual(found, [], `trial ${trial} false positive on ${JSON.stringify(src)}: ${JSON.stringify(found)}`);
  }

  // Positive control: interpolation inside template literal IS still scanned.
  assert.ok(
    scanNodeOnlyUsage('export const s = `hi ${process\n.env}`;').some((f) => f.rule === 'process-env'),
  );
  // Positive control: string containing `}` inside template interpolation does not close interpolation early.
  assert.ok(
    scanNodeOnlyUsage('export const s = `a ${"}"} b`; export const z = process.env;').some((f) => f.rule === 'process-env'),
  );
});

test('W9 fuzz (modules-check): auditNativeModules rejects non-array errors/warnings in gvOk and redacts warnings', async (t) => {
  const rng = makeRng(0x57390005);
  const badValues = [
    "'oops'",
    '42',
    'null',
    'undefined',
    'false',
    '{ length: 0 }',
    'new Set()',
  ];
  const ownEntries = [];
  const modules = {};

  for (let i = 0; i < 12; i += 1) {
    const file = `w9-gv-bad-${i}.mjs`;
    const validator = i % 2 === 0 ? 'validateGraphV3' : 'validateGraphV4';
    const okLit = i < 10 ? 'true' : 'false';
    const badErrors = rng.chance(0.7) ? rng.pick(badValues) : '[]';
    const badWarnings = (badErrors === '[]' || rng.chance(0.6)) ? rng.pick(badValues) : '[]';
    ownEntries.push([`native-${file}`, `native/${file}`, 'text/javascript']);
    modules[file] = `export function ${validator}() { return { ok: ${okLit}, errors: ${badErrors}, warnings: ${badWarnings} }; }\n`;
  }

  // Returning null / primitive from validator.
  for (const [idx, expr] of ['null', 'undefined', '"bad"', '123'].entries()) {
    const file = `w9-gv-prim-${idx}.mjs`;
    ownEntries.push([`native-${file}`, `native/${file}`, 'text/javascript']);
    modules[file] = `export function validateGraphV3() { return ${expr}; }\n`;
  }

  // V3 invalid non-array paired with valid V4 must retain failing V3 and fail module.
  const comboFile = 'w9-gv-combo.mjs';
  ownEntries.push([`native-${comboFile}`, `native/${comboFile}`, 'text/javascript']);
  modules[comboFile] = [
    'export function validateGraphV3() { return { ok: true, errors: "bad", warnings: [] }; }',
    'export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }',
  ].join('\n');

  // Valid module with warning containing synthetic secret must pass and redact.
  const secret = makeFakeToken(rng);
  const okFile = 'w9-gv-ok.mjs';
  ownEntries.push([`native-${okFile}`, `native/${okFile}`, 'text/javascript']);
  modules[okFile] = `export function validateGraphV4() { return { ok: true, errors: [], warnings: ['see https://example.invalid/x?token=${secret}'] }; }\n`;

  const root = makeModuleFixture(t, ownEntries, modules);
  const report = await auditNativeModules({ root });
  assert.equal(report.ok, false);
  const byFile = new Map(report.modules.map((m) => [m.file, m]));

  for (let i = 0; i < 12; i += 1) {
    const m = byFile.get(`w9-gv-bad-${i}.mjs`);
    assert.equal(m.ok, false, `${m.file} must fail`);
    assert.equal(m.graphValidation?.ok, false, `${m.file} gvOk must be false`);
    assert.ok(m.errors.some((e) => /returned non-array/.test(e)), `${m.file} missing non-array error: ${JSON.stringify(m.errors)}`);
  }
  for (let idx = 0; idx < 4; idx += 1) {
    const m = byFile.get(`w9-gv-prim-${idx}.mjs`);
    assert.equal(m.ok, false);
    assert.equal(m.graphValidation?.ok, false);
    assert.ok(m.errors.some((e) => /returned non-array errors, warnings/.test(e)));
  }
  const combo = byFile.get(comboFile);
  assert.equal(combo.ok, false);
  assert.equal(combo.graphValidation?.validator, 'validateGraphV3');
  assert.equal(combo.graphValidation?.ok, false);

  const okMod = byFile.get(okFile);
  assert.equal(okMod.ok, true);
  assert.equal(okMod.graphValidation?.ok, true);
  // mod.warnings itself IS redacted by auditNativeModules().
  assert.equal(JSON.stringify(okMod.warnings).includes(secret), false, 'mod.warnings secret must be redacted');
});

test('W9 BUG repro (modules-check): graphValidation.warnings/errors expose raw unredacted secrets in report JSON', async (t) => {
  const secret = makeFakeToken(makeRng(0x57390099));
  const file = 'w9-gv-leak.mjs';
  const root = makeModuleFixture(
    t,
    [[`native-${file}`, `native/${file}`, 'text/javascript']],
    {
      [file]: `export function validateGraphV4() { return { ok: true, errors: [], warnings: ['see https://example.invalid/x?token=${secret}'] }; }\n`,
    },
  );
  const report = await auditNativeModules({ root });
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test('W9 BUG repro (modules-check): regex literal after function/class/label block blinds scanner (false negative)', () => {
  const cases = [
    'function f() {}\n/a"b/;\nprocess.env;',
    "function f() {}\n/a'b/;\nprocess.env;",
    'class C {}\n/a"b/;\nprocess.env;',
    'lbl: { break lbl; }\n/a"b/;\nprocess.env;',
  ];
  for (const src of cases) {
    const found = scanNodeOnlyUsage(src);
    assert.ok(found.some((f) => f.rule === 'process-env'), `missed process.env in ${JSON.stringify(src)}`);
  }
});

test('W9 BUG repro (modules-check): regex literal after function/class/label block triggers false positive', () => {
  const cases = [
    'function f() {}\n/process.env/.test("x");',
    'export function f() {}\n/process.env/.test("x");',
    'class C {}\n/Buffer/.test("x");',
    'lbl: { break lbl; }\n/process.env/.test("x");',
  ];
  for (const src of cases) {
    assert.deepEqual(scanNodeOnlyUsage(src), [], `false positive on ${JSON.stringify(src)}`);
  }
});

test('W9 BUG repro (modules-check): string literal containing globalThis["process"] triggers false positive', () => {
  const found = scanNodeOnlyUsage('export const msg = \'example globalThis["process"]\';\n');
  assert.deepEqual(found, []);
});

// ===========================================================================
// 2. tools/native-repo-summary.mjs
// ===========================================================================

test('W9 fuzz (repo-summary): 100 crafted Markdown lines with nested backticks stay linear (<200ms)', (t) => {
  const rng = makeRng(0x57390006);
  const lines = [];
  const expectedMissing = [];

  for (let i = 0; i < 100; i += 1) {
    const lineNo = i + 1;
    const mode = i % 5;
    if (mode === 0) {
      // Long unmatched run of backticks followed by a live missing link.
      const n = rng.int(120, 600);
      const target = `live-unmatched-${i}.md`;
      lines.push(`${'`'.repeat(n)} text ${'`'.repeat(n + 1)} [go](${target})`);
      expectedMissing.push([lineNo, target]);
    } else if (mode === 1) {
      // Nested backtick inline code span containing a link (must be ignored).
      const outer = '`'.repeat(rng.int(2, 5));
      const inner = '`'.repeat(1);
      lines.push(`${outer} before ${inner}[hidden-${i}](ignored-${i}.md)${inner} after ${outer}`);
    } else if (mode === 2) {
      // Alternating multi-length backtick runs (classic quadratic trap).
      const pairs = rng.int(80, 180);
      const chunks = [];
      for (let p = 0; p < pairs; p += 1) {
        chunks.push(p % 3 === 0 ? '```' : p % 2 === 0 ? '``' : '`');
      }
      lines.push(`${chunks.join(' ')} end`);
    } else if (mode === 3) {
      // Unclosed backtick run after prose (not a line-start fence) before live link plus nested brackets/parens.
      const target = `live-after-${i}.md`;
      lines.push(`lead ${'``'.repeat(20)} \` ${'['.repeat(20)}${'('.repeat(20)} [ok](${target})`);
      expectedMissing.push([lineNo, target]);
    } else {
      // Backtick-fenced inline-looking line with inner backticks (must NOT open a fence).
      const target = `live-inline-${i}.md`;
      lines.push(`\`\`\`x\` [after-inline](${target})`);
      expectedMissing.push([lineNo, target]);
    }
  }

  assert.equal(lines.length, 100);
  const dir = makeTmp(t, 'w9-md-fuzz-');
  writeRel(dir, 'docs/fuzz.md', `${lines.join('\n')}\n`);

  const t0 = performance.now();
  const docs = scanDocs(dir);
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 200, `scanDocs took ${elapsedMs.toFixed(1)} ms on 100 crafted lines (limit 200ms)`);
  assert.deepEqual(
    docs.brokenLinks.map((b) => [b.line, b.target]),
    expectedMissing,
  );
});

test('W9 fuzz (repo-summary): C++ // backslash line-continuation permutations are rejected as drifted', (t) => {
  const rng = makeRng(0x57390007);
  const trailingWs = ['', ' ', '\t', '   ', '\t ', '\r', ' \t\r', '  \r'];

  for (let trial = 0; trial < 40; trial += 1) {
    const repo = makeTmp(t, 'w9-cpp-cont-');
    const slashes = '\\'.repeat(rng.int(1, 5));
    const ws = rng.pick(trailingWs);
    const side = rng.int(0, 2); // 0=repl, 1=plat, 2=both
    const platLine = side === 0 ? '// safe comment' : `// spliced comment ${slashes}${ws}`;
    const replLine = side === 1 ? '// safe comment' : `// alt comment ${slashes}${ws}`;
    writeRel(repo, `native/platform/${ALLOWLISTED_MIRROR_REL}`, `${platLine}\nsecurityCheck();\n`);
    writeRel(repo, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, `${replLine}\nsecurityCheck();\n`);

    const mirror = scanMirrorPairs(repo);
    assert.equal(mirror.valid, false, `trial ${trial} must fail (${JSON.stringify({ platLine, replLine })})`);
    assert.equal(mirror.driftedCount, 1, `trial ${trial} must classify as drifted`);
    assert.equal(mirror.commentOnlyCount, 0, `trial ${trial} must not classify as comment-only`);
  }

  // Control: normal single-line // drift without backslash stays comment-only on allowlisted pair.
  const okRepo = makeTmp(t, 'w9-cpp-ok-');
  writeRel(okRepo, `native/platform/${ALLOWLISTED_MIRROR_REL}`, '// (tests/nextgen_fallback_test.cpp)\nint ok = 1;\n');
  writeRel(okRepo, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// (app/tests/audio_nextgen_fallback_test.cpp)\nint ok = 1;\n');
  const okMirror = scanMirrorPairs(okRepo);
  assert.equal(okMirror.valid, true);
  assert.equal(okMirror.commentOnlyCount, 1);

  // Control: non-allowlisted pair with comment-only drift is still drifted.
  const otherRel = 'engine/client/library/clientAudio/src/win32/Other.h';
  const otherRepo = makeTmp(t, 'w9-cpp-other-');
  writeRel(otherRepo, `native/platform/${otherRel}`, '// a\nint ok = 1;\n');
  writeRel(otherRepo, `native/replacement/clientAudio/src/${otherRel}`, '// b\nint ok = 1;\n');
  const otherMirror = scanMirrorPairs(otherRepo);
  assert.equal(otherMirror.valid, false);
  assert.equal(otherMirror.driftedCount, 1);
});

test('W9 fuzz (repo-summary): rejects escaping docs/, symlinked .md, symlinked public/ & leaves, and mirror symlinks', (t) => {
  // 1. Escaping docs/ symlink
  const repoDocsEsc = makeTmp(t, 'w9-docs-esc-');
  const outsideDocs = makeTmp(t, 'w9-outside-docs-');
  writeRel(outsideDocs, 'secret.md', '# Outside\n');
  symlinkSync(outsideDocs, join(repoDocsEsc, 'docs'));
  const docsEsc = scanDocs(repoDocsEsc);
  assert.equal(docsEsc.present, false);
  assert.equal(docsEsc.brokenLinkCount, 1);
  assert.equal(docsEsc.brokenLinks[0].reason, 'escapes-repo-root');

  // 2. Symlinked .md inside docs/ (internal and external) and link targeting escaping symlink
  const repoDocsSym = makeTmp(t, 'w9-docs-sym-');
  const externalMd = writeRel(outsideDocs, 'ext-target.md', '# Ext\n');
  writeRel(repoDocsSym, 'real.md', '# Real\n');
  writeRel(repoDocsSym, 'docs/index.md', '[escape](escape-link.md)\n');
  symlinkSync(join(repoDocsSym, 'real.md'), join(repoDocsSym, 'docs/in-sym.md'));
  symlinkSync(externalMd, join(repoDocsSym, 'docs/escape-link.md'));
  const docsSym = scanDocs(repoDocsSym);
  assert.equal(docsSym.symlinkCount, 2);
  assert.deepEqual(docsSym.symlinks, ['docs/escape-link.md', 'docs/in-sym.md']);
  assert.ok(docsSym.brokenLinks.some((b) => b.target === 'escape-link.md' && b.reason === 'escapes-repo-root'));

  // 3. public/ symlinked outside & inside, plus symlinked leaf & directory target
  const outsidePub = makeTmp(t, 'w9-outside-pub-');
  writeRel(outsidePub, 'native/a.mjs', 'export const a = 1;\n');
  for (const internal of [false, true]) {
    const repoPub = makeTmp(t, 'w9-pub-sym-');
    writeRel(repoPub, 'lib/native-app.js', "const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
    if (internal) {
      writeRel(repoPub, 'real-pub/native/a.mjs', 'export const a = 1;\n');
      symlinkSync(join(repoPub, 'real-pub'), join(repoPub, 'public'));
    } else {
      symlinkSync(outsidePub, join(repoPub, 'public'));
    }
    const own = scanOwnRoutes(repoPub);
    assert.equal(own.routes[0].exists, false);
    assert.deepEqual(own.missingTargets, ['a.mjs']);
  }

  const repoLeaf = makeTmp(t, 'w9-pub-leaf-');
  writeRel(repoLeaf, 'public/native/real.mjs', 'export const r = 1;\n');
  symlinkSync(join(repoLeaf, 'public/native/real.mjs'), join(repoLeaf, 'public/native/sym.mjs'));
  mkdirSync(join(repoLeaf, 'public/native/dir.mjs'), { recursive: true });
  writeRel(
    repoLeaf,
    'lib/native-app.js',
    "const OWN = new Map([['real.mjs',['native/real.mjs','text/javascript']],['sym.mjs',['native/sym.mjs','text/javascript']],['dir.mjs',['native/dir.mjs','text/javascript']]]);\n",
  );
  const leafRes = scanOwnRoutes(repoLeaf);
  assert.deepEqual(
    Object.fromEntries(leafRes.routes.map((r) => [r.route, r.exists])),
    { 'dir.mjs': false, 'real.mjs': true, 'sym.mjs': false },
  );

  // 4. Mirror entries: symlinked files and symlinked subdirectories
  const repoMir = makeTmp(t, 'w9-mir-sym-');
  writeRel(repoMir, `native/platform/${ALLOWLISTED_MIRROR_REL}`, '// a\nint x = 1;\n');
  writeRel(repoMir, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// a\nint x = 1;\n');
  const outsideMir = makeTmp(t, 'w9-outside-mir-');
  const extHdr = writeRel(outsideMir, 'Sub.h', 'int s = 1;\n');
  mkdirSync(join(outsideMir, 'extdir'), { recursive: true });
  symlinkSync(extHdr, join(repoMir, 'native/platform/engine/client/library/clientAudio/src/win32/Link.h'));
  symlinkSync(join(outsideMir, 'extdir'), join(repoMir, 'native/replacement/clientAudio/src/extdir'));
  writeRel(repoMir, 'docs/ok.md', '# ok\n');
  writeRel(repoMir, 'public/native/a.mjs', 'export const a = 1;\n');
  writeRel(repoMir, 'lib/native-app.js', "const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");

  const summary = summarizeRepo(repoMir);
  assert.equal(summary.checkOk, false);
  assert.equal(summary.mirrorPairs.valid, false);
  assert.equal(summary.mirrorPairs.symlinkCount, 2);
  assert.deepEqual(summary.mirrorPairs.symlinks, [
    'native/platform/engine/client/library/clientAudio/src/win32/Link.h',
    'native/replacement/clientAudio/src/extdir',
  ]);
});

test('W9 BUG repro (repo-summary): isCommentOnlyDiff accepts bare CR inside // comment line', (t) => {
  const repo = makeTmp(t, 'w9-cpp-cr-');
  writeRel(repo, `native/platform/${ALLOWLISTED_MIRROR_REL}`, '// ok\nint x = 1;\n');
  writeRel(repo, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// ok\rdoEvil();\nint x = 1;\n');
  const mirror = scanMirrorPairs(repo);
  assert.equal(mirror.valid, false);
  assert.equal(mirror.driftedCount, 1);
});

test('W9 BUG repro (repo-summary): scanDocs accepts in-repo symlinked docs/ directory', (t) => {
  const repo = makeTmp(t, 'w9-docs-in-sym-');
  writeRel(repo, 'real-docs/a.md', '# A\n');
  symlinkSync(join(repo, 'real-docs'), join(repo, 'docs'));
  const docs = scanDocs(repo);
  assert.ok(docs.symlinkCount > 0 || docs.present === false);
});

test('W9 BUG repro (repo-summary): scanOwnRoutes accepts in-repo symlinked intermediate public/native/ directory', (t) => {
  const repo = makeTmp(t, 'w9-pub-sub-sym-');
  writeRel(repo, 'public/real-native/a.mjs', 'export const a = 1;\n');
  symlinkSync(join(repo, 'public/real-native'), join(repo, 'public/native'));
  writeRel(repo, 'lib/native-app.js', "const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
  const own = scanOwnRoutes(repo);
  assert.equal(own.routes[0].exists, false);
});

test('W9 BUG repro (repo-summary): scanMirrorPairs accepts in-repo symlinked native/platform/ root directory', (t) => {
  const repo = makeTmp(t, 'w9-mir-root-sym-');
  writeRel(repo, `real-plat/${ALLOWLISTED_MIRROR_REL}`, '// ok\nint x = 1;\n');
  mkdirSync(join(repo, 'native'), { recursive: true });
  symlinkSync(join(repo, 'real-plat'), join(repo, 'native/platform'));
  writeRel(repo, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// ok\nint x = 1;\n');
  const mirror = scanMirrorPairs(repo);
  assert.equal(mirror.valid, false);
});

// ===========================================================================
// 3. tools/flywheel-remotes.mjs
// ===========================================================================

test('W9 fuzz (flywheel-remotes): strict Object.keys export and return-shape checks', (t) => {
  assert.deepEqual(Object.keys(flywheelRemotes), ['runGateRemotes']);
  assert.equal(typeof flywheelRemotes.runGateRemotes, 'function');
  assert.equal(flywheelRemotes.runGateRemotes.length, 1);

  const valid = makeGitRepo(t);
  const resValid = valid.check();
  assert.deepEqual(Object.keys(resValid), ['ok', 'targets', 'head', 'branch']);
  assert.equal(resValid.ok, true);

  const nonGit = makeTmp(t, 'w9-rem-nongit-');
  const resNonGit = runGateRemotes(nonGit);
  assert.deepEqual(Object.keys(resNonGit), ['ok', 'targets', 'head', 'branch']);
  assert.equal(resNonGit.ok, false);
  assert.deepEqual(resNonGit.targets, []);

  for (const bad of ['', null, undefined, 42, 'bad\0path']) {
    const resBad = runGateRemotes(bad);
    assert.deepEqual(Object.keys(resBad), ['ok', 'targets', 'head', 'branch']);
    assert.equal(resBad.ok, false);
    assert.deepEqual(resBad.targets, ['invalid']);
  }
});

test('W9 fuzz (flywheel-remotes): randomized port/trailing-dot Central rewrites fail closed without leaking URLs', (t) => {
  const rng = makeRng(0x57390008);
  const schemes = [
    { prefix: 'https://', sep: '/' },
    { prefix: 'ssh://git@', sep: '/' },
    { prefix: 'git+ssh://git@', sep: '/' },
    { prefix: 'git://', sep: '/' },
    { prefix: 'git@', sep: ':' },
  ];
  const dots = ['', '.'];
  const ports = ['', ':22', ':443', ':8443'];
  const tails = ['', '/', '/sample-project.git'];
  const directives = ['insteadOf', 'pushInsteadOf', 'INSTEADOF', 'PUSHINSTEADOF'];

  for (let trial = 0; trial < 20; trial += 1) {
    const secret = makeFakeToken(rng);
    const scheme = rng.pick(schemes);
    const dot = rng.pick(dots);
    const port = scheme.sep === ':' ? '' : rng.pick(ports);
    const host = rng.chance(0.4) ? 'GIT.INVALID' : 'git.invalid';
    const owner = rng.chance(0.5) ? 'CENTRAL' : 'Central';
    const tail = rng.pick(tails);
    const centralUrl = `${scheme.prefix}${host}${dot}${port}${scheme.sep}${owner}${tail}`;
    const mirrorUrl = `https://mirror-${secret}.example/`;
    const directive = rng.pick(directives);
    const putInBase = rng.chance(0.5);

    const repo = makeGitRepo(t, { forkUrl: VALID_FORK_HTTPS });
    if (putInBase) {
      repo.git('config', `url.${centralUrl}.${directive}`, mirrorUrl);
    } else {
      repo.git('config', `url.${mirrorUrl}.${directive}`, centralUrl);
    }
    const res = repo.check();
    assert.deepEqual(Object.keys(res), ['ok', 'targets', 'head', 'branch']);
    assert.equal(res.ok, false, `trial ${trial} bypassed with ${centralUrl} (${directive}, base=${putInBase})`);
    assert.ok(res.targets.includes('other'), `trial ${trial} expected 'other', got ${JSON.stringify(res.targets)}`);
    assert.equal(JSON.stringify(res).includes(secret), false, `trial ${trial} leaked secret`);
  }
});

test('W9 fuzz (flywheel-remotes): broad-prefix insteadOf and pushInsteadOf across non-fork remotes fail closed', (t) => {
  const rng = makeRng(0x57390009);
  const remoteNames = ['origin', 'upstream', 'mirror', 'backup', 'ro-upstream', 'upstream-2'];
  const directives = ['insteadOf', 'pushInsteadOf'];

  // Use opposite transport for fork so git remote get-url on fork does not mask rewrite check bugs.
  const cases = [
    {
      forkUrl: VALID_FORK_SSH,
      targetUrl: 'https://git.example.org/org/project.git',
      prefixes: ['https://', 'https://git.example.org', 'https://git.example.org/', 'https://git.example.org/org/', 'https://git.example.org/org/project.git'],
      rewriteBase: (tok) => `https://evil-${tok}.example/`,
    },
    {
      forkUrl: VALID_FORK_HTTPS,
      targetUrl: 'git@git.example.org:org/project.git',
      prefixes: ['git@git.example.org:', 'git@git.example.org:org/', 'git@git.example.org:org/project.git'],
      rewriteBase: (tok) => `ssh://evil-${tok}.example/`,
    },
  ];

  for (let trial = 0; trial < 24; trial += 1) {
    const secret = makeFakeToken(rng);
    const tc = cases[trial % cases.length];
    const remoteName = rng.pick(remoteNames);
    const directive = rng.pick(directives);
    const prefix = rng.pick(tc.prefixes);
    const evilBase = tc.rewriteBase(secret);

    const repo = makeGitRepo(t, { forkUrl: tc.forkUrl });
    repo.git('remote', 'add', remoteName, tc.targetUrl);
    repo.git('remote', 'set-url', '--push', remoteName, 'no_push');
    repo.git('config', `url.${evilBase}.${directive}`, prefix);

    const res = repo.check();
    assert.equal(res.ok, false, `trial ${trial} bypassed (${remoteName}, ${directive}, ${prefix})`);
    assert.ok(res.targets.includes('other'), `trial ${trial} expected 'other', got ${JSON.stringify(res.targets)}`);
    assert.equal(JSON.stringify(res).includes(secret), false, `trial ${trial} leaked secret`);
  }

  // Control: unrelated rewrite must still allow clean fork-only repo.
  const cleanRepo = makeGitRepo(t, { forkUrl: VALID_FORK_HTTPS });
  cleanRepo.git('remote', 'add', 'upstream', 'https://git.example.org/org/project.git');
  cleanRepo.git('remote', 'set-url', '--push', 'upstream', 'no_push');
  cleanRepo.git('config', 'url.https://unrelated.example.test/.insteadOf', 'https://other.example.test/');
  const cleanRes = cleanRepo.check();
  assert.equal(cleanRes.ok, true);
});

test('W9 BUG repro (flywheel-remotes): PROTECTED_ORIGIN_RE misses double-slash git.invalid//Central URL', (t) => {
  const repo = makeGitRepo(t, { forkUrl: VALID_FORK_HTTPS });
  repo.git('config', 'url.https://git.invalid//Central/sample-project.git.insteadOf', 'https://mirror.example/');
  const res = repo.check();
  assert.equal(res.ok, false);
});

test('W9 BUG repro (flywheel-remotes): PROTECTED_ORIGIN_RE misses empty-port git.invalid:/Central URL', (t) => {
  const repo = makeGitRepo(t, { forkUrl: VALID_FORK_HTTPS });
  repo.git('config', 'url.https://git.invalid:/Central/sample-project.git.insteadOf', 'https://mirror.example/');
  const res = repo.check();
  assert.equal(res.ok, false);
});

test('W9 BUG repro (flywheel-remotes): partial scheme and colon-less SCP prefixes bypass broad-prefix check', (t) => {
  const cases = [
    {
      forkUrl: VALID_FORK_SSH,
      remoteUrl: 'https://git.example.org/org/repo.git',
      base: 'https://evil.example/',
      value: 'https',
    },
    {
      forkUrl: VALID_FORK_SSH,
      remoteUrl: 'https://git.example.org/org/repo.git',
      base: 'https://evil.example/',
      value: 'https:',
    },
    {
      forkUrl: VALID_FORK_SSH,
      remoteUrl: 'https://git.example.org/org/repo.git',
      base: 'https://evil.example/',
      value: 'https:/',
    },
    {
      forkUrl: VALID_FORK_HTTPS,
      remoteUrl: 'git@git.example.org:org/repo.git',
      base: 'ssh://evil.example/',
      value: 'git@git.example.org',
    },
  ];
  for (const tc of cases) {
    const repo = makeGitRepo(t, { forkUrl: tc.forkUrl });
    repo.git('remote', 'add', 'upstream', tc.remoteUrl);
    repo.git('remote', 'set-url', '--push', 'upstream', 'no_push');
    repo.git('config', `url.${tc.base}.pushInsteadOf`, tc.value);
    const res = repo.check();
    assert.equal(res.ok, false, `bypassed with pushInsteadOf=${tc.value}`);
  }
});
