import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMENT_ONLY_MIRROR_PAIRS,
  formatMarkdownSummary,
  parseArgs,
  parseOwnRoutes,
  scanDocs,
  scanMirrorPairs,
  summarizeRepo,
} from '../tools/native-repo-summary.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = join(ROOT, 'tools', 'native-repo-summary.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function writeFixtureFile(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function createValidFixtureRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'swg-repo-summary-'));
  writeFixtureFile(dir, 'README.md', '# Root\n');
  writeFixtureFile(dir, 'public/native/alpha.mjs', 'export const a = 1;\n');
  writeFixtureFile(dir, 'public/native/beta.mjs', 'export const b = 2;\n');
  writeFixtureFile(dir, 'public/native/native.css', 'body {}\n');
  writeFixtureFile(dir, 'test/one.test.js', '// test\n');
  writeFixtureFile(dir, 'test/two.test.js', '// test\n');
  writeFixtureFile(dir, 'tools/tool-a.mjs', '// tool\n');
  writeFixtureFile(
    dir,
    'docs/index.md',
    [
      '# Docs',
      '[guide](guide.md)',
      '[readme](../README.md#root)',
      '[anchor](#docs)',
      '[ext](https://example.com)',
      '[mail](mailto:user@example.invalid)',
      '`[inline-ignored](missing-inline.md)`',
      '```md',
      '[fence-ignored](missing-fence.md)',
      '```',
    ].join('\n'),
  );
  writeFixtureFile(dir, 'docs/guide.md', '# Guide\n');
  writeFixtureFile(
    dir,
    'native/platform/engine/client/library/clientAudio/src/win32/GameAudio.h',
    'int audio = 1;\n',
  );
  writeFixtureFile(
    dir,
    'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/GameAudio.h',
    'int audio = 1;\n',
  );
  writeFixtureFile(
    dir,
    'native/platform/engine/client/library/clientGraphics/src/Bink/MovieVideo.h',
    'int video = 1;\n',
  );
  writeFixtureFile(
    dir,
    'native/replacement/clientGraphics/src/Bink/MovieVideo.h',
    'int video = 1;\n',
  );
  writeFixtureFile(
    dir,
    'native/platform/engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
    '// (tests/nextgen_fallback_test.cpp)\nint ok = 1;\n',
  );
  writeFixtureFile(
    dir,
    'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
    '// (app/tests/audio_nextgen_fallback_test.cpp)\nint ok = 1;\n',
  );
  writeFixtureFile(
    dir,
    'lib/native-app.js',
    [
      'const OWN = new Map([',
      "  ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],",
      "  ['native-beta.mjs', ['native/beta.mjs', 'text/javascript']],",
      "  // ['ignored.mjs', ['native/ignored.mjs', 'text/javascript']],",
      "  ['native.css', ['native/native.css', 'text/css']],",
      ']);',
    ].join('\n'),
  );
  return dir;
}

test('summarizeRepo reports valid counts and invariants on repository root', () => {
  const summary = summarizeRepo(ROOT);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.repository, 'Akilleez-QA/swg-web-client');
  assert.equal(summary.checkOk, true);

  assert.ok(summary.publicNativeModules.count > 0);
  assert.equal(summary.counts.publicNativeModules, summary.publicNativeModules.count);
  assert.deepEqual(
    summary.publicNativeModules.files,
    [...summary.publicNativeModules.files].sort(),
  );

  assert.ok(summary.tests.count > 0);
  assert.equal(summary.counts.testSuites, summary.tests.count);

  assert.ok(summary.docs.count > 0);
  assert.equal(summary.docs.brokenLinkCount, 0);
  assert.equal(summary.counts.brokenDocLinks, 0);

  assert.ok(summary.tools.count > 0);
  assert.equal(summary.counts.tools, summary.tools.count);
  assert.deepEqual(summary.tools.files, [...summary.tools.files].sort());

  assert.equal(summary.mirrorPairs.valid, true);
  assert.ok(summary.mirrorPairs.count > 0);
  assert.equal(summary.mirrorPairs.driftedCount, 0);
  assert.equal(summary.mirrorPairs.missingPlatformCount, 0);
  assert.equal(
    summary.mirrorPairs.count,
    summary.mirrorPairs.identicalCount + summary.mirrorPairs.commentOnlyCount,
  );

  assert.ok(summary.ownRoutes.count > 0);
  assert.equal(summary.counts.ownRoutes, summary.ownRoutes.count);
});

