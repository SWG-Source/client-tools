import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the Web Client commands build and serve the same native-app directory', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(scripts['build:web'], 'node native/build-web.mjs');
  assert.equal(scripts.web, 'node server.js --native-app native-app');
  assert.equal(scripts['web:multi'], 'node server.js --shared-gpu --native-app native-app-multi');
  assert.equal(scripts.start, 'node server.js');
  const setup = readFileSync('native/README.md', 'utf8');
  assert.match(setup, /^npm run build:web -- --check$/m);
  assert.match(setup, /^npm run build:web$/m);
  assert.match(setup, /^npm run web$/m);
});
