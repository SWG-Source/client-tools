import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SWG_DEFAULT_KEYMAP,
  attachParityShortcuts,
  resolveParityShortcut,
} from '../public/parity-shortcuts.js';
import { mountLiveParityOverlay } from '../public/parity-mount.js';
import { PARITY_TIERS, createParityShell } from '../public/parity-shell.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
import { buildAllScenarios } from '../lib/parity/protocol-simulator.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHORTCUTS_PATH = join(REPO_ROOT, 'public/parity-shortcuts.js');
const MOUNT_PATH = join(REPO_ROOT, 'public/parity-mount.js');

function createMockDom() {
  let activeElement = null;
  let activeListenerCount = 0;

  class MockClassList {
    constructor() {
      this._set = new Set();
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    contains(name) {
      return this._set.has(name);
    }
    toggle(name, force) {
      if (force === true) {
        this._set.add(name);
        return true;
      }
      if (force === false) {
        this._set.delete(name);
        return false;
      }
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
  }

  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.classList = new MockClassList();
      this.textContent = '';
      this.className = '';
      this.id = '';
      this.type = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.isContentEditable = false;
      this.focused = 0;
    }

    get firstChild() {
      return this.children.length > 0 ? this.children[0] : null;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
      if (name === 'value') this.value = str;
      if (name.startsWith('data-')) {
        const camel = name
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    removeAttribute(name) {
      this.attrs.delete(name);
    }

    appendChild(child) {
      if (child.parentNode) {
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
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }

    addEventListener(type, fn) {
      let list = this.listeners.get(type);
      if (!list) {
        list = [];
        this.listeners.set(type, list);
      }
      list.push(fn);
      activeListenerCount += 1;
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) {
        list.splice(idx, 1);
        activeListenerCount -= 1;
      }
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: event.key,
        code: event.code,
        repeat: Boolean(event.repeat),
        ctrlKey: Boolean(event.ctrlKey),
        altKey: Boolean(event.altKey),
        metaKey: Boolean(event.metaKey),
        shiftKey: Boolean(event.shiftKey),
        defaultPrevented: Boolean(event.defaultPrevented),
        target: event.target ?? this,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      let node = this;
      while (node) {
        const list = node.listeners.get(evt.type);
        if (list) {
          for (const fn of [...list]) {
            fn(evt);
          }
        }
        node = node.parentNode;
      }
      return evt;
    }

    focus() {
      this.focused += 1;
      activeElement = this;
    }

    queryAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) {
        child.queryAll(predicate, out);
      }
      return out;
    }
  }

  const docListeners = new Map();
  const doc = {
    body: null,
    createElement(tag) {
      return new MockElement(tag);
    },
    addEventListener(type, fn) {
      let list = docListeners.get(type);
      if (!list) {
        list = [];
        docListeners.set(type, list);
      }
      list.push(fn);
      activeListenerCount += 1;
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) {
        list.splice(idx, 1);
        activeListenerCount -= 1;
      }
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: event.key,
        code: event.code,
        repeat: Boolean(event.repeat),
        ctrlKey: Boolean(event.ctrlKey),
        altKey: Boolean(event.altKey),
        metaKey: Boolean(event.metaKey),
        shiftKey: Boolean(event.shiftKey),
        defaultPrevented: Boolean(event.defaultPrevented),
        target: event.target ?? doc,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      const list = docListeners.get(evt.type);
      if (list) {
        for (const fn of [...list]) {
          fn(evt);
        }
      }
      return evt;
    },
    set activeElement(el) {
      activeElement = el;
    },
    get activeElement() {
      return activeElement;
    },
    get activeListenerCount() {
      return activeListenerCount;
    },
  };

  const body = new MockElement('body');
  const container = new MockElement('div');
  body.appendChild(container);
  doc.body = body;

  return { doc, body, container, MockElement };
}

