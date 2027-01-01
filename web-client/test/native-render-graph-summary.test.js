import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatMarkdown,
  parseArgs,
  summarizeRenderGraph,
} from '../tools/native-render-graph-summary.mjs';

const CLI_PATH = fileURLToPath(new URL('../tools/native-render-graph-summary.mjs', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function runCli(args, cwd = REPO_ROOT) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_PATH, ...args],
      { cwd, encoding: 'utf8', timeout: 15000 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err);
        resolve({ status: err ? err.code : 0, stdout, stderr });
      },
    );
  });
}

function makeSyntheticRoot(t, moduleSource) {
  const root = mkdtempSync(join(tmpdir(), 'swg-rg-summary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'public', 'native'), { recursive: true });
  writeFileSync(join(root, 'public', 'native', 'render-graph-v4.mjs'), moduleSource);
  return root;
}

test('parseArgs handles valid flags and fails fast on unknown or invalid arguments', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.json, false);
  assert.equal(defaults.check, false);
  assert.equal(defaults.help, false);
  assert.equal(defaults.preset, null);

  const parsed = parseArgs(['--json', '--check', '--preset', '4K', '--root', '/tmp/example']);
  assert.equal(parsed.json, true);
  assert.equal(parsed.check, true);
  assert.equal(parsed.preset, '4k');
  assert.equal(parsed.root, '/tmp/example');

  assert.equal(parseArgs(['--preset=1440p']).preset, '1440p');
  assert.equal(parseArgs(['--preset=1080P']).preset, '1080p');
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--help']).help, true);

  assert.throws(() => parseArgs(['--unknown-flag']), /Unknown option/);
  assert.throws(() => parseArgs(['-z']), /Unknown option/);
  assert.throws(() => parseArgs(['--preset']), /Missing value/);
  assert.throws(() => parseArgs(['--preset', '--json']), /Missing value/);
  assert.throws(() => parseArgs(['--preset', '720p']), /Invalid --preset/);
  assert.throws(() => parseArgs(['--root']), /Missing value/);
  assert.throws(() => parseArgs(['--root', '--check']), /Missing value/);
  assert.throws(() => parseArgs(['positional']), /Unexpected argument/);
});

test('CLI --help and -h exit 0 and document all flags', async () => {
  for (const flag of ['-h', '--help']) {
    const res = await runCli([flag]);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /--json/);
    assert.match(res.stdout, /--preset/);
    assert.match(res.stdout, /--check/);
    assert.match(res.stdout, /-h, --help/);
    assert.equal(res.stderr, '');
  }
});

test('CLI exits 2 on unknown flag or invalid --preset', async () => {
  const unknown = await runCli(['--bogus']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown option/);

  const badPreset = await runCli(['--preset', '8k']);
  assert.equal(badPreset.status, 2);
  assert.match(badPreset.stderr, /Invalid --preset/);
});

test('CLI --check --json reports full render-graph-v4 summary accurately', async () => {
  const res = await runCli(['--check', '--json']);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const summary = JSON.parse(res.stdout);

  assert.equal(summary.schemaVersion, '4.0.0');
  assert.equal(summary.worker, 'E5-91');
  assert.equal(summary.preset, null);
  assert.equal(summary.checkMode, true);
  assert.equal(summary.checkPassed, true);
  assert.equal(summary.validation.ok, true);
  assert.equal(summary.validation.errorCount, 0);
  assert.equal(summary.validation.warningCount, 0);
  assert.equal(summary.validation.topologicalOrder.length, 23);

  const raw = readFileSync(join(REPO_ROOT, 'public', 'native', 'render-graph-v4.mjs'));
  assert.equal(summary.moduleBytes, raw.byteLength);
  assert.equal(summary.moduleSha256, sha256(raw));
  assert.equal(summary.exportCount, 28);

  assert.equal(summary.totals.completedModules, 20);
  assert.equal(summary.totals.reservedModules, 0);
  assert.equal(summary.totals.passes, 23);
  assert.equal(summary.totals.textureUnits, 16);
  assert.equal(summary.totals.uboSlotLimit, 24);
  assert.equal(summary.totals.uboSlotsUsed, 24);
  assert.equal(summary.totals.activeUboBlocks, 36);
  assert.equal(summary.totals.reservedUboBlocks, 0);
  assert.equal(summary.totals.activeUboBytes, 8016);

  assert.equal(summary.passes.length, 23);
  assert.equal(summary.textureUnits.length, 16);
  assert.equal(summary.uboSlots.slots.length, 24);
  assert.deepEqual(summary.uboSlots.dedicatedV4, [19]);
  assert.deepEqual(summary.uboSlots.stageDisjoint, [20, 21, 22, 23]);
  assert.deepEqual(summary.uboSlots.reserved, []);

  assert.equal(summary.vram.presetCount, 3);
  assert.deepEqual(
    summary.vram.tiers.map((t) => [t.preset, t.targetCount, t.totalFullV4Mib]),
    [
      ['1080p', 32, 299.4],
      ['1440p', 32, 448.06],
      ['4k', 32, 872.8],
    ],
  );
});

