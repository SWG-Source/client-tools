import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const css = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');

test('native page keeps the input canvas and stage in one viewport', () => {
  assert.match(css, /html, body \{[^}]*overflow: clip;/);
  assert.match(css, /body \{[^}]*flex-direction: column;/);
  assert.match(css, /#stage \{[^}]*width: 100%;[^}]*height: 100vh;[^}]*min-height: 0;/);
  assert.match(css, /#canvas \{[^}]*inset: 0;[^}]*width: 100%;[^}]*height: 100%;/);
  assert.match(css, /#status \{[^}]*overflow: auto;/);
});

test('status leaves layout before focus and startup, returns on exit and abort', async t => {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  globalThis.crossOriginIsolated = true;
  const entry = 'viewport-fixture.mjs';
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      const source = 'export default options => ({options, FS:{mkdir(){},chdir(){}},callMain(){}})';
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
  t.mock.method(console, 'warn', () => {});
  for (const present of ['canvas', 'draw']) {
    const status = { hidden: false, classList: { toggle(_, on) { status.error = on; } } };
    const canvas = { focus() { assert.equal(status.hidden, true); canvas.focused = true; } };
    const draw = {};
    const config = { ready: true, entry, present, bootId: 'a'.repeat(32), edition: 'historical', cfgs: [], args: ['--'],
      profileNamespace: 'swg-v1-historical-123456789abc' };
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(config));
    const label = {};
    const startup = { hidden: true, removeAttribute(key) { if (key === 'hidden') this.hidden = false; }, querySelector: selector => selector === '[role="status"]' ? label : null };
    const client = await boot({ getElementById: id => ({ canvas, draw, status, startup })[id] });
    const { options } = client;
    fetch.mock.restore();
    assert.ok(canvas.focused && draw.hidden && status.hidden);
    assert.equal(options.canvas, present === 'draw' ? draw : canvas);
    if (present === 'draw') {
      assert.equal(startup.hidden, false);
      assert.equal(label.textContent, 'Preparing the first frame…');
      client.swgScreen = { active: true, displayMs: 0, id: 1, shown: 0, failed: 0, width: 3840, height: 2160 };
      // Direct presentation posts dimensions before the periodic shown count.
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    assert.equal(startup.hidden, true);
    options.onExit(0);
    assert.ok(!status.hidden && !status.error);
    status.hidden = true;
    options.onAbort('test stop');
    assert.ok(!status.hidden && status.error);
    assert.match(status.textContent, /test stop/);
  }
});
