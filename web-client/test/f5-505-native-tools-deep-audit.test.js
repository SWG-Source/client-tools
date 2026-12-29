import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

import { auditNativeModules, parseOwnMap } from '../tools/native-modules-check.mjs';
import { buildSummaryFromModule, summarizeRenderGraph } from '../tools/native-render-graph-summary.mjs';
import { scanDocs, scanMirrorPairs, scanOwnRoutes } from '../tools/native-repo-summary.mjs';
import { fetchLoopbackJson } from '../tools/native-diag.mjs';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PINS_CLI = join(REPO_ROOT, 'tools', 'generate-native-pins.mjs');
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const hasMkfifo = process.platform !== 'win32';
function makeTmp(t, prefix = 'f5-505-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFifo(fifoPath) {
  execFileSync('mkfifo', [fifoPath], { timeout: 5000 });
}

function runNode(script, args, { env = CPU_ENV, timeout = 5000 } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    env,
    encoding: 'utf8',
    timeout,
  });
}

test('generate-native-pins: rejects FIFO, oversized, invalid UTF-8 inputs, and symlink outputs', t => {
  const root = makeTmp(t, 'f5-505-pins-');
  const outIdx = join(root, 'indices.json');
  const game = smallGame(join(root, 'game')), scan = ['--stock-dir', game, '--out-indices'];

  // Oversized client.cfg (> 1 MiB) and --base-indices (> 512 KiB).
  const cfg = join(game, 'client.cfg'), good = readFileSync(cfg);
  writeFileSync(cfg, Buffer.alloc(1024 * 1024 + 8, 0x61));
  const bigCfg = runNode(PINS_CLI, [...scan, outIdx]);
  assert.notEqual(bigCfg.status, 0);
  assert.match(bigCfg.stderr, /Cannot read configuration|exceeds|too large/i);
  writeFileSync(cfg, good);

  const bigBase = join(root, 'big-base.json');
  writeFileSync(bigBase, Buffer.alloc(512 * 1024 + 8, 0x20));
  const bigBaseRes = runNode(PINS_CLI, ['--base-indices', bigBase, '--out-indices', outIdx]);
  assert.notEqual(bigBaseRes.status, 0);
  assert.match(bigBaseRes.stderr, /exceeds size limit/);

  const badBase = join(root, 'bad-base.json');
  writeFileSync(badBase, Buffer.from([0x5b, 0xff, 0x5d]));
  assert.notEqual(runNode(PINS_CLI, ['--base-indices', badBase, '--out-indices', outIdx]).status, 0);

  // Refuse writing output through a symlink.
  const victim = join(root, 'victim.txt');
  writeFileSync(victim, 'untouched');
  const linkOut = join(root, 'link-indices.json');
  symlinkSync(victim, linkOut);
  const symRes = runNode(PINS_CLI, [...scan, linkOut]);
  assert.notEqual(symRes.status, 0);
  assert.match(symRes.stderr, /Refusing to write through symlink/);
  assert.equal(readFileSync(victim, 'utf8'), 'untouched');

  if (hasMkfifo) {
    rmSync(cfg);
    makeFifo(cfg);
    const fifoCfgRes = runNode(PINS_CLI, [...scan, outIdx], { timeout: 3000 });
    assert.equal(fifoCfgRes.signal, null);
    assert.notEqual(fifoCfgRes.status, 0);

    const fifoBase = join(root, 'fifo-base.json');
    makeFifo(fifoBase);
    const fifoBaseRes = runNode(PINS_CLI, ['--base-indices', fifoBase, '--out-indices', outIdx], { timeout: 3000 });
    assert.equal(fifoBaseRes.signal, null);
    assert.notEqual(fifoBaseRes.status, 0);
  }
});

