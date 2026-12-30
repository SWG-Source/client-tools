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
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  parseOwnRoutes,
  scanDocs,
  scanOwnRoutes,
} from '../tools/native-repo-summary.mjs';
import {
  buildSummaryFromModule,
  formatMarkdown,
  main as renderGraphMain,
  summarizeRenderGraph,
} from '../tools/native-render-graph-summary.mjs';
import { percentile } from '../tools/native-bench.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = Object.freeze({
  extra: join(REPO_ROOT, 'tools', 'extra-library.mjs'),
  repo: join(REPO_ROOT, 'tools', 'native-repo-summary.mjs'),
  graph: join(REPO_ROOT, 'tools', 'native-render-graph-summary.mjs'),
  bench: join(REPO_ROOT, 'tools', 'native-bench.mjs'),
});

const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function runCli(scriptPath, args, env = CPU_ENV) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

test('native-repo-summary.mjs: scanDocs catches symlink escapes, empty query-only targets, preserves ..notes.md, and avoids quadratic regex stall', (t) => {
  const work = makeTempDir(t, 'swg-repo-adv-');
  const outside = writeRel(work, 'outside.md', 'outside\n');
  const repo = join(work, 'repo');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeRel(repo, '..notes.md', 'inside repo\n');
  symlinkSync(outside, join(repo, 'docs', 'escape-link.md'));
  writeRel(
    repo,
    'docs/index.md',
    [
      '[valid-dotdot](../..notes.md)',
      '[symlink-escape](escape-link.md)',
      '[query-only](?foo=bar)',
      '[nul-byte](foo%00bar.md)',
    ].join('\n'),
  );

  const res = scanDocs(repo);
  assert.equal(res.brokenLinkCount, 3);
  assert.deepEqual(
    res.brokenLinks.map((item) => [item.line, item.target, item.reason]),
    [
      [2, 'escape-link.md', 'escapes-repo-root'],
      [3, '?foo=bar', 'empty-target'],
      [4, 'foo%00bar.md', 'missing-target'],
    ],
  );

  // Linear-time link scanning on adversarial unclosed bracket / paren lines.
  const redosRepo = join(work, 'redos');
  writeRel(
    redosRepo,
    'docs/stress.md',
    `${'['.repeat(60_000)}x\n${'[a]('.repeat(30_000)}x\n`,
  );
  const t0 = performance.now();
  const stress = scanDocs(redosRepo);
  const elapsedMs = performance.now() - t0;
  assert.equal(stress.brokenLinkCount, 0);
  assert.ok(elapsedMs < 500, `scanDocs took ${elapsedMs.toFixed(1)} ms on adversarial markdown`);
});

test('native-repo-summary.mjs: parseOwnRoutes ignores commented OWN/]); and scanOwnRoutes rejects path traversal & symlink escape', (t) => {
  const commentedSrc = [
    "// const OWN = new Map([['fake.mjs', ['native/fake.mjs', 'text/javascript']]]);",
    'const OWN = new Map([',
    "  ['alpha.mjs', ['native/alpha.mjs', 'text/javascript']],",
    '  // historical note: old table closed with ]);',
    "  ['beta.mjs', ['native/beta.mjs', 'text/javascript']],",
    ']);',
  ].join('\n');

  const parsed = parseOwnRoutes(commentedSrc);
  assert.equal(parsed.found, true);
  assert.deepEqual(
    parsed.entries.map((e) => e.route),
    ['alpha.mjs', 'beta.mjs'],
  );

  const work = makeTempDir(t, 'swg-own-adv-');
  const outside = writeRel(work, 'outside.js', 'export const outside = true;\n');
  const repo = join(work, 'repo');
  writeRel(repo, 'README.md', '# root\n');
  writeRel(repo, 'public/native/ok.mjs', 'export const ok = true;\n');
  symlinkSync(outside, join(repo, 'public', 'native', 'sym-escape.mjs'));
  writeRel(
    repo,
    'lib/native-app.js',
    [
      'const OWN = new Map([',
      "  ['ok.mjs', ['native/ok.mjs', 'text/javascript']],",
      "  ['traverse.mjs', ['../README.md', 'text/plain']],",
      "  ['sym.mjs', ['native/sym-escape.mjs', 'text/javascript']],",
      ']);',
    ].join('\n'),
  );

  const scanned = scanOwnRoutes(repo);
  const byRoute = Object.fromEntries(scanned.routes.map((r) => [r.route, r.exists]));
  assert.deepEqual(byRoute, {
    'ok.mjs': true,
    'traverse.mjs': false,
    'sym.mjs': false,
  });
  assert.deepEqual(scanned.missingTargets, ['sym.mjs', 'traverse.mjs']);
});

