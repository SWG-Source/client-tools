import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SYNTAX_FILES,
  SYNTAX_TARGETS,
  checkForbiddenTokens,
  checkOwnFiles,
  checkSyntax,
  hasUnsafeDirAncestor,
} from '../tools/flywheel-doctor.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DOCTOR_PATH = join(REPO_ROOT, 'tools', 'flywheel-doctor.mjs');
const SYNTAX_KEYS = ['ok', 'checked', 'passed', 'failed', 'missingDirs', 'failures', 'detail'];

function makeTempDir(t, prefix = 'w6-rt70-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function seedValidSyntaxRepo(root, { withRootFiles = true } = {}) {
  // Match the project's module scope so Node 24 checks .js fixtures as ES modules.
  writeRel(root, 'package.json', '{"type":"module"}\n');
  writeRel(root, 'tools/ok.mjs', 'export const a = 1;\n');
  writeRel(root, 'lib/ok.js', 'export const b = 2;\n');
  writeRel(root, 'public/native/ok.mjs', 'export const c = 3;\n');
  writeRel(root, 'public/ok.js', 'export const d = 4;\n');
  if (withRootFiles) {
    writeRel(root, 'server.js', 'export const serverOk = true;\n');
    writeRel(root, 'check.js', 'export const checkOk = true;\n');
  }
}

function makeFifo(fifoPath) {
  return spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' }).status === 0;
}

test('RT-70: exports SYNTAX_FILES, preserves 7-key syntax shape and exact O_NOFOLLOW count === 2', async (t) => {
  assert.deepEqual(SYNTAX_FILES, ['server.js', 'check.js']);

  const docSrc = readFileSync(DOCTOR_PATH, 'utf8');
  assert.equal((docSrc.match(/constants\.O_NOFOLLOW/g) ?? []).length, 2);

  const root = makeTempDir(t);
  seedValidSyntaxRepo(root, { withRootFiles: true });
  const res = await checkSyntax(root);
  assert.deepEqual(Object.keys(res), SYNTAX_KEYS);
  assert.equal(res.ok, true);
  assert.equal(res.checked, 6);
  assert.equal(res.passed, 6);
  assert.equal(res.failed, 0);
  assert.deepEqual(res.missingDirs, []);
  assert.deepEqual(res.failures, []);
  assert.match(res.detail, /server\.js/);
  assert.match(res.detail, /check\.js/);
});

test('RT-70: checkSyntax checks root server.js and check.js for syntax errors, symlinks, and non-files', async (t) => {
  const root = makeTempDir(t);
  const outside = makeTempDir(t, 'w6-rt70-out-');
  seedValidSyntaxRepo(root, { withRootFiles: true });

  // Broken server.js
  writeRel(root, 'server.js', 'export const bad = (\n');
  const badRes = await checkSyntax(root);
  assert.deepEqual(Object.keys(badRes), SYNTAX_KEYS);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.checked, 6);
  assert.equal(badRes.passed, 5);
  assert.equal(badRes.failed, 1);
  assert.deepEqual(badRes.failures.map((f) => f.file), ['server.js']);

  // Symlinked check.js
  const extCheck = join(outside, 'check.js');
  writeFileSync(extCheck, 'export const ok = true;\n', 'utf8');
  writeRel(root, 'server.js', 'export const ok = true;\n');
  rmSync(join(root, 'check.js'));
  symlinkSync(extCheck, join(root, 'check.js'));
  const symRes = await checkSyntax(root);
  assert.equal(symRes.ok, false);
  assert.deepEqual(symRes.failures.map((f) => f.file), ['check.js']);
  assert.match(symRes.failures[0].error, /symlink/);

  // Directory replacing check.js
  rmSync(join(root, 'check.js'));
  mkdirSync(join(root, 'check.js'));
  const dirRes = await checkSyntax(root);
  assert.equal(dirRes.ok, false);
  assert.deepEqual(dirRes.failures.map((f) => f.file), ['check.js']);
  assert.match(dirRes.failures[0].error, /not a regular file/);

  // Explicit rootFiles rejects missing ENOENT and unsafe traversal path
  rmSync(join(root, 'check.js'), { recursive: true, force: true });
  const expRes = await checkSyntax(root, {
    targets: [],
    rootFiles: ['check.js', '../escape.js'],
  });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.checked, 0);
  assert.equal(expRes.passed, 0);
  assert.equal(expRes.failed, 2);
  assert.deepEqual(expRes.failures.map((f) => f.file), ['../escape.js', 'check.js']);
});

