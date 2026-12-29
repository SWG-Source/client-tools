import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditNativeModules, scanNodeOnlyUsage, stripComments } from '../tools/native-modules-check.mjs';

const CLI_PATH = fileURLToPath(new URL('../tools/native-modules-check.mjs', import.meta.url));

function makeTmp(t, prefix = 'w8-mod-check-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFixture(t, { ownEntries = [], modules = {} } = {}) {
  const root = makeTmp(t);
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

function runNode(scriptPath, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [scriptPath, ...args],
      { cwd, encoding: 'utf8', timeout: 15000 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        resolve({ status: err ? err.code : 0, stdout, stderr });
      },
    );
  });
}

test('W8-1: rejects symlinked or escaping public/, public/native/, and lib/ directories', async t => {
  const outside = makeTmp(t, 'w8-outside-');
  mkdirSync(join(outside, 'native'), { recursive: true });
  writeFileSync(join(outside, 'native', 'a.mjs'), 'export const a = 1;\n');
  writeFileSync(
    join(outside, 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );

  // Escaping lib/
  const badLibRoot = makeTmp(t, 'w8-badlib-');
  mkdirSync(join(badLibRoot, 'public', 'native'), { recursive: true });
  symlinkSync(outside, join(badLibRoot, 'lib'));
  await assert.rejects(() => auditNativeModules({ root: badLibRoot }), /lib\/ escapes repository root/);

  // In-repo symlinked lib/
  const symInLibRoot = makeTmp(t, 'w8-inlib-');
  mkdirSync(join(symInLibRoot, 'real-lib'), { recursive: true });
  writeFileSync(
    join(symInLibRoot, 'real-lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  mkdirSync(join(symInLibRoot, 'public', 'native'), { recursive: true });
  symlinkSync(join(symInLibRoot, 'real-lib'), join(symInLibRoot, 'lib'));
  await assert.rejects(() => auditNativeModules({ root: symInLibRoot }), /lib\/ must not be a symlink/);

  // Escaping public/
  const badPublicRoot = makeTmp(t, 'w8-badpub-');
  mkdirSync(join(badPublicRoot, 'lib'), { recursive: true });
  writeFileSync(
    join(badPublicRoot, 'lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  symlinkSync(outside, join(badPublicRoot, 'public'));
  await assert.rejects(() => auditNativeModules({ root: badPublicRoot }), /public\/ escapes repository root/);

  // In-repo symlinked public/
  const symInPubRoot = makeTmp(t, 'w8-inpub-');
  mkdirSync(join(symInPubRoot, 'lib'), { recursive: true });
  writeFileSync(
    join(symInPubRoot, 'lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  mkdirSync(join(symInPubRoot, 'real-pub', 'native'), { recursive: true });
  symlinkSync(join(symInPubRoot, 'real-pub'), join(symInPubRoot, 'public'));
  await assert.rejects(() => auditNativeModules({ root: symInPubRoot }), /public\/ must not be a symlink/);

  // Escaping public/native/
  const badNativeRoot = makeTmp(t, 'w8-badnat-');
  mkdirSync(join(badNativeRoot, 'lib'), { recursive: true });
  mkdirSync(join(badNativeRoot, 'public'), { recursive: true });
  writeFileSync(
    join(badNativeRoot, 'lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  symlinkSync(join(outside, 'native'), join(badNativeRoot, 'public', 'native'));
  await assert.rejects(() => auditNativeModules({ root: badNativeRoot }), /public\/native\/ escapes repository root/);

  // In-repo symlinked public/native/
  const symInNatRoot = makeTmp(t, 'w8-innat-');
  mkdirSync(join(symInNatRoot, 'lib'), { recursive: true });
  writeFileSync(
    join(symInNatRoot, 'lib', 'native-app.js'),
    "const OWN = new Map([['native-a.mjs', ['native/a.mjs', 'text/javascript']]]);\n",
  );
  mkdirSync(join(symInNatRoot, 'public'), { recursive: true });
  mkdirSync(join(symInNatRoot, 'real-native'), { recursive: true });
  symlinkSync(join(symInNatRoot, 'real-native'), join(symInNatRoot, 'public', 'native'));
  await assert.rejects(() => auditNativeModules({ root: symInNatRoot }), /public\/native\/ must not be a symlink/);

  // Valid symlinked --root itself continues to work.
  const validRoot = makeFixture(t, {
    ownEntries: [['native-ok.mjs', 'native/ok.mjs']],
    modules: { 'ok.mjs': 'export const ok = true;\n' },
  });
  const symRoot = join(makeTmp(t, 'w8-symroot-'), 'link');
  symlinkSync(validRoot, symRoot);
  const report = await auditNativeModules({ root: symRoot, strict: true });
  assert.equal(report.ok, true);
  assert.equal(report.passedCount, 1);
});

test('W8-2: explicitly detects and fails on symlinked .mjs files in public/native/', async t => {
  const outside = makeTmp(t, 'w8-symmod-out-');
  const outsideFile = join(outside, 'evil.mjs');
  writeFileSync(outsideFile, 'export const evil = true;\n');

  const root = makeFixture(t, {
    ownEntries: [
      ['native-esc.mjs', 'native/esc.mjs'],
      ['native-in.mjs', 'native/in.mjs'],
      ['native-dang.mjs', 'native/dang.mjs'],
      ['native-ok.mjs', 'native/ok.mjs'],
    ],
    modules: {
      'ok.mjs': 'export const ok = true;\n',
    },
  });
  const inRepoTarget = join(root, 'target.mjs');
  writeFileSync(inRepoTarget, 'export const inside = true;\n');

  symlinkSync(outsideFile, join(root, 'public', 'native', 'esc.mjs'));
  symlinkSync(inRepoTarget, join(root, 'public', 'native', 'in.mjs'));
  symlinkSync(join(root, 'does-not-exist.mjs'), join(root, 'public', 'native', 'dang.mjs'));

  for (const strict of [false, true]) {
    const report = await auditNativeModules({ root, strict });
    assert.equal(report.ok, false);
    assert.equal(report.moduleCount, 4);
    assert.equal(report.passedCount, 1);
    assert.equal(report.failedCount, 3);

    const esc = report.modules.find(m => m.file === 'esc.mjs');
    assert.equal(esc.ok, false);
    assert.equal(esc.imported, false);
    assert.ok(esc.errors.some(e => /Symlinked module escapes repository root/.test(e)));

    const inside = report.modules.find(m => m.file === 'in.mjs');
    assert.equal(inside.ok, false);
    assert.equal(inside.imported, false);
    assert.ok(inside.errors.some(e => /Symlinked module not permitted/.test(e)));

    const dang = report.modules.find(m => m.file === 'dang.mjs');
    assert.equal(dang.ok, false);
    assert.equal(dang.imported, false);
    assert.ok(dang.errors.some(e => /Symlinked module not permitted/.test(e)));
  }
});

test('W8-3: skips dynamic import when static, registration, encoding, or symlink checks fail', async t => {
  const flagKey = '__w8_modules_check_should_not_execute__';
  globalThis[flagKey] = [];
  t.after(() => { delete globalThis[flagKey]; });

  const outside = makeTmp(t, 'w8-noexec-out-');
  const outsideMod = join(outside, 'sym.mjs');
  writeFileSync(outsideMod, `globalThis.${flagKey}.push('sym'); export const x = 1;\n`);

  const root = makeFixture(t, {
    ownEntries: [
      ['native-node.mjs', 'native/node.mjs'],
      ['native-badutf8.mjs', 'native/badutf8.mjs'],
      ['native-sym.mjs', 'native/sym.mjs'],
      ['native-clean.mjs', 'native/clean.mjs'],
    ],
    modules: {
      'unreg.mjs': `globalThis.${flagKey}.push('unreg'); export const x = 1;\n`,
      'node.mjs': `globalThis.${flagKey}.push('node'); export const e = process\n.env;\n`,
      'clean.mjs': 'export const ok = true;\n',
    },
  });
  writeFileSync(
    join(root, 'public', 'native', 'badutf8.mjs'),
    Buffer.concat([
      Buffer.from(`globalThis.${flagKey}.push('badutf8'); // `),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('\nexport const x = 1;\n'),
    ]),
  );
  symlinkSync(outsideMod, join(root, 'public', 'native', 'sym.mjs'));

  const report = await auditNativeModules({ root, strict: true });
  assert.equal(report.ok, false);
  assert.deepEqual(globalThis[flagKey], [], 'invalid/untrusted modules must never execute');

  for (const name of ['unreg.mjs', 'node.mjs', 'badutf8.mjs', 'sym.mjs']) {
    const mod = report.modules.find(m => m.file === name);
    assert.ok(mod, `expected ${name} in report`);
    assert.equal(mod.ok, false, name);
    assert.equal(mod.imported, false, `${name} must not be imported`);
    assert.equal(mod.importError, null, `${name} should not have importError`);
  }
  const clean = report.modules.find(m => m.file === 'clean.mjs');
  assert.equal(clean.ok, true);
  assert.equal(clean.imported, true);
});

test('W8-4: scanNodeOnlyUsage catches line-split expressions and stops // comments on all ECMAScript line terminators', () => {
  const multiline = [
    'const a = process',
    '  .env;',
    'const b = require',
    '  ("fs");',
    'const c = module',
    '  .',
    '  exports;',
    'const d = globalThis',
    "  ['Buffer'];",
    'const e = process /* gap */ .cwd();',
  ].join('\n');
  const multiFindings = scanNodeOnlyUsage(multiline);
  assert.deepEqual(
    multiFindings.map(f => [f.rule, f.line]),
    [
      ['process-env', 1],
      ['require-call', 3],
      ['cjs-module-exports', 5],
      ['global-node-api', 8],
      ['process-cwd', 10],
    ],
  );

  // // comments must terminate on \n, \r, \u2028, and \u2029.
  const commentCases = [
    ['LF', '// note\nprocess.env.A;\n', 'process-env', 2],
    ['CR', '// note\rrequire("fs");\r', 'require-call', 2],
    ['LS', '// note\u2028Buffer.from("x");\u2028', 'buffer-global', 2],
    ['PS', '// note\u2029__dirname;\u2029', 'node-dirname', 2],
  ];
  for (const [label, src, rule, line] of commentCases) {
    const findings = scanNodeOnlyUsage(src);
    assert.deepEqual(
      findings.map(f => [f.rule, f.line]),
      [[rule, line]],
      `${label} terminator should expose token on line ${line}`,
    );
    assert.match(stripComments(src), /\S/, `${label}: stripComments should keep code after terminator`);
  }

  // CRLF counts as a single line break.
  const crlf = 'const ok = 1;\r\nconst bad = process\r\n.env;\r\n';
  assert.deepEqual(
    scanNodeOnlyUsage(crlf).map(f => [f.rule, f.line]),
    [['process-env', 2]],
  );
});

test('W8-5: gvOk requires errors and warnings to be arrays for validateGraphV3 and validateGraphV4', async t => {
  const cases = [
    ['v3-err-str', 'validateGraphV3', "{ ok: true, errors: 'oops', warnings: [] }", false],
    ['v3-warn-null', 'validateGraphV3', '{ ok: true, errors: [], warnings: null }', false],
    ['v3-missing', 'validateGraphV3', '{ ok: true }', false],
    ['v4-err-obj', 'validateGraphV4', '{ ok: true, errors: {}, warnings: [] }', false],
    ['v4-warn-num', 'validateGraphV4', '{ ok: true, errors: [], warnings: 0 }', false],
    ['v4-null-ret', 'validateGraphV4', 'null', false],
    ['v4-valid', 'validateGraphV4', '{ ok: true, errors: [], warnings: [] }', true],
  ];
  const ownEntries = cases.map(([name]) => [`native-${name}.mjs`, `native/${name}.mjs`]);
  const modules = Object.fromEntries(
    cases.map(([name, fn, ret]) => [`${name}.mjs`, `export function ${fn}() { return ${ret}; }\n`]),
  );
  const root = makeFixture(t, { ownEntries, modules });
  const report = await auditNativeModules({ root, strict: true });
  assert.equal(report.ok, false);

  for (const [name, fn, , expectedOk] of cases) {
    const mod = report.modules.find(m => m.file === `${name}.mjs`);
    assert.ok(mod, name);
    assert.equal(mod.ok, expectedOk, `${name} mod.ok`);
    assert.equal(mod.graphValidation.validator, fn, `${name} validator`);
    assert.equal(mod.graphValidation.ok, expectedOk, `${name} graphValidation.ok`);
    assert.ok(Array.isArray(mod.graphValidation.errors), `${name} normalized errors array`);
    assert.ok(Array.isArray(mod.graphValidation.warnings), `${name} normalized warnings array`);
    if (!expectedOk) {
      assert.ok(mod.errors.length > 0, `${name} should report error`);
    }
  }
});

test('W8-6: symlink-safe isMain executes CLI when invoked through a symlink', async t => {
  const src = readFileSync(CLI_PATH, 'utf8');
  assert.match(src, /const isMain = import\.meta\.main \?\?/);
  assert.match(src, /realpathSync\(resolve\(process\.argv\[1\]\)\) === realpathSync\(fileURLToPath\(import\.meta\.url\)\)/);

  const linkDir = makeTmp(t, 'w8-ismain-');
  const linkPath = join(linkDir, 'check-link.mjs');
  symlinkSync(CLI_PATH, linkPath);

  const root = makeFixture(t, {
    ownEntries: [['native-ok.mjs', 'native/ok.mjs']],
    modules: { 'ok.mjs': 'export const ok = true;\n' },
  });

  const helpRes = await runNode(linkPath, ['--help'], linkDir);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage: node tools\/native-modules-check\.mjs/);

  const jsonRes = await runNode(linkPath, ['--json', '--strict', '--root', root], linkDir);
  assert.equal(jsonRes.status, 0, jsonRes.stderr || jsonRes.stdout);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.passedCount, 1);
});
