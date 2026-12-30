// Frame recorder for normal play (?perf=1). Off by default; imported only when asked.
//
// What it records, once per second: frames shown, median / 99th percentile / longest frame,
// game-thread time per frame when the engine reports it, frames over 33 and 100 ms, tab
// visibility, memory, and a coarse activity mark (unknown, loading, standing, walking, running; town or open
// country; planet name). Once per session: browser, renderer, canvas/screen size, device pixel
// ratio, picture options and JSPI. Nothing else: no character, account or server names, no chat,
// no pictures, no URLs.
//
// Where it goes: only to the local gateway the page came from (POST /native/perf, written to
// its private runtime/perf folder), or, when the page is not on a loopback host, kept in the
// page for the player to download from the summary.
//
// Frame source. The engine may publish a counter block in shared memory (export
// swg_perf_block, layout PERF_BLOCK below); the recorder then reads the game's own frames once a
// second, with no per-frame call into wasm, no readback and no GL query. Without the export it
// falls back to page frames (requestAnimationFrame on the main thread), marked src 'page': that
// is the browser's display cadence, not proof of game frames.
//
// Cost: the per-frame work is one subtraction and one typed-array store (page source) or
// nothing (engine source). The recorder times itself and reports selfUs (microseconds per frame,
// including the once-a-second summary) in every record.

export const PERF_BLOCK = Object.freeze({
  MAGIC: 0x46505753, // 'SWPF' little endian
  VERSION: 1,
  // byte offsets
  // clock (f32 at 20): game-clock seconds per real second, updated once a second; 0 not measured
  // yet, -1 no clock. Rings from 48: frameMs[cap], gameMs[cap], then presentMs[cap] (time inside
  // present, including a direct-present yield). After presentMs (optional, newer engines): f32 speed,
  // the player's ground speed in m/s over ~1 s of real time (-1 unknown; position is never stored).
  magic: 0, version: 4, cap: 8, count: 12, flags: 16, clock: 20, planet: 24, planetBytes: 24, frames: 48,
  // flags
  // VALID: the engine's game-state writer has run at least once (without it activity is 'unknown').
  // AREA: TOWN is meaningful (without it no area is reported).
  LOADING: 1, MOVING: 2, TOWN: 4, DIRECT: 8, VALID: 16, AREA: 32,
  RUN_MPS: 3, // engine act 'running' (src engine) at or above this ground speed; page phase 'running' is src page
});

// The frame's parts (optional, newer engines): exclusive milliseconds on the game thread, present to present, so
// they add up to frameMs. The area follows speedMps, 8-byte aligned; layout in the engine's SwgPerfParts.h.
// The engine measures only while 'request' is 1. Names are by index; both lists only ever grow at the end.
export const PERF_PARTS = Object.freeze({
  MAGIC: 0x50505753, VERSION: 1, SLOT_CAP: 32, COUNTER_CAP: 16, HITCH_BYTES: 200,
  request: 5, seq: 6, hitchCount: 7, // u32 index
  frames: 32, ms: 40, counters: 296, hitch: 424, // byte offsets
  names: Object.freeze(['unassigned', 'input', 'housekeeping', 'network', 'objects', 'animation', 'skinning', 'collision',
    'movement', 'scene', 'terrainUpdate', 'terrainDraw', 'radialPlants', 'staticPlants', 'water', 'culling', 'sceneDraw',
    'particles', 'uiUpdate', 'uiDraw', 'sound', 'loader', 'textureBake', 'graphicsFrame', 'present', 'waiting']),
  counts: Object.freeze(['draws', 'objects', 'skinned', 'loads', 'loadBytes', 'links', 'uploads', 'uploadBytes', 'grownBytes', 'timerReads',
    // build F: files the game thread opened itself (preloaded ones are in 'loads'), their size, objects created, character meshes rebuilt
    'files', 'fileBytes', 'objectsMade', 'meshRebuilds']),
});

