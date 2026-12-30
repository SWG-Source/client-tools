// One measured opaque painting face. The frame and backing use other materials.
// The corners run clockwise from the top left. Both coordinate systems are
// top-down. See docs/outpost/Paintings.md for the binding and recipe contract.
import { PAINTING_BASE, PAINTING_TARGET, decodePaintingBC1 } from '../model.mjs';
import { ddsLayout, encodeDDS, readDDS, wrapDDS } from './dds.mjs';

const corners = values => Object.freeze(values.map(pair => Object.freeze(pair)));
export const PAINTING_MAP = Object.freeze({
  targetId: PAINTING_TARGET,
  baseSha256: PAINTING_BASE,
  revision: 1,
  path: 'texture/frn_all_painting_tato_s02.dds',
  width: 512,
  height: 512,
  format: 'BC1',
  aspect: 1.2038935237721258,
  face: corners([[0, 0], [1, 0], [1, 0.9999233774488434], [0.0032053620986663305, 1]]),
  uv: corners([
    [0.055881984531879425, 0.054626524448394775],
    [0.9419279098510742, 0.05320453643798828],
    [0.9391053915023804, 0.9413633942604065],
    [0.05869650840759277, 0.940051794052124]
  ])
});

const { width, height, format, aspect, face, uv, targetId, baseSha256, revision } = PAINTING_MAP;
const layout = ddsLayout(width, height, format);
const output = Object.freeze({ width, height, format, levels: layout.levels.length, byteLength: layout.byteLength });
const schema = 'outpost.painting-recipe/1';
const compositor = 'outpost.painting-compositor/1';
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const digest = value => typeof value === 'string' && /^[\da-f]{64}$/.test(value);
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

export async function paintingSha256(bytes) {
  if (!globalThis.crypto?.subtle)
    throw Error('Use HTTPS or a local gateway so this browser can check file hashes.');
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function fields(record, keys) {
  return record && typeof record === 'object' && !Array.isArray(record)
    && Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
}

function validateFraming(framing) {
  if (!fields(framing, ['mode', 'x', 'y', 'zoom', 'matte']) || !['crop', 'fit'].includes(framing.mode)
      || !integer(framing.zoom, 100, 400) || !integer(framing.x, 0, 100) || !integer(framing.y, 0, 100)
      || typeof framing.matte !== 'string' || !/^#[\da-f]{6}$/.test(framing.matte))
    throw Error('Check the crop, zoom, alignment and matte color.');
}

function validateSource(source) {
  if (!fields(source, ['width', 'height', 'format', 'byteLength', 'sha256'])
      || !integer(source.width, 1, 8192) || !integer(source.height, 1, 8192)
      || source.width * source.height > 24000000 || !['PNG', 'JPEG'].includes(source.format)
      || !integer(source.byteLength, 1, 32 * 1024 * 1024) || !digest(source.sha256))
    throw Error('Choose a still PNG or JPEG up to 32 MiB, 24 megapixels and 8,192 pixels per side.');
}

// A recipe binds a specific source, mapping and output. Loading never grants
// permission to export or share art. The caller asks for that separately.
export function validatePaintingRecipe(recipe, source) {
  if (!fields(recipe, ['schema', 'compositor', 'targetId', 'baseSha256', 'mapRevision', 'source', 'framing', 'output'])
      || recipe.schema !== schema || recipe.compositor !== compositor || recipe.targetId !== targetId
      || recipe.baseSha256 !== baseSha256 || recipe.mapRevision !== revision)
    throw Error('Choose a Painting Studio recipe for this version of Tatooine style 02.');
  validateSource(recipe.source);
  validateSource(source);
  if (Object.keys(source).some(key => source[key] !== recipe.source[key]))
    throw Error('This recipe needs its original image. Open the same file, with no edits or re-encoding.');
  validateFraming(recipe.framing);
  if (!fields(recipe.output, [...Object.keys(output), 'sha256', 'bc1Sha256'])
      || Object.keys(output).some(key => output[key] !== recipe.output[key])
      || !digest(recipe.output.sha256) || !digest(recipe.output.bc1Sha256))
    throw Error('This recipe lacks a valid 512 × 512 BC1 output record.');
  return recipe;
}

// Compute in physical face units before normalizing to the bounding box.
// Stretching a square image to cover the square texture would distort it.
export function paintingPlacement(source, framing) {
  validateFraming(framing);
  // The lower left of the physical aperture is slightly inset. Fit inside
  // all four edges so it doesn't trim a corner even at an extreme alignment.
  const fit = framing.mode === 'fit';
  const left = fit ? Math.max(face[0][0], face[3][0]) : 0;
  const top = fit ? Math.max(face[0][1], face[1][1]) : 0;
  const across = fit ? Math.min(face[1][0], face[2][0]) - left : 1;
  const down = fit ? Math.min(face[2][1], face[3][1]) - top : 1;
  const horizontal = aspect / source.width, vertical = 1 / source.height;
  const scale = fit ? Math.min(horizontal * across, vertical * down)
    : Math.max(horizontal, vertical) * framing.zoom / 100;
  const w = scale / horizontal, h = scale / vertical;
  const dx = across - w, dy = down - h;
  return { x: left + dx * framing.x / 100, y: top + dy * framing.y / 100, w, h, dx, dy };
}

function context(canvas, w, h) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext('2d');
  if (!g) throw Error('Could not allocate a painting preview. Close other large images and try again.');
  return g;
}

// Render only the visible part, including an opaque matte under transparent
// artwork. Handle very wide sources without asking the browser to draw an
// extremely large destination rectangle.
export function drawPaintingDraft(canvas, bitmap, framing, scale = 1) {
  const W = Math.round(height * aspect * scale), H = height * scale;
  const g = context(canvas, W, H);
  const { x, y, w, h } = paintingPlacement(bitmap, framing);
  const left = Math.max(0, x), top = Math.max(0, y);
  const across = Math.min(1, x + w) - left, down = Math.min(1, y + h) - top;
  g.fillStyle = framing.matte;
  g.fillRect(0, 0, W, H);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, (left - x) / w * bitmap.width, (top - y) / h * bitmap.height,
    across / w * bitmap.width, down / h * bitmap.height, left * W, top * H, across * W, down * H);
  return canvas;
}

