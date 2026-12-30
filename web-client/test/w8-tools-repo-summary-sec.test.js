import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UsageError,
  formatMarkdownSummary,
  parseArgs,
  scanDocs,
  scanMirrorPairs,
  scanOwnRoutes,
  summarizeRepo,
} from '../tools/native-repo-summary.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = join(REPO_ROOT, 'tools', 'native-repo-summary.mjs');

function makeTempDir(t, prefix = 'w8-repo-sec-') {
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

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function makeValidRepo(t) {
  const dir = makeTempDir(t, 'w8-repo-valid-');
  writeRel(dir, 'public/native/alpha.mjs', 'export const a = 1;\n');
  writeRel(dir, 'docs/index.md', '# Index\n');
  writeRel(
    dir,
    'native/platform/engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
    '// (tests/nextgen_fallback_test.cpp)\nint ok = 1;\n',
  );
  writeRel(
    dir,
    'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
    '// (app/tests/audio_nextgen_fallback_test.cpp)\nint ok = 1;\n',
  );
  writeRel(
    dir,
    'lib/native-app.js',
    [
      'const OWN = new Map([',
      "  ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],",
      ']);',
    ].join('\n'),
  );
  return dir;
}

test('W8-1: inline-code backtick-run scanner runs in linear time and follows CommonMark run matching', (t) => {
  const dir = makeTempDir(t, 'w8-repo-redos-');
  const adversarial = `${'`'.repeat(8000)}x\``;
  const alternating = `${'`` ` '.repeat(1500)}x`;
  writeRel(
    dir,
    'docs/stress.md',
    [
      adversarial,
      `${adversarial} [after-unmatched](missing-after.md)`,
      alternating,
      '``[nested `tick` span](missing-double.md)``',
      '```[triple ``inner`` span](missing-triple.md)```',
      '`unclosed [still-checked](missing-unclosed.md)',
    ].join('\n'),
  );

  const t0 = performance.now();
  const docs = scanDocs(dir);
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 250, `scanDocs took ${elapsedMs.toFixed(1)} ms on adversarial backticks`);
  assert.deepEqual(
    docs.brokenLinks.map((b) => [b.line, b.target, b.reason]),
    [
      [2, 'missing-after.md', 'missing-target'],
      [6, 'missing-unclosed.md', 'missing-target'],
    ],
  );
});

test('W8-2: scanOwnRoutes rejects symlinked public/, symlinked targets, and directory targets', (t) => {
  // 2a: symlinked public/ pointing outside repo
  const repoOut = makeTempDir(t, 'w8-repo-pub-out-');
  const outside = makeTempDir(t, 'w8-outside-pub-');
  writeRel(outside, 'native/alpha.mjs', 'export const a = 1;\n');
  writeRel(
    repoOut,
    'lib/native-app.js',
    "const OWN = new Map([['alpha.mjs', ['native/alpha.mjs', 'text/javascript']]]);\n",
  );
  symlinkSync(outside, join(repoOut, 'public'));
  const resOut = scanOwnRoutes(repoOut);
  assert.equal(resOut.routes[0].exists, false);
  assert.deepEqual(resOut.missingTargets, ['alpha.mjs']);

  // 2b: symlinked public/ pointing INSIDE repo must also be rejected
  const repoIn = makeTempDir(t, 'w8-repo-pub-in-');
  writeRel(repoIn, 'real-public/native/alpha.mjs', 'export const a = 1;\n');
  writeRel(
    repoIn,
    'lib/native-app.js',
    "const OWN = new Map([['alpha.mjs', ['native/alpha.mjs', 'text/javascript']]]);\n",
  );
  symlinkSync(join(repoIn, 'real-public'), join(repoIn, 'public'));
  const resIn = scanOwnRoutes(repoIn);
  assert.equal(resIn.routes[0].exists, false);
  assert.deepEqual(resIn.missingTargets, ['alpha.mjs']);

  // 2c: intra-public symlink target and directory target must be rejected; regular file accepted
  const repoTargets = makeTempDir(t, 'w8-repo-targets-');
  writeRel(repoTargets, 'public/native/real.mjs', 'export const r = 1;\n');
  symlinkSync(join(repoTargets, 'public/native/real.mjs'), join(repoTargets, 'public/native/sym-in.mjs'));
  mkdirSync(join(repoTargets, 'public/native/dir-target.mjs'), { recursive: true });
  writeRel(
    repoTargets,
    'lib/native-app.js',
    [
      'const OWN = new Map([',
      "  ['real.mjs', ['native/real.mjs', 'text/javascript']],",
      "  ['sym-in.mjs', ['native/sym-in.mjs', 'text/javascript']],",
      "  ['dir-target.mjs', ['native/dir-target.mjs', 'text/javascript']],",
      ']);',
    ].join('\n'),
  );
  const resTargets = scanOwnRoutes(repoTargets);
  const byRoute = Object.fromEntries(resTargets.routes.map((r) => [r.route, r.exists]));
  assert.deepEqual(byRoute, {
    'dir-target.mjs': false,
    'real.mjs': true,
    'sym-in.mjs': false,
  });
  assert.deepEqual(resTargets.missingTargets, ['dir-target.mjs', 'sym-in.mjs']);
});

