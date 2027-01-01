import { bindCapture, captureCover, captureInset, capturePanel } from './captures.mjs';
import { setViewQuery } from './view-link.mjs';
import { bindShip, bindShipPosters, localShip, shipInspector, shipPoster, shipViewParams } from './ship.mjs';
import { renderExhibit, bindExhibit, previewCover } from './preview.mjs';
import { compareVersions, dependencyIssue, TYPOGRAPHY, VITALS_TEXT } from '../model.mjs';
import { resolveProfile } from '../resolve.mjs';
import { adapterAt, adapterFor, describeSetting, familyOf, selection, supportsSettings } from '../adapters/index.mjs';
import { compareTrending, downloadListing, hostedLink, renderSignals } from './community.mjs';
import { bindGalaxyFiles, renderGalaxyFiles } from './galaxy.mjs';

const communityEnabled = state => state.mode === 'catalog' && state.community === true;
const batchSize = 24;
const view = { category: 'all', order: 'featured', saved: false, slide: 0, limit: batchSize, query: '' };
const categories = [
  ['all', 'All'], ['preview', 'Previews'], ['hud', 'Ground HUD'], ['collection', 'Collections'], ['feature', 'Galaxy'],
  ['typography', 'Text size'], ['adapter', 'Client adapters'], ['painting', 'Paintings'], ['palette', 'Palettes'], ['accent', 'Accents']
];
const orders = [
  ['featured', 'Featured'], ['recent', 'Recently updated'], ['az', 'Name A to Z']
];
const labels = {
  BaseDark: 'Dark base', BaseLight: 'Light base', AccentDark: 'Dark accent', AccentLight: 'Light accent',
  Highlight: 'Highlight', TextDark: 'Dark text', TextLight: 'Light text'
};
const fields = Object.keys(labels);
export const hudLabels = Object.freeze({
  vitals: 'Health & action', 'precision-target': 'Range & health', 'radar-compass': 'Camera bearing'
});
export const hudInfo = Object.freeze({
  vitals: {
    icon: 'user', title: 'Your health and action',
    detail: 'Read your current and maximum values together with the percentage remaining for each bar.'
  },
  'precision-target': {
    icon: 'eye', title: 'Your selected target',
    detail: 'At close range, read the distance to your active target in tenths of a meter. Its health percentage appears only when health is already visible.'
  },
  'radar-compass': {
    icon: 'radio', title: 'Your camera direction',
    detail: 'See which way the camera faces in degrees and compass directions beside the radar range.'
  }
});
const dot = '<span class="dot" aria-hidden="true"></span>';
const isPalette = manifest => manifest.capability === 'web.palette/1';
const isHud = manifest => manifest.capability === 'web.hud/1';
export const isPainting = manifest => manifest?.capability === 'web.painting/1';
export const paintingLabel = 'Tatooine style 02';
export const vitalsTarget = VITALS_TEXT;
export const isTypography = m => m?.capability === TYPOGRAPHY;
export const targetLabel = target => target === vitalsTarget ? 'vitals text size' :
  adapterAt(target)?.title ?? target.replace('.Highlight', ' highlight');
export const targetChoice = target => adapterAt(target) ? 'a setting for ' + targetLabel(target) : 'a ' + targetLabel(target);
export const adapterAvailable = (boot, m) => {
  const { adapter, bytes } = selection(m);
  return supportsSettings(boot, [{ family:familyOf(adapter), bytes }]);
};
const adapterTerms = m => {
  const adapter = adapterFor(m?.capability);
  return adapter ? ['client adapters', selection(m).custom ? 'custom' : 'preset', m.capability, adapter.target,
    describeSetting(m), adapter.description] : [];
};
// Match the resolver's full effect. Two identically sized settings can
// introduce different HUD features through their required releases.
export const typographyKey = m => JSON.stringify([m.step, m.overflow, Object.entries(m.requires)[0]]);
// A text winner cannot override an exact dependency, even for a text
// setting that would become inactive. Include direct HUD selections too.
export function conflictingHuds(rows) {
  const first = new Map(), conflicts = new Set();
  function include(id, version) {
    if (!first.has(id)) first.set(id, version);
    else if (first.get(id) !== version) conflicts.add(id);
  }
  for (const row of rows) {
    if (!isTypography(row)) continue;
    const [[id, version]] = Object.entries(row.requires);
    include(id, version);
  }
  for (const row of rows)
    if (row && isHud(row) && first.has(row.id)) include(row.id, row.version);
  return conflicts;
}
export function typographyLabel(m) {
  const size = m.step === 'largest' ? 'Largest' : 'Larger';
  const fallback = m.overflow === 'stock' ? 'original size if tight'
    : m.step === 'largest' ? 'try larger, then original' : 'step down to original';
  return `${size} vitals text · ${fallback}`;
}
const typographyTerms = ['ground hud health action vitals text size accessibility typography font larger'];
const sceneName = scene => scene === 'ground' ? 'Ground' : 'Space';
const latestRelease = project => project.releases.reduce((a, b) =>
  compareVersions(a.manifest.version, b.manifest.version) > 0 ? a : b);
const latestRevision = collection => collection.revisions.reduce((a, b) => a.revision > b.revision ? a : b);
const findProject = (catalog, id) => catalog.projects.find(project => project.id === id);
const releaseAt = (project, version) => project?.releases.find(row => row.manifest.version === version);
const previewSubjects = (ctx, id) => ctx.state.localPreviews?.find(item => item.id === id)?.subjects ?? [];
const flatPreview = subject => subject.kind === 'scene' || subject.kind === 'surface';

function projectInfo(manifest) {
  const preset = selection(manifest);
  if (preset) return { category:'adapter', icon:'settings', label:preset.adapter.title, scope:preset.choice.label };
  if (isTypography(manifest))
    return { category: 'typography', icon: 'user', label: 'Text size',
      scope: manifest.step === 'largest' ? 'Largest vitals text' : 'Larger vitals text' };
  if (isPainting(manifest))
    return { category: 'painting', icon: 'image', label: 'Painting', scope: paintingLabel };
  if (isHud(manifest)) {
    const [first] = manifest.features;
    const single = manifest.features.length === 1;
    return { category: 'hud', icon: single ? hudInfo[first].icon : 'monitor', label: 'Ground HUD',
      scope: single ? hudLabels[first] : `${manifest.features.length} HUD readouts` };
  }
  if (isPalette(manifest))
    return { category: 'palette', icon: 'palette', label: 'Palette', scope: 'Ground & space' };
  return { category: 'accent', icon: 'spark', label: 'Accent', scope: `${sceneName(manifest.scene)} highlight` };
}

function describe(kind, obj) {
  if (kind === 'preview') {
    return { category: kind, icon: 'image', label: 'Preview',
      version: `About ${obj.approximateGB} GB · TRE`, scope: 'Client only · In development', date: obj.publishedAt ?? '' };
  }
  if (kind === 'feature') {
    return { category: kind, icon: 'globe', label: 'Galaxy project',
      version: obj.delivery ? `Client files v${obj.delivery.version}` : 'Source only',
      scope: obj.delivery ? 'Players & operators' : 'Operator required', date: obj.publishedAt ?? '' };
  }
  if (kind === 'collection') {
    const revision = latestRevision(obj);
    return { category: kind, icon: 'layers', label: 'Collection', version: `Revision ${revision.revision}`,
      scope: `${revision.required.length} required · ${revision.optional.length} optional`, date: revision.publishedAt };
  }
  const { manifest, publishedAt } = latestRelease(obj);
  return { ...projectInfo(manifest), version: `v${manifest.version}`, date: publishedAt, manifest };
}

function bookmark({ state, esc, icon }, kind, obj, compact = false) {
  if (kind === 'preview' && state.mode !== 'catalog') return '';
  const key = `${kind}/${obj.id}`;
  const saved = state.saved.includes(key);
  const title = esc(`${saved ? 'Remove from saved' : 'Save'} · ${obj.title}`);
  return `<button type="button" class="${compact ? 'tool' : 'btn soft'}" data-bookmark="${esc(key)}"
    aria-label="${title}" title="${title}" aria-pressed="${saved}">${icon('save')}${compact ? '' : saved ? 'Saved' : 'Save'}</button>`;
}

