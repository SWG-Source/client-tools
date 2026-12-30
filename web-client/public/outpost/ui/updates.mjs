import { resolveProfile } from '../resolve.mjs';
import { selectedMembers, sharedUpdates, updatedProfile } from '../updates.mjs';
import { browserNotice } from './browser-shelf.mjs';
import { followedUpdates } from './library.mjs';
import { bindShipPosters } from './ship.mjs';
import {
  bindPaintingThumbnails, isPainting, paintingLabel, paintingThumbnail, targetLabel
} from './catalog.mjs';

const manifestAt = (project, version) => project?.releases.find(row => row.manifest.version === version)?.manifest;

function feedStatus({ state: { feed, mode, catalog }, esc }) {
  if (mode === 'catalog') {
    return `<div class="small wrap">Catalog ${catalog.sequence} · Published <time datetime="${esc(catalog.publishedAt)}">${esc(new Date(catalog.publishedAt).toLocaleString())}</time></div>`;
  }
  const when = feed.checkedAt
    ? ` · Last check <time datetime="${esc(feed.checkedAt)}">${esc(new Date(feed.checkedAt).toLocaleString())}</time>`
    : '';
  if (feed.status === 'offline') {
    return `<div class="callout attn full wrap" role="status">Couldn’t refresh the catalog.
      ${feed.error ? esc(feed.error) : ''}${when}</div>`;
  }
  const label = !feed.configured || feed.status === 'bundled'
    ? 'Bundled catalog · No remote feed configured'
    : feed.status === 'unchecked' ? 'Remote catalog has not been checked yet' : 'Remote catalog';
  return `<div class="small wrap">${label}${when}</div>`;
}

function sourceNotice({ state, esc, icon }) {
  const { clientVersion, catalog, updates } = state;
  const { version, notes, source } = catalog.client;
  const url = source ? new URL(source) : null;
  const baseline = state.mode === 'local' ? 'Gateway version' : 'Catalog baseline';
  return `<section class="box wrap ${updates.client ? 'gold' : ''}">
    <div class="eyebrow">${icon('monitor')} Web Client source</div>
    <h2>${updates.client ? 'New source release' : 'Source release'}</h2>
    <div class="column">
      <strong class="mono">${esc(version)}</strong>
      <small>${clientVersion ? `${baseline} · ${esc(clientVersion)}` : 'No local version to compare'}</small>
    </div>
    <p>${esc(notes)}</p>
    <p>Build the Web Client locally to change versions. JAFFM Outpost leaves your build in place.</p>
    ${url?.protocol === 'https:' ? `<a class="btn" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">View source on ${esc(url.hostname)} ${icon('arrow')}</a>`
      : '<small>This catalog has no source link.</small>'}
  </section>`;
}

function changesFor(state, profile, projects) {
  const { updates, catalog } = state;
  const changes = [];
  for (const change of updates.collections) {
    if (change.profileId !== profile.id) continue;
    const entry = catalog.collections.find(item => item.id === change.id);
    const selection = profile.collections.find(item => item.id === change.id);
    const previous = entry?.revisions.find(item => item.revision === change.from);
    const next = entry?.revisions.find(item => item.revision === change.to);
    const shared = selection && next ? sharedUpdates(projects, profile, selection, previous, next) : [];
    changes.push({ ...change, kind: 'collection', entry, selection, previous, next, shared });
  }
  for (const change of updates.mods) {
    if (change.profileId !== profile.id) continue;
    const entry = projects.get(change.id);
    const next = entry?.releases.find(item => item.manifest.version === change.to);
    changes.push({ ...change, kind: 'mod', entry, next, shared: [] });
  }
  return changes;
}

function membership(ctx, projects, { previous, next, selection, shared }) {
  const { esc } = ctx;
  const title = id => projects.get(id)?.title ?? id;
  const before = selectedMembers(previous, selection.choices);
  const after = selectedMembers(next, selection.choices);
  const details = [];
  const pictures = [];
  for (const { project, version } of after) {
    const old = before.find(ref => ref.project === project);
    if (old?.version === version) continue;
    if (isPainting(manifestAt(projects.get(project), version))) {
      pictures.push(`<a href="#project/${esc(project)}/${esc(version)}">${esc(title(project))} v${esc(version)}</a>`);
    }
    details.push(old ? `${title(project)} ${old.version} → ${version}`
      : `${previous ? 'Adds' : 'Includes'} ${title(project)} ${version}`);
  }
  for (const { project } of previous?.required ?? []) {
    if (!after.some(ref => ref.project === project)) {
      const optional = next.optional.some(ref => ref.project === project);
      details.push(`${title(project)} ${optional ? 'is now optional and off' : 'leaves this collection'}`);
    }
  }
  const kept = selection.choices.filter(id => after.some(ref => ref.project === id));
  if (kept.length) details.push(`Keeps ${kept.map(title).join(', ')}`);
  const dropped = selection.choices.filter(id => !kept.includes(id));
  return `${details.length ? `<ul>${details.map(text => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}
    ${pictures.length ? `<p>Review the artwork for ${paintingLabel} · ${pictures.join(', ')}. One picture appears in every matching frame.</p>` : ''}
    ${dropped.length ? `<p class="warm">This revision drops your selection of ${esc(dropped.map(title).join(', '))}.</p>` : ''}
    ${shared.length ? `<p class="warm">Matching personal pins · ${esc(shared.map(item =>
      `${title(item.id)} ${item.from} → ${item.to}`).join(', '))}. Include these changes to keep the versions together.</p>` : ''}`;
}

