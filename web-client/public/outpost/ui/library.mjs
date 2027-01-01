import { compareVersions, stable, validateCollectionExportShape, validateProfile, validateProject } from '../model.mjs';
import { emptySelection } from '../updates.mjs';
import { resolveProfile } from '../resolve.mjs';
import { adapterFor, describeSetting, selection } from '../adapters/index.mjs';
import { browserNotice, successorOffer } from './browser-shelf.mjs';
import { captureCover } from './captures.mjs';
import { previewCover } from './preview.mjs';
import { bindShipPosters, shipPoster } from './ship.mjs';
import {
  bindPaintingThumbnails, hudInfo, hudLabels, isPainting, paintingLabel, paintingThumbnail, showPaintingPreview,
  adapterAvailable, conflictingHuds, isTypography, targetLabel, typographyKey, typographyLabel, vitalsTarget
} from './catalog.mjs';

const scenes = { ground: 'Ground', space: 'Space' };
const fields = ['BaseDark', 'BaseLight', 'AccentDark', 'AccentLight', 'Highlight', 'TextDark', 'TextLight'];
const lastRemoved = new WeakMap();
const reviews = new WeakMap();
const reviewState = (draft, saved) => {
  if (!reviews.has(draft)) reviews.set(draft, { original: stable(saved ?? null), inactive: new Set() });
  return reviews.get(draft);
};
const selected = state => state.profiles.find(row => row.id === state.selected);
const blocked = result => result.issues.length || result.conflicts.length;
const isPalette = row => row?.capability === 'web.palette/1';
const disabled = value => value ? ' disabled' : '';
const checked = value => value ? ' checked' : '';
const sameReleases = (left, right) => left.length === right.length && left.every((ref, index) =>
  ref.project === right[index].project && ref.version === right[index].version);

function inspect(ctx, profile) {
  const { catalog } = ctx.state;
  const projects = new Map(catalog.projects.map(item => [item.id, item]));
  const collections = new Map(catalog.collections.map(item => [item.id, item]));
  const title = id => projects.get(id)?.title ?? id;
  const manifest = ref => projects.get(ref.project)?.releases.find(row => row.manifest.version === ref.version)?.manifest;
  const revision = pin => collections.get(pin.id)?.revisions.find(row => row.revision === pin.revision);
  return { ctx, profile, projects, collections, title, manifest, revision, result: resolveProfile(catalog, profile) };
}

// Resolve again after removing obsolete choices. A release may still be
// provided by another collection, an independent pin or a dependency.
function inspectDraft(ctx) {
  const draft = ctx.draft;
  const { catalog } = ctx.state;
  // A partially typed name must not invalidate the setup preview.
  let preview = draft;
  try { validateProfile(draft); }
  catch { preview = { ...draft, name: selected(ctx.state)?.name ?? draft.name }; }
  const view = inspect(ctx, preview);
  view.profile = draft;
  const included = new Map(view.result.items.map(ref => [ref.project, view.manifest(ref)]));
  let changed = false;
  for (const [target, winner] of Object.entries(draft.winners)) {
    const row = included.get(winner);
    if (included.has(winner) && !row) continue; // Keep the choice until a missing pin is resolved.
    if (target === 'painting' && isPainting(row)) continue;
    if (target === vitalsTarget && isTypography(row)) continue;
    if (adapterFor(row?.capability)?.target === target) continue;
    if ((target === 'palette' || target.endsWith('.Highlight')) && isPalette(row)) continue;
    if (target.endsWith('.Highlight') && row?.capability === 'web.accent/1') continue;
    delete draft.winners[target];
    changed = true;
  }
  if (changed) view.result = resolveProfile(catalog, preview);
  return view;
}

function swatch(hex) {
  if (!/^[0-9A-F]{6}$/.test(hex)) return '';
  return `<svg class="lib-swatch" viewBox="0 0 24 24" preserveAspectRatio="none" focusable="false" aria-hidden="true">
    <rect width="24" height="24" fill="#${hex}"/></svg>`;
}

