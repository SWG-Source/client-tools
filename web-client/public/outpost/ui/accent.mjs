import { assertId, compareVersions, stable, validateManifest, validateProject } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { resolveProfile } from '../resolve.mjs';
import { editorDraftRoutes, editorSession, nextVersion } from './studio.mjs';
import { reviewFile } from './share.mjs';

const capability = 'web.accent/1', base = 'web.palette/1';
const scenes = { ground:'Ground', space:'Space' };
const covers = ['amber','copper','glacier','dusk','orbit','ice','canopy','dock'];
const roles = { Highlight:'Highlight', AccentLight:'Light accent', AccentDark:'Dark accent',
  BaseLight:'Light base', BaseDark:'Dark base', TextLight:'Light text', TextDark:'Dark text' };
const ref = m => m.id + '@' + m.version;
const required = m => Object.entries(m.requires)[0].join('@');
const newest = p => p.releases.reduce((a,b) => compareVersions(a.manifest.version,b.manifest.version) > 0 ? a : b).manifest;
const rgb = text => /^#?[a-f0-9]{6}$/i.test(text) ? text.slice(-6).toUpperCase() : '';

function sourceFor({ state, route }) {
  if (route === 'accent') return {};
  const [, id, version, extra] = route.split('/');
  const project = state.catalog.projects.find(p => p.id === id);
  const manifest = project?.releases.find(r => r.manifest.version === version)?.manifest;
  return extra === undefined && manifest?.capability === capability ? { project, manifest } : null;
}

