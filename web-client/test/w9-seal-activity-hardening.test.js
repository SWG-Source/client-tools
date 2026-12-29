import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { activityGraphic } from '../tools/activity-graphic.mjs';
import { measure, summarize } from '../tools/flywheel-activity.mjs';


function makeTempDir(t, prefix = 'w9-seal-act-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseRow(overrides = {}) {
  return {
    commits: 1,
    added: 4,
    removed: 2,
    binaryFiles: 0,
    bulkCommits: 0,
    bulkLines: 0,
    testLines: 2,
    docLines: 1,
    otherLines: 3,
    time: 1_700_000_000,
    ...overrides,
  };
}

function baseReport(overrides = {}) {
  const bin = {
    commits: 2,
    added: 12,
    removed: 4,
    binaryFiles: 0,
    bulkCommits: 1,
    bulkLines: 10,
    testLines: 2,
    docLines: 1,
    otherLines: 3,
  };
  return {
    base: '0'.repeat(40),
    tip: 'f'.repeat(40),
    first: 1_700_000_000,
    last: 1_700_000_900,
    start: 1_699_999_200,
    binSeconds: 900,
    authorRate: 8,
    totals: { ...bin },
    bins: [{ ...bin }],
    ...overrides,
  };
}

test('W9-3: flywheel-activity enforces per-row reconciliation and safe-integer overflow in add()', () => {
  // Valid single row succeeds.
  const ok = summarize([baseRow()]);
  assert.equal(ok.totals.added + ok.totals.removed, 6);

  // Per-row breakdown mismatch.
  assert.throws(() => summarize([baseRow({ otherLines: 2 })]), /Invalid activity row/);
  // Per-row bulkCommits > commits.
  assert.throws(() => summarize([baseRow({ bulkCommits: 2 })]), /Invalid activity row/);
  // Per-row bulkLines > added + removed.
  assert.throws(() => summarize([baseRow({ bulkCommits: 1, bulkLines: 7, otherLines: 0 })]), /Invalid activity row/);

  // Safe-integer overflow across two individually valid rows in the same bin.
  const bigRow = {
    commits: 1,
    added: Number.MAX_SAFE_INTEGER,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 1,
    bulkLines: Number.MAX_SAFE_INTEGER,
    testLines: 0,
    docLines: 0,
    otherLines: 0,
    time: 1_700_000_000,
  };
  assert.throws(() => summarize([bigRow, { ...bigRow }]), /Line counts did not reconcile/);

  // Safe-integer overflow across two separate bins during totals reduction.
  assert.throws(
    () => summarize([bigRow, { ...bigRow, time: 1_700_003_600 }]),
    /Line counts did not reconcile/,
  );
});

test('W9-3: flywheel-activity measure() isolates GIT_CONFIG_GLOBAL and strips GIT_TRACE* env vars', t => {
  const cwd = makeTempDir(t, 'w9-act-git-');
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  };
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=W9 Test',
    '-c', 'user.email=w9@example.invalid',
    ...args,
  ], { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'base', '--date=2026-12-20T00:00:00Z');
  const from = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'a.js'), 'export const x = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'change', '--date=2026-12-20T01:00:00Z');

  const traceFile = join(cwd, 'git-trace.log');
  const trace2File = join(cwd, 'git-trace2.log');
  const badGlobalCfg = join(cwd, 'bad.gitconfig');
  writeFileSync(badGlobalCfg, '[core]\n  broken = \n[invalid syntax\n');

  const saved = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in saved)) delete process.env[k];
    }
    Object.assign(process.env, saved);
  });

  process.env.GIT_CONFIG_GLOBAL = badGlobalCfg;
  process.env.GIT_TRACE = traceFile;
  process.env.GIT_TRACE2 = trace2File;
  process.env.GIT_TRACE_PACKET = traceFile;
  process.env.GIT_TRACE_SETUP = '1';

  const report = measure({ from, cwd });
  assert.equal(report.totals.commits, 1);
  assert.equal(report.totals.added, 1);
  assert.equal(existsSync(traceFile), false, 'GIT_TRACE must be stripped');
  assert.equal(existsSync(trace2File), false, 'GIT_TRACE2 must be stripped');
});

test('W9-4: activityGraphic snapshots base/tip once and rejects bulkCommits === 0 with bulkLines > 0', () => {
  const valid = baseReport();

  // Getter bypass check: base and tip must each be read exactly once.
  let baseReads = 0;
  let tipReads = 0;
  const getterReport = { ...valid };
  Object.defineProperty(getterReport, 'base', {
    enumerable: true,
    get() {
      baseReads++;
      return baseReads === 1 ? 'a'.repeat(40) : '<script>badBase</script>';
    },
  });
  Object.defineProperty(getterReport, 'tip', {
    enumerable: true,
    get() {
      tipReads++;
      return tipReads === 1 ? 'b'.repeat(40) : '<script>badTip</script>';
    },
  });
  const svg = activityGraphic(getterReport);
  assert.equal(baseReads, 1, 'base getter must only be read once');
  assert.equal(tipReads, 1, 'tip getter must only be read once');
  assert.match(svg, /aaaaaaa\.\.bbbbbbb/);
  assert.equal(svg.includes('badBase'), false);
  assert.equal(svg.includes('badTip'), false);

  // bulkCommits === 0 && bulkLines > 0 rejected in totals and bins.
  const badTotals = {
    commits: 2,
    added: 10,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 0,
    bulkLines: 5,
    testLines: 2,
    docLines: 1,
    otherLines: 2,
  };
  assert.throws(
    () => activityGraphic({ ...valid, totals: badTotals, bins: [{ ...badTotals }] }),
    /^Error: Invalid activity totals\.$/,
  );

  // Valid totals with a bad bin that has bulkCommits: 0, bulkLines: 5 alongside another bin.
  const binBad = {
    commits: 1,
    added: 5,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 0,
    bulkLines: 5,
    testLines: 0,
    docLines: 0,
    otherLines: 0,
  };
  const binOther = {
    commits: 1,
    added: 5,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 1,
    bulkLines: 0,
    testLines: 2,
    docLines: 1,
    otherLines: 2,
  };
  const matchingTotals = {
    commits: 2,
    added: 10,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 1,
    bulkLines: 5,
    testLines: 2,
    docLines: 1,
    otherLines: 2,
  };
  assert.throws(
    () => activityGraphic({ ...valid, totals: matchingTotals, bins: [binBad, binOther] }),
    /^Error: Invalid activity bins\.$/,
  );
});