const PLANET = /^[a-z][a-z0-9_]{0,22}$/;
const PAGE_RING = 1024;

// Statistics over the first n values of a Float32Array. Sorts a copy of at most a few hundred
// numbers once per second.
export function frameStats(values, n = values.length) {
  if (!(n > 0)) return null;
  const sorted = Float32Array.prototype.slice.call(values, 0, n).sort();
  let over33 = 0, over100 = 0;
  for (let i = 0; i < n; i++) {
    if (sorted[i] > 33.4) over33++;
    if (sorted[i] > 100) over100++;
  }
  const at = q => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  const r = v => Math.round(v * 100) / 100;
  return { frames: n, med: r(at(0.5)), p99: r(at(0.99)), max: r(sorted[n - 1]), over33, over100 };
}

// Reads the engine block, if the module exports it and it is valid. Returns null otherwise.
export function perfBlock(module) {
  try {
    const fn = module?._swg_perf_block;
    if (typeof fn !== 'function') return null;
    const p = Number(fn());
    const heap = module.wasmMemory ?? module.HEAPU8;
    if (!Number.isSafeInteger(p) || p <= 0 || !heap?.buffer || p % 4) return null;
    if (p + PERF_BLOCK.frames > heap.buffer.byteLength) return null;
    const u32 = new Uint32Array(heap.buffer, p, 12);
    if (u32[0] !== PERF_BLOCK.MAGIC || u32[1] !== PERF_BLOCK.VERSION) return null;
    const cap = u32[2];
    if (!(cap >= 64 && cap <= 65536) || (cap & (cap - 1))) return null;
    if (p + PERF_BLOCK.frames + cap * 12 > heap.buffer.byteLength) return null;
    return {
      header: new Int32Array(heap.buffer, p, 6),
      planet: new Uint8Array(heap.buffer, p + PERF_BLOCK.planet, PERF_BLOCK.planetBytes),
      frameMs: new Float32Array(heap.buffer, p + PERF_BLOCK.frames, cap),
      gameMs: new Float32Array(heap.buffer, p + PERF_BLOCK.frames + cap * 4, cap),
      presentMs: new Float32Array(heap.buffer, p + PERF_BLOCK.frames + cap * 8, cap),
      clock: new Float32Array(heap.buffer, p + PERF_BLOCK.clock, 1),
      speed: p + PERF_BLOCK.frames + cap * 12 + 4 <= heap.buffer.byteLength
        ? new Float32Array(heap.buffer, p + PERF_BLOCK.frames + cap * 12, 1) : null,
      cap,
    };
  } catch { return null; }
}

