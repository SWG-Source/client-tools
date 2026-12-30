import test from 'node:test';
import assert from 'node:assert/strict';
import { createHapticsController, MAX_HAPTIC_DURATION_MS } from '../public/native/haptics.mjs';

function makePad(opts = {}) {
  const {
    connected = true,
    type,
    withPlayEffect = true,
    withReset = true,
    playResult = () => Promise.resolve('complete'),
    resetResult = () => Promise.resolve('complete'),
  } = opts;
  const effects = Object.hasOwn(opts, 'effects') ? opts.effects : ['dual-rumble'];
  const calls = [];
  const actuator = {};
  if (effects !== undefined) actuator.effects = effects;
  if (type !== undefined) actuator.type = type;
  if (withPlayEffect) {
    actuator.playEffect = (effect, params) => {
      calls.push({ op: 'playEffect', effect, params });
      return playResult(effect, params, calls.length);
    };
  }
  if (withReset) {
    actuator.reset = () => {
      calls.push({ op: 'reset' });
      return resetResult(calls.length);
    };
  }
  return { pad: { connected, vibrationActuator: actuator }, calls };
}

function flushAsync() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

test('rapid alternating object and positional calls maintain parameter parity and shared activePads state', () => {
  let time = 10_000;
  const p0 = makePad();
  const p1 = makePad();
  const p2 = makePad({ withReset: false });
  const haptics = createHapticsController({
    getGamepads: () => [p0.pad, p1.pad, p2.pad],
    now: () => time,
  });

  const pads = [p0, p1, p2];
  const expectedCalls = [0, 0, 0];
  const expectedActive = new Set();

  // 180 ticks alternating object and positional forms across 3 pads.
  for (let tick = 0; tick < 180; tick++) {
    time += 10;
    const idx = tick % 3;
    const isCancel = tick % 9 === 0;
    const weak = isCancel ? 0 : ((tick * 17) % 101) / 100;
    const strong = isCancel ? 0 : ((tick * 31) % 101) / 100;
    const durationMs = isCancel ? 0 : 120 + (tick % 4) * 50;
    const useObject = tick % 2 === 0;

    const res = useObject
      ? haptics.rumble({ index: idx, weakMagnitude: weak, strongMagnitude: strong, durationMs })
      : haptics.rumble(idx, weak, strong, durationMs);

    assert.deepEqual(res, { ok: true, reason: 'ok' });
    expectedCalls[idx]++;
    assert.equal(pads[idx].calls.length, expectedCalls[idx]);
    assert.deepEqual(pads[idx].calls.at(-1), {
      op: 'playEffect',
      effect: 'dual-rumble',
      params: { startDelay: 0, duration: durationMs, strongMagnitude: strong, weakMagnitude: weak },
    });

    if (durationMs > 0 && (weak > 0 || strong > 0)) {
      expectedActive.add(idx);
    } else {
      expectedActive.delete(idx);
    }

    // Periodically cross-cancel using the opposite calling convention.
    if (tick % 18 === 17) {
      const target = (idx + 1) % 3;
      const cancelRes = useObject
        ? haptics.rumble(target, 0, 0, 300) // object activated -> positional zero cancel
        : haptics.rumble({ index: target, weakMagnitude: 0.4, strongMagnitude: 0.4, durationMs: 0 }); // positional -> object zero-duration cancel
      assert.deepEqual(cancelRes, { ok: true, reason: 'ok' });
      expectedCalls[target]++;
      expectedActive.delete(target);
    }
  }

  // After the loop, stopAll must stop exactly the pads currently tracked as active.
  const stopRes = haptics.stopAll();
  assert.deepEqual(stopRes, { ok: true, stopped: expectedActive.size });

  for (let i = 0; i < 3; i++) {
    if (expectedActive.has(i)) {
      assert.equal(pads[i].calls.length, expectedCalls[i] + 1);
      if (i === 2) {
        assert.deepEqual(pads[i].calls.at(-1), {
          op: 'playEffect',
          effect: 'dual-rumble',
          params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
        });
      } else {
        assert.equal(pads[i].calls.at(-1).op, 'reset');
      }
    } else {
      assert.equal(pads[i].calls.length, expectedCalls[i]);
    }
  }

  // Oddball calls interspersed between object/positional calls must never corrupt state.
  assert.deepEqual(haptics.rumble({ index: 0, weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 500 }), {
    ok: true,
    reason: 'ok',
  });
  assert.deepEqual(haptics.rumble([]), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble(null, 0.2, 0.2, 200), { ok: true, reason: 'ok' }); // auto-selects pad 0
  assert.deepEqual(haptics.rumble(undefined, 0.3, 0.3, 200), { ok: true, reason: 'ok' }); // auto-selects pad 0
  assert.deepEqual(haptics.rumble({}), { ok: true, reason: 'ok' }); // auto-selects pad 0 with zeros, cancels it
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
});

