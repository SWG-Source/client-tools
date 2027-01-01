import { compareVersions, dependencyIssue, stable, validateCollection, validateCollectionExport } from '../model.mjs';
import { resolveProfile } from '../resolve.mjs';
import { adapterFor, describeSetting, selection } from '../adapters/index.mjs';
import { shareCode } from './share.mjs';
import {
  bindPaintingThumbnails, isPainting, isTypography, paintingLabel, paintingThumbnail, targetLabel, typographyKey, typographyLabel
} from './catalog.mjs';

const covers = {
  dusk: 'Outpost at dusk', copper: 'Copper skies', amber: 'Signal tower', ice: 'Ice peaks',
  orbit: 'Low orbit', canopy: 'Green valley', glacier: 'Ice cavern', dock: 'Orbital dock'
};
const hudBenefits = {
  vitals: { label: 'Health and action readouts', detail: 'Current and maximum health and action, plus percentages.' },
  'precision-target': { label: 'Target distance and health', detail: 'Close target range to tenths of a meter and a health percentage when visible.' },
  'radar-compass': { label: 'Camera direction and bearing', detail: 'Camera direction and bearing in degrees beside the radar range.' }
};

// A working copy lives in this tab only. The editor never writes a profile.
const drafts = [];
const pageSize = 30;
let active;

const latest = collection => collection.revisions.reduce((a, b) => a.revision > b.revision ? a : b);
const chosen = entry => !entry.extra || entry.checked;
const pin = ({ project, version }) => ({ project, version });
const choices = d => d.items.filter(item => item.extra && item.checked).map(item => item.project);
const revision = d => d.base ? latest(d.base).revision + 1 : 1;
const title = d => d.title.trim() || 'Untitled collection';
const draftName = (d, index) => `${index + 1} · ${title(d)} · r${revision(d)}`;
const versions = project => project.releases.map(row => row.manifest.version).sort((a, b) => compareVersions(b, a));

function blank() {
  const random = crypto.getRandomValues(new Uint32Array(4));
  return {
    id: 'c-' + Array.from(random, n => n.toString(16).padStart(8, '0')).join(''),
    title: '', by: '', description: '', notes: '', art: 'dusk', items: [],
    step: 0, savedOnly: false, query: '', limit: pageSize, source: '', base: null, fixed: null
  };
}

function fromCollection(collection, number, selected, update = false) {
  const row = collection.revisions.find(r => r.revision === number);
  if (!row) throw new Error('This revision is unavailable. Open the collection to see other revisions.');
  if (new Set(selected).size !== selected.length || selected.some(id => !row.optional.some(p => p.project === id))) {
    throw new Error('These extras do not match this revision. Check the collection before copying it.');
  }
  const d = blank();
  d.step = 1;
  d.art = collection.art;
  d.title = collection.title;
  d.description = collection.description;
  d.items = [
    ...row.required.map(pin),
    ...row.optional.map(ref => ({ ...pin(ref), extra: true, checked: selected.includes(ref.project) }))
  ];
  if (update) {
    d.base = collection;
    d.id = collection.id;
    d.by = collection.by;
    d.source = `Updating your collection from revision ${number}. Earlier revisions keep their pinned releases.`;
  } else {
    d.notes = `Based on ${collection.title} by ${collection.by}, revision ${number}.`;
    d.source = `${d.notes} This copy has a new ID.`;
  }
  return d;
}

function fromProfile({ catalog }, profile) {
  const result = resolveProfile(catalog, profile);
  if (result.issues.length) throw new Error(result.issues[0]);
  if (result.conflicts.length) {
    const choices = result.conflicts.map(row => targetLabel(row.target)).join(', ');
    throw new Error(`Settle these choices in profile review before copying your active mods — ${choices}.`);
  }
  const d = blank();
  const required = new Set(profile.items.map(p => p.project));
  const extras = new Set();
  for (const selection of profile.collections) {
    const collection = catalog.collections.find(c => c.id === selection.id);
    const row = collection.revisions.find(r => r.revision === selection.revision);
    for (const ref of row.required) required.add(ref.project);
    for (const id of selection.choices) extras.add(id);
  }
  // Leave indirect HUD releases attached to their requesting text mods.
  // A player declining the optional text mod should also lose its private
  // dependency unless the HUD has an independent source in the profile.
  const implicitHud = new Set();
  for (const ref of result.active) {
    const manifest = catalog.projects.find(p => p.id === ref.project)?.releases
      .find(r => r.manifest.version === ref.version)?.manifest;
    if (isTypography(manifest)) implicitHud.add(Object.keys(manifest.requires)[0]);
  }
  d.items = result.active.filter(ref => !implicitHud.has(ref.project) ||
    required.has(ref.project) || extras.has(ref.project)).map(ref => ({
    ...pin(ref), extra: extras.has(ref.project) && !required.has(ref.project), checked: true
  }));
  if (d.items.length) {
    d.step = 1;
    d.art = catalog.projects.find(p => p.id === d.items[0].project).art;
    d.source = 'Copied the active mods and their exact versions. Your profile stays unchanged.';
    if (implicitHud.size)
      d.source += ' Each text size brings its required HUD. A HUD selected separately stays in this collection as its own mod.';
  } else d.source = 'This profile has no mods yet. Pick releases below to start a collection.';
  return d;
}

