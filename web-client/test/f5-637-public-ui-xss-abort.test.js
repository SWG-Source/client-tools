import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from 'three';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC_URL = pathToFileURL(join(REPO_ROOT, 'public/')).href;
const importRepo = (rel, suffix = '') => import(pathToFileURL(join(REPO_ROOT, rel)).href + suffix);
const importPublicWithThree = async (rel, suffix = '') => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(PUBLIC_URL) && specifier === './three.module.js') {
        return { url: import.meta.resolve('three'), shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    return await importRepo(rel, suffix);
  } finally {
    hook.deregister();
  }
};

function makeEl(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    readOnly: false,
    open: false,
    inert: false,
    value: '',
    textContent: '',
    title: '',
    className: '',
    type: '',
    placeholder: '',
    required: false,
    checked: false,
    tabIndex: 0,
    scrollTop: 0,
    scrollHeight: 0,
    clientWidth: 800,
    clientHeight: 600,
    offsetWidth: 120,
    offsetHeight: 60,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
    },
    children: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; if (!nodes.length) this.textContent = ''; },
    add(...nodes) { this.children.push(...nodes); },
    reset() { this.value = ''; },
    remove() {},
    focus() { if (el._doc) el._doc.activeElement = el; },
    select() {},
    scrollIntoView() {},
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose?.(); },
    setCustomValidity() {},
    reportValidity() { return true; },
    getBoundingClientRect() { return el._rect ?? { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight, right: el.clientWidth, bottom: el.clientHeight }; },
    getContext() { return null; },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      opts?.signal?.addEventListener('abort', () => {
        const arr = listeners.get(type);
        const i = arr?.indexOf(fn) ?? -1;
        if (i >= 0) arr.splice(i, 1);
      }, { once: true });
    },
    dispatchEvent(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, target: el, ...event };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    click() {
      const ev = { detail: 1, preventDefault() {}, stopPropagation() {}, target: el };
      if (el.onclick) el.onclick(ev);
      el.dispatchEvent('click', ev);
    },
    closest() { return null; },
    contains(node) { return this === node || this.children.some((c) => c.contains?.(node)); },
    querySelector(sel) {
      if (sel === 'b' || sel === 'span' || sel === '.edition') {
        if (!this._sub) this._sub = makeEl(sel === 'b' ? 'b' : 'span');
        return this._sub;
      }
      if (sel === 'canvas') return el._doc?.getElementById('stage-canvas') ?? null;
      if (sel === '.telemetry') return el._doc?.getElementById('telemetry') ?? makeEl('div', 'telemetry');
      if (sel === 'input:checked') return null;
      return null;
    },
    querySelectorAll() { return this.children.filter((c) => c.tagName === 'BUTTON'); },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
    get _listenerCount() {
      let n = 0;
      for (const arr of listeners.values()) n += arr.length;
      return n;
    },
  };
  return el;
}