function edge(from, to, start, end) {
  const [x, y] = from[start], [u, v] = to[start];
  const dx = from[end][0] - x, dy = from[end][1] - y;
  return { x, y, dx, dy, length2: dx * dx + dy * dy,
    u, v, du: to[end][0] - u, dv: to[end][1] - v };
}

// The mesh splits along TL–BR. Interpolate each triangle affinely, including
// the slight skew at the lower edge. When composing the unused texture margin,
// clamp to the nearest point on the four outer edges, never to the diagonal.
function mapper(from, to) {
  const edges = from.map((_, i) => edge(from, to, i, (i + 1) % 4));
  const diagonal = edge(from, to, 0, 2);
  const first = edges[0], last = edge(from, to, 0, 3);
  const determinant = a => a.dx * diagonal.dy - a.dy * diagonal.dx;
  const upper = determinant(first), lower = determinant(last);
  return (x, y, out, extend) => {
    const dx = x - diagonal.x, dy = y - diagonal.y;
    const cross = dx * diagonal.dy - dy * diagonal.dx;
    const a = cross >= 0 ? first : last;
    const det = cross >= 0 ? upper : lower;
    const s = cross / det, t = (a.dx * dy - a.dy * dx) / det;
    if (s >= 0 && t >= 0 && s + t <= 1) {
      out[0] = diagonal.u + s * a.du + t * diagonal.du;
      out[1] = diagonal.v + s * a.dv + t * diagonal.dv;
      return true;
    }
    if (!extend) return false;
    let best = Infinity;
    for (const e of edges) {
      const px = x - e.x, py = y - e.y;
      const k = clamp((px * e.dx + py * e.dy) / e.length2, 0, 1);
      const distance = (px - k * e.dx) ** 2 + (py - k * e.dy) ** 2;
      if (distance < best) {
        best = distance;
        out[0] = e.u + k * e.du;
        out[1] = e.v + k * e.dv;
      }
    }
    return true;
  };
}

const toTexture = mapper(uv, face), toFace = mapper(face, uv);

// UV corners describe boundaries. (x + .5) / w samples texel x exactly.
// The material wraps U and V, which can matter at the smallest mip levels.
// The authoring canvas instead clamps to its nearest valid pixel.
function sample({ width: w, height: h, pixels }, point, rgb, wrap) {
  const u = point[0] * w - 0.5, v = point[1] * h - 0.5;
  const x = Math.floor(u), y = Math.floor(v), dx = u - x, dy = v - y;
  const left = x < 0 ? (wrap ? w - 1 : 0) : x;
  const right = x + 1 === w ? (wrap ? 0 : w - 1) : x + 1;
  const first = y < 0 ? (wrap ? h - 1 : 0) : y;
  const last = y + 1 === h ? (wrap ? 0 : h - 1) : y + 1;
  const p = (first * w + left) * 4, q = (first * w + right) * 4;
  const row = (last - first) * w * 4;
  for (let c = 0; c < 3; c++) {
    const top = pixels[p + c] * (1 - dx) + pixels[q + c] * dx;
    const bottom = pixels[p + row + c] * (1 - dx) + pixels[q + row + c] * dx;
    rgb[c] += (1 - dy) * top + dy * bottom;
  }
}

