import { encodeDDS, readDDS } from '../tools/dds.mjs';

// Only the kit's own square atlases. Furniture comes from the player's client.
const targets = new Map([
  ['hull.dds', 'Exterior'], ['collar.dds', 'Exterior'], ['recess.dds', 'Exterior'],
  ['interior.dds', 'Interior'], ['console.dds', 'Interior']
]);

export const paintableZone = name => targets.get(name)?.toLowerCase();

const choices = `<div class="repaint-switch" role="group" aria-label="Repaint preview">
  <button type="button" data-repaint-mode="original">Original</button>
  <button type="button" data-repaint-mode="mine">Mine</button>
  <button type="button" data-repaint-mode="clear" title="Remove the local repaint">Clear</button>
</div>`;

// Apply the same limits to both formats before decoding any pixels.
function checkLayout(width, height, source) {
  const sizes = [];
  for (let size = 16; size <= 2048; size *= 2) {
    if (size >= source.width / 4 && size <= source.width * 4) sizes.push(size);
  }
  if (height !== width || !sizes.includes(width))
    throw Error('Use a square map with sides of ' + sizes.join(', ') + ' pixels and the same panel layout.');
}

function decodeRepaint(bytes, source) {
  const view = new DataView(bytes);
  if (bytes.byteLength <= 128 || view.getUint32(0, true) !== 0x20534444)
    throw Error('Choose a DDS file or export an opaque PNG with a .png extension.');
  const width = view.getUint32(16, true), height = view.getUint32(12, true);
  checkLayout(width, height, source);
  const levels = view.getUint32(28, true) || 1;
  if (levels !== 1 && levels !== 1 + Math.log2(width))
    throw Error('Rebuild all mip levels down to 1 × 1 or export only the top level.');
  try {
    return readDDS(bytes);
  } catch {
    throw Error('Re-export a complete legacy 2D DDS in Tools → Textures. Use BC1 for the original format.');
  }
}

async function convertPaint(bytes, source, signal, onProgress) {
  const { imageSize } = await import('../tools/texture.mjs');
  signal.throwIfAborted();
  const { width, height } = imageSize(bytes, true);
  checkLayout(width, height, source);
  const canvas = document.createElement('canvas');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    .catch(() => { throw Error('Cannot read the artwork. Export a new still PNG.'); });
  let pixels;
  try {
    signal.throwIfAborted();
    if (width !== bitmap.width || height !== bitmap.height)
      throw Error('The decoded image size differs from its PNG header. Export the image again.');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw Error('Could not open this image. Try a smaller PNG.');
    context.drawImage(bitmap, 0, 0);
    pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] !== 255)
        throw Error('This PNG has transparency. Hide the UV guide, flatten your paint onto an opaque background and export again.');
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
  // Preview the very same compressed mip chain offered for download.
  const dds = await encodeDDS({ width, height, pixels, format: 'BC1', mipmaps: true, signal, onProgress });
  signal.throwIfAborted();
  return { image: readDDS(dds), dds: new Blob([dds], { type: 'image/vnd-ms.dds' }) };
}

