import { paintings, paintingPath, localPainting, landmarks } from './paintings.js';
import { animatePainting } from './splash-motion.js';

// Images with a locally rendered subject would look empty during folder setup.
const needsModels = new Set(['ground-gcw','space-gcw','star-destroyer','deep-space','ig-88','corvette']);
const regions = new Map([['tatooine','Outer Rim']]);
for (const [zone, places] of Object.entries(landmarks)) {
  for (const [id] of places) regions.set(id, zone.startsWith('kashyyyk_') ? 'Kashyyyk' : paintings[zone]);
}

// Draw without replacement. Even at a deck boundary, avoid repeating the last slide.
export function shuffledPaintings(random = Math.random) {
  let remaining = [], last;
  return modelsReady => {
    const available = key => modelsReady || !needsModels.has(key);
    if (!remaining.some(key => available(key) && key !== last)) remaining = Object.keys(paintings);
    const options = remaining.filter(key => available(key) && key !== last);
    last = options[Math.floor(random() * options.length)];
    remaining.splice(remaining.indexOf(last), 1);
    return last;
  };
}

export function signInArt(login, world, background, modelsReady) {
  // The static background remains usable without animation support.
  if (!background || typeof matchMedia !== 'function' || typeof MutationObserver !== 'function') return;
  const next = shuffledPaintings();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const title = document.getElementById('art-title');
  const region = document.getElementById('art-region');
  let current, transition, timer, revision = 0;
  const active = () => !document.hidden && !login.hidden && world.hidden;

  function schedule() {
    clearTimeout(timer);
    if (active() && !reduced.matches) timer = setTimeout(advance, 30_000);
  }

  function discard(slide) {
    slide?.stop?.();
    slide?.layer?.remove();
  }

  async function advance() {
    if (!active()) return;
    schedule();
    const request = ++revision;
    const key = next(modelsReady());
    const slide = { key };
    if (key !== 'tatooine') {
      const image = new Image();
      image.alt = '';
      image.src = '/' + paintingPath(key);
      try { await image.decode(); }
      catch { return; }
      if (request !== revision || !active()) return;
      slide.layer = document.createElement('div');
      slide.layer.className = 'login-slide';
      const canvas = document.createElement('canvas');
      slide.layer.append(image, canvas);
      background.append(slide.layer);
      slide.stop = animatePainting(canvas, key);
    } else {
      background.removeAttribute('data-covered');
    }

    const previous = current;
    current = slide;
    title.textContent = paintings[key];
    region.textContent = regions.get(key) || '';
    region.hidden = !region.textContent;
    // Only the upper layer fades. The opaque layer underneath prevents a dip to black.
    const fading = slide.layer || previous?.layer;
    if (previous && fading?.animate && !reduced.matches) {
      transition = fading.animate({ opacity: slide.layer ? [0, 1] : [1, 0] },
        { duration: 1600, easing: 'ease-in-out' });
      await transition.finished;
      transition = undefined;
    }
    discard(previous);
    if (current === slide) background.toggleAttribute('data-covered', !!slide.layer);
  }

  function sync() {
    ++revision;
    clearTimeout(timer);
    transition?.finish();
    if (!world.hidden) {
      discard(current);
      current = undefined;
      title.textContent = paintings.tatooine;
      region.textContent = regions.get('tatooine');
      region.hidden = false;
      background.removeAttribute('data-covered');
    }
    if (!active()) return;
    if (!current) return advance();
    schedule();
  }
  const observer = new MutationObserver(sync);
  for (const panel of [login, world]) observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  sync();
}

// A server may send a friendly instance name or a shared terrain and
// world entry coordinates. Never turn an unrecognized name into a URL.
const aliases = {
  lake_house:'lake-retreat', bella_vistal:'bela-vistal',
  kashyyyk:'kachirho', kashyyyk_main:'kachirho', kashyyyk_hunting:'etyyy',
  kashyyyk_dead_forest:'kkowir', kashyyyk_rryatt_trail:'rryatt', yavin_4:'yavin4',
  adventure1:'tusken-king', heroic_tusken_army:'tusken-king', adventure2:'hoth', echo_base:'hoth',
  npe_shared_station:'tansarii', npe_dungeon:'tansarii', tansarii_point_station:'tansarii',
  death_watch_bunker:'death-watch', sher_kar_cave:'sher-kar',
  working_droid_factory:'droid-factory', decrepit_droid_factory:'droid-factory',
  heroic_exar_kun:'exar-kun', heroic_ig88:'ig-88', corellian_corvette:'corvette',
  heroic_star_destroyer:'star-destroyer', heroic_axkva_min:'axkva-min',
  aurellia:'aurilia', myyydril_caverns:'necrosis', mustafar_volcano:'hk-47',
  space_heavy1:'deep-space', space_deep_space:'deep-space',
  gcw_space:'space-gcw', gcw_ground:'ground-gcw', krayt_dragon:'krayt',
};

