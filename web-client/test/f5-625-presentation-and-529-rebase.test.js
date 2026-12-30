import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUniqueJson } from '../lib/unique-json.js';

test('F5-625: parseUniqueJson finds a repeated key, also an escaped one', () => {
  // parseUniqueJson iterative duplicate detection
  assert.deepEqual(parseUniqueJson('{"a":1,"b":{"a":2}}'), { a: 1, b: { a: 2 } });
  assert.throws(() => parseUniqueJson('{"a":1,"\\u0061":2}'), /Invalid JSON/);
});
