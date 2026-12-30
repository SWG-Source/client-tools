// Classic SWG keyboard shortcuts for the live Parity UI shell (Tier 0-7).
//
// Pure zero-dependency ESM. Zero unsafe HTML sinks, zero dynamic code
// evaluation, zero browser globals required at import time.

function freezeBinding(entry) {
  return Object.freeze({ ...entry });
}

export const SWG_DEFAULT_KEYMAP = Object.freeze({
  C: freezeBinding({ action: 'tier', tierId: 4, tierKey: 'character', label: 'Character Sheet' }),
  I: freezeBinding({ action: 'tier', tierId: 4, tierKey: 'character', label: 'Inventory' }),
  K: freezeBinding({ action: 'tier', tierId: 4, tierKey: 'character', label: 'Skills & Expertise' }),
  M: freezeBinding({ action: 'tier', tierId: 6, tierKey: 'galaxy', label: 'Planet Map' }),
  V: freezeBinding({ action: 'tier', tierId: 6, tierKey: 'galaxy', label: 'Travel & Map' }),
  J: freezeBinding({ action: 'tier', tierId: 6, tierKey: 'galaxy', label: 'Journal & Missions' }),
  O: freezeBinding({ action: 'tier', tierId: 6, tierKey: 'galaxy', label: 'Community & Social' }),
  B: freezeBinding({ action: 'tier', tierId: 5, tierKey: 'economy', label: 'Bazaar & Economy' }),
  T: freezeBinding({ action: 'tier', tierId: 2, tierKey: 'interaction', label: 'Trade & Interaction' }),
  'Alt+P': freezeBinding({ action: 'toggle', tierId: null, tierKey: null, label: 'Show or hide live game data' }),
  'Alt+0': freezeBinding({ action: 'tier', tierId: 0, tierKey: 'worldEnv', label: 'World & Env' }),
  'Alt+1': freezeBinding({ action: 'tier', tierId: 1, tierKey: 'hud', label: 'HUD' }),
  'Alt+2': freezeBinding({ action: 'tier', tierId: 2, tierKey: 'interaction', label: 'Interaction' }),
  'Alt+3': freezeBinding({ action: 'tier', tierId: 3, tierKey: 'combat', label: 'Combat' }),
  'Alt+4': freezeBinding({ action: 'tier', tierId: 4, tierKey: 'character', label: 'Character' }),
  'Alt+5': freezeBinding({ action: 'tier', tierId: 5, tierKey: 'economy', label: 'Economy' }),
  'Alt+6': freezeBinding({ action: 'tier', tierId: 6, tierKey: 'galaxy', label: 'Galaxy' }),
  'Alt+7': freezeBinding({ action: 'tier', tierId: 7, tierKey: 'space', label: 'Space' }),
});

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function isContentEditableFlag(node) {
  if (node.isContentEditable === true) return true;
  const attr =
    typeof node.getAttribute === 'function' ? node.getAttribute('contenteditable') : node.contentEditable;
  if (typeof attr === 'string') {
    const normalized = attr.trim().toLowerCase();
    return normalized === '' || normalized === 'true' || normalized === 'plaintext-only';
  }
  return false;
}

function isTextboxRole(node) {
  const role = typeof node.getAttribute === 'function' ? node.getAttribute('role') : node.role;
  return typeof role === 'string' && role.trim().toLowerCase() === 'textbox';
}

function isEditableElement(node) {
  let cur = node;
  let depth = 0;
  while (cur && typeof cur === 'object' && depth < 32) {
    const tag = typeof cur.tagName === 'string' ? cur.tagName.toUpperCase() : '';
    if (EDITABLE_TAGS.has(tag)) return true;
    if (isContentEditableFlag(cur)) return true;
    if (isTextboxRole(cur)) return true;
    cur = cur.parentNode ?? null;
    depth += 1;
  }
  return false;
}

function hasEditableEventTarget(event) {
  if (isEditableElement(event.target)) return true;
  if (typeof event.composedPath === 'function') {
    const path = event.composedPath();
    if (Array.isArray(path)) {
      for (const node of path) {
        if (isEditableElement(node)) return true;
      }
    }
  }
  return false;
}

