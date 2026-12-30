import { assertId, compareVersions, stable } from '../model.mjs';

// The catalog host has no profile store. Keep only listing keys and last
// acknowledged release markers on this origin. Never send them to the host.
const storageKey = 'jaffm-outpost.browser-library.v1';
const kinds = { project: 'projects', collection: 'collections', feature: 'features', preview: 'previews' };
const unavailable = 'Unavailable';

function validKey(key) {
  if (typeof key !== 'string') return false;
  const [kind, id, ...rest] = key.split('/');
  if (!Object.hasOwn(kinds, kind) || rest.length) return false;
  try { return assertId(id) === id; } catch { return false; }
}

// Previews and source projects have no version numbers. Compare the catalog
// descriptions without keeping a copy of unpublished text or art in storage.
async function details(item, gallery) {
  try {
    const bytes = new TextEncoder().encode(stable([item, gallery ?? null]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    // A restricted browser can still track the preview size and subject count.
    return [item.approximateGB, gallery?.subjects.length].join('-');
  }
}

async function release(kind, item, gallery, player) {
  if (kind === 'project') {
    const latest = item.releases.reduce((a, b) =>
      compareVersions(a.manifest.version, b.manifest.version) > 0 ? a : b);
    return { label: 'v' + latest.manifest.version, notes: latest.notes, manifest: latest.manifest };
  }
  if (kind === 'collection') {
    const latest = item.revisions.reduce((a, b) => a.revision > b.revision ? a : b);
    return { label: 'Revision ' + latest.revision, notes: latest.notes };
  }
  if (kind === 'feature' && item.id === player?.id) {
    // The operator can publish a new player archive independently of the launcher.
    const launcher = item.delivery ? 'Launcher v' + item.delivery.version : 'Source project';
    const hosted = player.galaxy + ' player files v' + player.version;
    const label = hosted + ' · ' + launcher;
    return { label, marker: label + '/' + player.descriptorSha256,
      notes: hosted + ' · ' + player.credit + '. ' + item.requirement };
  }
  if (item.delivery) return { label: 'Client files v' + item.delivery.version, notes: item.requirement };
  const label = kind === 'preview' ? 'Preview' : 'Source project';
  return { label, marker: label + '/' + await details(item, gallery), notes: item.description };
}

function library(raw) {
  const data = raw === null ? { saved: [], following: [], seen: [] } : JSON.parse(raw);
  const keys = values => Array.isArray(values) && values.every(validKey);
  if (!keys(data.saved) || !keys(data.seen) || !Array.isArray(data.following) ||
      !data.following.every(pair => Array.isArray(pair) && pair.length === 2 &&
        validKey(pair[0]) && typeof pair[1] === 'string' && pair[1].length <= 320)) {
    throw new Error('Unreadable browser library.');
  }
  const snapshot = data.snapshot;
  return { saved: new Set(data.saved), following: new Map(data.following), seen: new Set(data.seen),
    snapshot: Number.isSafeInteger(snapshot?.sequence) && Number.isFinite(snapshot.loaded)
      && typeof snapshot.hosted === 'string' ? snapshot : null };
}

export async function createBrowserShelf(state, onSync) {
  const snapshot = { sequence: state.catalog.sequence, loaded: performance.timeOrigin,
    hosted: state.player?.descriptorSha256 ?? '' };
  const listings = new Map();
  for (const [kind, field] of Object.entries(kinds)) {
    const entries = await Promise.all((state.catalog[field] ?? []).map(async item => {
      const gallery = kind === 'preview' ? state.localPreviews?.find(row => row.id === item.id) : null;
      const current = await release(kind, item, gallery, state.player);
      const key = kind + '/' + item.id;
      return { key, kind, item, marker: current.label, ...current };
    }));
    for (const entry of entries) listings.set(entry.key, entry);
  }
  let store = library(null), temporary = false;
  const fresh = new Set(), changes = new Map(), successors = new Map();
  const marker = key => listings.get(key)?.marker ?? unavailable;
  // A newer tab can acknowledge a different operator pack at the same catalog
  // sequence. Compare tab ages only when those packs actually differ.
  function stale() {
    const other = store.snapshot;
    return !!other && (other.sequence > snapshot.sequence || (other.sequence === snapshot.sequence &&
      other.hosted !== snapshot.hosted && other.loaded > snapshot.loaded));
  }
  function sync() {
    state.saved = [...store.saved].reverse();
    state.following = [...store.following.keys()].reverse();
    fresh.clear();
    changes.clear();
    successors.clear();
    if (stale()) return;
    for (const key of listings.keys()) if (!store.seen.has(key)) fresh.add(key);
    for (const [key, before] of store.following) {
      const next = marker(key);
      if (next === unavailable && key.startsWith('preview/')) {
        const id = key.slice('preview/'.length);
        const matches = [...listings.values()].filter(row => row.kind !== 'preview' && row.item.id === id);
        if (matches.length === 1) successors.set(key, matches[0]);
      }
      if (next === before) continue;
      const label = before.split('/')[0];
      const current = next.split('/')[0];
      changes.set(key, next === unavailable ? 'No longer listed' : before === unavailable
        ? 'Back in the catalog' : current === label ? current + ' updated' : label + ' → ' + current);
    }
  }
  function read() {
    if (temporary) return;
    try { store = library(localStorage.getItem(storageKey)); }
    catch { temporary = true; }
  }
  function write(change, tracking = true) {
    // Merge with the latest choices if another tab changed the library.
    read();
    if (stale() && tracking) {
      sync();
      onSync();
      throw new Error('A newer catalog is open in another tab. Reload this tab before changing follows or marking releases read.');
    }
    change(store);
    if (!stale() && (!store.snapshot || store.snapshot.sequence !== snapshot.sequence ||
        store.snapshot.loaded < snapshot.loaded)) store.snapshot = snapshot;
    if (!temporary) {
      const { saved, following, seen } = store;
      try {
        localStorage.setItem(storageKey, JSON.stringify({
          saved: [...saved], following: [...following], seen: [...seen], snapshot: store.snapshot
        }));
      } catch { temporary = true; }
    }
    sync();
  }
  read();
  sync();
  window.addEventListener('storage', event => {
    if (temporary || (event.key !== null && event.key !== storageKey)) return;
    read();
    sync();
    onSync();
  });
  return {
    listings, fresh, changes, successors,
    get temporary() { return temporary; },
    get stale() { return stale(); },
    set(key, follow, on) {
      if (!validKey(key) || (on && !listings.has(key))) throw new Error('This listing is unavailable.');
      write(({ saved, following }) => {
        if (!on) (follow ? following : saved).delete(key);
        else if (!follow) saved.add(key);
        else if (!following.has(key)) following.set(key, marker(key));
      }, follow);
    },
    transfer(key) {
      write(({ following }) => {
        const successor = successors.get(key);
        if (!successor || !following.has(key)) throw new Error('Reload to check the current listing.');
        following.delete(key);
        if (!following.has(successor.key)) following.set(successor.key, successor.marker);
      });
    },
    acknowledge(key) {
      write(({ following }) => {
        if (following.has(key)) following.set(key, marker(key));
      });
    },
    // An older tab may not include new releases already seen in another tab.
    markSeen() { write(({ seen }) => { for (const key of listings.keys()) seen.add(key); }); }
  };
}

export function browserNotice(ctx) {
  if (ctx.shelf?.stale) return `<p class="callout attn full wrap" role="status">
    Another tab has a newer catalog. <button class="smallbtn" data-refresh-shelf>Reload this tab</button></p>`;
  return ctx.shelf?.temporary
    ? '<p class="callout attn full wrap" role="status">Browser storage is unavailable. Changes last until this tab reloads.</p>'
    : '';
}

export function successorOffer(ctx, key) {
  const row = ctx.shelf?.successors.get(key);
  if (!row) return '';
  return `<div class="stack"><p>Possible release with the same ID ·
    <a href="#${ctx.esc(row.key)}">${ctx.esc(row.item.title)}</a></p>
    <button type="button" class="smallbtn" data-transfer="${ctx.esc(key)}">Transfer follow</button></div>`;
}

// Sync all copies of a button without rebuilding a 3D view or editor.
export function refreshShelfButtons({ root, state, shelf, icon }) {
  for (const button of root.querySelectorAll('button[data-follow],button[data-bookmark]')) {
    const follow = button.hasAttribute('data-follow');
    const key = button.dataset.follow || button.dataset.bookmark;
    const pressed = state[follow ? 'following' : 'saved'].includes(key);
    if (button.getAttribute('aria-pressed') === String(pressed)) continue;
    const label = follow ? pressed ? 'Unfollow' : 'Follow' : pressed ? 'Remove from saved' : 'Save';
    const [kind, id] = key.split('/');
    const title = shelf?.listings.get(key)?.item.title ??
      state.catalog[kinds[kind]]?.find(item => item.id === id)?.title ?? key;
    button.title = label + ' · ' + title;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(pressed));
    if (follow) {
      button.classList.toggle('following', pressed);
      button.classList.toggle('soft', !pressed);
    }
    const text = follow ? pressed ? 'Following' : 'Follow' : pressed ? 'Saved' : 'Save';
    button.innerHTML = icon(follow ? pressed ? 'check' : 'plus' : 'save') +
      (button.classList.contains('tool') ? '' : button.hasAttribute('data-remove') ? label : text);
  }
}
