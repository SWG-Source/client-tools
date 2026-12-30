import { assertId, compareVersions, stable, validateManifest, validateProject } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { editorSession, nextVersion } from './studio.mjs';

const capability = 'web.palette/1';
const scenes = { ground: 'Ground', space: 'Space' };
const names = {
  AccentDark: 'Dark accent', AccentLight: 'Light accent', BaseDark: 'Dark base',
  BaseLight: 'Light base', TextDark: 'Dark text', TextLight: 'Light text', Highlight: 'Highlight'
};
const slots = Object.keys(names);
const artwork = ['dusk', 'amber', 'ice', 'glacier', 'orbit', 'canopy', 'copper', 'dock'];
const defaults = {
  ground: {
    AccentDark: 'A44937', AccentLight: 'FFAE87', BaseDark: '271C24',
    BaseLight: '4E3439', Highlight: 'FFD587', TextDark: '331D23', TextLight: 'FFF3DC'
  },
  space: {
    AccentDark: '485B9B', AccentLight: '98D6FC', BaseDark: '101B34',
    BaseLight: '263D5A', Highlight: '9AF6D5', TextDark: '102039', TextLight: 'F0F6FF'
  }
};

function luminance(hex) {
  const [r, g, b] = hex.match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

// These are the four text/background pairings used in the type sample.
function weakest(colors) {
  const pairs = [
    ['TextLight', 'BaseDark'], ['TextLight', 'BaseLight'],
    ['TextDark', 'Highlight'], ['AccentLight', 'BaseDark']
  ];
  return pairs.map(([fg, bg]) => {
    const a = luminance(colors[fg]), b = luminance(colors[bg]);
    return {
      fg, bg, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05),
      direction: 1.05 / (b + .05) >= (b + .05) / .05 ? 'Lighten' : 'Darken'
    };
  }).reduce((weak, next) => weak.ratio <= next.ratio ? weak : next);
}

function palettes(project) {
  return project.releases.map(release => release.manifest)
    .filter(manifest => manifest.capability === capability)
    .sort((a, b) => compareVersions(b.version, a.version));
}

function initialSource(ctx) {
  const [, id, version] = ctx.route.split('/');
  if (!id) return {};
  const project = ctx.state.catalog.projects.find(p => p.id === id);
  if (!project) return null;
  const available = palettes(project);
  const manifest = version ? available.find(m => m.version === version) : available[0];
  return manifest ? { project, manifest } : null;
}

const short = (text, limit) => Array.from(text).slice(0, limit).join('');
const projectId = key => key.replace(/_+/g, '-').replace(/-$/, '');

function keyFor(label, taken) {
  const title = short(label.trim(), 48);
  if (!title) return '';
  let base = title.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!base) base = Array.from(title, c => c.codePointAt(0).toString(16)).join('_');
  if (!/^[a-z]/.test(base)) base = 'palette_' + base;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '_' + n;
    const key = base.slice(0, 32 - suffix.length).replace(/_+$/, '') + suffix;
    if (!taken(key, projectId(key))) return key;
  }
}

