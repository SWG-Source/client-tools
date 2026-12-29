import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validHost, validPort } from '../public/endpoint.js';
import { changePack, wornModel } from '../public/packing.js';
import { inspector } from '../public/examine.js';
import { panels } from '../public/panels.js';

function makeElement(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const dataset = {};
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
    autocomplete: '',
    maxLength: 0,
    scrollTop: 0,
    dataset,
    children: [],
    isConnected: true,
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
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    focus() { el._doc.activeElement = el; },
    scrollIntoView() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    closest() { return null; },
    querySelector(sel) {
      if (sel === 'canvas') return el._doc.getElementById('stage-canvas');
      if (sel === '.cancel:not(:disabled)') {
        return this.children.find(c => c.className === 'cancel' && !c.disabled) || null;
      }
      return null;
    },
    querySelectorAll() { return []; },
    contains(node) { return this === node || this.children.some(c => c.contains?.(node)); },
  };
  return el;
}

function withFakeDom(ids, fn) {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const elements = new Map();
  const doc = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) {
        const el = makeElement(id === 'interaction' ? 'dialog' : 'div', id);
        el._doc = doc;
        elements.set(id, el);
      }
      return elements.get(id);
    },
    createElement(tag) {
      const el = makeElement(tag);
      el._doc = doc;
      return el;
    },
    createElementNS(_ns, tag) {
      const el = makeElement(tag);
      el._doc = doc;
      return el;
    },
  };
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };
  for (const id of ids) doc.getElementById(id);
  globalThis.document = doc;
  globalThis.window = win;
  return Promise.resolve().then(() => fn(doc)).finally(() => {
    if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument);
    else delete globalThis.document;
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
    else delete globalThis.window;
  });
}

test('endpoint validation enforces strict numeric IPv4 and UDP port bounds', () => {
  for (const host of ['127.0.0.1', '10.0.0.1', '192.0.2.42', '223.255.255.254']) {
    assert.equal(validHost(host), true, host);
  }
  for (const bad of [
    null, undefined, 123, '', 'localhost', '::1', '127.1', '01.2.3.4',
    '0.0.0.0', '0.1.2.3', '224.0.0.1', '239.1.2.3', '169.254.0.1',
    '192.168.1.255', '255.255.255.255', '1.2.3.256', '1.2.3.4\n', '1.2.3.4:44453',
  ]) {
    assert.equal(validHost(bad), false, String(bad));
  }
  for (const port of [1, 44453, 65535]) assert.equal(validPort(port), true, String(port));
  for (const bad of [0, -1, 65536, 1.5, NaN, Infinity, '44453', null, undefined]) {
    assert.equal(validPort(bad), false, String(bad));
  }
});

test('packing rejects prototype keys in outfits lookup', () => {
  const base = {
    revision: 1,
    bag: { capacity: 10 },
    outfits: { none: 'base-model', suit: 'suit-model' },
    items: [
      { key: 'toString', name: 'Bad Item', kind: 'Jacket', parent: 'bag', changeable: true, volume: 1 },
      { key: 'constructor', name: 'Bad Worn', kind: 'Jacket', parent: 'worn', changeable: true, volume: 1 },
    ],
  };
  assert.equal(wornModel(base), undefined);
  const res = changePack(base, { kind: 'equip', key: 'toString', revision: 1 });
  assert.equal(res.state, base);
  assert.match(res.error, /unavailable/);
});

test('examine inspector escapes game text as plain text and ignores prototype status keys', async () => {
  const ids = ['inspector', 'inspect-rows', 'inspect-status', 'inspect-refresh', 'inspect-close', 'inspect-name', 'inspect-description'];
  await withFakeDom(ids, doc => {
    const panel = inspector({
      ui: (el, type, fn) => el.addEventListener(type, fn),
      close: () => {},
      retry: () => {},
    });
    const xss = '<img src=x onerror=alert(1)>';
    panel.show({ name: xss, description: xss, category: 'Terminal' });
    assert.equal(doc.getElementById('inspect-name').textContent, xss);
    assert.equal(doc.getElementById('inspect-description').textContent, xss);
    for (const proto of ['toString', 'constructor', 'valueOf', '__proto__']) {
      panel.update({ status: proto });
      assert.equal(doc.getElementById('inspect-status').textContent, 'Attributes are unavailable. Try again.');
    }
  });
});

