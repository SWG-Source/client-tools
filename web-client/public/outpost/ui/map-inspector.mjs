// A read-only view of already decoded DDS levels. Never change the pixels
// bound to the 3D renderer. Both mesh transports use top-down texture V.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const maxCopies = 500000;
const overBudget = 'The UV layout exceeds the drawing budget.';
const unpack = text => Uint8Array.fromBase64
  ? Uint8Array.fromBase64(text)
  : Uint8Array.from(atob(text), c => c.charCodeAt(0));

// Keep each triangle intact across UV seams. Wrapping vertices individually
// would draw a long false edge across the map. Repeat the triangle over the
// unit tiles its bounds intersect, then clip the wire to the displayed image.
function layout(part, kind, paths, remaining) {
  const cached = paths.get(part);
  if (cached?.kind === kind) {
    if (cached.copies > remaining) throw Error(overBudget);
    return cached;
  }
  // Each triangle takes eight base64 characters and draws at least once.
  if (part.i.length > remaining * 8) throw Error(overBudget);
  const stride = kind === 'ship' ? 32 : 24;
  const offset = kind === 'ship' ? 24 : 12;
  const vertices = unpack(part.v), indices = unpack(part.i);
  if (vertices.length % stride || indices.length % 6) throw Error('Incomplete UV data.');
  const v = new DataView(vertices.buffer, vertices.byteOffset, vertices.length);
  const i = new DataView(indices.buffer, indices.byteOffset, indices.length);
  const path = new Path2D();
  let copies = 0;
  for (let p = 0; p < indices.length; p += 6) {
    const a = i.getUint16(p, true) * stride + offset;
    const b = i.getUint16(p + 2, true) * stride + offset;
    const c = i.getUint16(p + 4, true) * stride + offset;
    const ax = v.getFloat32(a, true), ay = v.getFloat32(a + 4, true);
    const bx = v.getFloat32(b, true), by = v.getFloat32(b + 4, true);
    const cx = v.getFloat32(c, true), cy = v.getFloat32(c + 4, true);
    const x = Math.floor(Math.min(ax, bx, cx)), y = Math.floor(Math.min(ay, by, cy));
    const right = Math.max(x + 1, Math.ceil(Math.max(ax, bx, cx)));
    const bottom = Math.max(y + 1, Math.ceil(Math.max(ay, by, cy)));
    copies += (right - x) * (bottom - y);
    if (!Number.isSafeInteger(copies) || copies > remaining ||
        Math.max(Math.abs(x), Math.abs(y), right, bottom) > 65537) {
      throw Error(overBudget);
    }
    for (let u = x; u < right; ++u) for (let t = y; t < bottom; ++t) {
      path.moveTo(ax - u, ay - t);
      path.lineTo(bx - u, by - t);
      path.lineTo(cx - u, cy - t);
      path.closePath();
    }
  }
  const result = { kind, path, copies, triangles: indices.length / 6 };
  paths.set(part, result);
  return result;
}

const markup = '<div class="mi-toolbar">' +
  '<div class="mi-tools">' +
    '<select aria-label="Texture channel" title="Texture channel">' +
      '<option value="rgb">RGB</option><option value="3">Alpha</option>' +
      '<option value="0">Red</option><option value="1">Green</option><option value="2">Blue</option>' +
    '</select>' +
    '<select class="mi-mip" aria-label="Mip level" title="Original texture and smaller mip levels"></select>' +
    '<button type="button" class="mi-uv" aria-pressed="false" title="Show how the mesh uses this texture">' +
      '<svg width="15" height="15" viewBox="0 0 18 18" aria-hidden="true">' +
        '<path d="M2 2h14v14H2ZM2 2l7 9 7-9M2 16l7-5 7 5" fill="none" stroke="currentColor" stroke-width="1.4"/>' +
      '</svg>UVs</button>' +
    '<button type="button" class="mi-sample" aria-pressed="false" title="Sample a pixel with the arrow keys (S)">Sample</button>' +
  '</div>' +
  '<div class="mi-scale">' +
    '<button type="button" class="mi-fit" title="Fit the map to the viewer">Fit</button>' +
    '<button type="button" class="mi-one" title="Show pixels at actual size">1:1</button>' +
    '<button type="button" class="mi-minus" aria-label="Zoom out" title="Zoom out">−</button>' +
    '<span class="mi-value"></span>' +
    '<button type="button" class="mi-plus" aria-label="Zoom in" title="Zoom in">+</button>' +
  '</div></div>' +
  '<div class="mi-port" tabindex="0" role="group" ' +
    'aria-description="Arrow keys pan. S switches to sampling one pixel at a time. Escape ends sampling. Plus and minus zoom. Home fits the view. Press 1 for actual size or U for UVs.">' +
    '<canvas class="mi-image" role="img"></canvas><canvas class="mi-lines" aria-hidden="true" hidden></canvas>' +
  '</div>' +
  '<div class="mi-info"><span class="mi-message" role="status"></span>' +
    '<span class="mi-pixel" aria-live="off"></span></div>';

