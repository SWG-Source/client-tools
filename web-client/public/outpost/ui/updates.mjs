import { resolveProfile } from '../resolve.mjs';
import { adapterFor, describeSetting } from '../adapters/index.mjs';
import { emptySelection, selectedMembers, sharedUpdates, updatedProfile } from '../updates.mjs';
import { browserNotice } from './browser-shelf.mjs';
import { followedUpdates, reconcileUpdates } from './library.mjs';
import { bindShipPosters } from './ship.mjs';
import {
  bindPaintingThumbnails, isPainting, paintingLabel, paintingThumbnail, targetChoice
} from './catalog.mjs';

const manifestAt = (project, version) => project?.releases.find(row => row.manifest.version === version)?.manifest;

function feedStatus({ state: { feed, mode, catalog, repair, registries }, esc }) {
  if (mode === 'catalog') {
    return `<div class="small wrap">Catalog ${catalog.sequence} · Published <time datetime="${esc(catalog.publishedAt)}">${esc(new Date(catalog.publishedAt).toLocaleString())}</time></div>`;
  }
  const when = feed.checkedAt
    ? ` · Last check <time datetime="${esc(feed.checkedAt)}">${esc(new Date(feed.checkedAt).toLocaleString())}</time>`
    : '';
  const publisher = registries?.[0];
  const name = publisher ? esc(publisher.name) : 'the remote catalog';
  if (feed.status === 'offline' || publisher?.status === 'offline' || publisher?.error) {
    return `<div class="callout attn full wrap" role="status">Couldn’t refresh ${name}.
      ${esc(feed.error || publisher?.error)}${when}
      ${feed.repairable ? `<p>Preview a verified replacement from the configured publisher. The damaged catalog’s history cannot be compared. Review earlier pins before applying a profile again.</p>
        ${repair ? `<section class="stack">
          <h3 tabindex="-1" data-repair-summary>Verified catalog ${repair.sequence} · ${esc(new Date(repair.publishedAt).toLocaleString())}</h3>
          <p>After merging local imports · ${repair.projects} projects · ${repair.collections} collections</p>
          ${repair.catalogWarning ? `<p>${esc(repair.catalogWarning)}</p>` : ''}
          ${repair.concerns.length ? `<details open><summary>Profiles and launches needing review</summary>
            <ul>${repair.concerns.map(row => `<li>${esc(row)}</li>`).join('')}</ul></details>` :
            '<p>All saved profiles and launch snapshots resolve against these releases.</p>'}
          <div class="actions">
            <button class="smallbtn primary" data-repair-feed>Use this verified catalog</button>
            <button class="smallbtn" data-cancel-repair>Cancel repair</button>
          </div>
        </section>` : '<button class="smallbtn" data-preview-repair>Preview catalog repair</button>'}` : ''}
      <a href="#library/imports">Review local imports</a></div>`;
  }
  const label = !feed.configured ? 'Bundled catalog' :
    (publisher ? name : 'Remote catalog') + (feed.status === 'unchecked' || feed.status === 'bundled' ? ' · Awaiting first check' : '');
  return `<div class="small wrap">${label}${publisher?.paused ? ' · Automatic checks paused' : ''}${when}
    ${publisher?.fileError ? '<a href="#registries">Check file availability</a>' : ''}</div>`;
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
  const mandatory = new Set(next.required.map(ref => ref.project));
  for (const { project, version } of after) {
    const old = before.find(ref => ref.project === project);
    if (selection.choices.includes(project) && mandatory.has(project))
      details.push(`${title(project)} is now required. It can no longer be switched off separately.`);
    if (old?.version === version) continue;
    const manifest = manifestAt(projects.get(project), version);
    if (adapterFor(manifest?.capability)) details.push(`${title(project)} · ${describeSetting(manifest)}`);
    if (isPainting(manifest)) {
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
  const kept = selection.choices.filter(id => !mandatory.has(id) && after.some(ref => ref.project === id));
  if (kept.length) details.push(`Keeps as extras · ${kept.map(title).join(', ')}`);
  const dropped = selection.choices.filter(id => !mandatory.has(id) && !kept.includes(id));
  return `${details.length ? `<ul>${details.map(text => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}
    ${pictures.length ? `<p>Review the artwork for ${paintingLabel} · ${pictures.join(', ')}. One picture appears in every matching frame.</p>` : ''}
    ${dropped.length ? `<p class="warm">This revision drops your selection of ${esc(dropped.map(title).join(', '))}.</p>` : ''}
    ${emptySelection(next, selection.choices) ? '<p class="warm">No mods will be selected in this collection. Pick an extra, remove the collection or confirm you want to keep it inactive in review.</p>' : ''}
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
  const preset = adapterFor(next.manifest?.capability);
  const previous = (painting || preset) && manifestAt(entry, from);
  return `<article class="rowEntry">
    ${painting ? paintingThumbnail(ctx, next.manifest) : `<img src="${esc(art(entry.art))}" alt="">`}
    <div class="info flex wrap">
      <div class="row">
        <h3><a class="featureTitle" href="#${esc(path)}">${esc(entry.title)}</a></h3>
        <span class="badge gold">${collection ? 'Revision' : painting ? 'Painting' : 'Mod'} ${esc(from)} → ${esc(to)}</span>
      </div>
      ${painting ? `<small>${paintingLabel} · By ${esc(entry.by)} · ${ctx.state.localIds.includes(entry.id) ? 'Local project' : 'Catalog project'}</small>
        <p>${previous ? `<a href="#project/${esc(entry.id)}/${esc(from)}">View v${esc(from)}</a> · ` : ''}
          <a href="#${esc(path)}">Preview v${esc(to)}</a></p>` : ''}
      <p>${esc(change.notes)}</p>
      ${preset ? `<p>${esc(previous ? describeSetting(previous) + ' → ' : '')}${esc(describeSetting(next.manifest))}</p>` : ''}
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

// A newer personal release and a collection's exact target can both appear
// in the same batch. Defer incompatible updates before constructing a draft.
function pinPlans(changes) {
  const plans = new Map();
  for (const change of changes) {
    const needs = change.kind === 'mod' ? [change] : change.shared;
    for (const { id, to } of needs) {
      if (!plans.has(id)) plans.set(id, new Map());
      const targets = plans.get(id);
      if (!targets.has(to)) targets.set(to, []);
      targets.get(to).push(change.kind === 'mod' ? 'personal update' : change.entry?.title ?? change.id);
    }
  }
  return [...plans].filter(([, targets]) => targets.size > 1);
}

function batchChoice({ esc }, changes, projects) {
  const plans = pinPlans(changes);
  if (!plans.length) return '';
  return `<section class="callout attn full stack">
    <strong>Choose versions for Review all together</strong>
    <small>You’ll confirm any removals before review. When you save, this profile stops checking for updates to removed pins and collections.</small>
    ${plans.map(([id, targets]) => `<label class="field">${esc(projects.get(id)?.title ?? id)}
      <select class="selector" data-update-pin="${esc(id)}" required>
        <option value="">Choose a version</option>
        ${[...targets].map(([to, names]) => `<option value="${esc(to)}">v${esc(to)} · ${esc(names.join(', '))}</option>`).join('')}
      </select></label>`).join('')}
  </section>`;
}

function profileSection(ctx, projects, profile) {
  const { state, esc } = ctx;
  const changes = changesFor(state, profile, projects);
  const { issues, conflicts } = resolveProfile(state.catalog, profile);
  if (!changes.length && !issues.length && !conflicts.length) return '';
  const problems = [...issues, ...conflicts.map(({ target, options }) =>
    `Choose ${targetChoice(target)} from ${options.map(id => projects.get(id)?.title ?? id).join(', ')}.`)];
  return `<section class="box wrap" data-update-profile="${esc(profile.id)}">
    <div class="pair full">
      <div class="column"><span class="eyebrow">Profile</span><h2>${esc(profile.name)}</h2></div>
      ${changes.length > 1 ? '<button class="smallbtn" data-update-review="all">Review all together</button>' : ''}
    </div>
    ${batchChoice(ctx, changes, projects)}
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
  const registry = !hosted && ctx.state.registries?.[0];
  const connected = !registry || ctx.state.feed.configured;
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
        ${registry ? link('registries', 'Registries', connected ? 'btn soft' : 'btn primary') : ''}
        ${connected ? `<button type="button" class="btn primary" data-update-check>
          ${icon('refresh')} ${hosted ? 'Refresh catalog' : 'Check for updates'}
        </button>` : ''}
      </div>
    </div>
    <p>${description}</p>
    ${feedStatus(ctx)}
    ${ctx.state.catalogWarning ? `<p class="callout attn full">${ctx.esc(ctx.state.catalogWarning)} <a href="#library/imports">Review local imports</a></p>` : ''}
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
  const choices = new Map();
  if (all) {
    for (const field of button.closest('[data-update-profile]').querySelectorAll('[data-update-pin]')) {
      if (!field.reportValidity()) return;
      choices.set(field.dataset.updatePin, field.value);
    }
  }
  const compatible = pin => !choices.has(pin.id) || choices.get(pin.id) === pin.to;
  const selected = all ? changes.filter(change =>
    change.kind === 'mod' ? compatible(change) : change.shared.every(compatible))
    : changes.filter(change => changeKey(change) === key);
  if (all && choices.size && !selected.length) throw new Error('No updates match all these versions. Choose a different combination or review one update at a time.');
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
  if (all && choices.size) {
    const plan = reconcileUpdates(ctx, draft, choices);
    if (plan.changes.length && !window.confirm(
      'These versions require additional changes in the review draft. Your saved profile stays unchanged.\n\n' +
      plan.changes.join('\n') + '\n\nContinue to review?')) return;
    draft = plan.draft;
  }
  const previous = ctx.draft;
  const review = ctx.review(draft);
  if (choices.size && ctx.draft !== previous) {
    // Matching a version can remove the source of an update entirely.
    const deferred = changes.filter(({ kind, id, to }) => kind === 'mod'
      ? draft.items.some(pin => pin.project === id && pin.version !== to)
      : draft.collections.some(pin => pin.id === id && pin.revision !== to)).length;
    const removed = profile.items.length + profile.collections.length - draft.items.length - draft.collections.length;
    const summary = [];
    if (removed) summary.push(`Saving removes ${removed} ${removed === 1 ? 'selection' : 'selections'} from this profile.`);
    if (deferred) summary.push(`${deferred} ${deferred === 1 ? 'update remains' : 'updates remain'} available for later.`);
    if (summary.length) ctx.notify(summary.join(' '));
  }
  return review;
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
    const controls = root.querySelectorAll('[data-update-check], [data-update-seen], [data-update-review], [data-repair-feed], [data-preview-repair], [data-cancel-repair]');
    controls.forEach(control => { control.disabled = true; });
    const label = [...button.childNodes];
    button.textContent = action === 'check' || action === 'previewRepair' ? 'Checking…' : action === 'repairFeed' ? 'Repairing…' : 'Saving…';
    error.hidden = true;
    try {
      const { newMods, newCollections } = ctx.state.updates;
      if (action === 'repairFeed') await ctx.mutate(action, { id: ctx.state.repair.id });
      else if (action === 'check' || action === 'previewRepair') await ctx.mutate(action);
      else await ctx.mutate('seen', { projects: newMods, collections: newCollections });
      if (!root.contains(button)) return;
      ctx.render();
      if (action === 'previewRepair') root.querySelector('[data-repair-summary]')?.focus();
      else root.querySelector('[data-update-check], .lead a[href="#registries"].primary')?.focus({ preventScroll: true });
      if (action === 'seen') ctx.notify('Marked as seen. The listings are still here.');
      else if (action === 'check' || action === 'repairFeed') {
        const registry = ctx.state.registries?.[0];
        if (ctx.state.feed.status !== 'offline' && registry?.status !== 'offline' && !registry?.error)
          ctx.notify(registry?.fileError ? 'Catalog checked. Open Registries to review a file issue.' : 'Catalog checked.');
      }
    } catch (reason) {
      button.replaceChildren(...label);
      controls.forEach(control => { control.disabled = false; });
      report(reason);
    }
  }
  check?.addEventListener('click', () => run('check', check));
  const preview = root.querySelector('[data-preview-repair]');
  preview?.addEventListener('click', () => run('previewRepair', preview));
  root.querySelector('[data-cancel-repair]')?.addEventListener('click', () => {
    delete ctx.state.repair;
    ctx.render();
    root.querySelector('[data-preview-repair]')?.focus();
  });
  const repair = root.querySelector('[data-repair-feed]');
  repair?.addEventListener('click', () => run('repairFeed', repair));
  seen?.addEventListener('click', () => run('seen', seen));
  root.querySelectorAll('[data-update-review]').forEach(button => {
    button.addEventListener('click', async () => {
      try { await reviewChanges(ctx, button); }
      catch (reason) { report(reason); }
    });
  });
  if (checkOnOpen && check) void run('check', check);
}