function select(ctx, d) {
  if (!drafts.includes(d)) drafts.push(d);
  active = d;
  if (ctx.route === 'compose') ctx.render();
  else ctx.go('compose');
}

// Also accepts a validated file that has never been added to the local catalog.
export function editCopy(ctx, collection, number, selected = []) {
  validateCollection(collection, ctx.state.catalog);
  select(ctx, fromCollection(collection, number, selected));
}

function nextRevision(collection, selected = []) {
  const number = latest(collection).revision;
  const existing = drafts.find(d => d.id === collection.id && revision(d) === number + 1);
  return existing ?? fromCollection(collection, number, selected, true);
}

function openDraft({ state, route, root }) {
  if (route === 'compose' && active) return active;
  if (route === 'compose/new/blank') {
    if (active && root.querySelector('.opCompose[data-cp-blank]')) return active;
    active = blank();
    drafts.push(active);
    return active;
  }
  const [, action, value, extras, ...rest] = route.split('/');
  const profile = action === 'from' && value && !/^\d+$/.test(value);
  const update = action === 'revise' && value && !/^\d+$/.test(value);
  if (rest.length || ((profile || update) && extras !== undefined)) throw new Error('Check the collection link.');
  let d, origin = route;
  if (!action) d = blank();
  else if (profile) {
    const source = state.profiles.find(row => row.id === value);
    if (!source) throw new Error('This profile is unavailable here.');
    origin += stable(source);
    d = fromProfile(state, source);
  } else {
    const collection = state.catalog.collections.find(c => c.id === (update ? value : action));
    if (!collection) throw new Error('This collection is unavailable here.');
    if (update && (state.mode !== 'local' || !state.localCollectionIds?.includes(value))) {
      throw new Error('Only local collections can be revised here. Make your own copy from the collection page.');
    }
    if (!update && value !== undefined && !/^[1-9]\d{0,5}$/.test(value)) {
      throw new Error('Choose an available collection revision.');
    }
    const number = update || !value ? latest(collection).revision : Number(value);
    origin += '/' + number;
    d = update ? nextRevision(collection) : fromCollection(collection, number, extras ? extras.split(',') : []);
    if (drafts.includes(d)) {
      active = d;
      return active;
    }
  }
  active = drafts.find(row => row.origin === origin);
  if (!active) {
    active = { ...d, origin };
    drafts.push(active);
  }
  return active;
}

function packageFor(d, catalog) {
  const collection = d.fixed || {
    id: d.id, title: d.title.trim(), by: d.base?.by ?? d.by.trim(), art: d.art, description: d.description.trim(),
    revisions: [...(d.base?.revisions ?? []), {
      revision: revision(d), publishedAt: new Date().toISOString(),
      notes: d.notes.trim() || (d.base ? '' : d.description.trim()),
      required: d.items.filter(item => !item.extra).map(pin),
      optional: d.items.filter(item => item.extra).map(pin)
    }]
  };
  const data = { kind: 'outpost-collection', schema: 1, collection, revision: revision(d), choices: choices(d) };
  validateCollectionExport(data, catalog);
  const stored = catalog.collections.find(c => c.id === collection.id);
  if (stored) {
    const history = new Map(collection.revisions.map(r => [r.revision, r]));
    const changed = stored.revisions.some(row => {
      const same = history.get(row.revision);
      return same && stable(row) !== stable(same);
    });
    if (stored.by !== collection.by || changed) {
      throw new Error('The catalog has a different revision under this ID. Make a new copy to keep your changes.');
    }
  }
  return data;
}

function addTo(map, key, entry) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(entry);
}