test('SWG_DEFAULT_KEYMAP is frozen and maps all required classic SWG keys and Alt+0..7/Alt+P', () => {
  assert.equal(Object.isFrozen(SWG_DEFAULT_KEYMAP), true);

  const expectedTierBindings = [
    ['C', 4, 'character'],
    ['I', 4, 'character'],
    ['K', 4, 'character'],
    ['M', 6, 'galaxy'],
    ['V', 6, 'galaxy'],
    ['J', 6, 'galaxy'],
    ['O', 6, 'galaxy'],
    ['B', 5, 'economy'],
    ['T', 2, 'interaction'],
    ['Alt+0', 0, 'worldEnv'],
    ['Alt+1', 1, 'hud'],
    ['Alt+2', 2, 'interaction'],
    ['Alt+3', 3, 'combat'],
    ['Alt+4', 4, 'character'],
    ['Alt+5', 5, 'economy'],
    ['Alt+6', 6, 'galaxy'],
    ['Alt+7', 7, 'space'],
  ];

  for (const [combo, tierId, tierKey] of expectedTierBindings) {
    assert.ok(Object.hasOwn(SWG_DEFAULT_KEYMAP, combo), `Missing binding ${combo}`);
    const entry = SWG_DEFAULT_KEYMAP[combo];
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(entry.action, 'tier');
    assert.equal(entry.tierId, tierId);
    assert.equal(entry.tierKey, tierKey);
  }

  assert.equal(SWG_DEFAULT_KEYMAP['Alt+P'].action, 'toggle');
  assert.equal(Object.isFrozen(SWG_DEFAULT_KEYMAP['Alt+P']), true);
});

test('resolveParityShortcut resolves case-insensitively, guards editables and unexpected Ctrl/Meta modifiers, and honors custom keymaps', () => {
  assert.equal(resolveParityShortcut({ key: 'c' })?.tierId, 4);
  assert.equal(resolveParityShortcut({ key: 'C' })?.tierId, 4);
  assert.equal(resolveParityShortcut({ key: 'i' })?.tierId, 4);
  assert.equal(resolveParityShortcut({ key: 'k' })?.tierId, 4);
  assert.equal(resolveParityShortcut({ key: 'm' })?.tierId, 6);
  assert.equal(resolveParityShortcut({ key: 'v' })?.tierId, 6);
  assert.equal(resolveParityShortcut({ key: 'j' })?.tierId, 6);
  assert.equal(resolveParityShortcut({ key: 'o' })?.tierId, 6);
  assert.equal(resolveParityShortcut({ key: 'b' })?.tierId, 5);
  assert.equal(resolveParityShortcut({ key: 't' })?.tierId, 2);

  assert.equal(resolveParityShortcut({ key: 'p', altKey: true })?.action, 'toggle');
  // macOS Alt+P glyph fallback via event.code
  assert.equal(resolveParityShortcut({ key: 'π', code: 'KeyP', altKey: true })?.action, 'toggle');
  assert.equal(resolveParityShortcut({ key: 'º', code: 'Digit0', altKey: true })?.tierId, 0);

  for (let id = 0; id <= 7; id += 1) {
    assert.equal(resolveParityShortcut({ key: String(id), altKey: true })?.tierId, id);
  }

  // Unbound plain/alt combinations
  assert.equal(resolveParityShortcut({ key: 'p' }), null);
  assert.equal(resolveParityShortcut({ key: '0' }), null);
  assert.equal(resolveParityShortcut({ key: 'c', altKey: true }), null);
  assert.equal(resolveParityShortcut({ key: 'q' }), null);

  // Repeat & defaultPrevented
  assert.equal(resolveParityShortcut({ key: 'c', repeat: true }), null);
  assert.equal(resolveParityShortcut({ key: 'c', defaultPrevented: true }), null);
  assert.equal(resolveParityShortcut(null), null);

  // Unexpected Ctrl/Meta modifiers
  assert.equal(resolveParityShortcut({ key: 'c', ctrlKey: true }), null);
  assert.equal(resolveParityShortcut({ key: 'm', metaKey: true }), null);
  assert.equal(resolveParityShortcut({ key: 'p', altKey: true, ctrlKey: true }), null);
  assert.equal(resolveParityShortcut({ key: '3', altKey: true, metaKey: true }), null);

  // Editable targets
  assert.equal(resolveParityShortcut({ key: 'c', target: { tagName: 'INPUT' } }), null);
  assert.equal(resolveParityShortcut({ key: 'm', target: { tagName: 'textarea' } }), null);
  assert.equal(resolveParityShortcut({ key: 'b', target: { tagName: 'SELECT' } }), null);
  assert.equal(
    resolveParityShortcut({ key: 't', target: { tagName: 'DIV', isContentEditable: true } }),
    null,
  );
  assert.equal(
    resolveParityShortcut({
      key: 'p',
      altKey: true,
      target: { tagName: 'SPAN', parentNode: { tagName: 'DIV', isContentEditable: true } },
    }),
    null,
  );

  // Custom keymap override (including explicit Ctrl binding and lowercase key)
  const custom = {
    x: 7,
    'ctrl+k': { action: 'toggle', label: 'Custom Toggle' },
  };
  assert.equal(resolveParityShortcut({ key: 'X' }, custom)?.tierId, 7);
  assert.equal(resolveParityShortcut({ key: 'c' }, custom), null);
  assert.equal(resolveParityShortcut({ key: 'k', ctrlKey: true }, custom)?.action, 'toggle');
  assert.equal(resolveParityShortcut({ key: 'k', ctrlKey: true, metaKey: true }, custom), null);
});

