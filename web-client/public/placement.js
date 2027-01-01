const $ = id => document.getElementById(id);
const reasons = {
  occupied:'Another structure already uses part of this footprint.',
  noBuild:'Part of this footprint is inside a no-build area.',
  water:'Part of this footprint is in water.',
  slope:'The ground is too uneven for this footprint.',
  noTerrain:'Ground height is not available here yet.',
};
const names = ['North', 'East', 'South', 'West'];

// Overhead lot map in place of the native StructurePlacementCamera. The
// gateway evaluates every lot with the native footprint and terrain rules;
// the server decides again when the request arrives.
export function placementPanel({ signal, action, notice }) {
  const dialog = $('placement'), canvas = $('place-map'), status = $('place-status');
  const confirm = $('place-confirm');
  const g = canvas.getContext('2d');
  let session, rotation = 0, hover, result, lastChecked, asking = false, queued = false, view = 0, callSeq = 0;

  const matchesChecked = (pt, rot = rotation) =>
    Boolean(lastChecked && pt && lastChecked.rotation === rot &&
      Math.abs(pt[0] - lastChecked.x) <= 1e-6 && Math.abs(pt[1] - lastChecked.z) <= 1e-6);

  const scale = () => canvas.width / (2 * session.range);
  const toWorld = (px, py) => [session.origin[0] + (px - canvas.width / 2) / scale(), session.origin[2] - (py - canvas.height / 2) / scale()];
  const toMap = (x, z) => [canvas.width / 2 + (x - session.origin[0]) * scale(), canvas.height / 2 - (z - session.origin[2]) * scale()];

  function lot(x, z, fill, stroke) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const c = session.chunk, [px, py] = toMap(x * c, (z + 1) * c), size = c * scale();
    g.fillStyle = fill;
    g.fillRect(px, py, size, size);
    if (stroke) { g.strokeStyle = stroke; g.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1); }
  }

  function draw() {
    if (!g || !session || !(canvas.width > 0) || !(canvas.height > 0)) return;
    const { chunk, origin, range } = session;
    if (!Number.isFinite(range) || range <= 0 || !Number.isFinite(chunk) || chunk <= 0 ||
        !Array.isArray(origin) || !Number.isFinite(origin[0]) || !Number.isFinite(origin[2])) return;
    g.fillStyle = '#1b2026';
    g.fillRect(0, 0, canvas.width, canvas.height);
    // Lot grid
    g.strokeStyle = 'rgba(255,255,255,0.06)';
    const [x0, z1] = toWorld(0, 0), [x1, z0] = toWorld(canvas.width, canvas.height);
    if ((x1 - x0) / chunk <= 512 && (z1 - z0) / chunk <= 512) {
      for (let x = Math.floor(x0 / chunk) * chunk; x <= x1; x += chunk) { const [px] = toMap(x, 0); g.beginPath(); g.moveTo(px, 0); g.lineTo(px, canvas.height); g.stroke(); }
      for (let z = Math.floor(z0 / chunk) * chunk; z <= z1; z += chunk) { const [, py] = toMap(0, z); g.beginPath(); g.moveTo(0, py); g.lineTo(canvas.width, py); g.stroke(); }
    }
    if (Array.isArray(session.circles)) for (const entry of session.circles) {
      if (!Array.isArray(entry)) continue;
      const [cx, cz, r] = entry;
      if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(r) || r < 0) continue;
      const [px, py] = toMap(cx, cz);
      g.fillStyle = 'rgba(200,60,60,0.12)';
      g.beginPath(); g.arc(px, py, r * scale(), 0, Math.PI * 2); g.fill();
    }
    if (Array.isArray(session.lots)) for (const entry of session.lots) {
      if (!Array.isArray(entry)) continue;
      const [x, z, type] = entry;
      lot(x, z, type === 2 ? 'rgba(230,200,90,0.45)' : 'rgba(230,200,90,0.2)');
    }
    if (result) {
      if (Array.isArray(result.lots)) for (const entry of result.lots) {
        if (!Array.isArray(entry)) continue;
        const [x, z, type, blocked] = entry;
        const ok = result.ok && !blocked;
        lot(x, z, ok ? (type === 2 ? 'rgba(80,200,120,0.55)' : 'rgba(80,200,120,0.25)')
          : blocked ? 'rgba(230,70,60,0.7)' : 'rgba(230,70,60,0.35)', ok ? '#5c8' : '#e64');
      }
      if (Array.isArray(result.at) && Number.isFinite(result.at[0]) && Number.isFinite(result.at[2])) {
        const [px, py] = toMap(result.at[0], result.at[2]);
        g.strokeStyle = '#fff';
        g.beginPath(); g.arc(px, py, 4, 0, Math.PI * 2); g.stroke();
      }
    }
    const [mx, my] = toMap(origin[0], origin[2]);
    g.fillStyle = '#7cf';
    g.beginPath(); g.arc(mx, my, 5, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.7)';
    g.font = '13px system-ui';
    g.fillText('N ↑', canvas.width - 40, 22);
  }

  function describe() {
    if (!result) { status.textContent = 'Move over the map to choose a lot.'; confirm.disabled = true; return; }
    const where = Array.isArray(result.at) && Number.isFinite(result.at[0]) && Number.isFinite(result.at[2])
      ? Math.round(result.at[0]) + ', ' + Math.round(result.at[2]) : '—, —';
    const rise = typeof result.rise === 'number' && Number.isFinite(result.rise) ? ' · rise ' + result.rise.toFixed(1) + ' m' : '';
    status.textContent = (result.ok ? 'Lot available' : Object.hasOwn(reasons,result.reason)?reasons[result.reason]:'This lot is not available.') +
      ' · ' + where + ' · facing ' + (names[rotation] ?? '') + rise;
    confirm.disabled = !result.ok || asking || !matchesChecked(hover);
  }

  async function check() {
    if (signal.aborted || !session || !hover) return;
    if (asking) { queued = true; return; }
    asking = true;
    const ticket = view, id = ++callSeq;
    const x = hover[0], z = hover[1], rot = rotation;
    try {
      const r = await action({ kind:'placementCheck', x, z, rotation: rot });
      if (!signal.aborted && ticket === view && session) {
        result = r;
        lastChecked = r ? { x, z, rotation: rot } : undefined;
      }
    } catch (e) {
      if (!signal.aborted && ticket === view && session) { result = lastChecked = undefined; confirm.disabled = true; status.textContent = e?.message === 'range' ? 'Stay within ' + session.range + ' m of your character.' : 'Could not check this lot.'; }
    } finally {
      if (id === callSeq) asking = false;
      if (!signal.aborted && ticket === view && session) {
        draw();
        if (result) describe();
        if (queued) { queued = false; check(); }
      }
    }
  }

  function rotate() {
    rotation = (rotation + 1) % 4;
    check();
  }

  async function place() {
    if (signal.aborted || !session || !result?.ok || asking || !matchesChecked(hover)) return;
    asking = true;
    const ticket = view, id = ++callSeq;
    const x = lastChecked.x, z = lastChecked.z, rot = lastChecked.rotation;
    confirm.disabled = true;
    let failed = false;
    try {
      const r = await action({ kind:'place', x, z, rotation: rot });
      if (signal.aborted || ticket !== view || !session) return;
      if (r?.placed) {
        notice?.('Placement requested. Construction status will appear in chat.');
        close(false);
        return;
      }
      result = r?.result;
      lastChecked = result ? { x, z, rotation: rot } : undefined;
    } catch { failed = true; if (!signal.aborted && ticket === view && session) status.textContent = 'The placement request was not accepted. Try again.'; }
    finally {
      if (id === callSeq) asking = false;
      if (!signal.aborted && ticket === view && session) {
        draw();
        if (!failed) describe();
        else confirm.disabled = !result?.ok || asking || !matchesChecked(hover);
      }
    }
  }

  function close(cancel = true) {
    cancelAnimationFrame(pending);
    if (cancel && session) action({ kind:'cancelPlacement' }).catch(() => {});
    session = undefined;
    result = lastChecked = hover = undefined;
    asking = false;
    queued = false;
    callSeq++;
    view++;
    if (dialog.open) dialog.close();
  }

  function open(event) {
    if (!event || !Array.isArray(event.origin) || event.origin.length < 3 ||
        !Number.isFinite(event.origin[0]) || !Number.isFinite(event.origin[2]) ||
        !Number.isFinite(event.range) || event.range <= 0 ||
        !Number.isFinite(event.chunk) || event.chunk <= 0) return;
    cancelAnimationFrame(pending);
    asking = false;
    queued = false;
    callSeq++;
    session = event;
    rotation = 0;
    result = lastChecked = hover = undefined;
    view++;
    $('place-title').textContent = 'Choose a lot';
    if (!dialog.open) dialog.showModal();
    draw();
    describe();
  }

  const at = e => {
    const r = canvas.getBoundingClientRect();
    if (!session || !(r.width > 0) || !(r.height > 0)) return;
    const pt = toWorld((e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height);
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return;
    return pt;
  };
  let pending;
  canvas.addEventListener('pointermove', e => {
    const pt = at(e);
    if (!pt) return;
    hover = pt;
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(check);
  }, { signal });
  canvas.addEventListener('click', e => {
    const pt = at(e);
    if (!pt) return;
    hover = pt;
    cancelAnimationFrame(pending);
    if (matchesChecked(pt) && result?.ok) place();
    else check();
  }, { signal });
  signal.addEventListener('abort', () => { cancelAnimationFrame(pending); close(false); }, { once: true });
  canvas.addEventListener('contextmenu', e => { e.preventDefault(); rotate(); }, { signal });
  dialog.addEventListener('keydown', e => {
    e.stopPropagation();
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'r' || e.key === 'R')) { e.preventDefault(); rotate(); }
  }, { signal });
  dialog.addEventListener('cancel', e => { e.preventDefault(); close(); }, { signal });
  $('place-close').addEventListener('click', () => close(), { signal });
  $('place-rotate').addEventListener('click', rotate, { signal });
  confirm.addEventListener('click', place, { signal });
  return { open, close, get active() { return Boolean(session); } };
}