function withFakeDom(fn, { fetchImpl, innerWidth = 1280, innerHeight = 720 } = {}) {
  const keys = ['document', 'window', 'fetch', 'innerWidth', 'innerHeight', 'location', 'history', 'Option', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const elements = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const add = (map, type, listener, opts) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(listener);
    opts?.signal?.addEventListener('abort', () => {
      const arr = map.get(type);
      const i = arr?.indexOf(listener) ?? -1;
      if (i >= 0) arr.splice(i, 1);
    }, { once: true });
  };
  const doc = {
    activeElement: null,
    pointerLockElement: null,
    fullscreenEnabled: false,
    fullscreenElement: null,
    body: makeEl('body'),
    documentElement: { dataset: { edition: 'historical' } },
    getElementById(id) {
      if (!elements.has(id)) {
        const tag = ['interaction', 'inventory', 'placement', 'panel', 'folder-dialog'].includes(id) ? 'dialog' : 'div';
        const el = makeEl(tag, id);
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
    createDocumentFragment() { return makeEl('fragment'); },
    querySelector() { return makeEl('span'); },
    addEventListener(type, listener, opts) { add(docListeners, type, listener, opts); },
    dispatchEvent(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const listener of [...(docListeners.get(type) || [])]) listener(ev);
    },
  };
  const win = {
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    scrollTo() {},
    addEventListener(type, listener, opts) { add(winListeners, type, listener, opts); },
    dispatchEvent(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const listener of [...(winListeners.get(type) || [])]) listener(ev);
    },
    listenerCount() {
      let n = 0;
      for (const arr of winListeners.values()) n += arr.length;
      return n;
    },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.innerWidth = innerWidth;
  globalThis.innerHeight = innerHeight;
  globalThis.location = { hash: '', pathname: '/' };
  globalThis.history = { replaceState() {} };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  if (fetchImpl) globalThis.fetch = fetchImpl;
  return Promise.resolve()
    .then(() => fn({ doc, win }))
    .finally(() => {
      for (const [k, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    });
}

test('target public UI files have zero unsafe HTML/script sinks and keep prototype lookups guarded', () => {
  const files = ['client.js', 'world.js', 'controls.js', 'conversation.js', 'targeting.js', 'inventory.js'];
  const sinkRe = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|document\.writeln|createContextualFragment|DOMParser|srcdoc|eval\s*\(|new\s+Function)\b/;
  for (const name of files) {
    const src = readFileSync(join(REPO_ROOT, 'public', name), 'utf8');
    assert.equal(sinkRe.test(src), false, `public/${name} contains unsafe sink`);
  }
});

test('controls.js gesture() rejects NaN coordinates without poisoning drag state or clicks', async () => {
  const { gesture } = await importRepo('public/controls.js');
  const g = gesture();
  assert.equal(g.begin({ pointerId: 1, button: 0, clientX: NaN, clientY: 10, pointerType: 'mouse' }), false);
  assert.equal(g.begin({ pointerId: 1, button: 0, clientX: 10, clientY: Infinity, pointerType: 'mouse' }), false);
  assert.equal(g.begin({ pointerId: 1, button: 0, clientX: 10, clientY: 20, pointerType: 'mouse' }), true);
  assert.equal(g.move({ pointerId: 1, button: 0, clientX: NaN, clientY: 20, pointerType: 'mouse', buttons: 1 }), undefined);
  assert.equal(g.move({ pointerId: 1, button: 0, clientX: 11, clientY: undefined, pointerType: 'mouse', buttons: 1 }), undefined);
  assert.deepEqual(g.release({ pointerId: 1, button: 0, clientX: 12, clientY: 21, pointerType: 'mouse', buttons: 0 }), { x: 12, y: 21, menu: false });
});

test('conversation.js guards non-array/non-string replyOptions, NaN head positions, null keydown target, and abort', async () => {
  const { replyOptions, conversationBubbles } = await importRepo('public/conversation.js');
  assert.deepEqual(replyOptions(null), []);
  assert.deepEqual(replyOptions({ waiting: false, final: false, choices: null }), []);
  assert.deepEqual(replyOptions({ waiting: false, final: false, choices: ['  ', 42, null, 'Hello', '<img src=x>'] }), [
    { label: 'Hello', index: 3 },
    { label: '<img src=x>', index: 4 },
  ]);

  await withFakeDom(({ doc, win }) => {
    const controller = new AbortController();
    const beforeListeners = win.listenerCount();
    const bubbles = conversationBubbles({
      signal: controller.signal,
      reply() {},
      end() {},
      leaveRange() {},
    });
    bubbles.show({
      speaker: { id: 'npc-1', life: 1 },
      title: '<b>Guard</b>',
      prompt: '<script>alert(1)</script>',
      choices: ['<a href="https://example.test">Ok</a>'],
      final: false,
      waiting: false,
    });
    assert.equal(doc.getElementById('npc-speaker').textContent, '<b>Guard</b>');
    assert.equal(doc.getElementById('npc-line').textContent, '<script>alert(1)</script>');
    assert.deepEqual(bubbles.position({ x: NaN, y: 100, radius: 20, width: 800, height: 600 }), []);
    assert.equal(bubbles.root.hidden, true);
    assert.deepEqual(bubbles.position({ x: 400, y: 200, radius: NaN, width: 800, height: 600 }), []);
    assert.deepEqual(bubbles.position({ x: 400, y: 200, radius: 20, width: 0, height: 600 }), []);
    assert.doesNotThrow(() => win.dispatchEvent('keydown', { key: '1', target: null }));
    controller.abort();
    assert.equal(bubbles.speaker, undefined);
    assert.equal(bubbles.root.hidden, true);
    assert.equal(win.listenerCount(), beforeListeners);
  });
});

test('targeting.js guards null rejections/results, NaN projections, zero-size canvas selectAt, and clears lastSpeaker on reset', async () => {
  const { requests, targeting } = await importRepo('public/targeting.js');
  const seen = [];
  const req = requests(false, async () => { throw null; });
  await req.run('menu', { id: '1', life: 1 }, {}, (r) => seen.push(r));
  assert.deepEqual(seen, [{ status: 'unavailable' }]);

  await withFakeDom(({ doc }) => {
    const controller = new AbortController();
    const canvas = doc.getElementById('stage-canvas');
    canvas.clientWidth = 800;
    canvas.clientHeight = 600;
    canvas._rect = { left: 0, top: 0, width: 0, height: 0 };
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100);
    camera.position.set(0, 1.5, 5);
    camera.updateMatrixWorld(true);
    const badActor = new THREE.Group();
    badActor.entity = { id: 'a1', life: 1, name: '<b>Bad</b>', category: 'NPC' };
    badActor.body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    badActor.add(badActor.body);
    badActor.position.set(NaN, 0, 0);
    const actors = new Map([['a1', badActor]]);
    const loaded = new Map();
    const ring = new THREE.Object3D();
    ring.userData.place = () => {};
    let speaker = { id: 'a1', life: 1 };
    const bubbles = {
      get speaker() { return speaker; },
      position() { return []; },
      leaveRange() {},
    };
    const tgt = targeting({
      THREE,
      ui: (el, type, fn) => el.addEventListener(type, fn, { signal: controller.signal }),
      signal: controller.signal,
      canvas,
      camera,
      actors,
      loaded,
      here: new THREE.Vector3(0, 0, 0),
      ring,
      preview: false,
      send: async () => null,
      interact() {},
      bubbles,
      look() {},
      redraw() {},
    });
    assert.doesNotThrow(() => tgt.selectAt({ x: 10, y: 10, menu: false }));
    tgt.names();
    assert.doesNotThrow(() => tgt.afterRender(1000));
    const plates = doc.getElementById('nameplates').children;
    for (const plate of plates) {
      assert.equal(plate.hidden, true);
      assert.doesNotMatch(String(plate.style.transform || ''), /NaN/);
    }
    speaker = undefined;
    tgt.reset();
    assert.equal(tgt.active, false);
    controller.abort();
  });
});

test('targeting.js openMenu tolerates null reply without throwing', async () => {
  const { targeting } = await importRepo('public/targeting.js');
  await withFakeDom(async ({ doc }) => {
    const controller = new AbortController();
    const canvas = doc.getElementById('stage-canvas');
    canvas._rect = { left: 0, top: 0, width: 800, height: 600 };
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const actor = new THREE.Group();
    actor.entity = { id: 'a1', life: 1, name: 'Guard', category: 'NPC' };
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    actor.body = mesh;
    actor.add(mesh);
    actor.updateMatrixWorld(true);
    const actors = new Map([['a1', actor]]);
    const ring = new THREE.Object3D();
    ring.userData.place = () => {};
    const tgt = targeting({
      THREE,
      ui: (el, type, fn) => el.addEventListener(type, fn, { signal: controller.signal }),
      signal: controller.signal,
      canvas,
      camera,
      actors,
      loaded: new Map(),
      here: new THREE.Vector3(0, 0, 5),
      ring,
      preview: false,
      send: async () => null,
      interact() {},
      bubbles: { speaker: undefined, position: () => [], leaveRange() {} },
      look() {},
      redraw() {},
    });
    tgt.selectAt({ x: 400, y: 300, menu: true });
    await new Promise((r) => setImmediate(r));
    assert.equal(doc.getElementById('target-examine').disabled, false);
    controller.abort();
  });
});

test('inventory.js guards null events, null serverMenu entries, NaN capacity, and aborts stale itemSelect callbacks', async () => {
  const { inventoryPanel } = await importPublicWithThree('public/inventory.js');
  await withFakeDom(async ({ doc }) => {
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    let mode = 'menu';
    const inv = inventoryPanel({
      signal: controller.signal,
      preview: false,
      view: { model: async () => null, pause() {}, previewOutfit() {} },
      character: { name: 'Tester' },
      action: async (req) => {
        if (req.kind === 'itemMenu') {
          return {
            status: 'live',
            menu: 7,
            entries: [null, { item: 1, action: 'select', label: 'Inspect' }],
          };
        }
        if (mode === 'pending') return pending.promise;
        return {};
      },
    });
    assert.doesNotThrow(() => inv.receive(null));
    inv.receive({
      inventory: {
        bag: { capacity: NaN },
        items: [{ key: 'i1', name: 'Box', kind: 'Misc', parent: 'bag', volume: 2 }],
      },
    });
    doc.getElementById('pack-open').click();
    assert.equal(doc.getElementById('pack-space').textContent, '1 item');
    const actionsDiv = doc.getElementById('pack-details').children.find((c) => c.className === 'gear-actions');
    const actionsBtn = actionsDiv.children.find((c) => c.textContent === 'Actions');
    mode = 'pending';
    actionsBtn.click();
    await new Promise((r) => setImmediate(r));
    const inspectBtn = actionsDiv.children.find((c) => c.textContent === 'Inspect');
    assert.ok(inspectBtn);
    inspectBtn.click();
    controller.abort();
    pending.reject(new Error('expired'));
    await new Promise((r) => setImmediate(r));
    assert.equal(doc.getElementById('pack-feedback').textContent, '');
    assert.equal(doc.getElementById('pack-details').children.length, 0);
  });
});

test('world.js handles missing mail sequence without locking controls, clears mailTimer on read error, sorts NaN mail times, and guards preview null JSON', async () => {
  const { enterWorld } = await importPublicWithThree('public/world.js');
  await withFakeDom(async ({ doc }) => {
    let closeEnter;
    globalThis.fetch = async (url, init) => {
      if (url === '/api/enter') {
        const body = JSON.stringify({ type: 'state', phase: 'ready', scene: 12345, position: [0, 0, 0] }) + '\n' +
          JSON.stringify({ type: 'letter', id: 1, header: true, time: NaN, from: 'Nera', subject: 'A' }) + '\n' +
          JSON.stringify({ type: 'letter', id: 2, header: true, time: 100, from: 'Dax', subject: 'B' }) + '\n';
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body));
            closeEnter = () => { try { controller.close(); } catch {} };
          },
        }), { status: 200, headers: { 'X-World-Session': 'tok' } });
      }
      if (url === '/api/action') {
        const parsed = JSON.parse(init.body);
        if (parsed.kind === 'read') throw new Error('offline');
        if (parsed.kind === 'mail') return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const worldTask = enterWorld({
      character: { name: 'Pilot', id: '1', galaxyId: 1 },
      galaxy: { name: 'Aurora' },
      preview: false,
      username: 'pilot',
      target: { host: 'example.test', port: 44453 },
      onReturn() {},
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(doc.getElementById('letters').children[0].children[0].textContent, 'B');
    // Mail without sequence must not permanently lock controls.
    doc.getElementById('mail-tab').click();
    doc.getElementById('to').value = 'Dax';
    doc.getElementById('draft-subject').value = 'Hello';
    doc.getElementById('body-text').value = 'Test message';
    doc.getElementById('draft').dispatchEvent('submit');
    await new Promise((r) => setImmediate(r));
    assert.equal(doc.getElementById('send-mail').disabled, false);
    assert.match(doc.getElementById('feedback').textContent, /No confirmation/);
    // Read error clears timer cleanly and shows error message.
    doc.getElementById('letters').children[0].click();
    await new Promise((r) => setImmediate(r));
    assert.equal(doc.getElementById('letter-text').textContent, 'Could not load this message.');
    closeEnter?.();
    await worldTask;
  });

  // Preview endpoint returning JSON null must not throw.
  await withFakeDom(async () => {
    await assert.doesNotReject(() => enterWorld({
      character: { name: 'Pilot', id: '1', galaxyId: 1 },
      galaxy: { name: 'Aurora' },
      preview: true,
      onReturn() {},
    }));
  }, {
    fetchImpl: async () => new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
});

test('client.js aborts in-flight login on reset and prevents stale finally from unlocking a newer check', async () => {
  const loginGate = Promise.withResolvers();
  let loginSignal;
  await withFakeDom(async ({ doc }) => {
    globalThis.fetch = async (url, init) => {
      if (url === '/api/target') {
        return new Response(JSON.stringify({ host: '', port: '' }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/game-files') {
        return new Response(JSON.stringify({ ready: true, edition: 'historical', folder: 'C:\\SWG', count: 1, archives: 1 }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/login') {
        loginSignal = init?.signal;
        await loginGate.promise;
        return new Response(JSON.stringify({ galaxies: [{ id: 1, name: 'G', online: NaN }], characters: [] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ latencyMs: NaN }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    };
    await importPublicWithThree('public/client.js', '?f5-637-test=1');
    doc.getElementById('account').value = 'pilot';
    const submitPromise = doc.getElementById('credentials').onsubmit({ preventDefault() {} });
    assert.equal(doc.getElementById('submit').disabled, true);
    doc.getElementById('back').click();
    assert.equal(loginSignal?.aborted, true);
    assert.equal(doc.getElementById('submit').disabled, false);
    // Simulate a new request disabling controls before the stale login settles.
    doc.getElementById('submit').disabled = true;
    loginGate.resolve();
    await submitPromise;
    assert.equal(doc.getElementById('submit').disabled, true);
  });
});
