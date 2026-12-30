import { hostedLink } from './community.mjs';
import { assertId } from '../model.mjs';
import { readDDS } from '../tools/dds.mjs';
import { createModelView, retireModelCanvas } from './mesh-view.mjs';
import { createMapInspector } from './map-inspector.mjs';
import { copyViewLink, setViewQuery } from './view-link.mjs';

const media = (ctx, id) => ctx.state.localPreviews?.find(item => item.id === id)?.subjects ?? [];
const url = name => 'preview-media/' + encodeURIComponent(name);
const number = n => n.toLocaleString('en-US');
const modes = [['compare','Compare'],['wire','Wireframe'],['diffuse','Texture'],['normal','Normal map']];
const geometry = parts => ({
  faces: parts.reduce((n, p) => n + p.i.length / 8, 0),
  vertices: parts.reduce((n, p) => n + p.v.length / 32, 0),
});
const size = map => `${number(map.width)} × ${number(map.height)}`;
async function bytes(file, signal) {
  const response = await fetch(url(file), {signal, credentials:'same-origin', redirect:'error', cache:'no-store'});
  if (!response.ok) throw Error('The local preview is unavailable. Reload to reconnect.');
  return new Uint8Array(await response.arrayBuffer());
}
async function picture(file, signal) {
  return readDDS(await bytes(file,signal));
}
async function shapes(file, signal) {
  return JSON.parse(new TextDecoder().decode(await bytes(file, signal)));
}
// Links refer to a catalog subject and view. File names and paths come
// exclusively from that subject's validated local media.
function viewParams() {
  const params = new URLSearchParams(location.hash.split('?')[1]);
  const link = new URLSearchParams();
  const id = params.get('subject'), map = params.get('map'), split = params.get('split');
  if (id) {
    try { link.set('subject',assertId(id)); } catch { return link; }
  }
  if (map && /^(hd|normal|original-[1-8])$/.test(map)) link.set('map', map);
  else if (params.get('view') === 'wire') link.set('view','wire');
  else if (split && /^(100|[1-9]?[0-9])$/.test(split)) link.set('split', split);
  return link;
}
function startView(samples) {
  const params = viewParams();
  const found = samples.findIndex(s => s.id === params.get('subject'));
  if (found < 0 && params.has('subject')) return { index:0, mode:'compare', split:'50' };
  const index = Math.max(0,found);
  const item = samples[index];
  const map = params.get('map');
  let mode = params.get('view') || 'compare';
  if (map === 'normal' && item.normal) mode = 'normal';
  if (map === 'hd') mode = 'diffuse';
  if (map?.startsWith('original-')) {
    const original = Number(map.slice(9)) - 1;
    if (item.originals[original]) mode = 'source-' + original;
  }
  return { index, mode, split:params.get('split') ?? '50' };
}

