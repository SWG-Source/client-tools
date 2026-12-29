export function contents(state,parent,search='',order='default') {
  if (!Array.isArray(state?.items)) return [];
  const filter=(typeof search==='string'?search:'').trim().toLowerCase();
  const rows=state.items.filter(item=>item && typeof item==='object' && item.parent===parent &&
    (!filter || [item.name,item.kind,item.title].some(text=>typeof text==='string' && text.toLowerCase().includes(filter))));
  const str=v=>typeof v==='string'?v:'';
  const qty=v=>Number.isFinite(v)?v:0;
  if (order==='name') rows.sort((a,b)=>str(a.name).localeCompare(str(b.name)));
  if (order==='kind') rows.sort((a,b)=>str(a.kind).localeCompare(str(b.kind)) || str(a.name).localeCompare(str(b.name)));
  if (order==='quantity') rows.sort((a,b)=>qty(b.quantity ?? 1)-qty(a.quantity ?? 1));
  return rows;
}

export function pathTo(state,parent) {
  if (!Array.isArray(state?.items)) return [];
  const path=[];
  let key=parent;
  while (key!=='bag' && key!=='worn') {
    const bag=state.items.find(row=>row && typeof row==='object' && row.key===key && row.container);
    if (!bag || path.includes(bag) || path.length>=12) return [];
    path.unshift(bag);
    key=bag.parent;
  }
  return [{key,name:key==='bag'?'Inventory':'Equipped'},...path];
}

export function wornModel(state) {
  if (!Array.isArray(state?.items)) return undefined;
  const top=state.items.find(item=>item && typeof item==='object' && item.parent==='worn' && item.changeable);
  const key=top?.key ?? 'none';
  return state.outfits && Object.hasOwn(state.outfits,key) ? state.outfits[key] : undefined;
}

// A complete offline kit replaces the fixed preview boots and trousers.
// Its linked pieces are inspectable on the doll and travel as one bag item.
export function withOutfitLayers(state) {
  if(!state?.outfitLayers || !Array.isArray(state.items))return state;
  const top=state.items.find(i=>i && typeof i==='object' && i.changeable && i.parent==='worn');
  const key=top?.key==='mando'?'mando':'basic';
  const layers=Object.hasOwn(state.outfitLayers,key)?state.outfitLayers[key]:undefined;
  if(!Array.isArray(layers))return state;
  return {...state,items:[...state.items.filter(i=>i && typeof i==='object' && !i.linkedLayer),
    ...layers.map(i=>({...i,linkedLayer:true}))]};
}

export function destinations(state,item) {
  if (!item || item.parent==='worn' || !Array.isArray(state?.items)) return [];
  const bags=[{key:'bag',name:'Inventory'},...state.items.filter(row=>row && typeof row==='object' && row.container)];
  return bags.filter(row=>row.key!==item.parent && !pathTo(state,row.key).some(p=>p.key===item.key));
}

// Offline only. Each intent applies to one revision. Validate the entire
// proposed arrangement before publishing it or changing the displayed model.
export function changePack(state,action) {
  const fail=message=>({state,error:message});
  if (!state?.outfits || !action || typeof action!=='object' || !Array.isArray(state.items) || !Number.isSafeInteger(state.revision) || state.revision!==action.revision) return fail('Select the item again.');
  const items=state.items.filter(item=>item && typeof item==='object').map(item=>({...item}));
  const row=items.find(item=>item.key===action.key);
  if (!row) return fail('This item is no longer here.');
  const changed={...state,items,revision:state.revision+1};
  const {kind,to,quantity}=action;
  let message,selected=row;
  if (kind==='equip' && row.changeable && row.parent!=='worn' && Object.hasOwn(state.outfits,row.key) && state.outfits[row.key]) {
    const old=items.find(item=>item.parent==='worn' && item.changeable);
    if (old) old.parent=row.parent;
    row.parent='worn';
    message=row.name+' equipped.'+(old ? ' '+old.name+' returned to '+(pathTo(changed,old.parent).at(-1)?.name || 'inventory')+'.' : '');
  } else if (kind==='unequip' && row.changeable && row.parent==='worn') {
    row.parent='bag';
    message=row.name+' returned to inventory.';
  } else if (kind==='move' && destinations(state,row).some(place=>place.key===to)) {
    row.parent=to;
    const path=pathTo(changed,to);
    if (!path.length) return fail('Invalid destination.');
    message=row.name+' moved to '+path.at(-1).name+'.';
  } else if (kind==='split' && row.stack && Number.isSafeInteger(row.quantity) && Number.isSafeInteger(quantity) && quantity>0 && quantity<row.quantity) {
    row.quantity-=quantity;
    selected={...row,quantity,key:'split-'+changed.revision};
    items.push(selected);
    message='Split off '+quantity+' × '+row.name+'.';
  } else if (kind==='combine' && row.stack) {
    const other=items.find(i=>i!==row && i.stack===row.stack && i.parent===row.parent);
    if (!other) return fail('Move a matching stack into this bag first.');
    if (!Number.isSafeInteger(row.quantity) || !Number.isSafeInteger(other.quantity) || row.quantity<1 || other.quantity<1 || row.quantity+other.quantity>Number.MAX_SAFE_INTEGER) return fail('That action is unavailable.');
    row.quantity+=other.quantity;
    items.splice(items.indexOf(other),1);
    message='Combined into a stack of '+row.quantity+'.';
  } else return fail('That action is unavailable.');
  for (const bag of [{key:'bag',...state.bag,name:'Inventory'},...items.filter(i=>i.container)]) {
    if (!pathTo(changed,bag.key).length) return fail('That container cannot go here.');
    const entries=contents(changed,bag.key);
    if (entries.some(i=>!Number.isFinite(i.volume) || i.volume<0)) return fail(bag.name+' is full. Nothing changed.');
    const volume=entries.reduce((n,i)=>n+i.volume,0);
    if (!Number.isFinite(bag.capacity) || bag.capacity<0 || !(volume<=bag.capacity)) return fail(bag.name+' is full. Nothing changed.');
  }
  return {state:withOutfitLayers(changed),message,selected};
}
