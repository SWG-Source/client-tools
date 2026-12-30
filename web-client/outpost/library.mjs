import { randomBytes } from 'node:crypto';
import pkg from '../package.json' with { type: 'json' };
import { createActivation } from './activation.mjs';
import { createFeed } from './feed.mjs';
import { openStorage, requireState, UserError } from './storage.mjs';
import { checkUpdates } from '../public/outpost/updates.mjs';
import { resolveProfile } from '../public/outpost/resolve.mjs';
import {
  validateCatalog, validateCollection, validateProfile, validateProject, validateUpgrade, stable,
} from '../public/outpost/model.mjs';

function initial() {
  return {
    schema: 1, profiles: [{ id: 'main', name: 'Main', items: [], collections: [], winners: {} }],
    selected: 'main', saved: [], following: [], projects: [], collections: [],
    launches: {}, seen: { projects: [], collections: [] }, feed: null,
  };
}

function validate(fn) {
  try { return fn(); } catch (error) { throw new UserError(error.message); }
}

function profileEdit(state, catalog, profile) {
  validate(() => validateProfile(profile));
  const resolved = resolveProfile(catalog, profile);
  requireState(!resolved.issues.length && !resolved.conflicts.length,
    resolved.issues[0] || 'Choose which mods to use before saving.');
  const index = state.profiles.findIndex(row => row.id === profile.id);
  requireState(!state.profiles.some(row => row.id !== profile.id &&
    row.name.trim().toLowerCase() === profile.name.trim().toLowerCase()),
    'A profile already uses that name. Choose a different one.');
  requireState(index !== -1 || state.profiles.length < 64, 'Keep up to 64 profiles. Remove an unused profile first.');
  if (index === -1) state.profiles.push(profile);
  else state.profiles[index] = profile;
  state.selected = profile.id;
}

const groups = { project: 'projects', collection: 'collections', feature: 'features' };

function toggle(state, catalog, list, key) {
  const index = state[list].indexOf(key);
  if (index !== -1) return state[list].splice(index, 1);
  const [kind, id] = typeof key === 'string' ? key.split('/') : [];
  requireState(Object.hasOwn(groups, kind) && key === kind + '/' + id &&
    catalog[groups[kind]].some(row => row.id === id), 'Choose a current catalog listing.');
  state[list].push(key);
}

function include(state, catalog, key, item) {
  validate(() => key === 'projects' ? validateProject(item) : validateCollection(item, catalog));
  const index = state[key].findIndex(row => row.id === item.id);
  requireState(index !== -1 || !catalog[key].some(row => row.id === item.id),
    'A published listing already owns this ID. Use a new ID for your copy.');
  const previous = state[key][index];
  if (previous) {
    if (stable(previous) === stable(item)) return;
    // Apply the same immutability rules to personal versions as to public listings.
    const before = { ...catalog, sequence: 1 };
    const after = { ...catalog, sequence: 2, [key]: catalog[key].map(old => old.id === item.id ? item : old) };
    validate(() => validateUpgrade(before, after));
    state[key][index] = item;
  } else state[key].push(item);
}

// Drop a whole local listing only after it is no longer pinned. Old
// collection revisions and previous launches are still reproducible setups.
function removeImport(state, catalog, { kind, id }) {
  const key = kind === 'project' ? 'projects' : kind === 'collection' ? 'collections' : null;
  requireState(key && state[key].some(item => item.id === id), 'Choose one of your local imports.');
  const held = profile => kind === 'collection'
    ? profile.collections.some(item => item.id === id)
    : profile.items.some(item => item.project === id) || Object.values(profile.winners).includes(id);
  const profile = state.profiles.find(held);
  if (profile) throw new UserError(`Remove this listing from the profile “${profile.name}” first.`);
  for (const [mode, launch] of Object.entries(state.launches)) {
    for (const slot of ['active', 'next', 'previous']) {
      if (launch[slot]?.profile && held(launch[slot].profile))
        throw new UserError(`The ${slot} setup in Web ${mode === 'multi' ? 'Multi' : 'Solo'} still uses this listing.`);
    }
  }
  if (kind === 'project') {
    const use = catalog.projects.find(p => p.releases.some(r => Object.hasOwn(r.manifest.requires, id)));
    if (use) throw new UserError(`The project “${use.title}” still depends on this import.`);
    const group = catalog.collections.find(c => c.revisions.some(r =>
      [...r.required, ...r.optional].some(ref => ref.project === id)));
    if (group) throw new UserError(`The collection “${group.title}” still includes this import.`);
  }
  state[key] = state[key].filter(item => item.id !== id);
  state.seen[key] = state.seen[key].filter(item => item !== id);
  for (const list of ['saved', 'following'])
    state[list] = state[list].filter(item => item !== kind + '/' + id);
}

