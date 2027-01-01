import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { createHapticsController } from '../public/native/haptics.mjs';

const readText = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function makePad({ playResult = () => Promise.resolve('complete'), resetResult = () => Promise.resolve('complete') } = {}) {
  const calls = [];
  return {
    calls,
    pad: {
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect(effect, params) {
          calls.push({ op: 'playEffect', effect, params });
          return playResult(effect, params);
        },
        reset() {
          calls.push({ op: 'reset' });
          return resetResult();
        },
      },
    },
  };
}

test('WASM-RT8 stock.mjs: .include trailing comments set changed=true so stripped comment is emitted', () => {
  for (const input of [
    '.include "user.cfg" // plain comment',
    '.include "user.cfg" // plain comment\n',
    '.include "login.cfg" # note',
    '.include "options.cfg" ; note',
    '.include "preload.cfg" // note\n[ClientGame]\nkeep=1\n',
  ]) {
    const out = filterStockConfig('client.cfg', input);
    assert.doesNotMatch(out, /\/\/|#|;/, `comment leaked for ${JSON.stringify(input)}`);
    assert.match(out, /^\.include "(?:user|login|options|preload)\.cfg"\n/, `include missing for ${JSON.stringify(input)}`);
  }

  // mapStockRestore round-trips the same stripping behavior.
  const raw = Buffer.from('.include "user.cfg" // trailing\n', 'latin1');
  const mapped = mapStockRestore('client.cfg', raw);
  assert.equal(Buffer.from(mapped).toString('latin1'), '.include "user.cfg"\n');

  // Plain include without comment still returns the exact original reference.
  const plain = '.include "user.cfg"\n';
  assert.equal(filterStockConfig('client.cfg', plain), plain);
});

test('WASM-RT8 stock.mjs: // comment lines containing & without = are stripped', () => {
  assert.equal(
    filterStockConfig('user.cfg', '[ClientGame]\n// alpha & beta\nkeep=1\n'),
    '[ClientGame]\nkeep=1\n',
  );
  assert.equal(
    filterStockConfig('user.cfg', '// alpha & beta\n'),
    '',
  );
  // Plain slash comment without = or & still passes through unchanged.
  const plain = '[ClientGame]\n// plain note\nlabels="a&b"\n';
  assert.equal(filterStockConfig('user.cfg', plain), plain);
});

test('WASM-RT8 stock.mjs: dot-prefixed quoted forbidden keys are blocked via altKey while preserving overridden(section, matchKey) contract', () => {
  const seen = [];
  const overridden = (section, key) => {
    seen.push([section, key]);
    return false;
  };
  const out = filterStockConfig(
    'user.cfg',
    '[SharedFile]\n".\u200b"searchTree_00_9=bad.tre\n".\u200b"foo=1\nkeep=1\n',
    overridden,
  );
  assert.equal(out, '[SharedFile]\n".\u200b"foo=1\nkeep=1\n');
  // Forbidden key short-circuits via altKey; non-forbidden dot-prefixed key passes matchKey (undefined)
  // matching the locked f5-653 fuzz contract.
  assert.deepEqual(seen, [
    ['SharedFile', undefined],
    ['SharedFile', 'keep'],
  ]);
});

test('WASM-RT8 stock.mjs: stockLines preserves locked fail-closed raw UTF-8 invisible contract', () => {
  assert.deepEqual(stockLines('\xe2\x80\x8b[ClientGraphics]\nscreenWidth=1920\n'), [
    '\xe2\x80\x8b[ClientGraphics]',
    'screenWidth=1920',
  ]);
});

test('WASM-RT8 haptics.mjs: default clock prefers monotonic performance.now() over Date.now()', () => {
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const savedDateNow = Date.now;
  try {
    let mono = 1000;
    let wall = 5_000_000;
    let perfCalls = 0;
    let dateCalls = 0;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => { perfCalls++; return mono; } },
    });
    Date.now = () => { dateCalls++; return wall; };

    const { pad, calls } = makePad();
    const haptics = createHapticsController({ getGamepads: () => [pad] });

    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
    // Simulate a large forward wall-clock jump (NTP/DST) while monotonic time only advances 50ms.
    wall += 3_600_000;
    mono += 50;

    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
    assert.equal(calls.at(-1).op, 'reset');
    assert.ok(perfCalls >= 2, `expected performance.now() calls, got ${perfCalls}`);
    assert.equal(dateCalls, 0, 'Date.now() should not be used when performance.now() is available');

    // When performance.now() is absent, fall back to Date.now().
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: undefined,
    });
    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
    assert.ok(dateCalls >= 1, 'expected Date.now() fallback when performance is absent');
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  } finally {
    Date.now = savedDateNow;
    if (savedPerf) Object.defineProperty(globalThis, 'performance', savedPerf);
    else delete globalThis.performance;
  }
});