test('attachParityShortcuts dispatches shortcuts, suppresses editable focus/modifiers, supports setKeymap(), and cleans up idempotently', () => {
  const { doc, container, MockElement } = createMockDom();
  const shell = createParityShell(container, { document: doc, open: false });
  const observed = [];

  const shortcuts = attachParityShortcuts(doc, shell, {
    document: doc,
    onShortcut: (res) => observed.push(res.combo),
  });

  // Tier shortcut opens closed shell and activates target tier
  const cEvt = doc.dispatchEvent({ type: 'keydown', key: 'c' });
  assert.equal(cEvt.defaultPrevented, true);
  assert.equal(shell.isOpen(), true);
  assert.equal(shell.getActiveTier(), 4);

  // Walk through classic SWG binds
  for (const [key, expected] of [
    ['t', 2],
    ['b', 5],
    ['m', 6],
    ['i', 4],
    ['v', 6],
    ['k', 4],
    ['j', 6],
    ['o', 6],
  ]) {
    doc.dispatchEvent({ type: 'keydown', key });
    assert.equal(shell.getActiveTier(), expected, `Key ${key} should activate tier ${expected}`);
  }

  // Direct Alt+0..7
  for (let id = 0; id <= 7; id += 1) {
    doc.dispatchEvent({ type: 'keydown', key: String(id), altKey: true });
    assert.equal(shell.getActiveTier(), id);
  }

  // Alt+P toggles closed then open
  doc.dispatchEvent({ type: 'keydown', key: 'p', altKey: true });
  assert.equal(shell.isOpen(), false);
  doc.dispatchEvent({ type: 'keydown', key: 'p', altKey: true });
  assert.equal(shell.isOpen(), true);

  // Suppression when doc.activeElement is an INPUT
  const input = new MockElement('input');
  doc.activeElement = input;
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: doc }), true);
  const blockedEvt = doc.dispatchEvent({ type: 'keydown', key: 'c' });
  assert.equal(blockedEvt.defaultPrevented, false);
  assert.equal(shell.getActiveTier(), 7);
  doc.activeElement = null;

  // Suppression on Ctrl/Meta
  assert.equal(shortcuts.isSuppressed({ key: 'c', ctrlKey: true }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', metaKey: true }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: new MockElement('textarea') }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: new MockElement('select') }), true);
  assert.equal(shortcuts.isSuppressed({ key: 'c', target: new MockElement('div') }), false);

  // setKeymap replaces active map; null resets to defaults
  shortcuts.setKeymap({ z: 1 });
  doc.dispatchEvent({ type: 'keydown', key: 'z' });
  assert.equal(shell.getActiveTier(), 1);
  doc.dispatchEvent({ type: 'keydown', key: 'm' });
  assert.equal(shell.getActiveTier(), 1);

  shortcuts.setKeymap(null);
  doc.dispatchEvent({ type: 'keydown', key: 'm' });
  assert.equal(shell.getActiveTier(), 6);

  // Idempotent destroy removes listeners
  const countBefore = doc.activeListenerCount;
  assert.ok(countBefore > 0);
  shortcuts.destroy();
  assert.equal(doc.activeListenerCount, countBefore - 1);
  assert.equal(shortcuts.isSuppressed({ key: 'c' }), true);
  assert.equal(shortcuts.setKeymap({ q: 0 }), null);
  shortcuts.destroy();
  assert.equal(doc.activeListenerCount, countBefore - 1);

  shell.destroy();
  assert.equal(doc.activeListenerCount, 0);
  assert.ok(observed.includes('Alt+P'));
  assert.ok(observed.includes('Alt+7'));
});

