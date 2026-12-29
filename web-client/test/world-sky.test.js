import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {environmentFrame,worldSky} from '../public/world-sky.js';
import {worldEnvironment} from '../lib/terrain/environment.js';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' != '+b);
const rgba=Buffer.alloc(10240);
for(let y=0;y<10;y++)for(let x=0;x<256;x++)
  rgba.set([x,y*22,255, [0,160,144,152,120,30,50,70,128,160][y]],4*(256*y+x));
const packet={lights:rgba.toString('base64'),fog:.0025,seconds:0,cycle:10020,gradient:'a'.repeat(24)};
const fixture=(texture=async key=>({key}))=>{
  const scene=new THREE.Scene();
  const sun=new THREE.DirectionalLight(0xffdbb0,2.1);
  const ambient=new THREE.AmbientLight(0xfff2df,.85);
  const hemi=new THREE.HemisphereLight(0xc5ddff,0x766655,1.85);
  sun.position.set(15,25,14);
  scene.add(sun,ambient,hemi);
  const bg=scene.background=new THREE.Color(0x234567);
  const fog=scene.fog=new THREE.FogExp2(0x234567,.001);
  let when=0,redraws=0;
  const sky=worldSky({THREE,scene,sun,hemi,ambient,texture,redraw:()=>redraws++,now:()=>when});
  return {scene,sun,ambient,hemi,bg,fog,sky,setTime:v=>when=v,redraws:()=>redraws};
};

test('Native day-night split, cycle, light scale and sky orientation',()=>{
  const dawn=environmentFrame(packet,rgba);
  assert.equal(dawn.index,0); close(dawn.main[0],1);
  for(const [seconds,index] of [[3507,64],[7014,128],[8517,192],[10020,0]]){
    const q=environmentFrame(packet,rgba,seconds);
    assert.equal(q.index,index);
    close(q.raw.key[0],index/255);
    close(q.raw.specular[0],.5*index/255);
    close(q.raw.bounce[2],-.25);
    close(q.raw.fill[2],.75);
    close(q.raw.tangent[2],1);
    close(q.diffuse.fill[2],1);
    close(q.raw.back[2],0);
    close(q.clear[1],110/255);
    close(q.fog[1],132/255);
    close(q.rows[6].alpha,50);
    close(Math.hypot(...q.main),1);
    if(index===64 || index===192){close(q.main[1],Math.cos(Math.PI/8));close(q.main[2],Math.sin(Math.PI/8));}
    if(index===128)close(q.main[0],1);
  }
  assert.equal(environmentFrame({...packet,locked:true},rgba,3507).index,0);
  assert.equal(environmentFrame(packet,[],0),undefined);
  assert.equal(environmentFrame(packet,rgba,Infinity),undefined);
});

test('Light and fog state recover on missing sample, leave and re-entry',async()=>{
  const {scene,sun,hemi,ambient,sky,bg,fog,setTime}=fixture();
  const initial=scene.children.map(l=>[l.color.toArray(),l.intensity,l.position.toArray()]);
  function restored(){
    assert.equal(scene.background,bg);
    assert.equal(scene.fog,fog);
    assert.deepEqual(scene.children.map(l=>[l.color.toArray(),l.intensity,l.position.toArray()]),initial);
  }
  sky.set({...packet,lights:'a'.repeat(13656)});
  restored();
  await sky.set(packet);
  assert.equal(scene.fog.density,packet.fog);
  assert.equal(scene.children.length,6);
  assert.equal(hemi.intensity,0);
  assert.equal(ambient.intensity,Math.PI);
  assert.equal(sun.intensity,Math.PI);
  assert.ok(scene.getObjectByName('world-gradient').visible);
  setTime(3507000);
  assert.equal(sky.step().index,64);
  close(sun.position.y,100*Math.cos(Math.PI/8));
  sky.set(undefined);restored();
  await sky.set(packet);
  sky.dispose();sky.dispose();sky.set(packet);
  restored();
});

test('Delayed texture cannot overwrite valid new sky or resurrect disposed meshes',async()=>{
  const reads=[];
  const {sky,scene,redraws}=fixture(key=>new Promise(resolve=>reads.push({key,resolve})));
  const p=sky.set(packet);await Promise.resolve();
  const p2=sky.set({...packet,gradient:'b'.repeat(24)});await Promise.resolve();
  const mesh=scene.getObjectByName('world-gradient');
  const shared=new THREE.Texture();
  let dead=0,disposed=0;
  shared.addEventListener('dispose',()=>dead++);
  for(const item of [mesh.material,mesh.geometry])item.addEventListener('dispose',()=>disposed++);
  reads[1].resolve(shared);await p2;
  reads[0].resolve(new THREE.Texture());await p;
  assert.equal(mesh.material.uniforms.gradient.value,shared);
  assert.equal(redraws(),1);assert.equal(dead,0);
  const p3=sky.set(packet);await Promise.resolve();
  sky.dispose();reads[2].resolve(shared);await p3;
  assert.equal(redraws(),1);assert.equal(dead,0);assert.equal(disposed,2);
  assert.equal(mesh.material.uniforms.gradient.value,null);
  assert.equal(scene.children.length,3);
});

test('Missing gradient keeps real clear color and fog. Never submit an arbitrary path',async()=>{
  let n=0;
  const {scene,sky}=fixture(()=>{n++;throw Error('unavailable');});
  await sky.set({...packet,gradient:'../../bad'});
  assert.equal(n,0);
  await sky.set(packet);
  assert.equal(n,1);
  assert.equal(scene.getObjectByName('world-gradient').visible,false);
  assert.equal(scene.fog.density,.0025);
  sky.dispose();
});

test('Reject path traversal before archive lookup and malformed, absent or unsupported templates',()=>{
  const attempts=[];
  const assets={file:k=>{attempts.push(k);return Buffer.alloc(11)}};
  for(const s of ['../client','terrain/corellia.trn.extra','x/y.trn','c:/game',''])assert.equal(worldEnvironment(assets,s,{}),undefined);
  assert.deepEqual(attempts,[]);
  assert.equal(worldEnvironment(assets,'TERRAIN\\CORELLIA.TRN',{}),undefined);
  assert.deepEqual(attempts,['terrain/corellia.trn']);
});
