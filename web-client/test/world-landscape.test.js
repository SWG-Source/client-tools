import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {Scene} from '../lib/scene.js';
import {parseWorld} from '../lib/world-messages.js';
import {landscapeGrid,groundGeometry,worldLandscape} from '../public/world-landscape.js';
import {outsideFloor} from '../lib/world-floor.js';
import {floorAt} from '../public/navigation.js';

function slab(cx,cz){
  const poles=Array.from({length:25},(_,i)=>(i%5)*.1+Math.floor(i/5)*.2+cx*.4+cz*.8);
  return {cx,cz,poles};
}
function data(){
  return {chunkWidth:8,tilesPerChunk:2,size:5,chunks:[slab(-1,0),slab(0,0)],
    surface:{x0:-8,z0:0,nx:4,nz:2,step:4,materials:[{texture:'a'},{texture:'b'}],tiles:[0,1,0,0,0,0,1,0]}};
}

test('native tile fans keep all edge poles, centre relief, exclusions and the north-facing V axis',()=>{
  const block=data();
  block.chunks[1].poles[6]=2.25;
  block.chunks[0].excluded=[0,1,0,0];
  const grid=landscapeGrid(block), {geo,slots}=groundGeometry(THREE,grid);
  assert.equal(geo.index.count,7*8*3);
  assert.equal(geo.attributes.position.count,45);
  assert.equal(slots.length,2);
  assert.equal(grid.sample(-2,0,2,Infinity),undefined);
  assert.equal(grid.sample(2,2,2),2.25);
  assert.equal(grid.sample(2,0,2),undefined);
  assert.equal(grid.sample(10,0,0,Infinity),undefined);
  assert.equal(grid.sample(0,0,0),0);
  for(let i=0;i<geo.attributes.position.count;i++){
    const z=geo.attributes.position.getZ(i),uv=geo.attributes.uv;
    assert.equal(uv.getY(i),z*.25);
  }
  const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial());
  const ray=new THREE.Raycaster();
  let checked=0;
  for(let x=-7.73;x<8;x+=.38)for(let z=.17;z<8;z+=.42){
    ray.set(new THREE.Vector3(x,8,-z),new THREE.Vector3(0,-1,0));
    const hit=ray.intersectObject(mesh)[0],h=grid.sample(x,0,z,Infinity);
    if(h==null){assert.equal(hit,undefined);continue;}
    assert.ok(hit&&hit.face.normal.y>0);
    assert.ok(Math.abs(hit.point.y-h)<1e-6);
    checked++;
  }
  assert.ok(checked>600);
  geo.dispose();mesh.material.dispose();
});
test('bad grids cannot replace the current ground',()=>{
  const block=data();
  block.chunks[1].poles[12]=NaN;
  assert.throws(()=>landscapeGrid(block),/Incomplete/);
  assert.throws(()=>landscapeGrid({...data(),size:6}),/Incomplete/);
  assert.throws(()=>landscapeGrid({...data(),chunks:[slab(0,0),slab(0,0)]}),/Incomplete/);
});
test('gateway walks on the server-loaded world after a late TRN, never on browser coordinates',()=>{
  const actor={id:'1003'},packets=[],events=[];
  const record=new Scene({template:n=>n},actor,e=>events.push(e),{stamp:50,send:p=>packets.push(p)},
    {scene:'terrain/corellia.trn',position:[1,.2,2],yaw:0},()=>1);
  record.receive({type:'object',present:true,parent:'0',id:actor.id,position:[1,.2,2],template:'pilot'});
  record.start();
  const move={kind:'move',forward:1,right:0,yaw:0,run:false};
  assert.throws(()=>record.move(move),{code:'noFloor'});
  const terrain={info:{mapWidth:16},height:(x,z)=>.1*z};
  record.setTerrain(terrain);
  const view=JSON.parse(JSON.stringify(events.at(-1)));
  assert.ok(view.walkable&&view.outdoors);
  assert.equal(view.area,'Corellia');
  assert.deepEqual(view.rooms[0].triangles,[]);
  assert.equal(view.pose.room,0);
  record.move({...move,parent:'99',position:[1,500,500],inputId:1},0);
  record.tick(280);
  const update=parseWorld(packets.at(-1),actor);
  assert.equal(update.parent,'0');
  assert.ok(update.position[2]>2&&update.position[2]<2.4);
  assert.ok(Math.abs(update.position[1]-update.position[2]*.1)<1e-6);
  record.move({...move,forward:0,inputId:2},290);
  assert.equal(events.at(-1).pose.speed,0);
  record.receive({...update,position:[4,.3,3],sequence:17});
  assert.equal(events.at(-1).corrected,true);
  assert.deepEqual(events.at(-1).world,[4,.3,3]);
  const {triangles}=outsideFloor(terrain,'corellia');
  assert.equal(floorAt(triangles,8,.3,3),undefined);
  assert.equal(floorAt(triangles,-8,0,0),0);
  const cut=outsideFloor(terrain,'corellia',{excluded:x=>x<0,blocked:(_,z)=>z<0});
  assert.equal(floorAt(cut.triangles,-1,0,0),undefined);
  assert.equal(floorAt(cut.triangles,0,0,-1),undefined);
  assert.equal(floorAt(cut.triangles,0,0,0),0);
});
test('the ground survives streaming and no late static is attached after cancellation',async()=>{
  const scene=new THREE.Scene(),controller=new AbortController();
  const requests=[];
  let complete,released=0;
  const pending=new Promise(resolve=>{complete=resolve;});
  const state=worldLandscape({THREE,scene,action:async message=>{
    requests.push(message);
    return {terrain:data(),statics:[{model:'h',position:[1,0,1]}]};
  },texture:async()=>null,model:()=>pending,place(){throw Error('stale model');},signal:controller.signal,
    priority:{},redraw(){},warning(){}});
  await state.step([1,0,1]);
  assert.equal(requests[0].kind,'world');
  assert.ok(state.sample(2,0,2,1)!=null);
  await state.step([10,0,1]);
  assert.equal(requests.length,2);
  assert.equal(requests[1].skyOnly,true);
  await state.step([50,0,1]);
  assert.equal(requests.length,3);
  assert.equal(requests[2].chunks,16);
  state.dispose();
  complete({release(){released++;}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(scene.children.length,0);
  assert.equal(released,2);
});
