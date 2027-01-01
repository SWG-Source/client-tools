import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFlora,clearance} from '../lib/terrain/flora.js';
import {RandomGenerator} from '../lib/terrain/fractal.js';

const cat=(...p)=>Buffer.concat(p.map(v=>typeof v==='string'?Buffer.from(v):v));
function chunk(t,...p){
  const d=cat(...p),h=Buffer.alloc(4);
  h.writeUInt32BE(d.length);return cat(t,h,d);
}
const form=(t,...p)=>chunk('FORM',t,...p);
function fields(type,v){
  const b=Buffer.alloc(4*v.length);
  v.forEach((n,j)=>b[type](n,j*4));
  return b;
}
const i=(...n)=>fields('writeInt32LE',n),f=(...n)=>fields('writeFloatLE',n);
const path='terrain/example.trn';
const t={info:{mapWidth:64,chunkWidth:8,tilesPerChunk:2}};
function packed(bits,minimum,data){
  return form('PIMP',form('0000',chunk('CNTL',i(4,4,bits,minimum)),chunk('DATA',data)));
}
function fixture({appearance='oak.apt',packedData,version='0015'}={}){
  const data=chunk('DATA','example\0',f(64,8),i(2,0),f(10,2),'water\0',f(45),f(0,50,6,2),i(0),Buffer.alloc(60),Buffer.of(1));
  const family=chunk('FFAM',i(5),'oak\0',Buffer.alloc(3),f(.1),i(0,1),appearance+'\0',f(1),i(0),f(0,0),i(0,1),f(.5,2));
  const tgen=form('TGEN',form('0000',form('FGRP',form('0008',family))));
  // Key 5 starts at bit 15. Its ID spans two bytes.
  const ids=packed(3,0,packedData??Buffer.of(0,128,2,0,0,0));
  const y=form('PFPM',packed(0,-12,Buffer.of(0)),form('0000',chunk('CNTL',f(.25))));
  return form('PTAT',form(version,data,tgen,ids,y));
}
const load=(options,excluded=()=>false)=>loadFlora(()=>fixture(options),path,t,{excluded});

test('collidables use the 16 m keyed lattice, packed height and native random order',async()=>{
  const flora=await load();
  const [item]=flora.near(0,0,32);
  const rng=new RandomGenerator(5), draw=()=>Math.fround(rng.random())/2147483648;
  const pos=()=>Math.fround(-16+Math.fround(Math.fround(draw()*12)+2));
  assert.deepEqual(item.position,[pos(),-3,pos()]);
  assert.equal(item.yaw,Math.fround(draw()*Math.fround(Math.PI*2)));
  assert.equal(item.scale,Math.fround(.5+Math.fround(draw()*1.5)));
  assert.equal(item.key,5);
  assert.equal(item.appearance,'appearance/oak.apt');
  assert.deepEqual(flora.near(-8,-8,8),[item]);
  assert.deepEqual(flora.near(0,0,0),[]);
  assert.deepEqual(flora.near(Infinity,0,32),[]);
  assert.deepEqual(flora.near(0,0,513),[]);
  const [stat]=flora.statics({register:p=>p==='appearance/oak.apt'?'known':null},0,0,32);
  assert.deepEqual(stat,{position:item.position,model:'known',scale:item.scale,rotation:[0,Math.sin(item.yaw/2),0,Math.cos(item.yaw/2)]});
  assert.deepEqual((await load({},()=>true)).near(0,0,32),[]);
});

test('unknown versions, bad packing and unsupported emitters never become guessed trees',async()=>{
  assert.equal(await load({version:'0014'}),undefined);
  await assert.rejects(load({packedData:Buffer.alloc(2)}),/PIMP/);
  assert.deepEqual((await load({appearance:'insects.prt'})).near(0,0,32),[]);
  const bad=await load({appearance:'../wrong.apt'});
  assert.throws(()=>bad.near(0,0,32),/appearance/);
});

function template(parent,number,delta=' '){
  const field=number===undefined?Buffer.of(0,32):cat(Buffer.of(1),delta,f(number));
  return form('SBOT',form('STOT',form('SHOT',
    ...(parent?[form('DERV',chunk('XXXX',parent+'\0'))]:[]),
    form('0007',chunk('XXXX','clearFloraRadius\0',field)))));
}

test('SHOT radii are inherited by template and obey strict XZ clearance, not visual extents',()=>{
  const base='object/base.iff', files=new Map([
    [base,template(null,38)],['object/home.iff',template(base)],
    ['object/hall.iff',template(base,30)],['object/zero.iff',template(base,0)],
    ['object/delta.iff',template(base,1,'+')],['object/loop.iff',template('object/loop.iff')]
  ]);
  const filter=clearance({file:k=>files.get(k)});
  const place=(name,parent='0')=>filter([{template:'object/'+name+'.iff',position:[100,5,200],parent,radius:1000}]);
  assert.equal(place('home')(137,10000,200),true);
  assert.equal(place('home')(138,5,200),false);
  assert.equal(place('hall')(130,5,200),false);
  assert.equal(place('hall')(100,0,229),true);
  assert.equal(place('delta')(138,0,200),true);
  assert.equal(place('zero')(100,5,200),false);
  assert.equal(place('loop')(100,5,200),false);
  assert.equal(place('home','2')(100,5,200),false);
});
