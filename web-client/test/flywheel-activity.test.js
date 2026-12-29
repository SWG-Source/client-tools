import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { activityGraphic } from '../tools/activity-graphic.mjs';
import { measure, parseChanges, summarize } from '../tools/flywheel-activity.mjs';

const head = t => '\0' + 'a'.repeat(40) + '\0' + t + '\0';
test('author bins include quiet periods, empty commits and repeated edits', () => {
  const rows = parseChanges(head(1800) + '\n0\t8\ttest/x.js\0-\t-\tasset.bin\0' +
    head(0) + '\n8\t0\ttest/x.js\0' + head(0));
  const result = summarize(rows);
  assert.deepEqual(result.bins.map(b => b.commits), [2, 0, 1]);
  assert.equal(result.authorRate, 6);
  assert.equal(result.totals.binaryFiles, 1);
  assert.equal(result.totals.testLines, 16);
  assert.equal(summarize([rows[0]]).authorRate, null);
  assert.throws(() => summarize([]), /no non-merge/);
});

test('a bulk commit counts once without overwhelming the ordinary work totals', () => {
  const result = summarize(parseChanges(head(0) +
    '\n49999\t50000\ttest/big.js\0' + head(1) +
    '\n99000\t0\tnative/project.cpp\0' + '750\t250\ttest/tool.mjs\0' + head(2) +
    '\n2\t1\tREADME.MD\0' + '5\t5\tdocs/one\ttwo\nthree\0' + '1\t0\texample.ts\0'));
  assert.deepEqual(result.totals, { commits: 3, added: 149757, removed: 50256, binaryFiles: 0,
    bulkCommits: 1, bulkLines: 100000, testLines: 99999, docLines: 13, otherLines: 1 });
  assert.equal(result.bins.length, 1);
  assert.equal(JSON.stringify(result).includes('project.cpp'), false);
});

test('truncation, half a binary pair and invalid commit fields fail closed', () => {
  for (const data of ['partial', head(1) + '1\t2\ttest/a', head(1) + '-\t0\ta\0', head('x'), head(3) + '1\t1\t\0'])
    assert.throws(() => parseChanges(data));
  assert.throws(() => measure({ from: '--all' }), /commit ID/);
});

test('long histories stay bounded and preserve their full totals', () => {
  const result = summarize(parseChanges(head(1700000000) + head(1799999999)));
  assert.ok(result.bins.length <= 28);
  assert.equal(result.bins[0].commits, 1);
  assert.equal(result.bins.at(-1).commits, 1);
  assert.equal(result.totals.commits, 2);
});

test('local Git range excludes the base, merges, identities, filenames and pending edits', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'activity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_DATE: '2026-12-20T18:30:00-0500', GIT_COMMITTER_DATE: '2026-12-21T10:00:00-0500' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test User', '-c', 'user.email=dev@example.invalid',
    ...args], { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = () => { git('add', '.'); git('commit', '--allow-empty', '-q', '-m', 'hidden subject'); };
  writeFileSync(join(cwd, 'base'), 'baseline\n');
  commit();
  const from = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(join(cwd, 'private-path.md'), 'a\nb\n');
  commit();
  git('checkout', '-q', 'main');
  writeFileSync(join(cwd, 'sample.bin'), Buffer.from([0, 12, 7]));
  commit();
  git('merge', '-q', '--no-ff', 'feature', '-m', 'merge');
  commit();
  writeFileSync(join(cwd, 'base'), 'uncommitted work\n');
  const before = git('status', '--porcelain=v1');
  const report = measure({ from, cwd });
  assert.equal(report.first, Date.parse(env.GIT_AUTHOR_DATE) / 1000);
  assert.equal(report.totals.commits, 3);
  assert.equal(report.totals.docLines, 2);
  assert.equal(report.totals.binaryFiles, 1);
  assert.equal(report.totals.added, 2);
  assert.equal(report.totals.removed, 0);
  assert.doesNotMatch(JSON.stringify(report), /Test User|hidden subject|private-path|example.invalid/);
  assert.equal(git('status', '--porcelain=v1'), before);
  assert.throws(() => measure({ from: report.tip, to: from, cwd }), /Cannot read/);
});

test('the offline vector chart reports both peaks from the same interval scale', () => {
  const data = head(0) + '\n10\t0\tdocs/file.md\0' + head(0) + head(1800) +
    '\n32\t1234\t<script>&private\0' + head(2700) + '\n300000\t0\ttest/big.js\0';
  const report = { base: '0'.repeat(40), tip: '1'.repeat(40), ...summarize(parseChanges(data)) };
  const svg = activityGraphic(report);
  assert.match(svg, /^<svg /);
  assert.match(svg, /4 commits in 45m/);
  assert.match(svg, /1,276/);
  assert.match(svg, /300,000 in 1 bulk commit/);
  assert.match(svg, /301,276 line changes overall/);
  assert.match(svg, /1,266/);
  assert.match(svg, /0000000\.\.1111111/);
  assert.doesNotMatch(svg, /<script|private|href=|NaN|Infinity|undefined/);
  assert.equal(activityGraphic(report), svg);
});

test('the graphic handles a single, binary-only or bulk-only commit', () => {
  for (const text of ['', '-\t-\tart.png\0', '200000\t0\tbig\0']) {
    const svg = activityGraphic({ base: '0'.repeat(40), tip: '1'.repeat(40),
      ...summarize(parseChanges(head(1250) + text)) });
    assert.match(svg, /1 commit</);
    assert.doesNotMatch(svg, /elapsed hour|NaN|Infinity|undefined/);
  }
});
