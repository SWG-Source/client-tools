import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const REPO_ROOT = process.env.F5_552_REPO
  ? resolve(process.env.F5_552_REPO)
  : resolve(fileURLToPath(new URL('..', import.meta.url)));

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
    clientWidth: 800,
    clientHeight: 600,
    tabIndex: 0,
    isConnected: true,
    dataset: {},
    style: {},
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
    listenerCount(type) {
      return (listeners.get(type) || []).length;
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
    getBoundingClientRect() { return opts.rect ?? { left: 0, top: 0, width: 800, height: 600 }; },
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
      return null;
    },
    querySelectorAll() { return []; },
    contains(node) { return this === node || this.children.some(c => c.contains?.(node)); },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
  };
  return el;
}

function withFakeEnv(fn, opts = {}) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    location: globalThis.location,
    history: globalThis.history,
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
        const el = makeElement(isDialog ? 'dialog' : 'div', id, opts.elements?.[id]);
        if (['radial', 'inspector', 'target-menu', 'target-panel', 'stop-moving'].includes(id)) {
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
    listenerCount(type) {
      return (winListeners.get(type) || []).length;
    },
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = { hash: '', pathname: '/' };
  globalThis.history = { replaceState() {} };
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

async function importFromRepo(relPath, tag = '') {
  const publicDir = pathToFileURL(resolve(REPO_ROOT, 'public') + '/').href;
  const target = pathToFileURL(resolve(REPO_ROOT, relPath)).href + (tag ? `?t=${tag}` : '');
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

const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

// Minimal stub WebGL renderer module so viewport() can step preview controls() without a GPU.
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
export class Color { constructor(c) { this.c = c; } setRGB() { return this; } set() { return this; } }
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

async function importViewportWithStub(tag) {
  const hook = makeStubThreeHook();
  try {
    const mod = await import(pathToFileURL(resolve(REPO_ROOT, 'public/viewport.js')).href + `?stub=${tag}`);
    return mod.viewport;
  } finally {
    hook.deregister();
  }
}

const room0 = {
  index: 0,
  name: 'Room 0',
  model: null,
  links: [1],
  triangles: [[-2, 0, -2, 2, 0, -2, 2, 0, 2], [-2, 0, -2, 2, 0, 2, -2, 0, 2]],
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

test('viewport /api/preview .catch() guards signal.aborted, phase, and sequence (F5-538 note)', async () => {
  const src = await readFile(resolve(REPO_ROOT, 'public/viewport.js'), 'utf8');
  const idx = src.indexOf("fetch('/api/preview'");
  assert.ok(idx > 0);
  const block = src.slice(idx, idx + 1200);
  assert.match(block, /\.catch\(\(\)=>\{\s*if\(signal\.aborted\b/);
  assert.match(block, /phase!=='ready'/);
  assert.match(block, /sequence!==/);

  // Runtime test: superseded /api/preview fetch rejecting after phase('loading') must NOT clobber status.
  const pending = [];
  await withFakeEnv(async ({ doc, win, tickRaf }) => {
    const viewport = await importViewportWithStub('superseded-reject');
    const controller = new AbortController();
    const view = viewport({
      signal: controller.signal,
      preview: true,
      bubbles: { update() {} },
      errors: { clock: 'clock', noFloor: 'noFloor' },
    });
    view.phase('ready');
    view.receive({
      type: 'view',
      area: 'Start',
      rooms: [room0, room1],
      pose: { room: 0, position: [0, 0, 1.85], yaw: 0, speed: 0 },
      objects: [],
      walkable: true,
    });
    await flush();
    await flush();

    // Hold 'w' to walk forward across the portal from room 0 into room 1.
    win.dispatchEvent('keydown', { key: 'w', code: 'KeyW' });
    tickRaf(100);
    tickRaf(200);
    assert.equal(pending.length, 1, 'expected /api/preview fetch when crossing room boundary');

    // Transition to loading before the preview room fetch rejects.
    view.phase('loading');
    assert.equal(doc.getElementById('scene-notice').textContent, 'Connecting to the scene…');

    pending[0].reject(new Error('network fail'));
    await flush();
    await flush();
    assert.equal(
      doc.getElementById('scene-notice').textContent,
      'Connecting to the scene…',
      'stale /api/preview rejection must not overwrite loading status',
    );
    controller.abort();
  }, {
    canvas: {
      webgl: { getContextAttributes: () => ({ antialias: false }) },
    },
    fetch: (url, init) => {
      assert.equal(url, '/api/preview');
      return new Promise((resolveP, rejectP) => {
        pending.push({ resolve: resolveP, reject: rejectP, signal: init.signal });
      });
    },
  });
});

test('viewport /api/preview .then() ignores stale room response and restores walking on active failure', async () => {
  // 1) Stale resolve after phase('loading') must not overwrite #room-name.
  let pending = [];
  await withFakeEnv(async ({ doc, win, tickRaf }) => {
    const viewport = await importViewportWithStub('stale-resolve');
    const controller = new AbortController();
    const view = viewport({
      signal: controller.signal,
      preview: true,
      bubbles: { update() {} },
      errors: { clock: 'clock', noFloor: 'noFloor' },
    });
    view.phase('ready');
    view.receive({
      type: 'view',
      area: 'Start',
      rooms: [room0, room1],
      pose: { room: 0, position: [0, 0, 1.85], yaw: 0, speed: 0 },
      objects: [],
      walkable: true,
    });
    await flush();
    await flush();

    win.dispatchEvent('keydown', { key: 'w', code: 'KeyW' });
    tickRaf(100);
    tickRaf(200);
    assert.equal(pending.length, 1);

    view.phase('loading');
    pending[0].resolve(new Response(JSON.stringify({
      area: 'Stale Room 99',
      rooms: [room1],
      objects: [],
      walkable: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await flush();
    await flush();
    assert.equal(doc.getElementById('room-name').textContent, 'Start', 'stale preview response must not enter view()');
    controller.abort();
  }, {
    canvas: { webgl: { getContextAttributes: () => ({ antialias: false }) } },
    fetch: () => new Promise((resolveP, rejectP) => pending.push({ resolve: resolveP, reject: rejectP })),
  });

  // 2) Active (non-aborted, ready, matching sequence) failure DOES restore walking and report status.
  pending = [];
  await withFakeEnv(async ({ doc, win, tickRaf }) => {
    const viewport = await importViewportWithStub('active-failure');
    const controller = new AbortController();
    const view = viewport({
      signal: controller.signal,
      preview: true,
      bubbles: { update() {} },
      errors: { clock: 'clock', noFloor: 'noFloor' },
    });
    view.phase('ready');
    view.receive({
      type: 'view',
      area: 'Start',
      rooms: [room0, room1],
      pose: { room: 0, position: [0, 0, 1.85], yaw: 0, speed: 0 },
      objects: [],
      walkable: true,
    });
    await flush();
    await flush();

    win.dispatchEvent('keydown', { key: 'w', code: 'KeyW' });
    tickRaf(100);
    tickRaf(200);
    assert.equal(pending.length, 1);

    pending[0].reject(new Error('timeout'));
    await flush();
    await flush();
    assert.equal(doc.getElementById('scene-notice').textContent, 'Could not load the next room.');

    // Verify abort after a fresh transition leaves DOM quiet and cancels the fetch signal.
    win.dispatchEvent('keydown', { key: 'w', code: 'KeyW' });
    tickRaf(300);
    assert.equal(pending.length, 1, 'still in room 1 after first step');
    controller.abort();
    assert.equal(pending[0].signal.aborted, true);
  }, {
    canvas: { webgl: { getContextAttributes: () => ({ antialias: false }) } },
    fetch: (_url, init) => new Promise((resolveP, rejectP) => pending.push({ resolve: resolveP, reject: rejectP, signal: init.signal })),
  });
});

test('viewport receive(view) ignores superseded rejection and landscape.step ignores stale rejection', async () => {
  const src = await readFile(resolve(REPO_ROOT, 'public/viewport.js'), 'utf8');
  const receiveIdx = src.indexOf('receive(event)');
  const receiveBlock = src.slice(receiveIdx);
  assert.match(receiveBlock, /const before=sequence;/);
  assert.match(receiveBlock, /const current=landscape;/);
});

test('world.js handles nullish rejection on preview load and leave click without unhandled rejection', async () => {
  const { enterWorld } = await importFromRepo('public/world.js', 'f5-552');

  // 1) Preview post() rejects with null -> must not throw TypeError out of enterWorld().
  await withFakeEnv(async ({ doc }) => {
    await assert.doesNotReject(() => enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'G' },
      preview: true,
      onReturn() {},
    }));
    assert.equal(doc.getElementById('scene-notice').textContent, 'Preview room unavailable. Check the local client data folder.');
  }, {
    fetch: async () => { throw null; },
  });

  // 2) Live leave action rejects with null -> must not cause unhandled rejection; re-enables button.
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    await withFakeEnv(async ({ doc }) => {
      let streamCtrl;
      const body = new ReadableStream({
        start(c) {
          streamCtrl = c;
          c.enqueue(new TextEncoder().encode(
            JSON.stringify({ type: 'state', phase: 'ready', scene: 'terrain/naboo.trn', position: [0, 0, 0] }) + '\n',
          ));
        },
      });
      globalThis.fetch = async url => {
        if (url === '/api/action') throw null;
        return new Response(body, { status: 200, headers: { 'X-World-Session': 'tok' } });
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
      doc.getElementById('leave').click();
      await flush();
      await flush();
      assert.equal(unhandled.length, 0, `unexpected unhandledRejection: ${unhandled[0]}`);
      assert.equal(doc.getElementById('leave').disabled, false);
      assert.equal(doc.getElementById('scene-notice').textContent, 'Logout request unconfirmed. Select Leave world to try again.');
      streamCtrl.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'end', reason: 'loggedOut' }) + '\n'));
      streamCtrl.close();
      await done;
    });
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('client.js aborts in-flight checkConnection() on Sign out / reset() and ignores stale result', async () => {
  let checkCalls = [];
  await withFakeEnv(async ({ doc }) => {
    doc.getElementById('login-host').value = '127.0.0.1';
    doc.getElementById('login-port').value = '44453';
    doc.getElementById('account').value = 'pilot';
    await importFromRepo('public/client.js', 'f5-552');
    await flush();
    await flush();

    // Sign in to populate signedIn and reveal roster.
    doc.getElementById('credentials').onsubmit({ preventDefault() {} });
    await flush();
    await flush();
    assert.equal(doc.getElementById('roster').hidden, false);

    // Open server dialog and start checkConnection().
    doc.getElementById('server').click();
    doc.getElementById('check').click();
    await flush();
    assert.equal(checkCalls.length, 1);

    // Sign out while /api/check is pending.
    doc.getElementById('back').click();
    assert.equal(checkCalls[0].signal?.aborted, true, 'reset() must abort in-flight /api/check request');

    // Simulate user changing target on login screen; late resolution must not flip label to Server online.
    doc.getElementById('server').classList.remove('online');
    doc.getElementById('server-label').textContent = 'Check server';
    checkCalls[0].resolve(new Response(JSON.stringify({ latencyMs: 12 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    await flush();
    await flush();
    assert.equal(doc.getElementById('server').classList.contains('online'), false);
    assert.equal(doc.getElementById('server-label').textContent, 'Check server');
    assert.equal(doc.getElementById('check').textContent, 'Check connection');
  }, {
    fetch: (url, init) => {
      if (url === '/api/target') {
        return Promise.resolve(new Response(JSON.stringify({ host: '', port: '' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      if (url === '/api/game-files') {
        return Promise.resolve(new Response(JSON.stringify({ ready: true, folder: 'SWG', count: 1, archives: 1, edition: 'historical' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      if (url === '/api/login') {
        return Promise.resolve(new Response(JSON.stringify({
          maxCharacters: 8,
          galaxies: [{ id: 1, name: 'Aurora', status: 'Online' }],
          characters: [{ name: 'Pilot', id: '1', galaxyId: 1, type: 'Normal', species: 'Human', template: 1 }],
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      if (url === '/api/check') {
        return new Promise((resolveP, rejectP) => {
          checkCalls.push({ resolve: resolveP, reject: rejectP, signal: init?.signal });
        });
      }
      throw new Error('Unexpected fetch: ' + url);
    },
  });
});

test('target public UI modules do not leak raw error.stack or unguarded error.message to DOM text', async () => {
  for (const rel of ['public/viewport.js', 'public/world.js', 'public/client.js', 'public/panels.js', 'public/examine.js']) {
    const src = await readFile(resolve(REPO_ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /innerHTML\s*=/, `${rel} must not assign innerHTML`);
    assert.doesNotMatch(src, /textContent\s*=\s*[^;\n]*\.stack\b/, `${rel} must not write error.stack to DOM text`);
    assert.doesNotMatch(src, /textContent\s*=\s*(?:err|error)\??\.message\b/, `${rel} must not write raw error.message to DOM text`);
    assert.doesNotMatch(src, /\bnotice\(\s*(?:err|error)\??\.message\b/, `${rel} must not pass raw error.message to notice()`);
    assert.doesNotMatch(src, /\bstatus\(\s*(?:err|error)\??\.message\b/, `${rel} must not pass raw error.message to status()`);
  }
});
