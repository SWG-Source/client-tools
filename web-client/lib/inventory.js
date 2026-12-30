import { chunks } from './iff.js';
import { statusOf } from './status.js';

const u8Proto=Object.getPrototypeOf(Uint8Array.prototype);
const u8Tag=Object.getOwnPropertyDescriptor(u8Proto,Symbol.toStringTag).get;
const u8Buf=Object.getOwnPropertyDescriptor(u8Proto,'buffer').get;
const u8Off=Object.getOwnPropertyDescriptor(u8Proto,'byteOffset').get;
const u8Len=Object.getOwnPropertyDescriptor(u8Proto,'byteLength').get;
const asBuffer=v=>{
  if(!ArrayBuffer.isView(v)||u8Tag.call(v)!=='Uint8Array')return undefined;
  try{return Buffer.isBuffer(v)?v:Buffer.from(u8Buf.call(v),u8Off.call(v),u8Len.call(v));}
  catch{return undefined;}
};

// Shared templates inherit container limits and arrangement files through DERV.
// Keep this read bounded and independent of the mesh loader.
export class ItemTemplates {
  #cache=new Map();
  #read;
  constructor(assets) { this.#read=path=>assets?.file?.(path); }

  get(path,depth=0) {
    if (typeof path!=='string' || !path || !Number.isInteger(depth) || depth<0 || depth>=12 ||
        !/^object\/[\w./-]+\.iff$/i.test(path) || path.includes('..')) return {};
    if (this.#cache.has(path)) return this.#cache.get(path);
    if (this.#cache.size>=2048) this.#cache.clear();
    this.#cache.set(path,{}); // guard cyclic inheritance
    let base;
    const own={};
    try {
      const bytes=asBuffer(this.#read(path));
      if (!bytes || bytes.length>1024*1024) return {};
      chunks(bytes,(tag,b,parents)=>{
        if (tag!=='XXXX' || b.length>512) return;
        if (parents.at(-1)==='DERV') {
          base=b.toString('latin1').split('\0')[0];
          return;
        }
        const end=b.indexOf(0);
        if (end<0 || end+1>=b.length || b[end+1]!==1) return;
        const name=b.toString('latin1',0,end);
        if (name==='arrangementDescriptorFilename') {
          const ref=b.toString('latin1',end+2).split('\0')[0];
          own.arrangements=[];
          if (!/^abstract\/slot\/arrangement\/[\w/-]+\.iff$/i.test(ref)) return;
          const descriptor=asBuffer(this.#read(ref));
          if (descriptor && descriptor.length<=65536) chunks(descriptor,(key,row)=>{
            if (key==='ARG ' && row.length<=1024 && own.arrangements.length<64) {
              own.arrangements.push(row.toString('latin1').split('\0').filter(x=>/^[a-z0-9_]{1,50}$/i.test(x)));
            }
          });
        } else if (['containerType','containerVolumeLimit'].includes(name) && b.length===end+7 && b[end+2]===32) {
          own[name]=b.readInt32LE(end+3);
        }
      });
    } catch { return {}; }
    const result={...(typeof base==='string' && base ? this.get(base,depth+1) : {}),...own};
    this.#cache.set(path,result);
    return result;
  }
}

function slotsFor(meta,item) {
  const choices=meta.arrangements;
  const index=item.arrangement ?? (choices?.length===1 ? 0 : -1);
  return choices?.[index] ?? [];
}
function capacity(meta) {
  if (meta.containerType===2 && meta.containerVolumeLimit>0) return meta.containerVolumeLimit;
}
function category(path,bag) {
  if (bag) return 'Container';
  if (/\/(boots|shoes)\//.test(path)) return 'Footwear';
  if (/\/(pants|skirt)\//.test(path)) return 'Legwear';
  if (/\/(jacket|vest|cloak|robe)\//.test(path)) return 'Jacket';
  if (/\/wearables\//.test(path)) return 'Clothing';
  if (/\/(food|drink)\//.test(path)) return 'Supplies';
  if (/\/(datapad|data_item|holocron|book)\//.test(path)) return 'Data';
  if (/\/(tool|crafting|resource_container|component)\//.test(path)) return 'Materials';
  return 'Item';
}

const special=/^object\/tangible\/(?:inventory|bank|datapad|hair|mission_bag|player_quest|crafting_station_internal)\//;
const bagTemplate='object/tangible/inventory/shared_character_inventory.iff';

// Only descend from the selected character's inventory slot and worn items.
// UI keys are local lifetimes, never a way to address arbitrary server objects.
export class Inventory {
  #index;
  #owner;
  #strings;
  #templates;
  #watched=new Set();
  #dirty=true;
  #previous;
  constructor(index,owner,assets,strings) {
    this.#index=index;
    this.#owner=owner;
    this.#strings=strings;
    this.#templates=new ItemTemplates(assets);
  }

  changed(event) {
    if (!event || typeof event!=='object') return;
    const {id,parent,type}=event;
    if (type==='motion' || type==='transform' || type==='cell') return;
    if (id===this.#owner || parent===this.#owner || this.#watched.has(id) || this.#watched.has(parent)
        || this.#watched.has(this.#index?.get?.(id)?.parent)) this.#dirty=true;
  }

  snapshot(force=false) {
    if (!this.#dirty && !force) return;
    this.#dirty=false;
    this.#watched=new Set([this.#owner]);
    const actor=this.#index?.get?.(this.#owner);
    const result={status:statusOf(actor),items:[]};
    const visit=(item,parent,depth)=>{
      if (!item || typeof item!=='object' || typeof item.id==='symbol' || this.#watched.has(item.id)) return;
      if (depth>12 || this.#watched.size>=600) { result.partial=true; return; }
      this.#watched.add(item.id);
      if (!item.present || !item.ready) return;
      const path=typeof item.template==='string' ? item.template : '';
      const meta=this.#templates.get(path), slots=slotsFor(meta,item);
      let next;
      if (!parent && (path===bagTemplate || slots.includes('inventory'))) {
        result.bag={capacity:capacity(meta)};
        next='bag';
      } else {
        if (!parent && (special.test(path) || !/^object\/tangible\//.test(path) ||
            (!slots.length && !path.includes('/wearables/')))) return;
        const bag=meta.containerType===2 || [...this.#index.children(item.id)].some(o=>o?.present && o.ready);
        const key=typeof item.life==='symbol' ? '' : String(item.life);
        const info=path ? this.#strings.describe(item) : {name:item.customName || 'Unknown item'};
        const row={key,parent:parent || 'worn',...info,kind:category(path,bag),
          volume:Number.isFinite(item.volume) && item.volume>=0 ? Math.max(1,item.volume) : undefined,
          quantity:Number.isFinite(item.count) && item.count>=0 ? item.count : undefined};
        if (Number.isFinite(item.durability) && item.durability>0 && Number.isFinite(item.damage) && item.damage>=0) {
          row.condition=Math.max(0,item.durability-item.damage);
          row.limit=item.durability;
        }
        if (!parent && slots.length) row.slots=slots;
        if (bag) { row.container=true; row.capacity=capacity(meta); next=key; }
        result.items.push(row);
      }
      if (next) for (const child of this.#index.children(item.id)) visit(child,next,depth+1);
    };
    if (actor?.present && actor.ready) {
      for (const item of this.#index.children(this.#owner)) visit(item,null,0);
    }
    const serial=JSON.stringify(result);
    if (!force && serial===this.#previous) return;
    this.#previous=serial;
    return result;
  }
}