// Turns the engine's part timers on and returns read(), or null when the engine has none. read() gives the totals since
// the last read, per frame, and every frame over 33 ms since then: [frame number, ms, one number per part, one per count].
export function perfParts(module) {
  try {
    const block = perfBlock(module);
    if (!block) return null;
    const { MAGIC, VERSION, SLOT_CAP, COUNTER_CAP, HITCH_BYTES } = PERF_PARTS;
    const base = Number(module._swg_perf_block()) + PERF_BLOCK.frames + block.cap * 12 + 8;
    const buffer = (module.wasmMemory ?? module.HEAPU8).buffer;
    if (base % 8 || base + PERF_PARTS.hitch > buffer.byteLength) return null;
    const head = new Int32Array(buffer, base, 8);
    const [magic, version, slots, counters, hitchCap] = head;
    if (magic !== MAGIC || version !== VERSION || !(slots > 0 && slots <= SLOT_CAP) || !(counters > 0 && counters <= COUNTER_CAP)) return null;
    if (!(hitchCap > 0 && hitchCap <= 4096) || base + PERF_PARTS.hitch + hitchCap * HITCH_BYTES > buffer.byteLength) return null;
    const totals = new Float64Array(buffer, base + PERF_PARTS.frames, 1 + SLOT_CAP + COUNTER_CAP);
    const hitchF = new Float32Array(buffer, base + PERF_PARTS.hitch, hitchCap * HITCH_BYTES / 4);
    const hitchU = new Uint32Array(buffer, base + PERF_PARTS.hitch, hitchCap * HITCH_BYTES / 4);
    const nSlots = Math.min(slots, PERF_PARTS.names.length), nCounts = Math.min(counters, PERF_PARTS.counts.length);
    const r2 = v => Math.round(v * 100) / 100;
    let last = null, seen = Atomics.load(head, PERF_PARTS.hitchCount) >>> 0;
    const snapshot = () => {
      for (let i = 0; i < 8; i++) {
        const s = Atomics.load(head, PERF_PARTS.seq);
        if (s & 1) continue;
        const copy = totals.slice();
        if (Atomics.load(head, PERF_PARTS.seq) === s) return copy;
      }
      return null;
    };
    Atomics.store(head, PERF_PARTS.request, 1);
    last = snapshot();
    return {
      stop() { Atomics.store(head, PERF_PARTS.request, 0); },
      read() {
        const now = snapshot();
        if (!now) return null;
        const before = last ?? new Float64Array(now.length);
        last = now;
        const frames = now[0] - before[0];
        const parts = {}, counts = {};
        if (frames > 0) {
          for (let i = 0; i < nSlots; i++) { const v = r2((now[1 + i] - before[1 + i]) / frames); if (v) parts[PERF_PARTS.names[i]] = v; }
          for (let i = 0; i < nCounts; i++) { const v = Math.round(now[1 + SLOT_CAP + i] - before[1 + SLOT_CAP + i]); if (v) counts[PERF_PARTS.counts[i]] = v; }
        }
        const total = Atomics.load(head, PERF_PARTS.hitchCount) >>> 0;
        const fresh = (total - seen) >>> 0, take = Math.min(fresh, hitchCap - 1);
        const slow = [];
        for (let n = total - take; n < total; n++) {
          const at = (n % hitchCap) * HITCH_BYTES / 4;
          const row = [hitchU[at], r2(hitchF[at + 1])];
          for (let i = 0; i < nSlots; i++) row.push(r2(hitchF[at + 2 + i]));
          for (let i = 0; i < nCounts; i++) row.push(Math.round(hitchF[at + 2 + SLOT_CAP + i]));
          slow.push(row);
        }
        seen = total;
        return { frames, parts, counts, slow, missed: fresh - take };
      },
    };
  } catch { return null; }
}

function planetName(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length && bytes[i]; i++) s += String.fromCharCode(bytes[i]);
  return PLANET.test(s) ? s : null;
}

// Browser name and major version only, from client hints when present.
export function browserVersion(nav = globalThis.navigator) {
  const brands = nav?.userAgentData?.brands;
  if (Array.isArray(brands)) {
    const b = brands.find(x => /^(Google Chrome|Chromium|Microsoft Edge|Opera|Brave)$/.test(x?.brand)) ??
      brands.find(x => x?.brand && !/Not.?A.?Brand/i.test(x.brand));
    if (b) return (b.brand + ' ' + String(b.version).split('.')[0]).slice(0, 40);
  }
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  const m = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(ua);
  if (!m) return 'unknown';
  const name = { Edg: 'Microsoft Edge', OPR: 'Opera', Firefox: 'Firefox', Chrome: 'Chrome', Version: 'Safari' }[m[1]];
  return name + ' ' + m[2];
}

// After several lost cards within a short time a browser gives a page no WebGL any more until it is started again. The client then
// ends by itself, with the code of a clean exit. boot.mjs asks at an exit only; false when it cannot be asked.
export function graphicsOff(make = () => new OffscreenCanvas(1, 1)) {
  try { return !make().getContext('webgl2'); } catch { return false; }
}

// The renderer string, read once from a throwaway 1x1 context that is released right away.
// Never touches the game's canvases. Returns null when the browser hides it.
export function rendererString(make = () => new OffscreenCanvas(1, 1)) {
  let gl;
  try {
    gl = make().getContext('webgl2') ?? null;
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const value = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return typeof value === 'string' ? value.slice(0, 160) : null;
  } catch { return null; }
  finally { try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {} }
}