// Stock buildout rectangles from areas_dungeon1 and areas_mustafar.
// Each row is a sequence of identical instances separated by unused land.
// [painting, min X, min Z, width, depth, X stride, count]
const rows = {
  dungeon1: [
    ['tansarii',-4800,0,300,300,900,6],
    ['tansarii',-4900,800,400,550,900,6],
    ['axkva-min',-7000,-7000,500,500,1000,10],
    ['ig-88',-7000,-6000,500,500,1000,10],
    ['exar-kun',-7000,-4000,1000,1000,1500,10],
    ['star-destroyer',-7750,5500,1000,1500,1600,10],
  ],
  mustafar: [
    ['droid-factory',-7000,-3000,500,500,700,8],
    ['droid-factory',-7000,-4000,500,500,700,12],
    ['sher-kar',-7000,-6000,500,500,700,12],
  ],
};

function district(scene,x,z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const near = (cx,cz,r) => Math.hypot(x-cx,z-cz)<=r;
  const inBox = (l,b,r,t) => x>=l && z>=b && x<r && z<t;
  if (Object.hasOwn(rows,scene)) {
    for (const [key,left,bottom,w,h,step,count] of rows[scene]) {
      const i=Math.floor((x-left)/step);
      if(i>=0 && i<count && inBox(left+i*step,bottom,left+i*step+w,bottom+h))return key;
    }
  }
  switch (scene) {
    case 'dungeon1':
      // The four original world snapshot tiles contain the Corvette copies.
      if (inBox(0,0,4096,4096) && [750,1250,1400,1900,2050,2550,2700].some(cx=>Math.abs(x-cx)<75)
        && [252,600,1000,1152,1552,1900].some(cz=>Math.abs(z%2048-cz)<130))return 'corvette';
      break;
    case 'mustafar':
      for(let i=0;i<6;i++) {
        const bottom=6016-1424*i;
        if(inBox(1552,bottom,2576,bottom+1024) || inBox(3040,bottom-2,4064,bottom+1022))return 'hk-47';
      }
      break;
    case 'kashyyyk_pob_dungeons':
      if(inBox(1024,-3072,6144,-1024))return 'necrosis';
      break;
    case 'dathomir':
      if(near(5306,-4145,250))return 'aurilia';
      if(near(-4069,-184,400))return 'rancor';
      break;
    case 'rori':
      if(near(5318,5680,700))return 'restuss';
      break;
    case 'endor':
      if(near(-4645,4341,200))return 'death-watch';
      if(inBox(-7225,6925,-6975,7225) || inBox(-6800,-7300,-6200,-6700))return 'ground-gcw';
      break;
    case 'lok':
      if(near(-81,2709,100) || near(4185,72,165))return 'kimogila';
      break;
    case 'naboo':
      if(near(-3508,-1918,100) || near(-4452,-3422,100))return 'acklay';
      break;
    case 'tatooine':
      if(near(7451,4510,500) || near(6515,4215,785) || inBox(6560,4096,7488,4608))return 'krayt';
      if(near(-4613,-2463,250) || near(-213,6003,250))return 'dewback';
      if(near(-3900,6260,250))return 'bantha';
      break;
  }
}

export function destinationPainting(terrain,position) {
  // CuiLoadingManager shortens Yavin IV. Instanced terrain can also carry
  // a numeric copy suffix, while names such as IG-88 identify a painting.
  const name=String(terrain).split(/[\\/]/).pop().toLowerCase().replace(/\.trn$/,'');
  const known=Object.hasOwn(paintings,name.replaceAll('_','-'));
  const base=(known ? name : name.replace(/_\d+$/,'')).replace(/[ -]/g,'_');
  const scene=base==='yavin' || base==='yavin_4' ? 'yavin4' : base;
  const poi=localPainting(scene,position?.[0],position?.[2]);
  if(poi)return poi;
  const specific=district(scene,position?.[0],position?.[2]);
  if(specific)return specific;
  if(Object.hasOwn(aliases,scene))return aliases[scene];
  const key=scene.replaceAll('_','-');
  return Object.hasOwn(paintings,key) ? key : undefined;
}