function paletteSample({ esc }, palette) {
  return `<span class="lib-scenes">${Object.entries(scenes).map(([key, name]) => {
    const colors = palette[key];
    return `<span class="lib-scene"><span>${name}</span>
      <span class="lib-strip">${fields.map(field => swatch(colors[field])).join('')}</span>
      <code><span class="lib-highlight">${swatch(colors.Highlight)}</span>#${esc(colors.Highlight)}</code></span>`;
  }).join('')}</span>`;
}

function artwork(view, row) {
  const { ctx: { esc }, projects } = view;
  const project = projects.get(row.id);
  return `<span class="lib-artwork">
    <span class="small" data-lib-art="${esc(row.id)}" data-lib-release="${esc(row.version)}">Opening artwork…</span>
    <strong>${esc(project.title)} · v${esc(row.version)}</strong>
    <small>By ${esc(project.by)}</small>
  </span>`;
}

// Decode only a reviewed release in the current catalog. No image bytes
// enter the markup, the route or a network request.
function displayArtwork(ctx, page) {
  for (const slot of page.querySelectorAll('[data-lib-art]')) {
    const project = ctx.state.catalog.projects.find(item => item.id === slot.dataset.libArt);
    const release = project?.releases.find(item => item.manifest.version === slot.dataset.libRelease);
    if (isPainting(release?.manifest))
      void showPaintingPreview(slot, release.manifest, `${project.title} by ${project.by}`, 1);
    else slot.textContent = 'Artwork preview unavailable.';
  }
}

function paintingScope({ esc }) {
  return `<p>${esc(paintingLabel)} is the only reviewed frame type. With the matching game texture, your choice appears
    in every frame using it on your client, including starport interiors. Other players keep their own view.
    <a href="#tools/painting" target="_blank" rel="noopener">Open Painting Studio in a new tab</a></p>`;
}

function sample(view, result, label) {
  const { ctx, manifest } = view;
  const { esc, icon } = ctx;
  const painting = result.painting && result.active.map(manifest).find(isPainting);
  return `<div class="lib-sample">
    <small>${esc(label)}</small>
    ${!result.active.length ? `<strong>${blocked(result) ? 'Needs review' : 'No mods selected'}</strong>` : ''}
    ${result.hud.length ? `<strong>Ground HUD</strong>
      <ul class="lib-benefits">${result.hud.map(id => `<li>
        ${icon(hudInfo[id].icon)}<span class="column"><strong>${esc(hudLabels[id])}</strong>
        <small>${esc(hudInfo[id].detail)}</small></span></li>`).join('')}</ul>` : ''}
    ${result.typography ? `<strong>${esc(typographyLabel(result.typography))}</strong>
      <small>Applies to your own health and action together on the ground.</small>` : ''}
    ${result.effects.length ? `<strong>Client settings</strong>
      <ul class="lib-benefits">${result.effects.map(effect => `<li>${icon('settings')}<span class="column">
        <strong>${esc(describeSetting(effect))}</strong>
        ${effect.contributors.length > 1 ? `<small>Shared by ${effect.contributors.length} releases</small>` : ''}
      </span></li>`).join('')}</ul>` : ''}
    ${painting ? `<strong>${esc(paintingLabel)}</strong>${artwork(view, painting)}` : ''}
    ${result.palette ? `<strong>${esc(result.palette.label)}</strong>${paletteSample(ctx, result.palette)}` : ''}
  </div>`;
}

function typeChoices({ ctx: { esc }, result, profile, title, manifest }, rows) {
  const groups = new Map();
  for (const row of rows.filter(isTypography)) {
    const key = typographyKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const conflict = result.conflicts.some(({ target }) => target === vitalsTarget);
  if (!conflict && groups.size < 2) return '';
  const winner = profile.winners[vitalsTarget];
  return `<section class="box">
    <h2>Choose your vitals text size</h2>
    <p>Pick one setting for your health and action numbers. Matching releases share that setting.
      HUD mods you selected separately stay active.</p>
    <fieldset class="lib-group"${conflict ? ' data-lib-unsettled' : ''}>
      <legend>Ground HUD ${conflict ? '<span class="badge yellow">Choose one</span>' : ''}</legend>
      <div class="lib-options">${[...groups.values()].map(group => {
        const row = group.find(m => m.id === winner) ?? group[0];
        const sources = group.map(m => esc(title(m.id)) + ' v' + esc(m.version)).join(', ');
        const [[project, version]] = Object.entries(row.requires);
        const hud = manifest({ project, version });
        const extras = hud?.features?.filter(key => key !== 'vitals').map(key => hudLabels[key]) ?? [];
        return `<label class="choice lib-choice">
          <input type="radio" data-lib-winner name="${vitalsTarget}" value="${esc(row.id)}"
            id="lib-vitals-${esc(row.id)}"${checked(!conflict && winner === row.id)}>
          <span class="column flex"><strong>${esc(typographyLabel(row))}</strong>
            <small>${sources}</small><small>Requires ${esc(title(project))} v${esc(version)}</small>
            ${extras.length ? `<small>Also includes ${esc(extras.join(' · '))}</small>` : ''}
          </span></label>`;
      }).join('')}</div>
    </fieldset>
  </section>`;
}

function adapterChoices({ ctx: { esc }, result, profile, title }, rows) {
  // Group by the entire canonical record. Custom choices share a wire tag
  // but can carry different colors, labels or timing.
  const settings = new Map();
  for (const row of rows) {
    const preset = selection(row);
    if (!preset) continue;
    const { adapter, key } = preset;
    if (!settings.has(adapter)) settings.set(adapter, new Map());
    const groups = settings.get(adapter);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const controls = [...settings].map(([adapter, groups]) => {
    const { target } = adapter;
    const conflict = result.conflicts.some(row => row.target === target);
    if (!conflict && groups.size < 2) return '';
    const winner = profile.winners[target];
    return `<fieldset class="lib-group"${conflict ? ' data-lib-unsettled' : ''}>
      <legend>${esc(adapter.title)} ${conflict ? '<span class="badge yellow">Choose one</span>' : ''}</legend>
      <div class="lib-options">${[...groups.values()].map(sources => {
        const pick = sources.find(row => row.id === winner) ?? sources[0];
        const { choice, custom } = selection(pick);
        const tint = custom && adapter.custom.values(choice.value).tint;
        return `<label class="choice lib-choice">
          <input type="radio" data-lib-winner name="${esc(target)}" value="${esc(pick.id)}"
            id="lib-adapter-${esc(pick.id)}"${checked(!conflict && pick.id === winner)}>
          ${tint ? swatch(tint) : ''}
          <span class="column flex"><strong>${esc(choice.label)}</strong>
            <small>${esc(sources.map(row => `${title(row.id)} v${row.version}`).join(', '))}</small>
          </span></label>`;
      }).join('')}</div>
    </fieldset>`;
  }).join('');
  return controls ? `<section class="box"><h2>Choose client settings</h2>
    <p>Pick one option for each setting. Matching releases share it. Other options stay in the profile, inactive.</p>
    ${controls}</section>` : '';
}

function choices(view) {
  const { ctx, profile, result, manifest, title } = view;
  if (result.issues.length) return '';
  const rows = result.items.map(manifest);
  const palettes = rows.filter(isPalette);
  const palette = profile.winners.palette ? palettes.find(row => row.id === profile.winners.palette)
    : palettes.length === 1 ? palettes[0] : null;

  function group(target, label, options, defaultId, scene) {
    const conflict = result.conflicts.find(row => row.target === target);
    if (!conflict && options.length < 2) return '';
    const winner = conflict ? null : profile.winners[target] ?? defaultId;
    return `<fieldset class="lib-group"${conflict ? ' data-lib-unsettled' : ''}>
      <legend>${label} ${conflict ? '<span class="badge yellow">Choose one</span>' : ''}</legend>
      <div class="lib-options">${options.map(row => {
        const original = scene && isPalette(row);
        const color = original ? row[scene].Highlight : row.color;
        const key = `lib-${target}-${row.id}`;
        return `<label class="choice lib-choice">
          <input type="radio" data-lib-winner name="${ctx.esc(target)}" value="${ctx.esc(row.id)}"
            id="${ctx.esc(key)}"${checked(row.id === winner)}>
          ${scene ? swatch(color) : ''}
          <span class="column flex">
            <strong>${ctx.esc(title(row.id))}${original ? ' · Original' : ''}</strong>
            <small>v${ctx.esc(row.version)}${scene ? ` · <code>#${ctx.esc(color)}</code>` : ''}</small>
            ${scene ? '' : paletteSample(ctx, row)}
          </span>
        </label>`;
      }).join('')}</div></fieldset>`;
  }

  let groups = group('palette', 'Palette', palettes, palette?.id);
  if (palette) {
    for (const [scene, name] of Object.entries(scenes)) {
      const accents = rows.filter(row => row.scene === scene && row.requires[palette.id] === palette.version);
      const defaultId = accents.length === 1 ? accents[0].id : palette.id;
      groups += group(`${scene}.Highlight`, `${name} highlight`, [palette, ...accents], defaultId, scene);
    }
  }
  const appearance = adapterChoices(view, rows) + typeChoices(view, rows) + (groups ? `<section class="box">
    <h2>Choose your colors</h2>
    <p>Only the selected colors appear. The other releases stay in this profile.</p>
    ${groups}
  </section>` : '');
  const paintings = rows.filter(isPainting);
  const winner = paintings.find(row => row.id === profile.winners.painting);
  if (paintings.length < 2 && !result.conflicts.some(row => row.target === 'painting')) return appearance;
  return `<section class="box">
    <h2>Choose a painting</h2>
    ${paintingScope(ctx)}
    <fieldset class="lib-group"${winner ? '' : ' data-lib-unsettled'}>
      <legend>${ctx.esc(paintingLabel)} ${winner ? '' : '<span class="badge yellow">Choose one</span>'}</legend>
      <div class="lib-options">${paintings.map(row => `<label class="choice">
        <input type="radio" data-lib-winner name="painting" value="${ctx.esc(row.id)}"
          id="lib-painting-${ctx.esc(row.id)}"${checked(winner === row)}>
        ${artwork(view, row)}
      </label>`).join('')}</div>
    </fieldset>
  </section>${appearance}`;
}

// A version choice must reconcile every source of an exact pin. Never
// rewrite a collection revision or override a mod's exact dependency.
function versionPlan(view, project, version) {
  const { profile, manifest, title, revision, collections } = view;
  const changes = [];
  function incompatible(ref) {
    const pin = ref.project === project ? ref.version : manifest(ref)?.requires[project];
    return pin && pin !== version;
  }
  function reason(ref) {
    const release = title(ref.project) + ' v' + ref.version;
    return ref.project === project ? release
      : release + ' requires ' + title(project) + ' v' + manifest(ref).requires[project];
  }
  const items = [];
  for (const ref of profile.items) {
    if (!incompatible(ref)) items.push(ref);
    else if (ref.project === project) {
      items.push({ project, version });
      changes.push(`Change your ${title(project)} pin from v${ref.version} to v${version}`);
    } else changes.push(`Remove your personal pin · ${reason(ref)}`);
  }
  const kept = [];
  for (const pin of profile.collections) {
    const row = revision(pin);
    const name = collections.get(pin.id)?.title ?? pin.id;
    const required = row?.required.filter(incompatible);
    if (required?.length) {
      changes.push(`Remove the whole ${name} collection (revision ${pin.revision}) · ${required.map(reason).join(', ')}`);
      continue;
    }
    const choices = pin.choices.filter(id => {
      const ref = row?.optional.find(r => r.project === id);
      if (!ref || !incompatible(ref)) return true;
      changes.push(`Turn off the extra in ${name} · ${reason(ref)}`);
      return false;
    });
    kept.push({ ...pin, choices });
  }
  return { items, collections: kept, changes };
}

// A deferred revision leaves its earlier pins in the draft. Reconcile those
// exact requirements with each explicit batch choice before entering review.
export function reconcileUpdates(ctx, draft, choices) {
  const changes = [];
  for (const [id, version] of choices) {
    const plan = versionPlan(inspect(ctx, draft), id, version);
    if (!plan.changes.length) continue;
    changes.push(...plan.changes);
    draft = { ...draft, items: plan.items, collections: plan.collections };
  }
  return { draft, changes };
}

function problems(view) {
  const { ctx: { esc }, result, title, manifest } = view;
  if (!result.issues.length) return '';
  const hudConflicts = conflictingHuds(result.items.map(manifest));
  const versions = new Map();
  for (const ref of result.items) {
    if (!versions.has(ref.project)) versions.set(ref.project, []);
    versions.get(ref.project).push(ref);
  }
  let fixes = '';
  for (const [id, refs] of versions) {
    if (refs.length < 2) continue;
    fixes += `<div class="info full"><h3>${esc(title(id))}</h3>
      ${hudConflicts.has(id) ? '<p>Choose one HUD version first. Each text size requires its exact HUD, even when another size is selected. These changes affect your draft until you save.</p>' : ''}
      ${refs.filter(manifest).map(ref => {
      const { changes } = versionPlan(view, id, ref.version);
      if (!changes.length) return '';
      const row = manifest(ref);
      return `<div class="rowEntry">
        ${isPainting(row) ? artwork(view, row) : ''}
        ${adapterFor(row.capability) ? `<small>${esc(describeSetting(row))}</small>` : ''}
        <ul class="flex">${changes.map(change => `<li>${esc(change)}</li>`).join('')}</ul>
        <button class="smallbtn" data-lib-version="${esc(id)}" value="${esc(ref.version)}"
          aria-label="Use ${esc(title(id))} v${esc(ref.version)} in this draft">Use v${esc(ref.version)}</button>
      </div>`;
    }).join('')}</div>`;
  }
  return `<section class="box"><h2 id="lib-issues" tabindex="-1">Check the releases</h2>
    <div class="callout attn full"><ul>${result.issues.map(error => `<li>${esc(error)}</li>`).join('')}</ul></div>
    ${fixes}<p>Adjust the selections below. Save after every release has a single available version.</p>
  </section>`;
}

function inventory(view) {
  const { ctx: { esc, art, route }, result, projects, title } = view;
  if (!result.items.length) return '';
  const active = new Set(result.active.map(ref => ref.project));
  const byProject = new Map();
  for (const ref of result.items) {
    if (!byProject.has(ref.project)) byProject.set(ref.project, []);
    byProject.get(ref.project).push(ref.version);
  }
  return `<section class="box"><div class="pair full">
    <h2>Included mods</h2>
    ${blocked(result) ? '' : `<span class="small">${active.size} selected · ${byProject.size - active.size} inactive</span>`}
    </div><div class="list">${[...byProject].map(([id, versions]) => {
      const project = projects.get(id);
      const badge = blocked(result) ? '<span class="badge yellow">Under review</span>'
        : active.has(id) ? '<span class="badge green">Selected</span>' : '<span class="badge">Inactive</span>';
      const links = versions.map(version => project?.releases.some(row => row.manifest.version === version)
        ? route === 'review' ? `v${esc(version)}` : `<a href="#project/${esc(id)}/${esc(version)}">v${esc(version)}</a>`
        : `v${esc(version)} unavailable`);
      const cover = project && !isPainting(project.releases[0].manifest)
        ? `<img src="${esc(art(project.art))}" loading="lazy" alt="">` : '';
      const picture = route === 'library' && versions.length === 1 && view.manifest({ project: id, version: versions[0] });
      const setting = versions.length === 1 && view.manifest({ project:id, version:versions[0] });
      return `<article class="rowEntry lib-release">
        ${isPainting(picture) ? paintingThumbnail(view.ctx, picture) : cover}
        <div class="flex column"><div class="row">
          <h4>${esc(title(id))}</h4>${badge}</div>
          <small>${links.join(' · ')}${project ? ' · ' + esc(project.by) : ''}</small>
          ${isTypography(picture) ? `<small>${esc(typographyLabel(picture))}</small>
            <a class="lnk small" href="#typography/${esc(id)}/${esc(picture.version)}">Edit text size</a>` : ''}
          ${adapterFor(setting?.capability) ? `<small>${esc(describeSetting(setting))}</small>
            ${route === 'library' ? `<a class="lnk small" href="#adapters/${esc(id)}/${esc(setting.version)}">Edit setting</a>` : ''}` : ''}
          <div class="lib-paths">${result.providers[id].map(text => `<p>${esc(text)}</p>`).join('')}</div>
        </div></article>`;
    }).join('')}</div></section>`;
}

function sources(view) {
  const { profile, projects, collections, revision, title, manifest, result, ctx: { esc } } = view;
  if (!profile.collections.length && !profile.items.length) return '';
  const requiredHuds = new Set(result.items.map(manifest).filter(isTypography)
    .map(row => Object.keys(row.requires)[0]));
  function remove(group, id, name) {
    return `<button class="smallbtn soft" data-lib-drop="${group}" value="${esc(id)}"
      aria-label="Remove ${esc(name)} from this profile">Remove</button>`;
  }
  const sets = profile.collections.map(pin => {
    const collection = collections.get(pin.id);
    const name = collection?.title ?? pin.id;
    const row = revision(pin);
    const extras = new Map((row?.optional ?? []).map(ref => [ref.project, ref.version]));
    const inactive = reviews.get(profile)?.inactive.has(pin.id);
    for (const id of pin.choices) if (!extras.has(id)) extras.set(id, null);
    return `<article class="rowEntry">
      <div class="column flex"><strong>${esc(name)} · Revision ${esc(pin.revision)}</strong>
        ${collection ? `<small>By ${esc(collection.by)}</small>` : ''}
        ${row?.required.length ? `<small>Required · ${esc(row.required.map(ref => title(ref.project)).join(', '))}</small>` : ''}
        ${emptySelection(row, pin.choices) ? `<div class="callout attn full">No mods selected. Pick an extra, remove this collection or confirm below.
          <label class="lib-extra"><input type="checkbox" id="keep-empty-${esc(pin.id)}" data-lib-inactive="${esc(pin.id)}"${checked(inactive)}>
            Keep ${esc(name)} inactive in this profile</label></div>` : ''}
        ${[...extras].map(([id, version]) => `<label class="lib-extra">
          <input type="checkbox" data-lib-extra="${esc(pin.id)}" id="lib-extra-${esc(pin.id)}.${esc(id)}"
            value="${esc(id)}"${checked(pin.choices.includes(id))}>
          <span>${esc(title(id))} <small>${version ? '· Optional · v' + esc(version) : '· Unavailable'}</small></span></label>`).join('')}
      </div>${remove('collections', pin.id, name)}
    </article>`;
  });
  const pins = profile.items.map(ref => {
    const releases = projects.get(ref.project)?.releases.map(row => row.manifest.version) ?? [];
    const name = title(ref.project);
    const row = manifest(ref);
    const [[hud, needed] = []] = isTypography(row) ? Object.entries(row.requires) : [];
    const versions = releases.includes(ref.version) ? releases : [ref.version, ...releases];
    return `<article class="rowEntry">
      <div class="column flex"><strong>${esc(name)}</strong>
        <small>Personal pin${versions.length > 1 ? '' : ' · v' + esc(ref.version)}</small>
        ${hud ? `<small>Requires ${esc(title(hud))} v${esc(needed)}</small>` : ''}
        ${requiredHuds.has(ref.project) ? '<small>This HUD stays selected if you remove the text size.</small>' : ''}
      </div>
      ${versions.length > 1 ? `<select class="selector" data-lib-pin="${esc(ref.project)}" id="lib-pin-${esc(ref.project)}"
        aria-label="Version of ${esc(name)}">${versions.sort((a, b) => compareVersions(b, a)).map(version =>
          `<option value="${esc(version)}"${version === ref.version ? ' selected' : ''}>v${esc(version)}${releases.includes(version) ? '' : ' unavailable'}</option>`).join('')}</select>` : ''}
      ${remove('items', ref.project, name)}
    </article>`;
  });
  return `<section class="box"><h2 tabindex="-1" id="lib-sources">Your selections</h2>
    <p>Removing a pin keeps any copy required by another selection.</p>
    <div class="list">${sets.join('')}${pins.join('')}</div></section>`;
}

function changeSummary(view, before, original, isNew) {
  const { profile, result, title, ctx: { esc }, collections } = view;
  const lines = [];
  function line(label, values) {
    if (values.length) lines.push(`<div><dt>${esc(label)}</dt><dd>${esc(values.join(', '))}</dd></div>`);
  }
  function selections(rows, old, key, label) {
    const previous = new Map(old.map(pin => [key(pin), pin]));
    const added = [], updated = [];
    for (const pin of rows) {
      const id = key(pin), prior = previous.get(id);
      if (!prior) added.push(label(pin));
      else if (pin.revision !== prior.revision || pin.version !== prior.version)
        updated.push(`${label(prior)} → ${pin.revision ? 'r' + pin.revision : pin.version}`);
      previous.delete(id);
    }
    line('Added', added);
    line('Changed', updated);
    line(isNew ? 'Left out' : 'Removed', [...previous.values()].map(label));
  }
  selections(profile.collections, original?.collections ?? [], pin => pin.id,
    pin => `${collections.get(pin.id)?.title ?? pin.id} r${pin.revision}`);
  for (const pin of profile.collections) {
    const prior = original?.collections.find(row => row.id === pin.id);
    const label = collections.get(pin.id)?.title ?? pin.id;
    const added = pin.choices.filter(id => !prior?.choices.includes(id));
    const removed = (prior?.choices ?? []).filter(id => !pin.choices.includes(id));
    const required = new Set(view.revision(pin)?.required.map(ref => ref.project));
    const kept = new Set(result.items.map(ref => ref.project));
    line(`${label} · Extras on`, added.map(title));
    line(`${label} · Now required`, removed.filter(id => required.has(id)).map(title));
    line(`${label} · Extras off`, removed.filter(id => !required.has(id)).map(id =>
      title(id) + (kept.has(id) ? ' (still included by another selection)' : '')));
  }
  if (!result.issues.length) {
    selections(result.items, before?.items ?? [], ref => ref.project, ref => `${title(ref.project)} ${ref.version}`);
    // A changed personal pin can leave the actual release untouched.
    const pins = new Set(profile.items.map(ref => ref.project));
    const priorPins = new Set(original?.items.map(ref => ref.project));
    const priorItems = new Set(before?.items.map(ref => ref.project));
    const items = new Set(result.items.map(ref => ref.project));
    line('Pinned', [...pins].filter(id => !priorPins.has(id) && priorItems.has(id)).map(title));
    line('Unpinned', [...priorPins].filter(id => !pins.has(id) && items.has(id)).map(title));
  }
  if (!blocked(result)) {
    const used = new Set(result.active.map(ref => ref.project));
    const prior = new Set(before?.active.map(ref => ref.project));
    line('Now used', result.active.filter(ref => !prior.has(ref.project) &&
      before?.items.some(item => item.project === ref.project)).map(ref => title(ref.project)));
    line('Inactive', result.items.filter(ref => !used.has(ref.project)).map(ref => title(ref.project)));
    const past = new Map((before?.effects || []).map(effect => [effect.target, effect]));
    for (const effect of result.effects) {
      const previous = past.get(effect.target);
      if (previous?.record.join('.') !== effect.record.join('.')) line(targetLabel(effect.target),
        [`${previous ? selection(previous).choice.label : 'Original'} → ${selection(effect).choice.label}`]);
      past.delete(effect.target);
    }
    if (!before || !blocked(before)) line('Return to original', [...past.keys()].map(targetLabel));
  }
  if (lines.length) return `<dl class="lib-changes">${lines.join('')}</dl>`;
  return blocked(result) ? '' : '<p>Same releases and settings.</p>';
}

const stockName = 'Original settings';
const pendingName = boot => boot.pendingStock ? stockName : boot.pendingName ?? boot.pending;
const previousName = boot => boot.previousStock ? stockName : boot.previousName ?? boot.previous;
const canStage = boot => boot.mode !== 'none' && boot.available && !!boot.binding;
const webMode = boot => boot.mode === 'solo' ? 'Web Solo' : boot.mode === 'multi' ? 'Web Multi' : 'Web Client';

function stageBlocker(boot, result) {
  if (blocked(result)) return 'Resolve the choices to apply this setup.';
  if (!result.active.length) return 'Save this profile, then add a mod. You can restore the original settings from your library.';
  if (!canStage(boot)) return boot.reason || 'Open a supported Web Client build through your local gateway to apply mods.';
  const missing = [];
  if (result.hud.length && !boot.supportsHud) missing.push('HUD mods');
  if (result.typography && !boot.supportsTypography) missing.push('vitals text size');
  if (result.painting && !boot.supportsPainting) missing.push('paintings');
  if (result.palette && !boot.supportsPalette) missing.push('palettes');
  for (const effect of result.effects)
    if (!adapterAvailable(boot, effect)) missing.push(targetLabel(effect.target));
  if (missing.length) return `This build doesn’t support ${missing.join(' or ')}. You can still save the profile.`;
  return '';
}

function review(ctx) {
  const { state, draft, esc, icon } = ctx;
  if (!draft) return `<section class="box"><h1>Nothing to review</h1>
    <p>Choose a profile or add a mod to begin.</p>${ctx.link('library', 'Open my library')}</section>`;
  const view = inspectDraft(ctx);
  const { result } = view, { boot } = state;
  const saved = state.profiles.find(row => row.id === draft.id);
  const editing = reviewState(draft, saved);
  const concurrentEdit = editing.original !== stable(saved ?? null);
  const noSpace = !saved && state.profiles.length >= 64;
  const pendingEmpty = draft.collections.find(pin => emptySelection(view.revision(pin), pin.choices) && !editing.inactive.has(pin.id));
  const original = saved ?? selected(state);
  const before = original && resolveProfile(state.catalog, original);
  const compare = before && (blocked(before) || (before.active.length && !sameReleases(before.active, result.active)));
  const paintings = result.items.filter(ref => isPainting(view.manifest(ref)));
  const showFrameNote = (paintings.length || before?.painting) && (result.issues.length || paintings.length < 2);
  const cannotSave = blocked(result) || pendingEmpty || concurrentEdit || noSpace;
  const reason = concurrentEdit ? 'The saved profile changed elsewhere. Keep your edits in a separate copy.'
    : noSpace ? 'All 64 profile slots are in use. Free a slot in your library and return to this review.'
    : pendingEmpty ? 'Decide how to handle the empty collection before saving.' : stageBlocker(boot, result);
  const explanation = saved ? `Saving updates ${esc(saved.name)} in your library.` :
    'Saving creates a separate profile. Your other profiles stay unchanged.';
  return `<header class="lead">
      <div class="pair full"><h1>Review profile</h1><a class="smallbtn soft" href="#library" data-review-discard>Discard changes</a></div>
      ${editing.notice ? `<p class="callout attn full" role="status">${esc(editing.notice)}</p>` : ''}
      <p>${explanation} Current game sessions keep their existing setup.</p>
    </header>
    <div class="split lib-review">
      <div class="stack">
        ${problems(view)}
        ${choices(view)}
        <section class="box">
          <h2>Setup preview</h2>
          <div class="lib-comparison full">
            ${compare ? sample(view, before, original.name + ' · Saved') : ''}
            ${sample(view, result, compare ? 'Proposed' : 'This profile')}
          </div>
          ${showFrameNote ? paintingScope(ctx) : ''}
          ${result.palette || before?.palette ? '<small>Each palette row shows the seven interface colors and the highlight value.</small>' : ''}
        </section>
        ${sources(view)}
      </div>
      <aside class="stack lib-review-side">
        <section class="box lib-plan">
          <div class="eyebrow">${icon('user')}${saved ? 'Edit profile' : 'New profile'}</div>
          <label class="field">Profile name
            <input type="text" id="lib-name" value="${esc(draft.name)}" required maxlength="128" autocomplete="off" aria-describedby="lib-name-hint">
          </label>
          <small id="lib-name-hint">Up to 64 characters</small>
          ${changeSummary(view, before, original, !saved)}
          ${blocked(result) || pendingEmpty ? `<div class="callout attn full column" role="status">Resolve the highlighted choices before saving.
            <button class="smallbtn" data-lib-action="resolve">${result.issues.length ? 'Check releases' : 'Review choices'}</button>
          </div>` : ''}
          <button class="btn full${reason ? ' primary' : ''}" data-lib-action="profile"${disabled(cannotSave)}>
            ${icon('save')} Save profile</button>
          ${saved || concurrentEdit ? `<button class="smallbtn soft full" data-lib-action="copy"${disabled(state.profiles.length >= 64)}>Keep the original and edit a copy</button>` : ''}
          ${noSpace || concurrentEdit ? ctx.link('library', 'Open library', 'smallbtn soft') : ''}
          <hr>
          <div class="eyebrow">${icon('monitor')}${webMode(boot)}</div>
          <p>${reason ? esc(reason) : 'After your last game session ends, restart the gateway to load this setup.'}</p>
          ${boot.changed ? `<div class="callout attn full">Saving alone keeps ${esc(pendingName(boot))} pending.
            Applying replaces that request.</div>` : ''}
          <button class="btn primary full" data-lib-action="stage"${disabled(reason)}>Save and apply on next gateway restart</button>
          <div class="callout error full" role="alert" data-lib-error hidden></div>
        </section>
      </aside>
      ${inventory(view)}
    </div>`;
}

function snapshotDetails(ctx, slot) {
  const { state, esc } = ctx;
  const snapshot = state.boot.snapshots?.[slot];
  if (!snapshot) return '';
  const { profile, currentBuild } = snapshot;
  const current = state.profiles.find(row => row.id === profile.id);
  const view = inspect(ctx, profile);
  const saved = current ? stable(current) === stable(profile) ? 'Matches the saved profile.' :
    'Differs from the saved profile.' : 'The original profile is no longer in the library.';
  const used = new Set(view.result.active.map(ref => ref.project));
  const rows = [
    ...profile.collections.map(pin => `${view.collections.get(pin.id)?.title ?? pin.id} · revision ${pin.revision} · extras ${pin.choices.map(view.title).join(', ') || 'none'}`),
    ...view.result.items.map(ref => `${view.title(ref.project)} · v${ref.version}${!blocked(view.result) && !used.has(ref.project) ? ' · Inactive' : ''}`),
    ...(view.result.typography ? [typographyLabel(view.result.typography)] : []),
    ...view.result.effects.map(describeSetting),
    ...Object.entries(profile.winners).map(([target, id]) => `${targetLabel(target)} · ${view.title(id)}`)
  ];
  return `<details class="full wrap">
    <summary>View saved choices · ${esc(snapshot.generation.slice(0, 8))}</summary>
    <p>${saved} ${currentBuild ? '' : 'Review a copy for your current build and installation.'}</p>
    <ul>${rows.map(row => `<li>${esc(row)}</li>`).join('')}</ul>
    ${view.result.issues.map(issue => `<p class="warm">${esc(issue)}</p>`).join('')}
    ${state.profiles.length >= 64 ? '<p>Free a profile slot to review a copy.</p>' :
      `<button class="smallbtn soft" data-lib-action="snapshot" value="${slot}">Review as a new profile</button>`}
  </details>`;
}

function launchLayouts(boot) {
  const labels = { 2: 'requested size', 3: 'original size', 4: 'smaller enlargement' };
  const observed = (boot.launchLayouts ?? []).filter(code => [2, 3, 4].includes(code)).map(code => labels[code]);
  if (!observed.length) return '';
  return `<small>At startup this gateway reported ${observed.join(' · ')} for health and action.
    Each view adjusts as space changes.</small>`;
}

function launchEffects({ esc }, boot) {
  const rows = boot.launchEffects ?? [];
  const failed = rows.filter(row => row.failed).length;
  const painting = boot.paintingFailed ?
    '<p class="callout attn full">The gallery painting became unavailable after startup. Check the original game files before restarting.</p>' : '';
  if (!rows.length) return painting;
  function label(row) {
    if (row.failed) return row.state === 2 ? 'Use and failure both reported' : 'Failed after startup';
    return row.state === 2 ? 'Applied' : row.state === 3 ? 'Ready · awaiting use' : 'No receipt yet';
  }
  return `${painting}<details class="full wrap">
    <summary>Client setting receipts · ${rows.length}${failed ? ` · <span class="warm">${failed} failed</span>` : ''}</summary>
    <ul>${rows.map(row => `<li${row.failed ? ' class="warm"' : ''}>${esc(row.title)} · ${label(row)}</li>`).join('')}</ul>
    <small>Applied means at least one view used the setting. Some settings wait for a matching view, file or sound.</small>
    ${failed ? '<p>Reports include all views on this gateway. Check the affected settings and original files before restarting.</p>' : ''}
  </details>`;
}

function gateway(ctx) {
  const { state: { boot }, esc, icon } = ctx;
  const pending = boot.changed && pendingName(boot);
  const previous = previousName(boot);
  const canDisable = boot.mode !== 'none' && !boot.pendingStock && (boot.active || boot.pending || boot.approved);
  const restart = boot.mode === 'multi' ? 'Close every game view before restarting the gateway.' :
    'Finish your session before restarting the gateway.';
  return `<section class="box">
    <div class="eyebrow">${icon('monitor')}${webMode(boot)}</div>
    <h2>Gateway setup</h2>
    <div class="column">
      <small>Last accepted setup</small>
      <strong>${esc(boot.active ? boot.activeName ?? boot.active : stockName)}</strong>
      ${snapshotDetails(ctx, 'active')}
      ${launchLayouts(boot)}
      ${launchEffects(ctx, boot)}
    </div>
    ${boot.needsReview ? '<div class="callout attn full">The game folder or build changed. Review the profile again or return to the original settings.</div>' : ''}
    ${boot.restartRequired ? `<div class="callout attn full">Restart required. This gateway still has the earlier
      request for ${esc(boot.runningName ?? boot.running)}. ${restart}</div>` : ''}
    ${!canStage(boot) && boot.reason ? `<p>${esc(boot.reason)}</p>` : ''}
    ${pending ? `<div class="callout full">
      <div class="column">
        <small>${boot.starting ? 'Waiting for client confirmation' : 'Next gateway restart'}</small>
        <strong>${esc(pending)}</strong>
        ${snapshotDetails(ctx, 'next')}
        ${boot.starting ? 'The Web Client must confirm the setup before the gateway accepts it.' : restart}
        <button class="smallbtn" data-lib-action="cancel">Cancel pending change</button>
      </div>
    </div>` : boot.restartRequired ? '' : '<p>Editing or switching profiles leaves the gateway setup unchanged.</p>'}
    ${previous && boot.mode !== 'none' ? `<div class="column full">
      <small>Previous setup · ${esc(previous)}</small>
      ${snapshotDetails(ctx, 'previous')}
      ${!boot.previousStock && canStage(boot) && boot.snapshots?.previous?.currentBuild !== false ? `<button class="smallbtn" data-lib-action="restore">${icon('refresh')} Restore on next restart</button>` : ''}
      ${!boot.changed ? '<button class="smallbtn soft" data-lib-action="forgetPrevious">Forget previous</button>'
        : '<small>Finish or cancel the pending change before forgetting this setup.</small>'}
    </div>` : ''}
    ${canDisable ? `<button class="smallbtn soft" data-lib-action="disable">
      Restore original settings on next restart</button>` : ''}
    ${pending && (previous || canDisable) ? '<small>Choosing a different setup replaces the pending request.</small>' : ''}
  </section>`;
}

function profiles(ctx) {
  const { state, esc, icon, link } = ctx;
  const current = selected(state);
  const view = current && inspect(ctx, current);
  const others = state.profiles.filter(row => row !== current);
  const removed = lastRemoved.get(ctx.root);
  const full = state.profiles.length >= 64;
  const recovery = removed && recoveryProfile(state, removed);
  return `<div class="callout error full" role="alert" data-lib-error hidden></div>
    ${removed ? `<div class="callout pair full tight" role="status"><span>Removed ${esc(removed.name)}.</span>
      <div class="row"><button class="smallbtn" data-lib-action="undo"${disabled(full)}>${recovery.name === removed.name ? 'Undo' : 'Restore as ' + esc(recovery.name)}</button>
        <button class="smallbtn soft" data-lib-action="dismiss">Dismiss</button></div>
    </div>` : ''}
    <div class="split topGap lib-profiles">
      <div class="stack">
        ${current ? `<section class="box lib-profile">
          <div class="pair full">
            <div class="column"><span class="eyebrow">${icon('user')} Editing profile</span><h2 tabindex="-1" id="lib-profile-title">${esc(current.name)}</h2></div>
            <div class="actions">
              <button class="smallbtn" data-lib-action="copy"${disabled(full)}>Make a copy</button>
              <button class="smallbtn primary" data-lib-action="edit">${icon('pencil')} Edit and review</button>
            </div>
          </div>
          ${view.result.active.length ? `<div class="lib-look full">
            ${sample(view, view.result, 'Saved setup')}
            <div class="column">
              <a href="#share/${esc(current.id)}" class="btn">${icon('link')} Share this setup</a>
              ${link('compose/from/' + current.id, 'Create a collection', 'smallbtn soft')}
            </div></div>`
            : blocked(view.result) ? '<div class="callout attn full">Review this profile to resolve missing releases or competing choices.</div>'
            : '<p>Add a HUD mod or try a collection to get started.</p>'}
          ${view.result.painting ? paintingScope(ctx) : ''}
          ${current.collections.length ? `<div class="list">${current.collections.map(pin => {
            const item = view.collections.get(pin.id);
            return `<div class="rowEntry"><div class="column flex">
              <strong>${esc(item?.title ?? pin.id)}</strong>
              <small>Revision ${esc(pin.revision)}${item ? ' · ' + esc(item.by) : ''}</small></div>
              ${view.revision(pin) ? link(`collection/${pin.id}/${pin.revision}`, 'View collection', 'smallbtn') : ''}
            </div>`;
          }).join('')}</div>` : ''}
          <div class="actions">${link('discover', 'Browse mods', view.result.items.length ? 'smallbtn' : 'btn primary')}
            ${link('collections', 'Browse collections', 'smallbtn soft')}
            ${link('adapters', 'Client adapters', 'smallbtn soft')}
            ${view.result.painting ? '' : link('tools/painting', 'Painting Studio', 'smallbtn soft')}</div>
          ${current.id !== 'main' ? `<details><summary>Remove profile</summary>
            <p>Remove ${esc(current.name)} from the library? The editor returns to your main profile. Gateway snapshots stay intact.</p>
            <button class="smallbtn" data-lib-action="remove" value="${esc(current.id)}">Remove this profile</button>
          </details>` : ''}
        </section>` : '<section class="box"><h2>Choose a profile to edit</h2></section>'}
      </div>
      <aside class="stack">
        ${gateway(ctx)}
        <section class="box">
          <div class="pair full"><h3>Profiles</h3>
            <button class="smallbtn" data-lib-action="new"${disabled(full)}>${icon('plus')} New profile</button></div>
          ${full ? '<p class="callout attn">All 64 profile slots are in use. Remove an unused profile to make room.</p>' : ''}
          ${others.length ? `<p>Choose where to add mods and collections.</p>
            <div class="list">${others.map(row => `<div class="rowEntry">
              <strong class="flex">${esc(row.name)}</strong>
              <button class="smallbtn" data-lib-action="select" value="${esc(row.id)}"
                aria-label="Switch editor to ${esc(row.name)}">Switch editor</button></div>`).join('')}</div>`
            : '<p>Try a different setup in a separate profile.</p>'}
        </section>
      </aside>
      ${view ? inventory(view) : ''}
    </div>`;
}

const catalogLimit = 2 * 1024 * 1024;

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function catalogWarning({ state, esc }) {
  if (!state.catalogWarning || state.mode !== 'local') return '';
  return `<aside class="callout attn lib-warning" role="alert">
    <strong>Catalog needs attention.</strong> ${esc(state.catalogWarning)}
    Review affected listings under <a href="#library/imports">Local imports</a>. You can still export backups.
    <a href="#updates">Open updates</a>
  </aside>`;
}

function localEntries(state) {
  const projects = new Set(state.localIds);
  const collections = new Set(state.localCollectionIds);
  return [
    ...state.catalog.collections.filter(item => collections.has(item.id)).map(item => ({ kind: 'collection', item })),
    ...state.catalog.projects.filter(item => projects.has(item.id)).map(item => ({ kind: 'project', item })),
    ...(state.unavailable ?? [])
  ];
}

// Explain visible dependencies in advance. The gateway also checks private
// snapshots in both modes, which may differ from the current editor.
function usedImports(state) {
  const used = new Map();
  function remember(key, group, id, reference) {
    if (!used.has(key)) used.set(key, new Map());
    const groups = used.get(key);
    if (!groups.has(group)) groups.set(group, new Map());
    groups.get(group).set(id, reference);
  }
  for (const profile of state.profiles) {
    const held = key => remember(key, 'Profiles', profile.id, { label: profile.name, profile: profile.id });
    for (const pin of profile.collections) held('collection/' + pin.id);
    for (const ref of profile.items) held('project/' + ref.project);
    for (const id of Object.values(profile.winners)) held('project/' + id);
  }
  for (const { kind, item, reason } of localEntries(state)) {
    if (kind === 'collection') {
      for (const rev of item.revisions) {
        const path = 'collection/' + item.id + '/' + rev.revision;
        for (const ref of [...rev.required, ...rev.optional])
          remember('project/' + ref.project, 'Collections', path, { label: item.title + ' · r' + rev.revision, path: !reason && path });
      }
    } else {
      for (const { manifest } of item.releases) {
        const path = 'project/' + item.id + '/' + manifest.version;
        for (const id of Object.keys(manifest.requires))
          remember('project/' + id, 'Dependent projects', path, { label: item.title + ' · v' + manifest.version, path: !reason && path });
      }
    }
  }
  for (const snapshot of state.snapshotUses ?? []) {
    for (const key of snapshot.keys) remember(key, 'Gateway setups', snapshot.label, { label: snapshot.label });
  }
  return used;
}

function blockers(ctx, groups) {
  if (!groups) return '';
  const count = [...groups.values()].reduce((sum, rows) => sum + rows.size, 0);
  const link = ref => ref.path ? ctx.link(ref.path, ref.label, 'lnk')
    : ref.profile ? `<button class="lnk" data-lib-action="inspectProfile" value="${ctx.esc(ref.profile)}">${ctx.esc(ref.label)}</button>`
    : ctx.esc(ref.label);
  return `<details class="wrap"><summary>In use · ${count} ${count === 1 ? 'reference' : 'references'}</summary>
    ${[...groups].map(([label, rows]) => `<h4>${ctx.esc(label)}</h4>
      <ul>${[...rows.values()].map(ref => `<li>${link(ref)}</li>`).join('')}</ul>`).join('')}</details>`;
}

function localImports(ctx) {
  const { state, esc, icon } = ctx;
  const entries = localEntries(state);
  const used = entries.length ? usedImports(state) : null;
  const { catalogBytes, localBytes } = state;
  const storage = Number.isSafeInteger(catalogBytes) && Number.isSafeInteger(localBytes)
    ? `<section class="box">
        <h3>Catalog space</h3>
        <meter class="full" min="0" max="${catalogLimit}" value="${catalogBytes}" aria-label="Catalog space used"></meter>
        <strong>${size(catalogBytes)} of 2 MiB ${state.unavailable?.length ? 'visible' : 'used'}</strong>
        <small>${state.unavailable?.length ? 'Hidden imports excluded above.' :
          size(Math.max(0, catalogLimit - catalogBytes)) + ' available.'} About ${size(localBytes)} in local imports.</small>
        <p>The limit includes the shared catalog. Removing a profile alone leaves the imported releases here.</p>
      </section>` : '';
  return `<div class="callout error full" role="alert" data-lib-error hidden></div>
    <div class="split topGap">
      <section class="box">
        <h2 tabindex="-1" id="lib-imports">Local imports</h2>
        ${state.deferred?.length ? `<details class="callout attn full" open><summary>Deferred public listings · ${state.deferred.length}</summary>
          <p>Your local releases keep their original IDs. To use a deferred public listing, back up the conflicting import, review its references and remove it when ready.</p>
          <ul>${state.deferred.map(row => `<li>${esc(row.title)} · ${esc(row.kind)} <code>${esc(row.id)}</code> · ${esc(row.reason)}</li>`).join('')}</ul>
        </details>` : ''}
        ${entries.length ? `<p>Export a backup before removing an import. The gateway protects releases used by profiles,
            dependencies and current, pending or previous setups in Solo and Multi.</p>
          <div class="list">${entries.map(({ kind, item, reason }) => {
            const project = kind === 'project';
            const painting = project && isPainting(item.releases[0].manifest);
            const count = project ? item.releases.length : item.revisions.length;
            const bytes = new Blob([JSON.stringify(item)]).size;
            const source = used.get(kind + '/' + item.id);
            const backup = painting ? 'Export with artwork' : 'Export JSON';
            return `<article class="lib-import">
              <div class="column"><h3>${reason ? esc(item.title) : `<a class="featureTitle" href="#${kind}/${esc(item.id)}">${esc(item.title)}</a>`}</h3>
                <small><code>${esc(item.id)}</code></small>
                ${reason ? `<p class="warm">Unavailable · ${esc(reason)}</p>` : ''}
                <small>By ${esc(item.by)} · ${count} ${project ? 'release' : 'revision'}${count === 1 ? '' : 's'} · ${size(bytes)}</small>
                ${blockers(ctx, source)}
                <small>${painting ? 'This backup includes the artwork for every release. Keep it private unless you have permission to share it.'
                  : project ? 'The backup includes all releases of this project.'
                  : 'The backup lists all revisions. Export the referenced local projects separately.'}</small>
              </div>
              <div class="actions">
                <button class="smallbtn" data-lib-action="exportImport" data-lib-kind="${kind}" value="${esc(item.id)}"
                  aria-label="${backup} · ${esc(item.title)}">${icon('download')} ${backup}</button>
                <button class="smallbtn soft" data-lib-action="removeImport" data-lib-kind="${kind}" value="${esc(item.id)}"
                  aria-label="Remove local ${kind} · ${esc(item.title)}"${disabled(source)}>Remove</button>
              </div>
            </article>`;
          }).join('')}</div>` : '<p>No imported projects or collections on this gateway.</p>'}
      </section>
      <aside class="stack">${storage}${gateway(ctx)}</aside>
    </div>`;
}

async function exportImport(ctx, kind, item) {
  const data = kind === 'project' ? validateProject(item) : validateCollectionExportShape({
    kind: 'outpost-collection', schema: 1, collection: item,
    revision: Math.max(...item.revisions.map(pin => pin.revision)), choices: []
  });
  await ctx.save(`outpost-${kind}-${item.id}.json`, data);
  ctx.notify('Download requested. Check the backup before removing the import.');
}

function confirmRemoval(page, label, message, action) {
  const dialog = page.querySelector('#lib-confirm');
  dialog.querySelector('h2').textContent = label;
  dialog.querySelector('p').textContent = message;
  dialog.querySelector('[value="confirm"]').textContent = action;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close',
    () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}

function browserCover(ctx, row) {
  const { kind, item, manifest } = row;
  if (kind === 'preview') return previewCover(ctx, item);
  if (isPainting(manifest)) return paintingThumbnail(ctx, manifest);
  const picture = kind === 'feature' ? shipPoster(ctx, item) : captureCover(ctx, kind, item, false);
  return picture || `<img loading="lazy" src="${ctx.esc(ctx.art(item.art))}" alt="">`;
}

function browserCard(ctx, key, following) {
  const { shelf, state, esc, icon } = ctx;
  const row = shelf.listings.get(key);
  const label = row?.item.title || key;
  const change = shelf.changes.get(key);
  const action = (follow, remove) => {
    const on = state[follow ? 'following' : 'saved'].includes(key);
    const verb = follow ? on ? 'Unfollow' : 'Follow' : on ? 'Remove from saved' : 'Save';
    const caption = remove || !on ? verb : follow ? 'Following' : 'Saved';
    return `<button type="button" class="smallbtn lib-shelf-action ${follow && on && !remove ? 'following' : 'soft'}"
      data-${follow ? 'follow' : 'bookmark'}="${esc(key)}"${remove ? ' data-remove' : ''}
      aria-label="${verb} · ${esc(label)}" aria-pressed="${on}">
      ${icon(remove ? 'close' : follow ? on ? 'check' : 'plus' : 'save')}${caption}</button>`;
  };
  return `<article class="tile catalog-tile wrap lib-browser-card">
    ${row ? `<div class="photo">${browserCover(ctx, row)}
      <span class="tag">${esc(row.label)}</span></div>` : ''}
    <div class="detail">
      ${change ? `<span class="badge yellow">${esc(change)}</span>` : ''}
      ${row ? `<h3><a href="#${esc(key)}">${esc(label)}</a></h3>
        <small>By ${esc(row.item.by)}</small>
        ${adapterFor(row.manifest?.capability) ? `<small>${esc(describeSetting(row.manifest))}</small>` : ''}
        <p>${esc(change ? row.notes : row.item.description)}</p>`
        : `<h3>${esc(label)}</h3><p>This listing is missing from the current catalog.</p>${successorOffer(ctx, key)}`}
      <div class="card-bottom">
        ${row ? action(!following, false) : ''}
        ${action(following, true)}
      </div>
    </div>
  </article>`;
}

export function followedUpdates(ctx) {
  const { esc, shelf, link, state, icon } = ctx;
  const changed = state.following.filter(key => shelf.changes.has(key));
  return `<section class="box lib-followed">
    <div class="pair full">
      <h2>Following${changed.length ? ' · ' + changed.length + ' changed' : ''}</h2>
      ${link('library/following', 'View all · ' + state.following.length, 'smallbtn soft')}
    </div>
    ${changed.length ? `<div class="list">${changed.map(key => {
      const row = shelf.listings.get(key);
      return `<article class="rowEntry wrap">
        ${row ? `<div class="photo">${browserCover(ctx, row)}</div>` : ''}
        <div class="info flex">
          <span class="badge yellow">${esc(shelf.changes.get(key))}</span>
          ${row ? `<h3><a class="featureTitle" href="#${esc(key)}">${esc(row.item.title)}</a></h3>
            <p>${esc(row.notes)}</p>` : `<h3>${esc(key)}</h3><p>This listing is unavailable.</p>${successorOffer(ctx, key)}`}
        </div>
        <button type="button" class="smallbtn soft" data-acknowledge="${esc(key)}"
          aria-label="Mark as read · ${esc(row?.item.title || key)}">${icon('check')}Mark as read</button>
      </article>`;
    }).join('')}</div>` : state.following.length ? '<p>No changes to the listings you follow in this catalog.</p>'
      : `<p>Follow a listing to see new versions, collection revisions and preview changes here.</p>
        ${link('discover', 'Find mods', 'btn primary')}`}
  </section>`;
}

function browserLibrary(ctx) {
  const { state, route, icon, link, shelf } = ctx;
  const following = route === 'library/following';
  const keys = following ? state.following : state.saved;
  const tab = (path, active, label) =>
    `<a class="chip${active ? ' on' : ''}" href="#library/${path}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<div class="lib-page wrap">
    <header class="lead">
      <div class="pair full">
        <h1>My library</h1>
        <div class="actions">
          <a class="btn soft" href="#open">${icon('download')} Open a setup</a>
          <a class="btn${shelf.changes.size ? ' primary' : ''}" href="#updates">${icon('refresh')}
            ${shelf.changes.size ? 'Changes · ' + shelf.changes.size : 'Updates'}</a>
        </div>
      </div>
      <p>Saved and followed listings stay in this browser. Open Mods in your Web Client to manage profiles and play.</p>
      ${browserNotice(ctx)}
      <nav class="filters lib-tabs" aria-label="My library">
        ${tab('saved', !following, 'Saved · ' + state.saved.length)}
        ${tab('following', following, 'Following · ' + state.following.length)}
      </nav>
    </header>
    ${keys.length ? `<div class="cards lib-browser-grid">${keys.map(key => browserCard(ctx, key, following)).join('')}</div>`
      : `<section class="box topGap">
        <h2>${following ? 'Follow your favorite mods' : 'Save a mod for later'}</h2>
        <p>${following ? 'Select Follow on a listing to track new releases and changes in Updates.'
          : 'Choose Save on a mod, preview or collection to keep it here.'}</p>
        <div class="actions">${link('discover', 'Browse mods', 'btn primary')}${link('collections', 'Explore collections')}</div>
      </section>`}
  </div>`;
}

function shelf(ctx, tab) {
  const { state, esc, art } = ctx;
  const following = tab === 'following';
  const entries = state[tab];
  const groups = { project: state.catalog.projects, collection: state.catalog.collections, feature: state.catalog.features };
  const label = following ? 'Unfollow' : 'Remove from saved';
  return `<div class="callout error full" role="alert" data-lib-error hidden></div>
    <p class="tight">${following ? 'Revisit projects you follow and check their latest releases.' :
      'Saved listings are bookmarks. Adding one to a profile keeps its bookmark here.'}</p>
    ${entries.length ? `<div class="cards">${entries.map(key => {
      const [kind, id] = key.split('/');
      const entry = Object.hasOwn(groups, kind) ? groups[kind].find(item => item.id === id) : null;
      const latest = entry?.releases?.reduce((a, b) =>
        compareVersions(a.manifest.version, b.manifest.version) > 0 ? a : b).manifest;
      const version = latest ? 'v' + latest.version : entry?.revisions
        ? 'Revision ' + Math.max(...entry.revisions.map(pin => pin.revision)) : entry?.delivery ? 'Client files and server kit' : 'Source project';
      return `<article class="tile catalog-tile">
        ${entry ? `<div class="photo">${isPainting(latest) ? paintingThumbnail(ctx, latest)
          : `<img loading="lazy" src="${esc(art(entry.art))}" alt="">`}</div>` : ''}
        <div class="detail">
          ${entry ? `<h3><a href="#${esc(key)}">${esc(entry.title)}</a></h3>
            <small>By ${esc(entry.by)} · ${esc(version)}</small>
            ${adapterFor(latest?.capability) ? `<small>${esc(describeSetting(latest))}</small>` : ''}
            <p>${esc(entry.description)}</p>`
            : `<h3>${esc(key)}</h3><p>This listing is unavailable.</p>`}
          ${state.mode === 'local' ? `<div class="card-bottom"><button type="button" class="smallbtn soft lib-shelf-action"
            data-${following ? 'follow' : 'bookmark'}="${esc(key)}" data-remove aria-pressed="true"
            aria-label="${label} · ${esc(entry?.title ?? key)}">${label}</button></div>` : ''}
        </div>
      </article>`;
    }).join('')}</div>` : `<section class="box topGap"><h2>${following ? 'No follows yet' : 'No saved listings yet'}</h2>
      ${ctx.link('discover', 'Browse mods', 'btn primary')}</section>`}`;
}

export function renderLibrary(ctx) {
  if (ctx.shelf) return browserLibrary(ctx);
  const { state, icon, route, link } = ctx;
  const local = state.mode === 'local';
  const tab = route.split('/')[1];
  const tabs = [['library', 'Profiles'], ['library/saved', `Saved · ${state.saved.length}`],
    ['library/following', `Following · ${state.following.length}`]];
  if (local) tabs.push(['library/imports', 'Local imports']);
  const intro = `<section class="box topGap"><h2>Profiles live in your Web Client</h2>
    <p>Build or open a collection here. Save its file, then open it in Mods on your local gateway to review and apply it.</p>
    <div class="actions">${link('collections', 'Browse collections', 'btn primary')}${link('compose', 'New collection')}</div>
  </section>`;
  if (local && route === 'review') return `<div class="lib-page wrap">${catalogWarning(ctx)}${review(ctx)}</div>`;
  const content = tab === 'saved' || tab === 'following' ? shelf(ctx, tab)
    : !local ? intro : tab === 'imports' ? localImports(ctx) : profiles(ctx);
  return `<div class="lib-page wrap">
    <header class="lead">
      <div class="pair full"><h1>My library</h1><div class="actions">
        <a class="btn" href="#open">${icon('download')} Open a setup</a>
        ${link('updates', 'Updates', 'btn soft')}
      </div></div>
      <nav class="filters lib-tabs" aria-label="My library">${tabs.map(([path, label]) =>
        `<a class="chip${path === route ? ' on' : ''}" href="#${path}"${path === route ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    </header>
    ${catalogWarning(ctx)}
    ${content}
    ${local ? `<dialog id="lib-confirm" aria-labelledby="lib-confirm-title" aria-describedby="lib-confirm-message">
      <form method="dialog" class="stack">
        <h2 id="lib-confirm-title"></h2>
        <p id="lib-confirm-message"></p>
        <div class="actions">
          <button type="submit" class="btn" value="cancel" autofocus>Cancel</button>
          <button type="submit" class="btn lib-destructive" value="confirm"></button>
        </div>
      </form>
    </dialog>` : ''}
  </div>`;
}

function newProfile(state, source) {
  const draft = source ? structuredClone(source) : { items: [], collections: [], winners: {} };
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    draft.id = 'p-' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  } while (state.profiles.some(row => row.id === draft.id));
  const stem = source?.name.trim() || 'New profile';
  const used = new Set(state.profiles.map(row => row.name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = (source ? ' copy' : '') + (n > 1 ? ' ' + n : '');
    draft.name = [...stem].slice(0, 64 - suffix.length).join('').trimEnd() + suffix;
    if (!used.has(draft.name.toLowerCase())) return draft;
  }
}

function recoveryProfile(state, removed) {
  const taken = state.profiles.some(row => row.name.trim().toLowerCase() === removed.name.trim().toLowerCase());
  return taken ? { ...removed, name: newProfile(state, removed).name } : removed;
}

function editDraft(ctx, control) {
  const { draft } = ctx;
  const { dataset, value } = control;
  if (Object.hasOwn(dataset, 'libWinner')) {
    draft.winners[control.name] = value;
    if (control.name === 'palette') {
      // Preserve any choice still compatible with this exact palette.
      for (const { target, options } of inspectDraft(ctx).result.conflicts) {
        if (target.endsWith('.Highlight') && !options.includes(draft.winners[target])) delete draft.winners[target];
      }
    }
  } else if (dataset.libInactive) {
    const accepted = reviews.get(draft).inactive;
    if (control.checked) accepted.add(dataset.libInactive);
    else accepted.delete(dataset.libInactive);
  } else if (dataset.libExtra) {
    reviews.get(draft).inactive.delete(dataset.libExtra);
    const pin = draft.collections.find(row => row.id === dataset.libExtra);
    if (control.checked) pin.choices.push(value);
    else pin.choices = pin.choices.filter(id => id !== value);
  } else if (dataset.libPin) {
    draft.items.find(ref => ref.project === dataset.libPin).version = value;
  } else if (dataset.libDrop === 'items') {
    draft.items = draft.items.filter(ref => ref.project !== value);
  } else if (dataset.libDrop === 'collections') {
    draft.collections = draft.collections.filter(pin => pin.id !== value);
  } else if (dataset.libVersion) {
    const plan = versionPlan(inspectDraft(ctx), dataset.libVersion, value);
    draft.items = plan.items;
    draft.collections = plan.collections;
  }
  ctx.render();
  // Preserve keyboard position when a color choice changes which slots exist.
  const next = (control.id && document.getElementById(control.id)) ||
    ctx.root.querySelector('#lib-sources') || ctx.root.querySelector('#lib-name');
  next?.focus({ preventScroll: true });
}

export function bindLibrary(ctx) {
  bindPaintingThumbnails(ctx);
  if (ctx.shelf) bindShipPosters(ctx);
  if (ctx.state.mode !== 'local') return;
  const { root } = ctx;
  const page = root.querySelector('.lib-page');
  displayArtwork(ctx, page);
  const error = page.querySelector('[data-lib-error]');
  const name = page.querySelector('#lib-name');
  page.querySelector('[data-review-discard]')?.addEventListener('click', () => { ctx.draft = null; });
  name?.addEventListener('input', () => {
    ctx.draft.name = name.value;
    name.setCustomValidity('');
  });
  page.addEventListener('change', event => {
    if (event.target.matches('[data-lib-winner], [data-lib-extra], [data-lib-pin], [data-lib-inactive]')) editDraft(ctx, event.target);
  });
  page.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.matches('[data-lib-drop], [data-lib-version]')) return editDraft(ctx, button);
    const action = button.dataset.libAction;
    if (!action) return;
    const { state } = ctx;
    const current = selected(state);
    const controls = page.querySelectorAll('button:enabled, input:enabled, select:enabled');
    const id = button.value;
    if (error) error.hidden = true;
    try {
      if (action === 'new') return await ctx.review(newProfile(state));
      if (action === 'inspectProfile') {
        await ctx.mutate('select', { id });
        if (root.contains(page)) ctx.go('library');
        return;
      }
      if (action === 'snapshot') {
        const snapshot = state.boot.snapshots?.[id];
        if (!snapshot?.profile) throw new Error('This saved setup is unavailable. Reopen the library.');
        return await ctx.review(newProfile(state, snapshot.profile));
      }
      if (action === 'edit') return await ctx.review(structuredClone(current));
      if (action === 'copy') return await ctx.review(newProfile(state, name ? ctx.draft : current));
      if (action === 'resolve') return page.querySelector('#lib-issues, [data-lib-unsettled] input, [data-lib-inactive]:not(:checked)')?.focus();
      if (action === 'dismiss') {
        lastRemoved.delete(root);
        return ctx.render();
      }
      let payload = {};
      if (action === 'profile' || action === 'stage') {
        const profile = ctx.draft;
        profile.name = name.value.trim();
        try { validateProfile(profile); } catch (reason) {
          name.setCustomValidity(reason.message);
          name.reportValidity();
          return;
        }
        const baseline = reviews.get(profile);
        if (baseline?.original !== stable(state.profiles.find(row => row.id === profile.id) ?? null)) return ctx.render();
        payload = { profile };
        if (action === 'stage') payload.binding = state.boot.binding;
      } else if (action === 'undo') {
        const profile = lastRemoved.get(root);
        if (!profile || state.profiles.some(row => row.id === profile.id))
          throw new Error('This profile can no longer be restored.');
        payload = { profile: recoveryProfile(state, profile) };
      } else if (action === 'exportImport' || action === 'removeImport') {
        const kind = button.dataset.libKind;
        const match = localEntries(state).find(entry => entry.kind === kind && entry.item.id === id);
        if (!match) throw new Error('This local import is unavailable. Reload your library.');
        if (action === 'exportImport') return await exportImport(ctx, kind, match.item);
        const scope = kind === 'collection' ? 'all revisions of this collection' : 'all releases of this project';
        if (!await confirmRemoval(page, `Remove “${match.item.title}”?`,
          `This permanently removes ${scope} from your local catalog, including its bookmark and follow. Cancel to export a backup first.`,
          'Remove permanently')) return;
        payload = { kind, id };
      } else if (action === 'forgetPrevious') {
        const previous = previousName(state.boot);
        if (!previous || state.boot.changed) throw new Error('This fallback is unavailable.');
        if (!await confirmRemoval(page, `Forget “${previous}”?`,
          `You will lose the previous ${webMode(state.boot)} setup and cannot undo this action. The current setup, saved profiles and imports stay intact.`,
          'Forget previous')) return;
      } else if (action === 'select' || action === 'remove') payload = { id };
      else if (action === 'restore') payload = { binding: state.boot.binding };
      else if (action !== 'disable' && action !== 'cancel') return;

      if (!root.contains(page)) return;
      if (ctx.state !== state) throw new Error('The library changed. Review the latest version before continuing.');
      controls.forEach(control => { control.disabled = true; });
      await ctx.mutate(action === 'undo' ? 'profile' : action, payload);
      if (action === 'remove') lastRemoved.set(root, current);
      if (action === 'undo') lastRemoved.delete(root);
      if (!root.contains(page)) return;
      if (action === 'profile' || action === 'stage') ctx.go('library');
      else ctx.render();
      if (action === 'select' || action === 'undo') root.querySelector('#lib-profile-title')?.focus();
      if (action === 'remove') root.querySelector('[data-lib-action="undo"]')?.focus();
      if (action === 'removeImport') root.querySelector('#lib-imports')?.focus();
      const notices = {
        stage: 'Profile saved for the next gateway restart.',
        profile: 'Profile saved. The gateway setup is unchanged.',
        select: 'Editor switched. The gateway setup is unchanged.',
        undo: 'Profile restored to your library.',
        disable: 'Original settings requested for the next gateway restart.',
        restore: 'Previous setup requested for the next gateway restart.',
        removeImport: 'Removed the local import.',
        forgetPrevious: `Forgot the previous ${webMode(state.boot)} setup.`,
        cancel: ctx.state.boot.restartRequired
          ? 'Pending change canceled. Restart the gateway after all sessions end.' : 'Pending change canceled.'
      };
      if (notices[action]) ctx.notify(notices[action]);
    } catch (reason) {
      controls.forEach(control => { control.disabled = false; });
      if (name && ctx.draft && /library changed in another tab/i.test(reason.message)) {
        const draft = ctx.draft;
        try {
          await ctx.refresh();
          const editing = reviews.get(draft);
          if (editing) editing.notice = 'The library changed in another tab. Your edits are still here. Review the refreshed selections before saving.';
          if (root.contains(page) && ctx.draft === draft) ctx.render();
          return;
        } catch (refreshError) {
          reason = new Error('Your draft is still open. Could not refresh the library. ' + refreshError.message);
        }
      }
      if (!error) return ctx.notify(reason.message);
      error.textContent = reason.message;
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    }
  });
}