test('100-tick burst clamping enforces finite bounds, duration cap, lease renewal, and zero-cancel semantics', () => {
  let time = 5_000;
  const { pad, calls } = makePad();
  const haptics = createHapticsController({ getGamepads: () => [pad], now: () => time });

  const weakSamples = [
    -10, -0.001, -0, 0, 0.1, 0.5, 1, 1.001, 999,
    Number.NaN, Infinity, -Infinity, '0.25', '', null, undefined, true, false, 'bad',
  ];
  const strongSamples = [
    1.5, -0.5, Number.NaN, 0, 0.75, 1, Infinity, -Infinity, 100,
    -100, '0.9', 'nope', null, undefined, false, true, -0, 0.0001, 0.9999,
  ];
  const durationSamples = [
    -500, -0.4, 0, 0.4, 0.5, 120.4, 120.6, 4999.4, 4999.6,
    MAX_HAPTIC_DURATION_MS, MAX_HAPTIC_DURATION_MS + 0.4, MAX_HAPTIC_DURATION_MS + 1,
    1_000_000, Number.NaN, Infinity, -Infinity, '250.7', '', null, undefined,
  ];

  // Execute exactly 100 burst ticks.
  let expectedActive = false;
  let expiresAt = 0;
  for (let i = 0; i < 100; i++) {
    time += 16; // ~60 Hz
    const w = weakSamples[i % weakSamples.length];
    const s = strongSamples[(i * 3) % strongSamples.length];
    const d = durationSamples[(i * 7) % durationSamples.length];

    const res = i % 2 === 0
      ? haptics.rumble({ index: 0, weakMagnitude: w, strongMagnitude: s, durationMs: d })
      : haptics.rumble(0, w, s, d);
    assert.deepEqual(res, { ok: true, reason: 'ok' });

    const call = calls[i];
    assert.equal(call.op, 'playEffect');
    assert.equal(call.effect, 'dual-rumble');
    assert.equal(call.params.startDelay, 0);

    const { weakMagnitude, strongMagnitude, duration } = call.params;
    assert.equal(Number.isFinite(weakMagnitude), true, `tick ${i} weak must be finite`);
    assert.equal(Number.isFinite(strongMagnitude), true, `tick ${i} strong must be finite`);
    assert.equal(Number.isInteger(duration), true, `tick ${i} duration must be integer`);
    assert.ok(weakMagnitude >= 0 && weakMagnitude <= 1, `tick ${i} weak out of range: ${weakMagnitude}`);
    assert.ok(strongMagnitude >= 0 && strongMagnitude <= 1, `tick ${i} strong out of range: ${strongMagnitude}`);
    assert.ok(duration >= 0 && duration <= MAX_HAPTIC_DURATION_MS, `tick ${i} duration out of range: ${duration}`);

    if (duration > 0 && (weakMagnitude > 0 || strongMagnitude > 0)) {
      expectedActive = true;
      expiresAt = time + duration;
    } else {
      expectedActive = false;
      expiresAt = 0;
    }
  }

  assert.equal(calls.length, 100);

  // Confirm activePads holds at most 1 entry for pad 0 (no accumulation across 100 ticks).
  if (expectedActive && time < expiresAt) {
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  } else {
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  }

  // Explicitly verify boundary rounding on duration cap and lease renewal across 100 positive ticks.
  const pRenew = makePad();
  let t2 = 100;
  const hRenew = createHapticsController({ getGamepads: () => [pRenew.pad], now: () => t2 });
  for (let i = 0; i < 100; i++) {
    t2 += 50;
    const res = hRenew.rumble(0, 0.2, 0.8, 120);
    assert.deepEqual(res, { ok: true, reason: 'ok' });
  }
  assert.equal(pRenew.calls.length, 100);
  // 100th tick ran at t2 = 5100 with duration 120 => expiresAt = 5220.
  t2 = 5219;
  assert.deepEqual(hRenew.stopAll(), { ok: true, stopped: 1 });
  assert.equal(pRenew.calls.at(-1).op, 'reset');

  // Verify exact expiry boundary: expiresAt === now() counts as expired.
  t2 = 6000;
  hRenew.rumble(0, 0.5, 0.5, 100);
  t2 = 6100;
  assert.deepEqual(hRenew.stopAll(), { ok: true, stopped: 0 });

  // Verify rounding of MAX_HAPTIC_DURATION_MS + 0.5 and fractional sub-1ms durations.
  hRenew.rumble(0, 0.5, 0.5, MAX_HAPTIC_DURATION_MS + 0.5);
  assert.equal(pRenew.calls.at(-1).params.duration, MAX_HAPTIC_DURATION_MS);
  hRenew.rumble(0, 0.5, 0.5, 0.4);
  assert.equal(pRenew.calls.at(-1).params.duration, 0);
  hRenew.rumble(0, 0.5, 0.5, 0.5);
  assert.equal(pRenew.calls.at(-1).params.duration, 1);
  assert.deepEqual(hRenew.stopAll(), { ok: true, stopped: 1 });
});

