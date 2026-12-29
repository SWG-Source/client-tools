// One local host, one WebGL2 owner. Each registered child starts the ordinary
// game in its own browsing context. No login, profile, keys or scene names
// are copied between clients. A native renderer calls acquire synchronously.
const CLIENT = '/native/?sharedGpu=1';
const ATTRIBUTES = Object.freeze({
  alpha: false, antialias: false, depth: true, stencil: true,
  premultipliedAlpha: false, preserveDrawingBuffer: true
});
const quietly = fn => { try { fn(); } catch { /* a closing view must not strand its siblings */ } };

export function createSessionPool({ createSharedGl, makeCanvas, identify, active, changed, lost }) {
  const attached = new Map();
  let owner;
  function drop(slot) {
    const old = attached.get(slot);
    if (!old) return;
    attached.delete(slot);
    quietly(() => old.session.dispose());
    changed(slot, 'detached');
  }
  function shutdown(contextLost = false) {
    const old = owner;
    if (!old) return;
    owner = null;
    old.canvas.removeEventListener('webglcontextlost', old.loss);
    const affected = Array.from(attached, ([slot, item]) => ({slot, canvas: item.canvas}));
    for (const entry of affected) drop(entry.slot);
    quietly(() => old.glue.dispose?.());
    if (contextLost) lost(affected);
    else quietly(() => old.gl.getExtension('WEBGL_lose_context')?.loseContext());
  }
  function open() {
    if (owner) return owner;
    const canvas = makeCanvas();
    const gl = canvas.getContext('webgl2', ATTRIBUTES);
    if (!gl || gl.isContextLost()) throw Error('WebGL 2 is unavailable.');
    const loss = event => {
      event.preventDefault();
      if (owner?.canvas === canvas) shutdown(true);
    };
    try {
      const glue = createSharedGl(gl);
      if (typeof glue?.attach !== 'function') throw Error('The shared renderer is unavailable.');
      owner = { canvas, gl, glue, loss };
      canvas.addEventListener('webglcontextlost', loss);
      return owner;
    } catch (error) {
      owner = null;
      quietly(() => gl.getExtension('WEBGL_lose_context')?.loseContext());
      throw error;
    }
  }
  function acquire(child, canvas, attributes) {
    const slot = identify(child, canvas);
    if (!slot) throw Error('Only a registered Classic game view can request a renderer.');
    const old = attached.get(slot);
    if (old) {
      if (old.canvas !== canvas) throw Error('This client already owns a different view.');
      return old.view;
    }
    let hub, session;
    try {
      hub = open();
      session = hub.glue.attach(canvas, attributes);
      if (!session?.context || !['dispose','setPlanet','present','stats'].every(k => typeof session[k] === 'function'))
        throw Error('Incomplete renderer session.');
    } catch (error) {
      quietly(() => session?.dispose?.());
      if (!attached.size && owner === hub) shutdown();
      changed(slot, 'failed');
      throw error;
    }
    const entry = { canvas, session };
    const live = () => owner === hub && attached.get(slot) === entry;
    let first = true;
    function invoke(operation, ...args) {
      if (!live()) return false;
      if (hub.gl.isContextLost()) {
        shutdown(true);
        return false;
      }
      try {
        return session[operation](...args);
      } catch (error) {
        if (live()) {
          drop(slot);
          changed(slot, 'failed');
        }
        throw error;
      }
    }
    entry.view = Object.freeze({
      context: session.context,
      get active() { return live() && active(slot); },
      // Supplied by the native game scene transition callback. There is no
      // text box, URL parameter, profile field or message-based planet route.
      setPlanet(id) { return invoke('setPlanet', id); },
      present() {
        const result = invoke('present');
        if (result !== false && live() && first) {
          first = false;
          changed(slot, 'presented');
        }
        return result;
      },
      dispose() { if (live()) drop(slot); },
      stats() { return live() ? session.stats() : null; }
    });
    attached.set(slot, entry);
    changed(slot, 'attached');
    return entry.view;
  }
  return Object.freeze({
    acquire, drop, open, shutdown,
    get count() { return attached.size; },
    stats(slot) {
      if (slot === undefined) return owner?.glue.stats?.() ?? null;
      const entry=attached.get(slot);
      if (!entry) return null;
      const s=entry.view.stats();
      // Do not expose profiles, scene names or GL handles to the readout.
      return {active:entry.view.active, frames:s?.frames, draws:s?.draws};
    }
  });
}