function follow({ state, esc, icon }, kind, obj) {
  if (kind === 'preview' && state.mode !== 'catalog') return '';
  const key = `${kind}/${obj.id}`;
  const on = state.following.includes(key);
  return `<button type="button" class="btn ${on ? 'following' : 'soft'}" data-follow="${esc(key)}"
    aria-pressed="${on}" aria-label="${on ? 'Unfollow' : 'Follow'} ${esc(obj.title)}">
    ${icon(on ? 'check' : 'plus')}${on ? 'Following' : 'Follow'}</button>`;
}

function sourceLink({ esc, icon, state }, kind, entry, style = 'smallbtn') {
  if (!entry.source) return '';
  // External links always leave the manager in a separate tab.
  const url = new URL(entry.source);
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  const referral = communityEnabled(state) && url.origin !== location.origin
    ? ` data-community-referral="${esc(kind + '/' + entry.id)}"` : '';
  return `<a class="${esc(style)}" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer"${referral}>
    ${icon('link')} View source on ${esc(url.hostname)}</a>`;
}

// Use SVG presentation attributes so that swatches also work under style-src 'self'.
function swatch(color) {
  if (!/^[A-F0-9]{6}$/.test(color)) return '';
  return `<svg class="catalog-swatch" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
    <rect width="32" height="32" rx="5" fill="#${color}"/></svg>`;
}

function colorStrip(manifest) {
  const colors = isPalette(manifest) ? fields.map(field => manifest.ground[field]) : [manifest.color];
  return `<span class="catalog-strip" aria-hidden="true">${colors.map(swatch).join('')}</span>`;
}

export function card(ctx, kind, obj, meta = describe(kind, obj)) {
  const { art, esc, icon } = ctx;
  const ship = kind === 'feature' && localShip(ctx, obj);
  const subjects = kind === 'preview' ? previewSubjects(ctx, obj.id) : [];
  const model = subjects.length && ctx.route === 'discover' && ctx.query.trim()
    ? matchingSubjects(subjects, normalize(ctx.query.trim()).split(/\s+/)).selected : null;
  const player = kind === 'feature' && obj.id === ctx.state.player?.id && ctx.state.player;
  const recent = ctx.route === 'discover' && view.order === 'recent';
  const target = kind + '/' + obj.id + (model ? '?subject=' + encodeURIComponent(model.id) : '');
  const badge = kind === 'project' ? '' : kind === 'feature' && !obj.delivery ? 'yellow' : 'gold';
  return `<article class="tile catalog-tile wrap" data-listing="${esc(kind + '/' + obj.id)}">
    <div class="photo">${kind === 'preview' ? previewCover(ctx, obj, false, model?.id) : ship ? shipPoster(ctx, obj)
      : isPainting(meta.manifest) ? paintingThumbnail(ctx, meta.manifest)
      : captureCover(ctx, kind, obj) || `<img src="${esc(art(obj.art))}" loading="lazy" alt="">`}
      ${kind === 'project' ? captureInset(ctx, kind, obj) : ''}
      ${subjects.length ? '' : `<span class="tag">${icon(meta.icon)}${esc(meta.label)}${ship ? ' · 3D' : ''}</span>`}
      ${meta.category === 'palette' || meta.category === 'accent' ? colorStrip(meta.manifest) : ''}
    </div>
    <div class="detail">
      ${subjects.length ? `<span class="eyebrow">${icon('image')} Private preview</span>` : ''}
      <h3><a href="#${esc(target)}">${esc(obj.title)}</a></h3>
      <div class="small byline"><span>${esc(obj.by)}</span>${dot}<span>${esc(meta.version)}</span></div>
      ${player ? `<small>${esc(player.galaxy)} · Player files v${esc(player.version)} · ${esc(player.credit)}</small>` : ''}
      ${recent ? meta.date ? `<time class="small" datetime="${esc(meta.date)}">${esc(meta.date.slice(0, 10))}</time>`
        : '<small>Revision date unavailable</small>' : ''}
      <p>${esc(obj.description)}</p>
      ${kind === 'preview' ? '' : renderSignals(ctx, kind, obj)}
      ${kind === 'project' ? `<details class="catalog-license"><summary>License</summary>
        <p>${esc(obj.license)}</p></details>` : ''}
      <div class="card-bottom">
        <span class="badge ${badge}">${esc(meta.scope)}</span>${bookmark(ctx, kind, obj, true)}
      </div>
    </div>
  </article>`;
}

function entries(catalog) {
  const rows = [];
  for (const [kind, objects] of [
    ['project', catalog.projects], ['collection', catalog.collections], ['feature', catalog.features],
    ['preview', catalog.previews ?? []]
  ]) {
    for (const obj of objects) rows.push({ kind, obj, meta: describe(kind, obj) });
  }
  const rank = { preview: -1, hud: 0, typography: 1, collection: 2, feature: 3, painting: 4, palette: 5, accent: 6, adapter: 7 };
  return rows.sort((a, b) => rank[a.meta.category] - rank[b.meta.category]);
}

const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

function hudTerms(manifest) {
  return ['ground hud readouts', ...manifest.features.flatMap(id =>
    [id, hudLabels[id], hudInfo[id].title, hudInfo[id].detail])];
}

const paintingTerms = ['paintings artwork pictures frames starport interiors', paintingLabel];

// Index all release notes, including those on older versions. Collection searches
// also match the titles, creators and versions of their referenced projects.
function searchText({ obj, kind, meta }, projects) {
  const parts = [obj.id, obj.title, obj.description, obj.by, meta.label, meta.version, meta.scope,
    obj.license, obj.requirement, obj.source];
  if (kind === 'project') {
    parts.push(isPainting(meta.manifest) ? 'personal' : 'personal interface');
    for (const { manifest: m, notes } of obj.releases) {
      parts.push(notes, m.version, `v${m.version}`, m.capability, m.label, m.key, m.scene, m.field);
      if (isHud(m)) {
        parts.push(...hudTerms(m));
      } else if (adapterFor(m.capability)) {
        parts.push(...adapterTerms(m));
      } else if (isTypography(m)) {
        parts.push(...typographyTerms, m.target, m.step, m.overflow);
        for (const [id, version] of Object.entries(m.requires)) parts.push(id, projects.get(id)?.title, version);
      } else if (isPainting(m)) {
        parts.push(...paintingTerms, m.targetId);
      } else if (isPalette(m)) {
        parts.push('colors colours palettes', ...fields);
        for (const field of fields) parts.push(`#${m.ground[field]}`, `#${m.space[field]}`);
      } else {
        parts.push('colors colours accents', `#${m.color}`);
        for (const [id, version] of Object.entries(m.requires)) parts.push(id, projects.get(id)?.title, version);
      }
    }
  } else if (kind === 'collection') {
    parts.push('collections');
    for (const revision of obj.revisions) {
      parts.push(revision.notes, `revision ${revision.revision}`);
      for (const ref of [...revision.required, ...revision.optional]) {
        const project = projects.get(ref.project);
        parts.push(ref.project, ref.version, project?.title, project?.by);
        const manifest = releaseAt(project, ref.version)?.manifest;
        if (manifest && isHud(manifest)) parts.push(...hudTerms(manifest));
        parts.push(...adapterTerms(manifest));
        if (isTypography(manifest)) parts.push(...typographyTerms, manifest.step, manifest.overflow);
        if (isPainting(manifest)) parts.push(...paintingTerms, manifest.targetId);
      }
    }
  } else if (kind === 'preview') {
    parts.push('textures models meshes graphics remaster client visual preview');
  } else {
    parts.push('galaxies server source');
    if (obj.delivery) parts.push(obj.delivery.galaxy, 'launcher server kit download home setup');
  }
  return normalize(parts.join(' '));
}