export function renderPalette(ctx) {
  const { icon, link, esc } = ctx;
  const local = ctx.state.mode === 'local';
  const header = `<nav aria-label="Breadcrumb" class="crumb">${link('tools', 'Tools', 'lnk')}
    ${icon('next')} <strong>Palette Studio</strong></nav>`;
  if (!initialSource(ctx)) {
    return `${header}<section class="box"><h1>Palette unavailable</h1>
      <p>This release is unavailable here. Start a new palette or open a palette file in the editor.</p>
      ${link('palette', 'Start a new palette', 'btn primary')}</section>`;
  }
  return `${header}
    <div class="lead">
      <div class="pair full">
        <div class="eyebrow">${icon('palette')} Developer resource</div>
        <a class="lnk row small" href="#guides" target="_blank" rel="noopener noreferrer">
          ${icon('book')} Guides in a new tab</a>
      </div>
      <h1>Palette Studio</h1>
      <p>Set seven colors for each scene and check the lettering here.
        ${local ? 'Download the files or add a project to your local catalog.'
          : 'Drafts stay in this tab. Download your work before closing it.'}</p>
    </div>
    <form class="opPalette" autocomplete="off" novalidate>
      <section class="paletteStart full column">
        <div class="pair full">
          <div class="row paletteSources">
            <label for="palette-base" data-source-label>Starting colors</label>
            <select class="selector" id="palette-base"><option value="">New palette</option></select>
            <button type="button" class="smallbtn soft" data-open>${icon('box')} Open file</button>
            <small data-source-hint hidden>Open a palette manifest to edit its colors or a project JSON file to make a copy.</small>
            <input type="file" aria-label="Open palette manifest or project" data-file accept=".json,application/json" hidden>
            <button type="button" class="smallbtn soft" data-back hidden>Undo load</button>
            <button type="button" class="lnk small" data-discard-draft hidden>Discard draft</button>
          </div>
          <div class="tabs" role="group" aria-label="Project destination" data-destination hidden>
            <button type="button" class="chip" data-mode="copy">New project</button>
            <button type="button" class="chip" data-mode="update">New version</button>
          </div>
        </div>
        <small class="wrap" data-origin hidden></small>
        <span class="warn small wrap" role="alert" data-file-error></span>
      </section>
      <section class="box paletteSample" aria-labelledby="palette-proof">
        <div class="pair full">
          <h2 id="palette-proof">Type sample</h2>
          <div class="tabs" role="group" aria-label="Scene to edit">
            ${Object.entries(scenes).map(([id, name]) => `<button type="button" class="chip" data-scene="${id}">
              ${icon(id === 'ground' ? 'globe' : 'spark')} ${name}</button>`).join('')}
          </div>
        </div>
        <div class="paletteProof full" data-proof>
          <div class="palettePrint">
            <span data-caption></span>
            <bdi class="wrap" data-title></bdi>
          </div>
          <div class="paletteLine"><span data-line></span><strong>Aa 123</strong></div>
        </div>
        <div class="pair full">
          <h3>Lowest contrast</h3>
          <small>Aim for 4.5∶1 or higher</small>
        </div>
        <div class="paletteReadings">
          ${Object.entries(scenes).map(([id, name]) => `<button class="paletteReading" type="button" data-reading="${id}">
            <span class="palettePair" aria-hidden="true">Aa</span>
            <span class="column">
              <span class="row"><strong>${name}</strong><span class="mono" data-score></span></span>
              <small data-pair></small><small class="warm" data-advice hidden></small>
            </span>
            ${icon('next')}
          </button>`).join('')}
        </div>
      </section>
      <section class="box paletteInks" aria-labelledby="palette-inks">
        <div class="pair full">
          <h2 id="palette-inks"></h2>
          <button type="button" class="smallbtn soft" data-revert>${icon('refresh')} <span>Revert</span></button>
        </div>
        <div class="paletteSwatches full">
          ${slots.map(id => `<div class="paletteInk">
            <label><input type="color" data-swatch="${id}"><span>${names[id]}</span></label>
            <input type="text" class="mono" data-hex="${id}" aria-label="${names[id]} hex color"
              spellcheck="false" autocapitalize="characters" aria-describedby="palette-status">
          </div>`).join('')}
        </div>
      </section>
      <section class="box paletteDraft" aria-labelledby="palette-release">
        <div class="pair full"><h2 id="palette-release">New project</h2>
          <code class="wrap" data-file-name></code>
        </div>
        <div class="paletteMeta full">
          <label class="field">Palette name
            <input type="text" name="label" required placeholder="Name both scenes" aria-describedby="palette-status">
          </label>
          <label class="field">Creator credit
            <input type="text" name="by" required placeholder="Your name or alias" aria-describedby="palette-status">
          </label>
          <label class="field">Version
            <input type="text" name="version" class="mono" required spellcheck="false" aria-describedby="palette-status">
          </label>
        </div>
        <label class="field">Release notes
          <textarea name="notes" rows="2" required placeholder="What changed in this version?" aria-describedby="palette-status"></textarea>
        </label>
        <details data-advanced>
          <summary>Palette key and project ID</summary>
          <div class="paletteMeta tight">
            <label class="field">Palette key
              <input type="text" name="key" class="mono" required autocapitalize="off" spellcheck="false"
                aria-describedby="palette-status">
            </label>
            <label class="field">Project ID
              <input type="text" name="id" class="mono" required autocapitalize="off" spellcheck="false"
                aria-describedby="palette-status">
            </label>
            <button type="button" class="smallbtn soft" data-auto>Use name</button>
          </div>
          <small class="tight">Both scenes use one key. A new version keeps the same key and project ID.</small>
        </details>
        <details data-details>
          <summary class="wrap">Cover, description and terms <span class="muted" data-terms></span></summary>
          <div class="paletteDetails tight">
            <div class="column">
              <img class="full" alt="" data-cover>
              <label class="field">Cover
                <select name="art">${artwork.map(key => `<option value="${esc(key)}">${esc(key[0].toUpperCase() + key.slice(1))}</option>`).join('')}</select>
              </label>
            </div>
            <div class="stack">
              <label class="field">Description
                <textarea name="description" rows="2" aria-describedby="palette-status" required></textarea>
              </label>
              <label class="field">License or terms
                <input type="text" name="license" aria-describedby="palette-status" required>
              </label>
            </div>
          </div>
        </details>
        <div class="full paletteStatus" role="status">
          <span id="palette-status" class="wrap"></span>
          <button type="button" class="smallbtn soft" data-fix hidden></button>
        </div>
        <div class="pair full">
          <div class="column">
            <p data-summary class="wrap"></p>
            <small>Project files include credit, terms and release history. A manifest holds only this palette version.</small>
          </div>
          <div class="actions">
            <button type="button" class="btn soft" data-export="manifest">${icon('download')} Download manifest</button>
            <button type="button" class="btn${local ? '' : ' primary'}" data-export="project">${icon('download')} Download project</button>
            ${local ? '<button type="submit" class="btn primary" data-add></button>' : ''}
          </div>
        </div>
      </section>
    </form>`;
}