const changeKey = change => [change.kind, change.id, change.from, change.to].join('/');

function updateRow(ctx, projects, change) {
  const { esc, art } = ctx;
  const { entry, next, kind, from, to, shared } = change;
  const collection = kind === 'collection';
  if (!entry || !next || (collection && !change.selection)) {
    return `<div class="callout attn wrap">${esc(change.id)} · ${esc(to)} is unavailable. Check the catalog again.</div>`;
  }
  const key = esc(changeKey(change));
  const path = `${collection ? 'collection' : 'project'}/${entry.id}/${to}`;
  const painting = isPainting(next.manifest);
  const previous = painting && manifestAt(entry, from);
  return `<article class="rowEntry">
    ${painting ? paintingThumbnail(ctx, next.manifest) : `<img src="${esc(art(entry.art))}" alt="">`}
    <div class="info flex wrap">
      <div class="row">
        <h3><a class="featureTitle" href="#${esc(path)}">${esc(entry.title)}</a></h3>
        <span class="badge blue">${collection ? 'Revision' : painting ? 'Painting' : 'Mod'} ${esc(from)} → ${esc(to)}</span>
      </div>
      ${painting ? `<small>${paintingLabel} · By ${esc(entry.by)} · ${ctx.state.localIds.includes(entry.id) ? 'Local project' : 'Catalog project'}</small>
        <p>${previous ? `<a href="#project/${esc(entry.id)}/${esc(from)}">View v${esc(from)}</a> · ` : ''}
          <a href="#${esc(path)}">Preview v${esc(to)}</a></p>` : ''}
      <p>${esc(change.notes)}</p>
      ${collection ? membership(ctx, projects, change) : ''}
      <div class="actions">
        ${shared.length ? `<button class="smallbtn primary" data-update-review="${key}" data-with-pins>Review with personal pins</button>` : ''}
        <button class="smallbtn${shared.length ? '' : ' primary'}" data-update-review="${key}">
          ${shared.length ? 'Review collection only' : 'Review update'}
        </button>
      </div>
    </div>
  </article>`;
}

function profileSection(ctx, projects, profile) {
  const { state, esc } = ctx;
  const changes = changesFor(state, profile, projects);
  const { issues, conflicts } = resolveProfile(state.catalog, profile);
  if (!changes.length && !issues.length && !conflicts.length) return '';
  const problems = [...issues, ...conflicts.map(({ target, options }) =>
    `Choose a ${targetLabel(target)} from ${options.map(id => projects.get(id)?.title ?? id).join(', ')}.`)];
  return `<section class="box wrap" data-update-profile="${esc(profile.id)}">
    <div class="pair full">
      <div class="column"><span class="eyebrow">Profile</span><h2>${esc(profile.name)}</h2></div>
      ${changes.length > 1 ? '<button class="smallbtn" data-update-review="all">Review all together</button>' : ''}
    </div>
    ${problems.length ? `<div class="callout attn full">
      <strong>Check this profile</strong>
      <ul>${problems.map(text => `<li>${esc(text)}</li>`).join('')}</ul>
      <button class="smallbtn" data-update-review="profile">Review current profile</button>
    </div>` : ''}
    ${changes.length ? `<div class="list">${changes.map(change => updateRow(ctx, projects, change)).join('')}</div>` : ''}
  </section>`;
}

