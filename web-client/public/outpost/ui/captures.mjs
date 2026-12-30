// A private host supplies cropped, reviewed screenshots, bound to an exact
// project, version and readout. A collection can illustrate its components
// without suggesting the whole combination was active during the capture.
import { compareVersions } from '../model.mjs';

const label = {
  vitals: 'Health & action',
  'precision-target': 'Target range',
  'radar-compass': 'Compass'
};
const url = file => 'preview-media/' + encodeURIComponent(file);
const clipKey = clip => JSON.stringify([clip.project, clip.version, clip.feature]);

function examples(ctx, kind, item, release) {
  const clips = ctx.state.localCaptures;
  if (!clips?.length || !item) return [];
  if (kind === 'project') {
    const version = release ?? item.releases.map(r=>r.manifest.version).sort(compareVersions).at(-1);
    return clips.filter(c=>c.project === item.id && c.version === version);
  }
  if (kind !== 'collection') return [];
  const revision = release ?? Math.max(...item.revisions.map(r=>r.revision));
  const entry = item.revisions.find(r=>r.revision === revision);
  if (!entry) return [];
  return [...entry.required,...entry.optional].flatMap(ref =>
    clips.filter(c=>c.project === ref.project && c.version === ref.version));
}

export function captureCover(ctx, kind, item, hero = false, release) {
  const [clip] = examples(ctx,kind,item,release);
  return clip ? `<img class="capture-cover${hero ? ' cover' : ''}" src="${url(clip.cover)}"
    alt=""${hero ? '' : ' loading="lazy"'}>` : '';
}

// Zoomed excerpts make small HUD elements legible on top of the scene.
// The underlying full screenshots never leave the owner's capture folder.
export function captureInset(ctx, kind, item) {
  const [clip] = examples(ctx,kind,item);
  return clip ? `<span class="capture-inset capture-${ctx.esc(clip.feature)}" aria-hidden="true">
    <img alt="" loading="lazy" src="${url(clip.enabled)}"></span>` : '';
}

function panelBody(ctx, clip, name) {
  const { esc } = ctx;
  const title = label[clip.feature];
  const part = (heading, file) => `<figure>
    <figcaption>${esc(heading)}</figcaption>
    <div><img src="${url(file)}" alt="${esc(title)} · ${esc(heading)}"></div>
  </figure>`;
  return `<div class="capture-pair capture-${esc(clip.feature)}">
    ${part('Original',clip.original)}${part(name,clip.enabled)}
  </div>
  <p class="capture-desc">${esc(clip.description)}</p>
  <p class="capture-source">${esc(clip.source)} · Separate in-game captures</p>`;
}

export function capturePanel(ctx, kind, item, release, draft) {
  const clips = examples(ctx,kind,item,release);
  if (!clips.length) return '';
  const { esc, icon } = ctx;
  const collection = kind === 'collection';
  const names = new Map(ctx.state.catalog.projects.map(p=>[p.id,p.title]));
  const heading = collection ? 'Preview the mods' : 'In the game';
  const active = Math.max(0, clips.findIndex(clip => clipKey(clip) === draft?.previewClip));
  const revision = collection && item.revisions.find(r=>r.revision === release);
  function choice(clip, i) {
    if (!revision || !draft) return '';
    if (!revision.optional.some(ref=>ref.project === clip.project)) {
      return `<p class="capture-required">${icon('check')} ${esc(names.get(clip.project))} is required</p>`;
    }
    const on = draft.choices.includes(clip.project);
    return `<label class="capture-extra">
        <input type="checkbox" id="preview-extra-${i}" data-extra="${esc(clip.project)}"${on ? ' checked' : ''}>
        Add ${esc(names.get(clip.project))} to my selection
      </label>`;
  }
  return `<section class="capture-block full" data-game-shots aria-label="${heading}">
    ${collection ? '' : `<div class="capture-scene">${captureCover(ctx,kind,item,true,release)}</div>`}
    <div class="capture-card">
      <header><h2>${heading}</h2>
        <button class="smallbtn soft" type="button" data-enlarge>${icon('eye')} Enlarge</button></header>
      ${clips.length > 1 ? `<div class="capture-switch" role="group" aria-label="Choose a readout">
        ${clips.map((clip,i)=>`<button type="button" class="chip" data-clip="${i}"
          aria-label="${esc(label[clip.feature])} · ${esc(names.get(clip.project))} · v${esc(clip.version)}"
          aria-pressed="${i === active}">${esc(label[clip.feature])}</button>`).join('')}
      </div>` : ''}
      <div aria-live="polite">
        ${clips.map((clip,i)=>`<div data-shot="${esc(clipKey(clip))}" ${i !== active ? 'hidden' : ''}>
          ${panelBody(ctx,clip,names.get(clip.project))}${choice(clip,i)}</div>`).join('')}
      </div>
    </div>
  </section>`;
}

export function bindCapture(ctx, draft) {
  for (const card of ctx.root.querySelectorAll('[data-game-shots]')) {
    const choices = [...card.querySelectorAll('[data-clip]')];
    const shots = [...card.querySelectorAll('[data-shot]')];
    const zoom = card.querySelector('[data-enlarge]');
    for (const button of choices) button.onclick = () => {
      for (const choice of choices) choice.setAttribute('aria-pressed', String(choice === button));
      const index = Number(button.dataset.clip);
      shots.forEach((shot,i)=>{ shot.hidden = i !== index; });
      if (draft) draft.previewClip = shots[index].dataset.shot;
    };
    zoom.onclick = () => {
      const dialog = document.createElement('dialog');
      dialog.className = 'capture-full';
      dialog.setAttribute('aria-label', 'In-game comparison');
      const body = shots.find(s=>!s.hidden).cloneNode(true);
      body.querySelector('.capture-extra')?.remove();
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'smallbtn';
      close.textContent = 'Close';
      close.onclick = () => dialog.close();
      dialog.onclose = () => {
        dialog.remove();
        if (zoom.isConnected) zoom.focus({preventScroll:true});
      };
      dialog.append(close,body);
      card.append(dialog);
      dialog.showModal();
    };
  }
}
