import assert from 'node:assert/strict';
import test from 'node:test';
import { chunks, indexToc, meshParts, floorTriangles, portalCells } from '../lib/assets.js';
import { Scene } from '../lib/scene.js';
import { World } from '../lib/world.js';
import { opcode } from '../lib/login.js';
import { movement, parseWorld, teleportAck } from '../lib/world-messages.js';
import { decodeDDS } from '../public/dds.js';
import { floorAt, walk } from '../public/navigation.js';

const cat = (...parts) => Buffer.concat(parts.map(p => typeof p==='string'?Buffer.from(p):p));
const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n>>>0); return b; };
const f = n => { const b=Buffer.alloc(4); b.writeFloatLE(n); return b; };
const id = n => { const b=Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const packet = (name,...args) => cat(Buffer.of(args.length+1,0),u32(opcode(name)),...args);
const chunk = (tag,...parts) => {
  const payload=cat(...parts);
  return cat(tag,u32(payload.length).reverse(),payload);
};
const form=(name,...parts)=>chunk('FORM',name,...parts);
const identity=[0,0,0,1];
const actor={id:'9007199254740993',name:'Pilot'};
const parent='-537054255563931733';
const ramp={index:1,name:'ramp',links:[2],triangles:[
  [0,0,0, 2,0,0, 0,2,4], [0,2,4, 2,0,0, 2,2,4],
]};
const landing={index:2,name:'landing',links:[1],triangles:[
  [0,2,4, 2,2,4, 0,2,8], [0,2,8, 2,2,4, 2,2,8],
]};
const rooms=[undefined,ramp,landing];
const input={kind:'move',forward:1,right:0,yaw:0,run:false};

test('an incline, linked doorway, closed edge and overlapping floors resolve to legal steps',()=>{
  assert.equal(floorAt(ramp.triangles,1,1,2),1);
  assert.equal(floorAt(ramp.triangles,1,8,2),undefined);
  assert.equal(floorAt([...ramp.triangles,[0,6,0,2,6,0,0,6,4]],0.5,6,1),6);
  const start={room:1,position:[1,1.9,3.8]};
  const moved=walk(rooms,start,input,0.14);
  assert.equal(moved.room,2);
  assert.equal(moved.position[1],2);
  const stopped=walk([null,{...ramp,links:[]},landing],start,input,0.14);
  assert.ok(stopped.blocked);
  assert.deepEqual(stopped.position,start.position);
  const wall=walk(rooms,{room:1,position:[1.77,1,2]},{...input,right:1},0.1);
  assert.equal(wall.position[0],1.77);
  assert.ok(wall.position[2]>2);
  assert.equal(walk(rooms,moved,{...input,forward:0},1).speed,0);
});

test('local floor archives use big-endian chunks with little-endian geometry and portal references',()=>{
  const vertices=chunk('VERT',u32(3),...ramp.triangles[0].map(f));
  const tris=chunk('TRIS',u32(1),u32(0),u32(1),u32(2),Buffer.alloc(48));
  const floor=form('FLOR',form('0006',vertices,tris));
  assert.deepEqual(floorTriangles(floor),[ramp.triangles[0]]);
  assert.throws(()=>chunks(floor.subarray(0,-2),()=>{}),/Truncated/);
  const cells=portalCells(form('PRTO',form('CELL',form('0005',
    chunk('DATA',u32(1),Buffer.of(0),'ramp\0appearance/mesh/ramp.msh\0\x01appearance/collision/test.flr\0'),
    form('PRTL',chunk('0004',Buffer.of(1),u32(3),Buffer.of(0),u32(2)))))));
  assert.deepEqual(cells[0].links,[2]);
  assert.equal(cells[0].floor,'appearance/collision/test.flr');
  assert.equal(cells[0].mesh,'appearance/mesh/ramp.msh');
});

test('local TOC index rejects paths outside the installation and keeps exact asset offsets',()=>{
  const entries=new Map();
  const files=Buffer.from('demo.tre\0../escape.tre\0');
  const header=cat(' COT1000',u32(0),u32(2),Buffer.alloc(16),u32(files.length));
  const rec=index=>cat(Buffer.of(2,0,index,0),u32(123),u32(21),u32(45678),u32(128),u32(56));
  indexToc(cat(header,files,rec(0),rec(1),'appearance/mesh/a.msh\0appearance/mesh/b.msh\0'),entries);
  assert.equal(entries.size,1);
  assert.deepEqual(entries.get('appearance/mesh/a.msh'),{archive:'demo.tre',method:2,offset:45678,length:128,packed:56});
});

test('SPS version selects index width before range checks and compact transport',()=>{
  const vertex=cat(f(2),f(1),f(-3),Buffer.alloc(12),Buffer.of(15,25,35,255),f(.75),f(.5));
  const mesh=(version,contents)=>form('MESH',form('0004',form('SPS ',form('0001',form('0001',
    chunk('NAME','shader/lily.sht\0'),form(version,
      chunk('INFO',u32(7),Buffer.of(1,0)),
      form('VTXA',chunk('INFO',u32(0x110d),u32(4)),chunk('DATA',vertex,vertex,vertex,vertex)),
      chunk('INDX',u32(6),contents)))))));
  const decode=(version,data)=>meshParts(mesh(version,data),()=> 'texture');
  const indices=[0,1,2,0,2,3];
  const old=cat(...indices.map(u32)), compact=Buffer.from(indices.flatMap(n=>[n,0]));
  const legacy=decode('0000',old);
  assert.equal(legacy.length,1);
  assert.deepEqual(Buffer.from(legacy[0].i,'base64'),compact);
  assert.deepEqual(legacy,decode('0001',compact));
  for(const n of [4,65536,65537,0xffffffff]){
    const invalid=Buffer.from(old);
    invalid.writeUInt32LE(n,20);
    assert.deepEqual(decode('0000',invalid),[]);
  }
  for(const data of [compact,old.subarray(0,12),old.subarray(0,23),cat(old,u32(0))])
    assert.deepEqual(decode('0000',data),[]);
  assert.deepEqual(decode('0001',old),[]);
});

test('mesh converter preserves UV coordinates and rejects out of range indices',()=>{
  const vertex=cat(f(2),f(1),f(-3),Buffer.alloc(12),Buffer.of(15,25,35,255),f(0.75),f(0.5));
  const archive=i=>form('MESH',form('SPS ',chunk('NAME','shader/test.sht\0'),
    form('VTXA',chunk('INFO',u32(0x110d),u32(3)),chunk('DATA',vertex,vertex,vertex)),
    chunk('INDX',u32(3),Buffer.of(0,0,1,0,i,0))));
  const [part]=meshParts(archive(2),()=> 'texture');
  const b=Buffer.from(part.v,'base64');
  assert.equal(b.length,72);
  assert.equal(b.readFloatLE(8),-3);
  assert.equal(b.readFloatLE(12),0.75);
  assert.equal(b.readUInt8(20),15);
  assert.deepEqual(meshParts(archive(3),()=>''),[]);
});

test('DDS color and alpha decoding supports DXT1, DXT3 and DXT5',()=>{
  for(const type of ['DXT1','DXT3','DXT5']){
    const data=Buffer.alloc(type==='DXT1'?136:144);
    data.write('DDS '); data.writeUInt32LE(4,12);data.writeUInt32LE(4,16);data.write(type,84);
    data.writeUInt16LE(0xf800,data.length-8);
    if(type==='DXT3')data[128]=0x0c;
    if(type==='DXT5')data[128]=153;
    const {pixels,width}=decodeDDS(data.buffer);
    assert.equal(width,4);
    assert.deepEqual([...pixels.slice(0,4)],[255,0,0,type==='DXT1'?255:type==='DXT3'?204:153]);
  }
  assert.throws(()=>decodeDDS(new ArrayBuffer(4)));
});

test('server movement uses signed 64-bit cell IDs, sync stamps, quaternions and local coordinates',()=>{
  const pose={parent,position:[1,2,3],yaw:Math.PI/2};
  const bytes=movement(actor.id,7,0xfedcba98,pose,1.75);
  assert.equal(bytes.readUInt32LE(10),241);
  assert.equal(bytes.readUInt32LE(26),0xfedcba98);
  const decoded=parseWorld(bytes,actor);
  assert.equal(decoded.id,actor.id);
  assert.equal(decoded.parent,parent);
  assert.equal(decoded.sequence,7);
  assert.ok(Math.abs(decoded.rotation[1]-Math.SQRT1_2)<1e-6);
  assert.deepEqual(decoded.position,pose.position);
  assert.equal(bytes.readFloatLE(70),1.75);
  const remote=packet('UpdateTransformWithParentMessage',id(parent),id(31),
    Buffer.of(8,0,240,255,24,0),u32(4),Buffer.of(1,0,0,0));
  assert.deepEqual(parseWorld(remote,actor).position,[1,-2,3]);
  const cell=packet('BaselinesMessage',id(parent),'TLCS',Buffer.of(3),u32(5),Buffer.of(1),u32(27));
  assert.equal(parseWorld(cell,actor).index,27);
});

test('scene routes input through known cells, stops after lost input and applies server corrections',()=>{
  const packets=[],events=[];
  const peer={stamp:52,send:p=>packets.push(p)};
  const assets={template:s=>s,building:()=>rooms};
  const scene=new Scene(assets,actor,e=>events.push(e),peer,{},()=>4);
  const add=(id,parent,position,template)=>scene.receive({type:'object',id,parent,position,template,present:true,rotation:identity});
  add('9','0',[100,0,90],'object/building/sample.iff');
  add(parent,'9',[0,0,0],'object/cell/shared_cell.iff');
  add('-12','9',[0,0,0],'object/cell/shared_cell.iff');
  scene.receive({type:'cell',id:parent,index:1});
  scene.receive({type:'cell',id:'-12',index:2});
  add(actor.id,parent,[1,1.95,3.9],'pilot');
  scene.start();
  assert.equal(events[0].area,'Ramp');
  assert.deepEqual(events[0].world,[101,1.95,93.9]);
  assert.throws(()=>scene.move({...input,right:450},100),{code:'direction'});
  scene.move({...input,id:'9',position:[1000,1000,1000]},100);
  scene.tick(370);
  assert.equal(events.at(-1).area,'Landing');
  const step=parseWorld(packets.at(-1),actor);
  assert.equal(step.parent,'-12');
  assert.equal(step.id,actor.id);
  assert.equal(step.position[1],2);
  scene.tick(610);
  assert.equal(events.at(-1).pose.speed,0);
  const n=packets.length;
  scene.tick(1000);
  assert.equal(packets.length,n);
  scene.receive({...step,sequence:12,parent,position:[1,1,2]});
  assert.equal(events.at(-1).corrected,true);
  assert.deepEqual(events.at(-1).world,[101,1,92]);
  scene.move({...input,run:true,inputId:10},1100);
  scene.tick(1370);
  assert.equal(events.at(-1).pose.speed,3.8);
  scene.move({...input,forward:0,inputId:12},1371);
  const stopped=packets.length;
  assert.equal(events.at(-1).pose.speed,0);
  assert.equal(packets.at(-1).readFloatLE(packets.at(-1).length-9),0);
  scene.move({...input,inputId:11},1372);
  scene.tick(1490);
  assert.equal(packets.length,stopped);
  scene.move({...input,inputId:13},1500);
  scene.tick(1610);
  assert.equal(events.at(-1).pose.speed,1.75);
});

test('high-bit unsigned server resync sequences are acknowledged for the controlled actor only',t=>{
  let cb;
  const sent=[];
  const w=new World({character:actor,token:Buffer.of(1)},()=>{},()=>{});
  w.start({},class {
    constructor(target,callbacks){cb=callbacks;}
    send(b){sent.push(b);}
    close(){}
  });
  t.after(()=>w.close());
  const message=id=>movement(id,0xfffffffd,0,{position:[0,0,0],yaw:0},0);
  cb.receive(message('12'));
  assert.equal(sent.length,0);
  cb.receive(message(actor.id));
  assert.deepEqual(sent,[teleportAck(actor.id,0xfffffffd)]);
});
