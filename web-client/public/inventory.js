import { icon } from './radial.js';
import { portrait } from './portrait.js';
import { changePack, contents, destinations, pathTo, wornModel } from './packing.js';

const $=id=>document.getElementById(id);
const number=n=>(n==null || (typeof n==='number' && !Number.isFinite(n))) ? '—' : n.toLocaleString('en-US');
const symbols={Container:'bag-icon',Jacket:'gear-jacket',Clothing:'gear-jacket',Legwear:'gear-pants',
  Footwear:'gear-boot',Supplies:'gear-food',Data:'gear-data',Materials:'gear-spool'};
const labels={chest2:'Outer layer',chest1:'Shirt',pants1:'Legs',pants2:'Outer legs',shoes:'Feet',back:'Back'};
function el(tag,text,cls) {
  const node=document.createElement(tag);
  if (text!=null) node.textContent=text;
  if (cls) node.className=cls;
  return node;
}
function button(label,fn,cls) {
  const b=el('button',label,cls);
  b.type='button';
  b.onclick=e=>{if (e.detail<2) fn(e);};
  return b;
}
function tile(item) {
  const disk=el('span',null,'gear-icon');
  disk.dataset.kind=item.kind;
  disk.append(icon(Object.hasOwn(symbols,item.kind)?symbols[item.kind]:'gear-item'));
  return disk;
}
function locationLabel(item) {
  return Array.isArray(item.slots)?item.slots.filter(s=>typeof s==='string').map(s=>Object.hasOwn(labels,s)?labels[s]:s.replaceAll('_',' ')).join(', '):'';
}

