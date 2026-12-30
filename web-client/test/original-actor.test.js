import assert from 'node:assert/strict';
import test from 'node:test';
import {originalActorInfo} from '../lib/original-actor.js';
import {createOriginalActorLighting} from '../public/original-actor.js';

// Generated metadata only, no extracted game assets.
function entry(t,...children){
  const payload=Buffer.concat(children.map(x=>Buffer.from(x)));
  const header=Buffer.alloc(8);header.write(t);header.writeUInt32BE(payload.length,4);
  return Buffer.concat([header,payload]);
}
const form=(t,...children)=>entry('FORM',t,...children);
const tex=(t,name)=>form('TXM ',form('0001',entry('DATA',t),entry('NAME',name+'\0')));
function mock({name='h_color2_specmap_cbmp',dual=true,mask='separate',compressed=true,
    wrongTag=false,baked=0,swapped=false,wrongProgram=false,wrongUV=false,badMat=false}={}){
 const format=compressed?'MRNC':'LMRN';
 const mat=Buffer.alloc(68);mat.writeFloatLE(.25,52);mat.writeFloatLE(badMat?NaN:17,64);
 const shader=form('SSHT',form('0000',form('MATS',form('0000',entry('TAG ','NIAM'),entry('MATL',mat))),
  form('TXMS',tex('NIAM','texture/base.dds'),tex(format,'texture/detail.dds'),tex('CEPS','texture/s.dds')),
  form('TCSS',entry('0000','NIAM\0LMRN\0','3TOD',Buffer.from([wrongUV?2:1]))),
  entry('NAME','effect/'+name+'.eft\0')));
 const ps='pixel_program/'+name+'_ps20.psh';
 const vs='vertex_program/'+(mask==='none'?'a_simple':'a_specmap')+'_bump_vs20_for_ps20.vsh';
 const psSamplers=['NIAM',wrongTag?'BAD!':format];if(mask==='separate')psSamplers.push('CEPS');
 const pass=form('PASS',form('0009',entry('DATA',Buffer.alloc(18),swapped?'BEUHNIAM':dual?'NIAMBEUH':'NIAM    '),
    form('PVSH',entry('0000',vs+'\0')),form('PPSH',form('0001',entry('DATA',Buffer.from([psSamplers.length]),wrongProgram?'wrong':ps+'\0'),
    ...psSamplers.map((tag,i)=>form('PTXM',entry('0002',Buffer.from([i]),tag)))))));
 const effect=form('EFCT',form('0001',entry('DATA',Buffer.from([1,baked])),form('IMPL',form('0005',pass))));
 return [shader,key=>key==='effect/'+name+'.eft'?effect:undefined,k=>k];
}
const variants=[
 ['h_specmap_bump','main',false,false],['h_color2_specmap_bump','normal',true,false],
 ['h_color2_bump','none',true,false],['h_specmap_cbmp','main',false,true],['h_color2_specmap_cbmp','separate',true,true]];