// Check direct pins and the exact dependencies of every proposed extra.
function inspect(state, d) {
  const projects = new Map(state.catalog.projects.map(project => [project.id, project]));
  const optionLabels = new Map(), presets = new Map();
  const name = id => optionLabels.get(id) ?? projects.get(id)?.title ?? id;
  const credits = new Map(), dependencies = new Map(), palettes = new Map(), highlights = new Map();
  const hud = new Map(), paintings = new Map(), sizes = new Map(), hudPins = new Map();
  const release = ref => projects.get(ref.project)?.releases.find(row => row.manifest.version === ref.version)?.manifest;
  const overlaps = [], suggested = new Set();
  let error = '';
  for (const item of d.items) {
    const project = projects.get(item.project);
    const manifest = project?.releases.find(row => row.manifest.version === item.version)?.manifest;
    credits.set(item.project + '@' + item.version, item);
    if (!manifest) {
      error = `${name(item.project)} v${item.version} is unavailable. Pick another release or remove it.`;
      continue;
    }
    const preset = selection(manifest);
    if (preset) {
      const { adapter, key } = preset;
      if (!presets.has(adapter)) presets.set(adapter, new Map());
      addTo(presets.get(adapter), key, item);
      continue;
    }
    if (manifest.capability === 'web.hud/1') {
      addTo(hudPins, item.project, { item, version: item.version, manifest });
      continue;
    }
    if (isTypography(manifest)) {
      const [[id, version]] = Object.entries(manifest.requires);
      const base = { project: id, version };
      dependencies.set(item.project, base);
      credits.set(id + '@' + version, base);
      const required = release(base);
      const size = typographyKey(manifest);
      optionLabels.set(size, `${typographyLabel(manifest)} · ${name(id)} v${version}`);
      addTo(sizes, size, item);
      if (!dependencyIssue(manifest, required))
        addTo(hudPins, id, { item, version, manifest: required, size });
      else error = `${name(item.project)} needs ${name(id)} v${version} with health and action readouts.`;
      continue;
    }
    let base = item;
    if (item.extra && item.checked && !isPainting(manifest)) {
      const slot = manifest.capability === 'web.accent/1' ? manifest.scene + ' highlight' : 'palette';
      if (suggested.has(slot)) error = `Suggest only one ${slot} at a time. Untick one of the suggested extras.`;
      suggested.add(slot);
    }
    if (isPainting(manifest)) {
      addTo(paintings, item.project, item);
      continue;
    }
    if (manifest.capability === 'web.accent/1') {
      const [project, version] = Object.entries(manifest.requires)[0];
      base = { project, version };
      dependencies.set(item.project, base);
      credits.set(project + '@' + version, base);
      addTo(highlights, project + '@' + version + '/' + manifest.scene, item);
    }
    addTo(palettes, base.project, { item, version: base.version });
  }

  function overlap(label, groups, mismatch = false, hudId = null) {
    const options = [...groups.entries()];
    if (options.length < 2) return;
    const selected = options.filter(([, items]) => items.some(chosen));
    const required = options.some(([, items]) => items.some(item => !item.extra));
    if (mismatch && (required || selected.length > 1)) {
      error = 'Choose one version of each required release. Different versions can only be offered as separate extras.';
    }
    overlaps.push({ label, options, warning: selected.length > 1 || (required && mismatch), required, mismatch, hudId });
  }

  const alternatives = new Map();
  const selectedSizes = [...sizes].filter(([, rows]) => rows.some(chosen));
  // Include features guaranteed by every alternative and independent pins.
  // Leave a losing dependency's extra features out of the promised preview.
  for (const [id, rows] of hudPins) {
    const byVersion = new Map();
    for (const { item, version, manifest, size } of rows) {
      addTo(byVersion, 'v' + version, item);
      for (const key of manifest.features) {
        const counts = hud.get(key) ?? { offered: 0, selected: 0, sizes: new Set() };
        counts.offered++;
        if (chosen(item)) {
          if (size) counts.sizes.add(size);
          else counts.selected++;
        }
        hud.set(key, counts);
      }
    }
    overlap(name(id) + ' versions', byVersion, true, id);
  }
  for (const counts of hud.values()) {
    if (selectedSizes.length && counts.sizes.size === selectedSizes.length) counts.selected++;
  }
  // Settle exact pins before recommending a size. A winner doesn't release
  // another selected mod's requirement for a different HUD version.
  const hudVersions = overlaps.filter(row => row.hudId);
  const hudBlocked = hudVersions.some(row => row.warning);
  if (!hudVersions.length) overlap('Vitals text size', sizes);
  for (const [id, rows] of palettes) {
    const byVersion = new Map();
    for (const { item, version } of rows) addTo(byVersion, 'v' + version, item);
    overlap(name(id) + ' versions', byVersion, true);
    alternatives.set(id, rows.map(row => row.item));
  }
  overlap('Palette', alternatives);
  overlap('Painting · ' + paintingLabel, paintings);
  for (const [adapter, choices] of presets) {
    for (const [key, rows] of choices)
      optionLabels.set(key, selection(release(rows[0])).choice.label + ' · ' + rows.map(row => name(row.project)).join(', '));
    overlap(adapter.title, choices);
  }
  for (const [key, items] of highlights) {
    const scene = key.endsWith('/ground') ? 'Ground' : 'Space';
    overlap(scene + ' highlight', new Map(items.map(item => [item.project, [item]])));
  }
  const local = new Set(state.localIds);
  const needsLocal = [...credits.values()].some(row => local.has(row.project)) ||
    d.base?.revisions.some(row => [...row.required, ...row.optional].some(ref =>
      local.has(ref.project) || Object.keys(release(ref)?.requires ?? {}).some(id => local.has(id))));
  return { projects, name, credits, dependencies, overlaps, error, needsLocal, hud, hudBlocked, paintings, sizes, selectedSizes, presets };
}

function benefits(manifest, esc) {
  if (adapterFor(manifest.capability)) return `<div class="cpHudLabel small">${esc(describeSetting(manifest))}</div>`;
  if (isTypography(manifest)) return `<div class="cpHudLabel small">${typographyLabel(manifest)}</div>`;
  if (isPainting(manifest)) return `<div class="cpPictureLabel small">Painting · ${paintingLabel}</div>`;
  if (manifest.capability === 'web.hud/1') {
    return `<div class="cpHudLabel small">${manifest.features.map(key => hudBenefits[key].label).join(' · ')}</div>`;
  }
  const palette = manifest.capability === 'web.palette/1';
  const label = palette ? 'Palette' : manifest.scene === 'ground' ? 'Ground accent' : 'Space accent';
  const values = palette
    ? ['BaseLight', 'AccentDark', 'AccentLight', 'Highlight', 'TextLight'].map(key => manifest.ground[key])
    : [manifest.color];
  return `<span class="cpColors small">${label}
    <svg width="${values.length * 12}" height="10" aria-hidden="true">
      ${values.map((hex, i) => /^[0-9A-F]{6}$/.test(hex) ?
        `<rect width="10" height="10" x="${12 * i}" rx="2" fill="#${hex}"/>` : '').join('')}
    </svg>
  </span>`;
}