test('panels guards missing old.value, missing buttons on dismiss, and prototype error keys', async () => {
  const ids = [
    'interaction', 'interaction-fields', 'interaction-actions', 'interaction-status',
    'action-notice', 'interaction-close', 'interaction-icon', 'interaction-title',
    'interaction-kind', 'interaction-prompt', 'interaction-content', 'stage',
    'conversation-bubbles', 'npc-speech', 'npc-replies', 'npc-line',
    'npc-speaker', 'npc-end', 'npc-status', 'radial', 'inspector',
  ];
  await withFakeDom(ids, async doc => {
    const controller = new AbortController();
    let mode = 'ok';
    const ui = panels({
      signal: controller.signal,
      preview: false,
      pause: () => {},
      action: async () => {
        if (mode === 'proto') throw new Error('toString');
      },
    });
    try {
      // Same layout switching from non-input (value undefined) to input must not throw TypeError.
      ui.receive({
        type: 'window', slot: 'terminal', token: 1, layout: 'list',
        title: 'T', prompt: 'P', buttons: [{ label: 'Close', event: 1, role: 'cancel' }],
        list: false, input: false,
      });
      assert.doesNotThrow(() => {
        ui.receive({
          type: 'window', slot: 'terminal', token: 2, layout: 'list',
          title: 'T', prompt: 'P', buttons: [{ label: 'Close', event: 1, role: 'cancel' }],
          list: false, input: true, maximum: 16, value: 'seed',
        });
      });
      assert.equal(doc.getElementById('interaction-fields').children[0].value, 'seed');

      // Prototype error message must not render Function.prototype.toString or skip uncertain flag.
      ui.reset();
      mode = 'proto';
      await ui.start({ kind: 'use' }, 'Terminal');
      assert.equal(doc.getElementById('action-notice').textContent, 'No confirmation. Check your game messages.');

      // Submit with prototype error on active window.
      ui.receive({
        type: 'window', slot: 'terminal', token: 3, layout: 'message',
        title: 'Confirm', prompt: 'Go?', buttons: [{ label: 'Yes', event: 0, role: 'ok' }],
      });
      doc.getElementById('interaction-actions').children[0].onclick({ detail: 1 });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(doc.getElementById('interaction-status').textContent, 'No confirmation. Check the game before trying again.');

      // Unsupported layout without buttons must dismiss cleanly without throwing.
      ui.receive({
        type: 'window', slot: 'terminal', token: 4, layout: 'unsupported',
        title: 'Unsupported', prompt: 'Not supported',
      });
      mode = 'ok';
      assert.doesNotThrow(() => doc.getElementById('interaction-close').dispatchEvent('click'));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(doc.getElementById('interaction').open, false);
    } finally {
      controller.abort();
    }
  });
});

test('public UI modules guard dictionary lookups with Object.hasOwn and avoid dangling else in client.js', async () => {
  const inventorySrc = await readFile(new URL('../public/inventory.js', import.meta.url), 'utf8');
  assert.match(inventorySrc, /Object\.hasOwn\(symbols,\s*item\.kind\)/);
  assert.match(inventorySrc, /Object\.hasOwn\(labels,\s*s\)/);

  const placementSrc = await readFile(new URL('../public/placement.js', import.meta.url), 'utf8');
  assert.match(placementSrc, /Object\.hasOwn\(reasons,\s*result\.reason\)/);

  const worldSrc = await readFile(new URL('../public/world.js', import.meta.url), 'utf8');
  assert.match(worldSrc, /Object\.hasOwn\(chatErrors,\s*event\.result\)/);
  assert.doesNotMatch(worldSrc, /(?<!\? )errors\[error\.message\] \|\|/);

  const viewportSrc = await readFile(new URL('../public/viewport.js', import.meta.url), 'utf8');
  assert.match(viewportSrc, /Object\.hasOwn\(errors,\s*error\.message\)/);

  const clientSrc = await readFile(new URL('../public/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(clientSrc, /(?<!\? )errors\[error\.message\] \|\|/);
});
