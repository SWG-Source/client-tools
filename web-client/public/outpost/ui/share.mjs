import {
  compareVersions, dependencyIssue, stable, TYPOGRAPHY, validateCatalog, validateCollectionExport, validateCollectionExportShape,
  setupPlan, setupSources, validateProfile, validateProject, validateManifest, validateSetup, validateRef
} from '../model.mjs';
import { parseData } from '../parse.mjs';
import { parseDefinition, projectFormat, maintenanceFormat, policyFormat, maximumEntries } from '../operations/contracts.mjs';
import { resolveProfile } from '../resolve.mjs';
import { adapterFor, describeSetting } from '../adapters/index.mjs';
import { savedReference } from '../github.mjs';
import {
  bindPaintingThumbnails, isPainting, isTypography, paintingLabel, paintingThumbnail, targetChoice, typographyLabel
} from './catalog.mjs';

const limit = 2 * 1024 * 1024;
const prefix = 'OUTPOST1.';
const verifiedPrefix = 'OUTPOST2.';
const inspections = new WeakMap();
const maxLength = prefix.length + Math.ceil(limit * 4 / 3);
const tooLarge = 'Choose a JSON file or code carrying up to 2 MiB of data.';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const hudLabels = {
  vitals: 'Health and action numbers',
  'precision-target': 'Target range and visible health',
  'radar-compass': 'Camera bearing beside the radar'
};

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function encode(bytes, start) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384)
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return start + btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// A code can carry a list of pins. Only an explicit project download can
// carry artwork, and project metadata never belongs in a setup.
export function shareCode(data) {
  if (data.kind === 'outpost-collection') validateCollectionExportShape(data);
  else validateSetup(data);
  const bytes = encoder.encode(JSON.stringify(data));
  requireValue(bytes.length <= limit, tooLarge);
  return encode(bytes, data.schema === 2 ? verifiedPrefix : prefix);
}

function openDocument(raw) {
  requireValue(encoder.encode(raw).length <= limit, tooLarge);
  const data = parseData(raw);
  // Preserve the definition reader's stricter decimal grammar before the
  // document is passed between views. Do not round an unsafe numeric field.
  return data?.schema === projectFormat ? parseDefinition(raw) : data;
}

function readData(raw) {
  requireValue(raw.length <= maxLength, tooLarge);
  const text = raw.trim();
  requireValue(text, 'Paste a complete share code or JAFFM Outpost JSON.');
  if (!text.startsWith('OUTPOST')) return openDocument(raw);
  const start = text.startsWith(verifiedPrefix) ? verifiedPrefix : prefix;
  requireValue(text.startsWith(start), 'Choose a complete OUTPOST1 or OUTPOST2 code.');
  let json;
  try {
    const code = text.slice(start.length).replaceAll('-', '+').replaceAll('_', '/');
    const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0));
    if (!bytes.length || bytes.length > limit || encode(bytes, start) !== text) throw new Error();
    json = decoder.decode(bytes);
  } catch {
    throw new Error('This share code is incomplete or damaged. Copy it again or open the JSON file.');
  }
  const data = parseData(json);
  requireValue(data?.schema === (start === verifiedPrefix ? 2 : 1), 'The share code and document versions differ.');
  return data;
}

async function fingerprint(text) {
  if (text === null) return null;
  requireValue(globalThis.crypto?.subtle, 'Use an HTTPS or local Web Client page to compare release contents.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function releaseDigests(catalog, items) {
  return Promise.all(setupSources(catalog, items).map(fingerprint));
}

function separateProfile(state, data) {
  const draft = structuredClone(data);
  const names = new Set(state.profiles.map(p => p.name.toLowerCase()));
  for (let n = 2; names.has(draft.name.toLowerCase()); n++) {
    const suffix = ' (' + n + ')';
    draft.name = [...data.name].slice(0, 64 - suffix.length).join('').trimEnd() + suffix;
  }
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    draft.id = 'p-' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  } while (state.profiles.some(p => p.id === draft.id));
  return validateProfile(draft);
}

function issuesFor(result) {
  return [...result.issues, ...result.conflicts.map(({ target }) => 'Choose ' + targetChoice(target) + ' in profile review.')];
}

async function checkSetup(catalog, data) {
  validateSetup(data);
  const modern = data.schema === 2;
  let plan;
  try {
    const digests = modern ? await releaseDigests(catalog, data.items) : [];
    const tag = data.items.length > 64 ? await fingerprint(stable(data.items)) : '';
    plan = setupPlan(data, catalog, digests, tag);
  } catch (error) {
    return { title: data.name, subtitle: 'Shared setup', rows: data.items, issues: [error.message] };
  }
  const result = resolveProfile(plan.catalog, plan.profile);
  const issues = issuesFor(result);
  for (const ref of result.items) {
    if (!data.items.some(r => r.project === ref.project && r.version === ref.version))
      issues.push('The setup must include ' + ref.project + ' v' + ref.version + ' as an exact dependency.');
  }
  if (!issues.length && result.active.length !== data.items.length)
    issues.push('The setup includes inactive releases. Ask for an export with only the selected mods.');
  return { title: data.name, subtitle: 'Shared setup', rows: result.items, issues, groups: plan.groups, profile: plan.profile,
    palette: result.palette, hud: result.hud, typography: result.typography, painting: !!result.painting, effects:result.effects };
}