test('CLI produces deterministic Markdown and JSON without host path leaks', () => {
  const md1 = runCli([]);
  const md2 = runCli([]);
  assert.equal(md1.status, 0);
  assert.equal(md2.status, 0);
  assert.equal(md1.stdout, md2.stdout);
  assert.match(md1.stdout, /# Akilleez-QA\/swg-web-client Repository Summary/);
  assert.match(md1.stdout, /`public\/native\/\*\.mjs` modules/);
  assert.match(md1.stdout, /`test\/\*\.test\.js` suites/);
  assert.match(md1.stdout, /`docs\/\*\.md` broken links/);
  assert.match(md1.stdout, /`tools\/\*\.mjs` scripts/);
  assert.match(md1.stdout, /mirror pairs/);
  assert.match(md1.stdout, /`OWN` routes/);

  const j1 = runCli(['--json']);
  const j2 = runCli(['--json']);
  assert.equal(j1.status, 0);
  assert.equal(j2.status, 0);
  assert.equal(j1.stdout, j2.stdout);

  const parsed = JSON.parse(j1.stdout);
  assert.equal(parsed.checkOk, true);
  for (const forbidden of ['/home/', '/mnt/', '/tmp/', '/Users/']) {
    assert.equal(j1.stdout.includes(forbidden), false, `Unexpected host path: ${forbidden}`);
    assert.equal(md1.stdout.includes(forbidden), false, `Unexpected host path: ${forbidden}`);
  }
});

test('CLI --check exits 0 on valid repo and --json --check emits valid JSON', () => {
  const res = runCli(['--json', '--check']);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.checkOk, true);
  assert.equal(parsed.counts.brokenDocLinks, 0);
  assert.equal(parsed.mirrorPairs.valid, true);
});

test('CLI -h/--help exits 0 and unknown/invalid flags exit 2', () => {
  for (const flag of ['-h', '--help']) {
    const res = runCli([flag]);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /--json/);
    assert.match(res.stdout, /--root/);
    assert.match(res.stdout, /--check/);
    assert.match(res.stdout, /--help/);
  }

  for (const badArgs of [['--bogus'], ['-z'], ['positional'], ['--root'], ['--root', '--json']]) {
    const res = runCli(badArgs);
    assert.equal(res.status, 2, `Expected exit 2 for ${JSON.stringify(badArgs)}, got ${res.status}`);
    assert.match(res.stderr, /Error:/);
  }
});

