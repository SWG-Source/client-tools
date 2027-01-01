import { adapters, adapterFor, customSetting, familyOf, selection, supportsSettings } from '../adapters/index.mjs';
import { assertId, compareVersions, stable, validateManifest, validateProject } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { resolveProfile } from '../resolve.mjs';
import { reviewFile } from './share.mjs';
import { editorDraftRoutes, editorSession, nextVersion } from './studio.mjs';

const covers = ['orbit', 'copper', 'glacier', 'dusk', 'amber', 'ice', 'canopy', 'dock'];
const directory = Object.entries(adapters).sort((a, b) => a[1].slot - b[1].slot);
const groups = [
  ['HUD and controls', [6, 7, 8, 9, 10, 11]],
  ['Sound and performance', [12, 19, 20]],
  ['Objects and scenery', [13, 14, 15, 16, 17, 18]],
];

// All actual option values, targets and descriptions live in the shared encoders.
// Keep the extra guidance here about finding the effect in the game.
const details = {
  6: ['clock', 'copper', 'Use an ability with a cooldown on your own ground toolbar. The game keeps its usual rounding and hides the timer during warmup and execution.'],
  7: ['grid', 'orbit', 'Turn on cooldown text in game options. The label must fit in the slot without covering a shortcut. You can combine this with Cooldown seconds.'],
  8: ['radio', 'amber', 'Minimize the ground radar to see its workspace icon. The installed image must fit the original 32-unit icon.'],
  9: ['book', 'dock', 'Hover a visible ground radar contact in the English client. Only the word “Distance” in that tooltip can change.'],
  10: ['settings', 'glacier', 'Rebind a toolbar slot in game options. The hint follows the live binding. An unassigned slot can show a dash.'],
  11: ['globe', 'canopy', 'Open the planet map and show cities. Your zoom, discovery rules and category filters still apply.'],
  12: ['monitor', 'dock', 'Open a default backpack with interface sound enabled. The English caption needs an audible cue and space near the focused ground toolbar.'],
  13: ['box', 'ice', 'Inspect the two snowball icons in inventory. The installed trophy supplies their image. This choice gives you no items.'],
  14: ['image', 'copper', 'Look at a frame that uses the first Tatooine landscape. All uses of the same texture share its tint.'],
  15: ['star', 'dusk', 'Look at the sky when stars are visible. The scene still controls their brightness and fade.'],
  16: ['box', 'amber', 'View Life Day ornament 09 at several distances. Only the middle level uses the lighter model.'],
  17: ['user', 'orbit', 'Inspect the standard male Imperial cap on a compatible wearer. Only its second level of detail changes.'],
  18: ['user', 'canopy', 'Use the untargeted wave2 greeting on a standard Human male character. Other gestures keep their original motion.'],
  19: ['spark', 'glacier', 'Watch a musician perform a flourish. The change affects the decorative notes, including all three intensity levels.'],
  20: ['radio', 'ice', 'Open a default inventory container. Compare at the same interface volume. A muted game stays muted.'],
};

function supported(state, adapter, value) {
  return supportsSettings(state.boot, [{ family:familyOf(adapter), bytes:adapter.encode(value) }]);
}
const createRoute = capability => 'adapters/new/' + capability;
const byVersion = (a, b) => compareVersions(b.manifest.version, a.manifest.version);
const latest = project => project.releases.reduce((a, b) => byVersion(a, b) > 0 ? b : a).manifest;
const pendingFiles = new WeakMap();

function sourceFor({ route, state }) {
  const parts = route.split('/');
  if (parts.length === 4 && parts[1] === 'new') {
    const capability = parts.slice(2).join('/');
    return adapterFor(capability) ? { capability } : null;
  }
  if (parts.length !== 3) return null;
  const project = state.catalog.projects.find(p => p.id === parts[1]);
  const manifest = project?.releases.find(r => r.manifest.version === parts[2])?.manifest;
  return manifest && adapterFor(manifest.capability) ? { capability:manifest.capability, project, manifest } : null;
}