test('100-tick burst with advancing clock prunes expired pads without touching them on stopAll', () => {
  let time = 1_000;
  const shortPad = makePad();
  const midPad = makePad();
  const burstPad = makePad();
  const haptics = createHapticsController({
    getGamepads: () => [shortPad.pad, midPad.pad, burstPad.pad],
    now: () => time,
  });

  // Start pad 0 (50ms) and pad 1 (500ms).
  haptics.rumble(0, 0.5, 0.5, 50);
  haptics.rumble(1, 0.6, 0.6, 500);

  // Run 100 ticks at 10ms cadence (1000ms total) on pad 2.
  for (let i = 0; i < 100; i++) {
    time += 10;
    assert.deepEqual(haptics.rumble(2, 0.3, 0.7, 250), { ok: true, reason: 'ok' });
  }

  // Both pad 0 and pad 1 expired during the burst; only pad 2 remains active.
  assert.equal(time, 2_000);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(shortPad.calls.length, 1);
  assert.equal(midPad.calls.length, 1);
  assert.equal(burstPad.calls.length, 101);
  assert.equal(burstPad.calls.at(-1).op, 'reset');
});

test('disconnect and reconnect mid-effect handles null slots, connected=false, and capability swaps', () => {
  let time = 1_000;
  const p0a = makePad();
  const p1a = makePad();
  const p2 = makePad();
  const pads = [p0a.pad, p1a.pad, p2.pad];

  const haptics = createHapticsController({ getGamepads: () => pads, now: () => time });

  // Start long effects on all 3 pads.
  assert.deepEqual(haptics.rumble(0, 0.6, 0.6, 2000), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(1, 0.5, 0.5, 2000), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(2, 0.4, 0.4, 2000), { ok: true, reason: 'ok' });

  // Disconnect slot 0 via null and slot 1 via connected=false.
  pads[0] = null;
  p1a.pad.connected = false;
  time += 100;

  assert.equal(haptics.isSupported(0), false);
  assert.equal(haptics.isSupported(1), false);
  assert.equal(haptics.isSupported(2), true);
  assert.equal(haptics.isSupported(), true);
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(haptics.rumble(1, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });

  // Auto-select must skip disconnected slots 0 and 1 and hit slot 2.
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.3, durationMs: 500 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(p2.calls.length, 2);

  // Reconnect slot 0 with a brand-new dual-rumble pad before original expiry.
  const p0b = makePad();
  pads[0] = p0b.pad;
  assert.equal(haptics.isSupported(0), true);

  // stopAll stops reconnected slot 0 (still within unexpired window) and slot 2, skips disconnected slot 1.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 2 });
  assert.equal(p0a.calls.some(c => c.op === 'reset'), false);
  assert.equal(p0b.calls.length, 1);
  assert.equal(p0b.calls[0].op, 'reset');
  assert.equal(p1a.calls.some(c => c.op === 'reset'), false);
  assert.equal(p2.calls.at(-1).op, 'reset');

  // Reconnect slot 1 as trigger-only (no dual-rumble) after starting a dual-rumble effect.
  const p1b = makePad();
  pads[1] = p1b.pad;
  assert.deepEqual(haptics.rumble(1, 0.7, 0.7, 1000), { ok: true, reason: 'ok' });
  const p1TriggerOnlyWithReset = makePad({ effects: ['trigger-rumble'], withReset: true });
  pads[1] = p1TriggerOnlyWithReset.pad;
  assert.equal(haptics.isSupported(1), false);
  // stopAll calls reset() if present even on swapped capability actuator.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(p1TriggerOnlyWithReset.calls[0].op, 'reset');

  // Swap dual-rumble pad mid-effect for one with no vibrationActuator at all -> stopAll skips cleanly.
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 1000), { ok: true, reason: 'ok' });
  pads[0] = { connected: true };
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-actuator' });
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });

  // Swap dual-rumble pad mid-effect for one with trigger-only and NO reset() -> fallback skipped.
  const p0c = makePad();
  pads[0] = p0c.pad;
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 1000), { ok: true, reason: 'ok' });
  const p0TriggerNoReset = makePad({ effects: ['trigger-rumble'], withReset: false });
  pads[0] = p0TriggerNoReset.pad;
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  assert.equal(p0TriggerNoReset.calls.length, 0);

  // Swap dual-rumble pad mid-effect for a pad without reset() -> zero playEffect fallback used.
  const p0d = makePad();
  pads[0] = p0d.pad;
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 1000), { ok: true, reason: 'ok' });
  const p0NoReset = makePad({ withReset: false });
  pads[0] = p0NoReset.pad;
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.deepEqual(p0NoReset.calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  // Repeated disconnect/reconnect cycles stay clean and leak-free.
  for (let cycle = 0; cycle < 20; cycle++) {
    pads[0] = cycle % 2 === 0 ? makePad().pad : null;
    const r = haptics.rumble(0, 0.3, 0.4, 200);
    assert.deepEqual(r, cycle % 2 === 0 ? { ok: true, reason: 'ok' } : { ok: false, reason: 'no-gamepad' });
    if (cycle % 2 === 0) {
      assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
    } else {
      assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
    }
  }
});

