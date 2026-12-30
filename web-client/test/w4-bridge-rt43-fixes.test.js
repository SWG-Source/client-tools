import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveBridgeOrchestrator } from '../lib/parity/live-bridge-orchestrator.js';
import { createParityShell } from '../public/parity-shell.js';
import { mountLiveParityOverlay } from '../public/parity-mount.js';

function createMockDom() {
  let activeListenerCount = 0;

  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.className = '';
      this.textContent = '';
      this.id = '';
      this.type = '';
      this.hidden = false;
    }

    get firstChild() {
      return this.children.length > 0 ? this.children[0] : null;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(String(name), str);
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name) {
      return this.attrs.has(String(name)) ? this.attrs.get(String(name)) : null;
    }

    removeAttribute(name) {
      this.attrs.delete(String(name));
    }

    appendChild(child) {
      if (child && child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      if (child) child.parentNode = this;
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
      for (const child of this.children) {
        if (child) child.parentNode = null;
      }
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

    queryAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) {
        if (child && typeof child.queryAll === 'function') {
          child.queryAll(predicate, out);
        }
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
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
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
    get activeListenerCount() {
      return activeListenerCount;
    },
  };

  const container = new MockElement('div');
  const body = new MockElement('body');
  body.appendChild(container);
  doc.body = body;

  return { doc, body, container, MockElement };
}

test('orchestrator dispatchAction uses own data descriptor and never invokes getters', () => {
  let getterCalls = 0;
  const fakeHud = {
    getSnapshot: () => ({}),
    reset() {},
    applyPacket: () => ({ applied: false }),
    applyMessage: () => ({ applied: false }),
    get sneakyGetter() {
      getterCalls += 1;
      throw new Error('getter must not run');
    },
    get fnGetter() {
      getterCalls += 1;
      return () => 'should not be called';
    },
    echoArgs(...args) {
      return { thisMatch: this === fakeHud, count: args.length };
    },
  };

  const orch = createLiveBridgeOrchestrator({ overrides: { hud: fakeHud } });

  const sneakyRes = orch.dispatchAction('hud', 'sneakyGetter');
  assert.equal(sneakyRes.ok, false);
  assert.equal(getterCalls, 0);

  const fnGetterRes = orch.dispatchAction('hud', 'fnGetter');
  assert.equal(fnGetterRes.ok, false);
  assert.equal(getterCalls, 0);

  const okRes = orch.dispatchAction('hud', 'echoArgs', 1, 2, 3);
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.result, { thisMatch: true, count: 3 });

  // Proxy throwing in getOwnPropertyDescriptor trap is caught safely
  const hostileProxy = new Proxy(
    {},
    {
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'boom') throw new Error('descriptor trap exploded');
        return undefined;
      },
    },
  );
  const orchProxy = createLiveBridgeOrchestrator({ overrides: { hud: hostileProxy } });
  const trapRes = orchProxy.dispatchAction('hud', 'boom');
  assert.equal(trapRes.ok, false);
  assert.equal(trapRes.error, 'descriptor trap exploded');
  assert.equal(orchProxy.getSnapshot().stats.totalErrors, 1);
});

