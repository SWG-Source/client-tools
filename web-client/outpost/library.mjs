import { randomBytes } from 'node:crypto';
import pkg from '../package.json' with { type: 'json' };
import { createActivation } from './activation.mjs';
import { createSubscriptions } from './subscriptions.mjs';
import { openStorage, requireState, UserError } from './storage.mjs';
import { checkUpdates } from '../public/outpost/updates.mjs';
import { resolveProfile } from '../public/outpost/resolve.mjs';
import {
  MAX_LISTINGS, dependencyIssue, compareVersions, validateCatalog, validateCollection, validateProfile, validateProject, validateUpgrade, stable,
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
    if (key === 'projects') {
      const known = new Set(previous.releases.map(row => row.manifest.version));
      const latest = previous.releases.map(row => row.manifest.version).sort(compareVersions).at(-1);
      const added = item.releases.filter(row => !known.has(row.manifest.version));
      if (added.length && added.every(row => compareVersions(row.manifest.version, latest) < 0)) {
        requireState(['by', 'source', 'license'].every(field => previous[field] === item[field]),
          'An earlier release must keep the project credit, source and license.');
        item = { ...previous, releases: item.releases };
      }
    }
    if (stable(previous) === stable(item)) return;
    // Apply the same immutability rules to personal versions as to public listings.
    requireState(catalog[key].some(row => row.id === item.id), 'Restore the dependencies for this import before editing it.');
    const before = { ...catalog, sequence: 1 };
    const after = { ...catalog, sequence: 2, [key]: catalog[key].map(old => old.id === item.id ? item : old) };
    validate(() => validateUpgrade(before, after));
    state[key][index] = item;
  } else {
    validate(() => validateCatalog({ ...catalog, [key]: [...catalog[key], item] }));
    state[key].push(item);
  }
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
    const use = state.projects.find(p => p.releases.some(r => Object.hasOwn(r.manifest.requires, id)));
    if (use) throw new UserError(`The project “${use.title}” still depends on this import.`);
    const group = state.collections.find(c => c.revisions.some(r =>
      [...r.required, ...r.optional].some(ref => ref.project === id)));
    if (group) throw new UserError(`The collection “${group.title}” still includes this import.`);
  }
  state[key] = state[key].filter(item => item.id !== id);
  state.seen[key] = state.seen[key].filter(item => item !== id);
  for (const list of ['saved', 'following'])
    state[list] = state[list].filter(item => item !== kind + '/' + id);
}

// Compare just the previously stored records. Substituting a partial local
// history into the public catalog breaks unrelated public dependency checks.
function sameHistory(local, published, group) {
  if (!published || ['by', 'license', 'source'].some(key => local[key] !== published[key])) return false;
  const project = group === 'projects';
  const history = project ? 'releases' : 'revisions';
  const key = row => project ? row.manifest.version : row.revision;
  const known = new Map(published[history].map(row => [key(row), row]));
  return local[history].every(row => known.has(key(row)) && stable(known.get(key(row))) === stable(row));
}