function paint(image, level, channel) {
  const { width, height, pixels } = level;
  if (!width || !height || width > 4096 || height > 4096 || pixels.length !== width * height * 4)
    throw Error('This texture level is incomplete.');
  if (image.width !== width) image.width = width;
  if (image.height !== height) image.height = height;
  const ctx = image.getContext('2d', { alpha: false });
  if (!ctx) throw Error('The browser could not display this texture.');
  const layer = ctx.createImageData(width, height), rgba = layer.data;
  let constant = true;
  if (channel === 'rgb') {
    rgba.set(pixels);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  } else {
    const component = Number(channel);
    for (let i = 0; i < rgba.length; i += 4) {
      const value = pixels[i + component];
      rgba[i] = rgba[i + 1] = rgba[i + 2] = value;
      rgba[i + 3] = 255;
      if (value !== rgba[0]) constant = false;
    }
  }
  ctx.putImageData(layer, 0, 0);
  return channel === '3' && constant ? 'Uniform alpha ' + rgba[0] : '';
}

// The caller chooses the matching sections for a specific material and LOD.
// show({ image: readDDS(...), parts: [{ v, i }], kind: 'preview' | 'ship', label })
export function createMapInspector(host, { signal } = {}) {
  const root = document.createElement('div');
  root.className = 'mi-inspector';
  root.hidden = true;
  root.innerHTML = markup;
  host.replaceChildren(root);
  const find = name => root.querySelector('.mi-' + name);
  const port = find('port'), image = find('image'), lines = find('lines');
  const pin = document.createElement('span');
  pin.className = 'mi-pin';
  pin.hidden = true;
  pin.setAttribute('aria-hidden','true');
  port.append(pin);
  const message = find('message'), pixel = find('pixel'), value = find('value');
  const mip = find('mip'), channel = root.querySelector('select'), uv = find('uv');
  const fit = find('fit'), actual = find('one'), plus = find('plus'), minus = find('minus');
  const lifetime = new AbortController(), points = new Map();
  let paths = new WeakMap();
  const sampler = find('sample');
  let source, level, camera, bounds, wire, cursor, pending = 0, note = '';
  const listen = (el, type, fn) => el.addEventListener(type, fn, { signal: lifetime.signal, passive: false });
  const announce = text => { if (message.textContent !== text) message.textContent = text; };
  const press = (button, on) => button.setAttribute('aria-pressed', String(on));
  const mapAt = (x, y) => [(x - bounds.left) / bounds.width, (y - bounds.top) / bounds.height];

  function hideWire() {
    wire = null;
    lines.hidden = true;
    press(uv, false);
  }
  function trace() {
    // All sections share one draw budget, even when switching LODs or
    // maps reuses some previously traced sections.
    let remaining = maxCopies;
    try {
      return source.parts.map(part => {
        const row = layout(part, source.kind, paths, remaining);
        remaining -= row.copies;
        return row;
      });
    } catch (error) {
      paths = new WeakMap();
      throw Error(error.message === overBudget ? overBudget : 'No readable UV layout for this map');
    }
  }
  async function toggleWire() {
    if (!source || uv.disabled) return;
    if (!source.parts?.length && source.loadParts) {
      const selected = source;
      uv.disabled = true;
      uv.title = 'Loading UV layout…';
      announce(uv.title);
      try {
        const parts = await selected.loadParts();
        if (selected !== source || lifetime.signal.aborted) return;
        if (!parts.length) throw Error('No layout');
        selected.parts = parts;
        uv.title = 'Show how the mesh uses this texture';
      } catch {
        if (selected === source) {
          uv.title = 'UV layout unavailable. Press U to retry.';
          announce(uv.title);
        }
        return;
      } finally {
        if (selected === source) uv.disabled = false;
      }
    }
    if (wire) hideWire();
    else {
      try {
        wire = trace();
        press(uv, true);
      } catch (error) {
        hideWire();
        uv.disabled = true;
        uv.title = error.message;
      }
    }
    request();
  }
  // Use a fresh transparent surface at the base map's resolution. Trace
  // only geometry, independent of the visible channel, mip, pan and zoom.
  async function uvTemplate() {
    if (!source || source.kind !== 'ship' || !source.parts?.length)
      throw Error('Choose a ship texture with a UV layout.');
    const selection = source;
    const { width, height } = selection.image;
    if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 2048))
      throw Error('Choose a map up to 2,048 pixels per side.');
    const rows = wire ?? trace();
    const output = document.createElement('canvas');
    output.width = width;
    output.height = height;
    try {
      const ctx = output.getContext('2d', { alpha: true });
      if (!ctx) throw Error('The UV template is unavailable.');
      ctx.strokeStyle = '#fff';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 1;
      for (const row of rows) {
        // The canvas clips the repeated paths to the single texture tile.
        const scaled = new Path2D();
        scaled.addPath(row.path, { a: width, d: height });
        ctx.stroke(scaled);
      }
      const png = await new Promise(resolve => output.toBlob(resolve, 'image/png'));
      if (selection !== source) throw new DOMException('The selected map changed.', 'AbortError');
      if (!png) throw Error('The browser could not create the UV template.');
      return png;
    } finally {
      output.width = output.height = 1;
    }
  }
  function overlay(w, h) {
    const ctx = lines.getContext('2d');
    if (!ctx) throw Error('The UV overlay is unavailable.');
    const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(4000000 / (w * h)));
    const width = Math.round(w * ratio), height = Math.round(h * ratio);
    if (lines.width !== width) lines.width = width;
    if (lines.height !== height) lines.height = height;
    const b = bounds;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    try {
      ctx.scale(width / w, height / h);
      ctx.translate(b.left, b.top);
      ctx.scale(b.width, b.height);
      ctx.beginPath();
      ctx.rect(0, 0, 1, 1);
      ctx.clip();
      ctx.lineJoin = 'round';
      for (const [color, weight] of [['#0a0907bc', 1.9], ['#ffdc88ce', .85]]) {
        ctx.lineWidth = weight / Math.sqrt(b.width * b.height);
        ctx.strokeStyle = color;
        for (const row of wire) ctx.stroke(row.path);
      }
    } finally { ctx.restore(); }
    lines.hidden = false;
  }
  // Multiple wheel or touch events can arrive before a frame. Update the
  // camera and its bounds together so the next event uses the new position.
  function project(w, h) {
    const fitted = Math.min(w / level.width, h / level.height);
    const min = Math.min(fitted, 1), max = Math.max(fitted, 32);
    const scale = clamp(camera.scale ?? fitted, min, max);
    const width = level.width * scale, height = level.height * scale;
    const left = width <= w ? (w - width) / 2 : clamp(w / 2 - camera.u * width, w - width, 0);
    const top = height <= h ? (h - height) / 2 : clamp(h / 2 - camera.v * height, h - height, 0);
    bounds = { width, height, left, top, scale, min, max };
    [camera.u, camera.v] = mapAt(w / 2, h / 2);
  }
  function draw() {
    pending = 0;
    if (!level) return;
    const w = port.clientWidth, h = port.clientHeight;
    if (!w || !h) return;
    project(w, h);
    const { left, top, width, height, scale, min, max } = bounds;
    image.style.transform = 'translate(' + left + 'px,' + top + 'px) scale(' + scale + ')';
    image.style.imageRendering = scale >= 1 ? 'pixelated' : 'auto';
    image.hidden = false;
    const mark = cursor ? [(cursor.x + .5) / level.width, (cursor.y + .5) / level.height] : source.point;
    pin.hidden = !mark;
    if (mark) {
      const [u,v] = mark;
      pin.style.left = (left + u * width) + 'px';
      pin.style.top = (top + v * height) + 'px';
    }
    if (cursor) readPixel(cursor.x, cursor.y);
    port.dataset.pan = String(width > w || height > h);
    value.textContent = Math.round(scale * 100).toLocaleString('en-US') + '%';
    press(fit, camera.scale === null);
    press(actual, camera.scale !== null && scale === 1);
    minus.disabled = scale <= min;
    plus.disabled = scale >= max;
    if (wire) {
      try { overlay(w, h); }
      catch {
        hideWire();
        uv.disabled = true;
        uv.title = 'The UV overlay is unavailable';
      }
    }
    const triangles = wire?.reduce((n, row) => n + row.triangles, 0);
    const description = triangles ? triangles.toLocaleString('en-US') + ' triangles' :
      note || 'Tap to explore · S to sample · U for UVs';
    announce(uv.disabled ? uv.title : source.image.format + ' · ' + description);
  }
  function request() {
    if (level && !pending) pending = requestAnimationFrame(draw);
  }

  function sample(x, y) {
    if (cursor) return;
    pixel.textContent = '';
    if (!bounds || !level) return;
    const [u, v] = mapAt(x, y);
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return;
    readPixel(Math.floor(u * level.width), Math.floor(v * level.height));
  }
  function readPixel(col, row) {
    const p = 4 * (col + row * level.width);
    const hex = n => n.toString(16).padStart(2, '0');
    const raw = level.pixels;
    const color = '#' + hex(raw[p]) + hex(raw[p + 1]) + hex(raw[p + 2]);
    pixel.style.setProperty('--mi-color', color);
    const text = col + ', ' + row + '   ' + color.toUpperCase() + '   A ' + raw[p + 3];
    if (pixel.textContent !== text) pixel.textContent = text;
  }
  function endSample() {
    cursor = null;
    press(sampler, false);
    pixel.setAttribute('aria-live', 'off');
    pixel.textContent = '';
  }
  function stepPixel(dx, dy) {
    const start = source.point || [camera.u, camera.v];
    cursor = {
      x: clamp((cursor?.x ?? Math.floor(start[0] * level.width)) + dx, 0, level.width - 1),
      y: clamp((cursor?.y ?? Math.floor(start[1] * level.height)) + dy, 0, level.height - 1)
    };
    const u = (cursor.x + .5) / level.width, v = (cursor.y + .5) / level.height;
    const x = bounds.left + u * bounds.width, y = bounds.top + v * bounds.height;
    if (x < 12 || x > port.clientWidth - 12) camera.u = u;
    if (y < 12 || y > port.clientHeight - 12) camera.v = v;
    request();
  }
  function toggleSample() {
    if (!bounds || !level) return;
    if (cursor) {
      endSample();
      request();
    } else {
      press(sampler, true);
      pixel.setAttribute('aria-live', 'polite');
      stepPixel(0, 0);
    }
    port.focus({ preventScroll: true });
  }
  function reset(scale = null) {
    endSample();
    camera = { scale, u: .5, v: .5 };
    pixel.textContent = '';
    request();
  }
  function move(dx, dy, factor = 1, x = port.clientWidth / 2, y = port.clientHeight / 2) {
    if (!bounds) return;
    const w = port.clientWidth, h = port.clientHeight;
    if (!w || !h) return;
    const { scale, min, max } = bounds;
    const next = clamp(scale * factor, min, max);
    const [u, v] = mapAt(x, y);
    camera.u = u + (w / 2 - x - dx) / (level.width * next);
    camera.v = v + (h / 2 - y - dy) / (level.height * next);
    if (next !== scale) camera.scale = next;
    project(w, h);
    pixel.textContent = '';
    request();
  }
  function refresh() {
    endSample();
    pin.hidden = image.hidden = lines.hidden = true;
    try {
      const selected = source.image.levels[mip.selectedIndex];
      if (!camera) reset();
      else if (level && camera.scale !== null && camera.scale !== 1) {
        camera.scale *= level.width / selected.width;
      }
      level = selected;
      note = paint(image, level, channel.value);
      const label = source.label + ' · ' + channel.selectedOptions[0].textContent + ' · ' + mip.selectedOptions[0].textContent;
      image.setAttribute('aria-label', label);
      port.setAttribute('aria-label', 'Inspect ' + label);
      request();
    } catch (e) {
      level = bounds = null;
      announce(e.message || 'Cannot show this texture level.');
    }
  }

  listen(mip, 'change', refresh);
  listen(channel, 'change', refresh);
  listen(uv, 'click', toggleWire);
  listen(sampler, 'click', toggleSample);
  listen(port, 'click', () => port.focus({ preventScroll: true }));
  listen(plus, 'click', () => move(0, 0, 1.5));
  listen(minus, 'click', () => move(0, 0, 1 / 1.5));
  listen(fit, 'click', () => reset());
  listen(actual, 'click', () => reset(1));
  listen(port, 'keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key.toLowerCase() === 's' || (cursor && e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggleSample();
      return;
    }
    if (e.key === 'Escape') { port.blur(); return; }
    if (cursor && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      stepPixel(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
        e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
      return;
    }
    const d = e.shiftKey ? 100 : 32;
    switch (e.key) {
      case 'ArrowRight': move(-d, 0); break;
      case 'ArrowLeft': move(d, 0); break;
      case 'ArrowDown': move(0, -d); break;
      case 'ArrowUp': move(0, d); break;
      case '=': case '+': move(0, 0, 1.5); break;
      case '-': case '_': move(0, 0, 1 / 1.5); break;
      case 'Home': case '0': reset(); break;
      case '1': reset(1); break;
      case 'u': case 'U': toggleWire(); break;
      default: return;
    }
    e.preventDefault();
  });
  const pointer = e => {
    const box = port.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  listen(port, 'wheel', e => {
    if (!port.matches(':focus') && !port.closest('dialog[open]')) return;
    if (!bounds || !e.deltaY || e.ctrlKey || e.metaKey) return;
    const { x, y } = pointer(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? port.clientHeight : 1;
    const step = clamp(-e.deltaY * unit * .0015, -.5, .5);
    if (step < 0 && bounds.scale <= bounds.min || step > 0 && bounds.scale >= bounds.max) return;
    e.preventDefault();
    move(0, 0, Math.exp(step), x, y);
  });
  listen(port, 'dblclick', e => {
    if (!bounds) return;
    if (camera.scale !== null) return reset();
    const { x, y } = pointer(e);
    move(0, 0, 1 / bounds.scale, x, y);
  });
  listen(port, 'pointerdown', e => {
    if (e.button !== 0 || points.size >= 2) return;
    if (e.pointerType === 'touch' && !port.matches(':focus') && !port.closest('dialog[open]')) return;
    if (cursor) { endSample(); request(); }
    port.focus({ preventScroll:true });
    port.setPointerCapture(e.pointerId);
    const point = pointer(e);
    points.set(e.pointerId, point);
    sample(point.x, point.y);
  });
  listen(port, 'pointermove', e => {
    const prev = points.get(e.pointerId), next = pointer(e);
    if (!prev) return sample(next.x, next.y);
    points.set(e.pointerId, next);
    if (points.size === 1 && port.dataset.pan === 'false') return sample(next.x, next.y);
    if (points.size === 1) return move(next.x - prev.x, next.y - prev.y);
    const anchor = [...points.values()].find(p => p !== next);
    const before = Math.hypot(prev.x - anchor.x, prev.y - anchor.y);
    const after = Math.hypot(next.x - anchor.x, next.y - anchor.y);
    if (before >= 8 && after >= 8)
      move((next.x - prev.x) / 2, (next.y - prev.y) / 2, after / before,
        (prev.x + anchor.x) / 2, (prev.y + anchor.y) / 2);
  });
  listen(port, 'pointerleave', e => { if (!cursor && e.pointerType !== 'touch') pixel.textContent = ''; });
  for (const event of ['pointerup','pointercancel','lostpointercapture'])
    listen(port, event, e => points.delete(e.pointerId));

  const observer = new ResizeObserver(request);
  observer.observe(port);

  function clear() {
    endSample();
    cancelAnimationFrame(pending);
    pending = 0;
    for (const id of points.keys()) if (port.hasPointerCapture(id)) port.releasePointerCapture(id);
    points.clear();
    paths = new WeakMap();
    source = level = bounds = camera = null;
    hideWire();
    root.hidden = true;
    image.width = image.height = lines.width = lines.height = 1;
    pixel.textContent = '';
    announce('');
  }
  function show(next) {
    if (lifetime.signal.aborted) return;
    endSample();
    const keepWire = !!wire;
    const same = next.image === source?.image && level;
    // Retain the region of interest when switching to a normal map or a
    // repaint on these same mesh sections, even if the map sizes differ.
    const sameSurface = source && next.parts?.length && next.parts.length === source.parts?.length &&
      next.parts.every((part, i) => part === source.parts[i]);
    const newPick = next.point && next.point !== source?.point;
    source = next;
    root.hidden = false;
    hideWire();
    const valid = ['ship', 'preview'].includes(next.kind) && (next.parts?.length || next.loadParts);
    uv.disabled = !valid;
    uv.title = valid ? 'Show how the mesh uses this texture' : 'No UV layout for this map';
    if (!same) {
      const index = sameSurface ? Math.max(0, mip.selectedIndex) : 0;
      if (!sameSurface) {
        channel.value = 'rgb';
        camera = bounds = null;
      }
      mip.replaceChildren(...next.image.levels.map(({ width, height }, index) =>
        new Option('Mip ' + index + ' · ' + width + ' × ' + height, String(index))));
      mip.selectedIndex = Math.min(index, next.image.levels.length - 1);
      refresh();
    } else request();
    if (newPick && level) {
      const [u,v] = source.point;
      camera = { u, v, scale: Math.max(1, 960 / Math.max(level.width, level.height)) };
      request();
    }
    if (valid && keepWire) toggleWire();
  }
  function dispose() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    signal?.removeEventListener('abort', dispose);
    observer.disconnect();
    clear();
    root.remove();
  }
  if (signal?.aborted) dispose();
  else signal?.addEventListener('abort', dispose, { once:true });
  return { show, clear, dispose, uvTemplate };
}
