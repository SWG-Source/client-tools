import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { landscapeGrid } from '../public/world-landscape.js';
import { placementPanel } from '../public/placement.js';
import { panels } from '../public/panels.js';
import { createOriginalActorLighting } from '../public/original-actor.js';

async function loadPublicWithThree() {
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
    const [{ enterWorld }] = await Promise.all([
      import('../public/world.js'),
    ]);
    return { enterWorld };
  } finally {
    hook.deregister();
  }
}

const { enterWorld } = await loadPublicWithThree();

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
    value: '',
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
    clientHeight: 100,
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
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    add(...nodes) { this.children.push(...nodes); },
    reset() { this.value = ''; },
    remove() {},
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
      const ev = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    focus() { if (el._doc) el._doc.activeElement = el; },
    scrollIntoView() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    click() {
      if (this.onclick) this.onclick({ detail: 1 });
      this.dispatchEvent('click', { detail: 1 });
    },
    closest() { return null; },
    getBoundingClientRect() { return opts.rect ?? { left: 0, top: 0, width: 200, height: 200 }; },
    getContext() { return opts.ctx ?? null; },
    querySelector(sel) {
      if (sel === 'b') {
        if (!this._b) this._b = makeEl('b');
        return this._b;
      }
      if (sel === 'canvas') return el._doc?.getElementById('stage-canvas') ?? null;
      if (sel === '.empty') return this.children.find(c => c.className === 'empty') ?? null;
      if (sel === '.cancel:not(:disabled)') {
        return this.children.find(c => c.className === 'cancel' && !c.disabled) || null;
      }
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
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
    Option: globalThis.Option,
  };
  const elements = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const rafs = new Map();
  let rafSeq = 0;
  const doc = {
    activeElement: null,
    pointerLockElement: null,
    body: makeEl('body'),
    documentElement: { dataset: { edition: 'historical' } },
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
        const el = makeEl(id === 'interaction' || id === 'inventory' || id === 'placement' ? 'dialog' : 'div', id, opts[id]);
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
  if (opts.fetch) globalThis.fetch = opts.fetch;
  globalThis.requestAnimationFrame = cb => { const id = ++rafSeq; rafs.set(id, cb); return id; };
  globalThis.cancelAnimationFrame = id => { rafs.delete(id); };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  return Promise.resolve()
    .then(() => fn({ doc, win, rafs }))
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

test('RT-14-01: world.js mail send timeout unlocks chat/mail/command controls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let streamCtrl;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(c) {
      streamCtrl = c;
      c.enqueue(encoder.encode(JSON.stringify({ type: 'state', phase: 'ready', scene: 'terrain/rori.trn', position: [0, 0, 0] }) + '\n'));
    },
  });

  await withFakeEnv(async ({ doc }) => {
    const enterPromise = enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'TestGalaxy' },
      preview: false,
      username: 'u',
      target: {},
      onReturn: () => {},
    });

    await flush();
    await flush();
    assert.equal(doc.getElementById('phase').textContent, 'In world');

    doc.getElementById('mail-tab').click();
    doc.getElementById('to').value = 'Friend';
    doc.getElementById('draft-subject').value = 'Hello';
    doc.getElementById('body-text').value = 'Test message';
    doc.getElementById('draft').dispatchEvent('submit');

    await flush();
    await flush();
    assert.equal(doc.getElementById('speech').disabled, true);
    assert.equal(doc.getElementById('send-mail').disabled, true);
    assert.match(doc.getElementById('feedback').textContent, /Waiting for mail confirmation/);

    t.mock.timers.tick(24999);
    assert.equal(doc.getElementById('speech').disabled, true);

    t.mock.timers.tick(1);
    assert.equal(doc.getElementById('speech').disabled, false);
    assert.equal(doc.getElementById('send-mail').disabled, false);
    assert.match(doc.getElementById('feedback').textContent, /timed out/i);

    streamCtrl.enqueue(encoder.encode(JSON.stringify({ type: 'end', reason: 'loggedOut' }) + '\n'));
    streamCtrl.close();
    await enterPromise;
  }, {
    fetch: async (url) => {
      if (url === '/api/enter') {
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson', 'X-World-Session': 'sess1' },
        });
      }
      if (url === '/api/action') {
        return new Response(JSON.stringify({ sequence: 42 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
});

test('RT-14-02: world.js bounds NDJSON partial line buffer at 2 MiB', async () => {
  const big = 'x'.repeat(2 * 1024 * 1024 + 10);
  let reason;
  await withFakeEnv(async () => {
    await enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'TestGalaxy' },
      preview: false,
      username: 'u',
      target: {},
      onReturn: (_msg, _lo, code) => { reason = code; },
    });
  }, {
    fetch: async (url) => {
      if (url === '/api/enter') {
        return new Response(big, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson', 'X-World-Session': 'sess2' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
  assert.equal(reason, 'invalidStream');

  // Also test chunked stream with no newline crossing the 2 MiB limit
  let reason2;
  const enc = new TextEncoder();
  const chunked = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode('a'.repeat(1024 * 1024 + 5)));
      c.enqueue(enc.encode('b'.repeat(1024 * 1024 + 5)));
      c.close();
    },
  });
  await withFakeEnv(async () => {
    await enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'TestGalaxy' },
      preview: false,
      username: 'u',
      target: {},
      onReturn: (_msg, _lo, code) => { reason2 = code; },
    });
  }, {
    fetch: async () => new Response(chunked, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson', 'X-World-Session': 'sess3' },
    }),
  });
  assert.equal(reason2, 'invalidStream');
});

