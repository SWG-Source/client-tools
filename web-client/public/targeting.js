import { speakerActor } from './conversation.js';
import { radial, previewRequest } from './radial.js';
import { inspector } from './examine.js';

const $ = id => document.getElementById(id);

// A hit may be on a skinned shirt, hair mesh or nested accessory. Walk up to
// the registered root of the nearest surface. Opaque scenery consumes a hit.
export function pick(ray, actors, loaded) {
  const hits = ray.intersectObjects([...loaded.values(), ...actors.values()], true);
  for (const hit of hits) {
    let owner, hidden = false;
    for (let node = hit.object; node; node = node.parent) {
      if (!node.visible) { hidden = true; break; }
      if (node.entity) owner = node;
    }
    if (hidden) continue;
    if (owner?.entity.life && actors.get(owner.entity.id) === owner) return owner;
    return;
  }
}

export function cycleTarget(list, selected, direction) {
  if (!list.length) return;
  const index = list.indexOf(selected);
  if (index < 0) return direction > 0 ? list[0] : list.at(-1);
  return list[(index + direction + list.length) % list.length];
}

// Relative to the top edge of the actor. Keep the selected name closest
// to its owner and stack other overlapping names a few lines above it.
export function placePlate(placed, x, bottom, width, height) {
  if (!Number.isFinite(x) || !Number.isFinite(bottom) || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return;
  const left=x-width/2, right=x+width/2;
  for (let line=0;line<=3;line++) {
    const top=bottom-height;
    if (top<2) return;
    const conflict=placed.find(p=>left<p.right+4 && right>p.left-4 && top<p.bottom+3 && bottom>p.top-3);
    if (!conflict) {
      placed.push({left,right,top,bottom});
      return top;
    }
    if (conflict.bubble) return; // Don't push a label far away from its owner.
    bottom=conflict.top-4;
  }
}

// A reply is usable only while its particular panel and entity are current.
// IDs alone are insufficient when a scene changes or an object respawns.
export function requests(preview, send) {
  let serial = 0;
  return {
    cancel() { serial++; },
    async run(kind, item, options, receive) {
      const token = ++serial;
      let result;
      try {
        result = preview ? previewRequest(item,kind) :
          await send({ kind, id:item.id, life:item.life, ...options });
      } catch (error) {
        result = { status:error?.message === 'target' ? 'expired' :
          error?.message === 'busy' ? 'busy' : 'unavailable' };
      }
      if (token === serial) receive(result);
    },
  };
}

export function targeting({ THREE, ui, signal, canvas, camera, actors, loaded, here, ring, preview, send, interact, bubbles, look, redraw }) {
  const ray = new THREE.Raycaster(), point = new THREE.Vector3(), aim = new THREE.Vector2();
  const panel = $('target-panel'), labels = $('nameplates'), plates = new Map();
  const telemetry = $('world').querySelector('.telemetry');
  const request = requests(preview,send);
  const focus = () => canvas.focus({preventScroll:true});
  const menu = radial({ui, dispatch});
  const examine = inspector({ui, close:()=>{ dismiss(); focus(); }, retry:()=>inspect(undefined,true)});
  let selected, tracking=false, names=false, nextCheck=0, previous='', disabled=false;
  ring.visible=false;

  function dismiss() {
    request.cancel();
    menu.hide();
    examine.hide();
  }

  function choose(obj) {
    dismiss();
    if (selected !== obj) {
      tracking=false;
      disabled=false;
    }
    selected=obj;
    previous='';
    panel.hidden=!obj;
    ring.visible=Boolean(obj);
    nextCheck=0;
    if (obj) describe();
    redraw();
  }

  function describe() {
    const item = selected.entity;
    const meters = here.distanceTo(selected.position);
    const distance = Number.isFinite(meters) ? meters.toFixed(1)+' m' : '—';
    const details = [item.category, item.level && 'Level '+item.level, tracking && 'Tracking'].filter(Boolean).join('  ·  ');
    const key = [item.name,details,distance,disabled].join('|');
    if (previous === key) return;
    previous=key;
    $('target-name').textContent=item.name ?? '';
    $('target-name').title=item.name ?? '';
    $('target-type').textContent=details;
    $('target-distance').textContent=distance;
    $('inspect-distance').textContent=distance;
    $('target-examine').disabled=disabled;
    $('target-examine').title=disabled ? 'Examine is unavailable on this menu' : 'Examine (E)';
  }

  function inspect(ticket,refresh=false) {
    if (!selected || disabled) return;
    dismiss();
    const item=selected.entity;
    examine.show(item);
    request.run('examine',item,{menu:ticket,refresh},result=>examine.update(result));
  }

  function openMenu(anchor) {
    if (!selected) return;
    dismiss();
    const item=preview ? {...selected.entity,range:here.distanceTo(selected.position)} : selected.entity;
    menu.show(item,anchor || { x:innerWidth/2, y:innerHeight/2 });
    request.run('menu',item,{},result=>{
      if (result?.status === 'expired') { choose(); focus(); return; }
      const entries=Array.isArray(result?.entries) ? result.entries : [{ item:1, parent:0, action:'examine', label:'Examine' }];
      disabled=!entries.some(e=>e?.action === 'examine');
      describe();
      menu.update({...(result && typeof result === 'object' ? result : {}),entries},tracking);
    });
  }

  function dispatch(action,ticket,item) {
    if (!selected) return;
    if (action === 'examine') { inspect(ticket); return; }
    dismiss();
    if (action === 'converse' || action === 'use') {
      tracking=false;
      focus();
      const {id,life,name}=selected.entity;
      interact({kind:action,id,life,menu:ticket,item},name);
      return;
    }
    if (action === 'clear') choose();
    if (action === 'track') tracking=!tracking;
    if (action === 'look' || tracking) look(selected);
    focus();
    redraw();
  }

  function height(obj) {
    if (obj.boundsFor !== obj.body) {
      const box = new THREE.Box3().setFromObject(obj);
      const span = box.max.y - obj.position.y;
      obj.labelHeight = Number.isFinite(span) ? THREE.MathUtils.clamp(span,0.4,6) : 1.75;
      obj.boundsFor = obj.body;
    }
    return obj.labelHeight;
  }

  function project(obj, fraction) {
    point.copy(obj.position);
    point.y+=height(obj)*fraction;
    return point.project(camera);
  }

  function visible(obj) {
    if (!obj?.entity?.life || !obj.visible || !obj.body) return false;
    const center=project(obj,0.55);
    if (!(Math.abs(center.x)<=1 && Math.abs(center.y)<=1 && Math.abs(center.z)<=1)) return false;
    aim.set(center.x,center.y);
    ray.setFromCamera(aim,camera);
    const root=pick(ray,actors,loaded);
    if (root === obj) return true;
    // Some models have a hollow center. A second ray tests the upper body.
    const upper=project(obj,0.78);
    aim.set(upper.x,upper.y);
    ray.setFromCamera(aim,camera);
    return pick(ray,actors,loaded) === obj;
  }

  // Project from the interpolated actor after the camera has been updated.
  // Occlusion rays can run less often. Never attach speech to a reused ID.
  let lastSpeaker, canSee;
  function updateSpeech(check,placed) {
    const obj=speakerActor(actors,bubbles.speaker);
    // The live gateway checks the authoritative distance. Preview has
    // no gateway session, so use the same six metres in local coordinates.
    if (preview && bubbles.speaker && (!obj || here.distanceToSquared(obj.position)>36)) {
      bubbles.leaveRange();
      return;
    }
    if (obj!==lastSpeaker || check) canSee=visible(obj);
    lastSpeaker=obj;
    panel.classList.toggle('speaking',Boolean(obj && obj===selected));
    if (!obj || !canSee || menu.open || examine.open) {
      bubbles.position();
      return;
    }
    const width=canvas.clientWidth, height=canvas.clientHeight;
    if (!(width>0 && height>0)) { bubbles.position(); return; }
    const head=project(obj,1.05);
    if (!(Math.abs(head.z)<=1 && Math.abs(head.x)<=1 && Math.abs(head.y)<=1)) {
      bubbles.position();
      return;
    }
    const x=(1+head.x)*width/2, top=(1-head.y)*height/2;
    const chinY=project(obj,0.79).y;
    const chin=(1-chinY)*height/2;
    if (!(chin>=0 && top<=height) || !Number.isFinite(x) || !Number.isFinite(top) || !Number.isFinite(chin)) { bubbles.position(); return; }
    const radius=THREE.MathUtils.clamp((chin-top)*0.53,18,122);
    placed.push(...bubbles.position({width,height,x,y:(top+chin)/2,radius}));
    return obj;
  }

  function compareDistance(a,b) {
    const da=a.position.distanceToSquared(here), db=b.position.distanceToSquared(here);
    const fa=Number.isFinite(da)?da:Infinity, fb=Number.isFinite(db)?db:Infinity;
    return fa===fb?0:fa-fb;
  }

  function updateLabels(now) {
    const check=now>=nextCheck;
    const placed=[];
    const speaking=bubbles.speaker || lastSpeaker ? updateSpeech(check,placed) : undefined;
    if (check) {
      nextCheck=now+180;
      for (const [obj,plate] of plates) {
        if (obj !== selected && !names || actors.get(obj?.entity?.id) !== obj) {
          plate.remove();
          plates.delete(obj);
        }
      }
      const nearby=names ? [...actors.values()].filter(o=>o?.entity?.life && o.position.distanceToSquared(here)<625)
        .sort(compareDistance).slice(0,10) : [];
      if (selected && !nearby.includes(selected)) nearby.push(selected);
      for (const obj of nearby) {
        let plate=plates.get(obj);
        if (!plate) {
          plate=document.createElement('span');
          labels.append(plate);
          plates.set(obj,plate);
        }
        const label = obj.entity.name ?? '';
        if (plate.textContent !== label) {
          plate.textContent=label;
          plate.labelWidth=undefined;
        }
        plate.classList.toggle('selected',obj === selected);
        plate.style.zIndex=obj === selected?'1':'0';
        plate.occluded=!visible(obj);
      }
    }
    if (!plates.size) return;
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!(w>0 && h>0)) {
      for (const plate of plates.values()) plate.hidden=true;
      return;
    }
    const boundary=telemetry.getBoundingClientRect();
    placed.push({left:boundary.left, right:boundary.right, top:0, bottom:boundary.bottom});
    const order=[...plates.keys()].sort((a,b)=>{
      if (a===selected) return -1;
      if (b===selected) return 1;
      return compareDistance(a,b);
    });
    for (const obj of order) {
      const plate=plates.get(obj);
      if (obj===speaking || plate.occluded) { plate.hidden=true; continue; }
      const p=project(obj,1.04);
      if (!(Math.abs(p.x)<=1 && Math.abs(p.y)<=1 && Math.abs(p.z)<=1)) { plate.hidden=true; continue; }
      if (plate.labelWidth == null) {
        plate.hidden=false;
        plate.labelWidth=Number.isFinite(plate.offsetWidth)?plate.offsetWidth:0;
        plate.labelHeight=Number.isFinite(plate.offsetHeight)?plate.offsetHeight:0;
      }
      const x=Math.max(plate.labelWidth/2,Math.min(w-plate.labelWidth/2,(p.x+1)*w/2));
      const top=placePlate(placed,x,(1-p.y)*h/2-6,plate.labelWidth,plate.labelHeight);
      plate.hidden=top==null;
      if (!plate.hidden) plate.style.transform='translate('+Math.round(x-plate.labelWidth/2)+'px,'+Math.round(top)+'px)';
    }
  }

  function toggleNames() {
    names=!names;
    $('target-names').setAttribute('aria-pressed',String(names));
    nextCheck=0;
    redraw();
  }

  function cycle(direction) {
    const options=[...actors.values()].filter(visible)
      .sort(compareDistance);
    choose(cycleTarget(options,selected,direction));
    focus();
  }

  ui($('target-menu'),'click',()=>openMenu());
  ui($('target-examine'),'click',()=>inspect());
  ui($('target-clear'),'click',()=>dispatch('clear'));
  ui($('target-names'),'click',()=>{ toggleNames(); focus(); });
  ui($('target-next'),'click',()=>cycle(1));
  ui(window,'blur',()=>{ if (menu.open) dismiss(); });
  function reset() {
    choose();
    lastSpeaker=undefined;
    canSee=false;
    names=false;
    $('target-names').setAttribute('aria-pressed','false');
    plates.clear();
    labels.replaceChildren();
  }
  signal.addEventListener('abort',reset,{once:true});
  return {
    get open() { return menu.open || examine.open; },
    get selected() { return selected; },
    get active() { return names || Boolean(selected || bubbles.speaker || lastSpeaker); },
    dismiss, reset, cycle, names:toggleNames, examine:inspect, menu:openMenu,
    interrupt() { tracking=false; },
    reconcile() {
      if (selected && (actors.get(selected.entity?.id) !== selected || !selected.entity?.life)) choose();
    },
    selectAt(tap) {
      const rect=canvas.getBoundingClientRect();
      if (!(rect.width>0 && rect.height>0) || !Number.isFinite(tap?.x) || !Number.isFinite(tap?.y)) return;
      aim.set((tap.x-rect.left)*2/rect.width-1,1-(tap.y-rect.top)*2/rect.height);
      ray.setFromCamera(aim,camera);
      const obj=Math.abs(aim.x)<=1 && Math.abs(aim.y)<=1 && pick(ray,actors,loaded);
      choose(obj || undefined);
      if (obj && tap.menu) openMenu(tap);
    },
    escape() {
      if (this.open) dismiss();
      else if (selected) choose();
      else return false;
      return true;
    },
    beforeCamera(room) {
      if (!selected) return;
      if (tracking) look(selected);
      describe();
      ring.visible=true;
      ring.userData.place(selected.position,room);
      if (!ring.visible && !room) {
        ring.visible=true;
        ring.position.copy(selected.position);
        ring.position.y+=0.04;
        ring.quaternion.identity();
      }
    },
    afterRender: updateLabels,
  };
}
