import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { decodeDDS, decodeDDSMipmaps, decodeDDSCube } from '../public/dds.js';
import { textureCache } from '../public/materials.js';

// A single DXT3 block contains 16 texels. Give every face, quadrant and
// mip a different endpoint, including the compressed 2x2 and 1x1 tails.
function cubeDDS(){
  const data=Buffer.alloc(128+6*7*16);
  data.write('DDS ');data.write('DXT3',84);
  const put=(at,n)=>data.writeUInt32LE(n,at);
  for(const [at,n]of [[4,124],[8,0xa1007],[12,8],[16,8],[20,64],[28,4],
    [76,32],[80,4],[108,0x401008],[112,0xfe00]])put(at,n);
  for(let face=0;face<6;face++)for(let b=0;b<7;b++){
    const pos=128+16*(7*face+b);
    data.fill(0x88,pos,pos+8);
    data.writeUInt16LE(((face+1)<<11)|((b+1)<<5),pos+8);
  }
  return data;
}

test('cube faces stay in DDS order with independent UV orientation and all four authored levels',()=>{
  const data=cubeDDS(),padded=Buffer.concat([Buffer.alloc(3),data,Buffer.alloc(2)]);
  assert.throws(()=>decodeDDS(data));
  assert.throws(()=>decodeDDSMipmaps(data));
  const cube=decodeDDSCube(padded.subarray(3,-2));
  assert.equal(cube.length,6);
  for(const [face,chain]of cube.entries()){
    assert.deepEqual(chain.map(level=>level.width),[8,4,2,1]);
    for(const [level,{width,height,pixels}]of chain.entries()){
      assert.equal(width,height);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const i=4*(y*width+x), block=level?3+level:(y>>2)*2+(x>>2);
        assert.equal(pixels[i],Math.round((face+1)*255/31));
        assert.equal(pixels[i+1],Math.round((block+1)*255/63));
        assert.equal(pixels[i+3],136);
      }
    }
  }
});

test('flat, partial, oversized, non-square and malformed cube data never become environments',()=>{
  const data=cubeDDS();
  for(const [at,value]of [[4,0],[12,4],[24,2],[28,0],[28,3],[76,28],
    [80,0],[84,0],[112,0],[112,0x7e00],[112,0x20fe00]]){
    const b=Buffer.from(data);b.writeUInt32LE(value,at);
    assert.throws(()=>decodeDDSCube(b));
  }
  const large=Buffer.from(data);
  large.writeUInt32LE(1024,12);large.writeUInt32LE(1024,16);large.writeUInt32LE(11,28);
  for(const bad of [large,data.subarray(0,-1),Buffer.concat([data,Buffer.alloc(16)])]){
    assert.throws(()=>decodeDDSCube(bad));
  }
});

test('one linear-light cube lookup role, no automatic face flipping and no fallback into a flat image',async()=>{
  const data=cubeDDS(),calls=[];
  const get=async key=>{calls.push(key);return key==='missing'?data.subarray(0,-1):data;};
  const cache=textureCache(THREE,get);
  assert.equal(await cache.texture('cube',1),null);
  assert.equal(await cache.stockEnvironment('missing',1),null);
  const first=cache.stockEnvironment('cube',1);
  assert.equal(first,cache.stockEnvironment('cube',2));
  const map=await first;
  assert.equal(calls.length,3);assert(map.isCubeTexture);
  assert.equal(map.flipY,false);assert.equal(map.generateMipmaps,false);
  assert.equal(map.colorSpace,THREE.SRGBColorSpace);
  assert.equal(map.minFilter,THREE.LinearMipmapLinearFilter);
  assert.equal(map.mipmaps.length,3);
  for(const [level,entry]of [map,...map.mipmaps].entries()){
    assert.equal(entry.image.length,6);
    for(const face of entry.image){
      assert(face.isDataTexture);
      assert.equal(face.image.width,8>>level);
    }
  }
  let releases=0;
  map.addEventListener('dispose',()=>releases++);
  cache.dispose();cache.dispose();await Promise.resolve();
  assert.equal(releases,1);
  assert.equal(await cache.stockEnvironment('cube',1),null);
});

// Three's world transform reflects Z. A chest can rotate or move after load.
// Compare the shader's ray in object space against the Source reflection.
test('arbitrary object orientation and the reflected Z axis map to native directions',()=>{
  const {Vector3,Matrix3,Matrix4}=THREE;
  const flip=v=>new Vector3(v.x,v.y,-v.z);
  for(let i=0;i<64;i++){
    const eye=new Vector3(Math.cos(i*.23),.7*Math.sin(i*.16),Math.sin(i*.23)).normalize();
    const normal=new Vector3(Math.cos(i),Math.sin(i*.1),Math.sin(i)).normalize();
    const expected=eye.clone().negate().reflect(normal);
    const modelView=new Matrix4().makeRotationY(i*.37).multiply(new Matrix4().makeRotationZ(.21));
    const rotation=new Matrix3().setFromMatrix4(modelView);
    const view=flip(eye).applyMatrix3(rotation).negate();
    const toEye=view.negate().applyMatrix3(rotation.clone().invert()).normalize();
    const actual=flip(toEye.negate().reflect(flip(normal)));
    assert(actual.distanceTo(expected)<1e-12);
  }
});