function readSource(data) {
  const project = data?.releases ? validateProject(data) : null;
  const manifest = project ? latest(project) : validateManifest(data);
  if (!adapterFor(manifest.capability)) throw new Error('Open a Client adapters project or manifest. Use Open a project for other types of mods.');
  return { project, manifest, capability:manifest.capability, file:true };
}

function draftName(route) {
  const parts = route.split('/');
  return parts.length === 4 ? adapterFor(parts.slice(2).join('/'))?.title || 'New project' :
    parts[1] + ' · ' + parts[2];
}

function choose({ esc, icon, link, state }) {
  const projects = state.catalog.projects.filter(p => adapterFor(p.releases[0].manifest.capability));
  return `<div class="ca-head">
    <div><h1>Client adapters</h1><p>Choose one change for your Web Client. Combine projects in a profile.</p></div>
    ${link('guides/Client-adapters', 'Read the guide', 'btn soft')}
  </div>
  <div class="ca-load">
    <button type="button" data-open class="btn">${icon('box')} Open JSON</button>
    ${projects.length ? `<form class="ca-source">
      <label class="field">From the catalog<select name="project">${projects.sort((a,b) => a.title.localeCompare(b.title))
        .map(p => `<option value="${esc(p.id)}">${esc(p.title)} · ${esc(p.by)} · ${esc(p.id)}</option>`).join('')}</select></label>
      <label class="field">Version<select name="version"></select></label>
      <button class="btn" type="submit">Edit release ${icon('arrow')}</button>
    </form>` : '<small>Open a project or a standalone manifest to edit its settings.</small>'}
  </div>
  ${groups.map(([name, slots], index) => `<section aria-labelledby="ca-group-${index}" class="ca-group">
    <h2 id="ca-group-${index}">${name}</h2><div class="ca-grid">
      ${slots.map(slot => {
        const [id, adapter] = directory.find(([, entry]) => entry.slot === slot);
        const count = adapter.choices.length;
        return `<a href="#${esc(createRoute(id))}" class="ca-card">
          <span class="ca-glyph">${icon(details[slot][0])}</span>
          <strong>${esc(adapter.title)}</strong><span>${esc(adapter.description)}</span>
          <span class="ca-go">${count === 1 ? 'One preset' : count + ' presets'}${adapter.custom ? ' + custom' : ''} ${icon('arrow')}</span>
        </a>`;
      }).join('')}
    </div></section>`).join('')}`;
}

