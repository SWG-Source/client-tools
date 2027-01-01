import {
  TYPOGRAPHY as capability, VITALS_TEXT as target,
  assertId, compareVersions, stable, validateManifest, validateProject,
} from '../model.mjs';
import { parseData } from '../parse.mjs';
import { resolveProfile } from '../resolve.mjs';
import { reviewFile } from './share.mjs';
import { editorDraftRoutes, editorSession, nextVersion } from './studio.mjs';

const covers = ['orbit','copper','glacier','dusk','amber','ice','canopy','dock'];
const ref = manifest => `${manifest.id}@${manifest.version}`;
const newest = project => project.releases.reduce((a,b) =>
  compareVersions(a.manifest.version, b.manifest.version) > 0 ? a : b).manifest;

function sourceForRoute({ state, route }) {
  if (route === 'typography') return {};
  const [, id, version, extra] = route.split('/');
  const project = state.catalog.projects.find(p => p.id === id);
  const manifest = project?.releases.find(r => r.manifest.version === version)?.manifest;
  return extra === undefined && manifest?.capability === capability ? { project, manifest } : null;
}

export function renderTypography(ctx) {
  const { state, link, icon, esc } = ctx;
  const routes = editorDraftRoutes('typography');
  const others = routes.filter(route => route !== ctx.route);
  const pending = others.length ? `<nav class="ty-drafts" aria-label="Other unsaved typography drafts">
    <strong>Other drafts in this tab</strong>
    ${others.map(route => link(route, route === 'typography' ? 'Main editor' :
      route.split('/').slice(1).join(' · '), 'ty-link')).join('')}
  </nav>` : '';
  const local = state.mode === 'local';
  const support = local && state.boot?.supportsTypography;
  const header = `<nav class="crumb" aria-label="Breadcrumb">
    ${link('tools','Creator tools','lnk')}${icon('next')}<strong>HUD typography</strong>
  </nav>`;
  if (!sourceForRoute(ctx) && !routes.includes(ctx.route)) return `${header}${pending}<section class="box">
    <h1>Typography release unavailable</h1><p>Choose an existing typography release or open a project file.</p>
    ${link('typography','Open the typography editor','btn primary')}</section>`;

  return `${header}
    <div class="ty-head">
      <div><div class="eyebrow">${icon('monitor')} Ground HUD pilot</div>
        <h1>HUD typography</h1>
        <p>Change the size of your own health and action numbers on the ground. Target readouts, radar, chat and space stay unchanged.</p>
      </div>
      <aside>
        <strong>${support ? 'Typography hooks detected' : local ? 'Build support required' : 'Export from this browser'}</strong>
        <p>${support ? 'The game chooses an installed font and measures each readout in its actual HUD window.' :
          'You can prepare a project here. Applying it requires a local Web Client build with the typography pilot.'}</p>
        <a class="ty-link" href="#interfaces/${esc(capability)}">Interface requirements ${icon('arrow')}</a>
      </aside>
    </div>
    ${pending}
    <form class="ty-editor" autocomplete="off" novalidate>
      <div class="ty-origin">
        <div class="actions">
          <label for="ty-source">Start from</label>
          <select id="ty-source" class="selector"><option value="">New project</option></select>
          <input type="file" accept=".json,application/json" data-file hidden aria-label="Typography project or manifest">
          <button class="smallbtn" type="button" data-open>${icon('box')} Open JSON</button>
          <button class="smallbtn" type="button" data-original hidden>Review original for import</button>
          <button class="smallbtn soft" type="button" data-undo hidden>Undo load</button>
          <button class="lnk" type="button" data-discard-draft hidden>Discard draft</button>
        </div>
        <div class="tabs" role="group" aria-label="Project mode" data-modes hidden>
          <button type="button" class="chip" data-mode="copy">Credited copy</button>
          <button type="button" class="chip" data-mode="update">Add a version</button>
        </div>
        <div class="ty-recovery" data-recovery hidden>
          <p role="status" data-recovery-note></p>
          <button type="button" class="smallbtn" data-recover hidden>Move edits to a credited copy</button>
        </div>
        <p data-source-note></p>
        <p role="alert" tabindex="-1" class="ty-error" data-error></p>
      </div>
      <section class="box ty-options" aria-labelledby="ty-hud">
        <h2 id="ty-hud">Readout settings</h2>
        <label class="field">Required HUD release
          <select name="hud" required aria-describedby="ty-pin ty-hud-state"><option value="">Choose a HUD and version</option></select>
        </label>
        <p class="small" id="ty-pin">Only HUD releases with health and action numbers are eligible. Players need the exact version you choose.</p>
        <div class="ty-dependency" data-hud-info id="ty-hud-state"></div>
        <fieldset>
          <legend>Requested size</legend>
          <label class="ty-choice"><input type="radio" name="step" value="larger">
            <span><b>Larger</b><small>Request the first size increase.</small></span></label>
          <label class="ty-choice"><input type="radio" name="step" value="largest">
            <span><b>Largest</b><small>Request the larger of the two increases.</small></span></label>
        </fieldset>
        <fieldset>
          <legend>When the text won’t fit</legend>
          <label class="ty-choice"><input type="radio" name="overflow" value="step-down">
            <span><b>Step down</b><small>Try a smaller supported size before returning to the original display.</small></span></label>
          <label class="ty-choice"><input type="radio" name="overflow" value="stock">
            <span><b>Keep the original</b><small>Return directly to the original display when the requested size won’t fit.</small></span></label>
        </fieldset>
        <p class="small">One typography project controls both numbers. Match the HUD versions in your profile and collections before choosing a text size in review.</p>
      </section>
      <section class="box ty-settings" aria-labelledby="ty-identity">
        <h2 id="ty-identity">Project and rights</h2>
        <label class="field">Project name<input type="text" name="title" maxlength="128" required></label>
        <div class="ty-pair">
          <label class="field">Project ID<input class="mono" name="id" required maxlength="46" placeholder="Based on name" autocapitalize="off" spellcheck="false"></label>
          <label class="field">Version<input class="mono" name="version" required maxlength="20" spellcheck="false"></label>
        </div>
        <button type="button" class="lnk small" data-slug hidden>Generate ID from name</button>
        <label class="field">Creator credit<input type="text" name="by" required maxlength="128" placeholder="Your name or alias"></label>
        <label class="field">License or terms<input type="text" name="license" required maxlength="256"></label>
        <label class="field">Description<textarea name="description" required rows="3" maxlength="4096"></textarea></label>
        <button type="button" class="lnk small" data-suggest hidden>Use the selected settings as the description</button>
        <label class="field">Release notes<textarea name="notes" required rows="2" maxlength="4096" placeholder="What changed?"></textarea></label>
        <small data-attribution></small>
      </section>
      <section class="box ty-output" aria-labelledby="ty-package">
        <div class="ty-cover">
          <img alt="" data-cover>
          <div><span class="eyebrow" data-version></span><h2 id="ty-package"></h2><span data-credit></span></div>
        </div>
        <label class="field">Cover illustration
          <select name="art">${covers.map(name => `<option value="${name}">${name[0].toUpperCase()+name.slice(1)}</option>`).join('')}</select>
        </label>
        <details><summary>Manifest <code>${capability}</code></summary>
          <pre data-json></pre>
          <p class="small">A manifest contains only the settings and HUD dependency. Share the project to include credit, terms and release history.</p>
          <button class="smallbtn" type="button" data-manifest>${icon('download')} Export manifest</button>
        </details>
        <div><strong data-filename></strong><p class="small" data-history></p></div>
        <p role="status" data-status></p>
        <button type="button" data-export class="btn ${local ? '' : 'primary'}">${icon('download')} Export project JSON</button>
        ${local ? `<button type="submit" class="btn primary" data-add>Save locally</button>
          <small data-review></small>` : ''}
        <p class="small">The HUD project stays separate. Check the terms of both projects before sharing.</p>
      </section>
    </form>`;
}

