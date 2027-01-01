import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {readInteriorFog} from '../lib/interior-fog.js';
import {createOriginalActorLighting} from '../public/original-actor.js';
import {applyBasis} from '../public/materials.js';

const room={lights:[{kind:'ambient',diffuse:[.1,.2,.3],specular:[0,0,0]}],environment:'first'};
function build(family){
 const terminal=family==='a_specmap_bump';
 const cellProp={family,terminal,specular:[.5,.5,.5],power:20};
 const basis=Buffer.from(terminal?[0,127,0,127,0,0,-127]:[0,127,0]).toString('base64');
 const part={cellProp,basis};
 const geo=new THREE.BufferGeometry();
 geo.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0],3));geo.setIndex([0,0,0]);
 assert(applyBasis(THREE,geo,part));
 return [part,new THREE.Texture(),terminal?new THREE.Texture():null,geo];
}

test('cell props use verified normal streams and mask modes without actor leakage',()=>{
 const lights=createOriginalActorLighting(THREE);
 const data=build('a_specmap_bump');
 assert.equal(lights.prop(...data),null);
 assert(lights.set(room));
 const [p,map,detail,geo]=data;
 assert.equal(lights.prop(p,map,null,geo),null);
 assert.equal(lights.prop({...p,blend:true},map,detail,geo),null);
 assert.equal(lights.prop({...p,actor:{}},map,detail,geo),null);
 assert.equal(lights.prop(...build('unknown')),null);
 const a=lights.prop(...data);
 assert.equal(a.defines.AK_ENV_MASK,undefined);
 assert.equal(a.uniforms.normalSheet.value,detail);
 assert.deepEqual(a.uniforms.roomAmbient.value.toArray(),[.1,.2,.3]);
 map.colorSpace=THREE.SRGBColorSpace;assert.equal(lights.prop(...data),null);
 const b=lights.prop(...build('a_envmask_spec')),c=lights.prop(...build('a_envmask_specmap'));
 assert.equal(b.defines.AK_UNMASKED_SHINE,1);
 assert.equal(c.defines.AK_UNMASKED_SHINE,undefined);
 for(const m of [b,c]){assert.equal(m.defines.AK_ENV_MASK,1);assert.equal(m.transparent,false)}
});

function table(path){
 function chunk(k,...args){
  const data=Buffer.concat(args.map(a=>Buffer.from(a))),head=Buffer.alloc(8);
  head.write(k);head.writeUInt32BE(data.length,4);return Buffer.concat([head,data]);
 }
 const names=['PobName','Cell Name','a','b','c','d','Fog Enabled','Fog Density','Fog Color R','Fog Color G','Fog Color B',
  'Environment Map (dds)','Room Type'];
 const cols=chunk('COLS',[13,0,0,0],names.join('\0')+'\0');
 const type=chunk('TYPE','ssssssIffffse'.split('').join('\0')+'\0');
 const row=(b,c,name)=>Buffer.concat([Buffer.from(b+'\0'+c+'\0'.repeat(5)),Buffer.alloc(20),Buffer.from(name),Buffer.alloc(5)]);
 return chunk('FORM','DTII',chunk('FORM','0001',cols,type,chunk('ROWS',[2,0,0,0],row('a','x',''),row('a','default',path))));
}
test('authored cell path offset, key isolation, empty rows and invalid paths',()=>{
 const get=readInteriorFog(table('texture/env_cave.dds'));
 assert.equal(get('a','x',()=>assert.fail()).environment,undefined);
 assert.equal(get('a','y').environment,undefined);
 assert.equal(get('a','y',n=>{assert.equal(n,'texture/env_cave.dds');return 'key';}).environment,'key');
 for(const bad of ['texture/missing.dds','texture/env_../other.dds','env_cave.dds'])
   assert.equal(readInteriorFog(table(bad))('a','default',()=>assert.fail()).environment,undefined);
});
