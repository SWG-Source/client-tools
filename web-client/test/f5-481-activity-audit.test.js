import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { activityGraphic } from '../tools/activity-graphic.mjs';
import { measure, parseChanges, summarize } from '../tools/flywheel-activity.mjs';

const head = (t, h = 'a'.repeat(40)) => '\x00' + h + '\x00' + t + '\x00';
const cliPath = fileURLToPath(new URL('../tools/flywheel-activity.mjs', import.meta.url));

function makeReport(data = head(1797810218) + '\n10\t2\tsrc/app.js\x00') {
  return { base: '0'.repeat(40), tip: '1'.repeat(40), ...summarize(parseChanges(data)) };
}

test('activityGraphic escapes XML safely without double-escaping and rejects unsafe commit IDs', () => {
  const report = makeReport();
  const svg = activityGraphic(report);
  assert.ok(svg.includes('>Code &amp; other</text>'));
  assert.equal(svg.includes('&amp;amp;'), false);
  for (const bad of ['<script', '"><x>&y', 'abc123', 'g'.repeat(40), '', null, 1234567, 'a'.repeat(41)]) {
    assert.throws(() => activityGraphic({ ...report, base: bad }), /Invalid commit ID/);
    assert.throws(() => activityGraphic({ ...report, tip: bad }), /Invalid commit ID/);
  }
});

test('activityGraphic rejects empty bins, oversized bin DoS, invalid times, NaN/Infinity and bad totals', () => {
  const report = makeReport();
  assert.throws(() => activityGraphic(null), /Invalid activity report/);
  assert.throws(() => activityGraphic({ ...report, bins: [] }), /Invalid activity bins/);
  const bigBins = Array.from({ length: 367 }, () => ({ ...report.bins[0] }));
  assert.throws(() => activityGraphic({ ...report, bins: bigBins }), /Invalid activity bins/);
  assert.throws(() => activityGraphic({ ...report, binSeconds: 0 }), /Invalid activity time range/);
  assert.throws(() => activityGraphic({ ...report, binSeconds: -60 }), /Invalid activity time range/);
  assert.throws(() => activityGraphic({ ...report, first: 200, last: 100 }), /Invalid activity time range/);
  assert.throws(() => activityGraphic({ ...report, first: 9e12, last: 9e12 }), /Invalid activity time range/);
  assert.throws(() => activityGraphic({ ...report, authorRate: NaN }), /Invalid author rate/);
  assert.throws(() => activityGraphic({ ...report, authorRate: Infinity }), /Invalid author rate/);
  assert.throws(() => activityGraphic({ ...report, authorRate: undefined }), /Invalid author rate/);
  assert.throws(() => activityGraphic({ ...report, authorRate: -1 }), /Invalid author rate/);
  assert.throws(() => activityGraphic({
    ...report,
    totals: { ...report.totals, bulkLines: report.totals.added + report.totals.removed + 1 },
  }), /Invalid activity totals/);
  assert.throws(() => activityGraphic({
    ...report,
    totals: { ...report.totals, bulkCommits: report.totals.commits + 1 },
  }), /Invalid activity totals/);
  assert.throws(() => activityGraphic({
    ...report,
    totals: { ...report.totals, testLines: Number.MAX_SAFE_INTEGER, docLines: Number.MAX_SAFE_INTEGER },
  }), /Invalid activity totals/);
});

test('parseChanges rejects non-strings and per-commit safe-integer overflows', () => {
  for (const bad of [null, undefined, 0, false, {}]) {
    assert.throws(() => parseChanges(bad), /Incomplete Git statistics/);
  }
  const big = String(Number.MAX_SAFE_INTEGER);
  assert.throws(() => parseChanges(head(100) + `\n${big}\t0\ta\x00${big}\t0\tb\x00`), /Invalid line count/);
  const half = String(Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1);
  assert.throws(() => parseChanges(head(100) + `\n${half}\t${half}\ta\x00`), /Invalid line count/);
  assert.throws(() => parseChanges(head(100) + `\n${half}\t0\ta\x000\t${half}\tb\x00`), /Invalid line count/);
  assert.throws(() => parseChanges(head(100) + '\n1\t0\t\x00'), /Invalid file statistics/);
  assert.throws(() => parseChanges(head(100) + '\x00'), /Invalid commit header/);
  assert.deepEqual(parseChanges(''), []);
});

