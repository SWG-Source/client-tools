// Unified keyboard-accessible tabbed live Parity UI shell (Tier 0-7).
//
// Pure zero-dependency ESM, pure DOM (createElement, textContent,
// addEventListener, setAttribute). Zero unsafe HTML sinks, zero dynamic code
// evaluation, zero browser globals required at import time.
//
// Does NOT statically import sibling public/parity-<tier>.js panel modules so
// it works standalone in headless tests and during staged panel merges.

const TIER_DEFINITIONS = [
  { id: 0, key: 'worldEnv', label: 'World & Env', panelKey: 'mountWorldEnvPanel' },
  { id: 1, key: 'hud', label: 'HUD', panelKey: 'mountHudPanel' },
  { id: 2, key: 'interaction', label: 'Interaction', panelKey: 'mountInteractionPanel' },
  { id: 3, key: 'combat', label: 'Combat', panelKey: 'mountCombatPanel' },
  { id: 4, key: 'character', label: 'Character', panelKey: 'mountCharacterPanel' },
  { id: 5, key: 'economy', label: 'Economy', panelKey: 'mountEconomyPanel' },
  { id: 6, key: 'galaxy', label: 'Galaxy', panelKey: 'mountGalaxyPanel' },
  { id: 7, key: 'space', label: 'Space', panelKey: 'mountSpacePanel' },
];

export const PARITY_TIERS = Object.freeze(
  TIER_DEFINITIONS.map((tier) => Object.freeze({ ...tier })),
);

const TIER_BY_ID = new Map(PARITY_TIERS.map((tier) => [tier.id, tier]));
const TIER_BY_KEY = new Map(PARITY_TIERS.map((tier) => [tier.key, tier]));

let shellInstanceSeq = 0;

function resolveTier(idOrKey) {
  if (typeof idOrKey === 'number' && Number.isInteger(idOrKey)) {
    return TIER_BY_ID.get(idOrKey) ?? null;
  }
  if (typeof idOrKey === 'string') {
    return TIER_BY_KEY.get(idOrKey) ?? null;
  }
  return null;
}

function asOptions(opts) {
  return opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
}

function createEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function setAttr(el, name, value) {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, String(value));
  }
}

function removeAttr(el, name) {
  if (el && typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
  }
}

function setHidden(el, hidden) {
  const flag = Boolean(hidden);
  el.hidden = flag;
  if (flag) {
    setAttr(el, 'hidden', '');
    setAttr(el, 'aria-hidden', 'true');
  } else {
    removeAttr(el, 'hidden');
    removeAttr(el, 'aria-hidden');
  }
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : target.role;
  if (typeof role === 'string' && role.trim().toLowerCase() === 'textbox') return true;
  return false;
}

function isEditableEvent(event) {
  if (!event || typeof event !== 'object') return false;
  if (isEditableTarget(event.target)) return true;
  if (typeof event.composedPath === 'function') {
    const path = event.composedPath();
    if (Array.isArray(path)) {
      for (const node of path) {
        if (isEditableTarget(node)) return true;
      }
    }
  }
  return false;
}

function clearChildren(node) {
  if (!node) return;
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren();
    return;
  }
  while (node.firstChild && typeof node.removeChild === 'function') {
    node.removeChild(node.firstChild);
  }
  if (Array.isArray(node.children) && typeof node.removeChild === 'function') {
    while (node.children.length > 0) {
      node.removeChild(node.children[0]);
    }
  }
}

function isDescendantOrSelf(ancestor, node) {
  let cur = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentNode ?? null;
  }
  return false;
}

function formatStatusText(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return 'Idle';
  const stats =
    snapshot.stats && typeof snapshot.stats === 'object'
      ? snapshot.stats
      : snapshot.session && snapshot.session.stats && typeof snapshot.session.stats === 'object'
        ? snapshot.session.stats
        : null;
  if (!stats) return 'Idle';
  const hasOrchestratorStats =
    Number.isFinite(stats.packetsIngested) ||
    Number.isFinite(stats.messagesIngested) ||
    Number.isFinite(stats.totalErrors);
  const rx = Number.isFinite(stats.received)
    ? stats.received
    : hasOrchestratorStats
      ? (Number.isFinite(stats.packetsIngested) ? stats.packetsIngested : 0) +
        (Number.isFinite(stats.messagesIngested) ? stats.messagesIngested : 0)
      : 0;
  const err = Number.isFinite(stats.errors)
    ? stats.errors
    : Number.isFinite(stats.totalErrors)
      ? stats.totalErrors
      : 0;
  const ok = Number.isFinite(stats.handled)
    ? stats.handled
    : hasOrchestratorStats
      ? Math.max(0, rx - err)
      : 0;
  return `rx ${rx} · ok ${ok} · err ${err}`;
}