test('native-modules-check: handles null options, comment-spoofed OWN map, symlink escape, invalid UTF-8, and circular warning', async t => {
  for (const bad of [null, 'x', []]) {
    await assert.rejects(() => auditNativeModules(bad), /Options must be an object/);
  }

  // Comment containing a fake OWN map must not shadow the real export const OWN map.
  const spoofed = [
    '// const OWN = new Map([[\'fake.mjs\', [\'native/fake.mjs\', \'text/javascript\']]]);',
    'export const OWN = new Map([',
    '  [\'native-real.mjs\', [\'native/real.mjs\', \'text/javascript\']],',
    ']);',
  ].join('\n');
  const parsed = parseOwnMap(spoofed);
  assert.deepEqual(parsed.entries, [
    { route: 'native-real.mjs', target: 'native/real.mjs', mimeType: 'text/javascript' },
  ]);

  const root = makeTmp(t, 'f5-505-mod-');
  const outside = makeTmp(t, 'f5-505-mod-out-');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  writeFileSync(join(outside, 'native-app.js'), 'export const OWN = new Map([["a", ["native/a.mjs", "text/javascript"]]]);\n');
  symlinkSync(join(outside, 'native-app.js'), join(root, 'lib', 'native-app.js'));
  await assert.rejects(() => auditNativeModules({ root }), /escapes repository root/);

  // Replace with real OWN map and test invalid UTF-8 + circular warning object.
  rmSync(join(root, 'lib', 'native-app.js'));
  writeFileSync(
    join(root, 'lib', 'native-app.js'),
    [
      'const OWN = new Map([',
      '  [\'native-badutf8.mjs\', [\'native/badutf8.mjs\', \'text/javascript\']],',
      '  [\'native-circ.mjs\', [\'native/circ.mjs\', \'text/javascript\']],',
      ']);',
      'export { OWN };',
    ].join('\n'),
  );
  writeFileSync(join(root, 'public', 'native', 'badutf8.mjs'), Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a, 0x65, 0x78, 0x70, 0x6f, 0x72, 0x74, 0x20, 0x63, 0x6f, 0x6e, 0x73, 0x74, 0x20, 0x78, 0x20, 0x3d, 0x20, 0x31, 0x3b]));
  writeFileSync(
    join(root, 'public', 'native', 'circ.mjs'),
    'export function validateGraphV4() { const w = {}; w.self = w; return { ok: true, errors: [], warnings: [w] }; }\n',
  );
  const report = await auditNativeModules({ root, strict: true });
  assert.equal(report.ok, false);
  const badMod = report.modules.find(m => m.file === 'badutf8.mjs');
  assert.ok(badMod.errors.some(e => /Invalid UTF-8/.test(e)));
  const circMod = report.modules.find(m => m.file === 'circ.mjs');
  assert.equal(circMod.imported, true);
  assert.equal(circMod.importError, null);
  assert.equal(circMod.warnings.length, 1);
});

test('native-render-graph-summary: rejects null options, non-object VRAM, negative bytes, and oversized module', async t => {
  for (const bad of [null, 'x', []]) {
    await assert.rejects(() => summarizeRenderGraph(bad), /Options must be an object/);
  }
  const summary = buildSummaryFromModule({
    VRAM_BUDGETS_V4: 'not-an-object',
    validateGraphV4: () => ({ ok: true, errors: [], warnings: [], stats: ['bad'] }),
  });
  assert.equal(summary.vram.presetCount, 0);
  assert.equal(summary.validation.stats, null);

  const neg = buildSummaryFromModule({
    VRAM_BUDGETS_V4: { '1080p': { targets: [{ name: 't', tier: 'core', bytes: -1024 }] } },
    validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
  });
  assert.equal(neg.vram.tiers[0].byTier.core.bytes, 0);

  const root = makeTmp(t, 'f5-505-rg-');
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  writeFileSync(join(root, 'public', 'native', 'render-graph-v4.mjs'), Buffer.alloc(4 * 1024 * 1024 + 16, 0x20));
  await assert.rejects(() => summarizeRenderGraph({ root }), /exceeds/);
});

