import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeElement(tag = 'div', id = '', opts = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const classList = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    open: false,
    readOnly: false,
    inert: false,
    checked: false,
    value: '',
    valueAsNumber: 1080,
    textContent: '',
    title: '',
    className: '',
    type: '',
    placeholder: '',
    required: false,
    autocomplete: '',
    maxLength: 0,
    scrollTop: 0,
    scrollHeight: 0,
    clientWidth: opts.clientWidth ?? 800,
    clientHeight: opts.clientHeight ?? 600,
    offsetWidth: opts.offsetWidth ?? 120,
    offsetHeight: opts.offsetHeight ?? 40,
    width: opts.width ?? 400,
    height: opts.height ?? 400,
    tabIndex: 0,
    isConnected: true,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
    },
    children: [],
    classList: {
      add: (...c) => c.forEach(x => classList.add(x)),
      remove: (...c) => c.forEach(x => classList.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classList.has(c) : Boolean(force);
        if (on) classList.add(c); else classList.delete(c);
        return on;
      },
      contains: c => classList.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, force) {
      const on = force === undefined ? !attrs.has(k) : Boolean(force);
      if (on) attrs.set(k, ''); else attrs.delete(k);
      return on;
    },
    setCustomValidity() {},
    reportValidity() { return true; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    add(...nodes) { this.children.push(...nodes); },
    reset() { this.value = ''; },
    remove() {},
    select() {},
    addEventListener(type, fn, o) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      o?.signal?.addEventListener('abort', () => {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }, { once: true });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, target: el, ...event };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    focus() { if (el._doc) el._doc.activeElement = el; },
    scrollIntoView() {},
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose?.(); },
    click() {
      if (this.disabled) return;
      if (this.onclick) this.onclick({ detail: 1, target: el, preventDefault() {} });
      this.dispatchEvent('click', { detail: 1 });
    },
    closest() { return null; },
    getBoundingClientRect() { return opts.rect ?? { left: 0, top: 0, width: 400, height: 400 }; },
    getContext(kind) {
      if (kind === '2d') return opts.ctx2d ?? null;
      return opts.webgl ?? null;
    },
    querySelector(sel) {
      if (sel === 'b') return (this._b ??= makeElement('b'));
      if (sel === 'span') return (this._span ??= makeElement('span'));
      if (sel === 'canvas') return this.children.find(c => c.tagName === 'CANVAS') || null;
      if (sel === 'input:checked') return this.children.find(c => c.checked) || null;
      if (sel === '.cancel:not(:disabled)') return this.children.find(c => c.className === 'cancel' && !c.disabled) || null;
      if (sel === 'button') return this.children.find(c => c.tagName === 'BUTTON') || null;
      return null;
    },
    querySelectorAll() { return []; },
    contains(node) { return this === node || this.children.some(c => c.contains?.(node)); },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
  };
  return el;
}

function makeCtx2d() {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    arc() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
  };
}

function withFakeEnv(fn, opts = {}) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    location: globalThis.location,
    history: globalThis.history,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
    devicePixelRatio: globalThis.devicePixelRatio,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
  };
  const elements = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const rafs = new Map();
  let rafSeq = 0;

  const doc = {
    activeElement: null,
    pointerLockElement: null,
    fullscreenEnabled: false,
    body: makeElement('body'),
    documentElement: { dataset: { edition: opts.edition ?? 'historical' } },
    addEventListener(type, fn, o) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
      o?.signal?.addEventListener('abort', () => {
        const arr = docListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }, { once: true });
    },
    getElementById(id) {
      if (!elements.has(id)) {
        const isDialog = ['interaction', 'inventory', 'placement', 'panel', 'folder-dialog'].includes(id);
        const elOpts = opts.elements?.[id] ?? (id === 'place-map' || id === 'radar' ? { ctx2d: makeCtx2d() } : {});
        const el = makeElement(isDialog ? 'dialog' : 'div', id, elOpts);
        if (['radial', 'inspector', 'target-menu', 'target-panel', 'stop-moving', 'conversation-bubbles'].includes(id)) {
          el.hidden = true;
        }
        el._doc = doc;
        elements.set(id, el);
      }
      return elements.get(id);
    },
    createElement(tag) {
      const el = makeElement(tag, '', tag === 'canvas' ? opts.canvas : undefined);
      el._doc = doc;
      return el;
    },
    createElementNS(_ns, tag) {
      const el = makeElement(tag);
      el._doc = doc;
      return el;
    },
    createDocumentFragment() {
      const frag = { children: [], append(...n) { this.children.push(...n); } };
      return frag;
    },
    querySelector(sel) {
      if (sel === '.brand .edition') return doc.getElementById('brand-edition');
      return null;
    },
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    scrollTo() {},
    addEventListener(type, fn, o) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
      o?.signal?.addEventListener('abort', () => {
        const arr = winListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }, { once: true });
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, target: win, ...event };
      for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    },
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = { hash: '', pathname: '/' };
  globalThis.history = { replaceState() {} };
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 720;
  globalThis.devicePixelRatio = 1;
  if (opts.fetch) globalThis.fetch = opts.fetch;
  globalThis.requestAnimationFrame = cb => { const id = ++rafSeq; rafs.set(id, cb); return id; };
  globalThis.cancelAnimationFrame = id => { rafs.delete(id); };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };

  const tickRaf = (ts = 16) => {
    const entries = [...rafs.entries()];
    rafs.clear();
    for (const [, cb] of entries) cb(ts);
  };

  return Promise.resolve()
    .then(() => fn({ doc, win, rafs, tickRaf }))
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    });
}