function featured(rows, ctx) {
  const kit = rows.find(row => row.kind === 'collection' && row.obj.id === 'pilots-field-kit');
  const projects = rows.filter(row => row.meta.category === 'hud').slice(0, 3);
  const gallery = rows.find(row => row.kind === 'feature' && localShip(ctx, row.obj));
  const source = gallery || rows.find(row => row.kind === 'feature');
  const picks = [kit, rows.find(row => row.kind === 'preview'), ...projects];
  const preset = rows.find(row => row.meta.category === 'adapter');
  if (preset) picks.push(preset);
  return (gallery ? [gallery, ...picks] : [...picks, source]).filter(Boolean);
}

function hero(ctx, choices) {
  if (!choices.length) return '<div class="lead"><h1>Discover</h1></div>';
  const { esc, art, icon } = ctx;
  const index = view.slide % choices.length;
  const { obj, meta, kind } = choices[index];
  const gallery = kind === 'feature' && localShip(ctx, obj);
  const privateGallery = kind === 'preview' && previewSubjects(ctx, obj.id).length > 0;
  const action = privateGallery ? 'Compare originals and HD' : gallery ? 'Explore in 3D'
    : kind === 'preview' ? 'View preview' : kind === 'collection' ? 'Explore collection'
    : kind === 'feature' ? obj.delivery ? 'Files and setup' : 'View project' : 'View mod';
  const count = value => String(value).padStart(2, '0');
  const summary = gallery
    ? 'Orbit the hull, walk up the ramp to the pilot seat, and inspect the original textures. Noncommercial use only.'
    : obj.description;
  return `<h1 class="catalog-page-title">Discover</h1>
  <section class="hero media catalog-hero wrap" aria-label="Featured in the catalog">
    ${kind === 'preview' ? previewCover(ctx, obj, true) : (kind === 'feature' && shipPoster(ctx, obj, true)) ||
      captureCover(ctx, kind, obj, true) || `<img class="cover" src="${esc(art(obj.art))}" alt="">`}
    <div class="shade"></div>
    ${captureInset(ctx,kind,obj)}
    <div class="hero-content" aria-live="polite">
      <span class="eyebrow">${icon(meta.icon)} ${privateGallery ? 'Private preview'
        : 'Featured ' + (meta.category === 'hud' ? 'HUD mod' : meta.label.toLowerCase())}</span>
      <h2 class="catalog-feature-title">${esc(obj.title)}</h2>
      <div class="who"><span>By ${esc(obj.by)}</span>${dot}<span>${esc(meta.version)}</span></div>
      <p>${esc(summary)}</p>
      <div class="actions"><a href="#${kind}/${esc(obj.id)}" class="btn primary">${action} ${icon('arrow')}</a>
        ${bookmark(ctx, kind, obj)}</div>
    </div>
    ${choices.length < 2 ? '' : `<div class="hero-pips">
      <span><strong>${count(index + 1)}</strong>
        <progress value="${index + 1}" max="${choices.length}" aria-label="Featured listing"></progress>
        ${count(choices.length)}</span>
      <button type="button" data-catalog-slide="-1" aria-label="Previous feature">${icon('back')}</button>
      <button type="button" data-catalog-slide="1" aria-label="Next feature">${icon('arrow')}</button>
    </div>`}
  </section>`;
}

function matchingSubjects(subjects, terms) {
  const words = [...new Set(terms.filter(Boolean))];
  const phrase = terms.join(' ');
  const ranked = subjects.map(subject => {
    const title = normalize(subject.title), id = normalize(subject.id);
    const hits = words.filter(term => title.includes(term) || id.includes(term) || subject.kind === term).length;
    return { subject, score: phrase && (title === phrase || id === phrase) ? words.length + 1 : hits };
  }).filter(row => row.score).sort((a, b) => b.score - a.score);
  // Extra words can match the parent listing. A tie between subjects should
  // open its overview rather than imply a particular subject was requested.
  return {
    matches: ranked.map(row => row.subject),
    selected: ranked[0]?.score > (ranked[1]?.score ?? 0) ? ranked[0].subject : null,
  };
}

function galleryShortcuts(ctx, terms, results) {
  const { state, esc, icon } = ctx;
  const links = [];
  const add = (href, file, title, hint, cabin = false) => {
    if (!file && cabin) return;
    links.push(`<a href="#${esc(href)}" title="${esc(hint)}" class="${cabin ? 'is-cabin' : ''}">
      ${file ? `<img alt="" src="preview-media/${encodeURIComponent(file)}">` : icon('image')}
      <span>${esc(title)}</span>${icon('next')}
    </a>`);
  };
  const ship = state.localShip;
  const listed = (kind, id) => results.some(row=>row.kind === kind && row.obj.id === id);
  if (ship && listed('feature',ship.id)) add('feature/'+ship.id+'?view=pilot', ship.posters?.cabin, 'Cockpit', 'Open the Razor Crest pilot view', true);
  for (const item of state.localPreviews ?? []) {
    if (!listed('preview',item.id)) continue;
    const { matches } = matchingSubjects(item.subjects,terms);
    // Give each kind of comparison a place in the short strip. Search keeps
    // its own relevance order even when one type has many more examples.
    const representatives = ['scene', 'model', 'surface'].map(kind => item.subjects.find(s => (s.kind || 'model') === kind));
    const examples = matches.length ? matches : new Set([...representatives.filter(Boolean), ...item.subjects]);
    for (const subject of examples) {
      if (links.length >= 5) break;
      add('preview/'+item.id+'?subject='+encodeURIComponent(subject.id), subject.poster, subject.title,
        'Compare ' + subject.title + (flatPreview(subject) ? '' : ' in 3D'));
    }
  }
  if (!links.length) return '';
  return `<nav class="catalog-3d" aria-label="Jump to a preview">
    <span class="eyebrow">${icon('box')} Open preview</span>
    <div>${links.join('')}</div>
  </nav>`;
}

const communityOrders = [
  ['trending','Trending this week'], ['downloads','Most downloaded'],
  ['rating','Highest rated'], ['endorsements','Most endorsed']
];