export function sharedPayload(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes<0) return 'Estimate pending';
  let n=bytes, unit=0;
  while (n>=1024 && unit<3) { n/=1024; unit++; }
  return 'Est. '+n.toFixed(n>0 && n<10 && unit ? 1 : 0)+' '+['B','KiB','MiB','GiB'][unit]+' shared';
}

export function sampleActivity(prev, next, now) {
  if (!next) return null;
  const {active,frames,draws}=next;
  const sample={active,frames,draws,time:now,load:'pending',rate:'Checking'};
  if (![frames,draws].every(n => Number.isSafeInteger(n) && n>=0)) {
    sample.rate='No counters';
    return sample;
  }
  if (!prev || prev.active!==active || ![prev.frames,prev.draws].every(Number.isSafeInteger) ||
      prev.frames>frames || prev.draws>draws || now<=prev.time) return sample;
  const ms=now-prev.time;
  sample.busy=draws>prev.draws;
  sample.load=sample.busy ? (active?'drawing':'background') : 'quiet';
  const fps=1000*(frames-prev.frames)/ms;
  sample.rate=(fps>0 && fps<1?'<1':String(Math.round(fps)))+' fps';
  sample.detail=(active?'Foreground':'Background')+' · '+sample.rate+' · '+
    Math.round(1000*(draws-prev.draws)/ms)+' draws/s';
  return sample;
}

function localChild(slot) {
  try {
    const child = slot.frame.contentWindow;
    if (!child || child.parent !== window || child.frameElement !== slot.frame ||
        child.location.origin !== location.origin || child.location.pathname + child.location.search !== CLIENT ||
        child.location.hash || child.document !== slot.frame.contentDocument) return null;
    return child;
  } catch { return null; }
}

