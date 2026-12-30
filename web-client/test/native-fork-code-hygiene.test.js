import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as flywheelRemotes from '../tools/flywheel-remotes.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const SCAN_DIRS = ['public/native', 'lib', 'tools'];

const HOST_PATH_RULES = [
  { name: 'host_path_home', re: /\/home\// },
  { name: 'host_path_mnt', re: /\/mnt\// },
  { name: 'host_path_tmp', re: /\/tmp\// },
  { name: 'host_path_users', re: /\/Users\// },
];

// Word-bounded prefixes so substrings inside prose/identifiers (e.g. `mask->blur`)
// are not falsely flagged while real token prefixes are always caught.
const CREDENTIAL_RULES = [
  { name: 'credential_ghp', re: /\bghp_/ },
  { name: 'credential_github_pat', re: /\bgithub_pat_/ },
  { name: 'credential_sk', re: /\bsk-/ },
  { name: 'credential_akia', re: /\bAKIA/ },
];

const EXPECTED_REMOTES_EXPORTS = ['runGateRemotes'];
const REMOTES_IMPORT_RE = /import\s*\{([^}]+)\}\s*from\s*['"]\.\/flywheel-remotes\.mjs['"]/g;

function listFilesRecursive(rootDir, relDir) {
  const absDir = join(rootDir, relDir);
  assert.ok(existsSync(absDir), `Missing scan directory: ${absDir}`);
  const out = [];
  const walk = (dir, relPrefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const entryRel = `${relPrefix}/${entry.name}`;
      const entryAbs = join(dir, entry.name);
      if (entry.isDirectory()) walk(entryAbs, entryRel);
      else if (entry.isFile()) out.push(entryRel);
    }
  };
  walk(absDir, relDir);
  assert.ok(out.length > 0, `Expected at least one file under ${relDir}`);
  return out;
}

function scanRules(rootDir, rules) {
  const files = SCAN_DIRS.flatMap((dir) => listFilesRecursive(rootDir, dir));
  const failures = [];
  for (const relPath of files) {
    let text;
    try {
      text = utf8Fatal.decode(readFileSync(join(rootDir, relPath)));
    } catch {
      failures.push(`${relPath}: invalid UTF-8`);
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      for (const rule of rules) {
        if (rule.re.test(lines[i])) {
          failures.push(`${relPath}:${i + 1}: matched ${rule.name}`);
        }
      }
    }
  }
  return { checked: files.length, failures };
}

test('public/native/, lib/, and tools/ have zero hardcoded host paths', () => {
  const res = scanRules(repoRoot, HOST_PATH_RULES);
  assert.ok(res.checked > 0, 'Expected at least one scanned file');
  assert.deepEqual(res.failures, [], `Host path leaks:\n${res.failures.join('\n')}`);
});

test('public/native/, lib/, and tools/ have zero raw credential prefixes', () => {
  const res = scanRules(repoRoot, CREDENTIAL_RULES);
  assert.ok(res.checked > 0, 'Expected at least one scanned file');
  assert.deepEqual(res.failures, [], `Credential prefix leaks:\n${res.failures.join('\n')}`);
});

test('flywheel-remotes.mjs exports and callers stay consistent', () => {
  const actualExports = Object.keys(flywheelRemotes).sort();
  assert.deepEqual(actualExports, EXPECTED_REMOTES_EXPORTS);
  assert.equal(typeof flywheelRemotes.runGateRemotes, 'function');
  assert.equal(flywheelRemotes.runGateRemotes.length, 1);

  // Verify every named import of ./flywheel-remotes.mjs in tools/*.mjs exists.
  const toolFiles = listFilesRecursive(repoRoot, 'tools').filter((f) => f.endsWith('.mjs'));
  const exportSet = new Set(actualExports);
  const importers = [];
  for (const relPath of toolFiles) {
    const src = utf8Fatal.decode(readFileSync(join(repoRoot, relPath)));
    for (const match of src.matchAll(REMOTES_IMPORT_RE)) {
      importers.push(relPath);
      const specifiers = match[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.split(/\s+as\s+/)[0].trim());
      for (const spec of specifiers) {
        assert.ok(
          exportSet.has(spec),
          `${relPath} imports missing export '${spec}' from ./flywheel-remotes.mjs`,
        );
      }
    }
  }
  assert.ok(importers.includes('tools/flywheel-doctor.mjs'), 'Expected flywheel-doctor.mjs to import flywheel-remotes.mjs');
  assert.ok(importers.includes('tools/flywheel-summary.mjs'), 'Expected flywheel-summary.mjs to import flywheel-remotes.mjs');
});