function editor({ icon, esc, state }) {
  const local = state.mode === 'local';
  return `<form class="ca-editor" novalidate autocomplete="off">
    <div class="ca-head">
      <div><h1 data-title></h1><p data-description></p></div>
      <div class="actions">
        <button type="button" class="btn soft" data-open>${icon('box')} Open JSON</button>
        <button class="smallbtn" type="button" data-undo hidden>Undo load</button>
        <button class="lnk" type="button" data-discard-draft hidden>Discard draft</button>
      </div>
    </div>
    <div class="ca-origin" data-origin hidden>
      <div class="actions">
        <strong data-source></strong>
        <div class="tabs" role="group" aria-label="Edit as" data-modes hidden>
          <button class="chip" type="button" data-mode="copy">Credited copy</button>
          <button class="chip" type="button" data-mode="update">Add a version</button>
        </div>
        <button class="smallbtn" type="button" data-original hidden>Review original for import</button>
      </div>
      <p data-source-note></p>
    </div>
    <div class="ca-recovery" data-recovery hidden>
      <p data-reason role="status"></p>
      <button class="smallbtn" type="button" data-recover hidden>Move edits to a credited copy</button>
    </div>
    <div class="ca-options">
      <div>
        <fieldset><legend>Setting</legend><div class="ca-presets" data-presets></div></fieldset>
        <fieldset class="ca-custom" data-custom hidden disabled>
          <legend>Custom values</legend>
          <div class="ca-controls" data-controls></div>
          <p class="ca-field-error" id="ca-field-error" role="status"></p>
        </fieldset>
      </div>
      <div class="ca-native">
        <strong data-support></strong><p data-condition></p>
        <a data-interface class="lnk">Interface requirements ${icon('arrow')}</a>
      </div>
    </div>
    <section class="box ca-info" aria-labelledby="ca-info">
      <h2 id="ca-info">Project details</h2>
      <label class="field">Project name<input name="title" required maxlength="128"></label>
      <div class="ca-pair">
        <label class="field">Project ID<input class="mono" name="id" autocapitalize="off" spellcheck="false" placeholder="Based on name" maxlength="46" required></label>
        <label class="field">Version<input name="version" class="mono" maxlength="20" spellcheck="false" required></label>
      </div>
      <button class="lnk small" type="button" data-slug hidden>Generate ID from name</button>
      <label class="field">Creator credit<input name="by" required maxlength="128" placeholder="Your name or alias"></label>
      <label class="field">License or terms<input name="license" required maxlength="256"></label>
      <label class="field">Description<textarea name="description" rows="3" required maxlength="4096"></textarea></label>
      <button class="lnk small" type="button" data-suggest hidden>Use the setting description</button>
      <label class="field">Release notes<textarea name="notes" rows="2" required maxlength="4096" placeholder="What changed?"></textarea></label>
      <small class="ca-credit" data-credit hidden></small>
    </section>
    <section class="box ca-output" aria-labelledby="ca-package">
      <div class="ca-cover">
        <img data-cover alt="">
        <div><small data-version></small><h2 id="ca-package"></h2><p data-by></p></div>
      </div>
      <label class="field">Cover illustration<select name="art">${covers.map(art =>
        `<option value="${esc(art)}">${art[0].toUpperCase()+art.slice(1)}</option>`).join('')}</select></label>
      <div class="ca-summary"><strong data-preset></strong><code data-target></code><small data-conflict></small></div>
      <details>
        <summary>Manifest <code data-id></code></summary>
        <pre data-json tabindex="0" aria-label="Release manifest"></pre>
        <p class="small">A manifest omits the project’s credit, terms and history.</p>
        <button class="smallbtn" type="button" data-manifest>${icon('download')} Export manifest</button>
      </details>
      <div><strong data-filename></strong><small data-history></small></div>
      <p data-status role="status" aria-atomic="true"></p>
      <button type="button" class="btn ${local ? '' : 'primary'}" data-export>${icon('download')} Export project JSON</button>
      ${local ? `<button type="submit" class="btn primary" data-save>Save to local catalog</button>
        <small data-review></small>` : '<small>Import this project on a compatible local gateway to review it in a profile.</small>'}
    </section>
  </form>`;
}

export function renderAdapterEditor(ctx) {
  const { icon, link, route } = ctx;
  const home = route === 'adapters';
  const drafts = editorDraftRoutes('adapters');
  const others = drafts.filter(key => key !== route);
  const missing = !home && !sourceFor(ctx) && !drafts.includes(route);
  return `<section class="ca">
    <nav class="crumb" aria-label="Breadcrumb">${link('tools','Creator tools','lnk')} ${icon('next')}
      ${home ? '<strong>Client adapters</strong>' : link('adapters','Client adapters','lnk') + icon('next') + '<strong>Project editor</strong>'}
    </nav>
    ${others.length ? `<nav class="ca-drafts" aria-label="Unsaved adapter drafts">
      <strong>Drafts in this tab</strong>${others.map(key => link(key, draftName(key), 'ca-link')).join('')}
    </nav>` : ''}
    <input type="file" accept=".json,application/json" hidden data-file aria-label="Open a project or manifest">
    <p data-error tabindex="-1" role="alert" class="ca-error"></p>
    ${missing ? `<div class="box"><h1>Adapter release unavailable</h1><p>Choose a current release or open the project file.</p>
      ${link('adapters','Browse client adapters','btn primary')}</div>` : home ? choose(ctx) : editor(ctx)}
  </section>`;
}

function credit({ project, manifest }) {
  return [`Based on ${project.title} (${manifest.id}@${manifest.version}) by ${project.by}.`, project.license, project.source]
    .filter(Boolean).join('\n');
}

function suggestId(title, taken) {
  if (!title) return '';
  const slug = title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const base = /^[a-z]/.test(slug) ? slug : 'mod-' + (slug || title.codePointAt(0).toString(16));
  for (let i = 1; i <= 10000; i++) {
    const suffix = i === 1 ? '' : '-' + i;
    const candidate = base.slice(0,46 - suffix.length).replace(/-$/,'') + suffix;
    try {
      if (!taken(candidate)) return assertId(candidate);
    } catch { /* A reserved word can take a suffix. */ }
  }
  return '';
}

