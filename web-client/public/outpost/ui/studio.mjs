import { inspectRepository, reviewTarget, savedReference } from '../github.mjs';
import { parseData } from '../parse.mjs';

// Project editors use the same three numeric version fields as the catalog.
export function nextVersion(version) {
  const parts = version.split('.').map(Number);
  for (let i = 2; i >= 0; i--) {
    if (++parts[i] <= 999999) return parts.join('.');
    parts[i] = 0;
  }
  return null;
}

// Route changes replace the editor DOM. Retain just the draft and its undo
// record in this tab, never the form, file input or an entire catalog.
const drafts = new Map();

// A removed or deferred release no longer has a catalog link. Keep the
// original editor URL reachable without exposing the draft to other views.
export function editorDraftRoutes(editor) {
  return [...drafts.keys()].filter(route => route === editor || route.startsWith(editor + '/'));
}

function warnOnExit(event) {
  if (!drafts.size) return;
  event.preventDefault();
  event.returnValue = true;
}

export function editorSession(route, form, read, restart) {
  const discard = form.querySelector('[data-discard-draft]');
  const dirty = draft => draft?.changedModes?.size > 0;
  let revision = 0;
  function retain(changed = false) {
    if (!form.isConnected) return;
    const state = read();
    // The copy and new-version forms have separate credits and release notes.
    // Exporting one must not silently discard edits made in the other.
    if (changed) {
      revision++;
      (state.draft.changedModes ??= new Set()).add(state.draft.mode);
    }
    const pending = dirty(state.draft) || dirty(state.previous);
    discard.hidden = !pending;
    if (pending) drafts.set(route, state);
    else drafts.delete(route);
    if (drafts.size) window.addEventListener('beforeunload', warnOnExit);
    else window.removeEventListener('beforeunload', warnOnExit);
  }
  form.addEventListener('input', event => {
    if (!event.target.matches('input[type="file"], #hud-project, #palette-base')) retain(true);
  });
  discard.addEventListener('click', () => {
    if (window.confirm('Discard this draft and its undo history? Download your project first to keep it.')) restart();
  });
  return {
    saved: drafts.get(route),
    retain,
    // A save belongs to this form and this specific edit of this mode.
    captureEdit() {
      const { draft } = read();
      const mode = draft.mode, submitted = revision;
      return () => form.isConnected && read().draft === draft && draft.mode === mode && revision === submitted;
    },
    canLoad() {
      return !dirty(read().previous) || window.confirm('Opening another source will discard the unsaved draft in Undo. Continue?');
    },
    exported() {
      // The same draft can already be in use by a newly mounted editor.
      if (!form.isConnected) return;
      const state = read();
      state.draft.changedModes?.delete(state.draft.mode);
      retain();
    }
  };
}

const files = [
  ['texture', 'image', 'Textures', 'DDS · PNG', 'Crop a replacement, inspect alpha and rebuild compressed mipmaps.'],
  ['tre', 'box', 'TRE archives', 'TRE', 'Search an archive, compare two indexes or build a new archive from your files.'],
  ['iff', 'layers', 'IFF editor', 'FORM · CHUNK', 'Trace a chunk through its parents, change data and compare the result.'],
  ['table', 'grid', 'Data tables', 'TAB · DTII', 'Edit typed rows and convert between source and compiled tables.'],
  ['stf', 'book', 'Strings', 'STF', 'Edit strings by key, compare translations and keep stable identifiers.'],
];

const projects = [
  ['tools/painting', 'Painting Studio', 'glacier', 'Frame your art for a wall on Tatooine.', 'web.painting/1'],
  ['hud', 'HUD builder', 'orbit', 'Combine readouts for ground combat and travel.', 'web.hud/1'],
  ['compose', 'Collection editor', 'canopy', 'Bundle releases and let players choose the extras.', 'Collections'],
];

function shipWorkshop({ state, esc, icon, link }) {
  const model = state.localShip;
  if (!model?.posters?.hull) return '';
  const entry = state.catalog.features.find(item=>item.id === model.id && item.delivery?.kit === model.kit);
  if (!entry) return '';
  const url = 'feature/' + entry.id;
  return `<section class="os-workshop">
    <img src="preview-media/${encodeURIComponent(model.posters.hull)}" alt="">
    <div>
      <span class="os-type">${icon('box')} ${esc(entry.title)} · PNG &amp; DDS</span>
      <h2>Try a ship repaint</h2>
      <p>Pick a surface to find its texture. Download a UV guide for your paint editor, then try your artwork on the model.</p>
      <div class="actions">${link(url+'?pick=1','Pick a surface','btn primary')}
        ${link(url+'?map=hull','Open hull map','btn soft')}
        ${link('guides/Galaxy-files/try-a-repaint','Repaint guide','lnk')}</div>
    </div>
  </section>`;
}

