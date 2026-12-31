// The primary publisher feeds the existing profile resolver. Additional
// publishers have isolated, signed catalogs. Only explicit imports can add
// their projects to a library, even if a publisher reuses a familiar ID.
import { compareVersions } from '../public/outpost/model.mjs';
import { readCatalog } from './host/sign.mjs';
import { createFeed } from './feed.mjs';
import { fetchDocument } from './registry-files.mjs';
import { defaultRegistry, managedRegistries, maxSubscriptions, publicIdentity, supplementalDescriptor } from './registry.mjs';
import { requireState, UserError } from './storage.mjs';

function reviewed(published) {
  if (!published.index) return [];
  const { projects, collections } = published.current;
  const records = new Map();
  for (const item of projects) {
    const latest = item.releases.map(entry => entry.manifest.version).sort(compareVersions).at(-1);
    records.set('project/' + item.id, { item, latest });
  }
  for (const item of collections) {
    const latest = String(Math.max(...item.revisions.map(entry => entry.revision)));
    records.set('collection/' + item.id, { item, latest });
  }
  return published.index.files.map(row => {
    const { item, latest } = records.get(row.kind + '/' + row.id);
    return { ...row, title: item.title, by: item.by, current: row.version === latest,
      ...(row.version === latest && { description: item.description }),
      sourceURL: 'https://github.com/' + row.repository + '/blob/' + row.revision + '/' + row.path };
  });
}

function describe(source, feedInfo) {
  const { feed, saved, enabled, primary, managed, paused } = source;
  const info = feedInfo ?? feed.describe(saved);
  const published = feed.publication(saved);
  return { ...publicIdentity(source), primary, managed, enabled, paused,
    status: info.status, repairable: !!info.repairable, checkedAt: info.checkedAt, error: info.error ?? null, fileError: published.fileError,
    sequence: published.current?.sequence ?? null, verifiedAt: saved?.verifiedAt ?? null,
    counts: published.current && { projects: published.current.projects.length,
      collections: published.current.collections.length, features: published.current.features.length },
    communityURL: feed.communityURL, files: reviewed(published) };
}

function parseDescriptor(data) {
  try { return supplementalDescriptor(data); }
  catch (error) { throw new UserError('Check the connection file. ' + error.message); }
}