// Existing catalog entries are immutable. An update to a local project or
// collection has to preserve all of its previously imported releases.
function historyDiff(before, after, key) {
  const previous = new Map(before.map(row => [key(row), row]));
  const added = [];
  let changed = false;
  for (const row of after) {
    const prior = previous.get(key(row));
    if (!prior) added.push(row);
    else if (stable(row) !== stable(prior)) changed = true;
    previous.delete(key(row));
  }
  return { changed, added, removed: previous.size };
}

function missingHistory(catalog, collection, selection) {
  const available = new Set(catalog.projects.flatMap(p =>
    p.releases.map(({ manifest }) => p.id + '@' + manifest.version)));
  const missing = new Map();
  for (const rev of collection.revisions) {
    if (rev.revision === selection) continue;
    for (const ref of [...rev.required, ...rev.optional]) {
      if (available.has(ref.project + '@' + ref.version)) continue;
      const name = ref.project + ' v' + ref.version;
      if (!missing.has(name)) missing.set(name, []);
      missing.get(name).push(rev.revision);
    }
  }
  return Array.from(missing, ([name, revisions]) =>
    name + ' is unavailable for revision' + (revisions.length > 1 ? 's ' : ' ') + revisions.join(', ') + '.');
}

function checkCollection({ catalog, localCollectionIds }, data) {
  const { collection, revision, choices } = data;
  const issues = [];
  validateCollectionExportShape(data);
  const existing = catalog.collections.find(c => c.id === collection.id);
  const match = existing?.revisions.find(r => r.revision === revision);
  const same = match && existing.by === collection.by &&
    stable(match) === stable(collection.revisions.find(row => row.revision === revision));
  let historyWarning = '';
  try {
    validateCollectionExport(data, catalog);
  } catch (error) {
    if (same) {
      // The exact local revision can be opened without importing unrelated history.
      try {
        validateCollectionExport({ ...data, collection: { ...existing, revisions: [match] } }, catalog);
        historyWarning = 'Using your matching revision only. Other revisions cannot be imported. ' + error.message;
      } catch (selectionError) { issues.push(selectionError.message); }
    } else issues.push(error.message, ...missingHistory(catalog, collection, revision));
  }
  const selected = collection.revisions.find(r => r.revision === revision);
  const rows = [
    ...selected.required.map(r => ({ ...r, tag: 'Required' })),
    ...selected.optional.map(r => ({ ...r, tag: choices.includes(r.project) ? 'Selected extra' : 'Optional' }))
  ];
  const diff = historyDiff(existing?.revisions ?? [], collection.revisions, r => r.revision);
  if (existing) {
    const newest = Math.max(...existing.revisions.map(row => row.revision));
    if (existing.by !== collection.by || (diff.changed && !same))
      issues.push('This collection has different credits or changes a known revision. Nothing was replaced.');
    else if (!match && !localCollectionIds?.includes(collection.id))
      issues.push('Check for a catalog update to get this revision. Files cannot update catalog collections.');
    else if (!match && (diff.removed || diff.added.some(r => r.revision <= newest)))
      issues.push('New revisions must follow the existing history. Ask for a complete export.');
  }
  return {
    historyWarning: historyWarning || (diff.changed && same ? 'Only the matching local revision will open. Other revisions differ and will be left untouched.' : ''),
    title: same ? existing.title : collection.title, art: same ? existing.art : collection.art, notes: selected.notes,
    subtitle: 'Collection by ' + collection.by + ' · Revision ' + revision, rows, issues,
    path: 'collection/' + collection.id + '/' + revision + '/' + choices.join(','),
    action: match ? null : 'importCollection', count: diff.added.length
  };
}

function checkProject({ catalog, localIds }, project) {
  validateProject(project);
  const existing = catalog.projects.find(p => p.id === project.id);
  const rows = project.releases.map(({ manifest }) => ({
    project: project.id, version: manifest.version, incoming: project
  }));
  const issues = [];
  const diff = historyDiff(existing?.releases ?? [], project.releases, r => r.manifest.version);
  const matches = !diff.added.length;
  let imported = project;
  if (existing) {
    if (existing.by !== project.by || existing.source !== project.source || existing.license !== project.license || diff.changed)
      issues.push('This project changes a known release, credit, source or license. Nothing was replaced.');
    else if (!matches && !localIds?.includes(project.id))
      issues.push('Check for a catalog update to get this release. Files cannot update catalog projects.');
    else if (!matches) {
      const latest = existing.releases.map(row => row.manifest.version).sort(compareVersions).at(-1);
      const historyOnly = diff.added.every(row => compareVersions(row.manifest.version, latest) < 0);
      imported = { ...(historyOnly ? existing : project), releases: [...existing.releases, ...diff.added] };
    }
  }
  if (!matches && !issues.length) {
    try {
      validateCatalog({ ...catalog, projects: [...catalog.projects.filter(p => p !== existing), imported] });
    } catch (error) {
      issues.push(error.message);
    }
  }
  for (const { manifest } of project.releases) {
    for (const [id, version] of Object.entries(manifest.requires)) {
      if (!rows.some(r => r.project === id && r.version === version))
        rows.push({ project: id, version, tag: isTypography(manifest) ? 'Required HUD' : 'Required palette' });
    }
  }
  const version = project.releases.map(r => r.manifest.version).sort(compareVersions).at(-1);
  const painting = isPainting(project.releases[0].manifest);
  return {
    title: project.title, art: painting ? null : project.art, notes: project.description,
    subtitle: (painting ? 'Painting by ' : 'Project by ') + project.by,
    license: project.license, source: project.source, rows, issues, imported, painting,
    path: 'project/' + project.id + '/' + version,
    action: matches ? null : 'importProject', count: diff.added.length
  };
}

