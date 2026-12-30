import { readDDS } from '../tools/dds.mjs';
import { cabinObstacles } from './cabin-floor.mjs';
import { bindShipRepaint, paintableZone } from './ship-repaint.mjs';
import { createMapInspector } from './map-inspector.mjs';
import { setViewQuery, copyViewLink } from './view-link.mjs';
import { bindShipInput } from './ship-input.mjs';

const exterior = [['bow','Front'],['side','Side'],['stern','Engines'],['top','Top'],['belly','Underside']];
const interior = props => [
  ['ramp','Ramp'], ['bridge','Cockpit'], ['pilot',props ? 'Pilot seat' : 'Pilot view'], ['aft','Aft cabin'],
  ...(props ? [['terminal','Terminal']] : [])
];
const modes = [['exterior','Exterior'],['interior','Interior'],['textures','Textures']];
const tips = {
  exterior: 'Tap or click to explore · Drag to orbit · Pinch or scroll to zoom · Esc to exit',
  interior: 'Tap or click to explore · Drag to look around · Move with WASD or the direction pad · Esc to exit',
  textures: 'Scroll to zoom · Drag to pan · Select UVs to see the mesh on the texture'
};
const url = key => 'preview-media/' + encodeURIComponent(key);
const count = value => value.toLocaleString('en-US');
// Three 16-bit indices take six bytes, exactly eight Base64 characters.
const faces = mesh => mesh?.parts.reduce((n, p) => n + p.i.length / 8, 0) || 0;
const labels = new Map([
  ['collar.dds','Collar'], ['console.dds','Console'], ['hull.dds','Hull'],
  ['interior.dds','Interior panels'], ['recess.dds','Recess'],
  ['yt1300_cockpitchair_s01.dds','Pilot chair'],
  ['frn_all_data_terminal_wall_s2_base.dds','Terminal housing'],
  ['frn_all_data_terminal_wall_s2_scr.dds','Terminal screen']
]);

export function localShip(ctx, feature) {
  const model = ctx.state.localShip;
  if (model && model.id === feature.id && model.kit === feature.delivery?.kit) return model;
}

export function shipPoster(ctx, feature, hero = false) {
  const info = localShip(ctx, feature);
  if (!info) return '';
  const file = info.posters?.hull;
  const src = file ? `src="${ctx.esc(url(file))}"` : 'data-ship-cover';
  return `<img class="ship-cover${hero ? ' cover' : ''}" alt="" ${src}>`;
}

function buttons(items, attr) {
  return items.map(([value,title],i)=>`<button type="button" data-${attr}="${value}" aria-pressed="${i===0}">${title}</button>`).join('');
}

// Render the FLR triangles and POB barriers in the same frame as walking.
// The ship's nose points up and the heading turns with the camera.
function deckPlan(info) {
  const floor = info.floor.map(face => {
    const [x,y,z,b,u,c,d,v,e] = face.map(Number);
    const fill = y !== u || y !== v ? '#c18e42' : y > 0 ? '#6a6051' : '#443f36';
    return `<polygon points="${x},${-z} ${b},${-c} ${d},${-e}" fill="${fill}" stroke="${fill}" stroke-width=".04"/>`;
  });
  const walls = cabinObstacles(info).map(box => {
    const [x,,z,x1,,z1] = box.map(Number);
    return `<rect x="${x}" y="${-z1}" width="${x1-x}" height="${z1-z}" fill="#d2caba"/>`;
  });
  return `<div class="ship-plan" role="img" aria-label="Deck plan. Cockpit at the top, ramp in gold. The arrow shows your position and heading." hidden>
    Cockpit
    <svg viewBox="-2.85 -6.6 5.7 13.2" aria-hidden="true">
      ${floor.join('')}${walls.join('')}
      <g data-heading>
        <circle r=".55" fill="#0d0d0c" stroke="#fff4d7" stroke-width=".07"/>
        <path d="M0 -.54 .39 .32 0 .16 -.39 .32Z" fill="#ffcf71"/>
      </g>
    </svg>
    Aft
  </div>`;
}