function controls({ esc }, adapter, custom) {
  if (!adapter.custom) return '';
  return adapter.custom.controls.map(({ name, kind, label, hint, min, max, choices }) => {
    const raw = custom[name];
    const key = 'ca-control-' + name;
    const attrs = `id="${key}" data-param="${name}" aria-describedby="${key}-help ca-field-error" required`;
    const help = [kind === 'integer' ? `${min} to ${max}.` : kind === 'text' ? `${min} to ${max} characters.` : '', hint].filter(Boolean).join(' ');
    let control;
    if (kind === 'choice') {
      control = `<select ${attrs}>${choices.map(row => `<option value="${esc(row.value)}"${raw === row.value ? ' selected' : ''}>${esc(row.label)}</option>`).join('')}</select>`;
    } else if (kind === 'rgb') {
      const rgb = /^[0-9a-f]{6}$/i.test(raw) ? raw : adapter.custom.initial[name];
      control = `<div class="ca-rgb">
        <input type="color" data-rgb="${name}" value="#${esc(rgb)}" aria-label="${esc(label)} picker" aria-describedby="${key}-help ca-field-error">
        <span aria-hidden="true">#</span>
        <input class="mono" type="text" ${attrs} value="${esc(raw)}" maxlength="7" autocapitalize="characters" spellcheck="false">
      </div>`;
    } else {
      // Keep one extra character so an oversized paste fails visibly.
      const limit = kind === 'integer' ? Math.max(String(min).length, String(max).length) : max;
      control = `<input type="text" ${attrs} value="${esc(raw)}" maxlength="${limit + 1}" spellcheck="false" autocapitalize="off"
        ${kind === 'integer' && min >= 0 ? 'inputmode="numeric"' : ''}>`;
    }
    return `<div class="field"><label for="${key}">${esc(label)}</label>${control}
      <small id="${key}-help">${esc(help)}</small></div>`;
  }).join('');
}

function newDraft(source, projects) {
  const { capability, project, manifest } = source;
  const adapter = adapterFor(capability);
  const chosen = manifest && selection(manifest);
  const preset = chosen ? adapter.choices.indexOf(chosen.choice) : 0;
  const values = chosen?.custom ? adapter.custom.values(chosen.choice.value) : adapter.custom?.initial;
  const custom = Object.fromEntries(Object.entries(values ?? {}).map(([key,value]) => [key, String(value)]));
  const art = project?.art || details[adapter.slot][1];
  const loose = manifest && !project && !projects.has(manifest.id);
  const copy = {
    preset, custom, art, title:project ? [...project.title].slice(0,121).join('').trimEnd() + ' · Copy' : '',
    id:loose ? manifest.id : '', customId:!!loose, version:loose ? manifest.version : '1.0.0',
    description:'', license:'Private use only', by:'', notes:'First release.',
  };
  const next = project && nextVersion(latest(project).version);
  const update = next && project.releases.length < 256 ? {
    preset, custom:{ ...custom }, art, title:project.title, id:project.id, version:next, by:project.by,
    description:project.description, license:project.license, notes:'', customId:true,
    customDescription:project.description !== chosen.choice.label + ' · ' + adapter.description,
  } : null;
  return { source, mode:'copy', copy, update };
}