function mergeCatalog(published, state, strict) {
  const catalog = { ...published };
  const deferred = [], unavailable = [];
  const projects = new Map(state.projects.map(item => [item.id, item]));
  const collections = new Map(state.collections.map(item => [item.id, item]));
  const keys = new Set(state.projects.map(p => p.releases[0].manifest.key).filter(Boolean));
  const blocked = new Set();
  const defer = (kind, item, reason) => {
    deferred.push({ kind, id: item.id, title: item.title, reason });
    if (kind === 'project') blocked.add(item.id);
    return false;
  };
  // A local ID always continues to mean the user's original listing. Hide
  // public dependents too so no public release is rebound to local content.
  let visible = published.projects.filter(p => {
    if (projects.has(p.id)) return defer('project', p, 'A local project uses this ID.');
    if (keys.has(p.releases[0].manifest.key)) return defer('project', p, 'A local palette uses this key.');
    return true;
  });
  const reliesOnBlocked = p => p.releases.some(r => Object.keys(r.manifest.requires).some(id => blocked.has(id)));
  visible = visible.filter(p => !reliesOnBlocked(p) || defer('project', p, 'A required public project is deferred.'));
  const available = new Map([...visible, ...state.projects].flatMap(p =>
    p.releases.map(r => [p.id + '@' + r.manifest.version, r.manifest])));
  const imports = state.projects.filter(item => {
    for (const release of item.releases) {
      for (const [id, v] of Object.entries(release.manifest.requires)) {
        const reason = dependencyIssue(release.manifest, available.get(id + '@' + v));
        if (!reason) continue;
        unavailable.push({ kind: 'project', item, reason });
        return false;
      }
    }
    return true;
  });
  catalog.projects = [...visible, ...imports];
  const versions = new Set(catalog.projects.flatMap(p => p.releases.map(r => p.id + '@' + r.manifest.version)));
  const members = c => c.revisions.flatMap(row => [...row.required, ...row.optional]);
  catalog.collections = published.collections.filter(c => {
    if (collections.has(c.id)) return defer('collection', c, 'A local collection uses this ID.');
    return !members(c).some(ref => blocked.has(ref.project)) || defer('collection', c, 'A required public listing is deferred.');
  });
  for (const item of state.collections) {
    const missing = members(item).find(ref => !versions.has(ref.project + '@' + ref.version));
    if (missing) unavailable.push({ kind: 'collection', item, reason: `Needs ${missing.project} v${missing.version}.` });
    else catalog.collections.push(item);
  }
  if (catalog.previews) catalog.previews = catalog.previews.filter(item =>
    !(projects.has(item.id) || collections.has(item.id)) || defer('preview', item, 'A local listing uses this ID.'));
  const extra = Buffer.byteLength(JSON.stringify(catalog)) - 2 * 1024 * 1024;
  const limits = [];
  if (extra > 0) limits.push(`${extra.toLocaleString('en-US')} more bytes`);
  for (const group of ['projects', 'collections']) {
    const over = catalog[group].length - MAX_LISTINGS;
    if (over > 0) limits.push(`${over} more slots for ${group}`);
  }
  if (limits.length) {
    const reason = `The combined catalog needs ${limits.join(' and ')}. Back up and remove unused local imports, then check again.`;
    requireState(!strict, reason);
    // An upgraded bundle can be larger before the first network check. Leave
    // backup and removal available, keeping any conflicting public IDs hidden.
    catalog.projects = visible;
    catalog.collections = catalog.collections.filter(item => !collections.has(item.id));
    unavailable.length = 0;
    for (const item of state.projects) unavailable.push({ kind: 'project', item, reason });
    for (const item of state.collections) unavailable.push({ kind: 'collection', item, reason });
  }
  validate(() => validateCatalog(catalog));
  const warnings = [];
  if (unavailable.length) warnings.push(`${unavailable.length === 1 ? 'One local import needs' : unavailable.length + ' local imports need'} attention. ${unavailable[0].reason}`);
  if (deferred.length) warnings.push(`${deferred.length === 1 ? 'One public listing is' : deferred.length + ' public listings are'} deferred to keep your local choices unchanged.`);
  return { catalog, unavailable, deferred, catalogWarning: warnings.join(' ') };
}