test('W8-3: detects symlinked .md in docs/ and symlinks in mirror dirs, checks docs realpath before readdir, and guards realpathSync(rootDir)', (t) => {
  // 3a: symlinked .md in docs/ (internal symlink) is detected and fails checkOk
  const repo = makeValidRepo(t);
  const other = writeRel(repo, 'other.md', '# Other\n');
  symlinkSync(other, join(repo, 'docs', 'internal-link.md'));

  const docs = scanDocs(repo);
  assert.equal(docs.symlinkCount, 1);
  assert.deepEqual(docs.symlinks, ['docs/internal-link.md']);
  const summary = summarizeRepo(repo);
  assert.equal(summary.checkOk, false);
  const md = formatMarkdownSummary(summary);
  assert.match(md, /### Symlinked Docs/);
  assert.match(md, /docs\/internal-link\.md/);
  const cliFail = runCli(['--root', repo, '--check']);
  assert.equal(cliFail.status, 1);

  // 3b: symlinked file in native/platform and native/replacement detected and invalidates mirrorPairs
  const repoMirror = makeValidRepo(t);
  const outsideMirror = makeTempDir(t, 'w8-mirror-out-');
  const outsideHdr = writeRel(outsideMirror, 'Extra.h', 'int x = 1;\n');
  symlinkSync(
    outsideHdr,
    join(repoMirror, 'native/platform/engine/client/library/clientAudio/src/win32/Extra.h'),
  );
  symlinkSync(
    outsideHdr,
    join(repoMirror, 'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/Extra.h'),
  );

  const mirror = scanMirrorPairs(repoMirror);
  assert.equal(mirror.valid, false);
  assert.equal(mirror.symlinkCount, 2);
  assert.deepEqual(mirror.symlinks, [
    'native/platform/engine/client/library/clientAudio/src/win32/Extra.h',
    'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/Extra.h',
  ]);
  const mirrorSummary = summarizeRepo(repoMirror);
  assert.equal(mirrorSummary.checkOk, false);
  assert.match(formatMarkdownSummary(mirrorSummary), /### Symlinked Mirror Entries/);

  // 3c: symlinked docs/ escaping root is rejected before readdirSync(docsDir)
  const src = readFileSync(CLI_PATH, 'utf8');
  const scanDocsSrc = src.slice(src.indexOf('export function scanDocs('), src.indexOf('function walkFilesRelative('));
  const escIdx = scanDocsSrc.indexOf('escapesBase(realRoot, realDocsDir)');
  const readIdx = scanDocsSrc.indexOf('readdirSync(docsDir');
  assert.ok(escIdx !== -1 && readIdx !== -1 && escIdx < readIdx, 'escapesBase(realRoot, realDocsDir) must run before readdirSync(docsDir)');
  assert.equal(scanDocsSrc.includes('realRoot = rootDir'), false, 'must not fall back silently when realpathSync(rootDir) fails');

  // Missing rootDir fails cleanly inside direct scan* helpers
  const missingRoot = join(makeTempDir(t, 'w8-missing-'), 'nope');
  const missingDocs = scanDocs(missingRoot);
  assert.equal(missingDocs.present, false);
  assert.equal(scanMirrorPairs(missingRoot).valid, false);
  assert.equal(scanOwnRoutes(missingRoot).present, false);
});

test('W8-4: isCommentOnlyDiff rejects C++ line-continuation bypass on // comments', (t) => {
  const rel = 'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h';

  for (const suffix of ['\\', '\\   ', '\\\t\r']) {
    const repo = makeTempDir(t, 'w8-repo-cont-');
    writeRel(
      repo,
      `native/platform/${rel}`,
      '// safe comment\nsecurityCheck();\n',
    );
    writeRel(
      repo,
      `native/replacement/clientAudio/src/${rel}`,
      `// spliced comment ${suffix}\nsecurityCheck();\n`,
    );
    const mirror = scanMirrorPairs(repo);
    assert.equal(mirror.valid, false, `continuation ${JSON.stringify(suffix)} must be rejected`);
    assert.equal(mirror.driftedCount, 1);
    assert.equal(mirror.commentOnlyCount, 0);
  }

  // Normal single-line // comment drift without trailing backslash remains allowed on allowlisted pair
  const repoOk = makeTempDir(t, 'w8-repo-cont-ok-');
  writeRel(repoOk, `native/platform/${rel}`, '// (tests/nextgen_fallback_test.cpp)\nint ok = 1;\n');
  writeRel(repoOk, `native/replacement/clientAudio/src/${rel}`, '// (app/tests/audio_nextgen_fallback_test.cpp)\nint ok = 1;\n');
  const okMirror = scanMirrorPairs(repoOk);
  assert.equal(okMirror.valid, true);
  assert.equal(okMirror.commentOnlyCount, 1);
});

test('W8-5: parseArgs and CLI reject whitespace-only --root values', () => {
  for (const args of [
    ['--root', '   '],
    ['--root=   '],
    ['--root', '\t\n'],
    ['--root=\t'],
  ]) {
    assert.throws(() => parseArgs(args), UsageError, `expected UsageError for ${JSON.stringify(args)}`);
    const res = runCli(args);
    assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${res.status}`);
    assert.match(res.stderr, /Missing value for --root/);
  }
});
