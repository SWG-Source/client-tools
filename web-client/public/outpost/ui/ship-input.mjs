const directions = new Map([
  ['forward', [0, 1]], ['back', [0, -1]], ['left', [-1, 0]], ['right', [1, 0]]
]);
const keys = new Map([['w', 'forward'], ['s', 'back'], ['a', 'left'], ['d', 'right']]);
const turns = new Map([
  ['ArrowLeft', [-32, 0]], ['ArrowRight', [32, 0]], ['ArrowUp', [0, -32]], ['ArrowDown', [0, 32]]
]);
const stops = ['pointerup', 'pointercancel', 'lostpointercapture'];

export function bindShipInput(canvas, controls, api, signal) {
  if (signal.aborted) return;
  const listen = (target, type, fn) => target.addEventListener(type, fn, { signal, passive: false });
  const points = new Map();
  const held = new Map();
  const captures = new Map();
  let frame = 0, last = 0;
  const engage = () => canvas.classList.add('is-engaged');
  const engaged = () => canvas.classList.contains('is-engaged') || controls.classList.contains('is-expanded');

  // One short step makes a tap useful even when it ends before the next frame.
  function step([right, forward]) {
    api.move(right * .18, forward * .18);
  }
  function advance(now) {
    frame = 0;
    if (!api.inside() || !held.size) {
      held.clear();
      return;
    }
    let x = 0, z = 0;
    for (const [right, forward] of held.values()) {
      x += right;
      z += forward;
    }
    const seconds = Math.max(0, Math.min(.05, (now - last) / 1000));
    last = now;
    if (x || z) {
      const distance = 2.1 * seconds / Math.hypot(x, z);
      api.move(x * distance, z * distance);
    }
    if (held.size) frame = requestAnimationFrame(advance);
  }
  function begin(id, direction) {
    if (held.has(id) || !api.inside()) return;
    held.set(id, direction);
    step(direction);
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(advance);
    }
  }
  function end(id) {
    held.delete(id);
    if (!held.size && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  function release() {
    cancelAnimationFrame(frame);
    frame = 0;
    points.clear();
    held.clear();
    for (const [id, target] of captures) {
      if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
    }
    captures.clear();
  }
  function capture(element, id) {
    element.setPointerCapture(id);
    captures.set(id, element);
  }
  function disengage() {
    canvas.classList.remove('is-engaged');
    release();
  }
  listen(window, 'blur', disengage);
  listen(document, 'visibilitychange', () => { if (document.hidden) disengage(); });
  signal.addEventListener('abort', disengage, { once: true });
  listen(canvas, 'click', () => {
    if (canvas.hidden) return;
    canvas.focus({ preventScroll: true });
    engage();
  });
  listen(document, 'pointerdown', event => {
    if (!controls.contains(event.target)) disengage();
  });

  const distance = ([a, b]) => Math.hypot(a.x - b.x, a.y - b.y);
  listen(canvas, 'pointerdown', event => {
    if (event.button !== 0 || points.size >= 2) return;
    if (!engaged() && event.pointerType === 'touch') return;
    canvas.focus({ preventScroll: true });
    engage();
    capture(canvas, event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  listen(canvas, 'pointermove', event => {
    const point = points.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x, dy = event.clientY - point.y;
    const before = points.size === 2 && distance(points.values());
    point.x = event.clientX;
    point.y = event.clientY;
    if (points.size === 2) {
      const after = distance(points.values());
      if (before >= 8 && after >= 8) api.zoom(after / before);
      if (!api.inside()) api.pan(dx / 2, dy / 2);
    } else if (event.shiftKey && !api.inside()) api.pan(dx, dy);
    else api.look(dx, dy);
  });
  listen(canvas, 'wheel', event => {
    if (!engaged() || event.ctrlKey || event.metaKey || !event.deltaY) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    api.zoom(Math.exp(-Math.max(-.5, Math.min(.5, event.deltaY * unit * .0015))));
  });
  listen(canvas, 'keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const key = event.key.toLowerCase();
    if (!controls.classList.contains('is-picking')) {
      if (key === 'escape' && !controls.classList.contains('is-expanded')) {
        disengage();
        canvas.blur();
        return;
      }
      if (key === 'enter' || key === ' ') {
        event.preventDefault();
        engage();
        return;
      }
    }
    if (api.inside() && keys.has(key)) {
      if (!event.repeat) begin(event.code || key, directions.get(keys.get(key)));
    } else if (turns.has(event.key)) {
      if (event.shiftKey && !api.inside()) api.pan(...turns.get(event.key));
      else api.look(...turns.get(event.key));
    } else if (key === '+' || key === '=') api.zoom(1.2);
    else if (key === '-' || key === '_') api.zoom(1 / 1.2);
    else if (key === 'home' || key === '0') api.reset();
    else return;
    event.preventDefault();
  });
  listen(canvas, 'keyup', event => end(event.code || event.key.toLowerCase()));
  listen(canvas, 'blur', () => {
    canvas.classList.remove('is-engaged');
    for (const id of held.keys()) if (typeof id === 'string') end(id);
  });

  for (const button of controls.querySelectorAll('[data-move]')) {
    const direction = directions.get(button.dataset.move);
    if (!direction) continue;
    listen(button, 'pointerdown', event => {
      if (event.button !== 0 || !api.inside()) return;
      capture(button, event.pointerId);
      begin(event.pointerId, direction);
    });
    listen(button, 'click', event => {
      // Keyboard and assistive activation have no preceding pointer step.
      if (event.detail === 0 && api.inside()) step(direction);
    });
  }
  for (const type of stops) listen(controls, type, event => {
    if (!captures.delete(event.pointerId)) return;
    points.delete(event.pointerId);
    end(event.pointerId);
  });
}
