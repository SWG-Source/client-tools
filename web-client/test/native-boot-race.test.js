import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

test('boot rechecks selection before restoration and again before starting the client', async t => {
  const saved = ['crossOriginIsolated', '__swgBootTelemetry', '__swgScreenSnapshot']
    .map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  globalThis.crossOriginIsolated = true;
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  const entry = 'startup-fixture.mjs';
  const source = `
    export const calls = [];
    export default () => {
      const files = new Map();
      return {
        FS: {
          mkdir() {}, chdir() {},
          readdir() { return [...files.keys()]; },
          readFile(path) { return files.get(path.slice(5)); },
          writeFile(path, bytes) { files.set(path.slice(5), bytes); }
        },
        SWGUSERFS: { async attach({ namespace }) { calls.push(namespace); } },
        callMain(args) { calls.push(args); }
      };
    };
  `;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== '/native/' + entry) return next(specifier, context);
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
    },
  });
  t.after(() => hooks.deregister());
  const { calls } = await import('/native/' + entry);
  const status = { classList: { toggle() {} } };
  const doc = { getElementById: id => id === 'status' ? status : { focus() {} } };
  t.mock.method(console, 'warn', () => {});
  const config = { ready: true, edition: 'historical', entry, present: 'canvas',
    profileNamespace: 'swg-v1-historical-123456789abc', cfgs: ['client.cfg'], args: ['--'], bootId: '1'.repeat(32) };
  for (const change of [2, 3, 0]) {
    calls.length = 0;
    let polls = 0;
    const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === '/native/config.json')
        return Response.json(++polls === change ? { ...config, bootId: '2'.repeat(32) } : config);
      assert.equal(url, '/native/cfg/client.cfg');
      assert.equal(init.headers['X-SWG-Boot'], config.bootId);
      return new Response('[Client]');
    });
    if (change) await assert.rejects(boot(doc), /selection changed/);
    else await boot(doc);
    fetch.mock.restore();
    assert.deepEqual(calls, change === 2 ? [] : change === 3 ? [config.profileNamespace] : [config.profileNamespace, config.args]);
  }
});
