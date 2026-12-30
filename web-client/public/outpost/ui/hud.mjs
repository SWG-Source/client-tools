import { HUD_FEATURES, assertId, compareVersions, stable, validateManifest, validateProject } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { resolveProfile } from '../resolve.mjs';
import { hudInfo } from './catalog.mjs';
import { editorSession, nextVersion } from './studio.mjs';

const capability = 'web.hud/1';
const readouts = Object.keys(HUD_FEATURES);
const covers = ['dusk', 'copper', 'amber', 'ice', 'orbit', 'canopy', 'glacier', 'dock'];
const labels = { vitals: 'Health and action', 'precision-target': 'Target distance and health', 'radar-compass': 'Compass bearing' };
const latest = project => project.releases.reduce((a, b) =>
  compareVersions(a.manifest.version, b.manifest.version) > 0 ? a : b).manifest;

function projectId(title, taken) {
  if (!title) return '';
  const stem = title.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const base = /^[a-z]/.test(stem) ? stem : 'hud-' + (stem || title.codePointAt(0).toString(16));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '-' + n;
    const id = base.slice(0, 46 - suffix.length).replace(/-$/, '') + suffix;
    if (taken(id)) continue;
    try { return assertId(id); } catch { /* Try a suffix for reserved names. */ }
  }
}

function initialSource({ state, route }) {
  const [, id, version, extra] = route.split('/');
  if (route === 'hud') return {};
  const project = state.catalog.projects.find(p => p.id === id);
  if (!project || extra !== undefined) return null;
  const manifest = version ? project.releases.find(r => r.manifest.version === version)?.manifest : latest(project);
  return manifest?.capability === capability ? { project, manifest } : null;
}

