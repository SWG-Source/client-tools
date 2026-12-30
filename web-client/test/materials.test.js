import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { applyBasis, bindDye, textureCache } from '../public/materials.js';

// Hand-authored two-level BGRA8 DDS. The lower level deliberately differs
// from the averaged base, so automatic mip generation cannot pass this check.
function bgra() {
  const file=Buffer.alloc(148);
  file.write('DDS ');
  for(const [i,n]of [[4,124],[8,8],[12,2],[16,2],[20,8],[28,2],[76,32],
    [80,65],[88,32],[92,0xff0000],[96,0xff00],[100,0xff],[104,0xff000000]]){
    file.writeUInt32LE(n,i);
  }
  for(let i=128;i<144;i+=4)file.set([255,128,127,37],i);
  file.set([234,127,143,97],144);
  return file;
}

test('the cache deduplicates by key and transfer role, keeps authored mips and disposes each texture once',async()=>{
  const calls=[];
  const cache=textureCache(THREE,async(...args)=>{calls.push(args);return bgra();});
  const first=cache.texture('shared',1);
  assert.equal(cache.texture('shared',3),first);
  const [map,normal]=await Promise.all([first,cache.texture('shared',2,'actor')]);
  assert.equal(await cache.texture('shared',4,'actor'),normal);
  assert.notEqual(map,normal);
  assert.deepEqual(calls,[['shared','texture',1],['shared','texture',2]]);
  assert.equal(map.colorSpace,THREE.SRGBColorSpace);
  assert.equal(normal.colorSpace,THREE.NoColorSpace);
  let disposals=0;
  for(const image of [map,normal]){
    assert.equal(image.anisotropy,1);
    assert.equal(image.generateMipmaps,false);
    assert.equal(image.mipmaps.length,2);
    assert.equal(image.image.data,image.mipmaps[0].data);
    assert.deepEqual([...image.image.data.slice(0,4)],[127,128,255,37]);
    assert.deepEqual([...image.mipmaps[1].data],[143,127,234,97]);
    image.addEventListener('dispose',()=>disposals++);
  }
  cache.dispose();cache.dispose();
  await Promise.resolve();
  assert.equal(disposals,2);
  assert.equal(await cache.texture('shared',1),null);
  assert.equal(calls.length,2);
});

test('stock keeps authored mip levels without anisotropy or general normal requests',async()=>{
  let calls=0;
  const cache=textureCache(THREE,async()=>{calls++;return bgra();});
  const map=await cache.texture('original',1);
  assert.equal(map.generateMipmaps,false);
  assert.equal(map.anisotropy,1);
  assert.equal(map.mipmaps.length,2);
  assert.deepEqual([...map.mipmaps[1].data],[143,127,234,97]);
  assert.equal(await cache.texture('original',1,true),null);
  assert.equal(calls,1);
  cache.dispose();
});

test('partial levels recover the base, malformed normals and failed loads stay unbound',async()=>{
  const swap=bgra();swap.writeUInt32LE(0xff,92);swap.writeUInt32LE(0xff0000,100);
  const cache=textureCache(THREE,async key=>{
    if(key==='partial')return bgra().subarray(0,144);
    if(key==='short')return bgra().subarray(0,110);
    if(key==='swap')return swap;
    throw Error('missing');
  });
  const map=await cache.texture('partial',0);
  assert(map.generateMipmaps);
  assert.equal(map.image.width,2);
  assert.equal(map.mipmaps.length,0);
  assert((await cache.texture('swap',0)).isDataTexture);
  for(const key of ['short','swap','missing'])assert.equal(await cache.texture(key,0,'actor'),null);
  cache.dispose();
});

test('releasing the cache while a file is in flight prevents late map allocation',async()=>{
  const pending=Promise.withResolvers();
  let allocations=0;
  const cache=textureCache({...THREE,DataTexture:class extends THREE.DataTexture{
    constructor(...args){super(...args);allocations++;}
  }},()=>pending.promise);
  const result=cache.texture('incoming',1,'actor');
  cache.dispose();
  pending.resolve(bgra().buffer);
  assert.equal(await result,null);
  assert.equal(allocations,0);
});

test('complete tangent frames reverse reflected winding once and leave failed geometry intact',()=>{
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  geo.setIndex([0,1,2]);
  const frame=Buffer.from([0,0,129,127,0,0,129]);
  const good=Buffer.concat([frame,frame,frame]);
  for(const basis of ['!',frame.toString('base64'),Buffer.alloc(21).toString('base64')]){
    assert.equal(applyBasis(THREE,geo,{basis}),false);
    assert.deepEqual([...geo.index.array],[0,1,2]);
    assert(!geo.hasAttribute('normal')&&!geo.hasAttribute('tangent'));
  }
  assert(applyBasis(THREE,geo,{basis:good.toString('base64')}));
  assert.deepEqual([...geo.index.array],[0,2,1]);
  const {normal,tangent}=geo.attributes;
  assert.equal(normal.getZ(0),-1);assert.equal(tangent.getW(0),-1);
  const bitangent=new THREE.Vector3().fromBufferAttribute(normal,0)
    .cross(new THREE.Vector3().fromBufferAttribute(tangent,0)).multiplyScalar(tangent.getW(0));
  assert.equal(bitangent.y,1);
  geo.dispose();
});

test('main-first and legacy dye paths compile separately, cutouts never consume alpha as dye',()=>{
  const map=new THREE.Texture();
  for(const [mainFirst,expression,cacheKey]of [[true,'diffuse, secondary','dual-color-main-first'],
    [undefined,'secondary, diffuse','dual-color']]){
    const m=new THREE.MeshLambertMaterial({map});
    bindDye(THREE,m,{mainFirst,secondary:0});
    const shader={fragmentShader:THREE.ShaderLib.lambert.fragmentShader,uniforms:{}};
    m.onBeforeCompile(shader);
    assert(shader.fragmentShader.includes('mix('+expression+', sampledDiffuseColor.a)'));
    assert.equal(shader.uniforms.secondary.value.getHex(),0);
    assert.equal(m.customProgramCacheKey(),cacheKey);
    m.dispose();
  }
  for(const part of [{mainFirst:true,cutout:true,secondary:0},{mainFirst:true}]){
    const m=new THREE.MeshLambertMaterial({map}), original=m.onBeforeCompile;
    bindDye(THREE,m,part);assert.equal(m.onBeforeCompile,original);m.dispose();
  }
  map.dispose();
});
