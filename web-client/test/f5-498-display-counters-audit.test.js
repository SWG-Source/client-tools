import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import * as bootModule from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const { boot, screenSnapshot } = bootModule;

const VALID = {
  active: true,
  displayMs: 4,
  id: 1,
  shown: 0,
  failed: 0,
  width: 0,
  height: 0,
};

const EXPECTED_KEYS = ['active', 'displayMs', 'failed', 'height', 'id', 'shown', 'width'];
const NUMERIC_COUNT_KEYS = ['id', 'shown', 'failed', 'width', 'height'];
const ALL_NUMERIC_KEYS = ['displayMs', ...NUMERIC_COUNT_KEYS];

let fixtureId = 0;

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'historical';
  return {
    ready: true,
    bootId: 'b'.repeat(32),
    edition,
    entry: `f5-498-fixture-${++fixtureId}.mjs`,
    present: overrides.present ?? 'draw',
    cfgs: [],
    args: ['--'],
    profileNamespace: `swg-v1-${edition}-0123456789ab`,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: false,
    ...overrides,
  };
}

function makeDom() {
  const status = {
    hidden: false,
    textContent: '',
    classList: {
      toggle(name, on) {
        if (name === 'error') status.error = Boolean(on);
      },
    },
  };
  const canvas = { focused: false, focus() { canvas.focused = true; } };
  const draw = { hidden: false };
  const doc = {
    title: '',
    getElementById: id => ({ status, canvas, draw })[id] ?? null,
  };
  return { doc, status, canvas, draw };
}

function saveGlobals(t, names) {
  const saved = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertValidSnapshot(snap) {
  assert.ok(snap && typeof snap === 'object');
  assert.ok(Object.isFrozen(snap));
  assert.equal(Object.getPrototypeOf(snap), Object.prototype);
  assert.deepEqual(Object.keys(snap).sort(), EXPECTED_KEYS);
  assert.deepEqual(Object.getOwnPropertySymbols(snap), []);
  assert.equal(typeof snap.active, 'boolean');
  for (const key of ALL_NUMERIC_KEYS) {
    const val = snap[key];
    assert.equal(typeof val, 'number', `expected number for ${key}`);
    assert.ok(Number.isSafeInteger(val), `expected safe integer for ${key}, got ${val}`);
    assert.ok(val >= 0, `expected non-negative ${key}, got ${val}`);
    assert.equal(Object.is(val, -0), false, `unexpected -0 for ${key}`);
  }
}

test('screenSnapshot returns frozen, exact-schema, detached copies and rounds displayMs safely', () => {
  const sym = Symbol('private');
  const source = {
    ...VALID,
    displayMs: 3.93,
    error: 'private diagnostic string',
    buffer: new Uint8Array([1, 2, 3]),
    [sym]: 'secret',
    detach() { throw new Error('must not call detach'); },
  };
  const mod = { swgScreen: source };
  const first = screenSnapshot(mod);
  assertValidSnapshot(first);
  assert.deepEqual(first, VALID);
  assert.throws(() => { first.shown = 999; }, TypeError);

  source.active = false;
  source.shown = 12;
  source.failed = 2;
  source.width = 3840;
  source.height = 2160;
  source.displayMs = 0.5;
  const second = screenSnapshot(mod);
  assertValidSnapshot(second);
  assert.deepEqual(second, {
    active: false,
    displayMs: 1,
    id: 1,
    shown: 12,
    failed: 2,
    width: 3840,
    height: 2160,
  });
  assert.deepEqual(first, VALID);

  mod.swgScreen = { ...VALID, id: 2, displayMs: Number.EPSILON };
  const third = screenSnapshot(mod);
  assertValidSnapshot(third);
  assert.equal(third.id, 2);
  assert.equal(third.displayMs, 0);

  mod.swgScreen = { ...VALID, displayMs: Number.MAX_SAFE_INTEGER };
  const maxSnap = screenSnapshot(mod);
  assertValidSnapshot(maxSnap);
  assert.equal(maxSnap.displayMs, Number.MAX_SAFE_INTEGER);
});

test('screenSnapshot rejects missing, primitive, overflowing, and ill-typed fields and normalizes -0', () => {
  for (const mod of [
    undefined, null, false, true, 0, 123, 'str', Symbol('x'), 1n,
    {}, { swgScreen: null }, { swgScreen: undefined }, { swgScreen: false },
    { swgScreen: 123 }, { swgScreen: 'abc' }, { swgScreen: Symbol('s') },
    { swgScreen: Object.create(VALID) }, Object.create({ swgScreen: VALID }),
  ]) {
    assert.equal(screenSnapshot(mod), null);
  }

  for (const key of Object.keys(VALID)) {
    for (const bad of [
      undefined, null, -1, -0.0001, NaN, Infinity, -Infinity,
      '0', '1', '', 1n, {}, [], new Number(0), new Boolean(true),
      Symbol('x'), () => 0, Number.MAX_SAFE_INTEGER + 1, 1e308, Number.MAX_VALUE,
    ]) {
      assert.equal(screenSnapshot({ swgScreen: { ...VALID, [key]: bad } }), null, `${key}=${String(bad)}`);
    }
  }

  for (const key of NUMERIC_COUNT_KEYS) {
    assert.equal(screenSnapshot({ swgScreen: { ...VALID, [key]: 0.5 } }), null);
    assert.equal(screenSnapshot({ swgScreen: { ...VALID, [key]: -0.5 } }), null);
    assert.equal(screenSnapshot({ swgScreen: { ...VALID, [key]: true } }), null);
  }
  assert.equal(screenSnapshot({ swgScreen: { ...VALID, active: 1 } }), null);
  assert.equal(screenSnapshot({ swgScreen: { ...VALID, active: 0 } }), null);
  assert.equal(screenSnapshot({ swgScreen: { ...VALID, displayMs: Number.MAX_SAFE_INTEGER + 0.6 } }), null);

  for (const key of ALL_NUMERIC_KEYS) {
    const snap = screenSnapshot({ swgScreen: { ...VALID, [key]: -0 } });
    assertValidSnapshot(snap);
    assert.equal(Object.is(snap[key], 0), true, `expected +0 for ${key}`);
  }
});

test('screenSnapshot resists Object.prototype.value and setter pollution and never invokes accessors', t => {
  t.after(() => {
    delete Object.prototype.value;
    for (const key of ['swgScreen', ...Object.keys(VALID)]) delete Object.prototype[key];
  });

  let getterCalls = 0;
  const throwingAccessor = {
    __proto__: null,
    configurable: true,
    enumerable: true,
    get() {
      getterCalls++;
      throw new Error('accessor must not run');
    },
  };

  // Polluted Object.prototype.value must not supply values for accessor descriptors.
  Object.defineProperty(Object.prototype, 'value', {
    configurable: true,
    writable: true,
    value: VALID,
  });
  const modWithAccessor = Object.defineProperty({}, 'swgScreen', throwingAccessor);
  assert.equal(screenSnapshot(modWithAccessor), null);

  Object.prototype.value = 42;
  for (const key of Object.keys(VALID)) {
    const state = { ...VALID };
    Object.defineProperty(state, key, throwingAccessor);
    assert.equal(screenSnapshot({ swgScreen: state }), null, `accessor ${key}`);
  }
  delete Object.prototype.value;

  // Polluted Object.prototype setters must neither throw nor capture counter values.
  const leaked = [];
  for (const key of EXPECTED_KEYS) {
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      set(v) { leaked.push([key, v]); },
    });
  }
  const snap = screenSnapshot({ swgScreen: { ...VALID, shown: 7, failed: 3 } });
  assertValidSnapshot(snap);
  assert.equal(snap.shown, 7);
  assert.equal(snap.failed, 3);
  assert.deepEqual(leaked, []);
  assert.equal(getterCalls, 0);
});

