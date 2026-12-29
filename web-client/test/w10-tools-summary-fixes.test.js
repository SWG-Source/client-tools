import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatMarkdownSummary,
  scanDocs,
  scanMirrorPairs,
  scanOwnRoutes,
  stripComments as summaryStripComments,
  summarizeRepo,
} from '../tools/native-repo-summary.mjs';
import {
  auditNativeModules,
  scanNodeOnlyUsage,
} from '../tools/native-modules-check.mjs';
import { bytes as envBytes, fixture as envFixture } from '../tools/native-environment-fixture.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ALLOWLISTED_MIRROR_REL = 'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h';

function makeTmp(t, prefix = 'w10-tools-') {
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

function makeBaseRepo(t, prefix = 'w10-repo-') {
  const root = makeTmp(t, prefix);
  writeRel(root, 'docs/index.md', '# Ok\n');
  writeRel(root, 'public/native/mod.mjs', 'export const ok = 1;\n');
  writeRel(root, 'test/sample.test.js', 'export {};\n');
  writeRel(root, 'tools/tool.mjs', 'export {};\n');
  writeRel(root, 'lib/native-app.js', "export const OWN = new Map([['native-mod.mjs', ['native/mod.mjs', 'text/javascript']]]);\n");
  writeRel(root, `native/platform/${ALLOWLISTED_MIRROR_REL}`, '// ok\nint x = 1;\n');
  writeRel(root, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// ok\nint x = 1;\n');
  return root;
}

// ===========================================================================
// 1. tools/native-repo-summary.mjs
// ===========================================================================

test('W10 repo-summary: listFilesBySuffix rejects symlinked dirs, intermediate dirs, and symlinked files', (t) => {
  const root = makeBaseRepo(t, 'w10-list-');
  const outside = makeTmp(t, 'w10-list-out-');
  writeRel(outside, 'secret.mjs', 'export const s = 1;\n');
  writeRel(outside, 'secret.test.js', 'export {};\n');

  // Symlinked file inside public/native, test, tools must be ignored.
  symlinkSync(join(outside, 'secret.mjs'), join(root, 'public/native/link.mjs'));
  symlinkSync(join(outside, 'secret.test.js'), join(root, 'test/link.test.js'));
  symlinkSync(join(outside, 'secret.mjs'), join(root, 'tools/link.mjs'));

  const s1 = summarizeRepo(root);
  assert.deepEqual(s1.publicNativeModules.files, ['mod.mjs']);
  assert.equal(s1.publicNativeModules.count, 1);
  assert.equal(s1.tests.count, 1);
  assert.deepEqual(s1.tools.files, ['tool.mjs']);
  assert.equal(s1.tools.count, 1);

  // Symlinked directory (in-repo and external) must report present: false, count: 0.
  const rootSymDir = makeBaseRepo(t, 'w10-list-dir-');
  rmSync(join(rootSymDir, 'tools'), { recursive: true, force: true });
  writeRel(rootSymDir, 'real-tools/a.mjs', 'export {};\n');
  symlinkSync(join(rootSymDir, 'real-tools'), join(rootSymDir, 'tools'));

  rmSync(join(rootSymDir, 'public'), { recursive: true, force: true });
  writeRel(rootSymDir, 'real-public/native/a.mjs', 'export {};\n');
  symlinkSync(join(rootSymDir, 'real-public'), join(rootSymDir, 'public'));

  rmSync(join(rootSymDir, 'test'), { recursive: true, force: true });
  symlinkSync(outside, join(rootSymDir, 'test'));

  const s2 = summarizeRepo(rootSymDir);
  assert.equal(s2.tools.present, false);
  assert.equal(s2.tools.count, 0);
  assert.equal(s2.publicNativeModules.present, false);
  assert.equal(s2.publicNativeModules.count, 0);
  assert.equal(s2.tests.present, false);
  assert.equal(s2.tests.count, 0);
});

test('W10 repo-summary: scanOwnRoutes rejects symlinked lib/ and native-app.js and handles unreadable/invalid UTF-8', (t) => {
  // Symlinked lib/ (in-repo).
  const rootLibSym = makeTmp(t, 'w10-own-lib-');
  writeRel(rootLibSym, 'real-lib/native-app.js', "export const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
  symlinkSync(join(rootLibSym, 'real-lib'), join(rootLibSym, 'lib'));
  assert.equal(scanOwnRoutes(rootLibSym).present, false);

  // In-repo symlinked lib/native-app.js.
  const rootFileSym = makeTmp(t, 'w10-own-file-');
  writeRel(rootFileSym, 'real-app.js', "export const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
  mkdirSync(join(rootFileSym, 'lib'), { recursive: true });
  symlinkSync(join(rootFileSym, 'real-app.js'), join(rootFileSym, 'lib/native-app.js'));
  assert.equal(scanOwnRoutes(rootFileSym).present, false);

  // Directory at lib/native-app.js.
  const rootDirApp = makeTmp(t, 'w10-own-dir-');
  mkdirSync(join(rootDirApp, 'lib/native-app.js'), { recursive: true });
  assert.equal(scanOwnRoutes(rootDirApp).present, false);

  // Invalid UTF-8 in lib/native-app.js returns clean error state without throwing.
  const rootBadUtf8 = makeTmp(t, 'w10-own-utf8-');
  mkdirSync(join(rootBadUtf8, 'lib'), { recursive: true });
  writeFileSync(join(rootBadUtf8, 'lib/native-app.js'), Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0xff]));
  const resUtf8 = scanOwnRoutes(rootBadUtf8);
  assert.equal(resUtf8.present, false);
  assert.equal(resUtf8.count, 0);
  assert.equal(resUtf8.error, 'unreadable-or-invalid-utf8');

  // Oversized lib/native-app.js returns clean error state without throwing.
  const rootBig = makeTmp(t, 'w10-own-big-');
  mkdirSync(join(rootBig, 'lib'), { recursive: true });
  writeFileSync(join(rootBig, 'lib/native-app.js'), Buffer.alloc(8 * 1024 * 1024 + 16, 0x20));
  const resBig = scanOwnRoutes(rootBig);
  assert.equal(resBig.present, false);
  assert.equal(resBig.error, 'unreadable-or-invalid-utf8');
});

test('W10 repo-summary: isMain executes CLI cleanly when invoked through a symlink', (t) => {
  const dir = makeTmp(t, 'w10-ismain-');
  const repo = makeBaseRepo(t, 'w10-ismain-repo-');
  const link = join(dir, 'summary-link.mjs');
  symlinkSync(join(REPO_ROOT, 'tools/native-repo-summary.mjs'), link);

  const res = spawnSync(process.execPath, [link, '--json', '--root', repo], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.checkOk, true);
  assert.equal(parsed.counts.ownRoutes, 1);
});

test('W10 repo-summary: scanMirrorPairs reports dangling root symlinks and handles unreadable files', (t) => {
  // Dangling symlink at native/platform.
  const r1 = makeTmp(t, 'w10-mir-dangling-plat-');
  mkdirSync(join(r1, 'native'), { recursive: true });
  symlinkSync(join(r1, 'does-not-exist-plat'), join(r1, 'native/platform'));
  mkdirSync(join(r1, 'native/replacement'), { recursive: true });
  const m1 = scanMirrorPairs(r1);
  assert.equal(m1.valid, false);
  assert.equal(m1.symlinkCount, 1);
  assert.deepEqual(m1.symlinks, ['native/platform']);

  // Dangling symlink at native/.
  const r2 = makeTmp(t, 'w10-mir-dangling-native-');
  symlinkSync(join(r2, 'does-not-exist-native'), join(r2, 'native'));
  const m2 = scanMirrorPairs(r2);
  assert.equal(m2.valid, false);
  assert.equal(m2.symlinkCount, 1);
  assert.deepEqual(m2.symlinks, ['native']);

  // Oversized mirror file does not crash scanMirrorPairs.
  const r3 = makeTmp(t, 'w10-mir-big-');
  writeRel(r3, `native/platform/${ALLOWLISTED_MIRROR_REL}`, Buffer.alloc(8 * 1024 * 1024 + 16, 0x61));
  writeRel(r3, `native/replacement/clientAudio/src/${ALLOWLISTED_MIRROR_REL}`, '// ok\n');
  const m3 = scanMirrorPairs(r3);
  assert.equal(m3.valid, false);
  assert.equal(m3.driftedCount, 1);
  assert.equal(m3.drifted[0].reason, 'unreadable-or-too-large');
  assert.equal(m3.pairs[0].status, 'unreadable');
});

test('W10 repo-summary: scanDocs and formatMarkdownSummary redact secrets in brokenLinks[].target', (t) => {
  const root = makeBaseRepo(t, 'w10-redact-docs-');
  const tok = ['tok', 'w10secret', '987654'].join('_');
  const pw = ['pw', 'w10pass', '123456'].join('_');
  writeRel(
    root,
    'docs/leaks.md',
    [
      `[q](missing.md?token=${tok})`,
      `[f](ftp://alice:${pw}@example.invalid/doc.md)`,
      `[p](file:///etc/private/${tok}.md)`,
    ].join('\n') + '\n',
  );
  const docs = scanDocs(root);
  assert.equal(docs.brokenLinkCount, 3);
  const json = JSON.stringify(docs.brokenLinks);
  assert.equal(json.includes(tok), false, json);
  assert.equal(json.includes(pw), false, json);

  // Also test formatMarkdownSummary redacts even if handed an unredacted item directly.
  const summary = summarizeRepo(root);
  summary.docs.brokenLinks.push({
    file: 'docs/manual.md',
    line: 1,
    target: `other.md?api_key=${tok}`,
    reason: 'missing-target',
  });
  const md = formatMarkdownSummary(summary);
  assert.equal(md.includes(tok), false);
  assert.equal(md.includes(pw), false);
});

test('W10 repo-summary: stripComments handles CR, U+2028, and U+2029 line terminators', () => {
  for (const term of ['\r', '\u2028', '\u2029']) {
    const src = `// secret comment${term}export const keep = 1;`;
    const out = summaryStripComments(src);
    assert.equal(out.length, src.length);
    assert.ok(out.includes('export const keep = 1;'), `code lost after ${JSON.stringify(term)}: ${JSON.stringify(out)}`);
    assert.ok(!out.includes('secret'), `comment leaked before ${JSON.stringify(term)}`);

    const blk = `/* line1${term}line2 */const ok = 2;`;
    const blkOut = summaryStripComments(blk);
    assert.equal(blkOut.length, blk.length);
    assert.ok(blkOut.includes(term), `terminator ${JSON.stringify(term)} not preserved in block comment`);
    assert.ok(blkOut.includes('const ok = 2;'));
  }
});

// ===========================================================================
// 2. tools/native-modules-check.mjs
// ===========================================================================

test('W10 modules-check: stripSource handles static blocks, extra WS, class/object methods, template braces, and contextual of', () => {
  const mustDetect = [
    // Class static block followed by regex containing quote.
    'class C { static { const a = 1; } }\n/a"b/;\nprocess.env;',
    // Whitespace separators \f, \v, \u00A0, \uFEFF.
    'function f() { return\f/a"b/; }\nprocess.env;',
    'function f() { return\v/a"b/; }\nprocess.env;',
    'function f() { return\u00A0/a"b/; }\nprocess.env;',
    'function f() { return\uFEFF/a"b/; }\nprocess.env;',
    // Class and object method bodies followed by regex containing quote.
    'class C { m() { const x = 1; } }\n/a"b/;\nprocess.env;',
    'const o = { m() { const x = 1; } };\nfunction f() { ({ m() {} } / 2); process.env; const y = x / 2; }',
    // Object literal inside template expression inside a block followed by division.
    'function f() { const s = `${ { a: 1 } / 2; process.env; x / 2 }`; }',
    // Template with object literal inside block followed by regex containing quote.
    'function f() { const s = `${ { a: 1 } }`; }\n/a"b/;\nprocess.env;',
    // Contextual identifier `of` used in division must NOT swallow process.env.
    'const x = of / 2;\nprocess.env;\nconst y = z / 2;',
    'export function calc(of, z) { return of / 2 + process.env.X + z / 2; }',
    // Nested templates with object literals.
    'function f() { const s = `${ `${ { a: 1 } / 2 }` }`; }\n/a"b/;\nprocess.env;',
  ];
  for (const src of mustDetect) {
    const found = scanNodeOnlyUsage(src);
    assert.ok(
      found.some((f) => f.rule === 'process-env'),
      `missed process.env in ${JSON.stringify(src)}: ${JSON.stringify(found)}`,
    );
  }

  const mustNotFlag = [
    // Regex after class static block and class method.
    'class C { static {} }\n/process.env/.test("x");',
    'class C { static { /process.env/.test("x"); } }',
    'class C { m() {} }\n/process.env/.test("x");',
    // Regex after whitespace separators.
    'function f() { return\f/process.env/.test("x"); }',
    'function f() { return\u00A0/process.env/.test("x"); }',
    // Regex inside `for (... of /re/)` and `for await (... of /re/)`.
    'for (const x of /process.env/.exec("x") ?? []) {}',
    'async function g(s) { for await (const x of /process.env/.exec(s) ?? []) {} }',
    // Template expression with object literal inside block followed by regex.
    'function f() { const s = `${ { a: 1 } }`; }\n/process.env/.test("x");',
  ];
  for (const src of mustNotFlag) {
    assert.deepEqual(
      scanNodeOnlyUsage(src),
      [],
      `false positive on ${JSON.stringify(src)}`,
    );
  }
});

test('W10 modules-check: detects optional-chaining require?.() calls', () => {
  for (const src of [
    "require?.('fs')",
    "require ?. ('fs')",
    "require\n?.\n('fs')",
    "require\u2028?.('node:path')",
  ]) {
    const found = scanNodeOnlyUsage(src);
    assert.ok(
      found.some((f) => f.rule === 'require-call'),
      `missed require-call in ${JSON.stringify(src)}: ${JSON.stringify(found)}`,
    );
  }
  assert.deepEqual(scanNodeOnlyUsage("obj.require?.('fs')"), []);
  assert.deepEqual(scanNodeOnlyUsage('const x = require?.prop;'), []);
  assert.deepEqual(scanNodeOnlyUsage("const x = require?.open('fs');"), []);
});

test('W10 modules-check: auditNativeModules redacts secrets in route/MIME/duplicate/node-only/stats fields', async (t) => {
  const s1 = ['tok', 'w10orphan', '111111'].join('_');
  const s2 = ['tok', 'w10mime', '222222'].join('_');
  const s3 = ['tok', 'w10dup', '333333'].join('_');
  const s4 = ['tok', 'w10stats', '444444'].join('_');

  const root = makeTmp(t, 'w10-mod-redact-');
  writeRel(
    root,
    'lib/native-app.js',
    [
      'export const OWN = new Map([',
      `  ['orphan.mjs?token=${s1}', ['native/missing.mjs', 'text/javascript']],`,
      `  ['mime.mjs?token=${s2}', ['native/mime.mjs', 'text/plain?api_key=${s2}']],`,
      `  ['dup1.mjs?token=${s3}', ['native/dup.mjs', 'text/javascript']],`,
      `  ['dup2.mjs?token=${s3}', ['native/dup.mjs', 'text/javascript']],`,
      `  ['stats.mjs', ['native/stats.mjs', 'text/javascript']],`,
      ']);',
    ].join('\n'),
  );
  writeRel(root, 'public/native/mime.mjs', 'export const m = 1;\n');
  writeRel(root, 'public/native/dup.mjs', 'export const d = 1;\n');
  writeRel(
    root,
    'public/native/stats.mjs',
    `export function validateGraphV4() { const st = { passCount: 3, note: 'https://example.invalid/x?token=${s4}', list: ['password=${s4}'] }; st.self = st; return { ok: true, errors: [], warnings: [], stats: st }; }\n`,
  );

  const report = await auditNativeModules({ root, strict: true });
  assert.equal(report.ok, false);
  // Ensure emitted warning/error strings and graphValidation.stats are redacted and circular-safe.
  const emitted = JSON.stringify({
    errors: report.errors,
    warnings: report.warnings,
    modErrors: report.modules.map((m) => m.errors),
    modWarnings: report.modules.map((m) => m.warnings),
    stats: report.modules.map((m) => m.graphValidation?.stats),
  });
  for (const secret of [s1, s2, s3, s4]) {
    assert.equal(emitted.includes(secret), false, `secret ${secret} leaked in ${emitted}`);
  }
  const statsMod = report.modules.find((m) => m.file === 'stats.mjs');
  assert.equal(statsMod.ok, true);
  assert.equal(statsMod.graphValidation.stats.passCount, 3);
  assert.equal(statsMod.graphValidation.stats.self, '[Circular]');
});

test('W10 modules-check: auditNativeModules sanitizes errors from ownMap read and native dir read', async (t) => {
  // Invalid UTF-8 in lib/native-app.js.
  const r1 = makeTmp(t, 'w10-mod-badown-');
  mkdirSync(join(r1, 'lib'), { recursive: true });
  mkdirSync(join(r1, 'public/native'), { recursive: true });
  writeFileSync(join(r1, 'lib/native-app.js'), Buffer.from([0x2f, 0x2f, 0xff]));
  await assert.rejects(
    () => auditNativeModules({ root: r1 }),
    (err) => {
      assert.match(err.message, /Unreadable lib\/native-app\.js/);
      assert.equal(err.message.includes(r1), false);
      return true;
    },
  );

  // Oversized lib/native-app.js must not leak absolute path.
  const r2 = makeTmp(t, 'w10-mod-bigown-');
  mkdirSync(join(r2, 'lib'), { recursive: true });
  mkdirSync(join(r2, 'public/native'), { recursive: true });
  writeFileSync(join(r2, 'lib/native-app.js'), Buffer.alloc(4 * 1024 * 1024 + 16, 0x20));
  await assert.rejects(
    () => auditNativeModules({ root: r2 }),
    (err) => {
      assert.match(err.message, /Unreadable lib\/native-app\.js/);
      assert.equal(err.message.includes(r2), false);
      return true;
    },
  );

  // Unreadable public/native/ dir (skip if running as root).
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const r3 = makeTmp(t, 'w10-mod-perm-');
    writeRel(r3, 'lib/native-app.js', "export const OWN = new Map([['a.mjs', ['native/a.mjs', 'text/javascript']]]);\n");
    const nd = join(r3, 'public/native');
    mkdirSync(nd, { recursive: true });
    chmodSync(nd, 0o000);
    try {
      await assert.rejects(
        () => auditNativeModules({ root: r3 }),
        (err) => {
          assert.match(err.message, /Unreadable public\/native\//);
          assert.equal(err.message.includes(r3), false);
          return true;
        },
      );
    } finally {
      chmodSync(nd, 0o755);
    }
  }
});

// ===========================================================================
// 3. tools/native-environment-fixture.mjs
// ===========================================================================

test('W10 native-environment-fixture: rejects non-Uint8Array extra values and accepts Uint8Array/Buffer', () => {
  for (const bad of [null, 'abc'.repeat(60), 123, [], new Array(200).fill(0), { length: 200 }, new Int8Array(200)]) {
    assert.throws(() => envFixture(7, bad), /extra must be a Uint8Array/);
  }
  const u8 = new Uint8Array(envBytes.length);
  u8.set(envBytes);
  const outU8 = envFixture(7, u8);
  assert.ok(Buffer.isBuffer(outU8));
  assert.ok(outU8.length > u8.length);
  assert.deepEqual(outU8, envFixture(7, envBytes));
});
