import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseArgs,
  parseOwnRoutes,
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

test('summarizeRepo reports valid counts and invariants on repository root', () => {
  const summary = summarizeRepo(ROOT);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.repository, 'SWG-Source/client-tools');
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
  assert.match(md1.stdout, /# SWG-Source\/client-tools Repository Summary/);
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

test('parseArgs and parseOwnRoutes handle edge cases', () => {
  const args = parseArgs(['--json', '--check', '--root=/tmp/example']);
  assert.equal(args.json, true);
  assert.equal(args.check, true);
  assert.equal(args.help, false);
  assert.equal(args.root, resolve('/tmp/example'));

  const parsedEmpty = parseOwnRoutes('export const x = 1;');
  assert.equal(parsedEmpty.found, false);
  assert.deepEqual(parsedEmpty.entries, []);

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
