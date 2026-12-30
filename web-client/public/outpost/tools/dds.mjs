// Legacy 2D DDS for artwork. All public pixel buffers are straight RGBA.
import { decodeDDSMipmaps } from '../../dds.js';

export const DDS_API_VERSION = 1;

const MAGIC = 0x20534444;
const HEADER_BYTES = 128;
const FOUR_CC = { BC1: 0x31545844, BC2: 0x33545844, BC3: 0x35545844 }; // DXT1, DXT3, DXT5
// Read-only component formats recognized by clientGraphics/Texture.cpp.
// Dds.h pixel format fields in order: flags, FourCC, bits, R, G, B, A.
const PACKED = {
  A1R5G5B5: [0x41, 0, 16, 0x7c00, 0x03e0, 0x001f, 0x8000],
  A4R4G4B4: [0x41, 0, 16, 0x0f00, 0x00f0, 0x000f, 0xf000],
  R5G6B5:   [0x40, 0, 16, 0xf800, 0x07e0, 0x001f, 0x0000]
};

function inspectDDS(bytes) {
  const view = ArrayBuffer.isView(bytes)
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes instanceof ArrayBuffer ? new DataView(bytes) : null;
  const word = at => view.getUint32(at, true);
  if (!view || view.byteLength < HEADER_BYTES || word(0) !== MAGIC ||
      word(4) !== 124 || word(76) !== 32) throw Error('Expected a legacy DDS header.');
  if (view.byteLength > 96 * 1024 * 1024) throw Error('Choose a DDS up to 96 MiB.');
  if (word(24) > 1 || (word(112) & 0x20fe00)) throw Error('Choose a 2D DDS without cube faces or volume slices.');
  const flags = word(80);
  let format;
  if (flags & 4) {
    format = Object.keys(FOUR_CC).find(key => FOUR_CC[key] === word(84));
  } else if (word(88) === 16) {
    format = Object.keys(PACKED).find(key => PACKED[key].every((field, i) => word(80 + 4 * i) === field));
  } else if (flags === 0x40 || flags === 0x41) {
    const order = word(92) === 0xff ? 'RGB' : 'BGR';
    format = order + (word(88) === 24 ? '8' : flags & 1 ? 'A8' : 'X8');
  }
  if (!format) throw Error('Use DXT1, DXT3, DXT5, A1R5G5B5, A4R4G4B4, R5G6B5 or 24/32-bit RGB in a legacy DDS.');
  return { view, format, width: word(16), height: word(12), mipCount: word(28) || 1 };
}

function decodePacked({ view, width, height, format, mipCount }) {
  const flags = view.getUint32(8, true);
  if ((flags & 0x1007) !== 0x1007 || (flags & ~(0x1007 | 0x8 | 0x20000)) ||
      !(view.getUint32(108, true) & 0x1000) || view.getUint32(112, true) !== 0)
    throw Error('Expected a 2D RGB texture with valid DDS flags.');
  if (!width || !height || width > 4096 || height > 4096) throw Error('Invalid texture size.');
  if (mipCount > 1 + Math.floor(Math.log2(Math.max(width, height)))) throw Error('Invalid mip count.');
  const layout = [];
  let offset = HEADER_BYTES;
  let pitch = flags & 8 ? view.getUint32(20, true) : 2 * width;
  if (pitch < 2 * width) throw Error('Invalid DDS pitch.');
  for (let i = 0; i < mipCount; i++) {
    layout.push({ width, height, offset, pitch });
    offset += height * pitch;
    if (offset > view.byteLength) throw Error('Truncated DDS mip chain.');
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
    pitch = 2 * width; // Only the top level has a declared pitch.
  }
  if (offset !== view.byteLength) throw Error('Unexpected DDS mip chain size.');

  // Dividing a masked component by its mask cancels the common bit shift.
  const [, , , r, g, b, a] = PACKED[format];
  return layout.map(({ width, height, offset, pitch }) => {
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0, out = 0; y < height; y++) {
      for (let x = 0, p = offset + y * pitch; x < width; x++, p += 2) {
        const v = view.getUint16(p, true);
        pixels[out++] = Math.round((v & r) * 255 / r);
        pixels[out++] = Math.round((v & g) * 255 / g);
        pixels[out++] = Math.round((v & b) * 255 / b);
        pixels[out++] = a ? Math.round((v & a) * 255 / a) : 255;
      }
    }
    return { width, height, pixels };
  });
}