// Only options that change the picture, from an allow-list. Values are kept only when they are
// short tokens (sizes, modes), never free text.
const PICTURE_PARAMS = ['present', 'water', 'quality', 'preset', 'opfs'];
export function pictureOptions(search, extra = {}) {
  const out = {};
  let params;
  try { params = new URLSearchParams(search ?? ''); } catch { params = new URLSearchParams(); }
  for (const k of PICTURE_PARAMS) {
    const v = params.get(k);
    if (v !== null && /^[A-Za-z0-9_.x-]{0,24}$/.test(v)) out[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && /^[A-Za-z0-9_.x-]{0,24}$/.test(v)) out[k] = v;
  }
  return out;
}

export function createFrameRecorder({
  module, win = globalThis, doc = globalThis.document, now = () => performance.now(),
  sink, session = {}, intervalMs = 1000, flushEvery = 10,
} = {}) {
  const raf = win.requestAnimationFrame?.bind(win), caf = win.cancelAnimationFrame?.bind(win);
  const started = now();
  const page = new Float32Array(PAGE_RING);
  let pageN = 0, lastFrame = 0, rafId = 0, timer = 0, running = false;
  let block = null, blockSeen = 0, parts = null;
  let selfMs = 0, selfFrames = 0, phase = 'loading';
  let hidden = false, wasHidden = false;
  const seconds = [], pending = [];
  const totals = { frames: 0, over33: 0, over100: 0, seconds: 0, worst: 0, src: 'page', meds: [] };

  const onFrame = t => {
    const a = now();
    if (lastFrame) {
      if (pageN < PAGE_RING) page[pageN] = t - lastFrame;
      pageN++;
    }
    lastFrame = t;
    rafId = raf(onFrame);
    selfMs += now() - a;
    selfFrames++;
  };

  const onVisibility = () => {
    hidden = doc?.visibilityState === 'hidden';
    if (hidden) wasHidden = true;
  };

  const memory = () => {
    const out = {};
    const wasm = (module?.wasmMemory ?? module?.HEAPU8)?.buffer?.byteLength;
    if (Number.isFinite(wasm)) out.wasmMB = Math.round(wasm / 1048576);
    const js = win.performance?.memory?.usedJSHeapSize;
    if (Number.isFinite(js)) out.jsMB = Math.round(js / 1048576);
    return out;
  };

  const tick = () => {
    const a = now();
    if (!block && phase !== 'loading') { block = perfBlock(module); if (block) parts = perfParts(module); }
    const split = parts?.read();
    let stats = null, game = null, present = null, clock = null, src = 'page', flags = 0, planet = null, speed = null;
    if (block) {
      src = 'engine';
      const count = Atomics.load(block.header, 3) >>> 0;
      const fresh = Math.min((count - blockSeen) >>> 0, block.cap);
      if (fresh > 0) {
        const f = new Float32Array(fresh), g = new Float32Array(fresh), q = new Float32Array(fresh);
        for (let i = 0; i < fresh; i++) {
          const slot = (count - fresh + i) & (block.cap - 1);
          f[i] = block.frameMs[slot];
          g[i] = block.gameMs[slot];
          q[i] = block.presentMs[slot];
        }
        stats = frameStats(f);
        const gs = frameStats(g), ps = frameStats(q);
        if (gs) game = { med: gs.med, p99: gs.p99, max: gs.max };
        if (ps) present = { med: ps.med, p99: ps.p99, max: ps.max };
      }
      blockSeen = count;
      flags = Atomics.load(block.header, 4) >>> 0;
      const valid = flags & PERF_BLOCK.VALID;
      planet = valid ? planetName(block.planet) : null;
      const v = valid && block.speed ? block.speed[0] : -1;
      if (v >= 0 && v < 1000) speed = Math.round(v * 100) / 100;
      const c = block.clock[0];
      if (c === -1 || (c > 0 && c < 100)) clock = Math.round(c * 1000) / 1000;
    } else {
      stats = frameStats(page, Math.min(pageN, PAGE_RING));
    }
    pageN = 0;
    const activity = block
      ? (!(flags & PERF_BLOCK.VALID) ? 'unknown' : flags & PERF_BLOCK.LOADING ? 'loading'
        : flags & PERF_BLOCK.MOVING ? (speed !== null && speed >= PERF_BLOCK.RUN_MPS ? 'running' : 'walking') : 'standing')
      : phase;
    const vis = hidden ? 'hidden' : wasHidden ? 'mixed' : 'visible';
    wasHidden = hidden;
    const rec = {
      type: 's', t: Math.round((now() - started) / 100) / 10, src,
      ...(stats ?? { frames: 0 }),
      ...(game && { game }),
      ...(present && { presentMs: present }),
      ...(clock !== null && { clock }),
      vis, act: activity,
      ...(block && (flags & PERF_BLOCK.VALID) && (flags & PERF_BLOCK.AREA) && !(flags & PERF_BLOCK.LOADING) && { area: flags & PERF_BLOCK.TOWN ? 'town' : 'open' }),
      ...(speed !== null && { speed }),
      ...(planet && { planet }),
      ...(block && { present: flags & PERF_BLOCK.DIRECT ? 'direct' : 'readback' }),
      ...(split?.frames && { parts: split.parts, counts: split.counts }),
      ...memory(),
    };
    selfMs += now() - a;
    const frames = Math.max(1, stats?.frames ?? 0, selfFrames);
    rec.selfUs = Math.round((selfMs / frames) * 1000 * 10) / 10;
    selfMs = 0; selfFrames = 0;
    if (stats) {
      totals.frames += stats.frames; totals.over33 += stats.over33; totals.over100 += stats.over100;
      totals.worst = Math.max(totals.worst, stats.max); totals.meds.push(stats.med);
    }
    totals.seconds++; totals.src = src;
    seconds.push(rec);
    if (seconds.length > 3600) seconds.shift();
    pending.push(rec);
    if (split?.slow.length) pending.push({ type: 'slow', t: rec.t, ...(split.missed && { missed: split.missed }), rows: split.slow });
    if (pending.length >= flushEvery) flush();
  };

  const flush = (final = false) => {
    if (!pending.length || typeof sink !== 'function') return;
    const lines = pending.splice(0);
    try { sink(lines, final); } catch {}
  };

  const recorder = {
    start() {
      if (running) return recorder;
      running = true;
      onVisibility();
      doc?.addEventListener?.('visibilitychange', onVisibility);
      pending.push({ type: 'session', v: 1, ...session });
      if (raf) rafId = raf(onFrame);
      timer = win.setInterval(tick, intervalMs);
      return recorder;
    },
    stop() {
      if (!running) return;
      running = false;
      if (rafId && caf) caf(rafId);
      win.clearInterval(timer);
      parts?.stop();
      doc?.removeEventListener?.('visibilitychange', onVisibility);
      pending.push({ type: 'end', t: Math.round((now() - started) / 100) / 10 });
      flush(true);
    },
    // Page-side marks: 'loading' until the client runs, then 'running'. With the engine block,
    // its own flags take over.
    mark(next) { if (next === 'loading' || next === 'running') phase = next; },
    flush,
    records: () => seconds.slice(),
    summary() {
      const meds = totals.meds.slice().sort((a, b) => a - b);
      const med = meds.length ? meds[Math.floor(meds.length / 2)] : 0;
      const secs = Math.max(1, totals.seconds);
      return {
        source: totals.src === 'engine' ? 'game frames' : 'page frames (display cadence, not game frames)',
        seconds: totals.seconds,
        fps: Math.round((totals.frames / secs) * 10) / 10,
        medianFrameMs: med,
        worstFrameMs: totals.worst,
        over33: totals.over33,
        over100: totals.over100,
        lastSelfUs: seconds.at(-1)?.selfUs ?? 0,
        clock: seconds.findLast(r => r.clock !== undefined)?.clock ?? null,
      };
    },
  };
  return recorder;
}