export function bindShipRepaint({ root, info, textures, scene, signal, onChange, available }) {
  const picker = root.querySelector('[data-repaint-picker]');
  const view = root.querySelector('[data-repaint-view]');
  const current = file => active?.mine && active.file === file ? active.image : textures.get(file);
  let selected, active, task, error = '';
  if (!scene || !picker || !view || signal.aborted) return { select() {}, current };
  const names = new Map(info.materials.map(m => [m.map, m.texture]));
  const known = new Set(names.values());
  const canvas = root.querySelector('.ship-scene');

  picker.innerHTML = `<button type="button" data-repaint-open aria-label="Try a repaint"
      aria-description="Choose an opaque PNG or DDS from this device">Try a repaint <small>PNG or DDS</small></button>
    <input type="file" accept=".png,.dds" hidden aria-label="Choose a local repaint">
    <div class="repaint-message" role="status"></div>
    <div class="repaint-active" hidden>
      <div class="repaint-name"></div>${choices}
      <button type="button" data-repaint-save aria-label="Save DDS" hidden>Save DDS <small></small></button>
    </div>`;
  view.innerHTML = `<span class="repaint-name"></span>${choices}`;
  const open = picker.querySelector('[data-repaint-open]');
  const save = picker.querySelector('[data-repaint-save]');
  const input = picker.querySelector('input');
  const message = picker.querySelector('.repaint-message');
  const detail = picker.querySelector('.repaint-active');
  const name = picker.querySelector('.repaint-name');
  const badge = view.querySelector('.repaint-name');
  const buttons = root.querySelectorAll('[data-repaint-mode]');

  function render() {
    const target = names.get(selected);
    const allowed = targets.has(target) && available(selected);
    picker.hidden = false;
    open.hidden = !allowed;
    open.disabled = !!task;
    // Export belongs to the conversion shown in the detail panel, even while
    // inspecting a different map or retrying a failed replacement.
    save.hidden = !active?.dds;
    if (!save.hidden) {
      save.querySelector('small').textContent = names.get(active.file) + ' · BC1 · ' + active.image.levels.length + ' levels';
      save.setAttribute('aria-label', 'Save DDS for ' + names.get(active.file) + ' from ' + active.name);
    }
    message.classList.toggle('is-error', !!error);
    message.textContent = task ? 'Reading repaint…' : error || (!allowed
      ? targets.has(target) ? 'Retry the missing model files to repaint this surface.'
        : 'Client furnishings are read-only. Choose a ship map for a repaint.'
      : active?.file === selected
        ? 'Choose ' + targets.get(target) + ' to see your repaint. It clears when you leave.'
        : 'Match the panel layout of ' + target + '. Your file stays in this tab.');
    view.hidden = detail.hidden = !active;
    if (!active) {
      name.textContent = badge.textContent = badge.title = '';
      return;
    }
    badge.textContent = names.get(active.file);
    name.textContent = badge.textContent + ' ← ' + active.name;
    badge.title = name.textContent;
    view.querySelector('.repaint-switch').setAttribute('aria-label', 'Compare ' + active.name + ' with ' + badge.textContent);
    for (const button of buttons) {
      const mode = button.dataset.repaintMode;
      if (mode !== 'clear') button.setAttribute('aria-pressed', String((mode === 'mine') === active.mine));
    }
  }

  function apply(next) {
    const previous = active?.file;
    scene.repaint(next?.file, next?.image, next?.mine);
    active = next;
    error = '';
    render();
    if (previous && previous !== next?.file) onChange(previous);
    if (next) onChange(next.file);
  }

  function cancelPending() {
    task?.abort();
    task = null;
  }

  function select(file) {
    if (selected === file || signal.aborted) return;
    cancelPending();
    selected = file;
    error = '';
    render();
  }

  open.addEventListener('click', () => input.click(), { signal });
  save.addEventListener('click', () => {
    if (save.hidden || !active?.dds) return;
    const link = document.createElement('a');
    const url = URL.createObjectURL(active.dds);
    link.download = names.get(active.file).replace(/\.dds$/, '-repaint.dds');
    link.href = url;
    link.click();
    active.exportRequested = true;
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }, { signal });
  input.addEventListener('change', async () => {
    const file = input.files[0], target = names.get(selected);
    input.value = '';
    if (!file || !targets.has(target) || !available(selected)) return;
    cancelPending();
    task = new AbortController();
    const pending = task.signal;
    const source = textures.get(selected);
    error = '';
    render();
    try {
      if (!/\.(dds|png)$/i.test(file.name) || !file.size || file.size > 24 * 1024 * 1024)
        throw Error('Choose a local PNG or DDS file up to 24 MiB.');
      const original = file.name.toLowerCase().replace(/\.png$/, '.dds');
      if (known.has(original) && original !== target)
        throw Error(targets.has(original) ? 'Select ' + original + ' first to match this file.' :
          'This file names a client furnishing. Choose a ship repaint instead.');
      const bytes = await file.arrayBuffer().catch(() => { throw Error('Could not read this file. Choose a local copy.'); });
      if (pending.aborted) return;
      if (bytes.byteLength !== file.size) throw Error('The read was incomplete. Choose a local copy.');
      let step = -1;
      const progress = value => {
        const percent = Math.floor(value * 10) * 10;
        if (pending.aborted || percent === step) return;
        step = percent;
        message.textContent = 'Building DDS… ' + percent + '%';
      };
      const paint = /\.png$/i.test(file.name)
        ? await convertPaint(bytes, source, pending, progress)
        : { image: decodeRepaint(bytes, source) };
      if (pending.aborted) return;
      task = null;
      if (active?.dds && !active.exportRequested &&
          !window.confirm('Replace the unsaved repaint for ' + names.get(active.file) + ' with ' + file.name +
            '? Cancel to keep it and save its DDS first.')) {
        render();
        return;
      }
      apply({ file: selected, name: file.name, ...paint, mine: true });
    } catch (e) {
      if (pending.aborted) return;
      task = null;
      error = e.message + (active ? ' Your repaint for ' + names.get(active.file) + ' is unchanged.' : '');
      render();
    }
  }, { signal });
  for (const button of buttons) {
    button.addEventListener('click', () => {
      if (!active) return;
      const mode = button.dataset.repaintMode;
      if (mode === 'clear' && active.dds && !active.exportRequested &&
          !window.confirm('Clear the unsaved repaint for ' + names.get(active.file) + '?')) return;
      cancelPending();
      apply(mode === 'clear' ? null : { ...active, mine: mode === 'mine' });
      if (view.contains(button)) canvas.focus({ preventScroll: true });
      else if (mode === 'clear' && !open.hidden) open.focus({ preventScroll: true });
    }, { signal });
  }
  signal.addEventListener('abort', () => {
    cancelPending();
    const previous = active?.file;
    active = null;
    scene = null;
    picker.hidden = view.hidden = true;
    picker.replaceChildren();
    view.replaceChildren();
    if (previous && root.isConnected) onChange(previous);
  }, { once: true });
  select([...names.keys()].find(file => names.get(file) === 'hull.dds'));
  return { select, current };
}
