import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  buildSummaryFromModule,
  main as rgMain,
  summarizeRenderGraph,
} from '../tools/native-render-graph-summary.mjs';
import { readBoundedStdin } from '../tools/check-native-presentation.mjs';
import { coverageCLI, nativeCoverage } from '../lib/native-coverage.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLS_DIR = join(REPO_ROOT, 'tools');
const LIB_DIR = join(REPO_ROOT, 'lib');
const COVERAGE_URL = new URL('../lib/native-coverage.js', import.meta.url).href;

function makeTmp(t, prefix = 'w10-misc-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileStamp(filePath) {
  const s = statSync(filePath, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

// --- 1. tools/native-render-graph-summary.mjs ---

test('w10 render-graph-summary: rejects unsafe ints, NaN, Infinity, floats, and negatives in VRAM and UBO stats', () => {
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  const badNums = [NaN, Infinity, -Infinity, -1, -100, '42', {}, []];

  for (const bad of badNums) {
    const summary = buildSummaryFromModule({
      MAX_UBO_BINDINGS: 1,
      UBO_BINDINGS_V4: [
        {
          binding: 0,
          blockName: 'b0',
          status: 'active',
          sizeBytes: bad,
          vec4Slots: bad,
        },
      ],
      VRAM_BUDGETS_V4: {
        '1080p': {
          width: bad,
          height: bad,
          coreHdrBytes: bad,
          coreHdrMib: bad,
          csm4kDeltaMib: bad,
          optionalV2NextgenBytes: bad,
          optionalV2NextgenMib: bad,
          optionalV3RtBytes: bad,
          optionalV3RtMib: bad,
          optionalV3AssetBytes: bad,
          optionalV3AssetMib: bad,
          totalV3RtBytes: bad,
          totalV3RtMib: bad,
          totalFullV3Bytes: bad,
          totalFullV3Mib: bad,
          optionalV4IblBytes: bad,
          optionalV4IblMib: bad,
          totalFullV4Bytes: bad,
          totalFullV4Mib: bad,
          targets: [{ name: 't0', tier: 'core', bytes: bad }],
        },
      },
      validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
    });

    const tier = summary.vram.tiers[0];
    assert.equal(tier.width, null);
    assert.equal(tier.height, null);
    assert.equal(tier.csm4kDeltaMib, null);
    assert.equal(tier.targets[0].bytes, 0);
    assert.equal(tier.byTier.core.bytes, 0);
    for (const k of [
      'coreHdrBytes',
      'coreHdrMib',
      'optionalV2NextgenBytes',
      'optionalV2NextgenMib',
      'optionalV3RtBytes',
      'optionalV3RtMib',
      'optionalV3AssetBytes',
      'optionalV3AssetMib',
      'totalV3RtBytes',
      'totalV3RtMib',
      'totalFullV3Bytes',
      'totalFullV3Mib',
      'optionalV4IblBytes',
      'optionalV4IblMib',
      'totalFullV4Bytes',
      'totalFullV4Mib',
    ]) {
      assert.equal(tier[k], 0, `${k} for bad=${String(bad)}`);
      assert.equal(Object.is(tier[k], -0), false, `${k} must not be -0`);
    }

    const block = summary.uboSlots.slots[0].blocks[0];
    assert.equal(block.sizeBytes, 0);
    assert.equal(block.vec4Slots, 0);
    assert.equal(summary.uboSlots.slots[0].totalBytes, 0);
    assert.equal(Object.is(summary.uboSlots.slots[0].totalBytes, -0), false);
  }

  // Non-integer floats and unsafe integers are rejected for integer fields; finite floats/numbers remain valid for MiB fields.
  for (const val of [1.5, unsafe]) {
    const numSummary = buildSummaryFromModule({
      MAX_UBO_BINDINGS: 1,
      UBO_BINDINGS_V4: [{ binding: 0, blockName: 'f', status: 'active', sizeBytes: val, vec4Slots: val }],
      VRAM_BUDGETS_V4: {
        '1080p': {
          width: val,
          height: val,
          coreHdrBytes: val,
          coreHdrMib: val,
          csm4kDeltaMib: val,
          targets: [{ name: 't0', tier: 'core', bytes: val }],
        },
      },
      validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
    });
    const nTier = numSummary.vram.tiers[0];
    assert.equal(nTier.width, null);
    assert.equal(nTier.height, null);
    assert.equal(nTier.coreHdrBytes, 0);
    assert.equal(nTier.coreHdrMib, val);
    assert.equal(nTier.csm4kDeltaMib, val);
    assert.equal(nTier.targets[0].bytes, 0);
    assert.equal(numSummary.uboSlots.slots[0].blocks[0].sizeBytes, 0);
    assert.equal(numSummary.uboSlots.slots[0].blocks[0].vec4Slots, 0);
    assert.equal(numSummary.uboSlots.slots[0].totalBytes, 0);
  }

  // Negative zero is normalized to +0 (never -0).
  const negZeroSummary = buildSummaryFromModule({
    MAX_UBO_BINDINGS: 1,
    UBO_BINDINGS_V4: [{ binding: 0, blockName: 'z', status: 'active', sizeBytes: -0, vec4Slots: -0 }],
    VRAM_BUDGETS_V4: {
      '1080p': {
        width: -0,
        height: -0,
        coreHdrBytes: -0,
        coreHdrMib: -0,
        csm4kDeltaMib: -0,
        targets: [{ name: 't0', tier: 'core', bytes: -0 }],
      },
    },
    validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
  });
  const zTier = negZeroSummary.vram.tiers[0];
  assert.equal(Object.is(zTier.width, 0), true);
  assert.equal(Object.is(zTier.height, 0), true);
  assert.equal(Object.is(zTier.coreHdrBytes, 0), true);
  assert.equal(Object.is(zTier.coreHdrMib, 0), true);
  assert.equal(Object.is(zTier.csm4kDeltaMib, 0), true);
  assert.equal(Object.is(zTier.targets[0].bytes, 0), true);
  assert.equal(Object.is(negZeroSummary.uboSlots.slots[0].blocks[0].sizeBytes, 0), true);
  assert.equal(Object.is(negZeroSummary.uboSlots.slots[0].blocks[0].vec4Slots, 0), true);
  assert.equal(Object.is(negZeroSummary.uboSlots.slots[0].totalBytes, 0), true);

  // Overflowing totalBytes from two MAX_SAFE_INTEGER blocks must not emit an unsafe int.
  const overflowSummary = buildSummaryFromModule({
    MAX_UBO_BINDINGS: 1,
    UBO_BINDINGS_V4: [
      { binding: 0, blockName: 'a', status: 'active', sizeBytes: Number.MAX_SAFE_INTEGER, vec4Slots: 1 },
      { binding: 0, blockName: 'b', status: 'active', sizeBytes: Number.MAX_SAFE_INTEGER, vec4Slots: 1 },
    ],
    VRAM_BUDGETS_V4: {},
    validateGraphV4: () => ({ ok: true, errors: [], warnings: [] }),
  });
  assert.equal(overflowSummary.uboSlots.slots[0].totalBytes, 0);
});

test('w10 render-graph-summary: scrubs realRoot/resolvedRoot, redacts apostrophe/arrow/Windows paths, and verifies TOCTOU defenses', async (t) => {
  const realBase = makeTmp(t, 'w10-rg-real-');
  const linkBase = makeTmp(t, 'w10-rg-link-');
  const symRoot = join(linkBase, 'alias-root');
  symlinkSync(realBase, symRoot);

  mkdirSync(join(realBase, 'public', 'native'), { recursive: true });
  // Throw an error embedding BOTH realBase and symRoot, plus apostrophe/arrow/Windows paths.
  writeFileSync(
    join(realBase, 'public', 'native', 'render-graph-v4.mjs'),
    `
      export function validateGraphV4() {
        throw new Error(
          "boom at " + ${JSON.stringify(realBase)} +
          " and " + ${JSON.stringify(symRoot)} +
          ", read '/var/o'brien/secret.mjs' -> 'C:/Users/alice/secret.mjs'"
        );
      }
    `,
  );

  await assert.rejects(
    () => summarizeRenderGraph({ root: symRoot }),
    (err) => {
      assert.equal(err.message.includes(realBase), false, `leaked realRoot: ${err.message}`);
      assert.equal(err.message.includes(symRoot), false, `leaked resolvedRoot: ${err.message}`);
      assert.equal(err.message.includes("o'brien"), false, `leaked apostrophe path: ${err.message}`);
      assert.equal(err.message.includes('alice'), false, `leaked arrow Windows path: ${err.message}`);
      assert.match(err.message, /read '\[PATH\]' -> '\[PATH\]'/);
      return true;
    },
  );

  // Verify main() also scrubs root and redacts apostrophe/arrow paths.
  let out = '';
  let errOut = '';
  const code = await rgMain(
    ['--root', symRoot],
    {
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { errOut += s; } },
    },
  );
  assert.equal(code, 1);
  assert.equal(out, '');
  assert.equal(errOut.includes(realBase), false);
  assert.equal(errOut.includes(symRoot), false);
  assert.equal(errOut.includes("o'brien"), false);
  assert.equal(errOut.includes('alice'), false);

  // Verify symlinked parent directory is rejected.
  const parentSymRoot = makeTmp(t, 'w10-rg-parent-sym-');
  const outsideDir = makeTmp(t, 'w10-rg-outside-');
  mkdirSync(join(outsideDir, 'native'), { recursive: true });
  writeFileSync(join(outsideDir, 'native', 'render-graph-v4.mjs'), 'export function validateGraphV4() { return { ok: true, errors: [], warnings: [] }; }\n');
  symlinkSync(outsideDir, join(parentSymRoot, 'public'));
  await assert.rejects(() => summarizeRenderGraph({ root: parentSymRoot }), /must not traverse symlinks/);

  // Verify TOCTOU re-walk, stamp comparison, and sized buffer allocation in source.
  const src = readFileSync(join(TOOLS_DIR, 'native-render-graph-summary.mjs'), 'utf8');
  assert.match(src, /Math\.min\(Number\(st\.size\) \+ 1, maxBytes \+ 1\)/);
  assert.match(src, /const post = resolveGraphPathNoSymlink\(realRoot\)/);
  assert.match(src, /fileStamp\(post\.stat\) !== readResult\.stamp/);
  assert.match(src, /return \{ buf: buf\.subarray\(0, total\), stamp \}/);
});

// --- 2. tools/check-native-viewport.mjs ---

test('w10 check-native-viewport: deadline, and .catch before .finally', () => {
  const viewportSrc = readFileSync(join(TOOLS_DIR, 'check-native-viewport.mjs'), 'utf8');

  // Wall-clock deadline (15_000 ms) on the polling loop and .catch(() => {}) before .finally().
  assert.match(viewportSrc, /const deadline = Date\.now\(\) \+ 15_000;/);
  assert.match(viewportSrc, /for \(let i = 0; i < 100 && Date\.now\(\) < deadline; i\+\+\)/);
  assert.match(viewportSrc, /cleanup\(true, !first\)\.catch\(\(\) => \{\}\)\.finally\(\(\) => process\.exit/);

  // Linear context-error helper replaces quadratic /context.*(destroyed|found)/i ReDoS.
  for (const [name, src] of [['viewport', viewportSrc]]) {
    assert.doesNotMatch(src, /\/context\.\*\(destroyed\|found\)\/i/, `${name} must not use quadratic context regex`);
    assert.match(src, /function isTransientContextError\(error\)/, `${name} must define isTransientContextError`);
  }
  assert.match(viewportSrc, /req\.url\?\.split\('\?'\)\[0\] === '\/favicon\.ico'/);
  assert.match(viewportSrc, /isTransientContextError\(error\)/);
});

// --- 3. tools/check-native-presentation.mjs ---

test('w10 check-native-presentation: readBoundedStdin enforces timeout, unrefs timer, rejects non-Buffer chunks, and respects maxBytes', async () => {
  const src = readFileSync(join(TOOLS_DIR, 'check-native-presentation.mjs'), 'utf8');
  assert.match(src, /const stdinTimeoutMs = 15_000;/);
  assert.match(src, /timer\.unref\?\.\(\);/);

  // Rejects non-Buffer chunks (e.g., string chunks from setEncoding('utf8')).
  const strStream = new PassThrough();
  strStream.setEncoding('utf8');
  strStream.end('[]');
  await assert.rejects(() => readBoundedStdin(strStream, { maxBytes: 1024, timeoutMs: 500 }));
  assert.equal(strStream.destroyed, true);

  // Times out an idle stream cleanly.
  const idleStream = new PassThrough();
  const t0 = performance.now();
  await assert.rejects(
    () => readBoundedStdin(idleStream, { maxBytes: 1024, timeoutMs: 40 }),
    /stdin timeout/,
  );
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `expected prompt timeout, got ${elapsed.toFixed(1)} ms`);
  assert.equal(idleStream.destroyed, true);

  // Enforces maxBytes.
  const bigStream = new PassThrough();
  bigStream.end(Buffer.alloc(32, 0x20));
  await assert.rejects(() => readBoundedStdin(bigStream, { maxBytes: 16, timeoutMs: 500 }));
  assert.equal(bigStream.destroyed, true);

  // Accepts valid Buffer chunks.
  const okStream = new PassThrough();
  okStream.write(Buffer.from('[[0,'));
  okStream.end(Buffer.from('null]]'));
  const got = await readBoundedStdin(okStream, { maxBytes: 64, timeoutMs: 500 });
  assert.equal(got.toString('utf8'), '[[0,null]]');
});

// --- 4. lib/native-coverage.js ---

test('w10 native-coverage: enforces MAX_TOC_BYTES (32 MiB) before readFileSync and rejects BOM watch lists', (t) => {
  const src = readFileSync(join(LIB_DIR, 'native-coverage.js'), 'utf8');
  assert.match(src, /const MAX_TOC_BYTES = 32 \* 1024 \* 1024;/);
  assert.match(src, /file\.length > MAX_TOC_BYTES \|\| !indexToc\(readExactSync\(fd, file\.length\)/);
  // The strict decoder is hoisted once (f9d7885d) and used for the watch list.
  assert.match(src, /const UTF8_FATAL = new TextDecoder\('utf-8', \{ fatal: true, ignoreBOM: true \}\);/);
  assert.match(src, /UTF8_FATAL\.decode\(raw\)/);

  // Sparse TOC of 32 MiB + 1 byte must fail closed without reading into memory.
  const dir = makeTmp(t, 'w10-cov-toc-');
  const tocPath = join(dir, 'huge.toc');
  const hugeLen = 32 * 1024 * 1024 + 1;
  const fd = openSync(tocPath, 'w');
  try { ftruncateSync(fd, hugeLen); } finally { closeSync(fd); }

  const record = { path: tocPath, length: hugeLen, stamp: fileStamp(tocPath) };
  const lookup = new Map([['0'.repeat(32), record]]);
  const files = [{ name: 'huge.toc', id: '0'.repeat(32), bytes: hugeLen }];
  const rows = [{ name: 'huge.toc', role: 'stock', priority: 0, bytes: hugeLen, head: hugeLen, sha256: '0'.repeat(64) }];
  const catalog = { edition: 'source', files, lookup, manifest: JSON.stringify({ files, playerFiles: [] }) };

  const cap = nativeCoverage(['texture/surface.dds']);
  cap.start(catalog, rows);
  assert.equal(cap.report(), 'Coverage unavailable: incomplete or changed archive index');

  // coverageCLI rejects UTF-8 BOM watch list and preserves SIGINT exit-0 report contract.
  const bomFile = join(dir, 'bom.json');
  writeFileSync(bomFile, '\uFEFF["texture/surface.dds"]', 'utf8');
  assert.throws(
    () => coverageCLI(bomFile),
    { message: '--native-coverage requires a local JSON watch list (up to 256 KiB).' },
  );

  const okFile = join(dir, 'ok.json');
  writeFileSync(okFile, '["texture/surface.dds"]', 'utf8');
  const res = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { coverageCLI } from ${JSON.stringify(COVERAGE_URL)}; coverageCLI('ok.json'); process.emit('SIGINT');`,
    ],
    { cwd: dir, encoding: 'utf8', timeout: 5000 },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr.trim(), 'Coverage unavailable: no manifest');
  assert.equal(res.stdout, '');
});

// --- 5. d64bd026 CLI hardening regressions (Findings #1-#6) ---

test('d64bd026 native-modules-check: omits raw host root from auditNativeModules and --json output', async (t) => {
  const { auditNativeModules } = await import('../tools/native-modules-check.mjs');
  const root = makeTmp(t, 'd64-nm-root-');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  writeFileSync(
    join(root, 'lib', 'native-app.js'),
    "export const OWN = new Map([['native-ok.mjs', ['native/ok.mjs', 'text/javascript']]]);\n",
  );
  writeFileSync(join(root, 'public', 'native', 'ok.mjs'), 'export const ok = 1;\n');

  const report = await auditNativeModules({ root, strict: true });
  assert.equal(report.ok, true);
  assert.equal('root' in report, false, 'report must not expose raw host root path');

  const res = spawnSync(
    process.execPath,
    [join(TOOLS_DIR, 'native-modules-check.mjs'), '--json', '--strict', '--root', root],
    { encoding: 'utf8', timeout: 10_000 },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal('root' in parsed, false);
  assert.equal(res.stdout.includes(root), false, `leaked host root in JSON stdout: ${res.stdout}`);
});

test('d64bd026 flywheel-doctor: scrubs symlinked & relative host paths in nodeSyntaxCheck and uses import.meta.main/sameRealPath', async (t) => {
  const { realpathSync } = await import('node:fs');
  const { basename, dirname, relative } = await import('node:path');
  const { checkOwnFiles, checkSyntax } = await import('../tools/flywheel-doctor.mjs');

  const realRoot = realpathSync.native(makeTmp(t, 'd64-doc-real-'));
  const linkBase = realpathSync.native(makeTmp(t, 'd64-doc-link-'));
  const symRoot = join(linkBase, 'alias-repo');
  symlinkSync(realRoot, symRoot);
  mkdirSync(join(realRoot, 'tools'), { recursive: true });
  writeFileSync(join(realRoot, 'tools', 'broken.mjs'), 'export const x = (;\n', 'utf8');

  // Symlinked repoRoot must scrub BOTH symRoot and realRoot while preserving broken.mjs.
  const symRes = await checkSyntax(symRoot, { targets: [{ dir: 'tools', ext: '.mjs' }], rootFiles: [] });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.failures.length, 1);
  assert.match(symRes.failures[0].error, /broken\.mjs/);
  assert.equal(symRes.failures[0].error.includes(realRoot), false, `leaked realRoot: ${symRes.failures[0].error}`);
  assert.equal(symRes.failures[0].error.includes(symRoot), false, `leaked symRoot: ${symRes.failures[0].error}`);

  // Relative repoRoot must also scrub resolved/real host paths.
  const relRoot = relative(process.cwd(), realRoot);
  const relRes = await checkSyntax(relRoot, { targets: [{ dir: 'tools', ext: '.mjs' }], rootFiles: [] });
  assert.equal(relRes.ok, false);
  assert.equal(relRes.failures.length, 1);
  assert.match(relRes.failures[0].error, /broken\.mjs/);
  assert.equal(relRes.failures[0].error.includes(realRoot), false, `leaked realRoot on relative check: ${relRes.failures[0].error}`);

  // Source guards + win32 NTFS mixed-case acceptance via sameRealPath in checkOwnFiles.
  const docSrc = readFileSync(join(TOOLS_DIR, 'flywheel-doctor.mjs'), 'utf8');
  assert.match(docSrc, /const isMain = import\.meta\.main \?\?/);
  assert.match(docSrc, /realpathSync\.native\(publicDir\)/);
  assert.match(docSrc, /!sameRealPath\(target, real\)/);

  const ownRoot = realpathSync.native(makeTmp(t, 'd64-doc-own-'));
  mkdirSync(join(ownRoot, 'lib'), { recursive: true });
  mkdirSync(join(ownRoot, 'public', 'native'), { recursive: true });
  writeFileSync(
    join(ownRoot, 'lib', 'native-app.js'),
    "const OWN = new Map([['ok.mjs', ['native/ok.mjs', 'text/javascript']]]);\n",
  );
  const okFile = join(ownRoot, 'public', 'native', 'ok.mjs');
  writeFileSync(okFile, 'export const ok = 1;\n');

  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const origNative = realpathSync.native;
  const upperLeaf = p => join(dirname(p), basename(p).toUpperCase());
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  Object.defineProperty(realpathSync, 'native', {
    value(p) { return p === okFile ? upperLeaf(p) : origNative.call(this, p); },
    configurable: true,
  });
  try {
    const winRes = checkOwnFiles(ownRoot);
    assert.equal(winRes.ok, true, JSON.stringify(winRes));
  } finally {
    Object.defineProperty(realpathSync, 'native', { value: origNative, configurable: true });
    Object.defineProperty(process, 'platform', origPlatform);
  }
});

test('d64bd026 render-graph-summary formatMarkdown null-proto code, and CLI null-proto guards', async () => {
  const { pathToFileURL } = await import('node:url');
  const { formatMarkdown } = await import('../tools/native-render-graph-summary.mjs');

  // 1. formatMarkdown handles Object.create(null) in err.code, warn.code, and message without throwing.
  const summary = buildSummaryFromModule({
    validateGraphV4: () => ({
      ok: false,
      errors: [{ code: Object.create(null), message: Object.create(null) }],
      warnings: [{ code: Object.create(null), message: 'warn-msg' }],
    }),
  });
  const md = formatMarkdown(summary);
  assert.match(md, /\*\*ERROR\*\* \(`\[unserializable\]`\): \[unserializable\]/);
  assert.match(md, /\*\*WARN\*\* \(`\[unserializable\]`\): warn-msg/);

  // 2. Source guards for null-proto catch safety in native-repo-summary and flywheel-activity.
  const repoSumSrc = readFileSync(join(TOOLS_DIR, 'native-repo-summary.mjs'), 'utf8');
  assert.doesNotMatch(repoSumSrc, /err instanceof Error \? err\.message : String\(err\)/);
  assert.match(repoSumSrc, /redactSecrets\(err\?\.message \?\? err\)/);

  const actSrc = readFileSync(join(TOOLS_DIR, 'flywheel-activity.mjs'), 'utf8');
  assert.match(actSrc, /redactSecrets\(error\?\.message \?\? error\)/);
});