function catalogRows(ctx, d) {
  const { state, esc, icon, art } = ctx;
  const search = d.query.trim().toLowerCase();
  const saved = new Set(state.saved);
  const entries = new Map(d.items.map(row => [row.project, row]));
  const list = state.catalog.projects.filter(project =>
    (!d.savedOnly || saved.has('project/' + project.id)) &&
    (!search || [project.title, project.by, project.id,
      ...project.releases.filter(r => adapterFor(r.manifest.capability)).map(r =>
        'client adapters ' + r.manifest.capability + ' ' + describeSetting(r.manifest)),
      isPainting(project.releases[0].manifest) ? 'paintings artwork ' + paintingLabel : '',
      ...project.releases.filter(r => isTypography(r.manifest)).map(r =>
        'health action ground HUD font size typography ' + typographyLabel(r.manifest))]
      .some(text => text.toLowerCase().includes(search))));
  if (!list.length) {
    if (search) return '<p>No releases match this search.</p>';
    if (d.savedOnly) return '<p>Save mods in <a href="#discover">Discover</a> to find them here.</p>';
    return '<p>No projects yet. <a href="#open">Open a project file</a> to get started.</p>';
  }
  const rows = list.slice(0, d.limit).map(p => {
    const picked = entries.get(p.id);
    const version = picked?.version ?? versions(p)[0];
    const release = p.releases.find(row => row.manifest.version === version);
    const action = (picked ? 'Remove ' : 'Add ') + p.title;
    return `<div class="rowEntry">
      ${isPainting(release?.manifest) ? paintingThumbnail(ctx, release.manifest)
        : release ? `<img src="${esc(art(p.art))}" alt="" loading="lazy">` : ''}
      <div class="flex wrap">
        <a href="#project/${esc(p.id)}/${esc(version)}" class="featureTitle"><strong>${esc(p.title)}</strong></a>
        <div class="small">v${esc(version)} · ${esc(p.by)}</div>
        ${release ? benefits(release.manifest, esc) : '<small class="warm">Release unavailable</small>'}
      </div>
      <button type="button" class="smallbtn cpAdd${picked ? ' following' : ''}" data-cp-pick="${esc(p.id)}"
        aria-pressed="${!!picked}" aria-label="${esc(action)}" title="${esc(action)}"
        ${d.fixed || (!picked && d.items.length >= 64) ? 'disabled' : ''}>${icon(picked ? 'check' : 'plus')}</button>
    </div>`;
  }).join('');
  return rows + (list.length > d.limit ?
    `<button type="button" class="smallbtn full tight" data-cp-more>Show more · ${d.limit} of ${list.length}</button>` : '');
}

function catalogPane(ctx, d) {
  const { esc, icon } = ctx;
  return `<section class="box cpCatalog" data-cp-pane="0">
    <h3 tabindex="-1"><span class="cpIndex">01</span> Pick mods</h3>
    <div class="filters" role="group" aria-label="Mod list">
      ${['All mods', 'Saved'].map((label, n) => `<button type="button" class="chip${d.savedOnly === !!n ? ' on' : ''}"
        data-cp-filter="${n}" aria-pressed="${d.savedOnly === !!n}">${label}</button>`).join('')}
    </div>
    ${ctx.state.catalog.projects.length > 8 || d.query ? `<label class="search cpSearch">${icon('search')}
      <input type="search" data-cp-search aria-label="Search mods" placeholder="Find a mod or creator" value="${esc(d.query)}"></label>` : ''}
    <div class="list cpResults" data-cp-results>${catalogRows(ctx, d)}</div>
    ${d.items.length >= 64 ? '<small>Remove a mod to make space. Each revision holds up to 64 mods.</small>' : ''}
    <button type="button" class="btn primary full cpNext" data-cp-step="1">Choose extras ${icon('arrow')}</button>
  </section>`;
}

function entryRow({ esc, icon }, d, view, item) {
  const id = item.project, project = view.projects.get(id);
  const available = project ? versions(project) : [];
  const label = esc(view.name(id)), key = esc(id);
  const dep = view.dependencies.get(id);
  const type = project?.releases.find(row => row.manifest.version === item.version)?.manifest;
  const base = dep && d.items.find(row => row.project === dep.project);
  const wrong = base && base.version !== dep.version;
  const pinned = available.includes(item.version);
  const selection = !d.fixed && (available.length > 1 || !pinned) && available.length ?
    `<select class="selector cpVersion" data-cp-version="${key}" aria-label="Version of ${label}">
      ${pinned ? '' : `<option disabled selected>Missing v${esc(item.version)}</option>`}
      ${available.map(v => `<option ${item.version === v ? 'selected' : ''} value="${esc(v)}">v${esc(v)}</option>`).join('')}
    </select>` : `v${esc(item.version)}`;
  return `<div class="rowEntry cpEntry">
    <div class="flex wrap">
      <strong>${label}</strong>
      <div class="small">${selection} · ${esc(project?.by ?? 'Unavailable')}</div>
      ${view.paintings.has(id) ? '<small>Painting · ' + paintingLabel + '</small>' : ''}
      ${isTypography(type) ? `<small>${esc(typographyLabel(type))}</small>` : ''}
      ${adapterFor(type?.capability) ? `<small>${esc(describeSetting(type))}</small>` : ''}
    </div>
    <label class="cpExtra"><input type="checkbox" data-cp-extra="${key}" aria-label="Make ${label} optional"
      ${item.extra ? 'checked' : ''} ${d.fixed ? 'disabled' : ''}>Extra</label>
    ${d.fixed ? '' : `<button class="tool" type="button" data-cp-drop="${key}" aria-label="Remove ${label}" title="Remove ${label}">${icon('close')}</button>`}
    ${dep ? `<div class="cpEdge small full wrap${wrong ? ' warm' : ''}">${icon('link')}
      <div>Requires ${esc(view.name(dep.project))} v${esc(dep.version)}.${!base || base.extra ? ' Included with this mod.' : ''}
      ${!d.fixed && wrong ? `<button class="smallbtn tight" type="button" data-cp-match="${key}">Pin ${esc(view.name(dep.project))} v${esc(dep.version)}</button>` : ''}
      </div></div>` : ''}
  </div>`;
}