function findRelease(catalog, ref) {
  const project = ref.incoming ?? catalog.projects.find(p => p.id === ref.project);
  const release = project?.releases.find(r => r.manifest.version === ref.version);
  return { project, release };
}

function typographyDetails({ esc, state }, m) {
  const [[id, version]] = Object.entries(m.requires);
  const { project, release } = findRelease(state.catalog, { project: id, version });
  const available = !dependencyIssue(m, release?.manifest);
  const title = esc(project?.title ?? id) + ' v' + esc(version);
  return `<p>${esc(typographyLabel(m))}</p>
    <small>${available ? `Requires <a href="#project/${esc(id)}/${esc(version)}">${title}</a>`
      : `<strong class="warm">Missing required HUD · ${title} with health and action</strong>`}</small>`;
}

function releaseRow(ctx, ref) {
  const { esc, art, icon, state } = ctx;
  const { project, release } = findRelease(state.catalog, ref);
  const m = release?.manifest;
  const hud = m?.capability === 'web.hud/1';
  const preset = adapterFor(m?.capability);
  const kind = preset ? 'Client adapter' : hud ? 'Ground HUD' : isTypography(m) ? 'Vitals text size' : isPainting(m) ? 'Painting' : m?.capability === 'web.palette/1' ? 'Palette' :
    m?.scene === 'ground' ? 'Ground highlight' : 'Space highlight';
  const label = ref.tag ?? kind;
  const picture = isPainting(m) ? paintingThumbnail(ctx, m) : release ? `<img src="${esc(art(project.art))}" alt="">` :
    `<span class="openMissing">${icon('box')}</span>`;
  const title = !ref.incoming && release
    ? `<a class="featureTitle" href="#project/${esc(ref.project)}/${esc(ref.version)}">${esc(project.title)}</a>`
    : esc(project?.title ?? ref.project);
  const description = release ? esc(project.by) : '<strong class="warm">Missing release</strong>';
  return `<div class="rowEntry">
    ${picture}<div class="flex column wrap">
      <div class="pair full"><strong>${title}</strong>${m || ref.tag ? `<span class="badge">${esc(label)}</span>` : ''}</div>
      <span class="small">${esc(ref.project)} · v${esc(ref.version)} · ${description}</span>
      ${isPainting(m) ? `<p>${paintingLabel} · All matching frames on your client</p>` : ''}
      ${preset ? `<p>${esc(describeSetting(m))}</p>
        ${ref.incoming ? `<small>${esc(preset.description)}</small>` : !ref.tag ?
          `<a class="lnk small" href="#adapters/${esc(m.id)}/${esc(m.version)}">Edit setting</a>` : ''}` : ''}
      ${hud && (ref.incoming || ref.tag) ? `<p>${m.features.map(id => esc(hudLabels[id])).join(' · ')}</p>` : ''}
      ${isTypography(m) && (ref.incoming || ref.tag) ? typographyDetails(ctx, m) : ''}
      ${isTypography(m) && !ref.incoming && !ref.tag
        ? `<a class="lnk small" href="#typography/${esc(m.id)}/${esc(m.version)}">Edit text size</a>` : ''}
      ${ref.incoming && m?.capability === 'web.palette/1' ? colors(ctx, m) : ''}
      ${ref.incoming && m?.capability === 'web.accent/1' ? accent(ctx, m) : ''}
      ${ref.incoming ? `<p>${esc(release.notes)}</p>` : ''}
    </div>
  </div>`;
}

// A v2 setup preserves the visible result but flattens dependency ownership.
// Use the actual transmitted order to locate a HUD in a split setup.
function setupPins({ state, esc }, refs, sending) {
  const projects = new Map(state.catalog.projects.map(row => [row.id, row]));
  const ref = refs.find(row => isTypography(projects.get(row.project)?.releases[0].manifest));
  const style = ref && findRelease(state.catalog, ref).release?.manifest;
  if (!style) return '';
  const [[id, version]] = Object.entries(style.requires);
  const index = refs.findIndex(ref => ref.project === id && ref.version === version);
  if (index < 0) return '';
  const hud = projects.get(id);
  const name = esc(hud?.title ?? id) + ' v' + esc(version);
  const part = refs.length > 64 ? Math.floor(index / 64) + 1 : 0;
  const where = part ? 'as a required mod in Part ' + part : 'as a separate personal pin';
  const action = part
    ? 'Choosing another text size keeps the HUD. Removing Part ' + part + ' removes its other selections too.'
    : 'Changing or removing the text size keeps the HUD. To drop it too, remove its pin and any mods that still require it.';
  return `<div class="callout info full wrap">
    ${sending ? 'Your friend gets' : 'You get'} <strong>${name}</strong> ${where}.
    ${action}
  </div>`;
}