test('CLI --preset filters VRAM output for 1080p, 1440p, and 4k', async () => {
  const expected = {
    '1080p': [1920, 1080, 299.4],
    '1440p': [2560, 1440, 448.06],
    '4k': [3840, 2160, 872.8],
  };
  for (const [preset, [w, h, fullMib]] of Object.entries(expected)) {
    const jsonRes = await runCli(['--check', '--json', '--preset', preset]);
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const data = JSON.parse(jsonRes.stdout);
    assert.equal(data.preset, preset);
    assert.equal(data.vram.selectedPreset, preset);
    assert.equal(data.vram.tiers.length, 1);
    assert.equal(data.vram.tiers[0].preset, preset);
    assert.equal(data.vram.tiers[0].width, w);
    assert.equal(data.vram.tiers[0].height, h);
    assert.equal(data.vram.tiers[0].totalFullV4Mib, fullMib);
    assert.equal(data.vram.tiers[0].targets.length, 32);

    const mdRes = await runCli(['--preset', preset]);
    assert.equal(mdRes.status, 0, mdRes.stderr);
    assert.match(mdRes.stdout, new RegExp(`### VRAM Tier Breakdown \\(\`${preset}\`\\)`));
    assert.match(mdRes.stdout, new RegExp(`### Render Targets \\(\`${preset}\` — 32 targets\\)`));
    assert.match(mdRes.stdout, new RegExp(`\\| \`${preset}\` \\| ${w}x${h} \\|`));
  }
});

test('Markdown and JSON outputs are byte-for-byte deterministic across runs', async () => {
  const md1 = await runCli([]);
  const md2 = await runCli([]);
  assert.equal(md1.status, 0);
  assert.equal(md2.status, 0);
  assert.equal(md1.stdout, md2.stdout);
  assert.match(md1.stdout, /# Render Graph v4 Summary/);
  assert.match(md1.stdout, /## Passes \(23 total/);
  assert.match(md1.stdout, /## Texture Units \(16/);
  assert.match(md1.stdout, /## UBO Slots \(24\/24 used/);
  assert.match(md1.stdout, /## VRAM Budgets \(3 presets\)/);
  assert.match(md1.stdout, /validateGraphV4\(\):\*\* `PASS`/);

  const json1 = await runCli(['--json', '--preset', '4k']);
  const json2 = await runCli(['--json', '--preset', '4k']);
  assert.equal(json1.status, 0);
  assert.equal(json2.status, 0);
  assert.equal(json1.stdout, json2.stdout);
});

test('--check fails (exit 1) when validateGraphV4() reports warnings or errors', async (t) => {
  const warnRoot = makeSyntheticRoot(
    t,
    `
      export const RENDER_GRAPH_V4_SCHEMA_VERSION = '4.0.0-test';
      export const MAX_UBO_BINDINGS = 24;
      export const TEXTURE_UNITS_V4 = [];
      export const UBO_BINDINGS_V4 = [];
      export const RENDER_GRAPH_V4_PASSES = [];
      export const VRAM_BUDGETS_V4 = {};
      export function validateGraphV4() {
        return {
          ok: true,
          errors: [],
          warnings: [{ code: 'resource-alias', message: 'unit 0 alias' }],
          topologicalOrder: [],
          stats: { passCount: 0 },
        };
      }
    `,
  );

  const warnCheck = await runCli(['--check', '--json', '--root', warnRoot]);
  assert.equal(warnCheck.status, 1);
  const warnData = JSON.parse(warnCheck.stdout);
  assert.equal(warnData.validation.ok, true);
  assert.equal(warnData.validation.warningCount, 1);
  assert.equal(warnData.checkPassed, false);

  // Without --check, summary still succeeds while clearly reporting the warning.
  const warnSummary = await runCli(['--root', warnRoot]);
  assert.equal(warnSummary.status, 0);
  assert.match(warnSummary.stdout, /## Validation Issues/);
  assert.match(warnSummary.stdout, /resource-alias/);

  const errRoot = makeSyntheticRoot(
    t,
    `
      export const RENDER_GRAPH_V4_SCHEMA_VERSION = '4.0.0-bad';
      export const MAX_UBO_BINDINGS = 24;
      export const TEXTURE_UNITS_V4 = [];
      export const UBO_BINDINGS_V4 = [];
      export const RENDER_GRAPH_V4_PASSES = [];
      export const VRAM_BUDGETS_V4 = {};
      export function validateGraphV4() {
        return {
          ok: false,
          errors: [{ code: 'cycle-detected', message: 'DAG cycle' }],
          warnings: [],
          topologicalOrder: [],
          stats: { passCount: 0 },
        };
      }
    `,
  );

  const errCheck = await runCli(['--check', '--json', '--root', errRoot]);
  assert.equal(errCheck.status, 1);
  const errData = JSON.parse(errCheck.stdout);
  assert.equal(errData.validation.ok, false);
  assert.equal(errData.validation.errorCount, 1);
  assert.equal(errData.checkPassed, false);

  const errObj = await summarizeRenderGraph({ root: errRoot, check: true });
  const md = formatMarkdown(errObj);
  assert.match(md, /Check Gate:\*\* `FAIL`/);
  assert.match(md, /cycle-detected/);
});

test('missing render-graph-v4.mjs exits 1 cleanly in text and JSON modes', async (t) => {
  const emptyRoot = mkdtempSync(join(tmpdir(), 'swg-rg-summary-empty-'));
  t.after(() => rmSync(emptyRoot, { recursive: true, force: true }));

  const textRes = await runCli(['--root', emptyRoot]);
  assert.equal(textRes.status, 1);
  assert.match(textRes.stderr, /Missing public\/native\/render-graph-v4\.mjs/);

  const jsonRes = await runCli(['--json', '--root', emptyRoot]);
  assert.equal(jsonRes.status, 1);
  const data = JSON.parse(jsonRes.stdout);
  assert.equal(data.ok, false);
  assert.equal(data.checkPassed, false);
  assert.match(data.error, /Missing public\/native\/render-graph-v4\.mjs/);
});