export function renderAccent(ctx) {
  const { state, icon, link } = ctx;
  const local = state.mode === 'local';
  const routes = editorDraftRoutes('accent');
  const others = routes.filter(route => route !== ctx.route);
  const top = `<nav class="crumb" aria-label="Breadcrumb">${link('tools','Creator tools','lnk')}${icon('next')}<strong>Palette accent</strong></nav>
    ${others.length ? `<nav class="acx-drafts actions" aria-label="Unsaved accents">Other drafts in this tab
      ${others.map(route => link(route, route === 'accent' ? 'Main editor' : route.split('/').slice(1).join(' · '), 'lnk')).join('')}</nav>` : ''}`;
  if (!sourceFor(ctx) && !routes.includes(ctx.route)) return `${top}<section class="box">
    <h1>Accent release unavailable</h1><p>Open a saved accent file or choose a release in the catalog.</p>
    ${link('accent','Open accent editor','btn primary')}</section>`;

  return `${top}<header class="acx-head">
      <div><span class="eyebrow">${icon('palette')} Interface colors</span><h1>Palette accent</h1>
        <p>Change one highlight on the ground or in space. Keep the original palette and all its other colors intact.</p></div>
      ${link('interfaces/web.accent/1','Interface guide','lnk')}
    </header>
    <form class="acx" autocomplete="off" novalidate>
      <div class="acx-source">
        <div class="actions">
          <input type="file" data-file hidden accept=".json,application/json" aria-label="Accent or palette JSON">
          <button type="button" class="smallbtn" data-open>${icon('box')} Open accent JSON</button>
          <button type="button" class="smallbtn" data-new hidden>New accent</button>
          <button type="button" class="smallbtn soft" data-undo hidden>Undo load</button>
          <button type="button" class="lnk" data-discard-draft hidden>Discard draft</button>
          <div class="tabs" role="group" aria-label="Release mode" data-modes hidden>
            <button type="button" class="chip" data-mode="copy">Credited copy</button>
            <button type="button" class="chip" data-mode="update">Add a version</button>
          </div>
        </div>
        <p data-origin></p>
        <button type="button" class="lnk" data-transfer hidden>Move edits to a credited copy</button>
        <p data-error role="alert" tabindex="-1"></p>
      </div>
      <section class="box acx-design" aria-labelledby="acx-design">
        <h2 id="acx-design">Choose the highlight</h2>
        <label class="field">Required palette and version
          <select name="palette" required aria-describedby="acx-info"><option value="">Choose a palette release</option></select>
        </label>
        <div class="actions">
          <button type="button" class="smallbtn" data-load>Open palette project JSON</button>
          ${link('palette','Create a palette','lnk')}
        </div>
        <div class="acx-info" id="acx-info">
          <p data-info></p>
          <a class="lnk" data-base hidden>View palette</a>
          <button type="button" class="lnk" data-import hidden>Review palette for import</button>
          <button type="button" class="lnk" data-accept hidden>Use updated palette</button>
        </div>
        <fieldset><legend>Scene</legend>
          ${Object.entries(scenes).map(([id,label]) => `<label><input type="radio" name="scene" value="${id}">${label}</label>`).join('')}
        </fieldset>
        <div class="acx-entry">
          <input type="color" aria-label="Pick the highlight color" data-picker>
          <label class="field">Highlight hex
            <input name="color" type="text" spellcheck="false" maxlength="7" required aria-describedby="acx-format">
          </label>
          <button type="button" class="smallbtn soft" data-restore>Use original</button>
        </div>
        <small id="acx-format">Six digits from 0–9 and A–F. You can paste a leading #.</small>
        <div class="acx-compare" data-compare hidden>
          <small data-role-label>Use a color from this scene</small>
          <div data-roles role="group" aria-label="Use a color from this scene"></div>
          <div class="acx-pair">
          ${['Original','Accent'].map(label => `<figure><div class="acx-swatch" aria-hidden="true"><b>Aa</b></div>
            <figcaption><strong>${label}</strong><code></code><small></small></figcaption></figure>`).join('')}
          </div>
          <p data-ratio role="status"></p>
          <small>Color samples use this scene’s dark text on each highlight. A ratio of 4.5 to 1 is a useful guide for normal text. Actual controls vary.</small>
        </div>
      </section>
      <section class="box acx-meta" aria-labelledby="acx-meta">
        <h2 id="acx-meta">Project details</h2>
        <label class="field">Project name<input name="title" maxlength="128" required></label>
        <div class="acx-id">
          <label class="field">Project ID<input name="id" maxlength="46" required spellcheck="false"></label>
          <label class="field">Version<input name="version" maxlength="20" required spellcheck="false"></label>
        </div>
        <button type="button" class="lnk" data-slug hidden>Generate ID from name</button>
        <label class="field">Creator credit<input name="by" maxlength="128" required placeholder="Name or alias"></label>
        <label class="field">License or terms<input name="license" maxlength="256" required></label>
        <label class="field">Description<textarea name="description" rows="3" maxlength="4096" required></textarea></label>
        <button type="button" class="lnk" data-suggest hidden>Use the selected colors in the description</button>
        <label class="field">Release notes<textarea name="notes" rows="2" maxlength="4096" required placeholder="What changed?"></textarea></label>
        <small data-credit></small>
      </section>
      <section class="box acx-output" aria-labelledby="acx-output">
        <div class="acx-cover">
          <img alt="" data-cover><span class="eyebrow" data-version></span>
          <h2 id="acx-output"></h2><span data-by></span>
        </div>
        <label class="field">Cover illustration<select name="art">
          ${covers.map(id => `<option value="${id}">${id[0].toUpperCase()+id.slice(1)}</option>`).join('')}
        </select></label>
        <details><summary>Accent manifest</summary>
          <pre data-json></pre><button type="button" class="smallbtn" data-manifest>Export manifest</button>
          <p>Only the settings and palette requirement travel in this file.</p>
        </details>
        <strong data-name></strong><p role="status" data-status></p>
        <button type="button" class="btn ${local ? '' : 'primary'}" data-export>${icon('download')} Export project JSON</button>
        ${local ? `<button type="submit" class="btn primary" data-save>Save locally</button><small data-review></small>` : ''}
        <small>Share the project for credit, terms and release history. Players need the exact palette separately. Check both licenses before sharing.</small>
      </section>
    </form>`;
}

function slug(title, taken) {
  if (!title) return '';
  const stem = title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const root = /^[a-z]/.test(stem) ? stem : 'accent-' + (stem || title.codePointAt(0).toString(16));
  for (let i = 1; ; i++) {
    const suffix = i > 1 ? '-' + i : '';
    const id = root.slice(0,46 - suffix.length).replace(/-$/,'') + suffix;
    if (!taken(id)) try { return assertId(id); } catch { /* Reserved name. */ }
  }
}

function credit({ project, manifest }) {
  return [`Based on ${project.title} (${ref(manifest)}) by ${project.by}.`,project.license,project.source].filter(Boolean).join('\n');
}

