import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createHapticsController, MAX_HAPTIC_DURATION_MS } from '../public/native/haptics.mjs';

const DEFAULT_E507_LIB_PATH = fileURLToPath(new URL('./fixtures/library_swg_haptics.js', import.meta.url));

function loadE507Library(Module, libPath = process.env.SWG_HAPTICS_LIB_PATH || DEFAULT_E507_LIB_PATH) {
  const source = readFileSync(libPath, 'utf8');
  let library = null;
  const sandbox = {
    Module,
    addToLibrary(obj) {
      library = obj;
    },
  };
  vm.runInNewContext(source, sandbox, { filename: libPath });
  assert.ok(library, 'library_swg_haptics.js must invoke addToLibrary()');
  return library;
}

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
      return playResult(effect, params);
    };
  }
  if (withReset) {
    actuator.reset = () => {
      calls.push({ op: 'reset' });
      return resetResult();
    };
  }
  return { pad: { connected, vibrationActuator: actuator }, calls };
}

test('E5-07 library_swg_haptics.js exports expected Emscripten metadata', () => {
  const lib = loadE507Library({});
  assert.equal(lib.swg_haptics_rumble__proxy, 'sync');
  assert.equal(lib.swg_haptics_rumble__sig, 'iiffi');
  assert.equal(typeof lib.swg_haptics_rumble, 'function');
});

test('E5-07 shim returns 0 safely when Module.SWGHAPTICS is unbound or throws', () => {
  const libMissing = loadE507Library(undefined);
  assert.equal(libMissing.swg_haptics_rumble(0, 0.5, 0.5, 100), 0);

  const libEmpty = loadE507Library({});
  assert.equal(libEmpty.swg_haptics_rumble(0, 0.5, 0.5, 100), 0);

  const libThrowing = loadE507Library({
    SWGHAPTICS: {
      rumble() {
        throw new Error('bridge failure');
      },
    },
  });
  assert.equal(libThrowing.swg_haptics_rumble(0, 0.5, 0.5, 100), 0);
});

