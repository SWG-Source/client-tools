import test from 'node:test';
import assert from 'node:assert/strict';

import { mountEconomyPanel } from '../public/parity-economy.js';

function createMockElement(tag, ownerDocument) {
  const attrs = new Map();
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    ownerDocument,
    parentNode: null,
    children: [],
    childNodes: [],
    className: '',
    textContent: '',
    value: '',
    type: '',
    placeholder: '',
    min: '',
    max: '',
    step: '',
    hidden: false,
    disabled: false,
    selected: false,
    dataset: {},
    style: {},
    get firstChild() {
      return this.children[0] ?? null;
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      this.childNodes = this.children;
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        this.childNodes = this.children;
        child.parentNode = null;
      }
      return child;
    },
    replaceChildren(...next) {
      for (const ch of this.children) {
        ch.parentNode = null;
      }
      this.children = [];
      this.childNodes = this.children;
      for (const ch of next) {
        this.appendChild(ch);
      }
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    },
    setAttribute(name, value) {
      attrs.set(String(name), String(value));
    },
    getAttribute(name) {
      return attrs.get(String(name)) ?? null;
    },
    removeAttribute(name) {
      attrs.delete(String(name));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
    },
    _attrs: attrs,
    _listeners: listeners,
  };
  return node;
}

function createMockDocument() {
  const doc = {
    createElement(tag) {
      return createMockElement(tag, doc);
    },
  };
  return doc;
}

function createRuntime(initialSnap) {
  let snap = initialSnap;
  const subs = new Set();
  let unsubscribed = 0;
  return {
    getSnapshot() {
      return snap;
    },
    subscribe(cb) {
      subs.add(cb);
      return () => {
        subs.delete(cb);
        unsubscribed += 1;
      };
    },
    estimateYieldPerHour() {
      return null;
    },
    _emit(next) {
      snap = next;
      for (const cb of [...subs]) cb(next);
    },
    _subCount() {
      return subs.size;
    },
    _unsubCount() {
      return unsubscribed;
    },
  };
}

function findButtons(root, predicate) {
  const out = [];
  function walk(node) {
    if (!node) return;
    if (node.tagName === 'BUTTON' && predicate(node)) out.push(node);
    for (const ch of node.children ?? []) walk(ch);
  }
  walk(root);
  return out;
}

const BAD_ARRAY = [null, undefined, 42, 'bad', NaN, Infinity, [], {}];

const PRIMITIVE_FUZZ_VALUES = [
  {},
  [null],
  [undefined],
  [42],
  'bad',
  123,
  NaN,
  Infinity,
  -Infinity,
  null,
  undefined,
];

const PANEL_SPECS = [
  {
    name: 'parity-economy',
    mount: mountEconomyPanel,
    tabs: ['default'],
    nestedFuzz: [
      {
        money: 'bad',
        bazaar: { lastResponses: { bid: 'bad' }, pageView: { items: [...BAD_ARRAY, { key: 'k1', name: null, price: NaN, highBid: Infinity }] } },
        vendor: { ownership: 'bad' },
        survey: { hasSurvey: true, resources: BAD_ARRAY, maxEfficiency: NaN, samples: 'bad', lastToolSurvey: { points: [...BAD_ARRAY, { nx: NaN, ny: 0, efficiency: Infinity }] } },
        harvester: { status: 'bad', resources: BAD_ARRAY },
        crafting: { slots: BAD_ARRAY },
      },
      { bazaar: null, vendor: 42, survey: 'bad', harvester: null, crafting: 123 },
    ],
  },
];

for (const spec of PANEL_SPECS) {
  test(`fuzz tier1: ${spec.name} handles malformed snapshots across all tabs without throwing`, () => {
    assert.equal(typeof spec.mount, 'function', `${spec.name} mount export must be a function`);

    for (const tab of spec.tabs) {
      const doc = createMockDocument();
      const container = doc.createElement('div');
      const runtime = createRuntime(spec.nestedFuzz[0]);
      const opts = { document: doc };
      if (tab !== 'default') opts.initialTab = tab;

      const panel = spec.mount(container, runtime, opts);
      assert.ok(panel && panel.el, `${spec.name} must return { el, update, destroy }`);
      assert.equal(container.children.length, 1, `${spec.name} should mount into container`);

      for (const bad of PRIMITIVE_FUZZ_VALUES) {
        assert.doesNotThrow(() => panel.update(bad), `${spec.name} (${tab}) update(${String(bad)})`);
        assert.doesNotThrow(() => runtime._emit(bad), `${spec.name} (${tab}) emit(${String(bad)})`);
      }

      for (const nested of spec.nestedFuzz) {
        assert.doesNotThrow(() => panel.update(nested), `${spec.name} (${tab}) update(nested)`);
        assert.doesNotThrow(() => runtime._emit(nested), `${spec.name} (${tab}) emit(nested)`);
      }

      // Click every tab button to verify tab-switched renders on last fuzz state
      const tabButtons = findButtons(
        panel.el,
        (btn) => btn.getAttribute('role') === 'tab' || Boolean(btn.dataset?.tabId) || Boolean(btn.dataset?.tab),
      );
      for (const btn of tabButtons) {
        assert.doesNotThrow(() => btn.dispatchEvent('click'), `${spec.name} tab click`);
      }

      assert.doesNotThrow(() => panel.destroy(), `${spec.name} (${tab}) destroy()`);
      assert.equal(runtime._subCount(), 0, `${spec.name} (${tab}) must unsubscribe on destroy()`);
      assert.equal(container.children.length, 0, `${spec.name} (${tab}) must detach on destroy()`);

      // Idempotent destroy and no-op post-destroy update
      assert.doesNotThrow(() => panel.destroy(), `${spec.name} (${tab}) second destroy()`);
      assert.doesNotThrow(() => panel.update({}), `${spec.name} (${tab}) update after destroy()`);
    }
  });

  test(`fuzz tier1: ${spec.name} mounts cleanly with each primitive fuzz snapshot`, () => {
    for (const bad of PRIMITIVE_FUZZ_VALUES) {
      const doc = createMockDocument();
      const container = doc.createElement('div');
      const runtime = createRuntime(bad);
      let panel;
      assert.doesNotThrow(() => {
        panel = spec.mount(container, runtime, { document: doc });
      }, `${spec.name} mount with snapshot=${String(bad)}`);
      assert.ok(panel?.el);
      assert.doesNotThrow(() => panel.destroy());
      assert.equal(container.children.length, 0);
    }
  });
}