test('native-render-graph-summary.mjs: blocks __proto__ pollution/drop, guards null entries, rejects string sizeBytes, and blocks symlink escape', async (t) => {
  const protoIssue = JSON.parse('{"__proto__":{"polluted":"yes"},"message":"boom"}');
  const protoSummary = buildSummaryFromModule({
    RENDER_GRAPH_V4_PASSES: [],
    TEXTURE_UNITS_V4: [],
    UBO_BINDINGS_V4: [
      { binding: 0, blockName: 'StrSize', status: 'active', sizeBytes: '64' },
    ],
    VRAM_BUDGETS_V4: {
      '1080p': {
        width: 1920,
        height: 1080,
        targets: [{ name: 't0', tier: '__proto__', bytes: 1024 }],
      },
    },
    validateGraphV4: () => ({ ok: false, errors: [protoIssue], warnings: [] }),
  });

  assert.equal(protoSummary.validation.errors[0].polluted, undefined);
  assert.equal(Object.hasOwn(protoSummary.validation.errors[0], '__proto__'), true);
  assert.equal(Object.hasOwn(protoSummary.vram.tiers[0].byTier, '__proto__'), true);
  assert.equal(protoSummary.vram.tiers[0].byTier['__proto__'].count, 1);
  assert.equal(protoSummary.vram.tiers[0].byTier['__proto__'].bytes, 1024);
  assert.equal(protoSummary.totals.activeUboBytes, 0);
  const md = formatMarkdown({ ...protoSummary, preset: '1080p' });
  assert.match(md, /`__proto__` \| 1 \| 1024/);

  for (const [label, patch, errRe] of [
    ['texture-null', { TEXTURE_UNITS_V4: [null] }, /Invalid texture unit entry at index 0/],
    ['ubo-null', { UBO_BINDINGS_V4: [null] }, /Invalid UBO binding entry at index 0/],
    [
      'target-null',
      { VRAM_BUDGETS_V4: { '1080p': { targets: [null] } } },
      /Invalid vram target entry at index 0/,
    ],
  ]) {
    assert.throws(
      () =>
        buildSummaryFromModule({
          validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
          ...patch,
        }),
      errRe,
      `expected descriptive error for ${label}`,
    );
  }

  // Symlinked render-graph-v4.mjs escaping --root must be rejected without importing.
  const work = makeTempDir(t, 'swg-rg-adv-');
  const marker = join(work, 'executed-marker');
  const outsideMod = writeRel(
    work,
    'outside-rg.mjs',
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'pwned');\nexport function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n`,
  );
  const rgRoot = join(work, 'rg-root');
  mkdirSync(join(rgRoot, 'public', 'native'), { recursive: true });
  symlinkSync(outsideMod, join(rgRoot, 'public', 'native', 'render-graph-v4.mjs'));

  await assert.rejects(() => summarizeRenderGraph({ root: rgRoot }), /must not traverse symlinks/);
  assert.throws(() => readFileSync(marker), { code: 'ENOENT' });

  // Non-JSON-serializable BigInt in validateGraphV4().stats must exit 1 cleanly (no unhandled rejection).
  const bigRoot = join(work, 'big-root');
  writeRel(
    bigRoot,
    'public/native/render-graph-v4.mjs',
    'export function validateGraphV4() { return { ok: true, errors: [], warnings: [], stats: { big: 1n } }; }\n',
  );
  let out = '';
  let err = '';
  const code = await renderGraphMain(['--root', bigRoot, '--json'], {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
  });
  assert.equal(code, 1);
  assert.equal(err, '');
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.checkPassed, false);
  assert.match(parsed.error, /BigInt/i);
});

test('native-bench.mjs: percentile rejects NaN and single-dash flag values fail cleanly with exit 2', () => {
  assert.throws(() => percentile([1, 2, 3], Number.NaN), /Invalid percentile value: NaN/);

  for (const args of [
    ['--format', '-h'],
    ['--iterations', '-h'],
    ['--warmup', '-x'],
    ['--archive-bytes', '-z'],
  ]) {
    const res = runCli(TOOLS.bench, args);
    assert.equal(res.status, 2, `expected exit 2 for ${args.join(' ')}`);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /^native-bench: /);
  }
});