export function openLibrary({ mode, appDir, context, folder }) {
  const store = openStorage(appDir);
  const token = randomBytes(32).toString('hex');
  const feed = createFeed();

  function combined(state) {
    const catalog = feed.catalog(state.feed);
    if (!state.projects.length && !state.collections.length) return catalog;
    catalog.projects.push(...state.projects);
    catalog.collections.push(...state.collections);
    return validate(() => validateCatalog(catalog));
  }

  // Never reinterpret a local listing as a different public listing when a
  // configured feed disappears. Hide unresolvable imports without deleting
  // them and keep stock recovery accessible until the source is restored.
  function display(state) {
    try { return { catalog: combined(state) }; }
    catch (error) {
      if (!(error instanceof UserError)) throw error;
      return {
        catalog: feed.catalog(state.feed),
        catalogWarning: 'Local imports are hidden. Restore the catalog they use and check for updates. ' + error.message,
      };
    }
  }

  const activation = createActivation(store, mode, combined);
  const read = () => {
    const { revision, state } = store.read();
    requireState(!state || state.schema === 1, 'This library needs a newer Web Client.');
    return { revision, state: state ?? initial() };
  };

  function edit(expected, dir, recovery, fn) {
    store.write(dir, (saved, revision) => {
      requireState(expected === revision, 'This library changed in another tab. Reload to review the latest version.');
      const state = saved ?? initial();
      requireState(state.schema === 1, 'This library needs a newer Web Client.');
      fn(state);
      if (!recovery) combined(state); // Complete validation before commit, including all cross-project dependencies.
      return state;
    });
  }

  // Only the operator-configured endpoint is consulted. No identifiers,
  // selections, file locations or other details are supplied by this client.
  let checking;
  function check() {
    checking ??= (async () => {
      const { state } = read();
      const next = await feed.check(state.feed);
      if (next === state.feed) return;
      const dir = await folder();
      store.write(dir, saved => {
        const current = saved ?? initial();
        requireState(current.schema === 1, 'This library needs a newer Web Client.');
        if (stable(current.feed) !== stable(state.feed)) return;
        current.feed = next;
        const publicCatalog = feed.catalog(next);
        // A locally authored release that subsequently becomes public loses
        // its local namespace only if ownership and all pinned bytes match.
        for (const group of ['projects', 'collections']) {
          current[group] = current[group].filter(local => {
            const published = publicCatalog[group].find(row => row.id === local.id);
            if (!published) return true;
            const before = { ...publicCatalog, sequence: 1, [group]:
              publicCatalog[group].map(row => row.id === local.id ? local : row) };
            validate(() => validateUpgrade(before, { ...publicCatalog, sequence: 2 }));
            return false;
          });
        }
        combined(current);
        return current;
      });
    })().finally(() => { checking = null; });
    return checking;
  }

  const updateInput = state => ({
    ...display(state), profiles: state.profiles, seen: state.seen, clientVersion: pkg.version,
  });

  function summary() {
    const { state } = read();
    const update = checkUpdates(updateInput(state));
    const count = update.mods.length + update.collections.length + Number(!!update.client);
    const info = feed.describe(state.feed);
    // On the splash screen we only wait for the local cache. With an explicit
    // subscription, at most one background refresh is attempted every six hours.
    if (info.configured && (!info.checkedAt || Date.now() - Date.parse(info.checkedAt) > 21600000))
      check().catch(() => {});
    const launch = state.launches[mode];
    return {
      status: info.status === 'offline' ? 'offline' : count ? 'available' :
        info.status === 'current' ? 'current' : 'unchecked',
      updates: count, newMods: update.newMods.length, newCollections: update.newCollections.length,
      profile: launch?.active?.profile?.name ?? null, pending: !!launch?.next,
    };
  }

  async function view() {
    if (checking) await checking.catch(() => {});
    const ctx = await context();
    const { revision, state } = read();
    const input = updateInput(state);
    return {
      ...input, mode: 'local', token, revision, selected: state.selected,
      saved: state.saved, following: state.following, updates: checkUpdates(input),
      localIds: input.catalogWarning ? [] : state.projects.map(item => item.id),
      localCollectionIds: input.catalogWarning ? [] : state.collections.map(item => item.id),
      localBytes: Buffer.byteLength(JSON.stringify([...state.projects, ...state.collections])) - 2,
      catalogBytes: Buffer.byteLength(JSON.stringify(input.catalog)),
      communityURL: feed.communityURL,
      feed: feed.describe(state.feed), boot: activation.describe(state, ctx),
    };
  }

  async function act({ action, payload, revision }) {
    requireState(payload && typeof payload === 'object' && !Array.isArray(payload) &&
      Number.isSafeInteger(revision) && typeof action === 'string', 'Choose a JAFFM Outpost action.');
    if (action === 'check') {
      await check();
      return view();
    }
    const ctx = action === 'stage' || action === 'restore' ? await context() : null;
    const dir = ctx?.folder || await folder();
    const recovery = action === 'disable' || action === 'cancel';
    edit(revision, dir, recovery, state => {
      const catalog = recovery ? null : combined(state);
      switch (action) {
        case 'stage':
        case 'profile':
          profileEdit(state, catalog, payload.profile);
          if (action === 'stage') activation.schedule(state, catalog, action, payload, ctx);
          break;
        case 'disable': case 'restore': case 'cancel': case 'forgetPrevious':
          activation.schedule(state, catalog, action, payload, ctx);
          break;
        case 'select': case 'remove': {
          const id = payload.id;
          requireState(state.profiles.some(row => row.id === id), 'Choose a profile in your library.');
          if (action === 'select') state.selected = id;
          else {
            requireState(id !== 'main', 'Keep Main as your starting profile.');
            state.profiles = state.profiles.filter(row => row.id !== id);
            if (state.selected === id) state.selected = 'main';
          }
          break;
        }
        case 'bookmark': toggle(state, catalog, 'saved', payload.key); break;
        case 'follow': toggle(state, catalog, 'following', payload.key); break;
        case 'removeImport': removeImport(state, catalog, payload); break;
        case 'importProject': include(state, catalog, 'projects', payload.project); break;
        case 'importCollection': include(state, catalog, 'collections', payload.collection); break;
        case 'seen':
          for (const group of ['projects', 'collections']) {
            const ids = payload[group] ?? [];
            const known = new Set(catalog[group].map(row => row.id));
            requireState(Array.isArray(ids) && ids.every(id => known.has(id)), 'The catalog changed. Reopen New mods.');
            state.seen[group] = [...new Set([...state.seen[group], ...ids])];
          }
          break;
        default: throw new UserError('Unknown library action.');
      }
    });
    return view();
  }

  return { hooks: activation.hooks, token, summary, view, act };
}