test('rejected promises and mixed sync/async failures across burst emit zero unhandled rejections', async t => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  let time = 2_000;
  let getterThrows = false;
  let callNum = 0;

  const pending = [];
  const pRejectBurst = makePad({
    playResult: (_e, _p, n) => {
      if (n % 5 === 0) return Promise.reject('string-rejection');
      if (n % 5 === 1) return Promise.reject(undefined);
      if (n % 5 === 2) return Promise.reject({ code: 'E_ABORT', n });
      if (n % 5 === 3) {
        let markDone;
        pending.push(new Promise(resolve => { markDone = resolve; }));
        return new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(new Error(`delayed-${n}`));
            markDone();
          }, 1);
        });
      }
      return Promise.reject(new Error(`immediate-${n}`));
    },
    resetResult: () => Promise.reject(new Error('reset-rejected')),
  });

  const pMixed = makePad({
    playResult: () => {
      callNum++;
      if (callNum % 4 === 0) throw new Error(`sync-play-${callNum}`);
      if (callNum % 4 === 1) return { catch() {} }; // minimal thenable
      if (callNum % 4 === 2) return 42; // non-promise primitive
      return Promise.reject(new Error(`async-play-${callNum}`));
    },
    resetResult: () => {
      throw new Error('sync-reset-boom');
    },
  });

  const pHealthy = makePad({
    playResult: () => undefined,
    resetResult: () => Promise.reject(new Error('healthy-reset-rejected')),
  });

  const haptics = createHapticsController({
    getGamepads: () => {
      if (getterThrows) throw new Error('security-error');
      return [pRejectBurst.pad, pMixed.pad, pHealthy.pad];
    },
    now: () => time,
  });

  // Burst 60 rejected-promise calls on pad 0.
  for (let i = 0; i < 60; i++) {
    time += 5;
    const res = i % 2 === 0
      ? haptics.rumble({ index: 0, weakMagnitude: 0.4, strongMagnitude: 0.8, durationMs: 400 })
      : haptics.rumble(0, 0.4, 0.8, 400);
    assert.deepEqual(res, { ok: true, reason: 'ok' });
  }

  // Interleave mixed sync-throw / thenable / primitive / async-reject on pad 1.
  let syncErrors = 0;
  let successes = 0;
  for (let i = 0; i < 20; i++) {
    const res = haptics.rumble(1, 0.5, 0.5, 400);
    if (res.ok) successes++;
    else {
      assert.deepEqual(res, { ok: false, reason: 'play-error' });
      syncErrors++;
    }
  }
  assert.equal(syncErrors, 5);
  assert.equal(successes, 15);

  // Activate pad 2, then transiently fail getGamepads().
  assert.deepEqual(haptics.rumble(2, 0.2, 0.9, 400), { ok: true, reason: 'ok' });
  getterThrows = true;
  assert.equal(haptics.isSupported(), false);
  assert.deepEqual(haptics.rumble(2, 0.2, 0.9, 400), { ok: false, reason: 'no-gamepad' });
  getterThrows = false;
  assert.equal(haptics.isSupported(), true);

  // stopAll stops pad 0 (rejected reset -> counted) and pad 2 (rejected reset -> counted);
  // pad 1 throws synchronously on reset -> caught, NOT counted, does not block pad 2.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 2 });

  // A pad whose very first playEffect throws synchronously must NOT enter activePads.
  const pOnlyThrow = makePad({
    playResult: () => { throw new Error('always-throws'); },
  });
  const hOnlyThrow = createHapticsController({ getGamepads: () => [pOnlyThrow.pad], now: () => time });
  assert.deepEqual(hOnlyThrow.rumble(0, 1, 1, 500), { ok: false, reason: 'play-error' });
  assert.deepEqual(hOnlyThrow.stopAll(), { ok: true, stopped: 0 });
  assert.equal(pOnlyThrow.calls.some(c => c.op === 'reset'), false);

  // Await delayed rejection timers, flush microtasks/macrotasks, then assert zero unhandled rejections.
  await Promise.allSettled(pending);
  await flushAsync();
  assert.deepEqual(unhandled, []);
});