const hudRef = manifest => Object.entries(manifest.requires)[0].join('@');

function availableHuds(projects) {
  const huds = new Map();
  for (const project of projects.values()) {
    if (project.releases[0].manifest.capability !== 'web.hud/1') continue;
    const manifests = project.releases.map(release => release.manifest).filter(m => m.features.includes('vitals'));
    manifests.sort((a,b) => compareVersions(b.version,a.version));
    for (const manifest of manifests) huds.set(ref(manifest), { project, manifest });
  }
  return huds;
}

function sourceCredit({ project, manifest }) {
  return [`Based on ${project.title} (${ref(manifest)}) by ${project.by}.`, project.license, project.source]
    .filter(Boolean).join('\n');
}

function newDraft(source, projects) {
  const { project, manifest } = source;
  const settings = {
    hud: manifest ? hudRef(manifest) : '',
    step: manifest?.step || 'larger', overflow: manifest?.overflow || 'step-down',
    art: project?.art || 'copper',
  };
  const loose = manifest && !project && !projects.has(manifest.id);
  const copy = {
    ...settings, title: project ? Array.from(project.title).slice(0,121).join('').trimEnd() + ' · Copy' : '',
    id: loose ? manifest.id : '', version: loose ? manifest.version : '1.0.0',
    customId: !!loose, by:'', license:'Private use only', notes:'First release.', description:'',
  };
  const known = project && projects.get(project.id);
  const latest = project && newest(project);
  const next = latest && nextVersion(latest.version);
  const update = next && project.releases.length < 256 && (!known || stable(known) === stable(project)) ? {
    ...settings, title:project.title, by:project.by, id:project.id, license:project.license,
    customId:true, version:next, notes:'', customDescription:true, description:project.description,
  } : null;
  return { source, copy, update, mode:'copy' };
}