function createDraft(source, reference, projects) {
  const { project, manifest } = source;
  const common = {
    reference, palette:manifest ? required(manifest) : reference ? ref(newest(reference)) : '',
    scene:manifest?.scene || 'ground', color:manifest?.color || 'F5CB85', art:project?.art || 'amber',
  };
  const loose = manifest && !project && !projects.has(manifest.id);
  const copy = { ...common, title:project ? Array.from(project.title).slice(0,121).join('').trimEnd() + ' · Copy' : '',
    id:loose ? manifest.id : '', customId:!!loose, version:loose ? manifest.version : '1.0.0',
    by:'', license:'Private use only', description:'', notes:'First release.' };
  const version = project && nextVersion(newest(project).version);
  const update = version && project.releases.length < 256 ? {
    ...common, title:project.title, id:project.id, by:project.by, license:project.license, version,
    customId:true, description:project.description, customDescription:true, notes:'',
  } : null;
  return { source, mode:'copy', copy, update };
}

function build(draft, palette, taken) {
  const data = draft[draft.mode], original = draft.source.project, updating = draft.mode === 'update';
  let manifest;
  try {
    if (!palette) throw new Error('Choose an available palette and version to continue.');
    const color = rgb(data.color);
    if (!color) throw new Error('Enter six RGB digits or use the color picker.');
    const id = data.id.trim(), version = data.version.trim();
    if (!id) throw new Error('Give the project a name or ID.');
    if (!updating && taken(id)) throw new Error('This project ID is taken. Choose a different ID.');
    const candidate = validateManifest({ id, version, capability, requires:{ [palette.id]:palette.version },
      scene:data.scene, field:'Highlight', color });
    if (updating && compareVersions(version,newest(original).version) <= 0)
      throw new Error('Enter a higher version than ' + newest(original).version + '.');
    manifest = candidate;
    for (const [key, label] of Object.entries({ title:'project name',by:'creator credit',license:'license or terms',description:'description',notes:'release notes' }))
      if (!data[key].trim()) throw new Error('Add ' + label + ' to finish the project.');
    const base = updating ? original : { id, title:data.title.trim(), by:data.by.trim(), license:data.license.trim(), releases:[] };
    const notes = data.notes.trim() + (original && !updating ? '\n\n' + credit(draft.source) : '');
    data.stamp ??= new Date().toISOString();
    const project = validateProject({ ...base, art:data.art, description:data.description.trim(),
      releases:[...base.releases,{ manifest, publishedAt:data.stamp, notes }] });
    return { project, manifest };
  } catch (e) { return { manifest, error:e.message }; }
}

// Let the normal resolver select the base and surface any competing scene colors.
// Preserve collection pins and the user's existing winners, including "keep original".
function reviewPlan(state, project, manifest) {
  if (!state.boot?.supportsPalette) return { note:'Applying this accent needs a local build with palette support.' };
  const active = state.profiles.find(p => p.id === state.selected);
  if (!active) return { note:'Select a profile in the library to review this accent.' };
  const profile = structuredClone(active);
  const pin = profile.items.find(i => i.project === project.id);
  if (pin) pin.version = manifest.version;
  else if (profile.items.length < 64) profile.items.push({ project:project.id, version:manifest.version });
  else return { note:'Remove a mod from the current profile to make room for this accent.' };
  const catalog = { ...state.catalog, projects:state.catalog.projects.filter(p => p.id !== project.id).concat(project) };
  const result = resolveProfile(catalog,profile);
  if (result.issues.length) return { note:result.issues[0] };
  if (result.conflicts.length) return { profile, note:'Resolve the competing choices in review before applying this accent.' };
  const selected = result.active.some(r => r.project === project.id && r.version === manifest.version);
  return { profile, note:selected ? `Review ${profile.name} before applying your accent.` :
    `Check the palette and ${manifest.scene} highlight in review. The accent is inactive with the current choices.` };
}

