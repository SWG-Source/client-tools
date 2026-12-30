import test from 'node:test';
import assert from 'node:assert/strict';
import { createHapticsController } from '../public/native/haptics.mjs';

function makeDualRumblePad() {
  const calls = [];
  return {
    calls,
    pad: {
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect(effect, params) {
          calls.push({ op: 'playEffect', effect, params });
          return Promise.resolve('complete');
        },
        reset() {
          calls.push({ op: 'reset' });
          return Promise.resolve('complete');
        },
      },
    },
  };
}

function assertRejectedAsNoGamepad(haptics, label) {
  assert.equal(haptics.isSupported(), false, `${label}: isSupported()`);
  assert.equal(haptics.isSupported(0), false, `${label}: isSupported(0)`);
  assert.deepEqual(
    haptics.rumble(0, 0.5, 0.5, 100),
    { ok: false, reason: 'no-gamepad' },
    `${label}: positional rumble(0, ...)`,
  );
  assert.deepEqual(
    haptics.rumble({ index: 0, weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 100 }),
    { ok: false, reason: 'no-gamepad' },
    `${label}: object rumble({ index: 0, ... })`,
  );
  assert.deepEqual(
    haptics.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 100 }),
    { ok: false, reason: 'no-gamepad' },
    `${label}: auto-select rumble(...)`,
  );
}

test('readPads rejects string returns as no-gamepad instead of no-actuator', () => {
  for (const value of ['', 'a', 'pads']) {
    const haptics = createHapticsController({ getGamepads: () => value, now: () => 1000 });
    assertRejectedAsNoGamepad(haptics, `string(${JSON.stringify(value)})`);
  }
});

test('readPads rejects function returns (even with non-zero arity) as no-gamepad', () => {
  const zeroArg = () => {};
  const twoArg = function twoArg(a, b) {
    return [a, b];
  };
  const fnWithIndexProp = Object.assign((a) => a, { 0: makeDualRumblePad().pad });

  for (const [label, value] of [
    ['zero-arg arrow', zeroArg],
    ['two-arg function', twoArg],
    ['function with numeric prop 0', fnWithIndexProp],
  ]) {
    const haptics = createHapticsController({ getGamepads: () => value, now: () => 1000 });
    assertRejectedAsNoGamepad(haptics, label);
  }
});

test('readPads rejects primitive, null, and undefined returns as no-gamepad', () => {
  const cases = [
    ['null', null],
    ['undefined', undefined],
    ['number 0', 0],
    ['number 42', 42],
    ['NaN', Number.NaN],
    ['Infinity', Infinity],
    ['boolean true', true],
    ['boolean false', false],
    ['bigint', 2n],
    ['symbol', Symbol('pads')],
  ];

  for (const [label, value] of cases) {
    const haptics = createHapticsController({ getGamepads: () => value, now: () => 1000 });
    assertRejectedAsNoGamepad(haptics, label);
  }
});

test('readPads rejects objects without a numeric length and yields no-gamepad on auto-select for non-positive/NaN length', () => {
  const pad = makeDualRumblePad().pad;
  const cases = [
    ['empty object', {}],
    ['string length', { 0: pad, length: '1' }],
    ['null length', { 0: pad, length: null }],
    ['undefined length', { 0: pad, length: undefined }],
    ['NaN length', { 0: pad, length: Number.NaN }],
    ['negative length', { 0: pad, length: -1 }],
    ['zero length', { 0: pad, length: 0 }],
  ];

  for (const [label, value] of cases) {
    const haptics = createHapticsController({ getGamepads: () => value, now: () => 1000 });
    if (label === 'NaN length' || label === 'negative length' || label === 'zero length') {
      // Auto-select sees 0 iterations -> no-gamepad; explicit index 0 still sees slot 0 on object.
      assert.equal(haptics.isSupported(), false, `${label}: isSupported()`);
      assert.deepEqual(
        haptics.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 100 }),
        { ok: false, reason: 'no-gamepad' },
        `${label}: auto-select rumble(...)`,
      );
    } else {
      assertRejectedAsNoGamepad(haptics, label);
    }
  }
});

test('readPads accepts non-Array object array-like GamepadList values', () => {
  const p1 = makeDualRumblePad();
  const list = { 0: null, 1: p1.pad, length: 2 };
  const haptics = createHapticsController({ getGamepads: () => list, now: () => 1000 });

  assert.equal(haptics.isSupported(), true);
  assert.equal(haptics.isSupported(0), false);
  assert.equal(haptics.isSupported(1), true);
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 200), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.4, durationMs: 200 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(p1.calls.length, 1);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(p1.calls.at(-1).op, 'reset');
});

test('readPads accepts real Array values (empty and populated)', () => {
  const p0 = makeDualRumblePad();
  let current = [];
  const haptics = createHapticsController({ getGamepads: () => current, now: () => 1000 });

  assertRejectedAsNoGamepad(haptics, 'empty array');

  current = [p0.pad];
  assert.equal(haptics.isSupported(), true);
  assert.equal(haptics.isSupported(0), true);
  assert.deepEqual(haptics.rumble(0, 0.3, 0.7, 300), { ok: true, reason: 'ok' });
  assert.equal(p0.calls.length, 1);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(p0.calls.at(-1).op, 'reset');
});

test('stopAll clears activePads cleanly when getGamepads degenerates to non-object values', () => {
  const p0 = makeDualRumblePad();
  let current = [p0.pad];
  const haptics = createHapticsController({ getGamepads: () => current, now: () => 1000 });
  const mod = {};
  haptics.bindModuleHaptics(mod);

  for (const bad of ['pads', (a, b) => a + b, 42, null, undefined]) {
    current = [p0.pad];
    assert.deepEqual(mod.SWGHAPTICS.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
    current = bad;
    assert.deepEqual(mod.SWGHAPTICS.stopAll(), { ok: true, stopped: 0 });
    // Restore valid array: pad was already cleared from activePads.
    current = [p0.pad];
    assert.deepEqual(mod.SWGHAPTICS.stopAll(), { ok: true, stopped: 0 });
  }
  assert.equal(p0.calls.some(c => c.op === 'reset'), false);
});