test('CLI supports --root <dir> and --root=<dir> and reports broken doc links', () => {
  const dir = createValidFixtureRoot();
  try {
    const okSpace = runCli(['--root', dir, '--json', '--check']);
    assert.equal(okSpace.status, 0, okSpace.stderr);
    const parsedOk = JSON.parse(okSpace.stdout);
    assert.deepEqual(parsedOk.counts, {
      publicNativeModules: 2,
      testSuites: 2,
      docs: 2,
      brokenDocLinks: 0,
      tools: 1,
      mirrorPairs: 3,
      mirrorPairsIdentical: 2,
      mirrorPairsCommentOnly: 1,
      mirrorPairsDrifted: 0,
      mirrorPairsMissingPlatform: 0,
      ownRoutes: 3,
    });

    const okEq = runCli([`--root=${dir}`, '--check']);
    assert.equal(okEq.status, 0, okEq.stderr);

    // Inject broken relative link, escaping link, and bad URI encoding.
    writeFixtureFile(
      dir,
      'docs/broken.md',
      [
        '# Broken',
        '[missing](nope.md)',
        '[escape](../../outside.md)',
        '[bad](%E0%A4%A.md)',
      ].join('\n'),
    );
    const docsRes = scanDocs(dir);
    assert.equal(docsRes.brokenLinkCount, 3);
    assert.deepEqual(
      docsRes.brokenLinks.map((b) => b.reason),
      ['missing-target', 'escapes-repo-root', 'invalid-uri-encoding'],
    );

    const failCheck = runCli(['--root', dir, '--json', '--check']);
    assert.equal(failCheck.status, 1);
    const parsedFail = JSON.parse(failCheck.stdout);
    assert.equal(parsedFail.checkOk, false);
    assert.equal(parsedFail.counts.brokenDocLinks, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mirror pair validation catches functional drift, non-allowlisted comment drift, and missing platform files', () => {
  const dir = createValidFixtureRoot();
  try {
    // Allowlisted comment-only drift passes.
    assert.equal(
      COMMENT_ONLY_MIRROR_PAIRS.includes('engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h'),
      true,
    );
    assert.equal(scanMirrorPairs(dir).valid, true);

    // Comment-only drift on a functional file must FAIL.
    writeFixtureFile(
      dir,
      'native/replacement/clientGraphics/src/Bink/MovieVideo.h',
      '// changed comment\nint video = 1;\n',
    );
    let mirror = scanMirrorPairs(dir);
    assert.equal(mirror.valid, false);
    assert.equal(mirror.driftedCount, 1);

    // Restore MovieVideo.h and add orphan replacement file without platform counterpart.
    writeFixtureFile(
      dir,
      'native/replacement/clientGraphics/src/Bink/MovieVideo.h',
      'int video = 1;\n',
    );
    writeFixtureFile(
      dir,
      'native/replacement/clientGraphics/src/Bink/Orphan.h',
      'int orphan = 1;\n',
    );
    mirror = scanMirrorPairs(dir);
    assert.equal(mirror.valid, false);
    assert.equal(mirror.missingPlatformCount, 1);

    const cliFail = runCli(['--root', dir, '--check']);
    assert.equal(cliFail.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseArgs, parseOwnRoutes, and formatMarkdownSummary handle edge cases', () => {
  const args = parseArgs(['--json', '--check', '--root=/tmp/example']);
  assert.equal(args.json, true);
  assert.equal(args.check, true);
  assert.equal(args.help, false);
  assert.equal(args.root, resolve('/tmp/example'));

  const parsedEmpty = parseOwnRoutes('export const x = 1;');
  assert.equal(parsedEmpty.found, false);
  assert.deepEqual(parsedEmpty.entries, []);

  const missingDir = mkdtempSync(join(tmpdir(), 'swg-repo-empty-'));
  try {
    const emptySummary = summarizeRepo(missingDir);
    assert.equal(emptySummary.checkOk, false);
    assert.equal(emptySummary.counts.publicNativeModules, 0);
    assert.equal(emptySummary.mirrorPairs.valid, false);
    const md = formatMarkdownSummary(emptySummary);
    assert.match(md, /Status: \*\*FAIL\*\*/);
    assert.match(md, /- \(none\)/);
  } finally {
    rmSync(missingDir, { recursive: true, force: true });
  }

  const badRoot = runCli(['--root', join(tmpdir(), 'swg-definitely-missing-root-181')]);
  assert.equal(badRoot.status, 1);
  assert.match(badRoot.stderr, /not found/i);
});

test('native-repo-summary.mjs is strictly zero-dependency and read-only', () => {
  const source = readFileSync(CLI_PATH, 'utf8');
  const importMatches = [...source.matchAll(/^\s*import\s+[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm)];
  assert.ok(importMatches.length > 0);
  for (const m of importMatches) {
    assert.ok(m[1].startsWith('node:'), `Non-node import forbidden: ${m[1]}`);
    assert.notEqual(m[1], 'node:child_process', 'child_process import forbidden');
  }
  for (const forbidden of [
    'writeFile',
    'appendFile',
    'unlink',
    'rmSync',
    'mkdir',
    'rename',
    'spawn(',
    'execSync',
    'execFile',
  ]) {
    assert.equal(source.includes(forbidden), false, `Write/exec API forbidden: ${forbidden}`);
  }
  assert.equal(/(?<![.\w])exec\s*\(/.test(source), false, 'Bare exec() call forbidden');
});
