// Static inspection of the client's indexed meshParts / skinParts transport.
// The caller owns file selection and DDS decoding. No URLs or shader programs
// are read from the asset, and the canvas never owns an idle animation loop.
const limits = {
  parts: 256, vertices: 300000, triangles: 500000, side: 4096,
  texels: 32 * 1024 * 1024, screen: 3 * 1024 * 1024
};
const clamp = (value, lo, hi) => Math.max(lo, Math.min(value, hi));
const check = (ok, message) => { if (!ok) throw new Error(message); };
const unavailable = 'WebGL 2 is unavailable. You can still inspect the textures.';
const interrupted = 'The model preview lost its graphics context. Reopen the model or view the textures.';
const owners = new WeakMap();
const contexts = new WeakMap();

// The canvas outlives each object. Leaving during a fetch or while viewing
// only textures may leave no current view to release the last GL context.
// Never request a new context just to dispose of a never-rendered canvas.
export function retireModelCanvas(canvas) {
  owners.get(canvas)?.();
  const gl = contexts.get(canvas);
  contexts.delete(canvas);
  if (gl && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
}

// 24 bytes per vertex and 6 per triangle both encode without padding.
// Budget every stream before allocating buffers or decoding base64.
function inspect(parts, materials, referenceParts) {
  const models = referenceParts == null ? [parts] : [parts, referenceParts];
  check(models.every(list => Array.isArray(list) && list.length) &&
    models.reduce((n, list) => n + list.length, 0) <= limits.parts && materials instanceof Map,
    'Choose a model with 1 to 256 mesh sections and matching textures.');
  let vertices = 0, triangles = 0, texels = 0;
  const images = new Set();
  const result = [];
  for (const [index, part] of models.flat().entries()) {
    check(typeof part?.v === 'string' && typeof part.i === 'string' &&
      part.v.length > 0 && part.v.length % 32 === 0 && part.i.length > 0 && part.i.length % 8 === 0,
      'A mesh section contains incomplete vertices or triangles.');
    vertices += part.v.length / 32;
    triangles += part.i.length / 8;
    check(part.v.length / 32 <= 65536 && vertices <= limits.vertices && triangles <= limits.triangles,
      'Choose a smaller model. The viewer supports 300,000 vertices and 500,000 triangles.');
    check(typeof part.texture === 'string' && part.texture.length > 0 && part.texture.length <= 512,
      'A mesh section has no valid texture key.');
    const material = materials.get(part.texture);
    // A distinct original mesh can reference different UVs and materials.
    // Only share geometry between modes when no reference mesh was supplied.
    const reference = index >= parts.length;
    const base = material?.original ?? material?.hd;
    const hd = reference ? base : material?.hd;
    const original = referenceParts == null ? base : hd;
    check(hd, 'The model needs a texture that is absent from this preview.');
    for (const image of [hd, original]) {
      if (images.has(image)) continue;
      const { width, height } = image;
      const levels = image.levels ?? [image];
      check([width, height].every(n => Number.isInteger(n) && n > 0 && n <= limits.side) &&
        Array.isArray(levels) && levels.length && levels.length <= 1 + Math.floor(Math.log2(Math.max(width, height))),
        'Choose complete RGBA textures up to 4096 pixels per side.');
      for (const [level, mip] of levels.entries()) {
        const pixels = mip?.pixels;
        check((pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) &&
          mip.width === Math.max(1,width >> level) && mip.height === Math.max(1,height >> level) &&
          pixels.byteLength === mip.width * mip.height * 4, 'A texture mip level is incomplete.');
      }
      texels += width * height;
      check(texels <= limits.texels, 'The combined textures are too large for this viewer. Choose a smaller set.');
      images.add(image);
    }
    result.push({ part, hd, original, reference });
  }
  check(result.length === parts.length + (referenceParts?.length ?? 0), 'An expected mesh section is absent.');
  return result;
}

function stream(text) {
  let binary;
  try { binary = atob(text); } catch { throw new Error('A mesh stream could not be decoded.'); }
  check(binary.length === text.length * 3 / 4, 'A mesh stream has the wrong length.');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return new DataView(bytes.buffer);
}

function section({ part, hd, original }, bounds) {
  const v = stream(part.v), i = stream(part.i);
  const size = v.byteLength / 24, count = i.byteLength / 2;
  const data = new Float32Array(size * 8), indices = new Uint16Array(count * 3);
  // Mirror engine Z exactly once. DDS row 0 already corresponds to the
  // authored V origin. Keep lighting independent of in-world vertex tint.
  for (let j = 0; j < size; j++) {
    for (let k = 0; k < 5; k++) {
      const value = v.getFloat32(j * 24 + k * 4, true);
      check(Number.isFinite(value) && Math.abs(value) <= (k < 3 ? 1e7 : 65536),
        'A mesh coordinate is outside the supported range.');
      data[j * 8 + k] = k === 2 ? -value : value;
    }
  }
  for (let j = 0; j < count; j++) {
    const vertex = i.getUint16(j * 2, true);
    check(vertex < size, 'A triangle refers to a vertex outside its mesh section.');
    indices[j] = vertex;
    for (let k = 0; k < 3; k++) {
      const value = data[vertex * 8 + k];
      bounds.min[k] = Math.min(bounds.min[k], value);
      bounds.max[k] = Math.max(bounds.max[k], value);
    }
  }
  // Share one element buffer between indexed faces and the edge display.
  // Accumulate area-weighted normals only within each authored vertex seam.
  let visible = false;
  for (let j = 0; j < count; j += 3) {
    const a = indices[j], b = indices[j + 1], c = indices[j + 2];
    const edge = count + j * 2;
    indices[edge] = a; indices[edge + 1] = b;
    indices[edge + 2] = b; indices[edge + 3] = c;
    indices[edge + 4] = c; indices[edge + 5] = a;
    const p = a * 8, q = b * 8, r = c * 8;
    const x = data[q] - data[p], y = data[q + 1] - data[p + 1], z = data[q + 2] - data[p + 2];
    const u = data[r] - data[p], w = data[r + 1] - data[p + 1], t = data[r + 2] - data[p + 2];
    const nx = y * t - z * w, ny = z * u - x * t, nz = x * w - y * u;
    if (nx || ny || nz) visible = true;
    for (let k = j; k < j + 3; k++) {
      const normal = indices[k] * 8 + 5;
      data[normal] += nx;
      data[normal + 1] += ny;
      data[normal + 2] += nz;
    }
  }
  return { data, indices, count, visible, hd, original, cutout: !!part.cutout };
}

function rotation(yaw, pitch) {
  const s = Math.sin(yaw), c = Math.cos(yaw), t = Math.sin(pitch), d = Math.cos(pitch);
  return new Float32Array([c, t * s, -d * s, 0, d, t, s, -t * c, d * c]);
}

function frame(models, camera) {
  // An origin change between revisions should not shift the subject when
  // comparing. Preserve relative dimensions with one scale for both meshes.
  let radius = 0;
  for (const model of models) {
    const { min, max, sections } = model;
    const half = min.map((n, k) => (max[k] - n) * 0.5);
    const reach = Math.hypot(...half);
    check(reach > 1e-8 && sections.some(s => s.visible), 'The mesh has no visible faces.');
    model.center = min.map((n, k) => n + half[k]);
    radius = Math.max(radius, reach);
  }
  // Start long objects broadside and upright subjects close to head-on.
  const { min, max } = models[0];
  const long = max[2] - min[2] > (max[0] - min[0]) * 1.5;
  const yaw = camera?.[0] ?? Math.PI + (long ? 0.86 : 0.656);
  const pitch = camera?.[1] ?? (long ? 0.39 : 0.53);
  // Keep only positions for camera fitting. Both revisions use the same
  // projected bounds so that rotating a long vehicle never crops one side.
  const pointCount = models.flatMap(model=>model.sections).reduce((n,s)=>n+s.data.length/8,0);
  const points = new Float32Array(pointCount * 3);
  let end = 0;
  for (const { sections, center } of models) for (const { data, indices, count } of sections) {
    for (let j = 0; j < data.length; j += 8) {
      for (let k = 0; k < 3; k++) data[j + k] = (data[j + k] - center[k]) / radius;
      const n = Math.hypot(data[j + 5], data[j + 6], data[j + 7]);
      if (n) for (let k = 5; k < 8; k++) data[j + k] /= n;
    }
    const seen = new Uint8Array(data.length/8);
    for (let j = 0; j < count; j++) {
      const index = indices[j];
      if (seen[index]) continue;
      seen[index] = 1;
      const p = index * 8;
      points[end++] = data[p];
      points[end++] = data[p + 1];
      points[end++] = data[p + 2];
    }
  }
  let bounds;
  function project(yaw, pitch) {
    if (bounds?.yaw === yaw && bounds.pitch === pitch) return bounds;
    const m = rotation(yaw, pitch);
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
    for (let j = 0; j < end; j += 3) {
      const x = points[j], y = points[j+1], z = points[j+2];
      const depth = 4 - (m[2] * x + m[5] * y + m[8] * z);
      const u = (m[0] * x + m[6] * z) / depth, v = (m[1] * x + m[4] * y + m[7] * z) / depth;
      left = Math.min(left,u);
      right = Math.max(right,u);
      top = Math.max(top,v);
      bottom = Math.min(bottom,v);
    }
    bounds = {
      yaw, pitch, turn:m, width:(right-left)/2, height:(top-bottom)/2,
      cx:(right+left)/2, cy:(top+bottom)/2
    };
    return bounds;
  }
  return { yaw, pitch, project };
}

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 texcoord;
layout(location=2) in vec3 normal;
uniform mat3 turn;
uniform vec2 scale, offset;
out vec2 uv;
out vec3 N, V;
void main() {
  vec3 p = turn * position;
  V = vec3(0.,0.,4.) - p;
  N = turn * normal;
  uv = texcoord;
  // Unit model, camera at +4, near 2 and far 6.
  gl_Position = vec4(p.xy * scale + offset * V.z, 2. * V.z - 6., V.z);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
in vec3 N, V;
uniform sampler2D diffuse;
uniform bool cutout;
uniform int pass;
out vec4 color;
vec3 srgb(vec3 x) {
  return mix(12.92*x, 1.055*pow(x,vec3(1./2.4))-.055, greaterThan(x,vec3(.0031308)));
}
void main() {
  vec4 tex = texture(diffuse, uv);
  if (cutout && tex.a < .42) discard;
  if (pass == 2) { color = vec4(1.,.78,.48,1.); return; }
  vec3 v = normalize(V);
  vec3 n = dot(N,N) > .00001 ? normalize(N) : v;
  if (dot(n,v) < 0.) n = -n;
  vec3 key = normalize(vec3(-.45,.72,.65));
  vec3 fill = normalize(vec3(.9,.12,.4));
  float soft = .56 + .11*n.y + .41*max(dot(n,key),0.) + .18*max(dot(n,fill),0.);
  float rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
  vec3 lit = tex.rgb*soft + vec3(.055,.053,.05)*rim;
  if (pass == 1) lit = vec3(.035,.023,.01)*soft + .06*lit;
  color = vec4(srgb(lit),1.);
}`;

function program(gl) {
  const result = gl.createProgram();
  check(result, unavailable);
  const shaders = [];
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      check(shader, unavailable);
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(result, shader);
    }
    gl.linkProgram(result);
    check(gl.getProgramParameter(result, gl.LINK_STATUS), 'The graphics driver could not prepare the 3D preview.');
    return result;
  } catch (error) {
    gl.deleteProgram(result);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

function upload(gl, models, release) {
  const textures = new Map();
  const side = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const extension = gl.getExtension('EXT_texture_filter_anisotropic');
  const samples = extension ? Math.min(4, gl.getParameter(extension.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;
  const image = source => {
    if (textures.has(source)) return textures.get(source);
    const { width, height } = source;
    check(width <= side && height <= side, 'This device needs a smaller texture to display the model.');
    const texture = gl.createTexture();
    check(texture, unavailable);
    release.push(() => gl.deleteTexture(texture));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (extension) gl.texParameterf(gl.TEXTURE_2D, extension.TEXTURE_MAX_ANISOTROPY_EXT, samples);
    // Preserve the artist's original DDS mip levels. A simple RGBA input
    // still works for callers that only supplied the full-size image.
    const levels = source.levels ?? [source];
    for (const [index, level] of levels.entries()) {
      const { pixels } = level;
      gl.texImage2D(gl.TEXTURE_2D, index, gl.SRGB8_ALPHA8, level.width, level.height, 0, gl.RGBA,
        gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    }
    if (levels.length === 1) gl.generateMipmap(gl.TEXTURE_2D);
    else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels.length-1);
    textures.set(source, texture);
    return texture;
  };
  const buffer = (target, values) => {
    const handle = gl.createBuffer();
    check(handle, unavailable);
    release.push(() => gl.deleteBuffer(handle));
    gl.bindBuffer(target, handle);
    gl.bufferData(target, values, gl.STATIC_DRAW);
  };
  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  function uploadSection({ data, indices, count, cutout, hd, original }) {
    const vao = gl.createVertexArray();
    check(vao, unavailable);
    release.push(() => gl.deleteVertexArray(vao));
    gl.bindVertexArray(vao);
    buffer(gl.ARRAY_BUFFER, data);
    buffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    for (const [slot, size, start] of [[0, 3, 0], [1, 2, 12], [2, 3, 20]]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 32, start);
    }
    return { vao, count, cutout, hd: image(hd), original: image(original) };
  }
  const meshes = models.map(model => model.sections.map(uploadSection));
  textures.clear();
  return meshes;
}

export function bindViewControls(canvas, signal, { rotate, zoom, reset, pan }) {
  const points = new Map();
  const listen = (event, listener) => canvas.addEventListener(event, listener, { signal, passive: false });
  const distance = ([a, b]) => Math.hypot(a.x - b.x, a.y - b.y);
  const active = () => canvas.matches(':focus') || !!canvas.closest('dialog[open]');
  listen('click', () => canvas.focus({ preventScroll: true }));
  listen('pointerdown', event => {
    if (event.button !== 0 || points.size >= 2) return;
    if (event.pointerType === 'touch' && !active()) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  listen('pointermove', event => {
    const point = points.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x, dy = event.clientY - point.y;
    const before = points.size === 2 && distance(points.values());
    point.x = event.clientX;
    point.y = event.clientY;
    if (points.size === 2) {
      const after = distance(points.values());
      if (before >= 8 && after >= 8) zoom(after / before);
      pan(dx / 2, dy / 2);
    } else if (event.shiftKey) pan(dx, dy);
    else rotate(dx, dy);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    listen(event, e => points.delete(e.pointerId));
  }
  signal.addEventListener('abort', () => {
    for (const id of points.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    points.clear();
  }, { once: true });
  listen('wheel', event => {
    if (!active() || event.ctrlKey || event.metaKey || !event.deltaY) return;
    event.preventDefault();
    const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    const rect = canvas.getBoundingClientRect();
    zoom(Math.exp(-clamp(event.deltaY * step * .0015, -.5, .5)),
      2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height);
  });
  listen('dblclick', reset);
  listen('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? pan : rotate;
    switch (event.key) {
      case 'Escape': if (!canvas.closest('dialog[open]')) canvas.blur(); return;
      case 'ArrowLeft': step(-32, 0); break;
      case 'ArrowRight': step(32, 0); break;
      case 'ArrowUp': step(0, -32); break;
      case 'ArrowDown': step(0, 32); break;
      case '+': case '=': zoom(1.2); break;
      case '-': case '_': zoom(1 / 1.2); break;
      case 'Home': case '0': reset(); break;
      default: return;
    }
    event.preventDefault();
  });
}

async function prepare(rows, count, camera, signal) {
  const models = Array.from({ length: count }, () => ({
    min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], sections: []
  }));
  let start = performance.now();
  for (const row of rows) {
    const model = models[row.reference ? 1 : 0];
    model.sections.push(section(row, model));
    if (performance.now() - start > 14) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      start = performance.now();
    }
  }
  return { models, home: frame(models, camera) };
}

function renderer(gl, models, release) {
  const shader = program(gl);
  release.push(() => gl.deleteProgram(shader));
  const uniforms = {};
  for (const key of ['turn', 'scale', 'offset', 'diffuse', 'cutout', 'pass'])
    uniforms[key] = gl.getUniformLocation(shader, key);
  const [surface, reference = surface] = upload(gl, models, release);
  gl.useProgram(shader);
  gl.uniform1i(uniforms.diffuse, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.clearColor(0, 0, 0, 0);
  check(!gl.isContextLost(), interrupted);
  const maxSide = Math.min(4096, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));

  function batch(meshes, channel, pass = 0) {
    gl.uniform1i(uniforms.pass, pass);
    for (const mesh of meshes) {
      gl.bindVertexArray(mesh.vao);
      gl.bindTexture(gl.TEXTURE_2D, mesh[channel]);
      gl.uniform1i(uniforms.cutout, mesh.cutout ? 1 : 0);
      if (pass === 2) gl.drawElements(gl.LINES, mesh.count * 2, gl.UNSIGNED_SHORT, mesh.count * 2);
      else gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    }
  }
  return (canvas, home, { mode, split, magnification, yaw, pitch, x, y }) => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2, maxSide / Math.max(w, h),
      Math.sqrt(limits.screen / (w * h)));
    const desiredWidth = Math.max(1, Math.round(w * ratio)), desiredHeight = Math.max(1, Math.round(h * ratio));
    if (canvas.width !== desiredWidth) canvas.width = desiredWidth;
    if (canvas.height !== desiredHeight) canvas.height = desiredHeight;
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const box = home.project(yaw,pitch);
    const sy = .84 * magnification / Math.max(box.height, box.width * h / w, .001);
    const sx = sy * h / w;
    gl.uniform2f(uniforms.scale, sx, sy);
    gl.uniform2f(uniforms.offset, x - box.cx*sx, y - box.cy*sy);
    gl.uniformMatrix3fv(uniforms.turn, false, box.turn);

    if (mode === 'compare') {
      // Use one full-width projection and two disjoint pixel ranges. This
      // keeps the two meshes registered while the divider or camera moves.
      const left = Math.round(width * split);
      gl.enable(gl.SCISSOR_TEST);
      try {
        if (left > 0) {
          gl.scissor(0, 0, left, height);
          batch(reference, 'original');
        }
        if (left < width) {
          gl.scissor(left, 0, width - left, height);
          batch(surface, 'hd');
        }
      } finally {
        gl.disable(gl.SCISSOR_TEST);
      }
    } else if (mode === 'wire') {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
      try { batch(surface, 'hd', 1); }
      finally { gl.disable(gl.POLYGON_OFFSET_FILL); }
      batch(surface, 'hd', 2);
    } else if (mode === 'original') batch(reference, 'original');
    else batch(surface, 'hd');
  };
}

/** Supply CSS dimensions independent of the drawing buffer. The starting
 * camera uses degrees, rotation uses drag pixels and zoom is multiplicative.
 * Split is the fraction of the full viewport occupied by the original. */
export async function createModelView(canvas, parts, materials, {
  signal, onInteraction, onReset, referenceParts = null, camera = null
} = {}) {
  signal?.throwIfAborted();
  if (camera != null) {
    check(Array.isArray(camera) && camera.length === 2 && Number.isFinite(camera[0]) && Number.isFinite(camera[1])
      && Math.abs(camera[0]) <= 360 && Math.abs(camera[1]) <= 89,
      'Choose a camera yaw from −360° to 360° and pitch from −89° to 89°.');
    camera = camera.map(value => value * Math.PI / 180);
  }
  const rows = inspect(parts, materials, referenceParts);
  const count = referenceParts == null ? 1 : 2;
  const lifetime = new AbortController(), release = [];
  const active = lifetime.signal;
  const state = { mode: referenceParts ? 'compare' : 'surface', split: .5, magnification: 1, yaw: 0, pitch: 0, x: 0, y: 0 };
  const measurable = () => !canvas.hidden && canvas.clientWidth > 0 && canvas.clientHeight > 0;
  let gl, render, models, home, resize, pending = 0, busy = false;

  function dispose() {
    if (active.aborted) return;
    lifetime.abort();
    if (pending) cancelAnimationFrame(pending);
    resize?.disconnect();
    signal?.removeEventListener('abort', dispose);
    if (owners.get(canvas) === dispose) {
      owners.delete(canvas);
      if (gl && !gl.isContextLost()) {
        gl.bindVertexArray(null);
        gl.useProgram(null);
        gl.disable(gl.SCISSOR_TEST);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      }
    }
    while (release.length) release.pop()();
    rows.length = 0;
    models = home = render = gl = null;
  }
  function fail(error) {
    if (active.aborted) return;
    dispose();
    canvas.dispatchEvent(new CustomEvent('modelviewerror', { detail: error.message || interrupted, bubbles: true }));
  }

  // A hidden panel must not block its caller or allocate a graphics context.
  // A resize or explicit view change starts the first measurable draw.
  async function draw() {
    pending = 0;
    if (active.aborted || busy || !measurable()) return;
    busy = true;
    try {
      if (!home) {
        const ready = await prepare(rows, count, camera, active);
        active.throwIfAborted();
        rows.length = 0;
        ({ models, home } = ready);
        state.yaw += home.yaw;
        state.pitch = clamp(state.pitch + home.pitch, -Math.PI / 2, Math.PI / 2);
        if (!measurable()) return;
      }
      const initial = !render;
      if (initial) {
        gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: true });
        check(gl && !gl.isContextLost(), unavailable);
        contexts.set(canvas, gl);
        render = renderer(gl, models, release);
        models.length = 0;
      }
      if (gl.isContextLost()) throw new Error(interrupted);
      render(canvas, home, state);
      if (initial) check(gl.getError() === gl.NO_ERROR && !gl.isContextLost(),
        'The model could not fit in graphics memory.');
    } finally {
      busy = false;
    }
  }
  function invalidate() {
    if (!active.aborted && !pending && !busy) pending = requestAnimationFrame(() => draw().catch(fail));
  }
  function changed() {
    if (active.aborted) return;
    invalidate();
    onInteraction?.({ mode: state.mode, zoom: state.magnification, split: state.split });
  }
  function rotate(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const rate = 2 * Math.PI / clamp(canvas.clientWidth, 360, 880);
    state.yaw = (state.yaw + dx * rate) % (Math.PI * 2);
    state.pitch = clamp(state.pitch + dy * rate, -Math.PI / 2, Math.PI / 2);
    changed();
  }
  function translate(a, b) {
    const limit = Math.max(.3, state.magnification - .35);
    state.x = clamp(a, -limit, limit);
    state.y = clamp(b, -limit, limit);
    changed();
  }
  function pan(dx, dy) {
    if (canvas.clientWidth && canvas.clientHeight)
      translate(state.x + dx * 2 / canvas.clientWidth, state.y - dy * 2 / canvas.clientHeight);
  }
  function zoom(factor, px = 0, py = 0) {
    if (!(factor > 0) || ![factor, px, py].every(Number.isFinite)) return;
    const next = clamp(state.magnification * factor, .5, 8), ratio = next / state.magnification;
    state.magnification = next;
    translate(px + (state.x - px) * ratio, py + (state.y - py) * ratio);
  }
  function reset() {
    state.yaw = home?.yaw ?? 0;
    state.pitch = home?.pitch ?? 0;
    state.magnification = 1;
    state.x = state.y = 0;
    onReset?.();
    changed();
  }
  function setMode(next) {
    check(['surface', 'wire', 'original', 'compare'].includes(next), 'Choose a supported model view.');
    if (state.mode === next) return invalidate();
    state.mode = next;
    changed();
  }
  function setSplit(fraction) {
    check(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1, 'Choose a split between 0 and 1.');
    if (fraction === state.split) return;
    state.split = fraction;
    if (state.mode === 'compare') changed();
  }

  owners.get(canvas)?.();
  owners.set(canvas, dispose);
  signal?.addEventListener('abort', dispose, { once: true });
  try {
    await draw();
    active.throwIfAborted();
    const touch = canvas.style.touchAction;
    canvas.style.touchAction = 'none';
    release.push(() => { canvas.style.touchAction = touch; });
    for (const [name, value] of [
      ['tabindex', '0'], ['aria-label', 'Interactive 3D model'],
      ['aria-description', 'Drag or use the arrows to rotate. Hold Shift to pan. Pinch or use plus and minus to zoom. Home resets the view.']
    ]) {
      if (canvas.hasAttribute(name)) continue;
      canvas.setAttribute(name, value);
      release.push(() => canvas.removeAttribute(name));
    }
    bindViewControls(canvas, active, { rotate, zoom, reset, pan });
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      fail(new Error(interrupted));
    }, { signal: active });
    resize = new ResizeObserver(invalidate);
    resize.observe(canvas);
    window.addEventListener('resize', invalidate, { signal: active });
    return { reset, zoom, rotate, setMode, setSplit, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
