import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the link script runs the step unless SWG_GL_NUMBERS says otherwise', () => {
  const lines = readFileSync(new URL('../native/app/build-app.sh', import.meta.url), 'utf8').split('\n');
  const step = lines.findIndex(l => l.startsWith('python3 -I "$M/app/number-gl-objects.py" "$WEB/SwgClient.mjs" "${SWG_GL_NUMBERS:-on}"'));
  assert.ok(step > lines.findIndex(l => l.includes('-o $WEB/SwgClient.mjs')));
  assert.ok(lines.includes('set -eo pipefail')); // so a stop of the step stops the build
});