function advice({ esc }, d, view) {
  return view.overlaps.map(({ label, options, warning, required, mismatch, hudId }, i) => {
    const names = options.map(([id, items]) => hudId
      ? esc(id + ' · ' + items.map(item => view.name(item.project)).join(', '))
      : esc(mismatch ? id : view.name(id)));
    const guidance = hudId
      ? required
        ? 'Match the HUD versions or make every listed mod optional. Picking a text size cannot resolve a version mismatch.'
        : 'Suggest only one HUD version at a time. Clear extras that require a different version.'
      : mismatch ? 'Choose one version at a time.'
        : warning && !d.fixed ? 'Keep your pick and offer the others as extras.'
          : 'Players choose one in review.';
    return `<div class="callout info full wrap${warning ? ' attn' : ''}">
      <strong>${esc(label)}</strong>
      <span>${names.join(' · ')}</span>
      <span>${guidance}</span>
      ${d.fixed || (!warning && !required) ? '' : `<div class="row">
        ${mismatch || !warning ? '' : names.map((name, j) => `<button class="smallbtn" type="button" data-cp-prefer="${i}/${j}">Keep ${name}</button>`).join('')}
        <button class="smallbtn" type="button" data-cp-prefer="${i}/-1">Offer all as extras</button>
      </div>`}
    </div>`;
  }).join('');
}

function choicesPane(ctx, d, view) {
  const { icon, esc } = ctx;
  const lock = d.fixed ? 'readonly' : '';
  return `<section class="box cpChoices" data-cp-pane="1">
    <h3 tabindex="-1"><span class="cpIndex">02</span> Choose extras</h3>
    <label class="field">Collection title
      <input data-cp-text="title" maxlength="256" required placeholder="Name your collection" value="${esc(d.title)}" ${lock}></label>
    <label class="field">Curated by
      <input data-cp-text="by" maxlength="256" required placeholder="Your name or team" autocomplete="off" value="${esc(d.by)}" ${d.base ? 'readonly' : lock}></label>
    <label class="field">Description
      <textarea data-cp-text="description" maxlength="8192" required rows="3" placeholder="What works well together?" ${lock}>${esc(d.description)}</textarea></label>
    <label class="field">Revision ${revision(d)} notes${d.base ? '' : ' (optional)'}
      <textarea data-cp-text="notes" maxlength="8192" rows="2" ${d.base ? 'required' : ''}
        placeholder="${d.base ? 'What changed?' : 'Uses your description if left blank'}" ${lock}>${esc(d.notes)}</textarea></label>
    ${d.items.length ? `${d.fixed ? '' : '<small>Mark the mods players can skip as extras. The rest are required.</small>'}
      <div class="list">${d.items.map(item => entryRow(ctx, d, view, item)).join('')}</div>` :
      '<p class="callout full">Pick a mod to get started.</p>'}
    ${advice(ctx, d, view)}
    <button type="button" class="btn primary full cpNext" data-cp-step="2">Review collection ${icon('arrow')}</button>
  </section>`;
}

function credits({ esc }, view) {
  if (!view.credits.size) return '';
  const rows = [...view.credits.values()];
  return `${view.needsLocal ? '<small class="warm">To open this collection, players need the same local project releases. Only send a project if you have permission.</small>' : ''}
    <details data-cp-credits><summary>Versions and credits</summary>
      ${rows.map(({ project, version }) => {
        const p = view.projects.get(project);
        return p ? `<p class="wrap"><a href="#project/${esc(project)}/${esc(version)}">${esc(p.title)}</a> v${esc(version)} · ${esc(p.by)}
          <br><small>${esc(p.license)}${p.source ? ` · <a href="${esc(p.source)}" target="_blank" rel="noopener noreferrer">Source</a>` : ''}</small></p>`
          : `<p class="wrap">${esc(project)} v${esc(version)} is unavailable.</p>`;
      }).join('')}
    </details>`;
}

function hudPreview(hud) {
  if (!hud.size) return '';
  const selected = [...hud].filter(([, counts]) => counts.selected);
  const repeated = [...hud.values()].some(counts => counts.offered > 1);
  return `<div class="cpHudPreview column full">
    <strong>Ground HUD with these choices</strong>
    ${selected.length ? `<ul>${selected.map(([key]) => `<li>${hudBenefits[key].detail}</li>`).join('')}</ul>` :
      '<small>All HUD features are optional. Select extras to suggest them to players.</small>'}
    ${repeated ? '<small>Shared features appear once. Each mod keeps its credit.</small>' : ''}
  </div>`;
}