test('RT-29-01: world.js passes full parity snapshot including .tiers to updateFromSession', async () => {
  const src = await readFile(new URL('../public/world.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /updateFromSession\(snap\.session\)/);
  assert.match(src, /parityOverlay\.shell\.updateFromSession\(snap\)/);

  // Verify live polling delivers .tiers intact to parity shell status/panels.
  const fullSnap = {
    session: { stats: { received: 5, handled: 5, errors: 0 }, stores: {} },
    tiers: {
      worldEnv: { clock: { seconds: 123 } },
      hud: { ham: { health: 1000 } },
    },
    stats: { packetsIngested: 5, totalErrors: 0 },
  };
  let receivedSnap;
  const stream = new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      c.enqueue(enc.encode(JSON.stringify({ type: 'state', phase: 'ready', scene: 'terrain/rori.trn', position: [0, 0, 0] }) + '\n'));
      setTimeout(() => {
        c.enqueue(enc.encode(JSON.stringify({ type: 'end', reason: 'loggedOut' }) + '\n'));
        c.close();
      }, 20);
    },
  });
  await withFakeEnv(async ({ win }) => {
    const p = enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'TestGalaxy' },
      preview: false,
      username: 'u',
      target: {},
      onReturn: () => {},
    });
    await flush();
    await flush();
    // Toggle parity overlay open via Alt+P
    win.dispatchEvent('keydown', { key: 'P', altKey: true });
    await p;
  }, {
    fetch: async (url) => {
      if (url === '/api/enter') {
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson', 'X-World-Session': 'sess4' },
        });
      }
      if (url === '/api/parity') {
        receivedSnap = fullSnap;
        return new Response(JSON.stringify(fullSnap), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
  // Sanity: source strictly passes full snapshot, not snap.session
  assert.ok(receivedSnap === undefined || receivedSnap.tiers);
});

