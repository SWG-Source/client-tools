import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const NATIVE_CSS = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');

function extractSupportsBlock(css, condition) {
  const escaped = condition.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startMatch = new RegExp(`@supports\\s+${escaped}\\s*\\{`).exec(css);
  assert.ok(startMatch, `missing @supports ${condition} block`);
  const bodyStart = startMatch.index + startMatch[0].length;
  let depth = 1;
  let i = bodyStart;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
    i++;
  }
  assert.equal(depth, 0, `unclosed @supports ${condition} block`);
  return css.slice(bodyStart, i - 1);
}

test('BH-04 native.css keeps a full-height size container for the game', () => {
  const stage = /#stage\s*\{([^}]*)\}/.exec(NATIVE_CSS);
  assert.ok(stage, 'missing #stage container');
  assert.match(stage[1], /\bcontainer-type:\s*size\s*;/);
  assert.match(stage[1], /\bwidth:\s*100%\s*;/);
  assert.match(stage[1], /\bheight:\s*100vh\s*;/);
  assert.match(stage[1], /\bmin-height:\s*0\s*;/);
  assert.match(stage[1], /\bposition:\s*relative\s*;/);
  assert.doesNotMatch(NATIVE_CSS, /calc\(100vh\s*-\s*2em\)|z-index|::before|::after/i);
  assert.equal(
    (NATIVE_CSS.match(/\{/g) || []).length,
    (NATIVE_CSS.match(/\}/g) || []).length,
    'native.css braces must remain balanced',
  );
});

test('BH-04 native.css keeps container-query fit-frame rule and adds @supports not fallback', () => {
  const cqwBlock = extractSupportsBlock(NATIVE_CSS, '(width: 1cqw)');
  const cqwRule = /#canvas\.fit-frame\s*\{([^}]*)\}/.exec(cqwBlock);
  assert.ok(cqwRule, 'missing #canvas.fit-frame rule inside @supports (width: 1cqw)');
  assert.match(cqwRule[1], /\bmargin:\s*auto\s*;/);
  assert.match(cqwRule[1], /\bwidth:\s*min\(100%,\s*calc\(100cqh \* var\(--frame-ratio\)\)\)\s*;/);
  assert.match(cqwRule[1], /\bheight:\s*min\(100%,\s*calc\(100cqw \/ var\(--frame-ratio\)\)\)\s*;/);

  const fallbackBlock = extractSupportsBlock(NATIVE_CSS, 'not (width: 1cqw)');
  const fallbackRule = /#canvas\.fit-frame\s*\{([^}]*)\}/.exec(fallbackBlock);
  assert.ok(fallbackRule, 'missing #canvas.fit-frame fallback rule inside @supports not (width: 1cqw)');
  assert.match(fallbackRule[1], /\bmargin:\s*auto\s*;/);
  assert.match(fallbackRule[1], /\baspect-ratio:\s*var\(--frame-ratio\)\s*;/);
  assert.match(fallbackRule[1], /\bmax-width:\s*100%\s*;/);
  assert.match(fallbackRule[1], /\bmax-height:\s*100%\s*;/);
  assert.match(fallbackRule[1], /\bwidth:\s*auto\s*;/);
  assert.match(fallbackRule[1], /\bheight:\s*auto\s*;/);
});
