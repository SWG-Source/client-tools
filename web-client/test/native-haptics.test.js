import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHapticsController, MAX_HAPTIC_DURATION_MS } from '../public/native/haptics.mjs';
import { createNativeApp } from '../lib/native-app.js';
import { boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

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

test('rumble clamps magnitudes to [0, 1] and duration to [0, 5000]', () => {
  let time = 1000;
  const { pad, calls } = makePad();
  const haptics = createHapticsController({ getGamepads: () => [pad], now: () => time });

  assert.deepEqual(
    haptics.rumble({ weakMagnitude: 2.5, strongMagnitude: 1.8, durationMs: 99999, index: 0 }),
    { ok: true, reason: 'ok' }
  );
  assert.deepEqual(calls[0], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: MAX_HAPTIC_DURATION_MS, strongMagnitude: 1, weakMagnitude: 1 },
  });

  assert.deepEqual(
    haptics.rumble({ weakMagnitude: -0.4, strongMagnitude: Number.NaN, durationMs: -50, index: 0 }),
    { ok: true, reason: 'ok' }
  );
  assert.deepEqual(calls[1], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });

  assert.deepEqual(
    haptics.rumble({ weakMagnitude: 0.25, strongMagnitude: 0.75, durationMs: 120.4, index: 0 }),
    { ok: true, reason: 'ok' }
  );
  assert.deepEqual(calls[2], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 120, strongMagnitude: 0.75, weakMagnitude: 0.25 },
  });

  assert.deepEqual(
    haptics.rumble({ weakMagnitude: Infinity, strongMagnitude: -Infinity, durationMs: Infinity, index: 0 }),
    { ok: true, reason: 'ok' }
  );
  assert.deepEqual(calls[3], {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 5000, strongMagnitude: 0, weakMagnitude: 1 },
  });
});

test('supports modern effects[] and legacy actuator.type detection', () => {
  const modern = makePad({ effects: ['trigger-rumble', 'dual-rumble'] });
  const legacy = makePad({ effects: undefined, type: 'dual-rumble' });
  const triggerOnly = makePad({ effects: ['trigger-rumble'] });
  const emptyEffects = makePad({ effects: [] });
  const noType = makePad({ effects: undefined, type: undefined });

  const haptics = createHapticsController({
    getGamepads: () => [modern.pad, legacy.pad, triggerOnly.pad, emptyEffects.pad, noType.pad],
  });

  assert.equal(haptics.isSupported(), true);
  assert.equal(haptics.isSupported(0), true);
  assert.equal(haptics.isSupported(1), true);
  assert.equal(haptics.isSupported(2), false);
  assert.equal(haptics.isSupported(3), false);
  assert.equal(haptics.isSupported(4), false);
  assert.equal(haptics.isSupported(9), false);
  assert.equal(haptics.isSupported(-1), false);

  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.4, durationMs: 80, index: 1 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(legacy.calls.length, 1);

  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.4, durationMs: 80, index: 2 }), {
    ok: false,
    reason: 'unsupported',
  });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.4, durationMs: 80, index: 3 }), {
    ok: false,
    reason: 'unsupported',
  });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.4, durationMs: 80, index: 4 }), {
    ok: false,
    reason: 'unsupported',
  });
});

test('auto-selects first supported pad when index is omitted and reports missing/invalid states', () => {
  const unsupported = makePad({ effects: ['trigger-rumble'] });
  const supported = makePad({ effects: ['dual-rumble'] });
  const haptics = createHapticsController({
    getGamepads: () => [null, unsupported.pad, supported.pad],
  });

  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.2, durationMs: 100 }), {
    ok: true,
    reason: 'ok',
  });
  assert.equal(unsupported.calls.length, 0);
  assert.equal(supported.calls.length, 1);

  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, durationMs: 100, index: 0 }), {
    ok: false,
    reason: 'no-gamepad',
  });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, durationMs: 100, index: -1 }), {
    ok: false,
    reason: 'invalid-index',
  });
  assert.deepEqual(haptics.rumble({ weakMagnitude: 0.5, durationMs: 100, index: 1.5 }), {
    ok: false,
    reason: 'invalid-index',
  });

  const empty = createHapticsController({ getGamepads: () => [] });
  assert.equal(empty.isSupported(), false);
  assert.deepEqual(empty.rumble({ weakMagnitude: 0.5, durationMs: 100 }), {
    ok: false,
    reason: 'no-gamepad',
  });

  const noActuator = createHapticsController({ getGamepads: () => [{ connected: true }] });
  assert.deepEqual(noActuator.rumble({ weakMagnitude: 0.5, durationMs: 100 }), {
    ok: false,
    reason: 'no-actuator',
  });
  assert.deepEqual(noActuator.rumble({ weakMagnitude: 0.5, durationMs: 100, index: 0 }), {
    ok: false,
    reason: 'no-actuator',
  });

  const onlyUnsupported = createHapticsController({ getGamepads: () => [unsupported.pad] });
  assert.deepEqual(onlyUnsupported.rumble({ weakMagnitude: 0.5, durationMs: 100 }), {
    ok: false,
    reason: 'unsupported',
  });
});