export function readDDS(bytes) {
  const info = inspectDDS(bytes);
  const { view, format, width, height } = info;
  // The shared decoder checks the masks, dimensions, top pitch and exact
  // length of every declared level before allocating decoded pixel buffers.
  const levels = Object.hasOwn(PACKED, format) ? decodePacked(info) : decodeDDSMipmaps(view);
  return { width, height, format, levels };
}

export function ddsLayout(width, height, format, mipmaps = true) {
  for (const size of [width, height]) {
    if (!Number.isInteger(size) || size < 1 || size > 4096)
      throw Error('Texture dimensions must be whole numbers from 1 through 4096.');
  }
  if (typeof format !== 'string' || !(format === 'BGRA8' || Object.hasOwn(FOUR_CC, format)))
    throw Error('Choose BC1, BC2, BC3 or BGRA8.');
  if (typeof mipmaps !== 'boolean') throw Error('Specify whether to generate mipmaps.');
  const levels = [];
  let offset = HEADER_BYTES;
  for (;;) {
    const byteLength = format === 'BGRA8' ? width * height * 4
      : Math.ceil(width / 4) * Math.ceil(height / 4) * (format === 'BC1' ? 8 : 16);
    levels.push({ width, height, offset, byteLength });
    offset += byteLength;
    if (!mipmaps || (width === 1 && height === 1)) break;
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
  }
  return { byteLength: offset, levels };
}

function writeHeader(view, levels, format) {
  const word = (at, value) => view.setUint32(at, value, true);
  const { width, height, byteLength } = levels[0];
  const raw = format === 'BGRA8', chain = levels.length > 1;
  word(0, MAGIC);
  word(4, 124);
  // DDSD_CAPS | HEIGHT | WIDTH | PIXELFORMAT, plus PITCH or LINEARSIZE.
  word(8, 0x1007 | (raw ? 0x8 : 0x80000) | (chain ? 0x20000 : 0));
  word(12, height);
  word(16, width);
  word(20, raw ? width * 4 : byteLength);
  word(28, levels.length);
  word(76, 32);
  if (raw) {
    word(80, 0x41); // DDPF_RGB | DDPF_ALPHAPIXELS
    word(88, 32);
    word(92, 0x00ff0000);
    word(96, 0x0000ff00);
    word(100, 0x000000ff);
    word(104, 0xff000000);
  } else {
    word(80, 4); // DDPF_FOURCC
    word(84, FOUR_CC[format]);
  }
  word(108, 0x1000 | (chain ? 0x400008 : 0)); // TEXTURE, MIPMAP | COMPLEX
}

// Headerless painting payloads already contain encoded levels in file order.
export function wrapDDS({ width, height, format, mipmaps = true, bytes }) {
  const { byteLength, levels } = ddsLayout(width, height, format, mipmaps);
  const expected = byteLength - HEADER_BYTES;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expected)
    throw Error(`Expected a Uint8Array of exactly ${expected} encoded texture bytes.`);
  const output = new Uint8Array(byteLength);
  writeHeader(new DataView(output.buffer), levels, format);
  output.set(bytes, HEADER_BYTES);
  return output;
}

// Area filter straight sRGB in linear light. Use integer overlap lengths in
// units of 1/destination-size so odd source edges contribute their full area.
const linear = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function srgb(c) {
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
}

function filterRow(src, source, dst, target, y) {
  const { width: sw, height: sh } = source;
  const { width: dw, height: dh } = target;
  const top = y * sh, bottom = top + sh;
  for (let x = 0, out = y * dw * 4; x < dw; x++, out += 4) {
    const left = x * sw, right = left + sw;
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = Math.floor(top / dh); sy * dh < bottom; sy++) {
      const dy = Math.min(bottom, (sy + 1) * dh) - Math.max(top, sy * dh);
      for (let sx = Math.floor(left / dw); sx * dw < right; sx++) {
        const dx = Math.min(right, (sx + 1) * dw) - Math.max(left, sx * dw);
        const p = (sy * sw + sx) * 4, weight = src[p + 3] * dx * dy;
        r += linear[src[p]] * weight;
        g += linear[src[p + 1]] * weight;
        b += linear[src[p + 2]] * weight;
        a += weight;
      }
    }
    if (a) {
      dst[out] = srgb(r / a);
      dst[out + 1] = srgb(g / a);
      dst[out + 2] = srgb(b / a);
      dst[out + 3] = Math.round(a / (sw * sh));
    }
  }
}

