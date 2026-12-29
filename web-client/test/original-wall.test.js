import assert from 'node:assert/strict';
import test from 'node:test';
import {bakedSubset} from '../lib/original-wall.js';
import {createOriginalWalls} from '../public/original-wall.js';

// Synthetic prelit pass. The parser must inspect the active pass, including
// pass version, depth writes, sampler slots, coordinate indices and program.
function item(tag,...items){
  const payload=Buffer.concat(items.map(i=>Buffer.from(i)));
  const header=Buffer.alloc(8);
  header.write(tag);header.writeUInt32BE(payload.length,4);
  return Buffer.concat([header,payload]);
}
const form=(tag,...items)=>item('FORM',tag,...items);
function inputs({prelit=1,aux=1,writes=1,valid=true}={}){
  const slot=(tag,name)=>form('TXM ',form('0001',item('DATA',tag),item('NAME','texture/'+name+'.dds\0')));
  const shader=form('SSHT',form('0000',item('MATL',Buffer.alloc(68)),
    slot('ATED','stone'),slot('NIAM','mortar'),form('TCSS',item('0000','NIAM',[0],'ATED',[aux])),
    item('NAME','effect\\c_detail.eft\0')));
  const data=Buffer.alloc(30);
  data.set([0,1,0,0,1,writes,3]);data[17]=15;
  const effect=form('EFCT',form('0001',item('DATA',[2,prelit]),form('PASS',form('0008',item('DATA',data),
    form('PVSH',item('0000','vertex_program/tfcl_2uv.vsh\0')),
    form('PPSH',form('0001',item('DATA',[1],'pixel_program/mul_mta.psh\0'),
      form('PTXM',item('0002',[0],'NIAM')),form('PTXM',item('0002',[1],valid?'ATED':'CEPS'))))))));
  const vertices=Buffer.alloc(132);
  for(let i=0;i<3;i++){vertices.writeFloatLE(i+1,44*i+36);vertices.writeFloatLE(-i-1,44*i+40);}
  return [shader,vertices,3,0x520d,n=>n==='effect/c_detail.eft'&&effect,n=>n==='texture/stone.dds'?'detail-id':undefined];
}

test('prelit detail keeps secondary signed UVs, refusing mismatched effects or malformed data',()=>{
  const {wall}=bakedSubset(...inputs());
  assert.equal(wall.detail,'detail-id');
  assert.equal(wall.kind,'detail');
  assert.deepEqual([...new Float32Array(Uint8Array.from(Buffer.from(wall.uv,'base64')).buffer)],[1,-1,2,-2,3,-3]);
  for(const bad of [{prelit:0},{aux:0},{writes:0},{valid:false}])assert.equal(bakedSubset(...inputs(bad)),undefined);
  const i=inputs();i[1].writeFloatLE(NaN,36);assert.equal(bakedSubset(...i),undefined);
  const badStride=inputs();badStride[3]=0x110d;assert.equal(bakedSubset(...badStride),undefined);
});
test('original surface programs preserve front faces, alpha, light and room changes', async()=>{
  const T=await import(process.env.THREE_MODULE||'three'),walls=createOriginalWalls(T);
  const mesh=()=>{
    const g=new T.BufferGeometry();g.setIndex([0,1,2]);
    for(const a of ['position','color','uv'])g.setAttribute(a,new T.BufferAttribute(new Float32Array(a==='uv'?6:9),a==='uv'?2:3));
    return g;
  };
  const t=new T.Texture(),detail=new T.Texture(),geo=mesh();
  assert.equal(walls.material(bakedSubset(...inputs()).wall,geo,t,null),undefined);
  assert.deepEqual([...geo.index.array],[0,1,2]);
  const m=walls.material(bakedSubset(...inputs()).wall,geo,t,detail);
  assert.equal(m.defines.DETA,1);assert.equal(m.side,T.FrontSide);
  assert.deepEqual([...geo.index.array],[0,2,1]);assert.equal(geo.attributes.secondaryUV.count,3);
  const a=walls.material({kind:'alpha',threshold:1},mesh(),t);
  assert.equal(a.uniforms.wallThreshold.value,1/255);assert.equal(a.transparent,true);assert.equal(a.depthWrite,false);
  const lamp=walls.material({kind:'lamp'},mesh(),t);assert.equal(lamp.defines.EMISSION,1);
  walls.set({fog:{enabled:true,density:.002,color:[.25,.25,.26]}});
  assert.equal(lamp.uniforms.wallFogDensity.value,.002);
  assert.deepEqual(m.uniforms.wallFogColor.value.toArray(),[.25,.25,.26]);
  walls.set(null);assert.equal(a.uniforms.wallFogDensity.value,0);
  t.colorSpace=T.SRGBColorSpace;assert.equal(walls.material({kind:'simple'},mesh(),t),undefined);
});
