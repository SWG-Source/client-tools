import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

test('boot-only mode identifies missing archives and rejects broken bindings', async t => {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  globalThis.crossOriginIsolated = true;
  const entry = 'adapter-fixture.mjs';
  const source = `
    export const api = {}, calls = [];
    export default options => ({
      ...api, options, FS: { mkdir() {}, chdir() {} },
      callMain() { calls.push('main'); },
    });
  `;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
  const { api, calls } = await import('/native/' + entry);
  const config = { ready: true, entry, present: 'draw', bootId: '1'.repeat(32), cfgs: [], args: ['--'],
    edition: 'historical', profileNamespace: 'swg-v1-historical-123456789abc', archives: true };
  const file = { name: 'sample.toc', id: 'a'.repeat(32), bytes: 120, priority: 0 };
  let manifest = { version: 1, edition: config.edition, files: [file] };
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.endsWith('config.json') ? config : manifest));
  const warnings = [];
  t.mock.method(console, 'warn', text => warnings.push(text));
  const status = { classList: { toggle() {} } };
  const doc = { getElementById: id => id === 'status' ? status : { focus() {} } };
  for (const pattern of [/no game archive adapter/, /No game archive catalog/]) {
    const m = await boot(doc);
    assert.deepEqual(calls.splice(0), ['main']);
    assert.match(warnings.shift(), pattern);
    assert.match(doc.title, /archives unavailable/);
    assert.ok(status.hidden);
    m.options.onExit(0);
    assert.match(status.textContent, pattern);
    config.archives = false;
    doc.title = 'SWG';
  }
  config.archives = true;
  api._swg_archive_count = () => 0;
  await assert.rejects(boot(doc), /incomplete/);
  Object.assign(api, { _malloc: () => 16n, _free() {}, HEAPU8: new Uint8Array(512),
    _swg_archive_add: () => 1, _swg_archive_seal: () => 0 });
  await assert.rejects(boot(doc), /seal/);
  api._swg_archive_seal = () => 1;
  await boot(doc);
  manifest = null;
  await assert.rejects(boot(doc), /empty/);
  assert.deepEqual(calls, ['main']);
  assert.equal(doc.title, 'SWG');
  assert.deepEqual(warnings, []);
});