export function shipInspector(ctx, feature) {
  const info = localShip(ctx, feature);
  if (!info) return '';
  const { esc, icon } = ctx;
  const poster = info.posters?.hull;
  return `<section class="ship" data-ship aria-label="3D ship viewer">
    <div class="ship-bar">
      <div role="group" class="ship-tabs" aria-label="View the ship">${buttons(modes,'zone')}</div>
      <div class="ship-options">
        <label class="ship-detail"><span>Hull</span>
          <select aria-label="Hull detail"><option value="near">High detail</option><option value="far">Low detail</option>
          <option value="compare">Compare detail</option></select>
        </label>
        <button type="button" data-plan aria-pressed="false" hidden>${icon('layers')} Deck plan</button>
        <button type="button" data-wire aria-pressed="false">${icon('grid')} Wireframe</button>
        <button type="button" data-back-model hidden>${icon('back')} <span>Back to model</span></button>
        <button type="button" data-view-link aria-label="Copy view link" title="Copy a link to this viewpoint or texture. Repaints stay private." disabled>${icon('link')}</button>
        <button type="button" data-expand aria-label="Expand viewer" title="Expand viewer" aria-pressed="false">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/></svg>
        </button>
      </div>
    </div>
    <div class="ship-recovery" hidden>
      <span role="status"></span>
      <button type="button" data-retry-ship>Retry missing files</button>
    </div>
    <div class="ship-stage">
      <canvas class="ship-scene" tabindex="0" aria-label="Interactive ship model. Tap, click or press Enter to activate zoom. Escape releases it. Drag or use arrow keys to turn. Shift and drag to pan. Plus and minus zoom. Home resets the camera. Move inside with WASD." hidden></canvas>
      <img class="ship-still" alt="" ${poster ? `src="${esc(url(poster))}"` : 'hidden'}>
      <div class="ship-pick-help" role="status" hidden></div>
      <div class="ship-load" role="status">Loading the ship…</div>
      <div class="ship-comparison" hidden>
        <span>Low detail</span><span>High detail</span>
        <div class="ship-seam"><b aria-hidden="true">↔</b></div>
        <input type="range" min="0" max="100" value="50" aria-label="Compare hull detail">
      </div>
      ${deckPlan(info)}
      <div class="ship-walk" role="group" aria-label="Move through the cabin" hidden>
        <button data-move="forward" aria-label="Move forward">↑</button>
        <button data-move="left" aria-label="Step left">←</button>
        <button data-move="back" aria-label="Move back">↓</button>
        <button data-move="right" aria-label="Step right">→</button>
      </div>
      <div class="ship-zoom" role="group" aria-label="Camera controls" hidden>
        <button type="button" data-step="out" aria-label="Zoom out">−</button>
        <button type="button" data-step="in" aria-label="Zoom in">+</button>
        <button type="button" data-step="home">Reset</button>
      </div>
      <div class="ship-textures" hidden>
        <div class="ship-map"></div>
        <div class="ship-picker">
          <div class="eyebrow">Texture maps</div>
          <div class="ship-swatches" role="group" aria-label="Choose a texture"></div>
          <p class="ship-map-info"></p>
          <div data-repaint-picker hidden></div>
          <div class="ship-guide" hidden>
            <button type="button" data-uv-guide>${icon('download')} UV guide <small>PNG</small></button>
            <span role="status" data-uv-info></span>
          </div>
        </div>
      </div>
    </div>
    <div class="ship-deck">
      <div class="ship-angles" role="group" aria-label="Exterior viewpoints">${buttons(exterior,'camera')}</div>
      <div class="ship-angles" role="group" aria-label="Interior viewpoints" hidden>${buttons(interior(info.props),'camera')}</div>
      <div data-repaint-view hidden></div>
      <div class="ship-readout">
        <button data-pick type="button" aria-pressed="false" title="Pick a surface to locate it on the texture" hidden>
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="8"/><path d="M12 1v7m0 8v7M1 12h7m8 0h7"/></svg>
          Pick texture
        </button>
        <span class="ship-stats"></span>
      </div>
    </div>
    <div class="ship-hint" aria-live="polite">${tips.exterior}</div>
  </section>
  <div class="ship-credit">
    <span>3D assets by ${esc(feature.by)}${info.props ? ' · Chair and terminal from local game files' : ''}</span>
    <span class="ship-links">
      <a href="${esc(feature.source)}/tree/${esc(info.kit)}/art" rel="noreferrer noopener" target="_blank">Source artwork ${icon('next')}</a>
      <a href="${esc(feature.source)}/blob/${esc(info.kit)}/LICENSE" rel="noreferrer noopener" target="_blank">Noncommercial license ${icon('next')}</a>
    </span>
  </div>`;
}