function projection(source, w, h, toSheet) {
  const map = toSheet ? toTexture : toFace;
  const result = new Uint8ClampedArray(w * h * 4);
  const point = [0, 0], rgb = [0, 0, 0];
  // Four subpixel samples on export reduce aliasing before BC1 compression.
  const offsets = toSheet ? [0.25, 0.75] : [0.5];
  const count = offsets.length ** 2;
  function drawRow(y) {
    for (let x = 0, at = y * w * 4; x < w; x++, at += 4) {
      rgb[0] = rgb[1] = rgb[2] = 0;
      let covered = false;
      for (const dy of offsets) {
        for (const dx of offsets) {
          if (!map((x + dx) / w, (y + dy) / h, point, toSheet)) continue;
          sample(source, point, rgb, !toSheet);
          covered = true;
        }
      }
      if (!covered) continue;
      for (let c = 0; c < 3; c++) result[at + c] = rgb[c] / count;
      result[at + 3] = 255;
    }
  }
  return { pixels: result, drawRow };
}

async function projectSheet(source, signal, onProgress) {
  const { pixels, drawRow } = projection(source, width, height, true);
  let start = performance.now();
  for (let y = 0; y < height; y++) {
    drawRow(y);
    if (performance.now() - start < 12) continue;
    onProgress?.((y + 1) / (2 * height));
    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    start = performance.now();
  }
  return pixels;
}

export function drawPaintingLevel(canvas, level, scale = 1) {
  const w = Math.round(height * aspect) * scale, h = height * scale;
  const { pixels, drawRow } = projection(level, w, h, false);
  for (let y = 0; y < h; y++) drawRow(y);
  context(canvas, w, h).putImageData(new ImageData(pixels, w, h), 0, 0);
  return canvas;
}

// Catalog, project and profile views can display the exact supplied artwork.
// The validated block stream has no user-supplied DDS header or markup.
export function showPainting(canvas, manifest, mip = 0) {
  if (manifest?.capability !== 'web.painting/1' || manifest.targetId !== targetId
      || manifest.baseSha256 !== baseSha256 || !integer(mip, 0, output.levels - 1))
    throw Error('Choose a Tatooine style 02 painting and a valid mip level.');
  const bytes = decodePaintingBC1(manifest.bc1);
  // Decode only the requested level for small catalog and library cards.
  const level = layout.levels[mip], start = level.offset - layout.levels[0].offset;
  const dds = readDDS(wrapDDS({
    width: level.width, height: level.height, format, mipmaps: false,
    bytes: bytes.subarray(start, start + level.byteLength)
  }));
  return drawPaintingLevel(canvas, dds.levels[0], 1 / (2 ** Math.min(2, mip)));
}

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export async function buildPainting({ bitmap, source, framing, signal, onProgress }) {
  validateSource(source);
  if (bitmap.width !== source.width || bitmap.height !== source.height)
    throw Error('Reopen the original artwork before building.');
  signal?.throwIfAborted();
  const settings = { ...framing };
  const canvas = drawPaintingDraft(document.createElement('canvas'), bitmap, settings, 2);
  const { width: w, height: h } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  canvas.width = canvas.height = 1;
  const sheet = await projectSheet({ width: w, height: h, pixels }, signal, onProgress);
  const bytes = await encodeDDS({
    width, height, pixels: sheet, format, mipmaps: true, signal,
    onProgress: value => onProgress?.((1 + value) / 2)
  });
  signal?.throwIfAborted();
  const decoded = readDDS(bytes);
  if (decoded.format !== format || decoded.width !== width || decoded.height !== height
      || decoded.levels.length !== output.levels || bytes.byteLength !== output.byteLength)
    throw Error('The generated DDS does not match the painting format.');
  const blocks = bytes.subarray(layout.levels[0].offset);
  const bc1 = base64(blocks);
  decodePaintingBC1(bc1); // Same full-chain opacity and length checks as a project import.
  const [sha256, bc1Sha256] = await Promise.all([paintingSha256(bytes), paintingSha256(blocks)]);
  signal?.throwIfAborted();
  const recipe = validatePaintingRecipe({
    schema, compositor, targetId, baseSha256, mapRevision: revision,
    source: { ...source }, framing: settings, output: { ...output, sha256, bc1Sha256 }
  }, source);
  return { recipe, bytes, bc1, levels: decoded.levels };
}