test('stopAll idempotency across repeated calls, expiry boundaries, throws, getGamepads failures, and re-entrancy', () => {
  let time = 500;
  let getterThrows = false;
  const p0 = makePad();
  const p1 = makePad({ withReset: false });
  const p2 = makePad({ resetResult: () => { throw new Error('boom'); } });

  const haptics = createHapticsController({
    getGamepads: () => {
      if (getterThrows) throw new Error('denied');
      return [p0.pad, p1.pad, p2.pad];
    },
    now: () => time,
  });

  // 20 consecutive stopAll() calls while idle.
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  }
  assert.equal(p0.calls.length, 0);
  assert.equal(p1.calls.length, 0);
  assert.equal(p2.calls.length, 0);

  // Activate all 3, then call stopAll() 10 times.
  haptics.rumble(0, 0.5, 0.5, 300);
  haptics.rumble(1, 0.5, 0.5, 300);
  haptics.rumble(2, 0.5, 0.5, 300);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 2 }); // p2 throws
  for (let i = 0; i < 9; i++) {
    assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  }
  assert.equal(p0.calls.filter(c => c.op === 'reset').length, 1);
  assert.equal(p1.calls.length, 2); // initial + single zero fallback
  assert.equal(p2.calls.filter(c => c.op === 'reset').length, 1);

  // Activate, cancel explicitly with zero magnitude, then stopAll() is a no-op.
  haptics.rumble(0, 0.8, 0.8, 300);
  haptics.rumble(0, 0, 0, 300);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  assert.equal(p0.calls.filter(c => c.op === 'reset').length, 1);

  // Activate, fail getGamepads() during stopAll(): clears activePads cleanly.
  haptics.rumble(0, 0.8, 0.8, 300);
  getterThrows = true;
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  getterThrows = false;
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  assert.equal(p0.calls.filter(c => c.op === 'reset').length, 1);

  // Re-entrant stopAll() called from inside actuator.reset() must not recurse or double-stop.
  let reentrantResult = null;
  let resetCalls = 0;
  let hReentrant;
  const pReentrant = makePad({
    resetResult: () => {
      resetCalls++;
      reentrantResult = hReentrant.stopAll();
      return Promise.resolve('complete');
    },
  });
  const pSibling = makePad();
  hReentrant = createHapticsController({
    getGamepads: () => [pReentrant.pad, pSibling.pad],
    now: () => time,
  });
  hReentrant.rumble(0, 0.4, 0.4, 500);
  hReentrant.rumble(1, 0.4, 0.4, 500);
  assert.deepEqual(hReentrant.stopAll(), { ok: true, stopped: 2 });
  assert.deepEqual(reentrantResult, { ok: true, stopped: 0 });
  assert.equal(resetCalls, 1);
  assert.equal(pSibling.calls.filter(c => c.op === 'reset').length, 1);
  assert.deepEqual(hReentrant.stopAll(), { ok: true, stopped: 0 });
});