test('screenSnapshot tolerates proxies, frozen/sealed states, and throwing unrelated getters', () => {
  const { proxy, revoke } = Proxy.revocable({ swgScreen: VALID }, {});
  revoke();
  assert.equal(screenSnapshot(proxy), null);

  const throwingProxy = new Proxy({}, {
    getOwnPropertyDescriptor() { throw new Error('trap boom'); },
  });
  assert.equal(screenSnapshot(throwingProxy), null);
  assert.equal(screenSnapshot({ swgScreen: throwingProxy }), null);

  const frozen = Object.freeze({ ...VALID, width: 1920, height: 1080 });
  const sealed = Object.seal({ ...VALID, shown: 4 });
  assert.equal(screenSnapshot({ swgScreen: frozen }).width, 1920);
  assert.equal(screenSnapshot({ swgScreen: sealed }).shown, 4);

  let unrelatedReads = 0;
  const noisy = { ...VALID };
  for (const extra of ['error', 'buffer', 'detach', 'context']) {
    Object.defineProperty(noisy, extra, {
      enumerable: true,
      get() { unrelatedReads++; throw new Error('unrelated getter'); },
    });
  }
  assertValidSnapshot(screenSnapshot({ swgScreen: noisy }));
  assert.equal(unrelatedReads, 0);
});