test('mountLiveParityOverlay mounts all 8 real tier panels with ParityWorldSession + buildAllScenarios() fan-out and destroys cleanly', () => {
  const { doc, container } = createMockDom();
  const session = new ParityWorldSession();
  const errors = [];

  const overlay = mountLiveParityOverlay(container, {
    document: doc,
    target: doc,
    session,
    eager: true,
    open: true,
    onError: (err, info) => errors.push({ message: err?.message ?? String(err), ...info }),
  });

  assert.equal(overlay.tiers.count, 8);
  assert.deepEqual(overlay.tiers.registered, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(overlay.tiers.skipped, []);
  assert.ok(overlay.shell);
  assert.ok(overlay.shortcuts);

  // Every tier 0..7 must be mounted with zero errors
  for (const tier of PARITY_TIERS) {
    const state = overlay.shell.getTierState(tier.id);
    assert.equal(state.registered, true, `Tier ${tier.id} registered`);
    assert.equal(state.mounted, true, `Tier ${tier.id} mounted`);
    assert.equal(state.error, null, `Tier ${tier.id} has no error`);
  }
  assert.deepEqual(errors, []);

  // Verify all 8 real panel roots are present in DOM
  const panelClasses = [
    'parity-world-env-panel',
    'parity-hud',
    'parity-interaction-panel',
    'parity-combat-panel',
    'parity-character-panel',
    'parity-economy-panel',
    'parity-galaxy-panel',
    'parity-space-panel',
  ];
  for (const cls of panelClasses) {
    const matches = overlay.shell.el.queryAll((el) => el.className === cls);
    assert.equal(matches.length, 1, `Expected 1 mounted node with class ${cls}`);
  }

  // Fan out every packet from every buildAllScenarios() scenario through the shell
  const scenarios = buildAllScenarios();
  assert.equal(scenarios.length, 7);
  let totalPackets = 0;
  for (const scenario of scenarios) {
    for (const pkt of scenario.packets) {
      totalPackets += 1;
      overlay.shell.ingestPacket(pkt.bytes);
    }
  }
  assert.ok(totalPackets >= 100, `Expected >= 100 scenario packets, got ${totalPackets}`);
  assert.deepEqual(errors, [], `Expected zero panel errors during fan-out: ${JSON.stringify(errors)}`);

  const snap = session.getSnapshot();
  assert.equal(snap.stats.received, totalPackets);

  // Status text reflects real ParityWorldSession stats
  const [statusEl] = overlay.shell.el.queryAll((el) => el.className === 'parity-shell-status');
  assert.equal(
    statusEl.textContent,
    `rx ${snap.stats.received} · ok ${snap.stats.handled} · err ${snap.stats.errors}`,
  );

  // Keyboard shortcuts navigate between the mounted real panels
  doc.dispatchEvent({ type: 'keydown', key: 'b' });
  assert.equal(overlay.shell.getActiveTier(), 5);
  doc.dispatchEvent({ type: 'keydown', key: '7', altKey: true });
  assert.equal(overlay.shell.getActiveTier(), 7);
  doc.dispatchEvent({ type: 'keydown', key: 'p', altKey: true });
  assert.equal(overlay.shell.isOpen(), false);

  // Clean idempotent destroy leaves zero listeners and removes DOM root
  assert.ok(doc.activeListenerCount > 0);
  overlay.destroy();
  assert.equal(doc.activeListenerCount, 0);
  assert.equal(container.children.length, 0);
  assert.equal(overlay.shell.isOpen(), false);

  // Second destroy is a safe no-op
  overlay.destroy();
  assert.equal(doc.activeListenerCount, 0);
});

test('mountLiveParityOverlay supports injected modules (namespace, function, flat panelKey, skip), custom runtimes, and lazy closed start', () => {
  const { doc, container } = createMockDom();
  const mountedLog = [];
  const destroyedLog = [];

  const overlay = mountLiveParityOverlay(container, {
    document: doc,
    target: doc,
    open: false,
    eager: false,
    runtimes: {
      worldEnv: { id: 'rt-world' },
      3: { id: 'rt-combat' },
    },
    modules: {
      worldEnv: (el, rt) => {
        mountedLog.push(['worldEnv', rt?.id ?? null]);
        return { destroy: () => destroyedLog.push('worldEnv') };
      },
      mountHudPanel: (el, _rt, ctx) => {
        mountedLog.push(['hud', ctx.tier.id]);
        return { destroy: () => destroyedLog.push('hud') };
      },
      combat: {
        mountCombatPanel: (_el, rt) => {
          mountedLog.push(['combat', rt?.id ?? null]);
          return { destroy: () => destroyedLog.push('combat') };
        },
      },
      space: null,
    },
  });

  assert.equal(overlay.tiers.count, 7);
  assert.deepEqual(overlay.tiers.skipped, ['space']);
  assert.equal(overlay.shell.isOpen(), false);
  assert.deepEqual(mountedLog, []);

  // Pressing Alt+P opens shell and mounts active tier (0: worldEnv)
  doc.dispatchEvent({ type: 'keydown', key: 'p', altKey: true });
  assert.equal(overlay.shell.isOpen(), true);
  assert.deepEqual(mountedLog, [['worldEnv', 'rt-world']]);

  // Pressing Alt+1 mounts hud
  doc.dispatchEvent({ type: 'keydown', key: '1', altKey: true });
  assert.deepEqual(mountedLog, [
    ['worldEnv', 'rt-world'],
    ['hud', 1],
  ]);

  // Pressing Alt+3 mounts combat with numeric runtime key
  doc.dispatchEvent({ type: 'keydown', key: '3', altKey: true });
  assert.deepEqual(mountedLog, [
    ['worldEnv', 'rt-world'],
    ['hud', 1],
    ['combat', 'rt-combat'],
  ]);

  overlay.destroy();
  assert.deepEqual(destroyedLog, ['worldEnv', 'hud', 'combat']);
  assert.equal(doc.activeListenerCount, 0);
});

test('public/parity-shortcuts.js and public/parity-mount.js contain zero unsafe HTML sinks, dynamic eval, or Node-only globals', () => {
  const forbiddenPatterns = [
    ['innerHTML', /\binnerHTML\b/],
    ['outerHTML', /\bouterHTML\b/],
    ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
    ['document.write', /\bdocument\.write\b/],
    ['eval()', /\beval\s*\(/],
    ['new Function', /\bnew\s+Function\b/],
    ['process global', /\bprocess\./],
    ['Buffer global', /\bBuffer\./],
    ['require()', /\brequire\s*\(/],
    ['node: import', /['"]node:/],
  ];

  for (const [label, path] of [
    ['public/parity-shortcuts.js', SHORTCUTS_PATH],
    ['public/parity-mount.js', MOUNT_PATH],
  ]) {
    const src = readFileSync(path, 'utf8');
    for (const [rule, re] of forbiddenPatterns) {
      assert.equal(re.test(src), false, `${label} must not contain ${rule}`);
    }
  }
});