test('multiple pads with mixed capabilities route auto-selection, precedence, fallback reset, and partial failures', async t => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const slot1Disconnected = makePad({ connected: false });
  const slot2NoActuator = { connected: true };
  const slot3NoPlayEffect = makePad({ withPlayEffect: false });
  const slot4TriggerOnly = makePad({ effects: ['trigger-rumble'] });
  const slot5EmptyEffectsWithLegacyType = makePad({ effects: [], type: 'dual-rumble' });
  const slot6Modern = makePad({ effects: ['trigger-rumble', 'dual-rumble'], withReset: true });
  const slot7LegacyNoReset = makePad({ effects: undefined, type: 'dual-rumble', withReset: false });
  const slot8ModernOverridesTypeResetThrow = makePad({
    effects: ['dual-rumble'],
    type: 'trigger-rumble',
    withReset: true,
    resetResult: () => { throw new Error('slot8-reset-throw'); },
  });
  const slot9NullEffectsLegacyTypeReject = makePad({
    effects: null,
    type: 'dual-rumble',
    withReset: true,
    resetResult: () => Promise.reject(new Error('slot9-reset-reject')),
  });

  const pads = [
    null,                               // 0: null slot
    slot1Disconnected.pad,              // 1: disconnected dual-rumble
    slot2NoActuator,                    // 2: connected, no actuator
    slot3NoPlayEffect.pad,              // 3: actuator missing playEffect
    slot4TriggerOnly.pad,               // 4: trigger-rumble only
    slot5EmptyEffectsWithLegacyType.pad,// 5: empty effects[] overrides legacy type
    slot6Modern.pad,                    // 6: modern dual-rumble + reset
    slot7LegacyNoReset.pad,             // 7: legacy type dual-rumble, no reset
    slot8ModernOverridesTypeResetThrow.pad, // 8: modern effects overrides type, throwing reset
    slot9NullEffectsLegacyTypeReject.pad,   // 9: non-array effects falls back to type, rejecting reset
    undefined,                          // 10: sparse/undefined hole
  ];

  const haptics = createHapticsController({ getGamepads: () => pads, now: () => 1000 });

  // Verify per-slot isSupported across all 11 slots + invalid indices.
  const expectedSupport = [false, false, false, false, false, false, true, true, true, true, false];
  for (let i = 0; i < expectedSupport.length; i++) {
    assert.equal(haptics.isSupported(i), expectedSupport[i], `slot ${i} support mismatch`);
  }
  assert.equal(haptics.isSupported(-1), false);
  assert.equal(haptics.isSupported(1.5), false);
  assert.equal(haptics.isSupported(99), false);
  assert.equal(haptics.isSupported(Number.NaN), false);
  assert.equal(haptics.isSupported(), true);

  // Verify error reasons for slots 0..5.
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(haptics.rumble(1, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(haptics.rumble(2, 0.5, 0.5, 100), { ok: false, reason: 'no-actuator' });
  assert.deepEqual(haptics.rumble(3, 0.5, 0.5, 100), { ok: false, reason: 'no-actuator' });
  assert.deepEqual(haptics.rumble(4, 0.5, 0.5, 100), { ok: false, reason: 'unsupported' });
  assert.deepEqual(haptics.rumble(5, 0.5, 0.5, 100), { ok: false, reason: 'unsupported' });
  assert.deepEqual(haptics.rumble(10, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });

  // Auto-selection skips 0..5 and lands on slot 6.
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.3, durationMs: 400 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(slot6Modern.calls.length, 1);

  // Disconnect slot 6 -> auto-select falls through to slot 7.
  slot6Modern.pad.connected = false;
  assert.deepEqual(haptics.rumble(undefined, 0.4, 0.5, 400), { ok: true, reason: 'ok' });
  assert.equal(slot7LegacyNoReset.calls.length, 1);

  // Reconnect slot 6, then activate slots 6, 7, 8, 9 explicitly.
  slot6Modern.pad.connected = true;
  assert.deepEqual(haptics.rumble(6, 0.5, 0.5, 400), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(7, 0.5, 0.5, 400), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(8, 0.5, 0.5, 400), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(9, 0.5, 0.5, 400), { ok: true, reason: 'ok' });

  // stopAll stops 6 (reset), 7 (zero playEffect fallback), 9 (rejected reset); 8 throws (caught, not counted).
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 3 });
  assert.equal(slot6Modern.calls.at(-1).op, 'reset');
  assert.deepEqual(slot7LegacyNoReset.calls.at(-1), {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });
  assert.equal(slot8ModernOverridesTypeResetThrow.calls.at(-1).op, 'reset');
  assert.equal(slot9NullEffectsLegacyTypeReject.calls.at(-1).op, 'reset');

  // Non-capable slots never received a single actuator call.
  assert.equal(slot1Disconnected.calls.length, 0);
  assert.equal(slot3NoPlayEffect.calls.length, 0);
  assert.equal(slot4TriggerOnly.calls.length, 0);
  assert.equal(slot5EmptyEffectsWithLegacyType.calls.length, 0);

  await flushAsync();
  assert.deepEqual(unhandled, []);
});

