// Verify #files dialog and .swg-user-files* CSS rules in public/native/native.css
// match #graphics dark theme without adding any overlay over #canvas or forbidden tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('FILES-07/19 CSS: #files dialog and .swg-user-files* are styled safely with zero overlays or forbidden tokens', () => {
  const css = readFileSync('public/native/native.css', 'utf8');
  assert.match(css, /#stage\s*\{\s*container-type:\s*size;\s*position:\s*relative;\s*width:\s*100%;\s*height:\s*100vh;\s*min-height:\s*0;\s*\}/);
  for (const sel of ['#files', '#files::backdrop', '#profile-import-input', '.swg-user-files', '.swg-user-files-list', '.swg-user-files-preview-content']) {
    assert.ok(css.includes(sel), `missing selector ${sel}`);
  }
  // #files rule must never set an unconditional display property (closed <dialog> stays hidden).
  const filesRules = [...css.matchAll(/(?:^|\n)[^{]*#files\b[^{]*\{([^}]*)\}/g)]
    .filter(m => !m[0].includes('#files button') && !m[0].includes('#files > button') && !m[0].includes('#files label'));
  assert.ok(filesRules.length >= 1, 'expected #files rule');
  for (const m of filesRules) {
    assert.doesNotMatch(m[1], /\bdisplay\s*:/i, `unconditional display on #files rule: ${m[0]}`);
  }
  assert.doesNotMatch(css, /calc\(100vh - 2em\)|z-index|::before|::after|url\(|@import|https?:\/\//i);
});
