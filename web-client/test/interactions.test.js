import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { EntityIndex } from '../lib/entities.js';
import { Strings, decodeTable } from '../lib/strings.js';
import { Interactions, menuItems } from '../lib/interactions.js';
import { Scene } from '../lib/scene.js';
import { parseWorld } from '../lib/world-messages.js';
import { opcode } from '../lib/login.js';
import { cycleTarget, pick, placePlate, requests } from '../public/targeting.js';
import { bubblePositions, bubbleSpace } from '../public/conversation.js';
import { branches, previewRequest } from '../public/radial.js';
import { gesture } from '../public/controls.js';
import { encounter, assets, first, second, terminal, prop } from './fixtures/interactions/encounter.js';

const cat = (...args) => Buffer.concat(args.map(part=>typeof part==='string' ? Buffer.from(part) : part));
const u16 = value => { const b=Buffer.alloc(2); b.writeUInt16LE(value); return b; };
const u32 = value => { const b=Buffer.alloc(4); b.writeUInt32LE(value>>>0); return b; };
const id = value => { const b=Buffer.alloc(8); b.writeBigInt64LE(BigInt(value)); return b; };
const text = value => cat(u16(Buffer.byteLength(value)),value);
const wide = value => cat(u32(value.length),Buffer.from(value,'utf16le'));
const msg = (name,...args) => cat(u16(5),u32(opcode(name)),...args);
const actor = { id:'42' };
const parse = bytes => parseWorld(bytes,actor);

test('preview keeps Examine available but limits Converse to six metres',()=>{
  const guard={category:'Creature',range:6};
  assert.equal(previewRequest(guard,'menu').entries[1].action,'converse');
  const far=previewRequest({...guard,range:6.01},'menu').entries;
  assert.equal(far[0].action,'examine');
  assert.equal(far[1].action,undefined);
  assert.match(far[1].reason,/6 m/);
});

test('lifetime and containment survive reordered initialization without confusing duplicate IDs',()=>{
  const items = new EntityIndex();
  const add = (id,template)=>items.apply({type:'object',present:true,id,template});
  const move = parent=>items.apply({type:'parent',id:first,parent});
  move(second);
  items.apply({type:'baselines',id:first});
  assert.equal(items.size,0);
  add(first,'guard');
  add(second,'cell');
  assert.equal(items.get(first).ready,true);
  const life=items.get(first).life;
  move(second);
  assert.deepEqual([...items.children(second)],[items.get(first)]);
  move('9');
  assert.deepEqual([...items.children(second)],[]);
  assert.equal([...items.children('9')].length,1);
  add(first,'another');
  assert.notEqual(items.get(first).life,life);
  assert.equal(items.get(first).ready,false);
  assert.deepEqual([...items.children('9')],[]);
  assert.equal(items.size,2);
  items.clear();
  add(first,'guard');
  assert.notEqual(items.get(first).life,life);
});

test('scene replays identical models with distinct names, readiness, range, containment and despawn',()=>{
  function play() {
    const events=[];
    const scene=new Scene(assets,actor,e=>events.push(e),{}, {position:[0,0,0],yaw:0},()=>1);
    const steps=encounter();
    for (const event of steps.slice(0,-2)) scene.receive(event,1);
    scene.start();
    const list=events[0].objects, one=list.find(o=>o.id===first), two=list.find(o=>o.id===second);
    assert.equal(one.name,'Tali');
    assert.equal(two.name,'Pax');
    assert.equal(one.model,two.model);
    assert.equal(scene.target(first,two.life),undefined);
    assert.equal(scene.target(prop,list.find(o=>o.id===prop).life),undefined);
    assert.equal(list.find(o=>o.id===terminal).category,'Terminal');
    assert.ok(scene.target(first,one.life));
    scene.receive(steps.at(-2),40);
    scene.tick(60);
    scene.receive(steps.at(-1),90);
    assert.equal(scene.target(first,one.life),undefined);
    scene.receive({type:'motion',id:second,sequence:1,position:[0,0,86]},93);
    assert.equal(scene.target(second,two.life),undefined);
    scene.receive({type:'motion',id:second,sequence:2,position:[0,0,2]},95);
    scene.receive({type:'parent',id:second,parent:'19'},96);
    assert.equal(scene.target(second,two.life),undefined);
    scene.tick(150);
    assert.ok(!events.at(-1).objects.some(o=>o.id===first || o.id===second));
    return events;
  }
  assert.deepEqual(play(),play());
});