// The original page already has a running Tatooine background. A native
// game has its own document and needs both plates for that destination.
function mountPainting(layer, key, signal, visible) {
  const image = new Image();
  image.alt = '';
  let stop, cancelled = false;
  const current = () => !cancelled && !signal.aborted;
  image.onload = () => {
    if (!current()) return;
    if (visible) {
      visible();
      layer.append(image);
    }
    layer.hidden = false;
    const canvas = document.createElement('canvas');
    layer.append(canvas);
    if (key === 'tatooine') {
      canvas.hidden = true;
      canvas.width = 1672;
      canvas.height = 941;
      canvas.dataset.plate = '/tatooine-sky.png';
      import('./tatooine.js').then(({ animateTatooine }) => {
        if (current()) stop = animateTatooine(image, canvas);
      }).catch(() => {}); // The still is already visible.
    } else {
      stop = animatePainting(canvas, key);
    }
  };
  if (!visible) layer.append(image);
  image.src = '/' + paintingPath(key);
  return () => {
    cancelled = true;
    stop?.();
    if (image.parentNode === layer) {
      layer.replaceChildren();
      layer.hidden = true;
    }
  };
}

// Scene readiness always wins over a delayed image load.
export function loadingArt(world, layer, signal) {
  let stop;
  function clear() {
    stop?.();
    stop = undefined;
    delete world.dataset.painting;
  }
  signal.addEventListener('abort', clear, { once: true });
  return event => {
    clear();
    if (event.phase !== 'loading' || signal.aborted) return;
    const key = destinationPainting(event.scene, event.position);
    if (!key) return;
    world.dataset.painting = key;
    if (key !== 'tatooine') stop = mountPainting(layer, key, signal);
  };
}

export function nativeLoadingArt(panel, signal) {
  const doc = panel.ownerDocument;
  const frame = doc.defaultView?.frameElement;
  const layer = panel.querySelector('.arrival-art');
  const label = panel.querySelector('span');
  const title = panel.querySelector('strong');
  const progress = panel.querySelector('progress');
  const details = panel.querySelector('button');
  let target, planet, wanted, requested, pending, displayed, dismissed = false;

  function sync() {
    const covered = frame?.inert || frame?.getAttribute('aria-hidden') === 'true';
    const key = signal.aborted || doc.hidden || covered || dismissed ? undefined : wanted;
    if (key === requested) return;
    requested = key;
    pending?.();
    pending = undefined;
    if (key && key === panel.dataset.painting) return;
    // Keep a matching planet visible until the more specific image is ready.
    // A different destination, a dialog or the end of a trip clears it now.
    if (!key || planet !== panel.dataset.painting) {
      displayed?.();
      displayed = undefined;
      if (doc.activeElement === details) doc.getElementById('canvas')?.focus({ preventScroll: true });
      panel.hidden = true;
      delete panel.dataset.painting;
    }
    if (!key) return;
    pending = mountPainting(layer, key, signal, () => {
      displayed?.();
      displayed = pending;
      pending = undefined;
      panel.dataset.painting = key;
      const region = key !== planet && regions.get(key);
      label.textContent = region ? 'Loading · ' + region : 'Loading';
      title.textContent = paintings[key];
      panel.hidden = false;
    });
  }

  // Back, connection status and tips remain on the native page. Dismissing
  // the illustration never cancels a trip or resets its progress.
  function reveal() {
    dismissed = true;
    sync();
  }
  details.addEventListener('click', reveal, { signal });
  doc.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !panel.hidden) reveal();
  }, { capture: true, signal });
  doc.addEventListener('visibilitychange', sync, { signal });
  if (frame) {
    const observer = new MutationObserver(sync);
    observer.observe(frame, { attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }
  signal.addEventListener('abort', sync, { once: true });
  return (next, percent, ended) => {
    if (ended) dismissed = false;
    if (next !== target) {
      target = next;
      planet = target && destinationPainting(target.scene);
      wanted = target?.position ? destinationPainting(target.scene, target.position) : planet;
    }
    if (percent >= 0 && percent <= 100) progress.value = percent;
    else progress.removeAttribute('value');
    sync();
  };
}