test('boot() wires __swgScreenSnapshot safely across draw, canvas, active=false, failure, and concurrent restarts', async t => {
  saveGlobals(t, ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']);
  t.after(() => { delete Object.prototype.get; });
  globalThis.crossOriginIsolated = true;
  t.mock.method(console, 'warn', () => {});

  const modules = new Map();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith('/native/f5-498-fixture-')) return next(specifier, context);
      const entry = specifier.slice('/native/'.length);
      const code = `
        export default async options => {
          const factory = globalThis.__f5498Factories.get(${JSON.stringify(entry)});
          return factory(options);
        };
      `;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) };
    },
  });
  saveGlobals(t, ['__f5498Factories']);
  globalThis.__f5498Factories = modules;
  t.after(() => hooks.deregister());

  // Polluted Object.prototype.get must not block Object.defineProperty(globalThis, '__swgScreenSnapshot', ...).
  // Use a plain fake Response while polluted so undici internals do not trip over Object.prototype.get.
  const cfgDraw = makeConfig({ present: 'draw' });
  let drawInstance;
  modules.set(cfgDraw.entry, options => {
    drawInstance = { options, FS: { mkdir() {}, chdir() {} }, callMain() {} };
    return drawInstance;
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => cfgDraw,
  }));
  Object.defineProperty(Object.prototype, 'get', {
    __proto__: null,
    configurable: true,
    value() { throw new Error('polluted descriptor getter'); },
  });
  try {
    await boot(makeDom().doc);
  } finally {
    delete Object.prototype.get;
  }

  const desc = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  assert.ok(desc);
  assert.equal(typeof desc.value, 'function');
  assert.equal(desc.configurable, true);
  assert.equal(desc.writable, false);
  assert.equal(desc.enumerable, false);
  assert.equal(globalThis.__swgScreenSnapshot(), null);

  drawInstance.swgScreen = { ...VALID, id: 1, shown: 10, displayMs: 12.4 };
  assert.deepEqual(globalThis.__swgScreenSnapshot(), { ...VALID, id: 1, shown: 10, displayMs: 12 });
  drawInstance.swgScreen.active = false;
  drawInstance.swgScreen.failed = 1;
  drawInstance.options.onExit(0);
  assert.equal(globalThis.__swgScreenSnapshot().active, false);
  assert.equal(globalThis.__swgScreenSnapshot().failed, 1);

  // 2. canvas launch resets reader to null even if Module.swgScreen is attached.
  const cfgCanvas = makeConfig({ present: 'canvas' });
  let canvasInstance;
  modules.set(cfgCanvas.entry, options => {
    canvasInstance = { options, swgScreen: { ...VALID, id: 9 }, FS: { mkdir() {}, chdir() {} }, callMain() {} };
    return canvasInstance;
  });
  fetchMock.mock.mockImplementation(async () => Response.json(cfgCanvas));
  await boot(makeDom().doc);
  assert.equal(globalThis.__swgScreenSnapshot(), null);

  // 3. Concurrent boot race (same launch config): stale slow boot finishing late must not overwrite newer launch reader.
  const cfgRace = makeConfig({ present: 'draw' });
  let callNum = 0;
  let releaseSlow;
  let slowInstance;
  let fastInstance;
  modules.set(cfgRace.entry, options => {
    const n = ++callNum;
    if (n === 1) {
      return new Promise(resolve => {
        releaseSlow = () => {
          slowInstance = { options, swgScreen: { ...VALID, id: 77 }, FS: { mkdir() {}, chdir() {} }, callMain() {} };
          resolve(slowInstance);
        };
      });
    }
    fastInstance = { options, swgScreen: { ...VALID, id: 88 }, FS: { mkdir() {}, chdir() {} }, callMain() {} };
    return fastInstance;
  });
  fetchMock.mock.mockImplementation(async () => Response.json(cfgRace));
  const slowPromise = boot(makeDom().doc);
  for (let i = 0; i < 20 && !releaseSlow; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof releaseSlow, 'function');
  await boot(makeDom().doc);
  assert.equal(globalThis.__swgScreenSnapshot()?.id, 88);
  releaseSlow();
  await slowPromise;
  assert.equal(globalThis.__swgScreenSnapshot()?.id, 88);

  // 4. Failed boot after prior draw launch clears reader back to null.
  const cfgFail = makeConfig({ present: 'draw' });
  modules.set(cfgFail.entry, () => { throw new Error('init boom'); });
  fetchMock.mock.mockImplementation(async () => Response.json(cfgFail));
  await assert.rejects(() => boot(makeDom().doc), /init boom/);
  assert.equal(globalThis.__swgScreenSnapshot(), null);
});