test('localized and custom names, cell and level deltas and partial archives stay bounded',()=>{
  const packet=(type,tag,pack,data)=>msg(type,id(first),tag,Buffer.of(pack),u32(data.length),data);
  const data=cat(u16(3),u32(0),text('mob/creature_names'),u32(0),text('guard'),wide('Kyrà'));
  const initial=parse(packet('BaselinesMessage','OERC',3,data));
  assert.deepEqual(initial.fields,{nameRef:{table:'mob/creature_names',key:'guard'},customName:'Kyrà'});
  assert.equal(initial.id,first);
  for(const tag of ['OERC','ONAT']) {
    const update=packet('DeltasMessage',tag,3,cat(u16(1),u16(8),u32(8)));
    assert.equal(parse(update).fields.conditions,8);
  }
  const rename=cat(u16(2),u16(2),wide('Nova'),u16(65000),u32(6));
  assert.deepEqual(parse(packet('DeltasMessage','ONAT',3,rename)).fields,{customName:'Nova'});
  assert.equal(parse(packet('DeltasMessage','OERC',6,cat(u16(1),u16(8),u16(42)))).fields.level,42);
  assert.equal(parse(packet('DeltasMessage','TLCS',3,cat(u16(1),u16(5),u32(12)))).fields.index,12);
  assert.equal(parse(packet('DeltasMessage','ONAT',3,cat(u16(1),u16(2),u32(-1)))),undefined);
  assert.deepEqual(parse(msg('SceneEndBaselines',id(second))),{type:'baselines',id:second});
  assert.equal(parse(msg('AttributeListMessage',id(first),text(''),u32(65535))),undefined);
  const menu=(outer,inner)=>msg('ObjControllerMessage',u32(0),u32(327),id(outer),u32(0),
    id(first),id(inner),u32(0),Buffer.of(1));
  assert.equal(parse(menu(1,42)),undefined);
  assert.equal(parse(menu(42,1)),undefined);
  assert.equal(parse(menu(42,42)).id,first);
});

test('STF keys join by ID, localize labels and values, and tolerate missing tables and invalid input',()=>{
  const table=cat(u32(0xabcd),Buffer.of(1),u32(16),u32(2),u32(9),u32(0),wide('Guard'),
    u32(4),u32(0),wide('Léa'),u32(4),u32(4),'name',u32(9),u32(4),'role');
  const paths=[];
  const strings=new Strings({file:path=>{ paths.push(path); if(path==='string/en/mob/test.stf')return table; }});
  assert.equal(decodeTable(table.subarray(0,-1)).size,0);
  assert.equal(decodeTable(cat(u32(0xabcd),Buffer.of(1),u32(1),u32(-1))).size,0);
  assert.equal(strings.describe({template:'guard',nameRef:{table:'mob/test',key:'name'}}).name,'Léa');
  assert.equal(strings.describe({template:'guard',customName:'Kara',nameRef:{table:'mob/test',key:'name'}}).name,'Kara');
  assert.deepEqual(strings.attributes([['@mob/test:name','\\#ff0088@mob/test:role\\#.']]),[['Léa','Guard']]);
  assert.equal(strings.radial(7,'@mob/test:name'),'Léa');
  assert.equal(strings.lookup({table:'../../secret',key:'item'}),'');
  assert.equal(strings.text('@missing:bank_terminal'),'Bank Terminal');
  assert.ok(!paths.some(p=>p.includes('..')));
  assert.equal(paths.filter(p=>p==='string/en/mob/test.stf').length,1);
});

const entry = (item=1,parent=0,type=7,flags=1,label='') => ({ item, parent, type, flags, label });
function connection() {
  const packets=[], items=new Map([[first,1],[second,2]]);
  let seq=99;
  const scene={strings:new Strings(),target:(id,life)=>items.get(id)===life};
  const gateway=new Interactions(actor.id,scene,b=>packets.push(b),()=>++seq);
  const ask=(kind,id=first,at=1,options={})=>gateway.request({kind,id,life:items.get(id),...options},at);
  const receive=(event,at=2)=>gateway.receive(event,at);
  const reply=(id,sequence,entries=[entry()],at=2)=>receive({type:'menu',id,sequence,entries},at);
  const attributes=(id,revision,at)=>receive({type:'attributes',id,revision,rows:[['name',id]]},at);
  return {gateway,ask,receive,reply,attributes,packets,items,scene};
}

