import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PARITY_TIERS,
  createParityShell,
  mountAllParityTiers,
} from '../public/parity-shell.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
import {
  buildCombatScenario,
  buildOutdoorWorldScenario,
} from '../lib/parity/protocol-simulator.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHELL_PATH = join(REPO_ROOT, 'public/parity-shell.js');

function createMockDom() {
  let activeElement = null;
  let activeListenerCount = 0;

  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.textContent = '';
      this.className = '';
      this.id = '';
      this.type = '';
      this.hidden = false;
      this.focused = 0;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === 'id') this.id = str;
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
        repeat: Boolean(event.repeat),
        ctrlKey: Boolean(event.ctrlKey),
        altKey: Boolean(event.altKey),
        metaKey: Boolean(event.metaKey),
        defaultPrevented: false,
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

    queryByRole(role) {
      return this.queryAll((el) => el.getAttribute('role') === role);
    }

    countListeners() {
      let total = 0;
      for (const list of this.listeners.values()) total += list.length;
      for (const child of this.children) total += child.countListeners();
      return total;
    }
  }

  const doc = {
    createElement(tag) {
      return new MockElement(tag);
    },
    get activeElement() {
      return activeElement;
    },
    get activeListenerCount() {
      return activeListenerCount;
    },
  };

  const container = new MockElement('div');
  return { doc, container, MockElement };
}

test('PARITY_TIERS defines frozen Tier 0-7 metadata with expected keys and panelKeys', () => {
  assert.equal(Object.isFrozen(PARITY_TIERS), true);
  assert.equal(PARITY_TIERS.length, 8);
  assert.deepEqual(
    PARITY_TIERS.map((t) => [t.id, t.key, t.panelKey]),
    [
      [0, 'worldEnv', 'mountWorldEnvPanel'],
      [1, 'hud', 'mountHudPanel'],
      [2, 'interaction', 'mountInteractionPanel'],
      [3, 'combat', 'mountCombatPanel'],
      [4, 'character', 'mountCharacterPanel'],
      [5, 'economy', 'mountEconomyPanel'],
      [6, 'galaxy', 'mountGalaxyPanel'],
      [7, 'space', 'mountSpacePanel'],
    ],
  );
  for (const tier of PARITY_TIERS) {
    assert.equal(Object.isFrozen(tier), true);
    assert.equal(typeof tier.label, 'string');
    assert.ok(tier.label.length > 0);
  }
});

test('renders accessible tablist/tabs/tabpanels and handles click + keyboard navigation', () => {
  const { doc, container, MockElement } = createMockDom();
  const changes = [];
  let closedCount = 0;
  const shell = createParityShell(container, {
    document: doc,
    idPrefix: 'test-shell',
    onTierChange: (id, meta) => changes.push([id, meta.key]),
    onClose: () => { closedCount += 1; },
  });

  const [tablist] = shell.el.queryByRole('tablist');
  const tabs = shell.el.queryByRole('tab');
  const panels = shell.el.queryByRole('tabpanel');

  assert.ok(tablist);
  assert.equal(tabs.length, 8);
  assert.equal(panels.length, 8);

  for (let i = 0; i < 8; i += 1) {
    assert.equal(tabs[i].getAttribute('aria-controls'), panels[i].getAttribute('id'));
    assert.equal(panels[i].getAttribute('aria-labelledby'), tabs[i].getAttribute('id'));
    assert.equal(tabs[i].getAttribute('aria-selected'), i === 0 ? 'true' : 'false');
    assert.equal(tabs[i].getAttribute('tabindex'), i === 0 ? '0' : '-1');
    assert.equal(panels[i].hidden, i !== 0);
  }

  // ArrowRight advances 0 -> 1 and moves focus
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(shell.getActiveTier(), 1);
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[1].getAttribute('tabindex'), '0');
  assert.equal(tabs[0].getAttribute('aria-selected'), 'false');
  assert.equal(tabs[0].getAttribute('tabindex'), '-1');
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[0].hidden, true);
  assert.equal(doc.activeElement, tabs[1]);

  // End jumps to 7
  tabs[1].dispatchEvent({ type: 'keydown', key: 'End' });
  assert.equal(shell.getActiveTier(), 7);
  assert.equal(doc.activeElement, tabs[7]);

  // ArrowRight wraps 7 -> 0
  tabs[7].dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(shell.getActiveTier(), 0);
  assert.equal(doc.activeElement, tabs[0]);

  // ArrowLeft wraps 0 -> 7
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(shell.getActiveTier(), 7);
  assert.equal(doc.activeElement, tabs[7]);

  // Home jumps to 0
  tabs[7].dispatchEvent({ type: 'keydown', key: 'Home' });
  assert.equal(shell.getActiveTier(), 0);
  assert.equal(doc.activeElement, tabs[0]);

  // Editable targets and modifier keys ignore arrow nav
  const input = new MockElement('input');
  tablist.appendChild(input);
  input.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(shell.getActiveTier(), 0);
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight', ctrlKey: true });
  assert.equal(shell.getActiveTier(), 0);
  tablist.removeChild(input);

  // Clicking a tab activates it
  tabs[4].dispatchEvent({ type: 'click' });
  assert.equal(shell.getActiveTier(), 4);

  // Repeated Escape does not close; single Escape closes once and focuses toggle button
  const toggleBtn = shell.el.queryAll((el) => el.className === 'parity-shell-toggle')[0];
  tabs[4].dispatchEvent({ type: 'keydown', key: 'Escape', repeat: true });
  assert.equal(shell.isOpen(), true);
  tabs[4].dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shell.isOpen(), false);
  assert.equal(closedCount, 1);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(toggleBtn.textContent, 'Open');
  assert.equal(doc.activeElement, toggleBtn);

  // Escape while already closed is a no-op
  shell.el.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(closedCount, 1);

  assert.deepEqual(changes, [
    [1, 'hud'],
    [7, 'space'],
    [0, 'worldEnv'],
    [7, 'space'],
    [0, 'worldEnv'],
    [4, 'character'],
  ]);

  shell.destroy();
  assert.equal(doc.activeListenerCount, 0);
});