function suggestedId(title, taken) {
  if (!title) return '';
  const stem = title.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const base = /^[a-z]/.test(stem) ? stem : 'vitals-' + (stem || title.codePointAt(0).toString(16));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '-' + n;
    const id = base.slice(0,46 - suffix.length).replace(/-$/,'') + suffix;
    if (taken(id)) continue;
    try { return assertId(id); } catch { /* Try a suffix after a reserved name. */ }
  }
}

function build(draft, huds, taken) {
  const data = draft[draft.mode];
  const original = draft.source.project;
  const updating = draft.mode === 'update';
  let manifest;
  try {
    if (!data.hud) throw new Error('Choose a HUD release with health and action numbers.');
    const hud = huds.get(data.hud)?.manifest;
    if (!hud) throw new Error(`The HUD release ${data.hud} is unavailable or lacks vitals. Restore it or choose a different release.`);
    const id = data.id.trim(), version = data.version.trim();
    if (!id) throw new Error('Name your project or enter a project ID.');
    if (!updating && taken(id)) throw new Error('This project ID is in use. Choose another ID for your copy.');
    const candidate = validateManifest({ id, version, capability, requires:{ [hud.id]:hud.version },
      target, step:data.step, overflow:data.overflow });
    if (updating && compareVersions(version,newest(original).version) <= 0)
      throw new Error(`Choose a version higher than ${newest(original).version}.`);
    manifest = candidate;
    if (!data.title.trim()) throw new Error('Give your project a name.');
    if (!data.by.trim()) throw new Error('Add your creator credit.');
    if (!data.license.trim()) throw new Error('Describe the license or terms for your project.');
    if (!data.description.trim()) throw new Error('Describe how this project changes your readouts.');
    let notes = data.notes.trim();
    if (!notes) throw new Error('Describe this version in the release notes.');
    if (!updating && original) notes += '\n\n' + sourceCredit(draft.source);
    const base = updating ? original : {
      id, title:data.title.trim(), by:data.by.trim(), license:data.license.trim(), releases:[],
    };
    data.stamp ??= new Date().toISOString();
    const project = validateProject({ ...base, art:data.art, description:data.description.trim(),
      releases:[...base.releases, { manifest, publishedAt:data.stamp, notes }] });
    return { project, manifest };
  } catch (error) {
    return { manifest, message:error.message };
  }
}