test('orchestrator dispatchAction rejects Promises/thenables and enforces args.length <= 8', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  try {
    let thenableRejectedHandled = false;
    const fakeCombat = {
      getSnapshot: () => ({}),
      reset() {},
      applyPacket: () => ({ applied: false }),
      applyMessage: () => ({ applied: false }),
      asyncAction() {
        return Promise.reject(new Error('async boom'));
      },
      customThenable() {
        return {
          then(_onFulfilled, onRejected) {
            thenableRejectedHandled = typeof onRejected === 'function';
          },
        };
      },
      sumArgs(...args) {
        return args.reduce((a, b) => a + b, 0);
      },
    };

    const orch = createLiveBridgeOrchestrator({ overrides: { combat: fakeCombat } });

    const asyncRes = orch.dispatchAction('combat', 'asyncAction');
    assert.equal(asyncRes.ok, false);
    assert.equal(asyncRes.error, 'Async actions are not supported');
    assert.equal(orch.getSnapshot().stats.totalErrors, 1);

    const thenableRes = orch.dispatchAction('combat', 'customThenable');
    assert.equal(thenableRes.ok, false);
    assert.equal(thenableRes.error, 'Async actions are not supported');
    assert.equal(thenableRejectedHandled, true);
    assert.equal(orch.getSnapshot().stats.totalErrors, 2);

    // 8 args allowed, 9 args rejected
    const eightRes = orch.dispatchAction('combat', 'sumArgs', 1, 2, 3, 4, 5, 6, 7, 8);
    assert.equal(eightRes.ok, true);
    assert.equal(eightRes.result, 36);

    const nineRes = orch.dispatchAction('combat', 'sumArgs', 1, 2, 3, 4, 5, 6, 7, 8, 9);
    assert.equal(nineRes.ok, false);
    assert.match(nineRes.error, /max 8/i);

    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('orchestrator notify() guards max depth 4, records subscriber errors, and dispose() clears listeners', () => {
  const orch = createLiveBridgeOrchestrator();
  let calls = 0;
  let reentrantCalls = 0;

  orch.subscribe((_snap, meta) => {
    calls += 1;
    if (meta && meta.reason === 'reset') {
      reentrantCalls += 1;
      orch.reset();
    }
  });

  orch.subscribe(() => {
    throw new Error('subscriber boom');
  });

  const res = orch.reset();
  assert.equal(Object.hasOwn(res, 'resetErrors'), false);
  // Top-level + 3 nested = 4 total notify executions (depth cap 4)
  assert.equal(reentrantCalls, 4);
  assert.equal(calls, 4);
  // All 4 failing subscriber invocations recorded in totalErrors
  assert.equal(orch.getSnapshot().stats.totalErrors, 4);

  const callsBeforeDispose = calls;
  orch.dispose();
  orch.reset();
  assert.equal(calls, callsBeforeDispose);
});

test('parity-shell ensureMounted guards destroyed/replaced during mount and unmountEntry clears panel', () => {
  const { doc, container } = createMockDom();
  const shell = createParityShell(container, { document: doc, open: false, eager: false });

  let staleDestroyed = 0;
  shell.registerTier(0, (panel) => {
    const child = doc.createElement('span');
    child.textContent = 'stale';
    panel.appendChild(child);
    shell.destroy();
    return {
      destroy() {
        staleDestroyed += 1;
      },
    };
  });

  const panel0 = shell.el.queryAll((el) => el.getAttribute('data-tier-id') === '0' && el.getAttribute('role') === 'tabpanel')[0];
  shell.toggle(true);
  assert.equal(staleDestroyed, 1);
  assert.equal(shell.getTierState(0).mounted, false);
  assert.equal(panel0.getAttribute('data-mounted'), null);

  // Replacement during mount destroys stale handle and keeps new entry
  const dom2 = createMockDom();
  const shell2 = createParityShell(dom2.container, { document: dom2.doc, open: true, eager: false });
  let replacedStaleDestroyed = 0;
  let newMounted = 0;

  shell2.registerTier(1, () => {
    shell2.registerTier(1, (panel) => {
      newMounted += 1;
      const el = dom2.doc.createElement('div');
      el.textContent = 'new';
      panel.appendChild(el);
      return { destroy() {} };
    });
    return {
      destroy() {
        replacedStaleDestroyed += 1;
      },
    };
  });

  shell2.setActiveTier(1);
  assert.equal(replacedStaleDestroyed, 1);
  assert.equal(newMounted, 1);
  assert.equal(shell2.getTierState(1).mounted, true);

  const panel1 = shell2.el.queryAll((el) => el.getAttribute('data-tier-id') === '1' && el.getAttribute('role') === 'tabpanel')[0];
  assert.equal(panel1.getAttribute('data-mounted'), 'true');
  assert.equal(panel1.children.length, 1);

  shell2.destroy();
  assert.equal(panel1.getAttribute('data-mounted'), null);
  assert.equal(panel1.children.length, 0);
});

test('parity-shell updateFromSession and ingestPacket stop when destroyed mid-loop and validate Uint8Array', () => {
  const { doc, container } = createMockDom();
  let sessionCalls = 0;
  const session = {
    ingestRaw() {
      sessionCalls += 1;
      return { ok: false, error: 'bad packet' };
    },
    getSnapshot() {
      return { stats: { received: 1, handled: 0, errors: 1 } };
    },
  };

  let onUpdateCalls = 0;
  const shell = createParityShell(container, {
    document: doc,
    open: true,
    eager: true,
    session,
    onUpdate() {
      onUpdateCalls += 1;
    },
  });

  const events = [];
  shell.registerTier(0, () => ({
    update() {
      events.push('u0');
      shell.destroy();
    },
    ingestPacket() {
      events.push('p0');
      shell.destroy();
    },
  }));
  shell.registerTier(1, () => ({
    update() {
      events.push('u1');
    },
    ingestPacket() {
      events.push('p1');
    },
  }));

  // Non-Uint8Array must not reach session.ingestRaw
  const badRes = shell.ingestPacket('not-bytes');
  assert.equal(badRes.ok, false);
  assert.equal(sessionCalls, 0);
  assert.equal(badRes.errors[0].stage, 'validate');

  // Uint8Array reaches session.ingestRaw; { ok: false } recorded as error; mid-loop destroy stops tier 1
  const pktRes = shell.ingestPacket(new Uint8Array([1, 2, 3]));
  assert.equal(sessionCalls, 1);
  assert.equal(pktRes.ok, false);
  assert.ok(pktRes.errors.some((e) => e.stage === 'session' && e.error === 'bad packet'));
  assert.deepEqual(events, ['p0']);
  assert.equal(onUpdateCalls, 0);

  // updateFromSession mid-loop destroy check
  const dom2 = createMockDom();
  let onUpdate2 = 0;
  const events2 = [];
  const shell2 = createParityShell(dom2.container, {
    document: dom2.doc,
    open: true,
    eager: true,
    onUpdate() {
      onUpdate2 += 1;
    },
  });
  shell2.registerTier(0, () => ({
    update() {
      events2.push('u0');
      shell2.destroy();
    },
  }));
  shell2.registerTier(1, () => ({
    update() {
      events2.push('u1');
    },
  }));
  shell2.updateFromSession({});
  assert.deepEqual(events2, ['u0']);
  assert.equal(onUpdate2, 0);
});

test('parity-mount cleans up shell on shortcut attach throw, uses Object.hasOwn, fixes runtime:undefined, and forwards onError/panelOptions', () => {
  const { doc, container } = createMockDom();
  const throwingTarget = {
    addEventListener() {
      throw new Error('shortcut attach boom');
    },
    removeEventListener() {},
  };

  assert.throws(() => {
    mountLiveParityOverlay(container, {
      document: doc,
      target: throwingTarget,
      eager: true,
      open: true,
      modules: {
        worldEnv: () => ({ destroy() {} }),
        hud: null,
        interaction: null,
        combat: null,
        character: null,
        economy: null,
        galaxy: null,
        space: null,
      },
    });
  }, /shortcut attach boom/);
  assert.equal(container.children.length, 0);

  // Inherited panelKey / mount on prototype ignored via Object.hasOwn
  const protoModule = {
    mountWorldEnvPanel() {
      return { destroy() {} };
    },
    mount() {
      return { destroy() {} };
    },
  };
  const inherited = Object.create(protoModule);

  const onError = () => {};
  const received = {};
  const session = { getSnapshot: () => ({ fromSession: true }) };
  const overlay = mountLiveParityOverlay(container, {
    document: doc,
    target: doc,
    session,
    runtime: undefined,
    eager: true,
    open: true,
    onError,
    panelOptions: { customTag: 'w4' },
    modules: {
      worldEnv: inherited,
      hud(_el, rt, opts) {
        received.rt = rt;
        received.onError = opts.onError;
        received.customTag = opts.customTag;
        return { destroy() {} };
      },
      interaction: null,
      combat: null,
      character: null,
      economy: null,
      galaxy: null,
      space: null,
    },
  });

  assert.deepEqual(overlay.tiers.skipped, ['worldEnv', 'interaction', 'combat', 'character', 'economy', 'galaxy', 'space']);
  assert.equal(typeof received.rt?.getSnapshot, 'function');
  assert.deepEqual(received.rt.getSnapshot(), { fromSession: true });
  assert.equal(received.onError, onError);
  assert.equal(received.customTag, 'w4');

  overlay.destroy();
  assert.equal(doc.activeListenerCount, 0);
});