test('positional rumble(...) matches object form semantics, clamping, NaN/Inf safety, and { ok, reason }', () => {
  const pad0 = makePad();
  const pad1 = makePad();
  const unsupported = makePad({ effects: ['trigger-rumble'] });
  const noActuator = { connected: true };
  let time = 1000;
  const haptics = createHapticsController({
    getGamepads: () => [pad0.pad, pad1.pad, unsupported.pad, noActuator],
    now: () => time,
  });

  // Valid positional call targets pad 1.
  assert.deepEqual(haptics.rumble(1, 0.25, 0.75, 120.4), { ok: true, reason: 'ok' });
  assert.deepEqual(pad1.calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 120, strongMagnitude: 0.75, weakMagnitude: 0.25 },
  });

  // Clamping high values and duration cap.
  assert.deepEqual(haptics.rumble(0, 2.5, 1.8, 99999), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: MAX_HAPTIC_DURATION_MS, strongMagnitude: 1, weakMagnitude: 1 },
  });

  // NaN / negative / Infinity clamping.
  assert.deepEqual(haptics.rumble(0, -0.4, Number.NaN, -50), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[1], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  assert.deepEqual(haptics.rumble(0, Infinity, -Infinity, Infinity), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[2], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: MAX_HAPTIC_DURATION_MS, strongMagnitude: 0, weakMagnitude: 1 },
  });

  // Omitted trailing args default to 0.
  assert.deepEqual(haptics.rumble(0, 0.6), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[3], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0.6 },
  });

  // Single numeric index stops that pad (0, 0, 0).
  assert.deepEqual(haptics.rumble(0), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[4], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  // Null/undefined index in positional form auto-selects first supported pad.
  assert.deepEqual(haptics.rumble(null, 0.2, 0.3, 80), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[5], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 80, strongMagnitude: 0.3, weakMagnitude: 0.2 },
  });
  assert.deepEqual(haptics.rumble(undefined, 0.4, 0.1, 60), { ok: true, reason: 'ok' });
  assert.deepEqual(pad0.calls[6], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 60, strongMagnitude: 0.1, weakMagnitude: 0.4 },
  });

  // No-arg / null / undefined calls safely auto-select with zeros.
  assert.deepEqual(haptics.rumble(), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(undefined), { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.rumble(null), { ok: true, reason: 'ok' });

  // Error reasons preserved identically.
  assert.deepEqual(haptics.rumble(-1, 0.5, 0.5, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble(1.5, 0.5, 0.5, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble(Number.NaN, 0.5, 0.5, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble(Infinity, 0.5, 0.5, 100), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble([]), { ok: false, reason: 'invalid-index' });
  assert.deepEqual(haptics.rumble(2, 0.5, 0.5, 100), { ok: false, reason: 'unsupported' });
  assert.deepEqual(haptics.rumble(3, 0.5, 0.5, 100), { ok: false, reason: 'no-actuator' });
  assert.deepEqual(haptics.rumble(9, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });

  // Object form still works and shares activePads tracking with positional form.
  time = 2000;
  assert.deepEqual(haptics.rumble({ index: 0, weakMagnitude: 0.3, strongMagnitude: 0.7, durationMs: 200 }), {
    ok: true,
    reason: 'ok',
  });
  assert.deepEqual(haptics.rumble(1, 0.4, 0.5, 50), { ok: true, reason: 'ok' });
  time = 2060; // pad 1 expired, pad 0 still active
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(pad0.calls.at(-1).op, 'reset');
  assert.notEqual(pad1.calls.at(-1).op, 'reset');
});

test('E5-07 swg_haptics_rumble drives haptics.mjs Module.SWGHAPTICS end-to-end', async () => {
  let time = 1000;
  const pad0 = makePad();
  const pad1 = makePad({ withReset: false });
  const pad2 = makePad({
    playResult: () => Promise.reject(new Error('permission denied')),
    resetResult: () => Promise.reject(new Error('reset denied')),
  });
  const pads = [pad0.pad, pad1.pad, pad2.pad, null];

  const Module = {};
  const haptics = createHapticsController({ getGamepads: () => pads, now: () => time });
  haptics.bindModuleHaptics(Module);
  const lib = loadE507Library(Module);

  // Normal dual-rumble update on slot 1 (left/strong=0.75, right/weak=0.25, lease=100ms).
  assert.equal(lib.swg_haptics_rumble(1, 0.25, 0.75, 100), 1);
  assert.deepEqual(pad1.calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 100, strongMagnitude: 0.75, weakMagnitude: 0.25 },
  });

  // Pad 0 clamping & NaN/Inf sanitization through both E5-07 and haptics.mjs.
  assert.equal(lib.swg_haptics_rumble(0, 2.5, -0.5, 99999), 1);
  assert.deepEqual(pad0.calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: MAX_HAPTIC_DURATION_MS, strongMagnitude: 0, weakMagnitude: 1 },
  });

  // E5-07 maps non-finite floats (NaN, +/-Infinity) to 0 before calling haptics.mjs.
  assert.equal(lib.swg_haptics_rumble(0, Number.NaN, Infinity, -50), 1);
  assert.deepEqual(pad0.calls[1], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  // Zero motors force durationMs to 0 and clear active tracking for pad 0.
  assert.equal(lib.swg_haptics_rumble(0, 0.5, 0.5, 500), 1);
  assert.equal(lib.swg_haptics_rumble(0, 0, 0, 500), 1);
  assert.deepEqual(pad0.calls.at(-1), {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  // Out-of-range indices rejected by E5-07 before reaching haptics.mjs.
  const pad0CountBefore = pad0.calls.length;
  assert.equal(lib.swg_haptics_rumble(-1, 0.5, 0.5, 100), 0);
  assert.equal(lib.swg_haptics_rumble(4, 0.5, 0.5, 100), 0);
  assert.equal(lib.swg_haptics_rumble(Number.NaN, 0.5, 0.5, 100), 0);
  assert.equal(lib.swg_haptics_rumble(Infinity, 0.5, 0.5, 100), 0);
  assert.equal(pad0.calls.length, pad0CountBefore);

  // Pad 2 rejected promise is swallowed safely.
  assert.equal(lib.swg_haptics_rumble(2, 0.3, 0.4, 200), 1);
  await new Promise(resolve => setImmediate(resolve));

  // Fractional duration passed through E5-07 is truncated via `durationMs | 0`.
  assert.equal(lib.swg_haptics_rumble(0, 0.2, 0.2, 120.9), 1);
  assert.equal(pad0.calls.at(-1).params.duration, 120);

  // Expiry & stopAll: advance past pad 1 (100ms) while pad 0 (120ms) and pad 2 (200ms) are still active.
  time = 1105;
  assert.deepEqual(Module.SWGHAPTICS.stopAll(), { ok: true, stopped: 2 });
  assert.equal(pad0.calls.at(-1).op, 'reset');
  assert.equal(pad2.calls.at(-1).op, 'reset');
  assert.equal(pad1.calls.length, 1); // expired; no zero playEffect fallback sent
  await new Promise(resolve => setImmediate(resolve));
});

test('E5-07 swg_haptics_rumble with pad without reset uses zero playEffect fallback on stopAll', () => {
  const pad0 = makePad({ withReset: false });
  const Module = {};
  const haptics = createHapticsController({ getGamepads: () => [pad0.pad], now: () => 500 });
  haptics.bindModuleHaptics(Module);
  const lib = loadE507Library(Module);

  assert.equal(lib.swg_haptics_rumble(0, 0.4, 0.8, 300), 1);
  assert.deepEqual(Module.SWGHAPTICS.stopAll(), { ok: true, stopped: 1 });
  assert.deepEqual(pad0.calls.at(-1), {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });
});

test('E5-07 shim returns 0 when haptics.mjs returns { ok: false, reason }', () => {
  const unsupported = makePad({ effects: ['trigger-rumble'] });
  const throwing = makePad({
    playResult: () => {
      throw new Error('boom');
    },
  });
  const Module = {};
  const haptics = createHapticsController({ getGamepads: () => [null, unsupported.pad, throwing.pad] });
  haptics.bindModuleHaptics(Module);
  const lib = loadE507Library(Module);

  // Layer A correctly reports failure objects for missing, unsupported, and throwing pads.
  assert.deepEqual(Module.SWGHAPTICS.rumble(0, 0.5, 0.5, 100), { ok: false, reason: 'no-gamepad' });
  assert.deepEqual(Module.SWGHAPTICS.rumble(1, 0.5, 0.5, 100), { ok: false, reason: 'unsupported' });
  assert.deepEqual(Module.SWGHAPTICS.rumble(2, 0.5, 0.5, 100), { ok: false, reason: 'play-error' });
  assert.equal(unsupported.calls.length, 0);

  // E5-07 shim inspects res.ok and returns 0 so XInputHaptics enters its 2.0s reconnect backoff.
  assert.equal(lib.swg_haptics_rumble(0, 0.5, 0.5, 100), 0);
  assert.equal(lib.swg_haptics_rumble(1, 0.5, 0.5, 100), 0);
  assert.equal(lib.swg_haptics_rumble(2, 0.5, 0.5, 100), 0);
  assert.equal(unsupported.calls.length, 0);
});