function discover(ctx) {
  const { state, esc, icon, query = '' } = ctx;
  if (view.query !== query) {
    view.limit = batchSize;
    view.query = query;
  }
  const rows = entries(state.catalog);
  const url = new URLSearchParams(location.hash.split('?')[1]);
  view.category = url.get('category') || 'all';
  view.order = url.get('sort') || 'featured';
  // Preserve links saved before the filter was separated from sort order.
  view.saved = url.get('saved') === '1' || view.order === 'saved';
  const included = row => !view.saved || state.saved.includes(`${row.kind}/${row.obj.id}`);
  const choices = featured(rows.filter(included), ctx);
  view.slideCount = choices.length;
  const slide = Number(url.get('pick'));
  view.slide = Number.isInteger(slide) && slide > 0 && slide <= choices.length ? slide-1 : 0;
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean);
  const available = categories.filter(([category]) => category === 'all' || rows.some(row => row.meta.category === category));
  const sortOptions = communityEnabled(state) ? [...orders, ...communityOrders] : orders;
  if (!sortOptions.some(([value]) => value === view.order)) view.order = 'featured';
  if (!available.some(([category]) => view.category === category)) view.category = 'all';
  const projects = new Map(state.catalog.projects.map(project => [project.id, project]));
  const results = rows.filter(row => {
    if (view.category !== 'all' && row.meta.category !== view.category) return false;
    if (!included(row)) return false;
    if (!terms.length) return true;
    const examples = row.kind === 'preview' && state.localPreviews?.find(item=>item.id===row.obj.id);
    const player = row.kind === 'feature' && row.obj.id === state.player?.id && state.player;
    const hosted = player ? ' ' + normalize([player.galaxy, 'v' + player.version, player.credit].join(' ')) : '';
    const text = searchText(row, projects) + hosted + (row.kind === 'feature' && localShip(ctx, row.obj)
      ? ' 3d model mesh textures exterior interior ship cockpit pilot terminal ramp cabin'
      : examples ? ' private ' + normalize(examples.subjects.map(s =>
        [s.id, s.title, flatPreview(s) ? s.kind : '3d'].join(' ')).join(' ')) : '');
    return terms.every(term => text.includes(term));
  });
  if (view.order === 'az') results.sort((a, b) => a.obj.title.localeCompare(b.obj.title, 'en'));
  if (view.order === 'recent') results.sort((a, b) => b.meta.date.localeCompare(a.meta.date));
  const field = {trending:'score',downloads:'downloads',rating:'average',endorsements:'endorsements'}[view.order];
  if (field && ctx.community) {
    const signals = row => ctx.community.entries[row.kind+'/'+row.obj.id];
    const value = row => signals(row)?.[field] ?? -1;
    const ranking = row => ({ key: row.kind + '/' + row.obj.id, entry: signals(row) });
    if (view.order === 'trending') results.sort((a, b) => compareTrending(ranking(a), ranking(b)));
    else results.sort((a,b) => value(b)-value(a) || (view.order === 'rating'
      ? (signals(b)?.ratings ?? 0) - (signals(a)?.ratings ?? 0) : 0));
  }
  if (ctx.restoreView) {
    const { limit, open, listing } = ctx.restoreView;
    const retained = new Set([...open, listing]);
    const last = results.findLastIndex(row => retained.has(row.kind + '/' + row.obj.id));
    view.limit = Math.max(batchSize, limit, Math.ceil((last + 1) / batchSize) * batchSize);
  }

  return `${terms.length ? `<div class="pair">
    <h1 class="query-title wrap">“${esc(query.trim())}”</h1>
    <button type="button" class="smallbtn soft" data-catalog-clear>${icon('close')} Clear search</button>
  </div>` : hero(ctx, choices)}${galleryShortcuts(ctx, terms, results)}
  <section id="catalog" aria-labelledby="catalog-heading">
    <div class="headline"><h2 id="catalog-heading">${terms.length ? 'Search results' : 'Browse the catalog'}</h2>
      <div class="actions">
        <label class="catalog-saved"><input type="checkbox" data-catalog-saved${view.saved ? ' checked' : ''}> Saved only</label>
        <select class="selector" data-catalog-order aria-label="Sort results">
          ${sortOptions.map(([value, label]) => `<option value="${value}" ${view.order === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="pair">
      <div class="filters" role="group" aria-label="Filter by category">
        ${available.map(([key, label]) => `<button type="button" class="chip${view.category === key ? ' on' : ''}"
          data-catalog-category="${key}" aria-pressed="${view.category === key}">${label}</button>`).join('')}
      </div>
      <div class="actions">
        <span class="small" role="status">${results.length} ${results.length === 1 ? 'result' : 'results'}</span>
        ${terms.length && view.category !== 'all' ? '<button class="smallbtn soft" type="button" data-catalog-category="all">Search all categories</button>' : ''}
        ${terms.length || view.saved || view.category !== 'all' || view.order !== 'featured'
          ? '<button type="button" class="smallbtn soft" data-catalog-reset>Clear filters</button>' : ''}
      </div>
    </div>
    ${field && !ctx.community ? `<p class="small" role="status">${ctx.communityLoading ? 'Loading activity…' :
      'Activity is unavailable. Showing the catalog in its usual order.'}</p>` : ''}
    ${results.length ? `<div class="cards${results.length <= 6 ? ' three' : ''}">${results.slice(0, view.limit).map(row => card(ctx, row.kind, row.obj, row.meta)).join('')}</div>`
      : rows.length ? `<div class="box topGap">
        <h3>${view.saved ? 'No saved items match' : 'No matches'}</h3>
        <p>Try a title, creator or feature such as health, compass or painting.</p>
      </div>` : '<div class="box topGap"><h3>The catalog is empty</h3><p>Open a shared project or check for catalog updates.</p></div>'}
    ${view.limit < results.length ? `<button type="button" class="btn topGap" data-catalog-more>
      Show ${Math.min(batchSize, results.length - view.limit)} more ${icon('down')}</button>` : ''}
  </section>
  <section class="box topGap catalogCTA"><div class="pair full">
    <div class="info"><span class="eyebrow">${icon('pencil')} Creator tools</span>
      <h2>${state.catalog.projects.length ? 'Build a collection or make a painting' : 'Make a personal painting'}</h2>
      <p>${state.catalog.projects.length ? 'Pick exact releases to share, or crop your artwork for a gallery frame.'
        : 'Crop your artwork to fit a gallery frame on your Web Client.'}</p>
    </div>
    <div class="actions">
      ${state.catalog.projects.length ? `<a href="#compose" class="btn">${icon('layers')} Create collection</a>` : ''}
      <a href="#tools/painting" class="btn soft">${icon('image')} Create painting</a>
    </div>
  </div></section>`;
}

function crumb({ esc, icon }, title) {
  return `<nav class="crumb wrap" aria-label="Breadcrumb"><a href="#discover">Discover</a>
    ${icon('next')}<strong>${esc(title)}</strong></nav>`;
}

function missing(ctx, project) {
  return `<div class="box wrap"><h1>${project ? 'Release unavailable' : 'Listing unavailable'}</h1>
    <p>${project ? 'This exact version is missing from the current catalog.' : 'This listing is missing from the current catalog.'}</p>
    ${project ? `<a class="btn" href="#project/${ctx.esc(project.id)}">See available versions</a>` : ''}
    <a class="btn soft" href="#discover">Browse the catalog</a></div>`;
}

function colorValue({ esc }, color) {
  return `<span class="catalog-color">${swatch(color)}<code>#${esc(color)}</code></span>`;
}

function hudChanges({ esc, icon, state }, manifest) {
  return `<div class="list">${manifest.features.map(id => {
    const info = hudInfo[id];
    return `<div class="rowEntry catalog-readout">
      <span class="catalog-readout-icon">${icon(info.icon)}</span>
      <div class="column flex"><h3>${esc(info.title)}</h3><p>${esc(info.detail)}</p></div>
    </div>`;
  }).join('')}</div>
  <small>Each HUD mod works on its own. You can combine them in a profile, and shared readouts appear only once.</small>
  ${state.mode === 'local' && !state.boot.supportsHud
    ? '<p class="callout attn">You can save this mod in a profile. Applying it requires a Web Client build with HUD support.</p>' : ''}
  <a class="smallbtn" href="#hud/${esc(manifest.id)}/${esc(manifest.version)}">${icon('pencil')} Customize HUD</a>
  ${manifest.features.includes('vitals') ? '<a class="smallbtn soft" href="#typography">Open vitals text editor</a>' : ''}`;
}

// The decoder maps the texture onto the known frame face. Never substitute
// stock imagery, serialize the pixels into HTML, or show an empty canvas.
export async function showPaintingPreview(container, manifest, label, mip = 0) {
  try {
    const { showPainting } = await import('../tools/painting-format.mjs');
    if (!container.isConnected) return;
    const canvas = document.createElement('canvas');
    showPainting(canvas, manifest, mip);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
    container.replaceChildren(canvas);
  } catch {
    container.textContent = 'Painting preview unavailable.';
  }
}

export function paintingThumbnail({ esc }, manifest) {
  return `<span class="catalog-thumbnail" data-painting-project="${esc(manifest.id)}"
    data-painting-version="${esc(manifest.version)}">Loading…</span>`;
}

export function bindPaintingThumbnails(ctx, root = ctx.root, incoming = null) {
  for (const container of root.querySelectorAll('[data-painting-project]')) {
    const { paintingProject: id, paintingVersion: version } = container.dataset;
    // Inspect a file using its own bytes, even if a conflicting catalog entry exists.
    const project = incoming?.id === id ? incoming : findProject(ctx.state.catalog, id);
    const manifest = releaseAt(project, version)?.manifest;
    if (isPainting(manifest)) {
      void showPaintingPreview(container, manifest, `${project.title} · v${version}`, container.closest('.photo') ? 1 : 2);
    } else container.textContent = 'Painting unavailable.';
  }
}

