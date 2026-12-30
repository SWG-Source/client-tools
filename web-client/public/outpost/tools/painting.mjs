import { compareVersions, validateProject } from '../model.mjs';
import { nextVersion } from '../ui/studio.mjs';
import { parseData } from '../parse.mjs';
import { imageSize } from './texture.mjs';
import {
  PAINTING_MAP, buildPainting, drawPaintingDraft, drawPaintingLevel,
  paintingPlacement, paintingSha256, validatePaintingRecipe
} from './painting-format.mjs';

const sessions = new WeakMap();
const initial = () => ({ mode: 'crop', zoom: 100, x: 50, y: 50, matte: '#201e19' });
const ownership = 'Personal use only. Ask the artist before sharing.';
const scope = 'Replaces the artwork in every Tatooine style 02 frame using this texture on your client.';
const controls = [['zoom', 'Zoom', 100, 400], ['x', 'Horizontal', 0, 100], ['y', 'Vertical', 0, 100]];
const dimension = image => `${image.width} × ${image.height}`;

function slider([key, label, min, max]) {
  return `<label class="pt-range" for="pt-${key}">${label}
    <input type="range" min="${min}" max="${max}" step="1" value="${initial()[key]}" id="pt-${key}" data-pt="${key}">
    <output for="pt-${key}" data-pt="${key}Value">${initial()[key]}%</output>
  </label>`;
}