function home(ctx) {
  const { icon, art, link } = ctx;
  return `<section class="os-hub">
    <div class="os-head">
      <div><h1>Creator tools</h1><p>Choose a project or go straight to a file editor. Your files stay in this tab until you save or export them.</p></div>
      <div class="actions">${link('open','Open a project')}${link('guides','Guides','btn primary')}</div>
    </div>
    <div class="os-trio">
      ${projects.map(([path, name, picture, purpose, type]) =>
        `<a class="os-feature" href="#${path}">
          <img alt="" src="${art(picture)}"><div><span class="os-type">${type}</span>
          <h2>${name} ${icon('arrow')}</h2><p>${purpose}</p></div></a>`).join('')}
    </div>
    <div class="os-files os-engine">
      <a class="os-tool" href="#adapters">
        <span class="os-symbol">${icon('settings')}</span>
        <div><h3>Client settings</h3><p>Change a readout, a sound or the look of an object. Save a personal mod.</p></div>${icon('next')}
      </a>
      <a class="os-tool" href="#definitions">
        <span class="os-symbol">${icon('ship')}</span>
        <div><h3>Galaxy projects</h3><p>Define items, places and encounters. Export the project for a galaxy operator.</p></div>${icon('next')}
      </a>
      <a class="os-tool" href="#release">
        <span class="os-symbol">${icon('layers')}</span>
        <div><h3>Release editor</h3><p>Combine projects, check for conflicts and prepare server settings on this computer.</p></div>${icon('next')}
      </a>
      <a class="os-tool" href="#extensions">
        <span class="os-symbol">${icon('settings')}</span>
        <div><h3>Galaxy extensions</h3><p>Choose how a mod behaves, check its requirements and add it to a private release plan.</p></div>${icon('next')}
      </a>
      <a class="os-tool" href="#decorations">
        <span class="os-symbol">${icon('layers')}</span>
        <div><h3>Decoration packs</h3><p>Choose a painting, sculpture or diorama. Give each item a name and description, then save the set.</p></div>${icon('next')}
      </a>
    </div>
    <a class="os-tool ifg-entry" href="#interfaces">
      <span class="os-symbol">${icon('layers')}</span>
      <div><h3>Explore mod interfaces</h3>
        <p>Find a mod idea, compare 64 interfaces and read the decisions behind 86 examples.</p>
      </div>${icon('next')}
    </a>
    ${shipWorkshop(ctx)}
    <section class="os-tools" aria-labelledby="os-tools">
      <div class="os-head">
        <div><h2 id="os-tools">File editors</h2><p>Export new files and keep your originals. These tools never write into the game folder.</p></div>
      </div>
      <div class="os-files">
        ${files.map(([path, symbol, title, types, text]) =>
          `<a href="#tools/${path}" class="os-tool">
            <span class="os-symbol">${icon(symbol)}</span><div><h3>${title} <span class="os-type">${types}</span></h3>
            <p>${text}</p></div>${icon('next')}</a>`).join('')}
        <a class="os-tool" href="#palette">
          <span class="os-symbol">${icon('palette')}</span><div><h3>Interface colors <span class="os-type">JSON</span></h3>
          <p>Set matching colors for the ground and space interfaces.</p></div>${icon('next')}</a>
        <a class="os-tool" href="#accent">
          <span class="os-symbol">${icon('palette')}</span><div><h3>Palette accent <span class="os-type">JSON</span></h3>
          <p>Change only the highlight color on the ground or in space.</p></div>${icon('next')}</a>
        <a class="os-tool" href="#typography">
          <span class="os-symbol">${icon('settings')}</span><div><h3>HUD typography <span class="os-type">Pilot</span></h3>
          <p>Choose a larger text size for your own ground health and action readouts.</p></div>${icon('next')}</a>
      </div>
    </section>
    <section class="os-shelf">
      <div class="box stack">
        <div class="eyebrow">${icon('git')} Community projects</div>
        <h2>Found a mod on GitHub?</h2>
        <p>Paste a link or a release post. See the exact commit, published files and clues that a server operator needs to help.</p>
        <div class="actions">${link('import','Check a repository')}${link('galaxies','Galaxy projects','lnk')}</div>
        <a class="lnk" href="https://github.com/SWG-Source/mods/blob/outpost-registry/docs/Submissions.md"
          target="_blank" rel="noopener noreferrer">Submit a project or collection ${icon('arrow')}</a>
      </div>
      <div class="box stack">
        <div class="eyebrow">${icon('book')} Developer resources</div>
        <h2>Build with the mod interfaces</h2>
        <p>Read the supported fields, validate a release or publish a signed catalog.</p>
        <div class="actions">${link('guides/Interfaces','Interfaces','lnk')}${link('guides/Toolbox','Command line','lnk')}${link('guides/Hosting','Hosting','lnk')}</div>
        <details><summary>Schemas and project files</summary>
          <div class="os-downloads">${['common','manifest','delivery','client','hud','typography','painting','palette','accent','adapters','project','profile','collection','collection-file','setup','catalog','definitions','content','pack','pack-items']
            .map(name => `<a href="schemas/${name}.schema.json" download>${name}</a>`).join('')}</div>
          <p>Mod types and interfaces · <a href="resources/interfaces.json" download>Download guide data</a></p>
          <p>Color resources · <a href="resources/colors.json" download>Colors</a> · <a href="resources/ice.json" download>Ice</a></p>
        </details>
      </div>
    </section>
  </section>`;
}

