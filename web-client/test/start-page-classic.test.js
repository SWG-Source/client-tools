// The start page keeps its original design: no controls for another version of the artwork.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the start page, its style and its script hold one game folder selector', () => {
  const removed = /visual-edition|edition-note|edition-options|preview-quality|quality-help|id="(?:rori|survey|fixtures)"|\$\('(?:rori|survey|fixtures)'\)/;
  for (const file of ['public/index.html', 'public/style.css', 'public/client.js']) assert.doesNotMatch(read(file), removed, file);
});

test('the start page keeps its background picture', () => {
  assert.match(read('public/index.html'), /<img id="tatooine-still" src="\/spaceport\.png"/);
  const css = read('public/style.css');
  assert.match(css, /#tatooine > \*[^{}]*\{[^}]*object-fit: cover;[^}]*object-position: 65% 40%/);
});