export function renderPainting({ icon, link, state }) {
  return `<article class="pt-studio" data-painting>
    <nav aria-label="Breadcrumb" class="crumb">${link('tools', 'Creator tools', 'lnk')}${icon('next')}<strong>Painting Studio</strong></nav>
    <header class="pair pt-header">
      <div class="column"><h1>Painting Studio</h1>
        <p>Frame your artwork for Tatooine style 02 and build a personal Web Client mod.</p>
      </div>
      <span class="notice">${icon('lock')} Original stays in this tab</span>
    </header>
    <div class="callout error pt-error" data-pt="error" role="alert" tabindex="-1" hidden></div>
    <div class="pt-workspace" data-pt="workspace">
      <div class="pt-left">
        <section class="pt-viewer" aria-label="Painting preview">
          <input data-pt="file" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" aria-label="Choose artwork" hidden>
          <input data-pt="recipeFile" type="file" accept=".json,application/json" aria-label="Choose a painting recipe" hidden>
          <div class="pair pt-bar">
            <div class="column">
              <strong>Tatooine style 02</strong>
              <span class="small" data-pt="source">Landscape · ${PAINTING_MAP.aspect.toFixed(3)} to 1</span>
            </div>
            <div class="row" data-pt="fileTools" hidden>
              <label class="pt-check"><input type="checkbox" data-pt="keepDetails" checked><span>Keep project details on replacement</span></label>
              <button type="button" class="smallbtn soft" data-pt="replace">${icon('image')} Replace</button>
              <button type="button" class="tool" data-pt="remove" aria-label="Remove artwork" title="Remove artwork">${icon('trash')}</button>
            </div>
            <span class="badge yellow" data-pt="badge">Shared texture</span>
          </div>
          <div class="pt-wall" data-pt="stage">
            <div class="pt-frame" data-pt="frame">
              <div class="pt-opening">
                <div class="pt-start" data-pt="start">
                  <span class="pt-mark" aria-hidden="true">${icon('image')}</span>
                  <h2>Bring your own art</h2>
                  <p>Drop a still PNG or JPEG here</p>
                  <button type="button" class="btn primary" data-pt="choose">${icon('plus')} Choose image</button>
                  <small>Up to 32 MiB · 24 megapixels</small>
                </div>
                <canvas data-pt="canvas" width="1" height="1" role="img" aria-label="Painting composition" hidden></canvas>
              </div>
            </div>
          </div>
          <div class="pair pt-bar pt-inspect" data-pt="inspect" hidden>
            <div class="pt-switch" role="group" aria-label="Preview mode">
              <button type="button" data-pt-view="draft" aria-pressed="true">Compose</button>
              <button type="button" data-pt-view="built" aria-pressed="false">Framed DDS</button>
              <button type="button" data-pt-view="sheet" aria-pressed="false">DDS sheet</button>
            </div>
            <select class="selector" data-pt="mip" aria-label="Mip level"></select>
          </div>
          <div class="pt-bar pt-caption small" data-pt="caption" role="status">
            Use art you own or have permission to adapt. The frame is a preview guide.
          </div>
        </section>
        <p class="small pt-scope">${icon('info')} <span>Every instance sharing this texture would show the same art on your client,
          including matching starport interiors. Other players keep their own view. This creates no new item.</span></p>
        <details class="pt-details">
          <summary>How the painting fits the frame</summary>
          <p>The measured opening is wider than the square DDS. The editor maps both front triangles separately.
            The gold frame and back use their own textures. The 256 × 256 variant is a separate target.</p>
          <p>The preview shows the artwork head-on. In-game lighting, filtering and visibility still need an in-world check.</p>
          <dl>
            <dt>Texture</dt><dd><code>${PAINTING_MAP.path}</code></dd>
            <dt>Expected base SHA-256</dt><dd><code>${PAINTING_MAP.baseSha256}</code></dd>
            <dt data-pt="sourceLabel" hidden>Artwork SHA-256</dt><dd data-pt="sourceHash" class="mono" hidden></dd>
            <dt data-pt="outputLabel" hidden>DDS SHA-256</dt><dd data-pt="outputHash" class="mono" hidden></dd>
          </dl>
          <p>See the ${link('guides/Paintings', 'painting guide', 'pt-link')} for the mapping and file formats.
            For other textures, use ${link('tools/texture', 'Texture editor', 'pt-link')}.</p>
        </details>
      </div>
      <aside class="pt-panel" aria-label="Painting controls">
        <fieldset class="pt-section" data-pt="framing" disabled>
          <div class="pair"><h2>Frame your art</h2>
            <button type="button" class="lnk" data-pt="reset">${icon('refresh')} Reset</button>
          </div>
          <div class="pt-switch" role="group" aria-label="Placement">
            <button type="button" data-pt-mode="crop" aria-pressed="true">Crop</button>
            <button type="button" data-pt-mode="fit" aria-pressed="false">Fit</button>
          </div>
          <p class="small" data-pt="hint">Crop fills the opening. Fit keeps the whole image in view.</p>
          <div class="pt-ranges" data-pt="ranges" hidden>${controls.map(slider).join('')}</div>
          <label class="pt-matte">
            <input type="color" data-pt="matte" value="${initial().matte}">
            <span><strong>Matte</strong><small>Fills gaps and transparent areas</small></span>
          </label>
          <p class="small warm" data-pt="detail" hidden></p>
          <button type="button" class="smallbtn soft full" data-pt="load">${icon('settings')} Load recipe</button>
        </fieldset>
        <fieldset class="pt-section" data-pt="exports" disabled>
          <div class="column">
            <h2>Build painting</h2>
            <span class="small">512 × 512 · Opaque BC1 · 10 mip levels</span>
          </div>
          <label class="pt-check">
            <input type="checkbox" data-pt="rights" autocomplete="off">
            <span>I made this image or have permission to adapt it.</span>
          </label>
          <label class="pt-check">
            <input type="checkbox" data-pt="scope" autocomplete="off">
            <span>I understand a replacement affects every matching frame on my client.</span>
          </label>
          <button type="button" class="btn primary full" data-pt="build" disabled>${icon('layers')} Build painting</button>
          <div class="pt-downloads" data-pt="downloads" hidden>
            <p class="small" data-pt="result" role="status"></p>
            <div class="row">
              <button type="button" class="smallbtn flex" data-pt="dds">${icon('download')} Download DDS</button>
              <button type="button" class="smallbtn soft flex" data-pt="saveRecipe">${icon('save')} Save recipe</button>
            </div>
          </div>
          <small>Keep the files private unless you have permission to share the artwork.</small>
          ${state.mode === 'local' && !state.boot.supportsPainting
            ? '<small class="warm">You can save a project here. Applying it needs a Web Client build with painting support.</small>' : ''}
        </fieldset>
        <fieldset class="pt-section" data-pt="project" hidden>
          <h2>Make a mod</h2>
          <p class="small">The project contains the compressed artwork, title and artist credit. Your source file and its name stay out.</p>
          <div class="row" data-pt="revisions" hidden>
            <button type="button" class="smallbtn" data-pt="newVersion">New version</button>
            <button type="button" class="smallbtn soft" data-pt="copyProject">Make a copy</button>
          </div>
          <label class="field">Painting title
            <input data-pt="title" type="text" required maxlength="128" autocomplete="off">
          </label>
          <label class="field">Artist credit
            <input data-pt="by" type="text" required maxlength="128" autocomplete="off">
          </label>
          <details data-pt="advanced">
            <summary>Project ID, version and terms</summary>
            <div class="pt-more">
              <label class="field">Project ID
                <input data-pt="id" type="text" required maxlength="46" autocomplete="off" spellcheck="false" autocapitalize="off">
              </label>
              <label class="field">Version
                <input data-pt="version" type="text" required value="1.0.0" maxlength="20" autocomplete="off" spellcheck="false">
              </label>
              <label class="field">License
                <input data-pt="license" type="text" required maxlength="256" value="${ownership}" autocomplete="off">
              </label>
            </div>
          </details>
          <label class="field" data-pt="notesLabel" hidden>Release notes
            <textarea data-pt="notes" rows="2" maxlength="4096" placeholder="What changed in this version?"></textarea>
          </label>
          <p class="small" data-pt="projectNote" role="status"></p>
          ${state.mode === 'local' ? `<button type="button" class="btn primary full" data-pt="add">${icon('plus')} <span data-pt="addLabel">Add to my library</span></button>` : ''}
          <button type="button" class="btn ${state.mode === 'local' ? 'soft' : 'primary'} full" data-pt="exportProject">${icon('download')} Export project</button>
          <small>${state.mode === 'local'
            ? 'Adding a project saves it locally. Review it in a profile separately.'
            : 'Open the exported project in your local Web Client to review it.'}</small>
        </fieldset>
      </aside>
    </div>
    <div class="pt-progress pair" data-pt="busy" hidden>
      <div class="column flex"><strong data-pt="task" role="status"></strong>
        <progress data-pt="progress" max="1" class="full" aria-label="Build progress" hidden></progress>
      </div>
      <button type="button" class="smallbtn soft" data-pt="cancel">Cancel</button>
    </div>
  </article>`;
}

