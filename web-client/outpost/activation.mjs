import { createHash, randomUUID } from 'node:crypto';
import { stable, HUD_FEATURES } from '../public/outpost/model.mjs';
import { resolveProfile } from '../public/outpost/resolve.mjs';
import { requireState } from './storage.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const stock = () => ({ id: randomUUID(), stock: true });
const stored = snapshot => snapshot?.profile?.id ?? null;
const label = snapshot => snapshot?.stock ? 'Original game settings' : snapshot?.profile?.name ?? null;

export function currentMode(state, mode) {
  return state.launches[mode] ??= { active: stock(), previous: null, next: null };
}

// Personal HUD mods have no server dependency. Changing the destination is
// permitted, changing the installed data or Web build requires fresh approval.
function eligibility(context) {
  if (!context) return 'Select a patched game folder and a Web Client build on the start page.';
  if (context.edition !== 'source') return 'This edition cannot load mod profiles.';
  if ((!context.supportsPalette && !context.supportsHud && !context.supportsPainting) || !context.memory64)
    return 'Build the Web Client from the current source to enable mod profiles.';
  return '';
}

function binding(context) {
  if (eligibility(context)) return null;
  const { folder, dataFingerprint, loaderSha256, wasmSha256, mode, edition } = context;
  return hash(stable({ folder, dataFingerprint, loaderSha256, wasmSha256, mode, edition }));
}

function renderProfile(catalog, profile) {
  const resolved = resolveProfile(catalog, profile);
  const hud = resolved.hud.reduce((mask, key) => mask | HUD_FEATURES[key], 0);
  requireState(resolved.palette || hud || resolved.painting, resolved.issues[0] || 'Choose at least one mod and resolve any conflicts first.');
  const payload = stable({ palette: resolved.palette, hud, ...(resolved.painting && { painting: resolved.painting }) });
  return { generation: hash(payload), payload, hud: hud !== 0, palette: !!resolved.palette, painting: !!resolved.painting };
}

function supported(context, render) {
  return (!render.painting || context?.supportsPainting) && (!render.hud || context?.supportsHud) && (!render.palette || context?.supportsPalette);
}

