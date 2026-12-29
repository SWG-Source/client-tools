const directions = new Set(['KeyW','KeyS','KeyA','KeyD']);
const editing = el => el?.closest?.('input,textarea,select,dialog,[contenteditable]');

// Distances are in CSS pixels. Once a drag starts it can never become a click,
// even when the pointer returns to its origin before release.
export function gesture() {
  let pointer;
  function move(e) {
    if (!e || !pointer || pointer.id !== e.pointerId) return;
    // A second mouse button changes buttons on pointermove, without a
    // second pointerdown. A chord permanently consumes this click.
    if (e.pointerType==='mouse' && (e.buttons & 3)===3) pointer.moved=true;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
    if (!pointer.moved && Math.hypot(dx,dy) < pointer.threshold) return;
    pointer.moved = true;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    return { dx, dy, turn:e.buttons!=null ? Boolean(e.buttons & 2) : pointer.button === 2 };
  }
  return {
    begin(e) {
      if (!e || pointer || ![0,2].includes(e.button) || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return false;
      pointer = { id:e.pointerId, button:e.button, x:e.clientX, y:e.clientY,
        threshold:e.pointerType === 'touch' ? 10 : 6 };
      return true;
    },
    move,
    release(e) {
      if (!e || pointer?.id !== e.pointerId) return;
      move(e);
      const { button, moved, x, y } = pointer;
      pointer = undefined;
      if (!moved && button === e.button) {
        return { x:Number.isFinite(e.clientX) ? e.clientX : x, y:Number.isFinite(e.clientY) ? e.clientY : y, menu:button === 2 };
      }
    },
    cancel(e) { if (!e || pointer?.id === e.pointerId) pointer = undefined; },
  };
}

// GroundScene scales relative movement by the viewport. Apply each delta
// once, without a frame-time multiplier or a running turn velocity.
export function mouseAngles(dx,dy,{width,height}) {
  if (!(width>0 && height>0) || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
  return {pan:Math.PI*dx/width,tilt:-Math.PI*0.4*dy/height};
}

export function movementInput(keys, yaw) {
  const down = code => Number(keys.has(code));
  const forward = down('KeyW')-down('KeyS');
  const right = down('KeyD')-down('KeyA');
  const run = !keys.has('ShiftLeft') && !keys.has('ShiftRight');
  // PlayerCreatureController rotates the desired velocity by the chase
  // camera's yaw. Send a unit step along that facing so the model, preview
  // and live transform agree, including when backing up or moving diagonally.
  const moving = Boolean(forward || right);
  if (moving) yaw=(yaw+Math.atan2(right,forward))%(2*Math.PI);
  return {kind:'move',yaw,forward:Number(moving),right:0,run};
}

export function bindControls({ ui, canvas, keys, targeting, ready, switchCamera, turn, zoom, stop }) {
  const drag = gesture();
  const focus = () => canvas.focus({ preventScroll:true });
  const touches = new Map();
  const leases=new Map();
  const world = document.getElementById('world');
  const playing = () => ready() && !targeting.open;
  const locked = () => document.pointerLockElement===canvas;
  let looking=false;
  let altCode=null;
  let altChording=false;

  function rotate(dx,dy,turnPlayer=true) {
    const angles=mouseAngles(dx,dy,canvas.getBoundingClientRect());
    if (angles) turn({...angles,turnPlayer});
  }

  function releaseLook() {
    looking=false;
    delete canvas.dataset.look;
    drag.cancel();
    if (locked()) document.exitPointerLock();
  }
  function startLook() {
    if (looking || !playing()) return;
    drag.cancel();
    focus();
    looking=true;
    canvas.dataset.look='';
    // Only request capture from a user gesture. Embedded browsers can
    // decline it, in which case pointermove over the game still works.
    try {
      canvas.requestPointerLock?.()?.catch(()=>{});
    } catch { /* Continue with uncaptured movement. */ }
  }
  ui(document,'pointerlockchange',()=>{
    if (locked()) {
      if (!looking || !playing()) releaseLook();
    } else if (looking) reset(); // Esc can be consumed by the browser.
  });
  ui(document,'mousemove',e=>{
    if (locked() && looking && playing()) rotate(e.movementX,e.movementY);
  });

  function release(code) {
    clearTimeout(leases.get(code));
    leases.delete(code);
    keys.delete(code);
    const {forward,right}=movementInput(keys,0);
    if (!forward && !right) stop();
  }
  function reset() {
    for (const timer of leases.values()) clearTimeout(timer);
    leases.clear();
    altCode=null;
    altChording=false;
    releaseLook();
    keys.clear();
    touches.clear();
    stop();
  }
  // A missing keyup must not become an unlimited stream of move requests.
  // Physical keyboard repeat renews the lease. Touch uses pointer capture.
  function renew(code) {
    clearTimeout(leases.get(code));
    leases.set(code,setTimeout(()=>{
      leases.delete(code);
      if (![...touches.values()].includes(code)) release(code);
    },2000));
  }
  ui(window,'keydown',e => {
    const isAlt=e.code==='AltLeft' || e.code==='AltRight';
    if (altCode && !isAlt) altChording=true;
    if (e.defaultPrevented || editing(e.target) || e.ctrlKey || e.metaKey || !ready()) return;
    if (e.code === 'Escape') {
      reset();
      if (!e.repeat && targeting.escape()) { e.preventDefault(); focus(); }
      return;
    }
    if (targeting.open || (e.target?.closest?.('button,#comms,#parity-root,.parity-shell[data-open="true"]') && !e.target?.closest?.('#conversation-bubbles'))) return;
    if (isAlt) {
      e.preventDefault();
      if (!e.repeat) {
        altCode=e.code;
        altChording=false;
      }
      return;
    }
    if (e.altKey) return;
    const moving=directions.has(e.code);
    if (moving || e.code==='ShiftLeft' || e.code==='ShiftRight') {
      e.preventDefault();
      if (e.repeat && !keys.has(e.code)) return;
      if (moving && !e.repeat) startLook();
      keys.add(e.code);
      if (moving) renew(e.code);
      return;
    }
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyV': switchCamera(); break;
      case 'Tab':
        if (e.target !== canvas && e.target?.id !== 'player') return;
        targeting.cycle(e.shiftKey ? -1 : 1);
        break;
      case 'KeyN': targeting.names(); break;
      case 'KeyE': targeting.examine(); break;
      case 'KeyR':
      case 'ContextMenu': targeting.menu(); break;
      default: return;
    }
    e.preventDefault();
  });
  ui(window,'keyup',e=>{
    if (e.code==='AltLeft' || e.code==='AltRight') {
      const shouldToggle=altCode===e.code && !altChording && ready() && !targeting.open && !editing(e.target) && !(e.ctrlKey || e.metaKey || e.shiftKey);
      if (altCode===e.code) {
        altCode=null;
        altChording=false;
      }
      if (shouldToggle) {
        if (looking) releaseLook();
        else startLook();
      }
      return;
    }
    if (keys.has(e.code)) release(e.code);
  },true);
  ui(window,'pagehide',reset);
  ui(canvas,'blur',reset);
  ui(document.getElementById('stop-moving'),'click',()=>{ reset(); focus(); });
  ui(window,'blur',reset);
  ui(document,'visibilitychange',reset);
  ui(document,'focusin',e => {
    if (e.target !== canvas) reset();
    if (e.target?.closest?.('#comms,#parity-root,.parity-shell[data-open="true"]')) targeting.dismiss();
  });
  for (const btn of world.querySelectorAll('#walk-pad button')) {
    ui(btn,'pointerdown',e => {
      if (!playing() || e.pointerType==='mouse' || e.button !== 0) return;
      e.preventDefault();
      focus();
      btn.setPointerCapture(e.pointerId);
      touches.set(e.pointerId,btn.dataset.key);
      keys.add(btn.dataset.key);
    });
    for (const end of ['lostpointercapture','pointerup','pointercancel']) ui(btn,end,e=>{
      if (touches.delete(e.pointerId) && ![...touches.values()].includes(btn.dataset.key)) release(btn.dataset.key);
    });
  }
  ui(world,'contextmenu',e => { if (!editing(e.target)) e.preventDefault(); });
  ui(canvas,'pointerdown',e => {
    if (!ready() || !drag.begin(e)) return;
    if (altCode) altChording=true;
    e.preventDefault();
    targeting.dismiss();
    focus();
    if (!locked()) canvas.setPointerCapture(e.pointerId);
  });
  ui(canvas,'pointermove',e => {
    const delta=drag.move(e);
    if (!playing()) return;
    if (looking && e.pointerType==='mouse') {
      // Captured motion arrives via mousemove. Never apply both events.
      if (!locked()) rotate(e.movementX,e.movementY);
    } else if (delta) rotate(delta.dx,delta.dy,delta.turn);
  });
  ui(canvas,'pointerup',e => {
    const tap=drag.release(e);
    if (!tap || !playing()) return;
    if (locked()) {
      const {left,top,width,height}=canvas.getBoundingClientRect();
      tap.x=left+width/2;
      tap.y=top+height/2;
    }
    targeting.selectAt(tap);
    if (targeting.open) reset();
  });
  for (const event of ['pointercancel','lostpointercapture']) ui(canvas,event,e=>drag.cancel(e));
  ui(canvas,'wheel',e => { if (playing() && !e.ctrlKey && !e.metaKey) zoom(e.deltaY); });
  return {reset};
}