test('parseChanges and summarize resist prototype pollution keys', () => {
  const rows = parseChanges(head(100) + '\n1\t0\t__proto__\x002\t0\tconstructor\x003\t0\tprototype\x00');
  const summary = summarize(rows);
  assert.equal(({}).polluted, undefined);
  assert.equal(summary.totals.otherLines, 6);
  assert.deepEqual(Object.keys(summary.totals), [
    'commits', 'added', 'removed', 'binaryFiles', 'bulkCommits',
    'bulkLines', 'testLines', 'docLines', 'otherLines',
  ]);
});

test('summarize rejects non-arrays, NaN/Infinity timestamps, negative counts and duration overflow', () => {
  const baseRow = {
    commits: 1, added: 0, removed: 0, binaryFiles: 0, bulkCommits: 0,
    bulkLines: 0, testLines: 0, docLines: 0, otherLines: 0, time: 100,
  };
  assert.throws(() => summarize(null), /Invalid activity rows/);
  assert.throws(() => summarize([]), /no non-merge commits/);
  for (const time of [NaN, Infinity, -Infinity, 1.5, '100']) {
    assert.throws(() => summarize([{ ...baseRow, time }]), /Invalid activity row/);
  }
  assert.throws(() => summarize([{ ...baseRow, added: -1 }]), /Invalid activity row/);
  assert.throws(() => summarize([{ ...baseRow, commits: NaN }]), /Invalid activity row/);
  assert.throws(() => summarize([
    { ...baseRow, time: -100 },
    { ...baseRow, time: Number.MAX_SAFE_INTEGER },
  ]), /Invalid activity time range/);
});

test('measure sanitizes hostile git env vars, rejects non-string refs, and leaks no paths or emails', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'f5-481-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Secret Audit Name',
    '-c', 'user.email=secret-audit@example.invalid',
    ...args,
  ], { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'secret base subject', '--date=2026-12-20T00:00:00Z');
  const from = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-q', '-m', 'empty secret commit', '--date=2026-12-20T01:00:00Z');
  writeFileSync(join(cwd, 'private<script>&file.txt'), 'a\nb\n');
  git('add', '.');
  git('commit', '-q', '-m', 'secret path commit', '--date=2026-12-20T02:00:00Z');
  git('commit', '--allow-empty', '-q', '-m', 'second empty commit', '--date=2026-12-20T03:00:00Z');
  const filesBefore = readdirSync(cwd).sort();

  const saved = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in saved)) delete process.env[k];
    }
    Object.assign(process.env, saved);
  });

  process.env.GIT_CONFIG_PARAMETERS = "'i18n.logOutputEncoding=utf-16'";
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'i18n.logOutputEncoding';
  process.env.GIT_CONFIG_VALUE_0 = 'utf-16';
  process.env.GIT_SHALLOW_FILE = join(cwd, 'missing-shallow');
  process.env.GIT_PAGER = 'sh -c "exit 99"';
  process.env.GIT_EXEC_PATH = cwd;

  const report = measure({ from, cwd });
  const svg = activityGraphic(report);
  const serialized = JSON.stringify(report) + svg;
  assert.equal(report.totals.commits, 3);
  assert.equal(report.totals.added, 2);
  assert.doesNotMatch(serialized, /Secret Audit Name|secret-audit|example\.invalid|secret path commit|private<script>|f5-481-test-|\/tmp\//);
  assert.doesNotMatch(svg, /<script|href=|xlink:href|NaN|Infinity|undefined|foreignObject/i);
  assert.deepEqual(readdirSync(cwd).sort(), filesBefore);

  assert.throws(() => measure({ from: 1234567, cwd }), /commit ID/);
  assert.throws(() => measure({ from: '--all', cwd }), /commit ID/);
  assert.throws(() => measure({ from, to: from, cwd }), /no non-merge commits/);
});

test('CLI rejects invalid flags cleanly without leaking host details', () => {
  for (const args of [['--unknown'], ['positional'], ['--from'], ['--from='], ['--from=HEAD~1'], ['--to=main'], ['--svg=yes']]) {
    const r = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^Activity report failed\. /);
    assert.doesNotMatch(r.stderr, /\/tmp\/|\/home\//);
  }
});
