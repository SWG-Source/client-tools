import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLS_DIR = join(REPO_ROOT, 'tools');

const AUDITED_TOOLS = [
  'flywheel-activity.mjs',
  'flywheel-doctor.mjs',
  'flywheel-summary.mjs',
  'native-diag.mjs',
  'native-modules-check.mjs',
  'native-render-graph-summary.mjs',
  'native-repo-summary.mjs',
];

test('F5-733 every tools/*.mjs redactSecrets definition uses linear-time anchored patterns', () => {
  const allToolFiles = readdirSync(TOOLS_DIR)
    .filter((name) => name.endsWith('.mjs'))
    .sort();
  const withRedact = allToolFiles.filter((name) =>
    /^function redactSecrets\(/m.test(readFileSync(join(TOOLS_DIR, name), 'utf8')),
  );
  assert.deepEqual(withRedact, [...AUDITED_TOOLS, 'generate-native-pins.mjs'].sort());

  for (const fileName of withRedact) {
    const src = readFileSync(join(TOOLS_DIR, fileName), 'utf8');
    // Reject the three quadratic unanchored patterns removed by F5-723 / F5-733.
    assert.equal(
      src.includes('([a-z][a-z0-9+.-]*:\\/\\/)[^/\\s\'"`<>]*@'),
      false,
      `${fileName} still contains unanchored URL credential ReDoS regex`,
    );
    assert.equal(
      src.includes('([a-z][a-z0-9+.-]*:\\/\\/[^\\s\'"`<>?#]+)[?#][^\\s\'"`<>]*'),
      false,
      `${fileName} still contains unanchored URL query/fragment ReDoS regex`,
    );
    assert.equal(
      src.includes('([^\\s@:/\'"`<>]+:[^\\s@:/\'"`<>]+@)'),
      false,
      `${fileName} still contains unanchored user:pass@ ReDoS regex`,
    );
    assert.ok(
      src.includes('(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\\/\\/[^\\s\'"`<>]*)'),
      `${fileName} missing lookbehind-anchored URL redaction regex`,
    );
    assert.ok(
      src.includes('(?<![^\\s@:/\'"`<>])[^\\s@:/\'"`<>]+:[^\\s@:/\'"`<>]+@'),
      `${fileName} missing lookbehind-anchored bare user:pass@ regex`,
    );
  }
});