// Show each HUD feature once. The share file retains every contributing release.
function setupDetails(ctx, { hud, palette, painting, typography, effects = [] }) {
  const summary = hud.length ? `<div class="shareHud info full">
    <span class="eyebrow">${ctx.icon('monitor')} Ground HUD</span>
    <div class="row">${hud.map(id => `<span class="badge green">${ctx.esc(hudLabels[id])}</span>`).join('')}</div>
    ${typography ? `<strong>${ctx.esc(typographyLabel(typography))}</strong>
      <small>Changes your health and action text together.</small>` : ''}
  </div>` : '';
  const picture = painting ? `<div class="shareHud info full">
    <span class="eyebrow">${ctx.icon('image')} Painting · ${paintingLabel}</span>
    <small>The setup names the selected release. It includes no image data. Each player needs the same release in their catalog.</small>
  </div>` : '';
  const settings = effects.length ? `<div class="shareHud info full">
    <span class="eyebrow">${ctx.icon('settings')} Client settings</span>
    ${effects.map(row => `<strong>${ctx.esc(describeSetting(row))}</strong>`).join('')}
    <small>Matching releases share a setting. Each player needs a compatible local build.</small>
  </div>` : '';
  return summary + picture + settings + (palette ? colors(ctx, palette) : '');
}