function paintingPreview({ esc }, view) {
  if (!view.paintings.size) return '';
  const selected = [...view.paintings.values()].flat().filter(chosen);
  return `<div class="cpPaintingPreview column full wrap">
    <strong>Painting · ${paintingLabel}</strong>
    ${selected.length === 1 ? `<span>${esc(view.name(selected[0].project))} · v${esc(selected[0].version)}</span>`
      : selected.length ? '<span>Players choose one picture in profile review.</span>' : '<span>No painting selected by default.</span>'}
    <small>One picture covers every matching frame on the player’s client. The collection references each release and contains no artwork.</small>
  </div>`;
}

function typographyPreview({ esc }, { sizes, selectedSizes, name }) {
  if (!sizes.size) return '';
  const summary = !selectedSizes.length ? 'No text size selected by default.'
    : selectedSizes.length === 1 ? name(selectedSizes[0][0]) : 'Players choose a text size and its HUD in profile review.';
  return `<div class="cpHudPreview column full">
    <strong>Health and action on the ground</strong><span>${esc(summary)}</span>
    ${selectedSizes.length > 1 ? '<small>Only the chosen text setting adds its required HUD. Independent HUD selections stay active.</small>'
      : selectedSizes[0]?.[1].filter(chosen).length > 1 ? '<small>Matching releases use the same text size once.</small>' : ''}
  </div>`;
}

function presetPreview({ esc }, { presets, name }) {
  if (!presets.size) return '';
  return `<div class="cpHudPreview column full wrap"><strong>Client settings</strong>
    <ul>${[...presets].map(([adapter, choices]) => {
      const active = [...choices].filter(([, items]) => items.some(chosen));
      const label = !active.length ? 'Optional · none suggested' :
        active.length > 1 ? 'Players choose one setting in review' : name(active[0][0]);
      return `<li>${esc(adapter.title)} · ${esc(label)}</li>`;
    }).join('')}</ul></div>`;
}

function reviewPane(ctx, d, view, summary) {
  const { art, esc, icon, state } = ctx;
  const extras = d.items.filter(row => row.extra);
  const local = state.mode === 'local';
  const stored = state.catalog.collections.find(c => c.id === d.id);
  const added = d.fixed && stored?.revisions.some(r =>
    r.revision === revision(d) && stable(r) === stable(latest(d.fixed)));
  const newer = stored && latest(stored).revision > revision(d);
  const canRevise = d.fixed && d.fixed.revisions.length < 256 && revision(d) < 999999 && !newer;
  return `<section class="box cpReview" data-cp-pane="2">
    <h3 tabindex="-1"><span class="cpIndex">03</span> Review collection</h3>
    <div class="stack full">
      <div class="cpCover full">
        <img src="${esc(art(d.art))}" alt="">
        <div class="column wrap"><h2 data-cp-preview>${esc(title(d))}</h2>
          <span data-cp-by>${d.by.trim() ? 'By ' + esc(d.by.trim()) : ''}</span>
          <span>${summary}</span>
        </div>
      </div>
      <p class="wrap" data-cp-caption>${esc(d.description.trim())}</p>
      ${d.fixed ? '' : `<div class="column full"><strong>Cover art</strong>
        <div class="assetGrid" role="group" aria-label="Cover art">
          ${Object.entries(covers).map(([id, name]) => `<button class="artPick" type="button" data-cp-cover="${id}"
            aria-label="${name}" title="${name}" aria-pressed="${d.art === id}"><img alt="" src="${esc(art(id))}"></button>`).join('')}
        </div>
      </div>`}
      ${extras.length ? `<div class="column full">
        <strong>Suggested extras</strong>
        <small>Check the extras to suggest in the shared file. Players can change them.</small>
        ${extras.map(item => `<label class="cpExtra wrap"><input type="checkbox" data-cp-checked="${esc(item.project)}"
          ${item.checked ? 'checked' : ''}>${esc(view.name(item.project))}</label>`).join('')}
      </div>` : ''}
      ${view.hudBlocked ? '' : hudPreview(view.hud) + typographyPreview(ctx, view)}
      ${presetPreview(ctx, view)}
      ${paintingPreview(ctx, view)}
    </div>
    <div class="stack full">
      ${view.overlaps.some(row => row.warning) ? `<div class="callout attn full">${view.hudBlocked
        ? 'Resolve the HUD versions to preview your readouts and text size.'
        : 'Some mods overlap. Review which ones players can choose.'}
        <button type="button" class="smallbtn cpNext tight" data-cp-step="1">Review choices</button></div>` : ''}
      ${credits(ctx, view)}
      <small class="warm wrap" data-cp-error role="status"></small>
      <div class="info full">
        ${local && !added ? `<button type="button" class="btn primary full" data-cp-action="add">${icon('plus')}
          ${stored ? 'Add revision ' + revision(d) : 'Add to local catalog'}</button>` : ''}
        ${added ? `<a class="btn full" href="#collection/${esc(d.id)}/${revision(d)}">View local collection ${icon('arrow')}</a>` : ''}
        <button type="button" class="btn${local ? '' : ' primary'} full" data-cp-action="export">${icon('download')} Export collection</button>
        <button type="button" class="btn full" data-cp-action="copy">${icon('link')} Copy code</button>
        ${d.manualCode ? `<label class="field">Copy this code manually
          <textarea rows="3" readonly data-cp-code spellcheck="false">${esc(d.manualCode)}</textarea>
        </label>` : ''}
        ${canRevise ? `<button type="button" class="btn primary full" data-cp-revise>Start revision ${revision(d) + 1} ${icon('arrow')}</button>` : ''}
        ${newer ? `<a href="#collection/${esc(d.id)}">View the latest local revision</a>` : ''}
        ${d.fixed || d.base ? '<button type="button" class="smallbtn soft full" data-cp-duplicate>Make a new copy</button>' : ''}
        <small>${d.fixed ? 'The release list is locked. You can still change the suggested extras.' :
          'Saving or sharing locks this revision. Start another revision for later changes.'}
          The file holds release references and revision history. It contains no mod files.</small>
      </div>
    </div>
  </section>`;
}

