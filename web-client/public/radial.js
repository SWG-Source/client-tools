const $ = id => document.getElementById(id);
const local = (label, action) => ({ label, action, parent:0 });
const glyphs = { converse:'bubble', use:'console-icon', examine:'inspect', look:'aim', track:'track', clear:'clear-aim', page:'more', branch:'more' };

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  const symbol = typeof name === 'string' && /^[a-z0-9-]+$/i.test(name) ? name : 'more';
  use.setAttribute('href','#'+symbol);
  svg.setAttribute('aria-hidden','true');
  svg.append(use);
  return svg;
}

export function previewRequest(item, kind) {
  if (kind === 'examine') return { status:'preview', rows:item.rows };
  const extra = item.category === 'Terminal' ? 'Use' : 'Converse';
  return { status:'preview', entries:[
    { ...local('Examine','examine'), item:1 },
    { ...local(extra,extra==='Use'?'use':'converse'), item:2,
      ...(item.range>6 ? {action:undefined,reason:'Move within 6 m'} : {}) },
  ] };
}

// Only render one level at a time. Leave a slot for paging longer menus.
export function branches(entries, parent, page) {
  const list = Array.isArray(entries) ? entries.filter(entry => entry && typeof entry === 'object') : [];
  const children = list.filter(entry => entry.parent === parent);
  const paged = children.length > 6;
  const p = Number.isInteger(page) && page >= 0 ? page : 0;
  const visible = paged ? children.slice(p*5, p*5+5) : children;
  const options = visible.map(entry => list.some(child => child.parent === entry.item) ?
    { ...entry, action:'branch' } : entry);
  if (paged) options.push({ ...local('More','page'), page:(p+1)*5 < children.length ? p+1 : 0 });
  return options;
}

export function radial({ ui, dispatch }) {
  const panel = $('radial'), choices = $('radial-items'), hub = $('radial-hub'), note = $('radial-note');
  let anchor, entries, stack, status, ticket, buttons = [];
  function place() {
    if (panel.hidden || !anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return;
    const ow = Number.isFinite(panel.offsetWidth) ? panel.offsetWidth : 0;
    const oh = Number.isFinite(panel.offsetHeight) ? panel.offsetHeight : 0;
    const w = ow/2 + 6, h = oh/2 + 6;
    panel.style.left = Math.max(w,Math.min(innerWidth-w,anchor.x))+'px';
    panel.style.top = Math.max(h,Math.min(innerHeight-h,anchor.y))+'px';
  }
  function back() {
    if (stack.length <= 1) return false;
    stack.pop();
    draw();
    return true;
  }
  function draw() {
    const { parent, page, label } = stack.at(-1);
    const actions = branches(entries,parent,page);
    choices.replaceChildren();
    hub.setAttribute('aria-label', parent ? 'Back to previous menu' : 'Close menu');
    hub.replaceChildren(icon(parent ? 'go-back' : 'close-x'));
    $('radial-name').textContent = label;
    note.textContent = status;
    buttons = actions.map((option,i) => {
      const { action, reason, label } = option;
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role','menuitem');
      button.setAttribute('aria-label',label);
      button.setAttribute('aria-disabled',String(Boolean(reason)));
      button.title = reason ? label + ' · ' + reason : label;
      const span = document.createElement('span');
      span.textContent = label;
      button.append(icon(reason ? 'locked' : Object.hasOwn(glyphs, action) ? glyphs[action] : 'more'), span);
      button.dataset.action = action || '';
      button.tabIndex = -1;
      const angle = 2*Math.PI*i / actions.length;
      button.style.left = (50+Math.sin(angle)*50)+'%';
      button.style.top = (50-Math.cos(angle)*50)+'%';
      button.onfocus = button.onpointerenter = () => {
        note.textContent = reason || (action === 'branch' ? 'Open submenu' : status);
      };
      button.onpointerleave = () => { note.textContent = status; };
      button.onclick = () => {
        if (reason) { note.textContent = reason; return; }
        if (action === 'branch') {
          stack.push({ parent:option.item, page:0, label });
          draw();
        } else if (action === 'page') {
          stack.at(-1).page = option.page;
          draw();
        } else dispatch(action,ticket,option.item);
      };
      choices.append(button);
      return button;
    });
    place();
    (buttons.find(b=>b.getAttribute('aria-disabled') === 'false') || hub).focus({preventScroll:true});
  }
  ui(hub,'click',()=>{ if (!back()) dispatch('close'); });
  ui(panel,'keydown',e=>{
    if (panel.hidden || !stack) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      if (!back()) dispatch('close');
      return;
    }
    if (e.code === 'Backspace') { e.preventDefault(); back(); return; }
    const all = [...buttons,hub], index = all.indexOf(document.activeElement);
    let next;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': next=index+1; break;
      case 'ArrowUp': case 'ArrowLeft': next=index-1; break;
      case 'Tab': next=index+(e.shiftKey ? -1 : 1); break;
      case 'Home': next=0; break;
      case 'End': next=buttons.length-1; break;
      default: return;
    }
    e.preventDefault();
    all[(next + all.length) % all.length].focus({ preventScroll:true });
  });
  ui(window,'resize',place);
  return {
    get open() { return !panel.hidden; },
    hide() { panel.hidden = true; choices.replaceChildren(); buttons=[]; },
    show(item, point) {
      anchor = point;
      stack = [{ parent:0, page:0, label:item?.name ?? '' }];
      entries = [];
      status = 'Requesting actions…';
      panel.hidden = false;
      draw();
    },
    update(result,tracking) {
      if (!result || typeof result !== 'object') return;
      status = result.status === 'live' ? 'Live menu' :
        result.status === 'preview' ? 'Offline preview' : 'Local actions only';
      ticket = result.menu;
      const incoming = Array.isArray(result.entries) ? result.entries.filter(e=>e && typeof e==='object') : [];
      entries = [...incoming, local('Center view','look'),
        local(tracking ? 'Stop tracking' : 'Track','track'), local('Clear target','clear')];
      draw();
    },
  };
}