test('menu sequence wrap, late replies, new targets, stale tickets and disabled actions',async()=>{
  const {gateway,ask,reply,packets,items}=connection();
  const old=ask('menu'), current=ask('menu',second);
  assert.equal((await old).status,'expired');
  reply(first,1); reply(first,2); reply(second,1);
  reply(second,2,[entry(1,0,7,0)]);
  const result=await current;
  assert.match(result.entries[0].reason,/Disabled/);
  assert.throws(()=>ask('examine',second,4,{menu:result.menu}),{code:'target'});
  assert.throws(()=>ask('examine',first,4,{menu:result.menu}),{code:'target'});
  assert.equal(packets.length,2);
  for(let i=3;i<=256;i++){
    const seq=(i-1)%255+1;
    const next=ask('menu',first,i*100);
    assert.equal(packets.at(-1).at(-1),seq);
    reply(first,seq,[entry()],i*100+1);
    assert.equal((await next).status,'live');
  }
  const pending=ask('menu',first,26000);
  items.delete(first);
  gateway.tick(26100);
  assert.equal((await pending).status,'expired');
  const timed=ask('menu',second,27000);
  gateway.tick(31000);
  assert.equal((await timed).status,'timeout');
});

test('nested menus preserve disabled states and out-of-range flags, page large lists and reject cycles',()=>{
  const items=menuItems([entry(1,0,201,3,'Services'),entry(2,1,21,3),entry(3,1,7,5),
    entry(4,0,7,3),entry(5,6),entry(6,5),entry(8,7)],new Strings());
  assert.equal(items.length,4);
  assert.equal(branches(items,0,0)[0].action,'branch');
  const sub=branches(items,1,0);
  assert.equal(sub[0].notify,true);
  assert.equal(sub[0].action,undefined);
  assert.match(sub[1].reason,/range/);
  assert.equal(items[3].action,undefined);
  const disabled=menuItems([entry(1,0,51,0,'Nested'),entry(2,1,7)],new Strings());
  assert.equal(disabled[1].action,undefined);
  const long=Array.from({length:10},(_,i)=>entry(i+1));
  assert.equal(branches(long,0,0).at(-1).page,1);
  assert.equal(branches(long,0,1)[0].item,6);
});

test('Examine coalesces in-flight requests, separates IDs and revisions, and expires on reset and replacement',async()=>{
  const {gateway,ask,attributes,packets,items,scene,receive}=connection();
  const a=ask('examine'), b=ask('examine',second);
  assert.equal(ask('examine'),a);
  attributes(second,9);attributes(first,7);
  assert.deepEqual((await b).rows,[['Name',second]]);
  assert.equal((await a).revision,7);
  assert.equal((await ask('examine',first,4)).revision,7);
  assert.equal(packets.length,2);
  attributes(first,10,8);
  const outdated=ask('examine',first,11);
  assert.equal(packets.length,3);
  items.set(first,3);
  attributes(first,7,12);
  assert.equal((await outdated).status,'expired');
  assert.throws(()=>ask('examine',first,13),{code:'busy'});
  const denied=ask('examine',first,6000);
  receive({type:'result',kind:'say',sequence:103,result:1},6002);
  assert.equal((await denied).status,'declined');
  const pending=ask('examine',first,6100);
  gateway.tick(12000);
  assert.equal((await pending).status,'timeout');
  const other=ask('examine',second,13000);
  gateway.reset(scene);
  assert.equal((await other).status,'expired');
});

test('preview stays offline and a late HTTP reply cannot replace or reopen the current panel',async()=>{
  const shown=[], item={id:first,life:1,rows:[['Test','OK']]};
  let sent=0;
  const local=requests(true,()=>sent++);
  await local.run('examine',item,{},r=>shown.push(r.rows));
  await local.run('menu',item,{},r=>shown.push(r.status));
  assert.deepEqual(shown,[[['Test','OK']],'preview']);
  assert.equal(sent,0);
  const replies=[Promise.withResolvers(),Promise.withResolvers(),Promise.withResolvers()];
  const live=requests(false,()=>replies[sent++].promise);
  const open=id=>live.run('examine',{id,life:1},{},r=>shown.push(r.id));
  const a=open(first), b=open(second);
  replies[1].resolve({id:second}); await b;
  replies[0].resolve({id:first}); await a;
  const dismissed=open(terminal); live.cancel();
  replies[2].resolve({id:terminal}); await dismissed;
  assert.deepEqual(shown.slice(2),[second]);
});