export function createSubscriptions() {
  const bundled = readCatalog();
  const system = createFeed(undefined, bundled);
  const home = system.managed
    ? { id: 'configured', name: 'Configured catalog', origin: system.origin, keyId: system.keyId, managed: true }
    : defaultRegistry();
  const connected = system.managed ? system : createFeed(home, bundled);
  let configured = [], settingsError;
  try {
    configured = managedRegistries();
    if (configured.some(row => row.keyId === home.keyId)) throw new Error();
  } catch {
    configured = [];
    settingsError = 'Check the additional registry settings and restart the gateway. Each publisher needs a distinct ID and key.';
  }
  const enabled = state => system.managed || state.registryEnabled === true;
  const primary = state => enabled(state) ? connected : system;
  const paused = state => !system.managed && state.registryPaused === true;

  const bySnapshot = new WeakMap();
  function sources(state) {
    if (!bySnapshot.has(state)) bySnapshot.set(state, resolveSources(state));
    return bySnapshot.get(state);
  }

  function resolveSources(state) {
    const rows = [{ ...home, primary: true, feed: primary(state), saved: state.feed, enabled: enabled(state), paused: paused(state) }];
    const subscriptions = state.subscriptions ?? [];
    const active = new Set();
    const extra = (entry, sub) => {
      if (sub) active.add(sub);
      rows.push({ ...entry, saved: sub?.feed, primary: false, enabled: true, paused: false, feed: createFeed(entry, bundled) });
    };
    // Pin local choices before resolving optional administrator entries. An
    // operator changing a key must never re-use another publisher's cache.
    let warning = settingsError;
    for (const sub of subscriptions) {
      if (!sub.descriptor) continue;
      try {
        const entry = supplementalDescriptor(sub.descriptor);
        if (entry.id !== sub.id || entry.keyId !== sub.keyId ||
            rows.some(row => row.keyId === entry.keyId || row.id === entry.id)) throw new Error();
        extra(entry, sub);
      } catch {
        warning = 'An additional registry could not be verified. Restore its original connection settings.';
      }
    }
    for (const entry of configured) {
      if (rows.some(row => row.keyId === entry.keyId || row.id === entry.id)) {
        warning = 'A configured registry conflicts with a saved publisher. Use distinct keys and publisher IDs.';
        continue;
      }
      const cache = subscriptions.find(sub => !sub.descriptor && sub.id === entry.id && sub.keyId === entry.keyId);
      extra(entry, cache);
    }
    // Retain retired publisher data until the player clears it. A missing
    // settings file must never silently reset the accepted release history.
    const unused = new Set();
    subscriptions.forEach((sub, i) => {
      if (!active.has(sub) && (sub.descriptor || !settingsError)) unused.add(i);
    });
    return { rows, warning, unused };
  }

  function view(state, info) {
    const { rows, warning, unused } = sources(state);
    return { registries: rows.map(row => describe(row, row.primary ? info : null)), registryWarning: warning,
      inactiveRegistries: unused.size };
  }

  function proposed(state, descriptor) {
    const source = parseDescriptor(descriptor);
    const { rows } = sources(state);
    requireState(rows.length <= maxSubscriptions, 'Remove an additional registry before adding another.');
    requireState(!rows.some(row => row.id === source.id || row.keyId === source.keyId ||
      row.name.toLowerCase() === source.name.toLowerCase()), 'This publisher ID, name or public key is already in use.');
    return source;
  }

  function preview(state, descriptor) {
    return publicIdentity(proposed(state, descriptor));
  }

  function select(state, id) {
    const row = sources(state).rows.find(entry => entry.id === id);
    requireState(row, 'Refresh Registries to choose a current publisher.');
    return row;
  }

  // Do network work outside SQLite, then let the library check the exact
  // revision before saving. A second tab cannot overwrite a newer choice.
  async function change(state, action, payload) {
    if (action === 'registryClearInactive') {
      const { unused } = sources(state);
      requireState(unused.size, 'There are no unused publisher copies to clear.');
      return current => { current.subscriptions = current.subscriptions.filter((_, i) => !unused.has(i)); };
    }
    if (action === 'registryAdd') {
      const entry = proposed(state, payload.descriptor);
      requireState(entry.keyId === payload.fingerprint, 'Confirm the publisher fingerprint before adding it.');
      const matches = sub => sub.id === entry.id && sub.keyId === entry.keyId;
      const prior = state.subscriptions?.find(matches);
      const feed = await createFeed(entry, bundled).check(prior?.feed ?? null);
      return current => {
        const list = (current.subscriptions ?? []).filter(sub => !matches(sub));
        list.push({ id: entry.id, keyId: entry.keyId, descriptor: payload.descriptor, feed });
        current.subscriptions = list;
      };
    }
    const row = select(state, payload.id);
    if (row.primary) {
      if (action === 'registryCheck' && row.enabled) return null;
      requireState(!row.managed, 'This publisher is managed by the gateway operator.');
      if (action === 'registryConnect') {
        requireState(!row.saved?.keyId || row.saved.keyId === home.keyId,
          'Restore the previous catalog settings or choose a separate library before connecting.');
        return current => { current.registryEnabled = true; current.registryPaused = false; };
      }
      if (action === 'registryPause' && row.enabled) return current => { current.registryPaused = true; };
      throw new UserError('Connect to the primary publisher before checking for updates.');
    }
    if (action === 'registryRemove' && !row.managed) {
      return current => {
        current.subscriptions = current.subscriptions.filter(sub => !(sub.descriptor && sub.id === row.id));
      };
    }
    const repair = action === 'registryRepair';
    requireState(action === 'registryCheck' || (repair && row.feed.describe(row.saved).repairable),
      'Choose a supported action for this publisher.');
    const feed = await row.feed.check(row.saved, repair);
    if (repair) requireState(feed && !feed.failure && row.feed.publication(feed).current,
      'The replacement catalog could not be verified. Check the publisher and try again.');
    return current => {
      const list = current.subscriptions ??= [];
      const existing = list.find(sub => !!sub.descriptor === !row.managed && sub.id === row.id && sub.keyId === row.keyId);
      if (existing) existing.feed = feed;
      else {
        requireState(row.managed, 'Refresh this registry before checking for updates.');
        list.push({ id: row.id, keyId: row.keyId, feed });
      }
    };
  }

  let transfers = 0;
  async function download(state, request, signal) {
    requireState(transfers < 3, 'Three files are downloading. Try again after a transfer finishes.');
    const row = select(state, request.id);
    const { current, index } = row.feed.publication(row.saved);
    const item = index?.files.find(file => file.kind === request.kind && file.id === request.project &&
      file.version === request.version && file.sha256 === request.sha256);
    requireState(row.enabled && item, 'Check the registry again and choose a reviewed file.');
    transfers++;
    try {
      const bytes = await fetchDocument(item, current, { signal });
      return { bytes, filename: item.id + '-' + item.version + '.' + item.kind + '.json' };
    } catch (error) {
      throw new UserError('Could not verify the download. ' + error.message);
    } finally { transfers--; }
  }

  return { primary, paused, view, preview, change, download };
}