function intake({ link, icon }) {
  return `<nav class="crumb" aria-label="Breadcrumb">${link('tools','Creator tools','lnk')}${icon('next')}<strong>GitHub</strong></nav>
    <section class="os-intake">
      <div class="stack">
        <h1>Check a repository</h1>
        <p>Find the source behind a community release. Only the public repository name and any commit you specify go to GitHub.</p>
        <form id="os-lookup" class="box stack">
          <label class="field">GitHub link or release post
            <textarea name="post" rows="5" required maxlength="32768" spellcheck="false" placeholder="Paste a public GitHub link or a post containing one"></textarea>
          </label>
          <label class="field">Commit SHA (optional)
            <input name="revision" type="text" spellcheck="false" autocomplete="off" maxlength="40" placeholder="Use the link’s SHA or the latest commit">
          </label>
          <small data-pin role="status" class="wrap">A full SHA in a commit, tree or file link takes precedence over the latest commit.</small>
          <div class="actions"><button class="btn primary" type="submit">${icon('search')} Check GitHub</button></div>
          <p class="small">No login or installation. JAFFM Outpost reads metadata only.</p>
        </form>
        <section class="box stack">
          <h2>Saved reference</h2>
          <p>Open a previous check in this tab. No connection to GitHub is needed.</p>
          <button type="button" class="btn" id="os-open-record">Open saved reference</button>
          <input id="os-record-file" type="file" hidden accept=".json,application/json" aria-label="Saved GitHub reference">
        </section>
      </div>
      <div class="stack" id="os-response" aria-live="polite">
        <div class="box stack"><div class="eyebrow">${icon('info')} Before sharing</div>
        <h2>Check the author’s terms</h2><p>A release can include scripts or database changes that need the galaxy operator’s review. Confirm the source, credit and permissions before using any files.</p>
        <p>Already have a JAFFM Outpost file? ${link('open','Open it for review','lnk')}</p></div>
      </div>
    </section>`;
}