// Resolve the exact dependency through the normal resolver. A collection's HUD
// pin or another typography choice must never be overwritten by the editor.
function reviewPlan(state, project, manifest) {
  if (!state.boot?.supportsTypography)
    return { reason:'Save the project here. To apply it, choose a build with typography support.' };
  const active = state.profiles.find(entry => entry.id === state.selected);
  if (!active) return { reason:'Select a profile in your library before reviewing this project.' };
  const profile = structuredClone(active);
  const pin = profile.items.find(entry => entry.project === project.id);
  if (pin) pin.version = manifest.version;
  else if (profile.items.length < 64) profile.items.push({ project:project.id, version:manifest.version });
  else return { reason:'This profile already has 64 independent mods. Remove one before adding another.' };
  const catalog = { ...state.catalog, projects:state.catalog.projects.filter(p => p.id !== project.id).concat(project) };
  const result = resolveProfile(catalog, profile);
  if (result.issues.length) return { reason:result.issues[0] };
  const other = profile.winners[target];
  const conflict = result.conflicts.some(entry => entry.target === target);
  const note = other && other !== project.id ? `Your existing choice ${other} stays selected until you change it in review.` :
    conflict ? 'Choose which project controls the text during review.' : `Review ${profile.name} before applying the new settings.`;
  return { profile, note };
}

