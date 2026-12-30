import { hostedLink } from './community.mjs';
import { assertId } from '../model.mjs';
import { readDDS } from '../tools/dds.mjs';
import { createModelView, retireModelCanvas } from './mesh-view.mjs';
import { createMapInspector } from './map-inspector.mjs';
import { createComparison } from './comparison.mjs';
import { copyViewLink, setViewQuery } from './view-link.mjs';

const media = (ctx, id) => ctx.state.localPreviews?.find(item => item.id === id)?.subjects ?? [];
const subjectType = item => item.kind || 'model';
const groupNames = { scene: 'Scenes', model: 'Models', surface: 'Textures' };
function comparisonGroups(samples) {
  return Object.entries(groupNames).map(([kind, label]) => ({
    kind, label, indices: samples.flatMap((s, i) => subjectType(s) === kind ? [i] : [])
  })).filter(group => group.indices.length);
}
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
  if (map && /^(hd|hd-[2-8]|normal|original-[1-8])$/.test(map)) link.set('map', map);
  else if (params.get('view') === 'wire') link.set('view','wire');
  else if (split && /^(100|[1-9]?[0-9])$/.test(split)) link.set('split', split);
  return link;
}
function startView(samples) {
  const params = viewParams();
  const found = samples.findIndex(s => s.id === params.get('subject'));
  if (found < 0 && params.has('subject'))
    return { index:-1, mode:'compare', split:'50', missing:params.get('subject') };
  const index = Math.max(0,found);
  const item = samples[index];
  if (item.kind) return { index, mode:'compare', split:params.get('split') ?? '50' };
  const map = params.get('map');
  let mode = params.get('view') || 'compare';
  if (map === 'normal' && item.normal) mode = 'normal';
  if (map === 'hd') mode = 'diffuse';
  if (map?.startsWith('hd-') && item.layers?.[Number(map.slice(3)) - 2]) mode = map;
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
  const cls = 'pv-cover' + (hero ? ' cover' : '') + (subject?.kind === 'scene' ? ' pv-scene' : '');
  if (subject?.poster) return `<img class="${cls}" src="${ctx.esc(url(subject.poster))}" alt="">`;
  return `<div class="${cls} pv-plain" aria-hidden="true">${ctx.icon('layers')}</div>`;
}
function inventory(ctx, item) {
  const stats = ctx.state.localPreviews?.find(p => p.id === item.id)?.inventory;
  if (!stats) return '';
  const counts = [
    ['Textures', stats.textures], ['Static meshes', stats.meshes],
    ['Skinned meshes', stats.skinned], ['Shaders', stats.shaders]
  ];
  const gb = n => (n / 1e9).toFixed(1) + ' GB';
  return `<section class="pv-inventory">
    <header><div class="eyebrow">Local preview · ${number(stats.resources)} unique files</div>
    <h2>${gb(stats.installedBytes)} across ${number(stats.packs)} archives</h2>
    <p>${stats.transferBytes ? 'This preview transfers as '+gb(stats.transferBytes)+' before assembly. ' : ''}
      The planned release is estimated at ${item.approximateGB} GB. Peak installation space is still unknown.</p></header>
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
  const groups = comparisonGroups(samples);
  const active = samples[initial?.index] && subjectType(samples[initial.index]);
  const categories = groups.length < 2 ? '' : `<div class="pv-groups" role="group" aria-label="Comparison type">
    ${groups.map(({kind,label}) => `<button type="button" data-category="${kind}" aria-pressed="${kind === active}">${label}</button>`).join('')}
  </div>`;
  const nav = samples.map((s, i) => `<button type="button" class="pv-sample" data-sample="${i}"
      aria-pressed="${i === initial.index}" ${active && subjectType(s) !== active ? 'hidden' : ''}>
    ${s.poster ? `<img alt="" loading="lazy" decoding="async" src="${esc(url(s.poster))}">` : ''}<span>${esc(s.title)}</span></button>`).join('');
  return `<section class="pv wrap" data-preview>
    <div class="pv-head">
      <div><span class="eyebrow">${icon('image')} Client only · In development</span>
        <h1>${esc(item.title)}</h1>
        <div class="who">By ${esc(item.by)}${ctx.state.localPreviews?.some(p => p.id === item.id && p.inventory)
          ? '' : ' · Estimated release size of ' + item.approximateGB + ' GB'}</div>
      </div>
      ${shelfActions(ctx,item)}
    </div>
    ${samples.length ? `<div class="pv-main">
      <div class="pv-gallery">
        <div class="pv-bar">
          <select class="pv-select" aria-label="Choose a comparison">
            ${initial.missing ? '<option value="" disabled selected>Choose a comparison</option>' : ''}
            ${groups.map(({label,indices}) => `<optgroup label="${label}">
              ${indices.map(i => `<option value="${i}" ${i===initial.index?'selected':''}>${esc(samples[i].title)}</option>`).join('')}
            </optgroup>`).join('')}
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
          <canvas data-pair tabindex="0" hidden></canvas>
          <canvas data-model tabindex="0" aria-label="Rotate the model with arrow keys. Use plus and minus to zoom. Home resets the view."></canvas>
          <div class="pv-inspector" hidden></div>
          <div class="pv-split" hidden>
            <div class="pv-line"></div><div class="pv-handle"><b aria-hidden="true">↔</b></div>
            <input type="range" min="0" max="100" value="50" aria-label="Original and HD comparison">
          </div>
          <div class="pv-state" role="status"></div>
        </div>
        <div class="pv-footer">
          <div class="pv-instructions small" data-help></div>
          <div class="pv-controls" aria-label="Camera controls" hidden>
            <button type="button" aria-label="Zoom out" data-step="out">−</button>
            <button type="button" aria-label="Zoom in" data-step="in">+</button>
            <button type="button" data-step="reset">Reset</button>
          </div>
        </div>
        <div class="pv-materials pv-flex" role="group" aria-label="Choose a texture" hidden></div>
        <details class="pv-help">
          <summary>Controls</summary>
          <p>The left side shows the original. The right shows HD. Drag the divider or focus it and use the arrow keys. Home and End reveal either side.</p>
          <p>Tap or click the view first. Pinch, scroll or use + and − to zoom. Drag to move a picture or turn a model. Use two fingers or Shift and drag to pan a model.</p>
          <p>Use the arrow keys inside the view. Hold Shift to pan a model. Home resets the camera. Press S over a texture to sample pixels with the arrows. Esc ends sampling or releases the view.</p>
        </details>
      </div>
      <aside class="pv-side">
        <div class="eyebrow" data-position>Comparisons</div>
        <h2 data-name>${esc(samples[initial.index]?.title || 'Available here')}</h2>
        <div class="pv-data" aria-live="polite"></div>
        <p class="small pv-note" hidden></p>
        <label class="pv-alignment" hidden>
          <input type="checkbox" data-align checked>
          <span>Align landmark <small data-offset></small></span>
        </label>
        ${categories}
        <div class="pv-choose" role="group" aria-label="Choose a comparison">${nav}</div>
      </aside>
    </div>` : gallery ? `<section class="box">
      <h2>Compare the original and HD</h2>
      <p>Open the gallery in a separate tab. The preview files stay on this computer.</p>
      ${gallery}
    </section>` : '<p class="callout">No local comparisons are available here.</p>'}
    ${inventory(ctx,item)}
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
  const groups = comparisonGroups(samples);
  const categories = [...panel.querySelectorAll('[data-category]')];
  const lastInGroup = new Map(groups.map(group => [group.kind, group.indices[0]]));
  const picker = get('.pv-select'), expand = get('[data-expand]'), copy = get('[data-copy-view]');
  const pair = get('[data-pair]'), stage = get('.pv-stage');
  const align = get('[data-align]');
  align.onchange = () => view?.setAligned?.(align.checked);
  let current, task, view, selected = initial.mode;
  const split = get('.pv-split'), range = get('.pv-split input');
  range.value = initial.split;
  const materialsBar = get('.pv-materials');
  const main = get('.pv-main'), overlay = document.createElement('dialog');
  overlay.className = 'pv-overlay';
  overlay.setAttribute('aria-label','Expanded comparison');
  const compact = matchMedia('(max-width: 900px)');
  const groupBar = get('.pv-groups');
  function placeGroups() {
    if (!groupBar) return;
    // Keep the group switch and the picture together on single-column screens.
    const focused = groupBar.contains(document.activeElement) && document.activeElement;
    get(compact.matches ? '.pv-bar' : '.pv-choose').before(groupBar);
    if (focused) focused.focus({ preventScroll:true });
  }
  placeGroups();
  compact.addEventListener('change', placeGroups);
  function revealPicture() {
    if (overlay.open) return;
    const rect = stage.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight)
      stage.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }
  function choose(index) {
    load(index);
    revealPicture();
  }
  function revealSelection() {
    const button = picker.value === '' ? null : buttons[Number(picker.value)];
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
    const target = !pair.hidden ? pair : !model.hidden ? model : map.querySelector('.mi-port');
    if (restoreFocus) (open && target && !target.hidden ? target : expand).focus({ preventScroll:true });
  }
  expand.onclick = () => setExpanded(!overlay.open);
  overlay.oncancel = event => { event.preventDefault(); setExpanded(false); };

  function updateLink() {
    if (!current || !panel.isConnected || location.hash.split('?')[0] !== '#preview/' + item.id) return;
    const map = selected === 'diffuse' ? 'hd' : selected === 'normal' ? 'normal' :
      selected.startsWith('source-') ? 'original-' + (1+Number(selected.slice(7))) :
      selected.startsWith('hd-') ? selected : null;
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
  let modality = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
  const keys = () => { modality = 'keyboard'; hint(); };
  function hint() {
    if (!current) return;
    const text = selected === 'compare'
      ? { keyboard: 'Focus the divider and use ← → to compare · + and − zoom',
          touch: 'Slide to compare · Tap, then pinch to zoom',
          mouse: 'Drag the divider to compare · Click the view, then scroll to zoom' }
      : selected === 'wire'
        ? { keyboard:'Arrow keys rotate · Shift and arrows pan · + and − zoom',
            touch:'Tap, then drag to rotate · Pinch to zoom',
            mouse:'Drag to rotate · Shift-drag to pan · Click, then scroll to zoom' }
        : { keyboard:'S to sample · Arrow keys move one pixel · U for UVs',
            touch:'Tap the map to explore · Pinch to zoom · Tap a pixel to sample',
            mouse:'Point to sample · Click the map, then scroll to zoom' };
    if (help.textContent !== text[modality]) help.textContent = text[modality];
  }
  main.addEventListener('keydown', keys);
  main.addEventListener('pointerdown', e => {
    modality = e.pointerType === 'touch' ? 'touch' : 'mouse';
    hint();
  });
  function dispose(final = false) {
    task?.controller.abort();
    task = null;
    view = null;
    if (final) {
      retireModelCanvas(model);
      inspector.dispose();
    } else inspector.clear();
  }
  function line(label, original, hd) {
    const name = document.createElement('span'), left = document.createElement('span'), right = document.createElement('strong');
    name.textContent = label;
    left.textContent = original;
    right.textContent = hd;
    rows.append(name, left, right);
  }
  function inventoryRows(base, changed, originals, enhanced) {
    const sizes = maps => {
      const values = maps.map(t => t.width === t.height ? number(t.width)+'²' : size(t));
      return values.length > 1 && new Set(values).size === 1
        ? values.length + ' × ' + values[0] : values.join(', ');
    };
    rows.replaceChildren();
    line('', 'Original', 'HD');
    line('Triangles', number(base.faces), number(changed.faces));
    line('Vertices', number(base.vertices), number(changed.vertices));
    line('Texture', sizes(originals), sizes(enhanced));
  }

  // A direct map link reads just that DDS. UV outlines need one mesh. Only
  // the 3D comparison needs both meshes and all of their diffuse materials.
  function resource(job, file, decode) {
    if (!job.files.has(file)) {
      const promise = decode(file, job.controller.signal).catch(error => {
        job.files.delete(file);
        throw error;
      });
      job.files.set(file, promise);
    }
    return job.files.get(file);
  }
  async function prepareView(job) {
    const { subject, controller: { signal } } = job;
    if (subject.kind) {
      const pairView = await createComparison(pair, subject, { load: bytes, signal, onReset: centerSplit });
      if (signal.aborted) return pairView.dispose();
      pairView.setAligned(align.checked);
      rows.replaceChildren();
      if (subject.kind === 'surface') {
        line('', 'Original', 'HD');
        line('Pixels', ...pairView.sizes.map(size));
      }
      return pairView;
    }
    const textures = files => Promise.all(files.map(file => resource(job, file, picture)));
    const [parts, base, enhanced, originals] = await Promise.all([
      resource(job, subject.parts, shapes), resource(job, subject.referenceParts, shapes),
      textures(job.enhanced), textures(subject.originals)
    ]);
    signal.throwIfAborted();
    const materials = new Map();
    for (let i = 0; i < Math.max(originals.length, enhanced.length); i++)
      materials.set(String(i), { original: originals[i], hd: enhanced[i] });
    inventoryRows(geometry(base), geometry(parts), originals, enhanced);
    const modelView = await createModelView(model, parts, materials, {
      signal, referenceParts: base, camera: subject.camera, onReset: centerSplit
    });
    if (subject.zoom) modelView.zoom(subject.zoom);
    return modelView;
  }

  async function select(mode) {
    if (!task) return;
    const job = task, subject = current, serial = ++job.serial;
    const valid = () => job === task && serial === job.serial && panel.isConnected;
    selected = mode;
    updateLink();
    hint();
    const spatial = mode === 'compare' || mode === 'wire';
    const texture = !spatial && mode !== 'normal';
    const activeTab = texture ? 'diffuse' : mode;
    for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === activeTab));
    for (const button of materialsBar.children) button.setAttribute('aria-pressed', String(button.dataset.map === mode));
    materialsBar.hidden = !texture;
    split.hidden = get('.pv-controls').hidden = true;
    pair.hidden = !spatial || !subject.kind;
    model.hidden = !spatial || !!subject.kind;
    map.hidden = true;
    still.hidden = !spatial || !!view || !subject.poster || !!subject.kind;
    try {
      if (spatial) {
        if (!view) {
          waiting(subject.kind ? 'Loading both views…' : 'Loading the model…');
          job.prepared ??= prepareView(job).catch(error => { job.prepared = null; throw error; });
          const next = await job.prepared;
          if (!valid()) return;
          view = next;
        }
        still.hidden = true;
        view.setMode?.(mode);
        split.hidden = mode !== 'compare';
        if (!split.hidden) divide();
        get('.pv-controls').hidden = false;
      } else {
        waiting('Loading texture…');
        const normal = mode === 'normal', original = mode.startsWith('source-');
        const index = original ? Number(mode.slice(7)) : mode.startsWith('hd-') ? Number(mode.slice(3)) - 1 : 0;
        const file = normal ? subject.normal : original ? subject.originals[index] : job.enhanced[index];
        const image = await resource(job, file, picture);
        if (!valid()) return;
        const label = normal ? 'HD normal map' : materialsBar.querySelector('[aria-pressed="true"]').textContent;
        const mesh = original ? subject.referenceParts : subject.parts;
        map.hidden = false;
        inspector.show({ image, label: subject.title + ' · ' + label, kind: 'preview',
          loadParts: async () => (await resource(job, mesh, shapes)).filter(part => Number(part.texture) === index)
        });
      }
      waiting('');
    } catch (e) {
      if (!valid()) return;
      if (spatial) model.hidden = pair.hidden = true;
      waiting((e.message || 'Could not load this view.') + ' Select the view again to retry.');
    }
  }
  function load(index, mode = 'compare') {
    dispose();
    const subject = current = samples[index];
    task = { controller: new AbortController(), files: new Map(), subject, serial: 0,
      enhanced: [subject.hd, ...(subject.layers || [])] };
    const kind = subjectType(subject);
    const group = groups.find(entry => entry.kind === kind);
    stage.dataset.kind = kind;
    lastInGroup.set(kind, index);
    categories.forEach(el => el.setAttribute('aria-pressed', String(el.dataset.category === kind)));
    buttons.forEach((el, i) => {
      el.hidden = subjectType(samples[i]) !== kind;
      el.setAttribute('aria-pressed', String(index === i));
    });
    picker.value = String(index);
    copy.disabled = expand.disabled = false;
    const label = subject.kind === 'scene' ? 'In game' : subject.kind === 'surface' ? 'Surface' : '3D model';
    get('[data-position]').textContent = label + ' · ' + (group.indices.indexOf(index) + 1) + ' of ' + group.indices.length;
    get('[data-name]').textContent = subject.title;
    pair.setAttribute('aria-label', subject.title + '. Original on the left, HD on the right. Arrow keys pan, plus and minus zoom.');
    const note = get('.pv-note');
    note.textContent = subject.note || '';
    note.hidden = !subject.note;
    align.checked = true;
    get('.pv-alignment').hidden = !subject.hdOffsetY;
    get('[data-offset]').textContent = subject.hdOffsetY
      ? 'HD view ' + Math.abs(subject.hdOffsetY) + ' px ' + (subject.hdOffsetY > 0 ? 'up' : 'down') : '';
    rows.replaceChildren();
    materialsBar.replaceChildren();
    for (const button of views) {
      const key = button.dataset.view;
      button.hidden = (key !== 'compare' && !!subject.kind) || (key === 'normal' && !subject.normal);
      button.disabled = button.hidden;
    }
    if (subject.poster && !subject.kind) still.src = url(subject.poster);
    else still.removeAttribute('src');
    if (!subject.kind) {
      const add = (files, prefix, key) => files.forEach((_, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.map = key === 'hd' ? (i ? 'hd-' + (i + 1) : 'diffuse') : 'source-' + i;
        button.textContent = prefix + (files.length > 1 ? ' ' + (i + 1) : '');
        button.onclick = () => select(button.dataset.map);
        materialsBar.append(button);
      });
      add(task.enhanced, 'HD texture', 'hd');
      add(subject.originals, 'Original texture', 'source');
    }
    revealSelection();
    void select(mode);
  }
  model.addEventListener('modelviewerror', e => {
    if (!task || current.kind) return;
    view?.dispose();
    task.prepared = view = null;
    if (['wire', 'compare'].includes(selected)) {
      split.hidden = get('.pv-controls').hidden = true;
      model.hidden = true;
      waiting(e.detail + ' Retry the model or choose Texture.');
    }
  });
  views.forEach(el => el.onclick = () => select(el.dataset.view));
  categories.forEach(el => el.onclick = () => {
    const i = lastInGroup.get(el.dataset.category);
    if (current !== samples[i]) choose(i);
  });
  buttons.forEach((el, i) => el.onclick = () => choose(i));
  picker.onchange = () => { if (picker.value !== '') choose(Number(picker.value)); };
  get('[data-step="in"]').onclick = () => view?.zoom(1.2);
  get('[data-step="out"]').onclick = () => view?.zoom(1/1.2);
  get('[data-step="reset"]').onclick = () => view?.reset();
  if (initial.missing) {
    model.hidden = true;
    views.forEach(el => { el.hidden = true; });
    copy.disabled = expand.disabled = true;
    waiting('“' + initial.missing + '” is unavailable in this gallery. Choose a comparison to open it.');
  } else load(initial.index, initial.mode);
  return () => {
    compact.removeEventListener('change', placeGroups);
    setExpanded(false, false);
    observe.disconnect();
    dispose(true);
  };
}