function paintingChanges({ state, icon }) {
  return `<p>Every frame that uses this texture shows the same picture on your Web Client, including frames in starport interiors. Other players keep their own view.</p>
    <p>Choose one painting for this frame in each profile. You can use it on its own or with HUD mods and interface colors.</p>
    ${state.mode === 'local' && !state.boot.supportsPainting
      ? '<p class="callout attn">You can save a painting in a profile. Applying it requires a Web Client build with painting support.</p>' : ''}
    <small>The preview shows the mapped artwork. In game, the original texture must match the supported version.</small>
    <a class="lnk row" href="#tools/painting">${icon('pencil')} Open Painting Studio</a>`;
}

function releaseData({ esc }, manifest) {
  const details = isPainting(manifest)
    ? { id: manifest.id, version: manifest.version, capability: manifest.capability,
        requires: manifest.requires, targetId: manifest.targetId, baseSha256: manifest.baseSha256 }
    : manifest;
  return `<details><summary>Release ${isPainting(manifest) ? 'metadata' : 'data'}</summary>
    <pre>${esc(JSON.stringify(details, null, 2))}</pre></details>`;
}

function paletteColors(ctx, manifest) {
  return `<p><strong>${ctx.esc(manifest.label)}</strong> defines seven interface colors for each scene.</p>
    <div class="tableWrap"><table class="catalog-colors" aria-label="Palette values by scene">
      <thead><tr><th scope="col">Color</th><th scope="col">Ground</th><th scope="col">Space</th></tr></thead>
      <tbody>${fields.map(field => `<tr>
        <th scope="row">${labels[field]}</th>
        <td>${colorValue(ctx, manifest.ground[field])}</td>
        <td>${colorValue(ctx, manifest.space[field])}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

function typographyChanges({ state, esc, icon }, manifest) {
  const [[id, version]] = Object.entries(manifest.requires);
  const project = findProject(state.catalog, id);
  const hud = releaseAt(project, version)?.manifest;
  const available = !dependencyIssue(manifest, hud);
  const extras = hud?.features?.filter(key => key !== 'vitals').map(key => hudLabels[key]) ?? [];
  const fallback = manifest.step === 'largest' && manifest.overflow === 'step-down'
    ? 'If either value would overlap or clip, both try the next smaller size before returning to the original size.'
    : 'If either value would overlap or clip, both return to the original size.';
  return `<p>Enlarge your health and action numbers together on the ground. Targets and space displays keep their usual size.</p>
    <p>${fallback}</p>
    <p>Requires <a href="#project/${esc(id)}/${esc(version)}">${esc(project?.title ?? id)} v${esc(version)}</a> for the readouts.
      ${extras.length ? 'That release also adds ' + esc(extras.join(' and ')) + '.' : ''}</p>
    ${!available ? '<p class="callout attn">The required HUD release with health and action is unavailable.</p>'
      : state.mode === 'catalog' ? '<small>Open the required HUD release locally before importing this text size.</small>'
      : !state.boot?.supportsHud || !state.boot?.supportsTypography
        ? '<p class="callout attn">You can save this profile. Applying it needs a Web Client build with HUD and vitals text size support.</p>' : ''}
    <a class="smallbtn" href="#typography/${esc(manifest.id)}/${esc(manifest.version)}">${icon('pencil')} Customize text size</a>`;
}

function adapterChanges({ state, esc, icon, link }, manifest) {
  const { adapter, choice, custom } = selection(manifest);
  const params = custom && adapter.custom.values(choice.value);
  return `<p>${esc(adapter.description)}</p>
    ${custom ? `<ul class="tight">${adapter.custom.controls.map(field => {
      const value = params[field.name];
      const label = field.kind === 'choice' ? field.choices.find(option => option.value === value).label :
        field.kind === 'rgb' ? '#' + value : value;
      return `<li>${esc(field.label)} · ${field.kind === 'rgb' ? swatch(value) : ''} ${esc(label)}</li>`;
    }).join('')}</ul>` : ''}
    <small>Matching settings share one effect. Choose between different settings in profile review.</small>
    ${state.mode === 'local' && !adapterAvailable(state.boot, manifest)
      ? '<p class="callout attn">Save the profile now. Applying this setting requires a compatible Web Client build.</p>' : ''}
    <div class="actions">
      <a class="smallbtn" href="#adapters/${esc(manifest.id)}/${esc(manifest.version)}">${icon('pencil')} Edit setting</a>
      ${link('interfaces/' + manifest.capability, 'Interface requirements', 'smallbtn soft')}
    </div>`;
}

function accentColors(ctx, manifest) {
  const { state, esc } = ctx;
  const [[id, version]] = Object.entries(manifest.requires);
  const project = findProject(state.catalog, id);
  const palette = releaseAt(project, version)?.manifest;
  const original = palette?.[manifest.scene]?.[manifest.field];
  return `<p>This accent replaces only the ${esc(manifest.scene)} highlight.
      It requires <a href="#project/${esc(id)}/${esc(version)}">${esc(project?.title || id)} v${esc(version)}</a>${project ? ` by ${esc(project.by)}` : ''}.</p>
    <div class="catalog-compare full">
      <div class="column"><span class="small">Original highlight</span>
        ${original ? colorValue(ctx, original) : '<span class="warn">Unavailable</span>'}</div>
      <div class="column"><span class="small">With accent</span>${colorValue(ctx, manifest.color)}</div>
    </div>
    ${state.mode === 'catalog' ? '<p>Import the required palette first if your local catalog does not have it.</p>' : ''}`;
}

function related(ctx, manifest) {
  const { state: { catalog }, esc, art, icon } = ctx;
  const rows = [];
  function add(path, obj, detail, color, picture) {
    rows.push(`<a class="rowEntry catalog-related" href="#${esc(path)}">
      ${picture ? paintingThumbnail(ctx, picture) : `<img loading="lazy" alt="" src="${esc(art(obj.art))}">`}
      <span class="column flex"><strong>${esc(obj.title)}</strong>
        <span class="small">${esc(detail)} · ${esc(obj.by)}</span></span>
      ${color ? swatch(color) : ''}${icon('next')}</a>`);
  }
  const matches = ref => ref.project === manifest.id && ref.version === manifest.version;
  for (const collection of catalog.collections) {
    const revisions = collection.revisions.filter(row => row.required.some(matches) || row.optional.some(matches));
    if (!revisions.length) continue;
    const revision = latestRevision({ revisions });
    add(`collection/${collection.id}/${revision.revision}`, collection,
      `${revision.required.some(matches) ? 'Required' : 'Optional'} in revision ${revision.revision}`);
  }
  const base = isPalette(manifest) ? [manifest.id, manifest.version] : Object.entries(manifest.requires)[0];
  for (const project of catalog.projects) {
    if (project.id === manifest.id) continue;
    if (isTypography(manifest) || isHud(manifest)) {
      const [id, version] = isHud(manifest) ? [manifest.id, manifest.version] : base;
      const releases = project.releases.filter(({ manifest: m }) => isTypography(m) && m.requires[id] === version);
      if (releases.length) {
        const other = latestRelease({ releases }).manifest;
        add(`project/${project.id}/${other.version}`, project, `${typographyLabel(other)} · v${other.version}`);
      }
      if (isTypography(manifest)) continue;
    }
    if (isHud(manifest)) {
      const other = latestRelease(project).manifest;
      if (!isHud(other) || other.features.every(id => manifest.features.includes(id))) continue;
      add(`project/${project.id}/${other.version}`, project,
        `${other.features.map(id => hudLabels[id]).join(', ')} · v${other.version}`);
    } else if (isPainting(manifest)) {
      const other = latestRelease(project).manifest;
      if (!isPainting(other) || other.targetId !== manifest.targetId) continue;
      add(`project/${project.id}/${other.version}`, project, `Alternative for this frame · v${other.version}`, null, other);
    } else if (adapterFor(manifest.capability)) {
      const other = latestRelease(project).manifest;
      if (other.capability !== manifest.capability) continue;
      add(`project/${project.id}/${other.version}`, project, `${describeSetting(other)} · v${other.version}`);
    } else if (base) {
      const releases = project.releases.filter(({ manifest: other }) => other.requires[base[0]] === base[1]);
      if (!releases.length) continue;
      const other = latestRelease({ releases }).manifest;
      add(`project/${project.id}/${other.version}`, project,
        `${sceneName(other.scene)} highlight · v${other.version}`, other.color);
    }
  }
  if (!rows.length) return '';
  return `<section class="box"><h2>Related to this release</h2><div class="list">${rows.join('')}</div></section>`;
}

function releaseNotes(ctx, project, release) {
  const { esc } = ctx;
  const others = project.releases.filter(row => row !== release)
    .sort((a, b) => compareVersions(b.manifest.version, a.manifest.version));
  return `<section class="box">
    <div class="pair full"><h2>Release notes</h2><span class="badge gold">v${esc(release.manifest.version)}</span></div>
    <time class="small" datetime="${esc(release.publishedAt)}">${esc(release.publishedAt.slice(0, 10))}</time>
    <p>${esc(release.notes)}</p>
    ${others.length ? `<details><summary>Other versions (${others.length})</summary>
      ${others.map(row => `<div class="column tight">
        <a href="#project/${esc(project.id)}/${esc(row.manifest.version)}">v${esc(row.manifest.version)}</a>
        <p>${esc(row.notes)}</p></div>`).join('')}</details>` : ''}
  </section>`;
}

const selectedProfile = state => state.profiles.find(profile => profile.id === state.selected);

function profileActions(ctx, manifest) {
  const { state, esc, icon } = ctx;
  const profile = selectedProfile(state);
  if (!profile) return '<a class="btn" href="#library">Choose a profile</a>';
  const { id, version } = manifest;
  const pin = profile.items.find(ref => ref.project === id);
  const [[dependency, needed] = []] = Object.entries(manifest.requires);
  const dependencyPin = profile.items.find(ref => ref.project === dependency);
  const joint = dependencyPin && dependencyPin.version !== needed;
  const dependencyOwner = isTypography(manifest) ? 'text size' : 'accent';
  // Exclude both editable pins to identify requirements we cannot change
  // without editing a collection or another dependent release.
  const others = profile.items.filter(ref => ref.project !== id && ref.project !== dependency);
  const { items: otherItems, providers } = resolveProfile(state.catalog, { ...profile, items: others, winners: {} });
  const shared = otherItems.find(ref => ref.project === id);
  const messages = [];
  if (pin) messages.push(`You selected v${esc(pin.version)} separately.`);
  if (shared) {
    const link = `<a href="#project/${esc(id)}/${esc(shared.version)}">v${esc(shared.version)}</a>`;
    messages.push(`Another selection includes ${link}.${pin ? ' Removing your separate choice keeps that version.' : ''}`);
  }
  const conflict = otherItems.find(ref => ref.project === dependency && ref.version !== needed);
  if (conflict) {
    const project = findProject(state.catalog, dependency);
    messages.push(`Another selection needs ${esc(project?.title || dependency)} v${esc(conflict.version)}.
      This ${dependencyOwner} needs <a href="#project/${esc(dependency)}/${esc(needed)}">v${esc(needed)}</a>.`);
    messages.push(isTypography(manifest)
      ? 'Choose a HUD version first. Review which selections would change or be removed before saving.'
      : 'Review the other selection first.');
  }
  let action = '';
  if (pin?.version !== version && (!conflict || isTypography(manifest)) && (!shared || shared.version === version)) {
    if (conflict) action = 'Review HUD versions';
    else if (joint) {
      action = 'Review both changes';
      const project = findProject(state.catalog, dependency);
      messages.push(`This ${dependencyOwner} would also change your separate ${esc(project?.title || dependency)} selection
        from v${esc(dependencyPin.version)} to <a href="#project/${esc(dependency)}/${esc(needed)}">v${esc(needed)}</a>.`);
    } else if (pin) action = compareVersions(version, pin.version) > 0 ? 'Review update' : 'Review earlier version';
    else action = shared ? 'Keep separately' : 'Add to profile';
  }
  if (action && !pin && profile.items.length >= 64) {
    action = '';
    messages.push('This profile already has 64 independent mods. Remove one to make space.');
  }
  const paths = [...(shared ? providers[id] : []), ...(conflict ? providers[dependency] : [])];
  const needsReview = !action && (!pin || conflict || (shared && shared.version !== version));
  const included = (pin?.version === version || shared?.version === version) &&
    (!pin || pin.version === version) && (!shared || shared.version === version);
  const otherReleases = otherItems.filter(ref => ref.project !== id)
    .map(ref => releaseAt(findProject(state.catalog, ref.project), ref.version)?.manifest);
  const paintings = isPainting(manifest) && otherReleases.some(isPainting);
  const styles = isTypography(manifest) ? otherReleases.filter(isTypography) : [];
  const alternatives = styles.some(row => typographyKey(row) !== typographyKey(manifest));
  const preset = selection(manifest);
  const candidates = preset ? otherReleases.filter(m => m?.capability === manifest.capability) : [];
  const winner = profile.winners[preset?.adapter.target ?? (isTypography(manifest) ? vitalsTarget : 'painting')];
  const competing = candidates.some(m => selection(m).key !== preset.key);
  const coalesced = styles.some(row => row.id === winner && typographyKey(row) === typographyKey(manifest)) ||
    candidates.some(row => row.id === winner && selection(row).key === preset.key);
  const prefer = (paintings || alternatives || competing) && included && !conflict && winner !== id && !coalesced;
  if (candidates.length && (action || included)) {
    messages.push(!competing ? 'Matching settings share one effect on your client.' :
      winner ? `Your saved setting comes from ${esc(findProject(state.catalog, winner)?.title ?? winner)}. You can change it in review.`
        : 'These projects request different settings. Choose one in review.');
  }
  if (paintings && (action || included)) {
    messages.push(winner
      ? `Your saved painting is ${esc(findProject(state.catalog, winner)?.title ?? winner)}. You can change it in review.`
      : 'These paintings use the same frame. Choose which one to display in review.');
  }
  if (styles.length && !conflict && (action || included)) {
    if (!alternatives) messages.push('These mods share one vitals text setting. You’ll see it once.');
    else messages.push(winner
      ? `Your saved vitals text choice is ${esc(findProject(state.catalog, winner)?.title ?? winner)}. You can change it in review.`
      : 'Choose one text setting in review. HUD mods you selected separately stay active.');
  }
  return `<div class="info full">
    <div class="notice">${icon('user')}<span>${esc(profile.name)} profile</span></div>
    ${messages.length ? `<p>${messages.join(' ')}</p>` : ''}
    ${paths.length ? `<details${conflict ? ' open' : ''}><summary>Why this version?</summary>
      <ul class="small tight">${paths.map(path => `<li>${esc(path)}</li>`).join('')}</ul></details>` : ''}
    ${prefer ? `<button type="button" class="btn primary full" data-catalog-pin="prefer">
      ${paintings ? icon('image') + ' Use this painting' : preset ? icon('settings') + ' Use this setting' : icon('user') + ' Use this text size'}</button>` : ''}
    ${action ? `<button type="button" class="btn ${prefer ? '' : 'primary'} full" data-catalog-pin="${joint && !conflict ? 'pair' : 'set'}">
      ${icon(pin ? 'refresh' : 'plus')}${action}</button>` : ''}
    ${pin ? `<button type="button" class="btn full" data-catalog-pin="remove">
      ${icon('minus')}${shared ? 'Remove separate choice' : 'Review removal'}</button>` : ''}
    ${needsReview ? '<a class="smallbtn" href="#library">Review profile</a>' : ''}
  </div>`;
}

// Choosing a collection's preferred effect never creates a separate pin.
// Any remaining source can still supply a release after a pin is removed.
function reviewPin(ctx, manifest, action) {
  const { state } = ctx;
  const profile = selectedProfile(state);
  if (state.mode !== 'local' || !profile) return;
  const draft = structuredClone(profile);
  const { id, version } = manifest;
  const pin = draft.items.find(ref => ref.project === id);
  if (action === 'prefer' && isPainting(manifest)) draft.winners.painting = id;
  else if (action === 'prefer' && adapterFor(manifest.capability)) draft.winners[adapterFor(manifest.capability).target] = id;
  else if (action === 'prefer' && isTypography(manifest)) draft.winners[vitalsTarget] = id;
  else if (action === 'remove') draft.items = draft.items.filter(ref => ref.project !== id);
  else if (pin) pin.version = version;
  else draft.items.push({ project: id, version });
  if (action === 'pair') {
    const [[dependency, needed]] = Object.entries(manifest.requires);
    const dependencyPin = draft.items.find(ref => ref.project === dependency);
    if (!dependencyPin) throw new Error('This profile has changed. Reopen the mod to review it.');
    dependencyPin.version = needed;
  }

  // A palette itself may be the chosen original highlight. Preserve that
  // choice as long as the palette remains in the resolved selection.
  if (pin) {
    const { items } = resolveProfile(state.catalog, draft);
    const kept = new Set(items.map(ref => ref.project));
    for (const [target, winner] of Object.entries(draft.winners)) {
      if (!kept.has(winner)) delete draft.winners[target];
    }
  }
  return ctx.review(draft);
}

function projectPage(ctx, project, release) {
  const { esc, art, icon, state } = ctx;
  const { manifest } = release;
  const info = projectInfo(manifest);
  const hosted = state.mode === 'catalog';
  const painting = isPainting(manifest);
  const screenshots = capturePanel(ctx, 'project', project, manifest.version);
  const changes = isHud(manifest) ? hudChanges(ctx, manifest)
    : adapterFor(manifest.capability) ? adapterChanges(ctx, manifest)
    : isTypography(manifest) ? typographyChanges(ctx, manifest)
    : painting ? paintingChanges(ctx)
    : isPalette(manifest) ? paletteColors(ctx, manifest) : accentColors(ctx, manifest);
  const download = `${painting ? `<small>Includes artwork from every release through v${esc(manifest.version)}. Share only if you have permission for all of it.</small>` : ''}
    <button type="button" class="${hosted ? 'btn primary full' : 'smallbtn'}" data-catalog-export>
      ${icon('download')} ${painting ? 'Export project with artwork' : 'Download project JSON'}</button>`;
  return `${crumb(ctx, project.title)}
    <div class="split detailPage catalog-project wrap">
      ${screenshots || (painting ? `<figure class="catalog-painting full">
        <div class="catalog-picture" data-catalog-painting aria-live="polite">Loading artwork…</div>
        <figcaption class="small">${icon('image')} ${paintingLabel} · Artwork preview · v${esc(manifest.version)}</figcaption>
      </figure>` : `<div class="catalog-cover hero full">
        <img class="shot" src="${esc(art(project.art))}" alt="${esc(project.title)} cover illustration">
      </div>`)}
      <aside class="stack">
        <section class="box">
          <div class="eyebrow">${icon(info.icon)} Personal · ${esc(info.label)}</div>
          <h1>${esc(project.title)}</h1>
          <div class="row muted"><span>By ${esc(project.by)}</span>${dot}<span>v${esc(manifest.version)}</span></div>
          ${painting ? `<span class="small">${state.localIds.includes(project.id) ? 'Local project' : 'Catalog project'} · All matching frames on this client</span>` : ''}
          <p class="intro">${esc(project.description)}</p>
          ${hosted ? `${download}<small>Open this release in your local Web Client manager to review it in a profile.</small>`
            : profileActions(ctx, manifest)}
          <div class="row">${bookmark(ctx, 'project', project)}${follow(ctx, 'project', project)}</div>
        </section>
        ${renderSignals(ctx, 'project', project, true)}
        <section class="box">
          <h3>Credit and license</h3>
          <strong>${esc(project.by)}</strong><p>${esc(project.license)}</p>
          ${sourceLink(ctx, 'project', project)}
          ${!hosted ? download : ''}
          ${isPalette(manifest) ? `<a class="lnk row" href="#palette/${esc(project.id)}/${esc(manifest.version)}">
            ${icon('pencil')} Edit a copy in Studio</a>` : ''}
          ${manifest.capability === 'web.accent/1' ? `<a class="lnk row" href="#accent/${esc(project.id)}/${esc(manifest.version)}">
            ${icon('pencil')} Edit highlight color</a>` : ''}
        </section>
      </aside>
      <div class="stack catalog-info">
        <section class="box">
          <div class="pair full"><h2>What changes</h2><span class="badge gold">${esc(info.scope)}</span></div>
          ${changes}
          ${releaseData(ctx, manifest)}
        </section>
        ${releaseNotes(ctx, project, release)}
        ${related(ctx, manifest)}
      </div>
    </div>`;
}

function featurePage(ctx, feature) {
  const { esc, icon, art } = ctx;
  const local = ctx.state.mode === 'local';
  const delivery = !!feature.delivery;
  const files = renderGalaxyFiles(ctx, feature);
  const viewer = shipInspector(ctx,feature);
  const params = shipViewParams().toString();
  const galleryLink = delivery && local && ctx.state.feed?.status === 'current' &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/outpost\/$/.test(ctx.state.communityURL) &&
    ['127.0.0.1', 'localhost'].includes(location.hostname)
    ? hostedLink(ctx, 'feature/'+feature.id+(params ? '?'+params : ''), 'Open local gallery') : '';
  return `${crumb(ctx, feature.title)}
    <section class="${viewer ? 'ship-heading' : 'hero media catalog-hero wrap'}">
      ${viewer ? '' : `<img class="cover" src="${esc(art(feature.art))}" alt=""><div class="shade"></div>`}
      <div class="${viewer ? '' : 'hero-content'}">
        <span class="eyebrow">${icon('globe')} Galaxy project · ${delivery ? 'Players &amp; operators' : 'Source only'}</span>
        <h1>${esc(feature.title)}</h1>
        <div class="who">By ${esc(feature.by)}</div>
        ${viewer ? '</div>' : ''}
        <div class="actions">
          ${galleryLink}
          ${delivery && files ? `<button class="btn primary" type="button" data-catalog-show-files>
            Files and setup ${icon('down')}</button>` : ''}
          ${ctx.state.mode === 'catalog' && ctx.state.community ? `<button class="btn" type="button" data-show-community>
            ${icon('star')} Rate &amp; endorse</button>` : ''}
          ${bookmark(ctx, 'feature', feature)}${follow(ctx, 'feature', feature)}
          ${local || delivery ? '' : sourceLink(ctx, 'feature', feature, 'btn primary')}
        </div>
      ${viewer ? '' : '</div>'}
    </section>
    ${viewer}
    ${files ? `<div class="catalog-galaxy-files topGap" role="region" aria-label="Player files and operator setup"
      data-catalog-files tabindex="-1">${files}</div>` : ''}
    <div class="split topGap wrap">
      <div class="stack">
        <section class="box">
          <h2>About this project</h2>
          <p>${esc(feature.description)}</p>
          ${local || delivery ? sourceLink(ctx, 'feature', feature, 'btn') : ''}
          <small>Check the creator’s license and notices in the source before using any files.</small>
        </section>
        ${renderSignals(ctx, 'feature', feature, true)}
      </div>
      <aside class="box">
        <span class="badge ${delivery ? 'gold' : 'yellow'}">${icon('globe')} ${delivery ? 'For operators' : 'Operator required'}</span>
        <h2>Galaxy requirements</h2>
        <p>${esc(feature.requirement)}</p>
        <p>${delivery ? 'Before joining an existing galaxy, check which release its operator supports.'
          : 'This listing links to source code. Ask your operator about availability on your galaxy.'}</p>
        <a class="lnk row" href="#galaxies">All galaxy projects ${icon('arrow')}</a>
      </aside>
    </div>`;
}

function galaxies(ctx) {
  const { state, esc, icon, art } = ctx;
  const { features } = state.catalog;
  const hasFiles = features.some(feature => feature.delivery);
  return `<div class="lead">
    <span class="eyebrow">${icon('globe')} Web Client</span>
    <h1>Galaxy projects</h1>
    <p>${hasFiles ? 'Find player files for a supported galaxy or follow the operator instructions to set up a home server.'
      : 'See what each project requires and ask your operator which releases your galaxy supports.'}</p>
  </div>
  <div class="split wrap">
    <section class="box">
      <h2>${hasFiles ? 'Files and setup' : 'Source projects'}</h2>
      <p>${hasFiles ? 'If you play on an existing galaxy, confirm the version with its operator before choosing files.'
        : 'These listings explain what a galaxy operator would need to deploy.'}</p>
      ${features.length ? `<div class="list">${features.map(feature => `<div class="rowEntry catalog-proposal">
        ${shipPoster(ctx,feature) || `<img src="${esc(art(feature.art))}" alt="" loading="lazy">`}
        <div class="info flex"><span class="badge ${feature.delivery ? 'gold' : 'yellow'}">
          ${feature.delivery ? 'Players &amp; operators' : 'Source only'}</span>
          <h3><a class="featureTitle" href="#feature/${esc(feature.id)}">${esc(feature.title)} ${icon('next')}</a></h3>
          <span class="small">By ${esc(feature.by)}${feature.delivery ? ` · Client files v${esc(feature.delivery.version)}` : ''}</span>
          <p>${esc(feature.requirement)}</p>
          ${renderSignals(ctx, 'feature', feature)}
          <div class="actions">
            <a class="smallbtn${feature.delivery ? ' primary' : ''}" href="#feature/${esc(feature.id)}">
              ${localShip(ctx, feature) ? 'Explore in 3D' : feature.delivery ? 'Files and setup' : 'Project details'} ${icon('next')}</a>
            ${follow(ctx, 'feature', feature)}${bookmark(ctx, 'feature', feature, true)}
          </div>
        </div>
      </div>`).join('')}</div>` : '<p>No galaxy projects are listed yet.</p>'}
    </section>
    <aside class="box catalogCTA">
      <span class="eyebrow">${icon('user')} Personal mods</span>
      <h2>Your Web Client</h2>
      <p>Personal choices like HUD readouts and paintings affect only your view. Creating a new collectible for everyone requires galaxy support.</p>
      ${state.mode === 'local'
        ? '<a href="#library" class="btn">Manage profiles</a>'
        : '<p>Download project JSON here and review it in your local Web Client manager.</p>'}
      <a href="#discover" class="lnk row">Browse mods ${icon('arrow')}</a>
    </aside>
  </div>`;
}

// Preview metadata has no release, archive URL, votes, or install action.
function previewPage(ctx, item) {
  return crumb(ctx, item.title) + renderExhibit(ctx, item);
}

function destination(ctx) {
  const [page, id, version, extra] = ctx.route.split('/');
  if (extra !== undefined) return {};
  if (page === 'project') {
    const project = findProject(ctx.state.catalog, id);
    const release = project && (version === undefined ? latestRelease(project) : releaseAt(project, version));
    return { page, project, release };
  }
  if (page === 'preview' && version === undefined) {
    return { page, preview: ctx.state.catalog.previews?.find(row => row.id === id) };
  }
  if (page === 'feature' && version === undefined) {
    return { page, feature: ctx.state.catalog.features.find(row => row.id === id) };
  }
  return id === undefined ? { page } : {};
}

export function renderCatalog(ctx) {
  const { page, project, release, feature, preview } = destination(ctx);
  if (page === 'discover') return discover(ctx);
  if (page === 'galaxies') return galaxies(ctx);
  if (preview) return previewPage(ctx, preview);
  if (feature) return featurePage(ctx, feature);
  if (release) return projectPage(ctx, project, release);
  return missing(ctx, project);
}

function bindDiscover(ctx) {
  const { root } = ctx;
  function refresh(selector) {
    setViewQuery({
      category:view.category === 'all' ? null : view.category,
      sort:view.order === 'featured' ? null : view.order,
      saved:view.saved ? 1 : null,
      pick:view.slide ? view.slide + 1 : null
    });
    ctx.render();
    root.querySelector(selector)?.focus({ preventScroll: true });
  }
  root.querySelector('[data-catalog-saved]').addEventListener('change', event => {
    view.saved = event.currentTarget.checked;
    view.slide = 0;
    view.limit = batchSize;
    refresh('[data-catalog-saved]');
  });
  root.querySelector('[data-catalog-order]').addEventListener('change', event => {
    view.order = event.currentTarget.value;
    view.limit = batchSize;
    refresh('[data-catalog-order]');
  });
  root.querySelector('[data-catalog-more]')?.addEventListener('click', () => {
    const next = view.limit + 1;
    view.limit += batchSize;
    refresh(`#catalog .cards > :nth-child(${next}) h3 a`);
  });
  for (const button of root.querySelectorAll('[data-catalog-category]')) {
    button.addEventListener('click', () => {
      view.category = button.dataset.catalogCategory;
      view.limit = batchSize;
      refresh('[data-catalog-category].on');
    });
  }
  for (const button of root.querySelectorAll('[data-catalog-slide]')) {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.catalogSlide);
      const count = view.slideCount;
      view.slide = (view.slide + step + count) % count;
      refresh(`[data-catalog-slide="${step}"]`);
    });
  }
  root.querySelector('[data-catalog-clear]')?.addEventListener('click', () => {
    const params = new URLSearchParams(location.hash.split('?')[1]);
    params.delete('q');
    ctx.go('discover' + (params.size ? '?' + params.toString() : ''));
  });
  for (const button of root.querySelectorAll('[data-catalog-reset]')) {
    button.addEventListener('click', () => {
      view.category = 'all';
      view.order = 'featured';
      view.saved = false;
      view.limit = batchSize;
      ctx.go('discover');
    });
  }
}