function shelfActions({state, esc, icon}, item) {
  if (state.mode !== 'catalog') return '';
  const key = 'preview/' + item.id;
  const saved = state.saved.includes(key), following = state.following.includes(key);
  return `<div class="pv-actions">
    <button type="button" class="smallbtn soft" data-bookmark="${esc(key)}"
      aria-label="${saved ? 'Remove from saved' : 'Save'} · ${esc(item.title)}" aria-pressed="${saved}">
      ${icon('save')}${saved ? 'Saved' : 'Save'}</button>
    <button type="button" class="smallbtn ${following ? 'following' : 'soft'}" data-follow="${esc(key)}"
      aria-label="${following ? 'Unfollow' : 'Follow'} ${esc(item.title)}" aria-pressed="${following}">
      ${icon(following ? 'check' : 'plus')}${following ? 'Following' : 'Follow'}</button>
    </div>`;
}
export function previewCover(ctx, item, hero = false, selected) {
  const subjects = media(ctx,item.id);
  const subject = subjects.find(s=>s.id === selected) ?? subjects[0];
  const cls = 'pv-cover' + (hero ? ' cover' : '');
  if (subject?.poster) return `<img class="${cls}" src="${ctx.esc(url(subject.poster))}" alt="">`;
  return `<div class="${cls} pv-plain" aria-hidden="true">${ctx.icon('layers')}</div>`;
}
function inventory(ctx, id) {
  const stats = ctx.state.localPreviews?.find(item => item.id === id)?.inventory;
  if (!stats) return '';
  const counts = [
    ['Textures', stats.textures], ['Static meshes', stats.meshes],
    ['Skinned meshes', stats.skinned], ['Shaders', stats.shaders]
  ];
  const gb = n => (n / 1e9).toFixed(1) + ' GB';
  return `<section class="pv-inventory">
    <header><div class="eyebrow">Preview build</div><h2>Inside the ${number(stats.packs)} archives</h2>
    <p>${number(stats.resources)} unique file paths · ${gb(stats.installedBytes)} assembled${stats.transferBytes ?
      ' · '+gb(stats.transferBytes)+' in transfer files' : ''}</p></header>
    <dl>${counts.map(([type, value]) => `<div><dt>${type}</dt><dd>${number(value)}</dd></div>`).join('')}</dl>
  </section>`;
}
// The signed feed carries metadata only. A local gallery serves media on
// its own origin, with no cross-origin requests from the game gateway.
function galleryLink(ctx, item) {
  const { state } = ctx;
  if (state.mode !== 'local' || state.feed?.status !== 'current' ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/outpost\/$/.test(state.communityURL) ||
      !['127.0.0.1', 'localhost'].includes(location.hostname)) return '';
  const params = viewParams().toString();
  return hostedLink(ctx, 'preview/' + item.id + (params ? '?' + params : ''), 'Open local gallery');
}

export function renderExhibit(ctx, item) {
  const { esc, icon } = ctx;
  const samples = media(ctx,item.id);
  const gallery = !samples.length && galleryLink(ctx, item);
  const initial = samples.length ? startView(samples) : null;
  const nav = samples.map(({title,poster},i) => `<button type="button" class="pv-sample" data-sample="${i}" aria-pressed="${i===initial.index}">
    ${poster ? `<img alt="" src="${esc(url(poster))}">` : ''}<span>${esc(title)}</span></button>`).join('');
  return `<section class="pv wrap" data-preview>
    <div class="pv-head">
      <div><span class="eyebrow">${icon('image')} Client only · In development</span>
        <h1>${esc(item.title)}</h1>
        <div class="who">By ${esc(item.by)} · Estimated release size of ${item.approximateGB} GB</div>
      </div>
      ${shelfActions(ctx,item)}
    </div>
    ${samples.length ? `<div class="pv-main">
      <div class="pv-gallery">
        <div class="pv-bar">
          <select class="pv-select" aria-label="Preview object">
            ${samples.map((s,i) => `<option value="${i}" ${i===initial.index?'selected':''}>${esc(s.title)}</option>`).join('')}
          </select>
          <div class="pv-flex" role="group" aria-label="Model and texture views">
            ${modes.map(([key,label]) => `<button type="button" data-view="${key}" aria-pressed="${key==='compare'}">${label}</button>`).join('')}
          </div>
          <div class="pv-actions">
            <button type="button" data-copy-view aria-label="Copy view link" title="Copy a link to this object and view on this computer">${icon('link')}</button>
            <button type="button" data-expand aria-label="Expand viewer" title="Expand viewer" aria-pressed="false">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="pv-stage">
          <img alt="" data-still hidden>
          <canvas data-model tabindex="0" aria-label="Rotate the model with arrow keys. Use plus and minus to zoom. Home resets the view."></canvas>
          <div class="pv-inspector" hidden></div>
          <div class="pv-split" hidden>
            <span>Original</span><span>HD</span>
            <div class="pv-line"></div><div class="pv-handle"><b aria-hidden="true">↔</b></div>
            <input type="range" min="0" max="100" value="50" aria-label="Original and HD comparison">
          </div>
          <div class="pv-state" role="status"></div>
          <div class="pv-controls" aria-label="Camera controls">
            <button type="button" aria-label="Zoom out" data-step="out">−</button>
            <button type="button" aria-label="Zoom in" data-step="in">+</button>
            <button type="button" data-step="reset">Reset</button>
          </div>
        </div>
        <div class="pv-materials pv-flex" role="group" aria-label="Choose a texture" hidden></div>
        <div class="pv-instructions small" data-help>Drag to rotate · Scroll to zoom · Shift + drag to pan</div>
      </div>
      <aside class="pv-side">
        <div class="eyebrow" data-position>Object ${initial.index+1} of ${samples.length}</div>
        <h2 data-name>${esc(samples[initial.index].title)}</h2>
        <div class="pv-data" aria-live="polite"></div>
        <p class="small pv-note" hidden></p>
        <div class="pv-choose" role="group" aria-label="Choose an object">${nav}</div>
      </aside>
    </div>` : gallery ? `<section class="box">
      <h2>Model comparison</h2>
      <p>The models and textures stay in your local catalog. Open the gallery to compare them in a separate tab.</p>
      ${gallery}
    </section>` : '<p class="callout">This listing has no model files attached here.</p>'}
    ${inventory(ctx,item.id)}
    <div class="pv-copy"><section><h2>About this project</h2><p>${esc(item.description)}</p>
      <p>Other players keep their own visuals. Your galaxy needs no server patch.</p></section>
      <section><h2>Release status</h2>
        <p>The archives are still in development. Downloads and installation are unavailable.</p>
        ${samples.length ? '<p>The objects here come from local files. The viewer leaves your installation unchanged.</p>' : ''}
        <a class="lnk" href="#guides/Archives">How TRE archives work ${icon('arrow')}</a></section></div>
  </section>`;
}