// BC3 has two alpha palettes. Compare their actual squared error, including
// the six-value mode's exact transparent and opaque entries.
function alphaCandidate(view, at, block, palette, u, v, best) {
  const n = u > v ? 7 : 5;
  palette[0] = u;
  palette[1] = v;
  for (let t = 1; t < n; t++) palette[t + 1] = Math.round(((n - t) * u + t * v) / n);
  if (n === 5) { palette[6] = 0; palette[7] = 255; }
  let error = 0, low = 0, high = 0;
  for (let i = 0; i < 16; i++) {
    const alpha = block[4 * i + 3];
    let distance = Infinity, index = 0;
    for (let k = 0; k < 8; k++) {
      const d = Math.abs(palette[k] - alpha);
      if (d < distance) { distance = d; index = k; }
    }
    error += distance * distance;
    if (error >= best) return best;
    // Two 24-bit words keep all sixteen 3-bit indices intact.
    if (i < 8) low |= index << (3 * i);
    else high |= index << (3 * (i - 8));
  }
  view.setUint8(at, u);
  view.setUint8(at + 1, v);
  view.setUint32(at + 2, low | (high << 24), true);
  view.setUint16(at + 6, high >>> 8, true);
  return error;
}

function writeBC3Alpha(view, at, block, palette) {
  let low = 255, high = 0, innerLow = 255, innerHigh = 0;
  for (let i = 3; i < 64; i += 4) {
    const a = block[i];
    low = Math.min(low, a);
    high = Math.max(high, a);
    if (a > 0 && a < 255) {
      innerLow = Math.min(innerLow, a);
      innerHigh = Math.max(innerHigh, a);
    }
  }
  if (low === high) {
    // Clear previous indices even when this block started as a copy.
    view.setUint32(at, low | (low << 8), true);
    view.setUint32(at + 4, 0, true);
    return;
  }
  const error = alphaCandidate(view, at, block, palette, high, low, Infinity);
  if (error && innerLow <= innerHigh)
    alphaCandidate(view, at, block, palette, innerLow, innerHigh, error);
}

const redBlue = Uint8Array.from({ length: 32 }, (_, i) => Math.round(i * 255 / 31));
const green = Uint8Array.from({ length: 64 }, (_, i) => Math.round(i * 255 / 63));

function quantize(c, steps) {
  return Math.max(0, Math.min(steps, Math.round(c * steps / 255)));
}

function rgb565(r, g, b) {
  return (quantize(r, 31) << 11) | (quantize(g, 63) << 5) | quantize(b, 31);
}

function pair(a, b, cutout) {
  // BC1 interprets a <= b as three colors plus a transparent entry.
  if (cutout ? a > b : a < b) {
    const swap = a;
    a = b;
    b = swap;
  } else if (!cutout && a === b) {
    if (a === 0) a++;
    else b--;
  }
  return a | (b << 16);
}

// Start along the principal axis of the visible colors. Alpha weights are
// binary for BC1, 4-bit for BC2 and continuous for BC3.
function endpoints(block, cutout) {
  let w = 0, r = 0, g = 0, b = 0;
  let rr = 0, rg = 0, rb = 0, gg = 0, gb = 0, bb = 0;
  for (let i = 0; i < 64; i += 4) {
    const x = block[i], y = block[i + 1], z = block[i + 2], a = block[i + 3];
    w += a;
    r += a * x; g += a * y; b += a * z;
    rr += a * x * x; rg += a * x * y; rb += a * x * z;
    gg += a * y * y; gb += a * y * z; bb += a * z * z;
  }
  if (!w) return 0;
  rr -= r * r / w; rg -= r * g / w; rb -= r * b / w;
  gg -= g * g / w; gb -= g * b / w; bb -= b * b / w;
  if (rr + gg + bb === 0) {
    // Even a solid fill can benefit from an interpolated palette entry.
    const u = rgb565(r / w, g / w, b / w), n = cutout ? 2 : 3;
    const v = rgb565(n * r / w - (n - 1) * redBlue[u >> 11],
                     n * g / w - (n - 1) * green[(u >> 5) & 63],
                     n * b / w - (n - 1) * redBlue[u & 31]);
    return pair(u, v, cutout);
  }
  let x = rr >= gg && rr >= bb ? 1 : 0;
  let y = !x && gg >= bb ? 1 : 0;
  let z = 1 - x - y;
  for (let iteration = 0; iteration < 4; iteration++) {
    const nextX = x * rr + y * rg + z * rb;
    const nextY = x * rg + y * gg + z * gb;
    z = x * rb + y * gb + z * bb;
    x = nextX;
    y = nextY;
  }
  let low = Infinity, high = -Infinity, first = 0, last = 0;
  for (let i = 0; i < 64; i += 4) {
    if (!block[i + 3]) continue;
    const t = block[i] * x + block[i + 1] * y + block[i + 2] * z;
    if (t < low) { low = t; first = i; }
    if (t > high) { high = t; last = i; }
  }
  return pair(rgb565(block[first], block[first + 1], block[first + 2]),
              rgb565(block[last], block[last + 1], block[last + 2]), cutout);
}