export function bindCatalog(ctx) {
  const { page, project, release, feature, preview } = destination(ctx);
  if (preview) return bindExhibit(ctx, preview);
  bindPaintingThumbnails(ctx);
  bindShipPosters(ctx);
  bindCapture(ctx);
  if (page === 'discover') return bindDiscover(ctx);
  if (feature) {
    ctx.root.querySelector('[data-catalog-show-files]')?.addEventListener('click', () => {
      const files = ctx.root.querySelector('[data-catalog-files]');
      files.focus({ preventScroll: true });
      files.scrollIntoView({ block: 'start' });
    });
    ctx.root.querySelector('[data-show-community]')?.addEventListener('click', () => {
      const panel = ctx.root.querySelector('[data-social-detail]');
      if (!panel) return;
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'center' });
    });
    bindGalaxyFiles(ctx);
    return bindShip(ctx, feature);
  }
  if (!release) return;
  const picture = ctx.root.querySelector('[data-catalog-painting]');
  if (picture) void showPaintingPreview(picture, release.manifest, `${project.title} · ${paintingLabel} · v${release.manifest.version}`);
  const exportButton = ctx.root.querySelector('[data-catalog-export]');
  exportButton.addEventListener('click', async () => {
    if (exportButton.disabled) return;
    exportButton.disabled = true;
    exportButton.setAttribute('aria-busy', 'true');
    try {
      const { version } = release.manifest;
      if (communityEnabled(ctx.state)) {
        await downloadListing(ctx, 'project/' + project.id, { version });
      } else {
        const releases = project.releases.filter(row => compareVersions(row.manifest.version, version) <= 0);
        await ctx.save(`${project.id}-${version}.project.json`, { ...project, releases });
      }
    } catch (error) {
      ctx.notify(error.message);
    } finally {
      exportButton.disabled = false;
      exportButton.removeAttribute('aria-busy');
    }
  });
  if (ctx.state.mode !== 'local') return;
  for (const button of ctx.root.querySelectorAll('[data-catalog-pin]')) {
    button.addEventListener('click', async () => {
      try {
        await reviewPin(ctx, release.manifest, button.dataset.catalogPin);
      } catch (error) {
        ctx.notify(error.message);
      }
    });
  }
}