export function renderHud(ctx) {
  const { icon, link } = ctx;
  const local = ctx.state.mode === 'local';
  const header = `<nav class="crumb" aria-label="Breadcrumb">${link('tools', 'Tools', 'lnk')}
    ${icon('next')}<strong>HUD Studio</strong></nav>`;
  if (!initialSource(ctx)) return `${header}<div class="box"><h1>HUD release unavailable</h1>
    <p>Choose a ground HUD project in your catalog or open a project file.</p>
    ${link('hud', 'Open HUD Studio', 'btn primary')}</div>`;
  return `${header}
    <div class="lead">
      <h1>HUD Studio</h1>
      <p>Bundle ground readouts into one mod. For options players can switch on separately, <a href="#compose">create a collection</a>.</p>
    </div>
    <form class="hudStudio wrap" autocomplete="off" novalidate>
      <div class="hudOrigin column">
        <div class="pair full">
          <div class="row">
            <label for="hud-project">Start from</label>
            <select class="selector" id="hud-project"><option value="">New HUD</option></select>
            <input type="file" hidden accept=".json,application/json" aria-label="HUD project or manifest" data-file>
            <button class="smallbtn soft" type="button" data-load>${icon('box')} Open JSON</button>
            <button class="smallbtn soft" type="button" data-undo hidden>Undo load</button>
            <button class="lnk small" type="button" data-discard-draft hidden>Discard draft</button>
          </div>
          <div class="tabs" role="group" aria-label="Create from this project" data-modes hidden>
            <button type="button" class="chip" data-mode="copy">Copy with credit</button>
            <button type="button" class="chip" data-mode="update">Add a version</button>
          </div>
        </div>
        <small data-origin></small>
        <span class="warn small" role="alert" data-error></span>
      </div>
      <section class="box" aria-labelledby="hud-options">
        <div class="pair full"><h2 id="hud-options">Readouts</h2><span class="badge" data-count></span></div>
        <div class="hudChoices full" role="group" aria-labelledby="hud-options">
          ${readouts.map(id => `<label class="choice">
            <span class="hudSymbol">${icon(hudInfo[id].icon)}</span>
            <span class="flex"><b>${labels[id]}</b>
              <span class="small">${id === 'precision-target'
                ? 'Show tenths of a meter below 100 m and a percentage when target health is visible.'
                : hudInfo[id].detail}</span>
            </span>
            <input type="checkbox" value="${id}" aria-label="${labels[id]}">
          </label>`).join('')}
        </div>
        <p>When another mod also enables a readout, it appears only once. Removing either mod keeps the shared readout.</p>
        <details>
          <summary>Manifest <code>${capability}</code></summary>
          <pre data-json></pre>
          <div class="actions">
            <button class="smallbtn" type="button" data-manifest>${icon('download')} Export manifest</button>
            <a class="small" href="schemas/hud.schema.json" download>Download schema</a>
          </div>
          <p>A manifest holds one set of readouts. Use the project file to share your credit, terms and release history.</p>
        </details>
      </section>
      <section class="box hudDetails" aria-labelledby="hud-details">
        <div class="pair full">
          <h2 id="hud-details">Project</h2>
          <span class="badge" data-kind></span>
        </div>
        <div class="hudIdentity full">
          <label class="field">Project name
            <input name="title" type="text" required placeholder="Name your mod">
          </label>
          <label class="field">Credit
            <input name="by" type="text" required placeholder="Your name or alias">
          </label>
        </div>
        <label class="field">Description
          <textarea name="description" required rows="3" placeholder="Select readouts to draft a description"></textarea>
        </label>
        <button class="smallbtn soft" type="button" data-suggest hidden>Use selected readouts</button>
        <label class="field">License or terms
          <input type="text" name="license" required>
        </label>
        <div class="hudIdentity full">
          <label class="field">Project ID
            <input name="id" type="text" required spellcheck="false" autocapitalize="off" placeholder="Based on name" class="mono">
          </label>
          <label class="field">Version
            <input name="version" type="text" required spellcheck="false" class="mono">
          </label>
        </div>
        <button class="smallbtn soft" type="button" data-slug hidden>Generate ID from name</button>
        <label class="field">Release notes
          <textarea name="notes" required rows="2" placeholder="What changed in this version?"></textarea>
        </label>
        <small data-attribution></small>
      </section>
      <section class="box hudFinish" aria-labelledby="hud-output">
        <div class="hudCover full">
          <img alt="" data-picture>
          <div class="hudCaption">
            <span class="eyebrow" data-version></span>
            <h2 id="hud-output"></h2>
            <span data-by></span>
          </div>
        </div>
        <label class="field">Cover illustration
          <select name="art">${covers.map(k => `<option value="${k}">${k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select>
        </label>
        <div class="column">
          <strong data-filename></strong>
          <small data-package></small>
        </div>
        <div class="column full hudActions">
          <span class="small" role="status" data-status></span>
          <button class="btn full ${local ? '' : 'primary'}" data-export type="button">${icon('download')} Export project JSON</button>
          ${local ? `<button class="btn primary full" type="submit" data-add></button>
            <small data-review></small>`
            : `<small>To use this locally, choose Mods on the Web Client start page and open the exported project.</small>`}
        </div>
      </section>
    </form>`;
}

function basedOn(project, manifest) {
  const terms = [`Based on ${project.title} (${project.id} ${manifest.version}) by ${project.by}.`, project.license];
  if (project.source) terms.push(project.source);
  return terms.join('\n');
}

function start(source, projects, localIds) {
  const { project, manifest } = source;
  const loose = manifest && !project && !projects.has(manifest.id);
  const known = project && projects.get(project.id);
  const canUpdate = project && (!known || stable(known) === stable(project));
  const exportOnly = !!known && !localIds.includes(project.id);
  const prior = canUpdate && latest(project);
  const next = prior && nextVersion(prior.version);
  const copy = {
    title: project ? Array.from(project.title).slice(0, 121).join('').trimEnd() + ' · Copy' : '',
    by: '', license: 'Private use only', art: project?.art ?? 'orbit', notes: 'First release.',
    id: loose ? manifest.id : '', version: loose ? manifest.version : '1.0.0',
    description: '', customId: !!loose, customDescription: false,
  };
  const update = next && project.releases.length < 256 ? {
    title: project.title, by: project.by, id: project.id, license: project.license, art: project.art,
    description: project.description, version: next, notes: '', customId: true, customDescription: true,
  } : null;
  return { source, copy, update, prior, exportOnly, mode: 'copy', features: manifest?.features.slice() ?? [] };
}

// When another project already enables a readout both pins still matter.
// Never silently replace a collection's pin with an incompatible version.
function planReview(state, project, version) {
  const active = state.profiles.find(row => row.id === state.selected);
  if (!active) return { reason: 'Choose a profile in Library to review your HUD.' };
  const profile = structuredClone(active);
  const pin = profile.items.find(row => row.project === project.id);
  if (pin) pin.version = version;
  else if (profile.items.length < 64) profile.items.push({ project: project.id, version });
  else return { reason: 'This profile has 64 independent mods. Remove one before adding another.' };
  const catalog = { ...state.catalog, projects: state.catalog.projects.filter(p => p.id !== project.id).concat(project) };
  const result = resolveProfile(catalog, profile);
  if (result.issues.length) return { reason: result.issues[0] };
  return { profile };
}

export function bindHud(ctx) {
  const form = ctx.root.querySelector('.hudStudio');
  if (!form) return;
  const find = sel => form.querySelector(sel);
  const all = sel => [...form.querySelectorAll(sel)];
  const fields = Object.fromEntries(all('[name]').map(node => [node.name, node]));
  const choices = all('input[type="checkbox"]');
  const select = find('#hud-project'), file = find('[data-file]');
  const load = find('[data-load]'), undo = find('[data-undo]'), error = find('[data-error]');
  const download = find('[data-export]'), manifestButton = find('[data-manifest]');
  const add = find('[data-add]'), status = find('[data-status]');
  const projects = new Map(ctx.state.catalog.projects.map(project => [project.id, project]));
  const sources = new Map();
  const ref = m => m.id + '@' + m.version;
  let draft, previous, redo = false;
  const session = editorSession(ctx.route, form, () => ({ draft, previous, redo }), () => {
    draft = previous = null;
    startDraft(initialSource(ctx));
  });
  function exportOnly() {
    const source = draft.source.project;
    if (!source || draft.mode !== 'update') return false;
    const current = projects.get(source.id);
    return draft.exportOnly || (!!current && (!ctx.state.localIds.includes(source.id) || current !== source && stable(current) !== stable(source)));
  }

  for (const project of projects.values()) {
    if (project.releases[0].manifest.capability !== capability) continue;
    const manifest = latest(project);
    sources.set(ref(manifest), { project, manifest });
    select.add(new Option(`${project.title} · ${manifest.version} · ${project.by}`, ref(manifest)));
  }

  function startDraft(source) {
    if (!session.canLoad()) { display(); return; }
    previous = draft;
    redo = false;
    draft = start(source, projects, ctx.state.localIds);
    display();
  }

  function display() {
    const { source, update, mode } = draft;
    const { project, manifest } = source;
    const updating = mode === 'update';
    select.querySelector('[value="loaded"]')?.remove();
    const other = manifest && (source.file || !sources.has(ref(manifest)));
    if (other) {
      const title = project?.title ?? manifest.id;
      select.add(new Option(`${title} · ${manifest.version}${source.file ? ' · File' : ''}`, 'loaded'));
    }
    select.value = !manifest ? '' : other ? 'loaded' : ref(manifest);
    undo.hidden = !previous;
    undo.textContent = redo ? 'Redo load' : 'Undo load';
    error.textContent = '';
    find('[data-modes]').hidden = !update;
    for (const button of all('[data-mode]')) {
      const on = button.dataset.mode === mode;
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('on', on);
    }
    for (const input of choices) input.checked = draft.features.includes(input.value);
    for (const [key, node] of Object.entries(fields)) node.value = draft[mode][key];
    for (const key of ['id', 'title', 'by', 'license']) fields[key].disabled = updating;
    find('[data-origin]').textContent = updating
      ? `Only add a version if you maintain ${project.title}. Earlier releases stay intact. The latest version is ${draft.prior.version}.`
      : project ? `Your copy keeps the original credit in the release notes. Check the terms before sharing. ${project.license}`
      : manifest ? 'This manifest has no creator credit or terms. Confirm permission before sharing.' : '';
    find('[data-kind]').textContent = updating ? 'New version' : project ? 'Credited copy' : 'New project';
    find('[data-attribution]').textContent = project && !updating ? basedOn(project, manifest) : '';
    const origin = find('[data-origin]');
    if (exportOnly()) {
      origin.textContent += ' Export the project JSON for the catalog maintainer. This editor cannot replace a published project.';
    } else if (!updating && update && draft.exportOnly) {
      origin.textContent += ' Maintain this project? Choose Add a version to prepare a release for export.';
    } else if (project && !update) {
      origin.textContent += draft.prior
        ? ' The version or history limit has been reached. Create a new project to continue.'
        : ' The file differs from the catalog. For an update, select the current project under Start from.';
    }
    session.retain();
    refresh();
  }

  function compile() {
    const data = draft[draft.mode];
    const original = draft.source.project;
    const updating = draft.mode === 'update';
    let manifest, project;
    let message = '';
    try {
      if (!draft.features.length) throw new Error('Choose at least one readout.');
      const id = data.id.trim(), version = data.version.trim();
      if (!id) throw new Error('Name your project or enter an ID to create its manifest.');
      if (!updating && (projects.has(id) || original?.id === id)) throw new Error('That project ID is taken. Give your copy a new ID.');
      if (updating && compareVersions(version, draft.prior.version) <= 0)
        throw new Error('Choose a version higher than ' + draft.prior.version + '.');
      manifest = validateManifest({ id, version, capability, requires: {}, features: draft.features.slice() });
      if (!data.title.trim()) throw new Error('Give your project a name.');
      if (!data.by.trim()) throw new Error('Add your name or alias in Credit.');
      let notes = data.notes.trim();
      if (!notes) throw new Error('Describe this release in the notes.');
      if (original && !updating) notes += '\n\n' + basedOn(original, draft.source.manifest);
      // Retain identical release bytes for repeated exports and the local save.
      data.stamp ??= new Date().toISOString();
      const record = { manifest, publishedAt: data.stamp, notes };
      const base = updating ? original : { id, title: data.title.trim(), by: data.by.trim(), license: data.license.trim(), releases: [] };
      project = validateProject({
        ...base, art: data.art, description: data.description.trim(), releases: [...base.releases, record]
      });
    } catch (e) { message = e.message; }
    return { manifest, project, message };
  }

  function refresh() {
    const data = draft[draft.mode], { features } = draft;
    if (!data.customId) {
      data.id = projectId(data.title.trim(), id => projects.has(id) || draft.source.project?.id === id);
      fields.id.value = data.id;
    }
    const description = features.map(id => hudInfo[id].detail).join(' ');
    if (!data.customDescription) fields.description.value = data.description = description;
    find('[data-slug]').hidden = !data.customId || draft.mode === 'update';
    find('[data-suggest]').hidden = !description || !data.customDescription || data.description === description;
    find('[data-count]').textContent = `${features.length} of ${readouts.length}`;
    find('#hud-output').textContent = data.title.trim() || 'Untitled HUD';
    find('[data-by]').textContent = data.by.trim();
    find('[data-version]').textContent = data.version.trim() ? 'Ground HUD · v' + data.version.trim() : 'Ground HUD';
    const cover = find('[data-picture]');
    if (cover.getAttribute('src') !== ctx.art(data.art)) cover.src = ctx.art(data.art);
    const { manifest, project, message } = compile();
    find('[data-json]').textContent = manifest ? JSON.stringify(manifest, null, 2) : message;
    find('[data-filename]').textContent = manifest ? manifest.id + '-' + manifest.version + '.project.json' : '';
    const count = draft.mode === 'update' ? draft.source.project.releases.length + 1 : 1;
    find('[data-package]').textContent = count === 1 ? 'One release with credit and terms.' : `All ${count} releases, with credit and terms.`;
    status.textContent = message;
    status.classList.remove('warn');
    manifestButton.disabled = !manifest;
    download.disabled = !project;
    if (add) add.hidden = exportOnly();
    if (add && add.hidden) {
      add.disabled = true;
      find('[data-review]').textContent = 'Export only. This keeps the installed catalog unchanged.';
    } else if (add) {
      const plan = project && planReview(ctx.state, project, manifest.version);
      add.disabled = !project;
      add.textContent = plan?.reason ? 'Save to local catalog' : 'Save locally and review';
      find('[data-review]').textContent = plan?.reason || (plan
        ? `Review changes to ${plan.profile.name} before applying them. Other profiles stay unchanged.`
        : 'Saving adds the project to your local catalog. You choose when to apply it.');
    }
    return { manifest, project };
  }

  for (const [name, input] of Object.entries(fields)) {
    input.addEventListener('input', () => {
      const data = draft[draft.mode];
      data[name] = input.value;
      if (name === 'id') data.customId = true;
      if (name === 'description') data.customDescription = true;
      delete data.stamp;
      refresh();
    });
  }
  for (const input of choices) input.addEventListener('change', () => {
    draft.features = choices.filter(box => box.checked).map(box => box.value);
    delete draft.copy.stamp;
    if (draft.update) delete draft.update.stamp;
    refresh();
  });
  for (const [name, flag, selector] of [['id', 'customId', '[data-slug]'], ['description', 'customDescription', '[data-suggest]']]) {
    find(selector).addEventListener('click', () => {
      const data = draft[draft.mode];
      data[flag] = false;
      delete data.stamp;
      session.retain(true);
      refresh();
      fields[name].focus();
    });
  }
  for (const button of all('[data-mode]')) button.addEventListener('click', () => {
    if (!draft.update) return;
    draft.mode = button.dataset.mode;
    display();
  });
  select.addEventListener('change', () => startDraft(sources.get(select.value) || {}));
  undo.addEventListener('click', () => {
    if (!previous) return;
    [previous, draft] = [draft, previous];
    redo = !redo;
    display();
  });
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen || form.inert) return;
    form.inert = true;
    try {
      if (chosen.size > 2 * 1024 * 1024) throw new Error('Choose a project or manifest up to 2 MiB.');
      const data = parseData(new TextDecoder('utf-8', { fatal: true }).decode(await chosen.arrayBuffer()));
      if (!form.isConnected) return;
      const project = data?.releases ? validateProject(data) : null;
      const manifest = project ? latest(project) : validateManifest(data);
      if (manifest.capability !== capability) throw new Error('Choose a ground HUD project or HUD manifest.');
      startDraft({ manifest, project, file: true });
    } catch (e) {
      error.textContent = e instanceof TypeError ? 'Use a UTF-8 JSON document.' : e.message;
    } finally {
      form.inert = false;
      load.focus();
    }
  });

  for (const button of [download, manifestButton]) button.addEventListener('click', () => {
    const { manifest, project } = refresh();
    if (button.disabled || !manifest) return;
    const base = manifest.id + '-' + manifest.version;
    if (button === download) {
      ctx.save(base + '.project.json', project);
      session.exported();
    }
    else ctx.save(base + '.hud.json', manifest);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!add || form.inert || ctx.state.mode !== 'local' || exportOnly()) return;
    const { project, manifest } = refresh();
    if (!project) return;
    form.inert = true;
    add.textContent = 'Saving…';
    try {
      await ctx.mutate('importProject', { project });
      session.exported();
      if (!form.isConnected) return;
      const plan = planReview(ctx.state, project, manifest.version);
      ctx.notify('HUD saved in your local catalog.');
      if (plan.profile) ctx.review(plan.profile);
      else ctx.go('project/' + project.id + '/' + manifest.version);
    } catch (e) {
      form.inert = false;
      refresh();
      status.classList.add('warn');
      status.textContent = e.message;
      add.focus();
    }
  });

  if (session.saved) {
    ({ draft, previous, redo } = session.saved);
    display();
  }
  if (ctx.creatorManifest?.capability === capability) {
    const manifest = validateManifest(ctx.creatorManifest);
    delete ctx.creatorManifest;
    startDraft({ manifest, file: true });
  } else if (!draft) startDraft(initialSource(ctx));
}