// A gateway never reads its next profile after construction. All current
// tabs and future children of its shared GPU session see the same generation.
export function createActivation(store, mode, readCatalog) {
  let { state } = store.read();
  const checkSchema = data => requireState(!data || data.schema === 1, 'This library needs a newer Web Client.');
  checkSchema(state);
  let frozen = mode === 'none' ? null : state?.launches[mode];
  // Stock has no native hook to acknowledge. Record the switch at the
  // clean restart only if this is still the same request.
  if (frozen?.next?.stock) {
    const expected = frozen.next.id;
    store.write(null, saved => {
      checkSchema(saved);
      const launch = saved?.launches[mode];
      if (launch?.next?.id !== expected) return;
      if (!launch.active.stock) launch.previous = launch.active;
      launch.active = launch.next;
      launch.next = null;
      return saved;
    });
    state = store.read().state;
    checkSchema(state);
    frozen = state?.launches[mode];
  }
  const candidate = frozen?.next || frozen?.active;
  const approved = candidate && !candidate.stock;
  // An unavailable feed can hide a local dependency. Block the affected
  // launch but keep the manager available for a new review or stock restart.
  let pinned = null;
  if (approved) {
    try { pinned = renderProfile(readCatalog(state), candidate.profile); }
    catch { /* Keep the approved snapshot for recovery. */ }
  }
  let acknowledged = frozen?.active?.id === candidate?.id;

  function verify(context) {
    if (!approved) return null;
    store.check(context.folder);
    requireState(pinned && supported(context, pinned) && binding(context) === candidate.binding && pinned.generation === candidate.generation,
      'Your Web Client, installation or profile changed. Review it again in Mods.');
    return pinned;
  }

  function ready({ context, generation, isCurrent }) {
    if (!approved || verify(context).generation !== generation || !isCurrent()) return false;
    if (acknowledged) return true;
    store.write(context.folder, saved => {
      checkSchema(saved);
      const launch = saved?.launches[mode];
      if (launch?.active.id === candidate.id) {
        acknowledged = true;
        return;
      }
      if (launch?.next?.id !== candidate.id || !isCurrent()) return;
      // Reconfirming the same rendered setup must not evict the last different
      // setup. A fresh binding still needs the normal native acknowledgement.
      if (launch.active.stock || launch.active.generation !== candidate.generation)
        launch.previous = launch.active;
      launch.active = launch.next;
      launch.next = null;
      return saved;
    });
    acknowledged = store.read(context.folder).state?.launches[mode]?.active.id === candidate.id;
    return acknowledged;
  }

  function describe(state, context) {
    const launch = currentMode(state, mode);
    const reason = mode === 'none' ? 'Open the native Web Client launcher to enable profiles.' : eligibility(context);
    const key = binding(context);
    const mismatch = approved && (!pinned || !supported(context, pinned) || candidate.binding !== key || candidate.generation !== pinned.generation);
    return {
      mode, binding: key, available: !reason, reason,
      supportsPalette: !!context?.supportsPalette, supportsPainting: !!context?.supportsPainting, supportsHud: !!context?.supportsHud,
      active: stored(launch.active), activeName: label(launch.active),
      pending: stored(launch.next), pendingName: label(launch.next), pendingStock: !!launch.next?.stock,
      previous: stored(launch.previous), previousName: label(launch.previous), previousStock: !!launch.previous?.stock,
      snapshots: Object.fromEntries(['active', 'next', 'previous'].flatMap(slot => {
        const saved = launch[slot];
        if (!saved?.profile) return [];
        return [[slot, {
          profile: structuredClone(saved.profile), generation: saved.generation,
          currentBuild: saved.binding === key,
        }]];
      })),
      approved: !!approved, changed: !!launch.next,
      starting: !!launch.next && launch.next.id === candidate?.id && !mismatch,
      needsReview: !!mismatch,
      restartRequired: !!approved && launch.active.id !== candidate.id && launch.next?.id !== candidate.id,
      running: stored(candidate), runningName: label(candidate), generation: candidate?.generation ?? null,
    };
  }

  function schedule(state, catalog, action, data, context) {
    requireState(mode !== 'none', 'Open the Web Client gateway first.');
    const launch = currentMode(state, mode);
    if (action === 'forgetPrevious') {
      requireState(launch.previous && !launch.next, 'Finish the pending change before forgetting a previous setup.');
      launch.previous = null;
      return;
    }
    if (action === 'cancel') {
      launch.next = null;
      return;
    }
    if (action === 'disable') {
      launch.next = stock();
      return;
    }
    const key = binding(context);
    requireState(key && key === data.binding, 'The game or build changed. Reopen Mods to review the current one.');
    if (action === 'restore') {
      const previous = launch.previous;
      requireState(previous, 'No earlier setup is available.');
      if (previous.stock) {
        launch.next = stock();
        return;
      }
      requireState(previous.binding === key, 'The earlier setup belongs to a different build or installation. Review it again.');
      const render = renderProfile(catalog, previous.profile);
      requireState(supported(context, render), 'This build does not support the previous features.');
      const { generation } = render;
      requireState(previous.generation === generation, 'The previous mod settings changed. Review the updated releases.');
      launch.next = { ...previous, id: randomUUID() };
      return;
    }
    const render = renderProfile(catalog, data.profile);
    requireState(supported(context, render), 'Rebuild your Web Client to use the selected features.');
    const { generation } = render;
    launch.next = { id: randomUUID(), profile: data.profile, generation, binding: key };
  }

  return {
    hooks: { enabled: !!approved, pin: verify, ready },
    describe, schedule,
  };
}
