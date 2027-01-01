import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';
import { landmarks, paintingPath } from '../public/paintings.js';
import { nativeLoadingArt } from '../public/splash.js';

// Keep image completion under test control. An incoming scene can supersede
// an image before it decodes, even when both trips use the same illustration.
function page(t, embedded = false) {
  const images = [];
  let selection;
  const host = new EventTarget();
  const frame = embedded ? { inert: true, getAttribute: () => null } : null;
  const element = () => Object.assign(new EventTarget(), {
    children: [], dataset: {}, classList: { toggle() {} }, focus() {}, setAttribute() {},
    removeAttribute(name) { delete this[name]; },
    append(...nodes) { for (const node of nodes) { this.children.push(node); if (typeof node !== 'string') node.parentNode = this; } },
    replaceChildren() { for (const child of this.children) if (typeof child !== 'string') child.parentNode = null; this.children = []; },
    getContext() { return null; },
  });
  const layer = element(), label = element(), title = element(), progress = element(), button = element();
  const panel = Object.assign(element(), {
    hidden: true,
    querySelector: selector => ({ '.arrival-art': layer, span: label, strong: title, progress, button })[selector],
  });
  const elements = { arrival: panel, canvas: element(), draw: element(), status: element() };
  const doc = panel.ownerDocument = Object.assign(new EventTarget(), {
    defaultView: { frameElement: frame }, createElement: element,
    getElementById: key => elements[key] ?? null,
  });
  const globals = {
    document: doc, Image: class { constructor() { images.push(this); } },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(node) { if (node === frame) selection = this.fn; }
      disconnect() { if (this.fn === selection) selection = undefined; }
    },
    addEventListener: host.addEventListener.bind(host),
    removeEventListener: host.removeEventListener.bind(host),
    SWG_TEST_BOOT_WITHOUT_ARCHIVES: true, crossOriginIsolated: true,
    __swgBootTelemetry: undefined, __swgScreenSnapshot: undefined,
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  return { doc, panel, layer, title, progress, button, images, host,
    select(active) { frame.inert = !active; selection?.(); } };
}

function stubClient(t) {
  const cfg = { ready: true, edition: 'source', entry: 'arrival-test.mjs', present: 'draw',
    profileNamespace: 'swg-v1-source-0123456789ab', cfgs: ['client.cfg'], args: ['--'], bootId: '1'.repeat(32) };
  const stub = 'export default options => ({ ...options, FS:{ mkdir(){}, chdir(){}, writeFile(){}, readFile(){throw Error("none")} }, callMain(){} })';
  const hooks = registerHooks({
    resolve: (url, context, next) => url === '/native/' + cfg.entry
      ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) } : next(url, context),
  });
  t.after(() => hooks.deregister());
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    assert.equal(url, '/native/cfg/client.cfg');
    return new Response('[Client]\n');
  });
  t.mock.method(console, 'warn', () => {});
}

test('only a loading page shows a destination, with the accepted coordinates overriding the roster planet', async t => {
  const { doc, panel, layer, title, progress, button, images } = page(t);
  stubClient(t);
  const client = await boot(doc);
  const notify = client.SWG_LOADING_ART;
  assert.equal(typeof notify, 'function');
  notify('destination', 'terrain/tatooine.trn', 3460, -4768);
  assert.equal(images.length, 0);
  notify('show', 'naboo');
  notify('end');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(images.length, 0, 'a completed load cannot start a late image request');
  notify('show', 'naboo');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(images[0].src, '/splashes/naboo.jpg');
  notify('destination', 'terrain/tatooine.trn', 3460, -4768);
  images[0].onload();
  assert.equal(panel.hidden, true);
  assert.equal(images[1].src, '/splashes/mos-eisley.jpg');
  images[1].onload();
  assert.equal(title.textContent, 'Mos Eisley');
  assert.equal(panel.hidden, false);
  notify('progress', 72);
  assert.equal(progress.value, 72);
  notify('progress', 100);
  assert.equal(images.length, 2, 'preload progress must not restart the artwork');
  assert.equal(panel.hidden, false, 'preload completion is not scene readiness');
  notify('hide');
  assert.equal(panel.hidden, true);
  assert.equal(layer.children.length, 0);
  notify('show', 'tatooine');
  assert.equal(images[2].src, images[1].src, 'a dialog preserves the real arrival point');
  images[2].onload();
  button.dispatchEvent(new Event('click'));
  assert.equal(panel.hidden, true);
  notify('progress', 98);
  assert.equal(images.length, 3);
  notify('end');
  notify('show', 'tatooine');
  assert.equal(images[3].src, '/spaceport.png');
  notify('end');
  images[3].onload();
  assert.equal(panel.hidden, true);
  notify('destination', 'terrain/dungeon1.trn', 750, 252);
  notify('show', 'dungeon1');
  assert.equal(images[4].src, '/splashes/corvette.jpg');
  images[4].onload();
  assert.equal(panel.hidden, false);
  notify('destination', 'terrain/unknown.trn', 0, 0);
  assert.equal(panel.hidden, true);
  assert.equal(images.length, 5);
  client.onExit(0);
});

