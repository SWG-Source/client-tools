// Zero-DOM orchestrator wiring ParityWorldSession and all 8 live parity tier
// runtimes (worldEnv, hud, interaction, combat, character, economy, galaxy, space)
// behind a single fault-isolated packet/message/action/snapshot/subscriber API.
//
// Zero external dependencies, zero DOM/window globals, ESM-safe.

import { ParityWorldSession } from './world-bridge.js';
import { createWorldEnvRuntime } from './live-world-env.js';
import { createHudRuntime } from './live-hud.js';
import { createInteractionRuntime } from './live-interaction.js';
import { createCombatRuntime } from './live-combat.js';
import { createCharacterRuntime } from './live-character.js';
import { createEconomyRuntime } from './live-economy.js';
import { createGalaxyRuntime } from './live-galaxy.js';
import { createSpaceRuntime } from './live-space.js';

export const PARITY_RUNTIME_KEYS = Object.freeze([
  'worldEnv',
  'hud',
  'interaction',
  'combat',
  'character',
  'economy',
  'galaxy',
  'space',
]);

const RUNTIME_KEY_SET = new Set(PARITY_RUNTIME_KEYS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const RUNTIME_FACTORIES = Object.freeze({
  worldEnv: createWorldEnvRuntime,
  hud: createHudRuntime,
  interaction: createInteractionRuntime,
  combat: createCombatRuntime,
  character: createCharacterRuntime,
  economy: createEconomyRuntime,
  galaxy: createGalaxyRuntime,
  space: createSpaceRuntime,
});

function asPlainOptions(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function formatError(err) {
  if (err && typeof err.message === 'string' && err.message.length > 0) {
    return err.message;
  }
  return String(err);
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function isAllowedKey(key) {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

const FORBIDDEN_DISPATCH_ACTIONS = Object.freeze(new Set([
  'applyMessage',
  'applyPacket',
  'reset',
  'subscribe',
  'getSnapshot',
  'ingestPacket',
  'ingestMessage',
  'tick',
  'dispose',
  'destroy',
]));

function didApply(result) {
  if (typeof result === 'boolean') return result;
  if (!result || typeof result !== 'object') return false;
  if (Object.hasOwn(result, 'applied')) return Boolean(result.applied);
  if (Object.hasOwn(result, 'handled')) return Boolean(result.handled);
  if (Object.hasOwn(result, 'ok')) return Boolean(result.ok);
  return true;
}

/**
 * Create a live bridge orchestrator that fans out raw packets and decoded
 * messages to ParityWorldSession and all 8 parity tier runtimes with strict
 * per-tier fault isolation and prototype-safe action dispatch.
 *
 * @param {object} [opts]
 * @returns {{
 *   session: ParityWorldSession,
 *   runtimes: Readonly<Record<string, object>>,
 *   ingestPacket: (bytes: Uint8Array) => { ok: boolean, routed: string[], errors: Array<{ tier: string, error: string }>, snapshot: object },
 *   ingestMessage: (msg: object) => { ok: boolean, routed: string[], errors: Array<{ tier: string, error: string }>, snapshot: object },
 *   dispatchAction: (tier: string, action: string, ...args: any[]) => { ok: boolean, tier: string, action: string, result?: any, error?: string },
 *   getSnapshot: () => object,
 *   getTierSnapshot: (tier: string) => object | null,
 *   subscribe: (fn: (snapshot: object, meta?: object) => void) => () => void,
 *   reset: () => object,
 * }}
 */
export function createLiveBridgeOrchestrator(opts = {}) {
  const options = asPlainOptions(opts);
  const overrides = asPlainOptions(options.overrides);

  const session = Object.hasOwn(overrides, 'session') && overrides.session && typeof overrides.session === 'object'
    ? overrides.session
    : new ParityWorldSession(asPlainOptions(options.session));

  const runtimeMap = {};
  for (const key of PARITY_RUNTIME_KEYS) {
    if (Object.hasOwn(overrides, key) && overrides[key] && typeof overrides[key] === 'object') {
      runtimeMap[key] = overrides[key];
    } else {
      const factory = RUNTIME_FACTORIES[key];
      const tierOpts = Object.hasOwn(options, key) ? asPlainOptions(options[key]) : {};
      runtimeMap[key] = factory(tierOpts);
    }
  }
  const runtimes = Object.freeze(runtimeMap);

  const listeners = new Set();
  const MAX_NOTIFY_DEPTH = 4;
  let notifyDepth = 0;
  let stats = {
    packetsIngested: 0,
    messagesIngested: 0,
    actionsDispatched: 0,
    totalErrors: 0,
    lastErrorCount: 0,
  };

  function getTierSnapshot(tier) {
    if (!isAllowedKey(tier)) return null;
    if (tier === 'session') {
      return typeof session.getSnapshot === 'function' ? deepFreeze(session.getSnapshot()) : null;
    }
    if (!RUNTIME_KEY_SET.has(tier)) return null;
    const runtime = runtimes[tier];
    return runtime && typeof runtime.getSnapshot === 'function' ? deepFreeze(runtime.getSnapshot()) : null;
  }

  function getSnapshot() {
    const snapshotErrors = [];
    let sessionSnap = null;
    try {
      sessionSnap = typeof session.getSnapshot === 'function' ? session.getSnapshot() : null;
    } catch (err) {
      snapshotErrors.push({ tier: 'session', error: formatError(err) });
    }

    const tiers = {};
    for (const key of PARITY_RUNTIME_KEYS) {
      try {
        const runtime = runtimes[key];
        tiers[key] = runtime && typeof runtime.getSnapshot === 'function'
          ? runtime.getSnapshot()
          : null;
      } catch (err) {
        tiers[key] = null;
        snapshotErrors.push({ tier: key, error: formatError(err) });
      }
    }

    const result = {
      session: sessionSnap,
      tiers,
      stats: { ...stats },
    };

    if (snapshotErrors.length > 0) {
      result.snapshotErrors = snapshotErrors;
    }

    return deepFreeze(result);
  }

  function notify(snapshot, meta) {
    if (listeners.size === 0 || notifyDepth >= MAX_NOTIFY_DEPTH) return;
    notifyDepth += 1;
    try {
      for (const fn of [...listeners]) {
        if (!listeners.has(fn)) continue;
        try {
          fn(snapshot, meta);
        } catch {
          // Isolate failing subscribers from the orchestrator pipeline.
          stats.totalErrors += 1;
        }
      }
    } finally {
      notifyDepth -= 1;
    }
  }

  function ingestPacket(bytes) {
    const routed = [];
    const errors = [];

    try {
      const res = session.ingestRaw(bytes);
      if (res && res.ok === false) {
        errors.push({ tier: 'session', error: res.error || 'Session packet ingestion failed' });
      } else if (res && res.ok === true && Array.isArray(res.routed) && res.routed.length > 0) {
        routed.push('session');
      }
    } catch (err) {
      errors.push({ tier: 'session', error: formatError(err) });
    }

    for (const key of PARITY_RUNTIME_KEYS) {
      const runtime = runtimes[key];
      if (!runtime || typeof runtime.applyPacket !== 'function') {
        errors.push({ tier: key, error: 'Runtime missing applyPacket method' });
        continue;
      }
      try {
        const res = runtime.applyPacket(bytes);
        if (didApply(res)) {
          routed.push(key);
        }
      } catch (err) {
        errors.push({ tier: key, error: formatError(err) });
      }
    }

    stats.packetsIngested += 1;
    stats.totalErrors += errors.length;
    stats.lastErrorCount = errors.length;

    const snapshot = getSnapshot();
    const ok = errors.length === 0;
    notify(snapshot, { reason: 'packet', ok, routed: [...routed], errors: [...errors] });
    return { ok, routed, errors, snapshot };
  }

  function ingestMessage(msg) {
    const routed = [];
    const errors = [];

    try {
      const res = session.ingestDecoded(msg);
      if (res && res.ok === false) {
        errors.push({ tier: 'session', error: res.error || 'Session message ingestion failed' });
      } else if (res && res.ok === true && Array.isArray(res.routed) && res.routed.length > 0) {
        routed.push('session');
      }
    } catch (err) {
      errors.push({ tier: 'session', error: formatError(err) });
    }

    for (const key of PARITY_RUNTIME_KEYS) {
      const runtime = runtimes[key];
      if (!runtime || typeof runtime.applyMessage !== 'function') {
        errors.push({ tier: key, error: 'Runtime missing applyMessage method' });
        continue;
      }
      try {
        const res = runtime.applyMessage(msg);
        if (didApply(res)) {
          routed.push(key);
        }
      } catch (err) {
        errors.push({ tier: key, error: formatError(err) });
      }
    }

    stats.messagesIngested += 1;
    stats.totalErrors += errors.length;
    stats.lastErrorCount = errors.length;

    const snapshot = getSnapshot();
    const ok = errors.length === 0;
    notify(snapshot, { reason: 'message', ok, routed: [...routed], errors: [...errors] });
    return { ok, routed, errors, snapshot };
  }

  function dispatchAction(tier, action, ...args) {
    if (!isAllowedKey(tier) || !RUNTIME_KEY_SET.has(tier)) {
      return {
        ok: false,
        tier: typeof tier === 'string' ? tier : '',
        action: typeof action === 'string' ? action : '',
        error: 'Unknown or forbidden runtime tier',
      };
    }
    if (!isAllowedKey(action) || FORBIDDEN_DISPATCH_ACTIONS.has(action)) {
      return {
        ok: false,
        tier,
        action: typeof action === 'string' ? action : '',
        error: 'Invalid or forbidden action name',
      };
    }
    if (args.length > 8) {
      return {
        ok: false,
        tier,
        action,
        error: 'Too many arguments for action dispatch (max 8)',
      };
    }
    const runtime = runtimes[tier];
    if (!runtime) {
      return {
        ok: false,
        tier,
        action,
        error: `Action "${action}" is not an own method on runtime "${tier}"`,
      };
    }

    let desc;
    try {
      desc = Object.getOwnPropertyDescriptor(runtime, action);
    } catch (err) {
      stats.totalErrors += 1;
      stats.lastErrorCount = 1;
      return { ok: false, tier, action, error: formatError(err) };
    }
    if (!desc || typeof desc.value !== 'function') {
      return {
        ok: false,
        tier,
        action,
        error: `Action "${action}" is not an own method on runtime "${tier}"`,
      };
    }

    try {
      const result = desc.value.call(runtime, ...args);
      if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
        let thenFn;
        try {
          thenFn = result.then;
        } catch {
          thenFn = undefined;
        }
        if (typeof thenFn === 'function') {
          try {
            if (typeof result.catch === 'function') {
              result.catch(() => {});
            } else {
              thenFn.call(result, () => {}, () => {});
            }
          } catch {
            // Suppress errors while attaching rejection handler.
          }
          stats.totalErrors += 1;
          stats.lastErrorCount = 1;
          return { ok: false, tier, action, error: 'Async actions are not supported' };
        }
      }
      stats.actionsDispatched += 1;
      const snapshot = getSnapshot();
      notify(snapshot, { reason: 'action', tier, action });
      return { ok: true, tier, action, result };
    } catch (err) {
      stats.totalErrors += 1;
      stats.lastErrorCount = 1;
      return { ok: false, tier, action, error: formatError(err) };
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    listeners.add(fn);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(fn);
    };
  }

  function reset() {
    const errors = [];
    try {
      if (typeof session.reset === 'function') session.reset();
    } catch (err) {
      errors.push({ tier: 'session', error: formatError(err) });
    }
    for (const key of PARITY_RUNTIME_KEYS) {
      try {
        const runtime = runtimes[key];
        if (runtime && typeof runtime.reset === 'function') runtime.reset();
      } catch (err) {
        errors.push({ tier: key, error: formatError(err) });
      }
    }
    stats = {
      packetsIngested: 0,
      messagesIngested: 0,
      actionsDispatched: 0,
      totalErrors: 0,
      lastErrorCount: 0,
    };
    const snapshot = getSnapshot();
    const resultSnapshot = errors.length > 0
      ? deepFreeze({ ...snapshot, resetErrors: [...errors] })
      : snapshot;
    notify(resultSnapshot, { reason: 'reset', ok: errors.length === 0, errors });
    return resultSnapshot;
  }

  function dispose() {
    listeners.clear();
  }

  return Object.freeze({
    session,
    runtimes,
    ingestPacket,
    ingestMessage,
    dispatchAction,
    getSnapshot,
    getTierSnapshot,
    subscribe,
    reset,
    dispose,
  });
}
