// Row 6 (BH-09 / INP-19): detect browser keyboard layout KLID in public/native/boot.mjs
// via ?klid= override, navigator.keyboard.getLayoutMap() (bound, timeout-bounded, never
// leaking timers/rejections), and BCP-47 navigator.languages/language fallback table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import * as bootMod from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const { boot } = bootMod;

const savedPerTest = new WeakMap();   // test -> { config } (current boot's config for the one fetch mock)
async function bootWithEnv(t, { search = '', navigator: nav } = {}) {
  // Save the originals once per test: several boots in one test must not restore each other's
  // stand-ins (after-hooks run first-registered first), or a read-only crossOriginIsolated leaks
  // into later files of a single-process npm test.
  if (!savedPerTest.has(t)) {
    const slot = { config: null };
    savedPerTest.set(t, slot);
    // One fetch mock per test: repeated mocks restore each other first-registered first and leak.
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(slot.config));
    t.after(() => fetchMock.mock.restore());
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'info', () => {});
    const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot', 'location', 'navigator']
      .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    t.after(() => {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete globalThis[k];
      }
    });
  }
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });

  const entry = `klid-fixture-${Math.random().toString(36).slice(2)}.mjs`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      const source = 'export default options => ({ options, FS: { mkdir() {}, chdir() {} }, callMain() {} })';
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());

  const status = { hidden: false, classList: { toggle() {} } };
  const canvas = { focus() {} };
  const draw = {};
  const config = {
    ready: true,
    entry,
    present: 'canvas',
    bootId: 'a'.repeat(32),
    edition: 'historical',
    cfgs: [],
    args: ['--'],
    profileNamespace: 'swg-v1-historical-123456789abc',
  };
  savedPerTest.get(t).config = config;
  const mod = await boot({ location: { hash: '', search }, getElementById: id => ({ canvas, draw, status })[id] });
  return mod.options.SWG_KEYBOARD_LAYOUT;
}

function layoutMap(entries) {
  const m = new Map(Object.entries(entries));
  return { get: k => m.get(k) };
}

test('BH-09/INP-19: boot.mjs keeps exact 10 exports (keyboardLayout stays internal)', () => {
  assert.equal(Object.keys(bootMod).length, 10);
  assert.equal('keyboardLayout' in bootMod, false);
});

test('BH-09/INP-19: valid ?klid= query overrides map and locale, normalized lowercase', async (t) => {
  const klid = await bootWithEnv(t, {
    search: '?klid=0000040C',
    navigator: {
      keyboard: { async getLayoutMap() { return layoutMap({ KeyY: 'z', KeyZ: 'y' }); } },
      languages: ['de-DE'],
    },
  });
  assert.equal(klid, '0000040c');
});

test('BH-09/INP-19: invalid ?klid= falls through to Keyboard Map / locale', async (t) => {
  for (const bad of ['?klid=040c', '?klid=0000040c0', '?klid=0000040g', '?klid=']) {
    const klid = await bootWithEnv(t, {
      search: bad,
      navigator: { languages: ['de-DE'] },
    });
    assert.equal(klid, '00000407', bad);
  }
});

test('BH-09/INP-19: detects AZERTY, QWERTZ, Dvorak, and Colemak from getLayoutMap with bound receiver', async (t) => {
  const azertyKeyboard = {
    async getLayoutMap() {
      if (this !== azertyKeyboard) throw new TypeError('Illegal invocation');
      return layoutMap({ KeyQ: 'a', KeyA: 'q', KeyZ: 'w' });
    },
  };
  assert.equal(await bootWithEnv(t, { navigator: { keyboard: azertyKeyboard } }), '0000040c');
  assert.equal(await bootWithEnv(t, { navigator: { keyboard: { async getLayoutMap() { return layoutMap({ KeyY: 'z', KeyZ: 'y' }); } } } }), '00000407');
  assert.equal(await bootWithEnv(t, { navigator: { keyboard: { async getLayoutMap() { return layoutMap({ KeyQ: "'", KeyW: ',' }); } } } }), '00020409');
  assert.equal(await bootWithEnv(t, { navigator: { keyboard: { async getLayoutMap() { return layoutMap({ KeyE: 'f', KeyR: 'p' }); } }, languages: ['fr-FR'] } }), '00000409');
});

test('BH-09/INP-19: getLayoutMap throw, reject, hang timeout, and malformed map fall back to locale cleanly', async (t) => {
  const rejections = [];
  const onRej = r => rejections.push(r);
  process.on('unhandledRejection', onRej);
  try {
    assert.equal(await bootWithEnv(t, {
      navigator: { keyboard: { getLayoutMap() { throw new Error('denied'); } }, languages: ['fr-FR'] },
    }), '0000040c');
    assert.equal(await bootWithEnv(t, {
      navigator: { keyboard: { getLayoutMap() { return Promise.reject(new Error('nope')); } }, languages: ['fr-FR'] },
    }), '0000040c');
    assert.equal(await bootWithEnv(t, {
      navigator: { keyboard: { getLayoutMap() { return new Promise(() => {}); } }, languages: ['it-IT'] },
    }), '00000410');
    assert.equal(await bootWithEnv(t, {
      navigator: { keyboard: { async getLayoutMap() { return null; } }, languages: ['es-ES'] },
    }), '00000c0a');
    assert.equal(await bootWithEnv(t, {
      navigator: { keyboard: { async getLayoutMap() { return { get() { throw new Error('boom'); } }; } }, languages: ['es-ES'] },
    }), '00000c0a');
    await new Promise(r => setImmediate(r));
    assert.deepEqual(rejections, []);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('BH-09/INP-19: BCP-47 fallback table resolves exact/primary tags, ignores proto keys, and defaults to US', async (t) => {
  const cases = [
    [['fr'], '0000040c'],
    [['de'], '00000407'],
    [['es'], '00000c0a'],
    [['it'], '00000410'],
    [['pt-BR'], '00000416'],
    [['ru'], '00000419'],
    [['pl'], '00000415'],
    [['ja'], '00000411'],
    [['ko'], '00000412'],
    [['zh-CN'], '00000804'],
    [['en-GB'], '00000809'],
    [['en-US', 'fr-FR'], '00000409'],
    [['__proto__', 'constructor', 'de-DE'], '00000407'],
    [['xx-YY'], '00000409'],
  ];
  for (const [languages, expected] of cases) {
    assert.equal(await bootWithEnv(t, { navigator: { languages } }), expected, JSON.stringify(languages));
  }
  assert.equal(await bootWithEnv(t, { navigator: { language: 'ru_RU' } }), '00000419');
  assert.equal(await bootWithEnv(t, { navigator: undefined }), '00000409');
});