function normalizeKeyToken(rawKey) {
  if (typeof rawKey !== 'string') return '';
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.length === 1) return trimmed.toUpperCase();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('key') && trimmed.length === 4) {
    return trimmed[3].toUpperCase();
  }
  if (lower.startsWith('digit') && trimmed.length === 6) {
    return trimmed[5];
  }
  return trimmed[0].toUpperCase() + trimmed.slice(1).toLowerCase();
}

function normalizeComboString(combo) {
  if (typeof combo !== 'string') return '';
  const parts = combo
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return '';

  let hasCtrl = false;
  let hasAlt = false;
  let hasMeta = false;
  let hasShift = false;
  let keyToken = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') {
      hasCtrl = true;
    } else if (lower === 'alt' || lower === 'option') {
      hasAlt = true;
    } else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'super') {
      hasMeta = true;
    } else if (lower === 'shift') {
      hasShift = true;
    } else {
      keyToken = normalizeKeyToken(part);
    }
  }

  if (!keyToken) return '';
  const prefix = [];
  if (hasCtrl) prefix.push('Ctrl');
  if (hasAlt) prefix.push('Alt');
  if (hasMeta) prefix.push('Meta');
  if (hasShift) prefix.push('Shift');
  prefix.push(keyToken);
  return prefix.join('+');
}

function normalizeBinding(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 7) {
    return freezeBinding({ action: 'tier', tierId: value, tierKey: null, label: `Panel ${value}` });
  }
  if (value === 'toggle') {
    return freezeBinding({ action: 'toggle', tierId: null, tierKey: null, label: 'Show or hide live game data' });
  }
  const obj = asObject(value);
  if (!obj) return null;
  if (obj.action === 'toggle') {
    return freezeBinding({
      action: 'toggle',
      tierId: null,
      tierKey: null,
      label: typeof obj.label === 'string' && obj.label.length > 0 ? obj.label : 'Show or hide live game data',
    });
  }
  const tierId = obj.tierId;
  if (
    (obj.action === 'tier' || obj.action === undefined) &&
    typeof tierId === 'number' &&
    Number.isInteger(tierId) &&
    tierId >= 0 &&
    tierId <= 7
  ) {
    return freezeBinding({
      action: 'tier',
      tierId,
      tierKey: typeof obj.tierKey === 'string' ? obj.tierKey : null,
      label: typeof obj.label === 'string' && obj.label.length > 0 ? obj.label : `Panel ${tierId}`,
    });
  }
  return null;
}

function normalizeKeymap(keymap) {
  const source = keymap === undefined || keymap === null ? SWG_DEFAULT_KEYMAP : asObject(keymap);
  if (!source) {
    throw new TypeError('keymap must be a plain object mapping key combos to actions');
  }
  const normalized = Object.create(null);
  for (const [rawCombo, rawBinding] of Object.entries(source)) {
    const combo = normalizeComboString(rawCombo);
    const binding = normalizeBinding(rawBinding);
    if (!combo || !binding) continue;
    normalized[combo] = binding;
  }
  return Object.freeze(normalized);
}

function extractKeyToken(event) {
  const rawKey = typeof event.key === 'string' ? event.key : '';
  if (rawKey.length === 1 && /^[A-Za-z0-9]$/.test(rawKey)) {
    return rawKey.toUpperCase();
  }
  if (event.altKey === true && typeof event.code === 'string') {
    if (/^Key[A-Za-z]$/.test(event.code)) return event.code[3].toUpperCase();
    if (/^Digit[0-9]$/.test(event.code)) return event.code[5];
  }
  return normalizeKeyToken(rawKey);
}

function lookupEventCombo(event, map) {
  const keyToken = extractKeyToken(event);
  if (!keyToken) return null;

  const mods = [];
  if (event.ctrlKey === true) mods.push('Ctrl');
  if (event.altKey === true) mods.push('Alt');
  if (event.metaKey === true) mods.push('Meta');

  // Require an explicit Shift-qualified combo when Shift is held.
  if (event.shiftKey === true) {
    const withShift = [...mods, 'Shift', keyToken].join('+');
    if (Object.hasOwn(map, withShift)) {
      return { combo: withShift, binding: map[withShift] };
    }
    return null;
  }

  const baseCombo = [...mods, keyToken].join('+');
  if (Object.hasOwn(map, baseCombo)) {
    return { combo: baseCombo, binding: map[baseCombo] };
  }
  return null;
}

