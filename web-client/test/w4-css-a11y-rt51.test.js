import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const READ = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[1];
}

test('panels.css makes #placement clickable/scrollable, scales #place-map to viewport, and keeps #interaction-fields input focus-visible outline', () => {
  const css = READ('public/panels.css');

  const placement = ruleBody(css, '#placement');
  assert.match(placement, /\bpointer-events:\s*auto\s*;/);
  assert.match(placement, /\bmax-height:\s*96vh\s*;/);
  assert.match(placement, /\bmax-height:\s*96dvh\s*;/);
  assert.match(placement, /\boverflow:\s*auto\s*;/);

  const placeMap = ruleBody(css, '#place-map');
  assert.match(placeMap, /\bwidth:\s*min\(720px,\s*92vw,\s*calc\(96dvh - 180px\)\)\s*;/);
  assert.match(placeMap, /\bmax-height:\s*calc\(96dvh - 180px\)\s*;/);
  assert.match(placeMap, /\bflex:\s*0 1 auto\s*;/);

  const inputFocus = ruleBody(css, '#interaction-fields input:focus-visible');
  assert.match(inputFocus, /\boutline:\s*2px solid var\(--gold\)/);
  assert.match(inputFocus, /\boutline-offset:\s*-2px/);

  assert.match(
    css,
    /@media\s*\(forced-colors:\s*active\)\s*\{[^}]*#interaction-fields input:focus-visible\s*\{[^}]*outline-color:\s*Highlight/,
  );
});

test('style.css stops spinner animation under prefers-reduced-motion', () => {
  const css = READ('public/style.css');
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?#client-files\[aria-busy="true"\]\s+\.folder-heading::before\s*\{\s*animation:\s*none\s*;?\s*\}/,
  );
});

test('world.css layers #parity-root below #radial, offsets below telemetry, fixes parity/comms focus-visible and checkbox/radio sizing', () => {
  const css = READ('public/world.css');

  const parityRoot = ruleBody(css, '#parity-root');
  assert.match(parityRoot, /\bz-index:\s*4\s*;/);
  assert.match(parityRoot, /\btop:\s*calc\(var\(--edge\)\s*\+\s*100px\)\s*;/);

  const parityBtnFocus = ruleBody(css, '.parity-shell button:focus-visible');
  assert.match(parityBtnFocus, /\boutline-offset:\s*-3px/);

  const parityChecks = ruleBody(css, '.parity-shell input:is([type="checkbox"], [type="radio"])');
  assert.match(parityChecks, /\bwidth:\s*auto\s*;/);
  assert.match(parityChecks, /\bheight:\s*auto\s*;/);

  const parityFieldFocus = ruleBody(css, '.parity-shell :is(input, select, textarea):focus-visible');
  assert.match(parityFieldFocus, /\boutline:\s*2px solid var\(--gold\)/);
  assert.match(parityFieldFocus, /\boutline-offset:\s*2px/);
  assert.match(parityFieldFocus, /\bborder-color:\s*var\(--gold\)/);

  const commsFocus = ruleBody(css, '.comms input:focus-visible, .comms textarea:focus-visible');
  assert.match(commsFocus, /\boutline:\s*2px solid var\(--gold\)/);
  assert.match(commsFocus, /\boutline-offset:\s*-2px/);

  assert.match(
    css,
    /@media\s*\(forced-colors:\s*active\)\s*\{[^}]*\.comms input:focus-visible,\s*\.comms textarea:focus-visible\s*\{[^}]*outline-color:\s*Highlight/,
  );
});

test('interactions.css restores focus-visible outline and forced-colors Highlight fallback for active radial buttons', () => {
  const css = READ('public/interactions.css');

  const radialZ = ruleBody(css, '#radial');
  assert.match(radialZ, /\bz-index:\s*5\s*;/);

  const radialFocus = ruleBody(css, '#radial-items button[aria-disabled=false]:focus-visible');
  assert.match(radialFocus, /\boutline:\s*2px solid var\(--gold\)/);
  assert.match(radialFocus, /\boutline-offset:\s*-2px/);

  assert.match(
    css,
    /@media\s*\(forced-colors:\s*active\)\s*\{[^}]*#radial-items button\[aria-disabled=false\]:focus-visible\s*\{[^}]*outline-color:\s*Highlight/,
  );
});

test('native/index.html labels #canvas without breaking native.css flex layout contract', () => {
  const html = READ('public/native/index.html');
  const css = READ('public/native/native.css');

  assert.match(html, /<canvas\s+id="canvas"[^>]*\baria-label="SWG native game view"/);
  // native.css keeps body as a column flex container with #stage at 100vh and #status flex:none;
  // wrapping in a block <main> without editing native.css would clip #status offscreen.
  assert.doesNotMatch(html, /<main\b/i);
  assert.match(css, /#stage\s*\{[^}]*\bheight:\s*100vh;/);
});

test('edited CSS stylesheets keep balanced braces', () => {
  for (const rel of ['public/panels.css', 'public/style.css', 'public/world.css', 'public/interactions.css']) {
    const css = READ(rel);
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, `${rel} unbalanced braces`);
  }
});
