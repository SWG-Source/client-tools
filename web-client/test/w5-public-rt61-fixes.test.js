import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import * as THREE from 'three';
import { prepareRig, createActor } from '../public/rig.js';

async function loadPublicModules() {
  const publicDir = new URL('../public/', import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(publicDir) && specifier === './three.module.js') {
        return { url: import.meta.resolve('three'), shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    const [{ inventoryPanel }, { targeting }, { portrait }] = await Promise.all([
      import('../public/inventory.js'),
      import('../public/targeting.js'),
      import('../public/portrait.js'),
    ]);
    return { inventoryPanel, targeting, portrait };
  } finally {
    hook.deregister();
  }
}

const { inventoryPanel, targeting, portrait } = await loadPublicModules();

function makeEl(tag = 'div', id = '', opts = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const classList = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    open: false,
    inert: false,
    readOnly: false,
    checked: false,
    _value: '',
    get value() { return this._value; },
    set value(v) { this._value = v == null ? '' : String(v); },
    valueAsNumber: 0,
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
    offsetWidth: opts.offsetWidth ?? 60,
    offsetHeight: opts.offsetHeight ?? 20,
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
    appendChild(node) { this.children.push(node); return node; },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    add(...nodes) { this.children.push(...nodes); },
    reset() { this.value = ''; },
    remove() { this.removed = true; },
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
    dispatchEvent(type, event = {}) {
      const ev = { target: el, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    focus() { if (el._doc) el._doc.activeElement = el; },
    scrollIntoView() {},
    showModal() { this.open = true; },
    close() { this.open = false; if (this.onclose) this.onclose(); },
    click() {
      if (this.onclick) this.onclick({ detail: 1 });
      this.dispatchEvent('click', { detail: 1 });
    },
    closest() { return null; },
    getBoundingClientRect() { return opts.rect ?? { left: 0, top: 0, width: 100, height: 30, right: 100, bottom: 30 }; },
    getContext() { return opts.ctx ?? null; },
    querySelector(sel) {
      if (sel === 'span') {
        if (!this._span) this._span = makeEl('span');
        return this._span;
      }
      if (sel === 'input:checked') return this.children.find(c => c.checked) || null;
      if (sel === '[aria-pressed=true]') return this.children.find(c => c.getAttribute?.('aria-pressed') === 'true') || null;
      if (sel === '.telemetry') return el._doc?.getElementById('telemetry') ?? makeEl('div', 'telemetry');
      if (sel === 'canvas') return el._doc?.getElementById('stage-canvas') ?? null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'button') return this.children.filter(c => c.tagName === 'BUTTON');
      if (sel === 'input') return this.children.filter(c => c.tagName === 'INPUT');
      return [];
    },
    contains(node) { return this === node || this.children.some(c => c.contains?.(node)); },
  };
  return el;
}

function withFakeEnv(fn, opts = {}) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    history: globalThis.history,
    fetch: globalThis.fetch,
    devicePixelRatio: globalThis.devicePixelRatio,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
    Option: globalThis.Option,
  };
  const elements = new Map();
  const winListeners = new Map();
  const rafs = new Map();
  const cancelledRafs = [];
  let rafSeq = 0;
  const doc = {
    activeElement: null,
    fullscreenEnabled: false,
    documentElement: { dataset: { edition: opts.edition ?? 'historical' } },
    getElementById(id) {
      if (!elements.has(id)) {
        const isDialog = id === 'interaction' || id === 'inventory' || id === 'panel' || id === 'folder-dialog';
        const el = makeEl(isDialog ? 'dialog' : 'div', id, opts[id]);
        el._doc = doc;
        elements.set(id, el);
      }
      return elements.get(id);
    },
    createElement(tag) {
      const el = makeEl(tag);
      el._doc = doc;
      return el;
    },
    createElementNS(_ns, tag) {
      const el = makeEl(tag);
      el._doc = doc;
      return el;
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
      const ev = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = { hash: '', pathname: '/' };
  globalThis.history = { replaceState() {} };
  globalThis.devicePixelRatio = 1;
  if (opts.fetch) globalThis.fetch = opts.fetch;
  globalThis.requestAnimationFrame = cb => { const id = ++rafSeq; rafs.set(id, cb); return id; };
  globalThis.cancelAnimationFrame = id => { cancelledRafs.push(id); rafs.delete(id); };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  return Promise.resolve()
    .then(() => fn({ doc, win, rafs, cancelledRafs }))
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    });
}