async function loadArtwork(file, signal) {
  if (!(file instanceof File) || !file.size || !/\.(?:png|jpe?g)$/i.test(file.name))
    throw Error('Choose one still PNG or JPEG image.');
  if (file.size > 32 * 1024 * 1024) throw Error('Choose an image up to 32 MiB.');
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  if (file.size !== bytes.byteLength) throw Error('Could not read the complete file. Choose a local copy.');
  const png = /\.png$/i.test(file.name);
  const size = imageSize(bytes, png);
  const sha256 = await paintingSha256(bytes);
  signal.throwIfAborted();
  const blob = new Blob([bytes], { type: png ? 'image/png' : 'image/jpeg' });
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw Error('Could not decode this image. Save a fresh PNG or JPEG and choose it again.');
  });
  const { width, height } = bitmap;
  if (signal.aborted || !(width === size.width && height === size.height || width === size.height && height === size.width)) {
    bitmap.close();
    signal.throwIfAborted();
    throw Error('The decoded dimensions and image header disagree.');
  }
  return { bitmap, source: { width, height, format: png ? 'PNG' : 'JPEG', byteLength: bytes.byteLength, sha256 } };
}

function downloadDDS(name, bytes) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/vnd-ms.dds' }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function suggestedId(title, projects, hash) {
  if (!title) return '';
  const words = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const stem = 'painting-' + (words || hash.slice(0, 12));
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? '' : '-' + i;
    const id = stem.slice(0, 46 - suffix.length).replace(/-$/, '') + suffix;
    if (!projects.some(p => p.id === id)) return id;
  }
}