export function bindPalette(ctx) {
  const form = ctx.root.querySelector('.opPalette');
  if (!form) return;
  const local = ctx.state.mode === 'local';
  const find = selector => form.querySelector(selector);
  const all = selector => [...form.querySelectorAll(selector)];
  const inputs = Object.fromEntries(all('[name]').map(input => [input.name, input]));
  const proof = find('[data-proof]'), revert = find('[data-revert]');
  const tabs = all('[data-scene]'), readings = all('[data-reading]');
  const swatch = id => find(`[data-swatch="${id}"]`);
  const hex = id => find(`[data-hex="${id}"]`);
  const sourceSelect = find('#palette-base'), open = find('[data-open]'), file = find('[data-file]');
  const back = find('[data-back]'), fileError = find('[data-file-error]');
  const status = find('#palette-status'), fix = find('[data-fix]'), add = find('[data-add]');
  const exportManifest = find('[data-export="manifest"]'), exportProject = find('[data-export="project"]');
  const projects = new Map(ctx.state.catalog.projects.map(project => [project.id, project]));
  const keys = new Set(), sources = new Map();
  const ref = m => m.id + '@' + m.version;
  for (const project of projects.values()) {
    for (const manifest of palettes(project)) {
      sources.set(ref(manifest), { project, manifest });
      keys.add(manifest.key);
      sourceSelect.add(new Option(`${project.title} · ${manifest.version} · ${project.by}`, ref(manifest)));
    }
  }

  let draft, previous, fixTarget, busy = false, redo = false;
  let scene = 'ground';
  const session = editorSession(ctx.route, form, () => ({ draft, previous, redo, scene }), () => {
    draft = previous = null;
    scene = 'ground';
    load(initialSource(ctx));
  });
  const fields = () => draft[draft.mode];
  const updating = () => draft.mode === 'update';

  function taken(key, id) {
    try { assertId(id); } catch { return true; }
    return keys.has(key) || projects.has(id) ||
      (draft.source.project && (draft.source.project.id === id || draft.source.manifest.key === key));
  }

  function generateIds() {
    const data = fields();
    if (!data.customKey) data.key = keyFor(data.label, taken);
    if (!data.customId) data.id = projectId(data.key);
    inputs.key.value = data.key;
    inputs.id.value = data.id;
  }

  function load(source) {
    if (!session.canLoad()) { display(); return; }
    const { project, manifest } = source;
    const initial = manifest || defaults;
    previous = draft;
    redo = false;
    draft = {
      mode: 'copy', source, initial, undo: {}, incomplete: { ground: {}, space: {} },
      colors: { ground: { ...initial.ground }, space: { ...initial.space } },
      copy: {
        label: manifest ? short(manifest.label, 41).trimEnd() + ' · Copy' : '',
        version: '1.0.0', by: '', notes: 'First release.', art: project?.art || 'dusk',
        description: 'Interface colors for ground and space.', license: 'Private use only'
      }
    };
    if (manifest && !project && !taken(manifest.key, manifest.id)) {
      // A standalone manifest has no project history or creator credit.
      Object.assign(draft.copy, {
        label: manifest.label, id: manifest.id, key: manifest.key, version: manifest.version,
        customKey: true, customId: true
      });
    }
    generateIds();
    if (local && project && !source.file && ctx.state.localIds.includes(project.id)) {
      draft.latest = palettes(project)[0].version;
      const version = nextVersion(draft.latest);
      if (project.releases.length >= 256) draft.limit = 'This palette has reached 256 releases. Create a copy with a new ID to continue.';
      else if (!version) draft.limit = 'The highest version has been reached. Create a copy with a new ID to continue.';
      else draft.update = {
        label: manifest.label, key: manifest.key, id: project.id, version, notes: '',
        by: project.by, description: project.description, art: project.art, license: project.license
      };
    }
    display();
  }

  function display() {
    const { source, update } = draft;
    const { project, manifest } = source;
    const data = fields();
    sourceSelect.querySelector('[value="file"]')?.remove();
    if (source.file) sourceSelect.add(new Option(`${manifest.label} · ${manifest.version} · File`, 'file'));
    sourceSelect.value = source.file ? 'file' : manifest ? ref(manifest) : '';
    sourceSelect.hidden = find('[data-source-label]').hidden = sourceSelect.options.length === 1;
    find('[data-source-hint]').hidden = !sourceSelect.hidden;
    fileError.textContent = '';
    back.hidden = !previous;
    back.textContent = redo ? 'Redo load' : 'Undo load';
    find('[data-destination]').hidden = !update;
    for (const button of all('[data-mode]')) select(button, button.dataset.mode === draft.mode);
    const origin = find('[data-origin]');
    origin.hidden = !manifest;
    origin.textContent = !manifest ? '' : updating()
      ? `Only add a version if you maintain ${project.title}. Existing releases stay unchanged. Profiles keep their pinned versions.`
      : project ? `Release notes will credit ${project.title} ${manifest.version} by ${project.by}. ${project.license}`
      : 'This manifest has no creator credit or license. Check the original terms before sharing.';
    if (draft.limit) origin.textContent = draft.limit + ' ' + origin.textContent;
    find('#palette-release').textContent = updating() ? 'New version of ' + project.title : 'New project';
    for (const [key, input] of Object.entries(inputs)) input.value = data[key];
    for (const key of ['id', 'key', 'by', 'art', 'description', 'license']) inputs[key].disabled = updating();
    find('[data-auto]').hidden = updating();
    find('[data-cover]').src = ctx.art(data.art);
    if (add) add.textContent = updating() ? 'Add version locally' : 'Add local project';
    find('[data-summary]').textContent = !local
      ? 'To use this palette, download the project. In your local Web Client, go to Mods → Library → Open a setup and choose the project JSON file.'
      : updating() ? `Adds a release after ${draft.latest} and keeps the original credit and terms.`
        : 'Adding a project saves it in your local catalog. Your profiles stay unchanged.';
    displayScene(scene);
  }

  function select(button, active) {
    button.setAttribute('aria-pressed', active);
    button.classList.toggle('on', active);
  }

  function updateReadings() {
    for (const button of readings) {
      const id = button.dataset.reading;
      const { fg, bg, ratio, direction } = weakest(draft.colors[id]);
      const low = ratio < 4.5, score = (Math.floor(ratio * 100) / 100).toFixed(2);
      const subtitle = names[fg] + ' on ' + names[bg].toLowerCase();
      const advice = direction + (fg === 'AccentLight' ? ' the accent' : ' the text');
      const pair = button.querySelector('.palettePair');
      pair.style.backgroundColor = '#' + draft.colors[id][bg];
      pair.style.color = '#' + draft.colors[id][fg];
      button.classList.toggle('isLow', low);
      button.setAttribute('aria-label', scenes[id] + ' · ' + subtitle + ' · ' + score + ' to 1. ' +
        (low ? advice + '. ' : '') + 'Edit ' + names[fg].toLowerCase());
      button.querySelector('[data-score]').textContent = score + '∶1';
      button.querySelector('[data-pair]').textContent = subtitle;
      const note = button.querySelector('[data-advice]');
      note.hidden = !low;
      note.textContent = low ? advice : '';
    }
  }

  function refresh() {
    const bad = draft.incomplete[scene];
    revert.disabled = !draft.undo[scene] && !Object.keys(bad).length &&
      slots.every(id => draft.colors[scene][id] === draft.initial[scene][id]);
    revert.querySelector('span').textContent = draft.undo[scene] ? 'Undo revert' : 'Revert';
    for (const id of slots) {
      proof.style.setProperty('--' + id, '#' + draft.colors[scene][id]);
      hex(id).setAttribute('aria-invalid', id in bad);
    }
    updateReadings();
    review();
  }

  function displayScene(id) {
    scene = id;
    session.retain();
    tabs.forEach(button => select(button, button.dataset.scene === scene));
    find('#palette-inks').textContent = scenes[scene] + ' colors';
    find('[data-caption]').textContent = scenes[scene] + '  /  ' + (scene === 'ground' ? '01' : '02');
    find('[data-line]').textContent = scene === 'ground'
      ? 'The sun slips below the ridge.' : 'A ribbon of stars crosses the sky.';
    for (const slot of slots) {
      swatch(slot).value = '#' + draft.colors[scene][slot];
      hex(slot).value = draft.incomplete[scene][slot] ?? '#' + draft.colors[scene][slot];
    }
    refresh();
  }

  function createManifest() {
    const { id, key, version, label } = fields();
    const manifest = validateManifest({
      id, key, version, label: label.trim(), capability, requires: {},
      ground: { ...draft.colors.ground }, space: { ...draft.colors.space }
    });
    if (updating()) {
      if (compareVersions(version, draft.latest) <= 0) throw new Error('Choose a version higher than ' + draft.latest + '.');
    } else if (taken(key, id)) {
      throw new Error('This palette key or project ID is already in use. Choose another or use the name to generate both.');
    }
    return manifest;
  }

  function createProject(manifest, complete) {
    const data = fields(), original = draft.source.project;
    const project = updating() ? original : {
      id: manifest.id, title: manifest.label, by: data.by.trim(), art: data.art,
      description: data.description.trim(), license: data.license.trim(), releases: []
    };
    let notes = data.notes.trim();
    if (!notes) throw new Error('Describe this release in the release notes.');
    if (!updating() && original) {
      notes += `\n\nBased on ${original.title} (${original.id} ${draft.source.manifest.version}) by ${original.by}.\n${original.license}`;
      if (original.source) notes += '\n' + original.source;
    }
    // Stamp the release once at export or save, then reuse it until the draft changes.
    const publishedAt = data.publishedAt || new Date().toISOString();
    const release = { manifest, notes, publishedAt };
    // Older releases already passed catalog validation. Avoid serializing the
    // entire history on every color-picker movement.
    const releases = complete ? [...project.releases, release] : [release];
    const result = validateProject({ ...project, releases });
    if (complete) data.publishedAt = publishedAt;
    return result;
  }

  function review(complete = false) {
    const data = fields();
    const title = data.label.trim();
    find('[data-title]').textContent = short(title, 48) || 'Untitled';
    find('[data-terms]').textContent = data.license.trim() ? ' · ' + short(data.license.trim(), 64) : '';
    find('[data-auto]').disabled = !data.customKey && !data.customId;
    const invalid = [scene, ...Object.keys(scenes)].find(id => Object.keys(draft.incomplete[id]).length);
    let message = '', manifest, project, target;
    if (invalid) {
      const slot = Object.keys(draft.incomplete[invalid])[0];
      message = `Enter six hex digits for ${scenes[invalid]} · ${names[slot]}.`;
      target = () => { displayScene(invalid); hex(slot).focus(); };
    } else if (!title) {
      message = 'Name your palette to download a manifest. Add a credit for a complete project.';
    } else {
      try {
        manifest = createManifest();
        if (!data.by.trim()) message = 'Add your name or alias to complete the project.';
        else project = createProject(manifest, complete);
      } catch (error) {
        message = error.message;
        if (!updating() && /palette key|\bID\b/.test(message)) {
          target = () => {
            find('[data-advanced]').open = true;
            (data.customId ? inputs.id : inputs.key).focus();
          };
        } else if (!updating() && /^(Description|License)/.test(message)) {
          target = () => {
            find('[data-details]').open = true;
            (message.startsWith('License') ? inputs.license : inputs.description).focus();
          };
        }
      }
    }
    find('[data-file-name]').textContent = manifest ? `${manifest.id} · ${manifest.version} · ${capability}` : capability;
    status.classList.toggle('warn', !!message && (!!invalid || !!(title && (!manifest || data.by.trim()))));
    if (status.textContent !== message) status.textContent = message;
    fix.hidden = !target;
    fix.textContent = invalid ? 'Edit color' : manifest ? 'Project details' : 'Edit key';
    fixTarget = target;
    exportManifest.disabled = busy || !manifest;
    exportProject.disabled = busy || !project;
    if (add) add.disabled = exportProject.disabled;
    return { manifest, project };
  }

  function invalidateRelease() {
    delete draft.copy.publishedAt;
    if (draft.update) delete draft.update.publishedAt;
  }

  fix.addEventListener('click', () => fixTarget?.());
  tabs.forEach(button => button.addEventListener('click', () => displayScene(button.dataset.scene)));
  readings.forEach(button => button.addEventListener('click', () => {
    displayScene(button.dataset.reading);
    const input = swatch(weakest(draft.colors[scene]).fg);
    input.focus({ preventScroll: true });
    input.closest('label').scrollIntoView({ block: 'nearest' });
  }));

  for (const id of slots) {
    const picker = swatch(id), text = hex(id);
    function edit(raw) {
      delete draft.undo[scene];
      const rgb = raw.trim().replace(/^#/, '');
      if (/^[A-Fa-f0-9]{6}$/.test(rgb)) {
        draft.colors[scene][id] = rgb.toUpperCase();
        delete draft.incomplete[scene][id];
        if (picker.value.toUpperCase() !== '#' + draft.colors[scene][id]) picker.value = '#' + rgb;
      } else draft.incomplete[scene][id] = raw;
      invalidateRelease();
      refresh();
    }
    picker.addEventListener('input', () => {
      text.value = picker.value.toUpperCase();
      edit(text.value);
    });
    text.addEventListener('input', () => edit(text.value));
    function normalize() {
      if (!(id in draft.incomplete[scene])) text.value = '#' + draft.colors[scene][id];
    }
    text.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        normalize();
        text.select();
      }
    });
    text.addEventListener('blur', normalize);
  }

  revert.addEventListener('click', () => {
    const { colors, incomplete, undo } = draft;
    if (undo[scene]) {
      colors[scene] = undo[scene].colors;
      incomplete[scene] = undo[scene].incomplete;
      delete undo[scene];
    } else {
      undo[scene] = { colors: colors[scene], incomplete: incomplete[scene] };
      colors[scene] = { ...draft.initial[scene] };
      incomplete[scene] = {};
    }
    invalidateRelease();
    session.retain(true);
    displayScene(scene);
  });

  for (const [key, input] of Object.entries(inputs)) {
    input.addEventListener('input', () => {
      const data = fields();
      data[key] = input.value;
      delete data.publishedAt;
      if (key === 'art') find('[data-cover]').src = ctx.art(data.art);
      if (!updating()) {
        if (key === 'key') data.customKey = true;
        if (key === 'id') data.customId = true;
        if (key === 'key' || key === 'label') generateIds();
      }
      review();
    });
  }
  find('[data-auto]').addEventListener('click', () => {
    if (updating()) return;
    draft.copy.customId = draft.copy.customKey = false;
    delete draft.copy.publishedAt;
    generateIds();
    session.retain(true);
    review();
    inputs.key.focus();
  });

  for (const button of all('[data-mode]')) {
    button.addEventListener('click', () => {
      if (!draft.update) return;
      draft.mode = button.dataset.mode;
      display();
    });
  }
  sourceSelect.addEventListener('change', () => load(sources.get(sourceSelect.value) || {}));
  back.addEventListener('click', () => {
    if (!previous) return;
    redo = !redo;
    [draft, previous] = [previous, draft];
    display();
  });

  open.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen || busy) return;
    open.disabled = busy = true;
    review();
    try {
      if (chosen.size > 2 * 1024 * 1024) throw new Error('Choose a JSON file up to 2 MiB.');
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const data = parseData(decoder.decode(await chosen.arrayBuffer()));
      if (!form.isConnected) return;
      const project = data?.releases ? validateProject(data) : null;
      const manifest = project ? palettes(project)[0] : validateManifest(data);
      if (manifest?.capability !== capability) throw new Error('Choose a palette manifest or palette project.');
      const known = sources.get(ref(manifest));
      const matching = known && stable(known.manifest) === stable(manifest) &&
        (!project || stable(known.project) === stable(project));
      load(matching ? known : { manifest, project, file: true });
      inputs.label.focus();
    } catch (error) {
      fileError.textContent = error instanceof TypeError
        ? 'Choose a UTF-8 JSON palette manifest or project file.' : error.message;
    } finally {
      open.disabled = busy = false;
      review();
    }
  });

  for (const button of [exportManifest, exportProject]) {
    button.addEventListener('click', () => {
      const { manifest, project } = review(button === exportProject);
      if (button.disabled) return;
      const prefix = manifest.id + '-' + manifest.version;
      try {
        if (button === exportManifest) ctx.save(prefix + '.palette.json', manifest);
        else {
          ctx.save(prefix + '.project.json', project);
          session.exported();
        }
      } catch (error) {
        status.classList.add('warn');
        status.textContent = 'Could not start the download. ' + error.message;
      }
    });
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!add || ctx.state.mode !== 'local' || busy) return;
    const { project } = review(true);
    if (!project) return;
    busy = true;
    form.inert = true;
    add.textContent = 'Saving…';
    try {
      await ctx.mutate('importProject', { project });
      session.exported();
      if (form.isConnected) ctx.go('project/' + project.id);
    } catch (error) {
      busy = false;
      form.inert = false;
      display();
      status.classList.add('warn');
      status.textContent = error.message;
      add.focus();
    }
  });

  if (session.saved) {
    ({ draft, previous, redo, scene } = session.saved);
    display();
  }
  if (ctx.creatorManifest?.capability === capability) {
    const manifest = validateManifest(ctx.creatorManifest);
    delete ctx.creatorManifest;
    load({ manifest, file: true });
  } else if (!draft) load(initialSource(ctx));
}