test('WASM-RT8 haptics.mjs: MAX_GAMEPADS=64 bound enforced on explicit index', () => {
  const sparse = { length: 100, 63: makePad().pad, 64: makePad().pad };
  const haptics = createHapticsController({ getGamepads: () => sparse, now: () => 1000 });

  assert.equal(haptics.isSupported(63), true);
  assert.equal(haptics.isSupported(64), false);
  assert.equal(haptics.isSupported(999), false);

  assert.deepEqual(haptics.rumble(63, 0.2, 0.3, 100), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(64, 0.2, 0.3, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble({ index: 64, weakMagnitude: 0.2, durationMs: 100 }), {
    ok: false,
    reason: 'invalid-index',
  });
  assert.deepEqual(haptics.rumble(999, 0.2, 0.3, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
});

test('WASM-RT8 haptics.mjs: rejected playEffect promises cause zero unhandled rejections and keep stopAll reset contract', async t => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const { pad, calls } = makePad({
    playResult: () => Promise.reject(new Error('effect denied')),
    resetResult: () => Promise.reject(new Error('reset denied')),
  });
  const haptics = createHapticsController({ getGamepads: () => [pad], now: () => 1000 });
  assert.deepEqual(haptics.rumble(0, 0.4, 0.5, 250), { ok: true, reason: 'ok' });
  await new Promise(resolve => setImmediate(resolve));
  // Matches locked test/native-haptics-bridge.test.js contract: stopAll still resets pad.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(calls.at(-1).op, 'reset');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test('WASM-RT8 native.css & index.html: dark color-scheme, canvas touch/selection/focus-visible, and locked layout contracts', () => {
  const css = readText('public/native/native.css');
  const html = readText('public/native/index.html');

  assert.match(css, /html,\s*body\s*\{[^}]*\bcolor-scheme:\s*dark\s*;/);
  assert.match(css, /#stage\s*\{[^}]*\bheight:\s*100vh;/);
  assert.match(css, /#canvas\s*\{[^}]*\boutline:\s*none\s*;/);
  assert.match(css, /#canvas\s*\{[^}]*\btouch-action:\s*none\s*;/);
  assert.match(css, /#canvas\s*\{[^}]*\buser-select:\s*none\s*;/);
  assert.match(css, /#canvas:focus-visible\s*\{[^}]*\boutline:\s*2px solid #f6c678\s*;/);
  assert.match(css, /#canvas:focus-visible\s*\{[^}]*\boutline-offset:\s*-2px\s*;/);
  assert.doesNotMatch(css, /calc\(100vh\s*-\s*2em\)|z-index|::before|::after/i);
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);

  assert.match(html, /<meta\s+name="color-scheme"\s+content="dark">/);
  assert.match(html, /<canvas\s+id="canvas"[^>]*\baria-label="SWG native game view"/);
  assert.doesNotMatch(html, /<main\b/i);
  assert.equal((html.match(/tabindex/g) || []).length, 1);
});