function build(draft, taken, settings) {
  const data = draft[draft.mode], updating = draft.mode === 'update';
  const { capability, project:original } = draft.source;
  let manifest;
  try {
    const id = data.id.trim(), version = data.version.trim();
    if (!id) throw new Error('Name your project or enter a project ID.');
    if (!updating && taken(id)) throw new Error('This project ID is in use. Choose a new ID for the copy.');
    const proposed = validateManifest({ id, version, capability, requires:{}, settings:structuredClone(settings) });
    if (updating && compareVersions(version, latest(original).version) <= 0)
      throw new Error('Choose a version higher than ' + latest(original).version + '.');
    manifest = proposed;
    if (!data.title.trim()) throw new Error('Give your project a name.');
    if (!data.by.trim()) throw new Error('Enter your creator credit.');
    if (!data.license.trim()) throw new Error('Include the license or terms.');
    if (!data.description.trim()) throw new Error('Describe the change players can expect.');
    let notes = data.notes.trim();
    if (!notes) throw new Error('Add release notes for this version.');
    if (!updating && original) notes += '\n\n' + credit(draft.source);
    if ([...notes].length > 4096) throw new Error('Shorten the release notes to leave room for credit and terms.');
    const base = updating ? original : { id, title:data.title.trim(), by:data.by.trim(), license:data.license.trim(), releases:[] };
    data.stamp ??= new Date().toISOString();
    const project = validateProject({ ...base, description:data.description.trim(), art:data.art,
      releases:[...base.releases, { manifest, publishedAt:data.stamp, notes }] });
    return { project, manifest };
  } catch (error) {
    return { manifest, message:error.message };
  }
}

// Use the same resolver as Library. Never silently replace a player's
// existing winner or the version required by a pinned collection.
function planReview(state, project, manifest) {
  const adapter = adapterFor(manifest.capability);
  if (!supported(state, adapter, manifest.settings)) return { reason:'Save this project now. Applying it requires a compatible local build.' };
  const active = state.profiles?.find(p => p.id === state.selected);
  if (!active) return { reason:'Select a profile in your library before reviewing this project.' };
  const profile = structuredClone(active);
  const pin = profile.items.find(p => p.project === project.id);
  if (pin) pin.version = manifest.version;
  else if (profile.items.length < 64) profile.items.push({ project:project.id, version:manifest.version });
  else return { reason:'Your profile already has 64 independent mods. Remove one before adding another.' };
  const catalog = { ...state.catalog, projects:state.catalog.projects.filter(p => p.id !== project.id).concat(project) };
  const result = resolveProfile(catalog, profile);
  if (result.issues.length) return { reason:result.issues[0] };
  const winner = profile.winners[adapter.target];
  const choose = result.conflicts.some(entry => entry.target === adapter.target);
  const shared = result.effects.find(effect => effect.target === adapter.target && effect.contributors.length > 1 &&
    effect.contributors.some(row => row.project === project.id));
  const note = choose ? `Choose which project controls ${adapter.title} during review.` :
    shared ? `${shared.contributors.length} releases share this setting. Review them together in ${profile.name}.` :
    winner && winner !== project.id ? `Your existing choice ${winner} stays selected unless you change it during review.` :
    `Review ${profile.name} before applying this change.`;
  return { profile, note };
}

function openEditor(ctx, source) {
  const route = createRoute(source.capability);
  pendingFiles.set(ctx.root, { route, source });
  ctx.go(route);
}

function bindChooser(ctx, root) {
  const form = root.querySelector('.ca-source');
  if (!form) return;
  const project = form.elements.namedItem('project');
  const version = form.elements.namedItem('version');
  project.onchange = () => {
    const entry = ctx.state.catalog.projects.find(p => p.id === project.value);
    const history = entry ? [...entry.releases].sort(byVersion) : [];
    version.replaceChildren(...history.map(({ manifest }) => new Option(manifest.version, manifest.version)));
    form.querySelector('button').disabled = !history.length;
  };
  project.onchange();
  form.onsubmit = event => {
    event.preventDefault();
    if (project.value && version.value) ctx.go(`adapters/${project.value}/${version.value}`);
  };
}