test('a city replaces the planet only when ready, and a different planet clears it immediately', t => {
  const { panel, title, layer, images } = page(t);
  const life = new AbortController();
  const render = nativeLoadingArt(panel, life.signal);
  render({ scene: 'naboo' }, -1);
  images[0].onload();
  render({ scene: 'terrain/naboo.trn', position: [-5568, 8, 0] }, 20);
  assert.equal(panel.hidden, false);
  assert.equal(title.textContent, 'Naboo');
  assert.equal(panel.querySelector('span').textContent, 'Loading');
  assert.equal(layer.children[0], images[0]);
  images[1].onload();
  assert.equal(title.textContent, 'Lake Retreat · Lake House');
  assert.equal(panel.querySelector('span').textContent, 'Loading · Naboo');
  assert.equal(layer.children[0], images[1]);
  assert.equal(layer.children.length, 2, 'one image and its animation canvas');
  render({ scene: 'rori', position: [5318, 0, 5680] }, 33);
  assert.equal(panel.hidden, true);
  assert.equal(layer.children.length, 0);
  life.abort();
  images[2].onload();
  assert.equal(panel.hidden, true);
});

test('covered shared clients and hidden tabs keep the latest destination without running a painting', t => {
  const { doc, panel, layer, images, select } = page(t, true);
  const life = new AbortController();
  const render = nativeLoadingArt(panel, life.signal);
  render({ scene: 'corellia' }, -1);
  render({ scene: 'naboo', position: [-5568, 0, 0] }, 40);
  assert.equal(images.length, 0);
  select(true);
  assert.equal(images[0].src, '/splashes/lake-retreat.jpg');
  images[0].onload();
  assert.equal(panel.dataset.painting, 'lake-retreat');
  select(false);
  assert.equal(layer.children.length, 0);
  render({ scene: 'rori', position: [5318, 0, 5680] }, 10);
  doc.hidden = true;
  select(true);
  assert.equal(images.length, 1);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(images[1].src, '/splashes/restuss.jpg');
  life.abort();
  images[1].onload();
  assert.equal(panel.hidden, true);
  assert.equal(layer.children.length, 0);
});

test('roster shorthand and numbered copies resolve the same landmarks as the server terrain', t => {
  const { panel, images } = page(t);
  const life = new AbortController();
  const render = nativeLoadingArt(panel, life.signal);
  render({ scene: 'yavin' }, -1);
  assert.equal(images.at(-1).src, '/splashes/yavin4.jpg');
  render({ scene: 'terrain/yavin4_3.trn', position: [-6925, 17, -5707] }, 20);
  assert.equal(images.at(-1).src, '/splashes/yavin4-labor-outpost.jpg');
  render({ scene: 'terrain/dungeon1_17.trn', position: [750, 0, 252] }, 55);
  assert.equal(images.at(-1).src, '/splashes/corvette.jpg');
  render({ scene: 'IG-88' }, 76);
  assert.equal(images.at(-1).src, '/splashes/ig-88.jpg');
  life.abort();
});

test('all named ground destinations use the existing gallery, including overlapping city and POI radii', t => {
  const { panel, images } = page(t);
  const lifetime = new AbortController();
  const render = nativeLoadingArt(panel, lifetime.signal);
  for (const [zone, places] of Object.entries(landmarks)) {
    for (const [key, , x, z] of places) {
      render({ scene: 'terrain/' + zone + '.trn', position: [x, 0, z] }, -1);
      assert.equal(images.at(-1).src, '/' + paintingPath(key));
    }
  }
  lifetime.abort();
});

for (const why of ['exit', 'abort', 'pagehide', 'replacement']) {
  test('native loading art detaches on ' + why, async t => {
    const { doc, panel, layer, images, host } = page(t);
    stubClient(t);
    const client = await boot(doc);
    client.SWG_LOADING_ART('show', 'naboo');
    await new Promise(resolve => setImmediate(resolve));
    images[0].onload();
    assert.equal(panel.hidden, false);
    if (why === 'exit') client.onExit(0);
    if (why === 'abort') client.onAbort('fixture');
    if (why === 'pagehide') host.dispatchEvent(new Event('pagehide'));
    if (why === 'replacement') {
      const next = await boot(doc);
      t.after(() => next.onExit(0));
    }
    assert.equal(panel.hidden, true);
    assert.equal(layer.children.length, 0);
    client.SWG_LOADING_ART('show', 'corellia');
    assert.equal(images.length, 1);
  });
}