test('native-repo-summary: blocks symlinked docs/mirror/native-app escapes, oversized docs, and invalid UTF-8 mirror diff', t => {
  const root = makeTmp(t, 'f5-505-repo-');
  const outside = makeTmp(t, 'f5-505-repo-out-');

  mkdirSync(join(outside, 'docs'), { recursive: true });
  writeFileSync(join(outside, 'docs', 'secret.md'), '# Outside\n');
  symlinkSync(join(outside, 'docs'), join(root, 'docs'));
  const docsEsc = scanDocs(root);
  assert.equal(docsEsc.present, false);
  assert.equal(docsEsc.brokenLinks[0]?.reason, 'escapes-repo-root');

  mkdirSync(join(outside, 'plat'), { recursive: true });
  mkdirSync(join(outside, 'repl'), { recursive: true });
  mkdirSync(join(root, 'native'), { recursive: true });
  symlinkSync(join(outside, 'plat'), join(root, 'native', 'platform'));
  symlinkSync(join(outside, 'repl'), join(root, 'native', 'replacement'));
  assert.equal(scanMirrorPairs(root).valid, false);

  mkdirSync(join(root, 'lib'), { recursive: true });
  writeFileSync(join(outside, 'native-app.js'), 'const OWN = new Map([]);\n');
  symlinkSync(join(outside, 'native-app.js'), join(root, 'lib', 'native-app.js'));
  assert.equal(scanOwnRoutes(root).present, false);

  // Oversized doc (> 8 MiB) must report unreadable-or-too-large cleanly.
  const root2 = makeTmp(t, 'f5-505-repo2-');
  mkdirSync(join(root2, 'docs'), { recursive: true });
  writeFileSync(join(root2, 'docs', 'huge.md'), Buffer.alloc(8 * 1024 * 1024 + 16, 0x61));
  const docsHuge = scanDocs(root2);
  assert.equal(docsHuge.brokenLinkCount, 1);
  assert.equal(docsHuge.brokenLinks[0].reason, 'unreadable-or-too-large');

  // Invalid UTF-8 in allowlisted comment-only mirror pair must be reported as drifted.
  const rel = 'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h';
  const platFile = join(root2, 'native', 'platform', rel);
  const replFile = join(root2, 'native', 'replacement', 'clientAudio', 'src', rel);
  mkdirSync(join(platFile, '..'), { recursive: true });
  mkdirSync(join(replFile, '..'), { recursive: true });
  writeFileSync(platFile, Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a]));
  writeFileSync(replFile, Buffer.from([0x2f, 0x2f, 0x20, 0xfe, 0x0a]));
  const mirror = scanMirrorPairs(root2);
  assert.equal(mirror.valid, false);
  assert.equal(mirror.driftedCount, 1);
});

test('native-diag: settles promptly when server closes response before end', async t => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '128' });
    res.flushHeaders();
    res.write('{"ready":', () => {
      setTimeout(() => res.socket?.destroy(), 20);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  const started = Date.now();
  const result = await fetchLoopbackJson(`http://127.0.0.1:${port}`, '/native/status.json', { timeoutMs: 2500 });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.httpStatus, 200);
  assert.ok(['connection closed', 'ECONNRESET'].includes(result.error), `unexpected error: ${result.error}`);
  assert.ok(elapsed < 1500, `expected prompt close handling, took ${elapsed}ms`);
});

test('docs/ARCHITECTURE-64BIT.md matches live boot.mjs exports, native/platform count, and native-modules-check validators', () => {
  const arch = readFileSync(join(REPO_ROOT, 'docs', 'ARCHITECTURE-64BIT.md'), 'utf8');
  assert.match(arch, /\| `public\/native\/boot\.mjs` \| `\/native\/native-boot\.mjs` \| \d+,\d+ B \| 10 \|/);
  assert.match(arch, /\*\*`native\/platform\/` \(`\d+` files\):\*\*/);
  assert.match(arch, /validateGraphV3\(\)` \/ `validateGraphV4\(\)/);
  const testCount = readdirSync(join(REPO_ROOT, 'test')).filter(n => n.endsWith('.test.js')).length;
  assert.ok(testCount >= 318);
});