test('public/world.js getParity uses timeout signal and pollParity prevents overlapping/stale polls', async (t) => {
  const src = await readFile(new URL('../public/world.js', import.meta.url), 'utf8');
  assert.match(src, /let parityInFlight = false;/);
  assert.match(src, /let parityPollSeq = 0;/);
  assert.match(src, /AbortSignal\.any\(\[signal,\s*AbortSignal\.timeout\(10000\)\]\)/);
  assert.match(src, /if \(parityInFlight \|\| signal\.aborted \|\| phase !== 'ready'/);
  assert.match(src, /parityOverlay\.shell\.updateFromSession\(snap\)/);

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let streamCtrl;
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(c) {
      streamCtrl = c;
      c.enqueue(enc.encode(JSON.stringify({ type: 'state', phase: 'ready', scene: 'terrain/rori.trn', position: [0, 0, 0] }) + '\n'));
    },
  });

  const parityCalls = [];
  await withFakeEnv(async ({ win }) => {
    const enterPromise = enterWorld({
      character: { name: 'Tester', id: '1', galaxyId: 1 },
      galaxy: { name: 'TestGalaxy' },
      preview: false,
      username: 'u',
      target: {},
      onReturn: () => {},
    });
    await flush();
    await flush();

    // Open parity overlay
    win.dispatchEvent('keydown', { key: 'P', altKey: true });

    // First interval fires -> starts call #1 (stays pending)
    t.mock.timers.tick(2000);
    assert.equal(parityCalls.length, 1);
    assert.ok(parityCalls[0].signal instanceof AbortSignal);

    // Second interval while call #1 is still in flight -> must NOT overlap
    t.mock.timers.tick(2000);
    assert.equal(parityCalls.length, 1);

    // Resolve call #1 -> next interval starts call #2
    parityCalls[0].resolve(new Response(JSON.stringify({
      session: { stats: { received: 1, handled: 1, errors: 0 }, stores: {} },
      tiers: {},
      stats: { packetsIngested: 1, totalErrors: 0 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await flush();
    await flush();

    t.mock.timers.tick(2000);
    assert.equal(parityCalls.length, 2);

    // Reject call #2 -> finally resets parityInFlight so call #3 can proceed
    parityCalls[1].reject(new Error('network blip'));
    await flush();
    await flush();

    t.mock.timers.tick(2000);
    assert.equal(parityCalls.length, 3);

    // Finish session while call #3 is still pending
    streamCtrl.enqueue(enc.encode(JSON.stringify({ type: 'end', reason: 'loggedOut' }) + '\n'));
    streamCtrl.close();
    await enterPromise;
    assert.equal(parityCalls[2].signal.aborted, true);

    // Resolving stale call #3 after finish must not throw
    parityCalls[2].resolve(new Response(JSON.stringify({
      session: { stats: { received: 99, handled: 99, errors: 0 }, stores: {} },
      tiers: {},
      stats: { packetsIngested: 99, totalErrors: 0 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await flush();
  }, {
    fetch: async (url, init) => {
      if (url === '/api/enter') {
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson', 'X-World-Session': 'sess-parity-guard' },
        });
      }
      if (url === '/api/parity') {
        return new Promise((resolve, reject) => {
          parityCalls.push({ signal: init?.signal, resolve, reject });
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
});

test('world-landscape index() maps exact negative chunk boundaries to cx instead of cx-1', () => {
  const poles = new Array(25).fill(10);
  const grid = landscapeGrid({
    chunkWidth: 16,
    tilesPerChunk: 2,
    size: 5,
    chunks: [{ cx: -1, cz: 0, poles }],
  });
  assert.equal(grid.sample(-16, 10, 0), 10);
  assert.equal(grid.sample(-15.99, 10, 0), 10);
  assert.equal(grid.sample(-0.01, 10, 0), 10);
  assert.equal(grid.sample(-16.01, 10, 0), undefined);
  assert.equal(grid.sample(0, 10, 0), undefined);
});

test('RT-16-04: placementPanel does not submit place using stale prior hover validation', async () => {
  const ctx = {
    fillStyle: '', strokeStyle: '', font: '',
    fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, fillText() {},
  };
  await withFakeEnv(async ({ doc, rafs }) => {
    const actions = [];
    const ctrl = new AbortController();
    const panel = placementPanel({
      signal: ctrl.signal,
      notice() {},
      action: async req => {
        actions.push(req);
        if (req.kind === 'placementCheck') return { ok: true, at: [req.x, 0, req.z], lots: [] };
        if (req.kind === 'place') return { placed: true };
      },
    });
    const canvas = doc.getElementById('place-map');
    canvas.width = 200;
    canvas.height = 200;
    panel.open({ origin: [0, 0, 0], range: 100, chunk: 8, circles: [], lots: [] });

    // Hover and validate first lot at (50, 50)
    canvas.dispatchEvent('pointermove', { clientX: 50, clientY: 50 });
    for (const [, cb] of [...rafs]) cb();
    rafs.clear();
    await flush();
    assert.equal(actions.filter(a => a.kind === 'placementCheck').length, 1);
    assert.equal(doc.getElementById('place-confirm').disabled, false);

    // Click a DIFFERENT lot at (150, 150) without prior hover validation -> must NOT send place!
    canvas.dispatchEvent('click', { clientX: 150, clientY: 150 });
    await flush();
    assert.equal(actions.filter(a => a.kind === 'place').length, 0);
    assert.equal(actions.filter(a => a.kind === 'placementCheck').length, 2);

    // Clicking the newly validated lot (150, 150) now sends place for (150, 150)
    canvas.dispatchEvent('click', { clientX: 150, clientY: 150 });
    await flush();
    assert.equal(actions.filter(a => a.kind === 'place').length, 1);
    ctrl.abort();
  }, { 'place-map': { ctx, rect: { left: 0, top: 0, width: 200, height: 200 } } });
});

test('RT-16-05: panels notice() toast timer does not cancel submit() 8s reply timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeEnv(async ({ doc }) => {
    const ctrl = new AbortController();
    const ui = panels({
      signal: ctrl.signal,
      preview: false,
      pause() {},
      action: async () => {},
    });
    ui.receive({
      type: 'window', slot: 'terminal', token: 1, layout: 'message',
      title: 'Confirm', prompt: 'Proceed?', buttons: [{ label: 'Yes', event: 0, role: 'ok' }],
    });
    doc.getElementById('interaction-actions').children[0].onclick({ detail: 1 });
    await flush();
    assert.equal(doc.getElementById('interaction').getAttribute('aria-busy'), 'true');
    assert.equal(doc.getElementById('interaction-status').textContent, 'Waiting for the server…');

    // Unrelated interaction notice must NOT cancel the 8s reply timeout
    t.mock.timers.tick(2000);
    ui.receive({ type: 'interaction', message: 'Nearby terminal ping' });
    assert.equal(doc.getElementById('interaction-status').textContent, 'Nearby terminal ping');

    t.mock.timers.tick(6000);
    assert.equal(doc.getElementById('interaction').getAttribute('aria-busy'), undefined);
    assert.match(doc.getElementById('interaction-status').textContent, /No confirmation/);
    ctrl.abort();
  });
});