test('RT-70: hasUnsafeDirAncestor rejects symlinked ancestors, non-dirs, and unsafe paths', (t) => {
  const root = makeTempDir(t);
  const outside = makeTempDir(t, 'w6-rt70-anc-out-');
  mkdirSync(join(root, 'real', 'sub'), { recursive: true });
  writeFileSync(join(root, 'file.txt'), 'hi\n', 'utf8');
  symlinkSync(outside, join(root, 'symdir'));

  assert.equal(hasUnsafeDirAncestor(root, 'real/sub/item.js'), false);
  assert.equal(hasUnsafeDirAncestor(root, 'real/sub', { includeLeaf: true }), false);
  assert.equal(hasUnsafeDirAncestor(root, 'missing/sub/item.js'), false);
  assert.equal(hasUnsafeDirAncestor(root, 'server.js'), false);

  assert.equal(hasUnsafeDirAncestor(root, 'symdir/item.js'), true);
  assert.equal(hasUnsafeDirAncestor(root, 'symdir', { includeLeaf: true }), true);
  assert.equal(hasUnsafeDirAncestor(root, 'file.txt/child.js'), true);
  assert.equal(hasUnsafeDirAncestor(root, 'file.txt', { includeLeaf: true }), true);
  assert.equal(hasUnsafeDirAncestor(root, '../escape.js'), true);
  assert.equal(hasUnsafeDirAncestor(root, './real/sub'), true);
  assert.equal(hasUnsafeDirAncestor(root, '/abs/path.js'), true);
  assert.equal(hasUnsafeDirAncestor(root, 'real\0bad/a.js'), true);
  assert.equal(hasUnsafeDirAncestor(root, ''), true);

  // checkOwnFiles rejects symlinked lib/ ancestor and symlinked public/ ancestor
  const ownRoot = makeTempDir(t, 'w6-rt70-own-');
  const ownOut = makeTempDir(t, 'w6-rt70-own-out-');
  writeRel(ownOut, 'lib/native-app.js', "const OWN = new Map([['b', ['native/boot.mjs', 'text/javascript']]]);\nexport { OWN };\n");
  writeRel(ownRoot, 'public/native/boot.mjs', 'export const ok = true;\n');
  symlinkSync(join(ownOut, 'lib'), join(ownRoot, 'lib'));
  assert.equal(checkOwnFiles(ownRoot).ok, false);
  assert.equal(checkOwnFiles(ownRoot).detail, 'missing lib/native-app.js');

  const ownPubRoot = makeTempDir(t, 'w6-rt70-ownpub-');
  const ownPubOut = makeTempDir(t, 'w6-rt70-ownpub-out-');
  writeRel(ownPubRoot, 'lib/native-app.js', "const OWN = new Map([['b', ['native/boot.mjs', 'text/javascript']]]);\nexport { OWN };\n");
  writeRel(ownPubOut, 'native/boot.mjs', 'export const ok = true;\n');
  symlinkSync(ownPubOut, join(ownPubRoot, 'public'));
  const ownPubRes = checkOwnFiles(ownPubRoot);
  assert.equal(ownPubRes.ok, false);
  assert.equal(ownPubRes.invalid[0].reason, 'symlink');

  // checkForbiddenTokens rejects symlinked public/native/ ancestor
  const tokRoot = makeTempDir(t, 'w6-rt70-tok-');
  const tokOut = makeTempDir(t, 'w6-rt70-tok-out-');
  writeRel(tokOut, 'boot.mjs', 'export const clean = true;\n');
  writeRel(tokOut, 'native.css', '#stage { height: 100vh; }\n');
  mkdirSync(join(tokRoot, 'public'), { recursive: true });
  symlinkSync(tokOut, join(tokRoot, 'public', 'native'));
  const tokRes = checkForbiddenTokens(tokRoot);
  assert.equal(tokRes.ok, false);
  assert.deepEqual(tokRes.missing, ['public/native/boot.mjs', 'public/native/native.css']);
});

