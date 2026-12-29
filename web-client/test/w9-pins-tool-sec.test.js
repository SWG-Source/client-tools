import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { smallGame, smallTre } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTmp(t, prefix = 'w9-pins-') {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function extractRedactSecrets(fileName) {
  const src = readFileSync(TOOL(fileName), 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of ['safeText', 'redactSecrets']) {
    const start = lines.findIndex(line => line.startsWith(`function ${fnName}(`));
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
  assert.ok(chunks.some(line => line.startsWith('function redactSecrets(')), `${fileName} missing redactSecrets`);
  chunks.push('redactSecrets');
  return vm.runInNewContext(chunks.join('\n'), Object.create(null), { filename: fileName });
}

test('W9 generate-native-pins eliminates cross-open TOCTOU, enforces nlink===1n and MAX_PIN_FILE, and sanitizes JSON SyntaxErrors', t => {
  const work = makeTmp(t, 'w9-pins-');

  // A hard-linked archive in the game folder is rejected.
  const extraDir = join(work, 'extra');
  mkdirSync(extraDir);
  const game = smallGame(join(work, 'game'), { 'server.42.tre': smallTre(2) });
  linkSync(join(game, 'server.42.tre'), join(extraDir, 'hardlink.tre'));
  const treLinkRes = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--stock-dir', game, '--out-indices', join(work, 'idx.json')],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(treLinkRes.status, 1);
  assert.match(treLinkRes.stderr, /Not a regular file: server\.42\.tre/);

  // Hard-linked --base-indices is rejected.
  const baseIdx = join(work, 'base-indices.json');
  writeFileSync(baseIdx, '[]\n');
  linkSync(baseIdx, join(extraDir, 'base-indices-link.json'));
  const baseIdxLinkRes = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', baseIdx, '--out-indices', join(work, 'idx2.json')],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(baseIdxLinkRes.status, 1);
  assert.match(baseIdxLinkRes.stderr, /not a regular file/i);

  // Invalid JSON in --base-indices does not leak snippet.
  const badBaseIdx = join(work, 'bad-base-indices.json');
  writeFileSync(badBaseIdx, '[{"secret":"pinLeakToken888"');
  const badIdxRes = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', badBaseIdx, '--out-indices', join(work, 'idx3.json')],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(badIdxRes.status, 1);
  assert.equal(badIdxRes.stderr.trim(), 'Base indices contains invalid JSON');
  assert.doesNotMatch(badIdxRes.stderr, /pinLeakToken888/);

  // Source guards: single-open readSliceFd, final lstat/realpath checks, nlink===1n,
  // unconditional MAX_PIN_FILE.
  const src = readFileSync(TOOL('generate-native-pins.mjs'), 'utf8');
  assert.doesNotMatch(src, /function readSlice\(/);
  assert.match(src, /function readSliceFd\(/);
  assert.match(src, /stat\.size !== BigInt\(bytes\)/);
  assert.match(src, /Buffer\.byteLength\(serialized\) > MAX_PIN_FILE/);
  assert.match(src, /err instanceof SyntaxError \? 'Invalid JSON input\.'/);
});

test('W9 generate-native-pins redacts destination/apostrophe paths in linear time and uses a symlink-safe isMain guard', t => {
  const adversarial = [
    ['50k-path-prefix', ", read '/".repeat(6250)],
    ['50k-unclosed-path', ", read '/" + 'a'.repeat(49990)],
    ['50k-unclosed-repeat', ", read '/a ".repeat(4500)],
    ['50k-apostrophe-repeat', ", read '/" + "a'".repeat(25000)],
    ['50k-arrow-repeat', "-> '/".repeat(10000)],
    ['50k-arrow-unclosed', "-> '/a ".repeat(7000)],
    ['50k-quotes-spaces', ", read '/" + "   '".repeat(12500)],
  ];

  for (const fileName of ['generate-native-pins.mjs']) {
    const redact = extractRedactSecrets(fileName);
    assert.equal(
      redact("ENOENT: no such file or directory, open '/var/private/secret.json'"),
      "ENOENT: no such file or directory, open '[PATH]'",
      fileName,
    );
    assert.equal(
      redact("ENOENT: no such file or directory, rename '/tmp/a/b' -> '/tmp/c/d'"),
      "ENOENT: no such file or directory, rename '[PATH]' -> '[PATH]'",
      fileName,
    );
    assert.equal(
      redact("EACCES: permission denied, copyfile 'C:\\Users\\bob's\\src' -> 'D:\\dst's\\out'"),
      "EACCES: permission denied, copyfile '[PATH]' -> '[PATH]'",
      fileName,
    );
    assert.equal(
      redact("ENOENT: no such file or directory, open '/home/o'reilly/secret.json'"),
      "ENOENT: no such file or directory, open '[PATH]'",
      fileName,
    );
    assert.equal(
      redact("ENOENT: no such file or directory, symlink '/a's/b' -> 'C:/c's/d'"),
      "ENOENT: no such file or directory, symlink '[PATH]' -> '[PATH]'",
      fileName,
    );
    assert.equal(redact("-> '/private/dest's/file'"), "-> '[PATH]'", fileName);

    // Warm up JIT before timing.
    redact("ENOENT: no such file or directory, rename '/a/b' -> '/c/d'");
    for (const [label, input] of adversarial) {
      const t0 = performance.now();
      const out = redact(input);
      const dt = performance.now() - t0;
      assert.equal(typeof out, 'string');
      assert.ok(dt < 15, `${fileName} ${label} took ${dt.toFixed(2)}ms (expected < 15ms)`);
    }
  }

  // Symlink-safe isMain: invoking tools through a symlink runs CLI handler (non-zero usage error).
  const symDir = makeTmp(t, 'w9-sym-');
  for (const [tool, expectedMsg] of [
    ['generate-native-pins.mjs', /Usage: generate-native-pins/],
  ]) {
    const linkPath = join(symDir, tool);
    symlinkSync(TOOL(tool), linkPath);
    const res = spawnSync(process.execPath, [linkPath], { encoding: 'utf8', env: CPU_ENV, timeout: 10000 });
    assert.equal(res.status, 1, `${tool} invoked via symlink did not execute CLI`);
    assert.match(res.stderr, expectedMsg, `${tool} via symlink`);
  }
});
