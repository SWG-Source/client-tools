// Guide IDs are also the complete list of files the reader may request.
const guides = [
  ['Getting-started', 'Getting started', 'Choose your first mods, review your setup and switch back to the original client display.', 'layers', 'collections', 'Browse collections'],
  ['Registries', 'Mod registries', 'Connect to SWG Source or add a trusted publisher. Review a file before you import it.', 'layers', 'registries', 'Manage registries'],
  ['Verified-files', 'Verified files', 'Check file origins and resolve download problems.', 'download', 'registries', 'Review files'],
  ['Galaxy-files', 'Galaxy files', 'Check which files a project needs and what your galaxy operator provides.', 'ship', 'galaxies', 'Galaxy requirements'],
  ['Community', 'Community rankings', 'See how ratings, endorsements and downloads shape Trending.', 'star', 'trending', 'View Trending'],
  ['Paintings', 'In-game paintings', 'Fit your own artwork to a supported frame and package it for a profile.', 'image', 'tools/painting', 'Open Painting Studio'],
  ['Textures', 'Texture editor', 'Crop an image, compare mip levels and export a DDS file.', 'palette', 'tools/texture', 'Open texture editor'],
  ['Previews', 'Model comparisons', 'Compare original and HD meshes and inspect their textures in a private gallery.', 'image', 'tools/tre', 'Open TRE archives'],
  ['Archives', 'TRE archives', 'Find a resource path, compare two indexes or build a TRE from your files.', 'box', 'tools/tre', 'Open TRE archives'],
  ['Datatables', 'Data tables', 'Edit spreadsheet rows and compile a DTII file.', 'grid', 'tools/table', 'Open data tables'],
  ['Strings', 'Strings and translations', 'Edit STF entries or exchange a translation sheet with a contributor.', 'book', 'tools/stf', 'Open strings'],
  ['IFF', 'IFF editor', 'Inspect the structure of a file and compare individual chunks.', 'layers', 'tools/iff', 'Open IFF editor'],
  ['Interface-browser', 'Find an interface', 'Start with a player goal and check who can implement each part.', 'layers', 'interfaces', 'Explore interfaces'],
  ['Accents', 'Palette accents', 'Choose one scene and preview a new highlight on an exact palette version.', 'palette', 'accent', 'Edit an accent'],
  ['Typography', 'Health and action text', 'Set up larger readouts and understand why the size can change.', 'settings', 'typography', 'Edit text size'],
  ['Client-adapters','Personal settings','Choose a native setting, save it as a mod and resolve two mods that request different values.','settings','adapters','Choose a setting'],
  ['Resource-settings','Colors, motion and sound','Fine-tune a native material, effect, gesture or sound.','palette','adapters','Choose a setting'],
  ['Decoration-editor','Build a decoration pack','Choose a reference, add names and descriptions and save the item list.','layers','decorations','Open decoration packs'],
  ['Pack-release','Register a decoration pack','Connect reviewed items to templates, string files and the galaxy item table.','layers','decorations','Open decoration packs'],
  ['Table-api','Supported data tables','Find the allowed row operations and references for a game table.','grid','definitions','Open galaxy projects'],
  ['Definitions','Create a galaxy project','Write a definition with just the fields a creator supplies.','layers','definitions','Create a project'],
  ['Release-editor','Combine galaxy projects','Fill in maintainer bindings and prepare a private, unsigned policy on this computer.','layers','release','Open release editor'],
  ['Extensions','Galaxy extensions','Start from a decision and bind it to the correct release.','settings','extensions','Open extensions'],
  ['Personal','Character and camera controls','Equipment, surveys, tours, combat and telescope controls.','layers','extensions','Browse decisions'],
  ['Ledger','Ownership and payments','Plan inventory changes, payments and recovery after interruption.','box','extensions','Browse decisions'],
  ['Social','Events and permissions','Configure consent, group access, launch reservations and social displays.','layers','extensions','Browse decisions'],
  ['Motion','Vehicles and flight','Set movement, crew, interception and attachment rules.','ship','extensions','Browse decisions'],
  ['Geography','World and travel rules','Prepare room links, boundaries, weather, terrain and return routes.','globe','extensions','Browse decisions'],
  ['Operations','Review and build a release','Resolve competing changes and prepare a signed release from approved sources.','box','definitions','Open galaxy projects'],
  ['Required-assets','Required player files','Connect a specific galaxy release to compatible local files.','layers','galaxies','View galaxies'],
  ['Travel-api','Ships and vehicles','Check crew, launch, seating and mount restrictions in the native flow.','ship','definitions','Open galaxy projects'],
  ['World-api','Places and world data','Plan interiors, travel and terrain with explicit world boundaries.','layers','definitions','Open galaxy projects'],
  ['Items-api','Items and player interactions','Bind objects, menus and persistent actions to installed definitions.','book','definitions','Open galaxy projects'],
  ['Systems-api','Activities and social systems','Wire quests, encounters and civic activities to a galaxy release.','ship','definitions','Open galaxy projects'],
  ['Surface', 'Inspect a build', 'Identify candidate support in a locally compiled Web Client.', 'box', 'interfaces', 'Browse interfaces'],
  ['Appearance', 'Trace an appearance', 'Inspect both snowball redirects and identify missing resources.', 'image', 'tools/iff', 'Open IFF editor'],
  ['Packs', 'Create a decoration pack', 'Prepare new item keys, paired templates and labels from reviewed art.', 'box', 'tools/stf', 'Open strings'],
  ['Content', 'Plan shared content', 'Find compatible titles, Chronicler relics and assembly recipes.', 'grid', 'tools/table', 'Open data tables'],
  ['Review-set', 'Review a release', 'Check a group of packs and gameplay projects against its previous release.', 'book', 'interfaces', 'Check interfaces'],
  ['Interfaces', 'Author interfaces', 'Check accepted formats, release requirements and how mods combine.', 'settings', 'hud', 'Build a HUD project'],
  ['Toolbox', 'Creator command line', 'Prepare a project and revise a collection from the command line.', 'pencil', 'compose', 'Build a collection'],
  ['Hosting', 'Catalog hosting', 'Sign a catalog, serve it over HTTPS and connect player updates.', 'globe', 'import', 'Check a repository'],
].map(([id, title, summary, symbol, tool, button]) => ({ id, title, summary, symbol, tool, button }));
const lookup = id => guides.find(page => page.id === id);
const file = page => 'guides/' + page.id + '.md';
const routes = new Set([...guides.flatMap(p => [p.tool, 'guides/' + p.id]), 'discover', 'open', 'palette', 'typography', 'interfaces', 'tools', 'updates', 'new', 'library', 'guides', 'feature/razor-crest-pob']);
const related = new Map([
  ['Getting-started', ['Registries', 'Galaxy-files', 'Community']],
  ['Registries', ['Verified-files', 'Galaxy-files', 'Hosting']],
  ['Verified-files', ['Registries', 'Interfaces']],
  ['Galaxy-files', ['Getting-started', 'Community']],
  ['Community', ['Galaxy-files', 'Hosting']],
  ['Hosting', ['Community', 'Galaxy-files', 'Previews']],
  ['Interfaces', ['Interface-browser', 'Surface', 'Typography']],
  ['Interface-browser', ['Extensions','Client-adapters','Definitions']],
  ['Extensions',['Interface-browser','Release-editor','Operations']],
  ...['Personal','Ledger','Social','Motion','Geography'].map(key=>[key,['Extensions','Release-editor','Operations']]),
  ['Definitions',['World-api','Items-api','Systems-api']],
  ['Operations',['Definitions','Required-assets','Surface']],
  ['Client-adapters',['Interfaces','Surface','Typography']],
  ['Required-assets',['Galaxy-files','Surface','Operations']],
  ['World-api',['Definitions','Operations','Required-assets']],
  ['Items-api',['Definitions','Systems-api','Operations']],
  ['Systems-api',['Definitions','Items-api','Operations']],
  ['Surface', ['Interfaces', 'Typography', 'Appearance']],
  ['Typography', ['Interfaces', 'Surface', 'Toolbox']],
  ['Packs', ['Decoration-editor','Pack-release','Review-set']],
  ['Decoration-editor',['Packs','Pack-release','Strings']],
  ['Pack-release',['Decoration-editor','Operations','Required-assets']],
  ['Appearance', ['Archives', 'IFF', 'Surface']],
  ['Content', ['Datatables', 'Packs', 'Review-set']],
  ['Review-set', ['Packs', 'Content', 'Galaxy-files']],
  ['Previews', ['Archives', 'Textures', 'Hosting']],
]);

