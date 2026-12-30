import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getParityCoverageSummary } from '../lib/parity/index.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

test('the protocol library includes the world bridge and dispatcher coverage', () => {
  const modules = readdirSync(join(REPO_ROOT, 'lib/parity')).filter(f => f.endsWith('.js'));
  assert.ok(modules.includes('world-bridge.js'));
  const cov = getParityCoverageSummary();
  assert.equal(cov.wireMessages, 250);
  assert.equal(cov.controllerCodecs, 174);
  assert.equal(cov.objectTags, 17);
  assert.equal(cov.uiMediatorModels, 30);
});

test('the Web Client guides cover the compiled game only', () => {
  for (const file of readdirSync(join(REPO_ROOT, 'docs')).filter(f => f.endsWith('.md'))) {
    const text = readFileSync(join(REPO_ROOT, 'docs', file), 'utf8');
    assert.doesNotMatch(text, /javascript[- ](?:client|gameplay)|lib\/parity\/|\/api\/parity|why-older-feature-lists-differ/i, file);
  }
  const support = readFileSync(join(REPO_ROOT, 'docs/PARITY.md'), 'utf8');
  assert.match(support, /^# Web Client support/m);
  assert.match(support, /^## In-game verification/m);
});

test('native-repo-summary documents the OWN route requirement', () => {
  const summary = readFileSync(join(REPO_ROOT, 'tools/native-repo-summary.mjs'), 'utf8');
  assert.match(summary, /--check[^\n]*OWN routes/i);

  const cliRef = readFileSync(join(REPO_ROOT, 'docs/TOOLS-CLI-REFERENCE.md'), 'utf8');
  const options = cliRef.split('### Repository links and routes')[1]?.split(/^#/m)[0];
  assert.ok(options, 'expected repository checks in the command guide');

  assert.match(options, /`npm run native:summary`[^.\n]*`--check`/);
  assert.match(options, /(?:Success|Exit code `0`) requires/i);
  assert.match(options, /working local links/);
  assert.match(options, /no symlinks/);
  assert.match(options, /valid source mirrors/);
  assert.match(options, /`OWN` routes[^\n]*valid (?:backing )?files/);
});

test('native-modules-check and native-diag entrypoints install promise rejection handlers', () => {
  const modulesSrc = readFileSync(join(REPO_ROOT, 'tools/native-modules-check.mjs'), 'utf8');
  assert.match(modulesSrc, /main\(\)\.then\([\s\S]*process\.stderr\.write\(`ERROR: \$\{redactSecrets\(/);

  const diagSrc = readFileSync(join(REPO_ROOT, 'tools/native-diag.mjs'), 'utf8');
  assert.match(diagSrc, /main\(\)\.then\([\s\S]*process\.stderr\.write\(`ERROR: \$\{redactSecrets\(/);
  assert.doesNotMatch(diagSrc, /process\.exitCode\s*=\s*await\s+main\(\)/);
});

test('package.json scripts all resolve cleanly and tools/native-diag.mjs error paths stay safe', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const diagSrc = readFileSync(join(REPO_ROOT, 'tools/native-diag.mjs'), 'utf8');
  assert.match(diagSrc, /res\.on\('error',[\s\S]*SAFE_ERROR_RE\.test\(err\.code\)/);

  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    const m = /(?:^|\s)((?:tools\/|server\.js)[^\s]+)/.exec(cmd);
    if (!m) continue;
    const rel = m[1];
    assert.ok(readFileSync(join(REPO_ROOT, rel)).length > 0, `script ${name} targets missing ${rel}`);
  }
});