function hasUnexpectedModifiers(event, map) {
  const ctrl = event.ctrlKey === true;
  const meta = event.metaKey === true;
  const shift = event.shiftKey === true;
  if (!ctrl && !meta && !shift) return false;
  // Allow Ctrl/Meta/Shift ONLY when the active keymap explicitly binds that exact combo.
  return lookupEventCombo(event, map) === null;
}

function isEventSuppressed(event, map, doc, listenerTarget) {
  if (!event || typeof event !== 'object') return true;
  if (event.repeat === true || event.defaultPrevented === true || event.isComposing === true) return true;
  if (hasEditableEventTarget(event)) return true;
  if (
    doc &&
    doc.activeElement &&
    (event.target === undefined ||
      event.target === null ||
      event.target === doc ||
      event.target === listenerTarget ||
      event.target === doc.body) &&
    isEditableElement(doc.activeElement)
  ) {
    return true;
  }
  if (hasUnexpectedModifiers(event, map)) return true;
  return false;
}

export function resolveParityShortcut(event, keymap) {
  const map = keymap === undefined || keymap === null ? SWG_DEFAULT_KEYMAP : normalizeKeymap(keymap);
  if (!event || typeof event !== 'object') return null;
  if (event.repeat === true || event.defaultPrevented === true || event.isComposing === true) return null;
  if (hasEditableEventTarget(event)) return null;
  const doc = event.target && typeof event.target === 'object' ? event.target.ownerDocument : null;
  if (
    doc &&
    doc.activeElement &&
    (event.target === doc || event.target === doc.body) &&
    isEditableElement(doc.activeElement)
  ) {
    return null;
  }
  if (hasUnexpectedModifiers(event, map)) return null;

  const match = lookupEventCombo(event, map);
  if (!match) return null;

  return Object.freeze({
    combo: match.combo,
    action: match.binding.action,
    tierId: match.binding.tierId,
    tierKey: match.binding.tierKey,
    label: match.binding.label,
  });
}

export function attachParityShortcuts(target, shell, opts = {}) {
  if (
    !target ||
    typeof target.addEventListener !== 'function' ||
    typeof target.removeEventListener !== 'function'
  ) {
    throw new TypeError(
      'attachParityShortcuts requires an event target with addEventListener() and removeEventListener()',
    );
  }
  if (!shell || typeof shell !== 'object') {
    throw new TypeError('attachParityShortcuts requires a parity shell instance');
  }

  const options = asObject(opts) ?? {};
  const doc =
    options.document ??
    target.ownerDocument ??
    (target.document && typeof target.document === 'object' ? target.document : null) ??
    (typeof document !== 'undefined' ? document : null);

  let activeKeymap = normalizeKeymap(options.keymap);
  let destroyed = false;

  function isSuppressed(event) {
    if (destroyed) return true;
    return isEventSuppressed(event, activeKeymap, doc, target);
  }

  function handleKeydown(event) {
    if (destroyed || isSuppressed(event)) return;
    const resolved = resolveParityShortcut(event, activeKeymap);
    if (!resolved) return;

    if (options.preventDefault !== false && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }

    if (resolved.action === 'toggle') {
      if (typeof shell.toggle === 'function') {
        shell.toggle();
      }
    } else if (resolved.action === 'tier') {
      if (
        options.openOnTierShortcut !== false &&
        typeof shell.isOpen === 'function' &&
        !shell.isOpen() &&
        typeof shell.toggle === 'function'
      ) {
        shell.toggle(true);
      }
      if (typeof shell.setActiveTier === 'function') {
        shell.setActiveTier(resolved.tierId, Boolean(options.focusTab));
      }
    }

    if (typeof options.onShortcut === 'function') {
      options.onShortcut(resolved, event);
    }
  }

  target.addEventListener('keydown', handleKeydown);

  function setKeymap(map) {
    if (destroyed) return null;
    activeKeymap = normalizeKeymap(map);
    return activeKeymap;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    target.removeEventListener('keydown', handleKeydown);
  }

  return {
    destroy,
    isSuppressed,
    setKeymap,
  };
}