export function summaryText(summary, session = {}) {
  const lines = [
    'SWG frame recorder summary',
    'source: ' + summary.source,
    'seconds: ' + summary.seconds + '   average fps: ' + summary.fps,
    'median frame: ' + summary.medianFrameMs + ' ms   longest: ' + summary.worstFrameMs + ' ms',
    'frames over 33 ms: ' + summary.over33 + '   over 100 ms: ' + summary.over100,
    'recorder cost: ' + summary.lastSelfUs + ' us per frame',
  ];
  if (summary.clock !== null && summary.clock !== undefined)
    lines.push('game clock: ' + (summary.clock === -1 ? 'not reported by this build' : summary.clock + 'x real time'));
  if (session.browser) lines.push('browser: ' + session.browser);
  if (session.renderer) lines.push('renderer: ' + session.renderer);
  if (session.canvas) {
    const size = v => (Array.isArray(v) ? v.join('x') : String(v));
    lines.push('canvas: ' + size(session.canvas) + '   screen: ' + size(session.screen ?? '?') + '   dpr: ' + session.dpr);
  }
  if (session.jspi !== undefined) lines.push('JSPI: ' + (session.jspi ? 'yes' : 'no'));
  return lines.join('\n');
}

// Delivery. Loopback pages post to their own gateway; anything else keeps the lines for a
// download from the summary panel. Returns { sink, kept } where kept() lists unsent lines.
export function localSink({ location = globalThis.location, fetchImpl = globalThis.fetch, id } = {}) {
  const host = location?.hostname;
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  const kept = [];
  if (!loopback || typeof fetchImpl !== 'function') {
    return { mode: 'download', sink: lines => { kept.push(...lines); if (kept.length > 20000) kept.splice(0, kept.length - 20000); }, kept: () => kept.slice() };
  }
  return {
    mode: 'local',
    sink: (lines, final) => {
      const body = JSON.stringify({ id, lines });
      fetchImpl('/native/perf', {
        method: 'POST', body, keepalive: Boolean(final) && body.length < 60000,
        headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store',
      }).catch(() => { kept.push(...lines); });
    },
    kept: () => kept.slice(),
  };
}