function flush() {
  return new Promise(resolve => setImmediate(resolve));
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('RT-61-01: inventory.js discards stale serverMenu replies after close, reopen, select, or reset', async () => {
  await withFakeEnv(async ({ doc }) => {
    const controller = new AbortController();
    const pending = [];
    const panel = inventoryPanel({
      signal: controller.signal,
      preview: false,
      view: { model: async () => null, previewOutfit() {}, pause() {} },
      character: { name: 'Tester' },
      action: req => {
        const d = deferred();
        pending.push({ req, ...d });
        return d.promise;
      },
    });
    const inv = {
      bag: { capacity: 10 },
      items: [
        { key: 'a', name: 'Item A', kind: 'Supplies', parent: 'bag' },
        { key: 'b', name: 'Item B', kind: 'Supplies', parent: 'bag' },
      ],
    };
    panel.receive({ inventory: inv });
    doc.getElementById('pack-open').click();

    const getActions = () => doc.getElementById('pack-details').children.find(c => c.className === 'gear-actions');
    const clickActions = () => getActions().children.find(b => b.textContent === 'Actions').click();

    // Open menu, close and reopen same item before reply resolves.
    clickActions();
    assert.equal(pending.length, 1);
    doc.getElementById('pack-close').click();
    doc.getElementById('pack-open').click();
    const actionsAfterReopen = getActions();
    const initialCount = actionsAfterReopen.children.length;

    pending[0].resolve({ status: 'live', menu: 1, entries: [{ label: 'Stale', item: 1, action: 'select' }] });
    await flush();
    assert.equal(actionsAfterReopen.children.length, initialCount);
    assert.equal(actionsAfterReopen.children[0].textContent, 'Actions');

    // Start menu request #1, then start menu request #2 for same item; stale #1 must be ignored.
    clickActions();
    const req1 = pending[1];
    panel.receive({ inventory: { ...inv } }); // re-renders and keeps item 'a' selected
    const activeActions = getActions();
    activeActions.children.find(b => b.textContent === 'Actions').click();
    const req2 = pending[2];
    req1.resolve({ status: 'live', menu: 1, entries: [{ label: 'OldMenu', item: 1, action: 'select' }] });
    await flush();
    assert.equal(activeActions.children[0].textContent, 'Asking the server…');
    req2.resolve({ status: 'live', menu: 2, entries: [{ label: 'NewMenu', item: 2, action: 'select' }] });
    await flush();
    assert.equal(activeActions.children[0].textContent, 'NewMenu');

    // Reset invalidates in-flight menu request even if reopened on same item key.
    activeActions.children.find(b => b.textContent === 'Back').click();
    clickActions();
    const req3 = pending[3];
    panel.reset();
    panel.receive({ inventory: inv });
    doc.getElementById('pack-open').click();
    const actionsAfterReset = getActions();
    req3.resolve({ status: 'live', menu: 3, entries: [{ label: 'AfterReset', item: 3, action: 'select' }] });
    await flush();
    assert.equal(actionsAfterReset.children[0].textContent, 'Actions');

    controller.abort();
  });
});

test('RT-61-02: client.js inerts galaxies on refresh, aborts pending auth/file requests, and ignores aborted results', async () => {
  const publicDir = new URL('../public/', import.meta.url).href;
  const worldStub = 'data:text/javascript,export function enterWorld(o){globalThis.__lastEnter=o;}';
  const calls = [];
  let gameFilesCount = 0;
  const fetchMock = (url, opts) => {
    const entry = { url, body: opts?.body ? JSON.parse(opts.body) : undefined, signal: opts?.signal };
    calls.push(entry);
    if (url === '/api/target') {
      return Promise.resolve(new Response(JSON.stringify({ host: '127.0.0.1', port: 44453 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    }
    if (url === '/api/game-files') {
      gameFilesCount++;
      // Let the initial top-level setupFiles('status') settle immediately so import() completes.
      if (gameFilesCount === 1) {
        return Promise.resolve(new Response(JSON.stringify({ ready: false, issue: 'folder' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      }
      const d = deferred();
      entry.deferred = d;
      opts?.signal?.addEventListener('abort', () => d.reject(new DOMException('Aborted', 'AbortError')), { once: true });
      return d.promise;
    }
    if (url === '/api/check' && calls.filter(c => c.url === '/api/check').length === 1) {
      // Let the initial top-level checkConnection() settle immediately.
      return Promise.resolve(new Response(JSON.stringify({ latencyMs: 5 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    }
    if (url === '/api/login' || url === '/api/check') {
      const d = deferred();
      entry.deferred = d;
      opts?.signal?.addEventListener('abort', () => d.reject(new DOMException('Aborted', 'AbortError')), { once: true });
      return d.promise;
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  };

  await withFakeEnv(async ({ doc }) => {
    const hook = registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.startsWith(publicDir) && specifier === './world.js') {
          return { url: worldStub, shortCircuit: true };
        }
        return next(specifier, context);
      },
    });
    try {
      await import('../public/client.js?rt61=' + Date.now());
    } finally {
      hook.deregister();
    }

    const initialFilesCall = calls.find(c => c.url === '/api/game-files');
    assert.ok(initialFilesCall?.signal, 'setupFiles must pass AbortSignal to api(game-files)');

    // Abort in-flight recheck fileRequest via reset(); stale resolution must be ignored.
    doc.getElementById('recheck-folder').click();
    const abortedRecheck = calls.at(-1);
    assert.equal(abortedRecheck.body.action, 'recheck');
    assert.ok(abortedRecheck.signal);
    doc.getElementById('back').click();
    assert.equal(abortedRecheck.signal.aborted, true);
    abortedRecheck.deferred.resolve(new Response(JSON.stringify({ ready: true, folder: 'C:\\SWG', edition: 'historical' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    await flush();
    assert.equal(doc.getElementById('files-label').textContent, 'Checking game files…');

    // Recheck completes normally.
    doc.getElementById('recheck-folder').click();
    const recheckCall = calls.at(-1);
    assert.equal(recheckCall.body.action, 'recheck');
    assert.ok(recheckCall.signal);
    recheckCall.deferred.resolve(new Response(JSON.stringify({ ready: true, folder: 'C:\\SWG', edition: 'historical' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    await flush();
    assert.equal(doc.getElementById('files-label').textContent, 'Game files ready');

    // Sign in to populate roster, then test refresh sets galaxies.inert = true and restores false in finally.
    doc.getElementById('account').value = 'tester';
    doc.getElementById('credentials').onsubmit({ preventDefault() {} });
    const loginCall = calls.at(-1);
    assert.equal(loginCall.url, '/api/login');
    assert.equal(doc.getElementById('galaxies').inert, false);
    loginCall.deferred.resolve(new Response(JSON.stringify({
      galaxies: [{ id: 1, name: 'Test', status: 'Online' }],
      characters: [{ id: '1', name: 'Hero', galaxyId: 1, type: 'Normal', species: 'Human', template: 1 }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await flush();

    // Refresh sets inert=true while in flight and restores false when finished.
    doc.getElementById('refresh').click();
    const refreshCall1 = calls.at(-1);
    assert.equal(doc.getElementById('galaxies').inert, true);
    refreshCall1.deferred.reject(new Error('offline'));
    await flush();
    assert.equal(doc.getElementById('galaxies').inert, false);

    // Clicking enter.onclick aborts in-flight loginRequest and checkRequest.
    const row = doc.getElementById('galaxies').children[0].children.find(c => c.className === 'row');
    row.click();
    doc.getElementById('refresh').click();
    const refreshCall2 = calls.at(-1);
    assert.equal(doc.getElementById('galaxies').inert, true);
    doc.getElementById('enter').onclick();
    assert.equal(refreshCall2.signal.aborted, true);
    assert.equal(doc.getElementById('galaxies').inert, false);
  }, { fetch: fetchMock });
  delete globalThis.__lastEnter;
});

test('RT-61-05: targeting.js handles non-finite distances, null names, and cached zero labelWidth', async () => {
  await withFakeEnv(async ({ doc }) => {
    const controller = new AbortController();
    const actors = new Map();
    const makeActor = (id, name, pos) => {
      const a = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial());
      body.position.set(0, 1, 0);
      a.add(body);
      a.body = body;
      a.entity = { id, name, life: 1 };
      a.position.set(pos[0], pos[1], pos[2]);
      a.updateMatrixWorld(true);
      return a;
    };
    const far = makeActor('far', 'Far', [5, 0, 0]);
    const nanActor = makeActor('nan', 'NaNActor', [NaN, 0, 0]);
    const nullName = makeActor('nn', null, [2, 0, 0]);
    actors.set('far', far);
    actors.set('nan', nanActor);
    actors.set('nn', nullName);

    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.position.set(0, 1, 20);
    camera.lookAt(0, 1, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const canvas = makeEl('canvas', 'stage-canvas', { clientWidth: 800, clientHeight: 600 });
    const zeroMeasurePlate = doc.createElement('span');
    let widthReads = 0;
    Object.defineProperty(zeroMeasurePlate, 'offsetWidth', {
      get() { widthReads++; return 0; },
    });
    zeroMeasurePlate.offsetHeight = 16;
    const origCreateElement = doc.createElement.bind(doc);
    let firstSpan = true;
    doc.createElement = tag => {
      if (tag === 'span' && firstSpan) {
        firstSpan = false;
        return zeroMeasurePlate;
      }
      return origCreateElement(tag);
    };

    const t = targeting({
      THREE,
      ui: (el, type, fn) => el.addEventListener(type, fn),
      signal: controller.signal,
      canvas,
      camera,
      actors,
      loaded: new Map(),
      here: new THREE.Vector3(0, 0, 0),
      ring: new THREE.Mesh(),
      preview: true,
      send: async () => ({}),
      interact: () => {},
      bubbles: { speaker: undefined, position: () => [], clear() {} },
      look: () => {},
      redraw: () => {},
    });

    // Cycle orders valid finite visible actors cleanly (nullName closer than far).
    t.cycle(1);
    assert.equal(t.selected, nullName);
    t.cycle(1);
    assert.equal(t.selected, far);

    // Toggle names and update labels twice; null name normalized to '' and labelWidth=0 not re-measured.
    t.names();
    t.afterRender(200);
    const readsAfterFirst = widthReads;
    assert.ok(readsAfterFirst > 0);
    t.afterRender(400);
    const plates = doc.getElementById('nameplates').children;
    assert.equal(plates.find(p => p === zeroMeasurePlate)?.textContent, '');
    assert.equal(widthReads, readsAfterFirst);

    controller.abort();
  });
});

test('RT-61-06: rig.js skips non-object tracks, invalid offsets, and guards idle clip duration', () => {
  const identity = [0, 0, 0, 1];
  const rig = prepareRig(THREE, {
    joints: [{ pre: identity, post: identity, bind: identity, parent: -1, t: [0, 0, 0] }],
    clips: {
      idle: {
        duration: 0,
        speed: 0,
        tracks: [
          null,
          42,
          {
            bone: 0,
            times: [0, 1],
            values: [0, 0, 0, 1, 0, 0, 0, 1],
            offsets: [
              null,
              { axis: 3, t: [0], v: [1] },
              { axis: 0, t: [0], v: 'bad' },
              { axis: 1, t: [0], v: [2] },
            ],
          },
        ],
      },
    },
  });
  assert.ok(rig);
  assert.equal(rig.actions.idle.clip.tracks.length, 2); // 1 quaternion + 1 valid position[y] track

  const actor = createActor(THREE, [], rig);
  assert.doesNotThrow(() => actor.animate(0.1, 0));
  actor.release();
});

test('RT-61-08: portrait.js resets frame on hide and releases/clears key for hidden in-flight loads', async () => {
  const publicDir = new URL('../public/', import.meta.url).href;
  const threeUrl = import.meta.resolve('three');
  const fakeThreeStub = `data:text/javascript,export * from ${JSON.stringify(threeUrl)};
export class WebGLRenderer {
  capabilities = { maxTextureSize: 1024 };
  setPixelRatio() {}
  setSize() {}
  render() {}
  clear() {}
  dispose() {}
  forceContextLoss() {}
}`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(publicDir) && specifier === './three.module.js') {
        return { url: fakeThreeStub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  let fakePortrait;
  try {
    ({ portrait: fakePortrait } = await import('../public/portrait.js?rt61=' + Date.now()));
  } finally {
    hook.deregister();
  }
  await withFakeEnv(async ({ doc, cancelledRafs }) => {
    const controller = new AbortController();
    const canvas = makeEl('canvas', 'p-canvas', { ctx: {} });
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = tag => tag === 'canvas' ? canvas : origCreate(tag);

    const host = makeEl('div', 'host', { clientWidth: 100, clientHeight: 100 });
    const status = makeEl('div', 'status');
    const left = makeEl('button', 'left');
    const right = makeEl('button', 'right');

    const pending = [];
    const p = fakePortrait({
      signal: controller.signal,
      host,
      status,
      left,
      right,
      model: () => {
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
    });

    p.show('outfit-1');
    p.hide();
    assert.equal(cancelledRafs.length, 1);

    let released = 0;
    const body1 = new THREE.Group();
    body1.release = () => { released++; };
    pending[0].resolve(body1);
    await flush();
    assert.equal(released, 1, 'body returned after hide must be released');

    // Because key was cleared on hidden discard, calling show with the same key retries loading.
    p.show('outfit-1');
    assert.equal(pending.length, 2);

    controller.abort();
  });
});