function writeColors(view, at, block, palette, cutout) {
  const n = cutout ? 2 : 3;
  let colors = endpoints(block, cutout), best = Infinity;
  // Alternate nearest palette assignment and weighted least squares. Keep
  // only improvements measured after RGB565 rounding and endpoint ordering.
  for (let pass = 0; pass < 3; pass++) {
    const u = colors & 0xffff, v = colors >>> 16;
    palette[0] = redBlue[u >> 11];
    palette[1] = green[(u >> 5) & 63];
    palette[2] = redBlue[u & 31];
    palette[3] = redBlue[v >> 11];
    palette[4] = green[(v >> 5) & 63];
    palette[5] = redBlue[v & 31];
    for (let c = 0; c < 3; c++) {
      palette[c + 6] = Math.round(((n - 1) * palette[c] + palette[c + 3]) / n);
      palette[c + 9] = Math.round((palette[c] + 2 * palette[c + 3]) / 3);
    }
    let uu = 0, uv = 0, vv = 0, ur = 0, ug = 0, ub = 0, vr = 0, vg = 0, vb = 0;
    let bits = 0, error = 0;
    for (let i = 0; i < 64; i += 4) {
      const r = block[i], g = block[i + 1], b = block[i + 2], w = block[i + 3];
      if (cutout && !w) { bits |= 3 << (i >> 1); continue; }
      let distance = Infinity, index = 0;
      for (let j = 0; j <= n; j++) {
        const dr = r - palette[3 * j], dg = g - palette[3 * j + 1], db = b - palette[3 * j + 2];
        const d = 3 * dr * dr + 4 * dg * dg + 2 * db * db;
        if (d < distance) { distance = d; index = j; }
      }
      bits |= index << (i >> 1);
      error += w * distance;
      const t = index === 0 ? 0 : index === 1 ? n : index - 1, s = n - t;
      uu += w * s * s; uv += w * s * t; vv += w * t * t;
      ur += w * s * r; ug += w * s * g; ub += w * s * b;
      vr += w * t * r; vg += w * t * g; vb += w * t * b;
    }
    if (error >= best) break;
    best = error;
    view.setUint32(at, colors, true);
    view.setUint32(at + 4, bits, true);
    const det = uu * vv - uv * uv;
    if (!error || !det || pass === 2) break;
    const f = n / det;
    const next = pair(rgb565(f * (ur * vv - vr * uv), f * (ug * vv - vg * uv), f * (ub * vv - vb * uv)),
                      rgb565(f * (vr * uu - ur * uv), f * (vg * uu - ug * uv), f * (vb * uu - ub * uv)), cutout);
    if (next === colors) break;
    colors = next;
  }
}

// Start from the actual compressed top level to avoid generational loss on
// an untouched frame. Validate the entire stream without decoding it again.
function copyFrame(output, level, format, { bytes, opening, alpha }) {
  const source = inspectDDS(bytes);
  if (format === 'BGRA8' || format !== source.format ||
      source.width !== level.width || source.height !== level.height)
    throw Error('Preserving blocks requires the same BC format and dimensions as the original DDS.');
  const last = ddsLayout(source.width, source.height, format).levels[source.mipCount - 1];
  if (!last || source.view.byteLength !== last.offset + last.byteLength)
    throw Error('The original DDS has an invalid mip chain.');
  // With no painted region, a mip-only rebuild can keep every top-level byte.
  const unchanged = opening === null && alpha === true;
  const { x, y, width, height } = opening ?? {};
  if (!unchanged && (typeof alpha !== 'boolean' || ![x, y, width, height].every(Number.isInteger) ||
      x < 0 || y < 0 || width < 1 || height < 1 || x + width > level.width || y + height > level.height))
    throw Error('Specify an opening inside the original DDS and whether to preserve alpha.');
  const start = source.view.byteOffset + level.offset;
  output.set(new Uint8Array(source.view.buffer, start, level.byteLength), level.offset);
  return unchanged ? { unchanged } : { left: x, top: y, right: x + width, bottom: y + height, alpha };
}