test('boot() ignores non-configurable globalThis.__swgScreenSnapshot without failing launch', () => {
  const bootUrl = new URL('../public/native/boot.mjs', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    import { boot } from ${JSON.stringify(bootUrl)};
    globalThis.crossOriginIsolated = true;
    globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;
    const locked = () => 'locked';
    Object.defineProperty(globalThis, '__swgScreenSnapshot', { value: locked, configurable: false, writable: false });
    const cfg = {
      ready: true, bootId: 'c'.repeat(32), edition: 'historical', entry: 'f5-498-locked.mjs',
      present: 'draw', cfgs: [], args: ['--'], profileNamespace: 'swg-v1-historical-0123456789ab',
      udp: 'ws://127.0.0.1:41002/udp', archives: false,
    };
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier !== '/native/' + cfg.entry) return next(specifier, context);
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export default () => ({ FS: { mkdir() {}, chdir() {} }, callMain() {} });'),
        };
      },
    });
    const origWarn = console.warn;
    console.warn = () => {};
    globalThis.fetch = async () => Response.json(cfg);
    try {
      const status = { hidden: false, textContent: '', classList: { toggle() {} } };
      const canvas = { focus() {} };
      const draw = { hidden: false };
      await boot({ title: '', getElementById: id => ({ status, canvas, draw })[id] ?? null });
      assert.equal(globalThis.__swgScreenSnapshot, locked);
      assert.equal(globalThis.__swgScreenSnapshot(), 'locked');
    } finally {
      console.warn = origWarn;
      hooks.deregister();
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    stdio: 'pipe',
    cwd: fileURLToPath(new URL('../', import.meta.url)),
  });
});

test('seeded fuzz: 2000 random counter shapes satisfy strict schema or return null', () => {
  const rng = mulberry32(0x0cdf648);
  const badPool = [
    undefined, null, -1, -0, 0, 0.5, 1.5, NaN, Infinity, -Infinity,
    true, false, '5', '', {}, [], 1n, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1e308,
  ];
  const keys = Object.keys(VALID);
  let validCount = 0;
  let nullCount = 0;

  for (let i = 0; i < 2000; i++) {
    const state = {
      active: rng() < 0.8 ? rng() < 0.5 : badPool[Math.floor(rng() * badPool.length)],
      displayMs: rng() < 0.8 ? rng() * 50000 : badPool[Math.floor(rng() * badPool.length)],
      id: rng() < 0.85 ? Math.floor(rng() * 100) : badPool[Math.floor(rng() * badPool.length)],
      shown: rng() < 0.85 ? Math.floor(rng() * 100000) : badPool[Math.floor(rng() * badPool.length)],
      failed: rng() < 0.85 ? Math.floor(rng() * 1000) : badPool[Math.floor(rng() * badPool.length)],
      width: rng() < 0.85 ? Math.floor(rng() * 7680) : badPool[Math.floor(rng() * badPool.length)],
      height: rng() < 0.85 ? Math.floor(rng() * 4320) : badPool[Math.floor(rng() * badPool.length)],
      extra: 'never-exposed',
    };
    if (rng() < 0.05) delete state[keys[Math.floor(rng() * keys.length)]];
    const snap = screenSnapshot({ swgScreen: state });
    if (snap === null) nullCount++;
    else {
      validCount++;
      assertValidSnapshot(snap);
    }
  }
  assert.ok(validCount > 500, `expected substantial valid coverage, got ${validCount}`);
  assert.ok(nullCount > 500, `expected substantial null coverage, got ${nullCount}`);
});

test('docs/ARCHITECTURE-64BIT.md and docs/NATIVE-MODULES.md match public/native/boot.mjs byte size and export count', () => {
  const bootBytes = statSync(new URL('../public/native/boot.mjs', import.meta.url)).size.toLocaleString('en-US');
  const exportCount = Object.keys(bootModule).length;
  const arch = readFileSync(new URL('../docs/ARCHITECTURE-64BIT.md', import.meta.url), 'utf8');
  const mods = readFileSync(new URL('../docs/NATIVE-MODULES.md', import.meta.url), 'utf8');

  const archLine = arch.split('\n').find(line => line.includes('`public/native/boot.mjs` |'));
  assert.ok(archLine, 'missing boot.mjs row in docs/ARCHITECTURE-64BIT.md');
  assert.ok(archLine.includes(`${bootBytes} B`), `expected ${bootBytes} B in ${archLine}`);
  assert.ok(archLine.includes(`| ${exportCount} |`), `expected ${exportCount} exports in ${archLine}`);

  assert.ok(mods.includes(`- **Exports (${exportCount}):**`), `expected Exports (${exportCount}) in docs/NATIVE-MODULES.md`);
  assert.ok(mods.includes('`screenSnapshot`'), 'expected screenSnapshot in docs/NATIVE-MODULES.md');
  assert.ok(mods.includes('test/native-screen-stats.test.js'), 'expected native-screen-stats.test.js in docs/NATIVE-MODULES.md');
});