export function bindPainting(ctx) {
  const { root } = ctx;
  const studio = root.querySelector('[data-painting]');
  if (!studio) return;
  const prior = sessions.get(root);
  if (prior) {
    if (studio !== prior.studio) studio.replaceWith(prior.studio);
    prior.resume(ctx);
    return;
  }
  const ui = Object.fromEntries([...studio.querySelectorAll('[data-pt]')].map(node => [node.dataset.pt, node]));
  const modes = studio.querySelectorAll('[data-pt-mode]');
  const views = studio.querySelectorAll('[data-pt-view]');
  const frameClip = 'polygon(' + PAINTING_MAP.face.map(([x, y]) => `${x * 100}% ${y * 100}%`).join(', ') + ')';
  let artwork, built, expected, task, drag, animation, publishedAt, saved;
  let framing = initial(), view = 'draft', customId = false;
  let pinnedId = '', updating = false;
  const confirmed = () => artwork && ui.rights.checked && ui.scope.checked;
  const stem = () => 'tatooine-style-02-' + built.recipe.output.sha256.slice(0, 12);

  function report(message = '') {
    ui.error.textContent = message;
    ui.error.hidden = !message;
    if (message && studio.isConnected) ui.error.scrollIntoView({ block: 'nearest' });
  }

  async function run(label, operation, { cancellable = true, progress = false } = {}) {
    if (task) return;
    const priorFocus = document.activeElement;
    let nextFocus;
    report();
    drag = null;
    task = new AbortController();
    ui.task.textContent = label;
    ui.workspace.inert = true;
    ui.workspace.setAttribute('aria-busy', 'true');
    ui.cancel.hidden = !cancellable;
    ui.progress.hidden = !progress;
    ui.progress.value = 0;
    ui.busy.hidden = false;
    try {
      nextFocus = await operation(task.signal);
    } catch (error) {
      if (!task.signal.aborted) {
        report(error.message || 'The operation failed. Choose a local copy and try again.');
        nextFocus = ui.error;
      }
    } finally {
      task = null;
      ui.busy.hidden = true;
      ui.workspace.inert = false;
      ui.workspace.removeAttribute('aria-busy');
      // Removing an inert workspace clears keyboard focus. Keep the next
      // control reachable without taking focus from another page or search.
      const canRestore = document.activeElement === document.body || document.activeElement === ui.cancel;
      const target = nextFocus || (studio.contains(priorFocus) ? priorFocus : null);
      if (canRestore && studio.isConnected && target && !target.disabled && !target.closest('[hidden]'))
        target.focus({ preventScroll: true });
    }
  }

  function preview() {
    cancelAnimationFrame(animation);
    if (!artwork) return;
    animation = requestAnimationFrame(() => {
      if (!artwork || !studio.isConnected) return;
      try {
        const sheet = view === 'sheet', edit = view === 'draft';
        const level = built?.levels[Number(ui.mip.value)];
        const canPan = edit && (!ui.x.disabled || !ui.y.disabled);
        ui.stage.classList.toggle('pt-sheet', sheet);
        ui.canvas.classList.toggle('pt-pan', canPan);
        ui.canvas.style.clipPath = sheet ? 'none' : frameClip;
        ui.frame.style.aspectRatio = String(sheet ? 1 : PAINTING_MAP.aspect);
        for (const button of views) button.setAttribute('aria-pressed', String(view === button.dataset.ptView));
        ui.mip.hidden = edit;
        if (edit) {
          drawPaintingDraft(ui.canvas, artwork.bitmap, framing);
          ui.canvas.setAttribute('aria-label', 'Uncompressed artwork in the Tatooine style 02 opening');
          ui.caption.textContent = canPan
            ? 'Drag the image or use the alignment sliders. The frame stays out of the DDS.'
            : 'The artwork fills the frame. Choose Crop and zoom in to reposition it.';
        } else {
          if (sheet) {
            ui.canvas.width = level.width;
            ui.canvas.height = level.height;
            const data = new Uint8ClampedArray(level.pixels.buffer, level.pixels.byteOffset, level.pixels.byteLength);
            ui.canvas.getContext('2d').putImageData(new ImageData(data, level.width, level.height), 0, 0);
          } else drawPaintingLevel(ui.canvas, level);
          ui.canvas.setAttribute('aria-label', `${sheet ? 'Square texture' : 'Framed painting'} at mip ${ui.mip.value}`);
          ui.caption.textContent = sheet
            ? 'Raw DDS pixels. Edge colors extend into the unused margins so smaller levels blend with the artwork.'
            : 'Decoded from your DDS at the measured frame proportions. Choose Compose to drag the artwork again.';
        }
      } catch (error) { report(error.message); }
    });
  }

  function revision() {
    if (!pinnedId) return {};
    const project = ctx.state.catalog.projects.find(row => row.id === pinnedId);
    if (!project || !ctx.state.localIds.includes(pinnedId) || project.releases[0].manifest.capability !== 'web.painting/1')
      return { problem: 'This local painting is no longer available. Make a copy to continue.' };
    if (project.releases.length >= 256)
      return { problem: 'This painting has reached 256 releases. Make a copy to continue.' };
    const latest = project.releases.map(row => row.manifest.version).sort(compareVersions).at(-1);
    const next = nextVersion(latest);
    if (!next) return { problem: 'This painting has reached its highest version. Make a copy to continue.' };
    return { project, latest, next };
  }

  function reviewProject() {
    if (!built || !confirmed()) return;
    const prior = revision();
    ui.revisions.hidden = !pinnedId;
    ui.newVersion.disabled = updating || !prior.next;
    ui.notesLabel.hidden = !updating;
    ui.id.readOnly = !!pinnedId;
    ui.by.readOnly = ui.license.readOnly = updating;
    const title = ui.title.value.trim(), by = ui.by.value.trim();
    if (pinnedId) ui.id.value = pinnedId;
    else if (!customId) ui.id.value = suggestedId(title, ctx.state.catalog.projects, built.recipe.output.sha256);
    const id = ui.id.value.trim(), version = ui.version.value.trim(), license = ui.license.value.trim();
    let project, message, problem = false;
    if (saved) {
      project = saved;
      message = prior.problem || `Saved ${id} · ${version}. Export this release, start a new version or make a separate copy.`;
    } else if (pinnedId && !updating) {
      message = prior.problem || `Choose New version to keep ${id}, or Make a copy for a new project ID.`;
    } else if (!title || !by) message = 'Enter the title and artist credit to make a project.';
    else {
      try {
        if (updating) {
          if (prior.problem) throw Error(prior.problem);
          if (by !== prior.project.by || license !== prior.project.license)
            throw Error('The credit or license has changed. Make a copy to save these details.');
          if (compareVersions(version, prior.latest) <= 0)
            throw Error(`Choose a version newer than ${prior.latest}.`);
        } else if (ctx.state.catalog.projects.some(row => row.id === id))
          throw Error('This project ID is taken. Choose a new ID for this painting.');
        publishedAt ??= new Date().toISOString();
        project = validateProject({
          description: scope, art: 'amber', ...(updating ? prior.project : {}), id, title, by, license,
          releases: [{
            publishedAt, notes: updating ? ui.notes.value.trim() : 'Personal artwork for Tatooine style 02.',
            manifest: {
              id, version, requires: {}, capability: 'web.painting/1',
              targetId: PAINTING_MAP.targetId, baseSha256: PAINTING_MAP.baseSha256, bc1: built.bc1
            }
          }]
        });
        message = updating ? `${id} · ${version} keeps the saved credit and license. Export includes only this version.`
          : `${id} · ${version} · ${license}`;
      } catch (error) {
        problem = true;
        ui.advanced.open = true;
        message = error.message;
      }
    }
    ui.projectNote.classList.toggle('warn', problem);
    ui.projectNote.textContent = message;
    if (ui.add) {
      ui.add.disabled = !project || !!saved;
      ui.addLabel.textContent = updating ? 'Save new version' : 'Add to my library';
    }
    ui.exportProject.disabled = !project;
    return project;
  }

  function refresh() {
    const ready = !!artwork, complete = !!built && !!confirmed();
    ui.start.hidden = ui.badge.hidden = ready;
    ui.fileTools.hidden = ui.canvas.hidden = ui.ranges.hidden = !ready;
    ui.framing.disabled = ui.exports.disabled = !ready;
    ui.sourceLabel.hidden = ui.sourceHash.hidden = !ready;
    ui.sourceHash.textContent = artwork?.source.sha256 || '';
    ui.outputLabel.hidden = ui.outputHash.hidden = !complete;
    ui.outputHash.textContent = complete ? built.recipe.output.sha256 : '';
    ui.build.disabled = !confirmed();
    ui.build.hidden = complete;
    ui.inspect.hidden = ui.downloads.hidden = ui.project.hidden = !complete;
    ui.source.textContent = ready ? `${artwork.source.format} · ${dimension(artwork.source)} px`
      : 'Landscape · ' + PAINTING_MAP.aspect.toFixed(3) + ' to 1';
    for (const button of modes) button.setAttribute('aria-pressed', String(framing.mode === button.dataset.ptMode));
    ui.matte.value = framing.matte;
    ui.hint.textContent = !ready ? 'Crop fills the opening. Fit keeps the whole image in view.'
      : framing.mode === 'crop' ? 'Fill the opening. Zoom in to move the art on both axes.'
      : 'Show the full image. Position it within the extra space.';
    ui.detail.hidden = true;
    if (!ready) {
      ui.stage.classList.remove('pt-sheet');
      ui.frame.style.aspectRatio = String(PAINTING_MAP.aspect);
      ui.caption.textContent = 'Use art you own or have permission to adapt. The frame is a preview guide.';
      return;
    }
    const { w, h, dx, dy } = paintingPlacement(artwork.source, framing);
    ui.x.disabled = Math.abs(dx) < 1e-7;
    ui.y.disabled = Math.abs(dy) < 1e-7;
    ui.zoom.disabled = framing.mode === 'fit';
    for (const [key] of controls) {
      ui[key].value = framing[key];
      ui[key + 'Value'].textContent = ui[key].disabled ? '—' : framing[key] + '%';
    }
    const usedW = Math.max(1, Math.round(artwork.source.width / Math.max(1, w)));
    const usedH = Math.max(1, Math.round(artwork.source.height / Math.max(1, h)));
    // Compare the image area to its measured share of the top-level UV span.
    const { width, height, uv } = PAINTING_MAP;
    const span = axis => Math.max(...uv.map(p => p[axis])) - Math.min(...uv.map(p => p[axis]));
    if (usedW < width * span(0) * Math.min(w, 1) || usedH < height * span(1) * Math.min(h, 1)) {
      ui.detail.hidden = false;
      ui.detail.textContent = `About ${usedW} × ${usedH} source pixels are visible. A larger image or a wider crop can improve detail.`;
    }
    if (complete) reviewProject();
    preview();
  }

  function invalidate() {
    report();
    view = 'draft';
    built = expected = publishedAt = saved = null;
    ui.result.textContent = '';
    ui.mip.replaceChildren();
    refresh();
  }

  function changeSource(next) {
    const keep = artwork && next && ui.keepDetails.checked;
    if (artwork) {
      const action = next ? 'Replace this artwork' : 'Remove this artwork';
      const details = keep ? 'Keep the project details and reset the crop and permissions.'
        : 'Clear the crop, permissions and unsaved project details.';
      if (!window.confirm(`${action}? ${details} Saved releases stay in your library.`)) {
        next?.bitmap.close();
        return false;
      }
    }
    sessions.delete(root);
    cancelAnimationFrame(animation);
    artwork?.bitmap.close();
    artwork = next;
    drag = null;
    ui.canvas.width = ui.canvas.height = 1;
    ui.rights.checked = ui.scope.checked = false;
    if (!keep) {
      ui.title.value = ui.by.value = ui.id.value = ui.notes.value = pinnedId = '';
      ui.version.value = '1.0.0';
      ui.license.value = ownership;
      ui.advanced.open = customId = updating = false;
    } else if (ui.id.value) {
      customId = true;
    }
    ui.projectNote.textContent = '';
    framing = initial();
    if (artwork) sessions.set(root, { studio, resume });
    invalidate();
    return true;
  }

  function open(file) {
    if (!file) return;
    return run('Reading artwork…', async signal => {
      const next = await loadArtwork(file, signal);
      if (signal.aborted || !studio.isConnected) { next.bitmap.close(); return; }
      if (!changeSource(next)) return;
      return studio.querySelector('[data-pt-mode="crop"]');
    });
  }

  function loadRecipe(file) {
    if (!file) return;
    if (!artwork) { report('Open the original artwork first, then load its recipe.'); return; }
    return run('Checking recipe…', async signal => {
      if (!file.size || file.size > 8192) throw Error('Choose a painting recipe up to 8 KiB.');
      const bytes = await file.arrayBuffer();
      signal.throwIfAborted();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const recipe = validatePaintingRecipe(parseData(text), artwork.source);
      if ((built || expected || Object.entries(initial()).some(([key, value]) => framing[key] !== value)) &&
        !window.confirm('Load this recipe and replace your framing? Project details stay, but you will need to confirm the artwork and rebuild it.')) return;
      framing = { ...recipe.framing };
      ui.rights.checked = ui.scope.checked = false;
      invalidate();
      expected = recipe.output;
      ui.hint.textContent = 'Recipe loaded. Confirm the artwork and rebuild to compare its hashes.';
      return ui.rights;
    });
  }

  ui.choose.onclick = ui.replace.onclick = () => ui.file.click();
  ui.load.onclick = () => ui.recipeFile.click();
  ui.file.onchange = () => { open(ui.file.files[0]); ui.file.value = ''; };
  ui.recipeFile.onchange = () => { loadRecipe(ui.recipeFile.files[0]); ui.recipeFile.value = ''; };
  ui.remove.onclick = () => { if (changeSource(null)) ui.choose.focus(); };
  ui.cancel.onclick = () => task?.abort();
  studio.ondragover = event => {
    event.preventDefault();
    if (task || !event.dataTransfer.types.includes('Files')) return;
    event.dataTransfer.dropEffect = 'copy';
    ui.stage.classList.add('pt-over');
  };
  studio.ondragleave = event => {
    if (!studio.contains(event.relatedTarget)) ui.stage.classList.remove('pt-over');
  };
  studio.ondrop = event => {
    event.preventDefault();
    ui.stage.classList.remove('pt-over');
    if (task) return;
    const files = event.dataTransfer.files;
    if (files.length !== 1) { report('Drop one artwork or recipe file at a time.'); return; }
    if (/\.json$/i.test(files[0].name)) loadRecipe(files[0]);
    else open(files[0]);
  };

  for (const button of views) button.onclick = () => {
    if (!built) return;
    view = button.dataset.ptView;
    preview();
  };
  ui.mip.onchange = preview;
  ui.reset.onclick = () => { framing = initial(); invalidate(); };
  for (const button of modes) button.onclick = () => {
    if (framing.mode === button.dataset.ptMode) return;
    framing.mode = button.dataset.ptMode;
    invalidate();
  };
  for (const [key] of controls) ui[key].oninput = () => {
    framing[key] = ui[key].valueAsNumber;
    invalidate();
  };
  ui.matte.oninput = () => { framing.matte = ui.matte.value; invalidate(); };
  ui.scope.onchange = ui.rights.onchange = () => {
    if (built && !confirmed()) invalidate();
    else refresh();
  };

  ui.canvas.onpointerdown = event => {
    if (task || !artwork || view !== 'draft' || !event.isPrimary || event.button !== 0 || ui.x.disabled && ui.y.disabled) return;
    const { dx, dy } = paintingPlacement(artwork.source, framing);
    const rect = ui.canvas.getBoundingClientRect();
    drag = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY, startX: framing.x, startY: framing.y,
      dx: dx * rect.width, dy: dy * rect.height
    };
    ui.canvas.setPointerCapture(event.pointerId);
  };
  ui.canvas.onpointermove = event => {
    if (!drag || drag.pointer !== event.pointerId || task) return;
    const bound = value => Math.max(0, Math.min(100, Math.round(value)));
    const x = ui.x.disabled ? framing.x : bound(drag.startX + (event.clientX - drag.x) * 100 / drag.dx);
    const y = ui.y.disabled ? framing.y : bound(drag.startY + (event.clientY - drag.y) * 100 / drag.dy);
    if (x === framing.x && y === framing.y) return;
    Object.assign(framing, { x, y });
    invalidate();
  };
  ui.canvas.onlostpointercapture = () => { drag = null; };

  ui.build.onclick = () => {
    if (!confirmed() || built) return;
    return run('Building opaque BC1 artwork…', async signal => {
      const result = await buildPainting({
        ...artwork, framing, signal, onProgress: fraction => { ui.progress.value = fraction; }
      });
      signal.throwIfAborted();
      if (!confirmed()) return;
      built = result;
      view = 'built';
      ui.mip.replaceChildren(...built.levels.map((level, i) => new Option(`Mip ${i} · ${dimension(level)}`, i)));
      const differs = expected && (expected.sha256 !== built.recipe.output.sha256
        || expected.bc1Sha256 !== built.recipe.output.bc1Sha256);
      ui.result.classList.toggle('warm', !!differs);
      ui.result.classList.toggle('positive', !differs);
      ui.result.textContent = differs
        ? 'Output differs from the loaded recipe. Review this build before saving. Browser decoding can vary.'
        : expected ? 'The DDS and artwork hashes match the recipe.' : 'Built locally. Review the framed DDS and smaller mip levels.';
      refresh();
      if (ui.inspect.getBoundingClientRect().bottom < 0) ui.inspect.scrollIntoView({ block: 'end' });
      return studio.querySelector('[data-pt-view="built"]');
    }, { progress: true });
  };

  ui.dds.onclick = () => {
    if (built && confirmed()) downloadDDS(stem() + '.dds', built.bytes);
  };
  ui.saveRecipe.onclick = () => {
    if (built && confirmed()) ctx.save(stem() + '.painting.json', built.recipe);
  };
  ui.newVersion.onclick = () => {
    const { project, next } = revision();
    if (!next || updating) return;
    if ((ui.by.value.trim() !== project.by || ui.license.value.trim() !== project.license) &&
      !window.confirm('Restore the saved artist credit and license for this version? To use different details, cancel and make a copy.')) return;
    updating = true;
    saved = publishedAt = null;
    ui.by.value = project.by;
    ui.license.value = project.license;
    ui.version.value = next;
    ui.notes.value = '';
    ui.advanced.open = true;
    reviewProject();
    ui.version.focus();
    ui.version.select();
  };
  ui.copyProject.onclick = () => {
    if (!pinnedId) return;
    const taken = [...ctx.state.catalog.projects, { id: pinnedId }];
    pinnedId = '';
    updating = false;
    customId = true;
    saved = publishedAt = null;
    ui.version.value = '1.0.0';
    ui.id.value = suggestedId(ui.title.value.trim(), taken, built.recipe.output.sha256);
    ui.advanced.open = true;
    reviewProject();
    ui.id.focus();
    ui.id.select();
  };
  ui.project.oninput = event => {
    if (event.target === ui.id) customId = true;
    publishedAt = saved = null;
    reviewProject();
  };
  ui.exportProject.onclick = () => {
    const project = reviewProject();
    if (project) ctx.save(project.id + '-' + project.releases[0].manifest.version + '.project.json', project);
  };
  if (ui.add) ui.add.onclick = () => {
    if (ctx.state.mode !== 'local' || saved) return;
    const project = reviewProject();
    if (!project) return;
    return run('Saving to your local library…', async signal => {
      // Preserve every old release locally. The separate export contains
      // only this release so earlier private artwork never travels with it.
      const listing = updating ? validateProject({
        ...project, releases: [...revision().project.releases, ...project.releases]
      }) : project;
      await ctx.mutate('importProject', { project: listing });
      saved = project;
      pinnedId = project.id;
      updating = false;
      reviewProject();
      if (!signal.aborted && studio.isConnected) ctx.go('project/' + project.id);
    }, { cancellable: false });
  };

  // Retain a single draft in this tab while visiting project and profile views.
  // Close the previous bitmap on replacement. No source is written to storage.
  const observer = new MutationObserver(() => {
    if (root.contains(studio)) return;
    observer.disconnect();
    task?.abort();
    cancelAnimationFrame(animation);
    drag = null;
    ui.canvas.width = ui.canvas.height = 1;
  });
  function resume(current) {
    ctx = current;
    observer.observe(root, { childList: true });
    refresh();
  }
  resume(ctx);
}