test('supports lazy vs eager mounting, closed start, toggle open/close, and re-registration', () => {
  const { doc, container } = createMockDom();
  const events = [];

  // Lazy with open: false defers even tier 0 until opened
  const lazyClosed = createParityShell(container, {
    document: doc,
    open: false,
    onToggle: (state) => events.push(['toggle', state]),
  });
  assert.equal(lazyClosed.isOpen(), false);
  const toggleBtn = lazyClosed.el.queryAll((el) => el.className === 'parity-shell-toggle')[0];
  const body = lazyClosed.el.queryAll((el) => el.className === 'parity-shell-body')[0];
  assert.equal(body.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  for (const tier of PARITY_TIERS) {
    assert.equal(
      lazyClosed.registerTier(tier.id, () => {
        events.push(['mount', tier.id]);
        return { destroy: () => events.push(['destroy', tier.id]) };
      }),
      true,
    );
  }
  assert.equal(lazyClosed.getTierState(0).mounted, false);
  assert.equal(lazyClosed.getTierState(3).mounted, false);

  // Toggle open mounts only active tier (0)
  assert.equal(lazyClosed.toggle(), true);
  assert.equal(lazyClosed.isOpen(), true);
  assert.equal(body.hidden, false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(lazyClosed.getTierState(0).mounted, true);
  assert.equal(lazyClosed.getTierState(3).mounted, false);

  // Activating tier 3 lazily mounts tier 3
  assert.equal(lazyClosed.setActiveTier(3), true);
  assert.equal(lazyClosed.getTierState(3).mounted, true);
  assert.equal(lazyClosed.getTierState(5).mounted, false);

  // Re-registering mounted tier 3 destroys previous instance and remounts
  assert.equal(
    lazyClosed.registerTier(3, () => {
      events.push(['mount-v2', 3]);
      return { dispose: () => events.push(['dispose-v2', 3]) };
    }),
    true,
  );
  assert.deepEqual(events, [
    ['mount', 0],
    ['toggle', true],
    ['mount', 3],
    ['destroy', 3],
    ['mount-v2', 3],
  ]);

  // Toggle button click closes shell
  toggleBtn.dispatchEvent({ type: 'click' });
  assert.equal(lazyClosed.isOpen(), false);
  assert.equal(lazyClosed.toggle(true), true);
  assert.equal(lazyClosed.isOpen(), true);
  assert.equal(lazyClosed.toggle(false), false);

  lazyClosed.destroy();

  // Eager mode mounts all 8 tiers immediately on register
  const mounted = [];
  const eagerShell = createParityShell(container, {
    document: doc,
    eager: true,
    open: false,
  });
  const specMap = {};
  for (const tier of PARITY_TIERS) {
    specMap[tier.key] = {
      mount: (_el, runtime) => {
        mounted.push([tier.id, runtime.tag]);
        return { unmount: () => {} };
      },
      runtime: { tag: tier.key },
    };
  }
  const summary = mountAllParityTiers(eagerShell, specMap);
  assert.equal(summary.count, 8);
  assert.deepEqual(summary.registered, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(summary.skipped, []);
  assert.equal(mounted.length, 8);
  for (const tier of PARITY_TIERS) {
    assert.equal(eagerShell.getTierState(tier.id).mounted, true);
  }

  // Partial map gracefully skips missing and invalid entries
  const partialShell = createParityShell(container, { document: doc });
  const partial = mountAllParityTiers(partialShell, {
    worldEnv: { mount: () => ({}), runtime: null },
    combat: { mount: 'not-a-function' },
    space: { mount: () => ({}), runtime: null },
  });
  assert.deepEqual(partial.registered, [0, 7]);
  assert.deepEqual(partial.skipped, [
    'hud',
    'interaction',
    'combat',
    'character',
    'economy',
    'galaxy',
  ]);
  assert.equal(partial.count, 2);

  eagerShell.destroy();
  partialShell.destroy();
  assert.equal(doc.activeListenerCount, 0);
});

test('fans out updateFromSession and ingestPacket with real ParityWorldSession and binary packets', () => {
  const { doc, container } = createMockDom();
  const session = new ParityWorldSession();
  const reportedErrors = [];
  const receivedSnapshots = { worldEnv: [], combat: [], hud: [], galaxy: [] };
  const receivedPackets = { worldEnv: [], combat: [], galaxy: [] };

  const shell = createParityShell(container, {
    document: doc,
    session,
    onAction: (action) => action,
    onError: (_err, info) => reportedErrors.push(info),
  });

  // Register tier 0 (active -> mounted immediately) using updateFromSession + ingestPacket
  shell.registerTier(0, (panelEl, runtime, ctx) => {
    assert.equal(runtime.id, 'world');
    assert.equal(ctx.tier.key, 'worldEnv');
    assert.equal(ctx.session, session);
    assert.equal(typeof ctx.onAction, 'function');
    const note = doc.createElement('span');
    panelEl.appendChild(note);
    return {
      updateFromSession(snap) {
        receivedSnapshots.worldEnv.push(snap);
        note.textContent = `rx:${snap?.stats?.received ?? 0}`;
      },
      ingestPacket(bytes, res) {
        receivedPackets.worldEnv.push({ length: bytes.byteLength, name: res?.name ?? null });
      },
    };
  }, { id: 'world' });

  // Register tier 1 with a throwing updater to verify fault isolation
  shell.registerTier(1, () => ({
    update() {
      throw new Error('hud boom');
    },
  }));

  // Register tier 3 (lazy until activated) using update + onPacket aliases
  shell.registerTier(3, () => ({
    update(snap) {
      receivedSnapshots.combat.push(snap);
    },
    onPacket(bytes, res) {
      receivedPackets.combat.push({ length: bytes.byteLength, name: res?.name ?? null });
    },
  }));

  // Register tier 6 (stays unmounted) using render alias
  shell.registerTier(6, () => ({
    render(snap) {
      receivedSnapshots.galaxy.push(snap);
    },
  }));

  const outdoor = buildOutdoorWorldScenario();
  const combat = buildCombatScenario();
  const firstPackets = outdoor.packets.slice(0, 4);

  for (const pkt of firstPackets) {
    const res = shell.ingestPacket(pkt.bytes);
    assert.equal(res.errors.length, 0);
    assert.equal(res.delivered, 1);
  }

  assert.equal(receivedPackets.worldEnv.length, firstPackets.length);
  assert.equal(receivedSnapshots.worldEnv.length, firstPackets.length);
  assert.equal(receivedPackets.combat.length, 0);
  assert.equal(receivedSnapshots.combat.length, 0);

  const statusEl = shell.el.queryAll((el) => el.className === 'parity-shell-status')[0];
  const snapAfterOutdoor = session.getSnapshot();
  assert.equal(
    statusEl.textContent,
    `rx ${snapAfterOutdoor.stats.received} · ok ${snapAfterOutdoor.stats.handled} · err ${snapAfterOutdoor.stats.errors}`,
  );

  // Activating tier 3 lazily mounts it and syncs cached lastSnapshot immediately
  shell.setActiveTier(3);
  assert.equal(receivedSnapshots.combat.length, 1);
  assert.equal(
    receivedSnapshots.combat[0].stats.received,
    snapAfterOutdoor.stats.received,
  );

  // Subsequent combat binary packets fan out to both mounted tier 0 and tier 3
  for (const pkt of combat.packets.slice(0, 4)) {
    const res = shell.ingestPacket(pkt.bytes);
    assert.equal(res.delivered, 2);
  }
  assert.equal(receivedPackets.worldEnv.length, 8);
  assert.equal(receivedPackets.combat.length, 4);

  // Activate throwing tier 1; error must be isolated and recorded
  shell.setActiveTier(1);
  const updateRes = shell.updateFromSession();
  assert.equal(updateRes.delivered, 2);
  assert.equal(updateRes.errors.length, 1);
  assert.equal(updateRes.errors[0].tierId, 1);
  assert.equal(shell.getTierState(1).error, 'hud boom');
  assert.equal(reportedErrors.some((e) => e.tierId === 1 && e.stage === 'update'), true);

  // Unmounted tier 6 still has zero deliveries
  assert.equal(receivedSnapshots.galaxy.length, 0);
  assert.equal(shell.getTierState(6).mounted, false);

  // Malformed/invalid packet input must never throw
  const badRes = shell.ingestPacket('not-bytes');
  assert.equal(badRes.ok, false);

  // Standalone shell without session validates Uint8Array without throwing
  const standalone = createParityShell(container, { document: doc });
  const badStandalone = standalone.ingestPacket(12345);
  assert.equal(badStandalone.ok, false);
  assert.equal(badStandalone.errors[0].stage, 'validate');

  shell.destroy();
  standalone.destroy();
  assert.equal(doc.activeListenerCount, 0);
});

test('destroy() removes every listener, destroys every mounted panel safely, and is idempotent', () => {
  const { doc, container } = createMockDom();
  const destroyed = [];
  const shell = createParityShell(container, {
    document: doc,
    eager: true,
    onError: () => {},
  });

  shell.registerTier(0, () => ({ destroy: () => destroyed.push(0) }));
  shell.registerTier(1, () => ({
    destroy: () => {
      destroyed.push(1);
      throw new Error('destroy boom');
    },
  }));
  shell.registerTier(2, () => ({ dispose: () => destroyed.push(2) }));
  shell.registerTier(3, () => ({ unmount: () => destroyed.push(3) }));

  assert.ok(doc.activeListenerCount > 0);
  assert.equal(container.children.length, 1);

  shell.destroy();
  assert.equal(doc.activeListenerCount, 0);
  assert.equal(container.children.length, 0);
  assert.deepEqual(destroyed, [0, 1, 2, 3]);
  assert.equal(shell.isOpen(), false);
  assert.equal(shell.getTierState(0).mounted, false);
  assert.equal(shell.setActiveTier(2), false);
  assert.equal(shell.toggle(true), false);
  assert.equal(shell.registerTier(4, () => ({})), false);
  assert.deepEqual(shell.updateFromSession({}), { delivered: 0, errors: [] });
  assert.equal(shell.ingestPacket(new Uint8Array([1, 2])).ok, false);

  // Second destroy is a safe no-op
  shell.destroy();
  assert.deepEqual(destroyed, [0, 1, 2, 3]);
});

test('createParityShell validates required DOM container and document inputs', () => {
  assert.throws(() => createParityShell(null), TypeError);
  assert.throws(() => createParityShell({ appendChild() {} }, { document: null }), TypeError);
});

test('public/parity-shell.js contains zero unsafe HTML sinks, dynamic eval, node-only globals, or sibling static imports', () => {
  const src = readFileSync(SHELL_PATH, 'utf8');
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
    ['static sibling parity import', /^\s*import\s+.*['"]\.\/parity-/m],
  ];
  for (const [label, re] of forbiddenPatterns) {
    assert.equal(re.test(src), false, `public/parity-shell.js must not contain ${label}`);
  }
});