async function read(file, signal) {
  const res = await fetch(url(file), { signal, credentials:'same-origin', redirect:'error', cache:'no-store' });
  if (!res.ok) throw new Error('Reload to reconnect to the private gallery.');
  return file.endsWith('.json') ? res.json() : readDDS(await res.arrayBuffer());
}

// The gallery host serves immutable, digest-addressed files. Keep successful
// reads for this viewer only, so a retry requests just the missing files.
async function media(info, signal, ready, cover = false) {
  const failed = new Set();
  async function get(file, label) {
    if (!ready.has(file)) {
      try {
        const value = await read(file, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        if (!signal.aborted) ready.set(file, value);
      } catch {
        if (!signal.aborted) failed.add(label);
      }
    }
    return ready.get(file);
  }
  const engine = import('./ship-render.mjs').catch(() => null);
  const labels = { near: 'high detail hull', far: 'low detail hull', cabin: 'cabin' };
  const entries = Object.entries(info.models).filter(([key]) => !cover || key === 'near');
  const shapes = await Promise.all(entries.map(async ([key, file]) => [key, await get(file, labels[key])]));
  signal.throwIfAborted();
  const used = cover && new Set(shapes[0]?.[1]?.parts.map(p => p.material));
  const needed = new Map(info.materials.flatMap((m, i) =>
    !cover || used.has(i) || m.texture === 'hull.dds' ? [[m.map, m.texture]] : []));
  const maps = await Promise.all([...needed].map(async ([file, name]) => [file, await get(file, name)]));
  signal.throwIfAborted();
  const textures = new Map(maps.filter(([, image]) => image));
  const models = {};
  for (const [key, mesh] of shapes) {
    if (mesh?.parts?.length && mesh.parts.every(p => textures.has(info.materials[p.material]?.map))) {
      models[key] = mesh;
    } else failed.add(labels[key]);
  }
  const renderer = await engine;
  if (!renderer) failed.add('3D renderer');
  return { models, textures, engine: renderer, failed: [...failed] };
}

async function renderCover(info, signal) {
  const data = await media(info, signal, new Map(), true);
  signal.throwIfAborted();
  if (data.engine && data.models.near) {
    const controller = new AbortController();
    try {
      const canvas = document.createElement('canvas');
      const ignore = () => {};
      const scene = data.engine.createShipView(canvas, info, data, controller.signal, ignore, ignore);
      const image = scene.cover();
      if (image) return image;
    } catch {
      // A browser without WebGL can still show the actual hull atlas.
    } finally { controller.abort(); }
  }
  const canvas = document.createElement('canvas');
  const map = info.materials.find(m => m.texture === 'hull.dds').map;
  const levels = data.textures.get(map).levels;
  draw(canvas, levels.find(level => level.width <= 512) || levels.at(-1));
  return canvas.toDataURL('image/webp', .9);
}

// A shelf and a detail card can request the same fallback during a redraw.
// Drop detached consumers before doing more decoding or creating a context.
const covers = new WeakMap();
export function bindShipPosters({ root, state }) {
  const info = state.localShip;
  const images = [...root.querySelectorAll('[data-ship-cover]')].filter(i => i.isConnected);
  if (!images.length || !info) return;
  let job = covers.get(info);
  if (job?.url) {
    for (const image of images) image.src = job.url;
    return;
  }
  if (job) {
    for (const image of images) job.images.add(image);
    return;
  }
  const controller = new AbortController();
  job = { images: new Set(images) };
  covers.set(info, job);
  const observer = new MutationObserver(() => {
    for (const image of job.images) if (!image.isConnected) job.images.delete(image);
    if (!job.images.size) {
      observer.disconnect();
      if (covers.get(info) === job) covers.delete(info);
      controller.abort();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  renderCover(info, controller.signal).then(url => {
    if (controller.signal.aborted) return;
    for (const image of job.images) if (image.isConnected) image.src = url;
    covers.set(info, { url });
  }).catch(() => {
    if (covers.get(info) === job) covers.delete(info);
    for (const image of job.images) if (image.isConnected) image.alt = 'Local ship cover unavailable';
  }).finally(() => {
    observer.disconnect();
    job.images.clear();
  });
}

function draw(canvas, level) {
  const { width, height, pixels } = level;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width,height);
  image.data.set(pixels);
  // A specular channel is independent of diffuse color in these materials.
  for (let i=3; i<image.data.length; i+=4) image.data[i] = 255;
  context.putImageData(image,0,0);
}

const textureId = name => (labels.get(name) || name).toLowerCase().replace(/[^a-z0-9]+/g,'-');

// Keep the same allowed viewpoints when opening the private gallery from
// the local manager. A copied link never includes a local path or filename.
export function shipViewParams() {
  const input = new URLSearchParams(location.hash.split('?')[1]);
  const params = new URLSearchParams();
  const view = input.get('view'), map = input.get('map');
  const detail = input.get('detail'), split = input.get('split');
  const cabin = interior(true).some(([id])=>id === view);
  const texture = [...labels.keys()].some(name=>textureId(name) === map);
  if (texture) params.set('map',map);
  else if (cabin || exterior.some(([id])=>id === view)) params.set('view',view);
  if (!cabin || texture) {
    if (detail === 'far' || detail === 'compare') params.set('detail',detail);
    if (!texture && detail === 'compare' && /^(?:100|[1-9]?\d)$/.test(split)) params.set('split',split);
  } else if (input.get('plan') === '1') params.set('plan','1');
  if (!texture && input.get('wire') === '1') params.set('wire','1');
  if (!texture && input.get('pick') === '1') params.set('pick','1');
  return params;
}

function setupTextures(root, info, data, scene, signal, renderSignal, changed) {
  const { textures, models } = data;
  const holder = root.querySelector('.ship-swatches');
  const caption = root.querySelector('.ship-map-info');
  const backLabel = root.querySelector('[data-back-model] span');
  const inspector = createMapInspector(root.querySelector('.ship-map'), {signal});
  const maps = [...new Map(info.materials.map(m=>[m.map,m.texture]))].filter(([file]) => textures.has(file));
  maps.sort(([,a],[,b])=>Number(b==='hull.dds')-Number(a==='hull.dds'));
  let selected = maps[0], far = false, point, destination;
  // Picking a surface retains the exact camera. Choosing a swatch or opening a
  // texture link instead offers a viewpoint that shows the material.
  const viewpoints = {
    'console.dds': ['pilot','Show cockpit'],
    'interior.dds': ['ramp','Show cabin'],
    'yt1300_cockpitchair_s01.dds': ['bridge','Show pilot chair'],
    'frn_all_data_terminal_wall_s2_base.dds': ['terminal','Show terminal'],
    'frn_all_data_terminal_wall_s2_scr.dds': ['terminal','Show terminal'],
    'collar.dds': ['stern','Show engines'],
    'recess.dds': ['stern','Show engines'],
    'hull.dds': ['bow','Show hull']
  };
  const mapView = root.querySelector('.ship-textures');
  const uvButton = root.querySelector('[data-uv-guide]');
  const uvNote = root.querySelector('[data-uv-info]');
  uvButton.onclick = async () => {
    const [file,name] = selected;
    if (!paintableZone(name) || uvButton.disabled) return;
    const original = textures.get(file);
    const image = repaint.current(file);
    const stem = name.replace(/\.dds$/i,'');
    const size = image.width;
    uvButton.disabled = true;
    try {
      const png = await inspector.uvTemplate();
      if (signal.aborted || selected[0] !== file || mapView.hidden) return;
      const a = document.createElement('a');
      const url = URL.createObjectURL(png);
      a.href = url;
      a.download = stem + (name === 'hull.dds' && far ? '-low' : '') + '-uv-' + size + '.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      uvNote.textContent = 'Transparent guide · ' + size + ' × ' + size +
        (original.width !== size ? ' · Repaint size' : '') + '. Hide the lines and flatten onto an opaque layer before saving your PNG.';
    } catch (error) {
      if (!signal.aborted && selected[0] === file)
        uvNote.textContent = error.message || 'Cannot draw the UV guide for this map.';
    } finally {
      uvButton.disabled = false;
    }
  };
  const repaint = bindShipRepaint({
    root, info, textures, scene, signal: renderSignal,
    available: file => Object.values(models).some(mesh =>
      mesh.parts.some(part => info.materials[part.material]?.map === file)),
    onChange(file) {
      if (signal.aborted || file !== selected[0]) return;
      if (mapView.hidden) inspector.clear();
      else show();
    }
  });
  function show() {
    const [file,name] = selected;
    const current = repaint.current(file);
    const original = current === textures.get(file);
    const hull = far ? models.far : models.near;
    const matches = part => info.materials[part.material].map === file;
    const body = hull?.parts.filter(matches) || [];
    const parts = body.concat(models.cabin?.parts.filter(matches) || []);
    const title = labels.get(name) || name;
    uvButton.parentElement.hidden = !paintableZone(name) || !parts.length;
    uvNote.textContent = '';
    uvButton.title = 'Download the outlines for ' + title + ' on a transparent layer, without the texture';
    const hint = body.length ? (far ? ' · Low detail' : ' · High detail') : '';
    caption.textContent = name + hint + (original ? '' : ' · My repaint');
    if (point) caption.textContent += ' · Picked pixel ' +
      Math.floor(point[0] * current.width) + ', ' + Math.floor(point[1] * current.height);
    inspector.show({image: current, label: title+' texture', parts, kind:'ship', point});
    for (const child of holder.children) child.setAttribute('aria-pressed',String(child.dataset.texture === textureId(name)));
  }
  function choose(pair, uv, locate) {
    point = uv;
    const candidate = locate && viewpoints[pair[1]];
    const next = candidate && (exterior.some(([key]) => key === candidate[0])
      ? models.near || models.far : models.cabin) ? candidate : null;
    destination = next?.[0];
    backLabel.textContent = next?.[1] || 'Back to model';
    selected = pair;
    repaint.select(pair[0]);
    show();
  }
  for (const pair of maps) {
    const [file,name] = pair;
    const image = textures.get(file);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.texture = textureId(name);
    const thumb = document.createElement('canvas');
    thumb.setAttribute('aria-hidden','true');
    draw(thumb, image.levels.find(m=>m.width<=64) ?? image.levels.at(-1));
    button.append(thumb, labels.get(name) || name);
    button.onclick = () => { choose(pair, null, true); changed(); };
    holder.append(button);
  }
  return {
    id: () => textureId(selected[1]),
    low: () => far,
    destination: () => destination,
    open(id, distant, hit) {
      far = !models.near || (!!models.far && (hit ? hit.low : distant));
      const pair = maps.find(([file,name])=>hit ? hit.file === file : textureId(name) === id);
      choose(pair || selected,hit?.uv,!!id);
    }
  };
}

export function bindShip(ctx, feature, ready = new Map(), restored = null) {
  const root = ctx.root.querySelector('[data-ship]'), info = localShip(ctx,feature);
  if (!root || !info) return;
  const controller = new AbortController(), { signal } = controller;
  const pristine = root.cloneNode(true);
  let disposeNext;
  const one = selector => root.querySelector(selector);
  const many = selector => [...root.querySelectorAll(selector)];
  const canvas = one('.ship-scene'), still = one('.ship-still'), status = one('.ship-load');
  const choices = many('[data-zone]'), groups = many('.ship-angles');
  const plan = one('.ship-plan'), planToggle = one('[data-plan]'), heading = one('[data-heading]');
  function position([x,,z], yaw) {
    if (!plan.hidden) heading.setAttribute('transform', 'translate('+x+' '+(-z)+') rotate('+(yaw*180/Math.PI)+')');
  }
  const detail = one('.ship-detail select'), wire = one('[data-wire]'), expand = one('[data-expand]');
  const compare = one('.ship-comparison'), range = one('.ship-comparison input'), handle = one('.ship-seam');
  const toggle = (list, selected) => list.forEach(button=>button.setAttribute('aria-pressed', String(button === selected)));
  const selected = { exterior:'bow', interior:'ramp' };
  const active = { ...selected };
  const rendering = new AbortController();
  signal.addEventListener('abort', () => rendering.abort(), { once: true });
  let texturePanel, scene, counts, zone = 'exterior', error = '';
  let parts;
  const link = one('[data-view-link]');
  const params = shipViewParams();
  const pick = one('[data-pick]'), how = one('.ship-pick-help');
  const back = one('[data-back-model]');
  let picking = false, origin, returnZone = 'exterior';
  function pickMode(enabled) {
    picking = enabled;
    origin = null;
    root.classList.toggle('is-picking', enabled);
    pick.setAttribute('aria-pressed',String(enabled));
    how.hidden = !enabled;
    how.textContent = enabled ? 'Select a surface or press Enter for the center. Esc cancels.' : '';
  }
  function inspect(x,y) {
    if (!picking || !scene || zone === 'textures') return;
    const hit = scene.surfaceAt(x,y);
    if (!hit) {
      how.textContent = 'No surface here. Try another part of the ship or press Esc.';
      return;
    }
    display('textures', null, hit);
    one('.mi-port').focus({ preventScroll:true });
  }
  pick.onclick = () => {
    pickMode(!picking);
    canvas.focus({preventScroll:true});
  };
  back.onclick = () => {
    const name = texturePanel.destination();
    const next = name ? (exterior.some(([id]) => name === id) ? 'exterior' : 'interior') : returnZone;
    if (name) {
      scene.enter(next === 'interior');
      scene.visit(name);
      selected[next] = active[next] = name;
    }
    display(next);
    canvas.focus({preventScroll:true});
  };
  canvas.addEventListener('pointerdown', event => {
    if (!picking) return;
    origin = event.isPrimary && event.button === 0 ? [event.clientX,event.clientY] : null;
  }, { signal });
  canvas.addEventListener('pointermove', event => {
    if (origin && Math.hypot(event.clientX-origin[0],event.clientY-origin[1]) > 5) origin = null;
  }, { signal });
  canvas.addEventListener('pointercancel', () => { origin = null; }, { signal });
  canvas.addEventListener('click', event => {
    if (!origin || !picking) return;
    origin = null;
    const r = canvas.getBoundingClientRect();
    inspect((event.clientX-r.left) / r.width,(event.clientY-r.top) / r.height);
  }, { signal });
  root.addEventListener('keydown', event => {
    if (!picking || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      pickMode(false);
    } else if (event.key === 'Enter' && event.target === canvas) {
      event.preventDefault();
      inspect(.5,.5);
    }
  }, {signal});

  // A link points to an authored viewpoint or map. Free camera movement
  // and the user's files stay in this tab.
  function viewQuery() {
    const name = selected[zone];
    return {
      view: name && name !== 'bow' ? name : null,
      map: zone === 'textures' ? texturePanel?.id() : null,
      pick: null,
      detail: zone === 'textures' ? (texturePanel.low() ? 'far' : null)
        : zone === 'exterior' && detail.value !== 'near' ? detail.value : null,
      split: zone === 'exterior' && detail.value === 'compare' && range.value !== '50' ? range.value : null,
      plan: zone === 'interior' && planToggle.getAttribute('aria-pressed') === 'true' ? '1' : null,
      wire: zone !== 'textures' && wire.getAttribute('aria-pressed') === 'true' ? '1' : null
    };
  }
  function persist() {
    if (!signal.aborted && root.isConnected && location.hash.split('?')[0] === '#feature/' + feature.id)
      setViewQuery(viewQuery());
  }
  link.onclick = () => {
    const query = new URLSearchParams(Object.entries(viewQuery()).filter(([,v])=>v != null));
    const href = new URL(location.pathname, location.origin);
    href.hash = 'feature/'+feature.id+(query.size ? '?'+query : '');
    copyViewLink(ctx,link,href.href);
  };
  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  function updateStats() {
    if (!counts) return;
    one('.ship-stats').textContent = zone === 'textures' ? counts.maps+' maps' :
      zone === 'interior' ? count(counts.cabin)+' triangles · '+info.lights.length+' lights' :
      detail.value === 'compare' ? count(counts.far)+' vs '+count(counts.near)+' triangles' :
      count(counts[detail.value])+' triangles';
  }
  function divide() {
    const fraction = range.valueAsNumber/100;
    range.setAttribute('aria-valuetext',range.value+'% low detail, '+(100-range.valueAsNumber)+'% high detail');
    compare.style.setProperty('--split',range.value+'%');
    compare.firstElementChild.hidden = fraction < .16;
    compare.children[1].hidden = fraction > .84;
    scene?.detail(detail.value, fraction);
  }
  function mark(name) {
    for (const group of groups) toggle([...group.children],group.querySelector('[data-camera="'+name+'"]'));
  }
  function display(next, mapId = null, hit = null) {
    if (next === 'textures' && !texturePanel) return;
    pickMode(false);
    const changed = zone !== next;
    if (changed && next === 'textures') returnZone = zone;
    zone = next;
    const maps = zone === 'textures', cabin = zone === 'interior';
    toggle(choices, one('[data-zone="'+zone+'"]'));
    root.dataset.zone = zone;
    const interactive = scene && (cabin ? parts.cabin : parts.near || parts.far);
    groups[0].hidden = zone !== 'exterior' || !interactive;
    groups[1].hidden = !cabin || !interactive;
    one('.ship-detail').hidden = groups[0].hidden;
    one('.ship-textures').hidden = !maps;
    if (changed && maps) texturePanel.open(mapId, detail.value === 'far', hit);
    pick.hidden = maps || !interactive;
    back.hidden = !maps || !scene;
    one('.ship-walk').hidden = planToggle.hidden = groups[1].hidden;
    plan.hidden = planToggle.hidden || planToggle.getAttribute('aria-pressed') !== 'true';
    one('.ship-zoom').hidden = wire.hidden = canvas.hidden = maps || !interactive;
    compare.hidden = groups[0].hidden || detail.value !== 'compare';
    one('.ship-hint').textContent = tips[zone];
    const poster = info.posters?.[cabin ? 'cabin' : 'hull'];
    still.hidden = maps || !!interactive || !poster;
    if (!still.hidden) still.src = url(poster);
    message(maps || interactive ? '' : error);
    scene?.show(!maps && !!interactive);
    if (!maps && interactive) {
      if (changed) {
        scene.enter(cabin);
        mark(active[zone]);
      }
      divide();
    }
    updateStats();
    if (texturePanel) persist();
  }
  // A native modal keeps search shortcuts and keyboard focus inside the
  // viewer. Move the same canvas so expansion preserves the current pose.
  const overlay = document.createElement('dialog');
  overlay.className = 'ship-overlay';
  overlay.setAttribute('aria-label','Expanded ship viewer');
  function setExpanded(open) {
    if (open === overlay.open) return;
    if (open) {
      root.after(overlay);
      overlay.append(root);
      overlay.showModal();
    } else {
      overlay.close();
      overlay.before(root);
      overlay.remove();
    }
    root.classList.toggle('is-expanded',open);
    expand.title = open ? 'Exit expanded view' : 'Expand viewer';
    expand.setAttribute('aria-label',expand.title);
    expand.setAttribute('aria-pressed',String(open));
    (open && !canvas.hidden ? canvas : expand).focus({ preventScroll:true });
  }
  expand.onclick = () => setExpanded(!overlay.open);
  overlay.oncancel = e => { e.preventDefault(); setExpanded(false); };
  signal.addEventListener('abort', () => setExpanded(false), { once:true });
  function failure(text) {
    rendering.abort();
    scene = null;
    error = text;
    display(zone);
  }
  for (const button of choices) {
    button.disabled = true;
    button.onclick = () => {
      display(button.dataset.zone);
      if (!canvas.hidden) canvas.focus({preventScroll:true});
    };
  }
  for (const button of many('[data-camera]')) {
    button.onclick = () => {
      const name = button.dataset.camera;
      selected[zone] = active[zone] = name;
      scene.visit(name);
      mark(name);
      persist();
      canvas.focus({preventScroll:true});
    };
  }
  planToggle.onclick = () => {
    planToggle.setAttribute('aria-pressed',String(plan.hidden));
    display(zone);
    canvas.focus({ preventScroll:true });
  };
  wire.onclick = () => {
    const enabled = wire.getAttribute('aria-pressed') !== 'true';
    wire.setAttribute('aria-pressed',String(enabled));
    scene.wireframe(enabled);
    persist();
    canvas.focus({ preventScroll:true });
  };
  detail.onchange = () => { range.value = '50'; display(zone); };
  range.oninput = divide;
  range.onchange = persist;
  handle.onlostpointercapture = persist;
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    range.focus({preventScroll:true});
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const box = compare.getBoundingClientRect();
    range.value = Math.round((event.clientX - box.left)*100/box.width);
    divide();
  };
  handle.ondblclick = () => { range.value = '50'; divide(); persist(); };
  const reset = () => {
    range.value = '50'; divide();
    scene?.reset();
    mark(active[zone] = selected[zone]);
    persist();
  };
  one('[data-step="home"]').onclick = reset;
  one('[data-step="in"]').onclick = () => scene?.zoom(1.23);
  one('[data-step="out"]').onclick = () => scene?.zoom(1/1.23);

  async function init() {
    const { models, textures, engine, failed } = restored || await media(info, signal, ready);
    if (signal.aborted) return;
    parts = models;
    const hull = !!(models.near || models.far);
    const available = { exterior: hull, interior: !!models.cabin, textures: textures.size > 0 };
    if (failed.length) {
      const recovery = one('.ship-recovery');
      const summary = recovery.querySelector('span'), retry = one('[data-retry-ship]');
      summary.textContent = 'Unavailable · ' + failed.join(', ');
      recovery.hidden = false;
      retry.onclick = async () => {
        retry.disabled = true;
        summary.textContent = 'Retrying ' + failed.join(', ') + '…';
        try {
          const next = await media(info, signal, ready);
          if (signal.aborted || !root.isConnected) return;
          if (next.failed.length >= failed.length) {
            summary.textContent = 'Still unavailable · ' + failed.join(', ');
            return;
          }
          if (!one('[data-repaint-view]').hidden &&
              !window.confirm('Apply the recovered files and reset this view? Save your repaint first to keep it.')) {
            summary.textContent = 'Files recovered. Retry when you are ready to reset the view.';
            return;
          }
          controller.abort();
          root.replaceWith(pristine);
          disposeNext = bindShip(ctx, feature, ready, next);
          pristine.querySelector('[data-zone]:not(:disabled)')?.focus({ preventScroll: true });
        } catch {
          if (!signal.aborted) summary.textContent = 'Retry interrupted. Your current view is unchanged.';
        } finally {
          if (!signal.aborted) retry.disabled = false;
        }
      };
    }
    counts = { near:faces(models.near), far:faces(models.far), cabin:faces(models.cabin), maps:textures.size };
    if (engine && (hull || models.cabin)) {
      try {
        canvas.hidden = false;
        const moved = () => {
          if (active[zone]) mark(active[zone] = '');
        };
        scene = engine.createShipView(canvas, info, { models,textures }, rendering.signal, moved, failure, position);
        bindShipInput(canvas, root, { ...scene, reset }, rendering.signal);
      } catch (e) {
        rendering.abort();
        scene = null;
        error = e.message || 'This browser could not open the 3D view.';
      }
    } else error = 'The 3D view is unavailable. Retry the missing files.';
    if (available.textures) texturePanel = setupTextures(root,info,{models,textures},scene,signal,rendering.signal,persist);
    choices.forEach(button=>{ button.disabled = !available[button.dataset.zone]; });
    if (!hull && !models.cabin && !available.textures) {
      message(error);
      return;
    }
    for (const option of detail.options) option.disabled = option.value === 'compare'
      ? !models.far || !models.near : !models[option.value];
    link.disabled = false;
    const preset = params.get('view');
    const toCabin = interior(info.props).some(([id]) => id === preset);
    const start = models.cabin && (toCabin || !hull) ? 'interior' : 'exterior';
    returnZone = start;
    if (toCabin && models.cabin || hull && exterior.some(([id]) => id === preset)) {
      selected[start] = active[start] = preset;
      scene?.visit(preset);
      mark(preset);
    }
    if (params.has('detail')) detail.value = params.get('detail');
    if (detail.selectedOptions[0]?.disabled) detail.value = models.near ? 'near' : 'far';
    if (params.has('split')) range.value = params.get('split');
    if (params.get('wire') === '1') {
      wire.setAttribute('aria-pressed','true');
      scene?.wireframe(true);
    }
    if (params.get('plan') === '1') planToggle.setAttribute('aria-pressed','true');
    display(available.textures && (params.has('map') || !hull && !models.cabin)
      ? 'textures' : start, params.get('map'));
    if (scene && params.get('pick') === '1') {
      pickMode(true);
      if (document.activeElement === ctx.root) canvas.focus({ preventScroll:true });
    }
  }
  for (const el of [wire,one('.ship-detail'),...groups]) el.hidden = true;
  init().catch(e=>{
    if (signal.aborted) return;
    canvas.hidden = true;
    message(e.message || 'Cannot load the local ship. Reload to reconnect.');
  });
  return () => { controller.abort(); disposeNext?.(); ready.clear(); };
}
