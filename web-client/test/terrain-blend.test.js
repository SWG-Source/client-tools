import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {terrainBlend} from '../public/terrain-blend.js';

const key=n=>n.toString(16).padStart(24,'0');
function packet(){
  return {nx:1,nz:1,x0:-4,z0:8,step:4,tiles:[0],
    materials:[{texture:key(1),normal:key(2)},{texture:key(3),normal:null}],
    blend:{v:1,masks:[key(4),key(5),key(6)],cells:Buffer.from([1,2,0,0,2,14,0,0]).toString('base64')}};
}
// Constant DXT3 blocks with individual alpha nibbles per sheet.
function dds(alpha){
  let blocks=0;
  for(let w=256;w;w>>=1)blocks+=Math.max(1,w>>2)**2;
  const b=Buffer.alloc(128+blocks*16);
  b.write('DDS ');b.writeUInt32LE(124,4);
  b.writeUInt32LE(256,12);b.writeUInt32LE(256,16);
  b.writeUInt32LE(9,28);b.writeUInt32LE(32,76);b.writeUInt32LE(4,80);b.write('DXT3',84);
  for(let i=128;i<b.length;i+=16)b.fill(alpha*17,i,i+8);
  return b;
}
test('One Lambert draw retains source mipmaps, linear masks and normals, sRGB albedo, fog, lights and ownership',async()=>{
  const calls=[];
  const material=await terrainBlend({THREE,surface:packet(),rank:12,anisotropy:4,resource:async(id,role,rank)=>{
    calls.push(id);assert.equal(rank,12);assert.equal(role,'texture');return dds(parseInt(id,16));
  }});
  assert.ok(material.isMeshLambertMaterial);
  assert.equal(calls.length,6);
  const shader={...THREE.ShaderLib.lambert,uniforms:{}};
  material.onBeforeCompile(shader);
  const {surfaceIndex:i,surfacePigment:d,surfaceRelief:n,surfaceMask:m}=shader.uniforms;
  assert.deepEqual([...i.value.image.data],[1,130,0,0,2,14,0,0]);
  assert.equal(d.value.colorSpace,THREE.SRGBColorSpace);
  assert.equal(n.value.colorSpace,THREE.NoColorSpace);
  assert.equal(m.value.wrapS,THREE.ClampToEdgeWrapping);
  assert.equal(d.value.wrapT,THREE.RepeatWrapping);
  assert.equal(d.value.mipmaps.length,9);
  assert.deepEqual([...m.value.mipmaps[8].data],[68,85,102,0]);
  assert.equal(n.value.mipmaps[8].data[3],34);
  assert.match(shader.fragmentShader,/lights_fragment_begin/);
  assert.match(shader.fragmentShader,/fog_fragment/);
  assert.match(shader.fragmentShader,/groundSlope/);
  assert.doesNotMatch(shader.fragmentShader,/#include <map_fragment>/);
  assert.match(shader.vertexShader,/surfaceXZ=position.xz/);
  let disposed=0;
  for(const {value} of [i,d,n,m])value.addEventListener('dispose',()=>disposed++);
  material.dispose();material.dispose();
  assert.equal(disposed,4);
});

test('Unlayered response and invalid or mismatched layers cause no downloads',async()=>{
  let count=0;
  for(const change of [
    s=>delete s.blend, s=>s.step=8, s=>s.blend.v=2, s=>s.materials[0].texture='local-file',
    s=>s.tiles[0]=1, s=>s.blend.masks[0]=s.blend.masks[2],
    s=>s.blend.cells=Buffer.from([1,0,0,0,2,0,0,0]).toString('base64'),
    s=>s.blend.cells=Buffer.from([1,2,0,0,2,16,0,0]).toString('base64'),
    s=>s.blend.cells=Buffer.from([1,0,2,0,2,0,1,0]).toString('base64')
  ]){
    const surface=packet();change(surface);
    assert.equal(await terrainBlend({THREE,surface,resource:()=>{count++;}}),undefined);
  }
  assert.equal(count,0);
});

test('Aborted, unmounted, short and rejected DDS requests leave base rendering available',async()=>{
  const surface=packet();
  for(const resource of [undefined,()=>null,()=>Buffer.alloc(12),()=>dds(1).subarray(0,512),()=>{throw Error('missing');}]){
    assert.equal(await terrainBlend({THREE,surface,resource}),undefined);
  }
  const abort=new AbortController();
  assert.equal(await terrainBlend({THREE,surface,signal:abort.signal,resource:()=>{abort.abort();return dds(1);}}),undefined);
});

test('Overlapping grids reuse only currently resident sheets and honor reordering and retirement',async()=>{
  let loads=0;
  const resource=async k=>{loads++;return dds(parseInt(k,16));};
  const first=await terrainBlend({THREE,surface:packet(),resource});
  assert.equal(loads,6);
  const next=packet();next.materials.reverse();
  const second=await terrainBlend({THREE,surface:next,resource});
  first.dispose();
  assert.equal(loads,6);
  const shader={...THREE.ShaderLib.lambert,uniforms:{}};
  second.onBeforeCompile(shader);
  assert.equal(shader.uniforms.surfacePigment.value.mipmaps[8].data[3],51);
  assert.equal(shader.uniforms.surfaceRelief.value.mipmaps[8].data[7],34);
  assert.deepEqual([...shader.uniforms.surfaceMask.value.mipmaps[8].data],[68,85,102,0]);
  const third=await terrainBlend({THREE,surface:packet(),resource});
  assert.equal(loads,6);
  second.dispose();third.dispose();
  const fresh=await terrainBlend({THREE,surface:packet(),resource});
  assert.equal(loads,12);
  fresh.dispose();
});