function directory({ icon, art, esc }, missing) {
  const first = lookup('Getting-started');
  const groups = [
    ['Artwork and archives', ['Paintings', 'Textures', 'Archives', 'Previews']],
    ['Game resources', ['Datatables', 'Strings', 'IFF']],
    ['Engine interfaces', ['Interface-browser','Client-adapters','Resource-settings','Typography','Surface','Appearance']],
    ['Galaxy extensions',['Extensions','Personal','Ledger','Social','Motion','Geography']],
    ['Galaxy projects',['Definitions','Operations','Required-assets','Table-api','World-api','Travel-api','Items-api','Systems-api']],
    ['Galaxy content', ['Decoration-editor','Packs','Pack-release', 'Content', 'Review-set']],
    ['Projects and publishing', ['Interfaces', 'Toolbox', 'Verified-files', 'Hosting']],
  ];
  const entry = id => {
    const page = lookup(id);
    return `<a href="#guides/${page.id}">
      ${icon(page.symbol)}
      <span class="column"><strong>${page.title}</strong><span>${page.summary}</span></span>
      ${icon('next')}
    </a>`;
  };
  return `<div class="lead"><span class="eyebrow">${icon('book')} JAFFM Outpost</span><h1>Guides</h1></div>
    ${missing ? '<p class="callout attn">That guide is unavailable. Choose an article below.</p>' : ''}
    <a class="guide-start" href="#guides/${first.id}">
      <img src="${esc(art('dock'))}" alt="">
      <span class="info"><strong>${first.title}</strong><span>${first.summary}</span></span>
      <span class="row">Read the guide ${icon('arrow')}</span>
    </a>
    <nav class="guide-groups guide-players" aria-label="Player guides">
      ${entry('Registries')}${entry('Galaxy-files')}${entry('Community')}
    </nav>
    <div class="guide-groups">${groups.map(([title, ids]) => `
      <section><h2>${title}</h2>${ids.map(entry).join('')}</section>`).join('')}</div>`;
}

