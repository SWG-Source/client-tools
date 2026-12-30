import test from 'node:test';
import assert from 'node:assert/strict';
import { EntityIndex } from '../lib/entities.js';
import { Inventory,ItemTemplates } from '../lib/inventory.js';
import { Strings } from '../lib/strings.js';
import { opcode } from '../lib/login.js';
import { parseWorld } from '../lib/world-messages.js';
import { statusOf } from '../lib/status.js';
import { previewInventory } from '../lib/preview-inventory.js';
import { changePack,contents,destinations,pathTo,wornModel } from '../public/packing.js';

const cat=(...parts)=>Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p):p));
const u8=n=>Buffer.of(n);
const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n>>>0);return b;};
const id=n=>{const b=Buffer.alloc(8);b.writeBigInt64LE(BigInt(n));return b;};
const who={id:'9007199254740999'};
const msg=(name,...parts)=>parseWorld(cat(u16(4),u32(opcode(name)),...parts),who);
function read(pack,body,delta=false) {
  return msg(delta?'DeltasMessage':'BaselinesMessage',id(who.id),'OERC',u8(pack),u32(body.length),body);
}

test('credits, current and maximum pools, posture and conditions follow actual package order and deltas',()=>{
  const index=new EntityIndex();
  const status=()=>statusOf(index.get(who.id));
  assert.equal(status().cash,undefined);
  index.apply(read(1,cat(u16(2),u32(260),u32(0))));
  assert.equal(status().cash,0);
  assert.equal(status().bank,260);
  index.apply(read(1,cat(u16(1),u16(1),u32(12)),true));
  assert.equal(status().cash,12);
  const shared=cat(u16(19),u32(0),u16(0),u32(0),u16(0),u32(0),u32(1),u32(0),u32(0),u16(0),
    u32(0),u32(0),u32(0),u32(1),u32(22),u32(80),u8(1),u8(8),u8(0),id(0),u32(0),u32(0),id(1<<24));
  index.apply(read(3,shared));
  assert.equal(status().posture,'Sitting');
  assert.deepEqual(status().active,['Bleeding']);
  const vector=(...v)=>cat(u32(v.length),u32(17),...v.map(u32));
  const stats=cat(u16(23),u32(0),u16(0),u32(0),u16(0),u8(0),u32(1),u32(0),id(4),u32(0),Buffer.alloc(24),
    u16(74),u32(0),u16(0),u16(0),id(0),id(0),id(8),u16(3),'Ada',id(0),u32(0),id(0),id(0),u8(0),u32(0),u32(0),
    vector(90,1,0,1,53,1),vector(100,1,55,1,103,1));
  index.apply(read(6,stats));
  assert.equal(status().level,74);
  assert.deepEqual(status().pools.map(p=>[p.current,p.maximum]),[[90,100],[0,55],[53,103]]);
  const set=(revision,index,n)=>read(6,cat(u16(1),u16(21),u32(1),u32(revision),u8(2),u16(index),u32(n)),true);
  index.apply(set(18,2,43));
  index.apply(set(18,2,0));
  assert.equal(status().pools[1].current,43);
  index.apply(set(24,2,10));
  assert.equal(status().pools[1].current,undefined);
  index.apply(read(6,cat(u16(1),u16(21),u32(4),u32(28),u8(3),u16(3),u32(82),u32(0),u32(24)),true));
  assert.equal(status().pools[1].current,24);
  assert.equal(status().pools[2].current,undefined);
  assert.equal(read(6,cat(u16(1),u16(21),u32(2000000),u32(5)),true),undefined);
  assert.equal(read(6,cat(u16(1),u16(21),u32(1),u32(5),u8(3),u16(50)),true),undefined);
});

function chunk(tag,...parts) {
  const bytes=cat(...parts),size=Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return cat(tag,size,bytes);
}
const root='object/tangible/inventory/shared_character_inventory.iff';
const coat='object/tangible/wearables/jacket/shared_coat.iff';
const pack='object/tangible/wearables/backpack/shared_pack.iff';
const slots='abstract/slot/arrangement/test.iff';
const integer=(key,n)=>chunk('XXXX',key,u8(0),u8(1),u8(32),u32(n));
const files=new Map([
  [root,cat(integer('containerType',2),integer('containerVolumeLimit',80))],
  [pack,cat(integer('containerType',2),integer('containerVolumeLimit',8))],
  [coat,chunk('FORM','DERV',chunk('XXXX','object/base.iff\0'))],
  ['object/base.iff',chunk('XXXX','arrangementDescriptorFilename\0',u8(1),slots,u8(0))],
  [slots,cat(chunk('ARG ','chest1\0'),chunk('ARG ','chest2\0bicep_r\0'))],
]);
const assets={file:name=>files.get(name)};