function profileUpdates(ctx) {
  const { state, link, icon } = ctx;
  const projects = new Map(state.catalog.projects.map(item => [item.id, item]));
  const sections = state.mode === 'catalog' ? `${followedUpdates(ctx)}<section class="box">
    <div class="eyebrow">${icon('layers')} Profiles</div>
    <h2>Check profiles in your Web Client</h2>
    <p>Open JAFFM Outpost through your local gateway to compare the mods and collections you use.</p>
    ${link('guides/Getting-started', 'How to apply mods', 'smallbtn soft')}
  </section>` : state.profiles.map(profile => profileSection(ctx, projects, profile)).join('');
  const populated = state.profiles.some(profile => profile.items.length || profile.collections.length);
  return `<div class="split topGap">
    <div class="stack">
      ${sections || `<section class="box">
        <div class="eyebrow">${icon('layers')} Profiles</div>
        <h2>${populated ? 'No newer versions in this catalog' : 'Your profiles are empty'}</h2>
        <p>${populated ? 'JAFFM Outpost checks personal mods and collection revisions. Each collection keeps its own release choices.'
          : 'Add a mod or a collection to a profile to compare its version when the catalog changes.'}</p>
        ${link('discover', 'Browse mods')}
      </section>`}
      ${state.mode === 'local' ? link('library', 'Open my library', 'smallbtn soft') : ''}
    </div>
    <aside class="stack">${sourceNotice(ctx)}</aside>
  </div>`;
}

// Sort by the first release. A later patch must not move a project back into New.
function newListings({ state, card, link, shelf }) {
  const { catalog, updates } = state;
  const projects = new Set(updates.newMods);
  const collections = new Set(updates.newCollections);
  function listing(kind, item, unseen) {
    const history = item.releases ?? item.revisions;
    const date = history.reduce((first, release) =>
      release.publishedAt < first ? release.publishedAt : first, history[0].publishedAt);
    return { kind, item, date, unseen: unseen.has(item.id) };
  }
  const entries = [
    ...catalog.projects.map(item => listing('project', item, projects)),
    ...catalog.collections.map(item => listing('collection', item, collections))
  ].sort((a, b) => b.date.localeCompare(a.date));
  if (!entries.length && !shelf?.listings.size) return `<section class="box topGap"><h2>No listings in this catalog</h2>${link('studio', 'Open Studio')}</section>`;
  const grid = items => items.length ? `<div class="cards">${items.map(({ kind, item }) => card(kind, item)).join('')}</div>` : '';
  if (shelf) {
    // Galleries have no release date. Keep them out of chronological release
    // ordering while making new gallery listings as visible as new mods.
    const gallery = [...shelf.listings.values()].filter(row => row.kind === 'preview' || row.kind === 'feature');
    const fresh = row => shelf.fresh.has(row.kind + '/' + row.item.id);
    const group = (items, title) => items.length ? `<h2 class="headline">${title}</h2>${grid(items)}` : '';
    return `${shelf.fresh.size ? `<div class="headline">
        <h2>New to you · ${shelf.fresh.size}</h2>
        <button type="button" class="smallbtn" data-browser-seen>Mark all as seen</button>
      </div>` : '<p class="notice tight">You’ve seen all the listings in this catalog.</p>'}
      ${grid(entries.filter(fresh))}
      ${group(gallery.filter(fresh), 'New previews and galaxy projects')}
      ${group(entries.filter(row => !fresh(row)), shelf.fresh.size ? 'Previously seen' : 'Mods and collections')}
      ${group(gallery.filter(row => !fresh(row)), 'Previews and galaxy projects')}`;
  }
  const fresh = entries.filter(entry => entry.unseen);
  const earlier = entries.filter(entry => !entry.unseen);
  return `${fresh.length ? `<div class="headline">
      <h2>New to you · ${fresh.length}</h2>
      <button class="smallbtn" data-update-seen>Mark all as seen</button>
    </div>${grid(fresh)}` : '<p class="notice tight">You’ve seen all the mods and collections in this catalog.</p>'}
    ${earlier.length ? `<h2 class="headline">${fresh.length ? 'Previously seen' : 'Newest listings'}</h2>${grid(earlier)}` : ''}`;
}

