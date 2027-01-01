// One-call live Parity UI overlay mounter wiring the shell, all 8 tier panels,
// and classic SWG keyboard shortcuts.
//
// Pure zero-dependency ESM. Zero unsafe HTML sinks, zero dynamic code
// evaluation, works identically in headless Node tests and real browsers.

import { PARITY_TIERS, createParityShell, mountAllParityTiers } from './parity-shell.js';
import { attachParityShortcuts } from './parity-shortcuts.js';
import { mountWorldEnvPanel } from './parity-world-env.js';
import { mountHudPanel } from './parity-hud.js';
import { mountInteractionPanel } from './parity-interaction.js';
import { mountCombatPanel } from './parity-combat.js';
import { mountCharacterPanel } from './parity-character.js';
import { mountEconomyPanel } from './parity-economy.js';
import { mountGalaxyPanel } from './parity-galaxy.js';
import { mountSpacePanel } from './parity-space.js';

const DEFAULT_PANEL_MOUNTERS = Object.freeze({
  worldEnv: mountWorldEnvPanel,
  hud: mountHudPanel,
  interaction: mountInteractionPanel,
  combat: mountCombatPanel,
  character: mountCharacterPanel,
  economy: mountEconomyPanel,
  galaxy: mountGalaxyPanel,
  space: mountSpacePanel,
});

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function resolveMountFn(tier, injectedModules) {
  if (injectedModules && typeof injectedModules === 'object') {
    if (Object.hasOwn(injectedModules, tier.key)) {
      const candidate = injectedModules[tier.key];
      if (typeof candidate === 'function') return candidate;
      if (candidate && typeof candidate === 'object') {
        if (Object.hasOwn(candidate, tier.panelKey) && typeof candidate[tier.panelKey] === 'function') {
          return candidate[tier.panelKey];
        }
        if (Object.hasOwn(candidate, 'mount') && typeof candidate.mount === 'function') {
          return candidate.mount;
        }
      }
      return null;
    }
    if (Object.hasOwn(injectedModules, tier.panelKey)) {
      const candidate = injectedModules[tier.panelKey];
      return typeof candidate === 'function' ? candidate : null;
    }
  }
  return DEFAULT_PANEL_MOUNTERS[tier.key] ?? null;
}

function createSessionFallbackRuntime(session) {
  return {
    getSnapshot() {
      if (session && typeof session.getSnapshot === 'function') {
        return session.getSnapshot();
      }
      return {};
    },
  };
}

function resolveTierRuntime(tier, options, fallbackRuntime) {
  const runtimes = asObject(options.runtimes);
  if (Object.hasOwn(runtimes, tier.key) && runtimes[tier.key] !== undefined) {
    return runtimes[tier.key];
  }
  if (Object.hasOwn(runtimes, String(tier.id)) && runtimes[String(tier.id)] !== undefined) {
    return runtimes[String(tier.id)];
  }
  if (Object.hasOwn(options, 'runtime') && options.runtime !== undefined) {
    return options.runtime;
  }
  return fallbackRuntime;
}

function resolveShortcutTarget(options, doc, shellEl) {
  if (options.shortcuts === false) return null;
  if (options.target !== undefined) return options.target;
  if (
    typeof window !== 'undefined' &&
    window &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function'
  ) {
    return window;
  }
  if (
    doc &&
    typeof doc.addEventListener === 'function' &&
    typeof doc.removeEventListener === 'function'
  ) {
    return doc;
  }
  if (
    shellEl &&
    typeof shellEl.addEventListener === 'function' &&
    typeof shellEl.removeEventListener === 'function'
  ) {
    return shellEl;
  }
  return null;
}

export function mountLiveParityOverlay(container, opts) {
  const options = asObject(opts);
  const doc =
    options.document ??
    (container && container.ownerDocument ? container.ownerDocument : null) ??
    (typeof document !== 'undefined' ? document : null);

  const session =
    options.session && typeof options.session === 'object' ? options.session : null;

  const shell = createParityShell(container, {
    document: doc,
    session,
    open: options.open !== undefined ? Boolean(options.open) : false,
    eager: options.eager,
    initialTier: options.initialTier,
    title: options.title,
    idPrefix: options.idPrefix,
    autoUpdateOnPacket: options.autoUpdateOnPacket,
    onAction: options.onAction,
    onError: options.onError,
    onTierChange: options.onTierChange,
    onToggle: options.onToggle,
    onClose: options.onClose,
    onUpdate: options.onUpdate,
  });

  const fallbackRuntime = createSessionFallbackRuntime(session);
  const tierSpecs = {};

  for (const tier of PARITY_TIERS) {
    const rawMount = resolveMountFn(tier, options.modules);
    if (typeof rawMount !== 'function') continue;

    const runtime = resolveTierRuntime(tier, options, fallbackRuntime);
    tierSpecs[tier.key] = {
      runtime,
      mount(panelEl, tierRuntime, context) {
        const panelOpts = {
          ...asObject(options.panelOptions),
          ...context,
          document: doc,
        };
        if (typeof options.onError === 'function') panelOpts.onError = options.onError;
        if (typeof options.onPacket === 'function') panelOpts.onPacket = options.onPacket;
        if (typeof options.onSendPacket === 'function') panelOpts.onSendPacket = options.onSendPacket;
        if (typeof options.onBid === 'function') panelOpts.onBid = options.onBid;
        if (typeof options.onChatSend === 'function') panelOpts.onChatSend = options.onChatSend;
        if (typeof options.onRoomJoin === 'function') panelOpts.onRoomJoin = options.onRoomJoin;
        if (typeof options.onWhoQuery === 'function') panelOpts.onWhoQuery = options.onWhoQuery;
        return rawMount(panelEl, tierRuntime, panelOpts);
      },
    };
  }

  let tiers;
  let shortcuts = null;
  try {
    tiers = mountAllParityTiers(shell, tierSpecs);

    const shortcutTarget = resolveShortcutTarget(options, doc, shell.el);
    shortcuts =
      shortcutTarget &&
      typeof shortcutTarget.addEventListener === 'function' &&
      typeof shortcutTarget.removeEventListener === 'function'
        ? attachParityShortcuts(shortcutTarget, shell, {
            document: doc,
            keymap: options.keymap,
            preventDefault: options.preventDefault,
            focusTab: options.focusTab,
            openOnTierShortcut: options.openOnTierShortcut,
            onShortcut: options.onShortcut,
          })
        : null;
  } catch (err) {
    if (shortcuts && typeof shortcuts.destroy === 'function') {
      shortcuts.destroy();
    }
    shell.destroy();
    throw err;
  }

  let destroyed = false;

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (shortcuts && typeof shortcuts.destroy === 'function') {
      shortcuts.destroy();
    }
    shell.destroy();
  }

  return {
    shell,
    shortcuts,
    tiers,
    destroy,
  };
}