test('picking finds one owner for multiple surfaces and never picks through walls or a closed door',()=>{
  const { Group, BoxGeometry, MeshBasicMaterial, Mesh, Raycaster, Vector3 } = THREE;
  const part=(x,y,z)=>{
    const mesh=new Mesh(new BoxGeometry(0.5,0.5,0.5),new MeshBasicMaterial());
    mesh.position.set(x,y,z);
    mesh.updateMatrixWorld(true);
    return mesh;
  };
  const guards=[first,second].map((id,i)=>{
    const root=new Group(), body=new Group();
    root.entity={id,life:i+1};
    root.position.z=-3-i;
    root.add(body);
    const shirt=part(0.5,0,0);
    const geometry=shirt.geometry, vertices=geometry.attributes.position.count;
    geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(vertices*4),4));
    const weights=new Float32Array(vertices*4);
    for(let i=0;i<vertices;i++)weights[i*4]=1;
    geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
    const skinned=new THREE.SkinnedMesh(geometry,shirt.material), joint=new THREE.Bone();
    skinned.add(joint);
    skinned.bind(new THREE.Skeleton([joint]));
    joint.position.x=0.5;
    body.add(part(0,0,0),part(0,0.5,0),skinned);
    root.updateMatrixWorld(true);
    return root;
  });
  const [nearest,far]=guards;
  const actors=new Map([[second,far],[first,nearest]]), loaded=new Map();
  const cast=(x=0,y=0)=>pick(new Raycaster(new Vector3(x,y,0),new Vector3(0,0,-1)),actors,loaded);
  assert.equal(cast(),nearest);
  assert.equal(cast(0,0.5),nearest);
  assert.equal(cast(0.5,0),nearest);
  assert.equal(cast(2,2),undefined);
  nearest.visible=false;
  assert.equal(cast(),far);
  nearest.visible=true;
  const door=part(0,0,-1);
  loaded.set(3,door);
  assert.equal(cast(),undefined);
  door.visible=false;
  assert.equal(cast(),nearest);
  actors.set(prop,part(0,0,-2));
  assert.equal(cast(),undefined);
  assert.equal(cycleTarget(guards,far,1),nearest);
  assert.equal(cycleTarget(guards,nearest,-1),far);
  assert.equal(cycleTarget([],nearest,1),undefined);
});

test('overlapping nameplates stack above the selected target without obscuring it',()=>{
  const placed=[];
  assert.equal(placePlate(placed,104,120,120,20),100);
  assert.equal(placePlate(placed,145,124,80,20),76);
  assert.equal(placePlate(placed,300,120,80,20),100);
  assert.equal(placePlate(placed,104,14,80,20),undefined);
});

test('a nearby target label cannot show through a conversation or between replies',()=>{
  const space=bubbleSpace({x:622,y:178,width:1180,height:790,radius:18},true);
  const speech={width:330,height:98};
  const replies={width:300,height:141};
  const {bounds}=bubblePositions(space,speech,replies);
  assert.equal(placePlate(bounds,715,211,114,23),undefined);
  assert.equal(placePlate(bounds,460,180,110,23),undefined);
  assert.equal(placePlate(bounds,180,211,114,23),188);
  const farewell=bubblePositions(space,speech,{width:0,height:0});
  assert.equal(placePlate(farewell.bounds,715,211,114,23),188);
});

test('right drag stays a turn after returning to the start, with separate click, touch and cancellation paths',()=>{
  const g=gesture();
  const p=(x,button=2,pointerId=1,pointerType='mouse')=>({clientX:x,clientY:3,pointerId,button,pointerType});
  assert.equal(g.begin(p(10)),true);
  assert.equal(g.begin(p(10,0,2)),false);
  assert.equal(g.move(p(12)),undefined);
  assert.deepEqual(g.release(p(13)),{x:13,y:3,menu:true});
  g.begin(p(2));
  assert.deepEqual(g.move(p(14)),{dx:12,dy:0,turn:true});
  g.move(p(2));
  assert.equal(g.release(p(2)),undefined);
  g.begin(p(2,0));
  assert.equal(g.release(p(14,0)),undefined);
  g.begin(p(2));
  g.cancel(p(2));
  assert.equal(g.release(p(2)),undefined);
  g.begin(p(2,0,3,'touch'));
  assert.deepEqual(g.release(p(9,0,3,'touch')),{x:9,y:3,menu:false});
  g.begin(p(8,0));
  g.cancel();
  assert.equal(g.release(p(8,0)),undefined);
});