export function bindTypography(ctx) {
  const form = ctx.root.querySelector('.ty-editor');
  if (!form) return;
  const get = selector => form.querySelector(selector);
  const field = key => form.elements.namedItem(key);
  const catalog = ctx.state.catalog;
  const opening = sourceForRoute(ctx);
  const projects = new Map(catalog.projects.map(project => [project.id,project]));
  const huds = availableHuds(projects), sources = new Map();
  const select = get('#ty-source'), file = get('[data-file]'), undo = get('[data-undo]');
  const status = get('[data-status]'), error = get('[data-error]'), add = get('[data-add]');
  let draft, previous, redo = false;
  const session = editorSession(ctx.route, form, () => ({ draft, previous, redo }), () => {
    draft = previous = null;
    session.retain();
    if (!opening) return ctx.go('typography');
    start(opening);
    select.focus();
  });
  const updating = () => draft.mode === 'update';
  const taken = id => projects.has(id) || ctx.state.localIds?.includes(id) || id === draft.source.project?.id;
  // The local catalog may have changed while this draft was away from the editor.
  const currentSources = new WeakMap();
  function sourceMatches(source) {
    const current = projects.get(source.id);
    if (!current) return false;
    if (!currentSources.has(source))
      currentSources.set(source, current === source || stable(current) === stable(source));
    return currentSources.get(source);
  }
  function exportOnly() {
    if (!updating()) return '';
    const source = draft.source.project;
    const current = projects.get(source.id);
    if (!current) return draft.source.file ? '' :
      'Export only. Restore the original release or move your edits to a credited copy to save under a new ID.';
    if (!ctx.state.localIds?.includes(source.id))
      return 'Export only. A published project cannot be replaced in this catalog.';
    return sourceMatches(source) ? '' : 'Export only. The local project changed. Open its current release to add a version.';
  }
  for (const [key, { project, manifest }] of huds)
    field('hud').add(new Option(`${project.title} · ${manifest.version} · ${project.id}`, key));
  for (const project of projects.values()) {
    if (project.releases[0].manifest.capability !== capability) continue;
    const manifest = newest(project);
    sources.set(ref(manifest), { project, manifest });
    select.add(new Option(`${project.title} · ${manifest.version} · ${project.by}`, ref(manifest)));
  }

  function start(source) {
    if (!session.canLoad()) { display(); return; }
    previous = draft;
    redo = false;
    draft = newDraft(source, projects);
    display();
  }

  const recover = get('[data-recover]');
  function recoveryNotice() {
    const { project, file } = draft.source;
    const unavailable = project && (projects.has(project.id) ? !sourceMatches(project) : !file);
    const missingHud = draft[draft.mode].hud && !huds.has(draft[draft.mode].hud);
    const copyPending = draft.changedModes?.has('copy');
    const messages = [];
    if (unavailable) {
      messages.push(`The catalog entry for ${project.title} has changed or disappeared. Your draft and its original credit are still in this tab.`);
      if (updating()) messages.push(copyPending ?
        'Your credited copy also has edits. Export that copy before moving this version’s changes into it.' :
        'Move these settings and notes to a new project ID and enter your credit and terms.');
    } else if (!opening) messages.push('The release at this address is unavailable. You can finish this draft or discard it.');
    if (missingHud) messages.push('Restore the required HUD or select another release with vitals before exporting.');
    const note = get('[data-recovery-note]');
    if (note.textContent !== messages.join(' ')) note.textContent = messages.join(' ');
    get('[data-recovery]').hidden = !messages.length;
    recover.hidden = !(unavailable && updating() && !copyPending);
  }
  recover.onclick = () => {
    if (recover.hidden || !updating() || draft.changedModes?.has('copy')) return;
    const original = newDraft(draft.source, projects);
    const { hud, step, overflow, art, version, description, notes } = draft.update;
    // Keep editable values. Copy mode supplies a fresh ID and carries the
    // original credit, terms and source into the published release notes.
    draft.copy = {
      ...original.copy, hud, step, overflow, art, version, description, notes, customDescription:true,
    };
    draft.update = original.update;
    draft.changedModes?.delete('update');
    draft.mode = 'copy';
    session.retain(true);
    display();
    field(huds.has(hud) ? 'by' : 'hud').focus();
  };

  function display() {
    const { project, manifest, file } = draft.source;
    const data = draft[draft.mode];
    const custom = manifest && (file || !sources.has(ref(manifest)));
    select.querySelector('[value="loaded"]')?.remove();
    if (custom) select.add(new Option(`${project?.title || manifest.id} · ${manifest.version}${file ? ' · File' : ''}`, 'loaded'));
    select.value = !manifest ? '' : custom ? 'loaded' : ref(manifest);
    get('[data-modes]').hidden = !draft.update;
    get('[data-original]').hidden = !(file && project && add);
    for (const button of form.querySelectorAll('[data-mode]')) {
      const on = button.dataset.mode === draft.mode;
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('on', on);
    }
    undo.hidden = !previous;
    undo.textContent = redo ? 'Redo load' : 'Undo load';
    error.textContent = '';
    const hudSelect = field('hud');
    hudSelect.querySelector('[data-missing]')?.remove();
    if (data.hud && !huds.has(data.hud)) {
      const missing = new Option('Unavailable · ' + data.hud, data.hud);
      missing.dataset.missing = '';
      hudSelect.add(missing);
    }
    for (const key of ['hud','step','overflow','art','title','id','by','license','description','notes','version'])
      field(key).value = data[key];
    for (const key of ['title','id','by','license']) field(key).readOnly = updating();
    get('[data-attribution]').textContent = project && !updating() ? sourceCredit(draft.source) : '';
    get('[data-source-note]').textContent = updating() ?
      `Only add a version if you maintain this project. The latest release is ${newest(project).version}. Credit and terms stay fixed.` :
      project ? 'The copy keeps the original credit and terms in its release notes. Check your permission before sharing.' +
        (draft.update ? '' : ' Only a copy is available because the history differs or the version limit was reached.') :
      manifest ? 'A standalone manifest carries no rights or credit. Check its source before sharing.' : '';
    session.retain();
    refresh();
  }

  let shownHud = null;
  function showDependency(hud) {
    const key = hud || draft[draft.mode].hud;
    if (shownHud === key) return;
    shownHud = key;
    const dependency = get('[data-hud-info]');
    const go = document.createElement('a');
    if (hud) {
      const { project, manifest } = hud;
      go.href = '#project/' + project.id + '/' + manifest.version;
      go.textContent = `${project.title} ${manifest.version} · ${project.by}`;
      const terms = document.createElement('small');
      terms.textContent = project.license;
      dependency.replaceChildren(go, terms);
    } else {
      const missing = !!draft[draft.mode].hud;
      go.href = missing && add ? '#open' : '#hud';
      if (missing) go.onclick = () => session.retain(true);
      go.textContent = missing && add ? 'Review a HUD project for import' : 'Create a HUD with vitals';
      dependency.replaceChildren(go);
      if (!huds.size) dependency.prepend('No eligible releases in this catalog. ');
    }
  }

  function refresh() {
    const data = draft[draft.mode];
    if (!data.customId) field('id').value = data.id = suggestedId(data.title.trim(), taken);
    get('[data-slug]').hidden = updating() || !data.customId;
    const hud = huds.get(data.hud);
    showDependency(hud);
    field('hud').setAttribute('aria-invalid', String(!!data.hud && !hud));
    recoveryNotice();
    const suggestion = hud ? `Request the ${data.step} text size for my ground health and action readouts in ${hud.project.title} ${hud.manifest.version}. ` +
      (data.overflow === 'stock' ? 'Keep the original display if the text won’t fit.' : 'Step down when space is limited.') : '';
    if (!data.customDescription) field('description').value = data.description = suggestion;
    get('[data-suggest]').hidden = !suggestion || !data.customDescription || data.description === suggestion;
    const { manifest, project, message } = build(draft, huds, taken);
    const cover = get('[data-cover]');
    if (cover.getAttribute('src') !== ctx.art(data.art)) cover.src = ctx.art(data.art);
    get('#ty-package').textContent = data.title.trim() || 'Untitled typography';
    get('[data-credit]').textContent = data.by.trim();
    get('[data-version]').textContent = data.version.trim() ? `Pilot · v${data.version.trim()}` : 'Pilot';
    get('[data-json]').textContent = manifest ? JSON.stringify(manifest,null,2) : message;
    get('[data-manifest]').disabled = !manifest;
    get('[data-export]').disabled = !project;
    get('[data-filename]').textContent = manifest ? `${manifest.id}-${manifest.version}.project.json` : '';
    get('[data-history]').textContent = project ? `${project.releases.length} ${project.releases.length === 1 ? 'release' : 'releases'} with credit and terms.` : '';
    if (status.textContent !== (message || '')) status.textContent = message || '';
    if (add) {
      const missing = project?.releases.find(row => !huds.has(hudRef(row.manifest)));
      const restricted = exportOnly();
      add.hidden = !!restricted;
      add.disabled = !project || add.hidden || !!missing;
      const plan = !add.disabled && reviewPlan(ctx.state, project, manifest);
      add.textContent = plan?.profile ? 'Save locally and review' : 'Save to local catalog';
      get('[data-review]').textContent = restricted ? restricted :
        missing ? `Restore ${hudRef(missing.manifest)} for release ${missing.manifest.version} before saving locally.` :
        plan?.reason || plan?.note || 'Saving adds the project to your local catalog. Review it before applying.';
    }
    return { project, manifest };
  }

  for (const input of form.querySelectorAll('[name]')) {
    input.addEventListener('input', () => {
      const data = draft[draft.mode];
      data[input.name] = input.value;
      if (input.name === 'id') data.customId = true;
      if (input.name === 'description') data.customDescription = true;
      delete data.stamp;
      error.textContent = '';
      refresh();
    });
  }
  for (const [key, flag, selector] of [['id','customId','[data-slug]'],['description','customDescription','[data-suggest]']]) {
    get(selector).onclick = () => {
      const data = draft[draft.mode];
      data[flag] = false;
      delete data.stamp;
      session.retain(true);
      refresh();
      field(key).focus();
    };
  }
  for (const button of form.querySelectorAll('[data-mode]')) button.onclick = () => {
    if (!draft.update) return;
    draft.mode = button.dataset.mode;
    display();
  };
  // A source change has its own undo step and does not edit the old draft.
  select.oninput = event => event.stopPropagation();
  select.onchange = () => start(sources.get(select.value) || {});
  undo.onclick = () => {
    if (!previous) return;
    [previous, draft] = [draft, previous];
    redo = !redo;
    display();
  };
  get('[data-open]').onclick = () => file.click();
  get('[data-original]').onclick = () => {
    const source = draft.source;
    if (!add || !source.file || !source.project) return;
    // Open performs the same history and dependency checks as other imports.
    reviewFile(ctx, new TextEncoder().encode(JSON.stringify(source.project)));
  };
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen || form.inert) return;
    form.inert = true;
    try {
      if (chosen.size > 2 * 1024 * 1024) throw new Error('Choose a project or manifest up to 2 MiB.');
      const data = parseData(new TextDecoder('utf-8', { fatal:true }).decode(await chosen.arrayBuffer()));
      if (!form.isConnected) return;
      const project = data?.releases ? validateProject(data) : null;
      const manifest = project ? newest(project) : validateManifest(data);
      if (manifest.capability !== capability) throw new Error('Choose a typography project or manifest.');
      start({ project, manifest, file:true });
    } catch (e) {
      error.textContent = e instanceof TypeError ? 'Use a UTF-8 JSON file.' : e.message;
    } finally {
      form.inert = false;
      if (form.isConnected) get('[data-open]').focus();
    }
  };
  get('[data-manifest]').onclick = () => {
    const { manifest } = refresh();
    if (manifest) ctx.save(`${manifest.id}-${manifest.version}.typography.json`,manifest);
  };
  get('[data-export]').onclick = () => {
    const { project, manifest } = refresh();
    if (!project) return;
    ctx.save(`${project.id}-${manifest.version}.project.json`,project);
    session.exported();
    recoveryNotice();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!add || form.inert || ctx.state.mode !== 'local') return;
    if (ctx.state.catalog !== catalog) {
      session.retain(true);
      ctx.render();
      ctx.notify('The catalog changed while you were editing. Check the project ID and HUD release before saving.');
      ctx.root.querySelector('#ty-source')?.focus();
      return;
    }
    const { project, manifest } = refresh();
    if (!project || add.disabled || add.hidden) return;
    const stillCurrent = session.captureEdit();
    const origin = location.hash;
    form.inert = true;
    add.textContent = 'Saving…';
    try {
      await ctx.mutate('importProject', { project });
      if (!form.isConnected || location.hash !== origin) return;
      form.inert = false;
      if (!stillCurrent()) {
        refresh();
        ctx.notify('The earlier version was saved. Your current edits remain in this tab.');
        return;
      }
      session.exported();
      ctx.notify('Typography saved in your local catalog.');
      const plan = reviewPlan(ctx.state, project, manifest);
      const before = location.hash;
      if (plan.profile) ctx.review(plan.profile);
      // A declined draft replacement keeps the old review. Open the saved
      // project so the user can return to that review in their own time.
      if (before === location.hash) ctx.go('project/' + project.id + '/' + manifest.version);
    } catch (e) {
      if (!form.isConnected || location.hash !== origin) return;
      form.inert = false;
      refresh();
      error.textContent = e.message;
      error.focus();
    } finally {
      form.inert = false;
    }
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