test('array-like GamepadList and degenerate getGamepads return values behave safely under stress', () => {
  const p0 = makePad({ effects: ['trigger-rumble'] });
  const p1 = makePad();
  // Emulate DOM GamepadList (non-Array object with numeric indices and length).
  let current = { 0: p0.pad, 1: p1.pad, length: 2 };
  const haptics = createHapticsController({ getGamepads: () => current, now: () => 100 });

  assert.equal(haptics.isSupported(), true);
  assert.equal(haptics.isSupported(0), false);
  assert.equal(haptics.isSupported(1), true);
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.6, durationMs: 250 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(p0.calls.length, 0);
  assert.equal(p1.calls.length, 1);

  for (const bad of [null, undefined, {}, 42, { length: '2' }]) {
    current = bad;
    assert.equal(haptics.isSupported(), false);
    assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
    assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, durationMs: 100 }), {
      ok: false,
      reason: 'no-gamepad',
    });
  }

  // Strings are non-object array-likes; readPads() rejects them with [] -> 'no-gamepad'.
  current = 'pads';
  assert.equal(haptics.isSupported(), false);
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, durationMs: 100 }), {
    ok: false,
    reason: 'no-gamepad',
  });

  // Restore valid GamepadList while p1 is still unexpired -> stopAll cleans it up.
  current = { 0: p0.pad, 1: p1.pad, length: 2 };
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(p1.calls.at(-1).op, 'reset');
});

test('bindModuleHaptics stress loop keeps Module.SWGHAPTICS semantics identical under alternating calls', () => {
  let time = 10_000;
  const p0 = makePad();
  const p1 = makePad({ withReset: false });
  const haptics = createHapticsController({
    getGamepads: () => [p0.pad, p1.pad],
    now: () => time,
  });

  const Module = {};
  const attached = haptics.bindModuleHaptics(Module);
  assert.equal(Module.SWGHAPTICS, attached);
  assert.equal(haptics.bindModuleHaptics(undefined), null);
  assert.equal(haptics.bindModuleHaptics('not-an-object'), null);

  for (let i = 0; i < 100; i++) {
    time += 20;
    const idx = i % 2;
    const res = i % 2 === 0
      ? Module.SWGHAPTICS.rumble({ index: idx, weakMagnitude: 1.4, strongMagnitude: -0.2, durationMs: 9999 })
      : Module.SWGHAPTICS.rumble(idx, 0.25, 0.75, 500);
    assert.deepEqual(res, { ok: true, reason: 'ok' });
  }

  assert.equal(p0.calls.length, 50);
  assert.equal(p1.calls.length, 50);
  assert.deepEqual(p0.calls.at(-1).params, {
    startDelay: 0,
    duration: MAX_HAPTIC_DURATION_MS,
    strongMagnitude: 0,
    weakMagnitude: 1,
  });
  assert.deepEqual(p1.calls.at(-1).params, {
    startDelay: 0,
    duration: 500,
    strongMagnitude: 0.75,
    weakMagnitude: 0.25,
  });

  assert.deepEqual(Module.SWGHAPTICS.stopAll(), { ok: true, stopped: 2 });
  assert.deepEqual(Module.SWGHAPTICS.stopAll(), { ok: true, stopped: 0 });
  assert.equal(p0.calls.at(-1).op, 'reset');
  assert.deepEqual(p1.calls.at(-1), {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });
});