test('template inheritance, arrangement, ownership and containment stay correct across transfers and ID reuse',()=>{
  const templates=new ItemTemplates(assets);
  assert.deepEqual(templates.get(coat).arrangements[1],['chest2','bicep_r']);
  assert.deepEqual(templates.get('../object/base.iff'),{});
  const objects=new EntityIndex();
  const inv=new Inventory(objects,who.id,assets,new Strings(assets));
  const apply=event=>{objects.apply(event);inv.changed(event);};
  function add(key,path,parent) {
    apply({type:'object',id:key,template:path,present:true,parent});
    apply({type:'baselines',id:key});
  }
  const move=(key,parent,index=-1)=>apply(msg('UpdateContainmentMessage',id(key),id(parent),u32(index)));
  add(who.id,'object/creature/player/shared_human.iff','0');
  add('10',root,who.id);
  add('11',pack,'10');
  add('12',coat,'11');
  add('20',root,'88');
  add('21',coat,'20');
  add('30','object/tangible/inventory/shared_appearance_inventory.iff',who.id);
  add('31',coat,'30');
  apply({id:'12',type:'details',fields:{count:5,volume:2,damage:99,durability:100}});
  const first=inv.snapshot();
  assert.equal(first.items.length,2);
  assert.equal(first.bag.capacity,80);
  const garment=first.items[1];
  assert.equal(garment.parent,first.items[0].key);
  assert.equal(garment.quantity,5);
  assert.equal(garment.condition,1);
  assert.equal(first.items[0].capacity,8);
  assert.equal(first.items[0].quantity,undefined);
  move('12',who.id,1);
  const worn=inv.snapshot();
  assert.deepEqual(contents(worn,'worn')[0].slots,['chest2','bicep_r']);
  assert.equal(contents(worn,garment.parent).length,0);
  move('12',who.id,0);
  assert.deepEqual(contents(inv.snapshot(),'worn')[0].slots,['chest1']);
  move('12','20');
  assert.equal(inv.snapshot().items.length,1);
  assert.equal(inv.snapshot(),undefined);
  move('11','20');
  assert.equal(inv.snapshot().items.length,0);
  move('11','10');
  move('12','11');
  assert.equal(inv.snapshot().items.length,2);
  add('11',pack,'10');
  const replaced=inv.snapshot();
  assert.equal(replaced.items.length,1);
  assert.notEqual(replaced.items[0].key,garment.parent);
  move('11','12');
  move('12','11');
  assert.deepEqual(inv.snapshot().items,[]);
});

const sample=()=>previewInventory({character:(_t,wearables)=>JSON.stringify(wearables)});
const act=(state,kind,key,extra={})=>changePack(state,{kind,key,revision:state.revision,...extra});
test('preview wardrobe switches the actual model key and can restore the exact starting outfit',()=>{
  const state=sample();
  const changed=act(state,'equip','vest').state;
  assert.notEqual(wornModel(changed),wornModel(state));
  assert.ok(contents(changed,'pack').some(i=>i.key==='suit'));
  assert.equal(contents(state,'pack','jacket').length,1);
  assert.equal(contents(changed,'worn').length,3);
  assert.equal(act(changed,'equip','suit',{revision:0}).state,changed);
  assert.equal(act(changed,'unequip','pants').state,changed);
  const off=act(changed,'unequip','vest').state;
  assert.equal(wornModel(off),state.outfits.none);
  const restored=act(off,'equip','suit').state;
  assert.equal(wornModel(restored),wornModel(state));
  assert.equal(new Set(restored.items.map(i=>i.key)).size,state.items.length);
  assert.ok(act({...state,outfits:undefined},'equip','formal').error);
});

test('offline bags reject loops, invalid amounts and full destinations without partial changes',()=>{
  const state=sample();
  assert.deepEqual(pathTo(state,'kit').map(i=>i.name),['Inventory','Field Pack','Supply Pouch']);
  assert.equal(destinations(state,state.items.find(i=>i.key==='pack')).length,0);
  assert.equal(act(state,'move','pack',{to:'kit'}).state,state);
  assert.equal(act(state,'move','pack',{to:'no-such-bag'}).state,state);
  assert.equal(act(state,'split','ration',{quantity:8}).state,state);
  const split=act(state,'split','ration',{quantity:2});
  assert.equal(contents(split.state,'bag','ration').length,2);
  const full=act(split.state,'move',split.selected.key,{to:'kit'}).state;
  const denied=act(full,'move','wire',{to:'kit'});
  assert.match(denied.error,/full/);
  assert.equal(denied.state,full);
  assert.equal(act(full,'split','spare',{quantity:1}).state,full);
  const combined=act(full,'combine','spare').state;
  assert.equal(contents(combined,'kit')[0].quantity,5);
  assert.equal(contents(combined,'bag','ration')[0].quantity,6);
  assert.equal(contents(combined,'bag','','quantity')[0].quantity,16);
  assert.equal(contents(combined,'bag','absent').length,0);
});