function body(ctx, d, view) {
  const { state, esc, icon } = ctx;
  const count = d.items.filter(item => item.extra).length;
  const summary = `${d.items.length - count} required · ${count} optional`;
  const profile = state.profiles.find(p => p.id === state.selected);
  return `<div class="pair cpBar">
    <div class="together">
      ${profile && state.mode === 'local' && (profile.items.length || profile.collections.length) ? `<a class="smallbtn" href="#compose/from/${esc(profile.id)}">${icon('user')} From ${esc(profile.name)}</a>` : ''}
      <button type="button" class="smallbtn soft" data-cp-new>${icon('plus')} New blank</button>
      ${drafts.length > 1 ? `<select class="selector" data-cp-open aria-label="Open a draft from this tab">
        ${drafts.map((row, i) => `<option value="${i}"${d === row ? ' selected' : ''}>${esc(draftName(row, i))}</option>`).join('')}
      </select>` : ''}
    </div>
    <span class="view-title muted">${icon('lock')}${d.fixed ? 'Fixed revision' : 'Draft in this tab · Revision'} ${revision(d)}</span>
  </div>
  ${d.source ? `<p class="cpSource small wrap">${esc(d.source)}</p>` : ''}
  <div class="cpSteps">
    <div class="pair small"><span>${summary}</span>${view.error ? '<span class="badge yellow">Review extras</span>' : ''}</div>
    <div class="row">${['Mods', 'Extras', 'Review'].map((word, n) =>
      `<button type="button" class="chip flex${n === d.step ? ' on' : ''}" data-cp-step="${n}" ${n === d.step ? 'aria-current="step"' : ''}>${word}</button>`).join('')}
    </div>
  </div>
  <div class="cpGrid" data-cp-active="${d.step}">
    ${catalogPane(ctx, d)}${choicesPane(ctx, d, view)}${reviewPane(ctx, d, view, summary)}
  </div>`;
}

export function renderCompose(ctx) {
  try {
    const d = openDraft(ctx);
    return `<nav aria-label="Breadcrumb" class="crumb"><a href="#studio">Studio</a>${ctx.icon('next')} <strong>Collections</strong></nav>
      <div class="lead"><h1>Make a collection</h1>
        <p>Pick exact releases and choose which mods players can skip. Export your draft before closing this tab.</p>
      </div>
      <div class="opCompose" ${ctx.route === 'compose/new/blank' ? 'data-cp-blank' : ''}>${body(ctx, d, inspect(ctx.state, d))}</div>`;
  } catch (error) {
    return `<section class="box"><h1>Can’t start this collection</h1><p class="wrap">${ctx.esc(error.message)}</p>
      <div class="actions">${ctx.link('compose/new/blank', 'Start empty', 'btn primary')}
        ${ctx.link('collections', 'Browse collections')}${ctx.state.mode === 'local' ? ctx.link('library', 'Check profile') : ''}
      </div></section>`;
  }
}