export function renderUpdates(ctx) {
  const { state: { updates, mode }, link, icon } = ctx;
  const isNew = ctx.route === 'new';
  const hosted = mode === 'catalog';
  const count = updates.newMods.length + updates.newCollections.length;
  const description = isNew
    ? hosted ? 'Mods and collections appear by first release date. Previews and galaxy projects have their own section.'
      : 'Listings are ordered by their first release. Marking them as seen keeps them here for later.'
    : hosted ? 'Refresh to check the listings you follow and the latest Web Client source release.'
      : 'Compare versions across your profiles. Review a change before saving it. New optional mods stay off.';
  return `<header class="lead">
    <div class="pair full">
      <h1>${isNew ? hosted ? 'New in the catalog' : 'New mods and collections' : 'Updates'}</h1>
      <div class="actions">
        ${isNew ? link('updates', 'Updates') : link('new', hosted ? 'Newest listings' : `New listings · ${count}`)}
        <button type="button" class="btn primary" data-update-check>
          ${icon('refresh')} ${hosted ? 'Refresh catalog' : 'Check for updates'}
        </button>
      </div>
    </div>
    <p>${description}</p>
    ${feedStatus(ctx)}
    ${browserNotice(ctx)}
    <div class="callout error wrap" role="alert" data-update-error hidden></div>
  </header>
  ${isNew ? newListings(ctx) : profileUpdates(ctx)}`;
}

function reviewChanges(ctx, button) {
  const { state } = ctx;
  const id = button.closest('[data-update-profile]').dataset.updateProfile;
  const profile = state.profiles.find(item => item.id === id);
  if (!profile) throw new Error('This profile is no longer available.');
  if (button.dataset.updateReview === 'profile') return ctx.review(profile);
  const projects = new Map(state.catalog.projects.map(item => [item.id, item]));
  const changes = changesFor(state, profile, projects);
  const key = button.dataset.updateReview;
  const all = key === 'all';
  const selected = all ? changes : changes.filter(change => changeKey(change) === key);
  if (!selected.length) throw new Error('These updates changed. Check the catalog again.');
  let draft = profile;
  const pins = new Map();
  for (const change of selected) {
    draft = updatedProfile(state.catalog, draft, change);
    if (!all && !button.hasAttribute('data-with-pins')) continue;
    for (const pin of change.shared) {
      if (pins.has(pin.id) && pins.get(pin.id).to !== pin.to) {
        throw new Error(`The collections need different versions of ${pin.id}. Review them separately.`);
      }
      pins.set(pin.id, pin);
    }
  }
  for (const pin of pins.values()) {
    if (!selected.some(change => change.kind === 'mod' && change.id === pin.id)) {
      draft = updatedProfile(state.catalog, draft, pin);
    }
  }
  return ctx.review(draft);
}

export function bindUpdates(ctx) {
  const { root } = ctx;
  bindPaintingThumbnails(ctx);
  const check = root.querySelector('[data-update-check]');
  const checkOnOpen = ctx.route === 'updates/check' && location.hash !== '#updates';
  if (checkOnOpen) history.replaceState(history.state, '', '#updates');
  if (ctx.state.mode === 'catalog') {
    bindShipPosters(ctx);
    // The read-only host supplies its current catalog on every page load.
    check.addEventListener('click', () => window.location.reload());
    return;
  }
  const seen = root.querySelector('[data-update-seen]');
  const error = root.querySelector('[data-update-error]');
  function report(reason) {
    error.textContent = reason.message;
    error.hidden = false;
  }
  async function run(action, button) {
    if (button.disabled) return;
    const controls = root.querySelectorAll('[data-update-check], [data-update-seen], [data-update-review]');
    controls.forEach(control => { control.disabled = true; });
    const label = [...button.childNodes];
    button.textContent = action === 'check' ? 'Checking…' : 'Saving…';
    error.hidden = true;
    try {
      const { newMods, newCollections } = ctx.state.updates;
      if (action === 'check') await ctx.mutate('check');
      else await ctx.mutate('seen', { projects: newMods, collections: newCollections });
      if (!root.contains(button)) return;
      ctx.render();
      root.querySelector('[data-update-check]')?.focus({ preventScroll: true });
      if (action === 'seen') ctx.notify('Marked as seen. The listings are still here.');
      else if (ctx.state.feed.status !== 'offline') ctx.notify('Catalog checked.');
    } catch (reason) {
      button.replaceChildren(...label);
      controls.forEach(control => { control.disabled = false; });
      report(reason);
    }
  }
  check.addEventListener('click', () => run('check', check));
  seen?.addEventListener('click', () => run('seen', seen));
  root.querySelectorAll('[data-update-review]').forEach(button => {
    button.addEventListener('click', async () => {
      try { await reviewChanges(ctx, button); }
      catch (reason) { report(reason); }
    });
  });
  if (checkOnOpen) void run('check', check);
}