test('Per-pixel passes identify only known opaque slots and capture actual material',()=>{
 for(const [name,mask,dual,compressed] of variants){
   const {actor,normal}=originalActorInfo(...mock({name,dual,mask,compressed}));
   assert.equal(actor.mask,mask);
   assert.equal(actor.compressed,compressed);
   assert.equal(actor.dual,dual);
   assert.equal(actor.power,17);assert.deepEqual(actor.specular,[.25,0,0]);
   assert.equal(actor.specMap,mask==='separate'?'texture/s.dds':undefined);
   assert.equal(normal,'texture/detail.dds');
 }
});
test('No unknown, wrong sampler, prelit or broken effect claims an actor',()=>{
 for(const fault of [{wrongTag:true},{swapped:true},{baked:1},{wrongProgram:true},{wrongUV:true},{badMat:true},{name:'c_detail'}]){
  const args=mock(fault);let registered=0;
  assert.equal(originalActorInfo(args[0],args[1],()=>++registered),undefined);
  assert.equal(registered,0);
 }
 const args=mock();
 assert.equal(originalActorInfo(args[0].subarray(1),args[1],args[2]),undefined);
 assert.equal(originalActorInfo(args[0],()=>undefined,args[2]),undefined);
});
test('Skinned actor material, raw dye, shared cell updates, masked fallback',async()=>{
 const THREE=await import(process.env.THREE_MODULE || 'three');
 const actor=createOriginalActorLighting(THREE);
 const geo=new THREE.BufferGeometry(),detail=new THREE.Texture(),sep=new THREE.Texture(),map=new THREE.Texture();
 for(const attr of ['normal','tangent'])geo.setAttribute(attr,new THREE.BufferAttribute(new Float32Array(12),attr==='normal'?3:4));
 const part={lit:true,color:0xff8000,secondary:0x334455,...originalActorInfo(...mock())};
 const make=(override={})=>actor.material({...part,...override},map,detail,geo,sep);
 assert.equal(make(),null);
 const point={kind:'point',diffuse:[0,3,7],specular:[0,0,1],position:[-2,3,-4],attenuation:[0,0,1]};
 const ambient={kind:'ambient',diffuse:[.2,.2,.2],specular:[0,0,0]};
 assert(actor.set({lights:[point,ambient],fog:{enabled:true,density:.002,color:[.25,.25,.26]}}));
 const mat=make();
 assert(mat.isShaderMaterial);
 assert.deepEqual(mat.uniforms.actorHue.value.toArray(),[1,128/255,0]);
 assert.deepEqual(mat.uniforms.roomPoint.value[0].toArray(),[-2,3,4]);
 assert.equal(mat.uniforms.roomFogDensity.value,.002);
 assert.deepEqual(mat.defines,{AK_SPEC:3,AK_DUAL:1,AK_COMPRESSED:1});
 for(const attr of ['light','blend','cutout','foliage'])assert.equal(make({[attr]:true}),null);
 assert.equal(actor.material(part,map,detail,geo),null);
 sep.colorSpace=THREE.SRGBColorSpace;assert.equal(make(),null);
 assert(actor.set({lights:[ambient]}));
 assert.deepEqual(mat.uniforms.roomPoint.value[0].toArray(),[0,0,0]);
 assert.equal(mat.uniforms.roomFogDensity.value,0);
 assert(!actor.set(null));assert.equal(make(),null);
 mat.dispose();geo.dispose();map.dispose();detail.dispose();sep.dispose();
});
import {originalActorBasis} from '../lib/original-actor.js';
test('One sub-threshold DOT3 survives reflection and skinning as zero, no frame invented',async()=>{
 const THREE=await import(process.env.THREE_MODULE || 'three');
 const f={NORM:Buffer.alloc(12),DOT3:Buffer.alloc(36)};
 const s={NIDX:Buffer.alloc(8),DOT3:Buffer.alloc(8),TXCI:Buffer.alloc(8)};
 f.NORM.writeFloatLE(1,8);
 f.DOT3.writeUInt32LE(2);f.DOT3.writeFloatLE(1,4);
 f.DOT3.writeFloatLE(-1,16);f.DOT3.writeFloatLE(.00000936,20);f.DOT3.writeFloatLE(1,32);
 s.DOT3.writeUInt32LE(1,4);s.TXCI.writeUInt32LE(1);s.TXCI.writeUInt32LE(2,4);
 const before=Buffer.from(f.DOT3);
 const extract=()=>originalActorBasis(f,s,2);
 const packed=new Int8Array(Buffer.from(extract(),'base64'));
 assert.deepEqual([...packed],[0,0,-127,127,0,0,127,0,0,-127,0,0,0,-127]);
 assert.deepEqual(f.DOT3,before);
 const zero=new THREE.Vector3().fromArray(packed,10);
 const a=new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationX(.43));
 const b=new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationY(-.39));
 const skinned=zero.clone().applyMatrix3(a).lerp(zero.clone().applyMatrix3(b),.57);
 assert.equal(skinned.lengthSq(),0);
 assert.equal(new THREE.Vector3(0,0,-1).cross(skinned).lengthSq(),0);
 for(const invalid of [.0000101,.001,.2,1,NaN,Infinity]){
  f.DOT3.writeFloatLE(invalid,20);assert.equal(extract(),undefined);
 }
 f.DOT3=Buffer.from(before);
 f.DOT3.writeFloatLE(0,4);assert.equal(extract(),undefined);
 f.DOT3=Buffer.from(before);
 f.DOT3.writeFloatLE(0,32);assert.equal(extract(),undefined);
 f.DOT3=Buffer.from(before);
 s.NIDX.writeUInt32LE(127);assert.equal(extract(),undefined);
});