export function bindCompose(ctx) {
  const panel = ctx.root.querySelector('.opCompose');
  if (!panel) return;
  bindPaintingThumbnails(ctx, panel);
  const d = active;
  const find = selector => panel.querySelector(selector);
  const item = id => d.items.find(row => row.project === id);
  let view = inspect(ctx.state, d);

  function sync() {
    find('[data-cp-preview]').textContent = title(d);
    find('[data-cp-by]').textContent = d.by.trim() ? 'By ' + d.by.trim() : '';
    find('[data-cp-caption]').textContent = d.description.trim();
    const draftOption = find('[data-cp-open] option:checked');
    if (draftOption) draftOption.textContent = draftName(d, draftOption.index);
    const message = view.error || (!d.items.length && 'Choose at least one release.') ||
      (!d.title.trim() && 'Name your collection.') || (!d.by.trim() && 'Add your name or team.') ||
      (!d.description.trim() && 'Describe your collection.') ||
      ([...d.title.trim()].length > 128 && 'Shorten the title to 128 characters.') ||
      ([...d.by.trim()].length > 128 && 'Shorten the curator credit to 128 characters.') ||
      ([...d.description.trim()].length > 4096 && 'Shorten the description to 4,096 characters.') ||
      ([...d.notes.trim()].length > 4096 && 'Shorten the revision notes to 4,096 characters.') ||
      (d.base && !d.notes.trim() && 'Describe the changes in this revision.') || '';
    find('[data-cp-error]').textContent = message;
    panel.querySelectorAll('[data-cp-action]').forEach(node => { node.disabled = !!message; });
  }

  function redraw(node, step) {
    const key = node.getAttributeNames().find(key => key.startsWith('data-cp-'));
    const expanded = find('[data-cp-credits]')?.open;
    const scroll = find('[data-cp-results]').scrollTop;
    view = inspect(ctx.state, d);
    panel.innerHTML = body(ctx, d, view);
    bindPaintingThumbnails(ctx, panel);
    if (expanded && find('[data-cp-credits]')) find('[data-cp-credits]').open = true;
    if (key !== 'data-cp-filter') find('[data-cp-results]').scrollTop = scroll;
    sync();
    if (step !== undefined) {
      find(`[data-cp-pane="${step}"] h3`).focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
      return;
    }
    const replacement = [...panel.querySelectorAll(`[${key}]`)].find(el => el.getAttribute(key) === node.getAttribute(key));
    const pane = node.closest('[data-cp-pane]')?.dataset.cpPane || d.step;
    (replacement && !replacement.disabled ? replacement : find(`[data-cp-pane="${pane}"] h3`)).focus({ preventScroll: true });
  }

  async function finish(button) {
    const action = button.dataset.cpAction;
    try {
      const data = packageFor(d, ctx.state.catalog);
      const { collection } = data;
      d.manualCode = '';
      panel.inert = true;
      if (action === 'add' && ctx.state.mode === 'local') {
        await ctx.mutate('importCollection', { collection });
        d.fixed = collection;
        if (!panel.isConnected) return;
        ctx.notify('Collection added to the local catalog. Your profile is unchanged.');
        const selection = d.base || data.choices.length ? '/' + data.revision + '/' + data.choices.join(',') : '';
        ctx.go('collection/' + collection.id + selection);
        return;
      }
      if (action === 'export') {
        const name = collection.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-|-$/g, '');
        await ctx.save(`collection-${name || collection.id}.r${data.revision}.json`, data);
      } else if (action === 'copy') {
        const code = shareCode(data);
        try {
          await navigator.clipboard.writeText(code);
          ctx.notify('Collection code copied.');
        } catch {
          d.manualCode = code;
        }
      } else return;
      d.fixed = collection;
      if (!panel.isConnected) return;
      panel.inert = false;
      redraw(button);
      if (d.manualCode) {
        const field = find('[data-cp-code]');
        field.focus();
        field.select();
      }
    } catch (error) {
      find('[data-cp-error]').textContent = error.message;
      ctx.notify(error.message);
    } finally {
      panel.inert = false;
    }
  }

  panel.addEventListener('input', ({ target }) => {
    if (target.matches('[data-cp-search]')) {
      d.query = target.value;
      d.limit = pageSize;
      find('[data-cp-results]').innerHTML = catalogRows(ctx, d);
      bindPaintingThumbnails(ctx, find('[data-cp-results]'));
      find('[data-cp-results]').scrollTop = 0;
    } else if (target.matches('[data-cp-text]') && !d.fixed && !target.readOnly) {
      d[target.dataset.cpText] = target.value;
      sync();
    }
  });

  panel.addEventListener('change', ({ target }) => {
    const { cpExtra, cpChecked, cpVersion, cpOpen } = target.dataset;
    if (cpOpen !== undefined) return select(ctx, drafts[Number(cpOpen)]);
    if (cpChecked) {
      item(cpChecked).checked = target.checked;
      d.manualCode = '';
    } else if (d.fixed) return;
    else if (cpExtra) {
      item(cpExtra).extra = target.checked;
      item(cpExtra).checked = false;
    } else if (cpVersion) item(cpVersion).version = target.value;
    else return;
    redraw(target);
  });

  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || !panel.contains(button)) return;
    const data = button.dataset;
    if ('cpNew' in data) return select(ctx, blank());
    if ('cpDuplicate' in data) {
      return select(ctx, {
        ...blank(), step: 1, title: d.title, description: d.description, notes: d.notes, art: d.art,
        items: d.items.map(row => ({ ...row })), source: 'This copy starts a new revision history. Add your curator credit.'
      });
    }
    if ('cpRevise' in data) return select(ctx, nextRevision(d.fixed, choices(d)));
    if (data.cpAction) return finish(button);
    if ('cpStep' in data) {
      d.step = Number(data.cpStep);
      return redraw(button, d.step);
    }
    if ('cpFilter' in data) {
      d.savedOnly = data.cpFilter === '1';
      d.limit = pageSize;
    } else if ('cpMore' in data) {
      const first = d.limit;
      d.limit += pageSize;
      redraw(button);
      const next = panel.querySelectorAll('[data-cp-results] .featureTitle')[first];
      next?.focus();
      return;
    } else if (d.fixed) return;
    else if (data.cpPick || data.cpDrop) {
      const id = data.cpPick || data.cpDrop;
      if (item(id)) d.items = d.items.filter(row => row.project !== id);
      else {
        const project = view.projects.get(id);
        d.items.push({ project: id, version: versions(project)[0], extra: !!d.items.length });
      }
    } else if (data.cpCover) d.art = data.cpCover;
    else if (data.cpMatch) {
      const base = view.dependencies.get(data.cpMatch);
      item(base.project).version = base.version;
    } else if (data.cpPrefer) {
      const [index, keep] = data.cpPrefer.split('/').map(Number);
      const { options } = view.overlaps[index];
      options.forEach(([, rows], n) => {
        for (const row of rows) {
          if (n !== keep) {
            row.extra = true;
            row.checked = false;
          }
        }
      });
      if (keep >= 0 && !options[keep][1].some(chosen)) options[keep][1][0].checked = true;
    } else return;
    redraw(button);
  });

  sync();
}
