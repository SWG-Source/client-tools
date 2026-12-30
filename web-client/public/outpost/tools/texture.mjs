import { ddsLayout, encodeDDS, readDDS } from './dds.mjs';
import { parseData } from '../parse.mjs';

const SCHEMA = 'outpost.texture-recipe/1';
// A trip to another tool in the same tab should not discard a composition.
const sessions = new WeakMap();
const MIB = 1024 * 1024;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const dimensions = ({ width, height }) => `${width} × ${height}`;
const sizes = [[256, 256], [512, 512], [1024, 1024], [2048, 2048], [1024, 512], [512, 1024]];
const formats = {
  BC1: ['BC1 · DXT1', 'Smallest file. Alpha below 128 becomes transparent. All other pixels become opaque.'],
  BC2: ['BC2 · DXT3', 'Stores 16 possible alpha values per pixel. Useful for hard edges and stepped opacity.'],
  BC3: ['BC3 · DXT5', 'Compressed color with interpolated alpha for soft edges and translucent artwork.'],
  BGRA8: ['BGRA8 · Uncompressed', 'Preserves all four 8-bit channels of the finished image. Larger than block compression.']
};

function byteSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < MIB ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / MIB).toFixed(2)} MiB`;
}

function fields(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

// A recipe describes a composition. It never opens a path or embeds source bytes.
function validateRecipe(recipe, source, overlay) {
  if (!fields(recipe, ['schema', 'width', 'height', 'opening', 'mode', 'zoom', 'x', 'y', 'alpha', 'matte', 'format', 'mipmaps'])
      || recipe.schema !== SCHEMA) throw Error('Choose a texture recipe exported by this editor.');
  const { width, height, opening, mode, zoom, x, y, alpha, matte, format, mipmaps } = recipe;
  const layout = ddsLayout(width, height, format, mipmaps);
  if (opening !== null) {
    if (!overlay) throw Error('Open a DDS and add the painting artwork before loading this recipe.');
    if (width !== source.width || height !== source.height)
      throw Error(`This painting recipe needs a ${dimensions(recipe)} DDS as its base.`);
    if (!fields(opening, ['x', 'y', 'width', 'height']) || !integer(opening.x, 0, width - 1)
        || !integer(opening.y, 0, height - 1) || !integer(opening.width, 1, width - opening.x)
        || !integer(opening.height, 1, height - opening.y))
      throw Error('Keep the entire opening inside the DDS. Use whole pixels, measured from the top left.');
  } else if (overlay) throw Error('Remove the painting layer to use a full-image recipe.');
  if (!['crop', 'fit', 'stretch'].includes(mode) || !integer(zoom, 100, 400)
      || !integer(x, 0, 100) || !integer(y, 0, 100))
    throw Error('The framing settings are outside the supported range.');
  if (!['keep', 'matte', 'frame'].includes(alpha) || (alpha === 'frame' && !opening)
      || typeof matte !== 'string' || !/^#[\da-f]{6}$/i.test(matte))
    throw Error('Choose a supported alpha mode and background color.');
  return layout;
}

function defaultSize(source) {
  const scale = Math.min(1, 4096 / Math.max(source.width, source.height));
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale))
  };
}

function initialRecipe(source, painting) {
  const { width, height } = defaultSize(source);
  const format = Object.hasOwn(formats, source.format) ? source.format : source.levels ? 'BGRA8' : 'BC3';
  return {
    schema: SCHEMA, width, height, format, mipmaps: true,
    opening: painting ? { x: 0, y: 0, width, height } : null,
    mode: painting ? 'crop' : 'fit', zoom: 100, x: 50, y: 50,
    alpha: painting ? 'frame' : 'keep', matte: '#181d25'
  };
}

function checkSize(width, height) {
  if (!width || !height || width > 8192 || height > 8192 || width * height > 24000000)
    throw Error('Use a still image up to 24 megapixels and 8,192 pixels per side.');
  return { width, height };
}

// Check the encoded dimensions before asking the browser to allocate a bitmap.
// Skip JPEG metadata by declared length, including any EXIF thumbnails.
export function imageSize(bytes, png) {
  const v = new DataView(bytes), n = v.byteLength;
  const invalid = Error('Choose a still PNG or a baseline or progressive JPEG with a matching extension.');
  if (n < 24) throw invalid;
  if (png) {
    if (v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a
        || v.getUint32(8) !== 13 || v.getUint32(12) !== 0x49484452) throw invalid;
    const size = checkSize(v.getUint32(16), v.getUint32(20));
    for (let i = 33; i + 12 <= n;) {
      const length = v.getUint32(i), type = v.getUint32(i + 4);
      i += length + 12;
      if (i > n || type === 0x49484452 || type === 0x6163544c) throw invalid;
      if (type === 0x49444154) return size;
    }
  } else if (v.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 4 <= n;) {
      if (v.getUint8(i++) !== 0xff) throw invalid;
      while (i < n && v.getUint8(i) === 0xff) i++;
      if (i + 3 > n) throw invalid;
      const marker = v.getUint8(i++), length = v.getUint16(i);
      if (length < 2 || i + length > n || marker === 0xda) throw invalid;
      if (marker >= 0xc0 && marker <= 0xc2 && length >= 8)
        return checkSize(v.getUint16(i + 5), v.getUint16(i + 3));
      i += length;
    }
  }
  throw invalid;
}

function context(canvas, width, height) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) throw Error('The browser could not allocate this canvas. Try a smaller image.');
  g.clearRect(0, 0, width, height);
  g.imageSmoothingQuality = 'high';
  return g;
}

function bitmapOf({ width, height, pixels }) {
  const canvas = document.createElement('canvas');
  const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  context(canvas, width, height).putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

async function openFile(file, painting) {
  if (!(file instanceof File) || !file.size) throw Error('Choose a nonempty local file.');
  const dds = /\.dds$/i.test(file.name), png = /\.png$/i.test(file.name);
  if (painting && dds) throw Error('Use a PNG or JPEG for the painting layer.');
  if (!dds && !png && !/\.jpe?g$/i.test(file.name)) throw Error('Choose a PNG, JPEG or DDS file.');
  if (file.size > (dds ? 96 : 32) * MIB) throw Error('Use a DDS up to 96 MiB or an image up to 32 MiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw Error('Could not read the entire file. Choose a local copy.');
  const meta = { name: file.name, byteLength: file.size };
  if (dds) {
    const texture = readDDS(bytes);
    const blocks = texture.format.startsWith('BC') ? bytes : null;
    return { ...meta, ...texture, blocks, bitmap: bitmapOf(texture.levels[0]) };
  }
  const size = imageSize(bytes, png);
  const blob = new Blob([bytes], { type: png ? 'image/png' : 'image/jpeg' });
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw Error('Could not decode this image. Save a fresh PNG or JPEG and open it again.');
  });
  const { width, height } = bitmap;
  if (!(width === size.width && height === size.height || width === size.height && height === size.width)) {
    bitmap.close();
    throw Error('The image dimensions do not match its header.');
  }
  return { ...meta, width, height, bitmap, format: png ? 'PNG' : 'JPEG' };
}

function release(image) {
  if (!image) return;
  if (image.bitmap.close) image.bitmap.close();
  else image.bitmap.width = image.bitmap.height = 0;
}

function placement({ width, height }, recipe) {
  const box = recipe.opening || recipe;
  if (recipe.mode === 'stretch') return { x: 0, y: 0, width: box.width, height: box.height };
  const sx = box.width / width, sy = box.height / height;
  const scale = recipe.mode === 'fit' ? Math.min(sx, sy) : Math.max(sx, sy) * recipe.zoom / 100;
  width *= scale;
  height *= scale;
  return {
    x: (box.width - width) * recipe.x / 100, y: (box.height - height) * recipe.y / 100,
    width, height
  };
}

// The full-resolution output and the responsive preview use the same transform.
// No selection guides, checkerboards or channel filters enter the export.
function paint(g, source, overlay, recipe, patchOnly = false) {
  const art = overlay || source;
  const box = recipe.opening || recipe, dest = placement(art, recipe);
  const x = overlay ? box.x : 0, y = overlay ? box.y : 0;
  g.save();
  if (!patchOnly && overlay) g.drawImage(source.bitmap, 0, 0);
  if (!patchOnly) g.translate(x, y);
  g.beginPath();
  g.rect(0, 0, box.width, box.height);
  g.clip();
  if (recipe.alpha === 'frame' && !patchOnly) g.globalCompositeOperation = 'source-atop';
  else if (recipe.alpha === 'matte') {
    g.fillStyle = recipe.matte;
    g.fillRect(0, 0, box.width, box.height);
  } else g.clearRect(0, 0, box.width, box.height);
  g.drawImage(art.bitmap, dest.x, dest.y, dest.width, dest.height);
  g.restore();
}

function composePixels(source, overlay, recipe) {
  const { width, height } = recipe.opening || recipe;
  // Avoid a premultiplied canvas round trip for untouched DDS pixels.
  if (!overlay && source.levels && recipe.alpha === 'keep' && source.width === width
      && source.height === height && (recipe.mode !== 'crop' || recipe.zoom === 100))
    return source.levels[0].pixels;
  const canvas = document.createElement('canvas');
  const g = context(canvas, width, height);
  paint(g, source, overlay, recipe, true);
  const patch = g.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  if (!overlay) return patch;
  const original = source.levels[0].pixels, result = original.slice();
  for (let row = 0; row < height; row++) {
    const start = 4 * ((recipe.opening.y + row) * source.width + recipe.opening.x);
    const from = 4 * row * width;
    if (recipe.alpha !== 'frame') {
      result.set(patch.subarray(from, from + width * 4), start);
      continue;
    }
    // Blend straight RGB without premultiplying the original. Preserve all
    // original bytes under transparent artwork and in unpainted fit margins.
    for (let i = start, j = from; i < start + width * 4; i += 4, j += 4) {
      const a = patch[j + 3];
      if (!a || !original[i + 3]) continue;
      for (let k = 0; k < 3; k++)
        result[i + k] = Math.round((a * patch[j + k] + (255 - a) * original[i + k]) / 255);
    }
  }
  return result;
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function numberField(key, label, value, min = 1) {
  return `<label class="field">${label}<input data-tx="${key}" type="number" min="${min}"
    max="4096" step="1" inputmode="numeric" value="${value}" required></label>`;
}

function slider(key, label, value, min, max) {
  return `<label class="tx-slider"><span>${label}</span><input data-tx="${key}" type="range"
    min="${min}" max="${max}" value="${value}"><output data-tx="${key}Value">${value}%</output></label>`;
}

export function renderTexture({ icon }) {
  return `<article class="tx-editor" data-texture>
    <nav class="crumb" aria-label="Breadcrumb"><a href="#tools">Creator tools</a>${icon('next')}<strong>Texture editor</strong></nav>
    <header class="pair tx-heading">
      <div class="column">
        <h1>Texture editor</h1>
        <p>Frame artwork, inspect mipmaps and export a 2D DDS.</p>
      </div>
      <span class="notice">${icon('lock')} Files stay in this tab</span>
    </header>
    <div class="callout error tx-error" role="alert" data-tx="error" hidden></div>
    <div class="tx-workspace">
      <div class="stack full">
        <section class="tx-monitor full" aria-label="Texture preview">
          <input data-tx="file" type="file" accept=".dds,.png,.jpg,.jpeg" aria-label="Open texture or artwork" hidden>
          <input data-tx="art" type="file" accept=".png,.jpg,.jpeg" aria-label="Choose painting artwork" hidden>
          <input data-tx="recipe" type="file" accept=".json" aria-label="Open framing recipe" hidden>
          <div class="tx-toolbar pair" data-tx="sourceBar" hidden>
            <div class="column flex">
              <bdi class="wrap" data-tx="name"></bdi>
              <span class="small" data-tx="metadata"></span>
            </div>
            <div class="row">
              <button type="button" class="smallbtn soft" data-tx="replace">${icon('image')} Open file</button>
              <button type="button" class="tool" data-tx="close" aria-label="Close file" title="Close file">${icon('close')}</button>
            </div>
          </div>
          <div class="tx-toolbar pair" data-tx="viewBar" hidden>
            <div class="tx-segment" role="group" aria-label="Preview image">
              <button type="button" data-view="original" aria-pressed="false">Source</button>
              <button type="button" data-view="edit" aria-pressed="true">Edit</button>
              <button type="button" data-view="output" aria-pressed="false" disabled>Built DDS</button>
            </div>
            <div class="row">
              <button type="button" class="smallbtn soft" data-tx="alphaView" aria-pressed="false">Alpha</button>
              <select data-tx="scale" aria-label="Preview scale" class="selector">
                <option value="0">Fit view</option><option value="1">100%</option><option value="4">400%</option>
              </select>
            </div>
          </div>
          <div class="tx-stage" data-tx="stage" data-drop="Open as source">
            <div class="tx-intake" data-tx="intake">
              <div class="tx-illustration" aria-hidden="true">
                <div class="tx-sheet"></div>
                <div class="tx-sheet"></div>
                <div class="tx-sheet">${icon('image')}</div>
              </div>
              <h2>Start with your artwork</h2>
              <p>Drop a PNG, JPEG or DDS here.</p>
              <button type="button" class="btn primary" data-tx="choose">${icon('plus')} Open file</button>
              <small>PNG or JPEG up to 32 MiB · DDS up to 96 MiB</small>
            </div>
            <canvas data-tx="preview" width="1" height="1" role="img" aria-label="Texture preview" hidden></canvas>
          </div>
          <div class="tx-toolbar pair" data-tx="previewBar" hidden>
            <div class="row">
              <span class="mono" data-tx="readout"></span>
              <select class="selector" data-tx="level" aria-label="Mip level" hidden></select>
            </div>
            <button class="smallbtn soft" type="button" data-tx="png">${icon('download')} Save PNG</button>
          </div>
          <div class="tx-toolbar tx-painting pair" data-tx="layerBar" hidden>
            <div class="column flex">
              <strong data-tx="layerTitle">Painting layer</strong>
              <span class="small wrap" data-tx="layerInfo"></span>
            </div>
            <div class="row">
              <button type="button" class="smallbtn" data-tx="addArt">${icon('plus')} Add artwork</button>
              <button type="button" class="smallbtn soft" data-tx="removeArt" hidden>Remove</button>
            </div>
          </div>
        </section>
        <div class="tx-caption small" data-tx="hint" role="status">
          Use files you created or have permission to edit. Exports are new downloads.
        </div>
        <details class="tx-help">
          <summary>How do I replace the image inside a painting?</summary>
          <ol>
            <li>Open your base DDS, then choose <strong>Add artwork</strong> and select a PNG or JPEG.</li>
            <li>Enter the opening’s top-left corner, width and height in texture pixels. The gold outline marks the area you are editing.</li>
            <li>Use <strong>Crop</strong> to fill the opening or <strong>Fit</strong> to keep the whole image. Check the alpha channel and the rebuilt mipmaps before downloading.</li>
          </ol>
          <p>Measure the opening yourself. The editor has no game asset list or frame mappings. It cannot install textures or add items.</p>
        </details>
      </div>
      <div class="tx-panel">
        <fieldset data-tx="settings" disabled>
          <section class="tx-section">
            <div class="pair">
              <h2 data-tx="sizeTitle">Canvas size</h2>
              <button type="button" class="lnk" data-tx="reset">${icon('refresh')} Reset</button>
            </div>
            <div class="tx-fields" data-tx="sizeFields">
              ${numberField('width', 'Width · px', 512)}${numberField('height', 'Height · px', 512)}
              <label class="field tx-wide">Resize to
                <select data-tx="preset">
                  <option value="">Custom</option><option value="source">Source size · up to 4096</option>
                  ${sizes.map(([w, h]) => `<option value="${w}x${h}">${w} × ${h}</option>`).join('')}
                </select>
              </label>
            </div>
            <div class="tx-fields" data-tx="opening" hidden>
              ${numberField('left', 'Left · px', 0, 0)}${numberField('top', 'Top · px', 0, 0)}
              ${numberField('across', 'Width · px', 512)}${numberField('down', 'Height · px', 512)}
              <small class="tx-wide">Measured from the top left. The base DDS keeps its original size.</small>
            </div>
            <div class="tx-segment" role="group" aria-label="Image placement">
              <button type="button" data-mode="crop" aria-pressed="false">Crop</button>
              <button type="button" data-mode="fit" aria-pressed="true">Fit</button>
              <button type="button" data-mode="stretch" aria-pressed="false">Stretch</button>
            </div>
            <span class="small" data-tx="placement">Keep the whole picture inside the canvas.</span>
            <div class="tx-sliders" data-tx="sliders">
              ${slider('zoom', 'Zoom', 100, 100, 400)}
              ${slider('x', 'Horizontal', 50, 0, 100)}
              ${slider('y', 'Vertical', 50, 0, 100)}
            </div>
            <div class="tx-alpha">
              <label class="field">Transparency
                <select data-tx="alpha">
                  <option value="keep">Use artwork alpha</option>
                  <option value="matte">Fill with a color</option>
                  <option value="frame" data-tx="frameOption" hidden>Keep base alpha</option>
                </select>
              </label>
              <label class="field" data-tx="fill" hidden>Fill<input type="color" value="#181d25" data-tx="matte"></label>
            </div>
          </section>
          <section class="tx-section">
            <h2>DDS output</h2>
            <label class="field">Format
              <select data-tx="format">
                ${Object.entries(formats).map(([key, [label]]) => `<option value="${key}" ${key === 'BC3' ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </label>
            <small data-tx="formatNote">${formats.BC3[1]}</small>
            <label class="tx-mips"><input type="checkbox" data-tx="mipmaps" checked aria-describedby="tx-filter"> Rebuild mipmaps to 1 × 1</label>
            <small id="tx-filter">For color artwork only. This filter averages colors and cannot normalize surface normals or preserve cutout coverage. For a normal map, clear this option to export the top level, then generate lower levels with a normal-map tool.</small>
            <div class="tx-estimate" data-tx="estimate">Open a file to calculate output size.</div>
            <small class="warm" data-tx="caution" hidden></small>
            <button type="button" class="btn primary full" data-tx="build">${icon('layers')} Build DDS</button>
            <button type="button" class="btn primary full" data-tx="download" hidden>${icon('download')} Download DDS</button>
            <bdi class="mono wrap" data-tx="filename"></bdi>
          </section>
          <section class="tx-section">
            <h2>Framing recipe</h2>
            <small>Reuse this layout and compression with other artwork. Recipes contain settings only.</small>
            <div class="row">
              <button class="smallbtn" type="button" data-tx="saveRecipe">Save recipe</button>
              <button class="smallbtn soft" type="button" data-tx="loadRecipe">Load recipe</button>
            </div>
          </section>
        </fieldset>
        <div class="tx-section" data-tx="progressBar" hidden>
          <div class="pair"><strong data-tx="progressText" role="status"></strong>
            <button type="button" class="smallbtn soft" data-tx="cancel">Cancel</button></div>
          <progress class="full" data-tx="progress" max="1"></progress>
        </div>
      </div>
    </div>
  </article>`;
}

// Preview color and alpha are display choices only. Save PNG uses this same
// drawing path, at native resolution with the opening outline disabled.
function drawImage(canvas, source, overlay, recipe, level, showAlpha, fit, guides) {
  const { width, height } = level || recipe;
  const longest = Math.max(width, height);
  const scale = fit ? clamp(longest, 480, 1440) / longest : 1;
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const g = context(canvas, w, h);
  g.save();
  g.scale(w / width, h / height);
  if (level) {
    const image = level.bitmap || (source.levels?.[0] === level ? source.bitmap : bitmapOf(level));
    g.imageSmoothingEnabled = scale <= 1;
    g.drawImage(image, 0, 0);
    if (image !== source.bitmap) image.width = image.height = 0;
  } else paint(g, source, overlay, recipe);
  g.restore();
  if (showAlpha) {
    const data = g.getImageData(0, 0, w, h);
    for (let i = 0; i < data.data.length; i += 4) {
      const alpha = data.data[i + 3];
      data.data[i] = data.data[i + 1] = data.data[i + 2] = alpha;
      data.data[i + 3] = 255;
    }
    g.putImageData(data, 0, 0);
  }
  if (!level && guides && recipe.opening) {
    const box = recipe.opening;
    const rect = [box.x * w / width, box.y * h / height, box.width * w / width, box.height * h / height];
    g.save();
    g.lineWidth = Math.max(1, Math.max(w, h) / 500);
    g.strokeStyle = '#14171d';
    g.strokeRect(...rect);
    g.setLineDash([6, 5]);
    g.strokeStyle = '#ffc477';
    g.strokeRect(...rect);
    g.restore();
  }
}

export function bindTexture({ root }) {
  const editor = root.querySelector('[data-texture]');
  if (!editor) return;
  const previous = sessions.get(root);
  if (previous) {
    if (previous.editor !== editor) editor.replaceWith(previous.editor);
    previous.resume();
    return;
  }
  const ui = Object.fromEntries([...editor.querySelectorAll('[data-tx]')].map(node => [node.dataset.tx, node]));
  const views = [...editor.querySelectorAll('[data-view]')];
  const modes = [...editor.querySelectorAll('[data-mode]')];
  let source, overlay, compiled, recipe, beforePainting, task, frame, drag;
  let view = 'edit', mode = 'fit', alpha = false;
  const fileStem = () => source.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').slice(0, 90) || 'texture';

  function report(message = '') {
    ui.error.hidden = !message;
    ui.error.textContent = message;
  }

  function lock() {
    ui.settings.disabled = !source || !!task;
    for (const button of [ui.choose, ui.replace, ui.close, ui.addArt, ui.removeArt]) button.disabled = !!task;
    ui.png.disabled = !!task || !recipe;
    ui.progressBar.hidden = !task;
    editor.setAttribute('aria-busy', String(!!task));
  }

  async function job(title, work, cancellable = false) {
    if (task) return;
    task = new AbortController();
    report();
    ui.progressText.textContent = title;
    ui.progress.removeAttribute('value');
    ui.cancel.hidden = !cancellable;
    lock();
    try {
      await work(task.signal);
    } catch (error) {
      if (!task.signal.aborted) report(error.message || 'Could not finish this operation.');
      else ui.hint.textContent = 'Build canceled. Your edits are still here.';
    } finally {
      task = null;
      lock();
    }
  }

  function readControls() {
    const value = key => ui[key].valueAsNumber;
    return {
      schema: SCHEMA, width: value('width'), height: value('height'), format: ui.format.value,
      mipmaps: ui.mipmaps.checked, mode, zoom: value('zoom'), x: value('x'), y: value('y'),
      alpha: ui.alpha.value, matte: ui.matte.value,
      opening: overlay ? { x: value('left'), y: value('top'), width: value('across'), height: value('down') } : null
    };
  }

  function loadControls(next) {
    validateRecipe(next, source, overlay);
    for (const key of ['width', 'height', 'format', 'alpha', 'matte', 'zoom', 'x', 'y']) ui[key].value = next[key];
    mode = next.mode;
    ui.mipmaps.checked = next.mipmaps;
    if (next.opening) {
      const { x, y, width, height } = next.opening;
      ui.left.value = x;
      ui.top.value = y;
      ui.across.value = width;
      ui.down.value = height;
    }
    const base = defaultSize(source);
    const size = `${next.width}x${next.height}`;
    ui.preset.value = base.width === next.width && base.height === next.height ? 'source'
      : sizes.some(([w, h]) => `${w}x${h}` === size) ? size : '';
    update();
  }

  const levels = () => view === 'output' ? compiled.levels : view === 'original' ? source.levels || [source] : null;
  const current = () => levels()?.[Number(ui.level.value)] || null;

  function preview() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!source || !recipe || !editor.isConnected) return;
      try {
        const level = current();
        ui.stage.dataset.scale = ui.scale.value;
        ui.stage.classList.toggle('tx-pan', !level && mode !== 'stretch' && !(ui.x.disabled && ui.y.disabled));
        const label = view === 'original' ? 'Source' : view === 'edit' ? 'Edit' : compiled.format;
        ui.readout.textContent = `${label} · ${dimensions(level || recipe)}${alpha ? ' · Alpha' : ''}`;
        ui.preview.setAttribute('aria-label', ui.readout.textContent);
        drawImage(ui.preview, source, overlay, recipe, level, alpha, ui.scale.value === '0', true);
      } catch (error) {
        report(error.message);
      }
    });
  }

  function selectView(next) {
    if (!source || (next === 'output' && !compiled)) return;
    const mip = ui.level.selectedIndex;
    view = next;
    for (const button of views) {
      button.setAttribute('aria-pressed', String(button.dataset.view === next));
      button.disabled = button.dataset.view === 'output' && !compiled;
    }
    const images = levels();
    ui.level.hidden = !images || images.length < 2;
    ui.level.replaceChildren(...(images || []).map((level, i) => new Option(`Mip ${i} · ${dimensions(level)}`, i)));
    if (images && mip > 0 && mip < images.length) ui.level.selectedIndex = mip;
    preview();
  }

  function update() {
    report();
    compiled = null;
    ui.download.hidden = true;
    ui.build.hidden = false;
    ui.filename.textContent = `${fileStem()}-edited.dds`;
    ui.fill.hidden = ui.alpha.value !== 'matte';
    ui.formatNote.textContent = formats[ui.format.value][1];
    ui.sliders.hidden = mode === 'stretch';
    ui.zoom.parentElement.hidden = mode !== 'crop';
    for (const key of ['x', 'y', 'zoom']) ui[key + 'Value'].textContent = ui[key].value + '%';
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    ui.placement.textContent = {
      crop: 'Fill the opening. Drag to reframe or use the sliders.',
      fit: 'Keep the whole picture. Position it within the extra space.',
      stretch: 'Match both edges exactly. The picture can change shape.'
    }[mode];
    let layout;
    try {
      recipe = readControls();
      layout = validateRecipe(recipe, source, overlay);
    } catch (error) {
      recipe = null;
      ui.estimate.textContent = error.message;
      ui.estimate.classList.add('warn');
      ui.caution.hidden = true;
      ui.build.disabled = ui.saveRecipe.disabled = ui.png.disabled = true;
      ui.preview.hidden = true;
      ui.previewBar.hidden = ui.viewBar.hidden = true;
      return;
    }
    ui.preview.hidden = ui.previewBar.hidden = ui.viewBar.hidden = false;
    ui.build.disabled = ui.saveRecipe.disabled = ui.png.disabled = false;
    ui.estimate.classList.remove('warn');
    const count = layout.levels.length;
    ui.estimate.textContent = `${dimensions(recipe)} · ${count} level${count === 1 ? '' : 's'} · ${byteSize(layout.byteLength)}`;
    ui.estimate.title = `${layout.byteLength.toLocaleString()} bytes including the DDS header`;
    const box = recipe.opening || recipe, dest = placement(overlay || source, recipe);
    ui.x.disabled = Math.abs(box.width - dest.width) < 0.001;
    ui.y.disabled = Math.abs(box.height - dest.height) < 0.001;
    const notices = [];
    if ((recipe.width & (recipe.width - 1)) || (recipe.height & (recipe.height - 1)))
      notices.push('Check that the target accepts dimensions that are not powers of two.');
    if (overlay && source.blocks && source.format === recipe.format) {
      const { x, y, width, height } = recipe.opening;
      if (x % 4 || y % 4 || ((x + width) % 4 && x + width !== recipe.width)
          || ((y + height) % 4 && y + height !== recipe.height))
        notices.push('Compression affects 4 × 4 blocks. Align the opening to that grid to protect frame colors at the edges.');
    }
    if (source.levels && (source.format !== recipe.format || source.levels.length !== count
        || recipe.width !== source.width || recipe.height !== source.height))
      notices.push('This changes the source DDS format, size or mip count.');
    ui.caution.hidden = !notices.length;
    ui.caution.textContent = notices.join(' ');
    ui.hint.textContent = overlay
      ? 'The dashed line marks the opening. It stays out of the file. Check the result under Built DDS.'
      : 'Use Source to see the original. Build DDS to inspect the actual compressed pixels and mipmaps.';
    selectView('edit');
  }

  function showLayer() {
    ui.layerBar.hidden = !source.levels;
    ui.layerTitle.textContent = overlay ? 'Painting artwork' : 'Painting layer';
    ui.stage.dataset.drop = overlay ? 'Replace painting artwork' : 'Open as source';
    ui.layerInfo.textContent = overlay ? `${overlay.name} · ${dimensions(overlay)}`
      : 'Place a PNG or JPEG inside this DDS.';
    ui.addArt.textContent = overlay ? 'Replace artwork' : 'Add artwork';
    ui.removeArt.hidden = !overlay;
    ui.sizeTitle.textContent = overlay ? 'Painting opening' : 'Canvas size';
    ui.sizeFields.hidden = !!overlay;
    ui.opening.hidden = !overlay;
    ui.frameOption.hidden = ui.frameOption.disabled = !overlay;
  }

  function clear() {
    sessions.delete(root);
    cancelAnimationFrame(frame);
    release(source);
    release(overlay);
    source = overlay = beforePainting = recipe = compiled = drag = null;
    ui.preview.width = ui.preview.height = 1;
    ui.sourceBar.hidden = ui.previewBar.hidden = ui.viewBar.hidden = ui.layerBar.hidden = ui.preview.hidden = true;
    ui.intake.hidden = false;
    ui.stage.classList.remove('tx-pan');
    ui.hint.textContent = 'Use files you created or have permission to edit. Exports are new downloads.';
    report();
    lock();
  }

  function open(file, painting = false) {
    if (!file || task || (painting && !source?.levels)) return;
    job('Reading file…', async signal => {
      const image = await openFile(file, painting);
      if (signal.aborted) { release(image); return; }
      if (painting) {
        if (!overlay) beforePainting = recipe;
        release(overlay);
        overlay = image;
        showLayer();
        loadControls(recipe?.opening ? recipe : {
          ...initialRecipe(source, true), format: ui.format.value, mipmaps: ui.mipmaps.checked
        });
      } else {
        clear();
        source = image;
        sessions.set(root, { editor, resume });
        ui.name.textContent = source.name;
        const levelCount = source.levels ? ` · ${source.levels.length} mip level${source.levels.length === 1 ? '' : 's'}` : '';
        ui.metadata.textContent = `${dimensions(source)} · ${source.format}${levelCount} · ${byteSize(source.byteLength)}`;
        ui.sourceBar.hidden = false;
        ui.intake.hidden = true;
        ui.scale.value = '0';
        alpha = false;
        ui.alphaView.setAttribute('aria-pressed', 'false');
        showLayer();
        loadControls(initialRecipe(source, false));
      }
      selectView('edit');
    });
  }

  ui.choose.onclick = ui.replace.onclick = () => ui.file.click();
  ui.addArt.onclick = () => ui.art.click();
  for (const input of [ui.file, ui.art]) input.onchange = () => {
    open(input.files[0], input === ui.art);
    input.value = '';
  };
  ui.close.onclick = () => {
    clear();
    // Reset the inactive panel as well as releasing all user-selected bytes.
    editor.replaceWith(defaults);
    bindTexture({ root });
    defaults.querySelector('[data-tx="choose"]').focus();
  };
  ui.removeArt.onclick = () => {
    release(overlay);
    overlay = null;
    showLayer();
    loadControls(beforePainting || initialRecipe(source, false));
    beforePainting = null;
  };
  ui.stage.ondragover = event => {
    event.preventDefault();
    if (!task && event.dataTransfer.types.includes('Files')) {
      event.dataTransfer.dropEffect = 'copy';
      ui.stage.classList.add('tx-over');
    }
  };
  ui.stage.ondragleave = event => {
    if (!ui.stage.contains(event.relatedTarget)) ui.stage.classList.remove('tx-over');
  };
  ui.stage.ondrop = event => {
    event.preventDefault();
    ui.stage.classList.remove('tx-over');
    if (task) return;
    const files = event.dataTransfer.files;
    if (files.length !== 1) { report('Drop one file at a time.'); return; }
    open(files[0], !!overlay);
  };

  ui.settings.oninput = event => {
    if (!source || task) return;
    if (event.target === ui.preset && ui.preset.value) {
      const [width, height] = ui.preset.value.split('x').map(Number);
      const size = ui.preset.value === 'source' ? defaultSize(source) : { width, height };
      ui.width.value = size.width;
      ui.height.value = size.height;
    }
    if (event.target === ui.width || event.target === ui.height) ui.preset.value = '';
    update();
  };
  for (const button of modes) button.onclick = () => {
    mode = button.dataset.mode;
    update();
  };
  for (const button of views) button.onclick = () => selectView(button.dataset.view);
  ui.reset.onclick = () => loadControls(initialRecipe(source, !!overlay));
  ui.scale.onchange = ui.level.onchange = preview;
  ui.alphaView.onclick = () => {
    alpha = !alpha;
    ui.alphaView.setAttribute('aria-pressed', String(alpha));
    preview();
  };

  ui.preview.onpointerdown = event => {
    if (task || !recipe || view !== 'edit' || !ui.stage.classList.contains('tx-pan')
        || !event.isPrimary || event.button !== 0) return;
    const box = recipe.opening || recipe, dest = placement(overlay || source, recipe);
    const rect = ui.preview.getBoundingClientRect();
    const x = (event.clientX - rect.left) * recipe.width / rect.width;
    const y = (event.clientY - rect.top) * recipe.height / rect.height;
    if (overlay && (x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height)) return;
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY, startX: recipe.x, startY: recipe.y,
      dx: (box.width - dest.width) * rect.width / recipe.width,
      dy: (box.height - dest.height) * rect.height / recipe.height
    };
    ui.preview.setPointerCapture(drag.id);
  };
  ui.preview.onpointermove = event => {
    if (task || !drag || drag.id !== event.pointerId || view !== 'edit') return;
    if (!ui.x.disabled) ui.x.value = clamp(Math.round(drag.startX + (event.clientX - drag.x) * 100 / drag.dx), 0, 100);
    if (!ui.y.disabled) ui.y.value = clamp(Math.round(drag.startY + (event.clientY - drag.y) * 100 / drag.dy), 0, 100);
    update();
  };
  ui.preview.onlostpointercapture = () => { drag = null; };

  ui.loadRecipe.onclick = () => ui.recipe.click();
  ui.recipe.onchange = () => {
    const file = ui.recipe.files[0];
    ui.recipe.value = '';
    if (!file) return;
    job('Reading recipe…', async signal => {
      if (!file.size || file.size > 8192) throw Error('Choose a framing recipe up to 8 KiB.');
      const bytes = await file.arrayBuffer();
      if (signal.aborted) return;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      loadControls(parseData(text));
      ui.hint.textContent = 'Recipe applied. Check the framing before building.';
    });
  };
  ui.saveRecipe.onclick = () => {
    if (!recipe) return;
    download(fileStem() + '-recipe.json', new Blob([JSON.stringify(recipe, null, 2) + '\n'], { type: 'application/json' }));
  };

  ui.cancel.onclick = () => task?.abort();
  ui.build.onclick = () => job('Preparing pixels…', async signal => {
    if (!recipe) throw Error('Check the canvas and opening dimensions.');
    const pixels = composePixels(source, overlay, recipe);
    const unchanged = source.levels && pixels === source.levels[0].pixels;
    const preserve = (overlay || unchanged) && source.blocks && source.format === recipe.format
      ? { bytes: source.blocks, opening: recipe.opening, alpha: unchanged || recipe.alpha === 'frame' } : null;
    const bytes = await encodeDDS({
      width: recipe.width, height: recipe.height, format: recipe.format, mipmaps: recipe.mipmaps,
      pixels, preserve, signal,
      onProgress(fraction) {
        ui.progress.value = fraction;
        ui.progressText.textContent = `Building DDS · ${Math.floor(fraction * 100)}%`;
      }
    });
    signal.throwIfAborted();
    // Inspect the actual bytes destined for download, including all rebuilt levels.
    compiled = { bytes, ...readDDS(bytes) };
    ui.build.hidden = true;
    ui.download.hidden = false;
    selectView('output');
    ui.hint.textContent = 'Built DDS shows the exported pixels. Inspect any mip or switch to Source to compare.';
  }, true);
  ui.download.onclick = () => {
    if (compiled) download(ui.filename.textContent, new Blob([compiled.bytes], { type: 'image/vnd-ms.dds' }));
  };
  ui.png.onclick = () => job('Saving PNG…', async signal => {
    const canvas = document.createElement('canvas');
    const suffix = view === 'edit' ? 'edit' : `${view}-mip${ui.level.value || 0}`;
    const name = `${fileStem()}-${suffix}${alpha ? '-alpha' : ''}.png`;
    drawImage(canvas, source, overlay, recipe, current(), alpha, false, false);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.width = canvas.height = 0;
    if (!blob) throw Error('Could not create a PNG at this size.');
    if (!signal.aborted) download(name, blob);
  });

  const observer = new MutationObserver(() => {
    if (root.contains(editor)) return;
    observer.disconnect();
    task?.abort();
    cancelAnimationFrame(frame);
    ui.preview.width = ui.preview.height = 1;
  });
  function resume() {
    observer.observe(root, { childList: true, subtree: true });
    if (source) preview();
  }
  resume();
  const defaults = editor.cloneNode(true);
}