test('stopAll resets active actuators, falls back to zero playEffect without reset, and skips expired/disconnected pads', () => {
  let time = 1000;
  const withReset = makePad({ withReset: true });
  const withoutReset = makePad({ withReset: false });
  const disconnected = makePad({ withReset: true });
  const expired = makePad({ withReset: true });
  const pads = [withReset.pad, withoutReset.pad, disconnected.pad, expired.pad];

  const haptics = createHapticsController({ getGamepads: () => pads, now: () => time });

  haptics.rumble({ weakMagnitude: 0.5, strongMagnitude: 0.5, durationMs: 500, index: 0 });
  haptics.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.6, durationMs: 500, index: 1 });
  haptics.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.3, durationMs: 500, index: 2 });
  haptics.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.2, durationMs: 100, index: 3 });

  // Disconnect pad 2 and advance past pad 3's duration.
  pads[2] = null;
  time = 1200;

  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 2 });
  assert.equal(withReset.calls.at(-1).op, 'reset');
  assert.deepEqual(withoutReset.calls.at(-1), {
    op: 'playEffect',
    effect: 'dual-rumble',
    params: { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 },
  });
  assert.equal(disconnected.calls.some(c => c.op === 'reset'), false);
  assert.equal(expired.calls.some(c => c.op === 'reset'), false);

  // Second stopAll is a no-op because active list was cleared.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
});

test('handles rejected promises and synchronous errors safely', async () => {
  const throwing = makePad({
    playResult: () => { throw new Error('boom'); },
    resetResult: () => { throw new Error('reset boom'); },
  });
  const resetThrowing = makePad({
    resetResult: () => { throw new Error('reset boom'); },
  });
  const rejecting = makePad({
    playResult: () => Promise.reject(new Error('permission denied')),
    resetResult: () => Promise.reject(new Error('reset denied')),
  });
  const throwingGetter = createHapticsController({
    getGamepads: () => { throw new Error('not allowed'); },
  });

  assert.equal(throwingGetter.isSupported(), false);
  assert.deepEqual(throwingGetter.rumble({ weakMagnitude: 1, durationMs: 100 }), {
    ok: false,
    reason: 'no-gamepad',
  });

  const h1 = createHapticsController({ getGamepads: () => [throwing.pad] });
  assert.deepEqual(h1.rumble({ weakMagnitude: 1, durationMs: 100, index: 0 }), {
    ok: false,
    reason: 'play-error',
  });

  const hResetThrow = createHapticsController({ getGamepads: () => [resetThrowing.pad] });
  assert.deepEqual(hResetThrow.rumble({ weakMagnitude: 1, durationMs: 100, index: 0 }), {
    ok: true,
    reason: 'ok',
  });
  assert.deepEqual(hResetThrow.stopAll(), { ok: true, stopped: 0 });

  const h2 = createHapticsController({ getGamepads: () => [rejecting.pad] });
  assert.deepEqual(h2.rumble({ weakMagnitude: 1, durationMs: 100, index: 0 }), {
    ok: true,
    reason: 'ok',
  });
  assert.deepEqual(h2.stopAll(), { ok: true, stopped: 1 });
  // Flush microtasks to verify no unhandled rejections occur.
  await new Promise(resolve => setImmediate(resolve));
});

test('default getGamepads reads globalThis.navigator.getGamepads safely', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    const { pad, calls } = makePad();
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { getGamepads: () => [pad] },
    });
    const haptics = createHapticsController();
    assert.equal(haptics.isSupported(0), true);
    assert.deepEqual(haptics.rumble({ weakMagnitude: 0.2, strongMagnitude: 0.9, durationMs: 150, index: 0 }), {
      ok: true,
      reason: 'ok',
    });
    assert.equal(calls.length, 1);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {},
    });
    assert.equal(haptics.isSupported(), false);
    assert.deepEqual(haptics.rumble({ weakMagnitude: 0.2, durationMs: 150 }), {
      ok: false,
      reason: 'no-gamepad',
    });
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
});