function makeStubThreeHook() {
  const publicDir = pathToFileURL(resolve(REPO_ROOT, 'public') + '/').href;
  const threeSource = `
export const MathUtils = { clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)) };
export const DoubleSide = 2;
export const SRGBColorSpace = 'srgb';
export const NoColorSpace = '';
export const LinearFilter = 1006;
export const LinearMipmapLinearFilter = 1008;
export const ClampToEdgeWrapping = 1001;
export const RepeatWrapping = 1000;
export const RGBAFormat = 1023;
export const UnsignedByteType = 1009;
export class Color { constructor(c) { this.c = c; } setRGB(r,g,b) { this.r=r; this.g=g; this.b=b; return this; } set() { return this; } }
export class FogExp2 { constructor(c, d) { this.c = c; this.d = d; } }
export class Vector2 { constructor(x=0,y=0){this.x=x;this.y=y;} set(x,y){this.x=x;this.y=y;return this;} copy(v){this.x=v.x;this.y=v.y;return this;} }
export class Vector3 {
  constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  setScalar(s){return this.set(s,s,s);}
  fromArray(a){return this.set(a[0],a[1],a[2]);}
  copy(v){this.x=v.x;this.y=v.y;this.z=v.z;return this;}
  lerp(){return this;}
  normalize(){return this;}
  distanceToSquared(){return 0;}
}
export class Quaternion { setFromUnitVectors(){return this;} set(){return this;} }
export class Matrix4 { set(){return this;} }
export class Raycaster { setFromCamera(){} intersectObjects(){return [];} }
export class Euler { set(){return this;} }
export class Object3D {
  constructor(){this.position=new Vector3();this.rotation=new Euler();this.quaternion=new Quaternion();this.scale=new Vector3(1,1,1);this.matrix=new Matrix4();this.children=[];this.userData={};this.visible=true;this.parent=null;}
  add(...xs){for(const x of xs){if(x){x.parent=this;this.children.push(x);}}return this;}
  remove(x){const i=this.children.indexOf(x);if(i>=0){this.children.splice(i,1);if(x)x.parent=null;}}
  clear(){this.children=[];return this;}
  traverse(fn){fn(this);for(const c of this.children)c?.traverse?.(fn);}
  clone(){return new Object3D();}
}
export class Group extends Object3D {}
export class Scene extends Object3D {}
export class PerspectiveCamera extends Object3D { constructor(){super();} updateProjectionMatrix(){} }
export class DirectionalLight extends Object3D {}
export class HemisphereLight extends Object3D {}
export class AmbientLight extends Object3D {}
export class BufferAttribute { constructor(a,s){this.array=a;this.itemSize=s;this.count=a.length/s;} }
export class Float32BufferAttribute extends BufferAttribute { constructor(a,s){super(new Float32Array(a),s);} }
export class BufferGeometry {
  constructor(){this.attributes={};}
  setAttribute(k,v){this.attributes[k]=v;}
  deleteAttribute(k){delete this.attributes[k];}
  rotateX(){}
  computeVertexNormals(){}
  dispose(){}
}
export class RingGeometry extends BufferGeometry { constructor(){super();this.setAttribute('position',new Float32BufferAttribute([0,0,0],3));} }
export class CircleGeometry extends BufferGeometry { constructor(){super();this.setAttribute('position',new Float32BufferAttribute([0,0,0],3));} }
export class EdgesGeometry extends BufferGeometry {}
export class MeshBasicMaterial { constructor(o={}){Object.assign(this,o);} dispose(){} }
export class MeshLambertMaterial extends MeshBasicMaterial {}
export class LineBasicMaterial extends MeshBasicMaterial {}
export class Mesh extends Object3D { constructor(g,m){super();this.geometry=g;this.material=m;} }
export class LineSegments extends Mesh {}
export class DataTexture { constructor(){this.needsUpdate=false;} dispose(){} }
export class WebGLRenderer {
  constructor(){this.capabilities={getMaxAnisotropy:()=>1,maxTextureSize:2048};}
  setPixelRatio(){}
  setSize(){}
  setDrawingBufferSize(){}
  render(){}
  dispose(){}
  forceContextLoss(){}
}
export default {};
`;
  const stubUrl = 'data:text/javascript;base64,' + Buffer.from(threeSource).toString('base64');
  return registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(publicDir) && specifier === './three.module.js') {
        return { url: stubUrl, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
}

async function importWithStub(relPath, tag) {
  const hook = makeStubThreeHook();
  try {
    return await import(pathToFileURL(resolve(REPO_ROOT, relPath)).href + `?f5677=${tag}`);
  } finally {
    hook.deregister();
  }
}

async function importFromRepo(relPath, tag = '') {
  const publicDir = pathToFileURL(resolve(REPO_ROOT, 'public') + '/').href;
  const target = pathToFileURL(resolve(REPO_ROOT, relPath)).href + (tag ? `?f5677=${tag}` : '');
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(publicDir) && specifier === './three.module.js') {
        const threeUrl = pathToFileURL(resolve(REPO_ROOT, 'node_modules/three/build/three.module.js')).href;
        return { url: threeUrl, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    return await import(target);
  } finally {
    hook.deregister();
  }
}

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

test('placement.js guards malformed lots/circles, stale abort races, confirm.disabled, and closes on abort', async () => {
  const { placementPanel } = await import('../public/placement.js');
  await withFakeEnv(async ({ doc }) => {
    const controller = new AbortController();
    const pending = [];
    const panel = placementPanel({
      signal: controller.signal,
      action: req => new Promise((resolveP, rejectP) => pending.push({ req, resolve: resolveP, reject: rejectP })),
      notice() {},
    });
    panel.open({
      origin: [0, 0, 0],
      range: 64,
      chunk: 8,
      circles: [null, 'bad', [1, 2, -5], [0, 0, 4]],
      lots: [null, [NaN, 0, 1], [1, 2, 2]],
    });
    assert.equal(doc.getElementById('place-confirm').disabled, true);

    // Move pointer (sets hover synchronously) and invoke check via rotate().
    doc.getElementById('place-map').dispatchEvent('pointermove', { clientX: 200, clientY: 200 });
    await flush();
    doc.getElementById('place-rotate').click();
    assert.equal(pending.length, 1);

    // Trigger close on abort.
    controller.abort();
    assert.equal(doc.getElementById('placement').open, false);
    assert.equal(panel.active, false);
  });

  // Stale placementCheck rejection after close()+reopen must not clobber new session or lock asking.
  await withFakeEnv(async ({ doc, tickRaf }) => {
    const controller = new AbortController();
    const pending = [];
    const panel = placementPanel({
      signal: controller.signal,
      action: req => new Promise((resolveP, rejectP) => pending.push({ req, resolve: resolveP, reject: rejectP })),
      notice() {},
    });
    const session = { origin: [0, 0, 0], range: 64, chunk: 8, circles: [], lots: [] };
    panel.open(session);
    doc.getElementById('place-map').dispatchEvent('pointermove', { clientX: 200, clientY: 200 });
    tickRaf(16);
    assert.equal(pending.length, 1);

    // Close and reopen before the first check settles.
    panel.close(false);
    panel.open(session);
    doc.getElementById('place-status').textContent = 'fresh';
    pending[0].reject(new Error('range'));
    await flush();
    assert.equal(doc.getElementById('place-status').textContent, 'fresh');

    // New check must NOT be blocked by stale asking flag.
    doc.getElementById('place-map').dispatchEvent('pointermove', { clientX: 220, clientY: 220 });
    tickRaf(32);
    assert.equal(pending.length, 2);
    pending[1].resolve({ ok: true, at: [1, 0, 1], lots: [null, [0, 0, 1, false]] });
    await flush();
    assert.equal(doc.getElementById('place-confirm').disabled, false);

    // Resetting result to nullish via failed check disables confirm again.
    doc.getElementById('place-map').dispatchEvent('pointermove', { clientX: 240, clientY: 240 });
    tickRaf(48);
    assert.equal(pending.length, 3);
    pending[2].reject(new Error('boom'));
    await flush();
    assert.equal(doc.getElementById('place-confirm').disabled, true);
    controller.abort();
  });
});

test('panels.js ignores null/non-object button entries on draw() and dismiss()', async () => {
  const { panels } = await import('../public/panels.js');
  await withFakeEnv(async ({ doc }) => {
    const controller = new AbortController();
    const sent = [];
    const ui = panels({
      signal: controller.signal,
      preview: false,
      pause() {},
      action: async req => { sent.push(req); },
    });
    assert.doesNotThrow(() => {
      ui.receive({
        type: 'window',
        slot: 'terminal',
        token: 1,
        layout: 'message',
        title: 'Safe',
        prompt: 'Body',
        buttons: [null, 'bad', { label: 'Cancel', event: 9, role: 'cancel' }],
      });
    });
    assert.equal(doc.getElementById('interaction-actions').children.length, 1);
    doc.getElementById('interaction-close').dispatchEvent('click');
    await flush();
    assert.equal(sent.at(-1)?.kind, 'pageEvent');
    assert.equal(sent.at(-1)?.event, 9);
    controller.abort();
  });
});

test('radial.js guards malformed entries, NaN anchors, and keydown before show()', async () => {
  const { branches, radial } = await import('../public/radial.js');
  assert.deepEqual(branches(null, 0, 0), []);
  const opts = branches([null, 'bad', { item: 1, parent: 0, label: 'Ok', action: 'examine' }], 0, -2);
  assert.equal(opts.length, 1);
  assert.equal(opts[0].label, 'Ok');

  await withFakeEnv(async ({ doc }) => {
    const menu = radial({
      ui: (el, type, fn) => el.addEventListener(type, fn),
      dispatch() {},
    });
    assert.doesNotThrow(() => doc.getElementById('radial').dispatchEvent('keydown', { key: 'Escape', code: 'Escape' }));
    menu.show({ name: 'Unit' }, { x: NaN, y: Infinity });
    assert.equal(doc.getElementById('radial').style.left, undefined);
    assert.doesNotThrow(() => menu.update(null, false));
    assert.doesNotThrow(() => menu.update({ status: 'live', entries: [null, { item: 2, parent: 0, label: 'Inspect', action: 'examine' }] }, false));
  });
});

test('targeting.js and conversation.js guard null entities, NaN placePlate, and detached offset sizes', async () => {
  const { placePlate } = await import('../public/targeting.js');
  const { speakerActor, conversationBubbles } = await import('../public/conversation.js');
  const placed = [];
  assert.equal(placePlate(placed, NaN, 50, 40, 20), undefined);
  assert.equal(placePlate(placed, 100, 50, -5, 20), undefined);
  assert.equal(placed.length, 0);

  assert.equal(speakerActor(null, { id: 'a', life: 1 }), undefined);
  assert.equal(speakerActor(new Map([['a', {}]]), { id: 'a', life: 1 }), undefined);

  await withFakeEnv(async ({ doc }) => {
    const controller = new AbortController();
    const bubbles = conversationBubbles({
      signal: controller.signal,
      reply() {},
      end() {},
      leaveRange() {},
    });
    assert.doesNotThrow(() => bubbles.show(null));
    bubbles.show({ speaker: { id: 'npc', life: 1 }, title: undefined, prompt: 'Hi', choices: [] });
    doc.getElementById('npc-speech').offsetWidth = NaN;
    doc.getElementById('npc-speech').offsetHeight = undefined;
    const bounds = bubbles.position({ x: 400, y: 300, radius: 30, width: 800, height: 600 });
    assert.equal(Array.isArray(bounds), true);
    assert.doesNotMatch(String(doc.getElementById('npc-speech').style.transform), /NaN/);
    controller.abort();
  });
});

test('packing.js, inventory.js, controls.js, and preview-dialogues.js reject null entries safely', async () => {
  const { contents, pathTo, wornModel, withOutfitLayers, destinations, changePack } = await import('../public/packing.js');
  const { gesture } = await import('../public/controls.js');
  const { previewDialogues } = await import('../public/preview-dialogues.js');

  const dirty = {
    revision: 1,
    bag: { capacity: 10 },
    outfits: { none: 'base' },
    outfitLayers: { basic: [] },
    items: [null, 'bad', { key: 'a', name: 'Med', kind: 'Supplies', parent: 'bag', volume: 1 }],
  };
  assert.equal(contents(dirty, 'bag').length, 1);
  assert.equal(pathTo(dirty, 'bag').length, 1);
  assert.equal(wornModel(dirty), 'base');
  assert.equal(wornModel({ items: null }), undefined);
  assert.equal(withOutfitLayers(dirty).items.length, 1);
  assert.equal(destinations(dirty, dirty.items[2]).length, 0);
  assert.equal(destinations({ items: null }, { parent: 'bag' }).length, 0);
  assert.match(changePack(dirty, 'bad').error, /Select/);

  const g = gesture();
  assert.equal(g.begin(null), false);
  assert.equal(g.move(null), undefined);
  assert.equal(g.release(null), undefined);

  const act = previewDialogues(() => {});
  assert.throws(() => act(null), /invalidResponse/);
});

test('visual-profile.js and world-sky.js guard NaN/Infinity and null inputs', async () => {
  const { projectView } = await import('../public/visual-profile.js');
  const { environmentFrame } = await import('../public/world-sky.js');

  const cam = {
    fov: 71,
    aspect: 1,
    position: { x: 1, y: 2, z: 3, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { set(x, y) { this.x = x; this.y = y; } },
    updateProjectionMatrix() {},
  };
  projectView(cam, 1.5, null);
  assert.equal(cam.fov, 71);
  projectView(cam, NaN, null);
  assert.equal(cam.aspect, 1);

  // Huge elapsed time must not yield NaN via Infinity % cycle.
  const env = { cycle: 100, seconds: 1e308, locked: false };
  const rgba = new Uint8Array(10240);
  assert.equal(environmentFrame(env, rgba, 1e308), undefined);
});

test('world.js openLetter stale rejection does not clear a newer letter timeout, and client.js guards malformed roster', async () => {
  const { enterWorld } = await importFromRepo('public/world.js', 'world');
  await withFakeEnv(async ({ doc }) => {
    let streamCtrl;
    const reqs = [];
    const body = new ReadableStream({
      start(c) {
        streamCtrl = c;
        c.enqueue(new TextEncoder().encode(
          JSON.stringify({ type: 'state', phase: 'ready', scene: 'terrain/naboo.trn', position: [0, 0, 0] }) + '\n' +
          JSON.stringify({ type: 'letter', id: 1, header: true, subject: 'A', from: 'One', time: 1 }) + '\n' +
          JSON.stringify({ type: 'letter', id: 2, header: true, subject: 'B', from: 'Two', time: 2 }) + '\n',
        ));
      },
    });
    globalThis.fetch = (url) => {
      if (url === '/api/action') {
        return new Promise((resolveP, rejectP) => reqs.push({ resolve: resolveP, reject: rejectP }));
      }
      return Promise.resolve(new Response(body, { status: 200, headers: { 'X-World-Session': 'tok' } }));
    };
    const done = enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'G' },
      preview: false,
      username: 'u',
      target: {},
      onReturn() {},
    });
    await flush();
    await flush();
    const items = doc.getElementById('letters').children;
    assert.equal(items.length, 2);
    // Open letter B (index 0, sorted desc by time), then letter A (index 1).
    items[0].onclick();
    items[1].onclick();
    await flush();
    assert.equal(reqs.length, 2);
    // Stale rejection for B must NOT overwrite A's text.
    reqs[0].reject(new Error('network'));
    await flush();
    assert.equal(doc.getElementById('letter-text').textContent, 'Loading message…');
    reqs[1].resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
    streamCtrl.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'end', reason: 'loggedOut' }) + '\n'));
    streamCtrl.close();
    await done;
  });

  // client.js guards malformed galaxies/characters arrays and refresh without signedIn.
  await withFakeEnv(async ({ doc }) => {
    doc.getElementById('roster').hidden = true;
    doc.getElementById('login-host').value = '127.0.0.1';
    doc.getElementById('login-port').value = '44453';
    doc.getElementById('account').value = 'pilot';
    await import(pathToFileURL(resolve(REPO_ROOT, 'public/client.js')).href + '?f5677=client');
    await flush();
    await flush();
    assert.doesNotThrow(() => doc.getElementById('refresh').onclick());
    assert.equal(doc.getElementById('roster').hidden, true);
    doc.getElementById('credentials').onsubmit({ preventDefault() {} });
    await flush();
    await flush();
    assert.equal(doc.getElementById('roster').hidden, false);
    assert.match(doc.getElementById('summary').textContent, /1 character/);
  }, {
    fetch: (url) => {
      if (url === '/api/target') {
        return Promise.resolve(new Response(JSON.stringify({ host: '', port: '' }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (url === '/api/game-files') {
        return Promise.resolve(new Response(JSON.stringify({ ready: true, folder: 'SWG', count: 1, archives: 1, edition: 'historical' }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (url === '/api/login') {
        return Promise.resolve(new Response(JSON.stringify({
          maxCharacters: NaN,
          galaxies: [null, { id: 1, name: 'Aurora', status: 'Online' }],
          characters: [null, { name: 'Pilot', id: '1', galaxyId: 1, type: 'Normal', species: 'Human', template: 1 }],
        }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      throw new Error('Unexpected fetch: ' + url);
    },
  });
});

test('viewport.js guards NaN poses, malformed rooms/triangles, non-object preview JSON, and NaN prop matrices', async () => {
  const { viewport } = await importWithStub('public/viewport.js', 'fuzz');
  const room0 = {
    index: 0,
    name: 'Room 0',
    model: null,
    links: [1],
    triangles: [null, [-2, 0, -2, 2, 0, -2, 2, 0, 2], [-2, 0, -2, 2, 0, 2, -2, 0, 2]],
    props: [],
  };
  const room1 = {
    index: 1,
    name: 'Room 1',
    model: null,
    links: [0],
    triangles: [[-2, 0, 2, 2, 0, 2, 2, 0, 8], [-2, 0, 2, 2, 0, 8, -2, 0, 8]],
    props: [],
  };
  await withFakeEnv(async ({ doc, win, tickRaf }) => {
    const controller = new AbortController();
    try {
      const view = viewport({
        signal: controller.signal,
        preview: true,
        bubbles: { update() {} },
        errors: { clock: 'clock', noFloor: 'noFloor' },
      });
      view.phase('ready');
      // Malformed view events must not throw.
      view.receive({ type: 'view', area: 'Bad', rooms: null, pose: null });
      view.receive({
        type: 'view',
        area: 'Start',
        rooms: [null, room0, room1],
        pose: { room: 0, position: [0, 0, 1.85], yaw: NaN, speed: NaN },
        objects: [null, 'bad'],
        walkable: true,
      });
      await flush();
      // NaN pose must be ignored so coordinates do not poison.
      const beforeCoords = doc.getElementById('coordinates').textContent;
      view.receive({ type: 'pose', pose: { room: 0, position: [NaN, 0, 0], yaw: 0, speed: NaN } });
      assert.equal(doc.getElementById('coordinates').textContent, beforeCoords);

      // Non-object /api/preview JSON response reports failure cleanly.
      win.dispatchEvent('keydown', { key: 'w', code: 'KeyW' });
      tickRaf(100);
      tickRaf(200);
      await flush();
      await flush();
      assert.equal(doc.getElementById('scene-notice').textContent, 'Could not load the next room.');
    } finally {
      controller.abort();
    }
  }, {
    canvas: { webgl: { getContextAttributes: () => ({ antialias: false }) } },
    fetch: () => Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })),
  });
});