function summary({ esc }, record, saved = false) {
  const path = record.url + '/tree/' + record.revision;
  const found = record.kind === 'operator review';
  function coverage(rows, total, cap) {
    if (total === undefined && rows.length === cap) return `${cap} shown · total unavailable`;
    if (total > rows.length) return `${rows.length} of ${total} shown · list truncated`;
    return `${rows.length} of ${total ?? rows.length} shown`;
  }
  const items = record.releaseSample.map(release => `<li><strong>${esc(release.tag)}</strong> ${release.preview ? ' · Prerelease' : ''}
    ${release.assets.length ? `<small> · ${coverage(release.assets, release.assetCount, 50)} ·
      <a href="${esc(record.url + '/releases/tag/' + encodeURIComponent(release.tag))}" target="_blank" rel="noopener noreferrer">All attachments</a></small>
      <ul>${release.assets.map(asset => `<li>${esc(asset.name)} · ${esc(Number(asset.bytes).toLocaleString())} bytes</li>`).join('')}</ul>` : ' · No attached files'}</li>`);
  return `<article class="box stack">
    <div class="eyebrow">${saved ? 'Saved reference · Read only' : record.archived ? 'Archived source' : 'Public source'}</div>
    <h2>${esc(record.repository)}</h2><code>${esc(record.revision)}</code>
    <p class="small">Checked <time datetime="${esc(record.observedAt)}">${esc(new Date(record.observedAt).toLocaleString())}</time>.${saved ? ' This snapshot has not been refreshed.' : ''}</p>
    <div class="callout${found ? ' attn' : ''}">${found ?
      'This project appears to include server or native code. Ask your galaxy operator to review it.' :
      'Check the installation instructions and permissions with the author. A file listing alone cannot establish compatibility.'}</div>
    ${record.signals.length ? `<p>Found <code>${esc(record.signals.join(', '))}</code> at the top level.</p>` : ''}
    ${items.length ? `<h3>Recent releases</h3><ul>${items.join('')}</ul>` : '<p>No public releases were returned.</p>'}
    <details><summary>Top-level files and folders · ${coverage(record.files, record.fileCount, 200)}</summary>
      <ul>${record.files.map(file => `<li><code>${esc(file)}</code></li>`).join('')}</ul></details>
    <div class="actions"><a class="btn" href="${esc(path)}" target="_blank" rel="noopener noreferrer">View all files</a>
      <a class="lnk" href="${esc(record.url)}/releases" target="_blank" rel="noopener noreferrer">All releases</a>
      ${saved ? '' : '<button class="btn primary" id="os-record">Save reference</button>'}</div>
    <p class="small">The reference contains source details for review. It carries no playable content.</p>
  </article>`;
}

export function renderStudio(ctx) {
  return ctx.route === 'import' ? intake(ctx) : home(ctx);
}

export function bindStudio(ctx) {
  const form = ctx.root.querySelector('#os-lookup');
  if (!form) return;
  const output = ctx.root.querySelector('#os-response');
  const guidance = output.firstElementChild;
  const file = ctx.root.querySelector('#os-record-file');
  const button = form.querySelector('button');
  const pin = form.querySelector('[data-pin]');
  let generation = 0, active;
  function invalidate() {
    generation++;
    active?.abort();
    active = null;
    button.disabled = false;
    output.replaceChildren();
    return generation;
  }
  function problem(error) {
    output.innerHTML = `<p class="callout error">${ctx.esc(error.message)}</p>`;
  }
  form.oninput = () => {
    invalidate();
    output.append(guidance);
    const data = new FormData(form);
    try {
      const { revision } = reviewTarget(data.get('post'), data.get('revision'));
      pin.textContent = revision ? 'Selected commit · ' + revision : 'The latest commit on the default branch will be checked.';
    } catch (e) {
      pin.textContent = e.message;
    }
  };
  ctx.root.querySelector('#os-open-record').onclick = () => file.click();
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    const token = invalidate();
    try {
      if (chosen.size > 2 * 1024 * 1024) throw Error('Choose a saved reference up to 2 MiB.');
      const bytes = await chosen.arrayBuffer();
      if (token !== generation || !output.isConnected) return;
      const data = parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      output.innerHTML = summary(ctx, savedReference(data), true);
    } catch (e) {
      if (token === generation && output.isConnected) problem(e);
    }
    if (token === generation && output.isConnected) output.scrollIntoView({ block: 'nearest' });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    const token = invalidate();
    active = new AbortController();
    const data = new FormData(form);
    button.disabled = true;
    output.textContent = 'Checking public metadata…';
    try {
      const record = await inspectRepository(data.get('post'), data.get('revision'), active.signal);
      if (!output.isConnected || token !== generation) return;
      output.innerHTML = summary(ctx, record);
      output.querySelector('#os-record').onclick = () => {
        if (token === generation && output.isConnected)
          ctx.save('source-' + record.id + '-' + record.revision.slice(0, 10) + '.json', record);
      };
    } catch (e) {
      if (token === generation && output.isConnected) problem(e);
    } finally {
      if (token === generation) {
        active = null;
        button.disabled = false;
        if (output.isConnected) output.scrollIntoView({ block: 'nearest' });
      }
    }
  };
  return () => { generation++; active?.abort(); };
}
