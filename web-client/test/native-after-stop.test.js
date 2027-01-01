// After the client has stopped the browser gets its keys back and the message offers a way on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

for (const how of ['exit', 'crash']) {
  test('after ' + how + ' the browser keys work again and the message offers a reload and the start page', async t => {
    const saved = ['crossOriginIsolated', 'addEventListener', 'removeEventListener', 'document', 'location', '__swgBootTelemetry', '__swgScreenSnapshot'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    t.after(() => { for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
    const set = (k, value) => Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
    const listeners = [];
    set('crossOriginIsolated', true);
    set('addEventListener', (type, fn, capture) => { listeners.push({ type, fn, capture }); });
    set('removeEventListener', (type, fn) => { const i = listeners.findIndex(l => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); });
    let reloads = 0;
    set('location', { search: '', hash: '', reload() { reloads++; } });
    for (const m of ['log', 'warn', 'error']) t.mock.method(console, m, () => {});
    const entry = 'stop-client-' + how + '.mjs';
    const hooks = registerHooks({ resolve: (s, c, next) => s !== '/native/' + entry ? next(s, c) : { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export default o => globalThis.stopClient(o)') } });
    t.after(() => { hooks.deregister(); delete globalThis.stopClient; });
    const was = globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES;
    globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;
    t.after(() => { globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = was; });
    let options;
    globalThis.stopClient = o => { options = o; return { FS: { mkdir() {}, chdir() {}, writeFile() {}, readdir: () => [], readFile() { throw Error('none'); } }, callMain() {} }; };
    t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json({ ready: true, edition: 'historical', entry, present: 'canvas', profileNamespace: 'swg-v1-historical-0123456789ab', cfgs: ['client.cfg'], args: ['--'], bootId: 'a'.repeat(32) });
      if (url === '/native/cfg/client.cfg') return new Response('[Client]\n');
      throw Error('not served');
    });
    const make = () => ({ children: [], setAttribute() {}, append(...c) { this.children.push(...c); }, classList: { toggle() {} } });
    const status = make();
    let unlocked = 0;
    const doc = { title: '', createElement: make, exitPointerLock() { unlocked++; },
      getElementById: id => id === 'status' ? status : id === 'canvas' ? { focus() {}, width: 2560, height: 1440 } : id === 'draw' ? {} : null };
    set('document', doc);
    await boot(doc);
    // The same as the browser: the window's capture listeners in their order, until one ends it.
    const reaches = type => {
      let on = true;
      for (const l of listeners.filter(l => l.type === type && l.capture)) l.fn({ type, stopImmediatePropagation() { on = false; } });
      return on;
    };
    const kept = ['keydown', 'keyup', 'beforeunload'];
    assert.deepEqual(kept.map(reaches), [true, true, true], 'while the game runs it gets every key');
    assert.deepEqual(status.children, []);
    if (how === 'exit') options.onExit(0); else options.onAbort('stopped');
    assert.deepEqual(kept.map(reaches), [false, false, false], 'the stopped client gets none');
    const again = status.children.find(c => c.textContent === 'Reload the page');
    const home = status.children.find(c => c.textContent === 'Start page');
    assert.equal(home?.href, '/');
    again.onclick();
    assert.equal(reloads, 1);
    assert.equal(unlocked, 1);
    // A new start of the client in this page gets the keys again.
    await boot(doc);
    assert.deepEqual(kept.map(reaches), [true, true, true]);
  });
}