export function bindAdapterEditor(ctx) {
  const root = ctx.root.querySelector('.ca');
  const get = selector => root.querySelector(selector);
  const file = get('[data-file]'), open = get('[data-open]'), error = get('[data-error]');
  if (!open) return;
  let incoming = pendingFiles.get(ctx.root);
  pendingFiles.delete(ctx.root);
  function report(message) {
    error.textContent = message;
    error.focus();
  }
  if (ctx.creatorManifest && adapterFor(ctx.creatorManifest.capability)) {
    try {
      const source = readSource(ctx.creatorManifest);
      delete ctx.creatorManifest;
      if (ctx.route !== createRoute(source.capability)) return openEditor(ctx, source);
      incoming = { route:ctx.route, source };
    } catch (e) {
      report(e.message);
    }
  }
  open.onclick = () => file.click();
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen || root.inert) return;
    const route = location.hash;
    root.inert = true;
    try {
      if (chosen.size > 2 * 1024 * 1024) throw new Error('Choose a project or manifest up to 2 MiB.');
      const data = parseData(new TextDecoder('utf-8', { fatal:true }).decode(await chosen.arrayBuffer()));
      if (!root.isConnected || route !== location.hash) return;
      const source = readSource(data);
      if (ctx.route === createRoute(source.capability)) load(source);
      else return openEditor(ctx, source);
    } catch (e) {
      if (root.isConnected && route === location.hash)
        error.textContent = e instanceof TypeError ? 'Use a UTF-8 JSON file.' : e.message;
    } finally {
      root.inert = false;
      if (root.isConnected && route === location.hash) (error.textContent ? error : open).focus();
    }
  };
  if (ctx.route === 'adapters') return bindChooser(ctx, root);

  const form = get('.ca-editor');
  const field = key => form.elements.namedItem(key);
  const catalog = ctx.state.catalog;
  const projects = new Map(catalog.projects.map(p => [p.id, p]));
  const opening = sourceFor(ctx);
  const save = get('[data-save]'), undo = get('[data-undo]'), recover = get('[data-recover]');
  let draft, previous, redo = false;
  const session = editorSession(ctx.route, form, () => ({ draft, previous, redo }), () => {
    draft = previous = null;
    session.retain();
    if (!opening) return ctx.go('adapters');
    load(opening);
    get('[data-presets] :checked')?.focus();
  });
  const current = () => draft[draft.mode];
  const updating = () => draft.mode === 'update';
  const taken = id => projects.has(id) || ctx.state.localIds?.includes(id) || id === draft.source.project?.id;

  function load(source) {
    if (!session.canLoad()) return;
    const next = newDraft(source, projects);
    previous = draft;
    draft = next;
    redo = false;
    display();
  }

  // This editor remounts when the catalog changes. Compare imported history
  // at most once per source while typing, even for a full release archive.
  const historyChanged = new WeakMap();
  function unavailable() {
    const { project, file } = draft.source;
    if (!project) return false;
    const existing = projects.get(project.id);
    if (!existing) return !file;
    if (!historyChanged.has(project))
      historyChanged.set(project, existing !== project && stable(existing) !== stable(project));
    return historyChanged.get(project);
  }

  function display() {
    const { project, manifest, file:opened, capability } = draft.source;
    const adapter = adapterFor(capability);
    const data = current();
    error.textContent = '';
    get('[data-title]').textContent = adapter.title;
    get('[data-description]').textContent = adapter.description;
    get('[data-condition]').textContent = details[adapter.slot][2];
    get('[data-interface]').href = '#interfaces/' + capability;
    get('[data-id]').textContent = capability;
    get('[data-target]').textContent = adapter.target;
    get('[data-conflict]').textContent = 'Projects requesting different settings for this target need a choice in profile review.';
    get('[data-origin]').hidden = !manifest;
    get('[data-original]').hidden = !(opened && project && save);
    get('[data-modes]').hidden = !draft.update;
    get('[data-source]').textContent = manifest ?
      `${project?.title || manifest.id} · ${manifest.version}${opened ? ' · File' : ''}` : '';
    get('[data-source-note]').textContent = updating() ?
      `Keep the original identity, credit and terms. Only maintainers should add a version. Latest release · ${latest(project).version}` :
      project ? 'We include the original credit and terms in your release notes. Check permission before sharing.' +
        (!draft.update ? ' This project has reached its version or history limit.' : '') :
      manifest ? 'A standalone manifest carries no credit or terms. Check the original source before sharing.' : '';
    for (const button of form.querySelectorAll('[data-mode]')) {
      const active = button.dataset.mode === draft.mode;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('on', active);
    }
    const options = adapter.choices.map(({ label }, i) => ({ label, i }));
    if (adapter.custom) options.push({ label:'Custom', i:-1 });
    get('[data-presets]').innerHTML = options.map(({ label, i }) =>
      `<label class="choice"><input type="radio" name="preset" value="${i}"${data.preset === i ? ' checked' : ''}>
        <strong>${ctx.esc(label)}</strong></label>`).join('');
    get('[data-controls]').innerHTML = controls(ctx, adapter, data.custom);
    for (const key of ['title','by','id','version','license','description','notes','art']) field(key).value = data[key];
    for (const key of ['title','by','id','license']) field(key).readOnly = updating();
    const note = get('[data-credit]');
    note.hidden = !project || updating();
    note.textContent = note.hidden ? '' : credit(draft.source);
    undo.hidden = !previous;
    undo.textContent = redo ? 'Redo load' : 'Undo load';
    session.retain();
    refresh();
  }

  function recovery() {
    const source = draft.source.project;
    const stale = unavailable();
    const copyPending = draft.changedModes?.has('copy');
    const locked = save && source && projects.has(source.id) && !ctx.state.localIds?.includes(source.id);
    const exportOnly = updating() && (stale || locked);
    const reason = stale ? 'The original release changed or disappeared. Your edits are still available.' :
      locked && updating() ? 'A published catalog project cannot be replaced here.' : '';
    const remedy = !exportOnly ? '' : copyPending ?
      ' Export the credited copy first to keep those edits, then move this version to a new copy.' :
      ' Export this version or move your edits to a credited copy.';
    get('[data-recovery]').hidden = !reason;
    get('[data-reason]').textContent = reason + remedy;
    recover.hidden = !exportOnly || !!copyPending;
    return exportOnly;
  }

  function refresh() {
    const data = current();
    const adapter = adapterFor(draft.source.capability);
    const custom = data.preset === -1;
    get('[data-custom]').hidden = get('[data-custom]').disabled = !custom;
    let preset, issue = '';
    try { preset = custom ? customSetting(adapter, data.custom) : adapter.choices[data.preset]; }
    catch (e) { issue = e.message; }
    const fieldError = get('#ca-field-error');
    if (fieldError.textContent !== issue) fieldError.textContent = issue;
    get('[data-custom]').setAttribute('aria-invalid', String(!!issue));
    get('[data-support]').textContent = ctx.state.mode !== 'local' ? 'Export from this browser' :
      !preset ? 'Check the setting' : supported(ctx.state, adapter, preset.value) ? 'Build support detected' :
        custom ? 'Custom settings require a newer compatible build' : 'Compatible build required to apply';
    if (!data.customId) field('id').value = data.id = suggestId(data.title.trim(), taken);
    get('[data-slug]').hidden = updating() || !data.customId;
    const suggestion = preset ? preset.label + ' · ' + adapter.description : '';
    if (preset && !data.customDescription) field('description').value = data.description = suggestion;
    get('[data-suggest]').hidden = !preset || data.description === suggestion;
    const restricted = recovery();
    const { manifest, project, message } = preset ? build(draft, taken, preset.value) : { message:'Check the custom values above.' };
    const art = get('[data-cover]');
    if (art.getAttribute('src') !== ctx.art(data.art)) art.src = ctx.art(data.art);
    get('#ca-package').textContent = data.title.trim() || 'Untitled project';
    get('[data-by]').textContent = data.by.trim();
    get('[data-version]').textContent = data.version.trim() ? 'Version ' + data.version.trim() : 'New release';
    get('[data-preset]').textContent = preset?.label ?? 'Custom setting incomplete';
    get('[data-json]').textContent = manifest ? JSON.stringify(manifest, null, 2) : message;
    get('[data-manifest]').disabled = !manifest;
    get('[data-export]').disabled = !project;
    get('[data-filename]').textContent = project ? `${project.id}-${manifest.version}.project.json` : '';
    get('[data-history]').textContent = project ? (updating() ?
      `Includes ${project.releases.length} releases, credit and terms.` : 'Includes one release, credit and terms.') : '';
    const status = get('[data-status]');
    const next = message || 'Ready to export.';
    if (status.textContent !== next) status.textContent = next;
    if (save) {
      save.disabled = !project || restricted;
      const plan = !save.disabled && planReview(ctx.state, project, manifest);
      save.textContent = plan?.profile ? 'Save locally and review' : 'Save to local catalog';
      get('[data-review]').textContent = restricted ? 'Export only for this version.' :
        plan?.reason || plan?.note || 'Saving a project leaves your active profile unchanged.';
    }
    return { manifest, project };
  }

  for (const button of form.querySelectorAll('[data-mode]')) button.onclick = () => {
    if (!draft.update || button.dataset.mode === draft.mode) return;
    draft.mode = button.dataset.mode;
    display();
  };
  form.addEventListener('input', event => {
    const input = event.target;
    const data = current();
    const { param, rgb } = input.dataset;
    if (rgb) {
      data.custom[rgb] = input.value.slice(1).toUpperCase();
      get('#ca-control-' + rgb).value = data.custom[rgb];
    } else if (param) {
      data.custom[param] = input.value;
      const picker = get(`[data-rgb="${param}"]`);
      if (picker && /^[0-9a-f]{6}$/i.test(input.value)) picker.value = '#' + input.value;
    } else if (input.name) data[input.name] = input.name === 'preset' ? Number(input.value) : input.value;
    else return;
    if (input.name === 'id') data.customId = true;
    if (input.name === 'description') data.customDescription = true;
    delete data.stamp;
    error.textContent = '';
    refresh();
  });
  for (const [action, flag, key] of [['slug','customId','id'],['suggest','customDescription','description']]) {
    get('[data-' + action + ']').onclick = () => {
      current()[flag] = false;
      delete current().stamp;
      session.retain(true);
      refresh();
      field(key).focus();
    };
  }
  undo.onclick = () => {
    if (!previous) return;
    [previous, draft] = [draft, previous];
    redo = !redo;
    display();
  };
  recover.onclick = () => {
    if (recover.hidden || !updating() || draft.changedModes?.has('copy')) return;
    const clean = newDraft(draft.source, projects);
    const { art, preset, custom, version, description, notes } = draft.update;
    draft.copy = { ...clean.copy, art, preset, custom:{ ...custom }, version, description, notes, customDescription:true };
    draft.update = clean.update;
    draft.mode = 'copy';
    draft.changedModes?.delete('update');
    session.retain(true);
    display();
    field('by').focus();
  };
  get('[data-original]').onclick = () => {
    if (!save || !draft.source.file || !draft.source.project) return;
    reviewFile(ctx, new TextEncoder().encode(JSON.stringify(draft.source.project)));
  };
  get('[data-manifest]').onclick = () => {
    const { manifest } = refresh();
    if (manifest) ctx.save(`${manifest.id}-${manifest.version}.adapter.json`, manifest);
  };
  get('[data-export]').onclick = () => {
    const { manifest, project } = refresh();
    if (!project) return;
    ctx.save(`${project.id}-${manifest.version}.project.json`, project);
    session.exported();
    recovery();
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (!save || form.inert || root.inert || ctx.state.mode !== 'local') return;
    if (ctx.state.catalog !== catalog) {
      session.retain(true);
      ctx.render();
      ctx.notify('The catalog changed. Check the project and its version before saving.');
      ctx.root.querySelector('[data-presets] :checked')?.focus();
      return;
    }
    const { project, manifest } = refresh();
    if (!project || save.disabled) return;
    const currentEdit = session.captureEdit();
    const origin = location.hash;
    form.inert = true;
    save.textContent = 'Saving…';
    try {
      await ctx.mutate('importProject', { project });
      if (!form.isConnected || location.hash !== origin) return;
      form.inert = false;
      if (!currentEdit()) {
        refresh();
        ctx.notify('The earlier version was saved. Your current edits remain in this tab.');
        return;
      }
      session.exported();
      ctx.notify('Project saved in the local catalog.');
      const plan = planReview(ctx.state, project, manifest);
      if (plan.profile) ctx.review(plan.profile);
      if (location.hash === origin) ctx.go(`project/${project.id}/${manifest.version}`);
    } catch (e) {
      if (!form.isConnected || location.hash !== origin) return;
      form.inert = false;
      refresh();
      report(e.message);
    } finally {
      form.inert = false;
    }
  };

  if (session.saved) {
    ({ draft, previous, redo } = session.saved);
    display();
  } else load(opening);
  if (incoming?.route === ctx.route) load(incoming.source);
}
