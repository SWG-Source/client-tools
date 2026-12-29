import test from 'node:test';
import assert from 'node:assert/strict';

import { mountSpacePanel } from '../public/parity-space.js';

function makeMockDom() {
  class MockElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.type = '';
      this.name = '';
      this.placeholder = '';
      this.rows = 0;
      this.disabled = false;
      this.hidden = false;
      this.checked = false;
      this.dataset = {};
      this.style = {};
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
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

    removeAttribute(name) {
      this.attrs.delete(name);
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }

    appendChild(child) {
      if (!child) return child;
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
  }

  const doc = {
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    createTextNode(text) {
      const el = new MockElement('#text', doc);
      el.textContent = String(text);
      return el;
    },
  };

  return { doc, container: doc.createElement('div') };
}

function makeRuntime(initialSnap = {}) {
  let snap = initialSnap;
  const subs = new Set();
  return {
    getSnapshot() {
      return snap;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    push(next) {
      snap = next;
      for (const fn of subs) fn(next);
    },
    get subscriberCount() {
      return subs.size;
    },
  };
}

const FUZZ_CONTAINERS = [[null], [undefined], [42], 'bad', 123, {}];
const FUZZ_TOP_LEVEL = [{}, [null], [undefined], [42], 'bad', 123, null, undefined];

function setPath(target, path, value) {
  const parts = path.split('.');
  let cur = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!cur[key] || typeof cur[key] !== 'object') {
      cur[key] = {};
    }
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

const PANEL_SPECS = [
  {
    name: 'parity-space',
    mount: mountSpacePanel,
    paths: ['ship', 'ship.components', 'ship.componentBalance', 'flight', 'scene', 'radar', 'radar.contacts', 'missiles', 'missiles.active', 'weapons', 'weapons.registeredWeapons', 'weapons.groups', 'hyperspace', 'hyperspace.zones', 'miningSale', 'spaceGroup', 'spaceGroup.launchInvites', 'spaceGroup.terminals', 'msco'],
  },
];

for (const spec of PANEL_SPECS) {
  test(`tier3a fuzz: ${spec.name} survives malformed snapshots and destroys cleanly`, () => {
    const { doc, container } = makeMockDom();
    const runtime = makeRuntime({});
    const panel = spec.mount(container, runtime, { document: doc });

    assert.equal(typeof panel.update, 'function');
    assert.equal(typeof panel.destroy, 'function');

    // Top-level fuzz inputs
    for (const payload of FUZZ_TOP_LEVEL) {
      assert.doesNotThrow(
        () => panel.update(payload),
        `${spec.name} threw on top-level payload ${JSON.stringify(payload)}`,
      );
      assert.doesNotThrow(
        () => runtime.push(payload),
        `${spec.name} threw on subscribed top-level payload ${JSON.stringify(payload)}`,
      );
    }

    // Per-field array/container fuzz inputs
    const tabButtons = spec.clickTabs
      ? panel.el.findAll((el) => el.getAttribute('role') === 'tab')
      : [];

    const runAcrossTabs = (snap, label) => {
      assert.doesNotThrow(() => panel.update(snap), `${spec.name} threw on ${label}`);
      for (const btn of tabButtons) {
        assert.doesNotThrow(() => btn.dispatch('click'), `${spec.name} tab click threw on ${label}`);
        assert.doesNotThrow(() => panel.update(snap), `${spec.name} post-tab update threw on ${label}`);
      }
    };

    for (const path of spec.paths) {
      for (const val of FUZZ_CONTAINERS) {
        const snap = {};
        setPath(snap, path, val);
        runAcrossTabs(snap, `${path}=${JSON.stringify(val)}`);
      }
    }

    if (typeof spec.extraSnaps === 'function') {
      for (const val of FUZZ_CONTAINERS) {
        for (const snap of spec.extraSnaps(val)) {
          runAcrossTabs(snap, `extra(${JSON.stringify(val)})`);
        }
      }
    }

    // Also verify mounting directly with each top-level fuzz snapshot survives and destroys cleanly
    for (const payload of FUZZ_TOP_LEVEL) {
      const m = makeMockDom();
      const rt = makeRuntime(payload);
      const p = spec.mount(m.container, rt, { document: m.doc });
      assert.doesNotThrow(() => p.destroy(), `${spec.name} destroy threw for initial ${JSON.stringify(payload)}`);
    }

    // Verify destroy unsubscribes, detaches, is idempotent, and post-destroy update is a no-op
    assert.doesNotThrow(() => panel.destroy());
    assert.equal(runtime.subscriberCount, 0, `${spec.name} leaked subscriber after destroy()`);
    assert.equal(container.children.length, 0, `${spec.name} did not detach root element on destroy()`);
    assert.doesNotThrow(() => panel.update({}));
    assert.doesNotThrow(() => panel.destroy());
  });
}
