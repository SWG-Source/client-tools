// Web Gamepad dual-rumble bridge (Layer A) for the native SwgClient page.
// Served at /native/native-haptics.mjs and attached to Module.SWGHAPTICS before callMain().
// Safe to import in Node tests and browsers without Gamepad API support.

export const MAX_HAPTIC_DURATION_MS = 5000;
const MAX_GAMEPADS = 64;

function clamp(value, min, max) {
  let n;
  try {
    n = Number(value);
  } catch {
    return min;
  }
  if (Number.isNaN(n)) return min;
  if (n <= min) return min;
  if (n >= max) return max;
  return n;
}

function defaultGetGamepads() {
  try {
    const fn = globalThis.navigator?.getGamepads;
    return typeof fn === 'function' ? fn.call(globalThis.navigator) : [];
  } catch {
    return [];
  }
}

function noop() {}

function readPlayEffect(actuator) {
  try {
    const fn = actuator ? actuator.playEffect : undefined;
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function hasDualRumbleEffects(actuator) {
  try {
    // Modern spec exposes actuator.effects[]; legacy Chrome exposes actuator.type.
    const effects = actuator.effects;
    if (Array.isArray(effects)) return effects.includes('dual-rumble');
    return actuator.type === 'dual-rumble';
  } catch {
    return false;
  }
}

function hasDualRumble(actuator) {
  return readPlayEffect(actuator) !== null && hasDualRumbleEffects(actuator);
}

function swallowPromise(result) {
  try {
    if (!result || (typeof result !== 'object' && typeof result !== 'function')) return;
    const catchFn = result.catch;
    if (typeof catchFn === 'function') {
      catchFn.call(result, noop);
      return;
    }
    const thenFn = result.then;
    if (typeof thenFn === 'function') {
      thenFn.call(result, undefined, noop);
    }
  } catch {}
}

function isConnectedPad(pad) {
  try {
    return typeof pad === 'object' && pad !== null && pad.connected !== false;
  } catch {
    return false;
  }
}

function readPad(pads, index) {
  try {
    return pads[index];
  } catch {
    return undefined;
  }
}

function readActuator(pad) {
  try {
    return pad ? pad.vibrationActuator : undefined;
  } catch {
    return undefined;
  }
}

function readPadsLength(pads) {
  try {
    const len = pads.length;
    if (!Number.isFinite(len) || len <= 0) return 0;
    return Math.min(Math.floor(len), MAX_GAMEPADS);
  } catch {
    return 0;
  }
}

function readProp(obj, key, fallback) {
  try {
    const val = obj[key];
    return val === undefined ? fallback : val;
  } catch {
    return fallback;
  }
}

function readPadId(pad) {
  try {
    const id = pad?.id;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function isSamePad(entry, pad) {
  const curId = readPadId(pad);
  if (entry.padId !== undefined || curId !== undefined) {
    return entry.padId === curId;
  }
  return true;
}

/**
 * Create a Web Gamepad dual-rumble haptics controller.
 *
 * @param {object} [options]
 * @param {() => ArrayLike<Gamepad | null | undefined>} [options.getGamepads]
 * @param {() => number} [options.now]
 */
export function createHapticsController(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const optGetGamepads = readProp(opts, 'getGamepads', undefined);
  const getGamepads = typeof optGetGamepads === 'function' ? optGetGamepads : defaultGetGamepads;
  const optNow = readProp(opts, 'now', undefined);
  const hasCustomNow = typeof optNow === 'function';
  const customNow = hasCustomNow ? optNow : null;
  /** @type {Map<number, { startedAt: number | null, duration: number, domain: string | null, padId: string | undefined }>} */
  const activePads = new Map();
  const nowSample = { value: 0, domain: null };
  let stopEpoch = 0;

  function trackPad(idx, startedAt, duration, domain, padId) {
    const existing = activePads.get(idx);
    if (existing !== undefined) {
      existing.startedAt = startedAt;
      existing.duration = duration;
      existing.domain = domain;
      existing.padId = padId;
      return;
    }
    if (activePads.size >= MAX_GAMEPADS) {
      const oldest = activePads.keys().next().value;
      activePads.delete(oldest);
    }
    activePads.set(idx, { startedAt, duration, domain, padId });
  }

  function readPads() {
    try {
      const pads = getGamepads();
      if (!pads || typeof pads !== 'object' || typeof pads.length !== 'number') return [];
      return pads;
    } catch {
      return [];
    }
  }

  function readNow() {
    try {
      let value;
      let domain;
      if (hasCustomNow) {
        value = Number(customNow());
        domain = 'custom';
      } else {
        const perf = globalThis.performance;
        if (perf && typeof perf.now === 'function') {
          value = Number(perf.now());
          domain = 'perf';
        } else {
          value = Number(Date.now());
          domain = 'date';
        }
      }
      if (!Number.isFinite(value)) return null;
      nowSample.value = value;
      nowSample.domain = domain;
      return nowSample;
    } catch {
      return null;
    }
  }

  function pruneExpired(currentNow) {
    for (const [idx, entry] of activePads) {
      if (entry.domain === currentNow.domain &&
          Number.isFinite(entry.duration) &&
          currentNow.value - entry.startedAt >= entry.duration) {
        activePads.delete(idx);
      }
    }
  }

  function isSupported(index) {
    const pads = readPads();
    if (index !== undefined && index !== null) {
      if (!Number.isInteger(index) || index < 0 || index >= MAX_GAMEPADS) return false;
      const pad = readPad(pads, index);
      return isConnectedPad(pad) && hasDualRumble(readActuator(pad));
    }
    const len = readPadsLength(pads);
    for (let i = 0; i < len; i++) {
      const pad = readPad(pads, i);
      if (isConnectedPad(pad) && hasDualRumble(readActuator(pad))) return true;
    }
    return false;
  }

  function rumble(indexOrOptions, weakArg, strongArg, durationArg) {
    let weakMagnitude = 0;
    let strongMagnitude = 0;
    let durationMs = 0;
    let index;

    if (indexOrOptions !== null && typeof indexOrOptions === 'object' && !Array.isArray(indexOrOptions)) {
      weakMagnitude = readProp(indexOrOptions, 'weakMagnitude', 0);
      strongMagnitude = readProp(indexOrOptions, 'strongMagnitude', 0);
      durationMs = readProp(indexOrOptions, 'durationMs', 0);
      index = readProp(indexOrOptions, 'index', undefined);
    } else if (arguments.length > 1 || (indexOrOptions !== undefined && indexOrOptions !== null)) {
      // Positional form (E5-07 library_swg_haptics.js): rumble(index, weakMagnitude, strongMagnitude, durationMs)
      index = indexOrOptions;
      weakMagnitude = weakArg ?? 0;
      strongMagnitude = strongArg ?? 0;
      durationMs = durationArg ?? 0;
    }

    const pads = readPads();
    let padIndex = index;
    let activePadId;
    let actuator;
    let playEffect;

    if (padIndex !== undefined && padIndex !== null) {
      if (!Number.isInteger(padIndex) || padIndex < 0 || padIndex >= MAX_GAMEPADS) {
        return { ok: false, reason: 'invalid-index' };
      }
      const pad = readPad(pads, padIndex);
      if (!isConnectedPad(pad)) return { ok: false, reason: 'no-gamepad' };
      activePadId = readPadId(pad);
      actuator = readActuator(pad);
      playEffect = readPlayEffect(actuator);
      if (!playEffect) {
        return { ok: false, reason: 'no-actuator' };
      }
      if (!hasDualRumbleEffects(actuator)) {
        return { ok: false, reason: 'unsupported' };
      }
    } else {
      let hasConnected = false;
      let hasActuator = false;
      padIndex = -1;
      const len = readPadsLength(pads);
      for (let i = 0; i < len; i++) {
        const pad = readPad(pads, i);
        if (!isConnectedPad(pad)) continue;
        hasConnected = true;
        const act = readActuator(pad);
        const playFn = readPlayEffect(act);
        if (playFn) {
          hasActuator = true;
          if (hasDualRumbleEffects(act)) {
            padIndex = i;
            activePadId = readPadId(pad);
            actuator = act;
            playEffect = playFn;
            break;
          }
        }
      }
      if (padIndex < 0) {
        if (!hasConnected) return { ok: false, reason: 'no-gamepad' };
        if (!hasActuator) return { ok: false, reason: 'no-actuator' };
        return { ok: false, reason: 'unsupported' };
      }
    }

    const strong = clamp(strongMagnitude, 0, 1);
    const weak = clamp(weakMagnitude, 0, 1);
    const duration = Math.round(clamp(durationMs, 0, MAX_HAPTIC_DURATION_MS));
    const epoch = stopEpoch;

    try {
      const result = playEffect.call(actuator, 'dual-rumble', {
        startDelay: 0,
        duration,
        strongMagnitude: strong,
        weakMagnitude: weak,
      });
      swallowPromise(result);
    } catch {
      return { ok: false, reason: 'play-error' };
    }

    if (epoch !== stopEpoch) {
      return { ok: true, reason: 'ok' };
    }

    const currentNow = readNow();
    if (currentNow !== null) {
      pruneExpired(currentNow);
      if (duration > 0 && (strong > 0 || weak > 0)) {
        trackPad(padIndex, currentNow.value, duration, currentNow.domain, activePadId);
      } else {
        activePads.delete(padIndex);
      }
    } else if (duration > 0 && (strong > 0 || weak > 0)) {
      trackPad(padIndex, null, Infinity, null, activePadId);
    } else {
      activePads.delete(padIndex);
    }

    return { ok: true, reason: 'ok' };
  }

  function stopAll() {
    stopEpoch++;
    if (activePads.size === 0) return { ok: true, stopped: 0 };
    const currentNow = readNow();
    if (currentNow !== null) pruneExpired(currentNow);
    if (activePads.size === 0) return { ok: true, stopped: 0 };
    const targets = [...activePads.entries()];
    activePads.clear();

    const pads = readPads();
    let stopped = 0;
    for (const [idx, entry] of targets) {
      const pad = readPad(pads, idx);
      if (!isConnectedPad(pad) || !isSamePad(entry, pad)) continue;
      const actuator = readActuator(pad);
      if (!actuator) continue;

      try {
        let resetFn;
        try { resetFn = actuator.reset; } catch {}
        if (typeof resetFn === 'function') {
          swallowPromise(resetFn.call(actuator));
          stopped++;
        } else {
          const playFn = readPlayEffect(actuator);
          if (playFn && hasDualRumbleEffects(actuator)) {
            swallowPromise(playFn.call(actuator, 'dual-rumble', {
              startDelay: 0,
              duration: 0,
              strongMagnitude: 0,
              weakMagnitude: 0,
            }));
            stopped++;
          }
        }
      } catch {
        // Best-effort stop; never throw during shutdown or pagehide.
      }
    }

    return { ok: true, stopped };
  }

  function bindModuleHaptics(Module) {
    if (!Module || typeof Module !== 'object') return null;
    const api = { rumble, stopAll, isSupported };
    try {
      Module.SWGHAPTICS = api;
    } catch {
      return null;
    }
    return api;
  }

  return { rumble, stopAll, isSupported, bindModuleHaptics };
}