export function bindExhibit(ctx, item) {
  const samples = media(ctx,item.id);
  if (!samples.length) return;
  const panel = ctx.root.querySelector('[data-preview]');
  const get = s => panel.querySelector(s);
  const initial = startView(samples);
  const model = get('[data-model]'), map = get('.pv-inspector'), still = get('[data-still]');
  const inspector = createMapInspector(map);
  const status = get('.pv-state'), rows = get('.pv-data'), help = get('[data-help]');
  const views = [...panel.querySelectorAll('[data-view]')];
  const buttons = [...panel.querySelectorAll('[data-sample]')];
  const picker = get('.pv-select'), expand = get('[data-expand]'), copy = get('[data-copy-view]');
  let modelError = '';
  let current, task, view, hd, references, normal, hdParts, baseParts, selected = initial.mode;
  const split = get('.pv-split'), range = get('.pv-split input');
  range.value = initial.split;
  const materialsBar = get('.pv-materials');
  const main = get('.pv-main'), overlay = document.createElement('dialog');
  overlay.className = 'pv-overlay';
  overlay.setAttribute('aria-label','Expanded model comparison');
  function revealSelection() {
    const button = buttons[picker.selectedIndex];
    if (!button?.clientHeight) return;
    const list = button.parentElement;
    const box = list.getBoundingClientRect(), item = button.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop += item.top - box.top - 3;
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom + 3;
  }
  function setExpanded(open, restoreFocus = true) {
    if (overlay.open === open) return;
    if (open) {
      main.after(overlay);
      overlay.append(main);
      overlay.showModal();
    } else {
      overlay.close();
      overlay.before(main);
      overlay.remove();
      if (restoreFocus) revealSelection();
    }
    expand.title = open ? 'Exit expanded view' : 'Expand viewer';
    expand.setAttribute('aria-label',expand.title);
    expand.setAttribute('aria-pressed',String(open));
    if (restoreFocus) (open && !model.hidden ? model : expand).focus({ preventScroll:true });
  }
  expand.onclick = () => setExpanded(!overlay.open);
  overlay.oncancel = event => { event.preventDefault(); setExpanded(false); };

  function updateLink() {
    if (!current || !panel.isConnected || location.hash.split('?')[0] !== '#preview/' + item.id) return;
    const map = selected === 'diffuse' ? 'hd' : selected === 'normal' ? 'normal' :
      selected.startsWith('source-') ? 'original-' + (1+Number(selected.slice(7))) : null;
    setViewQuery({
      subject:current.id, map, view:selected === 'wire' ? 'wire' : null,
      split:selected === 'compare' && range.value !== '50' ? range.value : null
    });
  }
  copy.onclick = () => {
    updateLink();
    const url = new URL(location.pathname, location.origin);
    url.hash = 'preview/' + item.id + '?' + viewParams();
    void copyViewLink(ctx,copy,url.href);
  };
  function divide() {
    const ratio = range.valueAsNumber / 100;
    split.style.setProperty('--cut',range.value+'%');
    range.setAttribute('aria-valuetext',range.value+'% original, '+(100-range.valueAsNumber)+'% HD');
    const labels = split.querySelectorAll('span');
    labels[0].hidden = ratio * split.clientWidth < 112;
    labels[1].hidden = (1-ratio) * split.clientWidth < 74;
    view?.setSplit(ratio);
  }
  range.oninput = divide;
  range.onchange = updateLink;
  const observe = new ResizeObserver(() => {
    if (!split.hidden && view) divide();
  });
  observe.observe(split);
  // Keep the whole seam draggable. The surrounding model remains available
  // for orbiting, even at the vertical center of the viewer.
  const handle = get('.pv-handle');
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    range.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const box = split.getBoundingClientRect();
    if (!box.width) return;
    const cut = (event.clientX-box.left)/box.width;
    range.value = String(cut < 0.015 ? 0 : cut > 0.985 ? 100 : Math.round(cut * 100));
    divide();
  };
  handle.onlostpointercapture = updateLink;
  function centerSplit() {
    range.value = '50';
    divide();
    updateLink();
  }
  handle.ondblclick = centerSplit;
  const waiting = text => {status.textContent = text; status.hidden = !text;};
  function dispose(final = false) {
    // The task signal also disposes the view, including a pending first draw.
    task?.abort();
    task = null;
    if (final) {
      retireModelCanvas(model);
      inspector.dispose();
    } else inspector.clear();
    view = hd = references = normal = hdParts = baseParts = null;
  }
  async function select(mode) {
    const job = task, item = current;
    selected = mode;
    updateLink();
    for (const button of views) button.setAttribute('aria-pressed',String(button.dataset.view === selected));
    const spatial = ['compare','wire'].includes(mode);
    const texture = mode === 'diffuse' || mode.startsWith('source-');
    split.hidden = !view || mode !== 'compare';
    materialsBar.hidden = !texture;
    for (const button of materialsBar.children) button.setAttribute('aria-pressed', String(button.dataset.map === mode));
    if (texture) views.find(el => el.dataset.view === 'diffuse').setAttribute('aria-pressed','true');
    get('.pv-controls').hidden = !spatial || !view;
    model.hidden = !spatial || !view;
    map.hidden = true;
    help.textContent = '';
    still.hidden = !!view || !spatial || !item.poster;
    if (!hd) return;
    waiting('');
    if (spatial && view) {
      view.setMode(mode);
      if (mode === 'compare') divide();
      help.textContent = mode === 'compare' ? 'Drag the divider to compare · Drag the model to rotate · Scroll to zoom · Shift-drag to pan' :
        'Drag to rotate · Scroll to zoom · Shift + drag to pan';
      return;
    }
    if (spatial) {
      help.textContent = modelError || 'Select Texture to inspect the surface maps.';
      return;
    }
    try {
      const isNormal = mode === 'normal';
      const original = mode.startsWith('source-') ? mode.slice(7) : null;
      let source = original === null ? hd : references[Number(original)];
      if (isNormal) {
        waiting('Reading normal map…');
        normal ??= picture(item.normal,job.signal);
        source = await normal;
        if (task !== job || selected !== mode) return;
      }
      const parts = original === null ? hdParts : baseParts.filter(part=>part.texture === original);
      const label = isNormal ? 'HD normal map' : materialsBar.querySelector('[aria-pressed="true"]').textContent;
      map.hidden = false;
      inspector.show({ image:source, label:item.title+' · '+label, parts, kind:'preview' });
      waiting('');
      help.textContent = modelError;
    } catch (e) {
      if (task !== job) return;
      if (mode === 'normal') normal = null;
      if (selected === mode) waiting(e.message);
    }
  }
  function table(base, changed, original, enhanced) {
    const line = (k,a,b) => `<span>${k}</span><span>${a}</span><strong>${b}</strong>`;
    const resolution = texture => texture.width === texture.height ? number(texture.width)+'²' : size(texture);
    const sizes = [...new Set(original.map(resolution))];
    const textures = sizes.length === 1 && original.length > 1 ? original.length+' × '+sizes[0] : original.map(resolution).join(', ');
    rows.innerHTML = line('', 'Original', 'HD')
      + line('Triangles',number(base.faces),number(changed.faces))
      + line('Vertices',number(base.vertices),number(changed.vertices))
      + line('Texture',textures,resolution(enhanced));
  }
  async function load(index) {
    if (current === samples[index] && hd) return;
    dispose();
    task = new AbortController();
    const job = task, { signal } = task;
    const item = current = samples[index];
    buttons.forEach((el,i)=>el.setAttribute('aria-pressed',String(index===i)));
    picker.selectedIndex = index;
    get('[data-position]').textContent = 'Object ' + (index+1) + ' of ' + samples.length;
    get('[data-name]').textContent = item.title;
    if (selected === 'normal' && !item.normal) selected = 'compare';
    if (selected.startsWith('source-') && !item.originals[Number(selected.slice(7))]) selected = 'source-0';
    updateLink();
    const note = get('.pv-note');
    note.textContent = item.note ?? '';
    note.hidden = !item.note;
    modelError = '';
    help.textContent = rows.textContent = '';
    split.hidden = materialsBar.hidden = true;
    materialsBar.replaceChildren();
    model.hidden = map.hidden = true;
    get('.pv-controls').hidden = true;
    views.forEach(el=>{el.disabled=true; el.hidden=el.dataset.view==='normal'&&!item.normal;});
    if (item.poster) still.src = url(item.poster);
    still.hidden = !item.poster;
    waiting('Reading the mesh and textures…');
    try {
      const [parts,base,diffuse,originals] = await Promise.all([
        shapes(item.parts,signal),shapes(item.referenceParts,signal),picture(item.hd,signal),
        Promise.all(item.originals.map(file=>picture(file,signal)))
      ]);
      if (task !== job || signal.aborted || !model.isConnected) return;
      hd = diffuse;
      hdParts = parts;
      baseParts = base;
      references = originals;
      table(geometry(base),geometry(parts),originals,hd);
      revealSelection();
      ['HD texture', ...originals.map((_,i)=>originals.length === 1 ? 'Original texture' : 'Original texture '+(i+1))]
        .forEach((text,i) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.map = i ? 'source-'+(i-1) : 'diffuse';
          button.textContent = text;
          button.onclick = () => select(button.dataset.map);
          materialsBar.append(button);
        });
      const materials = new Map(originals.map((source,i)=>[String(i),{original:source,hd}]));
      model.hidden = !['wire','compare'].includes(selected);
      try {
        const next = await createModelView(model,parts,materials,{
          signal, referenceParts:base, camera:item.camera, onReset:centerSplit
        });
        if (task !== job || signal.aborted) return next.dispose();
        view = next;
      } catch (e) {
        if (signal.aborted) return;
        model.hidden = true;
        modelError = e.message || 'The model could not be displayed.';
      }
      if (task !== job || signal.aborted) return;
      views.forEach(el=>{el.disabled=!view && ['wire','compare'].includes(el.dataset.view);});
      await select(!view && ['wire','compare'].includes(selected) ? 'diffuse' : selected);
    } catch (e) {
      if (!signal.aborted) waiting(e.message);
    }
  }
  model.addEventListener('modelviewerror',e=>{
    view?.dispose();view=null;
    views.filter(el => ['wire','compare'].includes(el.dataset.view)).forEach(el=>{el.disabled=true;});
    modelError = e.detail;
    if (selected === 'wire' || selected === 'compare') void select('diffuse');
    else help.textContent = modelError;
  });
  views.forEach(el=>el.onclick=()=>select(el.dataset.view));
  buttons.forEach((el,i)=>el.onclick=()=>load(i));
  picker.onchange = () => { if (picker.selectedIndex >= 0) void load(picker.selectedIndex); };
  get('[data-step="in"]').onclick=()=>view?.zoom(1.2);
  get('[data-step="out"]').onclick=()=>view?.zoom(1/1.2);
  get('[data-step="reset"]').onclick=()=>view?.reset();
  void load(initial.index);
  return () => {
    setExpanded(false, false);
    observe.disconnect();
    dispose(true);
  };
}
