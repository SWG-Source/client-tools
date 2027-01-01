import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { screenTracks } from '../public/materials.js';
import { landscapeGrid, worldLandscape } from '../public/world-landscape.js';
import { placementPanel } from '../public/placement.js';
import { bindControls, movementInput } from '../public/controls.js';
import { panels } from '../public/panels.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    open: false,
    width: 400,
    height: 400,
    textContent: '',
    className: '',
    type: '',
    value: '',
    isConnected: true,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') n.parentNode = el;
        el.children.push(n);
      }
    },
    replaceChildren(...nodes) {
      el.children = [];
      el.append(...nodes);
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      opts?.signal?.addEventListener('abort', () => {
        const arr = listeners.get(type);
        const i = arr?.indexOf(fn) ?? -1;
        if (i >= 0) arr.splice(i, 1);
      }, { once: true });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      const i = arr?.indexOf(fn) ?? -1;
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(type, extra = {}) {
      let stopped = false;
      let prevented = false;
      const ev = {
        target: el,
        preventDefault() { prevented = true; ev.defaultPrevented = true; },
        stopPropagation() { stopped = true; ev.propagationStopped = true; },
        defaultPrevented: false,
        propagationStopped: false,
        ...extra,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
      ev.stopped = stopped;
      ev.prevented = prevented;
      return ev;
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    focus() { if (el._doc) el._doc.activeElement = el; el._focused = (el._focused || 0) + 1; },
    scrollIntoView() {},
    showModal() { el.open = true; },
    close() { el.open = false; },
    click() {
      if (el.disabled) return;
      el.onclick?.({ detail: 1, target: el, preventDefault() {} });
      el.dispatchEvent('click', { detail: 1 });
    },
    closest(sel) {
      return el._closest?.(sel) ?? null;
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
    getContext() {
      return {
        fillStyle: '',
        strokeStyle: '',
        font: '',
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        strokeRect() {},
        arc() {},
        fill() {},
        fillText() {},
      };
    },
    querySelector(sel) {
      if (sel === 'canvas') return el.children.find(c => c.tagName === 'CANVAS') || null;
      if (sel === '.cancel:not(:disabled)') return el.children.find(c => c.className === 'cancel' && !c.disabled) || null;
      const m = sel.match(/^\[data-row="(\d+)"\]$/);
      if (m) return el._findRows?.().find(r => r.dataset.row === m[1]) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'button[data-row]:not(:disabled)') return (el._findRows?.() || []).filter(r => !r.disabled);
      return [];
    },
  };
  el._findRows = () => {
    const out = [];
    const walk = node => {
      for (const child of node.children || []) {
        if (child && typeof child === 'object') {
          if (child.tagName === 'BUTTON' && child.dataset?.row != null) out.push(child);
          walk(child);
        }
      }
    };
    walk(el);
    return out;
  };
  return el;
}

function makeMaterial(map = { id: 'f0' }) {
  const listeners = new Map();
  return {
    map,
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.findIndex(e => e.fn === fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    dispose() {
      const arr = [...(listeners.get('dispose') || [])];
      listeners.set('dispose', arr.filter(e => !e.once));
      for (const e of arr) e.fn({ type: 'dispose', target: this });
    },
  };
}

test('materials.screenTracks supports remove, removeGroup, dispose cleanup, and ignores late frames', async () => {
  const resolvers = [];
  const texture = key => new Promise(resolve => resolvers.push(() => resolve({ key })));
  const tracks = screenTracks(texture);

  const m1 = makeMaterial({ key: 'init1' });
  const m2 = makeMaterial({ key: 'init2' });
  const m3 = makeMaterial({ key: 'init3' });
  const m4 = makeMaterial({ key: 'init4' });

  tracks.add(m1, { keys: ['a1', 'a2'], seconds: 1 }, 0);
  tracks.add(m2, { keys: ['b1', 'b2'], seconds: 1 }, 0);
  tracks.add(m3, { keys: ['c1', 'c2'], seconds: 1 }, 0);
  tracks.add(m4, { keys: ['d1', 'd2'], seconds: 1 }, 0);

  assert.equal(m1.listenerCount('dispose'), 1);
  assert.equal(tracks.remove(m1), true);
  assert.equal(tracks.remove(m1), false);
  assert.equal(m1.listenerCount('dispose'), 0);

  const root = {
    traverse(fn) {
      fn({ material: m2 });
      fn({ material: [null, m3] });
    },
  };
  tracks.removeGroup(root);
  assert.equal(m2.listenerCount('dispose'), 0);
  assert.equal(m3.listenerCount('dispose'), 0);

  for (const r of resolvers) r();
  await Promise.resolve();
  await Promise.resolve();

  // m1..m3 were removed, so advancing only changes m4
  assert.equal(tracks.advance(1.1), true);
  assert.equal(m1.map.key, 'init1');
  assert.equal(m2.map.key, 'init2');
  assert.equal(m3.map.key, 'init3');
  assert.equal(m4.map.key, 'd2');

  // Disposing m4 removes it automatically
  m4.dispose();
  assert.equal(m4.listenerCount('dispose'), 0);
  assert.equal(tracks.advance(1.1), false);
  assert.equal(m4.map.key, 'd2');

  // tracks.dispose() cleans remaining listeners
  const m5 = makeMaterial({ key: 'init5' });
  tracks.add(m5, { keys: ['e1', 'e2'], seconds: 1 }, 0);
  assert.equal(m5.listenerCount('dispose'), 1);
  tracks.dispose();
  assert.equal(m5.listenerCount('dispose'), 0);
});

test('world-landscape validates surface metadata and updates skyPosition only after refreshSky resolves', async () => {
  const baseChunk = { cx: 0, cz: 0, poles: new Float32Array(9) };
  const makeInput = surface => ({ chunkWidth: 4, tilesPerChunk: 1, size: 3, chunks: [baseChunk], surface });

  assert.throws(() => landscapeGrid(makeInput({ step: 4, x0: NaN, z0: 0, nx: 1, nz: 1, tiles: [0], materials: [] })));
  assert.throws(() => landscapeGrid(makeInput({ step: 4, x0: 0, z0: Infinity, nx: 1, nz: 1, tiles: [0], materials: [] })));
  assert.throws(() => landscapeGrid(makeInput({ step: 4, x0: 0, z0: 0, nx: 1.5, nz: 1, tiles: [0], materials: [] })));
  assert.throws(() => landscapeGrid(makeInput({ step: 4, x0: 0, z0: 0, nx: 0, nz: 1, tiles: [], materials: [] })));
  assert.throws(() => landscapeGrid(makeInput({ step: 4, x0: 0, z0: 0, nx: 1, nz: -1, tiles: [], materials: [] })));

  const valid = landscapeGrid(makeInput({ step: 4, x0: 0, z0: 0, nx: 1, nz: 1, tiles: [0], materials: [{ texture: 't' }] }));
  assert.equal(valid.material(baseChunk, 0, 0), 0);
  assert.equal(valid.material(baseChunk, NaN, 0), -1);
  assert.equal(valid.material(baseChunk, 0, Infinity), -1);

  const ac = new AbortController();
  let skyCalls = 0;
  let failSky = true;
  const land = worldLandscape({
    THREE,
    scene: new THREE.Scene(),
    sun: new THREE.DirectionalLight(),
    hemi: new THREE.HemisphereLight(),
    ambient: new THREE.AmbientLight(),
    action: async req => {
      if (req.skyOnly) {
        skyCalls++;
        if (failSky) throw Error('sky offline');
        return { sky: null };
      }
      return {
        terrain: { chunkWidth: 4, tilesPerChunk: 1, size: 3, chunks: [baseChunk] },
        statics: [],
        sky: null,
      };
    },
    texture: async () => null,
    resource: async () => null,
    anisotropy: 1,
    model: async () => null,
    place() {},
    priority: { room: 0, prop: 1 },
    signal: ac.signal,
    redraw() {},
    warning() {},
  });

  await land.step([0, 0, 0]);
  // Move 10m: sky refresh fails, so skyPosition must stay at [0, 0]
  land.step([10, 0, 0]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(skyCalls, 1);

  // Move 11m (still < 8m from 10, but >= 8m from 0): must retry because failed refresh didn't advance skyPosition
  failSky = false;
  land.step([11, 0, 0]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(skyCalls, 2);

  // Move 12m (< 8m from 11): should NOT call refreshSky again now that skyPosition updated to [11, 0]
  land.step([12, 0, 0]);
  await Promise.resolve();
  assert.equal(skyCalls, 2);
  ac.abort();
});

test('placement.open resets asking/callSeq, place preserves error message, keydown stops propagation and guards rotate', async () => {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const savedCaf = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  const els = {
    placement: makeElement('dialog', 'placement'),
    'place-map': makeElement('canvas', 'place-map'),
    'place-status': makeElement('p', 'place-status'),
    'place-confirm': makeElement('button', 'place-confirm'),
    'place-title': makeElement('h2', 'place-title'),
    'place-close': makeElement('button', 'place-close'),
    'place-rotate': makeElement('button', 'place-rotate'),
  };
  globalThis.document = { getElementById: id => els[id] };
  let rafId = 0;
  const rafQueue = new Map();
  globalThis.requestAnimationFrame = fn => { const id = ++rafId; rafQueue.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = id => rafQueue.delete(id);

  const ac = new AbortController();
  const actions = [];
  let pendingCheckResolve;
  let nextPlaceReject = false;

  const panel = placementPanel({
    signal: ac.signal,
    action: req => {
      actions.push(req);
      if (req.kind === 'placementCheck' && actions.length === 1) {
        return new Promise(res => { pendingCheckResolve = res; });
      }
      if (req.kind === 'placementCheck') {
        return Promise.resolve({ ok: true, at: [req.x, 0, req.z], rise: 0.2, lots: [] });
      }
      if (req.kind === 'place' && nextPlaceReject) {
        return Promise.reject(Error('server rejected'));
      }
      return Promise.resolve({ placed: true });
    },
    notice() {},
  });

  try {
    const session = { origin: [0, 0, 0], range: 100, chunk: 8 };
    panel.open(session);
    // Start a hung placementCheck via pointer click
    els['place-map'].dispatchEvent('click', { clientX: 200, clientY: 200 });
    assert.equal(actions.length, 1);

    // Reopen before the first check finishes: asking must be reset so new clicks work immediately
    panel.open(session);
    els['place-map'].dispatchEvent('click', { clientX: 200, clientY: 200 });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(actions.length, 2);
    assert.equal(actions[1].kind, 'placementCheck');

    // Old hung check resolves late: must not corrupt new session
    pendingCheckResolve?.({ ok: false, reason: 'occupied', at: [999, 0, 999] });
    await Promise.resolve();
    assert.match(els['place-status'].textContent, /Lot available/);

    // Repeat / modified R keys must not rotate; plain R stops propagation and rotates
    const baseActions = actions.length;
    for (const extra of [
      { key: 'r', repeat: true },
      { key: 'r', ctrlKey: true },
      { key: 'R', metaKey: true },
      { key: 'r', altKey: true },
    ]) {
      const ev = els.placement.dispatchEvent('keydown', extra);
      assert.equal(ev.stopped, true);
    }
    assert.equal(actions.length, baseActions);

    const rotEv = els.placement.dispatchEvent('keydown', { key: 'r', repeat: false });
    assert.equal(rotEv.stopped, true);
    assert.equal(rotEv.prevented, true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(actions.length, baseActions + 1);
    assert.equal(actions.at(-1).rotation, 1);

    // Failed place() must keep its error message instead of overwriting with describe()
    nextPlaceReject = true;
    els['place-confirm'].click();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(els['place-status'].textContent, 'The placement request was not accepted. Try again.');
    assert.equal(els['place-confirm'].disabled, false);
  } finally {
    ac.abort();
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
    if (savedRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', savedRaf); else delete globalThis.requestAnimationFrame;
    if (savedCaf) Object.defineProperty(globalThis, 'cancelAnimationFrame', savedCaf); else delete globalThis.cancelAnimationFrame;
  }
});

test('controls ignores keydown and dismisses targeting for #parity-root and open .parity-shell', t => {
  const handlers = new Map();
  const keys = new Set();
  let dismissed = 0;
  const canvas = { dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), focus() {}, setPointerCapture() {}, closest() { return null; } };
  const world = { querySelectorAll: () => [] };
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.window = {};
  globalThis.document = { getElementById: id => (id === 'world' ? world : null), exitPointerLock() {} };
  const ui = (el, type, fn) => {
    if (!handlers.has(el)) handlers.set(el, {});
    handlers.get(el)[type] = fn;
  };
  const { reset } = bindControls({
    keys,
    ui,
    canvas,
    targeting: { dismiss: () => dismissed++, selectAt() {}, escape: () => false, open: false, names() {}, examine() {}, menu() {}, cycle() {} },
    ready: () => true,
    switchCamera() {},
    turn() {},
    zoom() {},
    stop() {},
  });
  t.after(() => {
    reset();
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow); else delete globalThis.window;
    if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument); else delete globalThis.document;
  });

  for (const sel of ['#parity-root', '.parity-shell[data-open="true"]']) {
    const target = {
      closest(q) {
        return q.split(',').some(part => part.trim() === sel) ? target : null;
      },
    };
    handlers.get(window).keydown({ target, code: 'KeyW', repeat: false, preventDefault() {} });
    assert.equal(movementInput(keys, 0).forward, 0);
    const before = dismissed;
    handlers.get(document).focusin({ target });
    assert.equal(dismissed, before + 1);
  }
});

test('panels guards undefined selected, ArrowDown/Up from non-row, and restores focus to #parity-root', () => {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const stage = makeElement('div', 'stage');
  const canvas = makeElement('canvas');
  stage.append(canvas);
  const els = {
    stage,
    interaction: makeElement('dialog', 'interaction'),
    'interaction-fields': makeElement('div', 'interaction-fields'),
    'interaction-actions': makeElement('div', 'interaction-actions'),
    'interaction-status': makeElement('p', 'interaction-status'),
    'interaction-close': makeElement('button', 'interaction-close'),
    'action-notice': makeElement('p', 'action-notice'),
    'interaction-icon': makeElement('span', 'interaction-icon'),
    'interaction-title': makeElement('h2', 'interaction-title'),
    'interaction-kind': makeElement('span', 'interaction-kind'),
    'interaction-prompt': makeElement('p', 'interaction-prompt'),
    'interaction-content': makeElement('div', 'interaction-content'),
    'conversation-bubbles': makeElement('div', 'conversation-bubbles'),
    'npc-speech': makeElement('div', 'npc-speech'),
    'npc-replies': makeElement('div', 'npc-replies'),
    'npc-line': makeElement('p', 'npc-line'),
    'npc-speaker': makeElement('span', 'npc-speaker'),
    'npc-end': makeElement('button', 'npc-end'),
    'npc-status': makeElement('p', 'npc-status'),
    radial: makeElement('div', 'radial'),
    inspector: makeElement('div', 'inspector'),
  };
  els['conversation-bubbles'].hidden = true;
  els['conversation-bubbles'].contains = () => false;
  els.radial.hidden = true;
  els.inspector.hidden = true;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  const parityBtn = makeElement('button', 'parity-btn');
  parityBtn._closest = sel => (sel.includes('#parity-root') ? parityBtn : null);
  const doc = {
    activeElement: parityBtn,
    getElementById: id => els[id],
    createElement: tag => {
      const e = makeElement(tag);
      e._doc = doc;
      return e;
    },
    createElementNS: (_ns, tag) => makeElement(tag),
  };
  for (const el of Object.values(els)) el._doc = doc;
  parityBtn._doc = doc;
  canvas._doc = doc;
  globalThis.document = doc;

  const ac = new AbortController();
  const ui = panels({ signal: ac.signal, action: async () => {}, pause() {}, preview: false });

  try {
    ui.receive({
      type: 'window',
      slot: 's1',
      layout: 'list',
      title: 'T',
      prompt: 'P',
      token: 'tok',
      list: true,
      rows: ['First', 'Second'],
      // selected intentionally omitted (undefined)
      buttons: [
        { label: 'OK', role: 'ok', event: 1 },
        { label: 'Cancel', role: 'cancel', event: 2 },
      ],
    });
    const okBtn = els['interaction-actions'].children[0];
    assert.equal(okBtn.disabled, true);

    const rows = els['interaction-fields']._findRows();
    assert.equal(rows.length, 2);

    // ArrowDown from non-row focuses first row; ArrowUp from non-row focuses last row
    els.interaction.dispatchEvent('keydown', { key: 'ArrowDown', target: els.interaction });
    assert.equal(doc.activeElement, rows[0]);
    els.interaction.dispatchEvent('keydown', { key: 'ArrowUp', target: els.interaction });
    assert.equal(doc.activeElement, rows[1]);

    // Closing dialog restores focus to #parity-root element
    const beforeFocus = parityBtn._focused || 0;
    ui.receive({ type: 'windowClose', slot: 's1' });
    assert.equal(parityBtn._focused, beforeFocus + 1);
  } finally {
    ac.abort();
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
    if (savedWin) Object.defineProperty(globalThis, 'window', savedWin); else delete globalThis.window;
  }
});

test('viewport lifecycle hardening contracts are present', () => {
  const src = readFileSync(resolve(REPO_ROOT, 'public/viewport.js'), 'utf8');
  assert.match(src, /mesh\.userData\.floorOnly=true;/);
  assert.match(src, /if\(obj\.userData\?\.floorOnly\)dispose\(obj\);/);
  assert.match(src, /const settled=await Promise\.allSettled\(parts\.map/);
});
