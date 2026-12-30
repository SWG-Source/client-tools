import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeCellLights} from '../lib/cell-lights.js';
import {cellUniformData,createCellLights} from '../public/cell-lights.js';

const f=Math.fround;
const payload=(...kinds)=>{
  const data=Buffer.alloc(4+93*kinds.length);
  data.writeInt32LE(kinds.length);
  for (const [i,k] of kinds.entries()) {
    const start=4+93*i;
    data[start]=k;
    [1,.2,.3,.4,1,.11,.12,.13,1,0,0,-104,0,.8,.6,-21,0,-.6,.8,-178,0,0,1]
      .forEach((v,j)=>data.writeFloatLE(v,start+1+4*j));
  }
  return data;
};
test('Cell 1 and 2 have no LGHT. 3 through 5 use the 93-byte layout',()=>{
  for(const v of ['0001','0002']){
    assert.deepEqual(decodeCellLights(v),[]);
    assert.equal(decodeCellLights(v,payload()),undefined);
  }
  for(const v of ['0003','0004','0005']){
    const b=payload(0,1,2);
    const slice=Buffer.concat([Buffer.alloc(19),b,Buffer.alloc(21)]).subarray(19,19+b.length);
    const out=decodeCellLights(v,slice);
    assert.deepEqual(out.map(l=>l.kind),['ambient','parallel','point']);
    assert.deepEqual(out[0].diffuse,[f(.2),f(.3),f(.4)]);
    assert.deepEqual(out[1].direction,[0,f(.6),f(.8)]);
    assert.deepEqual(out[2].position,[-104,-21,-178]);
    assert.deepEqual(out[2].attenuation,[0,0,1]);
    assert.deepEqual(decodeCellLights(v,payload()),[]);
    const data=cellUniformData(out);
    assert.deepEqual(data.ambient,out[0].diffuse);
    assert.deepEqual(data.parallel[0].direction,[0,f(.6),-f(.8)]);
    assert.deepEqual(data.point[0].position,[-104,-21,178]);
    assert.deepEqual(data.point[0].specular,[f(.11),f(.12),f(.13)]);
    assert.equal(out[2].position[2],-178);
  }
});
test('Malformed light data returns no partial set',()=>{
  const b=payload(1,2);
  for(let i=0;i<b.length;i++)assert.equal(decodeCellLights('0005',b.subarray(0,i)),undefined);
  for (const v of ['0000','0006','CELL',5,''])assert.equal(decodeCellLights(v,b),undefined);
  const corrupt=(at,val)=>{const c=Buffer.from(b);c.writeFloatLE(val,at);return c;};
  for(const bad of [new Uint8Array([255,255,255,255]),null,undefined,payload(1,3),
    payload(...Array(257).fill(1)),Buffer.concat([b,Buffer.alloc(1)]),corrupt(5,Infinity),
    corrupt(5+14*4,0),corrupt(98+20*4,-1),corrupt(98+22*4,0),corrupt(98,NaN)])
    assert.equal(decodeCellLights('0005',bad),undefined);
});
test('Slot limits and order preserve native specular displacement and diffuse ties',()=>{
  const make=(k,d,s)=>({...decodeCellLights('0005',payload(k))[0],diffuse:[d,d,d],specular:[s,s,s]});
  const set=[make(0,.2,0),make(0,.1,0)];
  for (const k of [1,2])for(const [d,s] of [[3,1],[1,0],[4,0],[2,1],[.2,2],[5,0]])set.push(make(k,d,s));
  const data=cellUniformData(set);
  assert.deepEqual(data.parallel.map(v=>v.diffuse[0]),[.2,5,4]);
  assert.deepEqual(data.point.map(v=>v.diffuse[0]),[.2,5,4,3,2]);
  assert.deepEqual(data.point.map(v=>v.specular[0]),[2,0,0,0,0]);
  assert(data.ambient.every(v=>Math.abs(v-.3)<1e-8));
  assert.equal(cellUniformData([null]),undefined);
  assert.equal(cellUniformData([{...make(2,1,1),position:[0,NaN,0]}]),undefined);
});
test('Three scene entry, renewal, unsupported curve, failed transition and disposal',async()=>{
  const THREE=await import(process.env.THREE_MODULE || 'three');
  const scene=new THREE.Scene();
  const old=new THREE.AmbientLight(),hidden=new THREE.DirectionalLight();
  hidden.visible=false;scene.add(old,hidden);
  const rig=createCellLights(THREE,scene);
  const room={lights:decodeCellLights('0005',payload(0,1,2))};
  assert.equal(rig.set(room),true);assert(!old.visible&&!hidden.visible);
  const first=scene.children.at(-1);
  assert.equal(first.children.filter(l=>l.isLight).length,3);
  assert.equal(rig.set(room),true);assert.equal(scene.children.at(-1),first);
  const second={lights:decodeCellLights('0005',payload(1,1,1,0,2,2))};
  assert(rig.set(second));assert(!scene.children.includes(first));assert.equal(scene.children.length,3);
  second.lights[4].attenuation=[1,1,1];
  assert(!rig.set({lights:[...second.lights]}));assert(old.visible&&!hidden.visible);
  assert(rig.set(room));assert(!rig.set(null));assert.equal(scene.children.length,2);
  assert(rig.set(room));rig.dispose();rig.dispose();assert(old.visible&&!hidden.visible);
  assert.equal(scene.children.length,2);assert(!rig.set(room));
});