export function openLibrary({ mode, appDir, context, folder }) {
  const store = openStorage(appDir);
  const token = randomBytes(32).toString('hex');
  const registries = createSubscriptions();

  function display(state, strict = false) {
    const catalog = registries.primary(state).catalog(state.feed);
    if (!state.projects.length && !state.collections.length)
      return { catalog, unavailable: [], deferred: [] };
    return mergeCatalog(catalog, state, strict);
  }
  const combined = state => display(state).catalog;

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
  let checking, transientFailure;
  const failure = message => ({ checkedAt: new Date().toISOString(), error: message.slice(0, 500) });
  function feedInfo(state) {
    const info = registries.primary(state).describe(state.feed);
    const issue = transientFailure ?? state.mergeFailure;
    if (!issue) return info;
    return { ...info, status: 'offline', checkedAt: issue.checkedAt,
      error: issue.error + ' The previous catalog is still in use.' };
  }
  function refreshed(current, next) {
    const candidate = { ...current, feed: next };
    const published = registries.primary(current).catalog(next);
    const retain = group => {
      const lookup = new Map(published[group].map(item => [item.id, item]));
      return current[group].filter(item => !sameHistory(item, lookup.get(item.id), group));
    };
    candidate.projects = retain('projects');
    candidate.collections = retain('collections');
    // Keep local dependents local while any matching public dependency is
    // deferred. This prevents a public promotion from losing a valid pin.
    const local = new Set(candidate.projects.map(p => p.id));
    for (const p of current.projects) {
      if (!local.has(p.id) && p.releases.some(row => Object.keys(row.manifest.requires).some(id => local.has(id)))) {
        candidate.projects.push(p);
        local.add(p.id);
      }
    }
    for (const c of current.collections) {
      if (!candidate.collections.includes(c) && c.revisions.some(row =>
        [...row.required, ...row.optional].some(pin => local.has(pin.project)))) candidate.collections.push(c);
    }
    delete candidate.mergeFailure;
    return candidate;
  }

  // Hold one verified replacement in memory until the player approves exactly
  // this download and this library revision. A failed preview changes nothing.
  let pendingRepair;
  async function previewRepair(revision) {
    const before = read();
    requireState(before.revision === revision && registries.primary(before.state).describe(before.state.feed).repairable,
      'Refresh the library before repairing this catalog.');
    const next = await registries.primary(before.state).check(before.state.feed, true);
    requireState(!next.failure, 'The replacement catalog could not be verified. Check the publisher and try again.');
    const candidate = refreshed(before.state, next);
    const { catalog, catalogWarning } = display(candidate, true);
    const concerns = [];
    function inspect(profile, label) {
      if (!profile) return;
      const { issues, conflicts } = resolveProfile(catalog, profile);
      for (const issue of issues) concerns.push(label + ' · ' + issue);
      for (const { target } of conflicts) concerns.push(label + ' · Review the choice for ' + target + '.');
    }
    for (const profile of candidate.profiles) inspect(profile, profile.name);
    for (const [mode, launch] of Object.entries(candidate.launches)) {
      for (const slot of ['active', 'next', 'previous']) {
        const profile = launch[slot]?.profile;
        if (profile) inspect(profile, `Web ${mode === 'multi' ? 'Multi' : 'Solo'} · ${slot} · ${profile.name}`);
      }
    }
    const result = await view();
    requireState(result.revision === revision, 'Your library changed. Refresh before reviewing a replacement.');
    const id = randomBytes(16).toString('hex');
    pendingRepair = { revision, id, next };
    return { ...result, repair: { id, sequence: catalog.sequence, publishedAt: catalog.publishedAt,
      projects: catalog.projects.length, collections: catalog.collections.length, concerns, catalogWarning } };
  }

  async function repairFeed(revision, id) {
    const dir = await folder();
    const reviewed = pendingRepair;
    requireState(reviewed && reviewed.revision === revision && reviewed.id === id,
      'This repair preview has expired. Preview the replacement catalog again.');
    store.write(dir, (saved, current) => {
      requireState(current === revision && saved && registries.primary(saved).describe(saved.feed).repairable,
        'Your library changed. Refresh before reviewing a replacement.');
      const candidate = refreshed(saved, reviewed.next);
      display(candidate, true);
      return candidate;
    });
    pendingRepair = transientFailure = null;
    return view();
  }

  function check() {
    checking ??= (async () => {
      const { state } = read();
      const feed = registries.primary(state);
      const next = await feed.check(state.feed);
      if (next === state.feed) return;
      const dir = await folder();
      store.write(dir, saved => {
        const current = saved ?? initial();
        requireState(current.schema === 1, 'This library needs a newer Web Client.');
        if (registries.primary(current) !== feed || stable(current.feed) !== stable(state.feed)) return;
        if (next.failure) {
          current.feed = next;
          delete current.mergeFailure;
          return current;
        }
        const candidate = refreshed(current, next);
        try {
          display(candidate, true);
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          current.mergeFailure = failure(error.message);
          return current;
        }
        return candidate;
      });
      transientFailure = null;
    })().catch(error => {
      transientFailure = failure(error instanceof UserError ? error.message : 'The gateway could not save the catalog refresh.');
      throw error;
    }).finally(() => { checking = null; });
    return checking;
  }

  const updateInput = state => ({
    ...display(state), profiles: state.profiles, seen: state.seen, clientVersion: pkg.version,
  });

  function summary() {
    const { state } = read();
    const update = checkUpdates(updateInput(state));
    const count = update.mods.length + update.collections.length + Number(!!update.client);
    const info = feedInfo(state);
    // On the splash screen we only wait for the local cache. With an explicit
    // subscription, at most one background refresh is attempted every six hours.
    if (!registries.paused(state) && info.configured && (!info.checkedAt || Date.now() - Date.parse(info.checkedAt) > 21600000))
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
    const info = feedInfo(state);
    return {
      ...input, mode: 'local', token, revision, selected: state.selected,
      saved: state.saved, following: state.following, updates: checkUpdates(input),
      localIds: state.projects.map(item => item.id),
      localCollectionIds: state.collections.map(item => item.id),
      snapshotUses: Object.entries(state.launches).flatMap(([mode, launch]) =>
        ['active', 'next', 'previous'].flatMap(slot => {
          const profile = launch[slot]?.profile;
          if (!profile) return [];
          const keys = new Set([
            ...profile.collections.map(pin => 'collection/' + pin.id),
            ...profile.items.map(pin => 'project/' + pin.project),
            ...Object.values(profile.winners).map(id => 'project/' + id),
          ]);
          return [{ label: `Web ${mode === 'multi' ? 'Multi' : 'Solo'} · ${slot} · ${profile.name}`, keys: [...keys] }];
        })),
      localBytes: Buffer.byteLength(JSON.stringify([...state.projects, ...state.collections])) - 2,
      catalogBytes: Buffer.byteLength(JSON.stringify(input.catalog)),
      ...registries.view(state, info),
      communityURL: registries.primary(state).communityURL,
      feed: info, boot: activation.describe(state, ctx),
    };
  }

  async function act({ action, payload, revision }) {
    requireState(payload && typeof payload === 'object' && !Array.isArray(payload) &&
      Number.isSafeInteger(revision) && typeof action === 'string', 'Choose a JAFFM Outpost action.');
    if (action.startsWith('registry')) {
      const before = read();
      requireState(revision === before.revision, 'Your library changed. Refresh Registries and try again.');
      const apply = await registries.change(before.state, action, payload);
      if (apply) edit(revision, await folder(), false, apply);
      if (!apply || action === 'registryConnect') await check();
      return view();
    }
    if (action === 'previewRepair') return previewRepair(revision);
    if (action === 'repairFeed') return repairFeed(revision, payload.id);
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
        case 'importSetupGroups': {
          const groups = payload.collections;
          requireState(Array.isArray(groups) && groups.length > 0 && groups.length <= 32,
            'Choose an exported setup with up to 32 groups.');
          const local = new Set(state.collections.map(item => item.id));
          requireState(!groups.some(item => local.has(item?.id)), 'That shared group is already in your library.');
          validate(() => validateCatalog({ ...catalog, collections: [...catalog.collections, ...groups] }));
          state.collections.push(...groups);
          break;
        }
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
      if (['importProject', 'importCollection', 'importSetupGroups'].includes(action)) display(state, true);
    });
    return view();
  }

  function preview({ descriptor }) {
    return registries.preview(read().state, descriptor);
  }

  async function download(request, signal) {
    const { revision, state } = read();
    requireState(request.revision === revision, 'Refresh Registries before downloading a file.');
    return registries.download(state, request, signal);
  }

  return { hooks: activation.hooks, token, summary, view, act, preview, download };
}