function luminance(hex) {
  const [r,g,b] = hex.match(/../g).map(pair => {
    const value = parseInt(pair,16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return .2126*r + .7152*g + .0722*b;
}

export function bindAccent(ctx) {
  const form = ctx.root.querySelector('.acx');
  if (!form) return;
  const get = selector => form.querySelector(selector);
  const field = key => form.elements.namedItem(key);
  const catalog = ctx.state.catalog, opening = sourceFor(ctx);
  const projects = new Map(catalog.projects.map(p => [p.id,p]));
  const installed = new Map();
  const picker = get('[data-picker]'), select = field('palette'), file = get('[data-file]');
  const save = get('[data-save]'), warning = get('[data-error]'), undo = get('[data-undo]'), transfer = get('[data-transfer]');
  const options = project => project.releases.map(r => r.manifest).sort((a,b) => compareVersions(b.version,a.version));
  for (const project of projects.values()) {
    if (project.releases[0].manifest.capability !== base) continue;
    for (const manifest of options(project)) installed.set(ref(manifest), { project, manifest });
  }
  let draft, previous, redo, palettes, fileKind, restriction, historyGap;
  const current = () => draft[draft.mode];
  const updating = () => draft.mode === 'update';
  const taken = id => projects.has(id) || ctx.state.localIds?.includes(id) ||
    id === draft.source.project?.id || id === current().reference?.id;
  const session = editorSession(ctx.route, form, () => ({ draft, previous, redo }), () => {
    draft = previous = null;
    session.retain();
    if (!opening) return ctx.go('accent');
    start(opening);
    get('[data-open]').focus();
  });

  function start(source) {
    if (!session.canLoad()) return;
    previous = draft;
    redo = false;
    draft = createDraft(source, previous?.[previous.mode].reference, projects);
    display();
    if (source.file && !source.project) session.retain(true);
  }

  function populate() {
    const data = current();
    palettes = new Map(installed);
    if (data.reference) for (const manifest of options(data.reference)) {
      if (!installed.has(ref(manifest))) palettes.set(ref(manifest), { project:data.reference, manifest });
    }
    select.length = 1;
    for (const [key,{ project, manifest }] of palettes) {
      const suffix = installed.has(key) ? '' : ' · File';
      select.add(new Option(`${project.title} · ${manifest.version} · ${project.id}${suffix}`,key));
    }
    if (data.palette && !palettes.has(data.palette)) select.add(new Option('Unavailable · ' + data.palette,data.palette));
    select.value = data.palette;
    showPalette();
  }

  // A catalog refresh must not silently swap the colors under an unfinished accent.
  function showPalette() {
    const data = current(), key = data.palette;
    const pair = palettes.get(key), live = installed.has(key);
    const view = get('[data-base]'), accept = get('[data-accept]'), action = get('[data-import]');
    data.expected ??= pair?.manifest;
    const changed = pair && stable(data.expected) !== stable(pair.manifest);
    select.setAttribute('aria-invalid',String(!!key && (!pair || !!changed)));
    view.hidden = !live;
    if (live) view.href = '#project/' + pair.project.id + '/' + pair.manifest.version;
    accept.hidden = !changed;
    action.hidden = !save || !!changed || live || !(pair || key);
    action.textContent = pair ? 'Review palette for import' : 'Open a project for import';
    get('[data-info]').textContent = changed ? `The colors for ${key} changed. Review the catalog release before using it or select another version.` :
      pair ? `${pair.manifest.label} by ${pair.project.by} · ${pair.project.license}` +
        (live ? '' : ' · Reference in this tab only. Import this palette separately in your local catalog before saving the accent.') :
      key ? `Restore ${key}, open its palette project file or choose another version.` :
      palettes.size ? 'Choose an exact release. Players will need that same version.' :
      'No palettes here yet. Create a palette, download its project JSON and open the file here. A palette manifest alone has no creator credit.';
  }

  function display() {
    const { project, manifest } = draft.source, data = current();
    const existing = project && projects.get(project.id);
    const stale = project && (existing ? existing !== project && stable(existing) !== stable(project) : !draft.source.file);
    const published = existing && !ctx.state.localIds?.includes(project.id);
    restriction = save && updating() && (stale || published) ?
      'Export only. ' + (stale ? 'The original project has changed or left the catalog.' : 'This published project is read-only here.') +
      (draft.changedModes?.has('copy') ? ' Export your other copy first to keep its edits before moving this version.' :
        ' Use a credited copy to save under a different ID.') : '';
    transfer.hidden = !restriction || !!draft.changedModes?.has('copy');
    historyGap = updating() && project.releases.map(r => required(r.manifest)).find(key => !installed.has(key));
    get('[data-modes]').hidden = !draft.update;
    for (const button of form.querySelectorAll('[data-mode]')) {
      const chosen = draft.mode === button.dataset.mode;
      button.setAttribute('aria-pressed',String(chosen));
      button.classList.toggle('on',chosen);
    }
    get('[data-new]').hidden = !manifest;
    undo.hidden = !previous;
    undo.textContent = redo ? 'Redo load' : 'Undo load';
    warning.textContent = '';
    get('[data-origin]').textContent = (stale || !opening ? 'The original catalog release changed or is unavailable. Your draft is still in this tab. ' : '') +
      (project ? `From ${project.title} · ${ref(manifest)}. ` + (updating() ?
        `Only maintainers should add a version. Keep the credit and license, and choose a version above ${newest(project).version}.` :
        'Your copy includes the original credit and terms in its notes. Check that you have permission to share it.') :
      manifest ? 'Standalone accent settings carry no creator credit or permission. Check the original terms before sharing.' : '');
    get('[data-credit]').textContent = project && !updating() ? credit(draft.source) : '';
    for (const key of ['scene','color','art','id','version','title','by','license','description','notes']) field(key).value = data[key];
    for (const key of ['title','id','by','license']) field(key).readOnly = updating();
    populate();
    session.retain();
    refresh();
  }

  const roleLabel = get('[data-role-label]'), hint = roleLabel.textContent;
  const roleButtons = Object.entries(roles).map(([name,label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.onfocus = button.onpointerenter = () => { roleLabel.textContent = button.title; };
    button.onblur = button.onpointerleave = () => { roleLabel.textContent = hint; };
    button.onclick = () => chooseColor(button.dataset.hex);
    get('[data-roles]').append(button);
    return { name, label, button };
  });
  const samples = [...form.querySelectorAll('figure')];
  function compare(palette, color) {
    get('[data-compare]').hidden = !palette;
    get('[data-restore]').disabled = !palette;
    if (color) picker.value = '#' + color;
    field('color').setAttribute('aria-invalid',String(!color));
    if (!palette) return;
    const colors = palette[current().scene];
    for (const { name, label, button } of roleButtons) {
      const hex = colors[name];
      if (button.dataset.hex === hex) continue;
      button.dataset.hex = hex;
      button.title = `Use ${label.toLowerCase()} #${hex}`;
      button.setAttribute('aria-label',button.title);
      button.style.backgroundColor = '#' + hex;
    }
    const ink = luminance(colors.TextDark);
    let ratio;
    for (const [i, hex] of [colors.Highlight,color].entries()) {
      const sample = samples[i], square = sample.firstElementChild;
      square.hidden = !hex;
      sample.querySelector('code').textContent = hex ? '#' + hex : 'Incomplete';
      if (hex) {
        square.style.backgroundColor = '#' + hex;
        square.style.color = '#' + colors.TextDark;
        const fill = luminance(hex);
        ratio = (Math.max(ink,fill) + .05) / (Math.min(ink,fill) + .05);
      }
      sample.querySelector('small').textContent = hex ? `${(Math.floor(ratio*100)/100).toFixed(2)} to 1` : '';
    }
    const note = get('[data-ratio]');
    const message = !color ? 'Enter six digits to compare colors.' : color === colors.Highlight ? 'The highlight is unchanged.' :
      ratio < 4.5 ? 'Low contrast. Choose a color farther from the dark text color.' : 'Meets the normal text contrast guide for this pair.';
    if (message !== note.textContent) note.textContent = message;
  }

  function refresh() {
    const data = current(), color = rgb(data.color);
    const palette = get('[data-accept]').hidden && palettes.get(data.palette)?.manifest;
    compare(palette,color);
    if (!data.customId) field('id').value = data.id = slug(data.title.trim(),taken);
    get('[data-slug]').hidden = !data.customId || updating();
    const suggestion = palette && color ? `Use #${color} for the ${data.scene} highlight in ${palette.label} ${palette.version}.` : '';
    if (!data.customDescription) field('description').value = data.description = suggestion;
    get('[data-suggest]').hidden = !suggestion || !data.customDescription || data.description === suggestion;
    const { manifest, project, error } = build(draft,palette,taken);
    const cover = get('[data-cover]');
    if (cover.getAttribute('src') !== ctx.art(data.art)) cover.src = ctx.art(data.art);
    get('#acx-output').textContent = data.title.trim() || 'Untitled accent';
    get('[data-by]').textContent = data.by.trim();
    get('[data-version]').textContent = scenes[data.scene] + (data.version.trim() ? ' · v' + data.version.trim() : '');
    get('[data-json]').textContent = manifest ? JSON.stringify(manifest,null,2) : error;
    get('[data-manifest]').disabled = !manifest;
    get('[data-export]').disabled = !project;
    get('[data-name]').textContent = project ? `${project.id}-${manifest.version}.project.json` : '';
    const status = get('[data-status]');
    if (status.textContent !== (error || '')) status.textContent = error || '';
    if (save) {
      const missing = historyGap || (palette && !installed.has(data.palette) && data.palette);
      save.disabled = !project || !!restriction || !!missing;
      const plan = !save.disabled && reviewPlan(ctx.state,project,manifest);
      save.textContent = plan?.profile ? 'Save locally and review' : 'Save to local catalog';
      get('[data-review]').textContent = restriction || (missing ? `Import ${missing} separately before saving. Every release needs its exact palette.` :
        plan?.note || 'Saving a project leaves the active profile unchanged.');
    }
    return { project, manifest };
  }

  function edit(key, value) {
    const data = current();
    data[key] = value;
    if (key === 'palette') { delete data.expected; showPalette(); }
    if (key === 'id') data.customId = true;
    if (key === 'description') data.customDescription = true;
    delete data.stamp;
    warning.textContent = '';
    refresh();
  }
  for (const input of form.querySelectorAll('[name]')) input.oninput = () => edit(input.name,input.value);
  function chooseColor(hex) {
    field('color').value = hex;
    edit('color',hex);
    session.retain(true);
  }
  picker.oninput = () => {
    // Color pickers may stream many positions. Keep history validation out of that hot path.
    const data = current();
    field('color').value = data.color = rgb(picker.value);
    delete data.stamp;
    compare(get('[data-accept]').hidden && palettes.get(data.palette)?.manifest,data.color);
  };
  picker.onchange = () => chooseColor(rgb(picker.value));
  picker.onblur = refresh;
  get('[data-restore]').onclick = () => chooseColor(palettes.get(current().palette).manifest[current().scene].Highlight);
  get('[data-accept]').onclick = () => {
    edit('palette',current().palette);
    session.retain(true);
    select.focus();
  };
  for (const [key,flag,selector] of [['id','customId','[data-slug]'],['description','customDescription','[data-suggest]']]) {
    get(selector).onclick = () => {
      current()[flag] = false;
      delete current().stamp;
      session.retain(true);
      refresh();
      field(key).focus();
    };
  }
  for (const button of form.querySelectorAll('[data-mode]')) button.onclick = () => {
    draft.mode = button.dataset.mode;
    display();
  };
  transfer.onclick = () => {
    if (transfer.hidden || !updating() || draft.changedModes?.has('copy')) return;
    const { palette, reference, expected, color, scene, art, version, notes, description } = current();
    const fresh = createDraft(draft.source, reference, projects);
    draft.copy = { ...fresh.copy, palette, expected, color, scene, art, version, notes, description, customDescription:true };
    draft.update = fresh.update;
    draft.changedModes?.delete('update');
    draft.mode = 'copy';
    session.retain(true);
    display();
    field('by').focus();
  };
  undo.onclick = () => {
    [draft, previous] = [previous, draft];
    redo = !redo;
    display();
  };
  get('[data-new]').onclick = () => start({});
  form.addEventListener('click', event => {
    if (draft.source.file && event.target.closest('a[href]')) session.retain(true);
  });
  get('[data-import]').onclick = () => {
    const project = palettes.get(current().palette)?.project;
    session.retain(true);
    if (project) reviewFile(ctx,new TextEncoder().encode(JSON.stringify(project)));
    else ctx.go('open');
  };
  function openReference(project) {
    const data = current();
    for (const { manifest } of project.releases) {
      const existing = installed.get(ref(manifest));
      if (existing && stable(existing.manifest) !== stable(manifest))
        throw new Error(`${ref(manifest)} differs from the catalog palette. Choose a distinct version or the catalog release.`);
    }
    const match = project.releases.find(r => ref(r.manifest) === data.palette);
    const next = match?.manifest || newest(project);
    if (data.palette && !match) {
      if (!window.confirm(`This file has no ${data.palette}. Switch the accent to ${ref(next)} instead?`)) return;
    } else if (data.reference && stable(data.reference) !== stable(project) &&
        !window.confirm('Replace the palette file in this draft? Your accent settings stay in place.')) return;
    data.reference = project;
    data.palette = ref(next);
    data.expected = next;
    const other = updating() ? draft.copy : draft.update;
    if (other && !other.reference && project.releases.some(r => ref(r.manifest) === other.palette))
      other.reference = project;
    delete data.stamp;
    warning.textContent = '';
    populate();
    session.retain(true);
    refresh();
  }
  get('[data-load]').onclick = () => { fileKind = base; file.click(); };
  get('[data-open]').onclick = () => { fileKind = capability; file.click(); };
  file.onchange = async () => {
    const chosen = file.files[0], kind = fileKind;
    file.value = '';
    if (!chosen || form.inert) return;
    form.inert = true;
    try {
      if (chosen.size > 2 * 1024 * 1024) throw new Error('Choose a JSON file up to 2 MiB.');
      const bytes = await chosen.arrayBuffer();
      if (!form.isConnected) return;
      const data = parseData(new TextDecoder('utf-8',{ fatal:true }).decode(bytes));
      const project = data?.releases ? validateProject(data) : null;
      const manifest = project ? newest(project) : validateManifest(data);
      if (kind === base) {
        if (!project || manifest.capability !== base) throw new Error('Use Download project in the palette editor and open that JSON file here.');
        openReference(project);
      } else {
        if (manifest.capability !== capability) throw new Error('Choose an accent project or standalone accent manifest.');
        start({ project, manifest, file:true });
      }
    } catch (e) {
      warning.textContent = e instanceof TypeError ? 'Use a UTF-8 JSON file.' : e.message;
    } finally {
      form.inert = false;
      if (form.isConnected) get(kind === base ? '[data-load]' : '[data-open]').focus();
    }
  };
  get('[data-manifest]').onclick = () => {
    const { manifest } = refresh();
    if (manifest) ctx.save(`${manifest.id}-${manifest.version}.accent.json`,manifest);
  };
  get('[data-export]').onclick = () => {
    const { project, manifest } = refresh();
    if (!project) return;
    ctx.save(`${project.id}-${manifest.version}.project.json`,project);
    session.exported();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!save || form.inert || ctx.state.mode !== 'local') return;
    if (ctx.state.catalog !== catalog) {
      session.retain(true);
      ctx.render();
      ctx.notify('The catalog changed. Check your accent and required palette before saving.');
      return;
    }
    const { project, manifest } = refresh();
    if (!project || save.disabled) return;
    const stillCurrent = session.captureEdit(), origin = location.hash;
    form.inert = true;
    save.textContent = 'Saving…';
    try {
      await ctx.mutate('importProject',{ project });
      if (!form.isConnected || location.hash !== origin) return;
      if (!stillCurrent()) {
        refresh();
        ctx.notify('The earlier accent was saved. Your current edits remain in this tab.');
        return;
      }
      session.exported();
      ctx.notify('Accent saved in your local catalog.');
      const plan = reviewPlan(ctx.state,project,manifest);
      if (plan.profile) ctx.review(plan.profile);
      if (location.hash === origin) ctx.go('project/' + project.id + '/' + manifest.version);
    } catch (e) {
      if (!form.isConnected || location.hash !== origin) return;
      form.inert = false;
      refresh();
      warning.textContent = e.message;
      warning.focus();
    } finally { form.inert = false; }
  };

  if (session.saved) {
    ({ draft, previous, redo } = session.saved);
    display();
  } else start(opening);
  if (ctx.creatorManifest?.capability === capability) {
    const manifest = validateManifest(ctx.creatorManifest);
    delete ctx.creatorManifest;
    start({ manifest, file:true });
  }
}