test('RT-70: checkSyntax closes directory, symlink, and non-regular file false-PASS gaps', async (t) => {
  // 1. Symlinked target dir & symlinked ancestor (public/native) are rejected & deduplicated
  const symDirRoot = makeTempDir(t, 'w6-rt70-symdir-');
  const outside = makeTempDir(t, 'w6-rt70-ext-');
  writeRel(outside, 'ext.mjs', 'export const x = 1;\n');
  seedValidSyntaxRepo(symDirRoot, { withRootFiles: false });
  rmSync(join(symDirRoot, 'public', 'native'), { recursive: true, force: true });
  symlinkSync(outside, join(symDirRoot, 'public', 'native'));

  const symDirRes = await checkSyntax(symDirRoot);
  assert.deepEqual(Object.keys(symDirRes), SYNTAX_KEYS);
  assert.equal(symDirRes.ok, false);
  assert.deepEqual(symDirRes.failures.map((f) => f.file), ['public/native']);
  assert.equal(symDirRes.passed, symDirRes.checked);

  // 2. Symlinked matching file, broken symlink matching ext, and symlinked subdir inside target
  const symEntryRoot = makeTempDir(t, 'w6-rt70-symentry-');
  seedValidSyntaxRepo(symEntryRoot, { withRootFiles: false });
  symlinkSync(join(outside, 'ext.mjs'), join(symEntryRoot, 'tools', 'sym.mjs'));
  symlinkSync(join(outside, 'does-not-exist.mjs'), join(symEntryRoot, 'tools', 'broken.mjs'));
  symlinkSync(outside, join(symEntryRoot, 'lib', 'linked-sub'));

  const symEntryRes = await checkSyntax(symEntryRoot);
  assert.equal(symEntryRes.ok, false);
  assert.deepEqual(symEntryRes.failures.map((f) => f.file), [
    'lib/linked-sub',
    'tools/broken.mjs',
    'tools/sym.mjs',
  ]);
  assert.equal(symEntryRes.passed, symEntryRes.checked);

  // 3. FIFO matching ext is rejected without hanging
  const fifoRoot = makeTempDir(t, 'w6-rt70-fifo-');
  seedValidSyntaxRepo(fifoRoot, { withRootFiles: false });
  const fifoFile = join(fifoRoot, 'tools', 'pipe.mjs');
  if (makeFifo(fifoFile)) {
    const fifoRes = await checkSyntax(fifoRoot);
    assert.equal(fifoRes.ok, false);
    assert.deepEqual(fifoRes.failures.map((f) => f.file), ['tools/pipe.mjs']);
    assert.match(fifoRes.failures[0].error, /not a regular file/);
  }

  // 4. Unreadable nested subdirectory fails instead of silently passing (skip if root bypasses chmod 000)
  const lockedRoot = makeTempDir(t, 'w6-rt70-locked-');
  seedValidSyntaxRepo(lockedRoot, { withRootFiles: false });
  const lockedSub = join(lockedRoot, 'lib', 'locked');
  mkdirSync(lockedSub, { recursive: true });
  writeRel(lockedRoot, 'lib/locked/hidden.js', 'const = ;\n');
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    chmodSync(lockedSub, 0o000);
    try {
      const lockedRes = await checkSyntax(lockedRoot);
      assert.equal(lockedRes.ok, false);
      assert.deepEqual(lockedRes.failures.map((f) => f.file), ['lib/locked']);
      assert.match(lockedRes.failures[0].error, /unable to read directory/);
    } finally {
      chmodSync(lockedSub, 0o755);
    }
  }

  // 5. Never reports negative passed count when checked === 0 and failures > 0
  const zeroRoot = makeTempDir(t, 'w6-rt70-zero-');
  symlinkSync(outside, join(zeroRoot, 'tools'));
  const zeroRes = await checkSyntax(zeroRoot, { targets: [{ dir: 'tools', ext: '.mjs' }] });
  assert.equal(zeroRes.ok, false);
  assert.equal(zeroRes.checked, 0);
  assert.equal(zeroRes.passed, 0);
  assert.equal(zeroRes.failed, 1);
  assert.ok(Array.isArray(SYNTAX_TARGETS) && SYNTAX_TARGETS.length > 0);
});