function invokePanelUpdate(handle, snapshot) {
  if (!handle || typeof handle !== 'object') return false;
  if (typeof handle.updateFromSession === 'function') {
    handle.updateFromSession(snapshot);
    return true;
  }
  if (typeof handle.update === 'function') {
    handle.update(snapshot);
    return true;
  }
  if (typeof handle.render === 'function') {
    handle.render(snapshot);
    return true;
  }
  return false;
}

function invokePanelPacket(handle, bytes, sessionResult) {
  if (!handle || typeof handle !== 'object') return false;
  if (typeof handle.ingestPacket === 'function') {
    handle.ingestPacket(bytes, sessionResult);
    return true;
  }
  if (typeof handle.onPacket === 'function') {
    handle.onPacket(bytes, sessionResult);
    return true;
  }
  return false;
}

function invokePanelDestroy(handle) {
  if (!handle || typeof handle !== 'object') return;
  if (typeof handle.destroy === 'function') {
    handle.destroy();
  } else if (typeof handle.dispose === 'function') {
    handle.dispose();
  } else if (typeof handle.unmount === 'function') {
    handle.unmount();
  }
}

export function createParityShell(container, opts) {
  const options = asOptions(opts);
  const doc =
    options.document ??
    (container && container.ownerDocument ? container.ownerDocument : null) ??
    (typeof document !== 'undefined' ? document : null);

  if (!container || typeof container.appendChild !== 'function') {
    throw new TypeError('createParityShell requires a DOM container with appendChild()');
  }
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('createParityShell requires a DOM document with createElement()');
  }

  shellInstanceSeq += 1;
  const idPrefix =
    typeof options.idPrefix === 'string' && options.idPrefix.length > 0
      ? options.idPrefix
      : `parity-shell-${shellInstanceSeq}`;

  const eager = Boolean(options.eager);
  const session =
    options.session && typeof options.session === 'object' ? options.session : null;
  const defaultRuntime = options.runtime ?? null;
  const autoUpdateOnPacket = options.autoUpdateOnPacket !== false;
  const titleText =
    typeof options.title === 'string' && options.title.length > 0
      ? options.title
      : 'Live game data';

  const initialTierObj =
    options.initialTier !== undefined ? resolveTier(options.initialTier) : PARITY_TIERS[0];
  let activeTier = initialTierObj ? initialTierObj.id : 0;
  let open = options.open !== undefined ? Boolean(options.open) : true;
  let destroyed = false;
  let lastSnapshot = null;

  const listeners = [];
  const tabs = new Map();
  const panels = new Map();
  const entries = new Map();

  function listen(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    listeners.push({ target, type, handler });
  }

  function recordError(tierId, stage, err) {
    const message = err && typeof err.message === 'string' ? err.message : String(err);
    const entry = entries.get(tierId);
    if (entry) entry.error = message;
    if (typeof options.onError === 'function') {
      try {
        options.onError(err, { tierId, stage });
      } catch {
        // Error observer must not break shell operations.
      }
    }
    return { tierId, stage, error: message };
  }

  // Build root DOM tree using pure DOM APIs.
  const root = createEl(doc, 'section', 'parity-shell');
  setAttr(root, 'role', 'region');
  setAttr(root, 'aria-label', titleText);
  setAttr(root, 'data-parity-shell', 'true');
  setAttr(root, 'data-open', open ? 'true' : 'false');

  const header = createEl(doc, 'header', 'parity-shell-header');
  const titleGroup = createEl(doc, 'div', 'parity-shell-title-group');
  const titleEl = createEl(doc, 'h2', 'parity-shell-title', titleText);
  const statusEl = createEl(doc, 'span', 'parity-shell-status', 'Idle');
  setAttr(statusEl, 'role', 'status');
  setAttr(statusEl, 'aria-live', 'polite');
  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(statusEl);

  const controls = createEl(doc, 'div', 'parity-shell-controls');
  const bodyId = `${idPrefix}-body`;
  const toggleBtn = createEl(doc, 'button', 'parity-shell-toggle', open ? 'Close' : 'Open');
  toggleBtn.type = 'button';
  setAttr(toggleBtn, 'type', 'button');
  setAttr(toggleBtn, 'aria-expanded', open ? 'true' : 'false');
  setAttr(toggleBtn, 'aria-controls', bodyId);
  controls.appendChild(toggleBtn);

  header.appendChild(titleGroup);
  header.appendChild(controls);
  root.appendChild(header);

  const body = createEl(doc, 'div', 'parity-shell-body');
  body.id = bodyId;
  setAttr(body, 'id', bodyId);
  setHidden(body, !open);

  const tablist = createEl(doc, 'div', 'parity-shell-tablist');
  setAttr(tablist, 'role', 'tablist');
  setAttr(tablist, 'aria-label', 'Game panels');

  const panelHost = createEl(doc, 'div', 'parity-shell-panels');

  for (const tier of PARITY_TIERS) {
    const tabId = `${idPrefix}-tab-${tier.id}-${tier.key}`;
    const panelId = `${idPrefix}-panel-${tier.id}-${tier.key}`;
    const isActive = tier.id === activeTier;

    const tab = createEl(doc, 'button', 'parity-shell-tab', tier.label);
    tab.type = 'button';
    tab.id = tabId;
    setAttr(tab, 'type', 'button');
    setAttr(tab, 'id', tabId);
    setAttr(tab, 'role', 'tab');
    setAttr(tab, 'aria-selected', isActive ? 'true' : 'false');
    setAttr(tab, 'aria-controls', panelId);
    setAttr(tab, 'tabindex', isActive ? '0' : '-1');
    setAttr(tab, 'data-tier-id', String(tier.id));
    setAttr(tab, 'data-tier-key', tier.key);
    tablist.appendChild(tab);
    tabs.set(tier.id, tab);

    const panel = createEl(doc, 'div', 'parity-shell-panel');
    panel.id = panelId;
    setAttr(panel, 'id', panelId);
    setAttr(panel, 'role', 'tabpanel');
    setAttr(panel, 'aria-labelledby', tabId);
    setAttr(panel, 'data-tier-id', String(tier.id));
    setAttr(panel, 'data-tier-key', tier.key);
    setAttr(panel, 'data-active', isActive ? 'true' : 'false');
    setHidden(panel, !isActive);
    panelHost.appendChild(panel);
    panels.set(tier.id, panel);

    listen(tab, 'click', () => {
      setActiveTier(tier.id);
    });
  }

  body.appendChild(tablist);
  body.appendChild(panelHost);
  root.appendChild(body);
  container.appendChild(root);

  function unmountEntry(entry) {
    if (!entry || !entry.mounted) return;
    const handle = entry.handle;
    entry.handle = null;
    entry.mounted = false;
    try {
      invokePanelDestroy(handle);
    } catch (err) {
      recordError(entry.tier.id, 'destroy', err);
    }
    const panel = panels.get(entry.tier.id);
    if (panel) {
      removeAttr(panel, 'data-mounted');
      clearChildren(panel);
    }
  }

  function ensureMounted(tierId) {
    if (destroyed) return false;
    const entry = entries.get(tierId);
    if (!entry || entry.mounted) return Boolean(entry && entry.mounted);

    const panel = panels.get(tierId);
    if (!panel) return false;

    entry.error = null;
    const runtime = entry.runtime !== undefined ? entry.runtime : defaultRuntime;
    const context = {
      tier: entry.tier,
      shell: api,
      session,
      onAction: typeof options.onAction === 'function' ? options.onAction : null,
    };

    try {
      const handle = entry.mountFn(panel, runtime, context);
      if (destroyed || entries.get(tierId) !== entry) {
        try {
          invokePanelDestroy(handle);
        } catch (destroyErr) {
          recordError(tierId, 'destroy', destroyErr);
        }
        return false;
      }
      entry.handle = handle && typeof handle === 'object' ? handle : null;
      entry.mounted = true;
      setAttr(panel, 'data-mounted', 'true');
      if (lastSnapshot !== null) {
        try {
          if (invokePanelUpdate(entry.handle, lastSnapshot)) {
            entry.updates += 1;
          }
        } catch (err) {
          recordError(tierId, 'update', err);
        }
      }
      return true;
    } catch (err) {
      entry.handle = null;
      entry.mounted = false;
      if (entries.get(tierId) === entry) {
        removeAttr(panel, 'data-mounted');
      }
      recordError(tierId, 'mount', err);
      return false;
    }
  }

  function syncTabVisuals() {
    for (const tier of PARITY_TIERS) {
      const isActive = tier.id === activeTier;
      const tab = tabs.get(tier.id);
      const panel = panels.get(tier.id);
      if (tab) {
        setAttr(tab, 'aria-selected', isActive ? 'true' : 'false');
        setAttr(tab, 'tabindex', isActive ? '0' : '-1');
        setAttr(tab, 'data-active', isActive ? 'true' : 'false');
      }
      if (panel) {
        setAttr(panel, 'data-active', isActive ? 'true' : 'false');
        setHidden(panel, !isActive);
      }
    }
  }

  function focusTab(tierId) {
    const tab = tabs.get(tierId);
    if (tab && typeof tab.focus === 'function') {
      tab.focus();
    }
  }

  function registerTier(id, mountFn, runtime) {
    if (destroyed) return false;
    const tier = resolveTier(id);
    if (!tier || typeof mountFn !== 'function') return false;

    const prev = entries.get(tier.id);
    if (prev) {
      unmountEntry(prev);
      const panel = panels.get(tier.id);
      if (panel) {
        removeAttr(panel, 'data-mounted');
        clearChildren(panel);
      }
    }

    entries.set(tier.id, {
      tier,
      mountFn,
      runtime,
      mounted: false,
      handle: null,
      updates: 0,
      packets: 0,
      error: null,
    });

    if (eager || (open && tier.id === activeTier)) {
      ensureMounted(tier.id);
    }
    return true;
  }

  function setActiveTier(id, focus = false) {
    if (destroyed) return false;
    const tier = resolveTier(id);
    if (!tier) return false;

    const changed = activeTier !== tier.id;
    activeTier = tier.id;
    syncTabVisuals();
    ensureMounted(tier.id);
    if (focus) focusTab(tier.id);

    if (changed && typeof options.onTierChange === 'function') {
      try {
        options.onTierChange(tier.id, tier);
      } catch (err) {
        recordError(tier.id, 'onTierChange', err);
      }
    }
    return true;
  }

  function toggle(nextOpen) {
    if (destroyed) return false;
    const targetOpen = nextOpen === undefined ? !open : Boolean(nextOpen);
    const changed = open !== targetOpen;
    open = targetOpen;

    setAttr(root, 'data-open', open ? 'true' : 'false');
    setAttr(toggleBtn, 'aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Close' : 'Open';
    setHidden(body, !open);

    if (open) {
      ensureMounted(activeTier);
    }

    if (changed) {
      if (typeof options.onToggle === 'function') {
        try {
          options.onToggle(open);
        } catch (err) {
          recordError(activeTier, 'onToggle', err);
        }
      }
      if (!open && typeof options.onClose === 'function') {
        try {
          options.onClose();
        } catch (err) {
          recordError(activeTier, 'onClose', err);
        }
      }
    }
    return open;
  }

  function isOpen() {
    return !destroyed && open;
  }

  function updateFromSession(snapshot) {
    if (destroyed) return { delivered: 0, errors: [] };
    const snap =
      snapshot !== undefined
        ? snapshot
        : session && typeof session.getSnapshot === 'function'
          ? session.getSnapshot()
          : null;

    lastSnapshot = snap;
    statusEl.textContent = formatStatusText(snap);

    let delivered = 0;
    const errors = [];
    for (const entry of entries.values()) {
      if (destroyed) break;
      if (!entry.mounted) continue;
      try {
        if (invokePanelUpdate(entry.handle, snap)) {
          entry.updates += 1;
          delivered += 1;
        }
      } catch (err) {
        errors.push(recordError(entry.tier.id, 'update', err));
      }
    }

    if (!destroyed && typeof options.onUpdate === 'function') {
      try {
        options.onUpdate(snap);
      } catch (err) {
        errors.push(recordError(activeTier, 'onUpdate', err));
      }
    }

    return { delivered, errors };
  }

  function ingestPacket(bytes) {
    if (destroyed) return { ok: false, result: null, delivered: 0, errors: [] };
    const errors = [];
    let sessionResult = null;

    if (!(bytes instanceof Uint8Array)) {
      const err = new TypeError('Packet must be a Uint8Array');
      errors.push(recordError(activeTier, 'validate', err));
      return { ok: false, result: null, delivered: 0, errors };
    }

    if (session && typeof session.ingestRaw === 'function') {
      try {
        sessionResult = session.ingestRaw(bytes);
        if (sessionResult && typeof sessionResult === 'object' && sessionResult.ok === false) {
          const msg =
            typeof sessionResult.error === 'string' && sessionResult.error.length > 0
              ? sessionResult.error
              : 'Session packet ingestion failed';
          errors.push({ tierId: activeTier, stage: 'session', error: msg });
        }
      } catch (err) {
        errors.push(recordError(activeTier, 'session', err));
      }
    }

    let delivered = 0;
    for (const entry of entries.values()) {
      if (destroyed) break;
      if (!entry.mounted) continue;
      try {
        if (invokePanelPacket(entry.handle, bytes, sessionResult)) {
          entry.packets += 1;
          delivered += 1;
        }
      } catch (err) {
        errors.push(recordError(entry.tier.id, 'packet', err));
      }
    }

    if (
      !destroyed &&
      session &&
      autoUpdateOnPacket &&
      typeof session.getSnapshot === 'function'
    ) {
      try {
        const updateRes = updateFromSession(session.getSnapshot());
        if (updateRes.errors.length > 0) errors.push(...updateRes.errors);
      } catch (err) {
        errors.push(recordError(activeTier, 'snapshot', err));
      }
    }

    const ok =
      errors.length === 0 && (sessionResult === null || sessionResult?.ok !== false);
    return { ok, result: sessionResult, delivered, errors };
  }

  function getActiveTier() {
    return activeTier;
  }

  function getTierState(id) {
    const tier = resolveTier(id);
    if (!tier) return null;
    const entry = entries.get(tier.id);
    return {
      id: tier.id,
      key: tier.key,
      label: tier.label,
      panelKey: tier.panelKey,
      registered: Boolean(entry),
      mounted: Boolean(entry && entry.mounted),
      active: !destroyed && activeTier === tier.id,
      open: !destroyed && open,
      updates: entry ? entry.updates : 0,
      packets: entry ? entry.packets : 0,
      error: entry ? entry.error : null,
    };
  }

  function handleTabKeydown(event) {
    if (destroyed || !event) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.isComposing === true || isEditableEvent(event)) return;
    const key = event.key;

    if (key === 'Escape') {
      if (event.repeat || event.defaultPrevented || !open) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      toggle(false);
      if (typeof toggleBtn.focus === 'function') toggleBtn.focus();
      return;
    }

    const count = PARITY_TIERS.length;
    let nextId = null;

    if (key === 'ArrowRight') {
      nextId = (activeTier + 1) % count;
    } else if (key === 'ArrowLeft') {
      nextId = (activeTier - 1 + count) % count;
    } else if (key === 'Home') {
      nextId = 0;
    } else if (key === 'End') {
      nextId = count - 1;
    }

    if (nextId !== null) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      setActiveTier(nextId, true);
    }
  }

  function handleRootKeydown(event) {
    if (destroyed || !event) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== 'Escape') return;
    if (event.repeat || event.defaultPrevented || !open) return;
    if (event.isComposing === true || isEditableEvent(event)) return;
    // Let tablist handle its own Escape when bubbling matches.
    if (event.target && isDescendantOrSelf(tablist, event.target)) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    toggle(false);
    if (typeof toggleBtn.focus === 'function') toggleBtn.focus();
  }

  listen(toggleBtn, 'click', () => {
    toggle();
  });
  listen(tablist, 'keydown', handleTabKeydown);
  listen(root, 'keydown', handleRootKeydown);

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    for (const { target, type, handler } of listeners) {
      if (target && typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler);
      }
    }
    listeners.length = 0;

    for (const entry of entries.values()) {
      unmountEntry(entry);
    }
    entries.clear();
    tabs.clear();
    panels.clear();
    lastSnapshot = null;

    if (typeof root.remove === 'function') {
      root.remove();
    } else if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    }
  }

  const api = {
    el: root,
    registerTier,
    setActiveTier,
    toggle,
    isOpen,
    updateFromSession,
    ingestPacket,
    getActiveTier,
    getTierState,
    destroy,
  };

  return api;
}

export function mountAllParityTiers(shell, tiers) {
  if (!shell || typeof shell.registerTier !== 'function') {
    throw new TypeError('mountAllParityTiers requires a parity shell with registerTier()');
  }
  const tierMap = asOptions(tiers);
  const registered = [];
  const skipped = [];

  for (const tier of PARITY_TIERS) {
    if (!Object.hasOwn(tierMap, tier.key)) {
      skipped.push(tier.key);
      continue;
    }
    const spec = tierMap[tier.key];
    if (!spec || typeof spec !== 'object' || typeof spec.mount !== 'function') {
      skipped.push(tier.key);
      continue;
    }
    if (shell.registerTier(tier.id, spec.mount, spec.runtime)) {
      registered.push(tier.id);
    } else {
      skipped.push(tier.key);
    }
  }

  return { registered, skipped, count: registered.length };
}
