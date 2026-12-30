import { inspectRepository } from '../github.mjs';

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
      </div>
    </section>
    <section class="os-shelf">
      <div class="box stack">
        <div class="eyebrow">${icon('git')} Community projects</div>
        <h2>Found a mod on GitHub?</h2>
        <p>Paste a link or a release post. See the exact commit, published files and clues that a server operator needs to help.</p>
        <div class="actions">${link('import','Check a repository')}${link('galaxies','Galaxy projects','lnk')}</div>
      </div>
      <div class="box stack">
        <div class="eyebrow">${icon('book')} Developer resources</div>
        <h2>Build with the mod interfaces</h2>
        <p>Read the supported fields, validate a release or publish a signed catalog.</p>
        <div class="actions">${link('guides/Interfaces','Interfaces','lnk')}${link('guides/Toolbox','Command line','lnk')}${link('guides/Hosting','Hosting','lnk')}</div>
        <details><summary>Schemas and project files</summary>
          <div class="os-downloads">${['common','manifest','delivery','client','hud','painting','palette','accent','project','profile','collection','collection-file','setup','catalog']
            .map(name => `<a href="schemas/${name}.schema.json" download>${name}</a>`).join('')}</div>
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
            <input name="revision" type="text" spellcheck="false" autocomplete="off" maxlength="40" placeholder="Use the latest commit by default">
          </label>
          <div class="actions"><button class="btn primary" type="submit">${icon('search')} Check GitHub</button></div>
          <p class="small">No login or installation. JAFFM Outpost reads metadata only.</p>
        </form>
      </div>
      <div class="stack" id="os-response" aria-live="polite">
        <div class="box stack"><div class="eyebrow">${icon('info')} Before sharing</div>
        <h2>Check the author’s terms</h2><p>A release can include scripts or database changes that need the galaxy operator’s review. Confirm the source, credit and permissions before using any files.</p>
        <p>Already have a JAFFM Outpost file? ${link('open','Open it for review','lnk')}</p></div>
      </div>
    </section>`;
}

function summary({ esc }, record) {
  const path = record.url + '/tree/' + record.revision;
  const found = record.kind === 'operator review';
  const items = record.releaseSample.map(release => `<li><strong>${esc(release.tag)}</strong> ${release.preview ? ' · Prerelease' : ''}
    ${release.assets.length ? `<ul>${release.assets.map(asset => `<li>${esc(asset.name)} · ${esc(Number(asset.bytes).toLocaleString())} bytes</li>`).join('')}</ul>` : ' · No attached files'}</li>`);
  return `<article class="box stack">
    <div class="eyebrow">${record.archived ? 'Archived source' : 'Public source'}</div>
    <h2>${esc(record.repository)}</h2><code>${esc(record.revision)}</code>
    <div class="callout${found ? ' attn' : ''}">${found ?
      'This project appears to include server or native code. Ask your galaxy operator to review it.' :
      'Check the installation instructions and permissions with the author. A file listing alone cannot establish compatibility.'}</div>
    ${record.signals.length ? `<p>Found <code>${esc(record.signals.join(', '))}</code> at the top level.</p>` : ''}
    ${items.length ? `<h3>Recent releases</h3><ul>${items.join('')}</ul>` : '<p>No public releases were returned.</p>'}
    <details><summary>Top-level files and folders</summary>
      <ul>${record.files.map(file => `<li><code>${esc(file)}</code></li>`).join('')}</ul></details>
    <div class="actions"><a class="btn" href="${esc(path)}" target="_blank" rel="noopener noreferrer">View source</a>
      <button class="btn primary" id="os-record">Save reference</button></div>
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
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    const data = new FormData(form);
    button.disabled = true;
    output.textContent = 'Checking public metadata…';
    try {
      const record = await inspectRepository(data.get('post'), data.get('revision').trim().toLowerCase());
      if (!output.isConnected) return;
      output.innerHTML = summary(ctx, record);
      output.querySelector('#os-record').onclick = () => ctx.save('source-' + record.id + '-' + record.revision.slice(0, 10) + '.json', record);
    } catch (e) {
      output.innerHTML = `<p class="callout error">${ctx.esc(e.message)}</p>`;
    } finally {
      button.disabled = false;
      if (output.isConnected) output.scrollIntoView({ block: 'nearest' });
    }
  };
}