function colors({ esc }, palette) {
  const fields = ['BaseDark', 'BaseLight', 'AccentDark', 'AccentLight', 'TextDark', 'TextLight', 'Highlight'];
  const sample = (label, colors) => `<div class="column">
    <span class="small">${label} highlight <code>#${esc(colors.Highlight)}</code></span>
    <svg viewBox="0 0 196 24" aria-hidden="true">
      ${fields.map((key, i) => `<rect x="${28 * i}" width="26" height="24" rx="4" fill="#${esc(colors[key])}"/>`).join('')}
    </svg>
    <details><summary>${label} color values</summary><dl class="share-values">
      ${fields.map(field => `<div><dt>${esc(field)}</dt><dd><code>#${esc(colors[field])}</code></dd></div>`).join('')}
    </dl></details></div>`;
  return `<div class="shareColors full">${sample('Ground', palette.ground)}${sample('Space', palette.space)}</div>`;
}

function accent({ esc }, manifest) {
  const [[id, version]] = Object.entries(manifest.requires);
  return `<div class="shareColors"><div class="column">
    <strong>${manifest.scene === 'ground' ? 'Ground' : 'Space'} highlight · <code>#${esc(manifest.color)}</code></strong>
    <svg viewBox="0 0 196 18" aria-hidden="true"><rect width="196" height="18" rx="4" fill="#${esc(manifest.color)}"/></svg>
    <small>Requires palette ${esc(id)} v${esc(version)}</small></div></div>`;
}

function issuesList(ctx, issues) {
  const unique = [...new Set(issues)];
  const list = messages => `<ul class="tight">${messages.map(text => `<li>${ctx.esc(text)}</li>`).join('')}</ul>`;
  return `<div class="callout attn full wrap"><strong>Needs attention</strong>
    ${list(unique.slice(0, 4))}
    ${unique.length > 4 ? `<details class="tight"><summary>Show ${unique.length - 4} more</summary>
      ${list(unique.slice(4))}</details>` : ''}</div>`;
}

function openView({ icon, art, esc, state }) {
  return `<nav class="crumb" aria-label="Breadcrumb"><a href="#collections">Collections</a>${icon('next')}<strong>Open</strong></nav>
    <div class="lead"><h1>Open a shared setup</h1><p>Open a setup, collection, personal mod or galaxy project. You can also edit a personal manifest.</p></div>
    <div class="opOpen">
      <div class="split" data-entry>
        <section class="box" aria-label="Open a JAFFM Outpost export">
          <div class="openDrop full" data-drop>
            <span class="openGlyph">${icon('layers')}</span>
            <h2>Drop your file here</h2>
            <p>Choose a JAFFM Outpost JSON file or paste a share code.</p>
            <div class="actions">
              <button class="btn primary" data-action="file">${icon('plus')} Choose file</button>
              <button class="btn" data-action="paste">${icon('pencil')} Paste code</button>
            </div>
            <small>One JSON file up to 2 MiB</small>
          </div>
          <div class="stack full" data-paste hidden>
            <label class="field">Share code or JSON
              <textarea rows="8" class="mono" autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr" aria-describedby="code-hint"></textarea>
            </label>
            <small id="code-hint">Paste a complete OUTPOST2 or legacy OUTPOST1 code. You can also paste the JSON.</small>
            <div class="actions">
              <button class="btn primary" data-action="inspect">${icon('search')} Check contents</button>
              <button class="btn soft" data-action="reset">Cancel</button>
            </div>
          </div>
          <input type="file" hidden accept=".json,application/json" aria-label="Choose JSON file">
          <div class="view-title muted">${icon('lock')} JAFFM Outpost checks the file in this browser. Your profiles stay unchanged.</div>
        </section>
        <aside class="box openGuide">
          <img class="shot" src="${esc(art('dusk'))}" alt="">
          <h2>How it works</h2>
          <p>A setup lists the exact mods and versions your friend chose. A collection lets you pick extras. A project contains releases of one mod.</p>
          <p>${state.mode === 'local' ? 'Review a setup in a separate profile before saving it.' :
            'Use this catalog to check releases. Open the file in your local Web Client to add them.'}</p>
          <a class="lnk small" href="#compose">Make a collection ${icon('arrow')}</a>
        </aside>
      </div>
      <div class="split" data-report hidden></div>
      <div class="callout error full wrap tight" role="alert" tabindex="-1" data-error hidden></div>
    </div>`;
}

// Keep one file in this tab. The ordinary Open flow rechecks its exact
// history, dependencies and collisions before offering any import.
export function reviewFile(ctx, bytes) {
  inspections.set(ctx.root, openDocument(decoder.decode(bytes)));
  ctx.go('open');
}

function reportFor(ctx, data) {
  requireValue(data && typeof data === 'object' && !Array.isArray(data), 'Choose a JAFFM Outpost project, collection or setup.');
  if (data.schema === projectFormat) {
    validateRef({project:data.project,version:data.version});
    requireValue(Array.isArray(data.entries) && data.entries.length && data.entries.length <= maximumEntries,
      'Open a complete creator project with an ID, a version and 1 to 128 entries.');
    return { title:data.project+' · v'+data.version, subtitle:'Galaxy project', editor:'definitions',
      rows:[],issues:[],preview:`<strong>${data.entries.length} ${data.entries.length === 1 ? 'definition' : 'definitions'}</strong>` };
  }
  if ([maintenanceFormat,policyFormat,'outpost-galaxy-review/1'].includes(data.schema)
      || data.review?.schema === 'outpost-galaxy-review/1')
    throw new Error('Keep this release record private. Use the operator commands in Guides → Review and build a release. Open project.json here.');
  if (data.format === 'outpost-github-intake/1') {
    const record = savedReference(data);
    return { title: record.repository, subtitle: 'Saved GitHub reference', rows: [], issues: [], editor: 'import' };
  }
  if (Object.hasOwn(data, 'capability')) {
    const manifest = validateManifest(data);
    const preset = adapterFor(manifest.capability);
    const editor = preset ? 'adapters' : ({ 'web.hud/1': 'hud', 'web.palette/1': 'palette', 'web.accent/1':'accent', [TYPOGRAPHY]: 'typography' })[manifest.capability];
    requireValue(editor, 'This standalone manifest needs a complete project file. Ask the creator for Export project.');
    return {
      title: manifest.id + ' · v' + manifest.version, subtitle: 'Standalone manifest',
      rows: [], issues: [], editor,
      preview: preset ? `<strong>${ctx.esc(describeSetting(manifest))}</strong><p>${ctx.esc(preset.description)}</p>`
        : editor === 'accent' ? accent(ctx,manifest)
        : editor === 'palette' ? colors(ctx, manifest)
        : editor === 'typography' ? typographyDetails(ctx, manifest) : setupDetails(ctx, { hud: manifest.features })
    };
  }
  if (data.kind === 'outpost-setup') return checkSetup(ctx.state.catalog, data);
  if (data.kind === 'outpost-collection') return checkCollection(ctx.state, data);
  if (Object.hasOwn(data, 'kind')) throw new Error('This export is not a supported JAFFM Outpost project, collection or setup.');
  return checkProject(ctx.state, data);
}

function reportView(ctx, data, info) {
  const { esc, icon, art, state } = ctx;
  const { title, subtitle, notes, rows, issues, action } = info;
  if (info.editor) {
    const git = info.editor === 'import';
    return `<section class="box stack full wrap">
      <div class="eyebrow">${esc(subtitle)}</div><h2 tabindex="-1">${esc(title)}</h2>
      ${info.preview ?? ''}
      <p>${info.editor === 'definitions' ? 'Check the entries in Galaxy projects and continue editing. This file cannot change a live galaxy.' :
        git ? 'On GitHub intake, choose Open saved reference and select this file.' :
        'Open these settings in the matching editor to add creator details before exporting a project.'}</p>
      <div class="actions">
        <button class="btn primary" data-action="editor">${info.editor === 'definitions' ? 'Check in Galaxy projects' : git ? 'Open GitHub intake' : info.editor === 'hud' ? 'Edit HUD'
          : info.editor === 'typography' ? 'Edit text size' : info.editor === 'adapters' ? 'Edit setting' : info.editor === 'accent' ? 'Edit accent' : 'Edit palette'}</button>
        <button class="smallbtn soft" data-action="reset">Open something else</button>
      </div></section>`;
  }
  const local = state.mode === 'local';
  const setup = data.kind === 'outpost-setup';
  const collection = data.kind === 'outpost-collection';
  const valid = !issues.length;
  const full = setup && local && state.profiles.length >= 64;
  const canOpen = valid && !full && (local || (!setup && !action));
  let label, hint;
  if (!valid) {
    hint = 'Check the highlighted releases or ask for a corrected export. JAFFM Outpost never substitutes another version.';
  } else if (full) {
    hint = 'All 64 profile slots are in use. Free a slot in your library and return to this inspection.';
  } else if (!canOpen) {
    hint = 'Open this file in your local Web Client to use it. This catalog can only show the contents.';
  } else if (setup) {
    const parts = info.groups.length;
    label = parts ? `Add ${parts} local groups and review` : 'Preview in a new profile';
    hint = parts ? 'This large setup needs local collections of up to 64 pins each. Adding them saves the groups to Local imports. Your profiles stay unchanged until you save.' :
      'Review these exact versions in a separate profile. Your other profiles stay unchanged.';
  } else if (action) {
    label = collection ? 'Add and preview collection' : 'Add and view project';
    const count = info.count;
    const noun = collection ? 'revision' : 'release';
    hint = 'Add ' + count + ' ' + noun + (count === 1 ? '' : 's') + ' to your local catalog. Your profiles stay unchanged.';
  } else {
    label = collection ? 'View this revision' : 'View project';
    hint = collection ? 'This revision is in your catalog. Open it with the shared extras selected.' :
      'These exact releases are already in your catalog.';
  }
  return `<section class="box">
    <div class="rowEntry openTitle">
      ${info.art ? `<img src="${esc(art(info.art))}" alt="">` : ''}
      <div class="flex column wrap">
        <h2 tabindex="-1">${esc(title)}</h2>
        <span class="small">${esc(subtitle)}</span>
      </div>
    </div>
    ${notes ? `<p class="wrap openNotes">${esc(notes)}</p>` : ''}
    ${valid && setup ? setupDetails(ctx, info) : ''}
    ${valid && setup && data.schema === 2 && info.typography ? setupPins(ctx, data.items, false) : ''}
    <div class="list">${rows.map(row => releaseRow(ctx, row)).join('')}</div>
    ${info.license ? `<p class="wrap"><strong>License</strong> · ${esc(info.license)}</p>` : ''}
    ${info.source ? `<p class="wrap"><strong>Source</strong> · ${esc(info.source)}</p>` : ''}
  </section>
  <aside class="box">
    ${valid ? `<div class="notice">${icon('check')} ${setup ? data.schema === 2 ? 'All release contents matched' : 'IDs and versions matched' : 'Contents checked'}</div>` : issuesList(ctx, issues)}
    ${setup && data.schema === 1 ? '<p class="callout attn">Legacy setup · The original release contents cannot be compared. Check local projects with the sender.</p>' : ''}
    ${info.historyWarning ? `<p class="callout attn">${esc(info.historyWarning)}</p>` : ''}
    <p>${esc(hint)}</p>
    ${full ? ctx.link('library', 'Open library') : ''}
    ${canOpen ? `<button class="btn primary full" data-action="open">${icon(action ? 'plus' : 'eye')} ${label}</button>` : ''}
    ${valid && local && collection && !info.historyWarning ? `<button class="btn full" data-action="edit">${icon('pencil')} Edit a copy</button>` : ''}
    ${valid && setup && !local ? `<button class="btn primary full" data-action="copy">${icon('link')} Copy share code</button>
      <label class="field" hidden>Setup code<textarea readonly rows="5" spellcheck="false" class="mono" dir="ltr"></textarea></label>
      <div class="callout full" role="status" hidden></div>` : ''}
    ${info.painting && !setup ? '<small>This project includes the artwork. Only share it if you have permission.</small>' : ''}
    ${valid && !local ? `<button class="btn full" data-action="save">${icon('download')} ${info.painting && !setup ? 'Export project with artwork' : 'Save JSON'}</button>` : ''}
    <button class="lnk small" data-action="reset">${icon('back')} Open something else</button>
  </aside>`;
}

async function copyCode(code, area, status) {
  try {
    await navigator.clipboard.writeText(code);
    if (!area.isConnected || area.value !== code) return;
    status.textContent = 'Code copied. Paste it into a message to share your setup.';
  } catch {
    if (!area.isConnected || area.value !== code) return;
    area.closest('label').hidden = false;
    const details = area.closest('details');
    if (details) details.open = true;
    area.focus();
    area.select();
    status.textContent = 'Copy the selected code or save the setup file.';
  }
  status.hidden = false;
}

function bindOpen(ctx, panel) {
  const find = selector => panel.querySelector(selector);
  const entry = find('[data-entry]'), report = find('[data-report]'), error = find('[data-error]');
  const file = find('input[type=file]'), drop = find('[data-drop]'), paste = find('[data-paste]'), input = find('textarea');
  let generation = 0, busy = false, data, info;

  function message(text = '') {
    error.textContent = text;
    error.hidden = !text;
    if (text) error.focus();
  }

  function reset(pasting) {
    generation++;
    inspections.delete(ctx.root);
    data = info = null;
    message();
    report.hidden = true;
    report.replaceChildren();
    entry.hidden = false;
    paste.hidden = !pasting;
    drop.hidden = pasting;
    input.value = file.value = '';
    (pasting ? input : find('[data-action="file"]')).focus();
  }

  async function inspect(source, fromFile = false) {
    const current = ++generation;
    message();
    try {
      const incoming = typeof source === 'string' ? readData(source) : source;
      const next = await reportFor(ctx, incoming);
      if (current !== generation || !panel.isConnected) return;
      if (fromFile && input.value && next.issues.length) return message(next.issues[0]);
      report.innerHTML = reportView(ctx, incoming, next);
      bindPaintingThumbnails(ctx, report, incoming.kind || next.editor ? null : incoming);
      data = incoming;
      info = next;
      inspections.set(ctx.root, data);
      entry.hidden = true;
      report.hidden = false;
      input.value = '';
      report.querySelector('h2').focus();
    } catch (error) {
      if (current !== generation || !panel.isConnected) return;
      data = info = null;
      message(error.message);
    }
  }

  async function read(files) {
    const source = files[0], count = files.length;
    const current = ++generation;
    file.value = '';
    if (count !== 1 || !/\.json$/i.test(source.name)) return message('Choose just one .json file.');
    if (source.size > limit) return message(tooLarge);
    try {
      const bytes = await source.arrayBuffer();
      if (current === generation && panel.isConnected) await inspect(decoder.decode(bytes), true);
    } catch {
      if (current === generation && panel.isConnected) message('Choose a readable UTF-8 JSON file.');
    }
  }

  async function proceed(action) {
    if (!data || !info || info.issues.length) return;
    const local = ctx.state.mode === 'local';
    if (action === 'editor' && info.editor) {
      if (info.editor === 'definitions') ctx.creatorDefinition = JSON.stringify(data);
      if (['hud', 'palette', 'accent', 'typography', 'adapters'].includes(info.editor)) ctx.creatorManifest = structuredClone(data);
      return ctx.go(info.editor === 'adapters' ? 'adapters/new/' + data.capability : info.editor);
    }
    if (action === 'save') {
      const name = data.kind ?? 'outpost-project';
      return ctx.save(name + '.json', data);
    }
    if (action === 'copy' && data.kind === 'outpost-setup') {
      const area = report.querySelector('textarea');
      area.value = shareCode(data);
      return copyCode(area.value, area, report.querySelector('[role=status]'));
    }
    if (action === 'edit' && local && data.kind === 'outpost-collection') {
      const { editCopy } = await import('./compose.mjs');
      if (panel.isConnected) editCopy(ctx, data.collection, data.revision, data.choices);
      return;
    }
    if (action !== 'open') return;
    if (data.kind === 'outpost-setup') {
      if (!local) return;
      const state = ctx.state;
      requireValue(state.profiles.length < 64, 'Free a profile slot in your library to review this setup.');
      const plan = await checkSetup(state.catalog, data);
      if (!panel.isConnected) return;
      requireValue(!plan.issues.length, plan.issues[0]);
      requireValue(ctx.state === state && stable(plan.groups) === stable(info.groups),
        'The library changed. Reopen this setup to review the latest details.');
      if (plan.groups.length) await ctx.mutate('importSetupGroups', { collections: plan.groups });
      if (panel.isConnected) ctx.review(separateProfile(ctx.state, plan.profile));
      return;
    }
    if (info.action) {
      if (!local) return;
      if (info.action === 'importProject') await ctx.mutate('importProject', { project: info.imported });
      else await ctx.mutate('importCollection', { collection: data.collection });
    }
    if (panel.isConnected) ctx.go(info.path);
  }

  input.addEventListener('input', () => {
    generation++;
    message();
  });
  input.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (text && text.length + input.value.length - (input.selectionEnd - input.selectionStart) > maxLength) {
      event.preventDefault();
      message(tooLarge);
    }
  });
  file.addEventListener('change', () => { if (file.files.length) read(file.files); });
  entry.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    entry.classList.add('openOver');
  });
  entry.addEventListener('dragleave', event => {
    if (!entry.contains(event.relatedTarget)) entry.classList.remove('openOver');
  });
  entry.addEventListener('drop', event => {
    entry.classList.remove('openOver');
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    read(event.dataTransfer.files);
  });
  panel.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || busy) return;
    const action = button.dataset.action;
    if (action === 'file') return file.click();
    if (action === 'paste' || action === 'reset') return reset(action === 'paste');
    if (action === 'inspect') return inspect(input.value);
    busy = button.disabled = true;
    message();
    try {
      await proceed(action);
    } catch (error) {
      if (panel.isConnected) message(error.message);
    } finally {
      busy = button.disabled = false;
    }
  });
  // Retain one inspected document in this tab. Recheck against the current
  // library when returning from an individual release or from profile review.
  const previous = inspections.get(ctx.root);
  if (previous) void inspect(previous);
}

function profileFor(ctx) {
  const [page, id = ctx.state.selected, extra] = ctx.route.split('/');
  if (page !== 'share' || extra !== undefined) return;
  return ctx.state.profiles.find(p => p.id === id);
}

export function renderShare(ctx) {
  if (ctx.route === 'open') return openView(ctx);
  const { esc, icon, link, state } = ctx;
  const profile = profileFor(ctx);
  const header = `<nav class="crumb" aria-label="Breadcrumb"><a href="#library">Library</a>${icon('next')}<strong>Share</strong></nav>
    <div class="lead"><h1>Share your setup</h1><p>Give a friend the same mods, versions and choices.</p></div>`;
  if (!profile && state.mode === 'catalog') return header + `<section class="box"><h2>Have a setup file?</h2>
    <p>Open the file here to check its releases and copy a share code. Your own profiles are in the local Web Client.</p>
    ${link('open', 'Open a setup', 'btn primary')}</section>`;
  if (!profile) return header + `<section class="box"><h2>Profile unavailable</h2>
    <p>Choose a profile from your library to share its mods.</p>${link('library', 'Open library')}</section>`;
  const result = resolveProfile(state.catalog, profile);
  const issues = issuesFor(result);
  if (issues.length || !result.active.length) return header + `<section class="box">
    <h2 class="wrap">${esc(profile.name)}</h2>
    ${issues.length ? issuesList(ctx, issues) : '<p>This profile has no mods to share. Browse the catalog to choose your first mod.</p>'}
    ${issues.length ? link('library', 'Review in library') : link('discover', 'Browse mods', 'btn primary')}</section>`;
  const local = result.active.some(ref => state.localIds.includes(ref.project));
  const count = result.active.length;
  return header + `<div class="split shareView">
    <section class="box">
      <div class="pair full"><h2 class="wrap">From ${esc(profile.name)}</h2>
        <span class="badge gold">${count} ${count === 1 ? 'release' : 'releases'}</span></div>
      ${setupDetails(ctx, result)}
      ${result.typography ? setupPins(ctx, result.active, true) : ''}
      <div class="list">${result.active.map(row => releaseRow(ctx, row)).join('')}</div>
      ${local ? '<div class="callout attn full">This list includes a local project. Your friend needs that exact project release in their catalog to open the setup.</div>' : ''}
      ${count > 64 ? '<p class="callout info">This large setup opens as groups of up to 64 releases. Your friend can review the groups before adding them to Local imports.</p>' : ''}
      <div class="view-title muted">${icon('lock')} This setup shares its public name, project IDs, versions, content fingerprints and selected overrides.</div>
      ${link('compose/from/' + profile.id, 'Customize as a collection', 'smallbtn soft')}
    </section>
    <aside class="box">
      <label class="field">Public setup name
        <input type="text" autocomplete="off" value="Shared setup" aria-describedby="share-hint share-warning">
      </label>
      <small id="share-hint">Anyone with the code can read it. Leave out personal details.</small>
      <span class="warn small" id="share-warning" role="alert" hidden></span>
      <button class="btn primary full" data-copy disabled>${icon('link')} Copy share code</button>
      <button class="btn full" data-save disabled>${icon('download')} Save setup JSON</button>
      <div class="callout full" data-status role="status" hidden></div>
      <div class="column"><strong>For your friend</strong>
        <p>Go to <a href="#open">Open a shared setup</a> in JAFFM Outpost and paste the code or drop the file. Review it in a new profile.</p>
      </div>
      <details><summary>Preview share code</summary>
        <label class="field tight">Setup code<textarea readonly rows="5" spellcheck="false" class="mono" dir="ltr"></textarea></label>
      </details>
    </aside>
  </div>`;
}

export function bindShare(ctx) {
  const open = ctx.root.querySelector('.opOpen');
  if (open) return bindOpen(ctx, open);
  const panel = ctx.root.querySelector('.shareView');
  if (!panel) return;
  bindPaintingThumbnails(ctx, panel);
  const find = selector => panel.querySelector(selector);
  const title = find('input'), copy = find('[data-copy]'), save = find('[data-save]'), area = find('textarea');
  const status = find('[data-status]'), warning = find('#share-warning');
  const profile = profileFor(ctx);
  const { active } = resolveProfile(ctx.state.catalog, profile);
  // Only resolved releases go into the file and its fingerprints. A HUD
  // required solely by a losing text setting stays out of the shared setup.
  const items = active.map(({ project, version }) => ({ project, version }));
  const winners = Object.fromEntries(Object.entries(profile.winners).filter(([, id]) => items.some(r => r.project === id)));
  let data, manifestSha256;

  function refresh() {
    if (!manifestSha256) return;
    status.hidden = true;
    const name = title.value.trim();
    try {
      requireValue(name, 'Give the setup a public name.');
      requireValue(!/[\\/@]/.test(name), 'Leave email addresses and paths out of the setup name.');
      data = { kind: 'outpost-setup', schema: 2, name, items, winners, manifestSha256 };
      area.value = shareCode(data);
      warning.hidden = true;
      title.removeAttribute('aria-invalid');
    } catch (error) {
      data = null;
      area.value = '';
      title.setAttribute('aria-invalid', 'true');
      warning.textContent = error.message;
      warning.hidden = false;
    }
    copy.disabled = save.disabled = !data;
  }

  title.addEventListener('input', refresh);
  status.textContent = 'Preparing release fingerprints…';
  status.hidden = false;
  releaseDigests(ctx.state.catalog, items).then(digests => {
    if (!panel.isConnected) return;
    manifestSha256 = digests;
    refresh();
  }).catch(error => {
    if (panel.isConnected) status.textContent = error.message;
  });
  save.addEventListener('click', () => {
    if (!data) return;
    try {
      ctx.save('outpost-setup.json', data);
      status.textContent = 'Setup JSON prepared for download.';
    } catch (error) {
      status.textContent = error.message;
    }
    status.hidden = false;
  });
  copy.addEventListener('click', () => { if (data) copyCode(area.value, area, status); });
}