function writeBlockRow(view, level, pixels, y, format, block, palette, frame) {
  const { width, height, offset } = level;
  if (frame && (frame.unchanged || y + 4 <= frame.top || y >= frame.bottom)) return;
  const stride = format === 'BC1' ? 8 : 16;
  let at = offset + (y / 4) * Math.ceil(width / 4) * stride;
  for (let x = 0; x < width; x += 4, at += stride) {
    if (frame && (x + 4 <= frame.left || x >= frame.right)) continue;
    let cutout = false;
    // A mip smaller than four pixels still occupies a complete block.
    for (let row = 0, i = 0; row < 4; row++) {
      const base = Math.min(y + row, height - 1) * width;
      for (let col = 0; col < 4; col++, i += 4) {
        const p = 4 * (base + Math.min(x + col, width - 1));
        block[i] = pixels[p];
        block[i + 1] = pixels[p + 1];
        block[i + 2] = pixels[p + 2];
        let alpha = pixels[p + 3];
        if (format === 'BC1') {
          alpha = alpha < 128 ? 0 : 255;
          if (!alpha) cutout = true;
        } else if (format === 'BC2') {
          alpha = Math.round(alpha / 17) * 17;
        }
        block[i + 3] = alpha;
      }
    }
    if (format === 'BC2' && !frame?.alpha) {
      for (let j = 0; j < 8; j++) {
        const low = block[j * 8 + 3] >> 4, high = block[j * 8 + 7] & 0xf0;
        view.setUint8(at + j, low | high);
      }
    } else if (format === 'BC3' && !frame?.alpha) {
      writeBC3Alpha(view, at, block, palette);
    }
    writeColors(view, at + stride - 8, block, palette, cutout);
  }
}

function writeRawRow(output, level, pixels, y) {
  const start = y * level.width * 4, end = start + level.width * 4;
  for (let p = start, q = level.offset + start; p < end; p += 4, q += 4) {
    output[q] = pixels[p + 2];
    output[q + 1] = pixels[p + 1];
    output[q + 2] = pixels[p];
    output[q + 3] = pixels[p + 3];
  }
}

/** Encode without changing the source. The caller keeps its RGBA buffer
 * stable until the promise settles. Progress counts filtering and writing.
 * preserve = { bytes, opening: { x, y, width, height }, alpha } copies
 * unaffected top-level BC blocks and optionally the BC2/BC3 alpha plane.
 * opening: null with alpha: true preserves the entire top level.
 * Supply the full edited pixels, including frame alpha, for mip generation.
 */
export async function encodeDDS({ width, height, pixels, format, mipmaps = true, onProgress, signal, preserve }) {
  signal?.throwIfAborted();
  const { byteLength, levels } = ddsLayout(width, height, format, mipmaps);
  if (!(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) ||
      pixels.byteLength !== width * height * 4) throw Error('Expected four RGBA bytes per pixel.');
  const total = levels.reduce((sum, level, i) => sum + level.width * level.height * (i ? 2 : 1), 0);
  let completed = 0, started = performance.now();
  const pause = async () => {
    onProgress?.(completed / total);
    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    started = performance.now();
  };
  onProgress?.(0);
  signal?.throwIfAborted();
  const output = new Uint8Array(byteLength), view = new DataView(output.buffer);
  const block = new Uint8Array(64), palette = new Uint8Array(12);
  const frame = preserve == null ? null : copyFrame(output, levels[0], format, preserve);
  writeHeader(view, levels, format);
  let source = pixels;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    if (i) {
      const filtered = new Uint8Array(level.width * level.height * 4);
      for (let y = 0; y < level.height; y++) {
        filterRow(source, levels[i - 1], filtered, level, y);
        completed += level.width;
        if (performance.now() - started >= 12) await pause();
      }
      source = filtered;
    }
    const step = format === 'BGRA8' ? 1 : 4;
    for (let y = 0; y < level.height; y += step) {
      if (step === 1) writeRawRow(output, level, source, y);
      else writeBlockRow(view, level, source, y, format, block, palette, i ? null : frame);
      completed += level.width * Math.min(step, level.height - y);
      if (completed < total && performance.now() - started >= 12) await pause();
    }
  }
  onProgress?.(1);
  signal?.throwIfAborted();
  return output;
}
