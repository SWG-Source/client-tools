import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { mountSpacePanel } from '../public/parity-space.js';
import { mountCharacterPanel } from '../public/parity-character.js';
import { mountInteractionPanel } from '../public/parity-interaction.js';
import { mountLiveParityOverlay } from '../public/parity-mount.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function makeMockDom(label = 'doc') {
  let createdCount = 0;

  class MockElement {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDoc;
      this.docLabel = label;
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.type = '';
      this.placeholder = '';
      this.rows = 0;
      this.disabled = false;
      this.hidden = false;
      this.dataset = {};
      this.style = {};
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.removedViaSelf = false;
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    appendChild(child) {
      if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    remove() {
      this.removedViaSelf = true;
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
        this.parentNode.removeChild(this);
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatch(type, extra = {}) {
      const list = [...(this.listeners.get(type) ?? [])];
      const evt = { type, target: this, preventDefault() {}, ...extra };
      for (const fn of list) fn(evt);
    }

    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) child.findAll(predicate, out);
      return out;
    }

    findOne(predicate) {
      return this.findAll(predicate)[0] ?? null;
    }
  }

  const doc = {
    label,
    get createdCount() {
      return createdCount;
    },
    createElement(tag) {
      createdCount += 1;
      return new MockElement(tag, doc);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  return { doc, MockElement };
}

test('RT-29-16: mountSpacePanel honors opts.document over container.ownerDocument', () => {
  const containerDom = makeMockDom('container-doc');
  const overrideDom = makeMockDom('override-doc');
  const container = containerDom.doc.createElement('div');
  const runtime = { getSnapshot: () => ({}) };

  const panel = mountSpacePanel(container, runtime, { document: overrideDom.doc });
  assert.equal(panel.el.docLabel, 'override-doc');
  assert.equal(panel.el.ownerDocument, overrideDom.doc);
  assert.ok(overrideDom.doc.createdCount > 0);
  assert.equal(containerDom.doc.createdCount, 1);
  panel.destroy();
  assert.equal(container.children.length, 0);
});

test('RT-34-17: mountSpacePanel tolerates malformed/null group entries without throwing', () => {
  const { doc } = makeMockDom('space-doc');
  const container = doc.createElement('div');
  const runtime = { getSnapshot: () => ({}) };
  const panel = mountSpacePanel(container, runtime, { document: doc });

  assert.doesNotThrow(() => {
    const groups = [{ groupId: 0, weapons: ['slot_0'] }];
    // Simulate a sparse/mutated groups array where index 1 lacks a button entry
    groups[2] = null;
    panel.update({ weapons: { maxGroups: 4, groups, registeredWeapons: [] } });
  });
  panel.destroy();
});

test('RT-29-16: mountCharacterPanel honors container.ownerDocument and opts.document precedence', () => {
  const containerDom = makeMockDom('container-doc');
  const overrideDom = makeMockDom('override-doc');
  const containerA = containerDom.doc.createElement('div');
  const runtime = { getSnapshot: () => ({}) };

  const panelA = mountCharacterPanel(containerA, runtime);
  assert.equal(panelA.el.docLabel, 'container-doc');
  assert.equal(panelA.el.ownerDocument, containerDom.doc);
  panelA.destroy();

  const containerB = containerDom.doc.createElement('div');
  const panelB = mountCharacterPanel(containerB, runtime, { document: overrideDom.doc });
  assert.equal(panelB.el.docLabel, 'override-doc');
  assert.equal(panelB.el.ownerDocument, overrideDom.doc);
  panelB.destroy();
});

test('RT-34-12: mountInteractionPanel guards missing runtime methods with unavailable status', () => {
  const { doc } = makeMockDom('interaction-doc');
  const container = doc.createElement('div');
  const partialRuntime = {
    getSnapshot: () => ({
      trade: { state: 'negotiating', selfItems: ['item_1'], otherItems: [] },
      consent: { pending: [{ id: 7, question: 'Join?' }] },
      radial: {
        objectId: 'npc_1',
        entries: [{ id: 1, label: 'Examine' }],
      },
      sui: {
        pages: [{ pageId: 9, title: 'Prompt', subscriptions: ['btnOk'] }],
      },
    }),
  };

  const panel = mountInteractionPanel(container, partialRuntime, { document: doc });
  const statusEl = panel.el.findOne((n) => n.dataset?.role === 'status');
  const checks = [
    ['trade-set-money', 'Set money unavailable'],
    ['trade-add-item', 'Add item unavailable'],
    ['trade-accept', 'Accept unavailable'],
    ['trade-deny', 'Deny unavailable'],
    ['trade-abort', 'Abort unavailable'],
    ['trade-remove-item', 'Remove item unavailable'],
    ['consent-accept', 'Accept consent unavailable'],
    ['consent-deny', 'Deny consent unavailable'],
    ['radial-select', 'Radial select unavailable'],
    ['sui-respond', 'SUI respond unavailable'],
  ];

  const itemInput = panel.el.findOne((n) => n.dataset?.role === 'trade-item-input');
  itemInput.value = 'item_2';

  for (const [action, expected] of checks) {
    const btn = panel.el.findOne((n) => n.dataset?.action === action);
    assert.ok(btn, `Missing button for ${action}`);
    assert.doesNotThrow(() => btn.dispatch('click'));
    assert.equal(statusEl.textContent, expected);
  }

  // Verify button in verifying state also guards tradeVerify
  panel.update({ trade: { state: 'verifying' } });
  const verifyBtn = panel.el.findOne((n) => n.dataset?.action === 'trade-verify');
  assert.doesNotThrow(() => verifyBtn.dispatch('click'));
  assert.equal(statusEl.textContent, 'Verify unavailable');

  panel.destroy();
});

test('RT-34-17: mountInteractionPanel destroy detaches even if root was reparented or lacks removeChild', () => {
  const { doc } = makeMockDom('interaction-destroy-doc');
  const containerA = doc.createElement('div');
  const containerB = doc.createElement('div');

  const panelA = mountInteractionPanel(containerA, null, { document: doc });
  containerB.appendChild(panelA.el);
  assert.equal(containerA.children.length, 0);
  assert.equal(containerB.children.length, 1);
  panelA.destroy();
  assert.equal(containerB.children.length, 0);

  const containerC = doc.createElement('div');
  const panelB = mountInteractionPanel(containerC, null, { document: doc });
  panelB.el.parentNode = { /* intentionally no removeChild */ };
  panelB.destroy();
  assert.equal(panelB.el.removedViaSelf, true);
});

test('RT-34-05: mountLiveParityOverlay forwards onChatSend, onRoomJoin, and onWhoQuery callbacks', () => {
  const { doc } = makeMockDom('mount-doc');
  const container = doc.createElement('div');
  const received = {};

  const onChatSend = () => {};
  const onRoomJoin = () => {};
  const onWhoQuery = () => {};

  const overlay = mountLiveParityOverlay(container, {
    document: doc,
    target: doc,
    eager: true,
    open: true,
    onChatSend,
    onRoomJoin,
    onWhoQuery,
    modules: {
      galaxy(_el, _rt, opts) {
        received.onChatSend = opts.onChatSend;
        received.onRoomJoin = opts.onRoomJoin;
        received.onWhoQuery = opts.onWhoQuery;
        return { destroy() {} };
      },
      worldEnv: null,
      hud: null,
      interaction: null,
      combat: null,
      character: null,
      economy: null,
      space: null,
    },
  });

  assert.equal(received.onChatSend, onChatSend);
  assert.equal(received.onRoomJoin, onRoomJoin);
  assert.equal(received.onWhoQuery, onWhoQuery);
  overlay.destroy();

  // Non-function values are not forwarded
  const omitted = {};
  const overlay2 = mountLiveParityOverlay(container, {
    document: doc,
    target: doc,
    eager: true,
    open: true,
    onChatSend: 'bad',
    onRoomJoin: 123,
    onWhoQuery: {},
    modules: {
      galaxy(_el, _rt, opts) {
        omitted.hasChatSend = Object.hasOwn(opts, 'onChatSend');
        omitted.hasRoomJoin = Object.hasOwn(opts, 'onRoomJoin');
        omitted.hasWhoQuery = Object.hasOwn(opts, 'onWhoQuery');
        return { destroy() {} };
      },
      worldEnv: null,
      hud: null,
      interaction: null,
      combat: null,
      character: null,
      economy: null,
      space: null,
    },
  });

  assert.deepEqual(omitted, { hasChatSend: false, hasRoomJoin: false, hasWhoQuery: false });
  overlay2.destroy();
});

test('owned public panel files keep zero unsafe DOM sinks, zero ../lib imports, and clean branding', () => {
  const owned = [
    'public/parity-space.js',
    'public/parity-character.js',
    'public/parity-interaction.js',
    'public/parity-mount.js',
  ];
  const unsafeRe = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b|\bnew\s+Function\b/;
  const libImportRe = /['"]\.\.\/lib\//;
  const brandRe = new RegExp(`\\b(?:${'leg' + 'ends'}|${'led' + 'gend'})\\b`, 'i');

  for (const rel of owned) {
    const src = readFileSync(join(REPO_ROOT, rel), 'utf8');
    assert.equal(unsafeRe.test(src), false, `${rel} contains unsafe DOM/eval sink`);
    assert.equal(libImportRe.test(src), false, `${rel} imports from ../lib/`);
    assert.equal(brandRe.test(src), false, `${rel} contains forbidden branding`);
  }
});
