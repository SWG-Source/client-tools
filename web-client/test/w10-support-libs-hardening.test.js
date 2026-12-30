import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sameRealPath } from '../lib/native-cfg-includes.js';

test('W10 sameRealPath checks path identity and invalid input', () => {
  const realFile = fileURLToPath(import.meta.url);

  // Non-strings, empty strings, and NUL bytes always fail closed.
  for (const [a, b] of [[null, realFile], [realFile, undefined], ['', ''], ['a\0b', 'a\0b']]) {
    assert.equal(sameRealPath(a, b), false);
  }
  assert.equal(sameRealPath(realFile, realFile), true);
  if (process.platform !== 'win32') {
    assert.equal(sameRealPath(realFile, realFile.replace(/\.js$/, '.JS')), false);
  }
});