export function renderGuides(ctx) {
  const [, id] = ctx.route.split('/');
  const page = lookup(id);
  if (!page) return directory(ctx, !!id);
  const { icon, link } = ctx;
  return `<nav aria-label="Breadcrumb" class="crumb">
      <a href="#guides">${icon('back')} All guides</a>${icon('next')}<strong>${page.title}</strong>
    </nav>
    <div class="guide-reader">
      <aside>
        ${page.tool === 'registries' && ctx.state.mode !== 'local' ? link('discover', 'Browse mods', 'btn primary') : link(page.tool, page.button, 'btn primary')}
        ${id === 'Interfaces' ? link('interfaces', 'Browse engine interfaces') + link('typography', 'Enlarge HUD text') + link('palette', 'Edit interface colors') : ''}
        <details hidden><summary>On this page</summary><nav aria-label="On this page"></nav></details>
        <a class="lnk" download href="${file(page)}">${icon('download')} Download Markdown</a>
      </aside>
      <article class="doc">
        <h1>${page.title}</h1>
        <div class="guide-text"><p role="status">Loading guide…</p></div>
      </article>
    </div>`;
}

// The ship guide cites an operator launcher and a specific kit revision.
// References to engine code remain readable paths in a source checkout.
function reference(href, label, esc, sources) {
  if (href === 'https://github.com/SWG-Source/mods/blob/outpost-registry/docs/Submissions.md' ||
      href === 'https://github.com/SWG-Source/mods/blob/outpost-registry/docs/Publishing.md' ||
      href === 'https://swgoldflurry.com/getting-started#download-launcher' ||
      /^https:\/\/github\.com\/edgewoodnm\/razor-crest-pob\/(?:tree\/[a-f0-9]{40}|blob\/[a-f0-9]{40}\/LICENSE)$/.test(href))
    return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  if (href.startsWith('https://')) return `${label} (<code>${esc(href)}</code>)`;
  if (href.startsWith('#') && routes.has(href.slice(1))) return `<a href="${esc(href)}">${label}</a>`;
  const guide = href.match(/^(?:\.\/)?([a-zA-Z-]+)(?:\.md)?(?:#([a-z0-9-]+))?$/);
  const page = guide && lookup(guide[1]);
  if (page) return `<a href="#guides/${page.id}${guide[2] ? '/' + guide[2] : ''}">${label}</a>`;
  const path = href.replace(/^\.\.\/\.\.\/public\/outpost\//, '');
  if (/^(?:schemas\/[a-z-]+\.schema\.json|resources\/(?:colors|ice)\.json)$/.test(path)) {
    return `<a href="${esc(path)}" download title="Download ${esc(path)}">${label}</a>`;
  }
  if (/^(?:tools\/[a-z-]+|ui\/share|model|parse|resolve)\.mjs$/.test(path) || href === '../../public/dds.js') {
    const url = href === '../../public/dds.js' ? '/dds.js' : path;
    return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="View source in a new tab">${label}</a>`;
  }
  if (/^\.\.\/\.\.\/[A-Za-z0-9_./-]+$/.test(href)) {
    const local = href.slice(6);
    sources.add(local);
    return `<span class="guide-ref" title="${esc(local)}">${label}</span>`;
  }
  return label;
}

// The bundled guides use a small Markdown subset. No raw HTML is passed through.
function markdown({ esc, icon }, page, source) {
  const sections = [], sources = new Set(), blocks = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let title = page.title, cursor = 0;
  function inline(text, plain = false) {
    let html = '', start = 0;
    const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
    for (const match of text.matchAll(tokens)) {
      html += esc(text.slice(start, match.index));
      const [whole, code, bold, label, href] = match;
      if (code) {
        const value = `<code>${esc(code)}</code>`;
        html += !plain && code.startsWith('#') && routes.has(code.slice(1))
          ? `<a href="${esc(code)}">${value}</a>` : value;
      } else if (plain) html += esc(whole);
      else if (bold) html += `<strong>${inline(bold, true)}</strong>`;
      else html += reference(href, inline(label, true), esc, sources);
      start = match.index + whole.length;
    }
    return html + esc(text.slice(start));
  }
  function row(line, tag) {
    const cells = line.trim().slice(1, -1).split('|');
    const scope = tag === 'th' ? ' scope="col"' : '';
    return '<tr>' + cells.map(cell => `<${tag}${scope}>${inline(cell.trim())}</${tag}>`).join('') + '</tr>';
  }
  while (cursor < lines.length) {
    const line = lines[cursor++].trim();
    if (!line) continue;
    const heading = line.match(/^(#{1,3}) +(.+)$/);
    if (line.startsWith('```')) {
      const content = [];
      while (cursor < lines.length && lines[cursor].trim() !== '```') content.push(lines[cursor++]);
      cursor++;
      blocks.push(`<pre><code>${esc(content.join('\n'))}</code></pre>`);
    } else if (heading) {
      const [, marks, name] = heading;
      if (marks === '#') { title = name; continue; }
      const level = marks.length;
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
      let slug = base, n = 1;
      while (sections.some(s => s.slug === slug)) slug = base + '-' + ++n;
      const route = 'guides/' + page.id + '/' + slug;
      sections.push({ name, slug, level, route });
      blocks.push(`<h${level} id="${route}" tabindex="-1">${inline(name)}
        <a href="#${route}" aria-label="Link to ${esc(name)}">${icon('link')}</a></h${level}>`);
    } else if (/^\|.*\|$/.test(line) && /^\|(?: *:?-{3,}:? *\|)+\s*$/.test(lines[cursor])) {
      cursor++;
      const body = [];
      while (cursor < lines.length && /^\|.*\|\s*$/.test(lines[cursor])) body.push(row(lines[cursor++], 'td'));
      blocks.push(`<div class="tableWrap" tabindex="0" role="region" aria-label="${esc(sections.at(-1)?.name || title)} table">
        <table><thead>${row(line, 'th')}</thead><tbody>${body.join('')}</tbody></table></div>`);
    } else if (/^(?:\d+\.|-) /.test(line)) {
      const tag = line.startsWith('-') ? 'ul' : 'ol';
      const marker = tag === 'ol' ? /^\d+\. / : /^- /;
      const start = tag === 'ol' ? ` start="${esc(line.split('.')[0])}"` : '';
      const items = [line];
      while (cursor < lines.length && marker.test(lines[cursor])) items.push(lines[cursor++]);
      blocks.push(`<${tag}${start}>${items.map(item => '<li>' + inline(item.replace(marker, '')) + '</li>').join('')}</${tag}>`);
    } else {
      const paragraph = [line];
      while (cursor < lines.length && lines[cursor].trim() && !/^(?:#|```|\||\d+\. |[-] )/.test(lines[cursor])) paragraph.push(lines[cursor++].trim());
      blocks.push(`<p>${inline(paragraph.join(' '))}</p>`);
    }
  }
  if (sources.size) blocks.push(`<details class="guide-sources"><summary>Source files in your Web Client checkout</summary>
    <ul>${[...sources].map(path => `<li><code>${esc(path)}</code></li>`).join('')}</ul></details>`);
  return { title, sections, html: blocks.join('') };
}

let recent;
export async function bindGuides(ctx) {
  const [, id, anchor] = ctx.route.split('/');
  const page = lookup(id);
  const reader = ctx.root.querySelector('.guide-reader');
  if (!page || !reader) return;
  const text = reader.querySelector('.guide-text');
  try {
    if (recent?.page !== page) {
      const response = await fetch(file(page), { mode: 'same-origin', redirect: 'error' });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) throw new Error();
      const source = await response.text();
      if (!reader.isConnected) return;
      recent = { page, ...markdown(ctx, page, source) };
    }
    const { title, sections, html } = recent;
    reader.querySelector('h1').textContent = title;
    document.title = title + ' · JAFFM Outpost';
    const more = related.get(id);
    text.innerHTML = html + (more ? `<nav class="row guide-related" aria-label="Related guides">
      <strong>Related guides</strong>${more.map(key => ctx.link('guides/' + key, lookup(key).title, 'lnk')).join('')}
    </nav>` : '') + `<div class="actions guide-end">${ctx.link(page.tool, page.button)}
      ${ctx.link('guides', 'All guides', 'btn soft')}</div>`;
    const contents = reader.querySelector('details');
    if (sections.length) {
      contents.hidden = false;
      contents.open = window.matchMedia('(min-width: 801px)').matches;
      contents.querySelector('nav').innerHTML = sections.map(section =>
        `<a class="guide-h${section.level}" href="#${section.route}"${anchor === section.slug ? ' aria-current="location"' : ''}>
          ${ctx.esc(section.name)}</a>`).join('');
    }
    const section = sections.find(s => s.slug === anchor);
    if (section) requestAnimationFrame(() => {
      if (!reader.isConnected) return;
      const element = document.getElementById(section.route);
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: 'start' });
    });
  } catch {
    if (!reader.isConnected) return;
    text.innerHTML = '<p role="alert">This guide could not be loaded. Check the catalog host or open the Markdown file in docs/outpost.</p><button class="btn">Try again</button>';
    text.querySelector('button').onclick = ctx.render;
  }
}