test('bindModuleHaptics attaches Module.SWGHAPTICS with rumble, stopAll, and isSupported', () => {
  const { pad, calls } = makePad();
  const haptics = createHapticsController({ getGamepads: () => [pad] });
  assert.equal(haptics.bindModuleHaptics(null), null);

  const Module = {};
  const attached = haptics.bindModuleHaptics(Module);
  assert.equal(Module.SWGHAPTICS, attached);
  assert.deepEqual(Object.keys(Module.SWGHAPTICS).sort(), ['isSupported', 'rumble', 'stopAll']);
  assert.equal(Module.SWGHAPTICS.isSupported(0), true);
  assert.deepEqual(Module.SWGHAPTICS.rumble({ weakMagnitude: 0.1, strongMagnitude: 0.6, durationMs: 250, index: 0 }), {
    ok: true,
    reason: 'ok',
  });
  assert.deepEqual(Module.SWGHAPTICS.stopAll(), { ok: true, stopped: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].op, 'reset');
});

test('native-app serves /native/native-haptics.mjs from OWN map with isolation headers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'swg-haptics-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app'), gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  // Shadow file in appDir must not override OWN map.
  writeFileSync(join(appDir, 'native-haptics.mjs'), 'export const shadowed = true;\n');
  const toc = Buffer.alloc(64);
  writeFileSync(join(gameDir, 'sku0.toc'), toc);
  const pins = JSON.stringify([{
    name: 'sku0.toc', role: 'stock', priority: 0, bytes: 64, head: 64,
    sha256: createHash('sha256').update(toc).digest('hex'),
  }]);
  const route = createNativeApp({ appDir, pins, game: { status: () => ({ ready: true, folder: gameDir, edition: 'historical' }) } });

  const result = { headers: null, body: '' };
  await route(
    {
      url: '/native/native-haptics.mjs',
      method: 'GET',
      headers: { host: '127.0.0.1:99' },
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 99 },
    },
    {
      writeHead: (status, headers) => { result.status = status; result.headers = headers; },
      end: data => { result.body = data.toString(); },
    }
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers['Content-Type'], 'text/javascript');
  assert.equal(result.headers['Cross-Origin-Embedder-Policy'], 'require-corp');
  assert.match(result.body, /export function createHapticsController/);
  assert.doesNotMatch(result.body, /shadowed = true/);
});

test('boot attaches Module.SWGHAPTICS before Module.callMain and stops on exit/abort', async t => {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;
    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav);
    else delete globalThis.navigator;
    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;
    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;
  });
  globalThis.crossOriginIsolated = true;
  const { pad, calls } = makePad();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { getGamepads: () => [pad] },
  });

  const entry = 'haptics-boot-fixture.mjs';
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      const source = [
        'export default options => ({',
        '  options,',
        '  FS: { mkdir() {}, chdir() {} },',
        '  callMain() { this.hapticsAtMain = this.SWGHAPTICS; },',
        '});',
      ].join('\n');
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
  t.mock.method(console, 'warn', () => {});

  const status = { hidden: false, classList: { toggle(_, on) { status.error = on; } } };
  const canvas = { focus() {} };
  const draw = {};
  const config = {
    ready: true, entry, present: 'canvas', bootId: 'b'.repeat(32), edition: 'historical',
    cfgs: [], args: ['--'], profileNamespace: 'swg-v1-historical-123456789abc',
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(config));
  try {
    const mod = await boot({ getElementById: id => ({ canvas, draw, status })[id] });
    assert.ok(mod.hapticsAtMain, 'SWGHAPTICS must be attached before callMain');
    assert.equal(mod.hapticsAtMain, mod.SWGHAPTICS);
    assert.equal(mod.SWGHAPTICS.isSupported(0), true);
    assert.deepEqual(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.5, durationMs: 300, index: 0 }), {
      ok: true,
      reason: 'ok',
    });
    mod.options.onExit(0);
    assert.equal(calls.at(-1).op, 'reset');

    assert.deepEqual(mod.SWGHAPTICS.rumble({ weakMagnitude: 0.3, strongMagnitude: 0.3, durationMs: 300, index: 0 }), {
      ok: true,
      reason: 'ok',
    });
    mod.options.onAbort('fatal');
    assert.equal(calls.at(-1).op, 'reset');
  } finally {
    fetchMock.mock.restore();
  }
});