export function startHost(createSharedGl) {
  const $ = id => document.getElementById(id);
  const slots = [];
  let current, next = 1, pending, exiting = false;
  const title = document.title;
  const idle = 'Open a client to get started';
  const labels = {
    loading:'Opening', attached:'Renderer ready', presented:'Running', detached:'Session ended',
    failed:'Renderer error', lost:'Graphics device lost', invalid:'Client unavailable'
  };
  const problem = {
    failed:'The renderer could not start or continue drawing this client. Close unused clients before trying again.',
    lost:'The browser lost the shared graphics context. Restart each affected client separately when the device is available.',
    invalid:'The game page left its registered address or could not load. Check your gateway and game folder before restarting.'
  };
  const stopped = slot => Boolean(problem[slot?.state]);
  const state = slot => stopped(slot) ? 'error' : slot.alert ? 'error' : slot.state === 'presented' ? 'running' : 'waiting';
  const status = slot => slot.alert && !stopped(slot) ? 'Check game message' : labels[slot.state];
  const setState = (slot, value) => {
    if (exiting || !slots.includes(slot)) return;
    if (stopped(slot) && value === 'detached') return;
    slot.state = value;
    if (value !== 'presented') slot.sample = null;
    repaint();
    // A native onExit disposes this view. Keep other accounts untouched and
    // put the keyboard on recovery, never into a different character's game.
    if (slot === current && (value === 'detached' || stopped(slot))) {
      const frame=slot.frame;
      queueMicrotask(() => {
        if (exiting || current!==slot || frame!==slot.frame || slot.state!==value ||
            $('confirm').open || $('choices').open) return;
        freePointer();
        focusGame();
      });
    }
  };
  const pool = createSessionPool({
    createSharedGl, makeCanvas: () => document.createElement('canvas'),
    identify(child, canvas) {
      const slot = slots.find(item => item.frame.contentWindow === child);
      if (!slot || exiting || stopped(slot) || localChild(slot) !== child ||
          !(canvas instanceof child.HTMLCanvasElement) || canvas.ownerDocument !== child.document ||
          !['draw','canvas'].includes(canvas.id) || child.document.getElementById(canvas.id) !== canvas)
        return null;
      bind(slot, child);
      return slot;
    },
    active: slot => current === slot && !document.hidden && !$('confirm').open && !$('choices').open,
    changed: setState,
    lost(affected) {
      for (const item of affected) {
        const child = localChild(item.slot);
        setState(item.slot, 'lost');
        if (child) quietly(() => item.canvas.dispatchEvent(new child.Event('webglcontextlost', {cancelable:true})));
      }
    }
  });
  let poll=null;
  function text(node, value) {
    if (node.textContent!==value) node.textContent=value;
  }
  function indicate(slot) {
    const sample=slot.sample;
    const detail=(slot.alert || stopped(slot)) ? status(slot) : sample?.detail || status(slot);
    const load=sample?.load || 'pending';
    if (slot.tab.dataset.load!==load) slot.tab.dataset.load=load;
    if ($('choices').open && slot.listDetail) {
      text(slot.listDetail,detail);
      if (slot.listButton.dataset.load!==load) slot.listButton.dataset.load=load;
      if (slot.listButton.dataset.state!==state(slot)) slot.listButton.dataset.state=state(slot);
    }
  }
  function readMeter(reset=false) {
    if (!current || !pool.count || document.hidden || exiting) return;
    let drawing=0, measured=0, background=false, stats=null;
    const now=performance.now();
    quietly(()=>{stats=pool.stats();});
    for (const slot of slots) {
      let s=null;
      quietly(()=>{s=pool.stats(slot);});
      const sample=slot.sample=sampleActivity(reset?null:slot.sample,s,now);
      if (sample?.busy!==undefined) {
        ++measured;
        if (sample.busy) ++drawing;
        if (sample.load==='background') background=true;
      }
      indicate(slot);
    }
    const shown=current.sample;
    text($('activity'),shown ? (shown.active?'Foreground':'Background')+' · '+shown.rate : status(current));
    text($('drawing'),measured===pool.count ? drawing+'/'+pool.count+' drawing' : 'Sampling '+pool.count);
    text($('shared'),sharedPayload(stats?.pool?.savedBytes ?? stats?.savedBytes));
    if ($('meter').dataset.warning!==String(background)) $('meter').dataset.warning=String(background);
  }
  function scheduleMeter(reset=false) {
    const ready=Boolean(current && pool.count && !exiting && !document.hidden);
    $('meter').hidden=!ready;
    $('shortcuts').hidden=ready;
    if (!ready || reset) {
      if (poll!==null) window.clearInterval(poll);
      poll=null;
    }
    if (ready && poll===null) {
      readMeter(true);
      if (window.setInterval) poll=window.setInterval(readMeter,1000);
    }
  }
  function repaint() {
    const has = Boolean(current), blocked = stopped(current);
    $('start').hidden = has;
    $('close').disabled = !has;
    $('focus').disabled = !has || blocked || current.state === 'detached';
    $('switch').disabled = !has;
    $('count').textContent = String(slots.length);
    $('notice').hidden = !blocked;
    $('retry').hidden = !blocked;
    if (blocked) {
      $('issue').textContent = current.title + ' · ' + labels[current.state];
      $('reason').textContent = problem[current.state];
    }
    for (const slot of slots) {
      slot.tab.dataset.state = state(slot);
      slot.tab.title = slot.title + ' · ' + status(slot);
      slot.tab.setAttribute('aria-label', slot.tab.title);
    }
    const summary = has ? current.title + ' · ' + status(current) + ' · ' + pool.count + ' linked · Temporary profile' : idle;
    if ($('state').textContent !== summary) $('state').textContent = summary;
    $('restart').hidden = !has || blocked || (!current.alert && current.state !== 'detached');
    document.title = has ? current.title + ' · ' + title : title;
    scheduleMeter();
  }
  function focusGame() {
    if (!current || $('confirm').open || $('choices').open) return;
    if (stopped(current)) return $('retry').focus({preventScroll:true});
    if (current.state === 'detached') return $('restart').focus({preventScroll:true});
    const child = localChild(current);
    if (!child) return;
    quietly(() => {
      child.focus();
      const dialog = child.document.querySelector('dialog[open]');
      if (dialog) (dialog.querySelector('input:not(:disabled),button:not(:disabled)') || dialog).focus({preventScroll:true});
      else child.document.getElementById('canvas')?.focus({preventScroll:true});
    });
  }
  function freePointer() {
    const prior = current && localChild(current);
    if (prior) quietly(() => {
      if (prior.document.pointerLockElement) prior.document.exitPointerLock();
      if (prior.document.fullscreenElement) prior.document.exitFullscreen()?.catch(() => {});
    });
  }
  function select(slot, keepTab = false) {
    if (!slot || !slots.includes(slot)) return;
    const changed=current!==slot;
    if (current !== slot) freePointer();
    current = slot;
    for (const item of slots) {
      const selected = item === slot;
      item.tab.setAttribute('aria-selected', String(selected));
      item.tab.tabIndex = selected ? 0 : -1;
      item.frame.inert = !selected;
      item.frame.tabIndex = selected ? 0 : -1;
      item.frame.setAttribute('aria-hidden', String(!selected));
    }
    slot.tab.scrollIntoView({block:'nearest', inline:'nearest'});
    repaint();
    if (changed) scheduleMeter(true);
    if (keepTab || stopped(slot)) slot.tab.focus({preventScroll:true});
    else focusGame();
  }
  const relative = direction => slots[(slots.indexOf(current) + direction + slots.length) % slots.length];
  function forgetList() {
    $('client-list').replaceChildren();
    for (const slot of slots) slot.listButton=slot.listDetail=null;
  }
  function showList() {
    if (!slots.length || $('confirm').open || $('choices').open) return;
    freePointer();
    const list = $('client-list');
    list.replaceChildren();
    for (const slot of slots) {
      const button = document.createElement('button'), detail = document.createElement('small');
      slot.listButton=button;
      slot.listDetail=detail;
      button.textContent = slot.title;
      detail.textContent = status(slot);
      button.append(detail);
      button.dataset.state = state(slot);
      button.setAttribute('aria-current', String(slot === current));
      button.onclick = () => { $('choices').close(); forgetList(); select(slot); };
      list.append(button);
    }
    $('choices').showModal();
    for (const slot of slots) indicate(slot);
    list.querySelector('[aria-current=true]')?.focus();
  }
  function shortcut(event) {
    if (event.repeat || event.isComposing || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
        !slots.length || $('choices').open || $('confirm').open) return;
    let target;
    if (event.code === 'ArrowRight') target = relative(1);
    else if (event.code === 'ArrowLeft') target = relative(-1);
    else if (event.code === 'KeyF' || event.code === 'KeyQ') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === 'KeyF') focusGame();
      else confirm(false);
      return;
    }
    else if (/^Digit[1-9]$/.test(event.code)) target = slots[Number(event.code.slice(-1)) - 1];
    else if (event.code !== 'KeyS') return;
    if (!target && event.code !== 'KeyS') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (target) select(target);
    else showList();
  }
  function unbind(slot) {
    slot.unlisten?.();
    slot.unlisten = null;
    slot.document = null;
    slot.alert = false;
    pool.drop(slot);
  }
  function bind(slot, child) {
    const doc = child.document;
    if (slot.document === doc) return;
    unbind(slot);
    slot.document = doc;
    const watch = doc.getElementById('status');
    const observe = () => {
      if (slot.document !== doc) return;
      // Only the alert role is inspected. Never copy a child's status text.
      slot.alert = watch?.getAttribute('role') === 'alert' && !watch.hidden;
      repaint();
    };
    const observer = new MutationObserver(observe);
    if (watch) observer.observe(watch, {attributes:true, attributeFilter:['role','hidden']});
    const leaving = () => { if (slot.document === doc) unbind(slot); };
    child.addEventListener('pagehide', leaving);
    child.addEventListener('keydown', shortcut, true);
    slot.unlisten = () => {
      observer.disconnect();
      quietly(() => child.removeEventListener('keydown', shortcut, true));
      quietly(() => child.removeEventListener('pagehide', leaving));
    };
    observe();
  }
  function makeFrame(slot) {
    const frame = document.createElement('iframe');
    frame.title = slot.title;
    frame.id = 'game-' + slot.id;
    frame.setAttribute('role', 'tabpanel');
    frame.setAttribute('aria-labelledby', slot.tab.id);
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'no-referrer';
    frame.onload = () => {
      if (slot.frame !== frame || !slots.includes(slot)) return;
      const child = localChild(slot);
      if (!child || !child.document.getElementById('canvas')) {
        unbind(slot);
        setState(slot, 'invalid');
        return;
      }
      bind(slot, child);
      if (current === slot) focusGame();
    };
    frame.onerror = () => {
      if (slot.frame === frame) { unbind(slot); setState(slot, 'invalid'); }
    };
    slot.frame = frame;
    slot.state = 'loading';
    frame.src = CLIENT;
    $('stage').append(frame);
    select(slot);
  }
  function add() {
    if (exiting || $('choices').open || $('confirm').open) return;
    const id = next++, tab = document.createElement('button');
    const slot = { title: 'Client ' + id, id, tab, frame:null, state:'loading' };
    tab.id = 'tab-' + id;
    tab.textContent = slot.title;
    tab.setAttribute('role','tab');
    tab.setAttribute('aria-controls','game-' + id);
    tab.onclick = () => select(slot);
    $('tabs').append(tab);
    slots.push(slot);
    makeFrame(slot);
  }
  function confirm(retry) {
    if (!current || $('confirm').open || $('choices').open) return;
    freePointer();
    pending = { slot:current, retry };
    $('confirm-title').textContent = (retry ? 'Restart ' : 'Close ') + current.title + '?';
    $('accept').textContent = retry ? 'Restart client' : 'Close client';
    $('confirm').showModal();
  }
  function discard(slot) {
    unbind(slot);
    slot.frame.onload = slot.frame.onerror = null;
    slot.frame.remove();
  }
  function accepted() {
    const action = pending;
    pending = null;
    $('confirm').close();
    const index = slots.indexOf(action?.slot);
    if (index === -1) return;
    const {slot, retry} = action;
    discard(slot);
    if (retry) return makeFrame(slot);
    slots.splice(index, 1);
    slot.tab.remove();
    current = null;
    if (slots.length) {
      const next = slots.slice(index).concat(slots.slice(0,index).reverse());
      select(next.find(s => !stopped(s) && s.state!=='detached') || next[0]);
    }
    else {
      pool.shutdown();
      repaint();
      $('first').focus();
    }
  }
  $('tabs').onkeydown = event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const target = ({ArrowLeft:relative(-1), ArrowRight:relative(1), Home:slots[0], End:slots.at(-1)})[event.key];
    if (target) { event.preventDefault(); select(target, true); }
  };
  $('add').onclick = $('first').onclick = add;
  $('focus').onclick = focusGame;
  $('close').onclick = () => confirm(false);
  $('retry').onclick = $('restart').onclick = () => confirm(true);
  $('accept').onclick = accepted;
  function cancelDialog(dialog) {
    if (dialog === $('confirm')) pending = null;
    dialog.close();
    if (dialog === $('choices')) forgetList();
    focusGame();
  }
  for (const key of ['choices','confirm']) {
    const dialog=$(key);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      cancelDialog(dialog);
    });
  }
  $('cancel').onclick = () => cancelDialog($('confirm'));
  $('switch').onclick = showList;
  $('cancel-list').onclick = () => cancelDialog($('choices'));
  document.addEventListener('keydown', shortcut, true);
  document.addEventListener('visibilitychange',()=>scheduleMeter(true));
  window.addEventListener('beforeunload', event => {
    if (slots.length) { event.preventDefault(); event.returnValue = true; }
  });
  window.addEventListener('pagehide', () => {
    exiting = true;
    scheduleMeter();
    forgetList();
    for (const slot of slots) { discard(slot); slot.tab.remove(); }
    slots.length = 0;
    current = pending = null;
    pool.shutdown();
    for (const key of ['confirm','choices']) if ($(key).open) $(key).close();
  });
  window.addEventListener('pageshow', () => { exiting = false; repaint(); });
  Object.defineProperty(window, 'SWGClassicHost', {
    value: Object.freeze({acquire:pool.acquire}), enumerable:false, writable:false, configurable:false
  });
  $('first').disabled = $('add').disabled = false;
  repaint();
}

async function bootstrap() {
  try {
    if (window.top !== window || location.protocol !== 'http:' || location.hostname !== '127.0.0.1' ||
        location.pathname !== '/native/multi.html' || location.search || location.hash || !window.crossOriginIsolated)
      throw Error('Open the local multi-client page directly in a supported browser.');
    const {createSharedGl} = await import(import.meta.url.endsWith('/native-multi-host.mjs')
      ? new URL('native-shared-gl.mjs', import.meta.url).href : './shared-gl.mjs');
    if (typeof createSharedGl !== 'function') throw Error('Missing renderer.');
    startHost(createSharedGl);
  } catch {
    document.getElementById('issue').textContent = 'Shared graphics unavailable';
    document.getElementById('reason').textContent = 'Open the local gateway’s multi-client page directly. Check that the host and shared renderer are installed together.';
    document.getElementById('notice').hidden = false;
    document.getElementById('state').textContent = 'No clients opened';
    document.getElementById('start').hidden = true;
  }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') void bootstrap();