export function inventoryPanel({signal,preview,view,character,action}) {
  const dialog=$('inventory'),open=$('pack-open'),list=$('pack-items'),details=$('pack-details');
  const search=$('pack-find'),sort=$('pack-sort'),trail=$('pack-trail'),feedback=$('pack-feedback');
  const restore=$('pack-restore');
  const doll=portrait({signal,model:view.model,host:$('pack-model'),status:$('model-message'),
    left:$('spin-left'),right:$('spin-right')});
  let state,modelKey,parent='bag',selected,menuSerial=0;
  const on=(node,type,fn)=>node.addEventListener(type,fn,{signal});
  const note=msg=>{ feedback.textContent=msg || (preview?'Changes last for this preview.':
    state?.partial?'Some items could not be displayed.':'Showing items received from the server. Select an item, then Actions.'); };

  function profile() {
    const {level,posture,active,pools,cash,bank}=state.status || {};
    $('pack-name').textContent=character?.name ?? '';
    $('pack-level').textContent=[level && 'Level '+level,posture,...(Array.isArray(active)?active:[])].filter(Boolean).join('  ·  ');
    $('pack-cash').textContent=number(cash);
    $('pack-bank').textContent=number(bank);
    $('pack-pools').replaceChildren(...(Array.isArray(pools)?pools:[]).filter(p=>p && typeof p==='object').map(({name,current,maximum})=>{
      const line=el('div',null,'pack-pool');
      const bar=el('div'), fill=el('b');
      bar.append(fill);
      if (Number.isFinite(maximum) && maximum>0 && current!=null && Number.isFinite(current)) fill.style.width=Math.max(0,Math.min(100,current*100/maximum))+'%';
      else bar.className='unreported';
      line.append(el('span',name),el('span',number(current)+' / '+number(maximum)),bar);
      return line;
    }));
    doll.show(modelKey);
  }

  function navigate(key,item,message) {
    parent=key;
    selected=item;
    search.value='';
    list.scrollTop=0;
    render();
    note(message);
    const target=list.querySelector('[aria-pressed=true]') || $('pack-bag');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  }

  function change(row,revision,kind,extra) {
    if (!preview || !dialog.open) return;
    const result=changePack(state,{kind,key:row.key,revision,...extra});
    if (result.error) { note(result.error); return; }
    state=result.state;
    const next=wornModel(state);
    if (modelKey!==next) {
      modelKey=next;
      view.previewOutfit(next);
      doll.show(next);
    }
    navigate(result.selected.parent,result.selected.key,result.message);
  }

  function inspect(row) {
    details.replaceChildren();
    details.scrollTop=0;
    if (!row) {
      details.append(el('p','Select an item to inspect it.','pack-empty'));
      return;
    }
    const worn=row.parent==='worn';
    const head=el('div',null,'gear-heading'),title=el('div');
    title.append(el('small',row.kind),el('h3',row.name));
    head.append(tile(row),title);
    details.append(head);
    if (row.title) details.append(el('p',row.title));
    if (row.description) details.append(el('p',row.description));
    const stats=el('dl');
    const field=(name,value)=>{
      if (value!=null) stats.append(el('dt',name),el('dd',value));
    };
    field('Location',pathTo(state,row.parent).at(-1)?.name);
    field('Slot',locationLabel(row));
    if (row.limit) field('Condition',number(row.condition)+' / '+number(row.limit));
    if (row.quantity!=null && (row.stack || row.quantity>1)) field('Quantity',number(row.quantity));
    if (row.container) field('Capacity',number(row.capacity));
    if (row.volume!=null) field('Volume',number(row.volume));
    details.append(stats);
    const actions=el('div',null,'gear-actions');
    details.append(actions);
    if (row.container) actions.append(button('Open container',()=>navigate(row.key),'gear-main'));
    if (!preview) {
      if (action) actions.append(button('Actions',()=>serverMenu(row,actions),'gear-main'));
      return;
    }
    const revision=state.revision;
    const act=(kind,extra)=>change(row,revision,kind,extra);
    if (row.changeable) actions.append(button(worn?'Unequip':'Equip',()=>act(worn?'unequip':'equip'),'gear-main'));
    if (row.message) actions.append(button('Read datacard',()=>{
      const text=el('p',row.message,'pack-message');
      actions.replaceChildren(text,button('Back',()=>inspect(row)));
    },'gear-main'));
    const places=destinations(state,row);
    if (places.length) {
      const target=el('select');
      target.setAttribute('aria-label','Move to');
      for (const bag of places) target.add(new Option(bag.name,bag.key));
      const move=el('div');
      move.append(target,button('Move',()=>act('move',{to:target.value})));
      actions.append(move);
    }
    if (row.stack && row.quantity>1) {
      const quantity=el('input');
      Object.assign(quantity,{type:'number',min:'1',max:String(row.quantity-1),value:String(Math.floor(row.quantity/2))});
      quantity.setAttribute('aria-label','Quantity to split');
      const split=el('div');
      split.append(quantity,button('Split',()=>act('split',{quantity:quantity.valueAsNumber})));
      actions.append(split);
    }
    if (row.stack && contents(state,parent).some(i=>i.key!==row.key && i.stack===row.stack)) {
      actions.append(button('Combine stacks',()=>act('combine')));
    }
  }

  // The server builds a carried item's radial menu, as for the native client.
  // Each enabled entry is sent back by its index; scripts decide what happens.
  async function serverMenu(row,actions) {
    const token=++menuSerial;
    actions.replaceChildren(el('p','Asking the server…','pack-message'));
    let reply;
    try { reply=await action({kind:'itemMenu',key:row.key}); }
    catch { reply=undefined; }
    if (signal.aborted || !dialog.open || token!==menuSerial || selected!==row.key) return;
    const back=button('Back',()=>inspect(row));
    if (reply?.status!=='live' || !Array.isArray(reply.entries)) { actions.replaceChildren(el('p','No menu from the server. Try again.','pack-message'),back); return; }
    const choices=reply.entries.filter(e=>e && typeof e==='object' && (e.action==='select' || e.reason && e.reason!=='Not available in this version'));
    if (!choices.length) { actions.replaceChildren(el('p','The server offers no actions for this item.','pack-message'),back); return; }
    actions.replaceChildren(...choices.map(e=>{
      const b=button(e.label,async()=>{
        for (const x of actions.querySelectorAll('button')) x.disabled=true;
        try {
          await action({kind:'itemSelect',key:row.key,menu:reply.menu,item:e.item});
          if (signal.aborted || !dialog.open || selected!==row.key) return;
          note(e.label+' sent. Watch chat for the server’s reply.');
          close();
        } catch {
          if (signal.aborted || !dialog.open || selected!==row.key) return;
          note('The selection expired. Open the menu again.');
          inspect(row);
        }
      },'gear-main');
      if (e.reason) { b.disabled=true; b.title=e.reason; }
      return b;
    }),back);
  }

  function select(key) {
    ++menuSerial;
    selected=key;
    for (const entry of list.querySelectorAll('button')) {
      const chosen=entry.dataset.key===key;
      entry.setAttribute('aria-pressed',String(chosen));
      entry.tabIndex=chosen?0:-1;
    }
    inspect(Array.isArray(state?.items) ? state.items.find(item=>item?.key===selected) : undefined);
  }
  function render() {
    let path=pathTo(state,parent);
    if (!path.length) {parent='bag';path=pathTo(state,parent);}
    if (!path.length) return;
    const worn=path[0].key==='worn';
    $('pack-worn').setAttribute('aria-pressed',String(worn));
    $('pack-bag').setAttribute('aria-pressed',String(!worn));
    restore.hidden=!preview || wornModel(state)===state.outfits?.suit;
    trail.replaceChildren();
    for (const [i,bag] of path.entries()) {
      if (i) trail.append(icon('right'));
      trail.append(i===path.length-1 ? el('strong',bag.name) : button(bag.name,()=>navigate(bag.key)));
    }
    const all=contents(state,parent);
    const capacity=parent==='bag'?state.bag?.capacity:path.at(-1).capacity;
    const rows=contents(state,parent,search.value,sort.value);
    let size=all.length+(all.length===1?' item':' items');
    if (capacity!=null && Number.isFinite(capacity)) size=all.length && all.every(i=>i.volume!=null) || preview ?
      all.reduce((n,i)=>n+(Number.isFinite(i.volume)?i.volume:0),0)+' / '+capacity+' vol.' : 'Capacity '+capacity;
    $('pack-space').textContent=search.value?rows.length+' of '+all.length:size;
    const hadFocus=list.contains(document.activeElement);
    list.replaceChildren();
    for (const item of rows) {
      const entry=button('',()=>{select(item.key);note();},'gear-row');
      entry.dataset.key=item.key;
      const label=el('span');
      label.append(el('strong',item.name),el('small',item.kind));
      entry.append(tile(item),label);
      if (item.container) {
        entry.append(icon('right'));
        entry.ondblclick=()=>navigate(item.key);
      } else if (item.quantity>1) entry.append(el('b','×'+number(item.quantity)));
      else if (Number.isFinite(item.limit) && item.limit>0 && Number.isFinite(item.condition)) entry.append(el('small',Math.round(item.condition*100/item.limit)+'%'));
      list.append(entry);
    }
    if (!rows.length) list.append(el('p',search.value?'No matching items.':preview?'Empty container.':
      parent==='bag' && !state.bag?'Inventory has not arrived.':'No items reported here.','pack-empty'));
    select(rows.some(i=>i.key===selected)?selected:rows[0]?.key);
    if (hadFocus) (list.querySelector('[aria-pressed=true]') || search).focus({preventScroll:true});
  }

  function close() {
    ++menuSerial;
    doll.hide();
    if (!dialog.open) return;
    dialog.close();
    if (!signal.aborted) $('stage').querySelector('canvas')?.focus({preventScroll:true});
  }
  function toggle() {
    if (dialog.open) {close();return;}
    if (!state || $('interaction').open) return;
    view.pause();
    $('pack-mode').textContent=preview?'Offline preview':'Live';
    dialog.showModal();
    profile();
    render();
    note();
  }
  on(open,'click',toggle);
  on($('pack-close'),'click',close);
  on($('pack-bag'),'click',()=>navigate('bag'));
  on($('pack-worn'),'click',()=>navigate('worn'));
  on(restore,'click',()=>{
    const original=Array.isArray(state?.items) ? state.items.find(item=>item?.key==='suit') : undefined;
    if (original) change(original,state.revision,'equip');
  });
  on(dialog,'cancel',e=>{e.preventDefault();close();});
  on(dialog,'keydown',e=>{
    e.stopPropagation();
    if (e.key==='Escape' || e.code==='KeyI' && !e.target?.closest?.('input,select') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) close();
    }
  });
  on(window,'keydown',e=>{
    if (e.code!=='KeyI' || open.disabled || e.repeat || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
        e.isComposing || e.target?.closest?.('input,textarea,select,dialog,[contenteditable],#comms')) return;
    e.preventDefault();
    toggle();
  });
  on(search,'input',()=>{list.scrollTop=0;render();});
  on(sort,'change',render);
  on(list,'keydown',e=>{
    if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
    e.preventDefault();
    const entries=[...list.querySelectorAll('button')],i=entries.indexOf(e.target);
    const index=e.key==='Home'?0:e.key==='End'?entries.length-1:i+(e.key==='ArrowDown'?1:-1);
    const entry=entries[index];
    if (entry) {select(entry.dataset.key);entry.focus();}
  });
  function reset() {
    ++menuSerial;
    close();
    doll.clear();
    open.disabled=true;
    state=modelKey=selected=undefined;
    parent='bag';
    search.value='';
    sort.value='default';
    for (const node of [list,trail,details,feedback,$('pack-pools'),$('pack-name'),$('pack-cash'),$('pack-bank'),$('pack-level'),$('pack-space')]) node.replaceChildren();
  }
  signal.addEventListener('abort',reset,{once:true});
  return {close,reset,receive(event) {
    if (!event || typeof event !== 'object') return;
    const previous=state,previousKey=modelKey;
    if (event.inventory && typeof event.inventory === 'object' && !Array.isArray(event.inventory)) state=event.inventory;
    modelKey=preview ? (state && wornModel(state)) : event.player;
    open.disabled=!state;
    if (!dialog.open || !state || (previous===state && previousKey===modelKey)) return;
    profile();
    if (state!==previous) render();
  }};
}