// A small button in the corner opens the summary: copy it, or download the records when the
// page could not post them. Built from DOM nodes and textContent only; styled by native.css.
export function mountSummary(doc, recorder, { session = {}, kept = () => [] } = {}) {
  if (typeof doc?.createElement !== 'function' || !doc.body?.append) return () => {};
  const button = doc.createElement('button');
  button.type = 'button';
  button.id = 'perf-open';
  button.textContent = 'Frame stats';
  const dialog = doc.createElement('dialog');
  dialog.id = 'perf';
  const text = doc.createElement('pre');
  const copy = doc.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy';
  const save = doc.createElement('button');
  save.type = 'button';
  save.textContent = 'Download records';
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  dialog.append(text, copy, save, close);
  doc.body.append(button, dialog);
  const render = () => { text.textContent = summaryText(recorder.summary(), session); };
  button.addEventListener('click', () => { render(); dialog.showModal?.(); });
  close.addEventListener('click', () => dialog.close?.());
  copy.addEventListener('click', () => { render(); globalThis.navigator?.clipboard?.writeText?.(text.textContent).catch?.(() => {}); });
  save.addEventListener('click', () => {
    const lines = [{ type: 'session', v: 1, ...session }, ...recorder.records(), ...kept().filter(l => l?.type !== 's')];
    const blob = new Blob([lines.map(l => JSON.stringify(l)).join('\n') + '\n'], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = 'swg-frames.jsonl';
    a.click?.();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });
  return () => { button.remove?.(); dialog.remove?.(); };
}
